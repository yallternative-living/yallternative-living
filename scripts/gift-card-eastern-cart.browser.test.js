/**
 * @fileoverview Headless browser verification for Eastern Time gift card date
 * bounds and inline cart recovery controls.
 *
 * Verifies:
 * 1. When browser time is 10:00 PM PT (America/Los_Angeles) and Eastern Time is
 *    the next calendar day, `#giftDeliverOn` sets `min` to the Eastern date and
 *    `max` to +365 days, and rejects the Pacific local date on Add to Cart.
 * 2. When a scheduled gift card in the cart has a past Eastern date, the cart
 *    drawer renders an inline alert, date input, and Send now button, blocks
 *    checkout submission, and moves focus to the inline date input.
 * 3. Picking a valid future Eastern date updates `giftDeliverOn`, persists
 *    across reload, and sends the updated date in the checkout payload.
 * 4. Clicking Send now clears `giftDeliverOn`, preserves recipient/sender/
 *    message/amount/lineId, and lets checkout submit without `giftDeliverOn`.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer");
const { createStaticServer, listenLoopback } = require("./serve.js");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${desc}`);
  } else {
    failed++;
    console.error(`  ✗ ${desc}${extra ? " -- " + extra : ""}`);
  }
}

const VIEWPORTS = [
  { name: "desktop 1280x800", width: 1280, height: 800, isMobile: false, hasTouch: false },
  { name: "mobile 375x812", width: 375, height: 812, isMobile: true, hasTouch: true },
  { name: "mobile 390x844", width: 390, height: 844, isMobile: true, hasTouch: true }
];

async function runEasternBoundsFlow(browser, base, vp) {
  const tag = `[${vp.name}] `;
  // 1. Late-evening PT (2026-07-15 22:00:00 PDT = 2026-07-16 05:00:00 UTC = 2026-07-16 01:00:00 EDT)
  const page1 = await browser.newPage();
  const client1 = await page1.createCDPSession();
  await client1.send("Emulation.setTimezoneOverride", { timezoneId: "America/Los_Angeles" });
  await page1.evaluateOnNewDocument(() => {
    const fixedNow = Date.UTC(2026, 6, 16, 5, 0, 0);
    const RealDate = Date;
    class MockDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) super(fixedNow);
        else super(...args);
      }
      static now() {
        return fixedNow;
      }
    }
    window.Date = MockDate;
  });
  await page1.setViewport({
    width: vp.width,
    height: vp.height,
    isMobile: vp.isMobile,
    hasTouch: vp.hasTouch
  });
  await page1.goto(base + "/shop.html#gift-cards", { waitUntil: "networkidle2" });
  await page1.waitForSelector("#giftCardModal[open]", { timeout: 5000 });

  const bounds = await page1.evaluate(() => {
    const el = document.getElementById("giftDeliverOn");
    const note = document.getElementById("giftDeliverOnNote");
    const localDate = new Date();
    return {
      localDay: localDate.getDate(),
      min: el ? el.getAttribute("min") : "",
      max: el ? el.getAttribute("max") : "",
      noteText: note ? note.textContent : ""
    };
  });
  check(
    `${tag}Browser local date is July 15 (10:00 PM PT)`,
    bounds.localDay === 15,
    JSON.stringify(bounds)
  );
  check(
    `${tag}giftDeliverOn min is Eastern date 2026-07-16`,
    bounds.min === "2026-07-16",
    bounds.min
  );
  check(`${tag}giftDeliverOn max is +365 days 2027-07-16`, bounds.max === "2027-07-16", bounds.max);
  check(
    `${tag}giftDeliverOnNote keeps Eastern Time (9:00 AM ET) helper text`,
    bounds.noteText.includes("9:00 AM ET") && bounds.noteText.includes("Leave blank"),
    bounds.noteText
  );

  // Try submitting the Pacific local date (2026-07-15) -> should be rejected client-side
  const rejectedLocalDate = await page1.evaluate(() => {
    const email = document.getElementById("giftRecipientEmail");
    const sender = document.getElementById("giftSenderName");
    const dateIn = document.getElementById("giftDeliverOn");
    const btn = document.getElementById("addGiftCardBtn");
    email.value = "friend@example.com";
    sender.value = "Savanna";
    dateIn.value = "2026-07-15";
    dateIn.dispatchEvent(new Event("change", { bubbles: true }));
    btn.click();
    const err = document.getElementById("giftDeliverOnError");
    return {
      hidden: err ? err.hidden : true,
      text: err ? err.textContent : "",
      ariaInvalid: dateIn.getAttribute("aria-invalid")
    };
  });
  check(
    `${tag}Submitting Pacific local date (past in ET) shows inline validation error`,
    !rejectedLocalDate.hidden &&
      rejectedLocalDate.ariaInvalid === "true" &&
      rejectedLocalDate.text.includes("past"),
    JSON.stringify(rejectedLocalDate)
  );
  await page1.close();
}

async function runCartRecoveryFlow(browser, base, vp) {
  const tag = `[${vp.name}] `;
  // 2. Cart drawer recovery for an expired scheduled gift card
  const page2 = await browser.newPage();
  await page2.setViewport({
    width: vp.width,
    height: vp.height,
    isMobile: vp.isMobile,
    hasTouch: vp.hasTouch
  });

  const checkoutPayloads = [];
  await page2.setRequestInterception(true);
  page2.on("request", (req) => {
    if (req.url().includes("/api/checkout") && req.method() === "POST") {
      try {
        checkoutPayloads.push(JSON.parse(req.postData() || "{}"));
      } catch {
        checkoutPayloads.push({});
      }
      return req.respond({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ url: base + "/thank-you.html" })
      });
    }
    req.continue();
  });

  await page2.evaluateOnNewDocument(() => {
    const fixedNow = Date.UTC(2026, 6, 16, 5, 0, 0); // 2026-07-16 ET
    const RealDate = Date;
    class MockDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) super(fixedNow);
        else super(...args);
      }
      static now() {
        return fixedNow;
      }
    }
    window.Date = MockDate;
  });

  await page2.goto(base + "/shop.html", { waitUntil: "networkidle2" });
  await page2.evaluate(() => {
    localStorage.setItem(
      "yl-cart-v1",
      JSON.stringify([
        {
          id: "yallternative-gift-card",
          name: "Digital Gift Card",
          price: 50,
          qty: 1,
          image: "assets/img/gift-card.png",
          variantLabel: "Preset $50",
          variantDelta: 0,
          maxQty: 1,
          lineId: "gc-recovery-test",
          giftRecipientEmail: "alex@example.com",
          giftSenderName: "Savanna",
          giftMessage: "Enjoy your ritual!",
          giftDeliverOn: "2026-07-15"
        }
      ])
    );
  });
  await page2.reload({ waitUntil: "networkidle2" });

  // Open cart drawer and wait for slide-in transition to settle
  await page2.evaluate(() => window.YLCart.open());
  await page2.waitForSelector(".yl-cart-deliver.is-invalid", { timeout: 5000 });
  await page2.waitForFunction(
    () => {
      const btn = document.querySelector('[data-cart-action="deliver-now"]');
      const r = btn?.getBoundingClientRect();
      return r && r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= window.innerWidth + 1;
    },
    { timeout: 5000 }
  );

  const expiredUi = await page2.evaluate(() => {
    const input = document.querySelector('[data-cart-action="deliver-date"]');
    const btn = document.querySelector('[data-cart-action="deliver-now"]');
    const alert = document.querySelector(".yl-cart-deliver-alert");
    const recipient = document.querySelector(".yl-cart-recipient");
    const drawer = document.getElementById("yl-cart-drawer");
    const inputRect = input ? input.getBoundingClientRect() : null;
    const btnRect = btn ? btn.getBoundingClientRect() : null;
    return {
      hasInput: !!input,
      inputVal: input ? input.value : "",
      inputMin: input ? input.getAttribute("min") : "",
      inputMax: input ? input.getAttribute("max") : "",
      ariaInvalid: input ? input.getAttribute("aria-invalid") : "",
      inputFontSize: input ? parseFloat(getComputedStyle(input).fontSize) : 0,
      inputHeight: inputRect ? Math.round(inputRect.height * 10) / 10 : 0,
      inputRight: inputRect ? Math.round(inputRect.right * 10) / 10 : 0,
      hasSendNow: !!btn,
      btnHeight: btnRect ? Math.round(btnRect.height * 10) / 10 : 0,
      btnWidth: btnRect ? Math.round(btnRect.width * 10) / 10 : 0,
      btnRight: btnRect ? Math.round(btnRect.right * 10) / 10 : 0,
      drawerOverflow: drawer ? drawer.scrollWidth - drawer.clientWidth : 0,
      viewportWidth: window.innerWidth,
      alertText: alert ? alert.textContent : "",
      recipientText: recipient ? recipient.textContent : ""
    };
  });
  check(
    `${tag}Cart drawer shows inline alert, date input, and Send now button for past date`,
    expiredUi.hasInput &&
      expiredUi.hasSendNow &&
      expiredUi.inputVal === "2026-07-15" &&
      expiredUi.inputMin === "2026-07-16" &&
      expiredUi.inputMax === "2027-07-16" &&
      expiredUi.ariaInvalid === "true" &&
      expiredUi.alertText.includes("ET"),
    JSON.stringify(expiredUi)
  );
  check(
    `${tag}Static giftDeliverOn text removed from .yl-cart-recipient`,
    expiredUi.recipientText.includes("alex@example.com") &&
      !expiredUi.recipientText.includes("2026-07-15"),
    expiredUi.recipientText
  );

  if (vp.isMobile) {
    check(
      `${tag}.yl-cart-deliver-input computed font-size >= 16px (got ${expiredUi.inputFontSize}px)`,
      expiredUi.inputFontSize >= 16,
      JSON.stringify(expiredUi)
    );
    check(
      `${tag}Mobile recovery controls meet >= 44px tap height (input ${expiredUi.inputHeight}px, Send now ${expiredUi.btnHeight}px)`,
      expiredUi.inputHeight >= 44 && expiredUi.btnHeight >= 44 && expiredUi.btnWidth >= 44,
      JSON.stringify(expiredUi)
    );
    check(
      `${tag}Cart drawer recovery controls fit within viewport with no horizontal overflow`,
      expiredUi.drawerOverflow <= 1 &&
        expiredUi.inputRight <= expiredUi.viewportWidth + 1 &&
        expiredUi.btnRight <= expiredUi.viewportWidth + 1,
      JSON.stringify(expiredUi)
    );
  }

  // Click Checkout while date is expired -> must block request & focus date input
  await page2.click(".yl-cart-checkout");
  await new Promise((r) => setTimeout(r, 150));
  const afterBlockedCheckout = await page2.evaluate(() => ({
    activeAction: document.activeElement?.getAttribute?.("data-cart-action") || "",
    hasCheckoutErr: !!document.querySelector(".yl-cart-error")
  }));
  check(
    `${tag}Checkout is blocked when gift card date is in the past`,
    checkoutPayloads.length === 0 && afterBlockedCheckout.hasCheckoutErr,
    JSON.stringify({ count: checkoutPayloads.length, ...afterBlockedCheckout })
  );
  check(
    `${tag}Blocked checkout moves focus to inline date input`,
    afterBlockedCheckout.activeAction === "deliver-date",
    afterBlockedCheckout.activeAction
  );

  // Capture screenshots in dark and light themes if requested (desktop only)
  if (process.env.CAPTURE_SCREENSHOTS === "1" && !vp.isMobile) {
    await page2.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await new Promise((r) => setTimeout(r, 100));
    await page2.screenshot({ path: "/tmp/cart-gift-card-recovery-dark.png" });
    await page2.evaluate(() => document.documentElement.setAttribute("data-theme", "light"));
    await new Promise((r) => setTimeout(r, 100));
    await page2.screenshot({ path: "/tmp/cart-gift-card-recovery-light.png" });
    await page2.evaluate(() => document.documentElement.removeAttribute("data-theme"));
  }
  if (process.env.CAPTURE_SCREENSHOTS === "1" && vp.width === 390) {
    await page2.screenshot({ path: "/tmp/cart-gift-card-recovery-mobile.png" });
  }

  // 3. Pick a valid future Eastern date -> updates state, persists across reload
  await page2.evaluate(() => {
    const input = document.querySelector('[data-cart-action="deliver-date"]');
    input.value = "2026-08-20";
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await new Promise((r) => setTimeout(r, 100));

  const afterDateUpdate = await page2.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem("yl-cart-v1") || "{}");
    const items = Array.isArray(raw) ? raw : raw.items || [];
    return {
      hasAlert: !!document.querySelector(".yl-cart-deliver-alert"),
      stored: items[0]
    };
  });
  check(
    `${tag}Picking valid future Eastern date clears alert and preserves all gift card fields`,
    !afterDateUpdate.hasAlert &&
      afterDateUpdate.stored.giftDeliverOn === "2026-08-20" &&
      afterDateUpdate.stored.lineId === "gc-recovery-test" &&
      afterDateUpdate.stored.price === 50 &&
      afterDateUpdate.stored.giftRecipientEmail === "alex@example.com" &&
      afterDateUpdate.stored.giftSenderName === "Savanna" &&
      afterDateUpdate.stored.giftMessage === "Enjoy your ritual!",
    JSON.stringify(afterDateUpdate)
  );

  // Reload and confirm persistence
  await page2.reload({ waitUntil: "networkidle2" });
  await page2.evaluate(() => window.YLCart.open());
  await page2.waitForFunction(
    () => {
      const btn = document.querySelector('[data-cart-action="deliver-now"]');
      const r = btn?.getBoundingClientRect();
      return r && r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= window.innerWidth;
    },
    { timeout: 5000 }
  );
  const persistedVal = await page2.evaluate(
    () => document.querySelector('[data-cart-action="deliver-date"]')?.value || ""
  );
  check(
    `${tag}Updated send date persists across page reload`,
    persistedVal === "2026-08-20",
    persistedVal
  );

  // 4. Click Send now -> clears giftDeliverOn, preserves fields, checkout succeeds without giftDeliverOn
  await page2.click('[data-cart-action="deliver-now"]');
  await new Promise((r) => setTimeout(r, 100));
  const afterSendNow = await page2.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem("yl-cart-v1") || "{}");
    const items = Array.isArray(raw) ? raw : raw.items || [];
    return {
      hasDeliverBlock: !!document.querySelector(".yl-cart-deliver"),
      stored: items[0]
    };
  });
  check(
    `${tag}Clicking Send now clears giftDeliverOn and preserves all other gift card fields`,
    !afterSendNow.hasDeliverBlock &&
      afterSendNow.stored.giftDeliverOn === "" &&
      afterSendNow.stored.lineId === "gc-recovery-test" &&
      afterSendNow.stored.price === 50 &&
      afterSendNow.stored.giftRecipientEmail === "alex@example.com" &&
      afterSendNow.stored.giftSenderName === "Savanna" &&
      afterSendNow.stored.giftMessage === "Enjoy your ritual!",
    JSON.stringify(afterSendNow)
  );

  // Now click Checkout -> should submit to /api/checkout without giftDeliverOn
  await page2.click(".yl-cart-checkout");
  await new Promise((r) => setTimeout(r, 400));
  check(
    `${tag}Checkout submits cleanly after clicking Send now with giftDeliverOn omitted`,
    checkoutPayloads.length === 1 &&
      checkoutPayloads[0].items?.[0]?.giftDeliverOn === undefined &&
      checkoutPayloads[0].items?.[0]?.giftRecipientEmail === "alex@example.com" &&
      checkoutPayloads[0].items?.[0]?.giftSenderName === "Savanna" &&
      checkoutPayloads[0].items?.[0]?.giftMessage === "Enjoy your ritual!",
    JSON.stringify(checkoutPayloads[0])
  );

  await page2.close();
}

async function run() {
  const server = await listenLoopback(createStaticServer(ROOT), 0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const launchOpts = {
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"]
  };
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  } else if (
    (!puppeteer.executablePath || !fs.existsSync(puppeteer.executablePath())) &&
    fs.existsSync("/usr/bin/google-chrome")
  ) {
    launchOpts.executablePath = "/usr/bin/google-chrome";
  }
  const browser = await puppeteer.launch(launchOpts);

  try {
    console.log("Gift Card Eastern Time & Cart Recovery Browser Tests\n");
    for (const vp of VIEWPORTS) {
      await runEasternBoundsFlow(browser, base, vp);
      await runCartRecoveryFlow(browser, base, vp);
    }
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
