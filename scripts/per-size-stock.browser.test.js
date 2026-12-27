/**
 * @fileoverview Browser suite for stock counted per size, on a real product
 * page (products/tank-top.html) driven through the shipped main.js and
 * cart.js.
 *
 * Why this exists: stock was one number per product, so a tee with 4 left
 * across L and 1X showed "Only 4 left" whichever size was selected, let a
 * shopper put 4 L in the cart when the shelf held 1, and had no way to grey
 * out a size that sold out between builds. The rule that fixes it lives in
 * workers/state/stock-units.js and is unit-tested in three suites; this one
 * asks the only question those cannot: does the page a shopper is looking at
 * actually follow the size they pick?
 *
 * No product in the real catalogue is counted per size until the owner
 * enters the counts, so the page's catalogue (assets/js/products-data.js) is
 * patched on the way in to give the tank top per-size counts, exactly the
 * shape scripts/build-site-data.js normalizeOptionStock() bakes, and
 * /api/inventory is answered here.
 *
 *   1. the badge, the quantity cap and the add button follow the selected
 *      size, and re-read when another size is picked
 *   2. two sizes in the cart are capped separately, each by its own count
 *   3. a size the live count has sold out is greyed out, and the selection
 *      moves to a size still on sale
 *   4. every size at zero is the whole product sold out
 *
 * Run: node scripts/per-size-stock.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

const ROOT = path.resolve(__dirname, "..");
const PRODUCT_ID = "tank-top";
const PAGE = "/products/tank-top.html";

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

/* The catalogue the page loads, with the tank top counted per size the way
   the build bakes it. `counts` is `{label: stock}`; sizes it leaves out keep
   the "sold out" switch the real catalogue gives them. */
function patchedCatalogScript(counts) {
  const original = fs.readFileSync(path.join(ROOT, "assets/js/products-data.js"), "utf8");
  return (
    original +
    "\n;(function(){" +
    "var counts=" +
    JSON.stringify(counts) +
    ";var list=(window.YL_PRODUCTS&&window.YL_PRODUCTS.products)||[];" +
    "var p=null;for(var i=0;i<list.length;i++){if(list[i].id===" +
    JSON.stringify(PRODUCT_ID) +
    ")p=list[i];}" +
    "if(!p||!p.variants)return;var total=0;" +
    "p.variants.options.forEach(function(o){" +
    "var n=Object.prototype.hasOwnProperty.call(counts,o.label)?counts[o.label]:0;" +
    "o.stock=n;if(n===0&&!o.soldOut){o.soldOut=true;o.countSoldOut=true;}" +
    "if(!o.soldOut)total+=n;});" +
    "p.stock=total;p.stockByOption=true;window.__perSizePatched=true;})();\n"
  );
}

async function openPdp(browser, base, counts, live, opts = {}) {
  /* A context of its own per page: the first visit registers sw.js, and a
     second page in the same context is then served the catalogue by the
     service worker, past the interception below -- unpatched, so every
     check after the first scenario would be reading a product that is not
     counted per size at all. */
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  if (opts.mobile) {
    await applyPuppeteerMobileViewport(page, opts.mobile === true ? "iphone" : opts.mobile);
  } else {
    await page.setViewport({ width: 1200, height: 900, deviceScaleFactor: 1 });
  }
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
    if (url.startsWith(base + "/assets/js/products-data.js")) {
      req
        .respond({
          status: 200,
          contentType: "application/javascript",
          body: patchedCatalogScript(counts)
        })
        .catch(() => {});
      return;
    }
    if (url.startsWith(base + "/api/inventory")) {
      req
        .respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ products: { [PRODUCT_ID]: live } })
        })
        .catch(() => {});
      return;
    }
    if (url.startsWith(base + "/api/")) {
      req.respond({ status: 200, contentType: "application/json", body: "{}" }).catch(() => {});
      return;
    }
    const local = url.startsWith(base) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });
  await page.goto(base + PAGE, { waitUntil: "networkidle2", timeout: 45000 });
  await page.waitForFunction(() => window.YLCart && typeof window.YLCart.addItem === "function", {
    timeout: 10000
  });
  return page;
}

/** What the shopper sees about stock on the page right now. */
function readPdp(page) {
  return page.evaluate(() => {
    const radios = [
      ...document.querySelectorAll('.pdp-details .pdp-variant-group input[type="radio"]')
    ];
    const add = document.getElementById("pdpAddToCart");
    const qty = document.getElementById("pdpQty");
    const live = document.querySelector(".pdp-details .pdp-live-stock");
    const badges = [...document.querySelectorAll(".pdp-details .stock-badge")]
      .filter((b) => b.id !== "restockProductBadge" && b.offsetParent !== null)
      .map((b) => b.textContent.trim());
    return {
      patched: window.__perSizePatched === true,
      radios: radios.map((r) => ({
        value: r.value,
        checked: r.checked,
        disabled: r.disabled,
        text: (r.closest("label") || r).textContent.replace(/\s+/g, " ").trim()
      })),
      selected: (radios.find((r) => r.checked) || {}).value || null,
      liveBadge: live ? live.textContent.trim() : null,
      badges,
      qtyMax: qty ? qty.getAttribute("max") : null,
      qtyDisabled: qty ? qty.disabled : null,
      addExists: Boolean(add && add.classList.contains("yl-add-item")),
      addMax: add ? add.getAttribute("data-item-max-quantity") : null,
      addVariant: add ? add.getAttribute("data-item-custom1-value") : null,
      soldOutButton: [...document.querySelectorAll(".pdp-actions button[disabled]")].some(
        (b) => b.textContent.trim() === "Sold Out"
      ),
      notify: Boolean(document.querySelector(".pdp-actions .yl-notify-toggle")),
      buyNow: Boolean(document.getElementById("pdpBuyNow"))
    };
  });
}

async function run() {
  const server = await listenLoopback(createStaticServer(ROOT), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });

    console.log("\n1. the page follows the selected size");
    {
      /* Built with L: 2 and 1X: 3; the ledger says L is down to 1. */
      const page = await openPdp(
        browser,
        base,
        { L: 2, "1X": 3 },
        { available: 4, tracked: true, options: { S: 0, M: 0, L: 1, "1X": 3 } }
      );
      await page.waitForSelector(".pdp-details .pdp-live-stock", { timeout: 10000 });
      const first = await readPdp(page);
      check("the page's catalogue was patched to count the tank top per size", first.patched);
      check(
        "the size picker rendered four sizes (absent = failure)",
        first.radios.length === 4,
        JSON.stringify(first.radios)
      );
      check("L is the selected size", first.selected === "L", `selected=${first.selected}`);
      check(
        'the badge reads the selected size\'s live count: "Only 1 left"',
        first.liveBadge === "Only 1 left",
        `badge=${first.liveBadge}`
      );
      check(
        "no second, product-wide stock line is left on the page",
        first.badges.length === 1,
        JSON.stringify(first.badges)
      );
      check(
        "the quantity cap is the selected size's 1, not the product's 4",
        first.qtyMax === "1" && first.addMax === "1",
        `qtyMax=${first.qtyMax} addMax=${first.addMax}`
      );

      await page.click('label[for="pdpVariant3"]');
      await page.waitForFunction(
        () => {
          const b = document.querySelector(".pdp-details .pdp-live-stock");
          return b && b.textContent.trim() === "Only 3 left";
        },
        { timeout: 5000 }
      );
      const second = await readPdp(page);
      check("picking 1X selects it", second.selected === "1X", `selected=${second.selected}`);
      check(
        'the badge re-reads for the new size: "Only 3 left"',
        second.liveBadge === "Only 3 left" && second.badges.length === 1,
        JSON.stringify(second.badges)
      );
      check(
        "the quantity cap follows to 3",
        second.qtyMax === "3" && second.addMax === "3" && second.addVariant === "1X",
        `qtyMax=${second.qtyMax} addMax=${second.addMax} variant=${second.addVariant}`
      );

      console.log("\n2. two sizes in the cart are capped separately");
      await page.evaluate(() => {
        const add = (variantLabel, qty) =>
          window.YLCart.addItem({
            id: "tank-top",
            name: "Tank Top",
            price: 30,
            variantName: "Size",
            variantLabel,
            qty,
            maxQty: 4
          });
        add("1X", 5);
        add("L", 5);
        add("L", 1);
      });
      const lines = await page.evaluate(() =>
        window.YLCart.items().map((it) => [it.id, it.variantLabel, it.qty])
      );
      check(
        "5 of 1X asked for, the 3 it has are in the cart; 6 of L asked for, the 1 it has",
        JSON.stringify(lines) ===
          JSON.stringify([
            ["tank-top", "1X", 3],
            ["tank-top", "L", 1]
          ]),
        JSON.stringify(lines)
      );
      await page.browserContext().close();
    }

    console.log("\n3. a size the live count has sold out");
    {
      const page = await openPdp(
        browser,
        base,
        { L: 2, "1X": 3 },
        { available: 3, tracked: true, options: { S: 0, M: 0, L: 0, "1X": 3 } }
      );
      await page.waitForFunction(
        () => {
          const r = document.getElementById("pdpVariant2");
          return r && r.getAttribute("data-sold-out") === "true";
        },
        { timeout: 10000 }
      );
      const state = await readPdp(page);
      check("scenario 3 is reading the per-size catalogue", state.patched);
      const l = state.radios.find((r) => r.value === "L") || {};
      const lSoldOutAttr = await page.$eval("#pdpVariant2", (el) =>
        el.getAttribute("data-sold-out")
      );
      check(
        "L is marked sold out (selectable for restock alerts) and says sold out",
        l.disabled === false && lSoldOutAttr === "true" && /sold out/i.test(l.text || ""),
        JSON.stringify({ ...l, dataSoldOut: lSoldOutAttr })
      );
      check(
        "the selection moved to 1X, the size still on sale",
        state.selected === "1X",
        `selected=${state.selected}`
      );
      check(
        "the add button now sells 1X, capped at its 3",
        state.addExists && state.addVariant === "1X" && state.addMax === "3",
        `variant=${state.addVariant} max=${state.addMax}`
      );
      check(
        'the badge reads "Only 3 left" and the page is not sold out',
        state.liveBadge === "Only 3 left" && !state.soldOutButton && state.buyNow,
        JSON.stringify({ badge: state.liveBadge, soldOut: state.soldOutButton })
      );

      // Clicking the newly sold-out L switches CTA to variant-scoped restock notify,
      // and clicking back to 1X restores Add to Cart and Buy Now intact.
      await page.click('label[for="pdpVariant2"]');
      const soldToggle = await page.evaluate(() => {
        const notify = document.getElementById("pdpVariantNotifyBtn");
        const add = document.getElementById("pdpAddToCart");
        const buy = document.getElementById("pdpBuyNow");
        const qty = document.querySelector(".pdp-actions .pdp-qty");
        return {
          notifyVisible: Boolean(notify && !notify.hidden),
          notifyVariant: notify ? notify.getAttribute("data-notify-variant") : null,
          addHidden: Boolean(add && add.hidden),
          buyHidden: Boolean(buy && buy.hidden),
          qtyHidden: Boolean(qty && qty.hidden)
        };
      });
      check(
        "selecting sold-out L shows variant-scoped notify button and hides purchase controls",
        soldToggle.notifyVisible &&
          soldToggle.notifyVariant === "L" &&
          soldToggle.addHidden &&
          soldToggle.buyHidden &&
          soldToggle.qtyHidden,
        JSON.stringify(soldToggle)
      );
      await page.click('label[for="pdpVariant3"]');
      const restored = await page.evaluate(() => {
        const notify = document.getElementById("pdpVariantNotifyBtn");
        const add = document.getElementById("pdpAddToCart");
        const buy = document.getElementById("pdpBuyNow");
        return {
          notifyHidden: Boolean(notify && notify.hidden),
          addVisible: Boolean(add && !add.hidden),
          buyVisible: Boolean(buy && !buy.hidden)
        };
      });
      check(
        "selecting in-stock 1X restores Add to Cart and Buy Now without destroying them",
        restored.notifyHidden && restored.addVisible && restored.buyVisible,
        JSON.stringify(restored)
      );
      await page.browserContext().close();
    }

    console.log("\n4. every size at zero");
    {
      const page = await openPdp(
        browser,
        base,
        { L: 2, "1X": 3 },
        { available: 0, tracked: true, options: { S: 0, M: 0, L: 0, "1X": 0 } }
      );
      await page.waitForFunction(
        () =>
          [...document.querySelectorAll(".pdp-actions button[disabled]")].some(
            (b) => b.textContent.trim() === "Sold Out"
          ),
        { timeout: 10000 }
      );
      const state = await readPdp(page);
      check("scenario 4 is reading the per-size catalogue", state.patched);
      check("the page shows Sold Out", state.soldOutButton && !state.addExists);
      check(
        "Buy Now is replaced by the restock sign-up",
        state.notify && !state.buyNow,
        JSON.stringify({ notify: state.notify, buyNow: state.buyNow })
      );
      check(
        'the badge reads "Sold out"',
        state.liveBadge === "Sold out",
        `badge=${state.liveBadge}`
      );
      check("the quantity box is disabled", state.qtyDisabled === true);
      await page.browserContext().close();
    }

    console.log("\n5. mobile viewport (390x844) per-size stock picker, overflow & touch controls");
    {
      const page = await openPdp(
        browser,
        base,
        { L: 2, "1X": 3 },
        { available: 4, tracked: true, options: { S: 0, M: 0, L: 1, "1X": 3 } },
        { mobile: "iphone" }
      );
      await page.waitForSelector(".pdp-details .pdp-live-stock", { timeout: 10000 });
      const overflowBefore = await measureHorizontalOverflow(page);
      check(
        "[mobile 390x844] tank-top PDP has zero horizontal overflow",
        !overflowBefore.hasOverflow,
        JSON.stringify(overflowBefore)
      );
      const touch = await inspectTouchControls(
        page,
        ['label[for="pdpVariant2"]', 'label[for="pdpVariant3"]', "#pdpAddToCart", "#pdpBuyNow"],
        { minHeight: 36, minWidth: 44 }
      );
      check(
        "[mobile 390x844] size labels, Add to Cart, and Buy Now fit viewport with usable touch targets",
        touch.ok,
        JSON.stringify(touch.results)
      );

      const first = await readPdp(page);
      check(
        '[mobile 390x844] initial size L shows "Only 1 left" and cap 1',
        first.selected === "L" && first.liveBadge === "Only 1 left" && first.qtyMax === "1",
        JSON.stringify({ selected: first.selected, badge: first.liveBadge, qtyMax: first.qtyMax })
      );

      await page.click('label[for="pdpVariant3"]');
      await page.waitForFunction(
        () => {
          const b = document.querySelector(".pdp-details .pdp-live-stock");
          return b && b.textContent.trim() === "Only 3 left";
        },
        { timeout: 5000 }
      );
      const second = await readPdp(page);
      check(
        '[mobile 390x844] tapping 1X updates badge to "Only 3 left" and cap to 3',
        second.selected === "1X" && second.liveBadge === "Only 3 left" && second.qtyMax === "3",
        JSON.stringify({
          selected: second.selected,
          badge: second.liveBadge,
          qtyMax: second.qtyMax
        })
      );
      const overflowAfter = await measureHorizontalOverflow(page);
      check(
        "[mobile 390x844] zero horizontal overflow after size switch",
        !overflowAfter.hasOverflow,
        JSON.stringify(overflowAfter)
      );
      await page.browserContext().close();
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`per-size-stock.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (passed === 0) {
    console.error("No assertions ran -- refusing to report a pass.");
    process.exit(1);
  }
  if (failed > 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN per-size-stock.browser.test.js:", err);
  process.exit(1);
});
