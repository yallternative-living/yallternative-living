"use strict";

/**
 * Browser verification for Complete the Ritual inline variant pickers and
 * dynamic pricing across static PDPs and the shop quick-view modal.
 */

const { launchBrowser } = require("./lib/puppeteer-launch.js");
const {
  startFixtureStaticServer,
  selectRitualProduct,
  productRoute,
  resolveProductPricing,
  formatCatalogPrice
} = require("./lib/fixture-static-server.js");

let passed = 0;
const failures = [];

function check(label, ok, detail) {
  if (ok) {
    passed++;
    console.log("  PASS", label);
  } else {
    failures.push({ label, detail });
    console.error("  FAIL", label, detail !== undefined ? detail : "");
  }
}

async function run() {
  const fixtureServer = await startFixtureStaticServer();
  const base = fixtureServer.baseUrl;
  const { catalog } = fixtureServer;
  const ritual = selectRitualProduct(catalog, {
    minBuyablePairs: 2,
    requireAllPairsMultiVariant: true,
    requirePairWithPositiveDelta: true
  });
  const anchor = ritual.product;
  const pricedPair = ritual.pairs.find((p) =>
    resolveProductPricing(p).options.some((o) => o.priceDelta > 0)
  );
  const otherPair = ritual.pairs.find((p) => p.id !== pricedPair.id);
  const pricedPairPricing = resolveProductPricing(pricedPair);
  const pricedDefaultOpt = pricedPairPricing.defaultOption;
  const pricedUpgradeOpt = pricedPairPricing.options.find((o) => o.priceDelta > 0);
  const otherPairPricing = resolveProductPricing(otherPair);
  const otherAltOpt =
    otherPairPricing.options.find((o) => o.label !== otherPairPricing.defaultOption.label) ||
    otherPairPricing.defaultOption;

  const expectedInitialTotal = formatCatalogPrice(ritual.total);
  const expectedUpgradedTotalNum =
    Math.round(
      (ritual.total +
        (otherAltOpt.priceDelta - otherPairPricing.defaultOption.priceDelta) +
        (pricedUpgradeOpt.priceDelta - pricedDefaultOpt.priceDelta)) *
        100
    ) / 100;
  const expectedUpgradedTotal = formatCatalogPrice(expectedUpgradedTotalNum);
  const expectedUncheckedTotal = formatCatalogPrice(
    Math.round((expectedUpgradedTotalNum - pricedUpgradeOpt.unitPrice) * 100) / 100
  );

  const browser = await launchBrowser();

  try {
    // 1. Static PDP ritual variant pickers
    console.log(`\n1. Static PDP ritual variant pickers (${ritual.route})`);
    const bugPage = await browser.newPage();
    await bugPage.setViewport({ width: 1280, height: 900 });
    await bugPage.goto(`${base}${ritual.route}`, { waitUntil: "networkidle2" });

    const bugInitial = await bugPage.evaluate((pricedId) => {
      const sec = document.getElementById("pdpRitualSection");
      const tiles = Array.from(sec.querySelectorAll(".pdp-ritual-item"));
      return {
        outerTags: tiles.map((t) => t.tagName),
        nativeSelects: sec.querySelectorAll("select").length,
        selectIds: Array.from(sec.querySelectorAll(".pdp-ritual-variant-group")).map((s) =>
          s.getAttribute("data-product-id")
        ),
        total: sec.querySelector("#pdpRitualTotalPrice").textContent.trim(),
        btnPrice: sec.querySelector(".ritual-btn-price").textContent.trim(),
        soakPrice: sec
          .querySelector(`.pdp-ritual-item[data-product-id="${pricedId}"] .pdp-ritual-item-price`)
          .textContent.trim(),
        overflow: document.documentElement.scrollWidth > window.innerWidth
      };
    }, pricedPair.id);

    check(
      "all ritual tiles use non-label DIV wrappers and zero native <select>",
      bugInitial.outerTags.length === ritual.pairs.length + 1 &&
        bugInitial.outerTags.every((t) => t === "DIV") &&
        bugInitial.nativeSelects === 0,
      bugInitial
    );
    check(
      "paired multi-variant tiles render inline radio pill groups",
      bugInitial.selectIds.join(",") === ritual.pairs.map((p) => p.id).join(","),
      bugInitial.selectIds
    );
    check(
      `initial Selected Total is ${expectedInitialTotal} and ${pricedPair.id} tile is ${pricedDefaultOpt.formattedPrice}`,
      bugInitial.total === expectedInitialTotal &&
        bugInitial.soakPrice === pricedDefaultOpt.formattedPrice,
      bugInitial
    );
    check(
      "no horizontal overflow at 1280px desktop",
      bugInitial.overflow === false,
      bugInitial.overflow
    );

    // Clicking an inline pill must not uncheck its checkbox (scroll into view so lazy pdp-ritual.js initializes)
    await bugPage.evaluate(() => {
      document
        .getElementById("pdpRitualSection")
        ?.scrollIntoView({ behavior: "instant", block: "center" });
    });
    await bugPage.waitForFunction(
      () => Boolean(document.getElementById("pdpRitualSection")?._ylRitualInit),
      { timeout: 5000 }
    );
    await bugPage.click(
      `#pdpRitualSection .pdp-ritual-variant-group[data-product-id="${pricedPair.id}"] .pdp-variant-option`
    );
    const stillChecked = await bugPage.$eval(`#ritual-item-${pricedPair.id}`, (cb) => cb.checked);
    check(
      "clicking inline variant pill does not uncheck the tile checkbox",
      stillChecked === true,
      stillChecked
    );

    // Select alternate option on otherPair + upgraded option on pricedPair
    await bugPage.evaluate(
      (otherId, otherVal, pricedId, pricedVal) => {
        const kc = Array.from(
          document.querySelectorAll(
            `#pdpRitualSection .pdp-ritual-variant-group[data-product-id="${otherId}"] .pdp-ritual-variant-radio`
          )
        ).find((r) => r.value === otherVal);
        if (kc) kc.click();
        const soak = Array.from(
          document.querySelectorAll(
            `#pdpRitualSection .pdp-ritual-variant-group[data-product-id="${pricedId}"] .pdp-ritual-variant-radio`
          )
        ).find((r) => r.value === pricedVal);
        if (soak) soak.click();
      },
      otherPair.id,
      otherAltOpt.label,
      pricedPair.id,
      pricedUpgradeOpt.label
    );

    const bugUpgraded = await bugPage.evaluate((pricedId) => {
      const sec = document.getElementById("pdpRitualSection");
      return {
        soakPrice: sec
          .querySelector(`.pdp-ritual-item[data-product-id="${pricedId}"] .pdp-ritual-item-price`)
          .textContent.trim(),
        soakDataPrice: sec.querySelector(`#ritual-item-${pricedId}`).getAttribute("data-price"),
        total: sec.querySelector("#pdpRitualTotalPrice").textContent.trim(),
        btnPrice: sec.querySelector(".ritual-btn-price").textContent.trim()
      };
    }, pricedPair.id);
    check(
      `selecting ${pricedUpgradeOpt.label} (+$${pricedUpgradeOpt.priceDelta}) updates ${pricedPair.id} tile to ${pricedUpgradeOpt.formattedPrice} and total/button to ${expectedUpgradedTotal}`,
      bugUpgraded.soakPrice === pricedUpgradeOpt.formattedPrice &&
        bugUpgraded.soakDataPrice === pricedUpgradeOpt.unitPrice.toFixed(2) &&
        bugUpgraded.total === expectedUpgradedTotal &&
        bugUpgraded.btnPrice === expectedUpgradedTotal,
      bugUpgraded
    );

    // Add All to Cart and inspect YLCart lines
    await bugPage.click("#pdpRitualAddBtn");
    const cartLines = await bugPage.evaluate(() => window.YLCart.items());
    const keychainLine = cartLines.find((i) => i.id === otherPair.id);
    const soakLine = cartLines.find((i) => i.id === pricedPair.id);
    check(
      `cart carries chosen ${otherPair.variants.name} for ${otherPair.id}`,
      Boolean(
        keychainLine &&
        keychainLine.variantName === otherPair.variants.name &&
        keychainLine.variantLabel === otherAltOpt.label &&
        keychainLine.variantDelta === otherAltOpt.priceDelta
      ),
      keychainLine
    );
    check(
      `cart carries ${pricedUpgradeOpt.label} with base price ${formatCatalogPrice(pricedPairPricing.basePrice)} and variantDelta ${pricedUpgradeOpt.priceDelta} (no double-apply)`,
      Boolean(
        soakLine &&
        soakLine.variantName === pricedPair.variants.name &&
        soakLine.variantLabel === pricedUpgradeOpt.label &&
        soakLine.price === pricedPairPricing.basePrice &&
        soakLine.variantDelta === pricedUpgradeOpt.priceDelta
      ),
      soakLine
    );
    const cartSubtotal = await bugPage.evaluate(() =>
      window.YLCart.items().reduce(
        (sum, i) => sum + (i.price + (Number(i.variantDelta) || 0)) * i.qty,
        0
      )
    );
    check(
      `cart subtotal equals ${expectedUpgradedTotal}`,
      Math.abs(cartSubtotal - expectedUpgradedTotalNum) < 0.01,
      cartSubtotal
    );

    // Unchecking a tile dims and disables its inline radio group
    await bugPage.evaluate(() => window.YLCart.close());
    await new Promise((r) => setTimeout(r, 350));
    await bugPage.click(`#ritual-item-${pricedPair.id}`);
    const uncheckedState = await bugPage.evaluate((pricedId) => {
      const tile = document.querySelector(`.pdp-ritual-item[data-product-id="${pricedId}"]`);
      const group = tile.querySelector(".pdp-ritual-variant-group");
      return {
        isCheckedClass: tile.classList.contains("is-checked"),
        groupDisabled: group ? group.disabled : false,
        total: document.getElementById("pdpRitualTotalPrice").textContent.trim()
      };
    }, pricedPair.id);
    check(
      `unchecking ritual tile removes is-checked, disables inline radio group, and updates total to ${expectedUncheckedTotal}`,
      uncheckedState.isCheckedClass === false &&
        uncheckedState.groupDisabled === true &&
        uncheckedState.total === expectedUncheckedTotal,
      uncheckedState
    );

    // Mobile 390px viewport check (overflow + >=44px touch height)
    await bugPage.setViewport({ width: 390, height: 844 });
    await bugPage.click(`#ritual-item-${pricedPair.id}`);
    const mobileMetrics = await bugPage.evaluate(() => {
      const pills = Array.from(
        document.querySelectorAll("#pdpRitualSection .pdp-ritual-variant-group .pdp-variant-option")
      );
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        minPillHeight: Math.min(...pills.map((p) => p.getBoundingClientRect().height))
      };
    });
    check(
      "390px mobile viewport has zero horizontal overflow and >=44px pill height",
      mobileMetrics.overflow === false && mobileMetrics.minPillHeight >= 44,
      mobileMetrics
    );
    await bugPage.close();

    // 2. Two-way PDP sync on multi-variant ritual product
    const pricedPairRoute = productRoute(pricedPair);
    console.log(`\n2. Two-way PDP variant sync (${pricedPairRoute})`);
    const soakPage = await browser.newPage();
    await soakPage.setViewport({ width: 1280, height: 900 });
    await soakPage.goto(`${base}${pricedPairRoute}`, { waitUntil: "networkidle2" });

    // Main PDP radio -> This Item ritual radio (scroll ritual section into view so lazy pdp-ritual.js initializes)
    await soakPage.evaluate((upgradeLabel) => {
      const r = Array.from(
        document.querySelectorAll('.pdp-details .pdp-variant-group input[type="radio"]')
      ).find((el) => el.value === upgradeLabel);
      r.click();
      const sec = document.getElementById("pdpRitualSection");
      if (sec) sec.scrollIntoView({ behavior: "instant", block: "center" });
    }, pricedUpgradeOpt.label);
    await soakPage.waitForFunction(
      () => Boolean(document.getElementById("pdpRitualSection")?._ylRitualInit),
      { timeout: 5000 }
    );
    const syncedFromRadio = await soakPage.evaluate((pricedId) => {
      const checked = document.querySelector(
        `#pdpRitualSection .pdp-ritual-variant-group[data-product-id="${pricedId}"] input[type="radio"]:checked`
      );
      return {
        ritualVal: checked ? checked.value : "",
        ritualPrice: document
          .querySelector(`.pdp-ritual-item[data-product-id="${pricedId}"] .pdp-ritual-item-price`)
          .textContent.trim()
      };
    }, pricedPair.id);
    check(
      `switching main PDP radio to ${pricedUpgradeOpt.label} updates This Item ritual radio and tile price to ${pricedUpgradeOpt.formattedPrice}`,
      syncedFromRadio.ritualVal === pricedUpgradeOpt.label &&
        syncedFromRadio.ritualPrice === pricedUpgradeOpt.formattedPrice,
      syncedFromRadio
    );

    // This Item ritual radio -> Main PDP radio & sticky bar trigger
    await soakPage.evaluate(
      (pricedId, defaultLabel) => {
        const r = Array.from(
          document.querySelectorAll(
            `#pdpRitualSection .pdp-ritual-variant-group[data-product-id="${pricedId}"] input[type="radio"]`
          )
        ).find((el) => el.value === defaultLabel);
        if (r) r.click();
      },
      pricedPair.id,
      pricedDefaultOpt.label
    );
    const syncedFromRitual = await soakPage.evaluate(
      (pricedId) => ({
        radioVal: document.querySelector(
          '.pdp-details .pdp-variant-group input[type="radio"]:checked'
        ).value,
        stickyVal: document
          .querySelector("#pdpStickyVariantTrigger .pdp-sticky-variant-value")
          .textContent.trim(),
        ritualPrice: document
          .querySelector(`.pdp-ritual-item[data-product-id="${pricedId}"] .pdp-ritual-item-price`)
          .textContent.trim()
      }),
      pricedPair.id
    );
    check(
      `switching This Item ritual radio back to ${pricedDefaultOpt.label} updates main PDP radio and sticky bar trigger`,
      syncedFromRitual.radioVal === pricedDefaultOpt.label &&
        syncedFromRitual.stickyVal === pricedDefaultOpt.label &&
        syncedFromRitual.ritualPrice === pricedDefaultOpt.formattedPrice,
      syncedFromRitual
    );
    await soakPage.close();

    // 3. Photo lightbox on non-PDP page (shop.html) stays focused on photos (no #modalRitualSection)
    console.log("\n3. Photo lightbox omits duplicate ritual panel (shop.html)");
    const shopPage = await browser.newPage();
    await shopPage.setViewport({ width: 1280, height: 900 });
    await shopPage.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
    await shopPage.evaluate(
      (imgSrc, prodId) => {
        window.openLightbox([imgSrc], imgSrc, prodId);
      },
      pricedPair.image || anchor.image,
      pricedPair.id
    );
    await shopPage.waitForSelector("#imageLightboxModal[open] #lightboxImage", {
      timeout: 5000
    });

    const lightboxCheck = await shopPage.evaluate(() => ({
      open: Boolean(document.querySelector("#imageLightboxModal[open]")),
      hasRitualWrap: Boolean(document.getElementById("lightboxRitualWrap")),
      hasModalRitual: Boolean(document.getElementById("modalRitualSection"))
    }));
    check(
      "photo lightbox opens cleanly without #lightboxRitualWrap or #modalRitualSection",
      lightboxCheck.open && !lightboxCheck.hasRitualWrap && !lightboxCheck.hasModalRitual,
      lightboxCheck
    );
    await shopPage.close();
  } finally {
    await browser.close();
    await fixtureServer.close();
  }

  console.log(
    `\nritual-variant-pickers.browser.test.js: ${passed} passed, ${failures.length} failed`
  );
  if (failures.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
