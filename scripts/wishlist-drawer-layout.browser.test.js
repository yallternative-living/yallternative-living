/**
 * @fileoverview Browser layout regression suite for `#wishDrawer` compact
 * mobile portrait (360x640) and short-viewport landscape (640x360) chrome,
 * plus desktop (1200x800) non-regression.
 *
 * Run: node scripts/wishlist-drawer-layout.browser.test.js
 */

"use strict";

const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { applyPuppeteerMobileViewport } = require("./lib/mobile-viewport.js");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");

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

async function openWishlistPage(browser, base, viewport, itemCount, opts = {}) {
  const compareCount = Number(opts.compareCount) || 0;
  const page = await browser.newPage();
  let width;
  let height;
  if (typeof viewport === "string") {
    const vp = await applyPuppeteerMobileViewport(page, viewport);
    width = vp.width;
    height = vp.height;
  } else {
    width = viewport.width;
    height = viewport.height;
    await page.setViewport({
      width,
      height,
      deviceScaleFactor: 1,
      isMobile: false,
      hasTouch: false
    });
  }
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url.endsWith("/sw.js")) {
      req.abort("blockedbyclient").catch(() => {});
      return;
    }
    if (url.startsWith(base + "/api/")) {
      req
        .respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ stock: {} })
        })
        .catch(() => {});
      return;
    }
    const local = url.startsWith(base) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });

  await page.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
  await page.waitForFunction(
    () =>
      window.YL_PRODUCTS &&
      Array.isArray(window.YL_PRODUCTS.products) &&
      window.YL_PRODUCTS.products.length > 0 &&
      !!document.getElementById("wishToggle"),
    { timeout: 15000 }
  );

  // Seed in-stock products dynamically from the live catalog so CMS edits never break this suite.
  const seeded = await page.evaluate(
    (count, cmpCount) => {
      const products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      const eligible = products.filter(
        (p) =>
          p &&
          p.id &&
          !p.comingSoon &&
          p.inStock !== false &&
          p.id !== "yallternative-gift-card" &&
          typeof p.price === "number" &&
          p.price > 0
      );
      const chosen = eligible.slice(0, count).map((p) => p.id);
      const compareChosen = eligible.slice(0, cmpCount).map((p) => p.id);
      localStorage.clear();
      sessionStorage.clear();
      if (chosen.length) {
        localStorage.setItem("yl-wishlist", JSON.stringify(chosen));
      }
      if (compareChosen.length) {
        sessionStorage.setItem("yl-compare", JSON.stringify(compareChosen));
      }
      return { wishlist: chosen.length, compare: compareChosen.length };
    },
    itemCount,
    compareCount
  );

  if (itemCount > 0) {
    check(
      `${width}x${height}: seeded ${itemCount} eligible products into wishlist`,
      seeded.wishlist === itemCount,
      `seeded=${seeded.wishlist}`
    );
  }
  if (compareCount > 0) {
    check(
      `${width}x${height}: seeded ${compareCount} eligible products into compare tray`,
      seeded.compare === compareCount,
      `seeded=${seeded.compare}`
    );
  }

  // Reload so main.js hydrates wishCache from localStorage, then open #wishDrawer.
  await page.reload({ waitUntil: "networkidle2", timeout: 45000 });
  if (compareCount > 0) {
    await page.waitForFunction(
      () => {
        const bar = document.querySelector(".yl-compare-bar");
        return !!bar && !bar.hidden && getComputedStyle(bar).visibility === "visible";
      },
      { timeout: 10000 }
    );
  }
  await page.waitForSelector("#wishToggle", { visible: true, timeout: 10000 });
  await page.click("#wishToggle");
  await page.waitForFunction(
    () => {
      const drawer = document.getElementById("wishDrawer");
      return !!drawer && drawer.classList.contains("open");
    },
    { timeout: 10000 }
  );
  // Wait for 0.3s slide-in transition to settle.
  await new Promise((r) => setTimeout(r, 450));
  return page;
}

async function measureWishlist(page) {
  return page.evaluate(() => {
    const drawer = document.getElementById("wishDrawer");
    const head = drawer && drawer.querySelector(".wish-drawer-head");
    const body = drawer && drawer.querySelector(".wish-drawer-body");
    const foot = drawer && drawer.querySelector(".wish-drawer-foot");
    const closeBtn = document.getElementById("wishClose");
    const addAllBtn = document.getElementById("wishAddAllBtn");
    const cartBtn = foot && foot.querySelector("[data-yl-cart-open]");
    const shareBtn = document.getElementById("wishShareBtn");
    const note = foot && foot.querySelector('p[data-i18n="wish.storageNote"]');
    const items = body ? Array.from(body.querySelectorAll(".wish-item")) : [];

    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        top: Math.round(r.top * 10) / 10,
        bottom: Math.round(r.bottom * 10) / 10,
        left: Math.round(r.left * 10) / 10,
        right: Math.round(r.right * 10) / 10,
        w: Math.round(r.width * 10) / 10,
        h: Math.round(r.height * 10) / 10
      };
    };

    return {
      vw: innerWidth,
      vh: innerHeight,
      drawer: rect(drawer),
      drawerOverflowX: drawer ? drawer.scrollWidth - drawer.clientWidth : 0,
      head: rect(head),
      body: rect(body),
      foot: rect(foot),
      footHidden: foot ? foot.hidden : null,
      closeBtn: rect(closeBtn),
      addAllBtn: rect(addAllBtn),
      cartBtn: rect(cartBtn),
      shareBtn: rect(shareBtn),
      note: rect(note),
      noteDisplay: note ? getComputedStyle(note).display : null,
      items: items.map((el) => rect(el))
    };
  });
}

async function measureCompareBar(page) {
  return page.evaluate(() => {
    const bar = document.querySelector(".yl-compare-bar");
    if (!bar) return null;
    const cs = getComputedStyle(bar);
    return {
      hidden: bar.hidden,
      visibility: cs.visibility,
      opacity: cs.opacity,
      pointerEvents: cs.pointerEvents
    };
  });
}

async function checkCompareTrayHiddenAndRestored(page, tag) {
  const whileOpen = await measureCompareBar(page);
  check(
    `${tag}: .yl-compare-bar is hidden while #wishDrawer.open is active`,
    !!(
      whileOpen &&
      !whileOpen.hidden &&
      whileOpen.visibility === "hidden" &&
      whileOpen.opacity === "0" &&
      whileOpen.pointerEvents === "none"
    ),
    JSON.stringify(whileOpen)
  );

  await page.click("#wishClose");
  await page.waitForFunction(
    () => {
      const drawer = document.getElementById("wishDrawer");
      return !drawer || !drawer.classList.contains("open");
    },
    { timeout: 10000 }
  );
  await new Promise((r) => setTimeout(r, 350));

  const afterClose = await measureCompareBar(page);
  check(
    `${tag}: .yl-compare-bar restores visibility after #wishDrawer closes`,
    !!(
      afterClose &&
      !afterClose.hidden &&
      afterClose.visibility === "visible" &&
      afterClose.opacity === "1" &&
      afterClose.pointerEvents !== "none"
    ),
    JSON.stringify(afterClose)
  );
}

async function run() {
  const server = await listenLoopback(createStaticServer(ROOT), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await launchBrowser();

    // 1. Landscape short viewport: 640x360
    {
      const tag = "640x360";
      const page = await openWishlistPage(browser, base, "motoG5Landscape", 3, {
        compareCount: 2
      });
      const m = await measureWishlist(page);
      check(
        `${tag}: drawer, header, body, footer and 3 saved items all exist`,
        !!(m.drawer && m.head && m.body && m.foot && m.items.length === 3),
        JSON.stringify({ items: m.items.length, head: m.head, body: m.body, foot: m.foot })
      );
      check(
        `${tag}: .wish-drawer-body has at least 180px visible scrollable height (${m.body.h}px)`,
        m.body.h >= 180
      );
      check(
        `${tag}: at least one complete saved item is visible without clipping behind footer (item1 bottom ${m.items[0].bottom} <= body bottom ${m.body.bottom})`,
        m.items[0].top >= m.body.top - 1 && m.items[0].bottom <= m.body.bottom + 1
      );
      check(
        `${tag}: footer collapses into a single-row action bar`,
        Math.abs(m.addAllBtn.top - m.cartBtn.top) <= 2 &&
          Math.abs(m.cartBtn.top - m.shareBtn.top) <= 2,
        JSON.stringify({ addAll: m.addAllBtn, cart: m.cartBtn, share: m.shareBtn })
      );
      check(
        `${tag}: storage disclaimer is hidden out of the fixed footer`,
        m.noteDisplay === "none" && m.note.h === 0,
        JSON.stringify({ noteDisplay: m.noteDisplay, note: m.note })
      );
      check(
        `${tag}: close button and all footer actions meet 44x44px touch target floor`,
        m.closeBtn.w >= 44 &&
          m.closeBtn.h >= 44 &&
          m.addAllBtn.w >= 44 &&
          m.addAllBtn.h >= 44 &&
          m.cartBtn.w >= 44 &&
          m.cartBtn.h >= 44 &&
          m.shareBtn.w >= 44 &&
          m.shareBtn.h >= 44,
        JSON.stringify({
          close: m.closeBtn,
          addAll: m.addAllBtn,
          cart: m.cartBtn,
          share: m.shareBtn
        })
      );
      check(
        `${tag}: zero horizontal overflow inside #wishDrawer (overflow=${m.drawerOverflowX}px)`,
        m.drawerOverflowX <= 1
      );
      await checkCompareTrayHiddenAndRestored(page, tag);
      await page.close();
    }

    // 2. Compact portrait phone: 360x640
    {
      const tag = "360x640";
      const page = await openWishlistPage(browser, base, "motoG5", 3, { compareCount: 2 });
      const m = await measureWishlist(page);
      const chromeH = m.head.h + m.foot.h;
      const chromeRatio = chromeH / m.vh;
      check(
        `${tag}: drawer, header, body, footer and 3 saved items all exist`,
        !!(m.drawer && m.head && m.body && m.foot && m.items.length === 3)
      );
      check(
        `${tag}: header + footer consumes <= 42% of viewport height (${chromeH}px / ${m.vh}px = ${(chromeRatio * 100).toFixed(1)}%)`,
        chromeRatio <= 0.42
      );
      check(
        `${tag}: View Cart & Checkout and Share Wishlist sit side by side beneath Add All to Cart`,
        m.cartBtn.top >= m.addAllBtn.bottom - 1 &&
          Math.abs(m.cartBtn.top - m.shareBtn.top) <= 2 &&
          m.shareBtn.left >= m.cartBtn.right - 1,
        JSON.stringify({ addAll: m.addAllBtn, cart: m.cartBtn, share: m.shareBtn })
      );
      check(
        `${tag}: at least two saved items are clearly visible without clipping behind footer (item2 bottom ${m.items[1].bottom} <= body bottom ${m.body.bottom})`,
        m.items.length >= 2 &&
          m.items[0].top >= m.body.top - 1 &&
          m.items[1].bottom <= m.body.bottom + 1,
        JSON.stringify({ body: m.body, item1: m.items[0], item2: m.items[1] })
      );
      check(
        `${tag}: close button and all footer actions meet 44x44px touch target floor`,
        m.closeBtn.w >= 44 &&
          m.closeBtn.h >= 44 &&
          m.addAllBtn.w >= 44 &&
          m.addAllBtn.h >= 44 &&
          m.cartBtn.w >= 44 &&
          m.cartBtn.h >= 44 &&
          m.shareBtn.w >= 44 &&
          m.shareBtn.h >= 44,
        JSON.stringify({
          close: m.closeBtn,
          addAll: m.addAllBtn,
          cart: m.cartBtn,
          share: m.shareBtn
        })
      );
      check(
        `${tag}: zero horizontal overflow inside #wishDrawer (overflow=${m.drawerOverflowX}px)`,
        m.drawerOverflowX <= 1
      );
      await checkCompareTrayHiddenAndRestored(page, tag);
      await page.close();
    }

    // 3. Empty wishlist keeps .wish-drawer-foot hidden on mobile
    {
      const tag = "360x640 empty";
      const page = await openWishlistPage(browser, base, "motoG5", 0);
      const m = await measureWishlist(page);
      check(
        `${tag}: empty wishlist keeps .wish-drawer-foot hidden`,
        m.footHidden === true && m.foot.h === 0,
        JSON.stringify({ footHidden: m.footHidden, foot: m.foot })
      );
      await page.close();
    }

    // 4. Desktop 1200x800 layout preserved (stacked footer buttons + visible storage note)
    {
      const tag = "1200x800 desktop";
      const page = await openWishlistPage(browser, base, { width: 1200, height: 800 }, 3);
      const m = await measureWishlist(page);
      check(
        `${tag}: desktop footer keeps stacked buttons and visible storage disclaimer`,
        m.cartBtn.top >= m.addAllBtn.bottom - 1 &&
          m.shareBtn.top >= m.cartBtn.bottom - 1 &&
          m.noteDisplay !== "none" &&
          m.note.h > 0,
        JSON.stringify({
          addAll: m.addAllBtn,
          cart: m.cartBtn,
          share: m.shareBtn,
          note: m.note
        })
      );
      await page.close();
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`wishlist-drawer-layout.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (passed === 0) {
    console.error("No assertions ran -- refusing to report a pass.");
    process.exit(1);
  }
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN wishlist-drawer-layout.browser.test.js:", err);
  process.exit(1);
});
