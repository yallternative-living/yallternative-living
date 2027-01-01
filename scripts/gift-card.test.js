/**
 * @fileoverview Standalone adversarial unit tests for assets/js/gift-card.js.
 *
 * Runs assets/js/gift-card.js + assets/js/storefront-utils.js inside a Node VM
 * sandbox using static fixtures only (zero live network calls, zero live
 * catalog reads). Covers:
 *   1. Custom amount parsing & rounding (decimals, scientific notation, bounds,
 *      empty string, and non-numeric text) across input, change, and preset clicks.
 *   2. Recipient email whitespace validation and parity with workers/checkout.js.
 *   3. Eastern Time DST boundaries (spring-forward, fall-back, midnight ET,
 *      +365 day ceiling, and invalid calendar dates).
 *   4. Balance lookup state machine (empty, active + pending hold, apply
 *      success/failure, redeemed, bad format, not found, 429, 500, network
 *      error, in-flight guard, and language-change re-rendering).
 *   5. Duplicate gift-card cart-line isolation in assets/js/cart.js.
 *
 * Run: node scripts/gift-card.test.js
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createMockElement } = require("./lib/mock-dom.js");

global.window = global.window || {};
const cart = require("../assets/js/cart.js");
const { validateGiftRecipientEmail } = require("../workers/checkout-internals.js");

const ROOT = path.resolve(__dirname, "..");
const storefrontUtilsSrc = fs.readFileSync(
  path.join(ROOT, "assets", "js", "storefront-utils.js"),
  "utf8"
);
const giftCardSrc = fs.readFileSync(path.join(ROOT, "assets", "js", "gift-card.js"), "utf8");

let passed = 0;
let failed = 0;

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${desc}${extra ? " -- " + extra : ""}`);
  }
}

function eq(actual, expected, desc) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(desc, a === e, `expected ${e}, got ${a}`);
}

function makeEl(id, initialAttrs = {}) {
  const el = createMockElement("div", {
    overrides: {
      value: "",
      open: false,
      _focusCount: 0,
      _clickCount: 0,
      _closeCount: 0,
      dispatch(type, eventObj = {}) {
        const evt = Object.assign(
          {
            type,
            stopped: false,
            prevented: false,
            stopPropagation() {
              this.stopped = true;
            },
            preventDefault() {
              this.prevented = true;
            }
          },
          eventObj
        );
        this.dispatchEvent(evt);
        return evt;
      },
      focus() {
        this._focusCount += 1;
      },
      click() {
        this._clickCount += 1;
        return this.dispatch("click");
      },
      close() {
        this._closeCount += 1;
        this.open = false;
      },
      checkValidity() {
        return true;
      }
    }
  });
  if (id) el.id = id;
  for (const [k, v] of Object.entries(initialAttrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

/**
 * Boot assets/js/storefront-utils.js + assets/js/gift-card.js in a fresh VM
 * sandbox with static DOM fixtures and optional mocked clock/fetch/i18n.
 */
function createGiftCardHarness(opts = {}) {
  const preset25 = makeEl("preset25", { "data-amount": "25", "aria-pressed": "true" });
  preset25.classList.add("active");
  const preset50 = makeEl("preset50", { "data-amount": "50", "aria-pressed": "false" });
  const preset100 = makeEl("preset100", { "data-amount": "100", "aria-pressed": "false" });
  const customPresetBtn = makeEl("customPresetBtn", { "aria-pressed": "false" });
  const presetBtns = [preset25, preset50, preset100, customPresetBtn];
  const themeSwatches = [
    ["classic", "Classic", "CLASSIC EDITION", true],
    ["birthday", "Birthday", "BIRTHDAY EDITION", false],
    ["thank-you", "Thank You", "THANK YOU EDITION", false],
    ["self-care", "Self-Care", "SELF-CARE EDITION", false],
    ["holiday", "Holiday", "HOLIDAY EDITION", false]
  ].map(([slug, label, edition, active]) => {
    const sw = makeEl(`themeSwatch_${slug}`, {
      "data-theme": slug,
      "data-theme-label": label,
      "data-theme-edition": edition,
      "aria-pressed": active ? "true" : "false"
    });
    if (active) sw.classList.add("active");
    return sw;
  });

  const els = {
    customPresetBtn,
    customAmountGroup: makeEl("customAmountGroup"),
    customGiftAmount: makeEl("customGiftAmount"),
    customGiftAmountNote: makeEl("customGiftAmountNote"),
    giftCardAmountDisplay: makeEl("giftCardAmountDisplay"),
    giftCardPreview: makeEl("giftCardPreview", { "data-theme": "classic" }),
    giftCardThemeLabel: makeEl("giftCardThemeLabel"),
    giftCardPreviewAmount: makeEl("giftCardPreviewAmount"),
    giftCardPreviewMessage: makeEl("giftCardPreviewMessage"),
    giftCardPreviewRecipient: makeEl("giftCardPreviewRecipient"),
    giftCardPreviewSender: makeEl("giftCardPreviewSender"),
    giftCardPreviewDate: makeEl("giftCardPreviewDate"),
    addGiftCardBtn: makeEl("addGiftCardBtn"),
    addGiftCardBtnText: makeEl("addGiftCardBtnText"),
    giftRecipientEmail: makeEl("giftRecipientEmail"),
    giftRecipientEmailError: makeEl("giftRecipientEmailError"),
    giftSenderName: makeEl("giftSenderName"),
    giftSenderNameError: makeEl("giftSenderNameError"),
    giftMessage: makeEl("giftMessage"),
    giftDeliverOn: makeEl("giftDeliverOn"),
    giftDeliverOnError: makeEl("giftDeliverOnError"),
    tabPurchaseGiftCard: makeEl("tabPurchaseGiftCard"),
    tabCheckGiftCardBalance: makeEl("tabCheckGiftCardBalance"),
    giftCardPurchasePanel: makeEl("giftCardPurchasePanel"),
    giftCardBalancePanel: makeEl("giftCardBalancePanel"),
    giftCardBalanceForm: makeEl("giftCardBalanceForm"),
    giftCardBalanceInput: makeEl("giftCardBalanceInput"),
    giftCardBalanceResult: makeEl("giftCardBalanceResult"),
    checkBalanceSubmitBtn: makeEl("checkBalanceSubmitBtn"),
    giftCardModal: makeEl("giftCardModal"),
    cartToggle: makeEl("cartToggle")
  };

  els.customGiftAmount.value =
    opts.initialCustomValue !== undefined ? opts.initialCustomValue : "25";
  els.giftRecipientEmailError.hidden = true;
  els.giftSenderNameError.hidden = true;
  els.giftDeliverOnError.hidden = true;
  els.giftCardBalanceResult.hidden = true;
  els.giftCardModal.open = true;

  const stickyPrice = makeEl("stickyPrice");
  const pointsBadge = makeEl("pointsBadge");

  // Dynamic elements injected by renderBalanceState()
  let applyBtn = null;
  let applyStatus = null;
  const origInnerHtmlDescriptor = {
    get() {
      return this._html || "";
    },
    set(val) {
      this._html = String(val);
      if (this._html.includes('id="applyCheckedGiftCardBtn"')) {
        applyBtn = makeEl("applyCheckedGiftCardBtn");
        applyStatus = makeEl("giftCardApplyStatus");
        applyStatus.hidden = this._html.includes('id="giftCardApplyStatus" role="status"')
          ? this._html.includes(" hidden>")
          : true;
      } else {
        applyBtn = null;
        applyStatus = null;
      }
    }
  };
  Object.defineProperty(els.giftCardBalanceResult, "innerHTML", origInnerHtmlDescriptor);

  const docListeners = {};
  const document = {
    querySelectorAll(sel) {
      if (sel === ".preset-btn") return presetBtns;
      if (sel === ".theme-swatch") return themeSwatches;
      return [];
    },
    querySelector(sel) {
      if (sel === "#pdpStickyBar .pdp-sticky-price") return stickyPrice;
      if (sel === ".pdp-price-row .alt-points-badge") return pointsBadge;
      if (sel === ".cart-toggle") return els.cartToggle;
      if (sel === ".gift-card-widget") return els.giftCardPurchasePanel;
      return null;
    },
    getElementById(id) {
      if (id === "applyCheckedGiftCardBtn") return applyBtn;
      if (id === "giftCardApplyStatus") return applyStatus;
      return Object.hasOwn(els, id) ? els[id] : null;
    },
    addEventListener(type, fn) {
      (docListeners[type] = docListeners[type] || []).push(fn);
    },
    dispatchEvent(type) {
      (docListeners[type] || []).forEach((fn) => fn({ type }));
    }
  };

  let currentNow = opts.nowMs !== undefined ? opts.nowMs : Date.UTC(2026, 6, 16, 15, 0, 0);
  const RealDate = Date;
  class MockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(currentNow);
      else super(...args);
    }
    static now() {
      return currentNow;
    }
    static UTC(...args) {
      return RealDate.UTC(...args);
    }
  }

  const appliedCards = [];
  const fetchCalls = [];
  const fetchImpl =
    opts.fetch ||
    (async (url, init) => {
      fetchCalls.push({ url, init });
      return {
        ok: true,
        status: 200,
        async json() {
          return { valid: false };
        }
      };
    });

  const sandbox = {
    window: {
      document,
      YL_CONTENT: {
        site: {
          loyaltyBadgeEmoji: "★",
          loyaltyPointsName: "Alt-Points",
          loyaltyPointsPerDollar: 1,
          enableLoyaltyPoints: true
        }
      },
      YLCart: {
        applyGiftCard(card) {
          if (opts.applyGiftCardResult === false) return false;
          appliedCards.push(card);
          return true;
        }
      },
      fetch: fetchImpl
    },
    document,
    fetch: fetchImpl,
    Date: MockDate,
    setTimeout,
    clearTimeout,
    Promise,
    JSON,
    Number,
    String,
    Math,
    Array,
    Object,
    RegExp,
    Error,
    Map,
    Set,
    console
  };
  if (opts.translate) {
    sandbox.window.YL_T = opts.translate;
  }
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox.window;

  vm.createContext(sandbox);
  vm.runInContext(storefrontUtilsSrc, sandbox, { filename: "storefront-utils.js" });
  vm.runInContext(giftCardSrc, sandbox, { filename: "gift-card.js" });

  return {
    els,
    presetBtns: { preset25, preset50, preset100, customPresetBtn },
    themeSwatches,
    stickyPrice,
    pointsBadge,
    document,
    window: sandbox.window,
    appliedCards,
    fetchCalls,
    getApplyBtn: () => applyBtn,
    getApplyStatus: () => applyStatus,
    setNow(ms) {
      currentNow = ms;
    }
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

async function run() {
  console.log("Gift Card Adversarial Unit Tests\n");

  // =========================================================================
  // 1. Custom amount parsing, rounding, bounds, empty & non-numeric inputs
  // =========================================================================
  {
    const h = createGiftCardHarness();
    h.presetBtns.customPresetBtn.click();

    // 49.99 -> rounds to $50 in BOTH input and change handlers
    h.els.customGiftAmount.value = "49.99";
    h.els.customGiftAmount.dispatch("input");
    eq(h.els.giftCardAmountDisplay.textContent, "$50", "input '49.99' rounds display to $50");
    eq(
      h.els.addGiftCardBtnText.textContent,
      "Add $50 Gift Card to Cart",
      "input '49.99' updates CTA text to $50"
    );
    eq(
      h.els.addGiftCardBtn.getAttribute("data-item-custom1-value"),
      "Preset $50",
      "input '49.99' sets cart custom1 attribute to Preset $50"
    );
    eq(h.stickyPrice.textContent, "$50", "input '49.99' updates sticky price to $50");
    check(
      "input '49.99' shows rounded-to-$50 helper note",
      /rounded to \$50\./i.test(h.els.customGiftAmountNote.textContent),
      h.els.customGiftAmountNote.textContent
    );

    h.els.customGiftAmount.value = "49.99";
    h.els.customGiftAmount.dispatch("change");
    eq(h.els.customGiftAmount.value, 50, "change '49.99' commits rounded value 50");
    eq(h.els.giftCardAmountDisplay.textContent, "$50", "change '49.99' keeps display at $50");
    eq(
      h.els.addGiftCardBtnText.textContent,
      "Add $50 Gift Card to Cart",
      "change '49.99' keeps CTA at $50"
    );

    // 49.49 -> rounds down to $49
    h.els.customGiftAmount.value = "49.49";
    h.els.customGiftAmount.dispatch("input");
    eq(h.els.giftCardAmountDisplay.textContent, "$49", "input '49.49' rounds to $49");
    check(
      "input '49.49' shows rounded-to-$49 helper note",
      /rounded to \$49\./i.test(h.els.customGiftAmountNote.textContent),
      h.els.customGiftAmountNote.textContent
    );

    // 1e2 -> parses scientific notation to $100 in BOTH input and change handlers
    h.els.customGiftAmount.value = "1e2";
    h.els.customGiftAmount.dispatch("input");
    eq(h.els.giftCardAmountDisplay.textContent, "$100", "input '1e2' parses to $100");
    eq(
      h.els.addGiftCardBtnText.textContent,
      "Add $100 Gift Card to Cart",
      "input '1e2' updates CTA to $100"
    );
    eq(
      h.els.addGiftCardBtn.getAttribute("data-item-custom1-value"),
      "Preset $100",
      "input '1e2' updates custom1 to Preset $100"
    );
    check(
      "input '1e2' treats exact 100 as whole dollar (not rounded)",
      /Any whole-dollar amount/i.test(h.els.customGiftAmountNote.textContent),
      h.els.customGiftAmountNote.textContent
    );

    h.els.customGiftAmount.value = "1e2";
    h.els.customGiftAmount.dispatch("change");
    eq(h.els.customGiftAmount.value, 100, "change '1e2' commits 100");
    eq(h.els.giftCardAmountDisplay.textContent, "$100", "change '1e2' displays $100");

    // Clicking Custom preset button with decimal/scientific value already in input
    h.els.customGiftAmount.value = "49.99";
    h.presetBtns.customPresetBtn.click();
    eq(
      h.els.giftCardAmountDisplay.textContent,
      "$50",
      "customPresetBtn click rounds '49.99' to $50"
    );
    h.els.customGiftAmount.value = "1e2";
    h.presetBtns.customPresetBtn.click();
    eq(
      h.els.giftCardAmountDisplay.textContent,
      "$100",
      "customPresetBtn click parses '1e2' to $100"
    );

    // 0 -> clamps to $10
    h.els.customGiftAmount.value = "0";
    h.els.customGiftAmount.dispatch("input");
    eq(h.els.giftCardAmountDisplay.textContent, "$10", "input '0' clamps to $10");
    check(
      "input '0' shows minimum $10 note",
      /minimum is \$10/i.test(h.els.customGiftAmountNote.textContent),
      h.els.customGiftAmountNote.textContent
    );
    h.els.customGiftAmount.dispatch("change");
    eq(h.els.customGiftAmount.value, 10, "change '0' commits $10");

    // -5 -> clamps to $10
    h.els.customGiftAmount.value = "-5";
    h.els.customGiftAmount.dispatch("input");
    eq(h.els.giftCardAmountDisplay.textContent, "$10", "input '-5' clamps to $10");
    check(
      "input '-5' shows minimum $10 note",
      /minimum is \$10/i.test(h.els.customGiftAmountNote.textContent),
      h.els.customGiftAmountNote.textContent
    );
    h.els.customGiftAmount.dispatch("change");
    eq(h.els.customGiftAmount.value, 10, "change '-5' commits $10");

    // 501 -> clamps to $500
    h.els.customGiftAmount.value = "501";
    h.els.customGiftAmount.dispatch("input");
    eq(h.els.giftCardAmountDisplay.textContent, "$500", "input '501' clamps to $500");
    check(
      "input '501' shows maximum $500 note",
      /maximum is \$500/i.test(h.els.customGiftAmountNote.textContent),
      h.els.customGiftAmountNote.textContent
    );
    h.els.customGiftAmount.dispatch("change");
    eq(h.els.customGiftAmount.value, 500, "change '501' commits $500");

    // Empty string after $500 must NOT leave stale $500 price on input
    h.els.customGiftAmount.value = "";
    h.els.customGiftAmount.dispatch("input");
    eq(
      h.els.giftCardAmountDisplay.textContent,
      "$25",
      "input '' resets stale $500 display back to default $25"
    );
    eq(
      h.els.addGiftCardBtnText.textContent,
      "Add $25 Gift Card to Cart",
      "input '' resets stale CTA text back to default $25"
    );
    eq(
      h.els.addGiftCardBtn.getAttribute("data-item-custom1-value"),
      "Preset $25",
      "input '' resets stale custom1 attribute back to Preset $25"
    );
    eq(h.els.customGiftAmount.value, "", "input '' does not overwrite active empty field");
    check(
      "input '' resets helper note to whole-dollar range",
      /Any whole-dollar amount/i.test(h.els.customGiftAmountNote.textContent),
      h.els.customGiftAmountNote.textContent
    );
    h.els.customGiftAmount.dispatch("change");
    eq(h.els.customGiftAmount.value, 25, "change '' commits default 25");

    // Non-numeric text ('abc', '12abc', 'Infinity') after $200 must NOT parse partial digits or leave stale price
    h.els.customGiftAmount.value = "200";
    h.els.customGiftAmount.dispatch("input");
    eq(h.els.giftCardAmountDisplay.textContent, "$200", "setup display at $200");

    for (const bad of ["abc", "12abc", "Infinity", "   "]) {
      h.els.customGiftAmount.value = bad;
      h.els.customGiftAmount.dispatch("input");
      eq(
        h.els.giftCardAmountDisplay.textContent,
        "$25",
        `input ${JSON.stringify(bad)} resets stale display to $25`
      );
      eq(
        h.els.addGiftCardBtn.getAttribute("data-item-custom1-value"),
        "Preset $25",
        `input ${JSON.stringify(bad)} resets custom1 to Preset $25`
      );
      h.els.customGiftAmount.dispatch("change");
      eq(h.els.customGiftAmount.value, 25, `change ${JSON.stringify(bad)} commits default 25`);
    }
  }

  // =========================================================================
  // 2. Recipient email whitespace validation & Worker parity
  // =========================================================================
  {
    const workerAccepts = (raw) => {
      try {
        validateGiftRecipientEmail(raw);
        return true;
      } catch {
        return false;
      }
    };

    const EMAIL_CASES = [
      ["mama@gmail.com", true, "mama@gmail.com"],
      ["  mama@gmail.com  ", true, "mama@gmail.com"],
      ["\t  mama@gmail.com \n", true, "mama@gmail.com"],
      ["john doe@example.com", false, null],
      ["john@exam ple.com", false, null],
      ["john\tdoe@example.com", false, null],
      ["john\ndoe@example.com", false, null],
      ["john\rdoe@example.com", false, null],
      ["mama@gmail", false, null],
      ["", false, null]
    ];

    for (const [raw, expectedValid, expectedClean] of EMAIL_CASES) {
      const h = createGiftCardHarness();
      h.els.giftRecipientEmail.value = raw;
      h.els.giftSenderName.value = "Savanna";
      const evt = h.els.addGiftCardBtn.click();
      const clientAccepted = !evt.stopped && !evt.prevented;
      const workerAccepted = workerAccepts(raw);

      eq(
        workerAccepted,
        expectedValid,
        `Worker validateGiftRecipientEmail(${JSON.stringify(raw)})`
      );
      eq(clientAccepted, expectedValid, `Client recipientEmailOk(${JSON.stringify(raw)})`);
      eq(clientAccepted, workerAccepted, `Client/Worker parity for ${JSON.stringify(raw)}`);

      if (expectedValid) {
        eq(
          h.els.addGiftCardBtn.getAttribute("data-item-custom2-value"),
          expectedClean,
          `Accepted email ${JSON.stringify(raw)} trimmed to ${JSON.stringify(expectedClean)}`
        );
        eq(
          validateGiftRecipientEmail(raw),
          expectedClean,
          `Worker returns trimmed email for ${JSON.stringify(raw)}`
        );
      } else {
        eq(
          h.els.giftRecipientEmail.getAttribute("aria-invalid"),
          "true",
          `Rejected email ${JSON.stringify(raw)} sets aria-invalid`
        );
        eq(
          h.els.giftRecipientEmailError.hidden,
          false,
          `Rejected email ${JSON.stringify(raw)} reveals inline error`
        );
      }
    }
  }

  // =========================================================================
  // 3. Eastern Time DST boundaries & date validation
  // =========================================================================
  {
    const DST_CASES = [
      // Spring-forward 2026-03-08 (2:00 AM EST -> 3:00 AM EDT at 07:00:00 UTC)
      {
        label: "1s before midnight EST on spring-forward eve (2026-03-08T04:59:59Z)",
        nowMs: Date.UTC(2026, 2, 8, 4, 59, 59),
        expectedMin: "2026-03-07",
        expectedMax: "2027-03-07",
        pastDate: "2026-03-06"
      },
      {
        label: "Midnight EST on spring-forward day (2026-03-08T05:00:00Z)",
        nowMs: Date.UTC(2026, 2, 8, 5, 0, 0),
        expectedMin: "2026-03-08",
        expectedMax: "2027-03-08",
        pastDate: "2026-03-07"
      },
      {
        label: "1s before EDT midnight after spring-forward (2026-03-09T03:59:59Z)",
        nowMs: Date.UTC(2026, 2, 9, 3, 59, 59),
        expectedMin: "2026-03-08",
        expectedMax: "2027-03-08",
        pastDate: "2026-03-07"
      },
      {
        label: "Midnight EDT after spring-forward (2026-03-09T04:00:00Z)",
        nowMs: Date.UTC(2026, 2, 9, 4, 0, 0),
        expectedMin: "2026-03-09",
        expectedMax: "2027-03-09",
        pastDate: "2026-03-08"
      },
      // Fall-back 2026-11-01 (2:00 AM EDT -> 1:00 AM EST at 06:00:00 UTC)
      {
        label: "1s before midnight EDT on fall-back eve (2026-11-01T03:59:59Z)",
        nowMs: Date.UTC(2026, 10, 1, 3, 59, 59),
        expectedMin: "2026-10-31",
        expectedMax: "2027-10-31",
        pastDate: "2026-10-30"
      },
      {
        label: "Midnight EDT on fall-back day (2026-11-01T04:00:00Z)",
        nowMs: Date.UTC(2026, 10, 1, 4, 0, 0),
        expectedMin: "2026-11-01",
        expectedMax: "2027-11-01",
        pastDate: "2026-10-31"
      },
      {
        label: "1s before EST midnight after fall-back (2026-11-02T04:59:59Z)",
        nowMs: Date.UTC(2026, 10, 2, 4, 59, 59),
        expectedMin: "2026-11-01",
        expectedMax: "2027-11-01",
        pastDate: "2026-10-31"
      },
      {
        label: "Midnight EST after fall-back (2026-11-02T05:00:00Z)",
        nowMs: Date.UTC(2026, 10, 2, 5, 0, 0),
        expectedMin: "2026-11-02",
        expectedMax: "2027-11-02",
        pastDate: "2026-11-01"
      }
    ];

    for (const tc of DST_CASES) {
      const h = createGiftCardHarness({ nowMs: tc.nowMs });
      eq(h.els.giftDeliverOn.getAttribute("min"), tc.expectedMin, `${tc.label}: min bound`);
      eq(h.els.giftDeliverOn.getAttribute("max"), tc.expectedMax, `${tc.label}: max bound`);

      // Past date rejected
      h.els.giftRecipientEmail.value = "friend@example.com";
      h.els.giftSenderName.value = "Savanna";
      h.els.giftDeliverOn.value = tc.pastDate;
      const pastEvt = h.els.addGiftCardBtn.click();
      eq(pastEvt.stopped, true, `${tc.label}: past date ${tc.pastDate} blocked`);
      eq(
        h.els.giftDeliverOn.getAttribute("aria-invalid"),
        "true",
        `${tc.label}: past date sets aria-invalid`
      );

      // Today (min) accepted
      h.els.giftDeliverOn.value = tc.expectedMin;
      h.els.giftDeliverOn.dispatch("input");
      const todayEvt = h.els.addGiftCardBtn.click();
      eq(todayEvt.stopped, false, `${tc.label}: today ${tc.expectedMin} accepted`);

      // +365 (max) accepted
      h.els.giftDeliverOn.value = tc.expectedMax;
      const maxEvt = h.els.addGiftCardBtn.click();
      eq(maxEvt.stopped, false, `${tc.label}: max +365 date ${tc.expectedMax} accepted`);
    }

    // Invalid calendar date (Feb 30) and +366 days rejected
    const h = createGiftCardHarness({ nowMs: Date.UTC(2026, 2, 8, 12, 0, 0) });
    h.els.giftRecipientEmail.value = "friend@example.com";
    h.els.giftSenderName.value = "Savanna";
    h.els.giftDeliverOn.value = "2026-02-30";
    const feb30 = h.els.addGiftCardBtn.click();
    eq(feb30.stopped, true, "Impossible calendar date 2026-02-30 rejected");
    check(
      "Impossible calendar date shows valid-date error",
      /valid send date/i.test(h.els.giftDeliverOnError.textContent),
      h.els.giftDeliverOnError.textContent
    );

    h.els.giftDeliverOn.value = "2027-03-09"; // 366 days after 2026-03-08
    const overMax = h.els.addGiftCardBtn.click();
    eq(overMax.stopped, true, "Date 366 days ahead rejected");
    check(
      "Date 366 days ahead shows 365-day ceiling error",
      /365 days/i.test(h.els.giftDeliverOnError.textContent),
      h.els.giftDeliverOnError.textContent
    );
  }

  // =========================================================================
  // 4. Balance lookups & tab / apply / error state machine
  // =========================================================================
  {
    // 4a. Empty code rejected without calling fetch; typing clears invalid state
    const hEmpty = createGiftCardHarness();
    hEmpty.els.giftCardBalanceInput.value = "   ";
    hEmpty.els.giftCardBalanceForm.dispatch("submit");
    eq(hEmpty.fetchCalls.length, 0, "Empty balance lookup does not call fetch");
    eq(
      hEmpty.els.giftCardBalanceInput.getAttribute("aria-invalid"),
      "true",
      "Empty balance lookup marks input aria-invalid"
    );
    eq(
      hEmpty.els.giftCardBalanceInput.getAttribute("aria-describedby"),
      "giftCardBalanceResult",
      "Empty balance lookup sets aria-describedby"
    );
    eq(hEmpty.els.giftCardBalanceInput._focusCount, 1, "Empty balance lookup focuses input");
    hEmpty.els.giftCardBalanceInput.dispatch("input");
    eq(
      hEmpty.els.giftCardBalanceInput.getAttribute("aria-invalid"),
      null,
      "Editing balance input clears aria-invalid"
    );

    // 4b. Valid balance with pendingCents + Apply to Cart success
    let resolveBalance;
    const hOk = createGiftCardHarness({
      fetch: () =>
        new Promise((resolve) => {
          resolveBalance = resolve;
        })
    });
    hOk.els.giftCardBalanceInput.value = "yall1234567890ab";
    hOk.els.giftCardBalanceForm.dispatch("submit");
    eq(
      hOk.els.checkBalanceSubmitBtn.getAttribute("aria-disabled"),
      "true",
      "In-flight balance lookup disables submit button"
    );
    // Second submit while in-flight must be ignored
    hOk.els.giftCardBalanceForm.dispatch("submit");
    resolveBalance({
      ok: true,
      status: 200,
      async json() {
        return {
          valid: true,
          code: "YALL-1234-5678-90AB",
          balance: 37.5,
          formattedBalance: "$37.50",
          initialAmount: 50,
          pendingCents: 1250
        };
      }
    });
    await flushMicrotasks();

    check(
      "Active balance renders formatted balance and pending hold note",
      hOk.els.giftCardBalanceResult.innerHTML.includes("$37.50") &&
        hOk.els.giftCardBalanceResult.innerHTML.includes("$12.50") &&
        hOk.els.giftCardBalanceResult.innerHTML.includes("YALL-1234-5678-90AB"),
      hOk.els.giftCardBalanceResult.innerHTML
    );
    eq(
      hOk.els.checkBalanceSubmitBtn.getAttribute("aria-disabled"),
      null,
      "Completed balance lookup re-enables submit button"
    );
    const applyBtn = hOk.getApplyBtn();
    check("Apply to Cart button rendered for active balance", !!applyBtn);
    applyBtn.click();
    eq(hOk.appliedCards.length, 1, "Apply button passes card to YLCart.applyGiftCard");
    eq(hOk.appliedCards[0].code, "YALL-1234-5678-90AB", "Applied card code normalized");
    eq(hOk.appliedCards[0].balance, 37.5, "Applied card balance matches response");
    eq(hOk.els.giftCardModal._closeCount, 1, "Apply closes #giftCardModal");
    eq(hOk.els.cartToggle._clickCount, 1, "Apply opens cart drawer via #cartToggle");

    // 4c. Apply failure reveals inline status message
    const hApplyFail = createGiftCardHarness({
      applyGiftCardResult: false,
      fetch: async () => ({
        ok: true,
        status: 200,
        async json() {
          return { valid: true, code: "YALL-AAAA-BBBB-CCCC", balance: 25 };
        }
      })
    });
    hApplyFail.els.giftCardBalanceInput.value = "YALL-AAAA-BBBB-CCCC";
    hApplyFail.els.giftCardBalanceForm.dispatch("submit");
    await flushMicrotasks();
    hApplyFail.getApplyBtn().click();
    eq(
      hApplyFail.getApplyStatus().hidden,
      false,
      "Failed applyGiftCard shows #giftCardApplyStatus"
    );
    eq(hApplyFail.els.giftCardModal._closeCount, 0, "Failed apply keeps modal open");

    // 4d. Redeemed ($0), bad format, not found, 429, 500, and network error
    const RESPONSE_CASES = [
      {
        name: "Fully redeemed ($0)",
        fetch: async () => ({
          ok: true,
          status: 200,
          async json() {
            return { valid: true, balance: 0 };
          }
        }),
        expectHtml: /Card Fully Redeemed/i,
        expectInvalid: null
      },
      {
        name: "Bad code format",
        fetch: async () => ({
          ok: false,
          status: 400,
          async json() {
            return { valid: false, error: "Invalid code format" };
          }
        }),
        expectHtml: /doesn&#39;t look right/i,
        expectInvalid: "true"
      },
      {
        name: "Not found",
        fetch: async () => ({
          ok: false,
          status: 404,
          async json() {
            return { valid: false };
          }
        }),
        expectHtml: /couldn&#39;t find a gift card/i,
        expectInvalid: "true"
      },
      {
        name: "Rate limited (429)",
        fetch: async () => ({
          ok: false,
          status: 429,
          async json() {
            return { error: "Too many requests" };
          }
        }),
        expectHtml: /Too many attempts/i,
        expectInvalid: null
      },
      {
        name: "Server error (500)",
        fetch: async () => ({
          ok: false,
          status: 500,
          async json() {
            return { error: "Internal error" };
          }
        }),
        expectHtml: /Your card is fine/i,
        expectInvalid: null
      },
      {
        name: "Network failure",
        fetch: async () => {
          throw new Error("Offline");
        },
        expectHtml: /Network error/i,
        expectInvalid: null
      }
    ];

    for (const rc of RESPONSE_CASES) {
      const hResp = createGiftCardHarness({ fetch: rc.fetch });
      hResp.els.giftCardBalanceInput.value = "YALL-1111-2222-3333";
      hResp.els.giftCardBalanceForm.dispatch("submit");
      await flushMicrotasks();
      check(
        `Balance lookup (${rc.name}) renders expected message`,
        rc.expectHtml.test(hResp.els.giftCardBalanceResult.innerHTML),
        hResp.els.giftCardBalanceResult.innerHTML
      );
      eq(
        hResp.els.giftCardBalanceInput.getAttribute("aria-invalid"),
        rc.expectInvalid,
        `Balance lookup (${rc.name}) aria-invalid state`
      );
      eq(
        hResp.els.checkBalanceSubmitBtn.getAttribute("aria-disabled"),
        null,
        `Balance lookup (${rc.name}) clears aria-disabled`
      );
    }
  }

  // =========================================================================
  // 5. Duplicate gift-card cart-line isolation
  // =========================================================================
  {
    let items = [];
    const cardA = {
      id: "yallternative-gift-card",
      name: "Digital Gift Card",
      price: 50,
      qty: 1,
      variantLabel: "Preset $50",
      variantDelta: 0,
      maxQty: 1,
      lineId: "gc-line-a",
      giftRecipientEmail: "alice@example.com",
      giftSenderName: "Savanna",
      giftMessage: "For Alice",
      giftDeliverOn: "2026-08-10"
    };
    const cardB = {
      id: "yallternative-gift-card",
      name: "Digital Gift Card",
      price: 50,
      qty: 1,
      variantLabel: "Preset $50",
      variantDelta: 0,
      maxQty: 1,
      lineId: "gc-line-b",
      giftRecipientEmail: "bob@example.com",
      giftSenderName: "Savanna",
      giftMessage: "For Bob",
      giftDeliverOn: "2026-08-15"
    };

    items = cart.addToList(items, cardA);
    items = cart.addToList(items, cardB);

    eq(items.length, 2, "Two $50 gift cards stay separate cart lines (not merged)");
    const keyA = cart.lineKey(items[0]);
    const keyB = cart.lineKey(items[1]);
    check("Duplicate gift-card lines have distinct lineKeys", keyA !== keyB, `${keyA} vs ${keyB}`);

    // Updating cardA's delivery date leaves cardB completely untouched
    const afterDeliver = cart.setGiftDeliverInList(items, keyA, "2026-09-01");
    eq(afterDeliver.changed, true, "setGiftDeliverInList reports change for cardA");
    items = afterDeliver.items;
    eq(items[0].giftDeliverOn, "2026-09-01", "cardA delivery date updated");
    eq(items[1].giftDeliverOn, "2026-08-15", "cardB delivery date untouched");
    eq(items[1].giftRecipientEmail, "bob@example.com", "cardB recipient untouched");

    // Updating cardB's recipient email leaves cardA completely untouched
    const afterRecipient = cart.setGiftRecipientInList(items, keyB, "bobby@example.com");
    eq(afterRecipient.changed, true, "setGiftRecipientInList reports change for cardB");
    items = afterRecipient.items;
    eq(items[1].giftRecipientEmail, "bobby@example.com", "cardB recipient updated");
    eq(items[0].giftRecipientEmail, "alice@example.com", "cardA recipient untouched");
    eq(items[0].giftMessage, "For Alice", "cardA message untouched");
    eq(items[1].giftMessage, "For Bob", "cardB message untouched");

    // Checkout payload preserves both isolated gift cards
    const payload = cart.toCheckoutPayload(items);
    eq(payload.items.length, 2, "Checkout payload keeps both duplicate gift-card lines");
    eq(payload.items[0].giftRecipientEmail, "alice@example.com", "Payload[0] recipient intact");
    eq(payload.items[0].giftDeliverOn, "2026-09-01", "Payload[0] delivery date intact");
    eq(payload.items[1].giftRecipientEmail, "bobby@example.com", "Payload[1] recipient intact");
    eq(payload.items[1].giftDeliverOn, "2026-08-15", "Payload[1] delivery date intact");
  }

  // =========================================================================
  // 6. openGiftModal CSS delegation, fallback loader, and window global hygiene
  // =========================================================================
  {
    function createModalCssHarness(opts = {}) {
      const appendedLinks = [];
      const existingLinks = (opts.existingLinks || []).slice();
      const head = {
        children: appendedLinks,
        appendChild(node) {
          node.parentNode = head;
          appendedLinks.push(node);
          if (opts.onAppendLink) opts.onAppendLink(node);
          return node;
        },
        removeChild(node) {
          const idx = appendedLinks.indexOf(node);
          if (idx !== -1) appendedLinks.splice(idx, 1);
          node.parentNode = null;
          return node;
        }
      };

      const modal = makeEl("giftCardModal");
      modal.open = false;
      modal._showModalCalls = 0;
      modal.showModal = function () {
        this._showModalCalls += 1;
        this.open = true;
      };
      modal.querySelector = () => null;

      const docListeners = {};
      const document = {
        head,
        body: makeEl("body"),
        documentElement: makeEl("html"),
        activeElement: null,
        querySelectorAll() {
          return [];
        },
        querySelector(sel) {
          const allLinks = existingLinks.concat(appendedLinks);
          const exactMatch = sel.match(/^link\[rel="stylesheet"\]\[href="([^"]+)"\]$/);
          if (exactMatch) {
            return allLinks.find((l) => l.rel === "stylesheet" && l.href === exactMatch[1]) || null;
          }
          const containsMatch = sel.match(/^link\[rel="stylesheet"\]\[href\*="([^"]+)"\]$/);
          if (containsMatch) {
            return (
              allLinks.find(
                (l) =>
                  l.rel === "stylesheet" &&
                  typeof l.href === "string" &&
                  l.href.includes(containsMatch[1])
              ) || null
            );
          }
          return null;
        },
        getElementById(id) {
          if (id === "giftCardModal") return modal;
          return null;
        },
        createElement(tag) {
          return {
            tagName: String(tag).toUpperCase(),
            rel: "",
            href: "",
            parentNode: null,
            onload: null,
            onerror: null
          };
        },
        addEventListener(type, fn) {
          (docListeners[type] = docListeners[type] || []).push(fn);
        },
        dispatchEvent(evt) {
          (docListeners[evt.type] || []).forEach((fn) => fn(evt));
        }
      };

      let hydrateCalls = 0;
      const win = {
        document,
        location: { hash: opts.hash || "" },
        YL_UTILS: {
          hydrateDialog(el) {
            hydrateCalls += 1;
            el._hydrated = true;
          }
        }
      };
      if (opts.loadLazyStylesheet) {
        win.YL_LOAD_LAZY_STYLESHEET = opts.loadLazyStylesheet;
      }

      const mod = { exports: {} };
      const sandbox = {
        window: win,
        document,
        module: mod,
        exports: mod.exports,
        setTimeout: (fn) => {
          fn();
          return 1;
        },
        clearTimeout() {},
        Promise,
        Error,
        console
      };
      sandbox.globalThis = sandbox;
      sandbox.self = win;

      vm.createContext(sandbox);
      vm.runInContext(giftCardSrc, sandbox, { filename: "gift-card.js" });

      return {
        window: win,
        document,
        modal,
        appendedLinks,
        exports: mod.exports,
        getHydrateCalls: () => hydrateCalls
      };
    }

    // 6a. Window global hygiene: YL_OPEN_GIFT_MODAL omitted; YL_INIT_GIFT_CARD & module.exports kept
    {
      const h = createGiftCardHarness();
      eq(
        Object.hasOwn(h.window, "YL_OPEN_GIFT_MODAL"),
        false,
        "gift-card.js does not attach unused window.YL_OPEN_GIFT_MODAL"
      );
      eq(
        typeof h.window.YL_INIT_GIFT_CARD,
        "function",
        "gift-card.js retains window.YL_INIT_GIFT_CARD"
      );

      const m = createModalCssHarness();
      eq(
        Object.hasOwn(m.window, "YL_OPEN_GIFT_MODAL"),
        false,
        "modal harness confirms window.YL_OPEN_GIFT_MODAL is omitted"
      );
      eq(
        typeof m.exports.openGiftModal,
        "function",
        "gift-card.js retains module.exports.openGiftModal"
      );
    }

    // 6b. openGiftModal delegates to window.YL_LOAD_LAZY_STYLESHEET when loadCssFn is omitted
    {
      const lazyCalls = [];
      const m = createModalCssHarness({
        loadLazyStylesheet(href) {
          lazyCalls.push(href);
          return Promise.resolve();
        }
      });
      const opener = makeEl("giftLink");
      await m.exports.openGiftModal(opener, m.modal);
      eq(
        lazyCalls,
        ["/assets/css/gift-card.css"],
        "openGiftModal delegates stylesheet loading to window.YL_LOAD_LAZY_STYLESHEET"
      );
      eq(
        m.appendedLinks.length,
        0,
        "delegating to window.YL_LOAD_LAZY_STYLESHEET skips loadGiftCardCssFallback link injection"
      );
      eq(m.modal.open, true, "openGiftModal opens modal after YL_LOAD_LAZY_STYLESHEET resolves");
      eq(m.modal._showModalCalls, 1, "openGiftModal calls modal.showModal once");
      eq(m.getHydrateCalls(), 1, "openGiftModal hydrates modal before opening");

      // Explicit loadCssFn takes precedence over window.YL_LOAD_LAZY_STYLESHEET
      const explicitCalls = [];
      m.modal.open = false;
      await m.exports.openGiftModal(opener, m.modal, (href) => {
        explicitCalls.push(href);
        return Promise.resolve();
      });
      eq(
        explicitCalls,
        ["/assets/css/gift-card.css"],
        "explicit loadCssFn takes precedence over window.YL_LOAD_LAZY_STYLESHEET"
      );
      eq(
        lazyCalls.length,
        1,
        "window.YL_LOAD_LAZY_STYLESHEET is not called when explicit loadCssFn is passed"
      );
    }

    // 6c. Browser click listener delegates to window.YL_LOAD_LAZY_STYLESHEET even on rejection
    {
      const lazyCalls = [];
      const m = createModalCssHarness({
        loadLazyStylesheet(href) {
          lazyCalls.push(href);
          return Promise.reject(new Error("lazy css failure"));
        }
      });
      const trigger = makeEl("giftTrigger");
      trigger.closest = (sel) => (sel === 'a[href="#gift-cards"]' ? trigger : null);
      let prevented = false;
      m.document.dispatchEvent({
        type: "click",
        target: trigger,
        preventDefault() {
          prevented = true;
        }
      });
      await flushMicrotasks();
      eq(prevented, true, "click on a[href='#gift-cards'] calls preventDefault");
      eq(
        lazyCalls,
        ["/assets/css/gift-card.css"],
        "browser click flow delegates CSS loading to window.YL_LOAD_LAZY_STYLESHEET"
      );
      eq(
        m.modal.open,
        true,
        "openGiftModal still opens functional dialog when YL_LOAD_LAZY_STYLESHEET rejects"
      );
    }

    // 6d. Fallback loader (early load order before main.js): loads link on onload
    {
      let createdLink = null;
      const m = createModalCssHarness({
        onAppendLink(link) {
          createdLink = link;
        }
      });
      const openPromise = m.exports.openGiftModal(null, m.modal);
      check("fallback appends <link> when YL_LOAD_LAZY_STYLESHEET is absent", createdLink !== null);
      eq(createdLink.rel, "stylesheet", "fallback link sets rel='stylesheet'");
      eq(
        createdLink.href,
        "/assets/css/gift-card.css",
        "fallback link sets href='/assets/css/gift-card.css'"
      );
      eq(m.modal.open, false, "modal waits for fallback stylesheet onload before opening");
      createdLink.onload();
      await openPromise;
      eq(m.modal.open, true, "modal opens after fallback stylesheet onload");
      eq(m.appendedLinks.length, 1, "one fallback stylesheet link remains in head");
    }

    // 6e. Fallback loader deduplication when stylesheet link already exists in DOM
    {
      const m = createModalCssHarness({
        existingLinks: [{ rel: "stylesheet", href: "/assets/css/gift-card.css?v=2.0" }]
      });
      await m.exports.openGiftModal(null, m.modal);
      eq(
        m.appendedLinks.length,
        0,
        "fallback deduplicates when matching gift-card.css link already exists"
      );
      eq(m.modal.open, true, "modal opens immediately when stylesheet is already present");
    }

    // 6f. Fallback loader onerror removes failed link, opens modal cleanly, and allows retry
    {
      const appended = [];
      const m = createModalCssHarness({
        onAppendLink(link) {
          appended.push(link);
        }
      });
      const firstOpen = m.exports.openGiftModal(null, m.modal);
      eq(appended.length, 1, "first fallback open appends a <link>");
      appended[0].onerror(new Error("404"));
      await firstOpen;
      eq(m.appendedLinks.length, 0, "fallback onerror removes failed <link> from head");
      eq(
        m.modal.open,
        true,
        "openGiftModal catches fallback onerror rejection and still opens modal"
      );

      // Retry after error appends a fresh <link> and resolves on onload
      m.modal.open = false;
      const retryOpen = m.exports.openGiftModal(null, m.modal);
      eq(appended.length, 2, "subsequent open after fallback error retries with a new <link>");
      appended[1].onload();
      await retryOpen;
      eq(m.modal.open, true, "retry after fallback error opens modal on onload");
      eq(m.appendedLinks.length, 1, "successful retry leaves <link> attached in head");
    }
  }

  // =========================================================================
  // 7. Occasion themes, live card preview, XSS safety, cart persistence & parity
  // =========================================================================
  {
    const h = createGiftCardHarness();
    const bySlug = Object.fromEntries(
      h.themeSwatches.map((sw) => [sw.getAttribute("data-theme"), sw])
    );

    // Default theme on boot
    eq(h.els.giftCardPreview.getAttribute("data-theme"), "classic", "default theme is classic");
    eq(
      h.els.addGiftCardBtn.getAttribute("data-item-custom6-name"),
      "Occasion Theme",
      "boot writes data-item-custom6-name='Occasion Theme'"
    );
    eq(
      h.els.addGiftCardBtn.getAttribute("data-item-custom6-value"),
      "classic",
      "boot writes data-item-custom6-value='classic'"
    );

    // Clicking each theme swatch updates preview, aria-pressed, and custom6 attribute
    for (const [slug, edition] of [
      ["birthday", "BIRTHDAY EDITION"],
      ["thank-you", "THANK YOU EDITION"],
      ["self-care", "SELF-CARE EDITION"],
      ["holiday", "HOLIDAY EDITION"],
      ["classic", "CLASSIC EDITION"]
    ]) {
      bySlug[slug].click();
      eq(
        h.els.giftCardPreview.getAttribute("data-theme"),
        slug,
        `clicking ${slug} updates #giftCardPreview data-theme`
      );
      eq(
        h.els.giftCardThemeLabel.textContent,
        edition,
        `clicking ${slug} updates #giftCardThemeLabel`
      );
      eq(
        bySlug[slug].getAttribute("aria-pressed"),
        "true",
        `clicking ${slug} sets aria-pressed='true'`
      );
      eq(
        h.els.addGiftCardBtn.getAttribute("data-item-custom6-value"),
        slug,
        `clicking ${slug} writes data-item-custom6-value`
      );
    }

    // Amount updates both #giftCardAmountDisplay and #giftCardPreviewAmount
    h.presetBtns.preset100.click();
    eq(h.els.giftCardAmountDisplay.textContent, "$100", "preset100 updates amount display");
    eq(h.els.giftCardPreviewAmount.textContent, "$100", "preset100 updates preview amount");

    // Live preview mirrors recipient, sender, message, and send date via textContent (XSS-safe)
    const xss = '<img src=x onerror="alert(1)">';
    h.els.giftRecipientEmail.value = "friend@example.com";
    h.els.giftRecipientEmail.dispatch("input");
    h.els.giftSenderName.value = xss;
    h.els.giftSenderName.dispatch("input");
    h.els.giftMessage.value = xss;
    h.els.giftMessage.dispatch("input");
    h.els.giftDeliverOn.value = "2026-10-31";
    h.els.giftDeliverOn.dispatch("change");

    eq(
      h.els.giftCardPreviewRecipient.textContent,
      "friend@example.com",
      "live preview mirrors recipient email"
    );
    eq(h.els.giftCardPreviewSender.textContent, xss, "live preview sets sender via textContent");
    eq(
      h.els.giftCardPreviewMessage.textContent,
      `\u201c${xss}\u201d`,
      "live preview wraps message in quotes via textContent"
    );
    check(
      "live preview formats scheduled send date",
      /Oct 31, 2026/.test(h.els.giftCardPreviewDate.textContent),
      h.els.giftCardPreviewDate.textContent
    );

    // Clearing deliver date falls back to Right away
    h.els.giftDeliverOn.value = "";
    h.els.giftDeliverOn.dispatch("change");
    eq(
      h.els.giftCardPreviewDate.textContent,
      "Right away",
      "blank deliverOn shows Right away in preview"
    );

    // Cart persistence: assets/js/cart.js preserves giftTheme in list and checkout payload
    let cartItems = [];
    cartItems = cart.addToList(cartItems, {
      id: "yallternative-gift-card",
      name: "Y'allternative Gift Card",
      price: 50,
      variant: "Preset $50",
      giftRecipient: "friend@example.com",
      giftSender: "Alex",
      giftMessage: "Happy birthday!",
      giftTheme: "birthday"
    });
    eq(cartItems[0].giftTheme, "birthday", "cart.addToList preserves giftTheme");
    const checkoutPayload = cart.toCheckoutPayload(cartItems);
    eq(
      checkoutPayload.items[0].giftTheme,
      "birthday",
      "cart.toCheckoutPayload forwards giftTheme to checkout"
    );

    // Parity between assets/data/gift-card-themes.json and workers/routes/gift-cards.js
    const themesJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets", "data", "gift-card-themes.json"), "utf8")
    );
    const { GIFT_CARD_THEMES } = await import("../workers/routes/gift-cards.js");
    eq(themesJson.themes.length, 5, "gift-card-themes.json defines 5 occasion themes");
    for (const t of themesJson.themes) {
      const workerTheme = GIFT_CARD_THEMES[t.slug];
      check(`worker GIFT_CARD_THEMES includes slug '${t.slug}'`, Boolean(workerTheme));
      if (workerTheme) {
        eq(workerTheme.label, t.label, `${t.slug} label matches JSON`);
        eq(workerTheme.emailHeading, t.emailHeading, `${t.slug} emailHeading matches JSON`);
        eq(workerTheme.emailSubject, t.emailSubject, `${t.slug} emailSubject matches JSON`);
        eq(workerTheme.emailAccent, t.emailAccent, `${t.slug} emailAccent matches JSON`);
      }
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
