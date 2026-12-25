/**
 * @fileoverview Mobile (390x844) layout regression checks for compact product
 * cards, fallback free-shipping announcement bar, and the mobile nav drawer.
 *
 * Verifies:
 *   1. Every 2-column row in #shopGrid and #featuredGrid aligns `.card-foot`
 *      and Add to Cart buttons along a shared bottom edge with no overlap.
 *   2. When no upcoming pop-up event is scheduled, `#yl-countdown-ticker`
 *      applies `is-fallback-countdown` and shows the $40 free-shipping offer
 *      below 1100px; when a future event is scheduled, `is-fallback-countdown`
 *      is not applied and the active countdown stays visible.
 *   3. Opening the mobile nav drawer sizes `.nav-links` to the viewport and
 *      keeps `.nav-mobile-lang-select` unclipped inside 844px.
 *
 * Run: node scripts/mobile-shop-layout.browser.test.js
 */

/* global window, document, getComputedStyle */

const path = require("path");
const { chromium } = require("playwright");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const VIEWPORT = { width: 390, height: 844 };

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

function emptyEventsJs() {
  return "window.YL_EVENTS = " + JSON.stringify({ upcoming: [], past: [] }) + ";\n";
}

function futureEventsJs() {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
  const [y, m, d] = today.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + 14)).toISOString().slice(0, 10);
  return (
    "window.YL_EVENTS = " +
    JSON.stringify({
      upcoming: [
        {
          id: "fixture-mobile-market",
          date,
          dateLabel: date + " · 10am–2pm",
          name: "Fixture Night Market",
          type: "Market",
          location: "Landrum, SC",
          zip: "29356"
        }
      ],
      past: []
    }) +
    ";\n"
  );
}

function startServer(eventsBodyFn) {
  const server = createStaticServer(ROOT, {
    onRequest(req, res, ctx) {
      if (ctx.pathname !== "/assets/js/events-data.js") return false;
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      res.end(eventsBodyFn());
      return true;
    }
  });
  return listenLoopback(server, 0);
}

async function checkGridRowAlignment(page, gridSelector, label) {
  await page.waitForFunction(
    (sel) => document.querySelectorAll(sel + " > .card[data-id]").length >= 2,
    gridSelector,
    { timeout: 15000 }
  );
  const result = await page.evaluate((sel) => {
    const cards = Array.from(document.querySelectorAll(sel + " > .card[data-id]"));
    const rows = new Map();
    const overlaps = [];
    for (const card of cards) {
      const cr = card.getBoundingClientRect();
      const foot = card.querySelector(".card-foot");
      if (!foot) continue;
      const fr = foot.getBoundingClientRect();
      const btn = foot.querySelector(".card-foot-row > .btn");
      const br = btn ? btn.getBoundingClientRect() : null;
      const body = card.querySelector(".card-body");
      if (body) {
        for (const child of Array.from(body.children)) {
          if (child === foot || getComputedStyle(child).display === "none") continue;
          const sr = child.getBoundingClientRect();
          if (sr.height > 0 && sr.bottom > fr.top + 1) {
            overlaps.push({
              id: card.dataset.id,
              childClass: child.className,
              childBottom: Math.round(sr.bottom),
              footTop: Math.round(fr.top)
            });
          }
        }
      }
      const rowKey = Math.round(cr.top / 4) * 4;
      if (!rows.has(rowKey)) rows.set(rowKey, []);
      rows.get(rowKey).push({
        id: card.dataset.id,
        footBottom: fr.bottom,
        btnBottom: br ? br.bottom : null
      });
    }
    const pairRows = Array.from(rows.values()).filter((r) => r.length >= 2);
    const misalignedFoot = [];
    const misalignedBtn = [];
    for (const row of pairRows) {
      const footBottoms = row.map((item) => item.footBottom);
      const footSpread = Math.max(...footBottoms) - Math.min(...footBottoms);
      if (footSpread > 1.5) {
        misalignedFoot.push({ ids: row.map((i) => i.id), spread: Number(footSpread.toFixed(2)) });
      }
      const btnBottoms = row.map((item) => item.btnBottom).filter((v) => v !== null);
      if (btnBottoms.length >= 2) {
        const btnSpread = Math.max(...btnBottoms) - Math.min(...btnBottoms);
        if (btnSpread > 1.5) {
          misalignedBtn.push({ ids: row.map((i) => i.id), spread: Number(btnSpread.toFixed(2)) });
        }
      }
    }
    return {
      cardCount: cards.length,
      pairRowCount: pairRows.length,
      misalignedFoot,
      misalignedBtn,
      overlaps
    };
  }, gridSelector);

  check(
    `${label}: found 2-column card rows (${result.pairRowCount} rows across ${result.cardCount} cards)`,
    result.pairRowCount > 0
  );
  check(
    `${label}: every 2-column row has aligned .card-foot bottom edges`,
    result.pairRowCount > 0 && result.misalignedFoot.length === 0,
    result.misalignedFoot.length ? JSON.stringify(result.misalignedFoot) : ""
  );
  check(
    `${label}: every 2-column row has aligned Add to Cart buttons`,
    result.pairRowCount > 0 && result.misalignedBtn.length === 0,
    result.misalignedBtn.length ? JSON.stringify(result.misalignedBtn) : ""
  );
  check(
    `${label}: .card-foot does not overlap upper card content`,
    result.overlaps.length === 0,
    result.overlaps.length ? JSON.stringify(result.overlaps) : ""
  );
}

async function run() {
  const emptyServer = await startServer(emptyEventsJs);
  const futureServer = await startServer(futureEventsJs);
  const emptyBase = `http://127.0.0.1:${emptyServer.address().port}`;
  const futureBase = `http://127.0.0.1:${futureServer.address().port}`;
  let browser;

  try {
    const launchOpts = { headless: true };
    if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
      launchOpts.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    }
    browser = await chromium.launch(launchOpts);
    const context = await browser.newContext({
      viewport: VIEWPORT,
      isMobile: true,
      hasTouch: true
    });
    const page = await context.newPage();

    // 1. shop.html with empty upcoming events
    await page.goto(emptyBase + "/shop.html", { waitUntil: "networkidle" });
    await checkGridRowAlignment(page, "#shopGrid", "shop.html @390x844");

    const shopAnnouncement = await page.evaluate(() => {
      const bar = document.getElementById("yl-countdown-ticker");
      const content = bar && bar.querySelector(".announcement-content");
      const seg = bar && bar.querySelector(".announcement-segment");
      const sep = bar && bar.querySelector(".announcement-sep");
      return {
        hasFallbackClass: !!(bar && bar.classList.contains("is-fallback-countdown")),
        contentDisplay: content ? getComputedStyle(content).display : null,
        sepDisplay: sep ? getComputedStyle(sep).display : null,
        segDisplay: seg ? getComputedStyle(seg).display : null,
        segVisible: !!(seg && seg.getBoundingClientRect().width > 0),
        segText: seg ? seg.textContent.trim() : "",
        barHeight: bar ? Math.round(bar.getBoundingClientRect().height) : 0
      };
    });
    check(
      "shop.html @390x844: empty pop-up state enables is-fallback-countdown and shows $40 free shipping",
      shopAnnouncement.hasFallbackClass &&
        shopAnnouncement.contentDisplay === "none" &&
        shopAnnouncement.sepDisplay === "none" &&
        shopAnnouncement.segVisible &&
        /\$40/.test(shopAnnouncement.segText) &&
        shopAnnouncement.barHeight < 50,
      JSON.stringify(shopAnnouncement)
    );

    // 2. Mobile nav drawer height & unclipped Language selector at 390x844
    await page.click(".nav-toggle");
    await page.waitForSelector(".nav-links.open", { timeout: 5000 });
    await page.waitForTimeout(300);
    const navState = await page.evaluate(() => {
      const nav = document.getElementById("navLinks");
      const lang = document.querySelector(".nav-mobile-lang-select");
      const navRect = nav ? nav.getBoundingClientRect() : null;
      const langRect = lang ? lang.getBoundingClientRect() : null;
      return {
        hasLangSelect: !!lang,
        navTop: navRect ? Math.round(navRect.top) : null,
        navBottom: navRect ? Math.round(navRect.bottom) : null,
        langTop: langRect ? Math.round(langRect.top) : null,
        langBottom: langRect ? Math.round(langRect.bottom) : null,
        langHeight: langRect ? Math.round(langRect.height) : null,
        viewportH: window.innerHeight
      };
    });
    check(
      "shop.html @390x844: mobile nav drawer stays within viewport and .nav-mobile-lang-select is unclipped",
      navState.hasLangSelect &&
        navState.navBottom !== null &&
        navState.navBottom <= navState.viewportH + 1 &&
        navState.langTop !== null &&
        navState.langBottom !== null &&
        navState.langTop >= navState.navTop &&
        navState.langBottom <= navState.viewportH &&
        navState.langHeight > 0,
      JSON.stringify(navState)
    );

    // 3. index.html with empty upcoming events
    await page.goto(emptyBase + "/index.html", { waitUntil: "networkidle" });
    await checkGridRowAlignment(page, "#featuredGrid", "index.html @390x844");
    const homeFallback = await page.evaluate(() => {
      const bar = document.getElementById("yl-countdown-ticker");
      const seg = bar && bar.querySelector(".announcement-segment");
      return {
        hasFallbackClass: !!(bar && bar.classList.contains("is-fallback-countdown")),
        segVisible: !!(seg && seg.getBoundingClientRect().width > 0),
        segText: seg ? seg.textContent.trim() : ""
      };
    });
    check(
      "index.html @390x844: empty pop-up state shows $40 free shipping",
      homeFallback.hasFallbackClass && homeFallback.segVisible && /\$40/.test(homeFallback.segText),
      JSON.stringify(homeFallback)
    );

    // 4. index.html with an active future pop-up event
    await page.goto(futureBase + "/index.html", { waitUntil: "networkidle" });
    const homeActive = await page.evaluate(() => {
      const bar = document.getElementById("yl-countdown-ticker");
      const content = bar && bar.querySelector(".announcement-content");
      const seg = bar && bar.querySelector(".announcement-segment");
      return {
        hasFallbackClass: !!(bar && bar.classList.contains("is-fallback-countdown")),
        contentVisible: !!(content && content.getBoundingClientRect().width > 0),
        contentText: content ? content.textContent.trim() : "",
        segDisplay: seg ? getComputedStyle(seg).display : null
      };
    });
    check(
      "index.html @390x844: active future pop-up keeps countdown visible without is-fallback-countdown",
      !homeActive.hasFallbackClass &&
        homeActive.contentVisible &&
        homeActive.contentText.includes("Fixture Night Market") &&
        homeActive.segDisplay === "none",
      JSON.stringify(homeActive)
    );

    await context.close();
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => emptyServer.close(resolve));
    await new Promise((resolve) => futureServer.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`mobile-shop-layout.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN mobile-shop-layout.browser.test.js:", err);
  process.exit(1);
});
