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

const BUNDLE_CARD_UTILS_SRC = fs.readFileSync(
  path.join(ROOT_DIR, "assets/js/bundle-card-utils.js"),
  "utf8"
);
const SHOP_BUNDLES_SRC = fs.readFileSync(path.join(ROOT_DIR, "assets/js/shop-bundles.js"), "utf8");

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

console.log(`\nshop-bundles.test.js: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
