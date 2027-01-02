/**
 * @fileoverview Global Search Suite Unit & Integration Test Suite
 * Tests multi-domain search engine, 2-tier synonym dictionary,
 * tokenization, result ranking, 1-click cart integration, and
 * accessibility contracts across all static and generated pages.
 *
 * Run: node scripts/global-search.test.js
 */

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const ROOT = path.resolve(__dirname, "..");
const siteConfig = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets", "data", "content.json"), "utf8")
);

const { createMockElement, installMockDomGlobals } = require("./lib/mock-dom.js");
const { loadSearchFixtures } = require("./lib/search-test-env.js");

const { window: mockWindow } = installMockDomGlobals();

// Seed fixture catalog, events, search index, and main.js
const { mainJs } = loadSearchFixtures(mockWindow);
/* Surface 4's word list, read rather than re-typed: the compliance section
   below pins the shop-grid tables against it. */
const searchRules = require(path.join(ROOT, "scripts", "lib", "search-enrichment-rules.js"));

let passed = 0;
let failed = 0;

function it(desc, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${desc}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${desc}`);
    console.error(`    ${err.message}`);
  }
}

console.log("Running Global Search Suite unit & integration tests...\n");

// --- SECTION 1: Search Index & Data Compilation ---
console.log("--- 1. Search Index Data Integrity ---");

it("assets/js/search-data.js exists and defines window.YL_SEARCH_INDEX", () => {
  const filePath = path.join(ROOT, "assets", "js", "search-data.js");
  assert.ok(fs.existsSync(filePath), "search-data.js must exist");
  const content = fs.readFileSync(filePath, "utf8");
  assert.ok(
    content.includes("window.YL_SEARCH_INDEX ="),
    "search-data.js must assign window.YL_SEARCH_INDEX"
  );
});

it("search index contains products, journal, events, faq, and synonyms", () => {
  const fixtureIndex = mainJs.getSearchIndex();
  assert.ok(Array.isArray(fixtureIndex.products), "products must be an array");
  assert.ok(
    fixtureIndex.products.length >= 19,
    `products count expected >= 19, got ${fixtureIndex.products.length}`
  );
  assert.ok(Array.isArray(fixtureIndex.journal), "journal must be an array");
  assert.ok(
    fixtureIndex.journal.length >= 2,
    `journal count expected >= 2, got ${fixtureIndex.journal.length}`
  );
  assert.ok(Array.isArray(fixtureIndex.events), "events must be an array");
  assert.ok(
    fixtureIndex.events.length >= 4,
    `events count expected >= 4, got ${fixtureIndex.events.length}`
  );
  assert.ok(Array.isArray(fixtureIndex.faq), "faq must be an array");
  assert.ok(
    fixtureIndex.faq.length >= 5,
    `faq count expected >= 5, got ${fixtureIndex.faq.length}`
  );
  assert.ok(
    typeof fixtureIndex.synonyms === "object" && fixtureIndex.synonyms !== null,
    "synonyms must be an object"
  );
});

it("sw.js caches /assets/js/search-data.js", () => {
  const swPath = path.join(ROOT, "sw.js");
  const content = fs.readFileSync(swPath, "utf8");
  assert.ok(
    content.includes("'/assets/js/search-data.js'"),
    "sw.js ASSETS_TO_CACHE must contain '/assets/js/search-data.js'"
  );
});

// --- SECTION 2: Tokenization & Synonym Expansion ---
console.log("\n--- 2. Tokenization & Synonym Engine ---");

it("tokenizeQuery handles empty, whitespace, and punctuation cleanly", () => {
  assert.deepStrictEqual(mainJs.tokenizeQuery(""), []);
  assert.deepStrictEqual(mainJs.tokenizeQuery("   "), []);
  assert.deepStrictEqual(mainJs.tokenizeQuery(null), []);
  assert.deepStrictEqual(mainJs.tokenizeQuery("Sleep, Salve! & Soak?"), ["sleep", "salve", "soak"]);
});

it("expandTokensWithSynonyms expands 2-tier botanical and concern synonyms", () => {
  /* The fixture is lay vocabulary because the shipped table is: "insomnia"
     and "pain" used to stand here and are medicalQueryTerms words now (brief
     7(b)). The mechanism under test is unchanged. */
  const synonyms = {
    sleep: ["restless", "bedtime", "rest", "night", "lavender", "slumber"],
    muscles: ["sore", "tension", "ache", "arnica", "stiffness", "magnesium"]
  };
  const expandedSleep = mainJs.expandTokensWithSynonyms(["sleep"], synonyms);
  assert.ok(expandedSleep.includes("restless"), "sleep should expand to restless");
  assert.ok(expandedSleep.includes("bedtime"), "sleep should expand to bedtime");
  assert.ok(expandedSleep.includes("lavender"), "sleep should expand to lavender");

  const expandedMuscles = mainJs.expandTokensWithSynonyms(["muscles"], synonyms);
  assert.ok(expandedMuscles.includes("arnica"), "muscles should expand to arnica");
  assert.ok(expandedMuscles.includes("magnesium"), "muscles should expand to magnesium");
});

// --- SECTION 3: Multi-Domain Search Scoring & Retrieval ---
console.log("\n--- 3. Multi-Domain Search Engine Queries ---");

it("searchGlobal('sleep') returns Sleep Salve as top product and relevant soaks", () => {
  const res = mainJs.searchGlobal("sleep");
  assert.ok(res.totalCount > 0, "Query 'sleep' should return results");
  assert.ok(res.products.length > 0, "Query 'sleep' should return products");
  assert.strictEqual(
    res.products[0].id,
    "sleep-salve",
    "Top product for 'sleep' should be sleep-salve"
  );
});

it("searchGlobal('sore muscles') returns Miracle Balm and Frankincense Salve", () => {
  const res = mainJs.searchGlobal("sore muscles");
  assert.ok(res.products.length > 0, "Query 'sore muscles' should return products");
  const productIds = res.products.map((p) => p.id);
  assert.ok(
    productIds.includes("miracle-balm") || productIds.includes("frankincense-salve"),
    "sore muscles query should return miracle-balm or frankincense-salve"
  );
});

it("searchGlobal('calendula') matches botanicals and ingredients", () => {
  const res = mainJs.searchGlobal("calendula");
  assert.ok(res.products.length > 0, "Query 'calendula' should match products with calendula");
  const productIds = res.products.map((p) => p.id);
  assert.ok(productIds.includes("miracle-balm"), "calendula should match miracle-balm");
});

it("searchGlobal('magnesium') matches products", () => {
  const res = mainJs.searchGlobal("magnesium");
  assert.ok(res.totalCount > 0, "Query 'magnesium' should return results");
  assert.ok(res.products.length > 0, "Query 'magnesium' should return products");
});

/* The journal domain of the engine is exercised against a synthetic index, not
   the generated one: whether search-data.js carries articles depends on the
   Journal switch, and an engine test that quietly stops testing anything the
   day a shop owner flips a toggle is worse than no test. */
it("searchGlobal reaches the journal domain (synthetic index)", () => {
  const realIndex = mockWindow.YL_SEARCH_INDEX;
  mockWindow.YL_SEARCH_INDEX = {
    version: "test",
    products: [],
    journal: [
      {
        id: "magnesium-post",
        title: "Why Magnesium Belongs In Your Sleep Salve",
        excerpt: "Magnesium and arnica, and why we reach for them at bedtime.",
        tags: ["magnesium", "sleep"],
        url: "journal.html#magnesium-post"
      }
    ],
    events: [],
    faq: [],
    synonyms: {}
  };
  mainJs._resetState();
  try {
    const res = mainJs.searchGlobal("magnesium");
    assert.ok(res.journal.length > 0, "a matching article must surface in the journal domain");
    assert.ok(
      res.journal.map((j) => j.title).some((t) => t.toLowerCase().includes("magnesium")),
      "the matching article is the one returned"
    );
  } finally {
    mockWindow.YL_SEARCH_INDEX = realIndex;
    mainJs._resetState();
  }
});

it("searchGlobal('market') matches upcoming and past pop-up events", () => {
  const res = mainJs.searchGlobal("market");
  assert.ok(res.events.length > 0, "Query 'market' should return events");
  const eventNames = res.events.map((e) => (e.name || e.title).toLowerCase());
  assert.ok(
    eventNames.some(
      (name) => name.includes("market") || name.includes("fair") || name.includes("festival")
    ),
    "Events results should contain market events"
  );
});

it("searchGlobal('shipping') returns shipping and delivery FAQs", () => {
  const res = mainJs.searchGlobal("shipping");
  assert.ok(res.faq.length > 0, "Query 'shipping' should return FAQ items");
  assert.ok(
    res.faq.some(
      (f) =>
        f.question.toLowerCase().includes("shipping") || f.answer.toLowerCase().includes("shipping")
    ),
    "FAQ results should address shipping"
  );
});

it("searchGlobal with empty query returns empty results object with totalCount: 0", () => {
  const resEmpty = mainJs.searchGlobal("");
  assert.strictEqual(resEmpty.totalCount, 0);
  assert.strictEqual(resEmpty.products.length, 0);
  assert.strictEqual(resEmpty.journal.length, 0);
  assert.strictEqual(resEmpty.events.length, 0);
  assert.strictEqual(resEmpty.faq.length, 0);
});

it("every standalone product result links to products/<id>.html and carries a numeric price", () => {
  // A handful of real, varied queries -- not just one -- so a regression in
  // one product's data doesn't hide behind a single passing query. Curated
  // bundles (id prefixed "bundle-") intentionally link to their shop.html
  // anchor instead -- they have no standalone PDP page -- so they're
  // excluded here rather than asserted against the wrong destination.
  const queries = ["sleep", "sore muscles", "magnesium", "gift card", "bug spray"];
  const seen = [];
  queries.forEach((q) => {
    const res = mainJs.searchGlobal(q);
    res.products.filter((p) => !String(p.id).startsWith("bundle-")).forEach((p) => seen.push(p));
  });
  assert.ok(
    seen.length > 0,
    "at least one standalone product result was returned across the sample queries"
  );
  seen.forEach((p) => {
    assert.ok(
      typeof p.url === "string" && p.url.startsWith(`products/${p.id}.html`),
      `product '${p.id}' must link to products/${p.id}.html, got '${p.url}'`
    );
    assert.ok(
      p.url.indexOf("shop.html#") === -1,
      `product '${p.id}' must not link to the retired shop.html#id anchor form`
    );
    assert.ok(
      typeof p.price === "number" && p.price >= 0,
      `product '${p.id}' must carry a numeric price, got ${JSON.stringify(p.price)}`
    );
  });
});

it("renderNoResultsHtml suggests the full shop and the contact page", () => {
  const html = mainJs.renderNoResultsHtml("zzznonexistentquery");
  assert.ok(html.includes("zzznonexistentquery"), "echoes the searched query back to the shopper");
  assert.ok(html.includes('href="/shop.html"'), "links to the full shop catalog");
  assert.ok(html.includes('href="/contact.html"'), "links to the contact page");
  assert.ok(html.includes("search-empty-suggestions"), "keeps the existing popular-search chips");
});

it("renderNoResultsHtml escapes a hostile query rather than injecting it as markup", () => {
  const html = mainJs.renderNoResultsHtml("<img src=x onerror=alert(1)>");
  assert.ok(
    html.indexOf("<img src=x") === -1,
    "a raw hostile query never reaches the DOM as markup"
  );
  assert.ok(html.indexOf("&lt;img") !== -1, "the query is HTML-escaped instead");
});

// --- SECTION 4: Page Markup, Monoline SVGs & Accessibility Invariants ---
console.log("\n--- 4. Page Markup, Monoline SVGs & Accessibility ---");

const topLevelPages = [
  "index.html",
  "shop.html",
  "about.html",
  "journal.html",
  "events.html",
  "contact.html",
  "faq.html",
  "reviews.html",
  "orders.html",
  "policies.html",
  "privacy.html",
  "terms.html",
  "thank-you.html",
  "welcome.html",
  "404.html"
];

topLevelPages.forEach((pageName) => {
  const pagePath = path.join(ROOT, pageName);
  it(`${pageName} contains search trigger button in header`, () => {
    const html = fs.readFileSync(pagePath, "utf8");
    assert.ok(
      html.includes('id="globalSearchTrigger"'),
      `${pageName} must contain #globalSearchTrigger`
    );
    assert.ok(
      html.includes('aria-controls="global-search-modal"'),
      `${pageName} trigger must declare aria-controls="global-search-modal"`
    );
  });

  it(`${pageName} contains <dialog id="global-search-modal"> with proper ARIA attributes`, () => {
    const html = fs.readFileSync(pagePath, "utf8");
    assert.ok(
      html.includes('id="global-search-modal"'),
      `${pageName} must contain <dialog id="global-search-modal">`
    );
    assert.ok(html.includes('role="combobox"'), `${pageName} input must declare role="combobox"`);
    assert.ok(
      html.includes('id="globalSearchResultCount"'),
      `${pageName} must have #globalSearchResultCount aria-live announcer`
    );
    assert.ok(
      html.includes('aria-live="polite"'),
      `${pageName} announcer must declare aria-live="polite"`
    );
  });

  it(`${pageName} omits eager search-data.js and webmcp-tools.js script tags`, () => {
    const html = fs.readFileSync(pagePath, "utf8");
    assert.ok(
      !/<script[^>]+src="[^"]*search-data\.js[^"]*"/i.test(html),
      `${pageName} must NOT include an eager search-data.js script tag`
    );
    assert.ok(
      !/<script[^>]+src="[^"]*webmcp-tools\.js[^"]*"/i.test(html),
      `${pageName} must NOT include an eager webmcp-tools.js script tag`
    );
  });

  it(`${pageName} global-search-modal uses 100% monoline SVGs without system emojis in chips`, () => {
    const html = fs.readFileSync(pagePath, "utf8");
    const chipsMatch = html.match(
      /<div class="global-search-chips-section"[\s\S]*?<\/div>\s*<\/div>/
    );
    assert.ok(chipsMatch, `${pageName} must contain global-search-chips-section`);
    const chipsHtml = chipsMatch[0];
    assert.ok(
      chipsHtml.includes('<svg class="yl-icon"'),
      `${pageName} search chips must use <svg class="yl-icon">`
    );
    assert.ok(
      !/[🌿⚡💧🦟🎁📅]/u.test(chipsHtml),
      `${pageName} search chips must NOT contain system emojis`
    );
  });
});

// Check every PDP file (one per product in products.json)
console.log("\n--- 5. Generated PDP Pages Global Search Integration ---");

const pdpDir = path.join(ROOT, "products");
const pdpFiles = fs.readdirSync(pdpDir).filter((f) => f.endsWith(".html"));

const PRODUCT_COUNT = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets", "data", "products.json"), "utf8")
).products.length;
it(`Found ${PRODUCT_COUNT} generated product PDP HTML files (found ${pdpFiles.length})`, () => {
  assert.strictEqual(pdpFiles.length, PRODUCT_COUNT);
});

pdpFiles.forEach((pdpFile) => {
  const pdpPath = path.join(pdpDir, pdpFile);
  it(`PDP ${pdpFile} contains #globalSearchTrigger and #global-search-modal dialog`, () => {
    const html = fs.readFileSync(pdpPath, "utf8");
    assert.ok(
      html.includes('id="globalSearchTrigger"'),
      `${pdpFile} must contain #globalSearchTrigger`
    );
    assert.ok(
      html.includes('id="global-search-modal"'),
      `${pdpFile} must contain #global-search-modal`
    );
    assert.ok(
      !/<script[^>]+src="[^"]*search-data\.js[^"]*"/i.test(html),
      `${pdpFile} must NOT include an eager search-data.js script tag`
    );
    assert.ok(
      !/<script[^>]+src="[^"]*webmcp-tools\.js[^"]*"/i.test(html),
      `${pdpFile} must NOT include an eager webmcp-tools.js script tag`
    );
    assert.ok(
      !/[🌿⚡💧🦟🎁📅]/u.test(
        html.match(/<dialog id="global-search-modal"[\s\S]*?<\/dialog>/)?.[0] || ""
      ),
      `${pdpFile} modal must not contain emojis`
    );
  });
});

// --- SECTION 6: Inline Variant Chip Picker Unit Contracts ---
console.log("\n--- 6. Search Inline Variant Chip Picker (R2) ---");

it("formatVariantChipLabel computes delta prices and formats labels accurately", () => {
  const frankincense = {
    id: "frankincense-salve",
    name: "Frankincense Salve",
    price: 19.99,
    variants: {
      name: "Size",
      options: [
        { label: "2oz", priceDelta: 0 },
        { label: "1oz", priceDelta: -6 }
      ]
    }
  };

  assert.strictEqual(
    mainJs.formatVariantChipLabel(frankincense, frankincense.variants.options[0]),
    "2oz - $19.99"
  );
  assert.strictEqual(
    mainJs.formatVariantChipLabel(frankincense, frankincense.variants.options[1]),
    "1oz - $13.99"
  );

  const tankTop = {
    id: "tank-top",
    name: "Tank Top",
    price: 30.0,
    variants: {
      name: "Size",
      options: [
        { label: "S", priceDelta: 0, soldOut: true },
        { label: "M", priceDelta: 0 },
        { label: "L", priceDelta: 0 }
      ]
    }
  };

  assert.strictEqual(mainJs.formatVariantChipLabel(tankTop, tankTop.variants.options[0]), "S");
  assert.strictEqual(mainJs.formatVariantChipLabel(tankTop, tankTop.variants.options[1]), "M");

  const giftCard = {
    id: "yallternative-gift-card",
    name: "Gift Card",
    price: 10.0,
    variants: {
      name: "Amount",
      options: [
        { label: "$10", priceDelta: 0 },
        { label: "$25", priceDelta: 15 },
        { label: "$50", priceDelta: 40 }
      ]
    }
  };

  assert.strictEqual(mainJs.formatVariantChipLabel(giftCard, giftCard.variants.options[1]), "$25");
  assert.strictEqual(mainJs.formatVariantChipLabel(giftCard, giftCard.variants.options[2]), "$50");
});

it("renderVariantChipsHtml emits accessible radiogroup with ARIA roles, chips, and price deltas", () => {
  const frankincense = {
    id: "frankincense-salve",
    name: "Frankincense Salve",
    price: 19.99,
    variants: {
      name: "Size",
      options: [
        { label: "2oz", priceDelta: 0 },
        { label: "1oz", priceDelta: -6 }
      ]
    }
  };

  const html = mainJs.renderVariantChipsHtml(frankincense);
  assert.ok(html.includes('role="radiogroup"'), "Variant picker must declare role='radiogroup'");
  assert.ok(
    html.includes('aria-label="Size for Frankincense Salve"'),
    "Radiogroup must declare descriptive aria-label"
  );
  assert.ok(html.includes('role="radio"'), "Variant chips must declare role='radio'");
  assert.ok(html.includes('aria-checked="false"'), "Variant chips must declare aria-checked");
  assert.ok(html.includes('data-variant-name="Size"'), "Chips must carry data-variant-name");
  assert.ok(html.includes('data-variant-label="1oz"'), "Chips must carry data-variant-label");
  assert.ok(html.includes('data-variant-delta="-6"'), "Chips must carry data-variant-delta");
  assert.ok(html.includes('data-price="13.99"'), "Chips must carry calculated unit data-price");
  assert.ok(html.includes("1oz - $13.99"), "1oz chip must display formatted price label");
});

it("renderVariantChipsHtml handles sold-out options with disabled state and class", () => {
  const tankTop = {
    id: "tank-top",
    name: "Tank Top",
    price: 30.0,
    variants: {
      name: "Size",
      options: [
        { label: "S", priceDelta: 0, soldOut: true },
        { label: "M", priceDelta: 0 }
      ]
    }
  };

  const html = mainJs.renderVariantChipsHtml(tankTop);
  assert.ok(html.includes("is-sold-out"), "Sold out option must include .is-sold-out class");
  assert.ok(
    html.includes('disabled aria-disabled="true"'),
    "Sold out option must include disabled and aria-disabled attributes"
  );
  assert.ok(html.includes("S (Sold Out)"), "Sold out chip must display (Sold Out) text");
});

it("renderVariantChipsHtml returns empty string for single-option or non-variant items", () => {
  const singleItem = {
    id: "sleep-salve",
    name: "Sleep Salve",
    price: 18.0,
    variants: null
  };
  assert.strictEqual(mainJs.renderVariantChipsHtml(singleItem), "");
});

// --- SECTION 7: FDA Compliance -- the shop-grid synonym table is query-side
// only ---
//
// The shop's product claims live on the page: the FDA reads what shoppers
// see, not what they type. Symptom/condition words (eczema, arthritis,
// insomnia, sore muscles, anxiety...) are allowed to exist ONLY inside the
// query-time synonym table (SYNONYM_GROUPS / CATEGORY_TERMS, declared
// inside buildFilters() in assets/js/main.js) so a shopper's own wording
// still finds a real cosmetic product -- never inside the product data
// itself, and never in visible copy like search chips, the search
// placeholder, or the no-results suggestions. This section checks both
// halves of that rule: that the table stays query-side-only by construction
// (nothing outside buildFilters() ever reads it), and that the page copy
// stays clean of condition words regardless of who last touched it.
console.log("\n--- 7. FDA Compliance: Query-Side-Only Synonym Table ---");

const shopSearchEngineSrc = fs.readFileSync(
  path.join(ROOT, "assets", "js", "shop-search-engine.js"),
  "utf8"
);
const shopFiltersSrc = fs.readFileSync(path.join(ROOT, "assets", "js", "shop-filters.js"), "utf8");

function findMatchingBraceEnd(src, openBraceIdx) {
  let depth = 0;
  for (let i = openBraceIdx; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

it("SYNONYM_GROUPS and CATEGORY_TERMS (shop search engine table) are referenced only inside makeShopSearchEngine() -- query time, not product-rendering time", () => {
  const fnStart = shopSearchEngineSrc.indexOf("function makeShopSearchEngine(");
  assert.ok(fnStart !== -1, "makeShopSearchEngine() must exist in shop-search-engine.js");
  const braceStart = shopSearchEngineSrc.indexOf("{", fnStart);
  const fnEnd = findMatchingBraceEnd(shopSearchEngineSrc, braceStart);
  assert.ok(fnEnd !== -1, "could not find the end of makeShopSearchEngine()");

  ["SYNONYM_GROUPS", "CATEGORY_TERMS", "SYNONYM_MAP"].forEach((identifier) => {
    const totalOccurrences = shopSearchEngineSrc.split(identifier).length - 1;
    const withinEngine = shopSearchEngineSrc.slice(fnStart, fnEnd).split(identifier).length - 1;
    assert.strictEqual(
      totalOccurrences,
      withinEngine,
      `${identifier} appears ${totalOccurrences} time(s) in shop-search-engine.js but only ${withinEngine} inside makeShopSearchEngine() -- ` +
        "it must never be read from product-rendering code, only from the lazy query-time search engine"
    );
    assert.strictEqual(
      shopFiltersSrc.includes(identifier),
      false,
      `${identifier} must not remain inline in shop-filters.js`
    );
  });
});

/* Words that may not be wired to a product on ANY surface, query side
   included. This used to be a hand-typed twelve, with a comment reasoning that
   "eczema"/"arthritis"/"insomnia" were "established, precedented
   cosmetic-adjacent wellness vocabulary" and could stay. The legal brief of
   2026-09-04 rejects that reasoning at section 7(b): a named disease is a named
   disease, and eczema-in / psoriasis-out was an asymmetry with no principle
   behind it. The list is now READ from the rules module rather than re-typed,
   so surface 4 and this gate cannot drift apart -- adding a word to the router
   automatically forbids wiring it to a jar. */
const ROUTER_WORDS = searchRules.MEDICAL_QUERY_TERMS.map((e) => e.term);

/* The shop-grid table is PARSED rather than grepped. The old version searched
   the raw source slice for a substring, which was fine for a list of twelve
   long words and is not fine for a list of thirty-three that includes "heal",
   "treat", "pain", "tick" and "bite": a substring check on source text finds
   those inside prose, inside comments and inside innocent longer words, and
   the failure mode of a gate that cries wolf is that somebody deletes it. The
   two tables are declared as plain literals, so evaluating the slice gives the
   real objects, and the rules module's own containsPhrase() does the
   whole-word match the router itself uses. */
function loadShopGridTables() {
  const fnStart = shopSearchEngineSrc.indexOf("function makeShopSearchEngine(");
  const braceStart = shopSearchEngineSrc.indexOf("{", fnStart);
  const fnEnd = findMatchingBraceEnd(shopSearchEngineSrc, braceStart);
  const tableStart = shopSearchEngineSrc.indexOf("var SYNONYM_GROUPS", fnStart);
  const tableEnd = shopSearchEngineSrc.indexOf("var SYNONYM_MAP = new Map()", tableStart);
  assert.ok(tableStart > -1 && tableEnd > tableStart && tableEnd < fnEnd, "table slice located");
  return new Function(
    shopSearchEngineSrc.slice(tableStart, tableEnd) +
      "\nreturn { SYNONYM_GROUPS: SYNONYM_GROUPS, CATEGORY_TERMS: CATEGORY_TERMS };"
  )();
}

it("the shop-grid synonym table wires no medicalQueryTerms word to a product", () => {
  const tables = loadShopGridTables();
  const offenders = [];
  tables.SYNONYM_GROUPS.forEach((group, i) => {
    group.forEach((member) => {
      ROUTER_WORDS.forEach((word) => {
        if (searchRules.containsPhrase(member, word)) {
          offenders.push(`SYNONYM_GROUPS[${i}] "${member}" <- "${word}"`);
        }
      });
    });
  });
  Object.keys(tables.CATEGORY_TERMS).forEach((key) => {
    ROUTER_WORDS.forEach((word) => {
      if (searchRules.containsPhrase(key, word)) {
        offenders.push(`CATEGORY_TERMS["${key}"] <- "${word}"`);
      }
    });
  });
  assert.deepStrictEqual(
    offenders,
    [],
    "CATEGORY_TERMS maps a typed phrase straight onto PRODUCT IDS, so a router word as a key " +
      "is a literal disease-to-product mapping in a shipped file (brief 7(b), C-657/11 para 58). " +
      "Recognise the word in the router; never wire it to a jar. Offenders: " +
      offenders.join(", ")
  );
});

/* The owner's own copy is judged by a much shorter list, and deliberately so.
   This one is hers -- scripts/lib/search-enrichment-rules.js says in its header
   that products.json is never filtered or rewritten -- and the router list
   holds words her live listings legitimately contain ("Y'all Heal Now", the bug
   spray's "mosquito repellent"). Those are the 2026-09-01 review's business,
   not a test's. What a test can hold is the severe end. */
const NEVER_EVEN_QUERY_SIDE = [
  "wound",
  "infection",
  "psoriasis",
  "cure",
  "cures",
  "curing",
  "treats",
  "treatment",
  "diagnose",
  "diagnosis",
  "prescription"
];

it("assets/data/products.json never carries a severe medical-claim word in shopper-facing fields", () => {
  const products = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets", "data", "products.json"), "utf8")
  );
  const offenders = [];
  (products.products || []).forEach((p) => {
    const shopperFacingText = [
      p.name,
      p.blurb,
      ...(p.keywords || []),
      ...(p.ingredients || []),
      ...(p.tags || [])
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    NEVER_EVEN_QUERY_SIDE.forEach((word) => {
      if (shopperFacingText.indexOf(word) !== -1) offenders.push(`${p.id}: "${word}"`);
    });
  });
  assert.deepStrictEqual(
    offenders,
    [],
    `product-facing copy must never carry a medical claim word: ${offenders.join(", ")}`
  );
});

const CONDITION_WORDS = [
  "eczema",
  "arthritis",
  "insomnia",
  "anxiety",
  "psoriasis",
  "dermatitis",
  "infection",
  "disease"
];

it("no global-search chip, placeholder or no-results suggestion names a symptom or condition", () => {
  // These ARE allowed as query-side synonyms (that's the whole point of the
  // table above) but must never surface as visible copy the FDA would read
  // as a claim about what a product treats.

  const offenders = [];

  // The #shopSearch (shop-grid) and #globalSearchInput (modal) placeholders.
  const placeholderSources = [
    { file: "shop.html", pattern: /id="shopSearch"[^>]*placeholder="([^"]*)"/ },
    { file: "index.html", pattern: /id="globalSearchInput"[^>]*placeholder="([^"]*)"/ }
  ];
  placeholderSources.forEach(({ file, pattern }) => {
    const html = fs.readFileSync(path.join(ROOT, file), "utf8");
    const match = html.match(pattern);
    assert.ok(match, `${file} must still declare its search placeholder`);
    const text = match[1].toLowerCase();
    CONDITION_WORDS.forEach((word) => {
      if (text.indexOf(word) !== -1) offenders.push(`${file} placeholder: "${word}"`);
    });
  });

  // The no-results suggestion chips + empty-state copy rendered by the
  // modal's own renderNoResultsHtml(), exercised exactly the way a shopper
  // would trigger it (a query with zero matches).
  const noResultsHtml = mainJs.renderNoResultsHtml("zzzznonexistentquery");
  CONDITION_WORDS.forEach((word) => {
    if (noResultsHtml.toLowerCase().indexOf(word) !== -1) {
      offenders.push(`renderNoResultsHtml() chip/copy: "${word}"`);
    }
  });

  assert.deepStrictEqual(
    offenders,
    [],
    "visible search copy must never name a symptom/condition -- found: " + offenders.join(", ")
  );
});

// =====================================================================
// SECTION 8: Shopper vocabulary for every product, including the
// coming-soon line (bath tea, sugar scrub, whipped body butter, the two
// clearing mists). The synonym table lives in scripts/build-site-data.js
// and ships in search-data.js; these queries are what real shoppers type
// (Etsy/Google vocabulary, misspellings, gift intent, scent families).
// =====================================================================

const EXPECT_TOP = {
  "bath tea": "bath-tea",
  "tub tea": "bath-tea",
  "herbal bath": "bath-tea",
  "sugar scrub": "sugar-scrub",
  "body scrub": "sugar-scrub",
  exfoliate: "sugar-scrub",
  "whipped butter": "whipped-body-butter",
  "body butter": "shea-butter",
  lotion: "shea-butter",
  "porch sweep": "porch-sweep-spray",
  "house blessing": "porch-sweep-spray",
  "spell jar": "protection-keychain",
  keychain: "protection-keychain",
  "key ring": "protection-keychain",
  "beard oil": "beard-salve",
  mustache: "beard-salve",
  "t-shirt": "unisex-tshirt",
  tee: "unisex-tshirt",
  "tank top": "tank-top",
  merch: "unisex-tshirt",
  unscented: "miracle-balm",
  "fragrance free": "miracle-balm",
  kids: "miracle-balm",
  "hand scrub": "hand-scrub",
  "tired legs": "backroad-soak",
  "after the gym": "backroad-soak",
  "wind down": "sleep-salve",
  skeeters: "bug-spray",
  "deet free": "bug-spray",
  "body oil": "shimmer-oil",
  glitter: "shimmer-oil",
  sparkle: "shimmer-oil",
  "epson salt": "lavender-soak",
  frankinsense: "frankincense-salve",
  "shay butter": "shea-butter",
  salve: "frankincense-salve",
  balm: "frankincense-salve",
  "bath salts": "lavender-soak",
  "foot soak": "lavender-soak",
  witchy: "protection-keychain",
  protection: "protection-keychain",
  goth: "tank-top",
  floral: "bath-tea",
  "gift card": "yallternative-gift-card",
  "gift for him": "yallternative-gift-card",
  "pride gift": "bundle-pride-set",
  /* WAS `insomnia: "sleep-salve"` and `eczema: "shea-butter"`, with the note
     "condition words are translated at query time only". Since 2026-09-04 they
     are not translated at all: both are medicalQueryTerms words that map to no
     product (brief 7(b)), and the pin that they now find NOTHING lives in
     EXPECT_NOTHING below. LAY symptom vocabulary is what stays here. */
  restless: "sleep-salve",
  "itchy skin": "shea-butter",
  "sore muscles": "backroad-soak"
};

const EXPECT_TOP3 = {
  "room spray": ["porch-sweep-spray", "cleansing-spray"],
  "smudge spray": ["porch-sweep-spray", "cleansing-spray"],
  "sage spray": ["cleansing-spray"],
  "linen spray": ["porch-sweep-spray", "cleansing-spray"],
  "clearing mist": ["cleansing-spray", "porch-sweep-spray"],
  "pillow spray": ["porch-sweep-spray", "cleansing-spray"],
  /* "ritual" matches the Ritual & Home category (cleansing-spray, porch-sweep-spray)
     plus protection-keychain (Tier 1 protection/spell group). After 669f77f updated
     the Not Today, Satan spell bottle copy to "intention bottle", Porch Sweep
     (category: "ritual") sits back in the top 3. */
  ritual: ["protection-keychain", "cleansing-spray", "porch-sweep-spray"],
  vegan: ["bug-spray", "cleansing-spray", "hand-scrub"],
  "plant based": ["bug-spray"],
  bourbon: ["hand-scrub", "beard-salve"],
  citrus: ["shimmer-oil", "sugar-scrub", "whipped-body-butter"],
  "chapped lips": ["miracle-balm", "frankincense-salve"],
  woodsy: ["frankincense-salve", "beard-salve"],
  "cracked heels": ["shea-butter", "frankincense-salve"],
  chapstick: ["frankincense-salve", "miracle-balm"],
  "stocking stuffer": ["yallternative-gift-card"],
  "self care gift": ["yallternative-gift-card"],
  lavendar: ["lavender-soak", "sleep-salve"]
};

/* The other half of the change that took "insomnia" and "eczema" out of
   EXPECT_TOP. A medicalQueryTerms word must find nothing at all in the engine
   -- the note is what answers it (brief 7(b), 7(c)) -- and the lay phrase
   beside it in EXPECT_TOP must still find the same shelf it always did. */
const EXPECT_NOTHING = [
  "insomnia",
  "eczema",
  "anxiety",
  "arthritis",
  "psoriasis",
  "wound",
  // the pest words, on the router since 2026-09-04 (brief 7(g), FIFRA)
  "mosquito",
  "mosquitoes",
  "ticks",
  "mosquito bites"
];

EXPECT_NOTHING.forEach((query) => {
  it(`searchGlobal('${query}') is a router word and returns no product`, () => {
    const ids = (mainJs.searchGlobal(query).products || []).map((prod) => prod.id);
    assert.deepStrictEqual(ids, [], `'${query}' must map to no product, got [${ids.join(", ")}]`);
  });
});

Object.keys(EXPECT_TOP).forEach((query) => {
  it(`searchGlobal('${query}') ranks ${EXPECT_TOP[query]} first`, () => {
    const res = mainJs.searchGlobal(query);
    const ids = (res.products || []).map((prod) => prod.id);
    assert.strictEqual(
      ids[0],
      EXPECT_TOP[query],
      `expected ${EXPECT_TOP[query]} first for "${query}", got [${ids.join(", ")}]`
    );
  });
});

Object.keys(EXPECT_TOP3).forEach((query) => {
  it(`searchGlobal('${query}') surfaces ${EXPECT_TOP3[query].join("+")} in the top 3`, () => {
    const res = mainJs.searchGlobal(query);
    const top3 = (res.products || []).slice(0, 3).map((prod) => prod.id);
    EXPECT_TOP3[query].forEach((id) => {
      assert.ok(
        top3.includes(id),
        `expected ${id} in top 3 for "${query}", got [${top3.join(", ")}]`
      );
    });
  });
});

it("coming-soon intent ('coming soon', 'preorder', 'waitlist', 'new arrivals') returns only upcoming products first", () => {
  const upcoming = new Set(
    (global.window.YL_SEARCH_INDEX.products || [])
      .filter((prod) => prod.comingSoon)
      .map((prod) => prod.id)
  );
  assert.ok(upcoming.size >= 3, "fixture: expected at least three coming-soon products");
  ["coming soon", "preorder", "waitlist", "new arrivals"].forEach((query) => {
    const top3 = (mainJs.searchGlobal(query).products || []).slice(0, 3).map((prod) => prod.id);
    assert.strictEqual(top3.length, 3, `"${query}" should return at least three products`);
    top3.forEach((id) => {
      assert.ok(upcoming.has(id), `"${query}" top result ${id} is not a coming-soon product`);
    });
  });
});

it("market / meet-up queries surface the in-person FAQ answer and an event", () => {
  ["pop up", "market", "where can i meet you"].forEach((query) => {
    const res = mainJs.searchGlobal(query);
    const faqTitles = (res.faq || []).map((f) => (f.question || f.title || "").toLowerCase());
    assert.ok(
      faqTitles.some((t) => t.indexOf("meet you in person") !== -1),
      `"${query}" should surface the in-person FAQ, got [${faqTitles.join(" | ")}]`
    );
    assert.ok((res.events || []).length > 0, `"${query}" should surface at least one event`);
  });
});

it("shipped synonym table: every entry is a non-empty string and no group carries a treatment claim word", () => {
  const synonyms = global.window.YL_SEARCH_INDEX.synonyms || {};
  /* WAS an eleven-word hand-typed list with the note "'treat yourself' is a
     gift phrase, so bare 'treat' is not banned". The 2026-09-04 brief closes
     that: "treat" is a 21 USC 321(g)(1)(B) verb wherever it stands, the phrase
     left `gift_cards` in the same commit as the disease words, and the ban list
     here is the router's own thirty-three, read rather than re-typed. Keys are
     checked as well as terms -- a key IS a synonym, the build's
     buildSearchSynonyms() tokenises it into the query alongside its group. */
  const banned = ROUTER_WORDS;
  const offenders = [];
  Object.keys(synonyms).forEach((key) => {
    assert.ok(
      Array.isArray(synonyms[key]) && synonyms[key].length > 0,
      `synonym group "${key}" must be a non-empty array`
    );
    synonyms[key].forEach((entry) => {
      assert.ok(
        typeof entry === "string" && entry.trim().length > 0,
        `synonym group "${key}" has an empty entry`
      );
      banned.forEach((word) => {
        if (searchRules.containsPhrase(entry, word)) {
          offenders.push(key + ': "' + entry + '" <- "' + word + '"');
        }
      });
    });
    banned.forEach((word) => {
      if (searchRules.containsPhrase(key.replace(/_/g, " "), word)) {
        offenders.push("key " + key + ' <- "' + word + '"');
      }
    });
  });
  assert.deepStrictEqual(
    offenders,
    [],
    "assets/js/search-data.js wires a medicalQueryTerms word to a product group. " +
      "Surface 4 recognises those words and maps them to NO product (brief 7(b), 7(c)); " +
      "a synonym entry maps one to a jar. Offenders: " +
      offenders.join(", ")
  );
  assert.ok(
    Object.keys(synonyms).length >= 45,
    "expected the expanded synonym table (45+ groups), got " + Object.keys(synonyms).length
  );
});

// =====================================================================
// SECTION 9: Popular-search chips are CMS copy (content.json "search").
// The build renders them into every page and the PDP template; main.js
// renders the same list in the no-results state. Both must stay in step
// and neither may put a condition word on screen.
// =====================================================================

const buildModule = require(path.join(ROOT, "scripts", "build-site-data.js"));

it("main.js and the build share an identical search-chip icon set", () => {
  assert.deepStrictEqual(
    Object.keys(mainJs.SEARCH_CHIP_ICONS).sort(),
    Object.keys(buildModule.SEARCH_CHIP_ICONS).sort(),
    "icon names differ between assets/js/main.js and scripts/build-site-data.js"
  );
  Object.keys(mainJs.SEARCH_CHIP_ICONS).forEach((k) => {
    assert.strictEqual(
      mainJs.SEARCH_CHIP_ICONS[k],
      buildModule.SEARCH_CHIP_ICONS[k],
      "icon markup for " + k + " differs"
    );
  });
  assert.deepStrictEqual(
    mainJs.DEFAULT_SEARCH_CHIPS,
    buildModule.DEFAULT_SEARCH_CHIPS,
    "default chips differ"
  );
});

it("content.json search.popularChips is valid CMS copy and names no condition", () => {
  const chips = (siteConfig.search && siteConfig.search.popularChips) || [];
  chips.forEach((c) => {
    assert.ok(c.label && c.query, "chip needs label and query: " + JSON.stringify(c));
    assert.ok(buildModule.SEARCH_CHIP_ICONS[c.icon], "unknown chip icon: " + c.icon);
    CONDITION_WORDS.forEach((w) => {
      assert.ok(
        c.label.toLowerCase().indexOf(w) === -1,
        "chip label names a condition: " + c.label
      );
    });
  });
  // The build resolves the same list the page renders.
  const cfg = buildModule.getSearchConfig(siteConfig);
  assert.deepStrictEqual(
    cfg.popularChips.map((c) => c.query),
    chips.length
      ? chips.slice(0, 8).map((c) => c.query.trim())
      : buildModule.DEFAULT_SEARCH_CHIPS.map((c) => c.query),
    "getSearchConfig() must keep the CMS chip order, and an empty list means the built-in chips"
  );
  // And falls back to the built-in six when the CMS list is empty or missing.
  assert.deepStrictEqual(
    buildModule.getSearchConfig({}).popularChips,
    buildModule.DEFAULT_SEARCH_CHIPS
  );
  assert.deepStrictEqual(
    buildModule.getSearchConfig({ search: { popularChips: [{ label: " ", query: "x" }] } })
      .popularChips,
    buildModule.DEFAULT_SEARCH_CHIPS
  );
  assert.strictEqual(
    buildModule.getSearchConfig({
      search: { popularChips: [{ label: "A", query: "a", icon: "nope" }] }
    }).popularChips[0].icon,
    "sparkle"
  );
});

it("every page and PDP renders the CMS chips inside the search.chips markers with no condition word", () => {
  const cfg = buildModule.getSearchConfig(siteConfig);
  const expectedQueries = cfg.popularChips.map((c) => c.query);
  const pages = fs
    .readdirSync(ROOT)
    .filter((f) => f.endsWith(".html") && f !== "offline.html")
    .concat(
      fs
        .readdirSync(path.join(ROOT, "products"))
        .filter((f) => f.endsWith(".html"))
        .map((f) => "products/" + f)
    );
  assert.ok(pages.length >= 20, "expected top-level pages plus PDPs, got " + pages.length);
  pages.forEach((page) => {
    const html = fs.readFileSync(path.join(ROOT, page), "utf8");
    const list = /<div class="global-search-chips-list"[^>]*>([\s\S]*?)<\/div>/.exec(html);
    assert.ok(list, page + ": search chip list missing");
    const queries = [];
    const re = /data-search-query="([^"]*)"><svg[\s\S]*?<span>([^<]*)<\/span>/g;
    let m;
    while ((m = re.exec(list[1]))) {
      queries.push(m[1]);
      CONDITION_WORDS.forEach((w) => {
        assert.ok(
          m[2].toLowerCase().indexOf(w) === -1,
          page + ': chip "' + m[2] + '" names a condition'
        );
      });
    }
    assert.deepStrictEqual(queries, expectedQueries, page + ": chips do not match content.json");
    if (page.indexOf("products/") !== 0) {
      assert.ok(
        /<!--YL:search\.chips-->/.test(list[1]),
        page + ": chips are not wrapped in the YL:search.chips marker"
      );
    }
  });
});

it("main.js no-results chips follow window.YL_CONTENT.search and fall back to the defaults", () => {
  const saved = mockWindow.YL_CONTENT;
  mockWindow.YL_CONTENT = {
    search: { popularChips: [{ label: "Porch Mists", query: "room spray", icon: "leaf" }] }
  };
  let html = mainJs.renderNoResultsHtml("zzz");
  assert.ok(html.indexOf('data-search-query="room spray"') !== -1, "CMS chip not rendered");
  assert.ok(html.indexOf("Porch Mists") !== -1);
  assert.ok(
    html.indexOf('data-search-query="sleep"') === -1,
    "defaults leaked in beside the CMS list"
  );
  mockWindow.YL_CONTENT = {
    search: { popularChips: [{ label: "<b>x</b>", query: '"><i>', icon: "moon" }] }
  };
  html = mainJs.renderNoResultsHtml("zzz");
  assert.ok(
    html.indexOf("<b>x</b>") === -1 && html.indexOf("<i>") === -1,
    "chip copy must be escaped"
  );
  mockWindow.YL_CONTENT = undefined;
  html = mainJs.renderNoResultsHtml("zzz");
  mainJs.DEFAULT_SEARCH_CHIPS.forEach((c) => {
    assert.ok(
      html.indexOf('data-search-query="' + c.query + '"') !== -1,
      "default chip missing: " + c.query
    );
  });
  mockWindow.YL_CONTENT = saved;
});

// ---------------------------------------------------------------------------
// The enrichment bot cannot re-rank the shop.
//
// assets/data/search-enrichment.json is empty in the repo -- the bot owns it
// and writes it on main -- so nothing above this line exercises the merge. The
// fixture is a real enrichment run: authored against the live catalogue, put
// through the bot's own screening (which dropped a FIFRA pest name and two
// duplicates of the owner's keywords) and accepted by the build vote entry by
// entry.
//
// Loaded into the index at the old weight, it broke six of the pins above --
// 'balm', 'goth', 'gift for him', 'itchy skin', 'vegan', 'chapped lips' --
// which is exactly what happened to the bot's first successful run on main.
// Bot words are recall only now: they score nothing at all for a product any
// of the owner's own fields already matched.
// ---------------------------------------------------------------------------
{
  const fixture = JSON.parse(
    fs.readFileSync(path.join(ROOT, "scripts", "fixtures", "search-enrichment-sample.json"), "utf8")
  );
  const index = mainJs.getSearchIndex();
  const products = index.products || [];
  const saved = new Map();
  products.forEach(function (p) {
    saved.set(p.id, p.autoKeywords);
    const entry = fixture[p.id];
    if (entry) p.autoKeywords = entry.keywords.slice();
  });

  const applied = products.filter(function (p) {
    return Array.isArray(p.autoKeywords) && p.autoKeywords.length;
  }).length;
  it("the enrichment fixture reaches the index", () => {
    assert.ok(applied >= 19, `expected >= 19 enriched products, got ${applied}`);
  });

  const savedAutoSyns = index.autoSynonyms;
  index.autoSynonyms = {
    sleep: ["bedtime bath", "night soak", "nighttime soak", "bedtime lotion", "night owl"],
    goth: ["goth charm", "goth keychain", "goth spell bottle"]
  };
  if (typeof mainJs._resetRuntimeCachesForTest === "function") {
    mainJs._resetRuntimeCachesForTest();
  }

  /* The curated rankings the bot's first run overturned. Each one is a query
     whose winner the owner's own words decide. */
  [
    ["balm", "frankincense-salve"],
    ["goth", "tank-top"],
    ["gift for him", "yallternative-gift-card"],
    ["itchy skin", "shea-butter"],
    ["sore muscles", "backroad-soak"],
    ["sleep", "sleep-salve"]
  ].forEach(function (row) {
    const query = row[0];
    const expected = row[1];
    it(`enrichment does not move '${query}' off ${expected}`, () => {
      const ids = (mainJs.searchGlobal(query).products || []).map((prod) => prod.id);
      assert.strictEqual(
        ids[0],
        expected,
        `'${query}' should still rank ${expected} first, got [${ids.slice(0, 4).join(", ")}]`
      );
    });
  });

  it("bot autoSynonyms still provide reverse recall when shopper types a bot phrase", () => {
    const ids = (mainJs.searchGlobal("night owl").products || []).map((prod) => prod.id);
    assert.ok(
      ids.indexOf("sleep-salve") !== -1,
      `'night owl' should surface sleep-salve via reverse autoSynonyms, got [${ids.slice(0, 5).join(", ")}]`
    );
  });

  /* ...and the other half of the bargain: a shopper who types the words only
     the bot thought of still finds the product. Every phrase below was checked
     against the whole catalogue -- name, keywords, tags, concerns, blurb,
     scent, ingredients, category, for all twenty products -- and appears in
     none of it, and each was checked to FAIL with the fixture withheld -- the
     engine's own typo tolerance already rescues near-misses like "frankinsense"
     and "deoderant", so those would have passed either way and prove nothing.
     These three do not. That is the recall this field exists for, and it is
     why the answer to the re-ranking was to move the bot's words rather than
     throw them away. */
  [
    ["misquito", "bug-spray"],
    ["tanktop", "tank-top"],
    ["giftcard", "yallternative-gift-card"]
  ].forEach(function (row) {
    const query = row[0];
    const expected = row[1];
    it(`enrichment makes '${query}' find ${expected}`, () => {
      const hits = (mainJs.searchGlobal(query).products || []).map(function (prod) {
        return prod.id;
      });
      assert.ok(
        hits.indexOf(expected) !== -1,
        `'${query}' should surface ${expected}, got [${hits.slice(0, 5).join(", ")}]`
      );
    });
  });

  products.forEach(function (p) {
    p.autoKeywords = saved.get(p.id);
  });
  index.autoSynonyms = savedAutoSyns;
  if (typeof mainJs._resetRuntimeCachesForTest === "function") {
    mainJs._resetRuntimeCachesForTest();
  }
}

// --- SECTION 14: On-Demand Search Index & Feature-Gated WebMCP Loader ---
console.log("\n--- 14. On-Demand Search Index & Feature-Gated WebMCP Loader ---");

it("Zero storefront HTML pages (root, products, journal) eagerly include search-data.js or webmcp-tools.js", () => {
  const rootHtml = fs
    .readdirSync(ROOT)
    .filter((f) => f.endsWith(".html"))
    .map((f) => path.join(ROOT, f));
  const productHtml = fs
    .readdirSync(path.join(ROOT, "products"))
    .filter((f) => f.endsWith(".html"))
    .map((f) => path.join(ROOT, "products", f));
  const journalDir = path.join(ROOT, "journal");
  const journalHtml = fs.existsSync(journalDir)
    ? fs
        .readdirSync(journalDir)
        .filter((f) => f.endsWith(".html"))
        .map((f) => path.join(journalDir, f))
    : [];
  const allHtml = rootHtml.concat(productHtml, journalHtml);
  assert.ok(allHtml.length >= 38, `Expected >= 38 storefront HTML files, found ${allHtml.length}`);

  const eagerSearch = [];
  const eagerWebMcp = [];
  allHtml.forEach((filePath) => {
    const html = fs.readFileSync(filePath, "utf8");
    const rel = path.relative(ROOT, filePath);
    if (/<script[^>]+src="[^"]*search-data\.js[^"]*"/i.test(html)) eagerSearch.push(rel);
    if (/<script[^>]+src="[^"]*webmcp-tools\.js[^"]*"/i.test(html)) eagerWebMcp.push(rel);
  });

  assert.deepStrictEqual(
    eagerSearch,
    [],
    `Storefront HTML must not eagerly load search-data.js: ${eagerSearch.join(", ")}`
  );
  assert.deepStrictEqual(
    eagerWebMcp,
    [],
    `Storefront HTML must not eagerly load webmcp-tools.js: ${eagerWebMcp.join(", ")}`
  );
});

it("ensureWebMcpLoaded injects /assets/js/webmcp-tools.js?v=2.0 when navigator.modelContext.registerTool exists", () => {
  const appended = [];
  const mockDoc = {
    head: {
      appendChild: (el) => {
        appended.push(el);
      }
    },
    querySelector: () => null,
    createElement: (tag) => ({ tagName: tag.toUpperCase(), src: "", async: false })
  };

  const loaded = mainJs.ensureWebMcpLoaded({
    document: mockDoc,
    navigator: { modelContext: { registerTool: () => {} } },
    window: {}
  });

  assert.strictEqual(loaded, true, "ensureWebMcpLoaded should return true when supported");
  assert.strictEqual(appended.length, 1, "should append exactly one script element");
  assert.strictEqual(appended[0].src, "/assets/js/webmcp-tools.js?v=2.0");
  assert.strictEqual(appended[0].async, true, "injected WebMCP script must be async");
});

it("ensureWebMcpLoaded also supports document.modelContext.registerTool and skips duplicates", () => {
  const appended = [];
  const mockDoc = {
    modelContext: { registerTool: () => {} },
    head: {
      appendChild: (el) => {
        appended.push(el);
      }
    },
    querySelector: () => (appended.length ? appended[0] : null),
    createElement: (tag) => ({ tagName: tag.toUpperCase(), src: "", async: false })
  };

  assert.strictEqual(
    mainJs.ensureWebMcpLoaded({ document: mockDoc, navigator: {}, window: {} }),
    true
  );
  assert.strictEqual(
    mainJs.ensureWebMcpLoaded({ document: mockDoc, navigator: {}, window: {} }),
    false,
    "should not inject duplicate webmcp-tools.js script"
  );
  assert.strictEqual(appended.length, 1);

  const appended2 = [];
  assert.strictEqual(
    mainJs.ensureWebMcpLoaded({
      document: {
        head: { appendChild: (el) => appended2.push(el) },
        querySelector: () => null,
        createElement: (tag) => ({ tagName: tag.toUpperCase(), src: "", async: false })
      },
      navigator: { modelContext: { registerTool: () => {} } },
      window: { YL_WEBMCP: {} }
    }),
    false,
    "should skip injection when window.YL_WEBMCP is already loaded"
  );
  assert.strictEqual(appended2.length, 0);
});

it("ensureWebMcpLoaded injects nothing when modelContext.registerTool is absent", () => {
  const appended = [];
  const mockDoc = {
    head: {
      appendChild: (el) => {
        appended.push(el);
      }
    },
    querySelector: () => null,
    createElement: (tag) => ({ tagName: tag.toUpperCase(), src: "", async: false })
  };

  assert.strictEqual(
    mainJs.ensureWebMcpLoaded({ document: mockDoc, navigator: {}, window: {} }),
    false
  );
  assert.strictEqual(
    mainJs.ensureWebMcpLoaded({
      document: mockDoc,
      navigator: { modelContext: {} },
      window: {}
    }),
    false
  );
  assert.strictEqual(appended.length, 0, "must not inject any script when WebMCP is unsupported");
});

it("ensureSearchIndexLoaded injects /assets/js/search-data.js?v=2.0 on demand when index is absent", () => {
  const savedIndex = global.window.YL_SEARCH_INDEX;
  const savedDoc = global.document;
  const appended = [];
  try {
    delete global.window.YL_SEARCH_INDEX;
    global.document = {
      head: {
        appendChild: (el) => {
          appended.push(el);
          global.window.YL_SEARCH_INDEX = savedIndex;
          if (el._listeners && el._listeners.load) {
            el._listeners.load();
          }
        }
      },
      querySelector: () => null,
      createElement: (tag) => ({
        tagName: tag.toUpperCase(),
        src: "",
        async: false,
        _listeners: {},
        addEventListener: function (ev, fn) {
          this._listeners[ev] = fn;
        }
      })
    };

    const p = mainJs.ensureSearchIndexLoaded();
    assert.ok(p && typeof p.then === "function", "ensureSearchIndexLoaded must return a Promise");
    assert.strictEqual(appended.length, 1, "should inject search-data.js script once");
    assert.strictEqual(appended[0].src, "/assets/js/search-data.js?v=2.0");
    assert.strictEqual(appended[0].async, true, "injected search-data.js script must be async");
  } finally {
    global.window.YL_SEARCH_INDEX = savedIndex;
    global.document = savedDoc;
  }
});

it("404.html exposes inline search trigger and popular search chips inside main", () => {
  const html = fs.readFileSync(path.join(ROOT, "404.html"), "utf8");
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(html);
  assert.ok(mainMatch, "404.html must contain <main>");
  const mainHtml = mainMatch[1];
  assert.ok(
    mainHtml.includes('data-action="open-global-search"'),
    "404.html <main> must contain inline open-global-search trigger"
  );
  const inlineChips = mainHtml.match(/class="search-chip"[^>]*data-search-query="[^"]+"/g) || [];
  assert.ok(
    inlineChips.length >= 5,
    `404.html <main> must contain at least 5 inline .search-chip buttons, got ${inlineChips.length}`
  );
});

it("clicking an inline .search-chip opens closed #global-search-modal with the chip query", () => {
  const savedDoc = global.document;
  const savedRefresh = global.window.YL_REFRESH_STOCK;
  const clickListeners = [];
  const modal = createMockElement("dialog");
  let showModalCalls = 0;
  modal.showModal = () => {
    showModalCalls++;
    modal.setAttribute("open", "");
  };
  modal.close = () => {
    modal.removeAttribute("open");
  };
  const input = createMockElement("input");
  input.value = "";
  input.focus = () => {};
  input.select = () => {};
  const clearBtn = createMockElement("button");
  const closeBtn = createMockElement("button");
  const chipsSection = createMockElement("div");
  const resultsList = createMockElement("div");
  const resultCount = createMockElement("div");
  const byIdMap = {
    "global-search-modal": modal,
    globalSearchInput: input,
    globalSearchClearBtn: clearBtn,
    globalSearchCloseBtn: closeBtn,
    globalSearchChipsSection: chipsSection,
    globalSearchResultsList: resultsList,
    globalSearchResultCount: resultCount
  };
  try {
    global.window.YL_REFRESH_STOCK = () => {};
    global.document = {
      documentElement: createMockElement("html"),
      body: createMockElement("body"),
      activeElement: null,
      getElementById: (id) => byIdMap[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => createMockElement(tag),
      addEventListener: (ev, fn) => {
        if (ev === "click") clickListeners.push(fn);
      }
    };

    mainJs.initGlobalSearchModal();
    assert.ok(clickListeners.length > 0, "initGlobalSearchModal must bind document click handler");

    const chip = createMockElement("button");
    chip.setAttribute("data-search-query", "soak");
    let prevented = false;
    clickListeners[clickListeners.length - 1]({
      target: {
        closest: (sel) => (sel === ".search-chip" ? chip : null)
      },
      preventDefault: () => {
        prevented = true;
      }
    });

    assert.strictEqual(prevented, true, "inline chip click must prevent default");
    assert.strictEqual(showModalCalls, 1, "inline chip click must open closed global search modal");
    assert.strictEqual(
      modal.hasAttribute("open"),
      true,
      "modal must be open after inline chip click"
    );
    assert.strictEqual(input.value, "soak", "input must be populated with chip query");
    assert.ok(
      resultsList.innerHTML.includes("Backroad"),
      "search results must render for the chip query"
    );
  } finally {
    global.document = savedDoc;
    global.window.YL_REFRESH_STOCK = savedRefresh;
  }
});

it("stockListeners skips search re-render for empty or unrelated ids and refreshes visible cards", () => {
  const savedDoc = global.document;
  const savedRefresh = global.window.YL_REFRESH_STOCK;
  const clickListeners = [];
  const modal = createMockElement("dialog");
  modal.showModal = () => {
    modal.setAttribute("open", "");
  };
  modal.close = () => {
    modal.removeAttribute("open");
  };
  const visibleCard = createMockElement("div");
  visibleCard.setAttribute("data-product-id", "backroad-soak");
  modal.querySelector = () => null;
  modal.querySelectorAll = (sel) =>
    sel === ".search-item-action[data-product-id]" ? [visibleCard] : [];

  const input = createMockElement("input");
  input.value = "";
  input.focus = () => {};
  input.select = () => {};
  const clearBtn = createMockElement("button");
  const closeBtn = createMockElement("button");
  const chipsSection = createMockElement("div");
  const resultsList = createMockElement("div");
  const resultCount = createMockElement("div");
  let renderCount = 0;
  let storedHtml = "";
  Object.defineProperty(resultsList, "innerHTML", {
    get() {
      return storedHtml;
    },
    set(val) {
      storedHtml = val;
      if (val) renderCount++;
    }
  });
  const byIdMap = {
    "global-search-modal": modal,
    globalSearchInput: input,
    globalSearchClearBtn: clearBtn,
    globalSearchCloseBtn: closeBtn,
    globalSearchChipsSection: chipsSection,
    globalSearchResultsList: resultsList,
    globalSearchResultCount: resultCount
  };
  try {
    global.window.YL_REFRESH_STOCK = () => {};
    global.document = {
      documentElement: createMockElement("html"),
      body: createMockElement("body"),
      activeElement: null,
      getElementById: (id) => byIdMap[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => createMockElement(tag),
      addEventListener: (ev, fn) => {
        if (ev === "click") clickListeners.push(fn);
      }
    };

    mainJs.initGlobalSearchModal();

    const chip = createMockElement("button");
    chip.setAttribute("data-search-query", "soak");
    clickListeners[clickListeners.length - 1]({
      target: {
        closest: (sel) => (sel === ".search-chip" ? chip : null)
      },
      preventDefault: () => {}
    });

    const rendersAfterOpen = renderCount;
    assert.ok(rendersAfterOpen >= 1, "initial search must render results");

    mainJs.tellStockChanged([]);
    assert.strictEqual(
      renderCount,
      rendersAfterOpen,
      "empty stock update must not re-render search results"
    );

    mainJs.tellStockChanged(["unrelated-product-id"]);
    assert.strictEqual(
      renderCount,
      rendersAfterOpen,
      "unrelated stock update must not re-render search results"
    );

    mainJs.tellStockChanged(["backroad-soak"]);
    assert.strictEqual(
      renderCount,
      rendersAfterOpen + 1,
      "stock update for a visible search card must re-render search results"
    );
  } finally {
    global.document = savedDoc;
    global.window.YL_REFRESH_STOCK = savedRefresh;
  }
});

(async () => {
  async function itAsync(name, fn) {
    try {
      await fn();
      passed++;
    } catch (err) {
      failed++;
      console.error(`  ✗ ${name}\n    ${err.message}`);
    }
  }

  await itAsync(
    "ensureSearchIndexLoaded loads events-data.js?v=2.0 and events-past-data.js?v=2.0 before search-data.js?v=2.0 when YL_EVENTS is absent",
    async () => {
      await new Promise((r) => setTimeout(r, 0));
      const savedIndex = global.window.YL_SEARCH_INDEX;
      const savedEvents = global.window.YL_EVENTS;
      const savedPastEvents = global.window.YL_EVENTS_PAST;
      const savedDoc = global.document;
      const savedWinDoc = global.window.document;
      const order = [];
      let eventsPresentWhenSearchLoaded = false;
      let pastEventsPresentWhenSearchLoaded = false;
      try {
        delete global.window.YL_SEARCH_INDEX;
        delete global.window.YL_EVENTS;
        delete global.window.YL_EVENTS_PAST;
        const testDoc = {
          head: {
            appendChild: (el) => {
              order.push(el.src);
              if (el.src === "/assets/js/events-data.js?v=2.0") {
                queueMicrotask(() => {
                  global.window.YL_EVENTS = savedEvents;
                  if (typeof el.onload === "function") el.onload();
                });
              } else if (el.src === "/assets/js/events-past-data.js?v=2.0") {
                queueMicrotask(() => {
                  global.window.YL_EVENTS_PAST = savedPastEvents || [];
                  if (typeof el.onload === "function") el.onload();
                });
              } else if (el.src === "/assets/js/search-data.js?v=2.0") {
                eventsPresentWhenSearchLoaded = !!global.window.YL_EVENTS;
                pastEventsPresentWhenSearchLoaded = !!global.window.YL_EVENTS_PAST;
                queueMicrotask(() => {
                  global.window.YL_SEARCH_INDEX = savedIndex;
                  if (el._listeners && el._listeners.load) el._listeners.load();
                });
              }
            }
          },
          querySelector: () => null,
          createElement: (tag) => ({
            tagName: tag.toUpperCase(),
            src: "",
            async: false,
            _listeners: {},
            addEventListener: function (ev, fn) {
              this._listeners[ev] = fn;
            }
          })
        };
        global.document = testDoc;
        global.window.document = testDoc;

        await mainJs.ensureSearchIndexLoaded();
        assert.deepStrictEqual(
          order,
          [
            "/assets/js/events-data.js?v=2.0",
            "/assets/js/events-past-data.js?v=2.0",
            "/assets/js/search-data.js?v=2.0"
          ],
          "events-data.js and events-past-data.js must load before search-data.js when window.YL_EVENTS is absent"
        );
        assert.strictEqual(
          eventsPresentWhenSearchLoaded,
          true,
          "window.YL_EVENTS must be populated before search-data.js runs"
        );
        assert.strictEqual(
          pastEventsPresentWhenSearchLoaded,
          true,
          "window.YL_EVENTS_PAST must be populated before search-data.js runs"
        );
      } finally {
        global.window.YL_SEARCH_INDEX = savedIndex;
        global.window.YL_EVENTS = savedEvents;
        global.window.YL_EVENTS_PAST = savedPastEvents;
        global.document = savedDoc;
        global.window.document = savedWinDoc;
      }
    }
  );

  await itAsync(
    "ensureSearchIndexLoaded loads events-past-data.js?v=2.0 before search-data.js?v=2.0 when YL_EVENTS is present without YL_EVENTS_PAST",
    async () => {
      const savedIndex = global.window.YL_SEARCH_INDEX;
      const savedEvents = global.window.YL_EVENTS;
      const savedPastEvents = global.window.YL_EVENTS_PAST;
      const savedDoc = global.document;
      const savedWinDoc = global.window.document;
      const order = [];
      let pastMergedBeforeSearch = false;
      try {
        delete global.window.YL_SEARCH_INDEX;
        delete global.window.YL_EVENTS_PAST;
        global.window.YL_EVENTS = { upcoming: [], workshops: [], past: [] };
        const testDoc = {
          head: {
            appendChild: (el) => {
              order.push(el.src);
              if (el.src === "/assets/js/events-past-data.js?v=2.0") {
                queueMicrotask(() => {
                  const archived = [{ id: "archived-market-1", name: "Archived Market" }];
                  global.window.YL_EVENTS_PAST = archived;
                  global.window.YL_EVENTS.past.push(archived[0]);
                  if (typeof el.onload === "function") el.onload();
                });
              } else if (el.src === "/assets/js/search-data.js?v=2.0") {
                pastMergedBeforeSearch = global.window.YL_EVENTS.past.some(
                  (e) => e.id === "archived-market-1"
                );
                queueMicrotask(() => {
                  global.window.YL_SEARCH_INDEX = savedIndex;
                  if (el._listeners && el._listeners.load) el._listeners.load();
                });
              }
            }
          },
          querySelector: () => null,
          createElement: (tag) => ({
            tagName: tag.toUpperCase(),
            src: "",
            async: false,
            _listeners: {},
            addEventListener: function (ev, fn) {
              this._listeners[ev] = fn;
            }
          })
        };
        global.document = testDoc;
        global.window.document = testDoc;

        await mainJs.ensureSearchIndexLoaded();
        assert.deepStrictEqual(
          order,
          ["/assets/js/events-past-data.js?v=2.0", "/assets/js/search-data.js?v=2.0"],
          "events-past-data.js must load before search-data.js when YL_EVENTS is already present"
        );
        assert.strictEqual(
          pastMergedBeforeSearch,
          true,
          "archived past markets must be merged into window.YL_EVENTS.past before search-data.js runs"
        );
      } finally {
        global.window.YL_SEARCH_INDEX = savedIndex;
        global.window.YL_EVENTS = savedEvents;
        global.window.YL_EVENTS_PAST = savedPastEvents;
        global.document = savedDoc;
        global.window.document = savedWinDoc;
      }
    }
  );

  await itAsync(
    "ensureSearchIndexLoaded still loads search-data.js?v=2.0 when events-data.js fails",
    async () => {
      const savedIndex = global.window.YL_SEARCH_INDEX;
      const savedEvents = global.window.YL_EVENTS;
      const savedPastEvents = global.window.YL_EVENTS_PAST;
      const savedDoc = global.document;
      const savedWinDoc = global.window.document;
      const order = [];
      try {
        delete global.window.YL_SEARCH_INDEX;
        delete global.window.YL_EVENTS;
        delete global.window.YL_EVENTS_PAST;
        const testDoc = {
          head: {
            appendChild: (el) => {
              order.push(el.src);
              if (el.src === "/assets/js/events-data.js?v=2.0") {
                if (typeof el.onerror === "function") el.onerror(new Error("network fail"));
              } else if (el.src === "/assets/js/search-data.js?v=2.0") {
                global.window.YL_SEARCH_INDEX = savedIndex;
                if (el._listeners && el._listeners.load) el._listeners.load();
              }
            }
          },
          querySelector: () => null,
          createElement: (tag) => ({
            tagName: tag.toUpperCase(),
            src: "",
            async: false,
            _listeners: {},
            addEventListener: function (ev, fn) {
              this._listeners[ev] = fn;
            }
          })
        };
        global.document = testDoc;
        global.window.document = testDoc;

        const idx = await mainJs.ensureSearchIndexLoaded();
        assert.ok(
          idx,
          "ensureSearchIndexLoaded must still resolve search index on events-data error"
        );
        assert.deepStrictEqual(
          order,
          ["/assets/js/events-data.js?v=2.0", "/assets/js/search-data.js?v=2.0"],
          "search-data.js must still be injected after events-data.js fails"
        );
      } finally {
        global.window.YL_SEARCH_INDEX = savedIndex;
        global.window.YL_EVENTS = savedEvents;
        global.window.YL_EVENTS_PAST = savedPastEvents;
        global.document = savedDoc;
        global.window.document = savedWinDoc;
      }
    }
  );

  const makeGlobalSearch = require(path.join(ROOT, "assets", "js", "global-search.js"));
  const gsHelpers = makeGlobalSearch({});

  it("formatEventBadge formats single-day, same-month range, cross-month range, and TBD fallback", () => {
    assert.deepStrictEqual(
      gsHelpers.formatEventBadge({ date: "2027-01-30" }),
      { month: "JAN", day: "30" },
      "single-day event should return uppercase month and numeric day"
    );
    assert.deepStrictEqual(
      gsHelpers.formatEventBadge({ date: "2027-04-17", endDate: "2027-04-18" }),
      { month: "APR", day: "17\u201318" },
      "same-month multi-day event should return compact day range"
    );
    assert.deepStrictEqual(
      gsHelpers.formatEventBadge({ date: "2027-04-30", endDate: "2027-05-02" }),
      { month: "APR", day: "30" },
      "cross-month range should return start day in tile"
    );
    assert.deepStrictEqual(
      gsHelpers.formatEventBadge({ date: "" }),
      { month: "", day: "TBD" },
      "missing ISO date should fall back to TBD"
    );
    assert.deepStrictEqual(
      gsHelpers.formatEventBadge({ date: "not-a-date" }),
      { month: "", day: "TBD" },
      "invalid ISO date should fall back to TBD"
    );
  });

  console.log("\n--- 15. Allergen Profile Enforcement in Global Search ---");

  const makeBootstrap = require(path.join(ROOT, "assets", "js", "global-search-bootstrap.js"));

  function createAllergenTestHarness(productsList, bundlesList) {
    const pMap = new Map();
    productsList.forEach((p) => pMap.set(p.id, p));
    (bundlesList || []).forEach((b) => pMap.set("bundle-" + b.id, b));
    const savedYLProducts = global.window.YL_PRODUCTS;
    global.window.YL_PRODUCTS = { products: productsList, bundles: bundlesList || [] };
    let capturedInstance = null;
    const origAssign = global.window.YL_GLOBAL_SEARCH;
    global.window.YL_GLOBAL_SEARCH = (deps) => {
      capturedInstance = makeGlobalSearch(deps);
      return capturedInstance;
    };
    const elements = new Map();
    const byId = (id) => elements.get(id) || null;
    const mockAttrEsc = (s) =>
      String(s || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const boot = makeBootstrap({
      SPANISH_SEARCH_ALIASES: {},
      _S: { a: "", b: "", bag: "", book: "", help: "" },
      attrEsc: mockAttrEsc,
      bundleMembersAvailable: () => true,
      bundlePriceFor: (b, base) => base,
      bundleVariantMembers: () => [],
      byId,
      closeWishDrawer: () => {},
      ensureMedicalQueryRouterLoaded: () => Promise.resolve(null),
      formatMoney: (n) => "$" + Number(n || 0).toFixed(2),
      getProductMap: () => pMap,
      hasMedicalQueryRouter: () => true,
      lazyLoadFail: () => {},
      loadLazyModule: () => Promise.resolve(null),
      loadLazyStylesheet: () => Promise.resolve(null),
      medicalQueryRoute: () => null,
      medicalQueryTerms: () => [],
      normalizeSearchDiacritics: (s) => String(s || ""),
      priceFromHTML: (n) => "From $" + Number(n || 0).toFixed(2),
      pricePrefixFrom: () => null,
      qs: () => null,
      qsa: () => [],
      renderMedicalNote: () => {},
      rootAbsImage: (u) => u || "",
      rootAbsLink: (u) => (String(u || "").startsWith("/") ? u : "/" + String(u || "")),
      safeLinkUrl: (u) => u || "",
      setMedicalNoindex: () => {},
      stockListeners: [],
      todayInEastern: () => "2027-01-01",
      tr: (_k, _v, fb) => fb || "",
      trapDialogTabFocus: () => {}
    });
    global.window.YL_GLOBAL_SEARCH = origAssign;
    return {
      boot,
      gs: capturedInstance,
      pMap,
      elements,
      cleanup: () => {
        global.window.YL_PRODUCTS = savedYLProducts;
      }
    };
  }

  it("reads saved allergens directly from localStorage without window.YL_ALLERGEN_PROFILE and handles malformed/throwing storage", () => {
    const savedProfile = global.window.YL_ALLERGEN_PROFILE;
    const savedLS = global.localStorage;
    delete global.window.YL_ALLERGEN_PROFILE;
    const store = {};
    global.localStorage = {
      getItem: (k) => (Object.hasOwn(store, k) ? store[k] : null),
      setItem: (k, v) => {
        store[k] = String(v);
      },
      removeItem: (k) => {
        delete store[k];
      }
    };
    const h = createAllergenTestHarness([], []);
    try {
      store.yl_allergen_profile_v1 = JSON.stringify({
        v: 1,
        exclude: ["essential-oils", "BEESWAX", "essential-oils", "unknown-key"]
      });
      assert.deepStrictEqual(
        h.gs.getSavedAllergens(),
        ["essential-oils", "beeswax"],
        "must parse versioned localStorage object, normalize case, deduplicate, and drop unknown keys"
      );

      store.yl_allergen_profile_v1 = JSON.stringify(["tree-nuts", "soy"]);
      assert.deepStrictEqual(
        h.gs.getSavedAllergens(),
        ["tree-nuts", "soy"],
        "must support plain array format in localStorage"
      );

      store.yl_allergen_profile_v1 = "{bad json";
      assert.deepStrictEqual(
        h.gs.getSavedAllergens(),
        [],
        "must safely fall back to [] on malformed JSON"
      );

      global.localStorage = {
        getItem: () => {
          throw new Error("storage blocked");
        }
      };
      assert.deepStrictEqual(
        h.gs.getSavedAllergens(),
        [],
        "must safely fall back to [] when localStorage throws"
      );

      global.window.YL_ALLERGEN_PROFILE = { get: () => ["lanolin"] };
      assert.deepStrictEqual(
        h.gs.getSavedAllergens(),
        ["lanolin"],
        "must prefer window.YL_ALLERGEN_PROFILE.get() when present"
      );
    } finally {
      global.window.YL_ALLERGEN_PROFILE = savedProfile;
      global.localStorage = savedLS;
      h.cleanup();
    }
  });

  it("getProductConflicts checks single product allergens and unions bundle member allergens", () => {
    const h = createAllergenTestHarness(
      [
        {
          id: "salve-a",
          name: "Salve A",
          price: 18,
          url: "products/salve-a.html",
          allergens: ["essential-oils", "beeswax"]
        },
        { id: "balm-b", name: "Balm B", price: 14, url: "products/balm-b.html", allergens: [] },
        {
          id: "soak-c",
          name: "Soak C",
          price: 16,
          url: "products/soak-c.html",
          allergens: ["tree-nuts"]
        }
      ],
      [
        {
          id: "duo",
          name: "Calm Duo",
          price: 30,
          url: "shop.html#bundles",
          productIds: ["balm-b", "soak-c"]
        }
      ]
    );
    try {
      assert.deepStrictEqual(
        h.gs.getProductConflicts({ id: "salve-a" }, ["essential-oils", "soy"], h.pMap),
        ["essential-oils"],
        "single product conflict should match live product allergens"
      );
      assert.deepStrictEqual(
        h.gs.getProductConflicts({ id: "balm-b" }, ["essential-oils"], h.pMap),
        [],
        "unflagged product should return no conflicts"
      );
      assert.deepStrictEqual(
        h.gs.getProductConflicts({ id: "bundle-duo" }, ["tree-nuts", "beeswax"], h.pMap),
        ["tree-nuts"],
        "bundle conflict should union member allergens from getProductMap()"
      );
    } finally {
      h.cleanup();
    }
  });

  it("renders allergen bar, conflict badge, View details link, Hide flagged empty state, and Clear recovery in modal DOM", () => {
    const savedProfile = global.window.YL_ALLERGEN_PROFILE;
    const savedLS = global.localStorage;
    const savedIdx = global.window.YL_SEARCH_INDEX;
    const savedDoc = global.document;
    delete global.window.YL_ALLERGEN_PROFILE;
    const store = {
      yl_allergen_profile_v1: JSON.stringify({ v: 1, exclude: ["essential-oils"] })
    };
    global.localStorage = {
      getItem: (k) => (Object.hasOwn(store, k) ? store[k] : null),
      setItem: (k, v) => {
        store[k] = String(v);
      },
      removeItem: (k) => {
        delete store[k];
      }
    };
    const prods = [
      {
        id: "frankincense-salve",
        name: "Frankincense Salve",
        price: 18,
        url: "products/frankincense-salve.html",
        image: "/assets/img/salve.jpg",
        allergens: ["essential-oils"],
        inStock: true
      },
      {
        id: "miracle-balm",
        name: "Miracle Salve Balm",
        price: 16,
        url: "products/miracle-balm.html",
        image: "/assets/img/balm.jpg",
        allergens: [],
        inStock: true
      }
    ];
    global.window.YL_SEARCH_INDEX = {
      products: prods,
      journal: [],
      events: [],
      faq: [],
      synonyms: {}
    };
    const h = createAllergenTestHarness(prods, []);
    try {
      const modal = createMockElement("dialog", { id: "global-search-modal" });
      modal.showModal = function () {
        this.setAttribute("open", "");
      };
      const wrapper = createMockElement("div", { id: "globalSearchResultsWrapper" });
      const input = createMockElement("input", { id: "globalSearchInput" });
      const clearBtn = createMockElement("button", { id: "globalSearchClearBtn" });
      const closeBtn = createMockElement("button", { id: "globalSearchCloseBtn" });
      const chipsSection = createMockElement("div", { id: "globalSearchChipsSection" });
      const resultsList = createMockElement("div", { id: "globalSearchResultsList" });
      const resultCount = createMockElement("div", { id: "globalSearchResultCount" });
      wrapper.appendChild(resultsList);
      [
        ["global-search-modal", modal],
        ["globalSearchResultsWrapper", wrapper],
        ["globalSearchInput", input],
        ["globalSearchClearBtn", clearBtn],
        ["globalSearchCloseBtn", closeBtn],
        ["globalSearchChipsSection", chipsSection],
        ["globalSearchResultsList", resultsList],
        ["globalSearchResultCount", resultCount]
      ].forEach(([id, el]) => h.elements.set(id, el));

      global.document = {
        activeElement: null,
        addEventListener: () => {},
        createElement: (tag) => {
          const el = createMockElement(tag);
          const origSetId = Object.getOwnPropertyDescriptor(el, "id");
          Object.defineProperty(el, "id", {
            get: () => el._id || "",
            set: (v) => {
              el._id = v;
              h.elements.set(v, el);
            },
            configurable: true
          });
          if (origSetId && origSetId.value) el.id = origSetId.value;
          return el;
        }
      };

      const api = h.gs.initGlobalSearchModal();
      api.openModal("salve");

      const bar = h.elements.get("globalSearchAllergenBar");
      assert.ok(bar && !bar.hidden, "allergen bar must render and be visible");
      assert.ok(
        bar.innerHTML.includes("Avoiding: Essential Oils"),
        "allergen bar must list avoided labels"
      );
      assert.ok(
        bar.innerHTML.includes('aria-pressed="false"'),
        "Hide flagged must start unpressed"
      );
      assert.ok(
        resultsList.innerHTML.includes('data-allergen-conflict="true"'),
        "conflicting product row must carry data-allergen-conflict=true"
      );
      assert.ok(
        resultsList.innerHTML.includes("Contains Essential Oils"),
        "conflicting product row must show factual Contains badge"
      );
      assert.ok(
        resultsList.innerHTML.includes(
          'class="btn btn-outline btn-sm search-notify-link search-view-details-link" href="/products/frankincense-salve.html">View details</a>'
        ),
        "conflicting product must replace + Add with View details link"
      );
      assert.ok(
        resultsList.innerHTML.includes('data-item-id="miracle-balm"') &&
          resultsList.innerHTML.includes(">+ Add</button>"),
        "unflagged product must keep + Add button"
      );

      // Click Hide flagged
      bar.dispatchEvent({
        type: "click",
        target: { closest: () => ({ getAttribute: () => "hide" }) }
      });
      assert.ok(
        bar.innerHTML.includes('aria-pressed="true"'),
        "Hide flagged must toggle aria-pressed=true"
      );
      assert.ok(
        !resultsList.innerHTML.includes('data-allergen-conflict="true"'),
        "Hide flagged must filter out conflicting products"
      );
      assert.ok(
        resultsList.innerHTML.includes("Miracle Salve Balm"),
        "Hide flagged must keep unflagged products visible"
      );

      // Search a query that matches ONLY the flagged product -> all-hidden empty state
      input.value = "frankincense";
      api.openModal("frankincense");
      assert.ok(
        resultsList.innerHTML.includes("All matching products are hidden."),
        "all-hidden state must render clear message"
      );
      assert.ok(
        resultsList.innerHTML.includes('data-allergen-action="show">Show flagged items</button>'),
        "all-hidden state must render Show flagged items action"
      );

      // Click Show flagged items
      resultsList.dispatchEvent({
        type: "click",
        preventDefault: () => {},
        target: {
          closest: (sel) =>
            sel === "[data-allergen-action]" ? { getAttribute: () => "show" } : null
        }
      });
      assert.ok(
        resultsList.innerHTML.includes("Frankincense Salve"),
        "Show flagged items must reveal flagged products"
      );

      // Click Clear
      bar.dispatchEvent({
        type: "click",
        target: { closest: () => ({ getAttribute: () => "clear" }) }
      });
      assert.strictEqual(
        store.yl_allergen_profile_v1,
        undefined,
        "Clear must remove yl_allergen_profile_v1 from localStorage"
      );
      assert.strictEqual(bar.hidden, true, "Clear must hide allergen status bar");
      assert.ok(
        resultsList.innerHTML.includes('data-item-id="frankincense-salve"') &&
          resultsList.innerHTML.includes(">+ Add</button>"),
        "Clear must restore + Add on previously flagged product"
      );
    } finally {
      global.window.YL_ALLERGEN_PROFILE = savedProfile;
      global.localStorage = savedLS;
      global.window.YL_SEARCH_INDEX = savedIdx;
      global.document = savedDoc;
      h.cleanup();
    }
  });

  console.log(`\n==================================================`);
  console.log(`Global Search Tests: ${passed} passed, ${failed} failed.`);
  console.log(`==================================================\n`);

  if (failed > 0) {
    process.exit(1);
  }
})();
