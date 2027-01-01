#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Playwright mobile browser test for the lazy-loaded restock alert
 * modal flow (`assets/js/restock-modal.js`).
 *
 * Uses one `/shop.html` page load in a mobile iPhone context with mocked
 * `POST /api/restock` routes so shard 1 runtime stays fast (<15s).
 *
 * Covers:
 *   - lazy-loading `assets/js/restock-modal.js` via `.yl-notify-toggle`
 *   - mobile invalid email validation and ARIA cleanup on valid resubmission
 *   - delayed `POST /api/restock` duplicate Enter prevention (1 request only)
 *   - HTTP 500 `.form-fallback-note` alert display and button recovery
 *   - reopen cleanup for a second product (zero stale notices or ARIA attrs)
 *
 * Named `*.browser.test.js` so `npm test` / CI `qa` excludes it and CI
 * `integration` shard 1 (which installs Playwright engines) runs it.
 *
 * Run: node scripts/restock-modal.browser.test.js
 */

const assert = require("assert");
const { chromium } = require("playwright");
const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const { playwrightMobileContextOptions } = require("./lib/mobile-viewport.js");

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

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function run() {
  console.log("Restock Modal Mobile Browser Tests\n");
  const server = createStaticServer();
  await listenLoopback(server, 0);
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const executablePath =
    process.env.PLAYWRIGHT_EXECUTABLE_PATH || process.env.PUPPETEER_EXECUTABLE_PATH || undefined;
  const browser = wrapBrowserWithErrorCollector(
    await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ["--no-sandbox", "--disable-setuid-sandbox"]
    })
  );

  const context = await browser.newContext({
    ...playwrightMobileContextOptions("iphone"),
    // Block sw.js at the browser context level: page.route() does not intercept
    // Service Worker registrations or fetches once activated, which otherwise
    // lets /sw.js bypass both the restock-modal.js counter and POST /api/restock mock.
    serviceWorkers: "block"
  });
  const page = await context.newPage();

  let restockScriptRequests = 0;
  let restockCssRequests = 0;
  let restockApiRequests = [];
  let apiMode = "success";
  let pendingApiGate = null;

  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = req.url();
    if (!url.startsWith(baseUrl)) {
      return route.abort();
    }
    const pathname = new URL(url).pathname;
    if (pathname === "/sw.js") {
      return route.abort();
    }
    if (pathname === "/assets/js/restock-modal.js") {
      restockScriptRequests++;
      return route.continue();
    }
    if (pathname === "/assets/css/restock-modal.css") {
      restockCssRequests++;
      return route.continue();
    }
    if (pathname === "/api/restock" && req.method() === "POST") {
      let body;
      try {
        body = JSON.parse(req.postData() || "{}");
      } catch {
        body = null;
      }
      restockApiRequests.push(body);

      if (pendingApiGate) {
        await pendingApiGate.promise;
      }

      if (apiMode === "http500") {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Restock service temporarily down." })
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true })
      });
    }
    return route.continue();
  });

  try {
    await page.goto(`${baseUrl}/shop.html`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#restock-alert-modal", { state: "attached" });

    // Inject two static notify trigger buttons so the test never depends on live catalog stock.
    await page.evaluate(() => {
      const wrap = document.createElement("div");
      wrap.id = "restock-mobile-test-triggers";

      const btn1 = document.createElement("button");
      btn1.type = "button";
      btn1.id = "test-notify-1";
      btn1.className = "yl-notify-toggle";
      btn1.textContent = "Notify Product One";
      btn1.setAttribute("data-notify-for", "mobile-test-product-1");
      btn1.setAttribute("data-notify-name", "Mobile Test Salve");
      btn1.setAttribute("data-notify-variant", "2 oz");
      btn1.setAttribute("data-notify-image", "/assets/img/logo.png");

      const btn2 = document.createElement("button");
      btn2.type = "button";
      btn2.id = "test-notify-2";
      btn2.className = "yl-notify-toggle";
      btn2.textContent = "Notify Product Two";
      btn2.setAttribute("data-notify-for", "mobile-test-product-2");
      btn2.setAttribute("data-notify-name", "Mobile Test Soak");

      wrap.appendChild(btn1);
      wrap.appendChild(btn2);
      document.body.appendChild(wrap);
    });

    await checkAsync(
      "clicking .yl-notify-toggle lazy-loads restock-modal.js and opens modal",
      async () => {
        assert.strictEqual(
          restockScriptRequests,
          0,
          "restock-modal.js should not load before clicking .yl-notify-toggle"
        );
        assert.strictEqual(
          restockCssRequests,
          0,
          "restock-modal.css should not load before clicking .yl-notify-toggle"
        );

        await page.click("#test-notify-1");
        await page.waitForFunction(() => {
          const modal = document.getElementById("restock-alert-modal");
          return Boolean(modal && (modal.open || modal.hasAttribute("open")));
        });

        assert.strictEqual(
          restockScriptRequests,
          1,
          "restock-modal.js should lazy-load once on first toggle click"
        );
        assert.strictEqual(
          restockCssRequests,
          1,
          "restock-modal.css should lazy-load once on first toggle click"
        );

        const opened = await page.evaluate(() => {
          const modal = document.getElementById("restock-alert-modal");
          return {
            title: document.getElementById("restockProductName")?.textContent || "",
            badge: document.getElementById("restockProductBadge")?.textContent || "",
            imgSrc: document.getElementById("restockProductImg")?.getAttribute("src") || "",
            maxWidth: modal ? window.getComputedStyle(modal).maxWidth : ""
          };
        });
        assert.strictEqual(opened.title, "Mobile Test Salve (2 oz)");
        assert.strictEqual(opened.badge, "Sold Out");
        assert.ok(opened.imgSrc.includes("/assets/img/logo.png"));
        assert.strictEqual(
          opened.maxWidth,
          "540px",
          "restock-modal.css should apply max-width: 540px to dialog.restock-alert-modal"
        );
      }
    );

    await checkAsync(
      "mobile invalid email sets ARIA attributes and delayed double-Enter sends exactly one POST /api/restock",
      async () => {
        await page.fill("#restock-email-input", "bad-email");
        await page.click("#restockSubmitBtn");

        await page.waitForFunction(() => {
          const input = document.getElementById("restock-email-input");
          return input && input.getAttribute("aria-invalid") === "true";
        });

        const invalidAria = await page.evaluate(() => {
          const input = document.getElementById("restock-email-input");
          return {
            ariaInvalid: input.getAttribute("aria-invalid"),
            ariaDescribedBy: input.getAttribute("aria-describedby")
          };
        });
        assert.strictEqual(invalidAria.ariaInvalid, "true");
        assert.strictEqual(invalidAria.ariaDescribedBy, "restockEmailError");
        assert.strictEqual(restockApiRequests.length, 0);

        // Hold POST /api/restock open while pressing Enter twice inside the email input.
        apiMode = "success";
        pendingApiGate = deferred();
        await page.fill("#restock-email-input", "mobile-shopper@example.com");
        await page.focus("#restock-email-input");
        await page.keyboard.press("Enter");

        await page.waitForFunction(() => {
          const btn = document.getElementById("restockSubmitBtn");
          return Boolean(btn && btn.disabled);
        });

        // Second Enter while request is in flight must be ignored.
        await page.keyboard.press("Enter");

        // Wait for the first POST /api/restock to arrive (turnstile-loader.js is lazy-loaded
        // on demand in #808, so a fixed 100ms sleep can expire before fetch fires on busy CI).
        const reqDeadline = Date.now() + 5000;
        while (restockApiRequests.length === 0 && Date.now() < reqDeadline) {
          await page.waitForTimeout(25);
        }
        await page.waitForTimeout(150);

        const pendingState = await page.evaluate(() => {
          const input = document.getElementById("restock-email-input");
          const btn = document.getElementById("restockSubmitBtn");
          return {
            ariaInvalid: input.hasAttribute("aria-invalid"),
            ariaDescribedBy: input.hasAttribute("aria-describedby"),
            btnDisabled: btn.disabled,
            btnText: btn.textContent.trim()
          };
        });
        assert.strictEqual(
          pendingState.ariaInvalid,
          false,
          "aria-invalid should clear on valid submit"
        );
        assert.strictEqual(
          pendingState.ariaDescribedBy,
          false,
          "aria-describedby should clear on valid submit"
        );
        assert.strictEqual(pendingState.btnDisabled, true);
        assert.strictEqual(pendingState.btnText, "Saving…");
        assert.strictEqual(
          restockApiRequests.length,
          1,
          `double Enter during pending submit must send exactly 1 request, got ${restockApiRequests.length}`
        );

        // Release the response and verify confirmation + focus placement.
        pendingApiGate.resolve();
        pendingApiGate = null;

        await page.waitForFunction(() => {
          const msg = document.getElementById("restockSuccessMessage");
          return Boolean(msg && !msg.hidden);
        });

        const successState = await page.evaluate(() => ({
          formHidden: document.getElementById("restockAlertForm").hidden,
          activeId: document.activeElement ? document.activeElement.id : ""
        }));
        assert.strictEqual(successState.formHidden, true);
        assert.ok(
          successState.activeId === "restockDoneBtn" ||
            successState.activeId === "restockSuccessMessage",
          `focus should move to #restockDoneBtn or #restockSuccessMessage, got "${successState.activeId}"`
        );

        // Close via Done button.
        await page.click("#restockDoneBtn");
        await page.waitForFunction(() => {
          const modal = document.getElementById("restock-alert-modal");
          return Boolean(modal && !modal.open && !modal.hasAttribute("open"));
        });
      }
    );

    await checkAsync(
      "HTTP 500 displays .form-fallback-note and reopening for a second product clears stale notices and ARIA state",
      async () => {
        apiMode = "http500";
        await page.click("#test-notify-1");
        await page.waitForFunction(() => {
          const modal = document.getElementById("restock-alert-modal");
          return Boolean(modal && (modal.open || modal.hasAttribute("open")));
        });

        // Trigger HTTP 500 fallback alert.
        await page.fill("#restock-email-input", "retry-shopper@example.com");
        await page.click("#restockSubmitBtn");
        await page.waitForSelector("#restockAlertForm .form-fallback-note", { state: "visible" });

        const errorState = await page.evaluate(() => {
          const note = document.querySelector("#restockAlertForm .form-fallback-note");
          const btn = document.getElementById("restockSubmitBtn");
          return {
            role: note ? note.getAttribute("role") : "",
            text: note ? note.textContent : "",
            btnDisabled: btn ? btn.disabled : true
          };
        });
        assert.strictEqual(errorState.role, "alert");
        assert.ok(errorState.text.includes("Restock service temporarily down."));
        assert.strictEqual(errorState.btnDisabled, false);

        // Also leave invalid email ARIA attributes on the input before closing.
        await page.fill("#restock-email-input", "still-invalid");
        await page.click("#restockSubmitBtn");
        await page.waitForFunction(() => {
          const input = document.getElementById("restock-email-input");
          return input && input.getAttribute("aria-invalid") === "true";
        });

        // Close and reopen for product 2 (no image).
        await page.click("#closeRestockModalBtn");
        await page.waitForFunction(() => {
          const modal = document.getElementById("restock-alert-modal");
          return Boolean(modal && !modal.open && !modal.hasAttribute("open"));
        });

        await page.click("#test-notify-2");
        await page.waitForFunction(() => {
          const modal = document.getElementById("restock-alert-modal");
          return Boolean(modal && (modal.open || modal.hasAttribute("open")));
        });

        const reopened = await page.evaluate(() => {
          const input = document.getElementById("restock-email-input");
          const img = document.getElementById("restockProductImg");
          return {
            fallbackCount: document.querySelectorAll("#restockAlertForm .form-fallback-note")
              .length,
            hasAriaInvalid: input.hasAttribute("aria-invalid"),
            hasAriaDescribedBy: input.hasAttribute("aria-describedby"),
            productName: document.getElementById("restockProductName").textContent,
            imgHidden: img.hidden,
            imgHasSrc: img.hasAttribute("src")
          };
        });

        assert.strictEqual(reopened.fallbackCount, 0, "reopened modal must have 0 fallback notes");
        assert.strictEqual(
          reopened.hasAriaInvalid,
          false,
          "reopened modal must clear aria-invalid"
        );
        assert.strictEqual(
          reopened.hasAriaDescribedBy,
          false,
          "reopened modal must clear aria-describedby"
        );
        assert.strictEqual(reopened.productName, "Mobile Test Soak");
        assert.strictEqual(reopened.imgHidden, true);
        assert.strictEqual(
          reopened.imgHasSrc,
          false,
          "reopened product with no photo must drop src"
        );
      }
    );

    await checkAsync(
      "confirmed restock submit displays buyable scent-matched alternatives above Close and resets on reopen",
      async () => {
        await page.click("#closeRestockModalBtn");
        await page.waitForFunction(() => {
          const modal = document.getElementById("restock-alert-modal");
          return Boolean(modal && !modal.open && !modal.hasAttribute("open"));
        });

        await page.evaluate(() => {
          if (window.YL_PRODUCTS && Array.isArray(window.YL_PRODUCTS.products)) {
            window.YL_PRODUCTS.products.push(
              {
                id: "fx-modal-soldout",
                name: "Fixture Modal Deo",
                category: "fx-test-cat",
                price: 15,
                stock: 0,
                inStock: true,
                image: "assets/img/logo.png",
                scent: "Fixture Cedar Mint"
              },
              {
                id: "fx-modal-alt-1",
                name: "Fixture Cedar Spray",
                category: "fx-test-cat",
                price: 12,
                stock: 7,
                inStock: true,
                image: "assets/img/logo.png",
                scent: "Fixture Cedar Mint"
              },
              {
                id: "fx-modal-alt-soon",
                name: "Fixture Cedar Soon",
                category: "fx-test-cat",
                price: 14,
                stock: 5,
                comingSoon: true,
                inStock: true,
                image: "assets/img/logo.png",
                scent: "Fixture Cedar Mint"
              }
            );
          }
          const btn = document.createElement("button");
          btn.type = "button";
          btn.id = "test-notify-alts";
          btn.className = "yl-notify-toggle";
          btn.textContent = "Notify Fixture Deo";
          btn.setAttribute("data-notify-for", "fx-modal-soldout");
          document.getElementById("restock-mobile-test-triggers").appendChild(btn);
        });

        apiMode = "success";
        pendingApiGate = null;
        await page.click("#test-notify-alts");
        await page.waitForFunction(() => {
          const modal = document.getElementById("restock-alert-modal");
          return Boolean(modal && (modal.open || modal.hasAttribute("open")));
        });
        await page.fill("#restock-email-input", "alts-shopper@example.com");
        await page.click("#restockSubmitBtn");

        await page.waitForFunction(() => {
          const el = document.getElementById("restockAlternatives");
          return Boolean(el && !el.hidden && el.querySelectorAll("a.pdp-alt-row").length > 0);
        });

        const modalAlts = await page.evaluate(() => {
          const el = document.getElementById("restockAlternatives");
          const doneBtn = document.getElementById("restockDoneBtn");
          const rows = [...el.querySelectorAll("a.pdp-alt-row")];
          return {
            ids: rows.map((a) => a.getAttribute("data-alt-id")),
            hrefs: rows.map((a) => a.getAttribute("href")),
            aboveClose: Boolean(
              el &&
              doneBtn &&
              el.getBoundingClientRect().bottom <= doneBtn.getBoundingClientRect().top + 2
            )
          };
        });
        const expectedAltId = "fx-modal-alt-1";
        assert.deepStrictEqual(
          modalAlts.ids,
          [expectedAltId],
          "modal confirmation must list only buyable scent-matched alternatives"
        );
        assert.strictEqual(modalAlts.hrefs[0], `/products/${expectedAltId}.html`);
        assert.strictEqual(
          modalAlts.aboveClose,
          true,
          "alternatives must appear above #restockDoneBtn"
        );

        // Reopen resets #restockAlternatives
        await page.click("#restockDoneBtn");
        await page.click("#test-notify-2");
        await page.waitForFunction(() => {
          const modal = document.getElementById("restock-alert-modal");
          return Boolean(modal && (modal.open || modal.hasAttribute("open")));
        });
        const afterReopen = await page.evaluate(() => {
          const el = document.getElementById("restockAlternatives");
          return { hidden: el ? el.hidden : true, html: el ? el.innerHTML : "" };
        });
        assert.strictEqual(afterReopen.hidden, true, "reopen must hide #restockAlternatives");
        assert.strictEqual(afterReopen.html, "", "reopen must clear #restockAlternatives");
      }
    );
  } finally {
    await context.close();
    await browser.close();
    server.close();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
