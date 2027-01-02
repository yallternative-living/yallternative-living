#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Focused Node unit tests for lazy-chunk load failure handling
 * and retry recovery across assets/js/cart.js, assets/js/cart-checkout.js,
 * and assets/js/main.js.
 *
 * Evaluates storefront scripts inside browser-like vm contexts (with no
 * CommonJS `module`/`require`) so async `utils.loadModule()` script-injection,
 * rejection, alert, and retry paths execute rather than being bypassed via
 * `cjsReq`. Grounded strictly in static fixtures from scripts/fixtures/catalog/.
 *
 * Run: node scripts/lazy-chunk-resilience.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const FIXTURES_DIR = path.join(__dirname, "fixtures", "catalog");

const FIXTURE_PRODUCTS = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, "products.json"), "utf8")
);
const FIXTURE_CONTENT = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, "content.json"), "utf8")
);

const UTILS_SRC = fs.readFileSync(path.join(ROOT, "assets/js/storefront-utils.js"), "utf8");
const EVENT_TIME_UTILS_SRC = fs.readFileSync(
  path.join(ROOT, "assets/js/event-time-utils.js"),
  "utf8"
);
const CART_SRC = fs.readFileSync(path.join(ROOT, "assets/js/cart.js"), "utf8");
const CART_ENGINE_SRC = fs.readFileSync(path.join(ROOT, "assets/js/cart-engine.js"), "utf8");
const CART_DRAWER_SRC = fs.readFileSync(path.join(ROOT, "assets/js/cart-drawer.js"), "utf8");
const CART_OPTIONS_SRC = fs.readFileSync(path.join(ROOT, "assets/js/cart-options.js"), "utf8");
const CART_REWARDS_SRC = fs.readFileSync(path.join(ROOT, "assets/js/cart-rewards.js"), "utf8");
const CART_CHECKOUT_FLOW_SRC = fs.readFileSync(
  path.join(ROOT, "assets/js/cart-checkout-flow.js"),
  "utf8"
);
const CART_PROMO_SRC = fs.readFileSync(path.join(ROOT, "assets/js/cart-promo.js"), "utf8");
const CART_PICKUP_SRC = fs.readFileSync(path.join(ROOT, "assets/js/cart-pickup.js"), "utf8");
const WELCOME_PILL_SRC = fs.readFileSync(path.join(ROOT, "assets/js/welcome-pill.js"), "utf8");
const CART_CHECKOUT_SRC = fs.readFileSync(path.join(ROOT, "assets/js/cart-checkout.js"), "utf8");
const CHECKOUT_UTILS_SRC = fs.readFileSync(path.join(ROOT, "assets/js/checkout-utils.js"), "utf8");
const GLOBAL_SEARCH_BOOTSTRAP_SRC = fs.readFileSync(
  path.join(ROOT, "assets/js/global-search-bootstrap.js"),
  "utf8"
);
const GLOBAL_SEARCH_SRC = fs.readFileSync(path.join(ROOT, "assets/js/global-search.js"), "utf8");
const EVENTS_ENGINE_SRC = fs.readFileSync(path.join(ROOT, "assets/js/events-engine.js"), "utf8");
const ORDERS_SRC = fs.readFileSync(path.join(ROOT, "assets/js/orders.js"), "utf8");
const ORDERS_FILTERS_SRC = fs.readFileSync(path.join(ROOT, "assets/js/orders-filters.js"), "utf8");
const ORDERS_REORDER_SRC = fs.readFileSync(path.join(ROOT, "assets/js/orders-reorder.js"), "utf8");
const ORDERS_LOYALTY_SRC = fs.readFileSync(path.join(ROOT, "assets/js/orders-loyalty.js"), "utf8");
const MAIN_SRC = fs.readFileSync(path.join(ROOT, "assets/js/main.js"), "utf8");
const PDP_ENGINE_SRC = fs.readFileSync(path.join(ROOT, "assets/js/pdp-engine.js"), "utf8");
const RESTOCK_MODAL_SRC = fs.readFileSync(path.join(ROOT, "assets/js/restock-modal.js"), "utf8");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err && err.stack ? err.stack : err}`);
  }
}

/**
 * Minimal browser-like DOM node + document + window sandbox for vm evaluation.
 * No CommonJS `module` or `require` is exposed in the sandbox, forcing true
 * browser async script-tag loading via `utils.loadModule()` and DOM `<script>`.
 */
function createBrowserSandbox(opts = {}) {
  const timers = new Set();
  const docListeners = Object.create(null);
  const winListeners = Object.create(null);
  const elementsById = new Map();
  const storage = new Map();
  const announcements = [];
  const appendedScripts = [];
  const appendedLinks = [];

  function makeNode(tagName) {
    const tag = String(tagName || "div").toUpperCase();
    const attrs = Object.create(null);
    const listeners = Object.create(null);
    const classes = new Set();
    const node = {
      tagName: tag,
      nodeName: tag,
      nodeType: 1,
      parentNode: null,
      children: [],
      childNodes: [],
      dataset: Object.create(null),
      style: { cssText: "" },
      hidden: false,
      value: "",
      textContent: "",
      _innerHTML: "",
      get innerHTML() {
        return this._innerHTML;
      },
      set innerHTML(v) {
        this._innerHTML = String(v || "");
        this.children.length = 0;
        this.childNodes.length = 0;
        const tagRe = /<([a-z][a-z0-9-]*)([^>]*)>/gi;
        let m;
        while ((m = tagRe.exec(this._innerHTML)) !== null) {
          const child = makeNode(m[1]);
          const attrStr = m[2] || "";
          const idM = /\bid=["']([^"']+)["']/.exec(attrStr);
          if (idM) child.id = idM[1];
          const clsM = /\bclass=["']([^"']+)["']/.exec(attrStr);
          if (clsM) child.className = clsM[1];
          child.parentNode = this;
          this.children.push(child);
          this.childNodes.push(child);
        }
      },
      src: "",
      href: "",
      rel: "",
      async: false,
      _id: "",
      get id() {
        return this._id;
      },
      set id(v) {
        if (this._id && elementsById.get(this._id) === this) {
          elementsById.delete(this._id);
        }
        this._id = String(v || "");
        if (this._id) {
          attrs.id = this._id;
          elementsById.set(this._id, this);
        }
      },
      get className() {
        return [...classes].join(" ");
      },
      set className(v) {
        classes.clear();
        String(v || "")
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classes.add(c));
      },
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const on = force !== undefined ? !!force : !classes.has(c);
          if (on) classes.add(c);
          else classes.delete(c);
          return on;
        }
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs[key] = val;
        if (key === "id") this.id = val;
        if (key === "class") this.className = val;
        if (key === "src") this.src = val;
        if (key === "href") this.href = val;
        if (key === "rel") this.rel = val;
      },
      getAttribute(k) {
        return Object.hasOwn(attrs, k) ? attrs[k] : null;
      },
      hasAttribute(k) {
        return Object.hasOwn(attrs, k);
      },
      removeAttribute(k) {
        delete attrs[k];
      },
      addEventListener(type, fn, listenerOpts) {
        (listeners[type] = listeners[type] || []).push({
          fn,
          once: !!(listenerOpts && listenerOpts.once)
        });
      },
      removeEventListener(type, fn) {
        if (!listeners[type]) return;
        listeners[type] = listeners[type].filter((entry) => entry.fn !== fn);
      },
      dispatchEvent(ev) {
        const event = typeof ev === "string" ? { type: ev } : ev || {};
        event.target = event.target || this;
        const propHandler = this["on" + event.type];
        if (typeof propHandler === "function") {
          propHandler.call(this, event);
        }
        const list = (listeners[event.type] || []).slice();
        for (const entry of list) {
          if (entry.once) {
            listeners[event.type] = (listeners[event.type] || []).filter((e) => e !== entry);
          }
          entry.fn.call(this, event);
        }
        return true;
      },
      get firstChild() {
        return this.childNodes[0] || null;
      },
      insertBefore(child, ref) {
        if (child.parentNode && child.parentNode !== this) {
          child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        const cidx = ref ? this.childNodes.indexOf(ref) : -1;
        if (cidx === -1) {
          this.childNodes.push(child);
        } else {
          this.childNodes.splice(cidx, 0, child);
        }
        if (child.nodeType === 1) {
          const idx = ref ? this.children.indexOf(ref) : -1;
          if (idx === -1) {
            this.children.push(child);
          } else {
            this.children.splice(idx, 0, child);
          }
          if (child.id) elementsById.set(child.id, child);
        }
        return child;
      },
      appendChild(child) {
        if (child.parentNode && child.parentNode !== this) {
          child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        this.childNodes.push(child);
        if (child.nodeType === 1) {
          this.children.push(child);
          if (child.id) elementsById.set(child.id, child);
        }
        if (child.tagName === "SCRIPT") {
          appendedScripts.push(child);
          if (typeof opts.onScriptAppend === "function") {
            queueMicrotask(() => {
              const res = opts.onScriptAppend(child, ctx);
              if (
                res !== true &&
                child.src &&
                child.src.includes("cart-engine.js") &&
                !ctx.YL_CART_ENGINE
              ) {
                vm.runInContext(CART_ENGINE_SRC, ctx, { filename: "cart-engine.js" });
                child.dispatchEvent("load");
              } else if (
                res !== true &&
                child.src &&
                child.src.includes("modules/a11y-modal.js") &&
                !ctx.YL_A11yModal &&
                child.parentNode
              ) {
                ctx.YL_A11yModal = {};
                child.dispatchEvent("load");
              }
            });
          }
        } else if (child.tagName === "LINK") {
          appendedLinks.push(child);
          if (typeof opts.onLinkAppend === "function") {
            queueMicrotask(() => opts.onLinkAppend(child, ctx));
          } else {
            queueMicrotask(() => {
              child.sheet = {};
              child.dispatchEvent("load");
            });
          }
        }
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
        const cidx = this.childNodes.indexOf(child);
        if (cidx !== -1) this.childNodes.splice(cidx, 1);
        child.parentNode = null;
        return child;
      },
      replaceChild(next, prev) {
        const cidx = this.childNodes.indexOf(prev);
        if (cidx !== -1) {
          this.childNodes[cidx] = next;
          const idx = this.children.indexOf(prev);
          if (prev.nodeType === 1 && next.nodeType === 1) {
            if (idx !== -1) this.children[idx] = next;
            else this.children.push(next);
          } else if (prev.nodeType === 1) {
            if (idx !== -1) this.children.splice(idx, 1);
          } else if (next.nodeType === 1) {
            this.children.push(next);
          }
          next.parentNode = this;
          prev.parentNode = null;
          if (next.nodeType === 1 && next.id) elementsById.set(next.id, next);
        }
        return prev;
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      matches(sel) {
        return matchesSelector(this, sel);
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelector(sel) {
        return queryAllFrom(this, sel)[0] || null;
      },
      querySelectorAll(sel) {
        return queryAllFrom(this, sel);
      },
      focus() {
        doc.activeElement = this;
      },
      getBoundingClientRect() {
        return { top: 0, left: 0, right: 100, bottom: 40, width: 100, height: 40 };
      }
    };
    return node;
  }

  function matchesSimple(el, part) {
    if (!el || el.nodeType !== 1) return false;
    const s = part.trim();
    if (!s) return false;
    const clsAttrBare = /^\.([a-z0-9_-]+)\[([a-z-]+)\]$/i.exec(s);
    if (clsAttrBare) {
      return el.classList.contains(clsAttrBare[1]) && el.hasAttribute(clsAttrBare[2]);
    }
    if (s.startsWith("#")) return el.id === s.slice(1);
    if (s.startsWith(".")) return el.classList.contains(s.slice(1));
    const attrContains = /^([a-z]+)?\[([a-z-]+)\*="([^"]+)"\]$/i.exec(s);
    if (attrContains) {
      const [, tag, attr, needle] = attrContains;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      const val = attr === "src" ? el.src : attr === "href" ? el.href : el.getAttribute(attr) || "";
      return String(val).includes(needle);
    }
    const attrExact = /^([a-z]+)?\[([a-z-]+)=["']([^"']+)["']\]$/i.exec(s);
    if (attrExact) {
      const [, tag, attr, expected] = attrExact;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      const val =
        attr === "src"
          ? el.src
          : attr === "href"
            ? el.href
            : attr === "rel"
              ? el.rel
              : el.getAttribute(attr) || "";
      return String(val) === expected;
    }
    const linkHrefContains = /^link\[rel="stylesheet"\]\[href\*="([^"]+)"\]$/i.exec(s);
    if (linkHrefContains) {
      return (
        el.tagName === "LINK" && el.rel === "stylesheet" && el.href.includes(linkHrefContains[1])
      );
    }
    const linkHrefExact = /^link\[rel="stylesheet"\]\[href="([^"]+)"\]$/i.exec(s);
    if (linkHrefExact) {
      return el.tagName === "LINK" && el.rel === "stylesheet" && el.href === linkHrefExact[1];
    }
    const attrBare = /^([a-z]+)?\[([a-z-]+)\]$/i.exec(s);
    if (attrBare) {
      const [, tag, attr] = attrBare;
      if (tag && el.tagName !== tag.toUpperCase()) return false;
      return el.hasAttribute(attr);
    }
    return el.tagName === s.toUpperCase();
  }

  function matchesSelector(el, sel) {
    return String(sel || "")
      .split(",")
      .some((part) => matchesSimple(el, part));
  }

  function walk(rootNode, fn) {
    for (const child of rootNode.children || []) {
      fn(child);
      walk(child, fn);
    }
  }

  function queryAllFrom(rootNode, sel) {
    const out = [];
    walk(rootNode, (el) => {
      if (matchesSelector(el, sel)) out.push(el);
    });
    return out;
  }

  const htmlEl = makeNode("html");
  const headEl = makeNode("head");
  const bodyEl = makeNode("body");
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);

  const doc = {
    documentElement: htmlEl,
    head: headEl,
    body: bodyEl,
    readyState: opts.readyState || "complete",
    activeElement: bodyEl,
    cookie: "",
    createElement: (tag) => makeNode(tag),
    createTextNode: (text) => ({
      nodeType: 3,
      nodeName: "#text",
      parentNode: null,
      textContent: String(text ?? ""),
      nodeValue: String(text ?? "")
    }),
    getElementById: (id) => elementsById.get(id) || null,
    querySelector: (sel) => queryAllFrom(htmlEl, sel)[0] || null,
    querySelectorAll: (sel) => queryAllFrom(htmlEl, sel),
    getElementsByTagName: (tag) => queryAllFrom(htmlEl, tag),
    addEventListener(type, fn) {
      (docListeners[type] = docListeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners[type]) return;
      docListeners[type] = docListeners[type].filter((f) => f !== fn);
    },
    dispatchEvent(ev) {
      const event = typeof ev === "string" ? { type: ev } : ev || {};
      event.preventDefault = event.preventDefault || (() => {});
      event.stopPropagation = event.stopPropagation || (() => {});
      for (const fn of (docListeners[event.type] || []).slice()) {
        fn(event);
      }
    }
  };

  const localStorageMock = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
    clear: () => storage.clear()
  };

  const clearedTimers = [];
  const wrappedSetTimeout = (fn, ms) => {
    const id = setTimeout(() => {
      timers.delete(id);
      fn();
    }, ms);
    if (typeof id.unref === "function") {
      const origUnref = id.unref.bind(id);
      origUnref();
      id._ylUnrefCount = 0;
      id.unref = () => {
        id._ylUnrefCount++;
        return origUnref();
      };
    }
    timers.add(id);
    return id;
  };
  const wrappedClearTimeout = (id) => {
    if (id !== undefined) clearedTimers.push(id);
    timers.delete(id);
    clearTimeout(id);
  };

  const locationObj = {
    href: "http://127.0.0.1/shop.html",
    pathname: "/shop.html",
    search: "",
    hash: "",
    origin: "http://127.0.0.1"
  };

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Promise,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    TypeError,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    isFinite,
    isNaN,
    setTimeout: wrappedSetTimeout,
    clearTimeout: wrappedClearTimeout,
    queueMicrotask,
    document: doc,
    localStorage: localStorageMock,
    sessionStorage: localStorageMock,
    navigator: { userAgent: "Mozilla/5.0", webdriver: true },
    location: locationObj,
    history: { replaceState: () => {}, pushState: () => {} },
    crypto: { randomUUID: () => "00000000-0000-4000-8000-000000000001" },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {}
    }),
    addEventListener(type, fn) {
      (winListeners[type] = winListeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      if (!winListeners[type]) return;
      winListeners[type] = winListeners[type].filter((f) => f !== fn);
    },
    dispatchEvent: () => true,
    YL_PRODUCTS: structuredClone(FIXTURE_PRODUCTS),
    YL_CONTENT: structuredClone(FIXTURE_CONTENT),
    YL_A11y: {
      announce(msg) {
        announcements.push(String(msg));
      },
      ensureLiveRegion() {
        let el = doc.getElementById("yl-test-live-region");
        if (!el) {
          el = doc.createElement("div");
          el.id = "yl-test-live-region";
          el.setAttribute("aria-live", "polite");
          doc.body.appendChild(el);
        }
        return el;
      },
      focusQuietly: () => true,
      focusFallback: () => true,
      pickOpener: (op) => op || null,
      handoffModalDialog: () => ({ blocked: false, opener: null, dialog: null })
    }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(UTILS_SRC, ctx, { filename: "storefront-utils.js" });
  vm.runInContext(EVENT_TIME_UTILS_SRC, ctx, { filename: "event-time-utils.js" });

  return {
    ctx,
    window: sandbox,
    document: doc,
    announcements,
    appendedScripts,
    appendedLinks,
    clearedTimers,
    cleanup() {
      for (const id of timers) clearTimeout(id);
      timers.clear();
    }
  };
}

function flushMicrotasks(ticks = 6) {
  let p = Promise.resolve();
  for (let i = 0; i < ticks; i++) {
    p = p.then(() => new Promise((r) => setImmediate(r)));
  }
  return p;
}

function sampleFixtureItem() {
  const prod = FIXTURE_PRODUCTS.products.find((p) => p && p.id && p.price > 0 && !p.soldOut);
  assert.ok(prod, "fixture catalog must contain at least one in-stock priced product");
  return {
    id: prod.id,
    name: prod.name,
    price: Number(prod.price),
    qty: 1
  };
}

async function run() {
  console.log("Lazy-Chunk Resilience Unit Tests\n");

  const item = sampleFixtureItem();

  await test("PDP buyNow shows visible #yl-lazy-load-alert when cart-checkout.js fails with drawer closed, then recovers on retry", async () => {
    let checkoutAttempts = 0;
    let buyNowRuns = 0;
    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-checkout-flow.js")) {
          vm.runInContext(CART_CHECKOUT_FLOW_SRC, ctx, { filename: "cart-checkout-flow.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-checkout.js")) {
          checkoutAttempts++;
          if (checkoutAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          vm.runInContext(CART_CHECKOUT_SRC, ctx, { filename: "cart-checkout.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("checkout-utils.js")) {
          vm.runInContext(CHECKOUT_UTILS_SRC, ctx, { filename: "checkout-utils.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("buy-now.js")) {
          ctx.YL_BUY_NOW = {
            run: () => {
              buyNowRuns++;
              return Promise.resolve(true);
            }
          };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(CART_SRC, env.ctx, { filename: "cart.js" });

      // First tap: cart-checkout.js fails to load while cart drawer has never been opened
      const firstResult = await env.window.YLCart.buyNow(item);
      assert.strictEqual(firstResult, false, "buyNow should resolve false on chunk failure");

      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.ok(
        alertEl,
        "showCheckoutError must fall back to #yl-lazy-load-alert when drawer is closed"
      );
      assert.strictEqual(alertEl.getAttribute("role"), "alert");
      assert.strictEqual(alertEl.hidden, false, "#yl-lazy-load-alert must be visible");
      assert.ok(alertEl._ylHideT, "cart lazy-load alert must schedule a hide timer");
      assert.strictEqual(
        alertEl._ylHideT._ylUnrefCount,
        1,
        "cart lazy-load alert timer must call .unref() via shared helper"
      );
      assert.ok(
        alertEl.textContent.trim().length > 0,
        "alert must display a shopper-facing message"
      );
      const liveEl = env.document.getElementById("yl-test-live-region");
      assert.ok(
        liveEl && liveEl.textContent.trim().length > 0,
        "alert message must be announced via live region for screen readers"
      );

      // Retry tap: cart-checkout.js and buy-now.js load and execute
      const retryResult = await env.window.YLCart.buyNow(item);
      assert.strictEqual(retryResult, true, "buyNow retry should succeed once chunk loads");
      assert.strictEqual(checkoutAttempts, 2, "cart-checkout.js should be requested twice");
      assert.strictEqual(buyNowRuns, 1, "buy-now.run should execute on retry");
    } finally {
      env.cleanup();
    }
  });

  await test("PDP buyNow shows visible #yl-lazy-load-alert when buy-now.js fails to load, then recovers on retry", async () => {
    let buyNowAttempts = 0;
    let buyNowRuns = 0;
    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-checkout-flow.js")) {
          vm.runInContext(CART_CHECKOUT_FLOW_SRC, ctx, { filename: "cart-checkout-flow.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-checkout.js")) {
          vm.runInContext(CART_CHECKOUT_SRC, ctx, { filename: "cart-checkout.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("checkout-utils.js")) {
          vm.runInContext(CHECKOUT_UTILS_SRC, ctx, { filename: "checkout-utils.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("buy-now.js")) {
          buyNowAttempts++;
          if (buyNowAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_BUY_NOW = {
            run: () => {
              buyNowRuns++;
              return Promise.resolve(true);
            }
          };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(CART_SRC, env.ctx, { filename: "cart.js" });

      const firstResult = await env.window.YLCart.buyNow(item);
      assert.strictEqual(firstResult, false);

      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.ok(
        alertEl,
        "#yl-lazy-load-alert must render when buy-now.js fails with drawer closed"
      );
      assert.strictEqual(alertEl.getAttribute("role"), "alert");
      assert.strictEqual(alertEl.hidden, false);

      const retryResult = await env.window.YLCart.buyNow(item);
      assert.strictEqual(retryResult, true);
      assert.strictEqual(buyNowAttempts, 2);
      assert.strictEqual(buyNowRuns, 1);
    } finally {
      env.cleanup();
    }
  });

  await test("loadCartDrawer still binds and opens drawer with fallback milestones when cart-milestones.js fails", async () => {
    let drawerOpened = false;
    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-drawer.js")) {
          ctx.YL_CART_DRAWER = {
            create: () => ({
              openDrawer: () => {
                drawerOpened = true;
              },
              closeDrawer: () => {
                drawerOpened = false;
              },
              isOpen: () => drawerOpened,
              render: () => {},
              getFootEl: () => null
            })
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("modules/a11y-drawer.js")) {
          ctx.YL_A11yDrawer = {};
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-ops.js")) {
          ctx.YL_CART_OPS = { create: () => ({}) };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-milestones.js")) {
          scriptEl.dispatchEvent("error");
          return;
        }
        if (scriptEl.src.includes("cart-rewards.js")) {
          vm.runInContext(CART_REWARDS_SRC, ctx, { filename: "cart-rewards.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-pickup.js")) {
          vm.runInContext(CART_PICKUP_SRC, ctx, { filename: "cart-pickup.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("events-data.js")) {
          ctx.YL_EVENTS = { upcoming: [], past: [] };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(CART_SRC, env.ctx, { filename: "cart.js" });

      env.window.YLCart.open();
      await flushMicrotasks();

      assert.strictEqual(
        drawerOpened,
        true,
        "cart drawer must still open when optional cart-milestones.js fails"
      );
      assert.strictEqual(
        env.document.getElementById("yl-lazy-load-alert"),
        null,
        "cart-milestones.js failure must not trigger blocking cart load error alert"
      );
      const milestones = env.window.YLCart.getShippingMilestones();
      assert.ok(
        Array.isArray(milestones) && milestones.length >= 1,
        "fallback milestones must render"
      );
      assert.strictEqual(
        milestones[0].threshold,
        FIXTURE_PRODUCTS.shop.freeShippingThreshold,
        "fallback free shipping threshold should match fixture shop config"
      );
    } finally {
      env.cleanup();
    }
  });

  await test("openDrawer shows #yl-lazy-load-alert when cart-drawer.js fails and recovers cleanly on retry", async () => {
    let drawerAttempts = 0;
    let drawerOpened = false;
    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-drawer.js")) {
          drawerAttempts++;
          if (drawerAttempts <= 2) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_CART_DRAWER = {
            create: () => ({
              openDrawer: () => {
                drawerOpened = true;
              },
              closeDrawer: () => {
                drawerOpened = false;
              },
              isOpen: () => drawerOpened,
              render: () => {},
              getFootEl: () => null
            })
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("modules/a11y-drawer.js")) {
          ctx.YL_A11yDrawer = {};
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-ops.js")) {
          ctx.YL_CART_OPS = { create: () => ({}) };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-milestones.js")) {
          ctx.YL_CART_MILESTONES = {
            getShippingMilestones: () => [{ threshold: 40, reward: "Free Shipping", icon: "truck" }]
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-rewards.js")) {
          vm.runInContext(CART_REWARDS_SRC, ctx, { filename: "cart-rewards.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-pickup.js")) {
          vm.runInContext(CART_PICKUP_SRC, ctx, { filename: "cart-pickup.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("events-data.js")) {
          ctx.YL_EVENTS = { upcoming: [], past: [] };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(CART_SRC, env.ctx, { filename: "cart.js" });

      env.window.YLCart.open();
      await flushMicrotasks();

      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.ok(
        alertEl,
        "showCartLoadError must create #yl-lazy-load-alert when cart-drawer.js fails"
      );
      assert.strictEqual(alertEl.getAttribute("role"), "alert");
      assert.strictEqual(alertEl.hidden, false);
      assert.strictEqual(drawerOpened, false);
      const firstTimer = alertEl._ylHideT;
      assert.ok(firstTimer, "openDrawer failure must schedule hide timer on #yl-lazy-load-alert");
      assert.strictEqual(
        firstTimer._ylUnrefCount,
        1,
        "openDrawer failure timer must call .unref()"
      );

      // Second failure reuses the same banner, resets the prior timer, and unrefs the new one
      alertEl.hidden = true;
      env.window.YLCart.open();
      await flushMicrotasks();

      const reusedAlertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.strictEqual(reusedAlertEl, alertEl, "repeated failure must reuse #yl-lazy-load-alert");
      assert.strictEqual(reusedAlertEl.hidden, false, "repeated failure must unhide alert banner");
      assert.ok(
        env.clearedTimers.includes(firstTimer),
        "repeated failure must clear previous hide timer"
      );
      assert.ok(
        reusedAlertEl._ylHideT && reusedAlertEl._ylHideT !== firstTimer,
        "repeated failure must assign a fresh hide timer"
      );
      assert.strictEqual(
        reusedAlertEl._ylHideT._ylUnrefCount,
        1,
        "replacement hide timer must call .unref()"
      );

      env.window.YLCart.open();
      await flushMicrotasks();

      assert.strictEqual(drawerAttempts, 3, "cart-drawer.js should be retried cleanly");
      assert.strictEqual(drawerOpened, true, "drawer must open on retry");
    } finally {
      env.cleanup();
    }
  });

  await test("openEmbeddedCheckout redirects to fallbackUrl when buy-now.js fails and rethrows without fallbackUrl", async () => {
    const env = createBrowserSandbox({
      onScriptAppend(scriptEl) {
        if (scriptEl.src.includes("buy-now.js")) {
          scriptEl.dispatchEvent("error");
        }
      }
    });

    try {
      vm.runInContext(CART_CHECKOUT_SRC, env.ctx, { filename: "cart-checkout.js" });

      const stubCtx = {
        loadModule: (name, globalName) => env.window.YL_UTILS.loadModule(name, globalName),
        getStripePublishableKey: () => "pk_test_123",
        closeDrawer: () => {},
        showCheckoutError: () => {},
        genericCheckoutError: () => "Checkout unavailable",
        serverErrorCopy: (_code, _params, fb) => fb
      };

      const fallbackUrl = "https://checkout.stripe.com/c/pay/cs_test_fallback";
      const result = await env.window.YL_CART_CHECKOUT.openEmbeddedCheckout(
        stubCtx,
        "cs_test_secret_123",
        fallbackUrl
      );
      assert.strictEqual(result && result.mode, "hosted-fallback");
      assert.strictEqual(
        env.window.location,
        fallbackUrl,
        "window.location must redirect to fallbackUrl when buy-now.js fails to load"
      );

      let threw = false;
      try {
        await env.window.YL_CART_CHECKOUT.openEmbeddedCheckout(stubCtx, "cs_test_secret_123", "");
      } catch {
        threw = true;
      }
      assert.strictEqual(
        threw,
        true,
        "openEmbeddedCheckout must rethrow when no fallbackUrl exists"
      );
    } finally {
      env.cleanup();
    }
  });

  await test("ensureProductDetailsLoaded removes failed script tag on error and resolves on retry instead of hanging", async () => {
    let attempts = 0;
    const expectedDetails = { [item.id]: { ingredients: ["Shea Butter"] } };

    const env = createBrowserSandbox({
      readyState: "loading",
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("products-details-data.js")) {
          attempts++;
          if (attempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_PRODUCT_DETAILS = expectedDetails;
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      // Capture ensureProductDetailsLoaded via main.js's productCompare factory hook
      env.window.YL_PRODUCT_COMPARE = (shared) => {
        env.window.__compareShared = shared;
        return {
          initProductCompare: () => {},
          getCompareIds: () => []
        };
      };

      vm.runInContext(MAIN_SRC, env.ctx, { filename: "main.js" });

      const ensureProductDetailsLoaded = env.window.__compareShared.ensureProductDetailsLoaded;
      assert.strictEqual(typeof ensureProductDetailsLoaded, "function");

      // First call fails
      const firstRes = await ensureProductDetailsLoaded();
      assert.strictEqual(firstRes, null, "failed details load should resolve null");
      const leftover = env.document.querySelector('script[src*="products-details-data.js"]');
      assert.strictEqual(
        leftover,
        null,
        "failed products-details-data.js <script> tag must be removed from DOM on error"
      );

      // Second call must inject a fresh script and resolve instead of hanging forever
      const retryPromise = ensureProductDetailsLoaded();
      const raced = await Promise.race([
        retryPromise,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("ensureProductDetailsLoaded hung on retry")), 250)
        )
      ]);
      assert.deepStrictEqual(raced, expectedDetails, "retry must resolve with YL_PRODUCT_DETAILS");
      assert.strictEqual(attempts, 2, "products-details-data.js must be requested twice");
    } finally {
      env.cleanup();
    }
  });

  await test("main.js notifyLazyLoadError / lazyLoadFail renders #yl-lazy-load-alert on chunk failure and recovers on retry", async () => {
    let searchAttempts = 0;
    let modalOpened = false;

    const env = createBrowserSandbox({
      readyState: "loading",
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("global-search-bootstrap.js")) {
          vm.runInContext(GLOBAL_SEARCH_BOOTSTRAP_SRC, ctx, {
            filename: "global-search-bootstrap.js"
          });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("global-search.js")) {
          searchAttempts++;
          if (searchAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_GLOBAL_SEARCH = () => ({
            initGlobalSearchModal: () => {},
            openModal: () => {
              modalOpened = true;
            },
            onIndexLoaded: () => {}
          });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("search-data.js")) {
          ctx.YL_SEARCH_INDEX = { products: [], events: [], faq: [], synonyms: {} };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("medical-query-router.js")) {
          ctx.YL_MEDICAL_QUERY_ROUTER = { match: () => null };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      const modal = env.document.createElement("dialog");
      modal.id = "global-search-modal";
      const trigger = env.document.createElement("button");
      trigger.id = "globalSearchTrigger";
      env.document.body.appendChild(modal);
      env.document.body.appendChild(trigger);

      vm.runInContext(MAIN_SRC, env.ctx, { filename: "main.js" });

      // First click: global-search.js fails -> lazyLoadFail("load search") -> notifyLazyLoadError
      env.document.dispatchEvent({ type: "click", target: trigger });
      await flushMicrotasks();

      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.ok(alertEl, "notifyLazyLoadError must render #yl-lazy-load-alert");
      assert.strictEqual(alertEl.getAttribute("role"), "alert");
      assert.strictEqual(alertEl.hidden, false);
      assert.ok(alertEl._ylHideT, "notifyLazyLoadError must schedule a hide timer");
      assert.strictEqual(
        alertEl._ylHideT._ylUnrefCount,
        1,
        "notifyLazyLoadError timer must call .unref()"
      );
      assert.ok(
        /Couldn't load search right now/i.test(alertEl.textContent),
        `expected lazyLoadFail copy, got: ${alertEl.textContent}`
      );
      assert.ok(
        env.announcements.some((m) => /Couldn't load search right now/i.test(m)),
        "notifyLazyLoadError must announce via a11y.announce"
      );

      // Retry click: global-search.js loads and opens modal
      env.document.dispatchEvent({ type: "click", target: trigger });
      await flushMicrotasks();

      assert.strictEqual(searchAttempts, 2);
      assert.strictEqual(modalOpened, true, "global search modal must open on retry");
    } finally {
      env.cleanup();
    }
  });

  await test("loadCartDrawer fails visibly instead of binding a broken drawer when modules/a11y-drawer.js fails, then retries cleanly", async () => {
    let a11yAttempts = 0;
    let createCalls = 0;
    let drawerOpened = false;
    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-drawer.js")) {
          ctx.YL_CART_DRAWER = {
            create: () => {
              createCalls++;
              return {
                openDrawer: () => {
                  drawerOpened = true;
                },
                closeDrawer: () => {
                  drawerOpened = false;
                },
                isOpen: () => drawerOpened,
                render: () => {},
                getFootEl: () => null
              };
            },
            generateShareCartUrl: (items) =>
              items.length ? "https://yallternativeliving.com/shop.html?cart=ok" : ""
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("modules/a11y-drawer.js")) {
          a11yAttempts++;
          if (a11yAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_A11yDrawer = {};
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-ops.js")) {
          ctx.YL_CART_OPS = { create: () => ({}) };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-milestones.js")) {
          ctx.YL_CART_MILESTONES = {
            getShippingMilestones: () => [{ threshold: 40, reward: "Free Shipping", icon: "truck" }]
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-rewards.js")) {
          vm.runInContext(CART_REWARDS_SRC, ctx, { filename: "cart-rewards.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-pickup.js")) {
          vm.runInContext(CART_PICKUP_SRC, ctx, { filename: "cart-pickup.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("events-data.js")) {
          ctx.YL_EVENTS = { upcoming: [], past: [] };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(CART_SRC, env.ctx, { filename: "cart.js" });

      env.window.YLCart.open();
      await flushMicrotasks();

      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.ok(alertEl, "showCartLoadError must render when modules/a11y-drawer.js fails");
      assert.strictEqual(createCalls, 0, "drawer must not be bound without modules/a11y-drawer.js");
      assert.strictEqual(drawerOpened, false);

      env.window.YLCart.open();
      await flushMicrotasks();

      assert.strictEqual(a11yAttempts, 2, "modules/a11y-drawer.js must be retried cleanly");
      assert.strictEqual(createCalls, 1, "drawer binds once modules/a11y-drawer.js loads");
      assert.strictEqual(drawerOpened, true, "drawer opens on retry");
    } finally {
      env.cleanup();
    }
  });

  await test("checkout() surfaces error instead of proceeding without checkout-utils.js", async () => {
    let settled = false;
    let shownError = "";
    let checkoutAttempts = 0;
    const env = createBrowserSandbox({
      onScriptAppend(scriptEl) {
        if (scriptEl.src.includes("checkout-utils.js")) {
          checkoutAttempts++;
          scriptEl.dispatchEvent("error");
        }
      }
    });

    try {
      vm.runInContext(CART_CHECKOUT_SRC, env.ctx, { filename: "cart-checkout.js" });

      env.window.YL_CART_CHECKOUT.checkout({
        state: { items: [{ id: item.id, qty: 1 }], isPickup: false },
        isCheckoutBusy: () => false,
        invalidGiftDeliver: () => null,
        invalidGiftRecipient: () => null,
        setCheckoutStarting: () => {},
        clearRedirectGuard: () => {},
        syncCheckoutButton: () => {},
        clearCheckoutError: () => {},
        settleCheckout: () => {
          settled = true;
        },
        render: () => {},
        showCheckoutError: (msg) => {
          shownError = msg;
        },
        genericCheckoutError: () => "Checkout unavailable"
      });
      await flushMicrotasks();

      assert.strictEqual(checkoutAttempts, 1, "checkout() must attempt loading checkout-utils.js");
      assert.strictEqual(settled, true, "checkout() must settle on checkout-utils.js failure");
      assert.strictEqual(shownError, "Checkout unavailable");
    } finally {
      env.cleanup();
    }
  });

  await test("loadCheckoutUtils rejects uniformly when YL_UTILS loader is absent across checkout modules", async () => {
    const embeddedSrc = fs.readFileSync(path.join(ROOT, "assets/js/embedded-checkout.js"), "utf8");
    const expressSrc = fs.readFileSync(path.join(ROOT, "assets/js/express-checkout.js"), "utf8");

    // 1. cart-checkout.js: checkout() must reject/settle rather than resolving null
    let settled = false;
    let shownError = "";
    const env = createBrowserSandbox();
    try {
      env.window.YL_UTILS = {
        tr: (_k, _v, fb) => fb || _v,
        shipsNothing: () => false,
        clampQty: (q) => q,
        normalizeBundleVariants: () => null,
        normalizePromoCode: () => "",
        postJson: () => Promise.reject(new Error("should not post"))
      };
      env.window.YLCart = {
        normalizeGiftCardCode: (c) => c,
        getStripePublishableKey: () => "",
        serverErrorCopy: (_c, _p, fb) => fb
      };
      delete env.window.YL_CHECKOUT_UTILS;
      vm.runInContext(CART_CHECKOUT_SRC, env.ctx, { filename: "cart-checkout.js" });
      env.window.YL_CART_CHECKOUT.checkout({
        state: { items: [{ id: item.id, qty: 1 }], isPickup: false },
        isCheckoutBusy: () => false,
        invalidGiftDeliver: () => null,
        invalidGiftRecipient: () => null,
        setCheckoutStarting: () => {},
        clearRedirectGuard: () => {},
        syncCheckoutButton: () => {},
        clearCheckoutError: () => {},
        settleCheckout: () => {
          settled = true;
        },
        render: () => {},
        showCheckoutError: (msg) => {
          shownError = msg;
        },
        genericCheckoutError: () => "Checkout unavailable"
      });
      await flushMicrotasks();
      assert.strictEqual(settled, true, "cart-checkout settles when YL_UTILS has no loader");
      assert.strictEqual(shownError, "Checkout unavailable");

      // 2. embedded-checkout.js: rejects with canonical error
      vm.runInContext(embeddedSrc, env.ctx, { filename: "embedded-checkout.js" });
      let embeddedErr = "";
      try {
        await env.window.YL_EMBEDDED_CHECKOUT.open("pk_test_1234567890", "cs_secret_123");
      } catch (e) {
        embeddedErr = e && e.message;
      }
      assert.strictEqual(
        embeddedErr,
        "Checkout utilities unavailable",
        "embedded-checkout rejects with canonical error when loader is unavailable"
      );

      // 3. express-checkout.js: rejects with canonical error
      vm.runInContext(expressSrc, env.ctx, { filename: "express-checkout.js" });
      let expressErr = "";
      try {
        await env.window.YL_EXPRESS_CHECKOUT.loadStripeJs();
      } catch (e) {
        expressErr = e && e.message;
      }
      assert.strictEqual(
        expressErr,
        "Checkout utilities unavailable",
        "express-checkout rejects with canonical error when loader is unavailable"
      );
    } finally {
      env.cleanup();
    }
  });

  await test("openLightbox shows #yl-lazy-load-alert when lightbox.js fails, retries cleanly, and does not reopen after close", async () => {
    let lbAttempts = 0;
    let openCalls = 0;
    let capturedOnClose = null;
    const env = createBrowserSandbox({
      readyState: "loading",
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("lightbox.js")) {
          lbAttempts++;
          if (lbAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_LIGHTBOX = (deps) => {
            capturedOnClose = deps.onClose;
            return {
              open: () => {
                openCalls++;
              }
            };
          };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(MAIN_SRC, env.ctx, { filename: "main.js" });

      env.window.openLightbox(["/assets/img/a.jpg"], "/assets/img/a.jpg");
      await flushMicrotasks();

      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.ok(alertEl, "lightbox.js failure must render #yl-lazy-load-alert");
      assert.strictEqual(openCalls, 0);

      env.window.openLightbox(["/assets/img/a.jpg"], "/assets/img/a.jpg");
      await flushMicrotasks();

      assert.strictEqual(lbAttempts, 2, "lightbox.js must retry cleanly");
      assert.strictEqual(openCalls, 1, "lightbox must open on retry");
      assert.strictEqual(typeof capturedOnClose, "function", "lightbox receives onClose hook");
    } finally {
      env.cleanup();
    }
  });

  await test("ensureSearchIndexLoaded retries events-data.js and refreshes search-data.js after transient events-data failure", async () => {
    let eventsAttempts = 0;
    let searchAttempts = 0;
    const env = createBrowserSandbox({
      readyState: "loading",
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("global-search-bootstrap.js")) {
          vm.runInContext(GLOBAL_SEARCH_BOOTSTRAP_SRC, ctx, {
            filename: "global-search-bootstrap.js"
          });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("events-data.js")) {
          eventsAttempts++;
          if (eventsAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_EVENTS = { upcoming: [{ id: "ev1", name: "Landrum Market" }], past: [] };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("events-past-data.js")) {
          ctx.YL_EVENTS_PAST = [];
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("search-data.js")) {
          searchAttempts++;
          ctx.YL_SEARCH_INDEX = {
            products: [],
            events: ctx.YL_EVENTS ? ctx.YL_EVENTS.upcoming : [],
            faq: [],
            synonyms: {}
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("medical-query-router.js")) {
          ctx.YL_MEDICAL_QUERY_ROUTER = { match: () => null };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      let capturedEnsureSearch = null;
      env.window.YL_GLOBAL_SEARCH = (shared) => {
        capturedEnsureSearch = shared.ensureSearchIndexLoaded;
        return {
          initGlobalSearchModal: () => {},
          openModal: () => {},
          onIndexLoaded: () => {}
        };
      };
      vm.runInContext(MAIN_SRC, env.ctx, { filename: "main.js" });
      const modal = env.document.createElement("dialog");
      modal.id = "global-search-modal";
      const trigger = env.document.createElement("button");
      trigger.id = "globalSearchTrigger";
      env.document.body.appendChild(modal);
      env.document.body.appendChild(trigger);

      env.document.dispatchEvent({ type: "click", target: trigger });
      await flushMicrotasks();
      assert.strictEqual(eventsAttempts, 1);
      assert.strictEqual(searchAttempts, 1);
      assert.strictEqual(env.window.YL_SEARCH_INDEX.events.length, 0);
      assert.strictEqual(typeof capturedEnsureSearch, "function");

      await capturedEnsureSearch();
      assert.strictEqual(eventsAttempts, 2, "retry must reload events-data.js");
      assert.strictEqual(searchAttempts, 2, "retry must reload search-data.js with events");
      assert.strictEqual(env.window.YL_SEARCH_INDEX.events.length, 1);
    } finally {
      env.cleanup();
    }
  });

  await test("ensureSearchIndexLoaded removes failed or empty search-data.js tags, falls back to YL_PRODUCTS, and retries cleanly", async () => {
    let searchAttempts = 0;
    const searchScripts = [];
    const env = createBrowserSandbox({
      readyState: "loading",
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("global-search-bootstrap.js")) {
          vm.runInContext(GLOBAL_SEARCH_BOOTSTRAP_SRC, ctx, {
            filename: "global-search-bootstrap.js"
          });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("global-search.js")) {
          vm.runInContext(GLOBAL_SEARCH_SRC, ctx, { filename: "global-search.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("events-data.js")) {
          ctx.YL_EVENTS = { upcoming: [], past: [] };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("events-past-data.js")) {
          ctx.YL_EVENTS_PAST = [];
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("search-data.js")) {
          searchAttempts++;
          searchScripts.push(scriptEl);
          if (searchAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          if (searchAttempts === 2) {
            // Simulate empty/corrupt response that fires load without setting YL_SEARCH_INDEX
            scriptEl.dispatchEvent("load");
            return;
          }
          ctx.YL_SEARCH_INDEX = {
            version: "test-v2",
            products: FIXTURE_PRODUCTS.products,
            journal: [],
            events: [],
            faq: [],
            synonyms: {}
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("medical-query-router.js")) {
          ctx.YL_MEDICAL_QUERY_ROUTER = { match: () => null };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      env.window.YL_PRODUCTS = FIXTURE_PRODUCTS;
      let capturedEnsureSearch = null;
      let capturedBootstrapGetIndex = null;
      vm.runInContext(GLOBAL_SEARCH_SRC, env.ctx, { filename: "global-search.js" });
      const realGlobalSearch = env.window.YL_GLOBAL_SEARCH;
      env.window.YL_GLOBAL_SEARCH = (shared) => {
        capturedEnsureSearch = shared.ensureSearchIndexLoaded;
        const inst = realGlobalSearch(shared);
        capturedBootstrapGetIndex = inst.getSearchIndex;
        return inst;
      };
      vm.runInContext(MAIN_SRC, env.ctx, { filename: "main.js" });

      const modal = env.document.createElement("dialog");
      modal.id = "global-search-modal";
      const trigger = env.document.createElement("button");
      trigger.id = "globalSearchTrigger";
      env.document.body.appendChild(modal);
      env.document.body.appendChild(trigger);

      // Attempt 1: search-data.js errors -> failed script tag removed, fallback returns YL_PRODUCTS.products
      env.document.dispatchEvent({ type: "click", target: trigger });
      await flushMicrotasks();
      assert.strictEqual(searchAttempts, 1, "attempt 1 must inject search-data.js");
      assert.strictEqual(
        searchScripts[0].parentNode,
        null,
        "failed search-data.js script element must be removed from DOM"
      );
      assert.strictEqual(
        env.document.querySelector('script[src*="search-data.js"]'),
        null,
        "no stale search-data.js script element may remain in DOM after error"
      );
      assert.strictEqual(env.window.YL_SEARCH_INDEX, undefined);
      assert.strictEqual(typeof capturedEnsureSearch, "function");

      const fallbackIdx1 = capturedBootstrapGetIndex();
      assert.strictEqual(fallbackIdx1.version, "fallback");
      assert.deepStrictEqual(
        Array.from(fallbackIdx1.products),
        FIXTURE_PRODUCTS.products,
        "global-search.js fallback must read YL_PRODUCTS.products"
      );

      // Attempt 2: search-data.js fires load without setting YL_SEARCH_INDEX -> removed & returns fallback
      const fallbackIdx2 = await capturedEnsureSearch();
      assert.strictEqual(searchAttempts, 2, "attempt 2 must inject a fresh search-data.js tag");
      assert.notStrictEqual(searchScripts[1], searchScripts[0]);
      assert.strictEqual(
        searchScripts[1].parentNode,
        null,
        "empty search-data.js script element must be removed from DOM"
      );
      assert.strictEqual(fallbackIdx2.version, "fallback");
      assert.deepStrictEqual(
        Array.from(fallbackIdx2.products),
        FIXTURE_PRODUCTS.products,
        "fallback after empty load must return YL_PRODUCTS.products"
      );

      // Attempt 3: search-data.js succeeds -> fresh script stays in DOM and populates YL_SEARCH_INDEX
      const loadedIdx = await capturedEnsureSearch();
      assert.strictEqual(searchAttempts, 3, "attempt 3 must inject a fresh search-data.js tag");
      assert.notStrictEqual(searchScripts[2], searchScripts[1]);
      assert.notStrictEqual(
        searchScripts[2].parentNode,
        null,
        "successful search-data.js script element stays attached"
      );
      assert.strictEqual(loadedIdx, env.window.YL_SEARCH_INDEX);
      assert.strictEqual(loadedIdx.version, "test-v2");
      assert.strictEqual(loadedIdx.products.length, FIXTURE_PRODUCTS.products.length);
    } finally {
      env.cleanup();
    }
  });

  await test("getSearchIndex fallback handles YL_PRODUCTS object, array, missing, and non-array shapes", async () => {
    const env = createBrowserSandbox();
    try {
      vm.runInContext(GLOBAL_SEARCH_BOOTSTRAP_SRC, env.ctx, {
        filename: "global-search-bootstrap.js"
      });
      const bootstrap = env.window.YL_GLOBAL_SEARCH_BOOTSTRAP({});

      env.window.YL_PRODUCTS = FIXTURE_PRODUCTS;
      assert.deepStrictEqual(
        Array.from(bootstrap.getSearchIndex().products),
        FIXTURE_PRODUCTS.products,
        "bootstrap fallback reads YL_PRODUCTS.products object shape"
      );

      env.window.YL_PRODUCTS = FIXTURE_PRODUCTS.products;
      assert.deepStrictEqual(
        Array.from(bootstrap.getSearchIndex().products),
        FIXTURE_PRODUCTS.products,
        "bootstrap fallback reads YL_PRODUCTS direct array shape"
      );

      env.window.YL_PRODUCTS = { products: "not-an-array" };
      assert.deepStrictEqual(
        Array.from(bootstrap.getSearchIndex().products),
        [],
        "bootstrap fallback returns [] for non-array YL_PRODUCTS.products"
      );

      delete env.window.YL_PRODUCTS;
      assert.deepStrictEqual(
        Array.from(bootstrap.getSearchIndex().products),
        [],
        "bootstrap fallback returns [] when YL_PRODUCTS is missing"
      );
    } finally {
      env.cleanup();
    }
  });

  await test("loadCartDrawer shows #yl-lazy-load-alert when cart-ops.js fails while cart-drawer.js succeeds, then retries cleanly", async () => {
    let cartOpsAttempts = 0;
    let createCalls = 0;
    let drawerOpened = false;
    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-drawer.js")) {
          ctx.YL_CART_DRAWER = {
            create: () => {
              createCalls++;
              return {
                openDrawer: () => {
                  drawerOpened = true;
                },
                closeDrawer: () => {
                  drawerOpened = false;
                },
                isOpen: () => drawerOpened,
                render: () => {},
                getFootEl: () => null
              };
            }
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("modules/a11y-drawer.js")) {
          ctx.YL_A11yDrawer = {};
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-ops.js")) {
          cartOpsAttempts++;
          if (cartOpsAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_CART_OPS = { create: () => ({}) };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-milestones.js")) {
          ctx.YL_CART_MILESTONES = {
            getShippingMilestones: () => [{ threshold: 40, reward: "Free Shipping", icon: "truck" }]
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-rewards.js")) {
          vm.runInContext(CART_REWARDS_SRC, ctx, { filename: "cart-rewards.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-pickup.js")) {
          vm.runInContext(CART_PICKUP_SRC, ctx, { filename: "cart-pickup.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("events-data.js")) {
          ctx.YL_EVENTS = { upcoming: [], past: [] };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(CART_SRC, env.ctx, { filename: "cart.js" });

      env.window.YLCart.open();
      await flushMicrotasks();

      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.ok(
        alertEl,
        "showCartLoadError must create #yl-lazy-load-alert when cart-ops.js fails"
      );
      assert.strictEqual(alertEl.getAttribute("role"), "alert");
      assert.strictEqual(alertEl.hidden, false);
      assert.ok(
        /Couldn't open your cart right now/i.test(alertEl.textContent),
        `expected cart load error copy, got: ${alertEl.textContent}`
      );
      assert.ok(
        alertEl._ylHideT && alertEl._ylHideT._ylUnrefCount === 1,
        "cart-ops.js failure must schedule an unref'd hide timer on #yl-lazy-load-alert"
      );
      assert.strictEqual(createCalls, 0, "drawer must not bind when cart-ops.js fails");
      assert.strictEqual(drawerOpened, false, "drawer must stay closed when cart-ops.js fails");

      env.window.YLCart.open();
      await flushMicrotasks();

      assert.strictEqual(cartOpsAttempts, 2, "cart-ops.js must be retried cleanly");
      assert.strictEqual(createCalls, 1, "drawer binds once cart-ops.js loads");
      assert.strictEqual(drawerOpened, true, "drawer opens on retry");
    } finally {
      env.cleanup();
    }
  });

  await test("main.js .nav-toggle shows #yl-lazy-load-alert when mobile-nav.js fails and recovers on retry", async () => {
    let mobileNavAttempts = 0;
    let toggleCalls = 0;
    const env = createBrowserSandbox({
      readyState: "loading",
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("mobile-nav.js")) {
          mobileNavAttempts++;
          if (mobileNavAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_MOBILE_NAV = () => ({
            toggle: () => {
              toggleCalls++;
            },
            closeNav: () => {},
            syncNavInert: () => {},
            syncOpenNavSheet: () => {}
          });
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      const navToggle = env.document.createElement("button");
      navToggle.className = "nav-toggle";
      const navLinks = env.document.createElement("ul");
      navLinks.className = "nav-links";
      env.document.body.appendChild(navToggle);
      env.document.body.appendChild(navLinks);

      vm.runInContext(MAIN_SRC, env.ctx, { filename: "main.js" });

      navToggle.dispatchEvent({ type: "click" });
      await flushMicrotasks();

      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.ok(alertEl, "mobile-nav.js failure must render #yl-lazy-load-alert");
      assert.strictEqual(alertEl.getAttribute("role"), "alert");
      assert.strictEqual(alertEl.hidden, false);
      assert.ok(
        /Couldn't open the menu right now/i.test(alertEl.textContent),
        `expected menu lazyLoadFail copy, got: ${alertEl.textContent}`
      );
      assert.ok(
        env.announcements.some((m) => /Couldn't open the menu right now/i.test(m)),
        "mobile-nav.js failure must announce via a11y.announce"
      );
      assert.strictEqual(toggleCalls, 0);

      navToggle.dispatchEvent({ type: "click" });
      await flushMicrotasks();

      assert.strictEqual(mobileNavAttempts, 2, "mobile-nav.js must retry cleanly");
      assert.strictEqual(toggleCalls, 1, "mobileNav.toggle() must execute on retry");
    } finally {
      env.cleanup();
    }
  });

  await test("main.js .footer-signup-form shows #yl-lazy-load-alert when newsletter-signup.js fails and recovers on retry", async () => {
    let newsletterAttempts = 0;
    let handleSubmitCalls = 0;
    let lastSubmittedForm = null;
    const env = createBrowserSandbox({
      readyState: "loading",
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("newsletter-signup.js")) {
          newsletterAttempts++;
          if (newsletterAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_NEWSLETTER_SIGNUP = () => ({
            handleSubmit: (f) => {
              handleSubmitCalls++;
              lastSubmittedForm = f;
            }
          });
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      const form = env.document.createElement("form");
      form.className = "footer-signup-form";
      const hp = env.document.createElement("input");
      hp.setAttribute("name", "footer_website");
      hp.value = "";
      form.appendChild(hp);
      env.document.body.appendChild(form);

      vm.runInContext(MAIN_SRC, env.ctx, { filename: "main.js" });

      let prevented = 0;
      form.dispatchEvent({
        type: "submit",
        preventDefault() {
          prevented++;
        }
      });
      await flushMicrotasks();

      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.strictEqual(prevented, 1, "submit handler must prevent native form submit");
      assert.ok(alertEl, "newsletter-signup.js failure must render #yl-lazy-load-alert");
      assert.strictEqual(alertEl.getAttribute("role"), "alert");
      assert.strictEqual(alertEl.hidden, false);
      assert.ok(
        /Couldn't subscribe to the newsletter right now/i.test(alertEl.textContent),
        `expected newsletter lazyLoadFail copy, got: ${alertEl.textContent}`
      );
      assert.ok(
        env.announcements.some((m) => /Couldn't subscribe to the newsletter right now/i.test(m)),
        "newsletter-signup.js failure must announce via a11y.announce"
      );
      assert.strictEqual(handleSubmitCalls, 0);

      form.dispatchEvent({
        type: "submit",
        preventDefault() {
          prevented++;
        }
      });
      await flushMicrotasks();

      assert.strictEqual(newsletterAttempts, 2, "newsletter-signup.js must retry cleanly");
      assert.strictEqual(handleSubmitCalls, 1, "newsletterSignup.handleSubmit() must run on retry");
      assert.strictEqual(lastSubmittedForm, form);
    } finally {
      env.cleanup();
    }
  });

  await test("promo-banner.js failure degrades safely in cart.js runPromo() and alerts + retries in cart-drawer.js promo toggle", async () => {
    // 1. cart.js runPromo() fallback & retry
    let cartPromoAttempts = 0;
    let checkAndApplyArgs = null;
    let syncCalls = 0;
    const cartEnv = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-promo.js")) {
          vm.runInContext(CART_PROMO_SRC, ctx, { filename: "cart-promo.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-rewards.js")) {
          vm.runInContext(CART_REWARDS_SRC, ctx, { filename: "cart-rewards.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("promo-banner.js")) {
          cartPromoAttempts++;
          if (cartPromoAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_PROMO_BANNER = {
            checkAndApply: (code, showErr) => {
              checkAndApplyArgs = { code, showErr };
              return Promise.resolve(true);
            },
            sync: () => {
              syncCalls++;
            },
            resolvePdpPromo: () => Promise.resolve({ discountCode: "SAVE10", notice: "10% off" })
          };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      cartEnv.window.YL_CONTENT.site = {
        ...(cartEnv.window.YL_CONTENT.site || {}),
        enablePromoCodes: true
      };
      vm.runInContext(CART_SRC, cartEnv.ctx, { filename: "cart.js" });

      const firstRes = await cartEnv.window.YLCart.checkAndApplyPromoCode("SAVE10", true);
      assert.strictEqual(
        firstRes,
        false,
        "checkAndApplyPromoCode must resolve false via runPromo() fallback when promo-banner.js fails"
      );
      assert.strictEqual(cartPromoAttempts, 1);

      const retryRes = await cartEnv.window.YLCart.checkAndApplyPromoCode("SAVE10", true);
      assert.strictEqual(retryRes, true, "checkAndApplyPromoCode must succeed on retry");
      assert.strictEqual(cartPromoAttempts, 2, "promo-banner.js must retry cleanly in cart.js");
      assert.deepStrictEqual(checkAndApplyArgs, { code: "SAVE10", showErr: true });

      assert.strictEqual(
        cartEnv.window.YLCart.applyPromoCode({ code: "SAVE10", kind: "percent", percentOff: 10 }),
        true,
        "applyPromoCode should accept normalized percent verdict"
      );
      await flushMicrotasks();
      assert.ok(syncCalls >= 1, "syncPromoBanner must invoke loaded promo-banner.sync()");
    } finally {
      cartEnv.cleanup();
    }

    // 2. cart-drawer.js .yl-cart-promo-toggle failure alert & retry recovery (wired through real cart.js)
    let drawerPromoAttempts = 0;
    let promoControlsBound = 0;
    const drawerEnv = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-drawer.js")) {
          vm.runInContext(CART_DRAWER_SRC, ctx, { filename: "cart-drawer.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-options.js")) {
          vm.runInContext(CART_OPTIONS_SRC, ctx, { filename: "cart-options.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("modules/a11y-drawer.js")) {
          ctx.YL_A11yDrawer = {
            bindPopoverDrawer: () => {},
            captureScroll: () => null,
            restoreScroll: () => {}
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-ops.js")) {
          ctx.YL_CART_OPS = { create: () => ({}) };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-milestones.js")) {
          ctx.YL_CART_MILESTONES = {
            getShippingMilestones: () => [{ threshold: 40, reward: "Free Shipping", icon: "truck" }]
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-rewards.js")) {
          vm.runInContext(CART_REWARDS_SRC, ctx, { filename: "cart-rewards.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-pickup.js")) {
          vm.runInContext(CART_PICKUP_SRC, ctx, { filename: "cart-pickup.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-options.js")) {
          vm.runInContext(CART_OPTIONS_SRC, ctx, { filename: "cart-options.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("events-data.js")) {
          ctx.YL_EVENTS = { upcoming: [], past: [] };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("promo-banner.js")) {
          drawerPromoAttempts++;
          if (drawerPromoAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_PROMO_BANNER = {
            promoSectionHTML: () =>
              '<div class="yl-cart-giftcard-wrap yl-cart-promo-wrap"><input class="yl-cart-promo-input" /></div>',
            bindPromoControls: () => {
              promoControlsBound++;
            },
            sync: () => {}
          };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      drawerEnv.window.YL_CONTENT.site = {
        ...(drawerEnv.window.YL_CONTENT.site || {}),
        enablePromoCodes: true
      };
      vm.runInContext(CART_SRC, drawerEnv.ctx, { filename: "cart.js" });

      drawerEnv.window.YLCart.add({ id: item.id, name: item.name, price: item.price, qty: 1 });
      drawerEnv.window.YLCart.open();
      await flushMicrotasks();

      const footEl = drawerEnv.document.getElementById("yl-cart-foot");
      const optsToggle = footEl && footEl.querySelector(".yl-cart-options-toggle");
      if (optsToggle) {
        optsToggle.dispatchEvent({ type: "click" });
        await flushMicrotasks();
      }
      const promoToggle = footEl && footEl.querySelector(".yl-cart-promo-toggle");
      assert.ok(promoToggle, "cart-drawer must render .yl-cart-promo-toggle when promos enabled");

      // First click: promo-banner.js fails -> #yl-lazy-load-alert shown and promo input not rendered
      promoToggle.dispatchEvent({ type: "click" });
      await flushMicrotasks();

      const alertEl = drawerEnv.document.getElementById("yl-lazy-load-alert");
      assert.strictEqual(drawerPromoAttempts, 1);
      assert.strictEqual(
        footEl.querySelector(".yl-cart-promo-input"),
        null,
        "promo input must not render on load failure"
      );
      assert.ok(alertEl, "promo toggle failure must render #yl-lazy-load-alert");
      assert.strictEqual(alertEl.getAttribute("role"), "alert");
      assert.strictEqual(alertEl.hidden, false);
      assert.ok(
        /Couldn't load promo codes right now/i.test(alertEl.textContent),
        `expected promo load error copy, got: ${alertEl.textContent}`
      );

      // Retry click: promo-banner.js loads, renders promo input, and binds promo controls
      promoToggle.dispatchEvent({ type: "click" });
      await flushMicrotasks();

      assert.strictEqual(drawerPromoAttempts, 2, "promo-banner.js must retry cleanly");
      assert.ok(
        footEl.querySelector(".yl-cart-promo-input"),
        "retry must re-render and display .yl-cart-promo-input"
      );
      assert.ok(promoControlsBound >= 1, "retry must bind promo controls once promo-banner loads");
    } finally {
      drawerEnv.cleanup();
    }
  });

  await test("cart-saved.js and cart-subscribe.js fail safely on initial open and retry with render() on openDrawer() and loadCartDrawer() reopen", async () => {
    // 1. openDrawer() reopen branch (if (dm))
    let savedAttempts = 0;
    let subscribeAttempts = 0;
    let drawerOpened = false;
    let renderCalls = 0;
    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-drawer.js")) {
          ctx.YL_CART_DRAWER = {
            create: () => ({
              openDrawer: () => {
                drawerOpened = true;
              },
              closeDrawer: () => {
                drawerOpened = false;
              },
              isOpen: () => drawerOpened,
              render: () => {
                renderCalls++;
              },
              getFootEl: () => null
            })
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("modules/a11y-drawer.js")) {
          ctx.YL_A11yDrawer = {};
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-ops.js")) {
          ctx.YL_CART_OPS = { create: () => ({}) };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-milestones.js")) {
          ctx.YL_CART_MILESTONES = {
            getShippingMilestones: () => [{ threshold: 40, reward: "Free Shipping", icon: "truck" }]
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-rewards.js")) {
          vm.runInContext(CART_REWARDS_SRC, ctx, { filename: "cart-rewards.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-pickup.js")) {
          vm.runInContext(CART_PICKUP_SRC, ctx, { filename: "cart-pickup.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("events-data.js")) {
          ctx.YL_EVENTS = { upcoming: [], past: [] };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("products-details-data.js")) {
          ctx.YL_PRODUCT_DETAILS = {};
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-saved.js")) {
          savedAttempts++;
          if (savedAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_CART_SAVED = { savedForLaterHTML: () => "", actSaved: () => {} };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-subscribe.js")) {
          subscribeAttempts++;
          if (subscribeAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_CART_SUBSCRIBE = {
            isSubscribableItem: () => true,
            renderLineControl: () => "",
            intervalLabel: (k) => k
          };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(CART_SRC, env.ctx, { filename: "cart.js" });

      env.window.YLCart.open();
      await flushMicrotasks();

      assert.strictEqual(
        drawerOpened,
        true,
        "drawer must still open when cart-saved.js and cart-subscribe.js fail on first boot"
      );
      assert.strictEqual(
        env.document.getElementById("yl-lazy-load-alert"),
        null,
        "optional cart-saved/cart-subscribe failures must not trigger #yl-lazy-load-alert"
      );
      assert.strictEqual(savedAttempts, 1, "cart-saved.js should be attempted on initial open");
      assert.strictEqual(
        subscribeAttempts,
        1,
        "cart-subscribe.js should be attempted on initial open"
      );
      assert.strictEqual(env.window.YL_CART_SAVED, undefined);
      assert.strictEqual(env.window.YL_CART_SUBSCRIBE, undefined);

      // Close and reopen via openDrawer() (if (dm) branch)
      env.window.YLCart.close();
      assert.strictEqual(drawerOpened, false);
      const rendersBeforeReopen = renderCalls;

      env.window.YLCart.open();
      await flushMicrotasks();

      assert.strictEqual(drawerOpened, true, "drawer must reopen cleanly");
      assert.strictEqual(savedAttempts, 2, "openDrawer() reopen must retry cart-saved.js");
      assert.strictEqual(subscribeAttempts, 2, "openDrawer() reopen must retry cart-subscribe.js");
      assert.ok(env.window.YL_CART_SAVED, "YL_CART_SAVED must be populated after reopen retry");
      assert.ok(
        env.window.YL_CART_SUBSCRIBE,
        "YL_CART_SUBSCRIBE must be populated after reopen retry"
      );
      assert.ok(
        renderCalls >= rendersBeforeReopen + 2,
        `expected render() to run when retried modules resolve while drawerCtrl is bound (before=${rendersBeforeReopen}, after=${renderCalls})`
      );
    } finally {
      env.cleanup();
    }

    // 2. loadCartDrawer() reopen branch (if (existing) via whenDrawerReady())
    let readySavedAttempts = 0;
    let readySubscribeAttempts = 0;
    let readyRenderCalls = 0;
    let readyDrawerOpened = false;
    const readyEnv = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-drawer.js")) {
          ctx.YL_CART_DRAWER = {
            create: () => ({
              openDrawer: () => {
                readyDrawerOpened = true;
              },
              closeDrawer: () => {
                readyDrawerOpened = false;
              },
              isOpen: () => readyDrawerOpened,
              render: () => {
                readyRenderCalls++;
              },
              getFootEl: () => null
            })
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("modules/a11y-drawer.js")) {
          ctx.YL_A11yDrawer = {};
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-ops.js")) {
          ctx.YL_CART_OPS = { create: () => ({}) };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-milestones.js")) {
          ctx.YL_CART_MILESTONES = {
            getShippingMilestones: () => [{ threshold: 40, reward: "Free Shipping", icon: "truck" }]
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-rewards.js")) {
          vm.runInContext(CART_REWARDS_SRC, ctx, { filename: "cart-rewards.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-pickup.js")) {
          vm.runInContext(CART_PICKUP_SRC, ctx, { filename: "cart-pickup.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("events-data.js")) {
          ctx.YL_EVENTS = { upcoming: [], past: [] };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("products-details-data.js")) {
          ctx.YL_PRODUCT_DETAILS = {};
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-saved.js")) {
          readySavedAttempts++;
          if (readySavedAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_CART_SAVED = { savedForLaterHTML: () => "", actSaved: () => {} };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-subscribe.js")) {
          readySubscribeAttempts++;
          if (readySubscribeAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_CART_SUBSCRIBE = { isSubscribableItem: () => true, renderLineControl: () => "" };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(CART_SRC, readyEnv.ctx, { filename: "cart.js" });

      await readyEnv.window.YLCart.whenDrawerReady();
      await flushMicrotasks();
      assert.strictEqual(readySavedAttempts, 1);
      assert.strictEqual(readySubscribeAttempts, 1);

      const rendersBefore = readyRenderCalls;
      await readyEnv.window.YLCart.whenDrawerReady();
      await flushMicrotasks();

      assert.strictEqual(
        readySavedAttempts,
        2,
        "loadCartDrawer() if (existing) branch must retry cart-saved.js"
      );
      assert.strictEqual(
        readySubscribeAttempts,
        2,
        "loadCartDrawer() if (existing) branch must retry cart-subscribe.js"
      );
      assert.ok(readyEnv.window.YL_CART_SAVED);
      assert.ok(readyEnv.window.YL_CART_SUBSCRIBE);
      assert.ok(
        readyRenderCalls >= rendersBefore + 2,
        "loadCartDrawer() retries must call render() when drawerCtrl is bound"
      );
    } finally {
      readyEnv.cleanup();
    }
  });

  await test("main.js welcome offer trigger shows #yl-lazy-load-alert when welcome-modal.js fails and recovers on second click", async () => {
    let welcomeAttempts = 0;
    let openCalls = 0;
    let lastOpener = null;
    const env = createBrowserSandbox({
      readyState: "loading",
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("welcome-pill.js")) {
          vm.runInContext(WELCOME_PILL_SRC, ctx, { filename: "welcome-pill.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("welcome-modal.js")) {
          welcomeAttempts++;
          if (welcomeAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_WELCOME_MODAL = () => ({
            open: (opener) => {
              openCalls++;
              lastOpener = opener;
            }
          });
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      env.window.YL_CONTENT.site = {
        ...(env.window.YL_CONTENT.site || {}),
        welcomeOffer: { enabled: true, pillLabel: "Get 10% Off" }
      };

      vm.runInContext(MAIN_SRC, env.ctx, { filename: "main.js" });

      const trigger = env.document.querySelector("[data-welcome-trigger]");
      assert.ok(trigger, "initWelcomeOfferPill must create [data-welcome-trigger] button");

      // First click: welcome-modal.js fails
      env.document.dispatchEvent({ type: "click", target: trigger });
      await flushMicrotasks();

      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.strictEqual(welcomeAttempts, 1);
      assert.strictEqual(openCalls, 0);
      assert.ok(alertEl, "welcome-modal.js failure must render #yl-lazy-load-alert");
      assert.strictEqual(alertEl.getAttribute("role"), "alert");
      assert.strictEqual(alertEl.hidden, false);
      assert.ok(
        /Couldn't open the welcome offer right now/i.test(alertEl.textContent),
        `expected welcome offer lazyLoadFail copy, got: ${alertEl.textContent}`
      );
      assert.ok(
        env.announcements.some((m) => /Couldn't open the welcome offer right now/i.test(m)),
        "welcome-modal.js failure must announce via a11y.announce"
      );

      // Second click: welcome-modal.js loads and opens modal
      env.document.dispatchEvent({ type: "click", target: trigger });
      await flushMicrotasks();

      assert.strictEqual(welcomeAttempts, 2, "welcome-modal.js must retry cleanly on second click");
      assert.strictEqual(openCalls, 1, "welcomeModal.open() must execute on retry");
      assert.strictEqual(lastOpener, trigger);
    } finally {
      env.cleanup();
    }
  });

  await test("scent-alternatives.js failure degrades cleanly in pdp-engine.js and restock-modal.js without unhandled rejections", async () => {
    let altAttempts = 0;
    let pdpMountCalls = 0;
    let modalRenderCalls = 0;
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);

    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("scent-alternatives.js")) {
          altAttempts++;
          if (altAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_SCENT_ALTS = {
            mountPdpAlternatives: () => {
              pdpMountCalls++;
            },
            renderModalAlternatives: () => {
              modalRenderCalls++;
            }
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("products-details-data.js")) {
          ctx.YL_PRODUCT_DETAILS = {};
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(PDP_ENGINE_SRC, env.ctx, { filename: "pdp-engine.js" });
      vm.runInContext(RESTOCK_MODAL_SRC, env.ctx, { filename: "restock-modal.js" });

      const prod = { ...FIXTURE_PRODUCTS.products[0], inStock: false, stock: 0 };
      const productMap = new Map([[prod.id, prod]]);
      const loadScentAlts = () =>
        env.window.YL_UTILS.loadModule("scent-alternatives", "YL_SCENT_ALTS");

      // 1. pdp-engine.js applyLiveStockToPdp() -> syncPdpAlternatives()
      const addBtn = env.document.createElement("button");
      addBtn.id = "pdpAddToCart";
      addBtn.className = "pdp-cta-btn yl-add-item";
      env.document.body.appendChild(addBtn);

      const pdpEngine = env.window.YL_PDP_ENGINE({
        byId: (id) => env.document.getElementById(id),
        qs: (sel) => env.document.querySelector(sel),
        qsa: (sel) => env.document.querySelectorAll(sel),
        getProductMap: () => productMap,
        rootAbsImage: (p) => p,
        tr: (_k, fb) => fb,
        loadScentAlts
      });

      pdpEngine.applyLiveStockToPdp(prod);
      await flushMicrotasks();

      assert.strictEqual(altAttempts, 1, "scent-alternatives.js should be requested once");
      assert.strictEqual(pdpMountCalls, 0);
      assert.strictEqual(
        env.document.querySelector('script[src*="scent-alternatives.js"]'),
        null,
        "failed scent-alternatives.js <script> tag must be removed so later retries work"
      );
      assert.strictEqual(
        env.document.getElementById("yl-lazy-load-alert"),
        null,
        "optional scent-alternatives.js failure must not show #yl-lazy-load-alert"
      );

      // 2. restock-modal.js populateAlts() via form submit (fails or retries cleanly)
      const modal = env.document.createElement("dialog");
      modal.id = "restock-alert-modal";
      modal.showModal = () => {
        modal.open = true;
      };
      modal.close = () => {
        modal.open = false;
      };
      const form = env.document.createElement("form");
      form.id = "restockAlertForm";
      form.reset = () => {};
      const emailInput = env.document.createElement("input");
      emailInput.id = "restock-email-input";
      emailInput.value = "shopper@example.com";
      const errSpan = env.document.createElement("span");
      errSpan.id = "restockEmailError";
      const successMsg = env.document.createElement("div");
      successMsg.id = "restockSuccessMessage";
      successMsg.hidden = true;
      const submitBtn = env.document.createElement("button");
      submitBtn.id = "restockSubmitBtn";
      const prodIdInput = env.document.createElement("input");
      prodIdInput.id = "restockProductId";
      prodIdInput.value = prod.id;
      const titleEl = env.document.createElement("h2");
      titleEl.id = "restock-modal-title";
      const descEl = env.document.createElement("p");
      descEl.id = "restock-modal-desc";
      form.appendChild(prodIdInput);
      form.appendChild(emailInput);
      form.appendChild(errSpan);
      form.appendChild(submitBtn);
      modal.appendChild(titleEl);
      modal.appendChild(descEl);
      modal.appendChild(form);
      modal.appendChild(successMsg);
      env.document.body.appendChild(modal);

      // Fail scent-alternatives.js during restock modal submit to verify clean degradation
      let restockAltsAttempts = 0;
      const restockController = env.window.YL_RESTOCK_MODAL({
        byId: (id) => env.document.getElementById(id),
        getProductMap: () => productMap,
        rootAbsImage: (p) => p,
        trapDialogTabFocus: () => () => {},
        focusElementFallback: () => {},
        showFormFallback: () => {},
        waitForFormTurnstile: () => Promise.resolve("mock-token"),
        resetFormTurnstile: () => {},
        callFetchWithTimeoutJson: () =>
          Promise.resolve({ ok: true, isJson: true, data: { success: true } }),
        loadScentAlts: () => {
          restockAltsAttempts++;
          return Promise.reject(new Error("network offline"));
        }
      });

      env.ctx.FormData = class {
        get() {
          return "";
        }
        forEach() {}
      };

      restockController.open(prod.id, "", { name: prod.name }, null);
      form.dispatchEvent({ type: "submit", preventDefault() {} });
      await flushMicrotasks();

      assert.strictEqual(
        successMsg.hidden,
        false,
        "restock success message must still display when scent-alternatives.js fails"
      );
      assert.strictEqual(
        restockAltsAttempts,
        1,
        "restock modal must attempt loadScentAlts() on success"
      );
      assert.strictEqual(modalRenderCalls, 0);

      // Retry via applyLiveStockToPdp: second loadModule attempt succeeds
      const retryBtn = env.document.createElement("button");
      retryBtn.id = "pdpAddToCart";
      retryBtn.className = "pdp-cta-btn yl-add-item";
      env.document.body.appendChild(retryBtn);
      pdpEngine.applyLiveStockToPdp(prod);
      await flushMicrotasks();

      assert.strictEqual(altAttempts, 2, "scent-alternatives.js should retry cleanly");
      assert.strictEqual(pdpMountCalls, 1, "mountPdpAlternatives should run once module loads");
      assert.strictEqual(
        unhandled.length,
        0,
        `expected zero unhandled rejections, got: ${unhandled.length}`
      );
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      env.cleanup();
    }
  });

  await test("pdp-subscribe.js and pdp-qa.js failures degrade cleanly in pdp-engine.js initPdpPage() while core PDP controls stay functional", async () => {
    let subAttempts = 0;
    let qaAttempts = 0;
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);

    const env = createBrowserSandbox({
      onScriptAppend(scriptEl) {
        if (scriptEl.src.includes("pdp-subscribe.js")) {
          subAttempts++;
          scriptEl.dispatchEvent("error");
          return;
        }
        if (scriptEl.src.includes("pdp-qa.js")) {
          qaAttempts++;
          scriptEl.dispatchEvent("error");
        }
      }
    });

    try {
      const layout = env.document.createElement("div");
      layout.className = "pdp-layout";
      const subBox = env.document.createElement("div");
      subBox.id = "pdpSubscribeBox";
      const qaSec = env.document.createElement("section");
      qaSec.id = "pdpQa";
      const qtyInput = env.document.createElement("input");
      qtyInput.id = "pdpQty";
      qtyInput.value = "1";
      qtyInput.setAttribute("max", "10");
      const qtyInc = env.document.createElement("button");
      qtyInc.id = "pdpQtyInc";
      qtyInc.className = "pdp-qty-btn";
      qtyInc.setAttribute("data-qty-step", "1");
      const addBtn = env.document.createElement("button");
      addBtn.id = "pdpAddToCart";
      addBtn.setAttribute("data-item-quantity", "1");

      layout.appendChild(subBox);
      layout.appendChild(qaSec);
      layout.appendChild(qtyInput);
      layout.appendChild(qtyInc);
      layout.appendChild(addBtn);
      env.document.body.appendChild(layout);

      // Force immediate bootQa() instead of IntersectionObserver in vm sandbox
      env.window.YL_UTILS.observeNear = null;

      vm.runInContext(PDP_ENGINE_SRC, env.ctx, { filename: "pdp-engine.js" });

      const pdpEngine = env.window.YL_PDP_ENGINE({
        byId: (id) => env.document.getElementById(id),
        qs: (sel) => env.document.querySelector(sel),
        qsa: (sel) => env.document.querySelectorAll(sel),
        getProductMap: () => new Map(),
        rootAbsImage: (p) => p,
        syncWishButtons: () => {}
      });

      pdpEngine.initPdpPage();
      await flushMicrotasks();

      assert.strictEqual(subAttempts, 1, "initPdpPage must attempt to load pdp-subscribe.js");
      assert.strictEqual(qaAttempts, 1, "initPdpPage must attempt to load pdp-qa.js");
      assert.strictEqual(
        env.document.querySelector('script[src*="pdp-subscribe.js"]'),
        null,
        "failed pdp-subscribe.js script tag must be removed"
      );
      assert.strictEqual(
        env.document.querySelector('script[src*="pdp-qa.js"]'),
        null,
        "failed pdp-qa.js script tag must be removed"
      );
      assert.strictEqual(
        env.document.getElementById("yl-lazy-load-alert"),
        null,
        "optional pdp-subscribe/pdp-qa failures must not show #yl-lazy-load-alert"
      );

      // Core PDP quantity stepper still updates #pdpAddToCart data-item-quantity
      qtyInc.dispatchEvent({ type: "click" });
      assert.strictEqual(
        qtyInput.value,
        "2",
        "PDP quantity stepper must continue working when optional PDP chunks fail"
      );
      assert.strictEqual(addBtn.getAttribute("data-item-quantity"), "2");
      assert.strictEqual(
        unhandled.length,
        0,
        `expected zero unhandled rejections, got: ${unhandled.length}`
      );
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      env.cleanup();
    }
  });

  await test("loadCartDrawer requires cart-rewards.js: abort shows #yl-lazy-load-alert without rendering Free shipping, and retry restores $10 shipping, $30 total, promo, and loyalty controls", async () => {
    const salve = FIXTURE_PRODUCTS.products.find((p) => p && p.id === "frankincense-salve");
    assert.ok(salve && Number(salve.price) === 20, "fixture must contain $20 frankincense-salve");

    let rewardsAttempts = 0;
    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-drawer.js")) {
          vm.runInContext(CART_DRAWER_SRC, ctx, { filename: "cart-drawer.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("modules/a11y-drawer.js")) {
          ctx.YL_A11yDrawer = {
            bindPopoverDrawer: () => {},
            captureScroll: () => null,
            restoreScroll: () => {}
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-ops.js")) {
          ctx.YL_CART_OPS = { create: () => ({}) };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-milestones.js")) {
          ctx.YL_CART_MILESTONES = {
            getShippingMilestones: () => [{ threshold: 40, reward: "Free Shipping", icon: "truck" }]
          };
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-rewards.js")) {
          rewardsAttempts++;
          if (rewardsAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          vm.runInContext(CART_REWARDS_SRC, ctx, { filename: "cart-rewards.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-pickup.js")) {
          vm.runInContext(CART_PICKUP_SRC, ctx, { filename: "cart-pickup.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("cart-options.js")) {
          vm.runInContext(CART_OPTIONS_SRC, ctx, { filename: "cart-options.js" });
          scriptEl.dispatchEvent("load");
          return;
        }
        if (scriptEl.src.includes("events-data.js")) {
          ctx.YL_EVENTS = { upcoming: [], past: [] };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      env.window.YL_CONTENT.site = {
        ...(env.window.YL_CONTENT.site || {}),
        enablePromoCodes: true
      };
      vm.runInContext(CART_SRC, env.ctx, { filename: "cart.js" });

      env.window.YLCart.add({
        id: salve.id,
        name: salve.name,
        price: Number(salve.price),
        qty: 1
      });
      await flushMicrotasks();

      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.strictEqual(rewardsAttempts, 1, "cart-rewards.js should be attempted once");
      assert.ok(
        alertEl,
        "showCartLoadError must create #yl-lazy-load-alert when cart-rewards.js fails"
      );
      assert.strictEqual(alertEl.getAttribute("role"), "alert");
      assert.strictEqual(alertEl.hidden, false);
      assert.strictEqual(
        env.document.getElementById("yl-cart-drawer"),
        null,
        "cart drawer must not bind or render Free shipping / understated totals when cart-rewards.js fails"
      );

      // Retry open: cart-rewards.js loads and drawer opens with accurate $10 shipping and $30 total
      env.window.YLCart.open();
      await flushMicrotasks();

      assert.strictEqual(rewardsAttempts, 2, "cart-rewards.js must be retried cleanly");
      assert.ok(env.window.YL_CART_REWARDS, "YL_CART_REWARDS must be loaded after retry");
      const footEl = env.document.getElementById("yl-cart-foot");
      assert.ok(footEl, "cart drawer footer must render after cart-rewards.js retry");
      assert.ok(
        /Shipping<\/span><strong>\$10(?:\.00)?<\/strong>/.test(footEl.innerHTML),
        `expected $10 shipping in drawer footer, got: ${footEl.innerHTML}`
      );
      assert.ok(
        /Estimated total \(before tax\)<\/span><strong>\$30(?:\.00)?<\/strong>/.test(
          footEl.innerHTML
        ),
        `expected $30 estimated total in drawer footer, got: ${footEl.innerHTML}`
      );
      const optsToggle = footEl.querySelector(".yl-cart-options-toggle");
      if (optsToggle) {
        optsToggle.dispatchEvent({ type: "click" });
        await flushMicrotasks();
      }
      assert.ok(
        footEl.querySelector(".yl-cart-promo-toggle"),
        "retry must render .yl-cart-promo-toggle"
      );
      assert.ok(
        footEl.querySelector(".yl-cart-loyalty-earn"),
        "retry must render .yl-cart-loyalty-earn"
      );
    } finally {
      env.cleanup();
    }
  });

  await test("cartTotals() fallback returns complete default fields including flat shipping and promoEnabled without cart-rewards.js", async () => {
    const salve = FIXTURE_PRODUCTS.products.find((p) => p && p.id === "frankincense-salve");
    assert.ok(salve && Number(salve.price) === 20);

    let capturedCtx = null;
    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-checkout-flow.js")) {
          ctx.YL_CART_CHECKOUT_FLOW = {
            create(drawerCtx) {
              capturedCtx = drawerCtx;
              return {
                openEmbeddedCheckout: () => Promise.resolve(true)
              };
            }
          };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      env.window.YL_CONTENT.site = {
        ...(env.window.YL_CONTENT.site || {}),
        enablePromoCodes: true
      };
      env.window.localStorage.setItem(
        "yl-cart-v1",
        JSON.stringify([
          {
            id: salve.id,
            name: salve.name,
            price: Number(salve.price),
            variantLabel: salve.variants?.options?.[0]?.label || "",
            qty: 1
          }
        ])
      );
      vm.runInContext(CART_SRC, env.ctx, { filename: "cart.js" });

      await env.window.YLCart.openEmbeddedCheckout("cs_test", "");
      assert.ok(capturedCtx && typeof capturedCtx.cartTotals === "function");
      assert.strictEqual(env.window.YL_CART_REWARDS, undefined);

      const totals = capturedCtx.cartTotals();
      assert.strictEqual(totals.subtotal, 20);
      assert.strictEqual(totals.physicalSubtotal, 20);
      assert.strictEqual(totals.shippingCost, 10);
      assert.strictEqual(totals.goodsSubtotal, 20);
      assert.strictEqual(totals.estimatedTotal, 30);
      assert.strictEqual(totals.promoEnabled, true);
      assert.strictEqual(totals.promoActive, false);
      assert.strictEqual(totals.promoDiscount, 0);
      assert.strictEqual(totals.loyaltyActive, false);
      assert.strictEqual(totals.loyaltyDiscount, 0);
      assert.strictEqual(totals.gcDiscount, 0);
      assert.strictEqual(Array.isArray(totals.gcShares) && totals.gcShares.length === 0, true);
      assert.strictEqual(totals.subscribeSavings, 0);
      assert.strictEqual(totals.hasSubscription, false);
      assert.strictEqual(totals.giftWrapCost, 0);
      assert.strictEqual(totals.buyingGiftCard, false);
      assert.strictEqual(totals.minChargeCapped, false);
    } finally {
      env.cleanup();
    }
  });

  await test("applyLoyaltyReward and applyGiftCard surface #yl-lazy-load-alert when cart-rewards.js fails and succeed on retry", async () => {
    let rewardsAttempts = 0;
    let appliedRewards = 0;
    let appliedCards = 0;
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);

    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-rewards.js")) {
          rewardsAttempts++;
          if (rewardsAttempts <= 2) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_CART_REWARDS = {
            applyLoyaltyReward: () => {
              appliedRewards++;
              return true;
            },
            applyGiftCard: () => {
              appliedCards++;
              return true;
            }
          };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(CART_SRC, env.ctx, { filename: "cart.js" });

      env.window.YLCart.applyLoyaltyReward({ code: "LOYAL5", amountOffCents: 500, valid: true });
      await flushMicrotasks();

      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.ok(alertEl, "applyLoyaltyReward failure must show #yl-lazy-load-alert");
      assert.strictEqual(alertEl.getAttribute("role"), "alert");
      assert.strictEqual(alertEl.hidden, false);
      assert.ok(/Couldn't load cart rewards/i.test(alertEl.textContent));

      alertEl.hidden = true;
      env.window.YLCart.applyGiftCard({ code: "YLGC-AAAA-BBBB", balance: 25, valid: true });
      await flushMicrotasks();

      assert.strictEqual(
        alertEl.hidden,
        false,
        "applyGiftCard failure must show #yl-lazy-load-alert"
      );
      assert.strictEqual(rewardsAttempts, 2);

      // Retry both after transient failure clears
      env.window.YLCart.applyLoyaltyReward({ code: "LOYAL5", amountOffCents: 500, valid: true });
      await flushMicrotasks();
      env.window.YLCart.applyGiftCard({ code: "YLGC-AAAA-BBBB", balance: 25, valid: true });
      await flushMicrotasks();

      assert.strictEqual(rewardsAttempts, 3, "cart-rewards.js should load on third attempt");
      assert.strictEqual(
        appliedRewards,
        1,
        "loyalty reward must apply after cart-rewards.js loads"
      );
      assert.strictEqual(appliedCards, 1, "gift card must apply after cart-rewards.js loads");
      assert.strictEqual(unhandled.length, 0, "must produce zero unhandled rejections");
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      env.cleanup();
    }
  });

  await test("YLCart.openEmbeddedCheckout shows #yl-lazy-load-alert with zero unhandled rejections when cart-checkout-flow.js fails and recovers on retry", async () => {
    let coFlowAttempts = 0;
    let embeddedCalls = 0;
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);

    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-checkout-flow.js")) {
          coFlowAttempts++;
          if (coFlowAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_CART_CHECKOUT_FLOW = {
            create: () => ({
              openEmbeddedCheckout: (secret, fb) => {
                embeddedCalls++;
                return Promise.resolve({ mode: "embedded", secret, fb });
              }
            })
          };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(CART_SRC, env.ctx, { filename: "cart.js" });

      const firstRes = await env.window.YLCart.openEmbeddedCheckout(
        "cs_test_secret",
        "https://checkout.stripe.com/c/pay/cs_test"
      );
      await flushMicrotasks();

      assert.strictEqual(
        firstRes,
        false,
        "openEmbeddedCheckout should resolve false on chunk failure"
      );
      const alertEl = env.document.getElementById("yl-lazy-load-alert");
      assert.ok(alertEl, "cart-checkout-flow.js failure must render #yl-lazy-load-alert");
      assert.strictEqual(alertEl.getAttribute("role"), "alert");
      assert.strictEqual(alertEl.hidden, false);
      assert.strictEqual(unhandled.length, 0, "must produce zero unhandled rejections");

      const retryRes = await env.window.YLCart.openEmbeddedCheckout(
        "cs_test_secret",
        "https://checkout.stripe.com/c/pay/cs_test"
      );
      assert.strictEqual(coFlowAttempts, 2, "cart-checkout-flow.js should be retried cleanly");
      assert.strictEqual(embeddedCalls, 1, "openEmbeddedCheckout should run once chunk loads");
      assert.strictEqual(retryRes && retryRes.mode, "embedded");
      assert.strictEqual(unhandled.length, 0);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      env.cleanup();
    }
  });

  await test("events-engine.js renders inline role=alert retry notice when events-market-alerts.js fails (EN + ES) and mounts form on retry", async () => {
    let attempts = 0;
    let initCalls = 0;
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);

    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("events-market-alerts.js")) {
          attempts++;
          if (attempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_EVENTS_MARKET_ALERTS = () => ({
            eventEmailCaptureHTML: () =>
              '<form id="eventsMarketAlertForm" class="events-market-alert-form"></form>',
            initMarketAlertForm: () => {
              initCalls++;
            }
          });
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      const upcoming = env.document.createElement("div");
      upcoming.id = "upcomingEvents";
      const alertPanel = env.document.createElement("div");
      alertPanel.id = "eventsMarketAlertPanel";
      env.document.body.appendChild(upcoming);
      env.document.body.appendChild(alertPanel);
      env.window.YL_EVENTS = { upcoming: [], past: [] };
      env.window.YL_TRANSLATOR = {
        getCurrentLanguage: () => "es",
        translateTree: () => {}
      };

      vm.runInContext(EVENTS_ENGINE_SRC, env.ctx, { filename: "events-engine.js" });
      const engine = env.window.YL_EVENTS_ENGINE({
        attrEsc: (s) => String(s || ""),
        byId: (id) => env.document.getElementById(id),
        classifyWorkshopTicket: () => ({ state: "none" }),
        escapeRegExp: (s) => String(s || ""),
        eventDateLabelWithTime: () => "",
        eventIsOver: () => false,
        getEasternOffsetForDate: () => "-05:00",
        i18nVarsAttr: () => "",
        liveStockEnabled: () => false,
        markReveal: () => {},
        safeUrl: (u) => u,
        siteFlagEnabled: () => false,
        todayInEastern: () => "2027-01-01"
      });

      engine.initEventsPage();
      await flushMicrotasks();

      const notice = alertPanel.querySelector(".events-module-error");
      const retryBtn = alertPanel.querySelector(".events-module-retry-btn");
      assert.strictEqual(attempts, 1, "events-market-alerts.js should be attempted once");
      assert.ok(notice, "events-market-alerts.js failure must render .events-module-error");
      assert.strictEqual(notice.getAttribute("role"), "alert");
      assert.ok(retryBtn, "retry notice must include a retry button");
      assert.strictEqual(
        retryBtn.textContent,
        "Intentar de nuevo",
        "Spanish translator state must translate retry button copy"
      );
      assert.ok(
        /alertas de mercados/i.test(notice.querySelector(".events-module-error-msg").textContent),
        "Spanish translator state must translate market alerts notice copy"
      );

      // Click retry button: loads events-market-alerts.js and mounts form
      retryBtn.dispatchEvent({ type: "click" });
      await flushMicrotasks();

      assert.strictEqual(attempts, 2, "clicking retry must re-request events-market-alerts.js");
      assert.strictEqual(initCalls, 1, "retry must initialize the market alert form");
      assert.ok(
        alertPanel.querySelector("#eventsMarketAlertForm"),
        "retry must mount #eventsMarketAlertForm"
      );
      assert.strictEqual(
        alertPanel.querySelector(".events-module-error"),
        null,
        "retry success must clear the error notice"
      );
      assert.strictEqual(unhandled.length, 0);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      env.cleanup();
    }
  });

  await test("events-engine.js applies mobile fallback class and inline retry notice when events-carousel.js fails, and restores carousel on retry", async () => {
    let attempts = 0;
    let carouselMounted = 0;
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);

    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("events-carousel.js")) {
          attempts++;
          if (attempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_EVENTS_CAROUSEL = () => ({
            renderPastEventsCarousel: (el) => {
              carouselMounted++;
              const prev = env.document.createElement("button");
              prev.className = "carousel-prev";
              el.appendChild(prev);
            }
          });
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      const pastEl = env.document.createElement("div");
      pastEl.id = "pastEvents";
      pastEl.className = "events-carousel";
      const inner = env.document.createElement("div");
      inner.className = "events-carousel-inner";
      const card1 = env.document.createElement("div");
      card1.className = "card event-card active";
      const card2 = env.document.createElement("div");
      card2.className = "card event-card";
      inner.appendChild(card1);
      inner.appendChild(card2);
      pastEl.appendChild(inner);
      env.document.body.appendChild(pastEl);
      env.window.YL_EVENTS = {
        upcoming: [],
        past: [
          { id: "past-1", name: "Past Market 1", date: "2026-12-01" },
          { id: "past-2", name: "Past Market 2", date: "2026-11-01" }
        ]
      };

      vm.runInContext(EVENTS_ENGINE_SRC, env.ctx, { filename: "events-engine.js" });
      const engine = env.window.YL_EVENTS_ENGINE({
        attrEsc: (s) => String(s || ""),
        byId: (id) => env.document.getElementById(id),
        classifyWorkshopTicket: () => ({ state: "none" }),
        escapeRegExp: (s) => String(s || ""),
        eventDateLabelWithTime: () => "",
        eventIsOver: () => false,
        getEasternOffsetForDate: () => "-05:00",
        i18nVarsAttr: () => "",
        liveStockEnabled: () => false,
        markReveal: () => {},
        safeUrl: (u) => u,
        siteFlagEnabled: () => false,
        todayInEastern: () => "2027-01-01"
      });

      engine.initEventsPage();
      await flushMicrotasks();

      const notice = pastEl.querySelector(".events-module-error");
      const retryBtn = pastEl.querySelector(".events-module-retry-btn");
      assert.strictEqual(attempts, 1, "events-carousel.js should be attempted once");
      assert.strictEqual(
        pastEl.classList.contains("events-carousel-fallback"),
        true,
        "#pastEvents must receive events-carousel-fallback class on load failure"
      );
      assert.strictEqual(
        pastEl.querySelectorAll(".event-card").length,
        2,
        "static past-event cards must remain intact in DOM when carousel fails"
      );
      assert.ok(notice && notice.getAttribute("role") === "alert");
      assert.ok(retryBtn && retryBtn.textContent === "Try again");

      // Retry click: removes fallback class and mounts carousel
      retryBtn.dispatchEvent({ type: "click" });
      await flushMicrotasks();

      assert.strictEqual(attempts, 2, "clicking retry must re-request events-carousel.js");
      assert.strictEqual(carouselMounted, 1, "retry must invoke renderPastEventsCarousel");
      assert.strictEqual(
        pastEl.classList.contains("events-carousel-fallback"),
        false,
        "retry success must remove events-carousel-fallback class"
      );
      assert.ok(pastEl.querySelector(".carousel-prev"), "retry must render carousel controls");
      assert.strictEqual(pastEl.querySelector(".events-module-error"), null);
      assert.strictEqual(unhandled.length, 0);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      env.cleanup();
    }
  });

  await test("orders.js shows showModuleLoadNotice retry on background orders-reorder.js failure and re-hydrates items on retry", async () => {
    let reorderAttempts = 0;
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);

    const inStockProd = FIXTURE_PRODUCTS.products.find(
      (p) =>
        p &&
        p.id &&
        p.inStock !== false &&
        !p.soldOut &&
        !p.comingSoon &&
        !(p.variants && Array.isArray(p.variants.options) && p.variants.options.length)
    );
    const soldOutProd = {
      id: "fixture-soldout-item",
      name: "Fixture Sold-Out Item",
      price: 18,
      inStock: false,
      soldOut: true,
      url: "products/fixture-soldout-item.html"
    };

    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("orders-reorder.js")) {
          reorderAttempts++;
          if (reorderAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          vm.runInContext(ORDERS_REORDER_SRC, ctx, { filename: "orders-reorder.js" });
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      env.window.YL_PRODUCTS = {
        ...FIXTURE_PRODUCTS,
        products: [...FIXTURE_PRODUCTS.products, soldOutProd]
      };
      env.window.YL_CONTENT = {
        ...FIXTURE_CONTENT,
        site: { ...(FIXTURE_CONTENT.site || {}), enableRestockAlerts: true }
      };

      vm.runInContext(ORDERS_FILTERS_SRC, env.ctx, { filename: "orders-filters.js" });
      vm.runInContext(ORDERS_SRC, env.ctx, { filename: "orders.js" });

      const listEl = env.document.createElement("div");
      listEl.id = "ordersList";
      env.document.body.appendChild(listEl);

      const sampleOrder = {
        sessionId: "cs_test_RESILIENCE01",
        placedAt: "2026-12-10T15:00:00Z",
        status: "delivered",
        delivery: "ship",
        currency: "usd",
        amountTotalCents: 3800,
        items: [
          {
            productId: inStockProd.id,
            name: inStockProd.name,
            quantity: 1,
            unitCents: Math.round(Number(inStockProd.price) * 100),
            reorderable: true
          },
          {
            productId: soldOutProd.id,
            name: soldOutProd.name,
            quantity: 1,
            unitCents: 1800,
            reorderable: true
          }
        ]
      };

      env.window.YL_ORDERS_PAGE.renderOrders(listEl, { orders: [sampleOrder] });
      await flushMicrotasks();

      const card = listEl.querySelector(".orders-card");
      assert.ok(card, "renderOrders must mount an order card");
      assert.strictEqual(reorderAttempts, 1, "background orders-reorder.js load must run once");
      const notice = card.querySelector(".orders-module-error");
      const retryBtn = notice && notice.querySelector("button");
      assert.ok(notice && notice.getAttribute("role") === "alert", "must show role=alert notice");
      assert.ok(retryBtn && retryBtn.textContent === "Try again");
      assert.strictEqual(
        card.querySelector(".orders-item-link"),
        null,
        "item links are absent before orders-reorder.js loads"
      );
      assert.strictEqual(
        card.querySelector(".orders-buy-again-btn"),
        null,
        "Buy again buttons are absent before orders-reorder.js loads"
      );

      // Click Try again: loads orders-reorder.js and re-hydrates item list
      retryBtn.dispatchEvent({ type: "click" });
      await flushMicrotasks();

      assert.strictEqual(reorderAttempts, 2, "clicking retry must reload orders-reorder.js");
      assert.strictEqual(
        card.querySelector(".orders-module-error"),
        null,
        "retry success must clear the error notice"
      );
      assert.ok(
        card.querySelector(".orders-item-link"),
        "re-hydrated order card must include product links"
      );
      assert.ok(
        card.querySelector(".orders-buy-again-btn"),
        "re-hydrated order card must include Buy again button for in-stock item"
      );
      assert.ok(
        card.querySelector(".yl-notify-toggle"),
        "re-hydrated order card must include restock notify button for sold-out item"
      );
      assert.strictEqual(unhandled.length, 0);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      env.cleanup();
    }
  });

  await test("orders.js click-triggered reorder shows retry notice on orders-reorder.js failure and recovers on retry", async () => {
    let reorderAttempts = 0;
    let reorderInvoked = 0;
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);

    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("orders-reorder.js")) {
          reorderAttempts++;
          if (reorderAttempts <= 2) {
            scriptEl.dispatchEvent("error");
            return;
          }
          ctx.YL_ORDERS_REORDER = {
            create: () => ({
              cartLinesFor: () => ({ items: [], skipped: 0, skippedKits: 0, skippedDetails: [] }),
              safeProductHref: () => "",
              makeNotifyBtn: () => null,
              reorder: (_order, statusEl) => {
                reorderInvoked++;
                if (statusEl) statusEl.textContent = "Added to bag.";
              }
            })
          };
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(ORDERS_FILTERS_SRC, env.ctx, { filename: "orders-filters.js" });
      vm.runInContext(ORDERS_SRC, env.ctx, { filename: "orders.js" });

      const listEl = env.document.createElement("div");
      listEl.id = "ordersList";
      env.document.body.appendChild(listEl);

      env.window.YL_ORDERS_PAGE.renderOrders(listEl, {
        orders: [
          {
            sessionId: "cs_test_CLICKREORDER",
            placedAt: "2026-12-10T15:00:00Z",
            status: "delivered",
            delivery: "ship",
            currency: "usd",
            amountTotalCents: 2000,
            items: [{ name: "Test Salve", quantity: 1, unitCents: 2000, reorderable: true }]
          }
        ]
      });
      await flushMicrotasks();
      assert.strictEqual(reorderAttempts, 1, "initial background attempt fails");

      const reorderBtn = listEl.querySelector(".orders-reorder-btn");
      const noteEl = listEl.querySelector(".orders-reorder-note");
      assert.ok(reorderBtn && noteEl);

      // Click Reorder button -> 2nd attempt fails -> retry notice inside .orders-reorder-note
      reorderBtn.dispatchEvent({ type: "click" });
      await flushMicrotasks();
      assert.strictEqual(reorderAttempts, 2);
      const clickNotice = noteEl.querySelector(".orders-module-error");
      const clickRetryBtn = clickNotice && clickNotice.querySelector("button");
      assert.ok(clickNotice && clickNotice.getAttribute("role") === "alert");
      assert.ok(clickRetryBtn && clickRetryBtn.textContent === "Try again");

      // Click Try again -> 3rd attempt succeeds and runs reorder()
      clickRetryBtn.dispatchEvent({ type: "click" });
      await flushMicrotasks();
      assert.strictEqual(reorderAttempts, 3);
      assert.strictEqual(reorderInvoked, 1, "retry must execute orders-reorder.js reorder()");
      assert.strictEqual(noteEl.textContent, "Added to bag.");
      assert.strictEqual(unhandled.length, 0);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      env.cleanup();
    }
  });

  await test("orders.js mountLazyPanel shows retry notice on orders-loyalty.js failure and mounts loyalty panel on retry", async () => {
    let loyaltyAttempts = 0;
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);

    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("orders-loyalty.js")) {
          loyaltyAttempts++;
          if (loyaltyAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return;
          }
          vm.runInContext(ORDERS_LOYALTY_SRC, ctx, { filename: "orders-loyalty.js" });
          scriptEl.dispatchEvent("load");
        }
      }
    });

    try {
      vm.runInContext(ORDERS_FILTERS_SRC, env.ctx, { filename: "orders-filters.js" });
      vm.runInContext(ORDERS_SRC, env.ctx, { filename: "orders.js" });

      const listEl = env.document.createElement("div");
      listEl.id = "ordersList";
      env.document.body.appendChild(listEl);

      env.window.YL_ORDERS_PAGE.renderOrders(listEl, {
        orders: [],
        loyalty: {
          points: 250,
          lifetimePoints: 400,
          redeemableRewards: [{ code: "REWARD5", label: "$5 off", points: 100 }]
        }
      });
      await flushMicrotasks();

      const loadingHost = listEl.querySelector(".orders-loyalty-loading");
      assert.ok(loadingHost, "loyalty loading host must be mounted");
      assert.strictEqual(loyaltyAttempts, 1);
      const notice = loadingHost.querySelector(".orders-module-error");
      const retryBtn = notice && notice.querySelector("button");
      assert.ok(notice && notice.getAttribute("role") === "alert");
      assert.ok(retryBtn && retryBtn.textContent === "Try again");

      // Click Try again -> loads orders-loyalty.js and replaces loading host
      retryBtn.dispatchEvent({ type: "click" });
      await flushMicrotasks();

      assert.strictEqual(loyaltyAttempts, 2);
      assert.strictEqual(
        listEl.querySelector(".orders-loyalty-loading"),
        null,
        "loading host must be replaced after loyalty module loads"
      );
      assert.ok(
        listEl.querySelector(".orders-loyalty"),
        "rendered loyalty panel must be present after retry"
      );
      assert.strictEqual(unhandled.length, 0);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      env.cleanup();
    }
  });

  await test("cart.js skips cart-engine.js on empty-cart boot and refreshStock, shows #yl-lazy-load-alert when cart-engine.js fails on add, and adds item cleanly on retry", async () => {
    let engineAttempts = 0;
    const env = createBrowserSandbox({
      onScriptAppend(scriptEl, ctx) {
        if (scriptEl.src.includes("cart-engine.js")) {
          engineAttempts++;
          if (engineAttempts === 1) {
            scriptEl.dispatchEvent("error");
            return true;
          }
          vm.runInContext(CART_ENGINE_SRC, ctx, { filename: "cart-engine.js" });
          scriptEl.dispatchEvent("load");
          return true;
        }
        return false;
      }
    });

    try {
      vm.runInContext(CART_SRC, env.ctx, { filename: "cart.js" });
      await flushMicrotasks();

      assert.strictEqual(
        engineAttempts,
        0,
        "empty-cart boot must not request assets/js/cart-engine.js"
      );
      assert.strictEqual(env.window.YL_CART_ENGINE, undefined);

      env.window.YLCart.refreshStock();
      await flushMicrotasks();
      assert.strictEqual(
        engineAttempts,
        0,
        "refreshStock() on an empty cart must not request assets/js/cart-engine.js"
      );

      // First add attempt: cart-engine.js fails -> #yl-lazy-load-alert shown, cart stays empty
      await env.window.YLCart.add({
        id: "frankincense-salve",
        name: "Frankincense Salve",
        price: 20,
        qty: 1
      });
      await flushMicrotasks();
      assert.strictEqual(engineAttempts, 1);
      assert.strictEqual(env.window.YLCart.items().length, 0);
      assert.ok(
        env.document.getElementById("yl-lazy-load-alert"),
        "cart-engine.js failure must render #yl-lazy-load-alert"
      );

      // Retry add: cart-engine.js loads and item is added
      await env.window.YLCart.add({
        id: "frankincense-salve",
        name: "Frankincense Salve",
        price: 20,
        qty: 1
      });
      await flushMicrotasks();
      assert.strictEqual(engineAttempts, 2);
      assert.ok(env.window.YL_CART_ENGINE, "YL_CART_ENGINE must be defined after retry");
      assert.strictEqual(env.window.YLCart.items().length, 1);
      assert.strictEqual(env.window.YLCart.items()[0].id, "frankincense-salve");
    } finally {
      env.cleanup();
    }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
