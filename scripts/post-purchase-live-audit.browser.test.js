/**
 * @fileoverview What the live audit of 2026-12-11 found after the money has
 * moved, each one pinned on the real page:
 *
 *   1. thank-you.html: an answer that never arrives stops being waited for;
 *      the date is the order's, not today's; a digital order is not asked
 *      for a photo of its jar.
 *   2. A cleared cart forgets the last order's pick-up choice.
 *   3. A market that has closed for the day is over: not "upcoming", and not
 *      a place to collect an order.
 *   4. safety.html does not file a reaction date that cannot be right.
 *   5. Spanish: the order history and the order status answer are in Spanish.
 *
 * Run: node scripts/post-purchase-live-audit.browser.test.js
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { createStaticServer, listenLoopback } = require("./serve.js");
const {
  applyPuppeteerMobileViewport,
  measureHorizontalOverflow,
  inspectTouchControls
} = require("./lib/mobile-viewport.js");

const ROOT = path.resolve(__dirname, "..");
const SESSION = "cs_test_a1B2c3D4e5F6g7H8i9J0";
const ES = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/es.json"), "utf8")
).phrases;

let passed = 0;
let failed = 0;
function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${desc}${extra ? " — " + extra : ""}`);
  }
}

/** `respond` answers /api/*; returning null leaves that request hanging. */
async function open(browser, url, { respond, lang, before, mobile } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  if (mobile) {
    await applyPuppeteerMobileViewport(page, mobile === true ? "iphone" : mobile);
  } else {
    await page.setViewport({ width: 1280, height: 900 });
  }
  const base = new URL(url).origin;
  const calls = [];
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const target = new URL(req.url());
    if (target.origin !== base || target.pathname === "/sw.js") return req.abort();
    if (!target.pathname.startsWith("/api/")) return req.continue();
    calls.push({ path: target.pathname, body: req.postData() || "" });
    const answer = respond ? respond(target.pathname) : { status: 503, body: {} };
    if (!answer) return undefined;
    return req.respond({
      status: answer.status,
      contentType: "application/json",
      body: JSON.stringify(answer.body)
    });
  });
  await page.evaluateOnNewDocument((l) => {
    if (l) localStorage.setItem("yl-lang", l);
  }, lang || "");
  if (before) await page.evaluateOnNewDocument(before);
  await page.goto(url, { waitUntil: "load" });
  return { page, calls, close: () => context.close() };
}

const summary = (extra) => ({
  status: 200,
  body: Object.assign(
    {
      found: true,
      status: "complete",
      paymentStatus: "paid",
      amountTotalCents: 4200,
      currency: "usd"
    },
    extra
  )
});

async function testThankYou(browser, base) {
  console.log("\n1. The confirmation page");
  const url = base + "/thank-you.html?session_id=" + SESSION;

  const hung = await open(browser, url, {
    respond: () => null,
    /* The real wait is ten seconds; this only shortens it. */
    before: () => {
      const real = AbortSignal.timeout.bind(AbortSignal);
      window.__asked = [];
      AbortSignal.timeout = (ms) => {
        window.__asked.push(ms);
        return real(200);
      };
    }
  });
  const offered = await hung.page
    .waitForSelector("#thankYouCheckAgain", { visible: true, timeout: 25000 })
    .then(() => true)
    .catch(() => false);
  check("a service that never answers ends in Check again, not a wait for ever", offered);
  const asked = await hung.page.evaluate(() => window.__asked);
  check(
    "...after ten seconds a try, and fewer tries than a quick failure gets",
    asked.length >= 1 && asked.length <= 2 && asked.every((ms) => ms === 10000),
    JSON.stringify(asked)
  );
  await hung.close();

  const placed = Date.UTC(2026, 0, 5, 17) / 1000;
  const dated = await open(browser, url, {
    respond: () => summary({ fulfillment: "ship", createdAt: placed })
  });
  await dated.page.waitForSelector("#thankYouTimeline", { visible: true });
  const date = await dated.page.$eval("#thankYouDate", (el) => el.textContent);
  check("the date shown is the day the order was placed", /Jan.* 5, 2026/.test(date), date);
  await dated.close();

  for (const [kind, wanted] of [
    ["ship", true],
    ["digital", false]
  ]) {
    const shown = await open(browser, url, { respond: () => summary({ fulfillment: kind }) });
    await shown.page.waitForSelector("#thankYouTimeline", { visible: true });
    const visible = await shown.page.evaluate(() => {
      const links = Array.from(document.querySelectorAll('main a[href*="reviews"]'));
      return { count: links.length, seen: links.some((a) => a.getClientRects().length > 0) };
    });
    check(
      `a ${kind} order is ${wanted ? "" : "not "}asked to review what arrived`,
      visible.count > 0 && visible.seen === wanted,
      JSON.stringify(visible)
    );
    await shown.close();
  }
}

async function testPickupAndMarkets(browser, base) {
  console.log("\n2 & 3. Pick-up and closed markets");
  const { page, close } = await open(browser, base + "/shop.html");
  await page.evaluate(() => {
    localStorage.setItem("yl_cart_is_pickup", "true");
    localStorage.setItem("yl_cart_pickup_market", "some-market");
  });
  await page.reload({ waitUntil: "load" });
  const choice = () => page.evaluate(() => localStorage.getItem("yl_cart_is_pickup") === "true");
  const before = await choice();
  await page.evaluate(() => window.YLCart.clear());
  const after = await choice();
  await page.reload({ waitUntil: "load" });
  check(
    "a cleared cart forgets it, here and after a reload",
    before === true && after === false && (await choice()) === false,
    JSON.stringify([before, after])
  );

  const over = await page.evaluate(() => {
    const day = (offset) =>
      new Date(Date.now() + offset * 86400000).toLocaleDateString("en-CA", {
        timeZone: "America/New_York"
      });
    const at = (offset, hours) => ({ date: day(offset), dateLabel: "Some day, " + hours });
    return {
      yesterday: window.YL_EVENT_OVER(at(-1, "10am–4pm")),
      tomorrow: window.YL_EVENT_OVER(at(1, "10am–4pm")),
      noClosingTime: window.YL_EVENT_OVER(at(0, "10am")),
      twoDays: window.YL_EVENT_OVER(Object.assign(at(-1, "10am–4pm"), { endDate: day(1) }))
    };
  });
  check("a market past its closing time is over", over.yesterday === true);
  check("one still to come is not", over.tomorrow === false);
  check("one with no closing time counts for its whole day", over.noClosingTime === false);
  check("a two-day market is not over after day one", over.twoDays === false);
  await close();
}

async function testSafetyDates(browser, base) {
  console.log("\n4. The safety report's dates");
  const { page, calls, close } = await open(browser, base + "/safety.html", {
    respond: () => ({ status: 200, body: { ok: true, reference: "AE-TEST", emailed: true } })
  });
  const attempt = async (first, reaction) => {
    await page.evaluate(
      (a, b) => {
        for (const [id, value] of [
          ["safety-first-use", a],
          ["safety-reaction-date", b]
        ]) {
          const el = document.getElementById(id);
          el.value = value;
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
        document.getElementById("safetyForm").requestSubmit();
      },
      first,
      reaction
    );
    return page.evaluate(() =>
      ["safety-first-use", "safety-reaction-date"].map((id) => {
        const error = document.getElementById(id + "-error");
        return !error.hidden && error.textContent.trim().length > 0;
      })
    );
  };
  const same = (got, want) => JSON.stringify(got) === JSON.stringify(want);
  let got = await attempt("2099-01-01", "");
  check("a first use in the future is questioned", same(got, [true, false]), String(got));
  got = await attempt("2026-03-10", "2026-03-01");
  check("a reaction before the first use is questioned", same(got, [false, true]), String(got));
  got = await attempt("2026-03-01", "2026-03-10");
  check("dates in order are not", same(got, [false, false]), String(got));
  got = await attempt("", "");
  check("and neither date is required", same(got, [false, false]), String(got));
  check("nothing was sent while the form was incomplete", calls.length === 0);
  await close();
}

async function testSpanish(browser, base) {
  console.log("\n5. Spanish");
  const orders = await open(browser, base + "/orders.html?token=v1.payload.signature", {
    lang: "es",
    respond: () => ({
      status: 200,
      body: {
        orders: [
          {
            sessionId: "cs_test_newest",
            /* Noon UTC: the same day on a US laptop and a UTC runner. */
            placedAt: Date.UTC(2025, 8, 9, 12) / 1000,
            amountTotalCents: 6250,
            currency: "usd",
            status: "delivered",
            items: [{ name: "Sleep Salve", quantity: 1, kind: "product", reorderable: false }]
          }
        ]
      }
    })
  });
  const wanted = [
    ES["orders.heading"].replace("{count}", "1"),
    ES["orders.delivered"],
    ES["orders.total"].replace("{total}", "$62.50"),
    ES["orders.printReceipt"],
    ES["orders.placedOn"].replace("{date}", "9 de septiembre de 2025")
  ];
  const inSpanish = await orders.page
    .waitForFunction(
      (want) => want.every((w) => document.querySelector("main").textContent.includes(w)),
      { timeout: 15000 },
      wanted
    )
    .then(() => true)
    .catch(() => false);
  check(
    "an opened order history is in Spanish",
    inSpanish,
    await orders.page.evaluate(() => {
      const heading = document.querySelector(".orders-list-heading");
      return heading ? heading.parentNode.textContent : "no list";
    })
  );
  await orders.close();

  const english = await open(browser, base + "/orders.html?token=v1.payload.signature", {
    respond: () => ({
      status: 200,
      body: {
        orders: [{ sessionId: "cs_test_one", placedAt: 1757400000, items: [], status: "shipped" }]
      }
    })
  });
  await english.page.waitForSelector(".orders-list-heading");
  const heading = await english.page.$eval(".orders-list-heading", (el) => el.textContent);
  check('...and one order still reads "Your order" in English', heading === "Your order", heading);
  await english.close();

  const status = await open(browser, base + "/orders.html", {
    lang: "es",
    respond: () => ({
      status: 200,
      body: {
        found: true,
        status: "complete",
        paymentStatus: "paid",
        amountTotalCents: 4200,
        currency: "usd",
        placedAt: Date.UTC(2026, 0, 5, 17) / 1000,
        delivery: "ship",
        fulfillment: { status: "processing" },
        items: [{ name: "Sleep Salve", quantity: 1 }],
        shipping: { city: "Landrum", state: "SC" }
      }
    })
  });
  const rendered = await status.page.evaluate(async (ref) => {
    const details = document.getElementById("ordersReceiptLookup");
    if (details) details.open = true;
    const form = document.getElementById("orderStatusPageForm");
    if (!form) return "no form";
    const email = document.getElementById("orderEmailInput");
    const reference = document.getElementById("orderQueryInput");
    if (!email || !reference) return "no reference field";
    email.value = "shopper@example.com";
    reference.value = ref;
    form.requestSubmit();
    return "sent";
  }, SESSION);
  check("the lookup form was filled in and sent", rendered === "sent", rendered);
  const spanish = await status.page
    .waitForFunction(
      (want) => {
        const card = document.querySelector(".order-status-result");
        return card && want.every((w) => card.textContent.includes(w));
      },
      { timeout: 15000 },
      [
        ES["orders.processing"],
        ES["status.packedNext"],
        ES["tpl.orderTotal"].replace("{total}", "$42"),
        ES["tpl.shippingTo"].replace("{place}", "Landrum, SC")
      ]
    )
    .then(() => true)
    .catch(() => false);
  check(
    "the answer is Spanish from heading to delivery line",
    spanish,
    await status.page.evaluate(
      () => (document.querySelector(".order-status-result") || {}).textContent || "no card"
    )
  );
  await status.close();
}

async function testMobileViewports(browser, base) {
  console.log("\n6. Mobile viewports (390x844 & 375x667) post-purchase, safety & Spanish orders");
  const presets = [
    { key: "iphone", label: "390x844" },
    { key: "se", label: "375x667" }
  ];

  for (const preset of presets) {
    // 6a. thank-you.html timeout recovery & digital-vs-ship review gating
    const url = base + "/thank-you.html?session_id=" + SESSION;
    const hung = await open(browser, url, {
      mobile: preset.key,
      respond: () => null,
      before: () => {
        const real = AbortSignal.timeout.bind(AbortSignal);
        AbortSignal.timeout = () => real(200);
      }
    });
    const offered = await hung.page
      .waitForSelector("#thankYouCheckAgain", { visible: true, timeout: 25000 })
      .then(() => true)
      .catch(() => false);
    const hungOverflow = await measureHorizontalOverflow(hung.page);
    const hungTouch = await inspectTouchControls(hung.page, ["#thankYouCheckAgain"], {
      minHeight: 36,
      minWidth: 44
    });
    check(
      `[mobile ${preset.label}] thank-you.html timeout recovery shows Check again with zero overflow and valid touch target`,
      offered && !hungOverflow.hasOverflow && hungTouch.ok,
      JSON.stringify({ offered, hungOverflow, hungTouch })
    );
    await hung.close();

    for (const [kind, wanted] of [
      ["ship", true],
      ["digital", false]
    ]) {
      const shown = await open(browser, url, {
        mobile: preset.key,
        respond: () => summary({ fulfillment: kind })
      });
      await shown.page.waitForSelector("#thankYouTimeline", { visible: true });
      const visible = await shown.page.evaluate(() => {
        const links = Array.from(document.querySelectorAll('main a[href*="reviews"]'));
        return { count: links.length, seen: links.some((a) => a.getClientRects().length > 0) };
      });
      const tyOverflow = await measureHorizontalOverflow(shown.page);
      check(
        `[mobile ${preset.label}] thank-you.html ${kind} review gating (${wanted ? "shown" : "hidden"}) with zero overflow`,
        visible.count > 0 && visible.seen === wanted && !tyOverflow.hasOverflow,
        JSON.stringify({ visible, tyOverflow })
      );
      await shown.close();
    }

    // 6b. safety.html reaction date validation on mobile
    const safety = await open(browser, base + "/safety.html", {
      mobile: preset.key,
      respond: () => ({ status: 200, body: { ok: true, reference: "AE-MOB", emailed: true } })
    });
    const safetyOverflow = await measureHorizontalOverflow(safety.page);
    const safetyTouch = await inspectTouchControls(
      safety.page,
      ["#safety-first-use", "#safety-reaction-date"],
      { minHeight: 36, minWidth: 44 }
    );
    const safetyAttempt = async (first, reaction) => {
      await safety.page.evaluate(
        (a, b) => {
          for (const [id, value] of [
            ["safety-first-use", a],
            ["safety-reaction-date", b]
          ]) {
            const el = document.getElementById(id);
            el.value = value;
            el.dispatchEvent(new Event("input", { bubbles: true }));
          }
          document.getElementById("safetyForm").requestSubmit();
        },
        first,
        reaction
      );
      return safety.page.evaluate(() =>
        ["safety-first-use", "safety-reaction-date"].map((id) => {
          const error = document.getElementById(id + "-error");
          return !error.hidden && error.textContent.trim().length > 0;
        })
      );
    };
    const badOrder = await safetyAttempt("2026-03-10", "2026-03-01");
    check(
      `[mobile ${preset.label}] safety.html flags reaction before first use with zero overflow and valid touch targets`,
      JSON.stringify(badOrder) === "[false,true]" &&
        safety.calls.length === 0 &&
        !safetyOverflow.hasOverflow &&
        safetyTouch.ok,
      JSON.stringify({ badOrder, calls: safety.calls.length, safetyOverflow, safetyTouch })
    );
    await safety.close();

    // 6c. Spanish orders.html status card on mobile
    const status = await open(browser, base + "/orders.html", {
      mobile: preset.key,
      lang: "es",
      respond: () => ({
        status: 200,
        body: {
          found: true,
          status: "complete",
          paymentStatus: "paid",
          amountTotalCents: 4200,
          currency: "usd",
          placedAt: Date.UTC(2026, 0, 5, 17) / 1000,
          delivery: "ship",
          fulfillment: { status: "processing" },
          items: [{ name: "Sleep Salve", quantity: 1 }],
          shipping: { city: "Landrum", state: "SC" }
        }
      })
    });
    await status.page.evaluate((ref) => {
      const details = document.getElementById("ordersReceiptLookup");
      if (details) details.open = true;
      document.getElementById("orderEmailInput").value = "shopper@example.com";
      document.getElementById("orderQueryInput").value = ref;
      document.getElementById("orderStatusPageForm").requestSubmit();
    }, SESSION);
    const spanishOk = await status.page
      .waitForFunction(
        (want) => {
          const card = document.querySelector(".order-status-result");
          return card && want.every((w) => card.textContent.includes(w));
        },
        { timeout: 15000 },
        [
          ES["orders.processing"],
          ES["tpl.orderTotal"].replace("{total}", "$42"),
          ES["tpl.shippingTo"].replace("{place}", "Landrum, SC")
        ]
      )
      .then(() => true)
      .catch(() => false);
    const ordersOverflow = await measureHorizontalOverflow(status.page);
    const ordersTouch = await inspectTouchControls(
      status.page,
      ["#orderQueryInput", "#orderEmailInput"],
      { minHeight: 36, minWidth: 44 }
    );
    check(
      `[mobile ${preset.label}] Spanish orders.html status card renders with zero overflow and valid touch targets`,
      spanishOk && !ordersOverflow.hasOverflow && ordersTouch.ok,
      JSON.stringify({ spanishOk, ordersOverflow, ordersTouch })
    );
    await status.close();
  }

  // 6d. Cleared-cart pickup reset at 390x844
  const pickup = await open(browser, base + "/shop.html", { mobile: "iphone" });
  await pickup.page.evaluate(() => {
    localStorage.setItem("yl_cart_is_pickup", "true");
    localStorage.setItem("yl_cart_pickup_market", "some-market");
  });
  await pickup.page.reload({ waitUntil: "load" });
  const before = await pickup.page.evaluate(
    () => localStorage.getItem("yl_cart_is_pickup") === "true"
  );
  await pickup.page.evaluate(() => window.YLCart.clear());
  const after = await pickup.page.evaluate(
    () => localStorage.getItem("yl_cart_is_pickup") === "true"
  );
  const pickupOverflow = await measureHorizontalOverflow(pickup.page);
  check(
    "[mobile 390x844] cleared cart resets pickup choice with zero overflow",
    before === true && after === false && !pickupOverflow.hasOverflow,
    JSON.stringify({ before, after, pickupOverflow })
  );
  await pickup.close();
}

(async () => {
  const server = createStaticServer(ROOT);
  await listenLoopback(server);
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await launchBrowser();
  try {
    await testThankYou(browser, base);
    await testPickupAndMarkets(browser, base);
    await testSafetyDates(browser, base);
    await testSpanish(browser, base);
    await testMobileViewports(browser, base);
  } catch (e) {
    failed++;
    console.error("  ✗ FAIL: the suite stopped early — " + (e && e.stack));
  } finally {
    await browser.close();
    server.close();
  }
  console.log(`\npost-purchase-live-audit: ${passed} passed, ${failed} failed`);
  process.exit(failed || !passed || process.exitCode ? 1 : 0);
})();
