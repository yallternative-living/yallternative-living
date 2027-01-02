#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Node-only happy-dom unit suite for Orders Portal subscription
 * modules, add-on & multi-item hydration decoupling, inline retry recovery,
 * and subscription card reward picker using static fixtures from
 * scripts/fixtures/catalog/products.json:
 *   1. assets/js/orders-subscriptions.js + orders-subscriptions-actions.js retry recovery
 *   2. assets/js/orders-subscriptions-swap.js (variant swap, cancel-save bar, root.location)
 *   3. assets/js/orders-subscription-addons.js (eligibleProducts incl. tickets/bundles, allergens, picker, catalog failure recovery)
 *   4. assets/js/orders-subscriptions-items.js (decoupled from swap.js, no CSS.escape, open order-now confirm refresh)
 *   5. assets/js/orders-subscription-rewards.js (opts.onRewardsChanged, sibling tray close, order-now discount deduction & clear)
 *
 * Run: node scripts/orders-subscriptions-modules.test.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const FIXTURE_DIR = path.join(ROOT, "scripts", "fixtures", "catalog");
const fixtureProducts = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, "products.json"), "utf8")
);

const MULTI_VAR_PRODUCT = (fixtureProducts.products || []).find(
  (p) =>
    p &&
    p.id !== "yallternative-gift-card" &&
    p.inStock !== false &&
    Array.isArray(p.variants?.options) &&
    p.variants.options.filter((o) => o && !o.soldOut && o.inStock !== false && o.stock !== 0)
      .length >= 2
);
if (!MULTI_VAR_PRODUCT) {
  throw new Error("Fixture catalog must include a multi-variant in-stock product");
}

let passed = 0;
let failed = 0;

function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.error(`  ✗ ${name}${detail ? " — " + detail : ""}`);
  }
}

function eq(actual, expected, name) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.error(`  ✗ ${name}\n      expected ${e}\n      got      ${a}`);
  }
}

async function flushMicrotasks() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function createDomEnv() {
  const { Window } = await import("happy-dom");
  const win = new Window({ url: "https://yallternativeliving.com/orders.html" });
  const doc = win.document;

  global.window = win;
  global.document = doc;
  global.HTMLElement = win.HTMLElement;
  global.Element = win.Element;
  global.Node = win.Node;
  global.Event = win.Event;
  global.KeyboardEvent = win.KeyboardEvent;
  global.MouseEvent = win.MouseEvent;
  global.MutationObserver = win.MutationObserver;

  const navCalls = [];
  Object.defineProperty(win, "location", {
    configurable: true,
    value: {
      origin: "https://yallternativeliving.com",
      href: "https://yallternativeliving.com/orders.html",
      assign: (url) => navCalls.push(String(url))
    }
  });

  const paths = [
    require.resolve("../assets/js/storefront-utils.js"),
    require.resolve("../assets/js/orders-subscriptions.js"),
    require.resolve("../assets/js/orders-subscriptions-actions.js"),
    require.resolve("../assets/js/orders-subscriptions-swap.js"),
    require.resolve("../assets/js/orders-subscription-addons.js"),
    require.resolve("../assets/js/orders-subscriptions-items.js"),
    require.resolve("../assets/js/orders-subscription-rewards.js")
  ];
  for (const p of paths) delete require.cache[p];

  const utils = require(paths[0]);
  win.YL_UTILS = utils;

  return { win, doc, utils, navCalls, paths };
}

function loadInBrowserContext(filePath, env, extraGlobals = {}) {
  const src = fs.readFileSync(filePath, "utf8");
  const ctx = vm.createContext({
    window: env.win,
    document: env.doc,
    MutationObserver: env.win.MutationObserver,
    Date,
    Number,
    String,
    Array,
    Object,
    Boolean,
    Math,
    Promise,
    JSON,
    RegExp,
    encodeURIComponent,
    parseInt,
    ...extraGlobals
  });
  vm.runInContext(src, ctx);
  return ctx;
}

async function testActionsAndSwapRetryRecovery() {
  console.log("\nORDERS SUBSCRIPTIONS RETRY RECOVERY");
  const env = await createDomEnv();
  const { win, doc, utils } = env;
  win.YL_PRODUCTS = fixtureProducts;
  doc.body.innerHTML = '<div id="mountRetry"></div>';

  const opt0 = MULTI_VAR_PRODUCT.variants.options[0];
  const pendingAddon = {
    invoiceItemId: "ii_sched_1",
    productId: MULTI_VAR_PRODUCT.id,
    productName: MULTI_VAR_PRODUCT.name,
    variantLabel: opt0.label,
    quantity: 1,
    amountCents: 1500
  };
  const baseSub = {
    subscriptionId: "sub_retry_1",
    productId: MULTI_VAR_PRODUCT.id,
    productName: MULTI_VAR_PRODUCT.name,
    variantLabel: opt0.label,
    quantity: 1,
    unitAmountCents: 1350,
    intervalKey: "every-30-days",
    currentPeriodEnd: Date.UTC(2027, 4, 15),
    status: "active",
    pendingAddons: [pendingAddon]
  };

  let actionsAttempts = 0;
  let swapAttempts = 0;
  const fetchCalls = [];
  const fetchStub = (url, init) => {
    fetchCalls.push({ url, method: init?.method || "GET", body: init?.body || "" });
    if (url === "/api/orders/subscriptions") {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ canOpenBillingPortal: true, subscriptions: [baseSub] })
      });
    }
    if (url.endsWith("/remove-addon")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            ok: true,
            subscription: { ...baseSub, pendingAddons: [] }
          })
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
  };

  const actionsMod = require(env.paths[2]);
  const swapMod = require(env.paths[3]);
  const addonsMod = require(env.paths[4]);
  delete win.YL_ORDERS_SUB_ACTIONS;
  delete win.YL_ORDERS_SUB_SWAP;
  delete win.YL_ORDERS_SUB_ADDONS;

  win.YL_UTILS = {
    escapeHtml: utils.escapeHtml,
    money: utils.money,
    tr: utils.tr,
    loadModule(name) {
      if (name === "orders-subscriptions-actions") {
        actionsAttempts++;
        if (actionsAttempts === 1) return Promise.reject(new Error("actions network fail"));
        win.YL_ORDERS_SUB_ACTIONS = actionsMod;
        return Promise.resolve(actionsMod);
      }
      if (name === "orders-subscriptions-swap") {
        swapAttempts++;
        if (swapAttempts === 1) return Promise.reject(new Error("swap network fail"));
        win.YL_ORDERS_SUB_SWAP = swapMod;
        return Promise.resolve(swapMod);
      }
      if (name === "orders-subscription-addons") {
        win.YL_ORDERS_SUB_ADDONS = addonsMod;
        return Promise.resolve(addonsMod);
      }
      return Promise.reject(new Error("unexpected module " + name));
    }
  };

  // Load orders-subscriptions.js without Node `module` so it goes through loadModule
  loadInBrowserContext(env.paths[1], env, { fetch: fetchStub });

  const mountEl = doc.getElementById("mountRetry");
  let swapFailNotified = false;
  const onSwapFail = (sec, subs, h, api) => {
    swapFailNotified = true;
    const st = sec.querySelector("#ordersSubStatus");
    const retry = () =>
      h.show(st, "Scent or size switching and cancel options couldn't load.", () =>
        win.YL_UTILS.loadModule("orders-subscriptions-swap", "YL_ORDERS_SUB_SWAP").then(
          (sw) => (sw?.bind ? (sw.bind(sec, subs, "tok_r", h, api), h.show(st, "")) : retry()),
          retry
        )
      );
    if (!win.YL_ORDERS_SUB_SWAP) retry();
  };

  const sec = await win.YL_ORDERS_SUBSCRIPTIONS.mount(mountEl, "tok_r", onSwapFail);
  await flushMicrotasks();

  const statusEl = sec.querySelector("#ordersSubStatus");
  const retryBtn = statusEl.querySelector(".orders-sub-retry-btn");
  check(
    "actions load failure shows status notice with inline type=button retry control",
    statusEl.hidden === false &&
      statusEl.getAttribute("role") === "status" &&
      statusEl.getAttribute("aria-live") === "polite" &&
      statusEl.textContent.includes("couldn't load") &&
      Boolean(retryBtn && retryBtn.getAttribute("type") === "button")
  );
  check(
    "cards remain disabled before actions retry",
    sec.querySelector(".orders-sub-select").disabled === true &&
      sec.querySelector(".orders-sub-pause-btn").disabled === true
  );

  retryBtn.click();
  await flushMicrotasks();
  eq(actionsAttempts, 2, "clicking actions retry reloads orders-subscriptions-actions.js");
  check(
    "retrying actions enables subscription card controls",
    sec.querySelector(".orders-sub-select").disabled === false &&
      sec.querySelector(".orders-sub-pause-btn").disabled === false
  );
  check(
    "pendingAddons hydrate independently even when orders-subscriptions-swap.js has not loaded",
    sec.querySelectorAll(".orders-sub-addon-row").length === 1 &&
      !sec.querySelector(".orders-sub-variant-select") &&
      !sec.querySelector(".orders-sub-cancel-plan-btn")
  );

  sec.querySelector(".orders-sub-addon-remove-btn").click();
  await flushMicrotasks();
  check(
    "scheduled add-ons remain removable while swap module is unloaded",
    sec.querySelectorAll(".orders-sub-addon-row").length === 0 &&
      fetchCalls.some((c) => c.url.endsWith("/remove-addon"))
  );

  const swapRetryBtn = statusEl.querySelector(".orders-sub-retry-btn");
  check(
    "swap failure shows non-blocking status notice with inline retry button",
    swapFailNotified &&
      statusEl.hidden === false &&
      /switching and cancel options couldn't load/i.test(statusEl.textContent) &&
      Boolean(swapRetryBtn && swapRetryBtn.getAttribute("type") === "button")
  );

  swapRetryBtn.click();
  await flushMicrotasks();
  eq(swapAttempts, 1, "first swap retry attempts loadModule");
  check(
    "failed swap retry re-renders inline retry button",
    statusEl.hidden === false && Boolean(statusEl.querySelector(".orders-sub-retry-btn"))
  );

  statusEl.querySelector(".orders-sub-retry-btn").click();
  await flushMicrotasks();
  eq(swapAttempts, 2, "second swap retry reloads orders-subscriptions-swap.js");
  check(
    "successful swap retry mounts variant select and Cancel plan button and hides status notice",
    Boolean(sec.querySelector(".orders-sub-variant-select")) &&
      Boolean(sec.querySelector(".orders-sub-cancel-plan-btn")) &&
      statusEl.hidden === true
  );
}

async function testSwapModule() {
  console.log("\nYL_ORDERS_SUB_SWAP");
  const env = await createDomEnv();
  const { win, doc, utils, navCalls } = env;

  const swapProduct = {
    id: "prod_swap_test",
    name: "Test Salve",
    price: 20,
    variants: {
      options: [
        { label: "Cedar", priceDelta: 0 },
        { label: "Rosemary", priceDelta: 4 },
        { label: "Sold Out", priceDelta: 0, soldOut: true }
      ]
    }
  };
  const singleOptProduct = {
    id: "prod_single_opt",
    name: "Single Live Opt",
    price: 18,
    variants: {
      options: [
        { label: "Only Live", priceDelta: 0 },
        { label: "Out", priceDelta: 0, stock: 0 }
      ]
    }
  };
  win.YL_PRODUCTS = { products: [swapProduct, singleOptProduct] };

  const ordersSub = require(env.paths[1]);
  const swapMod = require(env.paths[3]);
  win.YL_ORDERS_SUB_SWAP = swapMod;

  const postCalls = [];
  let failSwapNext = false;
  let portalResponse = { ok: true, d: { url: "https://billing.stripe.test/session_swap" } };

  const subs = [
    {
      subscriptionId: "sub_sw_1",
      productId: "prod_swap_test",
      productName: "Test Salve",
      variantLabel: "Cedar",
      quantity: 1,
      unitAmountCents: 1800,
      intervalKey: "every-30-days",
      currentPeriodEnd: Date.UTC(2027, 5, 1),
      status: "active"
    },
    {
      subscriptionId: "sub_sw_single",
      productId: "prod_single_opt",
      productName: "Single Live Opt",
      variantLabel: "Only Live",
      quantity: 1,
      unitAmountCents: 1620,
      intervalKey: "every-30-days",
      currentPeriodEnd: Date.UTC(2027, 5, 1),
      status: "active"
    },
    {
      subscriptionId: "sub_sw_paused",
      productId: "prod_swap_test",
      productName: "Test Salve",
      variantLabel: "Cedar",
      quantity: 1,
      unitAmountCents: 1800,
      intervalKey: "every-30-days",
      currentPeriodEnd: Date.UTC(2027, 5, 1),
      status: "paused"
    }
  ];

  global.fetch = (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    postCalls.push({ url, method: init?.method || "GET", body });
    if (url === "/api/orders/subscriptions") {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ canOpenBillingPortal: true, subscriptions: subs })
      });
    }
    if (url.endsWith("/swap")) {
      if (failSwapNext) {
        failSwapNext = false;
        return Promise.resolve({
          ok: false,
          json: () => Promise.resolve({ ok: false, error: "Variant out of stock" })
        });
      }
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            ok: true,
            subscription: {
              variantLabel: body.variantLabel,
              unitAmountCents: 2160,
              status: "active"
            }
          })
      });
    }
    if (url.endsWith("/skip")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            ok: true,
            subscription: { currentPeriodEnd: Date.UTC(2027, 6, 1) }
          })
      });
    }
    if (url.endsWith("/pause")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            ok: true,
            subscription: { status: "paused", currentPeriodEnd: Date.UTC(2027, 6, 1) }
          })
      });
    }
    if (url === "/api/orders/billing-portal") {
      return Promise.resolve({
        ok: portalResponse.ok,
        json: () => Promise.resolve(portalResponse.d)
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
  };

  doc.body.innerHTML = '<div id="swapHost"></div>';
  const sec = await ordersSub.mount(doc.getElementById("swapHost"), "tok_swap");
  await flushMicrotasks();

  const cards = sec.querySelectorAll(".orders-sub-card");
  const varSel = cards[0].querySelector(".orders-sub-variant-select");
  check(
    "hydrates variant select with price deltas and disables sold-out option on active card",
    Boolean(varSel) &&
      varSel.options.length === 3 &&
      varSel.options[1].textContent.includes("$21.60") &&
      varSel.options[2].disabled === true &&
      varSel.options[2].textContent.includes("Out of stock")
  );
  check(
    "skips variant select when product has fewer than 2 live options or card is paused",
    !cards[1].querySelector(".orders-sub-variant-select") &&
      Boolean(cards[1].querySelector(".orders-sub-cancel-plan-btn")) &&
      !cards[2].querySelector(".orders-sub-variant-select") &&
      !cards[2].querySelector(".orders-sub-cancel-plan-btn")
  );

  swapMod.bind(sec, subs, "tok_swap", {}, []);
  eq(
    cards[0].querySelectorAll(".orders-sub-cancel-plan-btn").length,
    1,
    "bind() is idempotent and does not duplicate Cancel plan button"
  );

  varSel.value = "Rosemary";
  varSel.dispatchEvent(new win.Event("change", { bubbles: true }));
  const confirmBox = cards[0].querySelector(".orders-sub-confirm");
  check(
    "selecting a new variant opens swap confirmation bar with discounted price",
    confirmBox.hidden === false &&
      confirmBox.dataset.action === "swap" &&
      confirmBox.querySelector(".orders-sub-confirm-text").textContent.includes("Rosemary") &&
      confirmBox.querySelector(".orders-sub-confirm-text").textContent.includes("$21.60")
  );
  cards[0].querySelector(".orders-sub-cancel-btn").click();
  eq(varSel.value, "Cedar", "Keep current reverts variant select to previous value");

  failSwapNext = true;
  varSel.value = "Rosemary";
  varSel.dispatchEvent(new win.Event("change", { bubbles: true }));
  cards[0].querySelector(".orders-sub-confirm-btn").click();
  await flushMicrotasks();
  eq(varSel.value, "Cedar", "swap API failure reverts variant select");
  check(
    "swap API failure shows error feedback",
    cards[0].querySelector(".orders-sub-feedback").textContent.includes("Variant out of stock")
  );

  varSel.value = "Rosemary";
  varSel.dispatchEvent(new win.Event("change", { bubbles: true }));
  cards[0].querySelector(".orders-sub-confirm-btn").click();
  await flushMicrotasks();
  const updatedCard = sec.querySelector('.orders-sub-card[data-sub-id="sub_sw_1"]');
  check(
    "successful swap POSTs /swap, updates card title, and re-hydrates variant select",
    postCalls.some((c) => c.url.endsWith("/swap") && c.body.variantLabel === "Rosemary") &&
      updatedCard.querySelector(".orders-sub-name").textContent.includes("Rosemary") &&
      Boolean(updatedCard.querySelector(".orders-sub-variant-select"))
  );

  updatedCard.querySelector(".orders-sub-cancel-plan-btn").click();
  const saveActions = updatedCard.querySelector(".orders-sub-save-actions");
  check(
    "Cancel plan opens save bar with skip, pause, swap, portal, and keep options",
    Boolean(saveActions && !saveActions.hidden) &&
      Boolean(saveActions.querySelector(".orders-sub-save-skip-btn")) &&
      Boolean(saveActions.querySelector(".orders-sub-save-pause-btn")) &&
      Boolean(saveActions.querySelector(".orders-sub-save-swap-btn")) &&
      Boolean(saveActions.querySelector(".orders-sub-save-portal-btn")) &&
      Boolean(saveActions.querySelector(".orders-sub-save-keep-btn"))
  );
  saveActions.querySelector(".orders-sub-save-keep-btn").click();
  check("Keep plan hides cancel-save bar", updatedCard.querySelector(".orders-sub-confirm").hidden);

  updatedCard.querySelector(".orders-sub-cancel-plan-btn").click();
  updatedCard.querySelector(".orders-sub-save-swap-btn").click();
  check(
    "Switch scent or size hides save bar and shows guidance feedback",
    updatedCard.querySelector(".orders-sub-confirm").hidden &&
      updatedCard
        .querySelector(".orders-sub-feedback")
        .textContent.includes("Choose a new scent or size")
  );

  updatedCard.querySelector(".orders-sub-cancel-plan-btn").click();
  updatedCard.querySelector(".orders-sub-save-skip-btn").click();
  await flushMicrotasks();
  check(
    "Skip next shipment in save bar POSTs /skip and updates next date",
    postCalls.some((c) => c.url.endsWith("/skip")) &&
      updatedCard.querySelector(".orders-sub-next-date").textContent.includes("Jul 1, 2027")
  );

  const origWin = global.window;
  delete global.window;
  try {
    portalResponse = { ok: true, d: { url: "javascript:alert(1)" } };
    updatedCard.querySelector(".orders-sub-cancel-plan-btn").click();
    const portalBtn = updatedCard.querySelector(".orders-sub-save-portal-btn");
    portalBtn.click();
    await flushMicrotasks();
    eq(navCalls.length, 0, "rejects unsafe billing portal URL in save bar");
    eq(portalBtn.disabled, false, "re-enables Continue to cancel button on unsafe URL");

    portalResponse = { ok: true, d: { url: "https://billing.stripe.test/cancel_ok" } };
    portalBtn.click();
    await flushMicrotasks();
    eq(
      navCalls,
      ["https://billing.stripe.test/cancel_ok"],
      "Continue to cancel redirects via root.location.assign without browser window global"
    );
  } finally {
    global.window = origWin;
  }

  updatedCard.querySelector(".orders-sub-cancel-plan-btn").click();
  updatedCard.querySelector(".orders-sub-save-pause-btn").click();
  await flushMicrotasks();
  check(
    "Pause 1 month in save bar POSTs /pause with months: 1 and rerenders paused card",
    postCalls.some((c) => c.url.endsWith("/pause") && c.body.months === 1) &&
      Boolean(sec.querySelector('.orders-sub-card[data-sub-id="sub_sw_1"] .orders-sub-resume-btn'))
  );
  void utils;
}

async function testAddonsModule() {
  console.log("\nYL_ORDERS_SUB_ADDONS");
  const env = await createDomEnv();
  const { win, doc, utils } = env;

  const addonsMod = require(env.paths[4]);

  // 1. eligibleProducts filtering (including #1120 tickets & productIds bundles)
  win.YL_PRODUCTS = {
    products: [
      { id: "ok_1", name: "Good Salve", price: 16, category: "salves", allergens: ["beeswax"] },
      {
        id: "ok_var",
        name: "Variant Balm",
        price: 12,
        category: "body",
        variants: {
          options: [
            { label: "Small", priceDelta: 0 },
            { label: "Large", priceDelta: 6 },
            { label: "Gone", priceDelta: 0, soldOut: true }
          ]
        }
      },
      { id: "coming", name: "Soon", price: 10, comingSoon: true },
      { id: "oos", name: "OOS", price: 10, inStock: false },
      { id: "yallternative-gift-card", name: "Gift Card", price: 25 },
      { id: "custom-box", name: "Custom Box", price: 40 },
      { id: "dig", name: "Digital", price: 10, isDigital: true },
      { id: "ws", name: "Workshop", price: 35, isWorkshop: true },
      { id: "tkt_flag", name: "Flagged Ticket", price: 45, isTicket: true },
      { id: "ticket-salve-night", name: "Salve Night", price: 45 },
      { id: "bnd", name: "Bundle", price: 30, isBundle: true },
      { id: "bnd_ids", name: "Bundle IDs", price: 32, productIds: ["ok_1", "ok_var"] },
      { id: "cat_exc", name: "Cat Workshop", price: 35, category: "workshops" },
      { id: "zero", name: "Zero", price: 0 },
      {
        id: "all_sold",
        name: "All Sold",
        price: 14,
        variants: { options: [{ label: "A", stock: 0 }] }
      }
    ]
  };
  const elig = addonsMod.eligibleProducts();
  eq(
    elig.map((p) => p.id),
    ["ok_1", "ok_var"],
    "eligibleProducts() filters out unavailable, gift-card, digital, workshop, ticket, bundle, zero-price, and sold-out products"
  );

  // 2. getAllergenState localStorage fallback
  win.localStorage.setItem("yl_allergen_profile_v1", JSON.stringify(["beeswax", "unknown_x"]));
  const allergenState = addonsMod.getAllergenState();
  eq(
    allergenState.excluded,
    ["beeswax"],
    "getAllergenState() reads valid allergens from localStorage fallback"
  );
  eq(allergenState.labelFor("beeswax"), "Beeswax", "getAllergenState() maps fallback labels");

  // 3. Catalog load failure, concurrent deduplication, and retry recovery in handle()
  const ordersSub = require(env.paths[1]);
  const apiCalls = [];
  const subState = {
    subscriptionId: "sub_ad_1",
    productId: "ok_1",
    productName: "Good Salve",
    quantity: 1,
    unitAmountCents: 1440,
    intervalKey: "every-30-days",
    currentPeriodEnd: Date.UTC(2027, 7, 1),
    status: "active",
    pendingAddons: []
  };
  global.fetch = (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    apiCalls.push({ url, body });
    if (url === "/api/orders/subscriptions") {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ canOpenBillingPortal: false, subscriptions: [subState] })
      });
    }
    if (url.endsWith("/add-addon")) {
      const added = {
        invoiceItemId: "ii_new_" + (subState.pendingAddons.length + 1),
        productId: body.productId,
        productName: body.productId === "ok_var" ? "Variant Balm" : "Good Salve",
        variantLabel: body.variantLabel || "",
        quantity: body.quantity || 1,
        amountCents: 1800 * (body.quantity || 1)
      };
      subState.pendingAddons = [...subState.pendingAddons, added];
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({ ok: true, subscription: { pendingAddons: subState.pendingAddons } })
      });
    }
    if (url.endsWith("/remove-addon")) {
      subState.pendingAddons = subState.pendingAddons.filter(
        (a) => a.invoiceItemId !== body.invoiceItemId
      );
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({ ok: true, subscription: { pendingAddons: subState.pendingAddons } })
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
  };

  doc.body.innerHTML = '<div id="addonHost"></div>';
  const savedCatalog = win.YL_PRODUCTS;
  delete win.YL_PRODUCTS;

  let loadCalls = 0;
  let deferredResolve = null;
  let deferredReject = null;
  win.YL_UTILS = {
    escapeHtml: utils.escapeHtml,
    money: utils.money,
    tr: utils.tr,
    loadModule: (name) =>
      name === "orders-subscription-addons"
        ? Promise.resolve(addonsMod)
        : Promise.reject(new Error("unexpected")),
    ensureProductsDataLoaded() {
      loadCalls++;
      return new Promise((res, rej) => {
        deferredResolve = res;
        deferredReject = rej;
      });
    }
  };
  win.YL_ORDERS_SUB_ADDONS = addonsMod;

  const sec = await ordersSub.mount(doc.getElementById("addonHost"), "tok_ad");
  await flushMicrotasks();
  const card = sec.querySelector(".orders-sub-card");
  const addonBtn = card.querySelector(".orders-sub-addon-btn");

  addonBtn.click();
  addonBtn.click();
  await flushMicrotasks();
  eq(loadCalls, 1, "concurrent clicks while catalog fetch is in flight trigger only one load");
  eq(addonBtn.disabled, true, "Add one-time item button is disabled while catalog loads");

  deferredReject(new Error("catalog network error"));
  await flushMicrotasks();
  check(
    "failed catalog load shows error in .orders-sub-feedback without mounting empty picker",
    !card.querySelector(".orders-sub-picker") &&
      card.querySelector(".orders-sub-feedback").classList.contains("is-error") &&
      /catalog/i.test(card.querySelector(".orders-sub-feedback").textContent) &&
      addonBtn.disabled === false
  );

  addonBtn.click();
  await flushMicrotasks();
  eq(loadCalls, 2, "second click retries ensureProductsDataLoaded after failure");
  deferredResolve(null);
  await flushMicrotasks();
  check(
    "catalog resolve without YL_PRODUCTS still shows error without mounting empty picker",
    !card.querySelector(".orders-sub-picker") &&
      card.querySelector(".orders-sub-feedback").classList.contains("is-error")
  );

  addonBtn.click();
  await flushMicrotasks();
  eq(loadCalls, 3, "third click retries ensureProductsDataLoaded");
  win.YL_PRODUCTS = savedCatalog;
  deferredResolve(savedCatalog);
  await flushMicrotasks();
  const picker = card.querySelector(".orders-sub-picker");
  check(
    "successful catalog retry clears error feedback and mounts populated picker",
    Boolean(picker && !picker.hidden) &&
      picker.querySelectorAll(".orders-sub-picker-item").length === 2 &&
      card.querySelector(".orders-sub-feedback").hidden === true
  );

  const varRow = picker.querySelector('[data-product-id="ok_var"]');
  const varSelect = varRow.querySelector(".orders-sub-picker-variant");
  varSelect.selectedIndex = 1;
  varSelect.dispatchEvent(new win.Event("change", { bubbles: true }));
  eq(
    varRow.querySelector(".orders-sub-picker-price").textContent,
    "$18",
    "picker variant selection updates displayed price"
  );

  const incBtn = varRow.querySelector('.orders-sub-picker-qty-btn[data-delta="1"]');
  for (let i = 0; i < 6; i++) incBtn.click();
  eq(
    varRow.querySelector(".orders-sub-picker-qty-val").textContent,
    "5",
    "picker quantity clamps at MAX_QTY (5)"
  );
  eq(incBtn.disabled, true, "picker increment button disables at MAX_QTY");

  const hideCb = picker.querySelector(".orders-sub-picker-hide-allergens");
  hideCb.checked = true;
  hideCb.dispatchEvent(new win.Event("change", { bubbles: true }));
  check(
    "Hide items with my allergens hides conflicting item row",
    picker.querySelector('[data-product-id="ok_1"]').hidden === true && varRow.hidden === false
  );

  varRow.querySelector(".orders-sub-picker-add-btn").click();
  await flushMicrotasks();
  check(
    "Add to next box POSTs /add-addon and renders pending add-on row",
    apiCalls.some((c) => c.url.endsWith("/add-addon") && c.body.quantity === 5) &&
      card.querySelectorAll(".orders-sub-addon-row").length === 1
  );

  card.querySelector(".orders-sub-addon-remove-btn").click();
  await flushMicrotasks();
  check(
    "Remove button POSTs /remove-addon and removes pending add-on row",
    apiCalls.some((c) => c.url.endsWith("/remove-addon")) &&
      card.querySelectorAll(".orders-sub-addon-row").length === 0
  );

  picker.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  check(
    "Escape key closes picker and sets aria-expanded=false",
    picker.hidden === true && addonBtn.getAttribute("aria-expanded") === "false"
  );

  addonBtn.click();
  await flushMicrotasks();
  eq(loadCalls, 3, "toggling cached picker does not reload catalog");
  eq(picker.hidden, false, "clicking Add one-time item re-opens cached picker");
}

async function testItemsDecouplingAndOrderNowRefresh() {
  console.log("\nYL_ORDERS_SUB_ITEMS (DECOUPLED FROM SWAP + NO CSS.ESCAPE)");
  const env = await createDomEnv();
  const { win, doc, utils } = env;

  win.YL_PRODUCTS = {
    products: [
      {
        id: "prod_multi_a",
        name: "Cedar Balm",
        price: 20,
        variants: {
          options: [
            { label: "2 oz", priceDelta: 0 },
            { label: "4 oz", priceDelta: 10 }
          ]
        }
      },
      { id: "prod_multi_b", name: "Pine Soak", price: 15 }
    ]
  };

  // Deliberately omit YL_ORDERS_SUB_SWAP and verify CSS.escape is never required
  delete win.YL_ORDERS_SUB_SWAP;
  const origCss = global.CSS;
  delete global.CSS;
  const itemsMod = require(env.paths[5]);
  const ordersSub = require(env.paths[1]);

  win.YL_UTILS = {
    escapeHtml: utils.escapeHtml,
    money: utils.money,
    tr: utils.tr,
    loadModule: (name) =>
      name === "orders-subscriptions-items"
        ? Promise.resolve(itemsMod)
        : Promise.reject(new Error("unexpected " + name))
  };

  const multiSub = {
    subscriptionId: "sub_multi_1",
    productId: "prod_multi_a",
    productName: "Cedar Balm + Pine Soak",
    isMultiItem: true,
    quantity: 1,
    unitAmountCents: 3150,
    intervalKey: "every-30-days",
    currentPeriodEnd: Date.UTC(2027, 8, 1),
    status: "active",
    items: [
      {
        stripeItemId: "si_item_a",
        productId: "prod_multi_a",
        productName: "Cedar Balm",
        variantLabel: "2 oz",
        quantity: 1,
        unitAmountCents: 1800
      },
      {
        stripeItemId: "si_item_b",
        productId: "prod_multi_b",
        productName: "Pine Soak",
        variantLabel: "",
        quantity: 1,
        unitAmountCents: 1350
      }
    ]
  };

  global.fetch = (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    if (url === "/api/orders/subscriptions") {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ canOpenBillingPortal: false, subscriptions: [multiSub] })
      });
    }
    if (url.endsWith("/quantity")) {
      const nextItems = multiSub.items.map((it) =>
        it.stripeItemId === body.stripeItemId ? { ...it, quantity: body.quantity } : it
      );
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            ok: true,
            subscription: { items: nextItems, unitAmountCents: 4950 }
          })
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
  };

  try {
    doc.body.innerHTML = '<div id="itemsHost"></div>';
    const sec = await ordersSub.mount(doc.getElementById("itemsHost"), "tok_items");
    await flushMicrotasks();

    const card = sec.querySelector(".orders-sub-card");
    const rows = card.querySelectorAll(".orders-sub-item-row");
    eq(
      rows.length,
      2,
      "hydrates itemized rows from actions.js even when orders-subscriptions-swap.js is unloaded"
    );

    // Open Send now confirm first, then increment item quantity -> open confirm text refreshes!
    card.querySelector(".orders-sub-order-now-btn").click();
    const confirmText = card.querySelector(".orders-sub-confirm-text");
    check(
      "order-now confirm shows initial shipment total ($31.50)",
      confirmText.textContent.includes("$31.50")
    );

    rows[0].querySelector('.orders-sub-item-qty-btn[data-qty="1"]').click();
    await flushMicrotasks();
    eq(
      rows[0].querySelector(".orders-sub-item-qty-val").textContent,
      "2",
      "itemized quantity updates without relying on global CSS.escape"
    );
    check(
      "open order-now confirm text refreshes to new total ($49.50) after itemized quantity update",
      confirmText.textContent.includes("$49.50")
    );
  } finally {
    if (origCss !== undefined) global.CSS = origCss;
  }
}

async function testRewardsModuleAndOrderNowDiscountClear() {
  console.log("\nYL_ORDERS_SUB_REWARDS + ORDER-NOW DISCOUNT CLEAR");
  const env = await createDomEnv();
  const { win, doc, utils } = env;

  const rewardsMod = require(env.paths[6]);
  const ordersSub = require(env.paths[1]);

  let rewardsState = {
    loyalty: {
      balance: 120,
      threshold: 100,
      rewardCents: 500,
      canRedeem: true,
      rewards: [{ code: "YL-ALT-1111", amountCents: 500, expiresAt: Date.UTC(2028, 1, 1) }]
    },
    referral: { activeRewards: [] }
  };
  const changeEvents = [];

  win.YL_UTILS = {
    escapeHtml: utils.escapeHtml,
    money: utils.money,
    tr: utils.tr,
    loadModule: (name) =>
      name === "orders-subscription-rewards"
        ? Promise.resolve(rewardsMod)
        : Promise.reject(new Error("unexpected " + name))
  };

  const subs = [
    {
      subscriptionId: "sub_rw_1",
      productId: "sleep-salve",
      productName: "Sleep Salve",
      quantity: 1,
      unitAmountCents: 1800,
      intervalKey: "every-30-days",
      currentPeriodEnd: Date.UTC(2027, 9, 1),
      status: "active"
    },
    {
      subscriptionId: "sub_rw_2",
      productId: "pine-soak",
      productName: "Pine Soak",
      quantity: 1,
      unitAmountCents: 1600,
      intervalKey: "every-30-days",
      currentPeriodEnd: Date.UTC(2027, 9, 1),
      status: "active"
    }
  ];

  global.fetch = (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    if (url === "/api/orders/subscriptions") {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ canOpenBillingPortal: false, subscriptions: subs })
      });
    }
    if (url === "/api/loyalty/redeem") {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            ok: true,
            reward: { code: "YL-MINT-9999", amountCents: 500 },
            loyalty: { ...rewardsState.loyalty, balance: 20, canRedeem: false }
          })
      });
    }
    if (url.endsWith("/apply-reward")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            ok: true,
            subscription: {
              appliedDiscount: { code: body.code, amountOffCents: 500 }
            }
          })
      });
    }
    if (url.endsWith("/order-now")) {
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            ok: true,
            subscription: { currentPeriodEnd: Date.UTC(2027, 10, 1) }
          })
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
  };

  doc.body.innerHTML = '<div id="rwHost"></div>';
  const sec = await ordersSub.mount(doc.getElementById("rwHost"), "tok_rw", {
    getRewards: () => rewardsState,
    onRewardsChanged: (ch) => {
      changeEvents.push(ch);
      if (ch.loyalty) rewardsState.loyalty = ch.loyalty;
      if (ch.code) {
        rewardsState.loyalty.rewards = rewardsState.loyalty.rewards.filter(
          (r) => r.code !== ch.code
        );
      }
    }
  });
  await flushMicrotasks();

  const [card1, card2] = sec.querySelectorAll(".orders-sub-card");
  check(
    "Apply reward button renders as btn-outline when enablePromoCodes !== false",
    card1.querySelector(".orders-sub-reward-btn").classList.contains("btn-outline")
  );

  // Open reward trays on BOTH sibling cards
  card1.querySelector(".orders-sub-reward-btn").click();
  card2.querySelector(".orders-sub-reward-btn").click();
  await flushMicrotasks();
  check(
    "both sibling cards can open reward trays before a reward is spent",
    Boolean(card1.querySelector(".orders-sub-reward-tray")) &&
      Boolean(card2.querySelector(".orders-sub-reward-tray"))
  );

  // Redeem & apply on card1 -> calls opts.onRewardsChanged AND closes sibling card2 tray!
  card1.querySelector(".orders-sub-reward-redeem-btn").click();
  card1.querySelector(".orders-sub-reward-confirm-btn").click();
  await flushMicrotasks();
  check(
    "redeem & apply invokes opts.onRewardsChanged with updated loyalty snapshot and spent code",
    changeEvents.some((e) => e.loyalty?.balance === 20) &&
      changeEvents.some((e) => e.code === "YL-MINT-9999")
  );
  check(
    "applying reward on card1 closes open sibling reward tray on card2",
    !card1.querySelector(".orders-sub-reward-tray") &&
      !card2.querySelector(".orders-sub-reward-tray") &&
      card2.querySelector(".orders-sub-reward-btn").getAttribute("aria-expanded") === "false"
  );
  check(
    "applied discount pill renders on card1 and locks Apply reward button",
    card1.querySelector(".orders-sub-discount").textContent.includes("YL-MINT-9999") &&
      card1.querySelector(".orders-sub-reward-btn").disabled === true
  );

  // Clicking Send now deducts $5.00 appliedDiscount ($18.00 - $5.00 = $13.00)
  card1.querySelector(".orders-sub-order-now-btn").click();
  check(
    "orderNowMsg deducts appliedDiscount from quoted total ($13)",
    /Bill \$13(?:\.00)? and ship/.test(card1.querySelector(".orders-sub-confirm-text").textContent)
  );

  // Confirming Send now clears appliedDiscount pill and unlocks Apply reward button
  card1.querySelector(".orders-sub-confirm-btn").click();
  await flushMicrotasks();
  check(
    "order-now success clears .orders-sub-discount pill and unlocks Apply reward button",
    !card1.querySelector(".orders-sub-discount") &&
      card1.querySelector(".orders-sub-reward-btn").disabled === false
  );

  // Verify enablePromoCodes === false hides Apply reward button
  win.YL_CONTENT = { site: { enablePromoCodes: false } };
  doc.body.innerHTML = '<div id="rwOffHost"></div>';
  const secOff = await ordersSub.mount(doc.getElementById("rwOffHost"), "tok_rw_off");
  await flushMicrotasks();
  check(
    "enablePromoCodes === false omits Apply reward button",
    !secOff.querySelector(".orders-sub-reward-btn")
  );
  delete win.YL_CONTENT;
}

async function main() {
  await testActionsAndSwapRetryRecovery();
  await testSwapModule();
  await testAddonsModule();
  await testItemsDecouplingAndOrderNowRefresh();
  await testRewardsModuleAndOrderNowDiscountClear();
  console.log(`\norders-subscriptions-modules.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
