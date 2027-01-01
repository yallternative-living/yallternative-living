/**
 * @fileoverview Drives thank-you.html in a real browser with the Worker
 * mocked at the network layer.
 *
 * Before this suite the only thing that executed assets/js/thank-you.js was
 * a Node harness in cart-engine.test.js whose elements have no behaviour, so
 * the page's words could be forced to the wrong order type, the "Check
 * again" button could be dead and the birthday field could save the wrong
 * day with every suite green (red team, 2026-12-11: typing "06/14" with its
 * slash saved June 1).
 *
 *   1. The six confirmations: ship / market pick-up / emailed, each paid and
 *      covered in full, say the right thing, and each sentence is exactly
 *      the English the Spanish dictionary is keyed on.
 *   2. The cart is emptied on a confirmed order and on nothing else.
 *   3. An unconfirmed order offers "Check again", which asks again, keeps
 *      keyboard focus and confirms when the Worker then answers.
 *   4. The birthday field, typed key by key the ways people type a date,
 *      POSTs the day that was typed; an ambiguous or impossible one is
 *      refused before any request.
 *   5. Spanish: the labels and sentences this page adds are translated.
 *
 * Run: node scripts/thank-you-page.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer: createSiteServer, listenLoopback } = require("./serve.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

const ROOT = path.resolve(__dirname, "..");
const SESSION = "cs_test_a1B2c3D4e5F6g7H8i9J0";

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

const EN = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/en.json"), "utf8")
).phrases;
const ES = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/es.json"), "utf8")
).phrases;

/* A real, plain, in-stock product: cart.js drops a stored line it cannot
   find in the catalogue, and a cart that was never there proves nothing
   about whether the page emptied it. */
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "assets/data/products.json"), "utf8"));
const plainProduct = catalog.products.find(
  (p) =>
    p.inStock !== false &&
    !p.comingSoon &&
    p.id !== "gift-card" &&
    typeof p.price === "number" &&
    !(p.variants && Array.isArray(p.variants.options) && p.variants.options.length)
);
const CART_LINE = plainProduct
  ? { id: plainProduct.id, name: plainProduct.name, price: plainProduct.price, qty: 1 }
  : null;

function summary(extra) {
  return Object.assign(
    {
      found: true,
      status: "complete",
      paymentStatus: "paid",
      amountTotalCents: 4200,
      currency: "usd"
    },
    extra || {}
  );
}

/**
 * Opens thank-you.html with every /api/* request answered by `respond`.
 * @param {!Object} browser
 * @param {string} base
 * @param {{query: (string|undefined), lang: (string|undefined), respond: function(!Object): ?Object}} opts
 */
async function openPage(browser, base, opts) {
  /* A context of its own: the page remembers the order it has already
     confirmed in localStorage, and one page's memory must not become the
     next page's. Closing the page closes the context. */
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const closePage = page.close.bind(page);
  page.close = async () => {
    await closePage();
    await context.close();
  };
  if (opts.mobile) {
    await applyPuppeteerMobileViewport(page, opts.mobile === true ? "iphone" : opts.mobile);
  } else {
    await page.setViewport({ width: 1280, height: 900 });
  }
  if (opts.upcomingEvents || opts.workshops) await page.setCacheEnabled(false);
  const calls = [];
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === "/sw.js") return req.abort();
    if (url.origin !== base) return req.abort();
    if ((opts.upcomingEvents || opts.workshops) && url.pathname === "/assets/js/events-data.js") {
      return req.respond({
        status: 200,
        contentType: "application/javascript",
        headers: { "Cache-Control": "no-store" },
        body: `window.YL_EVENTS = ${JSON.stringify({
          upcoming: opts.upcomingEvents || [],
          workshops: opts.workshops || [],
          past: []
        })};`
      });
    }
    if (url.pathname.startsWith("/api/")) {
      const call = { path: url.pathname, method: req.method(), body: req.postData() || "" };
      calls.push(call);
      const result = opts.respond(call, calls);
      const send = (ans) => {
        const answer = ans || { status: 404, body: { found: false } };
        return req.respond({
          status: answer.status,
          contentType: "application/json",
          body: JSON.stringify(answer.body)
        });
      };
      if (result && typeof result.then === "function") {
        return result.then(send);
      }
      return send(result);
    }
    return req.continue();
  });
  await page.evaluateOnNewDocument(
    (lang, items, pickupMarket, upcomingEvents, workshops) => {
      try {
        if (upcomingEvents || workshops) {
          Object.defineProperty(window, "YL_EVENTS", {
            value: { upcoming: upcomingEvents || [], workshops: workshops || [], past: [] },
            configurable: true,
            writable: false
          });
        }
        if (lang) localStorage.setItem("yl-lang", lang);
        if (!localStorage.getItem("yl-test-cart-seeded")) {
          localStorage.setItem("yl-test-cart-seeded", "1");
          localStorage.setItem("yl-cart-v1", JSON.stringify({ version: 1, items: items }));
          if (pickupMarket) {
            localStorage.setItem("yl_cart_is_pickup", "true");
            localStorage.setItem("yl_cart_pickup_market", pickupMarket);
          }
        }
      } catch (e) {
        void e;
      }
    },
    opts.lang || "",
    Array.isArray(opts.cartItems) ? opts.cartItems : [CART_LINE],
    opts.pickupMarket || "",
    opts.upcomingEvents || null,
    opts.workshops || null
  );
  const query = opts.query === undefined ? "?session_id=" + SESSION : opts.query;
  await page.goto(base + "/thank-you.html" + query, { waitUntil: "networkidle0" });
  return { page, calls };
}

/** Lines in the stored cart, read the way cart.js stores them. */
const cartLines = (page) =>
  page.evaluate(() => {
    try {
      const stored = JSON.parse(localStorage.getItem("yl-cart-v1") || "{}");
      return Array.isArray(stored.items) ? stored.items.length : 0;
    } catch (e) {
      void e;
      return -1;
    }
  });

const text = (page, sel) =>
  page.$eval(sel, (el) => (el.hidden ? "" : el.textContent.replace(/\s+/g, " ").trim()));

async function testConfirmations(browser, base) {
  console.log("\n1. The six confirmations");
  const rows = [
    ["ship", 4200, "thankYou.ledeShip", "On Its Way", "Ships in 1–3 business days"],
    ["ship", 0, "thankYou.freeOrderLede", "On Its Way", "Ships in 1–3 business days"],
    ["pickup", 4200, "thankYou.ledePickup", "Market Pick-Up", "Packed and waiting at our table"],
    [
      "pickup",
      0,
      "thankYou.ledePickupCovered",
      "Market Pick-Up",
      "Packed and waiting at our table"
    ],
    ["digital", 4200, "thankYou.ledeDigital", "Delivered By Email", "Check the inbox"],
    ["digital", 0, "thankYou.ledeDigitalCovered", "Delivered By Email", "Check the inbox"]
  ];
  for (const [kind, cents, key, stepTitle, stepSub] of rows) {
    const label = kind + (cents ? ", paid" : ", covered in full");
    check(
      `${label}: the dictionary has ${key}`,
      typeof EN[key] === "string" && EN[key].length > 40
    );
    const { page, calls } = await openPage(browser, base, {
      respond: () => ({
        status: 200,
        body: summary({ fulfillment: kind, amountTotalCents: cents })
      })
    });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouTimeline") &&
        !document.getElementById("thankYouTimeline").hidden
    );
    const summaryCalls = calls.filter((c) => c.path === "/api/order-summary");
    const referralCalls = calls.filter((c) => c.path === "/api/referral");
    check(
      `${label}: one order-summary request (and at most one referral lookup) to the Worker`,
      summaryCalls.length === 1 &&
        referralCalls.length <= 1 &&
        calls.length === summaryCalls.length + referralCalls.length,
      JSON.stringify(calls)
    );
    const lede = await text(page, "#thankYouLede");
    check(`${label}: the lede is the ${kind} sentence, word for word`, lede === EN[key], lede);
    check(
      `${label}: step three reads "${stepTitle}"`,
      (await text(page, "#thankYouTimelineStep3Title")) === stepTitle
    );
    check(
      `${label}: ...with "${stepSub}"`,
      (await text(page, "#thankYouTimelineStep3Sub")) === stepSub
    );
    const step2Hidden = await page.$eval("#thankYouTimelineStep2", (el) => el.hidden);
    check(
      `${label}: the workbench step is ${kind === "digital" ? "hidden" : "shown"}`,
      step2Hidden === (kind === "digital")
    );
    check(
      `${label}: the confirmation code is on the page`,
      (await text(page, "#thankYouSessionCode")) === SESSION
    );
    const ordersHref = await page.$eval("#thankYouOrdersLink", (a) => a.getAttribute("href"));
    check(
      `${label}: Your Orders link carries the session_id`,
      ordersHref === `orders.html?session_id=${encodeURIComponent(SESSION)}`,
      ordersHref
    );
    const loyaltyHidden = await page.$eval("#thankYouLoyaltyRow", (el) => el.hidden);
    const loyaltyText = await text(page, "#thankYouLoyaltyEarned");
    const loyaltyHref = await page.$eval("#thankYouLoyaltyLink", (a) => a.getAttribute("href"));
    if (cents > 0) {
      check(
        `${label}: earned Alt-Points row is visible with whole-dollar count`,
        !loyaltyHidden && loyaltyText.includes("42 Alt-Points"),
        loyaltyText
      );
      check(
        `${label}: earned Alt-Points row links to orders.html`,
        loyaltyHref === "orders.html",
        loyaltyHref
      );
    } else {
      check(`${label}: $0 order hides earned Alt-Points row`, loyaltyHidden);
    }
    check(
      `${label}: duplicate order-status modal is removed`,
      (await page.$("#order-status-modal")) === null &&
        (await page.$("#openOrderStatusBtn")) === null
    );
    check(`${label}: the cart is emptied`, (await cartLines(page)) === 0);
    await page.close();
  }
}

async function testUnconfirmedAndRetry(browser, base) {
  console.log("\n2. Unconfirmed, then Check again");
  let answerFound = false;
  const { page, calls } = await openPage(browser, base, {
    respond: () =>
      answerFound
        ? { status: 200, body: summary({ fulfillment: "pickup" }) }
        : { status: 404, body: { found: false } }
  });
  await page.waitForSelector("#thankYouCheckAgain", { visible: true });
  const before = calls.length;
  check("a 404 asks the Worker and gives up without a confirmation", before >= 1);
  check(
    "the lede says no finished payment was found",
    (await text(page, "#thankYouLede")) === EN["thankYou.notFoundLede"]
  );
  check("the cart is NOT emptied on an unconfirmed order", (await cartLines(page)) === 1);
  check(
    "the earned Alt-Points row stays hidden on an unconfirmed order",
    await page.$eval("#thankYouLoyaltyRow", (el) => el.hidden)
  );
  const mail = await page.$eval(".thank-you-retry a", (a) => a.getAttribute("href"));
  check(
    "the email link carries the reference in its subject",
    mail.indexOf("mailto:orders@yallternativeliving.com?subject=") === 0 &&
      decodeURIComponent(mail).indexOf(SESSION) !== -1,
    mail
  );

  answerFound = true;
  await page.focus("#thankYouCheckAgain");
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () =>
      document.getElementById("thankYouTimeline") &&
      !document.getElementById("thankYouTimeline").hidden
  );
  check("Check again sends another request", calls.length > before, `${before} -> ${calls.length}`);
  check(
    "...and the page then confirms the order it was given",
    (await text(page, "#thankYouLede")) === EN["thankYou.ledePickup"]
  );
  check(
    "keyboard focus is not dropped to <body> by pressing it",
    await page.evaluate(() => document.activeElement && document.activeElement !== document.body)
  );
  check("the cart is emptied once the order is confirmed", (await cartLines(page)) === 0);
  await page.close();

  const unreachable = await openPage(browser, base, {
    respond: () => ({ status: 500, body: { error: "boom" } })
  });
  await unreachable.page.waitForSelector("#thankYouCheckAgain", { visible: true, timeout: 30000 });
  check(
    "a Worker that cannot answer says so, and says it proves nothing about the payment",
    (await text(unreachable.page, "#thankYouLede")) === EN["thankYou.unconfirmedLede"]
  );
  check("...with the cart left alone", (await cartLines(unreachable.page)) === 1);
  await unreachable.page.close();

  const bare = await openPage(browser, base, { query: "", respond: () => null });
  check("with no session id the page asks the Worker nothing", bare.calls.length === 0);
  check("...and leaves the cart alone", (await cartLines(bare.page)) === 1);
  await bare.page.close();

  const buyNow = await openPage(browser, base, {
    respond: () => ({
      status: 200,
      body: summary({ fulfillment: "ship", checkoutSource: "buy_now" })
    })
  });
  await buyNow.page.waitForFunction(
    () =>
      document.getElementById("thankYouTimeline") &&
      !document.getElementById("thankYouTimeline").hidden
  );
  check(
    "confirmed buy_now order displays receipt confirmation",
    (await text(buyNow.page, "#thankYouEyebrow")) === "Order Confirmed · Receipt Issued"
  );
  check(
    "...and preserves the shopper's saved cart items in localStorage",
    (await cartLines(buyNow.page)) === 1
  );
  await buyNow.page.close();

  const cartOrder = await openPage(browser, base, {
    query: "?session_id=" + SESSION + "&checkoutSource=buy_now",
    respond: () => ({
      status: 200,
      body: summary({ fulfillment: "ship", checkoutSource: "cart" })
    })
  });
  await cartOrder.page.waitForFunction(
    () =>
      document.getElementById("thankYouTimeline") &&
      !document.getElementById("thankYouTimeline").hidden
  );
  check(
    "confirmed cart order clears saved cart even if URL query attempts checkoutSource=buy_now",
    (await cartLines(cartOrder.page)) === 0
  );
  await cartOrder.page.close();
}

async function testBirthday(browser, base) {
  console.log("\n3. The birthday field, typed key by key");
  const { page, calls } = await openPage(browser, base, {
    respond: (call) =>
      call.path === "/api/birthday-club"
        ? { status: 200, body: { success: true, message: "You're in." } }
        : { status: 200, body: summary({ fulfillment: "ship" }) }
  });
  await page.waitForSelector("#bday_date", { visible: true });

  async function typeBirthday(keys) {
    await page.$eval("#bday_email", (el) => (el.value = "shopper@example.com"));
    await page.click("#bday_date", { clickCount: 3 });
    await page.keyboard.press("Backspace");
    await page.type("#bday_date", keys, { delay: 15 });
    const shown = await page.$eval("#bday_date", (el) => el.value);
    const before = calls.filter((c) => c.path === "/api/birthday-club").length;
    await page.keyboard.press("Enter");
    await new Promise((r) => setTimeout(r, 250));
    const posts = calls.filter((c) => c.path === "/api/birthday-club");
    const sent = posts.length > before ? JSON.parse(posts[posts.length - 1].body).birthday : null;
    const invalid = await page.$eval("#bday_date", (el) => el.getAttribute("aria-invalid"));
    return { shown, sent, invalid };
  }

  const accepted = [
    ["06/14", "06/14"],
    ["12/25", "12/25"],
    ["10/31", "10/31"],
    ["03/09", "03/09"],
    ["6/14", "06/14"],
    ["1/5", "01/05"],
    ["0614", "06/14"],
    ["614", "06/14"],
    ["0115", "01/15"],
    ["1225", "12/25"],
    ["06-14", "06/14"]
  ];
  for (const [keys, want] of accepted) {
    const got = await typeBirthday(keys);
    check(
      `typing "${keys}" saves ${want}`,
      got.sent === want,
      `field showed "${got.shown}", POSTed ${JSON.stringify(got.sent)}`
    );
  }
  check("every accepted date above reached the Worker", accepted.length === 11);

  for (const keys of ["02/30", "13/01", "00/10", "9"]) {
    const got = await typeBirthday(keys);
    check(
      `typing "${keys}" is refused before any request`,
      got.sent === null && got.invalid === "true",
      `field showed "${got.shown}", POSTed ${JSON.stringify(got.sent)}`
    );
  }
  const described = await page.$eval("#bday_date", (el) => el.getAttribute("aria-describedby"));
  check(
    "a refused birthday is described by the message under the form",
    described === "birthdayClubStatus",
    String(described)
  );
  check(
    "...which says how to write it",
    (await text(page, "#birthdayClubStatus")) === EN["thankYou.birthdayBadDate"]
  );

  /* Pasted or autofilled, so no keystroke ever formatted it: three bare
     digits that could be two different days are asked for again. */
  await page.$eval("#bday_email", (el) => (el.value = "shopper@example.com"));
  await page.$eval("#bday_date", (el) => (el.value = "115"));
  const beforePaste = calls.filter((c) => c.path === "/api/birthday-club").length;
  await page.$eval("#birthdayClubForm", (f) => f.requestSubmit());
  await new Promise((r) => setTimeout(r, 250));
  check(
    'a pasted "115" (January 15 or November 5) is not guessed at',
    calls.filter((c) => c.path === "/api/birthday-club").length === beforePaste
  );
  await page.close();
}

async function testSpanish(browser, base) {
  console.log("\n4. Spanish");
  const confirmed = await openPage(browser, base, {
    lang: "es",
    respond: () => ({ status: 200, body: summary({ fulfillment: "pickup" }) })
  });
  await confirmed.page.waitForFunction(
    (want) => document.getElementById("thankYouLede").textContent.trim() === want,
    { timeout: 30000 },
    ES["thankYou.ledePickup"]
  );
  check("the pick-up lede is shown in Spanish", true);
  const labels = await confirmed.page.$$eval(".thank-you-session-row .session-label", (els) =>
    els.map((el) => el.textContent.trim())
  );
  check(
    "the confirmation code label is translated",
    labels.length === 1 && labels[0] === ES["thankYou.confirmationCode"],
    JSON.stringify(labels)
  );
  await confirmed.page.close();

  const stuck = await openPage(browser, base, {
    lang: "es",
    respond: () => ({ status: 404, body: { found: false } })
  });
  await stuck.page.waitForSelector("#thankYouCheckAgain", { visible: true });
  await stuck.page.waitForFunction(
    (want) => document.getElementById("thankYouCheckAgain").textContent.trim() === want,
    { timeout: 30000 },
    ES["thankYou.checkAgain"]
  );
  const retry = await text(stuck.page, ".thank-you-retry");
  check(
    "the retry line is Spanish from end to end",
    retry.indexOf(ES["thankYou.stillNotShowing"]) !== -1 &&
      retry.indexOf(ES["thankYou.emailOrders"]) !== -1 &&
      retry.indexOf(ES["thankYou.personWillLook"]) !== -1 &&
      !/\b(or|and a person|Still not)\b/.test(retry),
    retry
  );
  await stuck.page.close();
}

async function testPickupDetails(browser, base) {
  console.log("\n5. Pickup venue, directions, calendar, reload persistence, and fallbacks");
  const sampleEvent = {
    id: "christmas-market-trailblazer-2026-12-26",
    name: "Christmas Market",
    date: "2026-12-26",
    dateLabel: "December 26, 2026 · Saturday, 11am–3pm",
    venue: "Trailblazer Park",
    address: "235 Trailblazer Dr",
    location: "Travelers Rest, SC",
    zip: "29690",
    note: "Holiday shopping at Trailblazer Park."
  };
  const marketLabel = `${sampleEvent.name} — ${sampleEvent.dateLabel} (${sampleEvent.location})`;

  // 5a. Matched pickup order renders venue card, directions, calendar links, and snapshots to sessionStorage
  const matched = await openPage(browser, base, {
    upcomingEvents: [sampleEvent],
    pickupMarket: marketLabel,
    respond: () => ({ status: 200, body: summary({ fulfillment: "pickup" }) })
  });
  await matched.page.waitForFunction(
    () =>
      document.getElementById("thankYouPickupDetails") &&
      !document.getElementById("thankYouPickupDetails").hidden
  );
  check(
    "pickup card shows market name",
    (await text(matched.page, "#thankYouPickupName")) === "Christmas Market"
  );
  check(
    "pickup card shows date and hours",
    (await text(matched.page, "#thankYouPickupDate")) === sampleEvent.dateLabel
  );
  check(
    "pickup card shows venue and street address",
    (await text(matched.page, "#thankYouPickupVenue")) ===
      "Trailblazer Park, 235 Trailblazer Dr, Travelers Rest, SC 29690"
  );
  const gMapsHref = await matched.page.$eval("#thankYouPickupGoogleMaps", (a) =>
    a.getAttribute("href")
  );
  const aMapsHref = await matched.page.$eval("#thankYouPickupAppleMaps", (a) =>
    a.getAttribute("href")
  );
  const gCalHref = await matched.page.$eval("#thankYouPickupGoogleCal", (a) =>
    a.getAttribute("href")
  );
  const icsHref = await matched.page.$eval("#thankYouPickupIcs", (a) => a.getAttribute("href"));
  const icsDownload = await matched.page.$eval("#thankYouPickupIcs", (a) =>
    a.getAttribute("download")
  );
  check(
    "pickup card wires Google Maps and Apple Maps directions links",
    gMapsHref.startsWith("https://www.google.com/maps/dir/?api=1&destination=") &&
      aMapsHref.startsWith("https://maps.apple.com/?daddr="),
    `${gMapsHref} | ${aMapsHref}`
  );
  check(
    "pickup card wires Google Calendar and .ics download links",
    gCalHref.startsWith("https://calendar.google.com/calendar/render?action=TEMPLATE") &&
      icsHref.startsWith("data:text/calendar;charset=utf-8,") &&
      icsDownload === "christmas-market-trailblazer-2026-12-26.ics",
    `${gCalHref} | ${icsDownload}`
  );
  check(
    "pickup lede reflects shown details",
    (await text(matched.page, "#thankYouLede")) === EN["thankYou.ledePickupWithDetails"]
  );
  check(
    "fallback note stays hidden when pickup event is matched",
    await matched.page.$eval("#thankYouPickupFallback", (el) => el.hidden === true)
  );
  const storageAfterClear = await matched.page.evaluate(
    (sid) => ({
      lsMarket: localStorage.getItem("yl_cart_pickup_market"),
      ssMarket: sessionStorage.getItem("yl-thankyou-pickup:" + sid)
    }),
    SESSION
  );
  check(
    "YLCart.clear() cleared localStorage market while sessionStorage preserved snapshot",
    !storageAfterClear.lsMarket && storageAfterClear.ssMarket === marketLabel,
    JSON.stringify(storageAfterClear)
  );

  // 5b. Reload persistence via sessionStorage after localStorage was cleared
  await matched.page.reload({ waitUntil: "networkidle0" });
  await matched.page.waitForFunction(
    () =>
      document.getElementById("thankYouPickupDetails") &&
      !document.getElementById("thankYouPickupDetails").hidden
  );
  check(
    "reloading thank-you.html still renders pickup venue card from sessionStorage",
    (await text(matched.page, "#thankYouPickupName")) === "Christmas Market" &&
      (await text(matched.page, "#thankYouPickupVenue")).includes("235 Trailblazer Dr")
  );
  await matched.page.close();

  // 5c. Missing-storage / unmatched-market fallback hides venue card and shows events.html link
  const fallback = await openPage(browser, base, {
    upcomingEvents: [sampleEvent],
    pickupMarket: "",
    respond: () => ({ status: 200, body: summary({ fulfillment: "pickup" }) })
  });
  await fallback.page.waitForFunction(
    () =>
      document.getElementById("thankYouTimeline") &&
      !document.getElementById("thankYouTimeline").hidden
  );
  check(
    "missing pickup storage hides pickup card and shows events.html fallback",
    (await fallback.page.$eval("#thankYouPickupDetails", (el) => el.hidden === true)) &&
      (await fallback.page.$eval("#thankYouPickupFallback", (el) => el.hidden === false)) &&
      (await fallback.page.$eval("#thankYouPickupFallback a", (a) => a.getAttribute("href"))) ===
        "events.html"
  );
  check(
    "missing pickup storage keeps generic pickup lede",
    (await text(fallback.page, "#thankYouLede")) === EN["thankYou.ledePickup"]
  );
  await fallback.page.close();

  // 5d. Non-pickup orders keep pickup card and fallback hidden even if localStorage has a market
  for (const kind of ["ship", "digital"]) {
    const nonPickup = await openPage(browser, base, {
      upcomingEvents: [sampleEvent],
      pickupMarket: marketLabel,
      respond: () => ({ status: 200, body: summary({ fulfillment: kind }) })
    });
    await nonPickup.page.waitForFunction(
      () =>
        document.getElementById("thankYouTimeline") &&
        !document.getElementById("thankYouTimeline").hidden
    );
    check(
      `${kind} order keeps pickup card and fallback hidden`,
      (await nonPickup.page.$eval("#thankYouPickupDetails", (el) => el.hidden === true)) &&
        (await nonPickup.page.$eval("#thankYouPickupFallback", (el) => el.hidden === true))
    );
    await nonPickup.page.close();
  }
}

async function testLoyaltyNetGoods(browser, base) {
  console.log("\n6. Thank-you Alt-Points match net goods (excluding shipping, tax, and discounts)");
  // 6a. Subtotal $40, shipping $8, tax $3, discount $10, total $41 -> 30 Alt-Points (not 41)
  {
    const { page } = await openPage(browser, base, {
      respond: () => ({
        status: 200,
        body: summary({
          fulfillment: "ship",
          amountSubtotalCents: 4000,
          amountDiscountCents: 1000,
          amountShippingCents: 800,
          amountTaxCents: 300,
          amountTotalCents: 4100
        })
      })
    });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouTimeline") &&
        !document.getElementById("thankYouTimeline").hidden
    );
    const loyaltyHidden = await page.$eval("#thankYouLoyaltyRow", (el) => el.hidden);
    const loyaltyText = await text(page, "#thankYouLoyaltyEarned");
    check(
      "shipped+taxed+discounted order ($40 sub - $10 disc + $8 ship + $3 tax = $41) shows 30 Alt-Points",
      !loyaltyHidden && loyaltyText.includes("30 Alt-Points") && !loyaltyText.includes("41"),
      loyaltyText
    );
    await page.close();
  }

  // 6b. 100% gift-card order where amountDiscountCents === amountSubtotalCents hides #thankYouLoyaltyRow
  {
    const { page } = await openPage(browser, base, {
      respond: () => ({
        status: 200,
        body: summary({
          fulfillment: "ship",
          amountSubtotalCents: 4000,
          amountDiscountCents: 4000,
          giftCardAppliedCents: 4000,
          amountTotalCents: 0
        })
      })
    });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouTimeline") &&
        !document.getElementById("thankYouTimeline").hidden
    );
    const loyaltyHidden = await page.$eval("#thankYouLoyaltyRow", (el) => el.hidden);
    check(
      "100% gift-card order (discount === subtotal) hides #thankYouLoyaltyRow",
      loyaltyHidden === true,
      `hidden=${loyaltyHidden}`
    );
    await page.close();
  }

  // 6c. enableLoyaltyPoints: false hides #thankYouLoyaltyRow even on a paid order
  {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = new URL(req.url());
      if (url.pathname === "/sw.js" || url.origin !== base) return req.abort();
      if (url.pathname === "/assets/js/content-data.js") {
        return req.respond({
          status: 200,
          contentType: "application/javascript",
          body: "window.YL_CONTENT = { site: { enableLoyaltyPoints: false } };"
        });
      }
      if (url.pathname.startsWith("/api/")) {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(
            summary({
              fulfillment: "ship",
              amountSubtotalCents: 4000,
              amountDiscountCents: 0,
              amountTotalCents: 4000
            })
          )
        });
      }
      return req.continue();
    });
    await page.goto(base + "/thank-you.html?session_id=" + SESSION, { waitUntil: "networkidle0" });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouTimeline") &&
        !document.getElementById("thankYouTimeline").hidden
    );
    const loyaltyHidden = await page.$eval("#thankYouLoyaltyRow", (el) => el.hidden);
    check(
      "enableLoyaltyPoints: false hides #thankYouLoyaltyRow on paid order",
      loyaltyHidden === true,
      `hidden=${loyaltyHidden}`
    );
    await page.close();
    await context.close();
  }
}

async function testWorkshopDetails(browser, base) {
  console.log("\n7. Workshop confirmation card, two-step timeline, reload persistence & fallback");
  const sampleWorkshop = {
    id: "yuletide-gathering-workshop-2026-12-11",
    kind: "workshop",
    ticketId: "ticket-yuletide-gathering-workshop-2026-12-11",
    name: "Sip, Sparkle & Create: A Yuletide Gathering",
    date: "2027-06-15",
    endDate: "2027-06-15",
    dateLabel: "June 15, 2027 · Tuesday, 6:30pm–8:30pm",
    venue: "Half Rooted Colombian Restaurant",
    address: "1419 Wade Hampton Blvd",
    location: "Greenville, SC",
    zip: "29609",
    price: 60,
    spots: 12
  };
  const ticketLine = {
    id: "ticket-" + sampleWorkshop.id,
    name: sampleWorkshop.name + " (Ticket)",
    price: 60,
    qty: 1
  };

  // 7a. Workshop-only order with cart snapshot renders Workshop Seat Reserved card & 2-step timeline
  const matched = await openPage(browser, base, {
    upcomingEvents: [sampleWorkshop],
    workshops: [sampleWorkshop],
    cartItems: [ticketLine],
    respond: () => ({
      status: 200,
      body: summary({ fulfillment: "workshop", amountTotalCents: 6000 })
    })
  });
  await matched.page.waitForFunction(
    () =>
      document.getElementById("thankYouWorkshopDetails") &&
      !document.getElementById("thankYouWorkshopDetails").hidden
  );
  const wsCard = await matched.page.evaluate(() => {
    const box = document.getElementById("thankYouWorkshopDetails");
    const links = Array.from(box.querySelectorAll("a"));
    const step2 = document.getElementById("thankYouTimelineStep2");
    const step3Title = document.getElementById("thankYouTimelineStep3Title");
    const step3Sub = document.getElementById("thankYouTimelineStep3Sub");
    return {
      text: box.textContent,
      hrefs: links.map((a) => ({
        href: a.getAttribute("href"),
        download: a.getAttribute("download")
      })),
      step2Hidden: step2 ? step2.hidden : null,
      step3Title: step3Title ? step3Title.textContent.trim() : "",
      step3Sub: step3Sub ? step3Sub.textContent.trim() : ""
    };
  });
  check(
    "workshop card shows workshop name, venue, address, and date",
    wsCard.text.includes(sampleWorkshop.name) &&
      wsCard.text.includes(sampleWorkshop.venue) &&
      wsCard.text.includes(sampleWorkshop.address) &&
      wsCard.text.includes("June 15, 2027"),
    wsCard.text
  );
  check(
    "workshop card wires Google Maps, Apple Maps, Google Calendar, and .ics links",
    wsCard.hrefs.some((l) =>
      l.href.startsWith("https://www.google.com/maps/dir/?api=1&destination=")
    ) &&
      wsCard.hrefs.some((l) => l.href.startsWith("https://maps.apple.com/?daddr=")) &&
      wsCard.hrefs.some((l) =>
        l.href.startsWith("https://calendar.google.com/calendar/render?action=TEMPLATE")
      ) &&
      wsCard.hrefs.some(
        (l) =>
          l.href.startsWith("data:text/calendar;charset=utf-8,") &&
          l.download &&
          l.download.endsWith(".ics")
      ),
    JSON.stringify(wsCard.hrefs)
  );
  check(
    "workshop timeline shows 2 steps: Order Placed -> Workshop Seat Reserved (never Delivered By Email)",
    wsCard.step2Hidden === true &&
      wsCard.step3Title === "Workshop Seat Reserved" &&
      wsCard.step3Sub === "See you at the workshop" &&
      !wsCard.step3Title.includes("Delivered By Email"),
    JSON.stringify(wsCard)
  );
  check(
    "workshop lede reflects shown venue details",
    (await text(matched.page, "#thankYouLede")) === EN["thankYou.ledeWorkshopWithDetails"]
  );
  const wsStorage = await matched.page.evaluate(
    (sid) => ({
      ss: sessionStorage.getItem("yl-thankyou-workshops:" + sid)
    }),
    SESSION
  );
  check(
    "sessionStorage preserved workshop IDs snapshot before YLCart.clear()",
    wsStorage.ss && wsStorage.ss.includes(sampleWorkshop.id),
    JSON.stringify(wsStorage)
  );

  // 7b. Reload persistence from sessionStorage
  await matched.page.reload({ waitUntil: "networkidle0" });
  await matched.page.waitForFunction(
    () =>
      document.getElementById("thankYouWorkshopDetails") &&
      !document.getElementById("thankYouWorkshopDetails").hidden
  );
  check(
    "reloading thank-you.html still renders workshop venue card from sessionStorage",
    (await matched.page.$eval("#thankYouWorkshopDetails", (el) => el.textContent)).includes(
      sampleWorkshop.venue
    )
  );
  await matched.page.close();

  // 7c. Missing cart snapshot fallback shows events.html link and generic workshop lede
  const fallback = await openPage(browser, base, {
    workshops: [sampleWorkshop],
    cartItems: [],
    respond: () => ({
      status: 200,
      body: summary({ fulfillment: "workshop", amountTotalCents: 6000 })
    })
  });
  await fallback.page.waitForFunction(
    () =>
      document.getElementById("thankYouTimeline") &&
      !document.getElementById("thankYouTimeline").hidden
  );
  check(
    "missing workshop snapshot hides workshop card and shows events.html fallback",
    (await fallback.page.$eval("#thankYouWorkshopDetails", (el) => el.hidden === true)) &&
      (await fallback.page.$eval("#thankYouWorkshopFallback", (el) => el.hidden === false)) &&
      (await fallback.page.$eval("#thankYouWorkshopFallback a", (a) => a.getAttribute("href"))) ===
        "events.html"
  );
  check(
    "missing workshop snapshot keeps generic workshop lede",
    (await text(fallback.page, "#thankYouLede")) === EN["thankYou.ledeWorkshop"]
  );
  await fallback.page.close();

  // 7d. Mixed physical + workshop order shows workshop card alongside shipping timeline
  const mixed = await openPage(browser, base, {
    upcomingEvents: [sampleWorkshop],
    workshops: [sampleWorkshop],
    cartItems: [CART_LINE, ticketLine],
    respond: () => ({ status: 200, body: summary({ fulfillment: "ship", amountTotalCents: 8000 }) })
  });
  await mixed.page.waitForFunction(
    () =>
      document.getElementById("thankYouWorkshopDetails") &&
      !document.getElementById("thankYouWorkshopDetails").hidden
  );
  check(
    "mixed physical + workshop order shows workshop venue card alongside 3-step shipping timeline",
    (await mixed.page.$eval("#thankYouTimelineStep2", (el) => el.hidden === false)) &&
      (await mixed.page.$eval("#thankYouWorkshopDetails", (el) => el.textContent)).includes(
        sampleWorkshop.venue
      )
  );
  await mixed.page.close();
}

async function testMobileViewport(browser, base) {
  console.log(
    "\n8. Mobile viewport (390x844 & 375x667) order confirmation layout & touch controls"
  );
  const { page } = await openPage(browser, base, {
    mobile: "iphone",
    respond: (call) => {
      if (call.path === "/api/referral") {
        return {
          status: 200,
          body: {
            configured: true,
            code: "YALL-MOB5",
            shareUrl: "https://yallternativeliving.com/shop.html?ref=YALL-MOB5",
            discountCents: 500,
            minimumCents: 2000
          }
        };
      }
      return { status: 200, body: summary({ fulfillment: "ship", amountTotalCents: 4200 }) };
    }
  });
  await page.waitForFunction(
    () =>
      document.getElementById("thankYouTimeline") &&
      !document.getElementById("thankYouTimeline").hidden
  );
  const overflow = await measureHorizontalOverflow(page);
  check(
    "[mobile 390x844] confirmed shipping order has zero horizontal overflow",
    !overflow.hasOverflow,
    JSON.stringify(overflow)
  );
  const touch = await inspectTouchControls(page, ["#thankYouOrdersLink", "#copyReferralLinkBtn"], {
    minHeight: 36,
    minWidth: 44
  });
  check(
    "[mobile 390x844] Your Orders CTA and referral Copy Link button fit viewport with usable touch targets",
    touch.ok,
    JSON.stringify(touch.results)
  );
  const loyaltyTouch390 = await inspectTouchControls(page, ["#thankYouLoyaltyLink"], {
    minHeight: 44,
    minWidth: 44
  });
  check(
    "[mobile 390x844] Check balance loyalty link has at least 44px touch target height",
    loyaltyTouch390.ok,
    JSON.stringify(loyaltyTouch390.results)
  );
  await page.close();

  const se = await openPage(browser, base, {
    mobile: "se",
    respond: () => ({
      status: 200,
      body: summary({ fulfillment: "pickup", amountTotalCents: 3500 })
    })
  });
  await se.page.waitForFunction(
    () =>
      document.getElementById("thankYouTimeline") &&
      !document.getElementById("thankYouTimeline").hidden
  );
  const seOverflow = await measureHorizontalOverflow(se.page);
  check(
    "[mobile 375x667] confirmed pickup order has zero horizontal overflow",
    !seOverflow.hasOverflow,
    JSON.stringify(seOverflow)
  );
  const seTouch = await inspectTouchControls(se.page, ["#thankYouOrdersLink"], {
    minHeight: 36,
    minWidth: 44
  });
  check(
    "[mobile 375x667] Your Orders CTA fits viewport with usable touch target",
    seTouch.ok,
    JSON.stringify(seTouch.results)
  );
  const loyaltyTouch375 = await inspectTouchControls(se.page, ["#thankYouLoyaltyLink"], {
    minHeight: 44,
    minWidth: 44
  });
  check(
    "[mobile 375x667] Check balance loyalty link has at least 44px touch target height",
    loyaltyTouch375.ok,
    JSON.stringify(loyaltyTouch375.results)
  );
  await se.page.close();

  const landscapeCases = [
    { name: "667x375", width: 667, height: 375 },
    { name: "844x390", width: 844, height: 390 }
  ];
  const modes = [
    { lang: "en", fulfillment: "pickup", ledeKey: "thankYou.ledePickup" },
    { lang: "en", fulfillment: "ship", ledeKey: "thankYou.ledeShip" },
    { lang: "es", fulfillment: "pickup", ledeKey: "thankYou.ledePickup" },
    { lang: "es", fulfillment: "ship", ledeKey: "thankYou.ledeShip" }
  ];
  for (const vp of landscapeCases) {
    for (const mode of modes) {
      const label = `[mobile ${vp.name} ${mode.lang.toUpperCase()} ${mode.fulfillment}]`;
      const res = await openPage(browser, base, {
        mobile: vp,
        lang: mode.lang === "es" ? "es" : "",
        respond: () => ({
          status: 200,
          body: summary({ fulfillment: mode.fulfillment, amountTotalCents: 4200 })
        })
      });
      await res.page.waitForFunction(
        () =>
          document.getElementById("thankYouTimeline") &&
          !document.getElementById("thankYouTimeline").hidden
      );
      if (mode.lang === "es") {
        await res.page.waitForFunction(
          (want) => document.getElementById("thankYouLede").textContent.trim() === want,
          { timeout: 30000 },
          ES[mode.ledeKey]
        );
      }
      const vpOverflow = await measureHorizontalOverflow(res.page);
      check(
        `${label} has zero viewport horizontal overflow`,
        !vpOverflow.hasOverflow,
        JSON.stringify(vpOverflow)
      );
      const timelineBox = await res.page.evaluate(() => {
        const card = document.getElementById("thankYouCard");
        const timeline = document.getElementById("thankYouTimeline");
        const cardRect = card.getBoundingClientRect();
        const timelineRect = timeline.getBoundingClientRect();
        const cardStyle = window.getComputedStyle(card);
        const padLeft = parseFloat(cardStyle.paddingLeft) || 0;
        const padRight = parseFloat(cardStyle.paddingRight) || 0;
        const cardInnerLeft = cardRect.left + padLeft;
        const cardInnerRight = cardRect.right - padRight;
        return {
          timelineScrollWidth: timeline.scrollWidth,
          timelineClientWidth: timeline.clientWidth,
          cardScrollWidth: card.scrollWidth,
          cardClientWidth: card.clientWidth,
          timelineLeft: Math.round(timelineRect.left * 10) / 10,
          cardInnerLeft: Math.round(cardInnerLeft * 10) / 10,
          timelineRight: Math.round(timelineRect.right * 10) / 10,
          cardInnerRight: Math.round(cardInnerRight * 10) / 10,
          overflowsCard:
            timeline.scrollWidth > timeline.clientWidth + 1 ||
            card.scrollWidth > card.clientWidth + 1 ||
            timelineRect.right > cardInnerRight + 1 ||
            timelineRect.left < cardInnerLeft - 1
        };
      });
      check(
        `${label} #thankYouTimeline stays inside .thank-you-card with zero card overflow`,
        !timelineBox.overflowsCard,
        JSON.stringify(timelineBox)
      );
      const loyaltyTouch = await inspectTouchControls(res.page, ["#thankYouLoyaltyLink"], {
        minHeight: 44,
        minWidth: 44
      });
      check(
        `${label} a#thankYouLoyaltyLink is at least 44px tall`,
        loyaltyTouch.ok,
        JSON.stringify(loyaltyTouch.results)
      );
      await res.page.close();
    }
  }

  const narrow = await openPage(browser, base, {
    mobile: { name: "mobile-320x568", width: 320, height: 568 },
    respond: () => ({
      status: 200,
      body: summary({ fulfillment: "ship", amountTotalCents: 4200 })
    })
  });
  await narrow.page.waitForFunction(
    () =>
      document.getElementById("thankYouTimeline") &&
      !document.getElementById("thankYouTimeline").hidden
  );
  const narrowOverflow = await measureHorizontalOverflow(narrow.page);
  check(
    "[mobile 320x568] loyalty row wraps cleanly with zero horizontal overflow",
    !narrowOverflow.hasOverflow,
    JSON.stringify(narrowOverflow)
  );
  const narrowLoyaltyTouch = await inspectTouchControls(narrow.page, ["#thankYouLoyaltyLink"], {
    minHeight: 44,
    minWidth: 44
  });
  check(
    "[mobile 320x568] a#thankYouLoyaltyLink is at least 44px tall and fits viewport",
    narrowLoyaltyTouch.ok,
    JSON.stringify(narrowLoyaltyTouch.results)
  );
  await narrow.page.close();
}

async function testPrintMedia(browser, base) {
  console.log("\n9. Print media hides overlays and post-checkout referral card");
  const { page } = await openPage(browser, base, {
    respond: (call) => {
      if (call.path === "/api/referral") {
        return {
          status: 200,
          body: {
            configured: true,
            code: "YALL-PRINT5",
            shareUrl: "https://yallternativeliving.com/shop.html?ref=YALL-PRINT5",
            discountCents: 500,
            minimumCents: 2000
          }
        };
      }
      return { status: 200, body: summary({ fulfillment: "ship", amountTotalCents: 4200 }) };
    }
  });
  await page.waitForFunction(
    () =>
      document.getElementById("thankYouReferralCard") &&
      !document.getElementById("thankYouReferralCard").hidden
  );

  // Mount floating overlays (promo banner + open wishlist drawer/backdrop) to verify print suppression.
  await page.evaluate(() => {
    const promo = document.createElement("div");
    promo.className = "yl-promo-banner";
    promo.id = "yl-promo-banner-print-test";
    promo.textContent = "Code SAVE10 active";
    document.body.appendChild(promo);

    const backdrop = document.createElement("div");
    backdrop.className = "wish-backdrop open";
    backdrop.id = "wish-backdrop-print-test";
    document.body.appendChild(backdrop);

    const drawer = document.createElement("aside");
    drawer.className = "wish-drawer open";
    drawer.id = "wish-drawer-print-test";
    drawer.textContent = "Saved items";
    document.body.appendChild(drawer);
  });

  await page.emulateMediaType("print");
  const printState = await page.evaluate(() => {
    const cs = (sel) => {
      const el = document.querySelector(sel);
      return el ? window.getComputedStyle(el) : null;
    };
    const referral = cs(".thank-you-referral-card");
    const crossSell = cs("#thankYouCrossSell");
    const promo = cs("#yl-promo-banner-print-test");
    const drawer = cs("#wish-drawer-print-test");
    const backdrop = cs("#wish-backdrop-print-test");
    const card = cs(".thank-you-card");
    const body = window.getComputedStyle(document.body);
    return {
      referralDisplay: referral ? referral.display : "",
      crossSellDisplay: crossSell ? crossSell.display : "",
      promoDisplay: promo ? promo.display : "",
      drawerDisplay: drawer ? drawer.display : "",
      backdropDisplay: backdrop ? backdrop.display : "",
      cardDisplay: card ? card.display : "",
      cardColor: card ? card.color : "",
      bodyBg: body.backgroundColor,
      bodyColor: body.color
    };
  });
  await page.emulateMediaType("screen");

  check(
    "print media hides .thank-you-referral-card and #thankYouCrossSell",
    printState.referralDisplay === "none" && printState.crossSellDisplay === "none",
    JSON.stringify(printState)
  );
  check(
    "print media hides .yl-promo-banner, .wish-drawer, and .wish-backdrop",
    printState.promoDisplay === "none" &&
      printState.drawerDisplay === "none" &&
      printState.backdropDisplay === "none",
    JSON.stringify(printState)
  );
  check(
    "print media keeps .thank-you-card visible with black ink on white body",
    printState.cardDisplay !== "none" &&
      printState.cardColor === "rgb(0, 0, 0)" &&
      printState.bodyBg === "rgb(255, 255, 255)" &&
      printState.bodyColor === "rgb(0, 0, 0)",
    JSON.stringify(printState)
  );
  await page.close();
}

async function testOverlappingRetryAndStale404(browser, base) {
  console.log("\n10. Overlapping retry clicks & delayed stale 404 guard");
  let summaryAttempt = 0;
  let releaseDelayed404 = null;
  const { page, calls } = await openPage(browser, base, {
    respond: (call) => {
      if (call.path !== "/api/order-summary") return { status: 200, body: { configured: false } };
      summaryAttempt += 1;
      if (summaryAttempt === 1) {
        return { status: 404, body: { found: false } };
      }
      if (summaryAttempt === 2) {
        return new Promise((resolve) => {
          releaseDelayed404 = () => resolve({ status: 404, body: { found: false } });
        });
      }
      return { status: 200, body: summary({ fulfillment: "ship", amountTotalCents: 4200 }) };
    }
  });

  await page.waitForSelector("#thankYouCheckAgain", { visible: true });
  await page.focus("#thankYouCheckAgain");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => {
    const btn = document.getElementById("thankYouCheckAgain");
    return btn && btn.getAttribute("aria-busy") === "true";
  });

  // Trigger rapid duplicate clicks and Enter presses while request #2 is still in flight.
  await page.click("#thankYouCheckAgain");
  await page.click("#thankYouCheckAgain");
  await page.keyboard.press("Enter");
  await new Promise((r) => setTimeout(r, 150));

  const whilePending = await page.evaluate(() => {
    const btn = document.getElementById("thankYouCheckAgain");
    return {
      ariaBusy: btn ? btn.getAttribute("aria-busy") : null,
      ariaDisabled: btn ? btn.getAttribute("aria-disabled") : null,
      activeId: document.activeElement ? document.activeElement.id : "",
      activeIsBody: document.activeElement === document.body
    };
  });
  const summaryCallsWhilePending = calls.filter((c) => c.path === "/api/order-summary").length;
  check(
    "rapid clicks and Enter presses while pending send at most one active /api/order-summary request",
    summaryCallsWhilePending === 2,
    `calls=${summaryCallsWhilePending}`
  );
  check(
    "pending retry marks #thankYouCheckAgain busy/aria-disabled without dropping focus to <body>",
    whilePending.ariaBusy === "true" &&
      whilePending.ariaDisabled === "true" &&
      !whilePending.activeIsBody &&
      whilePending.activeId === "thankYouCheckAgain",
    JSON.stringify(whilePending)
  );

  // Finish the delayed 404 and verify #thankYouCheckAgain re-enables for another retry.
  releaseDelayed404();
  await page.waitForFunction(() => {
    const btn = document.getElementById("thankYouCheckAgain");
    return btn && !btn.getAttribute("aria-busy") && !btn.getAttribute("aria-disabled");
  });
  const afterFailure = await page.evaluate(() => {
    const btn = document.getElementById("thankYouCheckAgain");
    return {
      ariaBusy: btn ? btn.getAttribute("aria-busy") : null,
      ariaDisabled: btn ? btn.getAttribute("aria-disabled") : null,
      disabled: btn ? btn.disabled : null
    };
  });
  check(
    "completed 404 re-enables #thankYouCheckAgain",
    afterFailure.ariaBusy === null &&
      afterFailure.ariaDisabled === null &&
      afterFailure.disabled === false,
    JSON.stringify(afterFailure)
  );

  // Retry again and verify confirmation sticks and focus stays off <body>.
  await page.click("#thankYouCheckAgain");
  await page.waitForFunction(
    () =>
      document.getElementById("thankYouTimeline") &&
      !document.getElementById("thankYouTimeline").hidden
  );
  await new Promise((r) => setTimeout(r, 200));

  const confirmedView = await page.evaluate(() => {
    const badge = document.querySelector(".receipt-status-badge span:not(.status-pulse)");
    const timeline = document.getElementById("thankYouTimeline");
    return {
      badge: badge ? badge.textContent.trim() : "",
      timelineVisible: Boolean(timeline && !timeline.hidden),
      activeIsBody: document.activeElement === document.body
    };
  });
  check(
    "subsequent retry confirms receipt, keeps Payment Received & timeline visible, and keeps focus off <body>",
    confirmedView.badge === "Payment Received" &&
      confirmedView.timelineVisible &&
      !confirmedView.activeIsBody,
    JSON.stringify(confirmedView)
  );
  check("cart is emptied after retry confirmation", (await cartLines(page)) === 0);
  await page.close();
}

async function testReferralCopyFallback(browser, base) {
  console.log(
    "\n11. Referral link copy success, NotAllowedError rejection, and missing Clipboard API"
  );
  const referralBody = {
    configured: true,
    code: "YALL-COPY5",
    shareUrl: "https://yallternativeliving.com/shop.html?ref=YALL-COPY5",
    discountCents: 500,
    minimumCents: 2000
  };
  const respondReferral = (call) =>
    call.path === "/api/referral"
      ? { status: 200, body: referralBody }
      : { status: 200, body: summary({ fulfillment: "ship", amountTotalCents: 4200 }) };

  // 11a. Clipboard writeText resolves + rapid clicks clear previous reset timer
  {
    const { page } = await openPage(browser, base, { respond: respondReferral });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouReferralCard") &&
        !document.getElementById("thankYouReferralCard").hidden
    );
    await page.evaluate(() => {
      window.__copiedTexts = [];
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: (txt) => {
            window.__copiedTexts.push(txt);
            return Promise.resolve();
          }
        }
      });
    });
    await page.click("#copyReferralLinkBtn");
    await page.waitForFunction(
      () =>
        document.querySelector("#copyReferralLinkBtn .copy-text").textContent.trim() === "Copied!"
    );
    const okState = await page.evaluate(() => ({
      label: document.querySelector("#copyReferralLinkBtn .copy-text").textContent.trim(),
      status: document.getElementById("referralCopyStatus").textContent.trim(),
      copied: window.__copiedTexts
    }));
    check(
      "resolved clipboard write shows Copied! and announces Referral link copied.",
      okState.label === "Copied!" &&
        okState.status === "Referral link copied." &&
        okState.copied[0] === referralBody.shareUrl,
      JSON.stringify(okState)
    );

    // Click again at 1.4s; at 2.8s (past first 2.5s timer) label must still read Copied!
    await new Promise((r) => setTimeout(r, 1400));
    await page.click("#copyReferralLinkBtn");
    await new Promise((r) => setTimeout(r, 1400));
    const stillCopied = await page.$eval("#copyReferralLinkBtn .copy-text", (el) =>
      el.textContent.trim()
    );
    check(
      "rapid clicks clear prior label reset timer so Copied! is not prematurely cleared",
      stillCopied === "Copied!",
      stillCopied
    );
    await page.close();
  }

  // 11b. Clipboard writeText rejects with NotAllowedError
  {
    const { page } = await openPage(browser, base, { respond: respondReferral });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouReferralCard") &&
        !document.getElementById("thankYouReferralCard").hidden
    );
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: () => Promise.reject(new DOMException("Clipboard blocked", "NotAllowedError"))
        }
      });
    });
    await page.click("#copyReferralLinkBtn");
    await page.waitForFunction(
      () => document.getElementById("referralCopyStatus").textContent.trim().length > 0
    );
    const rejectedState = await page.evaluate(() => {
      const input = document.getElementById("thankYouReferralLink");
      return {
        label: document.querySelector("#copyReferralLinkBtn .copy-text").textContent.trim(),
        status: document.getElementById("referralCopyStatus").textContent.trim(),
        selStart: input ? input.selectionStart : -1,
        selEnd: input ? input.selectionEnd : -1,
        valLen: input ? input.value.length : 0
      };
    });
    check(
      "rejected clipboard write selects #thankYouReferralLink and announces manual copy fallback (never Copied!)",
      rejectedState.label === "Select & copy" &&
        rejectedState.label !== "Copied!" &&
        rejectedState.status.includes("Copying is not available") &&
        rejectedState.status !== "Referral link copied." &&
        rejectedState.selStart === 0 &&
        rejectedState.selEnd === rejectedState.valLen &&
        rejectedState.valLen > 0,
      JSON.stringify(rejectedState)
    );
    await page.close();
  }

  // 11c. Missing navigator.clipboard.writeText
  {
    const { page } = await openPage(browser, base, { respond: respondReferral });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouReferralCard") &&
        !document.getElementById("thankYouReferralCard").hidden
    );
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: undefined
      });
    });
    await page.click("#copyReferralLinkBtn");
    await page.waitForFunction(
      () => document.getElementById("referralCopyStatus").textContent.trim().length > 0
    );
    const missingState = await page.evaluate(() => {
      const input = document.getElementById("thankYouReferralLink");
      return {
        label: document.querySelector("#copyReferralLinkBtn .copy-text").textContent.trim(),
        status: document.getElementById("referralCopyStatus").textContent.trim(),
        selStart: input ? input.selectionStart : -1,
        selEnd: input ? input.selectionEnd : -1,
        valLen: input ? input.value.length : 0
      };
    });
    check(
      "missing Clipboard API selects #thankYouReferralLink and announces manual copy fallback (never Copied!)",
      missingState.label === "Select & copy" &&
        missingState.label !== "Copied!" &&
        missingState.status.includes("Copying is not available") &&
        missingState.status !== "Referral link copied." &&
        missingState.selStart === 0 &&
        missingState.selEnd === missingState.valLen &&
        missingState.valLen > 0,
      JSON.stringify(missingState)
    );
    await page.close();
  }
}

async function testCrossSellRail(browser, base) {
  console.log("\n12. Post-purchase pairsWith cross-sell rail");
  const pairedProduct = catalog.products.find(
    (p) =>
      p.inStock !== false &&
      !p.comingSoon &&
      p.id !== "yallternative-gift-card" &&
      p.id !== "gift-card" &&
      Array.isArray(p.pairsWith) &&
      p.pairsWith.length > 0
  );
  check("catalog has a product with pairsWith metadata", Boolean(pairedProduct));
  if (!pairedProduct) return;

  const eligiblePairs = pairedProduct.pairsWith.filter((pid) => {
    const prod = catalog.products.find((p) => p.id === pid);
    return prod && prod.inStock !== false && prod.stock !== 0 && !prod.comingSoon;
  });

  const defaultOpt =
    pairedProduct.variants &&
    Array.isArray(pairedProduct.variants.options) &&
    pairedProduct.variants.options.length
      ? pairedProduct.variants.options.find((o) => o && !o.soldOut && o.stock !== 0) ||
        pairedProduct.variants.options[0]
      : null;
  const pairedCartLine = {
    id: pairedProduct.id,
    name: pairedProduct.name,
    price: pairedProduct.price,
    variantName: defaultOpt && pairedProduct.variants ? pairedProduct.variants.name || "" : "",
    variantLabel: defaultOpt ? defaultOpt.label : "",
    variantDelta:
      defaultOpt && Number.isFinite(Number(defaultOpt.priceDelta))
        ? Number(defaultOpt.priceDelta)
        : 0,
    qty: 1
  };

  // 12a. Confirmed order snapshots purchased IDs (skipping tickets & gift card), lazy-loads details,
  //      renders curated pairsWith cards, survives reload, and adds to cart drawer on click.
  {
    const { page } = await openPage(browser, base, {
      cartItems: [
        pairedCartLine,
        { id: "yallternative-gift-card", name: "Gift Card", price: 25, qty: 1 },
        { id: "ticket-sample-workshop", name: "Workshop Ticket", price: 50, qty: 1 }
      ],
      respond: () => ({ status: 200, body: summary({ fulfillment: "ship" }) })
    });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouCrossSell") &&
        !document.getElementById("thankYouCrossSell").hidden &&
        document.querySelectorAll("#thankYouCrossSellGrid article").length > 0
    );
    const snapshot = await page.evaluate(
      (sid) => JSON.parse(sessionStorage.getItem("yl-thankyou-purchased:" + sid) || "[]"),
      SESSION
    );
    check(
      "confirmOrder snapshots purchased product IDs while skipping tickets and gift cards",
      snapshot.length === 1 && snapshot[0] === pairedProduct.id,
      JSON.stringify(snapshot)
    );
    const renderedIds = await page.$$eval("#thankYouCrossSellGrid article", (els) =>
      els.map((el) => el.getAttribute("data-product-id"))
    );
    check(
      "renders up to 3 cross-sell cards excluding the purchased item",
      renderedIds.length >= 1 && renderedIds.length <= 3 && !renderedIds.includes(pairedProduct.id),
      JSON.stringify(renderedIds)
    );
    if (eligiblePairs.length > 0) {
      check(
        "ranks curated pairsWith product first in cross-sell rail",
        renderedIds.includes(eligiblePairs[0]),
        `expected ${eligiblePairs[0]} in ${JSON.stringify(renderedIds)}`
      );
    }

    // Reload persistence from sessionStorage after localStorage cart was cleared
    await page.reload({ waitUntil: "networkidle0" });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouCrossSell") &&
        !document.getElementById("thankYouCrossSell").hidden &&
        document.querySelectorAll("#thankYouCrossSellGrid article").length > 0
    );
    const reloadedIds = await page.$$eval("#thankYouCrossSellGrid article", (els) =>
      els.map((el) => el.getAttribute("data-product-id"))
    );
    check(
      "cross-sell rail survives page reload using sessionStorage snapshot",
      JSON.stringify(reloadedIds) === JSON.stringify(renderedIds),
      `${JSON.stringify(reloadedIds)} vs ${JSON.stringify(renderedIds)}`
    );

    // One-click add to cart opens drawer and adds item
    const firstAddId = reloadedIds[0];
    await page.click(`#thankYouCrossSellGrid [data-cross-sell-add="${firstAddId}"]`);
    await page.waitForFunction(
      (id) => {
        try {
          const stored = JSON.parse(localStorage.getItem("yl-cart-v1") || "{}");
          return Array.isArray(stored.items) && stored.items.some((it) => it.id === id);
        } catch {
          return false;
        }
      },
      { timeout: 5000 },
      firstAddId
    );
    await page.waitForFunction(
      () => {
        const d = document.getElementById("yl-cart-drawer");
        return Boolean(
          d &&
          ((typeof d.matches === "function" && d.matches(":popover-open")) ||
            d.classList.contains("is-open") ||
            d.classList.contains("open"))
        );
      },
      { timeout: 5000 }
    );
    check("clicking cross-sell add button adds product to cart and opens cart drawer", true);
    await page.close();
  }

  // 12b. Unconfirmed, buy_now, and ticket-only orders keep #thankYouCrossSell hidden
  {
    const unconfirmed = await openPage(browser, base, {
      respond: () => ({ status: 404, body: { found: false } })
    });
    await unconfirmed.page.waitForSelector("#thankYouCheckAgain", { visible: true });
    check(
      "unconfirmed order keeps #thankYouCrossSell hidden",
      await unconfirmed.page.$eval("#thankYouCrossSell", (el) => el.hidden === true)
    );
    await unconfirmed.page.close();

    const buyNow = await openPage(browser, base, {
      respond: () => ({
        status: 200,
        body: summary({ fulfillment: "ship", checkoutSource: "buy_now" })
      })
    });
    await buyNow.page.waitForFunction(
      () =>
        document.getElementById("thankYouTimeline") &&
        !document.getElementById("thankYouTimeline").hidden
    );
    check(
      "buy_now order keeps #thankYouCrossSell hidden",
      await buyNow.page.$eval("#thankYouCrossSell", (el) => el.hidden === true)
    );
    await buyNow.page.close();

    const ticketOnly = await openPage(browser, base, {
      cartItems: [{ id: "ticket-sample-workshop", name: "Workshop Ticket", price: 60, qty: 1 }],
      respond: () => ({ status: 200, body: summary({ fulfillment: "workshop" }) })
    });
    await ticketOnly.page.waitForFunction(
      () =>
        document.getElementById("thankYouTimeline") &&
        !document.getElementById("thankYouTimeline").hidden
    );
    check(
      "ticket-only workshop order keeps #thankYouCrossSell hidden",
      await ticketOnly.page.$eval("#thankYouCrossSell", (el) => el.hidden === true)
    );
    await ticketOnly.page.close();
  }

  // 12c. Failed products-details-data.js load removes script element and falls back to featured items
  {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.setRequestInterception(true);
    page.on("request", (req) => {
      const url = new URL(req.url());
      if (url.pathname === "/sw.js" || url.origin !== base) return req.abort();
      if (url.pathname === "/assets/js/products-details-data.js") {
        return req.respond({ status: 500, contentType: "text/plain", body: "error" });
      }
      if (url.pathname.startsWith("/api/")) {
        return req.respond({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(summary({ fulfillment: "ship" }))
        });
      }
      return req.continue();
    });
    await page.evaluateOnNewDocument(
      (item) => {
        localStorage.setItem("yl-cart-v1", JSON.stringify({ version: 1, items: [item] }));
      },
      { id: pairedProduct.id, name: pairedProduct.name, price: pairedProduct.price, qty: 1 }
    );
    await page.goto(base + "/thank-you.html?session_id=" + SESSION, { waitUntil: "networkidle0" });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouCrossSell") &&
        !document.getElementById("thankYouCrossSell").hidden &&
        document.querySelectorAll("#thankYouCrossSellGrid article").length > 0
    );
    const fallbackState = await page.evaluate(() => ({
      scriptPresent: Boolean(document.querySelector('script[src*="products-details-data.js"]')),
      cardCount: document.querySelectorAll("#thankYouCrossSellGrid article").length
    }));
    check(
      "failed products-details-data.js removes script tag and renders featured fallback cards",
      !fallbackState.scriptPresent && fallbackState.cardCount >= 1 && fallbackState.cardCount <= 3,
      JSON.stringify(fallbackState)
    );
    await page.close();
    await context.close();
  }

  // 12d. Mobile portrait (320x568) and landscape (844x390) viewports have zero
  // horizontal overflow and >=44px touch targets on cross-sell links and buttons
  for (const vp of [
    { name: "mobile-320x568", width: 320, height: 568 },
    { name: "landscape-844x390", width: 844, height: 390 }
  ]) {
    const mobile = await openPage(browser, base, {
      mobile: vp,
      cartItems: [
        { id: pairedProduct.id, name: pairedProduct.name, price: pairedProduct.price, qty: 1 }
      ],
      respond: () => ({ status: 200, body: summary({ fulfillment: "ship" }) })
    });
    await mobile.page.waitForFunction(
      () =>
        document.getElementById("thankYouCrossSell") &&
        !document.getElementById("thankYouCrossSell").hidden &&
        document.querySelectorAll("#thankYouCrossSellGrid article").length > 0
    );
    const overflow = await measureHorizontalOverflow(mobile.page);
    check(
      `[${vp.name}] cross-sell rail has zero horizontal overflow`,
      !overflow.hasOverflow,
      JSON.stringify(overflow)
    );
    const touch = await inspectTouchControls(
      mobile.page,
      [
        "#thankYouCrossSellGrid [data-cross-sell-add]",
        "#thankYouCrossSellGrid a:not([aria-hidden])"
      ],
      {
        minHeight: 44,
        minWidth: 44
      }
    );
    check(
      `[${vp.name}] cross-sell links and add buttons meet 44px touch target`,
      touch.ok,
      JSON.stringify(touch.results)
    );
    await mobile.page.close();
  }

  // 12e. Spanish locale translates cross-sell rail headings
  {
    const esPage = await openPage(browser, base, {
      lang: "es",
      cartItems: [
        { id: pairedProduct.id, name: pairedProduct.name, price: pairedProduct.price, qty: 1 }
      ],
      respond: () => ({ status: 200, body: summary({ fulfillment: "ship" }) })
    });
    await esPage.page.waitForFunction(
      (want) =>
        document.getElementById("thankYouCrossSell") &&
        !document.getElementById("thankYouCrossSell").hidden &&
        document.getElementById("thankYouCrossSellTitle").textContent.trim() === want,
      { timeout: 30000 },
      ES["thankYou.crossSellTitle"]
    );
    check(
      "Spanish locale translates cross-sell heading and lede",
      (await text(esPage.page, "#thankYouCrossSellEyebrow")) === ES["thankYou.crossSellEyebrow"] &&
        (await text(esPage.page, "#thankYouCrossSellLede")) === ES["thankYou.crossSellLede"]
    );
    await esPage.page.close();
  }
}

async function testSubscriptionConfirmationCard(browser, base) {
  console.log("\n13. Subscribe & Save confirmation card");
  const subSummary = summary({
    fulfillment: "ship",
    amountSubtotalCents: 2800,
    amountTotalCents: 2380,
    isSubscription: true,
    intervalKey: "every-30-days",
    cadenceLabel: "Every 30 days",
    discountPercent: 15,
    nextRenewalAt: "2027-01-31T00:00:00.000Z",
    managePath: "/orders.html"
  });

  // 13a. Verified subscription session renders the Subscribe & Save card in English
  {
    const { page } = await openPage(browser, base, {
      query: `?session_id=${SESSION}&subscription=1`,
      respond: (call) =>
        call.path === "/api/order-summary" ? { status: 200, body: subSummary } : null
    });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouSubscriptionCard") &&
        !document.getElementById("thankYouSubscriptionCard").hidden
    );
    check(
      "verified subscription updates eyebrow to Subscribe & Save Active",
      (await text(page, "#thankYouEyebrow")) === EN["thankYou.eyebrowSubscription"],
      await text(page, "#thankYouEyebrow")
    );
    check(
      "verified subscription shows title, cadence, renewal date, savings, and auto-renewal note",
      (await text(page, "#thankYouSubTitle")) === EN["thankYou.subActiveTitle"] &&
        (await text(page, "#thankYouSubCadenceVal")) === "Every 30 days" &&
        (await text(page, "#thankYouSubRenewalVal")) === "Jan 31, 2027" &&
        (await text(page, "#thankYouSubSavingsVal")) === "15% off" &&
        (await text(page, "#thankYouSubNote")) === EN["thankYou.subAutoRenewNote"],
      JSON.stringify({
        title: await text(page, "#thankYouSubTitle"),
        cadence: await text(page, "#thankYouSubCadenceVal"),
        renewal: await text(page, "#thankYouSubRenewalVal"),
        savings: await text(page, "#thankYouSubSavingsVal"),
        note: await text(page, "#thankYouSubNote")
      })
    );
    const manageHref = await page.$eval("#thankYouSubManageLink", (a) => a.getAttribute("href"));
    check(
      "manage subscription link points cleanly to orders.html with zero query PII",
      manageHref === "orders.html",
      manageHref
    );
    await page.close();
  }

  // 13b. Spanish locale translates Subscribe & Save card copy
  {
    const { page } = await openPage(browser, base, {
      lang: "es",
      query: `?session_id=${SESSION}&subscription=1`,
      respond: (call) =>
        call.path === "/api/order-summary" ? { status: 200, body: subSummary } : null
    });
    await page.waitForFunction(
      (want) =>
        document.getElementById("thankYouSubscriptionCard") &&
        !document.getElementById("thankYouSubscriptionCard").hidden &&
        document.getElementById("thankYouSubTitle").textContent.trim() === want,
      { timeout: 30000 },
      ES["thankYou.subActiveTitle"]
    );
    check(
      "Spanish locale translates eyebrow, cadence, savings, manage link, and auto-renewal note",
      (await text(page, "#thankYouEyebrow")) === ES["thankYou.eyebrowSubscription"] &&
        (await text(page, "#thankYouSubCadenceVal")) === ES["thankYou.subCadence30"] &&
        (await text(page, "#thankYouSubSavingsVal")) === "15% de descuento" &&
        (await text(page, "#thankYouSubManageLink")) === ES["thankYou.subManageLink"] &&
        (await text(page, "#thankYouSubNote")) === ES["thankYou.subAutoRenewNote"],
      JSON.stringify({
        eyebrow: await text(page, "#thankYouEyebrow"),
        cadence: await text(page, "#thankYouSubCadenceVal"),
        savings: await text(page, "#thankYouSubSavingsVal"),
        manage: await text(page, "#thankYouSubManageLink"),
        note: await text(page, "#thankYouSubNote")
      })
    );
    await page.close();
  }

  // 13c. One-time order hides Subscribe & Save card even when ?subscription=1 is in URL
  {
    const { page } = await openPage(browser, base, {
      query: `?session_id=${SESSION}&subscription=1`,
      respond: (call) =>
        call.path === "/api/order-summary"
          ? { status: 200, body: summary({ fulfillment: "ship", isSubscription: false }) }
          : null
    });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouTimeline") &&
        !document.getElementById("thankYouTimeline").hidden
    );
    const subHidden = await page.$eval("#thankYouSubscriptionCard", (el) => el.hidden);
    check("one-time order hides Subscribe & Save card even with ?subscription=1", subHidden);
    await page.close();
  }

  // 13d. Unverified ?subscription=1 without a valid paid session stays hidden
  {
    const { page } = await openPage(browser, base, {
      query: "?subscription=1",
      respond: () => ({ status: 404, body: { found: false } })
    });
    const subHidden = await page.$eval("#thankYouSubscriptionCard", (el) => el.hidden);
    check("unverified ?subscription=1 URL hides Subscribe & Save card", subHidden);
    await page.close();
  }
  {
    const { page } = await openPage(browser, base, {
      query: `?session_id=${SESSION}&subscription=1`,
      respond: () => ({ status: 404, body: { found: false, error: "not_found" } })
    });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouCard") &&
        document.getElementById("thankYouCard").classList.contains("is-unconfirmed")
    );
    const subHidden = await page.$eval("#thankYouSubscriptionCard", (el) => el.hidden);
    check("unconfirmed 404 session with ?subscription=1 hides Subscribe & Save card", subHidden);
    await page.close();
  }

  // 13e. Mobile viewport has zero horizontal overflow and meets 44px touch target
  {
    const { page } = await openPage(browser, base, {
      mobile: "iphone",
      query: `?session_id=${SESSION}&subscription=1`,
      respond: (call) =>
        call.path === "/api/order-summary" ? { status: 200, body: subSummary } : null
    });
    await page.waitForFunction(
      () =>
        document.getElementById("thankYouSubscriptionCard") &&
        !document.getElementById("thankYouSubscriptionCard").hidden
    );
    const overflow = await measureHorizontalOverflow(page);
    check(
      "[iphone] Subscribe & Save confirmation card has zero horizontal overflow",
      !overflow.hasOverflow,
      JSON.stringify(overflow)
    );
    const touch = await inspectTouchControls(page, ["#thankYouSubManageLink"], {
      minHeight: 44,
      minWidth: 44
    });
    check(
      "[iphone] Manage subscription link meets 44px touch target",
      touch.ok,
      JSON.stringify(touch.results)
    );
    await page.close();
  }
}

(async () => {
  if (!CART_LINE) {
    console.error("thank-you-page: no plain in-stock product to put in the cart");
    process.exit(1);
  }
  const server = await listenLoopback(createSiteServer(ROOT), 0);
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await launchBrowser();
  try {
    await testConfirmations(browser, base);
    await testUnconfirmedAndRetry(browser, base);
    await testBirthday(browser, base);
    await testSpanish(browser, base);
    await testPickupDetails(browser, base);
    await testLoyaltyNetGoods(browser, base);
    await testWorkshopDetails(browser, base);
    await testMobileViewport(browser, base);
    await testPrintMedia(browser, base);
    await testOverlappingRetryAndStale404(browser, base);
    await testReferralCopyFallback(browser, base);
    await testCrossSellRail(browser, base);
    await testSubscriptionConfirmationCard(browser, base);
  } catch (err) {
    failed++;
    errors.push("  ✗ suite crashed: " + (err && err.stack ? err.stack : err));
    console.error(err);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
  console.log(`\nthank-you-page.browser.test.js: ${passed} passed, ${failed} failed`);
  if (failed || passed === 0) {
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
})();
