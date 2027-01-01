/**
 * @fileoverview Mobile (390x844 & 360x640) touch-target regression suite across
 * all 13 core storefront routes plus opened mobile UI states (mobile nav drawer,
 * global search modal, and populated cart drawer).
 *
 * Verifies:
 *   1. All visible non-inline-prose interactive controls measure >= 44x44px at
 *      390x844 (isMobile: true, hasTouch: true) with zero horizontal overflow.
 *   2. Explicit non-vacuous assertions for each target control group:
 *      - Shared footer social icons (.social-row a)
 *      - Mobile nav drawer theme toggle (#mobileThemeToggle)
 *      - UGC section tags and links (.ugc-product-tag, .ugc-product-link)
 *      - PDP rating summary, bundle links, and ritual item links
 *      - Events carousel arrows, dots, and pause button
 *      - 404 popular picks card title links (#notFoundPopularGrid .card-title-link)
 *      - Wholesale bestseller product title links (.wholesale-sku-title a)
 *   3. Zero pairwise bounding-box overlap among sibling controls in .social-row,
 *      .carousel-dots, and .nav-mobile-prefs.
 *   4. Zero horizontal overflow at 360x640 (motoG5) on touched routes.
 *   5. Desktop layout preservation at 1280x800 (isMobile: false, hasTouch: false).
 *   6. Pairwise inter-target gaps (>= 8px) for .nav-cta, #shopMobileBar,
 *      .pdp-fit-help-actions, and nav.not-found-links plus .brand-word
 *      non-truncation across 320x568, 360x640, 375x667, 390x844, 430x932,
 *      and 640x360.
 *   7. Coarse-pointer landscape (844x390) hit-box clearance between
 *      .card-compare-btn::after (44x44px) and .card-title-link on / and
 *      /shop.html, with desktop 1280x800 card density preserved.
 *   8. Coarse-pointer landscape (844x390, 932x430) and tablet (820x1180)
 *      .nav-cta header touch targets (4 controls >= 44x44px, ::after hit boxes,
 *      >= 8px visual & hit-box gaps), with desktop 1280x800 fine-pointer parity.
 *   9. Apothecary Quiz modal (#start-apothecary-quiz-btn) keeps hidden on step 1
 *      with 0px .quiz-foot height, >= 8px vertical gap below .quiz-step-nav on
 *      steps 2-4, and step 2 fit without vertical scrolling at 320x568.
 *
 * Run: node scripts/mobile-touch-targets.browser.test.js
 */

"use strict";

const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
const {
  startFixtureStaticServer,
  productRoute,
  selectVariantProduct,
  selectApparelProduct,
  selectGiftCardProduct
} = require("./lib/fixture-static-server.js");
const {
  playwrightMobileContextOptions,
  measureHorizontalOverflow
} = require("./lib/mobile-viewport.js");
const {
  enableLocalOnlyRequestInterception,
  playwrightLocalOnlyContextOptions,
  waitForAnimationFrames,
  waitForAnimations,
  waitForCondition,
  waitForFontsReady,
  waitForIntentionalCooldown,
  waitForScrollSettled
} = require("./lib/browser-readiness.js");
const { TOP_PAGES } = require("./lib/site-metadata.js");

const ROOT = path.resolve(__dirname, "..");

function buildCoreRoutes(primaryPdpRoute, giftCardRoute, content) {
  const enableJournal = Boolean(content && content.site && content.site.enableJournal);
  const routes = [];
  for (const pageName of TOP_PAGES) {
    if (pageName === "journal.html" && !enableJournal) continue;
    const route = pageName === "index.html" ? "/" : `/${pageName}`;
    routes.push(route);
    if (pageName === "shop.html") {
      routes.push(primaryPdpRoute, giftCardRoute);
    } else if (pageName === "journal.html" && enableJournal) {
      const journalDir = path.join(ROOT, "journal");
      if (fs.existsSync(journalDir)) {
        const firstPost = fs
          .readdirSync(journalDir)
          .filter((f) => f.endsWith(".html"))
          .sort()[0];
        if (firstPost) {
          routes.push(`/journal/${firstPost}`);
        }
      }
    }
  }
  return routes;
}

let passed = 0;
let failed = 0;
const failures = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ ${desc}${extra ? " -- " + extra : ""}`;
    console.error(msg);
    failures.push(msg);
  }
}

async function scanTouchTargets(page, scopeSelector = null) {
  return page.evaluate((scopeSel) => {
    const root = scopeSel ? document.querySelector(scopeSel) : document;
    if (!root) {
      return { foundScope: false, total: 0, undersized: [] };
    }

    const selector =
      'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="switch"]';
    const nodes = Array.from(root.querySelectorAll(selector));
    const undersized = [];
    let visibleCount = 0;

    function isInlineProseLink(el) {
      if (el.tagName !== "A") return false;
      const style = window.getComputedStyle(el);
      if (style.display !== "inline") return false;
      const parent = el.parentElement;
      if (!parent) return false;
      const parentTag = parent.tagName;
      if (!["P", "LI", "DD", "BLOCKQUOTE", "SMALL", "SPAN", "EM", "STRONG"].includes(parentTag)) {
        return false;
      }
      const parentText = (parent.textContent || "").replace(/\s+/g, " ").trim();
      const linkText = (el.textContent || "").replace(/\s+/g, " ").trim();
      return parentText.length - linkText.length >= 10;
    }

    function isVisuallyHiddenInput(el, rect) {
      if (el.tagName !== "INPUT") return false;
      return rect.width <= 2 && rect.height <= 2;
    }

    for (const el of nodes) {
      if (el.closest("[hidden], [aria-hidden='true']")) continue;
      const style = window.getComputedStyle(el);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        parseFloat(style.opacity) === 0
      ) {
        continue;
      }
      if (el.classList.contains("skip-link") || el.classList.contains("sr-only")) continue;

      let targetEl = el;
      if (el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio")) {
        const wrappingLabel = el.closest("label");
        const forLabel = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
        if (wrappingLabel) targetEl = wrappingLabel;
        else if (forLabel) targetEl = forLabel;
      }

      const rect = targetEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (isVisuallyHiddenInput(el, rect)) continue;
      if (rect.right < -2 || rect.left > window.innerWidth + 2) continue;
      if (isInlineProseLink(el)) continue;

      visibleCount++;
      const w = Math.round(rect.width * 10) / 10;
      const h = Math.round(rect.height * 10) / 10;
      if (w < 43.5 || h < 43.5) {
        const cls =
          typeof el.className === "string" && el.className.trim()
            ? "." + el.className.trim().split(/\s+/).slice(0, 3).join(".")
            : "";
        const label = (el.getAttribute("aria-label") || el.textContent || "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 40);
        undersized.push({
          el: `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${cls}`,
          label,
          w,
          h
        });
      }
    }

    return { foundScope: true, total: visibleCount, undersized };
  }, scopeSelector);
}

async function measureGroup(page, selector) {
  return page.evaluate((sel) => {
    const els = Array.from(document.querySelectorAll(sel));
    const items = els
      .map((el) => {
        const st = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
          visible:
            st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0,
          w: Math.round(r.width * 10) / 10,
          h: Math.round(r.height * 10) / 10,
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom
        };
      })
      .filter((item) => item.visible);

    const overlaps = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (xOverlap > 1 && yOverlap > 1) {
          overlaps.push({ i, j, xOverlap: Math.round(xOverlap), yOverlap: Math.round(yOverlap) });
        }
      }
    }

    return {
      count: items.length,
      allAtLeast44: items.length > 0 && items.every((it) => it.w >= 43.5 && it.h >= 43.5),
      minW: items.length ? Math.min(...items.map((it) => it.w)) : 0,
      minH: items.length ? Math.min(...items.map((it) => it.h)) : 0,
      overlaps
    };
  }, selector);
}

async function measurePairwiseGaps(page, containerSelector, itemSelector) {
  return page.evaluate(
    ({ containerSel, itemSel }) => {
      const container = document.querySelector(containerSel);
      if (!container) {
        return { found: false, count: 0 };
      }
      const containerStyle = window.getComputedStyle(container);
      const computedRowGap = parseFloat(containerStyle.rowGap) || 0;
      const computedColGap = parseFloat(containerStyle.columnGap) || 0;

      const items = Array.from(container.querySelectorAll(itemSel))
        .map((el) => {
          const st = window.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return {
            visible:
              !el.hidden &&
              st.display !== "none" &&
              st.visibility !== "hidden" &&
              r.width > 0 &&
              r.height > 0,
            w: Math.round(r.width * 10) / 10,
            h: Math.round(r.height * 10) / 10,
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom
          };
        })
        .filter((item) => item.visible);

      const overlaps = [];
      const horizontalGaps = [];
      const verticalGaps = [];

      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i];
          const b = items[j];
          const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (xOverlap > 0.5 && yOverlap > 0.5) {
            overlaps.push({
              i,
              j,
              xOverlap: Math.round(xOverlap * 10) / 10,
              yOverlap: Math.round(yOverlap * 10) / 10
            });
          } else if (yOverlap > 0.5) {
            const dx = Math.max(0, b.left - a.right, a.left - b.right);
            horizontalGaps.push(dx);
          } else {
            const dy = Math.max(0, b.top - a.bottom, a.top - b.bottom);
            verticalGaps.push(dy);
          }
        }
      }

      const round1 = (v) => Math.round(v * 10) / 10;
      const minHorizontalGap = horizontalGaps.length ? round1(Math.min(...horizontalGaps)) : null;
      const minVerticalGap = verticalGaps.length ? round1(Math.min(...verticalGaps)) : null;
      const allGapsAtLeast8 =
        items.length >= 2 &&
        overlaps.length === 0 &&
        (horizontalGaps.length === 0 || Math.min(...horizontalGaps) >= 7.9) &&
        (verticalGaps.length === 0 || Math.min(...verticalGaps) >= 7.9);

      return {
        found: true,
        count: items.length,
        allAtLeast44: items.length > 0 && items.every((it) => it.w >= 43.5 && it.h >= 43.5),
        computedRowGap: round1(computedRowGap),
        computedColGap: round1(computedColGap),
        horizontalPairCount: horizontalGaps.length,
        minHorizontalGap,
        verticalPairCount: verticalGaps.length,
        minVerticalGap,
        overlaps,
        allGapsAtLeast8
      };
    },
    { containerSel: containerSelector, itemSel: itemSelector }
  );
}

async function measureBrandWord(page) {
  return page.evaluate(() => {
    const el = document.querySelector(".brand .brand-word");
    if (!el) return { found: false };
    const st = window.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const visible =
      st.display !== "none" && st.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    return {
      found: true,
      display: st.display,
      visible,
      clientWidth: Math.round(el.clientWidth * 10) / 10,
      scrollWidth: Math.round(el.scrollWidth * 10) / 10,
      unclipped: el.scrollWidth <= el.clientWidth
    };
  });
}

async function auditCompareTitleHitBoxes(page, gridSelector) {
  return page.evaluate((gridSel) => {
    const cards = Array.from(document.querySelectorAll(`${gridSel} > .card[data-id]`));
    const issues = [];
    let checked = 0;

    for (const card of cards) {
      const cardStyle = window.getComputedStyle(card);
      const cardRect = card.getBoundingClientRect();
      if (
        cardStyle.display === "none" ||
        cardStyle.visibility === "hidden" ||
        cardRect.width <= 0 ||
        cardRect.height <= 0
      ) {
        continue;
      }

      const compareBtn = card.querySelector(".card-compare-btn");
      const titleLink = card.querySelector(".card-title-link");
      if (!compareBtn || !titleLink) {
        continue;
      }

      const cmpStyle = window.getComputedStyle(compareBtn);
      const titleStyle = window.getComputedStyle(titleLink);
      if (cmpStyle.display === "none" || titleStyle.display === "none") {
        continue;
      }

      titleLink.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      const cmpRect = compareBtn.getBoundingClientRect();
      const titleRect = titleLink.getBoundingClientRect();
      const afterStyle = window.getComputedStyle(compareBtn, "::after");
      const afterW = parseFloat(afterStyle.width) || 0;
      const afterH = parseFloat(afterStyle.height) || 0;
      const hitW = Math.max(cmpRect.width, afterW);
      const hitH = Math.max(cmpRect.height, afterH);
      const afterCenterY = cmpRect.top + cmpRect.height / 2;
      const afterBottom = afterCenterY + hitH / 2;
      const verticalOverlap = Math.max(0, afterBottom - titleRect.top);

      const sampleX = Math.min(
        titleRect.right - 1,
        Math.max(titleRect.left + 1, cmpRect.left + cmpRect.width / 2)
      );
      const hitAt1 = document.elementFromPoint(sampleX, titleRect.top + 1);
      const hitAt2 = document.elementFromPoint(sampleX, titleRect.top + 2);
      const okAt1 = !!(hitAt1 && hitAt1.closest(".card-title-link") === titleLink);
      const okAt2 = !!(hitAt2 && hitAt2.closest(".card-title-link") === titleLink);

      checked++;
      if (hitW < 43.5 || hitH < 43.5 || verticalOverlap > 0.05 || !okAt1 || !okAt2) {
        issues.push({
          id: card.dataset.id || "",
          hitW: Math.round(hitW * 10) / 10,
          hitH: Math.round(hitH * 10) / 10,
          verticalOverlap: Math.round(verticalOverlap * 10) / 10,
          okAt1,
          okAt2,
          hit1Tag: hitAt1 ? `${hitAt1.tagName.toLowerCase()}.${hitAt1.className}` : "null",
          hit2Tag: hitAt2 ? `${hitAt2.tagName.toLowerCase()}.${hitAt2.className}` : "null"
        });
      }
    }

    return { totalCards: cards.length, checked, issues };
  }, gridSelector);
}

async function measureHeaderHitBoxes(page, itemSelector) {
  return page.evaluate((itemSel) => {
    const container = document.querySelector(".nav-cta");
    if (!container) return { found: false, count: 0 };
    const containerStyle = window.getComputedStyle(container);
    const computedColGap = Math.round((parseFloat(containerStyle.columnGap) || 0) * 10) / 10;

    const items = Array.from(container.querySelectorAll(itemSel))
      .map((el) => {
        const st = window.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        const visible =
          !el.hidden &&
          st.display !== "none" &&
          st.visibility !== "hidden" &&
          r.width > 0 &&
          r.height > 0;
        const afterSt = window.getComputedStyle(el, "::after");
        const hasAfter = afterSt.content !== "none" && afterSt.content !== "normal";
        const afterW = hasAfter ? parseFloat(afterSt.width) || 0 : 0;
        const afterH = hasAfter ? parseFloat(afterSt.height) || 0 : 0;
        const effW = Math.max(r.width, afterW);
        const effH = Math.max(r.height, afterH);
        const cx = (r.left + r.right) / 2;
        const cy = (r.top + r.bottom) / 2;
        return {
          id: el.id || "",
          className: typeof el.className === "string" ? el.className.trim() : "",
          visible,
          w: Math.round(r.width * 10) / 10,
          h: Math.round(r.height * 10) / 10,
          hasAfter,
          afterW: Math.round(afterW * 10) / 10,
          afterH: Math.round(afterH * 10) / 10,
          left: r.left,
          right: r.right,
          effLeft: cx - effW / 2,
          effRight: cx + effW / 2,
          effTop: cy - effH / 2,
          effBottom: cy + effH / 2
        };
      })
      .filter((item) => item.visible);

    const visualGaps = [];
    const hitBoxGaps = [];
    for (let i = 0; i < items.length - 1; i++) {
      const a = items[i];
      const b = items[i + 1];
      visualGaps.push(b.left - a.right);
      hitBoxGaps.push(b.effLeft - a.effRight);
    }

    const round1 = (v) => Math.round(v * 10) / 10;
    const minVisualGap = visualGaps.length ? round1(Math.min(...visualGaps)) : null;
    const minHitBoxGap = hitBoxGaps.length ? round1(Math.min(...hitBoxGaps)) : null;

    return {
      found: true,
      count: items.length,
      computedColGap,
      allVisualAtLeast44: items.length > 0 && items.every((it) => it.w >= 43.5 && it.h >= 43.5),
      allAfterAtLeast44:
        items.length > 0 &&
        items.every((it) => it.hasAfter && it.afterW >= 43.5 && it.afterH >= 43.5),
      minVisualGap,
      minHitBoxGap,
      items: items.map(({ id, w, h, hasAfter, afterW, afterH }) => ({
        id,
        w,
        h,
        hasAfter,
        afterW,
        afterH
      }))
    };
  }, itemSelector);
}

async function run() {
  const fixtureServer = await startFixtureStaticServer();
  const { baseUrl, catalog, content } = fixtureServer;
  const primaryPdpProduct = selectVariantProduct(catalog, {
    hasPairsWith: true,
    hasBundles: true
  });
  const primaryPdpRoute = productRoute(primaryPdpProduct);
  const giftCardProduct = selectGiftCardProduct(catalog);
  const giftCardRoute = productRoute(giftCardProduct);
  const apparel1 = selectApparelProduct(catalog);
  const apparel2 = selectApparelProduct(catalog, { excludeIds: [apparel1.id] });
  const apparelRoutes = [productRoute(apparel1), productRoute(apparel2)];
  const CORE_ROUTES = buildCoreRoutes(primaryPdpRoute, giftCardRoute, content);
  let browser;

  try {
    const launchOpts = { headless: true };
    if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
      launchOpts.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    }
    browser = wrapBrowserWithErrorCollector(await chromium.launch(launchOpts));

    // 1. Mobile 390x844 full audit across all 13 core routes
    console.log("\n=== 1. Core routes @390x844 (isMobile, hasTouch) ===");
    const mContext = await browser.newContext(
      playwrightLocalOnlyContextOptions(playwrightMobileContextOptions("iphone"))
    );
    const page = await mContext.newPage();
    await enableLocalOnlyRequestInterception(page);

    try {
      for (const route of CORE_ROUTES) {
        const resp = await page.goto(baseUrl + route, { waitUntil: "networkidle" });
        check(
          `${route} @390x844: responds HTTP 200`,
          resp && resp.status() === 200,
          `status=${resp ? resp.status() : "none"}`
        );
        await waitForFontsReady(page);
        const scan = await scanTouchTargets(page);
        const ov = await measureHorizontalOverflow(page);
        check(
          `${route} @390x844: all ${scan.total} visible controls >= 44x44px and 0px overflow`,
          scan.total > 0 && scan.undersized.length === 0 && !ov.hasOverflow,
          JSON.stringify({ undersized: scan.undersized, overflowPx: ov.overflowPx })
        );

        if (route === "/") {
          const social = await measureGroup(page, ".social-row a");
          check(
            "/: footer .social-row a (4 icons) >= 44x44px with 0 overlap",
            social.count >= 4 && social.allAtLeast44 && social.overlaps.length === 0,
            JSON.stringify(social)
          );
          const ugcTags = await measureGroup(page, ".ugc-product-tag");
          const ugcLinks = await measureGroup(page, ".ugc-product-link");
          check(
            "/: UGC .ugc-product-tag and .ugc-product-link >= 44x44px",
            ugcTags.count > 0 &&
              ugcTags.allAtLeast44 &&
              ugcLinks.count > 0 &&
              ugcLinks.allAtLeast44,
            JSON.stringify({ ugcTags, ugcLinks })
          );
        } else if (route === primaryPdpRoute) {
          const rating = await measureGroup(page, ".pdp-rating-summary");
          const bundles = await measureGroup(page, ".pdp-bundle-shop-link");
          const rituals = await measureGroup(page, "a.pdp-ritual-item-name");
          check(
            "PDP: rating summary, bundle links, and ritual links >= 44x44px",
            rating.count > 0 &&
              rating.allAtLeast44 &&
              bundles.count > 0 &&
              bundles.allAtLeast44 &&
              rituals.count > 0 &&
              rituals.allAtLeast44,
            JSON.stringify({ rating, bundles, rituals })
          );
        } else if (route === "/events.html") {
          const arrows = await measureGroup(page, "#pastEvents .carousel-arrow");
          const dotsAndPause = await measureGroup(
            page,
            "#pastEvents .carousel-dots .carousel-dot, #pastEvents .carousel-dots .carousel-pause"
          );
          check(
            "/events.html: carousel arrows, dots, and pause >= 44x44px with 0 overlap",
            arrows.count === 2 &&
              arrows.allAtLeast44 &&
              dotsAndPause.count >= 2 &&
              dotsAndPause.allAtLeast44 &&
              dotsAndPause.overlaps.length === 0,
            JSON.stringify({ arrows, dotsAndPause })
          );
        } else if (route === "/404.html") {
          const cardTitles = await measureGroup(page, "#notFoundPopularGrid .card-title-link");
          check(
            "/404.html: #notFoundPopularGrid .card-title-link >= 44x44px",
            cardTitles.count >= 3 && cardTitles.allAtLeast44,
            JSON.stringify(cardTitles)
          );
        } else if (route === "/wholesale.html") {
          const wholesaleLinks = await measureGroup(page, ".wholesale-sku-title a");
          check(
            "/wholesale.html @390x844: .wholesale-sku-title a >= 44x44px",
            wholesaleLinks.count >= 3 && wholesaleLinks.allAtLeast44,
            JSON.stringify(wholesaleLinks)
          );
        }
      }

      // 2. Opened mobile UI states @390x844
      console.log("\n=== 2. Opened mobile UI states @390x844 ===");

      // Mobile nav drawer
      await page.goto(baseUrl + "/", { waitUntil: "networkidle" });
      await waitForFontsReady(page);
      await page.click(".nav-toggle");
      await waitForCondition(page, () => Boolean(document.querySelector(".nav-links.open")), {
        timeout: 5000
      });
      await waitForFontsReady(page);
      const navScan = await scanTouchTargets(page, ".nav-links");
      const themeToggle = await measureGroup(page, "#mobileThemeToggle");
      const navPrefs = await measureGroup(
        page,
        ".nav-mobile-prefs #mobileThemeToggle, .nav-mobile-prefs .nav-mobile-lang-select"
      );
      const navOv = await measureHorizontalOverflow(page);
      check(
        "Mobile nav drawer: #mobileThemeToggle >= 44x44px, 0 undersized controls, 0 overlap, 0 overflow",
        navScan.foundScope &&
          navScan.total > 0 &&
          navScan.undersized.length === 0 &&
          themeToggle.count === 1 &&
          themeToggle.allAtLeast44 &&
          navPrefs.overlaps.length === 0 &&
          !navOv.hasOverflow,
        JSON.stringify({
          undersized: navScan.undersized,
          themeToggle,
          prefsOverlaps: navPrefs.overlaps,
          overflowPx: navOv.overflowPx
        })
      );

      // Global search modal with query "salve"
      await page.goto(baseUrl + "/", { waitUntil: "networkidle" });
      await waitForFontsReady(page);
      await page.click("#globalSearchTrigger");
      await page.waitForSelector("#globalSearchInput", { state: "visible", timeout: 5000 });
      await page.fill("#globalSearchInput", "salve");
      await waitForCondition(
        page,
        () =>
          document.querySelectorAll("#globalSearchResultsList a, #globalSearchResultsList button")
            .length > 0,
        { timeout: 5000 }
      );
      await waitForFontsReady(page);
      const searchScan = await scanTouchTargets(page, "#global-search-modal");
      const searchOv = await measureHorizontalOverflow(page);
      check(
        'Global search modal ("salve"): all controls >= 44x44px and 0px overflow',
        searchScan.foundScope &&
          searchScan.total > 0 &&
          searchScan.undersized.length === 0 &&
          !searchOv.hasOverflow,
        JSON.stringify({ undersized: searchScan.undersized, overflowPx: searchOv.overflowPx })
      );

      // Populated cart drawer
      await page.goto(baseUrl + primaryPdpRoute, { waitUntil: "networkidle" });
      await waitForFontsReady(page);
      await page.click("#pdpAddToCart");
      await page.waitForSelector("#yl-cart-drawer", { state: "visible", timeout: 5000 });
      await waitForCondition(
        page,
        () => document.querySelectorAll("#yl-cart-drawer .yl-cart-line").length > 0,
        { timeout: 5000 }
      );
      await waitForFontsReady(page);
      const cartScan = await scanTouchTargets(page, "#yl-cart-drawer");
      const cartOv = await measureHorizontalOverflow(page);
      check(
        "Populated cart drawer: all controls >= 44x44px and 0px overflow",
        cartScan.foundScope &&
          cartScan.total > 0 &&
          cartScan.undersized.length === 0 &&
          !cartOv.hasOverflow,
        JSON.stringify({ undersized: cartScan.undersized, overflowPx: cartOv.overflowPx })
      );
    } finally {
      await mContext.close();
    }

    // 3. Narrow mobile 360x640 overflow guard on touched routes
    console.log("\n=== 3. Narrow mobile 360x640 overflow guard ===");
    const sContext = await browser.newContext(
      playwrightLocalOnlyContextOptions(playwrightMobileContextOptions("motoG5"))
    );
    const sPage = await sContext.newPage();
    await enableLocalOnlyRequestInterception(sPage);
    try {
      for (const route of ["/", primaryPdpRoute, "/events.html", "/404.html", "/wholesale.html"]) {
        await sPage.goto(baseUrl + route, { waitUntil: "networkidle" });
        await waitForFontsReady(sPage);
        const ov = await measureHorizontalOverflow(sPage);
        check(
          `${route} @360x640: 0px horizontal overflow`,
          !ov.hasOverflow,
          JSON.stringify({ overflowPx: ov.overflowPx, offenders: ov.offenders })
        );
      }
    } finally {
      await sContext.close();
    }

    // 4. Landscape mobile 640x360 PDP sticky bar guard & touch card summary targets
    console.log("\n=== 4. Landscape mobile 640x360 PDP sticky bar & card summaries ===");
    const pdpDir = path.join(ROOT, "products");
    const pdpHtmlFiles = fs
      .readdirSync(pdpDir)
      .filter((f) => f.endsWith(".html") && f !== `${giftCardProduct.id}.html`)
      .sort();
    const variantPdpFile =
      pdpHtmlFiles.find((f) =>
        fs.readFileSync(path.join(pdpDir, f), "utf8").includes("pdpStickyVariantSheet")
      ) || pdpHtmlFiles[0];
    const secondPdpFile = pdpHtmlFiles.find((f) => f !== variantPdpFile) || variantPdpFile;
    const landscapePdpRoutes = Array.from(
      new Set([`/products/${variantPdpFile}`, `/products/${secondPdpFile}`])
    );

    const lContext = await browser.newContext(
      playwrightLocalOnlyContextOptions(playwrightMobileContextOptions("motoG5Landscape"))
    );
    const lPage = await lContext.newPage();
    await enableLocalOnlyRequestInterception(lPage);
    try {
      for (const route of landscapePdpRoutes) {
        await lPage.goto(baseUrl + route, { waitUntil: "networkidle" });
        await waitForFontsReady(lPage);
        await lPage.evaluate(() => window.scrollTo(0, 700));
        await waitForScrollSettled(lPage);
        await waitForAnimationFrames(lPage, 2);
        const stickyState = await lPage.evaluate(() => {
          const bar = document.getElementById("pdpStickyBar");
          if (!bar) return { found: false };
          const st = window.getComputedStyle(bar);
          const rect = bar.getBoundingClientRect();
          const bodyPad = parseFloat(window.getComputedStyle(document.body).paddingBottom) || 0;
          const inlinePad = document.body.style.paddingBottom;
          const stickyH = document.documentElement.style.getPropertyValue("--pdp-sticky-h").trim();
          return {
            found: true,
            display: st.display,
            height: Math.round(rect.height * 10) / 10,
            bodyPad: Math.round(bodyPad * 10) / 10,
            inlinePad,
            stickyH
          };
        });
        check(
          `${route} @640x360 scrolled: #pdpStickyBar stays hidden with no bottom reserve`,
          stickyState.found &&
            stickyState.display === "none" &&
            stickyState.height === 0 &&
            stickyState.bodyPad === 0 &&
            stickyState.inlinePad === "" &&
            stickyState.stickyH === "",
          JSON.stringify(stickyState)
        );
      }

      // Portrait -> landscape -> portrait rotation closes sticky variant sheet, keeps promo banner visible, and restores reserve cleanly
      await lPage.setViewportSize({ width: 360, height: 640 });
      await lPage.goto(baseUrl + `/products/${variantPdpFile}`, { waitUntil: "networkidle" });
      await waitForFontsReady(lPage);
      await lPage.evaluate(() => window.scrollTo(0, 900));
      await waitForScrollSettled(lPage);
      await waitForCondition(
        lPage,
        () => {
          const bar = document.getElementById("pdpStickyBar");
          return Boolean(bar && bar.getBoundingClientRect().height > 0);
        },
        { timeout: 3000 }
      ).catch(() => {});
      await waitForAnimationFrames(lPage, 2);
      const portraitSticky = await lPage.evaluate(() => {
        const bar = document.getElementById("pdpStickyBar");
        if (!bar) return { found: false };
        const st = window.getComputedStyle(bar);
        const rect = bar.getBoundingClientRect();
        // Ensure a promo banner exists so we verify landscape rotation does not leave it hidden
        let promo = document.querySelector(".yl-promo-banner");
        if (!promo) {
          promo = document.createElement("div");
          promo.className = "yl-promo-banner";
          promo.textContent = "SAVE10 applied";
          document.body.appendChild(promo);
        }
        const optBtn = document.getElementById("pdpStickyOptionBtn");
        if (optBtn && !optBtn.hidden) optBtn.click();
        const sheet = document.getElementById("pdpStickyVariantSheet");
        return {
          found: true,
          display: st.display,
          height: Math.round(rect.height * 10) / 10,
          stickyH: document.documentElement.style.getPropertyValue("--pdp-sticky-h").trim(),
          sheetOpened: !!(sheet && !sheet.hidden)
        };
      });
      await lPage.setViewportSize({ width: 640, height: 360 });
      await waitForCondition(
        lPage,
        () => {
          const bar = document.getElementById("pdpStickyBar");
          return Boolean(bar && window.getComputedStyle(bar).display === "none");
        },
        { timeout: 3000 }
      ).catch(() => {});
      await waitForAnimationFrames(lPage, 2);
      const rotatedLandscape = await lPage.evaluate(() => {
        const bar = document.getElementById("pdpStickyBar");
        const sheet = document.getElementById("pdpStickyVariantSheet");
        const promo = document.querySelector(".yl-promo-banner");
        if (!bar) return { found: false };
        const st = window.getComputedStyle(bar);
        const rect = bar.getBoundingClientRect();
        const promoStyle = promo ? window.getComputedStyle(promo) : null;
        return {
          found: true,
          display: st.display,
          isVisibleClass: bar.classList.contains("is-visible"),
          ariaHidden: bar.getAttribute("aria-hidden"),
          height: Math.round(rect.height * 10) / 10,
          inlinePad: document.body.style.paddingBottom,
          stickyH: document.documentElement.style.getPropertyValue("--pdp-sticky-h").trim(),
          sheetHidden: !sheet || !!sheet.hidden,
          promoVisible: !!(
            promoStyle &&
            promoStyle.visibility !== "hidden" &&
            parseFloat(promoStyle.opacity) > 0
          )
        };
      });
      check(
        "PDP rotation 360x640 -> 640x360: hides #pdpStickyBar, closes variant sheet, keeps .yl-promo-banner visible, and clears reserve",
        portraitSticky.found &&
          portraitSticky.display !== "none" &&
          portraitSticky.height > 0 &&
          portraitSticky.stickyH !== "" &&
          rotatedLandscape.found &&
          rotatedLandscape.display === "none" &&
          !rotatedLandscape.isVisibleClass &&
          rotatedLandscape.ariaHidden === "true" &&
          rotatedLandscape.height === 0 &&
          rotatedLandscape.inlinePad === "" &&
          rotatedLandscape.stickyH === "" &&
          rotatedLandscape.sheetHidden &&
          rotatedLandscape.promoVisible,
        JSON.stringify({ portraitSticky, rotatedLandscape })
      );

      // Reverse rotation 640x360 -> 360x640 restores #pdpStickyBar and bottom reserve
      await lPage.setViewportSize({ width: 360, height: 640 });
      await lPage.evaluate(() => window.scrollTo(0, 900));
      await waitForScrollSettled(lPage);
      await waitForCondition(
        lPage,
        () => {
          const bar = document.getElementById("pdpStickyBar");
          return Boolean(bar && bar.getBoundingClientRect().height > 0);
        },
        { timeout: 3000 }
      ).catch(() => {});
      await waitForAnimationFrames(lPage, 2);
      const restoredPortrait = await lPage.evaluate(() => {
        const bar = document.getElementById("pdpStickyBar");
        if (!bar) return { found: false };
        const st = window.getComputedStyle(bar);
        const rect = bar.getBoundingClientRect();
        return {
          found: true,
          display: st.display,
          isVisibleClass: bar.classList.contains("is-visible"),
          height: Math.round(rect.height * 10) / 10,
          stickyH: document.documentElement.style.getPropertyValue("--pdp-sticky-h").trim()
        };
      });
      check(
        "PDP reverse rotation 640x360 -> 360x640: restores #pdpStickyBar and --pdp-sticky-h reserve",
        restoredPortrait.found &&
          restoredPortrait.display !== "none" &&
          restoredPortrait.isVisibleClass &&
          restoredPortrait.height > 0 &&
          restoredPortrait.stickyH !== "",
        JSON.stringify(restoredPortrait)
      );

      await lPage.setViewportSize({ width: 640, height: 360 });
      for (const route of ["/", "/shop.html"]) {
        await lPage.goto(baseUrl + route, { waitUntil: "networkidle" });
        await waitForFontsReady(lPage);
        const summaries = await measureGroup(lPage, ".card-ingredients summary");
        const ov = await measureHorizontalOverflow(lPage);
        check(
          `${route} @640x360: .card-ingredients summary >= 44px tall with 0px overflow`,
          summaries.count > 0 && summaries.allAtLeast44 && !ov.hasOverflow,
          JSON.stringify({ summaries, overflowPx: ov.overflowPx })
        );
      }

      await lPage.setViewportSize({ width: 667, height: 375 });
      await lPage.goto(baseUrl + "/wholesale.html", { waitUntil: "networkidle" });
      await waitForFontsReady(lPage);
      const wholesaleLandscapeLinks = await measureGroup(lPage, ".wholesale-sku-title a");
      const wholesaleLandscapeOv = await measureHorizontalOverflow(lPage);
      check(
        "/wholesale.html @667x375: .wholesale-sku-title a >= 44x44px with 0px overflow",
        wholesaleLandscapeLinks.count >= 3 &&
          wholesaleLandscapeLinks.allAtLeast44 &&
          !wholesaleLandscapeOv.hasOverflow,
        JSON.stringify({
          wholesaleLandscapeLinks,
          overflowPx: wholesaleLandscapeOv.overflowPx
        })
      );
    } finally {
      await lContext.close();
    }

    // 5. Desktop 1280x800 layout preservation
    console.log("\n=== 5. Desktop 1280x800 layout preservation ===");
    const dContext = await browser.newContext(
      playwrightLocalOnlyContextOptions({
        viewport: { width: 1280, height: 800 },
        isMobile: false,
        hasTouch: false
      })
    );
    const dPage = await dContext.newPage();
    await enableLocalOnlyRequestInterception(dPage);
    try {
      await dPage.goto(baseUrl + "/", { waitUntil: "networkidle" });
      await waitForFontsReady(dPage);
      const desktopSocial = await measureGroup(dPage, ".social-row a");
      check(
        "Desktop /: footer .social-row a preserves 38x38px sizing",
        desktopSocial.count >= 4 && desktopSocial.minW === 38 && desktopSocial.minH === 38,
        JSON.stringify(desktopSocial)
      );
      const desktopSummaries = await measureGroup(dPage, ".card-ingredients summary");
      check(
        "Desktop /: .card-ingredients summary preserves compact desktop height (< 44px)",
        desktopSummaries.count > 0 && desktopSummaries.minH > 0 && desktopSummaries.minH < 44,
        JSON.stringify(desktopSummaries)
      );

      const desktopHeader = await measureHeaderHitBoxes(
        dPage,
        "#wishToggle, #globalSearchTrigger, .cart-toggle"
      );
      check(
        "Desktop / @1280x800 (pointer: fine): .nav-cta keeps 4px gap, 40x40px icons, and 44x44px ::after hit boxes",
        desktopHeader.found &&
          desktopHeader.count === 3 &&
          desktopHeader.computedColGap === 4 &&
          desktopHeader.items.every((it) => it.w === 40 && it.h === 40) &&
          desktopHeader.allAfterAtLeast44,
        JSON.stringify(desktopHeader)
      );

      for (const { route, gridSel } of [
        { route: "/", gridSel: "#featuredGrid" },
        { route: "/shop.html", gridSel: "#shopGrid" }
      ]) {
        if (route !== "/") {
          await dPage.goto(baseUrl + route, { waitUntil: "networkidle" });
        }
        const desktopCardDensity = await dPage.evaluate((sel) => {
          const cards = Array.from(document.querySelectorAll(`${sel} > .card[data-id]`));
          const margins = [];
          const gaps = [];
          for (const card of cards) {
            const topline = card.querySelector(".card-topline");
            const body = card.querySelector(".card-body");
            if (topline)
              margins.push(parseFloat(window.getComputedStyle(topline).marginBottom) || 0);
            if (body) gaps.push(parseFloat(window.getComputedStyle(body).rowGap) || 0);
          }
          return {
            count: cards.length,
            maxToplineMarginBottom: margins.length ? Math.max(...margins) : null,
            maxBodyRowGap: gaps.length ? Math.max(...gaps) : null
          };
        }, gridSel);
        check(
          `Desktop ${route} @1280x800: .card-topline keeps 0px margin-bottom and .card-body keeps 5px gap`,
          desktopCardDensity.count > 0 &&
            desktopCardDensity.maxToplineMarginBottom === 0 &&
            desktopCardDensity.maxBodyRowGap === 5,
          JSON.stringify(desktopCardDensity)
        );
        if (route === "/shop.html") {
          const desktopCategoryPills = await dPage.evaluate(() => {
            const row = document.querySelector(".shop-controls #filterRow");
            if (!row) return { found: false };
            const rowStyle = window.getComputedStyle(row);
            const heights = Array.from(row.querySelectorAll(".filter-pill"))
              .map((el) => {
                const st = window.getComputedStyle(el);
                const r = el.getBoundingClientRect();
                return st.display !== "none" && st.visibility !== "hidden" && r.height > 0
                  ? Math.round(r.height * 10) / 10
                  : null;
              })
              .filter((h) => h !== null);
            return {
              found: true,
              count: heights.length,
              minH: heights.length ? Math.min(...heights) : 0,
              maxH: heights.length ? Math.max(...heights) : 0,
              rowGap: parseFloat(rowStyle.rowGap) || 0,
              colGap: parseFloat(rowStyle.columnGap) || 0
            };
          });
          check(
            "Desktop /shop.html @1280x800 (pointer: fine): inline #filterRow .filter-pill preserves compact sub-44px height",
            desktopCategoryPills.found &&
              desktopCategoryPills.count >= 5 &&
              desktopCategoryPills.minH > 0 &&
              desktopCategoryPills.maxH < 44 &&
              desktopCategoryPills.rowGap === 6 &&
              desktopCategoryPills.colGap === 8,
            JSON.stringify(desktopCategoryPills)
          );
        }
      }

      await dPage.goto(baseUrl + primaryPdpRoute, { waitUntil: "networkidle" });
      const desktopBundle = await measureGroup(dPage, ".pdp-bundle-shop-link");
      check(
        "Desktop PDP: .pdp-bundle-shop-link preserves compact 36px height",
        desktopBundle.count > 0 && desktopBundle.minH === 36,
        JSON.stringify(desktopBundle)
      );

      await dPage.goto(baseUrl + "/wholesale.html", { waitUntil: "networkidle" });
      await waitForFontsReady(dPage);
      const desktopWholesaleLinks = await dPage.evaluate(() => {
        const links = Array.from(document.querySelectorAll(".wholesale-sku-title a"));
        return {
          count: links.length,
          displays: links.map((a) => window.getComputedStyle(a).display)
        };
      });
      check(
        "Desktop /wholesale.html @1280x800 (pointer: fine): .wholesale-sku-title a stays display: inline",
        desktopWholesaleLinks.count >= 3 &&
          desktopWholesaleLinks.displays.every((d) => d === "inline"),
        JSON.stringify(desktopWholesaleLinks)
      );
    } finally {
      await dContext.close();
    }

    // 5b. Wide coarse-pointer tablet 1280x800: 44x44px targets & 8px gap while .nav-toggle stays hidden
    const wideCoarseContext = await browser.newContext(
      playwrightLocalOnlyContextOptions({
        viewport: { width: 1280, height: 800 },
        isMobile: false,
        hasTouch: true
      })
    );
    const wideCoarsePage = await wideCoarseContext.newPage();
    await enableLocalOnlyRequestInterception(wideCoarsePage);
    try {
      await wideCoarsePage.goto(baseUrl + "/", { waitUntil: "networkidle" });
      await waitForFontsReady(wideCoarsePage);
      const wideCoarseHeader = await measureHeaderHitBoxes(
        wideCoarsePage,
        "#wishToggle, #globalSearchTrigger, .cart-toggle, .nav-toggle"
      );
      check(
        "Wide coarse-pointer tablet / @1280x800: .nav-cta expands to 44x44px with 8px gap while .nav-toggle stays hidden",
        wideCoarseHeader.found &&
          wideCoarseHeader.count === 3 &&
          wideCoarseHeader.computedColGap >= 8 &&
          wideCoarseHeader.allVisualAtLeast44 &&
          wideCoarseHeader.allAfterAtLeast44 &&
          wideCoarseHeader.minVisualGap !== null &&
          wideCoarseHeader.minVisualGap >= 7.9 &&
          wideCoarseHeader.minHitBoxGap !== null &&
          wideCoarseHeader.minHitBoxGap >= 7.9,
        JSON.stringify(wideCoarseHeader)
      );
    } finally {
      await wideCoarseContext.close();
    }

    // 6. Tablet 768x1024 card ingredients summary touch targets
    console.log("\n=== 6. Tablet 768x1024 .card-ingredients summary touch targets ===");
    const tContext = await browser.newContext(
      playwrightLocalOnlyContextOptions({
        viewport: { width: 768, height: 1024 },
        isMobile: false,
        hasTouch: true
      })
    );
    const tPage = await tContext.newPage();
    await enableLocalOnlyRequestInterception(tPage);
    try {
      for (const { route, gridSel } of [
        { route: "/", gridSel: "#featuredGrid" },
        { route: "/shop.html", gridSel: "#shopGrid" }
      ]) {
        const resp = await tPage.goto(baseUrl + route, { waitUntil: "networkidle" });
        check(
          `${route} @768x1024: responds HTTP 200`,
          resp && resp.status() === 200,
          `status=${resp ? resp.status() : "none"}`
        );
        const summarySel = `${gridSel} > .card[data-id] .card-ingredients summary`;
        await tPage.waitForSelector(summarySel, { state: "visible", timeout: 10000 });
        await waitForFontsReady(tPage);

        const collapsed = await measureGroup(tPage, summarySel);
        check(
          `${route} @768x1024: collapsed .card-ingredients summary height >= 44px`,
          collapsed.count > 0 && collapsed.minH >= 44 && collapsed.minW >= 44,
          JSON.stringify(collapsed)
        );

        await tPage.locator(summarySel).first().click();
        const openSel = `${gridSel} > .card[data-id] .card-ingredients[open] > summary`;
        await tPage.waitForSelector(openSel, { state: "visible", timeout: 3000 });
        await waitForAnimationFrames(tPage, 2);
        const expanded = await measureGroup(tPage, openSel);
        check(
          `${route} @768x1024: [open] .card-ingredients summary height >= 44px`,
          expanded.count > 0 && expanded.minH >= 44 && expanded.minW >= 44,
          JSON.stringify(expanded)
        );

        const tabletOv = await measureHorizontalOverflow(tPage);
        check(
          `${route} @768x1024: 0px horizontal overflow`,
          !tabletOv.hasOverflow,
          JSON.stringify({ overflowPx: tabletOv.overflowPx, offenders: tabletOv.offenders })
        );
      }
    } finally {
      await tContext.close();
    }

    // 7. Pairwise inter-target gaps (>= 8px) & .brand-word non-truncation across 320px-640px
    console.log("\n=== 7. Pairwise touch gaps (>= 8px) & .brand-word non-truncation ===");
    const GAP_VIEWPORTS = [
      { name: "320x568", width: 320, height: 568, expectBrandWordVisible: false },
      { name: "360x640", width: 360, height: 640, expectBrandWordVisible: false },
      { name: "375x667", width: 375, height: 667, expectBrandWordVisible: true },
      { name: "390x844", width: 390, height: 844, expectBrandWordVisible: true },
      { name: "430x932", width: 430, height: 932, expectBrandWordVisible: true },
      { name: "640x360", width: 640, height: 360, expectBrandWordVisible: true }
    ];
    const gContext = await browser.newContext(
      playwrightLocalOnlyContextOptions(playwrightMobileContextOptions("iphone"))
    );
    const gPage = await gContext.newPage();
    await enableLocalOnlyRequestInterception(gPage);
    try {
      let wrappedNotFoundChecked = 0;
      const wrappedFitHelpChecked = Object.fromEntries(apparelRoutes.map((r) => [r, 0]));

      for (const vp of GAP_VIEWPORTS) {
        await gPage.setViewportSize({ width: vp.width, height: vp.height });

        // /shop.html: .nav-cta, .brand-word, and #shopMobileBar
        await gPage.goto(baseUrl + "/shop.html", { waitUntil: "networkidle" });
        await waitForFontsReady(gPage);
        const navCta = await measurePairwiseGaps(
          gPage,
          ".nav-cta",
          "#wishToggle, #globalSearchTrigger, .cart-toggle, .nav-toggle"
        );
        const navCtaHits = await measureHeaderHitBoxes(
          gPage,
          "#wishToggle, #globalSearchTrigger, .cart-toggle, .nav-toggle"
        );
        const navFitsViewport = await gPage.evaluate(() => {
          const nav = document.querySelector(".nav");
          if (!nav) return false;
          const r = nav.getBoundingClientRect();
          return r.left >= -0.5 && r.right <= window.innerWidth + 0.5;
        });
        const shopOv = await measureHorizontalOverflow(gPage);
        const checkPageOverflow = vp.width >= 360;
        check(
          `/shop.html @${vp.name}: .nav-cta 4 controls >= 44px with computed, visual & ::after hit-box gap >= 8px${checkPageOverflow ? " and 0px overflow" : ""}`,
          navCta.found &&
            navCta.count === 4 &&
            navCta.allAtLeast44 &&
            navCta.computedColGap >= 8 &&
            navCta.minHorizontalGap !== null &&
            navCta.minHorizontalGap >= 7.9 &&
            navCta.allGapsAtLeast8 &&
            navCtaHits.allAfterAtLeast44 &&
            navCtaHits.minHitBoxGap !== null &&
            navCtaHits.minHitBoxGap >= 7.9 &&
            navFitsViewport &&
            (!checkPageOverflow || !shopOv.hasOverflow),
          JSON.stringify({ navCta, navCtaHits, navFitsViewport, overflowPx: shopOv.overflowPx })
        );

        const brandWord = await measureBrandWord(gPage);
        if (vp.expectBrandWordVisible) {
          check(
            `/shop.html @${vp.name}: .brand-word is visible and unclipped (scrollWidth <= clientWidth)`,
            brandWord.found && brandWord.visible && brandWord.unclipped,
            JSON.stringify(brandWord)
          );
        } else {
          check(
            `/shop.html @${vp.name}: .brand-word stays hidden below 370px`,
            brandWord.found && brandWord.display === "none" && !brandWord.visible,
            JSON.stringify(brandWord)
          );
        }

        const shopBar = await measurePairwiseGaps(
          gPage,
          "#shopMobileBar",
          "#shopFilterOpenBtn, #shopSortOpenBtn"
        );
        check(
          `/shop.html @${vp.name}: #shopMobileBar Filter/Sort >= 44px with horizontal gap >= 8px`,
          shopBar.found &&
            shopBar.count === 2 &&
            shopBar.allAtLeast44 &&
            shopBar.computedColGap >= 8 &&
            shopBar.minHorizontalGap !== null &&
            shopBar.minHorizontalGap >= 7.9 &&
            shopBar.allGapsAtLeast8,
          JSON.stringify(shopBar)
        );

        // /404.html: nav.not-found-links
        await gPage.goto(baseUrl + "/404.html", { waitUntil: "networkidle" });
        await waitForFontsReady(gPage);
        const notFoundLinks = await measurePairwiseGaps(gPage, "nav.not-found-links", "a");
        if (notFoundLinks.verticalPairCount > 0) {
          wrappedNotFoundChecked++;
        }
        check(
          `/404.html @${vp.name}: nav.not-found-links >= 44px with pairwise gaps >= 8px`,
          notFoundLinks.found &&
            notFoundLinks.count >= 4 &&
            notFoundLinks.allAtLeast44 &&
            notFoundLinks.computedRowGap >= 8 &&
            notFoundLinks.allGapsAtLeast8,
          JSON.stringify(notFoundLinks)
        );

        // Apparel PDPs: #pdpSizeChart (charted) or .pdp-fit-help-actions (uncharted fallback)
        for (const pdpRoute of apparelRoutes) {
          await gPage.goto(baseUrl + pdpRoute, { waitUntil: "networkidle" });
          await gPage.evaluate(() => {
            const guide = document.getElementById("pdpFitGuide");
            if (guide && !guide.open) guide.open = true;
          });
          await waitForFontsReady(gPage);
          const hasChart = await gPage.evaluate(() => !!document.getElementById("pdpSizeChart"));
          if (hasChart) {
            const chartInfo = await gPage.evaluate(() => {
              const link = document.querySelector(".pdp-size-guide-link");
              const chart = document.getElementById("pdpSizeChart");
              const rows = chart
                ? chart.querySelectorAll(".pdp-size-chart-table tbody tr").length
                : 0;
              const overflowPx = Math.max(
                0,
                Math.round(document.documentElement.scrollWidth - window.innerWidth)
              );
              return {
                linkHref: link ? link.getAttribute("href") : null,
                linkHeight: link ? Math.round(link.getBoundingClientRect().height) : 0,
                rows,
                overflowPx
              };
            });
            wrappedFitHelpChecked[pdpRoute]++;
            check(
              `${pdpRoute} @${vp.name}: .pdp-size-guide-link >= 44px and #pdpSizeChart renders with 0px page overflow`,
              chartInfo.linkHref === "#pdpSizeChart" &&
                chartInfo.linkHeight >= 44 &&
                chartInfo.rows > 0 &&
                chartInfo.overflowPx === 0,
              JSON.stringify(chartInfo)
            );
          } else {
            const fitHelp = await measurePairwiseGaps(
              gPage,
              ".pdp-fit-help-actions",
              ".pdp-fit-help-link"
            );
            if (fitHelp.verticalPairCount > 0) {
              wrappedFitHelpChecked[pdpRoute]++;
            }
            check(
              `${pdpRoute} @${vp.name}: .pdp-fit-help-actions >= 44px with pairwise gaps >= 8px`,
              fitHelp.found &&
                fitHelp.count >= 2 &&
                fitHelp.allAtLeast44 &&
                fitHelp.computedRowGap >= 8 &&
                fitHelp.allGapsAtLeast8,
              JSON.stringify(fitHelp)
            );
          }
        }
      }

      check(
        "Non-vacuous wrapped vertical gap checks ran for nav.not-found-links and both apparel PDPs",
        wrappedNotFoundChecked > 0 && apparelRoutes.every((r) => wrappedFitHelpChecked[r] > 0),
        JSON.stringify({ wrappedNotFoundChecked, wrappedFitHelpChecked })
      );
    } finally {
      await gContext.close();
    }

    // 8. Coarse-pointer landscape 844x390: .card-compare-btn::after vs .card-title-link hit-box clearance
    console.log(
      "\n=== 8. Coarse-pointer landscape 844x390: .card-compare-btn vs .card-title-link hit boxes ==="
    );
    const landscapeHitContext = await browser.newContext(
      playwrightLocalOnlyContextOptions(
        playwrightMobileContextOptions({
          name: "mobile-landscape-844x390",
          width: 844,
          height: 390,
          deviceScaleFactor: 2,
          isMobile: true,
          hasTouch: true
        })
      )
    );
    const landscapeHitPage = await landscapeHitContext.newPage();
    await enableLocalOnlyRequestInterception(landscapeHitPage);
    try {
      for (const { route, gridSel } of [
        { route: "/shop.html", gridSel: "#shopGrid" },
        { route: "/", gridSel: "#featuredGrid" }
      ]) {
        const resp = await landscapeHitPage.goto(baseUrl + route, { waitUntil: "networkidle" });
        check(
          `${route} @844x390: responds HTTP 200`,
          resp && resp.status() === 200,
          `status=${resp ? resp.status() : "none"}`
        );
        await landscapeHitPage.waitForSelector(`${gridSel} > .card[data-id] .card-compare-btn`, {
          state: "visible",
          timeout: 10000
        });
        await waitForFontsReady(landscapeHitPage);

        const audit = await auditCompareTitleHitBoxes(landscapeHitPage, gridSel);
        const ov = await measureHorizontalOverflow(landscapeHitPage);
        check(
          `${route} @844x390: all ${audit.checked} cards have >=44x44px .card-compare-btn::after with 0px overlap and clean elementFromPoint (+1px/+2px) on .card-title-link`,
          audit.checked > 0 && audit.issues.length === 0 && !ov.hasOverflow,
          JSON.stringify({ audit, overflowPx: ov.overflowPx })
        );
      }
    } finally {
      await landscapeHitContext.close();
    }

    // 9. Coarse-pointer landscape smartphones (844x390, 932x430) & touch tablets (820x1180)
    console.log(
      "\n=== 9. Coarse-pointer landscape & tablet header touch targets + ::after hit boxes ==="
    );
    const WIDE_TOUCH_VIEWPORTS = [
      {
        name: "844x390 (coarse landscape)",
        width: 844,
        height: 390,
        isMobile: true,
        hasTouch: true
      },
      {
        name: "932x430 (coarse landscape)",
        width: 932,
        height: 430,
        isMobile: true,
        hasTouch: true
      },
      {
        name: "820x1180 (coarse tablet)",
        width: 820,
        height: 1180,
        isMobile: true,
        hasTouch: true
      },
      {
        name: "820x1180 (hybrid tablet)",
        width: 820,
        height: 1180,
        isMobile: false,
        hasTouch: true
      }
    ];
    const samplePdpRoute = CORE_ROUTES.find((r) => r.startsWith("/products/"));
    const WIDE_TOUCH_ROUTES = samplePdpRoute
      ? ["/", "/shop.html", samplePdpRoute]
      : ["/", "/shop.html"];
    const HEADER_TOUCH_SEL = "#wishToggle, #globalSearchTrigger, .cart-toggle, .nav-toggle";

    for (const vp of WIDE_TOUCH_VIEWPORTS) {
      const wtContext = await browser.newContext(
        playwrightLocalOnlyContextOptions({
          viewport: { width: vp.width, height: vp.height },
          deviceScaleFactor: 2,
          isMobile: vp.isMobile,
          hasTouch: vp.hasTouch
        })
      );
      const wtPage = await wtContext.newPage();
      await enableLocalOnlyRequestInterception(wtPage);
      try {
        for (const route of WIDE_TOUCH_ROUTES) {
          await wtPage.goto(baseUrl + route, { waitUntil: "networkidle" });
          await waitForFontsReady(wtPage);

          const headerHits = await measureHeaderHitBoxes(wtPage, HEADER_TOUCH_SEL);
          const brandWord = await measureBrandWord(wtPage);
          const ov = await measureHorizontalOverflow(wtPage);

          check(
            `${route} @${vp.name}: .nav-cta 4 controls >= 44x44px, 44x44px ::after hit boxes, visual & hit-box gaps >= 8px, .brand-word visible, 0px overflow`,
            headerHits.found &&
              headerHits.count === 4 &&
              headerHits.computedColGap >= 8 &&
              headerHits.allVisualAtLeast44 &&
              headerHits.allAfterAtLeast44 &&
              headerHits.minVisualGap !== null &&
              headerHits.minVisualGap >= 7.9 &&
              headerHits.minHitBoxGap !== null &&
              headerHits.minHitBoxGap >= 7.9 &&
              brandWord.found &&
              brandWord.visible &&
              brandWord.unclipped &&
              !ov.hasOverflow,
            JSON.stringify({ headerHits, brandWord, overflowPx: ov.overflowPx })
          );

          if (route === "/shop.html") {
            const shopLocales = [
              { lang: "en", path: "/shop.html" },
              { lang: "es", path: "/shop.html?lang=es" }
            ];
            for (const loc of shopLocales) {
              if (loc.lang !== "en") {
                await wtPage.goto(baseUrl + loc.path, { waitUntil: "networkidle" });
                await wtPage.waitForFunction(
                  () => document.documentElement.getAttribute("lang") === "es",
                  { timeout: 10000 }
                );
                await waitForFontsReady(wtPage);
              }
              const pillMetrics = await measurePairwiseGaps(
                wtPage,
                ".shop-controls #filterRow",
                ".filter-pill"
              );
              const pillOv = await measureHorizontalOverflow(wtPage);
              check(
                `/shop.html (${loc.lang}) @${vp.name}: inline #filterRow .filter-pill >= 44x44px with >= 8px gaps and 0px overflow`,
                pillMetrics.found &&
                  pillMetrics.count >= 5 &&
                  pillMetrics.allAtLeast44 &&
                  pillMetrics.computedRowGap >= 10 &&
                  pillMetrics.computedColGap >= 8 &&
                  pillMetrics.allGapsAtLeast8 &&
                  !pillOv.hasOverflow,
                JSON.stringify({ pillMetrics, overflowPx: pillOv.overflowPx })
              );
            }
          }
        }
      } finally {
        await wtContext.close();
      }
    }

    // 10. Apothecary Quiz modal: 8px vertical gap between .quiz-step-nav buttons and #start-apothecary-quiz-btn
    console.log("\n=== 10. Apothecary Quiz reset-button touch gap (>= 8px) ===");
    const QUIZ_CASES = [
      {
        label: "320x568",
        path: "/shop.html",
        width: 320,
        height: 568,
        lang: "en",
        checkStep2Fit: true
      },
      {
        label: "390x844",
        path: "/shop.html",
        width: 390,
        height: 844,
        lang: "en",
        checkStep2Fit: false
      },
      {
        label: "320x568 (?lang=es)",
        path: "/shop.html?lang=es",
        width: 320,
        height: 568,
        lang: "es",
        checkStep2Fit: false
      }
    ];
    for (const qc of QUIZ_CASES) {
      const qContext = await browser.newContext(
        playwrightLocalOnlyContextOptions(playwrightMobileContextOptions("iphone"))
      );
      const qPage = await qContext.newPage();
      await enableLocalOnlyRequestInterception(qPage);
      try {
        await qPage.setViewportSize({ width: qc.width, height: qc.height });
        await qPage.goto(baseUrl + qc.path, { waitUntil: "networkidle" });
        if (qc.lang === "es") {
          await qPage.waitForFunction(
            () => document.documentElement.getAttribute("lang") === "es",
            { timeout: 10000 }
          );
        }
        await waitForFontsReady(qPage);
        await qPage.evaluate(() => {
          const btn = document.getElementById("open-apothecary-quiz-btn");
          if (btn) btn.click();
        });
        await qPage.waitForFunction(
          () => {
            const dlg = document.getElementById("apothecary-quiz-modal");
            const step1 = document.getElementById("quiz-step-1");
            return !!(dlg && dlg.open && step1 && step1.getClientRects().length > 0);
          },
          { timeout: 10000 }
        );

        const step1State = await qPage.evaluate(() => {
          const reset = document.getElementById("start-apothecary-quiz-btn");
          const foot = document.querySelector("#apothecary-quiz-modal .quiz-foot");
          const resetStyle = reset ? window.getComputedStyle(reset) : null;
          return {
            resetFound: !!reset,
            resetHidden: !!(reset && reset.hidden),
            resetDisplay: resetStyle ? resetStyle.display : null,
            footHeight: foot ? Math.round(foot.getBoundingClientRect().height * 10) / 10 : -1
          };
        });
        check(
          `Quiz @${qc.label} step 1: #start-apothecary-quiz-btn stays hidden with 0px .quiz-foot height`,
          step1State.resetFound &&
            step1State.resetHidden &&
            step1State.resetDisplay === "none" &&
            step1State.footHeight === 0,
          JSON.stringify(step1State)
        );

        for (const stepNo of [2, 3, 4]) {
          await waitForIntentionalCooldown(
            400,
            "apothecary quiz 350ms double-tap guard cooldown between step transitions"
          );
          await qPage
            .locator(`#quiz-step-${stepNo - 1} .quiz-option-card`)
            .first()
            .click();
          await qPage.waitForFunction(
            (id) => {
              const el = document.getElementById(id);
              return !!el && el.getClientRects().length > 0;
            },
            `quiz-step-${stepNo}`,
            { timeout: 5000 }
          );
          await waitForAnimations(qPage, "#apothecary-quiz-modal");
          await waitForFontsReady(qPage);

          const m = await qPage.evaluate((id) => {
            const step = document.getElementById(id);
            const reset = document.getElementById("start-apothecary-quiz-btn");
            const content = document.querySelector("#apothecary-quiz-modal .quiz-modal-content");
            if (!step || !reset || !content) return { found: false };
            const resetStyle = window.getComputedStyle(reset);
            const resetRect = reset.getBoundingClientRect();
            const navButtons = Array.from(step.querySelectorAll(".quiz-step-nav button"))
              .map((btn) => {
                const st = window.getComputedStyle(btn);
                const r = btn.getBoundingClientRect();
                return {
                  text: btn.textContent.trim(),
                  visible:
                    !btn.hidden &&
                    st.display !== "none" &&
                    st.visibility !== "hidden" &&
                    r.width > 0 &&
                    r.height > 0,
                  bottom: r.bottom,
                  gapToReset: Math.round((resetRect.top - r.bottom) * 10) / 10
                };
              })
              .filter((b) => b.visible);
            return {
              found: true,
              resetVisible:
                !reset.hidden &&
                resetStyle.display !== "none" &&
                resetRect.width > 0 &&
                resetRect.height > 0,
              computedMarginTop: parseFloat(resetStyle.marginTop) || 0,
              navButtonCount: navButtons.length,
              minGap: navButtons.length ? Math.min(...navButtons.map((b) => b.gapToReset)) : null,
              navButtons,
              contentScrollHeight: content.scrollHeight,
              contentClientHeight: content.clientHeight
            };
          }, `quiz-step-${stepNo}`);

          const minExpectedButtons = stepNo === 4 ? 2 : 1;
          check(
            `Quiz @${qc.label} step ${stepNo}: .quiz-step-nav buttons stay >= 8px above #start-apothecary-quiz-btn`,
            m.found &&
              m.resetVisible &&
              m.computedMarginTop >= 8 &&
              m.navButtonCount >= minExpectedButtons &&
              m.minGap !== null &&
              m.minGap >= 7.9,
            JSON.stringify(m)
          );

          if (qc.checkStep2Fit && stepNo === 2) {
            check(
              `Quiz @${qc.label} step 2: modal fits without vertical scrolling`,
              m.found && m.contentScrollHeight <= m.contentClientHeight + 1,
              JSON.stringify({
                scrollHeight: m.contentScrollHeight,
                clientHeight: m.contentClientHeight
              })
            );
          }
        }
      } finally {
        await qContext.close();
      }
    }

    /* ---- 10. Orders mobile touch targets & select font size (EN/ES, dark/light) ---- */
    console.log(
      "\n[10] Orders mobile touch targets & select font size (EN/ES, dark/light, desktop)"
    );
    const mockLegacyOrders = {
      orders: [
        {
          sessionId: "cs_test_legacy_mobile",
          placedAt: 1757400000,
          amountTotalCents: 6800,
          currency: "usd",
          status: "shipped",
          trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123",
          items: [
            {
              name: "Moonshine Apothecary Candle (8 oz)",
              quantity: 2,
              unitCents: 3400,
              productId: primaryPdpProduct.id,
              variant: "8 oz",
              kind: "product",
              reorderable: true
            }
          ]
        }
      ],
      loyalty: { balance: 40, threshold: 100, rewardCents: 500, pointsToReward: 60 },
      claims: [],
      sessionToken: "v1.mock-orders-session-token.sig",
      claimToken: "v1.mock-claim-session-token.sig"
    };
    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
      "base64"
    );
    const ordersScenarios = [
      {
        label: "320x568 en dark",
        vp: { name: "mobile-320x568", width: 320, height: 568, isMobile: true, hasTouch: true },
        lang: "en",
        theme: "dark",
        photoName: "very-long-unbroken-camera-photo-filename-20261231-broken-jar.png"
      },
      {
        label: "390x844 en dark",
        vp: { name: "mobile-390x844", width: 390, height: 844, isMobile: true, hasTouch: true },
        lang: "en",
        theme: "dark",
        photoName: "broken-jar.png"
      },
      {
        label: "390x844 es light",
        vp: { name: "mobile-390x844", width: 390, height: 844, isMobile: true, hasTouch: true },
        lang: "es",
        theme: "light",
        photoName: "frasco-roto-evidencia.png"
      },
      {
        label: "844x390 landscape es dark",
        vp: { name: "mobile-844x390", width: 844, height: 390, isMobile: true, hasTouch: true },
        lang: "es",
        theme: "dark",
        photoName: "evidencia-paquete.png"
      },
      {
        label: "320x568 en light",
        vp: { name: "mobile-320x568", width: 320, height: 568, isMobile: true, hasTouch: true },
        lang: "en",
        theme: "light",
        photoName: "broken-jar.png"
      },
      {
        label: "desktop 1280x800 en dark",
        desktop: true,
        lang: "en",
        theme: "dark",
        photoName: "broken-jar.png"
      }
    ];

    for (const sc of ordersScenarios) {
      const ctxOpts = sc.desktop
        ? {
            viewport: { width: 1280, height: 800 },
            deviceScaleFactor: 1,
            isMobile: false,
            hasTouch: false
          }
        : playwrightMobileContextOptions(sc.vp);
      const oContext = await browser.newContext(ctxOpts);
      await oContext.addInitScript(
        ({ theme, lang }) => {
          try {
            window.localStorage.setItem("yl-theme", theme);
            window.localStorage.setItem("yl-lang", lang);
          } catch (_err) {
            // Ignore storage errors
          }
          if (document.documentElement) {
            document.documentElement.setAttribute("data-theme", theme);
          }
        },
        { theme: sc.theme, lang: sc.lang }
      );
      const oPage = await oContext.newPage();
      await oPage.route("**/*", (route) => {
        const url = route.request().url();
        if (url === `${baseUrl}/sw.js`) return route.abort("blockedbyclient");
        if (url.startsWith(`${baseUrl}/api/orders`)) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            headers: { "Cache-Control": "no-store" },
            body: JSON.stringify(mockLegacyOrders)
          });
        }
        if (url.startsWith(`${baseUrl}/api/`)) {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ok: true })
          });
        }
        if (url.startsWith(baseUrl) || url.startsWith("data:") || url.startsWith("blob:")) {
          return route.continue();
        }
        return route.abort("blockedbyclient");
      });
      try {
        await oPage.goto(`${baseUrl}/orders.html?token=tok_mobile_touch_test`, {
          waitUntil: "networkidle",
          timeout: 45000
        });
        await oPage.waitForSelector(".orders-totals-load-btn", { timeout: 15000 });
        if (sc.lang === "es") {
          await oPage
            .waitForFunction(
              () => {
                const btn = document.querySelector(".orders-totals-load-btn");
                return btn && !/Show itemized breakdown/i.test(btn.textContent || "");
              },
              { timeout: 10000 }
            )
            .catch(() => {});
        }
        await oPage.evaluate(() => document.fonts && document.fonts.ready);

        const loadHeight = await oPage.evaluate(() => {
          const btn = document.querySelector(".orders-totals-load-btn");
          return btn ? Math.round(btn.getBoundingClientRect().height * 10) / 10 : 0;
        });
        const cardOv = await measureHorizontalOverflow(oPage);

        await oPage.click(".orders-claim-btn");
        await oPage.waitForSelector("#ordersClaimDialog[open]", { timeout: 10000 });
        await oPage.setInputFiles("#ordersClaimPhotos", {
          name: sc.photoName,
          mimeType: "image/png",
          buffer: tinyPng
        });
        await oPage.waitForSelector(".orders-claim-photo-remove", { timeout: 10000 });

        const claimMetrics = await oPage.evaluate(() => {
          const sel = document.querySelector(".orders-claim-item-qty select");
          const rm = document.querySelector(".orders-claim-photo-remove");
          const dlg = document.getElementById("ordersClaimDialog");
          if (!sel || !rm || !dlg) return null;
          const rmRect = rm.getBoundingClientRect();
          return {
            selectFontSize: parseFloat(window.getComputedStyle(sel).fontSize),
            removeHeight: Math.round(rmRect.height * 10) / 10,
            removeRight: Math.round(rmRect.right * 10) / 10,
            dialogOverflowPx: Math.round((dlg.scrollWidth - dlg.clientWidth) * 10) / 10,
            innerWidth: window.innerWidth
          };
        });
        const drawerOv = await measureHorizontalOverflow(oPage);

        if (sc.desktop) {
          check(
            `Orders [${sc.label}] preserves compact desktop controls (<44px buttons, <16px select)`,
            Boolean(
              loadHeight < 44 &&
              claimMetrics &&
              claimMetrics.selectFontSize < 16 &&
              claimMetrics.removeHeight < 44
            ),
            JSON.stringify({ loadHeight, claimMetrics })
          );
        } else {
          check(
            `Orders [${sc.label}] .orders-totals-load-btn >= 44px with zero overflow`,
            loadHeight >= 44 && !cardOv.hasOverflow,
            JSON.stringify({ loadHeight, cardOv })
          );
          check(
            `Orders [${sc.label}] .orders-claim-item-qty select >= 16px and .orders-claim-photo-remove >= 44px without overflow`,
            Boolean(
              claimMetrics &&
              claimMetrics.selectFontSize >= 16 &&
              claimMetrics.removeHeight >= 44 &&
              claimMetrics.removeRight <= claimMetrics.innerWidth + 1 &&
              claimMetrics.dialogOverflowPx <= 1 &&
              !drawerOv.hasOverflow
            ),
            JSON.stringify({ claimMetrics, drawerOv })
          );
        }
      } finally {
        await oContext.close();
      }
    }

    // 10. Homepage discovery sections (category tiles, vibe/scent pills, and Apothecary Matchmaker CTA)
    console.log("\n=== Homepage discovery sections & shop deep-links ===");
    const discCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      isMobile: false,
      hasTouch: false
    });
    const discPage = await discCtx.newPage();
    try {
      await discPage.goto(`${fixtureServer.baseUrl}/`, { waitUntil: "networkidle" });
      await discPage.evaluate(() => document.fonts && document.fonts.ready);

      const discoveryAudit = await discPage.evaluate(() => {
        const tiles = Array.from(document.querySelectorAll(".home-category-tile"));
        const pills = Array.from(document.querySelectorAll(".home-discovery-pill"));
        const quizCta = document.querySelector("#home-quiz-section a.home-quiz-cta");
        const h1Count = document.querySelectorAll("h1").length;
        const discH2 = document.getElementById("homeDiscoveryHeading");
        const quizH2 = document.getElementById("homeQuizHeading");
        const minHeight = (els) =>
          els.reduce(
            (min, el) => Math.min(min, Math.round(el.getBoundingClientRect().height * 10) / 10),
            Infinity
          );
        return {
          tileHrefs: tiles.map((a) => a.getAttribute("href")),
          pillHrefs: pills.map((a) => a.getAttribute("href")),
          quizHref: quizCta ? quizCta.getAttribute("href") : null,
          tileMinH: minHeight(tiles),
          pillMinH: minHeight(pills),
          quizCtaH: quizCta ? Math.round(quizCta.getBoundingClientRect().height * 10) / 10 : 0,
          h1Count,
          discHeadingTag: discH2 ? discH2.tagName : null,
          quizHeadingTag: quizH2 ? quizH2.tagName : null
        };
      });

      const expectedCatIds = [
        "salves",
        "soaks",
        "body",
        "potions",
        "ritual",
        "apparel",
        "gift-sets",
        "gift-cards"
      ];
      const expectedConcernIds = [
        "sleep-relaxation",
        "sore-muscles",
        "dry-skin",
        "outdoor-defense",
        "daily-glow"
      ];
      const expectedScents = [
        "Herbal%20%26%20Woodsy",
        "Unscented",
        "Lavender",
        "Bourbon%20%26%20Vanilla",
        "Citrus%20%26%20Bright",
        "Fresh%20%26%20Clean"
      ];

      check(
        "Homepage renders all 8 canonical category tiles with >= 44px height",
        expectedCatIds.every((id) =>
          discoveryAudit.tileHrefs.includes(`shop.html?category=${id}`)
        ) && discoveryAudit.tileMinH >= 44,
        JSON.stringify({ tileHrefs: discoveryAudit.tileHrefs, tileMinH: discoveryAudit.tileMinH })
      );
      check(
        "Homepage renders all 5 concern pills and 6 scent pills with >= 44px height",
        expectedConcernIds.every((id) =>
          discoveryAudit.pillHrefs.includes(`shop.html?concern=${id}`)
        ) &&
          expectedScents.every((s) => discoveryAudit.pillHrefs.includes(`shop.html?scent=${s}`)) &&
          discoveryAudit.pillMinH >= 44,
        JSON.stringify({ pillHrefs: discoveryAudit.pillHrefs, pillMinH: discoveryAudit.pillMinH })
      );
      check(
        "Homepage discovery & quiz sections preserve heading hierarchy and >= 44px quiz CTA",
        discoveryAudit.h1Count === 1 &&
          discoveryAudit.discHeadingTag === "H2" &&
          discoveryAudit.quizHeadingTag === "H2" &&
          discoveryAudit.quizHref === "shop.html#quiz" &&
          discoveryAudit.quizCtaH >= 44,
        JSON.stringify(discoveryAudit)
      );

      // Click Soaks category tile -> shop.html?category=soaks
      await Promise.all([
        discPage.waitForNavigation({ waitUntil: "networkidle" }),
        discPage.click('a.home-category-tile[href="shop.html?category=soaks"]')
      ]);
      const catState = await discPage.evaluate(() => {
        const activeBtn = document.querySelector('#filterRow [data-filter="soaks"]');
        const visibleCards = Array.from(
          document.querySelectorAll("#shopGrid > .card[data-id]")
        ).filter((c) => !c.hidden && window.getComputedStyle(c).display !== "none");
        return {
          search: window.location.search,
          pressed: activeBtn ? activeBtn.getAttribute("aria-pressed") : null,
          visibleCount: visibleCards.length,
          allSoaks:
            visibleCards.length > 0 &&
            visibleCards.every((c) => c.getAttribute("data-category") === "soaks")
        };
      });
      check(
        "Clicking Soaks tile opens shop.html?category=soaks with active filter",
        catState.search === "?category=soaks" && catState.pressed === "true" && catState.allSoaks,
        JSON.stringify(catState)
      );

      // Click Wind-Down & Relaxation concern pill -> shop.html?concern=sleep-relaxation
      await discPage.goto(`${fixtureServer.baseUrl}/`, { waitUntil: "networkidle" });
      await Promise.all([
        discPage.waitForNavigation({ waitUntil: "networkidle" }),
        discPage.click('a.home-discovery-pill[href="shop.html?concern=sleep-relaxation"]')
      ]);
      const concernState = await discPage.evaluate(() => {
        const btn = document.querySelector('#concernFilterRow [data-concern="sleep-relaxation"]');
        const activeWrap = document.getElementById("shopActiveFilters");
        const chips = document.querySelectorAll("#shopActiveFiltersList button");
        return {
          search: window.location.search,
          pressed: btn ? btn.getAttribute("aria-pressed") : null,
          activeChipsVisible: Boolean(activeWrap && !activeWrap.hidden && chips.length > 0)
        };
      });
      check(
        "Clicking concern pill opens shop.html?concern=sleep-relaxation with active concern filter",
        concernState.search === "?concern=sleep-relaxation" &&
          concernState.pressed === "true" &&
          concernState.activeChipsVisible,
        JSON.stringify(concernState)
      );

      // Click Unscented scent pill -> shop.html?scent=Unscented
      await discPage.goto(`${fixtureServer.baseUrl}/`, { waitUntil: "networkidle" });
      await Promise.all([
        discPage.waitForNavigation({ waitUntil: "networkidle" }),
        discPage.click('a.home-discovery-pill[href="shop.html?scent=Unscented"]')
      ]);
      const scentState = await discPage.evaluate(() => {
        const sel = document.getElementById("scentSelect");
        const activeWrap = document.getElementById("shopActiveFilters");
        const chips = document.querySelectorAll("#shopActiveFiltersList button");
        return {
          search: window.location.search,
          scentValue: sel ? sel.value : null,
          activeChipsVisible: Boolean(activeWrap && !activeWrap.hidden && chips.length > 0)
        };
      });
      check(
        "Clicking scent pill opens shop.html?scent=Unscented with active scent filter",
        scentState.search === "?scent=Unscented" &&
          scentState.scentValue === "Unscented" &&
          scentState.activeChipsVisible,
        JSON.stringify(scentState)
      );

      // Click Take the Quiz CTA -> shop.html#quiz launches #apothecary-quiz-modal
      await discPage.goto(`${fixtureServer.baseUrl}/`, { waitUntil: "networkidle" });
      await Promise.all([
        discPage.waitForNavigation({ waitUntil: "networkidle" }),
        discPage.click('#home-quiz-section a.home-quiz-cta[href="shop.html#quiz"]')
      ]);
      await discPage.waitForSelector("#apothecary-quiz-modal[open]", { timeout: 10000 });
      const quizModalOpen = await discPage.evaluate(() => {
        const dlg = document.getElementById("apothecary-quiz-modal");
        return Boolean(dlg && dlg.open && window.location.hash === "#quiz");
      });
      check(
        "Clicking Take the Quiz on homepage opens shop.html#quiz and launches #apothecary-quiz-modal",
        quizModalOpen
      );
    } finally {
      await discCtx.close();
    }
  } finally {
    if (browser) await browser.close();
    await fixtureServer.close();
  }

  console.log("\n================================================================");
  console.log(`mobile-touch-targets.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (failed > 0) {
    console.error("\nFAILURES:");
    failures.forEach((f) => console.error(f));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN mobile-touch-targets.browser.test.js:", err);
  process.exit(1);
});
