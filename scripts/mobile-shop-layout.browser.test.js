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

const path = require("path");
const { chromium } = require("playwright");
const { wrapBrowserWithErrorCollector } = require("./lib/browser-error-collector.js");
const { startStaticServer } = require("./serve.js");
const {
  playwrightMobileContextOptions,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");
const {
  playwrightLocalOnlyContextOptions,
  enableLocalOnlyRequestInterception
} = require("./lib/browser-readiness.js");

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
  return startStaticServer({
    root: ROOT,
    onRequest(req, res, ctx) {
      if (ctx.pathname !== "/assets/js/events-data.js") return false;
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      res.end(eventsBodyFn());
      return true;
    }
  });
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

async function checkShopCardMediaGeometry(page, label) {
  await page.waitForFunction(
    () => document.querySelectorAll("#shopGrid > .card[data-id]").length >= 4,
    null,
    { timeout: 15000 }
  );

  const result = await page.evaluate(async () => {
    const rectsOverlap = (a, b) =>
      a.width > 0 &&
      a.height > 0 &&
      b.width > 0 &&
      b.height > 0 &&
      a.left < b.right - 0.5 &&
      a.right > b.left + 0.5 &&
      a.top < b.bottom - 0.5 &&
      a.bottom > b.top + 0.5;

    const inspectCard = (card, phase) => {
      const id = card.dataset.id;
      const cr = card.getBoundingClientRect();
      const media = card.querySelector(".card-media");
      const mr = media ? media.getBoundingClientRect() : null;
      const rawAr = media ? getComputedStyle(media).aspectRatio || "" : "";
      const arParts = rawAr.split("/").map((v) => parseFloat(v.trim()));
      const ratio =
        arParts.length === 2 && arParts[0] > 0 && arParts[1] > 0
          ? arParts[0] / arParts[1]
          : 4 / 3.4;
      const expectedMediaH = mr ? mr.width / ratio : 0;
      const mediaCollapse =
        !mr || mr.width <= 0 || mr.height <= 0 || Math.abs(mr.height - expectedMediaH) > 2.5
          ? {
              id,
              phase,
              width: mr ? Number(mr.width.toFixed(1)) : 0,
              height: mr ? Number(mr.height.toFixed(1)) : 0,
              expectedHeight: Number(expectedMediaH.toFixed(1)),
              aspectRatio: rawAr
            }
          : null;

      const overlaps = [];
      const wishBtn = card.querySelector(".wish-btn");
      if (wishBtn) {
        const wr = wishBtn.getBoundingClientRect();
        for (const dot of card.querySelectorAll(".card-gallery-dot")) {
          const dr = dot.getBoundingClientRect();
          if (rectsOverlap(wr, dr)) {
            overlaps.push({
              id,
              phase,
              target: ".card-gallery-dot",
              wishBottom: Number(wr.bottom.toFixed(1)),
              targetTop: Number(dr.top.toFixed(1))
            });
            break;
          }
        }
        const titleLink = card.querySelector(".card-title-link");
        if (titleLink) {
          const tr = titleLink.getBoundingClientRect();
          if (rectsOverlap(wr, tr)) {
            overlaps.push({
              id,
              phase,
              target: ".card-title-link",
              wishBottom: Number(wr.bottom.toFixed(1)),
              targetTop: Number(tr.top.toFixed(1))
            });
          }
        }
      }
      return { id, height: cr.height, mediaCollapse, overlaps };
    };

    window.scrollTo({ top: 0, behavior: "instant" });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    const cards = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"));
    const offscreenCards = cards.slice(3);
    const initialHeights = new Map();
    const mediaFailures = [];
    const wishOverlaps = [];
    const heightJumps = [];

    for (const card of cards) {
      const before = inspectCard(card, "before-scroll");
      initialHeights.set(before.id, before.height);
      if (before.mediaCollapse) mediaFailures.push(before.mediaCollapse);
      if (before.overlaps.length) wishOverlaps.push(...before.overlaps);
    }

    const faq = document.getElementById("shop-faq");
    const faqCv = faq ? getComputedStyle(faq).contentVisibility : null;
    const faqSummaries = faq ? Array.from(faq.querySelectorAll(".faq-accordion-summary")) : [];
    const faqLinks = faq ? Array.from(faq.querySelectorAll("a")) : [];
    const faqOverlaps = [];
    for (const link of faqLinks) {
      const parentDetails = link.closest("details");
      if (parentDetails && !parentDetails.open) continue;
      const lr = link.getBoundingClientRect();
      if (lr.width <= 0 || lr.height <= 0) continue;
      for (const summary of faqSummaries) {
        const sr = summary.getBoundingClientRect();
        if (rectsOverlap(lr, sr)) {
          faqOverlaps.push({
            href: link.getAttribute("href"),
            summaryText: summary.textContent.trim().slice(0, 40)
          });
          break;
        }
      }
    }

    for (const card of offscreenCards) {
      card.scrollIntoView({ behavior: "instant", block: "center" });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const after = inspectCard(card, "after-scroll");
      const beforeH = initialHeights.get(after.id);
      const delta = Math.abs(after.height - beforeH);
      if (delta > 2) {
        heightJumps.push({
          id: after.id,
          beforeHeight: Number(beforeH.toFixed(1)),
          afterHeight: Number(after.height.toFixed(1)),
          delta: Number(delta.toFixed(1))
        });
      }
      if (after.mediaCollapse) mediaFailures.push(after.mediaCollapse);
      if (after.overlaps.length) wishOverlaps.push(...after.overlaps);
    }

    window.scrollTo({ top: 0, behavior: "instant" });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    return {
      cardCount: cards.length,
      offscreenCount: offscreenCards.length,
      mediaFailures,
      wishOverlaps,
      heightJumps,
      hasFaq: Boolean(faq),
      faqSummaryCount: faqSummaries.length,
      faqContentVisibility: faqCv,
      faqOverlaps
    };
  });

  check(
    `${label}: #shopGrid > .card:nth-child(n + 4) preserves full computed aspect-ratio .card-media height before and after scroll (${result.offscreenCount} off-screen cards)`,
    result.offscreenCount > 0 && result.mediaFailures.length === 0,
    result.mediaFailures.length ? JSON.stringify(result.mediaFailures.slice(0, 5)) : ""
  );
  check(
    `${label}: .wish-btn never overlaps .card-gallery-dot or .card-title-link`,
    result.cardCount >= 4 && result.wishOverlaps.length === 0,
    result.wishOverlaps.length ? JSON.stringify(result.wishOverlaps.slice(0, 5)) : ""
  );
  check(
    `${label}: off-screen #shopGrid cards have zero scroll height jumps`,
    result.offscreenCount > 0 && result.heightJumps.length === 0,
    result.heightJumps.length ? JSON.stringify(result.heightJumps.slice(0, 5)) : ""
  );
  check(
    `${label}: #shop-faq stays out of content-visibility: auto with zero summary/link overlap`,
    result.hasFaq &&
      result.faqSummaryCount > 0 &&
      result.faqContentVisibility !== "auto" &&
      result.faqOverlaps.length === 0,
    JSON.stringify({
      hasFaq: result.hasFaq,
      faqSummaryCount: result.faqSummaryCount,
      faqContentVisibility: result.faqContentVisibility,
      faqOverlaps: result.faqOverlaps
    })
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
    browser = wrapBrowserWithErrorCollector(await chromium.launch(launchOpts));
    const context = await browser.newContext(
      playwrightLocalOnlyContextOptions({
        viewport: VIEWPORT,
        isMobile: true,
        hasTouch: true
      })
    );
    const page = await context.newPage();
    await enableLocalOnlyRequestInterception(page);

    // 1. shop.html with empty upcoming events
    await page.goto(emptyBase + "/shop.html", { waitUntil: "networkidle" });
    await checkGridRowAlignment(page, "#shopGrid", "shop.html @390x844");
    await checkShopCardMediaGeometry(page, "shop.html @390x844");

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

    // 2. Opened shop filter sheet pills touch target size (>= 44x44px) at 390x844
    await page.click("#shopFilterOpenBtn");
    await page.waitForSelector("#shopFilterSheet[open]", { timeout: 5000 });
    await page.waitForFunction(
      () => {
        const sheet = document.getElementById("shopFilterSheet");
        if (!sheet) return false;
        const t = getComputedStyle(sheet).transform;
        return t === "none" || t === "matrix(1, 0, 0, 1, 0, 0)";
      },
      { timeout: 3000 }
    );
    const sheetPills = await page.evaluate(() => {
      const sheet = document.getElementById("shopFilterSheet");
      if (!sheet) return { hasSheet: false, filterCount: 0, concernCount: 0, undersized: [] };
      const isVisible = (el) => {
        if (!el || el.closest("[hidden]")) return false;
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
      };
      const filterPills = Array.from(sheet.querySelectorAll(".filter-pill")).filter(isVisible);
      const concernPills = Array.from(sheet.querySelectorAll(".concern-pill")).filter(isVisible);
      const undersized = [];
      for (const el of [...filterPills, ...concernPills]) {
        const r = el.getBoundingClientRect();
        if (r.width < 44 || r.height < 44) {
          undersized.push({
            cls: el.className,
            text: (el.textContent || "").trim().slice(0, 24),
            w: Number(r.width.toFixed(1)),
            h: Number(r.height.toFixed(1))
          });
        }
      }
      return {
        hasSheet: true,
        filterCount: filterPills.length,
        concernCount: concernPills.length,
        undersized,
        overflow: document.documentElement.scrollWidth > window.innerWidth
      };
    });
    check(
      `shop.html @390x844: opened filter sheet pills (${sheetPills.filterCount} filter, ${sheetPills.concernCount} concern) are >= 44x44px with zero overflow`,
      sheetPills.hasSheet &&
        sheetPills.filterCount > 0 &&
        sheetPills.concernCount > 0 &&
        sheetPills.undersized.length === 0 &&
        !sheetPills.overflow,
      JSON.stringify(sheetPills)
    );
    await page.click("#shopFilterSheetClose");
    await page.waitForSelector("#shopFilterSheet:not([open])", { timeout: 5000 });

    // 3. Mobile nav drawer height & unclipped Language selector at 390x844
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

    // 4. Gift card PDP (/products/yallternative-gift-card.html) @390x844: all visible text-entry controls >= 16px
    await page.goto(emptyBase + "/products/yallternative-gift-card.html", {
      waitUntil: "networkidle"
    });
    const giftCardMobile = await page.evaluate(() => {
      const requiredIds = [
        "giftRecipientEmail",
        "giftSenderName",
        "giftMessage",
        "giftDeliverOn",
        "giftCardBalanceInput"
      ];
      const required = {};
      for (const id of requiredIds) {
        const el = document.getElementById(id);
        if (!el) {
          required[id] = { present: false, fs: 0 };
          continue;
        }
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        required[id] = {
          present: s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0,
          fs: Number(parseFloat(s.fontSize).toFixed(2))
        };
      }
      const under16 = [];
      let checked = 0;
      for (const el of document.querySelectorAll("input, select, textarea")) {
        if (
          el.type === "hidden" ||
          el.type === "radio" ||
          el.type === "checkbox" ||
          el.type === "file" ||
          el.closest(".form-hp") ||
          el.closest("[hidden]") ||
          el.closest("dialog:not([open])")
        ) {
          continue;
        }
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (s.display === "none" || s.visibility === "hidden" || r.width === 0 || r.height === 0) {
          continue;
        }
        checked++;
        const fs = parseFloat(s.fontSize);
        if (fs < 16) {
          under16.push({ id: el.id || el.name || el.tagName, fs: Number(fs.toFixed(2)) });
        }
      }
      return {
        required,
        allRequiredOk: requiredIds.every((id) => required[id].present && required[id].fs >= 16),
        checked,
        under16,
        overflow: document.documentElement.scrollWidth > window.innerWidth
      };
    });
    check(
      `products/yallternative-gift-card.html @390x844: all ${giftCardMobile.checked} visible text-entry inputs (including 5 gift card fields) have font-size >= 16px and zero overflow`,
      giftCardMobile.allRequiredOk &&
        giftCardMobile.checked >= 5 &&
        giftCardMobile.under16.length === 0 &&
        !giftCardMobile.overflow,
      JSON.stringify(giftCardMobile)
    );

    // 5. Shop cards .wish-btn separation from .card-gallery-dot & .card-title-link in EN & ES at 360x640 and 390x844
    for (const lang of ["en", "es"]) {
      for (const vp of [
        { width: 360, height: 640, label: "360x640" },
        { width: 390, height: 844, label: "390x844" }
      ]) {
        const lContext = await browser.newContext(
          playwrightLocalOnlyContextOptions({
            viewport: { width: vp.width, height: vp.height },
            isMobile: true,
            hasTouch: true
          })
        );
        const lPage = await lContext.newPage();
        await enableLocalOnlyRequestInterception(lPage);
        try {
          await lPage.addInitScript((l) => {
            localStorage.setItem("yl-lang", l);
          }, lang);
          await lPage.goto(emptyBase + "/shop.html", { waitUntil: "networkidle" });
          await lPage.waitForFunction(
            (expectedLang) =>
              document.querySelectorAll("#shopGrid > .card[data-id]").length >= 2 &&
              (expectedLang === "en" || document.documentElement.lang === expectedLang),
            lang,
            { timeout: 15000 }
          );
          const overlapCheck = await lPage.evaluate(() => {
            const cards = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"));
            const overlaps = [];
            const smallWish = [];
            let wishCount = 0;
            let dotCount = 0;
            let titleCount = 0;
            for (const card of cards) {
              const wish = card.querySelector(".wish-btn");
              if (!wish) continue;
              const wr = wish.getBoundingClientRect();
              if (wr.width === 0 || wr.height === 0) continue;
              wishCount++;
              if (wr.width < 44 || wr.height < 44) {
                smallWish.push({
                  id: card.dataset.id,
                  w: Number(wr.width.toFixed(1)),
                  h: Number(wr.height.toFixed(1))
                });
              }
              const dots = Array.from(card.querySelectorAll(".card-gallery-dot"));
              const titles = Array.from(card.querySelectorAll(".card-title-link"));
              for (const t of [...dots, ...titles]) {
                const tr = t.getBoundingClientRect();
                if (tr.width === 0 || tr.height === 0) continue;
                if (t.classList.contains("card-gallery-dot")) dotCount++;
                if (t.classList.contains("card-title-link")) titleCount++;
                const ox = Math.min(wr.right, tr.right) - Math.max(wr.left, tr.left);
                const oy = Math.min(wr.bottom, tr.bottom) - Math.max(wr.top, tr.top);
                if (ox > 0 && oy > 0) {
                  overlaps.push({
                    id: card.dataset.id,
                    target: t.className,
                    ox: Number(ox.toFixed(1)),
                    oy: Number(oy.toFixed(1))
                  });
                }
              }
            }
            return {
              cardCount: cards.length,
              wishCount,
              dotCount,
              titleCount,
              overlaps,
              smallWish,
              overflow: document.documentElement.scrollWidth > window.innerWidth
            };
          });
          check(
            `shop.html (${lang.toUpperCase()}) @${vp.label}: zero .wish-btn overlap with .card-gallery-dot or .card-title-link, >=44x44px .wish-btn, zero overflow`,
            overlapCheck.cardCount > 0 &&
              overlapCheck.wishCount > 0 &&
              overlapCheck.dotCount > 0 &&
              overlapCheck.titleCount > 0 &&
              overlapCheck.overlaps.length === 0 &&
              overlapCheck.smallWish.length === 0 &&
              !overlapCheck.overflow,
            JSON.stringify(overlapCheck)
          );
        } finally {
          await lContext.close();
        }
      }
    }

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

    // 5. Moto G5 portrait (360x640, dpr 3) and landscape (640x360, dpr 3)
    //    regression checks: zero overflow, >=16px mobile inputs, >=44x44px tap targets.
    const motoG5Checks = [
      { preset: "motoG5", label: "Moto G5 portrait (360x640)" },
      { preset: "motoG5Landscape", label: "Moto G5 landscape (640x360)" }
    ];

    for (const { preset, label } of motoG5Checks) {
      const mContext = await browser.newContext(
        playwrightLocalOnlyContextOptions(playwrightMobileContextOptions(preset))
      );
      const mPage = await mContext.newPage();
      await enableLocalOnlyRequestInterception(mPage);
      try {
        // Home page: overflow + header .brand tap target
        await mPage.goto(emptyBase + "/index.html", { waitUntil: "networkidle" });
        const homeOverflow = await measureHorizontalOverflow(mPage);
        check(
          `index.html @${label}: zero horizontal overflow`,
          !homeOverflow.hasOverflow,
          JSON.stringify(homeOverflow)
        );
        const homeTouch = await inspectTouchControls(mPage, [".site-header .brand"], {
          minWidth: 44,
          minHeight: 44
        });
        check(
          `index.html @${label}: .site-header .brand is >= 44x44px`,
          homeTouch.ok,
          JSON.stringify(homeTouch.results)
        );

        // Shop page: overflow, #shopSearch >= 16px, all visible text/select inputs >= 16px, tap targets >= 44x44px
        await mPage.goto(emptyBase + "/shop.html", { waitUntil: "networkidle" });
        await checkShopCardMediaGeometry(mPage, `shop.html @${label}`);
        const shopOverflow = await measureHorizontalOverflow(mPage);
        check(
          `shop.html @${label}: zero horizontal overflow`,
          !shopOverflow.hasOverflow,
          JSON.stringify(shopOverflow)
        );
        const shopTouch = await inspectTouchControls(
          mPage,
          [".site-header .brand", "#shopSearch"],
          { minWidth: 44, minHeight: 44 }
        );
        check(
          `shop.html @${label}: .site-header .brand and #shopSearch are >= 44x44px`,
          shopTouch.ok,
          JSON.stringify(shopTouch.results)
        );
        const shopInputs = await mPage.evaluate(() => {
          const search = document.getElementById("shopSearch");
          const searchFs = search ? parseFloat(getComputedStyle(search).fontSize) : 0;
          const under16 = [];
          let checked = 0;
          for (const el of document.querySelectorAll("input, select, textarea")) {
            if (
              el.type === "hidden" ||
              el.type === "radio" ||
              el.type === "checkbox" ||
              el.type === "file" ||
              el.closest(".form-hp") ||
              el.closest("[hidden]") ||
              el.closest("dialog:not([open])")
            ) {
              continue;
            }
            const s = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (
              s.display === "none" ||
              s.visibility === "hidden" ||
              r.width === 0 ||
              r.height === 0
            ) {
              continue;
            }
            checked++;
            const fs = parseFloat(s.fontSize);
            if (fs < 16) {
              under16.push({ id: el.id || el.name || el.tagName, fs: Number(fs.toFixed(2)) });
            }
          }
          return {
            hasSearch: Boolean(search),
            searchFs: Number(searchFs.toFixed(2)),
            checked,
            under16
          };
        });
        check(
          `shop.html @${label}: #shopSearch and all visible storefront inputs have font-size >= 16px`,
          shopInputs.hasSearch &&
            shopInputs.searchFs >= 16 &&
            shopInputs.checked > 0 &&
            shopInputs.under16.length === 0,
          JSON.stringify(shopInputs)
        );

        // Open mobile filter sheet and verify #sortSelect (and #scentSelect if visible) compute to >= 16px
        await mPage.click("#shopFilterOpenBtn");
        await mPage.waitForSelector("#shopFilterSheet[open]", { timeout: 5000 });
        const sheetSelects = await mPage.evaluate(() => {
          const isVisible = (el) => {
            if (!el || el.closest("[hidden]")) return false;
            const s = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
          };
          const sortEl = document.getElementById("sortSelect");
          const scentEl = document.getElementById("scentSelect");
          const sortVisible = isVisible(sortEl);
          const scentVisible = isVisible(scentEl);
          return {
            sortVisible,
            sortFs: sortEl ? Number(parseFloat(getComputedStyle(sortEl).fontSize).toFixed(2)) : 0,
            scentVisible,
            scentFs: scentEl ? Number(parseFloat(getComputedStyle(scentEl).fontSize).toFixed(2)) : 0
          };
        });
        check(
          `shop.html @${label}: open filter sheet #sortSelect (and #scentSelect if visible) has font-size >= 16px`,
          sheetSelects.sortVisible &&
            sheetSelects.sortFs >= 16 &&
            (!sheetSelects.scentVisible || sheetSelects.scentFs >= 16),
          JSON.stringify(sheetSelects)
        );
        await mPage.click("#shopFilterSheetClose");
        await mPage.waitForSelector("#shopFilterSheet:not([open])", { timeout: 5000 });

        // Events page (empty upcoming state): overflow, #events_alert_email >= 16px,
        // .site-header .brand, .event-empty-shop-link, and "Invite us" link >= 44x44px
        await mPage.goto(emptyBase + "/events.html", { waitUntil: "networkidle" });
        await mPage.waitForSelector("#events_alert_email", { timeout: 10000 });
        const eventsOverflow = await measureHorizontalOverflow(mPage);
        check(
          `events.html @${label}: zero horizontal overflow`,
          !eventsOverflow.hasOverflow,
          JSON.stringify(eventsOverflow)
        );
        const eventsTouch = await inspectTouchControls(
          mPage,
          [
            ".site-header .brand",
            ".event-empty-shop-link",
            ".events-invite-organizer a",
            "#events_alert_email"
          ],
          { minWidth: 44, minHeight: 44 }
        );
        check(
          `events.html @${label}: .brand, .event-empty-shop-link, Invite us link, and #events_alert_email are >= 44x44px`,
          eventsTouch.ok,
          JSON.stringify(eventsTouch.results)
        );
        const eventsInputs = await mPage.evaluate(() => {
          const email = document.getElementById("events_alert_email");
          const emailFs = email ? parseFloat(getComputedStyle(email).fontSize) : 0;
          const under16 = [];
          let checked = 0;
          for (const el of document.querySelectorAll("input, select, textarea")) {
            if (
              el.type === "hidden" ||
              el.type === "radio" ||
              el.type === "checkbox" ||
              el.type === "file" ||
              el.closest(".form-hp") ||
              el.closest("[hidden]") ||
              el.closest("dialog:not([open])")
            ) {
              continue;
            }
            const s = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (
              s.display === "none" ||
              s.visibility === "hidden" ||
              r.width === 0 ||
              r.height === 0
            ) {
              continue;
            }
            checked++;
            const fs = parseFloat(s.fontSize);
            if (fs < 16) {
              under16.push({ id: el.id || el.name || el.tagName, fs: Number(fs.toFixed(2)) });
            }
          }
          return {
            hasEmail: Boolean(email),
            emailFs: Number(emailFs.toFixed(2)),
            checked,
            under16
          };
        });
        check(
          `events.html @${label}: #events_alert_email and all visible storefront inputs have font-size >= 16px`,
          eventsInputs.hasEmail &&
            eventsInputs.emailFs >= 16 &&
            eventsInputs.checked > 0 &&
            eventsInputs.under16.length === 0,
          JSON.stringify(eventsInputs)
        );
      } finally {
        await mContext.close();
      }
    }

    // 5b. Narrow mobile (320x568): wholesale CTA flex containers and buttons must not overflow
    const narrowContext = await browser.newContext(
      playwrightLocalOnlyContextOptions({
        viewport: { width: 320, height: 568 },
        isMobile: true,
        hasTouch: true
      })
    );
    const narrowPage = await narrowContext.newPage();
    await enableLocalOnlyRequestInterception(narrowPage);
    try {
      await narrowPage.goto(emptyBase + "/shop.html", { waitUntil: "networkidle" });
      const narrowOverflow = await measureHorizontalOverflow(narrowPage);
      check(
        "shop.html @320x568: zero document horizontal overflow",
        !narrowOverflow.hasOverflow,
        JSON.stringify(narrowOverflow)
      );
      const ctaMetrics = await narrowPage.evaluate(() => {
        const actions = document.querySelector(".shop-cta-actions");
        const row = document.querySelector(".shop-cta-btn-row");
        const container = actions ? actions.closest(".container") : null;
        const btns = Array.from(document.querySelectorAll(".shop-cta-actions .btn"));
        const containerRect = container ? container.getBoundingClientRect() : null;
        const actionsRect = actions ? actions.getBoundingClientRect() : null;
        const rowRect = row ? row.getBoundingClientRect() : null;
        return {
          hasActions: Boolean(actions),
          hasRow: Boolean(row),
          btnCount: btns.length,
          actionsScrollWidth: actions ? actions.scrollWidth : 0,
          actionsClientWidth: actions ? actions.clientWidth : 0,
          rowScrollWidth: row ? row.scrollWidth : 0,
          rowClientWidth: row ? row.clientWidth : 0,
          actionsRight: actionsRect ? Number(actionsRect.right.toFixed(2)) : 0,
          rowRight: rowRect ? Number(rowRect.right.toFixed(2)) : 0,
          containerRight: containerRect ? Number(containerRect.right.toFixed(2)) : 0,
          btnsOverflow: btns
            .filter((b) => {
              const r = b.getBoundingClientRect();
              return (
                !actionsRect ||
                r.left < actionsRect.left - 0.5 ||
                r.right > actionsRect.right + 0.5 ||
                b.scrollWidth > b.clientWidth + 1
              );
            })
            .map((b) => ({
              text: b.textContent.trim(),
              left: Number(b.getBoundingClientRect().left.toFixed(2)),
              right: Number(b.getBoundingClientRect().right.toFixed(2)),
              scrollWidth: b.scrollWidth,
              clientWidth: b.clientWidth
            }))
        };
      });
      check(
        "shop.html @320x568: .shop-cta-actions has scrollWidth <= clientWidth",
        ctaMetrics.hasActions && ctaMetrics.actionsScrollWidth <= ctaMetrics.actionsClientWidth,
        JSON.stringify(ctaMetrics)
      );
      check(
        "shop.html @320x568: .shop-cta-btn-row has scrollWidth <= clientWidth",
        ctaMetrics.hasRow && ctaMetrics.rowScrollWidth <= ctaMetrics.rowClientWidth,
        JSON.stringify(ctaMetrics)
      );
      check(
        "shop.html @320x568: wholesale CTA buttons stay within .shop-cta-actions bounds",
        ctaMetrics.btnCount >= 2 && ctaMetrics.btnsOverflow.length === 0,
        JSON.stringify(ctaMetrics)
      );
    } finally {
      await narrowContext.close();
    }

    // 5b-es. Narrow mobile (320x568) Spanish filter sheet: #sortSelect and #scentSelect must shrink cleanly
    for (const theme of ["dark", "light"]) {
      const esNarrowContext = await browser.newContext(
        playwrightLocalOnlyContextOptions({
          viewport: { width: 320, height: 568 },
          isMobile: true,
          hasTouch: true
        })
      );
      const esNarrowPage = await esNarrowContext.newPage();
      await enableLocalOnlyRequestInterception(esNarrowPage);
      try {
        await esNarrowPage.addInitScript((t) => {
          localStorage.setItem("yl-lang", "es");
          localStorage.setItem("yl-theme", t);
        }, theme);
        await esNarrowPage.goto(emptyBase + "/shop.html", { waitUntil: "networkidle" });
        await esNarrowPage.waitForSelector("#shopFilterOpenBtn", { timeout: 10000 });
        await esNarrowPage.click("#shopFilterOpenBtn");
        await esNarrowPage.waitForSelector("#shopFilterSheet[open]", { timeout: 5000 });

        const sheetMetrics = await esNarrowPage.evaluate(() => {
          const body = document.getElementById("shopFilterSheetBody");
          const sortEl = document.getElementById("sortSelect");
          const bodyRect = body ? body.getBoundingClientRect() : null;
          const sortRect = sortEl ? sortEl.getBoundingClientRect() : null;
          const sortStyle = sortEl ? getComputedStyle(sortEl) : null;
          return {
            lang: document.documentElement.lang,
            viewportWidth: window.innerWidth,
            bodyScrollWidth: body ? body.scrollWidth : 0,
            bodyClientWidth: body ? body.clientWidth : 0,
            bodyRight: bodyRect ? Number(bodyRect.right.toFixed(2)) : 0,
            sortVisible: Boolean(sortRect && sortRect.width > 0 && sortRect.height > 0),
            sortRight: sortRect ? Number(sortRect.right.toFixed(2)) : 0,
            sortWidth: sortRect ? Number(sortRect.width.toFixed(2)) : 0,
            sortFs: sortStyle ? Number(parseFloat(sortStyle.fontSize).toFixed(2)) : 0
          };
        });
        check(
          `shop.html @320x568 [es/${theme}]: #shopFilterSheetBody has scrollWidth <= clientWidth`,
          sheetMetrics.bodyClientWidth > 0 &&
            sheetMetrics.bodyScrollWidth <= sheetMetrics.bodyClientWidth,
          JSON.stringify(sheetMetrics)
        );
        check(
          `shop.html @320x568 [es/${theme}]: #sortSelect right edge stays within 320px viewport`,
          sheetMetrics.sortVisible &&
            sheetMetrics.sortRight <= sheetMetrics.viewportWidth + 0.5 &&
            sheetMetrics.sortRight <= sheetMetrics.bodyRight + 0.5,
          JSON.stringify(sheetMetrics)
        );
        check(
          `shop.html @320x568 [es/${theme}]: #sortSelect keeps font-size >= 16px`,
          sheetMetrics.sortFs >= 16,
          JSON.stringify(sheetMetrics)
        );

        // Reveal #scentSelect by picking the first category pill that exposes scents
        const scentMetrics = await esNarrowPage.evaluate(() => {
          const wrap = document.getElementById("scentFieldWrap");
          const pills = Array.from(
            document.querySelectorAll(
              '#shopSheetCategorySlot .filter-pill[data-filter]:not([data-filter="all"])'
            )
          );
          for (const pill of pills) {
            pill.click();
            if (wrap && !wrap.hidden) break;
          }
          const body = document.getElementById("shopFilterSheetBody");
          const scentEl = document.getElementById("scentSelect");
          const bodyRect = body ? body.getBoundingClientRect() : null;
          const scentRect = scentEl ? scentEl.getBoundingClientRect() : null;
          const scentStyle = scentEl ? getComputedStyle(scentEl) : null;
          return {
            scentVisible: Boolean(
              wrap && !wrap.hidden && scentRect && scentRect.width > 0 && scentRect.height > 0
            ),
            viewportWidth: window.innerWidth,
            bodyScrollWidth: body ? body.scrollWidth : 0,
            bodyClientWidth: body ? body.clientWidth : 0,
            bodyRight: bodyRect ? Number(bodyRect.right.toFixed(2)) : 0,
            scentRight: scentRect ? Number(scentRect.right.toFixed(2)) : 0,
            scentFs: scentStyle ? Number(parseFloat(scentStyle.fontSize).toFixed(2)) : 0
          };
        });
        if (scentMetrics.scentVisible) {
          check(
            `shop.html @320x568 [es/${theme}]: revealed #scentSelect stays bounded with font-size >= 16px and zero sheet overflow`,
            scentMetrics.bodyScrollWidth <= scentMetrics.bodyClientWidth &&
              scentMetrics.scentRight <= scentMetrics.viewportWidth + 0.5 &&
              scentMetrics.scentRight <= scentMetrics.bodyRight + 0.5 &&
              scentMetrics.scentFs >= 16,
            JSON.stringify(scentMetrics)
          );
        }
      } finally {
        await esNarrowContext.close();
      }
    }

    // 5b-popover. Narrow mobile (320x568): sticky shop search popover stays within viewport and scrolls to every chip
    for (const lang of ["en", "es"]) {
      const popContext = await browser.newContext(
        playwrightLocalOnlyContextOptions({
          viewport: { width: 320, height: 568 },
          isMobile: true,
          hasTouch: true
        })
      );
      const popPage = await popContext.newPage();
      await enableLocalOnlyRequestInterception(popPage);
      try {
        await popPage.addInitScript((l) => {
          localStorage.setItem("yl-lang", l);
          localStorage.setItem("yl-recent-searches", JSON.stringify(["salve", "soak"]));
        }, lang);
        await popPage.goto(emptyBase + "/shop.html", { waitUntil: "networkidle" });
        await popPage.waitForSelector("#shopSearch", { timeout: 10000 });
        await popPage.evaluate(async () => {
          const controls = document.querySelector(".shop-controls");
          if (controls) {
            const cr = controls.getBoundingClientRect();
            window.scrollTo({ top: Math.max(0, window.scrollY + cr.top), behavior: "instant" });
          }
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          document.getElementById("shopSearch").focus();
        });
        await popPage.waitForSelector("#shopSearchPopover:not([hidden]) .search-chip", {
          timeout: 5000
        });
        const popMetrics = await popPage.evaluate(async () => {
          const pop = document.getElementById("shopSearchPopover");
          const cs = getComputedStyle(pop);
          const pr = pop.getBoundingClientRect();
          const chips = Array.from(pop.querySelectorAll(".search-chip"));
          pop.scrollTop = pop.scrollHeight;
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const lastChip = chips[chips.length - 1];
          const lr = lastChip ? lastChip.getBoundingClientRect() : null;
          return {
            vh: window.innerHeight,
            bottom: Number(pr.bottom.toFixed(1)),
            overflowY: cs.overflowY,
            overscrollY: cs.overscrollBehaviorY,
            scrollHeight: pop.scrollHeight,
            clientHeight: pop.clientHeight,
            chipCount: chips.length,
            lastChipText: lastChip ? lastChip.textContent.trim() : "",
            lastChipBottom: lr ? Number(lr.bottom.toFixed(1)) : 0,
            popBottomAfterScroll: Number(pop.getBoundingClientRect().bottom.toFixed(1))
          };
        });
        check(
          `shop.html @320x568 [${lang}]: sticky #shopSearchPopover fits inside viewport and scrolls to every chip`,
          popMetrics.chipCount > 0 &&
            popMetrics.bottom <= popMetrics.vh + 0.5 &&
            (popMetrics.overflowY === "auto" || popMetrics.overflowY === "scroll") &&
            popMetrics.overscrollY === "contain" &&
            popMetrics.lastChipBottom <= popMetrics.popBottomAfterScroll + 1 &&
            popMetrics.lastChipBottom <= popMetrics.vh + 1,
          JSON.stringify(popMetrics)
        );
      } finally {
        await popContext.close();
      }
    }

    // 5c. Short landscape mobile (667x375): .shop-controls unsticks and sticky chrome stays <= 20% of viewport height
    for (const theme of ["dark", "light"]) {
      const lsContext = await browser.newContext(
        playwrightLocalOnlyContextOptions({
          viewport: { width: 667, height: 375 },
          isMobile: true,
          hasTouch: true
        })
      );
      const lsPage = await lsContext.newPage();
      await enableLocalOnlyRequestInterception(lsPage);
      try {
        await lsPage.addInitScript((t) => {
          localStorage.setItem("yl-theme", t);
        }, theme);
        await lsPage.goto(emptyBase + "/shop.html", { waitUntil: "networkidle" });
        await lsPage.waitForFunction(
          () => document.querySelectorAll("#shopGrid > .card[data-id]").length >= 4,
          null,
          { timeout: 15000 }
        );
        const lsOverflow = await measureHorizontalOverflow(lsPage);
        check(
          `shop.html @667x375 (${theme}): zero horizontal overflow`,
          !lsOverflow.hasOverflow,
          JSON.stringify(lsOverflow)
        );
        const lsSticky = await lsPage.evaluate(async () => {
          const grid = document.getElementById("shopGrid");
          if (grid) {
            const gr = grid.getBoundingClientRect();
            window.scrollTo({
              top: Math.max(0, window.scrollY + gr.top - 72),
              behavior: "instant"
            });
          }
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const controls = document.querySelector(".shop-controls");
          const controlsCs = controls ? getComputedStyle(controls) : null;
          const vh = window.innerHeight;
          let stickyHeight = 0;
          const pinned = [];
          for (const sel of [
            "header.site-header",
            "#yl-countdown-ticker",
            ".shop-controls",
            ".custom-box-foot"
          ]) {
            const el = document.querySelector(sel);
            if (!el) continue;
            const cs = getComputedStyle(el);
            if (cs.position !== "sticky" && cs.position !== "fixed") continue;
            if (cs.display === "none" || cs.visibility === "hidden") continue;
            const r = el.getBoundingClientRect();
            if (r.height > 0 && r.bottom > 0 && r.top < vh) {
              stickyHeight += r.height;
              pinned.push({ sel, pos: cs.position, height: Number(r.height.toFixed(1)) });
            }
          }
          return {
            controlsPos: controlsCs ? controlsCs.position : null,
            controlsShadow: controlsCs ? controlsCs.boxShadow : null,
            stickyHeight: Number(stickyHeight.toFixed(1)),
            stickyRatio: Number((stickyHeight / vh).toFixed(4)),
            vh,
            pinned
          };
        });
        check(
          `shop.html @667x375 (${theme}): .shop-controls computes position: static with no sticky box-shadow`,
          lsSticky.controlsPos === "static" && lsSticky.controlsShadow === "none",
          JSON.stringify(lsSticky)
        );
        check(
          `shop.html @667x375 (${theme}): total sticky chrome stays <= 20% of viewport height (${Math.round(lsSticky.stickyRatio * 100)}%)`,
          lsSticky.stickyRatio <= 0.2,
          JSON.stringify(lsSticky)
        );
      } finally {
        await lsContext.close();
      }
    }

    // 6. Desktop (1280x800, non-mobile/non-touch) preserves desktop input styling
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
      await dPage.goto(emptyBase + "/shop.html", { waitUntil: "networkidle" });
      const desktopShop = await dPage.evaluate(() => {
        const search = document.getElementById("shopSearch");
        const sort = document.getElementById("sortSelect");
        return {
          hasSearch: Boolean(search),
          searchFs: search ? Number(parseFloat(getComputedStyle(search).fontSize).toFixed(2)) : 0,
          hasSort: Boolean(sort),
          sortFs: sort ? Number(parseFloat(getComputedStyle(sort).fontSize).toFixed(2)) : 0,
          overflow: document.documentElement.scrollWidth > window.innerWidth
        };
      });
      check(
        "shop.html @1280x800 desktop: preserves desktop #shopSearch and #sortSelect font-size (<16px) and zero overflow",
        desktopShop.hasSearch &&
          desktopShop.searchFs < 16 &&
          desktopShop.hasSort &&
          desktopShop.sortFs < 16 &&
          !desktopShop.overflow,
        JSON.stringify(desktopShop)
      );

      await dPage.goto(emptyBase + "/events.html", { waitUntil: "networkidle" });
      await dPage.waitForSelector("#events_alert_email", { timeout: 10000 });
      const desktopEvents = await dPage.evaluate(() => {
        const email = document.getElementById("events_alert_email");
        return {
          hasEmail: Boolean(email),
          emailFs: email ? Number(parseFloat(getComputedStyle(email).fontSize).toFixed(2)) : 0,
          overflow: document.documentElement.scrollWidth > window.innerWidth
        };
      });
      check(
        "events.html @1280x800 desktop: preserves desktop #events_alert_email font-size (<16px) and zero overflow",
        desktopEvents.hasEmail && desktopEvents.emailFs < 16 && !desktopEvents.overflow,
        JSON.stringify(desktopEvents)
      );

      await dPage.goto(emptyBase + "/products/yallternative-gift-card.html", {
        waitUntil: "networkidle"
      });
      const desktopGiftCard = await dPage.evaluate(() => {
        const email = document.getElementById("giftRecipientEmail");
        const balance = document.getElementById("giftCardBalanceInput");
        return {
          hasEmail: Boolean(email),
          emailFs: email ? Number(parseFloat(getComputedStyle(email).fontSize).toFixed(2)) : 0,
          hasBalance: Boolean(balance),
          balanceFs: balance
            ? Number(parseFloat(getComputedStyle(balance).fontSize).toFixed(2))
            : 0,
          overflow: document.documentElement.scrollWidth > window.innerWidth
        };
      });
      check(
        "products/yallternative-gift-card.html @1280x800 desktop: preserves desktop gift input font-size (<16px) and zero overflow",
        desktopGiftCard.hasEmail &&
          desktopGiftCard.emailFs < 16 &&
          desktopGiftCard.hasBalance &&
          desktopGiftCard.balanceFs < 16 &&
          !desktopGiftCard.overflow,
        JSON.stringify(desktopGiftCard)
      );
    } finally {
      await dContext.close();
    }

    // 7. Visual audit regressions: 320x909 1-col cards, 400x909 2-col cards, and filter drawer close animation
    for (const auditVp of [
      { width: 320, height: 909, cols: 1, label: "320x909" },
      { width: 400, height: 909, cols: 2, label: "400x909" }
    ]) {
      const aCtx = await browser.newContext(
        playwrightLocalOnlyContextOptions({
          viewport: { width: auditVp.width, height: auditVp.height },
          isMobile: true,
          hasTouch: true
        })
      );
      const aPage = await aCtx.newPage();
      await enableLocalOnlyRequestInterception(aPage);
      try {
        await aPage.goto(emptyBase + "/shop.html", { waitUntil: "networkidle" });
        await aPage.waitForSelector("#shopGrid > .card[data-id]", { timeout: 15000 });
        const cardAudit = await aPage.evaluate((expectedCols) => {
          const grid = document.getElementById("shopGrid");
          const cards = [...grid.querySelectorAll(":scope > .card[data-id]")];
          const cols = getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length;
          const minTitleFs = Math.min(
            ...cards.map((c) => {
              const h = c.querySelector("h3");
              return h ? parseFloat(getComputedStyle(h).fontSize) : 99;
            })
          );
          const minBtnH = Math.min(
            ...cards.map((c) => {
              const b = c.querySelector(".card-foot-row .btn");
              return b ? Math.round(b.getBoundingClientRect().height) : 99;
            })
          );
          return {
            cols,
            expectedCols,
            minTitleFs: Number(minTitleFs.toFixed(2)),
            minBtnH,
            overflow: document.documentElement.scrollWidth > window.innerWidth + 1
          };
        }, auditVp.cols);
        check(
          `shop.html @${auditVp.label}: grid renders ${auditVp.cols} column(s) with readable titles, >=44px CTAs, and zero overflow`,
          cardAudit.cols === auditVp.cols &&
            cardAudit.minTitleFs >= 14.5 &&
            cardAudit.minBtnH >= 44 &&
            !cardAudit.overflow,
          JSON.stringify(cardAudit)
        );

        if (auditVp.width === 400) {
          await aPage.click("#shopFilterOpenBtn");
          await aPage.waitForSelector("dialog.shop-filter-sheet[open]", { timeout: 5000 });
          const closeCheck = await aPage.evaluate(() => {
            const sheet = document.getElementById("shopFilterSheet");
            sheet.close();
            return {
              flexDirection: getComputedStyle(sheet).flexDirection
            };
          });
          check(
            "shop.html @400x909: filter drawer keeps flex-direction: column during close transition",
            closeCheck.flexDirection === "column",
            JSON.stringify(closeCheck)
          );
          await aPage.emulateMedia({ reducedMotion: "reduce" });
          const rmCheck = await aPage.evaluate(() => {
            const sheet = document.getElementById("shopFilterSheet");
            return getComputedStyle(sheet).transitionDuration;
          });
          check(
            "shop.html @400x909: filter drawer disables transition under prefers-reduced-motion: reduce",
            rmCheck.split(",").every((d) => parseFloat(d) <= 0.001),
            rmCheck
          );
        }
      } finally {
        await aCtx.close();
      }
    }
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
