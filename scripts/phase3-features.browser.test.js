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
        return req.respond({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, id: "qa_new_1", status: "pending" })
        });
      }
      if (u.includes("/api/quiz-routine-email")) {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, sent: true })
        });
      }
      if (u.includes("/api/subscribe-checkout")) {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, url: `${baseUrl}/thank-you.html?subscription=1` })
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
                currentPeriodEnd: Date.now() + 86400000 * 30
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

    // 2. Quiz Email My Routine
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(`${baseUrl}/shop.html?quiz=${encodeURIComponent(QUIZ_PARAM)}`, {
      waitUntil: "networkidle2"
    });
    await page.waitForSelector("#quizEmailRoutineBtn", { timeout: 5000 });
    await page.click("#quizEmailRoutineBtn");
    await page.waitForSelector("#quizEmailForm", { timeout: 5000 });
    await page.type("#quizEmailInput", "routine@example.com");
    await page.click('#quizEmailForm button[type="submit"]');
    await page.waitForFunction(
      () =>
        (document.querySelector("#quizEmailStatus")?.textContent || "").includes("Routine sent"),
      { timeout: 5000 }
    );
    check("Quiz Email My Routine lazily loads and submits", true);

    // 3. Orders Portal Active Subscriptions
    await page.goto(`${baseUrl}/orders.html?token=test-token-123`, { waitUntil: "networkidle2" });
    await page.waitForSelector("#ordersSubscriptionsSection", { timeout: 5000 });
    const subText = await page.$eval("#ordersSubscriptionsSection", (el) => el.textContent);
    check(
      "Orders Portal renders Active Subscriptions & Manage Subscription button",
      subText.includes(SUB_PRODUCT.name) && subText.includes("Manage Subscription"),
      subText
    );

    check("Zero uncaught page errors across Phase 3 flows", errors.length === 0, errors.join("; "));
  } finally {
    if (browser) await browser.close();
    server.close();
  }
  console.log(`\nphase3-features.browser.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
