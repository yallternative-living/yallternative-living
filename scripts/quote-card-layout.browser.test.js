#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Playwright layout regression checks for `.quote-card` alignment
 * and intrinsic review card heights across desktop (1280x800), portrait tablet
 * (768x1024), and mobile (390x844) viewports.
 *
 * Verifies:
 *   1. `index.html` @ 1280x800 and 768x1024: testimonial `.quote-card` items
 *      in the same grid row share equal card heights and aligned `footer`
 *      bottom offsets (spread <= 2px) with >= 14px separation above `footer`.
 *   2. `reviews.html` @ 1280x800 and 768x1024: `.reviews-list .quote-card`
 *      items size intrinsically (`height: auto`), avoiding stretched empty
 *      bottom voids while preserving natural spacing for `.review-owner-reply`.
 *   3. `products/frankincense-salve.html` @ 1280x800 and 768x1024: product
 *      review cards in `.reviews-list` size intrinsically with no stretched
 *      bottom voids.
 *   4. Mobile 390x844 (`playwrightMobileContextOptions("iphone")`): zero
 *      horizontal overflow and no stretched bottom voids on all three pages.
 *
 * Run: node scripts/quote-card-layout.browser.test.js
 */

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

async function measureQuoteCards(page, containerSelector) {
  return page.evaluate((sel) => {
    const container = document.querySelector(sel);
    if (!container) return { missing: true, containerWidth: 0, cards: [], rows: [] };
    const containerWidth = Number(container.getBoundingClientRect().width.toFixed(2));
    const cards = Array.from(container.querySelectorAll(".quote-card"));
    const metrics = cards.map((card, idx) => {
      const cardRect = card.getBoundingClientRect();
      const cardStyle = getComputedStyle(card);
      const padBottom = parseFloat(cardStyle.paddingBottom) || 0;
      const borderBottom = parseFloat(cardStyle.borderBottomWidth) || 0;
      const footer = card.querySelector("footer");
      const footerRect = footer ? footer.getBoundingClientRect() : null;
      const footerStyle = footer ? getComputedStyle(footer) : null;
      const quoteEl = card.querySelector("p, blockquote");
      const quoteRect = quoteEl ? quoteEl.getBoundingClientRect() : null;
      const lastChild = card.lastElementChild;
      const lastChildRect = lastChild ? lastChild.getBoundingClientRect() : null;
      const innerBottom = cardRect.bottom - borderBottom - padBottom;
      const bottomVoid = lastChildRect ? innerBottom - lastChildRect.bottom : 0;
      const hasOwnerReply = Boolean(card.querySelector(".review-owner-reply"));

      return {
        idx,
        display: cardStyle.display,
        flexDirection: cardStyle.flexDirection,
        top: Number(cardRect.top.toFixed(2)),
        bottom: Number(cardRect.bottom.toFixed(2)),
        width: Number(cardRect.width.toFixed(2)),
        height: Number(cardRect.height.toFixed(2)),
        footerBottom: footerRect ? Number(footerRect.bottom.toFixed(2)) : null,
        footerTop: footerRect ? Number(footerRect.top.toFixed(2)) : null,
        footerPaddingTop: footerStyle ? parseFloat(footerStyle.paddingTop) || 0 : 0,
        quoteBottom: quoteRect ? Number(quoteRect.bottom.toFixed(2)) : null,
        bottomVoid: Number(bottomVoid.toFixed(2)),
        hasOwnerReply
      };
    });

    // Group cards into visual rows by top coordinate (within 4px tolerance).
    const rows = [];
    for (const m of metrics) {
      let row = rows.find((r) => Math.abs(r[0].top - m.top) <= 4);
      if (!row) {
        row = [];
        rows.push(row);
      }
      row.push(m);
    }

    return {
      missing: false,
      containerWidth,
      alignItems: getComputedStyle(container).alignItems,
      cards: metrics,
      rows
    };
  }, containerSelector);
}

async function measureGridCards(page, containerSelector, cardSelector, mediaSelector) {
  return page.evaluate(
    ({ sel, cardSel, mediaSel }) => {
      const container = document.querySelector(sel);
      if (!container) return { missing: true, containerWidth: 0, cards: [] };
      const containerWidth = Number(container.getBoundingClientRect().width.toFixed(2));
      const cards = Array.from(container.querySelectorAll(cardSel)).map((card, idx) => {
        const rect = card.getBoundingClientRect();
        const style = getComputedStyle(card);
        const media = mediaSel ? card.querySelector(mediaSel) : null;
        const mediaRect = media ? media.getBoundingClientRect() : null;
        return {
          idx,
          flexDirection: style.flexDirection,
          width: Number(rect.width.toFixed(2)),
          height: Number(rect.height.toFixed(2)),
          top: Number(rect.top.toFixed(2)),
          mediaWidth: mediaRect ? Number(mediaRect.width.toFixed(2)) : null,
          mediaHeight: mediaRect ? Number(mediaRect.height.toFixed(2)) : null
        };
      });
      return { missing: false, containerWidth, cards };
    },
    { sel: containerSelector, cardSel: cardSelector, mediaSel: mediaSelector }
  );
}

async function run() {
  const server = await startStaticServer({ root: ROOT });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const executablePath =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    process.env.PLAYWRIGHT_EXECUTABLE_PATH ||
    undefined;

  let browser;
  try {
    browser = wrapBrowserWithErrorCollector(
      await chromium.launch({
        headless: true,
        executablePath,
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu"]
      })
    );

    const viewports = [
      { label: "1280x800", width: 1280, height: 800 },
      { label: "768x1024", width: 768, height: 1024 }
    ];

    for (const vp of viewports) {
      console.log(`\n[${vp.label}] Quote card footer alignment and review card heights`);
      const ctx = await browser.newContext(
        playwrightLocalOnlyContextOptions({
          viewport: { width: vp.width, height: vp.height }
        })
      );
      const page = await ctx.newPage();
      await enableLocalOnlyRequestInterception(page);
      try {
        // 1. Homepage testimonials: equal-height rows with bottom-aligned footers
        await page.goto(`${baseUrl}/index.html`, { waitUntil: "networkidle" });
        const homeOverflow = await measureHorizontalOverflow(page);
        check(
          `index.html @${vp.label}: zero horizontal overflow`,
          !homeOverflow.hasOverflow,
          `overflow=${homeOverflow.overflowPx}px`
        );

        const home = await measureQuoteCards(page, ".grid.grid-3:has(.quote-card)");
        check(
          `index.html @${vp.label}: renders testimonial .quote-card grid`,
          !home.missing && home.cards.length >= 2,
          `count=${home.cards.length}`
        );

        const multiCardRows = home.rows.filter((r) => r.length >= 2);
        check(
          `index.html @${vp.label}: at least one multi-card row exists`,
          multiCardRows.length >= 1,
          `rows=${home.rows.map((r) => r.length).join(",")}`
        );

        for (let rIdx = 0; rIdx < multiCardRows.length; rIdx++) {
          const row = multiCardRows[rIdx];
          const heights = row.map((c) => c.height);
          const heightSpread = Math.max(...heights) - Math.min(...heights);
          const footerBottoms = row.map((c) => c.footerBottom);
          const footerSpread = Math.max(...footerBottoms) - Math.min(...footerBottoms);

          check(
            `index.html @${vp.label} row ${rIdx}: cards stay equal height (spread <= 2px)`,
            heightSpread <= 2,
            `heights=${heights.join(",")}, spread=${heightSpread.toFixed(2)}px`
          );
          check(
            `index.html @${vp.label} row ${rIdx}: footers align on shared baseline (spread <= 2px)`,
            footerSpread <= 2,
            `footerBottoms=${footerBottoms.join(",")}, spread=${footerSpread.toFixed(2)}px`
          );
        }

        const minHomeFooterGap = Math.min(
          ...home.cards.map((c) =>
            c.footerTop !== null && c.quoteBottom !== null
              ? c.footerTop + c.footerPaddingTop - c.quoteBottom
              : 0
          )
        );
        check(
          `index.html @${vp.label}: >= 14px minimum gap above testimonial footers`,
          minHomeFooterGap >= 13.5,
          `minGap=${minHomeFooterGap.toFixed(2)}px`
        );

        if (vp.label === "768x1024") {
          const lastQuote = home.cards[home.cards.length - 1];
          check(
            `index.html @${vp.label}: orphaned third testimonial spans full grid width`,
            home.cards.length % 2 === 1 && Math.abs(lastQuote.width - home.containerWidth) <= 2,
            `lastWidth=${lastQuote.width}px, containerWidth=${home.containerWidth}px`
          );

          await page
            .waitForSelector("#socialFeedGrid .ugc-card", { timeout: 5000 })
            .catch(() => {});
          const social = await measureGridCards(
            page,
            "#socialFeedGrid",
            ".ugc-card",
            ".ugc-card-media"
          );
          const lastSocial = social.cards[social.cards.length - 1];
          check(
            `index.html @${vp.label}: #socialFeedGrid orphaned odd card spans full width in horizontal row`,
            !social.missing &&
              social.cards.length >= 3 &&
              social.cards.length % 2 === 1 &&
              Math.abs(lastSocial.width - social.containerWidth) <= 2 &&
              lastSocial.flexDirection === "row" &&
              lastSocial.mediaWidth !== null &&
              lastSocial.mediaWidth > lastSocial.width * 0.42 &&
              lastSocial.mediaWidth < lastSocial.width * 0.55,
            lastSocial
              ? `count=${social.cards.length}, width=${lastSocial.width}/${social.containerWidth}, dir=${lastSocial.flexDirection}, mediaWidth=${lastSocial.mediaWidth}`
              : `missing=${social.missing}, count=${social.cards.length}`
          );
        }

        // 2. Reviews hub: intrinsic card heights, no stretched bottom voids
        await page.goto(`${baseUrl}/reviews.html`, { waitUntil: "networkidle" });
        const reviewsOverflow = await measureHorizontalOverflow(page);
        check(
          `reviews.html @${vp.label}: zero horizontal overflow`,
          !reviewsOverflow.hasOverflow,
          `overflow=${reviewsOverflow.overflowPx}px`
        );

        const reviews = await measureQuoteCards(page, "#reviewsGrid.reviews-list");
        check(
          `reviews.html @${vp.label}: renders .reviews-list with align-items: start`,
          !reviews.missing && reviews.cards.length >= 3 && reviews.alignItems === "start",
          `count=${reviews.cards.length}, alignItems=${reviews.alignItems}`
        );

        if (vp.label === "768x1024") {
          const maxReviewWidth = Math.max(...reviews.cards.map((c) => c.width));
          check(
            `reviews.html @${vp.label}: variable-length .reviews-list stays two-column (no full-width span)`,
            maxReviewWidth < reviews.containerWidth * 0.6,
            `maxWidth=${maxReviewWidth}px, containerWidth=${reviews.containerWidth}px`
          );
        }

        const maxReviewsVoid = Math.max(...reviews.cards.map((c) => c.bottomVoid));
        check(
          `reviews.html @${vp.label}: no stretched bottom void inside review cards (<= 20px)`,
          maxReviewsVoid <= 20,
          `maxBottomVoid=${maxReviewsVoid.toFixed(2)}px`
        );

        const reviewsMixedRows = reviews.rows.filter(
          (r) =>
            r.length >= 2 &&
            Math.max(...r.map((c) => c.height)) - Math.min(...r.map((c) => c.height)) > 30
        );
        check(
          `reviews.html @${vp.label}: review rows preserve intrinsic varying heights instead of stretching`,
          reviewsMixedRows.length >= 1,
          `rowSpreads=${reviews.rows
            .slice(0, 4)
            .map((r) =>
              (Math.max(...r.map((c) => c.height)) - Math.min(...r.map((c) => c.height))).toFixed(1)
            )
            .join(",")}`
        );

        // 3. Product detail page reviews: intrinsic card heights, no stretched bottom voids
        await page.goto(`${baseUrl}/products/frankincense-salve.html`, {
          waitUntil: "networkidle"
        });
        const pdpOverflow = await measureHorizontalOverflow(page);
        check(
          `products/frankincense-salve.html @${vp.label}: zero horizontal overflow`,
          !pdpOverflow.hasOverflow,
          `overflow=${pdpOverflow.overflowPx}px`
        );

        const pdp = await measureQuoteCards(page, "#pdpReviewsGrid.reviews-list");
        check(
          `products/frankincense-salve.html @${vp.label}: renders .reviews-list with align-items: start`,
          !pdp.missing && pdp.cards.length >= 2 && pdp.alignItems === "start",
          `count=${pdp.cards.length}, alignItems=${pdp.alignItems}`
        );

        if (vp.label === "768x1024") {
          const maxPdpWidth = Math.max(...pdp.cards.map((c) => c.width));
          check(
            `products/frankincense-salve.html @${vp.label}: variable-length .reviews-list stays two-column`,
            maxPdpWidth < pdp.containerWidth * 0.6,
            `maxWidth=${maxPdpWidth}px, containerWidth=${pdp.containerWidth}px`
          );
        }

        const maxPdpVoid = Math.max(...pdp.cards.map((c) => c.bottomVoid));
        check(
          `products/frankincense-salve.html @${vp.label}: no stretched bottom void inside review cards (<= 20px)`,
          maxPdpVoid <= 20,
          `maxBottomVoid=${maxPdpVoid.toFixed(2)}px`
        );

        const pdpMixedRows = pdp.rows.filter(
          (r) =>
            r.length >= 2 &&
            Math.max(...r.map((c) => c.height)) - Math.min(...r.map((c) => c.height)) > 30
        );
        check(
          `products/frankincense-salve.html @${vp.label}: PDP review rows preserve intrinsic varying heights`,
          pdpMixedRows.length >= 1,
          `rowSpreads=${pdp.rows
            .map((r) =>
              (Math.max(...r.map((c) => c.height)) - Math.min(...r.map((c) => c.height))).toFixed(1)
            )
            .join(",")}`
        );

        if (vp.label === "768x1024") {
          // 4. 404 Popular Picks: orphaned third card spans full grid width in horizontal banner layout
          await page.goto(`${baseUrl}/404.html`, { waitUntil: "networkidle" });
          const notFoundOverflow = await measureHorizontalOverflow(page);
          check(
            `404.html @${vp.label}: zero horizontal overflow`,
            !notFoundOverflow.hasOverflow,
            `overflow=${notFoundOverflow.overflowPx}px`
          );

          await page
            .waitForSelector("#notFoundPopularGrid .card[data-id]", { timeout: 5000 })
            .catch(() => {});
          const popular = await measureGridCards(
            page,
            "#notFoundPopularGrid",
            ".card[data-id]",
            ".card-media"
          );
          const lastPopular = popular.cards[popular.cards.length - 1];
          check(
            `404.html @${vp.label}: #notFoundPopularGrid orphaned third card spans full width in horizontal row`,
            !popular.missing &&
              popular.cards.length === 3 &&
              Math.abs(lastPopular.width - popular.containerWidth) <= 2 &&
              lastPopular.flexDirection === "row" &&
              lastPopular.mediaWidth !== null &&
              lastPopular.mediaWidth > lastPopular.width * 0.42 &&
              lastPopular.mediaWidth < lastPopular.width * 0.55,
            lastPopular
              ? `count=${popular.cards.length}, width=${lastPopular.width}/${popular.containerWidth}, dir=${lastPopular.flexDirection}, mediaWidth=${lastPopular.mediaWidth}`
              : `missing=${popular.missing}, count=${popular.cards.length}`
          );
        }
      } finally {
        await ctx.close();
      }
    }

    // 4. Mobile regression check (390x844)
    console.log("\n[390x844 mobile] Quote card and review card layout preservation");
    const mobileCtx = await browser.newContext(
      playwrightLocalOnlyContextOptions(playwrightMobileContextOptions("iphone"))
    );
    const mobilePage = await mobileCtx.newPage();
    await enableLocalOnlyRequestInterception(mobilePage);
    try {
      const mobileTargets = [
        { pagePath: "/index.html", selector: ".grid.grid-3:has(.quote-card)" },
        { pagePath: "/reviews.html", selector: "#reviewsGrid.reviews-list" },
        { pagePath: "/products/frankincense-salve.html", selector: "#pdpReviewsGrid.reviews-list" }
      ];
      for (const target of mobileTargets) {
        await mobilePage.goto(`${baseUrl}${target.pagePath}`, { waitUntil: "networkidle" });
        const overflow = await measureHorizontalOverflow(mobilePage);
        check(
          `${target.pagePath} @390x844: zero horizontal overflow`,
          !overflow.hasOverflow,
          `overflow=${overflow.overflowPx}px`
        );
        const measured = await measureQuoteCards(mobilePage, target.selector);
        const maxVoid = measured.cards.length
          ? Math.max(...measured.cards.map((c) => c.bottomVoid))
          : Infinity;
        check(
          `${target.pagePath} @390x844: cards size cleanly with no bottom void (<= 20px)`,
          !measured.missing && measured.cards.length >= 1 && maxVoid <= 20,
          `count=${measured.cards.length}, maxBottomVoid=${maxVoid}`
        );

        if (target.pagePath === "/index.html") {
          await mobilePage
            .waitForSelector("#socialFeedGrid .ugc-card", { timeout: 5000 })
            .catch(() => {});
          const mobileSocial = await measureGridCards(
            mobilePage,
            "#socialFeedGrid",
            ".ugc-card",
            ".ugc-card-media"
          );
          const allColumn =
            mobileSocial.cards.length >= 1 &&
            mobileSocial.cards.every((c) => c.flexDirection === "column");
          check(
            `/index.html @390x844: #socialFeedGrid cards stack vertically`,
            !mobileSocial.missing && allColumn,
            `dirs=${mobileSocial.cards.map((c) => c.flexDirection).join(",")}`
          );
        }
      }

      await mobilePage.goto(`${baseUrl}/404.html`, { waitUntil: "networkidle" });
      const mobile404Overflow = await measureHorizontalOverflow(mobilePage);
      check(
        `/404.html @390x844: zero horizontal overflow`,
        !mobile404Overflow.hasOverflow,
        `overflow=${mobile404Overflow.overflowPx}px`
      );
      await mobilePage
        .waitForSelector("#notFoundPopularGrid .card[data-id]", { timeout: 5000 })
        .catch(() => {});
      const mobilePopular = await measureGridCards(
        mobilePage,
        "#notFoundPopularGrid",
        ".card[data-id]",
        ".card-media"
      );
      const allPopColumn =
        mobilePopular.cards.length === 3 &&
        mobilePopular.cards.every((c) => c.flexDirection === "column");
      check(
        `/404.html @390x844: #notFoundPopularGrid cards stack vertically`,
        !mobilePopular.missing && allPopColumn,
        `dirs=${mobilePopular.cards.map((c) => c.flexDirection).join(",")}`
      );
    } finally {
      await mobileCtx.close();
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN quote-card-layout.browser.test.js:", err);
  process.exit(1);
});
