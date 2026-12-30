/**
 * @fileoverview Browser test for inline PDP bundle cards, variant validation,
 * upgraded-variant price updates, cart additions, custom-box pre-seeding, and
 * #set-<id> / #bundle-<id> deep linking on shop.html.
 *
 * Run: PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome node scripts/pdp-bundles.browser.test.js
 */

"use strict";

const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

const ROOT = path.resolve(__dirname, "..");
let passed = 0;
let failed = 0;

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log("  ✓ " + desc);
  } else {
    failed++;
    console.error("  ✗ " + desc + (extra ? " -- " + extra : ""));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function newPage(browser, base, inventoryBody = "{}", opts = {}) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  if (opts.mobile) {
    await applyPuppeteerMobileViewport(page, opts.mobile === true ? "iphone" : opts.mobile);
  } else {
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  }
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url === base + "/sw.js") return void req.abort("blockedbyclient").catch(() => {});
    if (url.startsWith(base + "/api/")) {
      const body = url.includes("/api/inventory") ? inventoryBody : "{}";
      return void req
        .respond({ status: 200, contentType: "application/json", body })
        .catch(() => {});
    }
    const local = url.startsWith(base) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });
  return { ctx, page };
}

(async function run() {
  const server = createStaticServer(ROOT);
  await listenLoopback(server, 0);
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await launchBrowser();

  try {
    console.log("1. Testing products/frankincense-salve.html bundle cards & cart flow...");
    {
      const { ctx, page } = await newPage(browser, base);
      await page.goto(base + "/products/frankincense-salve.html", {
        waitUntil: "networkidle2",
        timeout: 45000
      });

      const pdpState = await page.evaluate(() => {
        const jump = document.querySelector(".pdp-bundle-jump");
        const section = document.getElementById("pdpBundlesSection");
        const cards = section
          ? Array.from(section.querySelectorAll(".bundle-card")).map((c) => ({
              id: c.getAttribute("data-bundle-id"),
              title: (c.querySelector("h3") || {}).textContent || "",
              now: (c.querySelector(".bundle-price-now") || {}).textContent || "",
              full: (c.querySelector(".bundle-full-price") || {}).textContent || "",
              badge: (c.querySelector(".bundle-savings-badge") || {}).textContent || "",
              selectCount: c.querySelectorAll(".bundle-variant-group").length
            }))
          : [];
        const customBoxHref = (
          document.querySelector("#pdpBundlesSection .pdp-custom-box-link") || {}
        ).getAttribute
          ? document.querySelector("#pdpBundlesSection .pdp-custom-box-link").getAttribute("href")
          : null;
        return {
          jumpHref: jump ? jump.getAttribute("href") : null,
          jumpText: jump ? jump.textContent.trim() : "",
          hasRitual: Boolean(document.querySelector(".pdp-ritual-section")),
          hasVolume: Boolean(document.querySelector(".pdp-volume-deal")),
          cards,
          customBoxHref
        };
      });

      check(
        "Jump link points to #pdpBundlesSection and mentions 15%",
        pdpState.jumpHref === "#pdpBundlesSection" && pdpState.jumpText.includes("15%"),
        JSON.stringify(pdpState)
      );
      check("Complete the Ritual section preserved", pdpState.hasRitual);
      check("Volume pricing callout preserved", pdpState.hasVolume);
      check(
        "Renders 3 matching bundles on frankincense-salve.html",
        pdpState.cards.length === 3,
        JSON.stringify(pdpState.cards)
      );

      const byBundleId = Object.fromEntries(pdpState.cards.map((c) => [c.id, c]));
      check(
        "Grit & Grace Starter Set shows $40 and Save 10%",
        byBundleId["starter-self-care-set"] &&
          byBundleId["starter-self-care-set"].now === "$40" &&
          byBundleId["starter-self-care-set"].badge === "Save 10%",
        JSON.stringify(byBundleId["starter-self-care-set"])
      );
      check(
        "Discovery Flight shows $46 and Save 15%",
        byBundleId["discovery-flight"] &&
          byBundleId["discovery-flight"].now === "$46" &&
          byBundleId["discovery-flight"].badge === "Save 15%",
        JSON.stringify(byBundleId["discovery-flight"])
      );
      check(
        "Frost & Flannel Reset shows $43 and Save 10%",
        byBundleId["frost-flannel-reset"] &&
          byBundleId["frost-flannel-reset"].now === "$43" &&
          byBundleId["frost-flannel-reset"].badge === "Save 10%",
        JSON.stringify(byBundleId["frost-flannel-reset"])
      );

      /* Click Add Set to Cart with missing variants -> error alert, cart stays empty */
      const discoveryAddSel =
        '#pdpBundlesSection [data-bundle-id="discovery-flight"] .bundle-add-btn';
      await page.evaluate((sel) => {
        document.querySelector(sel)?.scrollIntoView({ behavior: "instant", block: "center" });
      }, discoveryAddSel);
      await page.click(discoveryAddSel);
      await sleep(100);
      const missingRes = await page.evaluate(() => {
        const card = document.querySelector(
          '#pdpBundlesSection [data-bundle-id="discovery-flight"]'
        );
        const err = card.querySelector(".bundle-variant-error");
        const items = window.YLCart && window.YLCart.items ? window.YLCart.items() : [];
        return {
          errVisible: Boolean(err && !err.hidden && err.textContent.trim().length > 0),
          cartLen: items.length
        };
      });
      check(
        "Missing variant shows error message and blocks cart add",
        missingRes.errVisible && missingRes.cartLen === 0,
        JSON.stringify(missingRes)
      );

      /* Select an upgraded variant (delta > 0) and complete all required picks */
      const upgradeRes = await page.evaluate(() => {
        const card = document.querySelector(
          '#pdpBundlesSection [data-bundle-id="discovery-flight"]'
        );
        const groups = Array.from(card.querySelectorAll(".bundle-variant-group"));
        const beforeNow = card.querySelector(".bundle-price-now").textContent;
        groups.forEach((grp) => {
          const open = Array.from(grp.querySelectorAll(".bundle-variant-radio")).filter(
            (r) => !r.disabled
          );
          const upgraded = open.find((r) => Number(r.getAttribute("data-delta")) > 0);
          const target = upgraded || open[0];
          if (target) {
            target.checked = true;
            target.dispatchEvent(new Event("change", { bubbles: true }));
          }
        });
        const afterNow = card.querySelector(".bundle-price-now").textContent;
        const btnPrice = card.querySelector(".bundle-add-btn").getAttribute("data-item-price");
        return { beforeNow, afterNow, btnPrice };
      });
      check(
        "Upgraded variant updates displayed bundle price and data-item-price",
        upgradeRes.beforeNow === "$46" &&
          upgradeRes.afterNow !== "$46" &&
          parseFloat(upgradeRes.btnPrice) > 46,
        JSON.stringify(upgradeRes)
      );

      await page.evaluate((sel) => {
        document.querySelector(sel)?.scrollIntoView({ behavior: "instant", block: "center" });
      }, discoveryAddSel);
      await sleep(50);
      await page.click(discoveryAddSel);
      await page
        .waitForFunction(
          () =>
            Boolean(
              window.YLCart &&
              window.YLCart.items &&
              window.YLCart.items().some((i) => i.id === "bundle-discovery-flight")
            ),
          { timeout: 3000 }
        )
        .catch(() => {});
      const cartRes = await page.evaluate(() => {
        const items = window.YLCart && window.YLCart.items ? window.YLCart.items() : [];
        const line = items.find((i) => i.id === "bundle-discovery-flight");
        return {
          found: Boolean(line),
          price: line ? line.price : 0,
          variantKeys: line && line.bundleVariants ? Object.keys(line.bundleVariants) : []
        };
      });
      check(
        "Add Set to Cart adds bundle-discovery-flight to window.YLCart with variants & upgraded price",
        cartRes.found && cartRes.price > 46 && cartRes.variantKeys.length >= 2,
        JSON.stringify(cartRes)
      );

      /* Close cart drawer before clicking custom-box link */
      await page.evaluate(() => {
        if (window.YLCart && window.YLCart.close) window.YLCart.close();
      });
      await sleep(150);

      /* Click custom-box link and verify pre-selection on shop.html */
      await Promise.all([
        page.waitForNavigation({ waitUntil: "networkidle2", timeout: 45000 }),
        page.click("#pdpBundlesSection .pdp-custom-box-link")
      ]);
      await page.evaluate(async () => {
        if (document.activeViewTransition && document.activeViewTransition.finished) {
          await document.activeViewTransition.finished.catch(() => {});
        }
        const vtAnims = document
          .getAnimations({ subtree: true })
          .filter((a) => a.effect?.pseudoElement?.startsWith("::view-transition"));
        await Promise.all(vtAnims.map((a) => a.finished.catch(() => {})));
      });
      await sleep(150);
      const boxRes = await page.evaluate(() => {
        const sec = document.getElementById("custom-box-section");
        const cb = document.querySelector(
          '#customBoxCard input[name="custom_box_items"][value="frankincense-salve"]'
        );
        const choiceGroup = document.querySelector(
          '#customBoxCard .custom-box-choice-group[data-product-id="frankincense-salve"]'
        );
        const choiceValues = choiceGroup
          ? Array.from(choiceGroup.querySelectorAll(".custom-box-choice-radio")).map((r) => r.value)
          : [];
        const priceBadge = document.querySelector(
          '#customBoxCard .custom-box-option-price[data-product-id="frankincense-salve"]'
        );
        return {
          url: window.location.href,
          visible: Boolean(sec && !sec.hidden),
          checked: Boolean(cb && cb.checked),
          choiceValues,
          initialPrice: priceBadge ? priceBadge.textContent.trim() : ""
        };
      });
      check(
        "Custom-box link opens shop.html#custom-box-section with frankincense-salve pre-selected and variant choices",
        boxRes.url.includes("shop.html?box=frankincense-salve#custom-box-section") &&
          boxRes.visible &&
          boxRes.checked &&
          boxRes.choiceValues.includes("2 oz") &&
          boxRes.initialPrice === "$20",
        JSON.stringify(boxRes)
      );

      /* Select 1 oz variant (-$6) and verify row price badge updates in place without losing focus */
      const oneOzLabelSel =
        '#customBoxCard label.pdp-variant-option:has(.custom-box-choice-radio[data-product-id="frankincense-salve"][value="1 oz"])';
      await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (el) el.scrollIntoView({ behavior: "instant", block: "center" });
      }, oneOzLabelSel);
      await sleep(100);
      await page.click(oneOzLabelSel);
      await sleep(100);
      const variantRowRes = await page.evaluate(() => {
        const badge = document.querySelector(
          '#customBoxCard .custom-box-option-price[data-product-id="frankincense-salve"]'
        );
        const radio = document.querySelector(
          '#customBoxCard .custom-box-choice-radio[data-product-id="frankincense-salve"][value="1 oz"]'
        );
        const summary = document.querySelector("#customBoxCard .custom-box-summary");
        return {
          updatedPrice: badge ? badge.textContent.trim() : "",
          summaryText: summary ? summary.textContent.trim() : "",
          radioChecked: Boolean(radio && radio.checked),
          focusStayedOnRadio: Boolean(radio && document.activeElement === radio)
        };
      });
      check(
        "Selecting 1 oz for frankincense-salve updates row badge from $20 to $14 and keeps focus on the radio input",
        variantRowRes.updatedPrice === "$14" &&
          variantRowRes.summaryText.includes("$14") &&
          variantRowRes.radioChecked &&
          variantRowRes.focusStayedOnRadio,
        JSON.stringify(variantRowRes)
      );

      await ctx.close();
    }

    console.log("2. Testing #set-<id> and #bundle-<id> deep links on shop.html...");
    for (const hash of ["#set-discovery-flight", "#bundle-discovery-flight"]) {
      const { ctx, page } = await newPage(browser, base);
      await page.goto(base + "/shop.html" + hash, {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await sleep(250);
      const res = await page.evaluate(() => {
        const active = document.activeElement;
        const card = document.querySelector('[data-bundle-id="discovery-flight"]');
        const rect = card ? card.getBoundingClientRect() : null;
        return {
          activeBundleId: active ? active.getAttribute("data-bundle-id") : null,
          inViewport: Boolean(rect && rect.top < window.innerHeight && rect.bottom > 0)
        };
      });
      check(
        `shop.html${hash} focuses and scrolls to discovery-flight card`,
        res.activeBundleId === "discovery-flight" && res.inViewport,
        JSON.stringify(res)
      );
      await ctx.close();
    }

    console.log("3. Testing omission on gift-card, coming-soon, and sold-out PDPs...");
    for (const slug of ["yallternative-gift-card", "sugar-scrub", "cream-deodorant"]) {
      const { ctx, page } = await newPage(browser, base);
      await page.goto(base + "/products/" + slug + ".html", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      const omitted = await page.evaluate(() => ({
        jump: Boolean(document.querySelector(".pdp-bundle-jump")),
        section: Boolean(document.getElementById("pdpBundlesSection"))
      }));
      check(
        `products/${slug}.html omits jump link and #pdpBundlesSection`,
        !omitted.jump && !omitted.section,
        JSON.stringify(omitted)
      );
      await ctx.close();
    }

    console.log(
      "4. Testing live inventory PDP bundle pruning when current product hits stock 0..."
    );
    {
      const { ctx, page } = await newPage(
        browser,
        base,
        JSON.stringify({ products: { "frankincense-salve": { tracked: true, available: 0 } } })
      );
      await page.goto(base + "/products/frankincense-salve.html", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await sleep(250);
      const soldOutState = await page.evaluate(() => {
        const jump = document.querySelector(".pdp-bundle-jump");
        const sec = document.getElementById("pdpBundlesSection");
        return {
          jumpHidden: Boolean(jump && jump.hidden && getComputedStyle(jump).display === "none"),
          secHidden: Boolean(sec && sec.hidden && getComputedStyle(sec).display === "none")
        };
      });
      check(
        "Live stock === 0 hides #pdpBundlesSection and .pdp-bundle-jump on PDP",
        soldOutState.jumpHidden && soldOutState.secHidden,
        JSON.stringify(soldOutState)
      );
      await ctx.close();
    }

    console.log("5. Testing companion member sold out + per-option soldOut sync + cart guards...");
    {
      const { ctx, page } = await newPage(
        browser,
        base,
        JSON.stringify({
          products: {
            "frankincense-salve": {
              tracked: true,
              available: 5,
              options: { "2 oz": 0, "1 oz": 5 }
            },
            "lavender-soak": { tracked: true, available: 0 }
          }
        })
      );
      await page.evaluateOnNewDocument(() => {
        let productsVal;
        Object.defineProperty(window, "YL_PRODUCTS", {
          configurable: true,
          get() {
            return productsVal;
          },
          set(v) {
            productsVal = v;
            const fs = v?.products?.find((p) => p.id === "frankincense-salve");
            if (fs && fs.variants?.options) {
              fs.stockByOption = true;
              fs.variants.options.forEach((o) => {
                if (typeof o.stock !== "number") o.stock = 5;
              });
            }
          }
        });
      });
      await page.goto(base + "/products/frankincense-salve.html", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await sleep(250);
      const partialState = await page.evaluate(() => {
        const jump = document.querySelector(".pdp-bundle-jump");
        const sec = document.getElementById("pdpBundlesSection");
        const flight = sec.querySelector('[data-bundle-id="discovery-flight"]');
        const starter = sec.querySelector('[data-bundle-id="starter-self-care-set"]');
        const frost = sec.querySelector('[data-bundle-id="frost-flannel-reset"]');
        const box = sec.querySelector(".pdp-custom-box-card");
        const twoOz = starter.querySelector(
          '.bundle-variant-radio[data-product-id="frankincense-salve"][value="2 oz"]'
        );
        const oneOz = starter.querySelector(
          '.bundle-variant-radio[data-product-id="frankincense-salve"][value="1 oz"]'
        );
        return {
          secVisible: Boolean(sec && !sec.hidden),
          jumpVisible: Boolean(jump && !jump.hidden),
          jumpText: jump ? jump.textContent.trim() : "",
          flightHidden: Boolean(
            flight && flight.hidden && getComputedStyle(flight).display === "none"
          ),
          starterVisible: Boolean(starter && !starter.hidden),
          frostVisible: Boolean(frost && !frost.hidden),
          boxVisible: Boolean(box && !box.hidden),
          twoOzDisabled: Boolean(
            twoOz && twoOz.disabled && twoOz.getAttribute("data-sold-out") === "true"
          ),
          oneOzEnabled: Boolean(oneOz && !oneOz.disabled)
        };
      });
      check(
        "Companion stock === 0 hides only affected bundle card, keeps others & custom box, updates jump text",
        partialState.secVisible &&
          partialState.jumpVisible &&
          partialState.jumpText === "Save 10% in 2 gift sets or a custom box" &&
          partialState.flightHidden &&
          partialState.starterVisible &&
          partialState.frostVisible &&
          partialState.boxVisible,
        JSON.stringify(partialState)
      );
      check(
        "Live per-option soldOut disables 2 oz .bundle-variant-radio while keeping 1 oz enabled",
        partialState.twoOzDisabled && partialState.oneOzEnabled,
        JSON.stringify(partialState)
      );

      /* Guard .bundle-add-btn click for a sold-out bundle and variant-free .yl-add-item bundle click */
      const afterBundleBtn = await page.evaluate(() => {
        const flightCard = document.querySelector(
          '#pdpBundlesSection [data-bundle-id="discovery-flight"]'
        );
        flightCard.hidden = false;
        flightCard.querySelector(".bundle-add-btn").click();
        const err = flightCard.querySelector(".bundle-variant-error");
        const res = {
          errVisible: Boolean(err && !err.hidden && err.textContent.trim().length > 0),
          errRole: err ? err.getAttribute("role") : "",
          cartLen: window.YLCart.items().length
        };

        const ylBtn = document.createElement("button");
        ylBtn.type = "button";
        ylBtn.className = "yl-add-item";
        ylBtn.dataset.itemId = "bundle-discovery-flight";
        ylBtn.dataset.itemName = "Discovery Flight";
        ylBtn.dataset.itemPrice = "46.00";
        document.body.appendChild(ylBtn);
        ylBtn.click();
        ylBtn.remove();
        return res;
      });
      await page
        .waitForFunction(
          () => {
            const n = document.querySelector(".yl-cart-storage-notice");
            return Boolean(n && n.textContent.trim().length > 0);
          },
          { timeout: 5000 }
        )
        .catch(() => {});
      const guardRes = await page.evaluate((bundleBtnRes) => {
        const notice = document.querySelector(".yl-cart-storage-notice");
        return {
          afterBundleBtn: bundleBtnRes,
          afterYlBtn: {
            cartLen: window.YLCart.items().length,
            noticeText: notice ? notice.textContent.trim() : ""
          }
        };
      }, afterBundleBtn);
      check(
        "Clicking .bundle-add-btn for sold-out bundle blocks cart add and shows role=alert error",
        guardRes.afterBundleBtn.errVisible &&
          guardRes.afterBundleBtn.errRole === "alert" &&
          guardRes.afterBundleBtn.cartLen === 0,
        JSON.stringify(guardRes)
      );
      check(
        "Clicking .yl-add-item for sold-out bundle blocks cart add and shows cart notice",
        guardRes.afterYlBtn.cartLen === 0 &&
          guardRes.afterYlBtn.noticeText.includes("Discovery Flight"),
        JSON.stringify(guardRes)
      );
      await ctx.close();
    }

    console.log("6. Testing shop.html?box=<sold-out>#custom-box-section notice...");
    {
      const { ctx, page } = await newPage(
        browser,
        base,
        JSON.stringify({ products: { "frankincense-salve": { tracked: true, available: 0 } } })
      );
      await page.goto(base + "/shop.html?box=frankincense-salve#custom-box-section", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await sleep(300);
      const boxNoticeRes = await page.evaluate(() => {
        const notice = document.querySelector("#customBoxCard .custom-box-notice");
        const soldCb = document.querySelector(
          '#customBoxCard input[name="custom_box_items"][value="frankincense-salve"]'
        );
        const openCbs = Array.from(
          document.querySelectorAll('#customBoxCard input[name="custom_box_items"]:not(:disabled)')
        );
        return {
          noticeRole: notice ? notice.getAttribute("role") : "",
          noticeText: notice ? notice.textContent.trim() : "",
          soldInList: Boolean(soldCb),
          openCount: openCbs.length
        };
      });
      check(
        "Sold-out ?box=<id> shows accessible role=alert notice naming product and keeps in-stock items selectable",
        boxNoticeRes.noticeRole === "alert" &&
          boxNoticeRes.noticeText.includes("Frankincense Salve") &&
          !boxNoticeRes.soldInList &&
          boxNoticeRes.openCount >= 3,
        JSON.stringify(boxNoticeRes)
      );
      await ctx.close();
    }

    console.log("7. Testing mobile viewport (390x844) PDP bundles & cart flow...");
    {
      const { ctx, page } = await newPage(browser, base, "{}", { mobile: "iphone" });
      await page.goto(base + "/products/frankincense-salve.html", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      const overflowPdp = await measureHorizontalOverflow(page);
      check(
        "[mobile 390x844] frankincense-salve.html with inline bundles has zero horizontal overflow",
        !overflowPdp.hasOverflow,
        JSON.stringify(overflowPdp)
      );
      const touchPdp = await inspectTouchControls(
        page,
        [
          '#pdpBundlesSection [data-bundle-id="discovery-flight"] .bundle-add-btn',
          "#pdpBundlesSection .pdp-custom-box-link"
        ],
        { minHeight: 36, minWidth: 44 }
      );
      check(
        "[mobile 390x844] bundle Add Set button and custom-box link fit viewport with usable touch targets",
        touchPdp.ok,
        JSON.stringify(touchPdp.results)
      );

      await page.evaluate(() => {
        const card = document.querySelector(
          '#pdpBundlesSection [data-bundle-id="discovery-flight"]'
        );
        card.querySelectorAll(".bundle-variant-group").forEach((grp) => {
          const open = Array.from(grp.querySelectorAll(".bundle-variant-radio")).filter(
            (r) => !r.disabled
          );
          if (open[0]) {
            open[0].checked = true;
            open[0].dispatchEvent(new Event("change", { bubbles: true }));
          }
        });
      });
      const mobileDiscoveryAddSel =
        '#pdpBundlesSection [data-bundle-id="discovery-flight"] .bundle-add-btn';
      await page.evaluate((sel) => {
        document.querySelector(sel)?.scrollIntoView({ behavior: "instant", block: "center" });
      }, mobileDiscoveryAddSel);
      await sleep(50);
      await page.click(mobileDiscoveryAddSel);
      await page
        .waitForFunction(
          () =>
            Boolean(
              window.YLCart &&
              window.YLCart.items &&
              window.YLCart.items().some((i) => i.id === "bundle-discovery-flight")
            ),
          { timeout: 3000 }
        )
        .catch(() => {});
      const mobileCart = await page.evaluate(() => {
        const items = window.YLCart && window.YLCart.items ? window.YLCart.items() : [];
        return items.some((i) => i.id === "bundle-discovery-flight");
      });
      check("[mobile 390x844] tapping Add Set adds bundle-discovery-flight to cart", mobileCart);
      await ctx.close();
    }

    console.log("8. Testing .pdp-custom-box-card full-width banner layout at 768px and 1280px...");
    {
      const viewports = [
        { label: "tablet 768x1024", width: 768, height: 1024 },
        { label: "desktop 1280x800", width: 1280, height: 800 }
      ];
      const pages = ["/products/shimmer-oil.html", "/products/frankincense-salve.html"];

      for (const vp of viewports) {
        const { ctx, page } = await newPage(browser, base);
        await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
        for (const route of pages) {
          await page.goto(base + route, {
            waitUntil: "networkidle2",
            timeout: 45000
          });
          const layout = await page.evaluate(() => {
            const grid = document.querySelector("#pdpBundlesSection .pdp-bundles-grid");
            const card = document.querySelector("#pdpBundlesSection .pdp-custom-box-card");
            const foot = card ? card.querySelector(".card-foot") : null;
            const title = card ? card.querySelector("h3") : null;
            const link = card ? card.querySelector(".pdp-custom-box-link") : null;
            if (!grid || !card || !foot || !title || !link) return null;
            const gridRect = grid.getBoundingClientRect();
            const cardRect = card.getBoundingClientRect();
            const footRect = foot.getBoundingClientRect();
            const titleRect = title.getBoundingClientRect();
            const linkRect = link.getBoundingClientRect();
            const bundleBottoms = Array.from(
              grid.querySelectorAll(".bundle-card:not([hidden])")
            ).map((el) => el.getBoundingClientRect().bottom);
            const maxBundleBottom = bundleBottoms.length ? Math.max(...bundleBottoms) : 0;
            return {
              gridWidth: Math.round(gridRect.width),
              cardWidth: Math.round(cardRect.width),
              widthDiff: Math.abs(cardRect.width - gridRect.width),
              leftDiff: Math.abs(cardRect.left - gridRect.left),
              cardHeight: Math.round(cardRect.height),
              cardTop: Math.round(cardRect.top),
              maxBundleBottom: Math.round(maxBundleBottom),
              footLeft: Math.round(footRect.left),
              titleLeft: Math.round(titleRect.left),
              footBorderTopWidth: getComputedStyle(foot).borderTopWidth,
              linkWidth: Math.round(linkRect.width),
              linkHeight: Math.round(linkRect.height)
            };
          });
          check(
            `[${vp.label}] ${route} .pdp-custom-box-card spans full grid width and stays below 260px tall`,
            Boolean(layout) &&
              layout.widthDiff <= 2 &&
              layout.leftDiff <= 2 &&
              layout.cardHeight > 0 &&
              layout.cardHeight < 260 &&
              layout.cardTop >= layout.maxBundleBottom - 1,
            JSON.stringify(layout)
          );
          check(
            `[${vp.label}] ${route} .pdp-custom-box-card uses horizontal banner CTA layout with >=44px button`,
            Boolean(layout) &&
              layout.footLeft > layout.titleLeft &&
              layout.footBorderTopWidth === "0px" &&
              layout.linkHeight >= 44 &&
              layout.linkWidth < layout.cardWidth * 0.6,
            JSON.stringify(layout)
          );
        }
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\nPDP bundle browser tests: ${passed} passed, ${failed} failed.`);
  process.exit(failed ? 1 : 0);
})();
