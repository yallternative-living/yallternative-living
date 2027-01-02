/**
 * @fileoverview Unit test suite for the order status lookup (H-6).
 *
 * The page used to answer any plausible-looking string with a confirmed order,
 * a four-step fulfilment timeline, a hardcoded two-item order and a printable
 * packing slip -- none of it fetched from anywhere. It now asks a real
 * endpoint (POST /api/order-status, workers/routes/order-status.js) with the
 * Stripe session id AND the email used at checkout, and reports exactly what
 * comes back -- or hands the visitor to a person when it cannot.
 *
 * Tests:
 * 3. Both fields are validated client-side before a request is spent.
 * 4. The request: URL, method, headers and {sessionId, email} payload.
 * 5. 200 rendering -- status words, tracking link, date, items, total, city.
 * 6. The 404 / 429 / 500 / network branches.
 * 7. The renderer writes no server string through innerHTML (source grep).
 * 8. A `javascript:` trackingUrl is never linked.
 * 9. The fabricated timeline, packing slip, sample items and reorder are gone.
 * 10. Only a well-formed ?session_id= pre-fills, and nothing auto-submits.
 * 11. content.json's enableOrderStatusLookup actually gates the page.
 * 12. Escaping of whatever the visitor typed.
 *
 * Run: node scripts/order-status-engine.test.js
 */

"use strict";

const assert = require("assert");

const { createMockElement, createMockStorage } = require("./lib/mock-dom.js");

// Setup mock storage and elements
const mockLocalStorage = createMockStorage();

/**
 * The success path builds real nodes (createElement + textContent + appendChild)
 * rather than assigning innerHTML, so the mock has to keep a child tree and be
 * able to flatten it back to text for assertions.
 */
const ORDER_STATUS_MOCK_OPTS = {
  overrides: {
    _textContent: "",
    get textContent() {
      if (this.children.length) return this.children.map((c) => c.textContent).join(" ");
      return this._textContent;
    },
    set textContent(val) {
      // Assigning textContent clears children, exactly as the DOM does --
      // which is how the renderer empties the container between lookups.
      this.children.length = 0;
      this._textContent = String(val);
    },
    get innerHTML() {
      if (this.children.length)
        return this.children.map((c) => c.innerHTML || c.textContent).join("");
      return this._innerHTML;
    },
    set innerHTML(val) {
      this.children.length = 0;
      this._innerHTML = val;
      this._textContent = String(val).replace(/<[^>]*>/g, "");
    },
    dispatchEvent: function (evt) {
      if (evt.type === "click" && typeof this.onclick === "function") this.onclick(evt);
      if (evt.type === "submit" && typeof this.onsubmit === "function") this.onsubmit(evt);
      const fns = (this._listeners[evt.type] || []).slice();
      fns.forEach((fn) => fn(evt));
    },
    focus: function () {
      mockDocument.activeElement = this;
    },
    replaceChild: function (newNode, oldNode) {
      const idx = this.children.indexOf(oldNode);
      if (idx === -1) return oldNode;
      if (newNode && typeof newNode === "object") newNode.parentNode = this;
      if (oldNode && typeof oldNode === "object") oldNode.parentNode = null;
      this.children.splice(idx, 1, newNode);
      return oldNode;
    }
  }
};
const createEl = (tagName = "div") => createMockElement(tagName, ORDER_STATUS_MOCK_OPTS);

/** Walks a rendered subtree and returns every element carrying `className`. */
function findByClass(root, className) {
  const out = [];
  (function walk(node) {
    if (!node) return;
    if (node.className === className) out.push(node);
    (node.children || []).forEach(walk);
  })(root);
  return out;
}

/** Walks a rendered subtree and returns every element of a tag name. */
function findByTag(root, tagName) {
  const want = tagName.toUpperCase();
  const out = [];
  (function walk(node) {
    if (!node) return;
    if (node.tagName === want) out.push(node);
    (node.children || []).forEach(walk);
  })(root);
  return out;
}

const elementCache = {};

const mockDocument = {
  documentElement: createEl("html"),
  activeElement: null,
  getElementById: (id) => {
    if (!elementCache[id]) {
      elementCache[id] = createEl("div");
      elementCache[id].id = id;
    }
    return elementCache[id];
  },
  querySelector: () => createEl("div"),
  querySelectorAll: () => [],
  createElement: (tag) => createEl(tag),
  body: createEl("body"),
  addEventListener: () => {},
  removeEventListener: () => {}
};

const mockWindow = {
  document: mockDocument,
  localStorage: mockLocalStorage,
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  location: { hash: "", search: "", href: "https://yallternativeliving.com/orders.html" },
  addEventListener: () => {},
  removeEventListener: () => {},
  YL_PRODUCTS: {
    categories: ["all", "salves", "body"],
    products: [
      {
        id: "frankincense-salve",
        name: "Y'all Heal Now Miracle Frankincense Salve",
        price: 19.99,
        inStock: true
      },
      { id: "miracle-balm", name: "Y'allternative Miracle Balm", price: 8.0, inStock: true }
    ]
  },
  YLCart: {
    items: [],
    isOpen: false,
    addItem(it) {
      this.items.push(it);
    },
    addItems(its) {
      this.items.push(...its);
    },
    open() {
      this.isOpen = true;
    }
  }
};

global.window = mockWindow;
global.document = mockDocument;
global.localStorage = mockLocalStorage;

console.log("Running Order Status Engine Unit Tests (H-6)...\n");

const main = require("./../assets/js/main.js");

/** A fetch double that records every call and answers with a canned response. */
function stubFetch(response) {
  const calls = [];
  const fn = function (url, init) {
    calls.push({ url: url, init: init });
    if (response instanceof Error) return Promise.reject(response);
    return Promise.resolve({
      status: response.status,
      json: () =>
        Object.hasOwn(response, "body")
          ? Promise.resolve(response.body)
          : Promise.reject(new SyntaxError("not JSON"))
    });
  };
  fn.calls = calls;
  return fn;
}

/** A fresh set of the elements one lookup touches. */
function lookupContext(fetchImpl) {
  return {
    referenceInput: createEl("input"),
    emailInput: createEl("input"),
    errorEl: createEl("div"),
    resultContainer: createEl("div"),
    resultSection: createEl("div"),
    submitBtn: createEl("button"),
    submitLabel: "Look up this order",
    fetchImpl: fetchImpl
  };
}

const PAID_ORDER = {
  found: true,
  sessionId: "cs_live_abc123",
  status: "complete",
  paymentStatus: "paid",
  amountTotal: 4250,
  amountTotalCents: 4250,
  currency: "usd",
  // 2026-03-14T00:00:00Z, as Stripe reports `created`: Unix seconds.
  placedAt: 1773446400,
  items: [
    { name: "Y'all Heal Now Miracle Frankincense Salve", quantity: 2 },
    { name: "Backroad Soak", quantity: 1 }
  ],
  shipping: { city: "Landrum", state: "SC" },
  fulfillment: { status: "processing", trackingUrl: null, shippedAt: null }
};

// 3. Both fields are validated before a request is spent
console.log("\n  --- 3. Testing client-side validation of BOTH fields ---");
assert.strictEqual(typeof main.validateOrderLookup, "function", "validateOrderLookup is exported");

// The reference: Stripe's own `cs_(live|test)_...` shape, nothing looser.
[
  ["cs_live_a1B2c3D4", true],
  ["cs_test_a1B2c3D4", true],
  ["  cs_live_a1B2c3D4  ", true],
  ["cs_live_", false],
  ["cs_prod_a1B2c3", false],
  ["cs_a1B2c3", false],
  ["YL-2026-0842", false],
  ["cs_live_abc-123", false],
  ["cs_live_abc def", false],
  ["", false]
].forEach(([value, expected]) => {
  assert.strictEqual(
    main.isStripeSessionId(value),
    expected,
    `isStripeSessionId(${JSON.stringify(value)}) === ${expected}`
  );
});

[
  ["savanna@example.com", true],
  ["  savanna@example.com ", true],
  ["savanna@example", false],
  ["savanna.example.com", false],
  ["a b@example.com", false],
  ["", false]
].forEach(([value, expected]) => {
  assert.strictEqual(
    main.isLookupEmail(value),
    expected,
    `isLookupEmail(${JSON.stringify(value)}) === ${expected}`
  );
});

const bothBlank = main.validateOrderLookup("", "");
assert.strictEqual(bothBlank.ok, false, "Both fields blank is refused");
assert.strictEqual(bothBlank.field, "reference", "...and focus goes to the reference");

const noEmail = main.validateOrderLookup("cs_live_abc123", "");
assert.strictEqual(noEmail.ok, false, "A reference on its own is not enough");
assert.strictEqual(noEmail.field, "email", "...and focus goes to the email");
assert.ok(/email/i.test(noEmail.message), "...with a message that names the email");

const noRef = main.validateOrderLookup("", "savanna@example.com");
assert.strictEqual(noRef.ok, false, "An email on its own is not enough");
assert.strictEqual(noRef.field, "reference", "...and focus goes to the reference");

const badRef = main.validateOrderLookup("YL-2026-0842", "savanna@example.com");
assert.strictEqual(badRef.ok, false, "An order-reference-looking string is refused");
assert.ok(
  /receipt code/i.test(badRef.message),
  "...and the message uses plain-language receipt code guidance"
);

const badEmail = main.validateOrderLookup("cs_live_abc123", "not-an-email");
assert.strictEqual(badEmail.ok, false, "A malformed email is refused");
assert.strictEqual(badEmail.field, "email", "...pointing at the email field");

const good = main.validateOrderLookup("  cs_live_abc123 ", " Savanna@Example.com ");
assert.strictEqual(good.ok, true, "Both fields well-formed passes");
assert.strictEqual(good.sessionId, "cs_live_abc123", "The reference is trimmed");
assert.strictEqual(good.email, "Savanna@Example.com", "The email is trimmed (case left to Stripe)");

assert.strictEqual(typeof main.isOrderReceiptId, "function", "isOrderReceiptId is exported");
[
  ["cs_live_a1B2c3D4", true],
  ["cs_test_a1B2c3D4", true],
  ["pi_3N8xYz2eZvKYlo2C0aBcDeFg", true],
  ["pi_test_12345678", true],
  ["  pi_test_12345678  ", true],
  ["pi_", false],
  ["pi_short", false],
  ["pi_abc-12345678", false],
  ["pi_abc 12345678", false],
  ["YL-2026-0842", false],
  ["", false]
].forEach(([value, expected]) => {
  assert.strictEqual(
    main.isOrderReceiptId(value),
    expected,
    `isOrderReceiptId(${JSON.stringify(value)}) === ${expected}`
  );
});

const goodPi = main.validateOrderLookup("  pi_test_express12345 ", " Savanna@Example.com ");
assert.strictEqual(goodPi.ok, true, "Express Checkout pi_... reference and email pass");
assert.strictEqual(goodPi.sessionId, "pi_test_express12345", "...and pi_... reference is trimmed");
assert.strictEqual(goodPi.email, "Savanna@Example.com", "...and email is trimmed");

const badPi = main.validateOrderLookup("pi_short", "savanna@example.com");
assert.strictEqual(badPi.ok, false, "Too-short pi_... reference is refused");
assert.strictEqual(badPi.field, "reference", "...pointing at the reference field");

// 8-character short order numbers (with or without #, any case) are accepted alongside cs_ references.
const shortWithHash = main.validateOrderLookup("  #A1B2C3D4 ", "savanna@example.com");
assert.strictEqual(shortWithHash.ok, true, "8-character #XXXXXXXX short order number passes");
assert.strictEqual(shortWithHash.sessionId, "#A1B2C3D4", "...and is trimmed");

const shortNoHash = main.validateOrderLookup("a1b2c3d4", "savanna@example.com");
assert.strictEqual(
  shortNoHash.ok,
  true,
  "8-character lowercase short order number without # passes"
);
assert.strictEqual(shortNoHash.sessionId, "a1b2c3d4", "...and is forwarded trimmed");

["#1234567", "#123456789", "#A1B2-C3D", "1234567"].forEach((badShort) => {
  const res = main.validateOrderLookup(badShort, "savanna@example.com");
  assert.strictEqual(
    res.ok,
    false,
    `malformed short number ${JSON.stringify(badShort)} is refused`
  );
  assert.strictEqual(res.field, "reference", "...pointing at the reference field");
});

/* Nothing in the validation message may claim the email was checked here --
   it is checked by the Worker against the Stripe session -- nor leak raw
   Stripe session prefixes (cs_ / cs_live_) to shoppers. */
[bothBlank, noEmail, noRef, badRef, badEmail].forEach((res) => {
  assert.strictEqual(
    /verif/i.test(res.message),
    false,
    `Validation message must not imply verification: "${res.message}"`
  );
  assert.strictEqual(
    /cs_/i.test(res.message),
    false,
    `Validation message must not expose raw Stripe cs_ prefix: "${res.message}"`
  );
});
console.log("  ✓ Both the reference and the email are required and shape-checked");

// The invalid branch must not spend a request.
(async () => {
  const noFetch = stubFetch({ status: 200, body: PAID_ORDER });
  const ctx = lookupContext(noFetch);
  ctx.referenceInput.value = "YL-2026-0842";
  ctx.emailInput.value = "savanna@example.com";
  const branch = await main.runOrderStatusLookup(ctx);
  assert.strictEqual(branch, "invalid", "A malformed reference short-circuits");
  assert.strictEqual(noFetch.calls.length, 0, "...and never reaches the network");
  assert.strictEqual(ctx.errorEl.hidden, false, "...and the error is shown");
  assert.strictEqual(ctx.resultContainer.textContent, "", "...and nothing is rendered");

  // 4. The request
  console.log("\n  --- 4. Testing the request payload and URL ---");
  assert.strictEqual(
    main.ORDER_STATUS_ENDPOINT,
    "/api/order-status",
    "Same-origin through the Netlify /api/* proxy"
  );
  const okFetch = stubFetch({ status: 200, body: PAID_ORDER });
  const okCtx = lookupContext(okFetch);
  okCtx.referenceInput.value = "cs_live_abc123";
  okCtx.emailInput.value = "savanna@example.com";
  const okBranch = await main.runOrderStatusLookup(okCtx);
  assert.strictEqual(okBranch, "found", "A 200 {found:true} takes the found branch");
  assert.strictEqual(okFetch.calls.length, 1, "Exactly one request per submit");
  const call = okFetch.calls[0];
  assert.strictEqual(call.url, "/api/order-status", "POSTs to /api/order-status");
  assert.strictEqual(call.init.method, "POST", "Uses POST, so the reference stays out of the URL");
  assert.strictEqual(
    call.init.headers["Content-Type"],
    "application/json",
    "Sends a JSON content type"
  );
  assert.deepStrictEqual(
    JSON.parse(call.init.body),
    { sessionId: "cs_live_abc123", email: "savanna@example.com" },
    "Body is exactly {sessionId, email}"
  );

  // Short order numbers POST to /api/order-status the same way.
  const shortFetch = stubFetch({ status: 200, body: PAID_ORDER });
  const shortCtx = lookupContext(shortFetch);
  shortCtx.referenceInput.value = "#A1B2C3D4";
  shortCtx.emailInput.value = "savanna@example.com";
  const shortBranch = await main.runOrderStatusLookup(shortCtx);
  assert.strictEqual(shortBranch, "found", "Short order number lookup takes the found branch");
  assert.strictEqual(shortFetch.calls.length, 1, "...sending one POST request");
  assert.deepStrictEqual(
    JSON.parse(shortFetch.calls[0].init.body),
    { sessionId: "#A1B2C3D4", email: "savanna@example.com" },
    "...with the short order number and email"
  );
  console.log("  ✓ POST /api/order-status carries {sessionId, email} and nothing else");

  // 5. 200 rendering
  console.log("\n  --- 5. Testing the rendered order (mocked 200) ---");
  const rendered = okCtx.resultContainer;
  assert.strictEqual(okCtx.resultSection.hidden, false, "The result section is revealed");
  assert.strictEqual(rendered.hidden, false, "The result container is revealed");
  assert.strictEqual(okCtx.submitBtn.disabled, false, "The submit button is re-enabled");
  assert.strictEqual(
    okCtx.submitBtn.textContent,
    "Look up this order",
    "...with its label restored"
  );

  const heading = findByClass(rendered, "order-status-result-heading")[0];
  assert.ok(heading, "A status heading is rendered");
  assert.strictEqual(heading.textContent, "Paid, being packed", "Paid + unshipped reads plainly");

  const placed = findByClass(rendered, "order-status-placed")[0];
  assert.ok(placed, "The placed date is rendered");
  assert.ok(/2026/.test(placed.textContent), "placedAt renders as a local date");
  assert.strictEqual(
    /1773446400/.test(placed.textContent),
    false,
    "...not as a raw Unix timestamp"
  );

  const itemTexts = findByTag(findByClass(rendered, "order-status-items")[0], "li").map(
    (li) => li.textContent
  );
  assert.deepStrictEqual(
    itemTexts,
    ["Y'all Heal Now Miracle Frankincense Salve × 2", "Backroad Soak × 1"],
    "Each line item renders as name × quantity"
  );

  const total = findByClass(rendered, "order-status-total")[0];
  assert.ok(total, "The order total is rendered");
  assert.ok(/\$42\.50/.test(total.textContent), "4250 cents renders as $42.50");

  const shipping = findByClass(rendered, "order-status-shipping")[0];
  assert.ok(shipping, "The shipping line is rendered");
  assert.strictEqual(shipping.textContent, "Shipping to Landrum, SC", "City and state only");

  /* The Worker never sends a street or a phone, and the page must never
     echo the credentials the visitor typed back onto the screen. */
  const wholeRender = rendered.textContent;
  ["savanna@example.com", "cs_live_abc123"].forEach((secret) => {
    assert.strictEqual(
      wholeRender.includes(secret),
      false,
      `The rendered order must not repeat "${secret}"`
    );
  });
  console.log("  ✓ Status, date, items, total and city/state render from the Worker's answer");

  // 5b. The other three status mappings, plus the tracking link.
  const cases = [
    [{ status: "complete", paymentStatus: "paid", fulfillment: { status: "shipped" } }, "Shipped"],
    [
      { status: "complete", paymentStatus: "unpaid", fulfillment: { status: "processing" } },
      "Payment pending"
    ],
    [
      { status: "expired", paymentStatus: "unpaid", fulfillment: { status: "processing" } },
      "Expired / not completed"
    ],
    [
      {
        status: "open",
        paymentStatus: "no_payment_required",
        fulfillment: { status: "processing" }
      },
      "Paid, being packed"
    ],
    [
      {
        status: "complete",
        paymentStatus: "paid",
        fulfillment: { status: "delivered" }
      },
      "Delivered"
    ],
    [
      {
        status: "complete",
        paymentStatus: "paid",
        fulfillment: { status: "shipped" },
        refund: "full"
      },
      "Refunded"
    ],
    [
      {
        status: "complete",
        paymentStatus: "paid",
        fulfillment: { status: "processing" },
        delivery: "pickup"
      },
      "Paid, market pick-up"
    ],
    [
      {
        status: "complete",
        paymentStatus: "paid",
        fulfillment: { status: "processing" },
        disputed: true
      },
      "On hold"
    ],
    [
      {
        status: "complete",
        paymentStatus: "paid",
        fulfillment: { status: "shipped" },
        disputed: true
      },
      "Shipped"
    ],
    [
      {
        status: "complete",
        paymentStatus: "paid",
        fulfillment: { status: "processing" },
        delivery: "digital"
      },
      "Paid, delivered by email"
    ]
  ];
  assert.strictEqual(cases.length, 10, "the status-words table has its ten rows");
  assert.strictEqual(
    main.orderStatusPlainWords({
      status: "complete",
      paymentStatus: "paid",
      fulfillment: { status: "ready_for_pickup" },
      delivery: "pickup"
    }),
    "Ready for market pick-up",
    "ready_for_pickup renders a clear pickup-ready label"
  );
  assert.match(
    main.orderStatusNextStep({
      status: "complete",
      paymentStatus: "paid",
      fulfillment: { status: "ready_for_pickup" },
      delivery: "pickup",
      pickupMarket: "Landrum Farmers Market"
    }),
    /Ready for pick-up at Landrum Farmers Market/,
    "ready_for_pickup next step names the pickup market"
  );
  /* A part refund is said in every state. It used to be a last-resort
     sentence, so an order still being packed never mentioned it. */
  [
    [{}, /1\u20133 business days/],
    [{ delivery: "pickup", pickupMarket: "Merry Little Market" }, /waiting at our table/],
    [{ delivery: "digital" }, /delivered by email/]
  ].forEach(([extra, alsoSays]) => {
    const said = main.orderStatusNextStep(
      Object.assign(
        {
          status: "complete",
          paymentStatus: "paid",
          fulfillment: { status: "processing" },
          refund: "partial"
        },
        extra
      )
    );
    assert.ok(
      /Part of this order was refunded\./.test(said),
      "a part refund is mentioned: " + said
    );
    assert.ok(alsoSays.test(said), "...alongside what happens next: " + said);
  });
  assert.strictEqual(
    main.orderStatusNextStep({
      status: "complete",
      paymentStatus: "paid",
      fulfillment: { status: "shipped" },
      refund: "partial"
    }),
    "Part of this order was refunded.",
    "a shipped, part-refunded order says only that"
  );
  const held = main.orderStatusNextStep({
    status: "complete",
    paymentStatus: "paid",
    fulfillment: { status: "processing" },
    disputed: true
  });
  assert.ok(/on hold/.test(held), "a disputed order says it is on hold");
  assert.ok(!/ship in|business days/.test(held), "...and is promised no ship date");
  assert.ok(
    /1\u20133 business days/.test(
      main.orderStatusNextStep({
        status: "complete",
        paymentStatus: "paid",
        fulfillment: { status: "processing" }
      })
    ),
    "a packed parcel says when it ships"
  );
  assert.ok(
    main
      .orderStatusNextStep({
        status: "complete",
        paymentStatus: "paid",
        fulfillment: { status: "processing" },
        delivery: "pickup",
        pickupMarket: "Merry Little Market (Taylors, SC)"
      })
      .indexOf("Pick-up at Merry Little Market (Taylors, SC).") === 0,
    "a pick-up names its market"
  );
  assert.strictEqual(
    main.orderStatusNextStep({
      status: "complete",
      paymentStatus: "paid",
      fulfillment: { status: "shipped" }
    }),
    "",
    "a shipped parcel adds nothing it cannot back up"
  );
  cases.forEach(([order, expected]) => {
    assert.strictEqual(
      main.orderStatusPlainWords(order),
      expected,
      `${order.status}/${order.paymentStatus}/${order.fulfillment.status} reads "${expected}"`
    );
  });

  const shippedFetch = stubFetch({
    status: 200,
    body: Object.assign({}, PAID_ORDER, {
      fulfillment: {
        status: "shipped",
        trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123",
        shippedAt: "2026-03-16"
      }
    })
  });
  const shippedCtx = lookupContext(shippedFetch);
  shippedCtx.referenceInput.value = "cs_live_abc123";
  shippedCtx.emailInput.value = "savanna@example.com";
  await main.runOrderStatusLookup(shippedCtx);
  const shippedHeading = findByClass(shippedCtx.resultContainer, "order-status-result-heading")[0];
  assert.strictEqual(shippedHeading.textContent, "Shipped", "A shipped order says Shipped");
  const trackLinks = findByTag(shippedCtx.resultContainer, "A");
  assert.strictEqual(trackLinks.length, 1, "A tracking link is offered");
  assert.strictEqual(
    trackLinks[0].getAttribute("href"),
    "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123",
    "...pointing at the Worker's trackingUrl"
  );
  assert.strictEqual(
    trackLinks[0].getAttribute("rel"),
    "noopener noreferrer",
    "...with rel=noopener noreferrer"
  );
  console.log("  ✓ Status words map correctly and a tracking link is offered when present");

  // 6. Response branches
  console.log("\n  --- 6. Testing the 404 / 429 / 500 / network branches ---");

  const missCtx = lookupContext(
    stubFetch({ status: 404, body: { found: false, error: "not_found" } })
  );
  missCtx.referenceInput.value = "cs_test_zzz999";
  missCtx.emailInput.value = "someone@example.com";
  assert.strictEqual(await main.runOrderStatusLookup(missCtx), "not_found", "404 -> not_found");
  const missHtml = missCtx.resultContainer.innerHTML;
  const missText = missCtx.resultContainer.textContent;
  assert.ok(
    missText.includes("We couldn't find an order with that reference and email"),
    "404 says exactly that, and blames neither field"
  );
  assert.ok(missHtml.includes("order-lookup-help"), "404 still offers the contact hand-off");
  assert.ok(
    missHtml.includes("#A1B2C3D4") &&
      /receipt code/i.test(missHtml) &&
      !missHtml.includes("cs_live_"),
    "404 help copy mentions 8-character short numbers and full receipt codes without raw cs_live_ jargon"
  );
  assert.ok(
    !missHtml.includes("order-lookup-unavailable") && !missText.includes("reach the order system"),
    "404 does not claim the order system was unreachable -- it answered"
  );
  assert.ok(
    missHtml.includes("mailto:orders@yallternativeliving.com?subject="),
    "...with a pre-filled mail subject"
  );
  assert.strictEqual(
    missText.includes("someone@example.com"),
    false,
    "The email is never echoed back on a miss"
  );

  const rateCtx = lookupContext(
    stubFetch({ status: 429, body: { found: false, error: "rate_limited" } })
  );
  rateCtx.referenceInput.value = "cs_test_zzz999";
  rateCtx.emailInput.value = "someone@example.com";
  assert.strictEqual(
    await main.runOrderStatusLookup(rateCtx),
    "rate_limited",
    "429 -> rate_limited"
  );
  assert.strictEqual(
    rateCtx.resultContainer.textContent,
    "Too many lookups; try again in a minute.",
    "429 says how long to wait and asserts nothing about the order"
  );

  for (const [label, response] of [
    ["500", { status: 500, body: { error: "server_error" } }],
    ["503", { status: 503, body: { error: "unavailable" } }],
    ["a non-JSON body", { status: 502 }],
    ["a network failure", new Error("Failed to fetch")]
  ]) {
    const ctxN = lookupContext(stubFetch(response));
    ctxN.referenceInput.value = "cs_live_abc123";
    ctxN.emailInput.value = "savanna@example.com";
    assert.strictEqual(
      await main.runOrderStatusLookup(ctxN),
      "unavailable",
      `${label} -> unavailable`
    );
    assert.ok(
      ctxN.resultContainer.innerHTML.includes("order-lookup-unavailable"),
      `${label} renders the contact hand-off`
    );
    assert.ok(
      ctxN.resultContainer.innerHTML.includes("cs_live_abc123"),
      `${label} pre-fills the reference the visitor typed`
    );
    assert.strictEqual(
      ctxN.resultContainer.textContent.includes("savanna@example.com"),
      false,
      `${label} never echoes the email back`
    );
    assert.strictEqual(ctxN.submitBtn.disabled, false, `${label} re-enables the submit button`);
  }

  /* A 200 whose body does not say found:true is not an order. */
  const emptyCtx = lookupContext(stubFetch({ status: 200, body: { found: false } }));
  emptyCtx.referenceInput.value = "cs_live_abc123";
  emptyCtx.emailInput.value = "savanna@example.com";
  assert.strictEqual(
    await main.runOrderStatusLookup(emptyCtx),
    "unavailable",
    "A 200 without found:true asserts nothing about an order"
  );
  console.log("  ✓ 404, 429, 5xx and network failures each answer honestly");

  // 7. The renderer never puts a server string through innerHTML
  console.log("\n  --- 7. Testing that no server string is written as HTML ---");
  const renderSrc = main.renderOrderStatusResult.toString();
  assert.strictEqual(
    /innerHTML/.test(renderSrc),
    false,
    "renderOrderStatusResult must not mention innerHTML at all"
  );
  assert.strictEqual(
    /insertAdjacentHTML|outerHTML|document\.write/.test(renderSrc),
    false,
    "...nor any other markup-parsing sink"
  );
  assert.ok(/textContent/.test(renderSrc), "...and it does use textContent");
  assert.ok(/safeLinkUrl/.test(renderSrc), "...and it does vet the tracking href");

  /* A markup payload in a line item name, a city or a currency renders as
     text or not at all -- it never becomes an element. */
  const xssFetch = stubFetch({
    status: 200,
    body: Object.assign({}, PAID_ORDER, {
      items: [{ name: '<img src=x onerror="alert(1)">', quantity: 1 }],
      shipping: { city: "<script>alert(1)</script>", state: "SC" }
    })
  });
  const xssCtx = lookupContext(xssFetch);
  xssCtx.referenceInput.value = "cs_live_abc123";
  xssCtx.emailInput.value = "savanna@example.com";
  await main.runOrderStatusLookup(xssCtx);
  const payloadItem = findByTag(findByClass(xssCtx.resultContainer, "order-status-items")[0], "LI");
  assert.strictEqual(
    payloadItem[0].textContent,
    '<img src=x onerror="alert(1)"> × 1',
    "A markup payload in an item name stays inert text"
  );
  assert.strictEqual(payloadItem[0].children.length, 0, "...and creates no child elements");
  console.log("  ✓ Server strings reach the page only through textContent");

  // 8. A javascript: trackingUrl is never linked
  console.log("\n  --- 8. Testing that a javascript: trackingUrl is refused ---");
  for (const hostile of [
    "javascript:alert(1)",
    "  javascript:alert(1)",
    "java\tscript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)"
  ]) {
    const hostileCtx = lookupContext(
      stubFetch({
        status: 200,
        body: Object.assign({}, PAID_ORDER, {
          fulfillment: { status: "shipped", trackingUrl: hostile, shippedAt: null }
        })
      })
    );
    hostileCtx.referenceInput.value = "cs_live_abc123";
    hostileCtx.emailInput.value = "savanna@example.com";
    await main.runOrderStatusLookup(hostileCtx);
    const links = findByTag(hostileCtx.resultContainer, "A");
    assert.strictEqual(links.length, 0, `"${hostile}" is not turned into a link`);
    assert.strictEqual(
      findByClass(hostileCtx.resultContainer, "order-status-result-heading")[0].textContent,
      "Shipped",
      `...though the order still reads Shipped for "${hostile}"`
    );
  }
  console.log("  ✓ Only an http(s) trackingUrl is ever linked");

  // 9. The fabricated order furniture is gone from main.js and the pages
  console.log("\n  --- 9. Testing removal of the invented order, slip and reorder ---");
  const fs = require("fs");
  const path = require("path");
  const repoRoot = path.resolve(__dirname, "..");
  const mainSrc = fs.readFileSync(path.join(repoRoot, "assets/js/main.js"), "utf8");
  ["sampleOrderItems", "slipItemsTableBody", "slipGiftMessageText", "reorderPastOrderBtn"].forEach(
    (needle) => {
      assert.strictEqual(
        mainSrc.includes(needle),
        false,
        `main.js must no longer reference ${needle}`
      );
    }
  );
  const ordersHtml = fs.readFileSync(path.join(repoRoot, "orders.html"), "utf8");
  assert.strictEqual(
    fs.existsSync(path.join(repoRoot, "order-status.html")),
    false,
    "standalone order-status.html has been retired in favour of orders.html"
  );
  [
    "packingSlipContainer",
    "printPackingSlipBtn",
    "reorderPastOrderBtn",
    "orderVerifyInput"
  ].forEach((needle) => {
    assert.strictEqual(
      ordersHtml.includes(needle),
      false,
      `orders.html must no longer contain ${needle}`
    );
  });
  assert.strictEqual(
    /onclick=/.test(ordersHtml),
    false,
    "orders.html carries no inline event handler (the CSP blocks them)"
  );
  assert.strictEqual(
    (ordersHtml.match(/<!--YL:/g) || []).length,
    (ordersHtml.match(/<!--\/YL:/g) || []).length,
    "orders.html build markers stay paired"
  );
  assert.strictEqual(
    /cs_live_|cs_/i.test(ordersHtml),
    false,
    "orders.html carries no raw Stripe cs_ / cs_live_ prefix in shopper-facing copy"
  );

  /* Both receipt-lookup fields live on orders.html inside the secondary panel,
     and the duplicate modals on shop.html and thank-you.html are gone. */
  assert.ok(
    ordersHtml.includes('id="ordersReceiptLookup"'),
    "orders.html carries the collapsible receipt lookup panel"
  );
  assert.ok(
    ordersHtml.includes('id="orderQueryInput"'),
    "orders.html carries the receipt code input"
  );
  assert.ok(ordersHtml.includes('id="orderEmailInput"'), "orders.html carries the email input");
  ["orders.html", "thank-you.html", "shop.html"].forEach((page) => {
    const src = fs.readFileSync(path.join(repoRoot, page), "utf8");
    assert.strictEqual(
      /\bverif(y|ied|ication)\b/i.test(src.replace(/Verified Stripe Payment/g, "")),
      false,
      `${page} carries no wording implying the browser verifies the email`
    );
    assert.strictEqual(
      src.includes("reorderPastOrderBtn"),
      false,
      `${page} carries no reorder button for an order it did not fetch`
    );
  });
  ["thank-you.html", "shop.html"].forEach((page) => {
    const src = fs.readFileSync(path.join(repoRoot, page), "utf8");
    assert.strictEqual(
      src.includes('id="order-status-modal"'),
      false,
      `${page} no longer duplicates #order-status-modal`
    );
    assert.strictEqual(
      src.includes('id="openOrderStatusBtn"'),
      false,
      `${page} no longer carries #openOrderStatusBtn`
    );
    assert.strictEqual(
      (src.match(/<!--YL:/g) || []).length,
      (src.match(/<!--\/YL:/g) || []).length,
      `${page} build markers stay paired`
    );
  });
  console.log("  ✓ Fabricated timeline, packing slip, sample items and reorder are gone");

  // 10. Query parameters: only session_id may pre-fill, and nothing auto-submits
  console.log("\n  --- 10. Testing URL parameter handling ---");
  const pageFetch = stubFetch({ status: 200, body: PAID_ORDER });
  mockWindow.fetch = pageFetch;

  function freshPageWith(search) {
    Object.keys(elementCache).forEach((k) => delete elementCache[k]);
    mockWindow.location.search = search;
    main.initOrderStatusPage();
    return {
      input: mockDocument.getElementById("orderQueryInput"),
      email: mockDocument.getElementById("orderEmailInput"),
      timeline: mockDocument.getElementById("orderTimelineContainer"),
      result: mockDocument.getElementById("orderStatusResultSection"),
      details: mockDocument.getElementById("ordersReceiptLookup")
    };
  }

  let ctx2 = freshPageWith("?email=customer%40example.com");
  assert.strictEqual(ctx2.input.value, undefined, "?email= never reaches the reference input");
  assert.strictEqual(ctx2.email.value, undefined, "?email= never reaches the email input either");
  assert.strictEqual(ctx2.timeline.textContent, "", "?email= never runs a lookup");
  assert.notStrictEqual(ctx2.details.open, true, "?email= does not open the receipt lookup panel");

  ctx2 = freshPageWith("?q=YL-2026-0842");
  assert.strictEqual(ctx2.input.value, undefined, "?q= does not pre-fill");
  assert.strictEqual(ctx2.timeline.textContent, "", "?q= never runs a lookup");
  assert.notStrictEqual(ctx2.details.open, true, "?q= does not open the receipt lookup panel");

  ctx2 = freshPageWith("?session_id=cs_live_abc123");
  assert.strictEqual(ctx2.input.value, "cs_live_abc123", "?session_id= pre-fills the reference");
  assert.strictEqual(
    ctx2.details.open,
    true,
    "?session_id= automatically expands the receipt lookup panel"
  );
  assert.strictEqual(
    ctx2.email.value,
    undefined,
    "...and leaves the email for the visitor to type"
  );
  assert.strictEqual(
    ctx2.timeline.textContent,
    "",
    "?session_id= pre-fills but never auto-submits"
  );
  assert.strictEqual(pageFetch.calls.length, 0, "...and spends no request on load");

  ctx2 = freshPageWith("?session_id=pi_test_express12345");
  assert.strictEqual(
    ctx2.input.value,
    "pi_test_express12345",
    "?session_id=pi_... pre-fills the reference"
  );
  assert.strictEqual(
    ctx2.details.open,
    true,
    "?session_id=pi_... automatically expands the receipt lookup panel"
  );
  assert.strictEqual(
    ctx2.email.value,
    undefined,
    "...and leaves the email for the visitor to type"
  );
  assert.strictEqual(
    ctx2.timeline.textContent,
    "",
    "?session_id=pi_... pre-fills but never auto-submits"
  );
  assert.strictEqual(pageFetch.calls.length, 0, "...and spends no request on load");

  ctx2 = freshPageWith("?session_id=%3Cimg%20src%3Dx%20onerror%3D1%3E");
  assert.strictEqual(ctx2.input.value, undefined, "A malformed session_id is refused outright");
  mockWindow.location.search = "";
  console.log("  ✓ Only a well-formed ?session_id= pre-fills, and nothing auto-submits");

  // 10b. The page form, once mounted, runs the real lookup on submit.
  Object.keys(elementCache).forEach((k) => delete elementCache[k]);
  const submitFetch = stubFetch({ status: 200, body: PAID_ORDER });
  mockWindow.fetch = submitFetch;
  main.initOrderStatusPage();
  mockDocument.getElementById("orderQueryInput").value = "cs_live_abc123";
  mockDocument.getElementById("orderEmailInput").value = "savanna@example.com";
  mockDocument
    .getElementById("orderStatusPageForm")
    .dispatchEvent({ type: "submit", preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(submitFetch.calls.length, 1, "Submitting the page form calls the endpoint");
  assert.deepStrictEqual(
    JSON.parse(submitFetch.calls[0].init.body),
    { sessionId: "cs_live_abc123", email: "savanna@example.com" },
    "...with both fields from the page's own inputs"
  );
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(
    mockDocument
      .getElementById("orderTimelineContainer")
      .textContent.includes("Paid, being packed"),
    "...and renders the answer into #orderTimelineContainer"
  );

  // 10c. Re-submitting invalid input or receiving HTTP 400 clears and hides stale results.
  const staleTimeline = mockDocument.getElementById("orderTimelineContainer");
  const staleSection = mockDocument.getElementById("orderStatusResultSection");
  mockDocument.getElementById("orderQueryInput").value = "NOT-A-CODE";
  mockDocument
    .getElementById("orderStatusPageForm")
    .dispatchEvent({ type: "submit", preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(
    staleSection.hidden,
    true,
    "Client validation failure hides stale resultSection"
  );
  assert.strictEqual(
    staleTimeline.hidden,
    true,
    "Client validation failure hides stale resultContainer"
  );
  assert.strictEqual(
    staleTimeline.textContent,
    "",
    "Client validation failure clears stale resultContainer content"
  );

  // Now render a valid order again, then trigger an HTTP 400 response.
  mockWindow.fetch = stubFetch({ status: 200, body: PAID_ORDER });
  mockDocument.getElementById("orderQueryInput").value = "cs_live_abc123";
  mockDocument
    .getElementById("orderStatusPageForm")
    .dispatchEvent({ type: "submit", preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(staleSection.hidden, false, "Valid lookup shows resultSection again");

  mockWindow.fetch = stubFetch({ status: 400, body: { error: "Invalid request" } });
  mockDocument
    .getElementById("orderStatusPageForm")
    .dispatchEvent({ type: "submit", preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(staleSection.hidden, true, "HTTP 400 hides stale resultSection");
  assert.strictEqual(staleTimeline.hidden, true, "HTTP 400 hides stale resultContainer");
  assert.strictEqual(
    staleTimeline.textContent,
    "",
    "HTTP 400 clears stale resultContainer content"
  );
  delete mockWindow.fetch;

  // 11. The CMS switch actually gates the page
  console.log("\n  --- 11. Testing enableOrderStatusLookup gate ---");
  assert.strictEqual(typeof main.siteFlagEnabled, "function", "siteFlagEnabled must be exported");
  assert.strictEqual(
    main.siteFlagEnabled("enableOrderStatusLookup"),
    true,
    "An absent flag defaults to on"
  );
  mockWindow.YL_CONTENT = { site: { enableOrderStatusLookup: false } };
  assert.strictEqual(
    main.siteFlagEnabled("enableOrderStatusLookup"),
    false,
    "siteFlagEnabled reads window.YL_CONTENT.site"
  );
  Object.keys(elementCache).forEach((k) => delete elementCache[k]);
  const gatedFetch = stubFetch({ status: 200, body: PAID_ORDER });
  mockWindow.fetch = gatedFetch;
  main.initOrderStatusPage();
  const gatedCard = mockDocument.getElementById("orderStatusLookupCard");
  const gatedTimeline = mockDocument.getElementById("orderTimelineContainer");
  const gatedForm = mockDocument.getElementById("orderStatusPageForm");
  assert.strictEqual(gatedCard.hidden, true, "Lookup form is hidden when the switch is off");
  assert.ok(
    gatedTimeline.innerHTML.includes("orders@yallternativeliving.com"),
    "The contact route is shown in its place"
  );
  mockDocument.getElementById("orderQueryInput").value = "cs_live_abc123";
  mockDocument.getElementById("orderEmailInput").value = "savanna@example.com";
  gatedForm.dispatchEvent({ type: "submit", preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(gatedFetch.calls.length, 0, "The form is not wired at all when it is off");
  delete mockWindow.fetch;
  mockWindow.YL_CONTENT = undefined;
  console.log("  ✓ enableOrderStatusLookup gates the page section");

  // 12. Escaping of whatever the visitor typed
  console.log("\n  --- 12. Testing escaping of the echoed reference ---");
  assert.ok(
    !main.orderStatusFallbackHTML('<img src=x onerror="alert(1)">').includes("<img"),
    "A markup payload in the reference is escaped, not rendered"
  );
  assert.ok(
    main.orderStatusFallbackHTML('<img src=x onerror="alert(1)">').includes("&lt;img"),
    "...and is shown escaped"
  );
  console.log("  ✓ The echoed reference is escaped");

  // 13. Action bar, claim & change-request badges, and fallbacks in renderOrderStatusResult
  console.log("\n  --- 13. Testing action bar, claim badges, and missing-token/page fallbacks ---");
  const actionLog = [];
  mockWindow.YL_ORDERS_PAGE = {
    shortOrderRef(sid) {
      return String(sid || "")
        .slice(-8)
        .toUpperCase();
    },
    setClaimToken(token) {
      actionLog.push(["setClaimToken", token]);
    },
    isEligibleForChangeRequest(order) {
      if (!order || !order.sessionId) return false;
      if (order.trackingUrl || (order.fulfillment && order.fulfillment.trackingUrl)) return false;
      if (typeof order.changeRequestEligible === "boolean") return order.changeRequestEligible;
      return (
        String(
          (order.fulfillment && order.fulfillment.status) || order.status || ""
        ).toLowerCase() === "processing"
      );
    },
    paintClaimBadges(el, claims, changeRequests) {
      actionLog.push(["paintClaimBadges", el.className, claims, changeRequests]);
      const changes = Array.isArray(changeRequests) ? changeRequests : [];
      const list = Array.isArray(claims) ? claims : [];
      if (changes.length || list.length) {
        el.hidden = false;
        changes.forEach((req) => {
          const badge = mockDocument.createElement("span");
          badge.className = "orders-claim-badge orders-change-badge";
          badge.textContent = req.id;
          el.appendChild(badge);
        });
        list.forEach((c) => {
          const badge = mockDocument.createElement("span");
          badge.className = "orders-claim-badge";
          badge.textContent = c.id;
          el.appendChild(badge);
        });
      }
    },
    reorder(order, noteEl) {
      actionLog.push(["reorder", order.sessionId, noteEl.className]);
      noteEl.textContent = "Added to your cart.";
    },
    printOrderCard(cardEl) {
      actionLog.push(["printOrderCard", cardEl.className]);
    },
    openChangeRequestDrawer(order, badgesEl, btnEl) {
      actionLog.push([
        "openChangeRequestDrawer",
        order.sessionId,
        badgesEl.className,
        btnEl.className
      ]);
    },
    openClaimDrawer(order, badgesEl, btnEl) {
      actionLog.push(["openClaimDrawer", order.sessionId, badgesEl.className, btnEl.className]);
    }
  };

  const enrichedOrder = Object.assign({}, PAID_ORDER, {
    claimToken: "tok_claim_abc123",
    claimTokenExpiresAt: Date.now() + 3600000,
    claims: [{ id: "YL-RC-9999-8888", claimType: "damaged", status: "submitted" }],
    changeRequests: [{ id: "YL-CR-ABCD-1234", requestType: "edit_address", status: "pending" }],
    changeRequestEligible: true
  });
  const actionContainer = createEl("div");
  main.renderOrderStatusResult(actionContainer, enrichedOrder);

  assert.deepStrictEqual(
    actionLog[0],
    ["setClaimToken", "tok_claim_abc123"],
    "renderOrderStatusResult passes claimToken to window.YL_ORDERS_PAGE.setClaimToken"
  );
  assert.strictEqual(
    actionLog[1][0],
    "paintClaimBadges",
    "renderOrderStatusResult paints existing claim badges"
  );
  assert.deepStrictEqual(
    actionLog[1][3],
    enrichedOrder.changeRequests,
    "renderOrderStatusResult passes order.changeRequests as 3rd argument to paintClaimBadges"
  );
  const badgeSpans = findByTag(actionContainer, "SPAN");
  assert.strictEqual(
    badgeSpans.filter((el) =>
      String(el.className || "")
        .split(/\s+/)
        .includes("orders-change-badge")
    ).length,
    1,
    "Existing change-request badge is rendered inside the result card"
  );
  assert.strictEqual(
    badgeSpans.filter((el) =>
      String(el.className || "")
        .split(/\s+/)
        .includes("orders-claim-badge")
    ).length,
    2,
    "Both change-request and claim badges are rendered inside the result card"
  );

  const findBtn = (root, cls) =>
    findByTag(root, "BUTTON").filter((b) =>
      String(b.className || "")
        .split(/\s+/)
        .includes(cls)
    );

  const actionBar = findByClass(actionContainer, "orders-actions");
  assert.strictEqual(actionBar.length, 1, "Result card renders an .orders-actions bar");
  const reorderBtns = findBtn(actionContainer, "orders-reorder-btn");
  const printBtns = findBtn(actionContainer, "orders-print-btn");
  const changeBtns = findBtn(actionContainer, "orders-change-btn");
  const claimBtns = findBtn(actionContainer, "orders-claim-btn");
  assert.strictEqual(reorderBtns.length, 1, "Renders Reorder button");
  assert.strictEqual(reorderBtns[0].textContent, "Reorder", "Reorder label matches");
  assert.strictEqual(printBtns.length, 1, "Renders Print Receipt button");
  assert.strictEqual(printBtns[0].textContent, "Print Receipt", "Print Receipt label matches");
  assert.strictEqual(
    changeBtns.length,
    1,
    "Renders Cancel or edit address button when eligible and claimToken is present"
  );
  assert.strictEqual(
    changeBtns[0].textContent,
    "Cancel or edit address",
    "Cancel or edit address label matches"
  );
  assert.strictEqual(
    changeBtns[0].getAttribute("aria-label"),
    "Cancel or edit address for order E_ABC123",
    "Cancel or edit address carries accessible aria-label"
  );
  assert.strictEqual(claimBtns.length, 1, "Renders claim button when claimToken is present");
  assert.strictEqual(
    claimBtns[0].textContent,
    "Request exchange or report damage",
    "Claim button label matches"
  );

  reorderBtns[0].dispatchEvent({ type: "click" });
  printBtns[0].dispatchEvent({ type: "click" });
  changeBtns[0].dispatchEvent({ type: "click" });
  claimBtns[0].dispatchEvent({ type: "click" });

  assert.deepStrictEqual(
    actionLog.slice(2),
    [
      ["reorder", "cs_live_abc123", "orders-reorder-note"],
      ["printOrderCard", "order-status-result"],
      [
        "openChangeRequestDrawer",
        "cs_live_abc123",
        "orders-claim-badges",
        "btn btn-outline btn-sm orders-change-btn"
      ],
      [
        "openClaimDrawer",
        "cs_live_abc123",
        "orders-claim-badges",
        "btn btn-outline btn-sm orders-claim-btn"
      ]
    ],
    "Action bar buttons wire to reorder, printOrderCard, openChangeRequestDrawer, and openClaimDrawer"
  );
  const reorderNote = findByClass(actionContainer, "orders-reorder-note")[0];
  assert.strictEqual(reorderNote.hidden, false, "Clicking Reorder reveals the status note");

  // Shipped / ineligible order hides Cancel or edit address but keeps claim, Reorder, Print Receipt
  const shippedOrderContainer = createEl("div");
  main.renderOrderStatusResult(
    shippedOrderContainer,
    Object.assign({}, enrichedOrder, {
      changeRequestEligible: false,
      fulfillment: {
        status: "shipped",
        trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123",
        shippedAt: "2026-03-16"
      }
    })
  );
  assert.strictEqual(
    findBtn(shippedOrderContainer, "orders-change-btn").length,
    0,
    "Shipped order hides Cancel or edit address button"
  );
  assert.strictEqual(
    findBtn(shippedOrderContainer, "orders-claim-btn").length,
    1,
    "Shipped order still renders Request exchange or report damage"
  );

  // Cancel-only (pickup / unsent digital) order uses getChangeActionMeta label and aria-label
  mockWindow.YL_ORDERS_PAGE.getChangeActionMeta = (order, orderRef) => {
    const actions = Array.isArray(order.allowedChangeActions)
      ? order.allowedChangeActions
      : ["cancel_order", "edit_address"];
    const cancelOnly = actions.indexOf("edit_address") === -1;
    return {
      actions,
      eligible: actions.length > 0,
      cancelOnly,
      label: cancelOnly ? "Cancel order" : "Cancel or edit address",
      ariaLabel: cancelOnly
        ? "Cancel order " + orderRef
        : "Cancel or edit address for order " + orderRef,
      dialogTitle: cancelOnly ? "Cancel order" : "Cancel order or update shipping address"
    };
  };
  const pickupOrderContainer = createMockElement("div");
  main.renderOrderStatusResult(
    pickupOrderContainer,
    Object.assign({}, enrichedOrder, {
      delivery: "pickup",
      allowedChangeActions: ["cancel_order"],
      changeRequestEligible: true
    })
  );
  const pickupChangeBtns = findBtn(pickupOrderContainer, "orders-change-btn");
  assert.strictEqual(pickupChangeBtns.length, 1, "Pickup order renders change button");
  assert.strictEqual(
    pickupChangeBtns[0].textContent,
    "Cancel order",
    "Pickup order renders Cancel order label instead of Cancel or edit address"
  );
  assert.strictEqual(
    pickupChangeBtns[0].getAttribute("aria-label"),
    "Cancel order E_ABC123",
    "Pickup order carries cancel-only aria-label"
  );
  delete mockWindow.YL_ORDERS_PAGE.getChangeActionMeta;

  // Missing-token fallback hides change & claim buttons and skips setClaimToken
  actionLog.length = 0;
  const noTokenContainer = createEl("div");
  main.renderOrderStatusResult(
    noTokenContainer,
    Object.assign({}, PAID_ORDER, {
      claimToken: null,
      claims: [],
      changeRequests: [],
      changeRequestEligible: true
    })
  );
  assert.strictEqual(
    actionLog.some((e) => e[0] === "setClaimToken"),
    false,
    "Missing claimToken does not call setClaimToken"
  );
  assert.strictEqual(
    findBtn(noTokenContainer, "orders-change-btn").length,
    0,
    "Missing claimToken hides the change-request button"
  );
  assert.strictEqual(
    findBtn(noTokenContainer, "orders-claim-btn").length,
    0,
    "Missing claimToken hides the claim button"
  );
  assert.strictEqual(
    findBtn(noTokenContainer, "orders-reorder-btn").length,
    1,
    "Missing claimToken still renders Reorder"
  );
  assert.strictEqual(
    findBtn(noTokenContainer, "orders-print-btn").length,
    1,
    "Missing claimToken still renders Print Receipt"
  );

  // Missing YL_ORDERS_PAGE fallback omits reorder/change/claim and falls back to window.print()
  delete mockWindow.YL_ORDERS_PAGE;
  let windowPrintCalls = 0;
  mockWindow.print = () => {
    windowPrintCalls++;
  };
  const fallbackContainer = createEl("div");
  main.renderOrderStatusResult(fallbackContainer, enrichedOrder);
  assert.strictEqual(
    findBtn(fallbackContainer, "orders-reorder-btn").length,
    0,
    "Without orders.js, Reorder button is omitted safely"
  );
  assert.strictEqual(
    findBtn(fallbackContainer, "orders-change-btn").length,
    0,
    "Without orders.js, Cancel or edit address button is omitted safely"
  );
  assert.strictEqual(
    findBtn(fallbackContainer, "orders-claim-btn").length,
    0,
    "Without orders.js, claim button is omitted safely"
  );
  const fallbackPrintBtns = findBtn(fallbackContainer, "orders-print-btn");
  assert.strictEqual(
    fallbackPrintBtns.length,
    1,
    "Without orders.js, Print Receipt button still renders"
  );
  fallbackPrintBtns[0].dispatchEvent({ type: "click" });
  assert.strictEqual(windowPrintCalls, 1, "Without orders.js, Print Receipt calls window.print()");
  delete mockWindow.print;
  console.log("  ✓ Action bar, claim badges, and missing-token/page fallbacks behave as expected");

  // 14. Shared fulfillment stepper, carrier parsing, exception banners & copy feedback
  console.log("\n  --- 14. Testing shared fulfillment stepper & carrier card ---");
  const fsMod = require("fs");
  const pathMod = require("path");
  const fulfillmentMod = require("../assets/js/order-fulfillment.js");
  const fulfillmentSrc = fsMod.readFileSync(
    pathMod.join(__dirname, "../assets/js/order-fulfillment.js"),
    "utf8"
  );
  assert.strictEqual(
    /innerHTML/.test(fulfillmentSrc),
    false,
    "assets/js/order-fulfillment.js must never mention or use innerHTML"
  );

  // Carrier URL parsing (USPS, UPS, FedEx, DHL, custom, hostile)
  const usps = fulfillmentMod.parseTrackingInfo(
    "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223847561204"
  );
  assert.strictEqual(usps.carrier, "USPS", "Parses USPS carrier");
  assert.strictEqual(usps.trackingNumber, "9400111899223847561204", "Extracts USPS number");

  const ups = fulfillmentMod.parseTrackingInfo(
    "https://www.ups.com/track?loc=en_US&tracknum=1Z999AA10123456784"
  );
  assert.strictEqual(ups.carrier, "UPS", "Parses UPS carrier");
  assert.strictEqual(ups.trackingNumber, "1Z999AA10123456784", "Extracts UPS number");

  const fedex = fulfillmentMod.parseTrackingInfo(
    "https://www.fedex.com/fedextrack/?trknbr=794644790138"
  );
  assert.strictEqual(fedex.carrier, "FedEx", "Parses FedEx carrier");
  assert.strictEqual(fedex.trackingNumber, "794644790138", "Extracts FedEx number");

  const dhl = fulfillmentMod.parseTrackingInfo(
    "https://www.dhl.com/us-en/home/tracking.html?tracking-id=1234567890"
  );
  assert.strictEqual(dhl.carrier, "DHL", "Parses DHL carrier");
  assert.strictEqual(dhl.trackingNumber, "1234567890", "Extracts DHL number");

  const custom = fulfillmentMod.parseTrackingInfo("https://track.pirateship.com/custom-parcel");
  assert.strictEqual(custom.carrier, "", "Unknown carrier URL does not invent carrier");
  assert.strictEqual(custom.trackingNumber, "", "Unknown carrier URL does not invent number");
  assert.strictEqual(
    custom.url,
    "https://track.pirateship.com/custom-parcel",
    "Unknown carrier URL still keeps sanitized tracking link"
  );

  assert.strictEqual(
    fulfillmentMod.parseTrackingInfo("javascript:alert(1)"),
    null,
    "Hostile javascript: tracking URL is rejected"
  );

  // Exported shared order helpers: safeHttpUrl, formatOrderAmount, formatOrderPlacedAt
  assert.strictEqual(
    fulfillmentMod.safeHttpUrl("https://tools.usps.com/go/TrackConfirmAction?tLabels=9400"),
    "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400",
    "safeHttpUrl preserves valid https URL"
  );
  assert.strictEqual(
    fulfillmentMod.safeHttpUrl("http://example.com/track"),
    "http://example.com/track",
    "safeHttpUrl preserves valid http URL"
  );
  assert.strictEqual(
    fulfillmentMod.safeHttpUrl("/track/123", "https://example.org/orders.html"),
    "https://example.org/track/123",
    "safeHttpUrl resolves relative paths against explicit base"
  );
  assert.strictEqual(
    fulfillmentMod.safeHttpUrl("javascript:alert(1)"),
    "",
    "safeHttpUrl rejects javascript: protocol"
  );
  assert.strictEqual(
    fulfillmentMod.safeHttpUrl("mailto:orders@yallternativeliving.com"),
    "",
    "safeHttpUrl rejects mailto: protocol"
  );
  assert.strictEqual(
    fulfillmentMod.safeHttpUrl("data:text/html,<script>alert(1)</script>"),
    "",
    "safeHttpUrl rejects data: protocol"
  );
  assert.strictEqual(fulfillmentMod.safeHttpUrl(""), "", "safeHttpUrl returns empty for empty str");
  assert.strictEqual(fulfillmentMod.safeHttpUrl(null), "", "safeHttpUrl returns empty for null");

  assert.strictEqual(
    fulfillmentMod.formatOrderAmount(4200, "usd"),
    "$42",
    "formatOrderAmount omits .00 for whole USD dollars"
  );
  assert.strictEqual(
    fulfillmentMod.formatOrderAmount(4250),
    "$42.50",
    "formatOrderAmount defaults currency to USD and formats cents"
  );
  assert.strictEqual(
    fulfillmentMod.formatOrderAmount(0, "USD"),
    "$0",
    "formatOrderAmount formats zero cents as $0"
  );
  assert.strictEqual(
    fulfillmentMod.formatOrderAmount("not-a-number", "usd"),
    "",
    "formatOrderAmount returns empty string for non-finite cents"
  );
  assert.ok(
    fulfillmentMod.formatOrderAmount(1999, "eur").includes("19"),
    "formatOrderAmount formats non-USD currency via Intl.NumberFormat"
  );
  assert.strictEqual(
    fulfillmentMod.formatOrderAmount(1234, "INVALID_CUR"),
    "INVALID_CUR 12.34",
    "formatOrderAmount falls back cleanly for invalid currency codes"
  );

  assert.strictEqual(
    fulfillmentMod.shortOrderRef("cs_live_1234567890abcdef"),
    "90ABCDEF",
    "shortOrderRef returns last 8 alphanumeric characters uppercased"
  );
  assert.strictEqual(
    fulfillmentMod.shortOrderRef("cs_test_ab-cd_12"),
    "STABCD12",
    "shortOrderRef strips non-alphanumeric characters before slicing"
  );
  assert.strictEqual(
    fulfillmentMod.shortOrderRef(""),
    "",
    "shortOrderRef returns empty string for empty input"
  );

  assert.strictEqual(
    fulfillmentMod.formatOrderPlacedAt(0),
    "",
    "formatOrderPlacedAt returns empty string for 0"
  );
  assert.strictEqual(
    fulfillmentMod.formatOrderPlacedAt(-100),
    "",
    "formatOrderPlacedAt returns empty string for negative timestamp"
  );
  assert.strictEqual(
    fulfillmentMod.formatOrderPlacedAt("bad"),
    "",
    "formatOrderPlacedAt returns empty string for NaN"
  );
  const enPlaced = fulfillmentMod.formatOrderPlacedAt(1797638400);
  const esPlaced = fulfillmentMod.formatOrderPlacedAt(1797638400, "es");
  assert.ok(enPlaced.includes("2026"), "formatOrderPlacedAt renders year in default locale");
  assert.ok(esPlaced.includes("2026"), "formatOrderPlacedAt renders year in es locale");
  assert.ok(
    /diciembre/i.test(esPlaced),
    "formatOrderPlacedAt renders Spanish month name when locale is 'es'"
  );
  const origToLocaleDateString = Date.prototype.toLocaleDateString;
  try {
    Date.prototype.toLocaleDateString = function () {
      throw new Error("Intl unavailable");
    };
    assert.strictEqual(
      fulfillmentMod.formatOrderPlacedAt(1797638400),
      new Date(1797638400 * 1000).toISOString().slice(0, 10),
      "formatOrderPlacedAt falls back to ISO date when toLocaleDateString throws"
    );
  } finally {
    Date.prototype.toLocaleDateString = origToLocaleDateString;
  }

  // Mode-aware steppers (ship, pickup, digital, legacy null)
  const shipModel = fulfillmentMod.buildFulfillmentModel({
    status: "shipped",
    delivery: "ship",
    shippedAt: "2026-12-21",
    placedAt: 1797638400,
    trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223847561204"
  });
  assert.strictEqual(shipModel.kind, "stepper");
  assert.strictEqual(shipModel.steps.length, 4, "Ship order renders 4-stage stepper");
  assert.strictEqual(shipModel.steps[0].state, "complete");
  assert.strictEqual(shipModel.steps[1].state, "complete");
  assert.strictEqual(shipModel.steps[2].state, "current");
  assert.strictEqual(shipModel.steps[3].state, "next");

  const pickupModel = fulfillmentMod.buildFulfillmentModel({
    status: "processing",
    delivery: "pickup",
    pickupMarket: "Landrum Farmers Market"
  });
  assert.strictEqual(pickupModel.kind, "stepper");
  assert.strictEqual(pickupModel.steps.length, 3, "Pickup order renders 3-stage stepper");
  assert.strictEqual(pickupModel.steps[2].labelEn, "Market Pick-Up");
  assert.strictEqual(pickupModel.steps[2].subEn, "Landrum Farmers Market");

  const digitalModel = fulfillmentMod.buildFulfillmentModel({
    status: "fulfilled",
    delivery: "digital"
  });
  assert.strictEqual(digitalModel.kind, "stepper");
  assert.strictEqual(digitalModel.steps.length, 2, "Digital order renders 2-stage stepper");
  assert.strictEqual(digitalModel.steps[1].labelEn, "Delivered by Email");
  assert.strictEqual(digitalModel.steps[1].state, "complete");

  const legacyNullModel = fulfillmentMod.buildFulfillmentModel({
    status: "processing",
    delivery: null,
    shippedAt: null
  });
  assert.strictEqual(legacyNullModel.kind, "stepper");
  assert.strictEqual(legacyNullModel.delivery, "ship", "Null delivery degrades to ship");
  assert.strictEqual(legacyNullModel.steps.length, 4);

  // Exception banners replace stepper for refunded, cancelled, disputed, expired, unpaid
  const exceptionCases = [
    { status: "refunded", expected: "refunded" },
    { status: "cancelled", expected: "cancelled" },
    { status: "disputed", expected: "disputed" },
    { status: "disputed_lost", expected: "refunded" },
    {
      status: "expired",
      paymentStatus: "unpaid",
      fulfillment: { status: "processing" },
      expected: "expired"
    },
    {
      status: "complete",
      paymentStatus: "unpaid",
      fulfillment: { status: "processing" },
      expected: "unpaid"
    }
  ];
  for (const ex of exceptionCases) {
    const m = fulfillmentMod.buildFulfillmentModel(ex);
    assert.strictEqual(
      m.kind,
      "banner",
      `Exception state ${ex.expected} renders banner instead of stepper`
    );
    assert.strictEqual(m.code, ex.expected);
  }

  // Copy button + aria-live="polite" announcement
  let copiedValue = "";
  const origNav = global.navigator;
  Object.defineProperty(global, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: (val) => {
          copiedValue = val;
          return Promise.resolve();
        }
      }
    }
  });
  const shippedContainer = createEl("div");
  main.renderOrderStatusResult(shippedContainer, {
    found: true,
    sessionId: "cs_live_ship99",
    status: "complete",
    paymentStatus: "paid",
    amountTotal: 5600,
    currency: "usd",
    placedAt: 1797638400,
    delivery: "ship",
    fulfillment: {
      status: "shipped",
      shippedAt: "2026-12-21",
      trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111899223847561204"
    },
    items: [{ name: "Magnesium Moon Salve", quantity: 1 }]
  });
  assert.ok(
    shippedContainer.textContent.includes("USPS"),
    "Rendered result shows parsed carrier badge"
  );
  assert.ok(
    shippedContainer.textContent.includes("9400111899223847561204"),
    "Rendered result shows extracted tracking number"
  );
  assert.ok(
    shippedContainer.textContent.includes("2026"),
    "Rendered result shows formatted shippedAt date"
  );
  const copyBtns = findByClass(shippedContainer, "yl-copy-btn");
  const liveEls = findByClass(shippedContainer, "sr-only yl-copy-live");
  assert.strictEqual(copyBtns.length, 1, "Copy button renders on carrier card");
  assert.strictEqual(liveEls.length, 1, "Accessible aria-live region renders on carrier card");
  assert.strictEqual(liveEls[0].getAttribute("aria-live"), "polite");
  copyBtns[0].dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(copiedValue, "9400111899223847561204", "Clicking Copy copies tracking number");
  assert.strictEqual(copyBtns[0].textContent, "Copied", "Copy button updates to Copied");
  assert.strictEqual(
    liveEls[0].textContent,
    "Tracking number copied",
    "aria-live polite region announces copy confirmation"
  );
  Object.defineProperty(global, "navigator", { configurable: true, value: origNav });
  console.log("  ✓ Shared fulfillment stepper, carrier parser, banners, and copy feedback pass");

  console.log("\n  --- 15. Testing itemized order totals renderer (order-totals.js) ---");
  const totalsMod = require("../assets/js/order-totals.js");
  const totalsSrc = fs.readFileSync(
    pathMod.join(__dirname, "../assets/js/order-totals.js"),
    "utf8"
  );
  assert.ok(
    !/innerHTML/i.test(totalsSrc),
    "assets/js/order-totals.js must never mention or use innerHTML"
  );

  // Full itemized order with discount code, gift card, shipping, and tax
  const itemizedContainer = createEl("div");
  main.renderOrderStatusResult(itemizedContainer, {
    found: true,
    sessionId: "cs_itemized_ui_1",
    status: "complete",
    paymentStatus: "paid",
    delivery: "ship",
    amountSubtotalCents: 6600,
    amountDiscountCents: 990,
    discountCode: "WINTER15",
    giftCardAppliedCents: 1500,
    amountShippingCents: 650,
    amountTaxCents: 334,
    amountTotalCents: 5094,
    currency: "usd",
    items: [{ name: "Appalachian Pine Tallow Balm (4 oz)", quantity: 2 }]
  });
  const dlEls = findByClass(itemizedContainer, "orders-totals");
  assert.strictEqual(dlEls.length, 1, "Itemized order renders <dl class='orders-totals'>");
  const dlText = dlEls[0].textContent;
  assert.ok(dlText.includes("Subtotal") && dlText.includes("$66.00"), "Renders Subtotal");
  assert.ok(
    dlText.includes("Discount (WINTER15)") && dlText.includes("-$9.90"),
    "Renders Discount with code"
  );
  assert.ok(dlText.includes("Gift card") && dlText.includes("-$15.00"), "Renders Gift card");
  assert.ok(dlText.includes("Shipping") && dlText.includes("$6.50"), "Renders Shipping");
  assert.ok(dlText.includes("Tax") && dlText.includes("$3.34"), "Renders Tax");
  assert.ok(dlText.includes("Total paid") && dlText.includes("$50.94"), "Renders Total paid");

  // Full gift-card coverage including shipping uses tr() for (covered by gift card)
  const seenKeys = [];
  const gcCoveredDl = totalsMod.renderTotals(
    mockDocument,
    {
      delivery: "ship",
      amountSubtotalCents: 2000,
      amountDiscountCents: 0,
      giftCardAppliedCents: 2600,
      amountShippingCents: 600,
      amountTaxCents: 0,
      amountTotalCents: 0,
      currency: "usd"
    },
    {
      tr: (k, fb) => {
        seenKeys.push(k);
        return k === "orders.coveredByGiftCard" ? "(cubierto con tarjeta de regalo)" : fb;
      }
    }
  );
  const gcCoveredText = gcCoveredDl.textContent;
  assert.ok(
    seenKeys.includes("orders.coveredByGiftCard"),
    "order-totals.js routes (covered by gift card) through tr()"
  );
  assert.ok(
    gcCoveredText.includes("$0.00 (cubierto con tarjeta de regalo)"),
    "order-totals.js renders localized covered-by-gift-card suffix"
  );
  assert.ok(
    gcCoveredText.includes("$6.00") && gcCoveredText.includes("-$26.00"),
    "order-totals.js displays gross shipping ($6.00) alongside gross gift card (-$26.00)"
  );

  // Legacy order degrades cleanly
  const legacyEl = totalsMod.renderTotals(mockDocument, {
    amountSubtotalCents: null,
    amountTotalCents: 3400,
    currency: "usd"
  });
  assert.strictEqual(legacyEl.tagName, "P", "Legacy order degrades to single <p> total");
  assert.ok(legacyEl.textContent.includes("$34.00"), "Legacy order displays stored total");

  // mountOrderTotals: missing session token omits load button and never calls requestFn
  let noTokenReqCalls = 0;
  const noTokenCard = createEl("article");
  const noTokenOrder = {
    sessionId: "cs_test_notoken_01",
    amountSubtotalCents: null,
    amountTotalCents: 2800,
    currency: "usd"
  };
  const noTokenCtl = totalsMod.mountOrderTotals(mockDocument, noTokenCard, noTokenOrder, {
    getSessionToken: () => "",
    request: () => {
      noTokenReqCalls += 1;
      return Promise.resolve({ status: 200, data: { amountSubtotalCents: 2800 } });
    }
  });
  assert.strictEqual(
    findByClass(noTokenCard, "orders-totals-load-btn no-print").length,
    0,
    "mountOrderTotals omits load button when session token is missing"
  );
  let noTokenPrintCalls = 0;
  noTokenCtl.ensureBeforePrint(createEl("button"), () => {
    noTokenPrintCalls += 1;
  });
  assert.strictEqual(
    noTokenReqCalls,
    0,
    "ensureBeforePrint skips fetch when session token is missing"
  );
  assert.strictEqual(
    noTokenPrintCalls,
    1,
    "ensureBeforePrint still calls printFn without a session token"
  );

  // mountOrderTotals: token cleared before click returns false without calling requestFn
  let dynamicToken = "sess_tok_initial";
  let clearedTokenReqCalls = 0;
  const clearedTokenCard = createEl("article");
  const clearedTokenOrder = {
    sessionId: "cs_test_cleared_tok",
    amountSubtotalCents: null,
    amountTotalCents: 2500,
    currency: "usd"
  };
  totalsMod.mountOrderTotals(mockDocument, clearedTokenCard, clearedTokenOrder, {
    getSessionToken: () => dynamicToken,
    request: () => {
      clearedTokenReqCalls += 1;
      return Promise.resolve({ status: 200, data: { amountSubtotalCents: 2500 } });
    }
  });
  const clearedBtn = findByClass(clearedTokenCard, "orders-totals-load-btn no-print")[0];
  assert.ok(clearedBtn, "load button renders when session token is present at mount");
  dynamicToken = "";
  clearedBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(
    clearedTokenReqCalls,
    0,
    "fetchLegacyTotals returns false without calling requestFn when session token is missing at click"
  );
  assert.strictEqual(clearedBtn.disabled, false, "load button is re-enabled when token is missing");

  // mountOrderTotals: clicking load button disables button, POSTs Bearer request, and renders <dl>
  let resolveSuccessReq;
  const successReqs = [];
  const successCard = createEl("article");
  const successOrder = {
    sessionId: "cs_test_mount_ok_1",
    delivery: "ship",
    amountSubtotalCents: null,
    amountTotalCents: 4700,
    currency: "usd"
  };
  totalsMod.mountOrderTotals(mockDocument, successCard, successOrder, {
    getSessionToken: () => "v1.unit-session-token.sig",
    request: (url, init) => {
      successReqs.push({ url, init });
      return new Promise((resolve) => {
        resolveSuccessReq = resolve;
      });
    }
  });
  const loadBtn = findByClass(successCard, "orders-totals-load-btn no-print")[0];
  assert.ok(loadBtn, "mountOrderTotals renders orders-totals-load-btn for legacy order");
  loadBtn.dispatchEvent({ type: "click" });
  assert.strictEqual(loadBtn.disabled, true, "clicking load button disables it while loading");
  assert.strictEqual(loadBtn.textContent, "Loading…", "clicking load button shows loading label");
  assert.strictEqual(successReqs.length, 1, "clicking load button issues one POST request");
  assert.strictEqual(
    successReqs[0].url,
    "/api/orders/receipt-totals",
    "load button posts to /api/orders/receipt-totals"
  );
  assert.strictEqual(successReqs[0].init.method, "POST", "load button uses POST method");
  assert.strictEqual(
    successReqs[0].init.headers.Authorization,
    "Bearer v1.unit-session-token.sig",
    "load button sends Bearer Authorization header"
  );
  assert.strictEqual(
    successReqs[0].init.body,
    JSON.stringify({ sessionId: "cs_test_mount_ok_1" }),
    "load button sends JSON { sessionId }"
  );
  resolveSuccessReq({
    status: 200,
    data: {
      ok: true,
      cached: false,
      amountSubtotalCents: 4600,
      amountDiscountCents: 500,
      discountCode: "SPRING5",
      giftCardAppliedCents: 0,
      amountShippingCents: 400,
      amountTaxCents: 200,
      amountTotalCents: 4700
    }
  });
  await new Promise((r) => setTimeout(r, 10));
  const mountedDls = findByClass(successCard, "orders-totals");
  assert.strictEqual(
    mountedDls.length,
    1,
    "successful backfill renders <dl class='orders-totals'>"
  );
  assert.ok(
    mountedDls[0].textContent.includes("Subtotal") &&
      mountedDls[0].textContent.includes("$46.00") &&
      mountedDls[0].textContent.includes("Discount (SPRING5)") &&
      mountedDls[0].textContent.includes("$47.00"),
    "mounted <dl> displays backfilled breakdown rows"
  );
  assert.strictEqual(
    findByClass(successCard, "orders-totals-load-btn no-print").length,
    0,
    "load button is replaced by <dl class='orders-totals'>"
  );

  // mountOrderTotals: non-200 response restores button label and enabled state
  const non200Card = createEl("article");
  const non200Order = {
    sessionId: "cs_test_mount_503",
    amountSubtotalCents: null,
    amountTotalCents: 3100,
    currency: "usd"
  };
  totalsMod.mountOrderTotals(mockDocument, non200Card, non200Order, {
    getSessionToken: () => "v1.unit-session-token.sig",
    request: () => Promise.resolve({ status: 503, data: { error: "Unavailable" } })
  });
  const non200Btn = findByClass(non200Card, "orders-totals-load-btn no-print")[0];
  non200Btn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(non200Btn.disabled, false, "non-200 response re-enables load button");
  assert.strictEqual(
    non200Btn.textContent,
    "Show itemized breakdown",
    "non-200 response restores original button label"
  );
  assert.strictEqual(
    non200Order._totalsAttempted,
    true,
    "non-200 response leaves _totalsAttempted true"
  );

  // mountOrderTotals: rejected request restores button and resets _totalsAttempted for retry
  let rejectAttempt = 0;
  const rejectCard = createEl("article");
  const rejectOrder = {
    sessionId: "cs_test_mount_reject",
    amountSubtotalCents: null,
    amountTotalCents: 2900,
    currency: "usd"
  };
  totalsMod.mountOrderTotals(mockDocument, rejectCard, rejectOrder, {
    getSessionToken: () => "v1.unit-session-token.sig",
    request: () => {
      rejectAttempt += 1;
      if (rejectAttempt === 1) return Promise.reject(new Error("network down"));
      return Promise.resolve({
        status: 200,
        data: {
          amountSubtotalCents: 2500,
          amountDiscountCents: 0,
          discountCode: null,
          giftCardAppliedCents: 0,
          amountShippingCents: 400,
          amountTaxCents: 0
        }
      });
    }
  });
  const rejectBtn = findByClass(rejectCard, "orders-totals-load-btn no-print")[0];
  rejectBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(rejectBtn.disabled, false, "rejected request re-enables load button");
  assert.strictEqual(
    rejectBtn.textContent,
    "Show itemized breakdown",
    "rejected request restores original button label"
  );
  assert.strictEqual(
    rejectOrder._totalsAttempted,
    false,
    "rejected request resets _totalsAttempted to false for retry"
  );
  rejectBtn.dispatchEvent({ type: "click" });
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(
    findByClass(rejectCard, "orders-totals").length,
    1,
    "retry after rejected request renders <dl class='orders-totals'>"
  );

  // ensureBeforePrint: fetches once before calling printFn, skips repeat when _totalsAttempted is true
  let printFetchCalls = 0;
  let printInvocations = 0;
  let dlPresentAtPrint = false;
  const printCard = createEl("article");
  const printOrder = {
    sessionId: "cs_test_print_ok",
    amountSubtotalCents: null,
    amountTotalCents: 3600,
    currency: "usd"
  };
  const printCtl = totalsMod.mountOrderTotals(mockDocument, printCard, printOrder, {
    getSessionToken: () => "v1.unit-session-token.sig",
    request: () => {
      printFetchCalls += 1;
      return Promise.resolve({
        status: 200,
        data: {
          amountSubtotalCents: 3000,
          amountDiscountCents: 0,
          discountCode: null,
          giftCardAppliedCents: 0,
          amountShippingCents: 600,
          amountTaxCents: 0
        }
      });
    }
  });
  const printBtn = createEl("button");
  printCtl.ensureBeforePrint(printBtn, () => {
    printInvocations += 1;
    dlPresentAtPrint = findByClass(printCard, "orders-totals").length === 1;
  });
  assert.strictEqual(
    printBtn.disabled,
    true,
    "ensureBeforePrint disables print button during fetch"
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(printFetchCalls, 1, "ensureBeforePrint fetches legacy totals once");
  assert.strictEqual(printInvocations, 1, "ensureBeforePrint invokes printFn after fetch");
  assert.strictEqual(
    dlPresentAtPrint,
    true,
    "ensureBeforePrint paints <dl> before invoking printFn"
  );
  assert.strictEqual(
    printBtn.disabled,
    false,
    "ensureBeforePrint re-enables print button after fetch"
  );

  // Second print call skips repeat fetch because breakdown is loaded / _totalsAttempted is true
  printCtl.ensureBeforePrint(printBtn, () => {
    printInvocations += 1;
  });
  assert.strictEqual(printFetchCalls, 1, "repeat ensureBeforePrint skips redundant fetch");
  assert.strictEqual(printInvocations, 2, "repeat ensureBeforePrint calls printFn immediately");

  // ensureBeforePrint on non-200 failure still calls printFn, and a second click skips refetch and still prints
  let failPrintFetches = 0;
  let failPrintCalls = 0;
  const failPrintCard = createEl("article");
  const failPrintOrder = {
    sessionId: "cs_test_print_fail",
    amountSubtotalCents: null,
    amountTotalCents: 2200,
    currency: "usd"
  };
  const failPrintCtl = totalsMod.mountOrderTotals(mockDocument, failPrintCard, failPrintOrder, {
    getSessionToken: () => "v1.unit-session-token.sig",
    request: () => {
      failPrintFetches += 1;
      return Promise.resolve({ status: 503, data: { error: "down" } });
    }
  });
  const failPrintBtn = createEl("button");
  failPrintCtl.ensureBeforePrint(failPrintBtn, () => {
    failPrintCalls += 1;
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(failPrintFetches, 1, "ensureBeforePrint attempted one fetch on failure");
  assert.strictEqual(failPrintCalls, 1, "ensureBeforePrint still calls printFn on non-200 failure");
  assert.strictEqual(
    failPrintBtn.disabled,
    false,
    "ensureBeforePrint re-enables print button on failure"
  );
  failPrintCtl.ensureBeforePrint(failPrintBtn, () => {
    failPrintCalls += 1;
  });
  assert.strictEqual(
    failPrintFetches,
    1,
    "second print click after non-200 response skips repeat fetch when _totalsAttempted is true"
  );
  assert.strictEqual(
    failPrintCalls,
    2,
    "second print click after non-200 response still invokes printFn"
  );
  console.log("  ✓ Itemized order totals renderer, mountOrderTotals, and print recovery pass");

  // --- Event helper resolveMarketEvent & receipt lookup renderPickupCard wiring ---
  console.log("\n  --- Testing resolveMarketEvent & pickup card wiring in receipt lookup ---");
  const eventHelpers = require("../assets/js/event-helpers.js");
  assert.strictEqual(
    typeof eventHelpers.resolveMarketEvent,
    "function",
    "event-helpers exports resolveMarketEvent"
  );
  const sampleEvents = {
    upcoming: [
      {
        id: "black-lantern-2027-01-30",
        name: "The Black Lantern Bazaar",
        date: "2027-01-30",
        dateLabel: "January 30, 2027 · Saturday, 11am–3pm",
        venue: "The Pour Market",
        address: "378 Technology Center Way",
        location: "Rock Hill, SC",
        zip: "29730"
      }
    ],
    past: [
      {
        id: "autumn-pop-up-2026-10-10",
        name: "Autumn Pop-Up",
        date: "2026-10-10",
        dateLabel: "October 10, 2026 · Saturday, 10am–2pm",
        venue: "Depot Lawn",
        address: "100 Main St",
        location: "Landrum, SC",
        zip: "29356"
      }
    ]
  };
  assert.strictEqual(
    eventHelpers.resolveMarketEvent(
      "The Black Lantern Bazaar — January 30, 2027 · Saturday, 11am–3pm (Rock Hill, SC)",
      sampleEvents
    )?.id,
    "black-lantern-2027-01-30",
    "resolveMarketEvent matches exact pickupLabelFor string in upcoming"
  );
  assert.strictEqual(
    eventHelpers.resolveMarketEvent(
      "Autumn Pop-Up — October 10, 2026 · Saturday, 10am–2pm (Landrum, SC)",
      sampleEvents
    )?.id,
    "autumn-pop-up-2026-10-10",
    "resolveMarketEvent matches exact pickupLabelFor string in past"
  );
  assert.strictEqual(
    eventHelpers.resolveMarketEvent("  the black lantern bazaar  ", sampleEvents)?.id,
    "black-lantern-2027-01-30",
    "resolveMarketEvent falls back to trimmed case-insensitive name match"
  );
  assert.strictEqual(
    eventHelpers.resolveMarketEvent("Cancelled Market — May 1, 2099 (Landrum, SC)", sampleEvents),
    null,
    "resolveMarketEvent returns null for unresolved market"
  );

  // Verify renderOrderStatusResult delegates to window.YL_ORDERS_PAGE.renderPickupCard with safeLinkUrl
  const prevOrdersPage = mockWindow.YL_ORDERS_PAGE;
  const pickupCalls = [];
  mockWindow.YL_ORDERS_PAGE = {
    renderPickupCard(cardNode, ord, safeUrlFn) {
      pickupCalls.push({ cardNode, ord, safeUrlFn });
      const stub = createEl("div");
      stub.className = "yl-pickup-card";
      stub.textContent = ord.pickupMarket || "";
      cardNode.appendChild(stub);
      return stub;
    }
  };
  const pickupStatusHost = createEl("div");
  const pickupOrderFixture = {
    found: true,
    sessionId: "cs_live_pickup123",
    status: "complete",
    paymentStatus: "paid",
    delivery: "pickup",
    pickupMarket:
      "The Black Lantern Bazaar — January 30, 2027 · Saturday, 11am–3pm (Rock Hill, SC)",
    amountTotalCents: 2400,
    currency: "usd",
    placedAt: 1798848000,
    items: [{ name: "Cedar & Sage Tallow Balm (4 oz)", quantity: 1 }],
    fulfillment: { status: "processing", trackingUrl: null, shippedAt: null }
  };
  main.renderOrderStatusResult(pickupStatusHost, pickupOrderFixture);
  mockWindow.YL_ORDERS_PAGE = prevOrdersPage;
  assert.strictEqual(
    pickupCalls.length,
    1,
    "renderOrderStatusResult invokes YL_ORDERS_PAGE.renderPickupCard once"
  );
  assert.strictEqual(
    pickupCalls[0].ord,
    pickupOrderFixture,
    "renderOrderStatusResult passes order to renderPickupCard"
  );
  assert.strictEqual(
    typeof pickupCalls[0].safeUrlFn,
    "function",
    "renderOrderStatusResult passes safeLinkUrl to renderPickupCard"
  );
  assert.strictEqual(
    pickupCalls[0].safeUrlFn("javascript:alert(1)"),
    "",
    "passed safeLinkUrl blocks javascript: URLs"
  );
  assert.strictEqual(
    findByClass(pickupStatusHost, "yl-pickup-card").length,
    1,
    "renderOrderStatusResult appends rendered pickup card into status result"
  );
  console.log("  ✓ resolveMarketEvent & receipt lookup renderPickupCard wiring pass");

  console.log("\nAll order-status-engine unit tests passed successfully!\n");
})().catch((err) => {
  console.error("\n✗ Order status engine test failed:\n");
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
