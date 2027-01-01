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
  past: [
    {
      id: "fixture-past-market-2025-10-18",
      date: "2025-10-18",
      dateLabel: "October 18, 2025 · Saturday, 11am–5pm",
      name: "Autumn Oddities Market",
      type: "Alt Market",
      location: "Greenville, SC",
      zip: "29601",
      venue: "Judson Mill",
      address: "701 Easley Bridge Rd",
      note: "Fall pop-up with salves and bath soaks."
    },
    {
      id: "fixture-past-market-2025-11-08",
      date: "2025-11-08",
      dateLabel: "November 8, 2025 · Saturday, 12pm–6pm",
      name: "Winter Night Bazaar",
      type: "Alt Market",
      location: "Asheville, NC",
      zip: "28801",
      venue: "Foundy Street",
      address: "37 Foundy St",
      note: "Holiday market with small-batch gifts."
    }
  ]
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

async function openEventsPage(browser, baseUrl, vp, locale, theme) {
  const contextOptions = vp.mobile
    ? playwrightMobileContextOptions("iphone", { serviceWorkers: "block" })
    : {
        viewport: { width: vp.width, height: vp.height },
        isMobile: false,
        hasTouch: false,
        serviceWorkers: "block"
      };
  const context = await browser.newContext(contextOptions);
  if (theme) {
    await context.addInitScript((t) => {
      try {
        window.localStorage.setItem("yl-theme", t);
      } catch {
        // ignore storage errors
      }
      if (document.documentElement) {
        document.documentElement.setAttribute("data-theme", t);
      }
    }, theme);
  }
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
    if (url.includes("/assets/js/events-past-data.js")) {
      return route.fulfill({
        status: 200,
        contentType: "application/javascript; charset=utf-8",
        body: "window.YL_EVENTS_PAST = [];"
      });
    }
    if (url.startsWith(baseUrl) || url.startsWith("data:")) {
      return route.continue();
    }
    return route.abort("blockedbyclient");
  });

  await page.goto(`${baseUrl}${locale.path}`, { waitUntil: "networkidle" });
  if (theme) {
    await page.evaluate((t) => {
      document.documentElement.setAttribute("data-theme", t);
    }, theme);
  }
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

    // WCAG 2.2 SC 1.4.11 non-text border contrast for .event-share-btn and tablet .carousel-pause
    const contrastChecks = [
      {
        name: "768x1024 (tablet)",
        width: 768,
        height: 1024,
        mobile: false,
        expectPauseVisible: true
      },
      {
        name: "1280x900 (desktop)",
        width: 1280,
        height: 900,
        mobile: false,
        expectPauseVisible: false
      }
    ];
    for (const theme of ["dark", "light"]) {
      for (const vp of contrastChecks) {
        await checkAsync(
          `[WCAG 1.4.11 ${theme} @ ${vp.name}] .event-share-btn${vp.expectPauseVisible ? " and .carousel-pause" : ""} borders meet >= 3.0:1 contrast`,
          async () => {
            const { context, page } = await openEventsPage(browser, baseUrl, vp, LOCALES[0], theme);
            try {
              const contrast = await page.evaluate((expectPause) => {
                function parseRgba(str) {
                  if (!str) return null;
                  const m = str.match(
                    /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i
                  );
                  if (!m) return null;
                  return {
                    r: Number(m[1]),
                    g: Number(m[2]),
                    b: Number(m[3]),
                    a: m[4] === undefined ? 1 : Number(m[4])
                  };
                }
                function compositeOver(fg, bg) {
                  const a = fg.a;
                  return {
                    r: fg.r * a + bg.r * (1 - a),
                    g: fg.g * a + bg.g * (1 - a),
                    b: fg.b * a + bg.b * (1 - a),
                    a: 1
                  };
                }
                function luminance(c) {
                  const ch = [c.r, c.g, c.b].map((v) => {
                    const s = v / 255;
                    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                  });
                  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
                }
                function contrastRatio(c1, c2) {
                  const l1 = luminance(c1);
                  const l2 = luminance(c2);
                  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                }
                function findSurfaceBg(node) {
                  let cur = node.parentElement;
                  while (cur) {
                    const bg = parseRgba(getComputedStyle(cur).backgroundColor);
                    if (bg && bg.a >= 0.95) return bg;
                    cur = cur.parentElement;
                  }
                  return parseRgba(getComputedStyle(document.body).backgroundColor);
                }
                function measureBorder(el) {
                  if (!el) return { found: false };
                  const cs = getComputedStyle(el);
                  const rect = el.getBoundingClientRect();
                  const surfaceBg = findSurfaceBg(el);
                  const borderRaw = parseRgba(cs.borderTopColor);
                  const border =
                    borderRaw && surfaceBg ? compositeOver(borderRaw, surfaceBg) : null;
                  const ratio =
                    border && surfaceBg ? Number(contrastRatio(border, surfaceBg).toFixed(2)) : 0;
                  return {
                    found: true,
                    visible: cs.display !== "none" && rect.width > 0 && rect.height > 0,
                    width: Math.round(rect.width * 10) / 10,
                    height: Math.round(rect.height * 10) / 10,
                    borderColor: cs.borderTopColor,
                    ratio
                  };
                }
                const shareBtn = document.querySelector("#upcomingEvents .event-share-btn");
                const pauseBtn = document.querySelector("#pastEvents .carousel-pause");
                return {
                  share: measureBorder(shareBtn),
                  pause: expectPause ? measureBorder(pauseBtn) : null
                };
              }, vp.expectPauseVisible);

              assert.ok(
                contrast.share.found && contrast.share.visible && contrast.share.ratio >= 3.0,
                `Expected .event-share-btn border contrast >= 3.0 in ${theme} @ ${vp.name}, got ${JSON.stringify(contrast.share)}`
              );
              if (vp.expectPauseVisible) {
                assert.ok(
                  contrast.pause &&
                    contrast.pause.found &&
                    contrast.pause.visible &&
                    contrast.pause.width >= 44 &&
                    contrast.pause.height >= 44 &&
                    contrast.pause.ratio >= 3.0,
                  `Expected .carousel-pause border contrast >= 3.0 and >=44px target in ${theme} @ ${vp.name}, got ${JSON.stringify(contrast.pause)}`
                );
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
