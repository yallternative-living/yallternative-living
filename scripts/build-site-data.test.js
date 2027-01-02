/**
 * @fileoverview Unit tests for build pipeline logic in scripts/build-site-data.js
 * Run: node scripts/build-site-data.test.js
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const buildScript = require("./build-site-data.js");

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

function throwsMatching(fn, re) {
  try {
    fn();
  } catch (e) {
    return re.test(String(e && e.message));
  }
  return false;
}

console.log("Running build-site-data.js unit tests...\n");

/* 1. slugify */
eq(
  buildScript.slugify("Frankincense & Myrrh Salve"),
  "frankincense-myrrh-salve",
  "slugify converts title to slug"
);
eq(buildScript.slugify("Savanna's Choice"), "savannas-choice", "slugify removes apostrophes");
eq(
  buildScript.slugify("   Upper & Lower Case!   "),
  "upper-lower-case",
  "slugify trims and normalizes case"
);
eq(buildScript.slugify(""), "", "slugify handles empty string");
eq(buildScript.slugify(null), "", "slugify handles null input");
eq(buildScript.slugify(undefined), "", "slugify handles undefined input");

/* 2. escapeHtml */
eq(
  buildScript.escapeHtml("<div>\"Hello\" & 'world'</div>"),
  "&lt;div&gt;&quot;Hello&quot; &amp; &#39;world&#39;&lt;/div&gt;",
  "escapeHtml escapes special characters (<, >, &, \", ', `)"
);
eq(buildScript.escapeHtml(123), "123", "escapeHtml converts non-strings");
eq(buildScript.escapeHtml(null), "", "escapeHtml handles null input");
eq(buildScript.escapeHtml(undefined), "", "escapeHtml handles undefined input");
eq(
  buildScript.escapeHtml('foo" onmouseover="alert(1)'),
  "foo&quot; onmouseover=&quot;alert(1)",
  "escapeHtml neutralizes attribute-breakout attempts"
);
eq(buildScript.escapeHtml("`template`"), "&#96;template&#96;", "escapeHtml escapes backticks");

/* 2b. safeUrl */
eq(
  buildScript.safeUrl("https://example.com/rsvp"),
  "https://example.com/rsvp",
  "safeUrl allows https URLs"
);
eq(buildScript.safeUrl("http://example.com"), "http://example.com", "safeUrl allows http URLs");
eq(buildScript.safeUrl("/local/path"), "/local/path", "safeUrl allows root-relative paths");
eq(buildScript.safeUrl("javascript:alert(1)"), "", "safeUrl rejects javascript: URLs");
eq(buildScript.safeUrl("data:text/html,evil"), "", "safeUrl rejects data: URLs");
eq(buildScript.safeUrl(""), "", "safeUrl handles empty string");
eq(buildScript.safeUrl(null), "", "safeUrl handles null input");

/* 3. generateUniqueId */
const existingIds = new Set(["salve-1", "salve-1-2"]);
eq(
  buildScript.generateUniqueId(existingIds, "New Salve", "prod", 0),
  "new-salve",
  "generateUniqueId creates new slug when unique"
);
eq(
  buildScript.generateUniqueId(existingIds, "Salve 1", "prod", 1),
  "salve-1-3",
  "generateUniqueId resolves collisions by incrementing suffix"
);
eq(
  buildScript.generateUniqueId(existingIds, "", "prod", 2),
  "prod-3",
  "generateUniqueId falls back to prefix when name is empty"
);
assert(
  existingIds.has("new-salve") && existingIds.has("salve-1-3") && existingIds.has("prod-3"),
  "generateUniqueId adds new ids to the existingSet"
);

const unslugifiableSet = new Set();
eq(
  buildScript.generateUniqueId(unslugifiableSet, "!!!", "prod", 0),
  "prod-1",
  "generateUniqueId falls back to prefix when slugify produces empty string"
);

const longCollisionSet = new Set(["base", "base-2", "base-3", "base-4", "base-5"]);
eq(
  buildScript.generateUniqueId(longCollisionSet, "base", "prod", 0),
  "base-6",
  "generateUniqueId correctly handles long collision chains"
);

const nullSet = new Set();
eq(
  buildScript.generateUniqueId(nullSet, null, "prod", 99),
  "prod-100",
  "generateUniqueId falls back to prefix when rawName is null"
);
eq(
  buildScript.generateUniqueId(nullSet, undefined, "prod", 100),
  "prod-101",
  "generateUniqueId falls back to prefix when rawName is undefined"
);

/* 3b. ensureEventId -- events.json has no built-in id like
   products/bundles/reviews/social posts, so this is the guard that keeps
   "events.html#" + ev.id from shipping as "events.html#undefined". */
const eventIds1 = new Set();
const marketNoId = { name: "Landrum Farmers Market", date: "2026-09-12" };
eq(
  buildScript.ensureEventId(marketNoId, eventIds1, 0),
  "landrum-farmers-market-2026-09-12",
  "ensureEventId assigns a slug to an event with no id"
);
assert(
  marketNoId.id === "landrum-farmers-market-2026-09-12",
  "ensureEventId writes the id onto the event"
);
assert(
  eventIds1.has("landrum-farmers-market-2026-09-12"),
  "ensureEventId adds the new id to the used set"
);

const eventIds2 = new Set();
const marketA = { name: "Pride Market", date: "2026-06-06" };
const marketB = { name: "Pride Market", date: "2026-10-31" };
buildScript.ensureEventId(marketA, eventIds2, 0);
buildScript.ensureEventId(marketB, eventIds2, 1);
assert(marketA.id !== marketB.id, "ensureEventId gives two same-named events distinct ids");
eq(
  marketA.id,
  "pride-market-2026-06-06",
  "ensureEventId's slug for the first same-named event includes its date"
);
eq(
  marketB.id,
  "pride-market-2026-10-31",
  "ensureEventId's slug for the second same-named event includes its date"
);

const eventIds3 = new Set(["hand-picked-slug"]);
const marketWithId = { name: "Renamed Market", date: "2026-11-01", id: "hand-picked-slug" };
eq(
  buildScript.ensureEventId(marketWithId, eventIds3, 0),
  "hand-picked-slug",
  "ensureEventId never rewrites an id that's already there"
);
assert(
  marketWithId.id === "hand-picked-slug",
  "ensureEventId leaves the existing id on the event untouched"
);

/* 4. variantPriceRange */
const noVariants = { price: 20.0 };
eq(
  buildScript.variantPriceRange(noVariants),
  { low: 20.0, high: 20.0, offerCount: 1 },
  "variantPriceRange handles single price product"
);

const prodWithVariants = {
  price: 20.0,
  variants: {
    options: [
      { label: "S", priceDelta: 0 },
      { label: "L", priceDelta: 5.0 }
    ]
  }
};
eq(
  buildScript.variantPriceRange(prodWithVariants),
  { low: 20.0, high: 25.0, offerCount: 2 },
  "variantPriceRange calculates min and max prices"
);

const negativeDeltaVariants = {
  price: 20.0,
  variants: {
    options: [
      { label: "Sample", priceDelta: -5.0 },
      { label: "Full", priceDelta: 10.0 }
    ]
  }
};
eq(
  buildScript.variantPriceRange(negativeDeltaVariants),
  { low: 15.0, high: 30.0, offerCount: 2 },
  "variantPriceRange supports negative price deltas"
);

const soldOutVariantMix = {
  price: 20.0,
  variants: {
    options: [
      { label: "1oz", priceDelta: -6, soldOut: true },
      { label: "2oz", priceDelta: 0 },
      { label: "4oz", priceDelta: 8 }
    ]
  }
};
eq(
  buildScript.variantPriceRange(soldOutVariantMix),
  { low: 20.0, high: 28.0, offerCount: 2 },
  "variantPriceRange excludes sold-out options from range and offerCount"
);

const allSoldOutVariants = {
  price: 20.0,
  variants: {
    options: [
      { label: "1oz", priceDelta: -6, soldOut: true },
      { label: "2oz", priceDelta: 0, soldOut: true }
    ]
  }
};
eq(
  buildScript.variantPriceRange(allSoldOutVariants),
  { low: 14.0, high: 20.0, offerCount: 2 },
  "variantPriceRange falls back to the full option list when every option is sold out"
);

/* 5. stripMarkersInsideAttributes */
const attrHtml = '<input placeholder="<!--YL:key-->injected text<!--/YL:key-->">';
eq(
  buildScript.stripMarkersInsideAttributes(attrHtml),
  '<input placeholder="injected text">',
  "stripMarkersInsideAttributes removes YL markers inside quotes"
);

const elementHtml = "<div><!--YL:key-->element text<!--/YL:key--></div>";
eq(
  buildScript.stripMarkersInsideAttributes(elementHtml),
  "<div><!--YL:key-->element text<!--/YL:key--></div>",
  "stripMarkersInsideAttributes preserves element-level comment markers"
);

/* 6. bundlePricing */
const mockProductsMap = {
  "salve-1": { price: 15.0 },
  "soak-1": { price: 20.0, originalPrice: 20.0 }
};
const validBundle = {
  productIds: ["salve-1", "soak-1"],
  discountPercent: 10
};
eq(
  buildScript.bundlePricing(validBundle, mockProductsMap),
  { fullPrice: 35.0, bundlePrice: 31.5 },
  "bundlePricing calculates component sum and discount"
);

/* A hand-set `price` wins over discountPercent; fullPrice stays the sum of
   the parts, because it is the crossed-out "was" price on the card. */
eq(
  buildScript.bundlePricing(
    { productIds: ["salve-1", "soak-1"], discountPercent: 10, price: 30 },
    mockProductsMap
  ),
  { fullPrice: 35.0, bundlePrice: 30 },
  "bundlePricing prefers an explicit bundle price over the percentage"
);
eq(
  buildScript.bundlePricing(
    { productIds: ["salve-1", "soak-1"], discountPercent: 10, price: 0 },
    mockProductsMap
  ),
  { fullPrice: 35.0, bundlePrice: 31.5 },
  "bundlePricing falls back to the percentage when the price is absent or 0"
);

/* assertBundlePricesSane: a set that is not a saving must stop the build. */
function bundleSaneError(bundle) {
  try {
    buildScript.assertBundlePricesSane([bundle], mockProductsMap);
    return null;
  } catch (e) {
    return e.message;
  }
}
assert(
  /must be cheaper/.test(
    bundleSaneError({ id: "no-saving", productIds: ["salve-1", "soak-1"], price: 35 }) || ""
  ),
  "assertBundlePricesSane throws when the set costs the same as its parts"
);
assert(
  /must be cheaper/.test(
    bundleSaneError({ id: "costlier", productIds: ["salve-1", "soak-1"], price: 40 }) || ""
  ),
  "assertBundlePricesSane throws when the set costs more than its parts"
);
assert(
  bundleSaneError({ id: "fine", productIds: ["salve-1", "soak-1"], price: 31 }) === null,
  "assertBundlePricesSane accepts a set priced inside the usual discount band"
);

const invalidBundle = {
  productIds: ["salve-1", "non-existent-product"]
};
eq(
  buildScript.bundlePricing(invalidBundle, mockProductsMap),
  null,
  "bundlePricing returns null for missing product references"
);

/* 7. readJson, readText, writeFile */
const realProductsJson = buildScript.readJson("assets/data/products.json");
assert(
  realProductsJson && Array.isArray(realProductsJson.products),
  "readJson parses canonical products.json"
);

const tempTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-bsd-write-"));
try {
  const tempRelPath = "tmp/build-site-data-test-temp.txt";
  buildScript.writeFile(tempRelPath, "temporary test content", tempTmpDir);

  const readBack = buildScript.readText(tempRelPath, undefined, tempTmpDir);
  eq(readBack, "temporary test content", "writeFile and readText function correctly");
} finally {
  fs.rmSync(tempTmpDir, { recursive: true, force: true });
}

/* 8. Form endpoints (action="...") are re-injectable every build.
   These can't go through <!--YL:key--> markers -- an HTML comment inside a
   quoted attribute isn't a comment, so cleanAttributeMarkers() strips it and
   the next build has nothing left to match. Matching the attribute itself is
   what keeps a CMS edit reaching the page more than once. */
const formHtml =
  '<form class="footer-signup-form" action="YOUR_KIT_FORM_ACTION_URL" method="post"></form>' +
  '<div class="contact-form-col">' +
  '<form action="https://formspree.io/f/YOUR_FORM_ID" method="POST" class="contact-form"></form>' +
  "</div>" +
  '<form class="other-form" action="keep-me"></form>';
const injected = buildScript.setFormAction(
  buildScript.setFormAction(formHtml, "footer-signup-form", "https://kit.com/f/abc"),
  "contact-form",
  "https://formspree.io/f/mabcdefg"
);
assert(
  injected.indexOf('class="footer-signup-form" action="https://kit.com/f/abc"') !== -1,
  "setFormAction rewrites the newsletter form action"
);
assert(
  injected.indexOf('action="https://formspree.io/f/mabcdefg"') !== -1,
  "setFormAction rewrites the contact form action (attribute before class)"
);
assert(
  injected.indexOf('class="other-form" action="keep-me"') !== -1,
  "setFormAction leaves unrelated forms alone"
);
assert(
  injected.indexOf('class="contact-form-col"') !== -1,
  'setFormAction matches whole class tokens ("contact-form" is not "contact-form-col")'
);
// Re-running must be a no-op, and must be able to walk the value back to the
// placeholder when the CMS field is cleared again.
eq(
  buildScript.setFormAction(injected, "contact-form", "https://formspree.io/f/mabcdefg"),
  injected,
  "setFormAction is idempotent"
);
assert(
  buildScript
    .setFormAction(injected, "footer-signup-form", "YOUR_KIT_FORM_ACTION_URL")
    .indexOf('action="YOUR_KIT_FORM_ACTION_URL"') !== -1,
  "setFormAction restores the placeholder when the CMS field is cleared"
);

/* 9. PDP Merchandising Helper Functions */
const freshnessBadgeHtml = buildScript.renderFreshnessBadgeHtml();
assert(
  freshnessBadgeHtml.indexOf("pdp-freshness-badge") !== -1 &&
    freshnessBadgeHtml.indexOf("Poured in Landrum, SC · Small-Batch Promise") !== -1,
  "renderFreshnessBadgeHtml generates small-batch promise trust badge"
);

const testApothecaryProd = {
  id: "test-salve",
  name: "Test Botanical Salve",
  category: "salves",
  price: 19.99,
  image: "assets/img/frankincense-salve.jpg",
  blurb: "Handcrafted salve test.",
  scentProfile: {
    top: "Lavender, Bergamot",
    heart: "Chamomile, Tea Tree",
    base: "Frankincense, Beeswax",
    intensity: "Medium",
    intensityScore: 3
  },
  usageGuide: {
    howToApply: "Massage a small amount into skin.",
    storage: "Store in cool dry place. Shelf life 6-12 months.",
    patchTest: "Apply small dab to inner wrist 24 hours prior to use."
  }
};

const scentProfileMarkup = buildScript.renderScentProfileHtml(testApothecaryProd);
assert(
  scentProfileMarkup.indexOf("pdp-scent-profile") !== -1 &&
    scentProfileMarkup.indexOf("Lavender, Bergamot") !== -1 &&
    scentProfileMarkup.indexOf("Chamomile, Tea Tree") !== -1 &&
    scentProfileMarkup.indexOf("Frankincense, Beeswax") !== -1 &&
    scentProfileMarkup.indexOf("Intensity:") !== -1 &&
    scentProfileMarkup.indexOf("width:60%;") !== -1 &&
    scentProfileMarkup.indexOf('role="meter"') !== -1 &&
    scentProfileMarkup.indexOf(
      'class="pdp-intensity-link" href="../shop.html?intensity=Medium"'
    ) !== -1,
  "renderScentProfileHtml generates note pyramid, role=meter intensity badge, and sibling intensity link"
);

const bourbonFactsHtml = buildScript.renderPdpGoodToKnowHtml(
  {
    id: "beard-salve",
    category: "salves",
    scent: "Bourbon & Vanilla",
    tags: ["vegan", "essential-oil-free", "sensitive-safe"]
  },
  "2 oz"
);
assert(
  bourbonFactsHtml.indexOf(
    '<a class="pdp-fact-link" href="../shop.html?scent=Bourbon%20%26%20Vanilla">Bourbon &amp; Vanilla'
  ) !== -1,
  "renderPdpGoodToKnowHtml URL-encodes scent query param and HTML-escapes label for Bourbon & Vanilla"
);
assert(
  bourbonFactsHtml.indexOf('<a class="pdp-fact-link" href="../shop.html?tags=vegan">Vegan') !==
    -1 &&
    bourbonFactsHtml.indexOf(
      '<a class="pdp-fact-link" href="../shop.html?tags=essential-oil-free">Essential Oil Free'
    ) !== -1 &&
    bourbonFactsHtml.indexOf(
      '<a class="pdp-fact-link" href="../shop.html?tags=sensitive-safe">Sensitive Safe'
    ) !== -1,
  "renderPdpGoodToKnowHtml renders allowlisted tags as shop filter anchor pills"
);

const giftCardFactsHtml = buildScript.renderPdpGoodToKnowHtml(
  {
    id: "yallternative-gift-card",
    category: "gift-cards",
    tags: ["instant-delivery"]
  },
  ""
);
assert(
  giftCardFactsHtml.indexOf("<dd>Instant delivery</dd>") !== -1 &&
    giftCardFactsHtml.indexOf("?tags=instant-delivery") === -1,
  "renderPdpGoodToKnowHtml keeps non-filterable instant-delivery tag as plain text"
);

const usageAccordionMarkup = buildScript.renderUsageAccordionsHtml(testApothecaryProd);
assert(
  usageAccordionMarkup.indexOf('<details class="pdp-accordion">') !== -1 &&
    usageAccordionMarkup.indexOf("How to Apply") !== -1 &&
    usageAccordionMarkup.indexOf("Storage &amp; Shelf Life") !== -1 &&
    usageAccordionMarkup.indexOf("Patch Test Guidelines") !== -1 &&
    usageAccordionMarkup.indexOf("Massage a small amount into skin.") !== -1,
  "renderUsageAccordionsHtml generates accessible details accordions"
);

const pdpHtmlOutput = buildScript.renderProductPdpHtml(
  testApothecaryProd,
  "https://yallternativeliving.com",
  "Salves & Balms"
);
assert(
  pdpHtmlOutput.indexOf("<!DOCTYPE html>") !== -1 &&
    pdpHtmlOutput.indexOf('class="pdp-page"') !== -1 &&
    pdpHtmlOutput.indexOf("pdp-freshness-badge") !== -1 &&
    pdpHtmlOutput.indexOf("pdp-scent-profile") !== -1 &&
    pdpHtmlOutput.indexOf("pdp-accordion") !== -1 &&
    pdpHtmlOutput.indexOf('href="../shop.html#salves"') !== -1,
  "renderProductPdpHtml generates complete PDP page with 4-tier breadcrumb markup"
);
assert(
  pdpHtmlOutput.indexOf("#category-salves") === -1,
  "PDP category breadcrumb has no dead #category- prefix"
);

/* Product pages are real, indexable pages (the H-15 doorway decision was
   reversed on 2026-09-01): self-canonical, no noindex, no redirect, and they
   carry their own Product + BreadcrumbList JSON-LD. */
assert(
  pdpHtmlOutput.indexOf('name="robots"') === -1 || pdpHtmlOutput.indexOf('content="noindex') === -1,
  "PDP is indexable (no noindex robots meta)"
);
assert(
  pdpHtmlOutput.indexOf("window.location.replace") === -1,
  "PDP no longer redirects to shop.html"
);
assert(
  pdpHtmlOutput.indexOf(
    '<link rel="canonical" href="https://yallternativeliving.com/products/' +
      testApothecaryProd.id +
      '.html">'
  ) !== -1,
  "PDP canonicalises to itself"
);
{
  const ldBlocks =
    pdpHtmlOutput.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) || [];
  const parsed = ldBlocks.map((b) =>
    JSON.parse(b.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, ""))
  );
  assert(
    parsed.some(
      (ld) =>
        (ld["@type"] === "Product" && ld.offers) ||
        (ld["@type"] === "ProductGroup" && Array.isArray(ld.hasVariant) && ld.hasVariant.length > 1)
    ),
    "PDP carries Product or ProductGroup JSON-LD with offers"
  );
  assert(
    parsed.some((ld) => ld["@type"] === "BreadcrumbList"),
    "PDP carries BreadcrumbList JSON-LD"
  );
}
assert(
  pdpHtmlOutput.indexOf('class="pdp-variant-group') !== -1 ||
    !(testApothecaryProd.variants && testApothecaryProd.variants.options),
  "PDP renders a radio-button variant picker when the product has variants"
);
assert(
  pdpHtmlOutput.indexOf('id="pdpAddToCart"') !== -1 ||
    testApothecaryProd.comingSoon ||
    testApothecaryProd.stock === 0,
  "PDP renders a real Add to Cart button"
);

/* Meta descriptions are truncated at a word boundary; the visible blurb is
   not. */
const longDescProd = Object.assign({}, testApothecaryProd, {
  description:
    "Calendula, arnica and five other botanicals in a beeswax base for cracked hands, " +
    "windburn, razor bumps, dry cuticles, scraped knees and every other rough patch a " +
    "Southern summer can hand you, poured in very small batches in Landrum South Carolina."
});
const longDescPdp = buildScript.renderProductPdpHtml(
  longDescProd,
  "https://yallternativeliving.com",
  "Salves & Balms"
);
const metaDescMatch = longDescPdp.match(/<meta name="description" content="([^"]*)">/);
assert(Boolean(metaDescMatch), "PDP emits a meta description");
assert(
  metaDescMatch && metaDescMatch[1].length <= 155,
  "PDP meta description is trimmed to 155 characters or fewer"
);
assert(
  metaDescMatch && /\u2026$/.test(metaDescMatch[1]) && !/\s\u2026$/.test(metaDescMatch[1]),
  "PDP meta description is cut at a word boundary and ellipsised"
);
assert(
  longDescPdp.indexOf("poured in very small batches in Landrum South Carolina.") !== -1,
  "the visible on-page description keeps the full text"
);

/* A negative price delta means the advertised price is the cheapest buyable
   variant, not the base price (frankincense-salve's 1oz option is -$6). */
const deltaProd = {
  id: "delta-salve",
  name: "Delta Salve",
  price: 19.99,
  image: "assets/img/x.jpg",
  blurb: "b",
  variants: { name: "Size", options: [{ label: "2oz" }, { label: "1oz", priceDelta: -6 }] }
};
const deltaPdp = buildScript.renderProductPdpHtml(
  deltaProd,
  "https://yallternativeliving.com",
  "Salves & Balms"
);
assert(
  deltaPdp.indexOf('<meta property="product:price:amount" content="13.99">') !== -1,
  "og price is the cheapest buyable variant, not the base price"
);
/* The PDP's competing microdata Product entity is gone (audit C, finding
   L5): the page carried a thin second Product with a flat price alongside
   the complete JSON-LD one, and on this exact shape they disagreed -- the
   microdata said 19.99 while the JSON-LD declared an AggregateOffer of
   13.99-19.99. The visible headline is still the pre-selected option; it
   just is not a schema.org claim any more. */
assert(
  deltaPdp.indexOf("itemprop=") === -1 && deltaPdp.indexOf("itemscope") === -1,
  "no schema.org microdata is emitted alongside the JSON-LD Product"
);
assert(
  deltaPdp.indexOf('<span class="pdp-price-value">19.99</span>') !== -1,
  "visible headline price is the pre-selected option's price (2oz at 19.99); the range lives in JSON-LD"
);
(function testPdpLoyaltyBadge() {
  const priceRowMatch = deltaPdp.match(/<div class="pdp-price-row">([\s\S]*?)<\/div>/);
  assert(
    priceRowMatch &&
      priceRowMatch[1].indexOf(
        '<span class="alt-points-badge" data-i18n-tpl="tpl.earnPoints" data-i18n-vars="'
      ) !== -1 &&
      priceRowMatch[1].indexOf(">★ Earn 19 Alt-Points</span>") !== -1,
    "renderProductPdpHtml renders .alt-points-badge with data-i18n-tpl=tpl.earnPoints inside .pdp-price-row"
  );
  const customPdp = buildScript.renderProductPdpHtml(
    deltaProd,
    "https://yallternativeliving.com",
    "Salves & Balms",
    {},
    {},
    null,
    {
      site: {
        enableLoyaltyPoints: true,
        loyaltyPointsPerDollar: 2,
        loyaltyPointsName: "Hex Points",
        loyaltyBadgeEmoji: "🌙"
      }
    }
  );
  assert(
    customPdp.indexOf(
      '<span class="alt-points-badge" data-i18n-tpl="tpl.earnPoints" data-i18n-vars="{&quot;emoji&quot;:&quot;🌙&quot;,&quot;points&quot;:&quot;38&quot;,&quot;unit&quot;:&quot;Hex Points&quot;}">🌙 Earn 38 Hex Points</span>'
    ) !== -1,
    "renderProductPdpHtml respects custom loyalty rate, name, and emoji"
  );
  const disabledPdp = buildScript.renderProductPdpHtml(
    deltaProd,
    "https://yallternativeliving.com",
    "Salves & Balms",
    {},
    {},
    null,
    { site: { enableLoyaltyPoints: false } }
  );
  assert(
    disabledPdp.indexOf("alt-points-badge") === -1,
    "renderProductPdpHtml omits .alt-points-badge when enableLoyaltyPoints is false"
  );
  const repoRoot = path.resolve(__dirname, "..");
  const liveContent = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "assets/data/content.json"), "utf8")
  );
  const liveProducts = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "assets/data/products.json"), "utf8")
  );
  const liveLoyaltyEnabled = !(
    liveContent &&
    liveContent.site &&
    liveContent.site.enableLoyaltyPoints === false
  );
  const pdpFiles = fs
    .readdirSync(path.join(repoRoot, "products"))
    .filter((f) => f.endsWith(".html"));
  eq(
    pdpFiles.length,
    (liveProducts.products || []).length,
    "generated products/*.html count matches live products.json"
  );
  const mismatchedBadge = pdpFiles.filter((f) => {
    const html = fs.readFileSync(path.join(repoRoot, "products", f), "utf8");
    const row = html.match(/<div class="pdp-price-row">([\s\S]*?)<\/div>/);
    const hasBadge =
      !!row && row[1].indexOf('class="alt-points-badge" data-i18n-tpl="tpl.earnPoints"') !== -1;
    return hasBadge !== liveLoyaltyEnabled;
  });
  eq(
    mismatchedBadge,
    [],
    liveLoyaltyEnabled
      ? "every generated products/*.html contains .alt-points-badge with data-i18n-tpl=tpl.earnPoints inside .pdp-price-row"
      : "every generated products/*.html omits .alt-points-badge when site.enableLoyaltyPoints is false"
  );
})();

/* The buy box comes before the description, in the SOURCE. The description
   used to sit between the price and the size pills, which put Add to Cart
   below the first screen on every phone (0 of 22 pages at 390x844; rendered
   audit 2026-12-11). Asserted on source order because that is what a screen
   reader and a keyboard follow; a CSS `order` would pass a screenshot and
   fail them. */
(function () {
  const at = function (needle) {
    return deltaPdp.indexOf(needle);
  };
  const price = at('class="pdp-price-row"');
  const pills = at('class="pdp-variant-group');
  const actions = at('class="pdp-actions"');
  const add = at('id="pdpAddToCart"');
  const dispatch = at('id="pdpDispatch"');
  const blurb = at('class="pdp-blurb"');
  const trust = at('class="pdp-trust"');
  assert(
    [price, pills, actions, add, dispatch, blurb, trust].every(function (i) {
      return i !== -1;
    }),
    "PDP has a price row, size pills, the buy buttons, a dispatch slot, a description and a trust list"
  );
  assert(
    price < pills && pills < actions && actions < add && add < blurb && blurb < trust,
    "PDP source order: price, size pills, Add to Cart, then the description"
  );
  assert(
    add < dispatch,
    "the script-filled dispatch badge sits below the buy buttons, where filling it cannot move them"
  );
  eq(
    deltaPdp.split('class="pdp-blurb"').length - 1,
    1,
    "the description is rendered once (moved, not duplicated)"
  );
})();

/* "Fit notes & sizing help" (uncharted) vs "Size & fit guide" (charted)
   beside an apparel page's size pills. */
(function () {
  const tee = {
    id: "fit-tee",
    name: "Y'allternative Fit Tee",
    category: "apparel",
    price: 30,
    image: "assets/img/x.jpg",
    blurb: "b",
    variants: { name: "Size", options: [{ label: "S", soldOut: true }, { label: "M" }] },
    usageGuide: { howToApply: "Runs true to size.", storage: "Wash cold.", patchTest: "Cotton." }
  };
  const teePdp = buildScript.renderProductPdpHtml(
    tee,
    "https://yallternativeliving.com",
    "Apparel"
  );
  const link = '<a class="pdp-size-guide-link" href="#pdpFitGuide">Fit notes &amp; sizing help</a>';
  const group = teePdp.slice(
    teePdp.indexOf('<fieldset class="pdp-variant-group'),
    teePdp.indexOf("</fieldset>")
  );
  assert(
    group.indexOf(link) !== -1 && group.indexOf("Size &amp; fit guide") === -1,
    "uncharted apparel PDP: renders Fit notes & sizing help instead of Size & fit guide"
  );
  assert(
    group.indexOf(link) > group.lastIndexOf('type="radio"') &&
      group.indexOf("<legend>") < group.indexOf(link) &&
      group.slice(group.indexOf("<legend>"), group.indexOf("</legend>")).indexOf("<a ") === -1,
    "the link comes after the radios and is not inside the legend (it must not be read as the group's name)"
  );
  eq(
    teePdp.split('id="pdpFitGuide"').length - 1,
    1,
    "apparel PDP: exactly one element carries the id the link points at"
  );
  assert(
    /<details class="pdp-accordion" id="pdpFitGuide">\s*<summary class="pdp-accordion-summary"><span>How to Wear &amp; Fit<\/span>/.test(
      teePdp
    ),
    "the link's target is the How to Wear & Fit accordion"
  );
  const expectedMailto =
    'href="mailto:hello@yallternativeliving.com?subject=Measurement%20request%3A%20Y&#39;allternative%20Fit%20Tee"';
  assert(
    teePdp.indexOf('class="pdp-fit-help"') !== -1 &&
      teePdp.indexOf('<link rel="stylesheet" href="/assets/css/pdp-fit-help.css">') !== -1 &&
      teePdp.indexOf("pdp-allergen.css") === -1 &&
      teePdp.indexOf("Need exact measurements?") !== -1 &&
      teePdp.indexOf(expectedMailto) !== -1 &&
      teePdp.indexOf('href="../contact.html">Contact form</a>') !== -1 &&
      teePdp.indexOf("customer covers exchange shipping") !== -1 &&
      teePdp.indexOf('href="../policies.html">Full shipping &amp; returns policy</a>') !== -1,
    "uncharted apparel PDP: includes measurement-inquiry fallback, emits pdp-fit-help.css, omits static pdp-allergen.css, and includes encoded/escaped mailto, contact link, and exchange-shipping policy notice"
  );
  assert(
    /value="S"[^>]* data-sold-out="true">/.test(group) &&
      !/value="S"[^>]* disabled/.test(group) &&
      /value="M"[^>]* checked>/.test(group),
    "apparel PDP: a sold-out size is selectable with data-sold-out and the first open size is preselected"
  );

  const charted = Object.assign({}, tee, {
    id: "fit-tee-chart",
    sizeChart: { rows: [{ size: "M", chest: "40", length: "28" }] }
  });
  const chartedPdp = buildScript.renderProductPdpHtml(
    charted,
    "https://yallternativeliving.com",
    "Apparel"
  );
  assert(
    chartedPdp.indexOf('href="#pdpSizeChart">Size &amp; fit guide</a>') !== -1 &&
      chartedPdp.indexOf('<section class="pdp-size-chart" id="pdpSizeChart"') !== -1 &&
      chartedPdp.indexOf('<link rel="stylesheet" href="/assets/css/pdp-size-chart.css">') !== -1 &&
      chartedPdp.indexOf('id="pdpFitGuide"') === -1 &&
      chartedPdp.indexOf('class="pdp-fit-help"') === -1,
    "a product with a size chart links to the chart as Size & fit guide, emits pdp-size-chart.css, and omits the uncharted fallback"
  );
  assert(
    teePdp.indexOf("pdp-size-chart.css") === -1 && deltaPdp.indexOf("pdp-size-chart.css") === -1,
    "products without sizeChart.rows do not emit pdp-size-chart.css"
  );

  assert(
    deltaPdp.indexOf("pdp-size-guide-link") === -1 &&
      deltaPdp.indexOf('id="pdpFitGuide"') === -1 &&
      deltaPdp.indexOf('class="pdp-fit-help"') === -1,
    "a non-apparel PDP with a Size picker gets no fit link, no stray target id, and no sizing fallback"
  );
  const bare = Object.assign({}, tee, { id: "fit-tee-bare" });
  delete bare.usageGuide;
  assert(
    buildScript
      .renderProductPdpHtml(bare, "https://yallternativeliving.com", "Apparel")
      .indexOf("pdp-size-guide-link") === -1,
    "apparel with neither fit notes nor a size chart gets no link to nowhere"
  );
})();

/* 10. Google Merchant Rich Product JSON-LD & BreadcrumbList (R5) */
const singlePriceProd = {
  id: "lavender-salve",
  name: "Pure Lavender Salve",
  category: "salves",
  price: 16.5,
  image: "assets/img/lavender-salve.jpg",
  images: ["assets/img/lavender-salve-alt.jpg"],
  blurb: "Gentle lavender bedtime salve.",
  inStock: true
};

const singlePriceLd = buildScript.generateProductJsonLd(
  singlePriceProd,
  "https://yallternativeliving.com",
  "Salves & Balms"
);

eq(singlePriceLd["@context"], "https://schema.org", "generateProductJsonLd sets schema context");
eq(singlePriceLd["@type"], "Product", "generateProductJsonLd sets @type to Product");
eq(singlePriceLd.name, "Pure Lavender Salve", "generateProductJsonLd sets name");
eq(singlePriceLd.sku, "lavender-salve", "generateProductJsonLd sets sku");
eq(singlePriceLd.mpn, "lavender-salve", "generateProductJsonLd sets mpn");
eq(singlePriceLd.category, "Salves & Balms", "generateProductJsonLd sets category");
eq(
  singlePriceLd.image,
  [
    "https://yallternativeliving.com/assets/img/lavender-salve.jpg",
    "https://yallternativeliving.com/assets/img/lavender-salve-alt.jpg"
  ],
  "generateProductJsonLd aggregates all image URLs into array"
);
eq(
  singlePriceLd.brand,
  { "@type": "Brand", name: "Y'allternative Living" },
  "generateProductJsonLd sets Brand"
);
eq(singlePriceLd.offers["@type"], "Offer", "Single-price product generates Offer schema");
eq(singlePriceLd.offers.price, "16.50", "Offer price formatted to 2 decimal places");
eq(singlePriceLd.offers.priceCurrency, "USD", "Offer priceCurrency is USD");
eq(
  singlePriceLd.offers.availability,
  "https://schema.org/InStock",
  "In-stock product availability is InStock"
);
/* The return policy is gated by category, because policies.html has two.
   Opened salves, scrubs, balms and soaks are FINAL SALE; only unworn apparel
   and still-sealed goods can be exchanged, within 14 days, at the buyer's
   postage cost. Every PDP used to advertise the 14-day window regardless --
   a return right promised to Google Shopping on exactly the products where
   the shop refuses it (live audit M4). */
eq(
  singlePriceLd.offers.hasMerchantReturnPolicy,
  {
    "@type": "MerchantReturnPolicy",
    applicableCountry: "US",
    returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted",
    merchantReturnLink: "https://yallternativeliving.com/policies.html"
  },
  "a final-sale category (salves) declares MerchantReturnNotPermitted, with no window/method/fee to contradict it"
);

const apparelLd = buildScript.generateProductJsonLd(
  {
    id: "test-tee",
    name: "Test Tee",
    category: "apparel",
    price: 25,
    image: "assets/img/test-tee.jpg",
    inStock: true
  },
  "https://yallternativeliving.com",
  "Apparel"
);
eq(
  apparelLd.offers.hasMerchantReturnPolicy,
  {
    "@type": "MerchantReturnPolicy",
    applicableCountry: "US",
    returnPolicyCategory: "https://schema.org/MerchantReturnFiniteReturnWindow",
    merchantReturnDays: 14,
    returnMethod: "https://schema.org/ReturnByMail",
    returnFees: "https://schema.org/ReturnFeesCustomerResponsibility",
    itemCondition: "https://schema.org/NewCondition",
    merchantReturnLink: "https://yallternativeliving.com/policies.html"
  },
  "apparel keeps the real 14-day exchange window policies.html actually offers, with customer-paid return postage"
);
assert(
  Array.isArray(singlePriceLd.offers.shippingDetails) &&
    singlePriceLd.offers.shippingDetails.length === 1 &&
    singlePriceLd.offers.shippingDetails[0]["@type"] === "OfferShippingDetails" &&
    singlePriceLd.offers.shippingDetails[0].shippingRate.value === "10.00" &&
    !("freeShippingThreshold" in singlePriceLd.offers.shippingDetails[0]),
  "generateProductJsonLd attaches valid Schema.org OfferShippingDetails without invalid properties"
);
eq(
  singlePriceLd.aggregateRating,
  undefined,
  "generateProductJsonLd omits aggregateRating when product has no rating and no reviews"
);

const reviewOnlyLd = buildScript.generateProductJsonLd(
  singlePriceProd,
  "https://yallternativeliving.com",
  "Salves",
  [
    { name: "Meg", rating: 5, text: "Great scrub!", date: "2026-03-01" },
    { name: "CJ", rating: 5, text: "Smells amazing!", date: "2025-11-12" }
  ]
);
eq(
  reviewOnlyLd.aggregateRating,
  {
    "@type": "AggregateRating",
    ratingValue: 5,
    reviewCount: 2,
    bestRating: "5",
    worstRating: "1"
  },
  "generateProductJsonLd derives aggregateRating from productReviews when product.rating is unset"
);

// Multi-variant product JSON-LD -> ProductGroup with hasVariant
const variantProd = {
  id: "potion-var",
  name: "Magic Potion",
  category: "potions",
  price: 20.0,
  blurb: "Hand-poured in a 2 oz bottle.",
  image: "assets/img/potion.jpg",
  variants: {
    name: "Size",
    options: [
      { label: "1 oz", priceDelta: -5.0 },
      { label: "2 oz", priceDelta: 0 },
      { label: "4 oz", priceDelta: 10.0, soldOut: true }
    ]
  },
  rating: {
    value: 4.9,
    count: 22
  }
};

const variantLd = buildScript.generateProductJsonLd(
  variantProd,
  "https://yallternativeliving.com",
  "Potions & Mists"
);
eq(variantLd["@type"], "ProductGroup", "Multi-variant product generates ProductGroup schema");
eq(variantLd.productGroupID, "potion-var", "ProductGroup productGroupID matches product id");
eq(
  variantLd.variesBy,
  ["https://schema.org/size"],
  "Size variant maps variesBy to https://schema.org/size"
);
eq(variantLd.hasVariant.length, 3, "ProductGroup hasVariant matches option count");
eq(variantLd.hasVariant[0]["@type"], "Product", "hasVariant entries have @type Product");
eq(variantLd.hasVariant[0].sku, "potion-var-1-oz", "hasVariant sku matches feed g:id format");
eq(
  variantLd.hasVariant[0].url,
  "https://yallternativeliving.com/products/potion-var.html?variant=1%20oz",
  "hasVariant url includes encoded ?variant= parameter"
);
eq(variantLd.hasVariant[0].size, "1 oz", "Size variant attaches size property on hasVariant");
eq(
  variantLd.hasVariant[0].description,
  "Hand-poured in a 1 oz bottle.",
  "Size variant substitutes active size in hasVariant description"
);
eq(variantLd.hasVariant[0].offers["@type"], "Offer", "hasVariant carries individual Offer");
eq(variantLd.hasVariant[0].offers.price, "15.00", "hasVariant Offer price matches min variant");
eq(variantLd.hasVariant[1].offers.price, "20.00", "hasVariant Offer price matches base variant");
eq(variantLd.hasVariant[2].offers.price, "30.00", "hasVariant Offer price matches max variant");
eq(
  variantLd.hasVariant[2].offers.availability,
  "https://schema.org/OutOfStock",
  "soldOut variant Offer reports OutOfStock"
);
eq(
  variantLd.aggregateRating,
  {
    "@type": "AggregateRating",
    ratingValue: 4.9,
    reviewCount: 22,
    bestRating: "5",
    worstRating: "1"
  },
  "generateProductJsonLd attaches AggregateRating at the ProductGroup level"
);

// Amount multi-variant (e.g., Digital Gift Card) emits Product with AggregateOffer,
// omitting shippingDetails and hasMerchantReturnPolicy on both AggregateOffer and sub-offers.
const giftCardGroupLd = buildScript.generateProductJsonLd(
  {
    id: "yallternative-gift-card",
    name: "Digital Gift Card",
    category: "gift-cards",
    price: 10,
    image: "assets/img/gift-card.png",
    variants: {
      name: "Amount",
      options: [
        { label: "Preset $10", priceDelta: 0 },
        { label: "Preset $50", priceDelta: 40 }
      ]
    }
  },
  "https://yallternativeliving.com",
  "Gift Cards"
);
eq(giftCardGroupLd["@type"], "Product", "Gift card with Amount variants emits Product schema");
eq(giftCardGroupLd.variesBy, undefined, "Amount variant Product has no variesBy");
eq(giftCardGroupLd.hasVariant, undefined, "Amount variant Product has no hasVariant");
eq(giftCardGroupLd.offers["@type"], "AggregateOffer", "Amount variant Product uses AggregateOffer");
eq(giftCardGroupLd.offers.lowPrice, "10.00", "AggregateOffer lowPrice matches min amount");
eq(giftCardGroupLd.offers.highPrice, "50.00", "AggregateOffer highPrice matches max amount");
eq(giftCardGroupLd.offers.offerCount, 2, "AggregateOffer offerCount matches option count");
eq(giftCardGroupLd.offers.offers.length, 2, "AggregateOffer carries individual Offer entries");
eq(
  giftCardGroupLd.offers.offers[0].url,
  "https://yallternativeliving.com/products/yallternative-gift-card.html?variant=Preset%20%2410",
  "AggregateOffer sub-offer url includes encoded ?variant= parameter"
);
assert(
  !giftCardGroupLd.offers.shippingDetails &&
    !giftCardGroupLd.offers.hasMerchantReturnPolicy &&
    giftCardGroupLd.offers.offers.every((o) => !o.shippingDetails && !o.hasMerchantReturnPolicy),
  "Gift card omits shippingDetails and hasMerchantReturnPolicy on AggregateOffer and every sub-offer"
);

// Scent multi-variant (e.g., Shimmer Body Oil) maps to pattern + additionalProperty
const scentProd = {
  id: "shimmer-oil",
  name: "Shimmer Body Oil",
  category: "body",
  price: 19,
  image: "assets/img/shimmer-oil.jpg",
  inStock: true,
  variants: {
    name: "Scent",
    options: [
      { label: "Seduction", priceDelta: 0 },
      { label: "Y'all Means All", priceDelta: 0 },
      {
        label: "Coconut Barefoot & Dangerous",
        priceDelta: 0,
        pattern: "Coconut Barefoot & Dangerous Override"
      }
    ]
  }
};
const scentLd = buildScript.generateProductJsonLd(
  scentProd,
  "https://yallternativeliving.com",
  "Body Care"
);
eq(scentLd["@type"], "ProductGroup", "Scent multi-variant product emits ProductGroup");
eq(
  scentLd.variesBy,
  ["https://schema.org/pattern"],
  "Scent variant maps variesBy to https://schema.org/pattern"
);
eq(scentLd.hasVariant[0].pattern, "Seduction", "Scent variant sets pattern on hasVariant");
eq(
  scentLd.hasVariant[2].pattern,
  "Coconut Barefoot & Dangerous Override",
  "Per-option pattern override takes precedence over label"
);
eq(
  scentLd.hasVariant[0].additionalProperty,
  [{ "@type": "PropertyValue", name: "Scent", value: "Seduction" }],
  "Scent variant preserves customer-facing label in additionalProperty"
);

// Blend multi-variant (e.g., Protection Potion Keychain) maps to material + additionalProperty
const blendProd = {
  id: "protection-keychain",
  name: "Protection Potion Keychain",
  category: "potions",
  price: 8,
  image: "assets/img/protection-keychain.jpg",
  inStock: true,
  variants: {
    name: "Blend",
    options: [
      { label: "Black Lava & Pink Himalayan Salt (Protection + Self Love)", priceDelta: 0 },
      {
        label: "Black Lava Salt & Rosemary (Protect + Purify)",
        priceDelta: 0,
        material: "Black Lava Salt & Rosemary"
      }
    ]
  }
};
const blendLd = buildScript.generateProductJsonLd(
  blendProd,
  "https://yallternativeliving.com",
  "Potions & Mists"
);
eq(blendLd["@type"], "ProductGroup", "Blend multi-variant product emits ProductGroup");
eq(
  blendLd.variesBy,
  ["https://schema.org/material"],
  "Blend variant maps variesBy to https://schema.org/material"
);
eq(
  blendLd.hasVariant[0].material,
  "Black Lava & Pink Himalayan Salt (Protection + Self Love)",
  "Blend variant sets material on hasVariant"
);
eq(
  blendLd.hasVariant[1].material,
  "Black Lava Salt & Rosemary",
  "Per-option material override takes precedence over label"
);
eq(
  blendLd.hasVariant[1].additionalProperty,
  [
    {
      "@type": "PropertyValue",
      name: "Blend",
      value: "Black Lava Salt & Rosemary (Protect + Purify)"
    }
  ],
  "Blend variant preserves exact label in additionalProperty even when material is overridden"
);

// generateMerchantFeed handles Scent, Blend, Amount (excluded), overrides, and GMC length limits
const longPattern = "P".repeat(140);
const longMaterial = "M".repeat(250);
const feedXml = buildScript.generateMerchantFeed(
  [
    scentProd,
    blendProd,
    {
      id: "yallternative-gift-card",
      name: "Digital Gift Card",
      category: "gift-cards",
      price: 10,
      variants: {
        name: "Amount",
        options: [
          { label: "Preset $10", priceDelta: 0 },
          { label: "Preset $50", priceDelta: 40 }
        ]
      }
    },
    {
      id: "long-attr-test",
      name: "Long Attribute Test",
      category: "body",
      price: 15,
      inStock: true,
      variants: {
        name: "Scent",
        options: [
          { label: "Short", priceDelta: 0, pattern: longPattern, material: longMaterial },
          { label: "Other", priceDelta: 0, color: "Deep Plum" }
        ]
      }
    }
  ],
  { body: "Body Care", potions: "Potions & Mists", "gift-cards": "Gift Cards" },
  "https://yallternativeliving.com",
  { freeShippingThreshold: 40 }
);
const feedItems = feedXml.match(/<item>[\s\S]*?<\/item>/g) || [];
eq(
  feedItems.length,
  7,
  "generateMerchantFeed emits 3 scent + 2 blend + 2 long-attr items and excludes gift card"
);
assert(
  feedXml.indexOf("yallternative-gift-card") === -1,
  "generateMerchantFeed excludes yallternative-gift-card"
);
const scentFeedItems = feedItems.filter((it) =>
  it.includes("<g:item_group_id>shimmer-oil</g:item_group_id>")
);
eq(scentFeedItems.length, 3, "shimmer-oil emits 3 feed items");
assert(
  scentFeedItems[0].includes("<g:pattern>Seduction</g:pattern>") &&
    scentFeedItems[0].includes("<g:attribute_name>Scent</g:attribute_name>") &&
    scentFeedItems[0].includes("<g:attribute_value>Seduction</g:attribute_value>") &&
    scentFeedItems[2].includes("<g:pattern>Coconut Barefoot &amp; Dangerous Override</g:pattern>"),
  "Scent feed items emit g:pattern (with override support) and g:product_detail"
);
const blendFeedItems = feedItems.filter((it) =>
  it.includes("<g:item_group_id>protection-keychain</g:item_group_id>")
);
eq(blendFeedItems.length, 2, "protection-keychain emits 2 feed items");
assert(
  blendFeedItems.every(
    (it) =>
      it.includes("<g:age_group>adult</g:age_group>") &&
      it.includes("<g:gender>unisex</g:gender>") &&
      it.includes("<g:color>Black</g:color>") &&
      it.includes("<g:material>") &&
      it.includes("<g:attribute_name>Blend</g:attribute_name>") &&
      !it.includes("<g:size>")
  ),
  "Blend keychain feed items emit unique g:material and g:product_detail alongside required apparel tags"
);
const longItem = feedItems.find((it) => it.includes("<g:id>long-attr-test-short</g:id>"));
const longPatternMatch = longItem && longItem.match(/<g:pattern>([^<]+)<\/g:pattern>/);
const longMaterialMatch = longItem && longItem.match(/<g:material>([^<]+)<\/g:material>/);
eq(
  longPatternMatch ? longPatternMatch[1].length : 0,
  100,
  "generateMerchantFeed clamps g:pattern to 100 characters"
);
eq(
  longMaterialMatch ? longMaterialMatch[1].length : 0,
  200,
  "generateMerchantFeed clamps g:material to 200 characters"
);
const colorOverrideItem = feedItems.find((it) => it.includes("<g:id>long-attr-test-other</g:id>"));
assert(
  colorOverrideItem && colorOverrideItem.includes("<g:color>Deep Plum</g:color>"),
  "generateMerchantFeed emits per-option color override"
);

// Out of stock product
const oosProd = {
  id: "soldout-item",
  name: "Sold Out Item",
  category: "soaks",
  price: 18.0,
  inStock: false
};
const oosLd = buildScript.generateProductJsonLd(oosProd, "https://yallternativeliving.com");
eq(
  oosLd.offers.availability,
  "https://schema.org/OutOfStock",
  "OutOfStock availability when inStock is false"
);

const zeroStockProd = {
  id: "zero-stock-item",
  name: "Zero Stock Item",
  category: "soaks",
  price: 18.0,
  stock: 0
};
const zeroStockLd = buildScript.generateProductJsonLd(
  zeroStockProd,
  "https://yallternativeliving.com"
);
eq(
  zeroStockLd.offers.availability,
  "https://schema.org/OutOfStock",
  "OutOfStock availability when stock is 0"
);

// Pre-order / coming soon product
const preorderProd = {
  id: "coming-soon-item",
  name: "Coming Soon Item",
  category: "apparel",
  price: 35.0,
  comingSoon: true
};
const preorderLd = buildScript.generateProductJsonLd(
  preorderProd,
  "https://yallternativeliving.com"
);
eq(
  preorderLd.offers.availability,
  "https://schema.org/OutOfStock",
  "OutOfStock availability when comingSoon is true -- nothing is orderable yet (live audit M-5)"
);
assert(
  typeof preorderLd.offers.price === "string" && /^\d+\.\d{2}$/.test(preorderLd.offers.price),
  "a coming-soon offer still carries its price -- OutOfStock is about the purchase path, not the price"
);

// BreadcrumbList JSON-LD
const breadcrumbLd = buildScript.generateProductBreadcrumbJsonLd(
  singlePriceProd,
  "https://yallternativeliving.com",
  "Salves & Balms"
);
eq(breadcrumbLd["@context"], "https://schema.org", "generateProductBreadcrumbJsonLd sets context");
eq(
  breadcrumbLd["@type"],
  "BreadcrumbList",
  "generateProductBreadcrumbJsonLd sets @type to BreadcrumbList"
);
assert(
  Array.isArray(breadcrumbLd.itemListElement) && breadcrumbLd.itemListElement.length === 4,
  "generateProductBreadcrumbJsonLd generates 4-tier itemListElement"
);
eq(
  breadcrumbLd.itemListElement[0],
  {
    "@type": "ListItem",
    position: 1,
    name: "Home",
    item: "https://yallternativeliving.com/"
  },
  "Breadcrumb Tier 1 is Home"
);
eq(
  breadcrumbLd.itemListElement[1],
  {
    "@type": "ListItem",
    position: 2,
    name: "Shop",
    item: "https://yallternativeliving.com/shop.html"
  },
  "Breadcrumb Tier 2 is Shop"
);
eq(
  breadcrumbLd.itemListElement[2],
  {
    "@type": "ListItem",
    position: 3,
    name: "Salves & Balms",
    item: "https://yallternativeliving.com/shop.html#salves"
  },
  "Breadcrumb Tier 3 is Category (plain #<categoryId>, the anchor shop.html actually has)"
);
eq(
  breadcrumbLd.itemListElement[3],
  {
    "@type": "ListItem",
    position: 4,
    name: "Pure Lavender Salve",
    item: "https://yallternativeliving.com/products/lavender-salve.html"
  },
  "Breadcrumb Tier 4 is Product"
);

/* ---------- C-4: escaping into script and attribute contexts ---------- */
eq(
  buildScript.escapeJsonForScript('{"name":"</script><img src=x>"}'),
  '{"name":"\\u003c/script\\u003e\\u003cimg src=x\\u003e"}',
  "escapeJsonForScript neutralises </script> inside JSON"
);
eq(
  buildScript.escapeJsonForScript('{"a":"x & y"}'),
  '{"a":"x \\u0026 y"}',
  "escapeJsonForScript escapes ampersands as \\u0026 (round-trips to '&')"
);
eq(
  JSON.parse(buildScript.escapeJsonForScript(JSON.stringify({ c: "Salves & Balms" }))).c,
  "Salves & Balms",
  "escaped JSON-LD still parses back to the exact original text"
);
eq(
  JSON.parse(buildScript.escapeJsonForScript(JSON.stringify({ n: "</script><b>" }))).n,
  "</script><b>",
  "escaped JSON-LD round-trips a </script> payload byte for byte"
);
assert(
  buildScript
    .jsonLdScriptBlock({ "@type": "Product", name: "</script>" }, "")
    .indexOf("</script>\n") === -1,
  "jsonLdScriptBlock never emits a nested closing script tag from data"
);

eq(
  buildScript.jsStringLiteral('"; fetch("https://evil.example"); //'),
  '"\\"; fetch(\\"https://evil.example\\"); //"',
  "jsStringLiteral keeps an injected quote inside the JS string literal"
);
eq(
  buildScript.jsStringLiteral("</script><script>alert(1)</script>"),
  '"\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e"',
  "jsStringLiteral escapes < so the inline script block cannot be closed"
);
eq(
  JSON.parse(buildScript.jsStringLiteral("6a9687f6adddbc3447585d73")),
  "6a9687f6adddbc3447585d73",
  "jsStringLiteral round-trips a real Tawk.to property id"
);

/* ---------- C-4: content.json integration IDs are validated ---------- */
const originalExit = process.exit;
const originalError = console.error;
function siteIdsRejected(site) {
  let exited = false;
  process.exit = function () {
    exited = true;
    throw new Error("__exit__");
  };
  console.error = function () {};
  try {
    buildScript.validateSiteIds(site);
  } catch (e) {
    if (e.message !== "__exit__") throw e;
  } finally {
    process.exit = originalExit;
    console.error = originalError;
  }
  return exited;
}
/* "Show live chat" (site.enableLiveChat): off must ship the loader with EMPTY
   ids -- the loader's first guard then returns before requesting anything --
   rather than dropping the block, so the every-page/byte-identical gates in
   qa-check.js and the two approved CSP hashes (on/off) both keep holding. */
{
  const ids = { tawkToPropertyId: "6a9687f6adddbc3447585d73", tawkToWidgetId: "1k1e066pc" };
  const on = buildScript.renderTawkChatHtml(Object.assign({ enableLiveChat: true }, ids));
  const off = buildScript.renderTawkChatHtml(Object.assign({ enableLiveChat: false }, ids));
  const unset = buildScript.renderTawkChatHtml(ids);
  assert(on.indexOf('"6a9687f6adddbc3447585d73"') !== -1, "live chat on: property id is emitted");
  assert(
    off.indexOf("6a9687f6adddbc3447585d73") === -1 && off.indexOf("1k1e066pc") === -1,
    "live chat off: neither Tawk.to id reaches the page"
  );
  assert(
    /var propertyId = \/\*YL:site\.tawkToPropertyId\*\/ "" \/\*\/YL:site\.tawkToPropertyId\*\/;/.test(
      off
    ),
    "live chat off: the loader still ships, with an empty property id literal"
  );
  assert(off.indexOf("Tawk_LoadStart") !== -1, "live chat off: the block itself stays on the page");
  assert(
    unset.indexOf('"1k1e066pc"') !== -1,
    "live chat unset (older content.json): treated as on"
  );
}

/* Concern filters promise "Leave blank on a new one" in /admin; before
   2026-09-04 nothing generated one, so a blank id shipped a filter pill with
   data-concern="undefined" that matched nothing. */
{
  const gen = buildScript.generateUniqueId;
  const used = new Set();
  assert(
    gen(used, "Dry, Rough Skin", "concern", 0) === "dry-rough-skin",
    "a concern with no id gets one slugified from its name"
  );
  assert(
    gen(used, "Dry, Rough Skin", "concern", 1) === "dry-rough-skin-2",
    "two concerns with the same name get distinct ids"
  );
  const kept = new Set(["sleep-relaxation"]);
  assert(
    !kept.has("wind-down") && gen(kept, "Wind Down", "concern", 2) === "wind-down",
    "an existing concern id is left alone and never collides"
  );
}

assert(
  siteIdsRejected({ tawkToWidgetId: '"; fetch("https://evil.example"); //' }),
  "build refuses a Tawk.to widget id carrying a JS payload"
);
assert(
  siteIdsRejected({ tawkToPropertyId: "</script><script>alert(1)</script>" }),
  "build refuses a Tawk.to property id carrying markup"
);
assert(
  siteIdsRejected({ umamiWebsiteId: 'x" onload="alert(1)' }),
  "build refuses an Umami id that breaks out of its attribute"
);
assert(
  siteIdsRejected({ formspreeContactId: "../../evil" }),
  "build refuses a Formspree id with path characters"
);
assert(
  !siteIdsRejected({
    tawkToPropertyId: "6a9687f6adddbc3447585d73",
    tawkToWidgetId: "1k1e066pc",
    umamiWebsiteId: "YOUR_UMAMI_WEBSITE_ID",
    formspreeContactId: "xoeqevqv",
    formspreeReviewId: "xzebezbl",
    formspreeRestockId: "xwlklppo"
  }),
  "the real content.json values pass validation"
);
assert(!siteIdsRejected({ umamiWebsiteId: "" }), "empty ids mean 'not configured'");
assert(
  !siteIdsRejected({
    stripePublishableKey: "",
    turnstileSiteKey: ""
  }),
  "empty stripePublishableKey and turnstileSiteKey pass validation"
);
assert(
  !siteIdsRejected({
    stripePublishableKey: "pk_live_51AbCdEfGhIjKlMnOpQrStUvWxYz1234567890",
    turnstileSiteKey: "0x4AAAAAAGXyowaK4IwhuFdn"
  }),
  "valid pk_live_ Stripe key and 0x4... Turnstile key pass validation"
);
assert(
  !siteIdsRejected({
    stripePublishableKey: "pk_test_1234567890abcdef",
    turnstileSiteKey: "1x00000000000000000000AA"
  }),
  "valid pk_test_ Stripe key and Cloudflare 1x test Turnstile key pass validation"
);
assert(
  siteIdsRejected({ stripePublishableKey: "sk_live_51SecretKeyShouldNeverShip123456" }),
  "build refuses a Stripe sk_live_ secret key"
);
assert(
  siteIdsRejected({ stripePublishableKey: "sk_test_51SecretTestKeyShouldNeverShip123456" }),
  "build refuses a Stripe sk_test_ secret key"
);
assert(
  siteIdsRejected({ stripePublishableKey: "rk_live_51RestrictedKeyShouldNeverShip123456" }),
  "build refuses a Stripe rk_live_ restricted key"
);
assert(
  siteIdsRejected({ stripePublishableKey: "rk_test_51RestrictedTestKeyShouldNeverShip123456" }),
  "build refuses a Stripe rk_test_ restricted key"
);
assert(
  siteIdsRejected({ stripePublishableKey: "not-a-stripe-key" }),
  "build refuses a malformed stripePublishableKey"
);
assert(
  siteIdsRejected({ turnstileSiteKey: "not-a-turnstile-key" }),
  "build refuses a malformed turnstileSiteKey"
);
assert(
  siteIdsRejected({ turnstileSiteKey: '0x4AAAAAAGXyowaK4IwhuFdn" onclick="alert(1)' }),
  "build refuses a Turnstile key carrying markup"
);

/* Build-time auto-slug fallbacks for volumePricing, socialFeed, and quiz */
{
  const rules = [
    { id: "", name: "2 oz Salve Multi-Buy" },
    { id: "salves-2oz", name: "2 oz Salve Multi-Buy" },
    { id: "  ", name: "2 oz Salve Multi-Buy" }
  ];
  buildScript.assignVolumePricingIds(rules);
  eq(
    rules[0].id,
    "2-oz-salve-multi-buy",
    "assignVolumePricingIds generates slug for blank deal id"
  );
  eq(rules[1].id, "salves-2oz", "assignVolumePricingIds preserves existing deal id");
  eq(rules[2].id, "2-oz-salve-multi-buy-2", "assignVolumePricingIds deduplicates deal ids");

  const feed = {
    posts: [
      { id: "", caption: "Fresh lavender salve batch!" },
      { id: "fresh-lavender-salve-batch", caption: "Existing post with same slug" },
      { id: "", caption: "" }
    ]
  };
  buildScript.assignSocialFeedIds(feed);
  eq(
    feed.posts[0].id,
    "fresh-lavender-salve-batch-2",
    "assignSocialFeedIds avoids colliding with existing id later in the list"
  );
  eq(
    feed.posts[1].id,
    "fresh-lavender-salve-batch",
    "assignSocialFeedIds preserves existing post id"
  );
  eq(
    feed.posts[2].id,
    "social-3",
    "assignSocialFeedIds falls back to social-<n> when caption empty"
  );

  const quiz = {
    questions: [
      {
        id: "vibe",
        name: "quiz-vibe",
        title: "Step 1",
        options: [
          { value: "gothic-calm", label: "Southern Gothic Calm" },
          { value: "", label: "Forest Dusk" }
        ]
      },
      {
        id: "",
        name: "",
        title: "Preferred Scent",
        options: [
          { value: "", label: "Woodsy & Earthy" },
          { value: "", label: "Woodsy & Earthy" }
        ]
      }
    ]
  };
  buildScript.assignQuizIds(quiz);
  eq(quiz.questions[0].id, "vibe", "assignQuizIds preserves existing question id");
  eq(quiz.questions[0].name, "quiz-vibe", "assignQuizIds preserves existing question name");
  eq(
    quiz.questions[0].options[0].value,
    "gothic-calm",
    "assignQuizIds preserves existing option value"
  );
  eq(quiz.questions[0].options[1].value, "forest-dusk", "assignQuizIds fills blank option value");
  eq(quiz.questions[1].id, "preferred-scent", "assignQuizIds fills blank question id");
  eq(quiz.questions[1].name, "quiz-preferred-scent", "assignQuizIds fills blank question name");
  eq(quiz.questions[1].options[0].value, "woodsy-earthy", "assignQuizIds fills new option value");
  eq(
    quiz.questions[1].options[1].value,
    "woodsy-earthy-2",
    "assignQuizIds deduplicates option values within a question"
  );
}

/* ---------- ratings, availability, meta truncation ---------- */
eq(buildScript.clampRating(500, 5), 5, "clampRating caps a rating at 5");
eq(buildScript.clampRating(-2, 5), 0, "clampRating floors a rating at 0");
eq(buildScript.clampRating("not a number", 5), 5, "clampRating falls back for non-numeric input");
eq(buildScript.clampRating(4.5, 5), 4.5, "clampRating leaves a valid rating alone");

eq(
  buildScript.schemaAvailability({ comingSoon: true, image: "assets/img/real-photo.jpg" }),
  "https://schema.org/OutOfStock",
  "availability comes from comingSoon, not the image filename"
);
eq(
  buildScript.schemaAvailability({ image: "assets/img/placeholder-coming-soon.svg" }),
  "https://schema.org/InStock",
  "a placeholder photo alone does not imply an unavailable product"
);
eq(
  buildScript.schemaAvailability({ inStock: false }),
  "https://schema.org/OutOfStock",
  "inStock:false is OutOfStock"
);
eq(
  buildScript.schemaAvailability({ stock: 0 }),
  "https://schema.org/OutOfStock",
  "stock:0 is OutOfStock"
);

eq(buildScript.truncateForMeta("short one", 155), "short one", "truncateForMeta leaves short text");
const longMeta = buildScript.truncateForMeta("word ".repeat(60), 155);
assert(longMeta.length <= 155, "truncateForMeta respects the 155-character limit");
assert(/word\u2026$/.test(longMeta), "truncateForMeta cuts at a word boundary");

/* ---------- FAQ markdown rendering, JSON-LD & search plain text ---------- */
eq(
  buildScript.renderFaqAnswerHtml("See the [events page](events.html) for dates."),
  '<p>See the <a href="events.html">events page</a> for dates.</p>',
  "FAQ markdown keeps a legitimate relative link inside a paragraph block"
);
eq(
  buildScript.renderFaqAnswerHtml("Click [here](javascript:alert%281%29) now."),
  "<p>Click here now.</p>",
  "FAQ markdown drops a javascript: link and keeps the text"
);
eq(
  buildScript.renderFaqAnswerHtml("[x](data:text/html;base64,PHNjcmlwdD4=)"),
  "<p>x</p>",
  "FAQ markdown drops a data: link"
);
eq(
  buildScript.renderFaqAnswerHtml("[y](JaVaScRiPt:alert%281%29)"),
  "<p>y</p>",
  "FAQ markdown scheme check is case-insensitive"
);
assert(
  buildScript.renderFaqAnswerHtml("<img src=x onerror=alert(1)>").indexOf("<img") === -1,
  "FAQ answers are HTML-escaped before the markdown pass"
);
(function faqMarkdownBlocksAndPlainText() {
  const richFaq = [
    "Intro with **bold** and _italic_ plus [Your Orders](orders.html).",
    "",
    "- First **bullet** item",
    "- Second _bullet_ item",
    "",
    "1. Step one",
    "2. Step two",
    "",
    "## Subheading",
    "### Deeper heading",
    "",
    "Final paragraph with [bad link](javascript:alert(1))."
  ].join("\n");
  const rendered = buildScript.renderFaqAnswerHtml(richFaq);
  eq(
    rendered,
    '<p>Intro with <strong>bold</strong> and <em>italic</em> plus <a href="orders.html">Your Orders</a>.</p>' +
      "<ul><li>First <strong>bullet</strong> item</li><li>Second <em>bullet</em> item</li></ul>" +
      "<ol><li>Step one</li><li>Step two</li></ol>" +
      "<h3>Subheading</h3><h4>Deeper heading</h4>" +
      "<p>Final paragraph with bad link.</p>",
    "renderFaqAnswerHtml renders paragraphs, emphasis, lists, nested h3/h4 headings, and safe links"
  );
  assert(
    !/<p>\s*<(?:p|ul|ol|h[1-6]|hr)\b/.test(rendered),
    "renderFaqAnswerHtml never nests block elements inside <p>"
  );
  const plain = buildScript.markdownToPlainText(richFaq);
  eq(
    plain,
    "Intro with bold and italic plus Your Orders. First bullet item Second bullet item Step one Step two Subheading Deeper heading Final paragraph with bad link.",
    "markdownToPlainText strips Markdown formatting and link URLs for JSON-LD and search"
  );
  assert(
    !plain.includes("**") &&
      !plain.includes("_italic_") &&
      !plain.includes("orders.html") &&
      !plain.includes("javascript:"),
    "FAQ plain text leaks zero Markdown markers or link URLs"
  );
})();

/* ---------- feed.xml determinism + XML legality ---------- */
eq(
  buildScript.stripXmlControlChars("a\u000bb\u0000c"),
  "abc",
  "XML-illegal control characters are stripped from feed text"
);
const feedA = buildScript.generateRssFeed(
  { posts: [{ id: "p1", title: "One", date: "2026-07-15", excerpt: "e" }] },
  "https://yallternativeliving.com"
);
assert(
  feedA.indexOf("<lastBuildDate>Wed, 15 Jul 2026 00:00:00 GMT</lastBuildDate>") !== -1,
  "feed lastBuildDate comes from the newest post date, not the wall clock"
);
eq(
  buildScript.generateRssFeed(
    { posts: [{ id: "p1", title: "One", date: "2026-07-15", excerpt: "e" }] },
    "https://yallternativeliving.com"
  ),
  feedA,
  "two feed builds of the same data are byte-identical"
);
assert(
  buildScript
    .generateRssFeed(
      { posts: [{ id: "p1", title: "One", date: "2026-07-15", excerpt: "e" }] },
      "https://yallternativeliving.com",
      { includeItems: false }
    )
    .indexOf("<item>") === -1,
  "feed carries no items while the Journal is switched off"
);

/* ---------- Publish allow-list & Cloudflare routing: source must not be served ---------- */
const { classifyEntry } = require("./prepare-publish.js");
[
  "scripts",
  "docs",
  "workers",
  "cms-auth",
  "site-worker",
  "wrangler.toml",
  "netlify",
  "netlify.toml",
  ".githooks",
  "package.json",
  "package-lock.json",
  "README.md",
  "AGENTS.md",
  "PROJECT.md",
  "TEST_INFRA.md",
  "eslint.config.mjs",
  "run-launch-checks.command"
].forEach(function (blocked) {
  assert(
    classifyEntry(blocked) === "withhold",
    "prepare-publish.js withholds " + blocked + " from dist/"
  );
});
const workerWranglerSrc = fs.readFileSync(
  path.join(__dirname, "..", "workers", "wrangler.toml"),
  "utf8"
);
const redirectsSrc = fs.readFileSync(path.join(__dirname, "..", "_redirects"), "utf8");
assert(
  /pattern\s*=\s*"yallternativeliving\.com\/api\/\*"/.test(workerWranglerSrc),
  "workers/wrangler.toml routes yallternativeliving.com/api/* directly to the Worker"
);
assert(
  /compatibility_flags\s*=\s*\[[^\]]*"global_fetch_strictly_public"/.test(workerWranglerSrc),
  'workers/wrangler.toml enables compatibility_flags = ["global_fetch_strictly_public"]'
);
assert(
  redirectsSrc.indexOf("/.netlify/functions/") === -1,
  "_redirects carries no rule on the retired /.netlify/functions/ prefix"
);
assert(
  !/^\/admin\/\*/m.test(redirectsSrc),
  "/admin is still served (no /admin/* block rule in _redirects)"
);
assert(
  fs.existsSync(path.join(__dirname, "..", "site-worker", "index.js")),
  "site-worker/index.js exists for /porch-light/*, /404, and missing /products/*"
);

/* ---------- Quiz Referential Integrity ---------- */
const testProductsMap = {
  "sleep-salve": { id: "sleep-salve", name: "Sleep Salve", price: 16 },
  "lavender-soak": { id: "lavender-soak", name: "Lavender Soak", price: 14 }
};
const testBundlesMap = {
  "night-ritual-set": { id: "night-ritual-set", name: "Night Set" }
};
const testCategoriesMap = {
  salves: "Salves & Balms",
  soaks: "Soaks"
};
const validQuiz = {
  questions: [
    {
      id: "vibe",
      options: [
        {
          value: "gothic-calm",
          recommendedProductIds: ["sleep-salve", "night-ritual-set"],
          categories: ["salves"],
          scoreWeight: 5
        }
      ]
    }
  ]
};
assert(
  buildScript.validateQuizData(validQuiz, testProductsMap, testCategoriesMap, testBundlesMap) ===
    true,
  "validateQuizData passes on valid quiz data"
);

let threwUnknownProduct = false;
try {
  buildScript.validateQuizData(
    {
      questions: [
        {
          id: "vibe",
          options: [
            { value: "bad", recommendedProductIds: ["non-existent-product"], scoreWeight: 5 }
          ]
        }
      ]
    },
    testProductsMap,
    testCategoriesMap,
    testBundlesMap
  );
} catch (e) {
  threwUnknownProduct = true;
}
assert(threwUnknownProduct, "validateQuizData throws on unknown product ID");

let threwUnknownCategory = false;
try {
  buildScript.validateQuizData(
    {
      questions: [
        {
          id: "need",
          options: [{ value: "bad-cat", categories: ["non-existent-category"], scoreWeight: 5 }]
        }
      ]
    },
    testProductsMap,
    testCategoriesMap,
    testBundlesMap
  );
} catch (e) {
  threwUnknownCategory = true;
}
assert(threwUnknownCategory, "validateQuizData throws on unknown category ID");

/* Gift sets an answer names have their own list (the CMS picks them from the
   gift bundles, not the product catalogue). A set that was deleted or
   renamed has to stop the build the same way a missing product does, and a
   PRODUCT id in the gift-set list is a mistake, not a set. */
assert(
  buildScript.validateQuizData(
    {
      questions: [
        {
          id: "vibe",
          options: [{ value: "ok", recommendedBundleIds: ["night-ritual-set"], scoreWeight: 5 }]
        }
      ]
    },
    testProductsMap,
    testCategoriesMap,
    testBundlesMap
  ) === true,
  "validateQuizData accepts a gift set an answer names"
);
["retired-set", "sleep-salve"].forEach(function (badId) {
  let message = "";
  try {
    buildScript.validateQuizData(
      {
        questions: [
          { id: "vibe", options: [{ value: "bad", recommendedBundleIds: [badId], scoreWeight: 5 }] }
        ]
      },
      testProductsMap,
      testCategoriesMap,
      testBundlesMap
    );
  } catch (e) {
    message = e.message;
  }
  assert(
    /unknown gift set ID: '/.test(message) && message.indexOf(badId) !== -1,
    "validateQuizData throws on a gift-set list naming " + badId + ", which is no gift set"
  );
});

/* shopConcern names the shop shelf a /shop.html?vibe=<answer> link opens.
   One that names no current vibe filter fails the build, with the answer
   named; blank means "no shelf" and passes. */
const testConcernsMap = { "sleep-relaxation": { id: "sleep-relaxation" } };
const shelfQuiz = (shopConcern) => ({
  questions: [
    { id: "vibe", options: [{ value: "gothic-calm", shopConcern: shopConcern, scoreWeight: 5 }] }
  ]
});
assert(
  buildScript.validateQuizData(
    shelfQuiz("sleep-relaxation"),
    testProductsMap,
    testCategoriesMap,
    testBundlesMap,
    testConcernsMap
  ) === true,
  "validateQuizData accepts a shopConcern that names a current vibe filter"
);
for (const blank of ["", null, undefined]) {
  assert(
    buildScript.validateQuizData(
      shelfQuiz(blank),
      testProductsMap,
      testCategoriesMap,
      testBundlesMap,
      testConcernsMap
    ) === true,
    "validateQuizData accepts a blank shopConcern (" + String(blank) + ")"
  );
}
assert(
  throwsMatching(function () {
    buildScript.validateQuizData(
      shelfQuiz("wind-down"),
      testProductsMap,
      testCategoriesMap,
      testBundlesMap,
      testConcernsMap
    );
  }, /Quiz option 'gothic-calm' in question 'vibe' opens unknown shop shelf \(shopConcern\): 'wind-down'/),
  "validateQuizData throws on a shopConcern that names no vibe filter"
);
assert(
  throwsMatching(function () {
    buildScript.validateQuizData(
      shelfQuiz(["sleep-relaxation"]),
      testProductsMap,
      testCategoriesMap,
      testBundlesMap,
      testConcernsMap
    );
  }, /opens unknown shop shelf/),
  "validateQuizData throws on a shopConcern that is not a string"
);
// The shipped quiz against the shipped vibe filters.
{
  const shippedQuiz = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/quiz.json"), "utf8")
  );
  const shippedConcerns = {};
  const shippedCatalog = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/products.json"), "utf8")
  );
  // As the build does it: an answer whose vibe was deleted lets go of it first.
  buildScript.dropRemovedProducts(Object.assign({ quiz: shippedQuiz }, shippedCatalog));
  shippedCatalog.concerns.forEach(function (c) {
    shippedConcerns[c.id] = c;
  });
  assert(
    shippedQuiz.questions[0].options.every(function (o) {
      return !o.shopConcern || shippedConcerns[o.shopConcern];
    }),
    "every shipped quiz shopConcern names a shipped vibe filter"
  );
}

/* quizParamName: the radio-group name buildQuizFlowHtml writes. It is the
   same rule as main.js's quizParamName (main.test.js pins the two together);
   the shipped quiz keeps the names its inputs already carry. */
eq(buildScript.quizParamName({ name: "quiz-vibe", id: "vibe" }, 0), "quiz-vibe", "name wins");
eq(buildScript.quizParamName({ id: "need" }, 1), "quiz-need", "then quiz-<id>");
eq(buildScript.quizParamName({}, 3), "quiz-step4", "then quiz-step<N>");
{
  const flow = buildScript.buildQuizFlowHtml({
    questions: [
      { name: "quiz-mood", title: "Mood", options: [{ value: "calm", label: "Calm" }] },
      { title: "Added in the CMS", options: [{ value: "soak", label: "Soak" }] }
    ]
  });
  assert(
    flow.indexOf('name="quiz-mood"') !== -1 && flow.indexOf('name="quiz-step2"') !== -1,
    "buildQuizFlowHtml names a CMS-added question's radios quiz-step<N>"
  );
  assert(
    flow.indexOf('for="quiz-mood-calm"') !== -1 && flow.indexOf('id="quiz-mood-calm"') !== -1,
    "buildQuizFlowHtml generates accessible id and for attributes on quiz options"
  );
}

/* ---------- Social Link Rendering & Sanitization ---------- */
const socialConfig = {
  instagram: "https://www.instagram.com/yallternativeliving",
  tiktok: "https://www.tiktok.com/@yallternativeliving",
  facebook: "https://www.facebook.com/p/Yallternative-Living-61577943406316/",
  etsy: "https://www.etsy.com/shop/YallternativeLivinCO",
  pinterest: "https://www.pinterest.com/yallternativeliving",
  youtube: ""
};
const socialRowHtml = buildScript.renderSocialRowHtml(socialConfig);
assert(socialRowHtml.indexOf("instagram.com") !== -1, "renderSocialRowHtml includes Instagram");
assert(socialRowHtml.indexOf("pinterest.com") !== -1, "renderSocialRowHtml includes Pinterest");
assert(socialRowHtml.indexOf("youtube") === -1, "renderSocialRowHtml excludes empty YouTube URL");

const maliciousSocial = {
  instagram: "javascript:alert(1)"
};
const sanitizedRowHtml = buildScript.renderSocialRowHtml(maliciousSocial);
assert(
  sanitizedRowHtml.indexOf("javascript:") === -1,
  "renderSocialRowHtml strips javascript: XSS URLs"
);

const activeSocials = buildScript.getActiveSocialUrls(socialConfig);
eq(
  activeSocials,
  [
    "https://www.etsy.com/shop/YallternativeLivinCO",
    "https://www.facebook.com/p/Yallternative-Living-61577943406316/",
    "https://www.instagram.com/yallternativeliving",
    "https://www.pinterest.com/yallternativeliving",
    "https://www.tiktok.com/@yallternativeliving"
  ],
  "getActiveSocialUrls returns sorted valid URLs and excludes empty ones"
);

/* ---------- sameAs injection (red team, 2026-10-09) ----------
   A social URL only has to pass safeUrl()'s scheme check, and it is written
   into a <script type="application/ld+json"> block on eight pages. */
{
  const page =
    '<head><script type="application/ld+json">\n{\n  "@type": "LocalBusiness",\n' +
    '  "sameAs": [\n    "https://old.example/a"\n  ]\n}\n</script></head><body>TAIL</body>';
  const breakout =
    'https://x.example/</SCRIPT><meta http-equiv="refresh" content="0;url=https://evil.example">';
  const urls = buildScript.getActiveSocialUrls({
    instagram: breakout,
    tiktok: "https://t.example/$'$`$&"
  });
  eq(
    urls.length,
    2,
    "both hostile social URLs pass safeUrl (the scheme is https) -- the subject exists"
  );
  const out = buildScript.injectSameAs(page, urls);
  const block = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/i.exec(out);
  assert(block !== null, "injectSameAs leaves a JSON-LD block that still closes where it should");
  assert(
    block && block[1].indexOf("<") === -1,
    "injectSameAs: no raw '<' inside the JSON-LD body, so </SCRIPT> cannot close the block"
  );
  assert(
    !/<meta http-equiv/i.test(out),
    "injectSameAs: the injected <meta http-equiv=refresh> never becomes markup"
  );
  eq(
    block ? JSON.parse(block[1]).sameAs : null,
    urls,
    "injectSameAs: the escaped JSON still parses back to the exact URLs"
  );
  assert(
    out.split("TAIL").length === 2 && out.split('"@type": "LocalBusiness"').length === 2,
    "injectSameAs: `$'`, `` $` `` and `$&` in a URL are inserted literally, not as replacement patterns"
  );
  const again = buildScript.injectSameAs(out, ["https://new.example/]x"]);
  const again2 = buildScript.injectSameAs(again, ["https://www.instagram.com/yallternativeliving"]);
  eq(
    JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/i.exec(again2)[1]).sameAs,
    ["https://www.instagram.com/yallternativeliving"],
    "injectSameAs: a `]` inside a URL does not end the match early on the next build"
  );
  eq(
    again2.length,
    page.length -
      "https://old.example/a".length +
      "https://www.instagram.com/yallternativeliving".length,
    "injectSameAs: restoring a clean URL restores the page byte-for-byte in size"
  );
}

/* ---------- Ritual Fallback Defaults ---------- */
const mockProductNoTitle = {
  id: "lavender-soak",
  name: "Lavender Soak",
  price: 14,
  pairsWith: ["sleep-salve"]
};
const mockRitualDefaults = {
  title: "Custom Fallback Pairing",
  subtitle: "Custom fallback subtitle copy."
};
const ritualHtml = buildScript.renderRitualSectionHtml(
  mockProductNoTitle,
  testProductsMap,
  testCategoriesMap,
  mockRitualDefaults
);
assert(
  ritualHtml.indexOf("Complete the Ritual: Custom Fallback Pairing") !== -1,
  "renderRitualSectionHtml uses fallback title from ritualDefaults"
);
assert(
  ritualHtml.indexOf("Custom fallback subtitle copy.") !== -1,
  "renderRitualSectionHtml uses fallback subtitle from ritualDefaults"
);

/* ---------- Batch Date Badge in PDP ---------- */
const comingSoonProductWithDate = {
  id: "autumn-salve",
  name: "Autumn Salve",
  price: 20,
  comingSoon: true,
  estimatedBatchDate: "Late October 2026",
  image: "assets/img/placeholder-coming-soon.svg"
};
const pdpHtmlWithBatch = buildScript.renderProductPdpHtml(
  comingSoonProductWithDate,
  "https://yallternativeliving.com",
  "Salves",
  testProductsMap,
  testCategoriesMap
);
assert(
  pdpHtmlWithBatch.indexOf("Estimated Batch Date: <strong>Late October 2026</strong>") !== -1,
  "renderProductPdpHtml renders batch date badge for coming soon item"
);

const standardProduct = {
  id: "sleep-salve",
  name: "Sleep Salve",
  price: 16,
  comingSoon: false,
  estimatedBatchDate: "Late October 2026",
  image: "assets/img/sleep-salve.jpg"
};
const pdpHtmlStandard = buildScript.renderProductPdpHtml(
  standardProduct,
  "https://yallternativeliving.com",
  "Salves",
  testProductsMap,
  testCategoriesMap
);
assert(
  pdpHtmlStandard.indexOf("Estimated Batch Date") === -1,
  "renderProductPdpHtml does not render batch date badge for regular in-stock item"
);

// ---------------------------------------------------------------------------
// content.json "search" (editable in /admin): extra synonyms and safety notes
// ---------------------------------------------------------------------------
(function () {
  function throwsMatching(fn, re) {
    try {
      fn();
    } catch (e) {
      return re.test(String(e && e.message));
    }
    return false;
  }
  const base = { lavender: ["lavendar"], sleep: ["wind down", "bedtime"] };

  let merged = buildScript.buildSearchSynonyms(base, undefined);
  eq(merged, base, "buildSearchSynonyms: no extras returns the defaults");
  merged.lavender.push("x");
  eq(base.lavender.length, 1, "buildSearchSynonyms: must not mutate the defaults");

  merged = buildScript.buildSearchSynonyms(base, [
    { key: "Bath Tea", terms: ["Tub tea", "bath sachet", " "] },
    { key: "sleep", terms: ["lights out", "wind down"] }
  ]);
  eq(
    merged.bath_tea,
    ["tub tea", "bath sachet"],
    "buildSearchSynonyms: CMS key is snake_cased and terms trimmed"
  );
  eq(
    merged.sleep,
    ["wind down", "bedtime", "lights out"],
    "buildSearchSynonyms: existing key gains new terms without duplicates"
  );

  assert(
    throwsMatching(() => buildScript.buildSearchSynonyms(base, { key: "x" }), /list/),
    "buildSearchSynonyms: non-list extras are refused"
  );
  assert(
    throwsMatching(() => buildScript.buildSearchSynonyms(base, [{ terms: ["a"] }]), /needs a key/),
    "buildSearchSynonyms: entry without a key is refused"
  );
  assert(
    throwsMatching(
      () => buildScript.buildSearchSynonyms(base, [{ key: "x", terms: [] }]),
      /no words/
    ),
    "buildSearchSynonyms: entry without words is refused"
  );
  assert(
    throwsMatching(
      () => buildScript.buildSearchSynonyms(base, [{ key: "wound care", terms: ["a"] }]),
      /medical, condition, or pest router term/
    ),
    "buildSearchSynonyms: a claim word in the key is refused"
  );
  assert(
    throwsMatching(
      () => buildScript.buildSearchSynonyms(base, [{ key: "salve", terms: ["eczema treatment"] }]),
      /medical, condition, or pest router term/
    ),
    "buildSearchSynonyms: a claim word in a term is refused"
  );
  assert(
    throwsMatching(
      () => buildScript.buildSearchSynonyms(base, [{ key: "sleep", terms: ["insomnia"] }]),
      /medical, condition, or pest router term/
    ),
    "buildSearchSynonyms: named condition router word (insomnia) is refused"
  );
  assert(
    throwsMatching(
      () => buildScript.buildSearchSynonyms(base, [{ key: "salve", terms: ["baby safe"] }]),
      /substantiation claim/
    ),
    "buildSearchSynonyms: substantiation claim (baby safe) is refused"
  );

  const notes = buildScript.resolveSafetyNotes({ stopUse: "  Stop if it stings. ", patchTest: "" });
  eq(
    notes.stopUse,
    "Stop if it stings.",
    "resolveSafetyNotes: CMS text overrides a line (trimmed)"
  );
  assert(
    /24 hours/.test(notes.patchTest),
    "resolveSafetyNotes: a blank override falls back to the default"
  );
  assert(
    /external use/i.test(buildScript.resolveSafetyNotes(null).externalUse),
    "resolveSafetyNotes: null overrides give the defaults"
  );

  /* The phone filter bar's wording: every CMS field optional, blank keeps
     the standard word, and every default has a marker on shop.html to land
     in -- a key here with no marker would be a CMS field that edits nothing. */
  const filterUi = buildScript.resolveShopFilterUi({ filterButton: "  Refine ", clearAll: "" });
  eq(filterUi.filterButton, "Refine", "resolveShopFilterUi: CMS text overrides a word (trimmed)");
  eq(filterUi.clearAll, "Clear all", "resolveShopFilterUi: a blank override keeps the default");
  eq(
    buildScript.resolveShopFilterUi(undefined).sheetTitle,
    "Filter & sort",
    "resolveShopFilterUi: no overrides give the defaults"
  );
  const shopHtmlSrc = fs.readFileSync(path.join(__dirname, "..", "shop.html"), "utf8");
  Object.keys(buildScript.DEFAULT_SHOP_FILTER_UI).forEach(function (k) {
    assert(
      shopHtmlSrc.indexOf("<!--YL:shop.filterUi." + k + "-->") !== -1,
      "shop.html carries a <!--YL:shop.filterUi." + k + "--> marker"
    );
  });

  /* Allergen compilation & vegan conflict guard. */
  eq(
    buildScript.compileProductAllergens({
      id: "test-salve",
      category: "salves",
      ingredients: ["Sweet Almond Oil", "Beeswax (Cera alba)", "Essential Oils (Lavender)"],
      allergens: ["beeswax"]
    }),
    ["tree-nuts", "beeswax", "essential-oils"],
    "compileProductAllergens: merges explicit CMS values with ingredient tokens in canonical order"
  );
  eq(
    buildScript.compileProductAllergens({
      id: "test-bottle",
      category: "potions",
      ingredients: ["Red Lava Salt", "Glass", "Cork", "Wax", "Metal"]
    }),
    [],
    "compileProductAllergens: sealed spell bottles with sealing Wax do not get beeswax flag"
  );
  let veganBeeswaxThrew = false;
  try {
    buildScript.compileProductAllergens({
      id: "bad-vegan-balm",
      category: "salves",
      tags: ["vegan"],
      ingredients: ["Shea Butter", "Beeswax"]
    });
  } catch (err) {
    veganBeeswaxThrew = /vegan.*beeswax/i.test(err.message);
  }
  assert(veganBeeswaxThrew, "compileProductAllergens: throws when a vegan product lists beeswax");
  let veganLanolinThrew = false;
  try {
    buildScript.compileProductAllergens({
      id: "bad-vegan-lanolin",
      category: "salves",
      tags: ["vegan"],
      allergens: ["lanolin"],
      ingredients: ["Shea Butter"]
    });
  } catch (err) {
    veganLanolinThrew = /vegan.*lanolin/i.test(err.message);
  }
  assert(veganLanolinThrew, "compileProductAllergens: throws when a vegan product lists lanolin");

  /* Inline allergen badges & ingredient glossary disclosures. */
  const testGlossary = buildScript.loadIngredientGlossary(path.resolve(__dirname, ".."));
  const almondAnn = buildScript.annotateIngredient("Sweet Almond Oil", {
    isTopical: true,
    glossary: testGlossary
  });
  eq(
    almondAnn.allergens.map((a) => a.label),
    ["Tree Nut"],
    "annotateIngredient: Sweet Almond Oil gets Tree Nut badge on topical products"
  );
  assert(almondAnn.note.length > 0, "annotateIngredient: Sweet Almond Oil has glossary note");
  const beeswaxInciAnn = buildScript.annotateIngredient("Beeswax (Cera alba)", {
    isTopical: true,
    glossary: testGlossary
  });
  eq(beeswaxInciAnn.text, "Beeswax (Cera alba)", "annotateIngredient: preserves INCI verbatim");
  eq(
    beeswaxInciAnn.allergens.map((a) => a.label),
    ["Beeswax"],
    "annotateIngredient: Beeswax (Cera alba) gets Beeswax badge"
  );
  assert(
    beeswaxInciAnn.note.length > 0,
    "annotateIngredient: Beeswax (Cera alba) matches base glossary note"
  );
  const slsAnn = buildScript.annotateIngredient(
    "Surfactant Blend (Water, Sodium Lauryl Sulfate, Fragrance)",
    { isTopical: true, glossary: testGlossary }
  );
  eq(
    slsAnn.allergens.map((a) => a.key),
    ["sls"],
    "annotateIngredient: Surfactant Blend with SLS gets sls badge"
  );
  const nonTopicalAnn = buildScript.annotateIngredient("Beeswax (Cera alba)", {
    isTopical: false,
    glossary: testGlossary
  });
  eq(
    nonTopicalAnn.allergens,
    [],
    "annotateIngredient: Materials/non-topical skips allergen badges"
  );
  const unknownAnn = buildScript.annotateIngredient("Mystery Moon Dust", {
    isTopical: true,
    glossary: testGlossary
  });
  eq(unknownAnn.allergens, [], "annotateIngredient: unknown ingredient has no allergen badges");
  eq(unknownAnn.note, "", "annotateIngredient: unknown ingredient has empty glossary note");

  const cfg = buildScript.getSearchConfig({
    search: {
      chipsTitle: "  Try these ",
      popularChips: [{ label: "Soaks", query: "soak", icon: "waves" }]
    }
  });
  eq(cfg.chipsTitle, "Try these", "getSearchConfig: title is trimmed");
  eq(
    cfg.popularChips,
    [{ label: "Soaks", query: "soak", icon: "waves" }],
    "getSearchConfig: valid CMS chips pass through"
  );
  const chipHtml = buildScript.renderSearchChipsHtml(
    [{ label: "A & B", query: '"x', icon: "moon" }],
    ""
  );
  assert(
    chipHtml.indexOf('data-search-query="&quot;x"') !== -1,
    "renderSearchChipsHtml: query is attribute-escaped"
  );
  assert(
    chipHtml.indexOf("<span>A &amp; B</span>") !== -1,
    "renderSearchChipsHtml: label is HTML-escaped"
  );
})();

/* 27. Localization */
(function testLocalizationAndSeo() {
  /* 1. There is no hreflang layer, and no way to bring one back by accident.
     generateHreflangTags used to live here and emit x-default + en + five
     ?lang= alternates per page. The 2026-09-02 audit (S5) established that
     every one of those annotations was false -- the alternate URLs serve the
     identical English file and canonicalise away from themselves -- so the
     function is gone along with the export. Asserting its absence is what
     stops it reappearing; the built-output side is covered by qa-check. */
  assert(
    typeof buildScript.generateHreflangTags === "undefined",
    "generateHreflangTags is no longer exported (the ?lang= SEO layer is not shipped)"
  );
  assert(
    JSON.stringify(buildScript.SUPPORTED_LOCALES) === JSON.stringify(["en", "es"]),
    "SUPPORTED_LOCALES is English + Spanish (the other seven were removed 2026-10-23)"
  );

  // 2. validateLocalesAndGlossary
  const validGlossary = {
    protectedTerms: ["Y'allternative Living", "Porch Sweep Clearing Mist"]
  };
  const validLocales = {
    en: {
      meta: { name: "English" },
      phrases: { brand: "Y'allternative Living", prod: "Buy Porch Sweep Clearing Mist today" }
    },
    es: {
      meta: { name: "Español" },
      phrases: { brand: "Y'allternative Living", prod: "Compre Porch Sweep Clearing Mist hoy" }
    },
    de: {
      meta: { name: "Deutsch" },
      phrases: {
        brand: "Y'allternative Living",
        prod: "Kaufen Sie Porch Sweep Clearing Mist heute"
      }
    },
    fr: {
      meta: { name: "Français" },
      phrases: {
        brand: "Y'allternative Living",
        prod: "Achetez Porch Sweep Clearing Mist aujourd'hui"
      }
    },
    ja: {
      meta: { name: "日本語" },
      phrases: {
        brand: "Y'allternative Living",
        prod: "Porch Sweep Clearing Mist を今日購入"
      }
    },
    zh: {
      meta: { name: "中文" },
      phrases: {
        brand: "Y'allternative Living",
        prod: "今天购买 Porch Sweep Clearing Mist"
      }
    },
    vi: {
      meta: { name: "Tiếng Việt" },
      phrases: {
        brand: "Y'allternative Living",
        prod: "Mua Porch Sweep Clearing Mist hôm nay"
      }
    },
    ko: {
      meta: { name: "한국어" },
      phrases: {
        brand: "Y'allternative Living",
        prod: "오늘 Porch Sweep Clearing Mist 구매하기"
      }
    },
    pt: {
      meta: { name: "Português" },
      phrases: {
        brand: "Y'allternative Living",
        prod: "Compre Porch Sweep Clearing Mist hoje"
      }
    }
  };
  assert(
    buildScript.validateLocalesAndGlossary(validLocales, validGlossary) === true,
    "validateLocalesAndGlossary passes on valid locales and glossary"
  );

  // Corrupted protected term in non-English locale
  const invalidLocales = structuredClone(validLocales);
  invalidLocales.es.phrases.prod = "Compre Niebla Limpiadora de Porche hoy"; // translated proprietary name!
  assert(
    throwsMatching(
      () => buildScript.validateLocalesAndGlossary(invalidLocales, validGlossary),
      /Protected term violation in locale 'es'/
    ),
    "validateLocalesAndGlossary fails when protected term is corrupted"
  );

  // Missing protectedTerms array
  assert(
    throwsMatching(
      () => buildScript.validateLocalesAndGlossary(validLocales, {}),
      /protectedTerms/
    ),
    "validateLocalesAndGlossary fails when protectedTerms is missing"
  );

  // Missing locale
  const missingLocales = { en: validLocales.en };
  assert(
    throwsMatching(
      () => buildScript.validateLocalesAndGlossary(missingLocales, validGlossary),
      /Locale 'es' is missing/
    ),
    "validateLocalesAndGlossary fails when a supported locale is missing"
  );

  // 3. Compiled locales-data.js + per-locale bundle verification
  const localesBundlePath = path.join(__dirname, "../assets/js/locales-data.js");
  assert(fs.existsSync(localesBundlePath), "assets/js/locales-data.js exists on disk");
  const localesBundle = require("../assets/js/locales-data.js");
  assert(
    localesBundle.BRAND_GLOSSARY && localesBundle.BRAND_GLOSSARY.protectedTerms.length > 0,
    "locales-data.js exports BRAND_GLOSSARY"
  );
  const manifest = localesBundle.LOCALE_MANIFEST;
  assert(
    Array.isArray(manifest) && manifest.length === buildScript.SUPPORTED_LOCALES.length,
    "locales-data.js manifest lists every supported locale"
  );
  /* The core file must NOT carry phrase data any more: that is the whole
     point of the split, and a regression here would silently put half a
     megabyte back into every first visit. Asserted by size as well as by
     shape, because an accidental `LOCALES` export would be caught by shape
     while a stray phrase blob under another name would not. */
  assert(
    !localesBundle.LOCALES && !localesBundle.YL_LOCALES,
    "locales-data.js no longer ships the dictionaries themselves"
  );
  const coreBytes = fs.statSync(localesBundlePath).size;
  assert(
    coreBytes < 60 * 1024,
    "locales-data.js is the small always-loaded core (" + Math.round(coreBytes / 1024) + "KB)"
  );
  const enPhraseCount = Object.keys(require("../assets/js/locales/en.js").phrases || {}).length;
  assert(enPhraseCount > 0, "assets/js/locales/en.js carries the English index");
  manifest.forEach((entry) => {
    const file = path.join(__dirname, "../assets/js/locales/" + entry.code + ".js");
    assert(fs.existsSync(file), "assets/js/locales/" + entry.code + ".js exists on disk");
    const doc = require(file);
    assert(
      doc && doc.meta && doc.meta.code === entry.code,
      "locales/" + entry.code + ".js declares its own meta"
    );
    assert(
      Object.keys(doc.phrases || {}).length === enPhraseCount,
      "locales/" + entry.code + ".js carries every English key"
    );
    assert(
      entry.src === "/assets/js/locales/" + entry.code + ".js",
      "the manifest points at " + entry.code + "'s real file"
    );
  });

  // 4. sitemap.xml verification
  const sitemapPath = path.join(__dirname, "../sitemap.xml");
  const sitemapContent = fs.readFileSync(sitemapPath, "utf8");
  /* The sitemap lists canonical URLs only. It used to carry 224
     <xhtml:link> alternates across 32 <url> entries -- an annotation set that
     was never reciprocal (the ?lang= URLs had no <url> entries of their own)
     and pointed at URLs that canonicalise away from themselves. Asserting a
     non-empty <loc> list first so "no alternates" cannot pass on an empty or
     truncated sitemap. */
  const locCount = (sitemapContent.match(/<loc>/g) || []).length;
  assert(locCount >= 30, "sitemap.xml lists " + locCount + " canonical URLs (>= 30)");
  assert(
    !sitemapContent.includes("xmlns:xhtml"),
    "sitemap.xml no longer declares the xhtml namespace"
  );
  assert(!sitemapContent.includes("<xhtml:link"), "sitemap.xml carries no xhtml:link alternates");
  assert(!sitemapContent.includes("?lang="), "sitemap.xml references no ?lang= URLs");

  /* Every <lastmod> is a real date, whatever the clone depth.

     The per-page dates come from `git log`, which lies in a shallow clone:
     git answers, but with the graft-point date for every file whose real
     last change is below it. Netlify's build clone is shallow and the deploy
     runs this script, so that is the path production takes. The guard in
     gitHistoryIsComplete() makes the script fall back to the content-derived
     date instead of emitting fabricated per-page ones -- these assertions
     pin that the output stays well-formed either way. */
  const lastmods = (sitemapContent.match(/<lastmod>([^<]*)<\/lastmod>/g) || []).map((m) =>
    m.replace(/<\/?lastmod>/g, "")
  );
  eq(lastmods.length, locCount, "sitemap.xml gives every <loc> a <lastmod>");
  assert(
    lastmods.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
    "sitemap.xml <lastmod> values are all ISO yyyy-mm-dd"
  );
  assert(
    typeof buildScript.gitHistoryIsComplete() === "boolean",
    "gitHistoryIsComplete() reports a boolean"
  );
  /* A shallow clone must be reported as incomplete. Detecting it is the whole
     point of the guard, so pin the detection against git itself rather than
     trusting the helper to agree with its own implementation. */
  let shallowPerGit;
  try {
    shallowPerGit =
      require("child_process")
        .execSync("git rev-parse --is-shallow-repository", {
          cwd: path.join(__dirname, ".."),
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"]
        })
        .trim() === "true";
  } catch (e) {
    shallowPerGit = null;
  }
  if (shallowPerGit !== null) {
    eq(
      buildScript.gitHistoryIsComplete(),
      !shallowPerGit,
      "gitHistoryIsComplete() agrees with git rev-parse --is-shallow-repository"
    );
  }
})();

// ---------------------------------------------------------------------------
// The dictionary gate's two speeds: hard for code-owned keys, a warning for
// CMS-owned keys (`auto.*` and CMS-sourced manual keys / manifest entries).
//
// This is the one relaxation in validateDictionaryCoverage and it needs both
// branches pinned, because the failure mode of getting it wrong is silent in
// opposite directions: too strict and every CMS copy edit rolls back the
// publish; too loose and a dead code-owned UI string ships unnoticed, which
// is the exact bug rules 1 and 4 were written for.
//
// Reachability is satisfied through the runtime manifest rather than by
// hunting for a string that happens to be in a built page, so these cases do
// not silently start passing (or failing) when the site's copy changes.
// ---------------------------------------------------------------------------
(function dictionaryGateSpeeds() {
  const LANGS = ["es"];
  const REACHABLE = "Your Cart";
  const UNREACHABLE = "zzz this sentence is on no page and in no manifest zzz";

  /* A manifest entry the gate can verify: `source` must exist and every
     `verify` fragment must still be in it. package.json is a committed
     code-owned file whose name field is not going anywhere. */
  const manifest = {
    strings: [
      {
        key: "cart.title",
        text: REACHABLE,
        source: "package.json",
        verify: ['"name"']
      }
    ]
  };

  function localesWith(phrases) {
    const out = { en: { meta: { code: "en" }, phrases: phrases } };
    LANGS.forEach(function (lang) {
      const translated = {};
      Object.keys(phrases).forEach(function (key) {
        translated[key] = "[" + lang + "] " + phrases[key];
      });
      out[lang] = { meta: { code: lang }, phrases: translated };
    });
    return out;
  }

  function basisFor(phrases, overrides) {
    const basis = {};
    Object.keys(phrases).forEach(function (key) {
      basis[key] = buildScript.digestEnglish(phrases[key]);
    });
    Object.keys(overrides || {}).forEach(function (key) {
      basis[key] = overrides[key];
    });
    return { basis: basis };
  }

  function run(phrases, basisOverrides, customManifest) {
    const warned = [];
    const realWarn = console.warn;
    const realLog = console.log;
    console.warn = function (line) {
      warned.push(String(line));
    };
    console.log = function () {};
    let error = null;
    try {
      buildScript.validateDictionaryCoverage(
        localesWith(phrases),
        customManifest || manifest,
        basisFor(phrases, basisOverrides)
      );
    } catch (err) {
      error = err;
    } finally {
      console.warn = realWarn;
      console.log = realLog;
    }
    return { error: error, warned: warned.join("\n") };
  }

  assert(
    typeof buildScript.isBotManagedKey === "function" &&
      buildScript.isBotManagedKey("auto.x.aaaaaa") &&
      !buildScript.isBotManagedKey("nav.shop"),
    "isBotManagedKey recognises the auto.* namespace and nothing else"
  );

  assert(
    typeof buildScript.isCmsDataSource === "function" &&
      buildScript.isCmsDataSource("assets/data/content.json") &&
      buildScript.isCmsDataSource("assets/data/quiz.json") &&
      buildScript.isCmsDataSource("assets/data/catalog-config.json") &&
      buildScript.isCmsDataSource("assets/data/products.json") &&
      buildScript.isCmsDataSource("assets/data/products/sleep-salve.json") &&
      buildScript.isCmsDataSource("assets/data/journal/sample.json") &&
      !buildScript.isCmsDataSource("assets/js/cart.js") &&
      !buildScript.isCmsDataSource("assets/js/main.js") &&
      !buildScript.isCmsDataSource("assets/data/locales/en.json") &&
      !buildScript.isCmsDataSource("assets/data/i18n-runtime-strings.json") &&
      !buildScript.isCmsDataSource("index.html"),
    "isCmsDataSource classifies CMS-editable data files and excludes code and locale files"
  );

  assert(
    typeof buildScript.isCmsOwnedKey === "function" &&
      buildScript.isCmsOwnedKey("auto.x.aaaaaa") &&
      buildScript.isCmsOwnedKey("home.heroTitle") &&
      buildScript.isCmsOwnedKey("announcement.shipping") &&
      buildScript.isCmsOwnedKey("pdp.shippingNote") &&
      buildScript.isCmsOwnedKey("quiz.title") &&
      buildScript.isCmsOwnedKey("faq.qShipFrom") &&
      buildScript.isCmsOwnedKey("custom.cmsManifestKey", {
        strings: [{ key: "custom.cmsManifestKey", source: "assets/data/content.json" }]
      }) &&
      !buildScript.isCmsOwnedKey("nav.shop") &&
      !buildScript.isCmsOwnedKey("cart.title") &&
      !buildScript.isCmsOwnedKey("cart.empty"),
    "isCmsOwnedKey classifies auto.*, CMS-owned manual keys, and CMS manifest entries only"
  );

  /* Control: a clean dictionary passes and warns about nothing. Without this
     every assertion below could be passing for the wrong reason. */
  const clean = run({ "cart.title": REACHABLE });
  assert(clean.error === null, "a clean dictionary passes the gate");
  assert(clean.warned === "", "and produces no warning");

  /* Text the owner edits in /admin. Rewording the homepage headline used to
     fail this gate, so her save never published (2026-12-11). */
  (function cmsOwnedText() {
    const owned = buildScript.cmsOwnedKeys(
      { "home.title": "New words", "home.old": "Gone", "nav.x": "Menu", "auto.a.b": "New words" },
      ["home.old", "left.the.dictionary"],
      ["New words", "The Menu is long"]
    );
    assert(
      JSON.stringify(owned) === JSON.stringify(["home.old", "home.title"]),
      "cmsOwnedKeys keeps a recorded key whose wording is gone, adds one the CMS holds, and " +
        "claims neither a short word found inside other text nor a deleted key"
    );
    const phrases = { "announcement.shipping": REACHABLE, "home.title": UNREACHABLE };
    const gate = function (cmsKeys) {
      const realWarn = console.warn;
      const realLog = console.log;
      console.warn = console.log = function () {};
      try {
        buildScript.validateDictionaryCoverage(
          localesWith(phrases),
          manifest,
          basisFor(phrases),
          cmsKeys
        );
        return true;
      } catch {
        return false;
      } finally {
        console.warn = realWarn;
        console.log = realLog;
      }
    };
    assert(gate(new Set(["home.title"])), "reworded CMS text does not stop the build");
    assert(!gate(new Set(["home.other"])), "...and any other unreachable key still does");
    const recorded = require("../assets/data/i18n-cms-keys.json").keys;
    assert(
      ["home.heroTitle", "quiz.title", "announcement.shipping", "faq.whenShip"].every(
        function (key) {
          return recorded.includes(key);
        }
      ),
      "the committed record holds the headline, the quiz, the announcement and the FAQ"
    );
  })();

  // Rule 1, code-owned / hand-authored: unreachable is still a hard failure.
  const handUnreachable = run({
    "cart.title": REACHABLE,
    "nav.retired": UNREACHABLE
  });
  assert(
    handUnreachable.error !== null && handUnreachable.error.message.indexOf("nav.retired") !== -1,
    "rule 1 still fails the build for an unreachable code-owned key"
  );

  // Rule 1, bot-minted: unreachable is a warning that names the key.
  const botUnreachable = run({
    "cart.title": REACHABLE,
    "auto.retired.aaaaaa": UNREACHABLE
  });
  assert(botUnreachable.error === null, "rule 1 only warns for an unreachable auto.* key");
  assert(
    botUnreachable.warned.indexOf("auto.retired.aaaaaa") !== -1,
    "and the warning names the key rather than passing silently"
  );

  // Rule 1, CMS-owned manual key: unreachable is a warning that names the key.
  const cmsManualUnreachable = run({
    "cart.title": REACHABLE,
    "home.heroTitle": UNREACHABLE
  });
  assert(
    cmsManualUnreachable.error === null,
    "rule 1 only warns for an unreachable CMS-owned manual key"
  );
  assert(
    cmsManualUnreachable.warned.indexOf("home.heroTitle") !== -1,
    "and the warning names the CMS-owned manual key"
  );

  // Rule 4, code-owned: a stale digest is still a hard failure.
  const handStale = run(
    { "cart.title": REACHABLE },
    {
      "cart.title": "0000000000"
    }
  );
  assert(
    handStale.error !== null && handStale.error.message.indexOf("cart.title") !== -1,
    "rule 4 still fails the build for a code-owned key whose English drifted"
  );

  // Rule 4, bot-minted: a stale digest warns.
  const botStale = run(
    { "cart.title": REACHABLE, "auto.blurb.bbbbbb": REACHABLE },
    { "auto.blurb.bbbbbb": "0000000000" }
  );
  assert(botStale.error === null, "rule 4 only warns for an auto.* key whose English drifted");
  assert(botStale.warned.indexOf("auto.blurb.bbbbbb") !== -1, "and the warning names that key too");

  // Rule 4, CMS-owned manual key: a stale digest warns.
  const cmsManualStale = run(
    { "cart.title": REACHABLE, "home.heroTitle": REACHABLE },
    { "home.heroTitle": "0000000000" }
  );
  assert(
    cmsManualStale.error === null,
    "rule 4 only warns for a CMS-owned manual key whose English drifted"
  );
  assert(
    cmsManualStale.warned.indexOf("home.heroTitle") !== -1,
    "and the warning names that CMS-owned manual key too"
  );

  /* The combination the softening exists for: the owner edits copy in the CMS,
     so the old English is unreachable AND its digest is stale, on the same key,
     in the same build, before translations are synced. */
  const cmsEdit = run(
    {
      "cart.title": REACHABLE,
      "auto.blurb.cccccc": UNREACHABLE,
      "home.heroTitle": UNREACHABLE
    },
    { "auto.blurb.cccccc": "0000000000", "home.heroTitle": "0000000000" }
  );
  assert(
    cmsEdit.error === null,
    "a CMS copy edit that trips rules 1 and 4 at once on CMS-owned keys does not fail the deploy"
  );

  // Runtime manifest verification: CMS-sourced fragment mismatches warn; code-owned ones fail.
  const cmsManifestMismatch = run(
    {
      "cart.title": REACHABLE,
      "announcement.shipping": "Free shipping on orders of $40 or more",
      "cart.freePocketSalve": "Free Handcrafted Pocket Salve"
    },
    null,
    {
      strings: [
        manifest.strings[0],
        {
          key: "announcement.shipping",
          text: "Free shipping on orders of $40 or more",
          source: "assets/data/content.json",
          verify: ["zzz edited announcement text no longer in content.json zzz"]
        },
        {
          key: "cart.freePocketSalve",
          text: "Free Handcrafted Pocket Salve",
          source: "assets/data/products.json",
          verify: ["zzz edited reward text no longer in products.json zzz"]
        }
      ]
    }
  );
  assert(
    cmsManifestMismatch.error === null,
    "runtime manifest fragment mismatch warns (does not fail) for CMS-sourced entries"
  );
  assert(
    cmsManifestMismatch.warned.indexOf("announcement.shipping") !== -1 &&
      cmsManifestMismatch.warned.indexOf("cart.freePocketSalve") !== -1,
    "and the manifest warning names the CMS-sourced entries"
  );

  const codeManifestMismatch = run({ "cart.title": REACHABLE }, null, {
    strings: [
      {
        key: "cart.title",
        text: REACHABLE,
        source: "assets/js/cart.js",
        verify: ["zzz missing code-owned UI string zzz"]
      }
    ]
  });
  assert(
    codeManifestMismatch.error !== null &&
      codeManifestMismatch.error.message.indexOf("cart.title") !== -1,
    "runtime manifest fragment mismatch still fails the build for code-owned entries"
  );

  // Rules 2 and 3 stay hard for every key (auto.* and CMS-owned manual keys included).
  const missingLocale = (function () {
    const phrases = { "cart.title": REACHABLE, "auto.blurb.dddddd": REACHABLE };
    const locales = localesWith(phrases);
    locales.es.phrases["auto.blurb.dddddd"] = "";
    const realWarn = console.warn;
    const realLog = console.log;
    console.warn = function () {};
    console.log = function () {};
    let error = null;
    try {
      buildScript.validateDictionaryCoverage(locales, manifest, basisFor(phrases));
    } catch (err) {
      error = err;
    } finally {
      console.warn = realWarn;
      console.log = realLog;
    }
    return error;
  })();
  assert(
    missingLocale !== null && missingLocale.message.indexOf("auto.blurb.dddddd") !== -1,
    "rule 2 is still a hard failure for an auto.* key missing a locale"
  );

  const missingCmsManualLocale = (function () {
    const phrases = { "cart.title": REACHABLE, "home.heroTitle": REACHABLE };
    const locales = localesWith(phrases);
    delete locales.es.phrases["home.heroTitle"];
    const realWarn = console.warn;
    const realLog = console.log;
    console.warn = function () {};
    console.log = function () {};
    let error = null;
    try {
      buildScript.validateDictionaryCoverage(locales, manifest, basisFor(phrases));
    } catch (err) {
      error = err;
    } finally {
      console.warn = realWarn;
      console.log = realLog;
    }
    return error;
  })();
  assert(
    missingCmsManualLocale !== null &&
      missingCmsManualLocale.message.indexOf("home.heroTitle") !== -1,
    "rule 2 is still a hard failure for a CMS-owned manual key missing from es.json"
  );

  const englishInLocale = (function () {
    const phrases = { "cart.title": REACHABLE, "auto.blurb.eeeeee": REACHABLE };
    const locales = localesWith(phrases);
    locales.es.phrases["auto.blurb.eeeeee"] = REACHABLE;
    const realWarn = console.warn;
    const realLog = console.log;
    console.warn = function () {};
    console.log = function () {};
    let error = null;
    try {
      buildScript.validateDictionaryCoverage(locales, manifest, basisFor(phrases));
    } catch (err) {
      error = err;
    } finally {
      console.warn = realWarn;
      console.log = realLog;
    }
    return error;
  })();
  assert(
    englishInLocale !== null && englishInLocale.message.indexOf("auto.blurb.eeeeee") !== -1,
    "rule 3 is still a hard failure for an auto.* key left in English"
  );

  const englishCmsManualInLocale = (function () {
    const phrases = { "cart.title": REACHABLE, "home.heroTitle": REACHABLE };
    const locales = localesWith(phrases);
    locales.es.phrases["home.heroTitle"] = REACHABLE;
    const realWarn = console.warn;
    const realLog = console.log;
    console.warn = function () {};
    console.log = function () {};
    let error = null;
    try {
      buildScript.validateDictionaryCoverage(locales, manifest, basisFor(phrases));
    } catch (err) {
      error = err;
    } finally {
      console.warn = realWarn;
      console.log = realLog;
    }
    return error;
  })();
  assert(
    englishCmsManualInLocale !== null &&
      englishCmsManualInLocale.message.indexOf("home.heroTitle") !== -1,
    "rule 3 is still a hard failure for a CMS-owned manual key left in English"
  );
})();

/* ---------- Journal post pages: journal/<slug>.html ---------- */
(function journalPostPages() {
  const md = require("../assets/js/markdown.js");
  const journal = {
    title: "Apothecary Journal",
    lede: "Stories from the kitchen.",
    wording: { backLabel: "", newerLabel: "", olderLabel: "" },
    posts: []
  };
  const hostile = {
    id: "hostile-post",
    title: 'Sleep <script>alert(1)</script> "Salve" & Co',
    date: "2026-07-15",
    image: "assets/img/sleep-salve.jpg",
    excerpt: 'Teaser with <b>html</b> and "quotes"',
    readingTime: "4 min read",
    tags: ["Apothecary", '<img src=x onerror="alert(1)">', "Self-Care"],
    featuredProductId: "sleep-salve",
    content:
      "Intro **bold**.\n\n## Why\n\n- one\n- <svg onload=alert(1)>\n\n[x](javascript:alert(1))"
  };
  const older = { id: "older-post", title: "Older & Wiser", date: "2026-07-01", content: "Old." };
  const newer = { id: "newer-post", title: "Newer <Post>", date: "2026-08-01", content: "New." };
  const productsById = {
    "sleep-salve": {
      id: "sleep-salve",
      name: "Hush Y'all Sleep Salve",
      price: 13.99,
      category: "apothecary",
      scent: "Lavender",
      image: "assets/img/sleep-salve.jpg",
      blurb: 'A <b>blurb</b> "quoted"'
    }
  };
  const html = buildScript.renderJournalPostHtml(
    hostile,
    journal,
    "https://yallternativeliving.com",
    {
      manifest: {},
      footerInner: '<div class="footer-grid">footer</div>',
      productsById: productsById,
      categoryLabelMap: { apothecary: "Apothecary" },
      enableJournal: true,
      site: {},
      newer: newer,
      older: older
    }
  );
  const url = "https://yallternativeliving.com/journal/hostile-post.html";

  // Escaping: CMS text never becomes markup.
  assert(
    html.indexOf("<script>alert(1)</script>") === -1,
    "journal page escapes a <script> in the title"
  );
  assert(
    html.indexOf('<img src=x onerror="alert(1)">') === -1,
    "journal page escapes an <img> in a tag"
  );
  assert(html.indexOf("<svg onload") === -1, "journal page escapes an <svg> in a list item");
  assert(html.indexOf("javascript:") === -1, "journal page never emits a javascript: link");
  assert(
    html.indexOf("<b>html</b>") === -1 && html.indexOf("<b>blurb</b>") === -1,
    "excerpt and featured blurb are escaped"
  );
  assert(
    html.indexOf('href="/journal.html#tag=%3Cimg%20src%3Dx%20onerror%3D%22alert(1)%22%3E"') !== -1,
    "a hostile tag becomes an encoded, escaped #tag= link"
  );
  assert(
    html.indexOf("\\u003c/script\\u003e") !== -1 && html.indexOf("</script>alert") === -1,
    "a </script> inside JSON-LD is \\u-escaped so it cannot close the block"
  );
  const foreignScripts = (html.match(/<script[^>]*>/g) || []).filter(
    (tag) =>
      tag !== "<script>" &&
      tag !== '<script type="application/ld+json">' &&
      !/^<script src="\/assets\/js\/[^"]+" defer>$/.test(tag)
  );
  eq(foreignScripts, [], "every <script> on the journal page is one of the page's own");
  assert(
    html.indexOf("<script>alert") === -1,
    "the hostile title never appears as a tag, not even inside JSON-LD"
  );

  // Head: own title, description, canonical, social card.
  assert(
    html.indexOf(
      "<title>Sleep &lt;script&gt;alert(1)&lt;/script&gt; &quot;Salve&quot; &amp; Co"
    ) !== -1,
    "journal page <title> is the escaped post title"
  );
  assert(
    html.indexOf(
      '<meta name="description" content="Teaser with &lt;b&gt;html&lt;/b&gt; and &quot;quotes&quot;">'
    ) !== -1,
    "meta description is the escaped excerpt"
  );
  assert(
    html.indexOf('<link rel="canonical" href="' + url + '">') !== -1,
    "journal page canonical is its own URL"
  );
  assert(
    html.indexOf('<meta property="og:url" content="' + url + '">') !== -1,
    "og:url is the page URL"
  );
  assert(html.indexOf('<meta property="og:type" content="article">') !== -1, "og:type is article");
  assert(
    html.indexOf(
      '<meta property="og:image" content="https://yallternativeliving.com/assets/img/sleep-salve.jpg">'
    ) !== -1,
    "og:image is the post image, absolute"
  );
  assert(
    html.indexOf('<meta property="article:published_time" content="2026-07-15">') !== -1,
    "article:published_time is the post date"
  );
  assert(
    html.indexOf('rel="alternate" type="application/rss+xml"') !== -1,
    "journal page advertises feed.xml"
  );

  // JSON-LD: BlogPosting whose main entity is the page, plus breadcrumbs.
  const blocks = (
    html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) || []
  ).map((b) => JSON.parse(b.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, "")));
  const posting = blocks.find((b) => b["@type"] === "BlogPosting");
  const crumbs = blocks.find((b) => b["@type"] === "BreadcrumbList");
  assert(!!posting, "journal page carries BlogPosting JSON-LD");
  eq(posting && posting.url, url, "BlogPosting url is the page");
  eq(
    posting && posting.mainEntityOfPage,
    url,
    "BlogPosting mainEntityOfPage is the page URL (a plain string, so the page node is not duplicated)"
  );
  eq(
    posting && posting.headline,
    hostile.title,
    "BlogPosting headline is the raw title (JSON, not HTML)"
  );
  eq(posting && posting.datePublished, "2026-07-15", "BlogPosting datePublished");
  eq(
    posting && posting.isPartOf && posting.isPartOf["@id"],
    "https://yallternativeliving.com/journal.html#blog",
    "BlogPosting isPartOf the Blog on journal.html"
  );
  eq(
    posting && posting.about && posting.about["@type"],
    "WebPage",
    "BlogPosting about uses non-Product WebPage reference"
  );
  eq(
    posting && posting.about && posting.about.name,
    productsById["sleep-salve"].name,
    "BlogPosting about includes published featured product name"
  );
  eq(
    posting && posting.about && posting.about.url,
    "https://yallternativeliving.com/products/sleep-salve.html",
    "BlogPosting about = featured product page"
  );
  eq(
    crumbs && crumbs.itemListElement.map((i) => i.item),
    ["https://yallternativeliving.com/", "https://yallternativeliving.com/journal.html", url],
    "BreadcrumbList is Home > Journal > post"
  );
  const blogLd = buildScript.generateJournalJsonLd(
    { title: "J", posts: [hostile, older] },
    "https://yallternativeliving.com",
    productsById
  );
  eq(
    blogLd.blogPost.map((n) => n.url),
    [url, "https://yallternativeliving.com/journal/older-post.html"],
    "journal.html Blog JSON-LD lists the static page URLs"
  );
  eq(
    JSON.stringify(blogLd.blogPost[0]),
    JSON.stringify(
      buildScript.generateJournalPostJsonLd(
        hostile,
        "https://yallternativeliving.com",
        productsById
      )
    ).replace('{"@context":"https://schema.org",', "{"),
    "the Blog's entry and the page's BlogPosting are the same node"
  );
  // Draft or missing featured product must be omitted completely from JSON-LD.
  const draftFeaturedPost = Object.assign({}, older, {
    id: "draft-featured-post",
    featuredProductId: "draft-only-product"
  });
  const draftPostLd = buildScript.generateJournalPostJsonLd(
    draftFeaturedPost,
    "https://yallternativeliving.com",
    productsById
  );
  eq(
    draftPostLd.about,
    undefined,
    "generateJournalPostJsonLd omits about when featuredProductId is a draft/missing product"
  );
  const draftBlogLd = buildScript.generateJournalJsonLd(
    { title: "J", posts: [draftFeaturedPost] },
    "https://yallternativeliving.com",
    productsById
  );
  eq(
    draftBlogLd.blogPost[0].about,
    undefined,
    "generateJournalJsonLd omits about when featuredProductId is a draft/missing product"
  );
  const draftPostHtml = buildScript.renderJournalPostHtml(
    draftFeaturedPost,
    journal,
    "https://yallternativeliving.com",
    {
      manifest: {},
      footerInner: '<div class="footer-grid">footer</div>',
      productsById: productsById,
      categoryLabelMap: { apothecary: "Apothecary" },
      enableJournal: true,
      site: {}
    }
  );
  assert(
    draftPostHtml.indexOf('"@type": "Product"') === -1,
    "journal post with draft featuredProductId emits zero Product JSON-LD nodes"
  );

  // Body: markdown through the shared module at heading level 2, meta, tags, featured card, pager.
  assert(
    html.indexOf(
      '<div class="content">' + md.renderMarkdown(hostile.content, { headingLevel: 2 }) + "</div>"
    ) !== -1,
    "post body is exactly what assets/js/markdown.js renders at headingLevel 2"
  );
  assert(
    html.indexOf("<h2>Why</h2>") !== -1 && html.indexOf("<h3>Why</h3>") === -1,
    "body headings start at h2 under the h1 title"
  );
  assert(
    html.indexOf(
      "<h1>Sleep &lt;script&gt;alert(1)&lt;/script&gt; &quot;Salve&quot; &amp; Co</h1>"
    ) !== -1,
    "title is the page h1"
  );
  assert(
    html.indexOf('<time datetime="2026-07-15">July 15, 2026</time>') !== -1,
    "date is a <time> with a readable label"
  );
  assert(html.indexOf("4 min read") !== -1, "reading time is printed");
  assert(
    html.indexOf(
      '<a class="journal-tag journal-tag-pill" href="/journal.html#tag=Self-Care">Self-Care</a>'
    ) !== -1,
    "tags link to the filtered list"
  );
  assert(
    html.indexOf('<a href="/products/sleep-salve.html">Hush Y&#39;all Sleep Salve</a>') !== -1,
    "featured card links to the product page"
  );
  assert(
    html.indexOf('data-item-id="sleep-salve"') !== -1 &&
      html.indexOf('data-item-price="13.99"') !== -1,
    "featured card add-to-cart carries the product"
  );
  assert(
    html.indexOf(
      '<a class="back-link" id="journalBackBtn" href="/journal.html">← Back to Journal</a>'
    ) !== -1,
    "Back link uses the default wording"
  );
  assert(
    html.indexOf('href="/journal/newer-post.html"') !== -1 &&
      html.indexOf("Newer &lt;Post&gt;") !== -1,
    "pager links to the newer post, escaped"
  );
  assert(
    html.indexOf('href="/journal/older-post.html"') !== -1 &&
      html.indexOf("Older &amp; Wiser") !== -1,
    "pager links to the older post, escaped"
  );
  assert(
    html.indexOf('<a href="/journal.html" class="active" aria-current="page">Journal</a>') !== -1,
    "header marks Journal as the active section with aria-current=page"
  );
  assert(
    html.indexOf('class="active" aria-current="page">Shop') === -1 &&
      html.indexOf('class="active">Shop') === -1,
    "header does not mark Shop active on a journal page"
  );
  assert(
    html.indexOf('data-i18n-tpl="tpl.journalPublishedOn"') !== -1 &&
      html.indexOf('data-i18n-tpl="tpl.journalReadTime"') !== -1,
    "static journal post page annotates date and reading time with data-i18n-tpl"
  );
  assert(html.indexOf("#post-") === -1, "journal page emits no fragment address");
  assert(
    html.indexOf('src="/assets/js/main.js') !== -1 && html.indexOf('src="assets/') === -1,
    "asset paths are root-absolute"
  );

  // Owner wording from content.json wins over the defaults.
  const worded = buildScript.renderJournalPostHtml(
    older,
    Object.assign({}, journal, {
      wording: { backLabel: "Go back", newerLabel: "Next up", olderLabel: "Before this" }
    }),
    "https://yallternativeliving.com",
    { newer: hostile, older: null }
  );
  assert(
    worded.indexOf(">Go back</a>") !== -1 && worded.indexOf("← Next up") !== -1,
    "CMS wording replaces the Back and pager labels"
  );
  assert(
    worded.indexOf("Before this") === -1,
    "no older link is drawn when there is no older post"
  );
  const noImage = buildScript.renderJournalPostHtml(
    { id: "bare", title: "Bare", date: "2026-01-02", content: "x" },
    journal,
    "https://yallternativeliving.com",
    {}
  );
  assert(
    noImage.indexOf(
      '<meta property="og:image" content="https://yallternativeliving.com/assets/img/og-image.jpg">'
    ) !== -1,
    "a post without a photo falls back to the site card image"
  );
  assert(
    noImage.indexOf('<aside class="journal-featured-card"') === -1 &&
      noImage.indexOf('<nav class="journal-pager"') === -1,
    "no featured card or pager without a product or neighbours"
  );

  // SERP-safe title.
  const longTitle = buildScript.renderJournalPostHtml(
    {
      id: "l",
      title: "Why Magnesium & Arnica Belong in Your Bedtime Routine",
      date: "2026-01-01",
      content: "x"
    },
    journal,
    "https://yallternativeliving.com",
    {}
  );
  const tMatch = /<title>([^<]*)<\/title>/.exec(longTitle);
  assert(
    tMatch && buildScript.decodeHtmlEntities(tMatch[1]).length <= 60,
    "a long post title keeps the <title> within 60 characters"
  );

  // URL and path helpers, and the file-name guard.
  eq(
    buildScript.journalPostUrl({ id: "a b" }, "https://x.test/"),
    "https://x.test/journal/a%20b.html",
    "journalPostUrl encodes and trims the domain"
  );
  eq(buildScript.journalPostPath({ id: "abc" }), "journal/abc.html", "journalPostPath");
  assert(
    buildScript.JOURNAL_ID_RE.test("magnesium-salve-benefits") &&
      !buildScript.JOURNAL_ID_RE.test("a b") &&
      !buildScript.JOURNAL_ID_RE.test("../x"),
    "JOURNAL_ID_RE accepts a slug and rejects spaces and traversal"
  );
  eq(buildScript.formatJournalDate("2026-07-05"), "July 5, 2026", "formatJournalDate");
  eq(
    buildScript.formatJournalDate("soon"),
    "soon",
    "formatJournalDate leaves an unparseable date as typed"
  );

  // Prune: switched off -> every page goes; on -> only pages without a post.
  eq(
    buildScript.journalPagesToPrune(
      ["a.html", "b.html", "notes.txt"],
      [{ id: "a" }, { id: "b" }],
      false
    ),
    ["a.html", "b.html"],
    "journal off: every post page is pruned"
  );
  eq(
    buildScript.journalPagesToPrune(
      ["a.html", "b.html", "stale.html"],
      [{ id: "a" }, { id: "b" }],
      true
    ),
    ["stale.html"],
    "journal on: only a page without a post is pruned"
  );
  eq(
    buildScript.journalPagesToPrune([], [{ id: "a" }], true),
    [],
    "nothing to prune in an empty directory"
  );

  // feed.xml items point at the pages.
  const feed = buildScript.generateRssFeed(
    { posts: [older] },
    "https://yallternativeliving.com",
    {}
  );
  assert(
    feed.indexOf("<link>https://yallternativeliving.com/journal/older-post.html</link>") !== -1 &&
      feed.indexOf("#post-") === -1,
    "feed.xml item links to the static page, not the fragment"
  );
})();

/* Product ids become output paths (products/<id>.html) and writeFile() is
   the only way the build touches disk: both must refuse anything that could
   land outside the repository. */
(function productIdAndOutputPathHardening() {
  assert(
    typeof buildScript.validateProductId === "function" &&
      typeof buildScript.resolveOutputPath === "function" &&
      buildScript.PRODUCT_ID_RE instanceof RegExp,
    "validateProductId, resolveOutputPath and PRODUCT_ID_RE are exported"
  );
  const rejects = ["../admin/index", "x/y", "X", "a b", "", "..", ".hidden", "a_b", "-lead"];
  rejects.forEach(function (id) {
    assert(
      throwsMatching(function () {
        buildScript.validateProductId(id, "assets/data/products/evil.json");
      }, /evil\.json.*not a valid slug/),
      "validateProductId rejects " + JSON.stringify(id) + " and names the file"
    );
  });
  assert(
    throwsMatching(function () {
      buildScript.validateProductId(undefined, "products.json product #1");
    }, /product #1.*not a valid slug/),
    "validateProductId rejects a missing id"
  );
  ["frankincense-salve", "tank-top", "a", "0", "yallternative-gift-card"].forEach(function (id) {
    eq(buildScript.validateProductId(id, "x.json"), id, "validateProductId accepts " + id);
  });
  assert(
    throwsMatching(function () {
      buildScript.validateProductId("a".repeat(82), "x.json");
    }, /not a valid slug/) && buildScript.validateProductId("a".repeat(81), "x.json"),
    "validateProductId caps ids at 81 characters"
  );

  const ROOT = path.resolve(__dirname, "..");
  eq(
    buildScript.resolveOutputPath("products/tank-top.html"),
    path.join(ROOT, "products", "tank-top.html"),
    "resolveOutputPath keeps a normal page under the root"
  );
  eq(
    buildScript.resolveOutputPath(".well-known/security.txt"),
    path.join(ROOT, ".well-known", "security.txt"),
    "resolveOutputPath allows a dot-directory inside the root"
  );
  ["../admin/index.html", "products/../../escape.html", "/etc/passwd", "", "."].forEach(
    function (rel) {
      assert(
        throwsMatching(function () {
          buildScript.resolveOutputPath(rel);
        }, /Refusing to write outside the repository/),
        "resolveOutputPath refuses " + JSON.stringify(rel)
      );
    }
  );
  // products/../admin/index.html is INSIDE the root, so it resolves -- which is
  // exactly why the id itself has to be validated first.
  eq(
    buildScript.resolveOutputPath("products/../admin/index.html"),
    path.join(ROOT, "admin", "index.html"),
    "resolveOutputPath alone does not protect admin/ -- validateProductId must"
  );
  const escapePath = "../yl-build-test-escape-" + process.pid + ".txt";
  const escapeAbs = path.resolve(ROOT, escapePath);
  assert(
    throwsMatching(function () {
      buildScript.writeFile(escapePath, "should never land");
    }, /Refusing to write outside the repository/) && !fs.existsSync(escapeAbs),
    "writeFile throws on a traversal path and writes nothing"
  );
  if (fs.existsSync(escapeAbs)) fs.unlinkSync(escapeAbs);
  // The live catalog must already satisfy the rule the build now enforces.
  const live = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
  assert(
    live.products.length > 0 &&
      live.products.every(function (p) {
        return buildScript.PRODUCT_ID_RE.test(p.id);
      }),
    "every committed product id is a valid slug"
  );
})();

/* resolveEventDetails compiles a comma-split piece of ev.location into a
   RegExp; a stray bracket in the CMS field used to throw a SyntaxError and
   fail the whole deploy. */
(function eventLocationRegexHardening() {
  assert(
    typeof buildScript.resolveEventDetails === "function" &&
      typeof buildScript.escapeRegExp === "function",
    "resolveEventDetails and escapeRegExp are exported"
  );
  eq(
    buildScript.escapeRegExp("Asheville (NC) [a-z] $1.5 ^ * + ? | { } \\"),
    "Asheville \\(NC\\) \\[a-z\\] \\$1\\.5 \\^ \\* \\+ \\? \\| \\{ \\} \\\\",
    "escapeRegExp escapes every metacharacter"
  );
  assert(
    new RegExp(buildScript.escapeRegExp("Mills River [NC")).test("x Mills River [NC y"),
    "escaped pattern matches the literal text"
  );
  let out = null;
  let threw = null;
  try {
    out = buildScript.resolveEventDetails({
      location: "Asheville (NC",
      address: "121 College St, Asheville (NC",
      venue: "Pack Square Park",
      note: "Free festival."
    });
  } catch (e) {
    threw = e;
  }
  assert(!threw, "resolveEventDetails survives location 'Asheville (NC'");
  eq(
    out,
    { venue: "Pack Square Park", street: "121 College St", note: "Free festival." },
    "the unbalanced location is still stripped from the street"
  );
  threw = null;
  try {
    out = buildScript.resolveEventDetails({
      location: "Mills River [NC",
      address: "336 Banner Farm Rd, Mills River [NC",
      venue: "Mills River Brewing Co"
    });
  } catch (e) {
    threw = e;
  }
  assert(!threw, "resolveEventDetails survives location 'Mills River [NC'");
  eq(out && out.street, "336 Banner Farm Rd", "the bracketed location is stripped from the street");
  /* A location piece that ENDS in punctuation. `\b` after ")" needs a word
     character next, so at the end of the street it never matched and the
     city stayed on the card twice. */
  eq(
    buildScript.resolveEventDetails({
      location: "Asheville (NC)",
      address: "12 Main St, Asheville (NC)",
      venue: "The Hall"
    }).street,
    "12 Main St",
    "a location ending in ')' is stripped from the street"
  );
  eq(
    buildScript.resolveEventDetails({
      location: "Tryon, N.C.",
      address: "25 International Blvd, Tryon, N.C.",
      venue: "Tryon International"
    }).street,
    "25 International Blvd",
    "a location piece ending in '.' is stripped from the street"
  );
  eq(
    buildScript.resolveEventDetails({
      location: "NC",
      address: "12 NCR Rd, NC",
      venue: "The Hall"
    }).street,
    "12 NCR Rd",
    "a location piece is still not stripped from inside a longer word"
  );
  threw = null;
  try {
    out = buildScript.resolveEventDetails({
      location: "Landrum, SC",
      note: "123 Main St, Landrum, SC 29356. Pop-up table."
    });
  } catch (e) {
    threw = e;
  }
  assert(!threw, "resolveEventDetails handles a note-only address");
  eq(
    out,
    { venue: "", street: "123 Main St", note: "Pop-up table." },
    "note-only address is parsed into street and note"
  );
  eq(
    buildScript.resolveEventDetails({ location: "Charlotte, NC" }),
    { venue: "", street: "", note: "" },
    "an event with only a location yields empty details"
  );
})();

// ---------------------------------------------------------------------------
// Shipped scripts count as "the built site" for dictionary rule 1.
//
// The scanner decides which strings the gate may treat as present, so a
// scanner bug is a gate bug: reading a comment would keep a dead key alive,
// and misreading a regex would hide live ones. It is pinned two ways -- on
// the constructs that trip a naive scan, and against acorn on every script
// the site ships.
// ---------------------------------------------------------------------------
(function shippedScriptReachability() {
  const { extractJsLiterals } = require("./lib/js-literals");
  eq(
    extractJsLiterals(
      [
        '// "Your cart is empty" (a comment quoting old copy)',
        "/* 'Patch Test' */",
        'var a = "Next appearance";',
        "var re = /[\"']+/g, b = 'it\\'s \\u00e9';",
        "var c = x / 2 / y, d = `Share ${name} on ${`Apple ${1}`} now`;",
        'if (z) { return /a"b/.test(s); }'
      ].join("\n")
    ),
    ["Next appearance", "it's é", "Share ", " on ", "Apple ", " now"],
    "extractJsLiterals: cooked strings and template chunks only -- no comments, no regex bodies"
  );

  let acorn = null;
  try {
    acorn = require("acorn");
  } catch {
    acorn = null;
  }
  if (!acorn) {
    // eslint brings acorn in; without node_modules there is nothing to compare to.
    console.log("  - skipped: acorn parity (acorn is not installed)");
  } else {
    const dirs = ["assets/js"];
    const mismatched = [];
    let files = 0;
    dirs.forEach(function (sub) {
      const dir = path.join(__dirname, "..", sub);
      fs.readdirSync(dir)
        .filter(function (f) {
          return f.endsWith(".js");
        })
        .forEach(function (f) {
          const src = fs.readFileSync(path.join(dir, f), "utf8");
          const expected = [];
          for (const tok of acorn.tokenizer(src, { ecmaVersion: "latest", allowHashBang: true })) {
            const label = tok.type.label;
            if ((label === "string" || label === "template") && tok.value) expected.push(tok.value);
          }
          files++;
          if (JSON.stringify(expected) !== JSON.stringify(extractJsLiterals(src))) {
            mismatched.push(sub + "/" + f);
          }
        });
    });
    assert(
      files > 0 && mismatched.length === 0,
      "extractJsLiterals matches acorn on all " +
        files +
        " shipped scripts" +
        (mismatched.length ? " -- differs on " + mismatched.join(", ") : "")
    );
  }

  const names = buildScript.collectShippedScripts().map(function (s) {
    return s.name;
  });
  assert(names.indexOf("assets/js/main.js") !== -1, "collectShippedScripts reads main.js");
  assert(
    names.every(function (n) {
      return n !== "assets/js/locales-data.js" && n.indexOf("assets/js/locales/") !== 0;
    }),
    "collectShippedScripts never reads the dictionaries (that would make every key reachable)"
  );
})();

/* ---------- "On this page" index, heading ids, about-page links ---------- */
(function pageIndexTests() {
  console.log('\n"On this page" index + about-page links');
  eq(
    buildScript.headingSlug("3. Health &amp; Allergy Disclaimer"),
    "health-allergy-disclaimer",
    "slug drops the section number and the ampersand"
  );
  eq(
    buildScript.headingSlug("Children's Privacy"),
    "childrens-privacy",
    "slug drops an apostrophe instead of splitting on it"
  );
  eq(
    buildScript.headingSlug("Questions, Or <em>Want</em> Something Deleted?"),
    "questions-or-want-something-deleted",
    "slug ignores tags and punctuation"
  );

  const page =
    '<body><div id="top-bar"></div><main id="main-content">\n' +
    "<!--YL:pageIndex-->stale<!--/YL:pageIndex-->\n" +
    '<h2 data-no-index id="glance">At A Glance</h2>\n' +
    "<h2>1. First &amp; Foremost</h2><p>x</p>\n" +
    '<h2 id="gift-cards">8. Digital Gift Cards</h2>\n' +
    '<section class="cta-band"><h2>Back To The Good Stuff</h2></section></main></body>';
  const out = buildScript.applyPageIndex(page, "test.html");
  assert(
    out.indexOf('<h2 id="first-foremost">1. First &amp; Foremost</h2>') !== -1,
    "a heading with no id gets its slug"
  );
  assert(
    out.indexOf('<h2 id="gift-cards">8. Digital Gift Cards</h2>') !== -1,
    "an existing id is kept exactly"
  );
  assert(
    out.indexOf('<li><a href="#first-foremost">1. First &amp; Foremost</a></li>') !== -1,
    "the index links the new id with the heading text"
  );
  assert(
    out.indexOf('<li><a href="#gift-cards">8. Digital Gift Cards</a></li>') !== -1,
    "the index links the existing id"
  );
  assert(out.indexOf('href="#glance"') === -1, "a data-no-index heading is left out of the index");
  assert(out.indexOf("stale") === -1, "the marker's old content is replaced");
  assert(
    out.indexOf("<h2>Back To The Good Stuff</h2>") !== -1,
    "the closing CTA band's heading is not indexed or given an id"
  );
  eq((out.match(/<li>/g) || []).length, 2, "exactly the two indexable headings are listed");
  eq(
    buildScript.applyPageIndex(out, "test.html"),
    out,
    "running it again changes nothing (ids are stable)"
  );

  const throws = function (html, label) {
    let threw = false;
    try {
      buildScript.applyPageIndex(html, "test.html");
    } catch {
      threw = true;
    }
    assert(threw, label);
  };
  throws(
    page.split("<!--YL:pageIndex-->stale<!--/YL:pageIndex-->").join(""),
    "a page with no marker fails the build"
  );
  throws(
    "<main><!--YL:pageIndex--><!--/YL:pageIndex--><p>no headings</p></main>",
    "a page with no headings fails the build"
  );
  throws(
    '<main><!--YL:pageIndex--><!--/YL:pageIndex--><div id="same"></div><h2>Same</h2></main>',
    "a slug that collides with an existing id fails the build"
  );

  /* The real pages: every indexable h2 has an id, every index link resolves,
     and the one id that was already linked from elsewhere survives. */
  ["policies.html", "privacy.html", "terms.html", "safety.html"].forEach(function (rel) {
    const html = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
    const nav = /<!--YL:pageIndex-->([\s\S]*?)<!--\/YL:pageIndex-->/.exec(html);
    const hrefs = nav ? nav[1].match(/href="#([^"]+)"/g) || [] : [];
    assert(
      hrefs.length >= 3,
      rel + " has an index of at least three sections (" + hrefs.length + ")"
    );
    const missing = hrefs.filter(function (h) {
      const id = h.slice(7, -1);
      return html.split('<h2 id="' + id + '"').length !== 2;
    });
    assert(
      hrefs.length > 0 && missing.length === 0,
      rel + ": every index link points at exactly one <h2 id> " + missing.join(" ")
    );
  });
  assert(
    fs
      .readFileSync(path.join(__dirname, "../terms.html"), "utf8")
      .indexOf('<h2 id="gift-cards">') !== -1,
    "terms.html keeps #gift-cards"
  );
  const faq = fs.readFileSync(path.join(__dirname, "../faq.html"), "utf8");
  const faqNav = /<!-- FAQ_INDEX:START -->([\s\S]*?)<!-- FAQ_INDEX:END -->/.exec(faq);
  const faqLinks = faqNav ? faqNav[1].match(/href="#faq-\d+"/g) || [] : [];
  const faqBlocks = faq.match(/<div class="reveal" id="faq-\d+"[^>]*>/g) || [];
  assert(faqBlocks.length > 0, "faq.html has questions to index");
  eq(faqLinks.length, faqBlocks.length, "faq.html's index lists every question once");
  eq(
    faqLinks.map(function (h) {
      return h.slice(7, -1);
    }),
    faqBlocks.map(function (b) {
      return /id="([^"]+)"/.exec(b)[1];
    }),
    "faq.html's index is in the same order, with the same faq-N ids, as the questions"
  );
  assert(
    faqBlocks.every(function (b) {
      return /data-faq-category="[^"]+"/.test(b);
    }),
    "every faq.html question block carries a non-empty data-faq-category attribute"
  );
  const faqFiltersBlock = /<!-- FAQ_FILTERS:START -->([\s\S]*?)<!-- FAQ_FILTERS:END -->/.exec(faq);
  assert(!!faqFiltersBlock, "faq.html has FAQ_FILTERS:START/END toolbar block");
  assert(
    faqFiltersBlock &&
      /id="faqFilters"[^>]*\bhidden\b/.test(faqFiltersBlock[1]) &&
      /id="faqSearchInput"/.test(faqFiltersBlock[1]) &&
      /data-faq-filter="all"[^>]*aria-pressed="true"/.test(faqFiltersBlock[1]) &&
      /id="faqFilterCount"[^>]*aria-live="polite"/.test(faqFiltersBlock[1]) &&
      /id="faqEmptyState"[^>]*\bhidden\b/.test(faqFiltersBlock[1]) &&
      /id="faqResetBtn"/.test(faqFiltersBlock[1]),
    "faq.html FAQ_FILTERS toolbar ships hidden for no-JS progressive enhancement with search, pills, live count, and empty-state reset"
  );
  const compiledCatalog = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/products.json"), "utf8")
  );
  assert(
    Array.isArray(compiledCatalog.faq) &&
      compiledCatalog.faq.length === faqBlocks.length &&
      compiledCatalog.faq.every(function (f) {
        return typeof f.category === "string" && f.category.trim().length > 0;
      }),
    "compiled products.json FAQ entries include non-empty category tags"
  );

  const social = {
    instagram: "https://www.instagram.com/x",
    tiktok: "https://www.tiktok.com/@x",
    facebook: "",
    youtube: "javascript:alert(1)"
  };
  const linked = buildScript.linkSocialMentions(
    "Follow @x on Instagram and TikTok. Instagram again, Facebook, YouTube.",
    social
  );
  eq(
    (linked.match(/<a /g) || []).length,
    2,
    "only platforms with a usable URL are linked, once each"
  );
  assert(
    linked.indexOf(
      '<a href="https://www.instagram.com/x" target="_blank" rel="noopener noreferrer">Instagram<span class="sr-only"> (opens in new tab)</span></a> and'
    ) !== -1,
    "Instagram is linked to site.social.instagram"
  );
  assert(
    linked.indexOf("Instagram again, Facebook, YouTube.") !== -1,
    "a second mention, an empty URL and a javascript: URL stay plain text"
  );
  eq(
    buildScript.linkSocialMentions("No platforms here.", social),
    "No platforms here.",
    "text with no platform name is returned unchanged"
  );

  const about = fs.readFileSync(path.join(__dirname, "../about.html"), "utf8");
  ["bioImage", "secondaryImage"].forEach(function (key) {
    const m = new RegExp(
      "<!--YL:about\\." +
        key +
        'Link-->(?:<a href="products/([a-z0-9-]+)\\.html">)?<!--/YL:about\\.' +
        key +
        "Link-->"
    ).exec(about);
    assert(!!m, "about.html carries the " + key + " link marker");
    if (m && m[1]) {
      assert(
        fs.existsSync(path.join(__dirname, "../products", m[1] + ".html")),
        "about.html's " + key + " link points at a product page that exists (" + m[1] + ")"
      );
    }
  });
})();

// ---------------------------------------------------------------------------
// Static discovery pre-rendering: index.html #featuredGrid, reviews.html,
// and shop.html #bundlesList
// ---------------------------------------------------------------------------
(function () {
  const catalog = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/products.json"), "utf8")
  );
  const reviewsDoc = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/site-reviews.json"), "utf8")
  );
  const allReviews = reviewsDoc.reviews || [];
  const featuredProducts = (catalog.products || []).filter(function (p) {
    return p && p.featured === true;
  });

  // 1. index.html #featuredGrid
  const indexHtml = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const featuredMatch = /<!-- HOME_FEATURED:START -->([\s\S]*?)<!-- HOME_FEATURED:END -->/.exec(
    indexHtml
  );
  assert(!!featuredMatch, "index.html contains HOME_FEATURED markers inside #featuredGrid");
  const featuredInner = featuredMatch ? featuredMatch[1] : "";
  assert(featuredProducts.length > 0, "catalog has featured products to pre-render");
  featuredProducts.forEach(function (p) {
    assert(
      featuredInner.indexOf('href="products/' + p.id + '.html"') !== -1,
      "index.html #featuredGrid pre-renders canonical link for featured product " + p.id
    );
  });
  assert(
    featuredInner.indexOf('loading="eager"') === -1 &&
      featuredInner.indexOf('fetchpriority="high"') === -1,
    "index.html #featuredGrid keeps all featured product images lazy-loaded (never eager/high)"
  );
  assert(
    featuredInner.indexOf('loading="lazy"') !== -1,
    "index.html #featuredGrid explicitly marks images loading=lazy"
  );
  assert(
    featuredInner.indexOf("card-media-alt") === -1,
    "index.html #featuredGrid omits hidden .card-media-alt hover images"
  );
  const featuredSources = featuredInner.match(/<source\b[^>]*>/g) || [];
  assert(featuredSources.length > 0, "index.html #featuredGrid renders responsive <source> tags");
  assert(
    featuredSources.every(function (tag) {
      return tag.indexOf('sizes="(max-width: 980px) 50vw, 33vw"') !== -1;
    }),
    'index.html #featuredGrid sets sizes="(max-width: 980px) 50vw, 33vw" on every <source>'
  );
  assert(
    featuredInner.indexOf('class="card-gallery-slide" data-idx="1" data-image="') !== -1 &&
      featuredInner.indexOf('class="card-gallery-dot') !== -1,
    "index.html #featuredGrid emits lazy data-image gallery slides and interactive gallery dots"
  );
  assert(
    featuredInner.indexOf('href="shop.html#gift-cards"') !== -1 &&
      featuredInner.indexOf('href="#gift-cards"') === -1,
    "index.html #featuredGrid links gift card CTA to shop.html#gift-cards"
  );

  // 2. reviews.html #reviewsDistribution, #reviewsGrid, <noscript>, and JSON-LD
  const reviewsHtml = fs.readFileSync(path.join(__dirname, "../reviews.html"), "utf8");
  const distMatch =
    /<!--YL:reviews\.distribution-->([\s\S]*?)<!--\/YL:reviews\.distribution-->/.exec(reviewsHtml);
  assert(!!distMatch, "reviews.html contains YL:reviews.distribution markers");
  assert(
    distMatch && distMatch[1].indexOf('class="review-distribution"') !== -1,
    "reviews.html #reviewsDistribution pre-renders the rating distribution bar"
  );

  const listMatch = /<!--YL:reviews\.list-->([\s\S]*?)<!--\/YL:reviews\.list-->/.exec(reviewsHtml);
  assert(!!listMatch, "reviews.html contains YL:reviews.list markers");
  const listInner = listMatch ? listMatch[1] : "";
  const renderedCardCount = (listInner.match(/class="quote-card review-card reveal"/g) || [])
    .length;
  eq(
    renderedCardCount,
    allReviews.length,
    "reviews.html #reviewsGrid pre-renders all " + allReviews.length + " site reviews"
  );
  assert(
    listInner.indexOf('href="products/sleep-salve.html"') !== -1,
    "reviews.html #reviewsGrid links reviews to products/<id>.html"
  );
  assert(
    reviewsHtml.indexOf("Keyword search and star rating filters require JavaScript") !== -1,
    "reviews.html <noscript> explains filters require JS while static reviews remain readable"
  );

  const ldMatch = /<!--YL:reviews\.jsonLd-->([\s\S]*?)<!--\/YL:reviews\.jsonLd-->/.exec(
    reviewsHtml
  );
  assert(!!ldMatch, "reviews.html contains YL:reviews.jsonLd markers");
  const ldScriptMatch =
    ldMatch && /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(ldMatch[1]);
  assert(!!ldScriptMatch, "reviews.html YL:reviews.jsonLd contains a JSON-LD script block");
  const reviewsLd = ldScriptMatch ? JSON.parse(ldScriptMatch[1]) : {};
  const graph = Array.isArray(reviewsLd["@graph"]) ? reviewsLd["@graph"] : [];
  assert(
    graph.some(function (n) {
      return n["@type"] === "CollectionPage";
    }),
    "reviews.html JSON-LD includes CollectionPage"
  );
  assert(
    graph.some(function (n) {
      return n["@type"] === "BreadcrumbList";
    }),
    "reviews.html JSON-LD includes BreadcrumbList"
  );
  assert(
    graph.some(function (n) {
      return n["@type"] === "Organization";
    }),
    "reviews.html JSON-LD includes Organization"
  );
  assert(
    !graph.some(function (n) {
      return n["@type"] === "LocalBusiness" || n.aggregateRating || n.review;
    }),
    "reviews.html JSON-LD omits self-serving LocalBusiness, aggregateRating, and review blocks"
  );
  assert(
    JSON.stringify(reviewsLd).indexOf('"@type":"Product"') === -1,
    "reviews.html JSON-LD emits zero Product stubs"
  );

  // 3. renderReviewCardHtmlStatic edge cases: verified buyer badge + HTML escaping + clamping
  const unverifiedCard = buildScript.renderReviewCardHtmlStatic(
    {
      name: "Alice <script>alert(1)</script>",
      rating: 99,
      text: 'Great "salve" & <b>soothing</b>',
      date: "2026-09-08",
      verifiedBuyer: false,
      ownerReply: "Thanks <img src=x onerror=alert(1)>"
    },
    { id: "sleep-salve", name: "Sleep Salve" }
  );
  assert(
    unverifiedCard.indexOf("badge-verified") === -1,
    "renderReviewCardHtmlStatic omits verified buyer badge when verifiedBuyer is false and no orderRef"
  );
  assert(
    unverifiedCard.indexOf("<script>") === -1 && unverifiedCard.indexOf("<img ") === -1,
    "renderReviewCardHtmlStatic escapes HTML in reviewer name, text, and ownerReply"
  );
  assert(
    unverifiedCard.indexOf("★★★★★") !== -1 && unverifiedCard.indexOf("Rated 5 out of 5") !== -1,
    "renderReviewCardHtmlStatic clamps out-of-range ratings to 5"
  );
  const orderRefCard = buildScript.renderReviewCardHtmlStatic(
    { name: "Bob", rating: 4, text: "Nice", orderRef: "ORD-123" },
    null
  );
  assert(
    orderRefCard.indexOf("badge-verified") !== -1,
    "renderReviewCardHtmlStatic renders verified buyer badge when orderRef is present"
  );

  // 4. shop.html #bundlesList + renderShopBundlesHtml edge cases
  const shopHtml = fs.readFileSync(path.join(__dirname, "../shop.html"), "utf8");
  const bundlesMatch = /<!-- SHOP_BUNDLES:START -->([\s\S]*?)<!-- SHOP_BUNDLES:END -->/.exec(
    shopHtml
  );
  assert(!!bundlesMatch, "shop.html contains SHOP_BUNDLES markers inside #bundlesList");
  const bundlesInner = bundlesMatch ? bundlesMatch[1] : "";
  const productsById = {};
  (catalog.products || []).forEach(function (p) {
    productsById[p.id] = p;
  });
  const availableBundles = (catalog.bundles || []).filter(function (b) {
    return (b.productIds || []).every(function (id) {
      const p = productsById[id];
      return p && !(p.comingSoon === true || p.stock === 0 || p.inStock === false);
    });
  });
  const fixtureCatalog = JSON.parse(
    fs.readFileSync(path.join(__dirname, "fixtures/catalog/products.json"), "utf8")
  );
  const fixtureProductsById = {};
  (fixtureCatalog.products || []).forEach(function (p) {
    fixtureProductsById[p.id] = p;
  });
  const fixtureAvailableBundles = (fixtureCatalog.bundles || []).filter(function (b) {
    return (b.productIds || []).every(function (id) {
      const p = fixtureProductsById[id];
      return p && !(p.comingSoon === true || p.stock === 0 || p.inStock === false);
    });
  });
  assert(
    fixtureAvailableBundles.length > 0,
    "fixture catalog has available gift bundles to pre-render"
  );
  const fixtureBundlesHtml = buildScript.renderShopBundlesHtml(
    fixtureCatalog.bundles || [],
    fixtureProductsById
  );
  fixtureAvailableBundles.forEach(function (b) {
    assert(
      fixtureBundlesHtml.indexOf('data-bundle-id="' + b.id + '"') !== -1,
      "renderShopBundlesHtml pre-renders fixture bundle " + b.id
    );
  });

  availableBundles.forEach(function (b) {
    assert(
      bundlesInner.indexOf('data-bundle-id="' + b.id + '"') !== -1,
      "shop.html #bundlesList pre-renders available bundle " + b.id
    );
  });
  if (availableBundles.length === 0) {
    assert(
      bundlesInner.indexOf("data-bundle-id=") === -1,
      "shop.html #bundlesList renders no bundle cards when live bundles are empty"
    );
  }

  // Skip bundles with missing, comingSoon, or sold-out members
  const syntheticBundlesHtml = buildScript.renderShopBundlesHtml(
    [
      {
        id: "missing-member",
        name: "Missing",
        productIds: ["does-not-exist"],
        discountPercent: 10
      },
      { id: "coming-soon-member", name: "Soon", productIds: ["cs-item"], discountPercent: 10 },
      { id: "sold-out-member", name: "Empty", productIds: ["zero-stock"], discountPercent: 10 },
      {
        id: "good-set",
        name: "Good <Set>",
        productIds: ["ok-item"],
        discountPercent: 10,
        blurb: "Nice & cozy"
      }
    ],
    {
      "cs-item": {
        id: "cs-item",
        name: "Soon Item",
        price: 10,
        comingSoon: true,
        image: "assets/img/logo.png"
      },
      "zero-stock": {
        id: "zero-stock",
        name: "Zero",
        price: 10,
        stock: 0,
        image: "assets/img/logo.png"
      },
      "ok-item": {
        id: "ok-item",
        name: "OK Item",
        price: 20,
        stock: 5,
        image: "assets/img/logo.png"
      }
    },
    {}
  );
  assert(
    syntheticBundlesHtml.indexOf("missing-member") === -1 &&
      syntheticBundlesHtml.indexOf("coming-soon-member") === -1 &&
      syntheticBundlesHtml.indexOf("sold-out-member") === -1,
    "renderShopBundlesHtml skips bundles with missing, comingSoon, or sold-out members"
  );
  assert(
    syntheticBundlesHtml.indexOf('data-bundle-id="good-set"') !== -1 &&
      syntheticBundlesHtml.indexOf("$18") !== -1 &&
      syntheticBundlesHtml.indexOf("Good &lt;Set&gt;") !== -1,
    "renderShopBundlesHtml computes discounted price and escapes bundle fields"
  );
})();

// Journal draft filtering: draft === true must be omitted by loadJournal while missing/false stay live
(function testJournalDraftFiltering() {
  const srcJournalDir = path.join(__dirname, "../assets/data/journal");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-bsd-draft-"));
  const tmpJournalDir = path.join(tmpDir, "assets/data/journal");
  const draftSlug = "_tmp-draft-unit-test";
  const draftPath = path.join(tmpJournalDir, draftSlug + ".json");
  try {
    fs.mkdirSync(tmpJournalDir, { recursive: true });
    if (fs.existsSync(srcJournalDir)) {
      fs.cpSync(srcJournalDir, tmpJournalDir, { recursive: true });
    }
    const before = buildScript.loadJournal({}, { root: tmpDir });
    fs.writeFileSync(
      draftPath,
      JSON.stringify(
        {
          title: "Unfinished Draft Post",
          draft: true,
          date: "2026-12-24",
          excerpt: "Should stay private.",
          content: "Work in progress."
        },
        null,
        2
      )
    );
    const after = buildScript.loadJournal({}, { root: tmpDir });
    eq(
      after.posts.length,
      before.posts.length,
      "loadJournal excludes journal posts with draft: true"
    );
    assert(
      !after.posts.some((p) => p.id === draftSlug),
      "draft journal post id must not appear in loadJournal().posts"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})();

// Product draft filtering, automatic reference cleanup, & stale product page pruning
(function testProductDraftFilteringAndPruning() {
  const srcDataDir = path.join(__dirname, "../assets/data");
  const srcProductsDir = path.join(srcDataDir, "products");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yl-bsd-draft-"));
  const tmpDataDir = path.join(tmpDir, "assets/data");
  const productsDir = path.join(tmpDataDir, "products");
  const productsJsonPath = path.join(tmpDataDir, "products.json");
  const draftRefsPath = path.join(tmpDataDir, "product-draft-refs.json");
  const draftSlugA = "tmp-draft-product-a-unit-test";
  const draftSlugB = "tmp-draft-product-b-unit-test";
  const draftPathA = path.join(productsDir, draftSlugA + ".json");
  const draftPathB = path.join(productsDir, draftSlugB + ".json");
  try {
    fs.mkdirSync(productsDir, { recursive: true });
    fs.cpSync(srcProductsDir, productsDir, { recursive: true });
    for (const file of ["catalog-config.json", "site-reviews.json", "products.json"]) {
      fs.copyFileSync(path.join(srcDataDir, file), path.join(tmpDataDir, file));
    }
    const srcDraftRefs = path.join(srcDataDir, "product-draft-refs.json");
    if (fs.existsSync(srcDraftRefs)) {
      fs.copyFileSync(srcDraftRefs, draftRefsPath);
    }
    const before = buildScript.loadCatalog({ root: tmpDir });
    fs.writeFileSync(
      draftPathB,
      JSON.stringify(
        {
          id: draftSlugB,
          name: "Unfinished Draft Balm",
          draft: true,
          category: "salves",
          price: 22,
          description: "Private unpublished description"
        },
        null,
        2
      )
    );
    fs.writeFileSync(
      draftPathA,
      JSON.stringify(
        {
          id: draftSlugA,
          name: "Unfinished Draft Salve",
          draft: true,
          category: "salves",
          price: 18,
          ingredients: ["Secret Herb"]
        },
        null,
        2
      )
    );
    const after = buildScript.loadCatalog({ root: tmpDir });
    eq(
      after.products.length,
      before.products.length,
      "loadCatalog excludes products with draft: true"
    );
    assert(
      !after.products.some((p) => p.id === draftSlugA || p.id === draftSlugB),
      "draft product ids must not appear in loadCatalog().products"
    );
    const compiled = JSON.parse(fs.readFileSync(productsJsonPath, "utf8"));
    assert(
      !compiled.products.some((p) => p.id === draftSlugA || p.id === draftSlugB),
      "draft product ids must not be written into assets/data/products.json"
    );
    const draftRefs = JSON.parse(fs.readFileSync(draftRefsPath, "utf8"));
    assert(
      Array.isArray(draftRefs.drafts),
      "product-draft-refs.json must have a top-level drafts array"
    );
    const idxA = draftRefs.drafts.findIndex((d) => d.id === draftSlugA);
    const idxB = draftRefs.drafts.findIndex((d) => d.id === draftSlugB);
    assert(
      idxA !== -1 && idxB !== -1 && idxA < idxB,
      "product-draft-refs.json includes drafted products sorted deterministically by id"
    );
    eq(
      JSON.stringify(Object.keys(draftRefs.drafts[idxA]).sort()),
      JSON.stringify(["id", "name"]),
      "product-draft-refs.json entries only include id and name"
    );
    eq(
      draftRefs.drafts[idxA].name,
      "Unfinished Draft Salve",
      "product-draft-refs.json records draft product name"
    );

    // Toggling draft: false removes the product from product-draft-refs.json and includes it in products.json
    fs.writeFileSync(
      draftPathA,
      JSON.stringify(
        {
          id: draftSlugA,
          name: "Unfinished Draft Salve",
          draft: false,
          category: "salves",
          price: 18
        },
        null,
        2
      )
    );
    const afterPublish = buildScript.loadCatalog({ root: tmpDir });
    assert(
      afterPublish.products.some((p) => p.id === draftSlugA),
      "toggling draft: false restores product into loadCatalog().products"
    );
    const draftRefsAfterPublish = JSON.parse(fs.readFileSync(draftRefsPath, "utf8"));
    assert(
      !draftRefsAfterPublish.drafts.some((d) => d.id === draftSlugA),
      "toggling draft: false removes product from product-draft-refs.json"
    );
    assert(
      draftRefsAfterPublish.drafts.some((d) => d.id === draftSlugB),
      "remaining draft product stays in product-draft-refs.json"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  eq(
    JSON.stringify(
      buildScript.productPagesToPrune(
        [
          "sleep-salve.html",
          "sleep-salve.md",
          "retired-item.html",
          "retired-item.md",
          "README.txt"
        ],
        [{ id: "sleep-salve" }]
      )
    ),
    JSON.stringify(["retired-item.html", "retired-item.md"]),
    "productPagesToPrune removes stale .html and .md files for drafted/removed products only"
  );
  eq(
    JSON.stringify(buildScript.productPagesToPrune(["a.html", "a.md"], [{ id: "a" }])),
    JSON.stringify([]),
    "productPagesToPrune keeps active product .html and .md pages"
  );
})();

/* ---------- paired { photo, alt } & legacy string products.images + logo alt fallbacks ---------- */
(function () {
  eq(
    buildScript.productImageSrc("assets/img/foo.jpg"),
    "assets/img/foo.jpg",
    "productImageSrc handles legacy string gallery items"
  );
  eq(
    buildScript.productImageSrc({ photo: "assets/img/bar.webp", alt: "Bar closeup" }),
    "assets/img/bar.webp",
    "productImageSrc extracts photo from paired { photo, alt } gallery items"
  );
  eq(
    buildScript.productImageAlt("assets/img/foo.jpg", "Fallback alt"),
    "Fallback alt",
    "productImageAlt returns fallback for legacy string items"
  );
  eq(
    buildScript.productImageAlt(
      { photo: "assets/img/bar.webp", alt: "  Bar closeup  " },
      "Fallback"
    ),
    "Bar closeup",
    "productImageAlt returns trimmed editor-authored alt text when present"
  );
  eq(
    buildScript.productImageAlt({ photo: "assets/img/bar.webp", alt: "   " }, "Fallback"),
    "Fallback",
    "productImageAlt preserves fallback when alt is blank"
  );

  const galleryHtml = buildScript.renderPdpGalleryHtml(
    {
      id: "test-prod",
      name: "Test Salve",
      image: "assets/img/sleep-salve.jpg",
      imageAlt: "Main salve tin",
      images: [
        "assets/img/sleep-salve-alt1.jpg",
        { photo: "assets/img/beard-salve.jpg", alt: "Open tin texture" }
      ]
    },
    {}
  );
  assert(
    galleryHtml.includes(
      'data-images="/assets/img/sleep-salve.jpg|/assets/img/sleep-salve-alt1.jpg|/assets/img/beard-salve.jpg"'
    ),
    "renderPdpGalleryHtml supports mixed legacy strings and paired { photo, alt } gallery items"
  );
  assert(
    galleryHtml.includes('data-alt="Open tin texture"'),
    "renderPdpGalleryHtml emits data-alt on thumbnails with editor-authored alt text"
  );

  const customDesktopLogo = buildScript.logoPictureHtml("assets/img/logo.png", {}, "desktop", {
    alt: "Custom brand mark"
  });
  assert(
    customDesktopLogo.includes('alt="Custom brand mark"'),
    "logoPictureHtml uses editor-authored desktop logo alt text when provided"
  );
  const fallbackDesktopLogo = buildScript.logoPictureHtml("assets/img/logo.png", {}, "desktop", {});
  assert(
    fallbackDesktopLogo.includes('alt="Y&#39;allternative Living icon"'),
    "logoPictureHtml preserves default desktop logo alt fallback when blank"
  );
  const replacedLogos = buildScript.replaceLogoBlocks(
    '<img class="logo-desktop" src="/assets/img/logo.png" alt="old"><img class="logo-mobile" src="/assets/img/logo.jpg" alt="old">',
    "assets/img/logo.png",
    "assets/img/logo.jpg",
    {},
    { desktopAlt: "Desktop custom", mobileAlt: "Mobile custom" }
  );
  assert(
    replacedLogos.includes('alt="Desktop custom"') && replacedLogos.includes('alt="Mobile custom"'),
    "replaceLogoBlocks wires both desktopAlt and mobileAlt overrides"
  );
})();

/* A review added in /admin outgrows the typed rating beside it (2026-12-11:
   the page claimed 2 reviews over three of them, and the publish was refused). */
(function () {
  const review = (productId, rating) => ({ productId, rating });
  const rated = () => [{ id: "a", rating: { value: 5, count: 2 } }, { id: "b" }];
  const grown = buildScript.refreshOutgrownRatings(rated(), [
    review("a", 5),
    review("a", 5),
    review("a", 4),
    review("b", 1)
  ]);
  eq(grown[0].rating.count, 3, "a third review makes a typed count of 2 read 3");
  eq(grown[0].rating.value, 4.7, "and the average is the three reviews' own");
  assert(grown[1].rating === undefined, "a product with no typed rating is given none");
  const kept = buildScript.refreshOutgrownRatings(rated(), [review("a", 1)]);
  eq(
    JSON.stringify(kept[0].rating),
    JSON.stringify({ value: 5, count: 2 }),
    "a typed Etsy rating with more reviews than the site holds is left alone"
  );
})();

/* Deleting a product in /admin (2026-12-11): every place that picked it has to
   let go, and a gift set that held it must not be sold short. */
(function () {
  const products = [
    { id: "a", pairsWith: ["gone", "b"] },
    { id: "b", pairsWith: ["gone"] }
  ];
  const quiz = {
    questions: [
      {
        options: [
          {
            value: "gift",
            recommendedProductIds: ["gone", "a", "whole"],
            recommendedBundleIds: ["broken", "whole"]
          }
        ]
      }
    ]
  };
  const posts = [
    { id: "p", featuredProductId: "gone" },
    { id: "q", featuredProductId: "a" }
  ];
  const reviews = [
    { id: "r1", productId: "gone", text: "Loved it" },
    { id: "r2", productId: "a" }
  ];
  /* One free-shipping number drives the cart tier, the FAQ and the bar. */
  const shopWith = (amount) =>
    buildScript.applyFreeShippingToCatalog({
      shop: {
        freeShippingThreshold: amount,
        shippingMilestones: [
          { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
          { threshold: 60, reward: "Free Pocket Salve", icon: "gift" }
        ]
      },
      faq: [
        {
          question: "Do you offer free shipping?",
          answer: "Yes! Orders of $40 or more ship free."
        },
        { question: "Gift cards?", answer: "From $10 to $500." }
      ]
    });
  const at50 = shopWith(50);
  eq(
    at50.shop.shippingMilestones.map((m) => m.threshold),
    [50, 60],
    "the cart's free-shipping tier follows the threshold; the gift tier does not"
  );
  eq(
    at50.faq.map((f) => f.answer),
    ["Yes! Orders of $50 or more ship free.", "From $10 to $500."],
    "the FAQ states the threshold, and other amounts are left alone"
  );
  const off = shopWith(0);
  eq(
    [off.shop.shippingMilestones.map((m) => m.reward), off.faq.map((f) => f.question)],
    [["Free Pocket Salve"], ["Gift cards?"]],
    "free shipping off: its tier and its question leave the site"
  );
  eq(buildScript.freeShippingDollars({ freeShippingThreshold: "" }), 40, "a blank amount is $40");
  [
    ["Free shipping on orders of $40 or more", 50, "Free shipping on orders of $50 or more"],
    ["Free shipping on orders of $40 or more", 0, ""],
    ["Holiday orders ship through December 20!", 0, "Holiday orders ship through December 20!"]
  ].forEach(([text, amount, want]) => {
    const bar = { text };
    buildScript.applyFreeShippingToAnnouncement(bar, amount);
    eq(bar.text, want, `announcement "${text}" at ${amount}`);
  });
  eq(
    ["en pedidos de $40 o más", "Las órdenes de $40 o más", "a partir de $40+"].map((es) =>
      buildScript.withFreeShippingFigure(es, 50)
    ),
    ["en pedidos de $50 o más", "Las órdenes de $50 o más", "a partir de $50+"],
    "the Spanish sentences follow the threshold"
  );

  /* Dedicated free gift setting syncs shop.shippingMilestones cleanly. */
  const giftCatalog = (freeGift, milestones) =>
    buildScript.applyFreeGiftToCatalog({
      shop: {
        freeShippingThreshold: 40,
        ...(freeGift !== undefined ? { freeGift } : {}),
        shippingMilestones: milestones || [
          { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
          { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
        ]
      }
    });

  const giftRenamed = giftCatalog({ threshold: 75, name: "Free Lavender Lip Balm" });
  eq(
    giftRenamed.shop.shippingMilestones,
    [
      { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
      { threshold: 75, reward: "Free Lavender Lip Balm", icon: "gift" }
    ],
    "applyFreeGiftToCatalog updates existing gift tier threshold and reward label"
  );

  const giftPrefixNormalized = giftCatalog({ threshold: 80, name: "Cedarwood Lip Balm" });
  eq(
    giftPrefixNormalized.shop.shippingMilestones[1].reward,
    "Free Cedarwood Lip Balm",
    "applyFreeGiftToCatalog prefixes 'Free ' when omitted from gift name"
  );

  const giftOff = giftCatalog({ threshold: 0, name: "Free Handcrafted Pocket Salve" });
  eq(
    giftOff.shop.shippingMilestones,
    [{ threshold: 40, reward: "Free Tracked Shipping", icon: "truck" }],
    "applyFreeGiftToCatalog strips the gift tier when threshold is 0, keeping free shipping"
  );

  const giftAppended = giftCatalog({ threshold: 65, name: "Free Ritual Sample" }, [
    { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" }
  ]);
  eq(
    giftAppended.shop.shippingMilestones,
    [
      { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
      { threshold: 65, reward: "Free Ritual Sample", icon: "gift" }
    ],
    "applyFreeGiftToCatalog appends a gift tier when active and none exists"
  );

  const giftWithCustomTier = giftCatalog({ threshold: 0, name: "Free Pocket Salve" }, [
    { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
    { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" },
    { threshold: 100, reward: "VIP Sticker Pack", icon: "sparkle" }
  ]);
  eq(
    giftWithCustomTier.shop.shippingMilestones,
    [
      { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
      { threshold: 100, reward: "VIP Sticker Pack", icon: "sparkle" }
    ],
    "applyFreeGiftToCatalog leaves non-gift custom milestones untouched when turning gift off"
  );

  const legacyNoFreeGift = giftCatalog(undefined, [
    { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
    { threshold: 65, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
  ]);
  eq(
    legacyNoFreeGift.shop.shippingMilestones[1].threshold,
    65,
    "applyFreeGiftToCatalog preserves legacy milestones when shop.freeGift is absent"
  );
  eq(
    buildScript.freeGiftConfig({ freeGift: { threshold: "", name: "" } }),
    { threshold: 60, name: "Free Handcrafted Pocket Salve", explicit: true },
    "freeGiftConfig defaults blank threshold/name to $60 and Free Handcrafted Pocket Salve"
  );

  /* applyFreeGiftToCatalog keeps milestone when at least one configured option is live & in stock,
     and strips milestone + disables compiled freeGift + logs warning when zero options are valid. */
  const giftWithValidOption = buildScript.applyFreeGiftToCatalog({
    products: [
      { id: "frankincense-salve", name: "Frankincense Salve", inStock: true },
      { id: "sleep-salve", name: "Sleep Salve", inStock: false }
    ],
    shop: {
      freeShippingThreshold: 40,
      freeGift: {
        threshold: 60,
        name: "Free Handcrafted Pocket Salve",
        options: ["frankincense-salve", "sleep-salve"]
      },
      shippingMilestones: [
        { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
        { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
      ]
    }
  });
  eq(
    giftWithValidOption.shop.shippingMilestones.length,
    2,
    "applyFreeGiftToCatalog keeps the milestone gift tier when at least one configured option is live and in stock"
  );
  eq(
    giftWithValidOption.shop.freeGift.threshold,
    60,
    "applyFreeGiftToCatalog keeps compiled freeGift active when a valid option exists"
  );

  const origConsoleWarn = console.warn;
  const capturedGiftWarns = [];
  console.warn = (...args) => capturedGiftWarns.push(args.join(" "));
  let giftAllUnavailable;
  try {
    giftAllUnavailable = buildScript.applyFreeGiftToCatalog({
      products: [
        { id: "sleep-salve", name: "Sleep Salve", inStock: false },
        { id: "beard-salve", name: "Beard Salve", inStock: true, comingSoon: true },
        { id: "zero-salve", name: "Zero Salve", inStock: true, stock: 0 }
      ],
      shop: {
        freeShippingThreshold: 40,
        freeGift: {
          threshold: 60,
          name: "Free Handcrafted Pocket Salve",
          options: ["sleep-salve", "beard-salve", "zero-salve"]
        },
        shippingMilestones: [
          { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
          { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
        ]
      }
    });
  } finally {
    console.warn = origConsoleWarn;
  }
  eq(
    giftAllUnavailable.shop.shippingMilestones,
    [{ threshold: 40, reward: "Free Tracked Shipping", icon: "truck" }],
    "applyFreeGiftToCatalog strips the milestone gift tier when zero configured options are live and in stock"
  );
  eq(
    giftAllUnavailable.shop.freeGift.enabled,
    false,
    "applyFreeGiftToCatalog disables compiled freeGift when zero configured options are live and in stock"
  );
  eq(
    giftAllUnavailable.shop.freeGift.threshold,
    0,
    "applyFreeGiftToCatalog zeroes compiled freeGift threshold when zero configured options remain"
  );
  assert(
    capturedGiftWarns.some((w) => /WARNING free gift/i.test(w)),
    "applyFreeGiftToCatalog logs a build warning when disabling free gift due to zero valid options"
  );

  /* dropRemovedProducts cleans shop.freeGift.options and never emits options: [] with an active threshold. */
  const shopPartialRemoved = {
    freeGift: {
      threshold: 60,
      name: "Free Handcrafted Pocket Salve",
      options: ["a", "gone"]
    }
  };
  const partialGiftDrop = buildScript.dropRemovedProducts({
    products: [{ id: "a", inStock: true }],
    bundles: [],
    shop: shopPartialRemoved
  });
  eq(
    shopPartialRemoved.freeGift.options,
    ["a"],
    "dropRemovedProducts strips drafted/removed IDs from shop.freeGift.options"
  );
  eq(
    shopPartialRemoved.freeGift.threshold,
    60,
    "dropRemovedProducts keeps freeGift active when live options remain"
  );
  assert(
    partialGiftDrop.notes.some((n) => /free gift/i.test(n) && /gone/.test(n)),
    "dropRemovedProducts emits a build note when stripping a removed free gift option"
  );

  const shopAllRemoved = {
    freeGift: {
      threshold: 60,
      name: "Free Handcrafted Pocket Salve",
      options: ["gone", "also-gone"]
    },
    shippingMilestones: [
      { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
      { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
    ]
  };
  const allGiftDrop = buildScript.dropRemovedProducts({
    products: [{ id: "a", inStock: true }],
    bundles: [],
    shop: shopAllRemoved
  });
  eq(
    shopAllRemoved.freeGift.options,
    [],
    "dropRemovedProducts removes all drafted/deleted IDs from shop.freeGift.options"
  );
  eq(
    shopAllRemoved.freeGift.enabled,
    false,
    "dropRemovedProducts disables compiled freeGift instead of leaving options: [] with an active threshold"
  );
  eq(
    shopAllRemoved.freeGift.threshold,
    0,
    "dropRemovedProducts zeroes threshold when all configured free gift options were removed"
  );
  assert(
    allGiftDrop.notes.some((n) => /free gift is OFF/i.test(n) && /gone/.test(n)),
    "dropRemovedProducts logs a build note when all configured free gift options are removed"
  );
  const afterAllDropCatalog = buildScript.applyFreeGiftToCatalog({
    products: [{ id: "a", inStock: true }],
    shop: shopAllRemoved
  });
  eq(
    afterAllDropCatalog.shop.shippingMilestones,
    [{ threshold: 40, reward: "Free Tracked Shipping", icon: "truck" }],
    "applyFreeGiftToCatalog strips the gift milestone after dropRemovedProducts removes all configured options"
  );

  /* A rating stays only while a listing or a review backs it. */
  const rated = [
    { id: "listed", rating: { value: 5 }, etsyUrl: "https://www.etsy.com/listing/111/x" },
    { id: "reviewed", rating: { value: 5 } },
    { id: "bare", rating: { value: 5 } }
  ];
  buildScript.dropUnbackedRatings(rated, [{ productId: "reviewed" }], new Set(["111"]));
  eq(
    rated.filter((p) => p.rating).map((p) => p.id),
    ["listed", "reviewed"],
    "a rating nothing backs comes off the product instead of stopping the build"
  );

  const socialPosts = [
    { id: "ugc-live", image: "assets/img/a.jpg", productId: "a", productName: "Product A" },
    { id: "ugc-gone", image: "assets/img/b.jpg", productId: "gone", productName: "Gone Product" },
    { id: "ugc-plain", image: "assets/img/c.jpg", productId: "", productName: "" }
  ];
  const result = buildScript.dropRemovedProducts({
    reviews,
    products,
    bundles: [
      { id: "whole", name: "Whole", productIds: ["a", "b"] },
      { id: "broken", name: "Broken Set", productIds: ["a", "b", "gone"] }
    ],
    quiz,
    posts,
    socialPosts
  });
  eq(socialPosts.length, 3, "a social feed post stays live when its tagged product is removed");
  eq(
    JSON.stringify(socialPosts[0]),
    '{"id":"ugc-live","image":"assets/img/a.jpg","productId":"a","productName":"Product A"}',
    "a social feed post with a live product keeps its productId and productName"
  );
  eq(
    JSON.stringify(socialPosts[1]),
    '{"id":"ugc-gone","image":"assets/img/b.jpg","productId":"","productName":""}',
    "a social feed post with a removed/drafted product clears productId and productName"
  );
  assert(
    result.notes.some((n) => /ugc-gone/.test(n) && /gone/.test(n)),
    "the build log warns when a social feed post drops a removed product tag",
    result.notes.join(" | ")
  );
  eq(JSON.stringify(products[0].pairsWith), '["b"]', "a removed product leaves the pairings");
  assert(
    !("pairsWith" in products[1]),
    "a product left with no pairing has none, not an empty one"
  );
  eq(
    result.bundles.map((b) => b.id).join(),
    "whole",
    "a gift set that held a removed product comes off the shop whole"
  );
  const option = quiz.questions[0].options[0];
  eq(option.recommendedProductIds.join(), "a,whole", "the quiz stops recommending it");
  eq(option.recommendedBundleIds.join(), "whole", "and stops recommending that gift set");
  eq(
    JSON.stringify(reviews),
    '[{"id":"r1","text":"Loved it"},{"id":"r2","productId":"a"}]',
    "a review of it is kept, as one about the shop"
  );
  eq(posts.map((x) => x.featuredProductId).join(), ",a", "a journal post stops featuring it");
  const shelved = {
    questions: [
      {
        options: [
          { label: "Calm", categories: ["soak", "gone"], concerns: ["gone"], shopConcern: "gone" }
        ]
      }
    ]
  };
  buildScript.dropRemovedProducts({
    products,
    quiz: shelved,
    categories: [{ id: "soak" }],
    concerns: [{ id: "sleep" }]
  });
  eq(
    JSON.stringify(shelved.questions[0].options[0]),
    '{"label":"Calm","categories":["soak"],"concerns":[],"shopConcern":""}',
    "a quiz answer stops pointing at a removed category or vibe"
  );
  assert(
    result.notes.some((n) => /Broken Set/.test(n) && /OFF the shop/.test(n)),
    "the build log names the gift set that went",
    result.notes.join(" | ")
  );
  eq(
    buildScript.dropRemovedProducts({ products, bundles: result.bundles, quiz, posts }).notes
      .length,
    0,
    "with nothing removed, nothing changes and nothing is reported"
  );
})();

/* Shared site-metadata module parity & TOP_PAGES contract */
(function testSiteMetadataModule() {
  const siteMetadata = require("./lib/site-metadata.js");
  assert(
    siteMetadata.escapeHtml === buildScript.escapeHtml,
    "site-metadata.escapeHtml matches build-site-data.escapeHtml re-export"
  );
  assert(
    siteMetadata.truncateForMeta === buildScript.truncateForMeta,
    "site-metadata.truncateForMeta matches build-site-data.truncateForMeta re-export"
  );
  assert(
    siteMetadata.productImageSrc === buildScript.productImageSrc,
    "site-metadata.productImageSrc matches build-site-data.productImageSrc re-export"
  );
  assert(Array.isArray(siteMetadata.TOP_PAGES), "site-metadata.TOP_PAGES is an array");
  eq(siteMetadata.TOP_PAGES.length, 18, "site-metadata.TOP_PAGES contains all 18 top-level pages");
  assert(
    siteMetadata.TOP_PAGES.includes("safety.html"),
    "site-metadata.TOP_PAGES includes safety.html"
  );
  assert(
    siteMetadata.TOP_PAGES.includes("wholesale.html"),
    "site-metadata.TOP_PAGES includes wholesale.html"
  );
  assert(
    siteMetadata.TOP_PAGES.includes("ingredients.html"),
    "site-metadata.TOP_PAGES includes ingredients.html"
  );
  assert(Object.isFrozen(siteMetadata.TOP_PAGES), "site-metadata.TOP_PAGES is frozen");
})();

/* Static Ingredient Glossary directory (/ingredients.html) & PDP discovery links */
(function testIngredientDirectoryAndProductLinks() {
  const glossary = buildScript.loadIngredientGlossary(path.join(__dirname, ".."));
  const catalog = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/products.json"), "utf8")
  );
  const dir = buildScript.buildIngredientDirectoryData(catalog, glossary);
  eq(
    dir.totalCount,
    Object.keys(glossary.entries).length,
    "ingredient directory includes every curated glossary entry"
  );
  assert(
    dir.entries.every((e) => e.slug && e.definition && e.products.length > 0),
    "every ingredient directory entry has a slug, cosmetic definition, and at least one matching product"
  );
  const ingredientsHtml = fs.readFileSync(path.join(__dirname, "../ingredients.html"), "utf8");
  assert(
    ingredientsHtml.includes('id="arnica"') &&
      ingredientsHtml.includes('id="almond-oil"') &&
      ingredientsHtml.includes('id="sweet-almond-oil"'),
    "ingredients.html renders stable #<slug> anchors for entries"
  );
  assert(
    ingredientsHtml.includes('href="#sweet-almond-oil"') &&
      ingredientsHtml.includes('href="#vitamin-e-oil"'),
    "ingredients.html includes cross-reference links between near-duplicate naming pairs"
  );
  assert(
    ingredientsHtml.includes("/shop.html?q=Arnica") &&
      ingredientsHtml.includes("/products/sleep-salve.html"),
    "ingredients.html links to matching product pages and shop.html?q= search"
  );
  const sleepSalveHtml = fs.readFileSync(
    path.join(__dirname, "../products/sleep-salve.html"),
    "utf8"
  );
  assert(
    sleepSalveHtml.includes('href="/ingredients.html#arnica"') &&
      sleepSalveHtml.includes('href="../shop.html?q=Arnica"') &&
      sleepSalveHtml.includes('class="pdp-ingredients-glossary-link" href="/ingredients.html"'),
    "products/sleep-salve.html links Arnica disclosure to /ingredients.html#arnica, ../shop.html?q=Arnica, and the full glossary"
  );
})();

/* SERP <title> clamping via pdpPageTitle and HTML renderers */
(function testSerpTitleClamping() {
  const decodeTitle = (html) => {
    const m = html.match(/<title>([\s\S]*?)<\/title>/);
    assert(Boolean(m), "rendered HTML contains a <title> tag");
    return m[1]
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/\s+/g, " ")
      .trim();
  };

  // Short titles keep full brand suffix verbatim
  eq(
    buildScript.pdpPageTitle("Root & Ritual"),
    "Root & Ritual | Y'allternative Living",
    "pdpPageTitle preserves short journal title with full brand suffix"
  );
  eq(
    buildScript.pdpPageTitle("Sleep Salve"),
    "Sleep Salve | Y'allternative Living",
    "pdpPageTitle preserves short product name with full brand suffix"
  );

  // Medium titles fall back to shorter brand suffix
  const mediumName = "Small-Batch Appalachian Cedarwood & Pine"; // 40 chars (+24 = 64 > 60, +17 = 57 <= 60)
  eq(
    buildScript.pdpPageTitle(mediumName),
    mediumName + " | Y'allternative",
    "pdpPageTitle uses shorter brand suffix when full suffix exceeds 60 chars"
  );

  // Exact 60-character boundary is preserved verbatim without ellipsis
  const exact60 = "Small-Batch Botanical Salve Crafted for Appalachian Evenings";
  eq(exact60.length, 60, "test fixture exact60 is 60 characters");
  eq(
    buildScript.pdpPageTitle(exact60),
    exact60,
    "pdpPageTitle keeps exact 60-char primary title without truncation"
  );
  const exact60WithPipe = "Appalachian Botanical Care & Rituals | Y'allternative Living";
  eq(exact60WithPipe.length, 60, "test fixture exact60WithPipe is 60 characters");
  eq(
    buildScript.pdpPageTitle("Short Name", exact60WithPipe),
    exact60WithPipe,
    "pdpPageTitle keeps exact 60-char seoTitle with pipe verbatim"
  );

  // Over-60 primary title (including brand-containing title) is clamped to <= 60 with ellipsis
  const longPrimary65 = "Appalachian Botanical Comfort Salve With Slow Infused Calendula Oil";
  assert(longPrimary65.length > 60, "test fixture longPrimary65 exceeds 60 chars");
  const clampedPrimary = buildScript.pdpPageTitle(longPrimary65);
  assert(
    clampedPrimary.length <= 60 && clampedPrimary.endsWith("\u2026"),
    "pdpPageTitle clamps over-60 primary title to <= 60 chars with ellipsis"
  );

  const longBrandTitle = "Y'allternative Living Small-Batch Appalachian Botanical Comfort Salve";
  assert(longBrandTitle.length > 60, "test fixture longBrandTitle exceeds 60 chars");
  const clampedBrand = buildScript.pdpPageTitle(longBrandTitle);
  assert(
    clampedBrand.length <= 60 && clampedBrand.endsWith("\u2026"),
    "pdpPageTitle clamps over-60 brand-containing title to <= 60 chars"
  );

  // Over-60 seoTitle override (with and without "|") is clamped to <= 60
  const longSeoPipe = "Handcrafted Appalachian Botanical Comfort Salve | Y'allternative Living";
  const clampedSeoPipe = buildScript.pdpPageTitle("Short", longSeoPipe);
  assert(
    clampedSeoPipe.length <= 60 && clampedSeoPipe.endsWith("\u2026"),
    "pdpPageTitle clamps over-60 seoTitle containing pipe to <= 60 chars"
  );

  const longSeoNoPipe = "Handcrafted Appalachian Botanical Comfort Salve For Quiet Evenings";
  const clampedSeoNoPipe = buildScript.pdpPageTitle("Short", longSeoNoPipe);
  assert(
    clampedSeoNoPipe.length <= 60 && clampedSeoNoPipe.endsWith("\u2026"),
    "pdpPageTitle clamps over-60 seoTitle without pipe to <= 60 chars"
  );

  // Valid seoTitle overrides long primary title
  eq(
    buildScript.pdpPageTitle(longPrimary65, "Calendula Comfort Salve"),
    "Calendula Comfort Salve | Y'allternative Living",
    "pdpPageTitle prefers short seoTitle override over long primary title"
  );

  // HTML entities (& and ') are measured on decoded text before escapeHtml
  const ampTitle = "Pine & Cedar & Sage & Moss & Fern & Birch & Elderberry Botanical Salve";
  const clampedAmp = buildScript.pdpPageTitle(ampTitle);
  assert(clampedAmp.length <= 60, "pdpPageTitle clamps raw ampersand title to <= 60 decoded chars");

  // End-to-end HTML rendering for product page and journal post page
  const prodHtmlLong = buildScript.renderProductPdpHtml(
    {
      id: "long-title-salve",
      name: longPrimary65,
      price: 18,
      category: "salves",
      image: "assets/img/logo.png",
      description: "Small-batch botanical salve.",
      inStock: true
    },
    "https://yallternativeliving.com",
    "Salves",
    {},
    { salves: "Salves" },
    {}
  );
  const decodedProdTitle = decodeTitle(prodHtmlLong);
  assert(
    decodedProdTitle.length <= 60 && decodedProdTitle.endsWith("\u2026"),
    "renderProductPdpHtml clamps over-60 product name in <title> to <= 60 decoded chars"
  );

  const prodHtmlSeoLong = buildScript.renderProductPdpHtml(
    {
      id: "long-seo-salve",
      name: "Short Salve",
      seoTitle: longSeoPipe,
      price: 18,
      category: "salves",
      image: "assets/img/logo.png",
      description: "Small-batch botanical salve.",
      inStock: true
    },
    "https://yallternativeliving.com",
    "Salves",
    {},
    { salves: "Salves" },
    {}
  );
  const decodedProdSeoTitle = decodeTitle(prodHtmlSeoLong);
  assert(
    decodedProdSeoTitle.length <= 60 && decodedProdSeoTitle.endsWith("\u2026"),
    "renderProductPdpHtml clamps over-60 seoTitle in <title> to <= 60 decoded chars"
  );

  const postHtmlLong = buildScript.renderJournalPostHtml(
    {
      id: "long-journal-post",
      title: "Why Slow-Infused Appalachian Botanical Oils Take Six Full Weeks",
      date: "2026-10-01",
      excerpt: "Notes from the apothecary bench.",
      content: "Slow infusions reward patience."
    },
    { title: "Root & Ritual" },
    "https://yallternativeliving.com"
  );
  const decodedPostTitle = decodeTitle(postHtmlLong);
  assert(
    decodedPostTitle.length <= 60 && decodedPostTitle.endsWith("\u2026"),
    "renderJournalPostHtml clamps over-60 post title in <title> to <= 60 decoded chars"
  );

  const postHtmlSeoLong = buildScript.renderJournalPostHtml(
    {
      id: "long-seo-journal-post",
      title: "Short Post",
      seoTitle: longSeoPipe,
      date: "2026-10-01",
      excerpt: "Notes from the apothecary bench.",
      content: "Slow infusions reward patience."
    },
    { title: "Root & Ritual" },
    "https://yallternativeliving.com"
  );
  const decodedPostSeoTitle = decodeTitle(postHtmlSeoLong);
  assert(
    decodedPostSeoTitle.length <= 60 && decodedPostSeoTitle.endsWith("\u2026"),
    "renderJournalPostHtml clamps over-60 seoTitle in <title> to <= 60 decoded chars"
  );
})();

/* Shared loyalty config & #shopLoyaltyCallout build rendering */
(function testShopLoyaltyCallout() {
  const defaults = buildScript.normalizeLoyaltyConfig({});
  eq(defaults.enabled, true, "normalizeLoyaltyConfig defaults enabled to true");
  eq(defaults.name, "Alt-Points", "normalizeLoyaltyConfig defaults name to Alt-Points");
  eq(defaults.singular, "Alt-Point", "normalizeLoyaltyConfig defaults singular to Alt-Point");
  eq(defaults.rate, 1, "normalizeLoyaltyConfig defaults rate to 1");
  eq(defaults.emoji, "★", "normalizeLoyaltyConfig defaults emoji to ★");

  const blankFallback = buildScript.normalizeLoyaltyConfig({
    loyaltyPointsName: "   ",
    loyaltyPointsSingular: "",
    loyaltyPointsPerDollar: 0,
    loyaltyBadgeEmoji: "  "
  });
  eq(blankFallback.name, "Alt-Points", "blank loyaltyPointsName falls back to Alt-Points");
  eq(blankFallback.singular, "Alt-Point", "blank loyaltyPointsSingular falls back to Alt-Point");
  eq(blankFallback.rate, 1, "non-positive loyaltyPointsPerDollar falls back to 1");
  eq(blankFallback.emoji, "★", "blank loyaltyBadgeEmoji falls back to ★");

  const defaultHtml = buildScript.renderShopLoyaltyCalloutHtml({});
  assert(
    defaultHtml.includes('id="shopLoyaltyCallout"'),
    "default callout renders #shopLoyaltyCallout"
  );
  assert(
    defaultHtml.includes(
      "<strong>Alt-Points Rewards:</strong> Earn 1 Alt-Point per whole dollar—hit 100 Alt-Points"
    ),
    "default callout renders singular 1 Alt-Point and 100 Alt-Points"
  );
  assert(
    defaultHtml.includes("<strong>Give $5, Get $5 Referrals:</strong>") &&
      defaultHtml.includes('href="orders.html#loyalty"'),
    "default callout renders Give $5, Get $5 Referrals side by side with link to orders.html#loyalty"
  );

  const noPromoHtml = buildScript.renderShopLoyaltyCalloutHtml({
    enableLoyaltyPoints: true,
    enablePromoCodes: false
  });
  assert(
    !noPromoHtml.includes("Give $5, Get $5 Referrals") &&
      noPromoHtml.includes('href="orders.html#loyalty"'),
    "enablePromoCodes: false omits referral item while keeping orders.html#loyalty link"
  );

  const noOrdersHtml = buildScript.renderShopLoyaltyCalloutHtml({
    enableLoyaltyPoints: true,
    enablePromoCodes: true,
    enableOrderHistory: false
  });
  assert(
    !noOrdersHtml.includes('href="orders.html#loyalty"'),
    "enableOrderHistory: false omits orders.html#loyalty anchor in shop callout"
  );

  const customPluralHtml = buildScript.renderShopLoyaltyCalloutHtml({
    enableLoyaltyPoints: true,
    loyaltyPointsName: "Porch Points",
    loyaltyPointsSingular: "Porch Point",
    loyaltyPointsPerDollar: 2
  });
  assert(
    customPluralHtml.includes(
      "<strong>Porch Points Rewards:</strong> Earn 2 Porch Points per whole dollar—hit 100 Porch Points"
    ),
    "custom callout interpolates custom plural name and rate 2"
  );

  const customSingularHtml = buildScript.renderShopLoyaltyCalloutHtml({
    enableLoyaltyPoints: true,
    loyaltyPointsName: "Porch Points",
    loyaltyPointsSingular: "Porch Point",
    loyaltyPointsPerDollar: 1
  });
  assert(
    customSingularHtml.includes(
      "<strong>Porch Points Rewards:</strong> Earn 1 Porch Point per whole dollar—hit 100 Porch Points"
    ),
    "custom callout uses singular name when rate is 1"
  );

  const fractionalHtml = buildScript.renderShopLoyaltyCalloutHtml({
    loyaltyPointsName: "Porch Points",
    loyaltyPointsSingular: "Porch Point",
    loyaltyPointsPerDollar: 1.5
  });
  assert(
    fractionalHtml.includes("Earn 1.5 Porch Points per whole dollar"),
    "fractional rate uses plural points name"
  );

  const disabledHtml = buildScript.renderShopLoyaltyCalloutHtml({
    enableLoyaltyPoints: false,
    loyaltyPointsName: "Porch Points"
  });
  eq(disabledHtml, "", "enableLoyaltyPoints: false omits #shopLoyaltyCallout completely");

  const xssHtml = buildScript.renderShopLoyaltyCalloutHtml({
    loyaltyPointsName: '<img src=x onerror="alert(1)"> & Points',
    loyaltyPointsSingular: "<b>Point</b>",
    loyaltyPointsPerDollar: 1
  });
  assert(
    !xssHtml.includes("<img") &&
      !xssHtml.includes("<b>Point</b>") &&
      xssHtml.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; Points") &&
      xssHtml.includes("&lt;b&gt;Point&lt;/b&gt;"),
    "renderShopLoyaltyCalloutHtml escapes custom CMS strings"
  );
})();

/* projectClientCatalog & projectProductDetails */
(function testProjectClientCatalog() {
  const input = {
    products: [
      {
        id: "salve",
        name: "Miracle Salve",
        description: "",
        price: 18,
        originalPrice: null,
        etsyUrl: "https://www.etsy.com/listing/123",
        ritualTitle: "Working Hands Ritual",
        keywords: ["salve", "herbal balm"],
        pairsWith: ["tee"],
        scentProfile: {
          top: "Lavender",
          heart: "Chamomile",
          base: "Beeswax",
          intensity: "Medium",
          intensityScore: 3
        },
        usageGuide: {
          howToApply: "Apply a small dab.",
          storage: "Store in a cool, dry place.",
          patchTest: "Patch test first."
        }
      },
      {
        id: "gift-card",
        name: "Gift Card",
        description: "Delivered straight to their inbox.",
        price: 25,
        originalPrice: 30,
        etsyUrl: "https://www.etsy.com/shop/YallternativeLivinCO",
        scentProfile: null,
        usageGuide: {
          howToApply: "Redeem at checkout.",
          storage: ""
        }
      },
      {
        id: "tee",
        name: "Unisex Tee",
        description: "",
        price: 28,
        originalPrice: null,
        usageGuide: {
          howToApply: "Wash cold."
        }
      }
    ],
    faq: [{ question: "Shipping?", answer: "Ships in 2 days." }],
    bundles: [{ id: "set-1" }],
    shop: { freeShippingThreshold: 40 }
  };

  const snapshot = JSON.stringify(input);
  const projected = buildScript.projectClientCatalog(input);

  eq(
    JSON.stringify(input),
    snapshot,
    "projectClientCatalog does not mutate the input catalog or products"
  );
  assert(!Object.hasOwn(projected, "faq"), "projectClientCatalog omits top-level faq");
  eq(projected.bundles, input.bundles, "projectClientCatalog preserves bundles");
  eq(projected.shop, input.shop, "projectClientCatalog preserves shop");

  const [salve, giftCard, tee] = projected.products;
  assert(!Object.hasOwn(salve, "etsyUrl"), "projectClientCatalog omits etsyUrl");
  assert(!Object.hasOwn(salve, "ritualTitle"), "projectClientCatalog omits ritualTitle");
  assert(!Object.hasOwn(salve, "description"), "projectClientCatalog omits empty description");
  assert(!Object.hasOwn(salve, "originalPrice"), "projectClientCatalog omits null originalPrice");
  assert(
    !Object.hasOwn(salve, "usageGuide"),
    "projectClientCatalog omits usageGuide (moved to products-details-data.js)"
  );
  assert(
    !Object.hasOwn(salve, "scentProfile"),
    "projectClientCatalog omits scentProfile (moved to products-details-data.js)"
  );
  eq(
    salve.intensity,
    "Medium",
    "projectClientCatalog emits compact intensity string from scentProfile.intensity"
  );
  assert(
    !Object.hasOwn(salve, "keywords"),
    "projectClientCatalog omits keywords (moved to search-data.js)"
  );
  assert(
    !Object.hasOwn(salve, "pairsWith"),
    "projectClientCatalog omits pairsWith (moved to products-details-data.js)"
  );

  eq(
    giftCard.description,
    "Delivered straight to their inbox.",
    "projectClientCatalog retains non-empty description"
  );
  eq(giftCard.originalPrice, 30, "projectClientCatalog retains numeric originalPrice");
  assert(
    !Object.hasOwn(giftCard, "usageGuide"),
    "projectClientCatalog omits usageGuide when storage is empty string"
  );
  assert(!Object.hasOwn(giftCard, "scentProfile"), "projectClientCatalog omits null scentProfile");
  assert(
    !Object.hasOwn(giftCard, "intensity"),
    "projectClientCatalog omits intensity when scentProfile is null"
  );
  assert(
    !Object.hasOwn(tee, "usageGuide"),
    "projectClientCatalog omits usageGuide when storage is absent"
  );
  assert(
    !Object.hasOwn(tee, "intensity"),
    "projectClientCatalog omits intensity when scentProfile is absent"
  );

  const details = buildScript.projectProductDetails(input);
  eq(
    JSON.stringify(input),
    snapshot,
    "projectProductDetails does not mutate the input catalog or products"
  );
  eq(
    details,
    {
      salve: {
        scentProfile: {
          top: "Lavender",
          heart: "Chamomile",
          base: "Beeswax",
          intensity: "Medium",
          intensityScore: 3
        },
        storage: "Store in a cool, dry place.",
        pairsWith: ["tee"]
      }
    },
    "projectProductDetails maps non-empty scentProfile, storage, and pairsWith by product id and omits empty entries"
  );
})();

/* splitEventsForClient: separates past workshops from archived non-workshop markets */
(function testSplitEventsForClient() {
  const input = {
    upcoming: [
      { id: "m-upcoming", name: "Upcoming Market", date: "2027-06-01", type: "Alt Market" }
    ],
    workshops: [],
    past: [
      { id: "m-past-1", name: "Holiday Market", date: "2026-12-19", type: "Holiday Market" },
      { id: "w-past-type", name: "Potions Night", date: "2026-11-06", type: "Workshop" },
      { id: "w-past-kind", name: "Salve Class", date: "2026-10-01", kind: "workshop" },
      {
        id: "w-past-ticket",
        name: "Herb Blend",
        date: "2026-09-01",
        ticketId: "ticket-herb-blend"
      },
      { id: "m-past-2", name: "Flea Market", date: "2026-08-29", type: "Flea Market" }
    ]
  };
  const snapshot = JSON.stringify(input);
  const split = buildScript.splitEventsForClient(input);

  eq(JSON.stringify(input), snapshot, "splitEventsForClient does not mutate input events object");
  eq(split.coreEvents.upcoming, input.upcoming, "splitEventsForClient preserves upcoming events");
  eq(split.coreEvents.workshops, input.workshops, "splitEventsForClient preserves workshops array");
  eq(
    split.coreEvents.past.map((e) => e.id),
    ["w-past-type", "w-past-kind", "w-past-ticket"],
    "splitEventsForClient retains only past workshops in coreEvents.past"
  );
  eq(
    split.pastMarkets.map((e) => e.id),
    ["m-past-1", "m-past-2"],
    "splitEventsForClient moves archived non-workshop markets to pastMarkets"
  );

  // Verify generated events-data.js + events-past-data.js merge cleanly without duplicates
  const sandbox = {};
  const coreSrc = fs.readFileSync(
    path.join(__dirname, "..", "assets", "js", "events-data.js"),
    "utf8"
  );
  const pastSrc = fs.readFileSync(
    path.join(__dirname, "..", "assets", "js", "events-past-data.js"),
    "utf8"
  );
  new Function("window", coreSrc)(sandbox);
  assert(
    sandbox.YL_EVENTS && Array.isArray(sandbox.YL_EVENTS.past),
    "generated events-data.js populates window.YL_EVENTS.past"
  );
  assert(
    sandbox.YL_EVENTS.past.every((e) => buildScript.isPastWorkshopEvent(e)),
    "generated events-data.js contains only past workshops in window.YL_EVENTS.past"
  );
  new Function("window", pastSrc)(sandbox);
  const countAfterFirstMerge = sandbox.YL_EVENTS.past.length;
  assert(
    Array.isArray(sandbox.YL_EVENTS_PAST),
    "generated events-past-data.js sets window.YL_EVENTS_PAST"
  );
  assert(
    countAfterFirstMerge ===
      sandbox.YL_EVENTS.past.filter((e) => buildScript.isPastWorkshopEvent(e)).length +
        sandbox.YL_EVENTS_PAST.length,
    "generated events-past-data.js merges archived markets into window.YL_EVENTS.past"
  );
  // Running events-past-data.js a second time must not duplicate entries
  new Function("window", pastSrc)(sandbox);
  eq(
    sandbox.YL_EVENTS.past.length,
    countAfterFirstMerge,
    "re-executing events-past-data.js does not duplicate window.YL_EVENTS.past entries"
  );
})();

/* projectRuntimeContent: allowlisted runtime YL_CONTENT projection */
(function testProjectRuntimeContent() {
  const fullContent = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "assets", "data", "content.json"), "utf8")
  );
  fullContent.quiz = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", "assets", "data", "quiz.json"), "utf8")
  );
  const snapshot = structuredClone(fullContent);
  const projected = buildScript.projectRuntimeContent(fullContent);

  eq(fullContent, snapshot, "projectRuntimeContent does not mutate input content object");

  eq(
    Object.keys(projected).sort(),
    ["contact", "journal", "search", "shop", "site"],
    "projectRuntimeContent emits only global runtime-consumed top-level sections (excluding shop-only quiz)"
  );
  assert(
    !Object.hasOwn(projected, "quiz"),
    "projectRuntimeContent excludes shop-only quiz section (emitted in assets/js/quiz-data.js)"
  );

  const expectedPresentSiteKeys = buildScript.RUNTIME_CONTENT_SITE_KEYS.filter((k) =>
    Object.hasOwn(fullContent.site, k)
  ).sort();
  eq(
    Object.keys(projected.site).sort(),
    expectedPresentSiteKeys,
    "projectRuntimeContent emits exactly the allowlisted site keys present in content.json"
  );
  eq(buildScript.RUNTIME_CONTENT_SITE_KEYS.length, 36, "RUNTIME_CONTENT_SITE_KEYS has 36 entries");

  const emittedWithCatalog = buildScript.emitContentDataBundle(fullContent, {
    catalog: { shop: { freeShippingThreshold: 55 } }
  });
  assert(
    emittedWithCatalog.includes('"freeShippingThreshold": 55'),
    "emitContentDataBundle mirrors catalog.shop.freeShippingThreshold into YL_CONTENT.site"
  );
  const emittedDisabledShip = buildScript.emitContentDataBundle(fullContent, {
    catalog: { shop: { freeShippingThreshold: 0 } }
  });
  assert(
    emittedDisabledShip.includes('"freeShippingThreshold": 0'),
    "emitContentDataBundle preserves freeShippingThreshold: 0 when disabled"
  );

  for (const key of expectedPresentSiteKeys) {
    eq(projected.site[key], fullContent.site[key], `projectRuntimeContent preserves site.${key}`);
  }

  const withCartFlags = structuredClone(fullContent);
  withCartFlags.site.enableGiftOrders = false;
  withCartFlags.site.enableShareCart = false;
  const projectedWithCartFlags = buildScript.projectRuntimeContent(withCartFlags);
  eq(
    projectedWithCartFlags.site.enableGiftOrders,
    false,
    "projectRuntimeContent preserves site.enableGiftOrders when configured"
  );
  eq(
    projectedWithCartFlags.site.enableShareCart,
    false,
    "projectRuntimeContent preserves site.enableShareCart when configured"
  );

  for (const omittedSection of ["about", "home", "events", "orders", "legal", "faq"]) {
    assert(
      !Object.hasOwn(projected, omittedSection),
      `projectRuntimeContent omits build-only section '${omittedSection}'`
    );
  }
  for (const omittedSiteKey of [
    "automations",
    "logoDesktop",
    "footerTagline",
    "kitFormAction",
    "umamiWebsiteId",
    "birthdayTitle",
    "enableLowStockAlerts"
  ]) {
    assert(
      !Object.hasOwn(projected.site, omittedSiteKey),
      `projectRuntimeContent omits non-runtime site key '${omittedSiteKey}'`
    );
  }

  eq(Object.keys(projected.shop), ["safetyNotes"], "projected.shop keeps only safetyNotes");
  eq(
    projected.shop.safetyNotes,
    fullContent.shop.safetyNotes,
    "projected.shop.safetyNotes matches source"
  );
  eq(Object.keys(projected.contact), ["email"], "projected.contact keeps only email");
  eq(projected.contact.email, fullContent.contact.email, "projected.contact.email matches source");
  eq(Object.keys(projected.journal), ["title"], "projected.journal keeps only title");
  eq(projected.journal.title, fullContent.journal.title, "projected.journal.title matches source");
  eq(Object.keys(projected.search), ["popularChips"], "projected.search keeps only popularChips");
  eq(
    projected.search.popularChips,
    fullContent.search.popularChips,
    "projected.search.popularChips matches source"
  );
  const projectedQuiz = buildScript.projectRuntimeQuiz(fullContent.quiz);
  eq(
    Object.keys(projectedQuiz).sort(),
    ["eyebrow", "questions", "subtitle", "title"],
    "projectRuntimeQuiz keeps only eyebrow, title, subtitle, and questions"
  );
  eq(
    projectedQuiz.questions,
    fullContent.quiz.questions,
    "projectRuntimeQuiz.questions matches source"
  );
  assert(
    !Object.hasOwn(projectedQuiz, "buttonText") &&
      !Object.hasOwn(projectedQuiz, "modalTitle") &&
      !Object.hasOwn(projectedQuiz, "modalSubtitle"),
    "projectRuntimeQuiz omits unused static modal/button keys"
  );
})();

/* Shared variant pill rendering across PDP, sticky bar, ritual, and bundle pickers */
(function testSharedVariantPillRendering() {
  const spreadProduct = {
    id: "test-pill-salve",
    name: "Test Pill Salve",
    category: "salves",
    price: 20,
    image: "/assets/img/frankincense-salve.jpg",
    blurb: "Test salve blurb",
    variants: {
      name: "Size",
      options: [
        { label: "Travel", priceDelta: -6, soldOut: true, image: "/assets/img/travel.jpg" },
        { label: "Standard", priceDelta: 0, image: "/assets/img/standard.jpg" },
        { label: "Large", priceDelta: 8 }
      ]
    }
  };

  /* 1. Main PDP picker: clickable sold-out pill, explicit for/id, data-image, price spread */
  const pdpHtml = buildScript.renderProductPdpHtml(
    spreadProduct,
    "https://yallternativeliving.com",
    "Salves & Balms"
  );
  assert(
    pdpHtml.includes('<label class="pdp-variant-option is-sold-out" for="pdpVariant0">') &&
      pdpHtml.includes(
        '<input type="radio" name="pdpVariant" id="pdpVariant0" value="Travel" data-delta="-6" data-image="/assets/img/travel.jpg" data-sold-out="true">'
      ) &&
      !pdpHtml.includes('id="pdpVariant0" value="Travel" data-delta="-6" disabled') &&
      pdpHtml.includes("<span>Travel <small>sold out</small></span>"),
    "main PDP keeps sold-out variant pill clickable (no disabled attr) with for/id and data-image"
  );
  assert(
    pdpHtml.includes(
      '<input type="radio" name="pdpVariant" id="pdpVariant1" value="Standard" data-delta="0" data-image="/assets/img/standard.jpg" checked>'
    ) &&
      pdpHtml.includes(
        '<span>Standard <small class="pdp-variant-price">&middot; $20</small></span>'
      ) &&
      pdpHtml.includes('<span>Large <small class="pdp-variant-price">&middot; $28</small></span>'),
    "main PDP selects first available option and renders price spread suffixes"
  );

  /* 2. Sticky bar picker: clickable sold-out pill, data-image, initialLabel from first available */
  const stickyHtml = buildScript.renderStickyBarHtml(spreadProduct, "Salves & Balms");
  assert(
    stickyHtml.includes('<strong class="pdp-sticky-variant-value">Standard</strong>'),
    "renderStickyBarHtml resolves initialLabel from first available option"
  );
  assert(
    stickyHtml.includes(
      '<input type="radio" name="pdpStickyVariant" value="Travel" data-delta="-6" data-image="/assets/img/travel.jpg" data-sold-out="true">'
    ) &&
      !stickyHtml.includes('name="pdpStickyVariant" value="Travel" data-delta="-6" disabled') &&
      stickyHtml.includes(
        '<input type="radio" name="pdpStickyVariant" value="Standard" data-delta="0" data-image="/assets/img/standard.jpg" checked>'
      ) &&
      stickyHtml.includes(
        '<span>Large <small class="pdp-variant-price">&middot; $28</small></span>'
      ),
    "renderStickyBarHtml renders clickable sold-out pill, data-image, checked first available, and price spread"
  );

  /* 3. Ritual picker: disables sold-out option, includes data-product-id, selects first available */
  const ritualBase = {
    id: "test-ritual-base",
    name: "Ritual Base",
    category: "salves",
    price: 15,
    image: "/assets/img/bug-spray.jpg",
    pairsWith: ["test-pill-salve"]
  };
  const ritualHtml = buildScript.renderRitualSectionHtml(
    ritualBase,
    { "test-ritual-base": ritualBase, "test-pill-salve": spreadProduct },
    { salves: "Salves" }
  );
  assert(
    ritualHtml.includes(
      '<input type="radio" class="pdp-ritual-variant-radio" name="ritual_variant_test-pill-salve" value="Travel" data-delta="-6" data-product-id="test-pill-salve" disabled aria-disabled="true" data-sold-out="true">'
    ) &&
      ritualHtml.includes(
        '<input type="radio" class="pdp-ritual-variant-radio" name="ritual_variant_test-pill-salve" value="Standard" data-delta="0" data-product-id="test-pill-salve" checked>'
      ),
    "renderRitualSectionHtml disables sold-out option and checks first available option"
  );

  /* 4. Non-finite priceDelta fallbacks (NaN, Infinity, -Infinity, undefined) do not trigger price spread */
  const nonFiniteProd = {
    id: "test-non-finite",
    name: "Non-Finite Delta Product",
    category: "salves",
    price: 18,
    image: "/assets/img/bug-spray.jpg",
    blurb: "Test",
    variants: {
      name: "Scent",
      options: [
        { label: "Pine", priceDelta: NaN },
        { label: "Cedar", priceDelta: Infinity },
        { label: "Moss", priceDelta: -Infinity },
        { label: "Sage" }
      ]
    }
  };
  const nonFinitePdp = buildScript.renderProductPdpHtml(
    nonFiniteProd,
    "https://yallternativeliving.com",
    "Salves"
  );
  assert(
    nonFinitePdp.includes('value="Pine" data-delta="0" checked') &&
      nonFinitePdp.includes('value="Cedar" data-delta="0"') &&
      nonFinitePdp.includes('value="Moss" data-delta="0"') &&
      nonFinitePdp.includes('value="Sage" data-delta="0"') &&
      !nonFinitePdp.includes("pdp-variant-price"),
    "non-finite priceDelta values normalize to data-delta=0 and omit price spread suffixes"
  );
  const nonFiniteSticky = buildScript.renderStickyBarHtml(nonFiniteProd, "Salves");
  assert(
    nonFiniteSticky.includes('value="Cedar" data-delta="0"') &&
      !nonFiniteSticky.includes("pdp-variant-price"),
    "renderStickyBarHtml normalizes non-finite priceDelta to 0 without bogus price spread"
  );

  /* 5. Missing base price omits price suffix even when deltas differ */
  const noPriceProd = {
    id: "test-no-price",
    name: "No Base Price",
    category: "salves",
    image: "/assets/img/bug-spray.jpg",
    blurb: "Test",
    variants: {
      name: "Size",
      options: [
        { label: "Small", priceDelta: 0 },
        { label: "Large", priceDelta: 5 }
      ]
    }
  };
  const noPriceSticky = buildScript.renderStickyBarHtml(noPriceProd, "Salves");
  assert(
    noPriceSticky.includes('value="Large" data-delta="5"') &&
      !noPriceSticky.includes("pdp-variant-price"),
    "renderStickyBarHtml omits .pdp-variant-price when base price is missing"
  );
  const noPriceRitual = buildScript.renderRitualSectionHtml(
    {
      id: "ritual-host",
      name: "Host",
      category: "salves",
      price: 10,
      image: "/assets/img/bug-spray.jpg",
      pairsWith: ["test-no-price"]
    },
    { "test-no-price": noPriceProd },
    { salves: "Salves" }
  );
  assert(
    noPriceRitual.includes('value="Large" data-delta="5"') &&
      !noPriceRitual.includes("pdp-variant-price"),
    "renderRitualSectionHtml omits .pdp-variant-price when base price is missing"
  );

  /* 6. All sold-out options: no checked radio, sticky bar falls back to options[0].label */
  const allSoldOutProd = {
    id: "test-all-sold-out",
    name: "All Sold Out",
    category: "salves",
    price: 20,
    image: "/assets/img/bug-spray.jpg",
    blurb: "Test",
    variants: {
      name: "Size",
      options: [
        { label: "Small", priceDelta: 0, soldOut: true },
        { label: "Large", priceDelta: 4, soldOut: true }
      ]
    }
  };
  const allSoldOutSticky = buildScript.renderStickyBarHtml(allSoldOutProd, "Salves");
  assert(
    allSoldOutSticky.includes('<strong class="pdp-sticky-variant-value">Small</strong>') &&
      !allSoldOutSticky.includes(" checked>") &&
      allSoldOutSticky.includes('value="Small" data-delta="0" data-sold-out="true"') &&
      allSoldOutSticky.includes('value="Large" data-delta="4" data-sold-out="true"'),
    "all-sold-out sticky bar omits checked radio and falls back to first option label"
  );

  /* 7. Bundle picker: no default checked radio, disables sold-out, respects memberBase > 0 */
  const bundleMemberPriced = {
    id: "bundle-salve",
    name: "Bundle Salve",
    price: 20,
    image: "/assets/img/frankincense-salve.jpg",
    variants: {
      name: "Size",
      options: [
        { label: "1 oz", priceDelta: -6 },
        { label: "2 oz", priceDelta: 0, soldOut: true }
      ]
    }
  };
  const bundleMemberZeroBase = {
    id: "bundle-freebie",
    name: "Bundle Freebie",
    price: 0,
    image: "/assets/img/bug-spray.jpg",
    variants: {
      name: "Style",
      options: [
        { label: "A", priceDelta: 0 },
        { label: "B", priceDelta: 3 }
      ]
    }
  };
  const bundleHtml = buildScript.renderBundleCardHtml(
    {
      id: "test-gift-set",
      name: "Test Gift Set",
      blurb: "A test set",
      productIds: ["bundle-salve", "bundle-freebie"],
      discountPercent: 10
    },
    {
      "bundle-salve": bundleMemberPriced,
      "bundle-freebie": bundleMemberZeroBase
    },
    {}
  );
  assert(
    !bundleHtml.includes(" checked>") &&
      bundleHtml.includes(
        '<input type="radio" class="bundle-variant-radio" name="bundle-variant-test-gift-set-bundle-salve" value="1 oz" data-delta="-6" data-product-id="bundle-salve">'
      ) &&
      bundleHtml.includes(
        '<span>1 oz <small class="pdp-variant-price">&middot; $14</small></span>'
      ) &&
      bundleHtml.includes(
        '<input type="radio" class="bundle-variant-radio" name="bundle-variant-test-gift-set-bundle-salve" value="2 oz" data-delta="0" data-product-id="bundle-salve" disabled aria-disabled="true" data-sold-out="true">'
      ),
    "renderBundleCardHtml omits default checked radio, disables sold-out option, and shows price suffix when memberBase > 0"
  );
  assert(
    bundleHtml.includes(
      '<input type="radio" class="bundle-variant-radio" name="bundle-variant-test-gift-set-bundle-freebie" value="B" data-delta="3" data-product-id="bundle-freebie"><span>B</span>'
    ),
    "renderBundleCardHtml omits .pdp-variant-price when memberBase is 0"
  );
})();

/* renderEventCardBodyHtml: shared .card-body helper for past and upcoming events */
(function eventCardBodyHelperTests() {
  assert(
    typeof buildScript.renderEventCardBodyHtml === "function",
    "renderEventCardBodyHtml is exported"
  );

  const calSvg =
    '<svg class="yl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>';
  const pinSvg =
    '<svg class="yl-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path><circle cx="12" cy="10" r="3"></circle></svg>';

  /* 1. Past-event rendering: 12-space indent, no defaultCategory, trims trailing invitation */
  const pastHtml = buildScript.renderEventCardBodyHtml(
    {
      name: "Holiday & Craft Market",
      type: "Holiday Market",
      date: "2026-12-19",
      dateLabel: "December 19, 2026 · Saturday, 11am–3pm",
      location: "Travelers Rest, SC",
      venue: "Trailblazer Park",
      address: "235 Trailblazer Dr, Travelers Rest, SC",
      note: "Handmade salves & soaks. Come find our table."
    },
    { indent: "            ", trimPastInvitation: true }
  );
  eq(
    pastHtml,
    '            <div class="card-body">\n' +
      '              <span class="card-cat">Holiday Market</span>\n' +
      "              <h3>Holiday &amp; Craft Market</h3>\n" +
      '              <p class="event-date"><time datetime="2026-12-19">' +
      calSvg +
      " December 19, 2026 · Saturday, 11am–3pm</time></p>\n" +
      '              <p class="event-location"><span class="event-venue-name">' +
      pinSvg +
      " Travelers Rest, SC</span></p>\n" +
      '              <p class="event-venue-address"><span class="event-place">Trailblazer Park</span> <span class="event-addr-divider" aria-hidden="true">·</span> <span class="event-street">235 Trailblazer Dr</span></p>\n' +
      '              <p class="event-desc">Handmade salves &amp; soaks.</p>\n' +
      "            </div>\n",
    "renderEventCardBodyHtml renders past event with 12-space indent, both venue+street, and trimmed past invitation"
  );

  /* 2. Past-event note that is ONLY the invitation omits .event-desc completely */
  const pastOnlyInvite = buildScript.renderEventCardBodyHtml(
    {
      name: "Autumn Pop-Up",
      date: "2026-10-10",
      dateLabel: "October 10, 2026",
      note: "  come find our table  "
    },
    { indent: "            ", trimPastInvitation: true }
  );
  assert(
    !pastOnlyInvite.includes('class="event-desc"') &&
      !pastOnlyInvite.includes('class="card-cat"') &&
      !pastOnlyInvite.includes('class="event-location"') &&
      !pastOnlyInvite.includes('class="event-venue-address"'),
    "renderEventCardBodyHtml omits empty category, location, venue/street, and trimmed-to-empty description"
  );

  /* 3. Upcoming-event rendering: 10-space indent, defaultCategory fallback, preserves invitation, includes actionsHtml */
  const actionsHtml =
    '            <div class="event-actions-row">\n' +
    '              <div class="event-cta-main">\n' +
    '                <a class="btn btn-primary btn-sm btn-block" href="shop.html?pickup_market=spring-fest#shop-catalog">Reserve / Pick Up at This Booth</a>\n' +
    "              </div>\n" +
    "            </div>\n";
  const upcomingHtml = buildScript.renderEventCardBodyHtml(
    {
      id: "spring-fest",
      name: "Spring Fest",
      date: "2027-04-12",
      dateLabel: "April 12, 2027",
      location: "Landrum, SC",
      venue: "Depot Park",
      address: "100 Main St, Landrum, SC",
      note: "Fresh batches. Come find our table."
    },
    {
      indent: "          ",
      defaultCategory: "Pop-Up Market",
      actionsHtml: actionsHtml
    }
  );
  eq(
    upcomingHtml,
    '          <div class="card-body">\n' +
      '            <span class="card-cat">Pop-Up Market</span>\n' +
      "            <h3>Spring Fest</h3>\n" +
      '            <p class="event-date"><time datetime="2027-04-12">' +
      calSvg +
      " April 12, 2027</time></p>\n" +
      '            <p class="event-location"><span class="event-venue-name">' +
      pinSvg +
      " Landrum, SC</span></p>\n" +
      '            <p class="event-venue-address"><span class="event-place">Depot Park</span> <span class="event-addr-divider" aria-hidden="true">·</span> <span class="event-street">100 Main St</span></p>\n' +
      '            <p class="event-desc">Fresh batches. Come find our table.</p>\n' +
      actionsHtml +
      "          </div>\n",
    "renderEventCardBodyHtml renders upcoming event with 10-space indent, defaultCategory, full note, and actionsHtml"
  );

  /* 4. Venue-only and street-only branches of venueAddressHtml */
  const venueOnlyHtml = buildScript.renderEventCardBodyHtml(
    {
      name: "Venue Only Market",
      type: "Artisan Fair",
      date: "2027-05-01",
      dateLabel: "May 1, 2027",
      venue: "Aurora Farms"
    },
    { indent: "          ", defaultCategory: "Pop-Up Market" }
  );
  assert(
    venueOnlyHtml.includes('<span class="card-cat">Artisan Fair</span>') &&
      venueOnlyHtml.includes(
        '            <p class="event-venue-address"><span class="event-place">Aurora Farms</span></p>\n'
      ) &&
      !venueOnlyHtml.includes("event-addr-divider") &&
      !venueOnlyHtml.includes("event-street"),
    "renderEventCardBodyHtml renders venue-only branch without divider or street and prefers ev.type over defaultCategory"
  );

  const streetOnlyHtml = buildScript.renderEventCardBodyHtml(
    {
      name: "Street Only Market",
      date: "2027-05-08",
      dateLabel: "May 8, 2027",
      address: "420 Trade St"
    },
    { indent: "            " }
  );
  assert(
    streetOnlyHtml.includes(
      '              <p class="event-venue-address"><span class="event-street">420 Trade St</span></p>\n'
    ) &&
      !streetOnlyHtml.includes("event-addr-divider") &&
      !streetOnlyHtml.includes("event-place"),
    "renderEventCardBodyHtml renders street-only branch without divider or place"
  );
})();

(function testFooterCopyDefaultsAndContactPlaceholders() {
  eq(
    buildScript.resolveSiteFooterCopy(
      { footerTagline: "  Custom tagline & notes  " },
      "footerTagline"
    ),
    "Custom tagline & notes",
    "resolveSiteFooterCopy trims and returns custom footerTagline"
  );
  eq(
    buildScript.resolveSiteFooterCopy({ footerTagline: "   " }, "footerTagline"),
    buildScript.SITE_FOOTER_COPY_DEFAULTS.footerTagline,
    "resolveSiteFooterCopy falls back to default when footerTagline is blank"
  );
  eq(
    buildScript.resolveSiteFooterCopy({}, "newsletterTitle"),
    buildScript.SITE_FOOTER_COPY_DEFAULTS.newsletterTitle,
    "resolveSiteFooterCopy falls back to default when newsletterTitle is missing"
  );
  eq(
    buildScript.resolveSiteFooterCopy({ newsletterSubtext: "" }, "newsletterSubtext"),
    buildScript.SITE_FOOTER_COPY_DEFAULTS.newsletterSubtext,
    "resolveSiteFooterCopy falls back to default when newsletterSubtext is empty"
  );

  const sampleForm =
    '<input type="text" id="name" name="name" placeholder="Old name" required>\n' +
    '<input type="email" id="email" name="_replyto" placeholder="old@example.com" required>\n' +
    '<textarea id="message" name="message" rows="5" placeholder="Old msg" required></textarea>';
  const updatedOnce = buildScript.setControlPlaceholder(
    buildScript.setControlPlaceholder(
      buildScript.setControlPlaceholder(sampleForm, "name", 'Ada "Ace" & $10 <tag>'),
      "email",
      "ada@example.com"
    ),
    "message",
    "Need $40 custom salve order"
  );
  const updatedTwice = buildScript.setControlPlaceholder(
    buildScript.setControlPlaceholder(
      buildScript.setControlPlaceholder(updatedOnce, "name", 'Ada "Ace" & $10 <tag>'),
      "email",
      "ada@example.com"
    ),
    "message",
    "Need $40 custom salve order"
  );
  eq(updatedTwice, updatedOnce, "setControlPlaceholder is idempotent across repeated runs");
  assert(
    updatedOnce.includes(
      'id="name" name="name" placeholder="Ada &quot;Ace&quot; &amp; $10 &lt;tag&gt;"'
    ) &&
      updatedOnce.includes('id="email" name="_replyto" placeholder="ada@example.com"') &&
      updatedOnce.includes(
        'id="message" name="message" rows="5" placeholder="Need $40 custom salve order"'
      ),
    "setControlPlaceholder escapes HTML, preserves dollar signs, and updates input and textarea controls"
  );
  assert(
    !updatedOnce.includes("<!--YL:"),
    "setControlPlaceholder never injects comment markers inside HTML attributes"
  );

  const repoRoot = path.join(__dirname, "..");
  const footerTemplate = fs.readFileSync(
    path.join(repoRoot, "assets", "data", "footer.html"),
    "utf8"
  );
  for (const marker of [
    "site.footerTagline",
    "site.newsletterTitle",
    "site.newsletterSubtext",
    "footer.journal",
    "footer.wholesale"
  ]) {
    assert(
      footerTemplate.includes(`<!--YL:${marker}-->`) &&
        footerTemplate.includes(`<!--/YL:${marker}-->`),
      `assets/data/footer.html includes <!--YL:${marker}--> markers`
    );
  }

  const gatedOff = buildScript.applyFooterJournalGate(footerTemplate, false);
  const gatedOn = buildScript.applyFooterJournalGate(gatedOff, true);
  assert(
    gatedOff.includes("<!--YL:footer.journal--><!--/YL:footer.journal-->") &&
      !gatedOff.includes('href="/journal.html"'),
    "applyFooterJournalGate omits /journal.html link when enableJournal is false"
  );
  assert(
    gatedOn.includes(
      '<!--YL:footer.journal--><li><a href="/journal.html">Journal</a></li><!--/YL:footer.journal-->'
    ),
    "applyFooterJournalGate restores /journal.html link when enableJournal is flipped back on"
  );

  const wsGatedOff = buildScript.applyFooterWholesaleGate(footerTemplate, false);
  const wsGatedOn = buildScript.applyFooterWholesaleGate(wsGatedOff, true);
  assert(
    wsGatedOff.includes("<!--YL:footer.wholesale--><!--/YL:footer.wholesale-->") &&
      !wsGatedOff.includes('href="/wholesale.html"'),
    "applyFooterWholesaleGate omits /wholesale.html link when enableWholesale is false"
  );
  assert(
    wsGatedOn.includes(
      '<!--YL:footer.wholesale--><li><a href="/wholesale.html">Wholesale &amp; Stockists</a></li><!--/YL:footer.wholesale-->'
    ),
    "applyFooterWholesaleGate restores /wholesale.html link when enableWholesale is flipped back on"
  );

  const indexHtml = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
  const welcomeHtml = fs.readFileSync(path.join(repoRoot, "welcome.html"), "utf8");
  const contactHtml = fs.readFileSync(path.join(repoRoot, "contact.html"), "utf8");
  const contentJson = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "assets", "data", "content.json"), "utf8")
  );
  const journalOn = !!(contentJson.site && contentJson.site.enableJournal);
  assert(
    indexHtml.includes('href="/journal.html"') === journalOn,
    `index.html footer Journal link matches site.enableJournal=${journalOn}`
  );
  assert(
    indexHtml.includes("<!--YL:site.footerTagline-->") &&
      indexHtml.includes("<!--YL:site.newsletterTitle-->") &&
      indexHtml.includes("<!--YL:site.newsletterSubtext-->"),
    "index.html carries footerTagline, newsletterTitle, and newsletterSubtext markers"
  );
  assert(
    welcomeHtml.includes("<!--YL:site.footerTagline-->") &&
      !welcomeHtml.includes('id="footerSignup"'),
    "welcome.html carries footerTagline marker while omitting #footerSignup"
  );
  assert(
    !/placeholder="[^"]*<!--YL:/.test(contactHtml),
    "contact.html has zero YL comment markers inside placeholder attributes"
  );
})();

console.log(`\nbuild-site-data.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
