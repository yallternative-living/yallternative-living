#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Browser layout regression checks for portrait tablet (768x1024),
 * mobile (390x844), and desktop (1280x800) filter bars on /reviews.html and
 * /shop.html, plus static verification that reviews.css, shop.css, orders.css,
 * and styles.css contain zero exact-pixel min-width/max-width collisions.
 *
 * Run: node scripts/tablet-filter-layout.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
const { startStaticServer } = require("./serve.js");
const {
  playwrightMobileContextOptions,
  measureHorizontalOverflow
} = require("./lib/mobile-viewport.js");
const {
  playwrightLocalOnlyContextOptions,
  enableLocalOnlyRequestInterception
} = require("./lib/browser-readiness.js");

const ROOT = path.resolve(__dirname, "..");

const TARGET_CSS_FILES = [
  "assets/css/reviews.css",
  "assets/css/shop.css",
  "assets/css/orders.css",
  "assets/css/styles.css"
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

function checkBreakpointCollisions() {
  console.log("\n[1/5] Static CSS breakpoint collision check");
  for (const rel of TARGET_CSS_FILES) {
    const css = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const mins = new Set();
    const maxs = new Set();
    for (const m of css.matchAll(/min-width:\s*(\d+)px/g)) {
      mins.add(Number(m[1]));
    }
    for (const m of css.matchAll(/max-width:\s*(\d+)px/g)) {
      maxs.add(Number(m[1]));
    }
    const collisions = [...mins].filter((px) => maxs.has(px));
    check(
      `${rel}: zero exact-pixel min-width/max-width collisions`,
      collisions.length === 0,
      collisions.length ? `colliding px: ${collisions.join(", ")}` : ""
    );
  }
}

async function run() {
  checkBreakpointCollisions();

  const server = await startStaticServer({ root: ROOT });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const launchOpts = {
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu"]
  };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }

  const browser = wrapBrowserWithErrorCollector(await chromium.launch(launchOpts));
  try {
    // 2. Portrait tablet (768x1024) on /reviews.html and /shop.html
    console.log("\n[2/5] Portrait tablet (768x1024) filter layouts");
    const tabletCtx = await browser.newContext(
      playwrightLocalOnlyContextOptions({
        viewport: { width: 768, height: 1024 }
      })
    );
    const tabletPage = await tabletCtx.newPage();
    await enableLocalOnlyRequestInterception(tabletPage);

    await tabletPage.goto(`${baseUrl}/reviews.html`, { waitUntil: "networkidle" });
    const reviewsOverflow = await measureHorizontalOverflow(tabletPage);
    check(
      "reviews.html @ 768x1024: zero horizontal overflow",
      !reviewsOverflow.hasOverflow,
      `overflow=${reviewsOverflow.overflowPx}px`
    );

    const reviewsLayout = await tabletPage.evaluate(() => {
      const box = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
      };
      return {
        container: box(".reviews-filter-container"),
        search: box(".reviews-search-field"),
        selectGroup: box(".reviews-select-group"),
        productSelect: box("#reviewProductFilter"),
        sortSelect: box("#reviewSortSelect"),
        writeLink: box(".reviews-write-link")
      };
    });

    check(
      "reviews.html @ 768x1024: .reviews-filter-container height < 140px",
      reviewsLayout.container && reviewsLayout.container.h < 140,
      `h=${Math.round(reviewsLayout.container ? reviewsLayout.container.h : 0)}px`
    );
    check(
      "reviews.html @ 768x1024: .reviews-select-group does not stretch to 100% width",
      reviewsLayout.selectGroup &&
        reviewsLayout.container &&
        reviewsLayout.selectGroup.w < reviewsLayout.container.w - 40,
      `selectGroup=${Math.round(reviewsLayout.selectGroup.w)}px, container=${Math.round(reviewsLayout.container.w)}px`
    );
    check(
      "reviews.html @ 768x1024: product and sort selects share a horizontal row",
      reviewsLayout.productSelect &&
        reviewsLayout.sortSelect &&
        Math.abs(reviewsLayout.productSelect.y - reviewsLayout.sortSelect.y) <= 4,
      `productY=${Math.round(reviewsLayout.productSelect.y)}, sortY=${Math.round(reviewsLayout.sortSelect.y)}`
    );
    check(
      "reviews.html @ 768x1024: .reviews-search-field stays >= 240px wide",
      reviewsLayout.search && reviewsLayout.search.w >= 240,
      `searchW=${Math.round(reviewsLayout.search ? reviewsLayout.search.w : 0)}px`
    );
    check(
      "reviews.html @ 768x1024: select group and write link wrap cleanly onto row 2",
      reviewsLayout.search &&
        reviewsLayout.selectGroup &&
        reviewsLayout.writeLink &&
        reviewsLayout.selectGroup.y >= reviewsLayout.search.bottom - 2 &&
        Math.abs(reviewsLayout.selectGroup.y - reviewsLayout.writeLink.y) <= 10,
      `searchBottom=${Math.round(reviewsLayout.search.bottom)}, selectGroupY=${Math.round(reviewsLayout.selectGroup.y)}, writeLinkY=${Math.round(reviewsLayout.writeLink.y)}`
    );

    // Verify search field stays >= 240px with zero overflow across tablet widths in EN and ES
    const tabletWidths = [768, 820, 900, 960];
    for (const locale of [
      { code: "en", query: "" },
      { code: "es", query: "?lang=es" }
    ]) {
      const localeCtx = await browser.newContext(
        playwrightLocalOnlyContextOptions({
          viewport: { width: tabletWidths[0], height: 1024 }
        })
      );
      const localePage = await localeCtx.newPage();
      await enableLocalOnlyRequestInterception(localePage);
      for (const width of tabletWidths) {
        await localePage.setViewportSize({ width, height: 1024 });
        await localePage.goto(`${baseUrl}/reviews.html${locale.query}`, {
          waitUntil: "networkidle"
        });
        const overflow = await measureHorizontalOverflow(localePage);
        const searchBox = await localePage.evaluate(() => {
          const el = document.querySelector(".reviews-search-field");
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { w: r.width, h: r.height };
        });
        check(
          `reviews.html @ ${width}x1024 (${locale.code.toUpperCase()}): zero horizontal overflow`,
          !overflow.hasOverflow,
          `overflow=${overflow.overflowPx}px`
        );
        check(
          `reviews.html @ ${width}x1024 (${locale.code.toUpperCase()}): .reviews-search-field width >= 240px`,
          searchBox && searchBox.w >= 240,
          `searchW=${Math.round(searchBox ? searchBox.w : 0)}px`
        );
      }
      await localeCtx.close();
    }

    await tabletPage.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle" });
    await tabletPage.waitForSelector("#shopGrid > .card[data-id]", { timeout: 15000 });
    const shopOverflow = await measureHorizontalOverflow(tabletPage);
    check(
      "shop.html @ 768x1024: zero horizontal overflow",
      !shopOverflow.hasOverflow,
      `overflow=${shopOverflow.overflowPx}px`
    );

    const shopLayout = await tabletPage.evaluate(() => {
      const box = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
      };
      return {
        controls: box(".shop-controls"),
        search: box(".shop-controls .shop-search"),
        actions: box(".shop-controls-actions"),
        filterBtn: box("#shopFilterOpenBtn"),
        sortSelect: box("#sortSelect")
      };
    });

    const shopSameRow =
      shopLayout.search &&
      shopLayout.actions &&
      Math.abs(shopLayout.search.y - shopLayout.actions.y) <= 8;
    const shopLeftAlignedWrap =
      shopLayout.controls &&
      shopLayout.actions &&
      Math.abs(shopLayout.actions.x - shopLayout.controls.x) <= 2;

    check(
      "shop.html @ 768x1024: .shop-controls-actions shares row with search (not orphan right-aligned)",
      shopSameRow || shopLeftAlignedWrap,
      `search=(x:${Math.round(shopLayout.search.x)},y:${Math.round(shopLayout.search.y)}), actions=(x:${Math.round(shopLayout.actions.x)},y:${Math.round(shopLayout.actions.y)})`
    );
    check(
      "shop.html @ 768x1024: .shop-controls height stays compact (< 140px)",
      shopLayout.controls && shopLayout.controls.h < 140,
      `h=${Math.round(shopLayout.controls ? shopLayout.controls.h : 0)}px`
    );
    check(
      "shop.html @ 768x1024: Filter button and Sort select preserve >= 44px touch target",
      shopLayout.filterBtn &&
        shopLayout.filterBtn.h >= 44 &&
        shopLayout.sortSelect &&
        shopLayout.sortSelect.h >= 44,
      `filterBtn=${Math.round(shopLayout.filterBtn.h)}px, sortSelect=${Math.round(shopLayout.sortSelect.h)}px`
    );

    await tabletCtx.close();

    // 3. Touch portrait tablet (768x1024 with coarse pointer)
    console.log("\n[3/5] Touch portrait tablet (768x1024, coarse pointer)");
    const touchTabletCtx = await browser.newContext(
      playwrightLocalOnlyContextOptions({
        viewport: { width: 768, height: 1024 },
        isMobile: true,
        hasTouch: true
      })
    );
    const touchTabletPage = await touchTabletCtx.newPage();
    await enableLocalOnlyRequestInterception(touchTabletPage);
    await touchTabletPage.goto(`${baseUrl}/reviews.html`, { waitUntil: "networkidle" });
    const touchReviews = await touchTabletPage.evaluate(() => {
      const select = document.querySelector("#reviewProductFilter");
      const group = document.querySelector(".reviews-select-group");
      const container = document.querySelector(".reviews-filter-container");
      return {
        selectH: select ? select.getBoundingClientRect().height : 0,
        groupW: group ? group.getBoundingClientRect().width : 0,
        containerW: container ? container.getBoundingClientRect().width : 0
      };
    });
    check(
      "reviews.html @ 768x1024 (touch): .reviews-select retains >= 44px tap target",
      touchReviews.selectH >= 44,
      `h=${Math.round(touchReviews.selectH)}px`
    );
    check(
      "reviews.html @ 768x1024 (touch): .reviews-select-group stays compact (< 100% container)",
      touchReviews.groupW < touchReviews.containerW - 40,
      `groupW=${Math.round(touchReviews.groupW)}px, containerW=${Math.round(touchReviews.containerW)}px`
    );
    await touchTabletCtx.close();

    // 4. Mobile regression check (390x844)
    console.log("\n[4/5] Mobile (390x844) layout preservation");
    const mobileCtx = await browser.newContext(
      playwrightLocalOnlyContextOptions(playwrightMobileContextOptions("iphone"))
    );
    const mobilePage = await mobileCtx.newPage();
    await enableLocalOnlyRequestInterception(mobilePage);

    await mobilePage.goto(`${baseUrl}/reviews.html`, { waitUntil: "networkidle" });
    const mobileReviewsOverflow = await measureHorizontalOverflow(mobilePage);
    check(
      "reviews.html @ 390x844: zero horizontal overflow",
      !mobileReviewsOverflow.hasOverflow,
      `overflow=${mobileReviewsOverflow.overflowPx}px`
    );
    const mobileReviews = await mobilePage.evaluate(() => {
      const select = document.querySelector("#reviewProductFilter");
      const group = document.querySelector(".reviews-select-group");
      const search = document.querySelector(".reviews-search-field");
      return {
        selectH: select ? select.getBoundingClientRect().height : 0,
        selectW: select ? select.getBoundingClientRect().width : 0,
        groupW: group ? group.getBoundingClientRect().width : 0,
        searchH: search ? search.getBoundingClientRect().height : 0,
        searchW: search ? search.getBoundingClientRect().width : 0
      };
    });
    check(
      "reviews.html @ 390x844: .reviews-select fills mobile width with >= 44px height",
      mobileReviews.selectH >= 44 && Math.abs(mobileReviews.selectW - mobileReviews.groupW) <= 4,
      `h=${Math.round(mobileReviews.selectH)}px, w=${Math.round(mobileReviews.selectW)}/${Math.round(mobileReviews.groupW)}px`
    );
    check(
      "reviews.html @ 390x844: .reviews-search-field stays full width without vertical flex bloat",
      mobileReviews.searchH >= 44 &&
        mobileReviews.searchH < 80 &&
        Math.abs(mobileReviews.searchW - mobileReviews.groupW) <= 4,
      `h=${Math.round(mobileReviews.searchH)}px, w=${Math.round(mobileReviews.searchW)}/${Math.round(mobileReviews.groupW)}px`
    );

    await mobilePage.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle" });
    await mobilePage.waitForSelector("#shopGrid > .card[data-id]", { timeout: 15000 });
    const mobileShopOverflow = await measureHorizontalOverflow(mobilePage);
    check(
      "shop.html @ 390x844: zero horizontal overflow",
      !mobileShopOverflow.hasOverflow,
      `overflow=${mobileShopOverflow.overflowPx}px`
    );
    const mobileAddBtnH = await mobilePage.evaluate(() => {
      const btn = document.querySelector("#shopGrid .card .yl-add-item");
      return btn ? btn.getBoundingClientRect().height : 0;
    });
    check(
      "shop.html @ 390x844: .card .yl-add-item retains >= 44px touch target",
      mobileAddBtnH >= 44,
      `h=${Math.round(mobileAddBtnH)}px`
    );
    await mobileCtx.close();

    // 5. Desktop regression check (1280x800)
    console.log("\n[5/5] Desktop (1280x800) layout preservation");
    const desktopCtx = await browser.newContext(
      playwrightLocalOnlyContextOptions({
        viewport: { width: 1280, height: 800 }
      })
    );
    const desktopPage = await desktopCtx.newPage();
    await enableLocalOnlyRequestInterception(desktopPage);

    await desktopPage.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle" });
    await desktopPage.waitForSelector("#shopGrid > .card[data-id]", { timeout: 15000 });
    const desktopShop = await desktopPage.evaluate(() => {
      const controls = document.querySelector(".shop-controls").getBoundingClientRect();
      const search = document.querySelector(".shop-controls .shop-search").getBoundingClientRect();
      const actions = document.querySelector(".shop-controls-actions").getBoundingClientRect();
      return {
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
        sameRow: Math.abs(search.y - actions.y) <= 8,
        rightAligned: Math.abs(actions.right - controls.right) <= 2
      };
    });
    check(
      "shop.html @ 1280x800: search and actions stay on one row, right-aligned, zero overflow",
      desktopShop.overflowX <= 0 && desktopShop.sameRow && desktopShop.rightAligned,
      JSON.stringify(desktopShop)
    );
    await desktopCtx.close();
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
