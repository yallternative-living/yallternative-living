/**
 * @fileoverview Comprehensive unit test suite for the shared CMS & CI
 * validation module (admin/cms-validation-rules.js), blocking preSave hook,
 * plain-language error card rendering, and admin/config.yml schema bounds.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const yaml = require("js-yaml");

const ROOT = path.resolve(__dirname, "..");
const rules = require("../admin/cms-validation-rules.js");
const queryPolicy = require("../admin/search-query-policy.js");
const searchRules = require("./lib/search-enrichment-rules.js");
const cmsLabels = require("../admin/cms-labels.js");

console.log("Running Shared CMS Validation Rules Test Suite...");

// ---------------------------------------------------------------------------
// 1. Browser + Node dual export (no build step)
// ---------------------------------------------------------------------------
console.log("--- 1. Browser window.CmsValidationRules & Node module.exports ---");
{
  const src = fs.readFileSync(path.join(ROOT, "admin/cms-validation-rules.js"), "utf8");
  const policySrc = fs.readFileSync(path.join(ROOT, "admin/search-query-policy.js"), "utf8");
  const workshopUtilsSrc = fs.readFileSync(path.join(ROOT, "assets/js/workshop-utils.js"), "utf8");
  const sandbox = { window: {} };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(workshopUtilsSrc, sandbox);
  vm.runInNewContext(policySrc, sandbox);
  vm.runInNewContext(src, sandbox);
  assert(
    sandbox.window.YL_WORKSHOP_UTILS &&
      typeof sandbox.window.YL_WORKSHOP_UTILS.workshopSellsOnSite === "function",
    "assets/js/workshop-utils.js must attach YL_WORKSHOP_UTILS to window in browsers"
  );
  assert(
    sandbox.window.SearchQueryPolicy &&
      typeof sandbox.window.SearchQueryPolicy.containsPhrase === "function",
    "admin/search-query-policy.js must attach SearchQueryPolicy to window in browsers"
  );
  assert(
    sandbox.window.CmsValidationRules &&
      typeof sandbox.window.CmsValidationRules.validateEntry === "function" &&
      typeof sandbox.window.CmsValidationRules.validateWorkshopTicketing === "function",
    "admin/cms-validation-rules.js must attach CmsValidationRules (including validateWorkshopTicketing) to window in browsers"
  );
  assert(
    sandbox.window.CmsValidationRules.validateWorkshopTicketing({
      workshops: [{ name: "Browser Workshop", price: 60 }]
    }).some((i) => i.ruleId === "workshop-ticket-missing-spots" && i.severity === "warning"),
    "Browser window.CmsValidationRules.validateWorkshopTicketing must flag missing spots as a warning"
  );
  assert(
    sandbox.window.CmsValidationRules.validateSearchExtraSynonyms([
      { key: "salve", terms: ["eczema", "baby safe", "anti-inflammatory"] }
    ]).filter((i) => i.ruleId === "search-synonyms-banned-term").length === 3,
    "Browser window.CmsValidationRules.validateSearchExtraSynonyms must enforce shared SearchQueryPolicy"
  );
  assert.strictEqual(
    sandbox.window.CmsValidationRules.validateSearchExtraSynonyms([
      { key: "salve", terms: ["dry skin", "manicure"] }
    ]).length,
    0,
    "Browser window.CmsValidationRules.validateSearchExtraSynonyms must allow valid lay phrases and preserve whole-word boundaries"
  );
  assert.strictEqual(
    typeof rules.validateEntry,
    "function",
    "Node export must expose validateEntry"
  );
}

// ---------------------------------------------------------------------------
// 2. All 12 audited publish rules: valid & invalid payloads
// ---------------------------------------------------------------------------
console.log("--- 2. All 12 publish rules (valid & invalid payloads) ---");

const SAMPLE_PRODUCTS_BY_ID = {
  "frankincense-salve": {
    id: "frankincense-salve",
    name: "Frankincense Salve",
    price: 20,
    category: "salves"
  },
  "sleep-salve": { id: "sleep-salve", name: "Sleep Salve", price: 20, category: "salves" },
  "beard-salve": { id: "beard-salve", name: "Beard Salve", price: 14, category: "salves" }
};

const SAMPLE_CONTEXT = {
  products: Object.values(SAMPLE_PRODUCTS_BY_ID),
  productsById: SAMPLE_PRODUCTS_BY_ID,
  bundles: [
    {
      id: "salve-duo",
      name: "Salve Duo",
      blurb: "Two salves together.",
      productIds: ["frankincense-salve", "sleep-salve"],
      price: 35,
      discountPercent: 12
    }
  ],
  bundlesById: {
    "salve-duo": { id: "salve-duo", name: "Salve Duo" }
  },
  categoriesById: {
    salves: { id: "salves", label: "Salves" },
    body: { id: "body", label: "Body" }
  },
  categoryIds: ["salves", "body"],
  concernsById: {
    sleep: { id: "sleep", label: "Sleep" }
  },
  reviewedProductIds: {
    "beard-salve": true
  },
  etsyListingIds: {
    4398130795: true
  }
};

// Rule 1: Positive products.price
{
  assert.strictEqual(rules.validateProductPrice({ price: 16 }).length, 0, "Positive price passes");
  assert.strictEqual(rules.validateProductPrice({ price: 0.01 }).length, 0, "$0.01 price passes");
  assert(
    rules.validateProductPrice({ price: 0 }).some((i) => i.ruleId === "product-price-positive"),
    "Zero price fails"
  );
  assert(
    rules.validateProductPrice({ price: -5 }).some((i) => i.ruleId === "product-price-positive"),
    "Negative price fails"
  );
  assert(
    rules.validateProductPrice({ price: null }).some((i) => i.ruleId === "product-price-positive"),
    "Null price fails"
  );
}

// Rule 2: Variant label [ ] | characters & "N oz" ounce spacing
{
  const validVariants = {
    variants: {
      name: "Size",
      options: [
        { label: "2 oz", priceDelta: 0 },
        { label: "4 oz", priceDelta: 8 }
      ]
    }
  };
  assert.strictEqual(
    rules.validateProductVariants(validVariants).length,
    0,
    "Clean ounce labels pass"
  );

  const badChars = {
    variants: {
      name: "Size",
      options: [{ label: "2 oz | promo [new]", priceDelta: 0 }]
    }
  };
  assert(
    rules
      .validateProductVariants(badChars)
      .some((i) => i.ruleId === "variant-label-forbidden-chars"),
    "Variant label containing [ ] or | fails"
  );

  for (const badLabel of ["2oz", "2  oz", "2 OZ", "4 Oz"]) {
    const res = rules.validateProductVariants({
      variants: { name: "Size", options: [{ label: badLabel, priceDelta: 0 }] }
    });
    assert(
      res.some((i) => i.ruleId === "variant-label-oz-spacing"),
      `Malformed ounce label "${badLabel}" must fail`
    );
  }
}

// Rule 3: Base priceDelta === 0
{
  const missingZero = {
    variants: {
      name: "Size",
      options: [
        { label: "2 oz", priceDelta: 2 },
        { label: "4 oz", priceDelta: 6 }
      ]
    }
  };
  assert(
    rules
      .validateProductVariants(missingZero)
      .some((i) => i.ruleId === "variant-base-price-delta-zero"),
    "Missing priceDelta === 0 fails"
  );
}

// Rule 4: All-or-none variant stock
{
  const allStock = {
    variants: {
      name: "Size",
      options: [
        { label: "S", priceDelta: 0, stock: 3 },
        { label: "L", priceDelta: 0, stock: 0 }
      ]
    }
  };
  assert.strictEqual(
    rules.validateProductVariants(allStock).length,
    0,
    "All options stocked passes"
  );

  const partialStock = {
    variants: {
      name: "Size",
      options: [
        { label: "S", priceDelta: 0, stock: 3 },
        { label: "L", priceDelta: 0 }
      ]
    }
  };
  assert(
    rules
      .validateProductVariants(partialStock)
      .some((i) => i.ruleId === "variant-stock-all-or-none"),
    "Partial variant stock fails"
  );
}

// Rule 5: sale.price < price with non-empty sale.label
{
  assert.strictEqual(
    rules.validateProductSale({ price: 20, sale: { price: 15, label: "Spring Sale" } }).length,
    0,
    "Valid sale passes"
  );
  assert(
    rules
      .validateProductSale({ price: 20, sale: { price: 20, label: "Spring Sale" } })
      .some((i) => i.ruleId === "product-sale-price"),
    "sale.price === price fails"
  );
  assert(
    rules
      .validateProductSale({ price: 20, sale: { price: 25, label: "Spring Sale" } })
      .some((i) => i.ruleId === "product-sale-price"),
    "sale.price > price fails"
  );
  assert(
    rules
      .validateProductSale({ price: 20, sale: { price: 15, label: "   " } })
      .some((i) => i.ruleId === "product-sale-label"),
    "Empty sale.label fails"
  );
}

// Rule 6: Category sales percentOff in 1..99 with non-empty label
{
  assert.strictEqual(
    rules.validateCategorySales(
      [{ category: "salves", percentOff: 15, label: "Fall Sale" }],
      ["salves"]
    ).length,
    0,
    "Valid category sale passes"
  );
  assert(
    rules
      .validateCategorySales([{ category: "salves", percentOff: 0, label: "Bad" }], ["salves"])
      .some((i) => i.ruleId === "category-sale-percent"),
    "percentOff 0 fails"
  );
  assert(
    rules
      .validateCategorySales([{ category: "salves", percentOff: 100, label: "Bad" }], ["salves"])
      .some((i) => i.ruleId === "category-sale-percent"),
    "percentOff 100 fails"
  );
  assert(
    rules
      .validateCategorySales([{ category: "salves", percentOff: 15, label: "" }], ["salves"])
      .some((i) => i.ruleId === "category-sale-label"),
    "Empty category sale label fails"
  );
}

// Rule 7: Volume pricing minQuantity >= 2, unitPrice > 0, unique id, qualifyingVariant, non-blocking warning
{
  const validVol = [
    {
      id: "salves-2oz",
      name: "2 oz Salve Multi-Buy",
      category: "salves",
      qualifyingVariant: "2 oz",
      minQuantity: 2,
      unitPrice: 15,
      label: "2+ for $15 each",
      enabled: true
    }
  ];
  assert.strictEqual(
    rules.validateVolumePricing(validVol, ["salves"], []).length,
    0,
    "Valid volume pricing rule passes"
  );

  const badVol = [
    {
      id: "dup-id",
      name: "Deal 1",
      category: "salves",
      qualifyingVariant: "2oz",
      minQuantity: 1,
      unitPrice: 0,
      label: "Bad"
    },
    {
      id: "dup-id",
      name: "Deal 2",
      category: "salves",
      minQuantity: 2,
      unitPrice: 10,
      label: "Dup"
    }
  ];
  const badVolIssues = rules.validateVolumePricing(badVol, ["salves"], []);
  assert(
    badVolIssues.some((i) => i.ruleId === "volume-pricing-min-qty"),
    "minQuantity < 2 fails"
  );
  assert(
    badVolIssues.some((i) => i.ruleId === "volume-pricing-unit-price"),
    "unitPrice <= 0 fails"
  );
  const dupVolIssue = badVolIssues.find((i) => i.ruleId === "volume-pricing-id-duplicate");
  assert(dupVolIssue, "Duplicate deal id fails");
  assert(
    dupVolIssue.message.includes("Volume pricing rule #2:"),
    "volume-pricing-id-duplicate must use 1-based rule number matching Multi-buy deal #2"
  );
  assert(
    badVolIssues.some((i) => i.ruleId === "volume-pricing-variant-oz"),
    "Malformed qualifyingVariant fails"
  );

  // Blank volumePricing.id fix hint must guide editors to editable Deal name, not read-only Deal ID
  const blankVolIssues = rules.validateVolumePricing(
    [
      {
        id: "",
        name: "",
        category: "salves",
        minQuantity: 2,
        unitPrice: 15,
        label: "2+ for $15"
      }
    ],
    ["salves"],
    []
  );
  const blankIdIssue = blankVolIssues.find((i) => i.ruleId === "volume-pricing-id-required");
  assert(blankIdIssue, "Blank volumePricing.id emits volume-pricing-id-required");
  assert(
    blankIdIssue.message.includes("Volume pricing rule #1:"),
    "volume-pricing-id-required must use 1-based rule number matching Multi-buy deal #1"
  );
  const blankNameIssue = blankVolIssues.find((i) => i.ruleId === "volume-pricing-name");
  assert(
    blankNameIssue && blankNameIssue.message.includes("Volume pricing rule '#1':"),
    "volume-pricing-name must use 1-based fallback tag '#1' when id is blank"
  );
  assert(
    /Deal name/i.test(blankIdIssue.fix) && !/Enter a unique short ID/i.test(blankIdIssue.fix),
    "volume-pricing-id-required fix hint must direct editors to Deal name rather than read-only Deal ID"
  );

  // Non-blocking warning when qualifying product price <= unitPrice
  const warnIssues = rules.validateVolumePricing(
    [
      {
        id: "salves-deal",
        name: "Salve Deal",
        category: "salves",
        minQuantity: 2,
        unitPrice: 15,
        label: "2+ for $15 each",
        enabled: true
      }
    ],
    ["salves"],
    [{ id: "beard-salve", category: "salves", price: 14 }]
  );
  assert.strictEqual(
    warnIssues.filter((i) => i.severity === "error").length,
    0,
    "p.price <= rule.unitPrice must NOT be a blocking error"
  );
  assert(
    warnIssues.some((i) => i.ruleId === "volume-pricing-no-saving" && i.severity === "warning"),
    "p.price <= rule.unitPrice must emit a non-blocking warning"
  );
}

// Rule 8: Product rating range & backing source (plus offline warning fallback)
{
  const backedByEtsy = {
    id: "frankincense-salve",
    etsyUrl: "https://www.etsy.com/listing/4398130795/salve",
    rating: { value: 5, count: 6 }
  };
  assert.strictEqual(
    rules.validateProductRating(backedByEtsy, SAMPLE_CONTEXT).length,
    0,
    "Etsy-backed rating passes"
  );

  const backedBySiteReview = {
    id: "beard-salve",
    etsyUrl: "https://www.etsy.com/shop/YallternativeLivinCO",
    rating: { value: 4.9, count: 2 }
  };
  assert.strictEqual(
    rules.validateProductRating(backedBySiteReview, SAMPLE_CONTEXT).length,
    0,
    "Site-review-backed rating passes"
  );

  const outOfRange = { id: "beard-salve", rating: { value: 5.5, count: 0 } };
  assert(
    rules
      .validateProductRating(outOfRange, SAMPLE_CONTEXT)
      .some((i) => i.ruleId === "product-rating-range"),
    "Out-of-range rating fails"
  );

  const unbacked = {
    id: "new-salve",
    etsyUrl: "https://www.etsy.com/shop/YallternativeLivinCO",
    rating: { value: 5, count: 1 }
  };
  assert(
    rules
      .validateProductRating(unbacked, SAMPLE_CONTEXT)
      .some((i) => i.ruleId === "product-rating-unbacked" && i.severity === "error"),
    "Unbacked rating blocks when live context is available"
  );
  assert(
    rules
      .validateProductRating(unbacked, { liveDataUnavailable: true })
      .some((i) => i.ruleId === "product-rating-unbacked" && i.severity === "warning"),
    "Unbacked rating degrades to non-blocking warning when offline"
  );
}

// Rule 9: Restricted query-side terms in search.extraSynonyms (CMS <-> CI parity)
{
  assert.strictEqual(
    searchRules.MEDICAL_QUERY_TERMS,
    queryPolicy.MEDICAL_QUERY_TERMS,
    "search-enrichment-rules.js and admin/search-query-policy.js must share MEDICAL_QUERY_TERMS"
  );
  assert.strictEqual(
    searchRules.QUERY_SIDE_SUBSTANTIATION_WORDS,
    queryPolicy.QUERY_SIDE_SUBSTANTIATION_WORDS,
    "search-enrichment-rules.js and admin/search-query-policy.js must share QUERY_SIDE_SUBSTANTIATION_WORDS"
  );
  assert.strictEqual(
    queryPolicy.MEDICAL_QUERY_TERMS.length,
    40,
    "MEDICAL_QUERY_TERMS must contain all 40 router terms"
  );
  assert.strictEqual(
    queryPolicy.QUERY_SIDE_SUBSTANTIATION_WORDS.length,
    25,
    "QUERY_SIDE_SUBSTANTIATION_WORDS must contain all 25 substantiation terms"
  );

  // Allowed lay sensory and whole-word-boundary phrases must pass both CMS and CI.
  const allowedLayTerms = [
    "dry skin",
    "tub tea",
    "herbal soak",
    "manicure",
    "itchy skin",
    "sore feet",
    "can't sleep",
    "porch nights"
  ];
  assert.strictEqual(
    rules.validateSearchExtraSynonyms([{ key: "bath_tea", terms: allowedLayTerms }]).length,
    0,
    "Clean lay sensory synonyms and whole-word-safe terms (manicure) pass CMS validation"
  );
  assert.doesNotThrow(
    () => searchRules.assertQuerySideClean("bath_tea", allowedLayTerms),
    "Clean lay sensory synonyms and whole-word-safe terms (manicure) pass CI assertQuerySideClean"
  );

  // Every single one of the 40 MEDICAL_QUERY_TERMS must fail both CMS (key + terms) and CI.
  queryPolicy.MEDICAL_QUERY_TERMS.forEach((entry) => {
    const term = entry.term;
    const termIssues = rules.validateSearchExtraSynonyms([{ key: "salve", terms: [term] }]);
    const termBanned = termIssues.filter(
      (i) => i.ruleId === "search-synonyms-banned-term" && i.severity === "error"
    );
    assert(
      termBanned.length > 0,
      'CMS validateSearchExtraSynonyms must reject MEDICAL_QUERY_TERMS word "' + term + '" in terms'
    );
    assert(
      termBanned.some((i) => /medical, condition, or pest router term/i.test(i.message)),
      'CMS error for "' + term + '" must identify it as a medical/condition/pest router term'
    );

    const keyIssues = rules.validateSearchExtraSynonyms([{ key: term, terms: ["balm"] }]);
    assert(
      keyIssues.some((i) => i.ruleId === "search-synonyms-banned-term" && i.severity === "error"),
      'CMS validateSearchExtraSynonyms must reject MEDICAL_QUERY_TERMS word "' + term + '" in key'
    );

    assert.throws(
      () => searchRules.assertQuerySideClean("salve", [term]),
      'CI assertQuerySideClean must reject MEDICAL_QUERY_TERMS word "' + term + '"'
    );
  });

  // Every single one of the 25 QUERY_SIDE_SUBSTANTIATION_WORDS must fail both CMS (key + terms) and CI.
  queryPolicy.QUERY_SIDE_SUBSTANTIATION_WORDS.forEach((term) => {
    const termIssues = rules.validateSearchExtraSynonyms([{ key: "salve", terms: [term] }]);
    const termBanned = termIssues.filter(
      (i) => i.ruleId === "search-synonyms-banned-term" && i.severity === "error"
    );
    assert(
      termBanned.length > 0,
      'CMS validateSearchExtraSynonyms must reject QUERY_SIDE_SUBSTANTIATION_WORDS term "' +
        term +
        '" in terms'
    );
    assert(
      termBanned.some((i) => /substantiation claim/i.test(i.message)),
      'CMS error for "' + term + '" must identify it as a substantiation claim'
    );

    const keyIssues = rules.validateSearchExtraSynonyms([{ key: term, terms: ["balm"] }]);
    assert(
      keyIssues.some((i) => i.ruleId === "search-synonyms-banned-term" && i.severity === "error"),
      'CMS validateSearchExtraSynonyms must reject QUERY_SIDE_SUBSTANTIATION_WORDS term "' +
        term +
        '" in key'
    );

    assert.throws(
      () => searchRules.assertQuerySideClean("salve", [term]),
      'CI assertQuerySideClean must reject QUERY_SIDE_SUBSTANTIATION_WORDS term "' + term + '"'
    );
  });

  // Phrase-aware matching for multi-word, hyphenated, and embedded phrases.
  [
    { key: "salve", terms: ["eczema treatment"], expectTerm: "eczema" },
    { key: "wound care", terms: ["balm"], expectTerm: "wound" },
    { key: "salve", terms: ["joint pain"], expectTerm: "pain" },
    { key: "salve", terms: ["anti-inflammatory balm"], expectTerm: "anti-inflammatory" },
    { key: "anti-inflammatory", terms: ["balm"], expectTerm: "anti-inflammatory" },
    { key: "salve", terms: ["baby safe balm"], expectTerm: "baby safe" },
    { key: "baby-safe", terms: ["balm"], expectTerm: "baby-safe" },
    { key: "salve", terms: ["non-toxic soak"], expectTerm: "non-toxic" },
    { key: "salve", terms: ["all natural butter"], expectTerm: "all natural" },
    { key: "salve", terms: ["fda approved salve"], expectTerm: "fda approved" }
  ].forEach((tc) => {
    const found = rules
      .validateSearchExtraSynonyms([{ key: tc.key, terms: tc.terms }])
      .filter((i) => i.ruleId === "search-synonyms-banned-term" && i.severity === "error");
    assert(
      found.length > 0,
      'CMS must reject phrase case key="' + tc.key + '" terms=' + JSON.stringify(tc.terms)
    );
    assert(
      found.some((i) => i.message.includes('"' + tc.expectTerm + '"')),
      'CMS message should name "' +
        tc.expectTerm +
        '", got: ' +
        found.map((i) => i.message).join(" | ")
    );
  });
}

// Rule 10: Event and workshop endDate >= date
{
  assert.strictEqual(
    rules.validateEventDateRanges({
      upcoming: [{ name: "Market", date: "2026-10-10", endDate: "2026-10-11" }],
      workshops: [{ name: "Salve Class", date: "2026-10-12", endDate: "2026-10-12" }]
    }).length,
    0,
    "Valid date order passes"
  );
  assert(
    rules
      .validateEventDateRanges({
        upcoming: [{ name: "Bad Market", date: "2026-10-12", endDate: "2026-10-11" }]
      })
      .some((i) => i.ruleId === "event-date-order"),
    "Event with endDate < date fails"
  );
  assert(
    rules
      .validateEventDateRanges({
        workshops: [{ name: "Bad Workshop", date: "2026-10-12", endDate: "2026-10-10" }]
      })
      .some((i) => i.ruleId === "event-date-order"),
    "Workshop with endDate < date fails"
  );
}

// Rule 10b: Workshop ticketing validation (valid, advisory warnings, blocking errors)
{
  // Valid combinations: zero errors and zero warnings
  const validEventsCases = [
    {
      label: "Active on-site workshop (price + spots)",
      workshop: { name: "On-Site Class", date: "2026-11-10", price: 60, spots: 12 }
    },
    {
      label: "Sold-out on-site workshop (price + spots: 0)",
      workshop: { name: "Sold Out Class", date: "2026-11-10", price: 45, spots: 0 }
    },
    {
      label: "Intentional Tickets coming soon (all three blank)",
      workshop: {
        name: "Coming Soon Class",
        date: "2026-11-10",
        price: "",
        spots: "",
        ticketUrl: ""
      }
    },
    {
      label: "Intentional Tickets coming soon (all three omitted)",
      workshop: { name: "Draft Announcement", date: "2026-11-10" }
    },
    {
      label: "External workshop with price badge and no spots",
      workshop: {
        name: "Yuletide Gathering",
        date: "2026-12-11",
        price: 60,
        ticketUrl: "https://checkout.square.site/merchant/TEST/checkout/ABC"
      }
    },
    {
      label: "External workshop without price badge and no spots",
      workshop: {
        name: "External RSVP",
        date: "2026-12-12",
        ticketUrl: "https://eventbrite.com/e/123"
      }
    }
  ];
  for (const tc of validEventsCases) {
    const res = rules.validateEntry("events", { workshops: [tc.workshop] });
    assert.strictEqual(
      res.valid,
      true,
      `${tc.label}: must pass validateEntry (errors: ${JSON.stringify(res.errors)})`
    );
    assert.strictEqual(
      res.warnings.length,
      0,
      `${tc.label}: must produce zero warnings (got: ${JSON.stringify(res.warnings)})`
    );
  }

  // Advisory warnings (non-blocking: valid === true, warnings.length > 0)
  const priceNoSpots = rules.validateEntry("events", {
    workshops: [{ name: "Potions Night", date: "2026-11-15", price: 60, spots: "" }]
  });
  assert.strictEqual(priceNoSpots.valid, true, "Price without spots must not block save");
  assert.strictEqual(priceNoSpots.errors.length, 0);
  assert(
    priceNoSpots.warnings.some(
      (w) =>
        w.ruleId === "workshop-ticket-missing-spots" &&
        w.fieldPath === "workshops.0.spots" &&
        w.message.includes("Potions Night")
    ),
    "Price without spots must emit workshop-ticket-missing-spots warning naming the workshop"
  );

  const spotsNoPrice = rules.validateEntry("events", {
    workshops: [{ name: "Salve Making", date: "2026-11-16", spots: 10 }]
  });
  assert.strictEqual(spotsNoPrice.valid, true, "Spots without price must not block save");
  assert.strictEqual(spotsNoPrice.errors.length, 0);
  assert(
    spotsNoPrice.warnings.some(
      (w) =>
        w.ruleId === "workshop-ticket-missing-price" &&
        w.fieldPath === "workshops.0.price" &&
        w.message.includes("Salve Making")
    ),
    "Spots without price must emit workshop-ticket-missing-price warning naming the workshop"
  );

  const externalOverridesSpots = rules.validateEntry("events", {
    workshops: [
      {
        name: "Candle Pouring",
        date: "2026-11-17",
        price: 55,
        spots: 15,
        ticketUrl: "https://square.link/u/candle"
      }
    ]
  });
  assert.strictEqual(
    externalOverridesSpots.valid,
    true,
    "External link + spots must emit warning without blocking save"
  );
  assert.strictEqual(externalOverridesSpots.errors.length, 0);
  assert(
    externalOverridesSpots.warnings.some(
      (w) =>
        w.ruleId === "workshop-ticket-external-overrides-spots" &&
        w.fieldPath === "workshops.0.ticketUrl" &&
        w.message.includes("Candle Pouring")
    ),
    "External link + spots must emit workshop-ticket-external-overrides-spots warning"
  );

  // Blocking errors (valid === false, errors.length > 0)
  const blockingCases = [
    {
      label: "Zero price",
      workshop: { name: "Zero Price Class", date: "2026-11-20", price: 0, spots: 10 },
      ruleId: "workshop-ticket-price-invalid",
      fieldPath: "workshops.0.price"
    },
    {
      label: "Negative price",
      workshop: { name: "Negative Price Class", date: "2026-11-20", price: -25, spots: 10 },
      ruleId: "workshop-ticket-price-invalid",
      fieldPath: "workshops.0.price"
    },
    {
      label: "Negative spots",
      workshop: { name: "Negative Spots Class", date: "2026-11-20", price: 50, spots: -3 },
      ruleId: "workshop-ticket-spots-invalid",
      fieldPath: "workshops.0.spots"
    },
    {
      label: "Fractional spots (number)",
      workshop: { name: "Half Spot Class", date: "2026-11-20", price: 50, spots: 4.5 },
      ruleId: "workshop-ticket-spots-invalid",
      fieldPath: "workshops.0.spots"
    },
    {
      label: "Fractional spots (string)",
      workshop: { name: "String Fraction Class", date: "2026-11-20", price: 50, spots: "2.5" },
      ruleId: "workshop-ticket-spots-invalid",
      fieldPath: "workshops.0.spots"
    },
    {
      label: "Unsafe ticketUrl (javascript:)",
      workshop: {
        name: "Unsafe Link Class",
        date: "2026-11-20",
        price: 50,
        ticketUrl: "javascript:alert(1)"
      },
      ruleId: "workshop-ticket-url-unsafe",
      fieldPath: "workshops.0.ticketUrl"
    },
    {
      label: "Unsafe ticketUrl (ftp:)",
      workshop: {
        name: "FTP Link Class",
        date: "2026-11-20",
        ticketUrl: "ftp://example.com/tickets"
      },
      ruleId: "workshop-ticket-url-unsafe",
      fieldPath: "workshops.0.ticketUrl"
    }
  ];
  for (const tc of blockingCases) {
    const res = rules.validateEntry("events", { workshops: [tc.workshop] });
    assert.strictEqual(res.valid, false, `${tc.label}: must block save (valid === false)`);
    assert(
      res.errors.some(
        (e) =>
          e.ruleId === tc.ruleId &&
          e.fieldPath === tc.fieldPath &&
          e.message.includes(tc.workshop.name) &&
          e.fix.length > 0
      ),
      `${tc.label}: must emit ${tc.ruleId} error naming the workshop with fix instruction`
    );
  }

  // End-to-end preSave hook for events: warning does not block save; error blocks save
  const eventsWarnBanner = {
    hidden: true,
    innerHTML: "",
    textContent: "",
    children: [],
    setAttribute() {},
    removeAttribute() {},
    appendChild(child) {
      this.children.push(child);
    },
    querySelector() {
      return null;
    }
  };
  let warnThrew = false;
  try {
    cmsLabels.handlePreSaveValidate(
      {
        entry: {
          collection: "_singletons",
          slug: "events",
          data: {
            workshops: [{ name: "Potions Night", date: "2026-11-15", price: 60, spots: "" }]
          }
        }
      },
      {
        context: SAMPLE_CONTEXT,
        banner: eventsWarnBanner,
        hash: "#/collections/_singletons/entries/events"
      }
    );
  } catch {
    warnThrew = true;
  }
  assert.strictEqual(
    warnThrew,
    false,
    "handlePreSaveValidate must allow saving workshops with advisory ticketing warnings"
  );

  let errorBlocked = false;
  let errorMsg = "";
  try {
    cmsLabels.handlePreSaveValidate(
      {
        entry: {
          collection: "_singletons",
          slug: "events",
          data: {
            workshops: [{ name: "Broken Price Class", date: "2026-11-15", price: 0, spots: 10 }]
          }
        }
      },
      {
        context: SAMPLE_CONTEXT,
        banner: eventsWarnBanner,
        hash: "#/collections/_singletons/entries/events"
      }
    );
  } catch (err) {
    errorBlocked = true;
    errorMsg = err.message;
  }
  assert.strictEqual(
    errorBlocked,
    true,
    "handlePreSaveValidate must block saving workshops with invalid ticket values"
  );
  assert(
    errorMsg.includes("Save blocked") && errorMsg.includes("Broken Price Class"),
    "Blocked workshop pre-save error must name the workshop: " + errorMsg
  );
}

// Rule 11: pairsWith self-pairing & valid IDs
{
  assert.strictEqual(
    rules.validatePairsWithProduct(
      { id: "frankincense-salve", pairsWith: ["sleep-salve"] },
      SAMPLE_CONTEXT
    ).length,
    0,
    "Valid pairsWith passes"
  );
  assert(
    rules
      .validatePairsWithProduct(
        { id: "frankincense-salve", pairsWith: ["frankincense-salve"] },
        SAMPLE_CONTEXT
      )
      .some((i) => i.ruleId === "pairs-with-self"),
    "Self-pairing fails"
  );
  assert(
    rules
      .validatePairsWithProduct(
        { id: "frankincense-salve", pairsWith: ["ghost-product"] },
        SAMPLE_CONTEXT
      )
      .some((i) => i.ruleId === "pairs-with-unknown-id" && i.severity === "error"),
    "Unknown pairsWith ID fails"
  );
}

// Rule 12: Bundle bundlePrice < fullPrice & dangling product references
{
  assert.strictEqual(
    rules.validateBundles(SAMPLE_CONTEXT.bundles, { productsById: SAMPLE_PRODUCTS_BY_ID }).length,
    0,
    "Valid bundle passes"
  );
  assert(
    rules
      .validateBundles(
        [
          {
            id: "bad-bundle",
            name: "Bad",
            productIds: ["frankincense-salve", "sleep-salve"],
            price: 45
          }
        ],
        { productsById: SAMPLE_PRODUCTS_BY_ID }
      )
      .some((i) => i.ruleId === "bundle-price-inversion"),
    "Bundle costing more than parts fails"
  );
  // Lowering a product price below a bundle price is caught on product save too
  const loweredProductRes = rules.validateEntry(
    "products",
    { id: "frankincense-salve", price: 10 },
    SAMPLE_CONTEXT
  );
  assert(
    !loweredProductRes.valid &&
      loweredProductRes.errors.some((i) => i.ruleId === "bundle-price-inversion"),
    "Lowering a product price below a linked bundle price blocks product save"
  );
  // Dangling journal & quiz references
  assert(
    rules
      .validateJournalPost({ id: "post-1", featuredProductId: "missing-prod" }, SAMPLE_CONTEXT)
      .some((i) => i.ruleId === "journal-dangling-product"),
    "Journal dangling featuredProductId fails"
  );
  assert(
    rules
      .validateQuizReferences(
        {
          questions: [
            { id: "q1", options: [{ value: "a", recommendedProductIds: ["missing-prod"] }] }
          ]
        },
        SAMPLE_CONTEXT
      )
      .some((i) => i.ruleId === "quiz-dangling-product"),
    "Quiz dangling recommendedProductIds fails"
  );

  // Quiz scoreWeight validation (non-multi: missing, zero, negative, NaN, Infinity, null, empty/non-numeric strings fail; positive numbers pass; multi: scoreWeight ignored)
  for (const questionType of [undefined, "single"]) {
    for (const badWeight of [
      undefined,
      0,
      -1,
      -5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      null,
      "",
      "5"
    ]) {
      const opt = {
        value: "gothic-calm",
        label: "Southern Gothic Calm",
        recommendedProductIds: ["sleep-salve"]
      };
      if (badWeight !== undefined) opt.scoreWeight = badWeight;
      const question = { id: "vibe", options: [opt] };
      if (questionType !== undefined) question.type = questionType;
      const badQuiz = { questions: [question] };
      const refIssues = rules.validateQuizReferences(badQuiz, SAMPLE_CONTEXT);
      const weightIssue = refIssues.find(
        (i) =>
          i.ruleId === "quiz-invalid-score-weight" &&
          i.severity === "error" &&
          i.fieldPath === "questions.0.options.0.scoreWeight"
      );
      assert(
        weightIssue,
        `validateQuizReferences must block invalid scoreWeight (${String(badWeight)}) for type=${String(questionType)}`
      );
      if (badWeight === undefined) {
        assert(
          weightIssue.message.includes("(missing)"),
          `quiz-invalid-score-weight message must format undefined as (missing), got: ${weightIssue.message}`
        );
      }
      const entryRes = rules.validateEntry("quiz", badQuiz, SAMPLE_CONTEXT);
      assert(
        !entryRes.valid && entryRes.errors.some((i) => i.ruleId === "quiz-invalid-score-weight"),
        `validateEntry("quiz") must reject invalid scoreWeight (${String(badWeight)}) for type=${String(questionType)}`
      );
    }
    for (const goodWeight of [1, 5, 12]) {
      const question = {
        id: "vibe",
        options: [
          {
            value: "gothic-calm",
            label: "Southern Gothic Calm",
            recommendedProductIds: ["sleep-salve"],
            scoreWeight: goodWeight
          }
        ]
      };
      if (questionType !== undefined) question.type = questionType;
      const goodQuiz = { questions: [question] };
      const refIssues = rules.validateQuizReferences(goodQuiz, SAMPLE_CONTEXT);
      assert(
        !refIssues.some((i) => i.ruleId === "quiz-invalid-score-weight"),
        `validateQuizReferences must allow scoreWeight (${String(goodWeight)}) for type=${String(questionType)}`
      );
      const entryRes = rules.validateEntry("quiz", goodQuiz, SAMPLE_CONTEXT);
      assert(
        entryRes.valid,
        `validateEntry("quiz") must accept scoreWeight (${String(goodWeight)}) for type=${String(questionType)}`
      );
    }
  }
  for (const multiWeight of [
    undefined,
    0,
    "",
    null,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    "5",
    5
  ]) {
    const opt = {
      value: "no-beeswax",
      label: "No beeswax"
    };
    if (multiWeight !== undefined) opt.scoreWeight = multiWeight;
    const multiQuiz = {
      questions: [{ id: "allergens", type: "multi", options: [opt] }]
    };
    const refIssues = rules.validateQuizReferences(multiQuiz, SAMPLE_CONTEXT);
    assert(
      !refIssues.some((i) => i.ruleId === "quiz-invalid-score-weight"),
      `validateQuizReferences must ignore scoreWeight (${String(multiWeight)}) on multi questions`
    );
    const entryRes = rules.validateEntry("quiz", multiQuiz, SAMPLE_CONTEXT);
    assert(
      entryRes.valid,
      `validateEntry("quiz") must accept scoreWeight (${String(multiWeight)}) on multi questions`
    );
  }
}

console.log("✓ All 12 rules verified for valid and invalid payloads");

// ---------------------------------------------------------------------------
// 3. Blocking preSave listener & decimal-normalization ordering
// ---------------------------------------------------------------------------
console.log("--- 3. Testing preSave blocking, decimal normalization first, & error cards ---");
{
  const listeners = [];
  const fakeCms = {
    registerEventListener(cfg) {
      listeners.push(cfg);
    }
  };
  assert.strictEqual(cmsLabels.registerDecimalNormalizer(fakeCms), true);
  assert.strictEqual(cmsLabels.registerPreSaveValidator(fakeCms), true);
  assert.strictEqual(listeners.length, 2, "Both preSave listeners must register");
  assert.strictEqual(
    listeners[0].handler,
    cmsLabels.handlePreSaveNormalizeDecimals,
    "Decimal normalizer must register first"
  );
  assert.strictEqual(
    listeners[1].handler,
    cmsLabels.handlePreSaveValidate,
    "Blocking validator must register second"
  );

  // Leading-zero decimal ".5 oz" normalizes to "0.5 oz" before validation and passes!
  const mockBanner = {
    hidden: true,
    firstChild: null,
    textContent: "",
    removeChild() {},
    classList: { add() {}, remove() {} }
  };
  const validNormEvent = {
    entry: {
      get: (k) =>
        k === "collection"
          ? "products"
          : k === "slug"
            ? "miracle-balm"
            : k === "data"
              ? {
                  price: 12,
                  category: "salves",
                  ingredients: ["Shea Butter", "Calendula Oil"],
                  variants: {
                    name: "Size",
                    options: [{ label: ".5 oz", priceDelta: 0 }]
                  }
                }
              : undefined
    }
  };
  cmsLabels.handlePreSaveValidate(validNormEvent, {
    context: SAMPLE_CONTEXT,
    banner: mockBanner,
    hash: "#/collections/products/entries/miracle-balm"
  });
  assert.strictEqual(mockBanner.hidden, true, "Valid normalized entry keeps banner hidden");

  // Invalid product save throws and populates banner
  const invalidProductEvent = {
    entry: {
      get: (k) =>
        k === "collection"
          ? "products"
          : k === "slug"
            ? "frankincense-salve"
            : k === "data"
              ? {
                  price: 20,
                  sale: { price: 25, label: "Bad Sale" },
                  variants: {
                    name: "Size",
                    options: [{ label: "2oz", priceDelta: 5 }]
                  },
                  pairsWith: ["frankincense-salve"]
                }
              : undefined
    }
  };
  let caughtErr = null;
  try {
    cmsLabels.handlePreSaveValidate(invalidProductEvent, {
      context: SAMPLE_CONTEXT,
      banner: mockBanner,
      hash: "#/collections/products/entries/frankincense-salve"
    });
  } catch (err) {
    caughtErr = err;
  }
  assert(caughtErr, "Invalid product preSave must throw to block save");
  assert(
    Array.isArray(caughtErr.validationIssues) && caughtErr.validationIssues.length >= 4,
    "Blocked save must report all failing rules (sale, 2oz, priceDelta=0, self-pairing)"
  );
  assert.strictEqual(mockBanner.hidden, false, "Blocked save must reveal #cms-validation-banner");
  assert(
    mockBanner.textContent.includes("Sale price") &&
      mockBanner.textContent.includes("Pairs well with"),
    "Error banner must name the affected fields in plain language"
  );

  // Unchained storeConfig preSave validation auto-populates blank IDs for volumePricing
  // and categories before validating, so a new deal targeting a newly added category passes!
  mockBanner.hidden = true;
  mockBanner.textContent = "";
  const unchainedStoreConfigEvent = {
    entry: {
      get: (k) =>
        k === "collection"
          ? "storeConfig"
          : k === "data"
            ? {
                categories: [
                  { id: "salves", label: "Salves & Balms" },
                  { id: "", label: "Herbal Soaps" }
                ],
                concerns: [{ id: "", name: "Porch Vibes" }],
                bundles: [],
                sales: [],
                volumePricing: [
                  {
                    id: "",
                    name: "3+ Herbal Soaps Deal",
                    category: "herbal-soaps",
                    minQuantity: 3,
                    unitPrice: 8,
                    label: "3+ for $8 each",
                    enabled: true
                  }
                ]
              }
            : undefined
    }
  };
  cmsLabels.handlePreSaveValidate(unchainedStoreConfigEvent, {
    context: SAMPLE_CONTEXT,
    banner: mockBanner,
    hash: "#/collections/storeConfig"
  });
  assert.strictEqual(
    mockBanner.hidden,
    true,
    "Unchained storeConfig preSave with new blank-ID deal and new blank-ID category must pass"
  );

  // If the editor leaves Deal name blank on a new deal, handlePreSaveValidate blocks on Deal name, not Deal ID
  const blankNameDealEvent = {
    entry: {
      get: (k) =>
        k === "collection"
          ? "storeConfig"
          : k === "data"
            ? {
                categories: [{ id: "salves", label: "Salves & Balms" }],
                volumePricing: [
                  {
                    id: "",
                    name: "",
                    category: "salves",
                    minQuantity: 2,
                    unitPrice: 15,
                    label: "2+ for $15 each",
                    enabled: true
                  }
                ]
              }
            : undefined
    }
  };
  let blankNameErr = null;
  try {
    cmsLabels.handlePreSaveValidate(blankNameDealEvent, {
      context: SAMPLE_CONTEXT,
      banner: mockBanner,
      hash: "#/collections/storeConfig"
    });
  } catch (err) {
    blankNameErr = err;
  }
  assert(blankNameErr, "Deal with blank Deal name must still be blocked");
  assert(
    !blankNameErr.validationIssues.some((i) => i.ruleId === "volume-pricing-id-required"),
    "Blank-ID deal must not fail with volume-pricing-id-required during unchained handlePreSaveValidate"
  );
  assert(
    blankNameErr.validationIssues.some((i) => i.ruleId === "volume-pricing-name"),
    "Blank-name deal must fail with volume-pricing-name"
  );
}

console.log("✓ preSave blocking, decimal normalization ordering, and banner rendering verified");

// ---------------------------------------------------------------------------
// 4. admin/config.yml bounds & patterns + admin/index.html + CI script wiring
// ---------------------------------------------------------------------------
console.log(
  "--- 4. Verifying admin/config.yml bounds/patterns, admin/index.html, and CI imports ---"
);
{
  const config = yaml.load(fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8"));
  const numberFields = [];
  function walkFields(fields, prefix) {
    if (!Array.isArray(fields)) return;
    for (const f of fields) {
      if (!f) continue;
      const p = prefix ? prefix + "." + f.name : f.name;
      if (f.widget === "number") numberFields.push({ path: p, field: f });
      if (f.fields) walkFields(f.fields, p);
      if (f.field) walkFields([f.field], p);
    }
  }
  for (const c of config.collections || []) {
    if (c.fields) walkFields(c.fields, c.name);
  }
  for (const s of config.singletons || []) {
    if (s.fields) walkFields(s.fields, s.name);
  }

  // products.price must have min: 0.01
  const priceField = numberFields.find((n) => n.path === "products.price");
  assert(priceField && priceField.field.min === 0.01, "products.price must have min: 0.01");

  // Every non-delta number field that previously had no min/max must now have both min and max
  const expectedBounded15 = [
    "products.sale.price",
    "products.originalPrice",
    "products.rating.value",
    "products.rating.count",
    "storeConfig.shop.rating",
    "storeConfig.shop.reviewCount",
    "storeConfig.shop.sales",
    "storeConfig.shop.freeShippingThreshold",
    "storeConfig.shop.customBox.minItems",
    "storeConfig.shop.customBox.maxItems",
    "storeConfig.shop.customBox.discountPercent",
    "storeConfig.volumePricing.minQuantity",
    "storeConfig.volumePricing.unitPrice",
    "storeConfig.sales.percentOff",
    "quiz.questions.options.scoreWeight"
  ];
  for (const fieldPath of expectedBounded15) {
    const entry = numberFields.find((n) => n.path === fieldPath);
    assert(entry, `Expected numeric field ${fieldPath} in admin/config.yml`);
    assert(
      typeof entry.field.min === "number" && typeof entry.field.max === "number",
      `${fieldPath} must define both numeric min and max bounds`
    );
    assert(entry.field.min < entry.field.max, `${fieldPath} min must be < max`);
  }
  const quizScoreWeightField = numberFields.find(
    (n) => n.path === "quiz.questions.options.scoreWeight"
  );
  assert(
    quizScoreWeightField && quizScoreWeightField.field.min >= 1,
    "quiz.questions.options.scoreWeight must enforce min >= 1 in admin/config.yml"
  );

  // Variant label & qualifyingVariant patterns
  const productsCol = config.collections.find((c) => c.name === "products");
  const variantsObj = productsCol.fields.find((f) => f.name === "variants");
  const optionsList = variantsObj.fields.find((f) => f.name === "options");
  const labelField = optionsList.fields.find((f) => f.name === "label");
  assert(
    Array.isArray(labelField.pattern),
    "products.variants.options.label must define a pattern"
  );
  const labelRe = new RegExp(labelField.pattern[0]);
  for (const okLabel of ["2 oz", "2oz", "10 oz", "0.5 oz", "Lavender", "Preset $10", "S", "1X"]) {
    assert(labelRe.test(okLabel), `Variant label pattern must accept "${okLabel}"`);
  }
  for (const badLabel of ["4 oz | promo", "4 oz [+$2]", "bad]label"]) {
    assert(!labelRe.test(badLabel), `Variant label pattern must reject "${badLabel}"`);
  }
  assert(
    typeof labelField.hint === "string" &&
      labelField.hint.includes("Preset $") &&
      /auto-tidied/i.test(labelField.hint),
    "products.variants.options.label hint must document the Preset $ format and 2oz auto-tidying"
  );

  // squareSkus non-whitespace pattern and uniqueness hint
  const squareSkusField = productsCol.fields.find((f) => f.name === "squareSkus");
  assert(squareSkusField, "products.squareSkus field must exist in admin/config.yml");
  assert(
    typeof squareSkusField.hint === "string" && /unique/i.test(squareSkusField.hint),
    "products.squareSkus hint must document cross-catalog uniqueness"
  );
  assert(
    squareSkusField.field && Array.isArray(squareSkusField.field.pattern),
    "products.squareSkus.field must define a non-whitespace pattern"
  );
  const squareSkuRe = new RegExp(squareSkusField.field.pattern[0]);
  for (const okSku of ["SQ-123", "lavender-soak/24-oz", " SKU-1 "]) {
    assert(squareSkuRe.test(okSku), `squareSkus pattern must accept "${okSku}"`);
  }
  for (const badSku of ["", "   ", "\t\n"]) {
    assert(!squareSkuRe.test(badSku), `squareSkus pattern must reject ${JSON.stringify(badSku)}`);
  }

  const storeCfg = config.singletons.find((s) => s.name === "storeConfig");
  const volList = storeCfg.fields.find((f) => f.name === "volumePricing");
  const qvField = volList.fields.find((f) => f.name === "qualifyingVariant");
  assert(
    Array.isArray(qvField.pattern),
    "storeConfig.volumePricing.qualifyingVariant must define a pattern"
  );
  const qvRe = new RegExp(qvField.pattern[0]);
  assert(qvRe.test(""), "qualifyingVariant pattern must allow blank");
  assert(qvRe.test("2 oz"), "qualifyingVariant pattern must allow '2 oz'");
  assert(qvRe.test("2oz"), "qualifyingVariant pattern must allow '2oz' (auto-tidied on save)");
  assert(!qvRe.test("2 oz | bad"), "qualifyingVariant pattern must reject pipe");
  assert(!qvRe.test("2 oz [bad]"), "qualifyingVariant pattern must reject brackets");

  // admin/index.html script order & CSP
  const adminHtml = fs.readFileSync(path.join(ROOT, "admin/index.html"), "utf8");
  const policyTagIdx = adminHtml.indexOf('<script src="search-query-policy.js" defer></script>');
  const rulesTagIdx = adminHtml.indexOf('<script src="cms-validation-rules.js" defer></script>');
  const labelsTagIdx = adminHtml.indexOf('<script src="cms-labels.js" defer></script>');
  assert(policyTagIdx !== -1, "admin/index.html must load search-query-policy.js with defer");
  assert(rulesTagIdx !== -1, "admin/index.html must load cms-validation-rules.js with defer");
  assert(
    policyTagIdx < rulesTagIdx,
    "search-query-policy.js must load before cms-validation-rules.js in admin/index.html"
  );
  assert(
    rulesTagIdx < labelsTagIdx,
    "cms-validation-rules.js must load before cms-labels.js in admin/index.html"
  );

  // admin/config.yml hints for product keywords & search.extraSynonyms must not
  // direct editors to put eczema, insomnia, or symptom/condition names into Extra search words.
  const keywordsField = productsCol && productsCol.fields.find((f) => f.name === "keywords");
  const contentFile = config.singletons.find((s) => s.name === "content");
  const searchObj = contentFile && contentFile.fields.find((f) => f.name === "search");
  const extraSynField = searchObj && searchObj.fields.find((f) => f.name === "extraSynonyms");
  assert(
    keywordsField &&
      typeof keywordsField.hint === "string" &&
      !/\beczema\b/i.test(keywordsField.hint) &&
      !/\binsomnia\b/i.test(keywordsField.hint),
    "admin/config.yml product keywords hint must not direct editors to put eczema or insomnia in Extra search words"
  );
  assert(
    extraSynField &&
      typeof extraSynField.hint === "string" &&
      !/\beczema\b/i.test(extraSynField.hint) &&
      !/\binsomnia\b/i.test(extraSynField.hint) &&
      !/symptom words are fine/i.test(extraSynField.hint),
    "admin/config.yml search.extraSynonyms hint must not claim symptom words are fine or name eczema/insomnia as allowed"
  );

  // scripts/qa-check.js and scripts/build-site-data.js both import the shared module
  const qaSrc = fs.readFileSync(path.join(ROOT, "scripts/qa-check.js"), "utf8");
  const buildSrc = fs.readFileSync(path.join(ROOT, "scripts/build-site-data.js"), "utf8");
  assert(
    qaSrc.includes('require("../admin/cms-validation-rules.js")'),
    "scripts/qa-check.js must import admin/cms-validation-rules.js"
  );
  assert(
    buildSrc.includes('require("../admin/cms-validation-rules.js")'),
    "scripts/build-site-data.js must import admin/cms-validation-rules.js"
  );
  assert(
    /cmsRules\s*\.\s*validatePairsWithProduct\(/.test(qaSrc) &&
      /cmsRules\s*\.\s*validateProductEstimatedBatchDate\(/.test(qaSrc) &&
      /cmsRules\s*\.\s*validateContent\(/.test(qaSrc),
    "scripts/qa-check.js must delegate pairsWith, estimatedBatchDate, and content checks to cmsRules"
  );
  assert(
    !qaSrc.includes("Expected at least 16 botanical products") &&
      !qaSrc.includes("Expected >= 19 products") &&
      !qaSrc.includes("Expected >= 5, found"),
    "scripts/qa-check.js must not enforce hardcoded catalog count floors"
  );
  assert(
    buildSrc.includes("cmsRules.validateProductVeganConflict"),
    "scripts/build-site-data.js must invoke cmsRules.validateProductVeganConflict"
  );
  assert(
    buildSrc.includes("cmsRules.GIFT_CARD_OPTION_LABEL_RE"),
    "scripts/build-site-data.js must reuse cmsRules.GIFT_CARD_OPTION_LABEL_RE"
  );
  assert(
    qaSrc.includes("cmsRules.normalizeSquareSku"),
    "scripts/qa-check.js must reuse cmsRules.normalizeSquareSku"
  );
  for (const fnName of [
    "cmsRules.validateProductIngredients",
    "cmsRules.validateProductComplianceCopy",
    "cmsRules.validateQuizCopy",
    "cmsRules.validateShippingCopy",
    "cmsRules.validateAnnouncementCopy"
  ]) {
    assert(qaSrc.includes(fnName), `scripts/qa-check.js must invoke ${fnName}`);
  }
}

// ---------------------------------------------------------------------------
// 5. Optional fields & unified content/product rules (CMS + CI parity)
// ---------------------------------------------------------------------------
console.log(
  "--- 5. Optional fields (estimatedBatchDate, pairsWith, ritualTitle, seasonalNotice, social) ---"
);
{
  // Coming-soon product without estimatedBatchDate (omitted, null, or blank) passes
  for (const batchVal of [undefined, null, ""]) {
    const prod = {
      id: "new-salve",
      name: "New Salve",
      price: 18,
      category: "salves",
      ingredients: ["Beeswax"],
      comingSoon: true
    };
    if (batchVal !== undefined) prod.estimatedBatchDate = batchVal;
    const res = rules.validateEntry("products", prod, SAMPLE_CONTEXT);
    assert.strictEqual(
      res.valid,
      true,
      `Coming-soon product with estimatedBatchDate=${JSON.stringify(batchVal)} must pass`
    );
  }

  // Coming-soon product with valid estimatedBatchDate passes
  assert.strictEqual(
    rules.validateProductEstimatedBatchDate({
      id: "new-salve",
      comingSoon: true,
      estimatedBatchDate: "Early Autumn 2026"
    }).length,
    0,
    "Valid estimatedBatchDate string passes"
  );

  // Malformed populated estimatedBatchDate fails
  for (const badBatch of ["   ", 2026, true, ["Oct 15"]]) {
    const issues = rules.validateEntry(
      "products",
      {
        id: "new-salve",
        price: 18,
        category: "salves",
        ingredients: ["Beeswax"],
        comingSoon: true,
        estimatedBatchDate: badBatch
      },
      SAMPLE_CONTEXT
    );
    assert(
      !issues.valid && issues.errors.some((i) => i.ruleId === "product-estimated-batch-date"),
      `Malformed estimatedBatchDate=${JSON.stringify(badBatch)} must fail`
    );
  }

  // Botanical product without pairsWith or ritualTitle (omitted, null, empty) passes
  for (const variant of [
    { id: "frankincense-salve", price: 20, category: "salves", ingredients: ["Beeswax"] },
    {
      id: "frankincense-salve",
      price: 20,
      category: "salves",
      ingredients: ["Beeswax"],
      pairsWith: null,
      ritualTitle: null
    },
    {
      id: "frankincense-salve",
      price: 20,
      category: "salves",
      ingredients: ["Beeswax"],
      pairsWith: [],
      ritualTitle: ""
    },
    {
      id: "frankincense-salve",
      price: 20,
      category: "salves",
      ingredients: ["Beeswax"],
      pairsWith: ["sleep-salve"],
      ritualTitle: ""
    }
  ]) {
    const res = rules.validateEntry("products", variant, SAMPLE_CONTEXT);
    assert.strictEqual(
      res.valid,
      true,
      `Optional pairsWith/ritualTitle payload ${JSON.stringify(variant)} must pass`
    );
  }

  // Malformed ritualTitle fails even when pairsWith is omitted
  for (const badTitle of ["   ", 42, { title: "Bad" }]) {
    const issues = rules.validatePairsWithProduct(
      { id: "frankincense-salve", ritualTitle: badTitle },
      SAMPLE_CONTEXT
    );
    assert(
      issues.some((i) => i.ruleId === "pairs-with-ritual-title"),
      `Malformed ritualTitle=${JSON.stringify(badTitle)} must fail even without pairsWith`
    );
  }

  // Malformed pairsWith entries fail (non-array, blank string, self-ref, unknown ID)
  assert(
    rules
      .validatePairsWithProduct(
        { id: "frankincense-salve", pairsWith: "sleep-salve" },
        SAMPLE_CONTEXT
      )
      .some((i) => i.ruleId === "pairs-with-array"),
    "Non-array pairsWith must fail"
  );
  assert(
    rules
      .validatePairsWithProduct({ id: "frankincense-salve", pairsWith: [""] }, SAMPLE_CONTEXT)
      .some((i) => i.ruleId === "pairs-with-unknown-id"),
    "Blank string inside pairsWith must fail"
  );

  // site.seasonalNotice: omitted or disabled with blank/omitted text passes
  for (const notice of [
    undefined,
    null,
    { enabled: false },
    { enabled: false, text: "", showInCart: true, showInHeader: false },
    { enabled: false, text: "   ", showInCart: false, showInHeader: false },
    {
      enabled: true,
      text: "Autumn foraging break Oct 15-Nov 1",
      showInCart: true,
      showInHeader: false
    }
  ]) {
    const payload = notice === undefined ? { site: {} } : { site: { seasonalNotice: notice } };
    const res = rules.validateEntry("content", payload);
    assert.strictEqual(res.valid, true, `Valid seasonalNotice=${JSON.stringify(notice)} must pass`);
  }

  // site.seasonalNotice: enabled: true with missing/blank/whitespace text fails
  for (const badNotice of [
    { enabled: true },
    { enabled: true, text: "" },
    { enabled: true, text: "   " }
  ]) {
    const res = rules.validateEntry("content", { site: { seasonalNotice: badNotice } });
    assert(
      !res.valid && res.errors.some((i) => i.ruleId === "seasonal-notice-text-required"),
      `Enabled seasonalNotice with blank text (${JSON.stringify(badNotice)}) must fail`
    );
  }

  // site.seasonalNotice: wrong types fail
  assert(
    rules
      .validateSeasonalNotice({ enabled: "yes", text: "Hi" })
      .some((i) => i.ruleId === "seasonal-notice-enabled"),
    "Non-boolean seasonalNotice.enabled must fail"
  );
  assert(
    rules
      .validateSeasonalNotice({ enabled: false, showInCart: "true" })
      .some((i) => i.ruleId === "seasonal-notice-show-in-cart"),
    "Non-boolean seasonalNotice.showInCart must fail"
  );
  assert(
    rules
      .validateSeasonalNotice({ enabled: false, text: 123 })
      .some((i) => i.ruleId === "seasonal-notice-text-type"),
    "Non-string seasonalNotice.text must fail"
  );

  // site.social: omitted, empty, or any/all primary channels cleared passes
  for (const social of [
    undefined,
    null,
    {},
    { instagram: "", tiktok: "", facebook: "", etsy: "", pinterest: "", youtube: "" },
    { instagram: "https://www.instagram.com/yallternativeliving", tiktok: "" },
    { etsy: "https://www.etsy.com/shop/YallternativeLivinCO" }
  ]) {
    const payload = social === undefined ? { site: {} } : { site: { social } };
    const res = rules.validateEntry("content", payload);
    assert.strictEqual(res.valid, true, `Valid site.social=${JSON.stringify(social)} must pass`);
  }

  // site.social: non-HTTPS URLs fail
  for (const badSocial of [
    { instagram: "http://instagram.com/yallternativeliving" },
    { tiktok: "www.tiktok.com/@yallternativeliving" },
    { facebook: "https://" },
    { etsy: "   " },
    { youtube: 12345 }
  ]) {
    const res = rules.validateEntry("content", { site: { social: badSocial } });
    assert(
      !res.valid && res.errors.some((i) => i.ruleId === "site-social-url"),
      `Invalid site.social=${JSON.stringify(badSocial)} must fail`
    );
  }

  // Pre-save hook blocks invalid content (enabled seasonalNotice with blank text + non-HTTPS social)
  const mockBanner = {
    hidden: true,
    firstChild: null,
    textContent: "",
    removeChild() {},
    classList: { add() {}, remove() {} }
  };
  const invalidContentEvent = {
    entry: {
      get: (k) =>
        k === "collection"
          ? "_singletons"
          : k === "slug"
            ? "content"
            : k === "data"
              ? {
                  site: {
                    seasonalNotice: { enabled: true, text: "" },
                    social: { instagram: "http://instagram.com/test", tiktok: "" }
                  }
                }
              : undefined
    }
  };
  let contentErr = null;
  try {
    cmsLabels.handlePreSaveValidate(invalidContentEvent, {
      context: SAMPLE_CONTEXT,
      banner: mockBanner,
      hash: "#/collections/_singletons/entries/content"
    });
  } catch (err) {
    contentErr = err;
  }
  assert(contentErr, "Invalid content preSave must throw to block save");
  assert(
    contentErr.validationIssues.some((i) => i.ruleId === "seasonal-notice-text-required") &&
      contentErr.validationIssues.some((i) => i.ruleId === "site-social-url"),
    "Blocked content save must report both seasonalNotice and site.social errors"
  );
  assert.strictEqual(mockBanner.hidden, false, "Blocked content save must reveal banner");

  // Pre-save hook allows clearing optional social links & disabled seasonalNotice text
  mockBanner.hidden = true;
  const validContentEvent = {
    entry: {
      get: (k) =>
        k === "collection"
          ? "_singletons"
          : k === "slug"
            ? "content"
            : k === "data"
              ? {
                  site: {
                    seasonalNotice: { enabled: false, text: "" },
                    social: { instagram: "", tiktok: "", facebook: "", etsy: "" }
                  }
                }
              : undefined
    }
  };
  cmsLabels.handlePreSaveValidate(validContentEvent, {
    context: SAMPLE_CONTEXT,
    banner: mockBanner,
    hash: "#/collections/_singletons/entries/content"
  });
  assert.strictEqual(mockBanner.hidden, true, "Valid optional-cleared content keeps banner hidden");
}

console.log("✓ Optional field omissions and malformed populated values verified for CMS & CI");

// ---------------------------------------------------------------------------
// 6. Consolidated CI content checks (all 7 previously missed blocking rules)
// ---------------------------------------------------------------------------
console.log("--- 6. Testing 7 consolidated CI content checks & client/CI parity ---");
{
  function assertBlockedWithFix(result, expectedRuleId, label) {
    assert.strictEqual(result.valid, false, `${label}: validateEntry must return valid=false`);
    const match = result.errors.find((i) => i.ruleId === expectedRuleId);
    assert(match, `${label}: must emit error with ruleId="${expectedRuleId}"`);
    assert(
      typeof match.field === "string" && match.field.trim().length > 0,
      `${label}: error must include plain-language field`
    );
    assert(
      typeof match.message === "string" && match.message.trim().length > 0,
      `${label}: error must include plain-language message`
    );
    assert(
      typeof match.fix === "string" && match.fix.trim().length > 0,
      `${label}: error must include actionable fix guidance`
    );
  }

  // 1) Missing/malformed ingredients on non-exempt product, exempt categories allowed
  assertBlockedWithFix(
    rules.validateEntry(
      "products",
      { id: "new-salve", name: "New Salve", category: "salves", price: 18 },
      SAMPLE_CONTEXT
    ),
    "product-ingredients-required",
    "Non-exempt product missing ingredients"
  );
  assertBlockedWithFix(
    rules.validateEntry(
      "products",
      { id: "new-salve", name: "New Salve", category: "salves", price: 18, ingredients: [] },
      SAMPLE_CONTEXT
    ),
    "product-ingredients-required",
    "Non-exempt product with empty ingredients array"
  );
  assertBlockedWithFix(
    rules.validateEntry(
      "products",
      {
        id: "new-salve",
        name: "New Salve",
        category: "salves",
        price: 18,
        ingredients: ["Shea Butter", "   "]
      },
      SAMPLE_CONTEXT
    ),
    "product-ingredients-format",
    "Non-exempt product with blank ingredient entry"
  );
  // Balanced parenthetical blends (including comma-containing live blends) must pass
  for (const balancedIngredients of [
    [
      "Epsom Salt",
      "Essential Oils (Peppermint, Lavender, Black Pepper, Ylang Ylang, Cedar, Rosemary)"
    ],
    [
      "Pumice",
      "Surfactant Blend (Water, Sodium Lauryl Sulfate, Sodium Laureth Sulfate, C10-16 Alkyldimethylamine Oxide, Alcohol Denat., Sodium Chloride, Phenoxyethanol, Methylisothiazolinone, Fragrance)"
    ],
    ["Beeswax (Cera alba)", "Botanical Extract (Chamomile (German), Calendula)"]
  ]) {
    assert.strictEqual(
      rules.validateProductIngredients({
        id: "blend-test",
        category: "soaks",
        ingredients: balancedIngredients
      }).length,
      0,
      `Balanced parenthetical ingredients must pass: ${JSON.stringify(balancedIngredients)}`
    );
  }
  // Unbalanced parenthetical fragments (e.g. comma-split blends) must fail
  for (const unbalancedIngredients of [
    ["Epsom Salt", "Essential Oils (Peppermint", "Lavender", "Rosemary)"],
    ["Epsom Salt", "Essential Oils (Peppermint"],
    ["Epsom Salt", "Rosemary)"],
    ["Epsom Salt", "Broken )( Blend"],
    ["Epsom Salt", "Essential Oils (Peppermint, Lavender))"]
  ]) {
    const directIssues = rules.validateProductIngredients({
      id: "split-blend",
      category: "soaks",
      ingredients: unbalancedIngredients
    });
    assert(
      directIssues.some(
        (i) =>
          i.ruleId === "product-ingredients-unbalanced-parens" &&
          i.severity === "error" &&
          typeof i.fix === "string" &&
          i.fix.trim().length > 0
      ),
      `validateProductIngredients must reject unbalanced parens: ${JSON.stringify(unbalancedIngredients)}`
    );
    assertBlockedWithFix(
      rules.validateEntry(
        "products",
        {
          id: "split-blend",
          name: "Split Blend Soak",
          category: "soaks",
          price: 10,
          ingredients: unbalancedIngredients
        },
        SAMPLE_CONTEXT
      ),
      "product-ingredients-unbalanced-parens",
      `Unbalanced parenthetical ingredients: ${JSON.stringify(unbalancedIngredients)}`
    );
  }
  assertBlockedWithFix(
    rules.validateEntry(
      "products",
      {
        id: "new-salve",
        name: "New Salve",
        category: "salves",
        price: 18,
        ingredients: ["Shea Butter"],
        ingredientsLabel: 123
      },
      SAMPLE_CONTEXT
    ),
    "product-ingredients-label-type",
    "Non-string ingredientsLabel"
  );
  assertBlockedWithFix(
    rules.validateEntry(
      "products",
      {
        id: "new-salve",
        name: "New Salve",
        category: "salves",
        price: 18,
        ingredients: ["Shea Butter"],
        ingredientsNote: { bad: true }
      },
      SAMPLE_CONTEXT
    ),
    "product-ingredients-note-type",
    "Non-string ingredientsNote"
  );

  for (const exemptCat of ["apparel", "gift-cards"]) {
    const exemptRes = rules.validateEntry(
      "products",
      { id: `test-${exemptCat}`, name: "Exempt Item", category: exemptCat, price: 25 },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(
      exemptRes.valid,
      true,
      `Exempt category "${exemptCat}" without ingredients must pass`
    );
    assert.strictEqual(exemptRes.errors.length, 0);
  }

  // 2) Vegan product with beeswax, cera alba, or lanolin
  assertBlockedWithFix(
    rules.validateEntry(
      "products",
      {
        id: "vegan-balm",
        category: "salves",
        price: 16,
        tags: ["vegan"],
        ingredients: ["Shea Butter", "Cera Alba"]
      },
      SAMPLE_CONTEXT
    ),
    "product-vegan-conflict",
    "Vegan product with Cera Alba in ingredients"
  );
  assertBlockedWithFix(
    rules.validateEntry(
      "products",
      {
        id: "vegan-balm-2",
        category: "salves",
        price: 16,
        tags: ["vegan"],
        ingredients: ["Shea Butter"],
        allergens: ["lanolin"]
      },
      SAMPLE_CONTEXT
    ),
    "product-vegan-conflict",
    "Vegan product with lanolin in allergens"
  );

  // 3) Undisclosed methylisothiazolinone (M2)
  assertBlockedWithFix(
    rules.validateEntry(
      "products",
      {
        id: "preserved-mist",
        category: "ritual",
        price: 15,
        ingredients: ["Distilled Water", "Methylisothiazolinone"],
        usageGuide: { patchTest: "Patch test on inner forearm before use." }
      },
      SAMPLE_CONTEXT
    ),
    "product-allergen-disclosure",
    "Undisclosed methylisothiazolinone"
  );
  assert.strictEqual(
    rules.validateEntry(
      "products",
      {
        id: "preserved-mist-ok",
        category: "ritual",
        price: 15,
        ingredients: ["Distilled Water", "Methylisothiazolinone"],
        ingredientsNote: "Contains methylisothiazolinone as a preservative."
      },
      SAMPLE_CONTEXT
    ).valid,
    true,
    "Disclosed methylisothiazolinone in ingredientsNote passes"
  );

  // 4) "pure essential oils" on preserved formula (M3)
  assertBlockedWithFix(
    rules.validateEntry(
      "products",
      {
        id: "preserved-spray",
        category: "body",
        price: 16,
        blurb: "Made with pure essential oils for outdoor days.",
        ingredients: ["Distilled Water", "Germall Plus", "Citronella Oil"]
      },
      SAMPLE_CONTEXT
    ),
    "product-preservative-purity-claim",
    "Pure essential oils claim on preserved formula"
  );

  // 5) Affirmative pet-safety claim (M4)
  assertBlockedWithFix(
    rules.validateEntry(
      "products",
      {
        id: "room-mist",
        category: "ritual",
        price: 14,
        blurb: "A fresh cedar mist that is safe around cats and pets.",
        ingredients: ["Distilled Water", "Cedarwood Essential Oil"]
      },
      SAMPLE_CONTEXT
    ),
    "product-pet-safety-claim",
    "Affirmative pet-safety claim in blurb"
  );
  assertBlockedWithFix(
    rules.validateEntry(
      "products",
      {
        id: "room-mist-2",
        category: "ritual",
        price: 14,
        ingredients: ["Distilled Water", "Cedarwood Essential Oil"],
        usageGuide: { howToApply: "Mist lightly; pet-safe around your home." }
      },
      SAMPLE_CONTEXT
    ),
    "product-pet-safety-claim",
    "Affirmative pet-safety claim in usageGuide.howToApply"
  );

  // 6) Quiz copy containing "prescription" (M1)
  assertBlockedWithFix(
    rules.validateEntry(
      "quiz",
      {
        subtitle: "Take our quiz for your custom apothecary prescription.",
        modalSubtitle: "Answer 3 quick questions to find your match.",
        questions: []
      },
      SAMPLE_CONTEXT
    ),
    "quiz-copy-prescription",
    "Quiz subtitle with prescription"
  );
  assertBlockedWithFix(
    rules.validateEntry(
      "quiz",
      {
        subtitle: "Answer 3 quick questions to find your match.",
        modalSubtitle: "Get your personalized self-care prescription.",
        questions: []
      },
      SAMPLE_CONTEXT
    ),
    "quiz-copy-prescription",
    "Quiz modalSubtitle with prescription"
  );

  // 7) Shipping FAQ deferral (M5), "over $N" wording (L11), and threshold parity
  assertBlockedWithFix(
    rules.validateEntry(
      "storeConfig",
      {
        shop: { freeShippingThreshold: 40 },
        faq: [
          {
            question: "How long does shipping and processing take?",
            answer: "Please check the specific product page for processing times."
          }
        ]
      },
      SAMPLE_CONTEXT
    ),
    "shipping-faq-deferral",
    "Shipping FAQ deferring processing time"
  );
  assertBlockedWithFix(
    rules.validateEntry(
      "storeConfig",
      {
        shop: { freeShippingThreshold: 40 },
        faq: [
          {
            question: "Do you offer free shipping?",
            answer: "Yes! Free shipping on orders over $40 anywhere in the US."
          }
        ]
      },
      SAMPLE_CONTEXT
    ),
    "shipping-over-dollar-wording",
    "Shipping FAQ using 'over $40' wording"
  );
  assertBlockedWithFix(
    rules.validateEntry(
      "content",
      {
        site: {
          announcement: {
            enabled: true,
            text: "Free shipping on orders over $40"
          }
        }
      },
      { freeShippingThreshold: 40 }
    ),
    "shipping-over-dollar-wording",
    "Announcement bar using 'over $40' wording"
  );

  // Cross-file threshold parity: storeConfig blocks on FAQ mismatch, warns on stale announcement
  assertBlockedWithFix(
    rules.validateEntry(
      "storeConfig",
      {
        shop: { freeShippingThreshold: 50 },
        faq: [
          {
            question: "Do you offer free shipping?",
            answer: "Orders of $40 or more ship free."
          }
        ]
      },
      { announcementText: "Free shipping on orders of $40 or more" }
    ),
    "shipping-threshold-mismatch",
    "storeConfig FAQ disagrees with new threshold"
  );

  const storeConfigStaleBannerRes = rules.validateEntry(
    "storeConfig",
    {
      shop: { freeShippingThreshold: 50 },
      faq: [
        {
          question: "Do you offer free shipping?",
          answer: "Orders of $50 or more ship free."
        }
      ]
    },
    { announcementText: "Free shipping on orders of $40 or more" }
  );
  assert.strictEqual(
    storeConfigStaleBannerRes.valid,
    true,
    "Saving storeConfig with updated threshold & matching FAQ must NOT deadlock on stale announcement"
  );
  assert(
    storeConfigStaleBannerRes.warnings.some(
      (i) => i.ruleId === "shipping-threshold-announcement-stale"
    ),
    "Saving storeConfig must emit non-blocking warning for stale announcement bar"
  );

  // Saving content with mismatched announcement blocks with error
  assertBlockedWithFix(
    rules.validateEntry(
      "content",
      {
        site: {
          announcement: {
            enabled: true,
            text: "Free shipping on orders of $40 or more"
          }
        }
      },
      { freeShippingThreshold: 50 }
    ),
    "shipping-threshold-mismatch",
    "Announcement bar disagrees with active threshold"
  );

  // Offline / liveDataUnavailable degrades safely without false save blocks
  const offlineContentRes = rules.validateEntry(
    "content",
    {
      site: {
        announcement: {
          enabled: true,
          text: "Free shipping on orders of $40 or more"
        }
      }
    },
    { freeShippingThreshold: 50, liveDataUnavailable: true }
  );
  assert.strictEqual(
    offlineContentRes.valid,
    true,
    "Offline content validation must not false-block on cross-file threshold check"
  );

  // buildValidationContextFromPayloads passes freeShippingThreshold and announcementText
  const builtCtx = cmsLabels.buildValidationContextFromPayloads(
    { products: [], shop: { freeShippingThreshold: 35 } },
    { shop: { freeShippingThreshold: 45 }, bundles: [], categories: [], concerns: [] },
    { reviews: [] },
    false,
    { site: { announcement: { text: "Free shipping on orders of $45 or more" } } }
  );
  assert.strictEqual(
    builtCtx.freeShippingThreshold,
    45,
    "buildValidationContextFromPayloads must prefer configJson.shop.freeShippingThreshold"
  );
  assert.strictEqual(
    builtCtx.announcementText,
    "Free shipping on orders of $45 or more",
    "buildValidationContextFromPayloads must extract contentJson.site.announcement.text"
  );

  // Live repository data passes validateEntry with zero errors
  const liveProducts = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
  );
  const liveConfig = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/catalog-config.json"), "utf8")
  );
  const liveReviews = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/site-reviews.json"), "utf8")
  );
  const liveContent = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/content.json"), "utf8")
  );
  const liveQuiz = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/quiz.json"), "utf8"));
  const liveCtx = cmsLabels.buildValidationContextFromPayloads(
    liveProducts,
    liveConfig,
    liveReviews,
    false,
    liveContent
  );

  for (const prod of liveProducts.products) {
    const res = rules.validateEntry("products", prod, liveCtx);
    assert.strictEqual(
      res.valid,
      true,
      `Live product "${prod.id}" must pass validateEntry: ${JSON.stringify(res.errors)}`
    );
  }
  const liveCfgRes = rules.validateEntry("storeConfig", liveConfig, liveCtx);
  assert.strictEqual(
    liveCfgRes.valid,
    true,
    `Live storeConfig must pass validateEntry: ${JSON.stringify(liveCfgRes.errors)}`
  );
  const liveContentRes = rules.validateEntry("content", liveContent, liveCtx);
  assert.strictEqual(
    liveContentRes.valid,
    true,
    `Live content must pass validateEntry: ${JSON.stringify(liveContentRes.errors)}`
  );
  const liveQuizRes = rules.validateEntry("quiz", liveQuiz, liveCtx);
  assert.strictEqual(
    liveQuizRes.valid,
    true,
    `Live quiz must pass validateEntry: ${JSON.stringify(liveQuizRes.errors)}`
  );
  const liveEvents = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/events.json"), "utf8")
  );
  const liveEventsRes = rules.validateEntry("events", liveEvents, liveCtx);
  assert.strictEqual(
    liveEventsRes.valid,
    true,
    `Live events.json must pass validateEntry: ${JSON.stringify(liveEventsRes.errors)}`
  );
  assert.strictEqual(
    liveEventsRes.warnings.length,
    0,
    `Live events.json must produce zero warnings: ${JSON.stringify(liveEventsRes.warnings)}`
  );
  const liveReviewsRes = rules.validateEntry("reviews", liveReviews, liveCtx);
  assert.strictEqual(
    liveReviewsRes.valid,
    true,
    `Live site-reviews.json must pass validateEntry with zero errors: ${JSON.stringify(liveReviewsRes.errors)}`
  );
  assert(
    liveReviewsRes.warnings.some((w) => w.ruleId === "review-verified-without-order-ref"),
    "Live legacy Etsy reviews with verifiedBuyer: true and no orderRef should emit non-blocking warnings"
  );
}

console.log("✓ All 7 consolidated CI content checks & live data parity verified");

// ---------------------------------------------------------------------------
// 19. Product draft toggle, gift-card protection, non-blocking reference notices,
//     loadValidationContext(), & admin/config.yml invariants
// ---------------------------------------------------------------------------
console.log("--- 19. Product draft toggle & non-blocking inbound reference notices ---");
{
  const sampleCtx = {
    products: [
      { id: "sleep-salve", name: "Sleep Salve", pairsWith: ["lavender-soak"] },
      { id: "lavender-soak", name: "Lavender Soak", pairsWith: ["sleep-salve"] },
      { id: "draft-other", name: "Hidden Draft", draft: true, pairsWith: ["sleep-salve"] }
    ],
    productsById: {
      "sleep-salve": { id: "sleep-salve", name: "Sleep Salve", price: 18 },
      "lavender-soak": { id: "lavender-soak", name: "Lavender Soak", price: 16 }
    },
    bundles: [
      {
        id: "night-ritual",
        name: "Night Ritual Set",
        productIds: ["sleep-salve", "lavender-soak"],
        discountPercent: 15
      }
    ],
    productOrder: ["sleep-salve", "lavender-soak"],
    siteReviews: [{ id: "rev-1", name: "Alex", productId: "sleep-salve", rating: 5 }],
    quiz: {
      questions: [
        {
          id: "q1",
          title: "What do you need tonight?",
          options: [
            {
              label: "Unwind",
              value: "unwind",
              recommendedProductIds: ["sleep-salve"]
            }
          ]
        }
      ]
    },
    journalPosts: [
      {
        id: "bedtime-rituals",
        title: "Bedtime Rituals",
        featuredProductId: "sleep-salve"
      },
      {
        id: "draft-journal-post",
        title: "Unpublished Draft Post",
        draft: true,
        featuredProductId: "sleep-salve"
      }
    ],
    socialFeedPosts: [{ id: "ig-1", productId: "sleep-salve" }]
  };

  // Published product emits zero draft notices
  const liveIssues = rules.validateProductDraftReferences(
    { id: "sleep-salve", name: "Sleep Salve", draft: false },
    sampleCtx
  );
  assert.strictEqual(
    liveIssues.length,
    0,
    "Non-draft product must emit no draft reference notices"
  );

  // Brand-new unreferenced draft emits zero draft notices
  const newDraftIssues = rules.validateProductDraftReferences(
    { id: "brand-new-salve", name: "Brand New Salve", draft: true },
    sampleCtx
  );
  assert.strictEqual(
    newDraftIssues.length,
    0,
    "Unreferenced new draft product must emit zero draft notices"
  );

  // Drafting a referenced regular product produces non-blocking warnings (never blocks save!)
  const draftRes = rules.validateEntry(
    "products",
    {
      id: "sleep-salve",
      name: "Sleep Salve",
      category: "salves",
      price: 18,
      ingredients: ["Beeswax"],
      draft: true
    },
    sampleCtx
  );
  assert.strictEqual(
    draftRes.valid,
    true,
    "Drafting a referenced regular product must remain saveable (warnings only, never hard-blocked): " +
      JSON.stringify(draftRes.errors)
  );
  const warnIds = draftRes.warnings.map((w) => w.ruleId);
  for (const expectedId of [
    "product-draft-referenced-pairs-with",
    "product-draft-referenced-bundle",
    "product-draft-referenced-quiz",
    "product-draft-referenced-review",
    "product-draft-referenced-journal",
    "product-draft-referenced-order",
    "product-draft-referenced-social-feed"
  ]) {
    assert(
      warnIds.includes(expectedId),
      `Expected non-blocking warning "${expectedId}", got: ${JSON.stringify(warnIds)}`
    );
  }
  assert.strictEqual(
    draftRes.warnings.filter((w) => w.ruleId === "product-draft-referenced-journal").length,
    1,
    "Draft journal posts must not emit duplicate journal warnings"
  );
  assert.strictEqual(
    draftRes.warnings.filter((w) => w.ruleId === "product-draft-referenced-pairs-with").length,
    1,
    "Other draft products' pairsWith must not emit pairing warnings"
  );

  // Gift card MUST remain blocked from being saved as draft
  const giftCardDraftRes = rules.validateEntry(
    "products",
    {
      id: "yallternative-gift-card",
      name: "Y'allternative Gift Card",
      category: "gift-cards",
      price: 25,
      draft: true
    },
    sampleCtx
  );
  assert.strictEqual(giftCardDraftRes.valid, false, "Gift card must be blocked from Save as draft");
  assert(
    giftCardDraftRes.errors.some((e) => e.ruleId === "product-draft-gift-card"),
    "Gift card draft error must carry ruleId product-draft-gift-card"
  );

  // Offline / liveDataUnavailable emits non-blocking warning and never blocks
  const offlineDraftRes = rules.validateEntry(
    "products",
    {
      id: "sleep-salve",
      name: "Sleep Salve",
      category: "salves",
      price: 18,
      ingredients: ["Beeswax"],
      draft: true
    },
    { liveDataUnavailable: true }
  );
  assert.strictEqual(
    offlineDraftRes.valid,
    true,
    "Offline draft validation must fail open with warning only"
  );
  assert(
    offlineDraftRes.warnings.some((w) => w.ruleId === "product-draft-live-data-unavailable"),
    "Offline draft validation must emit product-draft-live-data-unavailable warning"
  );

  // admin/config.yml invariants: delete stays true (#141), draft field & Drafts filter exist
  const cfg = yaml.load(fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8"));
  const prodCol = (cfg.collections || []).find((c) => c && c.name === "products");
  assert(prodCol, "products collection must exist in admin/config.yml");
  assert.strictEqual(prodCol.delete, true, "products collection must keep delete: true (#141)");
  const draftField = (prodCol.fields || []).find((f) => f && f.name === "draft");
  assert(
    draftField &&
      draftField.widget === "boolean" &&
      draftField.default === false &&
      draftField.required === false,
    "products collection must define optional boolean draft field defaulting to false"
  );
  const draftsFilter = (prodCol.view_filters || []).find(
    (vf) => vf && vf.field === "draft" && vf.pattern === true
  );
  assert(draftsFilter, "products collection must define a Drafts view filter");

  // buildValidationContextFromPayloads preserves contentJson and loads extraPayloads
  const fullCtx = cmsLabels.buildValidationContextFromPayloads(
    { products: [{ id: "sleep-salve", name: "Sleep Salve" }] },
    {
      productOrder: ["sleep-salve"],
      bundles: [],
      categories: [],
      concerns: [],
      shop: { freeShippingThreshold: 40 }
    },
    { reviews: [{ id: "r1", productId: "sleep-salve" }] },
    false,
    { site: { announcement: { text: "Free shipping on orders of $40 or more" } } },
    {
      quizJson: { questions: [{ id: "q1", options: [] }] },
      journalRefsJson: { posts: [{ id: "p1", featuredProductId: "sleep-salve" }] },
      socialFeedJson: { posts: [{ id: "s1", productId: "sleep-salve" }] }
    }
  );
  assert.deepStrictEqual(fullCtx.productOrder, ["sleep-salve"]);
  assert.strictEqual(fullCtx.freeShippingThreshold, 40);
  assert.strictEqual(fullCtx.announcementText, "Free shipping on orders of $40 or more");
  assert.strictEqual(fullCtx.quiz.questions.length, 1);
  assert.strictEqual(fullCtx.journalPosts.length, 1);
  assert.strictEqual(fullCtx.socialFeedPosts.length, 1);
}

// Draft-product index validation across storeConfig, quiz, products (pairsWith), and journal
{
  const draftCtx = {
    products: [
      { id: "shea-butter", name: "Whipped Shea Butter", price: 24, category: "body-care" },
      { id: "frankincense-salve", name: "Frankincense Salve", price: 22, category: "salves" }
    ],
    productsById: {
      "shea-butter": { id: "shea-butter", name: "Whipped Shea Butter", price: 24 },
      "frankincense-salve": { id: "frankincense-salve", name: "Frankincense Salve", price: 22 }
    },
    draftProductsById: {
      "sleep-salve": { id: "sleep-salve", name: "Sleep Salve" }
    },
    bundles: [],
    bundlesById: {},
    categoriesById: { salves: { id: "salves" }, "body-care": { id: "body-care" } },
    categoryIds: ["salves", "body-care"],
    concernsById: {},
    liveDataUnavailable: false
  };

  // 1. storeConfig bundle referencing a drafted product -> 0 errors, draft warning, bundlePricing skipped
  const bundleDraftRes = rules.validateEntry(
    "storeConfig",
    {
      categories: [{ id: "salves" }],
      bundles: [
        {
          id: "night-duo",
          name: "Night Duo",
          productIds: ["shea-butter", "sleep-salve"],
          price: 999
        }
      ]
    },
    draftCtx
  );
  assert.strictEqual(
    bundleDraftRes.valid,
    true,
    "bundle with drafted product should not block save"
  );
  assert.strictEqual(bundleDraftRes.errors.length, 0);
  assert(
    bundleDraftRes.warnings.some(
      (w) =>
        w.ruleId === "bundle-draft-product" &&
        w.severity === "warning" &&
        w.message.includes("Sleep Salve") &&
        w.fix.toLowerCase().includes("auto-restore")
    ),
    "bundle with drafted product should emit non-blocking bundle-draft-product warning"
  );
  assert(
    !bundleDraftRes.issues.some((i) => i.ruleId === "bundle-price-inversion"),
    "bundlePricing must be skipped when any bundle product is drafted"
  );

  // 1b. storeConfig bundle referencing an unknown product -> blocking error
  const bundleUnknownRes = rules.validateEntry(
    "storeConfig",
    {
      categories: [{ id: "salves" }],
      bundles: [
        {
          id: "broken-duo",
          name: "Broken Duo",
          productIds: ["shea-butter", "deleted-salve"],
          price: 30
        }
      ]
    },
    draftCtx
  );
  assert.strictEqual(bundleUnknownRes.valid, false, "bundle with unknown product must block save");
  assert(
    bundleUnknownRes.errors.some(
      (e) => e.ruleId === "bundle-dangling-product" && e.message.includes("deleted-salve")
    )
  );

  // 1c. validateBundles with BOTH a drafted product and an unknown product -> blocks only for unknown, warns for drafted
  const mixedBundleIssues = rules.validateBundles(
    [
      {
        id: "mixed-trio",
        name: "Mixed Trio",
        productIds: ["shea-butter", "sleep-salve", "deleted-salve"],
        price: 45
      }
    ],
    draftCtx
  );
  assert(
    mixedBundleIssues.some(
      (i) =>
        i.ruleId === "bundle-dangling-product" &&
        i.severity === "error" &&
        i.message.includes("deleted-salve") &&
        !i.message.includes("sleep-salve")
    ),
    "mixed bundle must emit blocking error only for unknown product ID"
  );
  assert(
    mixedBundleIssues.some(
      (i) =>
        i.ruleId === "bundle-draft-product" &&
        i.severity === "warning" &&
        i.message.includes("Sleep Salve") &&
        !i.message.includes("deleted-salve")
    ),
    "mixed bundle must emit warning for drafted product ID"
  );

  // 2. quiz referencing a drafted product -> 0 errors, draft warning; unknown -> blocking error
  const quizDraftRes = rules.validateEntry(
    "quiz",
    {
      questions: [
        {
          id: "q1",
          title: "What do you need?",
          options: [
            {
              label: "Better sleep",
              value: "sleep",
              recommendedProductIds: ["sleep-salve"],
              scoreWeight: 5
            }
          ]
        }
      ]
    },
    draftCtx
  );
  assert.strictEqual(quizDraftRes.valid, true, "quiz referencing drafted product should not block");
  assert.strictEqual(quizDraftRes.errors.length, 0);
  assert(
    quizDraftRes.warnings.some(
      (w) => w.ruleId === "quiz-draft-product" && w.message.includes("Sleep Salve")
    )
  );
  const quizUnknownRes = rules.validateEntry(
    "quiz",
    {
      questions: [
        {
          id: "q1",
          title: "What do you need?",
          options: [
            {
              label: "Broken",
              value: "broken",
              recommendedProductIds: ["deleted-salve"],
              scoreWeight: 5
            }
          ]
        }
      ]
    },
    draftCtx
  );
  assert.strictEqual(quizUnknownRes.valid, false, "quiz referencing unknown product must block");
  assert(quizUnknownRes.errors.some((e) => e.ruleId === "quiz-dangling-product"));

  // 3. products (pairsWith) referencing a drafted product -> 0 errors, draft warning; unknown -> blocking error
  const pairsDraftRes = rules.validateEntry(
    "products",
    {
      id: "shea-butter",
      name: "Whipped Shea Butter",
      price: 24,
      ingredients: ["Organic Shea Butter"],
      pairsWith: ["sleep-salve"]
    },
    draftCtx
  );
  assert.strictEqual(
    pairsDraftRes.valid,
    true,
    "pairsWith referencing drafted product should not block: " +
      JSON.stringify(pairsDraftRes.errors)
  );
  assert.strictEqual(pairsDraftRes.errors.length, 0);
  assert(
    pairsDraftRes.warnings.some(
      (w) => w.ruleId === "pairs-with-draft-product" && w.message.includes("Sleep Salve")
    )
  );
  const pairsUnknownRes = rules.validateEntry(
    "products",
    {
      id: "shea-butter",
      name: "Whipped Shea Butter",
      price: 24,
      ingredients: ["Organic Shea Butter"],
      pairsWith: ["deleted-salve"]
    },
    draftCtx
  );
  assert.strictEqual(
    pairsUnknownRes.valid,
    false,
    "pairsWith referencing unknown product must block"
  );
  assert(pairsUnknownRes.errors.some((e) => e.ruleId === "pairs-with-unknown-id"));

  // 4. journal referencing a drafted product -> 0 errors, draft warning; unknown -> blocking error
  const journalDraftRes = rules.validateEntry(
    "journal",
    {
      id: "magnesium-salve-benefits",
      title: "Why Magnesium Belongs in Your Routine",
      featuredProductId: "sleep-salve"
    },
    draftCtx
  );
  assert.strictEqual(
    journalDraftRes.valid,
    true,
    "journal featuring drafted product should not block"
  );
  assert.strictEqual(journalDraftRes.errors.length, 0);
  assert(
    journalDraftRes.warnings.some(
      (w) => w.ruleId === "journal-draft-product" && w.message.includes("Sleep Salve")
    )
  );
  const journalUnknownRes = rules.validateEntry(
    "journal",
    {
      id: "magnesium-salve-benefits",
      title: "Why Magnesium Belongs in Your Routine",
      featuredProductId: "deleted-salve"
    },
    draftCtx
  );
  assert.strictEqual(
    journalUnknownRes.valid,
    false,
    "journal featuring unknown product must block"
  );
  assert(journalUnknownRes.errors.some((e) => e.ruleId === "journal-dangling-product"));
}

// ---------------------------------------------------------------------------
// 20. Customer Reviews schema default (verifiedBuyer: false) & validateReviews
// ---------------------------------------------------------------------------
console.log("--- 20. Customer Reviews verifiedBuyer default & validateReviews ---");
{
  assert.strictEqual(
    typeof rules.validateReviews,
    "function",
    "validateReviews must be exported on CmsValidationRules"
  );

  // admin/config.yml invariant: Customer Reviews verifiedBuyer defaults to false
  const cfg = yaml.load(fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8"));
  const reviewsFile = (cfg.singletons || []).find((s) => s.name === "reviews");
  assert(reviewsFile, "reviews singleton must exist in admin/config.yml");
  const reviewsListField = (reviewsFile.fields || []).find((f) => f.name === "reviews");
  assert(reviewsListField, "reviews list field must exist in admin/config.yml");
  const verifiedBuyerField = (reviewsListField.fields || []).find(
    (f) => f.name === "verifiedBuyer"
  );
  assert(verifiedBuyerField, "verifiedBuyer field must exist in Customer Reviews schema");
  assert.strictEqual(
    verifiedBuyerField.default,
    false,
    "Customer Reviews verifiedBuyer must default to false to match orderRef guidance"
  );

  const reviewCtx = {
    productsById: {
      "frankincense-salve": { id: "frankincense-salve", name: "Frankincense Salve" }
    },
    draftProductsById: {
      "sleep-salve": { id: "sleep-salve", name: "Sleep Salve" }
    },
    liveDataUnavailable: false
  };

  // Whole-shop review (blank/omitted/null productId) passes with 0 errors and 0 warnings
  const wholeShopRes = rules.validateEntry(
    "reviews",
    {
      reviews: [
        {
          id: "shop-1",
          name: "Alex",
          rating: 5,
          text: "Love everything from this shop!",
          productId: "",
          date: "2026-11-12",
          verifiedBuyer: false
        },
        {
          id: "shop-2",
          name: "Jamie",
          rating: 5,
          text: "Fast shipping and lovely packaging.",
          productId: null
        },
        {
          id: "shop-3",
          name: "Morgan",
          rating: 5,
          text: "My favorite small business."
        }
      ]
    },
    reviewCtx
  );
  assert.strictEqual(wholeShopRes.valid, true, "Whole-shop reviews must pass");
  assert.strictEqual(wholeShopRes.errors.length, 0);
  assert.strictEqual(wholeShopRes.warnings.length, 0);

  // Valid product review with matched orderRef and valid date passes cleanly
  const validProdReviewRes = rules.validateEntry(
    "reviews",
    {
      reviews: [
        {
          id: "prod-1",
          name: "Taylor",
          rating: 5,
          text: "Best salve I have used.",
          productId: "frankincense-salve",
          date: "2026-11-15",
          verifiedBuyer: true,
          orderRef: "cs_live_a1b2c3"
        }
      ]
    },
    reviewCtx
  );
  assert.strictEqual(validProdReviewRes.valid, true);
  assert.strictEqual(validProdReviewRes.errors.length, 0);
  assert.strictEqual(validProdReviewRes.warnings.length, 0);

  // Draft productId -> non-blocking warning (review-draft-product), 0 errors
  const draftReviewRes = rules.validateEntry(
    "reviews",
    {
      reviews: [
        {
          id: "draft-1",
          name: "Sam",
          rating: 5,
          text: "Helped me rest.",
          productId: "sleep-salve",
          date: "2026-11-15",
          verifiedBuyer: false
        }
      ]
    },
    reviewCtx
  );
  assert.strictEqual(draftReviewRes.valid, true, "Review linking a draft product must not block");
  assert.strictEqual(draftReviewRes.errors.length, 0);
  assert(
    draftReviewRes.warnings.some(
      (w) =>
        w.ruleId === "review-draft-product" &&
        w.message.includes("Sleep Salve") &&
        w.fieldPath === "reviews.0.productId"
    ),
    "Draft product review must emit review-draft-product warning"
  );

  // Unknown productId -> blocking error (review-dangling-product)
  const unknownReviewRes = rules.validateEntry(
    "reviews",
    {
      reviews: [
        {
          id: "bad-1",
          name: "Casey",
          rating: 5,
          text: "Great product.",
          productId: "deleted-salve",
          date: "2026-11-15",
          verifiedBuyer: false
        }
      ]
    },
    reviewCtx
  );
  assert.strictEqual(
    unknownReviewRes.valid,
    false,
    "Review referencing unknown productId must block"
  );
  assert(
    unknownReviewRes.errors.some(
      (e) => e.ruleId === "review-dangling-product" && e.fieldPath === "reviews.0.productId"
    ),
    "Unknown productId must emit review-dangling-product error"
  );

  // Offline downgrade: liveDataUnavailable: true downgrades unknown productId to warning
  const offlineReviewRes = rules.validateEntry(
    "reviews",
    {
      reviews: [
        {
          id: "offline-1",
          name: "Casey",
          rating: 5,
          text: "Great product.",
          productId: "deleted-salve",
          date: "2026-11-15",
          verifiedBuyer: false
        }
      ]
    },
    { productsById: {}, draftProductsById: {}, liveDataUnavailable: true }
  );
  assert.strictEqual(
    offlineReviewRes.valid,
    true,
    "Offline mode must downgrade unknown review productId to a warning"
  );
  assert.strictEqual(offlineReviewRes.errors.length, 0);
  assert(
    offlineReviewRes.warnings.some((w) => w.ruleId === "review-dangling-product"),
    "Offline mode must emit review-dangling-product as a warning"
  );

  // verifiedBuyer: true without orderRef -> non-blocking warning
  const unrefVerifiedRes = rules.validateEntry(
    "reviews",
    {
      reviews: [
        {
          id: "etsy-legacy",
          name: "Valerie (Etsy)",
          rating: 5,
          text: "Wonderful cream.",
          productId: "frankincense-salve",
          date: "2026-11-11",
          verifiedBuyer: true,
          orderRef: "   "
        }
      ]
    },
    reviewCtx
  );
  assert.strictEqual(
    unrefVerifiedRes.valid,
    true,
    "verifiedBuyer without orderRef must be a non-blocking warning"
  );
  assert.strictEqual(unrefVerifiedRes.errors.length, 0);
  assert(
    unrefVerifiedRes.warnings.some(
      (w) =>
        w.ruleId === "review-verified-without-order-ref" &&
        w.fieldPath === "reviews.0.verifiedBuyer"
    ),
    "verifiedBuyer without orderRef must emit review-verified-without-order-ref warning"
  );

  // Malformed review date -> blocking error (review-date-format); blank date passes
  const badDateRes = rules.validateEntry(
    "reviews",
    {
      reviews: [
        {
          id: "bad-date-1",
          name: "Riley",
          rating: 5,
          text: "Smells amazing.",
          date: "11/15/2026",
          verifiedBuyer: false
        },
        {
          id: "bad-date-2",
          name: "Jordan",
          rating: 4,
          text: "Nice texture.",
          date: "2026-11",
          verifiedBuyer: false
        },
        {
          id: "blank-date",
          name: "Quinn",
          rating: 5,
          text: "No date set.",
          date: "",
          verifiedBuyer: false
        }
      ]
    },
    reviewCtx
  );
  assert.strictEqual(badDateRes.valid, false, "Malformed review dates must block");
  assert.strictEqual(badDateRes.errors.length, 2, "Both malformed dates must emit errors");
  assert(
    badDateRes.errors.every((e) => e.ruleId === "review-date-format"),
    "Malformed dates must emit review-date-format errors"
  );

  // End-to-end handlePreSaveValidate wiring for reviews singleton
  assert.throws(
    () =>
      cmsLabels.handlePreSaveValidate(
        {
          entry: {
            collection: "_singletons",
            slug: "reviews",
            data: {
              reviews: [{ name: "Bad", rating: 5, text: "Test", productId: "no-such-item" }]
            }
          }
        },
        { context: reviewCtx }
      ),
    /Save blocked/,
    "handlePreSaveValidate must block saving a review with an unknown productId"
  );

  console.log("✓ Customer Reviews verifiedBuyer default & validateReviews verified");
}

// Verify loadValidationContext fetches all 8 data endpoints, handles missing product-draft-refs.json gracefully, and fails open on required errors
(async function testLoadValidationContext() {
  const prevFetch = global.fetch;
  const requestedUrls = [];
  try {
    cmsLabels.resetValidationContextCache();
    global.fetch = async (url) => {
      requestedUrls.push(url);
      if (url.endsWith("products.json")) {
        return { ok: true, json: async () => ({ products: [{ id: "sleep-salve" }] }) };
      }
      if (url.endsWith("catalog-config.json")) {
        return { ok: true, json: async () => ({ productOrder: ["sleep-salve"], bundles: [] }) };
      }
      if (url.endsWith("site-reviews.json")) {
        return { ok: true, json: async () => ({ reviews: [] }) };
      }
      if (url.endsWith("content.json")) {
        return { ok: true, json: async () => ({ site: { announcement: { text: "Hi" } } }) };
      }
      if (url.endsWith("quiz.json")) {
        return { ok: true, json: async () => ({ questions: [] }) };
      }
      if (url.endsWith("journal-refs.json")) {
        return {
          ok: true,
          json: async () => ({ posts: [{ id: "j1", featuredProductId: "sleep-salve" }] })
        };
      }
      if (url.endsWith("social-feed.json")) {
        return { ok: true, json: async () => ({ posts: [] }) };
      }
      if (url.endsWith("product-draft-refs.json")) {
        return {
          ok: true,
          json: async () => ({ drafts: [{ id: "paused-salve", name: "Paused Salve" }] })
        };
      }
      return { ok: false };
    };
    const ctx = await cmsLabels.loadValidationContext();
    assert.strictEqual(ctx.liveDataUnavailable, false);
    assert.strictEqual(ctx.journalPosts.length, 1);
    assert.strictEqual(ctx.announcementText, "Hi");
    assert.deepStrictEqual(ctx.draftProductsById, {
      "paused-salve": { id: "paused-salve", name: "Paused Salve" }
    });
    assert(requestedUrls.includes("/assets/data/journal-refs.json"));
    assert(requestedUrls.includes("/assets/data/quiz.json"));
    assert(requestedUrls.includes("/assets/data/social-feed.json"));
    assert(requestedUrls.includes("/assets/data/content.json"));
    assert(requestedUrls.includes("/assets/data/product-draft-refs.json"));

    // Missing/404 product-draft-refs.json during rollout must fall back to {} without setting liveDataUnavailable
    cmsLabels.resetValidationContextCache();
    global.fetch = async (url) => {
      if (url.endsWith("product-draft-refs.json")) {
        return { ok: false, status: 404 };
      }
      if (url.endsWith("products.json")) {
        return { ok: true, json: async () => ({ products: [{ id: "sleep-salve" }] }) };
      }
      if (url.endsWith("catalog-config.json")) {
        return { ok: true, json: async () => ({ productOrder: ["sleep-salve"], bundles: [] }) };
      }
      if (url.endsWith("site-reviews.json")) {
        return { ok: true, json: async () => ({ reviews: [] }) };
      }
      if (url.endsWith("content.json")) {
        return { ok: true, json: async () => ({ site: {} }) };
      }
      if (url.endsWith("quiz.json")) {
        return { ok: true, json: async () => ({ questions: [] }) };
      }
      if (url.endsWith("journal-refs.json")) {
        return { ok: true, json: async () => ({ posts: [] }) };
      }
      if (url.endsWith("social-feed.json")) {
        return { ok: true, json: async () => ({ posts: [] }) };
      }
      return { ok: false };
    };
    const rolloutCtx = await cmsLabels.loadValidationContext();
    assert.strictEqual(
      rolloutCtx.liveDataUnavailable,
      false,
      "404 on product-draft-refs.json must not set liveDataUnavailable"
    );
    assert.deepStrictEqual(rolloutCtx.draftProductsById, {});

    cmsLabels.resetValidationContextCache();
    global.fetch = async () => ({ ok: false });
    const offlineCtx = await cmsLabels.loadValidationContext();
    assert.strictEqual(offlineCtx.liveDataUnavailable, true);
  } finally {
    cmsLabels.resetValidationContextCache();
    global.fetch = prevFetch;
  }

  console.log(
    "✓ Product draft toggle, gift-card guard, non-blocking reference notices & context loader verified"
  );

  // ---------------------------------------------------------------------------
  // 20. Social Feed Backup validation (URL permalinks, draft & dangling products)
  // ---------------------------------------------------------------------------
  console.log("--- 20. Social Feed Backup validation ---");
  {
    const socialCtx = {
      productsById: {
        "shea-butter": { id: "shea-butter", name: "Lavender Shea Body Butter" }
      },
      draftProductsById: {
        "sleep-salve": { id: "sleep-salve", name: "Sleep Salve" }
      },
      liveDataUnavailable: false
    };

    const validSocialRes = rules.validateEntry(
      "socialFeed",
      {
        posts: [
          {
            id: "ugc-1",
            url: "",
            productId: "shea-butter",
            productName: "Lavender Shea Body Butter"
          },
          {
            id: "ugc-2",
            url: "https://www.instagram.com/p/DF12345/",
            productId: "shea-butter",
            productName: "Lavender Shea Body Butter"
          },
          {
            id: "ugc-3",
            url: "https://instagram.com/reel/DF99999?igsh=abc"
          },
          {
            id: "ugc-4",
            url: "https://www.instagram.com/tv/XYZ_12-3/"
          }
        ]
      },
      socialCtx
    );
    assert.strictEqual(
      validSocialRes.valid,
      true,
      "Valid permalinks and blank spotlight URLs must pass: " +
        JSON.stringify(validSocialRes.issues)
    );
    assert.strictEqual(validSocialRes.issues.length, 0);

    const profileUrlRes = rules.validateEntry(
      "socialFeed",
      {
        posts: [
          {
            id: "ugc-bad",
            url: "https://www.instagram.com/yallternativeliving",
            productId: "shea-butter"
          }
        ]
      },
      socialCtx
    );
    assert.strictEqual(profileUrlRes.valid, false, "Instagram profile URL must fail validation");
    assert(
      profileUrlRes.errors.some(
        (e) => e.ruleId === "social-feed-invalid-url" && e.fieldPath === "posts.0.url"
      ),
      "Profile URL must emit social-feed-invalid-url error"
    );

    const draftProdRes = rules.validateEntry(
      "socialFeed",
      {
        posts: [
          {
            id: "ugc-draft",
            url: "",
            productId: "sleep-salve",
            productName: "Sleep Salve"
          }
        ]
      },
      socialCtx
    );
    assert.strictEqual(
      draftProdRes.valid,
      true,
      "Tagging a draft product must be a non-blocking warning"
    );
    assert.strictEqual(draftProdRes.errors.length, 0);
    assert(
      draftProdRes.warnings.some(
        (w) =>
          w.ruleId === "social-feed-draft-product" &&
          w.fieldPath === "posts.0.productId" &&
          w.message.includes("Sleep Salve")
      ),
      "Draft product tag must emit social-feed-draft-product warning"
    );

    const danglingProdRes = rules.validateEntry(
      "socialFeed",
      {
        posts: [
          {
            id: "ugc-missing",
            url: "",
            productId: "nonexistent-salve",
            productName: "Ghost Salve"
          }
        ]
      },
      socialCtx
    );
    assert.strictEqual(
      danglingProdRes.valid,
      false,
      "Tagging a nonexistent product must block save when live data is available"
    );
    assert(
      danglingProdRes.errors.some(
        (e) =>
          e.ruleId === "social-feed-dangling-product" &&
          e.fieldPath === "posts.0.productId" &&
          e.message.includes("nonexistent-salve")
      ),
      "Nonexistent product tag must emit social-feed-dangling-product error"
    );

    const offlineDanglingRes = rules.validateEntry(
      "socialFeed",
      {
        posts: [{ id: "ugc-missing", url: "", productId: "nonexistent-salve" }]
      },
      Object.assign({}, socialCtx, { liveDataUnavailable: true })
    );
    assert.strictEqual(
      offlineDanglingRes.valid,
      true,
      "Offline dangling product check must downgrade to warning"
    );
    assert(
      offlineDanglingRes.warnings.some((w) => w.ruleId === "social-feed-dangling-product"),
      "Offline dangling product check must emit warning"
    );

    const liveSocialFeed = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/social-feed.json"), "utf8")
    );
    const liveProductsData = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
    );
    const liveProductsById = {};
    for (const p of liveProductsData.products || []) {
      if (p && p.id) liveProductsById[p.id] = p;
    }
    const liveSocialRes = rules.validateEntry("socialFeed", liveSocialFeed, {
      productsById: liveProductsById,
      liveDataUnavailable: false
    });
    assert.strictEqual(
      liveSocialRes.valid,
      true,
      "Live assets/data/social-feed.json must pass validateEntry('socialFeed'): " +
        JSON.stringify(liveSocialRes.errors)
    );
  }
  console.log("✓ Social Feed Backup validation verified");

  // -------------------------------------------------------------------------
  // Gift Card Option Label & Square SKU Pre-Save Validation
  // -------------------------------------------------------------------------
  console.log("--- Gift Card option labels & Square SKUs validation ---");
  {
    assert(
      rules.GIFT_CARD_OPTION_LABEL_RE instanceof RegExp,
      "GIFT_CARD_OPTION_LABEL_RE must be exported as a RegExp"
    );
    assert.strictEqual(
      typeof rules.normalizeSquareSku,
      "function",
      "normalizeSquareSku must be exported as a function"
    );
    assert.strictEqual(
      typeof rules.validateProductSquareSkus,
      "function",
      "validateProductSquareSkus must be exported as a function"
    );

    // 1. Gift card option labels
    const validGiftCardById = {
      id: "yallternative-gift-card",
      name: "Digital Gift Card",
      category: "other",
      price: 10,
      variants: {
        name: "Amount",
        options: [
          { label: "Preset $10", priceDelta: 0 },
          { label: "Preset $25.50", priceDelta: 15.5 },
          { label: "Preset $100", priceDelta: 90 }
        ]
      }
    };
    assert.strictEqual(
      rules.validateProductVariants(validGiftCardById).length,
      0,
      "Valid Preset $ labels on yallternative-gift-card must pass"
    );

    const invalidGiftCardById = {
      id: "yallternative-gift-card",
      name: "Digital Gift Card",
      category: "gift-cards",
      price: 10,
      variants: {
        name: "Amount",
        options: [
          { label: "Preset $10", priceDelta: 0 },
          { label: "$75", priceDelta: 65 }
        ]
      }
    };
    const invalidGcIssues = rules.validateProduct(invalidGiftCardById, SAMPLE_CONTEXT);
    assert(
      invalidGcIssues.some(
        (i) =>
          i.ruleId === "variant-label-gift-card-preset" &&
          i.severity === "error" &&
          i.fieldPath === "variants.options.1.label"
      ),
      "Invalid '$75' gift card label must emit variant-label-gift-card-preset error"
    );

    const invalidGiftCardByCategory = {
      id: "holiday-gift-card",
      name: "Holiday Gift Card",
      category: "gift-cards",
      price: 25,
      variants: {
        name: "Amount",
        options: [
          { label: "preset $25", priceDelta: 0 },
          { label: "50", priceDelta: 25 }
        ]
      }
    };
    const invalidCatGcIssues = rules.validateProductVariants(invalidGiftCardByCategory);
    assert.strictEqual(
      invalidCatGcIssues.filter((i) => i.ruleId === "variant-label-gift-card-preset").length,
      2,
      "Both malformed labels on category=gift-cards must emit variant-label-gift-card-preset"
    );

    // Non-gift-card product with "$75" or regular labels is unaffected
    const nonGiftCardProduct = {
      id: "frankincense-salve",
      name: "Frankincense Salve",
      category: "salves",
      price: 20,
      variants: {
        name: "Option",
        options: [
          { label: "2 oz", priceDelta: 0 },
          { label: "$75", priceDelta: 55 }
        ]
      }
    };
    assert.strictEqual(
      rules
        .validateProductVariants(nonGiftCardProduct)
        .filter((i) => i.ruleId === "variant-label-gift-card-preset").length,
      0,
      "Non-gift-card products must not trigger gift card label validation"
    );

    // Fixture gift card product passes validateProductVariants
    const fixtureCatalog = JSON.parse(
      fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8")
    );
    const fixtureGiftCard = fixtureCatalog.products.find((p) => p.id === "yallternative-gift-card");
    assert.ok(fixtureGiftCard, "Fixture catalog must include yallternative-gift-card");
    const fixtureGcIssues = rules.validateProductVariants(fixtureGiftCard);
    assert.strictEqual(
      fixtureGcIssues.length,
      0,
      "Fixture gift card must pass validateProductVariants: " + JSON.stringify(fixtureGcIssues)
    );

    // Every live product JSON under assets/data/products/ passes validateProductVariants
    const liveProductsDir = path.join(ROOT, "assets/data/products");
    const liveProductFiles = fs
      .readdirSync(liveProductsDir)
      .filter((f) => f.endsWith(".json"))
      .sort();
    assert.ok(liveProductFiles.length > 0, "assets/data/products/ must contain product JSON files");
    for (const file of liveProductFiles) {
      const liveProd = JSON.parse(fs.readFileSync(path.join(liveProductsDir, file), "utf8"));
      const liveProdIssues = rules.validateProductVariants(liveProd);
      assert.strictEqual(
        liveProdIssues.length,
        0,
        `Live product ${file} must pass validateProductVariants: ` + JSON.stringify(liveProdIssues)
      );
    }

    // 2. normalizeSquareSku
    assert.strictEqual(rules.normalizeSquareSku("  My   SKU-1  "), "my sku-1");
    assert.strictEqual(rules.normalizeSquareSku(null), "");
    assert.strictEqual(rules.normalizeSquareSku(undefined), "");

    // 3. validateProductSquareSkus
    const skuCtx = {
      products: [
        {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          price: 20,
          category: "salves",
          squareSkus: ["FS-MAIN", "FS-2OZ"]
        },
        {
          id: "sleep-salve",
          name: "Sleep Salve",
          price: 20,
          category: "salves",
          squareSkus: ["SLEEP-REG"]
        }
      ],
      productsById: {
        "frankincense-salve": {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          price: 20,
          category: "salves",
          squareSkus: ["FS-MAIN", "FS-2OZ"]
        },
        "sleep-salve": {
          id: "sleep-salve",
          name: "Sleep Salve",
          price: 20,
          category: "salves",
          squareSkus: ["SLEEP-REG"]
        },
        "beard-salve": {
          id: "beard-salve",
          name: "Beard Salve",
          price: 14,
          category: "salves",
          squareSkus: ["BEARD-ONLY"]
        }
      },
      draftProductsById: {
        "draft-salve": {
          id: "draft-salve",
          name: "Draft Salve",
          draft: true,
          squareSkus: ["DRAFT-SKU"]
        }
      },
      bundles: [
        {
          id: "salve-duo",
          name: "Salve Duo",
          productIds: ["frankincense-salve", "sleep-salve"],
          price: 35,
          squareSkus: ["BUNDLE-DUO"]
        }
      ]
    };

    // Omitted or empty squareSkus passes
    assert.strictEqual(
      rules.validateProductSquareSkus({ id: "frankincense-salve" }, skuCtx).length,
      0,
      "Product without squareSkus must pass"
    );
    assert.strictEqual(
      rules.validateProductSquareSkus({ id: "frankincense-salve", squareSkus: [] }, skuCtx).length,
      0,
      "Product with empty squareSkus array must pass"
    );

    // Non-array squareSkus fails
    for (const badList of ["SKU-1", null, 42, { a: 1 }]) {
      const res = rules.validateProductSquareSkus(
        { id: "frankincense-salve", squareSkus: badList },
        skuCtx
      );
      assert(
        res.some((i) => i.ruleId === "square-skus-array" && i.severity === "error"),
        `Non-array squareSkus (${JSON.stringify(badList)}) must emit square-skus-array error`
      );
    }

    // Blank and non-string entries fail
    const blankRes = rules.validateProductSquareSkus(
      { id: "frankincense-salve", squareSkus: ["", "   ", 123, null] },
      skuCtx
    );
    assert.strictEqual(
      blankRes.filter((i) => i.ruleId === "square-sku-blank" && i.severity === "error").length,
      4,
      "Blank and non-string squareSkus entries must each emit square-sku-blank error"
    );

    // Exact ID collision (product and bundle, case/whitespace insensitive)
    const exactIdRes = rules.validateProductSquareSkus(
      { id: "frankincense-salve", squareSkus: ["  SLEEP-SALVE  ", "salve-duo"] },
      skuCtx
    );
    assert.strictEqual(
      exactIdRes.filter((i) => i.ruleId === "square-sku-matches-id" && i.severity === "error")
        .length,
      2,
      "Exact match to another product or bundle ID must emit square-sku-matches-id error"
    );

    // Prefix ID collision before /, :, |, and whitespace
    const prefixRes = rules.validateProductSquareSkus(
      {
        id: "frankincense-salve",
        squareSkus: [
          "sleep-salve/4oz",
          "sleep-salve:large",
          "sleep-salve|2oz",
          "sleep-salve jar",
          "SALVE-DUO/gift"
        ]
      },
      skuCtx
    );
    assert.strictEqual(
      prefixRes.filter((i) => i.ruleId === "square-sku-prefix-collision" && i.severity === "error")
        .length,
      5,
      "Prefix matching another product or bundle ID before /, :, |, or whitespace must emit square-sku-prefix-collision"
    );

    // Cross-product (products + productsById) and bundle duplicates
    const dupRes = rules.validateProductSquareSkus(
      {
        id: "frankincense-salve",
        squareSkus: ["  sleep-reg ", "beard-only", "BUNDLE-DUO"]
      },
      skuCtx
    );
    assert.strictEqual(
      dupRes.filter((i) => i.ruleId === "square-sku-duplicate" && i.severity === "error").length,
      3,
      "Duplicate SKUs from products, productsById, and bundles must emit square-sku-duplicate error"
    );

    // Self-matching product.id and own existing SKUs must NOT collide
    const selfRes = rules.validateProductSquareSkus(
      {
        id: "frankincense-salve",
        squareSkus: ["frankincense-salve", "frankincense-salve/4-oz", "FS-MAIN", "NEW-UNIQUE-SKU"]
      },
      skuCtx
    );
    assert.strictEqual(
      selfRes.length,
      0,
      "Self-matching product.id and own SKUs must not trigger collisions: " +
        JSON.stringify(selfRes)
    );

    // Draft products in draftProductsById must NOT trigger false collisions
    const draftRes = rules.validateProductSquareSkus(
      {
        id: "frankincense-salve",
        squareSkus: ["draft-salve", "draft-salve/2oz", "DRAFT-SKU"]
      },
      skuCtx
    );
    assert.strictEqual(
      draftRes.length,
      0,
      "Draft products in draftProductsById must not trigger false collisions: " +
        JSON.stringify(draftRes)
    );

    // Offline / missing catalog context still blocks non-array and blank entries, skips cross-catalog lookups
    const offlineBlankRes = rules.validateProductSquareSkus(
      { id: "frankincense-salve", squareSkus: ["   ", "sleep-salve", "SLEEP-REG"] },
      Object.assign({}, skuCtx, { liveDataUnavailable: true })
    );
    assert.strictEqual(
      offlineBlankRes.length,
      1,
      "Offline mode must still block blank SKU and skip cross-catalog collisions"
    );
    assert.strictEqual(offlineBlankRes[0].ruleId, "square-sku-blank");

    const noCtxRes = rules.validateProductSquareSkus(
      { id: "frankincense-salve", squareSkus: ["", "sleep-salve"] },
      {}
    );
    assert.strictEqual(noCtxRes.length, 1);
    assert.strictEqual(noCtxRes[0].ruleId, "square-sku-blank");

    // End-to-end via validateProduct / validateEntry("products", ...)
    const entryRes = rules.validateEntry(
      "products",
      {
        id: "frankincense-salve",
        name: "Frankincense Salve",
        price: 20,
        category: "salves",
        ingredients: "Olive oil",
        squareSkus: ["sleep-salve/2oz"]
      },
      skuCtx
    );
    assert.strictEqual(entryRes.valid, false, "validateEntry must block colliding squareSkus");
    assert(
      entryRes.errors.some((e) => e.ruleId === "square-sku-prefix-collision"),
      "validateEntry must surface square-sku-prefix-collision error"
    );
  }
  console.log("✓ Gift card option labels and Square SKUs validation verified");
  // ---------------------------------------------------------------------------
  // 21. Unified media validation: pre-save image paths, library accept, publish
  // ---------------------------------------------------------------------------
  console.log("--- 21. Unified media validation (preSave, config.yml, cms-publish.yml) ---");
  {
    const parsedConfig = yaml.load(fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8"));
    const mediaLibCfg =
      parsedConfig &&
      parsedConfig.media_libraries &&
      parsedConfig.media_libraries.default &&
      parsedConfig.media_libraries.default.config;
    assert.strictEqual(
      mediaLibCfg && mediaLibCfg.accept,
      undefined,
      "admin/config.yml media_libraries.default.config omits ignored top-level accept (each widget: image field enforces accept)"
    );
    assert.strictEqual(
      mediaLibCfg &&
        mediaLibCfg.transformations &&
        mediaLibCfg.transformations.raster_image &&
        mediaLibCfg.transformations.raster_image.format,
      "webp",
      "admin/config.yml must preserve browser-side raster_image -> webp conversion"
    );

    // Valid image paths (with or without leading slash, including numeric-suffix WebP)
    for (const validPath of [
      "assets/img/beard-salve.jpg",
      "/assets/img/beard-salve.jpeg",
      "assets/img/logo.png",
      "/assets/img/img-480.webp",
      "/assets/img/hero-800.webp",
      "/assets/img/photo-jpg-192.webp",
      ""
    ]) {
      assert.strictEqual(
        rules.validateImagePath(validPath, "Main photo", "image").length,
        0,
        "Expected valid image path to pass: " + JSON.stringify(validPath)
      );
    }

    // Disallowed extensions (.gif, .svg, .avif, .pdf, no extension)
    for (const badExtPath of [
      "/assets/img/anim.gif",
      "assets/img/vector.svg",
      "/assets/img/modern.avif",
      "/assets/img/doc.pdf",
      "/assets/img/no-extension"
    ]) {
      const issues = rules.validateImagePath(badExtPath, "Main photo", "image");
      assert.strictEqual(issues.length, 1, "Expected 1 error for " + badExtPath);
      assert.strictEqual(issues[0].ruleId, "media-image-extension");
      assert.strictEqual(issues[0].severity, "error");
      assert(
        !/qa-check|optimize-images|cms-publish|\\\./i.test(issues[0].message + " " + issues[0].fix),
        "Error message must be plain English without internal script names or regexes"
      );
    }

    // Unconverted HEIC/HEIF
    for (const heicPath of ["/assets/img/IMG_1234.heic", "/assets/img/IMG_1234.HEIF"]) {
      const issues = rules.validateImagePath(heicPath, "Main photo", "image");
      assert.strictEqual(issues.length, 1, "Expected 1 error for " + heicPath);
      assert.strictEqual(issues[0].ruleId, "media-image-heic");
      assert.strictEqual(issues[0].severity, "error");
    }

    // Uppercase allowed extensions must be blocked to match cms-publish.yml lowercase allow-list
    for (const upperPath of ["/assets/img/IMG_1234.JPG", "assets/img/photo.WEBP"]) {
      const issues = rules.validateImagePath(upperPath, "Main photo", "image");
      assert.strictEqual(issues.length, 1, "Expected 1 error for " + upperPath);
      assert.strictEqual(issues[0].ruleId, "media-image-extension-case");
      assert.strictEqual(issues[0].severity, "error");
    }

    // Paths outside /assets/img/ (external URL, subfolder, traversal, img-optimized)
    for (const outsidePath of [
      "https://example.com/photo.jpg",
      "//assets/img/photo.jpg",
      "/assets/img/nested/photo.jpg",
      "/assets/img/../photo.jpg",
      "/assets/img-optimized/photo-480.webp",
      "/assets/other/photo.jpg"
    ]) {
      const issues = rules.validateImagePath(outsidePath, "Main photo", "image");
      assert.strictEqual(issues.length, 1, "Expected 1 error for " + outsidePath);
      assert.strictEqual(issues[0].ruleId, "media-image-path");
      assert.strictEqual(issues[0].severity, "error");
    }

    // validateEntry blocks invalid images across all image-bearing CMS targets
    const prodBadImg = rules.validateEntry(
      "products",
      {
        id: "test-salve",
        name: "Test Salve",
        category: "salves",
        price: 18,
        image: "/assets/img/hero-800.webp",
        images: [{ photo: "/assets/img/bad.gif" }],
        ingredients: ["Shea butter"]
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(prodBadImg.valid, false, "Product gallery .gif must fail validateEntry");
    assert(
      prodBadImg.errors.some(
        (e) => e.ruleId === "media-image-extension" && e.fieldPath === "images.0.photo"
      ),
      "Product gallery .gif error must report images.0.photo"
    );

    const journalBadImg = rules.validateEntry("journal", {
      slug: "test-post",
      title: "Test Post",
      image: "/assets/img/raw.heic"
    });
    assert.strictEqual(journalBadImg.valid, false, "Journal .heic image must fail validateEntry");
    assert(journalBadImg.errors.some((e) => e.ruleId === "media-image-heic"));

    const eventsBadImg = rules.validateEntry("events", {
      upcoming: [{ title: "Market", image: "/assets/img/sub/flyer.jpg" }],
      workshops: [{ title: "Balm Class", image: "/assets/img/ticket.svg" }]
    });
    assert.strictEqual(eventsBadImg.valid, false, "Events invalid images must fail validateEntry");
    assert(
      eventsBadImg.errors.some(
        (e) => e.ruleId === "media-image-path" && e.fieldPath === "upcoming.0.image"
      ) &&
        eventsBadImg.errors.some(
          (e) => e.ruleId === "media-image-extension" && e.fieldPath === "workshops.0.image"
        ),
      "Events validation must catch both upcoming and workshop invalid images"
    );

    const reviewsBadImg = rules.validateEntry("reviews", {
      reviews: [{ name: "Alex", photos: [{ photo: "/assets/img/review.avif" }] }]
    });
    assert.strictEqual(reviewsBadImg.valid, false, "Review .avif photo must fail validateEntry");

    const contentBadImg = rules.validateEntry("content", {
      home: { heroImage: "https://cdn.example.com/hero.jpg" }
    });
    assert.strictEqual(
      contentBadImg.valid,
      false,
      "Content external heroImage URL must fail validateEntry"
    );

    const socialBadImg = rules.validateEntry("socialFeed", {
      posts: [{ id: "ugc-1", image: "/assets/img/post.gif" }]
    });
    assert.strictEqual(socialBadImg.valid, false, "Social feed .gif must fail validateEntry");

    // Pre-save hook in admin/cms-labels.js blocks Save and populates banner
    const mockBanner = {
      hidden: true,
      innerHTML: "",
      textContent: "",
      children: [],
      setAttribute() {},
      removeAttribute() {},
      appendChild(child) {
        this.children.push(child);
      },
      querySelector() {
        return null;
      }
    };
    let preSaveBlocked = false;
    let preSaveErrorMsg = "";
    try {
      cmsLabels.handlePreSaveValidate(
        {
          entry: {
            collection: "products",
            slug: "test-salve",
            data: {
              id: "test-salve",
              name: "Test Salve",
              category: "salves",
              price: 18,
              image: "/assets/img/bad-upload.svg",
              ingredients: ["Shea butter"]
            }
          }
        },
        {
          context: SAMPLE_CONTEXT,
          banner: mockBanner,
          hash: "#/collections/products/entries/test-salve"
        }
      );
    } catch (err) {
      preSaveBlocked = true;
      preSaveErrorMsg = err.message;
    }
    assert.strictEqual(
      preSaveBlocked,
      true,
      "handlePreSaveValidate must block Save when an entry references a .svg image"
    );
    assert(
      preSaveErrorMsg.includes("Save blocked") && preSaveErrorMsg.includes("unsupported file type"),
      "Pre-save error must explain unsupported file type in plain English: " + preSaveErrorMsg
    );

    // Numeric-suffix .webp passes preSave cleanly
    let numericPreSavePassed = true;
    try {
      cmsLabels.handlePreSaveValidate(
        {
          entry: {
            collection: "products",
            slug: "test-salve",
            data: {
              id: "test-salve",
              name: "Test Salve",
              category: "salves",
              price: 18,
              image: "/assets/img/img-480.webp",
              ingredients: ["Shea butter"]
            }
          }
        },
        {
          context: SAMPLE_CONTEXT,
          banner: mockBanner,
          hash: "#/collections/products/entries/test-salve"
        }
      );
    } catch {
      numericPreSavePassed = false;
    }
    assert.strictEqual(
      numericPreSavePassed,
      true,
      "handlePreSaveValidate must allow numeric-suffix .webp paths like /assets/img/img-480.webp"
    );

    // Verify .github/workflows/cms-publish.yml lists all four allowed extensions in rejection message
    const cmsPublishSrc = fs.readFileSync(
      path.join(ROOT, ".github/workflows/cms-publish.yml"),
      "utf8"
    );
    assert(
      /assets\/img\)\s*\n\s*case "\$1" in \*\.jpg \| \*\.jpeg \| \*\.png \| \*\.webp\) return 0 ;; esac/.test(
        cmsPublishSrc
      ),
      "cms-publish.yml is_allowed_path must stay aligned on lowercase .jpg, .jpeg, .png, .webp directly under assets/img"
    );
    assert(
      cmsPublishSrc.includes("lowercase .jpg, .jpeg, .png, or .webp"),
      "cms-publish.yml rejection message must list all four allowed extensions (.jpg, .jpeg, .png, .webp)"
    );

    // Verify cms-publish.yml is_allowed_path() stays in parity with every singleton
    // and folder collection declared in admin/config.yml, while still blocking non-CMS files.
    const { spawnSync } = require("child_process");
    const allowFnMatch = cmsPublishSrc.match(/([ \t]*)is_allowed_path\(\)\s*\{[\s\S]*?\n\1\}/);
    assert(allowFnMatch, "cms-publish.yml must define is_allowed_path()");
    const allowFnScript = allowFnMatch[0] + '\nis_allowed_path "$1"';
    const checkAllowed = (candidatePath) => {
      const res = spawnSync("bash", ["-c", allowFnScript, "--", candidatePath], {
        encoding: "utf8"
      });
      return res.status === 0;
    };

    const configDoc = yaml.load(fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8"));
    const declaredSingletons = (configDoc.singletons || []).filter(
      (entry) => entry && typeof entry.file === "string" && entry.file.trim()
    );
    assert(
      declaredSingletons.length >= 7,
      "admin/config.yml must declare all expected singletons (found " +
        declaredSingletons.length +
        ")"
    );
    for (const singleton of declaredSingletons) {
      assert.strictEqual(
        checkAllowed(singleton.file),
        true,
        "cms-publish.yml is_allowed_path() must accept singleton " +
          singleton.name +
          " (" +
          singleton.file +
          ") declared in admin/config.yml"
      );
    }

    const declaredFolders = (configDoc.collections || []).filter(
      (entry) => entry && typeof entry.folder === "string" && entry.folder.trim()
    );
    assert(
      declaredFolders.length >= 2,
      "admin/config.yml must declare folder collections (found " + declaredFolders.length + ")"
    );
    for (const collection of declaredFolders) {
      const ext = collection.extension || collection.format || "json";
      const sampleFile = collection.folder.replace(/\/+$/, "") + "/sample-entry." + ext;
      const nestedFile = collection.folder.replace(/\/+$/, "") + "/nested/sample-entry." + ext;
      assert.strictEqual(
        checkAllowed(sampleFile),
        true,
        "cms-publish.yml is_allowed_path() must accept folder collection " +
          collection.name +
          " (" +
          sampleFile +
          ")"
      );
      assert.strictEqual(
        checkAllowed(nestedFile),
        false,
        "cms-publish.yml is_allowed_path() must reject nested path " + nestedFile
      );
    }

    for (const blockedPath of [
      "assets/data/products.json",
      "assets/data/locales/en.json",
      "assets/data/search-enrichment.json",
      "assets/data/wholesale.json.bak",
      "index.html"
    ]) {
      assert.strictEqual(
        checkAllowed(blockedPath),
        false,
        "cms-publish.yml is_allowed_path() must keep blocking non-CMS path " + blockedPath
      );
    }
  }
  console.log("✓ Unified media validation verified");
  // ---------------------------------------------------------------------------
  // SERP title length checks (product name/seoTitle, journal title/seoTitle, content journal.title)
  // ---------------------------------------------------------------------------
  console.log("--- Testing SERP title length validation rules ---");
  {
    assert.strictEqual(rules.SERP_TITLE_MAX, 60, "SERP_TITLE_MAX must be exported as 60");

    const exact60 = "Small-Batch Botanical Salve Crafted for Appalachian Evenings";
    const over60 = "Small-Batch Botanical Salve Crafted for Quiet Appalachian Evenings";
    assert.strictEqual(exact60.length, 60);
    assert(over60.length > 60);

    // 1. Products: short & exact 60 pass with 0 title issues
    const shortProd = rules.validateEntry(
      "products",
      {
        id: "test-salve",
        name: "Cedarwood Salve",
        price: 18,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(shortProd.valid, true, "Short product name passes");
    assert.strictEqual(
      shortProd.issues.filter((i) => i.ruleId.includes("title")).length,
      0,
      "Short product name emits no SERP title issues"
    );

    const exact60Prod = rules.validateEntry(
      "products",
      {
        id: "exact-salve",
        name: exact60,
        price: 18,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(exact60Prod.valid, true, "Exact 60-char product name passes");
    assert.strictEqual(
      exact60Prod.issues.filter((i) => i.ruleId.includes("title")).length,
      0,
      "Exact 60-char product name emits no SERP title issues"
    );

    // Over-60 product name with blank seoTitle -> warning (non-blocking)
    const longProd = rules.validateEntry(
      "products",
      {
        id: "long-salve",
        name: over60,
        seoTitle: "",
        price: 18,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(
      longProd.valid,
      true,
      "Over-60 product name without seoTitle does not block"
    );
    assert.strictEqual(longProd.errors.length, 0);
    assert(
      longProd.warnings.some(
        (w) => w.ruleId === "product-title-serp-length" && w.fieldPath === "name"
      ),
      "Over-60 product name without seoTitle emits product-title-serp-length warning"
    );

    // Over-60 product name with valid <=60 seoTitle -> 0 title issues
    const longProdWithSeo = rules.validateEntry(
      "products",
      {
        id: "long-salve-seo",
        name: over60,
        seoTitle: exact60,
        price: 18,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(longProdWithSeo.valid, true);
    assert.strictEqual(
      longProdWithSeo.issues.filter((i) => i.ruleId.includes("title")).length,
      0,
      "Valid <=60 seoTitle suppresses primary title warning on product"
    );

    // Over-60 product seoTitle -> blocking error
    const longProdSeoErr = rules.validateEntry(
      "products",
      {
        id: "long-seo-salve",
        name: "Short Salve",
        seoTitle: over60,
        price: 18,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(longProdSeoErr.valid, false, "Over-60 product seoTitle must block save");
    assert(
      longProdSeoErr.errors.some(
        (e) => e.ruleId === "product-seo-title-too-long" && e.fieldPath === "seoTitle"
      ),
      "Over-60 product seoTitle emits product-seo-title-too-long error"
    );

    // 2. Journal posts: exact 60 passes, over-60 primary warns, valid seoTitle suppresses, over-60 seoTitle errors
    const exact60Post = rules.validateEntry(
      "journal",
      { id: "exact-post", title: exact60 },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(exact60Post.valid, true);
    assert.strictEqual(exact60Post.issues.length, 0, "Exact 60-char journal post title passes");

    const longPost = rules.validateEntry(
      "journal",
      { id: "long-post", title: over60 },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(
      longPost.valid,
      true,
      "Over-60 journal post title is a non-blocking warning"
    );
    assert.strictEqual(longPost.errors.length, 0);
    assert(
      longPost.warnings.some(
        (w) => w.ruleId === "journal-title-serp-length" && w.fieldPath === "title"
      ),
      "Over-60 journal post title emits journal-title-serp-length warning"
    );

    const longPostWithSeo = rules.validateEntry(
      "journal",
      { id: "long-post-seo", title: over60, seoTitle: exact60 },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(longPostWithSeo.valid, true);
    assert.strictEqual(
      longPostWithSeo.issues.length,
      0,
      "Valid <=60 seoTitle suppresses primary title warning on journal post"
    );

    const longPostSeoErr = rules.validateEntry(
      "journal",
      { id: "long-post-seo-err", title: over60, seoTitle: over60 },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(longPostSeoErr.valid, false, "Over-60 journal seoTitle must block save");
    assert(
      longPostSeoErr.errors.some(
        (e) => e.ruleId === "journal-seo-title-too-long" && e.fieldPath === "seoTitle"
      ),
      "Over-60 journal seoTitle emits journal-seo-title-too-long error"
    );
    assert.strictEqual(
      longPostSeoErr.warnings.filter((w) => w.ruleId === "journal-title-serp-length").length,
      0,
      "When seoTitle is populated, primary title warning is not emitted alongside seoTitle error"
    );

    // 3. Content singleton journal.title: exact 60 passes, over-60 warns
    const exact60Content = rules.validateEntry("content", { journal: { title: exact60 } });
    assert.strictEqual(exact60Content.valid, true);
    assert.strictEqual(exact60Content.issues.length, 0, "Exact 60-char journal.title passes");

    const longContent = rules.validateEntry("content", { journal: { title: over60 } });
    assert.strictEqual(longContent.valid, true, "Over-60 journal.title is a non-blocking warning");
    assert.strictEqual(longContent.errors.length, 0);
    assert(
      longContent.warnings.some(
        (w) => w.ruleId === "content-journal-title-serp-length" && w.fieldPath === "journal.title"
      ),
      "Over-60 journal.title emits content-journal-title-serp-length warning"
    );
  }
  console.log("✓ SERP title length validation rules verified");

  // --- 22. Build-Your-Own Box (shop.customBox) validation ---
  console.log("--- 22. Build-Your-Own Box (shop.customBox) validation ---");
  {
    assert.strictEqual(
      typeof rules.validateCustomBox,
      "function",
      "CmsValidationRules must export validateCustomBox"
    );
    assert.strictEqual(
      typeof rules.isCustomBoxEligibleProduct,
      "function",
      "CmsValidationRules must export isCustomBoxEligibleProduct"
    );
    assert.strictEqual(
      typeof rules.countEligibleCustomBoxProducts,
      "function",
      "CmsValidationRules must export countEligibleCustomBoxProducts"
    );

    const sampleCats = ["salves", "body", "soaks", "potions", "ritual", "apparel", "gift-cards"];
    const sampleProducts = [
      { id: "p-salve-1", category: "salves", inStock: true, stock: 5 },
      {
        id: "p-body-1",
        category: "body",
        inStock: true,
        variants: {
          name: "Scent",
          options: [
            { label: "Cedar", priceDelta: 0, soldOut: true },
            { label: "Clove", priceDelta: 2, soldOut: false }
          ]
        }
      },
      { id: "p-soak-1", category: "soaks", inStock: true },
      { id: "p-soldout", category: "salves", inStock: false },
      { id: "p-zero-stock", category: "salves", inStock: true, stock: 0 },
      { id: "p-coming", category: "salves", inStock: true, comingSoon: true },
      { id: "p-draft", category: "salves", inStock: true, draft: true },
      {
        id: "p-all-variants-out",
        category: "salves",
        inStock: true,
        variants: {
          name: "Size",
          options: [{ label: "2 oz", soldOut: true }]
        }
      },
      { id: "yallternative-gift-card", category: "salves", inStock: true },
      { id: "p-tee", category: "apparel", inStock: true }
    ];

    const validBox = {
      minItems: 3,
      maxItems: 5,
      discountPercent: 10,
      eligibleCategories: ["salves", "body", "soaks", "potions", "ritual"]
    };

    assert.strictEqual(
      rules.countEligibleCustomBoxProducts(sampleProducts, validBox),
      3,
      "countEligibleCustomBoxProducts counts only sellable eligible products (including open upgraded variants)"
    );
    assert.strictEqual(
      rules.validateCustomBox(validBox, sampleCats, sampleProducts).length,
      0,
      "Valid customBox with 3 eligible products passes with zero issues"
    );

    // Inverted minItems > maxItems via validateEntry("storeConfig", ...)
    const invertedResult = rules.validateEntry(
      "storeConfig",
      {
        categories: sampleCats.map((id) => ({ id, label: id })),
        shop: {
          customBox: {
            minItems: 6,
            maxItems: 4,
            discountPercent: 10,
            eligibleCategories: ["salves", "body", "soaks"]
          }
        }
      },
      { products: sampleProducts }
    );
    assert.strictEqual(
      invertedResult.valid,
      false,
      "Saving storeConfig with minItems: 6 and maxItems: 4 must fail validation"
    );
    const invErr = invertedResult.errors.find((e) => e.ruleId === "custom-box-range-inverted");
    assert(invErr, "Inverted range emits custom-box-range-inverted blocking error");
    assert(
      /Minimum items in a box/i.test(invErr.message) &&
        /Maximum items in a box/i.test(invErr.message) &&
        !/minItems|maxItems/.test(invErr.message),
      "Inverted range message uses plain-language CMS labels without raw JSON keys"
    );

    // Out-of-bounds min/max/discount & non-integer limits
    const boundsIssues = rules.validateCustomBox(
      {
        minItems: 1,
        maxItems: 21,
        discountPercent: 95,
        eligibleCategories: ["salves"]
      },
      sampleCats,
      sampleProducts
    );
    assert(boundsIssues.some((i) => i.ruleId === "custom-box-min-items" && i.severity === "error"));
    assert(boundsIssues.some((i) => i.ruleId === "custom-box-max-items" && i.severity === "error"));
    assert(
      boundsIssues.some((i) => i.ruleId === "custom-box-discount-percent" && i.severity === "error")
    );

    const floatIssues = rules.validateCustomBox(
      {
        minItems: 2.5,
        maxItems: 4.5,
        discountPercent: -1,
        eligibleCategories: ["salves"]
      },
      sampleCats,
      sampleProducts
    );
    assert(floatIssues.some((i) => i.ruleId === "custom-box-min-items" && i.severity === "error"));
    assert(floatIssues.some((i) => i.ruleId === "custom-box-max-items" && i.severity === "error"));
    assert(
      floatIssues.some((i) => i.ruleId === "custom-box-discount-percent" && i.severity === "error")
    );

    // Unknown category ID
    const unknownCatResult = rules.validateEntry(
      "storeConfig",
      {
        categories: sampleCats.map((id) => ({ id, label: id })),
        shop: {
          customBox: {
            minItems: 2,
            maxItems: 4,
            discountPercent: 10,
            eligibleCategories: ["salves", "body", "ghost-category"]
          }
        }
      },
      { products: sampleProducts }
    );
    assert.strictEqual(unknownCatResult.valid, false, "Unknown category ID must block save");
    assert(
      unknownCatResult.errors.some(
        (e) => e.ruleId === "custom-box-unknown-category" && e.message.includes("ghost-category")
      ),
      "Unknown category emits custom-box-unknown-category error naming the invalid ID"
    );

    // Insufficient eligible products when live product data is available
    const narrowResult = rules.validateEntry(
      "storeConfig",
      {
        categories: sampleCats.map((id) => ({ id, label: id })),
        shop: {
          customBox: {
            minItems: 3,
            maxItems: 5,
            discountPercent: 10,
            eligibleCategories: ["salves"]
          }
        }
      },
      { products: sampleProducts }
    );
    assert.strictEqual(
      narrowResult.valid,
      false,
      "Fewer than minItems sellable eligible products must block save when live products exist"
    );
    assert(
      narrowResult.errors.some((e) => e.ruleId === "custom-box-insufficient-products"),
      "Insufficient eligible pool emits custom-box-insufficient-products error"
    );

    // Non-blocking warning when live product data is unavailable
    const offlineResult = rules.validateEntry(
      "storeConfig",
      {
        categories: sampleCats.map((id) => ({ id, label: id })),
        shop: {
          customBox: {
            minItems: 3,
            maxItems: 5,
            discountPercent: 10,
            eligibleCategories: ["salves"]
          }
        }
      },
      { products: [], liveDataUnavailable: true }
    );
    assert.strictEqual(
      offlineResult.valid,
      true,
      "Unavailable live product data must emit a non-blocking warning instead of blocking save"
    );
    assert(
      offlineResult.warnings.some((w) => w.ruleId === "custom-box-eligible-pool-unverified"),
      "Unavailable live product data emits custom-box-eligible-pool-unverified warning"
    );

    // Production catalog-config.json must pass with zero warnings or errors
    const prodConfig = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/catalog-config.json"), "utf8")
    );
    const prodCatalog = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
    );
    const prodCatIds = (prodConfig.categories || []).map((c) => c && c.id).filter(Boolean);
    const prodBoxIssues = rules.validateCustomBox(
      prodConfig.shop && prodConfig.shop.customBox,
      prodCatIds,
      prodCatalog.products || []
    );
    assert.strictEqual(
      prodBoxIssues.length,
      0,
      "Production catalog-config.json customBox must pass with zero issues"
    );
  }
  console.log("✓ Build-Your-Own Box validation rules verified");

  // ---------------------------------------------------------------------------
  // SERP 155-char blurb limits & cross-entry SERP uniqueness
  // ---------------------------------------------------------------------------
  console.log("--- Testing SERP 155-char blurb limits and cross-entry uniqueness ---");
  {
    const siteMeta = require("./lib/site-metadata.js");
    assert.strictEqual(rules.SERP_DESC_MAX, 155, "SERP_DESC_MAX must be exported as 155");

    // 1. Parity with scripts/lib/site-metadata.js#truncateForMeta
    const longSample =
      "Small-batch botanical salve crafted in the Appalachian foothills with raw shea butter, cold-pressed olive oil, lavender, chamomile, beeswax, and soothing magnesium for evening rest.";
    assert.strictEqual(
      rules.truncateForMeta(longSample, 155),
      siteMeta.truncateForMeta(longSample, 155),
      "truncateForMeta in cms-validation-rules.js must match scripts/lib/site-metadata.js"
    );
    assert(rules.truncateForMeta(longSample, 155).length <= 155);

    // 2. resolveSerpTitle mirrors build-site-data.js#pdpPageTitle
    assert.strictEqual(
      rules.resolveSerpTitle("Sleep Salve", ""),
      "Sleep Salve | Y'allternative Living"
    );
    assert.strictEqual(
      rules.resolveSerpTitle("Y'allternative Gift Card", ""),
      "Y'allternative Gift Card"
    );
    assert.strictEqual(
      rules.resolveSerpTitle("Sleep Salve", "Custom Tab | Brand"),
      "Custom Tab | Brand"
    );

    // 3. Explicit product description & journal seoDescription <= 155 pass; > 155 block
    const exact155 = "A".repeat(155);
    const over155 = "A".repeat(156);

    const exactProdDesc = rules.validateEntry(
      "products",
      {
        id: "exact-desc-prod",
        name: "Exact Desc Salve",
        description: exact155,
        price: 18,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(exactProdDesc.valid, true, "Exact 155-char product description must pass");

    const overProdDesc = rules.validateEntry(
      "products",
      {
        id: "over-desc-prod",
        name: "Over Desc Salve",
        description: over155,
        price: 18,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(overProdDesc.valid, false, "Over-155 product description must block save");
    assert(
      overProdDesc.errors.some(
        (e) => e.ruleId === "product-serp-description-too-long" && e.fieldPath === "description"
      ),
      "Over-155 product description emits product-serp-description-too-long error"
    );

    const overJournalDesc = rules.validateEntry(
      "journal",
      {
        id: "over-desc-post",
        title: "Over Desc Journal Post",
        seoDescription: over155
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(
      overJournalDesc.valid,
      false,
      "Over-155 journal seoDescription must block save"
    );
    assert(
      overJournalDesc.errors.some(
        (e) => e.ruleId === "journal-serp-description-too-long" && e.fieldPath === "seoDescription"
      ),
      "Over-155 journal seoDescription emits journal-serp-description-too-long error"
    );

    // 4. Fallback product blurb & journal excerpt/summary > 155 emit non-blocking warnings
    const longFallbackProd = rules.validateEntry(
      "products",
      {
        id: "long-blurb-prod",
        name: "Long Blurb Salve",
        blurb: longSample,
        price: 18,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(
      longFallbackProd.valid,
      true,
      "Over-155 fallback product blurb must warn without blocking"
    );
    assert(
      longFallbackProd.warnings.some(
        (w) => w.ruleId === "product-blurb-serp-length" && w.fieldPath === "blurb"
      ),
      "Over-155 fallback product blurb emits product-blurb-serp-length warning"
    );

    const suppressedFallbackProd = rules.validateEntry(
      "products",
      {
        id: "long-blurb-with-desc",
        name: "Suppressed Blurb Salve",
        blurb: longSample,
        description: "Short custom search blurb for this salve.",
        price: 18,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(suppressedFallbackProd.valid, true);
    assert.strictEqual(
      suppressedFallbackProd.warnings.filter((w) => w.ruleId === "product-blurb-serp-length")
        .length,
      0,
      "Explicit <=155 product description suppresses fallback blurb warning"
    );

    const longFallbackJournal = rules.validateEntry(
      "journal",
      {
        id: "long-excerpt-post",
        title: "Long Excerpt Post",
        excerpt: longSample
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(
      longFallbackJournal.valid,
      true,
      "Over-155 fallback journal excerpt must warn without blocking"
    );
    assert(
      longFallbackJournal.warnings.some(
        (w) => w.ruleId === "journal-excerpt-serp-length" && w.fieldPath === "excerpt"
      ),
      "Over-155 fallback journal excerpt emits journal-excerpt-serp-length warning"
    );

    const longSummaryJournal = rules.validateEntry(
      "journal",
      {
        id: "long-summary-post",
        title: "Long Summary Post",
        summary: longSample
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(longSummaryJournal.valid, true);
    assert(
      longSummaryJournal.warnings.some(
        (w) => w.ruleId === "journal-excerpt-serp-length" && w.fieldPath === "summary"
      ),
      "Over-155 fallback journal summary emits journal-excerpt-serp-length warning"
    );

    // 5. Cross-entry SERP uniqueness (product vs product, journal vs journal, product vs journal)
    const sharedPrefix =
      "Whipped small-batch botanical salve crafted in the Appalachian foothills with raw shea butter, cold-pressed olive oil, lavender, chamomile, beeswax, and soothing cedarwood";
    const serpCtx = {
      products: [
        {
          id: "sleep-salve",
          name: "Sleep Salve",
          blurb: sharedPrefix + " for bedtime rituals.",
          price: 20,
          category: "salves"
        },
        {
          id: "draft-salve",
          name: "Draft Only Salve",
          blurb: "Draft only blurb text.",
          draft: true,
          price: 20,
          category: "salves"
        }
      ],
      productsById: {
        "sleep-salve": {
          id: "sleep-salve",
          name: "Sleep Salve",
          blurb: sharedPrefix + " for bedtime rituals.",
          price: 20,
          category: "salves"
        }
      },
      journalPosts: [
        {
          id: "bedtime-ritual-notes",
          title: "Bedtime Ritual Notes",
          seoTitle: "",
          seoDescription: "",
          excerpt: "Quiet evening routines with botanical salves and warm tea.",
          summary: ""
        }
      ]
    };

    // Duplicate title: product vs product
    const dupProdTitle = rules.validateEntry(
      "products",
      {
        id: "sleep-salve-copy",
        name: "Sleep Salve",
        blurb: "Unique short product blurb.",
        price: 20,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      serpCtx
    );
    assert.strictEqual(dupProdTitle.valid, false, "Duplicate product title must block save");
    const dupProdTitleErr = dupProdTitle.errors.find(
      (e) => e.ruleId === "product-serp-title-duplicate"
    );
    assert(dupProdTitleErr, "Must emit product-serp-title-duplicate error");
    assert(
      dupProdTitleErr.message.includes("Sleep Salve") &&
        dupProdTitleErr.message.includes("sleep-salve"),
      "Error message must name conflicting product"
    );

    // Duplicate truncated description: two blurbs > 155 sharing the same opening 155 chars
    const dupTruncDesc = rules.validateEntry(
      "products",
      {
        id: "cedar-salve",
        name: "Cedar Salve",
        blurb: sharedPrefix + " for trail recovery.",
        price: 20,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      serpCtx
    );
    assert.strictEqual(
      dupTruncDesc.valid,
      false,
      "Duplicate 155-char truncated description must block save"
    );
    const dupDescErr = dupTruncDesc.errors.find(
      (e) => e.ruleId === "product-serp-description-duplicate"
    );
    assert(dupDescErr, "Must emit product-serp-description-duplicate error");
    assert(
      dupDescErr.message.includes("Sleep Salve") && dupDescErr.fix.includes("Sleep Salve"),
      "Duplicate description error and fix text must name conflicting entry"
    );

    // Cross-collection collision: journal post colliding with product title & description
    const journalVsProduct = rules.validateEntry(
      "journal",
      {
        id: "sleep-salve",
        title: "Sleep Salve",
        seoDescription: rules.truncateForMeta(sharedPrefix + " for bedtime rituals.", 155)
      },
      serpCtx
    );
    assert.strictEqual(
      journalVsProduct.valid,
      false,
      "Journal post sharing product SERP title/description must block even with same slug"
    );
    assert(
      journalVsProduct.errors.some((e) => e.ruleId === "journal-serp-title-duplicate"),
      "Journal post emits journal-serp-title-duplicate against product"
    );
    assert(
      journalVsProduct.errors.some((e) => e.ruleId === "journal-serp-description-duplicate"),
      "Journal post emits journal-serp-description-duplicate against product"
    );

    // Cross-collection collision: product colliding with journal post
    const productVsJournal = rules.validateEntry(
      "products",
      {
        id: "bedtime-kit",
        name: "Bedtime Ritual Notes",
        description: "Quiet evening routines with botanical salves and warm tea.",
        price: 22,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      serpCtx
    );
    assert.strictEqual(
      productVsJournal.valid,
      false,
      "Product colliding with journal post SERP title/description must block"
    );
    assert(
      productVsJournal.errors.some(
        (e) =>
          e.ruleId === "product-serp-title-duplicate" && e.message.includes("Bedtime Ritual Notes")
      ),
      "Product title collision names conflicting journal post"
    );
    assert(
      productVsJournal.errors.some(
        (e) =>
          e.ruleId === "product-serp-description-duplicate" &&
          e.message.includes("Bedtime Ritual Notes")
      ),
      "Product description collision names conflicting journal post"
    );

    // Self-edit bypass: editing existing product or journal post with same id must NOT collide with itself
    const selfProductEdit = rules.validateEntry(
      "products",
      {
        id: "sleep-salve",
        name: "Sleep Salve",
        blurb: sharedPrefix + " for bedtime rituals.",
        price: 20,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      serpCtx
    );
    assert.strictEqual(
      selfProductEdit.valid,
      true,
      "Editing existing product must skip self-match"
    );

    const selfJournalEdit = rules.validateEntry(
      "journal",
      {
        id: "bedtime-ritual-notes",
        title: "Bedtime Ritual Notes",
        excerpt: "Quiet evening routines with botanical salves and warm tea."
      },
      serpCtx
    );
    assert.strictEqual(
      selfJournalEdit.valid,
      true,
      "Editing existing journal post must skip self-match"
    );

    // Draft bypass: draft entry skips duplicate checks, and draft siblings are ignored
    const draftDupProd = rules.validateEntry(
      "products",
      {
        id: "sleep-salve-draft-copy",
        name: "Sleep Salve",
        blurb: sharedPrefix + " for bedtime rituals.",
        draft: true,
        price: 20,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      serpCtx
    );
    assert.strictEqual(draftDupProd.valid, true, "Draft product must bypass duplicate SERP checks");

    const draftDupJournal = rules.validateEntry(
      "journal",
      {
        id: "bedtime-draft-copy",
        title: "Bedtime Ritual Notes",
        excerpt: "Quiet evening routines with botanical salves and warm tea.",
        draft: true
      },
      serpCtx
    );
    assert.strictEqual(
      draftDupJournal.valid,
      true,
      "Draft journal post must bypass duplicate SERP checks"
    );

    const vsDraftSibling = rules.validateEntry(
      "products",
      {
        id: "live-salve-new",
        name: "Draft Only Salve",
        blurb: "Draft only blurb text.",
        price: 20,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      serpCtx
    );
    assert.strictEqual(
      vsDraftSibling.valid,
      true,
      "Live entry must not collide with a draft sibling in context"
    );

    // liveDataUnavailable bypass: do not false-block when sibling data is unavailable
    const offlineDup = rules.validateEntry(
      "products",
      {
        id: "offline-copy",
        name: "Sleep Salve",
        blurb: sharedPrefix + " for bedtime rituals.",
        price: 20,
        category: "salves",
        ingredients: ["Olive oil", "Beeswax"]
      },
      Object.assign({}, serpCtx, { liveDataUnavailable: true })
    );
    assert.strictEqual(
      offlineDup.valid,
      true,
      "liveDataUnavailable: true must skip duplicate SERP checks"
    );

    // 6. admin/config.yml enforces maxlength: 155 on product description and journal seoDescription
    const configYml = fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8");
    assert(
      /name:\s*description[\s\S]{0,220}maxlength:\s*155/.test(configYml),
      "admin/config.yml product description must set maxlength: 155"
    );
    assert(
      /name:\s*seoDescription[\s\S]{0,220}maxlength:\s*155/.test(configYml),
      "admin/config.yml journal seoDescription must set maxlength: 155"
    );

    // 7. assets/data/journal-refs.json exports seoTitle, seoDescription, excerpt, and summary
    const journalRefs = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/journal-refs.json"), "utf8")
    );
    assert(
      Array.isArray(journalRefs.posts) && journalRefs.posts.length > 0,
      "journal-refs.json must contain published journal posts"
    );
    for (const jp of journalRefs.posts) {
      for (const field of ["seoTitle", "seoDescription", "excerpt", "summary"]) {
        assert.strictEqual(
          typeof jp[field],
          "string",
          `journal-refs.json post "${jp.id}" must export string field "${field}"`
        );
      }
    }
  }
  console.log("✓ SERP 155-char blurb limits and cross-entry uniqueness verified");

  // ---------------------------------------------------------------------------
  // 23. Store FAQ structure, whitespace, and duplicate validation
  // ---------------------------------------------------------------------------
  console.log("--- 23. Store FAQ structure, whitespace, and duplicate validation ---");
  {
    assert.strictEqual(
      typeof rules.validateStoreFaq,
      "function",
      "validateStoreFaq must be exported on CmsValidationRules"
    );

    // Non-array / omitted faq returns 0 issues cleanly (partial fixtures)
    assert.deepStrictEqual(
      rules.validateStoreFaq(undefined),
      [],
      "Omitted faq must return zero issues"
    );
    assert.deepStrictEqual(rules.validateStoreFaq(null), [], "Null faq must return zero issues");
    const partialStoreRes = rules.validateEntry("storeConfig", { sales: [] }, {});
    assert.strictEqual(
      partialStoreRes.valid,
      true,
      "Partial storeConfig fixture omitting faq must pass validation"
    );

    // Valid FAQ entries pass directly and via validateEntry("storeConfig", ...)
    const validFaqs = [
      {
        category: "Shipping & Markets",
        question: "Where do you ship from?",
        answer: "Landrum, SC. Most orders ship in 1-3 business days."
      },
      {
        category: "Returns & Orders",
        question: "What is your return policy?",
        answer: "Unopened items can be exchanged within 14 days."
      }
    ];
    assert.deepStrictEqual(
      rules.validateStoreFaq(validFaqs),
      [],
      "Valid FAQ entries must return zero issues"
    );
    const validStoreFaqRes = rules.validateEntry("storeConfig", { faq: validFaqs }, {});
    assert.strictEqual(
      validStoreFaqRes.valid,
      true,
      "storeConfig with valid FAQ entries must pass validateEntry"
    );

    // Production catalog-config.json FAQs must pass with zero issues
    const liveCatalogConfig = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/catalog-config.json"), "utf8")
    );
    assert.deepStrictEqual(
      rules.validateStoreFaq(liveCatalogConfig.faq),
      [],
      "Production catalog-config.json FAQs must pass validateStoreFaq with zero issues"
    );

    // Empty faq array blocks save with fieldPath "faq"
    const emptyFaqRes = rules.validateEntry("storeConfig", { faq: [] }, {});
    assert.strictEqual(emptyFaqRes.valid, false, "Empty faq array must block save");
    assert.strictEqual(emptyFaqRes.errors.length, 1, "Empty faq array must emit one error");
    assert.strictEqual(emptyFaqRes.errors[0].ruleId, "store-faq-empty");
    assert.strictEqual(emptyFaqRes.errors[0].severity, "error");
    assert.strictEqual(emptyFaqRes.errors[0].fieldPath, "faq");

    // Blank / whitespace-only questions and answers block save without duplicate noise
    const blankFaqRes = rules.validateEntry(
      "storeConfig",
      {
        faq: [
          { question: "", answer: "   \n\t  " },
          { question: "   ", answer: "Valid answer" },
          { question: "Valid question?", answer: "" }
        ]
      },
      {}
    );
    assert.strictEqual(
      blankFaqRes.valid,
      false,
      "Blank or whitespace-only FAQ questions/answers must block save"
    );
    assert(
      blankFaqRes.errors.some(
        (e) => e.ruleId === "store-faq-question-required" && e.fieldPath === "faq.0.question"
      ),
      "Empty question at index 0 must report store-faq-question-required on faq.0.question"
    );
    assert(
      blankFaqRes.errors.some(
        (e) => e.ruleId === "store-faq-answer-required" && e.fieldPath === "faq.0.answer"
      ),
      "Whitespace-only answer at index 0 must report store-faq-answer-required on faq.0.answer"
    );
    assert(
      blankFaqRes.errors.some(
        (e) => e.ruleId === "store-faq-question-required" && e.fieldPath === "faq.1.question"
      ),
      "Whitespace-only question at index 1 must report store-faq-question-required on faq.1.question"
    );
    assert(
      blankFaqRes.errors.some(
        (e) => e.ruleId === "store-faq-answer-required" && e.fieldPath === "faq.2.answer"
      ),
      "Empty answer at index 2 must report store-faq-answer-required on faq.2.answer"
    );
    assert(
      !blankFaqRes.errors.some((e) => e.ruleId === "store-faq-duplicate-question"),
      "Multiple blank questions must NOT emit redundant duplicate-question errors"
    );
    assert(
      !blankFaqRes.errors.some((e) => e.ruleId === "store-faq-question-whitespace"),
      "Whitespace-only question must NOT emit redundant leading/trailing-whitespace error"
    );

    // Leading or trailing whitespace on question blocks save
    const paddedFaqRes = rules.validateEntry(
      "storeConfig",
      {
        faq: [
          { question: " Where do you ship from?", answer: "Landrum, SC." },
          { question: "Do you offer local pickup?  ", answer: "Yes, at upcoming markets." }
        ]
      },
      {}
    );
    assert.strictEqual(paddedFaqRes.valid, false, "Padded FAQ questions must block save");
    assert(
      paddedFaqRes.errors.some(
        (e) => e.ruleId === "store-faq-question-whitespace" && e.fieldPath === "faq.0.question"
      ),
      "Leading space on question must report store-faq-question-whitespace on faq.0.question"
    );
    assert(
      paddedFaqRes.errors.some(
        (e) => e.ruleId === "store-faq-question-whitespace" && e.fieldPath === "faq.1.question"
      ),
      "Trailing space on question must report store-faq-question-whitespace on faq.1.question"
    );

    // Exact and case-variant duplicate questions block save
    const dupFaqRes = rules.validateEntry(
      "storeConfig",
      {
        faq: [
          { question: "Where do you ship from?", answer: "Landrum, SC." },
          { question: "Where do you ship from?", answer: "Still Landrum, SC." },
          { question: "where do you ship from?", answer: "Case-variant duplicate." },
          { question: "  WHERE DO YOU SHIP FROM? ", answer: "Padded case-variant duplicate." }
        ]
      },
      {}
    );
    assert.strictEqual(dupFaqRes.valid, false, "Duplicate FAQ questions must block save");
    assert(
      dupFaqRes.errors.some(
        (e) => e.ruleId === "store-faq-duplicate-question" && e.fieldPath === "faq.1.question"
      ),
      "Exact duplicate question must report store-faq-duplicate-question on faq.1.question"
    );
    assert(
      dupFaqRes.errors.some(
        (e) => e.ruleId === "store-faq-duplicate-question" && e.fieldPath === "faq.2.question"
      ),
      "Case-variant duplicate question must report store-faq-duplicate-question on faq.2.question"
    );
    assert(
      dupFaqRes.errors.some(
        (e) => e.ruleId === "store-faq-duplicate-question" && e.fieldPath === "faq.3.question"
      ),
      "Padded case-variant duplicate must report store-faq-duplicate-question on faq.3.question"
    );
    assert(
      dupFaqRes.errors.some(
        (e) => e.ruleId === "store-faq-question-whitespace" && e.fieldPath === "faq.3.question"
      ),
      "Padded duplicate must also report store-faq-question-whitespace on faq.3.question"
    );
  }
  console.log("✓ Store FAQ structure, whitespace, and duplicate validation verified");

  // ---------------------------------------------------------------------------
  // 24. Plain-language value formatting & human-readable CMS field labels
  // ---------------------------------------------------------------------------
  console.log("--- 24. Plain-language validation copy & human-readable CMS labels ---");
  {
    // formatDisplayValue covers null, undefined, blank strings, numbers, strings, booleans, arrays, objects
    assert.strictEqual(rules.formatDisplayValue(null), "blank", "null formats as blank");
    assert.strictEqual(rules.formatDisplayValue(undefined), "blank", "undefined formats as blank");
    assert.strictEqual(rules.formatDisplayValue(""), "blank", "empty string formats as blank");
    assert.strictEqual(rules.formatDisplayValue("   "), "blank", "whitespace formats as blank");
    assert.strictEqual(rules.formatDisplayValue(0), "0", "0 formats cleanly");
    assert.strictEqual(rules.formatDisplayValue(-5), "-5", "negative number formats cleanly");
    assert.strictEqual(rules.formatDisplayValue(NaN), "not a number", "NaN formats cleanly");
    assert.strictEqual(
      rules.formatDisplayValue("http://example.com"),
      '"http://example.com"',
      "non-empty string formats cleanly with quotes"
    );
    assert.strictEqual(rules.formatDisplayValue([]), "blank", "empty array formats as blank");
    assert.strictEqual(
      rules.formatDisplayValue(["a"]),
      "a list",
      "non-empty array formats cleanly"
    );
    assert.strictEqual(
      rules.formatDisplayValue({}),
      "an unexpected value",
      "object formats cleanly"
    );

    // Zero JSON.stringify calls remain in admin/cms-validation-rules.js
    const rulesSource = fs.readFileSync(path.join(ROOT, "admin/cms-validation-rules.js"), "utf8");
    assert(
      !rulesSource.includes("JSON.stringify"),
      "admin/cms-validation-rules.js must not use JSON.stringify in user-facing validation copy"
    );

    // Blank product price reads "(currently blank)" instead of "(currently null)"
    const blankPriceIssues = rules.validateProductPrice({ id: "test-salve", price: null });
    assert.strictEqual(blankPriceIssues.length, 1, "Blank product price emits 1 issue");
    assert(
      blankPriceIssues[0].message.includes("currently blank") &&
        !blankPriceIssues[0].message.includes("null"),
      "Blank product price message must read 'currently blank' without 'null': " +
        blankPriceIssues[0].message
    );

    // Blank sale price reads "(currently blank)"
    const blankSaleIssues = rules.validateProductSale({
      id: "test-salve",
      price: 16,
      sale: { price: null, label: "Spring Sale" }
    });
    const salePriceIssue = blankSaleIssues.find((i) => i.ruleId === "product-sale-price");
    assert(salePriceIssue, "Blank sale price emits product-sale-price");
    assert(
      salePriceIssue.message.includes("currently blank") &&
        !salePriceIssue.message.includes("null"),
      "Blank sale price message must read 'currently blank': " + salePriceIssue.message
    );

    // Invalid social link formats cleanly
    const badSocialIssues = rules.validateSiteSocial({ instagram: "http://instagram.com/test" });
    assert.strictEqual(badSocialIssues.length, 1, "Invalid social link emits 1 issue");
    assert(
      badSocialIssues[0].message.includes('currently "http://instagram.com/test"'),
      "Invalid social link formats value cleanly: " + badSocialIssues[0].message
    );

    // pairsWith, ritualTitle, estimatedBatchDate, and qualifyingVariant use CMS field labels
    const pairSelfIssues = rules.validatePairsWithProduct(
      { id: "sleep-salve", pairsWith: ["sleep-salve"] },
      SAMPLE_CONTEXT
    );
    assert(
      pairSelfIssues.length === 1 &&
        pairSelfIssues[0].message.includes("Pairs well with") &&
        !pairSelfIssues[0].message.includes("pairsWith"),
      "Self-pairing message must use 'Pairs well with' instead of 'pairsWith': " +
        (pairSelfIssues[0] && pairSelfIssues[0].message)
    );

    const badRitualIssues = rules.validatePairsWithProduct(
      { id: "sleep-salve", ritualTitle: "   " },
      SAMPLE_CONTEXT
    );
    assert(
      badRitualIssues.length === 1 &&
        badRitualIssues[0].message.includes("Ritual section headline") &&
        !badRitualIssues[0].message.includes("ritualTitle"),
      "Ritual title message must use 'Ritual section headline' instead of 'ritualTitle': " +
        (badRitualIssues[0] && badRitualIssues[0].message)
    );

    const badBatchIssues = rules.validateProductEstimatedBatchDate({
      id: "sleep-salve",
      estimatedBatchDate: "   "
    });
    assert(
      badBatchIssues.length === 1 &&
        badBatchIssues[0].message.includes("Expected launch or restock") &&
        !badBatchIssues[0].message.includes("estimatedBatchDate"),
      "Batch date message must use 'Expected launch or restock' instead of 'estimatedBatchDate': " +
        (badBatchIssues[0] && badBatchIssues[0].message)
    );

    const badQvIssues = rules.validateVolumePricing(
      [
        {
          id: "salve-deal",
          name: "Salve 3-Pack",
          category: "salves",
          minQuantity: 3,
          unitPrice: 12,
          qualifyingVariant: "2oz | bad"
        }
      ],
      ["salves"],
      []
    );
    const qvCharsIssue = badQvIssues.find((i) => i.ruleId === "volume-pricing-variant-chars");
    const qvOzIssue = badQvIssues.find((i) => i.ruleId === "volume-pricing-variant-oz");
    assert(qvCharsIssue && qvOzIssue, "Malformed qualifyingVariant emits both rules");
    assert(
      qvCharsIssue.message.includes("Qualifying variant") &&
        !qvCharsIssue.message.includes("qualifyingVariant"),
      "Forbidden chars message must use 'Qualifying variant': " + qvCharsIssue.message
    );
    assert(
      qvOzIssue.message.includes("Qualifying variant") &&
        !qvOzIssue.message.includes("qualifyingVariant") &&
        qvOzIssue.message.includes('currently "2oz | bad"'),
      "Malformed oz message must use 'Qualifying variant' and plain-language value: " +
        qvOzIssue.message
    );

    // Workshop ticketing messages format invalid values cleanly
    const badWorkshopIssues = rules.validateWorkshopTicketing({
      workshops: [
        { name: "Salve Making", price: -10, spots: 1.5, ticketUrl: "javascript:alert(1)" }
      ]
    });
    const wsPrice = badWorkshopIssues.find((i) => i.ruleId === "workshop-ticket-price-invalid");
    const wsSpots = badWorkshopIssues.find((i) => i.ruleId === "workshop-ticket-spots-invalid");
    const wsUrl = badWorkshopIssues.find((i) => i.ruleId === "workshop-ticket-url-unsafe");
    assert(wsPrice && wsPrice.message.includes("currently -10"), "Workshop price formats cleanly");
    assert(wsSpots && wsSpots.message.includes("currently 1.5"), "Workshop spots formats cleanly");
    assert(
      wsUrl && wsUrl.message.includes('currently "javascript:alert(1)"'),
      "Workshop ticketUrl formats cleanly"
    );
  }
  console.log("✓ Plain-language validation copy and human-readable CMS labels verified");

  // Cross-collection "prescription" pre-save blocking (matches scripts/qa-check.js /prescription/i)
  console.log("--- Cross-collection 'prescription' pre-save blocking ---");
  {
    const faqRes = rules.validateEntry(
      "storeConfig",
      {
        shop: { freeShippingThreshold: 40 },
        faq: [
          {
            question: "Are your salves a prescription?",
            answer: "No prescriptions are required for any item."
          }
        ]
      },
      SAMPLE_CONTEXT
    );
    const faqPrescriptionIssues = faqRes.errors.filter(
      (i) => i.ruleId === "copy-prescription-word"
    );
    assert.strictEqual(faqRes.valid, false, "storeConfig FAQ with prescription must be blocked");
    assert.strictEqual(
      faqPrescriptionIssues.length,
      2,
      "Both FAQ question ('prescription') and answer ('prescriptions') must emit copy-prescription-word"
    );
    assert.strictEqual(faqPrescriptionIssues[0].fieldPath, "faq.0.question");
    assert.strictEqual(faqPrescriptionIssues[0].field, "FAQ #1 -> Question");
    assert.strictEqual(faqPrescriptionIssues[1].fieldPath, "faq.0.answer");
    assert.strictEqual(faqPrescriptionIssues[1].field, "FAQ #1 -> Answer");
    assert(
      faqPrescriptionIssues[0].fix && faqPrescriptionIssues[0].fix.length > 0,
      "copy-prescription-word must include plain-language fix guidance"
    );

    // Content page copy (case-insensitive & hyphenated non-prescription)
    const contentRes = rules.validateEntry(
      "content",
      {
        home: {
          heroTitle: "Prescription strength comfort",
          heroSubtitle: "A non-prescription daily ritual."
        }
      },
      SAMPLE_CONTEXT
    );
    const contentPrescriptionIssues = contentRes.errors.filter(
      (i) => i.ruleId === "copy-prescription-word"
    );
    assert.strictEqual(
      contentRes.valid,
      false,
      "content copy with Prescription/non-prescription must be blocked"
    );
    assert.strictEqual(
      contentPrescriptionIssues.length,
      2,
      "Both capitalized 'Prescription' and 'non-prescription' in content must be flagged"
    );
    assert(
      !contentPrescriptionIssues[0].message.includes("heroTitle"),
      "content prescription message must use readable field label instead of raw camelCase key"
    );

    // Events
    const eventsRes = rules.validateEntry(
      "events",
      {
        upcoming: [
          {
            name: "Spring Market",
            startDate: "2027-04-10",
            endDate: "2027-04-10",
            description: "Stop by for your apothecary prescription."
          }
        ]
      },
      SAMPLE_CONTEXT
    );
    assert(
      !eventsRes.valid &&
        eventsRes.errors.some(
          (i) => i.ruleId === "copy-prescription-word" && i.fieldPath === "upcoming.0.description"
        ),
      "events entry with 'prescription' must be blocked"
    );

    // Reviews (wrapped and array forms)
    const reviewsRes = rules.validateEntry(
      "reviews",
      {
        reviews: [
          {
            name: "Ada",
            date: "2026-09-01",
            text: "Better than any prescriptions I have tried."
          }
        ]
      },
      SAMPLE_CONTEXT
    );
    assert(
      !reviewsRes.valid &&
        reviewsRes.errors.some(
          (i) => i.ruleId === "copy-prescription-word" && i.fieldPath === "reviews.0.text"
        ),
      "reviews entry with 'prescriptions' must be blocked"
    );
    const reviewsArrayRes = rules.validateEntry(
      "reviews",
      [{ name: "Ada", date: "2026-09-01", text: "My favorite prescription salve." }],
      SAMPLE_CONTEXT
    );
    assert(
      !reviewsArrayRes.valid &&
        reviewsArrayRes.errors.some(
          (i) => i.ruleId === "copy-prescription-word" && i.fieldPath === "reviews.0.text"
        ),
      "array-form reviews entry with 'prescription' must be blocked"
    );

    // Journal post
    const journalRes = rules.validateEntry(
      "journal",
      {
        title: "Winter Skincare Notes",
        slug: "winter-skincare-notes",
        date: "2026-12-01",
        body: "No prescription needed for soft winter skin."
      },
      SAMPLE_CONTEXT
    );
    assert(
      !journalRes.valid &&
        journalRes.errors.some(
          (i) => i.ruleId === "copy-prescription-word" && i.fieldPath === "body"
        ),
      "journal post with 'prescription' must be blocked"
    );

    // Social feed
    const socialRes = rules.validateEntry(
      "socialFeed",
      {
        posts: [
          {
            id: "post-1",
            caption: "Your cozy evening prescription."
          }
        ]
      },
      SAMPLE_CONTEXT
    );
    assert(
      !socialRes.valid &&
        socialRes.errors.some(
          (i) => i.ruleId === "copy-prescription-word" && i.fieldPath === "posts.0.caption"
        ),
      "socialFeed entry with 'prescription' must be blocked"
    );

    // Product copy
    const productRes = rules.validateEntry(
      "products",
      {
        id: "cedar-balm",
        name: "Cedar Balm",
        category: "salves",
        price: 18,
        blurb: "A gentle non-prescription balm for dry hands.",
        ingredients: "Shea butter, beeswax, cedarwood oil"
      },
      SAMPLE_CONTEXT
    );
    assert(
      !productRes.valid &&
        productRes.errors.some(
          (i) => i.ruleId === "copy-prescription-word" && i.fieldPath === "blurb"
        ),
      "product entry with 'non-prescription' must be blocked"
    );

    // Quiz non-subtitle field is caught, while subtitle & modalSubtitle do NOT duplicate quiz-copy-prescription
    const quizSubtitleRes = rules.validateEntry(
      "quiz",
      {
        subtitle: "Get your custom apothecary prescription.",
        modalSubtitle: "Answer 3 quick questions for your prescription.",
        questions: [
          {
            id: "q1",
            prompt: "Which prescription vibe fits your evening?",
            options: []
          }
        ]
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(
      quizSubtitleRes.errors.filter((i) => i.ruleId === "quiz-copy-prescription").length,
      2,
      "quiz.subtitle and quiz.modalSubtitle must continue emitting quiz-copy-prescription"
    );
    const quizCrossIssues = quizSubtitleRes.errors.filter(
      (i) => i.ruleId === "copy-prescription-word"
    );
    assert.strictEqual(
      quizCrossIssues.length,
      1,
      "quiz.subtitle and quiz.modalSubtitle must not emit duplicate copy-prescription-word errors"
    );
    assert.strictEqual(quizCrossIssues[0].fieldPath, "questions.0.prompt");

    // content.search.extraSynonyms must not emit duplicate copy-prescription-word errors
    const searchSynRes = rules.validateEntry(
      "content",
      {
        search: {
          extraSynonyms: [{ key: "salve", terms: ["prescription"] }]
        }
      },
      SAMPLE_CONTEXT
    );
    assert(
      searchSynRes.errors.some((i) => i.ruleId === "search-synonyms-banned-term"),
      "content.search.extraSynonyms must still emit search-synonyms-banned-term"
    );
    assert.strictEqual(
      searchSynRes.errors.filter((i) => i.ruleId === "copy-prescription-word").length,
      0,
      "content.search.extraSynonyms must not emit duplicate copy-prescription-word errors"
    );

    const wholesaleRxRes = rules.validateEntry(
      "wholesale",
      { heroIntro: "Non-prescription small-batch botanical salves for stockists." },
      SAMPLE_CONTEXT
    );
    assert(
      wholesaleRxRes.errors.some((i) => i.ruleId === "copy-prescription-word"),
      "validateEntry('wholesale', ...) must emit copy-prescription-word when wholesale copy mentions prescription"
    );

    // Live repo CMS data must pass validatePrescriptionCopy cleanly
    const liveFiles = [
      ["storeConfig", "assets/data/catalog-config.json"],
      ["content", "assets/data/content.json"],
      ["events", "assets/data/events.json"],
      ["reviews", "assets/data/site-reviews.json"],
      ["quiz", "assets/data/quiz.json"],
      ["wholesale", "assets/data/wholesale.json"],
      ["socialFeed", "assets/data/social-feed.json"]
    ];
    for (const [target, relPath] of liveFiles) {
      const fullPath = path.join(ROOT, relPath);
      if (!fs.existsSync(fullPath)) continue;
      const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8"));
      const liveIssues = rules.validatePrescriptionCopy(target, parsed);
      assert.strictEqual(
        liveIssues.length,
        0,
        "Live repo " + relPath + " must pass validatePrescriptionCopy cleanly"
      );
    }
    const productsDir = path.join(ROOT, "assets/data/products");
    if (fs.existsSync(productsDir)) {
      for (const file of fs.readdirSync(productsDir)) {
        if (!file.endsWith(".json")) continue;
        const parsed = JSON.parse(fs.readFileSync(path.join(productsDir, file), "utf8"));
        assert.strictEqual(
          rules.validatePrescriptionCopy("products", parsed).length,
          0,
          "Live repo product " + file + " must pass validatePrescriptionCopy cleanly"
        );
      }
    }
    const journalDir = path.join(ROOT, "assets/data/journal");
    if (fs.existsSync(journalDir)) {
      for (const file of fs.readdirSync(journalDir)) {
        if (!file.endsWith(".json")) continue;
        const parsed = JSON.parse(fs.readFileSync(path.join(journalDir, file), "utf8"));
        assert.strictEqual(
          rules.validatePrescriptionCopy("journal", parsed).length,
          0,
          "Live repo journal " + file + " must pass validatePrescriptionCopy cleanly"
        );
      }
    }
  }
  console.log("✓ Cross-collection 'prescription' pre-save blocking verified");

  // ---------------------------------------------------------------------------
  // shop.giftWrap paid-only validation & admin/config.yml conditional schema
  // ---------------------------------------------------------------------------
  console.log("--- shop.giftWrap validation & config.yml conditional schema ---");
  {
    assert.strictEqual(
      typeof rules.validateGiftWrap,
      "function",
      "CmsValidationRules must export validateGiftWrap"
    );

    // Valid enabled configuration
    const validGw = {
      enabled: true,
      label: "Add gift wrapping",
      description: "Hand-wrapped in kraft paper, twine, and dried botanical sprig.",
      price: 5
    };
    assert.strictEqual(
      rules.validateGiftWrap(validGw).length,
      0,
      "Valid enabled giftWrap must pass with zero issues"
    );
    assert.strictEqual(
      rules.validateGiftWrap({ enabled: true, label: "Gift wrap", price: 0.01 }).length,
      0,
      "Minimum boundary $0.01 giftWrap must pass"
    );
    assert.strictEqual(
      rules.validateGiftWrap({ enabled: true, label: "Gift wrap", price: 100 }).length,
      0,
      "Maximum boundary $100.00 giftWrap must pass"
    );

    // Disabled configuration preserves stored copy/price without blocking
    for (const disabledGw of [
      null,
      undefined,
      { enabled: false, label: "", description: "", price: 0 },
      { enabled: false, label: "", price: "" },
      { enabled: false, price: -5 }
    ]) {
      assert.strictEqual(
        rules.validateGiftWrap(disabledGw).length,
        0,
        "Disabled or omitted giftWrap must emit zero issues"
      );
    }

    // Blank, zero, negative, sub-cent, non-numeric, and over-max prices block when enabled
    for (const [desc, badPrice] of [
      ["blank string", ""],
      ["whitespace string", "   "],
      ["null", null],
      ["undefined", undefined],
      ["zero", 0],
      ["string zero", "0"],
      ["negative", -5],
      ["sub-cent", 0.001],
      ["over max", 100.01],
      ["non-numeric string", "free"],
      ["NaN", NaN],
      ["boolean", true]
    ]) {
      const issues = rules.validateGiftWrap({
        enabled: true,
        label: "Add gift wrapping",
        price: badPrice
      });
      const priceErrors = issues.filter(
        (i) => i.ruleId === "gift-wrap-price" && i.severity === "error"
      );
      assert.strictEqual(
        priceErrors.length,
        1,
        `Enabled giftWrap with ${desc} price must emit 1 blocking gift-wrap-price error`
      );
      assert.strictEqual(priceErrors[0].fieldPath, "shop.giftWrap.price");
      assert(priceErrors[0].fix && priceErrors[0].fix.length > 0, "Error must include fix text");
    }

    // Blank label emits non-blocking warning explaining fallback copy
    const blankLabelRes = rules.validateEntry(
      "storeConfig",
      {
        shop: {
          giftWrap: {
            enabled: true,
            label: "   ",
            description: "Kraft paper",
            price: 5
          }
        }
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(
      blankLabelRes.valid,
      true,
      "Blank giftWrap label must be a non-blocking warning"
    );
    const labelWarns = blankLabelRes.warnings.filter((i) => i.ruleId === "gift-wrap-label-blank");
    assert.strictEqual(labelWarns.length, 1, "Must emit gift-wrap-label-blank warning");
    assert(
      labelWarns[0].message.includes("Add gift wrapping"),
      "Warning must tell editor about the fallback label"
    );

    // validateStoreConfig / validateEntry blocks save when enabled with $0 price
    const zeroPriceRes = rules.validateEntry(
      "storeConfig",
      {
        shop: {
          giftWrap: {
            enabled: true,
            label: "Add gift wrapping",
            price: 0
          }
        }
      },
      SAMPLE_CONTEXT
    );
    assert.strictEqual(
      zeroPriceRes.valid,
      false,
      "validateEntry('storeConfig') must block enabled giftWrap with $0 price"
    );
    assert(
      zeroPriceRes.errors.some((i) => i.ruleId === "gift-wrap-price"),
      "Blocked save must include gift-wrap-price error"
    );

    // Verify admin/config.yml shop.giftWrap condition rules and price widget bounds
    const cmsConfig = yaml.load(fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8"));
    const storeSingleton = (cmsConfig.singletons || []).find((s) => s.name === "storeConfig");
    assert(storeSingleton, "admin/config.yml must define storeConfig singleton");
    const shopField = (storeSingleton.fields || []).find((f) => f.name === "shop");
    assert(shopField, "storeConfig must define shop field");
    const gwField = (shopField.fields || []).find((f) => f.name === "giftWrap");
    assert(gwField, "shop must define giftWrap field");
    const gwFieldsByName = Object.fromEntries((gwField.fields || []).map((f) => [f.name, f]));
    for (const childName of ["label", "description", "price"]) {
      assert.strictEqual(
        gwFieldsByName[childName] && gwFieldsByName[childName].condition,
        undefined,
        `shop.giftWrap.${childName} must omit condition so pausing preserves saved wording and price`
      );
    }
    assert.strictEqual(
      gwFieldsByName.price.min,
      0,
      "shop.giftWrap.price min must be 0 so paused entries are not trapped"
    );
    assert.strictEqual(gwFieldsByName.price.step, 0.01, "shop.giftWrap.price step must be 0.01");
    assert(
      typeof gwFieldsByName.price.hint === "string" && gwFieldsByName.price.hint.trim().length > 0,
      "shop.giftWrap.price must include positive-price hint text"
    );
  }
  console.log("✓ shop.giftWrap validation & config.yml conditional schema verified");

  // =========================================================================
  // CMS label parity for seasonalNotice, quiz subtitles, and announcement bar
  // =========================================================================
  {
    const cmsConfig = yaml.load(fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8"));
    const contentSingleton = (cmsConfig.singletons || []).find((s) => s.name === "content");
    const quizSingleton = (cmsConfig.singletons || []).find((s) => s.name === "quiz");
    const siteField = (contentSingleton.fields || []).find((f) => f.name === "site");
    const seasonalField = (siteField.fields || []).find((f) => f.name === "seasonalNotice");
    const announcementField = (siteField.fields || []).find((f) => f.name === "announcement");

    const showInHeaderLabel = (seasonalField.fields || []).find(
      (f) => f.name === "showInHeader"
    ).label;
    const announcementTextLabel = (announcementField.fields || []).find(
      (f) => f.name === "text"
    ).label;
    const quizSubtitleLabel = (quizSingleton.fields || []).find((f) => f.name === "subtitle").label;
    const quizModalSubtitleLabel = (quizSingleton.fields || []).find(
      (f) => f.name === "modalSubtitle"
    ).label;

    const headerRes = rules.validateEntry(
      "content",
      { site: { seasonalNotice: { enabled: true, text: "Hiatus", showInHeader: "yes" } } },
      SAMPLE_CONTEXT
    );
    const headerIssue = headerRes.errors.find((i) => i.ruleId === "seasonal-notice-show-in-header");
    assert(headerIssue, "Expected seasonal-notice-show-in-header error");
    assert.strictEqual(headerIssue.field, showInHeaderLabel);
    assert(
      headerIssue.fix.includes(showInHeaderLabel),
      `Expected fix to reference "${showInHeaderLabel}", got: ${headerIssue.fix}`
    );

    const quizRes = rules.validateEntry(
      "quiz",
      {
        subtitle: "Get your prescription here.",
        modalSubtitle: "Your custom prescription awaits.",
        questions: []
      },
      SAMPLE_CONTEXT
    );
    const subIssue = quizRes.errors.find(
      (i) => i.ruleId === "quiz-copy-prescription" && i.fieldPath === "subtitle"
    );
    const modalSubIssue = quizRes.errors.find(
      (i) => i.ruleId === "quiz-copy-prescription" && i.fieldPath === "modalSubtitle"
    );
    assert(subIssue && modalSubIssue, "Expected both quiz-copy-prescription errors");
    assert.strictEqual(subIssue.field, quizSubtitleLabel);
    assert.strictEqual(modalSubIssue.field, quizModalSubtitleLabel);

    const overDollarRes = rules.validateEntry(
      "content",
      { site: { announcement: { enabled: true, text: "Free shipping on orders over $40" } } },
      SAMPLE_CONTEXT
    );
    const overIssue = overDollarRes.errors.find((i) => i.ruleId === "shipping-over-dollar-wording");
    assert(overIssue, "Expected shipping-over-dollar-wording error");
    assert.strictEqual(overIssue.field, announcementTextLabel);

    const mismatchRes = rules.validateEntry(
      "content",
      {
        site: { announcement: { enabled: true, text: "Free shipping on orders of $50 or more" } }
      },
      { ...SAMPLE_CONTEXT, freeShippingThreshold: 40 }
    );
    const mismatchIssue = mismatchRes.errors.find(
      (i) => i.ruleId === "shipping-threshold-mismatch"
    );
    assert(mismatchIssue, "Expected shipping-threshold-mismatch error");
    assert.strictEqual(mismatchIssue.field, announcementTextLabel);
    assert(
      mismatchIssue.fix.includes(announcementTextLabel),
      `Expected fix to reference "${announcementTextLabel}", got: ${mismatchIssue.fix}`
    );

    const staleRes = rules.validateEntry(
      "storeConfig",
      { shop: { freeShippingThreshold: 50 } },
      { ...SAMPLE_CONTEXT, announcementText: "Free shipping on orders of $40 or more" }
    );
    const staleIssue = staleRes.warnings.find(
      (i) => i.ruleId === "shipping-threshold-announcement-stale"
    );
    assert(staleIssue, "Expected shipping-threshold-announcement-stale warning");
    assert(
      staleIssue.fix.includes(announcementTextLabel),
      `Expected fix to reference "${announcementTextLabel}", got: ${staleIssue.fix}`
    );
  }
  console.log("✓ Validation field labels match admin/config.yml");

  // --- Store config category & concern deletion warnings ---
  console.log("--- Store config category & concern deletion warnings ---");
  {
    const liveConfig = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/catalog-config.json"), "utf8")
    );
    const liveProductsJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
    );
    const liveQuiz = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/quiz.json"), "utf8"));
    const liveCategoriesById = Object.fromEntries(
      (liveConfig.categories || []).map((c) => [c.id, c])
    );
    const liveConcernsById = Object.fromEntries((liveConfig.concerns || []).map((c) => [c.id, c]));
    const liveProductsById = Object.fromEntries(
      (liveProductsJson.products || []).map((p) => [p.id, p])
    );
    const liveTaxonomyCtx = {
      products: liveProductsJson.products || [],
      productsById: liveProductsById,
      categoriesById: liveCategoriesById,
      concernsById: liveConcernsById,
      quiz: liveQuiz,
      liveDataUnavailable: false
    };

    // Unmodified live catalog emits zero taxonomy deletion warnings
    const cleanIssues = rules.validateStoreConfig(liveConfig, liveTaxonomyCtx);
    const cleanTaxWarns = cleanIssues.filter(
      (i) =>
        i.ruleId === "store-config-removed-category-in-use" ||
        i.ruleId === "store-config-removed-concern-in-use"
    );
    assert.strictEqual(
      cleanTaxWarns.length,
      0,
      "Unmodified live catalog-config.json must emit zero category/concern deletion warnings"
    );

    // Deleting category 'apparel' emits non-blocking warning naming orphaned products and quiz answer
    const noApparelConfig = Object.assign({}, liveConfig, {
      categories: liveConfig.categories.filter((c) => c.id !== "apparel")
    });
    const noApparelRes = rules.validateEntry("storeConfig", noApparelConfig, liveTaxonomyCtx);
    assert.strictEqual(
      noApparelRes.valid,
      true,
      "Deleting an in-use category must emit a warning, not a blocking error"
    );
    const apparelWarns = noApparelRes.warnings.filter(
      (i) => i.ruleId === "store-config-removed-category-in-use"
    );
    assert.strictEqual(
      apparelWarns.length,
      1,
      "Removing 'apparel' must emit 1 store-config-removed-category-in-use warning"
    );
    assert.strictEqual(apparelWarns[0].fieldPath, "categories");
    assert(
      apparelWarns[0].message.includes("apparel") &&
        apparelWarns[0].message.includes("2 products") &&
        apparelWarns[0].message.includes("Apparel & Accessories"),
      "Apparel deletion warning must name category, orphaned products, and quiz answer: " +
        apparelWarns[0].message
    );

    // Deleting concern 'sleep-relaxation' emits non-blocking warning naming products, bundles, and quiz answers
    const noSleepConfig = Object.assign({}, liveConfig, {
      concerns: liveConfig.concerns.filter((c) => c.id !== "sleep-relaxation")
    });
    const noSleepRes = rules.validateEntry("storeConfig", noSleepConfig, liveTaxonomyCtx);
    assert.strictEqual(
      noSleepRes.valid,
      true,
      "Deleting an in-use concern must emit a warning, not a blocking error"
    );
    const sleepWarns = noSleepRes.warnings.filter(
      (i) => i.ruleId === "store-config-removed-concern-in-use"
    );
    assert.strictEqual(
      sleepWarns.length,
      1,
      "Removing 'sleep-relaxation' must emit 1 store-config-removed-concern-in-use warning"
    );
    assert.strictEqual(sleepWarns[0].fieldPath, "concerns");
    assert(
      sleepWarns[0].message.includes("sleep-relaxation") &&
        sleepWarns[0].message.includes("gift set") &&
        sleepWarns[0].message.includes("Southern Gothic Calm") &&
        sleepWarns[0].message.includes("Ritual Rest"),
      "Sleep concern deletion warning must name concern, bundles, and quiz answers: " +
        sleepWarns[0].message
    );

    // Quiz option referencing removed concern in BOTH opt.concerns and opt.shopConcern is deduplicated
    const dupConcernIssues = rules.validateStoreConfigTaxonomyReferences(
      {
        categories: [{ id: "salves", label: "Salves" }],
        concerns: [{ id: "dry-skin", name: "Dry Skin" }],
        bundles: [
          { id: "rest-box", name: "Rest Box", concerns: ["sleep-relaxation", "sleep-relaxation"] }
        ]
      },
      {
        products: [
          {
            id: "sleep-salve",
            name: "Sleep Salve",
            category: "salves",
            concerns: ["sleep-relaxation", "sleep-relaxation"]
          },
          {
            id: "draft-salve",
            name: "Draft Salve",
            draft: true,
            category: "removed-cat",
            concerns: ["sleep-relaxation"]
          }
        ],
        quiz: {
          questions: [
            {
              id: "vibe",
              options: [
                {
                  value: "calm",
                  label: "Southern Gothic Calm",
                  concerns: ["sleep-relaxation"],
                  shopConcern: "sleep-relaxation"
                }
              ]
            }
          ]
        },
        liveDataUnavailable: false
      }
    );
    assert.strictEqual(
      dupConcernIssues.length,
      1,
      "Should emit 1 concern warning and ignore draft product's removed category"
    );
    assert(
      dupConcernIssues[0].message.includes("1 product (Sleep Salve)") &&
        dupConcernIssues[0].message.includes("1 gift set (Rest Box)") &&
        dupConcernIssues[0].message.includes("1 quiz answer (Southern Gothic Calm)"),
      "Duplicate concern references must be deduplicated per product, bundle, and quiz answer: " +
        dupConcernIssues[0].message
    );

    // Partial payloads omitting categories or concerns skip omitted checks gracefully
    const partialIssues = rules.validateStoreConfigTaxonomyReferences(
      { shop: { freeShippingThreshold: 40 } },
      liveTaxonomyCtx
    );
    assert.strictEqual(
      partialIssues.length,
      0,
      "Partial storeConfig payload omitting categories and concerns must emit 0 deletion warnings"
    );

    // liveDataUnavailable skips deletion warnings gracefully
    const offlineIssues = rules.validateStoreConfigTaxonomyReferences(
      { categories: [], concerns: [], bundles: liveConfig.bundles },
      Object.assign({}, liveTaxonomyCtx, { liveDataUnavailable: true })
    );
    assert.strictEqual(
      offlineIssues.length,
      0,
      "liveDataUnavailable: true must skip storeConfig deletion warnings gracefully"
    );
  }
  console.log("✓ Store config category & concern deletion warnings verified");

  // ---------------------------------------------------------------------------
  // shop.freeGift validation & product draft free-gift reference warnings
  // ---------------------------------------------------------------------------
  console.log("--- shop.freeGift validation & product draft reference warnings ---");
  {
    const freeGiftCtx = {
      products: [
        {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          category: "salves",
          price: 18,
          inStock: true
        },
        {
          id: "sleep-salve",
          name: "Sleep Salve",
          category: "salves",
          price: 18,
          inStock: true
        },
        {
          id: "oos-salve",
          name: "Out of Stock Salve",
          category: "salves",
          price: 18,
          inStock: false
        },
        {
          id: "zero-stock-salve",
          name: "Zero Stock Salve",
          category: "salves",
          price: 18,
          inStock: true,
          stock: 0
        },
        {
          id: "coming-soon-salve",
          name: "Coming Soon Salve",
          category: "salves",
          price: 18,
          inStock: true,
          comingSoon: true
        }
      ],
      productsById: {
        "frankincense-salve": {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          category: "salves",
          price: 18,
          inStock: true
        },
        "sleep-salve": {
          id: "sleep-salve",
          name: "Sleep Salve",
          category: "salves",
          price: 18,
          inStock: true
        },
        "oos-salve": {
          id: "oos-salve",
          name: "Out of Stock Salve",
          category: "salves",
          price: 18,
          inStock: false
        },
        "zero-stock-salve": {
          id: "zero-stock-salve",
          name: "Zero Stock Salve",
          category: "salves",
          price: 18,
          inStock: true,
          stock: 0
        },
        "coming-soon-salve": {
          id: "coming-soon-salve",
          name: "Coming Soon Salve",
          category: "salves",
          price: 18,
          inStock: true,
          comingSoon: true
        }
      },
      draftProductsById: {
        "draft-salve": {
          id: "draft-salve",
          name: "Draft Salve",
          draft: true
        }
      },
      freeGift: {
        threshold: 60,
        name: "Free Handcrafted Pocket Salve",
        options: ["frankincense-salve", "sleep-salve"]
      }
    };

    // Valid active freeGift passes with zero issues
    const validFg = rules.validateEntry(
      "storeConfig",
      {
        shop: {
          freeGift: {
            threshold: 60,
            name: "Free Handcrafted Pocket Salve",
            options: ["frankincense-salve", "sleep-salve"]
          }
        }
      },
      freeGiftCtx
    );
    assert.strictEqual(validFg.valid, true, "Valid freeGift config must pass");
    assert.strictEqual(
      validFg.issues.filter((i) => i.fieldPath.startsWith("shop.freeGift")).length,
      0,
      "Valid freeGift config must emit zero freeGift issues"
    );

    // Threshold 0 turns promotion off cleanly even when name is blank and options are unavailable
    const offFg = rules.validateEntry(
      "storeConfig",
      {
        shop: {
          freeGift: {
            threshold: 0,
            name: "",
            options: ["unknown-id", "draft-salve", "oos-salve", "coming-soon-salve"]
          }
        }
      },
      freeGiftCtx
    );
    assert.strictEqual(
      offFg.valid,
      true,
      "storeConfig with freeGift.threshold: 0 must return valid: true"
    );
    assert.strictEqual(
      offFg.issues.filter((i) => i.fieldPath.startsWith("shop.freeGift")).length,
      0,
      "freeGift.threshold: 0 must emit zero freeGift errors or warnings"
    );

    // Invalid thresholds: non-numeric, fractional, negative, over-1000
    for (const [desc, badThreshold] of [
      ["blank string", ""],
      ["null", null],
      ["non-numeric string", "abc"],
      ["boolean", true],
      ["fractional", 59.5],
      ["negative", -10],
      ["over 1000", 1001]
    ]) {
      const issues = rules.validateFreeGift(
        { threshold: badThreshold, name: "Free Salve", options: ["frankincense-salve"] },
        freeGiftCtx
      );
      const tErrors = issues.filter(
        (i) => i.ruleId === "free-gift-threshold" && i.severity === "error"
      );
      assert.strictEqual(
        tErrors.length,
        1,
        `Invalid freeGift threshold (${desc}) must emit 1 blocking free-gift-threshold error`
      );
      assert.strictEqual(tErrors[0].fieldPath, "shop.freeGift.threshold");
    }

    // Broken combined storeConfig: threshold -10, blank name, unknown + drafted + OOS + coming-soon
    const brokenFg = rules.validateEntry(
      "storeConfig",
      {
        shop: {
          freeGift: {
            threshold: -10,
            name: "",
            options: ["unknown-salve", "draft-salve", "oos-salve", "coming-soon-salve"]
          }
        }
      },
      freeGiftCtx
    );
    assert.strictEqual(brokenFg.valid, false, "Broken freeGift config must return valid: false");
    const brokenErrIds = brokenFg.errors.map((e) => e.ruleId);
    const brokenWarnIds = brokenFg.warnings.map((w) => w.ruleId);
    for (const expectedErr of [
      "free-gift-threshold",
      "free-gift-option-unknown",
      "free-gift-no-available-options"
    ]) {
      assert(
        brokenErrIds.includes(expectedErr),
        `Expected blocking error "${expectedErr}", got: ${JSON.stringify(brokenErrIds)}`
      );
    }
    for (const expectedWarn of [
      "free-gift-name-blank",
      "free-gift-option-draft",
      "free-gift-option-out-of-stock",
      "free-gift-option-coming-soon"
    ]) {
      assert(
        brokenWarnIds.includes(expectedWarn),
        `Expected warning "${expectedWarn}", got: ${JSON.stringify(brokenWarnIds)}`
      );
    }

    // Duplicate option IDs are blocked
    const dupFg = rules.validateFreeGift(
      {
        threshold: 60,
        name: "Free Salve",
        options: ["frankincense-salve", "frankincense-salve"]
      },
      freeGiftCtx
    );
    assert(
      dupFg.some((i) => i.ruleId === "free-gift-option-duplicate" && i.severity === "error"),
      "Duplicate free gift option ID must emit blocking free-gift-option-duplicate error"
    );
    assert(
      !dupFg.some((i) => i.ruleId === "free-gift-no-available-options"),
      "Duplicate of a valid live option must not emit free-gift-no-available-options"
    );

    // Mixed live + unavailable options warn but do not block
    const mixedFg = rules.validateEntry(
      "storeConfig",
      {
        shop: {
          freeGift: {
            threshold: 60,
            name: "Free Salve",
            options: ["frankincense-salve", "draft-salve", "oos-salve", "coming-soon-salve"]
          }
        }
      },
      freeGiftCtx
    );
    assert.strictEqual(
      mixedFg.valid,
      true,
      "Mixed live + unavailable options must warn without blocking when at least one option is live and in stock"
    );
    assert.strictEqual(
      mixedFg.warnings.filter((w) => w.fieldPath === "shop.freeGift.options").length,
      3,
      "Each unavailable option (draft, OOS, coming-soon) must emit a warning"
    );

    // Offline (liveDataUnavailable: true) skips cross-file product lookups gracefully
    const offlineFg = rules.validateEntry(
      "storeConfig",
      {
        shop: {
          freeGift: {
            threshold: 60,
            name: "Free Salve",
            options: ["frankincense-salve", "sleep-salve"]
          }
        }
      },
      { productsById: {}, draftProductsById: {}, liveDataUnavailable: true }
    );
    assert.strictEqual(
      offlineFg.valid,
      true,
      "Offline freeGift validation must skip cross-file product lookups gracefully"
    );

    // Product draft reference warning: drafting frankincense-salve with another live option remaining
    const draftFgRes = rules.validateEntry(
      "products",
      {
        id: "frankincense-salve",
        name: "Frankincense Salve",
        category: "salves",
        price: 18,
        ingredients: ["Beeswax"],
        draft: true
      },
      freeGiftCtx
    );
    assert.strictEqual(
      draftFgRes.valid,
      true,
      "Drafting a free gift option must remain saveable (non-blocking warning)"
    );
    const fgDraftWarns = draftFgRes.warnings.filter(
      (w) => w.ruleId === "product-draft-referenced-free-gift"
    );
    assert.strictEqual(
      fgDraftWarns.length,
      1,
      "Drafting frankincense-salve must emit product-draft-referenced-free-gift warning"
    );
    assert(
      fgDraftWarns[0].message.includes("shop.freeGift.options"),
      "Warning must name shop.freeGift.options"
    );
    assert(
      !/leaves zero/i.test(fgDraftWarns[0].message),
      "Warning must not say zero options remain when sleep-salve is still live and in stock"
    );

    // Drafting the last remaining live in-stock free gift option highlights zero remaining options
    const lastOptionCtx = Object.assign({}, freeGiftCtx, {
      freeGift: {
        threshold: 60,
        name: "Free Handcrafted Pocket Salve",
        options: ["frankincense-salve", "oos-salve"]
      }
    });
    const lastDraftRes = rules.validateProductDraftReferences(
      { id: "frankincense-salve", name: "Frankincense Salve", draft: true },
      lastOptionCtx
    );
    const lastFgWarn = lastDraftRes.find((w) => w.ruleId === "product-draft-referenced-free-gift");
    assert(lastFgWarn, "Drafting the last live in-stock free gift option must emit warning");
    assert(
      /zero live in-stock/i.test(lastFgWarn.message),
      "Warning must highlight when drafting leaves zero live in-stock gift options"
    );

    // No free gift draft warning when freeGift threshold is 0
    const offDraftCtx = Object.assign({}, freeGiftCtx, {
      freeGift: {
        threshold: 0,
        name: "Free Handcrafted Pocket Salve",
        options: ["frankincense-salve"]
      }
    });
    const offDraftRes = rules.validateProductDraftReferences(
      { id: "frankincense-salve", name: "Frankincense Salve", draft: true },
      offDraftCtx
    );
    assert.strictEqual(
      offDraftRes.filter((w) => w.ruleId === "product-draft-referenced-free-gift").length,
      0,
      "Drafting a product must not emit free gift warning when freeGift.threshold is 0"
    );
  }
  console.log("✓ shop.freeGift validation & product draft reference warnings verified");

  // --- Wholesale & Stockists validation ---
  {
    const liveWholesale = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../assets/data/wholesale.json"), "utf8")
    );
    const wholesaleCtx = {
      productsById: {
        "frankincense-salve": {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          inStock: true
        },
        "backroad-soak": { id: "backroad-soak", name: "Backroad Soak", inStock: true },
        "sleep-salve": { id: "sleep-salve", name: "Sleep Salve", inStock: true },
        "sold-out-salve": { id: "sold-out-salve", name: "Sold Out Salve", inStock: false },
        "soon-salve": { id: "soon-salve", name: "Soon Salve", comingSoon: true, inStock: false },
        "yallternative-gift-card": {
          id: "yallternative-gift-card",
          name: "Gift Card",
          isGiftCard: true,
          inStock: true
        }
      },
      draftProductsById: {
        "draft-salve": { id: "draft-salve", name: "Draft Salve", draft: true }
      }
    };

    const liveRes = rules.validateEntry("wholesale", liveWholesale, wholesaleCtx);
    assert.strictEqual(
      liveRes.errors.length,
      0,
      `Live wholesale.json must have 0 validation errors, got: ${JSON.stringify(liveRes.errors)}`
    );
    assert.strictEqual(
      liveRes.warnings.length,
      0,
      `Live wholesale.json must have 0 validation warnings, got: ${JSON.stringify(liveRes.warnings)}`
    );

    const badRes = rules.validateEntry(
      "wholesale",
      {
        wholesaleEmail: "not-an-email",
        marginTiers: [],
        featuredProducts: [
          { id: "frankincense-salve", casePack: "" },
          { id: "frankincense-salve", casePack: "6-pack" },
          { id: "draft-salve", casePack: "6-pack" },
          { id: "yallternative-gift-card", casePack: "6-pack" },
          { id: "soon-salve", casePack: "6-pack" },
          { id: "sold-out-salve", casePack: "6-pack" }
        ],
        additionalTerms: [{ label: "Payment Terms", value: "" }],
        retailChannels: [],
        portalLabel: "Order on Faire",
        portalUrl: "javascript:alert(1)"
      },
      wholesaleCtx
    );
    const badRuleIds = new Set(badRes.issues.map((i) => i.ruleId));
    for (const expectedId of [
      "wholesale-invalid-email",
      "wholesale-empty-margin-tiers",
      "wholesale-featured-duplicate",
      "wholesale-featured-blank-case-pack",
      "wholesale-featured-draft",
      "wholesale-featured-gift-card",
      "wholesale-featured-coming-soon",
      "wholesale-featured-sold-out",
      "wholesale-additional-term-incomplete",
      "wholesale-retail-channels-empty",
      "wholesale-portal-invalid-url"
    ]) {
      assert(
        badRuleIds.has(expectedId),
        `validateEntry('wholesale') must emit ${expectedId}; got ${[...badRuleIds].join(", ")}`
      );
    }

    const dupTierRes = rules.validateEntry(
      "wholesale",
      {
        wholesaleEmail: "wholesale@yallternativeliving.com",
        marginTiers: [
          { tier: "$200–$400", margin: "50% off MSRP" },
          { tier: "$200–$400", margin: "52% off MSRP" }
        ],
        retailChannels: ["Boutique", "boutique"],
        portalLabel: "Order on Faire",
        portalUrl: ""
      },
      wholesaleCtx
    );
    const dupRuleIds = new Set(dupTierRes.issues.map((i) => i.ruleId));
    assert(dupRuleIds.has("wholesale-tier-duplicate"), "Duplicate margin tier must error");
    assert(
      dupRuleIds.has("wholesale-retail-channel-duplicate"),
      "Duplicate retail channel must error"
    );
    assert(
      dupRuleIds.has("wholesale-portal-incomplete"),
      "Portal label without URL must emit warning"
    );
  }
  console.log("✓ wholesale validation rules verified");

  console.log("==================================================");
  console.log("Shared CMS Validation Rules: All tests passed.");
  console.log("==================================================");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
