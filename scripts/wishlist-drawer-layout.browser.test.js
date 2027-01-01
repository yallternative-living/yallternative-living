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
  const lang = opts.lang || "";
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
      deviceScaleFactor: Number(viewport.deviceScaleFactor) || 1,
      isMobile: Boolean(viewport.isMobile),
      hasTouch: Boolean(viewport.hasTouch)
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
    (count, cmpCount, initialLang) => {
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
      if (initialLang) {
        localStorage.setItem("yl-lang", initialLang);
      }
      if (chosen.length) {
        localStorage.setItem("yl-wishlist", JSON.stringify(chosen));
      }
      if (compareChosen.length) {
        sessionStorage.setItem("yl-compare", JSON.stringify(compareChosen));
      }
      return { wishlist: chosen.length, compare: compareChosen.length };
    },
    itemCount,
    compareCount,
    lang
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
  if (lang === "es") {
    await page.waitForFunction(() => document.documentElement.getAttribute("lang") === "es", {
      timeout: 15000
    });
  }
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
    const title = head && head.querySelector("h3");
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
      title: rect(title),
      titleText: title ? title.textContent.trim() : "",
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

    // 5. Mobile .wish-remove removes items and updates #wishCount badge
    {
      const tag = "360x640 .wish-remove";
      const page = await openWishlistPage(browser, base, "motoG5", 2);
      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(String(err)));

      const initialState = await page.evaluate(() => ({
        items: document.querySelectorAll("#wishBody .wish-item").length,
        badge: (document.getElementById("wishCount")?.textContent || "").trim()
      }));
      check(
        `${tag}: starts with 2 saved items and badge "2"`,
        initialState.items === 2 && initialState.badge === "2",
        JSON.stringify(initialState)
      );

      await page.click("#wishBody .wish-remove");
      await page.waitForFunction(
        () => document.querySelectorAll("#wishBody .wish-item").length === 1,
        { timeout: 10000 }
      );
      const afterFirstRemove = await page.evaluate(() => ({
        items: document.querySelectorAll("#wishBody .wish-item").length,
        badge: (document.getElementById("wishCount")?.textContent || "").trim()
      }));
      check(
        `${tag}: clicking .wish-remove removes item and updates badge to "1"`,
        afterFirstRemove.items === 1 && afterFirstRemove.badge === "1",
        JSON.stringify(afterFirstRemove)
      );

      await page.click("#wishBody .wish-remove");
      await page.waitForFunction(
        () => document.querySelectorAll("#wishBody .wish-item").length === 0,
        { timeout: 10000 }
      );
      const afterSecondRemove = await page.evaluate(() => {
        const foot = document.querySelector("#wishDrawer .wish-drawer-foot");
        return {
          items: document.querySelectorAll("#wishBody .wish-item").length,
          badge: (document.getElementById("wishCount")?.textContent || "").trim(),
          footHidden: foot ? foot.hidden : null
        };
      });
      check(
        `${tag}: removing final item clears badge and hides footer`,
        afterSecondRemove.items === 0 &&
          afterSecondRemove.badge === "" &&
          afterSecondRemove.footHidden === true,
        JSON.stringify(afterSecondRemove)
      );
      check(`${tag}: zero page errors`, pageErrors.length === 0, JSON.stringify(pageErrors));
      await page.close();
    }

    // 6. Mobile #wishAddAllBtn closes wishlist drawer and adds valid product lines to cart
    {
      const tag = "360x640 #wishAddAllBtn";
      const page = await openWishlistPage(browser, base, "motoG5", 2);
      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(String(err)));

      await page.click("#wishAddAllBtn");
      await page.waitForFunction(
        () => {
          const wishDrawer = document.getElementById("wishDrawer");
          const cart =
            window.YLCart && typeof window.YLCart.items === "function" ? window.YLCart.items() : [];
          return (!wishDrawer || !wishDrawer.classList.contains("open")) && cart.length === 2;
        },
        { timeout: 10000 }
      );
      const handoff = await page.evaluate(() => {
        const wishDrawer = document.getElementById("wishDrawer");
        const cartDrawer = document.getElementById("yl-cart-drawer");
        const cart =
          window.YLCart && typeof window.YLCart.items === "function" ? window.YLCart.items() : [];
        return {
          wishOpen: !!(wishDrawer && wishDrawer.classList.contains("open")),
          cartOpen: !!(cartDrawer && cartDrawer.classList.contains("open")),
          cartLen: cart.length,
          allNumericPrices: cart.every(
            (line) => typeof line.price === "number" && isFinite(line.price) && line.price > 0
          ),
          noBundles: cart.every((line) => !String(line.id || "").startsWith("bundle-"))
        };
      });
      check(
        `${tag}: #wishAddAllBtn closes wishlist drawer and adds 2 valid priced product lines to cart`,
        !handoff.wishOpen && handoff.cartLen === 2 && handoff.allNumericPrices && handoff.noBundles,
        JSON.stringify(handoff)
      );
      check(`${tag}: zero page errors`, pageErrors.length === 0, JSON.stringify(pageErrors));
      await page.close();
    }

    // 7. Mobile shared ?wishlist= with bundle IDs (mixed, bundle-only, and percentage-only bundle)
    {
      const tag = "360x640 shared ?wishlist= bundles";
      const page = await browser.newPage();
      await applyPuppeteerMobileViewport(page, "motoG5");
      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(String(err)));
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

      // Discover a live eligible product and bundle dynamically from window.YL_PRODUCTS.
      await page.goto(base + "/shop.html", { waitUntil: "networkidle2", timeout: 45000 });
      await page.waitForFunction(
        () => window.YL_PRODUCTS && Array.isArray(window.YL_PRODUCTS.products),
        { timeout: 15000 }
      );
      const discovered = await page.evaluate(() => {
        localStorage.clear();
        sessionStorage.clear();
        const products = window.YL_PRODUCTS.products || [];
        const bundles = window.YL_PRODUCTS.bundles || [];
        const prod = products.find(
          (p) =>
            p &&
            p.id &&
            !p.comingSoon &&
            p.inStock !== false &&
            p.stock !== 0 &&
            p.id !== "yallternative-gift-card" &&
            typeof p.price === "number" &&
            p.price > 0
        );
        const bdl = bundles.find((b) => b && b.id);
        return {
          productId: prod ? prod.id : null,
          bundleId: bdl ? bdl.id : null
        };
      });
      check(
        `${tag}: discovered live eligible product and bundle from window.YL_PRODUCTS`,
        Boolean(discovered.productId && discovered.bundleId),
        JSON.stringify(discovered)
      );
      if (discovered.productId && discovered.bundleId) {
        // 7a. Mixed valid product + raw & prefixed bundle IDs.
        const mixedQuery = encodeURIComponent(
          `${discovered.productId},${discovered.bundleId},bundle-${discovered.bundleId}`
        );
        await page.goto(`${base}/shop.html?wishlist=${mixedQuery}`, {
          waitUntil: "networkidle2",
          timeout: 45000
        });
        await page.waitForFunction(
          () => {
            const drawer = document.getElementById("wishDrawer");
            return !!drawer && drawer.classList.contains("open");
          },
          { timeout: 10000 }
        );
        await new Promise((r) => setTimeout(r, 400));
        const mixedState = await page.evaluate(() => ({
          sharedItems: document.querySelectorAll("#wishBody .wish-shared-list .wish-item").length,
          notice: (document.querySelector("#wishBody .wish-notice")?.textContent || "").trim(),
          hasAddAllShared: !!document.querySelector("#wishBody .wish-shared-add-all")
        }));
        check(
          `${tag} (mixed): renders 1 valid product with zero duplicate bundle rows and unavailable notice`,
          mixedState.sharedItems === 1 &&
            mixedState.hasAddAllShared &&
            mixedState.notice.includes("2 items in this link are no longer available."),
          JSON.stringify(mixedState)
        );

        // Hand off shared list to cart and verify only the 1 valid product line is added.
        await page.click("#wishBody .wish-shared-add-all");
        await page.waitForFunction(
          () => {
            const cart =
              window.YLCart && typeof window.YLCart.items === "function"
                ? window.YLCart.items()
                : [];
            return cart.length === 1;
          },
          { timeout: 10000 }
        );
        const sharedCart = await page.evaluate(() => {
          const cart =
            window.YLCart && typeof window.YLCart.items === "function" ? window.YLCart.items() : [];
          return {
            len: cart.length,
            firstId: cart[0]?.id || null,
            firstPrice: cart[0]?.price
          };
        });
        check(
          `${tag} (mixed): shared Add All adds only the valid product line with numeric price`,
          sharedCart.len === 1 &&
            sharedCart.firstId === discovered.productId &&
            typeof sharedCart.firstPrice === "number" &&
            sharedCart.firstPrice > 0,
          JSON.stringify(sharedCart)
        );

        // 7b. Bundle-only link (raw + prefixed bundle IDs) opens cleanly with empty-invalid notice.
        const bundleOnlyQuery = encodeURIComponent(
          `${discovered.bundleId},bundle-${discovered.bundleId}`
        );
        await page.goto(`${base}/shop.html?wishlist=${bundleOnlyQuery}`, {
          waitUntil: "networkidle2",
          timeout: 45000
        });
        await page.waitForFunction(
          () => {
            const drawer = document.getElementById("wishDrawer");
            return !!drawer && drawer.classList.contains("open");
          },
          { timeout: 10000 }
        );
        await new Promise((r) => setTimeout(r, 400));
        const bundleOnlyState = await page.evaluate(() => ({
          sharedItems: document.querySelectorAll("#wishBody .wish-shared-list .wish-item").length,
          notice: (document.querySelector("#wishBody .wish-notice")?.textContent || "").trim()
        }));
        check(
          `${tag} (bundle-only): opens cleanly with 0 shared items and all-unavailable notice`,
          bundleOnlyState.sharedItems === 0 &&
            bundleOnlyState.notice.includes("All 2 items in this link are no longer available."),
          JSON.stringify(bundleOnlyState)
        );
      }
      check(`${tag}: zero page errors`, pageErrors.length === 0, JSON.stringify(pageErrors));
      await page.close();
    }

    // 8. Narrow 320x568 Spanish viewport keeps 44x44px close button with zero heading overlap
    {
      const tag = "320x568 [es]";
      const page = await openWishlistPage(
        browser,
        base,
        { width: 320, height: 568, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
        2,
        { lang: "es" }
      );
      const m = await measureWishlist(page);
      const headingOverlapsClose =
        !!(m.title && m.closeBtn) &&
        m.title.left < m.closeBtn.right - 0.5 &&
        m.title.right > m.closeBtn.left + 0.5 &&
        m.title.top < m.closeBtn.bottom - 0.5 &&
        m.title.bottom > m.closeBtn.top + 0.5;
      check(
        `${tag}: Spanish drawer heading renders`,
        m.titleText === "Guardado para más tarde",
        JSON.stringify({ titleText: m.titleText })
      );
      check(
        `${tag}: .wish-drawer-close keeps full 44x44px touch target (${m.closeBtn && m.closeBtn.w}x${m.closeBtn && m.closeBtn.h}px)`,
        !!(m.closeBtn && m.closeBtn.w >= 44 && m.closeBtn.h >= 44),
        JSON.stringify(m.closeBtn)
      );
      check(
        `${tag}: heading and .wish-drawer-close do not overlap and maintain horizontal gap`,
        !!(
          m.title &&
          m.closeBtn &&
          !headingOverlapsClose &&
          m.closeBtn.left >= m.title.right + 7 &&
          m.closeBtn.right <= m.drawer.right + 1
        ),
        JSON.stringify({ title: m.title, close: m.closeBtn, drawer: m.drawer })
      );
      check(
        `${tag}: zero horizontal overflow inside #wishDrawer (overflow=${m.drawerOverflowX}px)`,
        m.drawerOverflowX <= 1
      );
      await page.close();
    }

    // 9. Inline variant swap, OOS recovery, PDP title links, and Cart Saved-for-Later Move All
    {
      const tag = "390x844 inline variant swap + OOS recovery + bulk move";
      const page = await browser.newPage();
      await applyPuppeteerMobileViewport(page, {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true
      });
      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(String(err)));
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
        () => window.YL_PRODUCTS && Array.isArray(window.YL_PRODUCTS.products),
        { timeout: 15000 }
      );

      // Find a multi-variant product (not gift card) and a plain in-stock product,
      // seed localStorage with lang=en + the OOS variant + plain product, reload so
      // main.js hydrates wishCache cleanly, then mark option 0 sold out in memory.
      const setup = await page.evaluate(() => {
        localStorage.clear();
        sessionStorage.clear();
        localStorage.setItem("yl-lang", "en");
        const products = window.YL_PRODUCTS.products || [];
        const multi = products.find(
          (p) =>
            p &&
            p.id !== "yallternative-gift-card" &&
            !p.comingSoon &&
            p.inStock !== false &&
            p.variants &&
            p.variants.name !== "Amount" &&
            Array.isArray(p.variants.options) &&
            p.variants.options.length >= 2
        );
        const plain = products.find(
          (p) =>
            p &&
            p.id !== "yallternative-gift-card" &&
            (!multi || p.id !== multi.id) &&
            !p.comingSoon &&
            p.inStock !== false &&
            p.stock !== 0 &&
            !(p.variants && Array.isArray(p.variants.options) && p.variants.options.length)
        );
        if (!multi || !plain) return null;
        localStorage.setItem(
          "yl-wishlist",
          JSON.stringify([
            { id: multi.id, variantLabel: multi.variants.options[0].label },
            { id: plain.id, variantLabel: "" }
          ])
        );
        return {
          multiId: multi.id,
          opt0: multi.variants.options[0].label,
          opt1: multi.variants.options[1].label,
          plainId: plain.id
        };
      });
      check(`${tag}: discovered multi-variant and plain fixture products`, Boolean(setup));

      if (setup) {
        await page.reload({ waitUntil: "networkidle2", timeout: 45000 });
        await page.waitForFunction(
          () => window.YL_PRODUCTS && Array.isArray(window.YL_PRODUCTS.products),
          { timeout: 15000 }
        );
        await page.evaluate((s) => {
          const multi = (window.YL_PRODUCTS.products || []).find((p) => p && p.id === s.multiId);
          if (multi && multi.variants && multi.variants.options) {
            multi.variants.options[0].stock = 0;
            multi.variants.options[1].stock = 5;
          }
        }, setup);

        // Open #wishDrawer and verify PDP link + OOS recovery + inline variant swap
        await page.waitForSelector("#wishToggle", { visible: true, timeout: 10000 });
        await page.click("#wishToggle");
        await page.waitForFunction(
          () => {
            const d = document.getElementById("wishDrawer");
            return !!(d && d.classList.contains("open") && d.querySelector(".wish-variant-select"));
          },
          { timeout: 10000 }
        );

        const beforeSwap = await page.evaluate(() => {
          const drawer = document.getElementById("wishDrawer");
          const item = document.querySelector("#wishBody .wish-item");
          const link = item && item.querySelector("a.wish-item-link");
          const links = [...document.querySelectorAll("#wishBody a.wish-item-link")];
          const sel = item && item.querySelector(".wish-variant-select");
          const note = item && item.querySelector(".wish-oos-note");
          const addBtn = item && item.querySelector(".wish-item-actions button");
          const rect = sel ? sel.getBoundingClientRect() : null;
          return {
            href: link ? link.getAttribute("href") : null,
            linkHeights: links.map((a) => Math.round(a.getBoundingClientRect().height * 10) / 10),
            selDisabled: sel ? sel.disabled : true,
            selHeight: rect ? Math.round(rect.height) : 0,
            selFontSize: sel ? parseFloat(getComputedStyle(sel).fontSize) : 0,
            drawerOverflowX: drawer ? Math.max(0, drawer.scrollWidth - drawer.clientWidth) : 999,
            selVal: sel ? sel.value : null,
            selOpts: sel
              ? [...sel.options].map((o) => ({ v: o.value, d: o.disabled, t: o.text }))
              : [],
            hasOosNote: Boolean(note && note.textContent.includes("Sold out")),
            addDisabled: addBtn ? addBtn.disabled : false,
            addText: addBtn ? addBtn.textContent.trim() : null
          };
        }, setup);
        check(
          `${tag}: #wishDrawer renders PDP link, 44px enabled select, OOS prompt, and disabled Sold Out CTA`,
          beforeSwap.href === `/products/${setup.multiId}.html` &&
            !beforeSwap.selDisabled &&
            beforeSwap.selHeight >= 44 &&
            beforeSwap.hasOosNote &&
            beforeSwap.addDisabled,
          JSON.stringify(beforeSwap)
        );
        check(
          `${tag}: mobile select font-size >= 16px, title links >= 44px tall, zero drawer horizontal overflow`,
          beforeSwap.selFontSize >= 16 &&
            beforeSwap.linkHeights.length >= 2 &&
            beforeSwap.linkHeights.every((h) => h >= 44) &&
            beforeSwap.drawerOverflowX <= 1,
          JSON.stringify({
            selFontSize: beforeSwap.selFontSize,
            linkHeights: beforeSwap.linkHeights,
            drawerOverflowX: beforeSwap.drawerOverflowX
          })
        );

        // Swap to in-stock opt1 inside #wishDrawer without closing drawer
        await page.select("#wishBody .wish-variant-select", setup.opt1);
        await page.waitForFunction(
          () => {
            const addBtn = document.querySelector("#wishBody .wish-item .wish-item-actions button");
            return Boolean(addBtn && !addBtn.disabled);
          },
          { timeout: 5000 }
        );
        const afterSwap = await page.evaluate((s) => {
          const d = document.getElementById("wishDrawer");
          const stored = JSON.parse(localStorage.getItem("yl-wishlist") || "[]");
          const entry = stored.find((e) => e && e.id === s.multiId);
          const addBtn = document.querySelector("#wishBody .wish-item .wish-item-actions button");
          return {
            stillOpen: Boolean(d && d.classList.contains("open")),
            storedVariant: entry ? entry.variantLabel : null,
            hasOosNote: Boolean(document.querySelector("#wishBody .wish-oos-note")),
            addDisabled: Boolean(addBtn && addBtn.disabled)
          };
        }, setup);
        check(
          `${tag}: #wishDrawer inline swap persists variant, clears OOS note, enables Add to Cart, keeps drawer open`,
          afterSwap.stillOpen &&
            afterSwap.storedVariant === setup.opt1 &&
            !afterSwap.hasOosNote &&
            !afterSwap.addDisabled,
          JSON.stringify(afterSwap)
        );

        // Close #wishDrawer, restore OOS variant via YL_WISHLIST so wishCache stays in sync,
        // then open Cart Drawer and test Move all to bag.
        await page.evaluate((s) => {
          const closeBtn = document.getElementById("wishClose");
          if (closeBtn) closeBtn.click();
          if (window.YL_WISHLIST) {
            window.YL_WISHLIST.remove(s.multiId, s.opt1);
            window.YL_WISHLIST.add(s.multiId, s.opt0);
          }
          if (window.YLCart && typeof window.YLCart.open === "function") {
            window.YLCart.open();
          } else {
            const cartBtn = document.querySelector("[data-yl-cart-open]");
            if (cartBtn) cartBtn.click();
          }
        }, setup);
        await page.waitForFunction(
          () => {
            const d = document.getElementById("yl-cart-drawer");
            return Boolean(
              d &&
              (d.matches(":popover-open") || d.classList.contains("open")) &&
              d.querySelector('[data-cart-action="move-all-saved"]')
            );
          },
          { timeout: 10000 }
        );
        const cartSavedBefore = await page.evaluate((s) => {
          const link = document.querySelector(
            `#yl-cart-saved-panel a.yl-cart-saved-name[href="/products/${s.multiId}.html"]`
          );
          const sel = document.querySelector(
            '#yl-cart-saved-panel select[data-cart-action="saved-variant"]'
          );
          const oos = document.querySelector("#yl-cart-saved-panel .yl-cart-saved-oos");
          return {
            href: link ? link.getAttribute("href") : null,
            selEnabled: Boolean(sel && !sel.disabled),
            hasOos: Boolean(oos)
          };
        }, setup);
        check(
          `${tag}: Cart Saved-for-Later renders PDP link, enabled variant select, and OOS prompt`,
          cartSavedBefore.href === `/products/${setup.multiId}.html` &&
            cartSavedBefore.selEnabled &&
            cartSavedBefore.hasOos,
          JSON.stringify(cartSavedBefore)
        );

        await page.click('#yl-cart-saved-panel [data-cart-action="move-all-saved"]');
        await page.waitForFunction(
          () => {
            const items =
              window.YLCart && typeof window.YLCart.items === "function"
                ? window.YLCart.items()
                : [];
            const liveText = [...document.querySelectorAll('[aria-live], [role="status"]')]
              .map((el) => (el.textContent || "").trim())
              .join(" ");
            return items.length === 1 && liveText.includes("Moved 1 to bag");
          },
          { timeout: 10000 }
        );
        const afterBulk = await page.evaluate(() => {
          const items =
            window.YLCart && typeof window.YLCart.items === "function" ? window.YLCart.items() : [];
          const remaining = JSON.parse(localStorage.getItem("yl-wishlist") || "[]");
          const live = [...document.querySelectorAll('[aria-live], [role="status"]')]
            .map((el) => (el.textContent || "").trim())
            .filter(Boolean)
            .join(" | ");
          return {
            cartIds: items.map((i) => i.id),
            remainingLen: remaining.length,
            remainingId: remaining[0]?.id || null,
            remainingVariant: remaining[0]?.variantLabel || null,
            live
          };
        }, setup);
        check(
          `${tag}: Move all to bag moves in-stock item, leaves OOS variant in saved, announces counts`,
          afterBulk.cartIds.length === 1 &&
            afterBulk.cartIds[0] === setup.plainId &&
            afterBulk.remainingLen === 1 &&
            afterBulk.remainingId === setup.multiId &&
            afterBulk.remainingVariant === setup.opt0 &&
            afterBulk.live.includes("Moved 1 to bag") &&
            afterBulk.live.includes("1 sold out skipped"),
          JSON.stringify(afterBulk)
        );
      }

      check(`${tag}: zero page errors`, pageErrors.length === 0, JSON.stringify(pageErrors));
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
