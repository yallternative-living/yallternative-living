/**
 * @fileoverview Browser suite for the cart drawer's footer layout
 * (assets/js/cart.js render() + assets/css/cart.css): can a shopper actually
 * reach every control in the drawer, on every screen it ships to?
 *
 * Why this exists (red team, 2026-10-09): commit a7bdeca docked the subtotal,
 * shipping, estimated total, Checkout, Share Cart and the fine print -- ~289px
 * -- inside a footer capped at 62dvh. The scroll area left over for upsells,
 * the gift note, local pick-up and both code fields came out 12px tall on a
 * landscape phone (667x375, 844x390), 42px at 320x568 and 49px at 375x548
 * (an iPhone SE's visible area in Safari), and the dock itself ran off the
 * bottom of a 375px screen. Every existing suite still passed, because none
 * of them asked whether a control could be scrolled to.
 *
 * At each viewport, with a two-line cart:
 *   1. every subject exists (the lines, the scroll region, the dock, Checkout,
 *      pick-up, the gift note, the promo and gift card prompts) -- an absent
 *      control is a failure, never a skip;
 *   2. the dock fits on screen and holds the money and the button -- the
 *      Subtotal/Shipping breakdown, the estimated total, Checkout -- and none
 *      of the controls above, in no more than 35% of the screen;
 *   3. the footer's scroll area (or, on a phone or a short window, the
 *      drawer-wide scroller) shows at least FLOOR_PX of content, and the item
 *      list shows at least one whole line;
 *   4. each line and each footer control, scrolled into view the way a
 *      browser does for keyboard focus, lands inside the viewport and is the
 *      element actually hit at its own centre -- not covered by the dock.
 *
 * Then the scroll position across a re-render (also 2026-10-09): ticking
 * pick-up or "this is a gift" re-renders the footer, which used to restart
 * its scroller at 0 and throw the control the shopper had just scrolled to
 * -- and the picker or gift note it revealed -- out of view.
 *
 * Then what the 2026-12 rendered audit found, each one measured here the way
 * it was found (the list is in run(), below the viewport loop): one scroller
 * on a phone with 1, 3 and 8 lines; the shipping charge visible beside the
 * total; 16px / 44px fields; a page that stays put behind the open drawer;
 * focus and a spoken result after "+", "-" and remove; an Undo that can be
 * reached; a checkout error that does not move Checkout; a Checkout that
 * works again after Back from Stripe; and upsell cards that hold still.
 *
 * Run: node scripts/cart-drawer-layout.browser.test.js
 */

const path = require("path");
const { launchBrowser } = require("./puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("../serve.js");
const { resolvePoolConcurrency, createBufferedSuiteReporter } = require("./browser-test-pool.js");
const {
  waitForDomState,
  waitForCartDrawerOpen,
  waitForAnimations,
  waitForAnimationFrames,
  waitForScrollSettled,
  waitForIntentionalCooldown
} = require("./browser-readiness.js");

const ROOT = path.resolve(__dirname, "../..");
const CONCURRENCY = resolvePoolConcurrency();
const reporter = createBufferedSuiteReporter();
const { emitReport, runSlottedPool: runPool, check } = reporter;

const VIEWPORTS = [
  [667, 375],
  [844, 390],
  [320, 568],
  [375, 548],
  [375, 667],
  [390, 844],
  [768, 1024],
  [1200, 800]
];

/* The least content height the footer's scroller may show. HEAD at
   2026-10-09 measured 12/12/42/49/123px at the first five viewports above. */
const FLOOR_PX = 150;

async function closePageAndContext(page) {
  if (!page) return;
  try {
    const ctx = page.browserContext();
    if (ctx && typeof ctx.close === "function") {
      await ctx.close();
      return;
    }
  } catch {
    /* ignore */
  }
  await page.close().catch(() => {});
}

async function waitForDrawerSettled(page) {
  await waitForCartDrawerOpen(page, { timeout: 5000 });
}

async function openCartPage(browser, base, width, height) {
  const context = await browser.createBrowserContext();
  let page;
  try {
    page = await context.newPage();
    await page.setViewport({
      width,
      height,
      deviceScaleFactor: 1,
      isMobile: width < 800,
      hasTouch: width < 800
    });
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
    await page.waitForFunction(() => window.YLCart && typeof window.YLCart.addItem === "function", {
      timeout: 10000
    });
    await page.evaluate((markets) => {
      /* The three footer features under test are CMS switches; pin them on so
         a content edit cannot quietly turn this suite into a no-op. Also pin
         future fixture markets so the pick-up checkbox renders whatever
         events.json holds on the day this runs. */
      const site = (window.YL_CONTENT = window.YL_CONTENT || {});
      site.site = site.site || {};
      site.site.enableLocalPickup = true;
      site.site.enableGiftOrders = true;
      site.site.enablePromoCodes = true;
      window.YL_EVENTS = window.YL_EVENTS || {};
      window.YL_EVENTS.upcoming = markets;
      window.YLCart.addItem({ id: "miracle-balm", name: "Miracle Balm", price: 14, qty: 1 });
      window.YLCart.addItem({ id: "sleep-salve", name: "Sleep Salve", price: 14, qty: 1 });
      window.YLCart.open();
    }, FIXTURE_MARKETS);
    await page.waitForSelector("#yl-cart-drawer .yl-cart-foot-dock .yl-cart-checkout", {
      visible: true,
      timeout: 10000
    });
    // Let the 0.32s slide-in finish before measuring anything.
    await waitForDrawerSettled(page);
    return page;
  } catch (err) {
    await context.close().catch(() => {});
    throw err;
  }
}

/* Everything step 1-4 asserts, measured in the page. */
async function measure(page) {
  return page.evaluate(async () => {
    const nextFrames = (count = 2) =>
      new Promise((resolve) => {
        let remaining = count;
        const step = () => {
          remaining -= 1;
          if (remaining <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
    const drawer = document.getElementById("yl-cart-drawer");
    const foot = document.getElementById("yl-cart-foot");
    const items = document.getElementById("yl-cart-items");
    const head = drawer && drawer.querySelector(".yl-cart-head");
    const region = foot && foot.querySelector(".yl-cart-foot-scroll");
    const dock = foot && foot.querySelector(".yl-cart-foot-dock");
    const lines = items ? Array.from(items.querySelectorAll(".yl-cart-line")) : [];
    const subjects = {
      drawer: !!drawer,
      head: !!head,
      region: !!region,
      dock: !!dock,
      checkout: !!(dock && dock.querySelector(".yl-cart-checkout")),
      estimatedTotal: !!(dock && dock.querySelector(".yl-cart-total-due")),
      lines: lines.length
    };
    const controls = {
      pickup: "#yl-cart-pickup-checkbox",
      gift: "#yl-cart-giftorder-checkbox",
      promo: ".yl-cart-promo-toggle",
      giftcard: ".yl-cart-giftcard-toggle",
      share: ".yl-cart-share-btn"
    };
    const out = { vh: innerHeight, subjects, controls: {}, inDock: [], reach: {} };
    if (!drawer || !region || !dock) return out;

    /* The money rows belong to the dock, and have to be readable there
       without scrolling: on screen, and the element hit at their own centre. */
    const shown = (el) => {
      if (!el) return false;
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height || b.top < -0.5 || b.bottom > innerHeight + 0.5) return false;
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return !!hit && (el === hit || el.contains(hit));
    };
    const rowText = (el) => (el ? el.textContent.replace(/\s+/g, " ").trim() : "");
    const breakdown = foot.querySelector(".yl-cart-breakdown");
    const subtotalRow = breakdown && breakdown.querySelector(".yl-cart-subtotal");
    const shippingRow = breakdown && breakdown.querySelector(".yl-cart-total-shipping");
    out.money = {
      breakdownInDock: !!breakdown && dock.contains(breakdown),
      subtotal: rowText(subtotalRow),
      subtotalShown: shown(subtotalRow),
      shipping: rowText(shippingRow),
      shippingShown: shown(shippingRow),
      totalShown: shown(dock.querySelector(".yl-cart-total-due"))
    };
    /* Nothing to type into, tick or toggle may live in the dock: only
       Checkout (and, after a removal, Undo). */
    out.dockControls = Array.from(dock.querySelectorAll("button, a[href], input, select, textarea"))
      .filter((el) => el.getBoundingClientRect().height > 0)
      .map((el) => el.className || el.tagName);

    const d = dock.getBoundingClientRect();
    out.dock = { top: Math.round(d.top), bottom: Math.round(d.bottom), h: Math.round(d.height) };

    /* Which box scrolls the footer controls: the region itself on a tall
       screen, the whole drawer on a short one. Its visible content band is
       what it shows between the pinned header and the dock. */
    const regionScrolls = getComputedStyle(region).overflowY !== "visible";
    out.mode = regionScrolls ? "split" : "single";
    if (regionScrolls) {
      out.band = region.clientHeight;
      out.itemsVisible = items.clientHeight;
    } else {
      const hb = head.getBoundingClientRect().bottom;
      out.band = Math.round(d.top - hb);
      out.itemsVisible = out.band;
    }
    out.lineH = lines.length ? Math.round(lines[0].getBoundingClientRect().height) : null;

    const optionsToggle = foot.querySelector(".yl-cart-options-toggle");
    const optionsPanel = foot.querySelector("#yl-cart-options-panel");
    out.optionsCollapsedByDefault =
      !!optionsToggle &&
      optionsToggle.getAttribute("aria-expanded") === "false" &&
      !!optionsPanel &&
      optionsPanel.hidden === true;
    if (optionsToggle && optionsToggle.getAttribute("aria-expanded") === "false") {
      optionsToggle.click();
      const deadline = Date.now() + 3000;
      while (
        Date.now() < deadline &&
        (!window.YL_CART_OPTIONS || !foot.querySelector(".yl-cart-share-btn"))
      ) {
        await nextFrames(1);
      }
      await nextFrames(2);
    }

    const freshDock = foot.querySelector(".yl-cart-foot-dock");
    Object.keys(controls).forEach((k) => {
      const el = foot.querySelector(controls[k]);
      out.controls[k] = !!el;
      if (el && freshDock && freshDock.contains(el)) out.inDock.push(k);
    });

    const freshLines = Array.from(items.querySelectorAll(".yl-cart-line"));
    const targets = freshLines.map((l, i) => ["line" + (i + 1), l]);
    Object.keys(controls).forEach((k) => {
      const el = foot.querySelector(controls[k]);
      if (el) targets.push([k, el.closest("label") || el]);
    });
    targets.push(["checkout", freshDock && freshDock.querySelector(".yl-cart-checkout")]);
    for (const [k, box] of targets) {
      box.scrollIntoView({ behavior: "instant", block: "nearest" });
      await nextFrames(2);
      const b = box.getBoundingClientRect();
      const probeY = b.top + Math.min(b.height / 2, 12);
      const probeX = b.left + Math.min(b.width / 2, 40);
      const hit = document.elementFromPoint(probeX, probeY);
      const inViewport = b.top >= -0.5 && b.top + Math.min(b.height, 24) <= innerHeight + 0.5;
      const uncovered = !!hit && (box === hit || box.contains(hit));
      out.reach[k] =
        inViewport && uncovered
          ? "ok"
          : `top=${Math.round(b.top)} hit=${hit ? hit.className || hit.tagName : "none"}`;
    }
    return out;
  });
}

/* ==================================================================
   2026-12 rendered audit. Each section below reproduces a finding the way
   it was found -- real gestures, real focus, a real back/forward cache --
   and asserts its subject exists before asserting anything about it.
   ================================================================== */

/* The stand-in for Stripe's hosted page (see the fake Worker in run()). */
const MOCK_STRIPE = "/faq.html?mock-stripe=1";

/* Two markets a long way off, so the pick-up picker always has a choice to
   make whatever the calendar in events.json holds on the day this runs. */
const FIXTURE_MARKETS = [
  {
    id: "fixture-market-one",
    name: "Fixture Night Market",
    date: "2099-03-07",
    dateLabel: "March 7, 2099 · Saturday, 5pm to 9pm",
    venue: "The Old Depot",
    location: "Landrum, SC"
  },
  {
    id: "fixture-market-two",
    name: "Second Fixture Fair",
    date: "2099-04-11",
    dateLabel: "April 11, 2099 · Saturday, 10am to 4pm",
    venue: "Rail Yard",
    location: "Tryon, NC"
  }
];

/* A page with the cart open on `count` real catalogue lines, in catalogue
   order. `pick` says which products: "plain" (nothing to choose: the ones
   the drawer may suggest), "options" (a size or scent to choose, first one
   in stock: never suggested, so a cart of these leaves every plain product
   free to be) or "any". `api(url)` may answer an /api/ request: {status,
   body, delay}, "hang" or "abort"; anything else falls through to the
   empty-stock reply. */
async function openCatalogueCart(browser, base, width, height, options = {}) {
  const context = await browser.createBrowserContext();
  let page;
  try {
    page = await context.newPage();
    await page.setViewport({
      width,
      height,
      deviceScaleFactor: 1,
      isMobile: width < 800,
      hasTouch: width < 800
    });
    if (options.reducedMotion) {
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    }
    await page.evaluateOnNewDocument((offline) => {
      try {
        if (!sessionStorage.getItem("__cart_layout_seeded")) {
          localStorage.clear();
          sessionStorage.setItem("__cart_layout_seeded", "1");
        }
      } catch {
        /* ignore */
      }
      if (offline) {
        Object.defineProperty(Navigator.prototype, "onLine", { get: () => false });
      }
    }, !!options.offline);
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = req.url();
      if (url.startsWith(base + "/api/")) {
        const answer = options.api ? options.api(url) : null;
        if (answer === "hang") return;
        if (answer === "abort") {
          req.abort("internetdisconnected").catch(() => {});
          return;
        }
        const reply = () =>
          req
            .respond({
              status: (answer && answer.status) || 200,
              contentType: "application/json",
              body: JSON.stringify((answer && answer.body) || { stock: {} })
            })
            .catch(() => {});
        if (answer && answer.delay) setTimeout(reply, answer.delay);
        else reply();
        return;
      }
      const local = url.startsWith(base) || url.startsWith("data:");
      (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
    });
    await page.goto(base + (options.path || "/index.html"), {
      waitUntil: "networkidle2",
      timeout: 45000
    });
    await page.waitForFunction(() => window.YLCart && typeof window.YLCart.addItem === "function", {
      timeout: 10000
    });
    const added = await page.evaluate(
      (count, pick, markets) => {
        const content = (window.YL_CONTENT = window.YL_CONTENT || {});
        content.site = content.site || {};
        content.site.enableLocalPickup = true;
        content.site.enableGiftOrders = true;
        content.site.enablePromoCodes = true;
        window.YL_EVENTS = window.YL_EVENTS || {};
        window.YL_EVENTS.upcoming = markets;
        const options = (p) => (p.variants && p.variants.options) || [];
        const onSale = window.YL_PRODUCTS.products.filter(
          (p) => p.stock !== 0 && !p.comingSoon && p.id !== "yallternative-gift-card"
        );
        const plain = onSale.filter((p) => options(p).length === 0);
        const lineFor = (p) => {
          const line = { id: p.id, name: p.name, price: p.price, image: p.image, qty: 1 };
          if (!options(p).length) return line;
          const opt = options(p).find((o) => !o.soldOut && o.stock !== 0);
          if (!opt) return null;
          line.variantName = p.variants.name;
          line.variantLabel = opt.label;
          line.variantDelta = opt.priceDelta || 0;
          line.price = p.price + (opt.priceDelta || 0);
          return line;
        };
        const pool = (
          pick === "any"
            ? onSale
            : onSale.filter((p) => options(p).length > 0 === (pick === "options"))
        )
          .map(lineFor)
          .filter(Boolean);
        const lines = pool.slice(0, count);
        lines.forEach((line) => window.YLCart.addItem(line));
        window.YLCart.open();
        return { ids: lines.map((l) => l.id), plain: plain.map((p) => p.id) };
      },
      options.count === undefined ? 2 : options.count,
      options.pick || "plain",
      FIXTURE_MARKETS
    );
    await page.waitForSelector("#yl-cart-drawer .yl-cart-foot-dock .yl-cart-checkout", {
      visible: true,
      timeout: 10000
    });
    await waitForDrawerSettled(page);
    page.cartFixture = added;
    return page;
  } catch (err) {
    await context.close().catch(() => {});
    throw err;
  }
}

/* The Checkout button as the shopper finds it. */
function checkoutState(page) {
  return page.evaluate(() => {
    const btn = document.querySelector("#yl-cart-foot .yl-cart-checkout");
    if (!btn) return null;
    const b = btn.getBoundingClientRect();
    const err = document.querySelector("#yl-cart-foot .yl-cart-error");
    const eb = err ? err.getBoundingClientRect() : null;
    const hit = eb
      ? document.elementFromPoint(eb.left + eb.width / 2, eb.top + eb.height / 2)
      : null;
    return {
      label: btn.textContent.trim(),
      disabled: btn.disabled,
      top: Math.round(b.top),
      bottom: Math.round(b.bottom),
      vh: innerHeight,
      error: err ? err.textContent.trim() : null,
      errorRole: err ? err.getAttribute("role") : null,
      errorInSlot: !!(err && err.closest(".yl-cart-error-slot")),
      errorAboveButton: !!eb && eb.bottom <= b.top + 0.5,
      errorOnScreen: !!eb && eb.top >= 0 && !!hit && (hit === err || err.contains(hit))
    };
  });
}

/* F5: a phone gets ONE scroller. 375x667 used to show three boxes scrolling
   inside one another, and a 155px gift-card line in a 135px list. */
async function testPhoneSingleScroller(browser, base) {
  for (const [w, h] of [
    [375, 667],
    [390, 844]
  ]) {
    for (const count of [1, 3, 8]) {
      const tag = `${w}x${h}, ${count} line${count === 1 ? "" : "s"}`;
      const page = await openCatalogueCart(browser, base, w, h, { count, pick: "any" });
      const m = await page.evaluate(async () => {
        const nextFrames = (count = 2) =>
          new Promise((resolve) => {
            let remaining = count;
            const step = () => {
              remaining -= 1;
              if (remaining <= 0) resolve();
              else requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
          });
        const drawer = document.getElementById("yl-cart-drawer");
        const head = drawer && drawer.querySelector(".yl-cart-head");
        const items = document.getElementById("yl-cart-items");
        const region = document.querySelector("#yl-cart-foot .yl-cart-foot-scroll");
        const dock = document.querySelector("#yl-cart-foot .yl-cart-foot-dock");
        const checkout = dock && dock.querySelector(".yl-cart-checkout");
        const note = region && region.querySelector(".yl-cart-note");
        if (!drawer || !head || !items || !region || !dock || !checkout || !note) {
          return { missing: true };
        }
        const name = (el) => el.id || String(el.className).split(" ")[0] || el.tagName;
        const scrollsDown = (el) =>
          /(auto|scroll)/.test(getComputedStyle(el).overflowY) &&
          el.scrollHeight > el.clientHeight + 1;
        const scrollers = [drawer]
          .concat(Array.from(drawer.querySelectorAll("*")))
          .filter(scrollsDown)
          .map(name);
        const lines = Array.from(items.querySelectorAll(".yl-cart-line"));
        const headBottom = head.getBoundingClientRect().bottom;
        const cb = checkout.getBoundingClientRect();
        const hit = document.elementFromPoint(cb.left + cb.width / 2, cb.top + cb.height / 2);
        const shipping = dock.querySelector(".yl-cart-total-shipping");
        const sb = shipping ? shipping.getBoundingClientRect() : null;
        const clipped = [];
        for (let i = 0; i < lines.length; i++) {
          lines[i].scrollIntoView({ behavior: "instant", block: "nearest" });
          await nextFrames(2);
          const b = lines[i].getBoundingClientRect();
          const dockTop = dock.getBoundingClientRect().top;
          if (b.top < headBottom - 0.5 || b.bottom > dockTop + 0.5) {
            clipped.push(`line ${i + 1}: ${Math.round(b.top)}..${Math.round(b.bottom)}`);
          }
        }
        drawer.scrollTop = drawer.scrollHeight;
        await nextFrames(2);
        const nb = note.getBoundingClientRect();
        const lastReachable = nb.bottom <= dock.getBoundingClientRect().top + 0.5;
        drawer.scrollTop = 0;
        await nextFrames(2);
        const top = (sel) => {
          const el = drawer.querySelector(sel);
          return el ? Math.round(el.getBoundingClientRect().top) : null;
        };
        return {
          vh: innerHeight,
          headH: Math.round(head.getBoundingClientRect().height),
          itemsOverflow: getComputedStyle(items).overflowY,
          regionOverflow: getComputedStyle(region).overflowY,
          scrollers,
          lines: lines.length,
          checkoutVisible:
            cb.top >= 0 &&
            cb.bottom <= innerHeight + 0.5 &&
            (hit === checkout || checkout.contains(hit)),
          dockBottom: Math.round(dock.getBoundingClientRect().bottom),
          shippingVisible: !!sb && sb.top >= headBottom && sb.bottom <= innerHeight,
          clipped,
          lastReachable,
          sideways:
            drawer.scrollWidth > drawer.clientWidth + 1 ||
            document.documentElement.scrollWidth > innerWidth + 1,
          order: [
            ["shipping meter", top(".yl-cart-ship, .yl-cart-milestones")],
            [
              "last line",
              lines.length ? Math.round(lines[lines.length - 1].getBoundingClientRect().top) : null
            ],
            ["options disclosure", top(".yl-cart-options-toggle")],
            ["upsells", top(".yl-cart-upsell")],
            ["fine print", top(".yl-cart-note")]
          ]
        };
      });
      if (m.missing) {
        check(
          `${tag}: drawer, header, list, scroll region, dock, Checkout and fine print exist`,
          false
        );
        await closePageAndContext(page);
        continue;
      }
      check(`${tag}: the cart renders ${count} line(s)`, m.lines === count, `lines=${m.lines}`);
      check(
        `${tag}: the list and the footer are not scrollers of their own`,
        m.itemsOverflow === "visible" && m.regionOverflow === "visible",
        `items=${m.itemsOverflow} region=${m.regionOverflow}`
      );
      check(
        `${tag}: at most one box scrolls, and if it scrolls it is the drawer`,
        m.scrollers.length === 0 ||
          (m.scrollers.length === 1 && m.scrollers[0] === "yl-cart-drawer"),
        "scrollers: " + m.scrollers.join(", ")
      );
      check(`${tag}: the header is slim (${m.headH}px, at most 60)`, m.headH > 0 && m.headH <= 60);
      check(
        `${tag}: Checkout is docked and fully visible (dock bottom ${m.dockBottom} of ${m.vh})`,
        m.checkoutVisible && m.dockBottom <= m.vh + 0.5
      );
      check(`${tag}: the shipping row is visible beside the total`, m.shippingVisible);
      check(
        `${tag}: every line can be shown whole between the header and the dock`,
        m.clipped.length === 0,
        m.clipped.join("; ")
      );
      check(`${tag}: the last thing in the drawer scrolls clear of the dock`, m.lastReachable);
      check(`${tag}: nothing scrolls sideways`, m.sideways === false);
      if (count === 1) {
        const absent = m.order.filter((o) => o[1] === null).map((o) => o[0]);
        const tops = m.order.map((o) => o[1]);
        check(
          `${tag}: top shipping meter, then lines, options disclosure, upsells, and fine print`,
          absent.length === 0 && tops.every((t, i) => i === 0 || t > tops[i - 1]),
          absent.length ? "absent: " + absent.join(", ") : JSON.stringify(m.order)
        );
      }
      await closePageAndContext(page);
    }
  }
}

/* Desktop single-scroller layout (1280x800): one scroll band >= 500px between
   sticky header and sticky dock, no focus parked under either sticky edge when
   tabbing forward or backward, and dynamic ResizeObserver unpinning via
   data-yl-dock-tall when the dock outgrows 60% of the drawer (e.g. 200% zoom). */
async function testDesktopSingleScroller(browser, base) {
  const tag = "1280x800 desktop single-scroller";
  const page = await openCatalogueCart(browser, base, 1280, 800, { count: 3, pick: "any" });
  const m = await page.evaluate(() => {
    const drawer = document.getElementById("yl-cart-drawer");
    const head = drawer && drawer.querySelector(".yl-cart-head");
    const items = document.getElementById("yl-cart-items");
    const foot = document.getElementById("yl-cart-foot");
    const region = foot && foot.querySelector(".yl-cart-foot-scroll");
    const dock = foot && foot.querySelector(".yl-cart-foot-dock");
    if (!drawer || !head || !items || !foot || !region || !dock) return { missing: true };
    const name = (el) => el.id || String(el.className).split(" ")[0] || el.tagName;
    const scrollsDown = (el) =>
      /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1;
    const scrollers = [drawer]
      .concat(Array.from(drawer.querySelectorAll("*")))
      .filter(scrollsDown)
      .map(name);
    const hb = head.getBoundingClientRect();
    const db = dock.getBoundingClientRect();
    const lines = Array.from(items.querySelectorAll(".yl-cart-line"));
    return {
      lines: lines.length,
      footDisplay: getComputedStyle(foot).display,
      itemsOverflow: getComputedStyle(items).overflowY,
      regionOverflow: getComputedStyle(region).overflowY,
      scrollers,
      band: Math.round(db.top - hb.bottom),
      dockH: dock.offsetHeight,
      dockVar: parseFloat(drawer.style.getPropertyValue("--yl-cart-dock-h")) || 0
    };
  });
  if (m.missing) {
    check(`${tag}: drawer, header, items, footer, scroll region and dock exist`, false);
    await closePageAndContext(page);
    return;
  }
  check(`${tag}: 3-item cart renders 3 lines`, m.lines === 3, `lines=${m.lines}`);
  check(
    `${tag}: .yl-cart-foot uses display:contents and inner regions do not nest scrollers`,
    m.footDisplay === "contents" && m.itemsOverflow === "visible" && m.regionOverflow === "visible",
    JSON.stringify(m)
  );
  check(
    `${tag}: only .yl-cart-drawer scrolls vertically`,
    m.scrollers.length === 0 || (m.scrollers.length === 1 && m.scrollers[0] === "yl-cart-drawer"),
    "scrollers: " + m.scrollers.join(", ")
  );
  check(
    `${tag}: single scroll band is at least 500px (${m.band}px)`,
    m.band >= 500,
    `band=${m.band}`
  );

  // Expand options and verify aria-expanded + panel[hidden] toggle in lockstep, then Tab through.
  const optsToggleStates = await page.evaluate(() => {
    const read = () => {
      const t = document.querySelector("#yl-cart-foot .yl-cart-options-toggle");
      const p = document.getElementById("yl-cart-options-panel");
      return {
        expanded: t ? t.getAttribute("aria-expanded") : null,
        hidden: p ? p.hasAttribute("hidden") : null
      };
    };
    const before = read();
    document.querySelector("#yl-cart-foot .yl-cart-options-toggle")?.click();
    const afterOpen = read();
    document.querySelector("#yl-cart-foot .yl-cart-options-toggle")?.click();
    const afterClose = read();
    document.querySelector("#yl-cart-foot .yl-cart-options-toggle")?.click();
    const reOpened = read();
    return { before, afterOpen, afterClose, reOpened };
  });
  check(
    `${tag}: .yl-cart-options-toggle flips aria-expanded and #yl-cart-options-panel[hidden] together`,
    optsToggleStates.before.expanded === "false" &&
      optsToggleStates.before.hidden === true &&
      optsToggleStates.afterOpen.expanded === "true" &&
      optsToggleStates.afterOpen.hidden === false &&
      optsToggleStates.afterClose.expanded === "false" &&
      optsToggleStates.afterClose.hidden === true &&
      optsToggleStates.reOpened.expanded === "true" &&
      optsToggleStates.reOpened.hidden === false,
    JSON.stringify(optsToggleStates)
  );
  await waitForAnimationFrames(page, 2);
  await page.focus("#yl-cart-drawer .yl-cart-close");
  const focusViolations = [];
  const checkActive = async (dir, step) => {
    const res = await page.evaluate(() => {
      const el = document.activeElement;
      const drawer = document.getElementById("yl-cart-drawer");
      if (!el || !drawer || !drawer.contains(el)) return null;
      const head = drawer.querySelector(".yl-cart-head");
      const dock = drawer.querySelector(".yl-cart-foot-dock");
      if (head.contains(el) || dock.contains(el)) return null;
      const r = el.getBoundingClientRect();
      const hb = head.getBoundingClientRect();
      const db = dock.getBoundingClientRect();
      if (r.top < hb.bottom - 1 || r.bottom > db.top + 1) {
        return {
          el: el.tagName + "." + String(el.className).trim(),
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          headBottom: Math.round(hb.bottom),
          dockTop: Math.round(db.top)
        };
      }
      return null;
    });
    if (res) focusViolations.push({ dir, step, ...res });
  };
  for (let i = 0; i < 24; i++) {
    await page.keyboard.press("Tab");
    await waitForAnimationFrames(page, 1);
    await checkActive("fwd", i);
  }
  for (let i = 0; i < 24; i++) {
    await page.keyboard.down("Shift");
    await page.keyboard.press("Tab");
    await page.keyboard.up("Shift");
    await waitForAnimationFrames(page, 1);
    await checkActive("rev", i);
  }
  check(
    `${tag}: Tab and Shift+Tab never park focus underneath sticky header or dock`,
    focusViolations.length === 0,
    JSON.stringify(focusViolations.slice(0, 3))
  );

  // Verify ResizeObserver updates --yl-cart-dock-h and unpins dock under 200% zoom on desktop.
  await page.setViewport({ width: 1280, height: 520, deviceScaleFactor: 1 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  await waitForDomState(
    page,
    () => {
      const drawer = document.getElementById("yl-cart-drawer");
      const dock = drawer && drawer.querySelector(".yl-cart-foot-dock");
      if (!drawer || !dock) return false;
      const dockVar = parseFloat(drawer.style.getPropertyValue("--yl-cart-dock-h")) || 0;
      return (
        drawer.hasAttribute("data-yl-dock-tall") &&
        getComputedStyle(dock).position === "static" &&
        Math.abs(dock.offsetHeight - dockVar) <= 2
      );
    },
    { timeout: 3000 }
  ).catch(() => {});
  const zoomed = await page.evaluate(() => {
    const drawer = document.getElementById("yl-cart-drawer");
    const dock = drawer && drawer.querySelector(".yl-cart-foot-dock");
    return {
      drawerH: drawer.clientHeight,
      dockH: dock.offsetHeight,
      dockVar: parseFloat(drawer.style.getPropertyValue("--yl-cart-dock-h")) || 0,
      dockTall: drawer.hasAttribute("data-yl-dock-tall"),
      dockPos: getComputedStyle(dock).position
    };
  });
  check(
    `${tag}: 200% zoom triggers ResizeObserver, updates --yl-cart-dock-h, and unpins tall dock`,
    zoomed.dockTall === true &&
      zoomed.dockPos === "static" &&
      Math.abs(zoomed.dockH - zoomed.dockVar) <= 2,
    JSON.stringify(zoomed)
  );

  await page.evaluate(() => {
    document.documentElement.style.fontSize = "";
  });
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await waitForDomState(
    page,
    () => {
      const drawer = document.getElementById("yl-cart-drawer");
      const dock = drawer && drawer.querySelector(".yl-cart-foot-dock");
      if (!drawer || !dock) return false;
      const dockVar = parseFloat(drawer.style.getPropertyValue("--yl-cart-dock-h")) || 0;
      return (
        !drawer.hasAttribute("data-yl-dock-tall") &&
        getComputedStyle(dock).position === "sticky" &&
        Math.abs(dock.offsetHeight - dockVar) <= 2
      );
    },
    { timeout: 3000 }
  ).catch(() => {});
  const restored = await page.evaluate(() => {
    const drawer = document.getElementById("yl-cart-drawer");
    const dock = drawer && drawer.querySelector(".yl-cart-foot-dock");
    return {
      dockH: dock.offsetHeight,
      dockVar: parseFloat(drawer.style.getPropertyValue("--yl-cart-dock-h")) || 0,
      dockTall: drawer.hasAttribute("data-yl-dock-tall"),
      dockPos: getComputedStyle(dock).position
    };
  });
  check(
    `${tag}: restoring 1280x800 re-pins the dock and refreshes --yl-cart-dock-h`,
    restored.dockTall === false &&
      restored.dockPos === "sticky" &&
      Math.abs(restored.dockH - restored.dockVar) <= 2,
    JSON.stringify(restored)
  );
  await closePageAndContext(page);
}

/* F8 + F12: 16px text and 44px of height on every field, 44px on every
   button, and a pick-up picker that says when and where. */
async function testControlsAndPickup(browser, base) {
  for (const [w, h] of [
    [375, 667],
    [1200, 800]
  ]) {
    const tag = `${w}x${h}`;
    const page = await openCatalogueCart(browser, base, w, h, { count: 2 });
    await page.evaluate(() => {
      const toggle = document.querySelector("#yl-cart-foot .yl-cart-options-toggle");
      if (toggle && toggle.getAttribute("aria-expanded") === "false") toggle.click();
    });
    await waitForDomState(
      page,
      () =>
        document
          .querySelector("#yl-cart-foot .yl-cart-options-toggle")
          ?.getAttribute("aria-expanded") === "true",
      { timeout: 3000 }
    ).catch(() => {});
    await waitForAnimationFrames(page, 2);
    for (const [sel, inputSel] of [
      [
        "#yl-cart-foot .yl-cart-giftcard-toggle:not(.yl-cart-promo-toggle)",
        "#yl-cart-giftcard-input"
      ],
      ["#yl-cart-foot .yl-cart-promo-toggle", "#yl-cart-promo-input"]
    ]) {
      await page.evaluate((s) => {
        const el = document.querySelector(s);
        if (el) el.click();
      }, sel);
      await waitForDomState(
        page,
        (targetSel) => {
          const input = document.querySelector(targetSel);
          return Boolean(input && input.getBoundingClientRect().height > 0);
        },
        { arg: inputSel, timeout: 3000 }
      ).catch(() => {});
      await waitForAnimationFrames(page, 1);
    }
    for (const [sel, revealedSel] of [
      ["#yl-cart-pickup-checkbox", "#yl-cart-pickup-select"],
      ["#yl-cart-giftorder-checkbox", "#yl-cart-giftmessage-input"]
    ]) {
      await page.evaluate((s) => {
        const el = document.querySelector(s);
        if (el && !el.checked) el.click();
      }, sel);
      await waitForDomState(
        page,
        ({ boxSel, targetSel }) => {
          const box = document.querySelector(boxSel);
          const revealed = document.querySelector(targetSel);
          return Boolean(
            box && box.checked && revealed && revealed.getBoundingClientRect().height > 0
          );
        },
        { arg: { boxSel: sel, targetSel: revealedSel }, timeout: 3000 }
      ).catch(() => {});
      await waitForAnimationFrames(page, 1);
    }
    const m = await page.evaluate(() => {
      const drawer = document.getElementById("yl-cart-drawer");
      const visible = (el) => {
        const b = el.getBoundingClientRect();
        return b.width > 0 && b.height > 0;
      };
      const label = (el) =>
        el.id || String(el.className).split(" ").slice(0, 2).join(".") || el.tagName;
      const fields = Array.from(
        drawer.querySelectorAll('input:not([type="checkbox"]), select, textarea')
      )
        .filter(visible)
        .map((el) => ({
          name: label(el),
          font: parseFloat(getComputedStyle(el).fontSize),
          h: Math.round(el.getBoundingClientRect().height)
        }));
      /* A button's target is its own box, or the invisible ::after pad the
         stepper and bin buttons carry on a desktop. */
      const buttons = Array.from(drawer.querySelectorAll("button"))
        .filter(visible)
        .map((el) => {
          const b = el.getBoundingClientRect();
          const pad = getComputedStyle(el, "::after");
          const padded = pad && pad.content !== "none" && pad.position === "absolute";
          return {
            name: label(el),
            w: Math.round(Math.max(b.width, padded ? parseFloat(pad.width) || 0 : 0)),
            h: Math.round(Math.max(b.height, padded ? parseFloat(pad.height) || 0 : 0))
          };
        });
      const boxes = Array.from(drawer.querySelectorAll('input[type="checkbox"]'))
        .filter(visible)
        .map((el) => {
          const lab = el.closest("label");
          return { name: label(el), h: lab ? Math.round(lab.getBoundingClientRect().height) : 0 };
        });
      const select = document.getElementById("yl-cart-pickup-select");
      const detail = document.getElementById("yl-cart-pickup-detail");
      const option = select ? select.options[select.selectedIndex] : null;
      const part = (cls) => {
        const el = detail ? detail.querySelector(cls) : null;
        return el ? el.textContent : null;
      };
      /* A <select> does not report overflow, so "does the chosen option
         fit" is measured: the text in the select's own font against the
         room inside its padding (the padding is where the arrow lives). */
      let textWidth = null;
      let room = null;
      if (select && option) {
        const cs = getComputedStyle(select);
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        textWidth = Math.ceil(ctx.measureText(option.textContent).width);
        room = Math.floor(
          select.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
        );
      }
      return {
        fields,
        buttons,
        boxes,
        pickup: select
          ? {
              options: select.options.length,
              text: option ? option.textContent : "",
              value: select.value,
              textWidth,
              room,
              describedBy: select.getAttribute("aria-describedby"),
              when: part(".yl-cart-pickup-when"),
              where: part(".yl-cart-pickup-where"),
              detailShown: !!detail && detail.getBoundingClientRect().height > 0
            }
          : null
      };
    });
    const wanted = [
      "yl-cart-giftcard-input",
      "yl-cart-promo-input",
      "yl-cart-pickup-select",
      "yl-cart-giftmessage-input"
    ];
    const fieldNames = m.fields.map((f) => f.name);
    check(
      `${tag}: both code boxes, the market picker and the gift note are on show`,
      wanted.every((n) => fieldNames.includes(n)),
      "fields: " + fieldNames.join(", ")
    );
    const smallFields = m.fields.filter((f) => f.font < 16 || f.h < 44);
    check(
      `${tag}: all ${m.fields.length} fields are 16px text in a box at least 44px tall`,
      m.fields.length >= 4 && smallFields.length === 0,
      smallFields.map((f) => `${f.name} ${f.font}px/${f.h}px`).join("; ")
    );
    const smallButtons = m.buttons.filter((b) => b.h < 44 || b.w < 44);
    check(
      `${tag}: all ${m.buttons.length} buttons are at least 44x44`,
      m.buttons.length >= 8 && smallButtons.length === 0,
      smallButtons.map((b) => `${b.name} ${b.w}x${b.h}`).join("; ")
    );
    check(
      `${tag}: all ${m.boxes.length} tick boxes sit in a label at least 44px tall`,
      m.boxes.length >= 3 && m.boxes.every((b) => b.h >= 44),
      JSON.stringify(m.boxes)
    );
    const p = m.pickup;
    check(`${tag}: the market picker offers both fixture markets`, !!p && p.options === 2);
    if (p) {
      check(
        `${tag}: the option names the market and its date, and fits (${p.textWidth}px of text in ${p.room}px)`,
        p.text === "Fixture Night Market, Mar 7" && p.textWidth > 0 && p.textWidth <= p.room,
        p.text
      );
      check(
        `${tag}: the option's value is still the label checkout matches on`,
        p.value === "Fixture Night Market — March 7, 2099 · Saturday, 5pm to 9pm (Landrum, SC)",
        p.value
      );
      check(
        `${tag}: day, hours and town are spelled out under the picker, and tied to it`,
        p.detailShown &&
          p.when === "March 7, 2099 · Saturday, 5pm to 9pm" &&
          p.where === "The Old Depot, Landrum, SC" &&
          p.describedBy === "yl-cart-pickup-detail",
        JSON.stringify(p)
      );
      await page.select(
        "#yl-cart-pickup-select",
        FIXTURE_MARKETS[1].name +
          " — " +
          FIXTURE_MARKETS[1].dateLabel +
          " (" +
          FIXTURE_MARKETS[1].location +
          ")"
      );
      await waitForDomState(
        page,
        () =>
          document.querySelector("#yl-cart-pickup-detail .yl-cart-pickup-when")?.textContent ===
          "April 11, 2099 · Saturday, 10am to 4pm",
        { timeout: 3000 }
      ).catch(() => {});
      const after = await page.evaluate(() => {
        const part = (cls) => {
          const el = document.querySelector("#yl-cart-pickup-detail " + cls);
          return el ? el.textContent : null;
        };
        return {
          when: part(".yl-cart-pickup-when"),
          where: part(".yl-cart-pickup-where"),
          stored: localStorage.getItem("yl_cart_pickup_market")
        };
      });
      check(
        `${tag}: choosing the other market rewrites the detail line and stores its label`,
        after.when === "April 11, 2099 · Saturday, 10am to 4pm" &&
          after.where === "Rail Yard, Tryon, NC" &&
          /Second Fixture Fair/.test(after.stored || ""),
        JSON.stringify(after)
      );
    }
    await closePageAndContext(page);
  }
}

/* F2: the page behind the open drawer does not move. Real input, through the
   compositor: a finger's touch events on the phone, a wheel on the desktop.
   (CDP's synthesized TOUCH gesture resolves without moving anything on the
   Linux runners, 2026-12-11; touch events are what a finger sends anyway.)
   scrollTo() from script would prove nothing, it ignores overflow:hidden. */
async function testScrollLock(browser, base) {
  for (const [w, h, source] of [
    [375, 667, "touch"],
    [1200, 800, "mouse"]
  ]) {
    const tag = `${w}x${h}`;
    const page = await openCatalogueCart(browser, base, w, h, { count: 2 });
    const cdp = await page.createCDPSession();
    const state = () =>
      page.evaluate(() => ({
        y: Math.round(window.scrollY),
        max: document.documentElement.scrollHeight - innerHeight,
        open: document.getElementById("yl-cart-drawer").matches(":popover-open")
      }));
    const swipe = async (x, y) => {
      const send = (type, at) =>
        cdp.send("Input.dispatchTouchEvent", {
          type,
          touchPoints: at === undefined ? [] : [{ x, y: at }]
        });
      await send("touchStart", y);
      for (let moved = 20; moved <= 500; moved += 20) {
        await send("touchMove", y - moved);
        await waitForAnimationFrames(page, 1);
      }
      await send("touchEnd");
    };
    const drag = (x, y) =>
      source === "touch"
        ? swipe(x, y)
        : cdp.send("Input.synthesizeScrollGesture", {
            x,
            y,
            yDistance: -500,
            speed: 1600,
            gestureSourceType: source
          });
    /* Positive control first: with the drawer shut the same gesture must
       move the page, or the assertions below would pass on a dead gesture. */
    await page.evaluate(() => window.YLCart.close());
    await waitForDomState(
      page,
      () => !document.getElementById("yl-cart-drawer").matches(":popover-open"),
      { timeout: 3000 }
    ).catch(() => {});
    await waitForAnimations(page, "#yl-cart-drawer");
    await page.evaluate(() => window.scrollTo({ top: 600, behavior: "instant" }));
    await waitForDomState(page, () => Math.round(window.scrollY) === 600, { timeout: 3000 }).catch(
      () => {}
    );
    await waitForScrollSettled(page, { stableFrames: 2 });
    const start = await state();
    await drag(Math.round(w / 3), Math.round(h / 2));
    await waitForDomState(page, () => Math.round(window.scrollY) > 800, { timeout: 3000 }).catch(
      () => {}
    );
    await waitForScrollSettled(page, { stableFrames: 2 });
    const moved = await state();
    check(
      `${tag}: control: the page is long enough to scroll and the gesture moves it (${start.y} -> ${moved.y})`,
      start.max > 1500 && start.y === 600 && moved.y > start.y + 200
    );
    await page.evaluate(() => window.scrollTo({ top: 600, behavior: "instant" }));
    await waitForDomState(page, () => Math.round(window.scrollY) === 600, { timeout: 3000 }).catch(
      () => {}
    );
    await waitForScrollSettled(page, { stableFrames: 2 });
    await page.evaluate(() => window.YLCart.open());
    await waitForDomState(
      page,
      () => document.getElementById("yl-cart-drawer").matches(":popover-open"),
      { timeout: 3000 }
    ).catch(() => {});
    await waitForDrawerSettled(page);
    const opened = await state();
    const spots =
      source === "touch"
        ? [
            ["the header", Math.round(w / 2), 30],
            ["the dock", Math.round(w / 2), h - 150],
            ["the lines", Math.round(w / 2), Math.round(h / 3)]
          ]
        : [
            ["the backdrop", 300, Math.round(h / 2)],
            ["the header", w - 200, 40],
            ["the lines", w - 200, 160]
          ];
    const after = [];
    for (const [name, x, y] of spots) {
      await drag(x, y);
      await waitForScrollSettled(page, { stableFrames: 3 });
      /* Twice over the scrolling parts: the second gesture starts with that
         box already at its end, which is when a scroll chains outward. */
      await drag(x, y);
      await waitForScrollSettled(page, { stableFrames: 3 });
      after.push([name, (await state()).y]);
    }
    const closing = await state();
    check(`${tag}: the drawer is open for the gestures`, opened.open && closing.open);
    check(
      `${tag}: the page stays at ${opened.y} under a ${source} scroll on ${spots.map((s) => s[0]).join(", ")}`,
      opened.y === 600 && after.every((a) => a[1] === 600),
      JSON.stringify(after)
    );
    await page.evaluate(() => window.YLCart.close());
    await waitForDomState(
      page,
      () => !document.getElementById("yl-cart-drawer").matches(":popover-open"),
      { timeout: 3000 }
    ).catch(() => {});
    await waitForAnimations(page, "#yl-cart-drawer");
    await drag(Math.round(w / 3), Math.round(h / 2));
    await waitForDomState(page, () => Math.round(window.scrollY) > 800, { timeout: 3000 }).catch(
      () => {}
    );
    await waitForScrollSettled(page, { stableFrames: 2 });
    const released = await state();
    check(
      `${tag}: closing the drawer gives the page its scroll back (${closing.y} -> ${released.y})`,
      released.y > closing.y + 200
    );
    await closePageAndContext(page);
  }
}

/* F2, the other half: locking the page must not shove it sideways. A
   scrollbar that takes up width is forced here (headless Chromium hides
   scrollbars by default, and macOS overlays them), so the measurement means
   the same thing on every machine. */
async function testScrollbarGutter(base) {
  const browser = await launchBrowser({
    ignoreDefaultArgs: ["--hide-scrollbars"]
  });
  try {
    for (const classic of [true, false]) {
      const tag = classic ? "1200x800, classic scrollbar" : "1200x800, no scrollbar";
      const page = await openCatalogueCart(browser, base, 1200, 800, { count: 2 });
      await page.evaluate(() => window.YLCart.close());
      await waitForDomState(
        page,
        () =>
          !document.getElementById("yl-cart-drawer").matches(":popover-open") &&
          getComputedStyle(document.documentElement).overflowY !== "hidden",
        { timeout: 3000 }
      ).catch(() => {});
      await waitForAnimations(page, "#yl-cart-drawer");
      await page.addStyleTag({
        content: classic
          ? "html::-webkit-scrollbar{width:16px;background:#888}html::-webkit-scrollbar-thumb{background:#444}"
          : "html::-webkit-scrollbar{display:none}"
      });
      await waitForAnimationFrames(page, 2);
      /* Where the page's own boxes sit: the body, the header and the main
         column, by their left and right edges. (documentElement.clientWidth
         is no use here: it reports the full window once the scrollbar is
         hidden, whether or not its gutter is still reserved.) */
      const read = () =>
        page.evaluate(() => {
          const edges = {};
          ["body", "header", "main"].forEach((sel) => {
            const el = document.querySelector(sel);
            if (!el) return;
            const b = el.getBoundingClientRect();
            edges[sel] = [Math.round(b.left * 10) / 10, Math.round(b.right * 10) / 10];
          });
          return {
            gutter: innerWidth - document.documentElement.clientWidth,
            edges,
            flagged: document.documentElement.hasAttribute("data-yl-scroll-gutter"),
            overflow: getComputedStyle(document.documentElement).overflowY
          };
        });
      const same = (a, b) => JSON.stringify(a.edges) === JSON.stringify(b.edges);
      const before = await read();
      check(
        `${tag}: body, header and main are there to measure`,
        Object.keys(before.edges).length === 3,
        JSON.stringify(before.edges)
      );
      check(
        `${tag}: the page ${classic ? "has a 16px scrollbar" : "has no scrollbar width"} before the drawer opens`,
        classic ? before.gutter === 16 : before.gutter === 0,
        JSON.stringify(before)
      );
      await page.evaluate(() => window.YLCart.open());
      await waitForDomState(
        page,
        () =>
          document.getElementById("yl-cart-drawer").matches(":popover-open") &&
          getComputedStyle(document.documentElement).overflowY === "hidden",
        { timeout: 3000 }
      ).catch(() => {});
      await waitForDrawerSettled(page);
      const open = await read();
      check(
        `${tag}: the open drawer locks <html> (overflow ${open.overflow})`,
        open.overflow === "hidden"
      );
      check(
        `${tag}: opening the drawer does not move the page sideways (body ${before.edges.body} -> ${open.edges.body})`,
        same(before, open),
        JSON.stringify({ before: before.edges, open: open.edges })
      );
      check(
        `${tag}: the gutter is kept only where there was a scrollbar to keep`,
        open.flagged === classic
      );
      await page.evaluate(() => window.YLCart.close());
      await waitForDomState(
        page,
        () =>
          !document.getElementById("yl-cart-drawer").matches(":popover-open") &&
          getComputedStyle(document.documentElement).overflowY !== "hidden",
        { timeout: 3000 }
      ).catch(() => {});
      await waitForAnimations(page, "#yl-cart-drawer");
      const closed = await read();
      check(
        `${tag}: closing puts the page back exactly`,
        same(before, closed) && closed.gutter === before.gutter && closed.overflow !== "hidden",
        JSON.stringify(closed)
      );
      if (classic) {
        /* Control: switch the kept gutter off and the same measurement must
           see the page jump, or the "does not move" above proves nothing. */
        await page.addStyleTag({
          content:
            "html[data-yl-scroll-gutter]{scrollbar-gutter:auto !important;padding-right:0 !important}"
        });
        await page.evaluate(() => window.YLCart.open());
        await waitForDomState(
          page,
          () =>
            document.getElementById("yl-cart-drawer").matches(":popover-open") &&
            getComputedStyle(document.documentElement).overflowY === "hidden",
          { timeout: 3000 }
        ).catch(() => {});
        await waitForDrawerSettled(page);
        const unkept = await read();
        check(
          `${tag}: control: without the kept gutter the page would widen by the scrollbar (body right ${before.edges.body[1]} -> ${unkept.edges.body[1]})`,
          unkept.overflow === "hidden" && unkept.edges.body[1] === before.edges.body[1] + 16,
          JSON.stringify(unkept.edges)
        );
      }
      await closePageAndContext(page);
    }
  } finally {
    await browser.close();
  }
}

/* F6 + F7: "+", "-" and remove keep focus in the drawer and say what they
   did; Undo is a real control that waits for whoever is on it. */
async function testFocusAndUndo(browser, base) {
  const page = await openCatalogueCart(browser, base, 1200, 800, { count: 2 });
  const tag = "1200x800";
  const where = () =>
    page.evaluate(() => {
      const a = document.activeElement;
      const lives = Array.from(document.querySelectorAll('.sr-only[aria-live="polite"]')).map(
        (el) => el.textContent
      );
      return {
        tag: a ? a.tagName : "",
        action: a && a.getAttribute ? a.getAttribute("data-cart-action") : null,
        key: a && a.getAttribute ? a.getAttribute("data-key") : null,
        cls: a ? String(a.className) : "",
        lives,
        qty: Array.from(document.querySelectorAll("#yl-cart-items .yl-cart-qty-val")).map((el) =>
          el.textContent.trim()
        )
      };
    });
  const firstKey = await page.evaluate(() => {
    const inc = document.querySelector('#yl-cart-items [data-cart-action="inc"]');
    if (!inc) return null;
    inc.focus();
    return inc.getAttribute("data-key");
  });
  check(
    `${tag}: the first line has a "+" to focus`,
    typeof firstKey === "string" && firstKey.length > 0
  );
  await page.keyboard.press("Enter");
  await waitForDomState(
    page,
    () => document.querySelector("#yl-cart-items .yl-cart-qty-val")?.textContent.trim() === "2",
    { timeout: 3000 }
  ).catch(() => {});
  await waitForAnimationFrames(page, 2);
  let s = await where();
  check(
    `${tag}: after "+" focus is on the same line's "+" (was <body>)`,
    s.action === "inc" && s.key === firstKey && s.qty[0] === "2",
    JSON.stringify({ tag: s.tag, action: s.action, key: s.key, qty: s.qty })
  );
  check(
    `${tag}: "+" is announced with the new quantity and total`,
    s.lives.some((t) => /^Quantity 2, estimated total \$\d/.test(t)),
    JSON.stringify(s.lives)
  );
  await page.evaluate((key) => {
    const dec = Array.from(
      document.querySelectorAll('#yl-cart-items [data-cart-action="dec"]')
    ).find((el) => el.getAttribute("data-key") === key);
    if (dec) dec.focus();
  }, firstKey);
  await page.keyboard.press("Enter");
  await waitForDomState(
    page,
    () => document.querySelector("#yl-cart-items .yl-cart-qty-val")?.textContent.trim() === "1",
    { timeout: 3000 }
  ).catch(() => {});
  await waitForAnimationFrames(page, 2);
  s = await where();
  check(
    `${tag}: after "-" focus is on the same line's "-"`,
    s.action === "dec" && s.key === firstKey && s.qty[0] === "1",
    JSON.stringify({ tag: s.tag, action: s.action, key: s.key, qty: s.qty })
  );
  check(
    `${tag}: "-" is announced with the new quantity and total`,
    s.lives.some((t) => /^Quantity 1, estimated total \$\d/.test(t)),
    JSON.stringify(s.lives)
  );
  const removedName = await page.evaluate((key) => {
    const rm = Array.from(
      document.querySelectorAll('#yl-cart-items [data-cart-action="remove"]')
    ).find((el) => el.getAttribute("data-key") === key);
    if (!rm) return null;
    rm.focus();
    return rm.closest(".yl-cart-line").querySelector(".yl-cart-name").textContent.trim();
  }, firstKey);
  check(`${tag}: the first line has a remove button to focus`, !!removedName);
  await page.keyboard.press("Enter");
  await waitForDomState(
    page,
    () => document.activeElement?.getAttribute?.("data-cart-action") === "undo",
    { timeout: 3000 }
  ).catch(() => {});
  await waitForAnimationFrames(page, 2);
  s = await where();
  check(
    `${tag}: after remove focus is on Undo (was <body>)`,
    s.action === "undo" && /yl-cart-undo-btn/.test(s.cls),
    JSON.stringify({ tag: s.tag, action: s.action, cls: s.cls })
  );
  check(
    `${tag}: the removal is announced, with the way back`,
    s.lives.includes("Removed " + removedName + ". Undo available"),
    JSON.stringify(s.lives)
  );
  const undo = () =>
    page.evaluate(() => {
      const notice = document.querySelector("#yl-cart-foot .yl-cart-undo-notice");
      const btn = notice && notice.querySelector(".yl-cart-undo-btn");
      if (!notice || !btn) return null;
      const b = btn.getBoundingClientRect();
      const cs = getComputedStyle(btn);
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return {
        role: notice.getAttribute("role"),
        inDock: !!notice.closest(".yl-cart-foot-dock"),
        w: Math.round(b.width),
        h: Math.round(b.height),
        borderStyle: cs.borderTopStyle,
        transparent: cs.backgroundColor === "rgba(0, 0, 0, 0)",
        onScreen: b.top >= 0 && b.bottom <= innerHeight && (hit === btn || btn.contains(hit)),
        x: b.left + b.width / 2,
        y: b.top + b.height / 2
      };
    });
  const u = await undo();
  check(`${tag}: the Undo notice is rendered`, !!u);
  if (u) {
    check(
      `${tag}: the notice is a status, docked and on screen`,
      u.role === "status" && u.inDock && u.onScreen,
      JSON.stringify(u)
    );
    check(
      `${tag}: Undo is a styled ${u.w}x${u.h} control (was the browser's 48x21 default)`,
      u.w >= 44 && u.h >= 44 && u.borderStyle === "solid" && u.transparent
    );
    /* The notice's clock is 8s. Focus is on Undo for all of it. */
    await waitForIntentionalCooldown(
      8600,
      "cart Undo notice 8s auto-dismiss timer must pause while Undo has focus"
    );
    check(`${tag}: Undo is still there after 8.6s with focus on it`, !!(await undo()));
    /* Focus leaves, the pointer arrives: still someone on it. */
    await page.mouse.move(u.x, u.y);
    await page.evaluate(() => document.querySelector("#yl-cart-foot .yl-cart-checkout").focus());
    await waitForIntentionalCooldown(
      3600,
      "cart Undo notice auto-dismiss timer must pause while pointer hovers over Undo"
    );
    check(
      `${tag}: ...and still there with the pointer over it and focus elsewhere`,
      !!(await undo())
    );
    await page.mouse.move(40, 40);
    await waitForDomState(
      page,
      () => !document.querySelector("#yl-cart-foot .yl-cart-undo-notice"),
      { timeout: 6000 }
    ).catch(() => {});
    check(`${tag}: ...and gone once nobody is on it`, (await undo()) === null);
  }
  /* Undo itself: the line comes back and focus lands on it. */
  const secondKey = await page.evaluate(() => {
    const rm = document.querySelector('#yl-cart-items [data-cart-action="remove"]');
    if (!rm) return null;
    rm.focus();
    return rm.getAttribute("data-key");
  });
  check(`${tag}: a line is left to remove and bring back`, !!secondKey);
  await page.keyboard.press("Enter");
  await waitForDomState(
    page,
    () => document.activeElement?.getAttribute?.("data-cart-action") === "undo",
    { timeout: 3000 }
  ).catch(() => {});
  await page.keyboard.press("Enter");
  await waitForDomState(
    page,
    () => document.querySelectorAll("#yl-cart-items .yl-cart-qty-val").length === 1,
    { timeout: 3000 }
  ).catch(() => {});
  await waitForAnimationFrames(page, 2);
  s = await where();
  check(
    `${tag}: Undo restores the line and puts focus on it`,
    s.key === secondKey && s.action === "remove" && s.qty.length === 1,
    JSON.stringify({ action: s.action, key: s.key, qty: s.qty })
  );
  await closePageAndContext(page);
}

/* F9 (+ F1's synthetic half): what Checkout says while it waits, where a
   refusal is shown, and that neither moves the button. */
async function testCheckoutFailure(browser, base) {
  const tag = "375x667";
  let mode = "500";
  const page = await openCatalogueCart(browser, base, 375, 667, {
    count: 2,
    api: (url) => {
      if (!/\/api\/checkout$/.test(url)) return null;
      if (mode === "hang") return "hang";
      return { status: 500, body: { error: "internal" }, delay: 500 };
    }
  });
  const idle = await checkoutState(page);
  check(
    `${tag}: Checkout is there, enabled, reading "Checkout"`,
    !!idle && idle.label === "Checkout" && !idle.disabled
  );
  if (!idle) {
    await closePageAndContext(page);
    return;
  }
  await page.tap("#yl-cart-foot .yl-cart-checkout");
  await waitForDomState(
    page,
    () => {
      const btn = document.querySelector("#yl-cart-foot .yl-cart-checkout");
      return Boolean(btn && btn.textContent.trim() === "Starting checkout…" && btn.disabled);
    },
    { timeout: 3000 }
  ).catch(() => {});
  const waiting = await checkoutState(page);
  check(
    `${tag}: while the Worker is asked, the button says "Starting checkout…", not "Redirecting…"`,
    waiting.label === "Starting checkout…" && waiting.disabled === true,
    JSON.stringify(waiting)
  );
  await waitForDomState(
    page,
    () => {
      const btn = document.querySelector("#yl-cart-foot .yl-cart-checkout");
      const err = document.querySelector("#yl-cart-foot .yl-cart-error");
      return Boolean(btn && btn.textContent.trim() === "Checkout" && !btn.disabled && err);
    },
    { timeout: 4000 }
  ).catch(() => {});
  const failed = await checkoutState(page);
  check(
    `${tag}: a 500 gives the button back`,
    failed.label === "Checkout" && failed.disabled === false,
    JSON.stringify(failed)
  );
  check(
    `${tag}: the refusal is an alert in the slot above the button, on screen`,
    failed.errorRole === "alert" &&
      failed.errorInSlot &&
      failed.errorAboveButton &&
      failed.errorOnScreen,
    JSON.stringify(failed)
  );
  check(
    `${tag}: the error did not move Checkout (top ${idle.top} -> ${failed.top}; it used to jump 69px)`,
    failed.top === idle.top && failed.bottom === idle.bottom && failed.bottom <= failed.vh
  );
  check(
    `${tag}: the sentence carries no double hyphen`,
    failed.error === "Sorry, checkout isn't available right now. Please try again in a moment.",
    String(failed.error)
  );
  /* Retry against a Worker that never answers: the old refusal must not sit
     above a button that says it is trying again. */
  mode = "hang";
  await page.tap("#yl-cart-foot .yl-cart-checkout");
  await waitForDomState(
    page,
    () => {
      const btn = document.querySelector("#yl-cart-foot .yl-cart-checkout");
      const err = document.querySelector("#yl-cart-foot .yl-cart-error");
      return Boolean(
        btn && btn.textContent.trim() === "Starting checkout…" && btn.disabled && !err
      );
    },
    { timeout: 3000 }
  ).catch(() => {});
  const retry = await checkoutState(page);
  check(
    `${tag}: a retry clears the last attempt's error while it waits`,
    retry.label === "Starting checkout…" && retry.disabled === true && retry.error === null,
    JSON.stringify(retry)
  );
  check(`${tag}: ...and still has not moved the button`, retry.top === idle.top);
  await closePageAndContext(page);

  /* Offline: say so, instead of "try again in a moment". */
  const offline = await openCatalogueCart(browser, base, 375, 667, {
    count: 2,
    offline: true,
    api: (url) => (/\/api\/checkout$/.test(url) ? "abort" : null)
  });
  const off0 = await checkoutState(offline);
  await offline.tap("#yl-cart-foot .yl-cart-checkout");
  await waitForDomState(
    offline,
    () => {
      const btn = document.querySelector("#yl-cart-foot .yl-cart-checkout");
      const err = document.querySelector("#yl-cart-foot .yl-cart-error");
      return Boolean(btn && btn.textContent.trim() === "Checkout" && !btn.disabled && err);
    },
    { timeout: 4000 }
  ).catch(() => {});
  const off = await checkoutState(offline);
  check(
    `${tag}: offline, the error says so and names the fix`,
    !!off &&
      off.error === "Looks like you're offline. Check your connection, then try Checkout again." &&
      off.errorAboveButton &&
      off.label === "Checkout" &&
      off.disabled === false &&
      off.top === off0.top,
    JSON.stringify(off)
  );
  await closePageAndContext(offline);

  /* A URL exists: now it is "Redirecting…". The "URL" is a fragment, so the
     page stays put and the label can be read. Then the page-restore handler
     is fired by hand -- the real back/forward cache is testBackFromStripe's
     job -- to prove that it, and only a restore, gives the button back. */
  const going = await openCatalogueCart(browser, base, 375, 667, {
    count: 2,
    api: (url) =>
      /\/api\/checkout$/.test(url) ? { status: 200, body: { url: "#stay-here" }, delay: 300 } : null
  });
  await going.tap("#yl-cart-foot .yl-cart-checkout");
  await waitForDomState(
    going,
    () => {
      const btn = document.querySelector("#yl-cart-foot .yl-cart-checkout");
      return Boolean(btn && btn.textContent.trim() === "Starting checkout…" && btn.disabled);
    },
    { timeout: 3000 }
  ).catch(() => {});
  const asked = await checkoutState(going);
  await going
    .waitForFunction(
      () => {
        const btn = document.querySelector("#yl-cart-foot .yl-cart-checkout");
        return !!btn && btn.textContent.trim() === "Redirecting…";
      },
      { timeout: 2500 }
    )
    .catch(() => {});
  const sent = await checkoutState(going);
  check(
    `${tag}: "Starting checkout…" becomes "Redirecting…" only once the Worker has answered with a URL`,
    !!asked &&
      asked.label === "Starting checkout…" &&
      !!sent &&
      sent.label === "Redirecting…" &&
      sent.disabled === true,
    JSON.stringify({ asked, sent })
  );
  const hash = await going.evaluate(() => location.hash);
  check(`${tag}: the browser was sent where the Worker said (${hash})`, hash === "#stay-here");
  await going.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
  });
  await waitForAnimationFrames(going, 2);
  const fresh = await checkoutState(going);
  check(
    `${tag}: an ordinary pageshow (not a restore) leaves the redirect alone`,
    fresh.label === "Redirecting…" && fresh.disabled === true
  );
  await going.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await waitForDomState(
    going,
    () => {
      const btn = document.querySelector("#yl-cart-foot .yl-cart-checkout");
      return Boolean(btn && btn.textContent.trim() === "Checkout" && !btn.disabled);
    },
    { timeout: 3000 }
  ).catch(() => {});
  const back = await checkoutState(going);
  check(
    `${tag}: a page restored from the back/forward cache gets Checkout back`,
    back.label === "Checkout" && back.disabled === false,
    JSON.stringify(back)
  );
  await closePageAndContext(going);
}

/* F1, for real: check out, land on "Stripe", press Back. The page comes out
   of the back/forward cache frozen as it was left, and Checkout has to work.
   No request interception here (it switches the cache off): the fake Worker
   is the static server's own /api/checkout, and outside hosts are made
   unresolvable instead of blocked. */
async function testBackFromStripe(base) {
  const tag = "375x667 back/forward cache";
  const browser = await launchBrowser({
    extraArgs: [
      "--enable-features=BackForwardCache",
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"
    ]
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({
      width: 375,
      height: 667,
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true
    });
    await page.evaluateOnNewDocument(() => {
      window.addEventListener("pageshow", (e) => {
        window.__lastPageshowPersisted = e.persisted;
      });
    });
    await page.goto(base + "/index.html", { waitUntil: "load", timeout: 45000 });
    await page.waitForFunction(() => window.YLCart && typeof window.YLCart.addItem === "function", {
      timeout: 10000
    });
    await page.evaluate(() => {
      window.YLCart.clear();
      window.YLCart.addItem({ id: "miracle-balm", name: "Miracle Balm", price: 14, qty: 1 });
      window.YLCart.open();
    });
    await page.waitForSelector("#yl-cart-foot .yl-cart-checkout", {
      visible: true,
      timeout: 10000
    });
    await waitForDrawerSettled(page);
    /* What the button says on the way out is written down by the page
       itself, into sessionStorage, and read back on the far side: the
       service worker can answer the next page faster than any sleep here. */
    await page.evaluate(() => {
      const seen = [];
      const note = () => {
        const btn = document.querySelector("#yl-cart-foot .yl-cart-checkout");
        if (!btn) return;
        const entry = btn.textContent.trim() + (btn.disabled ? " (disabled)" : " (enabled)");
        if (seen[seen.length - 1] === entry) return;
        seen.push(entry);
        sessionStorage.setItem("__checkout_labels", JSON.stringify(seen));
      };
      note();
      new MutationObserver(note).observe(document.getElementById("yl-cart-foot"), {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true
      });
    });
    const landed = page.waitForNavigation({ waitUntil: "load", timeout: 20000 });
    await page.tap("#yl-cart-foot .yl-cart-checkout");
    await landed;
    const labels = await page.evaluate(() => sessionStorage.getItem("__checkout_labels"));
    check(
      `${tag}: on the way out the button said "Starting checkout…", then "Redirecting…", disabled throughout`,
      labels ===
        JSON.stringify([
          "Checkout (enabled)",
          "Starting checkout… (disabled)",
          "Redirecting… (disabled)"
        ]),
      String(labels)
    );
    check(
      `${tag}: checkout landed on the stand-in Stripe page`,
      page.url() === base + MOCK_STRIPE,
      page.url()
    );
    await waitForAnimationFrames(page, 2);
    await page.goBack({ waitUntil: "load", timeout: 20000 }).catch(() => {});
    await waitForDomState(
      page,
      () => {
        const btn = document.querySelector("#yl-cart-foot .yl-cart-checkout");
        if (
          location.pathname !== "/index.html" ||
          window.__lastPageshowPersisted !== true ||
          !btn ||
          btn.textContent.trim() !== "Checkout" ||
          btn.disabled
        ) {
          return false;
        }
        /* After a Chromium bfcache restore of a :popover-open top-layer drawer,
           DOM state is ready immediately, while the compositor hit-test tree can
           still route taps through to <html> for ~250-300ms. Wait until the
           Checkout button actually receives hit-testing at its center point. */
        const r = btn.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return Boolean(hit && (hit === btn || btn.contains(hit)));
      },
      { timeout: 5000 }
    ).catch(() => {});
    await waitForDrawerSettled(page);
    const restored = await page.evaluate(() => {
      const drawer = document.getElementById("yl-cart-drawer");
      return {
        url: location.pathname,
        persisted: window.__lastPageshowPersisted,
        drawerOpen: !!drawer && drawer.matches(":popover-open"),
        count: window.YLCart ? window.YLCart.count() : null
      };
    });
    check(
      `${tag}: Back restored the SAME document from the cache, drawer still open (the subject of this test)`,
      restored.url === "/index.html" &&
        restored.persisted === true &&
        restored.drawerOpen &&
        restored.count === 1,
      JSON.stringify(restored)
    );
    const back = await checkoutState(page);
    check(
      `${tag}: Checkout is enabled and reads "Checkout" again (it stayed dead on "Redirecting…")`,
      !!back && back.label === "Checkout" && back.disabled === false,
      JSON.stringify(back)
    );
    const again = page.waitForNavigation({ waitUntil: "load", timeout: 20000 });
    await page.tap("#yl-cart-foot .yl-cart-checkout");
    await again.catch(() => {});
    check(
      `${tag}: and a second tap checks out again`,
      page.url() === base + MOCK_STRIPE,
      page.url()
    );
    await page.close();
  } finally {
    await browser.close();
  }
}

/* F11: an upsell card holds still when tapped, the new line comes into
   view, and nothing already in a box or a set is suggested. */
async function testUpsells(browser, base) {
  const tag = "375x667";
  /* Two lines with a size or scent to them, so every plain product is free
     to be suggested. */
  const page = await openCatalogueCart(browser, base, 375, 667, { count: 2, pick: "options" });
  await page.evaluate(() => {
    const seen = (window.__scrollBehaviors = []);
    const native = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (opts) {
      if (this.classList && this.classList.contains("yl-cart-line")) {
        seen.push(opts && opts.behavior ? opts.behavior : "default");
      }
      return native.apply(this, arguments);
    };
    const first = document.querySelector("#yl-cart-foot .yl-cart-upsell-item");
    if (first) first.scrollIntoView({ behavior: "instant", block: "center" });
  });
  await waitForScrollSettled(page, { selector: "#yl-cart-drawer", stableFrames: 2 });
  const cards = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll("#yl-cart-foot .yl-cart-upsell-item")).map((el) => ({
        id: el.getAttribute("data-upsell-add"),
        added: el.classList.contains("is-added"),
        inert: el.getAttribute("aria-disabled") === "true",
        text: el.querySelector(".yl-cart-upsell-add").textContent.trim()
      }))
    );
  const under = (x, y) =>
    page.evaluate(
      (px, py) => {
        const hit = document.elementFromPoint(px, py);
        const card = hit && hit.closest ? hit.closest("[data-upsell-add]") : null;
        const a = document.activeElement;
        return {
          card: card ? card.getAttribute("data-upsell-add") : null,
          focus: a && a.getAttribute ? a.getAttribute("data-upsell-add") : null,
          focusTag: a ? a.tagName : "",
          ids: window.YLCart.items().map((i) => i.id)
        };
      },
      x,
      y
    );
  const before = await cards();
  check(
    `${tag}: three suggestions are on offer, none of them already in the cart`,
    before.length === 3 &&
      before.every((c) => !page.cartFixture.ids.includes(c.id) && /^\+ Add \$/.test(c.text)),
    JSON.stringify(before)
  );
  if (before.length !== 3) {
    await closePageAndContext(page);
    return;
  }
  const point = await page.evaluate(() => {
    const b = document.querySelector("#yl-cart-foot .yl-cart-upsell-item").getBoundingClientRect();
    return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) };
  });
  const target = before[0].id;
  await page.touchscreen.tap(point.x, point.y);
  await waitForDomState(
    page,
    (id) => {
      const first = document.querySelector("#yl-cart-foot .yl-cart-upsell-item");
      return Boolean(
        first &&
        first.getAttribute("data-upsell-add") === id &&
        first.classList.contains("is-added") &&
        first.getAttribute("aria-disabled") === "true"
      );
    },
    { arg: target, timeout: 3000 }
  ).catch(() => {});
  await waitForAnimationFrames(page, 1);
  const held = await cards();
  const h1 = await under(point.x, point.y);
  check(
    `${tag}: the tapped card stays where it is and says "Added"`,
    held[0].id === target &&
      held[0].added &&
      held[0].inert &&
      held[0].text === "Added" &&
      h1.card === target,
    JSON.stringify({ held, under: h1.card })
  );
  check(
    `${tag}: the other two cards have not moved`,
    held.length === 3 && held[1].id === before[1].id && held[2].id === before[2].id
  );
  check(`${tag}: focus is on the tapped card (was <body>)`, h1.focus === target, h1.focusTag);
  check(
    `${tag}: the product was added once`,
    h1.ids.filter((id) => id === target).length === 1 && h1.ids.length === 3
  );
  /* The second half of a double tap, same spot. */
  await page.touchscreen.tap(point.x, point.y);
  await waitForAnimationFrames(page, 2);
  const h2 = await under(point.x, point.y);
  check(
    `${tag}: a second tap on the same spot adds nothing (it used to buy the next product)`,
    h2.ids.length === 3 && JSON.stringify(h2.ids) === JSON.stringify(h1.ids),
    JSON.stringify(h2.ids)
  );
  await waitForDomState(
    page,
    () => Array.isArray(window.__scrollBehaviors) && window.__scrollBehaviors.length >= 1,
    { timeout: 3000 }
  ).catch(() => {});
  await waitForScrollSettled(page, { selector: "#yl-cart-drawer", stableFrames: 3, timeout: 3000 });
  const shown = await page.evaluate((id) => {
    const rm = Array.from(
      document.querySelectorAll('#yl-cart-items [data-cart-action="remove"]')
    ).find((el) => el.getAttribute("data-key").split("|")[0] === id);
    const line = rm && rm.closest(".yl-cart-line");
    if (!line) return null;
    const b = line.getBoundingClientRect();
    const head = document.querySelector("#yl-cart-drawer .yl-cart-head").getBoundingClientRect();
    const dock = document.querySelector("#yl-cart-foot .yl-cart-foot-dock").getBoundingClientRect();
    return {
      whole: b.top >= head.bottom - 0.5 && b.bottom <= dock.top + 0.5,
      top: Math.round(b.top),
      bottom: Math.round(b.bottom),
      behaviors: window.__scrollBehaviors.slice()
    };
  }, target);
  check(
    `${tag}: the new line is brought into view, whole, between the header and the dock`,
    !!shown && shown.whole,
    JSON.stringify(shown)
  );
  check(
    `${tag}: ...with a smooth scroll (reduced motion is the next case)`,
    !!shown && shown.behaviors.length === 1 && shown.behaviors[0] === "smooth",
    JSON.stringify(shown && shown.behaviors)
  );
  await waitForDomState(
    page,
    (id) => {
      const first = document.querySelector("#yl-cart-foot .yl-cart-upsell-item");
      return Boolean(first && first.getAttribute("data-upsell-add") !== id);
    },
    { arg: target, timeout: 4000 }
  ).catch(() => {});
  await waitForAnimationFrames(page, 2);
  const released = await cards();
  const focusAfter = await page.evaluate(() => {
    const a = document.activeElement;
    return {
      tag: a ? a.tagName : "",
      upsell: a && a.getAttribute ? a.getAttribute("data-upsell-add") : null
    };
  });
  check(
    `${tag}: after the pause the Added card gives way to a NEW suggestion in the same slot`,
    released.length === 3 &&
      released[0].id !== target &&
      !released[0].added &&
      !before.map((c) => c.id).includes(released[0].id) &&
      released[1].id === before[1].id &&
      released[2].id === before[2].id,
    JSON.stringify(released)
  );
  check(
    `${tag}: focus moves to what replaced it, not to <body>`,
    focusAfter.upsell === released[0].id,
    JSON.stringify(focusAfter)
  );
  await closePageAndContext(page);

  const calm = await openCatalogueCart(browser, base, 375, 667, {
    count: 2,
    pick: "options",
    reducedMotion: true
  });
  await calm.evaluate(() => {
    const seen = (window.__scrollBehaviors = []);
    const native = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (opts) {
      if (this.classList && this.classList.contains("yl-cart-line")) {
        seen.push(opts && opts.behavior ? opts.behavior : "default");
      }
      return native.apply(this, arguments);
    };
    const first = document.querySelector("#yl-cart-foot .yl-cart-upsell-item");
    if (first) first.click();
  });
  await waitForDomState(
    calm,
    () => Array.isArray(window.__scrollBehaviors) && window.__scrollBehaviors.length >= 1,
    { timeout: 3000 }
  ).catch(() => {});
  const calmSeen = await calm.evaluate(() => window.__scrollBehaviors.slice());
  check(
    `${tag}: with prefers-reduced-motion the reveal does not animate`,
    calmSeen.length === 1 && calmSeen[0] === "auto",
    JSON.stringify(calmSeen)
  );
  await closePageAndContext(calm);

  /* A box, and a gift set, already hold their members. */
  const boxed = await openCatalogueCart(browser, base, 375, 667, { count: 1, pick: "options" });
  const r = await boxed.evaluate(() => {
    const ids = () =>
      Array.from(document.querySelectorAll("#yl-cart-foot .yl-cart-upsell-item")).map((el) =>
        el.getAttribute("data-upsell-add")
      );
    const plain = window.YL_PRODUCTS.products.filter(
      (p) =>
        !(p.variants && p.variants.options && p.variants.options.length) &&
        p.stock !== 0 &&
        !p.comingSoon &&
        p.id !== "yallternative-gift-card"
    );
    const plainIds = plain.map((p) => p.id);
    const members = plainIds.slice(0, 3);
    window.YLCart.clear();
    const boxAdded = window.YLCart.addCustomBox({ productIds: members, price: 30 });
    const withBox = ids();
    window.YLCart.clear();
    const bundle = (window.YL_PRODUCTS.bundles || []).find(
      (b) =>
        Array.isArray(b.productIds) && b.productIds.some((id) => plainIds.slice(0, 3).includes(id))
    );
    let withSet = null;
    let setMembers = [];
    if (bundle) {
      setMembers = bundle.productIds.slice();
      window.YLCart.addItem({
        id: "bundle-" + bundle.id,
        name: bundle.name,
        price: bundle.price || 30,
        qty: 1
      });
      withSet = ids();
    }
    return {
      plainCount: plainIds.length,
      members,
      boxAdded,
      withBox,
      bundleId: bundle ? bundle.id : null,
      setMembers,
      withSet,
      lines: window.YLCart.items().map((i) => i.id)
    };
  });
  check(
    `${tag}: a Build-a-Box of the first three suggestions went into the cart`,
    r.boxAdded !== false && r.plainCount > 3,
    JSON.stringify({ boxAdded: r.boxAdded, plain: r.plainCount })
  );
  check(
    `${tag}: with that box in the cart, suggestions exist and none is a product inside it`,
    r.withBox.length > 0 && r.withBox.every((id) => !r.members.includes(id)),
    JSON.stringify({ members: r.members, suggested: r.withBox })
  );
  check(
    `${tag}: the catalogue has a gift set holding a suggestible product, and it went into the cart`,
    !!r.bundleId && r.lines.length === 1 && r.lines[0] === "bundle-" + r.bundleId,
    JSON.stringify({ bundle: r.bundleId, lines: r.lines })
  );
  if (r.withSet) {
    check(
      `${tag}: with that set in the cart, suggestions exist and none is a product inside it`,
      r.withSet.length > 0 && r.withSet.every((id) => !r.setMembers.includes(id)),
      JSON.stringify({ members: r.setMembers, suggested: r.withSet })
    );
  }
  await closePageAndContext(boxed);

  /* Scope cart upsell fade to .yl-cart-upsell-track::after so multi-variant
     and single-variant rows both get a full-height right-edge fade without
     overlapping .yl-cart-upsell-title or the 4px scrollbar. */
  const measureUpsellFade = (p) =>
    p.evaluate(() => {
      const upsell = document.querySelector("#yl-cart-foot .yl-cart-upsell");
      const title = upsell && upsell.querySelector(".yl-cart-upsell-title");
      const track = upsell && upsell.querySelector(".yl-cart-upsell-track");
      const list = track && track.querySelector(".yl-cart-upsell-list");
      const wraps = list ? Array.from(list.querySelectorAll(".yl-cart-upsell-wrap")) : [];
      const variants = list ? list.querySelectorAll(".yl-cart-upsell-variant").length : 0;
      if (!upsell || !title || !track || !list || !wraps.length) {
        return {
          missing: true,
          hasUpsell: !!upsell,
          hasTitle: !!title,
          hasTrack: !!track,
          hasList: !!list,
          wrapCount: wraps.length
        };
      }
      const outerAfter = getComputedStyle(upsell, "::after");
      const trackAfter = getComputedStyle(track, "::after");
      const trackRect = track.getBoundingClientRect();
      const titleRect = title.getBoundingClientRect();
      const wrapRects = wraps.map((w) => w.getBoundingClientRect());
      const wrapTop = Math.min(...wrapRects.map((r) => r.top));
      const wrapBottom = Math.max(...wrapRects.map((r) => r.bottom));
      const wrapHeight = Math.max(...wrapRects.map((r) => r.height));
      const topPx = parseFloat(trackAfter.top);
      const bottomPx = parseFloat(trackAfter.bottom);
      const heightPx = parseFloat(trackAfter.height);
      const widthPx = parseFloat(trackAfter.width);
      const fadeTop = trackRect.top + topPx;
      const fadeBottom = fadeTop + heightPx;
      const scrollbarHeight = Math.max(0, list.offsetHeight - list.clientHeight);
      return {
        missing: false,
        titleOutsideTrack: !track.contains(title),
        listInsideTrack: track.contains(list),
        outerAfterContent: outerAfter.content,
        afterContent: trackAfter.content,
        afterPosition: trackAfter.position,
        afterPointerEvents: trackAfter.pointerEvents,
        afterBackgroundImage: trackAfter.backgroundImage,
        wrapCount: wraps.length,
        variantCount: variants,
        wrapTop: Math.round(wrapTop * 10) / 10,
        wrapBottom: Math.round(wrapBottom * 10) / 10,
        wrapHeight: Math.round(wrapHeight * 10) / 10,
        titleBottom: Math.round(titleRect.bottom * 10) / 10,
        trackBottom: Math.round(trackRect.bottom * 10) / 10,
        fadeTop: Math.round(fadeTop * 10) / 10,
        fadeBottom: Math.round(fadeBottom * 10) / 10,
        fadeHeight: Math.round(heightPx * 10) / 10,
        fadeWidth: Math.round(widthPx * 10) / 10,
        bottomPx: Math.round(bottomPx * 10) / 10,
        scrollbarHeight
      };
    });

  for (const [w, h] of [
    [375, 667],
    [1280, 800]
  ]) {
    const vp = `${w}x${h}`;
    /* Put a single plain item in the cart so multi-variant products are
       suggested in the upsell row. */
    const fadePage = await openCatalogueCart(browser, base, w, h, { count: 1, pick: "plain" });
    await fadePage.evaluate(() => {
      const track = document.querySelector("#yl-cart-foot .yl-cart-upsell-track");
      if (track) track.scrollIntoView({ behavior: "instant", block: "center" });
    });
    await waitForScrollSettled(fadePage, { selector: "#yl-cart-drawer", stableFrames: 2 });

    const multi = await measureUpsellFade(fadePage);
    check(
      `${vp}: upsell track wraps list outside title and removes outer ::after`,
      !multi.missing &&
        multi.titleOutsideTrack &&
        multi.listInsideTrack &&
        multi.outerAfterContent === "none",
      JSON.stringify(multi)
    );
    check(
      `${vp}: multi-variant upsell row fade spans full wrap height without overlapping title`,
      !multi.missing &&
        multi.variantCount > 0 &&
        multi.wrapHeight > 90 &&
        multi.afterPosition === "absolute" &&
        multi.afterPointerEvents === "none" &&
        multi.afterBackgroundImage.includes("linear-gradient") &&
        Math.abs(multi.fadeTop - multi.wrapTop) <= 1.5 &&
        multi.fadeTop >= multi.titleBottom - 0.5 &&
        multi.fadeHeight >= multi.wrapHeight - 1 &&
        multi.fadeHeight <= multi.wrapHeight + multi.scrollbarHeight + 1.5 &&
        multi.fadeBottom <= multi.trackBottom - 5.5,
      JSON.stringify(multi)
    );

    /* Verify light theme preserves the fade overlay geometry and gradient. */
    await fadePage.evaluate(() => {
      document.documentElement.setAttribute("data-theme", "light");
    });
    await waitForAnimationFrames(fadePage, 2);
    const multiLight = await measureUpsellFade(fadePage);
    check(
      `${vp}: light theme preserves multi-variant upsell fade geometry`,
      !multiLight.missing &&
        multiLight.afterBackgroundImage.includes("linear-gradient") &&
        multiLight.fadeHeight >= multiLight.wrapHeight - 1 &&
        multiLight.fadeTop >= multiLight.titleBottom - 0.5,
      JSON.stringify(multiLight)
    );

    /* Switch to a single-variant-only upsell row by leaving only plain
       products in the catalogue and re-rendering the cart. */
    await fadePage.evaluate(() => {
      document.documentElement.removeAttribute("data-theme");
      const plain = window.YL_PRODUCTS.products.filter(
        (p) =>
          !(p.variants && p.variants.options && p.variants.options.length > 1) &&
          p.stock !== 0 &&
          !p.comingSoon &&
          p.id !== "yallternative-gift-card"
      );
      window.YL_PRODUCTS.products = plain;
      window.YLCart.clear();
      const first = plain[0];
      if (first) {
        window.YLCart.addItem({
          id: first.id,
          name: first.name,
          price: first.price,
          image: first.image,
          qty: 1
        });
      }
      window.YLCart.open();
    });
    await waitForDomState(
      fadePage,
      () =>
        document.querySelectorAll("#yl-cart-foot .yl-cart-upsell-variant").length === 0 &&
        document.querySelectorAll("#yl-cart-foot .yl-cart-upsell-wrap").length > 0,
      { timeout: 3000 }
    ).catch(() => {});
    await waitForAnimationFrames(fadePage, 2);

    const single = await measureUpsellFade(fadePage);
    check(
      `${vp}: single-variant upsell row fade shrinks to match wrap height without overlapping title`,
      !single.missing &&
        single.variantCount === 0 &&
        single.wrapHeight > 40 &&
        single.wrapHeight < 90 &&
        Math.abs(single.fadeTop - single.wrapTop) <= 1.5 &&
        single.fadeTop >= single.titleBottom - 0.5 &&
        single.fadeHeight >= single.wrapHeight - 1 &&
        single.fadeHeight <= single.wrapHeight + single.scrollbarHeight + 1.5 &&
        single.fadeBottom <= single.trackBottom - 5.5,
      JSON.stringify(single)
    );

    await closePageAndContext(fadePage);
  }

  /* Mix & Match quick-add banner, slot-1 volume ranking/badge, touch targets,
     and 1-click tier unlock across mobile (375x667) and desktop (1280x800). */
  for (const [w, h] of [
    [375, 667],
    [1280, 800]
  ]) {
    const vp = `${w}x${h}`;
    const mmPage = await openCatalogueCart(browser, base, w, h, { count: 1, pick: "plain" });
    const seeded = await mmPage.evaluate(() => {
      const rules = (window.YL_PRODUCTS && window.YL_PRODUCTS.volumePricing) || [];
      const rule = rules.find((r) => r && r.enabled !== false && (r.minQuantity || 2) >= 2);
      if (!rule) return { skip: true };
      const prods = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      const norm = (s) =>
        String(s || "")
          .trim()
          .toLowerCase()
          .replace(/\s+/g, "");
      const qv = norm(rule.qualifyingVariant);
      const qualifying = prods.filter((p) => {
        if (
          !p ||
          p.category !== rule.category ||
          p.stock === 0 ||
          p.inStock === false ||
          p.comingSoon
        )
          return false;
        if (!qv) return true;
        const opts = p.variants && p.variants.options;
        if (Array.isArray(opts) && opts.length) {
          return opts.some((o) => o && !o.soldOut && norm(o.label) === qv);
        }
        return p.id !== "miracle-balm" && norm((p.name || "") + " " + (p.blurb || "")).includes(qv);
      });
      if (qualifying.length < 2) return { skip: true };
      const first = qualifying[0];
      const vOpt =
        first.variants &&
        Array.isArray(first.variants.options) &&
        first.variants.options.find((o) => o && norm(o.label) === qv);
      window.YLCart.clear();
      window.YLCart.addItem({
        id: first.id,
        name: first.name,
        category: first.category,
        price: first.price,
        image: first.image,
        variantName: vOpt ? first.variants.name : "",
        variantLabel: vOpt ? vOpt.label : "",
        variantDelta: vOpt ? vOpt.priceDelta : 0,
        qty: 1
      });
      window.YLCart.open();
      return {
        skip: false,
        firstId: first.id,
        partnerIds: qualifying.slice(1).map((p) => p.id)
      };
    });
    if (!seeded.skip) {
      await waitForDomState(
        mmPage,
        () =>
          Boolean(document.querySelector("#yl-cart-foot .yl-cart-salve-nudge-btn")) &&
          Boolean(document.querySelector("#yl-cart-foot .yl-cart-upsell-item")),
        { timeout: 3000 }
      ).catch(() => {});
      await waitForAnimationFrames(mmPage, 2);
      const beforeMm = await mmPage.evaluate(() => {
        const nudge = document.querySelector("#yl-cart-foot .yl-cart-salve-nudge");
        const btn = nudge && nudge.querySelector(".yl-cart-salve-nudge-btn");
        const drawer = document.querySelector("#yl-cart-drawer");
        const firstCard = document.querySelector("#yl-cart-foot .yl-cart-upsell-item");
        const badge = firstCard && firstCard.querySelector(".yl-cart-upsell-badge");
        const nRect = nudge ? nudge.getBoundingClientRect() : null;
        const bRect = btn ? btn.getBoundingClientRect() : null;
        const dRect = drawer ? drawer.getBoundingClientRect() : null;
        return {
          btnId: btn ? btn.getAttribute("data-upsell-add") : null,
          btnHeight: bRect ? Math.round(bRect.height * 10) / 10 : 0,
          btnWidth: bRect ? Math.round(bRect.width * 10) / 10 : 0,
          fitsInsideNudge: Boolean(
            nRect && bRect && bRect.left >= nRect.left - 1 && bRect.right <= nRect.right + 1
          ),
          fitsInsideDrawer: Boolean(
            dRect && bRect && bRect.left >= dRect.left - 1 && bRect.right <= dRect.right + 1
          ),
          slot1Id: firstCard ? firstCard.getAttribute("data-upsell-add") : null,
          badgeVisible: Boolean(badge && !badge.hidden && badge.textContent.trim().length > 0),
          badgeText: badge ? badge.textContent.trim() : ""
        };
      });
      check(
        `${vp}: Mix & Match banner renders >=44px quick-add button without overflow`,
        seeded.partnerIds.includes(beforeMm.btnId) &&
          beforeMm.btnHeight >= 44 &&
          beforeMm.fitsInsideNudge &&
          beforeMm.fitsInsideDrawer,
        JSON.stringify(beforeMm)
      );
      check(
        `${vp}: qualifying partner is promoted to upsell slot 1 with visible Mix & Match badge`,
        seeded.partnerIds.includes(beforeMm.slot1Id) && beforeMm.badgeVisible,
        JSON.stringify(beforeMm)
      );

      await mmPage.click("#yl-cart-foot .yl-cart-salve-nudge-btn");
      await waitForDomState(
        mmPage,
        () =>
          Boolean(document.querySelector("#yl-cart-foot .yl-cart-salve-nudge-active")) &&
          !document.querySelector("#yl-cart-foot .yl-cart-salve-nudge-btn"),
        { timeout: 3000 }
      ).catch(() => {});
      await waitForAnimationFrames(mmPage, 2);
      const afterMm = await mmPage.evaluate(() => ({
        activeBanner: Boolean(document.querySelector("#yl-cart-foot .yl-cart-salve-nudge-active")),
        btnGone: !document.querySelector("#yl-cart-foot .yl-cart-salve-nudge-btn"),
        itemCount: window.YLCart.items().reduce((s, it) => s + (Number(it.qty) || 1), 0)
      }));
      check(
        `${vp}: 1-click Mix & Match quick-add unlocks active volume tier`,
        afterMm.activeBanner && afterMm.btnGone && afterMm.itemCount >= 2,
        JSON.stringify(afterMm)
      );
    }
    await closePageAndContext(mmPage);
  }
}

/* F3: the free pocket salve is a line in the order once it is earned. */
async function testFreeGiftLine(browser, base) {
  const tag = "375x667";
  const page = await openCatalogueCart(browser, base, 375, 667, { count: 1 });
  const read = () =>
    page.evaluate(() => {
      const gift = document.querySelector("#yl-cart-items .yl-cart-gift-line");
      const shop = (window.YL_PRODUCTS && window.YL_PRODUCTS.shop) || {};
      const milestone = (shop.shippingMilestones || []).find(
        (m) => m && (m.icon === "gift" || /salve|gift/i.test(m.reward || ""))
      );
      const row = document.querySelector("#yl-cart-foot .yl-cart-breakdown .yl-cart-subtotal");
      const shownSub = row ? /\$([\d.,]+)\s*$/.exec(row.textContent.trim()) : null;
      const sub = shownSub ? Number(shownSub[1].split(",").join("")) : NaN;
      return {
        threshold: milestone ? Number(milestone.threshold) : 60,
        reward: milestone ? milestone.reward : null,
        subtotal: sub,
        lines: document.querySelectorAll("#yl-cart-items .yl-cart-line").length,
        cartLines: window.YLCart.items().length,
        gift: gift
          ? {
              name: gift.querySelector(".yl-cart-name").textContent.trim(),
              price: gift.querySelector(".yl-cart-gift-price").textContent.trim(),
              hasDeclineBtn: !!gift.querySelector('[data-cart-action="decline-free-gift"]'),
              hasKey: gift.hasAttribute("data-key"),
              isLine: gift.classList.contains("yl-cart-line")
            }
          : null
      };
    });
  const below = await read();
  check(
    `${tag}: under the gift milestone ($${below.subtotal} of $${below.threshold}) no free line is shown`,
    below.subtotal > 0 &&
      below.subtotal < below.threshold &&
      below.gift === null &&
      below.lines === 1,
    JSON.stringify(below)
  );
  /* Raise the one line's quantity until the physical subtotal clears it. */
  const steps = await page.evaluate(async () => {
    let n = 0;
    while (n < 40 && !document.querySelector("#yl-cart-items .yl-cart-gift-line")) {
      const inc = document.querySelector('#yl-cart-items [data-cart-action="inc"]');
      if (!inc || inc.disabled) break;
      inc.click();
      n++;
      await new Promise((r) => requestAnimationFrame(r));
    }
    return n;
  });
  const above = await read();
  check(
    `${tag}: ${steps} more of it reaches the milestone ($${above.subtotal} of $${above.threshold})`,
    steps > 0 && above.subtotal >= above.threshold,
    JSON.stringify(above)
  );
  check(
    `${tag}: the free gift is now a visible line priced "Free"`,
    !!above.gift && /^Free /.test(above.gift.name) && above.gift.price === "Free",
    JSON.stringify(above.gift)
  );
  check(
    `${tag}: it offers an opt-out control and is not counted as one of the shopper's lines`,
    !!above.gift &&
      above.gift.hasDeclineBtn === true &&
      above.gift.hasKey === false &&
      above.gift.isLine === false &&
      above.lines === 1 &&
      above.cartLines === 1,
    JSON.stringify(above)
  );
  const milestoneLabels = await page.evaluate(() => {
    const drawer = document.getElementById("yl-cart-drawer");
    const dr = drawer.getBoundingClientRect();
    const labels = Array.from(drawer.querySelectorAll(".yl-cart-milestone-label"));
    const rects = labels.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        text: el.textContent.trim(),
        left: Math.round(r.left * 100) / 100,
        right: Math.round(r.right * 100) / 100
      };
    });
    let minGap = Infinity;
    for (let i = 1; i < rects.length; i++) {
      minGap = Math.min(minGap, rects[i].left - rects[i - 1].right);
    }
    const inside = rects.every((r) => r.left >= dr.left - 0.5 && r.right <= dr.right + 0.5);
    return {
      count: rects.length,
      rects,
      minGap,
      inside,
      drawerLeft: dr.left,
      drawerRight: dr.right
    };
  });
  check(
    `${tag}: milestone labels stay inside drawer bounds with >=8px gap`,
    milestoneLabels.count >= 2 && milestoneLabels.inside && milestoneLabels.minGap >= 8,
    JSON.stringify(milestoneLabels)
  );
  const giftSelectWraps = await page.evaluate(() => {
    const drawer = document.getElementById("yl-cart-drawer");
    return Array.from(drawer.querySelectorAll(".yl-select-wrap > select")).map((s) => {
      const sr = s.getBoundingClientRect();
      const wr = s.parentElement.getBoundingClientRect();
      return {
        cls: s.className,
        selW: Math.round(sr.width * 10) / 10,
        wrapW: Math.round(wr.width * 10) / 10,
        rightDiff: Math.round(Math.abs(sr.right - wr.right) * 10) / 10
      };
    });
  });
  check(
    `${tag}: .yl-select-wrap matches <select> width and right edge within 1px`,
    giftSelectWraps.length > 0 &&
      giftSelectWraps.every((g) => g.rightDiff <= 1 && Math.abs(g.selW - g.wrapW) <= 1),
    JSON.stringify(giftSelectWraps)
  );
  await closePageAndContext(page);

  // Desktop 1280x800: verify free-gift block select wrapper matches <select> width and right edge
  // (open a fresh desktop page rather than toggling isMobile via setViewport, which reloads).
  const desk = await openCatalogueCart(browser, base, 1280, 800, { count: 1 });
  await desk.evaluate(async () => {
    let n = 0;
    while (n < 40 && !document.querySelector("#yl-cart-items .yl-cart-gift-line")) {
      const inc = document.querySelector('#yl-cart-items [data-cart-action="inc"]');
      if (!inc || inc.disabled) break;
      inc.click();
      n++;
      await new Promise((r) => requestAnimationFrame(r));
    }
  });
  const desktopGiftSelectWraps = await desk.evaluate(() => {
    const drawer = document.getElementById("yl-cart-drawer");
    return Array.from(drawer.querySelectorAll(".yl-select-wrap > select")).map((s) => {
      const sr = s.getBoundingClientRect();
      const wr = s.parentElement.getBoundingClientRect();
      return {
        cls: s.className,
        selW: Math.round(sr.width * 10) / 10,
        wrapW: Math.round(wr.width * 10) / 10,
        rightDiff: Math.round(Math.abs(sr.right - wr.right) * 10) / 10
      };
    });
  });
  check(
    `1280x800: .yl-select-wrap matches <select> width and right edge within 1px`,
    desktopGiftSelectWraps.some((g) => /\byl-cart-gift-select\b/.test(g.cls)) &&
      desktopGiftSelectWraps.every((g) => g.rightDiff <= 1 && Math.abs(g.selW - g.wrapW) <= 1),
    JSON.stringify(desktopGiftSelectWraps)
  );
  await closePageAndContext(desk);
}

async function testVariantSwitcherAndSaveForLater(browser, base) {
  const tag = "variant switcher + save for later";
  const page = await openCatalogueCart(browser, base, 1200, 800, { count: 1 });
  const setup = await page.evaluate(() => {
    window.YLCart.clear();
    const prods = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
    const byId = (id) => prods.find((p) => p.id === id);
    const salve = byId("frankincense-salve");
    const soak = byId("backroad-soak");
    const keychain = byId("protection-keychain");
    if (!salve || !soak || !keychain) return { missing: true };
    // Mark one option sold out on salve to test disabled + "(Sold out)" rendering
    if (salve.variants && salve.variants.options && salve.variants.options.length >= 2) {
      salve.variants.options.push({
        label: "Test Sold Out Tin",
        priceDelta: 5,
        soldOut: true
      });
    }
    const addOpt = (p, idx) => {
      const opt = p.variants.options[idx];
      window.YLCart.addItem({
        id: p.id,
        name: p.name,
        price: p.price,
        image: p.image,
        variantName: p.variants.name,
        variantLabel: opt.label,
        variantDelta: opt.priceDelta || 0,
        qty: 1
      });
    };
    addOpt(salve, 0);
    addOpt(soak, 0);
    addOpt(keychain, 0);
    window.YLCart.addItem({
      id: "yallternative-gift-card",
      name: "Gift Card",
      price: 50,
      variantName: "Amount",
      variantLabel: "Preset $50",
      qty: 1
    });
    window.YLCart.open();
    return {
      salveOpts: salve.variants.options.map((o) => ({
        label: o.label,
        delta: o.priceDelta || 0,
        soldOut: !!o.soldOut
      })),
      soakOpts: soak.variants.options.map((o) => ({ label: o.label, delta: o.priceDelta || 0 }))
    };
  });
  check(`${tag}: catalog products loaded`, !setup.missing);
  await waitForDomState(
    page,
    () => document.querySelectorAll("#yl-cart-drawer select.yl-cart-variant-select").length === 3,
    { timeout: 3000 }
  ).catch(() => {});
  await waitForDrawerSettled(page);

  const initial = await page.evaluate(() => {
    const drawer = document.getElementById("yl-cart-drawer");
    const selects = Array.from(drawer.querySelectorAll("select.yl-cart-variant-select"));
    const saveBtns = Array.from(drawer.querySelectorAll("button.yl-cart-save-btn"));
    const salveSel = selects.find((s) =>
      (s.getAttribute("data-key") || "").startsWith("frankincense-salve|")
    );
    const soakSel = selects.find((s) =>
      (s.getAttribute("data-key") || "").startsWith("backroad-soak|")
    );
    const disabledOpt = salveSel
      ? Array.from(salveSel.options).find((o) => o.value === "Test Sold Out Tin")
      : null;
    const negOpt = salveSel
      ? Array.from(salveSel.options).find((o) => /\(-\$/.test(o.textContent))
      : null;
    const posOpt = soakSel
      ? Array.from(soakSel.options).find((o) => /\(\+\$/.test(o.textContent))
      : null;
    const overflow = drawer.scrollWidth > drawer.clientWidth + 1;
    const gcSave = saveBtns.some((b) =>
      (b.getAttribute("data-key") || "").startsWith("yallternative-gift-card")
    );
    const wrapGaps = Array.from(drawer.querySelectorAll(".yl-select-wrap > select")).map((s) => {
      const sr = s.getBoundingClientRect();
      const wr = s.parentElement.getBoundingClientRect();
      return {
        cls: s.className,
        selW: Math.round(sr.width * 10) / 10,
        wrapW: Math.round(wr.width * 10) / 10,
        rightDiff: Math.round(Math.abs(sr.right - wr.right) * 10) / 10
      };
    });
    return {
      selectCount: selects.length,
      saveCount: saveBtns.length,
      gcSave,
      overflow,
      wrapGaps,
      disabledSoldOut: !!(
        disabledOpt &&
        disabledOpt.disabled &&
        /Sold out/i.test(disabledOpt.textContent)
      ),
      negOptText: negOpt ? negOpt.textContent : "",
      posOptText: posOpt ? posOpt.textContent : "",
      totalBefore: (drawer.querySelector(".yl-cart-total-due") || {}).textContent || ""
    };
  });
  check(
    `${tag}: renders 3 inline <select>s and 3 Save-for-later buttons (none on gift card)`,
    initial.selectCount === 3 && initial.saveCount === 3 && !initial.gcSave,
    JSON.stringify(initial)
  );
  check(
    `${tag}: shows negative and positive priceDelta labels and disables sold-out option`,
    !!initial.negOptText && !!initial.posOptText && initial.disabledSoldOut,
    JSON.stringify(initial)
  );
  check(`${tag}: no horizontal overflow with long variant labels`, !initial.overflow);
  check(
    `${tag}: desktop .yl-select-wrap matches <select> width and right edge within 1px`,
    initial.wrapGaps.length === 3 &&
      initial.wrapGaps.every((g) => g.rightDiff <= 1 && Math.abs(g.selW - g.wrapW) <= 1),
    JSON.stringify(initial.wrapGaps)
  );

  // Switch backroad-soak to its positive-delta option and verify total + focus restoration
  const switched = await page.evaluate(() => {
    const drawer = document.getElementById("yl-cart-drawer");
    const soakSel = Array.from(drawer.querySelectorAll("select.yl-cart-variant-select")).find((s) =>
      (s.getAttribute("data-key") || "").startsWith("backroad-soak|")
    );
    const targetOpt = Array.from(soakSel.options).find(
      (o) => !o.disabled && o.value !== soakSel.value
    );
    soakSel.focus();
    soakSel.value = targetOpt.value;
    soakSel.dispatchEvent(new Event("change", { bubbles: true }));
    const active = document.activeElement;
    return {
      targetVal: targetOpt.value,
      activeTag: active ? active.tagName : "",
      activeAction: active ? active.getAttribute("data-cart-action") : "",
      activeVal: active ? active.value : "",
      totalAfter: (drawer.querySelector(".yl-cart-total-due") || {}).textContent || ""
    };
  });
  check(
    `${tag}: switching variant updates total and restores focus to line <select>`,
    switched.activeTag === "SELECT" &&
      switched.activeAction === "variant" &&
      switched.activeVal === switched.targetVal &&
      switched.totalAfter !== initial.totalBefore,
    JSON.stringify(switched)
  );

  // Add another backroad-soak with original variant, then switch it to collide & merge
  const merged = await page.evaluate(() => {
    const soak = window.YL_PRODUCTS.products.find((p) => p.id === "backroad-soak");
    const origOpt = soak.variants.options[0];
    window.YLCart.addItem({
      id: soak.id,
      name: soak.name,
      price: soak.price,
      image: soak.image,
      variantName: soak.variants.name,
      variantLabel: origOpt.label,
      variantDelta: origOpt.priceDelta || 0,
      qty: 1
    });
    const drawer = document.getElementById("yl-cart-drawer");
    const beforeLines = window.YLCart.items().filter((i) => i.id === "backroad-soak").length;
    const origSel = drawer.querySelector(
      'select.yl-cart-variant-select[data-key="backroad-soak|' + origOpt.label + '"]'
    );
    const targetOpt = soak.variants.options[1];
    origSel.value = targetOpt.label;
    origSel.dispatchEvent(new Event("change", { bubbles: true }));
    const afterItems = window.YLCart.items().filter((i) => i.id === "backroad-soak");
    return {
      beforeLines,
      afterLines: afterItems.length,
      mergedQty: afterItems[0] ? afterItems[0].qty : 0
    };
  });
  check(
    `${tag}: switching into an existing variant merges both lines (qty 2)`,
    merged.beforeLines === 2 && merged.afterLines === 1 && merged.mergedQty === 2,
    JSON.stringify(merged)
  );

  // Save for later: adds to wishlist via window.YL_WISHLIST, updates #wishCount, removes line, focuses Undo, Undo works
  const saved = await page.evaluate(() => {
    const drawer = document.getElementById("yl-cart-drawer");
    const btn = Array.from(drawer.querySelectorAll("button.yl-cart-save-btn")).find((b) =>
      (b.getAttribute("data-key") || "").startsWith("frankincense-salve|")
    );
    const savedKey = btn.getAttribute("data-key") || "";
    const savedVariant = savedKey.slice("frankincense-salve|".length);
    btn.click();
    const active = document.activeElement;
    const wishCountEl = document.getElementById("wishCount");
    const hasWish =
      window.YL_WISHLIST && window.YL_WISHLIST.isWished("frankincense-salve", savedVariant);
    const undoText = (drawer.querySelector(".yl-cart-undo-notice") || {}).textContent || "";
    const inCartAfterSave = window.YLCart.items().some((i) => i.id === "frankincense-salve");
    const undoBtn = drawer.querySelector('[data-cart-action="undo"]');
    if (undoBtn) undoBtn.click();
    const inCartAfterUndo = window.YLCart.items().some((i) => i.id === "frankincense-salve");
    return {
      hasWish,
      wishCount: wishCountEl ? wishCountEl.textContent.trim() : "",
      focusedUndo: !!(active && active.getAttribute("data-cart-action") === "undo"),
      undoText,
      inCartAfterSave,
      inCartAfterUndo
    };
  });
  check(
    `${tag}: Save for later syncs wishlist (#wishCount), focuses Undo, and Undo restores cart line`,
    saved.hasWish &&
      saved.wishCount === "1" &&
      saved.focusedUndo &&
      /Saved .+ for later/i.test(saved.undoText) &&
      !saved.inCartAfterSave &&
      saved.inCartAfterUndo,
    JSON.stringify(saved)
  );
  await closePageAndContext(page);

  // Mobile 375x667 touch target verification (>= 44px height, >= 16px font on select, no overflow)
  const mob = await openCatalogueCart(browser, base, 375, 667, { count: 2, pick: "options" });
  const mobMetrics = await mob.evaluate(() => {
    const drawer = document.getElementById("yl-cart-drawer");
    const sel = drawer.querySelector("select.yl-cart-variant-select");
    const save = drawer.querySelector("button.yl-cart-save-btn");
    const wrapGaps = Array.from(drawer.querySelectorAll(".yl-select-wrap > select")).map((s) => {
      const sr = s.getBoundingClientRect();
      const wr = s.parentElement.getBoundingClientRect();
      return {
        cls: s.className,
        selW: Math.round(sr.width * 10) / 10,
        wrapW: Math.round(wr.width * 10) / 10,
        rightDiff: Math.round(Math.abs(sr.right - wr.right) * 10) / 10
      };
    });
    return {
      overflow: drawer.scrollWidth > drawer.clientWidth + 1,
      selH: sel ? Math.round(sel.getBoundingClientRect().height) : 0,
      selFont: sel ? parseFloat(getComputedStyle(sel).fontSize) : 0,
      saveH: save ? Math.round(save.getBoundingClientRect().height) : 0,
      wrapGaps
    };
  });
  check(
    `${tag}: mobile 375x667 touch targets >= 44px, select font >= 16px, no overflow`,
    !mobMetrics.overflow &&
      mobMetrics.selH >= 44 &&
      mobMetrics.selFont >= 16 &&
      mobMetrics.saveH >= 44,
    JSON.stringify(mobMetrics)
  );
  check(
    `${tag}: mobile 375x667 .yl-select-wrap matches <select> width and right edge within 1px`,
    mobMetrics.wrapGaps.length > 0 &&
      mobMetrics.wrapGaps.every((g) => g.rightDiff <= 1 && Math.abs(g.selW - g.wrapW) <= 1),
    JSON.stringify(mobMetrics.wrapGaps)
  );
  await closePageAndContext(mob);
}

async function testCompactMobileAndLandscapeChrome(browser, base) {
  // 1. Landscape 640x360: combined header + milestones <= 105px, scrollable items band >= 180px,
  //    at least one full cart line visible at scrollTop 0, dock <= 35% with trust badges omitted.
  {
    const tag = "640x360 compact chrome";
    const page = await openCartPage(browser, base, 640, 360);
    const m = await page.evaluate(() => {
      const drawer = document.getElementById("yl-cart-drawer");
      const head = drawer && drawer.querySelector(".yl-cart-head");
      const milestones = drawer && drawer.querySelector(".yl-cart-milestones-slot");
      const dock = drawer && drawer.querySelector(".yl-cart-foot-dock");
      const badges = dock && dock.querySelector(".yl-cart-trust-badges");
      const lines = Array.from(document.querySelectorAll("#yl-cart-items .yl-cart-line"));
      const hr = head && head.getBoundingClientRect();
      const mr = milestones && milestones.getBoundingClientRect();
      const dr = dock && dock.getBoundingClientRect();
      const l1 = lines[0] && lines[0].getBoundingClientRect();
      const topChromeBottom = mr && mr.height > 0 ? mr.bottom : hr ? hr.bottom : 0;
      const headPlusMilestones = (hr ? hr.height : 0) + (mr ? mr.height : 0);
      return {
        vh: innerHeight,
        headH: hr ? Math.round(hr.height) : 0,
        milestonesH: mr ? Math.round(mr.height) : 0,
        headPlusMilestones: Math.round(headPlusMilestones),
        dockH: dr ? Math.round(dr.height) : 0,
        dockTop: dr ? Math.round(dr.top) : 0,
        itemsBandH: dr ? Math.round(dr.top - topChromeBottom) : 0,
        line1Top: l1 ? Math.round(l1.top) : 0,
        line1Bottom: l1 ? Math.round(l1.bottom) : 0,
        badgesDisplay: badges ? getComputedStyle(badges).display : "absent",
        badgesH: badges ? Math.round(badges.getBoundingClientRect().height) : 0
      };
    });
    check(
      `${tag}: combined header (${m.headH}px) + milestones (${m.milestonesH}px) = ${m.headPlusMilestones}px <= 105px`,
      m.headH > 0 && m.milestonesH > 0 && m.headPlusMilestones <= 105
    );
    check(
      `${tag}: scrollable cart item band is at least 180px (${m.itemsBandH}px)`,
      m.itemsBandH >= 180
    );
    check(
      `${tag}: first full cart item is visible at scrollTop 0 (bottom ${m.line1Bottom} <= dock top ${m.dockTop})`,
      m.line1Bottom > m.line1Top && m.line1Bottom <= m.dockTop + 1
    );
    check(
      `${tag}: dock stays <= 35% (${m.dockH}px / ${m.vh}px) and omits trust badges`,
      m.dockH <= m.vh * 0.35 && (m.badgesDisplay === "none" || m.badgesH === 0),
      JSON.stringify(m)
    );
    await closePageAndContext(page);
  }

  // 2. Compact portrait 360x640: two-item cart displays second item title and controls
  //    above .yl-cart-foot-dock without clipping, while preserving >= 44px touch targets.
  {
    const tag = "360x640 compact chrome";
    const page = await openCartPage(browser, base, 360, 640);
    const m = await page.evaluate(() => {
      const drawer = document.getElementById("yl-cart-drawer");
      const dock = drawer && drawer.querySelector(".yl-cart-foot-dock");
      const lines = Array.from(document.querySelectorAll("#yl-cart-items .yl-cart-line"));
      const dr = dock && dock.getBoundingClientRect();
      const l2 = lines[1];
      const l2Name = l2 && l2.querySelector(".yl-cart-name");
      const l2Qty = l2 && l2.querySelector(".yl-cart-qty-pill");
      const l2Save = l2 && l2.querySelector(".yl-cart-save-btn");
      const targets = [
        drawer && drawer.querySelector(".yl-cart-close"),
        l2 && l2.querySelector(".yl-cart-qty-pill button"),
        l2Save,
        dock && dock.querySelector(".yl-cart-checkout")
      ]
        .filter(Boolean)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { cls: el.className, w: Math.round(r.width), h: Math.round(r.height) };
        });
      return {
        dockTop: dr ? Math.round(dr.top) : 0,
        lineCount: lines.length,
        l2NameBottom: l2Name ? Math.round(l2Name.getBoundingClientRect().bottom) : 0,
        l2QtyBottom: l2Qty ? Math.round(l2Qty.getBoundingClientRect().bottom) : 0,
        l2SaveBottom: l2Save ? Math.round(l2Save.getBoundingClientRect().bottom) : 0,
        targets
      };
    });
    check(
      `${tag}: second item title and controls stay visible above dock (name ${m.l2NameBottom}, qty ${m.l2QtyBottom}, save ${m.l2SaveBottom} <= dock ${m.dockTop})`,
      m.lineCount === 2 &&
        m.l2NameBottom > 0 &&
        m.l2NameBottom <= m.dockTop + 1 &&
        m.l2QtyBottom <= m.dockTop + 1 &&
        (m.l2SaveBottom === 0 || m.l2SaveBottom <= m.dockTop + 1),
      JSON.stringify(m)
    );
    check(
      `${tag}: interactive controls keep >= 44x44px touch targets`,
      m.targets.length >= 3 && m.targets.every((t) => t.w >= 44 && t.h >= 44),
      JSON.stringify(m.targets)
    );
    await closePageAndContext(page);
  }

  // 3. Mobile & tablet touch-target gap (>= 8px between stacked line controls:
  //    title link, variant select, quantity buttons, and Save for later, including Spanish).
  const gapCases = [
    { w: 320, h: 568, path: "/index.html", label: "320x568" },
    { w: 360, h: 640, path: "/index.html", label: "360x640" },
    { w: 640, h: 360, path: "/index.html", label: "640x360" },
    { w: 768, h: 1024, path: "/index.html", label: "768x1024" },
    { w: 320, h: 568, path: "/index.html?lang=es", label: "320x568 (es)" }
  ];
  for (const gc of gapCases) {
    const tag = `${gc.label} line control gaps`;
    const page = await openCatalogueCart(browser, base, gc.w, gc.h, {
      count: 2,
      pick: "options",
      path: gc.path
    });
    try {
      const m = await page.evaluate(() => {
        const line = document.querySelector("#yl-cart-items .yl-cart-line");
        if (!line) return { missing: true };
        const nameLink = line.querySelector("a.yl-cart-name-link");
        const variantSelect = line.querySelector("select.yl-cart-variant-select");
        const qtyBtns = Array.from(line.querySelectorAll(".yl-cart-qty-pill button"));
        const saveBtn = line.querySelector("button.yl-cart-save-btn");
        if (!nameLink || !variantSelect || qtyBtns.length < 2 || !saveBtn) {
          return {
            missing: true,
            hasName: !!nameLink,
            hasSelect: !!variantSelect,
            qtyCount: qtyBtns.length,
            hasSave: !!saveBtn
          };
        }
        const nr = nameLink.getBoundingClientRect();
        const sr = variantSelect.getBoundingClientRect();
        const qrs = qtyBtns.map((b) => b.getBoundingClientRect());
        const br = saveBtn.getBoundingClientRect();
        const round1 = (v) => Math.round(v * 10) / 10;
        return {
          nameToSelect: round1(sr.top - nr.bottom),
          selectToQty: round1(Math.min(...qrs.map((r) => r.top - sr.bottom))),
          qtyToSave: round1(Math.min(...qrs.map((r) => br.top - r.bottom)))
        };
      });
      check(
        `${tag}: stacked cart line controls maintain >= 8px vertical gap (title->select ${m.nameToSelect}px, select->qty ${m.selectToQty}px, qty->save ${m.qtyToSave}px)`,
        !m.missing && m.nameToSelect >= 8 && m.selectToQty >= 8 && m.qtyToSave >= 8,
        JSON.stringify(m)
      );
    } finally {
      await closePageAndContext(page);
    }
  }
}

async function testMobileMilestonePins(browser, base) {
  const widths = [
    [320, 568],
    [360, 640],
    [390, 844],
    [440, 800],
    [500, 800],
    [600, 800],
    [768, 1024],
    [1280, 800],
    [1440, 900]
  ];
  const locales = [
    { code: "en", path: "/index.html" },
    { code: "es", path: "/index.html?lang=es" }
  ];
  const subtotalStates = [
    { label: "unreached", reached: false },
    { label: "reached", reached: true }
  ];

  for (const locale of locales) {
    const [firstW, firstH] = widths[0];
    const page = await openCatalogueCart(browser, base, firstW, firstH, {
      count: 1,
      pick: "any",
      path: locale.path
    });
    try {
      // Pin canonical two-tier shipping milestones so live CMS edits cannot skew or hide pins
      await page.evaluate(() => {
        window.YL_PRODUCTS = window.YL_PRODUCTS || {};
        window.YL_PRODUCTS.shop = Object.assign({}, window.YL_PRODUCTS.shop, {
          shippingMilestones: [
            { threshold: 40, reward: "Free Shipping", icon: "truck" },
            { threshold: 60, reward: "Free Pocket Salve", icon: "gift" }
          ]
        });
        if (window.YLCart && typeof window.YLCart.render === "function") {
          window.YLCart.render();
        }
      });

      const applySpanishLocale = async () => {
        if (locale.code !== "es") return;
        await page.evaluate(() => {
          if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.translatePage === "function") {
            window.YL_TRANSLATOR.translatePage("es");
          }
        });
        await page
          .waitForFunction(() => /^es\b/i.test(document.documentElement.lang || ""), {
            timeout: 1500
          })
          .catch(() => {});
        await page.evaluate(
          () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        );
      };

      await applySpanishLocale();

      let currentViewport = `${firstW}x${firstH}`;
      for (const state of subtotalStates) {
        if (state.reached) {
          await page.evaluate(() => {
            if (window.YLCart && typeof window.YLCart.addItem === "function") {
              window.YLCart.addItem({
                id: "milestone-reached-fixture",
                name: "Milestone Reached Fixture",
                price: 65,
                qty: 1
              });
            }
            if (window.YLCart && typeof window.YLCart.render === "function") {
              window.YLCart.render();
            }
          });
          await applySpanishLocale();
          await page.evaluate(
            () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
          );
        }

        for (let i = 0; i < widths.length; i++) {
          const [w, h] = widths[i];
          const vpKey = `${w}x${h}`;
          const tag = `${w}x${h} (${locale.code}, ${state.label}) milestones`;
          if (vpKey !== currentViewport) {
            // Keep isMobile/hasTouch identical across all widths so Chromium never reloads.
            await page.setViewport({
              width: w,
              height: h,
              deviceScaleFactor: 1,
              isMobile: true,
              hasTouch: true
            });
            currentViewport = vpKey;
            await page.evaluate(
              () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
            );
          }
          const m = await page.evaluate(() => {
            const drawer = document.getElementById("yl-cart-drawer");
            const container = drawer && drawer.querySelector(".yl-cart-milestones");
            if (!drawer || !container) return { missing: true };
            const dr = drawer.getBoundingClientRect();
            const cr = container.getBoundingClientRect();
            const pins = Array.from(container.querySelectorAll(".yl-cart-milestone-pin"))
              .filter((el) => {
                const style = getComputedStyle(el);
                const r = el.getBoundingClientRect();
                return style.display !== "none" && r.width > 0 && r.height > 0;
              })
              .map((el) => {
                const r = el.getBoundingClientRect();
                return {
                  text: el.textContent.replace(/\s+/g, " ").trim(),
                  reached: el.classList.contains("is-reached"),
                  left: Math.round(r.left * 10) / 10,
                  right: Math.round(r.right * 10) / 10,
                  top: Math.round(r.top * 10) / 10,
                  bottom: Math.round(r.bottom * 10) / 10
                };
              })
              .sort((a, b) => a.left - b.left);
            return {
              lang: document.documentElement.lang || "",
              drawerLeft: Math.round(dr.left * 10) / 10,
              drawerRight: Math.round(dr.right * 10) / 10,
              containerBottom: Math.round(cr.bottom * 10) / 10,
              pins
            };
          });
          if (m.missing) {
            check(`${tag}: .yl-cart-milestones container exists`, false);
            continue;
          }
          if (locale.code === "es") {
            check(
              `${tag}: page rendered in Spanish locale`,
              /^es\b/i.test(m.lang),
              `lang=${m.lang}`
            );
          }
          check(
            `${tag}: renders at least 2 visible milestone pins`,
            m.pins.length >= 2,
            JSON.stringify(m.pins)
          );
          if (state.reached) {
            check(
              `${tag}: all visible milestone pins are marked .is-reached at $60+ subtotal`,
              m.pins.length >= 2 && m.pins.every((p) => p.reached),
              JSON.stringify(m.pins)
            );
          }
          const bleed = m.pins.filter((p) => p.bottom > m.containerBottom - 0.5);
          check(
            `${tag}: every visible milestone pin stays above .yl-cart-milestones bottom border`,
            m.pins.length >= 2 && bleed.length === 0,
            `containerBottom=${m.containerBottom} pins=${JSON.stringify(m.pins)}`
          );
          const clippedX = m.pins.filter(
            (p) => p.left < m.drawerLeft - 0.5 || p.right > m.drawerRight + 0.5
          );
          check(
            `${tag}: every visible milestone pin stays within drawer horizontal bounds`,
            m.pins.length >= 2 && clippedX.length === 0,
            `drawer=[${m.drawerLeft}, ${m.drawerRight}] pins=${JSON.stringify(m.pins)}`
          );
          const overlaps = [];
          for (let j = 1; j < m.pins.length; j++) {
            const gap = Math.round((m.pins[j].left - m.pins[j - 1].right) * 10) / 10;
            if (gap <= 0) {
              overlaps.push({ prev: m.pins[j - 1], next: m.pins[j], gap });
            }
          }
          check(
            `${tag}: adjacent milestone pins have positive horizontal clearance without overlap`,
            m.pins.length >= 2 && overlaps.length === 0,
            JSON.stringify({ pins: m.pins, overlaps })
          );
        }
      }
    } finally {
      await closePageAndContext(page);
    }
  }
}

async function runViewportCheck(browser, base, w, h) {
  const tag = `${w}x${h}`;
  const page = await openCartPage(browser, base, w, h);
  try {
    const m = await measure(page);
    const s = m.subjects;
    check(
      `${tag}: drawer, header, scroll region, dock, Checkout and estimated total all exist`,
      s.drawer && s.head && s.region && s.dock && s.checkout && s.estimatedTotal,
      JSON.stringify(s)
    );
    check(`${tag}: the cart renders both lines`, s.lines === 2, `lines=${s.lines}`);
    const missing = Object.keys(m.controls).filter((k) => !m.controls[k]);
    check(
      `${tag}: pick-up, gift note, promo, gift card and Share Cart are rendered`,
      Object.keys(m.controls).length === 5 && missing.length === 0,
      "missing: " + missing.join(", ")
    );
    if (!m.dock) return;
    check(
      `${tag}: the dock fits on screen (top ${m.dock.top}, bottom ${m.dock.bottom}, viewport ${m.vh})`,
      m.dock.top >= 0 && m.dock.bottom <= m.vh + 0.5
    );
    check(
      `${tag}: the dock is the money and Checkout only (${m.dock.h}px, at most 35% of ${m.vh}px)`,
      m.inDock.length === 0 &&
        m.dockControls.length === 1 &&
        /yl-cart-checkout/.test(m.dockControls[0]) &&
        m.dock.h <= m.vh * 0.35,
      "docked controls: " + m.inDock.concat(m.dockControls).join(", ")
    );
    /* The total used to sit alone in the dock: "$28" over a $18 line with
       the $10 of shipping scrolled out of sight. $28 of goods ships for
       $10 here (free shipping starts at $40), so the row must say so. */
    check(
      `${tag}: Subtotal and Shipping are docked above the total, on screen without scrolling`,
      m.money &&
        m.money.breakdownInDock &&
        m.money.subtotalShown &&
        m.money.shippingShown &&
        m.money.totalShown,
      JSON.stringify(m.money)
    );
    check(
      `${tag}: the docked rows read "Subtotal $28" and "Shipping $10"`,
      m.money && m.money.subtotal === "Subtotal$28" && m.money.shipping === "Shipping$10",
      JSON.stringify(m.money)
    );
    check(
      `${tag}: the footer's scroller shows at least ${FLOOR_PX}px of content (${m.mode}: ${m.band}px)`,
      m.band >= FLOOR_PX
    );
    check(
      `${tag}: the item list shows at least one whole line (${m.itemsVisible}px >= ${m.lineH}px)`,
      typeof m.lineH === "number" && m.lineH > 0 && m.itemsVisible >= m.lineH
    );
    check(
      `${tag}: Order options & codes disclosure is collapsed by default`,
      m.optionsCollapsedByDefault === true
    );
    const reachKeys = Object.keys(m.reach);
    const unreachable = reachKeys.filter((k) => m.reach[k] !== "ok");
    check(
      `${tag}: all ${reachKeys.length} lines and controls scroll into view uncovered`,
      reachKeys.length >= 8 && unreachable.length === 0,
      unreachable.map((k) => `${k} (${m.reach[k]})`).join("; ")
    );
  } finally {
    await closePageAndContext(page);
  }
}

const SCROLL_PRESERVATION_CASES = [
  [1200, 640],
  [375, 667],
  [667, 375]
];

const SCROLL_PRESERVATION_TOGGLES = [
  ["pick-up", "#yl-cart-pickup-checkbox", "#yl-cart-pickup-select"],
  ["gift order", "#yl-cart-giftorder-checkbox", "#yl-cart-hideprices-checkbox"]
];

async function runRerenderCheck(browser, base, w, h, name, sel, revealed) {
  const tag = `${w}x${h} ${name}`;
  const page = await openCartPage(browser, base, w, h);
  try {
    const r = await page.evaluate(
      async (sel, revealed) => {
        const nextFrames = (count = 2) =>
          new Promise((resolve) => {
            let remaining = count;
            const step = () => {
              remaining -= 1;
              if (remaining <= 0) resolve();
              else requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
          });
        const drawer = document.getElementById("yl-cart-drawer");
        const regionOf = () => document.querySelector("#yl-cart-foot .yl-cart-foot-scroll");
        const toggle = document.querySelector("#yl-cart-foot .yl-cart-options-toggle");
        if (toggle && toggle.getAttribute("aria-expanded") === "false") {
          toggle.click();
          const deadline = Date.now() + 3000;
          while (
            Date.now() < deadline &&
            (!window.YL_CART_OPTIONS || !document.querySelector(sel))
          ) {
            await nextFrames(1);
          }
          await nextFrames(2);
        }
        const region = regionOf();
        const box = document.querySelector(sel);
        if (!region || !box) return { missing: true };
        const scroller = getComputedStyle(region).overflowY !== "visible" ? "region" : "drawer";
        const el = () => (scroller === "region" ? regionOf() : drawer);
        const label = box.closest("label") || box;
        // Bring the control to the middle of whatever scrolls it.
        const target =
          el().scrollTop +
          label.getBoundingClientRect().top -
          el().getBoundingClientRect().top -
          el().clientHeight / 3;
        el().scrollTop = Math.max(0, target);
        await nextFrames(2);
        const before = Math.round(el().scrollTop);
        label.click();
        await nextFrames(3);
        const after = Math.round(el().scrollTop);
        const now = document.querySelector(sel);
        const shown = document.querySelector(revealed);
        const dock = document.querySelector("#yl-cart-foot .yl-cart-foot-dock");
        const viewTop =
          scroller === "region"
            ? el().getBoundingClientRect().top
            : drawer.querySelector(".yl-cart-head").getBoundingClientRect().bottom;
        const viewBottom =
          scroller === "region"
            ? el().getBoundingClientRect().bottom
            : dock.getBoundingClientRect().top;
        const lr = (now.closest("label") || now).getBoundingClientRect();
        const sr = shown ? shown.getBoundingClientRect() : null;
        return {
          scroller,
          before,
          after,
          checked: now.checked,
          controlVisible: lr.top >= viewTop - 1 && lr.top + 12 <= viewBottom + 1,
          revealedVisible: !!sr && sr.height > 0 && sr.top < viewBottom && sr.bottom > viewTop
        };
      },
      sel,
      revealed
    );
    if (r.missing) {
      check(`${tag}: control and footer scroll region exist`, false);
    } else {
      check(
        `${tag}: the ${r.scroller} had actually been scrolled before the click (scrollTop ${r.before})`,
        r.before > 0
      );
      check(`${tag}: the click ticked the box`, r.checked === true);
      check(
        `${tag}: the re-render kept the ${r.scroller}'s scroll position (${r.before} -> ${r.after})`,
        Math.abs(r.after - r.before) <= 2
      );
      check(
        `${tag}: the ticked control and what it revealed are still on screen`,
        r.controlVisible && r.revealedVisible,
        JSON.stringify(r)
      );
    }
  } finally {
    await closePageAndContext(page);
  }
}

async function runCartDrawerSuite(suiteName, runnerFn) {
  reporter.reset();

  // serve.listenLoopback binds 127.0.0.1 on an ephemeral port (serve.test.js
  // asserts no harness calls listen() itself).
  /* The server doubles as a fake checkout Worker for testBackFromStripe, the
     one test that cannot use Puppeteer's request interception (intercepting
     switches the back/forward cache off). Every other test answers /api/
     itself, in the browser, and never reaches this route. */
  const server = await listenLoopback(
    createStaticServer(ROOT, {
      onRequest(req, res, ctx) {
        if (ctx.pathname === "/api/checkout" && req.method === "POST") {
          req.resume();
          setTimeout(() => {
            res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-cache" });
            res.end(JSON.stringify({ url: "http://" + req.headers.host + MOCK_STRIPE }));
          }, 300);
          return true;
        }
        return false;
      }
    }),
    0
  );
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  const closeBrowser = async () => {
    if (!browser) return;
    const b = browser;
    browser = null;
    reporter.recordBrowserErrors(b);
    await b.close();
  };
  try {
    browser = await launchBrowser();
    await runnerFn({ browser, base, closeBrowser });
  } finally {
    if (browser) {
      reporter.recordBrowserErrors(browser);
      await browser.close();
    }
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================");
  console.log(`${suiteName}: ${reporter.passed} passed, ${reporter.failed} failed`);
  console.log("================================================================");
  if (reporter.passed === 0) {
    console.error("No assertions ran -- refusing to report a pass.");
    process.exit(1);
  }
  if (reporter.failed > 0) {
    console.error("\nFAILURES:");
    reporter.errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

async function testWorkshopTicketLineGeometry(browser, base) {
  const cases = [
    { w: 1440, h: 900, thumbW: 60, gap: 14, label: "1440x900 desktop" },
    { w: 768, h: 1024, thumbW: 60, gap: 14, label: "768x1024 tablet" },
    { w: 390, h: 844, thumbW: 52, gap: 10, label: "390x844 mobile" },
    { w: 320, h: 568, thumbW: 52, gap: 10, label: "320x568 narrow mobile" },
    { w: 667, h: 375, thumbW: 52, gap: 10, label: "667x375 landscape mobile" }
  ];
  for (const c of cases) {
    const tag = `workshop ticket geometry (${c.label})`;
    const context = await browser.createBrowserContext();
    let page;
    try {
      page = await context.newPage();
      await page.setViewport({
        width: c.w,
        height: c.h,
        deviceScaleFactor: 1,
        isMobile: c.w < 800,
        hasTouch: c.w < 800
      });
      await page.evaluateOnNewDocument(() => {
        try {
          localStorage.clear();
          sessionStorage.clear();
        } catch {
          /* ignore */
        }
      });
      await page.setRequestInterception(true);
      page.on("request", (req) => {
        const url = req.url();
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
      await page.waitForFunction(
        () => window.YLCart && typeof window.YLCart.addItem === "function",
        { timeout: 10000 }
      );
      await page.evaluate(() => {
        window.YLCart.addItem({
          id: "ticket-yuletide-gathering-workshop-2026-12-11",
          name: "Sip, Sparkle & Create: A Yuletide Gathering",
          price: 60,
          image: "assets/img/logo.png",
          qty: 3
        });
        window.YLCart.addItem({
          id: "campfire-hand-salve",
          name: "Campfire Hand Salve",
          price: 18,
          image: "assets/img/logo.png",
          qty: 1
        });
        window.YLCart.open();
      });
      await page.waitForSelector("#yl-cart-drawer .yl-cart-line--ticket .yl-cart-roster", {
        visible: true,
        timeout: 10000
      });
      await waitForDrawerSettled(page);
      const m = await page.evaluate(() => {
        const line = document.querySelector("#yl-cart-items .yl-cart-line--ticket");
        if (!line) return { missing: true };
        const thumb = line.querySelector(".yl-cart-thumb");
        const details = line.querySelector(".yl-cart-details");
        const roster = line.querySelector(".yl-cart-roster");
        const summary = roster ? roster.querySelector("summary.yl-cart-roster-more-toggle") : null;
        const nextLine = line.nextElementSibling;
        const nextRemove = nextLine ? nextLine.querySelector(".yl-cart-remove") : null;
        if (!thumb || !details || !roster || !summary || !nextRemove) {
          return {
            missing: true,
            hasThumb: !!thumb,
            hasDetails: !!details,
            hasRoster: !!roster,
            hasSummary: !!summary,
            hasNextRemove: !!nextRemove
          };
        }
        const lr = line.getBoundingClientRect();
        const tr = thumb.getBoundingClientRect();
        const dr = details.getBoundingClientRect();
        const rr = roster.getBoundingClientRect();
        const sr = summary.getBoundingClientRect();
        const nrr = nextRemove.getBoundingClientRect();
        const round1 = (v) => Math.round(v * 10) / 10;
        return {
          lineWidth: round1(lr.width),
          thumbWidth: round1(tr.width),
          thumbHeight: round1(tr.height),
          thumbTop: round1(tr.top),
          thumbRight: round1(tr.right),
          detailsTop: round1(dr.top),
          detailsLeft: round1(dr.left),
          detailsBottom: round1(dr.bottom),
          detailsWidth: round1(dr.width),
          rosterTop: round1(rr.top),
          rosterWidth: round1(rr.width),
          summaryWidth: round1(sr.width),
          summaryHeight: round1(sr.height),
          nextRemoveWidth: round1(nrr.width),
          nextRemoveHeight: round1(nrr.height),
          collapsedGap: round1(nrr.top - sr.bottom)
        };
      });
      if (m.missing) {
        check(
          `${tag}: ticket line, thumb, details, roster, more-toggle, and next remove button exist`,
          false,
          JSON.stringify(m)
        );
      } else {
        check(
          `${tag}: thumbnail keeps ${c.thumbW}px width (${m.thumbWidth}px)`,
          Math.abs(m.thumbWidth - c.thumbW) <= 1,
          JSON.stringify(m)
        );
        check(
          `${tag}: details sit beside thumbnail on row 1 (thumbTop=${m.thumbTop}, detailsTop=${m.detailsTop}, gap=${Math.round((m.detailsLeft - m.thumbRight) * 10) / 10}px)`,
          Math.abs(m.detailsTop - m.thumbTop) <= 2 &&
            m.detailsLeft >= m.thumbRight + c.gap - 2 &&
            m.detailsWidth > 0,
          JSON.stringify(m)
        );
        check(
          `${tag}: details fill remaining row 1 width (${m.detailsWidth}px of ${Math.round((m.lineWidth - m.thumbWidth - c.gap) * 10) / 10}px)`,
          Math.abs(m.detailsWidth - (m.lineWidth - m.thumbWidth - c.gap)) <= 3,
          JSON.stringify(m)
        );
        check(
          `${tag}: attendee roster wraps onto row 2 at full line width (${m.rosterWidth}px of ${m.lineWidth}px)`,
          m.rosterTop >= m.detailsBottom - 1 && Math.abs(m.rosterWidth - m.lineWidth) <= 2,
          JSON.stringify(m)
        );
        check(
          `${tag}: collapsed more-toggle (${m.summaryWidth}x${m.summaryHeight}px) and next remove (${m.nextRemoveWidth}x${m.nextRemoveHeight}px) stay >= 44x44px`,
          m.summaryWidth >= 44 &&
            m.summaryHeight >= 44 &&
            m.nextRemoveWidth >= 44 &&
            m.nextRemoveHeight >= 44,
          JSON.stringify(m)
        );
        check(
          `${tag}: collapsed more-toggle clears next line remove button by >= 8px (${m.collapsedGap}px)`,
          m.collapsedGap >= 8,
          JSON.stringify(m)
        );
        await page.evaluate(() => {
          const toggle = document.querySelector(
            "#yl-cart-items .yl-cart-line--ticket summary.yl-cart-roster-more-toggle"
          );
          if (toggle) toggle.click();
        });
        await page.evaluate(
          () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        );
        const exp = await page.evaluate(() => {
          const line = document.querySelector("#yl-cart-items .yl-cart-line--ticket");
          const detailsEl = line ? line.querySelector("details.yl-cart-roster-more") : null;
          const inputs = line
            ? line.querySelectorAll('input[data-cart-action="attendee-allergies"]')
            : [];
          const lastAllergy = inputs.length ? inputs[inputs.length - 1] : null;
          const nextLine = line ? line.nextElementSibling : null;
          const nextRemove = nextLine ? nextLine.querySelector(".yl-cart-remove") : null;
          if (!detailsEl || !detailsEl.open || !lastAllergy || !nextRemove) {
            return {
              missing: true,
              open: !!(detailsEl && detailsEl.open),
              allergyCount: inputs.length,
              hasNextRemove: !!nextRemove
            };
          }
          const ar = lastAllergy.getBoundingClientRect();
          const nrr = nextRemove.getBoundingClientRect();
          const round1 = (v) => Math.round(v * 10) / 10;
          return {
            allergyWidth: round1(ar.width),
            allergyHeight: round1(ar.height),
            nextRemoveWidth: round1(nrr.width),
            nextRemoveHeight: round1(nrr.height),
            expandedGap: round1(nrr.top - ar.bottom)
          };
        });
        if (exp.missing) {
          check(
            `${tag}: expanded roster last seat allergy input and next remove button exist`,
            false,
            JSON.stringify(exp)
          );
        } else {
          check(
            `${tag}: expanded next remove (${exp.nextRemoveWidth}x${exp.nextRemoveHeight}px) stays >= 44x44px`,
            exp.nextRemoveWidth >= 44 && exp.nextRemoveHeight >= 44,
            JSON.stringify(exp)
          );
          check(
            `${tag}: expanded last seat allergy input clears next line remove button by >= 8px (${exp.expandedGap}px)`,
            exp.expandedGap >= 8,
            JSON.stringify(exp)
          );
        }
      }
    } finally {
      await closePageAndContext(page);
      await context.close().catch(() => {});
    }
  }
}

module.exports = {
  CONCURRENCY,
  VIEWPORTS,
  SCROLL_PRESERVATION_CASES,
  SCROLL_PRESERVATION_TOGGLES,
  emitReport,
  runPool,
  runCartDrawerSuite,
  runViewportCheck,
  runRerenderCheck,
  testPhoneSingleScroller,
  testDesktopSingleScroller,
  testControlsAndPickup,
  testScrollLock,
  testFocusAndUndo,
  testCheckoutFailure,
  testUpsells,
  testFreeGiftLine,
  testVariantSwitcherAndSaveForLater,
  testCompactMobileAndLandscapeChrome,
  testWorkshopTicketLineGeometry,
  testMobileMilestonePins,
  testScrollbarGutter,
  testBackFromStripe
};
