/**
 * @fileoverview Shared helpers for the split PDP buy-box browser suites:
 *   - scripts/pdp-buy-box-sweep.browser.test.js (all-PDP sweep, sections 0-3)
 *   - scripts/pdp-buy-box-interactions.browser.test.js (single-PDP flows, sections 4-10)
 */

const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1 };
/* The share of the page's own button that has to be on screen (clear of the
   sticky header) before it counts as "the shopper can see it". The same line
   initPdpStickyBar() draws. */
const ON_SCREEN = 0.6;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createCheckRunner(suiteName) {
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

  function finish() {
    console.log("\n================================================================");
    console.log(`${suiteName}: ${passed} passed, ${failed} failed`);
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

  return { check, finish };
}

async function openPage(browser, base, urlPath, viewport) {
  /* A context per page: the first visit would register sw.js and serve
     every later page from its cache. sw.js is refused outright as well. */
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);
  await page.setCacheEnabled(false);
  await page.evaluateOnNewDocument(() => {
    /* main.js skips its scroll-reveal observer for automation; a shopper's
       browser does not. Measure the page a shopper gets. */
    Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false });
    window.__shift = 0;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) window.__shift += e.value;
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      window.__shift = null;
    }
  });
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url === base + "/sw.js") return void req.abort("blockedbyclient").catch(() => {});
    if (url.startsWith(base + "/api/")) {
      return void req
        .respond({ status: 200, contentType: "application/json", body: "{}" })
        .catch(() => {});
    }
    const local = url.startsWith(base) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });
  await page.goto(base + urlPath, { waitUntil: "networkidle2", timeout: 45000 });
  // Fonts swap in after load and re-wrap the title; measure the settled page.
  await page.evaluate(() => document.fonts && document.fonts.ready);
  await sleep(250);
  return page;
}

/** Everything the first screen says about buying, measured in the page. */
function readFirstScreen(page, onScreen) {
  return page.evaluate((onScreenShare) => {
    const vh = window.innerHeight;
    const q = (sel) => document.querySelector(sel);
    const header = q(".site-header");
    const headerBottom = header ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        top: r.top,
        bottom: r.bottom,
        left: r.left,
        right: r.right,
        w: r.width,
        h: r.height
      };
    };
    const cta = q(".pdp-actions .pdp-cta-btn");
    const ctaBox = box(cta);
    let ctaShare = 0;
    if (ctaBox && ctaBox.h > 0) {
      const seen = Math.min(ctaBox.bottom, vh) - Math.max(ctaBox.top, headerBottom);
      ctaShare = Math.max(0, seen) / ctaBox.h;
    }
    const bar = q("#pdpStickyBar");
    const barBox = box(bar);
    const barHasVisibleClass = !!bar && bar.classList.contains("is-visible");
    const barAriaHidden = bar ? bar.getAttribute("aria-hidden") : null;
    const barShown =
      barHasVisibleClass &&
      barAriaHidden === "false" &&
      getComputedStyle(bar).visibility !== "hidden" &&
      barBox.top < vh &&
      barBox.bottom <= vh + 1;
    const variantGroupBox = box(q(".pdp-details .pdp-variant-group"));
    let variantGroupOverlap = 0;
    if (barShown && barBox && variantGroupBox) {
      variantGroupOverlap = Math.max(
        0,
        Math.round(
          Math.min(barBox.bottom, variantGroupBox.bottom) -
            Math.max(barBox.top, variantGroupBox.top)
        )
      );
    }
    const barBtn = bar ? bar.querySelector(".pdp-sticky-add-btn") : null;
    const isConfiguratorAnchor =
      !!barBtn && barBtn.getAttribute("href") === "#giftCardConfigurator";
    const configuratorBox = isConfiguratorAnchor ? box(q("#giftCardConfigurator")) : null;
    const configuratorOnScreen =
      !!configuratorBox &&
      configuratorBox.h > 0 &&
      Math.min(configuratorBox.bottom, vh) > Math.max(configuratorBox.top, headerBottom);
    const ctaTargetBox = isConfiguratorAnchor ? configuratorBox : ctaBox;
    const scrolledPastCta = !!ctaTargetBox && ctaTargetBox.top < headerBottom;
    const title = box(q(".pdp-title"));
    const price = box(q(".pdp-price-row"));
    const details = q(".pdp-details");
    const order = details ? [...details.children].map((c) => c.className.split(" ")[0]) : [];
    const crumbLinks = [...document.querySelectorAll(".pdp-container .breadcrumb-nav a")].map((a) =>
      box(a)
    );
    const crumb = box(q(".pdp-container .breadcrumb-nav .breadcrumb"));
    return {
      webdriver: navigator.webdriver,
      vh,
      docWidth: document.documentElement.scrollWidth,
      vw: window.innerWidth,
      hasCta: !!cta,
      ctaText: cta ? cta.textContent.trim() : null,
      ctaTop: ctaBox ? Math.round(ctaBox.top) : null,
      ctaBottom: ctaBox ? Math.round(ctaBox.bottom) : null,
      ctaOnScreen: isConfiguratorAnchor ? configuratorOnScreen : ctaShare >= onScreenShare,
      ctaFullyOnScreen: !!ctaBox && ctaBox.top >= headerBottom && ctaBox.bottom <= vh,
      scrolledPastCta,
      hasBar: !!bar,
      barHasVisibleClass,
      barAriaHidden,
      barShown,
      variantGroupOverlap,
      barHasButton: !!barBtn && barBtn.getBoundingClientRect().height >= 44,
      titleBottom: title ? Math.round(title.bottom) : null,
      titleTop: title ? Math.round(title.top) : null,
      priceBottom: price ? Math.round(price.bottom) : null,
      order,
      crumbLinks,
      crumbHeight: crumb ? Math.round(crumb.h) : null,
      bodyPadBottom: parseFloat(getComputedStyle(document.body).paddingBottom) || 0,
      barHeight: barBox ? Math.round(barBox.h) : 0,
      shift: window.__shift
    };
  }, onScreen);
}

module.exports = {
  ROOT,
  DESKTOP,
  ON_SCREEN,
  sleep,
  createCheckRunner,
  openPage,
  readFirstScreen
};
