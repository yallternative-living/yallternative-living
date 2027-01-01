/**
 * @fileoverview Part 1 of the PDP buy-box browser suite: all-PDP sweep across
 * every generated page in products/ (sections 0-3):
 *
 *   0. products/ holds one page per catalogue product
 *   1. every page, 375x667 & 375x812: name and price are on the first screen,
 *      sticky bar stays hidden at scrollY=0, activates past CTA, reserves
 *      bottom padding, hides when scrolling back, zero sideways scroll/CLS
 *   2. every page, 1280x800: the page's own button is on the first screen
 *      and the sticky bar stays off
 *   3. every page: the buy box comes before the description in the SOURCE,
 *      and the breadcrumb is one line of 44px targets
 *
 * Companion suite: scripts/pdp-buy-box-interactions.browser.test.js
 * Run: node scripts/pdp-buy-box-sweep.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  ROOT,
  DESKTOP,
  ON_SCREEN,
  CONCURRENCY,
  waitStickyVisible,
  createCheckRunner,
  runPool,
  openPage,
  readFirstScreen
} = require("./lib/pdp-buy-box-helpers.js");

const PHONE = { width: 375, height: 667, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
const PHONE_TALL = {
  width: 375,
  height: 812,
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 1
};

const { check, finish, recordBrowserErrors } = createCheckRunner(
  "pdp-buy-box-sweep.browser.test.js"
);

async function run() {
  const pages = fs
    .readdirSync(path.join(ROOT, "products"))
    .filter((f) => f.endsWith(".html"))
    .sort();
  const catalogue = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8")
  ).products;
  console.log("\n0. the subject exists");
  check(
    `products/ holds one page per catalogue product (${pages.length} pages, ${catalogue.length} products)`,
    pages.length > 0 && pages.length === catalogue.length
  );
  if (!pages.length) {
    console.error("No product pages to measure -- refusing to report a pass.");
    process.exit(1);
  }

  const server = await listenLoopback(createStaticServer(ROOT), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await launchBrowser({
      errorGuard: {
        ignoreFailedRequests: [/\/sw\.js(?:$|\?)/]
      }
    });

    /* ---- 1-3: 3 clean cold-load pooled passes (PHONE, PHONE_TALL, DESKTOP) ---- */
    const phoneFails = {
      name: [],
      price: [],
      initialHidden: [],
      variantOverlap: [],
      scrollPastShow: [],
      scrollBackHide: [],
      tallInitialHidden: [],
      tallVariantOverlap: [],
      scroll: [],
      order: [],
      crumb: []
    };
    const deskFails = { cta: [], bar: [] };
    const reserveFails = [];
    let spoofHeld = true;
    let maxShift = 0;
    let shiftMeasured = true;

    const workerCount = Math.min(CONCURRENCY, pages.length);
    const coldTasks = [
      ...pages.map((file) => ({ pass: "phone", file })),
      ...pages.map((file) => ({ pass: "tall", file })),
      ...pages.map((file) => ({ pass: "desktop", file }))
    ];
    const coldResults = await runPool(coldTasks, workerCount, async ({ pass, file }) => {
      const slug = file.replace(/\.html$/, "");
      if (pass === "phone") {
        const page = await openPage(browser, base, "/products/" + file, PHONE);
        try {
          const m = await readFirstScreen(page, ON_SCREEN);
          await page.evaluate(() =>
            window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })
          );
          await waitStickyVisible(page, true, 2000);
          const afterScroll = await readFirstScreen(page, ON_SCREEN);

          await page.evaluate(() => {
            const barBtn = document.querySelector("#pdpStickyBar .pdp-sticky-add-btn");
            const isGc = barBtn && barBtn.getAttribute("href") === "#giftCardConfigurator";
            const target = isGc
              ? document.getElementById("giftCardConfigurator")
              : document.querySelector(".pdp-actions .pdp-cta-btn");
            if (target) target.scrollIntoView({ block: "center", behavior: "instant" });
          });
          await waitStickyVisible(page, false, 2000);
          const backInView = await readFirstScreen(page, ON_SCREEN);

          return { pass, slug, m, afterScroll, backInView };
        } finally {
          await page.browserContext().close();
        }
      }
      if (pass === "tall") {
        const page = await openPage(browser, base, "/products/" + file, PHONE_TALL);
        try {
          const tall = await readFirstScreen(page, ON_SCREEN);
          return { pass, slug, tall };
        } finally {
          await page.browserContext().close();
        }
      }
      const page = await openPage(browser, base, "/products/" + file, DESKTOP);
      try {
        const d = await readFirstScreen(page, ON_SCREEN);
        return { pass, slug, d };
      } finally {
        await page.browserContext().close();
      }
    });

    for (const res of coldResults) {
      if (res.pass === "phone") {
        const { slug, m, afterScroll, backInView } = res;
        if (m.webdriver !== false) spoofHeld = false;
        if (m.shift === null) shiftMeasured = false;
        else maxShift = Math.max(maxShift, m.shift);
        if (!(m.titleTop !== null && m.titleTop >= 0 && m.titleBottom <= m.vh)) {
          phoneFails.name.push(`${slug} title ${m.titleTop}-${m.titleBottom}`);
        }
        if (!(m.priceBottom !== null && m.priceBottom <= m.vh)) {
          phoneFails.price.push(`${slug} price bottom ${m.priceBottom}`);
        }
        /* At scroll position 0, #pdpStickyBar must stay hidden (no .is-visible,
           aria-hidden="true") and overlap .pdp-variant-group by 0px. */
        if (
          !m.hasCta ||
          !m.hasBar ||
          !m.barHasButton ||
          m.barHasVisibleClass ||
          m.barAriaHidden !== "true"
        ) {
          phoneFails.initialHidden.push(
            `${slug} visible=${m.barHasVisibleClass} ariaHidden=${m.barAriaHidden} ctaTop=${m.ctaTop}`
          );
        }
        if (m.variantGroupOverlap > 0) {
          phoneFails.variantOverlap.push(`${slug} overlap=${m.variantGroupOverlap}px`);
        }

        if (afterScroll.shift !== null) maxShift = Math.max(maxShift, afterScroll.shift);
        if (!afterScroll.barShown || afterScroll.ctaOnScreen) {
          phoneFails.scrollPastShow.push(
            `${slug} barShown=${afterScroll.barShown} ctaOnScreen=${afterScroll.ctaOnScreen}`
          );
        }
        if (afterScroll.barShown && afterScroll.bodyPadBottom < afterScroll.barHeight) {
          reserveFails.push(
            `${slug} pad ${afterScroll.bodyPadBottom} < bar ${afterScroll.barHeight}`
          );
        }

        if (backInView.shift !== null) maxShift = Math.max(maxShift, backInView.shift);
        if (backInView.barHasVisibleClass || backInView.barAriaHidden !== "true") {
          phoneFails.scrollBackHide.push(
            `${slug} visible=${backInView.barHasVisibleClass} ariaHidden=${backInView.barAriaHidden}`
          );
        }

        if (m.docWidth > m.vw) phoneFails.scroll.push(`${slug} ${m.docWidth}px wide`);
        const iPrice = m.order.indexOf("pdp-price-row");
        const iActions = m.order.indexOf("pdp-actions");
        const iBlurb = m.order.indexOf("pdp-blurb");
        if (!(
          iPrice !== -1 &&
          iActions !== -1 &&
          iBlurb !== -1 &&
          iPrice < iActions &&
          iActions < iBlurb
        )) {
          phoneFails.order.push(`${slug} ${m.order.join(">")}`);
        }
        if (!(
          m.crumbLinks.length >= 2 &&
          m.crumbLinks.every((b) => b && b.w >= 44 && b.h >= 44) &&
          m.crumbHeight !== null &&
          m.crumbHeight <= 48
        )) {
          phoneFails.crumb.push(
            `${slug} ${m.crumbLinks.map((b) => Math.round(b.w) + "x" + Math.round(b.h)).join(",")} row ${m.crumbHeight}px`
          );
        }
      } else if (res.pass === "tall") {
        const { slug, tall } = res;
        if (tall.webdriver !== false) spoofHeld = false;
        if (tall.shift === null) shiftMeasured = false;
        else maxShift = Math.max(maxShift, tall.shift);
        if (tall.barHasVisibleClass || tall.barAriaHidden !== "true") {
          phoneFails.tallInitialHidden.push(
            `${slug} visible=${tall.barHasVisibleClass} ariaHidden=${tall.barAriaHidden}`
          );
        }
        if (tall.variantGroupOverlap > 0) {
          phoneFails.tallVariantOverlap.push(`${slug} overlap=${tall.variantGroupOverlap}px`);
        }
      } else {
        // Match main (2c21f7b6): §1 maxShift covers PHONE (375x667) and PHONE_TALL (375x812) cold loads.
        const { slug, d } = res;
        if (!d.ctaFullyOnScreen) deskFails.cta.push(`${slug} button ${d.ctaTop}-${d.ctaBottom}`);
        if (d.barShown) deskFails.bar.push(slug);
      }
    }

    console.log(
      `\n1. first screen & scroll-past at ${PHONE.width}x${PHONE.height} and ${PHONE_TALL.width}x${PHONE_TALL.height}, all ${pages.length} pages`
    );
    check("navigator.webdriver was false on every page (the spoof held)", spoofHeld);
    check(
      "the product name is fully on the first screen",
      phoneFails.name.length === 0,
      phoneFails.name.join("; ")
    );
    check(
      "the price is on the first screen",
      phoneFails.price.length === 0,
      phoneFails.price.join("; ")
    );
    check(
      "at 375x667 scrollY=0, #pdpStickyBar is hidden (.is-visible absent, aria-hidden='true') on all pages",
      phoneFails.initialHidden.length === 0,
      phoneFails.initialHidden.join("; ")
    );
    check(
      "at 375x667 scrollY=0, #pdpStickyBar overlaps .pdp-variant-group by 0px on all pages",
      phoneFails.variantOverlap.length === 0,
      phoneFails.variantOverlap.join("; ")
    );
    check(
      "at 375x812 scrollY=0, #pdpStickyBar is hidden (.is-visible absent, aria-hidden='true') on all pages",
      phoneFails.tallInitialHidden.length === 0,
      phoneFails.tallInitialHidden.join("; ")
    );
    check(
      "at 375x812 scrollY=0, #pdpStickyBar overlaps .pdp-variant-group by 0px on all pages",
      phoneFails.tallVariantOverlap.length === 0,
      phoneFails.tallVariantOverlap.join("; ")
    );
    check(
      "scrolling past the primary buy button activates #pdpStickyBar on all pages",
      phoneFails.scrollPastShow.length === 0,
      phoneFails.scrollPastShow.join("; ")
    );
    check(
      "scrolling back to the primary buy button hides #pdpStickyBar on all pages",
      phoneFails.scrollBackHide.length === 0,
      phoneFails.scrollBackHide.join("; ")
    );
    check(
      "the page reserves the bar's height at the bottom when active, so it never covers the last of the footer",
      reserveFails.length === 0,
      reserveFails.join("; ")
    );
    check("no page scrolls sideways", phoneFails.scroll.length === 0, phoneFails.scroll.join("; "));
    check(
      "layout shift was measured, and no page shifts while loading or scrolling (max " +
        maxShift.toFixed(4) +
        ")",
      shiftMeasured && maxShift < 0.01
    );

    console.log(
      `\n2. first screen at ${DESKTOP.width}x${DESKTOP.height}, all ${pages.length} pages`
    );
    check(
      "the page's own buy button is wholly on the first screen",
      deskFails.cta.length === 0,
      deskFails.cta.join("; ")
    );
    check(
      "the sticky bar stays off on desktop",
      deskFails.bar.length === 0,
      deskFails.bar.join("; ")
    );

    console.log("\n3. source order and breadcrumb, all pages");
    check(
      "price, then the buy buttons, then the description, in the document itself",
      phoneFails.order.length === 0,
      phoneFails.order.join("; ")
    );
    check(
      "the breadcrumb is one line and each link in it is at least 44x44",
      phoneFails.crumb.length === 0,
      phoneFails.crumb.join("; ")
    );
  } finally {
    if (browser) {
      recordBrowserErrors(browser);
      await browser.close();
    }
    await new Promise((resolve) => server.close(resolve));
  }

  finish();
}

run().catch((err) => {
  console.error("FATAL ERROR IN pdp-buy-box-sweep.browser.test.js:", err);
  process.exit(1);
});
