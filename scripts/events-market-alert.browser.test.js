#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Playwright mobile browser tests for #eventsMarketAlertForm on
 * /events.html (initMarketAlertForm in assets/js/events-engine.js).
 *
 * Exercises mobile touch-target sizing, zero horizontal overflow, empty email
 * validation, confirmed fetch submission with Turnstile mock and analytics,
 * server refusal banner, offline error recovery, and ?market-alerts=saved /
 * ?market-alerts=error query status banners.
 *
 * Intercepts /assets/js/events-data.js with an empty upcoming fixture so
 * #eventsMarketAlertForm renders deterministically regardless of live CMS
 * calendar entries, and mocks window.fetch + Turnstile locally so zero network
 * requests leave loopback.
 *
 * Run: PLAYWRIGHT_EXECUTABLE_PATH=/usr/bin/google-chrome node scripts/events-market-alert.browser.test.js
 */

const assert = require("assert");
const { chromium } = require("playwright");
const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  playwrightMobileContextOptions,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

let passed = 0;
let failed = 0;

async function checkAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}`);
    console.error(`      ${err && err.stack ? err.stack : err}`);
  }
}

async function openEventsMobile(browser, baseUrl, routePath, viewportName = "iphone") {
  const context = await browser.newContext(
    playwrightMobileContextOptions(viewportName, { serviceWorkers: "block" })
  );
  const page = await context.newPage();

  // Keep #eventsMarketAlertForm deterministic regardless of live assets/data/events.json
  await page.route("**/assets/js/events-data.js*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/javascript; charset=utf-8",
      body: "window.YL_EVENTS = { upcoming: [], past: [] };"
    })
  );
  // Block external Turnstile script so zero traffic leaves loopback
  await page.route("https://challenges.cloudflare.com/**", (route) => route.abort());

  await page.goto(`${baseUrl}${routePath}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#eventsMarketAlertForm", { state: "visible", timeout: 10000 });
  return { context, page };
}

async function run() {
  console.log("Running events-market-alert.browser.test.js (Playwright mobile tests)...\n");
  const server = createStaticServer();
  await listenLoopback(server, 0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const executablePath =
    process.env.PLAYWRIGHT_EXECUTABLE_PATH ||
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    process.env.PUPPETEER_EXECUTABLE_PATH ||
    undefined;
  const browser = wrapBrowserWithErrorCollector(
    await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ["--no-sandbox", "--disable-setuid-sandbox"]
    })
  );

  try {
    for (const vpName of ["iphone", "motoG5"]) {
      await checkAsync(
        `mobile layout (${vpName}): zero horizontal overflow and valid touch controls`,
        async () => {
          const { context, page } = await openEventsMobile(
            browser,
            baseUrl,
            "/events.html",
            vpName
          );
          try {
            const overflow = await measureHorizontalOverflow(page);
            assert.strictEqual(
              overflow.hasOverflow,
              false,
              `Expected zero horizontal overflow on ${vpName}, got ${JSON.stringify(overflow)}`
            );

            const controls = await inspectTouchControls(
              page,
              ["#events_alert_email", '#eventsMarketAlertForm button[type="submit"]'],
              { minHeight: 40, minWidth: 40 }
            );
            assert.strictEqual(
              controls.ok,
              true,
              `Touch controls failed on ${vpName}: ${JSON.stringify(controls.results)}`
            );
          } finally {
            await context.close();
          }
        }
      );
    }

    await checkAsync(
      "empty email submission renders polite alert without issuing fetch",
      async () => {
        const { context, page } = await openEventsMobile(
          browser,
          baseUrl,
          "/events.html",
          "iphone"
        );
        try {
          const result = await page.evaluate(async () => {
            let fetchCount = 0;
            window.fetch = async () => {
              fetchCount++;
              return new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { "Content-Type": "application/json" }
              });
            };
            const form = document.querySelector("#eventsMarketAlertForm");
            const email = document.querySelector("#events_alert_email");
            const status = document.querySelector("#eventsMarketAlertStatus");
            form.noValidate = true;
            email.value = "   ";
            form.requestSubmit();
            await new Promise((r) => setTimeout(r, 40));
            return {
              fetchCount,
              hidden: status.hidden,
              role: status.getAttribute("role"),
              text: status.textContent.trim()
            };
          });

          assert.strictEqual(result.fetchCount, 0);
          assert.strictEqual(result.hidden, false);
          assert.strictEqual(result.role, "alert");
          assert.ok(
            result.text.includes("We need an email address"),
            `Unexpected empty-email message: ${result.text}`
          );

          const overflow = await measureHorizontalOverflow(page);
          assert.strictEqual(overflow.hasOverflow, false, JSON.stringify(overflow));
        } finally {
          await context.close();
        }
      }
    );

    await checkAsync(
      "confirmed submission attaches Turnstile token, clears input, shows status banner, and fires analytics",
      async () => {
        const { context, page } = await openEventsMobile(
          browser,
          baseUrl,
          "/events.html",
          "iphone"
        );
        try {
          await page.evaluate(() => {
            window.__marketTest = {
              fetchCalls: [],
              resetCount: 0,
              plausibleCalls: []
            };
            window.YL_TELEMETRY = Object.assign(window.YL_TELEMETRY || {}, {
              waitForTurnstileToken: () => Promise.resolve("mock-mobile-ts-token"),
              resetTurnstile: () => {
                window.__marketTest.resetCount++;
              }
            });
            window.plausible = (eventName) => {
              window.__marketTest.plausibleCalls.push(eventName);
            };
            window.fetch = async (url, opts) => {
              window.__marketTest.fetchCalls.push({
                url: String(url),
                method: opts && opts.method,
                body: opts && opts.body
              });
              return new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { "Content-Type": "application/json" }
              });
            };
          });

          await page.fill("#events_alert_email", "mobile.shopper@example.com");
          await page.click('#eventsMarketAlertForm button[type="submit"]');
          await page.waitForFunction(() => {
            const st = document.querySelector("#eventsMarketAlertStatus");
            return st && !st.hidden && st.textContent.includes("You're on the list");
          });

          const state = await page.evaluate(() => {
            const email = document.querySelector("#events_alert_email");
            const btn = document.querySelector('#eventsMarketAlertForm button[type="submit"]');
            const status = document.querySelector("#eventsMarketAlertStatus");
            return {
              emailValue: email.value,
              btnDisabled: btn.disabled,
              btnText: btn.textContent.trim(),
              role: status.getAttribute("role"),
              statusText: status.textContent.trim(),
              test: window.__marketTest
            };
          });

          assert.strictEqual(state.test.fetchCalls.length, 1);
          assert.ok(state.test.fetchCalls[0].url.includes("/api/market-alerts"));
          assert.strictEqual(state.test.fetchCalls[0].method, "POST");
          const sent = JSON.parse(state.test.fetchCalls[0].body);
          assert.deepStrictEqual(sent, {
            email: "mobile.shopper@example.com",
            "cf-turnstile-response": "mock-mobile-ts-token"
          });
          assert.strictEqual(state.test.resetCount, 1);
          assert.strictEqual(state.emailValue, "");
          assert.strictEqual(state.btnDisabled, false);
          assert.strictEqual(state.role, "status");
          assert.deepStrictEqual(state.test.plausibleCalls, ["Market Alert Signup"]);

          const overflow = await measureHorizontalOverflow(page);
          assert.strictEqual(overflow.hasOverflow, false, JSON.stringify(overflow));
        } finally {
          await context.close();
        }
      }
    );

    await checkAsync(
      "server refusal renders alert banner, preserves email, restores button, and suppresses analytics",
      async () => {
        const { context, page } = await openEventsMobile(
          browser,
          baseUrl,
          "/events.html",
          "iphone"
        );
        try {
          await page.evaluate(() => {
            window.__refusalTest = { resetCount: 0, plausibleCalls: [] };
            window.YL_TELEMETRY = Object.assign(window.YL_TELEMETRY || {}, {
              waitForTurnstileToken: () => Promise.resolve("mock-token"),
              resetTurnstile: () => {
                window.__refusalTest.resetCount++;
              }
            });
            window.plausible = (name) => window.__refusalTest.plausibleCalls.push(name);
            window.fetch = async () =>
              new Response(
                JSON.stringify({ ok: false, error: "Please double-check that email address." }),
                {
                  status: 400,
                  headers: { "Content-Type": "application/json" }
                }
              );
          });

          const origBtnText = await page.textContent(
            '#eventsMarketAlertForm button[type="submit"]'
          );
          await page.fill("#events_alert_email", "typo@example.com");
          await page.click('#eventsMarketAlertForm button[type="submit"]');
          await page.waitForFunction(() => {
            const st = document.querySelector("#eventsMarketAlertStatus");
            return st && !st.hidden && st.getAttribute("role") === "alert";
          });

          const state = await page.evaluate(() => ({
            emailValue: document.querySelector("#events_alert_email").value,
            btnDisabled: document.querySelector('#eventsMarketAlertForm button[type="submit"]')
              .disabled,
            btnText: document
              .querySelector('#eventsMarketAlertForm button[type="submit"]')
              .textContent.trim(),
            statusText: document.querySelector("#eventsMarketAlertStatus").textContent.trim(),
            role: document.querySelector("#eventsMarketAlertStatus").getAttribute("role"),
            test: window.__refusalTest
          }));

          assert.strictEqual(state.statusText, "Please double-check that email address.");
          assert.strictEqual(state.role, "alert");
          assert.strictEqual(state.emailValue, "typo@example.com");
          assert.strictEqual(state.btnDisabled, false);
          assert.strictEqual(state.btnText, origBtnText.trim());
          assert.strictEqual(state.test.resetCount, 1);
          assert.strictEqual(state.test.plausibleCalls.length, 0);

          const overflow = await measureHorizontalOverflow(page);
          assert.strictEqual(overflow.hasOverflow, false, JSON.stringify(overflow));
        } finally {
          await context.close();
        }
      }
    );

    await checkAsync(
      "offline error recovery on narrow mobile viewport (motoG5) allows clean retry",
      async () => {
        const { context, page } = await openEventsMobile(
          browser,
          baseUrl,
          "/events.html",
          "motoG5"
        );
        try {
          await page.evaluate(() => {
            window.__offlineTest = { attempts: 0, resetCount: 0, plausibleCalls: [] };
            window.YL_TELEMETRY = Object.assign(window.YL_TELEMETRY || {}, {
              waitForTurnstileToken: () => Promise.resolve("mock-token"),
              resetTurnstile: () => {
                window.__offlineTest.resetCount++;
              }
            });
            window.plausible = (name) => window.__offlineTest.plausibleCalls.push(name);
            window.fetch = async () => {
              window.__offlineTest.attempts++;
              if (window.__offlineTest.attempts === 1) {
                throw new TypeError("Failed to fetch");
              }
              return new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { "Content-Type": "application/json" }
              });
            };
          });

          const origBtnText = await page.textContent(
            '#eventsMarketAlertForm button[type="submit"]'
          );
          await page.fill("#events_alert_email", "offline.retry@example.com");
          await page.click('#eventsMarketAlertForm button[type="submit"]');
          await page.waitForFunction(() => {
            const st = document.querySelector("#eventsMarketAlertStatus");
            return st && !st.hidden && st.textContent.includes("check your connection");
          });

          const afterOffline = await page.evaluate(() => ({
            emailValue: document.querySelector("#events_alert_email").value,
            btnDisabled: document.querySelector('#eventsMarketAlertForm button[type="submit"]')
              .disabled,
            btnText: document
              .querySelector('#eventsMarketAlertForm button[type="submit"]')
              .textContent.trim(),
            role: document.querySelector("#eventsMarketAlertStatus").getAttribute("role"),
            test: window.__offlineTest
          }));

          assert.strictEqual(afterOffline.emailValue, "offline.retry@example.com");
          assert.strictEqual(afterOffline.btnDisabled, false);
          assert.strictEqual(afterOffline.btnText, origBtnText.trim());
          assert.strictEqual(afterOffline.role, "alert");
          assert.strictEqual(afterOffline.test.resetCount, 1);
          assert.strictEqual(afterOffline.test.plausibleCalls.length, 0);

          const offlineOverflow = await measureHorizontalOverflow(page);
          assert.strictEqual(offlineOverflow.hasOverflow, false, JSON.stringify(offlineOverflow));

          // Retry now that connection is restored
          await page.click('#eventsMarketAlertForm button[type="submit"]');
          await page.waitForFunction(() => {
            const st = document.querySelector("#eventsMarketAlertStatus");
            return st && !st.hidden && st.getAttribute("role") === "status";
          });

          const afterRetry = await page.evaluate(() => ({
            emailValue: document.querySelector("#events_alert_email").value,
            statusText: document.querySelector("#eventsMarketAlertStatus").textContent.trim(),
            test: window.__offlineTest
          }));
          assert.strictEqual(afterRetry.emailValue, "");
          assert.ok(afterRetry.statusText.includes("You're on the list"));
          assert.strictEqual(afterRetry.test.resetCount, 2);
          assert.deepStrictEqual(afterRetry.test.plausibleCalls, ["Market Alert Signup"]);

          const retryOverflow = await measureHorizontalOverflow(page);
          assert.strictEqual(retryOverflow.hasOverflow, false, JSON.stringify(retryOverflow));
        } finally {
          await context.close();
        }
      }
    );

    await checkAsync(
      "?market-alerts=saved query parameter renders confirmation banner inside mobile viewport",
      async () => {
        const { context, page } = await openEventsMobile(
          browser,
          baseUrl,
          "/events.html?market-alerts=saved",
          "iphone"
        );
        try {
          const state = await page.evaluate(() => {
            const st = document.querySelector("#eventsMarketAlertStatus");
            return {
              hidden: st.hidden,
              role: st.getAttribute("role"),
              text: st.textContent.trim()
            };
          });
          assert.strictEqual(state.hidden, false);
          assert.strictEqual(state.role, "status");
          assert.ok(state.text.includes("You're on the list"), state.text);

          const overflow = await measureHorizontalOverflow(page);
          assert.strictEqual(overflow.hasOverflow, false, JSON.stringify(overflow));
        } finally {
          await context.close();
        }
      }
    );

    await checkAsync(
      "?market-alerts=error query parameter renders error alert banner inside mobile viewport",
      async () => {
        const { context, page } = await openEventsMobile(
          browser,
          baseUrl,
          "/events.html?market-alerts=error",
          "motoG5"
        );
        try {
          const state = await page.evaluate(() => {
            const st = document.querySelector("#eventsMarketAlertStatus");
            return {
              hidden: st.hidden,
              role: st.getAttribute("role"),
              text: st.textContent.trim()
            };
          });
          assert.strictEqual(state.hidden, false);
          assert.strictEqual(state.role, "alert");
          assert.ok(state.text.includes("Check the email address"), state.text);

          const overflow = await measureHorizontalOverflow(page);
          assert.strictEqual(overflow.hasOverflow, false, JSON.stringify(overflow));
        } finally {
          await context.close();
        }
      }
    );

    const fixtureEvents = require("./fixtures/catalog/events.json");
    const narrowDesktopUpcoming = Array.from({ length: 9 }, (_, i) => {
      const base = fixtureEvents.upcoming[i % fixtureEvents.upcoming.length];
      return {
        ...base,
        id: `${base.id}-slot-${i + 1}`,
        name: i % 2 === 0 ? `${base.name} — Extended Pickup Label ${i + 1}` : base.name,
        url: "https://example.com/rsvp"
      };
    });

    await checkAsync(
      "populated schedule: #eventsMarketAlertForm mounts once alongside upcoming cards and state/type filters work",
      async () => {
        const context = await browser.newContext(
          playwrightMobileContextOptions("iphone", { serviceWorkers: "block" })
        );
        const page = await context.newPage();
        try {
          const fixtureEvents = {
            upcoming: [
              {
                id: "fx-sc-alt",
                name: "Fixture SC Alt Market",
                date: "2028-02-10",
                location: "Rock Hill, SC",
                type: "Alt Market",
                description: "Fixture description."
              },
              {
                id: "fx-nc-expo",
                name: "Fixture NC Expo",
                date: "2028-03-10",
                location: "Charlotte, NC",
                type: "Expo",
                description: "Fixture expo."
              }
            ],
            workshops: [],
            past: []
          };
          await page.route("**/assets/js/events-data.js*", (route) =>
            route.fulfill({
              status: 200,
              contentType: "application/javascript; charset=utf-8",
              body: `window.YL_EVENTS = ${JSON.stringify(fixtureEvents)};`
            })
          );
          await page.route("https://challenges.cloudflare.com/**", (route) => route.abort());
          await page.goto(`${baseUrl}/events.html`, { waitUntil: "domcontentloaded" });
          await page.waitForSelector("#eventsFilterBar:not([hidden])", {
            state: "visible",
            timeout: 10000
          });
          await page.waitForSelector("#eventsMarketAlertForm", {
            state: "visible",
            timeout: 10000
          });

          const initial = await page.evaluate(() => ({
            formCount: document.querySelectorAll("#eventsMarketAlertForm").length,
            cardCount: document.querySelectorAll("#upcomingEvents .event-card").length,
            status: document.querySelector(".events-filter-status")?.textContent.trim() || ""
          }));
          assert.strictEqual(initial.formCount, 1, "Expected exactly one #eventsMarketAlertForm");
          assert.strictEqual(initial.cardCount, 2, "Expected 2 upcoming fixture cards");
          assert.strictEqual(initial.status, "Showing 2 of 2 upcoming markets");

          const overflow = await measureHorizontalOverflow(page);
          assert.strictEqual(
            overflow.hasOverflow,
            false,
            `Expected zero horizontal overflow with filter bar, got ${JSON.stringify(overflow)}`
          );

          const pillControls = await inspectTouchControls(
            page,
            [
              '[data-event-filter="state"][data-value="SC"]',
              '[data-event-filter="type"][data-value="Expo"]'
            ],
            { minHeight: 44, minWidth: 40 }
          );
          assert.strictEqual(
            pillControls.ok,
            true,
            `Filter pill touch targets failed: ${JSON.stringify(pillControls.results)}`
          );

          // Filter to SC -> 1 card
          await page.click('[data-event-filter="state"][data-value="SC"]');
          const afterSc = await page.evaluate(() => ({
            cardCount: document.querySelectorAll("#upcomingEvents .event-card").length,
            status: document.querySelector(".events-filter-status")?.textContent.trim() || "",
            pressed: document
              .querySelector('[data-event-filter="state"][data-value="SC"]')
              ?.getAttribute("aria-pressed")
          }));
          assert.strictEqual(afterSc.cardCount, 1);
          assert.strictEqual(afterSc.status, "Showing 1 of 2 upcoming markets");
          assert.strictEqual(afterSc.pressed, "true");

          // Combine SC + Expo -> 0 matches + Reset restores both
          await page.click('[data-event-filter="type"][data-value="Expo"]');
          await page.waitForSelector(".events-filter-reset", { state: "visible", timeout: 5000 });
          await page.click(".events-filter-reset");
          const afterReset = await page.evaluate(() => ({
            cardCount: document.querySelectorAll("#upcomingEvents .event-card").length,
            status: document.querySelector(".events-filter-status")?.textContent.trim() || ""
          }));
          assert.strictEqual(afterReset.cardCount, 2);
          assert.strictEqual(afterReset.status, "Showing 2 of 2 upcoming markets");
        } finally {
          await context.close();
        }
      }
    );

    for (const width of [981, 1024, 1080]) {
      for (const lang of ["en", "es"]) {
        for (const theme of ["light", "dark"]) {
          await checkAsync(
            `narrow desktop ${width}x900 (${lang}, ${theme}): pickup buttons never clip and icons keep width`,
            async () => {
              const context = await browser.newContext({
                viewport: { width, height: 900 },
                serviceWorkers: "block"
              });
              const page = await context.newPage();
              try {
                await page.addInitScript(
                  ({ initLang, initTheme }) => {
                    localStorage.setItem("yl-lang", initLang);
                    localStorage.setItem("yl-theme", initTheme);
                    if (document.documentElement) {
                      document.documentElement.setAttribute("data-theme", initTheme);
                    }
                  },
                  { initLang: lang, initTheme: theme }
                );
                await page.route("**/assets/js/events-data.js*", (route) =>
                  route.fulfill({
                    status: 200,
                    contentType: "application/javascript; charset=utf-8",
                    body: `window.YL_EVENTS = ${JSON.stringify({
                      upcoming: narrowDesktopUpcoming,
                      workshops: [],
                      past: []
                    })};`
                  })
                );
                await page.route("https://challenges.cloudflare.com/**", (route) => route.abort());
                await page.goto(`${baseUrl}/events.html`, { waitUntil: "domcontentloaded" });
                await page.waitForSelector(".event-cta-main a.btn.btn-primary.btn-sm", {
                  state: "visible",
                  timeout: 10000
                });
                await page.evaluate(async () => {
                  if (document.fonts && document.fonts.ready) {
                    await document.fonts.ready;
                  }
                  if (window.YL_TRANSLATOR && window.YL_TRANSLATOR.setLanguage) {
                    const langVal = localStorage.getItem("yl-lang");
                    if (langVal === "es") {
                      window.YL_TRANSLATOR.setLanguage("es");
                    }
                  }
                });
                if (lang === "es") {
                  await page
                    .waitForFunction(
                      () => document.documentElement.lang.toLowerCase().startsWith("es"),
                      { timeout: 5000 }
                    )
                    .catch(() => {});
                }
                const results = await page.evaluate(() => {
                  const btns = Array.from(
                    document.querySelectorAll(".event-cta-main a.btn.btn-primary.btn-sm")
                  );
                  return btns.map((btn, idx) => {
                    const icon = btn.querySelector(".yl-icon");
                    const iconRect = icon ? icon.getBoundingClientRect() : null;
                    return {
                      idx,
                      text: btn.textContent.trim().slice(0, 60),
                      scrollWidth: btn.scrollWidth,
                      clientWidth: btn.clientWidth,
                      iconWidth: iconRect ? Math.round(iconRect.width) : null
                    };
                  });
                });
                assert.ok(
                  results.length >= 9,
                  `Expected >= 9 pickup buttons, got ${results.length}`
                );
                for (const r of results) {
                  assert.ok(
                    r.scrollWidth <= r.clientWidth,
                    `Clipped pickup button #${r.idx} (${r.text}): scrollWidth=${r.scrollWidth} > clientWidth=${r.clientWidth}`
                  );
                  if (r.iconWidth !== null) {
                    assert.ok(
                      r.iconWidth >= 12,
                      `Squished .yl-icon in button #${r.idx}: width=${r.iconWidth}`
                    );
                  }
                }
              } finally {
                await context.close();
              }
            }
          );
        }
      }
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\nevents-market-alert.browser.test.js: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
