#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Playwright browser test verifying the global `[hidden]` CSS
 * safeguard, removal of conflicting inline `display: block` on
 * `#restockEmailError`, `.field-error` block stacking when unhidden,
 * `#orderStatusResultSection` / `#ordersResultSection` hidden-to-flex
 * behavior on `orders.html`, and preservation of the intentional CLS
 * placeholder override on `thank-you.html`.
 *
 * Named `*.browser.test.js` so `npm test` / CI `qa` excludes it and CI
 * `integration` shard 1 (which installs Playwright engines) runs it.
 *
 * Run: node scripts/hidden-attribute-safeguard.browser.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const { playwrightMobileContextOptions } = require("./lib/mobile-viewport.js");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;

async function checkAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log("  [PASS] " + name);
  } catch (err) {
    failed++;
    console.error("  [FAIL] " + name);
    console.error("         " + (err && err.stack ? err.stack : err));
  }
}

function pickProductRoute() {
  const productsDir = path.join(ROOT, "products");
  const candidate = fs
    .readdirSync(productsDir)
    .sort()
    .find((file) => file.endsWith(".html") && file !== "yallternative-gift-card.html");
  assert.ok(candidate, "expected at least one generated product page in products/");
  return `/products/${candidate}`;
}

async function openContextPage(browser, baseUrl, mobile) {
  const contextOpts = mobile
    ? playwrightMobileContextOptions("iphone")
    : { viewport: { width: 1280, height: 800 } };
  const context = await browser.newContext(contextOpts);
  const page = await context.newPage();
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(baseUrl)) {
      if (new URL(url).pathname === "/sw.js") return route.abort();
      return route.continue();
    }
    return route.abort();
  });
  return { context, page };
}

async function run() {
  console.log("Global [hidden] Safeguard Browser Tests\n");
  const server = createStaticServer();
  await listenLoopback(server, 0);
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const productRoute = pickProductRoute();

  const executablePath =
    process.env.PLAYWRIGHT_EXECUTABLE_PATH || process.env.PUPPETEER_EXECUTABLE_PATH || undefined;
  const browser = wrapBrowserWithErrorCollector(
    await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ["--no-sandbox", "--disable-setuid-sandbox"]
    })
  );

  try {
    const restockRoutes = [
      { label: "events.html", route: "/events.html" },
      { label: "shop.html", route: "/shop.html" },
      { label: productRoute, route: productRoute }
    ];

    for (const mobile of [false, true]) {
      const vpLabel = mobile ? "mobile" : "desktop";

      for (const target of restockRoutes) {
        await checkAsync(
          `[${vpLabel}] ${target.label}: #restockProductImg & #restockEmailError compute display:none when hidden and stack cleanly when unhidden`,
          async () => {
            const { context, page } = await openContextPage(browser, baseUrl, mobile);
            try {
              await page.goto(`${baseUrl}${target.route}`, { waitUntil: "domcontentloaded" });
              await page.waitForSelector("#restock-alert-modal", { state: "attached" });

              // Trigger the real restock-modal.js flow with a product that has no photo.
              await page.evaluate(() => {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.id = "test-restock-trigger";
                btn.className = "yl-notify-toggle";
                btn.setAttribute("data-notify-for", "test-no-photo-item");
                btn.setAttribute("data-notify-name", "Test No Photo Item");
                document.body.appendChild(btn);
                btn.click();
              });

              await page.waitForFunction(() => {
                const modal = document.getElementById("restock-alert-modal");
                return Boolean(modal && (modal.open || modal.hasAttribute("open")));
              });

              const hiddenState = await page.evaluate(() => {
                const img = document.getElementById("restockProductImg");
                const err = document.getElementById("restockEmailError");
                const imgStyle = img ? getComputedStyle(img) : null;
                const errStyle = err ? getComputedStyle(err) : null;
                return {
                  imgHidden: Boolean(img && img.hidden),
                  imgDisplay: imgStyle ? imgStyle.display : null,
                  imgHeight: img ? img.getBoundingClientRect().height : null,
                  errHidden: Boolean(err && err.hidden),
                  errDisplay: errStyle ? errStyle.display : null,
                  errHeight: err ? err.getBoundingClientRect().height : null,
                  errInlineDisplay: err ? err.style.display : null
                };
              });

              assert.strictEqual(hiddenState.imgHidden, true, "img should have hidden attribute");
              assert.strictEqual(
                hiddenState.imgDisplay,
                "none",
                `#restockProductImg should compute display:none when hidden, got ${hiddenState.imgDisplay}`
              );
              assert.strictEqual(
                hiddenState.imgHeight,
                0,
                `#restockProductImg should have 0 height when hidden, got ${hiddenState.imgHeight}`
              );
              assert.strictEqual(
                hiddenState.errHidden,
                true,
                "#restockEmailError should have hidden attribute initially"
              );
              assert.strictEqual(
                hiddenState.errInlineDisplay,
                "",
                `#restockEmailError should not have inline display style, got "${hiddenState.errInlineDisplay}"`
              );
              assert.strictEqual(
                hiddenState.errDisplay,
                "none",
                `#restockEmailError should compute display:none when hidden, got ${hiddenState.errDisplay}`
              );
              assert.strictEqual(
                hiddenState.errHeight,
                0,
                `#restockEmailError should have 0 height when hidden, got ${hiddenState.errHeight}`
              );

              // Submit invalid email so restock-modal.js clears `hidden` on #restockEmailError.
              await page.fill("#restock-email-input", "not-an-email");
              await page.click("#restockSubmitBtn");
              await page.waitForFunction(() => {
                const err = document.getElementById("restockEmailError");
                return Boolean(err && !err.hidden && err.textContent.trim().length > 0);
              });

              const errorVisibleState = await page.evaluate(() => {
                const input = document.getElementById("restock-email-input");
                const err = document.getElementById("restockEmailError");
                const errStyle = getComputedStyle(err);
                const inputRect = input.getBoundingClientRect();
                const errRect = err.getBoundingClientRect();
                return {
                  errHidden: err.hidden,
                  errDisplay: errStyle.display,
                  errMarginTop: parseFloat(errStyle.marginTop) || 0,
                  stackedBelow: errRect.top >= inputRect.bottom - 1,
                  errHeight: errRect.height
                };
              });

              assert.strictEqual(errorVisibleState.errHidden, false);
              assert.strictEqual(
                errorVisibleState.errDisplay,
                "block",
                `#restockEmailError should compute display:block when unhidden, got ${errorVisibleState.errDisplay}`
              );
              assert.ok(
                errorVisibleState.errMarginTop >= 4,
                `#restockEmailError should have >= 4px margin-top, got ${errorVisibleState.errMarginTop}`
              );
              assert.strictEqual(
                errorVisibleState.stackedBelow,
                true,
                "#restockEmailError should stack below #restock-email-input"
              );
              assert.ok(
                errorVisibleState.errHeight > 0,
                "#restockEmailError should have positive rendered height when visible"
              );
            } finally {
              await context.close();
            }
          }
        );
      }

      await checkAsync(
        `[${vpLabel}] orders.html: #orderStatusResultSection and #ordersResultSection compute display:none when hidden and display:flex when unhidden`,
        async () => {
          const { context, page } = await openContextPage(browser, baseUrl, mobile);
          try {
            await page.goto(`${baseUrl}/orders.html`, { waitUntil: "domcontentloaded" });
            await page.waitForSelector("#orderStatusResultSection", { state: "attached" });
            await page.waitForSelector("#ordersResultSection", { state: "attached" });

            const initial = await page.evaluate(() => {
              const statusSec = document.getElementById("orderStatusResultSection");
              const ordersSec = document.getElementById("ordersResultSection");
              return {
                statusHidden: statusSec.hidden,
                statusDisplay: getComputedStyle(statusSec).display,
                statusHeight: statusSec.getBoundingClientRect().height,
                ordersHidden: ordersSec.hidden,
                ordersDisplay: getComputedStyle(ordersSec).display,
                ordersHeight: ordersSec.getBoundingClientRect().height
              };
            });

            assert.strictEqual(initial.statusHidden, true);
            assert.strictEqual(
              initial.statusDisplay,
              "none",
              `#orderStatusResultSection should compute display:none when hidden, got ${initial.statusDisplay}`
            );
            assert.strictEqual(initial.statusHeight, 0);
            assert.strictEqual(initial.ordersHidden, true);
            assert.strictEqual(
              initial.ordersDisplay,
              "none",
              `#ordersResultSection should compute display:none when hidden, got ${initial.ordersDisplay}`
            );
            assert.strictEqual(initial.ordersHeight, 0);

            const revealed = await page.evaluate(() => {
              const statusSec = document.getElementById("orderStatusResultSection");
              const ordersSec = document.getElementById("ordersResultSection");
              statusSec.hidden = false;
              ordersSec.hidden = false;
              return {
                statusDisplay: getComputedStyle(statusSec).display,
                ordersDisplay: getComputedStyle(ordersSec).display
              };
            });

            assert.strictEqual(
              revealed.statusDisplay,
              "flex",
              `#orderStatusResultSection should compute display:flex when unhidden, got ${revealed.statusDisplay}`
            );
            assert.strictEqual(
              revealed.ordersDisplay,
              "flex",
              `#ordersResultSection should compute display:flex when unhidden, got ${revealed.ordersDisplay}`
            );
          } finally {
            await context.close();
          }
        }
      );

      await checkAsync(
        `[${vpLabel}] thank-you.html: CLS placeholder override (.thank-you-card[hidden]:not(.is-gone)) still overrides global [hidden]`,
        async () => {
          const { context, page } = await openContextPage(browser, baseUrl, mobile);
          try {
            await page.goto(`${baseUrl}/thank-you.html`, { waitUntil: "domcontentloaded" });
            await page.waitForSelector(".thank-you-card", { state: "attached" });
            await page.waitForSelector(".thank-you-badge-wrap", { state: "attached" });

            const states = await page.evaluate(() => {
              const card = document.querySelector(".thank-you-card");
              const badgeWrap = document.querySelector(".thank-you-badge-wrap");

              // Placeholder state: hidden attribute present, .is-gone absent.
              card.hidden = true;
              badgeWrap.hidden = true;
              card.classList.remove("is-gone");
              badgeWrap.classList.remove("is-gone");
              const placeholder = {
                cardDisplay: getComputedStyle(card).display,
                cardVisibility: getComputedStyle(card).visibility,
                badgeDisplay: getComputedStyle(badgeWrap).display,
                badgeVisibility: getComputedStyle(badgeWrap).visibility
              };

              // Gone state: hidden attribute present, .is-gone present.
              card.classList.add("is-gone");
              badgeWrap.classList.add("is-gone");
              const gone = {
                cardDisplay: getComputedStyle(card).display,
                badgeDisplay: getComputedStyle(badgeWrap).display
              };

              return { placeholder, gone };
            });

            assert.strictEqual(
              states.placeholder.cardDisplay,
              "block",
              `placeholder .thank-you-card should compute display:block, got ${states.placeholder.cardDisplay}`
            );
            assert.strictEqual(states.placeholder.cardVisibility, "hidden");
            assert.strictEqual(
              states.placeholder.badgeDisplay,
              "block",
              `placeholder .thank-you-badge-wrap should compute display:block, got ${states.placeholder.badgeDisplay}`
            );
            assert.strictEqual(states.placeholder.badgeVisibility, "hidden");

            assert.strictEqual(
              states.gone.cardDisplay,
              "none",
              `gone .thank-you-card should compute display:none, got ${states.gone.cardDisplay}`
            );
            assert.strictEqual(
              states.gone.badgeDisplay,
              "none",
              `gone .thank-you-badge-wrap should compute display:none, got ${states.gone.badgeDisplay}`
            );
          } finally {
            await context.close();
          }
        }
      );
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
