#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Runtime unit tests for `buildFilters` in assets/js/shop-filters.js
 * and its main.js dependency wiring (`cssAttrEsc`, `filterBundlesList`,
 * `renderBundles`, `sortProducts`).
 *
 * Uses happy-dom and static fixtures from scripts/fixtures/catalog/ so the
 * suite runs in Node inside the parallel CI `qa` pool with zero browser
 * launches and zero live-data reads.
 *
 * Run: node scripts/shop-filters.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Window } = require("happy-dom");

const ROOT_DIR = path.resolve(__dirname, "..");
const FIXTURES_DIR = path.join(__dirname, "fixtures", "catalog");

const FIXTURE_PRODUCTS = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, "products.json"), "utf8")
);
const FIXTURE_CONTENT = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, "content.json"), "utf8")
);

const STOREFRONT_UTILS_SRC = fs.readFileSync(
  path.join(ROOT_DIR, "assets/js/storefront-utils.js"),
  "utf8"
);
const EVENT_TIME_UTILS_SRC = fs.readFileSync(
  path.join(ROOT_DIR, "assets/js/event-time-utils.js"),
  "utf8"
);
const PRODUCT_CARD_UTILS_SRC = fs.readFileSync(
  path.join(ROOT_DIR, "assets/js/product-card-utils.js"),
  "utf8"
);
const PRODUCT_CARD_HELPERS_SRC = fs.readFileSync(
  path.join(ROOT_DIR, "assets/js/product-card-helpers.js"),
  "utf8"
);
const BUNDLE_CARD_UTILS_SRC = fs.readFileSync(
  path.join(ROOT_DIR, "assets/js/bundle-card-utils.js"),
  "utf8"
);
const SHOP_FILTERS_SRC = fs.readFileSync(path.join(ROOT_DIR, "assets/js/shop-filters.js"), "utf8");
const SHOP_SEARCH_ENGINE_SRC = fs.readFileSync(
  path.join(ROOT_DIR, "assets/js/shop-search-engine.js"),
  "utf8"
);
const SHOP_BUNDLES_SRC = fs.readFileSync(path.join(ROOT_DIR, "assets/js/shop-bundles.js"), "utf8");
const MEDICAL_QUERY_ROUTER_SRC = fs.readFileSync(
  path.join(ROOT_DIR, "assets/js/medical-query-router.js"),
  "utf8"
);
const PRODUCT_CARD_GRID_SRC = fs.readFileSync(
  path.join(ROOT_DIR, "assets/js/product-card-grid.js"),
  "utf8"
);
const MAIN_JS_SRC = fs.readFileSync(path.join(ROOT_DIR, "assets/js/main.js"), "utf8");

function buildShopMarkup(extraTagButtonsHtml = "", bundlesListInnerHtml = "") {
  return `
    <main>
      <div class="shop-controls" id="shopControls">
        <form id="shopSearchForm" class="shop-search">
          <label for="shopSearch" class="sr-only">Search products</label>
          <input type="search" id="shopSearch" name="q" placeholder="Search" autocomplete="off" />
        </form>
        <div class="shop-controls-actions" id="shopControlsActions">
          <p class="shop-count" id="shopCount" aria-live="polite"></p>
          <div class="shop-mobile-bar" id="shopMobileBar">
            <button type="button" class="shop-mobile-btn" id="shopFilterOpenBtn" aria-expanded="false">
              <span>Filter</span>
              <span class="shop-filter-count" id="shopFilterCount" aria-hidden="true" hidden>0</span>
            </button>
            <button type="button" class="shop-mobile-btn" id="shopSortOpenBtn" aria-expanded="false">
              <span>Sort</span>
            </button>
          </div>
          <div class="shop-sort">
            <select id="sortSelect" name="sort">
              <option value="featured">Featured</option>
              <option value="rating-desc">Highest Rated</option>
              <option value="price-asc">Price: Low to High</option>
              <option value="price-desc">Price: High to Low</option>
              <option value="name-asc">Name: A to Z</option>
            </select>
          </div>
        </div>
        <div class="shop-toolbar">
          <div id="filterRow" class="filter-row"></div>
        </div>
      </div>
      <div class="shop-intensity-bar" id="intensityFilterWrap">
        <span class="shop-sheet-label attr-filter-label" id="intensityFilterLabel">Scent Intensity</span>
        <div id="intensityFilterRow" class="filter-row concern-filter-row" role="group" aria-labelledby="intensityFilterLabel">
          <button class="intensity-pill active" type="button" data-intensity="all" aria-pressed="true">All Intensities</button>
          <button class="intensity-pill" type="button" data-intensity="Unscented" aria-pressed="false">Unscented</button>
          <button class="intensity-pill" type="button" data-intensity="Subtle" aria-pressed="false">Subtle</button>
          <button class="intensity-pill" type="button" data-intensity="Medium" aria-pressed="false">Medium</button>
          <button class="intensity-pill" type="button" data-intensity="Strong" aria-pressed="false">Strong</button>
        </div>
      </div>

      <div class="shop-active-filters" id="shopActiveFilters" role="group" hidden>
        <span id="shopChipRemoveLabel" hidden>Remove</span>
        <div class="shop-active-filters-list" id="shopActiveFiltersList"></div>
        <button type="button" class="shop-chip shop-chip-clear" id="shopClearFiltersBtn">Clear all</button>
      </div>
      <div class="shop-count-row" id="shopMobileCountSlot"></div>

      <dialog class="shop-filter-sheet" id="shopFilterSheet">
        <div class="shop-sheet-body" id="shopFilterSheetBody">
          <div id="shopSheetCategorySlot"></div>
          <div id="shopSheetIntensitySlot"></div>
          <div id="shopSheetConcernSlot">
            <div id="concernFilterWrap">
              <div id="concernFilterRow" class="filter-row concern-filter-row" role="group"></div>
            </div>
          </div>
          <div id="shopSheetPriceSlot">
            <div id="priceFilterRow" class="filter-row concern-filter-row" role="group">
              <button class="concern-pill active" type="button" data-price="all" aria-pressed="true">All Prices</button>
              <button class="concern-pill" type="button" data-price="under-15" aria-pressed="false">Under $15</button>
              <button class="concern-pill" type="button" data-price="15-25" aria-pressed="false">$15-$25</button>
              <button class="concern-pill" type="button" data-price="25-40" aria-pressed="false">$25-$40</button>
              <button class="concern-pill" type="button" data-price="40-plus" aria-pressed="false">$40+</button>
            </div>
          </div>
          <div id="shopSheetScentSlot">
            <span id="scentFieldWrap" hidden>
              <select id="scentSelect" name="scent">
                <option value="all">Any</option>
              </select>
            </span>
          </div>
          <div id="shopSheetAttributeSlot">
            <div id="attributeFiltersWrap" class="attr-filters-wrap">
              <div id="tagFilterRow" class="filter-row concern-filter-row" role="group">
                <button class="concern-pill" type="button" data-tag="vegan" aria-pressed="false">Vegan</button>
                <button class="concern-pill" type="button" data-tag="essential-oil-free" aria-pressed="false">Essential Oil Free</button>
                <button class="concern-pill" type="button" data-tag="unscented" aria-pressed="false">Unscented</button>
                <button class="concern-pill" type="button" data-tag="sensitive-safe" aria-pressed="false">Sensitive Safe</button>
                ${extraTagButtonsHtml}
                <button class="concern-pill" type="button" id="inStockToggleBtn" data-instock-toggle="1" aria-pressed="false">In-Stock Only</button>
              </div>
              <div id="allergenFilterRow" class="filter-row concern-filter-row" role="group">
                <button class="concern-pill" type="button" data-exclude-allergen="tree-nuts" aria-pressed="false">No Almond Oil / Tree Nuts</button>
                <button class="concern-pill" type="button" data-exclude-allergen="beeswax" aria-pressed="false">No Beeswax</button>
                <button class="concern-pill" type="button" data-exclude-allergen="baking-soda" aria-pressed="false">No Baking Soda</button>
                <button class="concern-pill" type="button" data-exclude-allergen="essential-oils" aria-pressed="false">No Essential Oils</button>
                <button class="concern-pill" type="button" data-exclude-allergen="sls" aria-pressed="false">No SLS</button>
              </div>
            </div>
          </div>
          <div id="shopSheetSortSlot"></div>
        </div>
        <div class="shop-sheet-footer">
          <button type="button" id="shopSheetClearBtn">Clear all</button>
          <button type="button" id="shopSheetApplyBtn">Apply <span id="shopSheetApplyCount"></span></button>
        </div>
      </dialog>

      <div id="shop-catalog"></div>
      <div id="shopGrid" class="grid grid-3 stagger"></div>

      <section class="bundles-section" id="gift-sets">
        <div id="bundlesList" class="grid grid-3">${bundlesListInnerHtml}</div>
      </section>
    </main>
  `;
}

/**
 * Boot a fresh happy-dom window wired with storefront-utils.js, shop-filters.js,
 * and main.js against cloned static catalog fixtures.
 */
function createShopEnv(options = {}) {
  const query = options.query || "";
  const hash = options.hash || "";
  const url = `https://yallternativeliving.com/shop.html${query}${hash}`;
  const win = new Window({ url });
  const doc = win.document;

  const catalog = structuredClone(FIXTURE_PRODUCTS);
  const content = structuredClone(FIXTURE_CONTENT);
  if (typeof options.mutateCatalog === "function") {
    options.mutateCatalog(catalog);
  }
  if (typeof options.mutateContent === "function") {
    options.mutateContent(content);
  }

  doc.body.innerHTML = buildShopMarkup(
    options.extraTagButtonsHtml || "",
    options.bundlesListInnerHtml || ""
  );

  win.YL_PRODUCTS = catalog;
  win.YL_CONTENT = content;
  win.YL_SEARCH_INDEX = {};
  win.fetch = () =>
    Promise.resolve({
      ok: false,
      status: 404,
      json: () => Promise.resolve({})
    });
  win.requestAnimationFrame = (fn) => {
    fn();
    return 1;
  };
  win.cancelAnimationFrame = () => {};
  win.matchMedia = () => ({
    matches: false,
    media: "",
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {}
  });
  win.scrollTo = () => {};
  if (typeof options.beforeBoot === "function") {
    options.beforeBoot(win, doc);
  }

  const context = vm.createContext(win);
  vm.runInContext(STOREFRONT_UTILS_SRC, context, { filename: "assets/js/storefront-utils.js" });
  vm.runInContext(EVENT_TIME_UTILS_SRC, context, { filename: "assets/js/event-time-utils.js" });
  vm.runInContext(PRODUCT_CARD_UTILS_SRC, context, {
    filename: "assets/js/product-card-utils.js"
  });
  vm.runInContext(PRODUCT_CARD_HELPERS_SRC, context, {
    filename: "assets/js/product-card-helpers.js"
  });
  vm.runInContext(BUNDLE_CARD_UTILS_SRC, context, {
    filename: "assets/js/bundle-card-utils.js"
  });
  vm.runInContext(SHOP_FILTERS_SRC, context, { filename: "assets/js/shop-filters.js" });
  vm.runInContext(SHOP_SEARCH_ENGINE_SRC, context, { filename: "assets/js/shop-search-engine.js" });
  vm.runInContext(SHOP_BUNDLES_SRC, context, { filename: "assets/js/shop-bundles.js" });
  vm.runInContext(MEDICAL_QUERY_ROUTER_SRC, context, {
    filename: "assets/js/medical-query-router.js"
  });
  vm.runInContext(PRODUCT_CARD_GRID_SRC, context, {
    filename: "assets/js/product-card-grid.js"
  });
  vm.runInContext(MAIN_JS_SRC, context, { filename: "assets/js/main.js" });

  return {
    win,
    doc,
    catalog,
    getGridIds() {
      return Array.from(doc.querySelectorAll("#shopGrid article.card[data-id]"), (el) =>
        el.getAttribute("data-id")
      );
    },
    getGridBundleIds() {
      return Array.from(
        doc.querySelectorAll("#shopGrid article.bundle-card[data-bundle-id]"),
        (el) => el.getAttribute("data-bundle-id")
      );
    },
    getSectionBundleIds() {
      return Array.from(
        doc.querySelectorAll("#bundlesList article.bundle-card[data-bundle-id]"),
        (el) => el.getAttribute("data-bundle-id")
      );
    },
    getActiveChips() {
      return Array.from(doc.querySelectorAll("#shopActiveFiltersList .shop-chip"), (el) => {
        const labelEl = el.querySelector("span[id]") || el.firstElementChild;
        return {
          kind: el.getAttribute("data-chip"),
          value: el.getAttribute("data-chip-value") || "",
          label: labelEl ? labelEl.textContent.trim() : el.textContent.trim(),
          el
        };
      });
    },
    close() {
      try {
        win.close();
      } catch {
        // Ignore teardown noise
      }
    }
  };
}

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err && err.stack ? err.stack : err}`);
  }
}

console.log("Running shop-filters.js unit tests (happy-dom + static catalog fixtures)...");

// ---------------------------------------------------------------------------
// 1. URL hydration (?tags=, ?exclude=, ?inStock=1, ?q=)
// ---------------------------------------------------------------------------
test("URL hydration populates tags, exclude, inStock, query, grid, and active chips", () => {
  const env = createShopEnv({
    query: "?tags=vegan&exclude=tree-nuts&inStock=1&q=scrub"
  });
  try {
    const veganBtn = env.doc.querySelector('#tagFilterRow [data-tag="vegan"]');
    const nutBtn = env.doc.querySelector('#allergenFilterRow [data-exclude-allergen="tree-nuts"]');
    const inStockBtn = env.doc.getElementById("inStockToggleBtn");
    const searchInput = env.doc.getElementById("shopSearch");

    assert.strictEqual(
      veganBtn.getAttribute("aria-pressed"),
      "true",
      "vegan button should be active"
    );
    assert.strictEqual(
      nutBtn.getAttribute("aria-pressed"),
      "true",
      "tree-nuts exclude button should be active"
    );
    assert.strictEqual(
      inStockBtn.getAttribute("aria-pressed"),
      "true",
      "inStock button should be active"
    );
    assert.strictEqual(searchInput.value, "scrub", "search input should hydrate from ?q=");

    const gridIds = env.getGridIds();
    assert.ok(
      gridIds.includes("hand-scrub"),
      "hand-scrub should match vegan, tree-nut-free, in-stock scrub"
    );
    assert.ok(
      !gridIds.includes("sugar-scrub"),
      "sugar-scrub (tree-nuts + comingSoon) must be excluded"
    );
    for (const id of gridIds) {
      const p = env.catalog.products.find((item) => item.id === id);
      assert.ok((p.tags || []).includes("vegan"), `matched product ${id} must have vegan tag`);
      assert.ok(
        !(p.allergens || []).includes("tree-nuts"),
        `matched product ${id} must not contain tree-nuts`
      );
    }

    const chips = env.getActiveChips();
    const chipLabels = chips.map((c) => c.label);
    assert.ok(chipLabels.includes("Vegan"), "should render Vegan chip");
    assert.ok(
      chipLabels.includes("No Almond Oil / Tree Nuts"),
      "should render No Almond Oil / Tree Nuts chip"
    );
    assert.ok(chipLabels.includes("In-Stock Only"), "should render In-Stock Only chip");
    assert.ok(chipLabels.includes("“scrub”"), "should render quoted query chip");
    assert.strictEqual(
      env.doc.getElementById("shopActiveFilters").hidden,
      false,
      "active filters container should be visible"
    );
  } finally {
    env.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Adversarial quote and bracket query values
// ---------------------------------------------------------------------------
test('Adversarial URL ?tags=foo"bar]&exclude=tree-nuts&inStock=1&q=salve preserves later params and renders chips', () => {
  const env = createShopEnv({
    query: '?tags=foo"bar]&exclude=tree-nuts&inStock=1&q=salve'
  });
  try {
    const nutBtn = env.doc.querySelector('#allergenFilterRow [data-exclude-allergen="tree-nuts"]');
    const inStockBtn = env.doc.getElementById("inStockToggleBtn");
    const searchInput = env.doc.getElementById("shopSearch");

    assert.strictEqual(
      nutBtn.getAttribute("aria-pressed"),
      "true",
      "exclude=tree-nuts must still hydrate after malformed tags token"
    );
    assert.strictEqual(
      inStockBtn.getAttribute("aria-pressed"),
      "true",
      "inStock=1 must still hydrate after malformed tags token"
    );
    assert.strictEqual(
      searchInput.value,
      "salve",
      "q=salve must still hydrate after malformed tags token"
    );

    const chips = env.getActiveChips();
    const chipLabels = chips.map((c) => c.label);
    assert.deepStrictEqual(
      chipLabels,
      ["No Almond Oil / Tree Nuts", "In-Stock Only", "“salve”"],
      "active chips should include exclude, inStock, and q while ignoring invalid tag token"
    );
    assert.strictEqual(
      env.doc.getElementById("shopFilterCount").textContent,
      "2",
      "filter count badge should count exclude + inStock (2), excluding q"
    );

    // Every fixture salve contains tree-nuts, so excluding tree-nuts with q=salve should hide them
    const gridIds = env.getGridIds();
    for (const id of gridIds) {
      const p = env.catalog.products.find((item) => item.id === id);
      assert.ok(
        !(p.allergens || []).includes("tree-nuts"),
        `excluded allergen tree-nuts must not appear in results (${id})`
      );
    }
  } finally {
    env.close();
  }
});

test("Adversarial tokens mixed with valid tokens in tags and exclude keep valid tokens", () => {
  const env = createShopEnv({
    query: '?tags=foo"bar\\],vegan&exclude=bad"val],beeswax'
  });
  try {
    const veganBtn = env.doc.querySelector('#tagFilterRow [data-tag="vegan"]');
    const beeswaxBtn = env.doc.querySelector(
      '#allergenFilterRow [data-exclude-allergen="beeswax"]'
    );
    assert.strictEqual(
      veganBtn.getAttribute("aria-pressed"),
      "true",
      "valid vegan tag should hydrate"
    );
    assert.strictEqual(
      beeswaxBtn.getAttribute("aria-pressed"),
      "true",
      "valid beeswax allergen exclusion should hydrate"
    );

    const chipLabels = env.getActiveChips().map((c) => c.label);
    assert.deepStrictEqual(chipLabels, ["Vegan", "No Beeswax"]);
  } finally {
    env.close();
  }
});

test("btnLabel and readListParam safely match attribute values containing quotes and brackets", () => {
  const env = createShopEnv({
    extraTagButtonsHtml:
      '<button class="concern-pill" type="button" data-tag="quote&quot;tag]" aria-pressed="false">Quoted Tag Label</button>',
    query: '?tags=quote"tag]'
  });
  try {
    const chips = env.getActiveChips();
    assert.strictEqual(chips.length, 1, "quoted/bracketed tag button should hydrate");
    assert.strictEqual(chips[0].kind, "tag", "active chip carries data-chip=tag");
    assert.strictEqual(
      chips[0].label,
      "Quoted Tag Label",
      "btnLabel should resolve textContent via escaped attribute selector without throwing"
    );
    const chipBtn = chips[0].el;
    const labelSpan = chipBtn.querySelector("span[id]");
    assert.ok(labelSpan, "active chip renders label span with safe id");
    assert.ok(
      /^[A-Za-z0-9_-]+$/.test(labelSpan.id),
      `chip label id must contain only safe HTML id characters (got ${labelSpan.id})`
    );
    assert.strictEqual(
      chipBtn.getAttribute("aria-labelledby"),
      `shopChipRemoveLabel ${labelSpan.id}`,
      "aria-labelledby must reference shopChipRemoveLabel and sanitized span id without attribute breakout"
    );
    assert.strictEqual(
      chipBtn.hasAttribute("tag]"),
      false,
      "quoted tag value must not inject stray attributes onto chip button"
    );
  } finally {
    env.close();
  }
});

test("makeShopFilters local cssAttrEsc fallback works when cssAttrEsc dependency is omitted", () => {
  const makeShopFilters = require("../assets/js/shop-filters.js");
  const win = new Window({
    url: 'https://yallternativeliving.com/shop.html?tags=foo"bar],vegan&exclude=tree-nuts&inStock=1&q=salve'
  });
  try {
    const doc = win.document;
    doc.body.innerHTML = buildShopMarkup();
    const catalog = structuredClone(FIXTURE_PRODUCTS);
    win.YL_PRODUCTS = catalog;
    win.YL_CONTENT = structuredClone(FIXTURE_CONTENT);
    win.YL_SEARCH_INDEX = {};
    win.requestAnimationFrame = (fn) => {
      fn();
      return 1;
    };

    const prevWindow = global.window;
    const prevDocument = global.document;
    global.window = win;
    global.document = doc;
    try {
      const pMap = new Map(catalog.products.map((p) => [p.id, p]));
      const sf = makeShopFilters({
        // Intentionally omit cssAttrEsc to exercise the local fallback in shop-filters.js
        EAGER_CARD_COUNT: 6,
        SPANISH_SEARCH_ALIASES: {},
        _S: (s) => s,
        a11y: { announce: () => {} },
        attrEsc: (s) => String(s == null ? "" : s),
        bundleBasePrice: (b) => b.price || 0,
        bundlesHTML: () => "",
        byId: (id) => doc.getElementById(id),
        canHydrateStaticCards: () => false,
        cardHTML: (p) => `<article class="card" data-id="${p.id}">${p.name}</article>`,
        compareAscii: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
        damerauLevenshtein: () => 99,
        directStaticCards: () => [],
        ensureSearchIndexLoaded: () => {},
        ensureGlobalSearchLoaded: () => {},
        hasGlobalSearch: () => false,
        filterBundlesList: () => [],
        getActiveVariantForWishBtn: () => "",
        getCompareIds: () => [],
        getHdrBottom: () => 0,
        getProductMap: () => pMap,
        getWishlist: () => [],
        hydrateStaticCards: () => {},
        isWished: () => false,
        matchList: (arr, req, neg) =>
          !req || !req.length
            ? true
            : neg
              ? !req.some((v) => (arr || []).includes(v))
              : req.every((v) => (arr || []).includes(v)),
        medicalQueryRoute: () => null,
        normalizeSearchDiacritics: (s) => String(s || ""),
        productMatchesPrice: () => true,
        qs: (sel, root) => (root || doc).querySelector(sel),
        qsa: (sel, root) => Array.from((root || doc).querySelectorAll(sel)),
        quizVibeShopConcern: () => null,
        renderBundles: () => {},
        renderCards: (el, prods) => {
          el.innerHTML = prods
            .map((p) => `<article class="card" data-id="${p.id}">${p.name}</article>`)
            .join("");
        },
        renderMedicalNote: () => {},
        replaceSpanishSearchPhrases: (tokens) => ({ tokens, changed: false }),
        scheduleHeaderBottom: () => {},
        setMedicalNoindex: () => {},
        setTpl: (el, text) => {
          el.textContent = text;
        },
        sortProducts: (list) => list.slice(),
        syncWishButtons: () => {},
        watchHeaderBottom: () => {},
        wireReveal: () => {}
      });

      sf.buildFilters(
        doc.getElementById("filterRow"),
        catalog.categories,
        doc.getElementById("shopGrid"),
        catalog.products,
        doc.getElementById("sortSelect"),
        doc.getElementById("shopCount"),
        doc.getElementById("shopSearch")
      );

      assert.strictEqual(
        doc.querySelector('#tagFilterRow [data-tag="vegan"]').getAttribute("aria-pressed"),
        "true",
        "fallback escAttr should allow valid vegan tag to hydrate"
      );
      assert.strictEqual(
        doc
          .querySelector('#allergenFilterRow [data-exclude-allergen="tree-nuts"]')
          .getAttribute("aria-pressed"),
        "true",
        "fallback escAttr should allow exclude=tree-nuts to hydrate"
      );
      assert.strictEqual(
        doc.getElementById("inStockToggleBtn").getAttribute("aria-pressed"),
        "true",
        "fallback escAttr should allow inStock=1 to hydrate"
      );
      assert.strictEqual(
        doc.getElementById("shopSearch").value,
        "salve",
        "fallback escAttr should allow q=salve to hydrate"
      );
    } finally {
      global.window = prevWindow;
      global.document = prevDocument;
    }
  } finally {
    try {
      win.close();
    } catch {
      // Ignore teardown noise
    }
  }
});

// ---------------------------------------------------------------------------
// 3. Active chip removal and allergen exclusion
// ---------------------------------------------------------------------------
test("Allergen exclusion filters products and clicking active chip removes the filter", () => {
  const env = createShopEnv();
  try {
    const initialCount = env.getGridIds().length;
    assert.strictEqual(
      initialCount,
      env.catalog.products.length,
      "initial unfiltered view should render all fixture products"
    );

    const nutBtn = env.doc.querySelector('#allergenFilterRow [data-exclude-allergen="tree-nuts"]');
    nutBtn.click();

    const excludedIds = env.getGridIds();
    const expectedIds = env.catalog.products
      .filter((p) => !(p.allergens || []).includes("tree-nuts"))
      .map((p) => p.id);
    assert.strictEqual(
      excludedIds.length,
      expectedIds.length,
      "excluding tree-nuts should hide every product containing tree-nuts"
    );
    for (const id of excludedIds) {
      const p = env.catalog.products.find((item) => item.id === id);
      assert.ok(!(p.allergens || []).includes("tree-nuts"), `${id} must not have tree-nuts`);
    }

    const chips = env.getActiveChips();
    assert.strictEqual(chips.length, 1);
    assert.strictEqual(chips[0].label, "No Almond Oil / Tree Nuts");

    // Clicking the chip removes the allergen exclusion and restores the full catalog
    chips[0].el.click();
    assert.strictEqual(
      env.getGridIds().length,
      initialCount,
      "clicking active allergen chip should restore full product list"
    );
    assert.strictEqual(env.getActiveChips().length, 0, "active chips should clear after removal");
  } finally {
    env.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Variant stock edge cases (state.inStock)
// ---------------------------------------------------------------------------
test("In-Stock Only hides products with all variants soldOut while keeping partially available ones", () => {
  const env = createShopEnv({
    mutateCatalog(catalog) {
      catalog.products.push(
        {
          id: "test-all-variants-sold-out",
          name: "All Variants Sold Out Salve",
          category: "salves",
          price: 18,
          stock: 5,
          inStock: true,
          image: "assets/img/frankincense-salve.jpg",
          blurb: "All variants sold out fixture.",
          tags: [],
          allergens: [],
          concerns: ["dry-skin"],
          variants: {
            name: "Size",
            options: [
              { label: "1 oz", priceDelta: 0, soldOut: true },
              { label: "2 oz", priceDelta: 6, soldOut: true }
            ]
          }
        },
        {
          id: "test-one-variant-open",
          name: "One Variant Open Salve",
          category: "salves",
          price: 18,
          stock: 5,
          inStock: true,
          image: "assets/img/frankincense-salve.jpg",
          blurb: "One variant still available fixture.",
          tags: [],
          allergens: [],
          concerns: ["dry-skin"],
          variants: {
            name: "Size",
            options: [
              { label: "1 oz", priceDelta: 0, soldOut: true },
              { label: "2 oz", priceDelta: 6, soldOut: false }
            ]
          }
        },
        {
          id: "test-zero-stock",
          name: "Zero Stock Salve",
          category: "salves",
          price: 15,
          stock: 0,
          inStock: true,
          image: "assets/img/frankincense-salve.jpg",
          blurb: "Zero stock fixture.",
          tags: [],
          allergens: [],
          concerns: ["dry-skin"]
        },
        {
          id: "test-coming-soon",
          name: "Coming Soon Salve",
          category: "salves",
          price: 15,
          stock: 10,
          inStock: true,
          comingSoon: true,
          image: "assets/img/frankincense-salve.jpg",
          blurb: "Coming soon fixture.",
          tags: [],
          allergens: [],
          concerns: ["dry-skin"]
        },
        {
          id: "test-all-options-zero-stock",
          name: "All Options Zero Stock Tee",
          category: "apparel",
          price: 28,
          stock: 5,
          stockByOption: true,
          inStock: true,
          image: "assets/img/frankincense-salve.jpg",
          blurb: "All variant options have numeric stock 0 without soldOut flag.",
          tags: [],
          allergens: [],
          concerns: ["dry-skin"],
          variants: {
            name: "Size",
            options: [
              { label: "S", priceDelta: 0, stock: 0 },
              { label: "M", priceDelta: 0, stock: 0 }
            ]
          }
        }
      );
    }
  });
  try {
    // Before toggling In-Stock Only, all synthetic products are visible
    const beforeIds = env.getGridIds();
    assert.ok(beforeIds.includes("test-all-variants-sold-out"));
    assert.ok(beforeIds.includes("test-one-variant-open"));
    assert.ok(beforeIds.includes("test-zero-stock"));
    assert.ok(beforeIds.includes("test-coming-soon"));
    assert.ok(beforeIds.includes("test-all-options-zero-stock"));

    // Toggle In-Stock Only
    env.doc.getElementById("inStockToggleBtn").click();

    const afterIds = env.getGridIds();
    assert.ok(
      !afterIds.includes("test-all-variants-sold-out"),
      "product with all variants soldOut: true must be hidden when In-Stock Only is enabled"
    );
    assert.ok(
      !afterIds.includes("test-all-options-zero-stock"),
      "stockByOption product with all options stock === 0 must be hidden when In-Stock Only is enabled"
    );
    assert.ok(
      !afterIds.includes("test-zero-stock"),
      "product with stock === 0 must be hidden when In-Stock Only is enabled"
    );
    assert.ok(
      !afterIds.includes("test-coming-soon"),
      "product with comingSoon === true must be hidden when In-Stock Only is enabled"
    );
    assert.ok(
      afterIds.includes("test-one-variant-open"),
      "product with at least one non-sold-out variant must remain visible"
    );
    assert.ok(
      afterIds.includes("frankincense-salve"),
      "regular in-stock fixture product must remain visible"
    );
  } finally {
    env.close();
  }
});

// ---------------------------------------------------------------------------
// 5. Gift-set / bundle filtering (gift-sets view and In-Stock Only)
// ---------------------------------------------------------------------------
test("Gift-sets category honors In-Stock Only for unavailable bundles and allergen/search filters", () => {
  const env = createShopEnv({
    mutateCatalog(catalog) {
      catalog.bundles.push(
        {
          id: "test-bundle-flag-oos",
          name: "Out of Stock Flagged Gift Set",
          productIds: ["frankincense-salve", "hand-scrub"],
          discountPercent: 10,
          price: 30,
          inStock: false,
          blurb: "Bundle explicitly marked inStock: false.",
          concerns: ["dry-skin"]
        },
        {
          id: "test-bundle-coming-soon",
          name: "Coming Soon Gift Set",
          productIds: ["frankincense-salve", "hand-scrub"],
          discountPercent: 10,
          price: 30,
          comingSoon: true,
          blurb: "Bundle explicitly marked comingSoon: true.",
          concerns: ["dry-skin"]
        }
      );
    }
  });
  try {
    const giftSetsBtn = env.doc.querySelector('#filterRow [data-filter="gift-sets"]');
    giftSetsBtn.click();

    const allBundleIds = env.getGridBundleIds();
    assert.ok(allBundleIds.length > 0, "gift-sets view should render bundles");
    assert.ok(
      allBundleIds.includes("test-bundle-flag-oos"),
      "bundle marked inStock: false is visible before In-Stock Only is toggled"
    );
    assert.ok(
      allBundleIds.includes("test-bundle-coming-soon"),
      "bundle marked comingSoon: true is visible before In-Stock Only is toggled"
    );

    // Enable In-Stock Only in gift-sets view
    env.doc.getElementById("inStockToggleBtn").click();

    const inStockBundleIds = env.getGridBundleIds();
    assert.ok(
      !inStockBundleIds.includes("test-bundle-flag-oos"),
      "bundle marked inStock: false must be excluded when In-Stock Only is active"
    );
    assert.ok(
      !inStockBundleIds.includes("test-bundle-coming-soon"),
      "bundle marked comingSoon: true must be excluded when In-Stock Only is active"
    );
    assert.ok(
      inStockBundleIds.includes("starter-self-care-set"),
      "available fixture bundle must remain visible when In-Stock Only is active"
    );

    // Also verify allergen exclusion filters bundles in gift-sets view
    const nutBtn = env.doc.querySelector('#allergenFilterRow [data-exclude-allergen="tree-nuts"]');
    nutBtn.click();
    const nutFreeBundleIds = env.getGridBundleIds();
    assert.ok(
      !nutFreeBundleIds.includes("starter-self-care-set"),
      "starter-self-care-set contains frankincense-salve (tree-nuts) and should be excluded"
    );
  } finally {
    env.close();
  }
});

test("Gift-sets section under All view also honors In-Stock Only", () => {
  const env = createShopEnv({
    query: "?inStock=1",
    mutateCatalog(catalog) {
      catalog.bundles.push({
        id: "test-all-view-oos-bundle",
        name: "Unavailable All-View Bundle",
        productIds: ["frankincense-salve", "hand-scrub"],
        discountPercent: 10,
        price: 30,
        inStock: false,
        blurb: "Unavailable bundle in All view.",
        concerns: ["dry-skin"]
      });
    }
  });
  try {
    const sectionIds = env.getSectionBundleIds();
    assert.ok(sectionIds.length > 0, "bundles section should render available bundles");
    assert.ok(
      !sectionIds.includes("test-all-view-oos-bundle"),
      "unavailable bundle must be excluded in All view when ?inStock=1 is active"
    );
    assert.ok(
      sectionIds.includes("starter-self-care-set"),
      "available bundle should remain visible in All view when ?inStock=1 is active"
    );
  } finally {
    env.close();
  }
});

test("Deferred scroll hydration detaches hashchange listener so allergen exclusions survive #gift-sets navigation", () => {
  const activeHashListeners = new Set();
  const ioInstances = [];
  const env = createShopEnv({
    bundlesListInnerHtml: '<template><article class="card bundle-card"></article></template>',
    beforeBoot(win) {
      const origAdd = win.addEventListener.bind(win);
      const origRemove = win.removeEventListener.bind(win);
      win.addEventListener = (type, listener, opts) => {
        if (type === "hashchange") activeHashListeners.add(listener);
        return origAdd(type, listener, opts);
      };
      win.removeEventListener = (type, listener, opts) => {
        if (type === "hashchange") activeHashListeners.delete(listener);
        return origRemove(type, listener, opts);
      };
      win.IntersectionObserver = class FakeIntersectionObserver {
        constructor(cb) {
          this.cb = cb;
          this.disconnected = false;
          this.observed = [];
          ioInstances.push(this);
        }
        observe(el) {
          this.observed.push(el);
        }
        disconnect() {
          this.disconnected = true;
        }
        triggerIntersect() {
          this.cb([{ isIntersecting: true }]);
        }
      };
    }
  });
  try {
    // Initially deferred: template still present, deferred bundle hashchange listener attached
    assert.strictEqual(
      env.getSectionBundleIds().length,
      0,
      "bundles should stay deferred inside <template> before scroll hydration"
    );
    const hashListenersBeforeHydration = activeHashListeners.size;
    assert.strictEqual(
      hashListenersBeforeHydration,
      2,
      "shop-filters and deferred bundle hydration should attach 2 total hashchange listeners"
    );

    const bundleObserver = ioInstances.find((io) =>
      io.observed.some((el) => el && el.id === "gift-sets")
    );
    assert.ok(bundleObserver, "observeNear should attach an IntersectionObserver for #gift-sets");

    // Simulate scrolling near #gift-sets
    bundleObserver.triggerIntersect();

    assert.strictEqual(bundleObserver.disconnected, true, "scroll observer must be disconnected");
    assert.strictEqual(
      activeHashListeners.size,
      hashListenersBeforeHydration - 1,
      "deferred bundle hashchange listener must be removed after scroll hydration"
    );
    assert.strictEqual(
      env.getSectionBundleIds().length,
      env.catalog.bundles.length,
      "scroll hydration should render all fixture bundles"
    );

    // Enable No Beeswax allergen filter
    const beeswaxBtn = env.doc.querySelector(
      '#allergenFilterRow [data-exclude-allergen="beeswax"]'
    );
    beeswaxBtn.click();

    const filteredIds = env.getSectionBundleIds();
    assert.ok(
      !filteredIds.includes("starter-self-care-set"),
      "beeswax bundle starter-self-care-set must be excluded"
    );
    assert.ok(
      filteredIds.includes("pride-set"),
      "beeswax-free bundle pride-set should remain visible"
    );
    const chipsBeforeHash = env.getActiveChips().map((c) => c.label);
    assert.deepStrictEqual(chipsBeforeHash, ["No Beeswax"]);

    // Navigate to #gift-sets (matching the footer /shop.html#gift-sets link):
    // shop-filters switches to the Gift Sets category while keeping No Beeswax active,
    // and #bundlesList must not be overwritten by a leaked deferred hashchange listener.
    env.win.location.hash = "#gift-sets";
    env.win.dispatchEvent(new env.win.Event("hashchange"));
    assert.deepStrictEqual(
      env.getSectionBundleIds(),
      filteredIds,
      "navigating to #gift-sets must not restore excluded beeswax bundles in #bundlesList"
    );
    assert.deepStrictEqual(
      env.getGridBundleIds(),
      filteredIds,
      "navigating to #gift-sets must keep beeswax bundles excluded in #shopGrid"
    );
    const chipsAfterGiftSets = env.getActiveChips().map((c) => c.label);
    assert.ok(
      chipsAfterGiftSets.includes("No Beeswax"),
      "No Beeswax chip must remain active after #gift-sets navigation"
    );
  } finally {
    env.close();
  }
});

// ---------------------------------------------------------------------------
// 6. Product sort order
// ---------------------------------------------------------------------------
test("Sort select orders products by price-asc, price-desc, name-asc, and rating-desc", () => {
  const env = createShopEnv();
  try {
    const sortSelect = env.doc.getElementById("sortSelect");
    const byId = new Map(env.catalog.products.map((p) => [p.id, p]));

    const setSort = (val) => {
      sortSelect.value = val;
      sortSelect.dispatchEvent(new env.win.Event("change", { bubbles: true }));
      return env.getGridIds();
    };

    const splitByComingSoon = (ids) => {
      const firstLater = ids.findIndex((id) => Boolean(byId.get(id).comingSoon));
      if (firstLater === -1) return { buyable: ids, later: [] };
      for (let i = firstLater; i < ids.length; i++) {
        assert.ok(
          byId.get(ids[i]).comingSoon,
          `comingSoon items must stay partitioned at the end (saw ${ids[i]} at ${i})`
        );
      }
      return { buyable: ids.slice(0, firstLater), later: ids.slice(firstLater) };
    };

    const displayPrice = (id) => {
      const p = byId.get(id);
      const defOpt = env.win.YL_CARD_UTILS?.cardDefaultOption?.(p);
      if (defOpt) return p.price + (Number(defOpt.priceDelta) || 0);
      return p.variants?.options?.length
        ? Math.min(...p.variants.options.map((o) => p.price + (Number(o.priceDelta) || 0)))
        : p.price;
    };

    // price-asc
    const ascIds = setSort("price-asc");
    assert.strictEqual(ascIds.length, env.catalog.products.length);
    for (const part of Object.values(splitByComingSoon(ascIds))) {
      const prices = part.map(displayPrice);
      for (let i = 1; i < prices.length; i++) {
        assert.ok(
          prices[i] >= prices[i - 1],
          `price-asc should be non-decreasing at index ${i}: ${prices[i - 1]} -> ${prices[i]}`
        );
      }
    }

    // price-desc
    const descIds = setSort("price-desc");
    assert.strictEqual(descIds.length, env.catalog.products.length);
    for (const part of Object.values(splitByComingSoon(descIds))) {
      const prices = part.map(displayPrice);
      for (let i = 1; i < prices.length; i++) {
        assert.ok(
          prices[i] <= prices[i - 1],
          `price-desc should be non-increasing at index ${i}: ${prices[i - 1]} -> ${prices[i]}`
        );
      }
    }

    // name-asc
    const nameIds = setSort("name-asc");
    assert.strictEqual(nameIds.length, env.catalog.products.length);
    for (const part of Object.values(splitByComingSoon(nameIds))) {
      const names = part.map((id) => byId.get(id).name);
      for (let i = 1; i < names.length; i++) {
        assert.ok(
          names[i].toLowerCase() >= names[i - 1].toLowerCase(),
          `name-asc should be sorted alphabetically at index ${i}: "${names[i - 1]}" -> "${names[i]}"`
        );
      }
    }

    // rating-desc: rated items should come before unrated items within buyable partition
    const ratingIds = setSort("rating-desc");
    const { buyable: buyableRatingIds } = splitByComingSoon(ratingIds);
    const firstUnratedIdx = buyableRatingIds.findIndex((id) => !(byId.get(id).rating?.count > 0));
    if (firstUnratedIdx !== -1) {
      for (let i = firstUnratedIdx; i < buyableRatingIds.length; i++) {
        assert.ok(
          !(byId.get(buyableRatingIds[i]).rating?.count > 0),
          `rating-desc should place all rated items before unrated items (saw rated ${buyableRatingIds[i]} at ${i})`
        );
      }
    }
  } finally {
    env.close();
  }
});

test("Shop search matches products via lazy YL_SEARCH_INDEX keywords when p.keywords is omitted", () => {
  const env = createShopEnv();
  try {
    const target = env.catalog.products.find(
      (p) => p && !p.comingSoon && Array.isArray(p.keywords) && p.keywords.length > 0
    );
    assert.ok(target, "Fixture must have a product with keywords");
    const uniqueKw = "xylophonebotanicaltoken";
    env.catalog.products.forEach((p) => {
      delete p.keywords;
      delete p.autoKeywords;
    });
    env.win.YL_SEARCH_INDEX = {
      products: [{ id: target.id, keywords: [uniqueKw], autoKeywords: [] }]
    };

    const searchInput = env.doc.getElementById("shopSearch");
    searchInput.value = uniqueKw;
    searchInput.dispatchEvent(new env.win.Event("search", { bubbles: true }));

    const renderedIds = Array.from(env.doc.querySelectorAll("#shopGrid [data-id]")).map((el) =>
      el.getAttribute("data-id")
    );
    assert.ok(
      renderedIds.includes(target.id),
      `Expected ${target.id} to match via lazy YL_SEARCH_INDEX keywords (got ${renderedIds.join(", ")})`
    );
  } finally {
    env.close();
  }
});

test("Scent intensity filter pills narrow results, render badges, compose with filters, and sync chips", () => {
  const env = createShopEnv({
    mutateCatalog(cat) {
      const tiers = ["Unscented", "Subtle", "Medium", "Strong"];
      cat.products.forEach((p, i) => {
        if (p.category === "apparel" || p.category === "gift-cards") {
          delete p.intensity;
        } else {
          p.intensity = tiers[i % tiers.length];
        }
      });
    }
  });
  try {
    const expectedStrong = env.catalog.products
      .filter((p) => p.intensity === "Strong")
      .map((p) => p.id);
    const nonScented = env.catalog.products.filter((p) => !p.intensity).map((p) => p.id);
    assert.ok(expectedStrong.length > 0, "Fixture should have Strong products");
    assert.ok(nonScented.length > 0, "Fixture should have non-scented products");

    // Initial render shows badge on scented cards and omits it on non-scented cards
    const strongCard = env.doc.querySelector(
      `#shopGrid article.card[data-id="${expectedStrong[0]}"]`
    );
    assert.strictEqual(
      strongCard.querySelector(".card-intensity-badge")?.textContent.trim(),
      "Scent: Strong"
    );
    const plainCard = env.doc.querySelector(`#shopGrid article.card[data-id="${nonScented[0]}"]`);
    assert.strictEqual(plainCard.querySelector(".card-intensity-badge"), null);

    // Click Strong pill
    const strongBtn = env.doc.querySelector('#intensityFilterRow [data-intensity="Strong"]');
    strongBtn.click();
    assert.strictEqual(strongBtn.getAttribute("aria-pressed"), "true");
    assert.strictEqual(
      env.doc
        .querySelector('#intensityFilterRow [data-intensity="all"]')
        .getAttribute("aria-pressed"),
      "false"
    );
    assert.deepStrictEqual(env.getGridIds().sort(), expectedStrong.slice().sort());
    assert.strictEqual(env.win.location.search, "?intensity=Strong");
    assert.ok(
      env.getActiveChips().some((c) => c.kind === "intensity" && c.label === "Strong"),
      "Strong intensity chip should render"
    );

    // Non-scented items are excluded when any intensity is active
    nonScented.forEach((id) => {
      assert.ok(!env.getGridIds().includes(id), `Non-scented ${id} should be excluded`);
    });

    // Compose with category filter
    const targetCat = env.catalog.products.find((p) => p.intensity === "Strong").category;
    const expectedComposed = env.catalog.products
      .filter((p) => p.intensity === "Strong" && p.category === targetCat)
      .map((p) => p.id);
    env.doc.querySelector(`#filterRow [data-filter="${targetCat}"]`).click();
    assert.deepStrictEqual(env.getGridIds().sort(), expectedComposed.slice().sort());

    // Remove intensity chip via clearOneFilter
    env.doc.querySelector('#shopActiveFiltersList .shop-chip[data-chip="intensity"]').click();
    assert.strictEqual(
      env.doc
        .querySelector('#intensityFilterRow [data-intensity="all"]')
        .getAttribute("aria-pressed"),
      "true"
    );
    assert.ok(!env.win.location.search.includes("intensity="));

    // Select Subtle then Clear all
    env.doc.querySelector('#intensityFilterRow [data-intensity="Subtle"]').click();
    assert.ok(env.win.location.search.includes("intensity=Subtle"));
    env.doc.getElementById("shopClearFiltersBtn").click();
    assert.strictEqual(
      env.doc
        .querySelector('#intensityFilterRow [data-intensity="all"]')
        .getAttribute("aria-pressed"),
      "true"
    );
    assert.strictEqual(env.getGridIds().length, env.catalog.products.length);
  } finally {
    env.close();
  }
});

test("?intensity= URL deep-link validates case-insensitively, preserves other params, and honors popstate", () => {
  const env = createShopEnv({
    query: "?intensity=subtle&lang=es",
    mutateCatalog(cat) {
      cat.products.forEach((p, i) => {
        p.intensity = i === 0 ? "Subtle" : i === 1 ? "Strong" : undefined;
      });
    }
  });
  try {
    const subtleId = env.catalog.products[0].id;
    const strongId = env.catalog.products[1].id;
    assert.deepStrictEqual(env.getGridIds(), [subtleId]);
    assert.strictEqual(
      env.doc
        .querySelector('#intensityFilterRow [data-intensity="Subtle"]')
        .getAttribute("aria-pressed"),
      "true"
    );
    assert.ok(
      env.getActiveChips().some((c) => c.kind === "intensity" && c.label === "Subtle"),
      "Deep-linked Subtle chip should render"
    );

    // Changing filter preserves unrelated query param (?lang=es)
    env.doc.querySelector('#intensityFilterRow [data-intensity="Strong"]').click();
    assert.deepStrictEqual(env.getGridIds(), [strongId]);
    const params = new URLSearchParams(env.win.location.search);
    assert.strictEqual(params.get("intensity"), "Strong");
    assert.strictEqual(params.get("lang"), "es");

    // popstate restores ?intensity=Subtle
    env.win.history.pushState(null, "", "/shop.html?intensity=Subtle&lang=es");
    env.win.dispatchEvent(new env.win.Event("popstate"));
    assert.deepStrictEqual(env.getGridIds(), [subtleId]);
    assert.strictEqual(
      env.doc
        .querySelector('#intensityFilterRow [data-intensity="Subtle"]')
        .getAttribute("aria-pressed"),
      "true"
    );

    // Invalid ?intensity= falls back to All Intensities
    env.win.history.pushState(null, "", "/shop.html?intensity=nuclear");
    env.win.dispatchEvent(new env.win.Event("popstate"));
    assert.strictEqual(env.getGridIds().length, env.catalog.products.length);
    assert.strictEqual(
      env.doc
        .querySelector('#intensityFilterRow [data-intensity="all"]')
        .getAttribute("aria-pressed"),
      "true"
    );
  } finally {
    env.close();
  }
});

// ---------------------------------------------------------------------------
// 15. Dynamic counterfactual facet match counts & zero-result dimming
// ---------------------------------------------------------------------------
test("Counterfactual facet counts cover all 9 dimensions, update on filter/search, and keep active chips clean", () => {
  const env = createShopEnv({
    mutateCatalog(cat) {
      // Ensure deterministic intensity distribution across categories in fixture
      cat.products.forEach((p) => {
        if (p.category === "salves") {
          p.intensity = p.id === "frankincense-salve" ? "Medium" : "Subtle";
        } else if (p.category === "soaks") {
          p.intensity = "Strong";
        } else {
          p.intensity = "Unscented";
        }
      });
    }
  });
  try {
    const readCount = (el) => {
      const span = el && el.querySelector(".facet-count");
      assert.ok(span, `Expected .facet-count inside ${el && el.outerHTML}`);
      const m = /^\s*\((\d+)\)\s*$/.exec(span.textContent);
      assert.ok(m, `Expected (N) in .facet-count, got "${span.textContent}"`);
      return Number(m[1]);
    };

    const allProds = env.catalog.products;
    const salveProds = allProds.filter((p) => p.category === "salves");
    const soakProds = allProds.filter((p) => p.category === "soaks");

    // Initial load: category, intensity, concern, price, scent, tags, inStock, allergens all have counts
    assert.strictEqual(
      readCount(env.doc.querySelector('#filterRow [data-filter="all"]')),
      allProds.length
    );
    assert.strictEqual(
      readCount(env.doc.querySelector('#filterRow [data-filter="salves"]')),
      salveProds.length
    );
    assert.strictEqual(
      readCount(env.doc.querySelector('#filterRow [data-filter="gift-sets"]')),
      env.catalog.bundles.length
    );
    assert.strictEqual(
      readCount(env.doc.querySelector('#intensityFilterRow [data-intensity="all"]')),
      allProds.length
    );
    assert.strictEqual(
      readCount(env.doc.querySelector('#intensityFilterRow [data-intensity="Strong"]')),
      soakProds.length
    );

    const scentSelect = env.doc.getElementById("scentSelect");
    const anyOpt = scentSelect.querySelector('option[value="all"]');
    assert.strictEqual(anyOpt.textContent, `Any (${allProds.length})`);
    assert.strictEqual(anyOpt.disabled, false);

    // Select Salves: intensity counts narrow to salves, Strong becomes (0) + aria-disabled="true",
    // while sibling category pill Soaks keeps its counterfactual count!
    env.doc.querySelector('#filterRow [data-filter="salves"]').click();
    assert.strictEqual(
      readCount(env.doc.querySelector('#filterRow [data-filter="soaks"]')),
      soakProds.length,
      "Sibling category pill must show counterfactual switch count"
    );
    assert.strictEqual(
      readCount(env.doc.querySelector('#intensityFilterRow [data-intensity="all"]')),
      salveProds.length
    );
    const strongPill = env.doc.querySelector('#intensityFilterRow [data-intensity="Strong"]');
    assert.strictEqual(readCount(strongPill), 0);
    assert.strictEqual(strongPill.getAttribute("aria-disabled"), "true");

    // Clicking dimmed inactive zero-match pill must be ignored
    const beforeIds = env.getGridIds();
    strongPill.click();
    assert.strictEqual(strongPill.getAttribute("aria-pressed"), "false");
    assert.deepStrictEqual(env.getGridIds(), beforeIds);

    // Zero-match inactive #scentSelect options get disabled=true; Any stays enabled
    const zeroScentOpt = [...scentSelect.options].find(
      (o) => o.value !== "all" && !salveProds.some((p) => (p.scent || "") === o.value)
    );
    assert.ok(zeroScentOpt, "Expected at least one scent with zero salve matches");
    assert.ok(zeroScentOpt.textContent.endsWith(" (0)"));
    assert.strictEqual(zeroScentOpt.disabled, true);
    assert.strictEqual(anyOpt.disabled, false);

    // Multi-select toggles + active chips never display stale (N) counts
    env.doc.querySelector('#filterRow [data-filter="all"]').click();
    env.doc.querySelector('#priceFilterRow [data-price="15-25"]').click();
    env.doc.querySelector('#tagFilterRow [data-tag="vegan"]').click();
    env.doc.getElementById("inStockToggleBtn").click();
    env.doc.querySelector('#allergenFilterRow [data-exclude-allergen="tree-nuts"]').click();

    const chips = env.getActiveChips();
    assert.ok(chips.length >= 4, "Expected active chips for price, tag, inStock, allergen");
    for (const chip of chips) {
      assert.ok(
        !/\(\d+\)/.test(chip.label),
        `Active chip "${chip.kind}" must not contain count suffix, got "${chip.label}"`
      );
    }
    assert.ok(chips.some((c) => c.kind === "price" && c.label === "$15-$25"));
    assert.ok(chips.some((c) => c.kind === "tag" && c.label === "Vegan"));
    assert.ok(chips.some((c) => c.kind === "instock" && c.label === "In-Stock Only"));
    assert.ok(chips.some((c) => c.kind === "allergen" && c.label === "No Almond Oil / Tree Nuts"));

    // Search query narrows counts; zero-match query keeps All pills and active pills enabled
    const searchInput = env.doc.getElementById("shopSearch");
    searchInput.value = "zzznomatchzzz";
    searchInput.dispatchEvent(new env.win.Event("search", { bubbles: true }));
    assert.strictEqual(readCount(env.doc.querySelector('#filterRow [data-filter="all"]')), 0);
    assert.strictEqual(
      env.doc.querySelector('#filterRow [data-filter="all"]').getAttribute("aria-disabled"),
      null,
      "All reset pill must never be disabled even at 0 results"
    );
    const activeVegan = env.doc.querySelector('#tagFilterRow [data-tag="vegan"]');
    assert.strictEqual(readCount(activeVegan), 0);
    assert.strictEqual(
      activeVegan.getAttribute("aria-disabled"),
      null,
      "Active multi-select toggle must stay enabled so shopper can uncheck it"
    );
    activeVegan.click();
    assert.strictEqual(activeVegan.getAttribute("aria-pressed"), "false");
  } finally {
    env.close();
  }
});

test("Gift Sets counts matching bundles via filterBundlesList and updates secondary facets when active", () => {
  const env = createShopEnv();
  try {
    const readCount = (el) => {
      const m = /\((\d+)\)/.exec(el.querySelector(".facet-count").textContent);
      return Number(m[1]);
    };

    const giftPill = env.doc.querySelector('#filterRow [data-filter="gift-sets"]');
    const initialBundleCount = readCount(giftPill);
    assert.strictEqual(initialBundleCount, env.catalog.bundles.length);

    // Switch to Gift Sets
    giftPill.click();
    assert.strictEqual(env.getGridBundleIds().length, initialBundleCount);
    assert.strictEqual(
      readCount(env.doc.querySelector('#concernFilterRow [data-concern="all"]')),
      initialBundleCount,
      "All Vibes count must reflect matching bundles while Gift Sets is active"
    );
    assert.strictEqual(
      readCount(env.doc.querySelector('#priceFilterRow [data-price="all"]')),
      initialBundleCount,
      "All Prices count must reflect matching bundles while Gift Sets is active"
    );
    // Sibling product category pill still shows product counts so switching back is truthful
    const salveCount = env.catalog.products.filter((p) => p.category === "salves").length;
    assert.strictEqual(
      readCount(env.doc.querySelector('#filterRow [data-filter="salves"]')),
      salveCount
    );
    // Under $15 has no bundles in fixture -> should dim to (0) with aria-disabled="true"
    const under15 = env.doc.querySelector('#priceFilterRow [data-price="under-15"]');
    assert.strictEqual(readCount(under15), 0);
    assert.strictEqual(under15.getAttribute("aria-disabled"), "true");
    under15.click();
    assert.strictEqual(under15.getAttribute("aria-pressed"), "false");
  } finally {
    env.close();
  }
});

console.log(`\nshop-filters.test.js: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
