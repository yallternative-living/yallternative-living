#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Playwright regression test verifying that localized CTA labels
 * inside Recently Viewed product cards wrap cleanly without horizontal clipping
 * across mobile, narrow-tablet, tablet, and desktop viewports.
 *
 * Discovers live catalog products and the Spanish `shop.notifyBackInStock`
 * label in-browser, seeds `yl-recently-viewed` with a sold-out (or coming-soon)
 * product and in-stock products, loads `/shop.html?lang=es` at 390x844,
 * 540x900, 768x1024, and 1280x800, and asserts that every
 * `.recently-viewed-foot .btn` and `.recently-viewed-foot .yl-notify-toggle`
 * button has:
 *   - `scrollWidth <= clientWidth` (no horizontal text clipping)
 *   - `offsetHeight >= 44` (meets the 44px touch-target height floor)
 *   - `white-space: normal`
 *
 * Auto-discovered by scripts/run-integration-tests.js via *.browser.test.js naming.
 * Run: node scripts/recently-viewed-cta-wrap.browser.test.js
 * Set CAPTURE_SCREENSHOTS=1 to save verification screenshots to /tmp/.
 */

const path = require("path");
const { chromium } = require("playwright");
const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
const { startStaticServer } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const CAPTURE = process.env.CAPTURE_SCREENSHOTS === "1";

const VIEWPORTS = [
  { name: "390x844", width: 390, height: 844, isMobile: true, hasTouch: true },
  { name: "540x900", width: 540, height: 900, isMobile: false, hasTouch: false },
  { name: "768x1024", width: 768, height: 1024, isMobile: false, hasTouch: false },
  { name: "1280x800", width: 1280, height: 800, isMobile: false, hasTouch: false }
];

let passed = 0;
let failed = 0;
const errors = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ ${desc}${extra ? " -- " + extra : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

async function attachLocalRoutes(page, baseUrl, inventoryPayload) {
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === `${baseUrl}/sw.js`) {
      return route.abort("blockedbyclient");
    }
    if (url.startsWith(`${baseUrl}/api/inventory`)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(inventoryPayload)
      });
    }
    if (url.startsWith(`${baseUrl}/api/`)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: "{}"
      });
    }
    if (url.startsWith(baseUrl) || url.startsWith("data:")) {
      return route.continue();
    }
    return route.abort("blockedbyclient");
  });
}

async function discoverSeedProducts(browser, baseUrl) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    isMobile: false,
    hasTouch: false
  });
  const page = await context.newPage();
  await attachLocalRoutes(page, baseUrl, { products: {} });

  try {
    await page.goto(`${baseUrl}/shop.html?lang=es`, { waitUntil: "networkidle" });
    await page.waitForFunction(
      () =>
        document.documentElement.getAttribute("lang") === "es" &&
        Boolean(window.YL_PRODUCTS && Array.isArray(window.YL_PRODUCTS.products)) &&
        Boolean(window.YL_LOCALES && window.YL_LOCALES.es && window.YL_LOCALES.es.phrases),
      null,
      { timeout: 10000 }
    );

    return await page.evaluate(() => {
      const products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      const esPhrases =
        (window.YL_LOCALES && window.YL_LOCALES.es && window.YL_LOCALES.es.phrases) || {};
      const expectedNotifyText = esPhrases["shop.notifyBackInStock"] || "";

      const isUnavailable = (p) =>
        p && (p.stock === 0 || p.inStock === false || p.comingSoon === true);
      const isBuyable = (p) =>
        p &&
        p.id !== "yallternative-gift-card" &&
        !p.comingSoon &&
        p.inStock !== false &&
        p.stock !== 0;

      const soldOut =
        products.find((p) => p && (p.stock === 0 || p.inStock === false)) ||
        products.find((p) => isUnavailable(p)) ||
        products.find((p) => p && typeof p.stock === "number") ||
        null;

      const inStock =
        products.find((p) => isBuyable(p) && (!soldOut || p.id !== soldOut.id)) || null;
      const secondBuyable =
        products.find(
          (p) =>
            isBuyable(p) && (!soldOut || p.id !== soldOut.id) && (!inStock || p.id !== inStock.id)
        ) || null;

      const chosen = [soldOut, inStock, secondBuyable].filter(Boolean);
      const now = Date.now();
      const seedItems = chosen.map((p, idx) => ({
        id: p.id,
        name: p.name,
        price: p.price,
        image: p.image,
        category: p.category,
        timestamp: now - idx * 1000
      }));

      // If the catalog has no naturally sold-out or coming-soon product, force
      // the first seeded product to 0 stock via the mocked /api/inventory route.
      const forceSoldOutId = soldOut && !isUnavailable(soldOut) ? soldOut.id : null;

      return { seedItems, expectedNotifyText, forceSoldOutId };
    });
  } finally {
    await context.close();
  }
}

async function run() {
  const server = await startStaticServer({ root: ROOT });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    process.env.PLAYWRIGHT_EXECUTABLE_PATH ||
    undefined;

  let browser;
  try {
    browser = wrapBrowserWithErrorCollector(
      await chromium.launch({
        headless: true,
        executablePath,
        args: ["--no-sandbox", "--disable-setuid-sandbox"]
      })
    );

    const { seedItems, expectedNotifyText, forceSoldOutId } = await discoverSeedProducts(
      browser,
      baseUrl
    );

    check(
      "catalog provides >= 2 products to seed yl-recently-viewed",
      seedItems.length >= 2,
      `count=${seedItems.length}`
    );
    check(
      "es locale defines non-empty shop.notifyBackInStock copy",
      typeof expectedNotifyText === "string" && expectedNotifyText.trim().length > 0,
      JSON.stringify(expectedNotifyText)
    );

    const inventoryPayload = forceSoldOutId
      ? { products: { [forceSoldOutId]: { tracked: true, available: 0 } } }
      : { products: {} };

    for (const vp of VIEWPORTS) {
      console.log(`\n[${vp.name}] /shop.html?lang=es Recently Viewed CTA wrapping`);
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch
      });

      await context.addInitScript((items) => {
        try {
          localStorage.setItem("yl-recently-viewed", JSON.stringify(items));
        } catch {
          /* ignore */
        }
      }, seedItems);

      const page = await context.newPage();
      await attachLocalRoutes(page, baseUrl, inventoryPayload);

      try {
        await page.goto(`${baseUrl}/shop.html?lang=es`, { waitUntil: "networkidle" });

        await page.waitForFunction(
          (expectedText) => {
            const sec = document.getElementById("recently-viewed-section");
            const css = document.querySelector(
              'link[rel="stylesheet"][href="/assets/css/recently-viewed.css"]'
            );
            const notify = sec
              ? sec.querySelector(".recently-viewed-foot .yl-notify-toggle")
              : null;
            return Boolean(
              document.documentElement.getAttribute("lang") === "es" &&
              sec &&
              !sec.hidden &&
              css &&
              (css.dataset.ylLoaded === "true" || css.sheet) &&
              notify &&
              (notify.textContent || "").trim() === expectedText
            );
          },
          expectedNotifyText,
          { timeout: 10000 }
        );

        await page.waitForTimeout(150);

        const metrics = await page.evaluate(() => {
          const sec = document.getElementById("recently-viewed-section");
          const collect = (selector) =>
            Array.from(sec.querySelectorAll(selector)).map((el) => {
              const cs = getComputedStyle(el);
              return {
                text: (el.textContent || "").replace(/\s+/g, " ").trim(),
                className: el.className,
                scrollWidth: el.scrollWidth,
                clientWidth: el.clientWidth,
                offsetHeight: el.offsetHeight,
                whiteSpace: cs.whiteSpace,
                textAlign: cs.textAlign
              };
            });

          return {
            lang: document.documentElement.getAttribute("lang"),
            cardCount: sec.querySelectorAll(".recently-viewed-card").length,
            btns: collect(".recently-viewed-foot .btn"),
            notifyBtns: collect(".recently-viewed-foot .yl-notify-toggle")
          };
        });

        check(
          `${vp.name}: renders >= 2 Recently Viewed cards in Spanish`,
          metrics.lang === "es" && metrics.cardCount >= 2,
          JSON.stringify({ lang: metrics.lang, cardCount: metrics.cardCount })
        );

        check(
          `${vp.name}: renders at least one .recently-viewed-foot .btn`,
          metrics.btns.length > 0,
          `count=${metrics.btns.length}`
        );

        check(
          `${vp.name}: renders at least one .recently-viewed-foot .yl-notify-toggle with Spanish label`,
          metrics.notifyBtns.length > 0 &&
            metrics.notifyBtns.some((b) => b.text === expectedNotifyText),
          JSON.stringify(metrics.notifyBtns)
        );

        const clippedBtns = metrics.btns.filter((b) => b.scrollWidth > b.clientWidth);
        const shortBtns = metrics.btns.filter((b) => b.offsetHeight < 44);
        const nowrapBtns = metrics.btns.filter((b) => b.whiteSpace !== "normal");

        check(
          `${vp.name}: all .recently-viewed-foot .btn have scrollWidth <= clientWidth`,
          metrics.btns.length > 0 && clippedBtns.length === 0,
          JSON.stringify(clippedBtns)
        );
        check(
          `${vp.name}: all .recently-viewed-foot .btn have offsetHeight >= 44`,
          metrics.btns.length > 0 && shortBtns.length === 0,
          JSON.stringify(shortBtns)
        );
        check(
          `${vp.name}: all .recently-viewed-foot .btn use white-space: normal`,
          metrics.btns.length > 0 && nowrapBtns.length === 0,
          JSON.stringify(nowrapBtns)
        );

        const clippedNotify = metrics.notifyBtns.filter((b) => b.scrollWidth > b.clientWidth);
        const shortNotify = metrics.notifyBtns.filter((b) => b.offsetHeight < 44);

        check(
          `${vp.name}: all .recently-viewed-foot .yl-notify-toggle have scrollWidth <= clientWidth`,
          metrics.notifyBtns.length > 0 && clippedNotify.length === 0,
          JSON.stringify(clippedNotify)
        );
        check(
          `${vp.name}: all .recently-viewed-foot .yl-notify-toggle have offsetHeight >= 44`,
          metrics.notifyBtns.length > 0 && shortNotify.length === 0,
          JSON.stringify(shortNotify)
        );

        if (CAPTURE) {
          const section = page.locator("#recently-viewed-section");
          await section.scrollIntoViewIfNeeded();
          await page.waitForTimeout(150);
          await section.screenshot({
            path: `/tmp/recently-viewed-cta-wrap-${vp.name}-es.png`
          });
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`recently-viewed-cta-wrap.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN recently-viewed-cta-wrap.browser.test.js:", err);
  process.exit(1);
});
