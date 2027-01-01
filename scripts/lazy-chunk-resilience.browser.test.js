#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Mobile browser resilience suite verifying lazy-chunk load
 * failure alerts, graceful degradation, and retry recovery via Puppeteer
 * request interception on a mobile viewport (<= 430px):
 *   1. PDP Buy Now: aborting cart-checkout.js renders visible #yl-lazy-load-alert
 *      and retrying loads cart-checkout.js and reaches checkout.
 *   2. Cart Drawer without optional cart-milestones.js: drawer still opens cleanly
 *      with safe fallback shipping milestones.
 *   3. Cart Drawer abort & retry: aborting cart-drawer.js renders visible
 *      #yl-lazy-load-alert and retrying loads and opens the drawer.
 *   4. Product Details retry: aborting products-details-data.js removes the failed
 *      <script> tag so retrying loads window.YL_PRODUCT_DETAILS instead of hanging.
 *
 * Run: node scripts/lazy-chunk-resilience.browser.test.js
 */

const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { applyPuppeteerMobileViewport } = require("./lib/mobile-viewport.js");
const { createStaticServer, listenLoopback } = require("./serve.js");

let passed = 0;
let failed = 0;

function check(label, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.error(`  ✗ ${label}${detail ? ` -- ${detail}` : ""}`);
  }
}

async function waitFor(page, fn, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await page.evaluate(fn);
    if (res) return res;
    await new Promise((r) => setTimeout(r, 80));
  }
  return null;
}

async function createMobilePage(browser) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await applyPuppeteerMobileViewport(page, "iphone");
  await page.setBypassServiceWorker(true);
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e && e.message ? e.message : String(e)));
  return { context, page, pageErrors };
}

function isDrawerOpenInDom() {
  const d = document.getElementById("yl-cart-drawer");
  if (!d) return false;
  if (d.hasAttribute("open")) return true;
  if (d.classList.contains("open")) return true;
  try {
    if (d.matches(":popover-open")) return true;
  } catch {
    /* ignore */
  }
  return false;
}

async function run() {
  console.log("Lazy-Chunk Resilience Mobile Browser Tests\n");

  const server = createStaticServer();
  await listenLoopback(server, 0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const browser = await launchBrowser({
    errorGuard: {
      ignoreFailedRequests: [
        /\/assets\/js\/cart-checkout\.js(?:$|\?)/,
        /\/assets\/js\/cart-milestones\.js(?:$|\?)/,
        /\/assets\/js\/cart-drawer\.js(?:$|\?)/,
        /\/assets\/js\/products-details-data\.js(?:$|\?)/
      ]
    }
  });
  try {
    // Dynamically discover an in-stock PDP href from /shop.html (zero live catalog disk reads)
    let pdpPath = null;
    {
      const { context, page } = await createMobilePage(browser);
      try {
        await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
        pdpPath = await waitFor(page, () => {
          const cards = [...document.querySelectorAll(".product-card, article")];
          for (const card of cards) {
            if (!card.querySelector(".yl-add-item")) continue;
            const link = card.querySelector('a[href*="products/"]');
            if (link && link.getAttribute("href")) return link.getAttribute("href");
          }
          const anyLink = document.querySelector('a[href*="products/"]');
          return anyLink ? anyLink.getAttribute("href") : null;
        });
      } finally {
        await context.close();
      }
    }
    check("dynamically discovered an in-stock PDP route from /shop.html", !!pdpPath, pdpPath);

    // 1. PDP Buy Now: abort cart-checkout.js once, verify visible alert, then retry
    if (pdpPath) {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failCheckoutOnce = true;
        const checkoutChunkReqs = [];
        let checkoutApiCalls = 0;
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/cart-checkout.js")) {
            checkoutChunkReqs.push(new URL(u).pathname);
            if (failCheckoutOnce) {
              failCheckoutOnce = false;
              return req.abort("failed");
            }
          }
          if (u.includes("/api/checkout")) {
            checkoutApiCalls++;
            return req.respond({
              status: 400,
              contentType: "application/json",
              body: JSON.stringify({ error: "Mock checkout reached on retry" })
            });
          }
          if (u.includes("/api/")) {
            return req.respond({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({})
            });
          }
          return req.continue();
        });

        const pdpUrl = new URL(pdpPath, `${base}/`).toString();
        await page.goto(pdpUrl, { waitUntil: "networkidle2" });
        const hasBuyNow = await waitFor(
          page,
          () => !!document.querySelector("#pdpBuyNow, .yl-buy-now")
        );
        check("PDP renders Buy Now button on mobile viewport", hasBuyNow === true);

        await page.click("#pdpBuyNow, .yl-buy-now");
        const alertInfo = await waitFor(page, () => {
          const el = document.getElementById("yl-lazy-load-alert");
          if (!el || el.hidden || !el.textContent.trim()) return null;
          const rect = el.getBoundingClientRect();
          return {
            role: el.getAttribute("role"),
            text: el.textContent.trim(),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          };
        });
        check(
          "PDP Buy Now shows visible #yl-lazy-load-alert (role=alert) when cart-checkout.js fails",
          !!alertInfo && alertInfo.role === "alert" && alertInfo.width > 0 && alertInfo.height > 0,
          JSON.stringify(alertInfo)
        );

        if (process.env.CAPTURE_SCREENSHOT) {
          await page.screenshot({ path: process.env.CAPTURE_SCREENSHOT });
        }

        // Retry tap: cart-checkout.js loads and starts checkout
        await page.click("#pdpBuyNow, .yl-buy-now");
        const retried = await waitFor(
          page,
          () => !!window.YL_CART_CHECKOUT && !!window.YL_BUY_NOW,
          8000
        );
        const apiReached = await (async () => {
          const start = Date.now();
          while (Date.now() - start < 5000) {
            if (checkoutApiCalls >= 1) return true;
            await new Promise((r) => setTimeout(r, 80));
          }
          return false;
        })();
        check(
          "retrying PDP Buy Now loads cart-checkout.js and reaches checkout with zero pageerrors",
          retried === true &&
            checkoutChunkReqs.length === 2 &&
            apiReached === true &&
            pageErrors.length === 0,
          JSON.stringify({ retried, checkoutChunkReqs, checkoutApiCalls, pageErrors })
        );
      } finally {
        await context.close();
      }
    }

    // 2. Cart Drawer opens gracefully when optional cart-milestones.js fails to load
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        const milestonesReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/cart-milestones.js")) {
            milestonesReqs.push(new URL(u).pathname);
            return req.abort("failed");
          }
          if (u.includes("/api/")) {
            return req.respond({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({})
            });
          }
          return req.continue();
        });

        await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
        await page.click(".cart-toggle");

        const drawerOpened = await waitFor(page, isDrawerOpenInDom, 8000);
        const state = await page.evaluate(() => {
          const alertEl = document.getElementById("yl-lazy-load-alert");
          const milestones = window.YLCart?.getShippingMilestones?.() || [];
          return {
            hasMilestonesGlobal: !!window.YL_CART_MILESTONES,
            fallbackMilestoneCount: milestones.length,
            alertVisible: !!(alertEl && !alertEl.hidden)
          };
        });
        check(
          "cart drawer still opens with fallback milestones when cart-milestones.js fails",
          drawerOpened === true &&
            milestonesReqs.length >= 1 &&
            state.hasMilestonesGlobal === false &&
            state.fallbackMilestoneCount >= 1 &&
            state.alertVisible === false &&
            pageErrors.length === 0,
          JSON.stringify({ drawerOpened, milestonesReqs, state, pageErrors })
        );
      } finally {
        await context.close();
      }
    }

    // 3. Cart Drawer abort & retry: abort cart-drawer.js once, verify alert, then retry
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failDrawerOnce = true;
        const drawerReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/cart-drawer.js")) {
            drawerReqs.push(new URL(u).pathname);
            if (failDrawerOnce) {
              failDrawerOnce = false;
              return req.abort("failed");
            }
          }
          if (u.includes("/api/")) {
            return req.respond({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({})
            });
          }
          return req.continue();
        });

        await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
        await page.click(".cart-toggle");

        const alertInfo = await waitFor(page, () => {
          const el = document.getElementById("yl-lazy-load-alert");
          return el && !el.hidden && el.textContent.trim()
            ? { role: el.getAttribute("role"), text: el.textContent.trim() }
            : null;
        });
        check(
          "failed cart-drawer.js load shows visible #yl-lazy-load-alert (role=alert)",
          !!alertInfo && alertInfo.role === "alert",
          JSON.stringify(alertInfo)
        );

        await page.click(".cart-toggle");
        const drawerRecovered = await waitFor(page, isDrawerOpenInDom, 8000);
        check(
          "retrying cart toggle loads cart-drawer.js and opens drawer with zero pageerrors",
          drawerRecovered === true && drawerReqs.length === 2 && pageErrors.length === 0,
          JSON.stringify({ drawerRecovered, drawerReqs, pageErrors })
        );
      } finally {
        await context.close();
      }
    }

    // 4. Product details retry: abort products-details-data.js once, verify script removal & retry
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failDetailsOnce = true;
        const detailsReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/products-details-data.js")) {
            detailsReqs.push(new URL(u).pathname);
            if (failDetailsOnce) {
              failDetailsOnce = false;
              return req.abort("failed");
            }
          }
          if (u.includes("/api/")) {
            return req.respond({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({})
            });
          }
          return req.continue();
        });

        await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
        const pickedTwo = await waitFor(page, () => {
          const btns = [...document.querySelectorAll(".card-compare-btn")];
          return btns.length >= 2;
        });
        check("shop page renders at least two compare buttons on mobile", pickedTwo === true);

        await page.evaluate(() => {
          const btns = [...document.querySelectorAll(".card-compare-btn")];
          btns[0].click();
          btns[1].click();
        });

        const compareOpenReady = await waitFor(page, () => {
          const btn = document.querySelector(".yl-compare-open-btn");
          return !!(btn && !btn.disabled);
        });
        check(
          "compare bar enables open button after selecting two products",
          compareOpenReady === true
        );

        await page.click(".yl-compare-open-btn");
        const firstModalOpen = await waitFor(page, () => {
          const m = document.getElementById("ylCompareModal");
          return !!(m && (m.open || m.hasAttribute("open")));
        });
        const afterFirstFailure = await page.evaluate(() => ({
          hasDetailsGlobal: !!window.YL_PRODUCT_DETAILS,
          danglingScript: !!document.querySelector('script[src*="products-details-data.js"]')
        }));
        check(
          "failed products-details-data.js removes dead <script> tag instead of leaving it in DOM",
          firstModalOpen === true &&
            detailsReqs.length === 1 &&
            afterFirstFailure.hasDetailsGlobal === false &&
            afterFirstFailure.danglingScript === false,
          JSON.stringify({ firstModalOpen, detailsReqs, afterFirstFailure })
        );

        // Close compare modal and reopen to trigger retry
        await page.click("#ylCompareModal .yl-compare-close-btn");
        await waitFor(page, () => {
          const m = document.getElementById("ylCompareModal");
          return !!(m && !m.open && !m.hasAttribute("open"));
        });

        await page.click(".yl-compare-open-btn");
        const retryRecovered = await waitFor(page, () => {
          const m = document.getElementById("ylCompareModal");
          return !!(m && (m.open || m.hasAttribute("open")) && window.YL_PRODUCT_DETAILS);
        });
        check(
          "retrying compare modal injects fresh products-details-data.js and resolves without hanging",
          retryRecovered === true && detailsReqs.length === 2 && pageErrors.length === 0,
          JSON.stringify({ retryRecovered, detailsReqs, pageErrors })
        );
      } finally {
        await context.close();
      }
    }
  } finally {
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
