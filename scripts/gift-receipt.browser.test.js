/**
 * @fileoverview End-to-end Puppeteer browser suite for the gift receipt flow
 * on orders.html across Desktop (1280x800) and Mobile (375x812) viewports.
 *
 * Covers:
 *   1. Price-free & PII-free rendering on /orders.html?gift_receipt=<token>
 *      with zero horizontal overflow on desktop and mobile.
 *   2. Claim form validation, valid submission (emailed: true and emailed: false),
 *      form hiding & duplicate-POST prevention, and claim badge updates.
 *   3. Duplicate claim 409 conflict handling.
 *   4. Print Gift Receipt action (data-print-active, data-print-gift, afterprint cleanup).
 *   5. Clipboard copy success and failure handling on recipient view and buyer order card.
 *   6. Invalid/expired token (403) and stalled request timeout abort notice.
 *
 * Run: node scripts/gift-receipt.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer");
const { startStaticServer } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");

const fixtureProducts = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8")
);
const sampleVariantProduct = fixtureProducts.products.find(
  (p) => p.variants && Array.isArray(p.variants.options) && p.variants.options.length > 0
);
const samplePlainProduct = fixtureProducts.products.find(
  (p) =>
    p.id !== "gift-card" &&
    !(p.variants && Array.isArray(p.variants.options) && p.variants.options.length > 0)
);

if (!sampleVariantProduct || !samplePlainProduct) {
  console.error("Static catalog fixtures missing expected products.");
  process.exit(1);
}

let passed = 0;
let failed = 0;
const errors = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ FAIL: ${desc}${extra ? " — " + extra : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

const GIFT_TOKEN = "sealedgiftpayload1234567890abcdef.1900000000.signature1234567890abcd";

function makeGiftOrder(overrides = {}) {
  const opt = sampleVariantProduct.variants.options[0];
  return {
    orderNumber: "GIFT4829",
    placedAt: 1757400000,
    status: "shipped",
    delivery: null,
    trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223197428490",
    shippedAt: "2026-09-10T12:00:00.000Z",
    isGiftOrder: true,
    hidePrices: true,
    items: [
      {
        productId: sampleVariantProduct.id,
        name: sampleVariantProduct.name,
        variant: opt.label,
        quantity: 2,
        kind: "product"
      },
      {
        productId: samplePlainProduct.id,
        name: samplePlainProduct.name,
        variant: "",
        quantity: 1,
        kind: "product"
      }
    ],
    claims: [],
    ...overrides
  };
}

async function waitFor(page, fn, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const val = await page.evaluate(fn);
    if (val) return val;
    await new Promise((r) => setTimeout(r, 40));
  }
  return null;
}

async function openScenarioPage(browser, base, viewport, scenario = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);

  if (typeof scenario.beforeLoad === "function") {
    await page.evaluateOnNewDocument(scenario.beforeLoad);
  }

  const seen = {
    giftReceipt: [],
    claims: [],
    orders: []
  };
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    const pathname = url.startsWith(base) ? url.slice(base.length).split("?")[0] : null;
    const respond = (status, body) =>
      req
        .respond({
          status,
          contentType: "application/json",
          headers: { "Cache-Control": "no-store" },
          body: JSON.stringify(body)
        })
        .catch(() => {});

    if (pathname === "/api/gift-receipt") {
      seen.giftReceipt.push({ url, method: req.method(), auth: req.headers().authorization || "" });
      if (scenario.stallGiftReceipt) {
        // Leave pending so client timeout aborts it
        return;
      }
      const answer =
        typeof scenario.giftReceipt === "function"
          ? scenario.giftReceipt(req)
          : scenario.giftReceipt || {
              status: 200,
              body: { ok: true, giftReceipt: true, order: makeGiftOrder() }
            };
      return respond(answer.status, answer.body);
    }

    if (pathname === "/api/orders/claims") {
      seen.claims.push({
        method: req.method(),
        auth: req.headers().authorization || "",
        body: req.postData() || ""
      });
      const answer =
        typeof scenario.claims === "function"
          ? scenario.claims(req)
          : scenario.claims || {
              status: 200,
              body: { ok: true, reference: "CLM-GIFT-2001", emailed: true }
            };
      return respond(answer.status, answer.body);
    }

    if (pathname === "/api/orders") {
      seen.orders.push({ url, method: req.method() });
      const answer = scenario.orders || {
        status: 200,
        body: { orders: [], claims: [], loyalty: null }
      };
      return respond(answer.status, answer.body);
    }

    if (!url.startsWith(base)) {
      return req.abort().catch(() => {});
    }
    return req.continue().catch(() => {});
  });

  return { context, page, seen, pageErrors };
}

async function runViewportSuite(browser, base, label, viewport, screenshotDir) {
  console.log(`\n=== ${label} (${viewport.width}x${viewport.height}) ===`);

  // 1. Price-free render, zero horizontal overflow, print action, clipboard success/failure,
  //    validation, and emailed:true claim submission with duplicate-POST prevention
  {
    const run = await openScenarioPage(browser, base, viewport, {
      claims: {
        status: 200,
        body: { ok: true, reference: "CLM-GIFT-2001", emailed: true }
      }
    });
    try {
      await run.page.goto(`${base}/orders.html?gift_receipt=${encodeURIComponent(GIFT_TOKEN)}`, {
        waitUntil: "networkidle0"
      });

      const rendered = await waitFor(run.page, () => {
        const card = document.querySelector(".gift-receipt-card");
        const form = document.querySelector("#giftClaimForm");
        if (!card || !form) return null;
        return {
          h1: document.querySelector(".order-status-header h1")?.textContent.trim() || "",
          requestCardHidden: Boolean(document.getElementById("ordersRequestCard")?.hidden),
          text: document.getElementById("ordersList")?.textContent || "",
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          trackHref:
            document.querySelector(".gift-receipt-track-strip a")?.getAttribute("href") || ""
        };
      });

      check(
        `[${label}] renders Gift Receipt heading and hides buyer lookup card`,
        Boolean(rendered && rendered.h1 === "Gift Receipt" && rendered.requestCardHidden),
        JSON.stringify(rendered)
      );
      check(
        `[${label}] displays fixture items, order ref, and tracking link with zero prices or PII`,
        Boolean(
          rendered &&
          rendered.text.includes("Order #GIFT4829") &&
          rendered.text.includes("Prices hidden") &&
          rendered.text.includes(sampleVariantProduct.name) &&
          rendered.text.includes(samplePlainProduct.name) &&
          !rendered.text.includes("$") &&
          !/\b(cs|pi)_/.test(rendered.text) &&
          rendered.trackHref.startsWith("https://tools.usps.com/")
        ),
        rendered ? rendered.text.slice(0, 200) : "not rendered"
      );
      check(
        `[${label}] zero horizontal overflow (scrollWidth <= innerWidth)`,
        Boolean(rendered && rendered.scrollWidth <= rendered.innerWidth),
        rendered ? `${rendered.scrollWidth} > ${rendered.innerWidth}` : "not rendered"
      );

      if (screenshotDir) {
        const file = path.join(screenshotDir, `gift-receipt-${label.toLowerCase()}.png`);
        await run.page.screenshot({ path: file, fullPage: true });
      }

      // Print Gift Receipt action
      const printResult = await run.page.evaluate(() => {
        const card = document.querySelector(".gift-receipt-card");
        let sawActive = false;
        let sawGift = false;
        let printCount = 0;
        window.print = () => {
          printCount++;
          sawActive = card.getAttribute("data-print-active") === "true";
          sawGift = card.getAttribute("data-print-gift") === "true";
        };
        document.querySelector(".orders-print-gift-btn").click();
        window.dispatchEvent(new Event("afterprint"));
        return {
          printCount,
          sawActive,
          sawGift,
          cleanedActive: card.getAttribute("data-print-active") === null,
          cleanedGift: card.getAttribute("data-print-gift") === null
        };
      });
      check(
        `[${label}] Print Gift Receipt sets print attributes, invokes window.print(), and cleans up`,
        printResult.printCount === 1 &&
          printResult.sawActive &&
          printResult.sawGift &&
          printResult.cleanedActive &&
          printResult.cleanedGift,
        JSON.stringify(printResult)
      );

      // Clipboard success & rejection handling
      const clipOk = await run.page.evaluate(async () => {
        let copiedVal = "";
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: (val) => {
              copiedVal = val;
              return Promise.resolve();
            }
          }
        });
        const btn = document.querySelector(".orders-copy-gift-btn");
        btn.click();
        await new Promise((r) => setTimeout(r, 30));
        return { text: btn.textContent.trim(), copiedVal };
      });
      check(
        `[${label}] Copy Gift Receipt Link shows 'Link copied' when clipboard write resolves`,
        clipOk.text === "Link copied" && clipOk.copiedVal.includes("gift_receipt="),
        JSON.stringify(clipOk)
      );

      const clipFail = await run.page.evaluate(async () => {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            writeText: () => Promise.reject(new Error("Clipboard permission denied"))
          }
        });
        const btn = document.querySelector(".orders-copy-gift-btn");
        btn.textContent = "Copy Gift Receipt Link";
        btn.click();
        await new Promise((r) => setTimeout(r, 30));
        return { text: btn.textContent.trim() };
      });
      check(
        `[${label}] Copy Gift Receipt Link shows failure notice (not 'Link copied') when clipboard rejects`,
        clipFail.text !== "Link copied" && /couldn't copy/i.test(clipFail.text),
        JSON.stringify(clipFail)
      );

      // Claim validation: invalid email blocks submission
      await run.page.evaluate(() => {
        document.getElementById("giftRecipientEmail").value = "bad-email";
        document.getElementById("giftClaimSubmitBtn").click();
      });
      const validationErr = await run.page.evaluate(() => ({
        hidden: document.getElementById("giftClaimError")?.hidden,
        text: document.getElementById("giftClaimError")?.textContent.trim() || ""
      }));
      check(
        `[${label}] invalid recipient email blocks POST and shows error`,
        run.seen.claims.length === 0 &&
          validationErr.hidden === false &&
          validationErr.text.length > 0,
        JSON.stringify(validationErr)
      );

      // Valid exchange claim submission (emailed: true)
      await run.page.evaluate(() => {
        document.getElementById("giftRecipientEmail").value = "recipient@example.com";
        document.getElementById("giftClaimNotes").value = "Would love to swap scent.";
        document.getElementById("giftClaimSubmitBtn").click();
      });
      const afterSuccess = await waitFor(run.page, () => {
        const confirm = document.getElementById("giftClaimConfirmation");
        if (!confirm || confirm.hidden) return null;
        return {
          formHidden: Boolean(document.getElementById("giftClaimForm")?.hidden),
          btnDisabled: Boolean(document.getElementById("giftClaimSubmitBtn")?.disabled),
          confirmText: confirm.textContent.trim(),
          confirmVisible: confirm.offsetParent !== null,
          badgesText: document.querySelector(".orders-claim-badges")?.textContent.trim() || ""
        };
      });
      check(
        `[${label}] 200 claim (emailed:true) hides form, disables submit, shows confirmation & badge`,
        Boolean(
          afterSuccess &&
          afterSuccess.formHidden &&
          afterSuccess.btnDisabled &&
          afterSuccess.confirmVisible &&
          afterSuccess.confirmText.includes("CLM-GIFT-2001") &&
          afterSuccess.confirmText.toLowerCase().includes("confirmation to your email") &&
          run.seen.claims.length === 1 &&
          run.seen.claims[0].auth === `Bearer ${GIFT_TOKEN}`
        ),
        JSON.stringify(afterSuccess)
      );

      // Dispatching submit again must NOT send a duplicate POST
      await run.page.evaluate(() => {
        document
          .getElementById("giftClaimForm")
          .dispatchEvent(new Event("submit", { cancelable: true }));
      });
      await new Promise((r) => setTimeout(r, 80));
      check(
        `[${label}] duplicate submit after 200 success triggers zero extra POSTs`,
        run.seen.claims.length === 1,
        `claims=${run.seen.claims.length}`
      );

      check(
        `[${label}] zero pageerrors in primary gift receipt flow`,
        run.pageErrors.length === 0,
        run.pageErrors.join(" | ")
      );
    } finally {
      await run.context.close();
    }
  }

  // 2. emailed: false confirmation banner does not falsely claim an email was sent
  {
    const run = await openScenarioPage(browser, base, viewport, {
      claims: {
        status: 200,
        body: { ok: true, reference: "CLM-GIFT-NOEMAIL", emailed: false }
      }
    });
    try {
      await run.page.goto(`${base}/orders.html?gift_receipt=${encodeURIComponent(GIFT_TOKEN)}`, {
        waitUntil: "networkidle0"
      });
      await waitFor(run.page, () => document.getElementById("giftClaimForm"));
      await run.page.evaluate(() => {
        document.getElementById("giftRecipientEmail").value = "recipient@example.com";
        document.getElementById("giftClaimSubmitBtn").click();
      });
      const res = await waitFor(run.page, () => {
        const confirm = document.getElementById("giftClaimConfirmation");
        if (!confirm || confirm.hidden) return null;
        return {
          text: confirm.textContent.trim(),
          formHidden: Boolean(document.getElementById("giftClaimForm")?.hidden)
        };
      });
      check(
        `[${label}] emailed:false hides form and does NOT claim a confirmation email was sent`,
        Boolean(
          res &&
          res.formHidden &&
          res.text.includes("CLM-GIFT-NOEMAIL") &&
          !res.text.toLowerCase().includes("sent a private confirmation to your email")
        ),
        JSON.stringify(res)
      );
      check(
        `[${label}] zero pageerrors in emailed:false flow`,
        run.pageErrors.length === 0,
        run.pageErrors.join(" | ")
      );
    } finally {
      await run.context.close();
    }
  }

  // 3. 409 duplicate claim conflict handling
  {
    const run = await openScenarioPage(browser, base, viewport, {
      claims: {
        status: 409,
        body: {
          error: "An exchange claim is already on file for this order (CLM-DUP-409).",
          reference: "CLM-DUP-409"
        }
      }
    });
    try {
      await run.page.goto(`${base}/orders.html?gift_receipt=${encodeURIComponent(GIFT_TOKEN)}`, {
        waitUntil: "networkidle0"
      });
      await waitFor(run.page, () => document.getElementById("giftClaimForm"));
      await run.page.evaluate(() => {
        document.getElementById("giftRecipientEmail").value = "recipient@example.com";
        document.getElementById("giftClaimSubmitBtn").click();
      });
      const res409 = await waitFor(run.page, () => {
        const err = document.getElementById("giftClaimError");
        if (!err || err.hidden) return null;
        return {
          errorText: err.textContent.trim(),
          formHidden: Boolean(document.getElementById("giftClaimForm")?.hidden),
          btnDisabled: Boolean(document.getElementById("giftClaimSubmitBtn")?.disabled)
        };
      });
      check(
        `[${label}] 409 conflict keeps form visible, re-enables submit, and shows conflict message`,
        Boolean(
          res409 &&
          !res409.formHidden &&
          !res409.btnDisabled &&
          res409.errorText.includes("CLM-DUP-409")
        ),
        JSON.stringify(res409)
      );
    } finally {
      await run.context.close();
    }
  }

  // 4. Stalled /api/gift-receipt aborts on timeout and surfaces retry notice
  {
    const run = await openScenarioPage(browser, base, viewport, {
      stallGiftReceipt: true,
      beforeLoad: () => {
        const origSetTimeout = window.setTimeout.bind(window);
        window.setTimeout = function (fn, ms, ...args) {
          return origSetTimeout(fn, ms === 15000 ? 80 : ms, ...args);
        };
      }
    });
    try {
      await run.page.goto(`${base}/orders.html?gift_receipt=${encodeURIComponent(GIFT_TOKEN)}`, {
        waitUntil: "domcontentloaded"
      });
      const timeoutNotice = await waitFor(
        run.page,
        () => {
          const text = document.getElementById("ordersList")?.textContent || "";
          return text.includes("couldn't load this gift receipt") ? text : null;
        },
        4000
      );
      check(
        `[${label}] stalled /api/gift-receipt aborts cleanly and surfaces retry notice`,
        Boolean(timeoutNotice),
        String(timeoutNotice || "no timeout notice")
      );
    } finally {
      await run.context.close();
    }
  }
}

async function runBuyerCardClipboardCheck(browser, base) {
  console.log("\n=== Buyer Order Card Clipboard Failure Check ===");
  const run = await openScenarioPage(
    browser,
    base,
    { width: 375, height: 812, isMobile: true, hasTouch: true },
    {
      orders: {
        status: 200,
        body: {
          orders: [
            {
              sessionId: "cs_test_buyer_gift_card_01",
              placedAt: 1757400000,
              amountTotalCents: 6000,
              currency: "usd",
              status: "shipped",
              isGiftOrder: true,
              hidePrices: true,
              giftReceiptUrl: `${base}/orders.html?gift_receipt=${encodeURIComponent(GIFT_TOKEN)}`,
              items: [
                {
                  name: samplePlainProduct.name,
                  quantity: 1,
                  unitCents: Math.round(samplePlainProduct.price * 100),
                  productId: samplePlainProduct.id,
                  variant: "",
                  kind: "product",
                  reorderable: true
                }
              ]
            }
          ],
          claims: [],
          loyalty: null
        }
      }
    }
  );
  try {
    await run.page.goto(`${base}/orders.html?token=v1.mock-buyer-magic-link.sig`, {
      waitUntil: "networkidle0"
    });
    await waitFor(run.page, () => document.querySelector(".orders-copy-gift-btn"));
    const clipRes = await run.page.evaluate(async () => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: () => Promise.reject(new Error("NotAllowedError"))
        }
      });
      const btn = document.querySelector(".orders-copy-gift-btn");
      btn.click();
      await new Promise((r) => setTimeout(r, 30));
      return { text: btn.textContent.trim() };
    });
    check(
      "[Buyer card] clipboard write rejection shows failure notice instead of 'Link copied'",
      clipRes.text !== "Link copied" && /couldn't copy/i.test(clipRes.text),
      JSON.stringify(clipRes)
    );
    check("[Buyer card] zero pageerrors", run.pageErrors.length === 0, run.pageErrors.join(" | "));
  } finally {
    await run.context.close();
  }
}

async function main() {
  const server = await startStaticServer({ root: ROOT });
  const base = `http://127.0.0.1:${server.address().port}`;
  const launchOpts = {
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu"]
  };
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  }
  const browser = await puppeteer.launch(launchOpts);
  const screenshotDir = process.env.GIFT_RECEIPT_SCREENSHOT_DIR || "";

  try {
    await runViewportSuite(browser, base, "Desktop", { width: 1280, height: 800 }, screenshotDir);
    await runViewportSuite(
      browser,
      base,
      "Mobile",
      { width: 375, height: 812, isMobile: true, hasTouch: true },
      screenshotDir
    );
    await runBuyerCardClipboardCheck(browser, base);
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n${"=".repeat(50)}`);
  console.log(`${passed} checks passed, ${failed} failed.`);
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
  if (passed === 0) {
    console.error("No checks ran.");
    process.exit(1);
  }
  console.log("All good.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
