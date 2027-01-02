/**
 * @fileoverview Browser integration tests for the Give-$5/Get-$5 referral program:
 *   1. thank-you.html shows the Give $5, Get $5 card on confirmed orders with
 *      copyable share link and fallback friend code, and hides it on unconfirmed
 *      visits or when enablePromoCodes is switched off.
 *   2. orders.html renders the Refer a Friend card with personal link, referral
 *      count, and earned reward count above the order list.
 *   3. shop.html?ref=<code> captures the code into sessionStorage and
 *      auto-applies the $5 discount in the cart drawer when subtotal >= $20.
 *
 * Run: node scripts/referrals-ui.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer: createSiteServer, listenLoopback } = require("./serve.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");
const {
  waitForCartDrawerOpen,
  enableLocalOnlyRequestInterception
} = require("./lib/browser-readiness.js");

const ROOT = path.resolve(__dirname, "..");
const CHROME_PATH =
  process.env.CHROME_PATH ||
  (fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined);

let passed = 0;
let failed = 0;

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${desc}${extra ? " — " + extra : ""}`);
  }
}

async function run() {
  const server = await listenLoopback(createSiteServer(ROOT), 0);
  const { port } = server.address();
  const BASE = `http://127.0.0.1:${port}`;
  const browser = await launchBrowser(CHROME_PATH ? { executablePath: CHROME_PATH } : undefined);

  try {
    // 1. Confirmed thank-you.html shows Give $5, Get $5 card
    console.log("1. thank-you.html confirmed vs unconfirmed referral card");
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 900 });
      await enableLocalOnlyRequestInterception(page, {
        onRequest(req, u) {
          if (u.endsWith("/api/order-summary")) {
            req
              .respond({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                  found: true,
                  sessionId: "cs_test_refui12345",
                  status: "complete",
                  paymentStatus: "paid",
                  amountTotalCents: 4200,
                  amountSubtotalCents: 4200,
                  amountDiscountCents: 0,
                  giftCardAppliedCents: 0,
                  createdAt: 1761329640,
                  currency: "usd",
                  fulfillment: "ship"
                })
              })
              .catch(() => {});
            return true;
          }
          if (u.endsWith("/api/referral")) {
            req
              .respond({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                  configured: true,
                  code: "YALL-7K4M",
                  shareUrl: "https://yallternativeliving.com/shop.html?ref=YALL-7K4M",
                  discountCents: 500,
                  minimumCents: 2000
                })
              })
              .catch(() => {});
            return true;
          }
          return false;
        }
      });

      await page.goto(`${BASE}/thank-you.html?session_id=cs_test_refui12345`, {
        waitUntil: "networkidle2"
      });
      await page.waitForFunction(
        () => {
          const el = document.getElementById("thankYouReferralCard");
          return el && !el.hidden;
        },
        { timeout: 5000 }
      );

      const state = await page.evaluate(() => {
        const card = document.getElementById("thankYouReferralCard");
        const input = document.getElementById("thankYouReferralLink");
        const code = document.getElementById("thankYouReferralCode");
        return {
          visible: Boolean(card && !card.hidden),
          link: input ? input.value : "",
          code: code ? code.textContent.trim() : ""
        };
      });
      check("confirmed order shows referral card", state.visible);
      check(
        "referral link input populated",
        state.link === "https://yallternativeliving.com/shop.html?ref=YALL-7K4M",
        state.link
      );
      check("fallback friend code populated", state.code === "YALL-7K4M", state.code);

      await page.click("#copyReferralLinkBtn");
      await page.waitForFunction(
        () => {
          const el = document.querySelector("#copyReferralLinkBtn .copy-text");
          return el && el.textContent.trim() === "Copied!";
        },
        { timeout: 3000 }
      );
      const copiedLabel = await page.$eval("#copyReferralLinkBtn .copy-text", (el) =>
        el.textContent.trim()
      );
      check("Copy Link button updates to Copied!", copiedLabel === "Copied!", copiedLabel);
      await page.close();
    }

    // 1b. Unconfirmed thank-you.html hides referral card
    {
      const page = await browser.newPage();
      await page.goto(`${BASE}/thank-you.html`, { waitUntil: "networkidle2" });
      const hidden = await page.$eval("#thankYouReferralCard", (el) => el.hidden);
      check("unconfirmed thank-you visit hides referral card", hidden === true);
      await page.close();
    }

    // 2. orders.html renders Refer a Friend card above the order list
    console.log("2. orders.html Refer a Friend card");
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 900 });
      await enableLocalOnlyRequestInterception(page, {
        onRequest(req, u) {
          if (u.includes("/api/orders?token=")) {
            req
              .respond({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                  orders: [
                    {
                      sessionId: "cs_test_ord_1",
                      placedAt: 1761329640,
                      amountTotalCents: 3800,
                      currency: "usd",
                      status: "paid",
                      items: [
                        {
                          name: "Hush Y'all Sleep Salve",
                          quantity: 1,
                          unitCents: 2800,
                          productId: "sleep-salve",
                          kind: "product",
                          reorderable: true
                        }
                      ]
                    }
                  ],
                  loyalty: { balance: 38, threshold: 100, rewardCents: 500, pointsToReward: 62 },
                  referral: {
                    code: "YALL-7K4M",
                    shareUrl: "https://yallternativeliving.com/shop.html?ref=YALL-7K4M",
                    completedReferrals: 2,
                    earnedRewards: 2,
                    discountCents: 500,
                    minimumCents: 2000,
                    activeRewards: [
                      {
                        code: "REF-9M2X",
                        promoId: "promo_ref_1",
                        amountCents: 500,
                        expiresAt: Math.floor(Date.now() / 1000) + 14 * 86400,
                        createdAt: Date.now() - 86400 * 1000
                      },
                      {
                        code: "REF-4T7Q",
                        promoId: "promo_ref_2",
                        amountCents: 500,
                        expiresAt: Math.floor(Date.now() / 1000) + 7 * 86400,
                        createdAt: Date.now() - 2 * 86400 * 1000
                      }
                    ]
                  },
                  claims: [],
                  changeRequests: [],
                  giftCardDeliveries: []
                })
              })
              .catch(() => {});
            return true;
          }
          return false;
        }
      });

      await page.goto(`${BASE}/orders.html?token=testtoken123`, { waitUntil: "networkidle2" });
      await page.waitForSelector(".orders-referral", { timeout: 5000 });
      const info = await page.evaluate(() => {
        const refCard = document.querySelector(".orders-referral");
        const list = document.querySelector(".orders-list");
        const vals = Array.from(document.querySelectorAll(".orders-referral-stat-val")).map((n) =>
          n.textContent.trim()
        );
        const input = document.querySelector(".orders-referral-input");
        const pos =
          refCard && list
            ? Boolean(refCard.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING)
            : false;
        return {
          exists: Boolean(refCard),
          aboveList: pos,
          vals,
          link: input ? input.value : ""
        };
      });
      check("orders.html renders Refer a Friend card", info.exists);
      check("Refer a Friend card renders above the order list", info.aboveList);
      check(
        "Refer a Friend card displays completed referrals and earned rewards",
        info.vals[0] === "2" && info.vals[1] === "2",
        JSON.stringify(info.vals)
      );
      check(
        "Refer a Friend card shows share link",
        info.link === "https://yallternativeliving.com/shop.html?ref=YALL-7K4M",
        info.link
      );

      const vaultInfo = await page.evaluate(() => {
        const heading = document.querySelector(
          ".orders-referral-rewards .orders-loyalty-section-title"
        );
        const desc = document.querySelector(".orders-referral-copy p.muted");
        const rows = Array.from(document.querySelectorAll(".orders-referral-reward-row"));
        const codes = rows.map(
          (r) => (r.querySelector(".orders-loyalty-code") || {}).textContent || ""
        );
        return {
          heading: heading ? heading.textContent.trim() : "",
          desc: desc ? desc.textContent.trim() : "",
          rowCount: rows.length,
          codes
        };
      });
      check(
        "Refer a Friend card shows Active referral rewards heading",
        vaultInfo.heading === "Active referral rewards",
        vaultInfo.heading
      );
      check(
        "Refer a Friend copy mentions cart and email",
        vaultInfo.desc.includes("cart") && vaultInfo.desc.includes("email"),
        vaultInfo.desc
      );
      check(
        "Refer a Friend card renders both active referral reward codes",
        vaultInfo.rowCount === 2 &&
          vaultInfo.codes[0] === "REF-9M2X" &&
          vaultInfo.codes[1] === "REF-4T7Q",
        JSON.stringify(vaultInfo)
      );

      // Copy code button feedback
      await page.click(".orders-referral-reward-copy-btn");
      await page.waitForFunction(
        () => {
          const btn = document.querySelector(".orders-referral-reward-copy-btn");
          return btn && btn.textContent.trim() === "Copied";
        },
        { timeout: 3000 }
      );
      check("Copy code button updates to Copied", true);

      // Apply to cart applies reward into stacked loyalty rewards storage and opens cart drawer
      await page.click(".orders-referral-reward-apply-btn");
      await page.waitForFunction(
        () => {
          const raw = localStorage.getItem("yl_applied_loyalty_rewards") || "";
          const drawer = document.querySelector(
            ".yl-cart-drawer.open, [aria-modal='true'].yl-cart-drawer"
          );
          return raw.includes("REF-9M2X") && Boolean(drawer);
        },
        { timeout: 5000 }
      );
      const appliedFromOrders = await page.evaluate(() => {
        const rewards = JSON.parse(localStorage.getItem("yl_applied_loyalty_rewards") || "[]");
        const promo = Array.isArray(rewards) ? rewards[0] || null : null;
        const drawer = document.querySelector(
          ".yl-cart-drawer.open, [aria-modal='true'].yl-cart-drawer"
        );
        return { promo, drawerOpen: Boolean(drawer) };
      });
      check(
        "Apply to cart applies $5 referral reward to YLCart",
        Boolean(
          appliedFromOrders.promo &&
          appliedFromOrders.promo.code === "REF-9M2X" &&
          appliedFromOrders.promo.amountOffCents === 500
        ),
        JSON.stringify(appliedFromOrders)
      );
      check("Apply to cart opens cart drawer", appliedFromOrders.drawerOpen);
      await page.close();
    }

    // 3. shop.html?ref=YALL-7K4M captures code and auto-applies $5 off in cart drawer
    console.log("3. ?ref= capture and cart drawer auto-apply");
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 900 });
      let previewCalls = 0;
      await enableLocalOnlyRequestInterception(page, {
        onRequest(req, u) {
          if (u.endsWith("/api/promo-preview")) {
            previewCalls += 1;
            const body = JSON.parse(req.postData() || "{}");
            req
              .respond({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                  valid: true,
                  code: body.code || "YALL-7K4M",
                  kind: "amount",
                  amountOffCents: 500,
                  estimatedDiscountCents: 500,
                  minimumAmountCents: 2000,
                  firstTimeOnly: true,
                  label: "$5 off"
                })
              })
              .catch(() => {});
            return true;
          }
          return false;
        }
      });

      await page.goto(`${BASE}/shop.html?ref=YALL-7K4M`, { waitUntil: "networkidle2" });
      const urlAfter = page.url();
      const storedPending = await page.evaluate(() =>
        sessionStorage.getItem("yl_pending_welcome_promo")
      );
      check("?ref= stripped from address bar", !urlAfter.includes("ref="), urlAfter);
      check(
        "?ref= code stored in pending promo storage",
        storedPending === "YALL-7K4M",
        storedPending
      );

      // Add a $20+ item to cart and verify promo-preview is called and $5 discount applied
      await page.evaluate(() => {
        const catalog = window.YL_PRODUCTS && window.YL_PRODUCTS.products;
        const item = (catalog || []).find((p) => p.inStock !== false && p.price >= 20);
        if (item && window.YLCart) {
          window.YLCart.add({
            id: item.id,
            name: item.name,
            price: item.price,
            qty: 1
          });
        }
      });
      await page.waitForFunction(
        () => {
          const applied = localStorage.getItem("yl_applied_promo") || "";
          return applied.includes("YALL-7K4M");
        },
        { timeout: 5000 }
      );
      check("promo-preview called for ?ref= code", previewCalls >= 1, String(previewCalls));
      const appliedPromo = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("yl_applied_promo") || "null")
      );
      check(
        "cart drawer auto-applies $5 referral discount",
        Boolean(
          appliedPromo && appliedPromo.code === "YALL-7K4M" && appliedPromo.amountOffCents === 500
        ),
        JSON.stringify(appliedPromo)
      );
      await page.close();
    }

    // 4. Cart drawer renders active referral rewards from POST /api/loyalty-balance
    console.log("4. Cart drawer active referral rewards vault & one-click apply");
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 900 });
      await enableLocalOnlyRequestInterception(page, {
        onRequest(req, u) {
          if (u.endsWith("/api/loyalty-balance")) {
            req
              .respond({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                  balance: 40,
                  threshold: 100,
                  rewardCents: 500,
                  pointsToReward: 60,
                  canRedeem: false,
                  entries: [],
                  rewards: [],
                  activeRewards: [
                    {
                      code: "REF-CART5",
                      promoId: "promo_ref_cart",
                      amountCents: 500,
                      expiresAt: Math.floor(Date.now() / 1000) + 14 * 86400,
                      createdAt: Date.now()
                    }
                  ]
                })
              })
              .catch(() => {});
            return true;
          }
          return false;
        }
      });

      await page.goto(`${BASE}/shop.html`, { waitUntil: "networkidle2" });
      await page.evaluate(() => {
        sessionStorage.setItem("yl_orders_session_token", "test-session-token");
        localStorage.removeItem("yl_applied_promo");
        localStorage.removeItem("yl_applied_loyalty_rewards");
        if (window.YLCart && window.YLCart.removeLoyaltyReward) {
          window.YLCart.removeLoyaltyReward();
        }
        const catalog = window.YL_PRODUCTS && window.YL_PRODUCTS.products;
        const item = (catalog || []).find((p) => p.inStock !== false && p.price >= 20);
        if (item && window.YLCart) {
          window.YLCart.add({
            id: item.id,
            name: item.name,
            price: item.price,
            qty: 1
          });
          window.YLCart.open();
        }
      });

      await page.waitForSelector(".yl-cart-loyalty-vault .yl-cart-lv-apply", { timeout: 5000 });
      const drawerState = await page.evaluate(() => {
        const codeEl = document.querySelector(".yl-cart-loyalty-vault .yl-cart-lv-code");
        const btnEl = document.querySelector(".yl-cart-loyalty-vault .yl-cart-lv-apply");
        return {
          code: codeEl ? codeEl.textContent.trim() : "",
          btnText: btnEl ? btnEl.textContent.trim() : ""
        };
      });
      check(
        "cart drawer displays active referral reward code",
        drawerState.code === "REF-CART5",
        JSON.stringify(drawerState)
      );
      check(
        "cart drawer renders Apply $5 reward button",
        drawerState.btnText.includes("Apply $5 reward"),
        JSON.stringify(drawerState)
      );

      await waitForCartDrawerOpen(page, {
        readySelector: ".yl-cart-loyalty-vault .yl-cart-lv-apply",
        timeout: 5000
      });
      await page.evaluate(() => {
        const btn = document.querySelector(".yl-cart-loyalty-vault .yl-cart-lv-apply");
        if (btn) btn.scrollIntoView({ behavior: "instant", block: "center" });
      });
      await page.click(".yl-cart-loyalty-vault .yl-cart-lv-apply");
      await page.waitForFunction(
        () => {
          const raw = localStorage.getItem("yl_applied_loyalty_rewards") || "";
          return raw.includes("REF-CART5");
        },
        { timeout: 3000 }
      );
      const appliedFromDrawer = await page.evaluate(() => {
        const rewards = JSON.parse(localStorage.getItem("yl_applied_loyalty_rewards") || "[]");
        return Array.isArray(rewards) ? rewards[0] || null : null;
      });
      check(
        "clicking Apply $5 reward in cart drawer applies referral code",
        Boolean(
          appliedFromDrawer &&
          appliedFromDrawer.code === "REF-CART5" &&
          appliedFromDrawer.amountOffCents === 500
        ),
        JSON.stringify(appliedFromDrawer)
      );
      await page.close();
    }

    // 5. Mobile viewport (390x844) referral cards on thank-you.html, orders.html, and shop.html?ref=
    console.log("5. Mobile viewport (390x844) referral UI & touch controls");
    {
      const page = await browser.newPage();
      await applyPuppeteerMobileViewport(page, "iphone");
      await page.setRequestInterception(true);
      page.on("request", (req) => {
        const u = req.url();
        if (u === `${BASE}/sw.js`) return req.abort("blockedbyclient").catch(() => {});
        if (u.endsWith("/api/order-summary")) {
          return req.respond({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              found: true,
              sessionId: "cs_test_refmob12345",
              status: "complete",
              paymentStatus: "paid",
              amountTotalCents: 4200,
              amountSubtotalCents: 4200,
              amountDiscountCents: 0,
              giftCardAppliedCents: 0,
              createdAt: 1761329640,
              currency: "usd",
              fulfillment: "ship"
            })
          });
        }
        if (u.endsWith("/api/referral")) {
          return req.respond({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              configured: true,
              code: "YALL-7K4M",
              shareUrl: "https://yallternativeliving.com/shop.html?ref=YALL-7K4M",
              discountCents: 500,
              minimumCents: 2000
            })
          });
        }
        if (u.startsWith(`${BASE}/api/`)) {
          return req.respond({ status: 200, contentType: "application/json", body: "{}" });
        }
        return u.startsWith(BASE) || u.startsWith("data:")
          ? req.continue()
          : req.abort("blockedbyclient");
      });

      await page.goto(`${BASE}/thank-you.html?session_id=cs_test_refmob12345`, {
        waitUntil: "networkidle2"
      });
      await page.waitForFunction(
        () => {
          const el = document.getElementById("thankYouReferralCard");
          return el && !el.hidden;
        },
        { timeout: 5000 }
      );
      const tyOverflow = await measureHorizontalOverflow(page);
      check(
        "[mobile 390x844] thank-you.html referral card has zero horizontal overflow",
        !tyOverflow.hasOverflow,
        JSON.stringify(tyOverflow)
      );
      const tyTouch = await inspectTouchControls(
        page,
        ["#thankYouReferralLink", "#copyReferralLinkBtn"],
        { minHeight: 36, minWidth: 44 }
      );
      check(
        "[mobile 390x844] referral input and Copy Link button fit viewport with usable touch targets",
        tyTouch.ok,
        JSON.stringify(tyTouch.results)
      );
      await page.click("#copyReferralLinkBtn");
      await page.waitForFunction(
        () => {
          const el = document.querySelector("#copyReferralLinkBtn .copy-text");
          return el && el.textContent.trim() === "Copied!";
        },
        { timeout: 3000 }
      );
      check("[mobile 390x844] Copy Link button updates to Copied!", true);
      await page.close();
    }

    {
      const page = await browser.newPage();
      await applyPuppeteerMobileViewport(page, "iphone");
      await page.setRequestInterception(true);
      page.on("request", (req) => {
        const u = req.url();
        if (u === `${BASE}/sw.js`) return req.abort("blockedbyclient").catch(() => {});
        if (u.includes("/api/orders?token=")) {
          return req.respond({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              orders: [
                {
                  sessionId: "cs_test_ord_mob",
                  placedAt: 1761329640,
                  amountTotalCents: 3800,
                  currency: "usd",
                  status: "paid",
                  items: [
                    {
                      name: "Hush Y'all Sleep Salve",
                      quantity: 1,
                      unitCents: 2800,
                      productId: "sleep-salve",
                      kind: "product",
                      reorderable: true
                    }
                  ]
                }
              ],
              loyalty: { balance: 38, threshold: 100, rewardCents: 500, pointsToReward: 62 },
              referral: {
                code: "YALL-7K4M",
                shareUrl: "https://yallternativeliving.com/shop.html?ref=YALL-7K4M",
                completedReferrals: 2,
                earnedRewards: 2,
                discountCents: 500,
                minimumCents: 2000,
                activeRewards: [
                  {
                    code: "REF-9M2X",
                    promoId: "promo_ref_1",
                    amountCents: 500,
                    expiresAt: Math.floor(Date.now() / 1000) + 14 * 86400,
                    createdAt: Date.now() - 86400 * 1000
                  }
                ]
              },
              claims: [],
              changeRequests: [],
              giftCardDeliveries: []
            })
          });
        }
        if (u.startsWith(`${BASE}/api/`)) {
          return req.respond({ status: 200, contentType: "application/json", body: "{}" });
        }
        return u.startsWith(BASE) || u.startsWith("data:")
          ? req.continue()
          : req.abort("blockedbyclient");
      });

      await page.goto(`${BASE}/orders.html?token=testtokenmob`, { waitUntil: "networkidle2" });
      await page.waitForSelector(".orders-referral", { timeout: 5000 });
      const ordOverflow = await measureHorizontalOverflow(page);
      check(
        "[mobile 390x844] orders.html Refer a Friend card has zero horizontal overflow",
        !ordOverflow.hasOverflow,
        JSON.stringify(ordOverflow)
      );
      const ordTouch = await inspectTouchControls(
        page,
        [
          ".orders-referral-input",
          ".orders-referral-reward-copy-btn",
          ".orders-referral-reward-apply-btn"
        ],
        { minHeight: 34, minWidth: 44 }
      );
      check(
        "[mobile 390x844] orders.html referral controls fit viewport with usable touch targets",
        ordTouch.ok,
        JSON.stringify(ordTouch.results)
      );
      await page.close();
    }

    // 5. Storefront referral discovery surfaces (footer, shop callout, FAQ, signed-out orders, #loyalty scroll)
    console.log("5. Storefront referral discovery surfaces and #loyalty anchor scroll");
    {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 900 });
      const consoleErrors = [];
      page.on("pageerror", (err) => consoleErrors.push(String(err)));
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      await enableLocalOnlyRequestInterception(page, {
        onRequest(req, u) {
          if (u.includes("/api/orders?token=")) {
            req
              .respond({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify({
                  orders: [
                    {
                      sessionId: "cs_test_hash_1",
                      placedAt: 1761329640,
                      amountTotalCents: 3400,
                      currency: "usd",
                      status: "paid",
                      items: [
                        { name: "Sleep Salve", quantity: 1, unitCents: 1800, reorderable: true }
                      ]
                    }
                  ],
                  loyalty: { balance: 65, threshold: 100, rewardCents: 500, pointsToReward: 35 },
                  referral: {
                    code: "YALL-7K4M",
                    shareUrl: "https://yallternativeliving.com/shop.html?ref=YALL-7K4M",
                    completedReferrals: 1,
                    earnedRewards: 1,
                    discountCents: 500,
                    minimumCents: 2000,
                    activeRewards: []
                  },
                  claims: [],
                  changeRequests: [],
                  giftCardDeliveries: []
                })
              })
              .catch(() => {});
            return true;
          }
          if (u.startsWith(`${BASE}/api/`)) {
            req
              .respond({ status: 200, contentType: "application/json", body: "{}" })
              .catch(() => {});
            return true;
          }
          return false;
        }
      });

      // 5a. Shop page: footer Refer a Friend link + side-by-side #shopLoyaltyCallout
      await page.goto(`${BASE}/shop.html`, { waitUntil: "networkidle2" });
      const shopState = await page.evaluate(() => {
        const footerLink = document.querySelector('footer a[href="/orders.html#loyalty"]');
        const callout = document.getElementById("shopLoyaltyCallout");
        const calloutLink = callout ? callout.querySelector('a[href="orders.html#loyalty"]') : null;
        return {
          footerText: footerLink ? footerLink.textContent.trim() : "",
          calloutText: callout ? callout.textContent.trim() : "",
          hasCalloutLink: Boolean(calloutLink)
        };
      });
      check(
        "shop.html footer displays Refer a Friend link targeting /orders.html#loyalty",
        shopState.footerText === "Refer a Friend",
        JSON.stringify(shopState)
      );
      check(
        "shop.html #shopLoyaltyCallout presents both Alt-Points and Give $5, Get $5 with orders.html#loyalty link",
        shopState.calloutText.includes("Alt-Points Rewards") &&
          shopState.calloutText.includes("Give $5, Get $5") &&
          shopState.hasCalloutLink,
        JSON.stringify(shopState)
      );

      // 5b. FAQ page: footer link + Give $5, Get $5 FAQ entry under Payments & Gift Cards
      await page.goto(`${BASE}/faq.html`, { waitUntil: "networkidle2" });
      const faqState = await page.evaluate(() => {
        const footerLink = document.querySelector('footer a[href="/orders.html#loyalty"]');
        const bodyText = document.body.textContent || "";
        const refFaqLink = document.querySelector('main a[href="orders.html#loyalty"]');
        return {
          hasFooterLink: Boolean(footerLink),
          hasQuestion: bodyText.includes("How does the Give $5, Get $5 referral program work?"),
          hasTerms: bodyText.includes("$5 off") && bodyText.includes("$20+"),
          hasOrdersLoyaltyLink: Boolean(refFaqLink)
        };
      });
      check(
        "faq.html includes Give $5, Get $5 referral FAQ entry and footer link",
        faqState.hasFooterLink &&
          faqState.hasQuestion &&
          faqState.hasTerms &&
          faqState.hasOrdersLoyaltyLink,
        JSON.stringify(faqState)
      );

      // 5c. Signed-out orders.html: perks strip + updated lede
      await page.goto(`${BASE}/orders.html#loyalty`, { waitUntil: "networkidle2" });
      const signedOutState = await page.evaluate(() => {
        const lede = document.querySelector(".order-status-header .lede");
        const perks = document.getElementById("ordersPerksStrip");
        return {
          ledeText: lede ? lede.textContent.trim() : "",
          perksVisible: Boolean(perks && !perks.hidden),
          perksText: perks ? perks.textContent.trim() : ""
        };
      });
      check(
        "signed-out orders.html lede mentions past orders, Alt-Points, and referral link",
        signedOutState.ledeText.includes("past orders") &&
          signedOutState.ledeText.includes("Alt-Points") &&
          signedOutState.ledeText.includes("referral link"),
        JSON.stringify(signedOutState)
      );
      check(
        "signed-out orders.html displays Rewards & Referrals perks strip",
        signedOutState.perksVisible &&
          signedOutState.perksText.includes("Give $5, Get $5") &&
          signedOutState.perksText.includes("Alt-Points"),
        JSON.stringify(signedOutState)
      );

      // 5d. Signed-in orders.html?token=...#loyalty hides perks strip and scrolls #loyalty into view
      await page.goto(`${BASE}/orders.html?token=testtokenhash#loyalty`, {
        waitUntil: "networkidle2"
      });
      await page.waitForSelector("#loyalty .orders-referral", { timeout: 5000 });
      const signedInState = await page.evaluate(() => {
        const perks = document.getElementById("ordersPerksStrip");
        const anchor = document.getElementById("loyalty");
        const rect = anchor ? anchor.getBoundingClientRect() : null;
        return {
          hash: window.location.hash,
          perksHidden: Boolean(perks && perks.hidden),
          hasLoyalty: Boolean(anchor && anchor.querySelector(".orders-loyalty")),
          hasReferral: Boolean(anchor && anchor.querySelector(".orders-referral")),
          inViewport: Boolean(rect && rect.top >= -20 && rect.top < window.innerHeight)
        };
      });
      check(
        "signed-in orders.html#loyalty hides perks strip and renders #loyalty with loyalty & referral cards in view",
        signedInState.hash === "#loyalty" &&
          signedInState.perksHidden &&
          signedInState.hasLoyalty &&
          signedInState.hasReferral &&
          signedInState.inViewport,
        JSON.stringify(signedInState)
      );
      check(
        "storefront referral discovery flows run with zero console/page errors",
        consoleErrors.length === 0,
        JSON.stringify(consoleErrors)
      );
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\nreferrals-ui.browser.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
