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
 *   5. Cart Ops abort & retry: aborting cart-ops.js while cart-drawer.js succeeds
 *      renders visible #yl-lazy-load-alert and retrying loads and opens the drawer.
 *   6. Mobile Nav abort & retry: aborting mobile-nav.js on .nav-toggle click
 *      renders visible #yl-lazy-load-alert and retrying loads and opens the menu.
 *   7. Newsletter Signup abort & retry: aborting newsletter-signup.js on form
 *      submit renders visible #yl-lazy-load-alert and retrying completes signup.
 *   8. Promo Banner abort & retry: aborting promo-banner.js on .yl-cart-promo-toggle
 *      click renders visible #yl-lazy-load-alert and retrying opens the promo input.
 *   9. Cart Saved & Cart Subscribe abort & reopen retry: aborting cart-saved.js and
 *      cart-subscribe.js on first drawer open leaves the drawer usable, and closing
 *      and reopening retries both modules and renders their controls.
 *  10. Welcome Modal abort & retry: aborting welcome-modal.js on [data-welcome-trigger]
 *      click renders visible #yl-lazy-load-alert and a second tap opens the modal.
 *  11. PDP degradation: aborting pdp-subscribe.js, pdp-qa.js, and scent-alternatives.js
 *      leaves core PDP actions and sold-out restock alert triggers functional with
 *      zero uncaught pageerrors.
 *  12. Cart Rewards abort & retry: aborting cart-rewards.js on drawer open shows
 *      visible #yl-lazy-load-alert without rendering Free shipping or understated
 *      totals, and retrying loads cart-rewards.js with accurate shipping, total,
 *      promo toggle, and loyalty earn card.
 *  13. Cart Checkout Flow abort & retry: aborting cart-checkout-flow.js during
 *      YLCart.openEmbeddedCheckout shows visible #yl-lazy-load-alert with zero
 *      unhandled rejections and recovers cleanly on retry.
 *
 * Run: node scripts/lazy-chunk-resilience.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { applyPuppeteerMobileViewport } = require("./lib/mobile-viewport.js");
const { createStaticServer, listenLoopback } = require("./serve.js");

const FIXTURES_DIR = path.join(__dirname, "fixtures", "catalog");
const FIXTURE_PRODUCTS = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, "products.json"), "utf8")
);
const FIXTURE_CONTENT = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, "content.json"), "utf8")
);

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

const pollTick = () => new Promise((r) => setTimeout(r, 80));

async function waitFor(page, fn, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await page.evaluate(fn);
    if (res) return res;
    await pollTick();
  }
  return null;
}

async function waitForNode(fn, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true;
    await pollTick();
  }
  return false;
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
        /\/assets\/js\/cart-checkout-flow\.js(?:$|\?)/,
        /\/assets\/js\/cart-milestones\.js(?:$|\?)/,
        /\/assets\/js\/cart-drawer\.js(?:$|\?)/,
        /\/assets\/js\/cart-rewards\.js(?:$|\?)/,
        /\/assets\/js\/products-details-data\.js(?:$|\?)/,
        /\/assets\/js\/cart-ops\.js(?:$|\?)/,
        /\/assets\/js\/mobile-nav\.js(?:$|\?)/,
        /\/assets\/js\/newsletter-signup\.js(?:$|\?)/,
        /\/assets\/js\/promo-banner\.js(?:$|\?)/,
        /\/assets\/js\/cart-saved\.js(?:$|\?)/,
        /\/assets\/js\/cart-subscribe\.js(?:$|\?)/,
        /\/assets\/js\/welcome-modal\.js(?:$|\?)/,
        /\/assets\/js\/scent-alternatives\.js(?:$|\?)/,
        /\/assets\/js\/pdp-subscribe\.js(?:$|\?)/,
        /\/assets\/js\/pdp-qa\.js(?:$|\?)/,
        /\/assets\/js\/events-market-alerts\.js(?:$|\?)/,
        /\/assets\/js\/events-carousel\.js(?:$|\?)/,
        /\/assets\/js\/orders-reorder\.js(?:$|\?)/,
        /\/assets\/js\/orders-loyalty\.js(?:$|\?)/,
        /\/assets\/js\/global-search-bootstrap\.js(?:$|\?)/
      ]
    }
  });
  try {
    // Dynamically discover an in-stock PDP href (and a subscribable product) from /shop.html
    let pdpPath = null;
    let subPdpInfo = null;
    {
      const { context, page } = await createMobilePage(browser);
      try {
        await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
        const discovered = await waitFor(page, () => {
          const cards = [...document.querySelectorAll(".product-card, article")];
          let firstInStockHref = null;
          let firstSub = null;
          const catalog = Array.isArray(window.YL_PRODUCTS?.products)
            ? window.YL_PRODUCTS.products
            : [];
          const subCats = new Set(["salves", "soaks", "body", "ritual"]);
          for (const card of cards) {
            const addBtn = card.querySelector(".yl-add-item");
            if (!addBtn) continue;
            const link = card.querySelector('a[href*="products/"]');
            const href = link && link.getAttribute("href");
            if (!href) continue;
            if (!firstInStockHref) firstInStockHref = href;
            const id = addBtn.getAttribute("data-item-id") || card.getAttribute("data-id") || "";
            const prod = catalog.find((p) => p && p.id === id);
            if (!firstSub && prod && subCats.has(String(prod.category || "").toLowerCase())) {
              firstSub = { href, id };
            }
          }
          if (!firstInStockHref) {
            const anyLink = document.querySelector('a[href*="products/"]');
            firstInStockHref = anyLink ? anyLink.getAttribute("href") : null;
          }
          return firstInStockHref ? { pdpPath: firstInStockHref, subPdpInfo: firstSub } : null;
        });
        if (discovered) {
          pdpPath = discovered.pdpPath;
          subPdpInfo = discovered.subPdpInfo;
        }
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

    // 5. Cart Ops abort & retry: abort cart-ops.js once while cart-drawer.js succeeds
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failCartOpsOnce = true;
        const cartOpsReqs = [];
        const cartDrawerReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/cart-drawer.js")) {
            cartDrawerReqs.push(new URL(u).pathname);
          }
          if (u.includes("/assets/js/cart-ops.js")) {
            cartOpsReqs.push(new URL(u).pathname);
            if (failCartOpsOnce) {
              failCartOpsOnce = false;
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
          if (!el || el.hidden || !el.textContent.trim()) return null;
          const rect = el.getBoundingClientRect();
          return {
            role: el.getAttribute("role"),
            text: el.textContent.trim(),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          };
        });
        const openAfterFail = await page.evaluate(isDrawerOpenInDom);
        check(
          "failed cart-ops.js (with cart-drawer.js loaded) shows visible #yl-lazy-load-alert (role=alert)",
          !!alertInfo &&
            alertInfo.role === "alert" &&
            alertInfo.width > 0 &&
            alertInfo.height > 0 &&
            openAfterFail === false &&
            cartDrawerReqs.length >= 1,
          JSON.stringify({ alertInfo, openAfterFail, cartDrawerReqs, cartOpsReqs })
        );

        await page.click(".cart-toggle");
        const drawerRecovered = await waitFor(page, isDrawerOpenInDom, 8000);
        const hasCartOpsGlobal = await page.evaluate(() => !!window.YL_CART_OPS);
        check(
          "retrying cart toggle loads cart-ops.js and opens drawer with zero pageerrors",
          drawerRecovered === true &&
            hasCartOpsGlobal === true &&
            cartOpsReqs.length === 2 &&
            pageErrors.length === 0,
          JSON.stringify({ drawerRecovered, hasCartOpsGlobal, cartOpsReqs, pageErrors })
        );
      } finally {
        await context.close();
      }
    }

    // 6. Mobile Nav abort & retry: abort mobile-nav.js once on .nav-toggle click
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failMobileNavOnce = true;
        const mobileNavReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/mobile-nav.js")) {
            mobileNavReqs.push(new URL(u).pathname);
            if (failMobileNavOnce) {
              failMobileNavOnce = false;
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
        await page.click(".nav-toggle");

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
        const navOpenAfterFail = await page.evaluate(
          () => !!document.querySelector(".nav-links.open")
        );
        check(
          "failed mobile-nav.js load shows visible #yl-lazy-load-alert (role=alert)",
          !!alertInfo &&
            alertInfo.role === "alert" &&
            alertInfo.width > 0 &&
            alertInfo.height > 0 &&
            navOpenAfterFail === false,
          JSON.stringify({ alertInfo, navOpenAfterFail, mobileNavReqs })
        );

        await page.click(".nav-toggle");
        const navRecovered = await waitFor(
          page,
          () => !!document.querySelector(".nav-links.open") && !!window.YL_MOBILE_NAV,
          8000
        );
        check(
          "retrying .nav-toggle loads mobile-nav.js and opens menu with zero pageerrors",
          navRecovered === true && mobileNavReqs.length === 2 && pageErrors.length === 0,
          JSON.stringify({ navRecovered, mobileNavReqs, pageErrors })
        );
      } finally {
        await context.close();
      }
    }

    // 7. Newsletter Signup abort & retry: abort newsletter-signup.js once on form submit
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failNewsletterOnce = true;
        const newsletterReqs = [];
        let newsletterApiCalls = 0;
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/newsletter-signup.js")) {
            newsletterReqs.push(new URL(u).pathname);
            if (failNewsletterOnce) {
              failNewsletterOnce = false;
              return req.abort("failed");
            }
          }
          if (u.includes("/api/newsletter-signup")) {
            newsletterApiCalls++;
            return req.respond({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({ ok: true })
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

        await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
        const hasNewsletterForm = await waitFor(
          page,
          () => !!document.querySelector('.footer-signup-form input[type="email"]')
        );
        check("shop page renders footer newsletter form on mobile", hasNewsletterForm === true);

        await page.evaluate(
          () =>
            new Promise((resolve) => {
              document
                .querySelector(".footer-signup-form")
                ?.scrollIntoView?.({ behavior: "instant", block: "center" });
              requestAnimationFrame(() => requestAnimationFrame(resolve));
            })
        );
        await page.type('.footer-signup-form input[type="email"]', "resilience@example.com");
        await page.evaluate(
          () =>
            new Promise((resolve) => {
              document
                .querySelector('.footer-signup-form button[type="submit"]')
                ?.scrollIntoView?.({ behavior: "instant", block: "center" });
              requestAnimationFrame(() => requestAnimationFrame(resolve));
            })
        );
        await page.click('.footer-signup-form button[type="submit"]');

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
          "failed newsletter-signup.js load shows visible #yl-lazy-load-alert (role=alert)",
          !!alertInfo && alertInfo.role === "alert" && alertInfo.width > 0 && alertInfo.height > 0,
          JSON.stringify({ alertInfo, newsletterReqs })
        );

        await page.evaluate(
          () =>
            new Promise((resolve) => {
              document
                .querySelector('.footer-signup-form button[type="submit"]')
                ?.scrollIntoView?.({ behavior: "instant", block: "center" });
              requestAnimationFrame(() => requestAnimationFrame(resolve));
            })
        );
        await page.click('.footer-signup-form button[type="submit"]');
        const newsletterRecovered = await waitFor(
          page,
          () =>
            !!window.YL_NEWSLETTER_SIGNUP &&
            !!document.querySelector(".footer-signup.is-subscribed"),
          8000
        );
        check(
          "retrying newsletter submit loads newsletter-signup.js and subscribes with zero pageerrors",
          newsletterRecovered === true &&
            newsletterReqs.length === 2 &&
            newsletterApiCalls >= 1 &&
            pageErrors.length === 0,
          JSON.stringify({ newsletterRecovered, newsletterReqs, newsletterApiCalls, pageErrors })
        );
      } finally {
        await context.close();
      }
    }

    // 8. Promo Banner abort & retry: abort promo-banner.js once on .yl-cart-promo-toggle click
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failPromoOnce = true;
        const promoReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/promo-banner.js")) {
            promoReqs.push(new URL(u).pathname);
            if (failPromoOnce) {
              failPromoOnce = false;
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
        const hasAddBtn = await waitFor(page, () => !!document.querySelector(".yl-add-item"));
        check("shop page renders add-to-cart button for promo drawer test", hasAddBtn === true);

        await page.click(".yl-add-item");
        let drawerOpen = await waitFor(page, isDrawerOpenInDom, 4000);
        if (!drawerOpen) {
          await page.click(".cart-toggle");
          drawerOpen = await waitFor(page, isDrawerOpenInDom, 8000);
        }
        const hasOptionsToggle = await waitFor(
          page,
          () => !!document.querySelector(".yl-cart-options-toggle"),
          8000
        );
        if (hasOptionsToggle) {
          const optionsCollapsed = await page.evaluate(() => {
            const opt = document.querySelector(".yl-cart-options-toggle");
            return !!(opt && opt.getAttribute("aria-expanded") === "false");
          });
          if (optionsCollapsed) {
            await page.evaluate(
              () =>
                new Promise((resolve) => {
                  document
                    .querySelector(".yl-cart-options-toggle")
                    ?.scrollIntoView?.({ behavior: "instant", block: "center" });
                  requestAnimationFrame(() => requestAnimationFrame(resolve));
                })
            );
            await page.click(".yl-cart-options-toggle");
          }
        }
        const hasPromoToggle = await waitFor(
          page,
          () => !!document.querySelector(".yl-cart-promo-toggle"),
          8000
        );
        check(
          "cart drawer opens and renders .yl-cart-promo-toggle on mobile",
          drawerOpen === true && hasPromoToggle === true,
          JSON.stringify({ drawerOpen, hasPromoToggle })
        );

        if (hasPromoToggle) {
          await page.evaluate(() => {
            const btn = document.querySelector(".yl-cart-promo-toggle");
            btn?.scrollIntoView?.({ behavior: "instant", block: "center" });
            btn?.click?.();
          });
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
          const promoInputAfterFail = await page.evaluate(
            () => !!document.querySelector(".yl-cart-promo-input")
          );
          if (process.env.CAPTURE_PROMO_ALERT_SCREENSHOT) {
            await page.screenshot({ path: process.env.CAPTURE_PROMO_ALERT_SCREENSHOT });
          }
          check(
            "failed promo-banner.js load on .yl-cart-promo-toggle shows visible #yl-lazy-load-alert (role=alert)",
            !!alertInfo &&
              alertInfo.role === "alert" &&
              alertInfo.width > 0 &&
              alertInfo.height > 0 &&
              promoInputAfterFail === false,
            JSON.stringify({ alertInfo, promoInputAfterFail, promoReqs })
          );

          await page.evaluate(() => {
            const btn = document.querySelector(".yl-cart-promo-toggle");
            btn?.scrollIntoView?.({ behavior: "instant", block: "center" });
            btn?.click?.();
          });
          const promoRecovered = await waitFor(
            page,
            () => !!window.YL_PROMO_BANNER && !!document.querySelector(".yl-cart-promo-input"),
            8000
          );
          check(
            "retrying .yl-cart-promo-toggle loads promo-banner.js and opens promo input with zero pageerrors",
            promoRecovered === true && promoReqs.length === 2 && pageErrors.length === 0,
            JSON.stringify({ promoRecovered, promoReqs, pageErrors })
          );
        }
      } finally {
        await context.close();
      }
    }

    // 9. Cart Saved & Cart Subscribe abort & reopen retry
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failSavedOnce = true;
        let failSubscribeOnce = true;
        const savedReqs = [];
        const subscribeReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/cart-saved.js")) {
            savedReqs.push(new URL(u).pathname);
            if (failSavedOnce) {
              failSavedOnce = false;
              return req.abort("failed");
            }
          }
          if (u.includes("/assets/js/cart-subscribe.js")) {
            subscribeReqs.push(new URL(u).pathname);
            if (failSubscribeOnce) {
              failSubscribeOnce = false;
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
        const seeded = await waitFor(page, () => {
          const catalog = Array.isArray(window.YL_PRODUCTS?.products)
            ? window.YL_PRODUCTS.products
            : [];
          const subCats = new Set(["salves", "soaks", "body", "ritual"]);
          const inStock = catalog.filter(
            (p) => p && p.id && p.price > 0 && p.inStock !== false && !p.soldOut && !p.comingSoon
          );
          const subProd = inStock.find((p) => subCats.has(String(p.category || "").toLowerCase()));
          const savedProd = inStock.find((p) => p.id !== subProd?.id) || subProd;
          if (!subProd || !savedProd || !window.YLCart) return null;
          if (window.YL_WISHLIST?.add) window.YL_WISHLIST.add(savedProd.id);
          else localStorage.setItem("yl-wishlist", JSON.stringify([savedProd.id]));
          window.YLCart.add({
            id: subProd.id,
            name: subProd.name,
            price: Number(subProd.price),
            qty: 1
          });
          return { subId: subProd.id, savedId: savedProd.id };
        });
        check("seeded subscribable cart item and saved wishlist item on mobile", !!seeded);

        // First open: cart-saved.js and cart-subscribe.js fail, drawer still opens cleanly
        let drawerOpen = await waitFor(page, isDrawerOpenInDom, 4000);
        if (!drawerOpen) {
          await page.click(".cart-toggle");
          drawerOpen = await waitFor(page, isDrawerOpenInDom, 8000);
        }
        const firstState = await waitFor(page, () => {
          const d = document.getElementById("yl-cart-drawer");
          return d && d.querySelector(".yl-cart-item")
            ? {
                hasSavedGlobal: !!window.YL_CART_SAVED,
                hasSubscribeGlobal: !!window.YL_CART_SUBSCRIBE,
                alertVisible: !!(
                  document.getElementById("yl-lazy-load-alert") &&
                  !document.getElementById("yl-lazy-load-alert").hidden
                )
              }
            : null;
        });
        check(
          "cart drawer opens cleanly without alert when cart-saved.js and cart-subscribe.js fail initially",
          drawerOpen === true &&
            savedReqs.length === 1 &&
            subscribeReqs.length === 1 &&
            !!firstState &&
            firstState.hasSavedGlobal === false &&
            firstState.hasSubscribeGlobal === false &&
            firstState.alertVisible === false &&
            pageErrors.length === 0,
          JSON.stringify({ drawerOpen, savedReqs, subscribeReqs, firstState, pageErrors })
        );

        // Close and reopen drawer to trigger reopen retries
        await page.evaluate(() => window.YLCart?.close?.());
        await waitFor(
          page,
          () => {
            const d = document.getElementById("yl-cart-drawer");
            if (!d) return true;
            if (d.hasAttribute("open") || d.classList.contains("open")) return false;
            try {
              if (d.matches(":popover-open")) return false;
            } catch {
              /* ignore */
            }
            return true;
          },
          4000
        );
        await page.click(".cart-toggle");

        const recovered = await waitFor(
          page,
          () => {
            if (!window.YL_CART_SAVED || !window.YL_CART_SUBSCRIBE) return null;
            const hasSubCtrl = !!document.querySelector(
              ".yl-cart-sub-upgrade, .yl-cart-sub-switch, .yl-cart-sub-slot"
            );
            const hasSavedSection = !!document.querySelector(
              ".yl-cart-saved-wrap, .yl-cart-saved-item, [data-cart-action='toggle-saved']"
            );
            return hasSubCtrl && hasSavedSection ? { hasSubCtrl, hasSavedSection } : null;
          },
          8000
        );
        if (process.env.CAPTURE_CART_REOPEN_SCREENSHOT) {
          await page.screenshot({ path: process.env.CAPTURE_CART_REOPEN_SCREENSHOT });
        }
        check(
          "reopening cart drawer retries cart-saved.js and cart-subscribe.js and renders both controls with zero pageerrors",
          !!recovered &&
            savedReqs.length === 2 &&
            subscribeReqs.length === 2 &&
            pageErrors.length === 0,
          JSON.stringify({ recovered, savedReqs, subscribeReqs, pageErrors })
        );
      } finally {
        await context.close();
      }
    }

    // 10. Welcome Modal abort & retry: abort welcome-modal.js once on [data-welcome-trigger] click
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failWelcomeOnce = true;
        const welcomeReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/welcome-modal.js")) {
            welcomeReqs.push(new URL(u).pathname);
            if (failWelcomeOnce) {
              failWelcomeOnce = false;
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
        const welcomeSel = '#yl-welcome-pill [data-welcome-trigger="pill"]';
        const hasWelcomeTrigger = await waitFor(page, () => {
          const btn = document.querySelector('#yl-welcome-pill [data-welcome-trigger="pill"]');
          if (!btn) return false;
          const r = btn.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        check("shop page renders visible welcome offer pill on mobile", hasWelcomeTrigger === true);

        if (hasWelcomeTrigger) {
          await page.click(welcomeSel);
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
          const modalOpenAfterFail = await page.evaluate(() => {
            const m = document.getElementById("yl-welcome-modal");
            return !!(m && (m.open || m.hasAttribute("open")));
          });
          check(
            "failed welcome-modal.js load shows visible #yl-lazy-load-alert (role=alert)",
            !!alertInfo &&
              alertInfo.role === "alert" &&
              alertInfo.width > 0 &&
              alertInfo.height > 0 &&
              modalOpenAfterFail === false,
            JSON.stringify({ alertInfo, modalOpenAfterFail, welcomeReqs })
          );

          await page.click(welcomeSel);
          const welcomeRecovered = await waitFor(
            page,
            () => {
              const m = document.getElementById("yl-welcome-modal");
              return !!(window.YL_WELCOME_MODAL && m && (m.open || m.hasAttribute("open")));
            },
            8000
          );
          if (process.env.CAPTURE_WELCOME_RETRY_SCREENSHOT) {
            await page.screenshot({ path: process.env.CAPTURE_WELCOME_RETRY_SCREENSHOT });
          }
          check(
            "retrying [data-welcome-trigger] loads welcome-modal.js and opens modal with zero pageerrors",
            welcomeRecovered === true && welcomeReqs.length === 2 && pageErrors.length === 0,
            JSON.stringify({ welcomeRecovered, welcomeReqs, pageErrors })
          );
        }
      } finally {
        await context.close();
      }
    }

    // 11. PDP degradation when pdp-subscribe.js, pdp-qa.js, and scent-alternatives.js fail
    if (pdpPath) {
      const targetHref = (subPdpInfo && subPdpInfo.href) || pdpPath;
      const targetId = subPdpInfo && subPdpInfo.id;

      // 11a. In-stock PDP with pdp-subscribe.js & pdp-qa.js aborted
      {
        const { context, page, pageErrors } = await createMobilePage(browser);
        try {
          await page.setRequestInterception(true);
          const subReqs = [];
          const qaReqs = [];
          page.on("request", (req) => {
            const u = req.url();
            if (u.includes("/assets/js/pdp-subscribe.js")) {
              subReqs.push(new URL(u).pathname);
              return req.abort("failed");
            }
            if (u.includes("/assets/js/pdp-qa.js")) {
              qaReqs.push(new URL(u).pathname);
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

          const pdpUrl = new URL(targetHref, `${base}/`).toString();
          await page.goto(pdpUrl, { waitUntil: "networkidle2" });
          const pdpFlags = await page.evaluate(() => {
            const qa = document.getElementById("pdpQa");
            if (qa) qa.scrollIntoView({ behavior: "instant", block: "center" });
            return {
              hasSubBox: !!document.getElementById("pdpSubscribeBox"),
              hasQaSec: !!qa,
              hasAddBtn: !!document.getElementById("pdpAddToCart")
            };
          });
          if (pdpFlags.hasQaSec) {
            await waitForNode(() => qaReqs.length >= 1, 4000);
          }
          if (pdpFlags.hasSubBox) {
            await waitForNode(() => subReqs.length >= 1, 4000);
          }

          await page.evaluate(() => {
            const btn = document.getElementById("pdpAddToCart");
            btn?.scrollIntoView?.({ behavior: "instant", block: "center" });
          });
          await page.click("#pdpAddToCart");
          const addedCount = await waitFor(
            page,
            () => {
              const badge = document.querySelector(".cart-count");
              const n = parseInt(badge?.textContent || "0", 10);
              return n >= 1 || !!document.querySelector("#yl-cart-drawer .yl-cart-item");
            },
            6000
          );
          const alertVisible = await page.evaluate(() => {
            const el = document.getElementById("yl-lazy-load-alert");
            return !!(el && !el.hidden);
          });
          check(
            "PDP core Add to Cart stays functional with zero pageerrors when pdp-subscribe.js and pdp-qa.js fail",
            pdpFlags.hasAddBtn === true &&
              addedCount === true &&
              alertVisible === false &&
              (!pdpFlags.hasSubBox || subReqs.length >= 1) &&
              (!pdpFlags.hasQaSec || qaReqs.length >= 1) &&
              pageErrors.length === 0,
            JSON.stringify({ pdpFlags, subReqs, qaReqs, addedCount, alertVisible, pageErrors })
          );
        } finally {
          await context.close();
        }
      }

      // 11b. Sold-out PDP with scent-alternatives.js aborted
      if (targetId) {
        const { context, page, pageErrors } = await createMobilePage(browser);
        try {
          await page.evaluateOnNewDocument(() => {
            try {
              localStorage.removeItem("yl_live_stock");
            } catch {
              /* ignore */
            }
          });
          await page.setRequestInterception(true);
          const altReqs = [];
          page.on("request", (req) => {
            const u = req.url();
            if (u.includes("/assets/js/scent-alternatives.js")) {
              altReqs.push(new URL(u).pathname);
              return req.abort("failed");
            }
            if (u.includes("/api/inventory")) {
              return req.respond({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                  tracked: true,
                  products: { [targetId]: { tracked: true, available: 0 } }
                })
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

          const pdpUrl = new URL(targetHref, `${base}/`).toString();
          await page.goto(pdpUrl, { waitUntil: "networkidle2" });
          const notifyReady = await waitFor(
            page,
            () => !!document.querySelector(".yl-notify-toggle"),
            6000
          );
          await waitForNode(() => altReqs.length >= 1, 4000);
          const alertVisible = await page.evaluate(() => {
            const el = document.getElementById("yl-lazy-load-alert");
            return !!(el && !el.hidden);
          });
          check(
            "sold-out PDP degrades cleanly with restock trigger intact and zero pageerrors when scent-alternatives.js fails",
            notifyReady === true &&
              altReqs.length >= 1 &&
              alertVisible === false &&
              pageErrors.length === 0,
            JSON.stringify({ notifyReady, altReqs, alertVisible, pageErrors })
          );
        } finally {
          await context.close();
        }
      }
    }

    // 12. Cart Rewards abort & retry on drawer open using deterministic static fixtures
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      const salve = FIXTURE_PRODUCTS.products.find((p) => p && p.id === "frankincense-salve");
      const salvePrice = Number(salve?.price || 20);
      const flatShip = 10;
      const expectedShipText = `$${flatShip}`;
      const expectedTotalText = `$${salvePrice + flatShip}`;
      const fixtureContent = {
        ...FIXTURE_CONTENT,
        site: { ...(FIXTURE_CONTENT.site || {}), enablePromoCodes: true }
      };
      try {
        await page.evaluateOnNewDocument(
          (seededItem) => {
            try {
              localStorage.setItem("yl-cart-v1", JSON.stringify([seededItem]));
            } catch {
              /* ignore */
            }
          },
          {
            id: salve.id,
            name: salve.name,
            price: salvePrice,
            variantLabel: salve.variants?.options?.[0]?.label || "",
            qty: 1
          }
        );
        await page.setRequestInterception(true);
        let failRewardsOnce = true;
        const rewardsReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/products-data.js")) {
            return req.respond({
              status: 200,
              contentType: "application/javascript; charset=utf-8",
              body: `window.YL_PRODUCTS = ${JSON.stringify(FIXTURE_PRODUCTS)};`
            });
          }
          if (u.includes("/assets/js/content-data.js")) {
            return req.respond({
              status: 200,
              contentType: "application/javascript; charset=utf-8",
              body: `window.YL_CONTENT = ${JSON.stringify(fixtureContent)};`
            });
          }
          if (u.includes("/assets/js/cart-rewards.js")) {
            rewardsReqs.push(new URL(u).pathname);
            if (failRewardsOnce) {
              failRewardsOnce = false;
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
          if (!el || el.hidden || !el.textContent.trim()) return null;
          const rect = el.getBoundingClientRect();
          return {
            role: el.getAttribute("role"),
            text: el.textContent.trim(),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          };
        });
        const afterFailState = await page.evaluate(() => ({
          drawerOpen: (() => {
            const d = document.getElementById("yl-cart-drawer");
            if (!d) return false;
            if (d.hasAttribute("open") || d.classList.contains("open")) return true;
            try {
              return d.matches(":popover-open");
            } catch {
              return false;
            }
          })(),
          hasRewardsGlobal: !!window.YL_CART_REWARDS,
          shippingText:
            document.querySelector("#yl-cart-foot .yl-cart-total-shipping")?.textContent?.trim() ||
            ""
        }));
        if (process.env.CAPTURE_REWARDS_ALERT_SCREENSHOT) {
          await page.screenshot({ path: process.env.CAPTURE_REWARDS_ALERT_SCREENSHOT });
        }
        check(
          "failed cart-rewards.js load shows visible #yl-lazy-load-alert and keeps drawer closed without rendering Free shipping",
          !!alertInfo &&
            alertInfo.role === "alert" &&
            alertInfo.width > 0 &&
            alertInfo.height > 0 &&
            afterFailState.drawerOpen === false &&
            afterFailState.hasRewardsGlobal === false &&
            !/free/i.test(afterFailState.shippingText) &&
            rewardsReqs.length === 1,
          JSON.stringify({ alertInfo, afterFailState, rewardsReqs })
        );

        // Retry tap: cart-rewards.js loads and drawer renders accurate shipping, total, promo, and loyalty controls
        await page.click(".cart-toggle");
        const drawerRecovered = await waitFor(page, isDrawerOpenInDom, 8000);
        await page.evaluate(() => {
          const opt = document.querySelector("#yl-cart-foot .yl-cart-options-toggle");
          if (opt && opt.getAttribute("aria-expanded") === "false") opt.click();
        });
        await waitFor(
          page,
          () => !!document.querySelector("#yl-cart-foot .yl-cart-promo-toggle"),
          5000
        );
        const recoveredState = await page.evaluate(() => ({
          hasRewardsGlobal: !!window.YL_CART_REWARDS,
          shippingText:
            document.querySelector("#yl-cart-foot .yl-cart-total-shipping")?.textContent?.trim() ||
            "",
          totalText:
            document.querySelector("#yl-cart-foot .yl-cart-total-due")?.textContent?.trim() || "",
          hasPromoToggle: !!document.querySelector("#yl-cart-foot .yl-cart-promo-toggle"),
          hasLoyaltyEarn: !!document.querySelector("#yl-cart-foot .yl-cart-loyalty-earn")
        }));
        if (process.env.CAPTURE_REWARDS_RECOVERED_SCREENSHOT) {
          await page.screenshot({ path: process.env.CAPTURE_REWARDS_RECOVERED_SCREENSHOT });
        }
        check(
          "retrying cart toggle loads cart-rewards.js and renders accurate shipping, total, promo toggle, and loyalty earn with zero pageerrors",
          drawerRecovered === true &&
            recoveredState.hasRewardsGlobal === true &&
            rewardsReqs.length === 2 &&
            recoveredState.shippingText.includes(expectedShipText) &&
            recoveredState.totalText.includes(expectedTotalText) &&
            recoveredState.hasPromoToggle === true &&
            recoveredState.hasLoyaltyEarn === true &&
            pageErrors.length === 0,
          JSON.stringify({
            drawerRecovered,
            recoveredState,
            expectedShipText,
            expectedTotalText,
            rewardsReqs,
            pageErrors
          })
        );
      } finally {
        await context.close();
      }
    }

    // 13. Cart Checkout Flow abort & retry on YLCart.openEmbeddedCheckout
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failCoFlowOnce = true;
        const coFlowReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/cart-checkout-flow.js")) {
            coFlowReqs.push(new URL(u).pathname);
            if (failCoFlowOnce) {
              failCoFlowOnce = false;
              return req.abort("failed");
            }
          }
          if (u.includes("/assets/js/cart-checkout.js")) {
            return req.respond({
              status: 200,
              contentType: "application/javascript; charset=utf-8",
              body: 'window.YL_CART_CHECKOUT = { openEmbeddedCheckout: () => Promise.resolve({ mode: "embedded-mock" }) };'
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

        await page.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
        const firstRes = await page.evaluate(() =>
          window.YLCart.openEmbeddedCheckout("cs_test_secret", "")
        );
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
          "failed cart-checkout-flow.js on openEmbeddedCheckout shows visible #yl-lazy-load-alert with zero pageerrors",
          firstRes === false &&
            !!alertInfo &&
            alertInfo.role === "alert" &&
            alertInfo.width > 0 &&
            alertInfo.height > 0 &&
            coFlowReqs.length === 1 &&
            pageErrors.length === 0,
          JSON.stringify({ firstRes, alertInfo, coFlowReqs, pageErrors })
        );

        const retryRes = await page.evaluate(() =>
          window.YLCart.openEmbeddedCheckout("cs_test_secret", "")
        );
        const hasCoFlowGlobal = await page.evaluate(() => !!window.YL_CART_CHECKOUT_FLOW);
        check(
          "retrying openEmbeddedCheckout loads cart-checkout-flow.js cleanly with zero pageerrors",
          retryRes &&
            retryRes.mode === "embedded-mock" &&
            hasCoFlowGlobal === true &&
            coFlowReqs.length === 2 &&
            pageErrors.length === 0,
          JSON.stringify({ retryRes, hasCoFlowGlobal, coFlowReqs, pageErrors })
        );
      } finally {
        await context.close();
      }
    }

    const STATIC_EVENTS_FIXTURE_JS = `window.YL_EVENTS = ${JSON.stringify({
      upcoming: [
        {
          id: "fixture-upcoming-market",
          name: "Fixture Spring Market",
          date: "2028-05-15",
          dateLabel: "May 15, 2028 · 10am–4pm",
          location: "Landrum, SC",
          venue: "Depot Pavilion",
          address: "211 N Trade Ave",
          type: "Market",
          note: "Static fixture market for lazy-chunk resilience verification."
        }
      ],
      past: [
        {
          id: "fixture-past-1",
          name: "Fixture Past Market One",
          date: "2026-12-19",
          dateLabel: "December 19, 2026",
          location: "Travelers Rest, SC",
          venue: "Trailblazer Park",
          type: "Holiday Market",
          note: "First past fixture market."
        },
        {
          id: "fixture-past-2",
          name: "Fixture Past Market Two",
          date: "2026-12-13",
          dateLabel: "December 13, 2026",
          location: "Taylors, SC",
          venue: "Aurora Farms",
          type: "Holiday Market",
          note: "Second past fixture market."
        },
        {
          id: "fixture-past-3",
          name: "Fixture Past Market Three",
          date: "2026-12-05",
          dateLabel: "December 5, 2026",
          location: "Asheville, NC",
          venue: "Haywood Park Hotel",
          type: "Holiday Market",
          note: "Third past fixture market."
        }
      ]
    })};`;

    // 12. Events Market Alerts abort & retry on mobile viewport
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failAlertsOnce = true;
        const alertReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/events-data.js")) {
            return req.respond({
              status: 200,
              contentType: "application/javascript",
              body: STATIC_EVENTS_FIXTURE_JS
            });
          }
          if (u.includes("/assets/js/events-market-alerts.js")) {
            alertReqs.push(new URL(u).pathname);
            if (failAlertsOnce) {
              failAlertsOnce = false;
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

        await page.goto(`${base}/events.html`, { waitUntil: "networkidle2" });
        const noticeInfo = await waitFor(page, () => {
          const box = document.querySelector("#eventsMarketAlertPanel .events-module-error");
          const btn = box && box.querySelector(".events-module-retry-btn");
          if (!box || !btn) return null;
          const rect = box.getBoundingClientRect();
          return {
            role: box.getAttribute("role"),
            text: box.textContent.trim(),
            btnText: btn.textContent.trim(),
            width: Math.round(rect.width),
            height: Math.round(rect.height)
          };
        });
        if (process.env.CAPTURE_EVENTS_ALERTS_FAIL_SCREENSHOT) {
          await page.evaluate(() => {
            document
              .getElementById("eventsMarketAlertPanel")
              ?.scrollIntoView?.({ behavior: "instant", block: "center" });
          });
          await page.screenshot({ path: process.env.CAPTURE_EVENTS_ALERTS_FAIL_SCREENSHOT });
        }
        check(
          "failed events-market-alerts.js renders visible role=alert retry notice in #eventsMarketAlertPanel",
          !!noticeInfo &&
            noticeInfo.role === "alert" &&
            noticeInfo.width > 0 &&
            noticeInfo.height > 0 &&
            /Try again/i.test(noticeInfo.btnText) &&
            alertReqs.length === 1,
          JSON.stringify({ noticeInfo, alertReqs })
        );

        await page.evaluate(() => {
          const btn = document.querySelector("#eventsMarketAlertPanel .events-module-retry-btn");
          btn?.scrollIntoView?.({ behavior: "instant", block: "center" });
          btn?.click?.();
        });
        const formMounted = await waitFor(
          page,
          () => {
            const form = document.querySelector("#eventsMarketAlertPanel #eventsMarketAlertForm");
            const err = document.querySelector("#eventsMarketAlertPanel .events-module-error");
            return !!(form && !err && window.YL_EVENTS_MARKET_ALERTS);
          },
          8000
        );
        check(
          "clicking Try again loads events-market-alerts.js and mounts alert signup form with zero pageerrors",
          formMounted === true && alertReqs.length === 2 && pageErrors.length === 0,
          JSON.stringify({ formMounted, alertReqs, pageErrors })
        );
      } finally {
        await context.close();
      }
    }

    // 13. Events Carousel abort & retry on mobile viewport
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failCarouselOnce = true;
        const carouselReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/events-data.js")) {
            return req.respond({
              status: 200,
              contentType: "application/javascript",
              body: STATIC_EVENTS_FIXTURE_JS
            });
          }
          if (u.includes("/assets/js/events-carousel.js")) {
            carouselReqs.push(new URL(u).pathname);
            if (failCarouselOnce) {
              failCarouselOnce = false;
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

        await page.goto(`${base}/events.html`, { waitUntil: "networkidle2" });
        const fallbackInfo = await waitFor(page, () => {
          const past = document.getElementById("pastEvents");
          const box = past && past.querySelector(".events-module-error");
          const btn = box && box.querySelector(".events-module-retry-btn");
          if (!past || !box || !btn) return null;
          const cards = [...past.querySelectorAll(".events-carousel-inner > .event-card")];
          const vw = window.innerWidth;
          const cardsReadable = cards.map((c) => {
            const r = c.getBoundingClientRect();
            const cs = getComputedStyle(c);
            return {
              opacity: cs.opacity,
              width: Math.round(r.width),
              height: Math.round(r.height),
              inViewportX: r.left >= -2 && r.right <= vw + 2
            };
          });
          return {
            hasFallbackClass: past.classList.contains("events-carousel-fallback"),
            role: box.getAttribute("role"),
            btnText: btn.textContent.trim(),
            cardCount: cards.length,
            allReadable:
              cards.length >= 2 &&
              cardsReadable.every(
                (c) => c.opacity === "1" && c.width > 0 && c.height > 0 && c.inViewportX
              ),
            cardsReadable
          };
        });
        if (process.env.CAPTURE_EVENTS_CAROUSEL_FAIL_SCREENSHOT) {
          await page.evaluate(() => {
            document
              .getElementById("pastEvents")
              ?.scrollIntoView?.({ behavior: "instant", block: "start" });
          });
          await page.screenshot({ path: process.env.CAPTURE_EVENTS_CAROUSEL_FAIL_SCREENSHOT });
        }
        check(
          "failed events-carousel.js unclips all static past-event cards on mobile and shows role=alert retry button",
          !!fallbackInfo &&
            fallbackInfo.hasFallbackClass === true &&
            fallbackInfo.role === "alert" &&
            /Try again/i.test(fallbackInfo.btnText) &&
            fallbackInfo.allReadable === true &&
            carouselReqs.length === 1,
          JSON.stringify({ fallbackInfo, carouselReqs })
        );

        await page.evaluate(() => {
          const btn = document.querySelector("#pastEvents .events-module-retry-btn");
          btn?.scrollIntoView?.({ behavior: "instant", block: "center" });
          btn?.click?.();
        });
        const carouselRecovered = await waitFor(
          page,
          () => {
            const past = document.getElementById("pastEvents");
            if (!past || !window.YL_EVENTS_CAROUSEL) return null;
            return {
              hasFallbackClass: past.classList.contains("events-carousel-fallback"),
              hasPrev: !!past.querySelector(".carousel-prev"),
              hasNext: !!past.querySelector(".carousel-next"),
              hasDots: !!past.querySelector(".carousel-dots"),
              hasError: !!past.querySelector(".events-module-error")
            };
          },
          8000
        );
        check(
          "clicking Try again loads events-carousel.js and restores carousel controls with zero pageerrors",
          !!carouselRecovered &&
            carouselRecovered.hasFallbackClass === false &&
            carouselRecovered.hasPrev === true &&
            carouselRecovered.hasNext === true &&
            carouselRecovered.hasDots === true &&
            carouselRecovered.hasError === false &&
            carouselReqs.length === 2 &&
            pageErrors.length === 0,
          JSON.stringify({ carouselRecovered, carouselReqs, pageErrors })
        );
      } finally {
        await context.close();
      }
    }

    // 14. Orders Reorder & Loyalty abort & retry on mobile viewport
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failReorderOnce = true;
        let failLoyaltyOnce = true;
        const reorderReqs = [];
        const loyaltyReqs = [];
        let discoveredInStock = null;
        let discoveredSoldOut = {
          id: "fixture-soldout-salve",
          name: "Fixture Sold-Out Salve",
          price: 18
        };

        // First discover an in-stock product from /shop.html or use fallback in-page catalog
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/orders-reorder.js")) {
            reorderReqs.push(new URL(u).pathname);
            if (failReorderOnce) {
              failReorderOnce = false;
              return req.abort("failed");
            }
          }
          if (u.includes("/assets/js/orders-loyalty.js")) {
            loyaltyReqs.push(new URL(u).pathname);
            if (failLoyaltyOnce) {
              failLoyaltyOnce = false;
              return req.abort("failed");
            }
          }
          if (u.includes("/api/orders?token=") || u.endsWith("/api/orders")) {
            const prod = discoveredInStock || {
              id: "fixture-in-stock-item",
              name: "Fixture In-Stock Item",
              price: 20
            };
            return req.respond({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify({
                ok: true,
                orders: [
                  {
                    sessionId: "cs_test_MOBILEORDERS01",
                    placedAt: "2026-12-10T15:00:00Z",
                    status: "delivered",
                    delivery: "ship",
                    currency: "usd",
                    amountTotalCents: 3800,
                    items: [
                      {
                        productId: prod.id,
                        name: prod.name,
                        ...(prod.variant ? { variant: prod.variant } : {}),
                        quantity: 1,
                        unitCents: Math.round(Number(prod.price) * 100),
                        reorderable: true
                      },
                      {
                        productId: discoveredSoldOut.id,
                        name: discoveredSoldOut.name,
                        quantity: 1,
                        unitCents: 1800,
                        reorderable: true
                      }
                    ]
                  }
                ],
                loyalty: {
                  points: 250,
                  lifetimePoints: 400,
                  redeemableRewards: [{ code: "REWARD5", label: "$5 off", points: 100 }]
                }
              })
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

        // Patch catalog on /orders.html so our fixture sold-out product is recognized as notify-eligible
        await page.evaluateOnNewDocument((soldOut) => {
          Object.defineProperty(window, "__YL_RESILIENCE_SOLDOUT__", {
            value: soldOut,
            configurable: true
          });
          window.addEventListener("DOMContentLoaded", () => {
            if (window.YL_PRODUCTS && Array.isArray(window.YL_PRODUCTS.products)) {
              const firstInStock = window.YL_PRODUCTS.products.find(
                (p) =>
                  p && p.id && p.price > 0 && p.inStock !== false && !p.soldOut && !p.comingSoon
              );
              if (firstInStock) {
                window.__YL_RESILIENCE_INSTOCK__ = {
                  id: firstInStock.id,
                  name: firstInStock.name,
                  price: Number(firstInStock.price)
                };
              }
              if (!window.YL_PRODUCTS.products.some((p) => p && p.id === soldOut.id)) {
                window.YL_PRODUCTS.products.push({
                  id: soldOut.id,
                  name: soldOut.name,
                  price: soldOut.price,
                  inStock: false,
                  soldOut: true,
                  url: "products/fixture-soldout-salve.html"
                });
              }
            }
          });
        }, discoveredSoldOut);

        // Discover an in-stock product (and available variant label if any) on /orders.html
        const { context: catCtx, page: catPage } = await createMobilePage(browser);
        try {
          await catPage.goto(`${base}/orders.html`, { waitUntil: "networkidle2" });
          discoveredInStock = await catPage.evaluate(() => {
            const p = (window.YL_PRODUCTS?.products || []).find(
              (x) => x && x.id && x.price > 0 && x.inStock !== false && !x.soldOut && !x.comingSoon
            );
            if (!p) return null;
            const opts = Array.isArray(p.variants?.options) ? p.variants.options : [];
            const availOpt = opts.find(
              (o) =>
                o &&
                o.inStock !== false &&
                !o.soldOut &&
                (typeof o.stock !== "number" || o.stock > 0)
            );
            return {
              id: p.id,
              name: p.name,
              price: Number(p.price),
              variant: availOpt ? availOpt.label || availOpt.name || availOpt.id || "" : ""
            };
          });
        } finally {
          await catCtx.close();
        }

        await page.goto(`${base}/orders.html?token=v1.resilience-mobile.sig`, {
          waitUntil: "networkidle2"
        });
        await page.evaluate((soldOut) => {
          if (window.YL_CONTENT && window.YL_CONTENT.site) {
            window.YL_CONTENT.site.enableRestockAlerts = true;
          }
          if (
            window.YL_PRODUCTS &&
            Array.isArray(window.YL_PRODUCTS.products) &&
            !window.YL_PRODUCTS.products.some((p) => p && p.id === soldOut.id)
          ) {
            window.YL_PRODUCTS.products.push({
              id: soldOut.id,
              name: soldOut.name,
              price: soldOut.price,
              inStock: false,
              soldOut: true,
              url: "products/fixture-soldout-salve.html"
            });
          }
        }, discoveredSoldOut);

        const notices = await waitFor(page, () => {
          const cardNotice = document.querySelector(".orders-card .orders-module-error");
          const cardBtn = cardNotice && cardNotice.querySelector("button");
          const loyaltyNotice = document.querySelector(
            ".orders-loyalty-loading .orders-module-error"
          );
          const loyaltyBtn = loyaltyNotice && loyaltyNotice.querySelector("button");
          if (!cardNotice || !cardBtn || !loyaltyNotice || !loyaltyBtn) return null;
          return {
            cardRole: cardNotice.getAttribute("role"),
            cardBtnText: cardBtn.textContent.trim(),
            loyaltyRole: loyaltyNotice.getAttribute("role"),
            loyaltyBtnText: loyaltyBtn.textContent.trim(),
            hasLinksBefore: !!document.querySelector(".orders-card .orders-item-link"),
            hasBuyAgainBefore: !!document.querySelector(".orders-card .orders-buy-again-btn")
          };
        });
        if (process.env.CAPTURE_ORDERS_FAIL_SCREENSHOT) {
          await page.evaluate(() => {
            document
              .querySelector(".orders-card")
              ?.scrollIntoView?.({ behavior: "instant", block: "center" });
          });
          await page.screenshot({ path: process.env.CAPTURE_ORDERS_FAIL_SCREENSHOT });
        }
        check(
          "failed orders-reorder.js and orders-loyalty.js show visible role=alert retry notices on mobile",
          !!notices &&
            notices.cardRole === "alert" &&
            /Try again/i.test(notices.cardBtnText) &&
            notices.loyaltyRole === "alert" &&
            /Try again/i.test(notices.loyaltyBtnText) &&
            notices.hasLinksBefore === false &&
            notices.hasBuyAgainBefore === false &&
            reorderReqs.length === 1 &&
            loyaltyReqs.length === 1,
          JSON.stringify({ notices, reorderReqs, loyaltyReqs })
        );

        // Retry orders-reorder.js
        await page.evaluate(() => {
          const btn = document.querySelector(".orders-card .orders-module-error button");
          btn?.scrollIntoView?.({ behavior: "instant", block: "center" });
          btn?.click?.();
        });
        const reorderRecovered = await waitFor(
          page,
          () => {
            const card = document.querySelector(".orders-card");
            if (!card || !window.YL_ORDERS_REORDER) return null;
            const hasLink = !!card.querySelector(".orders-item-link");
            const hasBuyAgain = !!card.querySelector(".orders-buy-again-btn");
            const hasNotify = !!card.querySelector(".yl-notify-toggle");
            const hasErr = !!card.querySelector(".orders-module-error");
            return hasLink && hasBuyAgain && hasNotify && !hasErr
              ? { hasLink, hasBuyAgain, hasNotify, hasErr }
              : null;
          },
          8000
        );
        check(
          "clicking Try again loads orders-reorder.js and restores product links, Buy again, and restock notify buttons",
          !!reorderRecovered && reorderReqs.length === 2,
          JSON.stringify({ reorderRecovered, reorderReqs })
        );

        // Retry orders-loyalty.js
        await page.evaluate(() => {
          const btn = document.querySelector(".orders-loyalty-loading .orders-module-error button");
          btn?.scrollIntoView?.({ behavior: "instant", block: "center" });
          btn?.click?.();
        });
        const loyaltyRecovered = await waitFor(
          page,
          () =>
            !!window.YL_ORDERS_LOYALTY &&
            !document.querySelector(".orders-loyalty-loading") &&
            !!document.querySelector(".orders-loyalty"),
          8000
        );
        check(
          "clicking Try again loads orders-loyalty.js and mounts loyalty panel with zero pageerrors",
          loyaltyRecovered === true && loyaltyReqs.length === 2 && pageErrors.length === 0,
          JSON.stringify({ loyaltyRecovered, loyaltyReqs, pageErrors })
        );
      } finally {
        await context.close();
      }
    }

    // 15. Global Search Bootstrap abort & retry on mobile viewport
    {
      const { context, page, pageErrors } = await createMobilePage(browser);
      try {
        await page.setRequestInterception(true);
        let failSearchBootOnce = true;
        const searchBootReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.includes("/assets/js/global-search-bootstrap.js")) {
            searchBootReqs.push(new URL(u).pathname);
            if (failSearchBootOnce) {
              failSearchBootOnce = false;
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
        const triggerSel = "#globalSearchTrigger, [data-action='open-global-search']";
        const hasSearchTrigger = await waitFor(
          page,
          () => !!document.querySelector("#globalSearchTrigger, [data-action='open-global-search']")
        );
        check("shop page renders global search trigger on mobile", hasSearchTrigger === true);

        await page.click(triggerSel);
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
          "failed global-search-bootstrap.js shows visible #yl-lazy-load-alert (role=alert) on mobile",
          !!alertInfo &&
            alertInfo.role === "alert" &&
            alertInfo.width > 0 &&
            alertInfo.height > 0 &&
            searchBootReqs.length === 1,
          JSON.stringify({ alertInfo, searchBootReqs })
        );

        await page.click(triggerSel);
        const searchModalOpened = await waitFor(
          page,
          () => {
            const m = document.getElementById("global-search-modal");
            return !!(window.YL_GLOBAL_SEARCH_BOOTSTRAP && m && (m.open || m.hasAttribute("open")));
          },
          8000
        );
        check(
          "retrying search trigger loads global-search-bootstrap.js and opens search modal with zero pageerrors",
          searchModalOpened === true && searchBootReqs.length === 2 && pageErrors.length === 0,
          JSON.stringify({ searchModalOpened, searchBootReqs, pageErrors })
        );
      } finally {
        await context.close();
      }
    }

    // ------------------------------------------------------------------
    // Scenario: non-catalog page defers products-data.js until interaction
    // ------------------------------------------------------------------
    {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      try {
        await page.setViewport({ width: 1280, height: 800 });
        await page.setRequestInterception(true);
        const productsDataReqs = [];
        page.on("request", (req) => {
          const u = req.url();
          if (u.endsWith("/sw.js")) {
            return req.abort("failed");
          }
          if (u.includes("/assets/js/products-data.js")) {
            productsDataReqs.push(new URL(u).pathname);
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

        await page.goto(`${base}/about.html`, { waitUntil: "networkidle2" });
        const initialState = await page.evaluate(() => ({
          hasProducts: !!window.YL_PRODUCTS,
          productsResourceCount: performance
            .getEntriesByType("resource")
            .filter((e) => e.name.includes("/assets/js/products-data.js")).length,
          productsScriptCount: document.querySelectorAll('script[src*="products-data.js"]').length,
          contentThreshold: window.YL_CONTENT?.site?.freeShippingThreshold ?? null,
          announcementText: (document.querySelector(".announcement-bar")?.textContent || "").trim()
        }));
        check(
          "about.html initial load with empty cart makes 0 requests for products-data.js and keeps YL_CONTENT threshold",
          productsDataReqs.length === 0 &&
            initialState.productsResourceCount === 0 &&
            initialState.productsScriptCount === 0 &&
            initialState.hasProducts === false &&
            typeof initialState.contentThreshold === "number" &&
            initialState.contentThreshold > 0,
          JSON.stringify({ productsDataReqs, initialState })
        );

        // Opening global search loads products-data.js once and hydrates product index
        await page.click("#globalSearchTrigger, [data-action='open-global-search']");
        const searchHydrated = await waitFor(
          page,
          () =>
            !!(
              window.YL_PRODUCTS &&
              Array.isArray(window.YL_PRODUCTS.products) &&
              window.YL_PRODUCTS.products.length > 0 &&
              window.YL_SEARCH_INDEX &&
              Array.isArray(window.YL_SEARCH_INDEX.products) &&
              window.YL_SEARCH_INDEX.products.length > 0
            ),
          8000
        );
        const afterSearchCounts = await page.evaluate(() => ({
          productsResourceCount: performance
            .getEntriesByType("resource")
            .filter((e) => e.name.includes("/assets/js/products-data.js")).length,
          productsScriptCount: document.querySelectorAll('script[src*="products-data.js"]').length
        }));
        check(
          "opening global search on about.html loads products-data.js once and hydrates YL_SEARCH_INDEX.products",
          searchHydrated === true &&
            afterSearchCounts.productsResourceCount === 1 &&
            afterSearchCounts.productsScriptCount === 1 &&
            pageErrors.length === 0,
          JSON.stringify({ searchHydrated, afterSearchCounts, pageErrors })
        );

        // Subsequent cart drawer and wishlist drawer opens reuse loaded YL_PRODUCTS without duplicate requests
        await page.keyboard.press("Escape");
        await waitFor(
          page,
          () => {
            const m = document.getElementById("global-search-modal");
            return !m || (!m.open && !m.hasAttribute("open"));
          },
          4000
        );
        await page.click(".cart-toggle");
        const cartOpened = await waitFor(
          page,
          () => {
            const d = document.getElementById("yl-cart-drawer");
            if (!d) return false;
            if (d.hasAttribute("open") || d.classList.contains("open")) return true;
            try {
              return d.matches(":popover-open");
            } catch {
              return false;
            }
          },
          8000
        );
        await page.keyboard.press("Escape");
        await waitFor(
          page,
          () => {
            const d = document.getElementById("yl-cart-drawer");
            if (!d) return true;
            try {
              return !d.matches(":popover-open") && !d.classList.contains("open");
            } catch {
              return !d.classList.contains("open");
            }
          },
          4000
        );
        await page.click(".wish-toggle, [data-action='open-wishlist']");
        const wishOpened = await waitFor(
          page,
          () => {
            const d = document.getElementById("wishDrawer");
            return !!(d && d.classList.contains("open") && !d.hasAttribute("inert"));
          },
          8000
        );
        const afterDrawersCounts = await page.evaluate(() => ({
          productsResourceCount: performance
            .getEntriesByType("resource")
            .filter((e) => e.name.includes("/assets/js/products-data.js")).length,
          productsScriptCount: document.querySelectorAll('script[src*="products-data.js"]').length
        }));
        check(
          "cart drawer and wishlist drawer on about.html open cleanly and reuse products-data.js without refetching",
          cartOpened === true &&
            wishOpened === true &&
            afterDrawersCounts.productsResourceCount === 1 &&
            afterDrawersCounts.productsScriptCount === 1 &&
            pageErrors.length === 0,
          JSON.stringify({ cartOpened, wishOpened, afterDrawersCounts, pageErrors })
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
