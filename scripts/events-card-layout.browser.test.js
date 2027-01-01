#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Playwright regression test verifying event card action button
 * wrapping and paired calendar pill equal-height stretching on /events.html
 * across mobile and 3-column desktop viewports in English and Spanish.
 *
 * Intercepts /assets/js/events-data.js with deterministic future upcoming
 * event fixtures (booth pickup, RSVP + pickup, and workshop pickup) so the
 * 3-column grid renders identically regardless of live CMS calendar rollover.
 *
 * Run: PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/google-chrome node scripts/events-card-layout.browser.test.js
 */

const assert = require("assert");
const { chromium } = require("playwright");
const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  playwrightMobileContextOptions,
  measureHorizontalOverflow
} = require("./lib/mobile-viewport.js");

const FIXTURE_EVENTS = {
  upcoming: [
    {
      id: "fixture-alt-market-2099-01-30",
      date: "2099-01-30",
      dateLabel: "January 30, 2099 · Saturday, 11am–3pm",
      name: "The Black Lantern Bazaar",
      type: "Alt Market",
      location: "Rock Hill, SC",
      zip: "29730",
      venue: "The Pour Market",
      address: "378 Technology Center Way",
      note: "Oddities, occult, ritual goods & tarot."
    },
    {
      id: "fixture-oddities-market-2099-02-13",
      date: "2099-02-13",
      dateLabel: "February 13, 2099 · Saturday, 11am–6pm",
      name: "The Oddities & Art Market — Anderson",
      type: "Oddities Market",
      location: "Anderson, SC",
      zip: "29625",
      venue: "Anderson Sports & Entertainment Center",
      address: "3027 Martin Luther King Jr Blvd",
      url: "https://example.com/rsvp-market",
      note: "Indoor market with free parking."
    },
    {
      id: "fixture-queer-coven-market-2099-03-13",
      date: "2099-03-13",
      dateLabel: "March 13, 2099 · Saturday, 12pm–5pm (21+)",
      name: "Queer Coven Market",
      type: "Alt Market",
      location: "Charlotte, NC",
      zip: "28209",
      address: "4544 South Blvd H",
      note: "21+ queer market — find our inside spot."
    }
  ],
  past: []
};

const VIEWPORTS = [
  { name: "390x844 (mobile)", width: 390, height: 844, mobile: true },
  { name: "768x1024 (tablet)", width: 768, height: 1024, mobile: false },
  { name: "900x900 (tablet)", width: 900, height: 900, mobile: false },
  { name: "981x900", width: 981, height: 900, mobile: false },
  { name: "1024x900", width: 1024, height: 900, mobile: false },
  { name: "1050x900", width: 1050, height: 900, mobile: false },
  { name: "1130x900", width: 1130, height: 900, mobile: false },
  { name: "1280x900", width: 1280, height: 900, mobile: false }
];

const LOCALES = [
  { lang: "en", path: "/events.html" },
  { lang: "es", path: "/events.html?lang=es" }
];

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

async function openEventsPage(browser, baseUrl, vp, locale) {
  const contextOptions = vp.mobile
    ? playwrightMobileContextOptions("iphone", { serviceWorkers: "block" })
    : {
        viewport: { width: vp.width, height: vp.height },
        isMobile: false,
        hasTouch: false,
        serviceWorkers: "block"
      };
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();

  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url.includes("/assets/js/events-data.js")) {
      return route.fulfill({
        status: 200,
        contentType: "application/javascript; charset=utf-8",
        body: `window.YL_EVENTS = ${JSON.stringify(FIXTURE_EVENTS)};`
      });
    }
    if (url.startsWith(baseUrl) || url.startsWith("data:")) {
      return route.continue();
    }
    return route.abort("blockedbyclient");
  });

  await page.goto(`${baseUrl}${locale.path}`, { waitUntil: "networkidle" });
  await page.waitForFunction(
    (expectedLang) => {
      const cards = document.querySelectorAll("#upcomingEvents .event-card");
      if (cards.length < 3) return false;
      if (expectedLang === "es") {
        if (document.documentElement.getAttribute("lang") !== "es") return false;
        const buttons = Array.from(
          document.querySelectorAll("#upcomingEvents .event-cta-main .btn-block")
        );
        return (
          buttons.length > 0 &&
          buttons.every((b) => !b.textContent.includes("Reserve / Pick Up at This Booth"))
        );
      }
      return true;
    },
    locale.lang,
    { timeout: 10000 }
  );

  await page.evaluate(() => (document.fonts ? document.fonts.ready : Promise.resolve()));
  return { context, page };
}

async function run() {
  console.log("Running events-card-layout.browser.test.js (Playwright layout tests)...\n");
  const server = createStaticServer();
  await listenLoopback(server, 0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    process.env.PLAYWRIGHT_EXECUTABLE_PATH ||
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
    for (const locale of LOCALES) {
      for (const vp of VIEWPORTS) {
        await checkAsync(
          `[${locale.lang.toUpperCase()} @ ${vp.name}] event CTAs wrap without clipping and calendar pills match height`,
          async () => {
            const { context, page } = await openEventsPage(browser, baseUrl, vp, locale);
            try {
              const overflow = await measureHorizontalOverflow(page);
              assert.strictEqual(
                overflow.hasOverflow,
                false,
                `Page horizontal overflow at ${vp.name} (${locale.lang}): ${JSON.stringify(overflow)}`
              );

              const layout = await page.evaluate(() => {
                const grid = document.getElementById("upcomingEvents");
                const gridWidth = grid ? grid.getBoundingClientRect().width : 0;
                const cards = Array.from(document.querySelectorAll("#upcomingEvents .event-card"));
                return {
                  gridWidth,
                  metrics: cards.map((card, cardIdx) => {
                    const cardRect = card.getBoundingClientRect();
                    const ctaButtons = Array.from(
                      card.querySelectorAll(".event-cta-main .btn-block")
                    ).map((btn) => {
                      const cs = window.getComputedStyle(btn);
                      const icon = btn.querySelector(".yl-icon");
                      const iconRect = icon ? icon.getBoundingClientRect() : null;
                      return {
                        text: btn.textContent.trim().replace(/\s+/g, " "),
                        scrollWidth: btn.scrollWidth,
                        clientWidth: btn.clientWidth,
                        whiteSpace: cs.whiteSpace,
                        iconWidth: iconRect ? iconRect.width : null
                      };
                    });

                    const calPills = Array.from(
                      card.querySelectorAll(".event-calendar-pills a")
                    ).map((a) => {
                      const rect = a.getBoundingClientRect();
                      return {
                        text: a.textContent.trim().replace(/\s+/g, " "),
                        height: rect.height,
                        width: rect.width
                      };
                    });

                    return { cardIdx, cardWidth: cardRect.width, ctaButtons, calPills };
                  })
                };
              });
              const { gridWidth, metrics } = layout;

              assert.strictEqual(
                metrics.length,
                3,
                `Expected 3 upcoming event cards, found ${metrics.length}`
              );

              if (vp.width === 768 || vp.width === 900) {
                const lastCard = metrics[metrics.length - 1];
                assert.ok(
                  Math.abs(lastCard.cardWidth - gridWidth) <= 1.5,
                  `Expected trailing odd event card to span full grid width (${gridWidth.toFixed(1)}px), got ${lastCard.cardWidth.toFixed(1)}px at ${vp.name} (${locale.lang})`
                );
                assert.ok(
                  metrics[0].cardWidth < gridWidth * 0.6 && metrics[1].cardWidth < gridWidth * 0.6,
                  `Expected first two event cards to share tablet 2-column row (${metrics[0].cardWidth.toFixed(1)}px, ${metrics[1].cardWidth.toFixed(1)}px in ${gridWidth.toFixed(1)}px) at ${vp.name} (${locale.lang})`
                );
              }

              for (const card of metrics) {
                assert.ok(
                  card.ctaButtons.length >= 1,
                  `Card ${card.cardIdx} missing .event-cta-main .btn-block`
                );
                for (const btn of card.ctaButtons) {
                  assert.ok(
                    btn.scrollWidth <= btn.clientWidth,
                    `Card ${card.cardIdx} CTA "${btn.text}" clips horizontally (${btn.scrollWidth}px > ${btn.clientWidth}px) at ${vp.name} (${locale.lang})`
                  );
                  assert.strictEqual(
                    btn.whiteSpace,
                    "normal",
                    `Card ${card.cardIdx} CTA "${btn.text}" expected white-space: normal, got ${btn.whiteSpace}`
                  );
                  if (btn.iconWidth !== null) {
                    assert.ok(
                      btn.iconWidth >= 11.5,
                      `Card ${card.cardIdx} CTA "${btn.text}" icon compressed to ${btn.iconWidth}px`
                    );
                  }
                }

                assert.strictEqual(
                  card.calPills.length,
                  2,
                  `Card ${card.cardIdx} expected 2 calendar pills, found ${card.calPills.length}`
                );
                const heightDiff = Math.abs(card.calPills[0].height - card.calPills[1].height);
                assert.ok(
                  heightDiff <= 0.5,
                  `Card ${card.cardIdx} calendar pills height mismatch (${card.calPills[0].height.toFixed(1)}px vs ${card.calPills[1].height.toFixed(1)}px, diff=${heightDiff.toFixed(1)}px) at ${vp.name} (${locale.lang})`
                );

                if (vp.width <= 1024) {
                  for (const pill of card.calPills) {
                    assert.ok(
                      pill.height >= 43.5,
                      `Card ${card.cardIdx} calendar pill "${pill.text}" below 44px touch floor (${pill.height.toFixed(1)}px) at ${vp.name} (${locale.lang})`
                    );
                  }
                }
              }
            } finally {
              await context.close();
            }
          }
        );
      }
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\nevents-card-layout.browser.test.js: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
