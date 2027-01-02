/**
 * @fileoverview Mobile and desktop footer layout regression checks for the
 * separated copyright prose (`.footer-copyright`) and legal links nav
 * (`.footer-legal`).
 *
 * Verifies:
 *   1. Mobile 390x844 EN (`events.html`, `index.html`): `.footer-copyright`
 *      uses normal reading line-height (<= 24px) with no trailing middot,
 *      `.footer-legal` stacks below `.footer-copyright`, middot separators are
 *      hidden, all 4 `.footer-bottom a` links stay on 1 line with >= 44px
 *      touch-target height, non-overlapping boxes, >= 8px vertical edge gap
 *      between wrapped rows, and zero horizontal overflow occurs.
 *   2. Mobile 360x640 ES (`events.html`): Spanish copyright text translates
 *      cleanly without trailing middots or 44px vertical gaps, all 4 Spanish
 *      legal links stay on 1 line with >= 44px height, >= 24px center spacing,
 *      non-overlapping boxes, >= 8px vertical edge gap between wrapped rows,
 *      and zero horizontal overflow.
 *   3. Desktop 1280x800 EN (`events.html`): `.footer-copyright` and
 *      `.footer-legal` remain inline in `.footer-bottom-meta` with visible CSS
 *      middot separators and >= 24px link heights.
 *
 * Run: node scripts/footer-mobile-layout.browser.test.js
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

async function inspectFooter(page) {
  return page.evaluate(() => {
    const footerBottom = document.querySelector(".footer-bottom");
    const meta = document.querySelector(".footer-bottom-meta");
    const copyright = document.querySelector(".footer-copyright");
    const legal = document.querySelector(".footer-legal");
    const links = Array.from(document.querySelectorAll(".footer-bottom a"));
    if (!footerBottom || !meta || !copyright || !legal) {
      return {
        missing: true,
        hasFooterBottom: Boolean(footerBottom),
        hasMeta: Boolean(meta),
        hasCopyright: Boolean(copyright),
        hasLegal: Boolean(legal)
      };
    }

    const copyrightStyle = getComputedStyle(copyright);
    const copyrightRect = copyright.getBoundingClientRect();
    const legalRect = legal.getBoundingClientRect();
    const copyrightText = (copyright.textContent || "").replace(/\s+/g, " ").trim();

    const legalLiteralMiddots = Array.from(legal.childNodes).filter(
      (n) => n.nodeType === 3 && /[·\u00b7]/.test(n.textContent || "")
    ).length;

    const linkMetrics = links.map((a) => {
      const rect = a.getBoundingClientRect();
      const beforeStyle = getComputedStyle(a, "::before");
      return {
        text: (a.textContent || "").replace(/\s+/g, " ").trim(),
        lineBoxes: a.getClientRects().length,
        width: Number(rect.width.toFixed(1)),
        height: Number(rect.height.toFixed(1)),
        top: Number(rect.top.toFixed(1)),
        bottom: Number(rect.bottom.toFixed(1)),
        left: Number(rect.left.toFixed(1)),
        right: Number(rect.right.toFixed(1)),
        beforeContent: beforeStyle.content
      };
    });

    const overlaps = [];
    let minCenterDist = Infinity;
    for (let i = 0; i < linkMetrics.length; i++) {
      for (let j = i + 1; j < linkMetrics.length; j++) {
        const a = linkMetrics[i];
        const b = linkMetrics[j];
        const overlap =
          a.right > b.left + 0.5 &&
          a.left < b.right - 0.5 &&
          a.bottom > b.top + 0.5 &&
          a.top < b.bottom - 0.5;
        if (overlap) {
          overlaps.push([a.text, b.text]);
        }
        const dx = (a.left + a.right) / 2 - (b.left + b.right) / 2;
        const dy = (a.top + a.bottom) / 2 - (b.top + b.bottom) / 2;
        const dist = Math.hypot(dx, dy);
        if (dist < minCenterDist) minCenterDist = dist;
      }
    }

    const rows = [];
    const sortedLinks = [...linkMetrics].sort((a, b) => a.top - b.top);
    for (const link of sortedLinks) {
      const existingRow = rows.find((r) => Math.abs(r.top - link.top) <= 4);
      if (existingRow) {
        existingRow.top = Math.min(existingRow.top, link.top);
        existingRow.bottom = Math.max(existingRow.bottom, link.bottom);
        existingRow.links.push(link.text);
      } else {
        rows.push({ top: link.top, bottom: link.bottom, links: [link.text] });
      }
    }
    let minRowGap = null;
    if (rows.length >= 2) {
      let minGap = Infinity;
      for (let i = 0; i < rows.length - 1; i++) {
        const gap = rows[i + 1].top - rows[i].bottom;
        if (gap < minGap) minGap = gap;
      }
      minRowGap = Number(minGap.toFixed(1));
    }

    return {
      missing: false,
      copyrightText,
      copyrightEndsWithMiddot: /[·\u00b7]\s*$/.test(copyrightText),
      copyrightLineHeight: Number(parseFloat(copyrightStyle.lineHeight).toFixed(2)),
      copyrightHeight: Number(copyrightRect.height.toFixed(1)),
      copyrightTop: Number(copyrightRect.top.toFixed(1)),
      copyrightBottom: Number(copyrightRect.bottom.toFixed(1)),
      legalTop: Number(legalRect.top.toFixed(1)),
      legalLiteralMiddots,
      linkCount: linkMetrics.length,
      links: linkMetrics,
      overlaps,
      minCenterDist: Number.isFinite(minCenterDist) ? Number(minCenterDist.toFixed(1)) : 0,
      rowCount: rows.length,
      minRowGap
    };
  });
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
        args: ["--no-sandbox", "--disable-setuid-sandbox"]
      })
    );

    // 1. Mobile 390x844 EN (events.html and index.html)
    const enContext = await browser.newContext(
      playwrightLocalOnlyContextOptions(playwrightMobileContextOptions("iphone"))
    );
    const enPage = await enContext.newPage();
    await enableLocalOnlyRequestInterception(enPage);
    try {
      for (const pagePath of ["/events.html", "/index.html"]) {
        await enPage.goto(baseUrl + pagePath, { waitUntil: "networkidle" });
        const m = await inspectFooter(enPage);
        const overflow = await measureHorizontalOverflow(enPage);
        check(
          `${pagePath} @390x844 EN: separated footer elements exist`,
          !m.missing,
          JSON.stringify(m)
        );
        if (!m.missing) {
          check(
            `${pagePath} @390x844 EN: .footer-copyright wraps at normal line-height (<= 24px) with no trailing middot`,
            m.copyrightLineHeight > 0 && m.copyrightLineHeight <= 24 && !m.copyrightEndsWithMiddot,
            JSON.stringify({
              lineHeight: m.copyrightLineHeight,
              height: m.copyrightHeight,
              text: m.copyrightText
            })
          );
          check(
            `${pagePath} @390x844 EN: .footer-legal stacks below .footer-copyright with no middots`,
            m.legalTop >= m.copyrightBottom - 1 &&
              m.legalLiteralMiddots === 0 &&
              m.links.length === 4 &&
              m.links.every((l) => l.beforeContent === "none"),
            JSON.stringify({
              copyrightBottom: m.copyrightBottom,
              legalTop: m.legalTop,
              legalLiteralMiddots: m.legalLiteralMiddots,
              beforeContents: m.links.map((l) => l.beforeContent)
            })
          );
          check(
            `${pagePath} @390x844 EN: all 4 legal links stay on 1 line with >= 44px height, no overlap, >= 24px spacing, and >= 8px vertical row gap`,
            m.linkCount === 4 &&
              m.links.every((l) => l.lineBoxes === 1 && l.height >= 43.5) &&
              m.overlaps.length === 0 &&
              m.minCenterDist >= 23.9 &&
              m.rowCount >= 2 &&
              m.minRowGap !== null &&
              m.minRowGap >= 7.5,
            JSON.stringify({
              links: m.links,
              overlaps: m.overlaps,
              minCenterDist: m.minCenterDist,
              rowCount: m.rowCount,
              minRowGap: m.minRowGap
            })
          );
        }
        check(
          `${pagePath} @390x844 EN: zero horizontal overflow`,
          !overflow.hasOverflow,
          JSON.stringify(overflow)
        );
      }
    } finally {
      await enContext.close();
    }

    // 2. Mobile 360x640 ES (events.html)
    const esContext = await browser.newContext(
      playwrightLocalOnlyContextOptions(playwrightMobileContextOptions("motoG5"))
    );
    await esContext.addInitScript(() => {
      localStorage.setItem("yl-lang", "es");
    });
    const esPage = await esContext.newPage();
    await enableLocalOnlyRequestInterception(esPage);
    try {
      await esPage.goto(baseUrl + "/events.html", { waitUntil: "networkidle" });
      await esPage.waitForFunction(
        () => {
          const el = document.querySelector(".footer-copyright");
          return Boolean(el && /Hecho a mano/i.test(el.textContent || ""));
        },
        null,
        { timeout: 10000 }
      );
      const m = await inspectFooter(esPage);
      const overflow = await measureHorizontalOverflow(esPage);
      check(
        "events.html @360x640 ES: separated footer elements exist",
        !m.missing,
        JSON.stringify(m)
      );
      if (!m.missing) {
        check(
          "events.html @360x640 ES: Spanish .footer-copyright wraps cleanly (line-height <= 24px, height <= 70px, no trailing middot)",
          m.copyrightLineHeight > 0 &&
            m.copyrightLineHeight <= 24 &&
            m.copyrightHeight <= 70 &&
            !m.copyrightEndsWithMiddot,
          JSON.stringify({
            lineHeight: m.copyrightLineHeight,
            height: m.copyrightHeight,
            text: m.copyrightText
          })
        );
        check(
          "events.html @360x640 ES: Spanish .footer-legal stacks below .footer-copyright with no middots",
          m.legalTop >= m.copyrightBottom - 1 &&
            m.legalLiteralMiddots === 0 &&
            m.links.length === 4 &&
            m.links.every((l) => l.beforeContent === "none"),
          JSON.stringify({
            copyrightBottom: m.copyrightBottom,
            legalTop: m.legalTop,
            beforeContents: m.links.map((l) => l.beforeContent)
          })
        );
        check(
          "events.html @360x640 ES: all 4 Spanish legal links stay on 1 line with >= 44px height, no overlap, >= 24px spacing, and >= 8px vertical row gap",
          m.linkCount === 4 &&
            m.links.every((l) => l.lineBoxes === 1 && l.height >= 43.5) &&
            m.overlaps.length === 0 &&
            m.minCenterDist >= 23.9 &&
            m.rowCount >= 2 &&
            m.minRowGap !== null &&
            m.minRowGap >= 7.5,
          JSON.stringify({
            links: m.links,
            overlaps: m.overlaps,
            minCenterDist: m.minCenterDist,
            rowCount: m.rowCount,
            minRowGap: m.minRowGap
          })
        );
      }
      check(
        "events.html @360x640 ES: zero horizontal overflow",
        !overflow.hasOverflow,
        JSON.stringify(overflow)
      );
    } finally {
      await esContext.close();
    }

    // 3. Desktop 1280x800 EN (events.html)
    const desktopContext = await browser.newContext(
      playwrightLocalOnlyContextOptions({
        viewport: { width: 1280, height: 800 },
        isMobile: false,
        hasTouch: false
      })
    );
    const desktopPage = await desktopContext.newPage();
    await enableLocalOnlyRequestInterception(desktopPage);
    try {
      await desktopPage.goto(baseUrl + "/events.html", { waitUntil: "networkidle" });
      const m = await inspectFooter(desktopPage);
      const overflow = await measureHorizontalOverflow(desktopPage);
      check(
        "events.html @1280x800 desktop EN: separated footer elements exist",
        !m.missing,
        JSON.stringify(m)
      );
      if (!m.missing) {
        check(
          "events.html @1280x800 desktop EN: legal links stay inline with CSS middot separators and >= 24px height",
          m.linkCount === 4 &&
            Math.abs(m.legalTop - m.copyrightTop) < 12 &&
            m.links.every(
              (l) =>
                l.lineBoxes === 1 && l.height >= 23.9 && l.height < 40 && l.beforeContent !== "none"
            ) &&
            m.overlaps.length === 0,
          JSON.stringify({
            copyrightTop: m.copyrightTop,
            legalTop: m.legalTop,
            links: m.links,
            overlaps: m.overlaps
          })
        );
      }
      check(
        "events.html @1280x800 desktop EN: zero horizontal overflow",
        !overflow.hasOverflow,
        JSON.stringify(overflow)
      );
    } finally {
      await desktopContext.close();
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`footer-mobile-layout.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN footer-mobile-layout.browser.test.js:", err);
  process.exit(1);
});
