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
const cmsLabels = require("../admin/cms-labels.js");

console.log("Running Shared CMS Validation Rules Test Suite...");

// ---------------------------------------------------------------------------
// 1. Browser + Node dual export (no build step)
// ---------------------------------------------------------------------------
console.log("--- 1. Browser window.CmsValidationRules & Node module.exports ---");
{
  const src = fs.readFileSync(path.join(ROOT, "admin/cms-validation-rules.js"), "utf8");
  const sandbox = { window: {} };
  vm.runInNewContext(src, sandbox);
  assert(
    sandbox.window.CmsValidationRules &&
      typeof sandbox.window.CmsValidationRules.validateEntry === "function",
    "admin/cms-validation-rules.js must attach CmsValidationRules to window in browsers"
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
  assert(
    badVolIssues.some((i) => i.ruleId === "volume-pricing-id-duplicate"),
    "Duplicate deal id fails"
  );
  assert(
    badVolIssues.some((i) => i.ruleId === "volume-pricing-variant-oz"),
    "Malformed qualifyingVariant fails"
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

// Rule 9: Banned treatment terms in search.extraSynonyms
{
  assert.strictEqual(
    rules.validateSearchExtraSynonyms([{ key: "bath_tea", terms: ["tub tea", "herbal soak"] }])
      .length,
    0,
    "Clean synonyms pass"
  );
  assert(
    rules
      .validateSearchExtraSynonyms([{ key: "salve", terms: ["eczema treatment"] }])
      .some((i) => i.ruleId === "search-synonyms-banned-term"),
    "Banned term in synonym terms fails"
  );
  assert(
    rules
      .validateSearchExtraSynonyms([{ key: "wound care", terms: ["balm"] }])
      .some((i) => i.ruleId === "search-synonyms-banned-term"),
    "Banned term in synonym key fails"
  );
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
  const expectedBounded16 = [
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
    "quiz.questions.step",
    "quiz.questions.options.scoreWeight"
  ];
  for (const fieldPath of expectedBounded16) {
    const entry = numberFields.find((n) => n.path === fieldPath);
    assert(entry, `Expected numeric field ${fieldPath} in admin/config.yml`);
    assert(
      typeof entry.field.min === "number" && typeof entry.field.max === "number",
      `${fieldPath} must define both numeric min and max bounds`
    );
    assert(entry.field.min < entry.field.max, `${fieldPath} min must be < max`);
  }

  // products collection: delete: false, draft field, and Drafts view filter
  const productsCol = config.collections.find((c) => c.name === "products");
  assert.strictEqual(
    productsCol.delete,
    false,
    "products collection must set delete: false to prevent unguarded hard deletion"
  );
  const draftField = productsCol.fields.find((f) => f.name === "draft");
  assert(draftField, "products collection must define an optional draft field");
  assert.strictEqual(
    draftField.label,
    "Save as draft",
    "products.draft label must be 'Save as draft'"
  );
  assert.strictEqual(draftField.widget, "boolean", "products.draft must be a boolean widget");
  assert.strictEqual(draftField.default, false, "products.draft default must be false");
  assert.strictEqual(
    draftField.required,
    false,
    "products.draft must be optional (required: false)"
  );
  const draftsFilter = (productsCol.view_filters || []).find(
    (vf) => vf.label === "Drafts" && vf.field === "draft" && vf.pattern === true
  );
  assert(draftsFilter, "products collection must define a Drafts view filter");

  // Variant label & qualifyingVariant patterns
  const variantsObj = productsCol.fields.find((f) => f.name === "variants");
  const optionsList = variantsObj.fields.find((f) => f.name === "options");
  const labelField = optionsList.fields.find((f) => f.name === "label");
  assert(
    Array.isArray(labelField.pattern),
    "products.variants.options.label must define a pattern"
  );
  const labelRe = new RegExp(labelField.pattern[0]);
  for (const okLabel of ["2 oz", "10 oz", "0.5 oz", "Lavender", "Preset $10", "S", "1X"]) {
    assert(labelRe.test(okLabel), `Variant label pattern must accept "${okLabel}"`);
  }
  for (const badLabel of ["2oz", "2  oz", "2 OZ", "4 oz | promo", "4 oz [+$2]"]) {
    assert(!labelRe.test(badLabel), `Variant label pattern must reject "${badLabel}"`);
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
  assert(!qvRe.test("2oz"), "qualifyingVariant pattern must reject '2oz'");
  assert(!qvRe.test("2 oz | bad"), "qualifyingVariant pattern must reject pipe");

  // admin/index.html script order & CSP
  const adminHtml = fs.readFileSync(path.join(ROOT, "admin/index.html"), "utf8");
  const rulesTagIdx = adminHtml.indexOf('<script src="cms-validation-rules.js" defer></script>');
  const labelsTagIdx = adminHtml.indexOf('<script src="cms-labels.js" defer></script>');
  assert(rulesTagIdx !== -1, "admin/index.html must load cms-validation-rules.js with defer");
  assert(
    rulesTagIdx < labelsTagIdx,
    "cms-validation-rules.js must load before cms-labels.js in admin/index.html"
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
}

// ---------------------------------------------------------------------------
// 5. Product draft inbound reference validation & fail-open loadValidationContext
// ---------------------------------------------------------------------------
console.log("--- 5. Testing product draft inbound reference checks & loadValidationContext ---");
{
  const draftContext = cmsLabels.buildValidationContextFromPayloads(
    {
      products: [
        {
          id: "sleep-salve",
          name: "Hush Y'all Sleep Salve",
          price: 20,
          category: "salves",
          pairsWith: ["shea-butter"]
        },
        {
          id: "shea-butter",
          name: "Lavender Shea Body Butter",
          price: 18,
          category: "body",
          pairsWith: ["sleep-salve"]
        },
        {
          id: "draft-other",
          name: "Unpublished Draft Item",
          draft: true,
          price: 12,
          category: "salves",
          pairsWith: ["sleep-salve"]
        },
        {
          id: "unlinked-salve",
          name: "Unlinked Seasonal Salve",
          price: 16,
          category: "salves"
        }
      ]
    },
    {
      productOrder: ["sleep-salve", "shea-butter"],
      bundles: [
        {
          id: "night-ritual-set",
          name: "Backwoods Burnout Recovery Kit",
          productIds: ["sleep-salve", "shea-butter"],
          price: 34,
          discountPercent: 10
        }
      ],
      categories: [
        { id: "salves", label: "Salves" },
        { id: "body", label: "Body" }
      ],
      concerns: []
    },
    {
      reviews: [
        {
          id: "rev-1",
          productId: "sleep-salve",
          name: "Jamie L.",
          rating: 5,
          body: "Love this!"
        }
      ]
    },
    false,
    {
      quizJson: {
        questions: [
          {
            id: "vibe",
            title: "Choose Your Vibe",
            options: [
              {
                value: "gothic-calm",
                label: "Southern Gothic Calm",
                recommendedProductIds: ["sleep-salve"]
              }
            ]
          }
        ]
      },
      journalRefsJson: {
        posts: [
          {
            id: "magnesium-salve-benefits",
            title: "Why Magnesium & Arnica Belong in Your Bedtime Routine",
            featuredProductId: "sleep-salve"
          }
        ]
      },
      socialFeedJson: {
        posts: [
          {
            id: "ugc-3",
            productId: "sleep-salve",
            productName: "Hush Y'all Sleep Salve"
          }
        ]
      }
    }
  );

  // 5a. Saving a referenced product with draft: true blocks with all 5 blocking error types + 2 warnings
  const blockedRes = rules.validateEntry(
    "products",
    {
      id: "sleep-salve",
      name: "Hush Y'all Sleep Salve",
      price: 20,
      draft: true
    },
    draftContext
  );
  assert.strictEqual(blockedRes.valid, false, "Drafting a referenced product must be blocked");
  const errorRuleIds = blockedRes.errors.map((e) => e.ruleId);
  assert(
    errorRuleIds.includes("product-draft-referenced-pairs-with"),
    "Must block on pairsWith reference"
  );
  assert(
    errorRuleIds.includes("product-draft-referenced-bundle"),
    "Must block on bundle reference"
  );
  assert(errorRuleIds.includes("product-draft-referenced-quiz"), "Must block on quiz reference");
  assert(
    errorRuleIds.includes("product-draft-referenced-review"),
    "Must block on site review reference"
  );
  assert(
    errorRuleIds.includes("product-draft-referenced-journal"),
    "Must block on journal featuredProductId reference"
  );
  // Draft sibling product referencing sleep-salve must NOT block
  assert.strictEqual(
    blockedRes.errors.filter((e) => e.ruleId === "product-draft-referenced-pairs-with").length,
    1,
    "Draft sibling products must not produce a pairsWith blocking error"
  );
  const warnRuleIds = blockedRes.warnings.map((w) => w.ruleId);
  assert(
    warnRuleIds.includes("product-draft-referenced-product-order"),
    "Must emit non-blocking warning for productOrder"
  );
  assert(
    warnRuleIds.includes("product-draft-referenced-social-feed"),
    "Must emit non-blocking warning for social-feed.json"
  );

  // 5b. Unreferenced product saved as draft passes with zero errors and zero warnings
  const cleanDraftRes = rules.validateEntry(
    "products",
    {
      id: "unlinked-salve",
      name: "Unlinked Seasonal Salve",
      price: 16,
      draft: true
    },
    draftContext
  );
  assert.strictEqual(cleanDraftRes.valid, true, "Drafting an unreferenced product must succeed");
  assert.strictEqual(cleanDraftRes.errors.length, 0, "Unreferenced draft has zero errors");
  assert.strictEqual(cleanDraftRes.warnings.length, 0, "Unreferenced draft has zero warnings");

  // 5c. Non-draft save of a referenced product does not trigger draft reference errors
  const liveRes = rules.validateEntry(
    "products",
    {
      id: "sleep-salve",
      name: "Hush Y'all Sleep Salve",
      price: 20,
      draft: false
    },
    draftContext
  );
  assert.strictEqual(
    liveRes.valid,
    true,
    "Saving a referenced product with draft: false must pass"
  );

  // 5d. liveDataUnavailable fails open with non-blocking warnings
  const offlineContext = Object.assign({}, draftContext, { liveDataUnavailable: true });
  const offlineRes = rules.validateEntry(
    "products",
    {
      id: "sleep-salve",
      name: "Hush Y'all Sleep Salve",
      price: 20,
      draft: true
    },
    offlineContext
  );
  assert.strictEqual(
    offlineRes.valid,
    true,
    "When liveDataUnavailable is true, drafting must fail open (non-blocking)"
  );
  assert(
    offlineRes.warnings.some((w) => w.ruleId === "product-draft-live-data-unavailable"),
    "Offline draft save must emit a non-blocking live-data-unavailable warning"
  );

  // 5e. handlePreSaveValidate throws and populates banner for referenced draft product
  const banner = { hidden: true, textContent: "", firstChild: null, removeChild() {} };
  let threw = false;
  try {
    cmsLabels.handlePreSaveValidate(
      {
        entry: {
          collection: "products",
          slug: "sleep-salve",
          data: { id: "sleep-salve", name: "Hush Y'all Sleep Salve", price: 20, draft: true }
        }
      },
      { context: draftContext, banner, hash: "#/collections/products/entries/sleep-salve" }
    );
  } catch (err) {
    threw = true;
    assert(
      err.message.includes("Save blocked") && err.validationIssues.length === 5,
      "handlePreSaveValidate must throw with all 5 blocking reference issues"
    );
  }
  assert.strictEqual(threw, true, "handlePreSaveValidate must block saving a referenced draft");
  assert.strictEqual(
    banner.hidden,
    false,
    "Validation banner must be shown when draft save blocks"
  );
  assert(
    banner.textContent.includes("Lavender Shea Body Butter") &&
      banner.textContent.includes("Backwoods Burnout Recovery Kit") &&
      banner.textContent.includes("Southern Gothic Calm") &&
      banner.textContent.includes("Jamie L.") &&
      banner.textContent.includes("Why Magnesium & Arnica Belong in Your Bedtime Routine"),
    "Validation banner must list every referencing item in plain language"
  );
}

// 5f. loadValidationContext fetches all 6 JSON endpoints and fails open on fetch error
(async function testLoadValidationContext() {
  const savedFetch = global.fetch;
  try {
    const requestedUrls = [];
    cmsLabels.resetValidationContextCache();
    global.fetch = async (url) => {
      requestedUrls.push(url);
      if (url.endsWith("products.json")) return { ok: true, json: async () => ({ products: [] }) };
      if (url.endsWith("catalog-config.json"))
        return { ok: true, json: async () => ({ productOrder: ["a"], bundles: [] }) };
      if (url.endsWith("site-reviews.json"))
        return { ok: true, json: async () => ({ reviews: [] }) };
      if (url.endsWith("quiz.json")) return { ok: true, json: async () => ({ questions: [] }) };
      if (url.endsWith("journal-refs.json"))
        return {
          ok: true,
          json: async () => ({
            posts: [{ id: "p1", title: "Post 1", featuredProductId: "a" }]
          })
        };
      if (url.endsWith("social-feed.json"))
        return { ok: true, json: async () => ({ posts: [{ id: "ugc-1", productId: "a" }] }) };
      return { ok: false };
    };
    const ctx = await cmsLabels.loadValidationContext();
    assert.strictEqual(ctx.liveDataUnavailable, false, "All 6 fetches succeeded -> online");
    assert(requestedUrls.includes("/assets/data/quiz.json"), "Must fetch quiz.json");
    assert(
      requestedUrls.includes("/assets/data/journal-refs.json"),
      "Must fetch journal-refs.json"
    );
    assert(requestedUrls.includes("/assets/data/social-feed.json"), "Must fetch social-feed.json");
    assert.deepStrictEqual(ctx.productOrder, ["a"], "Must load productOrder from catalog-config");
    assert.strictEqual(ctx.journalPosts.length, 1, "Must load journalPosts from journal-refs.json");
    assert.strictEqual(
      ctx.socialFeedPosts.length,
      1,
      "Must load socialFeedPosts from social-feed.json"
    );

    // Fail-open when a fetch fails
    cmsLabels.resetValidationContextCache();
    global.fetch = async () => {
      throw new Error("network down");
    };
    const offlineCtx = await cmsLabels.loadValidationContext();
    assert.strictEqual(
      offlineCtx.liveDataUnavailable,
      true,
      "Failed fetches must set liveDataUnavailable: true"
    );
  } finally {
    cmsLabels.resetValidationContextCache();
    global.fetch = savedFetch;
  }

  console.log("==================================================");
  console.log("Shared CMS Validation Rules: All tests passed.");
  console.log("==================================================");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
