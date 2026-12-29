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
const { startStaticServer } = require("./serve.js");
const {
  playwrightMobileContextOptions,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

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

  const measureSnapshot = () =>
    page.evaluate(() => {
      const intersects = (a, b) =>
        a.width > 0 &&
        a.height > 0 &&
        b.width > 0 &&
        b.height > 0 &&
        a.left < b.right - 0.5 &&
        a.right > b.left + 0.5 &&
        a.top < b.bottom - 0.5 &&
        a.bottom > b.top + 0.5;

      const cards = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"));
      const offscreenCards = [];
      const collapsedMedia = [];
      const wishOverlaps = [];

      cards.forEach((card, index) => {
        const cr = card.getBoundingClientRect();
        const media = card.querySelector(".card-media");
        const mr = media ? media.getBoundingClientRect() : null;
        const aspectParts = media
          ? getComputedStyle(media)
              .aspectRatio.split("/")
              .map((v) => parseFloat(v.trim()))
          : [];
        const aspectRatio =
          aspectParts.length === 2 && aspectParts[0] > 0 && aspectParts[1] > 0
            ? aspectParts[0] / aspectParts[1]
            : 4 / 3.4;
        const expectedH = mr ? mr.width / aspectRatio : 0;
        const isNth4Plus = index >= 3;

        if (isNth4Plus) {
          offscreenCards.push({
            id: card.dataset.id,
            cardHeight: Number(cr.height.toFixed(2)),
            mediaWidth: mr ? Number(mr.width.toFixed(2)) : 0,
            mediaHeight: mr ? Number(mr.height.toFixed(2)) : 0,
            expectedMediaHeight: Number(expectedH.toFixed(2))
          });
        }

        if (!mr || mr.width <= 0 || Math.abs(mr.height - expectedH) > 2) {
          collapsedMedia.push({
            id: card.dataset.id,
            index,
            mediaWidth: mr ? Number(mr.width.toFixed(2)) : 0,
            mediaHeight: mr ? Number(mr.height.toFixed(2)) : 0,
            expectedMediaHeight: Number(expectedH.toFixed(2))
          });
        }

        const wish = card.querySelector(".wish-btn");
        if (wish) {
          const wr = wish.getBoundingClientRect();
          for (const dot of card.querySelectorAll(".card-gallery-dot")) {
            const dr = dot.getBoundingClientRect();
            if (intersects(wr, dr)) {
              wishOverlaps.push({
                id: card.dataset.id,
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
            if (intersects(wr, tr)) {
              wishOverlaps.push({
                id: card.dataset.id,
                target: ".card-title-link",
                wishBottom: Number(wr.bottom.toFixed(1)),
                targetTop: Number(tr.top.toFixed(1))
              });
            }
          }
        }
      });

      const faq = document.getElementById("shop-faq");
      const faqContentVisibility = faq ? getComputedStyle(faq).contentVisibility : null;
      const faqHeight = faq ? Number(faq.getBoundingClientRect().height.toFixed(2)) : 0;
      const faqSummaries = faq
        ? Array.from(faq.querySelectorAll(".faq-accordion-summary")).map((el) =>
            el.getBoundingClientRect()
          )
        : [];
      const faqLinkOverlaps = [];
      if (faq) {
        for (const link of faq.querySelectorAll("a")) {
          if (link.closest("details:not([open])")) continue;
          const lr = link.getBoundingClientRect();
          if (lr.width === 0 || lr.height === 0) continue;
          for (const sr of faqSummaries) {
            if (intersects(lr, sr)) {
              faqLinkOverlaps.push({
                href: link.getAttribute("href"),
                linkTop: Number(lr.top.toFixed(1)),
                summaryTop: Number(sr.top.toFixed(1))
              });
              break;
            }
          }
        }
      }

      return {
        cardCount: cards.length,
        offscreenCount: offscreenCards.length,
        offscreenCards,
        collapsedMedia,
        wishOverlaps,
        hasFaq: Boolean(faq),
        faqContentVisibility,
        faqHeight,
        faqLinkOverlaps
      };
    });

  const before = await measureSnapshot();

  // Scroll through the catalog and FAQ so every element enters the viewport
  await page.evaluate(async () => {
    const targets = [
      ...document.querySelectorAll("#shopGrid > .card[data-id]"),
      document.getElementById("shop-faq")
    ].filter(Boolean);
    for (const el of targets) {
      el.scrollIntoView({ behavior: "instant", block: "center" });
      await new Promise((r) => requestAnimationFrame(r));
    }
    await new Promise((r) => requestAnimationFrame(r));
  });

  const after = await measureSnapshot();

  // Restore scroll position for subsequent checks on the same page
  await page.evaluate(() => window.scrollTo(0, 0));

  const beforeById = new Map(before.offscreenCards.map((c) => [c.id, c]));
  const heightJumps = [];
  for (const card of after.offscreenCards) {
    const prev = beforeById.get(card.id);
    if (!prev) continue;
    const delta = Number((card.cardHeight - prev.cardHeight).toFixed(2));
    if (Math.abs(delta) > 2) {
      heightJumps.push({
        id: card.id,
        beforeHeight: prev.cardHeight,
        afterHeight: card.cardHeight,
        delta
      });
    }
  }
  const faqHeightDelta = Number(Math.abs(after.faqHeight - before.faqHeight).toFixed(2));

  check(
    `${label}: off-screen #shopGrid > .card:nth-child(n + 4) cards exist (${before.offscreenCount} cards)`,
    before.offscreenCount > 0
  );
  check(
    `${label}: .card-media preserves full aspect-ratio height before and after scrolling`,
    before.offscreenCount > 0 &&
      before.collapsedMedia.length === 0 &&
      after.collapsedMedia.length === 0,
    JSON.stringify({ before: before.collapsedMedia, after: after.collapsedMedia })
  );
  check(
    `${label}: .wish-btn does not overlap .card-gallery-dot or .card-title-link before or after scrolling`,
    before.offscreenCount > 0 &&
      before.wishOverlaps.length === 0 &&
      after.wishOverlaps.length === 0,
    JSON.stringify({ before: before.wishOverlaps, after: after.wishOverlaps })
  );
  check(
    `${label}: zero card height jumps on scroll across #shopGrid > .card:nth-child(n + 4)`,
    before.offscreenCount > 0 && heightJumps.length === 0,
    heightJumps.length ? JSON.stringify(heightJumps) : ""
  );
  check(
    `${label}: #shop-faq avoids content-visibility: auto, keeps stable height on scroll, and has zero link/summary overlap`,
    before.hasFaq &&
      before.faqContentVisibility !== "auto" &&
      faqHeightDelta <= 2 &&
      before.faqLinkOverlaps.length === 0 &&
      after.faqLinkOverlaps.length === 0,
    JSON.stringify({
      hasFaq: before.hasFaq,
      faqContentVisibility: before.faqContentVisibility,
      beforeFaqHeight: before.faqHeight,
      afterFaqHeight: after.faqHeight,
      faqHeightDelta,
      beforeOverlaps: before.faqLinkOverlaps,
      afterOverlaps: after.faqLinkOverlaps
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

    // 5. Moto G5 portrait (360x640, dpr 3) and landscape (640x360, dpr 3)
    //    regression checks: zero overflow, >=16px mobile inputs, >=44x44px tap targets.
    const motoG5Checks = [
      { preset: "motoG5", label: "Moto G5 portrait (360x640)" },
      { preset: "motoG5Landscape", label: "Moto G5 landscape (640x360)" }
    ];

    for (const { preset, label } of motoG5Checks) {
      const mContext = await browser.newContext(playwrightMobileContextOptions(preset));
      const mPage = await mContext.newPage();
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

        // Shop page: overflow, card media geometry, #shopSearch >= 16px, all visible text/select inputs >= 16px, tap targets >= 44x44px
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

    // 6. Desktop (1280x800, non-mobile/non-touch) preserves desktop input styling
    const dContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      isMobile: false,
      hasTouch: false
    });
    const dPage = await dContext.newPage();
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
    } finally {
      await dContext.close();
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
