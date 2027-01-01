#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Puppeteer browser test for the `.contact-form` handler on
 * `contact.html` across desktop (1280x800) and mobile (390x844) viewports.
 *
 * Covers:
 *   - `?order=` query prefill (valid reference vs. unsafe value ignored)
 *   - `?topic=wholesale` and interactive `#topic` switching toggling `#contactBulkFields`
 *   - Turnstile token wait (`waitForTurnstileToken`) and reset (`resetTurnstile`)
 *   - `/api/contact` success (`{ ok: true, sent: true }`) confirmation + focus transfer
 *   - Non-JSON (HTTP 200 HTML) and JSON error fallback messaging with topic-specific email
 *   - Mobile (390x844) zero horizontal overflow and touch-target fit assertions
 *
 * Uses Puppeteer (not Playwright) so CI shard planning does not pin it to
 * Playwright shard 1.
 *
 * Run: node scripts/contact-form.browser.test.js
 */

const assert = require("assert");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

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

async function clickCentered(page, selector) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) el.scrollIntoView({ block: "center", behavior: "instant" });
  }, selector);
  await page.click(selector);
}

async function typeCentered(page, selector, text) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) el.scrollIntoView({ block: "center", behavior: "instant" });
  }, selector);
  await page.type(selector, text);
}

async function openContactPage(browser, base, opts = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const pageErrors = [];
  const contactRequests = [];

  page.on("pageerror", (err) => pageErrors.push(String(err)));

  if (opts.mobile) {
    await applyPuppeteerMobileViewport(page, opts.mobile === true ? "iphone" : opts.mobile);
  } else {
    await page.setViewport({ width: 1280, height: 800 });
  }

  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    const pathname = url.startsWith(base) ? url.slice(base.length).split("?")[0] : null;

    if (pathname === "/sw.js") {
      return req.abort().catch(() => {});
    }

    if (pathname === "/api/contact") {
      const entry = {
        method: req.method(),
        body: req.postData() || "",
        headers: req.headers()
      };
      contactRequests.push(entry);
      const answer =
        typeof opts.onContact === "function"
          ? opts.onContact(entry, contactRequests.length)
          : {
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ ok: true, sent: true })
            };
      if (answer && answer.abort) {
        return req.abort("failed").catch(() => {});
      }
      return req
        .respond({
          status: answer.status || 200,
          contentType: answer.contentType || "application/json",
          headers: { "Cache-Control": "no-store" },
          body: typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body)
        })
        .catch(() => {});
    }

    if (url.startsWith(base) || url.startsWith("data:")) {
      return req.continue().catch(() => {});
    }
    return req.abort().catch(() => {});
  });

  const query = opts.query || "";
  const routePath = opts.path || "/contact.html";
  await page.goto(`${base}${routePath}${query}`, { waitUntil: "networkidle2" });
  await page.evaluate(
    (turnstileDelayMs) => {
      window.__turnstileLog = { waits: 0, resets: 0 };
      const existing = window.YL_TELEMETRY || {};
      window.YL_TELEMETRY = Object.assign({}, existing, {
        waitForTurnstileToken: function () {
          window.__turnstileLog.waits++;
          return new Promise(function (resolve) {
            setTimeout(function () {
              resolve("mock-turnstile-token");
            }, turnstileDelayMs);
          });
        },
        getTurnstileToken: function () {
          return "mock-turnstile-token";
        },
        resetTurnstile: function () {
          window.__turnstileLog.resets++;
        }
      });
    },
    Number(opts.turnstileDelayMs || 40)
  );
  return { context, page, pageErrors, contactRequests };
}

async function run() {
  console.log("Contact Form Browser Tests (Desktop & Mobile)\n");
  const server = createStaticServer();
  await listenLoopback(server, 0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const browser = await launchBrowser();

  try {
    await checkAsync(
      "[desktop 1280x800] ?order= prefill, ?topic=wholesale bulk-field toggle, Turnstile wait/reset, and /api/contact success focus",
      async () => {
        const session = await openContactPage(browser, base, {
          query: "?order=YL-2026-889&topic=wholesale",
          turnstileDelayMs: 60
        });
        try {
          const { page, contactRequests, pageErrors } = session;

          const initial = await page.evaluate(() => {
            const topic = document.getElementById("topic");
            const bulk = document.getElementById("contactBulkFields");
            const bulkInputs = Array.from(bulk.querySelectorAll("input, textarea, select"));
            const orderRef = document.getElementById("orderRef");
            const msg = document.getElementById("message");
            const selfServeHrefs = Array.from(
              document.querySelectorAll(".contact-self-serve a[href]")
            ).map((a) => a.getAttribute("href"));
            return {
              topicValue: topic.value,
              bulkHidden: bulk.hidden,
              allBulkEnabled: bulkInputs.length > 0 && bulkInputs.every((el) => !el.disabled),
              orderRefValue: orderRef ? orderRef.value : null,
              messageValue: msg.value,
              selfServeHrefs
            };
          });
          assert.strictEqual(initial.topicValue, "wholesale", "topic preselected to wholesale");
          assert.strictEqual(initial.bulkHidden, false, "bulk fields visible for wholesale topic");
          assert.strictEqual(initial.allBulkEnabled, true, "bulk inputs enabled for wholesale");
          assert.strictEqual(
            initial.orderRefValue,
            "YL-2026-889",
            "order reference prefilled in #orderRef"
          );
          assert.strictEqual(
            initial.messageValue,
            "",
            "message textarea left empty when #orderRef is present"
          );
          assert(
            initial.selfServeHrefs.includes("orders.html") &&
              initial.selfServeHrefs.includes("shop.html#gift-cards") &&
              initial.selfServeHrefs.includes("policies.html"),
            `self-serve banner links to orders, gift cards, and policies: ${JSON.stringify(initial.selfServeHrefs)}`
          );

          // Switch topic to general -> bulk fields hide & disable; switch to custom -> reveal & enable
          await page.select("#topic", "general");
          const generalState = await page.evaluate(() => {
            const bulk = document.getElementById("contactBulkFields");
            const bulkInputs = Array.from(bulk.querySelectorAll("input, textarea, select"));
            return {
              bulkHidden: bulk.hidden,
              allBulkDisabled: bulkInputs.length > 0 && bulkInputs.every((el) => el.disabled)
            };
          });
          assert.strictEqual(generalState.bulkHidden, true, "general hides bulk fields");
          assert.strictEqual(generalState.allBulkDisabled, true, "general disables bulk inputs");

          await page.select("#topic", "custom");
          const customVisible = await page.evaluate(
            () => !document.getElementById("contactBulkFields").hidden
          );
          assert.strictEqual(customVisible, true, "custom reveals bulk fields");

          await typeCentered(page, "#name", "Savanna Fan");
          await typeCentered(page, "#email", "buyer@example.com");
          await typeCentered(page, "#organization", "Blue Ridge Apothecary");
          await typeCentered(page, "#quantity", "36 units");
          await typeCentered(page, "#message", "Looking for a custom wedding favor run.");

          await clickCentered(page, '.contact-form button[type="submit"]');

          // While Turnstile wait is pending, submit button is disabled with Sending… label
          const pendingState = await page.evaluate(() => {
            const btn = document.querySelector('.contact-form button[type="submit"]');
            return {
              disabled: btn.disabled,
              label: btn.textContent.trim(),
              waits: window.__turnstileLog.waits
            };
          });
          assert.strictEqual(
            pendingState.disabled,
            true,
            "submit disabled while awaiting Turnstile"
          );
          assert(
            /Sending/i.test(pendingState.label),
            `expected Sending label: ${pendingState.label}`
          );
          assert.strictEqual(pendingState.waits, 1, "waitForTurnstileToken invoked once");

          await page.waitForFunction(
            () => {
              const col = document.querySelector(".contact-form-col");
              return !!(col && col.classList.contains("is-submitted"));
            },
            { timeout: 5000 }
          );

          const afterSubmit = await page.evaluate(() => {
            const col = document.querySelector(".contact-form-col");
            const confirm = document.getElementById("contactFormConfirm");
            const btn = document.querySelector('.contact-form button[type="submit"]');
            const bulk = document.getElementById("contactBulkFields");
            return {
              submitted: col.classList.contains("is-submitted"),
              activeId: document.activeElement ? document.activeElement.id : "",
              confirmTabIndex: confirm.getAttribute("tabindex"),
              btnDisabled: btn.disabled,
              btnLabel: btn.textContent.trim(),
              nameValue: document.getElementById("name").value,
              orderRefValue: document.getElementById("orderRef").value,
              bulkHiddenAfterReset: bulk.hidden,
              resets: window.__turnstileLog.resets
            };
          });
          assert.strictEqual(contactRequests.length, 1, "POSTed once to /api/contact");
          assert.strictEqual(contactRequests[0].method, "POST", "request method is POST");
          assert(
            contactRequests[0].body.includes("Blue Ridge Apothecary"),
            "FormData includes organization field"
          );
          assert(
            contactRequests[0].body.includes('name="order_ref"') &&
              contactRequests[0].body.includes("YL-2026-889"),
            "FormData includes structured order_ref field"
          );
          assert.strictEqual(afterSubmit.submitted, true, "column marked is-submitted");
          assert.strictEqual(
            afterSubmit.activeId,
            "contactFormConfirm",
            "focus moved to #contactFormConfirm"
          );
          assert.strictEqual(afterSubmit.confirmTabIndex, "-1", "confirmation has tabindex=-1");
          assert.strictEqual(afterSubmit.btnDisabled, false, "submit button re-enabled");
          assert.strictEqual(afterSubmit.nameValue, "", "form reset after success");
          assert.strictEqual(afterSubmit.orderRefValue, "", "#orderRef cleared on form reset");
          assert.strictEqual(
            afterSubmit.bulkHiddenAfterReset,
            true,
            "bulk fields re-hidden on reset"
          );
          assert.strictEqual(afterSubmit.resets, 1, "Turnstile reset after success");
          assert.strictEqual(
            pageErrors.length,
            0,
            `unexpected page errors: ${pageErrors.join("; ")}`
          );
        } finally {
          await session.context.close();
        }
      }
    );

    await checkAsync(
      "[desktop 1280x800] ignores invalid ?order= param and shows fallback email on 200 HTML (non-JSON) and 500 wholesale errors",
      async () => {
        const session = await openContactPage(browser, base, {
          query: "?order=%3Cscript%3Ealert(1)%3C/script%3E",
          turnstileDelayMs: 10,
          onContact: (_entry, count) => {
            if (count === 1) {
              return {
                status: 200,
                contentType: "text/html",
                body: "<!doctype html><html><body>Edge Error Page</body></html>"
              };
            }
            return {
              status: 500,
              contentType: "application/json",
              body: JSON.stringify({ error: "Mail relay temporarily unavailable." })
            };
          }
        });
        try {
          const { page, contactRequests, pageErrors } = session;

          const invalidPrefill = await page.evaluate(() => ({
            orderRef: document.getElementById("orderRef").value,
            message: document.getElementById("message").value
          }));
          assert.strictEqual(
            invalidPrefill.orderRef,
            "",
            "unsafe ?order= value must not prefill #orderRef"
          );
          assert.strictEqual(
            invalidPrefill.message,
            "",
            "unsafe ?order= value must not prefill message"
          );

          await typeCentered(page, "#name", "Morgan");
          await typeCentered(page, "#email", "morgan@example.com");
          await typeCentered(page, "#message", "Checking on my order status.");
          await clickCentered(page, '.contact-form button[type="submit"]');

          await page.waitForSelector(".form-fallback-note", { timeout: 5000 });
          const htmlFallback = await page.evaluate(() => {
            const col = document.querySelector(".contact-form-col");
            const note = document.querySelector(".form-fallback-note");
            const link = note ? note.querySelector("a") : null;
            const btn = document.querySelector('.contact-form button[type="submit"]');
            return {
              submitted: col.classList.contains("is-submitted"),
              role: note ? note.getAttribute("role") : "",
              text: note ? note.textContent.trim() : "",
              mailto: link ? link.getAttribute("href") : "",
              btnDisabled: btn.disabled,
              resets: window.__turnstileLog.resets
            };
          });
          assert.strictEqual(
            htmlFallback.submitted,
            false,
            "200 HTML must not mark form submitted"
          );
          assert.strictEqual(htmlFallback.role, "alert", "fallback note uses role=alert");
          assert.strictEqual(
            htmlFallback.mailto,
            "mailto:hello@yallternativeliving.com",
            "general topic fallback uses hello@yallternativeliving.com"
          );
          assert.strictEqual(
            htmlFallback.btnDisabled,
            false,
            "submit button restored after HTML error"
          );
          assert.strictEqual(htmlFallback.resets, 1, "Turnstile reset after non-JSON response");

          // Switch to wholesale topic and trigger 500 JSON error -> wholesale fallback email
          await page.select("#topic", "wholesale");
          await clickCentered(page, '.contact-form button[type="submit"]');
          await page.waitForFunction(
            () => {
              const note = document.querySelector(".form-fallback-note");
              return !!(note && /Mail relay temporarily unavailable/i.test(note.textContent));
            },
            { timeout: 5000 }
          );

          const wholesaleFallback = await page.evaluate(() => {
            const note = document.querySelector(".form-fallback-note");
            const link = note ? note.querySelector("a") : null;
            return {
              text: note ? note.textContent.trim() : "",
              mailto: link ? link.getAttribute("href") : "",
              resets: window.__turnstileLog.resets
            };
          });
          assert.strictEqual(contactRequests.length, 2, "two contact POSTs observed");
          assert.strictEqual(
            wholesaleFallback.mailto,
            "mailto:wholesale@yallternativeliving.com",
            "wholesale topic fallback uses wholesale@yallternativeliving.com"
          );
          assert.strictEqual(wholesaleFallback.resets, 2, "Turnstile reset after 500 JSON error");
          assert.strictEqual(
            pageErrors.length,
            0,
            `unexpected page errors: ${pageErrors.join("; ")}`
          );
        } finally {
          await session.context.close();
        }
      }
    );

    await checkAsync(
      "[mobile 390x844] contact form supports order prefill, wholesale bulk fields, error recovery, and success confirmation with zero overflow",
      async () => {
        const session = await openContactPage(browser, base, {
          mobile: "iphone",
          query: "?order=YL-MOB-42&topic=wholesale",
          turnstileDelayMs: 20,
          onContact: (_entry, count) => {
            if (count === 1) {
              return {
                status: 503,
                contentType: "application/json",
                body: JSON.stringify({ error: "Service busy — try again in a moment." })
              };
            }
            return {
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ ok: true, sent: true })
            };
          }
        });
        try {
          const { page, contactRequests, pageErrors } = session;

          const overflowInitial = await measureHorizontalOverflow(page);
          assert.strictEqual(
            overflowInitial.hasOverflow,
            false,
            `mobile contact page overflow on load: ${JSON.stringify(overflowInitial)}`
          );

          const touch = await inspectTouchControls(
            page,
            [
              '.contact-self-serve a[href="orders.html"]',
              '.contact-self-serve a[href="shop.html#gift-cards"]',
              '.contact-self-serve a[href="policies.html"]',
              "#topic",
              "#name",
              "#email",
              "#orderRef",
              "#organization",
              "#quantity",
              "#message",
              '.contact-form button[type="submit"]'
            ],
            { minHeight: 36, minWidth: 44 }
          );
          assert.strictEqual(
            touch.ok,
            true,
            `mobile contact controls failed touch/fit check: ${JSON.stringify(touch.results)}`
          );

          const mobilePrefill = await page.evaluate(() => ({
            orderRef: document.getElementById("orderRef").value,
            message: document.getElementById("message").value
          }));
          assert.strictEqual(
            mobilePrefill.orderRef,
            "YL-MOB-42",
            "mobile order ref prefilled in #orderRef"
          );
          assert.strictEqual(
            mobilePrefill.message,
            "",
            "mobile message textarea left empty when #orderRef is present"
          );

          await typeCentered(page, "#name", "Riley Mobile");
          await typeCentered(page, "#email", "riley@example.com");
          await typeCentered(page, "#organization", "Peachtree Goods");
          await typeCentered(page, "#message", "Wholesale shelf inquiry from phone.");

          // First submit -> 503 error -> wholesale fallback note, zero overflow
          await clickCentered(page, '.contact-form button[type="submit"]');
          await page.waitForSelector(".form-fallback-note", { timeout: 5000 });

          const fallbackCheck = await page.evaluate(() => {
            const note = document.querySelector(".form-fallback-note");
            const link = note ? note.querySelector("a") : null;
            return {
              text: note ? note.textContent.trim() : "",
              mailto: link ? link.getAttribute("href") : ""
            };
          });
          assert(
            /Service busy/i.test(fallbackCheck.text),
            `expected 503 error: ${fallbackCheck.text}`
          );
          assert.strictEqual(
            fallbackCheck.mailto,
            "mailto:wholesale@yallternativeliving.com",
            "mobile wholesale fallback link"
          );

          const overflowError = await measureHorizontalOverflow(page);
          assert.strictEqual(
            overflowError.hasOverflow,
            false,
            `mobile contact overflow on fallback error: ${JSON.stringify(overflowError)}`
          );

          if (process.env.SAVE_SCREENSHOTS === "1") {
            await page.screenshot({ path: "/tmp/contact-form-mobile-error.png" });
          }

          // Second submit -> 200 { ok: true, sent: true } -> confirmation focused, fallback removed, zero overflow
          await clickCentered(page, '.contact-form button[type="submit"]');
          await page.waitForFunction(
            () => {
              const col = document.querySelector(".contact-form-col");
              return !!(col && col.classList.contains("is-submitted"));
            },
            { timeout: 5000 }
          );

          const confirmState = await page.evaluate(() => ({
            activeId: document.activeElement ? document.activeElement.id : "",
            fallbackGone: !document.querySelector(".form-fallback-note"),
            orderRefAfterReset: document.getElementById("orderRef").value,
            resets: window.__turnstileLog.resets
          }));
          assert.strictEqual(contactRequests.length, 2, "retried contact POST succeeded");
          assert(
            contactRequests[1].body.includes('name="order_ref"') &&
              contactRequests[1].body.includes("YL-MOB-42"),
            "mobile FormData includes structured order_ref field"
          );
          assert.strictEqual(confirmState.activeId, "contactFormConfirm", "mobile confirm focused");
          assert.strictEqual(confirmState.fallbackGone, true, "old fallback removed on success");
          assert.strictEqual(
            confirmState.orderRefAfterReset,
            "",
            "mobile #orderRef cleared on form reset"
          );
          assert.strictEqual(confirmState.resets, 2, "Turnstile reset on both attempts");

          const overflowConfirm = await measureHorizontalOverflow(page);
          assert.strictEqual(
            overflowConfirm.hasOverflow,
            false,
            `mobile contact overflow on confirmation: ${JSON.stringify(overflowConfirm)}`
          );

          if (process.env.SAVE_SCREENSHOTS === "1") {
            await page.screenshot({ path: "/tmp/contact-form-mobile-confirm.png" });
          }

          assert.strictEqual(
            pageErrors.length,
            0,
            `unexpected page errors: ${pageErrors.join("; ")}`
          );
        } finally {
          await session.context.close();
        }
      }
    );

    await checkAsync(
      "[desktop 1280x800] wholesale.html renders terms + bestsellers, posts B2B fields with topic=wholesale, and shows wholesale@ fallback on error",
      async () => {
        let attempt = 0;
        const session = await openContactPage(browser, base, {
          path: "/wholesale.html",
          onContact: () => {
            attempt++;
            if (attempt === 1) {
              return {
                status: 503,
                body: { ok: false, sent: false, error: "Temporary error. Please email " }
              };
            }
            return { status: 200, body: { ok: true, sent: true } };
          }
        });
        const { page, pageErrors, contactRequests } = session;
        try {
          const initial = await page.evaluate(() => {
            const rows = Array.from(document.querySelectorAll(".wholesale-terms-row")).map(
              (row) => ({
                label: row.querySelector("dt")?.textContent?.trim() || "",
                value: row.querySelector("dd")?.textContent?.trim() || ""
              })
            );
            return {
              rows,
              skuCount: document.querySelectorAll(".wholesale-sku-card").length,
              topicVal: document.querySelector('input[name="topic"]')?.value || ""
            };
          });
          assert.strictEqual(initial.rows.length, 5, "renders all 5 wholesale term rows");
          assert(
            initial.rows.every((r) => r.label.length > 0 && r.value.length > 0),
            "every wholesale term row renders a non-empty label and value"
          );
          assert(
            initial.rows.some((r) => /Opening Order Minimum/i.test(r.label)) &&
              initial.rows.some((r) => /Reorder Minimum/i.test(r.label)) &&
              initial.rows.some((r) => /Wholesale Margin/i.test(r.label)) &&
              initial.rows.some((r) => /Lead Time/i.test(r.label)) &&
              initial.rows.some((r) => /Testers/i.test(r.label)),
            "renders all required wholesale program term labels"
          );
          assert(
            initial.skuCount >= 1,
            `expected featured wholesale SKUs, got ${initial.skuCount}`
          );
          assert.strictEqual(initial.topicVal, "wholesale", "hidden topic is wholesale");

          await typeCentered(page, "#wholesaleName", "Clara Vance");
          await typeCentered(page, "#wholesaleEmail", "buyer@blueridgemercantile.example");
          await typeCentered(page, "#wholesaleOrganization", "Blue Ridge Mercantile");
          await typeCentered(
            page,
            "#wholesaleStorefrontUrl",
            "https://blueridgemercantile.example"
          );
          await page.select("#wholesaleRetailChannel", "Brick-and-Mortar Boutique");
          await typeCentered(page, "#wholesaleCityState", "Asheville, NC");
          await page.select("#wholesaleResaleCert", "Active / On File");
          await page.select("#wholesaleOrderTier", "$400–$750");
          await typeCentered(page, "#wholesaleProductInterest", "Frankincense Salve, Sleep Salve");
          await typeCentered(
            page,
            "#wholesaleMessage",
            "Interested in an opening stockist assortment."
          );

          // First submit -> 503 -> wholesale@ fallback link
          await clickCentered(page, '.contact-form button[type="submit"]');
          await page.waitForSelector(".form-fallback-note", { timeout: 5000 });
          const fallbackHref = await page.$eval(".form-fallback-note a", (el) =>
            el.getAttribute("href")
          );
          assert.strictEqual(
            fallbackHref,
            "mailto:wholesale@yallternativeliving.com",
            "wholesale.html fallback links to wholesale@yallternativeliving.com"
          );

          // Second submit -> 200 -> confirmation state + structured B2B FormData
          await clickCentered(page, '.contact-form button[type="submit"]');
          await page.waitForFunction(
            () => !!document.querySelector(".contact-form-col.is-submitted"),
            { timeout: 5000 }
          );

          const body = contactRequests[1].body;
          assert(
            body.includes('name="topic"') && body.includes("wholesale"),
            "sends topic=wholesale"
          );
          assert(
            body.includes('name="storefront_url"') &&
              body.includes("https://blueridgemercantile.example"),
            "sends storefront_url"
          );
          assert(
            body.includes('name="retail_channel"') && body.includes("Brick-and-Mortar Boutique"),
            "sends retail_channel"
          );
          assert(
            body.includes('name="city_state"') && body.includes("Asheville, NC"),
            "sends city_state"
          );
          assert(
            body.includes('name="resale_cert_status"') && body.includes("Active / On File"),
            "sends resale_cert_status"
          );
          assert(
            body.includes('name="estimated_order_tier"') && body.includes("$400–$750"),
            "sends estimated_order_tier"
          );
          assert.strictEqual(
            pageErrors.length,
            0,
            `unexpected desktop wholesale page errors: ${pageErrors.join("; ")}`
          );
        } finally {
          await session.context.close();
        }
      }
    );

    await checkAsync(
      "[mobile 390x844] wholesale.html has zero horizontal overflow and >=44px form touch targets",
      async () => {
        const session = await openContactPage(browser, base, {
          path: "/wholesale.html",
          mobile: true
        });
        const { page, pageErrors } = session;
        try {
          const overflow = await measureHorizontalOverflow(page);
          assert.strictEqual(
            overflow.hasOverflow,
            false,
            `mobile wholesale overflow: ${JSON.stringify(overflow)}`
          );
          const touch = await inspectTouchControls(
            page,
            [
              "#wholesaleName",
              "#wholesaleEmail",
              "#wholesaleOrganization",
              "#wholesaleStorefrontUrl",
              "#wholesaleRetailChannel",
              "#wholesaleCityState",
              "#wholesaleResaleCert",
              "#wholesaleOrderTier",
              "#wholesaleTargetDate",
              "#wholesaleProductInterest",
              "#wholesaleMessage",
              ".wholesale-form button[type='submit']"
            ],
            { minHeight: 44, minWidth: 44 }
          );
          assert.strictEqual(
            touch.ok,
            true,
            `undersized or clipped wholesale form controls: ${JSON.stringify(touch.results.filter((r) => !r.ok))}`
          );
          assert.strictEqual(
            pageErrors.length,
            0,
            `unexpected mobile wholesale page errors: ${pageErrors.join("; ")}`
          );
        } finally {
          await session.context.close();
        }
      }
    );

    await checkAsync(
      "[desktop 1280x800] contact.html & wholesale.html required markers, empty/invalid validation, focus recovery, and clearing",
      async () => {
        const session = await openContactPage(browser, base, { path: "/contact.html" });
        const { page, contactRequests, pageErrors } = session;
        try {
          const markers = await page.evaluate(() => ({
            note: !!document.querySelector(".contact-form .form-required-note"),
            stars: document.querySelectorAll(".contact-form .required-star").length,
            hasOptional: /optional/i.test(
              document.querySelector('label[for="orderRef"]')?.textContent || ""
            )
          }));
          assert(markers.note, "contact.html displays .form-required-note");
          assert(markers.stars >= 4, `expected note star + 3 field stars, got ${markers.stars}`);
          assert(markers.hasOptional, "contact.html keeps Order Reference (Optional)");

          await clickCentered(page, '.contact-form button[type="submit"]');
          const invalidState = await page.evaluate(() => ({
            activeId: document.activeElement?.id,
            invalidCount: document.querySelectorAll('.contact-form [aria-invalid="true"]').length,
            alertCount: document.querySelectorAll('.contact-form .field-error[role="alert"]').length
          }));
          assert.strictEqual(contactRequests.length, 0, "empty submit must not POST /api/contact");
          assert.strictEqual(invalidState.activeId, "name", "focus moves to first invalid input");
          assert.strictEqual(invalidState.invalidCount, 3, "all 3 required fields flagged invalid");
          assert.strictEqual(invalidState.alertCount, 3, "inline role=alert errors shown");

          await typeCentered(page, "#name", "Ada");
          await typeCentered(page, "#email", "not-an-email");
          await typeCentered(page, "#message", "Hi!");
          const clearedAfterValidName = await page.evaluate(() => ({
            nameInvalid: document.getElementById("name").getAttribute("aria-invalid"),
            emailInvalid: document.getElementById("email").getAttribute("aria-invalid"),
            msgInvalid: document.getElementById("message").getAttribute("aria-invalid")
          }));
          assert.strictEqual(clearedAfterValidName.nameInvalid, null, "valid name clears error");
          assert.strictEqual(clearedAfterValidName.emailInvalid, "true", "bad email stays invalid");
          assert.strictEqual(clearedAfterValidName.msgInvalid, null, "valid message clears error");

          await typeCentered(page, "#email", "bad");
          const emailCleared = await page.evaluate(() =>
            document.getElementById("email").getAttribute("aria-invalid")
          );
          assert.strictEqual(emailCleared, "true", "still-invalid email remains invalid");
          await page.$eval("#email", (el) => {
            el.value = "ada@example.com";
            el.dispatchEvent(new Event("input", { bubbles: true }));
          });
          const emailFixed = await page.evaluate(() =>
            document.getElementById("email").getAttribute("aria-invalid")
          );
          assert.strictEqual(emailFixed, null, "valid email clears error immediately");
          assert.strictEqual(
            pageErrors.length,
            0,
            `unexpected contact validation errors: ${pageErrors.join("; ")}`
          );
        } finally {
          await session.context.close();
        }

        const wholesaleSession = await openContactPage(browser, base, { path: "/wholesale.html" });
        const { page: wPage, contactRequests: wRequests, pageErrors: wErrors } = wholesaleSession;
        try {
          const wMarkers = await wPage.evaluate(() => ({
            note: !!document.querySelector(".contact-form .form-required-note"),
            stars: document.querySelectorAll(".contact-form .required-star").length,
            optionalCount: document.querySelectorAll(".contact-form .optional-tag").length
          }));
          assert(wMarkers.note, "wholesale.html displays .form-required-note");
          assert(
            wMarkers.stars >= 9,
            `expected note star + 8 required field stars on wholesale.html, got ${wMarkers.stars}`
          );
          assert(
            wMarkers.optionalCount >= 3,
            `expected optional tags on wholesale.html, got ${wMarkers.optionalCount}`
          );

          await clickCentered(wPage, '.contact-form button[type="submit"]');
          const wInvalidState = await wPage.evaluate(() => ({
            activeId: document.activeElement?.id,
            invalidIds: [...document.querySelectorAll('.contact-form [aria-invalid="true"]')].map(
              (el) => el.id
            ),
            alertCount: document.querySelectorAll('.contact-form .field-error[role="alert"]').length
          }));
          assert.strictEqual(
            wRequests.length,
            0,
            "empty wholesale submit must not POST /api/contact"
          );
          assert.strictEqual(
            wInvalidState.activeId,
            "wholesaleName",
            "focus moves to #wholesaleName on empty wholesale submit"
          );
          assert.strictEqual(
            wInvalidState.invalidIds.length,
            8,
            `all 8 required wholesale fields flagged invalid, got ${wInvalidState.invalidIds.join(", ")}`
          );
          for (const expectedId of [
            "wholesaleName",
            "wholesaleEmail",
            "wholesaleOrganization",
            "wholesaleRetailChannel",
            "wholesaleCityState",
            "wholesaleResaleCert",
            "wholesaleOrderTier",
            "wholesaleMessage"
          ]) {
            assert(
              wInvalidState.invalidIds.includes(expectedId),
              `expected #${expectedId} to be flagged aria-invalid="true"`
            );
          }
          assert.strictEqual(
            wInvalidState.alertCount,
            8,
            "all 8 wholesale required controls render inline role=alert errors"
          );

          // Invalid email stays invalid on input; valid text inputs clear immediately on input
          await typeCentered(wPage, "#wholesaleName", "Clara Vance");
          await typeCentered(wPage, "#wholesaleEmail", "not-an-email");
          await typeCentered(wPage, "#wholesaleOrganization", "Blue Ridge Mercantile");
          await typeCentered(wPage, "#wholesaleCityState", "Asheville, NC");
          await typeCentered(wPage, "#wholesaleMessage", "Interested in wholesale salves.");

          const afterTextInput = await wPage.evaluate(() => ({
            nameInvalid: document.getElementById("wholesaleName").getAttribute("aria-invalid"),
            emailInvalid: document.getElementById("wholesaleEmail").getAttribute("aria-invalid"),
            orgInvalid: document
              .getElementById("wholesaleOrganization")
              .getAttribute("aria-invalid"),
            cityInvalid: document.getElementById("wholesaleCityState").getAttribute("aria-invalid"),
            msgInvalid: document.getElementById("wholesaleMessage").getAttribute("aria-invalid"),
            channelInvalid: document
              .getElementById("wholesaleRetailChannel")
              .getAttribute("aria-invalid"),
            certInvalid: document
              .getElementById("wholesaleResaleCert")
              .getAttribute("aria-invalid"),
            tierInvalid: document.getElementById("wholesaleOrderTier").getAttribute("aria-invalid")
          }));
          assert.strictEqual(afterTextInput.nameInvalid, null, "valid wholesaleName clears error");
          assert.strictEqual(
            afterTextInput.emailInvalid,
            "true",
            "invalid wholesaleEmail stays flagged"
          );
          assert.strictEqual(
            afterTextInput.orgInvalid,
            null,
            "valid wholesaleOrganization clears error"
          );
          assert.strictEqual(
            afterTextInput.cityInvalid,
            null,
            "valid wholesaleCityState clears error"
          );
          assert.strictEqual(
            afterTextInput.msgInvalid,
            null,
            "valid wholesaleMessage clears error"
          );
          assert.strictEqual(
            afterTextInput.channelInvalid,
            "true",
            "unselected wholesaleRetailChannel stays invalid"
          );
          assert.strictEqual(
            afterTextInput.certInvalid,
            "true",
            "unselected wholesaleResaleCert stays invalid"
          );
          assert.strictEqual(
            afterTextInput.tierInvalid,
            "true",
            "unselected wholesaleOrderTier stays invalid"
          );

          // Fix email via input event and select valid options via change events
          await wPage.$eval("#wholesaleEmail", (el) => {
            el.value = "buyer@blueridgemercantile.com";
            el.dispatchEvent(new Event("input", { bubbles: true }));
          });
          await wPage.select("#wholesaleRetailChannel", "Brick-and-Mortar Boutique");
          await wPage.select("#wholesaleResaleCert", "Active / On File");
          await wPage.select("#wholesaleOrderTier", "$400–$750");

          const afterAllFixed = await wPage.evaluate(() => ({
            invalidCount: document.querySelectorAll('.contact-form [aria-invalid="true"]').length,
            alertCount: document.querySelectorAll('.contact-form .field-error[role="alert"]').length
          }));
          assert.strictEqual(
            afterAllFixed.invalidCount,
            0,
            "all 8 wholesale controls clear aria-invalid after input/change"
          );
          assert.strictEqual(
            afterAllFixed.alertCount,
            0,
            "all 8 wholesale role=alert messages clear after input/change"
          );
          assert.strictEqual(
            wErrors.length,
            0,
            `unexpected wholesale validation errors: ${wErrors.join("; ")}`
          );
        } finally {
          await wholesaleSession.context.close();
        }
      }
    );
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\nContact form browser tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
