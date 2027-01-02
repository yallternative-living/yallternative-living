#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Dedicated Node-only unit suite for assets/js/cart-drawer.js and
 * assets/js/loyalty-drawer.js using static fixtures from scripts/fixtures/catalog/
 * and a happy-dom harness.
 *
 * Covers:
 *   1. Multi-card gift redemption (4th & 5th cards, 6th-card rejection at MAX_GIFT_CARDS=5)
 *   2. Rapid Enter key deduplication while gift card or promo lookups are in flight
 *   3. Loyalty drawer lazy-load failure recovery and retry
 *   4. Turnstile rejection recovery in loyalty-drawer.js (email & resend flows)
 *   5. Mobile drawer state regressions (open/close inert, options accordion,
 *      footer scroll preservation, dock slot stability, undo notice interaction)
 *
 * Run: node scripts/cart-drawer.test.js
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const FIXTURE_DIR = path.join(ROOT, "scripts", "fixtures", "catalog");

const fixtureProducts = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, "products.json"), "utf8")
);
const fixtureCatalogConfig = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, "catalog-config.json"), "utf8")
);
const fixtureContent = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "content.json"), "utf8"));

let passed = 0;
let failed = 0;

function assert(cond, label) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${label}`);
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
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

async function flushMicrotasks() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function setupDomEnvironment() {
  const { Window } = await import("happy-dom");
  const win = new Window({ url: "https://yallternativeliving.com/shop.html" });
  const doc = win.document;
  doc.body.innerHTML =
    '<header><button type="button" class="cart-toggle">Cart</button></header><main id="main-content"><p>Shop</p></main>';

  // Bind DOM globals so browser modules behave identically to a browser page.
  global.window = win;
  global.document = doc;
  global.HTMLElement = win.HTMLElement;
  global.Element = win.Element;
  global.Node = win.Node;
  global.Event = win.Event;
  global.KeyboardEvent = win.KeyboardEvent;
  global.MouseEvent = win.MouseEvent;
  global.CustomEvent = win.CustomEvent;
  global.localStorage = win.localStorage;
  global.sessionStorage = win.sessionStorage;

  win.YL_PRODUCTS = fixtureProducts;
  win.YL_CONTENT = {
    site: Object.assign({}, fixtureContent.site, {
      enableLoyaltyPoints: true,
      loyaltyPointsPerDollar: 1,
      enablePromoCodes: true,
      shippingFlat: fixtureCatalogConfig.shop?.shippingFlat ?? 10,
      freeShippingThreshold: fixtureCatalogConfig.shop?.freeShippingThreshold ?? 40
    })
  };

  // Load shared utilities and modules fresh into this Window.
  const utilsPath = require.resolve("../assets/js/storefront-utils.js");
  const a11yPath = require.resolve("../assets/js/modules/a11y-focus-live.js");
  const a11yDrawerPath = require.resolve("../assets/js/modules/a11y-drawer.js");
  const drawerPath = require.resolve("../assets/js/cart-drawer.js");
  const loyaltyPath = require.resolve("../assets/js/loyalty-drawer.js");
  for (const p of [utilsPath, a11yPath, a11yDrawerPath, drawerPath, loyaltyPath]) {
    delete require.cache[p];
  }

  win.YL_UTILS = require(utilsPath);
  win.YL_A11y = require(a11yPath);
  win.YL_A11yDrawer = require(a11yDrawerPath);
  const cartDrawerMod = require(drawerPath);
  const loyaltyDrawerMod = require(loyaltyPath);

  return { win, doc, cartDrawerMod, loyaltyDrawerMod };
}

function createDrawerHarness(env, opts = {}) {
  const { win, doc, cartDrawerMod } = env;
  const sampleProduct = fixtureProducts.products.find(
    (p) => p && p.id && Number(p.price) >= 15 && p.id !== "yallternative-gift-card"
  );
  if (!sampleProduct) {
    throw new Error("Fixture products.json must contain a physical product priced >= $15");
  }

  const state = Object.assign(
    {
      items: [
        {
          id: sampleProduct.id,
          name: sampleProduct.name,
          price: Number(sampleProduct.price) || 20,
          qty: 2,
          image: sampleProduct.image || "assets/img/logo.png",
          variantLabel: ""
        }
      ],
      savedForLater: [],
      appliedGiftCards: [],
      appliedPromo: null,
      giftCardOpen: false,
      giftCardDraft: "",
      giftCardError: "",
      giftCardLoading: false,
      promoOpen: false,
      promoDraft: "",
      promoError: "",
      promoLoading: false,
      optionsOpen: null,
      isPickup: false,
      pickupMarket: "",
      isGiftOrder: false,
      hidePrices: true,
      giftWrap: false,
      giftMessage: "",
      storageNotice: "",
      undoItem: null,
      loyaltySignInOpen: false,
      loyaltyLoading: false,
      loyaltyLoadError: ""
    },
    opts.state || {}
  );

  const calls = {
    checkGiftCardBalance: [],
    runPromo: [],
    loadModule: [],
    armUndoTimer: [],
    undoRemove: 0,
    announce: [],
    save: 0
  };

  let drawerApi = null;
  const liveEl = doc.createElement("div");
  liveEl.className = "sr-only";
  doc.body.appendChild(liveEl);

  const subtotal = (items) =>
    (items || []).reduce((sum, it) => sum + (Number(it.price) || 0) * (Number(it.qty) || 0), 0);

  const cardCents = (c) => Math.max(0, Math.round((Number(c?.balance) || 0) * 100));
  const gcBalanceCents = () => state.appliedGiftCards.reduce((s, c) => s + cardCents(c), 0);

  const cartTotals = () => {
    const sub = subtotal(state.items);
    const giftWrapCost = state.isGiftOrder && state.giftWrap ? 5 : 0;
    const promoDiscount =
      state.appliedPromo && state.appliedPromo.amountOffCents
        ? Math.min(sub, Number(state.appliedPromo.amountOffCents) / 100)
        : 0;
    const shippingCost = state.isPickup || sub >= 40 ? 0 : 10;
    const buyingGC = false;
    let remaining = Math.max(
      0,
      Math.round((sub + giftWrapCost + shippingCost - promoDiscount) * 100)
    );
    const gcShares = state.appliedGiftCards.map((c) => {
      const bal = cardCents(c);
      const used = Math.min(remaining, bal);
      remaining -= used;
      return { code: c.code, balance: c.balance, applied: used / 100 };
    });
    const gcDiscount = gcShares.reduce((s, x) => s + x.applied, 0);
    const estimatedTotal = Math.max(
      0,
      Math.round((sub + giftWrapCost + shippingCost - promoDiscount - gcDiscount) * 100) / 100
    );
    return {
      subtotal: sub,
      physicalSubtotal: sub,
      shippingCost,
      giftWrapCost,
      buyingGiftCard: buyingGC,
      promoEnabled: true,
      promoActive: !!state.appliedPromo,
      promoDiscount,
      gcShares,
      gcDiscount,
      estimatedTotal
    };
  };

  const ctx = {
    state,
    save: () => {
      calls.save++;
    },
    updateBadges: () => {},
    announce: (msg) => {
      calls.announce.push(msg);
    },
    announceAdded: () => {},
    ensureLiveEl: () => liveEl,
    addToList:
      opts.addToList ||
      ((list, item) => {
        const key = `${item.id}::${item.variantLabel || ""}`;
        const existing = list.find((it) => `${it.id}::${it.variantLabel || ""}` === key);
        if (existing) {
          return list.map((it) =>
            `${it.id}::${it.variantLabel || ""}` === key ? { ...it, qty: (it.qty || 1) + 1 } : it
          );
        }
        return list.concat([Object.assign({ qty: 1 }, item)]);
      }),
    makeCartLine: (it) => Object.assign({ qty: 1 }, it),
    lineKey: (it) => `${it.id}::${it.variantLabel || ""}`,
    unitPrice: (it) => (Number(it.price) || 0) + (Number(it.variantDelta) || 0),
    subtotal,
    physicalSubtotal: subtotal,
    gcBalanceCents,
    cartTotals,
    roomFor: opts.roomFor || (() => 99),
    optionCounted: opts.optionCounted || (() => 0),
    isOptionSoldOut: opts.isOptionSoldOut || (() => false),
    shipsNothing: () => false,
    catalogEntry: (id) =>
      (opts.getCatalog ? opts.getCatalog() : fixtureProducts).products.find((p) => p.id === id) ||
      null,
    catalogBundle: () => null,
    getCatalog: opts.getCatalog || (() => fixtureProducts),
    normalizeBundleVariants: () => null,
    normalizePromoCode: (raw) => {
      const clean = String(raw || "")
        .replace(/\s+/g, "")
        .toUpperCase();
      return /^[A-Z0-9_-]{2,40}$/.test(clean) ? clean : "";
    },
    promoDiscountFor: () => 0,
    getShippingMilestones: () => [{ threshold: 40, reward: "Free Shipping" }],
    calculateMilestoneStatus: () => ({
      message: "Free shipping unlocked!",
      pct: 100,
      next: null,
      remaining: 0,
      unlocked: true
    }),
    freeGiftFor: () => null,
    selectedFreeGiftOption: () => null,
    giftWrapConfig: () => ({ enabled: true, price: 5, label: "Gift wrap" }),
    getActiveRuleForItem: () => null,
    itemMatchesRule: opts.itemMatchesRule || (() => false),
    ruleQualifyingCount: opts.ruleQualifyingCount || (() => 0),
    calculateDispatchStatus: () => ({ message: "Ships within 2 business days." }),
    upcomingPickupEvents: () => [],
    pickupLabelFor: (evt) =>
      evt
        ? (evt.name || "Pop-up Market") +
          " \u2014 " +
          (evt.dateLabel || "") +
          " (" +
          (evt.location || "Landrum, SC") +
          ")"
        : "",
    pickupOptionText: () => "",
    pickupDetailFor: () => "",
    giftRecipientErr: () => "",
    buyingGiftCard: () => false,
    pendingPromo: () => "",
    runPromo:
      opts.runPromo ||
      ((fn) => {
        calls.runPromo.push(fn);
      }),
    syncPromoBanner: () => {},
    schedulePromoRevalidate: () => {},
    applyPendingPromo: () => {},
    applyPromoCode: (promo) => {
      state.appliedPromo = promo;
      drawerApi?.render();
    },
    removePromo: () => {
      state.appliedPromo = null;
      drawerApi?.render();
    },
    applyGiftCard:
      opts.applyGiftCard ||
      ((data) => {
        if (!data || !data.valid || !data.code) return false;
        const code = String(data.code).trim().toUpperCase();
        const balance = Number(data.balance);
        if (!isFinite(balance) || balance <= 0) return false;
        const card = { code, balance: Math.round(balance * 100) / 100, valid: true };
        const existingIdx = state.appliedGiftCards.findIndex((c) => c.code === code);
        if (existingIdx !== -1) {
          state.appliedGiftCards[existingIdx] = card;
        } else {
          if (state.appliedGiftCards.length >= 5) return false;
          state.appliedGiftCards.push(card);
        }
        state.giftCardError = "";
        state.giftCardOpen = false;
        drawerApi?.render();
        return true;
      }),
    checkGiftCardBalance:
      opts.checkGiftCardBalance ||
      ((code) => {
        calls.checkGiftCardBalance.push(code);
        return Promise.resolve({ valid: true, code, balance: 5 });
      }),
    serverErrorCopy: (_code, _params, fallback) => fallback || "Error",
    trackPromoRejected: () => {},
    changeQty: () => {},
    changeVariant: () => {},
    setGiftDeliverOn: () => {},
    setGiftRecipientEmail: () => {},
    saveForLater: () => {},
    armUndoTimer: (ms) => {
      calls.armUndoTimer.push(ms);
    },
    removeLine: () => {},
    undoRemove: () => {
      calls.undoRemove++;
    },
    checkout: () => {},
    checkoutButtonLabel: () => "Checkout",
    syncCheckoutButton: () => {},
    isCheckoutBusy: () => false,
    syncCartExpressCheckout: () => {},
    setExpressCtx: () => {},
    setExpressTotalDue: () => {},
    shareCart: () => {},
    loadModule:
      opts.loadModule ||
      ((name, globalName) => {
        calls.loadModule.push({ name, globalName });
        return win[globalName]
          ? Promise.resolve(win[globalName])
          : Promise.reject(new Error("Chunk load failed"));
      }),
    getOrdersSessionToken: () => opts.ordersSessionToken || "",
    onLoyaltySession: () => {},
    redeemLoyaltyPoints: () => Promise.resolve({})
  };

  drawerApi = cartDrawerMod.create(ctx);
  return { drawerApi, state, calls, ctx };
}

function fireEnter(win, inputEl) {
  const ev = new win.KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true
  });
  inputEl.dispatchEvent(ev);
  return ev;
}

async function testMultiGiftCards(env) {
  console.log("\n=== 1. Multi-card gift redemption (4th & 5th cards + 6th-card rejection) ===");
  const { win } = env;
  delete win.YL_LOYALTY_DRAWER;

  const { drawerApi, state, calls } = createDrawerHarness(env, {
    state: { optionsOpen: true }
  });
  drawerApi.openDrawer();

  const applyOneCard = async (code) => {
    const toggle = drawerApi.footQuery(".yl-cart-giftcard-toggle:not(.yl-cart-promo-toggle)");
    assert(!!toggle, `Add gift card toggle is visible before applying ${code}`);
    if (!state.giftCardOpen) {
      toggle.click();
    }
    const input = drawerApi.footQuery("#yl-cart-giftcard-input");
    assert(!!input, `Gift card input renders for ${code}`);
    input.value = code;
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
    const btn = drawerApi.footQuery(".yl-cart-giftcard-btn:not(.yl-cart-promo-btn)");
    btn.click();
    await flushMicrotasks();
  };

  // Apply 3 cards first
  await applyOneCard("YALL-AAAA-1111-0001");
  await applyOneCard("YALL-BBBB-2222-0002");
  await applyOneCard("YALL-CCCC-3333-0003");
  eq(state.appliedGiftCards.length, 3, "3 gift cards applied");

  // Regression check: old MAX_GIFT_CARDS=3 hid the toggle after 3 cards
  const toggleAtThree = drawerApi.footQuery(".yl-cart-giftcard-toggle:not(.yl-cart-promo-toggle)");
  assert(
    !!toggleAtThree && toggleAtThree.textContent.includes("Add another gift card"),
    "Add another gift card toggle stays visible after 3 cards"
  );

  // Apply 4th and 5th cards through the drawer UI
  await applyOneCard("YALL-DDDD-4444-0004");
  eq(state.appliedGiftCards.length, 4, "4th gift card applied through drawer UI");
  assert(
    !!drawerApi.footQuery(".yl-cart-giftcard-toggle:not(.yl-cart-promo-toggle)"),
    "Add another gift card toggle stays visible after 4 cards"
  );

  await applyOneCard("YALL-EEEE-5555-0005");
  eq(state.appliedGiftCards.length, 5, "5th gift card applied through drawer UI");
  const appliedRows = drawerApi.getFootEl().querySelectorAll(".yl-cart-giftcard-applied");
  eq(appliedRows.length, 5, "All 5 applied gift card rows are rendered in drawer");
  assert(
    appliedRows[0].textContent.includes("$5 available") &&
      !appliedRows[0].textContent.includes("NaN"),
    `Applied gift card banner renders formatted dollar balance (got: ${appliedRows[0].textContent.trim()})`
  );
  const discountLines = drawerApi.getFootEl().querySelectorAll(".yl-cart-discount-line");
  eq(discountLines.length, 5, "Breakdown renders all 5 gift card discount lines");
  const itemSub = state.items[0].price * state.items[0].qty;
  const expectedShipping = itemSub >= 40 ? 0 : 10;
  const expectedTotal = Math.max(0, itemSub + expectedShipping - 25);
  const expectedTotalFmt = env.win.YL_UTILS.money(expectedTotal);
  const totalDueEl = drawerApi.footQuery(".yl-cart-total-due strong");
  assert(
    !!totalDueEl && totalDueEl.textContent.trim() === expectedTotalFmt,
    `Estimated total reflects 5 gift cards (${expectedTotalFmt}, got ${totalDueEl?.textContent})`
  );
  eq(
    drawerApi.footQuery(".yl-cart-giftcard-toggle:not(.yl-cart-promo-toggle)"),
    null,
    "Add gift card toggle hides once 5 cards are applied"
  );

  // Attempt a 6th card when the form is still open (e.g. concurrent tab/API apply)
  const gc4Cards = state.appliedGiftCards.slice(0, 4);
  state.appliedGiftCards = gc4Cards.slice();
  state.giftCardOpen = true;
  drawerApi.render();
  // Now 5th card arrives in state while form is already open in the DOM
  state.appliedGiftCards.push({ code: "YALL-EEEE-5555-0005", balance: 5, valid: true });
  const sixthInput = drawerApi.footQuery("#yl-cart-giftcard-input");
  sixthInput.value = "YALL-FFFF-6666-0006";
  const countBeforeSixth = calls.checkGiftCardBalance.length;
  fireEnter(win, sixthInput);
  await flushMicrotasks();

  eq(
    calls.checkGiftCardBalance.length,
    countBeforeSixth,
    "6th gift card is blocked before calling checkGiftCardBalance"
  );
  eq(
    state.giftCardError,
    "You can apply up to 5 gift cards per order.",
    "6th gift card sets clear 5-card limit error message"
  );
  eq(state.appliedGiftCards.length, 5, "6th gift card is not added to appliedGiftCards");

  // Removing 1 card brings back the toggle for a replacement 5th card
  const firstRemove = drawerApi.footQuery(".yl-cart-giftcard-remove:not(.yl-cart-promo-remove)");
  assert(!!firstRemove, "Remove button exists for applied gift cards");
  firstRemove.click();
  eq(state.appliedGiftCards.length, 4, "Removing a card reduces applied count to 4");
  assert(
    !!drawerApi.footQuery(".yl-cart-giftcard-toggle:not(.yl-cart-promo-toggle)"),
    "Add another gift card toggle reappears after removing one of 5 cards"
  );

  drawerApi.closeDrawer();
}

async function testEnterWhileLoadingGuards(env) {
  console.log("\n=== 2. Enter-while-loading deduplication (gift card & promo) ===");
  const { win } = env;

  // 2a. Gift card Enter-while-loading guard
  const pendingGc = deferred();
  const gcCalls = [];
  const gcHarness = createDrawerHarness(env, {
    state: { optionsOpen: true, giftCardOpen: true },
    checkGiftCardBalance: (code) => {
      gcCalls.push(code);
      return pendingGc.promise;
    }
  });
  gcHarness.drawerApi.openDrawer();

  const gcInput1 = gcHarness.drawerApi.footQuery("#yl-cart-giftcard-input");
  gcInput1.value = "YALL-RACE-1234-5678";
  fireEnter(win, gcInput1);
  // Second Enter on the original input reference AND on the re-rendered input while loading
  fireEnter(win, gcInput1);
  const gcInput2 = gcHarness.drawerApi.footQuery("#yl-cart-giftcard-input");
  const gcBtnLoading = gcHarness.drawerApi.footQuery(
    ".yl-cart-giftcard-btn:not(.yl-cart-promo-btn)"
  );
  assert(
    gcHarness.state.giftCardLoading === true,
    "giftCardLoading is true while lookup is in flight"
  );
  assert(gcBtnLoading.disabled === true, "Gift card Apply button is disabled while loading");
  fireEnter(win, gcInput2);
  eq(gcCalls.length, 1, "Rapid Enter during gift card lookup fires exactly 1 request");

  pendingGc.resolve({ valid: true, code: "YALL-RACE-1234-5678", balance: 10 });
  await flushMicrotasks();
  eq(gcHarness.state.giftCardLoading, false, "giftCardLoading resets after lookup resolves");
  eq(gcHarness.state.appliedGiftCards.length, 1, "Gift card applies cleanly after lookup resolves");
  gcHarness.drawerApi.closeDrawer();

  // 2b. Promo code Enter-while-loading guard + runPromo failure fallback
  const promoCalls = [];
  let failNextPromo = false;
  const promoHarness = createDrawerHarness(env, {
    state: { optionsOpen: true, promoOpen: true },
    runPromo: (fn, onFail) => {
      promoCalls.push({ fn, onFail });
      if (failNextPromo && typeof onFail === "function") onFail();
    }
  });
  promoHarness.drawerApi.openDrawer();

  const promoInput1 = promoHarness.drawerApi.footQuery("#yl-cart-promo-input");
  promoInput1.value = "SAVE10";
  fireEnter(win, promoInput1);
  // Second Enter on original input AND on re-rendered input while promoLoading is true
  fireEnter(win, promoInput1);
  const promoInput2 = promoHarness.drawerApi.footQuery("#yl-cart-promo-input");
  const promoBtnLoading = promoHarness.drawerApi.footQuery(".yl-cart-promo-btn");
  assert(
    promoHarness.state.promoLoading === true,
    "promoLoading is true while lookup is in flight"
  );
  assert(promoBtnLoading.disabled === true, "Promo Apply button is disabled while loading");
  fireEnter(win, promoInput2);
  eq(promoCalls.length, 1, "Rapid Enter during promo lookup fires exactly 1 request");

  // Triggering the runPromo failure callback clears promoLoading and renders an alert
  promoCalls[0].onFail();
  eq(promoHarness.state.promoLoading, false, "runPromo failure clears promoLoading");
  const promoErrEl = promoHarness.drawerApi.footQuery(".yl-cart-promo-msg");
  assert(
    !!promoErrEl && promoErrEl.getAttribute("role") === "alert",
    "runPromo failure renders inline alert message"
  );

  // Once loading clears, a new Enter submission is allowed again
  failNextPromo = false;
  const promoInput3 = promoHarness.drawerApi.footQuery("#yl-cart-promo-input");
  promoInput3.value = "SAVE20";
  fireEnter(win, promoInput3);
  eq(promoCalls.length, 2, "Promo lookup is allowed again after promoLoading clears");
  promoHarness.drawerApi.closeDrawer();
}

async function testLoyaltyLazyLoadRecovery(env) {
  console.log("\n=== 3. Loyalty lazy-load failure recovery ===");
  const { win, loyaltyDrawerMod } = env;
  delete win.YL_LOYALTY_DRAWER;
  loyaltyDrawerMod.reset();

  let loadAttempts = 0;
  let loadMode = "pending";
  let pendingLoad = deferred();
  const harness = createDrawerHarness(env, {
    loadModule: (name, globalName) => {
      loadAttempts++;
      if (name === "loyalty-drawer" && globalName === "YL_LOYALTY_DRAWER") {
        if (loadMode === "pending") return pendingLoad.promise;
        if (loadMode === "malformed") return Promise.resolve({});
        if (loadMode === "fail") return Promise.reject(new Error("Network offline"));
        win.YL_LOYALTY_DRAWER = loyaltyDrawerMod;
        return Promise.resolve(loyaltyDrawerMod);
      }
      return Promise.reject(new Error("Unexpected module"));
    }
  });
  harness.drawerApi.openDrawer();

  const signInBtn = harness.drawerApi.footQuery(".yl-cart-loyalty-signin");
  assert(!!signInBtn, "Loyalty Sign in to redeem button renders when signed out");
  assert(!signInBtn.disabled, "Loyalty sign-in button starts enabled");

  // 3a. Click starts load; intermediate render() keeps button disabled and does NOT double-call loadModule
  signInBtn.click();
  assert(signInBtn.disabled === true, "Loyalty sign-in button disables while chunk is loading");
  assert(harness.state.loyaltyLoading === true, "state.loyaltyLoading persists across renders");
  harness.drawerApi.render();
  const midRenderBtn = harness.drawerApi.footQuery(".yl-cart-loyalty-signin");
  assert(
    !!midRenderBtn && midRenderBtn.disabled === true,
    "Intermediate render keeps .yl-cart-loyalty-signin disabled while loading"
  );
  eq(loadAttempts, 1, "Intermediate render does not trigger duplicate loadModule call");

  // First attempt rejects -> resets state and shows retry alert
  pendingLoad.reject(new Error("Network offline"));
  await flushMicrotasks();

  eq(loadAttempts, 1, "loadModule called once on first sign-in click");
  eq(harness.state.loyaltyLoading, false, "Failed loyalty chunk load clears loyaltyLoading");
  eq(
    harness.state.loyaltySignInOpen,
    false,
    "Failed loyalty chunk load resets state.loyaltySignInOpen to false"
  );
  const errEl = harness.drawerApi.footQuery(".yl-cart-loyalty-card .yl-cart-lv-err");
  assert(
    !!errEl && errEl.getAttribute("role") === "alert" && errEl.textContent.includes("Try again"),
    "Failed loyalty chunk load renders actionable retry alert"
  );
  const retryBtn = harness.drawerApi.footQuery(".yl-cart-loyalty-signin");
  assert(
    !!retryBtn && !retryBtn.disabled,
    "Loyalty sign-in button re-renders enabled after chunk load failure"
  );

  // 3b. Malformed resolved module lacking openSignIn still surfaces retry alert instead of failing silently
  loadMode = "malformed";
  retryBtn.click();
  await flushMicrotasks();
  eq(loadAttempts, 2, "Malformed chunk attempt calls loadModule");
  eq(harness.state.loyaltySignInOpen, false, "Malformed chunk resets loyaltySignInOpen");
  assert(
    !!harness.drawerApi.footQuery(".yl-cart-loyalty-card .yl-cart-lv-err"),
    "Malformed chunk renders actionable retry alert"
  );

  // 3c. Third click succeeds when network & module recover
  loadMode = "ok";
  harness.drawerApi.footQuery(".yl-cart-loyalty-signin").click();
  await flushMicrotasks();

  eq(loadAttempts, 3, "Retry click invokes loadModule again");
  eq(harness.state.loyaltySignInOpen, true, "Successful retry keeps loyaltySignInOpen true");
  eq(harness.state.loyaltyLoadError, "", "Successful retry clears loyaltyLoadError");
  assert(
    !!harness.drawerApi.footQuery(".yl-cart-lv-form"),
    "Inline loyalty sign-in form renders after retry succeeds"
  );

  harness.drawerApi.closeDrawer();

  // 3d. renderDrawer() lazy-load failure when loyaltySignInOpen is preset before open
  delete win.YL_LOYALTY_DRAWER;
  loyaltyDrawerMod.reset();
  const presetHarness = createDrawerHarness(env, {
    state: { loyaltySignInOpen: true },
    loadModule: () => Promise.reject(new Error("Offline during renderDrawer"))
  });
  presetHarness.drawerApi.openDrawer();
  await flushMicrotasks();
  eq(presetHarness.state.loyaltyLoading, false, "renderDrawer failure clears loyaltyLoading");
  eq(presetHarness.state.loyaltySignInOpen, false, "renderDrawer failure resets loyaltySignInOpen");
  assert(
    !!presetHarness.drawerApi.footQuery(".yl-cart-loyalty-card .yl-cart-lv-err"),
    "renderDrawer lazy-load failure displays retry alert"
  );
  presetHarness.drawerApi.closeDrawer();
}

async function testTurnstileRejectionRecovery(env) {
  console.log("\n=== 4. Turnstile rejection recovery & epoch reset in loyalty-drawer.js ===");
  const { win, loyaltyDrawerMod } = env;
  loyaltyDrawerMod.reset();
  win.YL_LOYALTY_DRAWER = loyaltyDrawerMod;

  let turnstileShouldReject = true;
  let resetTurnstileCount = 0;
  let fetchCalls = 0;

  win.YL_TELEMETRY = {
    waitForTurnstileToken: () => {
      if (turnstileShouldReject) {
        return Promise.reject(new TypeError("Cannot read properties of undefined (reading 'x')"));
      }
      return Promise.resolve("ts_valid_token_123");
    },
    resetTurnstile: () => {
      resetTurnstileCount++;
    }
  };

  const origFetch = global.fetch;
  let nextFetchDeferred = null;
  global.fetch = () => {
    fetchCalls++;
    if (nextFetchDeferred) {
      const p = nextFetchDeferred.promise;
      nextFetchDeferred = null;
      return p;
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ ok: true, message: "We emailed your 6-digit code." })
    });
  };

  try {
    const harness = createDrawerHarness(env, {
      state: { loyaltySignInOpen: true }
    });
    harness.drawerApi.openDrawer();

    // Open sign-in form and submit email when Turnstile rejects with an internal TypeError
    const emailInput = harness.drawerApi.footQuery("#yl-cart-lv-in");
    assert(!!emailInput, "Loyalty email input renders when sign-in is open");
    emailInput.value = "shopper@example.com";
    emailInput.dispatchEvent(new win.Event("input", { bubbles: true }));

    const form = harness.drawerApi.footQuery(".yl-cart-lv-form");
    form.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
    await flushMicrotasks();

    eq(fetchCalls, 0, "Turnstile rejection aborts before calling /api/orders/request-code");
    eq(resetTurnstileCount, 1, "Turnstile rejection calls resetTurnstile");
    const submitAfterFail = harness.drawerApi.footQuery(".yl-cart-lv-submit");
    assert(
      !!submitAfterFail && !submitAfterFail.disabled,
      "Submit button is re-enabled after Turnstile rejection (auth.busy cleared)"
    );
    eq(
      submitAfterFail.textContent,
      "Send 6-digit code",
      "Submit button label resets after Turnstile rejection"
    );
    const errAfterFail = harness.drawerApi.footQuery(".yl-cart-lv-err");
    assert(
      !!errAfterFail &&
        errAfterFail.getAttribute("role") === "alert" &&
        errAfterFail.textContent.includes("Verification failed") &&
        !errAfterFail.textContent.includes("Cannot read properties"),
      "Turnstile rejection displays safe user-facing alert without leaking internal exception messages"
    );

    // Retry submit with Turnstile succeeding
    turnstileShouldReject = false;
    const retryForm = harness.drawerApi.footQuery(".yl-cart-lv-form");
    retryForm.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
    await flushMicrotasks();

    eq(fetchCalls, 1, "Retry after Turnstile recovery posts to /api/orders/request-code");
    const codeInput = harness.drawerApi.footQuery('#yl-cart-lv-in[name="code"]');
    assert(!!codeInput, "Successful retry advances loyalty form to 6-digit code step");

    // Also verify Turnstile rejection on "Resend code" re-enables all 3 buttons
    turnstileShouldReject = true;
    const resendBtn = harness.drawerApi.footQuery(".yl-cart-lv-resend");
    assert(!!resendBtn && !resendBtn.disabled, "Resend code button is enabled in code step");
    resendBtn.click();
    await flushMicrotasks();

    eq(resetTurnstileCount, 2, "Resend Turnstile rejection calls resetTurnstile");
    const verifyBtn = harness.drawerApi.footQuery(".yl-cart-lv-submit");
    const resendAfter = harness.drawerApi.footQuery(".yl-cart-lv-resend");
    const changeAfter = harness.drawerApi.footQuery(".yl-cart-lv-change");
    assert(
      !verifyBtn.disabled && !resendAfter.disabled && !changeAfter.disabled,
      "All loyalty buttons (Verify, Resend, Change) re-enable after resend Turnstile rejection"
    );

    // Epoch guard: calling reset() while a code request is in flight discards stale response
    turnstileShouldReject = false;
    const slowFetch = deferred();
    nextFetchDeferred = slowFetch;
    harness.drawerApi.footQuery(".yl-cart-lv-resend").click();
    await flushMicrotasks();
    eq(fetchCalls, 2, "Resend initiated slow /api/orders/request-code fetch");
    loyaltyDrawerMod.reset();
    slowFetch.resolve({
      ok: false,
      status: 500,
      json: () => Promise.resolve({ error: "Stale error after reset" })
    });
    await flushMicrotasks();
    const staleCardHtml = loyaltyDrawerMod.renderHTML({
      sessionToken: "",
      signInOpen: false,
      escapeHtml: (s) => String(s || ""),
      tr: (_k, f) => f
    });
    eq(
      staleCardHtml,
      "",
      "reset() invalidates in-flight submitAuth so stale response cannot resurrect auth state"
    );

    harness.drawerApi.closeDrawer();
  } finally {
    global.fetch = origFetch;
    delete win.YL_TELEMETRY;
    loyaltyDrawerMod.reset();
  }
}

async function testMobileDrawerRegressions(env) {
  console.log("\n=== 5. Mobile drawer interaction regressions ===");
  const { win, doc } = env;
  delete win.YL_LOYALTY_DRAWER;

  const harness = createDrawerHarness(env);
  const { drawerApi, state, calls } = harness;
  const mainEl = doc.getElementById("main-content");

  // 5a. Open/close lifecycle & inert background siblings
  eq(drawerApi.isOpen(), false, "Drawer starts closed");
  const opener = doc.querySelector(".cart-toggle");
  drawerApi.openDrawer(opener);
  eq(drawerApi.isOpen(), true, "openDrawer marks drawer open");
  assert(
    mainEl.hasAttribute("data-yl-cart-inert"),
    "openDrawer marks background page siblings inert"
  );

  // 5b. Dock layout invariants: error slot above Checkout, express slot preserved across renders
  const dockEl = drawerApi.footQuery(".yl-cart-foot-dock");
  const errSlot = dockEl.querySelector(".yl-cart-error-slot");
  const checkoutBtn = dockEl.querySelector(".yl-cart-checkout");
  const expressSlotBefore = dockEl.querySelector(".yl-cart-express-slot");
  assert(!!dockEl && !!errSlot && !!checkoutBtn, "Footer dock renders error slot and Checkout");
  const dockChildren = Array.from(dockEl.children);
  assert(
    dockChildren.indexOf(errSlot) < dockChildren.indexOf(checkoutBtn),
    "Checkout error slot renders above Checkout button so errors do not push Checkout down"
  );

  // 5c. Order options accordion starts collapsed and toggles cleanly
  const optsToggle = drawerApi.footQuery(".yl-cart-options-toggle");
  const optsPanel = drawerApi.footQuery("#yl-cart-options-panel");
  eq(
    optsToggle.getAttribute("aria-expanded"),
    "false",
    "Order options accordion starts collapsed by default on mobile"
  );
  assert(optsPanel.hasAttribute("hidden"), "Order options panel starts hidden");

  optsToggle.click();
  eq(state.optionsOpen, true, "Clicking options toggle opens order options");
  eq(
    drawerApi.footQuery(".yl-cart-options-toggle").getAttribute("aria-expanded"),
    "true",
    "Options toggle aria-expanded updates to true"
  );
  assert(
    !drawerApi.footQuery("#yl-cart-options-panel").hasAttribute("hidden"),
    "Options panel removes hidden attribute when expanded"
  );
  assert(
    drawerApi.footQuery(".yl-cart-express-slot") === expressSlotBefore,
    "Incremental footer re-render preserves .yl-cart-express-slot DOM node identity"
  );

  // 5d. Scroll position preservation across footer re-renders (gift checkbox toggle)
  const scrollEl = drawerApi.footQuery(".yl-cart-foot-scroll");
  scrollEl.scrollTop = 120;
  const giftCb = drawerApi.footQuery("#yl-cart-giftorder-checkbox");
  assert(!!giftCb, "Gift order checkbox is reachable inside expanded options panel");
  giftCb.checked = true;
  giftCb.dispatchEvent(new win.Event("change", { bubbles: true }));
  eq(state.isGiftOrder, true, "Checking gift order updates state.isGiftOrder");
  assert(
    !!drawerApi.footQuery("#yl-cart-giftmessage-input"),
    "Checking gift order reveals gift message input"
  );
  eq(
    drawerApi.footQuery(".yl-cart-foot-scroll").scrollTop,
    120,
    "Footer scrollTop is preserved across checkbox re-render instead of jumping to 0"
  );

  // 5e. Undo notice in dock: pointerdown re-arms timer, click triggers undoRemove
  state.undoItem = {
    item: { name: state.items[0].name },
    saved: false
  };
  drawerApi.render();
  const undoNotice = drawerApi.footQuery(".yl-cart-foot-dock .yl-cart-undo-notice");
  assert(
    !!undoNotice && undoNotice.getAttribute("role") === "status",
    "Undo notice renders inside dock with role=status"
  );
  undoNotice.dispatchEvent(new win.Event("pointerdown", { bubbles: true }));
  eq(
    calls.armUndoTimer[calls.armUndoTimer.length - 1],
    8000,
    "Pointerdown on undo notice re-arms the 8s undo timer"
  );
  const undoBtn = drawerApi.footQuery(".yl-cart-undo-btn");
  undoBtn.click();
  eq(calls.undoRemove, 1, "Clicking Undo button invokes undoRemove()");

  // Close drawer clears inert state
  drawerApi.closeDrawer();
  eq(drawerApi.isOpen(), false, "closeDrawer marks drawer closed");
  assert(
    !mainEl.hasAttribute("data-yl-cart-inert"),
    "closeDrawer removes inert marker from background page siblings"
  );
}

async function testOptionalLazyChunkFallbacks(env) {
  console.log("\n=== Optional lazy chunk fallbacks (cart-composite & cart-milestones) ===");
  const Module = require("module");
  const { win, doc, cartDrawerMod } = env;
  const prevComp = win.YL_CART_COMPOSITE;
  const prevMile = win.YL_CART_MILESTONES;
  const origLoad = Module._load;
  const { state, drawerApi } = createDrawerHarness(env);
  try {
    // Simulate failed loads for both lazy helper chunks.
    win.YL_CART_COMPOSITE = null;
    win.YL_CART_MILESTONES = null;
    Module._load = function (req) {
      if (req === "./cart-composite.js" || req === "./cart-milestones.js") return null;
      return origLoad.apply(this, arguments);
    };

    const fallbackGiftOpt = cartDrawerMod.renderGiftOptionRow(
      "opt-id",
      "opt",
      true,
      "Gift wrap",
      "Pretty"
    );
    assert(
      fallbackGiftOpt.includes('id="opt-id"') &&
        fallbackGiftOpt.includes('name="opt"') &&
        fallbackGiftOpt.includes("checked") &&
        fallbackGiftOpt.includes("Gift wrap") &&
        fallbackGiftOpt.includes("Pretty"),
      "H10: renderGiftOptionRow renders minimal inline fallback when cart-milestones.js fails"
    );
    eq(
      cartDrawerMod.generateShareCartUrl([{ id: "lavender-soak", qty: 1 }]),
      "",
      "generateShareCartUrl returns empty string without throwing when cart-milestones.js fails"
    );

    const variantProd = fixtureProducts.products.find(
      (p) =>
        p &&
        p.id !== "yallternative-gift-card" &&
        p.variants &&
        Array.isArray(p.variants.options) &&
        p.variants.options.length >= 2
    );
    assert(!!variantProd, "Discovered fixture product with >=2 variants");
    state.isGiftOrder = true;
    state.items = [
      {
        id: variantProd.id,
        name: variantProd.name,
        price: variantProd.price,
        variantLabel: variantProd.variants.options[0].label,
        variantDelta: 0,
        qty: 1
      }
    ];
    drawerApi.render();
    const sel = doc.querySelector('#yl-cart-drawer select[data-cart-action="variant"]');
    assert(
      !!sel && sel.querySelectorAll("option").length === variantProd.variants.options.length,
      "Non-composite variant select still renders all options when cart-composite.js fails to load"
    );
  } finally {
    Module._load = origLoad;
    win.YL_CART_COMPOSITE = prevComp;
    win.YL_CART_MILESTONES = prevMile;
  }
}

async function testLazyPairsWithUpsells(env) {
  console.log("\n=== 7. Lazy YL_PRODUCT_DETAILS pairsWith upsell ranking ===");
  const { win, doc } = env;
  const prevDetails = win.YL_PRODUCT_DETAILS;
  const prevProducts = win.YL_PRODUCTS;
  try {
    const stripped = structuredClone(fixtureProducts);
    const buyable = stripped.products.filter(
      (p) => p && p.id !== "yallternative-gift-card" && !p.comingSoon && p.stock !== 0
    );
    assert(buyable.length >= 2, "Fixture has at least two buyable products");
    const cartProd = buyable[0];
    const pairedTarget = buyable[buyable.length - 1];
    stripped.products.forEach((p) => {
      delete p.pairsWith;
    });
    win.YL_PRODUCTS = stripped;
    win.YL_PRODUCT_DETAILS = {
      [cartProd.id]: { pairsWith: [pairedTarget.id] }
    };

    const { drawerApi, state } = createDrawerHarness(env, {
      state: {
        items: [
          {
            id: cartProd.id,
            name: cartProd.name,
            price: cartProd.price,
            qty: 1
          }
        ]
      }
    });
    drawerApi.openDrawer();
    drawerApi.render();
    assert(
      Array.isArray(state.upsellSlots) && state.upsellSlots[0] === pairedTarget.id,
      `Expected first upsell slot to be paired product ${pairedTarget.id} from YL_PRODUCT_DETAILS (got ${JSON.stringify(state.upsellSlots)})`
    );
    const upsellCard = doc.querySelector(
      `#yl-cart-drawer [data-upsell-id="${pairedTarget.id}"], #yl-cart-drawer [data-id="${pairedTarget.id}"]`
    );
    assert(
      !!upsellCard || state.upsellSlots.includes(pairedTarget.id),
      "Paired product appears in drawer upsells"
    );
  } finally {
    win.YL_PRODUCTS = prevProducts;
    if (prevDetails === undefined) delete win.YL_PRODUCT_DETAILS;
    else win.YL_PRODUCT_DETAILS = prevDetails;
  }
}

async function testSavedForLaterSection(env) {
  console.log("\n=== 8. Collapsible Saved-for-later section ===");
  const { win, doc } = env;
  const variantProd = fixtureProducts.products.find(
    (p) =>
      p &&
      p.inStock !== false &&
      p.variants &&
      Array.isArray(p.variants.options) &&
      p.variants.options.length > 1
  );
  const plainProd = fixtureProducts.products.find(
    (p) =>
      p &&
      p.inStock !== false &&
      p.id !== variantProd.id &&
      p.id !== "yallternative-gift-card" &&
      !(p.variants && Array.isArray(p.variants.options) && p.variants.options.length)
  );
  const soldOutProd = fixtureProducts.products.find(
    (p) => p && (p.inStock === false || p.comingSoon === true)
  );
  const secondOpt = variantProd.variants.options[1];
  const prevWishlist = win.YL_WISHLIST;
  const prevLS = win.localStorage;
  try {
    delete win.YL_WISHLIST;
    // Legacy string entry + variant object + unknown product ID + sold-out fixture
    const seed = [
      plainProd.id,
      { id: variantProd.id, variantLabel: secondOpt.label },
      { id: "deleted-ghost-product", variantLabel: "" }
    ];
    if (soldOutProd) seed.push({ id: soldOutProd.id, variantLabel: "" });
    win.localStorage.setItem("yl-wishlist", JSON.stringify(seed));

    const clearDrawers = () => {
      doc.querySelectorAll("#yl-cart-drawer").forEach((n) => n.remove());
    };
    clearDrawers();
    // Populated cart: collapsed by default
    const popHarness = createDrawerHarness(env, {
      state: { items: [{ id: plainProd.id, name: plainProd.name, price: plainProd.price, qty: 1 }] }
    });
    popHarness.drawerApi.openDrawer();
    const popDrawer = popHarness.drawerApi.getDrawer();
    const popToggle = popDrawer.querySelector('[data-cart-action="toggle-saved"]');
    const popPanel = popDrawer.querySelector("#yl-cart-saved-panel");
    assert(!!popToggle && !!popPanel, "Saved-for-later disclosure mounts in populated cart");
    eq(popToggle.getAttribute("aria-expanded"), "false", "Populated cart defaults collapsed");
    eq(popPanel.hidden, true, "Saved panel is hidden when collapsed");
    const expectedSavedCount = soldOutProd ? 3 : 2;
    eq(
      popToggle.querySelector(".yl-cart-options-badge").textContent.trim(),
      String(expectedSavedCount),
      "Badge skips deleted/unknown catalog IDs"
    );

    // Toggle open and verify state.savedOpen persists across render()
    popToggle.click();
    eq(popHarness.state.savedOpen, true, "Toggle persists state.savedOpen = true");
    eq(
      popDrawer.querySelector('[data-cart-action="toggle-saved"]').getAttribute("aria-expanded"),
      "true",
      "Saved panel expands after click"
    );
    eq(popDrawer.querySelector("#yl-cart-saved-panel").hidden, false, "Saved panel un-hides");
    clearDrawers();

    // Empty cart: expanded by default
    const emptyHarness = createDrawerHarness(env, { state: { items: [], savedOpen: undefined } });
    emptyHarness.drawerApi.openDrawer();
    const emptyDrawer = emptyHarness.drawerApi.getDrawer();
    const emptyToggle = emptyDrawer.querySelector('[data-cart-action="toggle-saved"]');
    eq(emptyToggle.getAttribute("aria-expanded"), "true", "Empty cart defaults expanded");
    eq(emptyDrawer.querySelector("#yl-cart-saved-panel").hidden, false, "Empty cart panel visible");

    // Move variant item to bag -> preserves variantLabel & delta, removes from localStorage
    const moveVarBtn = emptyDrawer.querySelector(
      `[data-cart-action="move-saved"][data-id="${variantProd.id}"]`
    );
    assert(!!moveVarBtn && !moveVarBtn.disabled, "In-stock variant Move to bag button enabled");
    moveVarBtn.click();
    const added = emptyHarness.state.items.find((it) => it.id === variantProd.id);
    assert(!!added, "Moved item added to cart items");
    eq(added.variantLabel, secondOpt.label, "Move to bag preserves saved variantLabel");
    eq(
      Number(added.variantDelta) || 0,
      Number(secondOpt.priceDelta) || 0,
      "Move to bag preserves variantDelta"
    );
    const afterMove = JSON.parse(win.localStorage.getItem("yl-wishlist"));
    assert(
      !afterMove.some((e) => (typeof e === "string" ? e : e.id) === variantProd.id),
      "Moved item removed from localStorage yl-wishlist"
    );

    // Sold-out product renders disabled button when present
    if (soldOutProd) {
      const soBtn = emptyDrawer.querySelector(
        `[data-cart-action="move-saved"][data-id="${soldOutProd.id}"]`
      );
      assert(!!soBtn && soBtn.disabled === true, "Sold-out saved item disables Move to bag");
    }

    // Remove legacy string item -> syncs localStorage and announces
    const remBtn = emptyDrawer.querySelector(
      `[data-cart-action="remove-saved"][data-id="${plainProd.id}"]`
    );
    assert(!!remBtn, "Remove button renders for legacy string saved item");
    remBtn.click();
    const afterRem = JSON.parse(win.localStorage.getItem("yl-wishlist"));
    assert(!afterRem.includes(plainProd.id), "Legacy string ID removed from localStorage");
    assert(
      emptyHarness.calls.announce.some((m) => m.includes("Removed") && m.includes(plainProd.name)),
      "Remove announces removed product name"
    );
    clearDrawers();

    // roomFor === 0 disables Move to bag
    win.localStorage.setItem(
      "yl-wishlist",
      JSON.stringify([{ id: plainProd.id, variantLabel: "" }])
    );
    const fullHarness = createDrawerHarness(env, { state: { items: [] }, roomFor: () => 0 });
    fullHarness.drawerApi.openDrawer();
    const maxBtn = fullHarness.drawerApi
      .getDrawer()
      .querySelector(`[data-cart-action="move-saved"][data-id="${plainProd.id}"]`);
    assert(!!maxBtn && maxBtn.disabled === true, "roomFor === 0 disables Move to bag");
    clearDrawers();

    // PDP title links, inline variant swap + deduplication, OOS recovery, and Move all to bag
    const firstOpt = variantProd.variants.options[0];
    const prevProducts = win.YL_PRODUCTS;
    try {
      const clonedCatalog = structuredClone(fixtureProducts);
      const clonedVar = clonedCatalog.products.find((p) => p.id === variantProd.id);
      clonedVar.variants.options[0].stock = 0;
      clonedVar.variants.options[1].stock = 5;
      win.YL_PRODUCTS = clonedCatalog;

      const oosOpts = {
        optionCounted: (p) =>
          Boolean(p?.variants?.options?.some((o) => typeof o?.stock === "number")),
        isOptionSoldOut: (o) => Boolean(o && (o.inStock === false || o.stock === 0))
      };

      // Seed sold-out variant first to verify PDP link + OOS recovery prompt + inline swap
      win.localStorage.setItem(
        "yl-wishlist",
        JSON.stringify([{ id: variantProd.id, variantLabel: firstOpt.label }])
      );
      const swapHarness = createDrawerHarness(env, {
        state: { items: [], savedOpen: true },
        ...oosOpts
      });
      swapHarness.drawerApi.openDrawer();
      const swapDrawer = swapHarness.drawerApi.getDrawer();
      const titleLink = swapDrawer.querySelector("a.yl-cart-saved-name");
      assert(
        !!titleLink && titleLink.getAttribute("href") === `/products/${variantProd.id}.html`,
        "Saved item title renders as link to /products/<id>.html"
      );
      const oosNote = swapDrawer.querySelector(".yl-cart-saved-oos");
      assert(!!oosNote, "Sold-out saved variant with in-stock alternative renders OOS prompt");
      const varSel = swapDrawer.querySelector(
        `select[data-cart-action="saved-variant"][data-id="${variantProd.id}"]`
      );
      assert(
        !!varSel && !varSel.disabled,
        "Inline variant select remains enabled for OOS recovery"
      );
      const oosMoveBtn = swapDrawer.querySelector(
        `[data-cart-action="move-saved"][data-id="${variantProd.id}"]`
      );
      assert(!!oosMoveBtn && oosMoveBtn.disabled === true, "Sold-out variant disables Move to bag");

      // Swap to in-stock secondOpt -> updates localStorage, clears OOS prompt, enables Move to bag
      varSel.value = secondOpt.label;
      varSel.dispatchEvent(new win.Event("change", { bubbles: true }));
      const afterSwap = JSON.parse(win.localStorage.getItem("yl-wishlist"));
      eq(afterSwap.length, 1, "Variant swap keeps 1 entry in localStorage");
      eq(afterSwap[0].variantLabel, secondOpt.label, "Variant swap persists new variantLabel");
      assert(
        !swapDrawer.querySelector(".yl-cart-saved-oos"),
        "OOS prompt clears after swapping to in-stock variant"
      );
      const recoveredMoveBtn = swapDrawer.querySelector(
        `[data-cart-action="move-saved"][data-id="${variantProd.id}"]`
      );
      assert(
        !!recoveredMoveBtn && !recoveredMoveBtn.disabled,
        "Move to bag enables after swapping to in-stock variant"
      );
      assert(
        swapHarness.calls.announce.some((m) => m.includes(secondOpt.label)),
        "Variant swap announces updated option"
      );

      // Deduplication: swapping firstOpt to secondOpt when secondOpt is already saved collapses to 1
      win.localStorage.setItem(
        "yl-wishlist",
        JSON.stringify([
          { id: variantProd.id, variantLabel: firstOpt.label },
          { id: variantProd.id, variantLabel: secondOpt.label }
        ])
      );
      swapHarness.drawerApi.render();
      const firstSel = swapDrawer.querySelector(
        `select[data-cart-action="saved-variant"][data-id="${variantProd.id}"][data-variant="${firstOpt.label}"]`
      );
      assert(!!firstSel, "First duplicate variant select renders");
      firstSel.value = secondOpt.label;
      firstSel.dispatchEvent(new win.Event("change", { bubbles: true }));
      const afterDedup = JSON.parse(win.localStorage.getItem("yl-wishlist"));
      eq(afterDedup.length, 1, "Variant swap deduplicates matching (id, variantLabel) entries");
      eq(afterDedup[0].variantLabel, secondOpt.label, "Deduplicated entry keeps target variant");
      clearDrawers();

      // Move all to bag: moves in-stock items, leaves sold-out item in saved, announces counts
      win.localStorage.setItem(
        "yl-wishlist",
        JSON.stringify([
          { id: plainProd.id, variantLabel: "" },
          { id: variantProd.id, variantLabel: secondOpt.label },
          { id: variantProd.id, variantLabel: firstOpt.label }
        ])
      );
      const bulkHarness = createDrawerHarness(env, {
        state: { items: [], savedOpen: true },
        ...oosOpts
      });
      bulkHarness.drawerApi.openDrawer();
      const bulkDrawer = bulkHarness.drawerApi.getDrawer();
      const moveAllBtn = bulkDrawer.querySelector('[data-cart-action="move-all-saved"]');
      assert(!!moveAllBtn, "Move all to bag button renders when eligible saved items exist");
      moveAllBtn.click();
      eq(bulkHarness.state.items.length, 2, "Move all to bag adds both in-stock saved items");
      const remainingSaved = JSON.parse(win.localStorage.getItem("yl-wishlist"));
      eq(remainingSaved.length, 1, "Sold-out saved item remains in localStorage after Move all");
      eq(
        remainingSaved[0].variantLabel,
        firstOpt.label,
        "Remaining saved item is the sold-out variant"
      );
      assert(
        bulkHarness.calls.announce.some(
          (m) => m.includes("Moved 2 to bag") && m.includes("1 sold out skipped")
        ),
        "Move all to bag announces moved and skipped counts"
      );
      clearDrawers();
    } finally {
      win.YL_PRODUCTS = prevProducts;
    }

    // localStorage throwing errors fails gracefully without crashing
    Object.defineProperty(win, "localStorage", {
      configurable: true,
      get: () => {
        throw new Error("SecurityError");
      }
    });
    const errHarness = createDrawerHarness(env, { state: { items: [] } });
    errHarness.drawerApi.openDrawer();
    eq(
      errHarness.drawerApi.getDrawer().querySelector(".yl-cart-saved-wrap"),
      null,
      "Throws gracefully on blocked storage"
    );
    clearDrawers();
  } finally {
    Object.defineProperty(win, "localStorage", {
      configurable: true,
      value: prevLS
    });
    if (prevWishlist === undefined) delete win.YL_WISHLIST;
    else win.YL_WISHLIST = prevWishlist;
    try {
      win.localStorage.removeItem("yl-wishlist");
    } catch {
      /* ignore */
    }
  }
}

async function testRedTeamCartRegressions(env) {
  console.log(
    "\n=== 9. Red-team regressions (sanitizeStoredItems custom-box, cart-saved, cart-pickup, shared-cart) ==="
  );
  const { win, doc } = env;
  const prevProducts = win.YL_PRODUCTS;
  const prevContent = win.YL_CONTENT;
  const prevEvents = win.YL_EVENTS;
  const prevYLCart = win.YLCart;
  const prevWishlist = win.YL_WISHLIST;

  try {
    // 9a. sanitizeStoredItems custom-box validation
    const cartPath = require.resolve("../assets/js/cart.js");
    delete require.cache[cartPath];
    const syntheticCatalog = {
      products: [
        {
          id: "salve-a",
          name: "Salve A",
          price: 20,
          category: "salves",
          inStock: true,
          stock: 10
        },
        {
          id: "soak-b",
          name: "Soak B",
          price: 16,
          category: "soaks",
          inStock: true,
          stock: 10
        },
        {
          id: "tee-apparel",
          name: "Apparel Tee",
          price: 30,
          category: "apparel",
          inStock: true,
          stock: 10
        },
        {
          id: "yallternative-gift-card",
          name: "Gift Card",
          price: 25,
          category: "gift-cards",
          inStock: true
        }
      ],
      bundles: [],
      shop: {
        customBox: {
          minItems: 3,
          maxItems: 4,
          discountPercent: 10,
          eligibleCategories: ["salves", "soaks"]
        }
      }
    };
    win.YL_PRODUCTS = syntheticCatalog;
    win.YL_CONTENT = { site: { enableCustomBoxBuilder: true } };
    win.YL_UTILS.resetProductMapCache();
    const cartMod = require(cartPath);

    const makeBox = (boxProductIds) => ({
      id: "custom-box",
      name: "Build-Your-Own Box",
      price: 1,
      qty: 1,
      boxProductIds
    });

    // Control: valid 3-item custom box survives and reprices from catalog (20+20+16 = 56, 10% off = 50.4)
    const validRes = cartMod.sanitizeStoredItems([makeBox(["salve-a", "salve-a", "soak-b"])]);
    eq(validRes.items.length, 1, "sanitizeStoredItems keeps valid custom-box");
    eq(validRes.items[0].price, 50.4, "sanitizeStoredItems recalculates custom-box discount price");

    // Disabled via site flag
    win.YL_CONTENT = { site: { enableCustomBoxBuilder: false } };
    const disabledRes = cartMod.sanitizeStoredItems([makeBox(["salve-a", "salve-a", "soak-b"])]);
    eq(
      disabledRes.items.length,
      0,
      "sanitizeStoredItems drops custom-box when enableCustomBoxBuilder === false"
    );
    eq(
      disabledRes.dropped,
      1,
      "sanitizeStoredItems increments dropped count when builder disabled"
    );
    win.YL_CONTENT = { site: { enableCustomBoxBuilder: true } };

    // Out-of-range counts: below minItems (2 < 3), above maxItems (5 > 4), missing boxProductIds
    eq(
      cartMod.sanitizeStoredItems([makeBox(["salve-a", "soak-b"])]).items.length,
      0,
      "sanitizeStoredItems drops custom-box with fewer items than minItems"
    );
    eq(
      cartMod.sanitizeStoredItems([makeBox(["salve-a", "salve-a", "soak-b", "soak-b", "salve-a"])])
        .items.length,
      0,
      "sanitizeStoredItems drops custom-box with more items than maxItems"
    );
    eq(
      cartMod.sanitizeStoredItems([{ id: "custom-box", name: "Box", price: 30, qty: 1 }]).items
        .length,
      0,
      "sanitizeStoredItems drops custom-box lacking boxProductIds array"
    );

    // Gift card inside custom-box
    eq(
      cartMod.sanitizeStoredItems([makeBox(["salve-a", "soak-b", "yallternative-gift-card"])]).items
        .length,
      0,
      "sanitizeStoredItems drops custom-box containing gift card"
    );

    // Ineligible category inside custom-box
    eq(
      cartMod.sanitizeStoredItems([makeBox(["salve-a", "soak-b", "tee-apparel"])]).items.length,
      0,
      "sanitizeStoredItems drops custom-box containing ineligible category"
    );

    // 9b. cart-saved: applyOptionStock invocation & full-cart wishlist preservation
    const savedPath = require.resolve("../assets/js/cart-saved.js");
    delete require.cache[savedPath];
    const cartSavedMod = require(savedPath);
    win.YL_CART_SAVED = cartSavedMod;
    delete win.YL_WISHLIST;

    const variantProd = fixtureProducts.products.find(
      (p) =>
        p &&
        p.inStock !== false &&
        Array.isArray(p.variants?.options) &&
        p.variants.options.length > 1
    );
    const firstLabel = variantProd.variants.options[0].label;
    win.YL_PRODUCTS = fixtureProducts;
    win.YL_UTILS.resetProductMapCache();
    win.localStorage.setItem(
      "yl-wishlist",
      JSON.stringify([{ id: variantProd.id, variantLabel: firstLabel }])
    );

    doc.querySelectorAll("#yl-cart-drawer").forEach((n) => n.remove());
    const applyStockCalls = [];
    const fullCartHarness = createDrawerHarness(env, {
      state: { items: [], savedOpen: true },
      // Simulate full cart where addToList refuses to increase total qty
      addToList: (list) => list.slice()
    });
    fullCartHarness.ctx.applyOptionStock = (line, prod) => {
      applyStockCalls.push({ id: line.id, variantLabel: line.variantLabel, prodId: prod.id });
      line.optionStockApplied = true;
    };
    fullCartHarness.drawerApi.openDrawer();
    assert(
      applyStockCalls.some((c) => c.id === variantProd.id && c.variantLabel === firstLabel),
      "cart-saved readSaved invokes ctx.applyOptionStock(line, product)"
    );

    const moveBtn = fullCartHarness.drawerApi
      .getDrawer()
      .querySelector(`[data-cart-action="move-saved"][data-id="${variantProd.id}"]`);
    assert(!!moveBtn && !moveBtn.disabled, "Move to bag renders before full-cart rejection");
    moveBtn.click();
    const preservedSingle = JSON.parse(win.localStorage.getItem("yl-wishlist"));
    eq(
      preservedSingle.length,
      1,
      "cart-saved preserves wishlist item when cart addToList does not increase total qty"
    );
    eq(preservedSingle[0].id, variantProd.id, "preserved wishlist item keeps original product ID");

    // Also test bulk Move all when addToList rejects adding
    const moveAllBtn = fullCartHarness.drawerApi
      .getDrawer()
      .querySelector('[data-cart-action="move-all-saved"]');
    assert(!!moveAllBtn, "Move all button renders for saved item");
    moveAllBtn.click();
    const preservedBulk = JSON.parse(win.localStorage.getItem("yl-wishlist"));
    eq(
      preservedBulk.length,
      1,
      "cart-saved bulk Move all preserves wishlist item when cart is full"
    );
    doc.querySelectorAll("#yl-cart-drawer").forEach((n) => n.remove());

    // 9c. cart-pickup: ignores URL pickup param when cart contains a subscribed item
    const pickupPath = require.resolve("../assets/js/cart-pickup.js");
    delete require.cache[pickupPath];
    const cartPickupMod = require(pickupPath);
    win.YL_EVENTS = {
      upcoming: [
        {
          id: "landrum-sat",
          name: "Landrum Farmers Market",
          date: "2099-06-14",
          dateLabel: "Sat, Jun 14, 2099",
          location: "Landrum, SC"
        }
      ]
    };
    win.YLCart = {
      pickupLabelFor: (evt) => (evt ? evt.name : "")
    };

    let subSaveCalls = 0;
    let subRenderCalls = 0;
    const subState = {
      items: [{ id: "salve-a", qty: 1, subscribe: true }],
      isPickup: false,
      pickupMarket: ""
    };
    cartPickupMod.applyUrlPickup(
      "landrum-sat",
      subState,
      () => subSaveCalls++,
      () => subRenderCalls++
    );
    eq(
      subState.isPickup,
      false,
      "cart-pickup applyUrlPickup ignores URL pickup when cart has subscribe: true"
    );
    eq(subState.pickupMarket, "", "cart-pickup leaves pickupMarket empty for subscription carts");
    eq(subSaveCalls + subRenderCalls, 0, "cart-pickup skips save/render when subscription present");

    let otpSaveCalls = 0;
    let otpRenderCalls = 0;
    const otpState = {
      items: [{ id: "salve-a", qty: 1, subscribe: false }],
      isPickup: false,
      pickupMarket: ""
    };
    cartPickupMod.applyUrlPickup(
      "landrum-sat",
      otpState,
      () => otpSaveCalls++,
      () => otpRenderCalls++
    );
    eq(otpState.isPickup, true, "cart-pickup control: enables pickup for one-time carts");
    eq(
      otpState.pickupMarket,
      "Landrum Farmers Market",
      "cart-pickup control: selects matched upcoming market"
    );
    eq(otpSaveCalls, 1, "cart-pickup control: saves updated pickup state");
    eq(otpRenderCalls, 1, "cart-pickup control: re-renders updated pickup state");

    // 9d. shared-cart: drops invalid bundleChoices keys not belonging to matched bundle members
    const sharedPath = require.resolve("../assets/js/shared-cart.js");
    delete require.cache[sharedPath];
    const sharedCartFactory = require(sharedPath);
    const parseShared = sharedCartFactory({
      GIFT_CARD_ID: "yallternative-gift-card",
      normalizeBundleVariants: win.YL_UTILS.normalizeBundleVariants,
      bundleVariantMembersFor: (b, cat) =>
        (b.productIds || [])
          .map((pid) => cat.products.find((p) => p.id === pid))
          .filter((p) => p && Array.isArray(p.variants?.options) && p.variants.options.length)
          .map((p) => ({ productId: p.id, options: p.variants.options })),
      bundleLinePrice: () => 28,
      clampQty: win.YL_UTILS.clampQty,
      isUnavailableProduct: (p) => !p || p.inStock === false || p.comingSoon === true,
      resolveBoxChoices: () => ({ missing: [], choices: null })
    });
    const sharedCatalog = {
      products: [
        {
          id: "var-member",
          name: "Variant Member",
          price: 18,
          inStock: true,
          variants: { name: "Size", options: [{ label: "2 oz", priceDelta: 0 }] }
        },
        {
          id: "plain-member",
          name: "Plain Member",
          price: 14,
          inStock: true
        },
        {
          id: "unrelated-sku",
          name: "Unrelated SKU",
          price: 22,
          inStock: true,
          variants: { name: "Size", options: [{ label: "Large", priceDelta: 4 }] }
        }
      ],
      bundles: [
        {
          id: "ritual-duo",
          name: "Ritual Duo",
          price: 28,
          productIds: ["var-member", "plain-member"]
        }
      ]
    };
    const parsedShared = parseShared(
      "bundle-ritual-duo:1:~var-member=2%20oz|unrelated-sku=Large|plain-member=Bogus|__extra__=Evil",
      sharedCatalog
    );
    eq(parsedShared.length, 1, "shared-cart parses valid bundle even with extra rogue choice keys");
    eq(
      parsedShared[0].bundleVariants,
      { "var-member": "2 oz" },
      "shared-cart drops invalid bundleChoices keys not in matched variant members"
    );
  } finally {
    win.YL_PRODUCTS = prevProducts;
    win.YL_CONTENT = prevContent;
    if (prevEvents === undefined) delete win.YL_EVENTS;
    else win.YL_EVENTS = prevEvents;
    if (prevYLCart === undefined) delete win.YLCart;
    else win.YLCart = prevYLCart;
    if (prevWishlist === undefined) delete win.YL_WISHLIST;
    else win.YL_WISHLIST = prevWishlist;
    win.YL_UTILS.resetProductMapCache();
    try {
      win.localStorage.removeItem("yl-wishlist");
    } catch {
      /* ignore */
    }
  }
}

async function testMixAndMatchQuickAdd(env) {
  console.log(
    "\n=== 10. Mix & Match quick-add banner, slot-1 ranking, badge toggle & fallbacks ==="
  );
  const { win, doc } = env;
  const prevProducts = win.YL_PRODUCTS;
  const prevUpsell = win.YL_CART_UPSELLS;
  const upsellPath = require.resolve("../assets/js/cart-upsells.js");
  delete require.cache[upsellPath];
  win.YL_CART_UPSELLS = require(upsellPath);

  const normV = (s) =>
    String(s || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "");
  const makeMatchFns = (cat) => {
    const itemMatchesRule = (item, rule) => {
      if (!item?.id || !rule || rule.enabled === false) return false;
      const entry = cat.products.find((p) => p.id === item.id);
      const itemCat = entry?.category || item.category || "";
      if (itemCat !== rule.category) return false;
      if (!rule.qualifyingVariant) return true;
      const q = normV(rule.qualifyingVariant);
      const v = item.variantLabel || item.variant;
      if (v) return normV(v) === q;
      if (item.id === "miracle-balm") return false;
      if (item.id === "sleep-salve") return true;
      if (!entry || entry.variants?.options?.length) return false;
      return normV((entry.name || "") + " " + (entry.blurb || "")).includes(q);
    };
    const ruleQualifyingCount = (rule, items) =>
      (items || []).reduce((s, it) => s + (itemMatchesRule(it, rule) ? Number(it.qty) || 1 : 0), 0);
    return { itemMatchesRule, ruleQualifyingCount };
  };

  const makeCatalog = (overrides = {}) => ({
    products: [
      {
        id: "frankincense-salve",
        name: "Y'all Heal Now Miracle Frankincense Salve",
        category: "salves",
        price: 20,
        stock: overrides.frankStock ?? 10,
        inStock: (overrides.frankStock ?? 10) > 0,
        featured: true,
        image: "assets/img/frankincense-salve.jpg",
        pairsWith: ["hand-scrub", "lavender-soak", "shea-butter"],
        variants: {
          name: "Size",
          options: [
            { label: "1 oz", priceDelta: -6 },
            { label: "2 oz", priceDelta: 0 }
          ]
        }
      },
      {
        id: "sleep-salve",
        name: "Hush Y'all Magnesium Arnica Sleep Salve",
        category: "salves",
        price: 20,
        stock: overrides.sleepStock ?? 10,
        inStock: (overrides.sleepStock ?? 10) > 0,
        featured: false,
        image: "assets/img/sleep-salve.jpg",
        blurb: "2 oz tin"
      },
      {
        id: "miracle-balm",
        name: "Y'allternative Miracle Balm",
        category: "salves",
        price: 8,
        stock: 10,
        inStock: true,
        featured: true,
        image: "assets/img/miracle-balm.jpg"
      },
      {
        id: "hand-scrub",
        name: "Hand Scrub",
        category: "body",
        price: 12,
        stock: 10,
        inStock: true,
        featured: true,
        image: "assets/img/hand-scrub.jpg"
      },
      {
        id: "lavender-soak",
        name: "Lavender Soak",
        category: "soaks",
        price: 16,
        stock: 10,
        inStock: true,
        featured: true,
        image: "assets/img/lavender-soak.jpg"
      },
      {
        id: "shea-butter",
        name: "Whipped Shea Butter",
        category: "body",
        price: 18,
        stock: 10,
        inStock: true,
        featured: true,
        image: "assets/img/shea-butter.jpg"
      }
    ],
    volumePricing: [
      {
        id: "salves-2oz",
        name: "2 oz Salve Multi-Buy",
        category: "salves",
        qualifyingVariant: "2 oz",
        minQuantity: 2,
        unitPrice: 15,
        label: "2+ for $15 each",
        enabled: true
      }
    ]
  });

  try {
    // 10a. Unmet tier with frankincense-salve (2 oz) -> banner quick-add + slot-1 sleep-salve with badge
    const cat1 = makeCatalog();
    const fns1 = makeMatchFns(cat1);
    win.YL_PRODUCTS = cat1;
    win.YL_UTILS.resetProductMapCache();
    doc.querySelectorAll("#yl-cart-drawer").forEach((n) => n.remove());

    const h1 = createDrawerHarness(env, {
      getCatalog: () => cat1,
      itemMatchesRule: fns1.itemMatchesRule,
      ruleQualifyingCount: fns1.ruleQualifyingCount,
      state: {
        items: [
          {
            id: "frankincense-salve",
            name: "Y'all Heal Now Miracle Frankincense Salve",
            category: "salves",
            price: 20,
            variantName: "Size",
            variantLabel: "2 oz",
            qty: 1
          }
        ]
      }
    });
    h1.drawerApi.openDrawer();
    h1.drawerApi.render();
    const d1 = h1.drawerApi.getDrawer();
    const nudgeBtn = d1.querySelector(".yl-cart-salve-nudge .yl-cart-salve-nudge-btn");
    assert(!!nudgeBtn, "unmet Mix & Match banner renders quick-add button");
    eq(
      nudgeBtn?.getAttribute("data-upsell-add"),
      "sleep-salve",
      "banner quick-add button targets qualifying partner sleep-salve"
    );
    assert(
      nudgeBtn?.textContent.includes("+ Add Sleep Salve"),
      "banner quick-add button uses concise neutral copy (+ Add Sleep Salve)"
    );

    const upsellCards1 = [...d1.querySelectorAll(".yl-cart-upsell-item")];
    eq(
      upsellCards1[0]?.getAttribute("data-upsell-add"),
      "sleep-salve",
      "qualifying partner sleep-salve is promoted to upsell slot 1 despite pairsWith/featured rivals"
    );
    const badge1 = upsellCards1[0]?.querySelector(".yl-cart-upsell-badge");
    assert(
      !!badge1 &&
        !badge1.hidden &&
        badge1.textContent.includes("Mix & Match") &&
        badge1.textContent.includes("$15/ea"),
      "slot-1 qualifying upsell card displays Mix & Match · $15/ea badge"
    );

    // 10b. 1-click tier unlock via banner button
    nudgeBtn.click();
    eq(h1.state.items.length, 2, "clicking banner quick-add adds partner salve to cart");
    assert(
      !!d1.querySelector(".yl-cart-salve-nudge-active"),
      "1-click banner add transitions Mix & Match banner to active tier state"
    );
    assert(
      !d1.querySelector(".yl-cart-salve-nudge-btn"),
      "active Mix & Match banner omits quick-add button"
    );

    // 10c. Reverse cart (sleep-salve in cart) -> frankincense-salve pre-selects 2 oz & hides badge on 1 oz
    doc.querySelectorAll("#yl-cart-drawer").forEach((n) => n.remove());
    const h2 = createDrawerHarness(env, {
      getCatalog: () => cat1,
      itemMatchesRule: fns1.itemMatchesRule,
      ruleQualifyingCount: fns1.ruleQualifyingCount,
      state: {
        items: [
          {
            id: "sleep-salve",
            name: "Hush Y'all Magnesium Arnica Sleep Salve",
            category: "salves",
            price: 20,
            qty: 1
          }
        ]
      }
    });
    h2.drawerApi.openDrawer();
    h2.drawerApi.render();
    const d2 = h2.drawerApi.getDrawer();
    const nudgeBtn2 = d2.querySelector(".yl-cart-salve-nudge-btn");
    eq(
      nudgeBtn2?.getAttribute("data-upsell-add"),
      "frankincense-salve",
      "reverse cart banner quick-add targets frankincense-salve"
    );
    eq(
      nudgeBtn2?.getAttribute("data-upsell-variant"),
      "2 oz",
      "reverse cart banner quick-add pre-selects qualifying 2 oz variant"
    );
    const slot1Card = d2.querySelector(".yl-cart-upsell-item");
    eq(
      slot1Card?.getAttribute("data-upsell-add"),
      "frankincense-salve",
      "reverse cart promotes frankincense-salve to slot 1"
    );
    eq(
      slot1Card?.getAttribute("data-upsell-variant"),
      "2 oz",
      "slot-1 upsell pre-selects rule.qualifyingVariant (2 oz) even when 1 oz is first option"
    );
    const badge2 = slot1Card?.querySelector(".yl-cart-upsell-badge");
    assert(!!badge2 && !badge2.hidden, "badge is visible for qualifying 2 oz selection");

    const varSelect = slot1Card
      ?.closest(".yl-cart-upsell-wrap")
      ?.querySelector(".yl-cart-upsell-variant");
    assert(!!varSelect, "variant select renders for multi-variant qualifying upsell");
    varSelect.value = "1 oz";
    varSelect.selectedIndex = 0;
    varSelect.dispatchEvent(new win.Event("change", { bubbles: true }));
    eq(badge2.hidden, true, "selecting non-qualifying 1 oz variant hides Mix & Match badge");
    varSelect.value = "2 oz";
    varSelect.selectedIndex = 1;
    varSelect.dispatchEvent(new win.Event("change", { bubbles: true }));
    eq(
      badge2.hidden,
      false,
      "switching back to qualifying 2 oz variant restores Mix & Match badge"
    );

    // 10d. Out-of-stock partner fallback -> adds another unit of in-cart qualifying item
    doc.querySelectorAll("#yl-cart-drawer").forEach((n) => n.remove());
    const catOosPartner = makeCatalog({ sleepStock: 0, frankStock: 5 });
    const fnsOos = makeMatchFns(catOosPartner);
    win.YL_PRODUCTS = catOosPartner;
    win.YL_UTILS.resetProductMapCache();
    const h3 = createDrawerHarness(env, {
      getCatalog: () => catOosPartner,
      itemMatchesRule: fnsOos.itemMatchesRule,
      ruleQualifyingCount: fnsOos.ruleQualifyingCount,
      state: {
        items: [
          {
            id: "frankincense-salve",
            name: "Y'all Heal Now Miracle Frankincense Salve",
            category: "salves",
            price: 20,
            variantLabel: "2 oz",
            qty: 1
          }
        ]
      }
    });
    h3.drawerApi.openDrawer();
    const d3 = h3.drawerApi.getDrawer();
    const fbBtn = d3.querySelector(".yl-cart-salve-nudge-btn");
    assert(
      !!fbBtn,
      "when partner salve is OOS, banner falls back to in-stock qualifying item in cart"
    );
    eq(
      fbBtn?.getAttribute("data-upsell-add"),
      "frankincense-salve",
      "OOS partner fallback targets in-cart qualifying item"
    );

    // 10d2. Soak Mix & Match names stay distinct (+ Add Backroad Soak, not ambiguous + Add Salt Soak)
    doc.querySelectorAll("#yl-cart-drawer").forEach((n) => n.remove());
    const soakCat = {
      products: [
        {
          id: "lavender-soak",
          name: "Lavender Epsom Salt Soak",
          category: "soaks",
          price: 16,
          stock: 10,
          inStock: true,
          featured: true,
          image: "assets/img/lavender-soak.jpg"
        },
        {
          id: "backroad-soak",
          name: "Backroad Recovery Epsom Salt Soak",
          category: "soaks",
          price: 16,
          stock: 10,
          inStock: true,
          featured: true,
          image: "assets/img/backroad-soak.jpg"
        }
      ],
      volumePricing: [
        {
          id: "soaks-multi",
          name: "Soak Multi-Buy",
          category: "soaks",
          minQuantity: 2,
          unitPrice: 14,
          label: "2+ for $14 each",
          enabled: true
        }
      ]
    };
    const fnsSoak = makeMatchFns(soakCat);
    win.YL_PRODUCTS = soakCat;
    win.YL_UTILS.resetProductMapCache();
    const hSoak = createDrawerHarness(env, {
      getCatalog: () => soakCat,
      itemMatchesRule: fnsSoak.itemMatchesRule,
      ruleQualifyingCount: fnsSoak.ruleQualifyingCount,
      state: {
        items: [
          {
            id: "lavender-soak",
            name: "Lavender Epsom Salt Soak",
            category: "soaks",
            price: 16,
            qty: 1
          }
        ]
      }
    });
    hSoak.drawerApi.openDrawer();
    const soakBtn = hSoak.drawerApi.getDrawer().querySelector(".yl-cart-salve-nudge-btn");
    assert(
      soakBtn?.textContent.includes("+ Add Backroad Soak"),
      "soak Mix & Match button keeps distinct product name (+ Add Backroad Soak)"
    );

    // 10e. Zero stock remaining anywhere -> button omitted
    doc.querySelectorAll("#yl-cart-drawer").forEach((n) => n.remove());
    const catNoStock = makeCatalog({ sleepStock: 0, frankStock: 1 });
    const fnsNoStock = makeMatchFns(catNoStock);
    win.YL_PRODUCTS = catNoStock;
    win.YL_UTILS.resetProductMapCache();
    const h4 = createDrawerHarness(env, {
      getCatalog: () => catNoStock,
      itemMatchesRule: fnsNoStock.itemMatchesRule,
      ruleQualifyingCount: fnsNoStock.ruleQualifyingCount,
      state: {
        items: [
          {
            id: "frankincense-salve",
            name: "Y'all Heal Now Miracle Frankincense Salve",
            category: "salves",
            price: 20,
            variantLabel: "2 oz",
            qty: 1
          }
        ]
      }
    });
    h4.drawerApi.openDrawer();
    assert(
      !h4.drawerApi.getDrawer().querySelector(".yl-cart-salve-nudge-btn"),
      "banner omits quick-add button when no qualifying stock remains"
    );

    // 10f. Resilient fallback when cart-upsells.js fails to load
    doc.querySelectorAll("#yl-cart-drawer").forEach((n) => n.remove());
    const savedUpsell = win.YL_CART_UPSELLS;
    const origLoadModule = win.YL_UTILS.loadModule;
    win.YL_CART_UPSELLS = false;
    win.YL_UTILS.loadModule = (name, globalName) =>
      name === "cart-upsells"
        ? Promise.reject(new Error("simulated load failure"))
        : origLoadModule.call(win.YL_UTILS, name, globalName);
    try {
      const h5 = createDrawerHarness(env, {
        getCatalog: () => cat1,
        itemMatchesRule: fns1.itemMatchesRule,
        ruleQualifyingCount: fns1.ruleQualifyingCount,
        state: {
          items: [
            {
              id: "frankincense-salve",
              name: "Y'all Heal Now Miracle Frankincense Salve",
              category: "salves",
              price: 20,
              variantLabel: "2 oz",
              qty: 1
            }
          ]
        }
      });
      h5.drawerApi.openDrawer();
      const d5 = h5.drawerApi.getDrawer();
      assert(
        !!d5.querySelector(".yl-cart-checkout") && !d5.querySelector(".yl-cart-checkout").disabled,
        "drawer renders cleanly and checkout remains functional when cart-upsells.js fails to load"
      );
    } finally {
      win.YL_UTILS.loadModule = origLoadModule;
      win.YL_CART_UPSELLS = savedUpsell;
    }
  } finally {
    win.YL_PRODUCTS = prevProducts;
    if (prevUpsell === undefined) delete win.YL_CART_UPSELLS;
    else win.YL_CART_UPSELLS = prevUpsell;
    win.YL_UTILS.resetProductMapCache();
    doc.querySelectorAll("#yl-cart-drawer").forEach((n) => n.remove());
  }
}

async function testLazyOptionsAndUpsellsSplit(env) {
  console.log("\n=== 11. Lazy cart-options.js & cart-upsells.js split ===");
  const { win, doc } = env;
  const origLoadModule = win.YL_UTILS.loadModule;
  const origOptions = win.YL_CART_OPTIONS;
  const origUpsells = win.YL_CART_UPSELLS;
  const origRaf = win.requestAnimationFrame;
  const realOptionsMod = require("../assets/js/cart-options.js");
  const realUpsellsMod = require("../assets/js/cart-upsells.js");

  const resetDrawer = () => {
    doc.querySelectorAll("#yl-cart-drawer").forEach((n) => n.remove());
  };

  try {
    // 10a. Collapsed first open skips cart-options.js; clicking toggle lazy-loads it
    resetDrawer();
    win.YL_CART_OPTIONS = false;
    win.YL_CART_UPSELLS = false;
    const loaded = [];
    const optionsDef = deferred();
    const upsellsDef = deferred();
    win.YL_UTILS.loadModule = (name, globalName) => {
      loaded.push(`${name}:${globalName}`);
      if (name === "cart-options") {
        return optionsDef.promise.then(() => {
          win.YL_CART_OPTIONS = realOptionsMod;
          return realOptionsMod;
        });
      }
      if (name === "cart-upsells") {
        return upsellsDef.promise.then(() => {
          win.YL_CART_UPSELLS = realUpsellsMod;
          return realUpsellsMod;
        });
      }
      return origLoadModule.call(win.YL_UTILS, name, globalName);
    };
    win.requestAnimationFrame = (cb) => {
      cb();
      return 1;
    };

    const h1 = createDrawerHarness(env);
    h1.drawerApi.openDrawer();
    assert(
      !loaded.includes("cart-options:YL_CART_OPTIONS"),
      "Collapsed first drawer open does not load cart-options.js"
    );
    assert(
      !!h1.drawerApi.footQuery(".yl-cart-options-toggle"),
      "Collapsed first drawer open still renders .yl-cart-options-toggle"
    );
    assert(
      !h1.drawerApi.footQuery(".yl-cart-share-btn"),
      "Unloaded cart-options.js leaves options panel body deferred while collapsed"
    );
    assert(
      !!h1.drawerApi.footQuery(".yl-cart-upsell-slot"),
      "Post-paint deferUpsells renders .yl-cart-upsell-slot placeholder"
    );

    await flushMicrotasks();
    assert(
      loaded.includes("cart-upsells:YL_CART_UPSELLS"),
      "Post-paint deferUpsells triggers utils.loadModule for cart-upsells.js"
    );
    upsellsDef.resolve();
    await flushMicrotasks();
    assert(
      !!h1.drawerApi.footQuery(".yl-cart-upsell"),
      "Resolving cart-upsells.js replaces .yl-cart-upsell-slot with .yl-cart-upsell"
    );

    h1.drawerApi.footQuery(".yl-cart-options-toggle").click();
    assert(
      loaded.includes("cart-options:YL_CART_OPTIONS"),
      "Clicking .yl-cart-options-toggle triggers utils.loadModule for cart-options.js"
    );
    optionsDef.resolve();
    await flushMicrotasks();
    assert(
      !!h1.drawerApi.footQuery(".yl-cart-share-btn") &&
        !!h1.drawerApi.footQuery("#yl-cart-giftorder-checkbox"),
      "Resolving cart-options.js hydrates options panel controls"
    );

    // 10b. Active pre-applied state auto-loads cart-options.js without extra clicks
    for (const [label, patchState, expectedSel] of [
      [
        "applied gift card",
        { appliedGiftCards: [{ code: "YALL-AUTO-1111-2222", balance: 15 }] },
        ".yl-cart-giftcard-applied"
      ],
      [
        "applied promo code",
        { appliedPromo: { code: "WELCOME10", label: "10% off", amountOffCents: 300 } },
        ".yl-cart-promo-wrap"
      ],
      [
        "saved gift note",
        { isGiftOrder: true, giftMessage: "Happy birthday!" },
        "#yl-cart-giftmessage-input"
      ]
    ]) {
      resetDrawer();
      win.YL_CART_OPTIONS = false;
      win.YL_CART_UPSELLS = realUpsellsMod;
      const autoLoaded = [];
      win.YL_UTILS.loadModule = (name, globalName) => {
        autoLoaded.push(name);
        if (name === "cart-options") {
          return Promise.resolve().then(() => {
            win.YL_CART_OPTIONS = realOptionsMod;
            return realOptionsMod;
          });
        }
        return origLoadModule.call(win.YL_UTILS, name, globalName);
      };
      const hAuto = createDrawerHarness(env, { state: patchState });
      hAuto.drawerApi.render();
      await flushMicrotasks();
      assert(
        autoLoaded.includes("cart-options"),
        `Cart with ${label} auto-loads cart-options.js without extra clicks`
      );
      assert(
        !!hAuto.drawerApi.footQuery(expectedSel),
        `Cart with ${label} displays active state (${expectedSel}) after auto-load`
      );
    }
  } finally {
    resetDrawer();
    win.YL_UTILS.loadModule = origLoadModule;
    if (origOptions === undefined) delete win.YL_CART_OPTIONS;
    else win.YL_CART_OPTIONS = origOptions;
    if (origUpsells === undefined) delete win.YL_CART_UPSELLS;
    else win.YL_CART_UPSELLS = origUpsells;
    if (origRaf === undefined) delete win.requestAnimationFrame;
    else win.requestAnimationFrame = origRaf;
  }
}

async function main() {
  const env = await setupDomEnvironment();
  await testMultiGiftCards(env);
  await testEnterWhileLoadingGuards(env);
  await testLoyaltyLazyLoadRecovery(env);
  await testTurnstileRejectionRecovery(env);
  await testMobileDrawerRegressions(env);
  await testOptionalLazyChunkFallbacks(env);
  await testLazyPairsWithUpsells(env);
  await testSavedForLaterSection(env);
  await testRedTeamCartRegressions(env);
  await testMixAndMatchQuickAdd(env);
  await testLazyOptionsAndUpsellsSplit(env);

  console.log(`\ncart-drawer.test.js: ${passed} passed, ${failed} failed`);
  try {
    env.win.close();
  } catch {
    /* ignore teardown noise */
  }
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("cart-drawer.test.js crashed:", err);
  process.exit(1);
});
