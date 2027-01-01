#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Isolated unit test suite for assets/js/buy-now.js.
 *
 * Exercises readItem, showError, openEmbeddedCheckout, checkoutRefusal,
 * classifyCheckoutRefusal, reconcileCheckoutRefusal, handleCheckoutRefusal,
 * run, finishCartCheckout, dropUnavailableLines, and lowerQuantities directly
 * via CommonJS require() with stubbed context callbacks and minimal DOM doubles.
 *
 * Fixed catalog records are loaded exclusively from scripts/fixtures/catalog/.
 *
 * Run: node scripts/buy-now.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { createMockElement } = require("./lib/mock-dom.js");

const ROOT = path.resolve(__dirname, "..");
const FIXTURE_DIR = path.join(ROOT, "scripts", "fixtures", "catalog");

const fixtureProductsData = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, "products.json"), "utf8")
);
const fixtureCatalogConfig = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, "catalog-config.json"), "utf8")
);

const FIXTURE_PRODUCTS = fixtureProductsData.products;
const FIXTURE_BUNDLES = fixtureCatalogConfig.bundles;
assert(
  Array.isArray(FIXTURE_PRODUCTS) && FIXTURE_PRODUCTS.length > 0,
  "Fixture products.json must contain products"
);
assert(
  Array.isArray(FIXTURE_BUNDLES) && FIXTURE_BUNDLES.length > 0,
  "Fixture catalog-config.json must contain bundles"
);

const fixtureProductById = new Map(FIXTURE_PRODUCTS.map((p) => [p.id, p]));
const fixtureBundleById = new Map(FIXTURE_BUNDLES.map((b) => [b.id, b]));

// Select concrete fixture records with variants and bundles for deterministic assertions.
const SALVE_PRODUCT = fixtureProductById.get("frankincense-salve");
const SOAK_PRODUCT = fixtureProductById.get("backroad-soak");
const SHIMMER_PRODUCT = fixtureProductById.get("shimmer-oil");
const TEE_PRODUCT = fixtureProductById.get("unisex-tshirt");
const BALM_PRODUCT = fixtureProductById.get("miracle-balm");
const SLEEP_PRODUCT = fixtureProductById.get("sleep-salve");
const PRIDE_BUNDLE = fixtureBundleById.get("pride-set");
const STARTER_BUNDLE = fixtureBundleById.get("starter-self-care-set");
const NIGHT_BUNDLE = fixtureBundleById.get("night-ritual-set");

assert(SALVE_PRODUCT && SALVE_PRODUCT.variants?.options?.length >= 2, "Expected salve variants");
assert(SOAK_PRODUCT && SOAK_PRODUCT.variants?.options?.length >= 2, "Expected soak variants");
assert(SHIMMER_PRODUCT && SHIMMER_PRODUCT.variants?.options?.length >= 2, "Expected shimmer oil");
assert(TEE_PRODUCT && TEE_PRODUCT.variants?.options?.length >= 2, "Expected unisex-tshirt");
assert(BALM_PRODUCT && SLEEP_PRODUCT, "Expected miracle-balm and sleep-salve");
assert(PRIDE_BUNDLE && STARTER_BUNDLE && NIGHT_BUNDLE, "Expected fixture bundles");

const YL_BUY_NOW = require(path.join(ROOT, "assets", "js", "buy-now.js"));

let passed = 0;
let failed = 0;
const queue = [];

function test(name, fn) {
  queue.push({ name, fn });
}

/**
 * Minimal DOM element double supporting className, attributes, dataset,
 * parent/child links, querySelector, closest, and remove().
 */
function createMockEl(tagName, opts) {
  const o = opts || {};
  const el = createMockElement(tagName, {
    treeSelectors: true,
    overrides: {
      disabled: !!o.disabled
    }
  });
  if (o.className) el.className = o.className;
  if (o.id) el.id = o.id;
  if (o.textContent) el.textContent = o.textContent;
  if (o.dataset) Object.assign(el.dataset, o.dataset);
  if (o.attrs) {
    for (const [k, v] of Object.entries(o.attrs)) el.setAttribute(k, v);
  }
  return el;
}

/**
 * Temporarily installs global.window, global.document, and optional
 * globalThis.navigator overrides, restoring them cleanly in finally.
 */
async function withEnv(opts, fn) {
  const o = opts || {};
  const hadWindow = Object.hasOwn(global, "window");
  const origWindow = global.window;
  const hadDocument = Object.hasOwn(global, "document");
  const origDocument = global.document;
  const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

  const docRoot = createMockEl("body");
  const mockDoc = {
    body: docRoot,
    createElement: (tag) => createMockEl(tag),
    querySelector: (sel) => docRoot.querySelector(sel)
  };
  const mockWin = { location: "https://shop.example/" };

  global.window = mockWin;
  global.document = mockDoc;
  if (Object.hasOwn(o, "onLine")) {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { onLine: o.onLine }
    });
  }

  try {
    return await fn({ window: mockWin, document: mockDoc, body: docRoot });
  } finally {
    if (hadWindow) global.window = origWindow;
    else delete global.window;
    if (hadDocument) global.document = origDocument;
    else delete global.document;
    if (Object.hasOwn(o, "onLine")) {
      if (origNavigatorDesc) Object.defineProperty(globalThis, "navigator", origNavigatorDesc);
      else delete globalThis.navigator;
    }
  }
}

/**
 * Builds a complete, instrumented buyNowCtx double mirroring assets/js/cart.js.
 */
function makeCtx(overrides) {
  const calls = {
    announced: [],
    checkoutErrors: [],
    saved: 0,
    rendered: 0,
    settled: 0,
    tracked: [],
    trackedFailed: [],
    inFlight: [],
    redirectCleared: 0,
    redirectMarked: [],
    restoreCleared: [],
    rememberedSessions: [],
    drawerClosed: 0,
    focusRestored: 0,
    loadedModules: [],
    postedPayloads: []
  };

  const state = {
    items: [],
    appliedGiftCards: [],
    appliedPromo: null,
    giftCardOpen: true,
    giftCardError: "old error",
    promoOpen: false,
    promoError: "",
    undoItem: { id: "undo-me" },
    undoTimer: null
  };

  const ctx = {
    calls,
    state,
    tr(_key, _params, fallback) {
      return fallback;
    },
    announce(msg) {
      calls.announced.push(msg);
    },
    showCheckoutError(msg) {
      calls.checkoutErrors.push(msg);
    },
    closeDrawer() {
      calls.drawerClosed++;
    },
    getStripePublishableKey() {
      return "pk_test_unit_suite";
    },
    loadModule(modName, globalName) {
      calls.loadedModules.push({ modName, globalName });
      return Promise.resolve({
        open(opts) {
          return Promise.resolve({ mode: "embedded", opts });
        }
      });
    },
    serverErrorCopy(code, params, fallback) {
      return `copy:${code}:${JSON.stringify(params || {})}:${fallback}`;
    },
    genericCheckoutError() {
      return "Generic checkout error.";
    },
    giftCardConflict: "Gift card conflict fallback.",
    promoReasonClass(reason) {
      return String(reason || "unknown");
    },
    isFatalPromoReason(reason) {
      return /^(?:expired|unknown|disabled|malformed|already_used|minimum_not_met)$/.test(
        String(reason || "")
      );
    },
    promoCopy(reason, promo) {
      return `promo:${reason}:${promo?.code || ""}`;
    },
    catalogProduct(id) {
      return fixtureProductById.get(id) || null;
    },
    lineKey(it) {
      const bv =
        it.bundleVariants && typeof it.bundleVariants === "object"
          ? JSON.stringify(it.bundleVariants)
          : "";
      const box = Array.isArray(it.boxProductIds) ? it.boxProductIds.join(",") : "";
      return `${it.id}|${it.variantLabel || ""}|${bv}|${box}`;
    },
    save() {
      calls.saved++;
    },
    render() {
      calls.rendered++;
    },
    settle() {
      calls.settled++;
    },
    track(event, props) {
      calls.tracked.push({ event, props });
    },
    trackCheckoutFailed(err) {
      calls.trackedFailed.push(err);
    },
    setInFlight(v) {
      calls.inFlight.push(v);
    },
    clearRedirectGuard() {
      calls.redirectCleared++;
    },
    markRedirecting(fn) {
      calls.redirectMarked.push(fn || null);
    },
    clearRestore(fn) {
      calls.restoreCleared.push(fn);
    },
    rememberCheckoutSession(data) {
      calls.rememberedSessions.push(data);
    },
    restoreCheckoutFocus() {
      calls.focusRestored++;
    },
    startQtyFromAttr(raw) {
      const n = parseInt(raw, 10);
      return Number.isFinite(n) && n > 0 ? n : 1;
    },
    buildBuyNowPayload(item, opts) {
      if (!item || !item.id) return null;
      return {
        items: [{ id: item.id, qty: item.qty || 1, variant: item.variantLabel || "" }],
        discountCode: opts && Object.hasOwn(opts, "discountCode") ? opts.discountCode : null
      };
    },
    postCheckout(payload) {
      calls.postedPayloads.push(payload);
      return Promise.resolve({
        res: { ok: true, status: 200 },
        data: { clientSecret: "cs_test_123", url: "https://checkout.stripe.com/hosted" }
      });
    }
  };

  return Object.assign(ctx, overrides || {});
}

// =========================================================================
// 1. readItem (L18-L38)
// =========================================================================

test("readItem returns null for missing button or missing item id", async () => {
  await withEnv({}, () => {
    assert.strictEqual(
      YL_BUY_NOW.readItem(null, () => 1),
      null
    );
    const emptyBtn = createMockEl("button");
    assert.strictEqual(
      YL_BUY_NOW.readItem(emptyBtn, () => 1),
      null
    );
  });
});

test("readItem reads dataset attributes and parses maxQty (positive vs invalid)", async () => {
  const variant = SALVE_PRODUCT.variants.options[0].label;
  const btn = createMockEl("button", {
    dataset: {
      itemId: SALVE_PRODUCT.id,
      itemName: SALVE_PRODUCT.name,
      itemCustom1Value: variant,
      itemQuantity: "3",
      itemMaxQuantity: "5"
    }
  });
  const parsed = YL_BUY_NOW.readItem(btn, (q) => parseInt(q, 10) || 1);
  assert.deepStrictEqual(parsed, {
    id: SALVE_PRODUCT.id,
    name: SALVE_PRODUCT.name,
    variantLabel: variant,
    qty: 3,
    maxQty: 5
  });

  // Zero, negative, and NaN max-quantity values normalize to null; missing name falls back to id.
  for (const badMax of ["0", "-2", "not-a-number", ""]) {
    const attrBtn = createMockEl("button", {
      attrs: {
        "data-item-id": BALM_PRODUCT.id,
        "data-item-max-quantity": badMax
      }
    });
    const res = YL_BUY_NOW.readItem(attrBtn, () => 2);
    assert.strictEqual(res.id, BALM_PRODUCT.id);
    assert.strictEqual(res.name, BALM_PRODUCT.id, "missing name falls back to id");
    assert.strictEqual(res.maxQty, null, `bad maxQuantity "${badMax}" normalizes to null`);
  }
});

test("readItem falls back to sibling add-to-cart button via closest container or document", async () => {
  await withEnv({}, ({ body }) => {
    const card = createMockEl("div", { className: "pdp-actions" });
    const addBtn = createMockEl("button", {
      id: "pdpAddToCart",
      attrs: {
        "data-item-id": SOAK_PRODUCT.id,
        "data-item-name": SOAK_PRODUCT.name,
        "data-item-custom1-value": SOAK_PRODUCT.variants.options[1].label,
        "data-item-quantity": "2",
        "data-item-max-quantity": "4"
      }
    });
    const buyBtn = createMockEl("button", { className: "yl-buy-now" });
    card.appendChild(addBtn);
    card.appendChild(buyBtn);
    body.appendChild(card);

    const fromClosest = YL_BUY_NOW.readItem(buyBtn, (q) => parseInt(q, 10) || 1);
    assert.strictEqual(fromClosest.id, SOAK_PRODUCT.id);
    assert.strictEqual(fromClosest.name, SOAK_PRODUCT.name);
    assert.strictEqual(fromClosest.variantLabel, SOAK_PRODUCT.variants.options[1].label);
    assert.strictEqual(fromClosest.qty, 2);
    assert.strictEqual(fromClosest.maxQty, 4);

    // Detach buyBtn outside .pdp-details/.pdp-actions/.card -> falls back to document.querySelector
    const detachedBuyBtn = createMockEl("button", { className: "yl-buy-now" });
    const fromDoc = YL_BUY_NOW.readItem(detachedBuyBtn, (q) => parseInt(q, 10) || 1);
    assert.strictEqual(fromDoc.id, SOAK_PRODUCT.id);
    assert.strictEqual(fromDoc.maxQty, 4);
  });
});

// =========================================================================
// 2. showError (L40-L58)
// =========================================================================

test("showError creates alert and status elements, deduplicates updates, and falls back without parent", async () => {
  await withEnv({}, ({ body }) => {
    const ctx = makeCtx();
    const wrap = createMockEl("div");
    const btn = createMockEl("button");
    wrap.appendChild(btn);
    body.appendChild(wrap);

    // Error message -> role="alert" + yl-buy-now-error yl-cart-error
    YL_BUY_NOW.showError(btn, "First error", ctx, false);
    assert.strictEqual(ctx.calls.announced[0], "Checkout error: First error");
    const errEl = wrap.querySelector(".yl-buy-now-error");
    assert(errEl, "Expected .yl-buy-now-error element");
    assert.strictEqual(errEl.className, "yl-buy-now-error yl-cart-error");
    assert.strictEqual(errEl.getAttribute("role"), "alert");
    assert.strictEqual(errEl.textContent, "First error");

    // Second error reuses the same <p> element (deduplication)
    YL_BUY_NOW.showError(btn, "Updated error", ctx, false);
    const errorNodes = wrap.children.filter((c) => c.className.includes("yl-buy-now-error"));
    assert.strictEqual(errorNodes.length, 1);
    assert.strictEqual(errorNodes[0].textContent, "Updated error");

    // Note message -> role="status" + yl-buy-now-promo-note, announced without prefix
    YL_BUY_NOW.showError(btn, "Promo note", ctx, true);
    assert.strictEqual(ctx.calls.announced[2], "Promo note");
    const noteEl = wrap.querySelector(".yl-buy-now-promo-note");
    assert(noteEl, "Expected .yl-buy-now-promo-note element");
    assert.strictEqual(noteEl.className, "yl-buy-now-promo-note");
    assert.strictEqual(noteEl.getAttribute("role"), "status");
    assert.strictEqual(noteEl.textContent, "Promo note");

    // Second note reuses existing note node
    YL_BUY_NOW.showError(btn, "Updated promo note", ctx, true);
    const noteNodes = wrap.children.filter((c) => c.className.includes("yl-buy-now-promo-note"));
    assert.strictEqual(noteNodes.length, 1);
    assert.strictEqual(noteNodes[0].textContent, "Updated promo note");

    // Detached button (no parentNode): errors delegate to ctx.showCheckoutError; notes do not
    const orphanBtn = createMockEl("button");
    YL_BUY_NOW.showError(orphanBtn, "Orphan error", ctx, false);
    YL_BUY_NOW.showError(orphanBtn, "Orphan note", ctx, true);
    assert.deepStrictEqual(ctx.calls.checkoutErrors, ["Orphan error"]);
  });
});

// =========================================================================
// 3. openEmbeddedCheckout (L60-L74)
// =========================================================================

test("openEmbeddedCheckout handles missing pk/clientSecret with and without fallbackUrl", async () => {
  await withEnv({}, async ({ window: win }) => {
    const noPkCtx = makeCtx({ getStripePublishableKey: () => "" });

    const hosted = await YL_BUY_NOW.openEmbeddedCheckout(
      "cs_test_1",
      "https://checkout.stripe.com/fallback-1",
      noPkCtx
    );
    assert.deepStrictEqual(hosted, { mode: "hosted" });
    assert.strictEqual(win.location, "https://checkout.stripe.com/fallback-1");

    await assert.rejects(
      () => YL_BUY_NOW.openEmbeddedCheckout("cs_test_1", "", noPkCtx),
      /Checkout unavailable/
    );

    const pkCtx = makeCtx();
    const missingSecretHosted = await YL_BUY_NOW.openEmbeddedCheckout(
      "",
      "https://checkout.stripe.com/fallback-2",
      pkCtx
    );
    assert.deepStrictEqual(missingSecretHosted, { mode: "hosted" });
    assert.strictEqual(win.location, "https://checkout.stripe.com/fallback-2");
  });
});

test("openEmbeddedCheckout handles loadModule success, fallback redirect, and rejection without fallback", async () => {
  await withEnv({}, async ({ window: win }) => {
    const okCtx = makeCtx();
    const opened = await YL_BUY_NOW.openEmbeddedCheckout(
      "cs_live_mock",
      "https://checkout.stripe.com/unused",
      okCtx
    );
    assert.strictEqual(opened.mode, "embedded");
    assert.strictEqual(opened.opts.pk, "pk_test_unit_suite");
    assert.strictEqual(opened.opts.clientSecret, "cs_live_mock");
    assert.strictEqual(opened.opts.onReady, okCtx.closeDrawer);
    assert.deepStrictEqual(okCtx.calls.loadedModules, [
      { modName: "embedded-checkout", globalName: "YL_EMBEDDED_CHECKOUT" }
    ]);

    // loadModule rejects with fallbackUrl -> hosted-fallback
    const failCtx = makeCtx({
      loadModule: () => Promise.reject(new Error("chunk failed"))
    });
    const fb = await YL_BUY_NOW.openEmbeddedCheckout(
      "cs_live_mock",
      "https://checkout.stripe.com/hosted-fallback",
      failCtx
    );
    assert.deepStrictEqual(fb, { mode: "hosted-fallback" });
    assert.strictEqual(win.location, "https://checkout.stripe.com/hosted-fallback");

    // loadModule rejects without fallbackUrl -> rethrows original error
    await assert.rejects(
      () => YL_BUY_NOW.openEmbeddedCheckout("cs_live_mock", "", failCtx),
      /chunk failed/
    );
  });
});

// =========================================================================
// 4. checkoutRefusal, classifyCheckoutRefusal, reconcileCheckoutRefusal, handleCheckoutRefusal
// =========================================================================

test("checkoutRefusal maps 400/409/429 errorCode and raw error copy, ignores 500 body copy", () => {
  const ctx = makeCtx();

  const rateLimited = YL_BUY_NOW.checkoutRefusal(
    { status: 429 },
    { errorCode: "rate_limited", errorParams: { retryAfter: 30 }, error: "Slow down" },
    ctx
  );
  assert.strictEqual(rateLimited.checkoutStatus, 429);
  assert.strictEqual(rateLimited.shopperMessage, 'copy:rate_limited:{"retryAfter":30}:Slow down');

  const raw429 = YL_BUY_NOW.checkoutRefusal({ status: 429 }, { error: "  Too many tries  " }, ctx);
  assert.strictEqual(raw429.shopperMessage, "Too many tries");

  const server500 = YL_BUY_NOW.checkoutRefusal(
    { status: 500 },
    { errorCode: "internal", error: "stack trace" },
    ctx
  );
  assert.strictEqual(server500.checkoutStatus, 500);
  assert.strictEqual(server500.shopperMessage, undefined);
});

test("classifyCheckoutRefusal and reconcileCheckoutRefusal clear single or all gift cards on 409", () => {
  // Single gift card code specified -> removes only that code
  const ctxSingle = makeCtx();
  ctxSingle.state.appliedGiftCards = [{ code: "YALL-1111" }, { code: "YALL-2222" }];
  const resSingle = YL_BUY_NOW.handleCheckoutRefusal(
    { status: 409 },
    { giftCardCode: "YALL-1111" },
    ctxSingle
  );
  assert.strictEqual(resSingle.err.clearGiftCard, true);
  assert.strictEqual(resSingle.err.gc, "YALL-1111");
  assert.strictEqual(resSingle.message, ctxSingle.giftCardConflict);
  assert.deepStrictEqual(ctxSingle.state.appliedGiftCards, [{ code: "YALL-2222" }]);
  assert.strictEqual(ctxSingle.state.giftCardOpen, false);
  assert.strictEqual(ctxSingle.state.giftCardError, "");
  assert.strictEqual(ctxSingle.calls.saved, 1);
  assert.strictEqual(ctxSingle.calls.rendered, 1);
  assert.strictEqual(ctxSingle.calls.trackedFailed.length, 1);

  // No giftCardCode specified -> clears all applied gift cards and preserves explicit 409 error copy
  const ctxAll = makeCtx();
  ctxAll.state.appliedGiftCards = [{ code: "YALL-1111" }, { code: "YALL-2222" }];
  const resAll = YL_BUY_NOW.handleCheckoutRefusal(
    { status: 409 },
    { error: "Gift card balance changed" },
    ctxAll
  );
  assert.strictEqual(resAll.message, "Gift card balance changed");
  assert.deepStrictEqual(ctxAll.state.appliedGiftCards, []);
  assert.strictEqual(ctxAll.calls.saved, 1);

  // HTTP 409 with errorCode="pickup_market_unavailable" keeps gift cards intact,
  // clears the stale pickup selection, opens options, and surfaces the warning.
  const ctxPickup = makeCtx();
  ctxPickup.state.appliedGiftCards = [{ code: "YALL-1111" }];
  ctxPickup.state.isPickup = true;
  ctxPickup.state.pickupMarket = "Closed Market — Today (Landrum, SC)";
  ctxPickup.state.optionsOpen = false;
  const resPickup = YL_BUY_NOW.handleCheckoutRefusal(
    { status: 409 },
    {
      errorCode: "pickup_market_unavailable",
      reason: "cutoff_passed",
      error: "Pre-order pickup for this market has closed."
    },
    ctxPickup
  );
  assert.strictEqual(resPickup.err.clearGiftCard, undefined);
  assert.strictEqual(resPickup.err.pickupUnavailable, true);
  assert.deepStrictEqual(ctxPickup.state.appliedGiftCards, [{ code: "YALL-1111" }]);
  assert.strictEqual(ctxPickup.state.isPickup, false);
  assert.strictEqual(ctxPickup.state.pickupMarket, "");
  assert.strictEqual(ctxPickup.state.optionsOpen, true);
  assert.ok(resPickup.message.includes("Pre-order pickup for this market has closed."));
  assert.strictEqual(ctxPickup.calls.saved, 1);

  // HTTP 503 with retryable=true surfaces the retryable verification error.
  const retryable503 = YL_BUY_NOW.checkoutRefusal(
    { status: 503 },
    {
      errorCode: "pickup_verification_unavailable",
      retryable: true,
      error: "Unable to verify market pickup availability right now."
    },
    makeCtx()
  );
  assert.strictEqual(retryable503.checkoutStatus, 503);
  assert.ok(
    retryable503.shopperMessage.includes("Unable to verify market pickup availability right now.")
  );
});

test("Buy Now preserves saved cart promo on item-scoped refusal but clears on globally dead promo", () => {
  // Item-scoped refusal (minimum_not_met) on Buy Now -> dp=false, cart promo preserved!
  const ctxPreserve = makeCtx({ isBuyNow: true });
  ctxPreserve.state.appliedPromo = { code: "SAVE10" };
  const errItemScoped = YL_BUY_NOW.classifyCheckoutRefusal(
    { status: 200 },
    { promo: { applied: false, reason: "minimum_not_met", code: "SAVE10" } },
    ctxPreserve
  );
  assert.strictEqual(errItemScoped.dp, false);
  assert.strictEqual(errItemScoped.promoReason, "minimum_not_met");
  const msgPreserve = YL_BUY_NOW.reconcileCheckoutRefusal(errItemScoped, ctxPreserve);
  assert.strictEqual(msgPreserve, "promo:minimum_not_met:SAVE10");
  assert.deepStrictEqual(
    ctxPreserve.state.appliedPromo,
    { code: "SAVE10" },
    "Cart promo must stay applied on Buy Now item-scoped refusal"
  );
  assert.strictEqual(ctxPreserve.calls.saved, 0);
  assert.deepStrictEqual(ctxPreserve.calls.tracked, [
    { event: "Promo Code Rejected", props: { reason: "minimum_not_met" } }
  ]);

  // Globally dead promo (expired/unknown/disabled/malformed) on Buy Now -> dp=true, cart promo cleared
  for (const deadReason of ["expired", "unknown", "disabled", "malformed"]) {
    const ctxDead = makeCtx({ isBuyNow: true });
    ctxDead.state.appliedPromo = { code: "DEAD10" };
    const errDead = YL_BUY_NOW.classifyCheckoutRefusal(
      { status: 400 },
      { promo: { applied: false, reason: deadReason, code: "DEAD10" } },
      ctxDead
    );
    assert.strictEqual(errDead.dp, true, `Expected dp=true for Buy Now reason=${deadReason}`);
    YL_BUY_NOW.reconcileCheckoutRefusal(errDead, ctxDead);
    assert.strictEqual(ctxDead.state.appliedPromo, null);
    assert.strictEqual(ctxDead.state.promoOpen, true);
    assert.strictEqual(ctxDead.state.promoError, `promo:${deadReason}:DEAD10`);
    assert.strictEqual(ctxDead.calls.saved, 1);
  }

  // Cart checkout (not Buy Now) clears promo when isFatalPromoReason is true and status < 500
  const ctxCart = makeCtx({ isBuyNow: false });
  ctxCart.state.appliedPromo = { code: "MIN40" };
  const errCart = YL_BUY_NOW.classifyCheckoutRefusal(
    { status: 400 },
    { promo: { applied: false, reason: "minimum_not_met", code: "MIN40" } },
    ctxCart
  );
  assert.strictEqual(errCart.dp, true);

  // Status 500 never clears promo even for fatal reason
  const err500 = YL_BUY_NOW.classifyCheckoutRefusal(
    { status: 500 },
    { promo: { applied: false, reason: "expired", code: "DEAD10" } },
    ctxCart
  );
  assert.strictEqual(err500.dp, false);
});

test("classifyCheckoutRefusal enforces !ctx.isBuyNow guard on shortened quantities", () => {
  const variant = SALVE_PRODUCT.variants.options[0].label;
  const buyNowCtx = makeCtx({
    isBuyNow: true,
    checkoutItems: [{ id: SALVE_PRODUCT.id, qty: 4, variant }]
  });
  buyNowCtx.state.items = [
    { id: SALVE_PRODUCT.id, name: SALVE_PRODUCT.name, variantLabel: variant, qty: 4 }
  ];
  const buyNowErr = YL_BUY_NOW.classifyCheckoutRefusal(
    { status: 400 },
    { shortened: [{ line: 0, id: SALVE_PRODUCT.id, qty: 2 }] },
    buyNowCtx
  );
  assert.strictEqual(buyNowErr.shortened, undefined);
  assert.strictEqual(buyNowCtx.state.items[0].qty, 4, "Buy Now must not shorten cart items");

  const cartCtx = makeCtx({
    isBuyNow: false,
    checkoutItems: [{ id: SALVE_PRODUCT.id, qty: 4, variant }]
  });
  cartCtx.state.items = [
    { id: SALVE_PRODUCT.id, name: SALVE_PRODUCT.name, variantLabel: variant, qty: 4 }
  ];
  const cartErr = YL_BUY_NOW.classifyCheckoutRefusal(
    { status: 400 },
    { shortened: [{ line: 0, id: SALVE_PRODUCT.id, qty: 2 }] },
    cartCtx
  );
  assert(cartErr.shortened.includes("Only 2 left"), "Cart checkout shortens matching item");
  assert.strictEqual(cartCtx.state.items[0].qty, 2);
});

test("reconcileCheckoutRefusal enforces notice precedence and offline vs generic network fallback", async () => {
  // Precedence: dropped.notice > err.shortened > err.shopperMessage > networkCheckoutError
  const ctxPrec = makeCtx();
  ctxPrec.state.items = [{ id: BALM_PRODUCT.id, name: BALM_PRODUCT.name, qty: 1 }];
  const droppedMsg = YL_BUY_NOW.reconcileCheckoutRefusal(
    {
      unavailable: [{ id: BALM_PRODUCT.id, reason: "sold_out" }],
      shortened: "Shortened copy",
      shopperMessage: "Shopper copy"
    },
    ctxPrec
  );
  assert(droppedMsg.includes("Sold out:"), "dropped.notice takes highest precedence");
  assert.strictEqual(ctxPrec.state.undoItem, null);

  const shortMsg = YL_BUY_NOW.reconcileCheckoutRefusal(
    { shortened: "Shortened copy", shopperMessage: "Shopper copy" },
    makeCtx()
  );
  assert.strictEqual(shortMsg, "Shortened copy");

  const shopperMsg = YL_BUY_NOW.reconcileCheckoutRefusal(
    { shopperMessage: "Shopper copy" },
    makeCtx()
  );
  assert.strictEqual(shopperMsg, "Shopper copy");

  // Offline without checkoutStatus -> offline copy
  await withEnv({ onLine: false }, () => {
    const offlineMsg = YL_BUY_NOW.reconcileCheckoutRefusal(new Error("Failed to fetch"), makeCtx());
    assert(offlineMsg.includes("offline"), "Expected offline copy when navigator.onLine === false");

    // With checkoutStatus set (e.g. 500) -> generic checkout error even if offline
    const errWithStatus = Object.assign(new Error("Server error"), { checkoutStatus: 500 });
    const genericMsg = YL_BUY_NOW.reconcileCheckoutRefusal(errWithStatus, makeCtx());
    assert.strictEqual(genericMsg, "Generic checkout error.");
  });

  await withEnv({ onLine: true }, () => {
    const onlineMsg = YL_BUY_NOW.reconcileCheckoutRefusal(new Error("Failed to fetch"), makeCtx());
    assert.strictEqual(onlineMsg, "Generic checkout error.");
  });
});

// =========================================================================
// 5. finishCartCheckout (L256-L281)
// =========================================================================

test("finishCartCheckout launches embedded checkout, hosted redirect, and reconciles promoSkipped/offline", async () => {
  await withEnv({}, async ({ window: win }) => {
    // Embedded checkout happy path -> settle() + render()
    const embCtx = makeCtx();
    const embOut = await YL_BUY_NOW.finishCartCheckout(
      Promise.resolve({
        res: { ok: true, status: 200 },
        data: { client_secret: "cs_snake_case", sessionId: "sess_1" }
      }),
      "pk_test_unit_suite",
      embCtx
    );
    assert.strictEqual(embOut.mode, "embedded");
    assert.strictEqual(embCtx.calls.rememberedSessions.length, 1);
    assert.strictEqual(embCtx.calls.settled, 1);
    assert.strictEqual(embCtx.calls.rendered, 1);
    assert.strictEqual(embCtx.calls.redirectMarked.length, 0);

    // Hosted redirect when no stripePk -> settle() + markRedirecting()
    const hostCtx = makeCtx();
    const hostOut = await YL_BUY_NOW.finishCartCheckout(
      Promise.resolve({
        res: { ok: true, status: 200 },
        data: { url: "https://checkout.stripe.com/hosted-cart" }
      }),
      "",
      hostCtx
    );
    assert.deepStrictEqual(hostOut, {
      mode: "hosted",
      url: "https://checkout.stripe.com/hosted-cart"
    });
    assert.strictEqual(win.location, "https://checkout.stripe.com/hosted-cart");
    assert.strictEqual(hostCtx.calls.settled, 1);
    assert.strictEqual(hostCtx.calls.redirectMarked.length, 1);

    // promoSkipped on res.ok blocks launch and runs full error/focus/announcement recovery
    const promoCtx = makeCtx();
    promoCtx.state.appliedPromo = { code: "EXPIRED10" };
    await YL_BUY_NOW.finishCartCheckout(
      Promise.resolve({
        res: { ok: true, status: 200 },
        data: {
          url: "https://checkout.stripe.com/should-not-open",
          promo: { applied: false, reason: "expired", code: "EXPIRED10" }
        }
      }),
      "",
      promoCtx
    );
    assert.strictEqual(promoCtx.state.appliedPromo, null);
    assert.strictEqual(promoCtx.calls.settled, 1);
    assert.strictEqual(promoCtx.calls.rendered, 1);
    assert.strictEqual(promoCtx.calls.focusRestored, 1);
    assert.strictEqual(promoCtx.calls.trackedFailed.length, 1);
    assert.strictEqual(promoCtx.calls.checkoutErrors[0], "promo:expired:EXPIRED10");
    assert.strictEqual(promoCtx.calls.announced[0], "Checkout error: promo:expired:EXPIRED10");
  });

  // Offline network rejection
  await withEnv({ onLine: false }, async () => {
    const offCtx = makeCtx();
    await YL_BUY_NOW.finishCartCheckout(
      Promise.reject(new Error("Network down")),
      "pk_test",
      offCtx
    );
    assert.strictEqual(offCtx.calls.settled, 1);
    assert.strictEqual(offCtx.calls.focusRestored, 1);
    assert(offCtx.calls.checkoutErrors[0].includes("offline"));
  });
});

// =========================================================================
// 6. run (L114-L187)
// =========================================================================

test("run returns false immediately when payload cannot be built", async () => {
  const ctx = makeCtx({ buildBuyNowPayload: () => null });
  const result = await YL_BUY_NOW.run({ id: "" }, null, ctx);
  assert.strictEqual(result, false);
  assert.strictEqual(ctx.calls.inFlight.length, 0);
  assert.strictEqual(ctx.calls.tracked.length, 0);
});

test("run handles promo confirmation retry (skip=1), no-confirmPromo note, and hosted/embedded launches", async () => {
  await withEnv({}, async ({ window: win, body }) => {
    const wrap = createMockEl("div");
    const priorErr = createMockEl("p", { className: "yl-buy-now-error", textContent: "stale" });
    const btn = createMockEl("button", {
      textContent: "Buy Now",
      dataset: { itemId: SALVE_PRODUCT.id, itemName: SALVE_PRODUCT.name, itemQuantity: "2" }
    });
    wrap.appendChild(priorErr);
    wrap.appendChild(btn);
    body.appendChild(wrap);

    let confirmRetryFn = null;
    let resolvePromoCalls = 0;
    const ctx = makeCtx({
      resolvePdpPromo: () => {
        resolvePromoCalls++;
        return Promise.resolve({
          requiresConfirmation: true,
          notice: "Promo requires $40 minimum."
        });
      },
      confirmPromo(_btn, promoRes, item, retryFn) {
        assert.strictEqual(promoRes.notice, "Promo requires $40 minimum.");
        assert.strictEqual(item.id, SALVE_PRODUCT.id);
        confirmRetryFn = retryFn;
      }
    });

    const first = await YL_BUY_NOW.run(btn, null, ctx);
    assert.strictEqual(first, false, "First run pauses for promo confirmation");
    assert.strictEqual(wrap.querySelector(".yl-buy-now-error"), null, "Stale error removed");
    assert.strictEqual(btn.disabled, false, "Button restored while awaiting confirmation");
    assert.strictEqual(btn.textContent, "Buy Now");
    assert.strictEqual(typeof confirmRetryFn, "function");

    // Triggering retry callback calls run(..., skip=1), bypassing resolvePdpPromo and clearing discountCode
    const retried = await confirmRetryFn();
    assert.strictEqual(retried.mode, "embedded");
    assert.strictEqual(resolvePromoCalls, 1, "skip=1 must not re-call resolvePdpPromo");
    assert.strictEqual(ctx.calls.postedPayloads.length, 1);
    assert.strictEqual(ctx.calls.postedPayloads[0].discountCode, null);
    assert.strictEqual(btn.disabled, false, "Embedded checkout restores button");
    assert.strictEqual(btn.textContent, "Buy Now");

    // requiresConfirmation without confirmPromo shows status note instead
    const noteCtx = makeCtx({
      resolvePdpPromo: () =>
        Promise.resolve({ requiresConfirmation: true, notice: "Inline promo notice" })
    });
    const noteRes = await YL_BUY_NOW.run(btn, null, noteCtx);
    assert.strictEqual(noteRes, false);
    assert.strictEqual(
      wrap.querySelector(".yl-buy-now-promo-note")?.textContent,
      "Inline promo notice"
    );

    // Hosted redirect path sets button to Redirecting… and marks redirecting
    const hostCtx = makeCtx({
      getStripePublishableKey: () => "",
      resolvePdpPromo: () => Promise.resolve({ discountCode: "WELCOME10", notice: "Code applied" }),
      postCheckout: (payload) => {
        hostCtx.calls.postedPayloads.push(payload);
        return Promise.resolve({
          res: { ok: true, status: 200 },
          data: { url: "https://checkout.stripe.com/buy-now-hosted" }
        });
      }
    });
    const hostRes = await YL_BUY_NOW.run(btn, null, hostCtx);
    assert.strictEqual(hostRes.mode, "hosted");
    assert.strictEqual(win.location, "https://checkout.stripe.com/buy-now-hosted");
    assert.strictEqual(hostCtx.calls.postedPayloads[0].discountCode, "WELCOME10");
    assert.strictEqual(btn.disabled, true);
    assert.strictEqual(btn.textContent, "Redirecting…");
    assert.strictEqual(hostCtx.calls.redirectMarked.length, 1);
  });
});

test("run preserves saved cart promo on Buy Now promoSkipped refusal and displays error", async () => {
  await withEnv({}, async ({ body }) => {
    const wrap = createMockEl("div");
    const btn = createMockEl("button", { textContent: "Buy Now" });
    wrap.appendChild(btn);
    body.appendChild(wrap);

    const ctx = makeCtx({
      resolvePdpPromo: () => Promise.resolve({ discountCode: "MIN40" }),
      postCheckout: () =>
        Promise.resolve({
          res: { ok: true, status: 200 },
          data: {
            url: "https://checkout.stripe.com/blocked",
            promo: { applied: false, reason: "minimum_not_met", code: "MIN40" }
          }
        })
    });
    ctx.state.appliedPromo = { code: "MIN40" };

    const out = await YL_BUY_NOW.run({ id: BALM_PRODUCT.id, qty: 1 }, btn, ctx);
    assert.strictEqual(out, false);
    assert.deepStrictEqual(
      ctx.state.appliedPromo,
      { code: "MIN40" },
      "Saved cart promo preserved on Buy Now item-scoped refusal"
    );
    assert.strictEqual(btn.disabled, false);
    assert.strictEqual(btn.textContent, "Buy Now");
    assert.strictEqual(
      wrap.querySelector(".yl-buy-now-error")?.textContent,
      "promo:minimum_not_met:MIN40"
    );
    assert.strictEqual(ctx.calls.rendered, 1);
    assert.strictEqual(ctx.calls.trackedFailed.length, 1);
  });
});

// =========================================================================
// 7. dropUnavailableLines & lowerQuantities (L283-L383)
// =========================================================================

test("dropUnavailableLines handles bundle- prefix equivalence, coming_soon, and member_unavailable notices", () => {
  const ctx = makeCtx();
  const items = [
    { id: "bundle-" + STARTER_BUNDLE.id, name: STARTER_BUNDLE.name, qty: 1 },
    { id: NIGHT_BUNDLE.id, name: NIGHT_BUNDLE.name, qty: 1 },
    { id: SLEEP_PRODUCT.id, name: SLEEP_PRODUCT.name, qty: 1 },
    { id: BALM_PRODUCT.id, name: BALM_PRODUCT.name, qty: 1 }
  ];

  const out = YL_BUY_NOW.dropUnavailableLines(
    [
      // Matches "bundle-starter-self-care-set" via bare bundle id; known catalog member name
      { id: STARTER_BUNDLE.id, reason: "member_unavailable", member: SALVE_PRODUCT.id },
      // Matches "night-ritual-set" via "bundle-" prefixed refusal id; unknown member falls back to raw id
      { id: "bundle-" + NIGHT_BUNDLE.id, reason: "member_unavailable", member: "mystery-member" },
      // coming_soon notice
      { id: SLEEP_PRODUCT.id, reason: "coming_soon" }
    ],
    items,
    ctx
  );

  assert.deepStrictEqual(
    out.items.map((it) => it.id),
    [BALM_PRODUCT.id]
  );
  assert(
    out.notice.includes(
      `${STARTER_BUNDLE.name} was removed from your cart: ${SALVE_PRODUCT.name} is unavailable.`
    ),
    `Expected catalog member name in notice, got: ${out.notice}`
  );
  assert(
    out.notice.includes(
      `${NIGHT_BUNDLE.name} was removed from your cart: mystery-member is unavailable.`
    ),
    `Expected raw member fallback in notice, got: ${out.notice}`
  );
  assert(
    out.notice.includes(`Not available yet: ${SLEEP_PRODUCT.name} was removed from your cart.`),
    `Expected coming_soon notice, got: ${out.notice}`
  );

  // Missing member on member_unavailable falls back to "one of its items"
  const fallbackMember = YL_BUY_NOW.dropUnavailableLines(
    [{ id: STARTER_BUNDLE.id, reason: "member_unavailable" }],
    [{ id: "bundle-" + STARTER_BUNDLE.id, name: STARTER_BUNDLE.name, qty: 1 }],
    ctx
  );
  assert(fallbackMember.notice.includes("one of its items is unavailable."));
});

test("dropUnavailableLines matches bundleVariants (by member key and Object.values) and filters custom-box boxProductIds", () => {
  const ctx = makeCtx();
  const scentA = SHIMMER_PRODUCT.variants.options[0].label;
  const scentB = SHIMMER_PRODUCT.variants.options[1].label;
  const sizeS = TEE_PRODUCT.variants.options[0].label;
  const sizeL = TEE_PRODUCT.variants.options[2].label;

  const items = [
    // Two Pride bundles with different bundleVariants
    {
      id: "bundle-" + PRIDE_BUNDLE.id,
      name: PRIDE_BUNDLE.name,
      bundleVariants: { [TEE_PRODUCT.id]: sizeS, [SHIMMER_PRODUCT.id]: scentA },
      qty: 1
    },
    {
      id: "bundle-" + PRIDE_BUNDLE.id,
      name: PRIDE_BUNDLE.name,
      bundleVariants: { [TEE_PRODUCT.id]: sizeL, [SHIMMER_PRODUCT.id]: scentB },
      qty: 1
    },
    // Two custom boxes: only the first contains SLEEP_PRODUCT.id
    {
      id: "custom-box",
      name: "Custom Box A",
      boxProductIds: [SALVE_PRODUCT.id, SLEEP_PRODUCT.id, BALM_PRODUCT.id],
      qty: 1
    },
    {
      id: "custom-box",
      name: "Custom Box B",
      boxProductIds: [SALVE_PRODUCT.id, SOAK_PRODUCT.id, BALM_PRODUCT.id],
      qty: 1
    }
  ];

  // 1) Match bundleVariants by explicit member + variant (case-insensitive)
  const byMember = YL_BUY_NOW.dropUnavailableLines(
    [
      {
        id: PRIDE_BUNDLE.id,
        member: SHIMMER_PRODUCT.id,
        variant: scentA.toLowerCase(),
        reason: "member_unavailable"
      },
      // 2) Match custom-box by boxProductIds membership
      { id: "custom-box", member: SLEEP_PRODUCT.id, reason: "member_unavailable" }
    ],
    items,
    ctx
  );
  assert.strictEqual(byMember.items.length, 2);
  assert.strictEqual(byMember.items[0].bundleVariants[SHIMMER_PRODUCT.id], scentB);
  assert.strictEqual(byMember.items[1].name, "Custom Box B");

  // 3) Match bundleVariants via Object.values fallback when member is omitted
  const byValues = YL_BUY_NOW.dropUnavailableLines(
    [{ id: PRIDE_BUNDLE.id, variant: sizeL.toLowerCase(), reason: "sold_out" }],
    byMember.items,
    ctx
  );
  assert.deepStrictEqual(
    byValues.items.map((it) => it.name),
    ["Custom Box B"]
  );
});

test("dropUnavailableLines deduplicates duplicate refusals and returns original items when nothing matches", () => {
  const ctx = makeCtx();
  const v1 = SALVE_PRODUCT.variants.options[0].label;
  const v2 = SALVE_PRODUCT.variants.options[1].label;
  const items = [
    { id: SALVE_PRODUCT.id, name: SALVE_PRODUCT.name, variantLabel: v1, qty: 1 },
    { id: SALVE_PRODUCT.id, name: SALVE_PRODUCT.name, variantLabel: v2, qty: 1 }
  ];

  const deduped = YL_BUY_NOW.dropUnavailableLines(
    [
      { id: SALVE_PRODUCT.id, variant: v1, reason: "sold_out" },
      { id: SALVE_PRODUCT.id, variant: v1.toUpperCase(), reason: "sold_out" },
      { id: 12345, reason: "sold_out" } // non-string id ignored
    ],
    items,
    ctx
  );
  assert.deepStrictEqual(
    deduped.items.map((it) => it.variantLabel),
    [v2]
  );
  const expectedNotice = `Sold out: ${SALVE_PRODUCT.name} (${v1}) was removed from your cart.`;
  assert.strictEqual(deduped.notice, expectedNotice, "Duplicate refusal must emit only one notice");

  // Non-matching refusal returns original array reference and empty notice
  const noMatch = YL_BUY_NOW.dropUnavailableLines([{ id: "nonexistent" }], items, ctx);
  assert.strictEqual(noMatch.items, items);
  assert.strictEqual(noMatch.notice, "");
});

test("lowerQuantities updates only matching variant/qty and guards sh.qty <= 0 or invalid lines", () => {
  const ctx = makeCtx();
  const v1 = SALVE_PRODUCT.variants.options[0].label;
  const v2 = SALVE_PRODUCT.variants.options[1].label;
  const items = [
    { id: SALVE_PRODUCT.id, name: SALVE_PRODUCT.name, variantLabel: v1, qty: 5 },
    { id: SALVE_PRODUCT.id, name: SALVE_PRODUCT.name, variantLabel: v2, qty: 5 },
    { id: BALM_PRODUCT.id, name: BALM_PRODUCT.name, variantLabel: "", qty: 3 }
  ];
  const sent = [
    { id: SALVE_PRODUCT.id, variant: v1, qty: 5 },
    { id: SALVE_PRODUCT.id, variant: v2, qty: 5 },
    { id: BALM_PRODUCT.id, variant: "", qty: 3 }
  ];

  const notice = YL_BUY_NOW.lowerQuantities(
    [
      { line: 0, id: SALVE_PRODUCT.id, qty: 2 }, // valid: lowers v1 from 5 -> 2
      { line: 1, id: SALVE_PRODUCT.id, qty: 0 }, // guard: sh.qty <= 0 ignored
      { line: 1, id: SALVE_PRODUCT.id, qty: -1 }, // guard: negative ignored
      { line: 1, id: SALVE_PRODUCT.id, qty: 5 }, // guard: sh.qty >= ask.qty ignored
      { line: 2, id: "wrong-id", qty: 1 }, // guard: ask.id !== sh.id ignored
      { line: 99, id: BALM_PRODUCT.id, qty: 1 } // guard: missing sent[line] ignored
    ],
    sent,
    items,
    ctx
  );

  assert.strictEqual(items[0].qty, 2, "Matching variant lowered");
  assert.strictEqual(items[1].qty, 5, "Other variant untouched");
  assert.strictEqual(items[2].qty, 3, "Guarded lines untouched");
  assert.strictEqual(ctx.calls.saved, 1);
  assert(
    notice.includes(
      `Only 2 left of ${SALVE_PRODUCT.name} (${v1}), so your cart now has 2 instead of 5.`
    ),
    `Unexpected lowered notice: ${notice}`
  );

  // Guard: no valid updates -> does not call ctx.save() and returns ""
  const ctxNoSave = makeCtx();
  const emptyNotice = YL_BUY_NOW.lowerQuantities(
    [{ line: 0, id: SALVE_PRODUCT.id, qty: 0 }],
    sent,
    items,
    ctxNoSave
  );
  assert.strictEqual(emptyNotice, "");
  assert.strictEqual(ctxNoSave.calls.saved, 0);
});

// =========================================================================
// Runner
// =========================================================================

(async () => {
  for (const { name, fn } of queue) {
    try {
      await fn();
      passed++;
    } catch (err) {
      failed++;
      console.error(`  FAIL: ${name}`);
      console.error(`    ${err && err.stack ? err.stack : err}`);
    }
  }
  console.log(`buy-now.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
