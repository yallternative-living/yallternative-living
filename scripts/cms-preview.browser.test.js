/* eslint-env node */
/* global window, document, localStorage, StorageEvent */
/**
 * @fileoverview Browser integration test for Sveltia CMS live preview template
 * and the integrated Orders & Fulfillment workspace inside /admin/.
 *
 * Verifies that:
 * 1. Sveltia CMS loads admin/index.html with preview-templates.js and fulfillment.js
 *    cleanly without CSP or runtime errors.
 * 2. Signed-out clicks open the integrated workspace with 0 API calls, set
 *    background siblings `inert`, trap Tab focus inside the dialog, and close
 *    cleanly on Escape.
 * 3. Real epoch-millisecond `orders.created` timestamps render valid 4-digit years
 *    (regression guard against multiplying ms by 1000 into year 57,876).
 * 4. Friendly inline validation catches bare tracking numbers instead of https:// links.
 * 5. Both PaymentIntent orders and $0 (payment_intent: null) orders fulfill cleanly,
 *    and signing out mid-flight aborts/discards late API responses so customer PII
 *    never re-paints onto the signed-out screen.
 * 6. Visiting legacy /admin/fulfillment.html redirects cleanly to /admin/?panel=fulfillment.
 */

const puppeteer = require("puppeteer");
const fs = require("fs");
const path = require("path");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT_DIR = path.resolve(__dirname, "..");
const PORT = 8105;

let server;
let browser;

const apiLog = {
  listCalls: 0,
  fulfillCalls: []
};

let listDelayMs = 0;

let mockOrders = [
  {
    session_id: "cs_live_a1b2c3_order1",
    payment_intent: "pi_3MockOrderOne111",
    email: "buyer+<b>xss</b>@example.com",
    // Real D1 epoch milliseconds (2025-11-26) — guards against ms * 1000 bug!
    created: 1764200000000,
    amount_total: 4200,
    currency: "usd",
    status: "processing",
    line_items_json: JSON.stringify([{ name: "Frankincense Salve", variant: "2 oz", quantity: 2 }])
  },
  {
    session_id: "cs_live_zero_gc_order2",
    payment_intent: null,
    email: "giftcard@example.com",
    created: 1764210000000,
    amount_total: 0,
    currency: "usd",
    status: "processing",
    line_items_json: JSON.stringify([{ name: "Lavender Soak", quantity: 1 }])
  }
];

function startServer() {
  const headersFile = fs.readFileSync(path.join(ROOT_DIR, "_headers"), "utf8");
  const match = headersFile.match(/\/admin\/\*\s*\n\s*Content-Security-Policy:\s*(.+)/);
  if (!match || !match[1].trim()) {
    return Promise.reject(new Error("_headers has no Content-Security-Policy for /admin/*"));
  }
  const adminCsp = match[1].trim();
  server = createStaticServer(ROOT_DIR, {
    headers: (info) =>
      info.pathname.startsWith("/admin") ? { "Content-Security-Policy": adminCsp } : {},
    onRequest(req, res, ctx) {
      if (ctx.pathname === "/api/unfulfilled-orders" && req.method === "GET") {
        apiLog.listCalls += 1;
        const auth = req.headers.authorization || "";
        const respond = () => {
          if (auth !== "Bearer gho_test_valid_token") {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Sign in to the CMS with GitHub first." }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ orders: mockOrders, truncated: false }));
        };
        if (listDelayMs > 0) {
          setTimeout(respond, listDelayMs);
        } else {
          respond();
        }
        return true;
      }
      if (ctx.pathname === "/api/fulfill-order" && req.method === "POST") {
        let raw = "";
        req.on("data", (chunk) => {
          raw += chunk;
        });
        req.on("end", () => {
          const auth = req.headers.authorization || "";
          let body = {};
          try {
            body = JSON.parse(raw || "{}");
          } catch (_) {
            body = {};
          }
          apiLog.fulfillCalls.push({ auth, body });
          if (auth !== "Bearer gho_test_valid_token") {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Unauthorized" }));
            return;
          }
          mockOrders = mockOrders.filter((o) =>
            body.payment_intent
              ? o.payment_intent !== body.payment_intent
              : o.session_id !== body.session_id
          );
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ success: true }));
        });
        return true;
      }
      return false;
    }
  });
  return listenLoopback(server, PORT);
}

async function run() {
  console.log("Starting Sveltia CMS Live Preview & Unified Fulfillment Browser Test...");
  await startServer();

  const errors = [];
  try {
    browser = await puppeteer.launch({
      headless: "new",
      args: ["--no-sandbox", "--disable-setuid-sandbox"]
    });

    const page = await browser.newPage();
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        errors.push(`Console Error: ${msg.text()}`);
      }
    });
    page.on("pageerror", (err) => {
      errors.push(`Page Error: ${err.message}`);
    });

    console.log("  Navigating to /admin/index.html...");
    await page.goto(`http://localhost:${PORT}/admin/index.html`, {
      waitUntil: "networkidle2",
      timeout: 20000
    });

    // 1. Verify Sveltia CMS globals
    const registration = await page.evaluate(() => ({
      hasCMS: typeof window.CMS !== "undefined",
      hasCreateClass: typeof window.createClass === "function",
      hasH: typeof window.h === "function"
    }));
    if (!registration.hasCMS || !registration.hasCreateClass || !registration.hasH) {
      throw new Error(`Missing expected Sveltia CMS globals: ${JSON.stringify(registration)}`);
    }
    console.log("  ✓ Sveltia CMS globals and helper functions present");

    // 2. Signed-out open -> 0 API calls, background inert, Tab trapped, Escape closes
    await page.click("#fulfillment-toggle");
    await page.waitForSelector("#fulfillment-workspace:not([hidden])", { timeout: 5000 });
    const modalState = await page.evaluate(() => {
      const toggle = document.getElementById("fulfillment-toggle");
      const appText = document.getElementById("app").textContent;
      return {
        toggleInert: Boolean(toggle && toggle.inert),
        appText
      };
    });
    if (!modalState.appText.includes("Sign in to view orders") || !modalState.toggleInert) {
      throw new Error(`Unexpected signed-out modal state: ${JSON.stringify(modalState)}`);
    }
    if (apiLog.listCalls !== 0) {
      throw new Error(`Signed-out open should make 0 API calls, made ${apiLog.listCalls}`);
    }
    for (let i = 0; i < 8; i++) await page.keyboard.press("Tab");
    const focusInsideDialog = await page.evaluate(() => {
      const ws = document.getElementById("fulfillment-workspace");
      return Boolean(ws && ws.contains(document.activeElement));
    });
    if (!focusInsideDialog) {
      throw new Error("Tab focus escaped outside #fulfillment-workspace");
    }
    await page.keyboard.press("Escape");
    const restoredAfterEsc = await page.evaluate(() => ({
      hidden: document.getElementById("fulfillment-workspace").hidden,
      toggleInert: Boolean(document.getElementById("fulfillment-toggle").inert)
    }));
    if (!restoredAfterEsc.hidden || restoredAfterEsc.toggleInert) {
      throw new Error(
        `Escape close did not restore background state: ${JSON.stringify(restoredAfterEsc)}`
      );
    }
    console.log(
      "  ✓ Signed-out dialog makes 0 API calls, sets background inert, traps Tab, closes on Escape"
    );

    // 3. Sign in -> live badge = 2, real ms dates render valid 2025 year (never 57876)
    await page.evaluate(() => {
      localStorage.setItem(
        "sveltia-cms.user",
        JSON.stringify({ login: "savanna", token: "gho_test_valid_token" })
      );
      window.dispatchEvent(new StorageEvent("storage", { key: "sveltia-cms.user" }));
    });
    await page.waitForFunction(
      () => {
        const b = document.getElementById("fulfillment-badge");
        return b && !b.hidden && b.textContent.trim() === "2";
      },
      { timeout: 5000 }
    );

    await page.click("#fulfillment-toggle");
    await page.waitForSelector("#app .card", { timeout: 5000 });

    const cardsInfo = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll("#app .card"));
      const injectedBold = document.querySelector("#app .card-header b");
      return {
        count: cards.length,
        hasInjectedHtml: Boolean(injectedBold),
        firstHeader: cards[0] ? cards[0].querySelector(".card-header").textContent : "",
        firstDate: cards[0] ? cards[0].querySelector(".order-date").textContent : ""
      };
    });
    if (
      cardsInfo.count !== 2 ||
      cardsInfo.hasInjectedHtml ||
      !cardsInfo.firstHeader.includes("<b>xss</b>") ||
      !cardsInfo.firstDate.includes("2025") ||
      cardsInfo.firstDate.includes("57876")
    ) {
      throw new Error(`Order card render/date/escaping check failed: ${JSON.stringify(cardsInfo)}`);
    }
    console.log("  ✓ Epoch-ms dates render cleanly in 2025 and customer HTML is escaped");

    // 3b. Quick order filter (#fulfillment-filter) & Copy email button
    const filterVisible = await page.$eval("#fulfillment-filter-bar", (el) => !el.hidden);
    if (!filterVisible) {
      throw new Error("Expected #fulfillment-filter-bar to appear when 2+ orders are waiting");
    }
    // Red-team regression: searching raw JSON property keys like "quantity" must NOT match orders!
    await page.type("#fulfillment-filter", "quantity");
    const jsonKeyMatches = await page.evaluate(
      () => Array.from(document.querySelectorAll("#app .card")).filter((c) => !c.hidden).length
    );
    if (jsonKeyMatches !== 0) {
      throw new Error(`Expected 0 matches for raw JSON key "quantity", got ${jsonKeyMatches}`);
    }
    await page.$eval("#fulfillment-filter", (el) => {
      el.value = "";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.type("#fulfillment-filter", "giftcard@example.com");
    const filteredCounts = await page.evaluate(() => ({
      visibleCards: Array.from(document.querySelectorAll("#app .card")).filter((c) => !c.hidden)
        .length,
      countLabel: document.getElementById("fulfillment-filter-count").textContent.trim(),
      hasCopyBtn: Boolean(document.querySelector("#app .card .btn-copy-email"))
    }));
    if (
      filteredCounts.visibleCards !== 1 ||
      filteredCounts.countLabel !== "Showing 1 of 2" ||
      !filteredCounts.hasCopyBtn
    ) {
      throw new Error(
        `Fulfillment order filter/copy check failed: ${JSON.stringify(filteredCounts)}`
      );
    }
    await page.$eval("#fulfillment-filter", (el) => {
      el.value = "";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    console.log("  ✓ Order filter narrows results live and Copy email button renders cleanly");

    // 4. Bare tracking number gives friendly inline error (zero POST)
    await page.type('#app .card:first-child input[name="tracking"]', "9400111899223344556677");
    await page.click('#app .card:first-child button[type="submit"]');
    const inlineErr = await page.$eval("#app .card:first-child .card-error", (el) => ({
      hidden: el.hidden,
      text: el.textContent
    }));
    if (
      inlineErr.hidden ||
      !inlineErr.text.includes("https://") ||
      apiLog.fulfillCalls.length !== 0
    ) {
      throw new Error(
        `Expected friendly https:// hint on bare tracking number: ${JSON.stringify(inlineErr)}`
      );
    }
    console.log("  ✓ Bare tracking number shows friendly https:// inline error without submitting");

    // 5. Replace with valid URL and fulfill first (PaymentIntent) order
    await page.$eval('#app .card:first-child input[name="tracking"]', (el) => {
      el.value = "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400100000000000000000";
    });
    await page.click('#app .card:first-child button[type="submit"]');
    await page.waitForFunction(() => document.querySelectorAll("#app .card").length === 1, {
      timeout: 5000
    });
    const badgeAfterFirst = await page.$eval("#fulfillment-badge", (el) => el.textContent.trim());
    if (
      badgeAfterFirst !== "1" ||
      apiLog.fulfillCalls[0].body.payment_intent !== "pi_3MockOrderOne111"
    ) {
      throw new Error(`First order fulfillment check failed: badge=${badgeAfterFirst}`);
    }

    // 6. Fulfill second ($0 / payment_intent: null) order via session_id fallback
    await page.click('#app .card:first-child button[type="submit"]');
    await page.waitForFunction(() => document.querySelectorAll("#app .card").length === 0, {
      timeout: 5000
    });
    if (
      apiLog.fulfillCalls.length !== 2 ||
      apiLog.fulfillCalls[1].body.session_id !== "cs_live_zero_gc_order2" ||
      apiLog.fulfillCalls[1].body.payment_intent
    ) {
      throw new Error(
        `$0 order session_id fulfillment failed: ${JSON.stringify(apiLog.fulfillCalls[1])}`
      );
    }
    console.log("  ✓ Both PaymentIntent and $0 (session_id) orders fulfill cleanly");

    // 7. In-flight fetch race on sign-out (red-team P1 #4): late response must NOT re-paint PII!
    mockOrders = [
      {
        session_id: "cs_live_secret_race",
        payment_intent: "pi_3RaceTest999",
        email: "secret-pii@example.com",
        created: 1764220000000,
        amount_total: 5500,
        currency: "usd",
        status: "processing",
        line_items_json: JSON.stringify([{ name: "Sleep Salve", quantity: 1 }])
      }
    ];
    listDelayMs = 200;
    await page.click("#fulfillment-refresh");
    // Sign out immediately while the 200ms fetch is still in flight
    await page.evaluate(() => {
      localStorage.setItem("sveltia-cms.user", "{}");
      window.dispatchEvent(new StorageEvent("storage", { key: "sveltia-cms.user" }));
    });
    await new Promise((r) => setTimeout(r, 380));
    listDelayMs = 0;

    const afterRace = await page.evaluate(() => ({
      appText: document.getElementById("app").textContent,
      badgeHidden: document.getElementById("fulfillment-badge").hidden
    }));
    if (afterRace.appText.includes("secret-pii@example.com") || !afterRace.badgeHidden) {
      throw new Error(
        `In-flight fetch re-painted PII after sign-out: ${JSON.stringify(afterRace)}`
      );
    }
    console.log("  ✓ In-flight fetch aborted/discarded on sign-out (zero PII re-paint)");

    // 8. Legacy /admin/fulfillment.html redirects into unified /admin/?panel=fulfillment
    await page.goto(`http://localhost:${PORT}/admin/fulfillment.html`, {
      waitUntil: "networkidle2",
      timeout: 20000
    });
    await page.waitForSelector("#fulfillment-workspace:not([hidden])", { timeout: 5000 });
    if (!page.url().includes("/admin/?panel=fulfillment")) {
      throw new Error(`Expected redirect to /admin/?panel=fulfillment, got ${page.url()}`);
    }
    console.log(
      "  ✓ Legacy /admin/fulfillment.html redirects cleanly into unified /admin/?panel=fulfillment"
    );

    // 9. Zero unexpected console errors
    const criticalErrors = errors.filter(
      (e) => !e.includes("githubstatus.com") && !e.includes("manifest")
    );
    if (criticalErrors.length > 0) {
      throw new Error(`Encountered browser errors:\n${criticalErrors.join("\n")}`);
    }
    console.log("  ✓ No console or runtime errors occurred");
    console.log("All CMS live preview & unified fulfillment red-team tests passed.");
  } finally {
    if (browser) await browser.close();
    if (server) server.close();
  }
}

run().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
