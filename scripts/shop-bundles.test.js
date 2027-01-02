#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Standalone unit tests for deferred bundle hydration and
 * teardown in assets/js/shop-bundles.js.
 *
 * Uses happy-dom and static catalog fixtures from scripts/fixtures/catalog/ so
 * the suite runs in Node inside the parallel CI `qa` pool with zero browser
 * launches and zero live-data reads.
 *
 * Run: node scripts/shop-bundles.test.js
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

const PRODUCT_CARD_UTILS_SRC = fs.readFileSync(
  path.join(ROOT_DIR, "assets/js/product-card-utils.js"),
  "utf8"
);
const BUNDLE_CARD_UTILS_SRC = fs.readFileSync(
  path.join(ROOT_DIR, "assets/js/bundle-card-utils.js"),
  "utf8"
);
const SHOP_BUNDLES_SRC = fs.readFileSync(path.join(ROOT_DIR, "assets/js/shop-bundles.js"), "utf8");
const SHOP_TOOLS_SRC = fs.readFileSync(path.join(ROOT_DIR, "assets/js/shop-tools.js"), "utf8");

function createBundlesEnv(options = {}) {
  const hash = options.hash || "";
  const url = `https://yallternativeliving.com/shop.html${hash}`;
  const win = new Window({ url });
  const doc = win.document;

  const catalog = structuredClone(FIXTURE_PRODUCTS);
  if (typeof options.mutateCatalog === "function") {
    options.mutateCatalog(catalog);
  }
  const pMap = new Map(catalog.products.map((p) => [p.id, p]));

  const includeTemplate = options.includeTemplate !== false;
  doc.body.innerHTML = `
    <main>
      <section class="bundles-section" id="gift-sets">
        <div id="bundlesList" class="grid grid-3">${
          includeTemplate ? '<template><article class="card bundle-card"></article></template>' : ""
        }</div>
      </section>
    </main>
  `;

  const activeHashListeners = new Set();
  const origAdd = win.addEventListener.bind(win);
  const origRemove = win.removeEventListener.bind(win);
  let hashAddCount = 0;
  let hashRemoveCount = 0;

  win.addEventListener = (type, listener, opts) => {
    if (type === "hashchange") {
      hashAddCount++;
      activeHashListeners.add(listener);
    }
    return origAdd(type, listener, opts);
  };
  win.removeEventListener = (type, listener, opts) => {
    if (type === "hashchange") {
      hashRemoveCount++;
      activeHashListeners.delete(listener);
    }
    return origRemove(type, listener, opts);
  };

  const observers = [];
  if (options.disableObserveNear) {
    win.YL_UTILS = {};
  } else {
    win.YL_UTILS = {
      observeNear(el, fn) {
        const obs = {
          el,
          fn,
          disconnected: false,
          disconnectCount: 0,
          disconnect() {
            this.disconnected = true;
            this.disconnectCount++;
          }
        };
        observers.push(obs);
        if (options.syncObserveNear) {
          fn();
          return options.syncReturnObserver ? obs : null;
        }
        return obs;
      }
    };
  }

  const context = vm.createContext(win);
  vm.runInContext(BUNDLE_CARD_UTILS_SRC, context, { filename: "assets/js/bundle-card-utils.js" });
  vm.runInContext(SHOP_BUNDLES_SRC, context, { filename: "assets/js/shop-bundles.js" });

  let revealCalls = 0;
  const shopBundles = win.YL_SHOP_BUNDLES({
    attrEsc: (s) =>
      String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;"),
    bundleMembersAvailable: (b, map) =>
      Array.isArray(b.productIds) && b.productIds.every((id) => Boolean((map || pMap).get(id))),
    bundlePriceFor: (b, fullPrice, extra) =>
      typeof b.price === "number" && b.price > 0
        ? b.price + (extra || 0)
        : Math.round((fullPrice + (extra || 0)) * (1 - (Number(b.discountPercent) || 0) / 100)),
    bundleVariantMembers: () => [],
    byId: (id) => doc.getElementById(id),
    cardDisplayPrice: (p) => p.price,
    formatMoney: (n) => `$${Number(n).toFixed(0)}`,
    getProdFrom: (id, map1, map2) => (map1 && map1.get(id)) || (map2 && map2.get(id)) || null,
    getProductMap: () => pMap,
    i18nTr: (_k, fallback) => fallback,
    i18nVarsAttr: (obj) => JSON.stringify(obj),
    markOptionSoldOut: () => {},
    pictureHTML: (_p, opts) => `<img src="${opts.imagePath}" alt="${opts.alt}">`,
    qs: (sel, root) => (root || doc).querySelector(sel),
    wireReveal: () => {
      revealCalls++;
    }
  });

  return {
    win,
    doc,
    catalog,
    pMap,
    shopBundles,
    observers,
    activeHashListeners,
    getStats() {
      return {
        observerCount: observers.length,
        activeObserverCount: observers.filter((o) => !o.disconnected).length,
        activeHashListenerCount: activeHashListeners.size,
        hashAddCount,
        hashRemoveCount,
        revealCalls
      };
    },
    getBundleIds() {
      return Array.from(
        doc.querySelectorAll("#bundlesList article.bundle-card[data-bundle-id]"),
        (el) => el.getAttribute("data-bundle-id")
      );
    },
    dispatchHash(nextHash) {
      win.location.hash = nextHash;
      win.dispatchEvent(new win.Event("hashchange"));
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
const pendingAsync = [];

function test(name, fn) {
  try {
    const res = fn();
    if (res && typeof res.then === "function") {
      pendingAsync.push(
        res.then(
          () => {
            passed++;
            console.log(`  [PASS] ${name}`);
          },
          (err) => {
            failed++;
            console.error(`  [FAIL] ${name}`);
            console.error(`         ${err && err.stack ? err.stack : err}`);
          }
        )
      );
      return;
    }
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err && err.stack ? err.stack : err}`);
  }
}

console.log("Running shop-bundles.js unit tests (happy-dom + static catalog fixtures)...");

test("Unfiltered renderBundles with <template> attaches one observer and one hashchange listener without mutating template properties", () => {
  const env = createBundlesEnv();
  try {
    const tpl = env.doc.querySelector("#bundlesList template");
    assert.ok(tpl, "placeholder template should exist before hydration");

    env.shopBundles.renderBundles(env.catalog);
    const statsAfterFirst = env.getStats();
    assert.strictEqual(statsAfterFirst.observerCount, 1, "should attach exactly one observer");
    assert.strictEqual(statsAfterFirst.activeObserverCount, 1, "observer should be active");
    assert.strictEqual(
      statsAfterFirst.activeHashListenerCount,
      1,
      "should attach exactly one window hashchange listener"
    );
    assert.strictEqual(
      env.getBundleIds().length,
      0,
      "bundles should remain deferred until hydrated"
    );
    assert.strictEqual(
      Object.hasOwn(tpl, "_o"),
      false,
      "observer must not be stored on the <template> node"
    );
    assert.strictEqual(
      Object.hasOwn(tpl, "_h"),
      false,
      "hashchange handler must not be stored on the <template> node"
    );

    // Repeated unfiltered render while pending must not duplicate observers or listeners
    env.shopBundles.renderBundles(env.catalog);
    const statsAfterSecond = env.getStats();
    assert.strictEqual(statsAfterSecond.observerCount, 1, "should not attach a second observer");
    assert.strictEqual(
      statsAfterSecond.activeHashListenerCount,
      1,
      "should not attach a second hashchange listener"
    );
  } finally {
    env.close();
  }
});

test("Scroll hydration disconnects observer, removes hashchange listener, removes template, and runs at most once", () => {
  const env = createBundlesEnv();
  try {
    env.shopBundles.renderBundles(env.catalog);
    assert.strictEqual(env.observers.length, 1);

    // Trigger scroll hydration
    env.observers[0].fn();

    const stats = env.getStats();
    assert.strictEqual(stats.activeObserverCount, 0, "scroll observer must be disconnected");
    assert.strictEqual(
      stats.activeHashListenerCount,
      0,
      "window hashchange listener must be removed after scroll hydration"
    );
    assert.strictEqual(
      env.doc.querySelector("#bundlesList template"),
      null,
      "placeholder <template> must be removed"
    );
    const renderedIds = env.getBundleIds();
    assert.strictEqual(
      renderedIds.length,
      env.catalog.bundles.length,
      "all available fixture bundles should render on scroll hydration"
    );

    // Re-invoking stale scroll callback must be a no-op
    const revealsBefore = env.getStats().revealCalls;
    env.observers[0].fn();
    assert.strictEqual(
      env.getStats().revealCalls,
      revealsBefore,
      "stale hydration callback must never re-run after hydration"
    );
  } finally {
    env.close();
  }
});

test("Filtered allergen exclusions stay applied after scroll hydration and subsequent #gift-sets / #set- / #bundle- hashchange", () => {
  const env = createBundlesEnv();
  try {
    env.shopBundles.renderBundles(env.catalog);
    // Scroll hydration completes
    env.observers[0].fn();
    assert.strictEqual(env.getStats().activeHashListenerCount, 0);

    // Apply No Beeswax exclusion
    env.shopBundles.renderBundles(env.catalog, "", "all", "all", [], ["beeswax"], "all", false);
    const filteredIds = env.getBundleIds();
    assert.ok(filteredIds.length > 0, "beeswax-free bundles should remain visible");
    assert.ok(
      !filteredIds.includes("starter-self-care-set"),
      "starter-self-care-set (beeswax) must be excluded"
    );
    assert.ok(filteredIds.includes("pride-set"), "pride-set (beeswax-free) should remain visible");

    // Navigate to bundle anchor hashes
    for (const hash of [
      "#gift-sets",
      "#set-starter-self-care-set",
      "#bundle-starter-self-care-set"
    ]) {
      env.dispatchHash(hash);
      assert.deepStrictEqual(
        env.getBundleIds(),
        filteredIds,
        `hashchange to ${hash} must not overwrite filtered bundles`
      );
      assert.strictEqual(
        env.getStats().activeHashListenerCount,
        0,
        `no hashchange listener should exist after ${hash}`
      );
    }
  } finally {
    env.close();
  }
});

test("Hash-triggered hydration disconnects observer, removes hashchange listener, and renders bundles", () => {
  const env = createBundlesEnv();
  try {
    env.shopBundles.renderBundles(env.catalog);
    assert.strictEqual(env.getStats().activeObserverCount, 1);
    assert.strictEqual(env.getStats().activeHashListenerCount, 1);

    // Unrelated hash does not hydrate
    env.dispatchHash("#unrelated-section");
    assert.strictEqual(env.getBundleIds().length, 0, "unrelated hash must not hydrate bundles");
    assert.strictEqual(env.getStats().activeObserverCount, 1);
    assert.strictEqual(env.getStats().activeHashListenerCount, 1);

    // Bundle hash hydrates and cleans up both observer and listener
    env.dispatchHash("#gift-sets");
    assert.strictEqual(env.getStats().activeObserverCount, 0, "observer must be disconnected");
    assert.strictEqual(
      env.getStats().activeHashListenerCount,
      0,
      "hashchange listener must be removed"
    );
    assert.strictEqual(env.doc.querySelector("#bundlesList template"), null);
    assert.strictEqual(env.getBundleIds().length, env.catalog.bundles.length);

    // Subsequent filter + hashchange keeps filter intact
    env.shopBundles.renderBundles(env.catalog, "", "all", "all", [], ["beeswax"], "all", false);
    const filteredIds = env.getBundleIds();
    env.dispatchHash("#set-night-ritual-set");
    assert.deepStrictEqual(env.getBundleIds(), filteredIds);
  } finally {
    env.close();
  }
});

test("Direct load with #gift-sets hash renders immediately without attaching observer or hashchange listener", () => {
  const env = createBundlesEnv({ hash: "#gift-sets" });
  try {
    env.shopBundles.renderBundles(env.catalog);
    const stats = env.getStats();
    assert.strictEqual(stats.observerCount, 0, "should not attach scroll observer on #gift-sets");
    assert.strictEqual(
      stats.activeHashListenerCount,
      0,
      "should not attach hashchange listener on #gift-sets"
    );
    assert.strictEqual(env.getBundleIds().length, env.catalog.bundles.length);
  } finally {
    env.close();
  }
});

test("Filtered render while deferred hydration is pending detaches observer and hashchange listener", () => {
  const env = createBundlesEnv();
  try {
    env.shopBundles.renderBundles(env.catalog);
    assert.strictEqual(env.getStats().activeObserverCount, 1);
    assert.strictEqual(env.getStats().activeHashListenerCount, 1);

    env.shopBundles.renderBundles(env.catalog, "", "all", "all", [], ["beeswax"], "all", false);
    assert.strictEqual(env.getStats().activeObserverCount, 0, "observer must be detached");
    assert.strictEqual(
      env.getStats().activeHashListenerCount,
      0,
      "hashchange listener must be detached"
    );

    const filteredIds = env.getBundleIds();
    assert.ok(!filteredIds.includes("starter-self-care-set"));
    assert.ok(filteredIds.includes("pride-set"));

    // Stale observer callback or hashchange must not restore excluded bundles
    env.observers[0].fn();
    env.dispatchHash("#gift-sets");
    assert.deepStrictEqual(env.getBundleIds(), filteredIds);
  } finally {
    env.close();
  }
});

test("Empty-bundle render while deferred hydration is pending detaches observer and hashchange listener", () => {
  const env = createBundlesEnv();
  try {
    env.shopBundles.renderBundles(env.catalog);
    assert.strictEqual(env.getStats().activeObserverCount, 1);
    assert.strictEqual(env.getStats().activeHashListenerCount, 1);

    env.shopBundles.renderBundles({ bundles: [] });
    assert.strictEqual(
      env.getStats().activeObserverCount,
      0,
      "observer must be detached on empty bundles"
    );
    assert.strictEqual(
      env.getStats().activeHashListenerCount,
      0,
      "hashchange listener must be detached on empty bundles"
    );
    assert.strictEqual(env.doc.getElementById("bundlesList").innerHTML, "");
    assert.strictEqual(env.doc.querySelector(".bundles-section").style.display, "none");

    // Stale observer callback or hashchange must not re-render old bundles
    env.observers[0].fn();
    env.dispatchHash("#gift-sets");
    assert.strictEqual(env.getBundleIds().length, 0);
  } finally {
    env.close();
  }
});

test("Synchronous observeNear fallback leaves zero hashchange listeners and zero active observers", () => {
  const env = createBundlesEnv({ syncObserveNear: true, syncReturnObserver: true });
  try {
    env.shopBundles.renderBundles(env.catalog);
    const stats = env.getStats();
    assert.strictEqual(
      stats.activeHashListenerCount,
      0,
      "hashchange listener must not leak when observeNear runs synchronously"
    );
    assert.strictEqual(
      stats.activeObserverCount,
      0,
      "returned observer must be disconnected when observeNear runs synchronously"
    );
    assert.strictEqual(env.getBundleIds().length, env.catalog.bundles.length);
  } finally {
    env.close();
  }
});

test("YL_SHOP_BUNDLES preserves exported factory method contract", () => {
  const env = createBundlesEnv();
  try {
    const expectedMethods = [
      "bundleBasePrice",
      "bundlesHTML",
      "bundleVariantPickerHTML",
      "filterBundlesList",
      "initShopBundles",
      "isBundleAvailable",
      "matchList",
      "productMatchesPrice",
      "refreshBundleCardPrice",
      "renderBundles",
      "syncBundleCardOptions"
    ];
    for (const method of expectedMethods) {
      assert.strictEqual(
        typeof env.shopBundles[method],
        "function",
        `YL_SHOP_BUNDLES must export function ${method}`
      );
    }
  } finally {
    env.close();
  }
});

function createCustomBoxEnv(options = {}) {
  const query = options.query || "";
  const hash = options.hash || "";
  const url = `https://yallternativeliving.com/shop.html${query}${hash}`;
  const win = new Window({ url });
  const doc = win.document;

  const catalog = structuredClone(FIXTURE_PRODUCTS);
  catalog.shop = catalog.shop || {};
  catalog.shop.customBox = {
    minItems: 3,
    maxItems: 5,
    discountPercent: 15,
    eligibleCategories: [],
    ...(catalog.shop.customBox || {}),
    ...(options.customBoxCfg || {})
  };
  if (typeof options.mutateCatalog === "function") {
    options.mutateCatalog(catalog);
  }
  win.YL_CONTENT = { site: { enableCustomBoxBuilder: true } };
  win.YL_PRODUCTS = catalog;
  win.YL_UTILS = {};

  if (options.initialDraft !== undefined) {
    win.localStorage.setItem(
      "yl_custom_box_draft",
      typeof options.initialDraft === "string"
        ? options.initialDraft
        : JSON.stringify(options.initialDraft)
    );
  }
  if (options.editKey) {
    win.sessionStorage.setItem("yl-edit-box-key", options.editKey);
  }
  if (options.cart) {
    win.YLCart = options.cart;
  }
  if (options.clipboard !== undefined) {
    Object.defineProperty(win.navigator, "clipboard", {
      value: options.clipboard,
      configurable: true
    });
  }

  doc.body.innerHTML = `
    <main>
      <section id="custom-box-section">
        <div id="customBoxCard"></div>
      </section>
    </main>
  `;

  const stockListeners = [];
  const context = vm.createContext({
    window: win,
    document: doc,
    navigator: win.navigator,
    localStorage: win.localStorage,
    sessionStorage: win.sessionStorage,
    history: win.history,
    URLSearchParams: win.URLSearchParams,
    CustomEvent: win.CustomEvent,
    console,
    setTimeout,
    clearTimeout
  });
  vm.runInContext(PRODUCT_CARD_UTILS_SRC, context, { filename: "product-card-utils.js" });
  vm.runInContext(BUNDLE_CARD_UTILS_SRC, context, { filename: "bundle-card-utils.js" });
  vm.runInContext(SHOP_BUNDLES_SRC, context, { filename: "shop-bundles.js" });
  vm.runInContext(SHOP_TOOLS_SRC, context, { filename: "shop-tools.js" });

  const attrEsc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  const tools = win.YL_SHOP_TOOLS({
    attrEsc,
    cssAttrEsc: (s) => String(s).replace(/["\\]/g, "\\$&"),
    i18nTplAttr: () => "",
    i18nTr: (_k, _v, fb) => fb,
    onLang: () => {},
    formatMoney: (n) => "$" + Number(n).toFixed(2),
    pictureHTML: () => "",
    onStockChange: (fn) => stockListeners.push(fn)
  });
  tools.initCustomBox();

  return {
    win,
    doc,
    catalog,
    card: doc.getElementById("customBoxCard"),
    triggerStockChange() {
      stockListeners.forEach((fn) => fn());
    },
    close() {
      win.close();
    }
  };
}

function pickFixtureIds(catalog) {
  const plain = catalog.products.filter(
    (p) =>
      !p.comingSoon &&
      p.inStock !== false &&
      p.stock !== 0 &&
      p.id !== "yallternative-gift-card" &&
      !(p.variants && Array.isArray(p.variants.options) && p.variants.options.length)
  );
  const variantProd = catalog.products.find(
    (p) =>
      !p.comingSoon &&
      p.inStock !== false &&
      p.stock !== 0 &&
      p.id !== "yallternative-gift-card" &&
      p.variants &&
      Array.isArray(p.variants.options) &&
      p.variants.options.filter((o) => !o.soldOut).length >= 2
  );
  return { plain, variantProd };
}

test("Custom Box steppers support duplicate SKUs up to maxItems/stock and render one variant picker per unique SKU", () => {
  const { plain, variantProd } = pickFixtureIds(FIXTURE_PRODUCTS);
  assert.ok(plain.length >= 2 && variantProd, "fixture has plain and multi-variant products");
  const p1 = plain[0];
  const env = createCustomBoxEnv({
    mutateCatalog(cat) {
      const target = cat.products.find((p) => p.id === p1.id);
      target.stock = 2;
    }
  });
  try {
    const inc1 = () => env.card.querySelector(`.custom-box-inc[data-product-id="${p1.id}"]`);
    const incV = () =>
      env.card.querySelector(`.custom-box-inc[data-product-id="${variantProd.id}"]`);

    inc1().click();
    inc1().click();
    assert.strictEqual(
      env.card.querySelector(`.custom-box-option[data-product-id="${p1.id}"] .custom-box-qty`)
        .textContent,
      "2",
      "quantity increments to 2"
    );
    assert.strictEqual(inc1().disabled, true, "stock cap of 2 disables further increment");

    incV().click();
    incV().click();
    assert.strictEqual(
      env.card.querySelectorAll(`.custom-box-choice-group[data-product-id="${variantProd.id}"]`)
        .length,
      1,
      "duplicate variant SKU renders exactly one variant picker"
    );
    const trackerText = env.card.querySelector(".custom-box-tracker").textContent;
    assert.ok(trackerText.includes("\u00d72"), "tracker pill shows duplicate count");

    const draft = JSON.parse(env.win.localStorage.getItem("yl_custom_box_draft"));
    assert.deepStrictEqual(
      draft.items.map((x) => [x.id, x.qty]),
      [
        [p1.id, 2],
        [variantProd.id, 2]
      ],
      "draft persists grouped items with quantities"
    );
  } finally {
    env.close();
  }
});

test("boxHelpers.stockCap and clampToStock respect explicit zero stock and variant caps", () => {
  const ctx = vm.createContext({ window: {}, console });
  vm.runInContext(SHOP_BUNDLES_SRC, ctx, { filename: "shop-bundles.js" });
  const { stockCap, clampToStock } = ctx.window.YL_SHOP_BUNDLES.boxHelpers;
  const hasVariants = (p) => Boolean(p?.variants?.options?.length);
  const openOpts = (p) => (p?.variants?.options || []).filter((o) => !o.soldOut);

  const prod = {
    id: "balm",
    stock: 4,
    variants: {
      options: [
        { label: "Zero", stock: 0 },
        { label: "Low", stock: 1 },
        { label: "High", stock: 8 },
        { label: "Fallback" }
      ]
    }
  };

  assert.strictEqual(stockCap(null, 5, hasVariants, openOpts, {}), 0, "null product returns 0");
  assert.strictEqual(
    stockCap(prod, 5, hasVariants, openOpts, { balm: "Zero" }),
    0,
    "explicit opt.stock === 0 returns 0 instead of falling back to p.stock or maxItems"
  );
  assert.strictEqual(
    stockCap(prod, 5, hasVariants, openOpts, { balm: "Low" }),
    1,
    "variant opt.stock caps below p.stock"
  );
  assert.strictEqual(
    stockCap(prod, 5, hasVariants, openOpts, { balm: "High" }),
    5,
    "variant opt.stock above maxItems clamps to maxItems"
  );
  assert.strictEqual(
    stockCap(prod, 5, hasVariants, openOpts, { balm: "Fallback" }),
    4,
    "missing opt.stock falls back to p.stock"
  );
  assert.strictEqual(
    stockCap({ id: "plain-zero", stock: 0 }, 5, hasVariants, openOpts, {}),
    0,
    "explicit p.stock === 0 returns 0"
  );
  assert.strictEqual(
    stockCap({ id: "plain-unbounded" }, 5, hasVariants, openOpts, {}),
    5,
    "missing opt.stock and p.stock falls back to maxItems"
  );

  const chosen = ["balm", "other", "balm"];
  assert.strictEqual(clampToStock(chosen, "balm", 2), false, "no trim when qty equals cap");
  assert.strictEqual(clampToStock(chosen, "balm", 3), false, "no trim when qty is below cap");
  assert.strictEqual(clampToStock(chosen, "balm", 1), true, "trims when qty exceeds cap");
  assert.deepStrictEqual(chosen, ["balm", "other"], "keeps first occurrence up to cap");
  assert.strictEqual(clampToStock(chosen, "balm", 0), true, "trims all entries when cap is 0");
  assert.deepStrictEqual(chosen, ["other"], "removes product completely when cap is 0");
});

test("Custom Box variant radio change syncs stepper disabled state for higher, equal, maxItems, and zero stock", () => {
  const { plain, variantProd } = pickFixtureIds(FIXTURE_PRODUCTS);
  assert.ok(plain.length >= 1 && variantProd, "fixture has plain and multi-variant products");
  const openOpts = variantProd.variants.options.filter((o) => !o.soldOut);
  assert.ok(openOpts.length >= 2, "variant product has at least 2 open options");

  const env = createCustomBoxEnv({
    mutateCatalog(cat) {
      const target = cat.products.find((p) => p.id === variantProd.id);
      target.stock = 5;
      target.variants.options = [
        { label: "Low (1)", stock: 1 },
        { label: "Match (2)", stock: 2 },
        { label: "High (4)", stock: 4 },
        { label: "Zero (0)", stock: 0 }
      ];
      const filler = cat.products.find((p) => p.id === plain[0].id);
      filler.stock = 5;
    }
  });
  try {
    const incV = () =>
      env.card.querySelector(`.custom-box-inc[data-product-id="${variantProd.id}"]`);
    const incPlain = () =>
      env.card.querySelector(`.custom-box-inc[data-product-id="${plain[0].id}"]`);
    const qtyV = () =>
      env.card.querySelector(
        `.custom-box-option[data-product-id="${variantProd.id}"] .custom-box-qty`
      ).textContent;
    const selectOpt = (label) => {
      const radio = env.card.querySelector(
        `.custom-box-choice-radio[data-product-id="${variantProd.id}"][value="${label}"]`
      );
      assert.ok(radio, `radio exists for ${label}`);
      radio.checked = true;
      radio.dispatchEvent(new env.win.Event("change", { bubbles: true }));
      return radio;
    };

    // Add 1 unit, select Low (1) -> '+' becomes disabled without full re-render
    incV().click();
    const incNodeBefore = incV();
    selectOpt("Low (1)");
    assert.strictEqual(incV(), incNodeBefore, "non-trimming switch does not full re-render");
    assert.strictEqual(incV().disabled, true, "switching to stock === qty disables +");

    // Switch from Low (1) to High (4) -> '+' re-enables without full re-render
    selectOpt("High (4)");
    assert.strictEqual(incV(), incNodeBefore, "switching to higher stock skips full re-render");
    assert.strictEqual(incV().disabled, false, "switching to higher-stock variant re-enables +");

    // Increment to 2, then switch to Match (2) -> '+' disables without full re-render
    incV().click();
    assert.strictEqual(qtyV(), "2");
    assert.strictEqual(incV().disabled, false, "qty 2 under High (4) keeps + enabled");
    const incNodeAt2 = incV();
    selectOpt("Match (2)");
    assert.strictEqual(incV(), incNodeAt2, "switching to equal stock skips full re-render");
    assert.strictEqual(incV().disabled, true, "switching to stock === qty (2) disables +");

    // Fill box to maxItems (5), then switch to High (4) -> '+' stays disabled
    incPlain().click();
    incPlain().click();
    incPlain().click();
    assert.strictEqual(incV().disabled, true, "at maxItems, + is disabled");
    selectOpt("High (4)");
    assert.strictEqual(
      incV().disabled,
      true,
      "switching to higher-stock variant at maxItems keeps + disabled"
    );

    // Switch to Zero (0) -> trims qty to 0, clears choices[pid] from draft, unmounts radio group, focuses safely
    selectOpt("Zero (0)");
    assert.strictEqual(qtyV(), "0", "explicit opt.stock === 0 trims product qty to 0");
    assert.strictEqual(
      env.card.querySelector(`.custom-box-choice-group[data-product-id="${variantProd.id}"]`),
      null,
      "variant radio group unmounts when qty drops to 0"
    );
    const draft = JSON.parse(env.win.localStorage.getItem("yl_custom_box_draft"));
    assert.ok(
      !draft.items.some((x) => x.id === variantProd.id),
      "zero-stock trimmed product is removed from saved draft"
    );
    assert.strictEqual(
      env.doc.activeElement,
      incV(),
      "focus falls back safely to product + button after radio group unmounts"
    );

    // Re-adding product after zero-stock trim starts with cleared choice (Zero not pre-selected)
    incV().click();
    assert.strictEqual(qtyV(), "1", "product can be re-added after zero-stock trim");
    assert.strictEqual(
      env.card.querySelector(
        `.custom-box-choice-radio[data-product-id="${variantProd.id}"]:checked`
      ),
      null,
      "choices[pid] was cleared when qty dropped to 0"
    );
  } finally {
    env.close();
  }
});

test("Custom Box restores valid draft with Clear box cue and ignores corrupted JSON safely", () => {
  const { plain, variantProd } = pickFixtureIds(FIXTURE_PRODUCTS);
  const openOpt = variantProd.variants.options.find((o) => !o.soldOut).label;

  const badEnv = createCustomBoxEnv({ initialDraft: "{not valid json" });
  try {
    assert.strictEqual(badEnv.card.querySelector("#customBoxClear"), null);
    assert.strictEqual(badEnv.card.querySelector("#customBoxAdd").disabled, true);
  } finally {
    badEnv.close();
  }

  const restoredEnv = createCustomBoxEnv({
    initialDraft: {
      items: [
        { id: plain[0].id, variant: "", qty: 2 },
        { id: variantProd.id, variant: openOpt, qty: 1 }
      ]
    }
  });
  try {
    assert.ok(restoredEnv.card.querySelector(".custom-box-draft-cue"), "shows draft restored cue");
    assert.strictEqual(
      restoredEnv.card.querySelector("#customBoxAdd").disabled,
      false,
      "restored 3-item draft unlocks Add Box to Cart"
    );
    const checked = restoredEnv.card.querySelector(
      `.custom-box-choice-radio[data-product-id="${variantProd.id}"]:checked`
    );
    assert.strictEqual(checked?.value, openOpt, "restores saved variant choice");

    restoredEnv.card.querySelector("#customBoxClear").click();
    assert.strictEqual(restoredEnv.win.localStorage.getItem("yl_custom_box_draft"), null);
    assert.strictEqual(restoredEnv.card.querySelector(".custom-box-draft-cue"), null);
    assert.strictEqual(restoredEnv.card.querySelector("#customBoxAdd").disabled, true);
  } finally {
    restoredEnv.close();
  }
});

test("Custom Box prunes sold-out draft items and variants on stock change", () => {
  const { plain, variantProd } = pickFixtureIds(FIXTURE_PRODUCTS);
  const openOpt = variantProd.variants.options.find((o) => !o.soldOut).label;
  const env = createCustomBoxEnv({
    initialDraft: {
      items: [
        { id: plain[0].id, variant: "", qty: 2 },
        { id: variantProd.id, variant: openOpt, qty: 1 }
      ]
    }
  });
  try {
    env.catalog.products.find((p) => p.id === plain[0].id).inStock = false;
    env.catalog.products
      .find((p) => p.id === variantProd.id)
      .variants.options.find((o) => o.label === openOpt).soldOut = true;
    env.triggerStockChange();

    const notice = env.card.querySelector('.custom-box-notice[role="alert"]');
    assert.ok(notice, "shows unavailable notice on stock change");
    assert.ok(notice.textContent.includes(plain[0].name), "mentions sold-out product");
    const saved = JSON.parse(env.win.localStorage.getItem("yl_custom_box_draft"));
    assert.strictEqual(saved.items.length, 1, "pruned sold-out product from persisted draft");
    assert.strictEqual(saved.items[0].variant, "", "cleared sold-out variant from persisted draft");
  } finally {
    env.close();
  }
});

test("Custom Box supports multi-item ?box= URLs, legacy single-id ?box=, and Share this box", async () => {
  const { plain, variantProd } = pickFixtureIds(FIXTURE_PRODUCTS);
  const openOpt = variantProd.variants.options.find((o) => !o.soldOut).label;
  const multiQuery = `?box=${encodeURIComponent(plain[0].id)}::2,${encodeURIComponent(
    variantProd.id
  )}:${encodeURIComponent(openOpt)}:1`;

  let copiedText = "";
  const multiEnv = createCustomBoxEnv({
    query: multiQuery,
    initialDraft: { items: [{ id: plain[1].id, variant: "", qty: 3 }] },
    clipboard: {
      writeText: (t) => {
        copiedText = t;
        return Promise.resolve();
      }
    }
  });
  try {
    assert.strictEqual(
      multiEnv.card.querySelector(".custom-box-draft-cue"),
      null,
      "?box= takes priority over saved draft"
    );
    assert.strictEqual(
      multiEnv.card.querySelector(
        `.custom-box-option[data-product-id="${plain[0].id}"] .custom-box-qty`
      ).textContent,
      "2"
    );
    assert.strictEqual(
      multiEnv.card.querySelector(
        `.custom-box-option[data-product-id="${plain[1].id}"] .custom-box-qty`
      ).textContent,
      "0"
    );
    multiEnv.card.querySelector("#customBoxShare").click();
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(copiedText.includes("?box="), "copies ?box= share link to clipboard");
    assert.ok(copiedText.includes("#custom-box-section"), "includes custom-box anchor");
    const status = multiEnv.card.querySelector('.custom-box-share-status[role="status"]');
    assert.strictEqual(status.hidden, false);
    assert.ok(/copied/i.test(status.textContent), "announces copied status");
  } finally {
    multiEnv.close();
  }

  const fallbackEnv = createCustomBoxEnv({
    query: `?box=${encodeURIComponent(plain[0].id)}`,
    clipboard: null
  });
  try {
    assert.strictEqual(
      fallbackEnv.card.querySelector(
        `.custom-box-option[data-product-id="${plain[0].id}"] .custom-box-qty`
      ).textContent,
      "1",
      "legacy single-ID ?box= still preselects 1 unit"
    );
    fallbackEnv.card.querySelector("#customBoxShare").click();
    const status = fallbackEnv.card.querySelector('.custom-box-share-status[role="status"]');
    assert.strictEqual(status.hidden, false);
    assert.ok(status.textContent.includes("?box="), "fallback displays share URL in status");
  } finally {
    fallbackEnv.close();
  }
});

test("Custom Box edit mode preserves duplicate SKUs and clears draft on completion", () => {
  const { plain } = pickFixtureIds(FIXTURE_PRODUCTS);
  let replacedPayload = null;
  const lineKey = "custom-box::test";
  const env = createCustomBoxEnv({
    hash: "#custom-box-section",
    editKey: lineKey,
    initialDraft: { items: [{ id: plain[1].id, variant: "", qty: 3 }] },
    cart: {
      items: () => [
        {
          id: "custom-box",
          boxProductIds: [plain[0].id, plain[0].id, plain[1].id],
          bundleVariants: {}
        }
      ],
      lineKey: () => lineKey,
      replaceCustomBox: (_k, payload) => {
        replacedPayload = payload;
        return true;
      }
    }
  });
  try {
    assert.strictEqual(
      env.card.querySelector(`.custom-box-option[data-product-id="${plain[0].id}"] .custom-box-qty`)
        .textContent,
      "2",
      "edit mode restores duplicate SKU count"
    );
    assert.strictEqual(env.card.querySelector("#customBoxShare"), null);
    assert.ok(env.card.querySelector("#customBoxCancel"));
    env.card.querySelector("#customBoxAdd").click();
    assert.deepStrictEqual(Array.from(replacedPayload.productIds), [
      plain[0].id,
      plain[0].id,
      plain[1].id
    ]);
    assert.strictEqual(
      env.win.localStorage.getItem("yl_custom_box_draft"),
      null,
      "completing edit clears saved draft"
    );
  } finally {
    env.close();
  }
});

test("boxHelpers.groupChosen handles missing choices and shareBox localizes status messages", () => {
  const bh = require("../assets/js/shop-bundles.js").boxHelpers;
  assert.deepStrictEqual(bh.groupChosen(["a", "a", "b"], undefined), [
    { id: "a", variant: "", qty: 2 },
    { id: "b", variant: "", qty: 1 }
  ]);
  assert.deepStrictEqual(bh.groupChosen(["a"], null), [{ id: "a", variant: "", qty: 1 }]);

  const st = { textContent: "", hidden: true };
  const fakeTr = (k, v, fb) => {
    if (k === "shop.boxLinkCopyPrompt") return `Copia este enlace de la caja: ${v.url}`;
    if (k === "shop.boxLinkCopied") return "Enlace de la caja copiado al portapapeles.";
    return fb;
  };
  const origNav = global.navigator;
  try {
    Object.defineProperty(global, "navigator", { value: {}, configurable: true });
    bh.shareBox("https://example.com/shop.html?box=a::2#custom-box-section", st, fakeTr);
    assert.strictEqual(st.hidden, false);
    assert.strictEqual(
      st.textContent,
      "Copia este enlace de la caja: https://example.com/shop.html?box=a::2#custom-box-section"
    );
  } finally {
    Object.defineProperty(global, "navigator", { value: origNav, configurable: true });
  }
});

test("boxHelpers serializeBoxUrl -> URLSearchParams -> parseBoxParam round-trips comma/colon variants and preserves legacy single-encoding", () => {
  const bh = require("../assets/js/shop-bundles.js").boxHelpers;
  const loc = { origin: "https://yallternativeliving.com", pathname: "/shop.html" };
  const chosen = ["balm-1", "balm-1", "soak-2"];
  const choices = {
    "balm-1": "Sage, Mint: 4 oz",
    "soak-2": "100% Pure, Citrus: Large"
  };

  const url = bh.serializeBoxUrl(loc, "#custom-box-section", chosen, choices);
  const parsed = new URL(url);
  assert.strictEqual(parsed.hash, "#custom-box-section");
  const rawBox = parsed.searchParams.get("box");
  assert.ok(
    rawBox && rawBox.includes("%2C") && rawBox.includes("%3A"),
    "after URLSearchParams decodes once, embedded commas and colons stay percent-encoded"
  );

  assert.deepStrictEqual(bh.parseBoxParam(rawBox), [
    { id: "balm-1", variant: "Sage, Mint: 4 oz", qty: 2 },
    { id: "soak-2", variant: "100% Pure, Citrus: Large", qty: 1 }
  ]);

  // Legacy single-encoded ?box= value remains 100% backwards-compatible
  const legacyUrl = new URL(
    "https://yallternativeliving.com/shop.html?box=balm-1:2%20oz:2,soak-2::1"
  );
  assert.deepStrictEqual(bh.parseBoxParam(legacyUrl.searchParams.get("box")), [
    { id: "balm-1", variant: "2 oz", qty: 2 },
    { id: "soak-2", variant: "", qty: 1 }
  ]);

  // End-to-end custom box hydration from a serialized comma+colon variant URL
  const { plain, variantProd } = pickFixtureIds(FIXTURE_PRODUCTS);
  const trickyLabel = "Cedar, Sage: 4 oz";
  const roundTripUrl = bh.serializeBoxUrl(
    loc,
    "#custom-box-section",
    [variantProd.id, variantProd.id, plain[0].id],
    { [variantProd.id]: trickyLabel }
  );
  const roundTripQuery = new URL(roundTripUrl).search;
  const env = createCustomBoxEnv({
    query: roundTripQuery,
    mutateCatalog(cat) {
      const target = cat.products.find((p) => p.id === variantProd.id);
      target.stock = 5;
      target.variants.options = [
        { label: trickyLabel, stock: 5 },
        { label: "Plain 2 oz", stock: 5 }
      ];
    }
  });
  try {
    assert.strictEqual(
      env.card.querySelector(
        `.custom-box-option[data-product-id="${variantProd.id}"] .custom-box-qty`
      ).textContent,
      "2",
      "end-to-end ?box= round-trip restores qty for comma/colon variant"
    );
    const checked = env.card.querySelector(
      `.custom-box-choice-radio[data-product-id="${variantProd.id}"]:checked`
    );
    assert.strictEqual(
      checked?.value,
      trickyLabel,
      "end-to-end ?box= round-trip checks exact comma/colon variant radio"
    );
    assert.strictEqual(
      env.card.querySelector(".custom-box-notice"),
      null,
      "no unavailable notice emitted for valid comma/colon variant"
    );
  } finally {
    env.close();
  }
});

test("boxHelpers.applyEntries clamps already-picked slots when a later entry switches to a lower-stock variant", () => {
  const bh = require("../assets/js/shop-bundles.js").boxHelpers;
  const hasVariants = (p) => Boolean(p?.variants?.options?.length);
  const openOpts = (p) => (p?.variants?.options || []).filter((o) => !o.soldOut);
  const hasOpenOpt = (p, lbl) => openOpts(p).some((o) => o.label === lbl);
  const balm = {
    id: "balm",
    name: "Night Balm",
    stock: 5,
    variants: {
      options: [
        { label: "High", stock: 5 },
        { label: "Low", stock: 1 },
        { label: "Zero", stock: 0 }
      ]
    }
  };
  const eligibleMap = new Map([[balm.id, balm]]);

  // Switch from High (qty 3) -> Low (stock 1): chosen must clamp down to 1 slot
  const chosenLow = [];
  const choicesLow = {};
  const droppedLow = bh.applyEntries(
    [
      { id: "balm", variant: "High", qty: 3 },
      { id: "balm", variant: "Low", qty: 1 }
    ],
    {
      eligibleMap,
      chosen: chosenLow,
      choices: choicesLow,
      maxItems: 5,
      hasVariants,
      hasOpenOpt,
      capOf: (p) => bh.stockCap(p, 5, hasVariants, openOpts, choicesLow),
      prodName: (id) => eligibleMap.get(id)?.name || id
    }
  );
  assert.deepStrictEqual(droppedLow, [], "valid lower-stock variant is not reported as dropped");
  assert.strictEqual(choicesLow.balm, "Low", "variant choice updates to later open option");
  assert.deepStrictEqual(
    chosenLow,
    ["balm"],
    "prior slots in chosen are clamped to the lower-stock variant cap (1)"
  );

  // Switch from High (qty 2) -> Zero (stock 0): chosen must clamp down to 0 slots
  const chosenZero = [];
  const choicesZero = {};
  bh.applyEntries(
    [
      { id: "balm", variant: "High", qty: 2 },
      { id: "balm", variant: "Zero", qty: 1 }
    ],
    {
      eligibleMap,
      chosen: chosenZero,
      choices: choicesZero,
      maxItems: 5,
      hasVariants,
      hasOpenOpt,
      capOf: (p) => bh.stockCap(p, 5, hasVariants, openOpts, choicesZero),
      prodName: (id) => eligibleMap.get(id)?.name || id
    }
  );
  assert.deepStrictEqual(chosenZero, [], "switching to zero-stock variant clamps all prior slots");
});

test("shop-tools-bootstrap.js defers shop-tools.js until proximity, interaction, URL, edit event, or draft triggers", async () => {
  const BOOTSTRAP_SRC = fs.readFileSync(
    path.join(ROOT_DIR, "assets/js/shop-tools-bootstrap.js"),
    "utf8"
  );

  function createBootstrapHarness(opts = {}) {
    const win = new Window({
      url: "https://yallternativeliving.com/shop.html" + (opts.urlSuffix || "")
    });
    const doc = win.document;
    doc.body.innerHTML =
      '<section id="custom-box-section" hidden><div id="customBoxCard"></div></section>';
    win.YL_CONTENT = {
      site: { enableCustomBoxBuilder: opts.enabled !== false }
    };
    win.YL_PRODUCTS = {
      shop: { customBox: opts.hasConfig !== false ? { minItems: 3, maxItems: 5 } : null }
    };
    if (opts.draft) win.localStorage.setItem("yl_custom_box_draft", opts.draft);
    if (opts.editKey) win.sessionStorage.setItem("yl-edit-box-key", opts.editKey);

    let observeMargin = null;
    let observeCb = null;
    let disconnected = false;
    win.YL_UTILS = {
      observeNear(el, fn, margin) {
        observeMargin = margin;
        observeCb = fn;
        return {
          disconnect() {
            disconnected = true;
          }
        };
      }
    };

    const loadCalls = [];
    const initCalls = [];
    const replayedEditKeys = [];
    const errorAlerts = [];
    let shouldFail = Boolean(opts.failFirst);

    const context = vm.createContext({
      window: win,
      document: doc,
      CustomEvent: win.CustomEvent,
      console
    });
    vm.runInContext(BOOTSTRAP_SRC, context, { filename: "shop-tools-bootstrap.js" });

    const boot = win.YL_SHOP_TOOLS_BOOTSTRAP({
      byId: (id) => doc.getElementById(id),
      getShopToolsDeps: () => ({}),
      loadLazyModule: (name, globalName) => {
        loadCalls.push({ name, globalName });
        if (shouldFail) {
          shouldFail = false;
          return Promise.reject(new Error("offline"));
        }
        return Promise.resolve(() => ({
          initCustomBox() {
            initCalls.push(true);
            win.addEventListener("yl-edit-custom-box", (e) => {
              replayedEditKeys.push(e?.detail?.key || "");
            });
          }
        }));
      },
      notifyLazyLoadError: (msg) => errorAlerts.push(msg)
    });
    boot.initCustomBoxLazy();

    return {
      win,
      section: doc.getElementById("custom-box-section"),
      loadCalls,
      initCalls,
      replayedEditKeys,
      errorAlerts,
      getObserveMargin: () => observeMargin,
      triggerIntersect: () => observeCb && observeCb(),
      isDisconnected: () => disconnected,
      close: () => win.close()
    };
  }

  const flush = () => new Promise((r) => setTimeout(r, 0));

  // 1. Default load: does not fetch shop-tools.js; observes with 300px margin; loads once on intersect
  const h1 = createBootstrapHarness();
  try {
    assert.strictEqual(h1.section.hidden, false, "unhides #custom-box-section when enabled");
    assert.strictEqual(
      h1.loadCalls.length,
      0,
      "does not eagerly load shop-tools.js on default load"
    );
    assert.strictEqual(
      h1.getObserveMargin(),
      "300px",
      "observes #custom-box-section with 300px rootMargin"
    );
    h1.triggerIntersect();
    await flush();
    assert.strictEqual(h1.loadCalls.length, 1, "loads shop-tools.js once when entering proximity");
    assert.deepStrictEqual(h1.loadCalls[0], { name: "shop-tools", globalName: "YL_SHOP_TOOLS" });
    assert.strictEqual(h1.initCalls.length, 1, "initializes initCustomBox() after load");
    assert.strictEqual(h1.isDisconnected(), true, "disconnects observer after loading");
    h1.section.dispatchEvent(new h1.win.Event("pointerdown"));
    await flush();
    assert.strictEqual(
      h1.loadCalls.length,
      1,
      "subsequent interactions do not reload shop-tools.js"
    );
  } finally {
    h1.close();
  }

  // 2. Disabled flag: keeps section hidden and never loads
  const h2 = createBootstrapHarness({ enabled: false });
  try {
    assert.strictEqual(
      h2.section.hidden,
      true,
      "keeps section hidden when enableCustomBoxBuilder is false"
    );
    assert.strictEqual(h2.loadCalls.length, 0, "never loads shop-tools.js when disabled");
  } finally {
    h2.close();
  }

  // 3. Immediate triggers: ?box=, ?editBox=, #custom-box-section, sessionStorage edit key, localStorage draft
  for (const [label, opts] of [
    ["?box= query", { urlSuffix: "?box=salve" }],
    ["?editBox= query", { urlSuffix: "?editBox=1" }],
    ["#custom-box-section hash", { urlSuffix: "#custom-box-section" }],
    ["sessionStorage yl-edit-box-key", { editKey: "box-key-1" }],
    ["localStorage yl_custom_box_draft", { draft: '{"items":[{"id":"a","qty":1}]}' }]
  ]) {
    const h = createBootstrapHarness(opts);
    try {
      await flush();
      assert.strictEqual(h.loadCalls.length, 1, `${label} triggers immediate load`);
      assert.strictEqual(h.initCalls.length, 1, `${label} initializes builder`);
    } finally {
      h.close();
    }
  }

  // 4. yl-edit-custom-box event triggers load and replays key after initCustomBox()
  const h4 = createBootstrapHarness();
  try {
    h4.win.dispatchEvent(new h4.win.CustomEvent("yl-edit-custom-box", { detail: { key: "k-42" } }));
    await flush();
    assert.strictEqual(h4.loadCalls.length, 1, "yl-edit-custom-box triggers load");
    assert.deepStrictEqual(
      h4.replayedEditKeys,
      ["k-42"],
      "replays pending edit key after initCustomBox()"
    );
  } finally {
    h4.close();
  }

  // 5. Load error notifies and allows retry on focusin
  const h5 = createBootstrapHarness({ failFirst: true });
  try {
    h5.section.dispatchEvent(new h5.win.Event("pointerdown"));
    await flush();
    assert.strictEqual(h5.errorAlerts.length, 1, "notifies lazy load error on failure");
    assert.strictEqual(h5.initCalls.length, 0, "does not initialize on failed load");
    h5.section.dispatchEvent(new h5.win.Event("focusin"));
    await flush();
    assert.strictEqual(h5.loadCalls.length, 2, "retries load on subsequent focusin");
    assert.strictEqual(h5.initCalls.length, 1, "initializes builder on retry success");
  } finally {
    h5.close();
  }
});

Promise.all(pendingAsync).then(() => {
  console.log(`\nshop-bundles.test.js: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
});
