#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Node-only happy-dom unit suite for the four lazy Phase 3
 * storefront modules using static fixtures from scripts/fixtures/catalog/:
 *   1. assets/js/pdp-subscribe.js (YL_PDP_SUBSCRIBE)
 *   2. assets/js/orders-subscriptions.js (YL_ORDERS_SUBSCRIPTIONS)
 *   3. assets/js/pdp-qa.js (YL_PDP_QA)
 *   4. assets/js/quiz-email.js (YL_QUIZ_EMAIL)
 *
 * Run: node scripts/phase3-storefront-modules.test.js
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const FIXTURE_DIR = path.join(ROOT, "scripts", "fixtures", "catalog");
const fixtureProducts = JSON.parse(
  fs.readFileSync(path.join(FIXTURE_DIR, "products.json"), "utf8")
);
const fixtureQuiz = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, "quiz.json"), "utf8"));

const SUB_CATS = new Set(["salves", "soaks", "body", "ritual"]);
const FIXTURE_SUB_PRODUCT = (fixtureProducts.products || []).find(
  (p) =>
    p &&
    p.id !== "yallternative-gift-card" &&
    p.inStock !== false &&
    SUB_CATS.has(String(p.category || "").toLowerCase()) &&
    Array.isArray(p.variants?.options) &&
    p.variants.options.length >= 2
);
if (!FIXTURE_SUB_PRODUCT) {
  throw new Error("Fixture catalog must include an in-stock subscribable multi-variant product");
}
const FIXTURE_SIMPLE_PRODUCT = (fixtureProducts.products || []).find(
  (p) => p && p.id !== "yallternative-gift-card" && (!p.variants || !p.variants.options?.length)
);
if (!FIXTURE_SIMPLE_PRODUCT) {
  throw new Error("Fixture catalog must include a single-variant product");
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

function calcDiscountedPrice(base, delta, discountPct) {
  const cents = Math.max(
    50,
    Math.round(Math.max(0, (Number(base) + Number(delta)) * 100) * (1 - discountPct / 100))
  );
  return "$" + (cents / 100).toFixed(2).replace(/\.00$/, "");
}

async function createDomEnv() {
  const { Window } = await import("happy-dom");
  const win = new Window({ url: "https://yallternativeliving.com/shop.html" });
  const doc = win.document;

  global.window = win;
  global.document = doc;
  global.HTMLElement = win.HTMLElement;
  global.Element = win.Element;
  global.Node = win.Node;
  global.Event = win.Event;
  global.MouseEvent = win.MouseEvent;
  global.CustomEvent = win.CustomEvent;

  const navCalls = [];
  Object.defineProperty(win, "location", {
    configurable: true,
    value: {
      href: "https://yallternativeliving.com/shop.html",
      assign: (url) => navCalls.push(String(url))
    }
  });

  const utilsPath = require.resolve("../assets/js/storefront-utils.js");
  const subPath = require.resolve("../assets/js/pdp-subscribe.js");
  const ordersSubPath = require.resolve("../assets/js/orders-subscriptions.js");
  const qaPath = require.resolve("../assets/js/pdp-qa.js");
  const quizEmailPath = require.resolve("../assets/js/quiz-email.js");
  for (const p of [utilsPath, subPath, ordersSubPath, qaPath, quizEmailPath]) {
    delete require.cache[p];
  }

  const utils = require(utilsPath);
  win.YL_UTILS = utils;

  return {
    win,
    doc,
    utils,
    navCalls,
    loadModules() {
      return {
        pdpSubscribe: require(subPath),
        ordersSubscriptions: require(ordersSubPath),
        pdpQa: require(qaPath),
        quizEmail: require(quizEmailPath)
      };
    }
  };
}

async function testPdpSubscribe() {
  console.log("\nYL_PDP_SUBSCRIBE");
  const env = await createDomEnv();
  const { win, doc } = env;
  const opt0 = FIXTURE_SUB_PRODUCT.variants.options[0];
  const opt1 = FIXTURE_SUB_PRODUCT.variants.options[1];
  const basePrice = Number(FIXTURE_SUB_PRODUCT.price) || 0;
  const delta0 = Number(opt0.priceDelta) || 0;
  const delta1 = Number(opt1.priceDelta) || 0;

  doc.body.innerHTML =
    `<div class="pdp-details">` +
    `<div class="pdp-actions">` +
    `<button id="pdpAddToCart"` +
    ` data-item-id="${FIXTURE_SUB_PRODUCT.id}"` +
    ` data-item-name="${FIXTURE_SUB_PRODUCT.name}"` +
    ` data-item-price="${basePrice}"` +
    ` data-item-image="/assets/images/test.webp"` +
    ` data-item-url="/products/${FIXTURE_SUB_PRODUCT.id}.html"` +
    ` data-item-custom1-value="Default Size">Add to Cart</button>` +
    `<button id="pdpBuyNow" type="button">Buy Now</button>` +
    `</div>` +
    `<input id="pdpQty" type="number" value="1" />` +
    `<fieldset class="pdp-variant-group">` +
    `<input type="radio" name="pdpVariant" value="${opt0.label}" data-delta="${delta0}" checked />` +
    `<input type="radio" name="pdpVariant" value="${opt1.label}" data-delta="${delta1}" />` +
    `<input type="radio" name="pdpVariant" value="Sold Out Option" data-delta="5" data-sold-out="true" />` +
    `</fieldset>` +
    `<div id="pdpSubscribeBox" data-product-id="${FIXTURE_SUB_PRODUCT.id}" data-discount="10">` +
    `<div class="pdp-subscribe-card is-active" data-mode="once">` +
    `<input type="radio" name="pdpPurchaseMode" value="once" checked />` +
    `<span id="pdpOneTimePrice"></span>` +
    `</div>` +
    `<div class="pdp-subscribe-card" data-mode="subscribe">` +
    `<input type="radio" name="pdpPurchaseMode" value="subscribe" />` +
    `<span id="pdpSubscribePrice"></span>` +
    `<div id="pdpSubscribeControls" hidden>` +
    `<select id="pdpSubscribeInterval">` +
    `<option value="every-30-days">Every 30 days</option>` +
    `<option value="every-60-days">Every 60 days</option>` +
    `</select>` +
    `<p id="pdpSubscribeReassurance">Skip, pause, or cancel anytime from your order link.</p>` +
    `<p id="pdpSubscribeStatus" hidden></p>` +
    `</div></div></div>` +
    `</div>` +
    `<div id="pdpStickyBar">` +
    `<p class="pdp-sticky-price"></p>` +
    `<button type="button" class="pdp-sticky-add-btn yl-add-item">Add to Cart</button>` +
    `</div>` +
    `<fieldset class="pdp-variant-group bundle-variant-group">` +
    `<input type="radio" name="bundleVar" value="Bundle Trap" data-delta="99" checked />` +
    `</fieldset>` +
    `<fieldset class="pdp-variant-group pdp-ritual-variant-group">` +
    `<input type="radio" name="ritualVar" value="Ritual Trap" data-delta="77" checked />` +
    `</fieldset>`;

  const { pdpSubscribe } = env.loadModules();
  const box = doc.getElementById("pdpSubscribeBox");
  const controls = doc.getElementById("pdpSubscribeControls");
  const oneTimePriceEl = doc.getElementById("pdpOneTimePrice");
  const priceEl = doc.getElementById("pdpSubscribePrice");
  const addBtn = doc.getElementById("pdpAddToCart");
  const buyBtn = doc.getElementById("pdpBuyNow");
  const stickyBtn = doc.querySelector("#pdpStickyBar .pdp-sticky-add-btn");
  const stickyPriceEl = doc.querySelector("#pdpStickyBar .pdp-sticky-price");
  const qtyEl = doc.getElementById("pdpQty");
  const intervalSel = doc.getElementById("pdpSubscribeInterval");
  const varRadios = doc.querySelectorAll(
    '.pdp-details .pdp-variant-group:not(.bundle-variant-group):not(.pdp-ritual-variant-group) input[type="radio"]'
  );
  const bundleTrapRadio = doc.querySelector('.bundle-variant-group input[type="radio"]');
  const ritualTrapRadio = doc.querySelector('.pdp-ritual-variant-group input[type="radio"]');
  const modeRadios = box.querySelectorAll('input[name="pdpPurchaseMode"]');
  const onceCard = box.querySelector('.pdp-subscribe-card[data-mode="once"]');
  const subCard = box.querySelector('.pdp-subscribe-card[data-mode="subscribe"]');

  // Safe null guard + idempotent init + single CSS link
  pdpSubscribe.init(null);
  pdpSubscribe.init(box);
  pdpSubscribe.init(box);
  eq(
    doc.querySelectorAll('link[href*="pdp-subscribe.css"]').length,
    1,
    "injects pdp-subscribe.css stylesheet exactly once"
  );
  check("starts with subscribe controls hidden in one-time mode", controls.hidden === true);
  check("marks one-time card active initially", onceCard.classList.contains("is-active"));
  check("keeps Buy Now visible in one-time mode", buyBtn.hidden === false);
  check(
    "starts without data-item-subscribe on primary or sticky CTA",
    !addBtn.hasAttribute("data-item-subscribe") && !stickyBtn.hasAttribute("data-item-subscribe")
  );
  eq(
    oneTimePriceEl.textContent,
    "$" + (basePrice + delta0).toFixed(2).replace(/\.00$/, ""),
    "computes initial regular one-time price"
  );
  eq(
    priceEl.textContent,
    calcDiscountedPrice(basePrice, delta0, 10),
    "computes initial 10% discounted unit price"
  );
  eq(
    stickyPriceEl.textContent,
    "$" + (basePrice + delta0).toFixed(2).replace(/\.00$/, ""),
    "shows regular unit price in sticky bar during one-time mode"
  );

  // Switch to subscribe mode (uncheck sibling radio to mirror native radio-group behavior)
  modeRadios[0].checked = false;
  modeRadios[1].checked = true;
  modeRadios[1].dispatchEvent(new win.Event("change"));
  check("shows controls when switching to subscribe mode", controls.hidden === false);
  check(
    "activates subscribe card and deactivates one-time card",
    subCard.classList.contains("is-active") && !onceCard.classList.contains("is-active")
  );
  check("hides #pdpBuyNow in subscribe mode", buyBtn.hidden === true);
  eq(
    addBtn.getAttribute("data-item-subscribe"),
    "true",
    "sets data-item-subscribe on #pdpAddToCart"
  );
  eq(
    addBtn.getAttribute("data-item-subscribe-interval"),
    "every-30-days",
    "sets initial data-item-subscribe-interval on #pdpAddToCart"
  );
  eq(
    addBtn.textContent,
    "Add Subscription to Cart",
    "updates #pdpAddToCart label in subscribe mode"
  );
  eq(
    stickyBtn.getAttribute("data-item-subscribe"),
    "true",
    "sets data-item-subscribe on sticky CTA"
  );
  eq(
    stickyBtn.getAttribute("data-item-subscribe-interval"),
    "every-30-days",
    "sets initial data-item-subscribe-interval on sticky CTA"
  );
  eq(stickyBtn.textContent, "Subscribe", "updates sticky CTA label in subscribe mode");
  eq(
    stickyPriceEl.textContent,
    calcDiscountedPrice(basePrice, delta0, 10) + " · Every 30 days",
    "updates sticky price with discounted price and cadence"
  );

  // Switch variant recalculates price and sticky price
  varRadios[0].checked = false;
  varRadios[1].checked = true;
  varRadios[1].dispatchEvent(new win.Event("change", { bubbles: true }));
  eq(
    priceEl.textContent,
    calcDiscountedPrice(basePrice, delta1, 10),
    "recalculates discounted price on variant radio change"
  );
  eq(
    stickyPriceEl.textContent,
    calcDiscountedPrice(basePrice, delta1, 10) + " · Every 30 days",
    "recalculates sticky bar price on variant radio change"
  );

  // Scoped selector ignores bundle-variant-group and pdp-ritual-variant-group radios
  bundleTrapRadio.dispatchEvent(new win.Event("change", { bubbles: true }));
  ritualTrapRadio.dispatchEvent(new win.Event("change", { bubbles: true }));
  eq(
    priceEl.textContent,
    calcDiscountedPrice(basePrice, delta1, 10),
    "ignores bundle-variant-group and pdp-ritual-variant-group radio changes"
  );

  // Cadence change syncs data-item-subscribe-interval and sticky price label
  qtyEl.value = "2";
  qtyEl.dispatchEvent(new win.Event("change", { bubbles: true }));
  intervalSel.value = "every-60-days";
  intervalSel.dispatchEvent(new win.Event("change"));
  eq(
    addBtn.getAttribute("data-item-subscribe-interval"),
    "every-60-days",
    "syncs cadence change to #pdpAddToCart"
  );
  eq(
    stickyBtn.getAttribute("data-item-subscribe-interval"),
    "every-60-days",
    "syncs cadence change to sticky CTA"
  );
  eq(
    stickyPriceEl.textContent,
    calcDiscountedPrice(basePrice, delta1, 10) + " · Every 60 days",
    "syncs cadence change to sticky price label"
  );

  // Selecting a sold-out PDP variant hides #pdpSubscribeBox and strips subscription attributes
  varRadios[1].checked = false;
  varRadios[2].checked = true;
  varRadios[2].dispatchEvent(new win.Event("change", { bubbles: true }));
  check("hides #pdpSubscribeBox when selected variant is data-sold-out=true", box.hidden === true);
  check(
    "strips subscription attributes when variant is sold out",
    !addBtn.hasAttribute("data-item-subscribe") && !stickyBtn.hasAttribute("data-item-subscribe")
  );
  // Restoring in-stock variant un-hides #pdpSubscribeBox and re-applies subscribe attrs
  varRadios[2].checked = false;
  varRadios[1].checked = true;
  varRadios[1].dispatchEvent(new win.Event("change", { bubbles: true }));
  check("restores #pdpSubscribeBox visibility on in-stock variant", box.hidden === false);
  eq(
    addBtn.getAttribute("data-item-subscribe"),
    "true",
    "re-applies data-item-subscribe when in-stock variant is restored"
  );

  // Disabled #pdpAddToCart also hides #pdpSubscribeBox
  addBtn.disabled = true;
  varRadios[1].dispatchEvent(new win.Event("change", { bubbles: true }));
  check("hides #pdpSubscribeBox when #pdpAddToCart is disabled", box.hidden === true);
  addBtn.disabled = false;
  varRadios[1].dispatchEvent(new win.Event("change", { bubbles: true }));
  check("re-shows #pdpSubscribeBox when #pdpAddToCart re-enables", box.hidden === false);

  // Switching back to one-time restores primary CTA, Buy Now, and sticky bar
  modeRadios[1].checked = false;
  modeRadios[0].checked = true;
  modeRadios[0].dispatchEvent(new win.Event("change"));
  check("hides subscribe controls when switching back to one-time", controls.hidden === true);
  check("restores #pdpBuyNow visibility in one-time mode", buyBtn.hidden === false);
  check(
    "removes subscription attributes in one-time mode",
    !addBtn.hasAttribute("data-item-subscribe") &&
      !addBtn.hasAttribute("data-item-subscribe-interval") &&
      !stickyBtn.hasAttribute("data-item-subscribe") &&
      !stickyBtn.hasAttribute("data-item-subscribe-interval")
  );
  eq(addBtn.textContent, "Add to Cart", "restores #pdpAddToCart label in one-time mode");
  eq(stickyBtn.textContent, "Add to Cart", "restores sticky CTA label in one-time mode");
  eq(
    stickyPriceEl.textContent,
    "$" + (basePrice + delta1).toFixed(2).replace(/\.00$/, ""),
    "restores regular sticky price in one-time mode"
  );

  // 50-cent floor rounding & custom data-item-custom1-value fallback
  const floorEnv = await createDomEnv();
  floorEnv.doc.body.innerHTML =
    `<button id="pdpAddToCart" data-item-id="${FIXTURE_SIMPLE_PRODUCT.id}" data-item-name="Mini Salve" data-item-price="0.20" data-item-custom1-value="Mini">Add to Cart</button>` +
    `<input id="pdpQty" type="number" value="2" />` +
    `<div id="pdpSubscribeBox" data-product-id="${FIXTURE_SIMPLE_PRODUCT.id}" data-discount="25">` +
    `<input type="radio" name="pdpPurchaseMode" value="subscribe" checked />` +
    `<div id="pdpSubscribeControls"><span id="pdpSubscribePrice"></span></div></div>`;
  floorEnv.loadModules().pdpSubscribe.init(floorEnv.doc.getElementById("pdpSubscribeBox"));
  eq(
    floorEnv.doc.getElementById("pdpSubscribePrice").textContent,
    "$0.50",
    "applies 50-cent minimum floor to discounted price"
  );
  eq(
    floorEnv.doc.getElementById("pdpAddToCart").getAttribute("data-item-subscribe"),
    "true",
    "syncs subscribe attribute when subscribe radio starts checked"
  );

  // Negative base price also floors to $0.50
  floorEnv.doc.getElementById("pdpAddToCart").setAttribute("data-item-price", "-5");
  floorEnv.doc
    .getElementById("pdpQty")
    .dispatchEvent(new floorEnv.win.Event("change", { bubbles: true }));
  eq(
    floorEnv.doc.getElementById("pdpSubscribePrice").textContent,
    "$0.50",
    "clamps negative price to 50-cent floor"
  );
}

async function testCartSubscribeDisclosure() {
  console.log("\nYL_CART_SUBSCRIBE");
  await createDomEnv();
  const cartSubPath = require.resolve("../assets/js/cart-subscribe.js");
  delete require.cache[cartSubPath];
  const cartSub = require(cartSubPath);
  const esc = (s) => String(s || "");
  const tr = (_k, vars, fb) =>
    String(fb || "").replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] != null ? vars[k] : ""));
  const money = (n) => "$" + Number(n).toFixed(2);

  eq(
    cartSub.renderFirstDeliveryDisclosure(
      { items: [{ id: "sleep-salve", price: 28, qty: 1, subscribe: false }] },
      esc,
      tr,
      money
    ),
    "",
    "omits disclosure when no items are subscribed"
  );

  const recurring = cartSub.subscriptionRecurringTotal([
    { id: "sleep-salve", price: 28, variantDelta: 0, qty: 1, subscribe: true },
    { id: "backroad-soak", price: 32, variantDelta: 0, qty: 1, subscribe: false }
  ]);
  eq(recurring, 25.2, "computes 10%-off recurring subtotal only for subscribed items");

  const html = cartSub.renderFirstDeliveryDisclosure(
    {
      items: [
        { id: "sleep-salve", price: 28, variantDelta: 0, qty: 1, subscribe: true },
        { id: "backroad-soak", price: 32, variantDelta: 0, qty: 1, subscribe: false }
      ],
      subscribeInterval: "every-30-days"
    },
    esc,
    tr,
    money
  );
  check(
    "renders .yl-cart-sub-disclosure with first-delivery copy and $25.20 every 30 days",
    html.includes("yl-cart-sub-disclosure") &&
      html.includes("first delivery only") &&
      html.includes("$25.20") &&
      html.includes("every 30 days"),
    html
  );
}

async function testOrdersSubscriptions() {
  console.log("\nYL_ORDERS_SUBSCRIPTIONS");
  const env = await createDomEnv();
  const { doc, navCalls } = env;
  doc.body.innerHTML = `<div id="ordersMount"><p class="existing">History</p></div>`;
  const mountEl = doc.getElementById("ordersMount");
  const { ordersSubscriptions } = env.loadModules();

  // Guards
  eq(await ordersSubscriptions.mount(null, "tok"), null, "returns null without container");
  eq(await ordersSubscriptions.mount(mountEl, ""), null, "returns null without token");

  const fetchCalls = [];
  let nextSubResp = () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
  let nextPortalResp = () =>
    Promise.resolve({ ok: true, json: () => Promise.resolve({ url: "https://billing.test/ok" }) });
  let nextCadenceResp = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  let nextSkipResp = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });

  global.fetch = (url, opts) => {
    fetchCalls.push({ url, opts });
    if (url.endsWith("/cadence")) return nextCadenceResp();
    if (url.endsWith("/skip")) return nextSkipResp();
    if (url.includes("/api/orders/subscriptions")) return nextSubResp();
    if (url.includes("/api/orders/billing-portal")) return nextPortalResp();
    return Promise.reject(new Error("unexpected url: " + url));
  };

  // Non-ok, empty, and network rejection return null
  eq(await ordersSubscriptions.mount(mountEl, "tok_1"), null, "returns null on non-ok GET");
  eq(
    fetchCalls[0].opts.headers.Authorization,
    "Bearer tok_1",
    "sends Bearer token when fetching subscriptions"
  );

  nextSubResp = () =>
    Promise.resolve({ ok: true, json: () => Promise.resolve({ subscriptions: [] }) });
  eq(await ordersSubscriptions.mount(mountEl, "tok_1"), null, "returns null on empty array");

  nextSubResp = () => Promise.reject(new Error("offline"));
  eq(await ordersSubscriptions.mount(mountEl, "tok_1"), null, "returns null on fetch rejection");

  // Render without billing portal button + XSS escaping + custom cadence
  nextSubResp = () =>
    Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          canOpenBillingPortal: false,
          subscriptions: [
            {
              productId: FIXTURE_SUB_PRODUCT.id,
              productName: '<img src=x onerror="alert(1)">' + FIXTURE_SUB_PRODUCT.name,
              variantLabel: "<b>2 oz</b>",
              quantity: 2,
              unitAmountCents: 1800,
              intervalKey: "every-60-days",
              status: "active",
              currentPeriodEnd: Date.UTC(2027, 5, 15)
            },
            {
              productId: FIXTURE_SIMPLE_PRODUCT.id,
              intervalKey: "every-90-days",
              unitAmountCents: 750,
              status: "paused"
            }
          ]
        })
    });

  const sec1 = await ordersSubscriptions.mount(mountEl, "tok_secret");
  check("renders #ordersSubscriptionsSection", Boolean(sec1));
  check(
    "omits #ordersBillingPortalBtn when canOpenBillingPortal is false",
    !sec1.querySelector("#ordersBillingPortalBtn")
  );
  check(
    "escapes HTML in productName and variantLabel",
    sec1.querySelectorAll("img, b").length === 0
  );
  check("prepends subscriptions section before existing content", mountEl.firstChild === sec1);
  check("formats every-60-days cadence label", sec1.textContent.includes("Every 60 days"));
  check("formats every-90-days cadence label", sec1.textContent.includes("Every 90 days"));
  check("formats unit amount cents as currency", sec1.textContent.includes("$18"));

  // Remount replaces previous section and enables billing portal
  nextSubResp = () =>
    Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          canOpenBillingPortal: true,
          subscriptions: [
            {
              subscriptionId: "sub_portal_1",
              productId: FIXTURE_SUB_PRODUCT.id,
              productName: FIXTURE_SUB_PRODUCT.name,
              intervalKey: "every-30-days",
              unitAmountCents: 1500,
              status: "active",
              currentPeriodEnd: Date.UTC(2027, 1, 14)
            }
          ]
        })
    });
  const sec2 = await ordersSubscriptions.mount(mountEl, "tok_portal");
  eq(
    mountEl.querySelectorAll("#ordersSubscriptionsSection").length,
    1,
    "replaces existing #ordersSubscriptionsSection on remount"
  );
  check("formats every-30-days cadence label", sec2.textContent.includes("Every 30 days"));
  const portalBtn = sec2.querySelector("#ordersBillingPortalBtn");
  const statusEl = sec2.querySelector("#ordersSubStatus");
  check("renders #ordersBillingPortalBtn when enabled", Boolean(portalBtn));

  // Error recovery on billing portal POST (non-ok with error)
  fetchCalls.length = 0;
  nextPortalResp = () =>
    Promise.resolve({
      ok: false,
      json: () => Promise.resolve({ error: "Billing portal offline" })
    });
  portalBtn.click();
  check("disables #ordersBillingPortalBtn while opening", portalBtn.disabled === true);
  await flushMicrotasks();
  eq(fetchCalls[0].url, "/api/orders/billing-portal", "posts to /api/orders/billing-portal");
  eq(fetchCalls[0].opts.method, "POST", "uses POST method for billing portal");
  eq(
    fetchCalls[0].opts.headers.Authorization,
    "Bearer tok_portal",
    "sends Bearer token header on billing portal POST"
  );
  eq(fetchCalls[0].opts.body, "{}", "sends empty JSON object body");
  eq(statusEl.textContent, "Billing portal offline", "renders server error on portal failure");
  check("re-enables #ordersBillingPortalBtn after non-ok response", portalBtn.disabled === false);
  eq(navCalls.length, 0, "does not navigate on portal error");

  // Missing URL recovery
  nextPortalResp = () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
  portalBtn.click();
  await flushMicrotasks();
  check("re-enables button when portal response omits url", portalBtn.disabled === false);
  check("shows fallback portal error when url missing", statusEl.hidden === false);

  // Network rejection recovery
  nextPortalResp = () => Promise.reject(new Error("boom"));
  portalBtn.click();
  await flushMicrotasks();
  check("re-enables button on billing portal network rejection", portalBtn.disabled === false);

  // Happy path redirect
  nextPortalResp = () =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ url: "https://billing.stripe.test/session_123" })
    });
  portalBtn.click();
  await flushMicrotasks();
  eq(
    navCalls,
    ["https://billing.stripe.test/session_123"],
    "redirects to res.d.url on billing portal success"
  );

  // Cadence selector error rollback + happy path
  const cadSelect = sec2.querySelector(".orders-sub-select");
  const cardFeedback = sec2.querySelector(".orders-sub-feedback");
  check("renders cadence selector on active subscription card", Boolean(cadSelect));
  fetchCalls.length = 0;
  nextCadenceResp = () =>
    Promise.resolve({ ok: false, json: () => Promise.resolve({ error: "Cadence offline" }) });
  cadSelect.value = "every-60-days";
  cadSelect.dispatchEvent(new env.win.Event("change", { bubbles: true }));
  await flushMicrotasks();
  eq(
    fetchCalls[0].url,
    "/api/orders/subscriptions/sub_portal_1/cadence",
    "posts cadence change to parameterized endpoint"
  );
  eq(cadSelect.value, "every-30-days", "reverts cadence select on API failure");
  eq(cardFeedback.textContent, "Cadence offline", "announces cadence error");

  fetchCalls.length = 0;
  nextCadenceResp = () =>
    Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          subscription: {
            subscriptionId: "sub_portal_1",
            intervalKey: "every-60-days",
            currentPeriodEnd: Date.UTC(2027, 1, 14)
          }
        })
    });
  cadSelect.value = "every-60-days";
  cadSelect.dispatchEvent(new env.win.Event("change", { bubbles: true }));
  await flushMicrotasks();
  eq(cadSelect.value, "every-60-days", "keeps updated cadence on success");
  check(
    "announces updated cadence confirmation",
    cardFeedback.textContent.includes("Every 60 days")
  );

  // 2-click skip confirmation: Keep date cancels, Confirm skip posts & updates date
  const skipBtn = sec2.querySelector(".orders-sub-skip-btn");
  const confirmBox = sec2.querySelector(".orders-sub-confirm");
  const cancelBtn = sec2.querySelector(".orders-sub-cancel-btn");
  const confirmBtn = sec2.querySelector(".orders-sub-confirm-btn");
  skipBtn.click();
  check("reveals inline skip confirmation on first click", confirmBox.hidden === false);
  cancelBtn.click();
  check("hides inline skip confirmation when Keep date clicked", confirmBox.hidden === true);

  fetchCalls.length = 0;
  nextSkipResp = () =>
    Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          subscription: {
            subscriptionId: "sub_portal_1",
            intervalKey: "every-60-days",
            currentPeriodEnd: Date.UTC(2027, 3, 14)
          }
        })
    });
  skipBtn.click();
  confirmBtn.click();
  await flushMicrotasks();
  eq(
    fetchCalls[0].url,
    "/api/orders/subscriptions/sub_portal_1/skip",
    "posts skip to parameterized endpoint"
  );
  eq(
    sec2.querySelector(".orders-sub-next-date").textContent,
    "Apr 14, 2027",
    "updates displayed next shipment date after skip"
  );
  check(
    "announces moved shipment date in card feedback",
    cardFeedback.textContent.includes("Apr 14, 2027")
  );

  // Reject non-https billing portal redirect URLs
  navCalls.length = 0;
  for (const badUrl of [
    "javascript:alert(1)",
    "http://billing.stripe.test/insecure",
    "//evil.test"
  ]) {
    nextPortalResp = () =>
      Promise.resolve({ ok: true, json: () => Promise.resolve({ url: badUrl }) });
    portalBtn.disabled = false;
    portalBtn.click();
    await flushMicrotasks();
    eq(navCalls.length, 0, "rejects non-https billing portal url: " + badUrl);
    check("re-enables portal button after non-https url: " + badUrl, portalBtn.disabled === false);
  }

  // Multi-item subscription card: no qty stepper, /shipment copy, non-multiplied orderNowMsg, focus restoration on pause
  let nextPauseResp = () =>
    Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          ok: true,
          subscription: {
            subscriptionId: "sub_multi_1",
            status: "paused",
            currentPeriodEnd: Date.UTC(2027, 4, 14)
          }
        })
    });
  const baseFetch = global.fetch;
  global.fetch = (url, opts) => {
    fetchCalls.push({ url, opts });
    if (url.endsWith("/pause")) return nextPauseResp();
    return baseFetch(url, opts);
  };
  nextSubResp = () =>
    Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          canOpenBillingPortal: true,
          subscriptions: [
            {
              subscriptionId: "sub_multi_1",
              productId: FIXTURE_SUB_PRODUCT.id,
              productName: FIXTURE_SUB_PRODUCT.name + " + 2 more",
              isMultiItem: true,
              quantity: 3,
              unitAmountCents: 3600,
              intervalKey: "every-30-days",
              status: "active",
              currentPeriodEnd: Date.UTC(2027, 2, 14)
            },
            {
              subscriptionId: "sub_multi_2",
              productId: FIXTURE_SIMPLE_PRODUCT.id,
              productName: FIXTURE_SIMPLE_PRODUCT.name + " (+1 more)",
              isMultiItem: true,
              quantity: 2,
              unitAmountCents: 2400,
              intervalKey: "every-60-days",
              status: "paused",
              currentPeriodEnd: Date.UTC(2027, 3, 14)
            }
          ]
        })
    });
  const secMulti = await ordersSubscriptions.mount(mountEl, "tok_multi");
  const multiCards = secMulti.querySelectorAll(".orders-sub-card");
  eq(
    multiCards[0].querySelectorAll(".orders-sub-qty-btn").length,
    0,
    "multi-item active card omits qty stepper"
  );
  check(
    "multi-item active card displays /shipment",
    multiCards[0].textContent.includes("$36/shipment")
  );
  check(
    "multi-item paused card omits Qty prefix and displays /shipment",
    !multiCards[1].textContent.includes("Qty 2") &&
      multiCards[1].textContent.includes("$24/shipment")
  );
  multiCards[0].querySelector(".orders-sub-order-now-btn").click();
  check(
    "multi-item Send now confirmation quotes shipment total ($36) not qty * total ($108)",
    multiCards[0].querySelector(".orders-sub-confirm-text").textContent.includes("Bill $36 ")
  );
  multiCards[0].querySelector(".orders-sub-pause-btn").click();
  multiCards[0].querySelector(".orders-sub-confirm-btn").click();
  await flushMicrotasks();
  const replacedCard = secMulti.querySelector('.orders-sub-card[data-sub-id="sub_multi_1"]');
  check(
    "rerender restores keyboard focus onto replacement card control",
    Boolean(
      replacedCard && doc.activeElement === replacedCard.querySelector(".orders-sub-resume-btn")
    )
  );

  // Esc fallback escaping when YL_UTILS.escapeHtml is absent + disabled controls & error when actions chunk fails to load
  const fallbackEnv = await createDomEnv();
  fallbackEnv.doc.body.innerHTML = '<div id="ordersFallbackMount"></div>';
  fallbackEnv.win.YL_UTILS = {
    money: fallbackEnv.utils.money,
    tr: fallbackEnv.utils.tr,
    loadModule: () => Promise.reject(new Error("chunk failed"))
  };
  delete fallbackEnv.win.YL_ORDERS_SUB_ACTIONS;
  const subModSrc = require("fs").readFileSync(
    require.resolve("../assets/js/orders-subscriptions.js"),
    "utf8"
  );
  const vm = require("vm");
  const fbCtx = vm.createContext({
    window: fallbackEnv.win,
    document: fallbackEnv.doc,
    fetch: () =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            canOpenBillingPortal: true,
            subscriptions: [
              {
                subscriptionId: "sub_fb_1",
                productName: '<img src=x onerror="1">Salve',
                quantity: 1,
                unitAmountCents: 1500,
                intervalKey: "every-30-days",
                status: "active"
              }
            ]
          })
      }),
    Date,
    Number,
    String,
    Array,
    Object,
    Boolean,
    Math,
    Promise
  });
  vm.runInContext(subModSrc, fbCtx);
  const fbMount = fallbackEnv.doc.getElementById("ordersFallbackMount");
  const fbSec = await fallbackEnv.win.YL_ORDERS_SUBSCRIPTIONS.mount(fbMount, "tok_fb");
  eq(
    fbSec.querySelectorAll("img").length,
    0,
    "esc fallback escapes HTML entities when YL_UTILS.escapeHtml is missing"
  );
  check(
    "keeps card controls disabled when actions chunk fails to load",
    fbSec.querySelector(".orders-sub-select").disabled === true &&
      fbSec.querySelector(".orders-sub-pause-btn").disabled === true
  );
  check(
    "keeps billing portal button enabled and shows load error when actions chunk fails",
    fbSec.querySelector("#ordersBillingPortalBtn").disabled === false &&
      fbSec.querySelector("#ordersSubStatus").hidden === false &&
      fbSec.querySelector("#ordersSubStatus").textContent.includes("couldn't load")
  );
}

async function testPdpQa() {
  console.log("\nYL_PDP_QA");
  const env = await createDomEnv();
  const { win, doc, utils } = env;
  doc.body.innerHTML =
    `<section id="pdpQa" data-product-id="${FIXTURE_SUB_PRODUCT.id}">` +
    `<button type="button" id="pdpQaToggleBtn" aria-expanded="false">Ask</button>` +
    `<ul id="pdpQaList"></ul>` +
    `<form id="pdpQaForm" hidden>` +
    `<input id="qa_name" type="text" />` +
    `<input id="qa_email" type="email" />` +
    `<textarea id="qa_question"></textarea>` +
    `<input id="qa_website" type="text" />` +
    `<input type="hidden" name="cf-turnstile-response" value="" />` +
    `<button type="submit">Submit</button>` +
    `</form>` +
    `<p id="pdpQaStatus" hidden></p>` +
    `</section>`;

  let fetchUrlSeen = "";
  global.fetch = (url) => {
    fetchUrlSeen = url;
    return Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          questions: [
            {
              id: "qa_1",
              askerName: "<b>Alex</b>",
              question: "Safe for <script>alert(1)</script> sensitive skin?",
              answer: "Gentle <i>formula</i>.",
              createdAt: 1700000000000
            }
          ]
        })
    });
  };

  let resetCount = 0;
  let waitCalls = 0;
  win.YL_TELEMETRY = {
    waitForTurnstileToken: () => {
      waitCalls++;
      return Promise.resolve("ts_qa_token_1");
    },
    resetTurnstile: () => {
      resetCount++;
    }
  };

  const postCalls = [];
  let nextPostImpl = () => Promise.resolve({ ok: true, data: { id: "qa_2", sent: true } });
  utils.postJson = (url, body, timeoutMs) => {
    postCalls.push({ url, body, timeoutMs });
    return nextPostImpl();
  };

  const { pdpQa } = env.loadModules();
  const section = doc.getElementById("pdpQa");
  const listEl = doc.getElementById("pdpQaList");
  const toggleBtn = doc.getElementById("pdpQaToggleBtn");
  const form = doc.getElementById("pdpQaForm");
  const statusEl = doc.getElementById("pdpQaStatus");
  const submitBtn = form.querySelector('button[type="submit"]');

  // Empty render state
  pdpQa.renderItems(listEl, []);
  eq(listEl.querySelectorAll(".pdp-qa-empty").length, 1, "renders empty state on empty list");

  // Init (idempotent + CSS injection + GET fetch)
  pdpQa.init(null);
  pdpQa.init(section);
  pdpQa.init(section);
  await flushMicrotasks();
  eq(
    doc.querySelectorAll('link[href*="pdp-qa.css"]').length,
    1,
    "injects pdp-qa.css stylesheet exactly once"
  );
  check(
    "fetches published questions for encoded productId",
    fetchUrlSeen === "/api/product-questions?product=" + encodeURIComponent(FIXTURE_SUB_PRODUCT.id)
  );
  eq(listEl.querySelectorAll(".pdp-qa-empty").length, 0, "removes empty placeholder on real items");
  eq(listEl.querySelectorAll(".pdp-qa-item").length, 1, "renders fetched question item");
  check(
    "escapes HTML in question, answer, and askerName",
    listEl.querySelectorAll("script, b, i").length === 0
  );

  // Deduplication across subsequent renderItems calls
  pdpQa.renderItems(listEl, [
    { id: "qa_1", question: "dup again" },
    { id: "qa_2", question: "Second unique question?" }
  ]);
  eq(
    listEl.querySelectorAll(".pdp-qa-item").length,
    2,
    "deduplicates against already rendered DOM"
  );
  pdpQa.renderItems(listEl, [
    { id: "qa_3", question: "Same-batch question A?" },
    { id: "qa_3", question: "Same-batch duplicate?" }
  ]);
  eq(
    listEl.querySelectorAll(".pdp-qa-item").length,
    3,
    "deduplicates duplicate IDs within the same items array"
  );
  check(
    "defaults missing askerName to Shopper",
    listEl.querySelector('[data-qa-id="qa_2"]').textContent.includes("Shopper")
  );

  // Toggle form open/closed
  toggleBtn.click();
  check("opens #pdpQaForm on toggle click", form.hidden === false);
  eq(toggleBtn.getAttribute("aria-expanded"), "true", "sets aria-expanded=true when opened");
  toggleBtn.click();
  check("closes #pdpQaForm on second toggle click", form.hidden === true);
  eq(toggleBtn.getAttribute("aria-expanded"), "false", "sets aria-expanded=false when closed");
  toggleBtn.click();

  // Client validation: empty name or short question
  doc.getElementById("qa_name").value = "   ";
  doc.getElementById("qa_question").value = "Short";
  form.dispatchEvent(new win.Event("submit", { cancelable: true }));
  await flushMicrotasks();
  eq(postCalls.length, 0, "blocks submit when validation fails");
  check("shows validation error status", statusEl.className === "contact-form-error");

  // Populate valid question and test 4xx/5xx error recovery
  doc.getElementById("qa_name").value = "Jamie";
  doc.getElementById("qa_email").value = "jamie@example.com";
  doc.getElementById("qa_question").value = "How long does this jar normally last?";
  doc.getElementById("qa_website").value = "";
  nextPostImpl = () => Promise.resolve({ ok: false, data: { error: "Rate limited" } });
  form.dispatchEvent(new win.Event("submit", { cancelable: true }));
  check("disables submit button while Q&A POST is pending", submitBtn.disabled === true);
  await flushMicrotasks();
  eq(waitCalls, 1, "waits for Turnstile token before POST");
  eq(resetCount, 1, "resets Turnstile after API error");
  eq(postCalls[0].url, "/api/product-questions", "posts to /api/product-questions");
  eq(
    postCalls[0].body,
    {
      productId: FIXTURE_SUB_PRODUCT.id,
      askerName: "Jamie",
      askerEmail: "jamie@example.com",
      question: "How long does this jar normally last?",
      qa_website: "",
      "cf-turnstile-response": "ts_qa_token_1"
    },
    "sends complete Q&A payload with Turnstile token"
  );
  eq(statusEl.textContent, "Rate limited", "shows server error message on 4xx/5xx");
  check("re-enables submit button after API error", submitBtn.disabled === false);
  eq(
    doc.getElementById("qa_question").value,
    "How long does this jar normally last?",
    "preserves user input after failed submit"
  );

  // Network error recovery
  nextPostImpl = () => Promise.reject(new Error("timeout"));
  form.dispatchEvent(new win.Event("submit", { cancelable: true }));
  await flushMicrotasks();
  eq(resetCount, 2, "resets Turnstile after network rejection");
  check("re-enables submit button after network rejection", submitBtn.disabled === false);
  check("marks network error status", statusEl.className === "contact-form-error");

  // Happy path submit resets form and Turnstile
  nextPostImpl = () => Promise.resolve({ ok: true, data: { id: "qa_3", sent: true } });
  form.dispatchEvent(new win.Event("submit", { cancelable: true }));
  await flushMicrotasks();
  eq(resetCount, 3, "resets Turnstile after successful Q&A submit");
  check("re-enables submit button after success", submitBtn.disabled === false);
  check("displays confirmation copy after success", statusEl.textContent.includes("Savanna"));
  eq(doc.getElementById("qa_name").value, "", "resets form fields on success");
}

async function testQuizEmail() {
  console.log("\nYL_QUIZ_EMAIL");
  const env = await createDomEnv();
  const { win, doc, utils } = env;
  doc.body.innerHTML = `<div id="quizHost"></div>`;
  const host = doc.getElementById("quizHost");

  let resetCount = 0;
  let waitCalls = 0;
  win.YL_TELEMETRY = {
    waitForTurnstileToken: () => {
      waitCalls++;
      return Promise.resolve("ts_quiz_token_9");
    },
    resetTurnstile: () => {
      resetCount++;
    }
  };

  const postCalls = [];
  let nextPostImpl = () => Promise.resolve({ ok: true, data: { sent: true } });
  utils.postJson = (url, body, timeoutMs) => {
    postCalls.push({ url, body, timeoutMs });
    return nextPostImpl();
  };

  const firstParam = (fixtureQuiz.questions || [])
    .filter((q) => q && q.type !== "multi" && Array.isArray(q.options) && q.options.length)
    .map((q) => q.options[0].value)
    .filter(Boolean)
    .join(".");
  const samplePayload = {
    productIds: [FIXTURE_SUB_PRODUCT.id, FIXTURE_SIMPLE_PRODUCT.id],
    excludedAllergens: ["lavender"],
    routinePath: `/shop.html?quiz=${firstParam}`
  };

  const { quizEmail } = env.loadModules();
  eq(
    quizEmail.toggle(null, () => samplePayload),
    null,
    "returns null when host is missing"
  );

  const form = quizEmail.toggle(host, () => samplePayload);
  check("creates and shows #quizEmailForm on first toggle", Boolean(form) && form.hidden === false);
  eq(
    form.getAttribute("data-turnstile-action"),
    "quiz_routine",
    "sets data-turnstile-action=quiz_routine"
  );

  // Toggle closed and open again (reuses single form)
  quizEmail.toggle(host, () => samplePayload);
  check("hides #quizEmailForm on second toggle", form.hidden === true);
  quizEmail.toggle(host, () => samplePayload);
  check("re-shows #quizEmailForm on third toggle", form.hidden === false);
  eq(host.querySelectorAll("#quizEmailForm").length, 1, "reuses existing #quizEmailForm element");

  const emailInput = form.querySelector("#quizEmailInput");
  const hpInput = form.querySelector("#quiz_website");
  const submitBtn = form.querySelector('button[type="submit"]');
  const statusEl = form.querySelector("#quizEmailStatus");

  // Client validation: empty/whitespace email
  emailInput.value = "   ";
  form.dispatchEvent(new win.Event("submit", { cancelable: true }));
  await flushMicrotasks();
  eq(postCalls.length, 0, "blocks quiz email submit when email is blank");
  check(
    "shows visible validation error status",
    statusEl.hidden === false && statusEl.textContent.length > 0
  );

  // API 4xx/5xx error recovery
  emailInput.value = "routine@example.com";
  hpInput.value = "";
  nextPostImpl = () => Promise.resolve({ ok: false, data: { error: "Mail service down" } });
  form.dispatchEvent(new win.Event("submit", { cancelable: true }));
  check("disables submit button while quiz email POST is in flight", submitBtn.disabled === true);
  await flushMicrotasks();
  eq(waitCalls, 1, "waits for Turnstile token before quiz email POST");
  eq(resetCount, 1, "resets Turnstile after quiz email error");
  eq(postCalls[0].url, "/api/quiz-routine-email", "posts to /api/quiz-routine-email");
  eq(
    postCalls[0].body,
    {
      email: "routine@example.com",
      quiz_website: "",
      "cf-turnstile-response": "ts_quiz_token_9",
      productIds: samplePayload.productIds,
      excludedAllergens: samplePayload.excludedAllergens,
      routinePath: samplePayload.routinePath
    },
    "sends complete quiz routine email payload with Turnstile token"
  );
  eq(statusEl.textContent, "Mail service down", "displays server error message on failure");
  check("re-enables submit button after API error", submitBtn.disabled === false);
  eq(emailInput.value, "routine@example.com", "preserves email input on failure");

  // sent: false response recovery
  nextPostImpl = () => Promise.resolve({ ok: true, data: { sent: false } });
  form.dispatchEvent(new win.Event("submit", { cancelable: true }));
  await flushMicrotasks();
  eq(resetCount, 2, "resets Turnstile on sent:false response");
  check("re-enables submit button on sent:false response", submitBtn.disabled === false);

  // Network rejection recovery
  nextPostImpl = () => Promise.reject(new Error("offline"));
  form.dispatchEvent(new win.Event("submit", { cancelable: true }));
  await flushMicrotasks();
  eq(resetCount, 3, "resets Turnstile on network error");
  check("re-enables submit button on network error", submitBtn.disabled === false);

  // Happy path submit
  nextPostImpl = () => Promise.resolve({ ok: true, data: { sent: true } });
  form.dispatchEvent(new win.Event("submit", { cancelable: true }));
  await flushMicrotasks();
  eq(resetCount, 4, "resets Turnstile on success");
  check("re-enables submit button on success", submitBtn.disabled === false);
  check("shows Routine sent confirmation", statusEl.textContent.includes("Routine sent"));
  eq(emailInput.value, "", "resets email input after success");
}

async function testSafeLinkUrlAndOrdersReorder() {
  console.log("\nSAFE_LINK_URL & YL_ORDERS_REORDER");
  const env = await createDomEnv();
  const { win, doc, utils } = env;

  // safeLinkUrl hardening
  eq(utils.safeLinkUrl("//evil.com/phish"), "", "safeLinkUrl blocks // protocol-relative URLs");
  eq(
    utils.safeLinkUrl("  //evil.com/phish"),
    "",
    "safeLinkUrl blocks leading-space // protocol-relative URLs"
  );
  eq(utils.safeLinkUrl("\\\\evil.com/phish"), "", "safeLinkUrl blocks \\\\ protocol-relative URLs");
  eq(
    utils.safeLinkUrl("/\\evil.com/phish"),
    "",
    "safeLinkUrl blocks /\\ mixed-slash protocol-relative URLs"
  );
  eq(utils.safeLinkUrl("javascript:alert(1)"), "", "safeLinkUrl blocks javascript: scheme");
  eq(
    utils.safeLinkUrl("java\tscript:alert(1)"),
    "",
    "safeLinkUrl strips control chars before blocking javascript:"
  );
  eq(
    utils.safeLinkUrl("/assets/img/My Salve Photo.jpg"),
    "/assets/img/My Salve Photo.jpg",
    "safeLinkUrl preserves ASCII spaces in valid relative paths"
  );
  eq(
    utils.safeLinkUrl("mailto:hello@yallternativeliving.com?subject=Hello World & Friends"),
    "mailto:hello@yallternativeliving.com?subject=Hello World & Friends",
    "safeLinkUrl preserves ASCII spaces in mailto subjects"
  );
  eq(
    utils.safeLinkUrl("  https://yallternativeliving.com/shop.html?q=sleep salve  "),
    "https://yallternativeliving.com/shop.html?q=sleep salve",
    "safeLinkUrl trims outer whitespace while preserving inner query spaces"
  );

  // orders-reorder: duplicate-SKU custom boxes & per-SKU stock validation
  const reorderPath = require.resolve("../assets/js/orders-reorder.js");
  delete require.cache[reorderPath];
  const reorderMod = require(reorderPath);

  win.YL_PRODUCTS = {
    products: [
      {
        id: "dup-salve",
        name: "Dup Salve",
        price: 20,
        category: "salves",
        inStock: true,
        stock: 2,
        image: "assets/img/salve.png"
      },
      {
        id: "var-soak",
        name: "Var Soak",
        price: 16,
        category: "soaks",
        inStock: true,
        stock: 10,
        image: "assets/img/soak.png",
        variants: {
          name: "Size",
          options: [
            { label: "8 oz", priceDelta: 0, stock: 1 },
            { label: "16 oz", priceDelta: 4, stock: 5 }
          ]
        }
      }
    ],
    bundles: [],
    shop: {
      customBox: {
        minItems: 3,
        maxItems: 5,
        discountPercent: 10,
        eligibleCategories: ["salves", "soaks"]
      }
    }
  };

  const reorder = reorderMod.create({
    el: (tag, cls, text) => {
      const node = doc.createElement(tag);
      if (cls) node.className = cls;
      if (text) node.textContent = text;
      return node;
    },
    mkBtn: () => doc.createElement("button"),
    label: (s) => s,
    tr: (_k, _v, fb) => fb,
    siteFlagEnabled: () => true
  });

  // Duplicate SKU within stock cap (2x dup-salve <= stock 2, 1x var-soak 8 oz <= stock 1)
  const okPlan = reorder.cartLinesFor({
    items: [
      {
        productId: "custom-box",
        kind: "custom-box",
        name: "Build-Your-Own Box",
        reorderable: true,
        quantity: 1,
        boxProductIds: ["dup-salve", "dup-salve", "var-soak"],
        bundleVariants: { "var-soak": "8 oz" }
      }
    ]
  });
  eq(okPlan.items.length, 1, "orders-reorder rebuilds duplicate-SKU custom box within stock");
  eq(okPlan.skipped, 0, "orders-reorder skips 0 lines for valid duplicate-SKU custom box");
  eq(
    okPlan.items[0].boxProductIds,
    ["dup-salve", "dup-salve", "var-soak"],
    "orders-reorder preserves duplicate boxProductIds in rebuilt cart line"
  );
  eq(
    okPlan.items[0].price,
    50.4,
    "orders-reorder computes discounted price (20+20+16)*0.9 = 50.4 for duplicate-SKU box"
  );

  // Exceeds product-level stock cap (3x dup-salve > stock 2)
  const overProdStock = reorder.cartLinesFor({
    items: [
      {
        productId: "custom-box",
        kind: "custom-box",
        name: "Build-Your-Own Box",
        reorderable: true,
        quantity: 1,
        boxProductIds: ["dup-salve", "dup-salve", "dup-salve"]
      }
    ]
  });
  eq(
    overProdStock.items.length,
    0,
    "orders-reorder rejects duplicate-SKU custom box exceeding product stock"
  );
  eq(
    overProdStock.skippedDetails[0]?.reason,
    "kit_member_unavailable",
    "orders-reorder reports kit_member_unavailable when duplicate SKU exceeds product stock"
  );

  // Exceeds variant-level option stock cap (2x var-soak 8 oz > opt.stock 1)
  const overOptStock = reorder.cartLinesFor({
    items: [
      {
        productId: "custom-box",
        kind: "custom-box",
        name: "Build-Your-Own Box",
        reorderable: true,
        quantity: 1,
        boxProductIds: ["dup-salve", "var-soak", "var-soak"],
        bundleVariants: { "var-soak": "8 oz" }
      }
    ]
  });
  eq(
    overOptStock.items.length,
    0,
    "orders-reorder rejects duplicate-SKU custom box exceeding variant opt.stock"
  );
  eq(
    overOptStock.skippedDetails[0]?.reason,
    "kit_member_unavailable",
    "orders-reorder reports kit_member_unavailable when duplicate SKU exceeds variant opt.stock"
  );

  // Same duplicate count succeeds on higher-stock variant (2x var-soak 16 oz <= opt.stock 5)
  const okHighOpt = reorder.cartLinesFor({
    items: [
      {
        productId: "custom-box",
        kind: "custom-box",
        name: "Build-Your-Own Box",
        reorderable: true,
        quantity: 1,
        boxProductIds: ["dup-salve", "var-soak", "var-soak"],
        bundleVariants: { "var-soak": "16 oz" }
      }
    ]
  });
  eq(
    okHighOpt.items.length,
    1,
    "orders-reorder allows duplicate variant SKU when count fits within variant opt.stock"
  );
}

async function main() {
  console.log("phase3-storefront-modules.test.js");
  await testPdpSubscribe();
  await testCartSubscribeDisclosure();
  await testOrdersSubscriptions();
  await testPdpQa();
  await testQuizEmail();
  await testSafeLinkUrlAndOrdersReorder();
  console.log(`\nphase3-storefront-modules.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
