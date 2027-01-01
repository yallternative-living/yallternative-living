#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Dedicated Node-only unit suite for assets/js/promo-banner.js
 * (including promoCopy(), promoGiftCardPurchaseNotice(), promoSectionHTML(),
 * and bindPromoControls()) and promoCtx() subtotal parity in assets/js/cart.js
 * using static fixtures from scripts/fixtures/catalog/ and a happy-dom harness.
 *
 * Covers:
 *   1. buildBannerModel() gift-wrap subtotal parity, pending minimum, gift card,
 *      disabled promo flag, and legacy fallback without promoGoodsSubtotal()
 *   2. checkAndApply() gift-wrap discount notice parity, minimum staging, and
 *      empty-cart / gift-card staging
 *   3. resolvePdpPromo() local minimum fast path rawData preservation across
 *      showPdpConfirm() and sync() (including locale switches)
 *   4. promoCopy() guard against missing, zero, or non-finite minimumAmountCents
 *   5. resolvePdpPromo() clearing globally dead appliedPromo codes invokes
 *      ctx.render() once so the cart drawer updates alongside the banner
 *   6. End-to-end promoCtx() subtotal parity between cart.js, cart-drawer.js,
 *      and promo-banner.js when gift wrap is toggled on and off
 *
 * Run: node scripts/promo-banner.test.js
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

const sixteenDollarProduct = fixtureProducts.products.find((p) => p.price === 16);
const giftCardProduct = fixtureProducts.products.find((p) => p.id === "yallternative-gift-card");
const giftWrapPrice = fixtureProducts.shop?.giftWrap?.price ?? 5;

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
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function defaultTr(key, vars, fallback) {
  if (typeof vars === "string" && fallback === undefined) return vars;
  return fallback !== undefined ? fallback : key;
}

function promoDiscountFor(promo, goodsDollars) {
  if (!promo) return 0;
  var goodsCents = Math.max(0, Math.round((Number(goodsDollars) || 0) * 100));
  if (goodsCents <= 0) return 0;
  var minCents = Math.max(0, Math.round(Number(promo.minimumAmountCents) || 0));
  if (minCents > 0 && goodsCents < minCents) return 0;
  var offCents = 0;
  if (Number(promo.percentOff) > 0) {
    offCents = Math.round((goodsCents * Number(promo.percentOff)) / 100);
  } else if (Number(promo.amountOffCents) > 0) {
    offCents = Math.round(Number(promo.amountOffCents));
  }
  return Math.min(goodsCents, Math.max(0, offCents)) / 100;
}

function isFatalPromoReason(reason) {
  return (
    reason === "expired" ||
    reason === "unknown" ||
    reason === "disabled" ||
    reason === "malformed" ||
    reason === "not_applicable" ||
    reason === "gift_card" ||
    reason === "rejected"
  );
}

async function setupDomEnvironment() {
  const { Window } = await import("happy-dom");
  const win = new Window({
    url: "https://yallternativeliving.com/products/porch-sweep-spray.html"
  });
  const doc = win.document;
  doc.body.innerHTML =
    '<header><button type="button" class="cart-toggle">Cart <span class="cart-count"></span></button></header>' +
    '<main id="main-content"><div class="pdp-actions">' +
    '<button type="button" id="pdpAddToCart" class="yl-add-item">Add to Cart</button>' +
    '<button type="button" id="pdpBuyNow">Buy Now</button>' +
    "</div></main>";

  global.window = win;
  global.document = doc;
  global.HTMLElement = win.HTMLElement;
  global.Element = win.Element;
  global.Node = win.Node;
  global.Event = win.Event;
  global.KeyboardEvent = win.KeyboardEvent;
  global.MouseEvent = win.MouseEvent;
  global.CustomEvent = win.CustomEvent;
  global.MutationObserver = win.MutationObserver;
  global.localStorage = win.localStorage;
  global.sessionStorage = win.sessionStorage;

  win.YL_PRODUCTS = fixtureProducts;
  win.YL_CONTENT = {
    site: Object.assign({}, fixtureContent.site, {
      enablePromoCodes: true,
      shippingFlat: fixtureCatalogConfig.shop?.shippingFlat ?? 10,
      freeShippingThreshold: fixtureCatalogConfig.shop?.freeShippingThreshold ?? 40
    })
  };

  const utilsPath = require.resolve("../assets/js/storefront-utils.js");
  const a11yPath = require.resolve("../assets/js/modules/a11y-focus-live.js");
  const drawerPath = require.resolve("../assets/js/cart-drawer.js");
  const promoPath = require.resolve("../assets/js/promo-banner.js");
  for (const p of [utilsPath, a11yPath, drawerPath, promoPath]) {
    delete require.cache[p];
  }

  win.YL_UTILS = require(utilsPath);
  win.YL_A11y = require(a11yPath);
  const cartDrawer = require(drawerPath);
  const promoBanner = require(promoPath);
  win.YL_CART_DRAWER = cartDrawer;
  win.YL_PROMO_BANNER = promoBanner;

  return { win, doc, cartDrawer, promoBanner };
}

function makeMockCtx(cartDrawer, overrides = {}) {
  let pendingCode = overrides.initialPending || "";
  const state = Object.assign(
    {
      items: [
        {
          id: sixteenDollarProduct.id,
          name: sixteenDollarProduct.name,
          price: sixteenDollarProduct.price,
          qty: 1
        }
      ],
      isGiftOrder: false,
      giftWrap: false,
      appliedPromo: null,
      promoOpen: false,
      promoError: "",
      promoDraft: "",
      optionsOpen: null
    },
    overrides.state || {}
  );

  const calls = {
    render: 0,
    save: 0,
    clearSig: 0,
    announce: [],
    showNotice: [],
    track: [],
    checkPromoCode: []
  };

  const itemSubtotal = (items) =>
    Math.round(
      (items || []).reduce((sum, it) => sum + (Number(it.price) || 0) * (Number(it.qty) || 1), 0) *
        100
    ) / 100;

  const ctx = {
    state,
    siteConf: () => ({ enablePromoCodes: true }),
    subtotal: itemSubtotal,
    promoGoodsSubtotal: () => {
      const sub = itemSubtotal(state.items);
      const hasPhysical = (state.items || []).some((it) => it.id !== "yallternative-gift-card");
      const wrap = hasPhysical && state.isGiftOrder && state.giftWrap ? giftWrapPrice : 0;
      return (Math.round(sub * 100) + Math.round(wrap * 100)) / 100;
    },
    tr: defaultTr,
    save: () => {
      calls.save++;
    },
    render: () => {
      calls.render++;
    },
    showNotice: (msg, spec) => {
      calls.showNotice.push({ msg, spec });
    },
    announce: (msg) => {
      calls.announce.push(msg);
    },
    track: (ev, props) => {
      calls.track.push({ ev, props });
    },
    removePromo: () => {
      state.appliedPromo = null;
      pendingCode = "";
    },
    pendingPromo: function (val) {
      if (arguments.length) pendingCode = val || "";
      return pendingCode;
    },
    normalizePromoCode: (raw) =>
      typeof raw === "string" ? raw.replace(/\s+/g, "").toUpperCase() : "",
    normalizeAppliedPromo: (d) =>
      d && d.valid
        ? {
            code: d.code,
            percentOff: d.percentOff || 0,
            amountOffCents: d.amountOffCents || 0,
            minimumAmountCents: d.minimumAmountCents || 0
          }
        : null,
    checkPromoCode: (code, items) => {
      calls.checkPromoCode.push({ code, items });
      return Promise.resolve({ valid: false, reason: "unknown" });
    },
    applyPromoCode: (verdict) => {
      if (!verdict || !verdict.valid) return false;
      pendingCode = "";
      state.appliedPromo = {
        code: verdict.code,
        percentOff: verdict.percentOff || 0,
        amountOffCents: verdict.amountOffCents || 0,
        minimumAmountCents: verdict.minimumAmountCents || 0
      };
      return true;
    },
    promoDiscountFor,
    promoReasonClass: (r) => r || "unknown",
    isFatalPromoReason,
    clearSig: () => {
      calls.clearSig++;
    },
    calls
  };

  return Object.assign(ctx, overrides.methods || {});
}

async function testBuildBannerModel(env) {
  console.log("\n1. buildBannerModel() gift-wrap subtotal parity & states");
  const { promoBanner, cartDrawer } = env;
  promoBanner.resetPending();

  // $16 item + $5 gift wrap + $20-minimum 10%-off promo -> $2.10 off (applied)
  const ctxPctWrap = makeMockCtx(cartDrawer, {
    state: {
      isGiftOrder: true,
      giftWrap: true,
      appliedPromo: { code: "SAVE10", percentOff: 10, minimumAmountCents: 2000 }
    }
  });
  const modelPctWrap = promoBanner.buildBannerModel(ctxPctWrap);
  eq(modelPctWrap.state, "applied", "10% off with $16 item + $5 gift wrap is applied");
  eq(
    modelPctWrap.text,
    "Applied ($2.10 off).",
    "10% off discount is computed on $21 goods subtotal ($2.10, not $1.60)"
  );

  // $16 item + $5 gift wrap + $20-minimum $5-off promo -> $5.00 off (applied)
  const ctxFixedWrap = makeMockCtx(cartDrawer, {
    state: {
      isGiftOrder: true,
      giftWrap: true,
      appliedPromo: { code: "FIVEOFF", amountOffCents: 500, minimumAmountCents: 2000 }
    }
  });
  const modelFixedWrap = promoBanner.buildBannerModel(ctxFixedWrap);
  eq(modelFixedWrap.state, "applied", "$5 off with $16 item + $5 gift wrap is applied");
  eq(modelFixedWrap.text, "Applied ($5 off).", "$5 off banner shows $5 off");

  // $16 item WITHOUT gift wrap + $20-minimum promo -> $4 shortfall
  const ctxNoWrap = makeMockCtx(cartDrawer, {
    state: {
      isGiftOrder: false,
      giftWrap: false,
      appliedPromo: { code: "SAVE10", percentOff: 10, minimumAmountCents: 2000 }
    }
  });
  const modelNoWrap = promoBanner.buildBannerModel(ctxNoWrap);
  eq(modelNoWrap.state, "minimum", "$16 item without gift wrap shows minimum shortfall");
  eq(modelNoWrap.text, "Add $4 more ($20 minimum) to apply.", "shortfall without gift wrap is $4");

  // Staged pending promo with $20 min + $16 item + $5 gift wrap -> shortfall 0
  promoBanner.pendingMin(2000);
  const ctxPendingWrap = makeMockCtx(cartDrawer, {
    initialPending: "SAVE20",
    state: { isGiftOrder: true, giftWrap: true }
  });
  const modelPendingWrap = promoBanner.buildBannerModel(ctxPendingWrap);
  eq(modelPendingWrap.state, "minimum", "staged promo with gift wrap builds minimum model");
  eq(
    modelPendingWrap.text,
    "Saved ($20 minimum) — applies automatically.",
    "staged promo with $21 goods subtotal has $0 shortfall"
  );
  promoBanner.resetPending();

  // Gift card in cart -> gift-card state
  const ctxGC = makeMockCtx(cartDrawer, {
    state: {
      items: [{ id: giftCardProduct.id, name: giftCardProduct.name, price: 25, qty: 1 }],
      appliedPromo: { code: "SAVE10", percentOff: 10 }
    }
  });
  eq(
    promoBanner.buildBannerModel(ctxGC).state,
    "gift-card",
    "gift card in cart reports gift-card banner state"
  );

  // Disabled promos -> null
  const ctxDisabled = makeMockCtx(cartDrawer, {
    state: { appliedPromo: { code: "SAVE10", percentOff: 10 } },
    methods: { siteConf: () => ({ enablePromoCodes: false }) }
  });
  eq(promoBanner.buildBannerModel(ctxDisabled), null, "disabled promos returns null");

  // Legacy ctx without promoGoodsSubtotal falls back to ctx.subtotal(s.items)
  const ctxLegacy = makeMockCtx(cartDrawer, {
    state: { appliedPromo: { code: "SAVE10", percentOff: 10 } }
  });
  delete ctxLegacy.promoGoodsSubtotal;
  eq(
    promoBanner.buildBannerModel(ctxLegacy).text,
    "Applied ($1.60 off).",
    "legacy ctx without promoGoodsSubtotal falls back to item subtotal"
  );
}

async function testCheckAndApply(env) {
  console.log("\n2. checkAndApply() gift-wrap discount notice parity & staging");
  const { promoBanner, cartDrawer } = env;
  promoBanner.resetPending();

  // 10% off with $16 item + $5 gift wrap -> $2.10 off notice
  const ctxPct = makeMockCtx(cartDrawer, {
    state: { isGiftOrder: true, giftWrap: true },
    methods: {
      checkPromoCode: () =>
        Promise.resolve({
          valid: true,
          code: "SAVE10",
          percentOff: 10,
          minimumAmountCents: 2000
        })
    }
  });
  const appliedPct = await promoBanner.checkAndApply("save10", true, ctxPct);
  eq(appliedPct, true, "checkAndApply returns true on valid 10% promo with gift wrap");
  eq(
    ctxPct.calls.showNotice[0].msg,
    "Promo code SAVE10 applied ($2.10 off)",
    "checkAndApply notice uses $21 goods subtotal ($2.10 off, not $1.60 off)"
  );

  // $5 off with $16 item + $5 gift wrap + $20 min -> $5.00 off notice
  const ctxFixed = makeMockCtx(cartDrawer, {
    state: { isGiftOrder: true, giftWrap: true },
    methods: {
      checkPromoCode: () =>
        Promise.resolve({
          valid: true,
          code: "FIVEOFF",
          amountOffCents: 500,
          minimumAmountCents: 2000
        })
    }
  });
  const appliedFixed = await promoBanner.checkAndApply("FIVEOFF", true, ctxFixed);
  eq(appliedFixed, true, "checkAndApply returns true on valid $5-off promo with gift wrap");
  eq(
    ctxFixed.calls.showNotice[0].msg,
    "Promo code FIVEOFF applied ($5 off)",
    "checkAndApply notice shows $5 off when gift wrap meets minimum"
  );

  // minimum_not_met -> stages code + stores pendingMin + renders + announces
  const ctxMin = makeMockCtx(cartDrawer, {
    methods: {
      checkPromoCode: () =>
        Promise.resolve({
          valid: false,
          reason: "minimum_not_met",
          minimumAmountCents: 2000
        })
    }
  });
  const appliedMin = await promoBanner.checkAndApply("MIN20", true, ctxMin);
  eq(appliedMin, false, "checkAndApply returns false on minimum_not_met");
  eq(ctxMin.pendingPromo(), "MIN20", "minimum_not_met stages pending promo code");
  eq(promoBanner.pendingMin(), 2000, "minimum_not_met records pendingMin(2000)");
  eq(ctxMin.calls.render, 1, "minimum_not_met calls ctx.render()");
  eq(
    ctxMin.calls.announce[0],
    "This code needs a subtotal of at least $20.",
    "minimum_not_met announces formatted minimum"
  );
  promoBanner.resetPending();

  // Empty cart -> stages without calling checkPromoCode
  const ctxEmpty = makeMockCtx(cartDrawer, { state: { items: [] } });
  const appliedEmpty = await promoBanner.checkAndApply("WELCOME10", true, ctxEmpty);
  eq(appliedEmpty, false, "checkAndApply returns false when cart is empty");
  eq(ctxEmpty.pendingPromo(), "WELCOME10", "empty cart stages pending promo");
  eq(ctxEmpty.calls.checkPromoCode.length, 0, "empty cart skips checkPromoCode()");
}

async function testLocalMinFastPathAndSync(env) {
  console.log("\n3. resolvePdpPromo() local minimum fast path + showPdpConfirm() + sync()");
  const { doc, promoBanner, cartDrawer } = env;
  promoBanner.resetPending();

  const buyNowBtn = doc.getElementById("pdpBuyNow");
  const pdpItem = {
    id: sixteenDollarProduct.id,
    price: sixteenDollarProduct.price,
    variantDelta: 0,
    qty: 1
  };

  // Staged promo with $20 minimum on $16 item
  promoBanner.pendingMin(2000);
  const ctxStaged = makeMockCtx(cartDrawer, { initialPending: "SAVE20" });
  const resStaged = await promoBanner.resolvePdpPromo(pdpItem, ctxStaged);
  eq(
    ctxStaged.calls.checkPromoCode.length,
    0,
    "local minimum fast path skips /api/promo-preview network call"
  );
  eq(resStaged.reason, "minimum_not_met", "local fast path returns minimum_not_met reason");
  eq(
    resStaged.rawData,
    { minimumAmountCents: 2000 },
    "local fast path includes rawData.minimumAmountCents"
  );
  eq(resStaged.requiresConfirmation, true, "local fast path requires confirmation");
  eq(
    resStaged.notice,
    "This code needs a subtotal of at least $20.",
    "local fast path notice formats $20 minimum"
  );

  // Mount confirmation via showPdpConfirm() and re-render via sync()
  const wrap = promoBanner.showPdpConfirm(buyNowBtn, resStaged, { ctx: ctxStaged });
  assert(Boolean(wrap), "showPdpConfirm() mounts confirmation note");
  const msgEl = wrap.querySelector(".yl-buy-now-promo-msg");
  eq(
    msgEl.textContent,
    "This code needs a subtotal of at least $20.",
    "initial .yl-buy-now-promo-msg displays formatted $20 minimum"
  );

  promoBanner.sync(ctxStaged);
  eq(
    msgEl.textContent,
    "This code needs a subtotal of at least $20.",
    "sync() preserves formatted $20 minimum in .yl-buy-now-promo-msg"
  );

  // Simulate locale switch to Spanish and call sync()
  const ctxSpanish = Object.assign({}, ctxStaged, {
    tr: (key, vars, fallback) => {
      if (key === "tpl.promoMinimum" && vars && vars.amount) {
        return "Este código requiere un subtotal mínimo de " + vars.amount + ".";
      }
      return defaultTr(key, vars, fallback);
    }
  });
  promoBanner.sync(ctxSpanish);
  eq(
    msgEl.textContent,
    "Este código requiere un subtotal mínimo de $20.",
    "sync() after locale switch preserves formatted $20 minimum in Spanish"
  );
  promoBanner.clearPdpConfirm(false);
  promoBanner.resetPending();

  // Applied promo with $20 minimum on $16 item
  const ctxApplied = makeMockCtx(cartDrawer, {
    state: { appliedPromo: { code: "VIP20", percentOff: 15, minimumAmountCents: 2000 } }
  });
  const resApplied = await promoBanner.resolvePdpPromo(pdpItem, ctxApplied);
  eq(
    resApplied.rawData,
    { minimumAmountCents: 2000 },
    "applied promo local fast path includes rawData.minimumAmountCents"
  );
  const wrapApplied = promoBanner.showPdpConfirm(buyNowBtn, resApplied, { ctx: ctxApplied });
  promoBanner.sync(ctxApplied);
  eq(
    wrapApplied.querySelector(".yl-buy-now-promo-msg").textContent,
    "This code needs a subtotal of at least $20.",
    "applied promo confirmation retains $20 after sync()"
  );
  promoBanner.clearPdpConfirm(false);
}

async function testPromoCopyMinimumGuard(env) {
  console.log("\n4. promo-banner.js promoCopy() guard for missing/zero minimumAmountCents");
  const { promoBanner, cartDrawer } = env;

  eq(
    typeof cartDrawer.promoCopy,
    "undefined",
    "cart-drawer.js no longer exports promoCopy eagerly"
  );
  eq(
    typeof cartDrawer.promoGiftCardPurchaseNotice,
    "undefined",
    "cart-drawer.js no longer exports promoGiftCardPurchaseNotice eagerly"
  );
  const promoBannerSrc = fs.readFileSync(
    path.join(ROOT, "assets", "js", "promo-banner.js"),
    "utf8"
  );
  assert(
    !promoBannerSrc.includes("ctx.promoCopy") &&
      !promoBannerSrc.includes("ctx.promoGiftCardPurchaseNotice"),
    "promo-banner.js no longer calls ctx.promoCopy or ctx.promoGiftCardPurchaseNotice"
  );

  eq(
    promoBanner.promoCopy("minimum_not_met", { minimumAmountCents: 2000 }),
    "This code needs a subtotal of at least $20.",
    "promoCopy formats positive minimumAmountCents"
  );

  for (const [label, verdict] of [
    ["null verdict", null],
    ["undefined verdict", undefined],
    ["empty object", {}],
    ["zero minimumAmountCents", { minimumAmountCents: 0 }],
    ["negative minimumAmountCents", { minimumAmountCents: -500 }],
    ["NaN minimumAmountCents", { minimumAmountCents: "not-a-number" }]
  ]) {
    const out = promoBanner.promoCopy("minimum_not_met", verdict);
    assert(
      !out.includes(" .") && !out.includes("at least ."),
      `promoCopy(${label}) never renders a trailing blank space before period`
    );
    eq(
      out,
      "That code couldn't be applied to this order.",
      `promoCopy(${label}) falls back to generic rejected copy`
    );
  }

  eq(
    promoBanner.promoCopy("minimum_not_met", { error: "Minimum order total not reached." }),
    "Minimum order total not reached.",
    "promoCopy preserves explicit verdict.error fallback when minimumAmountCents is absent"
  );
}

async function testResolvePdpPromoDeadClearRenders(env) {
  console.log("\n5. resolvePdpPromo() clearing globally dead appliedPromo calls ctx.render()");
  const { promoBanner, cartDrawer } = env;

  const pdpItem = {
    id: sixteenDollarProduct.id,
    price: sixteenDollarProduct.price,
    variantDelta: 0,
    qty: 1
  };

  for (const reason of ["expired", "unknown", "disabled", "malformed"]) {
    promoBanner.resetPending();
    const ctx = makeMockCtx(cartDrawer, {
      state: { appliedPromo: { code: "DEAD10", percentOff: 10 } },
      methods: {
        checkPromoCode: () => Promise.resolve({ valid: false, reason })
      }
    });
    const res = await promoBanner.resolvePdpPromo(pdpItem, ctx);
    eq(ctx.state.appliedPromo, null, `reason="${reason}" clears state.appliedPromo`);
    eq(ctx.calls.clearSig, 1, `reason="${reason}" calls ctx.clearSig() once`);
    eq(ctx.calls.save, 1, `reason="${reason}" calls ctx.save() once`);
    eq(ctx.calls.render, 1, `reason="${reason}" calls ctx.render() once`);
    eq(res.requiresConfirmation, true, `reason="${reason}" returns requiresConfirmation=true`);
    eq(res.reason, reason, `reason="${reason}" preserves reason on result`);
  }

  // Non-global-dead fatal reason (not_applicable) preserves appliedPromo and does not call render()
  promoBanner.resetPending();
  const ctxItemScoped = makeMockCtx(cartDrawer, {
    state: { appliedPromo: { code: "SALVEONLY", percentOff: 10 } },
    methods: {
      checkPromoCode: () => Promise.resolve({ valid: false, reason: "not_applicable" })
    }
  });
  const resItemScoped = await promoBanner.resolvePdpPromo(pdpItem, ctxItemScoped);
  eq(
    ctxItemScoped.state.appliedPromo.code,
    "SALVEONLY",
    "item-scoped not_applicable preserves cart appliedPromo"
  );
  eq(ctxItemScoped.calls.render, 0, "item-scoped not_applicable does not call ctx.render()");
  eq(resItemScoped.requiresConfirmation, true, "item-scoped not_applicable requires confirmation");
}

async function testPromoCtxEndToEndParity() {
  console.log(
    "\n6. End-to-end promoCtx() subtotal parity (cart.js + cart-drawer.js + promo-banner.js)"
  );
  const env = await setupDomEnvironment();
  const { win, doc, promoBanner } = env;
  promoBanner.resetPending();

  const checkoutPath = require.resolve("../assets/js/cart-checkout.js");
  delete require.cache[checkoutPath];
  win.YL_CART_CHECKOUT = require(checkoutPath);

  // Mock fetch for /api/promo-preview returning a valid 10% off ($20 min) verdict
  const origFetch = global.fetch;
  win.fetch = async (url) => {
    if (String(url).includes("/api/promo-preview")) {
      const body = {
        valid: true,
        code: "SAVE10",
        kind: "percent",
        percentOff: 10,
        minimumAmountCents: 2000
      };
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body)
      };
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
  };
  global.fetch = win.fetch;

  const cartPath = require.resolve("../assets/js/cart.js");
  delete require.cache[cartPath];
  require(cartPath);

  try {
    await flushMicrotasks();
    assert(Boolean(win.YLCart), "YLCart initialized in happy-dom");

    // Add $16 item and open drawer to enable gift order + $5 gift wrap
    win.YLCart.add({
      id: sixteenDollarProduct.id,
      name: sixteenDollarProduct.name,
      price: sixteenDollarProduct.price,
      qty: 1
    });
    win.YLCart.open();
    await flushMicrotasks();

    const giftOrderToggle = doc.querySelector("#yl-cart-giftorder-checkbox");
    assert(Boolean(giftOrderToggle), "gift order checkbox exists in cart drawer");
    giftOrderToggle.checked = true;
    giftOrderToggle.dispatchEvent(new win.Event("change", { bubbles: true }));
    await flushMicrotasks();

    const wrapToggleOn = doc.querySelector("#yl-cart-giftwrap-checkbox");
    assert(Boolean(wrapToggleOn), "gift wrap checkbox exists in cart drawer");
    wrapToggleOn.checked = true;
    wrapToggleOn.dispatchEvent(new win.Event("change", { bubbles: true }));
    await flushMicrotasks();

    const applied = await win.YLCart.checkAndApplyPromoCode("SAVE10", true);
    await flushMicrotasks();
    eq(applied, true, "YLCart.checkAndApplyPromoCode applies SAVE10 with gift wrap enabled");

    const bannerEl = doc.getElementById(promoBanner.BANNER_ID);
    assert(Boolean(bannerEl), "promo banner element is rendered in DOM");
    eq(
      bannerEl.getAttribute("data-state"),
      "applied",
      "promo banner data-state is 'applied' when $16 item + $5 gift wrap meets $20 minimum"
    );
    const bannerText = bannerEl.querySelector(".yl-promo-banner-text")?.textContent || "";
    eq(
      bannerText,
      "Applied ($2.10 off).",
      "promo banner displays $2.10 off matching cartTotals() goodsCents"
    );

    const drawerHtml = doc.getElementById("yl-cart-drawer")?.innerHTML || "";
    assert(
      drawerHtml.includes("-$2.10"),
      "cart drawer displays -$2.10 promo discount matching promo banner"
    );

    // Uncheck gift wrap in the drawer -> subtotal drops to $16 -> banner flips to $4 shortfall
    const wrapToggleOff = doc.querySelector("#yl-cart-giftwrap-checkbox");
    assert(Boolean(wrapToggleOff), "gift wrap checkbox remains in cart drawer after promo apply");
    wrapToggleOff.checked = false;
    wrapToggleOff.dispatchEvent(new win.Event("change", { bubbles: true }));
    await flushMicrotasks();

    const bannerAfterUnwrap = doc.getElementById(promoBanner.BANNER_ID);
    eq(
      bannerAfterUnwrap.getAttribute("data-state"),
      "minimum",
      "turning off gift wrap flips promo banner to 'minimum' state"
    );
    eq(
      bannerAfterUnwrap.querySelector(".yl-promo-banner-text")?.textContent || "",
      "Add $4 more ($20 minimum) to apply.",
      "turning off gift wrap shows $4 shortfall on $16 item"
    );
  } finally {
    global.fetch = origFetch;
  }
}

async function main() {
  assert(
    Boolean(sixteenDollarProduct),
    "static fixture includes a $16 product (porch-sweep-spray)"
  );
  eq(giftWrapPrice, 5, "static fixture giftWrap price is $5");

  const env = await setupDomEnvironment();
  await testBuildBannerModel(env);
  await testCheckAndApply(env);
  await testLocalMinFastPathAndSync(env);
  await testPromoCopyMinimumGuard(env);
  await testResolvePdpPromoDeadClearRenders(env);
  await testPromoCtxEndToEndParity();

  console.log(`\npromo-banner.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
