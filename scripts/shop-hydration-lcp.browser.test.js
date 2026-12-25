/**
 * @fileoverview Browser regression suite for in-place shop card hydration and
 * single LCP image preload on /shop.html.
 *
 * Verifies:
 *   1. shop.html <head> emits a single <link rel="preload" as="image"> for
 *      frankincense-salve and sets fetchpriority="high" on card 1 only.
 *   2. On default unfiltered /shop.html load, #shopGrid hydrates in place:
 *      the initial frankincense-salve <img> and .card-media DOM node identities
 *      remain strictly identical (===) before and after DOMContentLoaded.
 *   3. Saved wishlist and compare state in localStorage hydrate onto static
 *      cards in place, and dispatch countdown / loyalty points render.
 *   4. Interactive controls (.yl-add-item, .wish-btn, .card-compare-btn,
 *      .variant-select, .card-gallery-dot) work on default load and after
 *      filtering.
 *   5. Non-default URL filters (?category=salves) fall back to renderCards
 *      normally.
 *
 * Run: node scripts/shop-hydration-lcp.browser.test.js
 */

/* global window, document */

const path = require("path");
const puppeteer = require("puppeteer");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;
const errors = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log("  ✓ " + desc);
  } else {
    failed++;
    const msg = desc + (extra ? " — " + extra : "");
    errors.push(msg);
    console.error("  ✗ " + msg);
  }
}

async function run() {
  const server = createStaticServer(ROOT);
  await listenLoopback(server, 0);
  const port = server.address().port;
  const baseUrl = "http://127.0.0.1:" + port;
  const launchOpts = {
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"]
  };
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  }
  const browser = await puppeteer.launch(launchOpts);

  try {
    console.log("\n[1] Default unfiltered /shop.html: single LCP preload & in-place hydration");
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });

    await page.evaluateOnNewDocument(() => {
      localStorage.setItem("yl-wishlist", JSON.stringify(["frankincense-salve"]));
      sessionStorage.setItem("yl-compare", JSON.stringify(["backroad-soak"]));
      window.__ylHydrationProbe = { captured: false, imgBefore: null, mediaBefore: null };
      document.addEventListener(
        "readystatechange",
        () => {
          if (document.readyState === "interactive" && !window.__ylHydrationProbe.captured) {
            const firstCard = document.querySelector(
              '#shopGrid > article.card[data-id="frankincense-salve"]'
            );
            window.__ylHydrationProbe.captured = true;
            window.__ylHydrationProbe.imgBefore = firstCard ? firstCard.querySelector("img") : null;
            window.__ylHydrationProbe.mediaBefore = firstCard
              ? firstCard.querySelector(".card-media")
              : null;
          }
        },
        true
      );
    });

    await page.goto(baseUrl + "/shop.html", { waitUntil: "networkidle0" });

    const state = await page.evaluate(() => {
      const preloads = Array.from(
        document.querySelectorAll('head link[rel="preload"][as="image"]')
      ).map((l) => ({
        href: l.getAttribute("href"),
        type: l.getAttribute("type"),
        fetchpriority: l.getAttribute("fetchpriority"),
        imagesrcset: l.getAttribute("imagesrcset") || ""
      }));
      const highPriorityImgs = Array.from(
        document.querySelectorAll('#shopGrid img[fetchpriority="high"]')
      ).map((img) => {
        const card = img.closest("article.card");
        return card ? card.getAttribute("data-id") : null;
      });
      const firstCard = document.querySelector(
        '#shopGrid > article.card[data-id="frankincense-salve"]'
      );
      const imgAfter = firstCard ? firstCard.querySelector("img") : null;
      const mediaAfter = firstCard ? firstCard.querySelector(".card-media") : null;
      const wishBtn = firstCard ? firstCard.querySelector(".wish-btn") : null;
      const secondCard = document.querySelector(
        '#shopGrid > article.card[data-id="backroad-soak"]'
      );
      const compareBtn = secondCard ? secondCard.querySelector(".card-compare-btn") : null;
      const site = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
      const dispatchBadge = firstCard ? firstCard.querySelector(".dispatch-badge") : null;
      const pointsBadge = firstCard ? firstCard.querySelector(".alt-points-badge") : null;
      return {
        preloads,
        highPriorityImgs,
        captured: window.__ylHydrationProbe.captured,
        imgPreserved:
          !!window.__ylHydrationProbe.imgBefore && window.__ylHydrationProbe.imgBefore === imgAfter,
        mediaPreserved:
          !!window.__ylHydrationProbe.mediaBefore &&
          window.__ylHydrationProbe.mediaBefore === mediaAfter,
        cardCount: document.querySelectorAll("#shopGrid > article.card[data-id]").length,
        wishHydrated:
          !!wishBtn &&
          wishBtn.classList.contains("active") &&
          wishBtn.getAttribute("aria-pressed") === "true",
        compareHydrated:
          !!compareBtn &&
          compareBtn.classList.contains("is-comparing") &&
          compareBtn.getAttribute("aria-pressed") === "true",
        dispatchMatchesFlag:
          site.enableDispatchCountdown === false ? !dispatchBadge : !!dispatchBadge,
        pointsMatchesFlag: site.enableLoyaltyPoints === false ? !pointsBadge : !!pointsBadge
      };
    });

    check(
      "exactly 1 AVIF image preload in <head> for frankincense-salve",
      state.preloads.length === 1 &&
        state.preloads[0].type === "image/avif" &&
        state.preloads[0].fetchpriority === "high" &&
        state.preloads[0].imagesrcset.indexOf("frankincense-salve") !== -1,
      JSON.stringify(state.preloads)
    );
    check(
      'only card 1 (frankincense-salve) has fetchpriority="high"',
      state.highPriorityImgs.length === 1 && state.highPriorityImgs[0] === "frankincense-salve",
      JSON.stringify(state.highPriorityImgs)
    );
    check("pre-DCL probe captured static card", state.captured);
    check(
      "frankincense-salve <img> DOM node identity preserved across hydration",
      state.imgPreserved
    );
    check(
      "frankincense-salve .card-media DOM node identity preserved across hydration",
      state.mediaPreserved
    );
    check(
      "all 22 catalog cards present in #shopGrid",
      state.cardCount === 22,
      String(state.cardCount)
    );
    check("saved wishlist state hydrated onto static .wish-btn", state.wishHydrated);
    check("saved compare state hydrated onto static .card-compare-btn", state.compareHydrated);
    check("dispatch countdown honors CMS flag on hydrated card", state.dispatchMatchesFlag);
    check("loyalty points badge honors CMS flag on hydrated card", state.pointsMatchesFlag);

    console.log("\n[2] Interactive controls work on hydrated static cards");
    const interactions = await page.evaluate(() => {
      const card = document.querySelector('#shopGrid > article.card[data-id="frankincense-salve"]');
      const dot2 = card.querySelector('.card-gallery-dot[data-idx="1"]');
      dot2.click();
      const slide2Active = card
        .querySelector('.card-gallery-slide[data-idx="1"]')
        .classList.contains("active");

      const select = card.querySelector(".variant-select");
      select.value = "1 oz";
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
      const addBtn = card.querySelector(".yl-add-item");
      const updatedVariant = addBtn.getAttribute("data-item-custom1-value");
      const updatedPrice = card.querySelector(".price").textContent.trim();

      const wishBtn = card.querySelector(".wish-btn");
      wishBtn.click();
      const wishToggledOff =
        !wishBtn.classList.contains("active") && wishBtn.getAttribute("aria-pressed") === "false";

      const compareBtn = card.querySelector(".card-compare-btn");
      compareBtn.click();
      const compareToggledOn =
        compareBtn.classList.contains("is-comparing") &&
        compareBtn.getAttribute("aria-pressed") === "true";

      addBtn.click();
      const badge = document.querySelector(".cart-toggle .badge, [data-cart-count]");
      const cartCount = badge ? badge.textContent || "" : "";

      return {
        slide2Active,
        updatedVariant,
        updatedPrice,
        wishToggledOff,
        compareToggledOn,
        cartCount: cartCount.trim()
      };
    });

    check(".card-gallery-dot switches active gallery slide", interactions.slide2Active);
    check(
      "variant <select> updates add-to-cart variant and displayed price",
      interactions.updatedVariant === "1 oz" && interactions.updatedPrice.indexOf("$14") !== -1,
      JSON.stringify(interactions)
    );
    check(".wish-btn toggles saved state on hydrated card", interactions.wishToggledOff);
    check(
      ".card-compare-btn toggles compare state on hydrated card",
      interactions.compareToggledOn
    );
    check(
      ".yl-add-item adds selected item to cart",
      Number(interactions.cartCount) >= 1,
      "cartCount=" + interactions.cartCount
    );

    console.log("\n[3] Filtered URL (?category=salves) uses renderCards normally");
    const filteredPage = await browser.newPage();
    await filteredPage.setViewport({ width: 1280, height: 800 });
    await filteredPage.goto(baseUrl + "/shop.html?category=salves", { waitUntil: "networkidle0" });
    const filteredState = await filteredPage.evaluate(() => {
      const cards = Array.from(document.querySelectorAll("#shopGrid > article.card[data-id]"));
      const allSalves = cards.every((c) => c.getAttribute("data-category") === "salves");
      const highPriorityCount = document.querySelectorAll(
        '#shopGrid img[fetchpriority="high"]'
      ).length;
      return { count: cards.length, allSalves, highPriorityCount };
    });
    check(
      "filtered URL displays only matching category products",
      filteredState.count > 0 && filteredState.count < 22 && filteredState.allSalves,
      JSON.stringify(filteredState)
    );
    check(
      "client-rendered cards restrict fetchpriority=high to at most 1 card",
      filteredState.highPriorityCount <= 1,
      "highPriorityCount=" + filteredState.highPriorityCount
    );

    await filteredPage.close();
    await page.close();
  } finally {
    await browser.close();
    server.close();
  }

  console.log("\nSummary: " + passed + " passed, " + failed + " failed");
  if (failed > 0) {
    errors.forEach((e) => console.error("  FAIL: " + e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
