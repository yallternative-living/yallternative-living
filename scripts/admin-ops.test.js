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
const { resolveSveltiaPins } = require("./lib/sveltia-pins");

const ROOT = path.resolve(__dirname, "..");
const sveltiaPins = resolveSveltiaPins(ROOT);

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
  !pickupSlip.includes("slip-order-note"),
  "packing slip omits Order Note box when order_note is absent"
);

const orderNoteOnlySlip = fulfillment.buildPackingSlipHtml({
  session_id: "cs_live_note0003",
  created: Date.UTC(2026, 10, 28),
  items: [{ name: "Frankincense Salve", variant: "2 oz", quantity: 1 }],
  order_note: "Leave behind porch planter <img src=x onerror=alert(1)>"
});
assert(
  orderNoteOnlySlip.includes("slip-order-note") &&
    orderNoteOnlySlip.includes("<h2>Order Note</h2>") &&
    orderNoteOnlySlip.includes("Leave behind porch planter &lt;img src=x onerror=alert(1)&gt;"),
  "packing slip renders escaped Order Note box when order_note is present"
);
assert(
  !orderNoteOnlySlip.includes("slip-gift-note") &&
    !orderNoteOnlySlip.includes("<h2>Gift Note</h2>"),
  "packing slip does not render Gift Note box for order_note alone"
);

const bothNotesSlip = fulfillment.buildPackingSlipHtml({
  session_id: "cs_live_both0004",
  created: Date.UTC(2026, 10, 28),
  items: [{ name: "Frankincense Salve", variant: "2 oz", quantity: 1 }],
  gift_note: "Happy birthday!",
  order_note: "Gate code #44"
});
assert(
  bothNotesSlip.includes("slip-gift-note") &&
    bothNotesSlip.includes("<h2>Gift Note</h2>") &&
    bothNotesSlip.includes("Happy birthday!") &&
    bothNotesSlip.includes("slip-order-note") &&
    bothNotesSlip.includes("<h2>Order Note</h2>") &&
    bothNotesSlip.includes("Gate code #44"),
  "packing slip renders Gift Note and Order Note distinctly when both are present"
);

eq(
  fulfillment.safeHttpUrl("https://tools.usps.com/go/TrackConfirmAction?tLabels=9400"),
  "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400",
  "admin safeHttpUrl preserves valid absolute https URL via shared helper"
);
eq(
  fulfillment.safeHttpUrl("/track/123"),
  "",
  "admin safeHttpUrl rejects relative paths (requires absolute http/https)"
);
eq(
  fulfillment.safeHttpUrl("javascript:alert(1)"),
  "",
  "admin safeHttpUrl rejects javascript: URLs"
);
eq(
  fulfillment.formatOrderAmount("not-a-number", "usd"),
  "$?",
  "admin formatOrderAmount preserves $? fallback for non-finite amounts"
);
eq(
  fulfillment.formatOrderAmount(4250, "usd"),
  "$42.50",
  "admin formatOrderAmount delegates finite amounts to shared helper"
);
eq(
  fulfillment.shortOrderRef("cs_live_1234567890abcdef"),
  "90ABCDEF",
  "admin shortOrderRef delegates to shared YL_ORDER_FULFILLMENT helper"
);

assert(
  fulfillment.matchesStatusFilter("delivered", "shipped") &&
    fulfillment.matchesStatusFilter("fulfilled", "shipped") &&
    fulfillment.matchesStatusFilter("processing", "processing") &&
    fulfillment.matchesStatusFilter("ready_for_pickup", "processing") &&
    fulfillment.matchesStatusFilter("ready_for_pickup", "all") &&
    !fulfillment.matchesStatusFilter("ready_for_pickup", "shipped") &&
    fulfillment.matchesStatusFilter("refunded", "refunded") &&
    fulfillment.matchesStatusFilter("disputed", "disputed") &&
    !fulfillment.matchesStatusFilter("shipped", "refunded"),
  "matchesStatusFilter groups shipped/delivered/fulfilled, includes ready_for_pickup under processing, and filters cleanly"
);

eq(
  fulfillment.statusDisplayLabel("ready_for_pickup"),
  "Ready for Pickup",
  "statusDisplayLabel maps ready_for_pickup to Ready for Pickup"
);
eq(
  fulfillment.statusTone("ready_for_pickup"),
  "ready",
  "statusTone maps ready_for_pickup to distinct ready tone"
);
eq(
  fulfillment.holdRequestLabel({ request_type: "reschedule_pickup" }),
  "Pickup reschedule requested",
  "holdRequestLabel maps reschedule_pickup to Pickup reschedule requested"
);
eq(
  fulfillment.holdRequestLabel({ request_type: "convert_to_shipping" }),
  "Switch to shipping requested",
  "holdRequestLabel maps convert_to_shipping to Switch to shipping requested"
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
    stripeKeyField.widget === "hidden" &&
    stripeKeyField.required === undefined &&
    stripeKeyField.default === "",
  "admin/config.yml hides site.stripePublishableKey so Sveltia preserves saved values without exposing secret-key risk"
);

const turnstileField = siteFields.find((f) => f && f.name === "turnstileSiteKey");
assert(
  Boolean(turnstileField) &&
    turnstileField.widget === "hidden" &&
    turnstileField.required === undefined &&
    turnstileField.default === "",
  "admin/config.yml hides site.turnstileSiteKey so Sveltia preserves saved values without exposing developer keys"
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
  "replenishmentEmailIntro",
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
  adminHtml.includes(`src="${sveltiaPins.scriptUrl}"`) &&
    adminHtml.includes(`integrity="${sveltiaPins.integrity}"`) &&
    /crossorigin="anonymous"/.test(adminHtml),
  "admin/index.html preserves Sveltia CMS script tag with pinned version and SRI integrity"
);
assert(
  /<script\s+src="preview-templates\.js"\s+defer><\/script>/.test(adminHtml) &&
    /<script\s+src="admin-session\.js"\s+defer><\/script>/.test(adminHtml) &&
    /<script\s+src="cms-labels\.js"\s+defer><\/script>/.test(adminHtml) &&
    /<script\s+src="fulfillment\.js"\s+defer><\/script>/.test(adminHtml),
  "admin/index.html preserves preview-templates.js, admin-session.js, cms-labels.js, and fulfillment.js"
);
assert(
  adminHtml.indexOf('<script src="admin-session.js" defer></script>') <
    adminHtml.indexOf('<script src="cms-labels.js" defer></script>') &&
    adminHtml.indexOf('<script src="admin-session.js" defer></script>') <
      adminHtml.indexOf('<script src="fulfillment.js" defer></script>'),
  "admin/index.html loads admin-session.js before cms-labels.js and fulfillment.js"
);
const inlineScripts = adminHtml.match(/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/gi) || [];
assert(inlineScripts.length === 0, "admin/index.html contains zero inline <script> tags");
assert(
  !/<[^>]*\son[a-z]+\s*=/i.test(adminHtml),
  "admin/index.html contains zero inline on* event handlers"
);

// Sveltia UI CSS token parity guard (@sveltia/cms@5.26.2 / @sveltia/ui@0.113.1)
{
  const sveltiaBundlePath = path.join(ROOT, "node_modules/@sveltia/cms/dist/sveltia-cms.js");
  const sveltiaBundle = fs.readFileSync(sveltiaBundlePath, "utf8");
  const adminCssNoComments = adminCss.replace(/\/\*[\s\S]*?\*\//g, "");
  const suiTokens = [...new Set(adminCssNoComments.match(/--sui-[a-z0-9-]+/g) || [])].sort();
  assert(
    suiTokens.length >= 10,
    `admin/admin.css references at least 10 --sui-* tokens (found ${suiTokens.length})`
  );
  const missingSuiTokens = suiTokens.filter((tok) => !sveltiaBundle.includes(tok + ":"));
  assert(
    missingSuiTokens.length === 0,
    `all --sui-* tokens in admin/admin.css are defined in @sveltia/cms@${sveltiaPins.version} (missing: ${missingSuiTokens.join(", ") || "none"})`
  );

  const signInWithMatch = adminCssNoComments.match(
    /button\[data-label\*="Sign In with"\]\s*\{([^}]*)\}/
  );
  const signInWithBlock = signInWithMatch ? signInWithMatch[1] : "";
  assert(
    signInWithBlock.includes("--sui-button-primary-color") &&
      !signInWithBlock.includes("--sui-button-primary-foreground-color") &&
      !signInWithBlock.includes("--sui-primary-accent-color-inverted"),
    'admin/admin.css button[data-label*="Sign In with"] references --sui-button-primary-color without removed Sveltia tokens'
  );

  const signInWithHoverMatch = adminCssNoComments.match(
    /button\[data-label\*="Sign In with"\]:hover,\s*button\[data-label\*="Sign In with"\]:focus-visible\s*\{([^}]*)\}/
  );
  const signInWithHoverBlock = signInWithHoverMatch ? signInWithHoverMatch[1] : "";
  assert(
    signInWithHoverBlock.includes("--sui-button-primary-color-hover") &&
      !signInWithHoverBlock.includes("--sui-button-primary-foreground-color-focus") &&
      !signInWithHoverBlock.includes("--sui-button-primary-background-color-focus") &&
      !signInWithHoverBlock.includes("--sui-primary-accent-color-inverted") &&
      !signInWithHoverBlock.includes("--sui-primary-accent-color-light"),
    'admin/admin.css button[data-label*="Sign In with"]:hover/:focus-visible uses Sveltia 5.26.2 hover tokens'
  );

  const accessTokenMatch = adminCssNoComments.match(
    /button\[data-label="Sign In Using Access Token"\]\s*\{([^}]*)\}/
  );
  const accessTokenBlock = accessTokenMatch ? accessTokenMatch[1] : "";
  assert(
    accessTokenBlock.includes("--sui-color-text-secondary") &&
      !accessTokenBlock.includes("#6b7280"),
    'admin/admin.css button[data-label="Sign In Using Access Token"] references --sui-color-text-secondary without #6b7280 fallback'
  );
}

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

  // Mobile non-blocking print regression: printSheetHtml must use event-driven cleanup, never a fixed timeout
  const printFnStart = fulfillmentSrc.indexOf("function printSheetHtml(");
  const printFnEnd = fulfillmentSrc.indexOf("function printPackingSlip(", printFnStart);
  const printSheetHtmlSrc =
    printFnStart !== -1 && printFnEnd > printFnStart
      ? fulfillmentSrc.slice(printFnStart, printFnEnd)
      : "";
  assert(
    printSheetHtmlSrc.length > 0 &&
      !printSheetHtmlSrc.includes("setTimeout(") &&
      printSheetHtmlSrc.includes('"afterprint"') &&
      printSheetHtmlSrc.includes('"pagehide"') &&
      printSheetHtmlSrc.includes('matchMedia("print")') &&
      printSheetHtmlSrc.includes(
        'printMediaQuery.addEventListener("change", onPrintMediaChange)'
      ) &&
      printSheetHtmlSrc.includes(
        'printMediaQuery.removeEventListener("change", onPrintMediaChange)'
      ) &&
      !printSheetHtmlSrc.includes("addListener") &&
      !printSheetHtmlSrc.includes("removeListener") &&
      !printSheetHtmlSrc.includes("usesLegacyMediaListener"),
    "printSheetHtml uses event-driven cleanup (afterprint, pagehide, matchMedia addEventListener/removeEventListener) with no fixed setTimeout or legacy MediaQueryList fallbacks"
  );

  const wipeFnStart = fulfillmentSrc.indexOf("function wipeWorkspacePii(");
  const wipeFnEnd = fulfillmentSrc.indexOf("function handleSessionReset(", wipeFnStart);
  const wipeWorkspacePiiSrc =
    wipeFnStart !== -1 && wipeFnEnd > wipeFnStart
      ? fulfillmentSrc.slice(wipeFnStart, wipeFnEnd)
      : "";
  assert(
    wipeWorkspacePiiSrc.length > 0 && wipeWorkspacePiiSrc.includes("activePrintCleanup()"),
    "wipeWorkspacePii tears down active print listeners on sign-out/session reset"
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

/* ============================================================================
   6. Unified Stale Session Recovery (admin-session.js, fulfillment.js, cms-labels.js)
   ============================================================================ */
console.log("--- 6. Unified Stale Session Recovery (401 / 403 / Signed-Out / Inline / Sync) ---");

const adminSession = require("../admin/admin-session.js");

// 6a. Direct unit tests for admin/admin-session.js
{
  const mem = {};
  const fakeStorage = {
    getItem: (k) => (Object.hasOwn(mem, k) ? mem[k] : null),
    setItem: (k, v) => {
      mem[k] = String(v);
    },
    removeItem: (k) => {
      delete mem[k];
    }
  };
  const throwingStorage = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    removeItem: () => {
      throw new Error("SecurityError");
    }
  };

  eq(
    adminSession.readSveltiaToken(fakeStorage),
    null,
    "readSveltiaToken returns null when storage is empty"
  );
  mem["sveltia-cms.user"] = JSON.stringify({ login: "savanna", token: "  gho_tok_123  " });
  eq(
    adminSession.readSveltiaToken(fakeStorage),
    "gho_tok_123",
    "readSveltiaToken trims and returns the stored GitHub token"
  );
  eq(
    adminSession.readSveltiaToken(throwingStorage),
    null,
    "readSveltiaToken returns null safely when localStorage throws"
  );
  eq(
    adminSession.clearStaleSveltiaSession(throwingStorage),
    false,
    "clearStaleSveltiaSession returns false safely when localStorage throws"
  );
  eq(
    adminSession.clearStaleSveltiaSession(fakeStorage),
    true,
    "clearStaleSveltiaSession removes sveltia-cms.user cleanly"
  );
  eq(
    mem["sveltia-cms.user"],
    undefined,
    "sveltia-cms.user is absent after clearStaleSveltiaSession"
  );

  // resetSessionAndReload executes beforeReload -> clear -> reload in order
  const order = [];
  mem["sveltia-cms.user"] = JSON.stringify({ token: "gho_stale" });
  const fakeWin = {
    location: {
      assign: (url) => order.push("assign:" + url)
    }
  };
  adminSession.resetSessionAndReload({
    storage: {
      removeItem: (k) => {
        order.push("remove:" + k);
        delete mem[k];
      }
    },
    window: fakeWin,
    beforeReload: () => order.push("beforeReload")
  });
  eq(
    order.join(","),
    "beforeReload,remove:sveltia-cms.user,assign:/admin/",
    "resetSessionAndReload runs beforeReload, clears sveltia-cms.user, then assigns /admin/"
  );

  // Even if beforeReload throws, clear and reload still run
  let assignedAfterThrow = null;
  mem["sveltia-cms.user"] = JSON.stringify({ token: "gho_stale2" });
  adminSession.resetSessionAndReload({
    storage: fakeStorage,
    window: {
      location: {
        assign: (u) => {
          assignedAfterThrow = u;
        }
      }
    },
    beforeReload: () => {
      throw new Error("cleanup boom");
    }
  });
  eq(
    mem["sveltia-cms.user"],
    undefined,
    "resetSessionAndReload still clears storage if beforeReload throws"
  );
  eq(
    assignedAfterThrow,
    "/admin/",
    "resetSessionAndReload still navigates to /admin/ if beforeReload throws"
  );

  // Custom event broadcast + unsubscribe
  const listeners = new Map();
  const fakeEventTarget = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      const list = (listeners.get(ev.type) || []).slice();
      list.forEach((fn) => fn(ev));
      return true;
    }
  };
  const received = [];
  const unsub = adminSession.onSessionExpired((ev) => received.push(ev.detail), fakeEventTarget);
  adminSession.notifySessionExpired(
    { source: "fulfillment", status: 401, token: "gho_old" },
    fakeEventTarget
  );
  eq(received.length, 1, "onSessionExpired receives broadcast event");
  eq(received[0].source, "fulfillment", "expired event preserves source");
  eq(received[0].status, 401, "expired event preserves status 401");
  unsub();
  adminSession.notifySessionExpired(
    { source: "fulfillment", status: 401, token: "gho_old" },
    fakeEventTarget
  );
  eq(received.length, 1, "unsubscribe stops further session-expired callbacks");

  // ignoreSource filtering + unsubscribe for wrapped listener
  const filteredReceived = [];
  const unsubFiltered = adminSession.onSessionExpired(
    (ev) => filteredReceived.push(ev.detail),
    fakeEventTarget,
    "cms-labels"
  );
  adminSession.notifySessionExpired(
    { source: "cms-labels", status: 401, token: "gho_self" },
    fakeEventTarget
  );
  eq(
    filteredReceived.length,
    0,
    "onSessionExpired skips events whose detail.source matches ignoreSource"
  );
  adminSession.notifySessionExpired(
    { source: "fulfillment", status: 401, token: "gho_other" },
    fakeEventTarget
  );
  eq(
    filteredReceived.length,
    1,
    "onSessionExpired delivers events from other sources when ignoreSource is set"
  );
  eq(
    filteredReceived[0].source,
    "fulfillment",
    "filtered listener receives event detail from non-ignored source"
  );
  unsubFiltered();
  adminSession.notifySessionExpired(
    { source: "fulfillment", status: 401, token: "gho_after_unsub" },
    fakeEventTarget
  );
  eq(filteredReceived.length, 1, "unsubscribe cleanly removes the wrapped ignoreSource listener");
}

// 6b. VM-based Orders & Fulfillment + Publish Now integration tests
function createFulfillmentHarness({ initialToken, fetchImpl, autoOpen = false }) {
  const storageMap = {};
  if (initialToken) {
    storageMap["sveltia-cms.user"] = JSON.stringify({ login: "savanna", token: initialToken });
  }
  let removeItemCalls = 0;
  let assignedUrls = [];
  let reloadCalls = 0;

  function makeEl(tag, id) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    let _innerHTML = "";
    let _textContent = "";
    const el = {
      tagName: String(tag || "div").toUpperCase(),
      id: id || "",
      className: "",
      type: "",
      value: "",
      hidden: false,
      disabled: false,
      style: {},
      children,
      dataset: {},
      classList: {
        contains(cls) {
          return String(el.className || "")
            .split(/\s+/)
            .filter(Boolean)
            .includes(cls);
        },
        add(cls) {
          const parts = String(el.className || "")
            .split(/\s+/)
            .filter(Boolean);
          if (!parts.includes(cls)) {
            parts.push(cls);
            el.className = parts.join(" ");
          }
        },
        remove(cls) {
          el.className = String(el.className || "")
            .split(/\s+/)
            .filter((p) => p && p !== cls)
            .join(" ");
        },
        toggle(cls, force) {
          const shouldAdd = force === undefined ? !this.contains(cls) : Boolean(force);
          if (shouldAdd) this.add(cls);
          else this.remove(cls);
          return shouldAdd;
        }
      },
      get innerHTML() {
        return _innerHTML;
      },
      set innerHTML(val) {
        _innerHTML = String(val || "");
        children.length = 0;
        const VOID_TAGS = new Set(["input", "br", "hr", "img", "meta", "link"]);
        const stack = [el];
        const tokenRe = /<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>|([^<]+)/g;
        let m;
        while ((m = tokenRe.exec(_innerHTML)) !== null) {
          const parent = stack[stack.length - 1];
          if (m[5] !== undefined) {
            const text = m[5].trim();
            if (text && parent) {
              parent._rawText = (parent._rawText ? parent._rawText + " " : "") + text;
            }
            continue;
          }
          const isClose = m[1] === "/";
          const tagName = m[2].toLowerCase();
          const attrStr = m[3] || "";
          const isSelfClose = m[4] === "/" || VOID_TAGS.has(tagName);
          if (isClose) {
            for (let i = stack.length - 1; i > 0; i--) {
              if (stack[i].tagName.toLowerCase() === tagName) {
                stack.length = i;
                break;
              }
            }
            continue;
          }
          const child = makeEl(tagName);
          const attrRe = /([\w-]+)(?:="([^"]*)")?/g;
          let am;
          while ((am = attrRe.exec(attrStr)) !== null) {
            const k = am[1];
            const v = am[2] !== undefined ? am[2] : "";
            if (k === "id") child.id = v;
            else if (k === "class") child.className = v;
            else if (k === "type") child.type = v;
            else if (k === "value") child.value = v;
            else if (k === "hidden") child.hidden = true;
            else if (k === "disabled") child.disabled = true;
            child.setAttribute(k, v);
          }
          child.parentNode = parent;
          parent.children.push(child);
          if (!isSelfClose) {
            stack.push(child);
          }
        }
      },
      get textContent() {
        if (children.length > 0 && !_textContent) {
          return children.map((c) => c.textContent).join(" ");
        }
        return _textContent || this._rawText || "";
      },
      set textContent(val) {
        _textContent = String(val || "");
        this._rawText = _textContent;
        children.length = 0;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === "id") this.id = String(v);
        if (k === "class") this.className = String(v);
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
        if (child && child._isFragment) {
          (child.children || []).forEach((c) => {
            c.parentNode = el;
            children.push(c);
          });
        } else if (child) {
          child.parentNode = el;
          children.push(child);
        }
        return child;
      },
      get firstChild() {
        return children.length ? children[0] : null;
      },
      insertBefore(child, ref) {
        if (!child) return child;
        child.parentNode = el;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx === -1) children.push(child);
        else children.splice(idx, 0, child);
        return child;
      },
      replaceChild(next, old) {
        const idx = children.indexOf(old);
        if (idx !== -1) {
          if (next) {
            next.parentNode = el;
            children.splice(idx, 1, next);
          } else {
            children.splice(idx, 1);
          }
          if (old) old.parentNode = null;
        }
        return old;
      },
      replaceWith(next) {
        if (this.parentNode && Array.isArray(this.parentNode.children)) {
          const idx = this.parentNode.children.indexOf(this);
          if (idx !== -1) {
            if (next) {
              next.parentNode = this.parentNode;
              this.parentNode.children.splice(idx, 1, next);
            } else {
              this.parentNode.children.splice(idx, 1);
            }
            this.parentNode = null;
          }
        }
      },
      remove() {
        if (this.parentNode && Array.isArray(this.parentNode.children)) {
          const idx = this.parentNode.children.indexOf(this);
          if (idx !== -1) this.parentNode.children.splice(idx, 1);
          this.parentNode = null;
        }
      },
      focus() {
        mockDoc.activeElement = this;
      },
      getClientRects() {
        return this.hidden ? [] : [{}];
      },
      contains(target) {
        if (target === el) return true;
        return children.some((c) => c.contains && c.contains(target));
      },
      closest(sel) {
        let cur = this;
        const cls = sel && sel.startsWith(".") ? sel.slice(1) : null;
        while (cur) {
          if (
            cls &&
            typeof cur.className === "string" &&
            cur.className.split(/\s+/).includes(cls)
          ) {
            return cur;
          }
          cur = cur.parentNode || null;
        }
        return null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        const list = (listeners.get(ev.type) || []).slice();
        list.forEach((fn) => fn(ev));
      },
      click() {
        this.dispatchEvent({
          type: "click",
          target: this,
          preventDefault() {},
          stopPropagation() {}
        });
      },
      submit() {
        this.dispatchEvent({
          type: "submit",
          target: this,
          preventDefault() {}
        });
      },
      querySelectorAll(sel) {
        const out = [];
        const matchNode = (node) => {
          if (!node || !node.getAttribute) return false;
          if (sel === "[data-fulfillment-close]")
            return node.hasAttribute("data-fulfillment-close");
          if (sel === "[data-fulfillment-reset-session]") {
            return node.hasAttribute("data-fulfillment-reset-session");
          }
          if (sel === '[role="tab"]') return node.getAttribute("role") === "tab";
          if (sel === "[data-status-filter]") return node.hasAttribute("data-status-filter");
          if (sel === "[data-inventory-filter]") return node.hasAttribute("data-inventory-filter");
          if (sel === ".card") return node.className.split(/\s+/).includes("card");
          if (sel === ".inventory-row") {
            return node.className.split(/\s+/).includes("inventory-row");
          }
          if (sel === ".inventory-step-btn") {
            return node.className.split(/\s+/).includes("inventory-step-btn");
          }
          if (sel === ".card-error") return node.className.split(/\s+/).includes("card-error");
          if (sel === ".inventory-row-feedback") {
            return node.className.split(/\s+/).includes("inventory-row-feedback");
          }
          if (sel === ".fulfillment-inline-recovery-btn") {
            return node.className.split(/\s+/).includes("fulfillment-inline-recovery-btn");
          }
          if (sel === ".inventory-save-btn") {
            return node.className.split(/\s+/).includes("inventory-save-btn");
          }
          if (sel === ".inventory-available-badge") {
            return node.className.split(/\s+/).includes("inventory-available-badge");
          }
          if (sel === ".inventory-updated") {
            return node.className.split(/\s+/).includes("inventory-updated");
          }
          if (sel === ".btn-print-slip") {
            return node.className.split(/\s+/).includes("btn-print-slip");
          }
          if (sel === ".btn-copy-email") {
            return node.className.split(/\s+/).includes("btn-copy-email");
          }
          if (sel === ".error-msg") {
            return node.className.split(/\s+/).includes("error-msg");
          }
          if (sel === ".empty-state") {
            return node.className.split(/\s+/).includes("empty-state");
          }
          if (sel === "table") return node.tagName === "TABLE";
          if (sel === "caption") return node.tagName === "CAPTION";
          if (sel === "thead") return node.tagName === "THEAD";
          if (sel === "thead tr") {
            return node.tagName === "TR" && node.parentNode && node.parentNode.tagName === "THEAD";
          }
          if (sel === "tbody tr") {
            return node.tagName === "TR" && node.parentNode && node.parentNode.tagName === "TBODY";
          }
          if (sel === "thead th") {
            return (
              node.tagName === "TH" &&
              node.parentNode &&
              node.parentNode.tagName === "TR" &&
              node.parentNode.parentNode &&
              node.parentNode.parentNode.tagName === "THEAD"
            );
          }
          if (sel === "tbody th") {
            return (
              node.tagName === "TH" &&
              node.parentNode &&
              node.parentNode.tagName === "TR" &&
              node.parentNode.parentNode &&
              node.parentNode.parentNode.tagName === "TBODY"
            );
          }
          if (sel === "tbody td") {
            return (
              node.tagName === "TD" &&
              node.parentNode &&
              node.parentNode.tagName === "TR" &&
              node.parentNode.parentNode &&
              node.parentNode.parentNode.tagName === "TBODY"
            );
          }
          if (sel === "form") return node.tagName === "FORM";
          if (sel === "tbody") return node.tagName === "TBODY";
          if (sel === 'input[name="onHand"]') {
            return node.tagName === "INPUT" && node.getAttribute("name") === "onHand";
          }
          if (sel === 'input[name="tracking"]') {
            return node.tagName === "INPUT" && node.getAttribute("name") === "tracking";
          }
          if (sel === 'select[name="status"]') {
            return node.tagName === "SELECT" && node.getAttribute("name") === "status";
          }
          if (sel === 'button[type="submit"]') {
            return node.tagName === "BUTTON" && node.type === "submit";
          }
          if (sel === '[data-hold-action="resolved"]') {
            return node.getAttribute("data-hold-action") === "resolved";
          }
          if (sel === '[data-hold-action="rejected"]') {
            return node.getAttribute("data-hold-action") === "rejected";
          }
          if (sel === ".order-claim-btn:not([disabled])") {
            return (
              node.className.split(/\s+/).includes("order-claim-btn") &&
              !node.disabled &&
              !node.hasAttribute("disabled")
            );
          }
          if (sel.startsWith('[data-claim-action="') && sel.endsWith('"]')) {
            const expected = sel.slice('[data-claim-action="'.length, -2);
            return node.getAttribute("data-claim-action") === expected;
          }
          if (sel.startsWith(".") && !sel.includes(" ")) {
            return node.className.split(/\s+/).includes(sel.slice(1));
          }
          if (/^[a-z]+$/.test(sel)) {
            return node.tagName === sel.toUpperCase();
          }
          return false;
        };
        (function walk(node) {
          for (const c of node.children || []) {
            if (matchNode(c)) out.push(c);
            walk(c);
          }
        })(el);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      }
    };
    return el;
  }

  const els = {
    app: makeEl("div", "app"),
    "fulfillment-workspace": makeEl("div", "fulfillment-workspace"),
    "fulfillment-toggle": makeEl("button", "fulfillment-toggle"),
    "fulfillment-badge": makeEl("span", "fulfillment-badge"),
    "fulfillment-workspace-summary": makeEl("p", "fulfillment-workspace-summary"),
    "fulfillment-actions-menu": makeEl("div", "fulfillment-actions-menu"),
    "fulfillment-more-btn": makeEl("button", "fulfillment-more-btn"),
    "fulfillment-secondary-actions": makeEl("div", "fulfillment-secondary-actions"),
    "fulfillment-refresh": makeEl("button", "fulfillment-refresh"),
    "fulfillment-close": makeEl("button", "fulfillment-close"),
    "fulfillment-status-live": makeEl("div", "fulfillment-status-live"),
    "fulfillment-filter-bar": makeEl("div", "fulfillment-filter-bar"),
    "fulfillment-filter": makeEl("input", "fulfillment-filter"),
    "fulfillment-filter-count": makeEl("span", "fulfillment-filter-count"),
    "fulfillment-status-chips": makeEl("div", "fulfillment-status-chips"),
    "inventory-filter-chips": makeEl("div", "inventory-filter-chips"),
    "inventory-sort-low": makeEl("button", "inventory-sort-low"),
    "inventory-print-prep": makeEl("button", "inventory-print-prep"),
    "fulfillment-copy-markets": makeEl("button", "fulfillment-copy-markets"),
    "fulfillment-export-csv": makeEl("button", "fulfillment-export-csv"),
    "packing-slip-sheet": makeEl("section", "packing-slip-sheet")
  };
  els["fulfillment-workspace"].hidden = true;
  els["packing-slip-sheet"].hidden = true;
  els["fulfillment-close"].setAttribute("data-fulfillment-close", "");
  els["fulfillment-more-btn"].setAttribute("aria-expanded", "false");
  els["fulfillment-actions-menu"].appendChild(els["fulfillment-more-btn"]);
  els["fulfillment-actions-menu"].appendChild(els["fulfillment-secondary-actions"]);
  els["fulfillment-secondary-actions"].appendChild(els["fulfillment-copy-markets"]);

  const backdrop = makeEl("div");
  backdrop.className = "fulfillment-workspace__backdrop";
  backdrop.setAttribute("data-fulfillment-close", "");

  const tabUnfulfilled = makeEl("button", "fulfillment-tab-unfulfilled");
  tabUnfulfilled.setAttribute("role", "tab");
  tabUnfulfilled.setAttribute("data-tab", "unfulfilled");
  const tabAll = makeEl("button", "fulfillment-tab-all");
  tabAll.setAttribute("role", "tab");
  tabAll.setAttribute("data-tab", "all");
  const tabInventory = makeEl("button", "fulfillment-tab-inventory");
  tabInventory.setAttribute("role", "tab");
  tabInventory.setAttribute("data-tab", "inventory");
  const tabQuestions = makeEl("button", "fulfillment-tab-questions");
  tabQuestions.setAttribute("role", "tab");
  tabQuestions.setAttribute("data-tab", "questions");

  els["fulfillment-workspace"].appendChild(backdrop);
  els["fulfillment-workspace"].appendChild(els["fulfillment-actions-menu"]);
  els["fulfillment-workspace"].appendChild(els["fulfillment-close"]);
  els["fulfillment-workspace"].appendChild(tabUnfulfilled);
  els["fulfillment-workspace"].appendChild(tabAll);
  els["fulfillment-workspace"].appendChild(tabInventory);
  els["fulfillment-workspace"].appendChild(tabQuestions);
  els["fulfillment-workspace"].appendChild(els.app);

  const docListeners = new Map();
  const winListeners = new Map();

  const mockBody = makeEl("body");
  mockBody.appendChild(els["fulfillment-workspace"]);

  const mockDoc = {
    body: mockBody,
    hidden: false,
    activeElement: null,
    getElementById(id) {
      if (els[id]) return els[id];
      return findAll(els.app, (n) => n.id === id)[0] || null;
    },
    createElement(tag) {
      return makeEl(tag);
    },
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text) };
    },
    createDocumentFragment() {
      return {
        _isFragment: true,
        children: [],
        appendChild(c) {
          this.children.push(c);
          return c;
        }
      };
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      (docListeners.get(ev.type) || []).slice().forEach((fn) => fn(ev));
    }
  };

  const mockWin = {
    document: mockDoc,
    localStorage: {
      getItem: (k) => (Object.hasOwn(storageMap, k) ? storageMap[k] : null),
      setItem: (k, v) => {
        storageMap[k] = String(v);
      },
      removeItem: (k) => {
        removeItemCalls += 1;
        delete storageMap[k];
      }
    },
    location: {
      pathname: "/admin/",
      search: autoOpen ? "?panel=fulfillment" : "",
      hash: "",
      href: "https://yallternativeliving.com/admin/",
      assign(url) {
        assignedUrls.push(url);
      },
      reload() {
        reloadCalls += 1;
      },
      replace(url) {
        assignedUrls.push(url);
      }
    },
    history: {
      replaceState() {}
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      (winListeners.get(ev.type) || []).slice().forEach((fn) => fn(ev));
      return true;
    },
    CustomEvent: function CustomEvent(type, init) {
      this.type = type;
      this.detail = init ? init.detail : null;
    }
  };

  class MockAbortController {
    constructor() {
      this.aborted = false;
      this.signal = { aborted: false };
    }
    abort() {
      this.aborted = true;
      this.signal.aborted = true;
    }
  }
  class MockMutationObserver {
    observe() {}
    disconnect() {}
  }

  const sandbox = {
    window: mockWin,
    document: mockDoc,
    fetch: fetchImpl,
    AbortController: MockAbortController,
    MutationObserver: MockMutationObserver,
    CustomEvent: mockWin.CustomEvent,
    URL,
    URLSearchParams,
    Intl,
    navigator: {},
    setTimeout,
    clearTimeout,
    console
  };

  const orderFulfillmentSrc = fs.readFileSync(
    path.join(ROOT, "assets/js/order-fulfillment.js"),
    "utf8"
  );
  const sessionSrc = fs.readFileSync(path.join(ROOT, "admin/admin-session.js"), "utf8");
  const fulfillmentSrc = fs.readFileSync(path.join(ROOT, "admin/fulfillment.js"), "utf8");
  vm.runInNewContext(orderFulfillmentSrc, sandbox, { filename: "assets/js/order-fulfillment.js" });
  vm.runInNewContext(sessionSrc, sandbox, { filename: "admin/admin-session.js" });
  vm.runInNewContext(fulfillmentSrc, sandbox, { filename: "admin/fulfillment.js" });

  return {
    els,
    backdrop,
    tabInventory,
    tabQuestions,
    storageMap,
    mockWin,
    mockDoc,
    getRemoveItemCalls: () => removeItemCalls,
    getAssignedUrls: () => assignedUrls,
    getReloadCalls: () => reloadCalls
  };
}

async function flushMicrotasks() {
  await new Promise((resolve) => setTimeout(resolve, 25));
}

async function runSessionRecoveryTests() {
  // Scenario A: 401 expired token on workspace open -> Sign In Again clears storage, wipes PII, reloads /admin/, emits event
  {
    const expiredEvents = [];
    const h = createFulfillmentHarness({
      initialToken: "gho_expired_401",
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        json: async () => ({ error: "Invalid token" })
      })
    });
    h.mockWin.YL_ADMIN_SESSION.onSessionExpired((ev) => expiredEvents.push(ev.detail));
    h.els["packing-slip-sheet"].hidden = false;
    h.els["packing-slip-sheet"].innerHTML = "<div>Customer PII</div>";

    h.els["fulfillment-toggle"].click();
    await flushMicrotasks();

    assert(
      h.els.app.innerHTML.includes("Your sign-in has expired"),
      "401 on workspace open renders EXPIRED_HEADING"
    );
    const resetBtn = h.els.app.querySelector("[data-fulfillment-reset-session]");
    assert(Boolean(resetBtn), "401 on workspace open renders a session-reset recovery button");
    eq(
      resetBtn && resetBtn.getAttribute("data-fulfillment-reset-session"),
      "expired",
      "401 recovery button carries data-fulfillment-reset-session='expired'"
    );
    assert(
      resetBtn && resetBtn.textContent.includes("Sign In Again"),
      "401 recovery button is labeled Sign In Again"
    );
    eq(
      expiredEvents.length,
      1,
      "401 in Orders & Fulfillment emits yl:admin-session-expired for same-tab Publish Now sync"
    );
    eq(expiredEvents[0].source, "fulfillment", "expired event source is fulfillment");

    resetBtn.click();
    eq(
      h.els["packing-slip-sheet"].hidden,
      true,
      "clicking Sign In Again hides any open packing slip before reload"
    );
    eq(
      h.els["packing-slip-sheet"].innerHTML,
      "",
      "clicking Sign In Again clears packing slip PII before reload"
    );
    eq(h.els.app.innerHTML, "", "clicking Sign In Again wipes rendered workspace content");
    eq(
      h.storageMap["sveltia-cms.user"],
      undefined,
      "clicking Sign In Again removes localStorage['sveltia-cms.user']"
    );
    eq(h.getAssignedUrls()[0], "/admin/", "clicking Sign In Again navigates to /admin/");
  }

  // Scenario B: 403 wrong account on workspace open -> Switch Account / Sign In clears storage and reloads /admin/
  {
    const h = createFulfillmentHarness({
      initialToken: "gho_wrong_acct_403",
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        json: async () => ({ error: "Forbidden" })
      })
    });
    h.els["fulfillment-toggle"].click();
    await flushMicrotasks();

    assert(
      h.els.app.innerHTML.includes("This account cannot manage orders"),
      "403 on workspace open renders NO_ACCESS_HEADING"
    );
    const switchBtn = h.els.app.querySelector("[data-fulfillment-reset-session]");
    assert(Boolean(switchBtn), "403 on workspace open renders a session-reset recovery button");
    eq(
      switchBtn && switchBtn.getAttribute("data-fulfillment-reset-session"),
      "forbidden",
      "403 recovery button carries data-fulfillment-reset-session='forbidden'"
    );
    assert(
      switchBtn && switchBtn.textContent.includes("Switch Account / Sign In"),
      "403 recovery button is labeled Switch Account / Sign In"
    );

    switchBtn.click();
    eq(
      h.storageMap["sveltia-cms.user"],
      undefined,
      "clicking Switch Account / Sign In removes localStorage['sveltia-cms.user']"
    );
    eq(h.getAssignedUrls()[0], "/admin/", "clicking Switch Account / Sign In navigates to /admin/");
  }

  // Scenario C: Signed-out state (no stored token) -> Go to CMS Sign-In closes modal without reload or removeItem
  {
    const h = createFulfillmentHarness({
      initialToken: null,
      fetchImpl: async () => {
        throw new Error("should not fetch when signed out");
      }
    });
    h.els["fulfillment-toggle"].click();
    await flushMicrotasks();

    assert(
      h.els.app.innerHTML.includes("Sign in to view orders"),
      "signed-out workspace open renders SIGNED_OUT_HEADING"
    );
    const signInLink = h.els.app.querySelector("[data-fulfillment-close]");
    assert(Boolean(signInLink), "signed-out state renders Go to CMS Sign-In close link");
    eq(
      h.els.app.querySelector("[data-fulfillment-reset-session]"),
      null,
      "signed-out state does NOT render a session-reset button"
    );

    signInLink.click();
    eq(
      h.els["fulfillment-workspace"].hidden,
      true,
      "clicking Go to CMS Sign-In when signed out closes #fulfillment-workspace"
    );
    eq(
      h.getRemoveItemCalls(),
      0,
      "signed-out Go to CMS Sign-In never calls localStorage.removeItem"
    );
    eq(h.getAssignedUrls().length, 0, "signed-out Go to CMS Sign-In does not reload /admin/");
  }

  // Scenario D: Normal close controls (Back to CMS, backdrop, Escape) never clear token or reload
  {
    const h = createFulfillmentHarness({
      initialToken: "gho_valid_tok",
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ orders: [], truncated: false })
      })
    });
    // Back to CMS button
    h.els["fulfillment-toggle"].click();
    await flushMicrotasks();
    h.els["fulfillment-close"].click();
    eq(h.els["fulfillment-workspace"].hidden, true, "Back to CMS closes workspace");

    // Backdrop click
    h.els["fulfillment-toggle"].click();
    await flushMicrotasks();
    h.backdrop.click();
    eq(h.els["fulfillment-workspace"].hidden, true, "Backdrop click closes workspace");

    // Mobile More actions menu: opens on click, closes on outside click and Escape (before closing dialog)
    h.els["fulfillment-toggle"].click();
    await flushMicrotasks();
    h.els["fulfillment-more-btn"].click();
    eq(
      h.els["fulfillment-actions-menu"].classList.contains("is-open"),
      true,
      "clicking More button opens mobile secondary actions menu"
    );
    eq(
      h.els["fulfillment-more-btn"].getAttribute("aria-expanded"),
      "true",
      'opening mobile secondary actions menu sets aria-expanded="true"'
    );
    h.mockDoc.dispatchEvent({ type: "click", target: h.els.app });
    eq(
      h.els["fulfillment-actions-menu"].classList.contains("is-open"),
      false,
      "clicking outside mobile secondary actions menu closes it"
    );
    h.els["fulfillment-more-btn"].click();
    h.mockDoc.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {} });
    eq(
      h.els["fulfillment-actions-menu"].classList.contains("is-open"),
      false,
      "Escape closes open mobile secondary actions menu first"
    );
    eq(
      h.els["fulfillment-workspace"].hidden,
      false,
      "Escape closing mobile secondary actions menu keeps fulfillment dialog open"
    );
    eq(
      h.mockDoc.activeElement,
      h.els["fulfillment-more-btn"],
      "Escape closing mobile secondary actions menu restores focus to More button"
    );

    // Second Escape closes workspace
    h.mockDoc.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {} });
    eq(h.els["fulfillment-workspace"].hidden, true, "Escape key closes workspace");

    assert(
      Boolean(h.storageMap["sveltia-cms.user"]),
      "Normal close controls preserve localStorage['sveltia-cms.user']"
    );
    eq(h.getRemoveItemCalls(), 0, "Normal close controls never call localStorage.removeItem");
    eq(h.getAssignedUrls().length, 0, "Normal close controls never reload /admin/");
  }

  // Scenario E: Inline 401 and 403 during Mark Shipped order update
  for (const statusCode of [401, 403]) {
    const expiredEvents = [];
    const h = createFulfillmentHarness({
      initialToken: "gho_midwork_tok",
      fetchImpl: async (url) => {
        if (String(url).includes("/api/unfulfilled-orders")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              orders: [
                {
                  session_id: "cs_live_inline0001",
                  payment_intent: "pi_inline0001",
                  created: 1764288000,
                  status: "processing",
                  customer_name: "River Customer",
                  customer_email: "river@example.com",
                  items: [{ name: "Sleep Salve", quantity: 1 }],
                  amount_total: 2400
                }
              ],
              truncated: false
            })
          };
        }
        return {
          ok: false,
          status: statusCode,
          json: async () => ({ error: statusCode === 401 ? "Expired" : "Forbidden" })
        };
      }
    });
    h.mockWin.YL_ADMIN_SESSION.onSessionExpired((ev) => expiredEvents.push(ev.detail));
    h.els["fulfillment-toggle"].click();
    await flushMicrotasks();

    const orderForm = h.els.app.querySelector("form");
    assert(Boolean(orderForm), `inline ${statusCode} order test renders an order update form`);
    orderForm.submit();
    await flushMicrotasks();

    const cardError = h.els.app.querySelector(".card-error");
    const recoveryBtn = cardError && cardError.querySelector(".fulfillment-inline-recovery-btn");
    assert(
      cardError && !cardError.hidden && Boolean(recoveryBtn),
      `inline ${statusCode} on Mark Shipped renders actionable recovery button in .card-error`
    );
    eq(
      expiredEvents.length,
      statusCode === 401 ? 1 : 0,
      `inline ${statusCode} on Mark Shipped emits expired event iff 401`
    );

    recoveryBtn.click();
    eq(
      h.storageMap["sveltia-cms.user"],
      undefined,
      `clicking inline ${statusCode} order recovery button clears sveltia-cms.user`
    );
    eq(
      h.getAssignedUrls()[0],
      "/admin/",
      `clicking inline ${statusCode} order recovery button navigates to /admin/`
    );
  }

  // Scenario F: Inline 401 and 403 during Live Inventory Save
  for (const statusCode of [401, 403]) {
    const expiredEvents = [];
    const h = createFulfillmentHarness({
      initialToken: "gho_inv_tok",
      fetchImpl: async (url, init) => {
        if (String(url).includes("/api/unfulfilled-orders")) {
          return { ok: true, status: 200, json: async () => ({ orders: [], truncated: false }) };
        }
        if (
          String(url).includes("/api/fulfillment/inventory") &&
          (!init || init.method !== "POST")
        ) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              inventory: [
                {
                  productId: "sleep-salve",
                  name: "Sleep Salve",
                  onHand: 8,
                  reserved: 1,
                  available: 7,
                  restockWaiting: 0
                }
              ],
              restockSummary: []
            })
          };
        }
        return {
          ok: false,
          status: statusCode,
          json: async () => ({ error: statusCode === 401 ? "Expired" : "Forbidden" })
        };
      }
    });
    h.mockWin.YL_ADMIN_SESSION.onSessionExpired((ev) => expiredEvents.push(ev.detail));
    h.els["fulfillment-toggle"].click();
    await flushMicrotasks();
    h.tabInventory.click();
    await flushMicrotasks();

    const invForm = h.els.app.querySelector("form");
    assert(Boolean(invForm), `inline ${statusCode} inventory test renders an inventory edit form`);
    invForm.submit();
    await flushMicrotasks();

    const feedback = h.els.app.querySelector(".inventory-row-feedback");
    const recoveryBtn = feedback && feedback.querySelector(".fulfillment-inline-recovery-btn");
    assert(
      feedback && !feedback.hidden && Boolean(recoveryBtn),
      `inline ${statusCode} on Live Inventory Save renders actionable recovery button in .inventory-row-feedback`
    );
    eq(
      expiredEvents.length,
      statusCode === 401 ? 1 : 0,
      `inline ${statusCode} on Live Inventory Save emits expired event iff 401`
    );

    recoveryBtn.click();
    eq(
      h.storageMap["sveltia-cms.user"],
      undefined,
      `clicking inline ${statusCode} inventory recovery button clears sveltia-cms.user`
    );
    eq(
      h.getAssignedUrls()[0],
      "/admin/",
      `clicking inline ${statusCode} inventory recovery button navigates to /admin/`
    );
  }

  // Scenario G: Same-tab 401 in fulfillment immediately moves cms-labels Publish Now into 'expired' mode
  {
    const cmsLabels = require("../admin/cms-labels.js");
    const savedWindow = global.window;
    const savedDocument = global.document;
    const savedFetch = global.fetch;
    try {
      const store = {
        "sveltia-cms.user": JSON.stringify({ login: "savanna", token: "gho_sync_401" })
      };
      const winListeners = new Map();
      const makePubEl = () => {
        const attrs = new Map();
        return {
          hidden: true,
          disabled: false,
          textContent: "",
          appendChild(child) {
            this.textContent += child.textContent || "";
          },
          setAttribute(k, v) {
            attrs.set(k, String(v));
          },
          getAttribute(k) {
            return attrs.has(k) ? attrs.get(k) : null;
          },
          removeAttribute(k) {
            attrs.delete(k);
          },
          addEventListener() {}
        };
      };
      const pubEls = {
        "publish-now-control": makePubEl(),
        "publish-now-btn": makePubEl(),
        "publish-now-label": makePubEl(),
        "publish-now-badge": makePubEl(),
        "publish-now-status": makePubEl()
      };
      global.document = {
        visibilityState: "visible",
        getElementById: (id) => pubEls[id] || null,
        createTextNode: (t) => ({ textContent: String(t) }),
        createElement: () => makePubEl(),
        addEventListener() {}
      };
      global.window = {
        location: { hostname: "yallternativeliving.com", hash: "" },
        localStorage: {
          getItem: (k) => (Object.hasOwn(store, k) ? store[k] : null),
          removeItem: (k) => {
            delete store[k];
          }
        },
        YL_ADMIN_SESSION: adminSession,
        addEventListener(type, fn) {
          if (!winListeners.has(type)) winListeners.set(type, []);
          winListeners.get(type).push(fn);
        },
        removeEventListener() {},
        dispatchEvent(ev) {
          (winListeners.get(ev.type) || []).slice().forEach((fn) => fn(ev));
          return true;
        }
      };
      global.fetch = async () => ({ ok: true, status: 200, json: async () => [] });

      cmsLabels.publishState.mode = "ready";
      cmsLabels.publishState.expiredToken = "";
      cmsLabels.initPublishNow();

      adminSession.notifySessionExpired(
        { source: "fulfillment", status: 401, token: "gho_sync_401" },
        global.window
      );

      eq(
        cmsLabels.publishState.mode,
        "expired",
        "401 event from fulfillment.js immediately transitions Publish Now to 'expired' mode without polling"
      );
      eq(
        pubEls["publish-now-label"].textContent,
        "Session expired",
        "Publish Now button label updates immediately to 'Session expired'"
      );
      eq(
        pubEls["publish-now-btn"].getAttribute("data-state"),
        "expired",
        "Publish Now button data-state updates immediately to 'expired'"
      );
    } finally {
      cmsLabels.clearPublishTimers();
      cmsLabels.publishState.mode = "idle";
      cmsLabels.publishState.expiredToken = "";
      global.window = savedWindow;
      global.document = savedDocument;
      global.fetch = savedFetch;
    }
  }

  // Scenario H: WCAG 2.2 admin fulfillment & inventory accessibility requirements
  {
    console.log("--- 7. Admin Fulfillment & Inventory WCAG 2.2 Accessibility Checks ---");

    // 7a. admin/index.html #fulfillment-filter-count live region attributes
    const adminHtml = fs.readFileSync(path.join(ROOT, "admin/index.html"), "utf8");
    assert(
      /<span[^>]*id="fulfillment-filter-count"[^>]*role="status"[^>]*aria-live="polite"/.test(
        adminHtml
      ),
      'admin/index.html #fulfillment-filter-count carries role="status" and aria-live="polite"'
    );

    // 7b. showError() exposes role="alert" on .error-msg
    {
      const h = createFulfillmentHarness({
        initialToken: "gho_err_tok",
        fetchImpl: async () => ({
          ok: false,
          status: 500,
          json: async () => ({ error: "Database unavailable" })
        })
      });
      h.els["fulfillment-toggle"].click();
      await flushMicrotasks();
      const errBox = h.els.app.querySelector(".error-msg");
      eq(
        errBox && errBox.getAttribute("role"),
        "alert",
        'showError() renders .error-msg with role="alert"'
      );
    }

    // 7c. Tracking URL validation (aria-invalid + aria-describedby), copy email live status,
    //     and focus order on card removal (next card -> previous card -> empty state)
    {
      const clipboardWrites = [];
      const h = createFulfillmentHarness({
        initialToken: "gho_focus_tok",
        fetchImpl: async (url) => {
          if (String(url).includes("/api/unfulfilled-orders")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                orders: [
                  {
                    session_id: "cs_live_order_001",
                    payment_intent: "pi_001",
                    created: 1764288000,
                    status: "processing",
                    customer_name: "Alex First",
                    customer_email: "alex@example.com",
                    items: [{ name: "Miracle Balm", quantity: 1 }],
                    amount_total: 2400
                  },
                  {
                    session_id: "cs_live_order_002",
                    payment_intent: "pi_002",
                    created: 1764289000,
                    status: "processing",
                    customer_name: "Sam Second",
                    customer_email: "sam@example.com",
                    items: [{ name: "Sleep Salve", quantity: 1 }],
                    amount_total: 2600
                  }
                ],
                truncated: false
              })
            };
          }
          return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
      });
      // Inject clipboard mock
      h.mockWin.navigator = {
        clipboard: {
          writeText: async (text) => {
            clipboardWrites.push(text);
          }
        }
      };

      h.els["fulfillment-toggle"].click();
      await flushMicrotasks();

      const cards = h.els.app.querySelectorAll(".card");
      eq(cards.length, 2, "renders 2 unfulfilled order cards for focus-order test");

      // Copy email button must not have static aria-label="Copy customer email"
      const copyBtn = cards[0].querySelector(".btn-copy-email");
      assert(Boolean(copyBtn), "renders .btn-copy-email for order with email");
      eq(
        copyBtn.getAttribute("aria-label"),
        null,
        ".btn-copy-email does not override visible text with a static aria-label"
      );
      copyBtn.click();
      await flushMicrotasks();
      assert(
        h.els["fulfillment-status-live"].textContent.includes("copy") ||
          h.els["fulfillment-status-live"].textContent.includes("Copied"),
        "clicking .btn-copy-email announces status via #fulfillment-status-live"
      );

      // Invalid tracking URL sets aria-invalid & aria-describedby pointing to .card-error id
      const form1 = cards[0].querySelector("form");
      const tracking1 = cards[0].querySelector('input[name="tracking"]');
      const err1 = cards[0].querySelector(".card-error");
      tracking1.value = "9400123456789";
      form1.submit();
      eq(
        tracking1.getAttribute("aria-invalid"),
        "true",
        'invalid tracking URL sets aria-invalid="true"'
      );
      assert(
        Boolean(err1 && err1.id) && tracking1.getAttribute("aria-describedby") === err1.id,
        "invalid tracking URL sets aria-describedby matching unique .card-error ID"
      );

      // Valid input clears aria-invalid and aria-describedby
      tracking1.value = "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400123456789";
      tracking1.dispatchEvent({ type: "input", target: tracking1 });
      eq(
        tracking1.getAttribute("aria-invalid"),
        null,
        "valid tracking URL input clears aria-invalid"
      );
      eq(
        tracking1.getAttribute("aria-describedby"),
        null,
        "valid tracking URL input clears aria-describedby"
      );

      // Fulfilling first card moves focus into second card (never document.body)
      form1.submit();
      await new Promise((r) => setTimeout(r, 320));
      assert(
        cards[1].contains(h.mockDoc.activeElement),
        "fulfilling first order card moves focus into next sibling .card"
      );

      // Fulfilling last remaining card moves focus to .empty-state
      const form2 = cards[1].querySelector("form");
      form2.submit();
      await new Promise((r) => setTimeout(r, 320));
      const emptyState = h.els.app.querySelector(".empty-state");
      assert(
        Boolean(emptyState) && h.mockDoc.activeElement === emptyState,
        "fulfilling final order card moves focus to .empty-state container"
      );
    }

    // 7d. Semantic inventory table, non-color stock labels, product-specific Save label,
    //     and inventory validation aria-invalid / aria-describedby / role=alert -> role=status
    {
      eq(fulfillment.inventoryStatusLabel(0), "Sold out", "inventoryStatusLabel(0) -> Sold out");
      eq(fulfillment.inventoryStatusLabel(3), "Low", "inventoryStatusLabel(3) -> Low");
      eq(fulfillment.inventoryStatusLabel(12), "In stock", "inventoryStatusLabel(12) -> In stock");
      eq(
        fulfillment.formatInventoryAvailableBadge(0),
        "0 · Sold out",
        "formatInventoryAvailableBadge(0) includes numeric count and text status"
      );

      const h = createFulfillmentHarness({
        initialToken: "gho_inv_wcag_tok",
        fetchImpl: async (url, init) => {
          if (String(url).includes("/api/unfulfilled-orders")) {
            return { ok: true, status: 200, json: async () => ({ orders: [], truncated: false }) };
          }
          if (
            String(url).includes("/api/fulfillment/inventory") &&
            (!init || init.method !== "POST")
          ) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                inventory: [
                  {
                    productId: "miracle-balm",
                    name: "Miracle Balm",
                    onHand: 3,
                    reserved: 0,
                    available: 3,
                    restockWaiting: 0
                  },
                  {
                    productId: "sleep-salve",
                    name: "Sleep Salve",
                    onHand: 0,
                    reserved: 0,
                    available: 0,
                    restockWaiting: 2
                  }
                ],
                restockSummary: []
              })
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ onHand: 12, available: 12 })
          };
        }
      });

      h.els["fulfillment-toggle"].click();
      await flushMicrotasks();
      h.tabInventory.click();
      await flushMicrotasks();

      const table = h.els.app.querySelector("table");
      assert(Boolean(table), "inventory table renders a <table>");
      eq(
        table && table.getAttribute("role"),
        "table",
        'inventory <table> carries explicit role="table" to preserve semantics on mobile'
      );

      const caption = h.els.app.querySelector("caption");
      assert(Boolean(caption && caption.textContent.trim()), "inventory table renders a <caption>");

      const thead = h.els.app.querySelector("thead");
      const tbody = h.els.app.querySelector("tbody");
      eq(
        thead && thead.getAttribute("role"),
        "rowgroup",
        'inventory <thead> carries explicit role="rowgroup"'
      );
      eq(
        tbody && tbody.getAttribute("role"),
        "rowgroup",
        'inventory <tbody> carries explicit role="rowgroup"'
      );

      const headerRow = h.els.app.querySelector("thead tr");
      eq(
        headerRow && headerRow.getAttribute("role"),
        "row",
        'inventory <thead> <tr> carries explicit role="row"'
      );

      const colHeaders = h.els.app.querySelectorAll("thead th");
      eq(colHeaders.length, 6, "inventory table renders 6 column headers");
      assert(
        colHeaders.every((th) => th.getAttribute("scope") === "col"),
        'all inventory table <thead> <th> cells carry scope="col"'
      );
      assert(
        colHeaders.every((th) => th.getAttribute("role") === "columnheader"),
        'all inventory table <thead> <th> cells carry explicit role="columnheader"'
      );

      const bodyRows = h.els.app.querySelectorAll("tbody tr");
      eq(bodyRows.length, 2, "inventory table renders 2 body rows");
      assert(
        bodyRows.every((tr) => tr.getAttribute("role") === "row"),
        'all inventory table <tbody> <tr> rows carry explicit role="row"'
      );

      const rowHeaders = h.els.app.querySelectorAll("tbody th");
      eq(rowHeaders.length, 2, "inventory table renders <th scope=row> for each product row");
      assert(
        rowHeaders.every((th) => th.getAttribute("scope") === "row"),
        'all inventory product cells carry scope="row"'
      );
      assert(
        rowHeaders.every((th) => th.getAttribute("role") === "rowheader"),
        'all inventory product cells carry explicit role="rowheader"'
      );

      const firstRow = h.els.app.querySelector(".inventory-row");
      const firstRowLabels = (firstRow ? firstRow.children : [])
        .filter((n) => n.tagName === "TD")
        .map((n) => n.getAttribute("data-label"));
      eq(
        firstRowLabels.join(","),
        "On Hand,Reserved,Available,Waitlist,Updated",
        "inventory cells include data-label attributes for responsive mobile cards"
      );

      const saveBtns = h.els.app.querySelectorAll(".inventory-save-btn");
      assert(
        saveBtns[0] &&
          saveBtns[0].getAttribute("aria-label") === "Save on-hand stock for Miracle Balm",
        'inventory Save button has product-specific aria-label starting with "Save"'
      );

      const badges = h.els.app.querySelectorAll(".inventory-available-badge");
      assert(
        badges[0] && badges[0].textContent.includes("Low"),
        "low-stock .inventory-available-badge includes explicit Low text label"
      );
      assert(
        badges[1] && badges[1].textContent.includes("Sold out"),
        "out-of-stock .inventory-available-badge includes explicit Sold out text label"
      );

      // Invalid stock submission sets aria-invalid, aria-describedby, and role="alert"
      const invForm = h.els.app.querySelector("form");
      const invInput = h.els.app.querySelector('input[name="onHand"]');
      const invFeedback = h.els.app.querySelector(".inventory-row-feedback");
      invInput.value = "-5";
      invForm.submit();
      eq(
        invInput.getAttribute("aria-invalid"),
        "true",
        'invalid stock sets aria-invalid="true" on onHand input'
      );
      assert(
        Boolean(invFeedback && invFeedback.id) &&
          invInput.getAttribute("aria-describedby") === invFeedback.id,
        "invalid stock sets aria-describedby referencing unique .inventory-row-feedback ID"
      );
      eq(
        invFeedback.getAttribute("role"),
        "alert",
        'invalid stock switches .inventory-row-feedback to role="alert"'
      );

      // Valid save clears aria-invalid / aria-describedby and switches feedback to role="status"
      invInput.value = "12";
      invForm.submit();
      await flushMicrotasks();
      eq(invInput.getAttribute("aria-invalid"), null, "valid stock save clears aria-invalid");
      eq(
        invInput.getAttribute("aria-describedby"),
        null,
        "valid stock save clears aria-describedby"
      );
      eq(
        invFeedback.getAttribute("role"),
        "status",
        'successful stock save sets .inventory-row-feedback back to role="status"'
      );
      assert(
        badges[0].textContent.includes("In stock"),
        "updated .inventory-available-badge includes In stock text label"
      );

      // Mobile card labels and explicit cell roles on inventory cells
      const labeledCells = h.els.app.querySelectorAll("tbody td");
      eq(labeledCells.length, 10, "inventory table renders 5 data cells per product row");
      assert(
        labeledCells.every((td) => td.getAttribute("role") === "cell"),
        'all inventory table <tbody> <td> cells carry explicit role="cell"'
      );
      assert(
        labeledCells.length >= 5 &&
          labeledCells.some((td) => td.getAttribute("data-label") === "On Hand") &&
          labeledCells.some((td) => td.getAttribute("data-label") === "Reserved") &&
          labeledCells.some((td) => td.getAttribute("data-label") === "Available") &&
          labeledCells.some((td) => td.getAttribute("data-label") === "Waitlist") &&
          labeledCells.some((td) => td.getAttribute("data-label") === "Updated"),
        "inventory table cells include data-label attributes for mobile stacked card layout"
      );
    }

    // 7d. Mobile fulfillment redesign markup & CSS contract
    assert(
      /id="fulfillment-actions-menu"/.test(adminHtml) &&
        /id="fulfillment-more-btn"/.test(adminHtml) &&
        /aria-controls="fulfillment-secondary-actions"/.test(adminHtml) &&
        /id="fulfillment-secondary-actions"/.test(adminHtml),
      "admin/index.html groups secondary header actions into collapsible mobile menu"
    );

    const layoutMediaMatch = adminCss.match(
      /@media\s*\(max-width:\s*768px\),\s*\(max-height:\s*500px\)\s*\{([\s\S]*?)\n\}/
    );
    const layoutCss = layoutMediaMatch ? layoutMediaMatch[1] : "";
    const touchMediaMatch = adminCss.match(
      /@media\s*\(max-width:\s*767px\),\s*\(pointer:\s*coarse\),\s*\(any-pointer:\s*coarse\),\s*\(max-height:\s*500px\)\s*\{([\s\S]*?)\n\}/
    );
    const touchCss = touchMediaMatch ? touchMediaMatch[1] : "";
    const landscapeMediaMatch = adminCss.match(
      /@media\s*\(max-height:\s*500px\)\s*\{([\s\S]*?)\n\}/
    );
    const landscapeCss = landscapeMediaMatch ? landscapeMediaMatch[1] : "";
    assert(
      touchCss.includes("font-size: 16px") &&
        touchCss.includes(".fulfillment-filter-input") &&
        touchCss.includes(".fulfillment-form input") &&
        touchCss.includes(".fulfillment-form select") &&
        touchCss.includes(".inventory-input"),
      "admin/admin.css sets 16px font-size on all four fulfillment input/select classes on narrow, coarse-pointer, and short viewports"
    );
    assert(
      touchCss.includes("min-height: 44px") &&
        touchCss.includes("min-width: 44px") &&
        touchCss.includes(".fulfillment-btn--ghost") &&
        touchCss.includes(".fulfillment-chip") &&
        touchCss.includes(".btn-copy-email") &&
        touchCss.includes(".btn-print-slip") &&
        touchCss.includes(".inventory-step-btn") &&
        touchCss.includes(".inventory-save-btn") &&
        touchCss.includes(".fulfillment-inline-recovery-btn") &&
        touchCss.includes(".btn-retry"),
      "admin/admin.css enforces 44x44px touch targets on all fulfillment controls on narrow, coarse-pointer, and short viewports"
    );
    assert(
      layoutCss.includes(".fulfillment-status-chips") &&
        layoutCss.includes("flex-wrap: nowrap") &&
        layoutCss.includes("overflow-x: auto") &&
        layoutCss.includes("tr.inventory-row[hidden]"),
      "admin/admin.css makes status chips single-row scrollable and keeps filtered inventory cards hidden on narrow and short viewports"
    );
    assert(
      landscapeCss.includes(".fulfillment-workspace__panel") &&
        landscapeCss.includes("overflow-y: auto") &&
        landscapeCss.includes(".fulfillment-workspace__header") &&
        landscapeCss.includes("flex-wrap: nowrap") &&
        landscapeCss.includes(".fulfillment-workspace__body") &&
        landscapeCss.includes("overflow-y: visible"),
      "admin/admin.css compacts the header and scrolls panel chrome on short viewports (max-height: 500px)"
    );
    assert(
      layoutCss.includes("content: attr(data-label);") &&
        layoutCss.includes('content: attr(data-label) / ""'),
      'admin/admin.css includes CSS Content Level 3 empty alt text (content: attr(data-label) / "") after fallback on mobile inventory cell labels'
    );
    const extractRule = (css, selector) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const m = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`));
      return m ? m[1] : "";
    };
    for (const [blockName, cssBlock] of [
      ["mobile (@media (max-width: 768px), (max-height: 500px))", layoutCss],
      ["short-landscape (@media (max-height: 500px))", landscapeCss]
    ]) {
      const headerRule = extractRule(cssBlock, ".fulfillment-workspace__header");
      const tabsRule = extractRule(cssBlock, ".fulfillment-tabs");
      const filterRule = extractRule(cssBlock, ".fulfillment-filter-bar");
      const statusLiveRule = extractRule(cssBlock, ".fulfillment-status-live");
      const bodyRule = extractRule(cssBlock, ".fulfillment-workspace__body");
      assert(
        headerRule.includes("env(safe-area-inset-top, 0px)") &&
          headerRule.includes("env(safe-area-inset-right, 0px)") &&
          headerRule.includes("env(safe-area-inset-left, 0px)"),
        `admin/admin.css ${blockName} .fulfillment-workspace__header includes top/right/left env(safe-area-inset-*) padding`
      );
      assert(
        tabsRule.includes("env(safe-area-inset-left, 0px)") &&
          tabsRule.includes("env(safe-area-inset-right, 0px)"),
        `admin/admin.css ${blockName} .fulfillment-tabs includes left/right env(safe-area-inset-*) padding`
      );
      assert(
        filterRule.includes("env(safe-area-inset-left, 0px)") &&
          filterRule.includes("env(safe-area-inset-right, 0px)"),
        `admin/admin.css ${blockName} .fulfillment-filter-bar includes left/right env(safe-area-inset-*) padding`
      );
      assert(
        statusLiveRule.includes("env(safe-area-inset-left, 0px)") &&
          statusLiveRule.includes("env(safe-area-inset-right, 0px)"),
        `admin/admin.css ${blockName} .fulfillment-status-live includes left/right env(safe-area-inset-*) margins`
      );
      assert(
        bodyRule.includes("env(safe-area-inset-right, 0px)") &&
          bodyRule.includes("env(safe-area-inset-bottom, 0px)") &&
          bodyRule.includes("env(safe-area-inset-left, 0px)"),
        `admin/admin.css ${blockName} .fulfillment-workspace__body includes right/bottom/left env(safe-area-inset-*) padding`
      );
    }

    // 7e. Round 3 regression guards: late-mounted app-shell inert helper, WebKit WebP CSP, and Market Prep table class
    const fulfillmentSrc = fs.readFileSync(path.join(ROOT, "admin/fulfillment.js"), "utf8");
    const headersFile = fs.readFileSync(path.join(ROOT, "_headers"), "utf8");
    assert(
      fulfillmentSrc.includes("syncInertBackgroundChildren") &&
        /if\s*\(isOpen\)\s*syncInertBackgroundChildren\(\)/.test(fulfillmentSrc),
      "admin/fulfillment.js re-syncs inert onto late-mounted Sveltia children while open"
    );
    assert(
      fulfillmentSrc.includes('class="slip-table slip-table--prep"') &&
        adminCss.includes(".slip-table:not(.slip-table--prep)"),
      "Market-Day Prep sheet avoids packing-slip 72px right-aligned Notes column"
    );
    assert(
      headersFile.includes(sveltiaPins.distOrigin) &&
        !headersFile.includes("https://unpkg.com/@jsquash/webp@1.5.0/"),
      `_headers /admin/* CSP allows @sveltia/cms@${sveltiaPins.version}/dist/ (bundled WebP encoder) and drops @jsquash/webp@1.5.0`
    );

    // 7f. Held order lock, inline resolution with confirmation, packing slip warning, and 409 conflict
    console.log("--- 8. Held Order Lock, Inline Resolution & 409 Conflict ---");
    {
      let printCalls = 0;
      const resolvePayloads = [];
      const fulfillPayloads = [];
      let staleReturn409 = true;
      const h = createFulfillmentHarness({
        initialToken: "gho_hold_test_token_1234567890",
        fetchImpl: async (url, opts) => {
          const u = String(url);
          if (u.includes("/api/unfulfilled-orders") || u.includes("/api/fulfillment/orders")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                orders: [
                  {
                    session_id: "cs_held_order_0001",
                    payment_intent: "pi_held_0001",
                    email: "held@example.com",
                    created: 1764288000,
                    amount_total: 3200,
                    currency: "usd",
                    status: "processing",
                    line_items_json: JSON.stringify([{ name: "Heal Salve", quantity: 1 }]),
                    fulfillment_hold: true,
                    change_request: {
                      id: "YL-CR-HOLD-1111",
                      request_type: "edit_address",
                      status: "pending",
                      created_at: 1764288100
                    }
                  },
                  {
                    session_id: "cs_stale_order_0002",
                    payment_intent: "pi_stale_0002",
                    email: "stale@example.com",
                    created: 1764288000,
                    amount_total: 2400,
                    currency: "usd",
                    status: "processing",
                    line_items_json: JSON.stringify([{ name: "Bath Soak", quantity: 1 }]),
                    fulfillment_hold: false,
                    change_request: null
                  }
                ],
                truncated: false
              })
            };
          }
          if (u.includes("/api/fulfillment/change-request")) {
            const parsed = JSON.parse((opts && opts.body) || "{}");
            resolvePayloads.push(parsed);
            return {
              ok: true,
              status: 200,
              json: async () => ({
                ok: true,
                change_request: {
                  id: parsed.id,
                  session_id: parsed.session_id,
                  request_type: "edit_address",
                  status: parsed.status
                }
              })
            };
          }
          if (u.includes("/api/fulfill-order")) {
            const parsed = JSON.parse((opts && opts.body) || "{}");
            fulfillPayloads.push(parsed);
            if (parsed.payment_intent === "pi_stale_0002" && staleReturn409) {
              staleReturn409 = false;
              return {
                ok: false,
                status: 409,
                json: async () => ({
                  error:
                    "Order is on hold: Cancellation requested (YL-CR-LATE-2222). Resolve or decline the change request before marking shipped.",
                  code: "fulfillment_hold",
                  fulfillment_hold: true,
                  change_request: {
                    id: "YL-CR-LATE-2222",
                    request_type: "cancel_order",
                    status: "pending",
                    created_at: 1764289000
                  }
                })
              };
            }
            return { ok: true, status: 200, json: async () => ({ success: true }) };
          }
          return { ok: true, status: 200, json: async () => ({}) };
        }
      });
      h.mockWin.print = () => {
        printCalls += 1;
      };

      h.els["fulfillment-toggle"].click();
      await flushMicrotasks();

      const cards = h.els.app.querySelectorAll(".card");
      eq(cards.length, 2, "renders both held and unheld order cards");

      const heldCard = cards[0];
      const heldTracking = heldCard.querySelector('input[name="tracking"]');
      const heldSelect = heldCard.querySelector('select[name="status"]');
      const heldSubmit = heldCard.querySelector('button[type="submit"]');
      const heldBanner = heldCard.querySelector(".order-fulfillment-hold");
      const heldError = heldCard.querySelector(".card-error");

      assert(Boolean(heldBanner), "held card renders HOLD SHIPMENT banner");
      assert(heldTracking && heldTracking.disabled === true, "held card disables tracking input");
      assert(heldSelect && heldSelect.disabled === true, "held card disables status select");
      assert(heldSubmit && heldSubmit.disabled === true, "held card disables Mark Shipped button");

      // Clicking Print Packing Slip on held order shows inline warning and does NOT print
      const heldPrintBtn = heldCard.querySelector(".btn-print-slip");
      heldPrintBtn.click();
      eq(printCalls, 0, "Print Packing Slip does not print while order is on hold");
      assert(
        heldError &&
          heldError.hidden === false &&
          heldError.textContent.includes("YL-CR-HOLD-1111"),
        "Print Packing Slip shows inline hold warning with request reference"
      );

      // Clicking Mark Resolved shows confirmation step; Cancel returns to actions
      const resolveBtn = heldCard.querySelector('[data-hold-action="resolved"]');
      const confirmWrap = heldCard.querySelector(".order-hold-confirm");
      const confirmBtn = heldCard.querySelector(".order-hold-confirm-btn");
      const cancelBtn = heldCard.querySelector(".order-hold-cancel-btn");
      assert(
        Boolean(resolveBtn && confirmWrap && confirmBtn && cancelBtn),
        "hold banner renders resolution and confirmation controls"
      );

      resolveBtn.click();
      eq(confirmWrap.hidden, false, "clicking Mark Resolved reveals confirmation step");
      cancelBtn.click();
      eq(confirmWrap.hidden, true, "clicking Cancel hides confirmation step");

      // Confirming resolution calls POST /api/fulfillment/change-request, removes banner, and enables form
      resolveBtn.click();
      confirmBtn.click();
      await flushMicrotasks();

      eq(
        resolvePayloads.length,
        1,
        "confirming hold resolution posts to /api/fulfillment/change-request"
      );
      eq(resolvePayloads[0].id, "YL-CR-HOLD-1111", "hold resolution payload includes request id");
      eq(resolvePayloads[0].status, "resolved", "hold resolution payload includes status=resolved");
      eq(
        heldCard.querySelector(".order-fulfillment-hold"),
        null,
        "hold banner is removed after resolution without page reload"
      );
      eq(heldTracking.disabled, false, "tracking input enables after hold resolution");
      eq(heldSelect.disabled, false, "status select enables after hold resolution");
      eq(heldSubmit.disabled, false, "Mark Shipped button enables after hold resolution");

      // Now submitting the unlocked form succeeds
      heldCard.querySelector("form").submit();
      await flushMicrotasks();
      assert(
        fulfillPayloads.some((p) => p.payment_intent === "pi_held_0001"),
        "unlocked card submits POST /api/fulfill-order after hold resolution"
      );

      // Stale unheld card hitting 409 Conflict locks form, shows ref inline, and inserts hold banner
      const staleCard = cards[1];
      const staleTracking = staleCard.querySelector('input[name="tracking"]');
      const staleSelect = staleCard.querySelector('select[name="status"]');
      const staleSubmit = staleCard.querySelector('button[type="submit"]');
      const staleError = staleCard.querySelector(".card-error");

      eq(staleSubmit.disabled, false, "stale card starts unlocked before new hold arrives");
      staleCard.querySelector("form").submit();
      await flushMicrotasks();

      assert(
        staleError &&
          staleError.hidden === false &&
          staleError.textContent.includes("YL-CR-LATE-2222"),
        "409 conflict displays active request reference inline in .card-error"
      );
      eq(staleTracking.disabled, true, "409 conflict locks tracking input");
      eq(staleSelect.disabled, true, "409 conflict locks status select");
      eq(staleSubmit.disabled, true, "409 conflict locks Mark Shipped button");
      const injectedBanner = staleCard.querySelector(".order-fulfillment-hold");
      assert(
        Boolean(
          injectedBanner &&
          (injectedBanner.textContent.includes("YL-CR-LATE-2222") ||
            injectedBanner.innerHTML.includes("YL-CR-LATE-2222"))
        ),
        "409 conflict renders HOLD SHIPMENT banner with returned request details"
      );
    }

    // M12: Local Pickup & Gift / Hide Prices badges on packing slip and order card without pickup_market
    {
      const slipHtml = fulfillment.buildPackingSlipHtml({
        session_id: "cs_m12_slip",
        created: 1700000000,
        delivery: "pickup",
        is_gift_order: 1,
        hide_prices: 1,
        line_items_json: JSON.stringify([{ name: "Salve", quantity: 1 }])
      });
      assert(
        slipHtml.includes("Local Pickup") && !slipHtml.includes("Ship to Customer"),
        "M12: packing slip labels delivery=pickup as Local Pickup even without pickup_market"
      );
      assert(slipHtml.includes("Gift Order"), "M12: packing slip includes Gift Order flag");
      assert(slipHtml.includes("Hide Prices"), "M12: packing slip includes Hide Prices flag");

      const h = createFulfillmentHarness({
        initialToken: "gho_m12_tok",
        fetchImpl: async (url) => {
          if (String(url).includes("/api/unfulfilled-orders")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                orders: [
                  {
                    session_id: "cs_m12_card",
                    payment_intent: "pi_m12_card",
                    created: 1700000000,
                    amount_total: 2000,
                    currency: "usd",
                    status: "processing",
                    delivery: "pickup",
                    is_gift_order: 1,
                    hide_prices: 1,
                    email: "buyer@example.com",
                    line_items_json: JSON.stringify([{ name: "Salve", quantity: 1 }])
                  }
                ],
                truncated: false
              })
            };
          }
          return { ok: true, status: 200, json: async () => ({}) };
        }
      });
      h.els["fulfillment-toggle"].click();
      await flushMicrotasks();
      const cardText = h.els.app.textContent || "";
      assert(
        cardText.includes("Local Pickup") && !cardText.includes("Ship to Customer"),
        "M12: order card shows Local Pickup badge when delivery=pickup without pickup_market"
      );
      assert(cardText.includes("Gift Order"), "M12: order card shows Gift Order badge");
      assert(cardText.includes("Hide Prices"), "M12: order card shows Hide Prices badge");
    }

    // Window global hygiene: admin/fulfillment.js does not attach unused window.YL_ADMIN_FULFILLMENT
    {
      const h = createFulfillmentHarness({});
      eq(
        Object.hasOwn(h.mockWin, "YL_ADMIN_FULFILLMENT"),
        false,
        "admin/fulfillment.js does not attach unused window.YL_ADMIN_FULFILLMENT"
      );
      eq(
        h.mockWin.YL_ADMIN_FULFILLMENT,
        undefined,
        "window.YL_ADMIN_FULFILLMENT remains undefined in browser runtime"
      );
      assert(
        typeof fulfillment.sanitizeCsvCell === "function" &&
          typeof fulfillment.ordersToCsv === "function" &&
          typeof fulfillment.buildPackingSlipHtml === "function" &&
          typeof fulfillment.buildMarketPrepSheetHtml === "function",
        "admin/fulfillment.js retains module.exports helpers for Node consumers"
      );
    }

    // Product Q&A tab: card markup, accessible label linkage, hidden filter bar, and workspace summary sync
    {
      assert(
        /aria-label="Orders, inventory, and product Q&amp;A views"/.test(adminHtml),
        "admin/index.html .fulfillment-tabs aria-label includes product Q&A"
      );
      assert(
        adminCss.includes(".fulfillment-workspace .fulfillment-qa-answer") &&
          adminCss.includes(".fulfillment-workspace .fulfillment-card-actions"),
        "admin/admin.css defines .fulfillment-qa-answer and .fulfillment-card-actions styles"
      );

      let qaRows = [
        {
          id: "qa_1",
          productId: "magnesium-salve",
          askerName: "Morgan",
          status: "pending",
          question: "Is the scent strong?",
          answer: ""
        },
        {
          id: "qa_2",
          productId: "cleansing-spray",
          askerName: "Case",
          status: "published",
          question: "Safe for pillows?",
          answer: "Yes."
        }
      ];
      const h = createFulfillmentHarness({
        initialToken: "gho_qa_tok",
        fetchImpl: async (url) => {
          if (String(url).includes("/api/fulfillment/questions")) {
            return { ok: true, status: 200, json: async () => ({ questions: qaRows }) };
          }
          if (String(url).includes("/api/unfulfilled-orders")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                orders: [
                  {
                    session_id: "cs_q1",
                    status: "processing",
                    email: "a@example.com",
                    line_items_json: "[]"
                  },
                  {
                    session_id: "cs_q2",
                    status: "processing",
                    email: "b@example.com",
                    line_items_json: "[]"
                  }
                ]
              })
            };
          }
          return { ok: true, status: 200, json: async () => ({}) };
        }
      });
      h.els["fulfillment-toggle"].click();
      await flushMicrotasks();
      eq(
        h.els["fulfillment-filter-bar"].hidden,
        false,
        "Precondition: filter bar visible on To Ship with 2 orders"
      );

      h.tabQuestions.click();
      await flushMicrotasks();
      eq(
        h.els["fulfillment-filter-bar"].hidden,
        true,
        "Product Q&A tab hides #fulfillment-filter-bar"
      );
      eq(
        h.els["fulfillment-status-chips"].hidden,
        true,
        "Product Q&A tab hides #fulfillment-status-chips"
      );
      eq(
        h.els["inventory-filter-chips"].hidden,
        true,
        "Product Q&A tab hides #inventory-filter-chips"
      );
      eq(h.els["inventory-print-prep"].hidden, true, "Product Q&A tab hides #inventory-print-prep");
      eq(
        h.els["fulfillment-export-csv"].hidden,
        true,
        "Product Q&A tab hides #fulfillment-export-csv"
      );
      assert(
        h.els["fulfillment-workspace-summary"].textContent.startsWith("2 product questions"),
        "Product Q&A tab updates #fulfillment-workspace-summary with question count"
      );
      const qaHtml = h.els.app.innerHTML || "";
      assert(
        qaHtml.includes('class="card fulfillment-qa-card"') &&
          qaHtml.includes('class="card-header"') &&
          qaHtml.includes('class="card-body"') &&
          qaHtml.includes("order-status-badge--shipped") &&
          qaHtml.includes('class="fulfillment-card-actions"'),
        "Product Q&A renders .card, .card-header, .card-body, status badge, and .fulfillment-card-actions"
      );
      const labelMatch = qaHtml.match(/<label[^>]*for="([^"]+)"[^>]*>Answer for Morgan<\/label>/);
      assert(
        Boolean(labelMatch && qaHtml.includes(`id="${labelMatch[1]}"`)),
        "Product Q&A links <label for> to <textarea id> for Morgan"
      );

      qaRows = [];
      h.els["fulfillment-refresh"].click();
      await flushMicrotasks();
      eq(
        h.els["fulfillment-filter-bar"].hidden,
        true,
        "Empty Product Q&A list keeps #fulfillment-filter-bar hidden"
      );
      assert(
        h.els["fulfillment-workspace-summary"].textContent.startsWith("No product questions yet"),
        "Empty Product Q&A list updates #fulfillment-workspace-summary"
      );
    }

    // Order claims accessibility: CSS contracts (focus-visible, theme tokens, note wrapping) & focus restoration
    {
      assert(
        /\.fulfillment-workspace\s+\.fulfillment-form\s+input:focus-visible,\s*\.fulfillment-workspace\s+\.fulfillment-form\s+select:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--fw-focus-ring\)/.test(
          adminCss
        ),
        "admin/admin.css defines :focus-visible outline using --fw-focus-ring on .fulfillment-form input and select"
      );
      assert(
        /\.fulfillment-workspace\s+\.order-claim-note-input:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--fw-focus-ring\)/.test(
          adminCss
        ),
        "admin/admin.css defines :focus-visible outline using --fw-focus-ring on .order-claim-note-input"
      );
      assert(
        /\.fulfillment-workspace\s+\.order-claim-status-pill\[data-claim-status="resolved"\],\s*\.fulfillment-workspace\s+\.order-claim-status-pill\[data-claim-status="closed"\]\s*\{[^}]*background:\s*var\(--fw-success-bg\);[^}]*border-color:\s*var\(--fw-success-ink\);[^}]*color:\s*var\(--fw-success-ink\);/.test(
          adminCss
        ) && !adminCss.includes("rgba(47, 79, 57, 0.22)"),
        "admin/admin.css uses --fw-success-bg and --fw-success-ink tokens for resolved and closed claim pills"
      );
      const claimNoteRule = adminCss.match(
        /\.fulfillment-workspace\s+\.order-claim-customer-note,\s*\.fulfillment-workspace\s+\.order-claim-resolution-note\s*\{([^}]*)\}/
      );
      assert(
        Boolean(claimNoteRule) &&
          /overflow-wrap:\s*anywhere;/.test(claimNoteRule[1]) &&
          !/word-break:\s*break-word/.test(claimNoteRule[1]),
        "admin/admin.css wraps long claim customer and resolution notes with overflow-wrap: anywhere without deprecated word-break: break-word"
      );

      // 1) Non-closing update (submitted -> under_review): restores focus to first enabled .order-claim-btn even if disabling confirmBtn dropped activeElement to document.body
      {
        const h = createFulfillmentHarness({
          initialToken: "gho_claim_focus_1",
          fetchImpl: async (url, init) => {
            if (String(url).includes("/api/unfulfilled-orders")) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  orders: [
                    {
                      session_id: "cs_claim_1",
                      status: "processing",
                      email: "buyer@example.com",
                      line_items_json: "[]",
                      claims: [
                        {
                          id: "clm_focus_1",
                          claim_type: "damaged",
                          resolution: "replacement",
                          status: "submitted",
                          notes: "Box arrived crushed."
                        }
                      ]
                    }
                  ]
                })
              };
            }
            if (String(url).includes("/api/fulfillment/claim")) {
              const body = JSON.parse(init.body || "{}");
              // Simulate browser dropping focus to document.body when confirmBtn was disabled
              h.mockDoc.activeElement = h.mockDoc.body;
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  claim: {
                    id: body.id,
                    claim_type: "damaged",
                    resolution: "replacement",
                    status: body.status,
                    resolution_note: body.resolution_note || ""
                  }
                })
              };
            }
            return { ok: true, status: 200, json: async () => ({}) };
          }
        });
        h.els["fulfillment-toggle"].click();
        await flushMicrotasks();

        const reviewBtn = h.els.app.querySelector('[data-claim-action="under_review"]');
        assert(Boolean(reviewBtn), "claim focus test renders Under Review action button");
        reviewBtn.click();
        const confirmBtn = h.els.app.querySelector(".order-claim-confirm-btn");
        eq(
          h.mockDoc.activeElement,
          confirmBtn,
          "clicking claim action focuses confirm button before save"
        );
        confirmBtn.click();
        await flushMicrotasks();

        const updatedItem = h.els.app.querySelector(".order-claim-item");
        const firstEnabledBtn = updatedItem.querySelector(".order-claim-btn:not([disabled])");
        assert(
          Boolean(firstEnabledBtn) && h.mockDoc.activeElement === firstEnabledBtn,
          "non-closing claim update restores focus to first enabled .order-claim-btn inside replacement row"
        );
      }

      // 2) Closing update (200 resolved): sets tabindex="-1" and focuses .order-claim-status-pill
      {
        const h = createFulfillmentHarness({
          initialToken: "gho_claim_focus_2",
          fetchImpl: async (url, init) => {
            if (String(url).includes("/api/unfulfilled-orders")) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  orders: [
                    {
                      session_id: "cs_claim_2",
                      status: "processing",
                      email: "buyer@example.com",
                      line_items_json: "[]",
                      claims: [
                        {
                          id: "clm_focus_2",
                          claim_type: "damaged",
                          resolution: "replacement",
                          status: "submitted",
                          notes: "Broken seal."
                        }
                      ]
                    }
                  ]
                })
              };
            }
            if (String(url).includes("/api/fulfillment/claim")) {
              const body = JSON.parse(init.body || "{}");
              h.mockDoc.activeElement = h.mockDoc.body;
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  claim: {
                    id: body.id,
                    claim_type: "damaged",
                    resolution: "replacement",
                    status: "resolved",
                    resolution_note: "Replacement shipped."
                  }
                })
              };
            }
            return { ok: true, status: 200, json: async () => ({}) };
          }
        });
        h.els["fulfillment-toggle"].click();
        await flushMicrotasks();

        const resolveBtn = h.els.app.querySelector('[data-claim-action="resolved"]');
        resolveBtn.click();
        h.els.app.querySelector(".order-claim-confirm-btn").click();
        await flushMicrotasks();

        const updatedItem = h.els.app.querySelector(".order-claim-item");
        const pill = updatedItem.querySelector(".order-claim-status-pill");
        assert(
          Boolean(pill) &&
            pill.getAttribute("tabindex") === "-1" &&
            h.mockDoc.activeElement === pill,
          "closing claim update sets tabindex='-1' and focuses .order-claim-status-pill"
        );
      }

      // 3) 409 already-closed response: sets tabindex="-1" and focuses .order-claim-status-pill
      {
        const h = createFulfillmentHarness({
          initialToken: "gho_claim_focus_3",
          fetchImpl: async (url) => {
            if (String(url).includes("/api/unfulfilled-orders")) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  orders: [
                    {
                      session_id: "cs_claim_3",
                      status: "processing",
                      email: "buyer@example.com",
                      line_items_json: "[]",
                      claims: [
                        {
                          id: "clm_focus_3",
                          claim_type: "damaged",
                          resolution: "refund",
                          status: "submitted",
                          notes: "Leaked."
                        }
                      ]
                    }
                  ]
                })
              };
            }
            if (String(url).includes("/api/fulfillment/claim")) {
              h.mockDoc.activeElement = h.mockDoc.body;
              return {
                ok: false,
                status: 409,
                json: async () => ({
                  error: "Claim already closed",
                  claim: {
                    id: "clm_focus_3",
                    claim_type: "damaged",
                    resolution: "refund",
                    status: "closed",
                    resolution_note: "Closed in another tab."
                  }
                })
              };
            }
            return { ok: true, status: 200, json: async () => ({}) };
          }
        });
        h.els["fulfillment-toggle"].click();
        await flushMicrotasks();

        h.els.app.querySelector('[data-claim-action="resolved"]').click();
        h.els.app.querySelector(".order-claim-confirm-btn").click();
        await flushMicrotasks();

        const updatedItem = h.els.app.querySelector(".order-claim-item");
        const pill = updatedItem.querySelector(".order-claim-status-pill");
        assert(
          Boolean(pill) &&
            pill.getAttribute("tabindex") === "-1" &&
            h.mockDoc.activeElement === pill,
          "409 already-closed claim response sets tabindex='-1' and focuses .order-claim-status-pill"
        );
      }

      // 4) Does not steal focus if user moved focus to another control while request was in flight
      {
        const h = createFulfillmentHarness({
          initialToken: "gho_claim_focus_4",
          fetchImpl: async (url, init) => {
            if (String(url).includes("/api/unfulfilled-orders")) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  orders: [
                    {
                      session_id: "cs_claim_4",
                      status: "processing",
                      email: "buyer@example.com",
                      line_items_json: "[]",
                      claims: [
                        {
                          id: "clm_focus_4",
                          claim_type: "damaged",
                          resolution: "replacement",
                          status: "submitted",
                          notes: "Cracked lid."
                        }
                      ]
                    }
                  ]
                })
              };
            }
            if (String(url).includes("/api/fulfillment/claim")) {
              const body = JSON.parse(init.body || "{}");
              // User moved focus to the search filter input while request was in flight
              h.els["fulfillment-filter"].focus();
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  claim: {
                    id: body.id,
                    claim_type: "damaged",
                    resolution: "replacement",
                    status: "resolved",
                    resolution_note: "Done."
                  }
                })
              };
            }
            return { ok: true, status: 200, json: async () => ({}) };
          }
        });
        h.els["fulfillment-toggle"].click();
        await flushMicrotasks();

        h.els.app.querySelector('[data-claim-action="resolved"]').click();
        h.els.app.querySelector(".order-claim-confirm-btn").click();
        await flushMicrotasks();

        eq(
          h.mockDoc.activeElement,
          h.els["fulfillment-filter"],
          "replaceWithUpdatedClaim does not steal focus when user focused another control during save"
        );
      }

      // 5) Claim items rendering, exchange requestedVariant callout, XSS safety, and empty-items omission
      {
        const h = createFulfillmentHarness({
          initialToken: "gho_claim_items_1",
          fetchImpl: async (url) => {
            if (String(url).includes("/api/unfulfilled-orders")) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  orders: [
                    {
                      session_id: "cs_claim_items_1",
                      status: "processing",
                      email: "buyer@example.com",
                      line_items_json: "[]",
                      claims: [
                        {
                          id: "YL-RC-EXCH-1001",
                          claim_type: "exchange",
                          resolution: "replacement",
                          status: "submitted",
                          notes: "Need larger size.",
                          items: [
                            {
                              name: "Appalachian Pine Salve",
                              variant: "2 oz Tin",
                              quantity: 2,
                              requestedVariant: "4 oz Jar"
                            },
                            {
                              name: "Cedar Soap",
                              variant: "",
                              quantity: 1,
                              requestedVariant: "   "
                            }
                          ]
                        },
                        {
                          id: "YL-RC-DMG-1002",
                          claim_type: "damaged",
                          resolution: "refund",
                          status: "resolved",
                          notes: "Cracked lid.",
                          resolution_note: "Refunded.",
                          items: [
                            {
                              name: "<img src=x onerror=alert(1)> Bath Soak",
                              variant: "<b>Lavender</b>",
                              quantity: 1,
                              requestedVariant: "Should Not Render On Non-Exchange"
                            }
                          ]
                        },
                        {
                          id: "YL-RC-XSS-1003",
                          claim_type: "exchange",
                          resolution: "replacement",
                          status: "submitted",
                          notes: "",
                          items: [
                            {
                              name: "Lip Balm",
                              variant: "Mint",
                              quantity: 1,
                              requestedVariant: '<script>alert("xss")</script>'
                            }
                          ]
                        },
                        {
                          id: "YL-RC-EMPTY-1004",
                          claim_type: "wrong_item",
                          resolution: "replacement",
                          status: "submitted",
                          notes: "No items array.",
                          items: []
                        }
                      ]
                    }
                  ]
                })
              };
            }
            return { ok: true, status: 200, json: async () => ({}) };
          }
        });
        h.els["fulfillment-toggle"].click();
        await flushMicrotasks();

        const claimRows = h.els.app.querySelectorAll(".order-claim-item");
        eq(claimRows.length, 4, "renders all four claim rows for claim.items tests");

        // Open exchange claim: shows .order-claim-items-list right after .order-claim-head
        const exchRow = claimRows[0];
        const exchList = exchRow.querySelector(".order-claim-items-list");
        assert(Boolean(exchList), "exchange claim renders .order-claim-items-list");
        eq(
          exchRow.children[0].className,
          "order-claim-head",
          "claim head remains first child of .order-claim-item"
        );
        eq(
          exchRow.children[1],
          exchList,
          ".order-claim-items-list is inserted immediately after .order-claim-head"
        );
        const exchEntries = exchList.querySelectorAll("li");
        eq(exchEntries.length, 2, "exchange claim renders one <li> per claimed item");
        assert(
          exchEntries[0].textContent.includes("Appalachian Pine Salve (2 oz Tin) × 2"),
          "claim item displays name, original variant, and quantity"
        );
        const exchCallout = exchEntries[0].querySelector(".order-claim-item-exchange");
        assert(Boolean(exchCallout), "exchange item with requestedVariant renders callout");
        eq(
          exchCallout.textContent,
          "-> Requested: 4 oz Jar",
          "exchange callout displays '-> Requested: <requestedVariant>'"
        );
        eq(
          exchEntries[1].querySelector(".order-claim-item-exchange"),
          null,
          "exchange item with blank requestedVariant omits .order-claim-item-exchange"
        );

        // Closed non-exchange claim: still renders items, omits exchange callout, and escapes HTML via textContent
        const dmgRow = claimRows[1];
        const dmgList = dmgRow.querySelector(".order-claim-items-list");
        assert(Boolean(dmgList), "closed claim still renders .order-claim-items-list");
        eq(
          dmgList.querySelector(".order-claim-item-exchange"),
          null,
          "non-exchange claim omits .order-claim-item-exchange even if requestedVariant is present"
        );
        eq(
          dmgList.querySelector("img"),
          null,
          "HTML in claim item name is not parsed as DOM elements (XSS safe)"
        );
        eq(
          dmgList.querySelector("b"),
          null,
          "HTML in claim item variant is not parsed as DOM elements (XSS safe)"
        );
        assert(
          dmgList.textContent.includes("<img src=x onerror=alert(1)> Bath Soak (<b>Lavender</b>)"),
          "claim item name and variant render literal text safely via textContent"
        );

        // Exchange claim with script tag in requestedVariant: rendered as literal text, no <script> node
        const xssRow = claimRows[2];
        const xssCallout = xssRow.querySelector(".order-claim-item-exchange");
        assert(Boolean(xssCallout), "XSS exchange claim renders exchange callout");
        eq(
          xssCallout.querySelector("script"),
          null,
          "script tag in requestedVariant is not injected as DOM element"
        );
        eq(
          xssCallout.textContent,
          '-> Requested: <script>alert("xss")</script>',
          "requestedVariant renders literal text via textContent"
        );

        // Empty items array: omits .order-claim-items-list cleanly
        const emptyRow = claimRows[3];
        eq(
          emptyRow.querySelector(".order-claim-items-list"),
          null,
          "claim with empty items array omits .order-claim-items-list"
        );
      }

      // 6) Hold banner resolution_note input, buyer email confirmation warning, disable/re-enable on error, and live-region email status
      {
        const cases = [
          {
            label: "email_sent=true",
            action: "resolved",
            note: "  Updated shipping address to Apt 4B  ",
            response: { ok: true, email_sent: true },
            expectLive: "Buyer email sent."
          },
          {
            label: "email_skipped_reason=no_email",
            action: "rejected",
            note: "Order already packed",
            response: { ok: true, email_sent: false, email_skipped_reason: "no_email" },
            expectLive: "Buyer email not sent (no buyer email on file)."
          },
          {
            label: "email_skipped_reason=suppressed",
            action: "resolved",
            note: "",
            response: { ok: true, email_sent: false, email_skipped_reason: "suppressed" },
            expectLive: "Buyer email not sent (recipient address suppressed)."
          },
          {
            label: "unknown email_skipped_reason",
            action: "resolved",
            note: "Handled via phone",
            response: { ok: true, email_sent: false, email_skipped_reason: "custom_provider_hold" },
            expectLive: "Buyer email not sent (custom_provider_hold)."
          }
        ];

        for (const tc of cases) {
          const postedPayloads = [];
          let failOnce = tc.label === "email_sent=true";
          const h = createFulfillmentHarness({
            initialToken: "gho_hold_note_test",
            fetchImpl: async (url, init) => {
              if (String(url).includes("/api/unfulfilled-orders")) {
                return {
                  ok: true,
                  status: 200,
                  json: async () => ({
                    orders: [
                      {
                        session_id: "cs_hold_note_1",
                        status: "processing",
                        email: "buyer@example.com",
                        line_items_json: "[]",
                        fulfillment_hold: true,
                        change_request: {
                          id: "YL-CR-NOTE-5555",
                          request_type: "edit_address",
                          status: "pending"
                        }
                      }
                    ]
                  })
                };
              }
              if (String(url).includes("/api/fulfillment/change-request")) {
                const body = JSON.parse((init && init.body) || "{}");
                postedPayloads.push(body);
                if (failOnce) {
                  failOnce = false;
                  return {
                    ok: false,
                    status: 500,
                    json: async () => ({ error: "Temporary server error" })
                  };
                }
                return {
                  ok: true,
                  status: 200,
                  json: async () => tc.response
                };
              }
              return { ok: true, status: 200, json: async () => ({}) };
            }
          });
          h.els["fulfillment-toggle"].click();
          await flushMicrotasks();

          const banner = h.els.app.querySelector(".order-fulfillment-hold");
          const noteInput = banner.querySelector(".order-hold-note-input");
          const noteLabel = banner.querySelector(".order-hold-note-label");
          assert(
            Boolean(noteInput && noteLabel && noteLabel.getAttribute("for") === noteInput.id),
            `[${tc.label}] hold banner renders .order-hold-note-input with matching label[for]`
          );
          eq(
            noteInput.getAttribute("maxlength"),
            "500",
            `[${tc.label}] hold resolution_note input enforces maxlength=500`
          );

          noteInput.value = tc.note;
          const actionBtn = banner.querySelector(`[data-hold-action="${tc.action}"]`);
          actionBtn.click();
          const confirmText = banner.querySelector(".order-hold-confirm-text");
          assert(
            confirmText && confirmText.textContent.toLowerCase().includes("email the buyer"),
            `[${tc.label}] hold confirmation prompt warns staff that confirming emails the buyer`
          );

          const confirmBtn = banner.querySelector(".order-hold-confirm-btn");
          if (tc.label === "email_sent=true") {
            // First attempt returns 500: noteInput must be disabled while saving and re-enabled on error
            confirmBtn.click();
            eq(noteInput.disabled, true, "hold note input disables while request is in flight");
            await flushMicrotasks();
            eq(noteInput.disabled, false, "hold note input re-enables after failed save");
            assert(
              Boolean(h.els.app.querySelector(".order-fulfillment-hold")),
              "hold banner remains visible after failed save"
            );
          }

          confirmBtn.click();
          await flushMicrotasks();

          const lastPayload = postedPayloads[postedPayloads.length - 1];
          eq(
            lastPayload.resolution_note,
            tc.note.trim(),
            `[${tc.label}] POST /api/fulfillment/change-request sends trimmed resolution_note`
          );
          eq(
            h.els.app.querySelector(".order-fulfillment-hold"),
            null,
            `[${tc.label}] hold banner is removed and card unlocks on HTTP 200`
          );
          assert(
            h.els["fulfillment-status-live"].textContent.includes(tc.expectLive),
            `[${tc.label}] live region reports buyer email status (${tc.expectLive}), got: ${h.els["fulfillment-status-live"].textContent}`
          );
        }
      }
    }

    // Pickup-ready flow: dropdown defaults, ready_for_pickup badge on To Ship, in-place re-render,
    // pickup hold labels, and immediate milestone email live announcement
    {
      const pickupFulfillPayloads = [];
      const pickupOrders = [
        {
          session_id: "cs_pickup_unready_01",
          payment_intent: "pi_pickup_unready_01",
          email: "market-buyer@example.com",
          created: 1764288000000,
          amount_total: 3200,
          currency: "usd",
          status: "processing",
          delivery: "pickup",
          pickup_market: "Landrum Farmers Market",
          line_items_json: JSON.stringify([{ name: "Moonlight Salve", quantity: 1 }])
        },
        {
          session_id: "cs_pickup_ready_02",
          payment_intent: "pi_pickup_ready_02",
          email: "ready-buyer@example.com",
          created: 1764288100000,
          amount_total: 2400,
          currency: "usd",
          status: "ready_for_pickup",
          delivery: "pickup",
          pickup_market: null,
          line_items_json: JSON.stringify([{ name: "Cedar Soak", quantity: 1 }])
        },
        {
          session_id: "cs_ship_standard_03",
          payment_intent: "pi_ship_standard_03",
          email: "ship-buyer@example.com",
          created: 1764288200000,
          amount_total: 4500,
          currency: "usd",
          status: "processing",
          delivery: "shipping",
          line_items_json: JSON.stringify([{ name: "Pine Tallow", quantity: 1 }])
        },
        {
          session_id: "cs_pickup_hold_04",
          payment_intent: "pi_pickup_hold_04",
          email: "resched-buyer@example.com",
          created: 1764288300000,
          amount_total: 1800,
          currency: "usd",
          status: "processing",
          delivery: "pickup",
          pickup_market: "Greenville Saturday Market",
          fulfillment_hold: true,
          change_request: {
            id: "YL-CR-PICKUP-4444",
            request_type: "reschedule_pickup",
            status: "pending",
            created_at: 1764288350
          },
          line_items_json: JSON.stringify([{ name: "Herb Balm", quantity: 1 }])
        },
        {
          session_id: "cs_pickup_hold_05",
          payment_intent: "pi_pickup_hold_05",
          email: "switch-buyer@example.com",
          created: 1764288400000,
          amount_total: 2100,
          currency: "usd",
          status: "ready_for_pickup",
          delivery: "pickup",
          pickup_market: "Greenville Saturday Market",
          fulfillment_hold: true,
          change_request: {
            id: "YL-CR-SWITCH-5555",
            request_type: "convert_to_shipping",
            status: "pending",
            created_at: 1764288450
          },
          line_items_json: JSON.stringify([{ name: "Tallow Bar", quantity: 1 }])
        }
      ];

      const h = createFulfillmentHarness({
        initialToken: "gho_pickup_ready_test_token",
        fetchImpl: async (url, init) => {
          const u = String(url);
          if (u.includes("/api/unfulfilled-orders") || u.includes("/api/fulfillment/orders")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ orders: pickupOrders, truncated: false, scope: "unfulfilled" })
            };
          }
          if (u === "/api/fulfill-order") {
            pickupFulfillPayloads.push(JSON.parse(init.body));
            return { ok: true, status: 200, json: async () => ({ success: true }) };
          }
          return { ok: true, status: 200, json: async () => ({}) };
        }
      });

      h.els["fulfillment-toggle"].click();
      await flushMicrotasks();

      const cards = h.els.app.querySelectorAll(".card");
      eq(cards.length, 5, "pickup-ready flow renders all 5 unfulfilled cards");
      eq(h.els["fulfillment-badge"].textContent, "5", "pending badge starts at 5");

      // Card 0: unready pickup order with pickup_market
      const unreadyCard = cards[0];
      const unreadySelect = unreadyCard.querySelector('select[name="status"]');
      const unreadyBtn = unreadyCard.querySelector('button[type="submit"]');
      assert(
        unreadyCard.innerHTML.includes("Pickup: Landrum Farmers Market"),
        "unready pickup card displays pickup_market pill"
      );
      assert(
        unreadyCard.innerHTML.includes('value="ready_for_pickup"'),
        "status select includes ready_for_pickup option"
      );
      eq(
        unreadySelect.value,
        "ready_for_pickup",
        "unready pickup order defaults status dropdown to ready_for_pickup"
      );
      eq(
        unreadyBtn.textContent,
        "Mark Ready for Pickup",
        "unready pickup order submit button defaults to Mark Ready for Pickup"
      );
      eq(
        unreadyCard.querySelector(".order-status-badge"),
        null,
        "processing card on To Ship tab does not render status badge"
      );

      // Card 1: already ready_for_pickup order with null pickup_market falls back to Local Pickup
      const readyCard = cards[1];
      const readySelect = readyCard.querySelector('select[name="status"]');
      const readyBtn = readyCard.querySelector('button[type="submit"]');
      const readyBadge = readyCard.querySelector(".order-status-badge--ready");
      assert(
        readyCard.innerHTML.includes("Local Pickup"),
        "null pickup_market pickup order falls back to Local Pickup pill"
      );
      assert(
        Boolean(readyBadge) && readyBadge.textContent.trim() === "Ready for Pickup",
        "ready_for_pickup card shows Ready for Pickup badge on To Ship tab"
      );
      eq(
        readySelect.value,
        "fulfilled",
        "ready_for_pickup order defaults status dropdown to fulfilled"
      );
      eq(
        readyBtn.textContent,
        "Mark Fulfilled",
        "ready_for_pickup order submit button defaults to Mark Fulfilled"
      );

      // Card 2: standard shipping order still defaults to shipped
      const shipCard = cards[2];
      eq(
        shipCard.querySelector('select[name="status"]').value,
        "shipped",
        "shipping order keeps shipped as default status"
      );
      eq(
        shipCard.querySelector('button[type="submit"]').textContent,
        "Mark Shipped",
        "shipping order submit button defaults to Mark Shipped"
      );

      // Cards 3 & 4: pickup hold banners render specific pickup hold labels
      const reschedBanner = cards[3].querySelector(".order-fulfillment-hold");
      const switchBanner = cards[4].querySelector(".order-fulfillment-hold");
      assert(
        Boolean(reschedBanner) &&
          (reschedBanner.textContent.includes("Pickup reschedule requested") ||
            reschedBanner.innerHTML.includes("Pickup reschedule requested")),
        "reschedule_pickup hold banner renders Pickup reschedule requested"
      );
      assert(
        Boolean(switchBanner) &&
          (switchBanner.textContent.includes("Switch to shipping requested") ||
            switchBanner.innerHTML.includes("Switch to shipping requested")),
        "convert_to_shipping hold banner renders Switch to shipping requested"
      );

      // Submitting unready pickup order as ready_for_pickup keeps card in place on To Ship tab,
      // updates badge and default action, preserves pending count, and announces immediate email
      unreadyCard.querySelector("form").submit();
      await flushMicrotasks();

      eq(pickupFulfillPayloads.length, 1, "submitting ready_for_pickup calls /api/fulfill-order");
      eq(
        pickupFulfillPayloads[0].status,
        "ready_for_pickup",
        "fulfill payload sends status=ready_for_pickup"
      );
      const liveText = h.els["fulfillment-status-live"].textContent;
      assert(
        liveText.includes("Ready for Pickup") && !liveText.toLowerCase().includes("hourly sweep"),
        `live announcement uses Ready for Pickup and omits stale hourly sweep copy, got: ${liveText}`
      );
      const updatedCards = h.els.app.querySelectorAll(".card");
      eq(
        updatedCards.length,
        5,
        "marking ready_for_pickup on To Ship tab keeps card in place instead of removing it"
      );
      eq(
        h.els["fulfillment-badge"].textContent,
        "5",
        "pending badge count stays unchanged when transitioning processing -> ready_for_pickup"
      );
      const replacedCard = updatedCards[0];
      assert(
        Boolean(replacedCard.querySelector(".order-status-badge--ready")),
        "in-place re-rendered card displays .order-status-badge--ready"
      );
      eq(
        replacedCard.querySelector('select[name="status"]').value,
        "fulfilled",
        "in-place re-rendered card advances default status to fulfilled"
      );
      eq(
        replacedCard.querySelector('button[type="submit"]').textContent,
        "Mark Fulfilled",
        "in-place re-rendered card updates submit button to Mark Fulfilled"
      );
      assert(
        Boolean(h.mockDoc.activeElement && replacedCard.contains(h.mockDoc.activeElement)),
        "in-place re-render preserves focus inside the updated card"
      );

      // Pickup hold resolution: market input, payload, and post-resolution card sync
      const crPayloads = [];
      let nextCrResponse = null;
      const holdOrders = [
        {
          session_id: "cs_resched_update_01",
          payment_intent: "pi_resched_update_01",
          email: "resched-new@example.com",
          created: 1764289100000,
          amount_total: 1800,
          currency: "usd",
          status: "processing",
          delivery: "pickup",
          pickup_market: "Greenville Saturday Market",
          fulfillment_hold: true,
          change_request: {
            id: "YL-CR-RESCHED-01",
            request_type: "reschedule_pickup",
            status: "pending",
            created_at: 1764289150
          },
          line_items_json: JSON.stringify([{ name: "Herb Balm", quantity: 1 }])
        },
        {
          session_id: "cs_convert_ship_02",
          payment_intent: "pi_convert_ship_02",
          email: "convert-ship@example.com",
          created: 1764289200000,
          amount_total: 2400,
          currency: "usd",
          status: "ready_for_pickup",
          delivery: "pickup",
          pickup_market: "Landrum Farmers Market",
          fulfillment_hold: true,
          change_request: {
            id: "YL-CR-SWITCH-02",
            request_type: "convert_to_shipping",
            status: "pending",
            created_at: 1764289250
          },
          line_items_json: JSON.stringify([{ name: "Tallow Bar", quantity: 1 }])
        },
        {
          session_id: "cs_resched_decline_03",
          payment_intent: "pi_resched_decline_03",
          email: "resched-decline@example.com",
          created: 1764289300000,
          amount_total: 1900,
          currency: "usd",
          status: "processing",
          delivery: "pickup",
          pickup_market: "Spartanburg Market",
          fulfillment_hold: true,
          change_request: {
            id: "YL-CR-RESCHED-03",
            request_type: "reschedule_pickup",
            status: "pending",
            created_at: 1764289350
          },
          line_items_json: JSON.stringify([{ name: "Pine Salve", quantity: 1 }])
        },
        {
          session_id: "cs_resched_blank_04",
          payment_intent: "pi_resched_blank_04",
          email: "resched-blank@example.com",
          created: 1764289400000,
          amount_total: 1700,
          currency: "usd",
          status: "processing",
          delivery: "pickup",
          pickup_market: "Tryon Market",
          fulfillment_hold: true,
          change_request: {
            id: "YL-CR-RESCHED-04",
            request_type: "reschedule_pickup",
            status: "pending",
            created_at: 1764289450
          },
          line_items_json: JSON.stringify([{ name: "Cedar Oil", quantity: 1 }])
        },
        {
          session_id: "cs_convert_closed_05",
          payment_intent: "pi_convert_closed_05",
          email: "convert-closed@example.com",
          created: 1764289500000,
          amount_total: 2200,
          currency: "usd",
          status: "ready_for_pickup",
          delivery: "pickup",
          pickup_market: "Asheville Market",
          fulfillment_hold: true,
          change_request: {
            id: "YL-CR-SWITCH-05",
            request_type: "convert_to_shipping",
            status: "pending",
            created_at: 1764289550
          },
          line_items_json: JSON.stringify([{ name: "Bath Soak", quantity: 1 }])
        }
      ];

      const hHold = createFulfillmentHarness({
        initialToken: "gho_pickup_hold_sync_token",
        fetchImpl: async (url, init) => {
          const u = String(url);
          if (u.includes("/api/unfulfilled-orders") || u.includes("/api/fulfillment/orders")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({ orders: holdOrders, truncated: false, scope: "unfulfilled" })
            };
          }
          if (u === "/api/fulfillment/change-request") {
            crPayloads.push(JSON.parse(init.body));
            if (nextCrResponse) {
              const resp = nextCrResponse;
              nextCrResponse = null;
              return resp;
            }
            return { ok: true, status: 200, json: async () => ({ ok: true, email_sent: true }) };
          }
          return { ok: true, status: 200, json: async () => ({}) };
        }
      });

      hHold.els["fulfillment-toggle"].click();
      await flushMicrotasks();

      const holdCards = hHold.els.app.querySelectorAll(".card");
      eq(holdCards.length, 5, "pickup hold sync suite renders all 5 cards");

      // 1. Verify market input renders only on reschedule_pickup holds with maxlength=160 & matching label
      const reschedMarketInput = holdCards[0].querySelector(".order-hold-market-input");
      const reschedLabels = holdCards[0].querySelectorAll(".order-hold-note-label");
      const matchingMarketLabel = Array.from(reschedLabels).find(
        (lbl) => lbl.getAttribute("for") === (reschedMarketInput && reschedMarketInput.id)
      );
      assert(
        Boolean(
          reschedMarketInput &&
          reschedMarketInput.getAttribute("maxlength") === "160" &&
          matchingMarketLabel
        ),
        "reschedule_pickup hold renders .order-hold-market-input with maxlength=160 and matching label[for]"
      );
      eq(
        holdCards[1].querySelector(".order-hold-market-input"),
        null,
        "convert_to_shipping hold does not render .order-hold-market-input"
      );

      // 2. Request failure re-enables .order-hold-market-input
      reschedMarketInput.value = "  Travelers Rest Market  ";
      nextCrResponse = {
        ok: false,
        status: 500,
        json: async () => ({ error: "Temporary failure" })
      };
      holdCards[0].querySelector('[data-hold-action="resolved"]').click();
      holdCards[0].querySelector(".order-hold-confirm-btn").click();
      await flushMicrotasks();
      eq(reschedMarketInput.disabled, false, "request failure re-enables .order-hold-market-input");

      // 3. Resolving reschedule_pickup with a new pickup_market sends it and re-renders card
      holdCards[0].querySelector(".order-hold-confirm-btn").click();
      await flushMicrotasks();

      eq(
        crPayloads[1].pickup_market,
        "Travelers Rest Market",
        "resolved reschedule_pickup sends trimmed pickup_market in payload"
      );
      const afterReschedCard = hHold.els.app.querySelectorAll(".card")[0];
      eq(
        afterReschedCard.querySelector(".order-fulfillment-hold"),
        null,
        "resolved reschedule_pickup removes hold banner"
      );
      assert(
        afterReschedCard.innerHTML.includes("Pickup: Travelers Rest Market") &&
          !afterReschedCard.innerHTML.includes("Greenville Saturday Market"),
        "resolved reschedule_pickup re-renders card with updated pickup_market pill"
      );
      assert(
        String(afterReschedCard.getAttribute("data-search") || "").includes(
          "Travelers Rest Market"
        ) &&
          !String(afterReschedCard.getAttribute("data-search") || "").includes(
            "Greenville Saturday Market"
          ),
        "resolved reschedule_pickup updates card data-search with new market"
      );
      eq(
        afterReschedCard.querySelector('select[name="status"]').value,
        "ready_for_pickup",
        "resolved reschedule_pickup preserves ready_for_pickup default status"
      );
      eq(
        holdOrders[0].pickup_market,
        "Travelers Rest Market",
        "resolved reschedule_pickup updates cached order pickup_market"
      );

      // 4. Resolving convert_to_shipping on a ready_for_pickup order switches card to shipped without Pickup pill
      const convertCard = hHold.els.app.querySelectorAll(".card")[1];
      convertCard.querySelector('[data-hold-action="resolved"]').click();
      convertCard.querySelector(".order-hold-confirm-btn").click();
      await flushMicrotasks();

      eq(
        Object.hasOwn(crPayloads[2], "pickup_market"),
        false,
        "resolved convert_to_shipping omits pickup_market from payload"
      );
      const afterConvertCard = hHold.els.app.querySelectorAll(".card")[1];
      eq(
        afterConvertCard.querySelector(".order-fulfillment-hold"),
        null,
        "resolved convert_to_shipping removes hold banner"
      );
      assert(
        !afterConvertCard.innerHTML.includes("Pickup:") &&
          !afterConvertCard.innerHTML.includes("Local Pickup"),
        "resolved convert_to_shipping removes Pickup pill from re-rendered card"
      );
      eq(
        afterConvertCard.querySelector('select[name="status"]').value,
        "shipped",
        "resolved convert_to_shipping defaults ready_for_pickup order to shipped"
      );
      eq(
        afterConvertCard.querySelector('button[type="submit"]').textContent,
        "Mark Shipped",
        "resolved convert_to_shipping updates submit button to Mark Shipped"
      );
      eq(holdOrders[1].delivery, "ship", "resolved convert_to_shipping sets cached delivery=ship");
      eq(
        holdOrders[1].pickup_market,
        null,
        "resolved convert_to_shipping clears cached pickup_market"
      );
      assert(
        Boolean(
          hHold.mockDoc.activeElement && afterConvertCard.contains(hHold.mockDoc.activeElement)
        ),
        "resolved convert_to_shipping restores focus inside re-rendered card"
      );

      // 5. Declining reschedule_pickup omits pickup_market and does not mutate delivery/pickup_market
      const declineCard = hHold.els.app.querySelectorAll(".card")[2];
      declineCard.querySelector(".order-hold-market-input").value = "Should Not Persist Market";
      declineCard.querySelector('[data-hold-action="rejected"]').click();
      declineCard.querySelector(".order-hold-confirm-btn").click();
      await flushMicrotasks();

      eq(
        Object.hasOwn(crPayloads[3], "pickup_market"),
        false,
        "declined reschedule_pickup omits pickup_market from payload"
      );
      eq(
        holdOrders[2].pickup_market,
        "Spartanburg Market",
        "declined reschedule_pickup preserves existing pickup_market"
      );
      assert(
        hHold.els.app.querySelectorAll(".card")[2].innerHTML.includes("Pickup: Spartanburg Market"),
        "declined reschedule_pickup keeps original Pickup pill"
      );

      // 6. Resolving reschedule_pickup with blank market omits pickup_market and keeps existing market
      const blankCard = hHold.els.app.querySelectorAll(".card")[3];
      blankCard.querySelector(".order-hold-market-input").value = "   ";
      blankCard.querySelector('[data-hold-action="resolved"]').click();
      blankCard.querySelector(".order-hold-confirm-btn").click();
      await flushMicrotasks();

      eq(
        Object.hasOwn(crPayloads[4], "pickup_market"),
        false,
        "blank market resolution omits pickup_market from payload"
      );
      eq(
        holdOrders[3].pickup_market,
        "Tryon Market",
        "blank market resolution keeps existing pickup_market unchanged"
      );

      // 7. 409 already_closed unlocks without mutating delivery or pickup_market
      const closedCard = hHold.els.app.querySelectorAll(".card")[4];
      nextCrResponse = {
        ok: false,
        status: 409,
        json: async () => ({ code: "already_closed", error: "Already closed" })
      };
      closedCard.querySelector('[data-hold-action="resolved"]').click();
      closedCard.querySelector(".order-hold-confirm-btn").click();
      await flushMicrotasks();

      eq(holdOrders[4].delivery, "pickup", "409 already_closed does not mutate order.delivery");
      eq(
        holdOrders[4].pickup_market,
        "Asheville Market",
        "409 already_closed does not mutate order.pickup_market"
      );
      eq(
        hHold.els.app.querySelectorAll(".card")[4].querySelector(".order-fulfillment-hold"),
        null,
        "409 already_closed removes hold banner and unlocks card"
      );
    }
  }

  console.log(`\nadmin-ops.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

runSessionRecoveryTests().catch((err) => {
  console.error("admin-ops.test.js crashed:", err);
  process.exit(1);
});
