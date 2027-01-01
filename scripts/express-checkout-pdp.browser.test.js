#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Playwright browser test verifying PDP Express Checkout applies
 * variant price deltas, promo discounts, gift card coverage, and free-shipping
 * thresholds on dynamically discovered multi-price live product pages.
 *
 * Named *.browser.test.js so npm test / CI qa job excludes it and CI integration
 * shard 1 (which installs Playwright engines) runs it automatically.
 *
 * Run: node scripts/express-checkout-pdp.browser.test.js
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

const CATALOG = require("../assets/data/products.json");
const FREE_SHIPPING_THRESHOLD_CENTS = Math.round(
  Number((CATALOG.shop && CATALOG.shop.freeShippingThreshold) || 0) * 100
);
const FLAT_SHIPPING_CENTS = 1000;

function isOptionAvailable(opt) {
  return Boolean(
    opt &&
    opt.soldOut !== true &&
    !(typeof opt.stock === "number" && Number.isFinite(opt.stock) && opt.stock <= 0)
  );
}

function isPhysicalBuyable(p) {
  return Boolean(
    p &&
    !p.comingSoon &&
    !p.digital &&
    p.category !== "gift-cards" &&
    p.inStock !== false &&
    !(typeof p.stock === "number" && Number.isFinite(p.stock) && p.stock <= 0)
  );
}

function expectedShippingFor(subtotalCents) {
  const isFree =
    FREE_SHIPPING_THRESHOLD_CENTS > 0 && subtotalCents >= FREE_SHIPPING_THRESHOLD_CENTS;
  return {
    id: isFree ? "free-shipping" : "standard-shipping",
    cents: isFree ? 0 : FLAT_SHIPPING_CENTS
  };
}

function discoverDeltaSubject(direction) {
  for (const p of CATALOG.products || []) {
    if (!isPhysicalBuyable(p)) continue;
    const opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
    if (opts.length < 2) continue;
    const defaultOpt = opts[0];
    if (!isOptionAvailable(defaultOpt)) continue;
    const baseUnitCents = Math.round(
      (Number(p.price) + (Number(defaultOpt.priceDelta) || 0)) * 100
    );
    if (FREE_SHIPPING_THRESHOLD_CENTS > 0 && baseUnitCents >= FREE_SHIPPING_THRESHOLD_CENTS) {
      continue;
    }
    const altIdx = opts.findIndex((o, idx) => {
      if (idx === 0 || !isOptionAvailable(o)) return false;
      const delta = Number(o.priceDelta) || 0;
      if (direction === "negative" && delta >= 0) return false;
      if (direction === "positive" && delta <= 0) return false;
      const altUnitCents = Math.round((Number(p.price) + delta) * 100);
      return (
        altUnitCents > 0 &&
        (FREE_SHIPPING_THRESHOLD_CENTS <= 0 || altUnitCents < FREE_SHIPPING_THRESHOLD_CENTS)
      );
    });
    if (altIdx === -1) continue;
    const altOpt = opts[altIdx];
    const altUnitCents = Math.round((Number(p.price) + (Number(altOpt.priceDelta) || 0)) * 100);
    return {
      product: p,
      route: `/products/${p.id}.html`,
      defaultOpt,
      altOpt,
      altIdx,
      baseUnitCents,
      altUnitCents
    };
  }
  return null;
}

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

async function run() {
  console.log("PDP Express Checkout Variant Delta Browser Tests\n");

  const negSubject = discoverDeltaSubject("negative");
  const posSubject = discoverDeltaSubject("positive");
  assert.ok(
    negSubject,
    "Expected at least one live physical multi-variant product with a negative priceDelta below free shipping threshold"
  );
  assert.ok(
    posSubject,
    "Expected at least one live physical multi-variant product with a positive priceDelta below free shipping threshold"
  );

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
  try {
    async function openPdpWithMockStripe(urlPath, opts = {}) {
      const contextOpts = opts.mobile
        ? playwrightMobileContextOptions(opts.mobile === true ? "iphone" : opts.mobile)
        : { viewport: { width: 1280, height: 800 } };
      const context = await browser.newContext(contextOpts);
      const page = await context.newPage();

      await page.addInitScript(() => {
        window.__stripeLog = {
          created: [],
          updated: [],
          mountCount: 0,
          unmountCount: 0,
          submitCount: 0,
          confirmPaymentCalls: [],
          listeners: {}
        };
        window.Stripe = function () {
          return {
            confirmPayment: function (confirmOpts) {
              window.__stripeLog.confirmPaymentCalls.push({
                clientSecret: confirmOpts && confirmOpts.clientSecret,
                redirect: confirmOpts && confirmOpts.redirect
              });
              return new Promise(function () {});
            },
            elements: function (cfg) {
              window.__stripeLog.created.push(cfg);
              return {
                update: function (u) {
                  window.__stripeLog.updated.push(u);
                },
                submit: function () {
                  window.__stripeLog.submitCount++;
                  return Promise.resolve({});
                },
                create: function () {
                  return {
                    on: function (ev, cb) {
                      window.__stripeLog.listeners[ev] = cb;
                    },
                    mount: function (el) {
                      window.__stripeLog.mountCount++;
                      if (el) {
                        el.innerHTML =
                          '<div class="mock-express-btn" style="padding:10px;border:1px solid #888;border-radius:6px;text-align:center;font-weight:600;">Mock Express Checkout</div>';
                      }
                      if (typeof window.__stripeLog.listeners.ready === "function") {
                        window.__stripeLog.listeners.ready({
                          availablePaymentMethods: { applePay: true }
                        });
                      }
                    },
                    unmount: function () {
                      window.__stripeLog.unmountCount++;
                    },
                    destroy: function () {}
                  };
                }
              };
            }
          };
        };
      });

      await page.route("**/*", (route) => {
        const url = route.request().url();
        if (url === baseUrl + "/sw.js") return route.abort();
        if (url.startsWith(baseUrl + "/assets/js/content-data.js")) {
          return route.fetch().then(async (res) => {
            const body = await res.text();
            const patched =
              body +
              '\nif (window.YL_CONTENT && window.YL_CONTENT.site) { window.YL_CONTENT.site.stripePublishableKey = "pk_test_pdp_browser_check"; }\n';
            await route.fulfill({
              status: res.status(),
              contentType: "application/javascript",
              body: patched
            });
          });
        }
        if (
          url.startsWith(baseUrl + "/api/express-checkout") &&
          typeof opts.onExpressApi === "function"
        ) {
          return opts.onExpressApi(route);
        }
        if (url.startsWith(baseUrl + "/api/")) {
          return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
        }
        if (url.startsWith(baseUrl) || url.startsWith("data:")) {
          return route.continue();
        }
        return route.abort();
      });

      await page.goto(baseUrl + urlPath, { waitUntil: "networkidle" });
      await page.waitForFunction(
        () => window.__stripeLog && window.__stripeLog.mountCount >= 1,
        null,
        { timeout: 10000 }
      );
      return { context, page };
    }

    const negBaseShip = expectedShippingFor(negSubject.baseUnitCents);
    const negInitialCents = negSubject.baseUnitCents + negBaseShip.cents;
    const negAltShip = expectedShippingFor(negSubject.altUnitCents);
    const negAltTotalCents = negSubject.altUnitCents + negAltShip.cents;

    await checkAsync(
      `${negSubject.route} updates Stripe Elements to ${negAltTotalCents} cents when switching from ${negSubject.defaultOpt.label} to ${negSubject.altOpt.label}`,
      async () => {
        const { context, page } = await openPdpWithMockStripe(negSubject.route);
        try {
          const initial = await page.evaluate(() => ({
            created: window.__stripeLog.created,
            mountCount: window.__stripeLog.mountCount
          }));
          assert.strictEqual(initial.mountCount, 1, "mounted once on load");
          assert.strictEqual(
            initial.created[0].amount,
            negInitialCents,
            `initial ${negSubject.defaultOpt.label} + shipping = ${negInitialCents} cents`
          );

          await page.click(`label[for="pdpVariant${negSubject.altIdx}"]`);
          await page.waitForFunction(
            (want) =>
              window.__stripeLog.updated.some(
                (u) => typeof u.amount === "number" && u.amount === want
              ),
            negAltTotalCents,
            { timeout: 5000 }
          );

          const after = await page.evaluate(() => {
            let clickRes = null;
            if (typeof window.__stripeLog.listeners.click === "function") {
              window.__stripeLog.listeners.click({
                resolve: (r) => {
                  clickRes = r;
                }
              });
            }
            return {
              mountCount: window.__stripeLog.mountCount,
              updated: window.__stripeLog.updated,
              clickRes
            };
          });
          assert.strictEqual(after.mountCount, 1, "updated in place without remounting");
          const amountUpdates = after.updated.filter((u) => typeof u.amount === "number");
          assert.strictEqual(
            amountUpdates[amountUpdates.length - 1].amount,
            negAltTotalCents,
            `${negSubject.altOpt.label} + shipping = ${negAltTotalCents} cents`
          );
          assert.strictEqual(
            after.clickRes.shippingRates[0].id,
            negAltShip.id,
            `${negSubject.altOpt.label} resolves ${negAltShip.id}`
          );
          assert.strictEqual(after.clickRes.shippingRates[0].amount, negAltShip.cents);

          if (process.env.SAVE_SCREENSHOTS === "1") {
            await page.screenshot({ path: "/tmp/pdp-express-negative-delta.png" });
          }
        } finally {
          await context.close();
        }
      }
    );

    const posBaseShip = expectedShippingFor(posSubject.baseUnitCents);
    const posInitialCents = posSubject.baseUnitCents + posBaseShip.cents;
    const posAltShip = expectedShippingFor(posSubject.altUnitCents);
    const posAltTotalCents = posSubject.altUnitCents + posAltShip.cents;
    const qtyForFreeShip =
      FREE_SHIPPING_THRESHOLD_CENTS > 0
        ? Math.max(2, Math.ceil(FREE_SHIPPING_THRESHOLD_CENTS / posSubject.altUnitCents))
        : 3;
    const posMultiSubCents = posSubject.altUnitCents * qtyForFreeShip;
    const posMultiShip = expectedShippingFor(posMultiSubCents);
    const posMultiTotalCents = posMultiSubCents + posMultiShip.cents;

    await checkAsync(
      `${posSubject.route} updates Stripe Elements to ${posMultiTotalCents} cents with ${posMultiShip.id} for ${qtyForFreeShip} x ${posSubject.altOpt.label}`,
      async () => {
        const { context, page } = await openPdpWithMockStripe(posSubject.route);
        try {
          const initial = await page.evaluate(() => ({
            created: window.__stripeLog.created,
            mountCount: window.__stripeLog.mountCount
          }));
          assert.strictEqual(initial.mountCount, 1, "mounted once on load");
          assert.strictEqual(
            initial.created[0].amount,
            posInitialCents,
            `initial ${posSubject.defaultOpt.label} + shipping = ${posInitialCents} cents`
          );

          await page.click(`label[for="pdpVariant${posSubject.altIdx}"]`);
          await page.waitForFunction(
            (want) =>
              window.__stripeLog.updated.some(
                (u) => typeof u.amount === "number" && u.amount === want
              ),
            posAltTotalCents,
            { timeout: 5000 }
          );

          for (let step = 1; step < qtyForFreeShip; step++) {
            await page.click('.pdp-qty-btn[data-qty-step="1"]');
          }
          await page.waitForFunction(
            (want) =>
              window.__stripeLog.updated.some(
                (u) => typeof u.amount === "number" && u.amount === want
              ),
            posMultiTotalCents,
            { timeout: 5000 }
          );

          const after = await page.evaluate(() => {
            let clickRes = null;
            if (typeof window.__stripeLog.listeners.click === "function") {
              window.__stripeLog.listeners.click({
                resolve: (r) => {
                  clickRes = r;
                }
              });
            }
            return {
              mountCount: window.__stripeLog.mountCount,
              updated: window.__stripeLog.updated,
              clickRes
            };
          });
          assert.strictEqual(after.mountCount, 1, "updated in place without remounting");
          const amountUpdates = after.updated.filter((u) => typeof u.amount === "number");
          assert.strictEqual(
            amountUpdates[amountUpdates.length - 1].amount,
            posMultiTotalCents,
            `${qtyForFreeShip} x ${posSubject.altOpt.label} resolves ${posMultiTotalCents} cents`
          );
          assert.strictEqual(
            after.clickRes.shippingRates[0].id,
            posMultiShip.id,
            `${qtyForFreeShip} x ${posSubject.altOpt.label} resolves ${posMultiShip.id} rate`
          );
          assert.strictEqual(after.clickRes.shippingRates[0].amount, posMultiShip.cents);

          if (process.env.SAVE_SCREENSHOTS === "1") {
            await page.screenshot({ path: "/tmp/pdp-express-positive-delta-free-ship.png" });
          }
        } finally {
          await context.close();
        }
      }
    );

    const promoDiscountedCents = Math.round(negSubject.baseUnitCents * 0.8);
    const promoShip = expectedShippingFor(promoDiscountedCents);
    const promoExpectedCents = promoDiscountedCents + promoShip.cents;

    await checkAsync(
      `${negSubject.route} subtracts active promo from PDP Express Checkout and surfaces quote errors on page`,
      async () => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        try {
          await page.addInitScript(() => {
            localStorage.setItem(
              "yl_applied_promo",
              JSON.stringify({
                code: "SAVE20",
                kind: "percent",
                percentOff: 20,
                checkedAt: Date.now()
              })
            );
            window.__stripeLog = { created: [], updated: [], mountCount: 0, listeners: {} };
            window.Stripe = function () {
              return {
                elements: function (cfg) {
                  window.__stripeLog.created.push(cfg);
                  return {
                    update: function (u) {
                      window.__stripeLog.updated.push(u);
                    },
                    create: function () {
                      return {
                        on: function (ev, cb) {
                          window.__stripeLog.listeners[ev] = cb;
                        },
                        mount: function (el) {
                          window.__stripeLog.mountCount++;
                          if (el) {
                            el.innerHTML =
                              '<div class="mock-express-btn" style="padding:10px;border:1px solid #888;border-radius:6px;text-align:center;font-weight:600;">Mock Express Checkout</div>';
                          }
                          if (typeof window.__stripeLog.listeners.ready === "function") {
                            window.__stripeLog.listeners.ready({
                              availablePaymentMethods: { applePay: true }
                            });
                          }
                        },
                        unmount: function () {},
                        destroy: function () {}
                      };
                    }
                  };
                }
              };
            };
          });

          await page.route("**/*", (route) => {
            const url = route.request().url();
            if (url === baseUrl + "/sw.js") return route.abort();
            if (url.startsWith(baseUrl + "/assets/js/content-data.js")) {
              return route.fetch().then(async (res) => {
                const body = await res.text();
                await route.fulfill({
                  status: res.status(),
                  contentType: "application/javascript",
                  body:
                    body +
                    '\nif (window.YL_CONTENT && window.YL_CONTENT.site) { window.YL_CONTENT.site.stripePublishableKey = "pk_test_pdp_browser_check"; }\n'
                });
              });
            }
            if (url.startsWith(baseUrl + "/api/express-checkout")) {
              return route.fulfill({
                status: 400,
                contentType: "application/json",
                body: JSON.stringify({
                  error: "We currently ship physical orders within the United States only.",
                  errorCode: "express_us_shipping_only"
                })
              });
            }
            if (url.startsWith(baseUrl + "/api/")) {
              return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            }
            if (url.startsWith(baseUrl) || url.startsWith("data:")) return route.continue();
            return route.abort();
          });

          await page.goto(baseUrl + negSubject.route, {
            waitUntil: "networkidle"
          });
          await page.waitForFunction(
            () => window.__stripeLog && window.__stripeLog.mountCount >= 1,
            null,
            { timeout: 10000 }
          );

          const initial = await page.evaluate(() => window.__stripeLog.created[0].amount);
          assert.strictEqual(
            initial,
            promoExpectedCents,
            `20% promo + shipping = ${promoExpectedCents} cents`
          );

          // Trigger shippingaddresschange error -> displays on-page error & calls ev.reject()
          const quoteResult = await page.evaluate(
            () =>
              new Promise((resolve) => {
                window.__stripeLog.listeners.shippingaddresschange({
                  address: { country: "CA", state: "ON", postal_code: "M5V" },
                  resolve: () => resolve({ rejected: false }),
                  reject: () => {
                    const errEl = document.querySelector(".yl-buy-now-error");
                    resolve({
                      rejected: true,
                      errorText: errEl ? errEl.textContent : ""
                    });
                  }
                });
              })
          );
          assert.strictEqual(quoteResult.rejected, true, "ev.reject() called on quote error");
          assert(
            /United States only/i.test(quoteResult.errorText),
            `expected on-page quote error, got: ${quoteResult.errorText}`
          );

          if (process.env.SAVE_SCREENSHOTS === "1") {
            await page.screenshot({ path: "/tmp/pdp-express-promo-quote-error.png" });
          }
        } finally {
          await context.close();
        }
      }
    );

    const coveringGiftCardDollars = Math.ceil(negInitialCents / 100);
    await checkAsync(
      `${negSubject.route} unmounts PDP Express Checkout when a gift card covers item + shipping`,
      async () => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        try {
          await page.addInitScript((gcBalance) => {
            localStorage.setItem(
              "yl_applied_gift_card",
              JSON.stringify([{ code: "YALL-TEST-COVER-ABCD", balance: gcBalance, valid: true }])
            );
            window.__stripeLog = { created: [], mountCount: 0 };
            window.Stripe = function () {
              return {
                elements: function (cfg) {
                  window.__stripeLog.created.push(cfg);
                  return {
                    update: function () {},
                    create: function () {
                      return {
                        on: function () {},
                        mount: function () {
                          window.__stripeLog.mountCount++;
                        },
                        unmount: function () {},
                        destroy: function () {}
                      };
                    }
                  };
                }
              };
            };
          }, coveringGiftCardDollars);

          await page.route("**/*", (route) => {
            const url = route.request().url();
            if (url === baseUrl + "/sw.js") return route.abort();
            if (url.startsWith(baseUrl + "/assets/js/content-data.js")) {
              return route.fetch().then(async (res) => {
                const body = await res.text();
                await route.fulfill({
                  status: res.status(),
                  contentType: "application/javascript",
                  body:
                    body +
                    '\nif (window.YL_CONTENT && window.YL_CONTENT.site) { window.YL_CONTENT.site.stripePublishableKey = "pk_test_pdp_browser_check"; }\n'
                });
              });
            }
            if (url.startsWith(baseUrl + "/api/")) {
              return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            }
            if (url.startsWith(baseUrl) || url.startsWith("data:")) return route.continue();
            return route.abort();
          });

          await page.goto(baseUrl + negSubject.route, {
            waitUntil: "networkidle"
          });
          await page.waitForFunction(() => Boolean(window.YL_EXPRESS_CHECKOUT), null, {
            timeout: 10000
          });
          await page.waitForTimeout(150);

          const state = await page.evaluate(() => ({
            mountCount: window.__stripeLog.mountCount,
            expressHidden: document.getElementById("pdpExpressCheckout").hidden,
            buyNowHidden: document.getElementById("pdpBuyNow").hidden
          }));
          assert.strictEqual(
            state.mountCount,
            0,
            "does not mount when gift card covers full total"
          );
          assert.strictEqual(state.expressHidden, true, "#pdpExpressCheckout stays hidden");
          assert.strictEqual(state.buyNowHidden, false, "fallback Buy Now button stays visible");

          if (process.env.SAVE_SCREENSHOTS === "1") {
            await page.screenshot({ path: "/tmp/pdp-express-gc-covered-fallback.png" });
          }
        } finally {
          await context.close();
        }
      }
    );

    const ineligibleMinCents = negSubject.baseUnitCents + 3000;
    await checkAsync(
      `${negSubject.route} keeps keyboard focus on .yl-buy-now-promo-msg after confirming ineligible promo`,
      async () => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        try {
          await page.addInitScript((minCents) => {
            localStorage.setItem(
              "yl_applied_promo",
              JSON.stringify({
                code: "MINORDER",
                kind: "percent",
                percentOff: 20,
                minimumAmountCents: minCents,
                checkedAt: Date.now()
              })
            );
            window.__stripeLog = { created: [], updated: [], mountCount: 0, listeners: {} };
            window.Stripe = function () {
              return {
                elements: function (cfg) {
                  window.__stripeLog.created.push(cfg);
                  return {
                    update: function (u) {
                      window.__stripeLog.updated.push(u);
                    },
                    create: function () {
                      return {
                        on: function (ev, cb) {
                          window.__stripeLog.listeners[ev] = cb;
                        },
                        mount: function (el) {
                          window.__stripeLog.mountCount++;
                          if (el) {
                            el.innerHTML =
                              '<div class="mock-express-btn" style="padding:10px;border:1px solid #888;border-radius:6px;text-align:center;font-weight:600;">Mock Express Checkout</div>';
                          }
                          if (typeof window.__stripeLog.listeners.ready === "function") {
                            window.__stripeLog.listeners.ready({
                              availablePaymentMethods: { applePay: true }
                            });
                          }
                        },
                        unmount: function () {},
                        destroy: function () {}
                      };
                    }
                  };
                }
              };
            };
          }, ineligibleMinCents);

          await page.route("**/*", (route) => {
            const url = route.request().url();
            if (url === baseUrl + "/sw.js") return route.abort();
            if (url.startsWith(baseUrl + "/assets/js/content-data.js")) {
              return route.fetch().then(async (res) => {
                const body = await res.text();
                await route.fulfill({
                  status: res.status(),
                  contentType: "application/javascript",
                  body:
                    body +
                    '\nif (window.YL_CONTENT && window.YL_CONTENT.site) { window.YL_CONTENT.site.stripePublishableKey = "pk_test_pdp_browser_check"; }\n'
                });
              });
            }
            if (url.startsWith(baseUrl + "/api/promo-preview")) {
              return route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                  valid: false,
                  reason: "minimum_not_met",
                  minimumAmountCents: ineligibleMinCents
                })
              });
            }
            if (url.startsWith(baseUrl + "/api/")) {
              return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            }
            if (url.startsWith(baseUrl) || url.startsWith("data:")) return route.continue();
            return route.abort();
          });

          await page.goto(baseUrl + negSubject.route, {
            waitUntil: "networkidle"
          });
          await page.waitForFunction(
            () => window.__stripeLog && window.__stripeLog.mountCount >= 1,
            null,
            { timeout: 10000 }
          );

          // Trigger Express Checkout confirm with an ineligible promo -> renders inline confirmation gate
          await page.evaluate(() => {
            window.__stripeLog.listeners.confirm({
              paymentFailed: () => {},
              shippingAddress: {
                name: "Alex",
                address: { country: "US", state: "SC", postal_code: "29356" }
              },
              billingDetails: { email: "buyer@example.com" }
            });
          });

          await page.waitForSelector(".yl-buy-now-promo-confirm", { timeout: 5000 });
          const beforeConfirm = await page.evaluate(() => ({
            activeClass: document.activeElement ? document.activeElement.className : ""
          }));
          assert(
            beforeConfirm.activeClass.includes("yl-buy-now-promo-confirm"),
            `confirm button should be focused on open, got: ${beforeConfirm.activeClass}`
          );

          // Activate the confirmation button via keyboard (Enter)
          await page.keyboard.press("Enter");
          await page.waitForFunction(
            () => !document.querySelector(".yl-buy-now-promo-confirm"),
            null,
            { timeout: 5000 }
          );

          const afterConfirm = await page.evaluate(() => {
            const active = document.activeElement;
            const style = active ? window.getComputedStyle(active) : null;
            return {
              isBody: active === document.body,
              className: active ? active.className : "",
              tabindex: active ? active.getAttribute("tabindex") : null,
              text: active ? active.textContent : "",
              outlineStyle: style ? style.outlineStyle : "",
              matchesFocusVisible: active ? active.matches(":focus-visible") : false
            };
          });

          assert.strictEqual(
            afterConfirm.isBody,
            false,
            "focus must not drop to document.body after removing confirm button"
          );
          assert(
            afterConfirm.className.includes("yl-buy-now-promo-msg"),
            `expected focus on .yl-buy-now-promo-msg, got: ${afterConfirm.className}`
          );
          assert.strictEqual(
            afterConfirm.tabindex,
            "-1",
            "status message receives tabindex=-1 for programmatic focus"
          );
          assert(
            /Full price confirmed/i.test(afterConfirm.text),
            `expected updated confirmation message, got: ${afterConfirm.text}`
          );
          if (afterConfirm.matchesFocusVisible) {
            assert.notStrictEqual(
              afterConfirm.outlineStyle,
              "none",
              "focused status message has a visible focus outline"
            );
          }

          if (process.env.SAVE_SCREENSHOTS === "1") {
            await page.locator(".yl-buy-now-promo-note").scrollIntoViewIfNeeded();
            await page.screenshot({ path: "/tmp/pdp-promo-confirm-focus.png" });
          }
        } finally {
          await context.close();
        }
      }
    );

    await checkAsync(
      "Physical PDP with cart pickup and gift flags keeps #pdpExpressCheckout mounted and omits cart flags on #pdpBuyNow",
      async () => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await context.newPage();
        const checkoutPayloads = [];
        try {
          await page.addInitScript(() => {
            localStorage.setItem("yl_cart_is_pickup", "true");
            localStorage.setItem("yl_cart_pickup_market", "Landrum Farmers Market — Sat");
            localStorage.setItem("yl_is_gift_order", "true");
            localStorage.setItem("yl_gift_message", "Stale gift note from cart");
            window.__stripeLog = { mountCount: 0, listeners: {} };
            window.Stripe = function () {
              return {
                elements: function () {
                  return {
                    update: function () {},
                    create: function () {
                      return {
                        on: function (ev, cb) {
                          window.__stripeLog.listeners[ev] = cb;
                        },
                        mount: function (el) {
                          window.__stripeLog.mountCount++;
                          if (el) {
                            el.innerHTML =
                              '<div class="mock-express-btn" style="padding:10px;border:1px solid #888;border-radius:6px;text-align:center;font-weight:600;">Mock Express Checkout</div>';
                          }
                          if (typeof window.__stripeLog.listeners.ready === "function") {
                            window.__stripeLog.listeners.ready({
                              availablePaymentMethods: { applePay: true }
                            });
                          }
                        },
                        unmount: function () {},
                        destroy: function () {}
                      };
                    }
                  };
                }
              };
            };
          });

          await page.route("**/*", (route) => {
            const url = route.request().url();
            if (url === baseUrl + "/sw.js") return route.abort();
            if (url.startsWith(baseUrl + "/assets/js/content-data.js")) {
              return route.fetch().then(async (res) => {
                const body = await res.text();
                await route.fulfill({
                  status: res.status(),
                  contentType: "application/javascript",
                  body:
                    body +
                    '\nif (window.YL_CONTENT && window.YL_CONTENT.site) { window.YL_CONTENT.site.stripePublishableKey = "pk_test_pdp_browser_check"; }\n'
                });
              });
            }
            if (url.includes("/api/checkout")) {
              const postData = route.request().postData();
              if (postData) checkoutPayloads.push(JSON.parse(postData));
              return route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({ error: "mock stop" })
              });
            }
            if (url.startsWith(baseUrl + "/api/")) {
              return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            }
            if (url.startsWith(baseUrl) || url.startsWith("data:")) return route.continue();
            return route.abort();
          });

          await page.goto(baseUrl + negSubject.route, {
            waitUntil: "networkidle"
          });
          await page.waitForFunction(() => window.__stripeLog.mountCount >= 1, null, {
            timeout: 10000
          });

          const state = await page.evaluate(() => ({
            mountCount: window.__stripeLog.mountCount,
            expressHidden: document.getElementById("pdpExpressCheckout").hidden,
            pickupStored: localStorage.getItem("yl_cart_is_pickup")
          }));
          assert.strictEqual(state.pickupStored, "true", "pickup flag is active in localStorage");
          assert.strictEqual(
            state.mountCount >= 1,
            true,
            "#pdpExpressCheckout mounts with pickup flag"
          );
          assert.strictEqual(state.expressHidden, false, "#pdpExpressCheckout stays visible");

          if (process.env.SAVE_SCREENSHOTS === "1") {
            await page.screenshot({ path: "/tmp/pdp-express-checkout-with-pickup-flag.png" });
          }

          await page.click("#pdpBuyNow");
          await page.waitForTimeout(250);
          assert.strictEqual(checkoutPayloads.length, 1, "#pdpBuyNow posted to /api/checkout");
          const payload = checkoutPayloads[0];
          assert.strictEqual(payload.pickupMarket, undefined, "no pickupMarket sent");
          assert.strictEqual(payload.pickup_market, undefined, "no pickup_market sent");
          assert.strictEqual(payload.isGiftOrder, undefined, "no isGiftOrder sent");
          assert.strictEqual(payload.is_gift_order, undefined, "no is_gift_order sent");
          assert.strictEqual(payload.giftMessage, undefined, "no giftMessage sent");
          assert.strictEqual(payload.gift_message, undefined, "no gift_message sent");
        } finally {
          await context.close();
        }
      }
    );

    await checkAsync(
      `[mobile 390x844] ${negSubject.route} Express Checkout handles size tap, click/confirm listeners, quote errors, and gift-card unmount`,
      async () => {
        const expressPayloads = [];
        const { context, page } = await openPdpWithMockStripe(negSubject.route, {
          mobile: "iphone",
          onExpressApi: (route) => {
            let parsed;
            try {
              parsed = JSON.parse(route.request().postData() || "{}");
            } catch {
              parsed = {};
            }
            expressPayloads.push(parsed);
            if (parsed.action === "quote" && parsed.shippingAddress?.country === "CA") {
              return route.fulfill({
                status: 400,
                contentType: "application/json",
                body: JSON.stringify({
                  error: "We currently ship physical orders within the United States only.",
                  errorCode: "express_us_shipping_only"
                })
              });
            }
            if (parsed.action === "create") {
              return route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                  clientSecret: "pi_mobile_test_secret_390",
                  sessionId: "pi_mobile_test_390"
                })
              });
            }
            return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
          }
        });
        try {
          const overflowBefore = await measureHorizontalOverflow(page);
          assert.strictEqual(
            overflowBefore.hasOverflow,
            false,
            `mobile PDP overflow before tap: ${JSON.stringify(overflowBefore)}`
          );

          const touch = await inspectTouchControls(
            page,
            [
              'label[for="pdpVariant0"]',
              `label[for="pdpVariant${negSubject.altIdx}"]`,
              "#pdpAddToCart",
              "#pdpBuyNow",
              "#pdpExpressCheckout .mock-express-btn"
            ],
            { minHeight: 36, minWidth: 44 }
          );
          assert.strictEqual(
            touch.ok,
            true,
            `mobile Express Checkout controls failed touch/fit check: ${JSON.stringify(touch.results)}`
          );

          await page.click(`label[for="pdpVariant${negSubject.altIdx}"]`);
          await page.waitForFunction(
            (want) =>
              window.__stripeLog.updated.some(
                (u) => typeof u.amount === "number" && u.amount === want
              ),
            negAltTotalCents,
            { timeout: 5000 }
          );

          // Tap the mounted Express Checkout button and invoke Stripe's click listener
          await page.click("#pdpExpressCheckout .mock-express-btn");
          const clickOpts = await page.evaluate(
            () =>
              new Promise((resolve) => {
                window.__stripeLog.listeners.click({
                  resolve: (opts) => resolve(opts)
                });
              })
          );
          assert.strictEqual(clickOpts.emailRequired, true, "mobile click listener requires email");
          assert.strictEqual(
            clickOpts.shippingAddressRequired,
            true,
            "mobile click listener requires shipping address"
          );
          assert(
            Array.isArray(clickOpts.allowedShippingCountries) &&
              clickOpts.allowedShippingCountries.includes("US"),
            `expected US in allowedShippingCountries, got: ${JSON.stringify(clickOpts)}`
          );

          // Trigger quote error on mobile -> ev.reject() called and .yl-buy-now-error rendered without overflow
          const quoteResult = await page.evaluate(
            () =>
              new Promise((resolve) => {
                window.__stripeLog.listeners.shippingaddresschange({
                  address: { country: "CA", state: "ON", postal_code: "M5V" },
                  resolve: () => resolve({ rejected: false }),
                  reject: () => {
                    const errEl = document.querySelector(".yl-buy-now-error");
                    resolve({
                      rejected: true,
                      errorText: errEl ? errEl.textContent.trim() : ""
                    });
                  }
                });
              })
          );
          assert.strictEqual(quoteResult.rejected, true, "mobile quote error calls ev.reject()");
          assert(
            /United States only/i.test(quoteResult.errorText),
            `expected mobile US-only quote error, got: ${quoteResult.errorText}`
          );

          const overflowAfterQuoteErr = await measureHorizontalOverflow(page);
          assert.strictEqual(
            overflowAfterQuoteErr.hasOverflow,
            false,
            `mobile PDP overflow after quote error: ${JSON.stringify(overflowAfterQuoteErr)}`
          );

          // Trigger confirm listener on mobile -> posts action:create and invokes stripe.confirmPayment
          await page.evaluate(() => {
            window.__stripeLog.listeners.confirm({
              paymentFailed: () => {},
              shippingAddress: {
                name: "Mobile Shopper",
                address: {
                  line1: "123 Porch Rd",
                  city: "Landrum",
                  state: "SC",
                  postal_code: "29356",
                  country: "US"
                }
              },
              billingDetails: { email: "mobile@example.com" }
            });
          });
          await page.waitForFunction(
            () =>
              window.__stripeLog &&
              Array.isArray(window.__stripeLog.confirmPaymentCalls) &&
              window.__stripeLog.confirmPaymentCalls.length >= 1,
            null,
            { timeout: 5000 }
          );

          const confirmState = await page.evaluate(() => ({
            submitCount: window.__stripeLog.submitCount,
            confirmCalls: window.__stripeLog.confirmPaymentCalls
          }));
          const createReq = expressPayloads.find((p) => p && p.action === "create");
          assert(createReq, "mobile confirm posted action:create to /api/express-checkout");
          assert.strictEqual(
            createReq.checkoutSource,
            "buy_now",
            "mobile confirm uses buy_now source"
          );
          assert.strictEqual(
            confirmState.submitCount,
            1,
            "elements.submit() invoked before create"
          );
          assert.strictEqual(
            confirmState.confirmCalls[0].clientSecret,
            "pi_mobile_test_secret_390",
            "stripe.confirmPayment called with clientSecret"
          );

          if (process.env.SAVE_SCREENSHOTS === "1") {
            await page.screenshot({ path: "/tmp/pdp-express-mobile.png" });
          }

          // Verify gift-card unmount behavior on a clean mobile 390x844 context
          const gcContext = await browser.newContext(playwrightMobileContextOptions("iphone"));
          try {
            const gcPage = await gcContext.newPage();
            await gcPage.addInitScript((gcBalance) => {
              localStorage.setItem(
                "yl_applied_gift_card",
                JSON.stringify([{ code: "YALL-MOB-COVER-ABCD", balance: gcBalance, valid: true }])
              );
              window.__stripeLog = { created: [], mountCount: 0, unmountCount: 0 };
              window.Stripe = function () {
                return {
                  elements: function (cfg) {
                    window.__stripeLog.created.push(cfg);
                    return {
                      update: function () {},
                      create: function () {
                        return {
                          on: function () {},
                          mount: function () {
                            window.__stripeLog.mountCount++;
                          },
                          unmount: function () {
                            window.__stripeLog.unmountCount++;
                          },
                          destroy: function () {}
                        };
                      }
                    };
                  }
                };
              };
            }, coveringGiftCardDollars);
            await gcPage.route("**/*", (route) => {
              const url = route.request().url();
              if (url === baseUrl + "/sw.js") return route.abort();
              if (url.startsWith(baseUrl + "/assets/js/content-data.js")) {
                return route.fetch().then(async (res) => {
                  const body = await res.text();
                  await route.fulfill({
                    status: res.status(),
                    contentType: "application/javascript",
                    body:
                      body +
                      '\nif (window.YL_CONTENT && window.YL_CONTENT.site) { window.YL_CONTENT.site.stripePublishableKey = "pk_test_pdp_browser_check"; }\n'
                  });
                });
              }
              if (url.startsWith(baseUrl + "/api/")) {
                return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
              }
              if (url.startsWith(baseUrl) || url.startsWith("data:")) return route.continue();
              return route.abort();
            });
            await gcPage.goto(baseUrl + negSubject.route, {
              waitUntil: "networkidle"
            });
            await gcPage.waitForFunction(() => Boolean(window.YL_EXPRESS_CHECKOUT), null, {
              timeout: 10000
            });
            await gcPage.waitForTimeout(150);

            const gcMobileState = await gcPage.evaluate(() => ({
              mountCount: window.__stripeLog.mountCount,
              expressHidden: document.getElementById("pdpExpressCheckout").hidden,
              buyNowHidden: document.getElementById("pdpBuyNow").hidden
            }));
            assert.strictEqual(
              gcMobileState.mountCount,
              0,
              "mobile PDP does not mount Express Checkout when gift card covers total"
            );
            assert.strictEqual(
              gcMobileState.expressHidden,
              true,
              "mobile #pdpExpressCheckout stays hidden when covered by gift card"
            );
            assert.strictEqual(
              gcMobileState.buyNowHidden,
              false,
              "mobile fallback #pdpBuyNow stays visible when covered by gift card"
            );

            const overflowAfterGc = await measureHorizontalOverflow(gcPage);
            assert.strictEqual(
              overflowAfterGc.hasOverflow,
              false,
              `mobile PDP overflow after gift-card unmount: ${JSON.stringify(overflowAfterGc)}`
            );
          } finally {
            await gcContext.close();
          }
        } finally {
          await context.close();
        }
      }
    );
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\nPDP Express Checkout browser tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
