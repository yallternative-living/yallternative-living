/**
 * @fileoverview Fixture-backed unit tests for gift receipt client behavior in
 * assets/js/orders.js:
 *   - ?gift_receipt= URL parsing and initial load states (200, 403, 404, network error)
 *   - Strictly price-free & PII-free rendering using static catalog fixtures
 *   - Claim form validation (items, photos for damaged/wrong_item, recipient email)
 *   - Claim submission: form hide/reset + duplicate-submit prevention, emailed:true/false
 *     confirmation copy, and 409 conflict handling
 *   - Clipboard copy handling (Clipboard API resolve/reject, execCommand fallback)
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

function matchesSimpleSelector(node, selector) {
  if (!node || node.nodeType !== 1) return false;
  const sel = selector.trim();
  if (!sel) return false;
  if (sel.includes(",")) {
    return sel.split(",").some((part) => matchesSimpleSelector(node, part));
  }
  if (sel.includes(" ")) {
    const parts = sel.split(/\s+/).filter(Boolean);
    const last = parts[parts.length - 1];
    if (!matchesSimpleSelector(node, last)) return false;
    let cur = node.parentNode;
    for (let i = parts.length - 2; i >= 0; i--) {
      let matched = false;
      while (cur) {
        if (matchesSimpleSelector(cur, parts[i])) {
          matched = true;
          cur = cur.parentNode;
          break;
        }
        cur = cur.parentNode;
      }
      if (!matched) return false;
    }
    return true;
  }

  let rest = sel;
  let checkedPseudo = false;
  if (rest.endsWith(":checked")) {
    checkedPseudo = true;
    rest = rest.slice(0, -":checked".length);
  }

  const attrMatches = [];
  rest = rest.replace(/\[([^\]=]+)(?:="([^"]*)")?\]/g, (_, k, v) => {
    attrMatches.push([k, v]);
    return "";
  });

  const tagMatch = /^([a-zA-Z0-9-]+)/.exec(rest);
  if (tagMatch) {
    if (node.tagName !== tagMatch[1].toUpperCase()) return false;
    rest = rest.slice(tagMatch[1].length);
  }

  const idMatch = /#([a-zA-Z0-9_-]+)/.exec(rest);
  if (idMatch) {
    if (node.id !== idMatch[1]) return false;
  }

  const classMatches = rest.match(/\.([a-zA-Z0-9_-]+)/g) || [];
  for (const cls of classMatches) {
    const name = cls.slice(1);
    const classes = String(node.className || "")
      .split(/\s+/)
      .filter(Boolean);
    if (!classes.includes(name)) return false;
  }

  for (const [attr, expectedVal] of attrMatches) {
    const actualVal =
      attr === "type" && node.type !== undefined
        ? node.type
        : attr === "name" && node.name !== undefined
          ? node.name
          : attr === "value" && node.value !== undefined
            ? node.value
            : node.getAttribute(attr);
    if (expectedVal === undefined) {
      if (actualVal === null || actualVal === undefined) return false;
    } else if (String(actualVal) !== expectedVal) {
      return false;
    }
  }

  if (checkedPseudo && !node.checked) return false;
  return true;
}

function collectAll(root, predicate, out = []) {
  for (const child of root.childNodes || []) {
    if (predicate(child)) out.push(child);
    collectAll(child, predicate, out);
  }
  return out;
}

function makeFakeElement(tag) {
  const attrs = {};
  const listeners = {};
  const childNodes = [];

  const el = {
    nodeType: 1,
    tagName: String(tag || "div").toUpperCase(),
    id: "",
    className: "",
    name: "",
    type: "",
    value: "",
    checked: false,
    disabled: false,
    hidden: false,
    required: false,
    multiple: false,
    files: [],
    style: {},
    parentNode: null,
    childNodes,
    get children() {
      return childNodes.filter((n) => n.nodeType === 1);
    },
    get firstChild() {
      return childNodes.length ? childNodes[0] : null;
    },
    get textContent() {
      return childNodes.map((n) => n.textContent || "").join("");
    },
    set textContent(v) {
      childNodes.length = 0;
      const s = String(v == null ? "" : v);
      if (s) childNodes.push(makeTextNode(s));
    },
    classList: {
      add(...names) {
        const set = new Set(
          String(el.className || "")
            .split(/\s+/)
            .filter(Boolean)
        );
        names.forEach((n) => set.add(n));
        el.className = Array.from(set).join(" ");
      },
      remove(...names) {
        const set = new Set(
          String(el.className || "")
            .split(/\s+/)
            .filter(Boolean)
        );
        names.forEach((n) => set.delete(n));
        el.className = Array.from(set).join(" ");
      },
      contains(name) {
        return String(el.className || "")
          .split(/\s+/)
          .filter(Boolean)
          .includes(name);
      }
    },
    setAttribute(k, v) {
      attrs[k] = String(v);
      if (k === "id") el.id = String(v);
      if (k === "class") el.className = String(v);
      if (k === "name") el.name = String(v);
      if (k === "type") el.type = String(v);
    },
    getAttribute(k) {
      if (k === "id" && el.id) return el.id;
      if (k === "name" && el.name) return el.name;
      if (k === "type" && el.type) return el.type;
      return Object.hasOwn(attrs, k) ? attrs[k] : null;
    },
    removeAttribute(k) {
      delete attrs[k];
    },
    appendChild(child) {
      if (child.parentNode && typeof child.parentNode.removeChild === "function") {
        child.parentNode.removeChild(child);
      }
      child.parentNode = el;
      childNodes.push(child);
      return child;
    },
    insertBefore(child, refNode) {
      if (child.parentNode && typeof child.parentNode.removeChild === "function") {
        child.parentNode.removeChild(child);
      }
      child.parentNode = el;
      const idx = refNode ? childNodes.indexOf(refNode) : -1;
      if (idx === -1) childNodes.push(child);
      else childNodes.splice(idx, 0, child);
      return child;
    },
    removeChild(child) {
      const idx = childNodes.indexOf(child);
      if (idx !== -1) {
        childNodes.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners[type]) listeners[type] = [];
      listeners[type].push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners[type]) return;
      listeners[type] = listeners[type].filter((f) => f !== fn);
    },
    dispatchEvent(event) {
      const ev = event || { type: "" };
      if (!ev.preventDefault) {
        ev.preventDefault = () => {
          ev.defaultPrevented = true;
        };
      }
      ev.target = el;
      const list = listeners[ev.type] || [];
      for (const fn of list.slice()) fn(ev);
      return !ev.defaultPrevented;
    },
    click() {
      el.dispatchEvent({ type: "click" });
    },
    focus() {
      el._focused = true;
    },
    select() {
      el._selected = true;
    },
    reset() {
      el._resetCount = (el._resetCount || 0) + 1;
      collectAll(el, (n) => n.nodeType === 1).forEach((child) => {
        if (child.tagName === "INPUT" && child.type !== "checkbox" && child.type !== "radio") {
          child.value = "";
        } else if (child.tagName === "TEXTAREA") {
          child.value = "";
        }
      });
    },
    querySelector(sel) {
      return collectAll(el, (n) => matchesSimpleSelector(n, sel))[0] || null;
    },
    querySelectorAll(sel) {
      return collectAll(el, (n) => matchesSimpleSelector(n, sel));
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (matchesSimpleSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
  };
  return el;
}

function makeTextNode(text) {
  return {
    nodeType: 3,
    textContent: String(text == null ? "" : text),
    parentNode: null,
    childNodes: []
  };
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
    createTextNode: makeTextNode,
    getElementById(id) {
      return collectAll(dom.body, (n) => n.nodeType === 1 && n.id === id)[0] || null;
    },
    querySelector(sel) {
      return dom.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return dom.body.querySelectorAll(sel);
    },
    addEventListener() {},
    execCommand: options.execCommand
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
      search: options.search || "",
      pathname: "/orders.html",
      hash: "",
      origin: "https://yallternativeliving.com",
      href: `https://yallternativeliving.com/orders.html${options.search || ""}`
    },
    history: { replaceState() {} },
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
  const ordersSrc = fs.readFileSync(path.join(ROOT, "assets/js/orders.js"), "utf8");
  vm.runInNewContext(utilsSrc, sandbox, { filename: "assets/js/storefront-utils.js" });
  vm.runInNewContext(fulfillmentSrc, sandbox, { filename: "assets/js/order-fulfillment.js" });
  vm.runInNewContext(ordersSrc, sandbox, { filename: "assets/js/orders.js" });

  return {
    sandbox,
    dom,
    fetchCalls,
    timers,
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

    // 4c. Buyer order card enhanceGiftOrderCard with execCommand fallback returning false
    const envFallbackFail = loadOrdersSandbox({
      navigator: {},
      execCommand: () => false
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
      "execCommand('copy') returning false does NOT show 'Link copied'"
    );
    assert(
      /couldn't copy|copy failed|unable to copy/i.test(buyerCopyBtn.textContent),
      `execCommand('copy') returning false shows failure notice (got "${buyerCopyBtn.textContent}")`
    );

    // 4d. execCommand fallback returning true -> "Link copied"
    const envFallbackOk = loadOrdersSandbox({
      navigator: {},
      execCommand: () => true
    });
    envFallbackOk.sandbox.YL_ORDERS_PAGE.renderGiftReceiptView(
      envFallbackOk.dom.ordersList,
      sampleGiftOrder(),
      "tok.1.sig",
      shareUrl
    );
    const fallbackBtnOk = envFallbackOk.dom.ordersList.querySelector(".orders-copy-gift-btn");
    fallbackBtnOk.click();
    await flushMicrotasks();
    eq(
      fallbackBtnOk.textContent,
      "Link copied",
      "execCommand('copy') returning true shows 'Link copied'"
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

  console.log(`\ngift-receipt-client.test.js: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
