#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Runtime unit tests for all 10 exported functions of
 * `assets/js/pdp-engine.js` using happy-dom and static catalog fixtures
 * (`scripts/fixtures/catalog/products.json`).
 *
 * Covers:
 *   1. syncPdpVariantActions (sold-out toggle, EN/ES localization, data-i18n hooks)
 *   2. applyLiveStockToPdp (live sold-out, restock injection + clamping, per-size stock)
 *   3. initPdpLiveStock (inventory callback, related-card Sold Out badge EN/ES, size refresh)
 *   4. syncPdpBundlesSection (bundle/box visibility, jump banner template keys)
 *   5. initPdpRitualSection (sold-out filtering, pricing, shipping badge, CTA i18n, addItems)
 *   6. initPdpStickyBar (IntersectionObserver visibility, reserve CSS var, sheet, 2-way sync)
 *   7. matchVariantOption (radio value, object label, data-variant-value, disabled skip)
 *   8. syncPdpVariantUrl (query/hash preservation, no-op on match)
 *   9. initPdpVariantDeepLink (radio/select/button hydration, fallback listeners)
 *  10. initPdpPage (wishlist sync, qty stepper clamping, size guide, gallery, dispatch)
 *
 * Run: node scripts/pdp-engine.test.js
 */

const fs = require("fs");
const path = require("path");
const { Window } = require("happy-dom");
const makePdpEngine = require("../assets/js/pdp-engine.js");

const ROOT = path.resolve(__dirname, "..");
const FIXTURE_CATALOG = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8")
);
const EN_LOCALE = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/en.json"), "utf8")
);
const ES_LOCALE = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/es.json"), "utf8")
);

let passed = 0;
let failed = 0;

function assert(cond, label) {
  if (cond) {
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

function fixtureProduct(id, overrides) {
  const base = FIXTURE_CATALOG.products.find((p) => p.id === id);
  if (!base) throw new Error(`Missing fixture product: ${id}`);
  return Object.assign(structuredClone(base), overrides || {});
}

function fixtureBundle(id, overrides) {
  const base = (FIXTURE_CATALOG.bundles || []).find((b) => b.id === id);
  if (!base) throw new Error(`Missing fixture bundle: ${id}`);
  return Object.assign(structuredClone(base), overrides || {});
}

function escapeHtml(s) {
  return String(s ?? "").replace(
    /[&<>"'`]/g,
    (c) => "&" + { "&": "amp", "<": "lt", ">": "gt", '"': "quot", "'": "#39", "`": "#96" }[c] + ";"
  );
}

function formatMoney(n) {
  const c = isFinite(+n) ? Math.round(+n * 100) : 0;
  return "$" + (c % 100 ? (c / 100).toFixed(2) : c / 100);
}

function buildDicts() {
  return {
    en: Object.assign({}, EN_LOCALE.phrases),
    es: Object.assign({}, ES_LOCALE.phrases)
  };
}

function renderTemplate(template, vars) {
  if (!template) return "";
  return template.replace(/\{(\w+)\}/g, (_, k) =>
    vars && Object.hasOwn(vars, k) ? String(vars[k]) : `{${k}}`
  );
}

/**
 * Creates an isolated happy-dom environment and instantiated PDP engine,
 * cleaning up all globals after `fn` completes.
 */
function withPdpEnv(opts, fn) {
  const cfg = opts || {};
  const win = new Window({
    url: cfg.url || "https://yallternativeliving.com/products/frankincense-salve.html",
    width: cfg.width || 1280,
    height: cfg.height || 800
  });
  const doc = win.document;
  doc.body.innerHTML = cfg.html || "";
  if (cfg.bodyClass) doc.body.className = cfg.bodyClass;

  const savedGlobals = {
    window: global.window,
    document: global.document,
    Event: global.Event,
    KeyboardEvent: global.KeyboardEvent,
    MouseEvent: global.MouseEvent,
    Node: global.Node,
    HTMLElement: global.HTMLElement,
    IntersectionObserver: global.IntersectionObserver
  };

  const observers = [];
  class MockIntersectionObserver {
    constructor(cb, options) {
      this.cb = cb;
      this.options = options;
      this.observed = [];
      this.disconnected = false;
      observers.push(this);
    }
    observe(el) {
      this.observed.push(el);
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger(entries) {
      this.cb(entries, this);
    }
  }

  global.window = win;
  global.document = doc;
  global.Event = win.Event;
  global.KeyboardEvent = win.KeyboardEvent;
  global.MouseEvent = win.MouseEvent;
  global.Node = win.Node;
  global.HTMLElement = win.HTMLElement;
  global.IntersectionObserver = MockIntersectionObserver;
  win.IntersectionObserver = MockIntersectionObserver;

  const dicts = buildDicts();
  let currentLang = cfg.lang || "en";

  function lookup(key, lang) {
    const map = dicts[lang] || dicts.en;
    return Object.hasOwn(map, key) ? map[key] : null;
  }

  function translateEl(el, lang) {
    if (!el || el.nodeType !== 1) return;
    if (el.hasAttribute("data-i18n")) {
      const k = el.getAttribute("data-i18n");
      if (el.__ylOriginalText === undefined) el.__ylOriginalText = el.textContent || "";
      const val = lookup(k, lang);
      el.textContent = val || el.__ylOriginalText;
    } else if (el.hasAttribute("data-i18n-tpl")) {
      const k = el.getAttribute("data-i18n-tpl");
      if (el.__ylOriginalText === undefined) el.__ylOriginalText = el.textContent || "";
      if (lang === "en") {
        el.textContent = el.__ylOriginalText;
      } else {
        let vars;
        try {
          vars = JSON.parse(el.getAttribute("data-i18n-vars") || "{}");
        } catch {
          vars = {};
        }
        const tpl = lookup(k, lang);
        if (tpl) el.textContent = renderTemplate(tpl, vars);
      }
    }
  }

  function setLanguage(nextLang) {
    currentLang = nextLang;
    doc.querySelectorAll("[data-i18n], [data-i18n-tpl]").forEach((el) => translateEl(el, nextLang));
    doc.dispatchEvent(new win.Event("yl-language-changed"));
  }

  win.YL_T = function (key, vars) {
    const raw = lookup(key, currentLang);
    if (!raw) return key;
    return renderTemplate(raw, vars);
  };

  win.YL_TRANSLATOR = {
    getCurrentLanguage: () => currentLang,
    translateNode: (el, lang) => translateEl(el, lang || currentLang),
    setLanguage
  };

  function tr(key, vars, fb) {
    if (fb === undefined) {
      fb = vars;
      vars = null;
    }
    const out = win.YL_T(key, vars || {});
    return typeof out === "string" && out && out !== key ? out : fb;
  }

  function setTpl(el, english, key, vars) {
    el.textContent = english;
    if (key) {
      el.setAttribute("data-i18n-tpl", key);
      el.setAttribute("data-i18n-vars", JSON.stringify(vars));
    } else {
      el.removeAttribute("data-i18n-tpl");
    }
    el.__ylOriginalText = undefined;
    if (key && win.YL_TRANSLATOR) {
      win.YL_TRANSLATOR.translateNode(el, win.YL_TRANSLATOR.getCurrentLanguage());
    }
  }

  const catalog = structuredClone(FIXTURE_CATALOG);
  if (cfg.products) catalog.products = cfg.products;
  if (cfg.bundles) catalog.bundles = cfg.bundles;
  if (cfg.shop) catalog.shop = Object.assign({}, catalog.shop || {}, cfg.shop);
  win.YL_PRODUCTS = catalog;

  function getProductMap() {
    const m = new Map();
    (win.YL_PRODUCTS.products || []).forEach((p) => {
      if (p && p.id) m.set(p.id, p);
    });
    (win.YL_PRODUCTS.bundles || []).forEach((b) => {
      if (b && b.id) m.set(b.id, b).set("bundle-" + b.id, b);
    });
    return m;
  }

  function sizeStockLeft(p, label) {
    if (!p || p.stockByOption !== true || !p.variants) return p ? p.stock : undefined;
    const options = Array.isArray(p.variants.options) ? p.variants.options : [];
    let chosen = null;
    let firstOpen = null;
    options.forEach((o) => {
      if (!o) return;
      if (label !== null && label !== undefined && o.label === label) chosen = o;
      if (!firstOpen && !o.soldOut) firstOpen = o;
    });
    const opt = chosen && !chosen.soldOut ? chosen : firstOpen;
    return opt && typeof opt.stock === "number" ? opt.stock : 0;
  }

  const calls = {
    fetchLiveInventory: [],
    syncBundleCardOptions: [],
    syncWishButtons: [],
    attachSwipe: [],
    openLightbox: [],
    trapDialogTabFocus: [],
    cartAddItems: []
  };

  win.openLightbox = (all, chosen, productId) => {
    calls.openLightbox.push({ all, chosen, productId });
  };
  win.YLCart = {
    addItems: (items) => calls.cartAddItems.push(items)
  };

  const stockListeners = [];
  const deps = Object.assign(
    {
      LOW_STOCK_THRESHOLD: 5,
      _S: { a: 'aria-hidden="true"', cart: '<path d="M0 0"/>' },
      addToCartHTML: (p, extraClass) => {
        const staleQtyAttr = cfg.restockStaleQty
          ? ` data-item-quantity="${cfg.restockStaleQty}"`
          : "";
        return (
          '<button type="button" class="btn btn-primary btn-sm yl-add-item' +
          (extraClass ? " " + extraClass : "") +
          '" data-item-id="' +
          escapeHtml(p.id) +
          '" data-item-name="' +
          escapeHtml(p.name) +
          '" data-item-price="' +
          Number(p.price).toFixed(2) +
          '"' +
          staleQtyAttr +
          ">Add to Cart</button>"
        );
      },
      attachSwipe: (el, onLeft, onRight) => {
        calls.attachSwipe.push({ el, onLeft, onRight });
      },
      attrEsc: escapeHtml,
      byId: (id) => doc.getElementById(id),
      fetchLiveInventory: (products, cb) => {
        calls.fetchLiveInventory.push({ products, cb });
        if (typeof cfg.onFetchLiveInventory === "function") {
          cfg.onFetchLiveInventory(products, cb);
        } else if (typeof cb === "function") {
          cb();
        }
      },
      formatMoney,
      getDispatchBadgeHTML: (p) => `<span class="dispatch-badge">Ships ${escapeHtml(p.id)}</span>`,
      getHdrBottom: () => cfg.hdrBottom ?? 64,
      getLoyaltyConfig: () =>
        cfg.loyalty || {
          name: "Alt-Points",
          singular: "Alt-Point",
          rate: 1,
          emoji: "★",
          enabled: true
        },
      getProductMap,
      isBundleAvailable: (b, pMap) =>
        !Array.isArray(b.productIds) ||
        b.productIds.every((id) => {
          const p = pMap.get(id);
          return !p || (!p.comingSoon && p.stock !== 0 && p.inStock !== false);
        }),
      isVariantElSoldOut: (el) =>
        Boolean(el && (el.getAttribute("data-sold-out") === "true" || el.disabled)),
      lowStockBadgeHTML: (left) =>
        `<span class="stock-badge low-stock" data-i18n-tpl="tpl.onlyLeft" data-i18n-vars='{"count":${left}}'>Only ${left} left</span>`,
      loyaltyPointsForPrice: (price, qty, loyalty) =>
        loyalty && loyalty.enabled ? Math.floor(price * qty * (loyalty.rate || 1)) : 0,
      markOptionSoldOut: (radio, sold) => {
        if (!radio) return;
        if (sold) {
          radio.setAttribute("data-sold-out", "true");
          radio.disabled = true;
        } else {
          radio.removeAttribute("data-sold-out");
          radio.disabled = false;
        }
      },
      pdpProductBuyable: (p) => Boolean(p && !p.comingSoon && p.inStock !== false && p.stock !== 0),
      pictureHTML: (p, o) =>
        `<picture><img src="/${escapeHtml(o.imagePath)}" alt="${escapeHtml(o.alt)}"></picture>`,
      qs: (sel) => doc.querySelector(sel),
      qsa: (sel) => doc.querySelectorAll(sel),
      rootAbsImage: (src) => (String(src).startsWith("/") ? src : "/" + src),
      safeImageSrc: (src) => (src && !/^javascript:/i.test(String(src)) ? String(src) : ""),
      setTpl,
      sizeStockLeft,
      stockListeners,
      syncBundleCardOptions: (card) => {
        calls.syncBundleCardOptions.push(card.getAttribute("data-bundle-id"));
      },
      syncWishButtons: (id) => {
        calls.syncWishButtons.push(id || null);
      },
      tr,
      trapDialogTabFocus: (e, el) => {
        calls.trapDialogTabFocus.push({ key: e.key, el });
      },
      watchHeaderBottom: (cb) => {
        cb(cfg.hdrBottom ?? 64);
      }
    },
    cfg.deps || {}
  );

  const engine = makePdpEngine(deps);

  try {
    fn({ win, doc, engine, calls, observers, setLanguage, stockListeners, catalog });
  } finally {
    if (win.happyDOM && typeof win.happyDOM.close === "function") {
      win.happyDOM.close();
    }
    Object.keys(savedGlobals).forEach((k) => {
      if (savedGlobals[k] === undefined) {
        delete global[k];
      } else {
        global[k] = savedGlobals[k];
      }
    });
  }
}

console.log("Running pdp-engine.test.js (full PDP engine unit suite)...\n");

/* ========================================================================== */
/* 1. syncPdpVariantActions + i18n (EN & ES)                                  */
/* ========================================================================== */
withPdpEnv(
  {
    lang: "es",
    html: `
      <div class="pdp-actions">
        <div class="pdp-qty"><input id="pdpQty" value="1"></div>
        <button id="pdpAddToCart" class="btn pdp-cta-btn yl-add-item" data-item-id="frankincense-salve">Add</button>
        <button id="pdpBuyNow" class="btn yl-buy-now" data-item-id="frankincense-salve">Buy</button>
        <button class="pdp-wish-btn" data-id="frankincense-salve">Wish</button>
      </div>
      <div id="pdpStickyBar">
        <button class="pdp-sticky-add-btn yl-add-item" data-item-id="frankincense-salve">Add</button>
      </div>
    `
  },
  ({ doc, engine, setLanguage }) => {
    engine.syncPdpVariantActions("2 oz", true);
    assert(doc.querySelector(".pdp-qty").hidden === true, "syncPdpVariantActions hides .pdp-qty");
    assert(
      doc.getElementById("pdpAddToCart").hidden === true,
      "syncPdpVariantActions hides addBtn"
    );
    assert(doc.getElementById("pdpBuyNow").hidden === true, "syncPdpVariantActions hides buyBtn");
    assert(
      doc.querySelector(".pdp-sticky-add-btn.yl-add-item").hidden === true,
      "syncPdpVariantActions hides stickyAdd"
    );

    const notifyBtn = doc.getElementById("pdpVariantNotifyBtn");
    const stickyNotify = doc.getElementById("pdpStickyVariantNotifyBtn");
    assert(Boolean(notifyBtn), "syncPdpVariantActions creates #pdpVariantNotifyBtn");
    assert(Boolean(stickyNotify), "syncPdpVariantActions creates #pdpStickyVariantNotifyBtn");
    eq(
      notifyBtn.getAttribute("data-notify-for"),
      "frankincense-salve",
      "notifyBtn carries data-notify-for"
    );
    eq(notifyBtn.getAttribute("data-notify-variant"), "2 oz", "notifyBtn carries variant");
    eq(
      notifyBtn.getAttribute("data-i18n-tpl"),
      "tpl.pdpNotifyVariantBack",
      "variant notifyBtn sets data-i18n-tpl=tpl.pdpNotifyVariantBack"
    );
    eq(
      notifyBtn.textContent,
      "Avísame cuando 2 oz vuelva",
      "variant notifyBtn renders Spanish translation under es locale"
    );
    eq(
      stickyNotify.getAttribute("data-i18n"),
      "pdp.notifyMe",
      "stickyNotify sets code-owned data-i18n=pdp.notifyMe"
    );
    eq(
      stickyNotify.textContent,
      ES_LOCALE.phrases["pdp.notifyMe"],
      "stickyNotify renders Spanish translation under es locale"
    );

    // Live language switch to English
    setLanguage("en");
    eq(
      notifyBtn.textContent,
      "Notify me when 2 oz is back",
      "variant notifyBtn switches cleanly back to English"
    );
    eq(
      stickyNotify.textContent,
      EN_LOCALE.phrases["pdp.notifyMe"],
      "stickyNotify switches cleanly back to English"
    );

    // Fallback when variant label is empty
    setLanguage("es");
    engine.syncPdpVariantActions("", true);
    eq(
      notifyBtn.getAttribute("data-i18n"),
      "pdp.notifyBack",
      "empty-variant notifyBtn sets data-i18n=pdp.notifyBack"
    );
    assert(
      !notifyBtn.hasAttribute("data-i18n-tpl"),
      "empty-variant notifyBtn clears stale data-i18n-tpl"
    );
    eq(
      notifyBtn.textContent,
      ES_LOCALE.phrases["pdp.notifyBack"],
      "empty-variant notifyBtn renders Spanish pdp.notifyBack"
    );

    setLanguage("en");
    eq(
      notifyBtn.textContent,
      EN_LOCALE.phrases["pdp.notifyBack"],
      "empty-variant notifyBtn switches back to English pdp.notifyBack"
    );

    // Switching back to in-stock hides notify buttons and restores buy controls
    engine.syncPdpVariantActions("1 oz", false);
    assert(doc.getElementById("pdpAddToCart").hidden === false, "in-stock restores addBtn");
    assert(notifyBtn.hidden === true, "in-stock hides #pdpVariantNotifyBtn");
    assert(stickyNotify.hidden === true, "in-stock hides #pdpStickyVariantNotifyBtn");
  }
);

/* ========================================================================== */
/* 2. applyLiveStockToPdp: live sold-out (ES/EN) + restock clamping + sizes   */
/* ========================================================================== */
withPdpEnv(
  {
    lang: "es",
    html: `
      <div class="pdp-details">
        <span class="stock-badge low-stock">Only 2 left</span>
        <div class="pdp-actions">
          <button class="pdp-qty-btn" type="button">-</button>
          <input id="pdpQty" type="number" value="2" max="10">
          <button class="pdp-qty-btn" type="button">+</button>
          <button id="pdpAddToCart" class="btn pdp-cta-btn yl-add-item" data-item-id="sleep-salve">Add</button>
          <button id="pdpBuyNow" class="btn yl-buy-now" data-item-id="sleep-salve">Buy Now</button>
        </div>
      </div>
      <div id="pdpStickyBar">
        <button class="btn pdp-sticky-add-btn yl-add-item" data-item-id="sleep-salve">Add</button>
      </div>
    `
  },
  ({ doc, engine, setLanguage }) => {
    const soldOutSalve = fixtureProduct("sleep-salve", { stock: 0 });
    engine.applyLiveStockToPdp(soldOutSalve);

    const inertMain = doc.querySelector(".pdp-actions .pdp-cta-btn");
    const inertSticky = doc.querySelector("#pdpStickyBar .pdp-sticky-add-btn");
    assert(inertMain.disabled === true, "live sold-out disables main CTA");
    assert(
      !inertMain.classList.contains("yl-add-item"),
      "live sold-out strips yl-add-item from main CTA"
    );
    eq(
      inertMain.getAttribute("data-i18n"),
      "pdp.soldOut",
      "inert sold-out CTA carries data-i18n=pdp.soldOut"
    );
    eq(
      inertMain.textContent,
      ES_LOCALE.phrases["pdp.soldOut"],
      "inert sold-out CTA renders Spanish pdp.soldOut"
    );
    eq(
      inertSticky.textContent,
      ES_LOCALE.phrases["pdp.soldOut"],
      "inert sticky sold-out CTA renders Spanish pdp.soldOut"
    );

    assert(doc.getElementById("pdpQty").disabled === true, "live sold-out disables qty input");
    assert(
      Array.from(doc.querySelectorAll(".pdp-qty-btn")).every((b) => b.disabled),
      "live sold-out disables qty buttons"
    );

    const buyNowNotify = doc.querySelector(".pdp-buy-now-btn.yl-notify-toggle");
    assert(Boolean(buyNowNotify), "live sold-out replaces #pdpBuyNow with notify button");
    eq(
      buyNowNotify.getAttribute("data-i18n"),
      "pdp.notifyBack",
      "sold-out notify replacement carries data-i18n=pdp.notifyBack"
    );
    eq(
      buyNowNotify.textContent,
      ES_LOCALE.phrases["pdp.notifyBack"],
      "sold-out notify replacement renders Spanish pdp.notifyBack"
    );

    assert(
      !doc.querySelector(".pdp-details > .stock-badge.low-stock"),
      "live sold-out removes stale build-time low-stock badge"
    );
    const liveBadge = doc.querySelector(".pdp-live-stock .stock-badge.sold-out");
    assert(Boolean(liveBadge), "live sold-out inserts .pdp-live-stock badge");
    eq(
      liveBadge.getAttribute("data-i18n"),
      "shop.soldOut",
      "live sold-out badge carries data-i18n=shop.soldOut"
    );
    eq(
      liveBadge.textContent,
      ES_LOCALE.phrases["shop.soldOut"],
      "live sold-out badge renders Spanish shop.soldOut"
    );

    // Live language switch back to English updates all three nodes
    setLanguage("en");
    eq(inertMain.textContent, EN_LOCALE.phrases["pdp.soldOut"], "inert CTA switches to English");
    eq(
      buyNowNotify.textContent,
      EN_LOCALE.phrases["pdp.notifyBack"],
      "notify replacement switches to English"
    );
    eq(liveBadge.textContent, EN_LOCALE.phrases["shop.soldOut"], "live badge switches to English");
  }
);

// Restock transition: page built as sold-out restocks -> re-queries buttons & clamps quantities
withPdpEnv(
  {
    restockStaleQty: 7,
    html: `
      <div class="pdp-details">
        <span class="stock-badge sold-out">Sold Out</span>
        <div class="pdp-actions">
          <input id="pdpQty" type="number" value="7" max="10">
          <button type="button" class="btn pdp-cta-btn yl-notify-toggle" data-notify-for="cream-deodorant">Notify me when it is back</button>
        </div>
        <div class="pdp-express">Express</div>
      </div>
      <div id="pdpStickyBar">
        <button type="button" class="btn pdp-sticky-add-btn yl-notify-toggle" data-notify-for="cream-deodorant">Notify Me</button>
      </div>
    `
  },
  ({ doc, engine }) => {
    const restocked = fixtureProduct("cream-deodorant", { stock: 3, inStock: true });
    engine.applyLiveStockToPdp(restocked);

    const primaryBuy = doc.querySelector(".pdp-cta-btn.yl-add-item");
    const stickyBuy = doc.querySelector(".pdp-sticky-add-btn.yl-add-item");
    assert(Boolean(primaryBuy), "restock replaces primary notify button with buy button");
    assert(Boolean(stickyBuy), "restock replaces sticky notify button with buy button");
    assert(!doc.querySelector(".pdp-express"), "restock removes .pdp-express");
    assert(
      !doc.querySelector(".pdp-details > .stock-badge.sold-out"),
      "restock removes static sold-out badge"
    );
    eq(
      primaryBuy.getAttribute("data-item-max-quantity"),
      "3",
      "restock sets data-item-max-quantity=3 on newly injected primary buy button"
    );
    eq(
      stickyBuy.getAttribute("data-item-max-quantity"),
      "3",
      "restock sets data-item-max-quantity=3 on newly injected sticky buy button"
    );
    eq(
      primaryBuy.getAttribute("data-item-quantity"),
      "3",
      "restock clamps stale data-item-quantity to cap=3 on newly injected primary buy button"
    );
    eq(
      stickyBuy.getAttribute("data-item-quantity"),
      "3",
      "restock clamps stale data-item-quantity to cap=3 on newly injected sticky buy button"
    );
    eq(doc.getElementById("pdpQty").getAttribute("max"), "3", "restock sets #pdpQty max=3");
    eq(doc.getElementById("pdpQty").value, "3", "restock clamps #pdpQty value to 3");
    assert(
      Boolean(doc.querySelector(".pdp-live-stock .stock-badge.low-stock")),
      "restock with stock=3 renders low-stock badge"
    );

    // Subsequent stock update to 25 (above cap 10) still finds newly injected primary button
    primaryBuy.setAttribute("data-item-quantity", "15");
    stickyBuy.setAttribute("data-item-quantity", "15");
    engine.applyLiveStockToPdp(fixtureProduct("cream-deodorant", { stock: 25, inStock: true }));
    eq(
      primaryBuy.getAttribute("data-item-max-quantity"),
      "25",
      "subsequent stock update sets data-item-max-quantity=25 on primary buy button"
    );
    eq(
      primaryBuy.getAttribute("data-item-quantity"),
      "10",
      "subsequent stock update clamps primary data-item-quantity to Math.min(25, 10)"
    );
    eq(
      stickyBuy.getAttribute("data-item-quantity"),
      "10",
      "subsequent stock update clamps sticky data-item-quantity to Math.min(25, 10)"
    );
    eq(doc.querySelector(".pdp-live-stock").innerHTML, "", "stock above threshold clears badge");
  }
);

// Per-size stock (stockByOption: true): displaces sold-out checked radio and clamps to selected size
withPdpEnv(
  {
    html: `
      <div class="pdp-details">
        <div class="pdp-variant-group">
          <input type="radio" name="sz" value="S" checked>
          <input type="radio" name="sz" value="M">
        </div>
        <div class="pdp-actions">
          <input id="pdpQty" type="number" value="5" max="10">
          <button id="pdpAddToCart" class="btn pdp-cta-btn yl-add-item" data-item-id="tank-top" data-item-quantity="5">Add</button>
        </div>
      </div>
      <div id="pdpStickyBar">
        <div class="pdp-sticky-variant-group">
          <input type="radio" name="ssz" value="S" checked>
          <input type="radio" name="ssz" value="M">
        </div>
        <button class="btn pdp-sticky-add-btn yl-add-item" data-item-id="tank-top" data-item-quantity="5">Add</button>
      </div>
    `
  },
  ({ doc, engine }) => {
    const tank = fixtureProduct("tank-top", {
      stock: 2,
      stockByOption: true,
      variants: {
        name: "Size",
        options: [
          { label: "S", priceDelta: 0, soldOut: true, stock: 0 },
          { label: "M", priceDelta: 0, soldOut: false, stock: 2 }
        ]
      }
    });
    engine.applyLiveStockToPdp(tank);

    const radioS = doc.querySelector('.pdp-variant-group input[value="S"]');
    const radioM = doc.querySelector('.pdp-variant-group input[value="M"]');
    assert(radioS.disabled === true, "per-size sold-out disables sold-out radio S");
    assert(radioM.checked === true, "per-size sold-out displaces checked radio to available M");
    eq(
      doc.getElementById("pdpAddToCart").getAttribute("data-item-max-quantity"),
      "2",
      "per-size stock sets max-quantity to selected size stock (2)"
    );
    eq(
      doc.getElementById("pdpAddToCart").getAttribute("data-item-quantity"),
      "2",
      "per-size stock clamps stale quantity to 2"
    );
  }
);

/* ========================================================================== */
/* 3. initPdpLiveStock: related cards i18n (ES/EN) + stockByOption listener   */
/* ========================================================================== */
withPdpEnv(
  {
    lang: "es",
    products: [
      fixtureProduct("tank-top", {
        stock: 4,
        stockByOption: true,
        variants: {
          name: "Size",
          options: [
            { label: "S", priceDelta: 0, stock: 3 },
            { label: "M", priceDelta: 0, stock: 1 }
          ]
        }
      }),
      fixtureProduct("cream-deodorant", { stock: 0 }),
      fixtureProduct("miracle-balm", { stock: 10 })
    ],
    html: `
      <div class="pdp-layout">
        <div class="pdp-details">
          <div class="pdp-variant-group">
            <input type="radio" name="sz" value="S" checked>
            <input type="radio" name="sz" value="M">
          </div>
          <div class="pdp-actions">
            <input id="pdpQty" type="number" value="1" max="10">
            <button id="pdpAddToCart" class="btn pdp-cta-btn yl-add-item" data-item-id="tank-top">Add</button>
          </div>
        </div>
        <div class="related-card" data-id="cream-deodorant"><div class="card-body"></div></div>
        <div class="related-card" data-id="miracle-balm"><div class="card-body"></div></div>
      </div>
    `
  },
  ({ doc, win, engine, calls, setLanguage }) => {
    engine.initPdpLiveStock();
    eq(calls.fetchLiveInventory.length, 1, "initPdpLiveStock calls fetchLiveInventory once");

    const soldOutCardBadge = doc.querySelector(
      '.related-card[data-id="cream-deodorant"] .stock-badge.sold-out'
    );
    assert(Boolean(soldOutCardBadge), "initPdpLiveStock injects sold-out badge on 0-stock related");
    eq(
      soldOutCardBadge.getAttribute("data-i18n"),
      "pdp.soldOut",
      "related card sold-out badge carries data-i18n=pdp.soldOut"
    );
    eq(
      soldOutCardBadge.textContent,
      ES_LOCALE.phrases["pdp.soldOut"],
      "related card sold-out badge renders Spanish pdp.soldOut"
    );
    assert(
      !doc.querySelector('.related-card[data-id="miracle-balm"] .stock-badge'),
      "initPdpLiveStock does not add badge to in-stock related card"
    );

    setLanguage("en");
    eq(
      soldOutCardBadge.textContent,
      EN_LOCALE.phrases["pdp.soldOut"],
      "related card sold-out badge switches back to English"
    );

    // Switching variant radio updates per-size stock cap via registered change listener
    const radioM = doc.querySelector('.pdp-variant-group input[value="M"]');
    radioM.checked = true;
    radioM.dispatchEvent(new win.Event("change", { bubbles: true }));
    eq(
      doc.getElementById("pdpAddToCart").getAttribute("data-item-max-quantity"),
      "1",
      "initPdpLiveStock size change listener updates max-quantity to M stock (1)"
    );
  }
);

/* ========================================================================== */
/* 4. syncPdpBundlesSection                                                   */
/* ========================================================================== */
withPdpEnv(
  {
    products: [
      fixtureProduct("frankincense-salve", { stock: 10 }),
      fixtureProduct("hand-scrub", { stock: 10 }),
      fixtureProduct("bug-spray", { stock: 10 }),
      fixtureProduct("lavender-soak", { stock: 0 })
    ],
    bundles: [
      fixtureBundle("starter-self-care-set", { discountPercent: 15 }),
      fixtureBundle("discovery-flight", { discountPercent: 20 })
    ],
    shop: { customBox: { discountPercent: 10 } },
    html: `
      <a class="pdp-bundle-jump"><span></span></a>
      <section id="pdpBundlesSection">
        <div class="bundle-card" data-bundle-id="starter-self-care-set"></div>
        <div class="bundle-card" data-bundle-id="discovery-flight"></div>
        <div class="pdp-custom-box-card" data-custom-box-product="frankincense-salve"></div>
      </section>
    `
  },
  ({ doc, engine, calls }) => {
    const salve = fixtureProduct("frankincense-salve", { stock: 10 });
    engine.syncPdpBundlesSection(salve);

    const starterCard = doc.querySelector('[data-bundle-id="starter-self-care-set"]');
    const discoveryCard = doc.querySelector('[data-bundle-id="discovery-flight"]');
    const boxCard = doc.querySelector(".pdp-custom-box-card");
    const section = doc.getElementById("pdpBundlesSection");
    const jumpSpan = doc.querySelector(".pdp-bundle-jump span");

    assert(starterCard.hidden === false, "syncPdpBundlesSection keeps available bundle visible");
    assert(discoveryCard.hidden === true, "syncPdpBundlesSection hides bundle with sold-out item");
    assert(boxCard.hidden === false, "syncPdpBundlesSection keeps custom box visible");
    assert(section.hidden === false, "syncPdpBundlesSection keeps section visible");
    eq(
      calls.syncBundleCardOptions,
      ["starter-self-care-set"],
      "syncPdpBundlesSection syncs visible bundle options"
    );
    eq(
      jumpSpan.getAttribute("data-i18n-tpl"),
      "tpl.pdpJumpUpToOneOrBox",
      "syncPdpBundlesSection picks tpl.pdpJumpUpToOneOrBox for 1 bundle (15%) + box (10%)"
    );
    eq(
      jumpSpan.textContent,
      "Save up to 15% in a gift set or a custom box",
      "syncPdpBundlesSection formats jump banner text"
    );

    // When product itself sells out and no bundles are available, hide entire section + jump
    const soldOutSalve = fixtureProduct("frankincense-salve", { stock: 0 });
    global.window.YL_PRODUCTS.products[0].stock = 0;
    engine.syncPdpBundlesSection(soldOutSalve);
    assert(section.hidden === true, "syncPdpBundlesSection hides section when nothing available");
    assert(
      doc.querySelector(".pdp-bundle-jump").hidden === true,
      "syncPdpBundlesSection hides jump link when nothing available"
    );
  }
);

/* ========================================================================== */
/* 5. initPdpRitualSection                                                    */
/* ========================================================================== */
withPdpEnv(
  {
    bodyClass: "pdp-page",
    products: [
      fixtureProduct("frankincense-salve", { stock: 10, price: 20 }),
      fixtureProduct("backroad-soak", { stock: 10, price: 10 }),
      fixtureProduct("cream-deodorant", { stock: 0, price: 15 })
    ],
    shop: { freeShippingThreshold: 30 },
    html: `
      <section id="pdpRitualSection">
        <div class="pdp-ritual-item" data-product-id="frankincense-salve">
          <input type="checkbox" class="pdp-ritual-checkbox" checked disabled data-price="20.00">
          <span class="pdp-ritual-item-price">$20</span>
          <fieldset class="pdp-ritual-variant-group">
            <input type="radio" class="pdp-ritual-variant-radio" name="r1" value="2 oz" checked>
            <input type="radio" class="pdp-ritual-variant-radio" name="r1" value="1 oz">
          </fieldset>
        </div>
        <span class="pdp-ritual-plus">+</span>
        <div class="pdp-ritual-item" data-product-id="backroad-soak">
          <input type="checkbox" class="pdp-ritual-checkbox" checked data-price="10.00">
          <span class="pdp-ritual-item-price">$10</span>
          <fieldset class="pdp-ritual-variant-group">
            <input type="radio" class="pdp-ritual-variant-radio" name="r2" value="10 oz" checked>
            <input type="radio" class="pdp-ritual-variant-radio" name="r2" value="24 oz">
          </fieldset>
        </div>
        <span class="pdp-ritual-plus">+</span>
        <div class="pdp-ritual-item" data-product-id="cream-deodorant">
          <input type="checkbox" class="pdp-ritual-checkbox" checked data-price="15.00">
          <span class="pdp-ritual-item-price">$15</span>
        </div>
        <span id="pdpRitualTotalPrice"></span>
        <span id="pdpRitualShippingBadge" hidden>Free shipping</span>
        <button id="pdpRitualAddBtn" type="button"></button>
      </section>
    `
  },
  ({ doc, win, engine, calls, setLanguage }) => {
    engine.initPdpRitualSection();

    assert(
      !doc.querySelector('[data-product-id="cream-deodorant"]'),
      "initPdpRitualSection removes sold-out partner item"
    );
    eq(
      doc.getElementById("pdpRitualTotalPrice").textContent,
      "$30",
      "initPdpRitualSection totals remaining in-stock items ($20 + $10)"
    );
    assert(
      doc.getElementById("pdpRitualShippingBadge").hidden === false,
      "initPdpRitualSection reveals free shipping badge at $30 threshold"
    );
    assert(
      doc.getElementById("pdpRitualAddBtn").textContent.includes("Add All to Cart"),
      "initPdpRitualSection renders Add All to Cart label"
    );

    // Switching soak variant to 24 oz (+$8) updates total to $38
    const radio24 = doc.querySelector('input[name="r2"][value="24 oz"]');
    radio24.checked = true;
    radio24.dispatchEvent(new win.Event("change", { bubbles: true }));
    eq(
      doc.getElementById("pdpRitualTotalPrice").textContent,
      "$38",
      "initPdpRitualSection updates total after variant radio change"
    );

    // Language switch updates CTA label to Spanish
    setLanguage("es");
    assert(
      doc
        .getElementById("pdpRitualAddBtn")
        .textContent.includes(ES_LOCALE.phrases["pdp.addAllToCart"]),
      "initPdpRitualSection re-renders CTA label in Spanish on yl-language-changed"
    );

    // Clicking Add sends base price + variantDelta without double-applying delta
    doc.getElementById("pdpRitualAddBtn").click();
    eq(calls.cartAddItems.length, 1, "initPdpRitualSection calls YLCart.addItems");
    eq(calls.cartAddItems[0].length, 2, "initPdpRitualSection adds both checked items");
    eq(calls.cartAddItems[0][1].price, 10, "ritual line keeps base price (10)");
    eq(calls.cartAddItems[0][1].variantDelta, 8, "ritual line records variantDelta (8)");
    eq(calls.cartAddItems[0][1].variantLabel, "24 oz", "ritual line records selected variantLabel");

    // Unchecking partner drops to 1 item -> pdp.addItemToCart + hides shipping badge
    setLanguage("en");
    const partnerCb = doc.querySelector('[data-product-id="backroad-soak"] .pdp-ritual-checkbox');
    partnerCb.checked = false;
    partnerCb.dispatchEvent(new win.Event("change", { bubbles: true }));
    assert(
      doc.getElementById("pdpRitualAddBtn").textContent.includes("Add Item to Cart"),
      "initPdpRitualSection switches CTA to Add Item to Cart when 1 item checked"
    );
    assert(
      doc.getElementById("pdpRitualShippingBadge").hidden === true,
      "initPdpRitualSection hides shipping badge below threshold"
    );
  }
);

/* ========================================================================== */
/* 6. initPdpStickyBar                                                        */
/* ========================================================================== */
withPdpEnv(
  {
    width: 375,
    height: 667,
    html: `
      <div class="pdp-details">
        <span id="pdpVariantCurrent"></span>
        <div class="pdp-price">$20</div>
        <div class="pdp-variant-group" data-base-price="20">
          <input type="radio" name="main-sz" value="2 oz" data-delta="0" checked>
          <input type="radio" name="main-sz" value="1 oz" data-delta="-6">
        </div>
        <div class="pdp-actions">
          <button id="pdpAddToCart" class="btn pdp-cta-btn yl-add-item" data-item-id="frankincense-salve">Add</button>
        </div>
      </div>
      <div id="pdpStickyBar" aria-hidden="true">
        <span class="pdp-sticky-price">$20</span>
        <span class="pdp-sticky-variant-value">2 oz</span>
        <button type="button" class="pdp-sticky-variant-trigger" aria-expanded="false">Size</button>
        <div class="pdp-sticky-variant-sheet" hidden>
          <button type="button" class="pdp-sticky-variant-sheet-close">Close</button>
          <div class="pdp-sticky-variant-group" data-base-price="20">
            <input type="radio" name="sticky-sz" value="2 oz" data-delta="0" checked>
            <input type="radio" name="sticky-sz" value="1 oz" data-delta="-6">
          </div>
        </div>
        <button class="btn pdp-sticky-add-btn yl-add-item" data-item-id="frankincense-salve">Add</button>
      </div>
    `
  },
  ({ doc, win, engine, observers }) => {
    const stickyBar = doc.getElementById("pdpStickyBar");
    Object.defineProperty(stickyBar, "offsetHeight", { value: 76, configurable: true });

    engine.initPdpStickyBar();
    eq(
      doc.getElementById("pdpVariantCurrent").textContent,
      ": 2 oz",
      "initPdpStickyBar initializes #pdpVariantCurrent"
    );
    assert(observers.length >= 1, "initPdpStickyBar creates an IntersectionObserver");

    const addBtn = doc.getElementById("pdpAddToCart");
    observers[0].trigger([
      {
        target: addBtn,
        isIntersecting: false,
        intersectionRatio: 0,
        boundingClientRect: { top: -40 }
      }
    ]);
    assert(
      stickyBar.classList.contains("is-visible"),
      "initPdpStickyBar shows sticky bar when primary CTA scrolled above header on mobile"
    );
    eq(stickyBar.getAttribute("aria-hidden"), "false", "visible sticky bar sets aria-hidden=false");
    eq(doc.body.style.paddingBottom, "88px", "visible sticky bar reserves measured height + 12px");
    eq(
      doc.documentElement.style.getPropertyValue("--pdp-sticky-h"),
      "76px",
      "visible sticky bar sets --pdp-sticky-h CSS variable"
    );

    // Open variant sheet via trigger, then select 1 oz radio
    const trigger = doc.querySelector(".pdp-sticky-variant-trigger");
    const sheet = doc.querySelector(".pdp-sticky-variant-sheet");
    trigger.click();
    assert(sheet.hidden === false, "sticky variant trigger opens sheet");
    eq(trigger.getAttribute("aria-expanded"), "true", "trigger sets aria-expanded=true");

    const sticky1oz = doc.querySelector('.pdp-sticky-variant-group input[value="1 oz"]');
    sticky1oz.checked = true;
    sticky1oz.dispatchEvent(new win.Event("change", { bubbles: true }));
    eq(
      doc.querySelector(".pdp-sticky-price").textContent,
      "$14",
      "sticky variant change updates sticky price to $14"
    );
    eq(
      doc.querySelector(".pdp-details .pdp-price").textContent,
      "$14",
      "sticky variant change updates main price to $14"
    );
    assert(
      doc.querySelector('.pdp-variant-group input[value="1 oz"]').checked === true,
      "sticky variant change syncs main radio group"
    );

    // Escape closes sheet
    sheet.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert(sheet.hidden === true, "Escape key closes sticky variant sheet");

    // Scrolling CTA back into view hides sticky bar and clears reserve
    observers[0].trigger([
      {
        target: addBtn,
        isIntersecting: true,
        intersectionRatio: 0.9,
        boundingClientRect: { top: 120 }
      }
    ]);
    assert(!stickyBar.classList.contains("is-visible"), "CTA back in view hides sticky bar");
    eq(doc.body.style.paddingBottom, "", "hidden sticky bar clears body paddingBottom");
  }
);

withPdpEnv(
  {
    width: 390,
    height: 844,
    html: `
      <div class="pdp-details">
        <div class="pdp-actions">
          <button id="pdpAddToCart" class="btn pdp-cta-btn yl-add-item" data-item-id="frankincense-salve">Add</button>
        </div>
      </div>
      <div id="pdpStickyBar" aria-hidden="true">
        <button class="btn pdp-sticky-add-btn yl-add-item" data-item-id="frankincense-salve">Add</button>
      </div>
    `
  },
  ({ doc, win, engine, observers }) => {
    const stickyBar = doc.getElementById("pdpStickyBar");
    Object.defineProperty(stickyBar, "offsetHeight", { value: 64, configurable: true });
    const ensureCalls = [];
    win.YL_ENSURE_CSS = (href, cb) => {
      ensureCalls.push({ href, cb });
    };

    engine.initPdpStickyBar();
    const addBtn = doc.getElementById("pdpAddToCart");

    // Desktop width never loads pdp-sticky-bar.css
    win.innerWidth = 1280;
    observers[0].trigger([
      {
        target: addBtn,
        isIntersecting: false,
        intersectionRatio: 0,
        boundingClientRect: { top: -40 }
      }
    ]);
    eq(ensureCalls.length, 0, "desktop viewport never calls YL_ENSURE_CSS for pdp-sticky-bar.css");
    assert(!stickyBar.classList.contains("is-visible"), "desktop keeps sticky bar hidden");

    // Mobile scroll defers .is-visible and reserve until YL_ENSURE_CSS callback runs
    win.innerWidth = 390;
    observers[0].trigger([
      {
        target: addBtn,
        isIntersecting: false,
        intersectionRatio: 0,
        boundingClientRect: { top: -40 }
      }
    ]);
    eq(ensureCalls.length, 1, "mobile scroll calls YL_ENSURE_CSS once");
    eq(
      ensureCalls[0].href,
      "/assets/css/pdp-sticky-bar.css",
      "mobile scroll requests /assets/css/pdp-sticky-bar.css"
    );
    assert(
      !stickyBar.classList.contains("is-visible"),
      "sticky bar stays hidden until YL_ENSURE_CSS callback fires"
    );
    eq(
      doc.documentElement.style.getPropertyValue("--pdp-sticky-h"),
      "",
      "--pdp-sticky-h stays unset until YL_ENSURE_CSS callback fires"
    );

    // If shopper scrolls back up before CSS finishes loading, callback does not reveal bar
    observers[0].trigger([
      {
        target: addBtn,
        isIntersecting: true,
        intersectionRatio: 0.9,
        boundingClientRect: { top: 120 }
      }
    ]);
    ensureCalls[0].cb();
    assert(
      !stickyBar.classList.contains("is-visible"),
      "stale YL_ENSURE_CSS callback does not reveal sticky bar after scrolling back up"
    );

    // Scrolling past CTA again reveals bar once YL_ENSURE_CSS callback fires
    observers[0].trigger([
      {
        target: addBtn,
        isIntersecting: false,
        intersectionRatio: 0,
        boundingClientRect: { top: -40 }
      }
    ]);
    eq(ensureCalls.length, 2, "second mobile scroll invokes YL_ENSURE_CSS");
    ensureCalls[1].cb();
    assert(
      stickyBar.classList.contains("is-visible"),
      "sticky bar becomes visible after YL_ENSURE_CSS callback fires"
    );
    eq(
      doc.documentElement.style.getPropertyValue("--pdp-sticky-h"),
      "64px",
      "--pdp-sticky-h is measured after YL_ENSURE_CSS callback fires"
    );
  }
);

/* ========================================================================== */
/* 7. matchVariantOption                                                      */
/* ========================================================================== */
withPdpEnv({}, ({ doc, engine }) => {
  const pill = doc.createElement("span");
  pill.setAttribute("data-variant-value", "Large");
  const disabledOpt = { value: "XL", disabled: true };
  const labelOpt = { label: "2 oz" };
  const valueOpt = { value: "1 oz" };

  eq(
    engine.matchVariantOption([valueOpt, labelOpt, disabledOpt, pill], "  2 OZ "),
    labelOpt,
    "matchVariantOption matches label case-insensitively and trimmed"
  );
  eq(
    engine.matchVariantOption([valueOpt, labelOpt, disabledOpt, pill], "1 oz"),
    valueOpt,
    "matchVariantOption matches value"
  );
  eq(
    engine.matchVariantOption([valueOpt, labelOpt, disabledOpt, pill], "large"),
    pill,
    "matchVariantOption matches data-variant-value attribute"
  );
  eq(
    engine.matchVariantOption([valueOpt, labelOpt, disabledOpt, pill], "xl"),
    null,
    "matchVariantOption skips disabled options"
  );
  eq(
    engine.matchVariantOption(null, "1 oz"),
    null,
    "matchVariantOption returns null for non-array"
  );
  eq(
    engine.matchVariantOption([valueOpt], "   "),
    null,
    "matchVariantOption returns null for blank"
  );
});

/* ========================================================================== */
/* 8. syncPdpVariantUrl                                                       */
/* ========================================================================== */
withPdpEnv(
  {
    url: "https://yallternativeliving.com/products/frankincense-salve.html?utm_source=test#reviews"
  },
  ({ win, engine }) => {
    engine.syncPdpVariantUrl("1 oz");
    assert(
      win.location.search.includes("utm_source=test") &&
        win.location.search.includes("variant=1+oz"),
      "syncPdpVariantUrl sets variant param while preserving existing query params"
    );
    eq(win.location.hash, "#reviews", "syncPdpVariantUrl preserves URL hash");

    // No-op when value unchanged
    let replaceCalls = 0;
    const origReplace = win.history.replaceState.bind(win.history);
    win.history.replaceState = (...args) => {
      replaceCalls++;
      return origReplace(...args);
    };
    engine.syncPdpVariantUrl("1 oz");
    eq(replaceCalls, 0, "syncPdpVariantUrl no-ops when variant param already matches");
    engine.syncPdpVariantUrl("");
    eq(replaceCalls, 0, "syncPdpVariantUrl no-ops on empty value");
  }
);

/* ========================================================================== */
/* 9. initPdpVariantDeepLink                                                  */
/* ========================================================================== */
withPdpEnv(
  {
    url: "https://yallternativeliving.com/products/frankincense-salve.html?variant=1%20oz",
    html: `
      <div class="pdp-details">
        <span id="pdpVariantCurrent"></span>
        <div class="pdp-price-row">
          <div class="pdp-price">$<span class="pdp-price-value">20</span></div>
          <span class="alt-points-badge"></span>
        </div>
        <div class="pdp-variant-group" data-base-price="20">
          <input type="radio" name="sz" value="2 oz" data-delta="0" checked>
          <input type="radio" name="sz" value="1 oz" data-delta="-6">
        </div>
        <div class="pdp-actions">
          <button id="pdpAddToCart" class="btn pdp-cta-btn yl-add-item" data-item-id="frankincense-salve">Add</button>
        </div>
      </div>
    `
  },
  ({ doc, win, engine }) => {
    const matched = engine.initPdpVariantDeepLink();
    assert(matched === true, "initPdpVariantDeepLink returns true on radio match");
    assert(
      doc.querySelector('input[value="1 oz"]').checked === true,
      "initPdpVariantDeepLink checks matched radio"
    );
    eq(
      doc.querySelector(".pdp-price-value").textContent,
      "14",
      "initPdpVariantDeepLink updates .pdp-price-value to 14"
    );
    eq(
      doc.getElementById("pdpAddToCart").getAttribute("data-item-custom1-value"),
      "1 oz",
      "initPdpVariantDeepLink updates CTA data-item-custom1-value"
    );
    eq(
      doc.querySelector(".alt-points-badge").textContent,
      "★ Earn 14 Alt-Points",
      "initPdpVariantDeepLink updates loyalty points badge"
    );

    // Since #pdpStickyBar is absent, radio change listener updates DOM & URL
    const radio2oz = doc.querySelector('input[value="2 oz"]');
    radio2oz.checked = true;
    radio2oz.dispatchEvent(new win.Event("change", { bubbles: true }));
    eq(
      doc.querySelector(".pdp-price-value").textContent,
      "20",
      "fallback radio change listener updates price when #pdpStickyBar is absent"
    );
    assert(
      win.location.search.includes("variant=2+oz"),
      "fallback radio change listener syncs ?variant= URL"
    );
  }
);

// Deep-link via <select> and [data-variant-value] button
withPdpEnv(
  {
    url: "https://yallternativeliving.com/products/backroad-soak.html?variant=24%20oz",
    html: `
      <div class="pdp-details">
        <div class="pdp-price">$10</div>
        <select class="variant-select" data-base-price="10">
          <option value="10 oz" data-delta="0">10 oz</option>
          <option value="24 oz" data-delta="8">24 oz</option>
        </select>
        <div class="pdp-actions">
          <button id="pdpAddToCart" class="btn pdp-cta-btn yl-add-item" data-item-id="backroad-soak">Add</button>
        </div>
      </div>
    `
  },
  ({ doc, engine }) => {
    assert(engine.initPdpVariantDeepLink() === true, "initPdpVariantDeepLink matches <select>");
    eq(doc.querySelector(".variant-select").value, "24 oz", "select deep-link selects 24 oz");
    eq(doc.querySelector(".pdp-price").textContent, "$18", "select deep-link updates price to $18");
  }
);

withPdpEnv(
  {
    url: "https://yallternativeliving.com/products/gift-card.html?variant=$50",
    html: `
      <div class="pdp-details">
        <span role="button" data-variant-value="$25">$25</span>
        <span role="button" data-variant-value="$50">$50</span>
      </div>
    `
  },
  ({ doc, engine }) => {
    let clicked = false;
    doc.querySelector('[data-variant-value="$50"]').addEventListener("click", () => {
      clicked = true;
    });
    assert(
      engine.initPdpVariantDeepLink() === true,
      "initPdpVariantDeepLink matches [data-variant-value] button"
    );
    assert(clicked === true, "initPdpVariantDeepLink clicks matched variant button");
  }
);

/* ========================================================================== */
/* 10. initPdpPage                                                            */
/* ========================================================================== */
withPdpEnv(
  {
    html: `
      <div class="pdp-layout">
        <div class="pdp-gallery" data-product-id="frankincense-salve" data-images="assets/img/frankincense-salve.jpg|assets/img/frankincense-salve-alt1.jpg">
          <button id="pdpGalleryOpen" type="button">
            <picture><img id="pdpMainImage" src="/assets/img/frankincense-salve.jpg" alt="Salve"></picture>
          </button>
          <div class="pdp-thumbs">
            <button type="button" class="pdp-thumb is-active" data-idx="0" data-image="assets/img/frankincense-salve.jpg" aria-pressed="true"></button>
            <button type="button" class="pdp-thumb" data-idx="1" data-image="assets/img/frankincense-salve-alt1.jpg" aria-pressed="false"></button>
          </div>
        </div>
        <div class="pdp-details">
          <div class="pdp-price-row">
            <div class="pdp-price">$20</div>
            <span class="alt-points-badge"></span>
          </div>
          <a class="pdp-size-guide-link" href="#fitGuide">Size &amp; fit guide</a>
          <details id="fitGuide"><summary>Fit Guide</summary><p>Notes</p></details>
          <div class="pdp-actions">
            <button type="button" class="pdp-qty-btn" data-qty-step="-1">-</button>
            <input id="pdpQty" type="number" value="1" max="3">
            <button type="button" class="pdp-qty-btn" data-qty-step="1">+</button>
            <button id="pdpAddToCart" class="btn pdp-cta-btn yl-add-item" data-item-id="frankincense-salve" data-item-price="20.00" data-item-quantity="1">Add</button>
            <button id="pdpBuyNow" class="btn yl-buy-now" data-item-id="frankincense-salve" data-item-quantity="1">Buy</button>
          </div>
          <div id="pdpDispatch"></div>
        </div>
      </div>
      <div id="pdpStickyBar">
        <button class="btn pdp-sticky-add-btn yl-add-item" data-item-id="frankincense-salve" data-item-quantity="1">Add</button>
      </div>
    `
  },
  ({ doc, win, engine, calls }) => {
    engine.initPdpPage();

    assert(calls.syncWishButtons.length >= 1, "initPdpPage syncs wishlist buttons on load");
    eq(
      doc.querySelector(".alt-points-badge").textContent,
      "★ Earn 20 Alt-Points",
      "initPdpPage initializes loyalty points badge"
    );
    assert(
      doc.getElementById("pdpDispatch").innerHTML.includes("Ships frankincense-salve"),
      "initPdpPage populates #pdpDispatch"
    );

    // Quantity stepper increments and clamps to max=3 across add/sticky/buyNow
    const plusBtn = doc.querySelector('.pdp-qty-btn[data-qty-step="1"]');
    plusBtn.click();
    plusBtn.click();
    plusBtn.click(); // 1 -> 2 -> 3 -> clamped at 3
    eq(doc.getElementById("pdpQty").value, "3", "qty stepper clamps at max=3");
    eq(
      doc.getElementById("pdpAddToCart").getAttribute("data-item-quantity"),
      "3",
      "qty stepper syncs #pdpAddToCart data-item-quantity"
    );
    eq(
      doc.querySelector(".pdp-sticky-add-btn.yl-add-item").getAttribute("data-item-quantity"),
      "3",
      "qty stepper syncs sticky add data-item-quantity"
    );
    eq(
      doc.getElementById("pdpBuyNow").getAttribute("data-item-quantity"),
      "3",
      "qty stepper syncs #pdpBuyNow data-item-quantity"
    );
    eq(
      doc.querySelector(".alt-points-badge").textContent,
      "★ Earn 60 Alt-Points",
      "qty stepper updates loyalty points badge for qty=3"
    );

    // Size guide anchor opens <details>
    const fitGuide = doc.getElementById("fitGuide");
    assert(!fitGuide.open, "fitGuide starts closed");
    doc.querySelector(".pdp-size-guide-link").click();
    assert(fitGuide.open === true, "clicking .pdp-size-guide-link opens <details>");

    // Gallery thumbnail click & keyboard ArrowRight swap image and active states
    const thumbs = doc.querySelectorAll(".pdp-thumb");
    thumbs[1].click();
    assert(thumbs[1].classList.contains("is-active"), "thumb click activates clicked thumb");
    eq(thumbs[1].getAttribute("aria-pressed"), "true", "thumb click sets aria-pressed=true");
    assert(
      doc
        .getElementById("pdpMainImage")
        .getAttribute("src")
        .includes("frankincense-salve-alt1.jpg"),
      "thumb click swaps #pdpMainImage src"
    );

    thumbs[1].dispatchEvent(new win.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    assert(thumbs[0].classList.contains("is-active"), "ArrowLeft steps gallery back to thumb 0");

    // Lightbox open button
    doc.getElementById("pdpGalleryOpen").click();
    eq(calls.openLightbox.length, 1, "clicking #pdpGalleryOpen opens lightbox");
    eq(
      calls.openLightbox[0].productId,
      "frankincense-salve",
      "lightbox receives gallery productId"
    );
  }
);

/* ============================================================================
 * 11. Unit pricing helper (product-card-utils.js) & PDP #pdpUnitPrice sync
 * ============================================================================ */
(() => {
  const cardUtils = require("../assets/js/product-card-utils.js");
  assert(
    typeof cardUtils.getUnitPricing === "function",
    "product-card-utils exports getUnitPricing"
  );

  // 1. Ounce & soak pack parsing, rounding, and savings math across all 6 multi-size consumables
  const salveOpts = [
    { label: "2 oz", priceDelta: 0 },
    { label: "1 oz", priceDelta: -6 }
  ];
  const salve2 = cardUtils.getUnitPricing("2 oz", 20, salveOpts, 20);
  eq(salve2.count, 2, "frankincense-salve 2 oz count");
  eq(salve2.unit, "oz", "frankincense-salve 2 oz unit");
  eq(salve2.perUnit.toFixed(2), "10.00", "frankincense-salve 2 oz perUnit");
  eq(salve2.savingsPct, 29, "frankincense-salve 2 oz saves 29% vs 1 oz");
  const salve1 = cardUtils.getUnitPricing("1 oz", 14, salveOpts, 20);
  eq(salve1.perUnit.toFixed(2), "14.00", "frankincense-salve 1 oz perUnit");
  eq(salve1.savingsPct, 0, "frankincense-salve 1 oz baseline has 0% savings");

  const sheaOpts = [
    { label: "4 oz", priceDelta: 0 },
    { label: "8 oz", priceDelta: 5 }
  ];
  const shea8 = cardUtils.getUnitPricing("8 oz", 23, sheaOpts, 18);
  eq(shea8.perUnit.toFixed(2), "2.88", "shea-butter 8 oz rounds $2.875 to $2.88/oz");
  eq(shea8.savingsPct, 36, "shea-butter 8 oz saves 36% vs 4 oz");

  const soakOpts = [
    { label: "10 oz", priceDelta: 0 },
    { label: "24 oz", priceDelta: 8 }
  ];
  const soak24 = cardUtils.getUnitPricing("24 oz", 18, soakOpts, 10);
  eq(soak24.perUnit.toFixed(2), "0.75", "epsom soak 24 oz is $0.75/oz");
  eq(soak24.savingsPct, 25, "epsom soak 24 oz saves 25% vs 10 oz");

  const sprayOpts = [
    { label: "2 oz", priceDelta: 0 },
    { label: "4 oz", priceDelta: 8 }
  ];
  const spray4 = cardUtils.getUnitPricing("4 oz", 22, sprayOpts, 14);
  eq(spray4.perUnit.toFixed(2), "5.50", "cleansing-spray 4 oz is $5.50/oz");
  eq(spray4.savingsPct, 21, "cleansing-spray 4 oz saves 21% vs 2 oz");

  const teaOpts = [
    { label: "Single Soak", priceDelta: 0 },
    { label: "3-Pack", priceDelta: 12 }
  ];
  const tea1 = cardUtils.getUnitPricing("Single Soak", 12, teaOpts, 12);
  eq(tea1.count, 1, "bath-tea Single Soak count=1");
  eq(tea1.unit, "soak", "bath-tea Single Soak unit=soak");
  eq(tea1.perUnit.toFixed(2), "12.00", "bath-tea Single Soak is $12.00/soak");
  eq(tea1.savingsPct, 0, "bath-tea Single Soak baseline has 0% savings");
  const tea3 = cardUtils.getUnitPricing("3-Pack", 24, teaOpts, 12);
  eq(tea3.count, 3, "bath-tea 3-Pack count=3");
  eq(tea3.unit, "soak", "bath-tea 3-Pack unit=soak");
  eq(tea3.perUnit.toFixed(2), "8.00", "bath-tea 3-Pack is $8.00/soak");
  eq(tea3.savingsPct, 33, "bath-tea 3-Pack saves 33% vs Single Soak");

  // Non-soak N-Pack must NOT print "per soak" / "por baño"
  const nonSoakPackOpts = [
    { label: "Single", priceDelta: 0 },
    { label: "2-Pack", priceDelta: 8 }
  ];
  const nonSoak2 = cardUtils.getUnitPricing("2-Pack", 18, nonSoakPackOpts, 10);
  eq(nonSoak2.count, 2, "non-soak 2-Pack count=2");
  eq(nonSoak2.unit, "each", "non-soak 2-Pack unit=each (not soak)");
  eq(nonSoak2.perUnit.toFixed(2), "9.00", "non-soak 2-Pack is $9.00 each");
  const nonSoakStandalone = cardUtils.getUnitPricing("2-Pack", 18);
  eq(nonSoakStandalone.unit, "each", "standalone 2-Pack without soak context uses unit=each");

  // 2. Sold-out smaller size must NOT act as savings baseline
  const soldOutBaseOpts = [
    { label: "1 oz", priceDelta: -6, soldOut: true },
    { label: "2 oz", priceDelta: 0 }
  ];
  const salve2NoBase = cardUtils.getUnitPricing("2 oz", 20, soldOutBaseOpts, 20);
  eq(salve2NoBase.savingsPct, 0, "sold-out 1 oz option is excluded as savings baseline for 2 oz");

  // 3. Non-consumables and invalid inputs return null
  [
    "S",
    "M",
    "L",
    "XL",
    "1X",
    "Seduction",
    "Black Lava & Pink Himalayan Salt",
    "Preset $10",
    ""
  ].forEach((lbl) => {
    eq(cardUtils.getUnitPricing(lbl, 20), null, `non-consumable "${lbl}" returns null`);
  });
  eq(cardUtils.getUnitPricing("2 oz", 0), null, "zero price returns null");
  eq(cardUtils.getUnitPricing("2 oz", -5), null, "negative price returns null");

  // 4. updatePdpVariantDom updates #pdpUnitPrice on variant change (EN and ES)
  withPdpEnv(
    {
      lang: "en",
      html: `
        <div class="pdp-details">
          <div class="pdp-price-row">
            <span class="price pdp-price">$<span class="pdp-price-value">20</span></span>
            <span class="pdp-unit-price" id="pdpUnitPrice">$10.00 per oz</span>
          </div>
          <fieldset class="pdp-variant-group" data-base-price="20">
            <input type="radio" name="pdpVariant" value="2 oz" data-delta="0" checked>
            <input type="radio" name="pdpVariant" value="1 oz" data-delta="-6">
          </fieldset>
        </div>`
    },
    ({ doc, win, engine }) => {
      engine.initPdpVariantDeepLink();
      const radio1oz = doc.querySelector('input[value="1 oz"]');
      radio1oz.checked = true;
      radio1oz.dispatchEvent(new win.Event("change", { bubbles: true }));
      const unitEl = doc.getElementById("pdpUnitPrice");
      eq(
        unitEl.textContent,
        "$14.00 per oz",
        "EN variant change updates #pdpUnitPrice to $14.00 per oz"
      );
      eq(
        unitEl.getAttribute("data-i18n-tpl"),
        "tpl.unitPricePerOz",
        "EN variant change sets data-i18n-tpl=tpl.unitPricePerOz"
      );
      eq(unitEl.hidden, false, "#pdpUnitPrice remains visible for consumable variant");
    }
  );

  withPdpEnv(
    {
      lang: "es",
      html: `
        <div class="pdp-details">
          <div class="pdp-price-row">
            <span class="price pdp-price">$<span class="pdp-price-value">12</span></span>
            <span class="pdp-unit-price" id="pdpUnitPrice">$12.00 por baño</span>
          </div>
          <fieldset class="pdp-variant-group" data-base-price="12">
            <input type="radio" name="pdpVariant" value="Single Soak" data-delta="0" checked>
            <input type="radio" name="pdpVariant" value="3-Pack" data-delta="12">
          </fieldset>
        </div>`
    },
    ({ doc, win, engine }) => {
      engine.initPdpVariantDeepLink();
      const radio3pk = doc.querySelector('input[value="3-Pack"]');
      radio3pk.checked = true;
      radio3pk.dispatchEvent(new win.Event("change", { bubbles: true }));
      const unitEl = doc.getElementById("pdpUnitPrice");
      eq(
        unitEl.textContent,
        "$8.00 por baño",
        "ES variant change updates #pdpUnitPrice to $8.00 por baño"
      );
      eq(
        unitEl.getAttribute("data-i18n-tpl"),
        "tpl.unitPricePerSoak",
        "ES variant change sets data-i18n-tpl=tpl.unitPricePerSoak"
      );
    }
  );

  // 5. updatePdpVariantDom updates #pdpUsageDuration when variants carry data-usage-duration
  withPdpEnv(
    {
      lang: "en",
      html: `
        <div class="pdp-details">
          <div class="pdp-price-row">
            <span class="price pdp-price">$<span class="pdp-price-value">20</span></span>
          </div>
          <fieldset class="pdp-variant-group" data-base-price="20">
            <input type="radio" name="pdpVariant" value="2 oz" data-delta="0" data-usage-duration="~45–60 daily uses · ~2 months" checked>
            <input type="radio" name="pdpVariant" value="1 oz" data-delta="-6" data-usage-duration="~20–30 daily uses · ~1 month">
          </fieldset>
          <p class="pdp-usage-duration-row">
            <span class="pdp-usage-duration" id="pdpUsageDuration" aria-live="polite">~45–60 daily uses · ~2 months</span>
          </p>
        </div>`
    },
    ({ doc, win, engine }) => {
      engine.initPdpVariantDeepLink();
      const usageEl = doc.getElementById("pdpUsageDuration");
      eq(
        usageEl.textContent,
        "~45–60 daily uses · ~2 months",
        "initial #pdpUsageDuration reflects default 2 oz variant"
      );
      const radio1oz = doc.querySelector('input[value="1 oz"]');
      radio1oz.checked = true;
      radio1oz.dispatchEvent(new win.Event("change", { bubbles: true }));
      eq(
        usageEl.textContent,
        "~20–30 daily uses · ~1 month",
        "switching to 1 oz updates #pdpUsageDuration synchronously"
      );
      const radio2oz = doc.querySelector('input[value="2 oz"]');
      radio2oz.checked = true;
      radio2oz.dispatchEvent(new win.Event("change", { bubbles: true }));
      eq(
        usageEl.textContent,
        "~45–60 daily uses · ~2 months",
        "switching back to 2 oz restores 2 oz #pdpUsageDuration"
      );
    }
  );

  // 6. Product-level #pdpUsageDuration is preserved when switching non-size (scent) variants
  withPdpEnv(
    {
      lang: "en",
      html: `
        <div class="pdp-details">
          <div class="pdp-price-row">
            <span class="price pdp-price">$<span class="pdp-price-value">19</span></span>
          </div>
          <fieldset class="pdp-variant-group" data-base-price="19">
            <input type="radio" name="pdpVariant" value="Seduction" data-delta="0" checked>
            <input type="radio" name="pdpVariant" value="Y'all Means All" data-delta="0">
          </fieldset>
          <p class="pdp-usage-duration-row">
            <span class="pdp-usage-duration" id="pdpUsageDuration" aria-live="polite">~60–90 applications · ~2–3 months</span>
          </p>
        </div>`
    },
    ({ doc, win, engine }) => {
      engine.initPdpVariantDeepLink();
      const radioAlt = doc.querySelector(`input[value="Y'all Means All"]`);
      radioAlt.checked = true;
      radioAlt.dispatchEvent(new win.Event("change", { bubbles: true }));
      eq(
        doc.getElementById("pdpUsageDuration").textContent,
        "~60–90 applications · ~2–3 months",
        "switching scent variant without data-usage-duration preserves product-level duration"
      );
    }
  );
})();

/* ==========================================================================
   11. Sold-out PDP scent-matched alternatives (ranking, live stock, siblings)
   ========================================================================== */
(function testSoldOutAlternatives() {
  const scentAlts = require("../assets/js/scent-alternatives.js");

  const soldOutDeo = {
    id: "fx-deo",
    name: "Fixture Cream Deodorant",
    category: "body",
    price: 15,
    stock: 0,
    inStock: true,
    image: "assets/img/fx-deo.jpg",
    scent: "Herbal & Woodsy",
    scentProfile: { top: "Bright Orange", heart: "Lavender, Tea Tree", base: "Cedarwood" }
  };
  const matchSameCatAndScent = {
    id: "fx-spray",
    name: "Fixture Bug Spray",
    category: "body",
    price: 12,
    stock: 10,
    inStock: true,
    image: "assets/img/fx-spray.jpg",
    scent: "Herbal & Woodsy",
    scentProfile: { top: "Lemongrass", heart: "Rosemary", base: "Tea Tree, Lavender" }
  };
  const matchScentBestseller = {
    id: "fx-salve",
    name: "Fixture Frankincense Salve",
    category: "salves",
    price: 20,
    stock: 5,
    inStock: true,
    bestseller: true,
    image: "assets/img/fx-salve.jpg",
    scent: "Herbal & Woodsy",
    scentProfile: { top: "Lavender", heart: "Tea Tree", base: "Frankincense" },
    variants: {
      name: "Size",
      options: [
        { label: "2 oz", priceDelta: 0 },
        { label: "1 oz", priceDelta: -6 }
      ]
    }
  };
  const matchScentSoak = {
    id: "fx-soak",
    name: "Fixture Backroad Soak",
    category: "soaks",
    price: 10,
    stock: 8,
    inStock: true,
    image: "assets/img/fx-soak.jpg",
    scent: "Herbal & Woodsy",
    scentProfile: { top: "Peppermint", heart: "Lavender", base: "Cedarwood" }
  };
  const excludedComingSoon = {
    id: "fx-soon",
    name: "Fixture Coming Soon",
    category: "body",
    price: 14,
    stock: 10,
    comingSoon: true,
    inStock: true,
    scent: "Herbal & Woodsy",
    scentProfile: { top: "Bright Orange", heart: "Lavender, Tea Tree", base: "Cedarwood" }
  };
  const excludedSoldOut = {
    id: "fx-zero",
    name: "Fixture Sold Out",
    category: "body",
    price: 14,
    stock: 0,
    inStock: true,
    scent: "Herbal & Woodsy"
  };

  const ranked = scentAlts.findInStockAlternatives(soldOutDeo, [
    soldOutDeo,
    excludedComingSoon,
    excludedSoldOut,
    matchScentSoak,
    matchScentBestseller,
    matchSameCatAndScent
  ]);
  eq(
    ranked.map((p) => p.id),
    ["fx-spray", "fx-salve", "fx-soak"],
    "ranks exact scent + category + note overlap first and excludes comingSoon/sold-out/self"
  );
  eq(
    scentAlts.formatPriceRange(matchScentBestseller),
    "$14\u2013$20",
    "formats multi-variant price range cleanly"
  );

  // Empty-match hiding when product lacks scent/scentProfile and has no buyable category peers
  const noScentOrphan = {
    id: "fx-orphan",
    name: "Fixture Orphan Item",
    category: "novelty",
    price: 10,
    stock: 0,
    inStock: true
  };
  eq(
    scentAlts.findInStockAlternatives(noScentOrphan, [noScentOrphan, matchSameCatAndScent]),
    [],
    "returns empty array when product lacks scent/scentProfile and has no buyable category match"
  );

  // Live zero-stock swap mounts #pdpAlternativesShelf; live restock removes it
  const liveProd = Object.assign({}, soldOutDeo, { stock: 0 });
  withPdpEnv(
    {
      products: [liveProd, matchSameCatAndScent, matchScentBestseller, matchScentSoak],
      html: `
        <div class="pdp-details">
          <div class="pdp-actions">
            <button type="button" id="pdpAddToCart" class="btn pdp-cta-btn yl-add-item" data-item-id="fx-deo">Add to Cart</button>
            <button type="button" id="pdpBuyNow" class="btn pdp-buy-now-btn" data-item-id="fx-deo">Buy Now</button>
          </div>
        </div>`
    },
    ({ doc, engine }) => {
      engine.applyLiveStockToPdp(liveProd);
      const shelf = doc.getElementById("pdpAlternativesShelf");
      assert(!!shelf, "live zero-stock mounts #pdpAlternativesShelf");
      const links = [...shelf.querySelectorAll("a.pdp-alt-row")].map((a) =>
        a.getAttribute("data-alt-id")
      );
      eq(
        links,
        ["fx-spray", "fx-salve", "fx-soak"],
        "mounted shelf renders ranked in-stock alternatives"
      );

      // Simulate live restock returning stock > 0
      liveProd.stock = 4;
      doc.querySelector(".pdp-actions").innerHTML =
        '<button type="button" class="btn pdp-cta-btn yl-notify-toggle" data-notify-for="fx-deo">Notify</button>';
      engine.applyLiveStockToPdp(liveProd);
      eq(
        doc.getElementById("pdpAlternativesShelf"),
        null,
        "live restock above zero removes #pdpAlternativesShelf"
      );
    }
  );

  // Variant sellout highlights in-stock sibling sizes first and clicking selects that radio
  const multiSize = {
    id: "fx-salve-multi",
    name: "Fixture Multi Salve",
    category: "salves",
    price: 20,
    stock: 4,
    inStock: true,
    scent: "Herbal & Woodsy",
    variants: {
      name: "Size",
      options: [
        { label: "1 oz", priceDelta: -6, soldOut: false },
        { label: "2 oz", priceDelta: 0, soldOut: true }
      ]
    }
  };
  withPdpEnv(
    {
      products: [multiSize, matchSameCatAndScent],
      html: `
        <div class="pdp-details">
          <fieldset class="pdp-variant-group">
            <input type="radio" name="pdpVariant" value="1 oz">
            <input type="radio" name="pdpVariant" value="2 oz" data-sold-out="true" checked>
          </fieldset>
          <div class="pdp-actions">
            <button type="button" id="pdpAddToCart" class="btn pdp-cta-btn yl-add-item" data-item-id="fx-salve-multi">Add to Cart</button>
          </div>
        </div>`
    },
    ({ doc, engine }) => {
      let changedTo = "";
      doc.querySelector('input[value="1 oz"]').addEventListener("change", (e) => {
        changedTo = e.target.value;
      });
      engine.syncPdpVariantActions("2 oz", true);
      const shelf = doc.getElementById("pdpAlternativesShelf");
      assert(!!shelf, "sold-out variant mounts #pdpAlternativesShelf");
      const sibBtn = shelf.querySelector('.pdp-alt-sibling-btn[data-select-variant="1 oz"]');
      assert(!!sibBtn, "highlights buyable sibling variant '1 oz' first");
      sibBtn.click();
      eq(changedTo, "1 oz", "clicking sibling variant button selects that radio option");

      engine.syncPdpVariantActions("1 oz", false);
      eq(
        doc.getElementById("pdpAlternativesShelf"),
        null,
        "switching to in-stock variant removes #pdpAlternativesShelf"
      );
    }
  );
})();

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
