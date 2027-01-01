/**
 * @fileoverview Unit tests for Eastern Time gift card date bounds and cart
 * recovery helpers (`assets/js/dispatch.js`, `assets/js/cart.js`,
 * `assets/js/storefront-utils.js`).
 */
"use strict";

const assert = require("assert");
const utils = require("../assets/js/storefront-utils.js");
const cartOps = require("../assets/js/cart-ops.js");
const cartDrawer = require("../assets/js/cart-drawer.js");
const dispatch = require("../assets/js/dispatch.js");
const cart = require("../assets/js/cart.js");

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err.message}`);
  }
}

console.log("Gift Card Eastern Time & Cart Recovery Unit Tests\n");

// 10:00 PM PT during EDT (UTC-7 -> 05:00 UTC next day -> 01:00 AM EDT next day)
const LATE_NIGHT_PT_EDT = Date.UTC(2026, 6, 16, 5, 0, 0); // 2026-07-15 22:00 PT = 2026-07-16 01:00 ET
// 10:00 PM PT during EST (UTC-8 -> 06:00 UTC next day -> 01:00 AM EST next day)
const LATE_NIGHT_PT_EST = Date.UTC(2026, 0, 16, 6, 0, 0); // 2026-01-15 22:00 PT = 2026-01-16 01:00 ET

test("todayInEastern returns next calendar day at 10:00 PM PT (EDT)", () => {
  assert.strictEqual(utils.todayInEastern(LATE_NIGHT_PT_EDT), "2026-07-16");
});

test("todayInEastern returns next calendar day at 10:00 PM PT (EST)", () => {
  assert.strictEqual(utils.todayInEastern(LATE_NIGHT_PT_EST), "2026-01-16");
});

test("giftDeliverBounds computes Eastern min and +365 days max", () => {
  const bEdt = dispatch.giftDeliverBounds(utils.todayInEastern(LATE_NIGHT_PT_EDT));
  assert.strictEqual(bEdt.min, "2026-07-16");
  assert.strictEqual(bEdt.max, "2027-07-16");

  const bEst = dispatch.giftDeliverBounds(utils.todayInEastern(LATE_NIGHT_PT_EST));
  assert.strictEqual(bEst.min, "2026-01-16");
  assert.strictEqual(bEst.max, "2027-01-16");
});

test("giftDeliverError rejects yesterday ET, invalid dates, and >365 days", () => {
  const min = "2026-07-16";
  assert.strictEqual(dispatch.giftDeliverError("", min), "");
  assert.strictEqual(dispatch.giftDeliverError("2026-07-16", min), "");
  assert.strictEqual(dispatch.giftDeliverError("2027-07-16", min), "");
  assert.ok(dispatch.giftDeliverError("2026-07-15", min).length > 0, "past ET date should fail");
  assert.ok(dispatch.giftDeliverError("2027-07-17", min).length > 0, ">365 days should fail");
  assert.ok(dispatch.giftDeliverError("2026-02-30", min).length > 0, "invalid calendar date fails");
  assert.ok(dispatch.giftDeliverError("not-a-date", min).length > 0, "malformed date fails");
});

test("giftDeliverHtml renders accessible date input, Send now button, and alert for past date", () => {
  const htmlPast = dispatch.giftDeliverHtml(
    "2026-07-15",
    "yallternative-gift-card|gc-1",
    0,
    "2026-07-16",
    utils.escapeHtml
  );
  assert.ok(htmlPast.includes('class="yl-cart-deliver is-invalid"'));
  assert.ok(htmlPast.includes('data-cart-action="deliver-date"'));
  assert.ok(htmlPast.includes('data-cart-action="deliver-now"'));
  assert.ok(htmlPast.includes('min="2026-07-16"'));
  assert.ok(htmlPast.includes('max="2027-07-16"'));
  assert.ok(htmlPast.includes('aria-invalid="true"'));
  assert.ok(htmlPast.includes('role="alert"'));

  const htmlValid = dispatch.giftDeliverHtml(
    "2026-07-20",
    "yallternative-gift-card|gc-1",
    0,
    "2026-07-16",
    utils.escapeHtml
  );
  assert.ok(!htmlValid.includes("is-invalid"));
  assert.ok(!htmlValid.includes('role="alert"'));
  assert.ok(htmlValid.includes('data-cart-action="deliver-date"'));
  assert.ok(htmlValid.includes('data-cart-action="deliver-now"'));
});

test("setGiftDeliverInList updates or clears giftDeliverOn while preserving all other fields", () => {
  const original = {
    id: "yallternative-gift-card",
    name: "Digital Gift Card",
    price: 50,
    qty: 1,
    variantLabel: "Preset $50",
    variantDelta: 0,
    lineId: "gc-line-42",
    giftRecipientEmail: "friend@example.com",
    giftSenderName: "Savanna",
    giftMessage: "Happy birthday!",
    giftDeliverOn: "2026-07-15"
  };
  const key = cart.lineKey(original);

  // Update to a new future date
  const updatedRes = cart.setGiftDeliverInList([original], key, "2026-08-01");
  assert.strictEqual(updatedRes.changed, true);
  assert.strictEqual(updatedRes.item.giftDeliverOn, "2026-08-01");
  assert.strictEqual(updatedRes.item.lineId, "gc-line-42");
  assert.strictEqual(updatedRes.item.price, 50);
  assert.strictEqual(updatedRes.item.giftRecipientEmail, "friend@example.com");
  assert.strictEqual(updatedRes.item.giftSenderName, "Savanna");
  assert.strictEqual(updatedRes.item.giftMessage, "Happy birthday!");

  // Payload includes updated date
  const payloadUpdated = cart.toCheckoutPayload(updatedRes.items);
  assert.strictEqual(payloadUpdated.items[0].giftDeliverOn, "2026-08-01");

  // Clear date (Send now)
  const clearedRes = cart.setGiftDeliverInList(updatedRes.items, key, "");
  assert.strictEqual(clearedRes.changed, true);
  assert.strictEqual(clearedRes.item.giftDeliverOn, "");
  assert.strictEqual(clearedRes.item.lineId, "gc-line-42");
  assert.strictEqual(clearedRes.item.price, 50);
  assert.strictEqual(clearedRes.item.giftRecipientEmail, "friend@example.com");
  assert.strictEqual(clearedRes.item.giftSenderName, "Savanna");
  assert.strictEqual(clearedRes.item.giftMessage, "Happy birthday!");

  // Payload omits giftDeliverOn when cleared
  const payloadCleared = cart.toCheckoutPayload(clearedRes.items);
  assert.strictEqual(payloadCleared.items[0].giftDeliverOn, undefined);
  assert.strictEqual(payloadCleared.items[0].giftRecipientEmail, "friend@example.com");
  assert.strictEqual(payloadCleared.items[0].giftSenderName, "Savanna");
  assert.strictEqual(payloadCleared.items[0].giftMessage, "Happy birthday!");
});

test("invalidGiftDeliver flags past-dated gift cards against Eastern Time and ignores valid/immediate ones", () => {
  const pastItem = {
    id: "yallternative-gift-card",
    lineId: "gc-past",
    price: 25,
    qty: 1,
    giftDeliverOn: "2026-07-15"
  };
  const validItem = {
    id: "yallternative-gift-card",
    lineId: "gc-valid",
    price: 25,
    qty: 1,
    giftDeliverOn: "2026-07-16"
  };
  const immediateItem = {
    id: "yallternative-gift-card",
    lineId: "gc-now",
    price: 25,
    qty: 1,
    giftDeliverOn: ""
  };

  const found = cart.invalidGiftDeliver([validItem, pastItem], LATE_NIGHT_PT_EDT);
  assert.ok(found, "should detect past gift card at 10:00 PM PT when ET is 2026-07-16");
  assert.strictEqual(found.key, "yallternative-gift-card|gc-past");
  assert.ok(found.error.length > 0);

  assert.strictEqual(cart.invalidGiftDeliver([validItem, immediateItem], LATE_NIGHT_PT_EDT), null);
});

test("giftDeliverError and giftDeliverHtml resolve translations through window.YL_T", () => {
  const vm = require("vm");
  const fs = require("fs");
  const path = require("path");
  const esPhrases = require("../assets/data/locales/es.json").phrases;
  const utilsSrc = fs.readFileSync(
    path.join(__dirname, "..", "assets/js/storefront-utils.js"),
    "utf8"
  );
  const src = fs.readFileSync(path.join(__dirname, "..", "assets/js/dispatch.js"), "utf8");
  const sandbox = {
    window: {
      YL_T: (k) => esPhrases[k] || k
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(utilsSrc, sandbox, { filename: "storefront-utils.js" });
  vm.runInContext(src, sandbox, { filename: "dispatch.js" });
  const esDispatch = sandbox.window.YL_DISPATCH;
  const min = "2026-07-16";

  assert.strictEqual(
    esDispatch.giftDeliverError("not-a-date", min),
    esPhrases["gift.invalidDeliverOn"]
  );
  assert.strictEqual(
    esDispatch.giftDeliverError("2026-07-15", min),
    esPhrases["gift.cartPastDeliverOn"]
  );
  assert.strictEqual(
    esDispatch.giftDeliverError("2027-07-17", min),
    esPhrases["gift.cartMaxDeliverOn"]
  );

  const htmlEs = esDispatch.giftDeliverHtml(
    "2026-07-15",
    "yallternative-gift-card|gc-es",
    0,
    min,
    utils.escapeHtml
  );
  assert.ok(
    htmlEs.includes(esPhrases["gift.cartSendOnEt"]),
    "label uses Spanish gift.cartSendOnEt"
  );
  assert.ok(
    htmlEs.includes(esPhrases["orders.giftSendNow"]),
    "button uses Spanish orders.giftSendNow"
  );
  assert.ok(
    htmlEs.includes(esPhrases["gift.cartPastDeliverOn"]),
    "alert uses Spanish gift.cartPastDeliverOn"
  );
});

test("setGiftRecipientInList updates giftRecipientEmail and persists into checkout payload", () => {
  const original = {
    id: "yallternative-gift-card",
    name: "Digital Gift Card",
    price: 50,
    qty: 1,
    variantLabel: "Preset $50",
    variantDelta: 0,
    lineId: "gc-line-99",
    giftRecipientEmail: "sam@exmaple.com",
    giftSenderName: "Taylor",
    giftMessage: "Enjoy!",
    giftDeliverOn: "2026-08-15"
  };
  const key = cart.lineKey(original);

  const res = cart.setGiftRecipientInList([original], key, "  sam@example.com  ");
  assert.strictEqual(res.changed, true);
  assert.strictEqual(res.item.giftRecipientEmail, "sam@example.com");
  assert.strictEqual(res.item.giftDeliverOn, "2026-08-15");
  assert.strictEqual(res.item.giftMessage, "Enjoy!");

  const payload = cart.toCheckoutPayload(res.items);
  assert.strictEqual(payload.items[0].giftRecipientEmail, "sam@example.com");

  const noop = cart.setGiftRecipientInList(res.items, key, "sam@example.com");
  assert.strictEqual(noop.changed, false);
});

test("invalidGiftRecipient and giftRecipientHtml validate recipient email inline", () => {
  assert.strictEqual(cartOps.isValidGiftEmail(""), true);
  assert.strictEqual(cartOps.isValidGiftEmail("sam@example.com"), true);
  assert.strictEqual(cartOps.isValidGiftEmail("not-an-email"), false);

  const badCard = {
    id: "yallternative-gift-card",
    lineId: "gc-bad-email",
    giftRecipientEmail: "bad-address"
  };
  const found = cart.invalidGiftRecipient([badCard]);
  assert.ok(found, "detects invalid recipient email");
  assert.strictEqual(found.key, "yallternative-gift-card|gc-bad-email");

  const goodCard = {
    id: "yallternative-gift-card",
    lineId: "gc-good-email",
    giftRecipientEmail: "sam@example.com"
  };
  assert.strictEqual(cart.invalidGiftRecipient([goodCard]), null);

  const htmlInvalid = cartDrawer.giftRecipientHtml(
    "bad-address",
    "yallternative-gift-card|gc-bad-email",
    0,
    "Recipient email",
    "Please enter a valid recipient email."
  );
  assert.ok(htmlInvalid.includes('data-cart-action="recipient-email"'));
  assert.ok(htmlInvalid.includes('aria-invalid="true"'));
  assert.ok(htmlInvalid.includes('role="alert"'));

  assert.strictEqual(
    cartDrawer.promoCodePromptFor({ promoCodePrompt: "  Got a code?  " }),
    "Got a code?"
  );
  assert.strictEqual(cartDrawer.promoCodePromptFor({}), "Add promo code");
  const giftOptHtml = cartDrawer.renderGiftOptionRow(
    "opt-1",
    "gift_wrap",
    true,
    "Gift wrap",
    "Nice paper",
    "+$5"
  );
  assert.ok(
    giftOptHtml.includes('id="opt-1"') &&
      giftOptHtml.includes(" checked") &&
      giftOptHtml.includes("+$5")
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
