/* global window, document */
"use strict";

/**
 * Browser verification for Complete the Ritual inline variant pickers and
 * dynamic pricing across static PDPs and the shop quick-view modal.
 */

const path = require("path");
const puppeteer = require("puppeteer");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");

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
  const server = createStaticServer(ROOT);
  await listenLoopback(server, 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const launchOpts = {
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"]
  };
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  }
  const browser = await puppeteer.launch(launchOpts);

  try {
    // 1. Static PDP: products/bug-spray.html
    console.log("\n1. Static PDP ritual variant pickers (products/bug-spray.html)");
    const bugPage = await browser.newPage();
    await bugPage.setViewport({ width: 1280, height: 900 });
    await bugPage.goto(`${base}/products/bug-spray.html`, { waitUntil: "networkidle2" });

    const bugInitial = await bugPage.evaluate(() => {
      const sec = document.getElementById("pdpRitualSection");
      const tiles = Array.from(sec.querySelectorAll(".pdp-ritual-item"));
      return {
        outerTags: tiles.map((t) => t.tagName),
        selectIds: Array.from(sec.querySelectorAll(".pdp-ritual-variant-select")).map((s) =>
          s.getAttribute("data-product-id")
        ),
        total: sec.querySelector("#pdpRitualTotalPrice").textContent.trim(),
        btnPrice: sec.querySelector(".ritual-btn-price").textContent.trim(),
        soakPrice: sec
          .querySelector('.pdp-ritual-item[data-product-id="backroad-soak"] .pdp-ritual-item-price')
          .textContent.trim(),
        overflow: document.documentElement.scrollWidth > window.innerWidth
      };
    });

    check(
      "all ritual tiles use non-label DIV wrappers",
      bugInitial.outerTags.length === 3 && bugInitial.outerTags.every((t) => t === "DIV"),
      bugInitial.outerTags
    );
    check(
      "paired multi-variant tiles render inline selects",
      bugInitial.selectIds.join(",") === "protection-keychain,backroad-soak",
      bugInitial.selectIds
    );
    check(
      "initial Selected Total is $30 and soak tile is $10",
      bugInitial.total === "$30" && bugInitial.soakPrice === "$10",
      bugInitial
    );
    check(
      "no horizontal overflow at 1280px desktop",
      bugInitial.overflow === false,
      bugInitial.overflow
    );

    // Clicking the inline select must not uncheck its checkbox
    await bugPage.click("#ritual-variant-backroad-soak");
    const stillChecked = await bugPage.$eval("#ritual-item-backroad-soak", (cb) => cb.checked);
    check(
      "clicking inline <select> does not uncheck the tile checkbox",
      stillChecked === true,
      stillChecked
    );

    // Select Black Lava Salt & Rosemary + 24 oz (+$8)
    await bugPage.select(
      "#ritual-variant-protection-keychain",
      "Black Lava Salt & Rosemary (Protect + Purify)"
    );
    await bugPage.select("#ritual-variant-backroad-soak", "24 oz");

    const bugUpgraded = await bugPage.evaluate(() => {
      const sec = document.getElementById("pdpRitualSection");
      return {
        soakPrice: sec
          .querySelector('.pdp-ritual-item[data-product-id="backroad-soak"] .pdp-ritual-item-price')
          .textContent.trim(),
        soakDataPrice: sec.querySelector("#ritual-item-backroad-soak").getAttribute("data-price"),
        total: sec.querySelector("#pdpRitualTotalPrice").textContent.trim(),
        btnPrice: sec.querySelector(".ritual-btn-price").textContent.trim()
      };
    });
    check(
      "selecting 24 oz (+$8) updates soak tile to $18 and total/button to $38",
      bugUpgraded.soakPrice === "$18" &&
        bugUpgraded.soakDataPrice === "18.00" &&
        bugUpgraded.total === "$38" &&
        bugUpgraded.btnPrice === "$38",
      bugUpgraded
    );

    // Add All to Cart and inspect YLCart lines
    await bugPage.click("#pdpRitualAddBtn");
    const cartLines = await bugPage.evaluate(() => window.YLCart.items());
    const keychainLine = cartLines.find((i) => i.id === "protection-keychain");
    const soakLine = cartLines.find((i) => i.id === "backroad-soak");
    check(
      "cart carries chosen Blend for protection-keychain",
      Boolean(
        keychainLine &&
        keychainLine.variantName === "Blend" &&
        keychainLine.variantLabel === "Black Lava Salt & Rosemary (Protect + Purify)" &&
        keychainLine.variantDelta === 0
      ),
      keychainLine
    );
    check(
      "cart carries 24 oz with base price $10 and variantDelta 8 (no double-apply)",
      Boolean(
        soakLine &&
        soakLine.variantName === "Size" &&
        soakLine.variantLabel === "24 oz" &&
        soakLine.price === 10 &&
        soakLine.variantDelta === 8
      ),
      soakLine
    );
    const cartSubtotal = await bugPage.evaluate(() =>
      window.YLCart.items().reduce(
        (sum, i) => sum + (i.price + (Number(i.variantDelta) || 0)) * i.qty,
        0
      )
    );
    check("cart subtotal equals $38", cartSubtotal === 38, cartSubtotal);

    // Unchecking a tile dims and disables its inline select
    await bugPage.evaluate(() => window.YLCart.close());
    await new Promise((r) => setTimeout(r, 350));
    await bugPage.click("#ritual-item-backroad-soak");
    const uncheckedState = await bugPage.evaluate(() => {
      const tile = document.querySelector('.pdp-ritual-item[data-product-id="backroad-soak"]');
      const sel = document.getElementById("ritual-variant-backroad-soak");
      return {
        isCheckedClass: tile.classList.contains("is-checked"),
        selectDisabled: sel.disabled,
        total: document.getElementById("pdpRitualTotalPrice").textContent.trim()
      };
    });
    check(
      "unchecking ritual tile removes is-checked, disables inline select, and updates total to $20",
      uncheckedState.isCheckedClass === false &&
        uncheckedState.selectDisabled === true &&
        uncheckedState.total === "$20",
      uncheckedState
    );

    // Mobile 390px viewport check (overflow + >=44px touch height)
    await bugPage.setViewport({ width: 390, height: 844 });
    await bugPage.click("#ritual-item-backroad-soak");
    const mobileMetrics = await bugPage.evaluate(() => {
      const selects = Array.from(
        document.querySelectorAll("#pdpRitualSection .pdp-ritual-variant-select")
      );
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        minSelectHeight: Math.min(...selects.map((s) => s.getBoundingClientRect().height))
      };
    });
    check(
      "390px mobile viewport has zero horizontal overflow and >=44px select height",
      mobileMetrics.overflow === false && mobileMetrics.minSelectHeight >= 44,
      mobileMetrics
    );
    await bugPage.close();

    // 2. Two-way PDP sync on products/backroad-soak.html
    console.log("\n2. Two-way PDP variant sync (products/backroad-soak.html)");
    const soakPage = await browser.newPage();
    await soakPage.setViewport({ width: 1280, height: 900 });
    await soakPage.goto(`${base}/products/backroad-soak.html`, { waitUntil: "networkidle2" });

    // Main PDP radio -> This Item ritual select
    await soakPage.evaluate(() => {
      const r = Array.from(
        document.querySelectorAll('.pdp-variant-group input[type="radio"]')
      ).find((el) => el.value === "24 oz");
      r.click();
    });
    const syncedFromRadio = await soakPage.evaluate(() => ({
      ritualVal: document.getElementById("ritual-variant-backroad-soak").value,
      ritualPrice: document
        .querySelector('.pdp-ritual-item[data-product-id="backroad-soak"] .pdp-ritual-item-price')
        .textContent.trim()
    }));
    check(
      "switching main PDP radio to 24 oz updates This Item ritual select and tile price to $18",
      syncedFromRadio.ritualVal === "24 oz" && syncedFromRadio.ritualPrice === "$18",
      syncedFromRadio
    );

    // This Item ritual select -> Main PDP radio & sticky bar select
    await soakPage.select("#ritual-variant-backroad-soak", "10 oz");
    const syncedFromRitual = await soakPage.evaluate(() => ({
      radioVal: document.querySelector('.pdp-variant-group input[type="radio"]:checked').value,
      stickyVal: document.querySelector(".pdp-sticky-variant-select").value,
      ritualPrice: document
        .querySelector('.pdp-ritual-item[data-product-id="backroad-soak"] .pdp-ritual-item-price')
        .textContent.trim()
    }));
    check(
      "switching This Item ritual select back to 10 oz updates main PDP radio and sticky bar",
      syncedFromRitual.radioVal === "10 oz" &&
        syncedFromRitual.stickyVal === "10 oz" &&
        syncedFromRitual.ritualPrice === "$10",
      syncedFromRitual
    );
    await soakPage.close();

    // 3. Shop quick-view modal (#modalRitualSection) on non-PDP page (shop.html)
    console.log("\n3. Shop quick-view modal ritual variant pickers (shop.html)");
    const shopPage = await browser.newPage();
    await shopPage.setViewport({ width: 1280, height: 900 });
    await shopPage.goto(`${base}/shop.html`, { waitUntil: "networkidle2" });
    await shopPage.evaluate(() => {
      window.openLightbox(
        ["assets/img/backroad-soak.jpg"],
        "assets/img/backroad-soak.jpg",
        "backroad-soak"
      );
    });
    await shopPage.waitForSelector("#modalRitualSection .pdp-ritual-variant-select", {
      timeout: 5000
    });

    const modalCheck = await shopPage.evaluate(() => {
      const modal = document.getElementById("modalRitualSection");
      const selects = Array.from(modal.querySelectorAll(".pdp-ritual-variant-select"));
      const innerIds = modal.querySelectorAll("[id]").length;
      const innerFors = modal.querySelectorAll("[for]").length;
      return {
        selectPids: selects.map((s) => s.getAttribute("data-product-id")),
        innerIds,
        innerFors,
        initialTotal: modal.querySelector(".pdp-ritual-total-price").textContent.trim()
      };
    });
    check(
      "modal renders inline select on primary multi-variant product with zero inner ids/for attrs",
      modalCheck.selectPids.includes("backroad-soak") &&
        modalCheck.innerIds === 0 &&
        modalCheck.innerFors === 0,
      modalCheck
    );

    // Upgrade primary item in modal from 10 oz to 24 oz (+$8)
    await shopPage.select(
      '#modalRitualSection .pdp-ritual-variant-select[data-product-id="backroad-soak"]',
      "24 oz"
    );
    const modalAfter = await shopPage.evaluate(() => {
      const modal = document.getElementById("modalRitualSection");
      return {
        total: modal.querySelector(".pdp-ritual-total-price").textContent.trim(),
        firstPrice: modal
          .querySelector('.pdp-ritual-item[data-product-id="backroad-soak"] .pdp-ritual-item-price')
          .textContent.trim()
      };
    });
    const toNum = (s) => Number(s.replace("$", ""));
    check(
      "changing modal primary variant updates tile price to $18 and total by +$8",
      modalAfter.firstPrice === "$18" &&
        toNum(modalAfter.total) === toNum(modalCheck.initialTotal) + 8,
      { before: modalCheck.initialTotal, after: modalAfter }
    );

    // Verify sold-out variant option renders disabled in modal selector
    await shopPage.evaluate(() => {
      const p = window.YL_PRODUCTS.products.find((item) => item.id === "backroad-soak");
      if (p && p.variants && p.variants.options && p.variants.options[0]) {
        p.variants.options[0].soldOut = true;
      }
      window.openLightbox(
        ["assets/img/backroad-soak.jpg"],
        "assets/img/backroad-soak.jpg",
        "backroad-soak"
      );
    });
    await shopPage.waitForSelector(
      '#modalRitualSection .pdp-ritual-variant-select[data-product-id="backroad-soak"]',
      { timeout: 5000 }
    );
    const soldOutOpt = await shopPage.evaluate(() => {
      const sel = document.querySelector(
        '#modalRitualSection .pdp-ritual-variant-select[data-product-id="backroad-soak"]'
      );
      const optFirst = sel.options[0];
      return {
        disabled: Boolean(optFirst && optFirst.disabled),
        text: optFirst ? optFirst.textContent : "",
        selectedVal: sel.value
      };
    });
    check(
      "sold-out option 10 oz is disabled with sold-out label and first in-stock 24 oz is pre-selected",
      soldOutOpt.disabled === true &&
        soldOutOpt.text.includes("sold out") &&
        soldOutOpt.selectedVal === "24 oz",
      soldOutOpt
    );
    await shopPage.close();
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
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
