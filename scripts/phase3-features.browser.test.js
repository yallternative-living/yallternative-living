#!/usr/bin/env node
"use strict";

/**
 * End-to-end browser verification for Phase 3 features:
 *   1. Apothecary Quiz "Email My Routine" (lazy quiz-email.js)
 *   2. Interactive PDP Q&A (lazy pdp-qa.js + pdp-qa.css)
 *   3. PDP Subscribe-and-Save selector (lazy pdp-subscribe.js + pdp-subscribe.css)
 *   4. Orders Portal Active Subscriptions + Billing Portal (lazy orders-subscriptions.js)
 */

const fs = require("fs");
const path = require("path");
const { startStaticServer } = require("./serve.js");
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
    await page.click('input[name="pdpPurchaseMode"][value="subscribe"]');
    await page.waitForSelector("#pdpSubscribeControls:not([hidden])", { timeout: 5000 });
    const subPrice = await page.$eval("#pdpSubscribePrice", (el) => el.textContent.trim());
    check(
      `PDP Subscribe-and-Save displays 10% discounted price (${EXPECTED_SUB_PRICE})`,
      subPrice === EXPECTED_SUB_PRICE,
      subPrice
    );

    // Change variant (when multiple exist) and quantity before clicking #pdpSubscribeBtn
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
    await page.$eval("#pdpSubscribeBtn", (el) =>
      el.scrollIntoView({ behavior: "instant", block: "center" })
    );
    const subBtnLabel = await page.$eval("#pdpSubscribeBtn", (el) => el.textContent.trim());
    check(
      "PDP Subscribe-and-Save button reads 'Add Subscription to Cart'",
      subBtnLabel === "Add Subscription to Cart",
      subBtnLabel
    );
    await page.click("#pdpSubscribeBtn");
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
      "Orders Portal renders Active Subscriptions & Manage payment & cancel button",
      subText.includes(SUB_PRODUCT.name) && subText.includes("Manage payment & cancel"),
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

    check("Zero uncaught page errors across Phase 3 flows", errors.length === 0, errors.join("; "));
  } finally {
    if (browser) await browser.close();
    server.close();
  }
  console.log(`\nphase3-features.browser.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
