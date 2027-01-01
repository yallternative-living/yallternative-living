/**
 * @fileoverview The ways into the cart and out to checkout that no other
 * suite pressed with a real pointer or a real keyboard.
 *
 * Every case here was a live defect on 2026-12-11 with every suite green:
 *
 *   1. Buy Now on a product page POSTed the BUTTON as the item
 *      ({"id":"pdpBuyNow"}) and the Worker answered "Product not found".
 *   2. "+ Add" in the phone search sheet opened the drawer over a modal
 *      dialog, where it is inert: a tap on Checkout fell through to the
 *      search result underneath and navigated away.
 *   3. Adding a gift card from its dialog opened the drawer while the dialog
 *      was still modal, leaving focus on the page behind it.
 *   4. "+" at the stock limit was `disabled`, lost keyboard focus to "-",
 *      and the next presses of Enter walked the quantity down to nothing.
 *   5. A gift-card-only cart with a pick-up choice left over from an earlier
 *      cart sent the market along, and the buyer of an emailed card was told
 *      it would be waiting at the table.
 *   6. In Spanish the dock is taller than in English, and the drawer's
 *      scroll padding was measured before the words were swapped.
 *
 * Run: node scripts/cart-entry-points.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer: createSiteServer, listenLoopback } = require("./serve.js");
const {
  enableLocalOnlyRequestInterception,
  waitForAnimationFrames,
  waitForCondition,
  waitForDialogClose,
  waitForFontsReady,
  waitUntil
} = require("./lib/browser-readiness.js");

const ROOT = path.resolve(__dirname, "..");
const PHONE = { width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: true };
const SMALL_PHONE = {
  width: 320,
  height: 568,
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true
};
const DESKTOP = { width: 1280, height: 800, deviceScaleFactor: 1 };

let passed = 0;
let failed = 0;
const errors = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ FAIL: ${desc}${extra ? " — " + extra : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

async function waitForCartDrawerOpen(page, timeout = 5000) {
  await waitForCondition(
    page,
    () => {
      const drawer = document.getElementById("yl-cart-drawer");
      if (!drawer) return false;
      let open;
      try {
        open = drawer.matches(":popover-open");
      } catch {
        open = false;
      }
      if (drawer.getAttribute("data-open") === "true") open = true;
      return open && Boolean(drawer.querySelector(".yl-cart-checkout"));
    },
    { timeout, message: "Cart drawer did not open" }
  );
  await waitForAnimationFrames(page, 2);
}

const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
const GIFT_CARD_ID = "yallternative-gift-card";
/* Plain products only: one price, no option to choose, something to ship. */
const plainProducts = catalog.products.filter(
  (p) =>
    p.inStock !== false &&
    !p.comingSoon &&
    p.id !== GIFT_CARD_ID &&
    typeof p.price === "number" &&
    typeof p.stock === "number" &&
    p.stock > 0 &&
    !(p.variants && Array.isArray(p.variants.options) && p.variants.options.length) &&
    fs.existsSync(path.join(ROOT, "products", p.id + ".html"))
);
const plain = plainProducts[0] || null;
/* The one with the least on the shelf, so the quantity can sit AT the limit. */
const scarce = plainProducts.slice().sort((a, b) => a.stock - b.stock)[0] || null;

const MARKET = { name: "Test Market", dateLabel: "Sat Jan 2", location: "Landrum, SC" };

function cartOf(product, qty) {
  return JSON.stringify({
    version: 1,
    items: [
      {
        id: product.id,
        name: product.name,
        price: product.price,
        qty: qty,
        maxQty: product.stock
      }
    ]
  });
}

/**
 * A page in a context of its own (storage starts empty), with the Worker
 * mocked: every checkout POST is recorded and refused, so the page stays
 * where it is and says so.
 *
 * `storage`  {key: value} written to localStorage before the site's scripts
 * `market`   advertise one upcoming market, whatever events.json holds today
 */
async function openPage(browser, base, urlPath, viewport, opts = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);
  await page.setCacheEnabled(false);
  await page.evaluateOnNewDocument(
    (storage, market) => {
      Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false });
      try {
        if (!window.sessionStorage.getItem("__seeded")) {
          window.sessionStorage.setItem("__seeded", "1");
          Object.keys(storage).forEach((k) => window.localStorage.setItem(k, storage[k]));
        }
      } catch {
        /* storage unavailable: the checks that need it fail by name */
      }
      if (market) {
        /* events-data.js assigns window.YL_EVENTS; keep everything it sets
           and answer `upcoming` with a market that never goes out of date. */
        let real = {};
        Object.defineProperty(window, "YL_EVENTS", {
          configurable: true,
          get: () => Object.assign({}, real, { upcoming: [market] }),
          set: (v) => {
            real = v && typeof v === "object" ? v : {};
          }
        });
      }
    },
    opts.storage || {},
    opts.market || null
  );
  const posts = [];
  await enableLocalOnlyRequestInterception(page, {
    onRequest: (req, url) => {
      if (url.startsWith(base + "/api/checkout") && req.method() === "POST") {
        let body;
        try {
          body = JSON.parse(req.postData() || "null");
        } catch {
          body = null;
        }
        posts.push(body);
        /* `checkoutOk`: answer the way the Worker does for a hosted checkout,
           { url } and nothing else, with the session id in the URL as Stripe
           puts it. The "Stripe" page is this site's own shop page. */
        const answer = opts.checkoutOk
          ? { status: 200, json: { url: base + "/shop.html?stripe=1&pay=" + opts.checkoutOk } }
          : { status: 500, json: { error: "Refused by the test." } };
        req
          .respond({
            status: answer.status,
            contentType: "application/json",
            body: JSON.stringify(answer.json)
          })
          .catch(() => {});
        return true;
      }
      if (url.startsWith(base + "/api/")) {
        req.respond({ status: 200, contentType: "application/json", body: "{}" }).catch(() => {});
        return true;
      }
      return false;
    }
  });
  await page.goto(base + urlPath, { waitUntil: "networkidle2", timeout: 45000 });
  await waitForFontsReady(page);
  return { page, posts, close: () => context.close() };
}

async function waitForPosts(posts, n, ms = 6000) {
  await waitUntil(() => posts.length >= n, { timeout: ms, interval: 25 }).catch(() => {});
  return posts.length;
}

/** What the drawer and the page around it look like right now. */
function drawerState(page) {
  return page.evaluate(() => {
    const drawer = document.getElementById("yl-cart-drawer");
    let open = false;
    if (drawer) {
      try {
        open = drawer.matches(":popover-open");
      } catch {
        open = false;
      }
      if (drawer.getAttribute("data-open") === "true") open = true;
    }
    const active = document.activeElement;
    const main = document.querySelector("main");
    const badge = document.querySelector(".cart-count");
    return {
      open,
      focusInDrawer: !!(drawer && active && drawer.contains(active)),
      focusOn: active ? active.tagName + (active.className ? "." + active.className : "") : null,
      mainInert: !!(main && main.closest("[inert]")),
      lines: drawer ? drawer.querySelectorAll(".yl-cart-line").length : 0,
      badge: badge ? parseInt(badge.textContent.trim() || "0", 10) || 0 : 0,
      path: location.pathname
    };
  });
}

async function openSearch(page) {
  await page.evaluate(() => {
    const isMac = /(Mac|iPhone|iPod|iPad)/i.test(navigator.platform);
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "k",
        code: "KeyK",
        metaKey: isMac,
        ctrlKey: !isMac,
        bubbles: true,
        cancelable: true
      })
    );
  });
  await page.waitForSelector("#global-search-modal[open]", { visible: true, timeout: 5000 });
}

async function run() {
  if (!plain || !scarce) {
    console.error(
      "No plain, in-stock product with a product page in products.json -- nothing to add to a cart."
    );
    process.exit(1);
  }
  const server = await listenLoopback(createSiteServer(ROOT), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await launchBrowser();

    /* ---- 1: Buy Now ---- */
    console.log("\n1. Buy Now on a product page sends the product");
    for (const [name, viewport] of [
      ["390x844", PHONE],
      ["1280x800", DESKTOP]
    ]) {
      const { page, posts, close } = await openPage(
        browser,
        base,
        `/products/${plain.id}.html`,
        viewport
      );
      const button = await page.evaluate(() => {
        const b = document.getElementById("pdpBuyNow");
        return b ? { id: b.id, item: b.getAttribute("data-item-id") } : null;
      });
      check(
        `${name}: the Buy Now button exists, has an id of its own and names the product`,
        !!button && button.id === "pdpBuyNow" && button.item === plain.id,
        JSON.stringify(button)
      );
      if (button) {
        await page.click("#pdpBuyNow");
        await waitForPosts(posts, 1);
        await waitForCondition(
          page,
          () => {
            const b = document.getElementById("pdpBuyNow");
            const err = document.querySelector(".yl-buy-now-error");
            return Boolean(b && !b.disabled && err && err.textContent.trim().length > 0);
          },
          { message: "Buy Now refusal message did not settle" }
        );
        const sent = posts[0] && Array.isArray(posts[0].items) ? posts[0].items : [];
        check(
          `${name}: one checkout request, for ${plain.id} x1 -- not for the button`,
          posts.length === 1 && sent.length === 1 && sent[0].id === plain.id && sent[0].qty === 1,
          JSON.stringify(posts)
        );
        const after = await page.evaluate(() => {
          const b = document.getElementById("pdpBuyNow");
          const err = document.querySelector(".yl-buy-now-error");
          return {
            enabled: !!b && !b.disabled,
            error: err ? err.textContent.trim() : null,
            path: location.pathname
          };
        });
        check(
          `${name}: a refusal is written beside the button, which is usable again`,
          after.enabled && !!after.error && after.path === `/products/${plain.id}.html`,
          JSON.stringify(after)
        );
      }
      await close();
    }

    /* ---- 2: "+ Add" inside search ---- */
    console.log('\n2. "+ Add" in search: counted, and no dead drawer over the dialog');
    for (const [name, viewport] of [
      ["390x844", PHONE],
      ["1280x800", DESKTOP]
    ]) {
      const { page, posts, close } = await openPage(browser, base, "/shop.html", viewport);
      await openSearch(page);
      await page.type("#globalSearchInput", plain.name.split(/\s+/).slice(0, 2).join(" "));
      const addSel =
        "#globalSearchResultsList .search-add-btn.yl-add-item:not(.search-variant-trigger)";
      let found = true;
      try {
        await page.waitForSelector(addSel, { visible: true, timeout: 5000 });
      } catch {
        found = false;
      }
      check(`${name}: search offers a one-tap add for "${plain.name}"`, found);
      if (found) {
        await page.click(addSel);
        await waitForCondition(
          page,
          () =>
            parseInt(document.querySelector(".cart-count")?.textContent?.trim() || "0", 10) === 1,
          { message: "Cart badge did not increment to 1 after search add" }
        );
        await waitForAnimationFrames(page, 2);
        const s = await drawerState(page);
        const searchOpen = await page.evaluate(() =>
          document.getElementById("global-search-modal").hasAttribute("open")
        );
        check(
          `${name}: the add is counted and search stays open for the next one`,
          s.badge === 1 && searchOpen,
          JSON.stringify({ s, searchOpen })
        );
        check(
          `${name}: the drawer does not open underneath a modal dialog, where it cannot be used`,
          !s.open,
          JSON.stringify(s)
        );
        await page.keyboard.press("Escape");
        await waitForDialogClose(page, "#global-search-modal", { timeout: 5000 });
        await page.click(".cart-toggle");
        await waitForCartDrawerOpen(page);
        const opened = await drawerState(page);
        check(
          `${name}: with search closed, the cart button opens a drawer that owns the page`,
          opened.open && opened.focusInDrawer && opened.mainInert && opened.lines === 1,
          JSON.stringify(opened)
        );
        await page.click("#yl-cart-drawer .yl-cart-checkout");
        await waitForPosts(posts, 1);
        await waitForAnimationFrames(page, 2);
        const end = await drawerState(page);
        check(
          `${name}: Checkout there sends the cart and the page stays on the shop`,
          posts.length === 1 &&
            posts[0] &&
            Array.isArray(posts[0].items) &&
            posts[0].items.length === 1 &&
            end.path === "/shop.html",
          JSON.stringify({ posts, path: end.path })
        );
      }
      await close();
    }

    /* ---- 3 and 5b: the gift-card dialog ---- */
    console.log("\n3. Adding a gift card from its dialog");
    {
      const { page, posts, close } = await openPage(browser, base, "/shop.html#gift-cards", PHONE, {
        market: MARKET,
        /* Left over from an earlier cart: "I'll pick it up at the market". */
        storage: {
          yl_cart_is_pickup: "true",
          yl_cart_pickup_market: `${MARKET.name} — ${MARKET.dateLabel} (${MARKET.location})`
        }
      });
      await page.waitForSelector("#giftCardModal[open]", { timeout: 5000 });
      await page.type("#giftRecipientEmail", "friend@example.com");
      await page.type("#giftSenderName", "A Friend");
      await page.click("#addGiftCardBtn");
      await waitForDialogClose(page, "#giftCardModal", { timeout: 5000 });
      await waitForCartDrawerOpen(page);
      const s = await drawerState(page);
      const dialogOpen = await page.evaluate(() =>
        document.getElementById("giftCardModal").hasAttribute("open")
      );
      check(
        "the dialog is closed and the card is in an open drawer",
        !dialogOpen && s.open && s.lines === 1 && s.badge === 1,
        JSON.stringify({ s, dialogOpen })
      );
      check(
        "keyboard focus is inside the drawer and the page behind it is inert",
        s.focusInDrawer && s.mainInert,
        JSON.stringify(s)
      );
      await page.click("#yl-cart-drawer .yl-cart-checkout");
      await waitForPosts(posts, 1);
      const body = posts[0] || {};
      check(
        "5b. a gift-card-only cart sends no market, whatever an earlier cart chose",
        posts.length === 1 &&
          Array.isArray(body.items) &&
          body.items.length === 1 &&
          body.items[0].id === GIFT_CARD_ID &&
          !body.pickupMarket,
        JSON.stringify(posts)
      );
      await close();
    }

    /* ---- 5a: the control for 5b ---- */
    console.log("\n5. The same stored pick-up choice, with something to collect");
    {
      const { page, posts, close } = await openPage(browser, base, "/shop.html", PHONE, {
        market: MARKET,
        storage: {
          "yl-cart-v1": cartOf(plain, 1),
          yl_cart_is_pickup: "true",
          yl_cart_pickup_market: `${MARKET.name} — ${MARKET.dateLabel} (${MARKET.location})`
        }
      });
      await page.click(".cart-toggle");
      await waitForCartDrawerOpen(page);
      await page.click("#yl-cart-drawer .yl-cart-checkout");
      await waitForPosts(posts, 1);
      const body = posts[0] || {};
      check(
        "5a. a cart with a jar in it does send the market (so 5b is not passing on nothing)",
        posts.length === 1 &&
          typeof body.pickupMarket === "string" &&
          body.pickupMarket.indexOf(MARKET.name) === 0,
        JSON.stringify(posts)
      );
      await close();
    }

    /* ---- 4: "+" at the limit ---- */
    console.log(`\n4. "+" at the stock limit (${scarce.id}, ${scarce.stock} on the shelf)`);
    {
      const { page, close } = await openPage(browser, base, "/shop.html", DESKTOP, {
        storage: { "yl-cart-v1": cartOf(scarce, scarce.stock) }
      });
      await page.click(".cart-toggle");
      await waitForCartDrawerOpen(page);
      const before = await page.evaluate(() => {
        const inc = document.querySelector('#yl-cart-drawer [data-cart-action="inc"]');
        const qty = document.querySelector("#yl-cart-drawer .yl-cart-qty-val");
        if (inc) inc.focus();
        return {
          found: !!inc,
          ariaDisabled: inc ? inc.getAttribute("aria-disabled") : null,
          disabled: inc ? inc.disabled : null,
          focused: !!inc && document.activeElement === inc,
          qty: qty ? qty.textContent.trim() : null
        };
      });
      check(
        '"+" says it is unavailable (aria-disabled) and can still hold keyboard focus',
        before.found &&
          before.ariaDisabled === "true" &&
          before.disabled === false &&
          before.focused &&
          before.qty === String(scarce.stock),
        JSON.stringify(before)
      );
      for (let i = 0; i < 3; i++) {
        await page.keyboard.press("Enter");
        await waitForAnimationFrames(page, 2);
      }
      const after = await page.evaluate(() => {
        const qty = document.querySelector("#yl-cart-drawer .yl-cart-qty-val");
        const active = document.activeElement;
        return {
          qty: qty ? qty.textContent.trim() : null,
          lines: document.querySelectorAll("#yl-cart-drawer .yl-cart-line").length,
          focusAction: active ? active.getAttribute("data-cart-action") : null
        };
      });
      check(
        'three more presses of Enter change nothing: same quantity, focus still on "+"',
        after.qty === String(scarce.stock) && after.lines === 1 && after.focusAction === "inc",
        JSON.stringify(after)
      );
      await close();
    }

    /* ---- 6: the dock in Spanish ---- */
    console.log("\n6. The dock's measured height follows the words (Spanish, 320x568)");
    {
      const { page, close } = await openPage(browser, base, "/shop.html", SMALL_PHONE, {
        storage: { "yl-cart-v1": cartOf(plain, 1), "yl-lang": "es" }
      });
      await page.click(".cart-toggle");
      await waitForCartDrawerOpen(page);
      await waitForCondition(
        page,
        () => {
          const drawer = document.getElementById("yl-cart-drawer");
          const el = drawer ? drawer.querySelector(".yl-cart-foot-dock") : null;
          const checkout = drawer ? drawer.querySelector(".yl-cart-checkout") : null;
          const real = el ? el.offsetHeight : 0;
          const measured = drawer
            ? parseFloat(getComputedStyle(drawer).getPropertyValue("--yl-cart-dock-h")) || 0
            : 0;
          return (
            document.documentElement.getAttribute("data-yl-lang") === "es" &&
            Boolean(checkout && !/^Checkout/i.test(checkout.textContent.trim())) &&
            real > 0 &&
            Math.abs(real - measured) <= 1
          );
        },
        { message: "Spanish cart drawer dock height did not settle" }
      );
      await waitForFontsReady(page);
      const dock = await page.evaluate(() => {
        const drawer = document.getElementById("yl-cart-drawer");
        const el = drawer ? drawer.querySelector(".yl-cart-foot-dock") : null;
        const checkout = drawer ? drawer.querySelector(".yl-cart-checkout") : null;
        return {
          lang: document.documentElement.getAttribute("data-yl-lang"),
          real: el ? el.offsetHeight : 0,
          measured: drawer
            ? parseFloat(getComputedStyle(drawer).getPropertyValue("--yl-cart-dock-h")) || 0
            : 0,
          checkout: checkout ? checkout.textContent.trim() : null
        };
      });
      check(
        "the drawer is in Spanish",
        dock.lang === "es" && !!dock.checkout && !/^Checkout/i.test(dock.checkout),
        JSON.stringify(dock)
      );
      check(
        "the height the drawer scrolls clear of is the dock's real height",
        dock.real > 0 && Math.abs(dock.real - dock.measured) <= 1,
        JSON.stringify(dock)
      );
      await close();
    }

    /* ---- 7: a gift card after Back from Stripe ---- */
    console.log("\n7. the checkout says which earlier sessions were this browser's");
    {
      const CARD = JSON.stringify({ code: "YALL-AAAA-BBBB-CCCC", balance: 25, valid: true });
      const SESSION = "cs_test_firstAttempt0001";
      const { page, posts, close } = await openPage(browser, base, "/shop.html", PHONE, {
        checkoutOk: SESSION,
        storage: { "yl-cart-v1": cartOf(plain, 1), yl_applied_gift_card: CARD }
      });
      await page.click(".cart-toggle");
      await waitForCartDrawerOpen(page);
      await page.click("#yl-cart-drawer .yl-cart-checkout");
      await waitForPosts(posts, 1);
      const first = posts[0] || {};
      check(
        "the first checkout carries the gift card and names no earlier session",
        posts.length === 1 && !!first.giftCardCode && !("priorSessions" in first),
        JSON.stringify(posts)
      );
      /* The shopper is sent to "Stripe" and comes back. */
      await waitForCondition(
        page,
        () =>
          location.search.indexOf("stripe=1") !== -1 &&
          document.readyState === "complete" &&
          Boolean(document.querySelector(".cart-toggle")) &&
          Boolean(localStorage.getItem("yl-checkout-sessions")),
        { timeout: 8000 }
      ).catch(() => {});
      await waitForFontsReady(page);
      await waitForAnimationFrames(page, 2);
      await waitForCondition(
        page,
        () => {
          const el = document.querySelector(".cart-toggle");
          if (!el) return false;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return false;
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return Boolean(hit && (hit === el || el.contains(hit)));
        },
        { timeout: 5000, message: ".cart-toggle did not become hit-testable after redirect" }
      );
      const stored = await page.evaluate(() => {
        try {
          return JSON.parse(localStorage.getItem("yl-checkout-sessions") || "null");
        } catch {
          return "unreadable";
        }
      });
      check(
        "the session the shopper was sent to is remembered, with when",
        Array.isArray(stored) &&
          stored.length === 1 &&
          stored[0].id === SESSION &&
          typeof stored[0].at === "number",
        JSON.stringify(stored)
      );
      await page.click(".cart-toggle");
      await waitForCartDrawerOpen(page);
      await page.click("#yl-cart-drawer .yl-cart-checkout");
      await waitForPosts(posts, 2);
      const second = posts[1] || {};
      check(
        "checking out again names that session, so the Worker can let its hold go",
        posts.length === 2 &&
          !!second.giftCardCode &&
          JSON.stringify(second.priorSessions) === JSON.stringify([SESSION]),
        JSON.stringify(second)
      );
      await close();
    }
    {
      const now = Date.now();
      const { page, posts, close } = await openPage(browser, base, "/shop.html", PHONE, {
        storage: {
          "yl-cart-v1": cartOf(plain, 1),
          "yl-checkout-sessions": JSON.stringify([
            { id: "cs_test_fortyMinutesOld1", at: now - 40 * 60 * 1000 },
            { id: "cs_test_fiveMinutesOld01", at: now - 5 * 60 * 1000 }
          ])
        }
      });
      await page.click(".cart-toggle");
      await waitForCartDrawerOpen(page);
      await page.click("#yl-cart-drawer .yl-cart-checkout");
      await waitForPosts(posts, 1);
      check(
        "a physical cart with no gift card still names recent sessions so held stock can be reclaimed",
        posts.length === 1 &&
          JSON.stringify((posts[0] || {}).priorSessions) ===
            JSON.stringify(["cs_test_fiveMinutesOld01"]),
        JSON.stringify(posts)
      );
      await close();
    }
    {
      const now = Date.now();
      const { page, posts, close } = await openPage(browser, base, "/shop.html", PHONE, {
        storage: {
          "yl-cart-v1": JSON.stringify({
            version: 1,
            items: [
              {
                id: "yallternative-gift-card",
                lineId: "gc-line-1",
                name: "Digital Gift Card",
                price: 25,
                variantLabel: "Preset $25",
                variantDelta: 0,
                giftRecipientEmail: "friend@example.com",
                giftSenderName: "Savanna",
                maxQty: 1,
                qty: 1
              }
            ]
          }),
          "yl-checkout-sessions": JSON.stringify([
            { id: "cs_test_fiveMinutesOld01", at: now - 5 * 60 * 1000 }
          ])
        }
      });
      await page.click(".cart-toggle");
      await waitForCartDrawerOpen(page);
      await page.click("#yl-cart-drawer .yl-cart-checkout");
      await waitForPosts(posts, 1);
      check(
        "a gift-card purchase cart sends no prior session ids at all",
        posts.length === 1 && !("priorSessions" in (posts[0] || {})),
        JSON.stringify(posts)
      );
      await close();
    }
    {
      const now = Date.now();
      const { page, posts, close } = await openPage(browser, base, "/shop.html", PHONE, {
        storage: {
          "yl-cart-v1": cartOf(plain, 1),
          yl_applied_gift_card: JSON.stringify({
            code: "YALL-AAAA-BBBB-CCCC",
            balance: 25,
            valid: true
          }),
          "yl-checkout-sessions": JSON.stringify([
            { id: "cs_test_fortyMinutesOld1", at: now - 40 * 60 * 1000 },
            { id: "cs_test_fiveMinutesOld01", at: now - 5 * 60 * 1000 }
          ])
        }
      });
      await page.click(".cart-toggle");
      await waitForCartDrawerOpen(page);
      await page.click("#yl-cart-drawer .yl-cart-checkout");
      await waitForPosts(posts, 1);
      check(
        "a session older than Stripe keeps one payable is not sent",
        posts.length === 1 &&
          JSON.stringify((posts[0] || {}).priorSessions) ===
            JSON.stringify(["cs_test_fiveMinutesOld01"]),
        JSON.stringify(posts)
      );
      await close();
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`cart-entry-points.browser.test.js: ${passed} passed, ${failed} failed`);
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
  console.error("FATAL ERROR IN cart-entry-points.browser.test.js:", err);
  process.exit(1);
});
