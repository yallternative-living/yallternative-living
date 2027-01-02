/**
 * @fileoverview The shop and the product page after the live audit of
 * 2026-12-11, in a real browser:
 *
 *   1. Back changed the address and left the products where they were;
 *   2. gift sets with no match shimmered for ever, like a page still loading;
 *   3. a fourth Compare was refused without a word;
 *   4. a quiz match that is a gift set linked to the whole list of sets;
 *   5. "Add All to Cart" quoted the size the page opened with after another
 *      was picked in the sticky bar, and so did the photo viewer;
 *   6. a sold-out product stayed in its own "Complete the Ritual", and in
 *      everyone else's;
 *   7. selling out left two "Sold Out" bars on a phone.
 *
 * /api/* is answered here; nothing leaves the machine.
 *
 * Run: node scripts/shop-pdp-live-audit.browser.test.js
 */

const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const CATALOG = require("../assets/data/products.json");

let passed = 0;
const errors = [];
function check(desc, ok, got) {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    errors.push(desc);
    console.error(`  ✗ ${desc}${got === undefined ? "" : " -- got " + JSON.stringify(got)}`);
  }
}

async function newPage(browser, base, { soldOut = [], width = 1200, height = 800 } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.origin !== base) return req.abort();
    if (!url.pathname.startsWith("/api/")) return req.continue();
    const products = {};
    CATALOG.products.forEach((p) => {
      if (typeof p.stock !== "number") return;
      products[p.id] = { tracked: true, available: soldOut.includes(p.id) ? 0 : p.stock };
    });
    const known = url.pathname === "/api/inventory";
    return req.respond({
      status: known ? 200 : 503,
      contentType: "application/json",
      body: JSON.stringify(known ? { products } : {})
    });
  });
  page.visit = async (url) => {
    await page.goto(base + url, { waitUntil: "load" });
    await page.waitForFunction(() => Boolean(window.YLCart));
  };
  page.sold = (id) =>
    page.waitForFunction(
      (pid) => window.YL_PRODUCTS.products.find((p) => p.id === pid).stock === 0,
      { timeout: 5000 },
      id
    );
  return page;
}

const gridIds = (page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll("#shopGrid .card[data-id]")).map((c) =>
      c.getAttribute("data-id")
    )
  );

const ritual = async (page, sel) => {
  await page.evaluate((s) => {
    const el = document.querySelector(s);
    if (el && !el._ylRitualInit) el.scrollIntoView({ behavior: "instant", block: "center" });
  }, sel);
  await page
    .waitForFunction(
      (s) => Boolean(document.querySelector(s)?._ylRitualInit),
      { timeout: 3000 },
      sel
    )
    .catch(() => {});
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    return {
      shown: el.getBoundingClientRect().height > 0,
      ids: Array.from(el.querySelectorAll(".pdp-ritual-item")).map((i) =>
        i.getAttribute("data-product-id")
      ),
      first: el.querySelector(".pdp-ritual-item-price").textContent.trim(),
      total: el.querySelector(".pdp-ritual-total-price").textContent.trim(),
      button: el.querySelector(".ritual-btn-price").textContent.trim(),
      freeShipping: !el.querySelector(".pdp-ritual-shipping-badge").hidden
    };
  }, sel);
};

async function run() {
  const server = createStaticServer(ROOT);
  await listenLoopback(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await launchBrowser();

  try {
    console.log("\nBack returns the products, not just the address");
    let page = await newPage(browser, base);
    await page.visit("/shop.html");
    const all = await gridIds(page);
    // The header menu's links: each is a history entry, a filter pill is not.
    await page.evaluate(() => (window.location.hash = "soaks"));
    await page.waitForFunction(
      (n) => document.querySelectorAll("#shopGrid .card[data-id]").length < n,
      {},
      all.length
    );
    const soaks = await gridIds(page);
    const soakUrl = page.url();
    check("subject: the Soaks filter narrows the grid", soaks.length > 0, soaks);
    await page.evaluate(() => (window.location.hash = "salves"));
    await page.waitForFunction(() => /salves/.test(window.location.href));
    await page.waitForFunction(
      (ids) =>
        document.querySelector("#shopGrid .card[data-id]").getAttribute("data-id") !== ids[0],
      {},
      soaks
    );
    await page.evaluate(() => window.history.back());
    await page.waitForFunction((u) => window.location.href === u, {}, soakUrl);
    const back = await gridIds(page);
    check("Back from Salves shows the soaks again", back.join() === soaks.join(), back);
    const pressed = await page.evaluate(() =>
      document.querySelector('#filterRow [aria-pressed="true"]').getAttribute("data-filter")
    );
    check("...with Soaks pressed", pressed === "soaks", pressed);

    console.log("\nGift sets with nothing to show say so");
    await page.visit("/shop.html?category=gift-sets&q=zzzzqqq");
    const empty = await page.evaluate(() => {
      const el = document.querySelector("#shopGrid .yl-no-results");
      return el ? el.textContent : document.getElementById("shopGrid").innerHTML.slice(0, 80);
    });
    check(
      "the panel says nothing matched",
      /No Apothecary Items Found/.test(empty) && /matched that search/i.test(empty),
      empty
    );

    console.log("\nA link that searches");
    for (const [q, id] of [
      ["soak", "lavender-soak"],
      ["lavanda", "lavender-soak"]
    ]) {
      await page.visit("/shop.html?q=" + q);
      const found = await gridIds(page);
      check(
        `?q=${q} opens on its results, not the whole shop`,
        found.includes(id) && found.length < 12,
        found
      );
    }

    console.log("\nCompare says it is full");
    await page.visit("/shop.html");
    await page.evaluate(() => {
      const btns = document.querySelectorAll("#shopGrid .card-compare-btn");
      for (let i = 0; i < 4; i++) btns[i].click();
    });
    const full = await page.evaluate(() => ({
      on: document.querySelectorAll("#shopGrid .card-compare-btn.is-comparing").length,
      said: document.querySelector(".yl-compare-bar-summary").textContent
    }));
    check("three stay picked", full.on === 3, full);
    check("and the fourth is told why", /3 is the most/.test(full.said), full.said);

    console.log("\nA gift-set link opens that set");
    const setId = CATALOG.bundles[CATALOG.bundles.length - 1].id;
    await page.visit("/shop.html#set-" + setId);
    await page.waitForFunction(
      () =>
        document.activeElement.hasAttribute("data-bundle-id") &&
        document.activeElement.getBoundingClientRect().top < window.innerHeight,
      { timeout: 5000 }
    );
    const focused = await page.evaluate(() =>
      document.activeElement.getAttribute("data-bundle-id")
    );
    check("focus and view are on it", focused === setId, focused);
    await page.browserContext().close();

    console.log("\nThe ritual quotes the size on screen");
    /* Any in-stock product with a ritual and a dearer second size will do; the
       hand scrub was this subject until it went down to one size (2026-12-11). */
    const scrub = CATALOG.products.find((p) => p.id === "backroad-soak");
    const bigger = scrub.variants.options.find((o) => o.priceDelta > 0);
    const want = "$" + (scrub.price + bigger.priceDelta);
    page = await newPage(browser, base, { width: 390, height: 844 });
    await page.visit("/products/backroad-soak.html");
    const before = await ritual(page, "#pdpRitualSection");
    check("subject: it opens at the base price", before.first === "$" + scrub.price, before);
    await page.waitForFunction(
      () => Boolean(document.getElementById("pdpStickyBar")?._ylStickyInit),
      { timeout: 3000 }
    );
    await page.evaluate((label) => {
      const trigger = document.getElementById("pdpStickyVariantTrigger");
      if (trigger) trigger.click();
      const radio = Array.from(
        document.querySelectorAll('#pdpStickyVariantSheet input[type="radio"]')
      ).find((r) => r.value === label);
      if (radio) radio.click();
    }, bigger.label);
    const after = await ritual(page, "#pdpRitualSection");
    check("the sticky bar's size reprices this item", after.first === want, after);
    const money = (t) => Number(t.replace("$", ""));
    check(
      "and the total and the button with it",
      money(after.total) === money(before.total) + bigger.priceDelta &&
        after.button === after.total,
      after
    );
    await page.evaluate(() => document.querySelector("#pdpRitualAddBtn").click());
    const subtotal = await page.evaluate(() =>
      window.YLCart.items().reduce(
        (sum, i) => sum + (i.price + (Number(i.variantDelta) || 0)) * i.qty,
        0
      )
    );
    check("the cart holds what the button quoted", subtotal === money(after.button), subtotal);

    await page.evaluate(() => window.YLCart.close());
    await page.evaluate(() => document.querySelector(".pdp-media img, #pdpMainImage").click());
    await page.waitForSelector("#imageLightboxModal[open] #lightboxImage", { timeout: 5000 });
    const lightboxState = await page.evaluate(() => ({
      open: !!document.querySelector("#imageLightboxModal[open]"),
      hasRitualWrap: !!document.getElementById("lightboxRitualWrap"),
      hasModalRitual: !!document.getElementById("modalRitualSection")
    }));
    check(
      "the photo viewer opens cleanly without a duplicate ritual upsell",
      lightboxState.open && !lightboxState.hasRitualWrap && !lightboxState.hasModalRitual,
      lightboxState
    );
    await page.browserContext().close();

    console.log("\nA sold-out product leaves the ritual");
    page = await newPage(browser, base, { soldOut: ["hand-scrub"], width: 375, height: 667 });
    await page.visit("/products/hand-scrub.html");
    await page.sold("hand-scrub");
    const own = await ritual(page, "#pdpRitualSection");
    check("its own page offers no ritual", own && own.shown === false, own);

    await page.evaluate(() =>
      document
        .querySelector(".pdp-actions .pdp-cta-btn")
        .scrollIntoView({ behavior: "instant", block: "center" })
    );
    await page
      .waitForFunction(
        () => !document.getElementById("pdpStickyBar").classList.contains("is-visible"),
        { timeout: 3000 }
      )
      .catch(() => {});
    const doubled = await page.evaluate(() =>
      document.getElementById("pdpStickyBar").classList.contains("is-visible")
    );
    check("the bar leaves when the page's own button is in view", doubled === false, doubled);

    await page.visit("/products/frankincense-salve.html");
    await page.sold("hand-scrub");
    const partner = await ritual(page, "#pdpRitualSection");
    check(
      "a page it was paired with drops it and keeps the rest",
      partner.shown && partner.ids.join() === "frankincense-salve,miracle-balm",
      partner
    );
    await page.browserContext().close();
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }

  console.log(`\nshop-pdp-live-audit.browser.test.js: ${passed} passed, ${errors.length} failed`);
  if (errors.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
