/**
 * @fileoverview Browser suite for the 2026-12 shop GRID audit: the product
 * card and the shop's filter / sort / search controller, on the real
 * shop.html and index.html driven through the shipped main.js and CSS.
 *
 *   1. Re-anchor. A filter, search or sort the SHOPPER applies from deep in
 *      the grid brings the results to them (at least one card on screen, the
 *      count just under the sticky bar). It does not move the page on first
 *      load, when the grid's top is already on screen, or on Back.
 *   2. Heart and Compare are where a pointer can reach them: the element at
 *      each button's centre IS the button, and focusing one never scrolls
 *      the photo inside its own frame. shop.html and the home page's
 *      featured picks, phone and desktop.
 *   3. Phone grid: two columns, the first row on the first screen, no
 *      sideways scroll, the policy note under the grid, the intro clamped
 *      with a way to read the rest.
 *   4. The photo and the title both go to the product page; the photo is not
 *      a second tab stop; the dots still change the photo.
 *   5. Price: a card with a picker shows the selected option's price, the
 *      option labels carry each option's price, the cart is charged the
 *      number on the card, and a multi-buy deal is stated once.
 *   6. Buyable first, coming soon last, under every sort.
 *   7. One flag per photo, the one main.js's own priority picks.
 *   8. Tap targets (44px) and tab stops per card.
 *   9. No layout shift from the grid's first render.
 *
 * navigator.webdriver is forced false: main.js skips its reveal observer
 * when it is true, and these checks are about what a shopper's browser does.
 * Every subject is asserted present before anything is asserted about it.
 * Screenshots go to $YL_SHOT_DIR when it is set.
 *
 * Run: node scripts/shop-grid-ux.browser.test.js
 */

// (inside page.evaluate callbacks, which run in the browser)

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  resolvePoolConcurrency,
  createBufferedSuiteReporter
} = require("./lib/browser-test-pool.js");

const ROOT = path.resolve(__dirname, "..");
const SHOT_DIR = process.env.YL_SHOT_DIR || "";
const CONCURRENCY = resolvePoolConcurrency();
const reporter = createBufferedSuiteReporter();
const { emitReport, runSlottedPool: runPool, log, check } = reporter;

const PHONE = { name: "phone 390x844", width: 390, height: 844, isMobile: true, hasTouch: true };
const SMALL_PHONE = {
  name: "phone 375x667",
  width: 375,
  height: 667,
  isMobile: true,
  hasTouch: true
};
const DESKTOP = { name: "desktop 1280x800", width: 1280, height: 800 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFrames(page, count = 2) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        const step = (left) => {
          if (left <= 0) resolve();
          else requestAnimationFrame(() => step(left - 1));
        };
        step(n);
      }),
    count
  );
}

async function waitFontsReady(page, timeoutMs = 5000, gridSel = "") {
  await page.evaluate(
    async (ms, sel) => {
      const deadline = performance.now() + ms;
      if (document.fonts && document.fonts.ready) {
        await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, ms))]);
      }
      if (sel) {
        const baseSel = sel.split(">")[0].trim();
        // Let any in-view .reveal-armed card flip via IntersectionObserver before checking animations.
        while (performance.now() < deadline) {
          const armedInView = Array.from(
            document.querySelectorAll(baseSel + " > .card.reveal-armed")
          ).some((el) => {
            const r = el.getBoundingClientRect();
            return r.top < window.innerHeight - 40 && r.bottom > 0;
          });
          if (!armedInView) break;
          await new Promise((r) => requestAnimationFrame(r));
        }
        const cards = Array.from(document.querySelectorAll(baseSel + " > .card"));
        const anims = cards.flatMap((el) =>
          typeof el.getAnimations === "function" ? el.getAnimations() : []
        );
        const finite = anims.filter((a) => a.effect?.getComputedTiming?.().iterations !== Infinity);
        if (finite.length) {
          const remaining = Math.max(0, deadline - performance.now());
          let timerId;
          await Promise.race([
            Promise.allSettled(finite.map((a) => a.finished)),
            new Promise((r) => {
              timerId = setTimeout(r, remaining);
            })
          ]);
          if (timerId !== undefined) clearTimeout(timerId);
        }
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    },
    timeoutMs,
    gridSel
  );
}

async function waitForSheetState(page, isOpen, timeout = 1500) {
  await page
    .waitForFunction(
      (wantOpen) => {
        const sheet = document.getElementById("shopFilterSheet");
        if (!sheet || sheet.open !== wantOpen) return false;
        const cs = getComputedStyle(sheet);
        if (wantOpen) {
          if (
            cs.display === "none" ||
            cs.opacity !== "1" ||
            (cs.transform !== "none" && cs.transform !== "matrix(1, 0, 0, 1, 0, 0)")
          ) {
            return false;
          }
        } else {
          if (document.body.classList.contains("shop-sheet-open")) return false;
          if (cs.display !== "none") return false;
        }
        const isActiveFiniteAnim = (anim) => {
          if (!anim || (anim.playState !== "running" && anim.playState !== "pending")) {
            return false;
          }
          const timing =
            anim.effect && typeof anim.effect.getComputedTiming === "function"
              ? anim.effect.getComputedTiming()
              : null;
          return !(timing && timing.iterations === Infinity);
        };
        if (typeof sheet.getAnimations === "function") {
          if (sheet.getAnimations({ subtree: true }).some(isActiveFiniteAnim)) {
            return false;
          }
        }
        if (typeof document.getAnimations === "function") {
          for (const anim of document.getAnimations()) {
            if (!isActiveFiniteAnim(anim)) continue;
            const target = anim.effect && anim.effect.target;
            const isBackdrop =
              anim.effect &&
              anim.effect.pseudoElement === "::backdrop" &&
              (!target || target === sheet);
            if (isBackdrop || (target && (target === sheet || sheet.contains(target)))) {
              return false;
            }
          }
        }
        return true;
      },
      { timeout },
      isOpen
    )
    .catch(() => {});
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  );
}

function readGridSnapshot(page) {
  return page.evaluate(() => ({
    countText: document.getElementById("shopCount")?.textContent.trim() || "",
    cardCount: document.querySelectorAll("#shopGrid > .card").length,
    bundleCount: document.querySelectorAll("#shopGrid .bundle-card, #bundlesList .bundle-card")
      .length,
    hasReset: !!document.getElementById("resetFiltersBtn"),
    search: window.location.search,
    applyCountText: document.getElementById("shopSheetApplyCount")?.textContent.trim() || ""
  }));
}

async function waitForGridUpdate(page, before, timeout = 1000) {
  await page
    .waitForFunction(
      (prev) => {
        const countText = document.getElementById("shopCount")?.textContent.trim() || "";
        const cardCount = document.querySelectorAll("#shopGrid > .card").length;
        const bundleCount = document.querySelectorAll(
          "#shopGrid .bundle-card, #bundlesList .bundle-card"
        ).length;
        const hasReset = !!document.getElementById("resetFiltersBtn");
        const search = window.location.search;
        const applyCountText =
          document.getElementById("shopSheetApplyCount")?.textContent.trim() || "";
        return (
          countText !== prev.countText ||
          cardCount !== prev.cardCount ||
          bundleCount !== prev.bundleCount ||
          hasReset !== prev.hasReset ||
          search !== prev.search ||
          applyCountText !== prev.applyCountText
        );
      },
      { timeout },
      before
    )
    .catch(() => {});
  await waitFrames(page, 2);
}

function readCardOrder(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"))
      .map((c) => c.getAttribute("data-id"))
      .join(",")
  );
}

async function waitForCardOrderChange(page, prevOrder, timeout = 1000) {
  await page
    .waitForFunction(
      (prev) =>
        Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"))
          .map((c) => c.getAttribute("data-id"))
          .join(",") !== prev,
      { timeout },
      prevOrder
    )
    .catch(() => {});
  await waitFrames(page, 2);
}

async function shot(page, name) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, name + ".png") });
}

async function openPage(browser, base, vp, pagePath, theme) {
  /* A context of its own: no cart, no wishlist, no service worker and no
     back/forward entry left over from the section before. */
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: 1,
    isMobile: !!vp.isMobile,
    hasTouch: !!vp.hasTouch
  });
  await page.evaluateOnNewDocument((wantTheme) => {
    Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false });
    try {
      if (wantTheme) localStorage.setItem("yl-theme", wantTheme);
    } catch {
      /* ignore */
    }
    window.__ylShifts = [];
    try {
      new PerformanceObserver((list) => {
        list.getEntries().forEach((e) => {
          if (e.hadRecentInput) return;
          window.__ylShifts.push({
            value: e.value,
            inGrid: (e.sources || []).some(
              (s) =>
                s.node &&
                s.node.nodeType === 1 &&
                s.node.closest &&
                !!s.node.closest("#shopGrid, #featuredGrid")
            )
          });
        });
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      window.__ylShifts = null;
    }
  }, theme || "");
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url.startsWith(base + "/sw.js")) {
      req.abort("blockedbyclient").catch(() => {});
      return;
    }
    if (url.startsWith(base + "/api/")) {
      req.respond({ status: 200, contentType: "application/json", body: "{}" }).catch(() => {});
      return;
    }
    const local = url.startsWith(base) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });
  await page.goto(base + pagePath, { waitUntil: "networkidle2", timeout: 45000 });
  const gridSel = pagePath.indexOf("index") !== -1 ? "#featuredGrid" : "#shopGrid";
  await page.waitForFunction(
    (sel) => document.querySelectorAll(sel + " > .card[data-id]").length > 0,
    { timeout: 15000 },
    gridSel
  );
  const spoofed = await page.evaluate(() => navigator.webdriver === false);
  if (!spoofed)
    throw new Error(
      "navigator.webdriver spoof did not take: the suite would test a different code path"
    );
  await waitFontsReady(page, 5000, gridSel);
  return page;
}

/* Where the shopper's eyes are relative to the grid. */
function readAnchorState(page) {
  return page.evaluate(() => {
    const grid = document.getElementById("shopGrid");
    const header = document.querySelector(".site-header");
    const controls = document.getElementById("shopControls");
    const count = document.getElementById("shopCount");
    if (!grid || !header || !controls || !count) return null;
    const headerBottom = Math.max(0, Math.round(header.getBoundingClientRect().bottom));
    const sticky = getComputedStyle(controls).position === "sticky";
    const stack = headerBottom + (sticky ? Math.round(controls.getBoundingClientRect().height) : 0);
    const cards = Array.from(grid.querySelectorAll(":scope > .card"));
    const onScreen = cards.filter((c) => {
      const r = c.getBoundingClientRect();
      return r.height > 0 && r.bottom > stack && r.top < window.innerHeight;
    });
    return {
      scrollY: Math.round(window.scrollY),
      sticky: sticky,
      stack: stack,
      cards: cards.length,
      onScreen: onScreen.length,
      gridTop: Math.round(grid.getBoundingClientRect().top),
      countTop: Math.round(count.getBoundingClientRect().top),
      countText: count.textContent.trim()
    };
  });
}

function scrollDeepIntoGrid(page, px) {
  return page.evaluate((deep) => {
    const grid = document.getElementById("shopGrid");
    window.scrollTo({
      top: grid.getBoundingClientRect().top + window.scrollY + deep,
      left: 0,
      behavior: "instant"
    });
  }, px);
}

async function typeSearch(page, text) {
  await page.focus("#shopSearch");
  await page.keyboard.type(text, { delay: 15 });
  await sleep(600);
}

async function clearSearch(page) {
  await page.focus("#shopSearch");
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("Control");
  await page.evaluate(() => {
    const input = document.getElementById("shopSearch");
    input.select();
  });
  await page.keyboard.press("Backspace");
  await sleep(600);
}

/* Per-card hit test for one control. `probe` also samples 20px above and
   below the centre: a 44px target answers at all three.

   The order inside the loop is the point. The hit test comes FIRST and
   brings the PHOTO to the middle of the screen, never the control itself:
   scrollIntoView() or focus() on a control that sits below the photo inside
   .card-media's overflow box scrolls that box and lifts the control into
   view, which is exactly how the September-to-December bug passed every
   check that looked for the button by asking the browser to show it. */
function hitTest(page, gridSel, controlSel, probe) {
  return page.evaluate(
    async (grid, sel, wide) => {
      const cards = Array.from(document.querySelectorAll(grid + " > .card[data-id]"));
      const out = {
        cards: cards.length,
        present: 0,
        visible: 0,
        hit: 0,
        minW: Infinity,
        minH: Infinity,
        focusable: 0,
        mediaScrolled: 0,
        misses: []
      };
      for (const card of cards) {
        const el = card.querySelector(sel);
        if (!el) continue;
        out.present++;
        const shown = el.offsetParent !== null && getComputedStyle(el).visibility !== "hidden";
        const media = card.querySelector(".card-media");
        if (!media) continue;
        if (shown) {
          out.visible++;
          media.scrollIntoView({ block: "center", behavior: "instant" });
          await new Promise((r) => requestAnimationFrame(() => r()));
          const r = el.getBoundingClientRect();
          out.minW = Math.min(out.minW, r.width);
          out.minH = Math.min(out.minH, r.height);
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const points = wide
            ? [
                [cx, cy],
                [cx, cy - 20],
                [cx, cy + 20]
              ]
            : [[cx, cy]];
          const allHit = points.every((pt) => {
            const top = document.elementFromPoint(pt[0], pt[1]);
            return !!top && (top === el || el.contains(top));
          });
          if (allHit) out.hit++;
          else out.misses.push(card.getAttribute("data-id"));
        }
        el.focus({ preventScroll: true });
        if (document.activeElement === el) out.focusable++;
        /* Focus WITHOUT preventScroll is what Tab does: the browser scrolls
           whatever box clips the control, which used to be the photo. */
        if (el.blur) el.blur();
        el.focus();
        if (media.scrollTop !== 0 || media.scrollLeft !== 0) out.mediaScrolled++;
        if (el.blur) el.blur();
      }
      if (out.minW === Infinity) out.minW = 0;
      if (out.minH === Infinity) out.minH = 0;
      out.minW = Math.round(out.minW);
      out.minH = Math.round(out.minH);
      out.misses = out.misses.slice(0, 5);
      return out;
    },
    gridSel,
    controlSel,
    !!probe
  );
}

async function runSection1(browser, base, vp) {
  log(`\n1. A filter applied from deep in the grid brings the results [${vp.name}]`);
  const page = await openPage(browser, base, vp, "/shop.html");
  try {
    const initial = await readAnchorState(page);
    check("the shop grid, its sticky toolbar and its count are on the page", initial !== null);
    if (!initial) return;
    check(
      "the catalogue rendered (more than ten cards)",
      initial.cards > 10,
      `cards=${initial.cards}`
    );
    check("the toolbar is sticky at this width", initial.sticky === true);
    check(
      "the first render does not move the page",
      initial.scrollY === 0,
      `scrollY=${initial.scrollY}`
    );

    await scrollDeepIntoGrid(page, 3000);
    await waitFrames(page, 2);
    const deep = await readAnchorState(page);
    check(
      "the test scrolled deep into the grid (its top is above the sticky bar)",
      deep.gridTop < deep.stack && deep.scrollY > 2000,
      JSON.stringify(deep)
    );

    await typeSearch(page, "deodorant");
    const searched = await readAnchorState(page);
    await shot(page, `grid-reanchor-search-${vp.width}`);
    check(
      "the search narrowed the grid",
      searched.cards >= 1 && searched.cards < initial.cards,
      JSON.stringify(searched)
    );
    check(
      "after searching from deep scroll at least one result is on screen",
      searched.onScreen >= 1,
      JSON.stringify(searched)
    );
    check(
      "...and the result count sits just under the sticky bar",
      searched.countTop >= searched.stack && searched.countTop <= searched.stack + 120,
      `countTop=${searched.countTop} stack=${searched.stack}`
    );

    /* Sort from deep scroll, through the sheet (the phone's only way to
       it): nothing moves while the sheet is open, the jump happens when it
       closes. */
    await clearSearch(page);
    await scrollDeepIntoGrid(page, 2600);
    await waitFrames(page, 2);
    const beforeSheet = await readAnchorState(page);
    const sheetBtn = await page.$("#shopFilterOpenBtn");
    check("the phone Filter button exists", sheetBtn !== null);
    if (sheetBtn) {
      await sheetBtn.click();
      await waitForSheetState(page, true);
      const beforePill = await readGridSnapshot(page);
      const pill = await page.evaluate(() => {
        const pills = Array.from(document.querySelectorAll("#filterRow .filter-pill"));
        const target = pills.find((p) => p.getAttribute("data-filter") === "salves");
        if (!target) return null;
        target.click();
        return target.textContent.trim();
      });
      check("the sheet holds a Salves category pill", pill !== null);
      await waitForGridUpdate(page, beforePill, 1000);
      const apply = await page.evaluate(() => {
        const clear = document.getElementById("shopSheetClearBtn");
        const btn = document.getElementById("shopSheetApplyBtn");
        const count = document.getElementById("shopSheetApplyCount");
        if (!clear || !btn || !count) return null;
        const r = btn.getBoundingClientRect();
        const cr = clear.getBoundingClientRect();
        return {
          text: btn.textContent.replace(/\s+/g, " ").trim(),
          count: count.textContent.trim(),
          cards: document.querySelectorAll("#shopGrid > .card").length,
          h: Math.round(r.height),
          scrollWidth: btn.scrollWidth,
          clientWidth: btn.clientWidth,
          visible: btn.offsetParent !== null,
          clearH: Math.round(cr.height),
          clearScrollWidth: clear.scrollWidth,
          clearClientWidth: clear.clientWidth,
          clearVisible: clear.offsetParent !== null
        };
      });
      check("the sheet's Apply button and its count exist", apply !== null);
      if (apply) {
        const m = /^\((\d+) results?\)$/.exec(apply.count);
        check(
          "Apply says how many results it will show",
          !!m && Number(m[1]) === apply.cards && apply.cards > 0,
          JSON.stringify(apply)
        );
        check(
          "...after the owner's own button word, which is still there",
          /^\S.* \(\d+ results?\)$/.test(apply.text),
          apply.text
        );
        check("Apply is a 44px target", apply.visible && apply.h >= 44, `h=${apply.h}`);
        check(
          "Apply label does not clip horizontally",
          apply.scrollWidth <= apply.clientWidth,
          `scrollWidth=${apply.scrollWidth} clientWidth=${apply.clientWidth}`
        );
        check(
          "Clear all is a 44px target without horizontal clipping",
          apply.clearVisible &&
            apply.clearH >= 44 &&
            apply.clearScrollWidth <= apply.clearClientWidth,
          `h=${apply.clearH} scrollWidth=${apply.clearScrollWidth} clientWidth=${apply.clearClientWidth}`
        );
      }
      await shot(page, `grid-sheet-apply-${vp.width}`);
      await page.click("#shopSheetApplyBtn");
      await waitForSheetState(page, false);
      const afterSheet = await readAnchorState(page);
      await shot(page, `grid-reanchor-sheet-${vp.width}`);
      check(
        "after filtering in the sheet from deep scroll at least one result is on screen",
        afterSheet.onScreen >= 1 && afterSheet.cards >= 1 && afterSheet.cards < beforeSheet.cards,
        JSON.stringify(afterSheet)
      );
      check(
        "...with the count under the sticky bar, not under the header",
        afterSheet.countTop >= afterSheet.stack && afterSheet.countTop <= afterSheet.stack + 120,
        `countTop=${afterSheet.countTop} stack=${afterSheet.stack}`
      );
      const chips = await page.evaluate(() =>
        Array.from(document.querySelectorAll("#shopActiveFilters button"))
          .filter((b) => b.offsetParent !== null)
          .map((b) => Math.round(b.getBoundingClientRect().height))
      );
      check("the active-filter chips are showing", chips.length >= 1, `chips=${chips.length}`);
      check(
        "every active-filter chip is a 44px target",
        chips.length >= 1 && chips.every((h) => h >= 44),
        JSON.stringify(chips)
      );
    }

    /* Already looking at the top of the grid: a filter must not move it. */
    const beforeClear = await readGridSnapshot(page);
    await page.evaluate(() => {
      const clear = document.getElementById("shopClearFiltersBtn");
      if (clear && clear.offsetParent !== null) clear.click();
    });
    await waitForGridUpdate(page, beforeClear, 1000);
    await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
    await waitFrames(page, 2);
    const atTop = await readAnchorState(page);
    check(
      "back at the top with every card showing",
      atTop.scrollY === 0 && atTop.cards === initial.cards && atTop.gridTop >= atTop.stack,
      JSON.stringify(atTop)
    );
    await typeSearch(page, "salve");
    const topFiltered = await readAnchorState(page);
    check(
      "a search made with the grid's top on screen does not scroll the page",
      topFiltered.scrollY === 0 && topFiltered.cards < initial.cards && topFiltered.cards >= 1,
      JSON.stringify(topFiltered)
    );

    /* The empty state's one control. */
    await clearSearch(page);
    await typeSearch(page, "zzzzqqqq");
    const reset = await page.evaluate(() => {
      const btn = document.getElementById("resetFiltersBtn");
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });
    check("a search with no results offers Reset Filters & Search", reset !== null);
    if (reset) {
      check(
        "Reset Filters & Search is a 44px target",
        reset.h >= 44 && reset.w >= 44,
        JSON.stringify(reset)
      );
      const beforeReset = await readGridSnapshot(page);
      await page.click("#resetFiltersBtn");
      await waitForGridUpdate(page, beforeReset, 1000);
    }

    /* Back: the browser's own scroll restoration is exact and stays so. */
    /* A title well down the grid, brought to the middle of the screen so
       the click lands on it and not on the sticky bar. */
    const link = await page.evaluateHandle(() => {
      const links = Array.from(document.querySelectorAll("#shopGrid .card-title-link"));
      const a = links[Math.min(12, links.length - 1)] || null;
      if (a) a.scrollIntoView({ block: "center", behavior: "instant" });
      return a;
    });
    /* Blink throttles session-history scroll-offset IPC updates (PageState)
       on a 1000ms timer after history.replaceState; wait past it before
       clicking away so Chromium commits the scrolled offset rather than 0. */
    await sleep(1200);
    const beforeNav = await page.evaluate(() => Math.round(window.scrollY));
    const linkEl = link.asElement();
    check("a product title link is on screen to follow", linkEl !== null);
    if (linkEl) {
      await Promise.all([page.waitForNavigation({ waitUntil: "load" }), linkEl.click()]);
      check(
        "the title link opened a product page",
        /\/products\/[a-z0-9-]+\.html$/.test(new URL(page.url()).pathname),
        page.url()
      );
      await Promise.all([
        page.waitForNavigation({ waitUntil: "load" }).catch(() => {}),
        page.goBack()
      ]);
      await page
        .waitForFunction(() => document.querySelectorAll("#shopGrid > .card").length > 10, {
          timeout: 10000
        })
        .catch(() => {});
      await sleep(900);
      const afterBack = await page.evaluate(() => Math.round(window.scrollY));
      check(
        "Back returns to the scroll position the shopper left (no re-anchor on restore)",
        beforeNav > 2000 && Math.abs(afterBack - beforeNav) <= 4,
        `before=${beforeNav} after=${afterBack}`
      );
    }
  } finally {
    await page.browserContext().close();
  }
}

async function runSection1b(browser, base) {
  log(`\n1b. Desktop: the grid's top is on screen, so a filter moves nothing`);
  const page = await openPage(browser, base, DESKTOP, "/shop.html");
  try {
    const before = await readAnchorState(page);
    check("the shop grid and toolbar are on the page", before !== null && before.cards > 10);
    const clicked = await page.evaluate(() => {
      const pill = document.querySelector('#filterRow .filter-pill[data-filter="salves"]');
      if (!pill || pill.offsetParent === null) return false;
      pill.scrollIntoView({ block: "center", behavior: "instant" });
      return true;
    });
    check("the Salves pill is visible in the desktop toolbar", clicked);
    if (clicked) {
      await waitFrames(page, 2);
      const y0 = await page.evaluate(() => Math.round(window.scrollY));
      const snap = await readGridSnapshot(page);
      await page.click('#filterRow .filter-pill[data-filter="salves"]');
      await waitForGridUpdate(page, snap, 1000);
      const after = await readAnchorState(page);
      check(
        "the filter applied and the page stayed where it was",
        after.cards >= 1 && after.cards < before.cards && after.scrollY === y0,
        `y0=${y0} ${JSON.stringify(after)}`
      );
    }
  } finally {
    await page.browserContext().close();
  }
}

async function runSection2(browser, base, target) {
  const phone = !!target.vp.isMobile;
  log(`\n2. Heart and Compare can be reached [${target.path} ${target.vp.name} ${target.theme}]`);
  const page = await openPage(browser, base, target.vp, target.path, target.theme);
  try {
    const heart = await hitTest(page, target.grid, ".card-media > .wish-btn", true);
    check("the grid has product cards", heart.cards > 0, `cards=${heart.cards}`);
    check(
      "every card has a heart on its photo",
      heart.cards > 0 && heart.present === heart.cards && heart.visible === heart.cards,
      JSON.stringify(heart)
    );
    check(
      "the element at every heart's centre, and 20px above and below it, is the heart",
      heart.visible > 0 && heart.hit === heart.visible,
      JSON.stringify(heart)
    );
    check(
      "every heart is a 44x44 control",
      heart.visible > 0 && heart.minW >= 44 && heart.minH >= 44,
      `${heart.minW}x${heart.minH}`
    );
    check(
      "focusing a heart never scrolls the photo inside its frame",
      heart.present > 0 && heart.mediaScrolled === 0,
      `scrolled=${heart.mediaScrolled}`
    );
    const corner = await page.evaluate((grid) => {
      const card = document.querySelector(grid + " > .card[data-id]");
      const btn = card.querySelector(".wish-btn");
      const media = card.querySelector(".card-media");
      media.scrollIntoView({ block: "center", behavior: "instant" });
      const b = btn.getBoundingClientRect();
      const m = media.getBoundingClientRect();
      return {
        fromTop: Math.round(b.top - m.top),
        fromRight: Math.round(m.right - b.right),
        opacity: getComputedStyle(btn).opacity
      };
    }, target.grid);
    check(
      "the heart sits in the photo's top-right corner and is opaque",
      corner.fromTop >= 0 &&
        corner.fromTop <= 16 &&
        corner.fromRight >= 0 &&
        corner.fromRight <= 16 &&
        corner.opacity === "1",
      JSON.stringify(corner)
    );

    const compare = await hitTest(page, target.grid, ".card-compare-btn", true);
    check(
      "cards carry a Compare button in the markup",
      compare.present > 0,
      JSON.stringify(compare)
    );
    if (phone) {
      check(
        "on a phone's two-column card Compare is not shown",
        compare.present > 0 && compare.visible === 0,
        JSON.stringify(compare)
      );
      check(
        "...and is out of the tab order with it (it cannot take focus)",
        compare.present > 0 && compare.focusable === 0,
        JSON.stringify(compare)
      );
    } else {
      check(
        "every Compare button is visible",
        compare.visible === compare.present,
        JSON.stringify(compare)
      );
      check(
        "the element at every Compare button's centre, and 20px above and below it, is the button",
        compare.visible > 0 && compare.hit === compare.visible,
        JSON.stringify(compare)
      );
      check(
        "focusing Compare never scrolls the photo inside its frame",
        compare.mediaScrolled === 0,
        `scrolled=${compare.mediaScrolled}`
      );
      const outside = await page.evaluate(
        (grid) =>
          Array.from(document.querySelectorAll(grid + " .card-compare-btn")).filter((b) =>
            b.closest(".card-media")
          ).length,
        target.grid
      );
      check("Compare lives in the card body, not on the photo", outside === 0, `n=${outside}`);
    }
    await shot(
      page,
      `grid-controls-${target.path.replace(/\W/g, "")}-${target.vp.width}-${target.theme}`
    );
  } finally {
    await page.browserContext().close();
  }
}

async function runSection3(browser, base, target) {
  log(`\n3. Two compact columns on a phone [${target.path} ${target.vp.name}]`);
  const page = await openPage(browser, base, target.vp, target.path);
  try {
    const layout = await page.evaluate((grid) => {
      const g = document.querySelector(grid);
      const cards = Array.from(g.querySelectorAll(":scope > .card[data-id]"));
      if (cards.length < 2) return null;
      const a = cards[0].getBoundingClientRect();
      const b = cards[1].getBoundingClientRect();
      const shown = (el) => !!el && el.offsetParent !== null;
      const heights = cards.map((c) => Math.round(c.getBoundingClientRect().height));
      const rowsByTop = new Map();
      for (const c of cards) {
        const cr = c.getBoundingClientRect();
        const foot = c.querySelector(".card-foot");
        const fr = foot ? foot.getBoundingClientRect() : null;
        const btn = foot
          ? Array.from(foot.querySelectorAll(".card-foot-row > .btn")).find(shown)
          : null;
        const br = btn ? btn.getBoundingClientRect() : null;
        const rowKey = Math.round(cr.top / 4) * 4;
        if (!rowsByTop.has(rowKey)) rowsByTop.set(rowKey, []);
        rowsByTop.get(rowKey).push({
          id: c.getAttribute("data-id"),
          hasIngredients: !!c.querySelector(".card-ingredients"),
          isAddBtn: !!(btn && btn.classList.contains("yl-add-item")),
          footMarginTop: foot ? parseFloat(getComputedStyle(foot).marginTop) || 0 : 0,
          footBottom: fr ? fr.bottom : null,
          bottomGap: fr ? cr.bottom - fr.bottom : null,
          btnTop: br ? br.top : null,
          btnBottom: br ? br.bottom : null
        });
      }
      const pairRows = Array.from(rowsByTop.values()).filter((r) => r.length >= 2);
      const misalignedFoot = [];
      const misalignedAddTop = [];
      const misalignedBtnBottom = [];
      const floatingGaps = [];
      let apothecaryPairRows = 0;
      let nonApothecaryPairRows = 0;
      let autoMarginApothecary = 0;
      for (const row of pairRows) {
        if (row.some((item) => item.hasIngredients)) apothecaryPairRows++;
        if (row.some((item) => !item.hasIngredients)) nonApothecaryPairRows++;
        for (const item of row) {
          if (item.hasIngredients && item.footMarginTop > 0) autoMarginApothecary++;
        }
        const footBottoms = row.map((item) => item.footBottom).filter((v) => v !== null);
        if (footBottoms.length >= 2) {
          const spread = Math.max(...footBottoms) - Math.min(...footBottoms);
          if (spread > 1.5) {
            misalignedFoot.push({ ids: row.map((i) => i.id), spread: Number(spread.toFixed(2)) });
          }
        }
        const gaps = row.map((item) => item.bottomGap).filter((v) => v !== null);
        if (gaps.length >= 2) {
          const gapSpread = Math.max(...gaps) - Math.min(...gaps);
          if (gapSpread > 1.5 || Math.max(...gaps) > 14.5) {
            floatingGaps.push({
              ids: row.map((i) => i.id),
              gaps: gaps.map((v) => Number(v.toFixed(1)))
            });
          }
        }
        if (row.every((item) => item.isAddBtn && item.btnTop !== null)) {
          const addTops = row.map((item) => item.btnTop);
          const spread = Math.max(...addTops) - Math.min(...addTops);
          if (spread > 1.5) {
            misalignedAddTop.push({
              ids: row.map((i) => i.id),
              spread: Number(spread.toFixed(2))
            });
          }
        }
        const btnBottoms = row.map((item) => item.btnBottom).filter((v) => v !== null);
        if (btnBottoms.length >= 2) {
          const spread = Math.max(...btnBottoms) - Math.min(...btnBottoms);
          if (spread > 1.5) {
            misalignedBtnBottom.push({
              ids: row.map((i) => i.id),
              spread: Number(spread.toFixed(2))
            });
          }
        }
      }
      const soloCard = g.querySelector(":scope > .card[data-id]:last-child:nth-child(2n + 1)");
      const soloBanner = soloCard
        ? {
            id: soloCard.getAttribute("data-id"),
            flexDir: getComputedStyle(soloCard).flexDirection,
            bodyJustify: getComputedStyle(soloCard.querySelector(".card-body")).justifyContent,
            footMarginTop: parseFloat(
              getComputedStyle(soloCard.querySelector(".card-foot")).marginTop
            )
          }
        : null;
      return {
        cards: cards.length,
        sameRow: Math.abs(a.top - b.top) < 2,
        sideBySide: b.left >= a.right - 1,
        firstTop: Math.round(a.top + window.scrollY),
        firstPhotoBottom: Math.round(
          cards[0].querySelector(".card-media").getBoundingClientRect().bottom + window.scrollY
        ),
        viewport: window.innerHeight,
        hscroll: document.documentElement.scrollWidth > window.innerWidth,
        maxCardH: Math.max(...heights),
        blurbs: cards.filter((c) => c.querySelector(".card-blurb")).length,
        blurbsShown: cards.filter((c) => shown(c.querySelector(".card-blurb"))).length,
        accordionsShown: cards.filter((c) => shown(c.querySelector(".card-ingredients"))).length,
        names: cards.filter((c) => shown(c.querySelector(".card-title-link"))).length,
        prices: cards.filter((c) => shown(c.querySelector(".price"))).length,
        actions: cards.filter((c) =>
          Array.from(c.querySelectorAll(".card-foot-row .btn")).some(shown)
        ).length,
        overflowing: cards.filter((c) => c.scrollWidth > c.clientWidth + 1).length,
        tagRows: cards.filter(
          (c) => Array.from(c.querySelectorAll(".tag-pill")).filter(shown).length > 1
        ).length,
        pairRowCount: pairRows.length,
        apothecaryPairRows,
        nonApothecaryPairRows,
        autoMarginApothecary,
        misalignedFoot,
        misalignedAddTop,
        misalignedBtnBottom,
        floatingGaps,
        soloBanner
      };
    }, target.grid);
    check("the grid has at least two cards", layout !== null);
    if (layout) {
      check(
        "the first two cards share a row",
        layout.sameRow && layout.sideBySide,
        JSON.stringify(layout)
      );
      check(
        "every 2-column row aligns .card-foot and CTA buttons across apothecary and non-apothecary rows",
        layout.pairRowCount >= 2 &&
          layout.apothecaryPairRows > 0 &&
          layout.nonApothecaryPairRows > 0 &&
          layout.autoMarginApothecary > 0 &&
          layout.misalignedFoot.length === 0 &&
          layout.misalignedAddTop.length === 0 &&
          layout.misalignedBtnBottom.length === 0 &&
          layout.floatingGaps.length === 0,
        JSON.stringify({
          pairRowCount: layout.pairRowCount,
          apothecaryPairRows: layout.apothecaryPairRows,
          nonApothecaryPairRows: layout.nonApothecaryPairRows,
          autoMarginApothecary: layout.autoMarginApothecary,
          misalignedFoot: layout.misalignedFoot,
          misalignedAddTop: layout.misalignedAddTop,
          misalignedBtnBottom: layout.misalignedBtnBottom,
          floatingGaps: layout.floatingGaps
        })
      );
      if (target.grid === "#featuredGrid" && layout.soloBanner) {
        check(
          "a solo last-row banner card in #featuredGrid keeps horizontal layout with margin-top: 0 on .card-foot",
          layout.soloBanner.flexDir === "row" &&
            layout.soloBanner.bodyJustify === "center" &&
            layout.soloBanner.footMarginTop === 0,
          JSON.stringify(layout.soloBanner)
        );
      }
      if (target.path === "/shop.html") {
        check(
          "the first row's photos are on the first screen",
          layout.firstTop < layout.viewport && layout.firstPhotoBottom <= layout.viewport,
          `top=${layout.firstTop} photoBottom=${layout.firstPhotoBottom} viewport=${layout.viewport}`
        );
      }
      check("the page does not scroll sideways", layout.hscroll === false);
      check(
        "no card's content is wider than the card",
        layout.overflowing === 0,
        `n=${layout.overflowing}`
      );
      check(
        "every card shows a name, a price and an action",
        layout.names === layout.cards &&
          layout.prices === layout.cards &&
          layout.actions === layout.cards,
        JSON.stringify(layout)
      );
      check(
        "the description is in the markup and not shown on the compact card",
        layout.blurbs === layout.cards && layout.blurbsShown === 0,
        `blurbs=${layout.blurbs} shown=${layout.blurbsShown}`
      );
      check(
        "the ingredients accordion is not shown on the compact card",
        layout.accordionsShown === 0,
        `n=${layout.accordionsShown}`
      );
      check("a compact card shows at most one tag", layout.tagRows === 0, `n=${layout.tagRows}`);
      check(
        "no card is taller than a phone screen",
        layout.maxCardH <= target.vp.height,
        `max=${layout.maxCardH}`
      );
    }
    if (target.path === "/shop.html") {
      const page2 = await page.evaluate(() => {
        const note = document.querySelector(".shop-policy-note");
        const grid = document.getElementById("shopGrid");
        const lede = document.getElementById("shopLede");
        const more = document.getElementById("shopLedeMoreBtn");
        if (!note || !grid || !lede || !more) return null;
        const m = more.getBoundingClientRect();
        return {
          noteBelowGrid:
            note.getBoundingClientRect().top >= grid.getBoundingClientRect().bottom - 1,
          noteShown: note.offsetParent !== null && note.textContent.trim().length > 40,
          ledeH: Math.round(lede.getBoundingClientRect().height),
          ledeFull: lede.scrollHeight,
          ledeText: lede.textContent.trim().length,
          moreShown: more.offsetParent !== null,
          moreH: Math.round(m.height),
          moreW: Math.round(m.width)
        };
      });
      check("the policy note, the intro and its More button exist", page2 !== null);
      if (page2) {
        check(
          "the policy note is under the grid, and still on the page",
          page2.noteBelowGrid && page2.noteShown,
          JSON.stringify(page2)
        );
        check(
          "the intro is clamped (shorter than its full text) with all of its copy in the page",
          page2.ledeH < page2.ledeFull && page2.ledeText > 80,
          JSON.stringify(page2)
        );
        check(
          "More is shown and is a 44px target",
          page2.moreShown && page2.moreH >= 44 && page2.moreW >= 44,
          JSON.stringify(page2)
        );
        await page.click("#shopLedeMoreBtn");
        await page
          .waitForFunction(
            () => {
              const more = document.getElementById("shopLedeMoreBtn");
              return !more || more.offsetParent === null;
            },
            { timeout: 1000 }
          )
          .catch(() => {});
        await waitFrames(page, 2);
        const open = await page.evaluate(() => {
          const lede = document.getElementById("shopLede");
          const more = document.getElementById("shopLedeMoreBtn");
          return {
            h: Math.round(lede.getBoundingClientRect().height),
            full: lede.scrollHeight,
            moreShown: more.offsetParent !== null,
            focus: document.activeElement === lede
          };
        });
        check(
          "More opens the whole intro, retires itself and hands focus to the text",
          open.h >= open.full - 1 && !open.moreShown && open.focus,
          JSON.stringify(open)
        );
      }
    }
    await shot(page, `grid-phone-${target.path.replace(/\W/g, "")}-${target.vp.width}`);
  } finally {
    await page.browserContext().close();
  }
}

async function runSection4And5(browser, base, vp) {
  log(`\n4. Photo and title go to the product page [${vp.name}]`);
  const page = await openPage(browser, base, vp, "/shop.html");
  try {
    const links = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"));
      let photoOk = 0;
      let titleOk = 0;
      let photoTabbable = 0;
      let buttonsInLinks = 0;
      cards.forEach((c) => {
        const id = c.getAttribute("data-id");
        const want = "products/" + id + ".html";
        const photo = c.querySelector(".card-media .card-media-link");
        const title = c.querySelector(".card-title-link");
        if (photo && photo.getAttribute("href") === want && photo.querySelector("img")) photoOk++;
        if (title && title.getAttribute("href") === want && title.textContent.trim()) titleOk++;
        if (photo && photo.tabIndex >= 0) photoTabbable++;
        buttonsInLinks += c.querySelectorAll("a button, a select").length;
      });
      return { cards: cards.length, photoOk, titleOk, photoTabbable, buttonsInLinks };
    });
    check("the grid has product cards", links.cards > 10, `cards=${links.cards}`);
    check(
      "every card's photo is a link to its product page",
      links.photoOk === links.cards,
      JSON.stringify(links)
    );
    check(
      "every card's title is a link to the same page, named by the product",
      links.titleOk === links.cards,
      JSON.stringify(links)
    );
    check(
      "the photo link is not a second tab stop",
      links.photoTabbable === 0,
      `n=${links.photoTabbable}`
    );
    check(
      "no button or select is nested inside a link",
      links.buttonsInLinks === 0,
      `n=${links.buttonsInLinks}`
    );

    /* The title's tap target: 44px tall around one 18px line. */
    const title = await page.evaluate(async () => {
      const cards = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"));
      let tested = 0;
      let ok = 0;
      const misses = [];
      for (const c of cards) {
        const a = c.querySelector(".card-title-link");
        if (!a) continue;
        tested++;
        a.scrollIntoView({ block: "center", behavior: "instant" });
        await new Promise((r) => requestAnimationFrame(() => r()));
        const r = a.getBoundingClientRect();
        const x = r.left + Math.min(40, r.width / 2);
        const cy = r.top + r.height / 2;
        const hits = [cy - 21, cy, cy + 21].every((y) => {
          const top = document.elementFromPoint(x, y);
          return !!top && (top === a || a.contains(top));
        });
        if (hits) ok++;
        else misses.push(c.getAttribute("data-id"));
      }
      return { tested, ok, misses: misses.slice(0, 5) };
    });
    check(
      "every title link answers across a 44px-tall band",
      title.tested > 10 && title.ok === title.tested,
      JSON.stringify(title)
    );

    /* Dots: one tab stop, they change the photo, they do not navigate. */
    const dots = await page.evaluate(async () => {
      const card = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]")).find(
        (c) => c.querySelectorAll(".card-gallery-dot").length >= 2
      );
      if (!card) return null;
      card.scrollIntoView({ block: "center", behavior: "instant" });
      await new Promise((r) => requestAnimationFrame(() => r()));
      const all = Array.from(card.querySelectorAll(".card-gallery-dot"));
      const shown = all.filter((d) => d.offsetParent !== null);
      const r = shown[1].getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const sizes = shown.map((d) => {
        const b = d.getBoundingClientRect();
        return Math.min(b.width, b.height);
      });
      const stripW = card.querySelector(".card-gallery-dots").scrollWidth;
      const mediaW = card.querySelector(".card-media").clientWidth;
      const slides = Array.from(card.querySelectorAll(".card-gallery-slide"));
      const beforeActive = slides.findIndex((s) => s.classList.contains("active"));
      shown[1].click();
      const deadline = performance.now() + 1000;
      while (performance.now() < deadline) {
        const idx = slides.findIndex((s) => s.classList.contains("active"));
        if (idx !== beforeActive) break;
        await new Promise((res) => requestAnimationFrame(res));
      }
      await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
      return {
        id: card.getAttribute("data-id"),
        total: all.length,
        shown: shown.length,
        minSize: Math.round(Math.min(...sizes)),
        fits: stripW <= mediaW,
        hit: top === shown[1],
        active: slides.findIndex((s) => s.classList.contains("active")),
        tabStops: all.filter((d) => d.tabIndex === 0).length,
        pressed: all.filter((d) => d.getAttribute("aria-pressed") === "true").length,
        path: location.pathname
      };
    });
    check("a card with at least two photos exists", dots !== null);
    if (dots) {
      check(
        "every visible photo dot is a 44px target and the strip fits the photo",
        dots.shown >= 2 && dots.minSize >= 44 && dots.fits,
        JSON.stringify(dots)
      );
      check("the element at a dot's centre is the dot", dots.hit, JSON.stringify(dots));
      check(
        "clicking the second dot shows the second photo and stays on the shop",
        dots.active === 1 && dots.path.endsWith("/shop.html"),
        JSON.stringify(dots)
      );
      check(
        "the dots are one tab stop with one pressed",
        dots.tabStops === 1 && dots.pressed === 1,
        JSON.stringify(dots)
      );
      await page.focus(`.card[data-id="${dots.id}"] .card-gallery-dot[tabindex="0"]`);
      await page.keyboard.press("ArrowLeft");
      await page
        .waitForFunction(
          (id) => {
            const card = document.querySelector(`.card[data-id="${id}"]`);
            if (!card) return false;
            const slides = Array.from(card.querySelectorAll(".card-gallery-slide"));
            return slides.findIndex((s) => s.classList.contains("active")) === 0;
          },
          { timeout: 1000 },
          dots.id
        )
        .catch(() => {});
      await waitFrames(page, 2);
      const arrow = await page.evaluate((id) => {
        const card = document.querySelector(`.card[data-id="${id}"]`);
        const all = Array.from(card.querySelectorAll(".card-gallery-dot"));
        const slides = Array.from(card.querySelectorAll(".card-gallery-slide"));
        return {
          active: slides.findIndex((s) => s.classList.contains("active")),
          focusIdx: all.indexOf(document.activeElement),
          tabStops: all.filter((d) => d.tabIndex === 0).length,
          mediaScroll: card.querySelector(".card-media").scrollTop
        };
      }, dots.id);
      check(
        "Left arrow on the dots goes back to the first photo and keeps focus on the strip",
        arrow.active === 0 && arrow.focusIdx === 0 && arrow.tabStops === 1,
        JSON.stringify(arrow)
      );
      check("...without scrolling the photo in its frame", arrow.mediaScroll === 0);
    }

    /* ---------------------------------------------------------- 5 */
    log(`\n5. The price on the card is the price charged [${vp.name}]`);
    const prices = await page.evaluate(() => {
      const money = (t) => {
        const m = /\$(\d+(?:\.\d+)?)/.exec(t);
        return m ? Number(m[1]) : null;
      };
      const cards = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"));
      const out = {
        withPicker: 0,
        agree: 0,
        from: [],
        mismatch: [],
        pricedLabels: 0,
        labelMismatch: [],
        volumeCards: 0,
        volumeOnce: 0,
        volumeBadges: document.querySelectorAll("#shopGrid .volume-badge").length,
        pickerOnUnbuyable: 0
      };
      cards.forEach((c) => {
        const id = c.getAttribute("data-id");
        const grp = c.querySelector(".variant-pill-group");
        const price = c.querySelector(".card-foot .price");
        const mentions = (c.textContent.match(/\d\+ for \$/g) || []).length;
        if (mentions > 0) {
          out.volumeCards++;
          if (mentions === 1) out.volumeOnce++;
        }
        if (!grp) return;
        if (!c.querySelector(".yl-add-item")) out.pickerOnUnbuyable++;
        out.withPicker++;
        if (!price) {
          out.mismatch.push(id + ": no price");
          return;
        }
        const base = Number(grp.getAttribute("data-base-price"));
        const radios = Array.from(grp.querySelectorAll('input[type="radio"]'));
        const opt = grp.querySelector('input[type="radio"]:checked') || radios[0];
        const charged = base + (Number(opt.getAttribute("data-delta")) || 0);
        const shown = money(price.textContent);
        if (/from/i.test(price.textContent)) out.from.push(id);
        if (shown !== null && Math.abs(shown - charged) < 0.005) out.agree++;
        else out.mismatch.push(id + ": shows " + price.textContent.trim() + ", charges " + charged);
        const deltas = radios.map((o) => Number(o.getAttribute("data-delta")) || 0);
        const differ = deltas.some((d) => d !== 0);
        radios.forEach((o, i) => {
          if (o.disabled) return;
          const pill = o.closest(".pdp-variant-option");
          const txt = pill ? pill.textContent : "";
          const labelPrice = money(txt);
          if (differ) {
            out.pricedLabels++;
            if (labelPrice === null || Math.abs(labelPrice - (base + deltas[i])) > 0.005) {
              out.labelMismatch.push(id + ": " + txt);
            }
          } else if (labelPrice !== null && !/\$/.test(o.value)) {
            out.labelMismatch.push(id + ": priced though all options cost the same: " + txt);
          }
        });
      });
      return out;
    });
    check("cards with an option picker exist", prices.withPicker > 3, `n=${prices.withPicker}`);
    check(
      "every card with a picker shows the selected option's price",
      prices.agree === prices.withPicker && prices.mismatch.length === 0,
      prices.mismatch.join("; ")
    );
    check('no card with a picker says "From"', prices.from.length === 0, prices.from.join(", "));
    check(
      "options that differ in price each carry their own price in the label",
      prices.pricedLabels >= 2 && prices.labelMismatch.length === 0,
      `priced=${prices.pricedLabels} ${prices.labelMismatch.join("; ")}`
    );
    check(
      "a card that cannot be bought has no picker",
      prices.pickerOnUnbuyable === 0,
      `n=${prices.pickerOnUnbuyable}`
    );
    check(
      "a multi-buy deal is stated once per card, with no second badge",
      prices.volumeCards > 0 &&
        prices.volumeOnce === prices.volumeCards &&
        prices.volumeBadges === 0,
      JSON.stringify({
        cards: prices.volumeCards,
        once: prices.volumeOnce,
        badges: prices.volumeBadges
      })
    );

    /* A product whose options differ in price, through to the cart. */
    const priced = await page.evaluate(() => {
      const card = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]")).find((c) => {
        const grp = c.querySelector(".variant-pill-group");
        return (
          grp &&
          c.querySelector(".yl-add-item") &&
          Array.from(grp.querySelectorAll('input[type="radio"]')).filter(
            (o) => !o.disabled && Number(o.getAttribute("data-delta"))
          ).length > 0
        );
      });
      if (!card) return null;
      const grp = card.querySelector(".variant-pill-group");
      const other = Array.from(grp.querySelectorAll('input[type="radio"]')).find(
        (o) => !o.disabled && Number(o.getAttribute("data-delta"))
      );
      return {
        id: card.getAttribute("data-id"),
        value: other.value,
        expect:
          Number(grp.getAttribute("data-base-price")) + Number(other.getAttribute("data-delta"))
      };
    });
    check("a product whose options differ in price is on sale", priced !== null);
    if (priced) {
      const cardSel = `#shopGrid > .card[data-id="${priced.id}"]`;
      const beforePrice = await page.evaluate(
        (s) => document.querySelector(s + " .card-foot .price")?.textContent.trim() || "",
        cardSel
      );
      await page.evaluate(
        (s) => document.querySelector(s).scrollIntoView({ block: "center", behavior: "instant" }),
        cardSel
      );
      await page.evaluate(
        (s, val) => {
          const r = Array.from(
            document.querySelectorAll(s + ' .variant-pill-group input[type="radio"]')
          ).find((el) => el.value === val);
          if (r) r.click();
        },
        cardSel,
        priced.value
      );
      await page
        .waitForFunction(
          (s, prev) =>
            (document.querySelector(s + " .card-foot .price")?.textContent.trim() || "") !== prev,
          { timeout: 1000 },
          cardSel,
          beforePrice
        )
        .catch(() => {});
      await waitFrames(page, 2);
      const shown = await page.evaluate((s) => {
        const m = /\$(\d+(?:\.\d+)?)/.exec(
          document.querySelector(s + " .card-foot .price").textContent
        );
        return m ? Number(m[1]) : null;
      }, cardSel);
      check(
        `picking "${priced.value}" on ${priced.id} changes the card's price to that option's`,
        shown !== null && Math.abs(shown - priced.expect) < 0.005,
        `shown=${shown} expected=${priced.expect}`
      );
      await page.waitForFunction(() => window.YLCart && typeof window.YLCart.items === "function", {
        timeout: 10000
      });
      await page.evaluate((s) => document.querySelector(s + " .yl-add-item").click(), cardSel);
      await page
        .waitForFunction(() => window.YLCart.items().length === 1, { timeout: 5000 })
        .catch(() => {});
      const line = await page.evaluate(() => {
        const items = window.YLCart.items();
        /* A cart line is its base price plus the chosen option's delta
           (cart.js unitPrice). */
        return items.length
          ? {
              price: Number(items[0].price) + (Number(items[0].variantDelta) || 0),
              n: items.length
            }
          : null;
      });
      check("Add to Cart put one line in the cart", line !== null && line.n === 1);
      if (line) {
        check(
          "the cart line costs what the card said",
          Math.abs(line.price - shown) < 0.005,
          `cart=${line.price} card=${shown}`
        );
      }
    }
  } finally {
    await page.browserContext().close();
  }
}

async function runSection678(browser, base, vp) {
  log(`\n6. Buyable first under every sort [${vp.name}]`);
  const page = await openPage(browser, base, vp, "/shop.html");
  try {
    const modes = await page.evaluate(() => {
      const sel = document.getElementById("sortSelect");
      return sel ? Array.from(sel.options).map((o) => o.value) : null;
    });
    check("the sort control offers at least three orders", !!modes && modes.length >= 3);
    for (const mode of modes || []) {
      const prevOrder = await readCardOrder(page);
      await page.select("#sortSelect", mode);
      await waitForCardOrderChange(page, prevOrder, 1000);
      const order = await page.evaluate(() => {
        const products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
        const soon = {};
        products.forEach((p) => {
          if (p.comingSoon) soon[p.id] = true;
        });
        const ids = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]")).map((c) =>
          c.getAttribute("data-id")
        );
        const flags = ids.map((id) => !!soon[id]);
        const firstSoon = flags.indexOf(true);
        const lastBuyable = flags.lastIndexOf(false);
        return {
          cards: ids.length,
          soon: flags.filter(Boolean).length,
          buyable: flags.filter((f) => !f).length,
          firstSoon: firstSoon,
          lastBuyable: lastBuyable
        };
      });
      check(
        `[${mode}] the grid holds both buyable and coming-soon products`,
        order.soon > 0 && order.buyable > 0,
        JSON.stringify(order)
      );
      check(
        `[${mode}] every buyable product comes before every coming-soon one`,
        order.soon > 0 && order.buyable > 0 && order.lastBuyable < order.firstSoon,
        JSON.stringify(order)
      );
    }
    const prevOrder = await readCardOrder(page);
    await page.select("#sortSelect", (modes && modes[0]) || "featured");
    await waitForCardOrderChange(page, prevOrder, 1000);

    const soonCards = await page.evaluate(() => {
      const products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      const soon = {};
      products.forEach((p) => {
        if (p.comingSoon) soon[p.id] = true;
      });
      const cards = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"));
      const h = (c) => Math.round(c.getBoundingClientRect().height);
      const soonList = cards.filter((c) => soon[c.getAttribute("data-id")]);
      const buyList = cards.filter(
        (c) => !soon[c.getAttribute("data-id")] && c.querySelector(".yl-add-item")
      );
      const notifyH = soonList.map((c) => {
        const b = c.querySelector(".yl-notify-toggle");
        return b && b.offsetParent !== null ? Math.round(b.getBoundingClientRect().height) : 0;
      });
      return {
        soon: soonList.length,
        buyable: buyList.length,
        maxSoon: Math.max(...soonList.map(h)),
        maxBuyable: Math.max(...buyList.map(h)),
        notifyH: notifyH,
        inert: soonList.filter((c) => c.querySelector("button[disabled]")).length,
        priced: soonList.filter((c) => {
          const p = c.querySelector(".price");
          return p && p.offsetParent !== null;
        }).length
      };
    });
    check(
      "coming-soon and buyable cards are both rendered",
      soonCards.soon > 0 && soonCards.buyable > 0,
      JSON.stringify(soonCards)
    );
    check(
      "no coming-soon card is taller than the tallest buyable card",
      soonCards.maxSoon <= soonCards.maxBuyable,
      `soon=${soonCards.maxSoon} buyable=${soonCards.maxBuyable}`
    );
    check(
      "every coming-soon card keeps its price and a 44px Notify Me button",
      soonCards.priced === soonCards.soon &&
        soonCards.notifyH.length === soonCards.soon &&
        soonCards.notifyH.every((n) => n >= 44),
      JSON.stringify(soonCards)
    );
    check(
      "...and no inert button repeating what the flag says",
      soonCards.inert === 0,
      `n=${soonCards.inert}`
    );

    /* ---------------------------------------------------------- 7 */
    log(`\n7. One flag per photo [${vp.name}]`);
    const flags = await page.evaluate(() => {
      const products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      const byId = {};
      products.forEach((p) => {
        byId[p.id] = p;
      });
      const expected = (p) => {
        if (p.comingSoon) return "Coming Soon";
        const opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
        const allGone = opts.length > 0 && opts.every((o) => o && o.soldOut);
        if ((typeof p.stock === "number" && p.stock <= 0) || allGone) return "Sold out";
        if (p.sale && p.sale.label) return p.sale.label;
        if (
          p.bestseller === true ||
          (Array.isArray(p.tags) && p.tags.indexOf("bestseller") !== -1)
        ) {
          return "Bestseller";
        }
        return "";
      };
      const cards = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"));
      const out = {
        cards: cards.length,
        many: 0,
        wrong: [],
        flagged: 0,
        kinds: {},
        barsOnPhoto: 0,
        clipped: 0
      };
      cards.forEach((c) => {
        const p = byId[c.getAttribute("data-id")];
        const found = Array.from(c.querySelectorAll(".card-flag"));
        if (found.length > 1) out.many++;
        const text = found.length ? found[0].textContent.trim() : "";
        if (text) {
          out.flagged++;
          out.kinds[text] = (out.kinds[text] || 0) + 1;
          const media = c.querySelector(".card-media").getBoundingClientRect();
          const f = found[0].getBoundingClientRect();
          const heart = c.querySelector(".wish-btn").getBoundingClientRect();
          if (
            f.left < media.left ||
            f.right > heart.left ||
            found[0].scrollWidth > found[0].clientWidth + 1
          )
            out.clipped++;
        }
        if (!p || text !== expected(p)) out.wrong.push(c.getAttribute("data-id") + "=" + text);
        out.barsOnPhoto += c.querySelectorAll(".card-media .stock-badge").length;
        out.barsOnPhoto += c.querySelectorAll(
          ".stock-badge.sale-badge, .stock-badge.coming-soon"
        ).length;
      });
      return out;
    });
    check("cards are rendered", flags.cards > 10, `cards=${flags.cards}`);
    check("no photo carries more than one flag", flags.many === 0, `n=${flags.many}`);
    check(
      "some cards are flagged (the catalogue has coming-soon products)",
      flags.flagged > 0 && (flags.kinds["Coming Soon"] || 0) > 0,
      JSON.stringify(flags.kinds)
    );
    check(
      "every card's flag is the one the priority picks: coming soon, sold out, sale, bestseller",
      flags.wrong.length === 0,
      flags.wrong.join(", ")
    );
    check(
      "a flag fits between the photo's edge and the heart, unclipped",
      flags.clipped === 0,
      `n=${flags.clipped}`
    );
    check(
      "the old stacked badge bars are gone from the card",
      flags.barsOnPhoto === 0,
      `n=${flags.barsOnPhoto}`
    );

    /* ---------------------------------------------------------- 8 */
    log(`\n8. Tap targets and tab stops [${vp.name}]`);
    const targets = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"));
      const shown = (el) =>
        el.offsetParent !== null && getComputedStyle(el).visibility !== "hidden";
      const out = { selects: [], adds: [], notifies: [], small: [], tabStops: [], seen: 0 };
      cards.forEach((c) => {
        const id = c.getAttribute("data-id");
        const size = (el) => {
          const r = el.getBoundingClientRect();
          return [Math.round(r.width), Math.round(r.height)];
        };
        Array.from(c.querySelectorAll(".variant-pill-group .pdp-variant-option"))
          .filter(shown)
          .forEach((el) => out.selects.push(size(el)));
        Array.from(c.querySelectorAll(".card-foot-row .btn:not(.yl-notify-toggle)"))
          .filter(shown)
          .forEach((el) => out.adds.push(size(el)));
        Array.from(c.querySelectorAll(".yl-notify-toggle"))
          .filter(shown)
          .forEach((el) => out.notifies.push(size(el)));
        Array.from(
          c.querySelectorAll(
            ".variant-pill-group .pdp-variant-option, .card-foot-row .btn, .card-gallery-dot, .wish-btn"
          )
        )
          .filter(shown)
          .forEach((el) => {
            out.seen++;
            const s = size(el);
            if (s[0] < 44 || s[1] < 44)
              out.small.push(id + " " + el.className.split(" ")[0] + " " + s.join("x"));
          });
        out.tabStops.push(
          Array.from(c.querySelectorAll("a[href], button, select, summary, [tabindex]")).filter(
            (el) => el.tabIndex >= 0 && !el.disabled && shown(el)
          ).length
        );
      });
      out.small = out.small.slice(0, 8);
      return out;
    });
    check(
      "option pickers, add buttons and Notify Me buttons are all present to measure",
      targets.selects.length > 3 && targets.adds.length > 3 && targets.notifies.length > 0,
      `selects=${targets.selects.length} adds=${targets.adds.length} notifies=${targets.notifies.length}`
    );
    check(
      "every picker, action button, photo dot and heart on a card is at least 44x44",
      targets.seen > 40 && targets.small.length === 0,
      targets.small.join("; ")
    );
    const maxStops = Math.max(...targets.tabStops);
    const limit = vp.isMobile ? 5 : 7;
    check(
      `no card takes more than ${limit} tab stops (it was up to 11)`,
      targets.tabStops.length > 10 && maxStops <= limit,
      `max=${maxStops}`
    );
  } finally {
    await page.browserContext().close();
  }
}

async function runSection10a(browser, base) {
  log(`\n10a. A filter put back before Apply moves nothing [${PHONE.name}]`);
  const page = await openPage(browser, base, PHONE, "/shop.html");
  try {
    const tapPill = (which) =>
      page.evaluate((want) => {
        const pills = Array.from(
          document.querySelectorAll("#shopFilterSheet .filter-pill[data-filter]")
        );
        const pill =
          want === "all"
            ? pills.find((b) => b.getAttribute("data-filter") === "all")
            : pills.find((b) => b.getAttribute("data-filter") !== "all");
        if (!pill) return null;
        pill.click();
        return pill.getAttribute("data-filter");
      }, which);
    const applyFrom = async (y, taps) => {
      await page.evaluate((top) => window.scrollTo({ top, behavior: "instant" }), y);
      await waitFrames(page, 2);
      const before = await page.evaluate(() => Math.round(window.scrollY));
      await page.evaluate(() => document.getElementById("shopFilterOpenBtn").click());
      await waitForSheetState(page, true, 4000);
      const tapped = [];
      for (const t of taps) {
        const beforeTap = await readGridSnapshot(page);
        tapped.push(await tapPill(t));
        await waitForGridUpdate(page, beforeTap, 1000);
      }
      await page.evaluate(() => document.getElementById("shopSheetApplyBtn").click());
      await waitForSheetState(page, false);
      const after = await page.evaluate(() => ({
        y: Math.round(window.scrollY),
        sheetOpen: document.getElementById("shopFilterSheet").open
      }));
      return { before, after, tapped };
    };
    const same = await applyFrom(2500, ["one", "all"]);
    check(
      "the sheet has category pills to tap, and Apply closes it",
      same.tapped.length === 2 && same.tapped.every(Boolean) && !same.after.sheetOpen,
      JSON.stringify(same)
    );
    check(
      `a category chosen and then put back to All leaves the page where it was (${same.before} -> ${same.after.y})`,
      same.before > 2000 && Math.abs(same.after.y - same.before) <= 2,
      JSON.stringify(same)
    );
    const changed = await applyFrom(same.after.y, ["one"]);
    check(
      `control: a category that IS applied brings the results up (${changed.before} -> ${changed.after.y})`,
      changed.after.y < changed.before - 500,
      JSON.stringify(changed)
    );
  } finally {
    await page.browserContext().close();
  }
}

async function runSection10b(browser, base) {
  log(`\n10b. Saved For Later shows the price its button adds [${SMALL_PHONE.name}]`);
  const page = await openPage(browser, base, SMALL_PHONE, "/shop.html");
  try {
    /* A product whose cheapest option is not the one Add to Cart adds. */
    const subject = await page.evaluate(() => {
      const products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      for (const p of products) {
        const opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
        const cheaper = opts.some((o) => Number(o.priceDelta) < 0);
        const card = document.querySelector(`#shopGrid > .card[data-id="${p.id}"]`);
        if (!cheaper || p.comingSoon || !card || !card.querySelector(".yl-add-item")) continue;
        const price = card.querySelector(".price");
        return { id: p.id, cardPrice: price ? price.textContent.trim() : null };
      }
      return null;
    });
    check(
      "the catalogue has a product with a cheaper option than the one its card adds",
      !!subject && !!subject.cardPrice,
      JSON.stringify(subject)
    );
    if (subject) {
      await page.evaluate((id) => {
        document.querySelector(`#shopGrid > .card[data-id="${id}"] .wish-btn`).click();
      }, subject.id);
      await page
        .waitForFunction(
          () => {
            const count = document.getElementById("wishCount");
            return !!count && Number(count.textContent.trim()) > 0;
          },
          { timeout: 1000 }
        )
        .catch(() => {});
      await page.evaluate(() => document.getElementById("wishToggle").click());
      await page.waitForSelector("#wishBody .wish-item", { timeout: 1000 }).catch(() => {});
      await waitFrames(page, 2);
      const row = await page.evaluate(() => {
        const item = document.querySelector("#wishBody .wish-item");
        if (!item) return null;
        const price = item.querySelector(".price");
        const add = item.querySelector(".yl-add-item");
        return { price: price ? price.textContent.trim() : null, hasAdd: !!add };
      });
      check(
        "the saved item is listed with a price and an Add to Cart",
        !!row && !!row.price && row.hasAdd,
        JSON.stringify(row)
      );
      if (row && row.hasAdd) {
        await page.evaluate(() =>
          document.querySelector("#wishBody .wish-item .yl-add-item").click()
        );
        await page
          .waitForFunction(
            () => {
              try {
                const cart = JSON.parse(localStorage.getItem("yl-cart-v1") || "null");
                return !!(cart && cart.items && cart.items.length > 0);
              } catch {
                return false;
              }
            },
            { timeout: 1000 }
          )
          .catch(() => {});
        await waitFrames(page, 2);
        const line = await page.evaluate(() => {
          try {
            const cart = JSON.parse(localStorage.getItem("yl-cart-v1") || "null");
            const it = cart && cart.items && cart.items[0];
            return it ? (Number(it.price) || 0) + (Number(it.variantDelta) || 0) : null;
          } catch {
            return null;
          }
        });
        const shown = parseFloat(String(row.price).replace(/[^0-9.]/g, ""));
        check(
          `its price (${row.price}) is the card's (${subject.cardPrice}) and what the cart line costs ($${line})`,
          line !== null &&
            !/from/i.test(row.price) &&
            row.price === subject.cardPrice &&
            Math.abs(shown - line) < 0.005,
          JSON.stringify({ row, subject, line })
        );
      }
    }
  } finally {
    await page.browserContext().close();
  }
}

async function runSection10c(browser, base, vp, lang, route) {
  const pagePath = lang === "es" ? `${route.path}?lang=es` : route.path;
  log(`\n10c. Card flags & tag pills fit cleanly [${vp.name}, ${lang}, ${route.path}]`);
  const page = await openPage(browser, base, vp, pagePath);
  try {
    if (lang === "es") {
      await page.waitForFunction(
        () =>
          document.documentElement.getAttribute("data-yl-lang") === "es" ||
          document.documentElement.lang === "es",
        { timeout: 10000 }
      );
      await waitFontsReady(page, 5000, route.gridSelector);
    }
    const metrics = await page.evaluate((selector) => {
      const cards = Array.from(document.querySelectorAll(selector));
      const flags = [];
      const pills = [];
      for (const card of cards) {
        const id = card.getAttribute("data-id");
        const flag = card.querySelector(".card-flag");
        const heart = card.querySelector(".wish-btn");
        if (flag) {
          const f = flag.getBoundingClientRect();
          const h = heart ? heart.getBoundingClientRect() : null;
          const heartLeft = h ? h.left + h.width / 2 - 22 : Infinity;
          const text = flag.textContent.replace(/\s+/g, " ").trim();
          const range = document.createRange();
          range.selectNodeContents(flag);
          const tops = Array.from(range.getClientRects())
            .filter((r) => r.width > 0 && r.height > 0)
            .map((r) => r.top)
            .sort((a, b) => a - b);
          const distinctLines = [];
          for (const top of tops) {
            if (distinctLines.length === 0 || top - distinctLines[distinctLines.length - 1] > 2) {
              distinctLines.push(top);
            }
          }
          flags.push({
            id,
            text,
            singleWord: text.length > 0 && !/\s/.test(text),
            lines: distinctLines.length,
            clippedX: flag.scrollWidth > flag.clientWidth + 1,
            clippedY: flag.scrollHeight > flag.clientHeight + 1,
            underHeart: !!h && f.right > heartLeft && f.bottom > h.top
          });
        }
        for (const pill of card.querySelectorAll(".tag-pill")) {
          if (pill.offsetWidth === 0 || pill.offsetHeight === 0) continue;
          pills.push({
            id,
            text: pill.textContent.replace(/\s+/g, " ").trim(),
            overflowX: pill.scrollWidth > pill.clientWidth + 1,
            scrollWidth: pill.scrollWidth,
            clientWidth: pill.clientWidth
          });
        }
      }
      return { flags, pills };
    }, route.gridSelector);

    const cut = metrics.flags.filter((f) => f.clippedX || f.clippedY);
    const singleWordFlags = metrics.flags.filter((f) => f.singleWord);
    const splitSingleWord = singleWordFlags.filter((f) => f.lines > 1);
    const overlappingHeart = metrics.flags.filter((f) => f.underHeart);
    const overflowingPills = metrics.pills.filter((p) => p.overflowX);
    const expectSingleWord = route.path === "/shop.html";

    check(
      `none of the ${metrics.flags.length} flags is cut off [${vp.name}, ${lang}, ${route.path}]`,
      metrics.flags.length >= route.minFlags && cut.length === 0,
      JSON.stringify(cut.slice(0, 4))
    );
    check(
      `single-word flags (${singleWordFlags.length}) stay on one line [${vp.name}, ${lang}, ${route.path}]`,
      metrics.flags.length >= route.minFlags &&
        (!expectSingleWord || singleWordFlags.length >= 1) &&
        splitSingleWord.length === 0,
      JSON.stringify({
        singleWordCount: singleWordFlags.length,
        split: splitSingleWord.slice(0, 4)
      })
    );
    check(
      `no flag runs under the heart's 44px target [${vp.name}, ${lang}, ${route.path}]`,
      metrics.flags.length >= route.minFlags && overlappingHeart.length === 0,
      JSON.stringify(overlappingHeart.slice(0, 4))
    );
    check(
      `none of the ${metrics.pills.length} visible tag pills overflows horizontally [${vp.name}, ${lang}, ${route.path}]`,
      metrics.pills.length >= route.minPills && overflowingPills.length === 0,
      JSON.stringify(overflowingPills.slice(0, 4))
    );
  } finally {
    await page.browserContext().close();
  }
}

async function runSection10dSheetFooter(browser, base, vp, lang) {
  log(`\n10d. Filter sheet footer buttons fit without clipping [${vp.name}, ${lang}]`);
  const pagePath = lang === "es" ? "/shop.html?lang=es" : "/shop.html";
  const sheetPage = await openPage(browser, base, vp, pagePath);
  try {
    if (lang === "es") {
      await sheetPage.waitForFunction(
        () =>
          document.documentElement.getAttribute("data-yl-lang") === "es" ||
          document.documentElement.lang === "es",
        { timeout: 10000 }
      );
      await waitFontsReady(sheetPage, 5000, "#shopGrid");
    }
    const openBtn = await sheetPage.$("#shopFilterOpenBtn");
    check(`Filter button exists [${vp.name}, ${lang}]`, openBtn !== null);
    if (openBtn) {
      await openBtn.click();
      await waitForSheetState(sheetPage, true);
      const footerMetrics = await sheetPage.evaluate(() => {
        const clear = document.getElementById("shopSheetClearBtn");
        const applyBtn = document.getElementById("shopSheetApplyBtn");
        const count = document.getElementById("shopSheetApplyCount");
        if (!clear || !applyBtn || !count) return null;
        const cr = clear.getBoundingClientRect();
        const ar = applyBtn.getBoundingClientRect();
        return {
          clearText: clear.textContent.replace(/\s+/g, " ").trim(),
          applyText: applyBtn.textContent.replace(/\s+/g, " ").trim(),
          countText: count.textContent.trim(),
          clearVisible: clear.offsetParent !== null,
          applyVisible: applyBtn.offsetParent !== null,
          clearHeight: Math.round(cr.height),
          clearScrollWidth: clear.scrollWidth,
          clearClientWidth: clear.clientWidth,
          applyHeight: Math.round(ar.height),
          applyScrollWidth: applyBtn.scrollWidth,
          applyClientWidth: applyBtn.clientWidth
        };
      });
      check(
        `sheet footer buttons render [${vp.name}, ${lang}]`,
        footerMetrics !== null &&
          footerMetrics.clearVisible &&
          footerMetrics.applyVisible &&
          footerMetrics.countText.length > 0,
        JSON.stringify(footerMetrics)
      );
      if (footerMetrics) {
        check(
          `#shopSheetClearBtn does not clip and is >= 44px [${vp.name}, ${lang}]`,
          footerMetrics.clearScrollWidth <= footerMetrics.clearClientWidth &&
            footerMetrics.clearHeight >= 44,
          JSON.stringify(footerMetrics)
        );
        check(
          `#shopSheetApplyBtn does not clip and is >= 44px [${vp.name}, ${lang}]`,
          footerMetrics.applyScrollWidth <= footerMetrics.applyClientWidth &&
            footerMetrics.applyHeight >= 44,
          JSON.stringify(footerMetrics)
        );
      }
      await shot(sheetPage, `grid-sheet-footer-${vp.width}-${lang}`);
    }
  } finally {
    await sheetPage.browserContext().close();
  }
}

async function runSection10dIntroAndResize(browser, base) {
  log(`\n10d. Desktop intro wraps without clipping and filter drawer title tracks viewport`);
  const WIDE = { name: "desktop 1440x900", width: 1440, height: 900 };
  const page = await openPage(browser, base, WIDE, "/shop.html");
  try {
    const desktopIntro = await page.evaluate(() => {
      const lede = document.getElementById("shopLede");
      const more = document.getElementById("shopLedeMoreBtn");
      const title = document.getElementById("shopFilterSheetTitle");
      if (!lede || !more || !title) return null;
      return {
        textLen: lede.textContent.trim().length,
        scrollW: lede.scrollWidth,
        clientW: lede.clientWidth,
        scrollH: lede.scrollHeight,
        clientH: lede.clientHeight,
        moreShown: more.offsetParent !== null,
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        sheetTitle: title.textContent.trim()
      };
    });
    check("desktop #shopLede, #shopLedeMoreBtn, and #shopFilterSheetTitle exist", !!desktopIntro);
    if (desktopIntro) {
      check(
        "desktop #shopLede wraps cleanly with no horizontal or vertical clipping",
        desktopIntro.textLen > 80 &&
          desktopIntro.clientW > 0 &&
          desktopIntro.scrollW <= desktopIntro.clientW + 1 &&
          desktopIntro.scrollH <= desktopIntro.clientH + 1 &&
          !desktopIntro.pageOverflow,
        JSON.stringify(desktopIntro)
      );
      check(
        "desktop keeps #shopLedeMoreBtn hidden",
        !desktopIntro.moreShown,
        JSON.stringify(desktopIntro)
      );
      check(
        "desktop #shopFilterSheetTitle reads Filter",
        desktopIntro.sheetTitle === "Filter",
        JSON.stringify(desktopIntro)
      );
    }

    await page.setViewport({
      width: PHONE.width,
      height: PHONE.height,
      deviceScaleFactor: 1
    });
    await page
      .waitForFunction(
        () =>
          document.getElementById("shopFilterSheetTitle")?.textContent.trim() === "Filter & sort",
        { timeout: 1000 }
      )
      .catch(() => {});
    const resizedPhoneTitle = await page.evaluate(() => {
      const title = document.getElementById("shopFilterSheetTitle");
      return title ? title.textContent.trim() : null;
    });
    check(
      "resizing to phone width updates #shopFilterSheetTitle to Filter & sort",
      resizedPhoneTitle === "Filter & sort",
      `title=${JSON.stringify(resizedPhoneTitle)}`
    );

    await page.setViewport({
      width: DESKTOP.width,
      height: DESKTOP.height,
      deviceScaleFactor: 1
    });
    await page
      .waitForFunction(
        () => document.getElementById("shopFilterSheetTitle")?.textContent.trim() === "Filter",
        { timeout: 1000 }
      )
      .catch(() => {});
    const resizedDesktopTitle = await page.evaluate(() => {
      const title = document.getElementById("shopFilterSheetTitle");
      return title ? title.textContent.trim() : null;
    });
    check(
      "resizing back to desktop width restores #shopFilterSheetTitle to Filter",
      resizedDesktopTitle === "Filter",
      `title=${JSON.stringify(resizedDesktopTitle)}`
    );
  } finally {
    await page.browserContext().close();
  }

  const phonePage = await openPage(browser, base, PHONE, "/shop.html");
  try {
    const phoneSheetTitle = await phonePage.evaluate(() => {
      const title = document.getElementById("shopFilterSheetTitle");
      return title ? title.textContent.trim() : null;
    });
    check(
      "fresh phone load sets #shopFilterSheetTitle to Filter & sort",
      phoneSheetTitle === "Filter & sort",
      `title=${JSON.stringify(phoneSheetTitle)}`
    );
  } finally {
    await phonePage.browserContext().close();
  }
}

async function runSection11(browser, base) {
  log(
    `\n11. Price-range filter pills, variant matching, gift sets, chips, and URL sync [${DESKTOP.name}]`
  );
  let initialTotalCards;
  const page = await openPage(browser, base, DESKTOP, "/shop.html");
  try {
    /* Open the filter drawer and verify the five price pills exist with All Prices active. */
    await page.click("#shopFilterOpenBtn");
    await waitForSheetState(page, true);
    const initialPriceUi = await page.evaluate(() => {
      const sheet = document.getElementById("shopFilterSheet");
      const row = document.getElementById("priceFilterRow");
      const pills = row ? Array.from(row.querySelectorAll(".concern-pill[data-price]")) : [];
      return {
        sheetOpen: !!(sheet && sheet.open),
        values: pills.map((b) => b.getAttribute("data-price")),
        pressed: pills
          .filter((b) => b.getAttribute("aria-pressed") === "true")
          .map((b) => b.getAttribute("data-price")),
        totalCards: document.querySelectorAll("#shopGrid > .card[data-id]").length
      };
    });
    initialTotalCards = initialPriceUi.totalCards;
    check(
      "filter drawer renders all five price-range pills with All Prices active",
      initialPriceUi.sheetOpen &&
        JSON.stringify(initialPriceUi.values) ===
          JSON.stringify(["all", "under-15", "15-25", "25-40", "40-plus"]) &&
        JSON.stringify(initialPriceUi.pressed) === JSON.stringify(["all"]) &&
        initialPriceUi.totalCards >= 10,
      JSON.stringify(initialPriceUi)
    );

    /* Under $15: matches frankincense-salve ($14 1oz option) and gift card ($10 preset),
       shows removable chip, syncs ?price=under-15, and hides empty gift sets section. */
    let snap = await readGridSnapshot(page);
    await page.click('#priceFilterRow [data-price="under-15"]');
    await waitForGridUpdate(page, snap, 1000);
    const under15 = await page.evaluate(() => {
      const ids = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]")).map((c) =>
        c.getAttribute("data-id")
      );
      const chip = document.querySelector('#shopActiveFiltersList .shop-chip[data-chip="price"]');
      const bundlesSec = document.querySelector(".bundles-section");
      const bundlesHidden =
        !bundlesSec ||
        bundlesSec.style.display === "none" ||
        getComputedStyle(bundlesSec).display === "none";
      return {
        ids,
        chipText: chip ? chip.textContent.replace("×", "").trim() : null,
        search: window.location.search,
        bundlesHidden
      };
    });
    check(
      "Under $15 matches multi-price variants ($14 salve & $10 gift card), renders chip, syncs URL, and hides empty bundles",
      under15.ids.includes("frankincense-salve") &&
        under15.ids.includes("yallternative-gift-card") &&
        under15.ids.length < initialPriceUi.totalCards &&
        under15.chipText === "Under $15" &&
        new URLSearchParams(under15.search).get("price") === "under-15" &&
        under15.bundlesHidden,
      JSON.stringify(under15)
    );

    /* $15-$25: still matches frankincense-salve ($20 2oz option), excludes gift card ($10 / $25+),
       and shows matching gift sets ($23). */
    snap = await readGridSnapshot(page);
    await page.click('#priceFilterRow [data-price="15-25"]');
    await waitForGridUpdate(page, snap, 1000);
    const midPrice = await page.evaluate(() => {
      const ids = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]")).map((c) =>
        c.getAttribute("data-id")
      );
      const bundleCards = document.querySelectorAll("#bundlesList .bundle-card").length;
      const bundlesSec = document.querySelector(".bundles-section");
      const bundlesVisible = !!bundlesSec && getComputedStyle(bundlesSec).display !== "none";
      return { ids, bundleCards, bundlesVisible, search: window.location.search };
    });
    check(
      "$15-$25 matches $20 salve variant, excludes gift card, and shows matching gift sets",
      midPrice.ids.includes("frankincense-salve") &&
        !midPrice.ids.includes("yallternative-gift-card") &&
        midPrice.bundlesVisible &&
        midPrice.bundleCards >= 1 &&
        new URLSearchParams(midPrice.search).get("price") === "15-25",
      JSON.stringify(midPrice)
    );

    /* $40+ with Gift Sets category: filters gift sets in the main grid by bundle price >= $40. */
    snap = await readGridSnapshot(page);
    await page.click('#priceFilterRow [data-price="40-plus"]');
    await waitForGridUpdate(page, snap, 1000);
    const fortyPlusProducts = await page.evaluate(() => ({
      ids: Array.from(document.querySelectorAll("#shopGrid > .card[data-id]")).map((c) =>
        c.getAttribute("data-id")
      ),
      bundleCards: document.querySelectorAll("#bundlesList .bundle-card").length
    }));
    check(
      "$40+ matches gift card ($50-$500 presets) and $40+ gift sets",
      fortyPlusProducts.ids.includes("yallternative-gift-card") &&
        fortyPlusProducts.bundleCards >= 1,
      JSON.stringify(fortyPlusProducts)
    );

    /* Close sheet and switch to Gift Sets category while $40+ is active. */
    await page.click("#shopSheetApplyBtn");
    await waitForSheetState(page, false);
    snap = await readGridSnapshot(page);
    await page.click('#filterRow .filter-pill[data-filter="gift-sets"]');
    await waitForGridUpdate(page, snap, 1000);
    const giftSets40Plus = await page.evaluate(() => {
      const cards = Array.from(document.querySelectorAll("#shopGrid .bundle-card"));
      return {
        count: cards.length,
        prices: cards.map((c) => {
          const btn = c.querySelector("[data-item-price]");
          return btn ? Number(btn.getAttribute("data-item-price")) : null;
        })
      };
    });
    check(
      "Gift Sets category with $40+ shows only bundles priced >= $40",
      giftSets40Plus.count >= 1 &&
        giftSets40Plus.prices.every((p) => typeof p === "number" && p >= 40),
      JSON.stringify(giftSets40Plus)
    );

    /* Zero-match combination (Salves + $40+): clicking dimmed Salves is ignored, while
       deep-linking ?category=salves&price=40-plus still renders #resetFiltersBtn and hides bundles. */
    const salvesBlocked = await page.evaluate(() => {
      const btn = document.querySelector('#filterRow .filter-pill[data-filter="salves"]');
      return btn ? btn.getAttribute("aria-disabled") : null;
    });
    await page.goto(base + "/shop.html?category=salves&price=40-plus", {
      waitUntil: "networkidle2",
      timeout: 45000
    });
    await waitFrames(page, 2);
    const zeroMatch = await page.evaluate(() => {
      const resetBtn = document.getElementById("resetFiltersBtn");
      const bundlesSec = document.querySelector(".bundles-section");
      return {
        cards: document.querySelectorAll("#shopGrid > .card[data-id]").length,
        hasResetBtn: !!resetBtn,
        bundlesHidden: !bundlesSec || getComputedStyle(bundlesSec).display === "none"
      };
    });
    check(
      "zero-match combination (Salves + $40+) dims pill and deep-link shows #resetFiltersBtn and hides bundles section",
      salvesBlocked === "true" &&
        zeroMatch.cards === 0 &&
        zeroMatch.hasResetBtn &&
        zeroMatch.bundlesHidden,
      JSON.stringify({ salvesBlocked, zeroMatch })
    );

    /* Removing the price chip resets price to all and drops ?price= from URL. */
    snap = await readGridSnapshot(page);
    await page.click('#shopActiveFiltersList .shop-chip[data-chip="price"]');
    await waitForGridUpdate(page, snap, 1000);
    const afterChipRemove = await page.evaluate(() => ({
      cards: document.querySelectorAll("#shopGrid > .card[data-id]").length,
      hasPriceChip: !!document.querySelector(
        '#shopActiveFiltersList .shop-chip[data-chip="price"]'
      ),
      priceParam: new URLSearchParams(window.location.search).get("price"),
      allPressed:
        document
          .querySelector('#priceFilterRow [data-price="all"]')
          ?.getAttribute("aria-pressed") === "true"
    }));
    check(
      "removing the price chip resets price filter, clears ?price=, and restores Salves results",
      afterChipRemove.cards >= 1 &&
        !afterChipRemove.hasPriceChip &&
        afterChipRemove.priceParam === null &&
        afterChipRemove.allPressed,
      JSON.stringify(afterChipRemove)
    );

    /* Re-select a price pill and click Clear all to reset everything. */
    await page.click("#shopFilterOpenBtn");
    await waitForSheetState(page, true);
    snap = await readGridSnapshot(page);
    await page.click('#priceFilterRow [data-price="25-40"]');
    await waitForGridUpdate(page, snap, 1000);
    snap = await readGridSnapshot(page);
    await page.click("#shopSheetClearBtn");
    await waitForGridUpdate(page, snap, 1000);
    const afterClearAll = await page.evaluate(() => ({
      cards: document.querySelectorAll("#shopGrid > .card[data-id]").length,
      priceParam: new URLSearchParams(window.location.search).get("price"),
      allPressed:
        document
          .querySelector('#priceFilterRow [data-price="all"]')
          ?.getAttribute("aria-pressed") === "true"
    }));
    check(
      "Clear all resets price pill back to All Prices and restores full catalog",
      afterClearAll.cards === initialPriceUi.totalCards &&
        afterClearAll.priceParam === null &&
        afterClearAll.allPressed,
      JSON.stringify(afterClearAll)
    );
  } finally {
    await page.browserContext().close();
  }

  /* URL reload persistence with valid ?price=25-40 and fallback with invalid ?price=bogus. */
  const urlPage = await openPage(browser, base, DESKTOP, "/shop.html?price=25-40");
  try {
    const hydrated = await urlPage.evaluate(() => ({
      pressed:
        document
          .querySelector('#priceFilterRow [data-price="25-40"]')
          ?.getAttribute("aria-pressed") === "true",
      chipText: document
        .querySelector('#shopActiveFiltersList .shop-chip[data-chip="price"]')
        ?.textContent.replace("×", "")
        .trim(),
      cards: document.querySelectorAll("#shopGrid > .card[data-id]").length,
      hasGiftCard: !!document.querySelector('#shopGrid > .card[data-id="yallternative-gift-card"]')
    }));
    check(
      "loading /shop.html?price=25-40 hydrates the $25-$40 pill, chip, and filtered products",
      hydrated.pressed &&
        hydrated.chipText === "$25-$40" &&
        hydrated.cards >= 1 &&
        hydrated.cards < initialTotalCards &&
        hydrated.hasGiftCard,
      JSON.stringify(hydrated)
    );
  } finally {
    await urlPage.browserContext().close();
  }

  const invalidPage = await openPage(browser, base, DESKTOP, "/shop.html?price=not-a-band");
  try {
    const invalidHydrated = await invalidPage.evaluate(() => ({
      allPressed:
        document
          .querySelector('#priceFilterRow [data-price="all"]')
          ?.getAttribute("aria-pressed") === "true",
      hasPriceChip: !!document.querySelector(
        '#shopActiveFiltersList .shop-chip[data-chip="price"]'
      ),
      cards: document.querySelectorAll("#shopGrid > .card[data-id]").length,
      priceParam: new URLSearchParams(window.location.search).get("price")
    }));
    check(
      "invalid ?price= query falls back cleanly to All Prices",
      invalidHydrated.allPressed &&
        !invalidHydrated.hasPriceChip &&
        invalidHydrated.cards === initialTotalCards,
      JSON.stringify(invalidHydrated)
    );
  } finally {
    await invalidPage.browserContext().close();
  }
}

/* ============================================================ 12 */
/* Shop search suggestions popover (Recent + Popular chips), keyboard
   navigation, zero-results recovery chips & fallback links, and medical
   query redaction on both desktop and mobile viewports. */
async function runSection12(browser, base, vp) {
  log(`\n12. Shop search suggestions popover & zero-results recovery [${vp.name}]`);
  const page = await openPage(browser, base, vp, "/shop.html");
  try {
    await page.evaluate(() => {
      localStorage.setItem("yl-recent-searches", JSON.stringify(["lavender soak", "sleep salve"]));
    });

    await page.focus("#shopSearch");
    await page.waitForFunction(
      () => {
        const pop = document.getElementById("shopSearchPopover");
        return !!pop && !pop.hidden && pop.querySelectorAll(".search-chip").length >= 2;
      },
      { timeout: 3000 }
    );

    const openState = await page.evaluate(() => {
      const input = document.getElementById("shopSearch");
      const pop = document.getElementById("shopSearchPopover");
      const controls = document.getElementById("shopControls");
      const popRect = pop.getBoundingClientRect();
      const recentChips = Array.from(pop.querySelectorAll(".shop-search-recent-chip")).map((el) =>
        el.textContent.trim()
      );
      const popularChips = Array.from(
        pop.querySelectorAll(".search-chip:not(.shop-search-recent-chip)")
      ).map((el) => el.getAttribute("data-search-query") || "");
      return {
        role: input.getAttribute("role"),
        expanded: input.getAttribute("aria-expanded"),
        controlsAttr: input.getAttribute("aria-controls"),
        recentChips,
        popularCount: popularChips.length,
        hasClearBtn: !!pop.querySelector(".search-recent-clear"),
        fitsViewport: popRect.left >= 0 && popRect.right <= window.innerWidth + 1,
        controlsTop: Math.round(controls.getBoundingClientRect().top)
      };
    });
    check(
      "focusing empty #shopSearch opens combobox popover with recent + popular chips inside viewport",
      openState.role === "combobox" &&
        openState.expanded === "true" &&
        openState.controlsAttr === "shopSearchPopover" &&
        openState.recentChips.includes("lavender soak") &&
        openState.popularCount >= 4 &&
        openState.hasClearBtn &&
        openState.fitsViewport,
      JSON.stringify(openState)
    );

    /* Keyboard navigation: ArrowDown highlights chips, Escape closes & keeps focus on #shopSearch. */
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    const kbState = await page.evaluate(() => {
      const input = document.getElementById("shopSearch");
      const active = document.querySelector("#shopSearchPopover .search-chip.is-active");
      return {
        activeId: active ? active.id : "",
        activeDesc: input.getAttribute("aria-activedescendant") || ""
      };
    });
    check(
      "ArrowDown highlights popover chips and updates aria-activedescendant",
      kbState.activeId === "shop-search-opt-1" && kbState.activeDesc === kbState.activeId,
      JSON.stringify(kbState)
    );

    await page.keyboard.press("Escape");
    const afterEsc = await page.evaluate(() => ({
      hidden: document.getElementById("shopSearchPopover").hidden,
      expanded: document.getElementById("shopSearch").getAttribute("aria-expanded"),
      focusedId: document.activeElement ? document.activeElement.id : ""
    }));
    check(
      "Escape closes popover and returns focus to #shopSearch",
      afterEsc.hidden && afterEsc.expanded === "false" && afterEsc.focusedId === "shopSearch",
      JSON.stringify(afterEsc)
    );

    /* ArrowDown on empty focused input re-opens and Enter selects highlighted chip. */
    let snap = await readGridSnapshot(page);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await waitForGridUpdate(page, snap, 1500);
    const afterEnterChip = await page.evaluate(() => ({
      value: document.getElementById("shopSearch").value,
      hidden: document.getElementById("shopSearchPopover").hidden,
      modalOpen: !!document.getElementById("global-search-modal")?.hasAttribute("open"),
      cards: document.querySelectorAll("#shopGrid > .card[data-id]").length
    }));
    check(
      "keyboard Enter selects chip, filters #shopGrid, closes popover, and does not open global modal",
      afterEnterChip.value.trim().length > 0 &&
        afterEnterChip.hidden &&
        !afterEnterChip.modalOpen &&
        afterEnterChip.cards > 0,
      JSON.stringify(afterEnterChip)
    );

    /* Clear input -> click Clear recent searches -> recent group disappears. */
    await clearSearch(page);
    await page.focus("#shopSearch");
    await page.waitForFunction(() => !document.getElementById("shopSearchPopover").hidden, {
      timeout: 2000
    });
    await page.click("#shopSearchPopover .search-recent-clear");
    const afterClearRecent = await page.evaluate(() => ({
      recentChips: document.querySelectorAll("#shopSearchPopover .shop-search-recent-chip").length,
      stored: localStorage.getItem("yl-recent-searches")
    }));
    check(
      "Clear button removes recent searches from popover and localStorage",
      afterClearRecent.recentChips === 0 && afterClearRecent.stored === null,
      JSON.stringify(afterClearRecent)
    );

    /* Click outside dismisses popover. */
    await page.click("h1");
    const afterOutside = await page.evaluate(
      () => document.getElementById("shopSearchPopover").hidden
    );
    check("clicking outside #shopSearchForm dismisses popover", afterOutside);

    /* Zero-results non-medical search renders recovery chips, #resetFiltersBtn, and fallback links. */
    snap = await readGridSnapshot(page);
    await typeSearch(page, "zzzznotaproduct999");
    await waitForGridUpdate(page, snap, 1500);
    await page.waitForFunction(
      () => document.querySelectorAll("#shopGrid .yl-no-results .search-chip").length >= 4,
      { timeout: 3000 }
    );
    const noResultsState = await page.evaluate(() => {
      const panel = document.querySelector("#shopGrid .yl-no-results");
      return {
        hasPanel: !!panel,
        hasReset: !!panel?.querySelector("#resetFiltersBtn"),
        chipCount: panel ? panel.querySelectorAll(".search-chip").length : 0,
        hasQuizLink: !!panel?.querySelector('a[href="#apothecary-quiz-section"]'),
        hasContactLink: !!panel?.querySelector('a[href="/contact.html"]'),
        text: panel ? panel.textContent : ""
      };
    });
    check(
      "zero-results non-medical search renders recovery chips, #resetFiltersBtn, and quiz/contact links",
      noResultsState.hasPanel &&
        noResultsState.hasReset &&
        noResultsState.chipCount >= 4 &&
        noResultsState.hasQuizLink &&
        noResultsState.hasContactLink &&
        !/\b(we|our|my|i)\b/i.test(noResultsState.text),
      JSON.stringify(noResultsState)
    );

    /* Clicking a recovery chip filters grid immediately and records recent search. */
    snap = await readGridSnapshot(page);
    await page.click('#shopGrid .yl-no-results .search-chip[data-search-query="soak"]');
    await waitForGridUpdate(page, snap, 1500);
    const afterRecoveryChip = await page.evaluate(() => ({
      value: document.getElementById("shopSearch").value,
      cards: document.querySelectorAll("#shopGrid > .card[data-id]").length,
      recent: JSON.parse(localStorage.getItem("yl-recent-searches") || "[]")
    }));
    check(
      "clicking recovery chip filters grid immediately and records non-medical search",
      afterRecoveryChip.value === "soak" &&
        afterRecoveryChip.cards > 0 &&
        afterRecoveryChip.recent.includes("soak"),
      JSON.stringify(afterRecoveryChip)
    );

    /* Medical query never echoes term in .yl-no-results / #shopCount and never saves to yl-recent-searches. */
    await clearSearch(page);
    snap = await readGridSnapshot(page);
    await typeSearch(page, "psoriasis");
    await page.keyboard.press("Enter");
    await waitForGridUpdate(page, snap, 1500);
    const medState = await page.evaluate(() => ({
      hasNoResults: !!document.querySelector("#shopGrid .yl-no-results"),
      countText: document.getElementById("shopCount").textContent.toLowerCase(),
      recent: JSON.parse(localStorage.getItem("yl-recent-searches") || "[]")
    }));
    check(
      "medical query never saves to yl-recent-searches and never echoes term in .yl-no-results or #shopCount",
      !medState.hasNoResults &&
        !medState.countText.includes("psoriasis") &&
        !medState.recent.some((r) => r.toLowerCase().includes("psoriasis")),
      JSON.stringify(medState)
    );
  } finally {
    await page.browserContext().close();
  }
}

async function runSection13(browser, base) {
  log(
    `\n13. Scent intensity filter pills, card badges, URL sync, and phone sheet [${DESKTOP.name} & ${PHONE.name}]`
  );
  const page = await openPage(browser, base, DESKTOP, "/shop.html");
  try {
    const initial = await page.evaluate(() => {
      const row = document.getElementById("intensityFilterRow");
      const wrap = document.getElementById("intensityFilterWrap");
      const pills = row ? Array.from(row.querySelectorAll(".intensity-pill[data-intensity]")) : [];
      const products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      const tierCounts = {};
      let withIntensity = 0;
      let withoutIntensity = 0;
      products.forEach((p) => {
        if (p.intensity) {
          withIntensity++;
          tierCounts[p.intensity] = (tierCounts[p.intensity] || 0) + 1;
        } else {
          withoutIntensity++;
        }
      });
      const cards = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"));
      const badgeMismatches = [];
      cards.forEach((c) => {
        const id = c.getAttribute("data-id");
        const p = products.find((x) => x.id === id);
        const badge = c.querySelector(".card-intensity-badge");
        if (p && p.intensity) {
          if (!badge || badge.textContent.trim() !== "Scent: " + p.intensity) {
            badgeMismatches.push(id);
          }
        } else if (badge) {
          badgeMismatches.push(id + ":unexpected");
        }
      });
      return {
        values: pills.map((b) => b.getAttribute("data-intensity")),
        pressed: pills
          .filter((b) => b.getAttribute("aria-pressed") === "true")
          .map((b) => b.getAttribute("data-intensity")),
        visibleBar: !!(wrap && wrap.contains(row) && getComputedStyle(wrap).display !== "none"),
        tierCounts,
        withIntensity,
        withoutIntensity,
        badgeMismatches
      };
    });
    check(
      "desktop renders all five intensity pills in #intensityFilterWrap with All Intensities active",
      initial.visibleBar &&
        JSON.stringify(initial.values) ===
          JSON.stringify(["all", "Unscented", "Subtle", "Medium", "Strong"]) &&
        JSON.stringify(initial.pressed) === JSON.stringify(["all"]),
      JSON.stringify(initial)
    );
    check(
      "every scented card displays its intensity badge and non-scented cards omit it",
      initial.withIntensity > 0 &&
        initial.withoutIntensity > 0 &&
        initial.badgeMismatches.length === 0,
      JSON.stringify(initial.badgeMismatches)
    );

    for (const tier of ["Unscented", "Subtle", "Medium", "Strong"]) {
      const snap = await readGridSnapshot(page);
      await page.click(`#intensityFilterRow [data-intensity="${tier}"]`);
      await waitForGridUpdate(page, snap, 1000);
      const state = await page.evaluate((t) => {
        const cards = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]"));
        const chip = document.querySelector(
          '#shopActiveFiltersList .shop-chip[data-chip="intensity"]'
        );
        return {
          count: cards.length,
          allHaveBadge: cards.every(
            (c) => c.querySelector(".card-intensity-badge")?.textContent.trim() === "Scent: " + t
          ),
          chipText: chip ? chip.querySelector("span")?.textContent.trim() : "",
          search: window.location.search
        };
      }, tier);
      check(
        `selecting ${tier} filters to exact catalog count, renders chip, and syncs ?intensity=${tier}`,
        state.count === (initial.tierCounts[tier] || 0) &&
          state.allHaveBadge &&
          state.chipText === tier &&
          state.search === `?intensity=${tier}`,
        JSON.stringify(state)
      );
    }

    const beforeRemove = await readGridSnapshot(page);
    await page.click('#shopActiveFiltersList .shop-chip[data-chip="intensity"]');
    await waitForGridUpdate(page, beforeRemove, 1000);
    const afterRemove = await page.evaluate(() => ({
      search: window.location.search,
      allPressed:
        document
          .querySelector('#intensityFilterRow [data-intensity="all"]')
          ?.getAttribute("aria-pressed") === "true"
    }));
    check(
      "removing the intensity chip resets to All Intensities and clears ?intensity=",
      afterRemove.allPressed && !afterRemove.search.includes("intensity="),
      JSON.stringify(afterRemove)
    );
  } finally {
    await page.browserContext().close();
  }

  const deepPage = await openPage(
    browser,
    base,
    DESKTOP,
    "/shop.html?intensity=Subtle&utm_source=test"
  );
  try {
    const deep = await deepPage.evaluate(() => {
      const products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      const expected = products.filter((p) => p.intensity === "Subtle").map((p) => p.id);
      const rendered = Array.from(document.querySelectorAll("#shopGrid > .card[data-id]")).map(
        (c) => c.getAttribute("data-id")
      );
      const chip = document.querySelector(
        '#shopActiveFiltersList .shop-chip[data-chip="intensity"]'
      );
      return {
        expected,
        rendered,
        pressed:
          document
            .querySelector('#intensityFilterRow [data-intensity="Subtle"]')
            ?.getAttribute("aria-pressed") === "true",
        chipText: chip ? chip.querySelector("span")?.textContent.trim() : "",
        search: window.location.search
      };
    });
    check(
      "opening /shop.html?intensity=Subtle&utm_source=test hydrates pill, chip, filtered grid, and keeps utm_source=",
      deep.pressed &&
        deep.chipText === "Subtle" &&
        deep.search.includes("utm_source=test") &&
        JSON.stringify(deep.rendered.slice().sort()) ===
          JSON.stringify(deep.expected.slice().sort()),
      JSON.stringify(deep)
    );
  } finally {
    await deepPage.browserContext().close();
  }

  const phonePage = await openPage(browser, base, PHONE, "/shop.html");
  try {
    await phonePage.click("#shopFilterOpenBtn");
    await waitForSheetState(phonePage, true);
    const mobileSheet = await phonePage.evaluate(() => {
      const row = document.getElementById("intensityFilterRow");
      const slot = document.getElementById("shopSheetIntensitySlot");
      const pills = row ? Array.from(row.querySelectorAll(".intensity-pill[data-intensity]")) : [];
      const minHeight = pills.reduce(
        (min, b) => Math.min(min, Math.round(b.getBoundingClientRect().height)),
        Infinity
      );
      return {
        movedIntoSheet: !!(row && slot && slot.contains(row)),
        pillCount: pills.length,
        minHeight
      };
    });
    check(
      "phone moves #intensityFilterRow into #shopSheetIntensitySlot with >=44px touch targets",
      mobileSheet.movedIntoSheet && mobileSheet.pillCount === 5 && mobileSheet.minHeight >= 44,
      JSON.stringify(mobileSheet)
    );
  } finally {
    await phonePage.browserContext().close();
  }
}

/* ============================================================================
   §14. Desktop hover swap on multi-image card galleries
   ============================================================================ */
async function runSection14(browser, base) {
  log("\n14. Desktop hover swap on multi-image card galleries");

  // Headless Linux Chromium reports (hover: none) / (pointer: none) by default when
  // no physical mouse is attached, so launch a dedicated browser with Blink desktop
  // pointer/hover settings (pointer: fine = 4, hover: hover = 2) for 14a & 14c.
  const desktopHoverBrowser = await launchBrowser({
    errorGuard: {
      ignoreFailedRequests: [/\/sw\.js(?:$|\?)/]
    },
    extraArgs: [
      "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2"
    ]
  });

  try {
    // 14a. Desktop hover hydration, swap, dot pin override, and mouseout reset on /shop.html & /index.html
    for (const route of [
      { path: "/shop.html", grid: "#shopGrid" },
      { path: "/index.html", grid: "#featuredGrid" }
    ]) {
      const page = await openPage(desktopHoverBrowser, base, DESKTOP, route.path);
      try {
        const target = await page.evaluate((gridSel) => {
          const gallery = document.querySelector(
            gridSel + " > .card[data-id] .card-gallery[data-count]"
          );
          if (!gallery) return null;
          const card = gallery.closest(".card[data-id]");
          const slide1 = gallery.querySelector('.card-gallery-slide[data-idx="1"]');
          const slide0 = gallery.querySelector('.card-gallery-slide[data-idx="0"]');
          if (!card || !slide1 || !slide0) return null;
          gallery.scrollIntoView({ block: "center", behavior: "instant" });
          const rect = gallery.getBoundingClientRect();
          const cs1 = getComputedStyle(slide1);
          return {
            id: card.getAttribute("data-id"),
            count: parseInt(gallery.getAttribute("data-count"), 10),
            fineHover: window.matchMedia("(hover: hover) and (pointer: fine)").matches,
            beforeHasDataImage: slide1.hasAttribute("data-image"),
            beforeHasImg: !!slide1.querySelector("img"),
            beforeOpacity: cs1.opacity,
            beforeVisibility: cs1.visibility,
            x: Math.round(rect.left + rect.width / 2),
            y: Math.round(rect.top + rect.height / 2)
          };
        }, route.grid);

        check(
          `${route.path} desktop has a multi-image .card-gallery with lazy slide 1 before hover`,
          !!target &&
            target.fineHover &&
            target.beforeHasDataImage &&
            !target.beforeHasImg &&
            target.beforeOpacity === "0" &&
            target.beforeVisibility === "hidden",
          JSON.stringify(target)
        );
        if (!target) continue;

        // Hover over the card gallery center
        await page.mouse.move(target.x, target.y);
        await page
          .waitForFunction(
            (id) => {
              const s1 = document.querySelector(
                `.card[data-id="${id}"] .card-gallery-slide[data-idx="1"]`
              );
              return (
                s1 &&
                !s1.hasAttribute("data-image") &&
                parseFloat(getComputedStyle(s1).opacity) >= 0.99
              );
            },
            { timeout: 2000 },
            target.id
          )
          .catch(() => {});
        await waitFrames(page, 2);

        const hovered = await page.evaluate((id) => {
          const card = document.querySelector(`.card[data-id="${id}"]`);
          const slide1 = card.querySelector('.card-gallery-slide[data-idx="1"]');
          const img = slide1.querySelector("img");
          const cs1 = getComputedStyle(slide1);
          const dot0 = card.querySelector('.card-gallery-dot[data-idx="0"]');
          return {
            hasDataImage: slide1.hasAttribute("data-image"),
            hasPicture: !!slide1.querySelector("picture"),
            imgWidth: img ? img.getAttribute("width") : null,
            imgHeight: img ? img.getAttribute("height") : null,
            opacity: cs1.opacity,
            visibility: cs1.visibility,
            zIndex: cs1.zIndex,
            dot0Pressed: dot0 ? dot0.getAttribute("aria-pressed") : null,
            dot0Tabindex: dot0 ? dot0.getAttribute("tabindex") : null
          };
        }, target.id);

        check(
          `${route.path} desktop hover hydrates slide 1 (600x510) and swaps it visible without mutating aria-pressed/tabindex`,
          !hovered.hasDataImage &&
            hovered.hasPicture &&
            hovered.imgWidth === "600" &&
            hovered.imgHeight === "510" &&
            hovered.opacity === "1" &&
            hovered.visibility === "visible" &&
            hovered.zIndex === "1" &&
            hovered.dot0Pressed === "true" &&
            hovered.dot0Tabindex === "0",
          JSON.stringify(hovered)
        );

        if (route.path === "/shop.html") {
          // Click dot 0 while hovering: pins gallery so slide 0 stays visible
          const dot0Sel = `.card[data-id="${target.id}"] .card-gallery-dot[data-idx="0"]`;
          await page.click(dot0Sel);
          await page
            .waitForFunction(
              (id) => {
                const s1 = document.querySelector(
                  `.card[data-id="${id}"] .card-gallery-slide[data-idx="1"]`
                );
                return s1 && parseFloat(getComputedStyle(s1).opacity) <= 0.01;
              },
              { timeout: 2000 },
              target.id
            )
            .catch(() => {});
          await waitFrames(page, 2);

          const pinned = await page.evaluate((id) => {
            const gallery = document.querySelector(`.card[data-id="${id}"] .card-gallery`);
            const slide0 = gallery.querySelector('.card-gallery-slide[data-idx="0"]');
            const slide1 = gallery.querySelector('.card-gallery-slide[data-idx="1"]');
            return {
              pinnedAttr: gallery.getAttribute("data-gallery-pinned"),
              slide0Opacity: getComputedStyle(slide0).opacity,
              slide1Opacity: getComputedStyle(slide1).opacity,
              slide1Visibility: getComputedStyle(slide1).visibility
            };
          }, target.id);

          check(
            "clicking a dot while hovering pins the chosen slide and suppresses hover override",
            pinned.pinnedAttr === "true" &&
              pinned.slide0Opacity === "1" &&
              pinned.slide1Opacity === "0" &&
              pinned.slide1Visibility === "hidden",
            JSON.stringify(pinned)
          );

          // Move mouse outside the gallery to clear data-gallery-pinned
          await page.mouse.move(1, 1);
          await waitFrames(page, 2);

          const afterLeave = await page.evaluate((id) => {
            const gallery = document.querySelector(`.card[data-id="${id}"] .card-gallery`);
            return {
              hasPinnedAttr: gallery.hasAttribute("data-gallery-pinned")
            };
          }, target.id);

          check(
            "moving pointer out of .card-gallery clears data-gallery-pinned",
            afterLeave.hasPinnedAttr === false,
            JSON.stringify(afterLeave)
          );

          // Re-hover gallery: slide 1 previews again
          await page.mouse.move(target.x, target.y);
          await page
            .waitForFunction(
              (id) => {
                const s1 = document.querySelector(
                  `.card[data-id="${id}"] .card-gallery-slide[data-idx="1"]`
                );
                return s1 && parseFloat(getComputedStyle(s1).opacity) >= 0.99;
              },
              { timeout: 2000 },
              target.id
            )
            .catch(() => {});
          await waitFrames(page, 2);

          const reHovered = await page.evaluate((id) => {
            const slide1 = document.querySelector(
              `.card[data-id="${id}"] .card-gallery-slide[data-idx="1"]`
            );
            const cs1 = getComputedStyle(slide1);
            return { opacity: cs1.opacity, visibility: cs1.visibility, zIndex: cs1.zIndex };
          }, target.id);

          check(
            "re-hovering .card-gallery after mouseout previews slide 1 again",
            reHovered.opacity === "1" &&
              reHovered.visibility === "visible" &&
              reHovered.zIndex === "1",
            JSON.stringify(reHovered)
          );
        }
      } finally {
        await page.browserContext().close();
      }
    }

    // 14b. Touch-viewport exclusion: no hover hydration or CSS swap on coarse/non-hover pointers
    const touchPage = await openPage(browser, base, PHONE, "/shop.html");
    try {
      const touchInfo = await touchPage.evaluate(() => {
        const gallery = document.querySelector(
          "#shopGrid > .card[data-id] .card-gallery[data-count]"
        );
        if (!gallery) return null;
        const card = gallery.closest(".card[data-id]");
        const slide1 = gallery.querySelector('.card-gallery-slide[data-idx="1"]');
        gallery.scrollIntoView({ block: "center", behavior: "instant" });
        const rect = gallery.getBoundingClientRect();
        return {
          id: card.getAttribute("data-id"),
          fineHover: window.matchMedia("(hover: hover) and (pointer: fine)").matches,
          beforeHasDataImage: slide1.hasAttribute("data-image"),
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2)
        };
      });

      if (touchInfo) {
        await touchPage.mouse.move(touchInfo.x, touchInfo.y);
        await waitFrames(touchPage, 3);
        const afterTouchHover = await touchPage.evaluate((id) => {
          const slide1 = document.querySelector(
            `.card[data-id="${id}"] .card-gallery-slide[data-idx="1"]`
          );
          const cs1 = getComputedStyle(slide1);
          return {
            hasDataImage: slide1.hasAttribute("data-image"),
            hasImg: !!slide1.querySelector("img"),
            opacity: cs1.opacity,
            visibility: cs1.visibility
          };
        }, touchInfo.id);

        check(
          "touch viewport skips hover hydration and CSS swap on .card-gallery",
          touchInfo.fineHover === false &&
            touchInfo.beforeHasDataImage === true &&
            afterTouchHover.hasDataImage === true &&
            afterTouchHover.hasImg === false &&
            afterTouchHover.opacity === "0" &&
            afterTouchHover.visibility === "hidden",
          JSON.stringify({ touchInfo, afterTouchHover })
        );
      } else {
        check("touch viewport has a multi-image .card-gallery", false, "no gallery found");
      }
    } finally {
      await touchPage.browserContext().close();
    }

    // 14c. Reduced-motion behavior: instant swap (0.001ms transition duration)
    const rmPage = await openPage(desktopHoverBrowser, base, DESKTOP, "/shop.html");
    try {
      await rmPage.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
      const rmTarget = await rmPage.evaluate(() => {
        const gallery = document.querySelector(
          "#shopGrid > .card[data-id] .card-gallery[data-count]"
        );
        if (!gallery) return null;
        const card = gallery.closest(".card[data-id]");
        gallery.scrollIntoView({ block: "center", behavior: "instant" });
        const rect = gallery.getBoundingClientRect();
        return {
          id: card.getAttribute("data-id"),
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2)
        };
      });
      if (rmTarget) {
        await rmPage.mouse.move(rmTarget.x, rmTarget.y);
        await waitFrames(rmPage, 2);
        const rmState = await rmPage.evaluate((id) => {
          const slide1 = document.querySelector(
            `.card[data-id="${id}"] .card-gallery-slide[data-idx="1"]`
          );
          const cs1 = getComputedStyle(slide1);
          return {
            reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
            hasDataImage: slide1.hasAttribute("data-image"),
            opacity: cs1.opacity,
            visibility: cs1.visibility,
            transitionDuration: cs1.transitionDuration
          };
        }, rmTarget.id);
        check(
          "prefers-reduced-motion swaps slide 1 immediately with <=0.001ms transition duration",
          rmState.reducedMotion === true &&
            rmState.hasDataImage === false &&
            rmState.opacity === "1" &&
            rmState.visibility === "visible" &&
            parseFloat(rmState.transitionDuration) <= 0.001,
          JSON.stringify(rmState)
        );
      } else {
        check("reduced-motion desktop has a multi-image .card-gallery", false, "no gallery found");
      }
    } finally {
      await rmPage.browserContext().close();
    }
  } finally {
    reporter.recordBrowserErrors(desktopHoverBrowser);
    await desktopHoverBrowser.close();
  }
}

async function runSection15(browser, base) {
  log("\n15. Dynamic facet match counts, zero-result dimming, keyboard nav, and axe-core wcag22aa");
  const axeSrc = fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

  // 15a. Desktop: live counts, zero-match dimming, click guard, clean chips, keyboard nav, axe wcag22aa
  const desk = await openPage(browser, base, DESKTOP, "/shop.html");
  try {
    const initial = await desk.evaluate(() => {
      const prods = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      const allPill = document.querySelector('#filterRow .filter-pill[data-filter="all"]');
      const catPills = Array.from(
        document.querySelectorAll("#filterRow .filter-pill[data-filter]")
      );
      const intPills = Array.from(
        document.querySelectorAll("#intensityFilterRow .intensity-pill[data-intensity]")
      );
      const countOf = (el) => {
        const s = el && el.querySelector(".facet-count");
        const m = s && /^\s*\((\d+)\)\s*$/.exec(s.textContent);
        return m ? Number(m[1]) : null;
      };
      // Find a category that has >=1 product and at least one 0-match intensity tier
      const tiers = ["Unscented", "Subtle", "Medium", "Strong"];
      let targetCat = null;
      let zeroTier = null;
      for (const pill of catPills) {
        const cid = pill.getAttribute("data-filter");
        if (cid === "all" || cid === "gift-sets") continue;
        const inCat = prods.filter((p) => p.category === cid);
        if (!inCat.length) continue;
        const miss = tiers.find((t) => !inCat.some((p) => p.intensity === t));
        if (miss) {
          targetCat = cid;
          zeroTier = miss;
          break;
        }
      }
      return {
        totalProducts: prods.length,
        allPillCount: countOf(allPill),
        allCatsHaveCounts: catPills.every((p) => countOf(p) !== null),
        allIntsHaveCounts: intPills.every((p) => countOf(p) !== null),
        targetCat,
        zeroTier
      };
    });
    check(
      "desktop renders live .facet-count spans on all category and intensity pills matching catalog size",
      initial.allCatsHaveCounts &&
        initial.allIntsHaveCounts &&
        initial.allPillCount === initial.totalProducts &&
        !!initial.targetCat &&
        !!initial.zeroTier,
      JSON.stringify(initial)
    );

    if (initial.targetCat && initial.zeroTier) {
      const snap = await readGridSnapshot(desk);
      await desk.click(`#filterRow .filter-pill[data-filter="${initial.targetCat}"]`);
      await waitForGridUpdate(desk, snap, 1000);
      await desk
        .waitForFunction(
          (zTier) => {
            const el = document.querySelector(
              `#intensityFilterRow .intensity-pill[data-intensity="${zTier}"]`
            );
            return el && parseFloat(getComputedStyle(el).opacity) <= 0.5;
          },
          { timeout: 1000 },
          initial.zeroTier
        )
        .catch(() => {});

      const afterCat = await desk.evaluate(
        (cid, zTier) => {
          const zeroBtn = document.querySelector(
            `#intensityFilterRow .intensity-pill[data-intensity="${zTier}"]`
          );
          const allIntBtn = document.querySelector(
            '#intensityFilterRow .intensity-pill[data-intensity="all"]'
          );
          const cs = zeroBtn ? getComputedStyle(zeroBtn) : null;
          const chips = Array.from(
            document.querySelectorAll("#shopActiveFiltersList .shop-chip span[id]")
          ).map((s) => s.textContent.trim());
          return {
            zeroCount: zeroBtn?.querySelector(".facet-count")?.textContent.trim() || "",
            zeroAriaDisabled: zeroBtn?.getAttribute("aria-disabled") || null,
            zeroOpacity: cs ? parseFloat(cs.opacity) : 1,
            zeroCursor: cs ? cs.cursor : "",
            allIntDisabled: allIntBtn?.getAttribute("aria-disabled") || null,
            chips,
            search: window.location.search
          };
        },
        initial.targetCat,
        initial.zeroTier
      );
      check(
        "selecting category dims zero-match intensity pill with (0), aria-disabled=true, reduced opacity, and clean active chip",
        afterCat.zeroCount === "(0)" &&
          afterCat.zeroAriaDisabled === "true" &&
          afterCat.zeroOpacity <= 0.5 &&
          afterCat.zeroCursor === "not-allowed" &&
          afterCat.allIntDisabled === null &&
          afterCat.chips.every((c) => !/\(\d+\)/.test(c)),
        JSON.stringify(afterCat)
      );

      // Clicking dimmed zero-match pill is ignored
      await desk.click(`#intensityFilterRow .intensity-pill[data-intensity="${initial.zeroTier}"]`);
      await waitFrames(desk, 2);
      const afterBlocked = await desk.evaluate((zTier) => {
        const zeroBtn = document.querySelector(
          `#intensityFilterRow .intensity-pill[data-intensity="${zTier}"]`
        );
        return {
          pressed: zeroBtn?.getAttribute("aria-pressed"),
          search: window.location.search
        };
      }, initial.zeroTier);
      check(
        "clicking dimmed zero-match pill does not activate filter or alter URL",
        afterBlocked.pressed === "false" && !afterBlocked.search.includes("intensity="),
        JSON.stringify(afterBlocked)
      );

      // Keyboard activation on All category pill resets cleanly
      await desk.focus('#filterRow .filter-pill[data-filter="all"]');
      const beforeReset = await readGridSnapshot(desk);
      await desk.keyboard.press("Enter");
      await waitForGridUpdate(desk, beforeReset, 1000);
      const afterKeyReset = await desk.evaluate(
        () =>
          document
            .querySelector('#filterRow .filter-pill[data-filter="all"]')
            ?.getAttribute("aria-pressed") === "true"
      );
      check("keyboard Enter on All pill resets category filter", afterKeyReset);

      // Re-select targetCat so a dimmed pill is present, then run axe-core wcag22aa
      const snap2 = await readGridSnapshot(desk);
      await desk.click(`#filterRow .filter-pill[data-filter="${initial.targetCat}"]`);
      await waitForGridUpdate(desk, snap2, 1000);
      await desk.evaluate(axeSrc);
      const deskAxe = await desk.evaluate(async () => {
        const res = await window.axe.run(
          { include: [["#shopControls"], ["#intensityFilterWrap"]] },
          { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] } }
        );
        return res.violations.map((v) => ({ id: v.id, nodes: v.nodes.length }));
      });
      check(
        "desktop filter bar with live counts and dimmed zero-match pill passes axe wcag22aa",
        deskAxe.length === 0,
        JSON.stringify(deskAxe)
      );
    }
  } finally {
    await desk.browserContext().close();
  }

  // 15b. Mobile (#shopFilterSheet): live counts, dimmed pills, >=44px touch targets, axe wcag22aa
  const mob = await openPage(browser, base, PHONE, "/shop.html");
  try {
    await mob.click("#shopFilterOpenBtn");
    await waitForSheetState(mob, true);

    const mobTarget = await mob.evaluate(() => {
      const prods = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      const tiers = ["Unscented", "Subtle", "Medium", "Strong"];
      const catPills = Array.from(
        document.querySelectorAll("#shopFilterSheet #filterRow .filter-pill[data-filter]")
      );
      for (const pill of catPills) {
        const cid = pill.getAttribute("data-filter");
        if (cid === "all" || cid === "gift-sets") continue;
        const inCat = prods.filter((p) => p.category === cid);
        if (!inCat.length) continue;
        const miss = tiers.find((t) => !inCat.some((p) => p.intensity === t));
        if (miss) return { cid, miss };
      }
      return null;
    });

    if (mobTarget) {
      const snap = await readGridSnapshot(mob);
      await mob.click(`#shopFilterSheet #filterRow .filter-pill[data-filter="${mobTarget.cid}"]`);
      await waitForGridUpdate(mob, snap, 1000);
      await waitForSheetState(mob, true);

      const mobState = await mob.evaluate((zTier) => {
        const sheet = document.getElementById("shopFilterSheet");
        const pills = Array.from(
          sheet.querySelectorAll(".filter-pill, .concern-pill, .intensity-pill")
        ).filter((el) => el.offsetParent !== null);
        const minH = pills.reduce(
          (min, el) => Math.min(min, el.getBoundingClientRect().height),
          Infinity
        );
        const zeroBtn = sheet.querySelector(
          `#intensityFilterRow .intensity-pill[data-intensity="${zTier}"]`
        );
        const scentOpts = Array.from(sheet.querySelectorAll("#scentSelect option"));
        return {
          pillCount: pills.length,
          allHaveCounts: pills.every((p) => !!p.querySelector(".facet-count")),
          minHeight: Math.round(minH),
          zeroAriaDisabled: zeroBtn?.getAttribute("aria-disabled") || null,
          scentAllHaveCounts: scentOpts.every((o) => /\(\d+\)$/.test(o.textContent.trim()))
        };
      }, mobTarget.miss);

      check(
        "mobile #shopFilterSheet renders counts on all pills & scent options, dims zero-match pill, and preserves >=44px touch targets",
        mobState.pillCount > 0 &&
          mobState.allHaveCounts &&
          mobState.minHeight >= 44 &&
          mobState.zeroAriaDisabled === "true" &&
          mobState.scentAllHaveCounts,
        JSON.stringify(mobState)
      );

      await mob.evaluate(axeSrc);
      const mobAxe = await mob.evaluate(async () => {
        const res = await window.axe.run(document.getElementById("shopFilterSheet"), {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] }
        });
        return res.violations.map((v) => ({ id: v.id, nodes: v.nodes.length }));
      });
      check(
        "mobile #shopFilterSheet with live counts and dimmed zero-match pills passes axe wcag22aa",
        mobAxe.length === 0,
        JSON.stringify(mobAxe)
      );
    } else {
      check("mobile #shopFilterSheet found a category with a zero-match intensity tier", false);
    }
  } finally {
    await mob.browserContext().close();
  }
}

async function run() {
  const server = await listenLoopback(createStaticServer(ROOT), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await launchBrowser({
      errorGuard: {
        ignoreFailedRequests: [/\/sw\.js(?:$|\?)/]
      }
    });

    const NARROW = {
      name: "phone 320x568",
      width: 320,
      height: 568,
      isMobile: true,
      hasTouch: true
    };
    const COMPACT_360 = {
      name: "phone 360x740",
      width: 360,
      height: 740,
      isMobile: true,
      hasTouch: true
    };
    const BADGE_ROUTES = [
      {
        path: "/shop.html",
        gridSelector: "#shopGrid > .card[data-id]",
        minFlags: 3,
        minPills: 3
      },
      {
        path: "/index.html",
        gridSelector: "#featuredGrid > .card[data-id]",
        minFlags: 1,
        minPills: 1
      }
    ];
    const S2_TARGETS = [
      { vp: DESKTOP, path: "/shop.html", grid: "#shopGrid", theme: "dark" },
      { vp: DESKTOP, path: "/shop.html", grid: "#shopGrid", theme: "light" },
      { vp: PHONE, path: "/shop.html", grid: "#shopGrid", theme: "dark" },
      { vp: DESKTOP, path: "/index.html", grid: "#featuredGrid", theme: "dark" },
      { vp: PHONE, path: "/index.html", grid: "#featuredGrid", theme: "light" }
    ];
    const S3_TARGETS = [
      { vp: PHONE, path: "/shop.html", grid: "#shopGrid" },
      { vp: SMALL_PHONE, path: "/shop.html", grid: "#shopGrid" },
      { vp: PHONE, path: "/index.html", grid: "#featuredGrid" },
      { vp: SMALL_PHONE, path: "/index.html", grid: "#featuredGrid" }
    ];

    const poolTasks = [];
    const emitBefore9 = [];
    const emitAfter9 = [];

    // §1 (fresh context per viewport, contains history/Back and Blink 1200ms PageState timer)
    for (const [i, vp] of [PHONE, SMALL_PHONE].entries()) {
      const slot = `s1-${i}`;
      emitBefore9.push(slot);
      poolTasks.push({ slot, priority: 0 + i, fn: () => runSection1(browser, base, vp) });
    }
    // §1b
    emitBefore9.push("s1b");
    poolTasks.push({ slot: "s1b", priority: 10, fn: () => runSection1b(browser, base) });
    // §2
    for (const [i, target] of S2_TARGETS.entries()) {
      const slot = `s2-${i}`;
      emitBefore9.push(slot);
      poolTasks.push({ slot, priority: 11 + i, fn: () => runSection2(browser, base, target) });
    }
    // §3
    for (const [i, target] of S3_TARGETS.entries()) {
      const slot = `s3-${i}`;
      emitBefore9.push(slot);
      poolTasks.push({ slot, priority: 20 + i, fn: () => runSection3(browser, base, target) });
    }
    // §4+5
    for (const [i, vp] of [PHONE, DESKTOP].entries()) {
      const slot = `s45-${i}`;
      emitBefore9.push(slot);
      poolTasks.push({ slot, priority: 5 + i, fn: () => runSection4And5(browser, base, vp) });
    }
    // §6+7+8
    for (const [i, vp] of [PHONE, DESKTOP].entries()) {
      const slot = `s678-${i}`;
      emitBefore9.push(slot);
      poolTasks.push({ slot, priority: 7 + i, fn: () => runSection678(browser, base, vp) });
    }

    // §10a
    emitAfter9.push("s10a");
    poolTasks.push({ slot: "s10a", priority: 30, fn: () => runSection10a(browser, base) });
    // §10b
    emitAfter9.push("s10b");
    poolTasks.push({ slot: "s10b", priority: 31, fn: () => runSection10b(browser, base) });
    // §10c
    let cIdx = 0;
    for (const vp of [NARROW, COMPACT_360]) {
      for (const lang of ["en", "es"]) {
        for (const route of BADGE_ROUTES) {
          const slot = `s10c-${cIdx}`;
          emitAfter9.push(slot);
          poolTasks.push({
            slot,
            priority: 40 + cIdx,
            fn: () => runSection10c(browser, base, vp, lang, route)
          });
          cIdx++;
        }
      }
    }
    // §10d sheet footer
    let dIdx = 0;
    for (const vp of [PHONE, NARROW]) {
      for (const lang of ["en", "es"]) {
        const slot = `s10d-footer-${dIdx}`;
        emitAfter9.push(slot);
        poolTasks.push({
          slot,
          priority: 50 + dIdx,
          fn: () => runSection10dSheetFooter(browser, base, vp, lang)
        });
        dIdx++;
      }
    }
    // §10d intro & resize
    emitAfter9.push("s10d-intro");
    poolTasks.push({
      slot: "s10d-intro",
      priority: 32,
      fn: () => runSection10dIntroAndResize(browser, base)
    });
    // §11
    emitAfter9.push("s11");
    poolTasks.push({ slot: "s11", priority: 2, fn: () => runSection11(browser, base) });
    // §12
    for (const [i, vp] of [DESKTOP, PHONE].entries()) {
      const slot = `s12-${i}`;
      emitAfter9.push(slot);
      poolTasks.push({ slot, priority: 3 + i, fn: () => runSection12(browser, base, vp) });
    }
    // §13
    emitAfter9.push("s13");
    poolTasks.push({ slot: "s13", priority: 5, fn: () => runSection13(browser, base) });
    // §14
    emitAfter9.push("s14");
    poolTasks.push({ slot: "s14", priority: 6, fn: () => runSection14(browser, base) });
    // §15
    emitAfter9.push("s15");
    poolTasks.push({ slot: "s15", priority: 7, fn: () => runSection15(browser, base) });

    poolTasks.sort((a, b) => a.priority - b.priority);
    const results = await runPool(poolTasks, CONCURRENCY);

    // Emit §§1-8 in exact original order.
    for (const slot of emitBefore9) emitReport(results.get(slot));

    /* ============================================================ 9 */
    // HARD KEEP: run §9 CLS solo/serial after the pool finishes, keeping sleep(800).
    for (const target of [
      { vp: PHONE, path: "/shop.html" },
      { vp: PHONE, path: "/index.html" }
    ]) {
      console.log(`\n9. The grid's first render shifts nothing [${target.path} ${target.vp.name}]`);
      /* A layout-shift entry is a frame race under a loaded machine: one
         clean load in two is the bar, the same best-of-N the perf budgets
         use, and both numbers are printed. */
      const readings = [];
      for (let attempt = 0; attempt < 2; attempt++) {
        const page = await openPage(browser, base, target.vp, target.path);
        await sleep(800);
        const shifts = await page.evaluate(() => window.__ylShifts);
        await page.browserContext().close();
        if (shifts === null) {
          readings.push(null);
          break;
        }
        const inGrid = shifts.filter((s) => s.inGrid).reduce((a, s) => a + s.value, 0);
        readings.push(Number(inGrid.toFixed(4)));
        if (inGrid <= 0.01) break;
      }
      check(
        "the browser reports layout shifts (the observer is supported)",
        readings.length > 0 && readings[0] !== null
      );
      check(
        "cards were not shifted after they were painted (CLS from the grid <= 0.01)",
        readings.some((r) => r !== null && r <= 0.01),
        `readings=${JSON.stringify(readings)}`
      );
    }

    // Emit §§10-11 in exact original order.
    for (const slot of emitAfter9) emitReport(results.get(slot));
  } finally {
    if (browser) {
      reporter.recordBrowserErrors(browser);
      await browser.close();
    }
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`shop-grid-ux.browser.test.js: ${reporter.passed} passed, ${reporter.failed} failed`);
  console.log("================================================================");
  if (reporter.failed > 0 || reporter.passed === 0) {
    console.error("\nFAILURES:");
    reporter.errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN shop-grid-ux.browser.test.js:", err);
  process.exit(1);
});
