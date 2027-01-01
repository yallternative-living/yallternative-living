/**
 * @fileoverview Browser test for inline PDP bundle cards, variant validation,
 * upgraded-variant price updates, cart additions, custom-box pre-seeding, and
 * #set-<id> / #bundle-<id> deep linking on shop.html.
 *
 * Dynamically discovers live catalog subjects and computes expected bundle
 * counts, prices, savings badges, upgraded variant deltas, and jump-link copy
 * from assets/data/products.json so routine CMS edits never break this suite.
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
const { bundlePriceFor, money } = require("../assets/js/storefront-utils.js");

const ROOT = path.resolve(__dirname, "..");
const CATALOG = require("../assets/data/products.json");
const PRODUCT_MAP = new Map((CATALOG.products || []).map((p) => [p.id, p]));
const CUSTOM_BOX_CFG = (CATALOG.shop && CATALOG.shop.customBox) || {};
const ELIGIBLE_BOX_CATS = Array.isArray(CUSTOM_BOX_CFG.eligibleCategories)
  ? CUSTOM_BOX_CFG.eligibleCategories
  : [];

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

function isOptionAvailable(opt) {
  return Boolean(
    opt &&
    opt.soldOut !== true &&
    !(typeof opt.stock === "number" && Number.isFinite(opt.stock) && opt.stock <= 0)
  );
}

function isProductBuyable(p) {
  return Boolean(
    p &&
    !p.comingSoon &&
    p.inStock !== false &&
    !(typeof p.stock === "number" && Number.isFinite(p.stock) && p.stock <= 0) &&
    (!p.variants?.options?.length || p.variants.options.some(isOptionAvailable))
  );
}

function isCustomBoxEligible(p) {
  return Boolean(isProductBuyable(p) && ELIGIBLE_BOX_CATS.includes(p.category));
}

function activeBundlesFor(productId) {
  return (CATALOG.bundles || []).filter(
    (b) =>
      b &&
      Array.isArray(b.productIds) &&
      b.productIds.includes(productId) &&
      b.productIds.every((id) => isProductBuyable(PRODUCT_MAP.get(id)))
  );
}

function bundleVariantMembers(bundle) {
  return (bundle.productIds || [])
    .map((id) => PRODUCT_MAP.get(id))
    .filter(
      (p) => p && p.variants && Array.isArray(p.variants.options) && p.variants.options.length
    );
}

function bundleBaseFullPrice(bundle) {
  return (bundle.productIds || []).reduce((sum, id) => {
    const p = PRODUCT_MAP.get(id);
    return sum + (p ? Number(p.price) || 0 : 0);
  }, 0);
}

function expectedJumpText(visibleBundles, hasBox) {
  const pcts = visibleBundles.map((b) => Number(b.discountPercent) || 0).filter(Boolean);
  const maxP = Math.max(0, ...pcts);
  const minP = pcts.length ? Math.min(...pcts) : 0;
  const boxP = hasBox ? Number(CUSTOM_BOX_CFG.discountPercent) || 10 : 0;
  const n = visibleBundles.length;
  const topP = n && hasBox ? Math.max(maxP, boxP) : n ? maxP : boxP;
  const hasRange = Boolean(n && (maxP !== minP || (hasBox && boxP && boxP !== topP)));
  const sets = n === 1 ? "a gift set" : `${n} gift sets`;
  return (
    "Save " +
    (hasRange ? "up to " : "") +
    topP +
    "% in " +
    (n && hasBox ? sets + " or a custom box" : n ? sets : "a Pick & Mix custom box")
  );
}

function discoverPrimaryScenario() {
  for (const p of CATALOG.products || []) {
    if (!isCustomBoxEligible(p)) continue;
    const opts = (p.variants && Array.isArray(p.variants.options) ? p.variants.options : []).filter(
      isOptionAvailable
    );
    const defaultOpt = opts.find((o) => (Number(o.priceDelta) || 0) === 0) || opts[0];
    const altOpt = opts.find((o) => o !== defaultOpt && (Number(o.priceDelta) || 0) !== 0);
    if (!defaultOpt || !altOpt) continue;

    const bundles = activeBundlesFor(p.id);
    if (bundles.length < 2) continue;

    const upgradeBundle = bundles.find((b) => {
      const members = bundleVariantMembers(b);
      if (members.length < 2) return false;
      const hasPositiveUpgrade = members.some((m) =>
        m.variants.options.some((o) => isOptionAvailable(o) && Number(o.priceDelta) > 0)
      );
      if (!hasPositiveUpgrade) return false;
      return b.productIds.some(
        (id) => id !== p.id && bundles.some((other) => !other.productIds.includes(id))
      );
    });
    if (!upgradeBundle) continue;

    const companionId = upgradeBundle.productIds.find(
      (id) => id !== p.id && bundles.some((other) => !other.productIds.includes(id))
    );
    const survivingBundles = bundles.filter((b) => !b.productIds.includes(companionId));
    const survivingWithPrimaryVariant = survivingBundles.find((b) => b.productIds.includes(p.id));
    if (!companionId || !survivingWithPrimaryVariant) continue;

    return {
      product: p,
      defaultOpt,
      altOpt,
      bundles,
      upgradeBundle,
      companionId,
      survivingBundles,
      survivingWithPrimaryVariant
    };
  }
  return null;
}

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
  const primary = discoverPrimaryScenario();
  check(
    "Discovered live product with >=2 active bundles, variant delta, upgradeable bundle, and isolated companion",
    Boolean(primary),
    primary ? `${primary.product.id} (${primary.bundles.length} bundles)` : "none found"
  );
  if (!primary) {
    console.error("Cannot continue without a matching live catalog subject.");
    process.exit(1);
  }

  const {
    product,
    defaultOpt,
    altOpt,
    bundles: expectedBundles,
    upgradeBundle,
    companionId,
    survivingBundles,
    survivingWithPrimaryVariant
  } = primary;
  const primaryRoute = `/products/${product.id}.html`;
  const upgradeBaseFull = bundleBaseFullPrice(upgradeBundle);
  const upgradeBaseNow = bundlePriceFor(upgradeBundle, upgradeBaseFull, 0);
  const upgradeBaseMoney = money(upgradeBaseNow);
  const upgradeMembers = bundleVariantMembers(upgradeBundle);
  const expectedUpgradeDeltaSum = upgradeMembers.reduce((sum, member) => {
    const open = member.variants.options.filter(isOptionAvailable);
    const upgraded = open.find((o) => Number(o.priceDelta) > 0);
    const picked = upgraded || open[0];
    return sum + (picked ? Number(picked.priceDelta) || 0 : 0);
  }, 0);
  const expectedUpgradedPrice = bundlePriceFor(
    upgradeBundle,
    upgradeBaseFull,
    expectedUpgradeDeltaSum
  );
  const expectedUpgradedMoney = money(expectedUpgradedPrice);
  const expectedTopPct = Math.max(
    ...expectedBundles.map((b) => Number(b.discountPercent) || 0),
    Number(CUSTOM_BOX_CFG.discountPercent) || 0
  );
  const expectedAltPrice = money(Number(product.price) + (Number(altOpt.priceDelta) || 0));
  const expectedBasePrice = money(Number(product.price));

  const server = createStaticServer(ROOT);
  await listenLoopback(server, 0);
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await launchBrowser();

  try {
    console.log(`1. Testing ${primaryRoute} bundle cards & cart flow...`);
    {
      const { ctx, page } = await newPage(browser, base);
      await page.goto(base + primaryRoute, {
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
        const customBoxLink = document.querySelector("#pdpBundlesSection .pdp-custom-box-link");
        const customBoxHref = customBoxLink ? customBoxLink.getAttribute("href") : null;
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
        `Jump link points to #pdpBundlesSection and mentions ${expectedTopPct}%`,
        pdpState.jumpHref === "#pdpBundlesSection" &&
          pdpState.jumpText.includes(`${expectedTopPct}%`),
        JSON.stringify(pdpState)
      );
      check("Complete the Ritual section preserved", pdpState.hasRitual);
      check("Volume pricing callout preserved", pdpState.hasVolume);
      check(
        `Renders all ${expectedBundles.length} active bundles on ${primaryRoute}`,
        pdpState.cards.length === expectedBundles.length,
        JSON.stringify(pdpState.cards)
      );

      const byBundleId = Object.fromEntries(pdpState.cards.map((c) => [c.id, c]));
      for (const expectedBundle of expectedBundles) {
        const expectedNow = money(
          bundlePriceFor(expectedBundle, bundleBaseFullPrice(expectedBundle), 0)
        );
        const expectedBadge = `Save ${expectedBundle.discountPercent}%`;
        const actual = byBundleId[expectedBundle.id];
        check(
          `${expectedBundle.name} shows ${expectedNow} and ${expectedBadge}`,
          Boolean(actual && actual.now === expectedNow && actual.badge === expectedBadge),
          JSON.stringify(actual)
        );
      }

      /* Click Add Set to Cart with missing variants -> error alert, cart stays empty */
      const upgradeAddSel = `#pdpBundlesSection [data-bundle-id="${upgradeBundle.id}"] .bundle-add-btn`;
      await page.evaluate((sel) => {
        document.querySelector(sel)?.scrollIntoView({ behavior: "instant", block: "center" });
      }, upgradeAddSel);
      await page.click(upgradeAddSel);
      await sleep(100);
      const missingRes = await page.evaluate((bundleId) => {
        const card = document.querySelector(`#pdpBundlesSection [data-bundle-id="${bundleId}"]`);
        const err = card.querySelector(".bundle-variant-error");
        const items = window.YLCart && window.YLCart.items ? window.YLCart.items() : [];
        return {
          errVisible: Boolean(err && !err.hidden && err.textContent.trim().length > 0),
          cartLen: items.length
        };
      }, upgradeBundle.id);
      check(
        "Missing variant shows error message and blocks cart add",
        missingRes.errVisible && missingRes.cartLen === 0,
        JSON.stringify(missingRes)
      );

      /* Select an upgraded variant (delta > 0) and complete all required picks */
      const upgradeRes = await page.evaluate((bundleId) => {
        const card = document.querySelector(`#pdpBundlesSection [data-bundle-id="${bundleId}"]`);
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
      }, upgradeBundle.id);
      check(
        `Upgraded variant updates displayed bundle price from ${upgradeBaseMoney} to ${expectedUpgradedMoney}`,
        upgradeRes.beforeNow === upgradeBaseMoney &&
          upgradeRes.afterNow === expectedUpgradedMoney &&
          Math.abs(parseFloat(upgradeRes.btnPrice) - expectedUpgradedPrice) < 0.01,
        JSON.stringify(upgradeRes)
      );

      await page.evaluate((sel) => {
        document.querySelector(sel)?.scrollIntoView({ behavior: "instant", block: "center" });
      }, upgradeAddSel);
      await sleep(50);
      await page.click(upgradeAddSel);
      const expectedCartBundleId = `bundle-${upgradeBundle.id}`;
      await page
        .waitForFunction(
          (targetCartId) =>
            Boolean(
              window.YLCart &&
              window.YLCart.items &&
              window.YLCart.items().some((i) => i.id === targetCartId)
            ),
          { timeout: 3000 },
          expectedCartBundleId
        )
        .catch(() => {});
      const cartRes = await page.evaluate((targetCartId) => {
        const items = window.YLCart && window.YLCart.items ? window.YLCart.items() : [];
        const line = items.find((i) => i.id === targetCartId);
        return {
          found: Boolean(line),
          price: line ? line.price : 0,
          variantKeys: line && line.bundleVariants ? Object.keys(line.bundleVariants) : []
        };
      }, expectedCartBundleId);
      check(
        `Add Set to Cart adds ${expectedCartBundleId} to window.YLCart with variants & upgraded price`,
        cartRes.found &&
          Math.abs(cartRes.price - expectedUpgradedPrice) < 0.01 &&
          cartRes.variantKeys.length === upgradeMembers.length,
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
      const boxRes = await page.evaluate((pid) => {
        const sec = document.getElementById("custom-box-section");
        const opt = document.querySelector(
          `#customBoxCard .custom-box-option[data-product-id="${pid}"]`
        );
        const choiceGroup = document.querySelector(
          `#customBoxCard .custom-box-choice-group[data-product-id="${pid}"]`
        );
        const choiceValues = choiceGroup
          ? Array.from(choiceGroup.querySelectorAll(".custom-box-choice-radio")).map((r) => r.value)
          : [];
        const priceBadge = document.querySelector(
          `#customBoxCard .custom-box-option-price[data-product-id="${pid}"]`
        );
        return {
          url: window.location.href,
          visible: Boolean(sec && !sec.hidden),
          checked: Boolean(opt && opt.classList.contains("is-chosen")),
          choiceValues,
          initialPrice: priceBadge ? priceBadge.textContent.trim() : ""
        };
      }, product.id);
      check(
        `Custom-box link opens shop.html#custom-box-section with ${product.id} pre-selected and variant choices`,
        boxRes.url.includes(`shop.html?box=${product.id}#custom-box-section`) &&
          boxRes.visible &&
          boxRes.checked &&
          boxRes.choiceValues.includes(defaultOpt.label) &&
          boxRes.initialPrice === expectedBasePrice,
        JSON.stringify(boxRes)
      );

      /* Select alternate variant and verify row price badge updates in place without losing focus */
      const altLabelSel = `#customBoxCard label.pdp-variant-option:has(.custom-box-choice-radio[data-product-id="${product.id}"][value="${altOpt.label}"])`;
      await page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (el) el.scrollIntoView({ behavior: "instant", block: "center" });
      }, altLabelSel);
      await sleep(100);
      await page.click(altLabelSel);
      await sleep(100);
      const variantRowRes = await page.evaluate(
        (pid, altLabel) => {
          const badge = document.querySelector(
            `#customBoxCard .custom-box-option-price[data-product-id="${pid}"]`
          );
          const radio = document.querySelector(
            `#customBoxCard .custom-box-choice-radio[data-product-id="${pid}"][value="${altLabel}"]`
          );
          const summary = document.querySelector("#customBoxCard .custom-box-summary");
          return {
            updatedPrice: badge ? badge.textContent.trim() : "",
            summaryText: summary ? summary.textContent.trim() : "",
            radioChecked: Boolean(radio && radio.checked),
            focusStayedOnRadio: Boolean(radio && document.activeElement === radio)
          };
        },
        product.id,
        altOpt.label
      );
      check(
        `Selecting ${altOpt.label} for ${product.id} updates row badge from ${expectedBasePrice} to ${expectedAltPrice} and keeps focus on the radio input`,
        variantRowRes.updatedPrice === expectedAltPrice &&
          variantRowRes.summaryText.includes(expectedAltPrice) &&
          variantRowRes.radioChecked &&
          variantRowRes.focusStayedOnRadio,
        JSON.stringify(variantRowRes)
      );

      await ctx.close();
    }

    console.log("2. Testing #set-<id> and #bundle-<id> deep links on shop.html...");
    for (const hash of [`#set-${upgradeBundle.id}`, `#bundle-${upgradeBundle.id}`]) {
      const { ctx, page } = await newPage(browser, base);
      await page.goto(base + "/shop.html" + hash, {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await sleep(250);
      const res = await page.evaluate((bundleId) => {
        const active = document.activeElement;
        const card = document.querySelector(`[data-bundle-id="${bundleId}"]`);
        const rect = card ? card.getBoundingClientRect() : null;
        return {
          activeBundleId: active ? active.getAttribute("data-bundle-id") : null,
          inViewport: Boolean(rect && rect.top < window.innerHeight && rect.bottom > 0)
        };
      }, upgradeBundle.id);
      check(
        `shop.html${hash} focuses and scrolls to ${upgradeBundle.id} card`,
        res.activeBundleId === upgradeBundle.id && res.inViewport,
        JSON.stringify(res)
      );
      await ctx.close();
    }

    console.log("3. Testing omission on gift-card, coming-soon, and sold-out PDPs...");
    const omissionSubjects = [
      (CATALOG.products || []).find((p) => p && p.category === "gift-cards"),
      (CATALOG.products || []).find((p) => p && p.comingSoon === true),
      (CATALOG.products || []).find(
        (p) =>
          p &&
          !p.comingSoon &&
          p.category !== "gift-cards" &&
          !isProductBuyable(p) &&
          activeBundlesFor(p.id).length === 0
      )
    ].filter(Boolean);
    check(
      "Discovered non-eligible omission PDPs (gift-card / coming-soon / sold-out)",
      omissionSubjects.length >= 2,
      omissionSubjects.map((p) => p.id).join(", ")
    );
    for (const omitProd of omissionSubjects) {
      const { ctx, page } = await newPage(browser, base);
      await page.goto(base + `/products/${omitProd.id}.html`, {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      const omitted = await page.evaluate(() => ({
        jump: Boolean(document.querySelector(".pdp-bundle-jump")),
        section: Boolean(document.getElementById("pdpBundlesSection"))
      }));
      check(
        `products/${omitProd.id}.html omits jump link and #pdpBundlesSection`,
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
        JSON.stringify({ products: { [product.id]: { tracked: true, available: 0 } } })
      );
      await page.goto(base + primaryRoute, {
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
      const optionStockMap = {
        [defaultOpt.label]: 0,
        [altOpt.label]: 5
      };
      const { ctx, page } = await newPage(
        browser,
        base,
        JSON.stringify({
          products: {
            [product.id]: {
              tracked: true,
              available: 5,
              options: optionStockMap
            },
            [companionId]: { tracked: true, available: 0 }
          }
        })
      );
      await page.evaluateOnNewDocument((pid) => {
        let productsVal;
        Object.defineProperty(window, "YL_PRODUCTS", {
          configurable: true,
          get() {
            return productsVal;
          },
          set(v) {
            productsVal = v;
            const targetProd = v?.products?.find((p) => p.id === pid);
            if (targetProd && targetProd.variants?.options) {
              targetProd.stockByOption = true;
              targetProd.variants.options.forEach((o) => {
                if (typeof o.stock !== "number") o.stock = 5;
              });
            }
          }
        });
      }, product.id);
      await page.goto(base + primaryRoute, {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await sleep(250);
      const expectedAfterCompanionJump = expectedJumpText(survivingBundles, true);
      const survivingIds = survivingBundles.map((b) => b.id);
      const partialState = await page.evaluate(
        ({
          hiddenBundleId,
          visibleBundleIds,
          variantCheckBundleId,
          pid,
          soldOutOptLabel,
          openOptLabel
        }) => {
          const jump = document.querySelector(".pdp-bundle-jump");
          const sec = document.getElementById("pdpBundlesSection");
          const hiddenCard = sec.querySelector(`[data-bundle-id="${hiddenBundleId}"]`);
          const visibleCardsOk = visibleBundleIds.every((id) => {
            const c = sec.querySelector(`[data-bundle-id="${id}"]`);
            return Boolean(c && !c.hidden);
          });
          const checkCard = sec.querySelector(`[data-bundle-id="${variantCheckBundleId}"]`);
          const box = sec.querySelector(".pdp-custom-box-card");
          const soldOutRadio = checkCard?.querySelector(
            `.bundle-variant-radio[data-product-id="${pid}"][value="${soldOutOptLabel}"]`
          );
          const openRadio = checkCard?.querySelector(
            `.bundle-variant-radio[data-product-id="${pid}"][value="${openOptLabel}"]`
          );
          return {
            secVisible: Boolean(sec && !sec.hidden),
            jumpVisible: Boolean(jump && !jump.hidden),
            jumpText: jump ? jump.textContent.trim() : "",
            hiddenCardHidden: Boolean(
              hiddenCard && hiddenCard.hidden && getComputedStyle(hiddenCard).display === "none"
            ),
            visibleCardsOk,
            boxVisible: Boolean(box && !box.hidden),
            soldOutRadioDisabled: Boolean(
              soldOutRadio &&
              soldOutRadio.disabled &&
              soldOutRadio.getAttribute("data-sold-out") === "true"
            ),
            openRadioEnabled: Boolean(openRadio && !openRadio.disabled)
          };
        },
        {
          hiddenBundleId: upgradeBundle.id,
          visibleBundleIds: survivingIds,
          variantCheckBundleId: survivingWithPrimaryVariant.id,
          pid: product.id,
          soldOutOptLabel: defaultOpt.label,
          openOptLabel: altOpt.label
        }
      );
      check(
        `Companion stock === 0 hides affected bundle card, keeps others & custom box, updates jump text to "${expectedAfterCompanionJump}"`,
        partialState.secVisible &&
          partialState.jumpVisible &&
          partialState.jumpText === expectedAfterCompanionJump &&
          partialState.hiddenCardHidden &&
          partialState.visibleCardsOk &&
          partialState.boxVisible,
        JSON.stringify(partialState)
      );
      check(
        `Live per-option soldOut disables ${defaultOpt.label} .bundle-variant-radio while keeping ${altOpt.label} enabled`,
        partialState.soldOutRadioDisabled && partialState.openRadioEnabled,
        JSON.stringify(partialState)
      );

      /* Guard .bundle-add-btn click for a sold-out bundle and variant-free .yl-add-item bundle click */
      const afterBundleBtn = await page.evaluate(
        ({ bundleId, bundleName, bundlePrice }) => {
          const card = document.querySelector(`#pdpBundlesSection [data-bundle-id="${bundleId}"]`);
          card.hidden = false;
          card.querySelector(".bundle-add-btn").click();
          const err = card.querySelector(".bundle-variant-error");
          const res = {
            errVisible: Boolean(err && !err.hidden && err.textContent.trim().length > 0),
            errRole: err ? err.getAttribute("role") : "",
            cartLen: window.YLCart.items().length
          };

          const ylBtn = document.createElement("button");
          ylBtn.type = "button";
          ylBtn.className = "yl-add-item";
          ylBtn.dataset.itemId = `bundle-${bundleId}`;
          ylBtn.dataset.itemName = bundleName;
          ylBtn.dataset.itemPrice = Number(bundlePrice).toFixed(2);
          document.body.appendChild(ylBtn);
          ylBtn.click();
          ylBtn.remove();
          return res;
        },
        {
          bundleId: upgradeBundle.id,
          bundleName: upgradeBundle.name,
          bundlePrice: upgradeBaseNow
        }
      );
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
          guardRes.afterYlBtn.noticeText.includes(upgradeBundle.name),
        JSON.stringify(guardRes)
      );
      await ctx.close();
    }

    console.log("6. Testing shop.html?box=<sold-out>#custom-box-section notice...");
    {
      const { ctx, page } = await newPage(
        browser,
        base,
        JSON.stringify({ products: { [product.id]: { tracked: true, available: 0 } } })
      );
      await page.goto(base + `/shop.html?box=${product.id}#custom-box-section`, {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await sleep(300);
      const boxNoticeRes = await page.evaluate((pid) => {
        const notice = document.querySelector("#customBoxCard .custom-box-notice");
        const soldOpt = document.querySelector(
          `#customBoxCard .custom-box-option[data-product-id="${pid}"]`
        );
        const openIncs = Array.from(
          document.querySelectorAll("#customBoxCard .custom-box-inc:not(:disabled)")
        );
        return {
          noticeRole: notice ? notice.getAttribute("role") : "",
          noticeText: notice ? notice.textContent.trim() : "",
          soldInList: Boolean(soldOpt),
          openCount: openIncs.length
        };
      }, product.id);
      check(
        "Sold-out ?box=<id> shows accessible role=alert notice naming product and keeps in-stock items selectable",
        boxNoticeRes.noticeRole === "alert" &&
          boxNoticeRes.noticeText.includes(product.name) &&
          !boxNoticeRes.soldInList &&
          boxNoticeRes.openCount >= (Number(CUSTOM_BOX_CFG.minItems) || 3),
        JSON.stringify(boxNoticeRes)
      );
      await ctx.close();
    }

    console.log("7. Testing mobile viewport (390x844) PDP bundles & cart flow...");
    {
      const { ctx, page } = await newPage(browser, base, "{}", { mobile: "iphone" });
      await page.goto(base + primaryRoute, {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      const overflowPdp = await measureHorizontalOverflow(page);
      check(
        `[mobile 390x844] ${primaryRoute} with inline bundles has zero horizontal overflow`,
        !overflowPdp.hasOverflow,
        JSON.stringify(overflowPdp)
      );
      const mobileAddSel = `#pdpBundlesSection [data-bundle-id="${upgradeBundle.id}"] .bundle-add-btn`;
      const touchPdp = await inspectTouchControls(
        page,
        [mobileAddSel, "#pdpBundlesSection .pdp-custom-box-link"],
        { minHeight: 36, minWidth: 44 }
      );
      check(
        "[mobile 390x844] bundle Add Set button and custom-box link fit viewport with usable touch targets",
        touchPdp.ok,
        JSON.stringify(touchPdp.results)
      );

      await page.evaluate((bundleId) => {
        const card = document.querySelector(`#pdpBundlesSection [data-bundle-id="${bundleId}"]`);
        card.querySelectorAll(".bundle-variant-group").forEach((grp) => {
          const open = Array.from(grp.querySelectorAll(".bundle-variant-radio")).filter(
            (r) => !r.disabled
          );
          if (open[0]) {
            open[0].checked = true;
            open[0].dispatchEvent(new Event("change", { bubbles: true }));
          }
        });
      }, upgradeBundle.id);
      await page.evaluate((sel) => {
        document.querySelector(sel)?.scrollIntoView({ behavior: "instant", block: "center" });
      }, mobileAddSel);
      await sleep(50);
      await page.click(mobileAddSel);
      const expectedCartBundleId = `bundle-${upgradeBundle.id}`;
      await page
        .waitForFunction(
          (targetCartId) =>
            Boolean(
              window.YLCart &&
              window.YLCart.items &&
              window.YLCart.items().some((i) => i.id === targetCartId)
            ),
          { timeout: 3000 },
          expectedCartBundleId
        )
        .catch(() => {});
      const mobileCart = await page.evaluate((targetCartId) => {
        const items = window.YLCart && window.YLCart.items ? window.YLCart.items() : [];
        return items.some((i) => i.id === targetCartId);
      }, expectedCartBundleId);
      check(`[mobile 390x844] tapping Add Set adds ${expectedCartBundleId} to cart`, mobileCart);
      await ctx.close();
    }

    console.log("8. Testing .pdp-custom-box-card full-width banner layout at 768px and 1280px...");
    {
      const viewports = [
        { label: "tablet 768x1024", width: 768, height: 1024 },
        { label: "desktop 1280x800", width: 1280, height: 800 }
      ];
      const singleBundleBoxProduct = (CATALOG.products || []).find(
        (p) =>
          p && p.id !== product.id && isCustomBoxEligible(p) && activeBundlesFor(p.id).length === 1
      );
      const layoutRoutes = [
        ...(singleBundleBoxProduct ? [`/products/${singleBundleBoxProduct.id}.html`] : []),
        primaryRoute
      ];
      check(
        "Discovered live PDP route(s) for custom-box banner layout check",
        layoutRoutes.length >= 1,
        layoutRoutes.join(", ")
      );

      for (const vp of viewports) {
        const { ctx, page } = await newPage(browser, base);
        await page.setViewport({ width: vp.width, height: vp.height, deviceScaleFactor: 1 });
        for (const route of layoutRoutes) {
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
  process.exit(failed || process.exitCode ? 1 : 0);
})();
