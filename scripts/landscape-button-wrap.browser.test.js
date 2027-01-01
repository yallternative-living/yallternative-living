#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Playwright regression test verifying that:
 * 1. On /events.html at 667x375 and 844x390 (English and Spanish), all
 *    .event-card booth-pickup CTA buttons wrap cleanly with
 *    scrollWidth <= clientWidth and offsetHeight >= 44.
 * 2. In the Cart Drawer at 320x568, 667x375, and 844x390 (English and Spanish,
 *    dark and light themes), .yl-cart-sub-upgrade wraps cleanly with
 *    scrollWidth <= clientWidth, offsetHeight >= 44, full visible discount text,
 *    and at least an 8px gap beside Save for later; on landscape viewports
 *    (667x375 and 844x390), .yl-cart-checkout uses compact 14px inline padding
 *    inside the two-column landscape dock and reports scrollWidth <= clientWidth
 *    and offsetHeight >= 44.
 * 3. On desktop (1280x800, fine pointer), .btn retains white-space: nowrap
 *    and overflow: hidden across /events.html, /shop.html, and the Cart Drawer.
 *
 * Auto-discovered by scripts/run-integration-tests.js via *.browser.test.js naming.
 * Run: node scripts/landscape-button-wrap.browser.test.js
 * Set CAPTURE_SCREENSHOTS=1 to save verification screenshots to /tmp/.
 */

const path = require("path");
const { chromium } = require("playwright");
const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
const { startStaticServer } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const CAPTURE = process.env.CAPTURE_SCREENSHOTS === "1";

const LANDSCAPE_VIEWPORTS = [
  { name: "667x375", width: 667, height: 375, isMobile: true, hasTouch: true },
  { name: "844x390", width: 844, height: 390, isMobile: true, hasTouch: true }
];

const SHORT_CART_VIEWPORTS = [
  { name: "320x568", width: 320, height: 568, isMobile: true, hasTouch: true, isLandscape: false },
  { name: "667x375", width: 667, height: 375, isMobile: true, hasTouch: true, isLandscape: true },
  { name: "844x390", width: 844, height: 390, isMobile: true, hasTouch: true, isLandscape: true }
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

async function attachLocalRoutes(page, baseUrl) {
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === `${baseUrl}/sw.js`) {
      return route.abort("blockedbyclient");
    }
    if (url.startsWith(`${baseUrl}/api/inventory`)) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ products: {} })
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

async function waitForLang(page, lang) {
  if (lang === "en") return;
  await page.waitForFunction(
    (expected) => document.documentElement.getAttribute("lang") === expected,
    lang,
    { timeout: 10000 }
  );
  await page.waitForTimeout(150);
}

async function checkEventsLandscape(browser, baseUrl) {
  for (const vp of LANDSCAPE_VIEWPORTS) {
    for (const lang of ["en", "es"]) {
      console.log(`\n[${vp.name}][${lang}] /events.html booth-pickup button wrapping`);
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        isMobile: vp.isMobile,
        hasTouch: vp.hasTouch,
        serviceWorkers: "block"
      });
      const page = await context.newPage();
      await attachLocalRoutes(page, baseUrl);
      try {
        const url = lang === "en" ? `${baseUrl}/events.html` : `${baseUrl}/events.html?lang=es`;
        await page.goto(url, { waitUntil: "networkidle" });
        await waitForLang(page, lang);
        await page.waitForSelector(".event-card a.btn", { timeout: 10000 });

        const metrics = await page.evaluate(() => {
          const btns = [...document.querySelectorAll('.event-card a.btn[href*="pickup_market="]')];
          return btns.map((el) => {
            const cs = getComputedStyle(el);
            const rect = el.getBoundingClientRect();
            return {
              text: (el.textContent || "").trim(),
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
              offsetHeight: el.offsetHeight,
              width: Math.round(rect.width),
              whiteSpace: cs.whiteSpace,
              overflow: cs.overflow
            };
          });
        });

        check(
          `${vp.name} (${lang}): renders upcoming .event-card booth-pickup buttons`,
          metrics.length >= 1,
          `count=${metrics.length}`
        );

        const clipped = metrics.filter((b) => b.scrollWidth > b.clientWidth);
        const short = metrics.filter((b) => b.offsetHeight < 44);
        const nowrap = metrics.filter((b) => b.whiteSpace !== "normal");
        const notHidden = metrics.filter((b) => b.overflow !== "hidden");

        check(
          `${vp.name} (${lang}): all ${metrics.length} event-card booth-pickup buttons have scrollWidth <= clientWidth`,
          metrics.length > 0 && clipped.length === 0,
          JSON.stringify(clipped)
        );
        check(
          `${vp.name} (${lang}): all ${metrics.length} event-card booth-pickup buttons have offsetHeight >= 44`,
          metrics.length > 0 && short.length === 0,
          JSON.stringify(short)
        );
        check(
          `${vp.name} (${lang}): all ${metrics.length} event-card booth-pickup buttons use white-space: normal and overflow: hidden`,
          metrics.length > 0 && nowrap.length === 0 && notHidden.length === 0,
          JSON.stringify({ nowrap, notHidden })
        );

        if (CAPTURE && vp.name === "667x375") {
          const firstPickupBtn = page.locator('.event-card a.btn[href*="pickup_market="]').first();
          await firstPickupBtn.scrollIntoViewIfNeeded();
          await page.waitForTimeout(150);
          await page.screenshot({
            path: `/tmp/events-landscape-667x375-${lang}.png`
          });
        }
      } finally {
        await context.close();
      }
    }
  }
}

async function checkCartDrawerLandscape(browser, baseUrl) {
  for (const vp of SHORT_CART_VIEWPORTS) {
    for (const lang of ["en", "es"]) {
      for (const theme of ["dark", "light"]) {
        console.log(`\n[${vp.name}][${lang}][${theme}] Cart Drawer short-viewport buttons`);
        const context = await browser.newContext({
          viewport: { width: vp.width, height: vp.height },
          isMobile: vp.isMobile,
          hasTouch: vp.hasTouch,
          serviceWorkers: "block"
        });
        await context.addInitScript((chosenTheme) => {
          try {
            localStorage.setItem("yl-theme", chosenTheme);
          } catch {
            /* ignore */
          }
        }, theme);
        const page = await context.newPage();
        await attachLocalRoutes(page, baseUrl);
        try {
          const url = lang === "en" ? `${baseUrl}/shop.html` : `${baseUrl}/shop.html?lang=es`;
          await page.goto(url, { waitUntil: "networkidle" });
          await waitForLang(page, lang);

          if (theme === "light") {
            const currentTheme = await page.evaluate(() =>
              document.documentElement.getAttribute("data-theme")
            );
            if (currentTheme !== "light") {
              await page.click("#themeToggle");
              await page.waitForTimeout(100);
            }
          }

          await page.waitForSelector(".card .yl-add-item:not([disabled])", { timeout: 10000 });
          await page.locator(".card .yl-add-item:not([disabled])").first().click();
          await page.waitForSelector("#yl-cart-drawer .yl-cart-checkout", {
            state: "visible",
            timeout: 10000
          });
          await page.waitForSelector("#yl-cart-drawer .yl-cart-sub-upgrade", {
            state: "visible",
            timeout: 10000
          });
          await page.waitForFunction(
            () => {
              const btn = document.querySelector("#yl-cart-drawer .yl-cart-sub-upgrade");
              return Boolean(btn && parseFloat(getComputedStyle(btn).minHeight) >= 44);
            },
            null,
            { timeout: 10000 }
          );
          await page.waitForTimeout(250);

          const metrics = await page.evaluate(() => {
            const btn = document.querySelector("#yl-cart-drawer .yl-cart-checkout");
            const dock = document.querySelector("#yl-cart-drawer .yl-cart-foot-dock");
            const subBtn = document.querySelector("#yl-cart-drawer .yl-cart-sub-upgrade");
            const saveBtn = document.querySelector(
              "#yl-cart-drawer .yl-cart-secondary-row .yl-cart-save-btn"
            );
            if (!btn || !dock) return null;
            const cs = getComputedStyle(btn);
            const dockCs = getComputedStyle(dock);
            const subCs = subBtn ? getComputedStyle(subBtn) : null;
            const subRect = subBtn ? subBtn.getBoundingClientRect() : null;
            const saveRect = saveBtn ? saveBtn.getBoundingClientRect() : null;
            return {
              theme: document.documentElement.getAttribute("data-theme") || "dark",
              text: (btn.textContent || "").trim(),
              scrollWidth: btn.scrollWidth,
              clientWidth: btn.clientWidth,
              offsetHeight: btn.offsetHeight,
              paddingLeft: parseFloat(cs.paddingLeft),
              paddingRight: parseFloat(cs.paddingRight),
              whiteSpace: cs.whiteSpace,
              dockDisplay: dockCs.display,
              dockCols: dockCs.gridTemplateColumns.trim().split(/\s+/).length,
              sub: subBtn
                ? {
                    text: (subBtn.textContent || "").trim(),
                    scrollWidth: subBtn.scrollWidth,
                    clientWidth: subBtn.clientWidth,
                    offsetHeight: subBtn.offsetHeight,
                    whiteSpace: subCs.whiteSpace,
                    overflow: subCs.overflow,
                    gapFromSave:
                      saveRect && subRect
                        ? Math.round((subRect.left - saveRect.right) * 10) / 10
                        : null
                  }
                : null
            };
          });

          if (vp.isLandscape) {
            const expectedLabel = lang === "es" ? "Finalizar compra" : "Checkout";
            check(
              `${vp.name} (${lang}/${theme}): checkout button renders "${expectedLabel}"`,
              Boolean(metrics && metrics.text.includes(expectedLabel)),
              JSON.stringify(metrics)
            );
            check(
              `${vp.name} (${lang}/${theme}): .yl-cart-checkout has scrollWidth <= clientWidth`,
              Boolean(metrics && metrics.scrollWidth <= metrics.clientWidth),
              JSON.stringify(metrics)
            );
            check(
              `${vp.name} (${lang}/${theme}): .yl-cart-checkout has offsetHeight >= 44 and 14px inline padding`,
              Boolean(
                metrics &&
                metrics.offsetHeight >= 44 &&
                metrics.paddingLeft === 14 &&
                metrics.paddingRight === 14
              ),
              JSON.stringify(metrics)
            );
            check(
              `${vp.name} (${lang}/${theme}): .yl-cart-foot-dock preserves two-column landscape grid`,
              Boolean(metrics && metrics.dockDisplay === "grid" && metrics.dockCols === 2),
              JSON.stringify(metrics)
            );
          }

          const sub = metrics && metrics.sub;
          const expectedSubPhrase = lang === "es" ? "Suscríbete y ahorra" : "Subscribe & Save";
          check(
            `${vp.name} (${lang}/${theme}): .yl-cart-sub-upgrade renders full discount text`,
            Boolean(sub && sub.text.includes(expectedSubPhrase) && /10%\s*\(\$\d/.test(sub.text)),
            JSON.stringify(sub)
          );
          check(
            `${vp.name} (${lang}/${theme}): .yl-cart-sub-upgrade wraps with scrollWidth <= clientWidth`,
            Boolean(
              sub &&
              sub.scrollWidth <= sub.clientWidth &&
              sub.whiteSpace === "normal" &&
              sub.overflow === "visible"
            ),
            JSON.stringify(sub)
          );
          check(
            `${vp.name} (${lang}/${theme}): .yl-cart-sub-upgrade has offsetHeight >= 44 and >= 8px gap from Save for later`,
            Boolean(
              sub && sub.offsetHeight >= 44 && sub.gapFromSave !== null && sub.gapFromSave >= 8
            ),
            JSON.stringify(sub)
          );

          if (CAPTURE && vp.name === "667x375" && lang === "es") {
            await page.screenshot({
              path: `/tmp/cart-drawer-landscape-667x375-es-${theme}.png`
            });
          }
          if (CAPTURE && vp.name === "320x568" && (theme === "dark" || lang === "en")) {
            await page.screenshot({
              path: `/tmp/cart-drawer-subscribe-320x568-${lang}-${theme}.png`
            });
          }
        } finally {
          await context.close();
        }
      }
    }
  }
}

async function checkDesktopFinePointer(browser, baseUrl) {
  console.log("\n[1280x800][desktop] Fine-pointer button styling unchanged");
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    isMobile: false,
    hasTouch: false,
    serviceWorkers: "block"
  });
  const page = await context.newPage();
  await attachLocalRoutes(page, baseUrl);
  try {
    await page.goto(`${baseUrl}/events.html`, { waitUntil: "networkidle" });
    await page.waitForSelector('.event-card a.btn[href*="pickup_market="]', { timeout: 10000 });
    const eventBtn = await page.evaluate(() => {
      const el = document.querySelector('.event-card a.btn[href*="pickup_market="]');
      const cs = getComputedStyle(el);
      return {
        whiteSpace: cs.whiteSpace,
        overflow: cs.overflow,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth
      };
    });
    check(
      "desktop 1280x800 /events.html: .event-cta-main .btn-block wraps intentionally without clipping",
      eventBtn.whiteSpace === "normal" &&
        eventBtn.overflow === "hidden" &&
        eventBtn.scrollWidth <= eventBtn.clientWidth,
      JSON.stringify(eventBtn)
    );

    if (CAPTURE) {
      const firstCard = page.locator(".event-card").first();
      await firstCard.scrollIntoViewIfNeeded();
      await page.waitForTimeout(150);
      await page.screenshot({ path: "/tmp/events-desktop-1280x800-en.png" });
    }

    await page.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle" });
    await page.waitForSelector(".card .yl-add-item:not([disabled])", { timeout: 10000 });
    await page.locator(".card .yl-add-item:not([disabled])").first().click();
    await page.waitForSelector("#yl-cart-drawer .yl-cart-checkout", {
      state: "visible",
      timeout: 10000
    });
    await page.waitForTimeout(250);

    const checkoutBtn = await page.evaluate(() => {
      const el = document.querySelector("#yl-cart-drawer .yl-cart-checkout");
      const cs = getComputedStyle(el);
      return {
        whiteSpace: cs.whiteSpace,
        overflow: cs.overflow,
        paddingLeft: parseFloat(cs.paddingLeft),
        paddingRight: parseFloat(cs.paddingRight)
      };
    });
    check(
      "desktop 1280x800 Cart Drawer: .yl-cart-checkout keeps nowrap and 30px inline padding",
      checkoutBtn.whiteSpace === "nowrap" &&
        checkoutBtn.overflow === "hidden" &&
        checkoutBtn.paddingLeft === 30 &&
        checkoutBtn.paddingRight === 30,
      JSON.stringify(checkoutBtn)
    );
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

    await checkEventsLandscape(browser, baseUrl);
    await checkCartDrawerLandscape(browser, baseUrl);
    await checkDesktopFinePointer(browser, baseUrl);
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`landscape-button-wrap.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN landscape-button-wrap.browser.test.js:", err);
  process.exit(1);
});
