#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for Recently Viewed carousel variant preservation
 * (savedSelections), keyboard focus restoration (focusCardId / focusSelector),
 * disabled-radio fallback, and Spanish localization + yl-language-changed
 * re-rendering in assets/js/browsing-extras.js wired through assets/js/main.js.
 *
 * Uses static catalog fixtures under scripts/fixtures/catalog/products.json so
 * live CMS edits never break unit tests (scripts/live-data-test-policy.test.js).
 *
 * Run: node scripts/recently-viewed.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

const fixtureProductsData = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8")
);
const esLocale = require(path.join(ROOT, "assets/js/locales/es.js"));

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err && err.message ? err.message : err}`);
  }
}

function decodeHtml(str) {
  return String(str || "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function parseAttrs(attrText) {
  const attrs = {};
  const re = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    attrs[m[1]] = m[2] !== undefined ? decodeHtml(m[2]) : "";
  }
  return attrs;
}

const docListeners = {};
const storageMap = new Map();

const mockLocalStorage = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => storageMap.set(k, String(v)),
  removeItem: (k) => storageMap.delete(k),
  clear: () => storageMap.clear()
};

const mockSessionStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  clear: () => {}
};

function makeSimpleEl(tagName) {
  const attrs = new Map();
  const classes = new Set();
  const listeners = {};
  const el = {
    tagName: String(tagName || "DIV").toUpperCase(),
    children: [],
    parentNode: null,
    dataset: {},
    hidden: false,
    innerHTML: "",
    textContent: "",
    className: "",
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c)
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "hidden") this.hidden = true;
      if (k === "class") {
        this.className = String(v);
        classes.clear();
        String(v)
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classes.add(c));
      }
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === "hidden") this.hidden = false;
    },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      if (child.tagName === "LINK" && child.getAttribute("rel") === "stylesheet") {
        // Immediately fire load so tests exercise post-load state synchronously
        const loadCbs =
          child._listeners && child._listeners.load ? child._listeners.load.slice() : [];
        loadCbs.forEach((fn) => fn({ type: "load" }));
      }
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    dispatchEvent(evt) {
      const list = listeners[evt.type] || [];
      list.slice().forEach((fn) => fn(evt));
      return true;
    },
    querySelector: () => makeSimpleEl("div"),
    querySelectorAll: () => [],
    closest: () => null,
    contains: () => false,
    _listeners: listeners
  };
  return el;
}

/**
 * Materializes rendered `.recently-viewed-card` HTML into interactive mock DOM
 * nodes supporting variant radios, action buttons/links, focus tracking,
 * `contains()`, `closest()`, and selector queries used by browsing-extras.js.
 */
function parseRecentlyViewedTrack(html, docRef) {
  const cards = [];
  const cardStarts = [];
  const startRe = /<div\s+class="([^"]*recently-viewed-card[^"]*)"\s+data-id="([^"]+)"[^>]*>/g;
  let m;
  while ((m = startRe.exec(html)) !== null) {
    cardStarts.push({ index: m.index, classes: m[1], id: decodeHtml(m[2]) });
  }

  for (let i = 0; i < cardStarts.length; i++) {
    const start = cardStarts[i].index;
    const end = i + 1 < cardStarts.length ? cardStarts[i + 1].index : html.length;
    const chunk = html.slice(start, end);
    const cardId = cardStarts[i].id;

    const card = {
      tagName: "DIV",
      className: cardStarts[i].classes,
      _id: cardId,
      _controls: [],
      _radios: [],
      getAttribute(k) {
        if (k === "data-id") return cardId;
        if (k === "class") return this.className;
        return null;
      },
      closest(sel) {
        if (sel === ".recently-viewed-card[data-id]") return this;
        return null;
      },
      contains(node) {
        return node === this || this._controls.includes(node);
      },
      querySelector(sel) {
        return matchFirstInCard(this, sel);
      },
      querySelectorAll(sel) {
        return matchAllInCard(this, sel);
      }
    };

    const makeControl = (tagName, attrs, opts = {}) => {
      const classes = String(attrs.class || "")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const ctrl = {
        tagName: tagName.toUpperCase(),
        type: attrs.type || "",
        value: attrs.value || "",
        className: attrs.class || "",
        checked: Object.hasOwn(attrs, "checked"),
        disabled: Object.hasOwn(attrs, "disabled"),
        _attrs: attrs,
        _card: card,
        _inVariantGroup: !!opts.inVariantGroup,
        _inTitle: !!opts.inTitle,
        _focusCalls: [],
        _events: [],
        getAttribute(k) {
          return Object.hasOwn(this._attrs, k) ? this._attrs[k] : null;
        },
        closest(sel) {
          if (sel === ".recently-viewed-card[data-id]") return this._card;
          return null;
        },
        focus(focusOpts) {
          this._focusCalls.push(focusOpts || null);
          docRef.activeElement = this;
        },
        dispatchEvent(evt) {
          this._events.push(evt.type);
          return true;
        },
        _hasClass(c) {
          return classes.includes(c);
        }
      };
      card._controls.push(ctrl);
      if (ctrl.tagName === "INPUT" && ctrl.type === "radio") {
        card._radios.push(ctrl);
      }
      return ctrl;
    };

    // Parse title link: <h3 class="recently-viewed-title"><a href="...">
    const titleMatch = chunk.match(/<h3\s+class="recently-viewed-title">\s*<a\s+([^>]+)>/);
    if (titleMatch) {
      makeControl("a", parseAttrs(titleMatch[1]), { inTitle: true });
    }

    // Parse variant radios
    const radioRe = /<input\s+([^>]*type="radio"[^>]*)>/g;
    let rm;
    while ((rm = radioRe.exec(chunk)) !== null) {
      makeControl("input", parseAttrs(rm[1]), { inVariantGroup: true });
    }

    // Parse buttons and action links inside card-foot
    const btnRe =
      /<(button|a)\s+([^>]*class="[^"]*(?:yl-add-item|yl-notify-toggle|recently-viewed-btn)[^"]*"[^>]*)>/g;
    let bm;
    while ((bm = btnRe.exec(chunk)) !== null) {
      makeControl(bm[1], parseAttrs(bm[2]));
    }

    cards.push(card);
  }

  return cards;
}

function controlMatchesSimpleSelector(ctrl, rawSel) {
  const sel = rawSel.trim();
  if (!sel) return false;

  if (sel === '.variant-pill-group input[type="radio"]:checked') {
    return (
      ctrl.tagName === "INPUT" && ctrl.type === "radio" && ctrl._inVariantGroup && ctrl.checked
    );
  }
  if (sel === 'input[type="radio"]:checked:not(:disabled)') {
    return ctrl.tagName === "INPUT" && ctrl.type === "radio" && ctrl.checked && !ctrl.disabled;
  }
  const rvValMatch = sel.match(
    /^(?:\.variant-pill-group\s+)?input\[type="radio"\]\[value="((?:\\.|[^"\\])*)"\]$/
  );
  if (rvValMatch) {
    const wanted = rvValMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    return (
      ctrl.tagName === "INPUT" &&
      ctrl.type === "radio" &&
      (!sel.startsWith(".variant-pill-group") || ctrl._inVariantGroup) &&
      ctrl.value === wanted
    );
  }
  if (sel === ".recently-viewed-title a") {
    return ctrl.tagName === "A" && ctrl._inTitle;
  }
  if (sel.startsWith(".")) {
    const cls = sel.slice(1).split(".");
    return cls.every((c) => ctrl._hasClass(c));
  }
  const tagClassMatch = sel.match(/^([a-z0-9]+)((?:\.[a-zA-Z0-9_-]+)*)$/);
  if (tagClassMatch) {
    const tag = tagClassMatch[1].toUpperCase();
    const cls = tagClassMatch[2] ? tagClassMatch[2].slice(1).split(".") : [];
    return ctrl.tagName === tag && cls.every((c) => ctrl._hasClass(c));
  }
  return false;
}

function matchAllInCard(card, selector) {
  const parts = selector.split(",").map((s) => s.trim());
  const out = [];
  for (const part of parts) {
    for (const ctrl of card._controls) {
      if (controlMatchesSimpleSelector(ctrl, part) && !out.includes(ctrl)) {
        out.push(ctrl);
      }
    }
  }
  return out;
}

function matchFirstInCard(card, selector) {
  const parts = selector.split(",").map((s) => s.trim());
  for (const part of parts) {
    for (const ctrl of card._controls) {
      if (controlMatchesSimpleSelector(ctrl, part)) return ctrl;
    }
  }
  return null;
}

// Build interactive mock DOM environment before requiring assets/js/main.js
const mockHead = makeSimpleEl("head");
mockHead.querySelector = (sel) => {
  const m = sel.match(/link\[rel="stylesheet"\]\[href="([^"]+)"\]/);
  if (!m) return null;
  return (
    mockHead.children.find(
      (c) =>
        c.tagName === "LINK" &&
        c.getAttribute("rel") === "stylesheet" &&
        c.getAttribute("href") === m[1]
    ) || null
  );
};

const mockDocument = {
  documentElement: makeSimpleEl("html"),
  head: mockHead,
  body: makeSimpleEl("body"),
  activeElement: null,
  readyState: "complete",
  createElement: (tag) => makeSimpleEl(tag),
  getElementById: (id) => (id === "recently-viewed-section" ? rvSection : null),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: (type, fn) => {
    if (!docListeners[type]) docListeners[type] = [];
    docListeners[type].push(fn);
  },
  dispatchEvent: (evt) => {
    const list = docListeners[evt.type] || [];
    list.slice().forEach((fn) => fn(evt));
    return true;
  }
};

let trackHtml = "";
let trackCards = [];

const rvTrack = {
  tagName: "DIV",
  get innerHTML() {
    return trackHtml;
  },
  set innerHTML(val) {
    trackHtml = String(val || "");
    trackCards = parseRecentlyViewedTrack(trackHtml, mockDocument);
  },
  get cards() {
    return trackCards;
  },
  contains(node) {
    return trackCards.some((card) => card.contains(node));
  },
  querySelectorAll(sel) {
    if (sel === ".recently-viewed-card[data-id]") return trackCards.slice();
    return [];
  },
  querySelector(sel) {
    const cardMatch = sel.match(/^\.recently-viewed-card\[data-id="((?:\\.|[^"\\])*)"\]$/);
    if (cardMatch) {
      const wantedId = cardMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      return trackCards.find((c) => c._id === wantedId) || null;
    }
    return null;
  }
};

const rvSection = makeSimpleEl("section");
rvSection.setAttribute("id", "recently-viewed-section");
rvSection.querySelector = (sel) => {
  if (sel === ".recently-viewed-track" || sel === "#recentlyViewedTrack") return rvTrack;
  return null;
};

// Clone static fixture catalog so tests can safely mutate stock/soldOut
const clonedFixtureProducts = structuredClone(fixtureProductsData.products);

const mockWindow = {
  document: mockDocument,
  location: {
    origin: "https://yallternativeliving.com",
    pathname: "/shop.html",
    search: "",
    href: "https://yallternativeliving.com/shop.html",
    protocol: "https:"
  },
  localStorage: mockLocalStorage,
  sessionStorage: mockSessionStorage,
  YL_PRODUCTS: { products: clonedFixtureProducts },
  YL_CONTENT: { site: { showLiveStock: false } },
  YL_T: null,
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  addEventListener: () => {}
};

global.window = mockWindow;
global.document = mockDocument;
global.localStorage = mockLocalStorage;
global.sessionStorage = mockSessionStorage;
if (typeof global.Event === "undefined") {
  global.Event = class Event {
    constructor(type, opts) {
      this.type = type;
      this.bubbles = !!(opts && opts.bubbles);
    }
  };
}

const main = require(path.join(ROOT, "assets/js/main.js"));

function resetCatalogAndStorage() {
  const fresh = structuredClone(fixtureProductsData.products);
  mockWindow.YL_PRODUCTS.products.length = 0;
  fresh.forEach((p) => mockWindow.YL_PRODUCTS.products.push(p));
  mockWindow.YL_T = null;
  mockLocalStorage.clear();
  mockDocument.activeElement = null;
  rvTrack.innerHTML = "";
  rvSection.hidden = true;
  rvSection.setAttribute("hidden", "");
  main._resetState();
}

function getFixtureProd(id) {
  const p = mockWindow.YL_PRODUCTS.products.find((item) => item.id === id);
  assert.ok(p, `Fixture product "${id}" must exist in scripts/fixtures/catalog/products.json`);
  return p;
}

console.log("=== Recently Viewed Unit Tests (variant preservation, focus recovery & i18n) ===");

test("savedSelections preserves checked non-default variant radios and dispatches change on stock re-render", () => {
  resetCatalogAndStorage();
  const salve = getFixtureProd("frankincense-salve");
  const soak = getFixtureProd("backroad-soak");

  main.recordRecentlyViewed(salve);
  main.recordRecentlyViewed(soak);
  main.renderRecentlyViewedCarousel();

  const salveCard = rvTrack.querySelector('.recently-viewed-card[data-id="frankincense-salve"]');
  const soakCard = rvTrack.querySelector('.recently-viewed-card[data-id="backroad-soak"]');
  assert.ok(salveCard && soakCard, "both fixture cards rendered");

  // Default first options are checked initially (2 oz, 10 oz); switch both to second options
  const r2oz = salveCard.querySelector('input[type="radio"][value="2 oz"]');
  const r1oz = salveCard.querySelector('input[type="radio"][value="1 oz"]');
  assert.ok(r2oz && r1oz, "frankincense-salve variant radios exist");
  r2oz.checked = false;
  r1oz.checked = true;

  const r10oz = soakCard.querySelector('input[type="radio"][value="10 oz"]');
  const r24oz = soakCard.querySelector('input[type="radio"][value="24 oz"]');
  assert.ok(r10oz && r24oz, "backroad-soak variant radios exist");
  r10oz.checked = false;
  r24oz.checked = true;

  // Trigger stock update re-render
  salve.stock = 4;
  main.tellStockChanged(["frankincense-salve"]);

  const nextSalveCard = rvTrack.querySelector(
    '.recently-viewed-card[data-id="frankincense-salve"]'
  );
  const nextSoakCard = rvTrack.querySelector('.recently-viewed-card[data-id="backroad-soak"]');
  const next1oz = nextSalveCard.querySelector('input[type="radio"][value="1 oz"]');
  const next24oz = nextSoakCard.querySelector('input[type="radio"][value="24 oz"]');

  assert.strictEqual(next1oz.checked, true, "1 oz radio stays checked after stock re-render");
  assert.ok(next1oz._events.includes("change"), "restored 1 oz radio dispatches change event");
  assert.strictEqual(next24oz.checked, true, "24 oz radio stays checked after stock re-render");
  assert.ok(next24oz._events.includes("change"), "restored 24 oz radio dispatches change event");
});

test("savedSelections does not re-check a variant radio that became disabled (soldOut) on stock update", () => {
  resetCatalogAndStorage();
  const tshirt = getFixtureProd("unisex-tshirt");
  const salve = getFixtureProd("frankincense-salve");

  main.recordRecentlyViewed(salve);
  main.recordRecentlyViewed(tshirt);
  main.renderRecentlyViewedCarousel();

  const tshirtCard = rvTrack.querySelector('.recently-viewed-card[data-id="unisex-tshirt"]');
  const rS = tshirtCard.querySelector('input[type="radio"][value="S"]');
  const rXL = tshirtCard.querySelector('input[type="radio"][value="XL"]');
  assert.ok(rS && rXL, "unisex-tshirt S and XL radios exist");
  rS.checked = false;
  rXL.checked = true;

  // XL sells out in background inventory refresh
  const xlOpt = tshirt.variants.options.find((o) => o.label === "XL");
  assert.ok(xlOpt, "XL option exists in fixture");
  xlOpt.soldOut = true;
  main.tellStockChanged(["unisex-tshirt"]);

  const nextCard = rvTrack.querySelector('.recently-viewed-card[data-id="unisex-tshirt"]');
  const nextXL = nextCard.querySelector('input[type="radio"][value="XL"]');
  const nextS = nextCard.querySelector('input[type="radio"][value="S"]');
  assert.strictEqual(nextXL.disabled, true, "sold-out XL radio is disabled");
  assert.strictEqual(nextXL.checked, false, "disabled XL radio is not re-checked");
  assert.strictEqual(nextS.checked, true, "first available variant S is checked instead");
});

test("focusCardId and focusSelector restore keyboard focus to the same variant radio with preventScroll", () => {
  resetCatalogAndStorage();
  const salve = getFixtureProd("frankincense-salve");
  const soak = getFixtureProd("backroad-soak");

  main.recordRecentlyViewed(salve);
  main.recordRecentlyViewed(soak);
  main.renderRecentlyViewedCarousel();

  const salveCard = rvTrack.querySelector('.recently-viewed-card[data-id="frankincense-salve"]');
  const r2oz = salveCard.querySelector('input[type="radio"][value="2 oz"]');
  const r1oz = salveCard.querySelector('input[type="radio"][value="1 oz"]');
  r2oz.checked = false;
  r1oz.checked = true;
  r1oz.focus();
  assert.strictEqual(mockDocument.activeElement, r1oz, "1 oz radio is focused before re-render");

  salve.stock = 2;
  main.tellStockChanged(["frankincense-salve"]);

  const nextCard = rvTrack.querySelector('.recently-viewed-card[data-id="frankincense-salve"]');
  const next1oz = nextCard.querySelector('input[type="radio"][value="1 oz"]');
  assert.strictEqual(
    mockDocument.activeElement,
    next1oz,
    "focus restored to new 1 oz radio after re-render"
  );
  assert.deepStrictEqual(
    next1oz._focusCalls[0],
    { preventScroll: true },
    "focus called with { preventScroll: true }"
  );
});

test("focusCardId and focusSelector restore keyboard focus to non-radio action button (.yl-add-item)", () => {
  resetCatalogAndStorage();
  const salve = getFixtureProd("frankincense-salve");
  const soak = getFixtureProd("backroad-soak");

  main.recordRecentlyViewed(salve);
  main.recordRecentlyViewed(soak);
  main.renderRecentlyViewedCarousel();

  const soakCard = rvTrack.querySelector('.recently-viewed-card[data-id="backroad-soak"]');
  const addBtn = soakCard.querySelector(".yl-add-item");
  assert.ok(addBtn, "backroad-soak Add to Cart button exists");
  addBtn.focus();

  soak.stock = 5;
  main.tellStockChanged(["backroad-soak"]);

  const nextSoakCard = rvTrack.querySelector('.recently-viewed-card[data-id="backroad-soak"]');
  const nextAddBtn = nextSoakCard.querySelector(".yl-add-item");
  assert.strictEqual(
    mockDocument.activeElement,
    nextAddBtn,
    "focus restored to new Add to Cart button after re-render"
  );
  assert.deepStrictEqual(
    nextAddBtn._focusCalls[0],
    { preventScroll: true },
    "button focus called with { preventScroll: true }"
  );
});

test("disabled-radio fallback moves focus to checked non-disabled radio when focused radio sells out", () => {
  resetCatalogAndStorage();
  const tshirt = getFixtureProd("unisex-tshirt");
  const salve = getFixtureProd("frankincense-salve");

  main.recordRecentlyViewed(salve);
  main.recordRecentlyViewed(tshirt);
  main.renderRecentlyViewedCarousel();

  const tshirtCard = rvTrack.querySelector('.recently-viewed-card[data-id="unisex-tshirt"]');
  const rS = tshirtCard.querySelector('input[type="radio"][value="S"]');
  const rXL = tshirtCard.querySelector('input[type="radio"][value="XL"]');
  rS.checked = false;
  rXL.checked = true;
  rXL.focus();

  // XL sells out while focused
  tshirt.variants.options.find((o) => o.label === "XL").soldOut = true;
  main.tellStockChanged(["unisex-tshirt"]);

  const nextCard = rvTrack.querySelector('.recently-viewed-card[data-id="unisex-tshirt"]');
  const nextXL = nextCard.querySelector('input[type="radio"][value="XL"]');
  const nextS = nextCard.querySelector('input[type="radio"][value="S"]');

  assert.notStrictEqual(
    mockDocument.activeElement,
    nextXL,
    "focus does not remain on newly disabled XL radio"
  );
  assert.strictEqual(
    mockDocument.activeElement,
    nextS,
    "focus falls back to checked non-disabled radio S"
  );
  assert.deepStrictEqual(
    nextS._focusCalls[0],
    { preventScroll: true },
    "fallback radio focus called with { preventScroll: true }"
  );
});

test("disabled-radio fallback moves focus to Notify Me button when entire product sells out", () => {
  resetCatalogAndStorage();
  const salve = getFixtureProd("frankincense-salve");
  const soak = getFixtureProd("backroad-soak");

  main.recordRecentlyViewed(salve);
  main.recordRecentlyViewed(soak);
  main.renderRecentlyViewedCarousel();

  const salveCard = rvTrack.querySelector('.recently-viewed-card[data-id="frankincense-salve"]');
  const r1oz = salveCard.querySelector('input[type="radio"][value="1 oz"]');
  r1oz.focus();

  // Entire product sells out: variant picker disappears and Notify Me button replaces Add to Cart
  salve.stock = 0;
  main.tellStockChanged(["frankincense-salve"]);

  const nextCard = rvTrack.querySelector('.recently-viewed-card[data-id="frankincense-salve"]');
  const notifyBtn = nextCard.querySelector(".yl-notify-toggle");
  assert.ok(notifyBtn, "sold-out card renders Notify Me button");
  assert.strictEqual(
    mockDocument.activeElement,
    notifyBtn,
    "focus falls back to .yl-notify-toggle when product sells out"
  );
  assert.deepStrictEqual(
    notifyBtn._focusCalls[0],
    { preventScroll: true },
    "fallback Notify Me focus called with { preventScroll: true }"
  );
});

test("Spanish localization translates all 7 category labels and fallback View link on yl-language-changed", () => {
  resetCatalogAndStorage();

  // Seed 7 fixture products covering all 7 categories + 1 retired/missing-catalog product (max 8)
  const sevenByCategory = [
    getFixtureProd("tank-top"), // apparel
    getFixtureProd("frankincense-salve"), // salves
    getFixtureProd("shea-butter"), // body
    getFixtureProd("backroad-soak"), // soaks
    getFixtureProd("protection-keychain"), // potions
    getFixtureProd("cleansing-spray"), // ritual
    getFixtureProd("yallternative-gift-card") // gift-cards
  ];
  sevenByCategory.forEach((p) => main.recordRecentlyViewed(p));
  main.recordRecentlyViewed({
    id: "retired-fallback-item",
    name: "Retired Fallback Item",
    price: 15,
    image: "assets/img/logo.png",
    category: "salves"
  });

  // Initial English render
  main.renderRecentlyViewedCarousel();
  const enHtml = rvTrack.innerHTML;
  const expectedEn = [
    "Apparel",
    "Salves &amp; Balms",
    "Body &amp; Skin",
    "Soaks",
    "Potions &amp; Spellwork",
    "Ritual &amp; Home",
    "Gift Cards"
  ];
  for (const label of expectedEn) {
    assert.ok(
      enHtml.includes(`<span class="recently-viewed-cat">${label}</span>`),
      `English render includes category label "${label}"`
    );
  }
  assert.ok(enHtml.includes(">View</a>"), "English render includes fallback View link");

  // Switch to Spanish via window.YL_T and dispatch yl-language-changed
  mockWindow.YL_T = (key) => (Object.hasOwn(esLocale.phrases, key) ? esLocale.phrases[key] : key);
  mockDocument.dispatchEvent({ type: "yl-language-changed", detail: { lang: "es" } });

  const esHtml = rvTrack.innerHTML;
  const expectedEs = [
    "Ropa",
    "Ungüentos y bálsamos",
    "Cuerpo y piel",
    "Baños de inmersión",
    "Pociones y hechizos",
    "Ritual y hogar",
    "Tarjetas de regalo"
  ];
  for (const label of expectedEs) {
    assert.ok(
      esHtml.includes(`<span class="recently-viewed-cat">${label}</span>`),
      `Spanish render includes translated category label "${label}"`
    );
  }
  assert.ok(esHtml.includes(">Ver</a>"), "Spanish render updates fallback link to Ver");
  assert.ok(!esHtml.includes(">View</a>"), "Spanish render no longer contains English View link");
  assert.ok(
    !esHtml.includes('<span class="recently-viewed-cat">Apparel</span>'),
    "Spanish render no longer contains hardcoded Apparel label"
  );

  // Switch back to English via yl-language-changed
  mockWindow.YL_T = null;
  mockDocument.dispatchEvent({ type: "yl-language-changed", detail: { lang: "en" } });

  const backEnHtml = rvTrack.innerHTML;
  assert.ok(
    backEnHtml.includes('<span class="recently-viewed-cat">Apparel</span>'),
    "Switching back to English restores Apparel label"
  );
  assert.ok(backEnHtml.includes(">View</a>"), "Switching back to English restores View link");
});

test("yl-language-changed does not unhide or render carousel when fewer than 2 items are stored", () => {
  resetCatalogAndStorage();
  const salve = getFixtureProd("frankincense-salve");
  main.recordRecentlyViewed(salve);
  main.renderRecentlyViewedCarousel();
  assert.strictEqual(rvSection.hidden, true, "section hidden with 1 item");

  mockWindow.YL_T = (key) => (Object.hasOwn(esLocale.phrases, key) ? esLocale.phrases[key] : key);
  mockDocument.dispatchEvent({ type: "yl-language-changed", detail: { lang: "es" } });

  assert.strictEqual(
    rvSection.hidden,
    true,
    "section stays hidden on language switch with < 2 items"
  );
  assert.strictEqual(rvTrack.innerHTML, "", "track stays empty on language switch with < 2 items");
});

console.log(`\nrecently-viewed.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
