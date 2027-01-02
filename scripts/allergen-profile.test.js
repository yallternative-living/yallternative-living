#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for assets/js/allergen-profile.js:
 * - canonical ALLERGEN_MAP key validation and normalization
 * - localStorage persistence under versioned key yl_allergen_profile_v1
 * - safe in-memory fallback when localStorage is unavailable or throws
 * - cross-tab storage event synchronization
 * - PDP conflict banner rendering, no-conflict hiding, badge highlighting,
 *   verbatim INCI preservation, alternatives link, and clear saved preferences
 * - Apothecary Quiz Step 4 pre-selection helper
 * - Shop filter binding & clear-saved-preferences button
 *
 * Run: node scripts/allergen-profile.test.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Window } = require("happy-dom");

const ROOT = path.resolve(__dirname, "..");
const CARD_UTILS_SRC = fs.readFileSync(path.join(ROOT, "assets/js/product-card-utils.js"), "utf8");
const PROFILE_SRC = fs.readFileSync(path.join(ROOT, "assets/js/allergen-profile.js"), "utf8");
const CART_MILESTONES_SRC = fs.readFileSync(
  path.join(ROOT, "assets/js/cart-milestones.js"),
  "utf8"
);
const SCENT_ALTS_SRC = fs.readFileSync(path.join(ROOT, "assets/js/scent-alternatives.js"), "utf8");
const { compileProductAllergens, annotateIngredient } = require("./build-site-data.js");

let passed = 0;
let failed = 0;

function assert(cond, label) {
  if (cond) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) passed++;
  else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

function createEnv(opts = {}) {
  const win = new Window({
    url: opts.url || "https://yallternativeliving.com/products/frankincense-salve.html",
    width: 1280,
    height: 800
  });
  const doc = win.document;
  if (opts.html) doc.body.innerHTML = opts.html;

  const storageListeners = [];
  const store = new Map();
  const fakeLocalStorage = opts.brokenStorage
    ? {
        getItem() {
          throw new Error("SecurityError: storage disabled");
        },
        setItem() {
          throw new Error("SecurityError: storage disabled");
        },
        removeItem() {
          throw new Error("SecurityError: storage disabled");
        }
      }
    : {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => {
          store.set(k, String(v));
        },
        removeItem: (k) => {
          store.delete(k);
        },
        clear: () => {
          store.clear();
        }
      };

  const ensuredCss = [];
  const sandbox = {
    window: null,
    globalThis: null,
    document: doc,
    Event: win.Event,
    YL_ENSURE_CSS: (href) => {
      ensuredCss.push(href);
    },
    addEventListener: (type, fn) => {
      if (type === "storage") storageListeners.push(fn);
    },
    localStorage: fakeLocalStorage
  };
  if (opts.throwingStorageGetter) {
    Object.defineProperty(sandbox, "localStorage", {
      get() {
        throw new Error("SecurityError: denied");
      }
    });
  }
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(CARD_UTILS_SRC, ctx, { filename: "product-card-utils.js" });
  vm.runInContext(PROFILE_SRC, ctx, { filename: "allergen-profile.js" });
  if (opts.loadMilestones) {
    vm.runInContext(CART_MILESTONES_SRC, ctx, { filename: "cart-milestones.js" });
  }
  if (opts.loadScentAlts) {
    vm.runInContext(SCENT_ALTS_SRC, ctx, { filename: "scent-alternatives.js" });
  }

  return {
    doc,
    store,
    sandbox,
    ensuredCss,
    profile: sandbox.YL_ALLERGEN_PROFILE,
    milestones: sandbox.YL_CART_MILESTONES,
    scentAlts: sandbox.YL_SCENT_ALTS,
    dispatchStorage(key, newValue) {
      storageListeners.forEach((fn) => fn({ key, newValue }));
    },
    cleanup() {
      win.close();
    }
  };
}

console.log("Running allergen-profile.js unit tests...");

// 1. Canonical normalization and localStorage persistence
{
  const env = createEnv();
  const { profile, store } = env;
  eq(profile.KEY, "yl_allergen_profile_v1", "uses versioned storage key");
  eq(
    profile.normalize(["Tree-Nuts", "beeswax", "unknown-key", "lanolin", "beeswax", "", null]),
    ["tree-nuts", "beeswax", "lanolin"],
    "normalizes, deduplicates, and filters to canonical ALLERGEN_MAP keys"
  );
  eq(profile.get(), [], "starts empty");
  profile.set(["tree-nuts", "lanolin", "bogus"]);
  eq(profile.get(), ["tree-nuts", "lanolin"], "reads back saved canonical keys");
  eq(
    JSON.parse(store.get(profile.KEY)),
    { v: 1, exclude: ["tree-nuts", "lanolin"] },
    "persists versioned JSON payload in localStorage"
  );
  profile.clear();
  eq(profile.get(), [], "clear() empties profile");
  assert(!store.has(profile.KEY), "clear() removes empty key from localStorage");
  env.cleanup();
}

// 2. Safe in-memory fallback when localStorage throws or getter throws
{
  const env = createEnv({ brokenStorage: true });
  env.profile.set(["beeswax", "lanolin"]);
  eq(
    env.profile.get(),
    ["beeswax", "lanolin"],
    "falls back to in-memory state when setItem/getItem throw"
  );
  env.profile.clear();
  eq(env.profile.get(), [], "in-memory fallback clears cleanly");
  env.cleanup();

  const env2 = createEnv({ throwingStorageGetter: true });
  env2.profile.set(["sls"]);
  eq(env2.profile.get(), ["sls"], "survives throwing window.localStorage getter");
  env2.cleanup();
}

// 3. Cross-tab storage event sync
{
  const env = createEnv();
  const seen = [];
  const unsub = env.profile.subscribe((list, src) => seen.push({ list, src }));
  env.dispatchStorage(env.profile.KEY, JSON.stringify({ v: 1, exclude: ["beeswax", "tree-nuts"] }));
  eq(
    seen,
    [{ list: ["beeswax", "tree-nuts"], src: "storage" }],
    "notifies subscribers on storage event"
  );
  env.dispatchStorage("unrelated_key", "123");
  eq(seen.length, 1, "ignores unrelated storage keys");
  unsub();
  env.dispatchStorage(env.profile.KEY, null);
  eq(seen.length, 1, "unsubscribe stops receiving updates");
  env.cleanup();
}

// 4. PDP conflict banner rendering, badge highlighting, verbatim INCI preservation, and clear action
{
  const pdpHtml = `
    <div class="pdp-details">
      <div class="pdp-price-row"><span class="price">$20</span></div>
      <fieldset class="pdp-variant-group"><legend>Size</legend></fieldset>
      <div class="pdp-actions"><button id="pdpAddToCart">Add to Cart</button></div>
    </div>
    <div class="pdp-ingredients-block">
      <ul class="pdp-ingredients-list">
        <li class="ing-item"><span class="ing-row"><span class="ing-name">Beeswax</span><span class="ing-badge ing-badge--allergen" data-allergen="beeswax">Beeswax</span></span></li>
        <li class="ing-item"><span class="ing-row"><span class="ing-name">Shea Butter</span></span></li>
        <li class="ing-item"><span class="ing-row"><span class="ing-name">Almond Oil</span><span class="ing-badge ing-badge--allergen" data-allergen="tree-nuts">Tree Nut</span></span></li>
        <li class="ing-item"><span class="ing-row"><span class="ing-name">Essential Oils</span><span class="ing-badge ing-badge--allergen" data-allergen="essential-oils">Essential Oils</span></span></li>
      </ul>
    </div>
  `;
  const env = createEnv({ html: pdpHtml });
  env.profile.set(["tree-nuts", "beeswax"]);
  env.profile.initPdp(env.doc);

  const banner = env.doc.getElementById("pdpAllergenBanner");
  assert(Boolean(banner), "renders PDP conflict banner when saved exclusions match product");
  eq(
    env.ensuredCss,
    ["/assets/css/pdp-allergen.css"],
    "loads pdp-allergen.css via YL_ENSURE_CSS when allergens match"
  );
  const details = env.doc.querySelector(".pdp-details");
  const variantGroup = env.doc.querySelector(".pdp-variant-group");
  assert(
    banner.nextElementSibling === variantGroup && banner.parentNode === details,
    "inserts conflict banner directly above the buy box size selector"
  );
  assert(
    banner.getAttribute("role") === "region" &&
      banner.getAttribute("aria-labelledby") === "pdpAllergenBannerTitle",
    "conflict banner has accessible region role and labelledby"
  );
  assert(
    banner.textContent.includes("Matches your saved sensitivities") &&
      banner.textContent.includes("Beeswax") &&
      banner.textContent.includes("Tree Nuts (Almond Oil)") &&
      !/hypoallergenic/i.test(banner.textContent),
    "banner copy names matched allergens without hypoallergenic claims"
  );

  const altLink = banner.querySelector(".pdp-allergen-alt-link");
  eq(
    altLink.getAttribute("href"),
    "/shop.html?exclude=tree-nuts,beeswax",
    "alternatives link carries saved exclusions to shop.html"
  );

  const beeswaxBadge = env.doc.querySelector('[data-allergen="beeswax"]');
  const nutBadge = env.doc.querySelector('[data-allergen="tree-nuts"]');
  const eoBadge = env.doc.querySelector('[data-allergen="essential-oils"]');
  assert(
    beeswaxBadge.classList.contains("ing-badge--matched"),
    "highlights matching beeswax badge"
  );
  assert(nutBadge.classList.contains("ing-badge--matched"), "highlights matching tree-nuts badge");
  assert(
    !eoBadge.classList.contains("ing-badge--matched"),
    "does not highlight non-excluded essential-oils badge"
  );

  // Verbatim INCI ingredient names and badge text must remain untouched
  eq(
    [...env.doc.querySelectorAll(".ing-name")].map((el) => el.textContent),
    ["Beeswax", "Shea Butter", "Almond Oil", "Essential Oils"],
    "preserves verbatim INCI ingredient text"
  );
  eq(nutBadge.textContent, "Tree Nut", "preserves original allergen badge text");

  // Clicking Clear saved preferences removes banner, clears highlights, and clears storage
  banner.querySelector(".pdp-allergen-clear-btn").click();
  assert(
    !env.doc.getElementById("pdpAllergenBanner"),
    "clearing preferences removes conflict banner"
  );
  assert(
    !beeswaxBadge.classList.contains("ing-badge--matched"),
    "clearing preferences removes badge highlights"
  );
  eq(env.profile.get(), [], "clearing preferences empties stored profile");

  // Product with no conflicting allergens shows no banner and does not request CSS
  env.ensuredCss.length = 0;
  env.profile.set(["lanolin"]);
  env.profile.syncPdpConflicts(env.doc);
  assert(
    !env.doc.getElementById("pdpAllergenBanner"),
    "shows no banner when saved allergens do not conflict"
  );
  eq(env.ensuredCss, [], "does not load pdp-allergen.css when saved allergens do not conflict");
  env.cleanup();
}

// 5. Quiz Step 4 pre-selection helper
{
  const quizHtml = `
    <div id="quiz-step-4">
      <input type="checkbox" class="quiz-option-checkbox" value="none" data-exclusive="true" checked>
      <input type="checkbox" class="quiz-option-checkbox" value="tree-nuts">
      <input type="checkbox" class="quiz-option-checkbox" value="lanolin">
      <input type="checkbox" class="quiz-option-checkbox" value="beeswax">
    </div>
  `;
  const env = createEnv({ html: quizHtml });
  env.profile.set(["lanolin", "tree-nuts"]);
  const step = env.doc.getElementById("quiz-step-4");
  env.profile.applyToQuizStep(step);
  eq(
    [...step.querySelectorAll("input:checked")].map((i) => i.value),
    ["tree-nuts", "lanolin"],
    "pre-selects saved exclusions on Step 4 and unchecks exclusive none option"
  );
  env.cleanup();
}

// 6. Build-time INCI allergen inference rules + potions category topical handling
{
  // Tree nuts INCI & common names
  for (const ing of [
    "Prunus amygdalus dulcis oil",
    "Juglans regia (Walnut) oil",
    "Corylus avellana (Hazelnut) oil",
    "Macadamia ternifolia seed oil",
    "Carya illinoinensis (Pecan) oil",
    "Anacardium occidentale (Cashew) butter",
    "Pistachio seed oil",
    "Brazil nut oil",
    "Bertholletia excelsa seed oil",
    "Kukui nut oil"
  ]) {
    const ann = annotateIngredient(ing, { isTopical: true });
    assert(
      ann.allergens.some((a) => a.key === "tree-nuts"),
      `detects tree-nuts for INCI/nut ingredient: ${ing}`
    );
  }

  // Named essential oils (including INCI botanical names)
  for (const ing of [
    "Lavandula angustifolia oil",
    "Peppermint oil",
    "Mentha piperita oil",
    "Boswellia oil",
    "Frankincense oil",
    "Melaleuca oil",
    "Tea tree oil",
    "Sweet orange oil",
    "Eucalyptus oil",
    "Clary sage oil",
    "Rosmarinus oil",
    "Rosemary oil"
  ]) {
    const ann = annotateIngredient(ing, { isTopical: true });
    assert(
      ann.allergens.some((a) => a.key === "essential-oils"),
      `detects essential-oils for named/INCI oil: ${ing}`
    );
  }

  // Lanolin INCI synonyms
  for (const ing of ["Adeps lanae", "Wool wax"]) {
    const ann = annotateIngredient(ing, { isTopical: true });
    assert(
      ann.allergens.some((a) => a.key === "lanolin"),
      `detects lanolin for synonym: ${ing}`
    );
  }

  // SLS INCI synonym
  const sds = annotateIngredient("Sodium dodecyl sulfate", { isTopical: true });
  assert(
    sds.allergens.some((a) => a.key === "sls"),
    "detects sls for Sodium dodecyl sulfate"
  );

  // "potions" category is no longer unconditionally skipped by NON_TOPICAL_CATEGORIES
  eq(
    compileProductAllergens({
      id: "midnight-potion",
      category: "potions",
      ingredientsLabel: "Ingredients",
      ingredients: ["Prunus amygdalus dulcis oil", "Lavender oil", "Adeps lanae"]
    }),
    ["tree-nuts", "essential-oils", "lanolin"],
    "compiles topical allergens for potions category when ingredientsLabel is Ingredients"
  );

  // Apparel and gift-cards remain non-topical even if ingredientsLabel is Ingredients
  eq(
    compileProductAllergens({
      id: "graphic-tee",
      category: "apparel",
      ingredientsLabel: "Ingredients",
      ingredients: ["Walnut dyed cotton"]
    }),
    [],
    "still skips topical allergen inference for apparel"
  );
  eq(
    compileProductAllergens({
      id: "digital-card",
      category: "gift-cards",
      ingredientsLabel: "Ingredients",
      ingredients: ["Almond paper"]
    }),
    [],
    "still skips topical allergen inference for gift-cards"
  );
}

// 7. PDP data-product-allergens fallback + #pdpRitualSection partner conflict unchecking
{
  const pdpRitualHtml = `
    <div class="pdp-details" data-product-allergens="beeswax,essential-oils">
      <div class="pdp-price-row"><span class="price">$22</span></div>
      <div class="pdp-actions"><button id="pdpAddToCart">Add to Cart</button></div>
    </div>
    <section id="pdpRitualSection">
      <div class="pdp-ritual-item" data-product-id="partner-wax">
        <input type="checkbox" checked>
      </div>
      <div class="pdp-ritual-item" data-product-id="partner-safe">
        <input type="checkbox" checked>
      </div>
    </section>
  `;
  const env = createEnv({ html: pdpRitualHtml });
  env.sandbox.YL_PRODUCTS = {
    products: [
      { id: "partner-wax", name: "Wax Partner", allergens: ["beeswax"] },
      { id: "partner-safe", name: "Safe Partner", allergens: [] }
    ]
  };
  const waxRow = env.doc.querySelector('[data-product-id="partner-wax"]');
  const safeRow = env.doc.querySelector('[data-product-id="partner-safe"]');
  const waxCb = waxRow.querySelector('input[type="checkbox"]');
  const safeCb = safeRow.querySelector('input[type="checkbox"]');
  let waxChangeEvents = 0;
  waxCb.addEventListener("change", () => waxChangeEvents++);

  env.profile.set(["beeswax", "essential-oils"]);
  env.profile.initPdp(env.doc);

  const banner = env.doc.getElementById("pdpAllergenBanner");
  assert(
    Boolean(banner) &&
      banner.textContent.includes("Beeswax") &&
      banner.textContent.includes("Essential Oils"),
    "renders PDP conflict banner from data-product-allergens even without ingredient badges"
  );
  eq(
    waxRow.getAttribute("data-allergen-conflict"),
    "true",
    "marks conflicting ritual partner row with data-allergen-conflict=true"
  );
  eq(waxCb.checked, false, "unchecks conflicting ritual partner checkbox");
  eq(waxChangeEvents, 1, "dispatches change event when unchecking conflicting ritual partner");
  eq(
    safeRow.getAttribute("data-allergen-conflict"),
    null,
    "does not mark non-conflicting ritual partner row"
  );
  eq(safeCb.checked, true, "keeps non-conflicting ritual partner checkbox checked");

  env.profile.clear();
  env.profile.syncPdpConflicts(env.doc);
  eq(
    waxRow.getAttribute("data-allergen-conflict"),
    null,
    "removes data-allergen-conflict from ritual partner row when exclusions cleared"
  );
  env.cleanup();
}

// 8. cart-milestones avoids allergen-conflicting auto free gift
{
  const env = createEnv({ loadMilestones: true });
  const fg = {
    name: "Free Mini",
    threshold: 65,
    options: [
      { id: "mini-wax-salve", name: "Mini Wax Salve", allergens: ["beeswax"] },
      { id: "mini-sugar-scrub", name: "Mini Sugar Scrub", allergens: ["essential-oils"] },
      { id: "mini-plain-soak", name: "Mini Plain Soak", allergens: [] }
    ]
  };

  // Empty profile picks first option
  eq(
    env.milestones.selectedFreeGiftOption(fg, "")?.id,
    "mini-wax-salve",
    "cart-milestones picks first free gift option when allergen profile is empty"
  );

  // Excluding beeswax skips mini-wax-salve and auto-selects mini-sugar-scrub
  env.profile.set(["beeswax"]);
  eq(
    env.milestones.selectedFreeGiftOption(fg, "")?.id,
    "mini-sugar-scrub",
    "cart-milestones skips beeswax-conflicting free gift option"
  );

  // Excluding both beeswax and essential-oils picks mini-plain-soak
  env.profile.set(["beeswax", "essential-oils"]);
  eq(
    env.milestones.selectedFreeGiftOption(fg, "")?.id,
    "mini-plain-soak",
    "cart-milestones selects first safe free gift option across multiple exclusions"
  );

  // When all options conflict, returns null (fails closed instead of auto-adding allergen)
  const allConflictFg = {
    name: "Free Mini",
    threshold: 65,
    options: [
      { id: "mini-wax-salve", name: "Mini Wax Salve", allergens: ["beeswax"] },
      { id: "mini-eo-balm", name: "Mini EO Balm", allergens: ["essential-oils"] }
    ]
  };
  eq(
    env.milestones.selectedFreeGiftOption(allConflictFg, ""),
    null,
    "cart-milestones returns null when every free gift option conflicts with saved allergens"
  );

  // Explicit user choice is still honored
  eq(
    env.milestones.selectedFreeGiftOption(fg, "mini-wax-salve")?.id,
    "mini-wax-salve",
    "cart-milestones preserves explicit user freeGiftId override"
  );
  env.cleanup();
}

// 9. scent-alternatives excludes allergen-conflicting products
{
  const env = createEnv({ loadScentAlts: true });
  const current = {
    id: "sold-out-lavender",
    name: "Sold Out Lavender Salve",
    category: "salves",
    scent: "Lavender",
    inStock: false
  };
  const catalog = [
    current,
    {
      id: "lav-beeswax",
      name: "Lavender Beeswax Balm",
      category: "salves",
      scent: "Lavender",
      inStock: true,
      price: 18,
      allergens: ["beeswax"]
    },
    {
      id: "lav-vegan",
      name: "Lavender Vegan Soak",
      category: "soaks",
      scent: "Lavender",
      inStock: true,
      price: 16,
      allergens: []
    }
  ];

  // With beeswax excluded, lav-beeswax is filtered out
  env.profile.set(["beeswax"]);
  eq(
    env.scentAlts.findInStockAlternatives(current, catalog).map((p) => p.id),
    ["lav-vegan"],
    "scent-alternatives excludes products matching saved allergen exclusions"
  );

  // Clearing profile restores both candidates (same-category beeswax ranks first)
  env.profile.clear();
  eq(
    env.scentAlts.findInStockAlternatives(current, catalog).map((p) => p.id),
    ["lav-beeswax", "lav-vegan"],
    "scent-alternatives restores all buyable candidates when allergen profile is cleared"
  );
  env.cleanup();
}

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
