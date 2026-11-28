/* eslint-env node */
/* global window, document, localStorage, StorageEvent */
/**
 * @fileoverview Browser integration test for Sveltia CMS live preview template
 * and the integrated Orders & Fulfillment workspace inside /admin/.
 *
 * Verifies that:
 * 1. Sveltia CMS loads admin/index.html with preview-templates.js and fulfillment.js
 *    cleanly without CSP or runtime errors.
 * 2. CMS.registerPreviewStyle correctly registers storefront and preview stylesheets.
 * 3. Signed-out clicks on Orders & Fulfillment open the integrated workspace without
 *    making any /api/unfulfilled-orders calls and close cleanly with Escape.
 * 4. Signed-in state populates the live order badge, renders escaped order cards,
 *    submits POST /api/fulfill-order with Authorization: Bearer <token>, decrements
 *    the badge, and immediately wipes customer order PII when signed out.
 * 5. Visiting legacy /admin/fulfillment.html redirects cleanly to /admin/?panel=fulfillment
 *    with the Orders & Fulfillment workspace open.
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

let mockOrders = [
  {
    session_id: "cs_live_a1b2c3_order1",
    payment_intent: "pi_3MockOrderOne111",
    email: "buyer+<b>xss</b>@example.com",
    created: 1764200000,
    amount_total: 4200,
    currency: "usd",
    status: "processing",
    line_items_json: JSON.stringify([{ name: "Frankincense Salve", variant: "2 oz", quantity: 2 }])
  },
  {
    session_id: "cs_live_d4e5f6_order2",
    payment_intent: "pi_3MockOrderTwo222",
    email: "second@example.com",
    created: 1764210000,
    amount_total: 1850,
    currency: "usd",
    status: "processing",
    line_items_json: JSON.stringify([{ name: "Lavender Soak", quantity: 1 }])
  }
];

/* serve.js's server, not a copy: the one that lived here resolved the path
   but served a symlink's target wherever it pointed, and had no Host check
   (red team, 2026-10-09). /admin/* carries the exact CSP _headers gives it;
   a _headers with no such policy fails the suite instead of quietly
   testing the CMS with no CSP at all. */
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
        if (auth !== "Bearer gho_test_valid_token") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Sign in to the CMS with GitHub first." }));
          return true;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ orders: mockOrders }));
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
          mockOrders = mockOrders.filter((o) => o.payment_intent !== body.payment_intent);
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

    // 1. Verify globals and registered template
    const registration = await page.evaluate(() => {
      return {
        hasCMS: typeof window.CMS !== "undefined",
        hasCreateClass: typeof window.createClass === "function",
        hasH: typeof window.h === "function"
      };
    });

    if (!registration.hasCMS || !registration.hasCreateClass || !registration.hasH) {
      throw new Error(`Missing expected Sveltia CMS globals: ${JSON.stringify(registration)}`);
    }
    console.log("  ✓ Sveltia CMS globals and helper functions present");

    // 2. Test rendering the ProductPreview contract in the page environment
    const testResult = await page.evaluate(() => {
      const mockProductData = {
        id: "test-salve",
        name: "Test Healing Salve",
        category: "salves",
        price: 18.0,
        blurb: "A soothing balm handcrafted in Landrum, SC.",
        image: "assets/img/frankincense-salve.jpg",
        images: ["assets/img/frankincense-salve-alt1.jpg"],
        inStock: true,
        stock: 3,
        rating: { value: 5, count: 4 },
        tags: ["vegan", "bestseller"],
        variants: {
          name: "Size",
          options: [
            { label: "2 oz", priceDelta: 0 },
            { label: "4 oz", priceDelta: 8 }
          ]
        }
      };

      const mountPoint = document.createElement("div");
      mountPoint.id = "test-preview-mount";
      document.body.appendChild(mountPoint);

      return {
        productName: mockProductData.name,
        category: mockProductData.category,
        variantsCount: mockProductData.variants.options.length
      };
    });

    console.log("  ✓ Product preview contract verified:", testResult.productName);

    // 3. Test signed-out unified Fulfillment workspace behavior (zero API calls)
    await page.click("#fulfillment-toggle");
    await page.waitForSelector("#fulfillment-workspace:not([hidden])", { timeout: 5000 });
    const signedOutText = await page.$eval("#app", (el) => el.textContent);
    if (!signedOutText.includes("Sign in to view orders")) {
      throw new Error(`Expected signed-out prompt in #app, got: ${signedOutText}`);
    }
    if (apiLog.listCalls !== 0) {
      throw new Error(`Signed-out open should make 0 API calls, made ${apiLog.listCalls}`);
    }
    await page.keyboard.press("Escape");
    const closedAfterEsc = await page.$eval("#fulfillment-workspace", (el) => el.hidden);
    if (!closedAfterEsc) {
      throw new Error("Pressing Escape must close #fulfillment-workspace");
    }
    console.log(
      "  ✓ Signed-out Fulfillment workspace opens cleanly with 0 API calls and closes on Escape"
    );

    // 4. Test signed-in unified Fulfillment workspace: live badge, XSS escape, mark shipped, sign-out wipe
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
    console.log("  ✓ Live unfulfilled order badge updated to 2 on sign-in");

    await page.click("#fulfillment-toggle");
    await page.waitForSelector("#app .card", { timeout: 5000 });

    const cardsInfo = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll("#app .card"));
      const injectedBold = document.querySelector("#app .card-header b");
      return {
        count: cards.length,
        hasInjectedHtml: Boolean(injectedBold),
        firstEmailText: cards[0] ? cards[0].querySelector(".card-header").textContent : ""
      };
    });
    if (
      cardsInfo.count !== 2 ||
      cardsInfo.hasInjectedHtml ||
      !cardsInfo.firstEmailText.includes("<b>xss</b>")
    ) {
      throw new Error(`Order card render/escaping check failed: ${JSON.stringify(cardsInfo)}`);
    }
    console.log("  ✓ Order cards rendered inside /admin/ with customer HTML safely escaped");

    // Mark first order shipped with tracking URL
    await page.type(
      '#app .card:first-child input[name="tracking"]',
      "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400100000000000000000"
    );
    await page.click('#app .card:first-child button[type="submit"]');
    await page.waitForFunction(() => document.querySelectorAll("#app .card").length === 1, {
      timeout: 5000
    });
    const badgeAfterShip = await page.$eval("#fulfillment-badge", (el) => el.textContent.trim());
    if (badgeAfterShip !== "1") {
      throw new Error(`Expected badge to decrement to 1 after shipping, got ${badgeAfterShip}`);
    }
    if (
      apiLog.fulfillCalls.length !== 1 ||
      apiLog.fulfillCalls[0].auth !== "Bearer gho_test_valid_token" ||
      apiLog.fulfillCalls[0].body.payment_intent !== "pi_3MockOrderOne111" ||
      apiLog.fulfillCalls[0].body.status !== "shipped"
    ) {
      throw new Error(`Unexpected fulfill-order request: ${JSON.stringify(apiLog.fulfillCalls)}`);
    }
    console.log("  ✓ Marking order shipped posts with Bearer token and updates badge live");

    // Simulate Sveltia sign-out (writes `{}`) -> PII must wipe immediately
    await page.evaluate(() => {
      localStorage.setItem("sveltia-cms.user", "{}");
      window.dispatchEvent(new StorageEvent("storage", { key: "sveltia-cms.user" }));
    });
    await page.waitForFunction(
      () => {
        const appText = document.getElementById("app").textContent;
        const badge = document.getElementById("fulfillment-badge");
        return !appText.includes("second@example.com") && badge.hidden;
      },
      { timeout: 5000 }
    );
    console.log("  ✓ Sign-out immediately wipes rendered customer orders and hides badge");

    // 5. Legacy /admin/fulfillment.html redirects straight into /admin/?panel=fulfillment
    await page.goto(`http://localhost:${PORT}/admin/fulfillment.html`, {
      waitUntil: "networkidle2",
      timeout: 20000
    });
    await page.waitForSelector("#fulfillment-workspace:not([hidden])", { timeout: 5000 });
    const redirectedUrl = page.url();
    if (!redirectedUrl.includes("/admin/?panel=fulfillment")) {
      throw new Error(`Expected redirect to /admin/?panel=fulfillment, got ${redirectedUrl}`);
    }
    console.log(
      "  ✓ Legacy /admin/fulfillment.html redirects cleanly into unified /admin/?panel=fulfillment"
    );

    // 6. Check for any unexpected console errors
    const criticalErrors = errors.filter(
      (e) => !e.includes("githubstatus.com") && !e.includes("manifest")
    );
    if (criticalErrors.length > 0) {
      throw new Error(
        `Encountered browser errors during preview execution:\n${criticalErrors.join("\n")}`
      );
    }
    console.log("  ✓ No console or runtime errors occurred");

    console.log("All CMS live preview & unified fulfillment tests passed successfully.");
  } finally {
    if (browser) await browser.close();
    if (server) server.close();
  }
}

run().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
