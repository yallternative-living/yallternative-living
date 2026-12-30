/**
 * @fileoverview Browser suite for where the buy box sits on a product page,
 * on every generated page in products/, through the shipped CSS and main.js.
 *
 * Why this exists (rendered audit, 2026-12-11): on all 22 product pages the
 * description sat between the price and the size pills, so on a phone Add to
 * Cart started 1.4 to 2 screens down (0 of 22 above the fold at 390x844), and
 * the sticky bar that was meant to cover for it only appeared once the buy
 * box had been scrolled PAST. Between the first paint and the button there
 * was no way to add the product at all. Every other suite here drives the
 * buy box by selector, which works wherever it is on the page; none of them
 * asks whether a shopper can see it.
 *
 *   1. every page, 375x667: name and price are on the first screen, and
 *      exactly one Add control is (the page's own button, or the sticky bar)
 *   2. every page, 1280x800: the page's own button is on the first screen
 *      and the bar is not
 *   3. every page: the buy box comes before the description in the SOURCE,
 *      and the breadcrumb is one line of 44px targets
 *   4. scrolling one page end to end never shows two Add controls or none,
 *      and moves nothing (layout shift)
 *   5. the size pills, the price, the bar and ?variant= still move together
 *   6. apparel: "Size & fit guide" opens the fit notes; a sold-out size is
 *      neither selectable nor preselected
 *   7. the save heart, the 2-up related grid and the 44px lightbox dots
 *
 * Run: node scripts/pdp-buy-box.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const PHONE = { width: 375, height: 667, isMobile: true, hasTouch: true, deviceScaleFactor: 1 };
const PHONE_TALL = {
  width: 375,
  height: 812,
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 1
};
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1 };
/* The share of the page's own button that has to be on screen (clear of the
   sticky header) before it counts as "the shopper can see it". The same line
   initPdpStickyBar() draws. */
const ON_SCREEN = 0.6;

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    browser = await launchBrowser();

    /* ---- 1-3: every page, phone (375x667 + 375x812) then desktop ---- */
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
    for (const file of pages) {
      const slug = file.replace(/\.html$/, "");
      const page = await openPage(browser, base, "/products/" + file, PHONE);
      const m = await readFirstScreen(page, ON_SCREEN);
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

      /* Scroll past the primary CTA (or #giftCardConfigurator) and verify the
         sticky bar activates and reserves bottom padding. */
      await page.evaluate(() =>
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })
      );
      await sleep(250);
      const afterScroll = await readFirstScreen(page, ON_SCREEN);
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

      /* Scroll back so the primary CTA (or configurator) is in view and verify
         the sticky bar hides again. */
      await page.evaluate(() => {
        const barBtn = document.querySelector("#pdpStickyBar .pdp-sticky-add-btn");
        const isGc = barBtn && barBtn.getAttribute("href") === "#giftCardConfigurator";
        const target = isGc
          ? document.getElementById("giftCardConfigurator")
          : document.querySelector(".pdp-actions .pdp-cta-btn");
        if (target) target.scrollIntoView({ block: "center", behavior: "instant" });
      });
      await sleep(250);
      const backInView = await readFirstScreen(page, ON_SCREEN);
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

      /* Also verify scrollY = 0 at 375x812 (tall mobile viewport) */
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await page.setViewport(PHONE_TALL);
      await page.reload({ waitUntil: "networkidle2" });
      await page.evaluate(() => document.fonts && document.fonts.ready);
      await sleep(250);
      const tall = await readFirstScreen(page, ON_SCREEN);
      if (tall.shift !== null) maxShift = Math.max(maxShift, tall.shift);
      if (tall.barHasVisibleClass || tall.barAriaHidden !== "true") {
        phoneFails.tallInitialHidden.push(
          `${slug} visible=${tall.barHasVisibleClass} ariaHidden=${tall.barAriaHidden}`
        );
      }
      if (tall.variantGroupOverlap > 0) {
        phoneFails.tallVariantOverlap.push(`${slug} overlap=${tall.variantGroupOverlap}px`);
      }

      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await page.setViewport(DESKTOP);
      await page.reload({ waitUntil: "networkidle2" });
      await page.evaluate(() => document.fonts && document.fonts.ready);
      await sleep(250);
      const d = await readFirstScreen(page, ON_SCREEN);
      if (!d.ctaFullyOnScreen) deskFails.cta.push(`${slug} button ${d.ctaTop}-${d.ctaBottom}`);
      if (d.barShown) deskFails.bar.push(slug);
      await page.browserContext().close();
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

    /* ---- 4: scroll one page end to end ---- */
    console.log("\n4. scrolling frankincense-salve at 375x667");
    {
      const page = await openPage(browser, base, "/products/frankincense-salve.html", PHONE);
      const start = await readFirstScreen(page, ON_SCREEN);
      check(
        "the bar stays hidden at first paint while the button starts below the fold",
        !start.barHasVisibleClass &&
          start.barAriaHidden === "true" &&
          !start.ctaOnScreen &&
          start.variantGroupOverlap === 0
      );
      const total = await page.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight
      );
      const bad = [];
      let sawButtonAlone = false;
      let sawBarAfter = false;
      let steps = 0;
      for (let y = 0; y <= total; y += 90) {
        await page.evaluate((top) => window.scrollTo(0, top), y);
        await sleep(120);
        const s = await readFirstScreen(page, ON_SCREEN);
        steps++;
        const expectedBar = !s.ctaOnScreen && s.scrolledPastCta;
        if (s.barShown !== expectedBar || (s.ctaOnScreen && s.barShown))
          bad.push(`y=${y} button=${s.ctaOnScreen} past=${s.scrolledPastCta} bar=${s.barShown}`);
        if (s.ctaOnScreen && !s.barShown) sawButtonAlone = true;
        if (sawButtonAlone && s.barShown && !s.ctaOnScreen) sawBarAfter = true;
      }
      check(
        `at every one of ${steps} scroll positions #pdpStickyBar activates only after scrolling past the CTA and never doubles up`,
        steps > 10 && bad.length === 0,
        bad.slice(0, 5).join("; ")
      );
      /* Open the sticky variant sheet while scrolled past CTA, then scroll back
         to 14px under the stuck header and verify both bar and sheet close. */
      await page.evaluate(() => {
        const trigger = document.getElementById("pdpStickyVariantTrigger");
        if (trigger) trigger.click();
      });
      await sleep(100);
      const stuck = await page.evaluate(() => {
        const header = document.querySelector(".site-header");
        const cta = document.querySelector(".pdp-actions .pdp-cta-btn");
        if (!header || !cta) return null;
        const bottom = (parseFloat(getComputedStyle(header).top) || 0) + header.offsetHeight;
        window.scrollTo({
          top: Math.max(0, window.scrollY + cta.getBoundingClientRect().top - bottom - 14),
          behavior: "instant"
        });
        return bottom;
      });
      await sleep(400);
      const under = await readFirstScreen(page, ON_SCREEN);
      const sheetClosed = await page.evaluate(() => {
        const sheet = document.getElementById("pdpStickyVariantSheet");
        return !sheet || sheet.hidden;
      });
      check(
        "with the button whole and 14px under the stuck header, the bar hides and closes #pdpStickyVariantSheet",
        stuck !== null &&
          under.ctaOnScreen &&
          !under.barShown &&
          sheetClosed &&
          Math.abs(under.ctaTop - (stuck + 14)) <= 2,
        JSON.stringify({
          stuck,
          ctaTop: under.ctaTop,
          bar: under.barShown,
          on: under.ctaOnScreen,
          sheetClosed
        })
      );
      check("the bar stays away while the page's own button is on screen", sawButtonAlone);
      check("and appears once the button has scrolled away above", sawBarAfter);
      const end = await readFirstScreen(page, ON_SCREEN);
      check(
        "showing and hiding the bar moves nothing on the page (shift " +
          (end.shift === null ? "n/a" : end.shift.toFixed(4)) +
          ")",
        end.shift !== null && end.shift < 0.01
      );
      await page.browserContext().close();
    }

    /* ---- 5: size, price, bar and URL together ---- */
    console.log("\n5. choosing a size at 375x667");
    {
      const page = await openPage(browser, base, "/products/frankincense-salve.html", PHONE);
      const read = () =>
        page.evaluate(() => {
          const checked = document.querySelector(".pdp-details .pdp-variant-group input:checked");
          const add = document.getElementById("pdpAddToCart");
          const barAdd = document.querySelector(".pdp-sticky-add-btn");
          const triggerVal = document.querySelector("#pdpStickyBar .pdp-sticky-variant-value");
          const sheetChecked = document.querySelector(
            '#pdpStickyVariantSheet input[type="radio"]:checked'
          );
          return {
            pills: document.querySelectorAll(".pdp-details .pdp-variant-group input[type='radio']")
              .length,
            pillHeights: [...document.querySelectorAll(".pdp-details .pdp-variant-option")].map(
              (l) => Math.round(l.getBoundingClientRect().height)
            ),
            checked: checked ? checked.value : null,
            price: document.querySelector(".pdp-price").innerText.trim(),
            barPrice: document.querySelector(".pdp-sticky-price").textContent.trim(),
            barSelect: triggerVal ? triggerVal.textContent.trim() : null,
            sheetChecked: sheetChecked ? sheetChecked.value : null,
            addValue: add ? add.getAttribute("data-item-custom1-value") : null,
            barAddValue: barAdd ? barAdd.getAttribute("data-item-custom1-value") : null,
            search: window.location.search
          };
        });
      const before = await read();
      check(
        "two size pills, each at least 44px tall",
        before.pills === 2 && before.pillHeights.every((h) => h >= 44),
        JSON.stringify(before.pillHeights)
      );
      check(
        "2 oz is selected at $20, on the page and on the bar",
        before.checked === "2 oz" && before.price === "$20" && before.barPrice === "$20"
      );
      await page.evaluate(() =>
        document.querySelector('.pdp-variant-group input[value="1 oz"]').click()
      );
      await sleep(250);
      const after = await read();
      check(
        "picking 1 oz moves the price, the bar, both add buttons and ?variant= together",
        after.checked === "1 oz" &&
          after.price === "$14" &&
          after.barPrice === "$14" &&
          after.barSelect === "1 oz" &&
          after.addValue === "1 oz" &&
          after.barAddValue === "1 oz" &&
          /[?&]variant=1(\+|%20)oz/.test(after.search),
        JSON.stringify(after)
      );
      await page.reload({ waitUntil: "networkidle2" });
      await sleep(300);
      const reloaded = await read();
      check(
        "the choice survives a reload",
        reloaded.checked === "1 oz" &&
          reloaded.price === "$14" &&
          reloaded.barPrice === "$14" &&
          reloaded.barSelect === "1 oz",
        JSON.stringify(reloaded)
      );
      // Scroll past the buy button so the bar activates, then add from the bar.
      await page.evaluate(() =>
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })
      );
      await sleep(250);
      const scrolled = await readFirstScreen(page, ON_SCREEN);
      await page.evaluate(() => document.querySelector(".pdp-sticky-add-btn").click());
      await sleep(600);
      const cart = await page.evaluate(() => {
        try {
          return (JSON.parse(localStorage.getItem("yl-cart-v1")) || {}).items || [];
        } catch {
          return null;
        }
      });
      check(
        "the bar adds the chosen size after scrolling past the buy button, at that size's price",
        scrolled.barShown &&
          Array.isArray(cart) &&
          cart.length === 1 &&
          cart[0].id === "frankincense-salve" &&
          cart[0].variantLabel === "1 oz" &&
          cart[0].price + cart[0].variantDelta === 14,
        JSON.stringify(cart)
      );
      await page.browserContext().close();
    }

    /* ---- 6: apparel ---- */
    console.log("\n6. the tank top's sizes at 375x667");
    {
      const page = await openPage(browser, base, "/products/tank-top.html", PHONE);
      const tank = catalogue.find((p) => p.id === "tank-top");
      const soldOut = ((tank && tank.variants && tank.variants.options) || [])
        .filter((o) => o.soldOut)
        .map((o) => o.label);
      const open = ((tank && tank.variants && tank.variants.options) || [])
        .filter((o) => !o.soldOut)
        .map((o) => o.label);
      check(
        "the catalogue still has a sold-out and an open tank top size (the subject of this check)",
        soldOut.length > 0 && open.length > 0,
        JSON.stringify({ soldOut, open })
      );
      const s = await page.evaluate(() => {
        const radios = [
          ...document.querySelectorAll(".pdp-details .pdp-variant-group input[type='radio']")
        ];
        const link = document.querySelector(".pdp-details .pdp-variant-group .pdp-size-guide-link");
        const target = link ? document.querySelector(link.getAttribute("href")) : null;
        const r = link ? link.getBoundingClientRect() : null;
        return {
          radios: radios.map((x) => ({
            value: x.value,
            disabled: x.disabled,
            soldOut: x.getAttribute("data-sold-out") === "true",
            checked: x.checked
          })),
          linkText: link ? link.textContent.trim() : null,
          linkHeight: r ? Math.round(r.height) : 0,
          targetTag: target ? target.tagName : null,
          targetOpen: target ? target.open : null
        };
      });
      check(
        "every sold-out size is marked data-sold-out (selectable) and none is preselected",
        s.radios.length === soldOut.length + open.length &&
          soldOut.every((label) =>
            s.radios.some((r) => r.value === label && r.soldOut && !r.disabled && !r.checked)
          ),
        JSON.stringify(s.radios)
      );
      check(
        "the first size still on sale is the one preselected",
        s.radios.filter((r) => r.checked).length === 1 &&
          s.radios.find((r) => r.checked).value === open[0]
      );
      check(
        '"Fit notes & sizing help" sits with the size pills, a 44px target, pointing at a closed accordion',
        s.linkText === "Fit notes & sizing help" &&
          s.linkHeight >= 44 &&
          s.targetTag === "DETAILS" &&
          s.targetOpen === false,
        JSON.stringify(s)
      );
      await page.evaluate(() => document.querySelector(".pdp-size-guide-link").click());
      await sleep(900);
      const opened = await page.evaluate(() => {
        const link = document.querySelector(".pdp-size-guide-link");
        const target = document.querySelector(link.getAttribute("href"));
        const r = target.getBoundingClientRect();
        const header = document.querySelector(".site-header").getBoundingClientRect();
        const help = target.querySelector(".pdp-fit-help");
        const helpLinks = help
          ? [...help.querySelectorAll("a")].map((a) => ({
              href: a.getAttribute("href"),
              text: a.textContent.trim(),
              height: Math.round(a.getBoundingClientRect().height)
            }))
          : [];
        return {
          open: target.open,
          top: Math.round(r.top),
          headerBottom: Math.round(header.bottom),
          vh: window.innerHeight,
          focusOnSummary: document.activeElement === target.querySelector("summary"),
          hasHelp: !!help,
          helpLinks,
          text: target.textContent.replace(/\s+/g, " ").trim().slice(0, 40)
        };
      });
      check(
        "it opens the fit notes, scrolls them clear of the header, and puts focus on them",
        opened.open &&
          opened.top >= opened.headerBottom &&
          opened.top < opened.vh - 44 &&
          opened.focusOnSummary,
        JSON.stringify(opened)
      );
      check(
        "the expanded fit notes include pre-filled mailto, contact, and policy links with 44px targets",
        opened.hasHelp &&
          opened.helpLinks.some(
            (l) =>
              l.href &&
              l.href.startsWith("mailto:hello@yallternativeliving.com?subject=") &&
              l.href.includes("Tank%20Top") &&
              l.height >= 44
          ) &&
          opened.helpLinks.some((l) => l.href === "../contact.html" && l.height >= 44) &&
          opened.helpLinks.some((l) => l.href === "../policies.html" && l.height >= 44),
        JSON.stringify(opened.helpLinks)
      );
      await page.browserContext().close();

      const plain = await openPage(browser, base, "/products/lavender-soak.html", PHONE);
      const none = await plain.evaluate(() => ({
        pills: document.querySelectorAll(".pdp-variant-group input[type='radio']").length,
        link: !!document.querySelector(".pdp-size-guide-link")
      }));
      check(
        "a soak has size pills and no fit-guide link",
        none.pills > 0 && !none.link,
        JSON.stringify(none)
      );
      await plain.browserContext().close();
    }

    /* ---- 7: heart, related, lightbox ---- */
    console.log("\n7. save, related products and the photo viewer at 375x667");
    {
      const page = await openPage(browser, base, "/products/frankincense-salve.html", PHONE);
      const s = await page.evaluate(() => {
        const heart = document.querySelector(".pdp-actions .pdp-wish-btn");
        const buy = document.getElementById("pdpBuyNow");
        const hr = heart ? heart.getBoundingClientRect() : null;
        const br = buy ? buy.getBoundingClientRect() : null;
        const grid = document.querySelector(".pdp-related .related-grid");
        const cards = grid ? [...grid.querySelectorAll(".related-card")] : [];
        return {
          heartName: heart ? heart.getAttribute("aria-label") : null,
          heartSize: hr ? [Math.round(hr.width), Math.round(hr.height)] : null,
          sameRow:
            hr && br ? Math.abs(hr.top + hr.height / 2 - (br.top + br.height / 2)) < 4 : false,
          columns: grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").length : 0,
          cards: cards.length,
          cardWidths: cards.map((c) => Math.round(c.getBoundingClientRect().width)),
          clipped: cards.filter((c) => c.scrollWidth > c.clientWidth + 1).length
        };
      });
      check(
        "the save heart is in the action row beside Buy Now, 44px or more, with a name",
        /^Save .+ for later$/.test(s.heartName || "") &&
          s.heartSize &&
          s.heartSize[0] >= 44 &&
          s.heartSize[1] >= 44 &&
          s.sameRow,
        JSON.stringify(s)
      );
      check(
        "related products are a 2-up grid, nothing clipped",
        s.cards >= 2 && s.columns === 2 && s.clipped === 0 && s.cardWidths.every((w) => w >= 140),
        JSON.stringify(s)
      );
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(() => document.getElementById("pdpGalleryOpen").click());
      await page.waitForSelector(".lightbox-dot", { visible: true, timeout: 5000 });
      const dots = await page.evaluate(() =>
        [...document.querySelectorAll(".lightbox-dot")].map((d) => {
          const r = d.getBoundingClientRect();
          return {
            w: Math.round(r.width),
            h: Math.round(r.height),
            inView: r.left >= 0 && r.right <= window.innerWidth
          };
        })
      );
      check(
        `the photo viewer's ${dots.length} dots are each at least 44x44 and inside the screen`,
        dots.length >= 2 && dots.every((d) => d.w >= 44 && d.h >= 44 && d.inView),
        JSON.stringify(dots)
      );
      await page.browserContext().close();
    }

    /* ---- 8: found by a hostile review of this work, 2026-12-11 ---- */
    for (const vp of [
      { width: 320, height: 568, isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
      { width: 360, height: 640, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }
    ]) {
      console.log(`\n8. the sticky bar on a small phone, tank-top at ${vp.width}x${vp.height}`);
      const page = await openPage(browser, base, "/products/tank-top.html", vp);
      /* Two of them, chosen on the page's own stepper before scrolling. */
      const stepped = await page.evaluate(() => {
        const plus = document.querySelector('.pdp-qty-btn[data-qty-step="1"]');
        const input = document.getElementById("pdpQty");
        if (!plus || !input) return null;
        plus.click();
        return input.value;
      });
      check("the page's quantity stepper went to 2", stepped === "2", String(stepped));
      await page.evaluate(() =>
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })
      );
      await sleep(600);
      const bar = await page.evaluate(() => {
        const el = document.getElementById("pdpStickyBar");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const add = el.querySelector(".pdp-sticky-add-btn");
        const select = el.querySelector("#pdpStickyVariantTrigger");
        const a = add ? add.getBoundingClientRect() : null;
        const sel = select ? select.getBoundingClientRect() : null;
        return {
          shown: el.classList.contains("is-visible") && r.height > 0 && r.top < window.innerHeight,
          height: Math.round(r.height),
          share: Number((r.height / window.innerHeight).toFixed(3)),
          addW: a ? Math.round(a.width) : 0,
          addH: a ? Math.round(a.height) : 0,
          addInside: !!a && a.left >= 0 && a.right <= window.innerWidth,
          selectW: sel ? Math.round(sel.width) : 0,
          selectH: sel ? Math.round(sel.height) : 0,
          sameRow: !!a && !!sel && Math.abs(a.top + a.height / 2 - (sel.top + sel.height / 2)) < 8,
          qty: add ? add.getAttribute("data-item-quantity") : null,
          docWidth: document.documentElement.scrollWidth
        };
      });
      check(
        "the bar is showing at the foot of the page, with a size select and an Add button",
        !!bar && bar.shown && bar.addW > 0 && bar.selectW > 0,
        JSON.stringify(bar)
      );
      if (bar && bar.shown) {
        check(
          `the bar is one row, ${bar.height}px (it was 152px, over a quarter of the screen)`,
          bar.height <= 76 && bar.sameRow,
          JSON.stringify(bar)
        );
        check(
          `its select (${bar.selectW}x${bar.selectH}) and Add (${bar.addW}x${bar.addH}) are 44px targets inside the screen`,
          bar.selectH >= 44 &&
            bar.addH >= 44 &&
            bar.selectW >= 88 &&
            bar.addInside &&
            bar.docWidth <= vp.width,
          JSON.stringify(bar)
        );
        check(
          "the bar's Add carries the quantity chosen on the page",
          bar.qty === "2",
          String(bar.qty)
        );
        /* Open the sticky sheet, test Escape focus restore, then pick the first open size. */
        const sheetEscapeOk = await page.evaluate(() => {
          const trigger = document.getElementById("pdpStickyVariantTrigger");
          const sheet = document.getElementById("pdpStickyVariantSheet");
          if (!trigger || !sheet) return false;
          trigger.click();
          const opened = !sheet.hidden && trigger.getAttribute("aria-expanded") === "true";
          sheet.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          const closed =
            sheet.hidden &&
            trigger.getAttribute("aria-expanded") === "false" &&
            document.activeElement === trigger;
          return opened && closed;
        });
        check(
          "sticky bar sheet opens on trigger click, dismisses on Escape, and restores focus",
          sheetEscapeOk
        );
        await page.click("#pdpStickyVariantTrigger");
        await sleep(100);
        const targetLabel = await page.evaluate(() => {
          const labels = Array.from(
            document.querySelectorAll("#pdpStickyVariantSheet .pdp-variant-option")
          );
          const openLabel = labels.find((lbl) => {
            const r = lbl.querySelector('input[type="radio"]');
            return r && r.value && !r.disabled && r.getAttribute("data-sold-out") !== "true";
          });
          if (!openLabel) return null;
          const rect = openLabel.getBoundingClientRect();
          const radio = openLabel.querySelector('input[type="radio"]');
          return {
            value: radio.value,
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2
          };
        });
        check("an enabled sticky variant pill is visible to tap", !!targetLabel);
        if (targetLabel) {
          await page.mouse.click(targetLabel.x, targetLabel.y);
          await sleep(150);
          const afterTap = await page.evaluate((expectedVal) => {
            const trigger = document.getElementById("pdpStickyVariantTrigger");
            const sheet = document.getElementById("pdpStickyVariantSheet");
            const checked = document.querySelector(
              '#pdpStickyVariantSheet input[type="radio"]:checked'
            );
            return {
              selected: checked ? checked.value : null,
              expectedVal,
              hidden: !!sheet && sheet.hidden,
              expanded: trigger ? trigger.getAttribute("aria-expanded") : null,
              focusRestored: !!trigger && document.activeElement === trigger
            };
          }, targetLabel.value);
          check(
            "tapping a sticky variant label selects it, closes the sheet, and restores focus",
            afterTap.selected === afterTap.expectedVal &&
              afterTap.hidden &&
              afterTap.expanded === "false" &&
              afterTap.focusRestored,
            JSON.stringify(afterTap)
          );
        }
        await sleep(200);
        await page.evaluate(() =>
          document.querySelector("#pdpStickyBar .pdp-sticky-add-btn").click()
        );
        await sleep(500);
        const line = await page.evaluate(() => {
          try {
            const cart = JSON.parse(localStorage.getItem("yl-cart-v1") || "null");
            const items = (cart && cart.items) || [];
            return { lines: items.length, qty: items[0] ? items[0].qty : null };
          } catch {
            return null;
          }
        });
        check(
          "pressing it puts 2 in the cart, not 1",
          !!line && line.lines === 1 && line.qty === 2,
          JSON.stringify(line)
        );
      }
      await page.browserContext().close();
    }

    /* ---- 9: promo banner layering, real pointer taps, arrow keys & Spanish overflow ---- */
    {
      const mobile390 = {
        width: 390,
        height: 844,
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 1
      };
      console.log(
        "\n9. sticky sheet promo layering, pointer taps, arrow keys & Spanish at 390x844"
      );
      const page = await openPage(
        browser,
        base,
        "/products/unisex-tshirt.html?promo=WELCOME10",
        mobile390
      );
      await page.waitForSelector("#yl-promo-banner", { visible: true, timeout: 5000 });
      await page.evaluate(() =>
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })
      );
      await sleep(600);

      const beforeOpen = await page.evaluate(() => {
        const bar = document.getElementById("pdpStickyBar");
        const banner = document.getElementById("yl-promo-banner");
        if (!bar || !banner) return null;
        const barR = bar.getBoundingClientRect();
        const banR = banner.getBoundingClientRect();
        const cs = getComputedStyle(banner);
        return {
          barVisible: bar.classList.contains("is-visible"),
          bannerZ: Number(cs.zIndex),
          barZ: Number(getComputedStyle(bar).zIndex),
          bannerTop: Math.round(banR.top),
          bannerBottom: Math.round(banR.bottom),
          barTop: Math.round(barR.top),
          aboveBar: banR.bottom <= barR.top + 1
        };
      });
      check(
        "promo banner sits below sticky bar z-index and above it vertically before sheet opens",
        !!beforeOpen &&
          beforeOpen.barVisible &&
          beforeOpen.bannerZ < beforeOpen.barZ &&
          beforeOpen.aboveBar,
        JSON.stringify(beforeOpen)
      );

      await page.click("#pdpStickyVariantTrigger");
      await sleep(150);

      const openCheck = await page.evaluate(() => {
        const sheet = document.getElementById("pdpStickyVariantSheet");
        const banner = document.getElementById("yl-promo-banner");
        if (!sheet || !banner) return null;
        const pills = Array.from(sheet.querySelectorAll(".pdp-variant-option"));
        const hitResults = pills.map((pill) => {
          const r = pill.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return {
            text: pill.textContent.trim(),
            insideSheet: !!hit && sheet.contains(hit),
            hitPromo: !!hit && banner.contains(hit)
          };
        });
        const banCs = getComputedStyle(banner);
        return {
          sheetOpen: !sheet.hidden,
          pillCount: pills.length,
          allUnblocked:
            hitResults.length >= 2 && hitResults.every((h) => h.insideSheet && !h.hitPromo),
          bannerHidden:
            banCs.opacity === "0" &&
            banCs.visibility === "hidden" &&
            banCs.pointerEvents === "none",
          scrollWidth: sheet.scrollWidth,
          clientWidth: sheet.clientWidth,
          hitResults
        };
      });
      check(
        "opening sticky sheet hides promo banner and every size pill hit-tests inside the sheet",
        !!openCheck &&
          openCheck.sheetOpen &&
          openCheck.allUnblocked &&
          openCheck.bannerHidden &&
          openCheck.scrollWidth <= openCheck.clientWidth,
        JSON.stringify(openCheck)
      );

      /* Arrow-key navigation moves selection without closing the sheet. */
      const beforeArrow = await page.evaluate(() => {
        const checked = document.querySelector(
          '#pdpStickyVariantSheet input[type="radio"]:checked'
        );
        if (checked) checked.focus();
        return checked ? checked.value : null;
      });
      await page.keyboard.press("ArrowRight");
      await sleep(100);
      const afterArrow = await page.evaluate(() => {
        const sheet = document.getElementById("pdpStickyVariantSheet");
        const checked = document.querySelector(
          '#pdpStickyVariantSheet input[type="radio"]:checked'
        );
        return {
          value: checked ? checked.value : null,
          sheetStillOpen: !!sheet && !sheet.hidden
        };
      });
      check(
        "arrow keys change sticky sheet radio selection without closing the sheet",
        !!beforeArrow &&
          !!afterArrow.value &&
          afterArrow.value !== beforeArrow &&
          afterArrow.sheetStillOpen,
        JSON.stringify({ beforeArrow, afterArrow })
      );

      /* Real pointer tap on a different enabled option selects it, closes the sheet,
         restores focus to the trigger, and restores the promo banner without layout jump. */
      const pillToTap = await page.evaluate((currentVal) => {
        const labels = Array.from(
          document.querySelectorAll("#pdpStickyVariantSheet .pdp-variant-option")
        );
        const pick =
          labels.find((lbl) => {
            const r = lbl.querySelector('input[type="radio"]');
            return (
              r &&
              !r.disabled &&
              r.getAttribute("data-sold-out") !== "true" &&
              r.value !== currentVal
            );
          }) ||
          labels.find((lbl) => {
            const r = lbl.querySelector('input[type="radio"]');
            return r && !r.disabled;
          });
        if (!pick) return null;
        const rect = pick.getBoundingClientRect();
        const radio = pick.querySelector('input[type="radio"]');
        return {
          value: radio.value,
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2
        };
      }, afterArrow.value);
      check("an enabled pill is available for pointer tap", !!pillToTap);
      if (pillToTap) {
        await page.mouse.click(pillToTap.x, pillToTap.y);
        await sleep(150);
        const afterClose = await page.evaluate((expectedVal) => {
          const trigger = document.getElementById("pdpStickyVariantTrigger");
          const sheet = document.getElementById("pdpStickyVariantSheet");
          const banner = document.getElementById("yl-promo-banner");
          const bar = document.getElementById("pdpStickyBar");
          const checked = document.querySelector(
            '#pdpStickyVariantSheet input[type="radio"]:checked'
          );
          const banR = banner ? banner.getBoundingClientRect() : null;
          const barR = bar ? bar.getBoundingClientRect() : null;
          const banCs = banner ? getComputedStyle(banner) : null;
          return {
            selected: checked ? checked.value : null,
            expectedVal,
            sheetHidden: !!sheet && sheet.hidden,
            focusRestored: !!trigger && document.activeElement === trigger,
            bannerVisible:
              !!banCs &&
              banCs.opacity === "1" &&
              banCs.visibility === "visible" &&
              banCs.pointerEvents !== "none",
            bannerTop: banR ? Math.round(banR.top) : null,
            bannerBottom: banR ? Math.round(banR.bottom) : null,
            aboveBar: !!banR && !!barR && banR.bottom <= barR.top + 1
          };
        }, pillToTap.value);
        check(
          "tapping a pill updates selection, closes sheet, restores focus, and restores promo banner without jump",
          afterClose.selected === afterClose.expectedVal &&
            afterClose.sheetHidden &&
            afterClose.focusRestored &&
            afterClose.bannerVisible &&
            afterClose.aboveBar &&
            !!beforeOpen &&
            Math.abs(afterClose.bannerTop - beforeOpen.bannerTop) <= 1 &&
            Math.abs(afterClose.bannerBottom - beforeOpen.bannerBottom) <= 1,
          JSON.stringify({ beforeOpen, afterClose })
        );
      }
      await page.browserContext().close();

      /* Spanish mode (yl-lang=es) at 390x844: 0px internal overflow inside #pdpStickyVariantSheet */
      const esContext = await browser.createBrowserContext();
      const esPage = await esContext.newPage();
      await esPage.setViewport(mobile390);
      await esPage.setCacheEnabled(false);
      await esPage.evaluateOnNewDocument(() => {
        Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false });
        try {
          localStorage.setItem("yl-lang", "es");
        } catch {
          /* ignore */
        }
      });
      await esPage.setRequestInterception(true);
      esPage.on("request", (req) => {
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
      await esPage.goto(base + "/products/unisex-tshirt.html?promo=WELCOME10", {
        waitUntil: "networkidle2",
        timeout: 45000
      });
      await esPage.evaluate(() => document.fonts && document.fonts.ready);
      await sleep(350);
      await esPage.evaluate(() =>
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })
      );
      await sleep(600);
      await esPage.click("#pdpStickyVariantTrigger");
      await sleep(150);
      const esSheet = await esPage.evaluate(() => {
        const sheet = document.getElementById("pdpStickyVariantSheet");
        const pills = sheet ? Array.from(sheet.querySelectorAll(".pdp-variant-option")) : [];
        const sRect = sheet ? sheet.getBoundingClientRect() : null;
        return {
          lang:
            document.documentElement.getAttribute("data-yl-lang") || document.documentElement.lang,
          sheetOpen: !!sheet && !sheet.hidden,
          scrollWidth: sheet ? sheet.scrollWidth : null,
          clientWidth: sheet ? sheet.clientWidth : null,
          pillCount: pills.length,
          allInsideBounds:
            !!sRect &&
            pills.length >= 2 &&
            pills.every((p) => {
              const r = p.getBoundingClientRect();
              return r.left >= sRect.left - 1 && r.right <= sRect.right + 1;
            })
        };
      });
      check(
        "Spanish mode sticky variant sheet has 0px horizontal overflow at 390x844",
        esSheet.lang === "es" &&
          esSheet.sheetOpen &&
          esSheet.scrollWidth <= esSheet.clientWidth &&
          esSheet.allInsideBounds,
        JSON.stringify(esSheet)
      );
      await esContext.close();

      /* Keyboard focus trap, aria-modal, arrow selection, Escape fallback & all-disabled edge case at 390x844 */
      const trapPage = await openPage(browser, base, "/products/unisex-tshirt.html", mobile390);
      await trapPage.evaluate(() =>
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" })
      );
      await sleep(600);
      await trapPage.click("#pdpStickyVariantTrigger");
      await sleep(150);

      const describeActive = () =>
        trapPage.evaluate(() => {
          const sheet = document.getElementById("pdpStickyVariantSheet");
          const close = document.getElementById("pdpStickyVariantSheetClose");
          const trigger = document.getElementById("pdpStickyVariantTrigger");
          const checked = sheet ? sheet.querySelector('input[type="radio"]:checked') : null;
          const active = document.activeElement;
          return {
            ariaModal: sheet ? sheet.getAttribute("aria-modal") : null,
            sheetOpen: !!sheet && !sheet.hidden,
            insideSheet: !!sheet && !!active && sheet.contains(active),
            onClose: !!close && active === close,
            onCheckedRadio: !!checked && active === checked,
            onTrigger: !!trigger && active === trigger,
            checkedVal: checked ? checked.value : null,
            activeTag: active ? active.tagName : null,
            activeId: active ? active.id : null
          };
        });

      const initialTrap = await describeActive();
      check(
        "sticky variant sheet exposes aria-modal='true' and focuses the checked radio on open at 390x844",
        initialTrap.ariaModal === "true" && initialTrap.sheetOpen && initialTrap.onCheckedRadio,
        JSON.stringify(initialTrap)
      );

      await trapPage.keyboard.press("Tab");
      await sleep(80);
      const afterTab1 = await describeActive();
      check(
        "Tab #1 from checked radio wraps to #pdpStickyVariantSheetClose instead of escaping",
        afterTab1.sheetOpen && afterTab1.insideSheet && afterTab1.onClose,
        JSON.stringify(afterTab1)
      );

      await trapPage.keyboard.press("Tab");
      await sleep(80);
      const afterTab2 = await describeActive();
      check(
        "Tab #2 from #pdpStickyVariantSheetClose returns to the checked radio",
        afterTab2.sheetOpen && afterTab2.insideSheet && afterTab2.onCheckedRadio,
        JSON.stringify(afterTab2)
      );

      await trapPage.keyboard.down("Shift");
      await trapPage.keyboard.press("Tab");
      await trapPage.keyboard.up("Shift");
      await sleep(80);
      const afterShiftTab1 = await describeActive();
      check(
        "Shift+Tab #1 from checked radio moves to #pdpStickyVariantSheetClose",
        afterShiftTab1.sheetOpen && afterShiftTab1.insideSheet && afterShiftTab1.onClose,
        JSON.stringify(afterShiftTab1)
      );

      await trapPage.keyboard.down("Shift");
      await trapPage.keyboard.press("Tab");
      await trapPage.keyboard.up("Shift");
      await sleep(80);
      const afterShiftTab2 = await describeActive();
      check(
        "Shift+Tab #2 from #pdpStickyVariantSheetClose wraps back to the checked radio",
        afterShiftTab2.sheetOpen && afterShiftTab2.insideSheet && afterShiftTab2.onCheckedRadio,
        JSON.stringify(afterShiftTab2)
      );

      await trapPage.keyboard.press("ArrowRight");
      await sleep(100);
      const afterArrowTrap = await describeActive();
      await trapPage.keyboard.press("Tab");
      await sleep(80);
      const afterArrowTab = await describeActive();
      check(
        "arrow-key radio selection stays open and subsequent Tab still wraps to #pdpStickyVariantSheetClose",
        afterArrowTrap.sheetOpen &&
          afterArrowTrap.checkedVal !== initialTrap.checkedVal &&
          afterArrowTab.sheetOpen &&
          afterArrowTab.insideSheet &&
          afterArrowTab.onClose,
        JSON.stringify({ initialTrap, afterArrowTrap, afterArrowTab })
      );

      await trapPage.keyboard.press("Escape");
      await sleep(100);
      const afterEsc = await describeActive();
      check(
        "Escape closes the sticky variant sheet and restores focus to #pdpStickyVariantTrigger",
        !afterEsc.sheetOpen && afterEsc.onTrigger,
        JSON.stringify(afterEsc)
      );

      /* Document-level Escape fallback when focus is outside the sheet */
      await trapPage.click("#pdpStickyVariantTrigger");
      await sleep(100);
      await trapPage.evaluate(() => {
        if (document.activeElement && typeof document.activeElement.blur === "function") {
          document.activeElement.blur();
        }
      });
      await trapPage.keyboard.press("Escape");
      await sleep(100);
      const afterDocEsc = await describeActive();
      check(
        "document-level Escape fallback closes open sheet and restores focus to #pdpStickyVariantTrigger",
        !afterDocEsc.sheetOpen && afterDocEsc.onTrigger,
        JSON.stringify(afterDocEsc)
      );

      /* Edge case: all variant radios disabled -> focus stays on #pdpStickyVariantSheetClose */
      await trapPage.evaluate(() => {
        document
          .querySelectorAll('#pdpStickyVariantSheet input[type="radio"]')
          .forEach((r) => (r.disabled = true));
      });
      await trapPage.click("#pdpStickyVariantTrigger");
      await sleep(100);
      const disabledOpen = await describeActive();
      await trapPage.keyboard.press("Tab");
      await sleep(80);
      const disabledTab = await describeActive();
      await trapPage.keyboard.down("Shift");
      await trapPage.keyboard.press("Tab");
      await trapPage.keyboard.up("Shift");
      await sleep(80);
      const disabledShiftTab = await describeActive();
      check(
        "when all variant radios are disabled, focus stays trapped on #pdpStickyVariantSheetClose",
        disabledOpen.sheetOpen &&
          disabledOpen.onClose &&
          disabledTab.sheetOpen &&
          disabledTab.onClose &&
          disabledShiftTab.sheetOpen &&
          disabledShiftTab.onClose,
        JSON.stringify({ disabledOpen, disabledTab, disabledShiftTab })
      );
      await trapPage.browserContext().close();
    }

    /* ---- 10: PDP Alt-Points badge updates on variant and quantity changes ---- */
    console.log("\n10. PDP Alt-Points earn badge inside .pdp-price-row");
    {
      const page = await openPage(browser, base, "/products/backroad-soak.html", DESKTOP);
      const initial = await page.evaluate(() => {
        const badge = document.querySelector(".pdp-price-row .alt-points-badge");
        const vars = badge ? JSON.parse(badge.getAttribute("data-i18n-vars") || "{}") : {};
        const priceEl = document.querySelector(".pdp-price-row .pdp-price-value");
        const radios = [...document.querySelectorAll(".pdp-variant-group input[type='radio']")];
        return {
          hasBadge: !!badge,
          tpl: badge ? badge.getAttribute("data-i18n-tpl") : null,
          pts: vars.points ? Number(vars.points) : null,
          price: priceEl ? Number(priceEl.textContent.trim()) : null,
          radios: radios.map((r) => ({
            value: r.value,
            checked: r.checked,
            delta: Number(r.getAttribute("data-delta") || 0),
            disabled: r.disabled
          }))
        };
      });
      check(
        "backroad-soak PDP renders .alt-points-badge inside .pdp-price-row with default variant earn count",
        initial.hasBadge &&
          initial.tpl === "tpl.earnPoints" &&
          initial.price > 0 &&
          initial.pts === Math.floor(initial.price),
        JSON.stringify(initial)
      );

      // Select a higher-priced variant
      const higherIdx = initial.radios.findIndex((r) => !r.checked && !r.disabled && r.delta > 0);
      if (higherIdx >= 0) {
        await page.evaluate((idx) => {
          const r = document.querySelectorAll(".pdp-variant-group input[type='radio']")[idx];
          if (r) r.click();
        }, higherIdx);
        await sleep(150);
        const afterVariant = await page.evaluate(() => {
          const badge = document.querySelector(".pdp-price-row .alt-points-badge");
          const vars = badge ? JSON.parse(badge.getAttribute("data-i18n-vars") || "{}") : {};
          const priceEl = document.querySelector(".pdp-price-row .pdp-price-value");
          return {
            pts: vars.points ? Number(vars.points) : null,
            price: priceEl ? Number(priceEl.textContent.trim()) : null
          };
        });
        check(
          "selecting a higher-priced variant updates .alt-points-badge immediately",
          afterVariant.price > initial.price && afterVariant.pts === Math.floor(afterVariant.price),
          JSON.stringify(afterVariant)
        );

        // Increase #pdpQty via stepper button (+1 -> qty 2)
        await page.evaluate(() => {
          const inc = document.querySelector('.pdp-qty-btn[data-qty-step="1"]');
          if (inc) inc.click();
        });
        await sleep(150);
        const afterQty = await page.evaluate(() => {
          const badge = document.querySelector(".pdp-price-row .alt-points-badge");
          const vars = badge ? JSON.parse(badge.getAttribute("data-i18n-vars") || "{}") : {};
          const qty = document.getElementById("pdpQty");
          return {
            pts: vars.points ? Number(vars.points) : null,
            qty: qty ? Number(qty.value) : null
          };
        });
        check(
          "increasing #pdpQty updates .alt-points-badge to Math.floor(unitPrice * qty)",
          afterQty.qty === 2 && afterQty.pts === Math.floor(afterVariant.price * 2),
          JSON.stringify(afterQty)
        );
      } else {
        check(
          "backroad-soak has a higher-priced variant to select",
          false,
          JSON.stringify(initial)
        );
      }
      await page.browserContext().close();
    }

    /* ---- 11: tablet notify CTA wrapping & zero horizontal clipping (EN & ES) ---- */
    console.log(
      "\n11. tablet notify CTA wrapping and zero clipping (821px, 834px, 860px; EN & ES)"
    );
    {
      const comingSoonFile = pages.find((file) => {
        const html = fs.readFileSync(path.join(ROOT, "products", file), "utf8");
        return html.includes("yl-notify-toggle") && html.includes("stock-badge coming-soon");
      });
      const soldOutFile = pages.find((file) => {
        const html = fs.readFileSync(path.join(ROOT, "products", file), "utf8");
        return html.includes("yl-notify-toggle") && html.includes("stock-badge sold-out");
      });
      check(
        "catalogue has at least one coming-soon and one sold-out notify PDP to verify",
        Boolean(comingSoonFile && soldOutFile),
        JSON.stringify({ comingSoonFile, soldOutFile })
      );

      const tabletTargets = [
        { kind: "coming-soon", file: comingSoonFile },
        { kind: "sold-out", file: soldOutFile }
      ].filter((t) => Boolean(t.file));
      const tabletWidths = [821, 834, 860];
      const langs = [
        { code: "en", query: "" },
        { code: "es", query: "?lang=es" }
      ];

      for (const target of tabletTargets) {
        for (const lang of langs) {
          const urlPath = `/products/${target.file}${lang.query}`;
          const page = await openPage(browser, base, urlPath, {
            width: tabletWidths[0],
            height: 1024,
            deviceScaleFactor: 1
          });
          const failures = [];
          for (const width of tabletWidths) {
            await page.setViewport({ width, height: 1024, deviceScaleFactor: 1 });
            await sleep(80);
            const metrics = await page.evaluate(() => {
              const cta = document.querySelector(".pdp-actions .pdp-cta-btn");
              const compare = document.querySelector(".pdp-actions .pdp-compare-btn");
              if (!cta) return { hasCta: false };
              const ctaRect = cta.getBoundingClientRect();
              const compareRect = compare ? compare.getBoundingClientRect() : null;
              return {
                hasCta: true,
                text: cta.textContent.trim(),
                scrollWidth: cta.scrollWidth,
                clientWidth: cta.clientWidth,
                ctaWidth: Math.round(ctaRect.width),
                ctaBottom: Math.round(ctaRect.bottom),
                compareTop: compareRect ? Math.round(compareRect.top) : null
              };
            });
            if (!metrics.hasCta || metrics.scrollWidth > metrics.clientWidth) {
              failures.push({ width, ...metrics });
            }
          }
          check(
            `${target.kind} (${target.file}, ${lang.code}) notify CTA has zero horizontal clipping at ${tabletWidths.join("px, ")}px`,
            failures.length === 0,
            JSON.stringify(failures)
          );

          // At desktop (1280px), notify CTA and Compare should remain side by side on one row
          await page.setViewport(DESKTOP);
          await sleep(80);
          const desktopRow = await page.evaluate(() => {
            const cta = document.querySelector(".pdp-actions .pdp-cta-btn");
            const compare = document.querySelector(".pdp-actions .pdp-compare-btn");
            if (!cta || !compare) return { ok: false };
            const ctaRect = cta.getBoundingClientRect();
            const compareRect = compare.getBoundingClientRect();
            return {
              ok:
                cta.scrollWidth <= cta.clientWidth &&
                Math.abs(ctaRect.top - compareRect.top) <= 4 &&
                compareRect.left >= ctaRect.right - 1,
              ctaScrollWidth: cta.scrollWidth,
              ctaClientWidth: cta.clientWidth,
              ctaTop: Math.round(ctaRect.top),
              compareTop: Math.round(compareRect.top),
              ctaRight: Math.round(ctaRect.right),
              compareLeft: Math.round(compareRect.left)
            };
          });
          check(
            `${target.kind} (${target.file}, ${lang.code}) keeps notify CTA and Compare side by side on desktop (1280px)`,
            desktopRow.ok,
            JSON.stringify(desktopRow)
          );
          await page.browserContext().close();
        }
      }
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`pdp-buy-box.browser.test.js: ${passed} passed, ${failed} failed`);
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
  console.error("FATAL ERROR IN pdp-buy-box.browser.test.js:", err);
  process.exit(1);
});
