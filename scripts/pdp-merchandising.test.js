/**
 * @fileoverview Unit tests for Milestone 3: PDP Merchandising, Scent Profiles,
 * Usage Accordions, and Freshness Badges.
 * Run: node scripts/pdp-merchandising.test.js
 */

const fs = require("fs");
const path = require("path");
const buildScript = require("./build-site-data.js");

const ROOT = path.resolve(__dirname, "..");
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

console.log("Running PDP & Merchandising (Milestone 3) unit tests...\n");

/* 1. Validate Product Catalog Data (assets/data/products.json) */
console.log("--- 1. Product Catalog Data Integrity ---");
const productsJsonPath = path.join(ROOT, "assets/data/products.json");
assert(fs.existsSync(productsJsonPath), "products.json exists");
const productsData = JSON.parse(fs.readFileSync(productsJsonPath, "utf8"));
assert(
  Array.isArray(productsData.products) && productsData.products.length >= 10,
  `products.json has a catalogue to check (${(productsData.products || []).length} products)`
);

const VALID_INTENSITIES = new Set(["Subtle", "Medium", "Strong", "Bold", "Unscented"]);

/* Usage & care and Scent notes are optional in /admin, and a save that leaves
   them blank has to publish (2026-12-11: a new product could not). These check
   what IS filled in; the counts keep them from examining nothing. */
const guided = productsData.products.filter((p) => p.usageGuide);
const scented = productsData.products.filter((p) => p.scentProfile);
assert(guided.length >= 10, `${guided.length} products have a usageGuide to check`);
assert(scented.length >= 10, `${scented.length} products have a scentProfile to check`);

productsData.products.forEach((p) => {
  if (p.usageGuide) {
    const filled = ["howToApply", "storage", "patchTest"].filter(
      (field) => p.usageGuide[field] !== undefined
    );
    assert(
      filled.length > 0 &&
        filled.every(
          (field) => typeof p.usageGuide[field] === "string" && p.usageGuide[field].trim()
        ),
      `Product '${p.id}' usageGuide holds only filled-in text (${filled.join(", ")})`
    );
  }

  const isApothecary = ["salves", "body", "soaks", "potions", "ritual"].includes(p.category);
  if (isApothecary) {
    if (p.scentProfile) {
      assert(
        VALID_INTENSITIES.has(p.scentProfile.intensity),
        `Product '${p.id}' intensity '${p.scentProfile.intensity}' is valid enum`
      );
      assert(
        typeof p.scentProfile.intensityScore === "number" &&
          p.scentProfile.intensityScore >= 0 &&
          p.scentProfile.intensityScore <= 5,
        `Product '${p.id}' intensityScore (${p.scentProfile.intensityScore}) is between 0 and 5`
      );
      assert(
        typeof p.scentProfile.top === "string" &&
          typeof p.scentProfile.heart === "string" &&
          typeof p.scentProfile.base === "string",
        `Product '${p.id}' has top, heart, base note strings`
      );
    }
  } else {
    assert(!p.scentProfile, `Non-apothecary product '${p.id}' has no scentProfile`);
  }
});

/* 2. Validate Sveltia CMS Schema (admin/config.yml) */
console.log("\n--- 2. CMS Schema Declarations (admin/config.yml) ---");
const configYmlPath = path.join(ROOT, "admin/config.yml");
const configYml = fs.readFileSync(configYmlPath, "utf8");
assert(
  /name:\s*scentProfile/.test(configYml),
  "config.yml declares scentProfile in products collection"
);
assert(
  /name:\s*top/.test(configYml) &&
    /name:\s*heart/.test(configYml) &&
    /name:\s*base/.test(configYml) &&
    /name:\s*intensity/.test(configYml) &&
    /name:\s*intensityScore/.test(configYml),
  "config.yml declares all scentProfile sub-fields (top, heart, base, intensity, intensityScore)"
);
assert(
  /name:\s*usageGuide/.test(configYml),
  "config.yml declares usageGuide in products collection"
);
assert(
  /name:\s*howToApply/.test(configYml) &&
    /name:\s*storage/.test(configYml) &&
    /name:\s*patchTest/.test(configYml),
  "config.yml declares all usageGuide sub-fields (howToApply, storage, patchTest)"
);

/* 3. Validate Build Helper Functions */
console.log("\n--- 3. PDP Build Helper Functions ---");
const freshnessBadge = buildScript.renderFreshnessBadgeHtml();
assert(
  freshnessBadge.includes("pdp-freshness-badge") &&
    freshnessBadge.includes("Poured in Landrum, SC · Small-Batch Promise") &&
    freshnessBadge.includes("<svg"),
  "renderFreshnessBadgeHtml returns valid markup with icon and badge copy"
);

const sampleApothecary = {
  id: "test-salve",
  name: "Test Salve",
  scentProfile: {
    top: "Lavender, Bergamot",
    heart: "Rosemary, Thyme",
    base: "Frankincense, Cedar",
    intensity: "Medium",
    intensityScore: 3
  }
};
const scentHtml = buildScript.renderScentProfileHtml(sampleApothecary);
assert(
  scentHtml.includes("pdp-scent-profile") &&
    scentHtml.includes("pdp-intensity-bar") &&
    scentHtml.includes("Lavender, Bergamot") &&
    scentHtml.includes("Rosemary, Thyme") &&
    scentHtml.includes("Frankincense, Cedar") &&
    scentHtml.includes("width:60%;"),
  "renderScentProfileHtml formats scent pyramid notes and 60% intensity meter"
);

const sampleUnscented = {
  id: "test-unscented",
  name: "Test Unscented Balm",
  scentProfile: {
    top: "None",
    heart: "None",
    base: "None",
    intensity: "Unscented",
    intensityScore: 0
  }
};
const unscentedHtml = buildScript.renderScentProfileHtml(sampleUnscented);
assert(
  unscentedHtml.includes("pdp-scent-unscented") && unscentedHtml.includes("Naturally unscented"),
  "renderScentProfileHtml renders unscented note for unscented products"
);

const nullScentHtml = buildScript.renderScentProfileHtml({ id: "tee", scentProfile: null });
eq(nullScentHtml, "", "renderScentProfileHtml returns empty string for null scentProfile");

const sampleUsage = {
  id: "test-item",
  category: "salves",
  usageGuide: {
    howToApply: "Massage gently into skin.",
    storage: "Keep in a cool dry place.",
    patchTest: "Test on forearm 24h prior."
  }
};
const usageHtml = buildScript.renderUsageAccordionsHtml(sampleUsage);
assert(
  usageHtml.includes('<details class="pdp-accordion">') &&
    usageHtml.includes("How to Apply") &&
    usageHtml.includes("Storage &amp; Shelf Life") &&
    usageHtml.includes("Patch Test Guidelines") &&
    usageHtml.includes("Massage gently into skin."),
  "renderUsageAccordionsHtml renders 3 accessible details accordions"
);

/* 4. Validate Generated PDP HTML Files (products/*.html) */
console.log("\n--- 4. Generated PDP HTML Pages Verification ---");
productsData.products.forEach((p) => {
  const pFile = path.join(ROOT, "products", `${p.id}.html`);
  assert(fs.existsSync(pFile), `products/${p.id}.html exists on disk`);
  const html = fs.readFileSync(pFile, "utf8");

  /* Only things that are actually poured carry the small-batch badge: the
     digital gift card and the printed apparel do not (verify-C M-8). */
  const poured =
    p.category !== "apparel" && p.category !== "gift-cards" && p.id !== "yallternative-gift-card";
  assert(
    html.includes('class="pdp-freshness-badge"') === poured,
    `products/${p.id}.html ${poured ? "contains" : "omits"} pdp-freshness-badge`
  );
  assert(
    html.includes("Poured in Landrum, SC · Small-Batch Promise") === poured,
    `products/${p.id}.html ${poured ? "contains" : "omits"} small-batch trust badge text`
  );
  if (p.usageGuide) {
    assert(
      html.includes('class="pdp-accordion"'),
      `products/${p.id}.html contains pdp-accordion elements`
    );
    Object.keys(p.usageGuide).forEach((field) => {
      if (typeof p.usageGuide[field] !== "string") return;
      assert(
        html.includes(buildScript.escapeHtml(p.usageGuide[field])),
        `products/${p.id}.html contains its ${field} text`
      );
    });
  }
  assert(
    !html.includes("window.location.replace"),
    `products/${p.id}.html is a real page (no redirect to shop.html)`
  );
  assert(
    html.includes(`rel="canonical" href="https://yallternativeliving.com/products/${p.id}.html"`),
    `products/${p.id}.html canonicalises to itself`
  );

  if (p.scentProfile) {
    assert(
      html.includes('class="pdp-scent-profile'),
      `products/${p.id}.html contains pdp-scent-profile`
    );
    assert(
      html.includes('class="pdp-intensity-bar"'),
      `products/${p.id}.html contains pdp-intensity-bar`
    );
  }
});

/* 5. Validate Stylesheet Classes (assets/css/styles.css) */
console.log("\n--- 5. Stylesheet Classes Verification ---");
const stylesCssPath = path.join(ROOT, "assets/css/styles.css");
const stylesCss = fs.readFileSync(stylesCssPath, "utf8");
const pdpCssPath = path.join(ROOT, "assets/css/pdp.css");
const pdpCss = fs.readFileSync(pdpCssPath, "utf8");
const expectedClasses = [
  ".pdp-accordion",
  ".pdp-accordion-summary",
  ".pdp-accordion-content",
  ".pdp-scent-profile",
  ".pdp-intensity-bar",
  ".pdp-freshness-badge",
  ".pdp-layout",
  ".scent-notes-grid",
  ".scent-note-card",
  ".announcement-accent-whiskey",
  ".announcement-accent-moss",
  ".announcement-accent-lavender",
  ".announcement-accent-rust",
  ".pdp-batch-date",
  ".badge-batch-date"
];
const expectedPdpClasses = [
  ".pdp-ritual-section",
  ".pdp-ritual-header",
  ".pdp-ritual-title",
  ".pdp-ritual-card",
  ".pdp-ritual-items-grid",
  ".pdp-ritual-item",
  ".pdp-ritual-checkbox",
  ".pdp-ritual-footer",
  ".pdp-ritual-total-price",
  ".pdp-ritual-shipping-badge",
  ".pdp-ritual-add-btn"
];

expectedClasses.forEach((cls) => {
  assert(stylesCss.includes(cls), `styles.css contains required class '${cls}'`);
});
expectedPdpClasses.forEach((cls) => {
  assert(pdpCss.includes(cls), `pdp.css contains required class '${cls}'`);
});

const cartCssPath = path.join(ROOT, "assets/css/cart.css");
const cartCss = fs.readFileSync(cartCssPath, "utf8");
assert(cartCss.includes(".yl-cart-seasonal-notice"), "cart.css contains .yl-cart-seasonal-notice");
assert(
  cartCss.includes(".yl-cart-seasonal-content"),
  "cart.css contains .yl-cart-seasonal-content"
);

/* 6. Validate "Complete the Ritual" Data Integrity */
console.log("\n--- 6. Complete the Ritual Data Integrity ---");
const botanicalProds = productsData.products.filter((p) =>
  ["salves", "body", "soaks", "potions", "ritual"].includes(p.category)
);
assert(
  botanicalProds.length >= 10,
  `Catalog contains ${botanicalProds.length} botanical/apothecary products`
);

const allProductIds = new Set(productsData.products.map((p) => p.id));

/* Both fields are optional in /admin, so a new product may have neither (it
   used to be refused, 2026-12-11). What is filled in has to be usable. */
const paired = botanicalProds.filter((p) => p.pairsWith || p.ritualTitle);
assert(paired.length >= 10, `${paired.length} products carry ritual pairings`);

paired.forEach((p) => {
  assert(
    p.pairsWith === undefined || (Array.isArray(p.pairsWith) && p.pairsWith.length >= 1),
    `Product '${p.id}' pairsWith, if set, is a filled-in list`
  );
  assert(
    p.ritualTitle === undefined ||
      (typeof p.ritualTitle === "string" && p.ritualTitle.trim().length > 0),
    `Product '${p.id}' ritualTitle, if set, is not blank`
  );
  if (Array.isArray(p.pairsWith)) {
    p.pairsWith.forEach((pairedId) => {
      assert(
        allProductIds.has(pairedId),
        `Product '${p.id}' pairsWith ID '${pairedId}' exists in catalog`
      );
      assert(pairedId !== p.id, `Product '${p.id}' does not self-reference in pairsWith`);
    });
  }
});

/* 7. Validate Sveltia CMS Ritual Declarations */
console.log("\n--- 7. CMS Schema Ritual Declarations ---");
assert(
  /name:\s*pairsWith/.test(configYml),
  "config.yml declares pairsWith relation widget in products collection"
);
assert(
  /name:\s*ritualTitle/.test(configYml),
  "config.yml declares ritualTitle string widget in products collection"
);

/* 8. Validate Ritual Build Helpers */
console.log("\n--- 8. Ritual Build Helper Functions ---");
assert(
  typeof buildScript.validatePairsWith === "function",
  "buildScript exports validatePairsWith function"
);
assert(
  typeof buildScript.renderRitualSectionHtml === "function",
  "buildScript exports renderRitualSectionHtml function"
);

// validatePairsWith test
const validMap = {};
productsData.products.forEach((p) => {
  validMap[p.id] = p;
});
assert(
  buildScript.validatePairsWith(productsData.products, validMap) === true,
  "validatePairsWith passes on canonical catalog"
);

let caughtSelfRef = false;
try {
  buildScript.validatePairsWith(
    [{ id: "item-a", pairsWith: ["item-a"], ritualTitle: "Self Pair" }],
    { "item-a": { id: "item-a", price: 10 } }
  );
} catch (e) {
  caughtSelfRef = true;
}
assert(caughtSelfRef, "validatePairsWith throws on self-referencing pairsWith");

let caughtUnknownId = false;
try {
  buildScript.validatePairsWith(
    [{ id: "item-a", pairsWith: ["missing-id"], ritualTitle: "Missing ID" }],
    { "item-a": { id: "item-a", price: 10 } }
  );
} catch (e) {
  caughtUnknownId = true;
}
assert(caughtUnknownId, "validatePairsWith throws on unknown paired product ID");

// renderRitualSectionHtml tests
// on a fixed copy of the catalogue (scripts/fixtures/catalog/README.md)
const fixedMap = {};
require("./fixtures/catalog/products.json").products.forEach((p) => {
  fixedMap[p.id] = p;
});
const frankincenseProd = fixedMap["frankincense-salve"];
const ritualHtml = buildScript.renderRitualSectionHtml(frankincenseProd, fixedMap, {
  salves: "Salves & Balms",
  body: "Body & Skin"
});
assert(
  ritualHtml.includes('class="pdp-ritual-section"'),
  "renderRitualSectionHtml outputs pdp-ritual-section"
);
assert(
  ritualHtml.includes('id="pdpRitualSection"'),
  "renderRitualSectionHtml outputs id pdpRitualSection"
);
assert(
  ritualHtml.includes(
    "Complete the Ritual: " + buildScript.escapeHtml(frankincenseProd.ritualTitle)
  ),
  "renderRitualSectionHtml contains formatted ritual title"
);
assert(
  ritualHtml.includes('id="pdpRitualAddBtn"'),
  "renderRitualSectionHtml contains pdpRitualAddBtn"
);
assert(
  ritualHtml.includes('data-ritual-ids="frankincense-salve,hand-scrub,miracle-balm"'),
  "renderRitualSectionHtml contains data-ritual-ids attribute"
);
assert(
  !ritualHtml.includes('class="reveal') && !ritualHtml.includes(" reveal"),
  "renderRitualSectionHtml does NOT use .reveal class (prevents reveal-check conflict)"
);
assert(
  !ritualHtml.includes('<label class="pdp-ritual-item'),
  "renderRitualSectionHtml uses non-label container for ritual tiles"
);
assert(
  ritualHtml.includes('<div class="pdp-ritual-item is-checked"'),
  "renderRitualSectionHtml wraps ritual tiles in div.pdp-ritual-item"
);
assert(
  ritualHtml.includes(
    'class="pdp-ritual-variant-wrap pdp-variant-group pdp-ritual-variant-group"'
  ) && ritualHtml.includes('class="pdp-ritual-variant-radio"'),
  "renderRitualSectionHtml renders labeled inline variant radio-pill picker for multi-variant product"
);
assert(
  ritualHtml.includes('value="1 oz" data-delta="-6"') &&
    ritualHtml.includes('class="pdp-variant-price">&middot; $14</small>'),
  "renderRitualSectionHtml renders option price and negative data-delta for price-tier options"
);

const soldOutVariantProd = {
  id: "test-base",
  name: "Test Base",
  price: 12,
  image: "/assets/img/bug-spray.jpg",
  category: "body",
  pairsWith: ["test-paired"]
};
const soldOutPairedProd = {
  id: "test-paired",
  name: "Test Paired",
  price: 10,
  image: "/assets/img/backroad-soak.jpg",
  category: "soaks",
  variants: {
    name: "Size",
    options: [
      { label: "Small", priceDelta: 0, soldOut: true },
      { label: "Large", priceDelta: 8 }
    ]
  }
};
const soldOutRitualHtml = buildScript.renderRitualSectionHtml(
  soldOutVariantProd,
  { "test-base": soldOutVariantProd, "test-paired": soldOutPairedProd },
  { soaks: "Soaks" }
);
assert(
  soldOutRitualHtml.includes('class="pdp-variant-option is-sold-out"') &&
    soldOutRitualHtml.includes(
      'value="Small" data-delta="0" data-product-id="test-paired" disabled aria-disabled="true" data-sold-out="true"'
    ) &&
    soldOutRitualHtml.includes("Small <small>sold out</small>"),
  "renderRitualSectionHtml disables soldOut variant options with sold-out badge"
);
assert(
  soldOutRitualHtml.includes(
    'value="Large" data-delta="8" data-product-id="test-paired" checked'
  ) && soldOutRitualHtml.includes('class="pdp-variant-price">&middot; $18</small>'),
  "renderRitualSectionHtml pre-selects first in-stock option and formats option price"
);
assert(
  soldOutRitualHtml.includes('id="pdpRitualTotalPrice">$30</span>'),
  "renderRitualSectionHtml includes default in-stock option delta in initial Selected Total"
);

const emptyRitualHtml = buildScript.renderRitualSectionHtml(
  { id: "tee", pairsWith: [], price: 20 },
  validMap
);
eq(
  emptyRitualHtml,
  "",
  "renderRitualSectionHtml returns empty string for product without pairsWith"
);

/* 9. Validate Generated PDP Ritual HTML */
console.log("\n--- 9. Generated PDP Ritual HTML Verification ---");
productsData.products.forEach((p) => {
  const pFile = path.join(ROOT, "products", `${p.id}.html`);
  const html = fs.readFileSync(pFile, "utf8");

  /* The build drops partners that cannot be bought (Coming Soon / no
     stock); a product whose every partner is unbuyable gets no section. */
  const buyablePartners = (Array.isArray(p.pairsWith) ? p.pairsWith : [])
    .map((id) => productsData.products.find((q) => q.id === id))
    .filter((q) => q && !q.comingSoon && q.stock !== 0);
  /* A coming-soon or sold-out product renders no ritual either: it is the
     ritual's own "This Item" row and part of "Add All". */
  if (
    Array.isArray(p.pairsWith) &&
    p.pairsWith.length > 0 &&
    (buyablePartners.length === 0 || p.comingSoon || p.stock === 0)
  ) {
    assert(
      !html.includes('class="pdp-ritual-section"'),
      `products/${p.id}.html renders no ritual section when every partner is unbuyable`
    );
  } else if (Array.isArray(p.pairsWith) && p.pairsWith.length > 0) {
    assert(
      html.includes('class="pdp-ritual-section"'),
      `products/${p.id}.html renders pdp-ritual-section`
    );
    assert(
      html.includes('id="pdpRitualSection"'),
      `products/${p.id}.html renders id="pdpRitualSection"`
    );
    assert(
      html.includes('id="pdpRitualAddBtn"'),
      `products/${p.id}.html renders id="pdpRitualAddBtn"`
    );
    assert(
      html.includes('id="pdpRitualTotalPrice"'),
      `products/${p.id}.html renders id="pdpRitualTotalPrice"`
    );
    assert(
      html.includes('class="pdp-ritual-checkbox"'),
      `products/${p.id}.html renders pdp-ritual-checkbox elements`
    );
    assert(
      html.includes(buildScript.escapeHtml(p.ritualTitle)),
      `products/${p.id}.html renders ritualTitle text`
    );
    assert(
      !html.includes('class="pdp-ritual-section reveal"') &&
        !html.includes('class="reveal pdp-ritual-section"'),
      `products/${p.id}.html does not have reveal class on ritual section`
    );
  }
});

/* 10. Validate Client JS Module Exports & Functions */
console.log("\n--- 10. Client JS Ritual Exports ---");
function createMockEl(tag = "div") {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  return {
    tagName: tag.toUpperCase(),
    attributes: attrs,
    style: {},
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (x) => classes.has(x),
      toggle: (x, force) => {
        if (force !== undefined) {
          if (force) classes.add(x);
          else classes.delete(x);
        } else if (classes.has(x)) classes.delete(x);
        else classes.add(x);
      }
    },
    hidden: false,
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) || null,
    removeAttribute: (k) => attrs.delete(k),
    hasAttribute: (k) => attrs.has(k),
    addEventListener: (evt, fn) => {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
    dispatchEvent: (evt) => {
      const fns = listeners.get(evt.type) || [];
      fns.forEach((fn) => fn(evt));
    },
    querySelector: () => createMockEl("div"),
    querySelectorAll: () => [],
    appendChild: (ch) => ch,
    textContent: "",
    innerHTML: ""
  };
}

const mockDoc = {
  documentElement: createMockEl("html"),
  body: createMockEl("body"),
  getElementById: () => createMockEl("div"),
  querySelector: () => createMockEl("div"),
  querySelectorAll: () => [],
  createElement: (tag) => createMockEl(tag),
  addEventListener: () => {}
};

const mockWin = {
  document: mockDoc,
  localStorage: {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
    clear: () => {}
  },
  matchMedia: () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {}
  }),
  location: {
    href: "https://yallternativeliving.com",
    pathname: "/",
    search: "",
    hash: ""
  },
  YL_PRODUCTS: productsData,
  addEventListener: () => {}
};

global.window = mockWin;
global.document = mockDoc;
global.localStorage = mockWin.localStorage;
global.navigator = { userAgent: "node" };

const mainJs = require("../assets/js/main.js");
assert(
  typeof mainJs.initPdpRitualSection === "function",
  "main.js exports initPdpRitualSection function"
);
assert(
  typeof mainJs.renderModalRitualHtml === "function",
  "main.js exports renderModalRitualHtml function"
);

const modalRitualHtml = mainJs.renderModalRitualHtml(frankincenseProd, {
  get: (id) => fixedMap[id]
});
assert(
  modalRitualHtml.includes('class="pdp-ritual-section pdp-ritual-compact"'),
  "renderModalRitualHtml produces compact modal ritual section"
);
assert(
  modalRitualHtml.includes("Complete the Ritual: " + mainJs.attrEsc(frankincenseProd.ritualTitle)),
  "renderModalRitualHtml includes ritualTitle"
);
assert(
  !modalRitualHtml.includes('<label class="pdp-ritual-item') &&
    modalRitualHtml.includes('<div class="pdp-ritual-item is-checked"'),
  "renderModalRitualHtml wraps tiles in non-label div.pdp-ritual-item"
);
assert(
  modalRitualHtml.includes(
    'class="pdp-ritual-variant-wrap pdp-variant-group pdp-ritual-variant-group"'
  ) &&
    modalRitualHtml.includes('class="pdp-ritual-variant-radio"') &&
    modalRitualHtml.includes('data-product-id="frankincense-salve"'),
  "renderModalRitualHtml renders inline variant radio pills for multi-variant primary product"
);
assert(
  !modalRitualHtml.includes(" for=") && (modalRitualHtml.match(/ id="/g) || []).length === 1,
  "renderModalRitualHtml has no for attributes and only the outer modalRitualSection id"
);

/* Test ritualDefaults fallback */
mockWin.YL_CONTENT = {
  site: {
    ritualDefaults: {
      title: "Botanical Pairing",
      subtitle: "Custom ritual pairing for maximum wellness."
    }
  }
};
const customRitualProd = {
  id: "test-prod",
  name: "Test Prod",
  price: 15,
  pairsWith: ["lavender-soak"]
};
const ritualFallbackHtml = mainJs.renderModalRitualHtml(customRitualProd, {
  get: (id) => fixedMap[id] || { id: "lavender-soak", name: "Lavender Soak", price: 16, stock: 5 }
});
assert(
  ritualFallbackHtml.includes("Complete the Ritual: Botanical Pairing"),
  "renderModalRitualHtml falls back to ritualDefaults.title when ritualTitle is omitted"
);
assert(
  ritualFallbackHtml.includes("Custom ritual pairing for maximum wellness."),
  "renderModalRitualHtml renders ritualDefaults.subtitle"
);

/* Test stockBadgeHTML with estimatedBatchDate */
const batchBadgeHtml = mainJs.stockBadgeHTML({
  id: "preorder-item",
  comingSoon: true,
  estimatedBatchDate: "October 31, 2026"
});
assert(
  batchBadgeHtml.includes('class="stock-badge badge-batch-date">Batch: October 31, 2026</span>'),
  "stockBadgeHTML renders badge-batch-date with batch date string"
);

console.log(`\npdp-merchandising.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
