/**
 * @fileoverview Browser suite for the 2026-12 rendered shop audit fixes, on
 * the real shop.html driven through the shipped main.js, cart.js and CSS.
 *
 *   1. Pick & Mix box: a product sold in scents asks for one before the box
 *      can go in the cart, the box line carries every pick (a single-option
 *      member's too) and the drawer shows them. Phone and desktop.
 *   2. Shop card, sizes counted separately: "Only N left" and the add
 *      button's cap are the preselected size's count, and follow the select.
 *   3. Scent filter: gift sets are filtered too -- a set matches a scent when
 *      any member carries it, and "Unscented" only when every scented member
 *      is unscented.
 *   4. Cart drawer on phones (375/390/430 wide): remove, -/+ and the two
 *      checkboxes are real >= 24px targets (44 for the buttons), the item
 *      list is no taller than its one line, and upsell names wrap to two
 *      lines instead of ending in an ellipsis.
 *
 * Every subject is asserted present before anything is asserted about it.
 * Screenshots go to $YL_SHOT_DIR when it is set.
 *
 * Run: node scripts/shop-audit-fixes.browser.test.js
 */

// (inside page.evaluate callbacks, which run in the browser)

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");
const SHOT_DIR = process.env.YL_SHOT_DIR || "";
const CATALOG = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets", "data", "products.json"), "utf8")
);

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

/* A real click, after bringing the control to the middle of the screen:
   puppeteer's own scroll-into-view can park it under the sticky header,
   where the click lands on the header instead. */
async function clickCentered(page, selector) {
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (el) el.scrollIntoView({ block: "center", behavior: "instant" });
  }, selector);
  await page.click(selector);
}

async function shot(page, name) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, name + ".png") });
}

/* The tank top counted per size, the shape build-site-data.js bakes. */
function patchedCatalogScript() {
  const original = fs.readFileSync(path.join(ROOT, "assets/js/products-data.js"), "utf8");
  return (
    original +
    "\n;(function(){var counts={L:1,'1X':3};" +
    "var list=(window.YL_PRODUCTS&&window.YL_PRODUCTS.products)||[];" +
    "var p=null;for(var i=0;i<list.length;i++){if(list[i].id==='tank-top')p=list[i];}" +
    "if(!p||!p.variants)return;var total=0;" +
    "p.variants.options.forEach(function(o){" +
    "var n=Object.prototype.hasOwnProperty.call(counts,o.label)?counts[o.label]:0;" +
    "o.stock=n;if(n===0&&!o.soldOut){o.soldOut=true;o.countSoldOut=true;}" +
    "if(!o.soldOut)total+=n;});" +
    "p.stock=total;p.stockByOption=true;window.__perSizePatched=true;})();\n"
  );
}

async function openShop(
  browser,
  base,
  viewport,
  query = "",
  patch = false,
  pagePath = "/shop.html"
) {
  /* A context of its own: sw.js would otherwise serve a later page the
     unpatched catalogue past the interception. */
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);
  // A clean cart on the first load only: section 5 reloads to read it back.
  await page.evaluateOnNewDocument(() => {
    try {
      if (!sessionStorage.getItem("__ylTestCleared")) {
        localStorage.clear();
        sessionStorage.setItem("__ylTestCleared", "1");
      }
    } catch {
      /* ignore */
    }
  });
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (patch && url.startsWith(base + "/assets/js/products-data.js")) {
      req
        .respond({
          status: 200,
          contentType: "application/javascript",
          body: patchedCatalogScript()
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
  await page.goto(base + pagePath + query, { waitUntil: "networkidle2", timeout: 45000 });
  await page.waitForFunction(() => window.YLCart && typeof window.YLCart.items === "function", {
    timeout: 10000
  });
  return page;
}

/* What the rule in main.js bundleMatchesScent says, worked out here from
   products.json so the page is checked against the catalogue, not itself. */
function expectedSetsFor(scent) {
  const byId = new Map(CATALOG.products.map((p) => [p.id, p]));
  return CATALOG.bundles
    .filter((b) =>
      b.productIds.every((id) => {
        const p = byId.get(id);
        return !p || !(p.comingSoon === true || p.stock === 0 || p.inStock === false);
      })
    )
    .filter((b) => {
      if (!scent) return true;
      const scents = b.productIds
        .map((id) => ((byId.get(id) || {}).scent || "").trim())
        .filter(Boolean);
      if (!scents.length) return false;
      if (scent === "Unscented") return scents.every((s) => s === "Unscented");
      return scents.includes(scent);
    })
    .map((b) => b.id)
    .sort();
}

async function run() {
  const server = await listenLoopback(createStaticServer(ROOT), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await launchBrowser();

    /* ============================================================ 1 */
    for (const vp of [
      { name: "phone", width: 375, height: 812 },
      { name: "desktop", width: 1280, height: 800 }
    ]) {
      console.log(`\n1. Pick & Mix box asks for a scent [${vp.name}]`);
      const page = await openShop(browser, base, {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1
      });
      await page.evaluate(() => {
        const sec = document.getElementById("custom-box-section");
        if (sec) sec.scrollIntoView({ behavior: "instant", block: "center" });
      });
      await page
        .waitForSelector("#customBoxCard .custom-box-inc[data-product-id]", { timeout: 5000 })
        .catch(() => {});
      const ids = ["shimmer-oil", "shea-butter", "miracle-balm"];
      const present = await page.evaluate((want) => {
        const card = document.getElementById("customBoxCard");
        const boxes = want.map((id) =>
          Boolean(card && card.querySelector('.custom-box-inc[data-product-id="' + id + '"]'))
        );
        return { card: Boolean(card), boxes };
      }, ids);
      check("the box builder is on the shop page", present.card);
      check(
        "Shimmer Oil, shea butter and Miracle Balm are offered in it",
        present.boxes.every(Boolean),
        JSON.stringify(present.boxes)
      );
      for (const id of ids) {
        await clickCentered(page, `#customBoxCard .custom-box-inc[data-product-id="${id}"]`);
      }
      const picker = await page.evaluate(() => {
        const grp = document.querySelector(
          '#customBoxCard .custom-box-choice-group[data-product-id="shimmer-oil"]'
        );
        const fixed = [...document.querySelectorAll("#customBoxCard .custom-box-choice-fixed")].map(
          (p) => p.textContent.replace(/\s+/g, " ").trim()
        );
        return {
          select: Boolean(grp),
          options: grp ? [...grp.querySelectorAll('input[type="radio"]')].map((r) => r.value) : [],
          anyChecked: grp ? Boolean(grp.querySelector('input[type="radio"]:checked')) : false,
          fixed,
          balmSelect: Boolean(
            document.querySelector(
              '#customBoxCard .custom-box-choice-group[data-product-id="miracle-balm"]'
            )
          ),
          sheaSelect: Boolean(
            document.querySelector(
              '#customBoxCard .custom-box-choice-group[data-product-id="shea-butter"]'
            )
          ),
          sheaOptionTexts: [
            ...document.querySelectorAll(
              '#customBoxCard .custom-box-choice-group[data-product-id="shea-butter"] .pdp-variant-option'
            )
          ].map((l) => l.textContent.replace(/\s+/g, " ").trim())
        };
      });
      const shimmer = CATALOG.products.find((p) => p.id === "shimmer-oil");
      check(
        "a scent picker appears for the Shimmer Oil, listing its three scents unselected",
        picker.select &&
          shimmer.variants.options.every((o) => picker.options.includes(o.label)) &&
          !picker.anyChecked,
        JSON.stringify(picker.options)
      );
      check(
        "the shea butter renders a size picker listing 4 oz and 8 oz (+$5)",
        picker.sheaSelect &&
          picker.sheaOptionTexts.some((t) => /4 oz/.test(t)) &&
          picker.sheaOptionTexts.some((t) => /8 oz \(\+\$5\)/.test(t)),
        JSON.stringify(picker.sheaOptionTexts)
      );
      check("Miracle Balm, which has one form, asks nothing", !picker.balmSelect);
      await shot(page, `box-picker-${vp.name}`);

      await clickCentered(page, "#customBoxAdd");
      const refused = await page.evaluate(() => {
        const err = document.querySelector("#customBoxCard .custom-box-choice-error");
        return {
          count: window.YLCart.items().length,
          error: err && !err.hidden ? err.textContent.trim() : "",
          focused: document.activeElement && document.activeElement.getAttribute("data-product-id")
        };
      });
      check(
        "Add Box with no scent picked adds nothing and says what is missing",
        refused.count === 0 && /Choose Shimmer Body Oil/.test(refused.error),
        JSON.stringify(refused)
      );
      check("...and puts focus on the scent picker", refused.focused === "shimmer-oil");
      await shot(page, `box-refused-${vp.name}`);

      if (!picker.select) {
        check("the box line can carry a scent (no picker to choose one with)", false);
        await page.browserContext().close();
        continue;
      }
      await page.evaluate(() => {
        window.YLCart.clear();
        const r = document.querySelector(
          '#customBoxCard .custom-box-choice-group[data-product-id="shimmer-oil"] input[type="radio"][value="Y\'all Means All"]'
        );
        if (r) r.click();
        const s = document.querySelector(
          '#customBoxCard .custom-box-choice-group[data-product-id="shea-butter"] input[type="radio"][value="8 oz"]'
        );
        if (s) {
          s.focus();
          s.click();
        }
      });
      const focusAfterSelect = await page.evaluate(
        () => document.activeElement && document.activeElement.getAttribute("data-product-id")
      );
      check(
        "changing the shea butter size keeps keyboard focus on its radio pill",
        focusAfterSelect === "shea-butter",
        String(focusAfterSelect)
      );
      await clickCentered(page, "#customBoxAdd");
      await page.waitForFunction(
        () =>
          window.YLCart.items().length === 1 &&
          Boolean(
            document.querySelector(".yl-cart-line-contents") ||
            document.querySelector(".yl-cart-composite-select")
          ),
        { timeout: 5000 }
      );
      const added = await page.evaluate(() => {
        const line = window.YLCart.items()[0];
        const contents = document.querySelector(".yl-cart-line-contents");
        const selects = {};
        document.querySelectorAll(".yl-cart-composite-select").forEach((s) => {
          selects[s.getAttribute("data-member-id") || ""] = s.value;
        });
        return {
          id: line.id,
          boxProductIds: line.boxProductIds,
          bundleVariants: line.bundleVariants,
          contents: contents ? contents.textContent.trim() : "",
          selects
        };
      });
      check(
        "the box goes in once scent and size are picked",
        added.id === "custom-box" && JSON.stringify(added.boxProductIds) === JSON.stringify(ids),
        JSON.stringify(added)
      );
      check(
        "the line carries every pick: the scent chosen and the upgraded 8 oz shea",
        JSON.stringify(added.bundleVariants) ===
          JSON.stringify({ "shea-butter": "8 oz", "shimmer-oil": "Y'all Means All" }),
        JSON.stringify(added.bundleVariants)
      );
      check(
        "the drawer line shows them",
        (added.selects["shimmer-oil"] === "Y'all Means All" ||
          added.contents.includes("(Y'all Means All)")) &&
          (added.selects["shea-butter"] === "8 oz" || added.contents.includes("(8 oz)")),
        JSON.stringify({ contents: added.contents, selects: added.selects })
      );
      await shot(page, `box-in-drawer-${vp.name}`);
      await page.browserContext().close();
    }

    /* ============================================================ 2 */
    console.log("\n2. shop card stock follows the selected size");
    {
      const page = await openShop(
        browser,
        base,
        { width: 1280, height: 800, deviceScaleFactor: 1 },
        "",
        true
      );
      const read = () =>
        page.evaluate(() => {
          const card = document.querySelector('.card[data-id="tank-top"]');
          if (!card) return null;
          const badges = [...card.querySelectorAll(".stock-badge.low-stock")].map((b) =>
            b.textContent.trim()
          );
          const checked = card.querySelector('.variant-pill-group input[type="radio"]:checked');
          const add = card.querySelector(".yl-add-item");
          return {
            patched: window.__perSizePatched === true,
            badges,
            selected: checked ? checked.value : null,
            max: add ? add.getAttribute("data-item-max-quantity") : null
          };
        });
      await page.waitForSelector('.card[data-id="tank-top"]', { timeout: 10000 });
      const first = await read();
      check(
        "the tank top's card is on the shop page (L: 1, 1X: 3)",
        Boolean(first && first.patched)
      );
      if (first) {
        check("L is preselected", first.selected === "L", `selected=${first.selected}`);
        check(
          'the badge says the selected size\'s "Only 1 left", not the summed 4',
          JSON.stringify(first.badges) === JSON.stringify(["Only 1 left"]),
          JSON.stringify(first.badges)
        );
        check("the add button caps at that size's 1", first.max === "1", `max=${first.max}`);
        await page.evaluate(() => {
          const r = document.querySelector(
            '.card[data-id="tank-top"] .variant-pill-group input[type="radio"][value="1X"]'
          );
          if (r) r.click();
        });
        const second = await read();
        check(
          'picking 1X redraws the badge: "Only 3 left"',
          JSON.stringify(second.badges) === JSON.stringify(["Only 3 left"]),
          JSON.stringify(second.badges)
        );
        check("...and the cap follows to 3", second.max === "3", `max=${second.max}`);
        const card = await page.$('.card[data-id="tank-top"]');
        if (card && SHOT_DIR) {
          fs.mkdirSync(SHOT_DIR, { recursive: true });
          await card.screenshot({ path: path.join(SHOT_DIR, "card-size-stock.png") });
        }
      }
      await page.browserContext().close();
    }

    /* ============================================================ 3 */
    console.log("\n3. the scent filter filters gift sets");
    for (const scent of ["Unscented", "Lavender", ""]) {
      const want = expectedSetsFor(scent);
      const page = await openShop(
        browser,
        base,
        { width: 1280, height: 800, deviceScaleFactor: 1 },
        scent ? "?scent=" + encodeURIComponent(scent) : ""
      );
      if (!scent) {
        await page.evaluate(() => {
          const sec = document.querySelector(".bundles-section");
          if (sec) sec.scrollIntoView({ behavior: "instant", block: "center" });
        });
        await page.waitForSelector("#bundlesList .bundle-card", { timeout: 5000 }).catch(() => {});
      }
      const got = await page.evaluate(() => {
        const sel = document.getElementById("scentSelect");
        const section = document.querySelector(".bundles-section");
        const shown = section && section.style.display !== "none";
        return {
          scent: sel ? sel.value : null,
          total: (window.YL_PRODUCTS.bundles || []).length,
          sets: shown
            ? [...document.querySelectorAll("#bundlesList .bundle-card")]
                .map((c) => c.getAttribute("data-bundle-id"))
                .sort()
            : []
        };
      });
      if (!scent) {
        // The control: no scent filter still shows every set on sale.
        check(
          `no scent filter: every set on sale is shown (${want.length} of ${got.total})`,
          got.scent === "all" &&
            want.length > 0 &&
            JSON.stringify(got.sets) === JSON.stringify(want),
          `got ${JSON.stringify(got.sets)} want ${JSON.stringify(want)}`
        );
      } else {
        check(`the filter is set to ${scent} (subject present)`, got.scent === scent, got.scent);
        check(
          `${scent}: exactly the sets the rule names are shown (${want.length} of ${got.total})`,
          JSON.stringify(got.sets) === JSON.stringify(want) && want.length < got.total,
          `got ${JSON.stringify(got.sets)} want ${JSON.stringify(want)}`
        );
      }
      await page.browserContext().close();
    }

    /* ============================================================ 4 */
    for (const [w, h] of [
      [375, 812],
      [390, 844],
      [430, 932]
    ]) {
      console.log(`\n4. cart drawer at ${w}x${h}`);
      const page = await openShop(browser, base, { width: w, height: h, deviceScaleFactor: 1 });
      await page.evaluate(() => {
        /* Pin the footer switches and a future market so this check measures
           both checkboxes whatever events.json holds on the day it runs. */
        const content = (window.YL_CONTENT = window.YL_CONTENT || {});
        content.site = content.site || {};
        content.site.enableLocalPickup = true;
        content.site.enableGiftOrders = true;
        window.YL_EVENTS = window.YL_EVENTS || {};
        window.YL_EVENTS.upcoming = [
          {
            id: "fixture-market-2099-03-07",
            name: "Fixture Night Market",
            date: "2099-03-07",
            dateLabel: "March 7, 2099 · Saturday, 5pm to 9pm",
            venue: "The Old Depot",
            location: "Landrum, SC"
          }
        ];
        window.YLCart.addItem({
          id: "sleep-salve",
          name: "Sleep Salve",
          price: 20,
          image: "assets/img/sleep-salve.jpg",
          qty: 1
        });
      });
      await page.waitForSelector(".yl-cart-line", { visible: true, timeout: 5000 });
      await new Promise((r) => setTimeout(r, 500)); // the slide-in
      await page.evaluate(() => {
        const toggle = document.querySelector("#yl-cart-foot .yl-cart-options-toggle");
        if (toggle && toggle.getAttribute("aria-expanded") === "false") toggle.click();
      });
      await new Promise((r) => setTimeout(r, 80));
      const m = await page.evaluate(() => {
        const box = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { w: Math.round(r.width), h: Math.round(r.height) };
        };
        const items = document.querySelector(".yl-cart-items");
        const line = document.querySelector(".yl-cart-line");
        const names = [...document.querySelectorAll(".yl-cart-upsell-name")].map((el) => {
          const cs = getComputedStyle(el);
          const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.25;
          return {
            text: el.textContent.trim(),
            lines: Math.round(el.getBoundingClientRect().height / lh),
            clipped: el.scrollHeight > el.clientHeight + 1
          };
        });
        return {
          remove: box(document.querySelector(".yl-cart-remove")),
          qty: [...document.querySelectorAll(".yl-cart-qty-pill button")].map(box),
          pickup: box(document.getElementById("yl-cart-pickup-checkbox")),
          gift: box(document.getElementById("yl-cart-giftorder-checkbox")),
          itemsH: items ? Math.round(items.getBoundingClientRect().height) : null,
          lineH: line ? Math.round(line.getBoundingClientRect().height) : null,
          names
        };
      });
      check(
        "remove button is a 44x44 target (was 22x22)",
        Boolean(m.remove && m.remove.w >= 44 && m.remove.h >= 44),
        JSON.stringify(m.remove)
      );
      check(
        "both quantity steppers are 44x44 targets (were 24x24)",
        m.qty.length === 2 && m.qty.every((b) => b && b.w >= 44 && b.h >= 44),
        JSON.stringify(m.qty)
      );
      check(
        "pick-up and gift checkboxes are at least 24x24 (were 16x16)",
        Boolean(m.pickup && m.gift) && [m.pickup, m.gift].every((b) => b.w >= 24 && b.h >= 24),
        JSON.stringify([m.pickup, m.gift])
      );
      check(
        "the item list is as tall as its one line, not stretched (was 228px at 375)",
        m.itemsH !== null && m.lineH !== null && m.itemsH <= m.lineH + 24,
        `list=${m.itemsH} line=${m.lineH}`
      );
      const long = m.names.filter((n) => n.lines >= 2);
      check("upsell names render (subject present)", m.names.length > 0, JSON.stringify(m.names));
      check(
        "a long upsell name wraps onto a second line instead of ending in an ellipsis",
        long.length > 0,
        JSON.stringify(m.names)
      );
      check(
        "...and none runs past two lines",
        m.names.every((n) => n.lines <= 2),
        JSON.stringify(m.names)
      );
      await shot(page, `drawer-${w}x${h}`);
      await page.browserContext().close();
    }
    /* ============================================================ 5 */
    console.log("\n5. one per-line cap, before and after a reload");
    {
      const salve = CATALOG.products.find((p) => p.id === "frankincense-salve");
      const page = await openShop(
        browser,
        base,
        { width: 1280, height: 800, deviceScaleFactor: 1 },
        "",
        false,
        "/products/frankincense-salve.html"
      );
      const pdp = await page.evaluate(() => {
        const add = document.getElementById("pdpAddToCart");
        const qty = document.getElementById("pdpQty");
        return {
          addMax: add ? add.getAttribute("data-item-max-quantity") : null,
          qtyMax: qty ? qty.getAttribute("max") : null
        };
      });
      check(
        `the frankincense page is on sale with a tracked count over 10 (${salve.stock}; subject present)`,
        salve.stock > 10 && pdp.addMax !== null && pdp.qtyMax !== null,
        JSON.stringify(pdp)
      );
      check(
        "the quantity stepper still adds at most 10 per tap",
        pdp.qtyMax === "10",
        `qtyMax=${pdp.qtyMax}`
      );
      await page.evaluate(() => document.getElementById("pdpAddToCart").click());
      await page.waitForFunction(() => window.YLCart.items().length === 1, { timeout: 5000 });
      const before = await page.evaluate(() => window.YLCart.items()[0].maxQty);
      await page.reload({ waitUntil: "networkidle2" });
      await page.waitForFunction(() => window.YLCart && window.YLCart.items().length === 1, {
        timeout: 10000
      });
      const after = await page.evaluate(() => window.YLCart.items()[0].maxQty);
      check(
        `the line added from the page is capped at the shelf (${salve.stock}), not the stepper's 10`,
        before === salve.stock,
        `maxQty=${before}`
      );
      check(
        "...and the same line after a reload has the same cap",
        after === before,
        `before=${before} after=${after}`
      );
      await page.browserContext().close();
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`shop-audit-fixes.browser.test.js: ${passed} passed, ${failed} failed`);
  console.log("================================================================");
  if (failed > 0 || passed === 0) {
    console.error("\nFAILURES:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

run().catch((err) => {
  console.error("FATAL ERROR IN shop-audit-fixes.browser.test.js:", err);
  process.exit(1);
});
