/**
 * @fileoverview The live count, the cart and search telling one story, in a
 * real browser. From the live audit of 2026-12-11, when Cream Deodorant had
 * sold out on the ledger (the build still said 5) and Shea Butter was at 3
 * (the build said 4):
 *
 *   1. the box builder kept the sold-out product tickable, and adding a box
 *      with it lost the whole box;
 *   2. pages that never read /api/inventory (about, events...) sold it from
 *      the drawer's suggestions and from search;
 *   3. a line capped at 3 on its own page went to 4 one page later;
 *   4. an add that could not fit said "added to cart" and showed nothing;
 *   5. Undo put back units another size had since taken;
 *   6. a shared cart dropped a build-your-own box without a word;
 *   7. a re-render while typing a gift note threw the rest of it away;
 *   8. the balance checker called a server error "no such card";
 *   9. lines removed or lowered as the cart loaded said so to no one;
 *  10. a refused checkout dropped keyboard focus to the page.
 *
 * /api/* is answered here; nothing leaves the machine.
 *
 * Run: node scripts/live-stock.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { waitForCartDrawerOpen } = require("./lib/browser-readiness.js");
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

const SOLD_OUT = "beard-salve";
const LOW = "shea-butter";
const LOW_LEFT = 3;

/* Every counted product at its build count, except the two that moved. */
function inventoryAnswer() {
  const products = {};
  CATALOG.products.forEach((p) => {
    if (typeof p.stock !== "number") return;
    const row = { tracked: true, available: p.stock };
    if (p.id === SOLD_OUT) row.available = 0;
    if (p.id === LOW) row.available = LOW_LEFT;
    products[p.id] = row;
  });
  return { products };
}

const line = (id, qty, extra) => {
  const p = CATALOG.products.find((x) => x.id === id);
  return Object.assign({ id, name: p.name, price: p.price, qty, variantLabel: "" }, extra);
};

async function newPage(browser, base, { items = [], api = {} } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  page.inventoryReads = 0;
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.origin !== base) return req.abort();
    if (page.fake && page.fake[url.pathname]) return req.respond(page.fake[url.pathname]);
    if (!url.pathname.startsWith("/api/")) return req.continue();
    if (url.pathname === "/api/inventory") {
      page.inventoryReads++;
      return req.respond({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(inventoryAnswer())
      });
    }
    const answer = api[url.pathname] || { status: 503, body: {} };
    return req.respond({
      status: answer.status,
      contentType: "application/json",
      body: JSON.stringify(answer.body)
    });
  });
  if (items.length) {
    await page.goto(base + "/robots.txt");
    await page.evaluate(
      (list) => localStorage.setItem("yl-cart-v1", JSON.stringify({ version: 1, items: list })),
      items
    );
  }
  page.visit = async (url) => {
    await page.goto(base + url, { waitUntil: "load" });
    await page.waitForFunction(() => Boolean(window.YLCart));
  };
  page.cart = () => page.evaluate(() => window.YLCart.items());
  page.notice = () =>
    page.evaluate(() => {
      const el = document.querySelector(".yl-cart-storage-notice");
      return el && el.getBoundingClientRect().height > 0 ? el.textContent : "";
    });
  page.stockIs = (id, n) =>
    page.waitForFunction(
      (pid, want) =>
        Boolean(
          window.YL_PRODUCTS &&
          window.YL_PRODUCTS.products.find((p) => p.id === pid)?.stock === want
        ),
      { timeout: 5000 },
      id,
      n
    );
  return page;
}

async function run() {
  const soldOut = CATALOG.products.find((p) => p.id === SOLD_OUT);
  const low = CATALOG.products.find((p) => p.id === LOW);
  check(
    "subjects: the build has both products in stock above the live count",
    soldOut && soldOut.stock > 0 && low && low.stock > LOW_LEFT && low.variants.options.length > 1,
    [soldOut && soldOut.stock, low && low.stock]
  );

  const server = createStaticServer(ROOT);
  await listenLoopback(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await launchBrowser();
  try {
    console.log("\n1. the box builder follows the live count");
    let page = await newPage(browser, base);
    await page.visit("/shop.html#custom-box-section");
    await page.stockIs(SOLD_OUT, 0);
    const boxIds = () =>
      page.$$eval("#customBoxCard .custom-box-option[data-product-id]", (els) =>
        els.map((e) => e.getAttribute("data-product-id"))
      );
    await page
      .waitForFunction(
        (id) =>
          !document.querySelector(`#customBoxCard .custom-box-option[data-product-id="${id}"]`),
        { timeout: 3000 },
        SOLD_OUT
      )
      .catch(() => {});
    const offered = await boxIds();
    check("the builder still lists products", offered.length >= 3, offered.length);
    check("the sold-out product is not among them", !offered.includes(SOLD_OUT), offered);
    const refused = await page.evaluate((id) => {
      const ids = [id, "miracle-balm", "bug-spray"];
      return window.YLCart.addCustomBox({ productIds: ids, price: 42.3 });
    }, SOLD_OUT);
    check("a box holding it is refused, not reported as added", refused === false, refused);
    await page.waitForSelector(".yl-cart-storage-notice", { timeout: 5000 }).catch(() => {});
    check("...and the drawer says why", /isn't enough left/.test(await page.notice()));

    console.log("\n2. the count follows the shopper to pages that never ask for it");
    await page.evaluate(() => window.YLCart.close());
    await page.visit("/about.html");
    check(
      "about.html opens on the remembered count",
      page.inventoryReads === 1,
      page.inventoryReads
    );
    await page.evaluate(() =>
      window.YLCart.addItem({ id: "miracle-balm", name: "Miracle Balm", price: 18, qty: 1 })
    );
    await page.stockIs(SOLD_OUT, 0);
    await page
      .waitForSelector("[data-upsell-id], .yl-cart-upsell-card, .yl-cart-upsell-item", {
        timeout: 5000
      })
      .catch(() => {});
    const upsells = await page.$$eval(
      "[data-upsell-id], .yl-cart-upsell-card, .yl-cart-upsell-item",
      (els) => els.map((e) => e.textContent)
    );
    check("the drawer still suggests something", upsells.length > 0, upsells.length);
    check("...but not the sold-out product", !upsells.join(" ").includes(soldOut.name), upsells);
    await page.evaluate(() => window.YLCart.close());

    const searchRow = async (p) => {
      await p.evaluate(() => document.getElementById("globalSearchTrigger").click());
      await p.waitForSelector("#global-search-modal[open]");
      await p.type("#globalSearchInput", "beard");
      const action = `.search-item-action[data-product-id="${SOLD_OUT}"]`;
      await p.waitForSelector(action);
      await p
        .waitForFunction(
          (s) => !document.querySelector(s + " .yl-add-item"),
          { timeout: 3000 },
          action
        )
        .catch(() => {});
      return p.$eval(action, (el) => {
        const row = el.closest("[role=row]");
        return {
          badge: row.querySelector(".stock-badge").textContent,
          action: el.textContent.trim()
        };
      });
    };
    let row = await searchRow(page);
    check("search calls it sold out", row.badge === "Sold Out", row);
    check("...and offers the restock list, not + Add", row.action === "Notify me", row);
    await page.browserContext().close();

    page = await newPage(browser, base);
    await page.visit("/about.html");
    row = await searchRow(page);
    check("landing straight on about.html, search asks for the count", page.inventoryReads === 1);
    check(
      "...and the row ends up sold out",
      row.badge === "Sold Out" && row.action === "Notify me",
      row
    );
    await page.browserContext().close();

    console.log("\n3. a saved line over the live count is lowered, out loud");
    const four = low.variants.options[0].label;
    page = await newPage(browser, base, {
      items: [line(LOW, LOW_LEFT + 1, { variantLabel: four })]
    });
    await page.visit("/about.html");
    await page.evaluate(() => window.YLCart.open());
    await page.stockIs(LOW, LOW_LEFT);
    await page
      .waitForFunction(() => document.querySelector(".yl-cart-storage-notice"))
      .catch(() => {});
    await waitForCartDrawerOpen(page, { readySelector: '[data-cart-action="inc"]' });
    let items = await page.cart();
    check(`${LOW_LEFT + 1} become ${LOW_LEFT}`, items[0] && items[0].qty === LOW_LEFT, items);
    let notice = await page.notice();
    check("the drawer names the line", notice.includes(`${LOW_LEFT} × ${low.name}`), notice);
    await page.click('.yl-cart-drawer [data-cart-action="inc"]');
    items = await page.cart();
    check('"+" goes no further', items[0].qty === LOW_LEFT, items[0].qty);

    console.log("\n4. Undo respects what was added since");
    await page.evaluate(() => document.querySelector('[data-cart-action="remove"]').click());
    const other = low.variants.options[1];
    await page.evaluate(
      (p, o, n) =>
        window.YLCart.addItem({
          id: p.id,
          name: p.name,
          price: p.price,
          variantLabel: o.label,
          variantDelta: o.priceDelta,
          maxQty: n,
          qty: n
        }),
      low,
      other,
      LOW_LEFT
    );
    const undo = await page.$(".yl-cart-undo-btn");
    check("Undo is on offer", !!undo);
    await page.evaluate(() => document.querySelector(".yl-cart-undo-btn").click());
    items = await page.cart();
    const units = items.reduce((n, it) => n + it.qty, 0);
    check(`never more than the ${LOW_LEFT} there are`, units === LOW_LEFT, units);
    notice = await page.notice();
    check("...and it says why the line did not come back", notice.includes(low.name), notice);

    console.log("\n5. an add with no room says so");
    const set = CATALOG.bundles.find((b) => b.productIds.includes("miracle-balm"));
    check("subject: a gift set holds Miracle Balm", !!set);
    const capped = await page.evaluate((bundle) => {
      const p = window.YL_PRODUCTS.products.find((x) => x.id === "miracle-balm");
      p.stock = 1;
      window.YLCart.clear();
      window.YLCart.addItem({
        id: "miracle-balm",
        name: p.name,
        price: p.price,
        maxQty: 1,
        qty: 1
      });
      window.YLCart.addItem({ id: "bundle-" + bundle.id, name: bundle.name, price: 1, qty: 1 });
      return window.YLCart.items().map((i) => i.id);
    }, set);
    check("the set did not go in", capped.length === 1, capped);
    notice = await page.notice();
    check("the drawer says there isn't enough left", /isn't enough left/.test(notice), notice);
    const spoken = await page.$$eval('[aria-live="polite"]', (els) =>
      els.map((e) => e.textContent).join("|")
    );
    check('...and nothing says "added to cart"', !/added to cart/.test(spoken), spoken);
    await page.browserContext().close();

    console.log("\n6. a sold-out last line leaves a reason behind");
    page = await newPage(browser, base, { items: [line(SOLD_OUT, 1)] });
    await page.visit("/about.html");
    await page.evaluate(() => window.YLCart.open());
    await page.stockIs(SOLD_OUT, 0);
    await waitForCartDrawerOpen(page, { readySelector: ".yl-cart-empty" });
    notice = await page.notice();
    check("the empty drawer names what left it", notice.includes(soldOut.name), notice);
    await page.browserContext().close();

    console.log("\n7. a shared cart carries its box");
    const ids = ["miracle-balm", "bug-spray", LOW];
    const lowBaseOpt =
      low.variants && Array.isArray(low.variants.options)
        ? (
            low.variants.options.find((o) => !o.soldOut && !(Number(o.priceDelta) || 0)) ||
            low.variants.options.find((o) => !o.soldOut)
          )?.label
        : null;
    const boxChoices = lowBaseOpt ? { [LOW]: lowBaseOpt } : undefined;
    page = await newPage(browser, base);
    await page.visit("/shop.html");
    await page.stockIs(SOLD_OUT, 0);
    await page.evaluate(
      (boxIds, choices) => {
        window.YLCart.addCustomBox({ productIds: boxIds, choices, price: 1 });
      },
      ids,
      boxChoices
    );
    await page.waitForSelector(".yl-cart-options-toggle", { timeout: 5000 });
    await page.evaluate(() => {
      const toggle = document.querySelector(".yl-cart-options-toggle");
      if (toggle && toggle.getAttribute("aria-expanded") === "false") toggle.click();
    });
    await page.waitForSelector(".yl-cart-share-btn", { timeout: 5000 });
    const shared = await page.evaluate(() => {
      let url = "";
      Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: (t) => ((url = t), Promise.resolve()) },
        configurable: true
      });
      document.querySelector(".yl-cart-share-btn").click();
      return { url, box: window.YLCart.items()[0] };
    });
    check("subject: the box is in the cart", shared.box && shared.box.id === "custom-box", shared);
    await page.evaluate(() => window.YLCart.clear());
    const lostToken = encodeURIComponent("," + SOLD_OUT + ":1");
    await page.visit(new URL(shared.url).pathname + new URL(shared.url).search + lostToken);
    await page.waitForFunction(() => window.YLCart.items().length).catch(() => {});
    items = await page.cart();
    check(
      "the recipient gets the same box",
      items.length === 1 && JSON.stringify(items[0].boxProductIds) === JSON.stringify(ids),
      items
    );
    const full = ids.reduce((n, id) => n + CATALOG.products.find((p) => p.id === id).price, 0);
    const want = Math.round(full * (100 - CATALOG.shop.customBox.discountPercent)) / 100;
    check(
      "...at the builder's price",
      items[0] && Math.abs(items[0].price - want) < 0.011,
      items[0] && items[0].price
    );
    notice = await page.notice();
    check("...and is told one item could not come", /couldn't add.*: 1\./.test(notice), notice);

    console.log("\n8. a re-render does not eat a gift note");
    await page.waitForSelector(".yl-cart-options-toggle", { timeout: 5000 });
    await page.evaluate(() => {
      const toggle = document.querySelector(".yl-cart-options-toggle");
      if (toggle && toggle.getAttribute("aria-expanded") === "false") toggle.click();
    });
    await page.waitForSelector("#yl-cart-giftorder-checkbox", { timeout: 5000 });
    await page.evaluate(() => {
      const box = document.getElementById("yl-cart-giftorder-checkbox");
      if (!box.checked) box.click();
    });
    await page.focus("#yl-cart-giftmessage-input");
    await page.keyboard.type("Happy birthday to my ");
    await page.evaluate(() => window.YLCart.render());
    await page.keyboard.type("favorite person");
    const note = await page.$eval("#yl-cart-giftmessage-input", (el) => el.value);
    check("the whole note is there", note === "Happy birthday to my favorite person", note);
    await page.browserContext().close();

    console.log("\n9. our failure is not the card's");
    page = await newPage(browser, base, {
      api: { "/api/gift-card-balance": { status: 500, body: { error: "x" } } }
    });
    await page.visit("/shop.html#gift-cards");
    const said = await page.evaluate(async () => {
      document.getElementById("giftCardBalanceInput").value = "YALL-AAAA-BBBB-CCCC";
      document.getElementById("giftCardBalanceForm").requestSubmit();
      await new Promise((r) => setTimeout(r, 600));
      return document.getElementById("giftCardBalanceResult").textContent;
    });
    check("a 500 says the card is fine", /Your card is fine/.test(said), said);
    await page.browserContext().close();

    console.log("\n10. a refused checkout keeps the keyboard");
    page = await newPage(browser, base, {
      items: [line("miracle-balm", 1)],
      api: { "/api/checkout": { status: 500, body: {} } }
    });
    await page.visit("/about.html");
    await page.evaluate(() => window.YLCart.open());
    await page.stockIs(SOLD_OUT, 0);
    await waitForCartDrawerOpen(page, { readySelector: ".yl-cart-checkout" });
    await page.focus(".yl-cart-checkout");
    await page.waitForFunction(
      () => Boolean(document.activeElement && document.activeElement.matches(".yl-cart-checkout")),
      { timeout: 5000 }
    );
    await page.keyboard.press("Enter");
    await page.waitForSelector(".yl-cart-error");
    const focused = await page.evaluate(() => document.activeElement.className);
    check("focus is back on Checkout", /yl-cart-checkout/.test(focused), focused);
    await page.browserContext().close();

    console.log("\n11. restocked in Live Inventory, a page built as sold out sells again");
    const pdp = `/products/${SOLD_OUT}.html`;
    const html = fs.readFileSync(path.join(ROOT, pdp), "utf8");
    const ask = `<button type="button" class="btn pdp-cta-btn yl-notify-toggle" data-notify-for="${SOLD_OUT}">Notify me when it is back</button>`;
    const builtSoldOut = html.replace(
      /(<div class="pdp-actions">)[\s\S]*?(<\/div>\s*<p class="pdp-express)/,
      (m, open, close) => open + ask + close
    );
    const soldOutPage = builtSoldOut.replace(
      "pdp-sticky-add-btn yl-add-item",
      "pdp-sticky-add-btn"
    );
    check("subject: the page has only Notify me", !/pdpAddToCart|add-btn yl-add/.test(soldOutPage));
    for (const [left, want] of [
      [5, "Add to Cart"],
      [0, "Notify me when it is back"]
    ]) {
      page = await newPage(browser, base);
      page.fake = {
        [pdp]: { status: 200, contentType: "text/html", body: soldOutPage },
        "/api/inventory": {
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ products: { [SOLD_OUT]: { tracked: true, available: left } } })
        }
      };
      await page.visit(pdp);
      await page.stockIs(SOLD_OUT, left);
      await new Promise((r) => setTimeout(r, 100));
      const cta = await page.$eval(".pdp-cta-btn", (el) => el.textContent.trim());
      check(`${left} left: the button says "${want}"`, cta === want, cta);
      if (left) {
        await page.evaluate(() => document.querySelector(".pdp-cta-btn").click());
        const added = await page.cart();
        check("...and adds it to the cart", added.length === 1 && added[0].id === SOLD_OUT, added);
      }
      await page.browserContext().close();
    }
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }

  console.log(`\nlive-stock.browser.test.js: ${passed} passed, ${errors.length} failed`);
  if (errors.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
