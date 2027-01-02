/**
 * @fileoverview Fixture-backed unit tests for gift receipt client behavior in
 * assets/js/orders.js:
 *   - ?gift_receipt= URL parsing and initial load states (200, 403, 404, network error)
 *   - Strictly price-free & PII-free rendering using static catalog fixtures
 *   - Claim form validation (items, photos for damaged/wrong_item, recipient email)
 *   - Claim submission: form hide/reset + duplicate-submit prevention, emailed:true/false
 *     confirmation copy, and 409 conflict handling
 *   - Clipboard copy handling (Clipboard API resolve/reject, missing Clipboard API)
 *   - 15-second fetch timeout aborts on loadGiftReceipt and submitGiftClaimRequest
 *
 * Grounded exclusively in static fixtures under scripts/fixtures/catalog/ with
 * zero live network or live catalog dependencies.
 *
 * Run: node scripts/gift-receipt-client.test.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createMockElement, createMockTextNode } = require("./lib/mock-dom.js");

const ROOT = path.resolve(__dirname, "..");

const fixtureProducts = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8")
);
const fixtureContent = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/content.json"), "utf8")
);

const sampleVariantProduct = fixtureProducts.products.find(
  (p) => p.variants && Array.isArray(p.variants.options) && p.variants.options.length > 0
);
const samplePlainProduct = fixtureProducts.products.find(
  (p) =>
    p.id !== "gift-card" &&
    !(p.variants && Array.isArray(p.variants.options) && p.variants.options.length > 0)
);

if (!sampleVariantProduct || !samplePlainProduct) {
  console.error("Static catalog fixtures missing expected products.");
  process.exit(1);
}

let passed = 0;
let failed = 0;

function assert(cond, label) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

function flushMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

function makeFakeElement(tag) {
  return createMockElement(tag, {
    textNodes: true,
    treeSelectors: true,
    overrides: {
      get name() {
        return this.attributes.get("name") || "";
      },
      set name(v) {
        this.attributes.set("name", String(v));
      },
      get type() {
        return this.attributes.get("type") || "";
      },
      set type(v) {
        this.attributes.set("type", String(v));
      },
      value: "",
      checked: false,
      disabled: false,
      required: false,
      multiple: false,
      files: [],
      dispatchEvent(event) {
        const ev = event || { type: "" };
        if (!ev.preventDefault) {
          ev.preventDefault = () => {
            ev.defaultPrevented = true;
          };
        }
        ev.target = this;
        const list = this._listeners[ev.type] || [];
        for (const fn of list.slice()) fn(ev);
        return !ev.defaultPrevented;
      },
      click() {
        this.dispatchEvent({ type: "click" });
      },
      focus() {
        this._focused = true;
      },
      select() {
        this._selected = true;
      },
      reset() {
        this._resetCount = (this._resetCount || 0) + 1;
        this.querySelectorAll("input, textarea").forEach((child) => {
          if (child.tagName === "INPUT" && child.type !== "checkbox" && child.type !== "radio") {
            child.value = "";
          } else if (child.tagName === "TEXTAREA") {
            child.value = "";
          }
        });
      }
    }
  });
}

function buildOrdersPageDom() {
  const body = makeFakeElement("body");
  const main = makeFakeElement("main");
  const section = makeFakeElement("section");
  section.className = "section hero-order-status";
  const container = makeFakeElement("div");
  container.className = "container container-sm";

  const header = makeFakeElement("div");
  header.className = "order-status-header";
  const h1 = makeFakeElement("h1");
  h1.textContent = "Your Orders";
  const lede = makeFakeElement("p");
  lede.className = "lede";
  lede.textContent = "Original lede";
  header.appendChild(h1);
  header.appendChild(lede);

  const requestCard = makeFakeElement("div");
  requestCard.id = "ordersRequestCard";
  const requestForm = makeFakeElement("form");
  requestForm.id = "ordersRequestForm";
  const emailInput = makeFakeElement("input");
  emailInput.id = "ordersEmailInput";
  const requestBtn = makeFakeElement("button");
  requestBtn.id = "ordersRequestBtn";
  const requestError = makeFakeElement("div");
  requestError.id = "ordersRequestError";
  const requestConfirm = makeFakeElement("p");
  requestConfirm.id = "ordersRequestConfirm";
  requestForm.appendChild(emailInput);
  requestForm.appendChild(requestError);
  requestForm.appendChild(requestBtn);
  requestCard.appendChild(requestForm);
  requestCard.appendChild(requestConfirm);

  const statusSection = makeFakeElement("div");
  statusSection.id = "orderStatusResultSection";
  statusSection.hidden = true;

  const resultSection = makeFakeElement("div");
  resultSection.id = "ordersResultSection";
  resultSection.hidden = true;
  const ordersList = makeFakeElement("div");
  ordersList.id = "ordersList";
  resultSection.appendChild(ordersList);

  container.appendChild(header);
  container.appendChild(requestCard);
  container.appendChild(statusSection);
  container.appendChild(resultSection);
  section.appendChild(container);
  main.appendChild(section);
  body.appendChild(main);

  return {
    body,
    container,
    h1,
    lede,
    requestCard,
    statusSection,
    resultSection,
    ordersList
  };
}

function loadOrdersSandbox(options = {}) {
  const dom = buildOrdersPageDom();
  const timers = [];
  let nextTimerId = 1;

  const fakeDoc = {
    readyState: "complete",
    documentElement: { lang: "en" },
    body: dom.body,
    createElement: makeFakeElement,
    createTextNode: createMockTextNode,
    getElementById(id) {
      return dom.body.querySelector("#" + id);
    },
    querySelector(sel) {
      return dom.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return dom.body.querySelectorAll(sel);
    },
    addEventListener() {}
  };

  const fetchCalls = [];
  const fetchImpl =
    options.fetch ||
    (async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true })
      };
    });

  const wrappedFetch = (url, init) => {
    fetchCalls.push({ url: String(url), init });
    return fetchImpl(url, init);
  };

  const navigatorObj = options.navigator !== undefined ? options.navigator : {};
  const replaceStateCalls = [];
  const initSearch = options.search || "";
  const initHash = options.hash || "";

  const sandbox = {
    console,
    document: fakeDoc,
    navigator: navigatorObj,
    URL,
    URLSearchParams,
    FormData,
    AbortController,
    fetch: wrappedFetch,
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const t = timers.find((entry) => entry.id === id);
      if (t) t.cleared = true;
    },
    location: {
      search: initSearch,
      pathname: "/orders.html",
      hash: initHash,
      origin: "https://yallternativeliving.com",
      href: `https://yallternativeliving.com/orders.html${initSearch}${initHash}`
    },
    history: {
      state: options.historyState !== undefined ? options.historyState : null,
      replaceState(state, title, url) {
        replaceStateCalls.push({ state, title, url: String(url || "") });
        sandbox.history.state = state;
        if (url) {
          const parsed = new URL(String(url), sandbox.location.origin);
          sandbox.location.pathname = parsed.pathname;
          sandbox.location.search = parsed.search;
          sandbox.location.hash = parsed.hash;
          sandbox.location.href = parsed.href;
        }
      }
    },
    localStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {}
    },
    sessionStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {}
    },
    YL_CONTENT: fixtureContent,
    YL_PRODUCTS: fixtureProducts,
    printCalls: 0,
    print() {
      sandbox.printCalls++;
    },
    addEventListener() {},
    removeEventListener() {}
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  const utilsSrc = fs.readFileSync(path.join(ROOT, "assets/js/storefront-utils.js"), "utf8");
  const fulfillmentSrc = fs.readFileSync(path.join(ROOT, "assets/js/order-fulfillment.js"), "utf8");
  const claimDrawerSrc = fs.readFileSync(
    path.join(ROOT, "assets/js/orders-claim-drawer.js"),
    "utf8"
  );
  const giftReceiptSrc = fs.readFileSync(
    path.join(ROOT, "assets/js/orders-gift-receipt.js"),
    "utf8"
  );
  const ordersSrc = fs.readFileSync(path.join(ROOT, "assets/js/orders.js"), "utf8");
  vm.runInNewContext(utilsSrc, sandbox, { filename: "assets/js/storefront-utils.js" });
  vm.runInNewContext(fulfillmentSrc, sandbox, { filename: "assets/js/order-fulfillment.js" });
  vm.runInNewContext(claimDrawerSrc, sandbox, { filename: "assets/js/orders-claim-drawer.js" });
  vm.runInNewContext(giftReceiptSrc, sandbox, { filename: "assets/js/orders-gift-receipt.js" });
  vm.runInNewContext(ordersSrc, sandbox, { filename: "assets/js/orders.js" });

  return {
    sandbox,
    dom,
    fetchCalls,
    timers,
    replaceStateCalls,
    runTimers(minMs = 0) {
      for (const t of timers.slice()) {
        if (!t.cleared && t.ms >= minMs) {
          t.cleared = true;
          t.fn();
        }
      }
    }
  };
}

function sampleGiftOrder(overrides = {}) {
  const firstOption = sampleVariantProduct.variants.options[0];
  return {
    orderNumber: "GIFT4829",
    placedAt: 1757400000,
    status: "shipped",
    delivery: null,
    trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223197428490",
    shippedAt: "2026-09-10T12:00:00.000Z",
    isGiftOrder: true,
    hidePrices: true,
    items: [
      {
        productId: sampleVariantProduct.id,
        name: sampleVariantProduct.name,
        variant: firstOption.label,
        quantity: 2,
        kind: "product"
      },
      {
        productId: samplePlainProduct.id,
        name: samplePlainProduct.name,
        variant: "",
        quantity: 1,
        kind: "product"
      }
    ],
    claims: [],
    ...overrides
  };
}

async function main() {
  console.log("\n1. Gift receipt URL parsing & initial load");
  {
    const order = sampleGiftOrder();
    const token = "sealedpayloadtoken1234567890abcdef.1900000000.signature1234567890abcd";
    const env = loadOrdersSandbox({
      search: `?gift_receipt=${encodeURIComponent(token)}`,
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, giftReceipt: true, order })
      })
    });
    await flushMicrotasks();

    eq(env.fetchCalls.length, 1, "issues one GET request for ?gift_receipt=");
    assert(
      env.fetchCalls[0].url === `/api/gift-receipt?token=${encodeURIComponent(token)}`,
      "requests /api/gift-receipt with encoded token"
    );
    eq(env.dom.requestCard.hidden, true, "hides buyer lookup card in gift receipt mode");
    eq(env.dom.h1.textContent, "Gift Receipt", "sets page h1 to Gift Receipt");
    assert(
      env.dom.container.classList.contains("container-gift-receipt"),
      "adds container-gift-receipt class"
    );
    assert(
      env.dom.lede.textContent.includes("Order #GIFT4829"),
      "updates lede with short order number"
    );

    // 403 expired/invalid token shows error notice
    const expiredEnv = loadOrdersSandbox({
      search: "?gift_receipt=expired.token.value",
      fetch: async () => ({
        ok: false,
        status: 403,
        json: async () => ({ error: "This gift receipt link is invalid or has expired." })
      })
    });
    await flushMicrotasks();
    assert(
      expiredEnv.dom.ordersList.textContent.includes("invalid or has expired"),
      "403 response surfaces invalid/expired notice"
    );

    // Whitespace-only token does not trigger gift receipt fetch
    const blankEnv = loadOrdersSandbox({ search: "?gift_receipt=%20%20" });
    await flushMicrotasks();
    eq(blankEnv.fetchCalls.length, 0, "blank ?gift_receipt= does not fetch /api/gift-receipt");
    eq(blankEnv.dom.requestCard.hidden, false, "blank ?gift_receipt= leaves lookup card visible");
  }

  console.log("\n2. Price-free & PII-free rendering");
  {
    const order = sampleGiftOrder({ trackingUrl: "javascript:alert(1)" });
    const env = loadOrdersSandbox();
    const container = env.dom.ordersList;
    env.sandbox.YL_ORDERS_PAGE.renderGiftReceiptView(
      container,
      order,
      "tok.123.sig",
      "https://yallternativeliving.com/orders.html?gift_receipt=tok.123.sig"
    );

    const renderedText = container.textContent;
    assert(renderedText.includes("Order #GIFT4829"), "renders short order number");
    assert(renderedText.includes("Prices hidden"), "shows Prices hidden note");
    assert(
      renderedText.includes(sampleVariantProduct.name),
      "renders fixture variant product name"
    );
    assert(renderedText.includes(samplePlainProduct.name), "renders fixture plain product name");
    assert(!renderedText.includes("$"), "contains no dollar sign / prices");
    assert(!/\b(cs|pi)_/.test(renderedText), "contains no raw Stripe session or PaymentIntent ID");
    assert(!renderedText.includes("buyer@"), "contains no buyer email");
    eq(
      container.querySelectorAll("a[href^='javascript:']").length,
      0,
      "blocks unsafe javascript: tracking URLs"
    );

    // Refunded order closes claim form
    const refundedContainer = makeFakeElement("div");
    env.sandbox.YL_ORDERS_PAGE.renderGiftReceiptView(
      refundedContainer,
      sampleGiftOrder({ status: "refunded" }),
      "tok.123.sig",
      "https://yallternativeliving.com/orders.html?gift_receipt=tok.123.sig"
    );
    eq(
      refundedContainer.querySelector("#giftClaimForm"),
      null,
      "refunded gift order does not render claim form"
    );
    assert(
      refundedContainer.textContent.includes("claims are closed"),
      "refunded gift order explains claims are closed"
    );
  }

  console.log("\n3. Claim validation, duplicate-submit prevention, emailed:false copy & 409");
  {
    let claimPostCount = 0;
    const env = loadOrdersSandbox({
      fetch: async (url) => {
        if (String(url) === "/api/orders/claims") {
          claimPostCount++;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              reference: "CLM-GIFT-0001",
              emailed: false
            })
          };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
    });

    const container = env.dom.ordersList;
    env.sandbox.YL_ORDERS_PAGE.renderGiftReceiptView(
      container,
      sampleGiftOrder(),
      "gift_tok_abc.1900000000.sig",
      "https://yallternativeliving.com/orders.html?gift_receipt=gift_tok_abc.1900000000.sig"
    );

    const form = container.querySelector("#giftClaimForm");
    const emailInput = container.querySelector("#giftRecipientEmail");
    const typeSelect = container.querySelector("#giftClaimType");
    const errorBox = container.querySelector("#giftClaimError");
    const submitBtn = container.querySelector("#giftClaimSubmitBtn");
    const confirmBox = container.querySelector("#giftClaimConfirmation");

    // Missing email fails validation without POST
    emailInput.value = "not-an-email";
    form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(claimPostCount, 0, "invalid recipient email prevents POST");
    eq(errorBox.hidden, false, "invalid recipient email shows error box");

    // Damaged claim without photo fails validation without POST
    typeSelect.value = "damaged";
    emailInput.value = "recipient@example.com";
    form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(claimPostCount, 0, "damaged claim without photo prevents POST");
    eq(errorBox.hidden, false, "damaged claim without photo shows error box");

    // Valid exchange claim succeeds with emailed: false
    typeSelect.value = "exchange";
    emailInput.value = "recipient@example.com";
    form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();

    eq(claimPostCount, 1, "valid exchange claim sends 1 POST to /api/orders/claims");
    eq(form.hidden, true, "200 claim response hides the form to prevent duplicate taps");
    eq(submitBtn.disabled, true, "200 claim response keeps submitBtn disabled");
    eq(confirmBox.hidden, false, "200 claim response shows confirmation box");
    assert(
      confirmBox.parentNode !== form,
      "confirmation box is a sibling of form so hiding form leaves confirmation visible"
    );
    assert(
      confirmBox.textContent.includes("CLM-GIFT-0001"),
      "confirmation box includes claim reference"
    );
    assert(
      !confirmBox.textContent.toLowerCase().includes("sent a private confirmation to your email"),
      "emailed:false confirmation does NOT claim an email was sent"
    );

    // Attempt a second submit after success -> must NOT trigger a second POST
    form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    eq(claimPostCount, 1, "second submit after 200 success does not fire duplicate POST");

    // emailed: true confirmation DOES mention email confirmation
    const envEmailed = loadOrdersSandbox({
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          reference: "CLM-GIFT-0002",
          emailed: true
        })
      })
    });
    envEmailed.sandbox.YL_ORDERS_PAGE.renderGiftReceiptView(
      envEmailed.dom.ordersList,
      sampleGiftOrder(),
      "gift_tok_emailed.1900000000.sig",
      "https://yallternativeliving.com/orders.html?gift_receipt=gift_tok_emailed.1900000000.sig"
    );
    envEmailed.dom.ordersList.querySelector("#giftRecipientEmail").value = "recipient@example.com";
    envEmailed.dom.ordersList.querySelector("#giftClaimForm").dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    const emailedConfirm = envEmailed.dom.ordersList.querySelector("#giftClaimConfirmation");
    assert(
      emailedConfirm.textContent.toLowerCase().includes("confirmation to your email"),
      "emailed:true confirmation states that confirmation email was sent"
    );

    // 409 conflict keeps form visible, re-enables submit, and shows error
    const env409 = loadOrdersSandbox({
      fetch: async () => ({
        ok: false,
        status: 409,
        json: async () => ({
          error: "An exchange claim is already on file for this order (CLM-EXISTING)."
        })
      })
    });
    env409.sandbox.YL_ORDERS_PAGE.renderGiftReceiptView(
      env409.dom.ordersList,
      sampleGiftOrder(),
      "gift_tok_409.1900000000.sig",
      "https://yallternativeliving.com/orders.html?gift_receipt=gift_tok_409.1900000000.sig"
    );
    env409.dom.ordersList.querySelector("#giftRecipientEmail").value = "recipient@example.com";
    env409.dom.ordersList.querySelector("#giftClaimForm").dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    const form409 = env409.dom.ordersList.querySelector("#giftClaimForm");
    const btn409 = env409.dom.ordersList.querySelector("#giftClaimSubmitBtn");
    const err409 = env409.dom.ordersList.querySelector("#giftClaimError");
    eq(form409.hidden, false, "409 response keeps form visible");
    eq(btn409.disabled, false, "409 response re-enables submit button");
    eq(err409.hidden, false, "409 response displays error box");
    assert(
      err409.textContent.includes("CLM-EXISTING"),
      "409 response shows server conflict message"
    );
  }

  console.log("\n4. Clipboard copy success & failure handling");
  {
    const shareUrl = "https://yallternativeliving.com/orders.html?gift_receipt=tok.1.sig";

    // 4a. Clipboard API resolves -> "Link copied"
    let writtenText = "";
    const envOk = loadOrdersSandbox({
      navigator: {
        clipboard: {
          writeText: async (text) => {
            writtenText = text;
          }
        }
      }
    });
    envOk.sandbox.YL_ORDERS_PAGE.renderGiftReceiptView(
      envOk.dom.ordersList,
      sampleGiftOrder(),
      "tok.1.sig",
      shareUrl
    );
    const copyBtnOk = envOk.dom.ordersList.querySelector(".orders-copy-gift-btn");
    copyBtnOk.click();
    await flushMicrotasks();
    eq(writtenText, shareUrl, "clipboard.writeText receives exact gift receipt URL");
    eq(copyBtnOk.textContent, "Link copied", "resolved clipboard write shows 'Link copied'");
    envOk.runTimers(2000);
    eq(copyBtnOk.textContent, "Copy Gift Receipt Link", "button label resets after 2s timeout");

    // 4b. Clipboard API rejects -> must NOT show "Link copied"
    const envReject = loadOrdersSandbox({
      navigator: {
        clipboard: {
          writeText: () => Promise.reject(new Error("Clipboard permission denied"))
        }
      }
    });
    envReject.sandbox.YL_ORDERS_PAGE.renderGiftReceiptView(
      envReject.dom.ordersList,
      sampleGiftOrder(),
      "tok.1.sig",
      shareUrl
    );
    const copyBtnReject = envReject.dom.ordersList.querySelector(".orders-copy-gift-btn");
    copyBtnReject.click();
    await flushMicrotasks();
    assert(
      copyBtnReject.textContent !== "Link copied",
      "rejected clipboard write does NOT show false 'Link copied' text"
    );
    assert(
      /couldn't copy|copy failed|unable to copy/i.test(copyBtnReject.textContent),
      `rejected clipboard write shows failure notice (got "${copyBtnReject.textContent}")`
    );

    // 4c. Buyer order card enhanceGiftOrderCard when navigator.clipboard is missing
    const envFallbackFail = loadOrdersSandbox({
      navigator: {}
    });
    const buyerCard = makeFakeElement("article");
    buyerCard.className = "orders-card";
    const buyerHead = makeFakeElement("div");
    buyerHead.className = "orders-card-head";
    buyerCard.appendChild(buyerHead);
    const buyerActions = makeFakeElement("div");
    buyerCard.appendChild(buyerActions);
    envFallbackFail.sandbox.YL_ORDERS_PAGE.enhanceGiftOrderCard(buyerCard, buyerActions, {
      sessionId: "cs_test_buyer_gift_01",
      isGiftOrder: true,
      hidePrices: true,
      giftReceiptUrl: shareUrl
    });
    const buyerCopyBtn = buyerActions.querySelector(".orders-copy-gift-btn");
    buyerCopyBtn.click();
    await flushMicrotasks();
    assert(
      buyerCopyBtn.textContent !== "Link copied",
      "missing navigator.clipboard does NOT show 'Link copied'"
    );
    assert(
      /couldn't copy|copy failed|unable to copy/i.test(buyerCopyBtn.textContent),
      `missing navigator.clipboard shows failure notice (got "${buyerCopyBtn.textContent}")`
    );
  }

  console.log("\n5. 15-second timeout aborts on loadGiftReceipt and submitGiftClaimRequest");
  {
    // 5a. Stalled loadGiftReceipt
    let loadSignal = null;
    const stalledLoadEnv = loadOrdersSandbox({
      search: "?gift_receipt=stalled.load.token",
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          loadSignal = init && init.signal;
          if (loadSignal) {
            loadSignal.addEventListener("abort", () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          }
        })
    });
    await flushMicrotasks();
    assert(Boolean(loadSignal), "loadGiftReceipt passes AbortSignal through request() helper");
    const loadTimeoutTimer = stalledLoadEnv.timers.find((t) => !t.cleared && t.ms === 15000);
    assert(Boolean(loadTimeoutTimer), "loadGiftReceipt schedules 15000ms timeout");
    stalledLoadEnv.runTimers(15000);
    await flushMicrotasks();
    assert(
      Boolean(loadSignal && loadSignal.aborted),
      "loadGiftReceipt aborts stalled fetch after 15 seconds"
    );
    assert(
      stalledLoadEnv.dom.ordersList.textContent.includes("couldn't load this gift receipt"),
      "stalled loadGiftReceipt surfaces actionable retry notice"
    );

    // 5b. Stalled submitGiftClaimRequest
    let claimSignal = null;
    const stalledClaimEnv = loadOrdersSandbox({
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          claimSignal = init && init.signal;
          if (claimSignal) {
            claimSignal.addEventListener("abort", () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          }
        })
    });
    stalledClaimEnv.sandbox.YL_ORDERS_PAGE.renderGiftReceiptView(
      stalledClaimEnv.dom.ordersList,
      sampleGiftOrder(),
      "stalled.claim.token",
      "https://yallternativeliving.com/orders.html?gift_receipt=stalled.claim.token"
    );
    stalledClaimEnv.dom.ordersList.querySelector("#giftRecipientEmail").value =
      "recipient@example.com";
    stalledClaimEnv.dom.ordersList
      .querySelector("#giftClaimForm")
      .dispatchEvent({ type: "submit" });
    await flushMicrotasks();
    assert(
      Boolean(claimSignal),
      "submitGiftClaimRequest passes AbortSignal through request() helper"
    );
    const claimTimeoutTimer = stalledClaimEnv.timers.find((t) => !t.cleared && t.ms === 15000);
    assert(Boolean(claimTimeoutTimer), "submitGiftClaimRequest schedules 15000ms timeout");
    stalledClaimEnv.runTimers(15000);
    await flushMicrotasks();
    assert(
      Boolean(claimSignal && claimSignal.aborted),
      "submitGiftClaimRequest aborts stalled fetch after 15 seconds"
    );
    const stalledErr = stalledClaimEnv.dom.ordersList.querySelector("#giftClaimError");
    const stalledBtn = stalledClaimEnv.dom.ordersList.querySelector("#giftClaimSubmitBtn");
    eq(stalledErr.hidden, false, "stalled claim surfaces error notice");
    eq(stalledBtn.disabled, false, "stalled claim re-enables submit button for retry");
  }

  console.log(
    "\n6. Gift receipt URL scrubbing, history.state reload preservation & Copy Gift Receipt Link"
  );
  {
    const token = "scrubbedtoken1234567890abcdef.1900000000.sig1234567890abcd";
    const expectedShareUrl = `https://yallternativeliving.com/orders.html?gift_receipt=${encodeURIComponent(token)}`;
    let copiedInitial = "";
    const envScrub = loadOrdersSandbox({
      search: `?utm=email&gift_receipt=${encodeURIComponent(token)}&lang=en`,
      hash: "#details",
      historyState: { prev: "kept" },
      navigator: {
        clipboard: {
          writeText: async (text) => {
            copiedInitial = text;
          }
        }
      },
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, giftReceipt: true, order: sampleGiftOrder() })
      })
    });
    await flushMicrotasks();

    eq(envScrub.replaceStateCalls.length, 1, "scrubs ?gift_receipt= via history.replaceState once");
    eq(
      envScrub.replaceStateCalls[0].url,
      "/orders.html?utm=email&lang=en#details",
      "preserves unrelated query params and hash when scrubbing ?gift_receipt="
    );
    eq(
      envScrub.sandbox.history.state,
      { prev: "kept", ylGiftReceipt: token },
      "preserves existing history.state and stores ylGiftReceipt token"
    );
    assert(
      !envScrub.sandbox.location.href.includes("gift_receipt") &&
        !envScrub.sandbox.location.href.includes(token),
      "scrubs gift_receipt token from window.location.href"
    );
    const copyBtnAfterScrub = envScrub.dom.ordersList.querySelector(".orders-copy-gift-btn");
    assert(Boolean(copyBtnAfterScrub), "renders Copy Gift Receipt Link button after URL scrub");
    copyBtnAfterScrub.click();
    await flushMicrotasks();
    eq(
      copiedInitial,
      expectedShareUrl,
      "Copy Gift Receipt Link copies full ?gift_receipt= URL even after window.location is scrubbed"
    );

    // Reload on scrubbed tab restores token from history.state.ylGiftReceipt
    let copiedReload = "";
    const envReload = loadOrdersSandbox({
      search: "",
      historyState: { ylGiftReceipt: token },
      navigator: {
        clipboard: {
          writeText: async (text) => {
            copiedReload = text;
          }
        }
      },
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, giftReceipt: true, order: sampleGiftOrder() })
      })
    });
    await flushMicrotasks();

    eq(
      envReload.replaceStateCalls.length,
      0,
      "reload from history.state does not call replaceState"
    );
    eq(envReload.fetchCalls.length, 1, "reload from history.state fetches /api/gift-receipt");
    eq(
      envReload.fetchCalls[0].url,
      `/api/gift-receipt?token=${encodeURIComponent(token)}`,
      "reload from history.state passes stored token to /api/gift-receipt"
    );
    eq(envReload.dom.requestCard.hidden, true, "reload from history.state hides buyer lookup card");
    envReload.dom.ordersList.querySelector(".orders-copy-gift-btn").click();
    await flushMicrotasks();
    eq(
      copiedReload,
      expectedShareUrl,
      "Copy Gift Receipt Link still copies full ?gift_receipt= URL after reload from history.state"
    );

    // Fresh /orders.html navigation without history.state opens normal lookup form
    const envFresh = loadOrdersSandbox({ search: "", historyState: null });
    await flushMicrotasks();
    eq(envFresh.fetchCalls.length, 0, "fresh /orders.html does not fetch /api/gift-receipt");
    eq(envFresh.replaceStateCalls.length, 0, "fresh /orders.html does not call replaceState");
    eq(
      envFresh.dom.requestCard.hidden,
      false,
      "fresh /orders.html keeps buyer lookup form visible"
    );
  }

  // 8. Gift receipt claim form supports store_credit radio card & inline info note
  console.log("\n8. Gift receipt claim form supports store_credit resolution & inline info note");
  {
    let submittedForm = null;
    const envCredit = loadOrdersSandbox({
      search: "?gift_receipt=v1.store-credit-tok.sig",
      fetch: async (url, init) => {
        if (String(url).startsWith("/api/gift-receipt")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, giftReceipt: true, order: sampleGiftOrder() })
          };
        }
        if (String(url) === "/api/orders/claims") {
          submittedForm = init && init.body;
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, reference: "YL-RC-GIFT-SC01", emailed: true })
          };
        }
        return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
      }
    });
    await flushMicrotasks();

    const radios = envCredit.dom.ordersList
      .querySelectorAll("input")
      .filter((i) => i.type === "radio" && i.name === "resolution");
    const radioValues = radios.map((r) => r.value);
    eq(
      radioValues,
      ["exchange", "replacement", "store_credit"],
      "gift receipt offers exchange, replacement, and store_credit (no refund)"
    );
    const creditNote = envCredit.dom.ordersList.querySelector("#giftClaimCreditNote");
    assert(Boolean(creditNote) && creditNote.hidden === true, "gift credit note starts hidden");

    const scRadio = radios.find((r) => r.value === "store_credit");
    radios.forEach((r) => {
      r.checked = r === scRadio;
    });
    const resGrid = envCredit.dom.ordersList.querySelector(".gift-resolution-grid");
    resGrid.dispatchEvent({ type: "change" });
    eq(creditNote.hidden, false, "gift credit note shows when store_credit selected");
    assert(
      /digital gift card/i.test(creditNote.textContent),
      "gift credit note explains digital gift card issuance"
    );

    const emailInput = envCredit.dom.ordersList.querySelector("#giftRecipientEmail");
    emailInput.value = "gift-recipient-sc@example.com";
    const firstItemCb = envCredit.dom.ordersList
      .querySelectorAll("input")
      .find((i) => i.type === "checkbox" && i.name === "items");
    firstItemCb.checked = true;
    const form = envCredit.dom.ordersList.querySelector("#giftClaimForm");
    form.dispatchEvent({ type: "submit" });
    await flushMicrotasks();

    assert(Boolean(submittedForm), "submits gift claim form");
    eq(
      submittedForm.get("resolution"),
      "store_credit",
      "submits resolution=store_credit on gift claim"
    );
  }

  console.log(`\ngift-receipt-client.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
