/**
 * @fileoverview Mobile (375x667) Puppeteer browser suite for the free pocket salve
 * promotion in the cart drawer (assets/js/cart.js).
 *
 * Verifies interactive mobile flows end to end:
 *  - Reaching the $60 free-gift threshold renders the formula picker, allergen chips,
 *    ingredients disclosure, and decline control without horizontal overflow.
 *  - Switching salve formulas updates allergen chips, ingredients disclosure,
 *    localStorage persistence, focus retention, and aria-live announcements.
 *  - Toggling the collapsible <details class="yl-cart-gift-ing"> disclosure opens/closes.
 *  - Reloading the page restores the persisted formula and opt-out state.
 *  - Clicking Checkout sends synchronized freeGiftId / free_gift_id or
 *    freeGiftOptOut / free_gift_opt_out fields to POST /api/checkout.
 *  - Declining and restoring toggle controls, focus, and live-region announcements.
 *  - Uncrossing below $60 removes the free gift row cleanly.
 *  - Marking all configured salve options sold out suppresses the free gift row.
 *
 * Auto-discovered by scripts/run-integration-tests.js (*.browser.test.js) and
 * excluded from scripts/run-unit-tests.js.
 *
 * Run: node scripts/free-salve-promo.browser.test.js
 */

const path = require("path");
const puppeteer = require("puppeteer");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const VIEWPORT = {
  width: 375,
  height: 667,
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true
};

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

async function waitForDrawerOpen(page) {
  await page.evaluate(() => {
    window.YLCart.open();
  });
  await page.waitForFunction(
    () => {
      const d = document.getElementById("yl-cart-drawer");
      return d && (d.matches(":popover-open") || d.classList.contains("open"));
    },
    { timeout: 5000 }
  );
  await new Promise((r) => setTimeout(r, 120));
}

async function waitForCartReady(page) {
  await page.waitForFunction(
    () =>
      window.YLCart &&
      typeof window.YLCart.addItem === "function" &&
      window.YL_PRODUCTS &&
      Array.isArray(window.YL_PRODUCTS.products) &&
      window.YL_PRODUCTS.products.length > 0,
    { timeout: 15000 }
  );
}

async function run() {
  console.log("Running mobile free-salve promo browser suite (375x667)...\n");
  const server = await listenLoopback(createStaticServer(ROOT));
  const base = `http://127.0.0.1:${server.address().port}`;
  const screenshotDir = process.env.FREE_SALVE_SCREENSHOT_DIR || "";

  let browser;
  try {
    browser = await puppeteer.launch({
      headless: "new",
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu"]
    });
    const page = await browser.newPage();
    await page.setViewport(VIEWPORT);

    const consoleErrors = [];
    const pageErrors = [];
    const checkoutPayloads = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(String(err && err.message ? err.message : err));
    });

    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      if (url.startsWith(base + "/api/checkout") && req.method() === "POST") {
        let parsed;
        try {
          parsed = JSON.parse(req.postData() || "null");
        } catch {
          parsed = null;
        }
        checkoutPayloads.push(parsed);
        req
          .respond({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ error: "Checkout intercepted by browser test" })
          })
          .catch(() => {});
        return;
      }
      if (url.startsWith(base + "/api/")) {
        req
          .respond({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ stock: {} })
          })
          .catch(() => {});
        return;
      }
      const local = url.startsWith(base) || url.startsWith("data:");
      (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
    });

    await page.goto(base + "/index.html", { waitUntil: "networkidle2", timeout: 45000 });
    await waitForCartReady(page);

    // Clear storage once at start (not via evaluateOnNewDocument so reload persistence works)
    await page.evaluate(() => {
      localStorage.clear();
      window.YLCart.init({ force: true });
    });

    // Discover a physical product priced < $60 and the configured freeGift options dynamically
    const catalogInfo = await page.evaluate(() => {
      const prods = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      const shop = (window.YL_PRODUCTS && window.YL_PRODUCTS.shop) || {};
      const fg = shop.freeGift || {};
      const threshold = Number(fg.threshold) > 0 ? Number(fg.threshold) : 60;
      const optionIds = Array.isArray(fg.options) ? fg.options : [];
      const optionProducts = optionIds
        .map((id) => prods.find((p) => p && p.id === id))
        .filter((p) => p && !p.comingSoon && p.inStock !== false && p.stock !== 0)
        .map((p) => ({
          id: p.id,
          name: p.name,
          allergens: Array.isArray(p.allergens) ? p.allergens : [],
          ingredients: Array.isArray(p.ingredients)
            ? p.ingredients.map((x) => (typeof x === "string" ? x : x && x.name)).filter(Boolean)
            : []
        }));
      const filler = prods.find(
        (p) =>
          p &&
          p.id !== "yallternative-gift-card" &&
          !p.variants &&
          !p.comingSoon &&
          p.inStock !== false &&
          (p.stock == null || p.stock >= 10) &&
          Number(p.price) >= 10 &&
          Number(p.price) < threshold &&
          !optionIds.includes(p.id)
      );
      return {
        threshold,
        optionProducts,
        filler: filler ? { id: filler.id, name: filler.name, price: Number(filler.price) } : null
      };
    });

    check(
      "catalog exposes >= 2 in-stock free-gift salve options and a physical product under threshold",
      catalogInfo.optionProducts.length >= 2 && catalogInfo.filler !== null,
      JSON.stringify(catalogInfo)
    );
    if (catalogInfo.optionProducts.length < 2 || !catalogInfo.filler) {
      throw new Error("Insufficient catalog products to exercise free-salve promo suite");
    }

    const firstOpt = catalogInfo.optionProducts[0];
    const secondOpt = catalogInfo.optionProducts[1];
    const qtyForThreshold = Math.ceil(catalogInfo.threshold / catalogInfo.filler.price);

    // 1. Add 1 unit (below threshold) -> no free gift line
    await page.evaluate((item) => {
      window.YLCart.addItem({ id: item.id, name: item.name, price: item.price, qty: 1 });
    }, catalogInfo.filler);
    await waitForDrawerOpen(page);

    const belowState = await page.evaluate(() => ({
      hasGiftLine: !!document.querySelector("#yl-cart-items .yl-cart-gift-line"),
      lineCount: document.querySelectorAll("#yl-cart-items .yl-cart-line").length
    }));
    check(
      "375x667: below threshold renders shopper line with no free-gift row",
      belowState.lineCount === 1 && belowState.hasGiftLine === false,
      JSON.stringify(belowState)
    );

    // 2. Click '+' until >= $60 -> free-gift row renders with picker, allergen chips, ingredients
    await page.evaluate(async (targetClicks) => {
      for (let i = 0; i < targetClicks; i++) {
        const inc = document.querySelector('#yl-cart-items [data-cart-action="inc"]');
        if (!inc || inc.disabled) break;
        inc.click();
        await new Promise((r) => setTimeout(r, 30));
      }
    }, qtyForThreshold);

    const aboveState = await page.evaluate(() => {
      const gift = document.querySelector("#yl-cart-items .yl-cart-gift-line");
      const sel = gift ? gift.querySelector('[data-cart-action="free-gift-select"]') : null;
      const tags = gift
        ? Array.from(gift.querySelectorAll(".yl-cart-allergen-tag")).map((el) =>
            el.getAttribute("data-allergen")
          )
        : [];
      const details = gift ? gift.querySelector("details.yl-cart-gift-ing") : null;
      const drawer = document.getElementById("yl-cart-drawer");
      return {
        hasGift: !!gift,
        selectedId: sel ? sel.value : null,
        optionCount: sel ? sel.options.length : 0,
        allergens: tags,
        hasDetails: !!details,
        detailsOpen: details ? details.open : null,
        hasDecline: !!(gift && gift.querySelector('[data-cart-action="decline-free-gift"]')),
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        drawerOverflow: drawer ? drawer.scrollWidth > drawer.clientWidth + 1 : true
      };
    });
    check(
      "375x667: reaching threshold shows free-gift picker, allergen tags, ingredients disclosure, and decline control",
      aboveState.hasGift &&
        aboveState.selectedId === firstOpt.id &&
        aboveState.optionCount >= 2 &&
        aboveState.allergens.length > 0 &&
        aboveState.hasDetails &&
        aboveState.detailsOpen === false &&
        aboveState.hasDecline,
      JSON.stringify(aboveState)
    );
    check(
      "375x667: free-gift row fits within mobile drawer without horizontal overflow",
      !aboveState.docOverflow && !aboveState.drawerOverflow,
      JSON.stringify({
        docOverflow: aboveState.docOverflow,
        drawerOverflow: aboveState.drawerOverflow
      })
    );

    if (screenshotDir) {
      await page.screenshot({
        path: path.join(screenshotDir, "free-salve-mobile-picker.png")
      });
    }

    // 3. Toggle <details class="yl-cart-gift-ing"> disclosure open and closed
    const summarySel = "#yl-cart-items .yl-cart-gift-ing summary";
    await page.click(summarySel);
    const openedDetails = await page.evaluate(() => {
      const d = document.querySelector("#yl-cart-items details.yl-cart-gift-ing");
      return { open: !!(d && d.open), text: d ? d.textContent.trim() : "" };
    });
    check(
      "375x667: clicking Ingredients summary opens disclosure with formula ingredients",
      openedDetails.open === true &&
        firstOpt.ingredients.some((ing) => openedDetails.text.includes(ing)),
      JSON.stringify(openedDetails)
    );
    await page.click(summarySel);
    const closedDetails = await page.evaluate(() => {
      const d = document.querySelector("#yl-cart-items details.yl-cart-gift-ing");
      return !!(d && d.open);
    });
    check("375x667: clicking Ingredients summary again closes disclosure", closedDetails === false);

    // 4. Switch scent on free-gift-select -> verify allergen chip update, ingredients update,
    //    localStorage persistence, focus retention, and aria-live announcement.
    //    Temporarily customize secondOpt's allergens in memory to prove DOM allergen chips re-render.
    await page.evaluate((targetId) => {
      const p = (window.YL_PRODUCTS.products || []).find((x) => x && x.id === targetId);
      if (p) p.allergens = ["tree-nuts", "beeswax"];
      document.querySelectorAll('[aria-live="polite"]').forEach((el) => {
        el.textContent = "";
      });
    }, secondOpt.id);

    await page.select('#yl-cart-items [data-cart-action="free-gift-select"]', secondOpt.id);
    await new Promise((r) => setTimeout(r, 80));

    const switchedState = await page.evaluate(() => {
      const sel = document.querySelector('#yl-cart-items [data-cart-action="free-gift-select"]');
      const tags = Array.from(
        document.querySelectorAll("#yl-cart-items .yl-cart-allergen-tag")
      ).map((el) => el.getAttribute("data-allergen"));
      const details = document.querySelector("#yl-cart-items details.yl-cart-gift-ing");
      const liveText = Array.from(document.querySelectorAll('[aria-live="polite"]'))
        .map((el) => el.textContent.trim())
        .filter(Boolean)
        .join(" | ");
      const activeAction = document.activeElement
        ? document.activeElement.getAttribute("data-cart-action")
        : null;
      return {
        selectedId: sel ? sel.value : null,
        storedId: localStorage.getItem("yl_free_gift_id"),
        allergens: tags,
        detailsText: details ? details.textContent.trim() : "",
        liveText,
        activeAction
      };
    });
    check(
      "375x667: switching scent updates select value, localStorage, and allergen chips",
      switchedState.selectedId === secondOpt.id &&
        switchedState.storedId === secondOpt.id &&
        switchedState.allergens.join(",") === "tree-nuts,beeswax",
      JSON.stringify(switchedState)
    );
    check(
      "375x667: switching scent updates ingredients disclosure for the newly selected formula",
      secondOpt.ingredients.some((ing) => switchedState.detailsText.includes(ing)),
      JSON.stringify(switchedState.detailsText)
    );
    check(
      "375x667: switching scent retains focus on free-gift-select and announces formula name to screen readers",
      switchedState.activeAction === "free-gift-select" &&
        switchedState.liveText.includes(secondOpt.name),
      JSON.stringify({
        activeAction: switchedState.activeAction,
        liveText: switchedState.liveText,
        expectedName: secondOpt.name
      })
    );

    // 5. Reload page -> verify localStorage persists selected formula across reload
    await page.reload({ waitUntil: "networkidle2", timeout: 45000 });
    await waitForCartReady(page);
    await waitForDrawerOpen(page);

    const reloadedSelect = await page.evaluate(() => {
      const sel = document.querySelector('#yl-cart-items [data-cart-action="free-gift-select"]');
      return {
        selectedId: sel ? sel.value : null,
        storedId: localStorage.getItem("yl_free_gift_id")
      };
    });
    check(
      "375x667: selected salve formula persists in localStorage and UI across reload",
      reloadedSelect.selectedId === secondOpt.id && reloadedSelect.storedId === secondOpt.id,
      JSON.stringify(reloadedSelect)
    );

    // 6. Click Checkout -> verify intercepted POST /api/checkout carries freeGiftId & free_gift_id
    checkoutPayloads.length = 0;
    await page.click("#yl-cart-foot .yl-cart-checkout");
    await page.waitForFunction(
      () => {
        const slot = document.querySelector("#yl-cart-foot .yl-cart-error-slot");
        return slot && slot.textContent.trim().length > 0;
      },
      { timeout: 10000 }
    );
    const activePayload = checkoutPayloads[checkoutPayloads.length - 1] || null;
    check(
      "375x667: POST /api/checkout sends selected freeGiftId & free_gift_id (and omits opt-out)",
      !!activePayload &&
        activePayload.freeGiftId === secondOpt.id &&
        activePayload.free_gift_id === secondOpt.id &&
        activePayload.freeGiftOptOut === undefined &&
        activePayload.free_gift_opt_out === undefined,
      JSON.stringify(activePayload)
    );

    // 7. Click decline-free-gift -> declined state, focus on restore, announcement, persistence, checkout payload
    await page.evaluate(() => {
      document.querySelectorAll('[aria-live="polite"]').forEach((el) => {
        el.textContent = "";
      });
    });
    await page.click('#yl-cart-items [data-cart-action="decline-free-gift"]');
    await new Promise((r) => setTimeout(r, 80));

    const declinedState = await page.evaluate(() => {
      const gift = document.querySelector("#yl-cart-items .yl-cart-gift-line");
      const liveText = Array.from(document.querySelectorAll('[aria-live="polite"]'))
        .map((el) => el.textContent.trim())
        .filter(Boolean)
        .join(" | ");
      const activeAction = document.activeElement
        ? document.activeElement.getAttribute("data-cart-action")
        : null;
      return {
        isDeclined: !!(gift && gift.classList.contains("is-declined")),
        hasRestore: !!(gift && gift.querySelector('[data-cart-action="restore-free-gift"]')),
        hasSelect: !!(gift && gift.querySelector('[data-cart-action="free-gift-select"]')),
        storedDecline: localStorage.getItem("yl_decline_free_gift"),
        activeAction,
        liveText
      };
    });
    check(
      "375x667: declining shows declined state + restore button, hides picker, focuses restore, and announces",
      declinedState.isDeclined &&
        declinedState.hasRestore &&
        !declinedState.hasSelect &&
        declinedState.storedDecline === "true" &&
        declinedState.activeAction === "restore-free-gift" &&
        /removed/i.test(declinedState.liveText),
      JSON.stringify(declinedState)
    );

    if (screenshotDir) {
      await page.screenshot({
        path: path.join(screenshotDir, "free-salve-mobile-declined.png")
      });
    }

    // Reload -> declined state persists
    await page.reload({ waitUntil: "networkidle2", timeout: 45000 });
    await waitForCartReady(page);
    await waitForDrawerOpen(page);
    const reloadedDeclined = await page.evaluate(() => {
      const gift = document.querySelector("#yl-cart-items .yl-cart-gift-line");
      return {
        isDeclined: !!(gift && gift.classList.contains("is-declined")),
        storedDecline: localStorage.getItem("yl_decline_free_gift")
      };
    });
    check(
      "375x667: declined free-gift state persists across reload",
      reloadedDeclined.isDeclined && reloadedDeclined.storedDecline === "true",
      JSON.stringify(reloadedDeclined)
    );

    // Click Checkout while declined -> POST /api/checkout sends freeGiftOptOut & free_gift_opt_out
    checkoutPayloads.length = 0;
    await page.click("#yl-cart-foot .yl-cart-checkout");
    await page.waitForFunction(
      () => {
        const slot = document.querySelector("#yl-cart-foot .yl-cart-error-slot");
        return slot && slot.textContent.trim().length > 0;
      },
      { timeout: 10000 }
    );
    const declinedPayload = checkoutPayloads[checkoutPayloads.length - 1] || null;
    check(
      "375x667: POST /api/checkout sends freeGiftOptOut & free_gift_opt_out (and omits freeGiftId) when declined",
      !!declinedPayload &&
        declinedPayload.freeGiftOptOut === true &&
        declinedPayload.free_gift_opt_out === true &&
        declinedPayload.freeGiftId === undefined &&
        declinedPayload.free_gift_id === undefined,
      JSON.stringify(declinedPayload)
    );

    // 8. Click restore-free-gift -> picker returns with previously selected scent, focus on decline, announces
    await page.evaluate(() => {
      document.querySelectorAll('[aria-live="polite"]').forEach((el) => {
        el.textContent = "";
      });
    });
    await page.click('#yl-cart-items [data-cart-action="restore-free-gift"]');
    await new Promise((r) => setTimeout(r, 80));

    const restoredState = await page.evaluate(() => {
      const gift = document.querySelector("#yl-cart-items .yl-cart-gift-line");
      const sel = gift ? gift.querySelector('[data-cart-action="free-gift-select"]') : null;
      const liveText = Array.from(document.querySelectorAll('[aria-live="polite"]'))
        .map((el) => el.textContent.trim())
        .filter(Boolean)
        .join(" | ");
      const activeAction = document.activeElement
        ? document.activeElement.getAttribute("data-cart-action")
        : null;
      return {
        isDeclined: !!(gift && gift.classList.contains("is-declined")),
        selectedId: sel ? sel.value : null,
        storedDecline: localStorage.getItem("yl_decline_free_gift"),
        activeAction,
        liveText
      };
    });
    check(
      "375x667: restoring brings back picker with saved formula, focuses decline, clears opt-out, and announces",
      !restoredState.isDeclined &&
        restoredState.selectedId === secondOpt.id &&
        !restoredState.storedDecline &&
        restoredState.activeAction === "decline-free-gift" &&
        /added back/i.test(restoredState.liveText),
      JSON.stringify(restoredState)
    );

    // 9. Threshold uncrossing below $60 -> free gift row removed cleanly
    await page.evaluate(async () => {
      let guard = 0;
      while (guard < 20 && document.querySelector("#yl-cart-items .yl-cart-gift-line")) {
        const dec = document.querySelector('#yl-cart-items [data-cart-action="dec"]');
        if (!dec || dec.disabled) break;
        dec.click();
        guard++;
        await new Promise((r) => setTimeout(r, 30));
      }
    });
    const uncrossedState = await page.evaluate(() => ({
      hasGift: !!document.querySelector("#yl-cart-items .yl-cart-gift-line"),
      lineCount: document.querySelectorAll("#yl-cart-items .yl-cart-line").length
    }));
    check(
      "375x667: lowering quantity below threshold removes free-gift row cleanly",
      uncrossedState.hasGift === false && uncrossedState.lineCount === 1,
      JSON.stringify(uncrossedState)
    );

    // 10. All configured salve options sold out -> suppresses free gift row at $60+
    await page.evaluate(async () => {
      const inc = document.querySelector('#yl-cart-items [data-cart-action="inc"]');
      if (inc) inc.click();
      await new Promise((r) => setTimeout(r, 40));
      const shop = (window.YL_PRODUCTS && window.YL_PRODUCTS.shop) || {};
      const optIds = (shop.freeGift && shop.freeGift.options) || [];
      (window.YL_PRODUCTS.products || []).forEach((p, idx) => {
        if (!p || !optIds.includes(p.id)) return;
        if (idx % 3 === 0) p.stock = 0;
        else if (idx % 3 === 1) p.inStock = false;
        else p.comingSoon = true;
      });
      window.YLCart.render();
    });
    const soldOutState = await page.evaluate(() => ({
      hasGift: !!document.querySelector("#yl-cart-items .yl-cart-gift-line"),
      lineCount: document.querySelectorAll("#yl-cart-items .yl-cart-line").length
    }));
    check(
      "375x667: all configured salve options sold out suppresses free-gift row even above threshold",
      soldOutState.hasGift === false && soldOutState.lineCount === 1,
      JSON.stringify(soldOutState)
    );

    check(
      "375x667: zero console errors during mobile free-salve promo flows",
      consoleErrors.length === 0,
      JSON.stringify(consoleErrors)
    );
    check(
      "375x667: zero uncaught page errors during mobile free-salve promo flows",
      pageErrors.length === 0,
      JSON.stringify(pageErrors)
    );

    await page.close();
  } finally {
    if (browser) await browser.close();
    server.close();
  }

  console.log(`\nfree-salve-promo.browser.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("free-salve-promo.browser.test.js crashed:", err);
  process.exit(1);
});
