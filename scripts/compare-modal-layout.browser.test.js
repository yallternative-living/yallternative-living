/**
 * @fileoverview Cross-viewport Playwright regression suite for the Product
 * Comparison modal (#ylCompareModal):
 *   1. Single scroll viewport (#ylCompareModalBody direct child of dialog) with
 *      scrollHeight > clientHeight across 1440x900, 1280x800, 768x1024,
 *      390x844, and 640x360 viewports in English and Spanish.
 *   2. Real wheel scrolling advances scrollTop > 0 and scrolling to the bottom
 *      completely reveals the Rating and Action rows without header overlap.
 *   3. Sticky column headers (thead th) stay pinned while scrolling vertically
 *      on standard viewports, unstick vertically on short viewports (<= 500px
 *      height) while keeping horizontal pinning on thead th:first-child, and
 *      the top-left corner cell stacks above sticky row headers (tbody th)
 *      during horizontal scroll.
 *   4. Zero bounding-box overlap between thumbnail link, a.yl-compare-prod-name,
 *      and button.yl-compare-remove-btn, with aligned Remove button baselines.
 *   5. Touch-friendly control sizing (>= 44px) on mobile viewports, plus
 *      backdrop click and Escape dismissal.
 *
 * Run: node scripts/compare-modal-layout.browser.test.js
 * Optional screenshots: YL_SCREENSHOT_DIR=/tmp node scripts/compare-modal-layout.browser.test.js
 */
"use strict";

const path = require("path");
const { chromium } = require("playwright");
const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
const { startStaticServer } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const SCREENSHOT_DIR = process.env.YL_SCREENSHOT_DIR || "";

const VIEWPORTS = [
  { name: "desktop-1440", width: 1440, height: 900, mobile: false },
  { name: "desktop-1280", width: 1280, height: 800, mobile: false },
  { name: "tablet-768", width: 768, height: 1024, mobile: false },
  { name: "mobile-390", width: 390, height: 844, mobile: true },
  { name: "mobile-landscape-640", width: 640, height: 360, mobile: true }
];

const LOCALES = ["en", "es"];

let passed = 0;
let failed = 0;
const errors = [];

function check(desc, ok, detail) {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ ${desc}${detail !== undefined ? " -- " + JSON.stringify(detail) : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

async function createOfflineContext(browser, baseUrl, { width, height, mobile, lang, theme }) {
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: !!mobile,
    hasTouch: !!mobile
  });
  await context.addInitScript(
    ({ initialLang, initialTheme }) => {
      try {
        localStorage.clear();
        sessionStorage.clear();
        localStorage.setItem("yl-lang", initialLang);
        if (initialTheme) localStorage.setItem("yl-theme", initialTheme);
      } catch {
        /* ignore storage errors */
      }
    },
    { initialLang: lang, initialTheme: theme }
  );
  const page = await context.newPage();
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === baseUrl + "/sw.js") return route.abort("blockedbyclient");
    if (url.startsWith(baseUrl + "/api/")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    }
    if (url.startsWith(baseUrl) || url.startsWith("data:")) return route.continue();
    return route.abort("blockedbyclient");
  });
  return { context, page };
}

async function openCompareModalWithThreeProducts(page, baseUrl, lang) {
  await page.goto(baseUrl + "/shop.html", { waitUntil: "networkidle", timeout: 45000 });
  if (lang === "es") {
    await page.waitForFunction(() => document.documentElement.getAttribute("lang") === "es", null, {
      timeout: 15000
    });
  }
  await page.waitForFunction(
    () => document.querySelectorAll("#shopGrid .card-compare-btn").length >= 3,
    null,
    { timeout: 15000 }
  );
  const pickedCount = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll("#shopGrid .card[data-id]")).filter(
      (c) => !!c.querySelector(".card-compare-btn")
    );
    const withVariant = cards.filter((c) => !!c.querySelector(".card-variant-select"));
    const withoutVariant = cards.filter((c) => !c.querySelector(".card-variant-select"));
    const ordered = [...withVariant, ...withoutVariant].slice(0, 3);
    for (const card of ordered) {
      card.querySelector(".card-compare-btn").click();
    }
    return ordered.length;
  });
  await page.waitForSelector(".yl-compare-open-btn", { state: "visible", timeout: 10000 });
  await page.click(".yl-compare-open-btn");
  await page.waitForSelector("#ylCompareModal[open] .yl-compare-table thead th", {
    state: "visible",
    timeout: 10000
  });
  await page.waitForTimeout(150);
  return pickedCount;
}

async function verifyViewportLocale(browser, baseUrl, vp, lang, theme) {
  const label = `${vp.name} [${lang}${theme ? "/" + theme : ""}]`;
  console.log(`\nChecking ${label}`);
  const { context, page } = await createOfflineContext(browser, baseUrl, {
    width: vp.width,
    height: vp.height,
    mobile: vp.mobile,
    lang,
    theme
  });

  try {
    const picked = await openCompareModalWithThreeProducts(page, baseUrl, lang);
    check(`${label}: picked 3 products for comparison`, picked === 3, { picked });

    const structure = await page.evaluate(() => {
      const modal = document.getElementById("ylCompareModal");
      const head = modal && modal.querySelector(":scope > .yl-compare-modal-head");
      const body = modal && modal.querySelector(":scope > #ylCompareModalBody");
      const inner = modal && modal.querySelector(".yl-compare-modal-inner");
      const wrap = body && body.querySelector(".yl-compare-table-wrap");
      const bodyStyle = body ? getComputedStyle(body) : null;
      const wrapStyle = wrap ? getComputedStyle(wrap) : null;
      return {
        hasDirectHead: !!head,
        hasDirectBody: !!body,
        hasRemovedInnerWrapper: !inner,
        scrollHeight: body ? body.scrollHeight : 0,
        clientHeight: body ? body.clientHeight : 0,
        bodyOverflowY: bodyStyle ? bodyStyle.overflowY : "",
        wrapOverflowY: wrapStyle ? wrapStyle.overflowY : "",
        wrapPaddingTop: wrapStyle ? parseFloat(wrapStyle.paddingTop) : -1
      };
    });

    check(
      `${label}: modal head and #ylCompareModalBody are direct flex children without .yl-compare-modal-inner`,
      structure.hasDirectHead && structure.hasDirectBody && structure.hasRemovedInnerWrapper,
      structure
    );
    check(
      `${label}: #ylCompareModalBody is vertically scrollable (scrollHeight > clientHeight)`,
      structure.scrollHeight > structure.clientHeight &&
        structure.clientHeight > 0 &&
        (structure.bodyOverflowY === "auto" || structure.bodyOverflowY === "scroll") &&
        structure.wrapOverflowY === "visible" &&
        structure.wrapPaddingTop === 0,
      structure
    );

    // Modal header geometry check: 44x44px close button & zero heading overlap
    const modalHeadGeom = await page.evaluate(() => {
      const head = document.querySelector("#ylCompareModal > .yl-compare-modal-head");
      const heading = head && head.querySelector("h2");
      const closeBtn = head && head.querySelector(".yl-compare-modal-close");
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
      const headRect = rect(head);
      const headingRect = rect(heading);
      const closeRect = rect(closeBtn);
      const overlaps =
        !!(headingRect && closeRect) &&
        headingRect.left < closeRect.right - 0.5 &&
        headingRect.right > closeRect.left + 0.5 &&
        headingRect.top < closeRect.bottom - 0.5 &&
        headingRect.bottom > closeRect.top + 0.5;
      return {
        head: headRect,
        heading: headingRect,
        headingText: heading ? heading.textContent.trim() : "",
        close: closeRect,
        overlaps
      };
    });

    check(
      `${label}: .yl-compare-modal-close keeps full 44x44px touch target without overlapping heading`,
      !!(
        modalHeadGeom.head &&
        modalHeadGeom.heading &&
        modalHeadGeom.close &&
        modalHeadGeom.close.w >= 44 &&
        modalHeadGeom.close.h >= 44 &&
        !modalHeadGeom.overlaps &&
        modalHeadGeom.close.left >= modalHeadGeom.heading.right - 0.5 &&
        modalHeadGeom.close.right <= modalHeadGeom.head.right + 1
      ),
      modalHeadGeom
    );

    // Header geometry check: zero overlap & aligned Remove buttons
    const headerGeom = await page.evaluate(() => {
      const cols = Array.from(document.querySelectorAll("#ylCompareModal .yl-compare-col-head"));
      const overlaps = [];
      const removeTops = [];
      const removeBottoms = [];
      const removeHeights = [];
      const rectsOverlap = (a, b) =>
        a.left < b.right - 0.5 &&
        a.right > b.left + 0.5 &&
        a.top < b.bottom - 0.5 &&
        a.bottom > b.top + 0.5;

      for (let i = 0; i < cols.length; i++) {
        const col = cols[i];
        const imgLink = col.querySelector(":scope > a:first-child");
        const nameLink = col.querySelector("a.yl-compare-prod-name");
        const removeBtn = col.querySelector("button.yl-compare-remove-btn");
        if (!imgLink || !nameLink || !removeBtn) {
          overlaps.push({ col: i, missing: true });
          continue;
        }
        const ir = imgLink.getBoundingClientRect();
        const nr = nameLink.getBoundingClientRect();
        const rr = removeBtn.getBoundingClientRect();
        if (rectsOverlap(nr, rr)) {
          overlaps.push({ col: i, pair: "name-vs-remove", nr, rr });
        }
        if (rectsOverlap(ir, nr)) {
          overlaps.push({ col: i, pair: "img-vs-name", ir, nr });
        }
        if (rectsOverlap(ir, rr)) {
          overlaps.push({ col: i, pair: "img-vs-remove", ir, rr });
        }
        removeTops.push(rr.top);
        removeBottoms.push(rr.bottom);
        removeHeights.push(rr.height);
      }

      const topSpread = removeTops.length
        ? Math.max(...removeTops) - Math.min(...removeTops)
        : Infinity;
      const bottomSpread = removeBottoms.length
        ? Math.max(...removeBottoms) - Math.min(...removeBottoms)
        : Infinity;
      const minRemoveHeight = removeHeights.length ? Math.min(...removeHeights) : 0;

      return {
        colCount: cols.length,
        overlaps,
        topSpread,
        bottomSpread,
        minRemoveHeight
      };
    });

    check(
      `${label}: zero bounding-box overlap in .yl-compare-col-head across all ${headerGeom.colCount} columns`,
      headerGeom.colCount === 3 && headerGeom.overlaps.length === 0,
      headerGeom
    );
    check(
      `${label}: Remove buttons align along a shared horizontal baseline`,
      headerGeom.colCount === 3 && headerGeom.topSpread <= 1.5 && headerGeom.bottomSpread <= 1.5,
      { topSpread: headerGeom.topSpread, bottomSpread: headerGeom.bottomSpread }
    );
    const isShortViewport = vp.height <= 500;

    if (vp.mobile) {
      check(
        `${label}: Remove buttons meet 44px touch-target height on mobile`,
        headerGeom.minRemoveHeight >= 44,
        { minRemoveHeight: headerGeom.minRemoveHeight }
      );
      const mobileTouchTargets = await page.evaluate(() => {
        const diffToggle = document.getElementById("ylCompareDiffToggle");
        const thumbLinks = Array.from(
          document.querySelectorAll("#ylCompareModal .yl-compare-col-head > a:first-child")
        );
        const thumbRects = thumbLinks.map((el) => {
          const r = el.getBoundingClientRect();
          return {
            w: Math.round(r.width * 10) / 10,
            h: Math.round(r.height * 10) / 10
          };
        });
        const diffRect = diffToggle ? diffToggle.getBoundingClientRect() : null;
        return {
          diffToggleHeight: diffRect ? Math.round(diffRect.height * 10) / 10 : 0,
          thumbLinkCount: thumbRects.length,
          minThumbLinkWidth: thumbRects.length ? Math.min(...thumbRects.map((r) => r.w)) : 0,
          minThumbLinkHeight: thumbRects.length ? Math.min(...thumbRects.map((r) => r.h)) : 0,
          thumbRects
        };
      });
      check(
        `${label}: #ylCompareDiffToggle meets 44px touch-target height on mobile`,
        mobileTouchTargets.diffToggleHeight >= 44,
        mobileTouchTargets
      );
      check(
        `${label}: .yl-compare-col-head > a:first-child thumbnail links meet 44x44px touch targets on mobile`,
        mobileTouchTargets.thumbLinkCount === 3 &&
          mobileTouchTargets.minThumbLinkWidth >= 44 &&
          mobileTouchTargets.minThumbLinkHeight >= 44,
        mobileTouchTargets
      );
      if (isShortViewport) {
        const initialShortState = await page.evaluate(() => {
          const modal = document.getElementById("ylCompareModal");
          const body = document.getElementById("ylCompareModalBody");
          const bodyRect = body.getBoundingClientRect();
          const theadThs = Array.from(body.querySelectorAll(".yl-compare-table thead th"));
          const productThs = theadThs.slice(1);
          const firstRow = body.querySelector(".yl-compare-table tbody tr");
          const firstRowRect = firstRow ? firstRow.getBoundingClientRect() : null;
          const theadBottom = Math.max(...theadThs.map((th) => th.getBoundingClientRect().bottom));
          const closeBtn = modal.querySelector(".yl-compare-modal-close");
          const prodNames = Array.from(body.querySelectorAll("a.yl-compare-prod-name"));
          const variantSelects = Array.from(body.querySelectorAll(".yl-compare-variant-select"));
          const actionBtns = Array.from(
            body.querySelectorAll(".yl-compare-table tbody tr:last-child .btn-sm")
          );
          return {
            productThPositions: productThs.map((th) => getComputedStyle(th).position),
            theadBoxShadows: theadThs.map((th) => getComputedStyle(th).boxShadow),
            cornerPosition: theadThs[0] ? getComputedStyle(theadThs[0]).position : "",
            cornerTopStyle: theadThs[0] ? getComputedStyle(theadThs[0]).top : "",
            firstRowVisibleBelowHeader:
              !!firstRowRect &&
              firstRowRect.top >= theadBottom - 1 &&
              firstRowRect.bottom <= bodyRect.bottom + 1.5,
            closeHeight: closeBtn ? closeBtn.getBoundingClientRect().height : 0,
            prodNameCount: prodNames.length,
            minProdNameHeight: prodNames.length
              ? Math.min(...prodNames.map((el) => el.getBoundingClientRect().height))
              : 0,
            selectCount: variantSelects.length,
            minSelectHeight: variantSelects.length
              ? Math.min(...variantSelects.map((el) => el.getBoundingClientRect().height))
              : 0,
            minActionBtnHeight: actionBtns.length
              ? Math.min(...actionBtns.map((el) => el.getBoundingClientRect().height))
              : 0
          };
        });
        check(
          `${label}: short viewport unsticks product thead th vertically, clears sticky shadow, and keeps horizontal corner pin`,
          initialShortState.productThPositions.length === 3 &&
            initialShortState.productThPositions.every((p) => p === "static") &&
            initialShortState.theadBoxShadows.every((s) => s === "none") &&
            initialShortState.cornerPosition === "sticky" &&
            initialShortState.cornerTopStyle === "auto",
          initialShortState
        );
        check(
          `${label}: initial short-viewport render exposes first comparison row without header overlap`,
          initialShortState.firstRowVisibleBelowHeader,
          initialShortState
        );
        check(
          `${label}: short viewport preserves 44px touch targets on close, product links, variant selects, and action buttons`,
          initialShortState.closeHeight >= 44 &&
            initialShortState.prodNameCount === 3 &&
            initialShortState.minProdNameHeight >= 44 &&
            initialShortState.selectCount > 0 &&
            initialShortState.minSelectHeight >= 44 &&
            initialShortState.minActionBtnHeight >= 44,
          initialShortState
        );
      }
    }

    if (SCREENSHOT_DIR && isShortViewport) {
      const suffix = theme ? `${vp.name}-${lang}-${theme}` : `${vp.name}-${lang}`;
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `compare-modal-${suffix}-initial.png`)
      });
    }

    // Real mouse wheel scroll check
    const bodyBox = await page.locator("#ylCompareModalBody").boundingBox();
    check(
      `${label}: #ylCompareModalBody has visible bounding box`,
      !!bodyBox && bodyBox.height > 0
    );
    if (bodyBox) {
      await page.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
      await page.mouse.wheel(0, 320);
      await page
        .waitForFunction(
          () => {
            const body = document.getElementById("ylCompareModalBody");
            return !!body && body.scrollTop > 0;
          },
          null,
          { timeout: 3000 }
        )
        .catch(() => {});
    }
    const afterWheel = await page.evaluate(() => {
      const body = document.getElementById("ylCompareModalBody");
      return body ? body.scrollTop : 0;
    });
    check(`${label}: wheel scroll advances #ylCompareModalBody.scrollTop`, afterWheel > 0, {
      afterWheel
    });

    // Scroll to bottom and verify Rating & Action rows + sticky thead
    const bottomState = await page.evaluate(() => {
      const body = document.getElementById("ylCompareModalBody");
      body.scrollTop = body.scrollHeight;
      const bodyRect = body.getBoundingClientRect();
      const theadThs = Array.from(body.querySelectorAll(".yl-compare-table thead th"));
      const cornerTh = theadThs[0];
      const tbodyRows = Array.from(body.querySelectorAll(".yl-compare-table tbody tr"));
      const ratingRow = tbodyRows[tbodyRows.length - 2];
      const actionRow = tbodyRows[tbodyRows.length - 1];
      const ratingRect = ratingRow ? ratingRow.getBoundingClientRect() : null;
      const actionRect = actionRow ? actionRow.getBoundingClientRect() : null;
      const productThs = theadThs.slice(1);
      const theadBottom = Math.max(...theadThs.map((th) => th.getBoundingClientRect().bottom));
      const theadTops = theadThs.map((th) => th.getBoundingClientRect().top);
      const maxStickyDrift = Math.max(...theadTops.map((t) => Math.abs(t - bodyRect.top)));
      const cornerZ = cornerTh ? parseInt(getComputedStyle(cornerTh).zIndex, 10) || 0 : 0;
      const rowTh = tbodyRows[0] && tbodyRows[0].querySelector("th");
      const rowThZ = rowTh ? parseInt(getComputedStyle(rowTh).zIndex, 10) || 0 : 0;
      const theadPosition = cornerTh ? getComputedStyle(cornerTh).position : "";
      const productTheadPositions = productThs.map((th) => getComputedStyle(th).position);
      const visibleTopBound = Math.max(bodyRect.top, theadBottom);
      const actionButtons = actionRow
        ? Array.from(actionRow.querySelectorAll(".yl-add-item, a.btn")).map((el) => {
            const r = el.getBoundingClientRect();
            return {
              top: r.top,
              bottom: r.bottom,
              visibleBelowHeader: r.top >= visibleTopBound - 1 && r.bottom <= bodyRect.bottom + 1.5
            };
          })
        : [];
      return {
        scrollTop: body.scrollTop,
        bodyTop: bodyRect.top,
        bodyBottom: bodyRect.bottom,
        theadPosition,
        productTheadPositions,
        theadBottom,
        maxStickyDrift,
        cornerZ,
        rowThZ,
        ratingReachable:
          !!ratingRect &&
          ratingRect.top >= visibleTopBound - 1 &&
          ratingRect.bottom <= bodyRect.bottom + 1.5,
        actionReachable:
          !!actionRect &&
          actionRect.top >= visibleTopBound - 1 &&
          actionRect.bottom <= bodyRect.bottom + 1.5,
        actionButtonCount: actionButtons.length,
        allActionButtonsVisible:
          actionButtons.length > 0 && actionButtons.every((b) => b.visibleBelowHeader)
      };
    });

    if (isShortViewport) {
      check(
        `${label}: unstuck thead scrolls out of view at bottom scroll on short viewport`,
        bottomState.scrollTop > 0 &&
          bottomState.productTheadPositions.every((p) => p === "static") &&
          bottomState.theadBottom <= bottomState.bodyTop + 1.5,
        bottomState
      );
    } else {
      check(
        `${label}: sticky thead remains pinned at top of #ylCompareModalBody when scrolled to bottom`,
        bottomState.scrollTop > 0 &&
          bottomState.theadPosition === "sticky" &&
          bottomState.maxStickyDrift <= 2,
        bottomState
      );
    }
    check(
      `${label}: top-left corner th z-index (${bottomState.cornerZ}) sits above sticky row th (${bottomState.rowThZ})`,
      bottomState.cornerZ > bottomState.rowThZ,
      { cornerZ: bottomState.cornerZ, rowThZ: bottomState.rowThZ }
    );
    check(
      `${label}: Rating and Action rows (and buttons) are completely reachable at bottom scroll`,
      bottomState.ratingReachable &&
        bottomState.actionReachable &&
        bottomState.allActionButtonsVisible,
      bottomState
    );

    if (SCREENSHOT_DIR) {
      const suffix = theme ? `${vp.name}-${lang}-${theme}` : `${vp.name}-${lang}`;
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, `compare-modal-${suffix}-scrolled.png`)
      });
    }

    // Two-axis horizontal scroll check on mobile (or whenever scrollWidth > clientWidth)
    const horizState = await page.evaluate(() => {
      const body = document.getElementById("ylCompareModalBody");
      const canScrollX = body.scrollWidth > body.clientWidth + 2;
      if (!canScrollX) return { canScrollX: false };
      body.scrollLeft = body.scrollWidth;
      const bodyRect = body.getBoundingClientRect();
      const cornerRect = body
        .querySelector(".yl-compare-table thead th:first-child")
        .getBoundingClientRect();
      const rowThRects = Array.from(body.querySelectorAll(".yl-compare-table tbody th")).map((th) =>
        th.getBoundingClientRect()
      );
      const maxRowLeftDrift = Math.max(...rowThRects.map((r) => Math.abs(r.left - bodyRect.left)));
      return {
        canScrollX: true,
        scrollLeft: body.scrollLeft,
        cornerLeftDrift: Math.abs(cornerRect.left - bodyRect.left),
        cornerTopDrift: Math.abs(cornerRect.top - bodyRect.top),
        maxRowLeftDrift
      };
    });
    if (horizState.canScrollX || vp.requireHorizontalScroll) {
      const cornerTopOk = isShortViewport || horizState.cornerTopDrift <= 2;
      check(
        `${label}: two-axis scroll keeps corner th and sticky row labels pinned cleanly`,
        horizState.canScrollX === true &&
          horizState.scrollLeft > 0 &&
          horizState.cornerLeftDrift <= 2 &&
          cornerTopOk &&
          horizState.maxRowLeftDrift <= 2,
        horizState
      );
    }

    // Escape close check
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
    const closedByEsc = await page.evaluate(() => !document.querySelector("#ylCompareModal[open]"));
    check(`${label}: Escape closes #ylCompareModal`, closedByEsc);

    // Reopen and verify backdrop click-to-close (e.target === modal)
    await page.click(".yl-compare-open-btn");
    await page.waitForSelector("#ylCompareModal[open]", { state: "visible", timeout: 5000 });
    await page.mouse.click(4, 4);
    await page.waitForTimeout(100);
    const closedByBackdrop = await page.evaluate(
      () => !document.querySelector("#ylCompareModal[open]")
    );
    check(`${label}: backdrop click closes #ylCompareModal`, closedByBackdrop);
  } finally {
    await context.close();
  }
}

async function run() {
  const server = await startStaticServer({ root: ROOT });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let browser;

  try {
    const launchOpts = { headless: true };
    const execPath =
      process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || process.env.PLAYWRIGHT_EXECUTABLE_PATH;
    if (execPath) launchOpts.executablePath = execPath;
    browser = wrapBrowserWithErrorCollector(await chromium.launch(launchOpts));

    for (const vp of VIEWPORTS) {
      for (const lang of LOCALES) {
        const theme = vp.name === "desktop-1440" && lang === "en" ? "light" : "";
        await verifyViewportLocale(browser, baseUrl, vp, lang, theme);
      }
    }

    // Also verify dark theme explicitly at desktop-1440 EN, narrow mobile 320x568 ES for close-button flex-shrink regression, plus narrow short landscape (568x320) light theme where horizontal scroll is guaranteed
    await verifyViewportLocale(browser, baseUrl, VIEWPORTS[0], "en", "dark");
    await verifyViewportLocale(
      browser,
      baseUrl,
      { name: "mobile-320", width: 320, height: 568, mobile: true },
      "es",
      ""
    );
    await verifyViewportLocale(
      browser,
      baseUrl,
      {
        name: "mobile-short-narrow-568",
        width: 568,
        height: 320,
        mobile: true,
        requireHorizontalScroll: true
      },
      "en",
      "light"
    );

    // Visual audit regression: 400x909 2-product compare fits side-by-side without horizontal clipping;
    // 320x909 2-product compare displays #ylCompareScrollHint and clears .has-scroll-right on scroll.
    for (const audit of [
      { width: 400, height: 909, expectOverflow: false },
      { width: 320, height: 909, expectOverflow: true }
    ]) {
      const { context, page } = await createOfflineContext(browser, baseUrl, {
        width: audit.width,
        height: audit.height,
        mobile: true,
        lang: "en"
      });
      try {
        await page.goto(baseUrl + "/shop.html", { waitUntil: "networkidle", timeout: 45000 });
        await page.waitForFunction(
          () => document.querySelectorAll("#shopGrid .card-compare-btn").length >= 2,
          null,
          { timeout: 15000 }
        );
        await page.evaluate(() => {
          const btns = [...document.querySelectorAll("#shopGrid .card-compare-btn")].slice(0, 2);
          btns.forEach((b) => b.click());
        });
        await page.waitForSelector(".yl-compare-open-btn", { state: "visible", timeout: 10000 });
        await page.click(".yl-compare-open-btn");
        await page.waitForSelector("#ylCompareModal[open] .yl-compare-table thead th", {
          state: "visible",
          timeout: 10000
        });
        await page.evaluate(
          () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        );
        const state = await page.evaluate(() => {
          const modal = document.getElementById("ylCompareModal");
          const body = document.getElementById("ylCompareModalBody");
          const hint = document.getElementById("ylCompareScrollHint");
          const over = body.scrollWidth > body.clientWidth + 4;
          const initialHintVisible = !!hint && !hint.hidden;
          const initialRightCue = modal.classList.contains("has-scroll-right");
          body.scrollLeft = body.scrollWidth;
          body.dispatchEvent(new Event("scroll"));
          const endRightCue = modal.classList.contains("has-scroll-right");
          return {
            over,
            scrollWidth: body.scrollWidth,
            clientWidth: body.clientWidth,
            initialHintVisible,
            initialRightCue,
            endRightCue
          };
        });
        if (!audit.expectOverflow) {
          check(
            `mobile-${audit.width}x${audit.height}: 2-product compare fits side-by-side without horizontal overflow`,
            !state.over && !state.initialHintVisible,
            state
          );
        } else {
          check(
            `mobile-${audit.width}x${audit.height}: overflowing compare shows #ylCompareScrollHint and clears .has-scroll-right at end`,
            state.over && state.initialHintVisible && state.initialRightCue && !state.endRightCue,
            state
          );
        }
      } finally {
        await context.close();
      }
    }

    // Regression: .yl-welcome-pill is suppressed while .yl-compare-bar is visible
    // and restored cleanly when .yl-compare-clear-btn clears comparison picks.
    const pillCases = [
      { name: "tablet-768x1024", width: 768, height: 1024 },
      { name: "desktop-1024x900", width: 1024, height: 900 }
    ];
    for (const vp of pillCases) {
      for (const lang of LOCALES) {
        for (const theme of ["dark", "light"]) {
          const label = `welcome-pill-${vp.name} [${lang}/${theme}]`;
          const { context, page } = await createOfflineContext(browser, baseUrl, {
            width: vp.width,
            height: vp.height,
            mobile: false,
            lang,
            theme
          });
          try {
            await page.goto(baseUrl + "/shop.html", { waitUntil: "networkidle", timeout: 45000 });
            if (lang === "es") {
              await page.waitForFunction(
                () => document.documentElement.getAttribute("lang") === "es",
                null,
                { timeout: 15000 }
              );
            }
            await page.waitForSelector("#yl-welcome-pill", { state: "visible", timeout: 15000 });
            await page.waitForFunction(
              () => document.querySelectorAll("#shopGrid .card-compare-btn").length >= 2,
              null,
              { timeout: 15000 }
            );

            await page.evaluate(() => {
              const btns = [...document.querySelectorAll("#shopGrid .card-compare-btn")].slice(
                0,
                2
              );
              btns.forEach((b) => b.click());
            });

            await page.waitForSelector(".yl-compare-bar:not([hidden])", {
              state: "visible",
              timeout: 10000
            });
            await page.waitForFunction(
              () => {
                const pill = document.getElementById("yl-welcome-pill");
                if (!pill) return false;
                const cs = getComputedStyle(pill);
                return cs.visibility === "hidden" && cs.opacity === "0";
              },
              null,
              { timeout: 5000 }
            );

            const whileCompareOpen = await page.evaluate(() => {
              const pill = document.getElementById("yl-welcome-pill");
              const bar = document.querySelector(".yl-compare-bar");
              const cs = pill ? getComputedStyle(pill) : null;
              const barRect = bar ? bar.getBoundingClientRect() : null;
              return {
                barVisible: Boolean(bar && !bar.hidden && barRect && barRect.height > 0),
                visibility: cs ? cs.visibility : "",
                opacity: cs ? cs.opacity : "",
                pointerEvents: cs ? cs.pointerEvents : ""
              };
            });

            check(
              `${label}: .yl-welcome-pill is hidden (visibility: hidden, opacity: 0, pointer-events: none) while .yl-compare-bar is visible`,
              whileCompareOpen.barVisible &&
                whileCompareOpen.visibility === "hidden" &&
                whileCompareOpen.opacity === "0" &&
                whileCompareOpen.pointerEvents === "none",
              whileCompareOpen
            );

            if (SCREENSHOT_DIR && lang === "en" && theme === "dark") {
              await page.screenshot({
                path: path.join(SCREENSHOT_DIR, `compare-bar-hides-pill-${vp.name}.png`)
              });
            }

            await page.click(".yl-compare-clear-btn");
            await page.waitForFunction(
              () => {
                const bar = document.querySelector(".yl-compare-bar");
                const pill = document.getElementById("yl-welcome-pill");
                if (!bar || !pill) return false;
                const cs = getComputedStyle(pill);
                return bar.hidden && cs.visibility === "visible" && cs.opacity === "1";
              },
              null,
              { timeout: 5000 }
            );

            const afterClear = await page.evaluate(() => {
              const pill = document.getElementById("yl-welcome-pill");
              const bar = document.querySelector(".yl-compare-bar");
              const cs = pill ? getComputedStyle(pill) : null;
              const barCs = bar ? getComputedStyle(bar) : null;
              const pr = pill ? pill.getBoundingClientRect() : null;
              const br = bar ? bar.getBoundingClientRect() : null;
              const overlaps =
                Boolean(pr && br && br.width > 0 && br.height > 0) &&
                pr.left < br.right &&
                pr.right > br.left &&
                pr.top < br.bottom &&
                pr.bottom > br.top;
              return {
                barHidden: Boolean(bar && bar.hidden),
                barDisplay: barCs ? barCs.display : "",
                visibility: cs ? cs.visibility : "",
                opacity: cs ? cs.opacity : "",
                pointerEvents: cs ? cs.pointerEvents : "",
                pillRect: pr
                  ? {
                      left: Math.round(pr.left),
                      top: Math.round(pr.top),
                      right: Math.round(pr.right),
                      bottom: Math.round(pr.bottom),
                      width: Math.round(pr.width),
                      height: Math.round(pr.height)
                    }
                  : null,
                withinViewport: Boolean(
                  pr &&
                  pr.width > 0 &&
                  pr.height > 0 &&
                  pr.left >= 0 &&
                  pr.top >= 0 &&
                  pr.right <= window.innerWidth + 1 &&
                  pr.bottom <= window.innerHeight + 1
                ),
                overlaps
              };
            });

            check(
              `${label}: clicking .yl-compare-clear-btn hides .yl-compare-bar and restores .yl-welcome-pill cleanly`,
              afterClear.barHidden &&
                afterClear.barDisplay === "none" &&
                afterClear.visibility === "visible" &&
                afterClear.opacity === "1" &&
                afterClear.pointerEvents !== "none" &&
                afterClear.withinViewport &&
                !afterClear.overlaps,
              afterClear
            );

            if (SCREENSHOT_DIR && lang === "en" && theme === "dark") {
              await page.screenshot({
                path: path.join(SCREENSHOT_DIR, `compare-bar-cleared-pill-restored-${vp.name}.png`)
              });
            }
          } finally {
            await context.close();
          }
        }
      }
    }

    // Differences-only toggle, scent intensity pills, and saved allergen conflict flags (EN + ES)
    for (const lang of LOCALES) {
      const theme = lang === "en" ? "light" : "dark";
      const label = `diff-scent-allergen [${lang}/${theme}]`;
      const { context, page } = await createOfflineContext(browser, baseUrl, {
        width: 1280,
        height: 860,
        mobile: false,
        lang,
        theme
      });
      try {
        await page.goto(baseUrl + "/shop.html", { waitUntil: "networkidle", timeout: 45000 });
        if (lang === "es") {
          await page.waitForFunction(
            () => document.documentElement.getAttribute("lang") === "es",
            null,
            { timeout: 15000 }
          );
        }
        await page.waitForFunction(
          () =>
            document.querySelector(
              '#shopGrid .card[data-id="frankincense-salve"] .card-compare-btn'
            ) &&
            document.querySelector('#shopGrid .card[data-id="backroad-soak"] .card-compare-btn') &&
            document.querySelector('#shopGrid .card[data-id="sleep-salve"] .card-compare-btn'),
          null,
          { timeout: 15000 }
        );
        await page.evaluate(() => {
          ["frankincense-salve", "sleep-salve", "backroad-soak"].forEach((id) => {
            const btn = document.querySelector(
              `#shopGrid .card[data-id="${id}"] .card-compare-btn`
            );
            if (btn) btn.click();
          });
          window.YL_ALLERGEN_PROFILE?.set?.(["tree-nuts", "beeswax"]);
        });
        await page.waitForSelector(".yl-compare-open-btn", { state: "visible", timeout: 10000 });
        await page.click(".yl-compare-open-btn");
        await page.waitForSelector("#ylCompareModal[open] #ylCompareDiffToggle", {
          state: "visible",
          timeout: 10000
        });
        await page.waitForFunction(
          () =>
            document.querySelectorAll("#ylCompareModal .yl-compare-intensity").length === 3 &&
            document.querySelectorAll("#ylCompareModal .yl-compare-allergen-conflict").length >= 4,
          null,
          { timeout: 10000 }
        );

        const initial = await page.evaluate(() => {
          const modal = document.getElementById("ylCompareModal");
          const toolbar = modal.querySelector(":scope > .yl-compare-toolbar");
          const toggle = document.getElementById("ylCompareDiffToggle");
          const status = document.getElementById("ylCompareDiffStatus");
          const intensities = Array.from(modal.querySelectorAll(".yl-compare-intensity")).map((e) =>
            e.textContent.trim()
          );
          const scentHeads = Array.from(
            modal.querySelectorAll(".yl-compare-scent-head strong")
          ).map((e) => e.textContent.trim());
          const conflictBadges = modal.querySelectorAll(".yl-compare-allergen-conflict").length;
          const warnIcons = modal.querySelectorAll(".yl-compare-warn-ico").length;
          const conflictNotes = Array.from(modal.querySelectorAll(".yl-compare-conflict-note")).map(
            (e) => e.textContent.trim()
          );
          return {
            hasDirectToolbar: !!toolbar,
            pressed: toggle ? toggle.getAttribute("aria-pressed") : "",
            statusLive: status ? status.getAttribute("aria-live") : "",
            intensities,
            scentHeads,
            conflictBadges,
            warnIcons,
            conflictNotes
          };
        });

        check(
          `${label}: .yl-compare-toolbar mounts as direct child with aria-pressed="false" and polite status`,
          initial.hasDirectToolbar &&
            initial.pressed === "false" &&
            initial.statusLive === "polite",
          initial
        );
        check(
          `${label}: scented products render both scent family and intensity pill`,
          initial.scentHeads.length === 3 && initial.intensities.length === 3,
          initial
        );
        const expectedNote =
          lang === "es"
            ? "Evitar: coincide con tu perfil de sensibilidades"
            : "Avoid: matches your allergen profile";
        check(
          `${label}: saved allergen profile highlights conflict badges, warning icons, and localized warning note`,
          initial.conflictBadges >= 4 &&
            initial.warnIcons === initial.conflictBadges &&
            initial.conflictNotes.length === 2 &&
            initial.conflictNotes.every((n) => n === expectedNote),
          initial
        );

        if (SCREENSHOT_DIR && lang === "en") {
          await page.screenshot({
            path: path.join(SCREENSHOT_DIR, `compare-allergen-scent-${lang}-${theme}.png`)
          });
        }

        // Remove backroad-soak so frankincense-salve and sleep-salve share identical Price, Unit Price, Size, Allergens, and Formula rows
        await page.click('[data-compare-remove="backroad-soak"]');
        await page.waitForFunction(
          () => !document.querySelector('#ylCompareModal [data-compare-remove="backroad-soak"]'),
          null,
          { timeout: 10000 }
        );
        await page.click("#ylCompareDiffToggle");
        await page.waitForFunction(
          () =>
            document.getElementById("ylCompareDiffToggle")?.getAttribute("aria-pressed") === "true",
          null,
          { timeout: 10000 }
        );

        const afterDiff = await page.evaluate(() => {
          const modal = document.getElementById("ylCompareModal");
          const toggle = document.getElementById("ylCompareDiffToggle");
          const status = document.getElementById("ylCompareDiffStatus");
          const rows = Array.from(modal.querySelectorAll(".yl-compare-table tbody tr"));
          const hiddenRows = rows.filter((r) => r.hidden).length;
          const actionRow = modal.querySelector('tr[data-compare-row="action"]');
          return {
            pressed: toggle.getAttribute("aria-pressed"),
            statusText: status.textContent.trim(),
            hiddenRows,
            actionVisible: !!actionRow && !actionRow.hidden
          };
        });

        check(
          `${label}: enabling Differences only hides identical rows, updates live status, and keeps Action row visible`,
          afterDiff.pressed === "true" &&
            afterDiff.hiddenRows >= 1 &&
            afterDiff.statusText.length > 0 &&
            afterDiff.actionVisible,
          afterDiff
        );

        if (SCREENSHOT_DIR) {
          await page.screenshot({
            path: path.join(SCREENSHOT_DIR, `compare-diff-allergen-${lang}-${theme}.png`)
          });
        }

        // Change frankincense-salve variant so Price & Unit Price become different and unhide
        const beforeChangeHidden = afterDiff.hiddenRows;
        await page.evaluate(() => {
          const sel = document.querySelector(
            '#ylCompareModal .yl-compare-variant-select[data-compare-variant-for="frankincense-salve"]'
          );
          if (sel && sel.options.length > 1) {
            const nextOpt = Array.from(sel.options).find(
              (o) => !o.disabled && o.value !== sel.value
            );
            if (nextOpt) {
              sel.value = nextOpt.value;
              sel.dispatchEvent(new Event("change", { bubbles: true }));
            }
          }
        });
        await page.waitForFunction(
          (prev) => {
            const rows = Array.from(
              document.querySelectorAll("#ylCompareModal .yl-compare-table tbody tr")
            );
            return rows.filter((r) => r.hidden).length < prev;
          },
          beforeChangeHidden,
          { timeout: 10000 }
        );
        const afterVariant = await page.evaluate(() => {
          const modal = document.getElementById("ylCompareModal");
          const rows = Array.from(modal.querySelectorAll(".yl-compare-table tbody tr"));
          return {
            stillOpen: modal.open,
            hiddenRows: rows.filter((r) => r.hidden).length,
            statusText: document.getElementById("ylCompareDiffStatus").textContent.trim()
          };
        });
        check(
          `${label}: changing variant recalculates hidden identical rows without closing modal`,
          afterVariant.stillOpen && afterVariant.hiddenRows < beforeChangeHidden,
          { beforeChangeHidden, ...afterVariant }
        );

        // Live allergen profile subscription clears conflicts when profile is cleared
        await page.evaluate(() => window.YL_ALLERGEN_PROFILE?.set?.([]));
        await page.waitForFunction(
          () =>
            document.querySelectorAll("#ylCompareModal .yl-compare-allergen-conflict").length === 0,
          null,
          { timeout: 10000 }
        );
        const afterClearAllergens = await page.evaluate(() => ({
          conflictBadges: document.querySelectorAll("#ylCompareModal .yl-compare-allergen-conflict")
            .length,
          conflictNotes: document.querySelectorAll("#ylCompareModal .yl-compare-conflict-note")
            .length
        }));
        check(
          `${label}: live YL_ALLERGEN_PROFILE.subscribe updates conflict badges when profile clears`,
          afterClearAllergens.conflictBadges === 0 && afterClearAllergens.conflictNotes === 0,
          afterClearAllergens
        );
      } finally {
        await context.close();
      }
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`compare-modal-layout.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN compare-modal-layout.browser.test.js:", err);
  process.exit(1);
});
