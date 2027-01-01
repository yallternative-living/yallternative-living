#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Mobile browser integration tests for the Recently Viewed carousel
 * on shop.html and product detail pages (PDPs).
 *
 * Covers:
 *  - Lazy injection of /assets/js/browsing-extras.js?v=2.0
 *  - Lazy loading of /assets/css/recently-viewed.css (deferred until >= 2 items)
 *  - Visibility of #recently-viewed-section on shop.html and #pdpRecentlyViewedSection on PDPs
 *  - PDP self-exclusion (current product recorded in localStorage but omitted from carousel)
 *  - Mobile viewport layout (390x844, touch) with zero horizontal page overflow
 *  - Quick-add interaction from a carousel card with a chosen variant
 *  - Variant selection (savedSelections) and keyboard focus preservation (focusCardId /
 *    focusSelector) + disabled-radio fallback across live /api/inventory stock updates
 *  - Live Spanish (es) localization of all 7 category labels and fallback View -> Ver link
 *    via yl-language-changed
 *
 * Auto-discovered by scripts/run-integration-tests.js via *.browser.test.js naming.
 * Run: PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome node scripts/recently-viewed.browser.test.js
 * Set CAPTURE_SCREENSHOTS=1 to save mobile screenshots to /tmp/.
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const CAPTURE = process.env.CAPTURE_SCREENSHOTS === "1";
const MOBILE_VIEWPORT = {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true
};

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

async function switchLang(page, lang) {
  await page.evaluate((target) => {
    if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
      window.YL_TRANSLATOR.setLanguage(target);
    }
  }, lang);
  await page.waitForFunction(
    (target) => document.documentElement.getAttribute("lang") === target,
    { timeout: 10000 },
    lang
  );
  await sleep(250);
}

async function openMobilePage(browser, base, opts = {}) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport(MOBILE_VIEWPORT);

  const state = {
    inventoryPayload: opts.inventoryPayload || { products: {} }
  };

  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url === base + "/sw.js") {
      return void req.abort("blockedbyclient").catch(() => {});
    }
    if (url.startsWith(base + "/api/inventory")) {
      return void req
        .respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(state.inventoryPayload)
        })
        .catch(() => {});
    }
    if (url.startsWith(base + "/api/")) {
      return void req
        .respond({ status: 200, contentType: "application/json", body: "{}" })
        .catch(() => {});
    }
    const local = url.startsWith(base) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });

  if (opts.seedRecentlyViewed) {
    await page.evaluateOnNewDocument((items) => {
      try {
        localStorage.setItem("yl-recently-viewed", JSON.stringify(items));
      } catch {
        /* ignore */
      }
    }, opts.seedRecentlyViewed);
  }

  return { ctx, page, state };
}

(async () => {
  const server = createStaticServer(ROOT);
  await listenLoopback(server, 0);
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await launchBrowser();

  try {
    // -------------------------------------------------------------------------
    // 1. Discover live catalog items & existing PDP page dynamically
    // -------------------------------------------------------------------------
    console.log("\n[1] Shop page with < 2 items: lazy script loads, CSS deferred, section hidden");
    let catalogInfo = null;
    {
      const { ctx, page } = await openMobilePage(browser, base);
      await page.goto(base + "/shop.html", { waitUntil: "networkidle0" });
      await page.waitForFunction(
        () =>
          !!document.querySelector("script[data-yl-browsing-extras]") &&
          !!window.YL_BROWSING_EXTRAS,
        { timeout: 10000 }
      );

      const initial = await page.evaluate(() => {
        const scriptEl = document.querySelector("script[data-yl-browsing-extras]");
        const cssEl = document.querySelector(
          'link[rel="stylesheet"][href="/assets/css/recently-viewed.css"]'
        );
        const section = document.getElementById("recently-viewed-section");
        const products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
        return {
          scriptSrc: scriptEl ? scriptEl.getAttribute("src") : "",
          hasCss: !!cssEl,
          sectionHidden: !!(section && section.hidden),
          products: products.map((p) => ({
            id: p.id,
            name: p.name,
            price: p.price,
            image: p.image,
            category: p.category,
            stock: p.stock,
            inStock: p.inStock,
            comingSoon: !!p.comingSoon,
            stockByOption: p.stockByOption === true,
            variants: p.variants || null
          }))
        };
      });

      check(
        "1a: shop.html lazy-injects /assets/js/browsing-extras.js?v=2.0",
        initial.scriptSrc === "/assets/js/browsing-extras.js?v=2.0",
        initial.scriptSrc
      );
      check(
        "1b: recently-viewed.css is NOT injected when fewer than 2 items exist",
        initial.hasCss === false
      );
      check(
        "1c: #recently-viewed-section stays hidden when fewer than 2 items exist",
        initial.sectionHidden === true
      );

      catalogInfo = initial.products;
      await ctx.close();
    }

    // Pick suitable live catalog products dynamically (no hard-coded live catalog pins)
    const availableOptionsOf = (p) =>
      p && p.variants && Array.isArray(p.variants.options)
        ? p.variants.options.filter((o) => o && !o.soldOut)
        : [];
    const isBuyable = (p) =>
      p &&
      p.id !== "yallternative-gift-card" &&
      !p.comingSoon &&
      p.inStock !== false &&
      p.stock !== 0;

    // Prefer a buyable tracked product with >= 2 available options and stockByOption for disabled-radio test
    const stockByOptProd =
      catalogInfo.find(
        (p) =>
          isBuyable(p) &&
          typeof p.stock === "number" &&
          p.stockByOption &&
          availableOptionsOf(p).length >= 2
      ) || null;
    const multiVariantProd =
      catalogInfo.find(
        (p) =>
          isBuyable(p) &&
          typeof p.stock === "number" &&
          availableOptionsOf(p).length >= 2 &&
          (!stockByOptProd || p.id !== stockByOptProd.id)
      ) || stockByOptProd;

    check(
      "catalog has at least one in-stock multi-variant product for testing",
      !!multiVariantProd,
      multiVariantProd ? multiVariantProd.id : "none found"
    );

    // -------------------------------------------------------------------------
    // 2. Shop page mobile layout, lazy CSS, quick-add, stock re-render variant &
    //    focus recovery + disabled-radio fallback
    // -------------------------------------------------------------------------
    console.log(
      "\n[2] Shop page mobile layout, lazy CSS, quick-add, variant/focus recovery & disabled fallback"
    );
    {
      const seedIds = [];
      const seedItems = [];
      const pushSeed = (p) => {
        if (!p || seedIds.includes(p.id)) return;
        seedIds.push(p.id);
        seedItems.push({
          id: p.id,
          name: p.name,
          price: p.price,
          image: p.image,
          category: p.category,
          timestamp: Date.now() - seedItems.length * 1000
        });
      };

      pushSeed(multiVariantProd);
      if (stockByOptProd) pushSeed(stockByOptProd);
      for (const p of catalogInfo) {
        if (seedItems.length >= 4) break;
        if (isBuyable(p)) pushSeed(p);
      }

      const { ctx, page, state } = await openMobilePage(browser, base, {
        seedRecentlyViewed: seedItems
      });
      await page.goto(base + "/shop.html", { waitUntil: "networkidle0" });
      await page.waitForFunction(
        () => {
          const sec = document.getElementById("recently-viewed-section");
          const css = document.querySelector(
            'link[rel="stylesheet"][href="/assets/css/recently-viewed.css"]'
          );
          return !!(
            sec &&
            !sec.hidden &&
            css &&
            sec.querySelectorAll(".recently-viewed-card").length >= 2
          );
        },
        { timeout: 10000 }
      );
      await sleep(150);

      const layout = await page.evaluate(() => {
        const sec = document.getElementById("recently-viewed-section");
        const track = sec.querySelector(".recently-viewed-track");
        const cards = sec.querySelectorAll(".recently-viewed-card");
        const cssLink = document.querySelector(
          'link[rel="stylesheet"][href="/assets/css/recently-viewed.css"]'
        );
        const cardStyle = cards[0] ? getComputedStyle(cards[0]) : null;
        return {
          sectionVisible: !sec.hidden && getComputedStyle(sec).display !== "none",
          cardCount: cards.length,
          cssLoaded: !!(cssLink && (cssLink.dataset.ylLoaded === "true" || cssLink.sheet)),
          trackDisplay: getComputedStyle(track).display,
          trackScrollable: track.scrollWidth > track.clientWidth,
          cardFlexBasis: cardStyle ? cardStyle.width : "",
          docScrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth
        };
      });

      check("2a: #recently-viewed-section is visible with >= 2 items", layout.sectionVisible);
      check(
        "2b: /assets/css/recently-viewed.css lazy-loaded and applied flex layout",
        layout.cssLoaded && layout.trackDisplay === "flex",
        JSON.stringify(layout)
      );
      check(
        "2c: .recently-viewed-track scrolls horizontally on 390px mobile viewport",
        layout.trackScrollable,
        `cards=${layout.cardCount}`
      );
      check(
        "2d: zero horizontal page overflow on 390px mobile viewport",
        layout.docScrollWidth <= layout.innerWidth,
        `scrollWidth=${layout.docScrollWidth}, innerWidth=${layout.innerWidth}`
      );

      if (CAPTURE) {
        await page.evaluate(() => {
          document
            .getElementById("recently-viewed-section")
            ?.scrollIntoView({ behavior: "instant" });
        });
        await sleep(150);
        await page.screenshot({ path: "/tmp/recently-viewed-shop-mobile-en.png" });
      }

      // 2e: Choose non-default variant on multiVariantProd, focus it, trigger /api/inventory stock update
      const mvOpts = availableOptionsOf(multiVariantProd);
      const chosenOpt = mvOpts[1].label;
      const beforeStock = typeof multiVariantProd.stock === "number" ? multiVariantProd.stock : 10;
      const updatedStock = beforeStock === 4 ? 5 : 4;

      await page.evaluate(
        ({ prodId, label }) => {
          const card = document.querySelector(
            `#recently-viewed-section .recently-viewed-card[data-id="${prodId}"]`
          );
          const radio = card.querySelector(
            `.variant-pill-group input[type="radio"][value="${label.replace(/"/g, '\\"')}"]`
          );
          radio.checked = true;
          radio.dispatchEvent(new Event("change", { bubbles: true }));
          radio.focus();
        },
        { prodId: multiVariantProd.id, label: chosenOpt }
      );

      // Update /api/inventory response and force a stock refresh
      state.inventoryPayload = {
        products: {
          [multiVariantProd.id]: { tracked: true, available: updatedStock }
        }
      };

      await page.evaluate(() => {
        try {
          localStorage.removeItem("yl_live_stock");
        } catch {
          /* ignore */
        }
        if (typeof window.YL_REFRESH_STOCK === "function") {
          window.YL_REFRESH_STOCK();
        }
      });

      await page.waitForFunction(
        ({ prodId, expectedStock }) => {
          const p = (window.YL_PRODUCTS?.products || []).find((x) => x.id === prodId);
          return p && p.stock === expectedStock;
        },
        { timeout: 10000 },
        { prodId: multiVariantProd.id, expectedStock: updatedStock }
      );
      await sleep(100);

      const afterRefresh = await page.evaluate(
        ({ prodId }) => {
          const card = document.querySelector(
            `#recently-viewed-section .recently-viewed-card[data-id="${prodId}"]`
          );
          const checked = card?.querySelector('.variant-pill-group input[type="radio"]:checked');
          const active = document.activeElement;
          return {
            checkedVal: checked ? checked.value : "",
            activeInCard: !!(card && active && card.contains(active)),
            activeTag: active ? active.tagName : "",
            activeVal: active ? active.value : "",
            hasStockBadge: card ? /Only \d+ left|Solo quedan/i.test(card.textContent) : false
          };
        },
        { prodId: multiVariantProd.id }
      );

      check(
        "2e: savedSelections preserves non-default variant radio across live /api/inventory re-render",
        afterRefresh.checkedVal === chosenOpt,
        JSON.stringify(afterRefresh)
      );
      check(
        "2f: focusCardId/focusSelector restores keyboard focus to the chosen variant radio",
        afterRefresh.activeInCard &&
          afterRefresh.activeTag === "INPUT" &&
          afterRefresh.activeVal === chosenOpt,
        JSON.stringify(afterRefresh)
      );

      // 2g: Quick-add interaction from carousel card with the preserved non-default variant
      await page.evaluate(
        ({ prodId }) => {
          const btn = document.querySelector(
            `#recently-viewed-section .recently-viewed-card[data-id="${prodId}"] .yl-add-item`
          );
          if (btn) btn.click();
        },
        { prodId: multiVariantProd.id }
      );
      await sleep(250);

      const cartState = await page.evaluate(
        ({ prodId, label }) => {
          let items;
          try {
            if (window.YLCart && typeof window.YLCart.getItems === "function") {
              items = window.YLCart.getItems();
            } else {
              const raw = localStorage.getItem("yl-cart-v1");
              const parsed = raw ? JSON.parse(raw) : [];
              items = Array.isArray(parsed) ? parsed : parsed.items || [];
            }
          } catch {
            items = [];
          }
          const match = items.find((it) => it && it.id === prodId);
          return {
            count: items.length,
            matchedId: match ? match.id : "",
            matchedVariant: match ? match.variantLabel || "" : "",
            expectedVariant: label
          };
        },
        { prodId: multiVariantProd.id, label: chosenOpt }
      );
      check(
        "2g: quick-add from carousel card adds product with chosen variant to cart",
        cartState.matchedId === multiVariantProd.id &&
          (!chosenOpt || cartState.matchedVariant === chosenOpt),
        JSON.stringify(cartState)
      );

      // Close cart drawer so the page is no longer inert before testing keyboard focus fallback
      await page.evaluate(() => {
        if (window.YLCart && typeof window.YLCart.close === "function") {
          window.YLCart.close();
        } else {
          const closeBtn = document.querySelector("#yl-cart-drawer .yl-cart-close");
          if (closeBtn) closeBtn.click();
        }
      });
      await sleep(150);

      // 2h: Disabled-radio fallback when focused variant sells out via /api/inventory
      const fallbackProd = stockByOptProd || multiVariantProd;
      const fbOpts = availableOptionsOf(fallbackProd);
      const doomOpt = fbOpts[fbOpts.length - 1].label;

      await page.evaluate(
        ({ prodId, label }) => {
          const card = document.querySelector(
            `#recently-viewed-section .recently-viewed-card[data-id="${prodId}"]`
          );
          const radio = card.querySelector(
            `.variant-pill-group input[type="radio"][value="${label.replace(/"/g, '\\"')}"]`
          );
          radio.checked = true;
          radio.dispatchEvent(new Event("change", { bubbles: true }));
          radio.focus();
        },
        { prodId: fallbackProd.id, label: doomOpt }
      );

      if (stockByOptProd) {
        const optionCounts = {};
        for (const o of stockByOptProd.variants.options) {
          optionCounts[o.label] = o.label === doomOpt ? 0 : Math.max(1, Number(o.stock) || 2);
        }
        state.inventoryPayload = {
          products: {
            [stockByOptProd.id]: { tracked: true, available: 2, options: optionCounts }
          }
        };
      } else {
        state.inventoryPayload = {
          products: {
            [fallbackProd.id]: { tracked: true, available: 0 }
          }
        };
      }

      await page.evaluate(() => {
        try {
          localStorage.removeItem("yl_live_stock");
        } catch {
          /* ignore */
        }
        if (typeof window.YL_REFRESH_STOCK === "function") {
          window.YL_REFRESH_STOCK();
        }
      });

      await page.waitForFunction(
        ({ prodId, label, byOption }) => {
          const card = document.querySelector(
            `#recently-viewed-section .recently-viewed-card[data-id="${prodId}"]`
          );
          if (!card) return false;
          if (byOption) {
            const r = card.querySelector(
              `.variant-pill-group input[type="radio"][value="${label.replace(/"/g, '\\"')}"]`
            );
            return !!(r && r.disabled);
          }
          return !!card.querySelector(".yl-notify-toggle");
        },
        { timeout: 10000 },
        { prodId: fallbackProd.id, label: doomOpt, byOption: !!stockByOptProd }
      );
      await sleep(100);

      const fallbackFocus = await page.evaluate(
        ({ prodId, label }) => {
          const card = document.querySelector(
            `#recently-viewed-section .recently-viewed-card[data-id="${prodId}"]`
          );
          const active = document.activeElement;
          return {
            activeInCard: !!(card && active && card.contains(active)),
            activeDisabled: !!(active && active.disabled),
            activeAriaDisabled: active ? active.getAttribute("aria-disabled") : null,
            activeTag: active ? active.tagName : "",
            activeVal: active ? active.value || "" : "",
            doomedVal: label
          };
        },
        { prodId: fallbackProd.id, label: doomOpt }
      );

      check(
        "2h: disabled-radio fallback moves focus to a non-disabled control inside the card",
        fallbackFocus.activeInCard &&
          !fallbackFocus.activeDisabled &&
          fallbackFocus.activeAriaDisabled !== "true" &&
          fallbackFocus.activeVal !== doomOpt,
        JSON.stringify(fallbackFocus)
      );

      await ctx.close();
    }

    // -------------------------------------------------------------------------
    // 3. Spanish localization & live yl-language-changed switching (all 7
    //    categories + fallback View -> Ver link)
    // -------------------------------------------------------------------------
    console.log("\n[3] Spanish localization & live language switching on shop.html");
    {
      const categories = ["apparel", "salves", "body", "soaks", "potions", "ritual", "gift-cards"];
      const seedAllCats = [];
      for (const cat of categories) {
        const match = catalogInfo.find((p) => p.category === cat);
        if (match) {
          seedAllCats.push({
            id: match.id,
            name: match.name,
            price: match.price,
            image: match.image,
            category: cat,
            timestamp: Date.now() - seedAllCats.length * 1000
          });
        } else {
          seedAllCats.push({
            id: `synthetic-${cat}`,
            name: `Synthetic ${cat}`,
            price: 15,
            image: "assets/img/logo.png",
            category: cat,
            timestamp: Date.now() - seedAllCats.length * 1000
          });
        }
      }
      // 8th slot: missing-catalog product to exercise the fallback View / Ver link
      seedAllCats.push({
        id: "retired-fallback-item",
        name: "Retired Fallback Item",
        price: 14,
        image: "assets/img/logo.png",
        category: "salves",
        timestamp: Date.now() - 9000
      });

      const { ctx, page } = await openMobilePage(browser, base, {
        seedRecentlyViewed: seedAllCats
      });
      await page.goto(base + "/shop.html", { waitUntil: "networkidle0" });
      await page.waitForFunction(
        () =>
          document.querySelectorAll("#recently-viewed-section .recently-viewed-card").length === 8,
        { timeout: 10000 }
      );

      const enLabels = await page.evaluate(() => {
        const cats = Array.from(
          document.querySelectorAll("#recently-viewed-section .recently-viewed-cat")
        ).map((el) => el.textContent.trim());
        const fallbackBtn = document.querySelector(
          '#recently-viewed-section .recently-viewed-card[data-id="retired-fallback-item"] .recently-viewed-btn'
        );
        return {
          cats,
          fallbackText: fallbackBtn ? fallbackBtn.textContent.trim() : ""
        };
      });

      check(
        "3a: English render shows English fallback View link",
        enLabels.fallbackText === "View",
        enLabels.fallbackText
      );

      await switchLang(page, "es");

      const esLabels = await page.evaluate(() => {
        const cats = Array.from(
          document.querySelectorAll("#recently-viewed-section .recently-viewed-cat")
        ).map((el) => el.textContent.trim());
        const fallbackBtn = document.querySelector(
          '#recently-viewed-section .recently-viewed-card[data-id="retired-fallback-item"] .recently-viewed-btn'
        );
        return {
          cats,
          fallbackText: fallbackBtn ? fallbackBtn.textContent.trim() : ""
        };
      });

      const expectedEsCats = [
        "Ropa",
        "Ungüentos y bálsamos",
        "Cuerpo y piel",
        "Baños de inmersión",
        "Pociones y hechizos",
        "Ritual y hogar",
        "Tarjetas de regalo"
      ];
      const missingEs = expectedEsCats.filter((label) => !esLabels.cats.includes(label));
      check(
        "3b: switching to Spanish immediately updates all 7 category labels",
        missingEs.length === 0,
        missingEs.length
          ? `missing=${JSON.stringify(missingEs)} got=${JSON.stringify(esLabels.cats)}`
          : ""
      );
      check(
        "3c: switching to Spanish immediately updates fallback link to Ver",
        esLabels.fallbackText === "Ver",
        esLabels.fallbackText
      );

      if (CAPTURE) {
        await page.evaluate(() => {
          document
            .getElementById("recently-viewed-section")
            ?.scrollIntoView({ behavior: "instant" });
        });
        await sleep(150);
        await page.screenshot({ path: "/tmp/recently-viewed-shop-mobile-es.png" });
      }

      // Switch back to English and verify immediate restoration
      await switchLang(page, "en");
      const restoredEn = await page.evaluate(() => {
        const cats = Array.from(
          document.querySelectorAll("#recently-viewed-section .recently-viewed-cat")
        ).map((el) => el.textContent.trim());
        const fallbackBtn = document.querySelector(
          '#recently-viewed-section .recently-viewed-card[data-id="retired-fallback-item"] .recently-viewed-btn'
        );
        return {
          cats,
          fallbackText: fallbackBtn ? fallbackBtn.textContent.trim() : ""
        };
      });
      check(
        "3d: switching back to English restores Apparel and View",
        restoredEn.cats.includes("Apparel") && restoredEn.fallbackText === "View",
        JSON.stringify(restoredEn)
      );

      await ctx.close();
    }

    // -------------------------------------------------------------------------
    // 4. Product detail page (PDP): lazy script/CSS, visibility, self-exclusion,
    //    mobile viewport overflow check
    // -------------------------------------------------------------------------
    console.log("\n[4] Product detail page: lazy loading, PDP self-exclusion & mobile layout");
    {
      const pdpCandidates = catalogInfo.filter(
        (p) => p && p.id && fs.existsSync(path.join(ROOT, "products", `${p.id}.html`))
      );
      check("4a: found >= 3 generated product pages on disk", pdpCandidates.length >= 3);

      const currentPdp = pdpCandidates[0];
      const other1 = pdpCandidates[1];
      const other2 = pdpCandidates[2];

      const { ctx, page } = await openMobilePage(browser, base, {
        seedRecentlyViewed: [
          {
            id: other1.id,
            name: other1.name,
            price: other1.price,
            image: other1.image,
            category: other1.category,
            timestamp: Date.now() - 2000
          },
          {
            id: other2.id,
            name: other2.name,
            price: other2.price,
            image: other2.image,
            category: other2.category,
            timestamp: Date.now() - 3000
          }
        ]
      });

      await page.goto(`${base}/products/${currentPdp.id}.html`, { waitUntil: "networkidle0" });
      await page.waitForFunction(
        () => {
          const sec = document.getElementById("pdpRecentlyViewedSection");
          const css = document.querySelector(
            'link[rel="stylesheet"][href="/assets/css/recently-viewed.css"]'
          );
          return !!(
            sec &&
            !sec.hidden &&
            css &&
            sec.querySelectorAll(".recently-viewed-card").length >= 2
          );
        },
        { timeout: 10000 }
      );
      await sleep(150);

      const pdpState = await page.evaluate((currentId) => {
        const scriptEl = document.querySelector("script[data-yl-browsing-extras]");
        const cssEl = document.querySelector(
          'link[rel="stylesheet"][href="/assets/css/recently-viewed.css"]'
        );
        const sec = document.getElementById("pdpRecentlyViewedSection");
        const renderedIds = Array.from(sec.querySelectorAll(".recently-viewed-card[data-id]")).map(
          (el) => el.getAttribute("data-id")
        );
        let storedIds;
        try {
          storedIds = JSON.parse(localStorage.getItem("yl-recently-viewed") || "[]").map(
            (x) => x.id
          );
        } catch {
          storedIds = [];
        }
        return {
          scriptSrc: scriptEl ? scriptEl.getAttribute("src") : "",
          cssLoaded: !!(cssEl && (cssEl.dataset.ylLoaded === "true" || cssEl.sheet)),
          sectionVisible: !sec.hidden && getComputedStyle(sec).display !== "none",
          renderedIds,
          storedIds,
          currentExcluded: !renderedIds.includes(currentId),
          currentRecorded: storedIds[0] === currentId,
          docScrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth
        };
      }, currentPdp.id);

      check(
        "4b: PDP lazy-injects /assets/js/browsing-extras.js?v=2.0",
        pdpState.scriptSrc === "/assets/js/browsing-extras.js?v=2.0",
        pdpState.scriptSrc
      );
      check("4c: PDP lazy-loads /assets/css/recently-viewed.css", pdpState.cssLoaded);
      check("4d: #pdpRecentlyViewedSection is visible", pdpState.sectionVisible);
      check(
        "4e: PDP records current product in localStorage but excludes it from carousel",
        pdpState.currentRecorded &&
          pdpState.currentExcluded &&
          pdpState.renderedIds.includes(other1.id) &&
          pdpState.renderedIds.includes(other2.id),
        JSON.stringify(pdpState)
      );
      check(
        "4f: zero horizontal page overflow on PDP mobile viewport (390px)",
        pdpState.docScrollWidth <= pdpState.innerWidth,
        `scrollWidth=${pdpState.docScrollWidth}, innerWidth=${pdpState.innerWidth}`
      );

      if (CAPTURE) {
        await page.evaluate(() => {
          document
            .getElementById("pdpRecentlyViewedSection")
            ?.scrollIntoView({ behavior: "instant" });
        });
        await sleep(150);
        await page.screenshot({ path: "/tmp/recently-viewed-pdp-mobile.png" });
      }

      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\nrecently-viewed.browser.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed || process.exitCode ? 1 : 0);
})();
