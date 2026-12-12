/**
 * @fileoverview Unit tests for Admin Orders/Fulfillment/Inventory workspace,
 * CMS schema additions (admin/config.yml), CSV export & formula-injection
 * neutralization, packing slip rendering, and /orders.html self-service UX.
 *
 * Run: node scripts/admin-ops.test.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const yaml = require("js-yaml");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error("  ✗ FAIL:", label);
  }
}

function eq(actual, expected, label) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.error(
      "  ✗ FAIL:",
      label,
      "\n      expected:",
      JSON.stringify(expected),
      "\n      got:     ",
      JSON.stringify(actual)
    );
  }
}

console.log("Running admin-ops.test.js...\n");

/* ============================================================================
   1. CSV Escaping & Spreadsheet Formula-Injection Neutralization
   ============================================================================ */
console.log("--- 1. CSV Export & Formula-Injection Neutralization ---");

const fulfillment = require("../admin/fulfillment.js");

eq(
  fulfillment.sanitizeCsvCell("Plain text"),
  "Plain text",
  "sanitizeCsvCell leaves benign text unquoted"
);
eq(
  fulfillment.sanitizeCsvCell("Salve, 2 oz"),
  '"Salve, 2 oz"',
  "sanitizeCsvCell quotes fields containing commas per RFC 4180"
);
eq(
  fulfillment.sanitizeCsvCell('Y\'all "Grit & Glitter"'),
  '"Y\'all ""Grit & Glitter"""',
  "sanitizeCsvCell doubles internal double quotes per RFC 4180"
);
eq(
  fulfillment.sanitizeCsvCell("Line 1\nLine 2"),
  '"Line 1\nLine 2"',
  "sanitizeCsvCell quotes fields containing newlines"
);
eq(
  fulfillment.sanitizeCsvCell("=CMD|' /C calc'!A0"),
  "'=CMD|' /C calc'!A0",
  "sanitizeCsvCell neutralizes leading = formula injection"
);
eq(
  fulfillment.sanitizeCsvCell("+SUM(A1:A5)"),
  "'+SUM(A1:A5)",
  "sanitizeCsvCell neutralizes leading + formula injection"
);
eq(
  fulfillment.sanitizeCsvCell("-2+3"),
  "'-2+3",
  "sanitizeCsvCell neutralizes leading - formula injection"
);
eq(
  fulfillment.sanitizeCsvCell("@SUM(1+1)"),
  "'@SUM(1+1)",
  "sanitizeCsvCell neutralizes leading @ formula injection"
);
eq(
  fulfillment.sanitizeCsvCell("\t=1+1"),
  "'\t=1+1",
  "sanitizeCsvCell neutralizes leading tab formula injection"
);
eq(
  fulfillment.sanitizeCsvCell("\r=1+1"),
  '"\'\r=1+1"',
  "sanitizeCsvCell neutralizes leading CR and quotes per RFC 4180"
);
eq(
  fulfillment.sanitizeCsvCell('  =HYPERLINK("https://evil.example")'),
  '"\'  =HYPERLINK(""https://evil.example"")"',
  "sanitizeCsvCell neutralizes space-padded formula injection and escapes quotes"
);
eq(fulfillment.sanitizeCsvCell(null), "", "sanitizeCsvCell handles null cleanly");

const csvOutput = fulfillment.ordersToCsv([
  {
    session_id: "cs_live_1234567890abcdef",
    created: Date.UTC(2026, 10, 28, 12, 0, 0),
    status: "shipped",
    customer_name: '=HYPERLINK("https://evil.test","Click")',
    customer_email: "buyer@example.com",
    items: [
      { name: "Lavender Soak", variant: "8 oz", quantity: 2 },
      { name: "Beard Salve, Cedar", variant: "", quantity: 1 }
    ],
    amount_total: 4250,
    currency: "usd",
    tracking_url: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123"
  },
  {
    session_id: "cs_live_9876543210fedcba",
    created: 1764288000, // epoch seconds
    status: "processing",
    email: "+evil@example.com",
    line_items_json: JSON.stringify([{ name: "Ritual Mist", quantity: 1 }]),
    amount_total: 1800,
    tracking_url: "javascript:alert(1)"
  }
]);

const csvLines = csvOutput.split("\r\n");
eq(
  csvLines[0],
  "Date,Order ID,Status,Customer,Items,Total USD,Tracking URL",
  "ordersToCsv emits exact RFC 4180 header row"
);
eq(csvLines.length, 3, "ordersToCsv emits header plus one row per order separated by CRLF");
assert(
  csvLines[1].includes("2026-11-28,cs_live_1234567890abcdef,Shipped,"),
  "ordersToCsv formats ISO date, order ID, and status label"
);
assert(
  csvLines[1].includes('"\'=HYPERLINK(""https://evil.test"",""Click"") <buyer@example.com>"'),
  "ordersToCsv neutralizes formula injection in customer field and quotes commas/quotes"
);
assert(
  csvLines[1].includes('"2x Lavender Soak (8 oz); 1x Beard Salve, Cedar"'),
  "ordersToCsv formats items list and quotes commas"
);
assert(
  csvLines[1].includes(",42.50,https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123"),
  "ordersToCsv formats USD total and keeps safe https tracking URL"
);
assert(
  csvLines[2].includes(",'+evil@example.com,"),
  "ordersToCsv neutralizes leading + in customer email"
);
assert(!csvLines[2].includes("javascript:"), "ordersToCsv strips unsafe javascript: tracking URLs");

/* ============================================================================
   2. Packing Slip HTML & Order Helpers
   ============================================================================ */
console.log("--- 2. Packing Slip Rendering & Status Filters ---");

const shipSlip = fulfillment.buildPackingSlipHtml({
  session_id: "cs_live_pack0001",
  created: Date.UTC(2026, 10, 28),
  customer_name: "Jamie <script>alert(1)</script>",
  customer_email: "jamie@example.com",
  shipping_address: {
    line1: "123 Main St",
    city: "Landrum",
    state: "SC",
    postal_code: "29356"
  },
  items: [
    { name: "Frankincense Salve", variant: "2 oz", quantity: 2 },
    { name: "Unisex Tee", variant: "XL", quantity: 1 }
  ],
  gift_note: "Happy birthday! <b>Enjoy</b>"
});

assert(
  shipSlip.includes("Y&#039;allternative Living &middot; Landrum, SC"),
  "packing slip includes brand header"
);
assert(
  shipSlip.includes("Ship to Customer") && shipSlip.includes("123 Main St"),
  "packing slip shows Ship to Customer badge and shipping address"
);
assert(
  shipSlip.includes("<th>Item</th><th>Variant</th><th>Qty</th>") &&
    shipSlip.includes("<td>Frankincense Salve</td><td>2 oz</td><td>2</td>"),
  "packing slip renders itemized Item/Variant/Qty table"
);
assert(
  shipSlip.includes("slip-gift-note") &&
    shipSlip.includes("Happy birthday! &lt;b&gt;Enjoy&lt;/b&gt;"),
  "packing slip renders escaped Gift Note box when gift_note is present"
);
assert(
  !shipSlip.includes("<script>") && shipSlip.includes("&lt;script&gt;alert(1)&lt;/script&gt;"),
  "packing slip escapes HTML in customer strings"
);
assert(
  shipSlip.includes("slip-footer") && shipSlip.includes("Thank y&#039;all"),
  "packing slip renders thank-you footer"
);

const pickupSlip = fulfillment.buildPackingSlipHtml({
  session_id: "cs_live_pick0002",
  created: Date.UTC(2026, 10, 28),
  pickup_market: "Landrum Farmers Market",
  items: [{ name: "Bath Soak", quantity: 1 }],
  gift_note: ""
});
assert(
  pickupSlip.includes("Local Pickup &middot; Landrum Farmers Market") ||
    pickupSlip.includes("Local Pickup · Landrum Farmers Market"),
  "packing slip displays Local Pickup badge with market name"
);
assert(
  !pickupSlip.includes("slip-gift-note"),
  "packing slip omits Gift Note box when gift_note is empty"
);

assert(
  fulfillment.matchesStatusFilter("delivered", "shipped") &&
    fulfillment.matchesStatusFilter("fulfilled", "shipped") &&
    fulfillment.matchesStatusFilter("processing", "processing") &&
    fulfillment.matchesStatusFilter("refunded", "refunded") &&
    fulfillment.matchesStatusFilter("disputed", "disputed") &&
    !fulfillment.matchesStatusFilter("shipped", "refunded"),
  "matchesStatusFilter groups shipped/delivered/fulfilled and filters cleanly"
);

/* ============================================================================
   3. admin/config.yml Schema Additions
   ============================================================================ */
console.log("--- 3. admin/config.yml Schema Additions ---");

const configRaw = fs.readFileSync(path.join(ROOT, "admin/config.yml"), "utf8");
const config = yaml.load(configRaw);
assert(config && typeof config === "object", "admin/config.yml parses as valid YAML");

const contentSingleton = (config.singletons || []).find((s) => s && s.name === "content");
const siteField =
  contentSingleton && (contentSingleton.fields || []).find((f) => f && f.name === "site");
const siteFields = (siteField && siteField.fields) || [];

const stripeKeyField = siteFields.find((f) => f && f.name === "stripePublishableKey");
assert(
  Boolean(stripeKeyField) &&
    stripeKeyField.widget === "string" &&
    stripeKeyField.required === false &&
    stripeKeyField.default === "" &&
    typeof stripeKeyField.label === "string" &&
    stripeKeyField.label.includes("Stripe publishable key") &&
    typeof stripeKeyField.hint === "string" &&
    stripeKeyField.hint.includes("pk_live_"),
  "admin/config.yml defines site.stripePublishableKey string widget with default and hint"
);

const turnstileField = siteFields.find((f) => f && f.name === "turnstileSiteKey");
assert(
  Boolean(turnstileField) &&
    turnstileField.widget === "string" &&
    /* Blank is not "off": with the Worker's secret set, a form with no token
       is refused, so clearing this box would switch every form off. */
    turnstileField.required === true &&
    turnstileField.default === "" &&
    typeof turnstileField.label === "string" &&
    turnstileField.label.includes("Turnstile") &&
    typeof turnstileField.hint === "string" &&
    turnstileField.hint.length > 10,
  "admin/config.yml defines site.turnstileSiteKey string widget with default and hint"
);

const automationsField = siteFields.find((f) => f && f.name === "automations");
const automationsSubfields = (automationsField && automationsField.fields) || [];
const hiddenAutoNames = automationsSubfields
  .filter((f) => f && f.widget === "hidden")
  .map((f) => f.name);
const visibleAutoNames = automationsSubfields
  .filter((f) => f && f.widget === "text")
  .map((f) => f.name);
assert(
  Boolean(automationsField) &&
    automationsField.widget === "object" &&
    automationsField.collapsed === true &&
    automationsField.label === "Automated Email Messages",
  "admin/config.yml exposes collapsed Automated Email Messages object under Site Settings"
);
assert(
  hiddenAutoNames.includes("lowStockThreshold") &&
    hiddenAutoNames.includes("orderDigestHour") &&
    hiddenAutoNames.includes("marketReminderHour"),
  "site.automations preserves hidden numeric threshold/hour fields on save"
);
[
  "orderConfirmationIntro",
  "shipNoticeIntro",
  "usageGuideIntro",
  "reviewRequestIntro",
  "restockEmailIntro",
  "marketReminderIntro",
  "sizeConfirmationIntro",
  "recoveryEmailIntro",
  "birthdayEmailIntro",
  "giftCardRecipientNote",
  "orderLinkIntro"
].forEach((fieldName) => {
  assert(
    visibleAutoNames.includes(fieldName),
    `site.automations exposes editable text field '${fieldName}'`
  );
});

const productsCollection = (config.collections || []).find((c) => c && c.name === "products");
const productFields = (productsCollection && productsCollection.fields) || [];
const sizeChartField = productFields.find((f) => f && f.name === "sizeChart");
const sizeChartSubfields = (sizeChartField && sizeChartField.fields) || [];
const fitNoteField = sizeChartSubfields.find((f) => f && f.name === "fitNote");
const rowsField = sizeChartSubfields.find((f) => f && f.name === "rows");
const rowSubfields = (rowsField && rowsField.fields) || [];
const rowFieldNames = rowSubfields.map((f) => f && f.name);

assert(
  Boolean(sizeChartField) &&
    sizeChartField.widget === "object" &&
    sizeChartField.required === false &&
    sizeChartField.collapsed === true &&
    sizeChartField.label === "Size Chart (Apparel, optional)",
  "admin/config.yml defines collapsed optional products.sizeChart object"
);
assert(
  Boolean(fitNoteField) && fitNoteField.widget === "string" && fitNoteField.required === false,
  "sizeChart defines optional fitNote string field"
);
assert(
  Boolean(rowsField) &&
    rowsField.widget === "list" &&
    rowFieldNames.includes("size") &&
    rowFieldNames.includes("chest") &&
    rowFieldNames.includes("length") &&
    rowFieldNames.includes("notes"),
  "sizeChart.rows defines list of objects with size, chest, length, notes"
);

/* ============================================================================
   4. admin/index.html & admin/admin.css Structure, A11y & CSP Compliance
   ============================================================================ */
console.log("--- 4. admin/index.html & admin/admin.css Checks ---");

const adminHtml = fs.readFileSync(path.join(ROOT, "admin/index.html"), "utf8");
const adminCss = fs.readFileSync(path.join(ROOT, "admin/admin.css"), "utf8");

assert(
  /role="tablist"/.test(adminHtml) &&
    /data-tab="unfulfilled"/.test(adminHtml) &&
    /data-tab="all"/.test(adminHtml) &&
    /data-tab="inventory"/.test(adminHtml) &&
    /role="tabpanel"/.test(adminHtml),
  "admin/index.html declares accessible tablist with To Ship, All Orders, and Live Inventory tabs"
);
assert(
  /id="fulfillment-status-chips"/.test(adminHtml) &&
    /data-status-filter="all"/.test(adminHtml) &&
    /data-status-filter="processing"/.test(adminHtml) &&
    /data-status-filter="shipped"/.test(adminHtml) &&
    /data-status-filter="refunded"/.test(adminHtml) &&
    /data-status-filter="disputed"/.test(adminHtml) &&
    /id="fulfillment-export-csv"/.test(adminHtml) &&
    /id="inventory-filter-chips"/.test(adminHtml) &&
    /id="inventory-sort-low"/.test(adminHtml) &&
    /id="inventory-print-prep"/.test(adminHtml) &&
    /id="fulfillment-copy-markets"/.test(adminHtml) &&
    /https:\/\/dashboard\.stripe\.com\/coupons/.test(adminHtml),
  "admin/index.html includes status chips, inventory prep controls, market post copy, and Stripe Coupons shortcut"
);
assert(
  /id="packing-slip-sheet"/.test(adminHtml) &&
    adminCss.includes("#packing-slip-sheet") &&
    adminCss.includes("@media print"),
  "admin/index.html and admin/admin.css include #packing-slip-sheet and @media print rules"
);
assert(
  /src="https:\/\/unpkg\.com\/@sveltia\/cms@5\.1\.0\/dist\/sveltia-cms\.js"/.test(adminHtml) &&
    /integrity="sha384-ABYSjwcPwqnkTLOW7g8zM9\+\+akr2UKjRPbp07\+Mv3\+iEBgWu\+PDdbyfCPr9QPdRx"/.test(
      adminHtml
    ) &&
    /crossorigin="anonymous"/.test(adminHtml),
  "admin/index.html preserves Sveltia CMS script tag with pinned version and SRI integrity"
);
assert(
  /<script\s+src="preview-templates\.js"\s+defer><\/script>/.test(adminHtml) &&
    /<script\s+src="cms-labels\.js"\s+defer><\/script>/.test(adminHtml) &&
    /<script\s+src="fulfillment\.js"\s+defer><\/script>/.test(adminHtml),
  "admin/index.html preserves preview-templates.js, cms-labels.js, and fulfillment.js"
);
const inlineScripts = adminHtml.match(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi) || [];
assert(inlineScripts.length === 0, "admin/index.html contains zero inline <script> tags");
assert(
  !/<[^>]*\son[a-z]+\s*=/i.test(adminHtml),
  "admin/index.html contains zero inline on* event handlers"
);

/* ============================================================================
   4b. Live Inventory Waitlist, Steppers, Market Prep Sheet & Social Post Copy
   ============================================================================ */
console.log("--- 4b. Live Inventory Prep, Steppers & Market Post Red-Team Checks ---");

{
  const canonical = fulfillment.extractInventoryPayload({
    inventory: [{ productId: "sleep-salve", name: "Sleep Salve", available: 0, restockWaiting: 3 }],
    restockSummary: [{ productId: "sleep-salve", name: "Sleep Salve", waiting: 3, tracked: true }]
  });
  assert(
    canonical.items.length === 1 && canonical.restockSummary.length === 1,
    "extractInventoryPayload reads canonical { inventory, restockSummary } payload"
  );
  const legacy = fulfillment.extractInventoryPayload({
    items: [{ productId: "beard-salve", available: 4 }]
  });
  assert(legacy.items.length === 1, "extractInventoryPayload preserves legacy { items } fallback");

  assert(
    fulfillment.matchesInventoryFilter({ available: 0, restockWaiting: 2 }, "out") &&
      fulfillment.matchesInventoryFilter({ available: 0, restockWaiting: 2 }, "low") &&
      fulfillment.matchesInventoryFilter({ available: 0, restockWaiting: 2 }, "waitlist") &&
      !fulfillment.matchesInventoryFilter({ available: 12, restockWaiting: 0 }, "low") &&
      !fulfillment.matchesInventoryFilter({ available: 12, restockWaiting: 0 }, "waitlist"),
    "matchesInventoryFilter classifies all, low, out, and waitlist items accurately"
  );

  const unsorted = [
    { productId: "z-item", name: "Z Item", available: 10, restockWaiting: 0 },
    { productId: "a-item", name: "A Item", available: 0, restockWaiting: 1 },
    { productId: "b-item", name: "B Item", available: 0, restockWaiting: 5 }
  ];
  const lowFirst = fulfillment.sortInventoryItems(unsorted, true);
  assert(
    lowFirst[0].productId === "b-item" &&
      lowFirst[1].productId === "a-item" &&
      lowFirst[2].productId === "z-item" &&
      unsorted[0].productId === "z-item",
    "sortInventoryItems sorts lowest available first, tie-breaks by highest waitlist, without mutating input"
  );

  assert(
    fulfillment.clampStockDelta(9998, 10) === 10000 &&
      fulfillment.clampStockDelta(-5, 5) === 5 &&
      fulfillment.clampStockDelta("bad", 10) === 10 &&
      fulfillment.clampStockDelta(2, -10) === 0,
    "clampStockDelta clamps to [0, 10000] and defends against negative/NaN inputs"
  );

  const prepHtml = fulfillment.buildMarketPrepSheetHtml(
    [
      {
        productId: "xss-item",
        name: 'Salve <img src=x onerror="alert(1)">',
        available: 0,
        restockWaiting: 4
      },
      { productId: "ok-item", name: "Hand Scrub", available: 12, restockWaiting: 0 }
    ],
    { dateLabel: "12/01/2026" }
  );
  assert(
    !prepHtml.includes("<img") &&
      prepHtml.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;") &&
      prepHtml.includes("4 waiting") &&
      prepHtml.includes("SOLD OUT") &&
      prepHtml.indexOf("Salve") < prepHtml.indexOf("Hand Scrub"),
    "buildMarketPrepSheetHtml escapes HTML payloads, includes waitlist badges, and sorts lowest stock first"
  );

  const post = fulfillment.buildMarketSocialPost(
    {
      upcoming: [
        {
          id: "past-1",
          date: "2026-11-01",
          name: "Old Market",
          location: "Landrum, SC"
        },
        {
          id: "dec-5",
          date: "2026-12-05",
          endDate: "2026-12-06",
          dateLabel: "December 5–6, 2026 · 10am–4pm",
          name: "Uncommon Holiday Market\r\nInjected",
          venue: "Haywood Park Hotel",
          address: "46 Haywood St",
          location: "Asheville, NC",
          emoji: "🎄"
        }
      ],
      workshops: [
        {
          id: "dec-11",
          date: "2026-12-11",
          dateLabel: "December 11, 2026 · 6:30pm",
          name: "Yuletide Gathering",
          venue: "Half Rooted",
          location: "Greenville, SC",
          ticketUrl: "https://checkout.square.site/merchant/123"
        },
        {
          id: "bad-url",
          date: "2026-12-20",
          name: "Bad Link Test",
          ticketUrl: "javascript:alert(1)"
        }
      ]
    },
    "2026-12-01"
  );
  assert(
    post.count === 3 &&
      !post.text.includes("Old Market") &&
      !post.text.includes("javascript:") &&
      !post.text.includes("\r") &&
      post.text.includes("https://checkout.square.site/merchant/123") &&
      post.text.includes("Uncommon Holiday Market Injected") &&
      post.text.includes("https://yallternativeliving.com/events.html"),
    "buildMarketSocialPost excludes past events, strips javascript: links and CR/LF, and formats valid ticket links"
  );

  // Red-team RT-4: easternTodayIso uses America/New_York (so 2026-12-20T01:00Z = 8pm ET on Dec 19)
  assert(
    fulfillment.easternTodayIso(Date.parse("2026-12-20T01:00:00Z")) === "2026-12-19",
    "easternTodayIso keeps Landrum SC same-day market date in America/New_York after UTC midnight"
  );

  // Red-team RT-2 & RT-3: Print Market Prep cleans up via printSheetHtml and steppers roll back on failed POST
  const fulfillmentSrc = fs.readFileSync(path.join(ROOT, "admin/fulfillment.js"), "utf8");
  assert(
    fulfillmentSrc.includes("printSheetHtml(buildMarketPrepSheetHtml(") &&
      fulfillmentSrc.includes('typeof rollbackValue === "string" && input'),
    "admin/fulfillment.js cleans up Market Prep print sheet via printSheetHtml and rolls back failed steppers"
  );
}

/* ============================================================================
   5. Customer Self-Service on /orders.html (assets/js/orders.js)
   ============================================================================ */
console.log("--- 5. assets/js/orders.js Print Receipt & Need Help ---");

function createMockNode(tag) {
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const node = {
    tagName: String(tag || "div").toUpperCase(),
    className: "",
    type: "",
    textContent: "",
    hidden: false,
    children,
    get firstChild() {
      return children[0] || null;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    appendChild(child) {
      children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx !== -1) children.splice(idx, 1);
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() {
      const fns = listeners.get("click") || [];
      fns.forEach((fn) => fn({ type: "click", preventDefault() {} }));
    }
  };
  return node;
}

function findAll(root, predicate) {
  const out = [];
  (function walk(node) {
    if (!node) return;
    if (predicate(node)) out.push(node);
    (node.children || []).forEach(walk);
  })(root);
  return out;
}

const windowListeners = new Map();
let printCallCount = 0;
let activePrintAttrDuringPrint = null;
let capturedCard = null;

const mockDocument = {
  readyState: "complete",
  createElement: (tag) => createMockNode(tag),
  createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
  getElementById: () => null,
  querySelectorAll: () =>
    capturedCard && capturedCard.hasAttribute("data-print-active") ? [capturedCard] : [],
  addEventListener: () => {}
};

const mockWindow = {
  document: mockDocument,
  location: {
    href: "https://yallternativeliving.com/orders.html",
    pathname: "/orders.html",
    search: ""
  },
  history: { replaceState: () => {} },
  addEventListener(type, fn) {
    if (!windowListeners.has(type)) windowListeners.set(type, []);
    windowListeners.get(type).push(fn);
  },
  removeEventListener(type, fn) {
    const list = windowListeners.get(type) || [];
    const idx = list.indexOf(fn);
    if (idx !== -1) list.splice(idx, 1);
  },
  dispatchWindowEvent(type) {
    const list = (windowListeners.get(type) || []).slice();
    list.forEach((fn) => fn({ type }));
  },
  print() {
    printCallCount++;
    activePrintAttrDuringPrint = capturedCard
      ? capturedCard.getAttribute("data-print-active")
      : null;
  }
};

const sandbox = {
  window: mockWindow,
  document: mockDocument,
  URL,
  URLSearchParams,
  Intl,
  setTimeout,
  clearTimeout
};
const ordersSource = fs.readFileSync(path.join(ROOT, "assets/js/orders.js"), "utf8");
vm.runInNewContext(ordersSource, sandbox, { filename: "assets/js/orders.js" });

const ordersApi = mockWindow.YL_ORDERS_PAGE;
assert(ordersApi && typeof ordersApi.renderOrder === "function", "orders.js exposes renderOrder");

const sampleCard = ordersApi.renderOrder({
  sessionId: "cs_live_abcdefgh12345678",
  placedAt: 1757400000,
  amountTotalCents: 4200,
  currency: "usd",
  status: "shipped",
  trackingUrl: "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400",
  items: [{ name: "Lavender Soak", quantity: 1, unitCents: 1600, reorderable: true }]
});
capturedCard = sampleCard;

const printBtns = findAll(
  sampleCard,
  (n) => n.tagName === "BUTTON" && n.className.includes("orders-print-btn")
);
eq(printBtns.length, 1, "renderOrder renders one Print Receipt button");
eq(printBtns[0].textContent, "Print Receipt", "Print Receipt button has expected label");
assert(
  (printBtns[0].getAttribute("aria-label") || "").includes("12345678"),
  "Print Receipt button aria-label names the short order ref"
);

printBtns[0].click();
eq(printCallCount, 1, "clicking Print Receipt invokes window.print()");
eq(
  activePrintAttrDuringPrint,
  "true",
  "order card carries data-print-active='true' while window.print() runs"
);
eq(
  sampleCard.getAttribute("data-print-active"),
  "true",
  "data-print-active remains set until afterprint fires"
);
mockWindow.dispatchWindowEvent("afterprint");
eq(
  sampleCard.getAttribute("data-print-active"),
  null,
  "afterprint cleans up data-print-active attribute"
);

const helpLinks = findAll(
  sampleCard,
  (n) => n.tagName === "A" && n.className.includes("orders-help-link")
);
eq(helpLinks.length, 1, "renderOrder renders one Need help? link");
eq(helpLinks[0].textContent, "Need help?", "Need help? link has expected label");
eq(
  helpLinks[0].getAttribute("href"),
  "/contact.html?order=12345678",
  "Need help? link points to /contact.html?order=<shortOrderRef>"
);
assert(
  (helpLinks[0].getAttribute("aria-label") || "").includes("12345678"),
  "Need help? link aria-label names the order"
);
assert(
  !helpLinks[0].className.split(/\s+/).includes("btn") &&
    !helpLinks[0].className.split(/\s+/).includes("orders-status-link"),
  "Need help? link does not collide with .btn or .orders-status-link selectors"
);

const specialRefCard = ordersApi.renderOrder({
  sessionId: "cs_test_a&b=c d",
  placedAt: 1757400000,
  status: "processing",
  items: []
});
const specialHelp = findAll(
  specialRefCard,
  (n) => n.tagName === "A" && n.className.includes("orders-help-link")
)[0];
eq(
  specialHelp.getAttribute("href"),
  "/contact.html?order=TESTABCD",
  "Need help? link carries only letters and digits from a hostile session id"
);

const noSessionCard = ordersApi.renderOrder({
  placedAt: 1757400000,
  status: "processing",
  items: []
});
const noSessionHelp = findAll(
  noSessionCard,
  (n) => n.tagName === "A" && n.className.includes("orders-help-link")
)[0];
eq(
  noSessionHelp.getAttribute("href"),
  "/contact.html",
  "Need help? link falls back to /contact.html when sessionId is missing"
);

console.log(`\nadmin-ops.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
