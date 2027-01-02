#!/usr/bin/env node
"use strict";

/**
 * End-to-end browser verification for Phase 3 features:
 *   1. Apothecary Quiz "Email My Routine" (lazy quiz-email.js)
 *   2. Interactive PDP Q&A (lazy pdp-qa.js + pdp-qa.css)
 *   3. PDP Subscribe-and-Save selector (lazy pdp-subscribe.js + pdp-subscribe.css)
 *   4. Orders Portal Active Subscriptions + Billing Portal (lazy orders-subscriptions.js)
 *   5. Cart Drawer Subscribe & Save + Mixed-Cart Checkout (fixture-backed via startFixtureStaticServer)
 */

const fs = require("fs");
const path = require("path");
const { startStaticServer } = require("./serve.js");
const {
  startFixtureStaticServer,
  selectApparelProduct,
  selectGiftCardProduct,
  resolveProductPricing,
  formatCatalogPrice
} = require("./lib/fixture-static-server.js");
const { launchBrowser } = require("./lib/puppeteer-launch.js");

const ROOT = path.resolve(__dirname, "..");
const SUB_CATS = new Set(["salves", "soaks", "body", "ritual"]);
const CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
const SUB_PRODUCT = (CATALOG.products || []).find(
  (p) =>
    p &&
    p.id !== "yallternative-gift-card" &&
    p.inStock !== false &&
    SUB_CATS.has(String(p.category || "").toLowerCase())
);
if (!SUB_PRODUCT) throw new Error("No subscribable in-stock product found in catalog");
const QUIZ_DATA = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/quiz.json"), "utf8"));
const QUIZ_PARAM = (QUIZ_DATA.questions || [])
  .filter((q) => q && q.type !== "multi" && Array.isArray(q.options) && q.options.length)
  .map((q) => q.options[0].value)
  .filter(Boolean)
  .join(".");
if (!QUIZ_PARAM) throw new Error("Could not derive quiz param from quiz.json");
const SUB_BASE_PRICE = Number(SUB_PRODUCT.price) || 0;
const SUB_VARIANT_DELTA = Number(SUB_PRODUCT.variants?.options?.[0]?.priceDelta) || 0;
const EXPECTED_SUB_CENTS = Math.max(
  50,
  Math.round(Math.max(0, (SUB_BASE_PRICE + SUB_VARIANT_DELTA) * 100) * 0.9)
);
const EXPECTED_SUB_PRICE = "$" + (EXPECTED_SUB_CENTS / 100).toFixed(2).replace(/\.00$/, "");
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

async function main() {
  const server = await startStaticServer({ root: ROOT });
  const fixtureServer = await startFixtureStaticServer({ root: ROOT });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await launchBrowser();
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));

    let subCheckoutRequests = [];
    let subCheckoutFail = false;
    let qaPostRequests = [];
    let qaPostFail = false;
    let quizEmailRequests = [];
    let quizEmailFail = false;
    let billingPortalRequests = [];
    let billingPortalFail = false;

    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const u = req.url();
      if (u.includes("/api/product-questions") && req.method() === "GET") {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            productId: SUB_PRODUCT.id,
            questions: [
              {
                id: "qa_seed_1",
                askerName: "Morgan",
                question: "Is the scent strong?",
                answer: "Subtle earthy frankincense and lavender.",
                createdAt: Date.now()
              }
            ]
          })
        });
      }
      if (u.includes("/api/product-questions") && req.method() === "POST") {
        qaPostRequests.push(JSON.parse(req.postData() || "{}"));
        if (qaPostFail) {
          return req.respond({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ ok: false, error: "Q&A temporarily unavailable." })
          });
        }
        return req.respond({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, id: "qa_new_1", status: "pending" })
        });
      }
      if (u.includes("/api/quiz-routine-email")) {
        quizEmailRequests.push(JSON.parse(req.postData() || "{}"));
        if (quizEmailFail) {
          return req.respond({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ ok: false, error: "Routine email temporarily unavailable." })
          });
        }
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, sent: true })
        });
      }
      if (u.includes("/api/subscribe-checkout")) {
        subCheckoutRequests.push(JSON.parse(req.postData() || "{}"));
        if (subCheckoutFail) {
          return req.respond({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ ok: false, error: "Subscription checkout unavailable." })
          });
        }
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, url: `${baseUrl}/thank-you.html?subscription=1` })
        });
      }
      if (u.includes("/api/orders/billing-portal")) {
        billingPortalRequests.push({
          method: req.method(),
          authorization: req.headers().authorization || "",
          body: req.postData() || ""
        });
        if (billingPortalFail) {
          return req.respond({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ ok: false, error: "Billing portal unavailable." })
          });
        }
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, url: `${baseUrl}/orders.html?portal=ok` })
        });
      }
      if (u.includes("/api/orders/subscriptions/") && u.endsWith("/cadence")) {
        const body = JSON.parse(req.postData() || "{}");
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            subscription: {
              subscriptionId: "sub_1",
              intervalKey: body.intervalKey || "every-60-days",
              currentPeriodEnd: Date.UTC(2027, 1, 14)
            }
          })
        });
      }
      if (u.includes("/api/orders/subscriptions/") && u.endsWith("/skip")) {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            subscription: {
              subscriptionId: "sub_1",
              intervalKey: "every-60-days",
              currentPeriodEnd: Date.UTC(2027, 3, 14)
            }
          })
        });
      }
      if (u.includes("/api/orders/subscriptions")) {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            canOpenBillingPortal: true,
            subscriptions: [
              {
                subscriptionId: "sub_1",
                productId: SUB_PRODUCT.id,
                productName: SUB_PRODUCT.name,
                variantLabel: SUB_PRODUCT.variants?.options?.[0]?.label || "",
                quantity: 1,
                intervalKey: "every-30-days",
                unitAmountCents: EXPECTED_SUB_CENTS,
                status: "active",
                currentPeriodEnd: Date.UTC(2027, 1, 14)
              }
            ]
          })
        });
      }
      if (u.includes("/api/orders")) {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            orders: [],
            sessionToken: "sess_test_123"
          })
        });
      }
      if (u === `${baseUrl}/thank-you.html?subscription=1`) {
        return req.respond({
          status: 200,
          contentType: "text/html",
          body: "<!doctype html><head><style>@view-transition{navigation:auto}</style><title>Subscribed</title></head><body><h1>Subscription started</h1></body>"
        });
      }
      if (u === `${baseUrl}/orders.html?portal=ok`) {
        return req.respond({
          status: 200,
          contentType: "text/html",
          body: "<!doctype html><head><style>@view-transition{navigation:auto}</style><title>Billing Portal</title></head><body><h1>Portal opened</h1></body>"
        });
      }
      return req.continue();
    });

    // 1. PDP Subscribe-and-Save + Q&A (Desktop & Mobile overflow check)
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(`${baseUrl}/products/${encodeURIComponent(SUB_PRODUCT.id)}.html`, {
      waitUntil: "networkidle2"
    });
    await page.waitForSelector("#pdpSubscribeBox", { timeout: 5000 });
    const subOrderAndNoDup = await page.evaluate(() => {
      const subBox = document.getElementById("pdpSubscribeBox");
      const actions = document.querySelector(".pdp-actions");
      const dupBtn = document.getElementById("pdpSubscribeBtn");
      return {
        beforeActions: Boolean(
          subBox && actions && Boolean(subBox.compareDocumentPosition(actions) & 4)
        ),
        noDupBtn: !dupBtn
      };
    });
    check(
      "PDP renders #pdpSubscribeBox above .pdp-actions without duplicate #pdpSubscribeBtn",
      subOrderAndNoDup.beforeActions && subOrderAndNoDup.noDupBtn,
      JSON.stringify(subOrderAndNoDup)
    );
    await page.click('input[name="pdpPurchaseMode"][value="subscribe"]');
    await page.waitForSelector("#pdpSubscribeControls:not([hidden])", { timeout: 5000 });
    const subState = await page.evaluate(() => {
      const addBtn = document.getElementById("pdpAddToCart");
      const buyBtn = document.getElementById("pdpBuyNow");
      const stickyBtn = document.querySelector("#pdpStickyBar .pdp-sticky-add-btn");
      const stickyPrice = document.querySelector("#pdpStickyBar .pdp-sticky-price");
      const reassurance = document.getElementById("pdpSubscribeReassurance");
      return {
        price: document.getElementById("pdpSubscribePrice")?.textContent?.trim() || "",
        reassurance: reassurance?.textContent?.trim() || "",
        buyNowHidden: Boolean(buyBtn && buyBtn.hidden),
        addSubAttr: addBtn?.getAttribute("data-item-subscribe") || "",
        addIntervalAttr: addBtn?.getAttribute("data-item-subscribe-interval") || "",
        addLabel: addBtn?.textContent?.trim() || "",
        stickySubAttr: stickyBtn?.getAttribute("data-item-subscribe") || "",
        stickyIntervalAttr: stickyBtn?.getAttribute("data-item-subscribe-interval") || "",
        stickyLabel: stickyBtn?.textContent?.trim() || "",
        stickyPrice: stickyPrice?.textContent?.trim() || ""
      };
    });
    check(
      `PDP Subscribe-and-Save displays 10% discounted price (${EXPECTED_SUB_PRICE})`,
      subState.price === EXPECTED_SUB_PRICE,
      subState.price
    );
    check(
      "PDP Subscribe-and-Save shows skip/pause/cancel reassurance copy",
      subState.reassurance.includes("Skip, pause, or cancel anytime"),
      subState.reassurance
    );
    check(
      "PDP Subscribe-and-Save syncs primary CTA, sticky bar, and hides #pdpBuyNow",
      subState.buyNowHidden &&
        subState.addSubAttr === "true" &&
        subState.addIntervalAttr === "every-30-days" &&
        subState.addLabel === "Add Subscription to Cart" &&
        subState.stickySubAttr === "true" &&
        subState.stickyIntervalAttr === "every-30-days" &&
        subState.stickyLabel === "Subscribe" &&
        subState.stickyPrice.includes(EXPECTED_SUB_PRICE),
      JSON.stringify(subState)
    );

    // Change variant (when multiple exist) and quantity before clicking unified #pdpAddToCart
    const variantInfo = await page.evaluate(() => {
      const radios = Array.from(
        document.querySelectorAll('.pdp-variant-group input[type="radio"]')
      );
      if (radios.length > 1) {
        radios[1].checked = true;
        radios[1].dispatchEvent(new Event("change", { bubbles: true }));
        return {
          label: radios[1].value,
          delta: parseFloat(radios[1].getAttribute("data-delta") || "0") || 0
        };
      }
      const checked = radios[0];
      const addBtn = document.getElementById("pdpAddToCart");
      return {
        label: checked ? checked.value : addBtn?.getAttribute("data-item-custom1-value") || "",
        delta: checked ? parseFloat(checked.getAttribute("data-delta") || "0") || 0 : 0
      };
    });
    await page.evaluate(() => {
      const qtyEl = document.getElementById("pdpQty");
      if (qtyEl) {
        qtyEl.value = "2";
        qtyEl.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    const expectedUpdatedCents = Math.max(
      50,
      Math.round(Math.max(0, (SUB_BASE_PRICE + variantInfo.delta) * 100) * 0.9)
    );
    const expectedUpdatedPrice = "$" + (expectedUpdatedCents / 100).toFixed(2).replace(/\.00$/, "");
    const updatedSubPrice = await page.$eval("#pdpSubscribePrice", (el) => el.textContent.trim());
    check(
      `PDP Subscribe-and-Save updates price after variant/qty change (${expectedUpdatedPrice})`,
      updatedSubPrice === expectedUpdatedPrice,
      updatedSubPrice
    );

    await page.$eval("#pdpQa", (el) => el.scrollIntoView({ behavior: "instant" }));
    await page.waitForFunction(
      () =>
        (document.querySelector("#pdpQaList")?.textContent || "").includes("Is the scent strong?"),
      { timeout: 5000 }
    );
    check("PDP Q&A fetches and renders published questions", true);
    await page.click("#pdpQaToggleBtn");
    await page.waitForSelector("#pdpQaForm:not([hidden])", { visible: true, timeout: 5000 });
    await page.type("#qa_name", "Jamie");
    await page.type("#qa_question", "How long does a 2 oz tin typically last?");
    await page.$eval('#pdpQaForm button[type="submit"]', (el) =>
      el.scrollIntoView({ behavior: "instant", block: "center" })
    );

    // Q&A error recovery
    qaPostFail = true;
    await page.click('#pdpQaForm button[type="submit"]');
    await page.waitForFunction(
      () =>
        (document.querySelector("#pdpQaStatus")?.textContent || "").includes(
          "Q&A temporarily unavailable"
        ),
      { timeout: 5000 }
    );
    const qaBtnEnabledAfterErr = await page.$eval(
      '#pdpQaForm button[type="submit"]',
      (el) => !el.disabled
    );
    check("PDP Q&A recovers cleanly and re-enables submit after 500", qaBtnEnabledAfterErr);

    // Q&A happy path
    qaPostFail = false;
    await page.click('#pdpQaForm button[type="submit"]');
    await page.waitForFunction(
      () => (document.querySelector("#pdpQaStatus")?.textContent || "").includes("Savanna"),
      { timeout: 5000 }
    );
    check("PDP Q&A submits question and displays confirmation", true);

    await page.setViewport({ width: 390, height: 844 });
    const pdpOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    check(
      "PDP Q&A & Subscribe-and-Save have zero mobile overflow",
      pdpOverflow <= 1,
      String(pdpOverflow)
    );

    // Subscribe-and-Save adds to YLCart, preserves existing items, opens drawer, and shows FTC renewal disclosure
    await page.setViewport({ width: 1280, height: 800 });
    await page.evaluate(() => {
      if (window.YLCart && typeof window.YLCart.add === "function") {
        window.YLCart.add({
          id: "existing-test-item",
          name: "Existing Cart Item",
          price: 22,
          qty: 1,
          subscribe: false
        });
        if (typeof window.YLCart.close === "function") window.YLCart.close();
      }
    });
    await page.$eval("#pdpAddToCart", (el) =>
      el.scrollIntoView({ behavior: "instant", block: "center" })
    );
    const subBtnLabel = await page.$eval("#pdpAddToCart", (el) => el.textContent.trim());
    check(
      "PDP unified primary CTA reads 'Add Subscription to Cart' in subscribe mode",
      subBtnLabel === "Add Subscription to Cart",
      subBtnLabel
    );
    await page.click("#pdpAddToCart");
    await page.waitForSelector(".yl-cart-sub-disclosure", { timeout: 5000 });
    const cartStateAfterSub = await page.evaluate(() => {
      const items = window.YLCart?.items?.() || [];
      const stored = JSON.parse(localStorage.getItem("yl-cart-v1") || "{}");
      const drawer =
        document.getElementById("yl-cart-drawer") || document.querySelector(".yl-cart-drawer");
      const disclosure = document.querySelector(".yl-cart-sub-disclosure")?.textContent || "";
      return {
        items,
        subscribeInterval: stored.subscribeInterval || "",
        drawerOpen: Boolean(
          drawer &&
          !drawer.hidden &&
          drawer.getAttribute("aria-hidden") !== "true" &&
          drawer.getBoundingClientRect().width > 0
        ),
        disclosure
      };
    });
    const addedSubItem = cartStateAfterSub.items.find(
      (i) => i.id === SUB_PRODUCT.id && i.subscribe === true
    );
    const keptExistingItem = cartStateAfterSub.items.find((i) => i.id === "existing-test-item");
    check(
      "PDP Subscribe-and-Save adds subscribed item with variant, qty, and cadence to YLCart",
      Boolean(
        addedSubItem &&
        addedSubItem.variantLabel === variantInfo.label &&
        addedSubItem.qty === 2 &&
        cartStateAfterSub.subscribeInterval === "every-30-days"
      ),
      JSON.stringify(cartStateAfterSub)
    );
    check(
      "PDP Subscribe-and-Save preserves existing cart items and opens the cart drawer",
      Boolean(keptExistingItem && cartStateAfterSub.drawerOpen),
      JSON.stringify({ keptExistingItem, drawerOpen: cartStateAfterSub.drawerOpen })
    );
    check(
      "Cart drawer renders FTC first-delivery renewal disclosure for subscribed items",
      cartStateAfterSub.disclosure.includes("first delivery only") &&
        cartStateAfterSub.disclosure.includes("every 30 days"),
      cartStateAfterSub.disclosure
    );

    // Sticky bar subscribe add with cadence change & switching back to one-time
    await page.evaluate(() => {
      if (typeof window.YLCart?.close === "function") window.YLCart.close();
      if (typeof window.YLCart?.clear === "function") window.YLCart.clear();
      const sel = document.getElementById("pdpSubscribeInterval");
      if (sel) {
        sel.value = "every-60-days";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      }
      const stickyBtn = document.querySelector("#pdpStickyBar .pdp-sticky-add-btn");
      if (stickyBtn) stickyBtn.click();
    });
    await page.waitForSelector(".yl-cart-sub-disclosure", { timeout: 5000 });
    const stickySubState = await page.evaluate((subProductId) => {
      const items = window.YLCart?.items?.() || [];
      const stored = JSON.parse(localStorage.getItem("yl-cart-v1") || "{}");
      if (typeof window.YLCart?.close === "function") window.YLCart.close();
      const onceRadio = document.querySelector('input[name="pdpPurchaseMode"][value="once"]');
      if (onceRadio) {
        onceRadio.checked = true;
        onceRadio.dispatchEvent(new Event("change", { bubbles: true }));
      }
      const addBtn = document.getElementById("pdpAddToCart");
      const buyBtn = document.getElementById("pdpBuyNow");
      const stickyBtn = document.querySelector("#pdpStickyBar .pdp-sticky-add-btn");
      return {
        hasSubItem: items.some((i) => i.id === subProductId && i.subscribe === true),
        subscribeInterval: stored.subscribeInterval || "",
        restoredOnce:
          !addBtn?.hasAttribute("data-item-subscribe") &&
          !stickyBtn?.hasAttribute("data-item-subscribe") &&
          addBtn?.textContent?.trim() === "Add to Cart" &&
          stickyBtn?.textContent?.trim() === "Add to Cart" &&
          Boolean(buyBtn && !buyBtn.hidden)
      };
    }, SUB_PRODUCT.id);
    check(
      "Sticky bar CTA adds subscribed item with updated 60-day cadence",
      stickySubState.hasSubItem && stickySubState.subscribeInterval === "every-60-days",
      JSON.stringify(stickySubState)
    );
    check(
      "Switching back to one-time restores primary CTA, sticky CTA, and #pdpBuyNow",
      stickySubState.restoredOnce,
      JSON.stringify(stickySubState)
    );

    // 2. Quiz Email My Routine
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(`${baseUrl}/shop.html?quiz=${encodeURIComponent(QUIZ_PARAM)}`, {
      waitUntil: "networkidle2"
    });
    await page.waitForSelector("#quizEmailRoutineBtn", { timeout: 5000 });
    await page.click("#quizEmailRoutineBtn");
    await page.waitForSelector("#quizEmailForm", { timeout: 5000 });
    await page.type("#quizEmailInput", "routine@example.com");

    // Quiz Email error recovery
    quizEmailFail = true;
    await page.click('#quizEmailForm button[type="submit"]');
    await page.waitForFunction(
      () =>
        (document.querySelector("#quizEmailStatus")?.textContent || "").includes(
          "Routine email temporarily unavailable"
        ),
      { timeout: 5000 }
    );
    const quizBtnEnabledAfterErr = await page.$eval(
      '#quizEmailForm button[type="submit"]',
      (el) => !el.disabled
    );
    check("Quiz Email My Routine re-enables submit after 500 error", quizBtnEnabledAfterErr);

    // Quiz Email happy path
    quizEmailFail = false;
    await page.click('#quizEmailForm button[type="submit"]');
    await page.waitForFunction(
      () =>
        (document.querySelector("#quizEmailStatus")?.textContent || "").includes("Routine sent"),
      { timeout: 5000 }
    );
    check(
      "Quiz Email My Routine lazily loads, recovers from error, and submits",
      quizEmailRequests.length >= 2
    );

    // Mobile quiz email layout assertions (fe57501c) at 320x568 and 390x844
    for (const vp of [
      { width: 320, height: 568 },
      { width: 390, height: 844 }
    ]) {
      await page.setViewport(vp);
      await page.mouse.move(0, 0);
      await page.waitForFunction(
        () => {
          const btn = document.querySelector('#quizEmailForm button[type="submit"]');
          if (!btn) return false;
          const t = getComputedStyle(btn).transform;
          return !t || t === "none";
        },
        { timeout: 3000 }
      );
      const metrics = await page.evaluate(() => {
        const inp = document.querySelector("#quizEmailInput");
        const submit = document.querySelector('#quizEmailForm button[type="submit"]');
        const emailBtn = document.querySelector("#quizEmailRoutineBtn");
        const retakeBtn = document.querySelector("#quizRetakeBtn");
        const shareBtn = document.querySelector("#quizShareBtn");
        const inpRect = inp ? inp.getBoundingClientRect() : null;
        const submitRect = submit ? submit.getBoundingClientRect() : null;
        const emailBtnRect = emailBtn ? emailBtn.getBoundingClientRect() : null;
        const fontSize = inp ? parseFloat(getComputedStyle(inp).fontSize) : 0;

        const clearance = (a, b) => {
          if (!a || !b) return null;
          if (b.bottom <= a.top + 0.5) return a.top - b.bottom;
          if (a.bottom <= b.top + 0.5) return b.top - a.bottom;
          if (b.right <= a.left + 0.5) return a.left - b.right;
          if (a.right <= b.left + 0.5) return b.left - a.right;
          return -Math.min(
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top),
            Math.min(a.right, b.right) - Math.max(a.left, b.left)
          );
        };

        return {
          inputHeight: inpRect ? inpRect.height : 0,
          inputFontSize: fontSize,
          retakeGap: retakeBtn ? clearance(emailBtnRect, retakeBtn.getBoundingClientRect()) : null,
          shareGap: shareBtn ? clearance(emailBtnRect, shareBtn.getBoundingClientRect()) : null,
          rowGap: clearance(inpRect, submitRect),
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
        };
      });
      const label = `${vp.width}x${vp.height}`;
      check(
        `Quiz email input height >= 44px at ${label}`,
        metrics.inputHeight >= 44,
        `${metrics.inputHeight.toFixed(1)}px`
      );
      check(
        `Quiz email input font-size >= 16px at ${label}`,
        metrics.inputFontSize >= 16,
        `${metrics.inputFontSize.toFixed(2)}px`
      );
      if (metrics.retakeGap !== null) {
        check(
          `#quizEmailRoutineBtn clears #quizRetakeBtn by >= 8px at ${label}`,
          metrics.retakeGap >= 8,
          `${metrics.retakeGap.toFixed(1)}px`
        );
      }
      if (metrics.shareGap !== null) {
        check(
          `#quizEmailRoutineBtn clears #quizShareBtn by >= 8px at ${label}`,
          metrics.shareGap >= 8,
          `${metrics.shareGap.toFixed(1)}px`
        );
      }
      check(
        `.quiz-email-row maintains >= 8px gap between input and submit at ${label}`,
        metrics.rowGap !== null && metrics.rowGap >= 8,
        metrics.rowGap === null ? "missing elements" : `${metrics.rowGap.toFixed(1)}px`
      );
      check(
        `Quiz email form has zero horizontal overflow at ${label}`,
        metrics.overflow <= 1,
        String(metrics.overflow)
      );
    }

    // 3. Orders Portal Active Subscriptions, Skip/Cadence Controls & Billing Portal
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(`${baseUrl}/orders.html?token=test-token-123`, { waitUntil: "networkidle2" });
    await page.waitForSelector("#ordersSubscriptionsSection", { timeout: 5000 });
    const subText = await page.$eval("#ordersSubscriptionsSection", (el) => el.textContent);
    check(
      "Orders Portal renders Active Subscriptions & Update payment method button",
      subText.includes(SUB_PRODUCT.name) && subText.includes("Update payment method"),
      subText
    );

    // Touch targets >= 44px on subscription controls
    const controlHeights = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          "#ordersSubscriptionsSection select, #ordersSubscriptionsSection button"
        )
      )
        .filter((el) => el.offsetParent !== null)
        .map((el) => Math.round(el.getBoundingClientRect().height))
    );
    check(
      "Subscription controls meet 44px minimum touch target height",
      controlHeights.length >= 3 && controlHeights.every((h) => h >= 44),
      JSON.stringify(controlHeights)
    );

    // Cadence selector switch
    await page.select(".orders-sub-select", "every-60-days");
    await page.waitForFunction(
      () =>
        (document.querySelector(".orders-sub-feedback")?.textContent || "").includes(
          "Every 60 days"
        ),
      { timeout: 5000 }
    );
    check(
      "Orders Portal cadence selector updates cadence and announces confirmation",
      await page.$eval(".orders-sub-select", (el) => el.value === "every-60-days")
    );

    // 2-click skip next shipment flow
    await page.click(".orders-sub-skip-btn");
    await page.waitForSelector(".orders-sub-confirm:not([hidden])", { timeout: 5000 });
    await page.click(".orders-sub-confirm-btn");
    await page.waitForFunction(
      () =>
        (document.querySelector(".orders-sub-feedback")?.textContent || "").includes(
          "Apr 14, 2027"
        ),
      { timeout: 5000 }
    );
    const updatedDate = await page.$eval(".orders-sub-next-date", (el) => el.textContent);
    check(
      "Orders Portal 2-click skip updates next shipment date immediately",
      updatedDate === "Apr 14, 2027",
      updatedDate
    );

    // Billing portal error recovery
    billingPortalFail = true;
    await page.click("#ordersBillingPortalBtn");
    await page.waitForFunction(
      () =>
        (document.querySelector("#ordersSubStatus")?.textContent || "").includes(
          "Billing portal unavailable"
        ),
      { timeout: 5000 }
    );
    const portalBtnEnabledAfterErr = await page.$eval(
      "#ordersBillingPortalBtn",
      (el) => !el.disabled
    );
    check("Orders Billing Portal re-enables button on 500 error", portalBtnEnabledAfterErr);
    check(
      "Orders Billing Portal sends Bearer session token header",
      billingPortalRequests[0]?.authorization === "Bearer sess_test_123",
      billingPortalRequests[0]?.authorization || "missing"
    );

    // Billing portal happy path redirect
    billingPortalFail = false;
    await Promise.all([
      page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 5000 }),
      page.click("#ordersBillingPortalBtn")
    ]);
    check(
      "Orders Billing Portal redirects to returned URL on success",
      page.url() === `${baseUrl}/orders.html?portal=ok`,
      page.url()
    );

    // 4. Cart Drawer Subscribe & Save & Mixed-Cart Checkout (deterministic fixture catalog)
    await page.close();
    const cartPage = await browser.newPage();
    cartPage.on("pageerror", (e) => errors.push(String(e)));

    const fixtureBaseUrl = fixtureServer.baseUrl;
    const fixtureSubProd = (fixtureServer.catalog.products || []).find(
      (p) =>
        p &&
        p.id !== "yallternative-gift-card" &&
        p.inStock !== false &&
        !p.comingSoon &&
        !p.soldOut &&
        SUB_CATS.has(String(p.category || "").toLowerCase())
    );
    if (!fixtureSubProd) {
      throw new Error("No subscribable in-stock product found in fixture catalog");
    }
    const fixtureOneTimeProd = selectApparelProduct(fixtureServer.catalog);
    const fixtureGiftCard = selectGiftCardProduct(fixtureServer.catalog);
    const subProdPricing = resolveProductPricing(fixtureSubProd);
    const oneTimePricing = resolveProductPricing(fixtureOneTimeProd);
    const expectedSubUnitCents = Math.max(50, Math.round(subProdPricing.unitPrice * 100 * 0.9));
    const expectedSubUnitPrice = formatCatalogPrice(expectedSubUnitCents / 100);
    const expectedSavingsStr = formatCatalogPrice(
      (Math.round(subProdPricing.unitPrice * 100) - expectedSubUnitCents) / 100
    );

    const mixedCheckoutRequests = [];
    let mixedCheckoutFail = false;

    await cartPage.setRequestInterception(true);
    cartPage.on("request", (req) => {
      const u = req.url();
      if (u.includes("/api/subscribe-checkout")) {
        mixedCheckoutRequests.push(JSON.parse(req.postData() || "{}"));
        if (mixedCheckoutFail) {
          return req.respond({
            status: 500,
            contentType: "application/json",
            body: JSON.stringify({ ok: false, error: "Mixed subscription checkout unavailable." })
          });
        }
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            url: `${fixtureBaseUrl}/thank-you.html?subscription=mixed`
          })
        });
      }
      if (u === `${fixtureBaseUrl}/thank-you.html?subscription=mixed`) {
        return req.respond({
          status: 200,
          contentType: "text/html",
          body: "<!doctype html><head><style>@view-transition{navigation:auto}</style><title>Mixed Subscribed</title></head><body><h1>Mixed subscription started</h1></body>"
        });
      }
      return req.continue();
    });

    await cartPage.setViewport({ width: 1280, height: 800 });
    await cartPage.goto(`${fixtureBaseUrl}/shop.html`, { waitUntil: "networkidle2" });
    await cartPage.waitForFunction(() => Boolean(window.YLCart && window.YLCart.add), {
      timeout: 5000
    });

    // Seed mixed cart (1 eligible subscribable item + 1 non-subscribable apparel item)
    await cartPage.evaluate(
      (subItem, oneTimeItem) => {
        window.YLCart.clear();
        window.YLCart.add(subItem);
        window.YLCart.add(oneTimeItem);
        window.YLCart.open();
      },
      {
        id: fixtureSubProd.id,
        name: fixtureSubProd.name,
        category: fixtureSubProd.category,
        price: fixtureSubProd.price,
        variantLabel: subProdPricing.defaultOption ? subProdPricing.defaultOption.label : "",
        variantDelta: subProdPricing.delta,
        image: fixtureSubProd.image
      },
      {
        id: fixtureOneTimeProd.id,
        name: fixtureOneTimeProd.name,
        category: fixtureOneTimeProd.category,
        price: fixtureOneTimeProd.price,
        variantLabel: oneTimePricing.defaultOption ? oneTimePricing.defaultOption.label : "",
        variantDelta: oneTimePricing.delta,
        image: fixtureOneTimeProd.image
      }
    );

    await cartPage.waitForSelector(".yl-cart-sub-upgrade", { visible: true, timeout: 5000 });
    const initialSubSlotCount = await cartPage.$$eval(".yl-cart-sub-slot", (els) => els.length);
    check(
      "Cart drawer renders Subscribe & Save control only on eligible line",
      initialSubSlotCount === 1,
      String(initialSubSlotCount)
    );

    // Toggle Subscribe & Save ON for eligible item
    await cartPage.click('.yl-cart-sub-upgrade[data-cart-action="toggle-subscribe"]');
    await cartPage.waitForSelector(
      'button[role="switch"][aria-checked="true"][data-cart-action="toggle-subscribe"]',
      { visible: true, timeout: 5000 }
    );
    const activeDomState = await cartPage.evaluate(() => {
      const strike = document.querySelector(".yl-cart-line--sub .yl-cart-price-strike");
      const lineTotal = document.querySelector(".yl-cart-line--sub .yl-cart-line-total");
      const pill = document.querySelector(".yl-cart-line--sub .yl-cart-sub-save-pill");
      const note = document.querySelector(".yl-cart-sub-schedule-note");
      const savings = document.querySelector(".yl-cart-sub-savings-line");
      const pickupCb = document.querySelector("#yl-cart-pickup-checkbox");
      const pickupNote = document.querySelector("#yl-cart-pickup-sub-note");
      return {
        strikeText: strike ? strike.textContent.trim() : "",
        lineTotalText: lineTotal ? lineTotal.textContent.trim() : "",
        pillText: pill ? pill.textContent.trim() : "",
        noteText: note ? note.textContent.trim() : "",
        savingsText: savings ? savings.textContent.trim() : "",
        pickupDisabled: pickupCb ? pickupCb.disabled : false,
        pickupDescribedBy: pickupCb ? pickupCb.getAttribute("aria-describedby") || "" : "",
        pickupNoteText: pickupNote ? pickupNote.textContent.trim() : ""
      };
    });
    check(
      `Cart drawer shows struck-through base price, discounted total (${expectedSubUnitPrice}), and Save 10% pill`,
      activeDomState.strikeText === subProdPricing.formattedPrice &&
        activeDomState.lineTotalText === expectedSubUnitPrice &&
        activeDomState.pillText.includes("10%"),
      JSON.stringify(activeDomState)
    );
    check(
      "Cart drawer renders shared schedule note and 10% savings footer row",
      activeDomState.noteText.includes("share one delivery schedule") &&
        activeDomState.savingsText.includes(expectedSavingsStr),
      JSON.stringify(activeDomState)
    );
    check(
      "Cart drawer disables #yl-cart-pickup-checkbox with aria-describedby helper when subscribed",
      activeDomState.pickupDisabled &&
        activeDomState.pickupDescribedBy === "yl-cart-pickup-sub-note" &&
        activeDomState.pickupNoteText.includes("local market pickup"),
      JSON.stringify(activeDomState)
    );

    // Change cadence to every-60-days
    await cartPage.select(".yl-cart-sub-interval", "every-60-days");
    await cartPage.waitForFunction(
      () => document.querySelector(".yl-cart-sub-interval")?.value === "every-60-days",
      { timeout: 5000 }
    );
    const persistedInterval = await cartPage.evaluate(() => {
      try {
        return JSON.parse(localStorage.getItem("yl-cart-v1") || "{}").subscribeInterval || "";
      } catch {
        return "";
      }
    });
    check(
      "Cart drawer cadence change updates selector and persists every-60-days",
      persistedInterval === "every-60-days",
      persistedInterval
    );

    // Mobile overflow check with cart drawer and Subscribe & Save controls expanded
    for (const vp of [
      { width: 390, height: 844 },
      { width: 320, height: 568 }
    ]) {
      await cartPage.setViewport(vp);
      const overflowMetrics = await cartPage.evaluate(() => {
        const drawer = document.querySelector("#yl-cart-drawer");
        const items = document.querySelector("#yl-cart-items");
        return {
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          drawerOverflow: drawer ? drawer.scrollWidth - drawer.clientWidth : 0,
          itemsOverflow: items ? items.scrollWidth - items.clientWidth : 0
        };
      });
      const vpLabel = `${vp.width}x${vp.height}`;
      check(
        `Cart drawer Subscribe & Save has zero mobile overflow at ${vpLabel}`,
        overflowMetrics.docOverflow <= 1 &&
          overflowMetrics.drawerOverflow <= 1 &&
          overflowMetrics.itemsOverflow <= 1,
        JSON.stringify(overflowMetrics)
      );
    }

    // 320x568 subscription discount row & savings pill containment across EN/ES and dark/light themes
    await cartPage.setViewport({ width: 320, height: 568 });
    for (const lang of ["en", "es"]) {
      await cartPage.evaluate(async (targetLang) => {
        if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
          await window.YL_TRANSLATOR.setLanguage(targetLang);
        }
      }, lang);
      await cartPage.waitForFunction(
        (expectedLang) => {
          const pill = document.querySelector(".yl-cart-line--sub .yl-cart-sub-save-pill");
          if (!pill) return false;
          const text = pill.textContent.trim();
          return expectedLang === "es" ? text.includes("Ahorra") : text.includes("Save");
        },
        { timeout: 5000 },
        lang
      );
      for (const theme of ["dark", "light"]) {
        await cartPage.evaluate((targetTheme) => {
          document.documentElement.setAttribute("data-theme", targetTheme);
        }, theme);
        const containment = await cartPage.evaluate(() => {
          const drawer = document.querySelector("#yl-cart-drawer");
          const pill = document.querySelector(".yl-cart-line--sub .yl-cart-sub-save-pill");
          const drawerRect = drawer ? drawer.getBoundingClientRect() : null;
          const pillRect = pill ? pill.getBoundingClientRect() : null;
          return {
            drawerScrollWidth: drawer ? drawer.scrollWidth : 0,
            drawerClientWidth: drawer ? drawer.clientWidth : 0,
            pillText: pill ? pill.textContent.trim() : "",
            pillLeft: pillRect ? Math.round(pillRect.left * 10) / 10 : -1,
            pillRight: pillRect ? Math.round(pillRect.right * 10) / 10 : -1,
            drawerLeft: drawerRect ? Math.round(drawerRect.left * 10) / 10 : -1,
            drawerRight: drawerRect ? Math.round(drawerRect.right * 10) / 10 : -1
          };
        });
        check(
          `Cart drawer Subscribe & Save pill stays inside drawer at 320x568 (${lang}/${theme})`,
          containment.drawerScrollWidth <= containment.drawerClientWidth &&
            containment.pillRight > 0 &&
            containment.pillLeft >= containment.drawerLeft - 0.5 &&
            containment.pillRight <= containment.drawerRight + 0.5,
          JSON.stringify(containment)
        );
      }
    }
    await cartPage.evaluate(async () => {
      document.documentElement.removeAttribute("data-theme");
      if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
        await window.YL_TRANSLATOR.setLanguage("en");
      }
    });
    await cartPage.waitForFunction(
      () => {
        const pill = document.querySelector(".yl-cart-line--sub .yl-cart-sub-save-pill");
        return Boolean(pill && pill.textContent.trim().includes("Save"));
      },
      { timeout: 5000 }
    );

    // Conflict guards: pickup conflict & gift-card conflict
    await cartPage.setViewport({ width: 1280, height: 800 });
    await cartPage.click('button[role="switch"][data-cart-action="toggle-subscribe"]');
    await cartPage.waitForSelector(".yl-cart-sub-upgrade:not([disabled])", { timeout: 5000 });

    // Enable local market pickup -> upgrade button becomes disabled with pickup conflict helper
    const ensureOptionsOpen = async () => {
      const toggleSel = 'button[aria-controls="yl-cart-options-panel"]';
      const isOpen = await cartPage.$eval(
        toggleSel,
        (el) => el.getAttribute("aria-expanded") === "true"
      );
      if (!isOpen) {
        await cartPage.$eval(toggleSel, (el) =>
          el.scrollIntoView({ behavior: "instant", block: "center" })
        );
        await cartPage.click(toggleSel);
      }
      await cartPage.waitForFunction(
        () =>
          Boolean(
            document.querySelector('#yl-cart-options-panel label[for="yl-cart-pickup-checkbox"]')
          ),
        { timeout: 5000 }
      );
    };
    const clickPickupCheckbox = async () => {
      const sel = 'label[for="yl-cart-pickup-checkbox"]';
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await cartPage.$eval(sel, (el) =>
            el.scrollIntoView({ behavior: "instant", block: "center" })
          );
          await cartPage.click(sel);
          return;
        } catch (err) {
          if (attempt === 2 || !/detached from document/i.test(String(err?.message || err))) {
            throw err;
          }
          await cartPage.waitForSelector(sel, { timeout: 5000 });
        }
      }
    };
    await ensureOptionsOpen();
    await clickPickupCheckbox();
    await cartPage.waitForSelector(".yl-cart-sub-upgrade[disabled]", { timeout: 5000 });
    const pickupConflictState = await cartPage.evaluate(() => {
      const btn = document.querySelector(".yl-cart-sub-upgrade");
      const helpId = btn ? btn.getAttribute("aria-describedby") || "" : "";
      const helpEl = helpId ? document.getElementById(helpId) : null;
      return {
        disabled: btn ? btn.disabled : false,
        helpId,
        helpText: helpEl ? helpEl.textContent.trim() : ""
      };
    });
    check(
      "Local market pickup disables cart Subscribe & Save upgrade button with conflict helper",
      pickupConflictState.disabled &&
        pickupConflictState.helpId.startsWith("yl-sub-help-") &&
        pickupConflictState.helpText.includes("local market pickup"),
      JSON.stringify(pickupConflictState)
    );

    // Disable local pickup, add gift card -> upgrade button becomes disabled with gift-card conflict helper
    await ensureOptionsOpen();
    await clickPickupCheckbox();
    await cartPage.waitForSelector(".yl-cart-sub-upgrade:not([disabled])", { timeout: 5000 });
    await cartPage.evaluate((gc) => {
      window.YLCart.add({
        id: gc.id,
        name: gc.name,
        category: gc.category,
        isGiftCard: true,
        price: gc.price || 25,
        image: gc.image
      });
    }, fixtureGiftCard);
    await cartPage.waitForSelector(".yl-cart-sub-upgrade[disabled]", { timeout: 5000 });
    const gcConflictState = await cartPage.evaluate(() => {
      const btn = document.querySelector(".yl-cart-sub-upgrade");
      const helpId = btn ? btn.getAttribute("aria-describedby") || "" : "";
      const helpEl = helpId ? document.getElementById(helpId) : null;
      return {
        disabled: btn ? btn.disabled : false,
        helpId,
        helpText: helpEl ? helpEl.textContent.trim() : ""
      };
    });
    check(
      "Gift card in cart disables cart Subscribe & Save upgrade button with conflict helper",
      gcConflictState.disabled &&
        gcConflictState.helpId.startsWith("yl-sub-help-") &&
        gcConflictState.helpText.includes("gift card"),
      JSON.stringify(gcConflictState)
    );

    // Remove gift card, re-enable Subscribe & Save, and test mixed-cart checkout 500 recovery + redirect
    await cartPage.evaluate((gcId) => {
      const removeBtns = Array.from(document.querySelectorAll('[data-cart-action="remove"]'));
      const gcBtn = removeBtns.find((b) => (b.getAttribute("data-key") || "").startsWith(gcId));
      if (gcBtn) gcBtn.click();
    }, fixtureGiftCard.id);
    await cartPage.waitForSelector(".yl-cart-sub-upgrade:not([disabled])", { timeout: 5000 });
    await cartPage.click('.yl-cart-sub-upgrade[data-cart-action="toggle-subscribe"]');
    await cartPage.waitForSelector(
      'button[role="switch"][aria-checked="true"][data-cart-action="toggle-subscribe"]',
      { timeout: 5000 }
    );
    await cartPage.select(".yl-cart-sub-interval", "every-60-days");

    // Mixed-cart checkout 500 error recovery
    mixedCheckoutFail = true;
    await cartPage.click(".yl-cart-checkout");
    await cartPage.waitForFunction(
      () =>
        (document.querySelector('.yl-cart-error[role="alert"]')?.textContent || "").trim().length >
        0,
      { timeout: 5000 }
    );
    const cartCheckoutErrState = await cartPage.evaluate(() => {
      const errEl = document.querySelector('.yl-cart-error[role="alert"]');
      const btn = document.querySelector(".yl-cart-checkout");
      return {
        errorText: errEl ? errEl.textContent.trim() : "",
        btnEnabled: btn ? !btn.disabled : false
      };
    });
    check(
      "Mixed-cart checkout displays error alert and re-enables button on 500",
      cartCheckoutErrState.errorText.length > 0 && cartCheckoutErrState.btnEnabled,
      JSON.stringify(cartCheckoutErrState)
    );
    const mixedPayload = mixedCheckoutRequests[0] || {};
    const subLinePayload = (mixedPayload.items || []).find((i) => i.id === fixtureSubProd.id);
    const oneTimeLinePayload = (mixedPayload.items || []).find(
      (i) => i.id === fixtureOneTimeProd.id
    );
    check(
      "Mixed-cart checkout posts subscribed + one-time items to /api/subscribe-checkout without uiMode",
      subLinePayload?.subscribe === true &&
        oneTimeLinePayload &&
        oneTimeLinePayload.subscribe === undefined &&
        mixedPayload.subscribeInterval === "every-60-days" &&
        mixedPayload.intervalKey === "every-60-days" &&
        mixedPayload.uiMode === undefined,
      JSON.stringify(mixedPayload)
    );

    // Mixed-cart checkout happy path redirect
    mixedCheckoutFail = false;
    await Promise.all([
      cartPage.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 5000 }),
      cartPage.click(".yl-cart-checkout")
    ]);
    check(
      "Mixed-cart checkout redirects to returned checkout URL on success",
      cartPage.url() === `${fixtureBaseUrl}/thank-you.html?subscription=mixed`,
      cartPage.url()
    );
    await cartPage.close();

    check("Zero uncaught page errors across Phase 3 flows", errors.length === 0, errors.join("; "));
  } finally {
    if (browser) await browser.close();
    server.close();
    await fixtureServer.close();
  }
  console.log(`\nphase3-features.browser.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
