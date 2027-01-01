/**
 * @fileoverview End-to-end browser verification for the shared modal-to-cart
 * handoff contract across compare modal, photo lightbox ritual section,
 * global search modal (opt-out inline mode), and apothecary quiz modal.
 *
 * Run: node scripts/modal-cart-handoff.browser.test.js
 * Optional screenshots: YL_SCREENSHOT_DIR=/tmp node scripts/modal-cart-handoff.browser.test.js
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

const ROOT = path.resolve(__dirname, "..");
const SCREENSHOT_DIR = process.env.YL_SCREENSHOT_DIR || "";
const ES = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/es.json"), "utf8")
).phrases;

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
  if (ok) {
    passed++;
    console.log("  ✓ " + name);
  } else {
    failed++;
    console.error("  ✗ " + name + (detail ? " -- " + JSON.stringify(detail) : ""));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* The cart drawer enters and leaves with a 320ms `translate` transition
   (cart.css). `:popover-open` flips at showPopover()/hidePopover() at the
   START of the slide, so a fixed 250ms sleep can click `.yl-cart-close` while
   it is still clipped off the right edge of the viewport under CI load. Wait
   for the drawer geometry to settle instead of racing a clock. */
async function waitForDrawerOpen(page) {
  await page.waitForFunction(
    () => {
      const d = document.getElementById("yl-cart-drawer");
      if (!d) return false;
      const open = d.matches(":popover-open") || d.getAttribute("data-open") === "true";
      const r = d.getBoundingClientRect();
      return open && r.width > 0 && r.right <= document.documentElement.clientWidth + 0.5;
    },
    { timeout: 5000, polling: "raf" }
  );
}

async function waitForDrawerClosed(page) {
  await page.waitForFunction(
    () => {
      const d = document.getElementById("yl-cart-drawer");
      if (!d) return true;
      if (d.matches(":popover-open") || d.getAttribute("data-open") === "true") return false;
      const r = d.getBoundingClientRect();
      return (
        window.getComputedStyle(d).display === "none" ||
        r.width === 0 ||
        r.left >= document.documentElement.clientWidth - 0.5
      );
    },
    { timeout: 3000, polling: "raf" }
  );
}

async function openPage(browser, baseUrl, route, opts = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  if (opts.mobile) {
    await applyPuppeteerMobileViewport(page, opts.mobile === true ? "iphone" : opts.mobile);
  } else {
    await page.setViewport({ width: 1280, height: 800 });
  }
  await page.setCacheEnabled(false);
  await page.evaluateOnNewDocument(() => {
    try {
      localStorage.clear();
    } catch {
      /* ignore */
    }
  });
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url === baseUrl + "/sw.js") return void req.abort("blockedbyclient").catch(() => {});
    if (url.startsWith(baseUrl + "/api/")) {
      return void req
        .respond({ status: 200, contentType: "application/json", body: "{}" })
        .catch(() => {});
    }
    const local = url.startsWith(baseUrl) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });
  await page.goto(baseUrl + route, { waitUntil: "networkidle2", timeout: 45000 });
  await page.waitForFunction(() => !!window.YLCart && !!window.YL_A11y, { timeout: 10000 });
  return {
    page,
    close: async () => {
      await page.close();
      await context.close();
    }
  };
}

function readDrawerAndFocus(page) {
  return page.evaluate(() => {
    const drawer = document.getElementById("yl-cart-drawer");
    const active = document.activeElement;
    const isOpen = !!drawer && (drawer.matches(":popover-open") || drawer.dataset.open === "true");
    const inertCount = document.querySelectorAll("[data-yl-cart-inert]").length;
    const items = window.YLCart ? window.YLCart.items() : [];
    return {
      drawerOpen: isOpen,
      focusInDrawer: !!drawer && !!active && drawer.contains(active),
      activeTag: active ? active.tagName : "",
      activeClass: active ? active.className : "",
      activeId: active ? active.id : "",
      activeVisible:
        !!active &&
        active !== document.body &&
        active.getClientRects().length > 0 &&
        getComputedStyle(active).visibility !== "hidden",
      inertCount,
      itemCount: items.length,
      items: items.map((it) => ({ id: it.id, variantLabel: it.variantLabel, qty: it.qty }))
    };
  });
}

async function run() {
  const server = createStaticServer(ROOT);
  await listenLoopback(server, 0);
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const browser = await launchBrowser();

  try {
    /* 1. Compare modal -> Cart drawer */
    console.log("\n1. Compare modal add-to-cart handoff");
    {
      const { page, close } = await openPage(browser, baseUrl, "/shop.html");
      await page.waitForSelector(".card-compare-btn", { visible: true, timeout: 10000 });
      const compareBtns = await page.$$(".card-compare-btn");
      check("at least two compare buttons exist on shop.html", compareBtns.length >= 2);
      await compareBtns[0].click();
      await compareBtns[1].click();
      await page.waitForSelector(".yl-compare-open-btn", { visible: true, timeout: 5000 });
      await page.focus(".yl-compare-open-btn");
      await page.click(".yl-compare-open-btn");
      await page.waitForSelector("#ylCompareModal[open] .yl-add-item", {
        visible: true,
        timeout: 5000
      });

      // Change a variant select if present so we verify selected variant persistence
      const selectedVariant = await page.evaluate(() => {
        const sel = document.querySelector("#ylCompareModal .yl-compare-variant-select");
        if (!sel || sel.options.length < 2) return null;
        sel.selectedIndex = 1;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return {
          productId: sel.getAttribute("data-compare-variant-for"),
          value: sel.value
        };
      });

      const addSel = selectedVariant
        ? `#ylCompareModal .yl-add-item[data-item-id="${selectedVariant.productId}"]`
        : "#ylCompareModal .yl-add-item";
      await page.click(addSel);
      await waitForDrawerOpen(page);

      const state = await readDrawerAndFocus(page);
      const compareOpen = await page.evaluate(
        () => !!document.querySelector("#ylCompareModal[open]")
      );
      check(
        "clicking .yl-add-item in #ylCompareModal closes compare dialog and opens cart drawer",
        !compareOpen && state.drawerOpen && state.itemCount === 1,
        { compareOpen, state }
      );
      if (selectedVariant) {
        check(
          "compare modal persists the selected variant into the cart",
          state.items[0] &&
            state.items[0].id === selectedVariant.productId &&
            state.items[0].variantLabel === selectedVariant.value,
          { selectedVariant, items: state.items }
        );
      }
      check(
        "focus stays inside #yl-cart-drawer and background is inert after compare handoff",
        state.focusInDrawer && state.inertCount > 0,
        state
      );
      if (SCREENSHOT_DIR) {
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, "compare-to-cart.png") });
      }

      await page.click("#yl-cart-drawer .yl-cart-close");
      await waitForDrawerClosed(page);
      const afterClose = await readDrawerAndFocus(page);
      check(
        "closing cart drawer after compare handoff restores focus to a visible page element and clears inert",
        !afterClose.drawerOpen && afterClose.activeVisible && afterClose.inertCount === 0,
        afterClose
      );
      await close();
    }

    /* 2. Photo lightbox focus restoration & on-page PDP ritual -> Cart drawer */
    console.log("\n2. Photo lightbox focus restoration & on-page PDP ritual add-to-cart");
    {
      const { page, close } = await openPage(browser, baseUrl, "/products/backroad-soak.html");
      await page.waitForSelector("#pdpGalleryOpen", { visible: true, timeout: 10000 });
      await page.focus("#pdpGalleryOpen");
      await page.click("#pdpGalleryOpen");
      await page.waitForSelector("#imageLightboxModal[open] #lightboxImage", {
        visible: true,
        timeout: 5000
      });

      const lightboxState = await page.evaluate(() => ({
        hasRitualWrap: !!document.getElementById("lightboxRitualWrap"),
        hasModalRitual: !!document.getElementById("modalRitualSection")
      }));
      check(
        "photo lightbox renders no #lightboxRitualWrap or #modalRitualSection",
        !lightboxState.hasRitualWrap && !lightboxState.hasModalRitual,
        lightboxState
      );

      await page.click("#imageLightboxModal .lightbox-close");
      await page.waitForFunction(() => !document.querySelector("#imageLightboxModal[open]"));
      const afterLightboxClose = await readDrawerAndFocus(page);
      check(
        "closing #imageLightboxModal restores focus to #pdpGalleryOpen",
        afterLightboxClose.activeId === "pdpGalleryOpen" && afterLightboxClose.activeVisible,
        afterLightboxClose
      );

      const expectedCount = await page.evaluate(() => {
        const cbs = document.querySelectorAll('#pdpRitualSection input[type="checkbox"]:checked');
        return cbs.length;
      });
      check("on-page PDP ritual section has checked in-stock items", expectedCount >= 1, {
        expectedCount
      });

      await page.click("#pdpRitualSection .pdp-ritual-add-btn");
      await waitForDrawerOpen(page);

      const state = await readDrawerAndFocus(page);
      check(
        "clicking on-page #pdpRitualSection add button opens #yl-cart-drawer with all checked items",
        state.drawerOpen && state.itemCount === expectedCount,
        { expectedCount, state }
      );
      check(
        "focus stays inside #yl-cart-drawer and background is inert after PDP ritual add",
        state.focusInDrawer && state.inertCount > 0,
        state
      );
      if (SCREENSHOT_DIR) {
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, "lightbox-to-cart.png") });
      }

      await page.click("#yl-cart-drawer .yl-cart-close");
      await waitForDrawerClosed(page);
      const afterClose = await readDrawerAndFocus(page);
      check(
        "closing cart drawer after PDP ritual add restores focus to a visible page element and clears inert",
        !afterClose.drawerOpen && afterClose.activeVisible && afterClose.inertCount === 0,
        afterClose
      );
      await close();
    }

    /* 3. Search modal opt-out inline mode */
    console.log("\n3. Search modal opt-out keeps dialog open with inline confirmation");
    {
      const { page, close } = await openPage(browser, baseUrl, "/shop.html");
      await page.click("#globalSearchTrigger");
      await page.waitForSelector("#global-search-modal[open]", { visible: true, timeout: 5000 });
      const hasOptOut = await page.evaluate(() =>
        document.getElementById("global-search-modal").hasAttribute("data-yl-keep-open-on-cart")
      );
      check("search modal declares data-yl-keep-open-on-cart", hasOptOut);

      await page.type("#globalSearchInput", "Salve");
      const addSel =
        "#globalSearchResultsList .search-add-btn.yl-add-item:not(.search-variant-trigger)";
      await page.waitForSelector(addSel, { visible: true, timeout: 5000 });
      await page.evaluate((sel) => {
        window.__ylSearchAddSeen = null;
        const btn = document.querySelector(sel);
        if (!btn) return;
        const record = () => {
          if (btn.classList.contains("is-added")) {
            window.__ylSearchAddSeen = {
              btnAdded: true,
              btnText: btn.textContent.trim()
            };
          }
        };
        const obs = new MutationObserver(() => {
          record();
          if (window.__ylSearchAddSeen) obs.disconnect();
        });
        obs.observe(btn, { attributes: true, attributeFilter: ["class"], childList: true });
      }, addSel);
      await page.click(addSel);
      await page.waitForFunction(
        (sel) => {
          const btn = document.querySelector(sel);
          return !!(
            window.__ylSearchAddSeen ||
            (btn && btn.classList.contains("is-added") && btn.textContent.includes("Added"))
          );
        },
        { timeout: 5000 },
        addSel
      );

      const searchState = await page.evaluate((sel) => {
        const modal = document.getElementById("global-search-modal");
        const btn = document.querySelector(sel);
        const seen = window.__ylSearchAddSeen;
        return {
          modalOpen: !!modal && modal.hasAttribute("open"),
          btnAdded: !!seen?.btnAdded || (!!btn && btn.classList.contains("is-added")),
          btnText: seen?.btnText || (btn ? btn.textContent.trim() : "")
        };
      }, addSel);
      const drawerState = await readDrawerAndFocus(page);
      check(
        "search add keeps #global-search-modal open, shows inline confirmation, persists item, and keeps drawer closed",
        searchState.modalOpen &&
          searchState.btnAdded &&
          searchState.btnText.includes("Added") &&
          drawerState.itemCount === 1 &&
          !drawerState.drawerOpen,
        { searchState, drawerState }
      );
      await close();
    }

    /* 4. Quiz modal -> Cart drawer via shared handoff */
    console.log("\n4. Apothecary quiz modal add-to-cart via shared handoff");
    {
      const { page, close } = await openPage(browser, baseUrl, "/shop.html");
      await page.waitForSelector("#open-apothecary-quiz-btn", { visible: true, timeout: 10000 });
      await page.evaluate(() => {
        document
          .getElementById("open-apothecary-quiz-btn")
          ?.scrollIntoView({ behavior: "instant", block: "center" });
      });
      await sleep(50);
      await page.focus("#open-apothecary-quiz-btn");
      await page.click("#open-apothecary-quiz-btn");
      await page.waitForSelector("#apothecary-quiz-modal[open]", { visible: true, timeout: 10000 });

      // Answer each quiz step
      for (let i = 0; i < 4; i++) {
        const done = await page.evaluate(
          () => !!document.querySelector("#quiz-results-container .quiz-rec-add")
        );
        if (done) break;
        await sleep(400);
        await page.evaluate(() => {
          const step = [...document.querySelectorAll("#apothecary-quiz-modal .quiz-step")].find(
            (s) => s.getClientRects().length > 0
          );
          const radio = step && step.querySelector('input[type="radio"]');
          if (radio) radio.click();
          const fwd = step && step.querySelector(".quiz-forward");
          if (fwd && !fwd.hidden) fwd.click();
        });
        await sleep(300);
      }

      await page.waitForSelector("#quiz-results-container .quiz-rec-add", {
        visible: true,
        timeout: 5000
      });
      await sleep(400);
      // Pick first available variant if needed
      await page.evaluate(() => {
        const radio = document.querySelector(
          '#quiz-results-container .quiz-rec-variants input[type="radio"]:not(:disabled)'
        );
        if (radio) radio.click();
      });
      await page.waitForSelector("#quiz-results-container .quiz-rec-add.yl-add-item", {
        visible: true,
        timeout: 5000
      });
      await page.click("#quiz-results-container .quiz-rec-add.yl-add-item");
      await waitForDrawerOpen(page);

      const quizOpen = await page.evaluate(
        () => !!document.querySelector("#apothecary-quiz-modal[open]")
      );
      const state = await readDrawerAndFocus(page);
      check(
        "quiz modal add-to-cart closes #apothecary-quiz-modal and opens #yl-cart-drawer with focus inside",
        !quizOpen && state.drawerOpen && state.itemCount === 1 && state.focusInDrawer,
        { quizOpen, state }
      );
      await close();
    }

    /* 5. Mobile viewport (390x844) modal-to-cart handoffs & ?lang=es search confirmation */
    console.log("\n5. Mobile viewport (390x844) modal handoffs & Spanish search confirmation");
    {
      // 5a. Compact mobile shop grid (compare buttons intentionally hidden at <= 600px)
      const { page, close } = await openPage(browser, baseUrl, "/shop.html", { mobile: "iphone" });
      await page.waitForSelector("#shopGrid article.card", { visible: true, timeout: 10000 });
      const shopOverflow = await measureHorizontalOverflow(page);
      check(
        "[mobile 390x844] shop.html has zero horizontal overflow",
        !shopOverflow.hasOverflow,
        shopOverflow
      );
      const compareHiddenOnMobile = await page.evaluate(() => {
        const btn = document.querySelector(".card-compare-btn");
        return !!btn && window.getComputedStyle(btn).display === "none";
      });
      check(
        "[mobile 390x844] compact 2-column cards hide .card-compare-btn cleanly",
        compareHiddenOnMobile
      );
      await close();
    }

    {
      // 5b. PDP photo lightbox & on-page PDP ritual -> Cart drawer on mobile
      const { page, close } = await openPage(browser, baseUrl, "/products/backroad-soak.html", {
        mobile: "iphone"
      });
      await page.waitForSelector("#pdpGalleryOpen", { visible: true, timeout: 10000 });
      const pdpOverflow = await measureHorizontalOverflow(page);
      check(
        "[mobile 390x844] PDP has zero horizontal overflow",
        !pdpOverflow.hasOverflow,
        pdpOverflow
      );
      const pdpTouch = await inspectTouchControls(
        page,
        ["#pdpGalleryOpen", "#pdpRitualSection .pdp-ritual-add-btn"],
        { minHeight: 36, minWidth: 44 }
      );
      check(
        "[mobile 390x844] PDP gallery button and ritual add CTA have usable touch targets",
        pdpTouch.ok,
        pdpTouch.results
      );
      await page.focus("#pdpGalleryOpen");
      await page.click("#pdpGalleryOpen");
      await page.waitForSelector("#imageLightboxModal[open] #lightboxImage", {
        visible: true,
        timeout: 5000
      });
      await page.click("#imageLightboxModal .lightbox-close");
      await page.waitForFunction(() => !document.querySelector("#imageLightboxModal[open]"));
      const afterLightboxClose = await readDrawerAndFocus(page);
      check(
        "[mobile 390x844] closing #imageLightboxModal restores focus to #pdpGalleryOpen",
        afterLightboxClose.activeId === "pdpGalleryOpen" && afterLightboxClose.activeVisible,
        afterLightboxClose
      );
      const expectedCount = await page.evaluate(
        () => document.querySelectorAll('#pdpRitualSection input[type="checkbox"]:checked').length
      );
      await page.evaluate(() => {
        document
          .querySelector("#pdpRitualSection .pdp-ritual-add-btn")
          ?.scrollIntoView({ behavior: "instant", block: "center" });
      });
      await sleep(50);
      await page.click("#pdpRitualSection .pdp-ritual-add-btn");
      await waitForDrawerOpen(page);
      const ritualState = await readDrawerAndFocus(page);
      check(
        "[mobile 390x844] PDP ritual add opens #yl-cart-drawer with all checked items and focus inside",
        ritualState.drawerOpen &&
          ritualState.itemCount === expectedCount &&
          ritualState.focusInDrawer,
        { expectedCount, ritualState }
      );
      await close();
    }

    {
      // 5c. Search modal opt-out inline mode on mobile in Spanish (?lang=es)
      const { page, close } = await openPage(browser, baseUrl, "/shop.html?lang=es", {
        mobile: "iphone"
      });
      await page.waitForFunction(
        () => window.YL_TRANSLATOR && window.YL_TRANSLATOR.getCurrentLanguage() === "es",
        { timeout: 10000 }
      );
      const esShopOverflow = await measureHorizontalOverflow(page);
      check(
        "[mobile 390x844 ?lang=es] shop.html has zero horizontal overflow",
        !esShopOverflow.hasOverflow,
        esShopOverflow
      );
      const triggerTouch = await inspectTouchControls(page, ["#globalSearchTrigger"], {
        minHeight: 36,
        minWidth: 36
      });
      check(
        "[mobile 390x844 ?lang=es] #globalSearchTrigger has usable touch target",
        triggerTouch.ok,
        triggerTouch.results
      );
      await page.click("#globalSearchTrigger");
      await page.waitForSelector("#global-search-modal[open]", { visible: true, timeout: 5000 });
      await page.type("#globalSearchInput", "Salve");
      const addSel =
        "#globalSearchResultsList .search-add-btn.yl-add-item:not(.search-variant-trigger)";
      await page.waitForSelector(addSel, { visible: true, timeout: 5000 });
      const searchTouch = await inspectTouchControls(page, ["#globalSearchInput", addSel], {
        minHeight: 36,
        minWidth: 44
      });
      check(
        "[mobile 390x844 ?lang=es] search input and add button have usable touch targets",
        searchTouch.ok,
        searchTouch.results
      );
      await page.click(addSel);
      await sleep(200);
      const searchState = await page.evaluate((sel) => {
        const modal = document.getElementById("global-search-modal");
        const btn = document.querySelector(sel);
        return {
          modalOpen: !!modal && modal.hasAttribute("open"),
          btnAdded: !!btn && btn.classList.contains("is-added"),
          btnText: btn ? btn.textContent.trim() : ""
        };
      }, addSel);
      const drawerState = await readDrawerAndFocus(page);
      const modalOverflow = await measureHorizontalOverflow(page);
      const expectedSpanishAdded = ES["cart.upsellAdded"] || "Agregado";
      check(
        `[mobile 390x844 ?lang=es] search add keeps modal open, shows Spanish confirmation ("${expectedSpanishAdded}"), persists item, keeps drawer closed, and has zero overflow`,
        searchState.modalOpen &&
          searchState.btnAdded &&
          searchState.btnText.includes(expectedSpanishAdded) &&
          drawerState.itemCount === 1 &&
          !drawerState.drawerOpen &&
          !modalOverflow.hasOverflow,
        { expectedSpanishAdded, searchState, drawerState, modalOverflow }
      );
      if (SCREENSHOT_DIR) {
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile-search-es-added.png") });
      }
      await close();
    }

    {
      // 5d. Apothecary quiz modal -> Cart drawer on mobile
      const { page, close } = await openPage(browser, baseUrl, "/shop.html", { mobile: "iphone" });
      await page.waitForSelector("#open-apothecary-quiz-btn", { visible: true, timeout: 10000 });
      await page.evaluate(() => {
        document
          .getElementById("open-apothecary-quiz-btn")
          ?.scrollIntoView({ behavior: "instant", block: "center" });
      });
      await sleep(50);
      const quizTriggerTouch = await inspectTouchControls(page, ["#open-apothecary-quiz-btn"], {
        minHeight: 36,
        minWidth: 44
      });
      check(
        "[mobile 390x844] #open-apothecary-quiz-btn has usable touch target",
        quizTriggerTouch.ok,
        quizTriggerTouch.results
      );
      await page.click("#open-apothecary-quiz-btn");
      await page.waitForSelector("#apothecary-quiz-modal[open]", { visible: true, timeout: 10000 });
      for (let i = 0; i < 4; i++) {
        const done = await page.evaluate(
          () => !!document.querySelector("#quiz-results-container .quiz-rec-add")
        );
        if (done) break;
        await sleep(400);
        await page.evaluate(() => {
          const step = [...document.querySelectorAll("#apothecary-quiz-modal .quiz-step")].find(
            (s) => s.getClientRects().length > 0
          );
          const radio = step && step.querySelector('input[type="radio"]');
          if (radio) radio.click();
          const fwd = step && step.querySelector(".quiz-forward");
          if (fwd && !fwd.hidden) fwd.click();
        });
        await sleep(300);
      }
      await page.waitForSelector("#quiz-results-container .quiz-rec-add", {
        visible: true,
        timeout: 5000
      });
      await sleep(400);
      await page.evaluate(() => {
        const radio = document.querySelector(
          '#quiz-results-container .quiz-rec-variants input[type="radio"]:not(:disabled)'
        );
        if (radio) radio.click();
      });
      await page.waitForSelector("#quiz-results-container .quiz-rec-add.yl-add-item", {
        visible: true,
        timeout: 5000
      });
      await page.click("#quiz-results-container .quiz-rec-add.yl-add-item");
      await waitForDrawerOpen(page);
      const quizOpen = await page.evaluate(
        () => !!document.querySelector("#apothecary-quiz-modal[open]")
      );
      const state = await readDrawerAndFocus(page);
      const quizOverflow = await measureHorizontalOverflow(page);
      check(
        "[mobile 390x844] quiz modal add closes dialog, opens cart drawer with focus inside, and has zero overflow",
        !quizOpen &&
          state.drawerOpen &&
          state.itemCount === 1 &&
          state.focusInDrawer &&
          !quizOverflow.hasOverflow,
        { quizOpen, state, quizOverflow }
      );
      await close();
    }
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }

  console.log(`\nmodal-cart-handoff.browser.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
