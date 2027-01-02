/**
 * @fileoverview Unit tests for assets/js/storefront-utils.js -- the shared UMD
 * utility script loaded before all storefront consumer scripts.
 *
 * Covers all twelve consolidated helpers, UMD browser/Node parity, canonical
 * unification of getLoyaltyConfig ("★") and escapeHtml (backticks), zero
 * duplicate implementations across the six consumers, HTML script load order,
 * and service-worker precaching.
 *
 * Run: node scripts/storefront-utils.test.js
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const storefrontUtils = require("../assets/js/storefront-utils.js");
const checkoutUtils = require("../assets/js/checkout-utils.js");
const cartMod = require("../assets/js/cart.js");
const cartOpsMod = require("../assets/js/cart-ops.js");
const utils = Object.assign({}, storefrontUtils, require("../assets/js/product-card-utils.js"));

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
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

const EXPECTED_HELPERS = [
  "getProductMap",
  "getIndividualProductMap",
  "todayInEastern",
  "getVolumePricingRules",
  "bundlePriceFor",
  "bundleMembersAvailable",
  "rootAbsImage",
  "getLoyaltyConfig",
  "loyaltyPointsForCents",
  "loyaltyPointsForPrice",
  "escapeHtml",
  "safeLinkUrl",
  "tr",
  "instagramPermalink",
  "readJsonWithFlag",
  "money",
  "siteFlagEnabled",
  "deltaForLabel",
  "loadModule",
  "ensureProductsDataLoaded",
  "showLazyLoadAlert",
  "postJson",
  "freeShipThreshold",
  "isOptionSoldOut",
  "isSoldOutProduct",
  "getCardFlag",
  "cardHasPicker",
  "cardDefaultOptionIndex",
  "cardDefaultOption",
  "normalizeVariantLabel",
  "resolveVariantSalePricing",
  "productQualifiesForVolumeRule",
  "getMatchingVolumeRule",
  "optionDelta",
  "discPrice",
  "prodImg"
];

const EXPECTED_CHECKOUT_HELPERS = [
  "loadStripeJs",
  "readCheckoutSessions",
  "readCheckoutSessionTokens",
  "rememberCheckoutSession"
];

const REMOVED_FROM_STOREFRONT_UTILS = [
  "promoCodePromptFor",
  "renderGiftOptionRow",
  "giftRecipientHtml",
  "loadStripeJs",
  "readCheckoutSessions",
  "readCheckoutSessionTokens",
  "rememberCheckoutSession",
  "formatLoyaltyBadgeText",
  "normalizeGiftCardCode",
  "pickupLabelFor",
  "getGiftWrapConfig",
  "isValidGiftEmail",
  "serverErrorCopy",
  "getStripePublishableKey",
  "loadCheckoutUtils"
];

console.log("Running storefront-utils.js unit tests...\n");

/* 1. Module exports & UMD browser global parity */
EXPECTED_HELPERS.forEach((name) => {
  assert(typeof utils[name] === "function", `module.exports exposes ${name}()`);
});
EXPECTED_CHECKOUT_HELPERS.forEach((name) => {
  assert(
    typeof checkoutUtils[name] === "function",
    `checkout-utils.js module.exports exposes ${name}()`
  );
});
REMOVED_FROM_STOREFRONT_UTILS.forEach((name) => {
  assert(
    storefrontUtils[name] === undefined,
    `storefront-utils.js no longer exposes moved helper ${name}`
  );
});

(function testBrowserUmd() {
  const src = fs.readFileSync(path.join(ROOT, "assets/js/storefront-utils.js"), "utf8");
  const cardSrc = fs.readFileSync(path.join(ROOT, "assets/js/product-card-utils.js"), "utf8");
  const coSrc = fs.readFileSync(path.join(ROOT, "assets/js/checkout-utils.js"), "utf8");
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: "storefront-utils.js" });
  vm.runInContext(cardSrc, sandbox, { filename: "product-card-utils.js" });
  vm.runInContext(coSrc, sandbox, { filename: "checkout-utils.js" });
  assert(
    sandbox.window.YL_CARD_UTILS && typeof sandbox.window.YL_CARD_UTILS === "object",
    "publishes window.YL_CARD_UTILS in browser"
  );
  assert(
    sandbox.window.YL_CHECKOUT_UTILS && typeof sandbox.window.YL_CHECKOUT_UTILS === "object",
    "publishes window.YL_CHECKOUT_UTILS in browser"
  );
  EXPECTED_CHECKOUT_HELPERS.forEach((name) => {
    assert(
      typeof sandbox.window.YL_CHECKOUT_UTILS[name] === "function",
      `window.YL_CHECKOUT_UTILS exposes ${name}()`
    );
  });
  const browserUtils = sandbox.window.YL_UTILS;
  assert(browserUtils && typeof browserUtils === "object", "publishes window.YL_UTILS in browser");
  EXPECTED_HELPERS.forEach((name) => {
    assert(
      browserUtils && typeof browserUtils[name] === "function",
      `window.YL_UTILS exposes ${name}()`
    );
  });
  eq(
    browserUtils.escapeHtml("<a title=\"x\" data-k='`'>&</a>"),
    utils.escapeHtml("<a title=\"x\" data-k='`'>&</a>"),
    "browser and Node escapeHtml match"
  );
  eq(
    browserUtils.instagramPermalink("https://www.instagram.com/p/DF12345/"),
    utils.instagramPermalink("https://www.instagram.com/p/DF12345/"),
    "browser and Node instagramPermalink match"
  );
})();

/* 2. escapeHtml (six-character table including backticks) */
eq(utils.escapeHtml(null), "", "escapeHtml(null) returns empty string");
eq(utils.escapeHtml(undefined), "", "escapeHtml(undefined) returns empty string");
eq(
  utils.escapeHtml("& < > \" ' `"),
  "&amp; &lt; &gt; &quot; &#39; &#96;",
  "escapeHtml escapes all six HTML/attribute characters including backticks"
);
eq(utils.escapeHtml(42), "42", "escapeHtml coerces numbers");

/* 3. safeLinkUrl */
eq(utils.safeLinkUrl(""), "", "safeLinkUrl empty returns empty");
eq(utils.safeLinkUrl(null), "", "safeLinkUrl null returns empty");
eq(utils.safeLinkUrl("https://example.com/a?b=1"), "https://example.com/a?b=1", "allows https");
eq(utils.safeLinkUrl("http://example.com"), "http://example.com", "allows http");
eq(utils.safeLinkUrl("mailto:hi@example.com"), "mailto:hi@example.com", "allows mailto");
eq(utils.safeLinkUrl("shop.html#salves"), "shop.html#salves", "allows relative URLs");
eq(utils.safeLinkUrl("javascript:alert(1)"), "", "rejects javascript: scheme");
eq(
  utils.safeLinkUrl("  java\tscript:alert(1)"),
  "",
  "strips whitespace/control chars before check"
);
eq(utils.safeLinkUrl("data:text/html,<script>1</script>"), "", "rejects data: scheme");

/* 3b. instagramPermalink */
eq(utils.instagramPermalink(""), "", "instagramPermalink empty returns empty");
eq(utils.instagramPermalink(null), "", "instagramPermalink null returns empty");
eq(
  utils.instagramPermalink("https://www.instagram.com/yallternativeliving"),
  "",
  "instagramPermalink rejects Instagram profile root URL"
);
eq(
  utils.instagramPermalink("https://instagram.com/yallternativeliving/"),
  "",
  "instagramPermalink rejects trailing-slash profile root URL"
);
eq(
  utils.instagramPermalink("http://www.instagram.com/p/DF12345/"),
  "",
  "instagramPermalink rejects non-https URL"
);
eq(
  utils.instagramPermalink("https://example.com/p/DF12345/"),
  "",
  "instagramPermalink rejects non-Instagram host"
);
eq(
  utils.instagramPermalink("https://www.instagram.com/p/"),
  "",
  "instagramPermalink rejects /p/ without shortcode"
);
eq(
  utils.instagramPermalink("javascript:alert(1)"),
  "",
  "instagramPermalink rejects javascript: scheme"
);
eq(
  utils.instagramPermalink("https://www.instagram.com/p/DF12345/"),
  "https://www.instagram.com/p/DF12345/",
  "instagramPermalink accepts https /p/ URL"
);
eq(
  utils.instagramPermalink("https://instagram.com/reel/DF99999?igsh=abc"),
  "https://instagram.com/reel/DF99999?igsh=abc",
  "instagramPermalink accepts https /reel/ URL with query"
);
eq(
  utils.instagramPermalink("https://www.instagram.com/tv/XYZ_12-3/"),
  "https://www.instagram.com/tv/XYZ_12-3/",
  "instagramPermalink accepts https /tv/ URL"
);

/* 4. normalizeGiftCardCode (moved to cart.js) */
eq(cartMod.normalizeGiftCardCode(null), "", "normalizeGiftCardCode(null) -> empty");
eq(
  cartMod.normalizeGiftCardCode("yall abcd 2345 efgh"),
  "YALL-ABCD-2345-EFGH",
  "normalizes 12-char body into hyphenated groups of 4"
);
eq(
  cartMod.normalizeGiftCardCode("yall-12345678"),
  "YALL-12345678",
  "preserves single dash for legacy 8-char codes"
);
eq(cartMod.normalizeGiftCardCode("OTHER123"), "OTHER123", "leaves non-YALL prefix intact");
eq(cartMod.normalizeGiftCardCode("yall"), "YALL", "handles bare YALL prefix");

/* 5. money */
eq(utils.money(25), "$25", "money formats whole dollars without cents");
eq(utils.money(12.34), "$12.34", "money formats fractional dollars with 2 decimals");
eq(utils.money(21.6), "$21.60", "money pads trailing zero");
eq(utils.money("0"), "$0", "money formats zero");
eq(utils.money(NaN), "$0", "money handles NaN safely");

/* 6. rootAbsImage */
eq(utils.rootAbsImage(""), "", "rootAbsImage empty returns empty");
eq(utils.rootAbsImage("assets/img/a.jpg"), "/assets/img/a.jpg", "prepends leading slash");
eq(utils.rootAbsImage("./assets/img/a.jpg"), "/assets/img/a.jpg", "strips ./ prefix");
eq(utils.rootAbsImage("../assets/img/a.jpg"), "/assets/img/a.jpg", "strips ../ prefix");
eq(utils.rootAbsImage("/assets/img/a.jpg"), "/assets/img/a.jpg", "keeps root-absolute path");
eq(
  utils.rootAbsImage("https://cdn.example.com/a.jpg"),
  "https://cdn.example.com/a.jpg",
  "keeps https URL"
);
eq(utils.rootAbsImage("data:image/png;base64,abc"), "data:image/png;base64,abc", "keeps data URI");

/* 7. todayInEastern */
(function testTodayInEastern() {
  assert(
    /^\d{4}-\d{2}-\d{2}$/.test(utils.todayInEastern()),
    "todayInEastern returns YYYY-MM-DD format"
  );
  const nyFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const samples = [
    // Winter EST & New Year midnight boundaries
    ["2026-01-01T04:59:59Z", "2025-12-31", "New Year Eve 23:59:59 EST"],
    ["2026-01-01T05:00:00Z", "2026-01-01", "New Year Day 00:00:00 EST"],
    ["2026-01-15T12:00:00Z", "2026-01-15", "Mid-winter EST"],
    // Spring-forward 2026 (2nd Sunday in March: Mar 8) & midnight boundaries
    ["2026-03-08T04:59:59Z", "2026-03-07", "Before spring-forward midnight EST"],
    ["2026-03-08T05:00:00Z", "2026-03-08", "Spring-forward midnight EST"],
    ["2026-03-08T06:59:59Z", "2026-03-08", "1s before spring-forward (01:59:59 EST)"],
    ["2026-03-08T07:00:00Z", "2026-03-08", "At spring-forward (03:00:00 EDT)"],
    ["2026-03-09T03:59:59Z", "2026-03-08", "Night after spring-forward 23:59:59 EDT"],
    ["2026-03-09T04:00:00Z", "2026-03-09", "Day after spring-forward 00:00:00 EDT"],
    // Summer EDT & midnight boundaries
    ["2026-07-04T03:59:59Z", "2026-07-03", "Summer EDT 23:59:59"],
    ["2026-07-04T04:00:00Z", "2026-07-04", "Summer EDT 00:00:00"],
    // Fall-back 2026 (1st Sunday in November: Nov 1) & midnight boundaries
    ["2026-11-01T03:59:59Z", "2026-10-31", "Halloween 23:59:59 EDT"],
    ["2026-11-01T04:00:00Z", "2026-11-01", "Fall-back midnight EDT"],
    ["2026-11-01T05:59:59Z", "2026-11-01", "1s before fall-back (01:59:59 EDT)"],
    ["2026-11-01T06:00:00Z", "2026-11-01", "At fall-back (01:00:00 EST)"],
    ["2026-11-02T04:59:59Z", "2026-11-01", "Night after fall-back 23:59:59 EST"],
    ["2026-11-02T05:00:00Z", "2026-11-02", "Day after fall-back 00:00:00 EST"],
    // Additional years with different 2nd-Sun-Mar / 1st-Sun-Nov dates (2025: Mar 9 / Nov 2; 2027: Mar 14 / Nov 7)
    ["2025-03-10T04:30:00Z", "2025-03-10", "2025 EDT after Mar 9 spring-forward"],
    ["2025-11-03T04:30:00Z", "2025-11-02", "2025 EST after Nov 2 fall-back"],
    ["2027-03-14T04:30:00Z", "2027-03-13", "2027 EST before Mar 14 spring-forward"],
    ["2027-03-15T04:30:00Z", "2027-03-15", "2027 EDT after Mar 14 spring-forward"],
    ["2027-11-07T04:30:00Z", "2027-11-07", "2027 EDT before Nov 7 fall-back"],
    ["2027-11-08T04:30:00Z", "2027-11-07", "2027 EST after Nov 7 fall-back"]
  ];
  for (const [iso, expected, label] of samples) {
    const d = new Date(iso);
    eq(utils.todayInEastern(d), expected, `todayInEastern(Date): ${label}`);
    eq(utils.todayInEastern(d.getTime()), expected, `todayInEastern(ms): ${label}`);
    eq(
      utils.todayInEastern(d),
      nyFmt.format(d),
      `todayInEastern matches America/New_York: ${label}`
    );
  }
})();

/* 8. getLoyaltyConfig (standardized on canonical star fallback emoji) */
(function testLoyaltyConfig() {
  const prevWindow = global.window;
  try {
    global.window = { YL_CONTENT: { site: {} } };
    const defaults = utils.getLoyaltyConfig();
    eq(defaults.name, "Alt-Points", "default loyalty name");
    eq(defaults.singular, "Alt-Point", "default loyalty singular");
    eq(defaults.rate, 1, "default loyalty rate");
    eq(defaults.emoji, "★", "default loyalty badge emoji is canonical star");
    eq(defaults.enabled, true, "loyalty enabled by default when unset");

    global.window = {
      YL_CONTENT: {
        site: {
          loyaltyPointsName: "Stars",
          loyaltyPointsSingular: "Star",
          loyaltyPointsPerDollar: 2,
          loyaltyBadgeEmoji: "🌙",
          enableLoyaltyPoints: false
        }
      }
    };
    const custom = utils.getLoyaltyConfig();
    eq(custom.name, "Stars", "custom loyalty name");
    eq(custom.singular, "Star", "custom loyalty singular");
    eq(custom.rate, 2, "custom loyalty rate");
    eq(custom.emoji, "🌙", "custom loyalty emoji");
    eq(custom.enabled, false, "respects enableLoyaltyPoints: false");

    // Shared Alt-Points calculation helpers (cents and unit price * qty)
    eq(
      utils.loyaltyPointsForCents(3000, { enabled: true, rate: 1 }),
      30,
      "loyaltyPointsForCents computes whole-dollar points from net goods cents"
    );
    eq(
      utils.loyaltyPointsForCents(1599, { enabled: true, rate: 1.5 }),
      22,
      "loyaltyPointsForCents floors whole dollars before multiplying by rate"
    );
    eq(
      utils.loyaltyPointsForCents(0, { enabled: true, rate: 2 }),
      0,
      "loyaltyPointsForCents returns 0 for zero cents"
    );
    eq(
      utils.loyaltyPointsForCents(-500, { enabled: true, rate: 1 }),
      0,
      "loyaltyPointsForCents clamps negative cents to 0"
    );
    eq(
      utils.loyaltyPointsForCents(4000, { enabled: false, rate: 1 }),
      0,
      "loyaltyPointsForCents returns 0 when loyalty is disabled"
    );
    eq(
      utils.loyaltyPointsForPrice(19.99, 1, { enabled: true, rate: 1 }),
      19,
      "loyaltyPointsForPrice floors whole dollars for single item"
    );
    eq(
      utils.loyaltyPointsForPrice(19.99, 2, { enabled: true, rate: 1 }),
      39,
      "loyaltyPointsForPrice multiplies unit price by qty before flooring"
    );
    eq(
      utils.loyaltyPointsForPrice(14.5, 3, { enabled: true, rate: 2 }),
      86,
      "loyaltyPointsForPrice computes Math.floor(Math.floor(unitPrice * qty) * rate)"
    );
    eq(
      utils.loyaltyPointsForPrice(20, undefined, { enabled: true, rate: 1 }),
      20,
      "loyaltyPointsForPrice defaults qty to 1 when omitted"
    );
    eq(
      utils.loyaltyPointsForPrice(20, 0, { enabled: true, rate: 1 }),
      0,
      "loyaltyPointsForPrice returns 0 for zero qty"
    );
    eq(
      utils.loyaltyPointsForPrice(20, 2, { enabled: false, rate: 1 }),
      0,
      "loyaltyPointsForPrice returns 0 when loyalty is disabled"
    );
    // Reads window.YL_CONTENT when cfg is omitted
    eq(
      utils.loyaltyPointsForCents(2500),
      0,
      "loyaltyPointsForCents reads global YL_CONTENT disabled flag when cfg omitted"
    );
    global.window = {
      YL_CONTENT: { site: { enableLoyaltyPoints: true, loyaltyPointsPerDollar: 3 } }
    };
    eq(
      utils.loyaltyPointsForPrice(12, 2),
      72,
      "loyaltyPointsForPrice reads global YL_CONTENT rate when cfg omitted"
    );
  } finally {
    global.window = prevWindow;
  }
})();

/* 9. getProductMap, getVolumePricingRules, bundlePriceFor, bundleMembersAvailable */
(function testCatalogAndPricing() {
  const prevWindow = global.window;
  try {
    const sampleCatalog = {
      products: [
        { id: "salve-a", name: "Salve A", stock: 5 },
        { id: "salve-b", name: "Salve B", stock: 0 },
        { id: "soak-c", name: "Soak C", comingSoon: true },
        { id: "butter-d", name: "Butter D", inStock: false }
      ],
      bundles: [{ id: "set-1", productIds: ["salve-a"] }]
    };
    global.window = { YL_PRODUCTS: sampleCatalog };
    utils.resetProductMapCache();

    const pMap = utils.getProductMap();
    assert(pMap instanceof Map, "getProductMap returns a Map");
    eq(pMap.get("salve-a").name, "Salve A", "indexes products by id");
    eq(pMap.get("set-1").id, "set-1", "indexes bundles by id");
    eq(pMap.get("bundle-set-1").id, "set-1", "indexes bundles by bundle-<id>");

    const pOnlyMap = utils.getIndividualProductMap();
    assert(pOnlyMap instanceof Map, "getIndividualProductMap returns a Map");
    eq(pOnlyMap.get("salve-a").name, "Salve A", "getIndividualProductMap indexes products by id");
    eq(pOnlyMap.has("set-1"), false, "getIndividualProductMap excludes raw bundle IDs");
    eq(pOnlyMap.has("bundle-set-1"), false, "getIndividualProductMap excludes bundle-prefixed IDs");
    eq(
      pOnlyMap.size,
      sampleCatalog.products.length,
      "getIndividualProductMap indexes only products"
    );

    eq(
      utils.bundleMembersAvailable({ productIds: ["salve-a"] }, pMap),
      true,
      "bundleMembersAvailable true when all members available"
    );
    eq(
      utils.bundleMembersAvailable({ productIds: ["salve-a", "salve-b"] }, pMap),
      false,
      "bundleMembersAvailable false when member has stock === 0"
    );
    eq(
      utils.bundleMembersAvailable({ productIds: ["soak-c"] }, pMap),
      false,
      "bundleMembersAvailable false when member is comingSoon"
    );
    eq(
      utils.bundleMembersAvailable({ productIds: ["butter-d"] }),
      false,
      "bundleMembersAvailable works without explicit pMap argument"
    );

    eq(utils.bundlePriceFor({ price: 30 }, 40, 2), 32, "bundlePriceFor fixed price + delta");
    eq(
      utils.bundlePriceFor({ discountPercent: 10 }, 40, 5),
      40.5,
      "bundlePriceFor percentage discount includes delta before discount"
    );

    const defaultRules = utils.getVolumePricingRules();
    eq(defaultRules.length, 1, "default volume pricing rule returned when catalog omits them");
    eq(defaultRules[0].id, "salves-2oz", "default rule id is salves-2oz");

    global.window = {
      YL_PRODUCTS: {
        volumePricing: [
          { id: "r1", enabled: true },
          { id: "r2", enabled: false }
        ]
      }
    };
    eq(
      utils.getVolumePricingRules().map((r) => r.id),
      ["r1"],
      "getVolumePricingRules filters disabled rules"
    );
  } finally {
    global.window = prevWindow;
    utils.resetProductMapCache();
  }
})();

/* 10. Static invariants: no duplicate helper implementations & HTML/SW wiring */
(function testNoDuplicatesAndWiring() {
  const forbidden = [
    [
      "assets/js/main.js",
      /function\s+(todayInEastern|attrEsc|safeLinkUrl|rootAbsImage|getVolumePricingRules|getProductMap|bundlePriceFor|bundleMembersAvailable|getLoyaltyConfig|isSoldOutProduct|cardHasPicker|cardDefaultOption|siteFlagEnabled)\s*\(/
    ],
    [
      "assets/js/cart.js",
      /(function\s+(bundlePriceDollars|rootRelativeImage|getVolumePricingRules|readJsonSafely|money|todayInEasternCart|bundleMembersAvailable|getLoyaltyConfig|getCartProductMap|escapeHtml|deltaForLabel)\s*\(|\bvar\s+deltaForLabel\s*=\s*\()/
    ],
    ["assets/js/gift-card.js", /function\s+(money|readJson|escapeHtml)\s*\(/],
    ["assets/js/markdown.js", /function\s+(escapeHtml|safeLinkUrl)\s*\(/],
    ["assets/js/thank-you.js", /function\s+(money)\s*\(/],
    ["assets/js/embedded-checkout.js", /(function\s+loadStripeJs\s*\(|\bvar\s+stripeJsPromise\b)/],
    [
      "assets/js/express-checkout.js",
      /(function\s+(loadStripeJs|readPriorSessions|rememberPaymentIntent|deltaForLabel)\s*\(|\bvar\s+(stripeJsPromise|CHECKOUT_SESSIONS_KEY|CHECKOUT_SESSION_TTL_MS)\b)/
    ],
    ["assets/js/orders.js", /function\s+(siteFlagEnabled|money|safeLinkUrl)\s*\(/],
    ["assets/js/cart.js", /\bvar\s+(CHECKOUT_SESSIONS_KEY|CHECKOUT_SESSION_TTL_MS)\b/],
    [
      "assets/js/cart-checkout.js",
      /(function\s+loadStripeJs\s*\(|\bvar\s+(stripeJsPromise|CHECKOUT_SESSIONS_KEY)\b)/
    ]
  ];
  forbidden.forEach(([rel, re]) => {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert(!re.test(src), `${rel} has no duplicate extracted helper implementation`);
  });

  const swSrc = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert(
    swSrc.includes("'/assets/js/storefront-utils.js'"),
    "sw.js precaches /assets/js/storefront-utils.js"
  );

  const journalDir = path.join(ROOT, "journal");
  const htmlFiles = [
    ...fs.readdirSync(ROOT).filter((f) => f.endsWith(".html")),
    ...fs
      .readdirSync(path.join(ROOT, "products"))
      .filter((f) => f.endsWith(".html"))
      .map((f) => "products/" + f),
    ...(fs.existsSync(journalDir)
      ? fs
          .readdirSync(journalDir)
          .filter((f) => f.endsWith(".html"))
          .map((f) => "journal/" + f)
      : [])
  ];
  const consumers = ["gift-card.js", "markdown.js", "main.js", "cart.js", "thank-you.js"];
  let checkedPages = 0;
  htmlFiles.forEach((rel) => {
    const html = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const consumerIndices = consumers
      .map((c) => {
        const m = new RegExp(`<script\\b[^>]*src="[^"]*assets/js/${c.replace(".", "\\.")}`).exec(
          html
        );
        return m ? m.index : -1;
      })
      .filter((idx) => idx !== -1);
    if (!consumerIndices.length) return;
    checkedPages++;
    const utilsMatch = /<script\b[^>]*src="[^"]*assets\/js\/storefront-utils\.js/.exec(html);
    const utilsIdx = utilsMatch ? utilsMatch.index : -1;
    const earliestConsumer = Math.min(...consumerIndices);
    assert(
      utilsIdx !== -1 && utilsIdx < earliestConsumer,
      `${rel} loads storefront-utils.js before all consumer scripts`
    );
  });
  assert(checkedPages > 0, "verified script load order on storefront HTML pages");
})();

/* 10b. readCheckoutSessions & rememberCheckoutSession */
(function testCheckoutSessions() {
  const makeStorage = () => {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v))
    };
  };

  const now = 1_800_000_000_000;
  const CART_TTL = 35 * 60 * 1000;
  const EXPRESS_TTL = 24 * 60 * 60 * 1000;
  const storage = makeStorage();

  // Seed an express pi_ aged 2 hours (between 35m and 24h) and an expired entry (>24h)
  storage.setItem(
    "yl-checkout-sessions",
    JSON.stringify([
      { id: "pi_expired_25h_old", at: now - 25 * 60 * 60 * 1000 },
      { id: "pi_express_twoHoursOld", at: now - 2 * 60 * 60 * 1000 },
      { id: "bad_id_format", at: now - 1000 }
    ])
  );

  // Cart write adds a fresh cs_ session without pruning the 2-hour-old express pi_
  const validToken = "a".repeat(64);
  checkoutUtils.rememberCheckoutSession("cs_test_freshCart01", storage, now, validToken);
  // Invalid ID is ignored
  checkoutUtils.rememberCheckoutSession("invalid_session", storage, now);

  eq(
    checkoutUtils.readCheckoutSessions(CART_TTL, now, storage).map((e) => e.id),
    ["cs_test_freshCart01"],
    "cart 35m read omits 2-hour-old express pi_ and returns fresh cs_"
  );
  eq(
    checkoutUtils.readCheckoutSessionTokens(CART_TTL, now, storage),
    { cs_test_freshCart01: validToken },
    "readCheckoutSessionTokens returns valid 64-hex token map"
  );
  eq(
    checkoutUtils.readCheckoutSessions(EXPRESS_TTL, now, storage).map((e) => e.id),
    ["pi_express_twoHoursOld", "cs_test_freshCart01"],
    "cart write preserves 2-hour-old express pi_ while pruning >24h and invalid entries"
  );

  // Deduplication and 3-entry cap (.slice(-3))
  checkoutUtils.rememberCheckoutSession("pi_express_twoHoursOld", storage, now + 1000, "not-hex");
  checkoutUtils.rememberCheckoutSession("cs_test_second02", storage, now + 2000);
  checkoutUtils.rememberCheckoutSession("cs_test_third03", storage, now + 3000);
  eq(
    checkoutUtils.readCheckoutSessions(EXPRESS_TTL, now + 3000, storage).map((e) => e.id),
    ["pi_express_twoHoursOld", "cs_test_second02", "cs_test_third03"],
    "rememberCheckoutSession deduplicates and caps to last 3 entries"
  );
  eq(
    checkoutUtils.readCheckoutSessionTokens(EXPRESS_TTL, now + 3000, storage),
    null,
    "readCheckoutSessionTokens ignores non-64-hex tokens and returns null when none remain"
  );

  // Handles missing or throwing storage gracefully
  eq(
    checkoutUtils.readCheckoutSessions(CART_TTL, now, null),
    [],
    "null storage returns empty array"
  );
  const throwingStorage = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    }
  };
  eq(
    checkoutUtils.readCheckoutSessions(CART_TTL, now, throwingStorage),
    [],
    "throwing storage returns empty array"
  );
  checkoutUtils.rememberCheckoutSession("cs_test_noThrow01", throwingStorage, now);
  assert(true, "rememberCheckoutSession ignores storage errors");
})();

/* 10c. Express checkout re-exports shared loadStripeJs */
(function testExpressExportsSharedLoader() {
  const expressClient = require("../assets/js/express-checkout.js");
  assert(
    typeof expressClient.loadStripeJs === "function",
    "YL_EXPRESS_CHECKOUT exposes loadStripeJs delegating to shared YL_CHECKOUT_UTILS.loadStripeJs"
  );
})();

/* 10d. Product card state helpers & ALLERGEN_MAP */
(function testProductCardHelpers() {
  assert(
    utils.ALLERGEN_MAP && typeof utils.ALLERGEN_MAP === "object",
    "ALLERGEN_MAP is exported as an object"
  );
  eq(
    utils.ALLERGEN_MAP.sls,
    "Sodium Lauryl Sulfate (SLS)",
    "ALLERGEN_MAP maps sls to Sodium Lauryl Sulfate (SLS)"
  );
  eq(utils.ALLERGEN_MAP["tree-nuts"], "Tree Nuts", "ALLERGEN_MAP preserves tree-nuts");

  // isOptionSoldOut handles both CMS stock numbers and built soldOut flags
  eq(utils.isOptionSoldOut(null), false, "isOptionSoldOut(null) is false");
  eq(utils.isOptionSoldOut({ soldOut: true }), true, "isOptionSoldOut detects soldOut: true");
  eq(utils.isOptionSoldOut({ stock: 0 }), true, "isOptionSoldOut detects stock: 0");
  eq(utils.isOptionSoldOut({ stock: -2 }), true, "isOptionSoldOut detects negative stock");
  eq(utils.isOptionSoldOut({ stock: 3 }), false, "isOptionSoldOut false for positive stock");

  // isSoldOutProduct handles both raw CMS drafts and built catalog entries
  eq(utils.isSoldOutProduct(null), false, "isSoldOutProduct(null) is false");
  eq(utils.isSoldOutProduct({ inStock: false }), true, "isSoldOutProduct detects inStock: false");
  eq(utils.isSoldOutProduct({ stock: 0 }), true, "isSoldOutProduct detects stock: 0");
  eq(
    utils.isSoldOutProduct({ stock: -3, inStock: true }),
    true,
    "isSoldOutProduct detects stock < 0"
  );
  eq(
    utils.isSoldOutProduct({ variants: { options: [{ stock: 0 }, { soldOut: true }] } }),
    true,
    "isSoldOutProduct true when all variants are sold out (mixed stock:0 and soldOut:true)"
  );
  eq(
    utils.isSoldOutProduct({ variants: { options: [{ stock: 0 }, { stock: 4 }] } }),
    false,
    "isSoldOutProduct false when at least one variant is in stock"
  );

  // getCardFlag priority: Coming Soon > Sold out > Sale > Bestseller > null
  eq(
    utils.getCardFlag({ comingSoon: true, stock: 0, sale: { label: "20% Off" }, bestseller: true }),
    { type: "soon", className: "card-flag card-flag-soon", label: "Coming Soon" },
    "getCardFlag prioritizes Coming Soon over Sold out, Sale, and Bestseller"
  );
  eq(
    utils.getCardFlag({ stock: 0, sale: { label: "20% Off" }, bestseller: true }),
    { type: "sold-out", className: "card-flag card-flag-sold-out", label: "Sold out" },
    "getCardFlag prioritizes Sold out over Sale and Bestseller"
  );
  eq(
    utils.getCardFlag({ price: 20, sale: { label: "Spring Sale" }, bestseller: true }),
    { type: "sale", className: "card-flag card-flag-sale", label: "Spring Sale" },
    "getCardFlag prioritizes Sale over Bestseller"
  );
  eq(
    utils.getCardFlag({ price: 20, bestseller: true }, "25% Off Soaks"),
    { type: "sale", className: "card-flag card-flag-sale", label: "25% Off Soaks" },
    "getCardFlag accepts explicit category sale label override"
  );
  eq(
    utils.getCardFlag({ price: 20, tags: ["vegan", "bestseller"] }),
    { type: "bestseller", className: "card-flag card-flag-bestseller", label: "Bestseller" },
    "getCardFlag supports legacy bestseller tag"
  );
  eq(utils.getCardFlag({ price: 20 }), null, "getCardFlag returns null for plain product");

  // cardHasPicker & cardDefaultOption / cardDefaultOptionIndex
  const mixedVariants = {
    id: "stag-tee",
    variants: {
      options: [
        { label: "S", stock: 0 },
        { label: "M", stock: 4 },
        { label: "L", stock: 2 }
      ]
    }
  };
  eq(utils.cardHasPicker(mixedVariants), true, "cardHasPicker true when an option is in stock");
  eq(
    utils.cardDefaultOptionIndex(mixedVariants),
    1,
    "cardDefaultOptionIndex skips sold-out option 0"
  );
  eq(
    utils.cardDefaultOption(mixedVariants),
    { label: "M", stock: 4 },
    "cardDefaultOption picks first in-stock option"
  );

  eq(
    utils.cardHasPicker({
      id: "yallternative-gift-card",
      variants: { options: [{ label: "$25", priceDelta: 15 }] }
    }),
    false,
    "cardHasPicker hides picker for yallternative-gift-card"
  );
  eq(
    utils.cardHasPicker({
      id: "new-salve",
      comingSoon: true,
      variants: { options: [{ label: "2 oz", stock: 5 }] }
    }),
    false,
    "cardHasPicker hides picker for comingSoon products"
  );
  eq(
    utils.cardHasPicker({
      id: "out-tee",
      variants: {
        options: [
          { label: "S", stock: 0 },
          { label: "M", soldOut: true }
        ]
      }
    }),
    false,
    "cardHasPicker hides picker when all variants are sold out"
  );
  eq(
    utils.cardDefaultOptionIndex({
      id: "out-tee",
      variants: { options: [{ label: "S", stock: 0 }] }
    }),
    -1,
    "cardDefaultOptionIndex returns -1 when picker is hidden"
  );
  eq(
    utils.cardDefaultOption({
      id: "out-tee",
      variants: { options: [{ label: "S", stock: 0 }] }
    }),
    null,
    "cardDefaultOption returns null when picker is hidden"
  );

  // optionDelta (shared pricing helper with soldOut & stock !== 0 guards)
  const pricedProd = {
    id: "salve-delta",
    price: 20,
    variants: {
      options: [
        { label: "1 oz", priceDelta: -6, stock: 5 },
        { label: "4 oz", priceDelta: 12, stock: 3 },
        { label: "Sold Out", priceDelta: 8, soldOut: true },
        { label: "Zero Stock", priceDelta: 10, stock: 0 },
        { label: "Bad Delta", priceDelta: NaN, stock: 2 }
      ]
    }
  };
  eq(
    utils.optionDelta(pricedProd, "1 oz"),
    -6,
    "optionDelta returns negative delta for open option"
  );
  eq(
    utils.optionDelta(pricedProd, "4 oz"),
    12,
    "optionDelta returns positive delta for open option"
  );
  eq(utils.optionDelta(pricedProd, "Sold Out"), 0, "optionDelta returns 0 for soldOut option");
  eq(utils.optionDelta(pricedProd, "Zero Stock"), 0, "optionDelta returns 0 for stock: 0 option");
  eq(utils.optionDelta(pricedProd, "Missing"), 0, "optionDelta returns 0 for missing label");
  eq(utils.optionDelta(pricedProd, ""), 0, "optionDelta returns 0 for empty label");
  eq(utils.optionDelta(pricedProd, "Bad Delta"), 0, "optionDelta returns 0 for non-finite delta");
  eq(utils.optionDelta(null, "1 oz"), 0, "optionDelta returns 0 for null product");

  // discPrice
  eq(utils.discPrice(50, 10), 45, "discPrice applies percentage discount");
  eq(utils.discPrice(33.33, 15), 28.33, "discPrice rounds discounted price to cents");
  eq(utils.discPrice(20, 0), 20, "discPrice returns full price for 0%");
  eq(utils.discPrice(20, undefined), 20, "discPrice handles missing discount percentage");

  // prodImg
  eq(
    utils.prodImg({ image: "assets/img/a.jpg", images: ["assets/img/b.jpg"] }),
    "assets/img/a.jpg",
    "prodImg prefers top-level image"
  );
  eq(
    utils.prodImg({ images: ["  assets/img/b.jpg  "] }),
    "assets/img/b.jpg",
    "prodImg falls back to trimmed first string in images[]"
  );
  eq(
    utils.prodImg({ images: [{ photo: " assets/img/c.jpg " }] }),
    "assets/img/c.jpg",
    "prodImg falls back to trimmed images[0].photo"
  );
  eq(utils.prodImg({}), "", "prodImg returns empty string when no image is present");
  eq(utils.prodImg(null), "", "prodImg returns empty string for null product");
})();

/* 11. readJsonWithFlag & loadStripeJs (async) */
async function testLoadStripeJs() {
  const prevWin = global.window;
  const prevDoc = global.document;
  try {
    const createScript = () => {
      const listeners = {};
      return {
        src: "",
        async: false,
        addEventListener(ev, fn) {
          (listeners[ev] = listeners[ev] || []).push(fn);
        },
        emit(ev) {
          (listeners[ev] || []).forEach((fn) => fn());
        }
      };
    };

    // 1. Non-browser environment rejects with exact message without poisoning cache
    delete global.window;
    delete global.document;
    let errMsg = "";
    try {
      await checkoutUtils.loadStripeJs();
    } catch (e) {
      errMsg = e.message;
    }
    eq(errMsg, "Stripe.js requires a browser document", "loadStripeJs rejects without document");

    // 2. Existing script tag is reused; missing Stripe global rejects with exact message and resets cache
    global.window = {};
    const existingScript = createScript();
    let createCalls = 0;
    global.document = {
      querySelector: (sel) =>
        sel === 'script[src="https://js.stripe.com/v3/"]' ? existingScript : null,
      createElement: () => {
        createCalls++;
        return createScript();
      },
      head: { appendChild: () => {} }
    };
    const missingGlobalPromise = checkoutUtils.loadStripeJs();
    existingScript.emit("load");
    let missingMsg = "";
    try {
      await missingGlobalPromise;
    } catch (e) {
      missingMsg = e.message;
    }
    eq(createCalls, 0, "reuses existing Stripe.js script tag without creating another");
    eq(
      missingMsg,
      "Stripe.js loaded without Stripe global",
      "rejects with exact message when Stripe global is absent"
    );

    // 3. Script error rejects with exact message and resets cache
    const failScript = createScript();
    global.document = {
      querySelector: () => failScript,
      createElement: () => createScript(),
      head: { appendChild: () => {} }
    };
    const failPromise = checkoutUtils.loadStripeJs();
    failScript.emit("error");
    let failMsg = "";
    try {
      await failPromise;
    } catch (e) {
      failMsg = e.message;
    }
    eq(failMsg, "Failed to load Stripe.js", "rejects with exact message on script error");

    // 4. Shared in-flight promise across concurrent callers + script creation
    const appended = [];
    global.document = {
      querySelector: () => null,
      createElement: () => createScript(),
      head: { appendChild: (el) => appended.push(el) }
    };
    const expressClient = require("../assets/js/express-checkout.js");
    const p1 = checkoutUtils.loadStripeJs();
    const p2 = expressClient.loadStripeJs();
    assert(p1 === p2, "concurrent loadStripeJs() calls share one in-flight promise");
    eq(appended.length, 1, "only one Stripe.js script tag is appended");
    eq(appended[0].src, "https://js.stripe.com/v3/", "script src matches Stripe v3 URL");
    eq(appended[0].async, true, "script is marked async");

    const fakeStripe = () => ({});
    global.window.Stripe = fakeStripe;
    appended[0].emit("load");
    const [r1, r2] = await Promise.all([p1, p2]);
    assert(r1 === fakeStripe && r2 === fakeStripe, "both callers resolve to the same Stripe ctor");

    // 5. Existing global Stripe resolves immediately without touching document
    const fast = await checkoutUtils.loadStripeJs();
    assert(fast === fakeStripe, "existing window.Stripe resolves immediately");
  } finally {
    if (prevWin === undefined) delete global.window;
    else global.window = prevWin;
    if (prevDoc === undefined) delete global.document;
    else global.document = prevDoc;
  }
}

async function testLoadModule() {
  const prevWin = global.window;
  const prevDoc = global.document;
  try {
    // 1. Existing global hit resolves immediately without touching document
    const fakeMod = { ok: true };
    global.window = { YL_TEST_EXISTING: fakeMod };
    delete global.document;
    const hit = await utils.loadModule("nonexistent-mod", "YL_TEST_EXISTING");
    assert(hit === fakeMod, "loadModule resolves existing window global immediately");

    // 2. Node CommonJS fallback resolves local module when global is absent
    global.window = {};
    const cjsMod = await utils.loadModule("workshop-utils", "YL_TEST_UNSET_WORKSHOP");
    assert(
      cjsMod && typeof cjsMod.classifyWorkshopTicket === "function",
      "loadModule falls back to Node CommonJS require when global is absent"
    );

    // 3. Rejects with Unavailable when module is not found and document is absent
    let noDocErr = "";
    try {
      await utils.loadModule("nonexistent-mod-no-doc", "YL_NONEXISTENT_NO_DOC");
    } catch (e) {
      noDocErr = e.message;
    }
    eq(noDocErr, "Unavailable", "loadModule rejects with Unavailable without document");

    // Helper for browser script-injection mocks
    const setupMockDoc = () => {
      const appended = [];
      const removed = [];
      const head = {
        appendChild(el) {
          el.parentNode = head;
          appended.push(el);
        },
        removeChild(el) {
          el.parentNode = null;
          removed.push(el);
        }
      };
      global.document = {
        head,
        createElement(tag) {
          return { tagName: tag.toUpperCase(), src: "", async: false, parentNode: null };
        }
      };
      return { appended, removed };
    };

    // 4. In-flight deduplication + version query param (?v=2.0)
    global.window = {};
    let dom = setupMockDoc();
    const p1 = utils.loadModule("lazy-test-a", "YL_LAZY_TEST_A", { v: "2.0" });
    const p2 = utils.loadModule("lazy-test-a", "YL_LAZY_TEST_A", { v: "2.0" });
    assert(p1 === p2, "concurrent loadModule calls share one in-flight promise");
    eq(dom.appended.length, 1, "concurrent loadModule calls append only one <script>");
    eq(
      dom.appended[0].src,
      "/assets/js/lazy-test-a.js?v=2.0",
      "loadModule appends ?v= query when opts.v is provided"
    );
    eq(dom.appended[0].async, true, "loadModule marks injected <script> async");

    const loadedA = { loaded: "A" };
    global.window.YL_LAZY_TEST_A = loadedA;
    dom.appended[0].onload();
    const [res1, res2] = await Promise.all([p1, p2]);
    assert(
      res1 === loadedA && res2 === loadedA,
      "concurrent loadModule callers resolve to the loaded global"
    );

    // 5. Missing global on load removes script, clears cache, and allows retry
    global.window = {};
    dom = setupMockDoc();
    const missP = utils.loadModule("lazy-test-b", "YL_LAZY_TEST_B");
    eq(
      dom.appended[0].src,
      "/assets/js/lazy-test-b.js",
      "loadModule omits ?v= when opts is omitted"
    );
    dom.appended[0].onload();
    let missErr = "";
    try {
      await missP;
    } catch (e) {
      missErr = e.message;
    }
    eq(missErr, "Unavailable", "loadModule rejects when onload fires without global");
    eq(dom.removed.length, 1, "loadModule removes script tag when global is missing on load");

    // Retry after missing global succeeds
    const retryAfterMiss = utils.loadModule("lazy-test-b", "YL_LAZY_TEST_B");
    eq(dom.appended.length, 2, "loadModule appends a fresh script on retry after missing global");
    const loadedB = { loaded: "B" };
    global.window.YL_LAZY_TEST_B = loadedB;
    dom.appended[1].onload();
    assert((await retryAfterMiss) === loadedB, "loadModule retry succeeds after missing global");

    // 6. Script error removes script, clears cache, and allows retry
    global.window = {};
    dom = setupMockDoc();
    const errP = utils.loadModule("lazy-test-c", "YL_LAZY_TEST_C");
    const scriptErr = new Error("network error");
    dom.appended[0].onerror(scriptErr);
    let caughtErr = null;
    try {
      await errP;
    } catch (e) {
      caughtErr = e;
    }
    assert(caughtErr === scriptErr, "loadModule rejects with script error event");
    eq(dom.removed.length, 1, "loadModule removes failed script tag on error");

    const retryAfterErr = utils.loadModule("lazy-test-c", "YL_LAZY_TEST_C");
    eq(dom.appended.length, 2, "loadModule appends a fresh script on retry after error");
    const loadedC = { loaded: "C" };
    global.window.YL_LAZY_TEST_C = loadedC;
    dom.appended[1].onload();
    assert((await retryAfterErr) === loadedC, "loadModule retry succeeds after script error");
  } finally {
    if (prevWin === undefined) delete global.window;
    else global.window = prevWin;
    if (prevDoc === undefined) delete global.document;
    else global.document = prevDoc;
  }
}

Promise.all([
  utils.readJsonWithFlag(null),
  utils.readJsonWithFlag({}),
  utils.readJsonWithFlag({
    json() {
      throw new Error("sync boom");
    }
  }),
  utils.readJsonWithFlag({
    json() {
      return Promise.reject(new Error("async boom"));
    }
  }),
  utils.readJsonWithFlag({
    json() {
      return Promise.resolve({ ok: true, balance: 25 });
    }
  }),
  testLoadStripeJs().then(testLoadModule)
]).then(async ([r1, r2, r3, r4, r5]) => {
  eq(r1, { isJson: false, data: null }, "readJsonWithFlag(null) resolves non-JSON null");
  eq(r2, { isJson: false, data: null }, "readJsonWithFlag({}) resolves non-JSON null");
  eq(r3, { isJson: false, data: null }, "readJsonWithFlag sync throw resolves non-JSON null");
  eq(r4, { isJson: false, data: null }, "readJsonWithFlag rejection resolves non-JSON null");
  eq(r5, { isJson: true, data: { ok: true, balance: 25 } }, "readJsonWithFlag returns parsed JSON");

  eq(
    utils.bundlePriceFor({ price: "30" }, 40, 2),
    32,
    "bundlePriceFor coerces numeric string price instead of concatenating"
  );
  eq(
    utils.bundlePriceFor({ price: "30" }, 40, -6),
    24,
    "bundlePriceFor handles negative delta with numeric string price"
  );
  eq(
    utils.bundlePriceFor({ price: 30 }, 40, NaN),
    30,
    "bundlePriceFor treats NaN delta as 0 instead of zeroing bundle price"
  );

  eq(
    utils.normalizeVariantLabel("  2 OZ  "),
    "2oz",
    "normalizeVariantLabel trims, lowercases, and strips whitespace"
  );
  eq(
    utils.resolveVariantSalePricing(16, 20, 0, true),
    { price: 16, delta: 0, showStrike: true, originalPrice: 20 },
    "resolveVariantSalePricing shows strikethrough when delta is 0 on active sale"
  );
  eq(
    utils.resolveVariantSalePricing(16, 20, -6, true),
    { price: 10, delta: -6, showStrike: false, originalPrice: null },
    "resolveVariantSalePricing suppresses strikethrough when priceDelta is non-zero"
  );
  eq(
    utils.resolveVariantSalePricing(10, 20, -50, true),
    { price: 0, delta: -50, showStrike: false, originalPrice: null },
    "resolveVariantSalePricing clamps negative effective price to $0 floor"
  );
  const volRules = [
    {
      id: "salves-2oz",
      category: "salves",
      qualifyingVariant: "2 oz",
      minQuantity: 2,
      unitPrice: 15,
      label: "2+ for $15 each",
      enabled: true
    }
  ];
  const sampleSalve = {
    id: "frankincense-salve",
    category: "salves",
    price: 20,
    variants: { options: [{ label: "2 oz" }, { label: "1 oz", priceDelta: -6 }] }
  };
  assert(
    utils.getMatchingVolumeRule(sampleSalve, volRules, "2 oz")?.id === "salves-2oz",
    "getMatchingVolumeRule matches qualifying variant"
  );
  eq(
    utils.getMatchingVolumeRule(sampleSalve, volRules, "1 oz"),
    null,
    "getMatchingVolumeRule excludes non-qualifying variant"
  );
  eq(
    utils.getMatchingVolumeRule({ id: "miracle-balm", category: "salves", price: 20 }, volRules),
    null,
    "getMatchingVolumeRule excludes miracle-balm"
  );
  assert(
    utils.getMatchingVolumeRule({ id: "sleep-salve", category: "salves", price: 20 }, volRules)
      ?.id === "salves-2oz",
    "getMatchingVolumeRule includes sleep-salve when price > unitPrice"
  );
  eq(
    utils.getMatchingVolumeRule({ id: "sleep-salve", category: "salves", price: 15 }, volRules),
    null,
    "getMatchingVolumeRule skips rules when unitPrice >= product price"
  );

  // pickupLabelFor (moved to cart.js)
  eq(cartMod.pickupLabelFor(null), "", "pickupLabelFor returns empty string for null event");
  eq(
    cartMod.pickupLabelFor({
      name: "Landrum Farmers Market",
      dateLabel: "Sat, Oct 10 · 8am-12pm",
      location: "Landrum, SC"
    }),
    "Landrum Farmers Market \u2014 Sat, Oct 10 · 8am-12pm (Landrum, SC)",
    "pickupLabelFor formats name, dateLabel, and location"
  );
  eq(
    cartMod.pickupLabelFor({}),
    "Pop-up Market \u2014  (Landrum, SC)",
    "pickupLabelFor applies default name and location"
  );

  // siteFlagEnabled
  const prevWinFlag = global.window;
  try {
    global.window = { YL_CONTENT: { site: { enableQuiz: false, enableReviews: true } } };
    eq(utils.siteFlagEnabled("enableQuiz"), false, "siteFlagEnabled returns false when disabled");
    eq(utils.siteFlagEnabled("enableReviews"), true, "siteFlagEnabled returns true when enabled");
    eq(
      utils.siteFlagEnabled("enableUnsetFlag"),
      true,
      "siteFlagEnabled defaults to true when absent"
    );
    global.window = {};
    eq(
      utils.siteFlagEnabled("enableQuiz"),
      true,
      "siteFlagEnabled defaults to true when YL_CONTENT is absent"
    );
  } finally {
    if (prevWinFlag === undefined) delete global.window;
    else global.window = prevWinFlag;
  }

  // deltaForLabel
  eq(utils.deltaForLabel("", "M"), 0, "deltaForLabel returns 0 for empty options");
  eq(utils.deltaForLabel("M[+0.00]|L[+2.00]", ""), 0, "deltaForLabel returns 0 for empty label");
  eq(utils.deltaForLabel("M[+0.00]|L[+2.00]", "M"), 0, "deltaForLabel parses zero delta");
  eq(utils.deltaForLabel("M[+0.00]|L[+2.00]", "L"), 2, "deltaForLabel parses positive delta");
  eq(
    utils.deltaForLabel("2 oz[+0.00]|1 oz[-6.00]", "1 oz"),
    -6,
    "deltaForLabel parses negative delta"
  );
  eq(utils.deltaForLabel("M[+0.00]|L[+2.00]", "XL"), 0, "deltaForLabel returns 0 when unmatched");
  eq(
    utils.deltaForLabel({ toString: () => "XL[+3.50]" }, "XL"),
    3.5,
    "deltaForLabel coerces non-string optionsStr with String()"
  );

  // tr
  const prevWinTr = global.window;
  try {
    global.window = {};
    eq(
      utils.tr("missing.key", "Fallback 2-arg"),
      "Fallback 2-arg",
      "tr 2-arg falls back when YL_T absent"
    );
    eq(
      utils.tr("missing.key", { count: 3 }, "Fallback 3-arg"),
      "Fallback 3-arg",
      "tr 3-arg falls back when YL_T absent"
    );

    let lastCall = null;
    global.window.YL_T = (key, vars) => {
      lastCall = { key, vars };
      if (key === "greet") return "Hola " + (vars.name || "");
      if (key === "empty") return "";
      if (key === "nonstring") return 123;
      if (key === "throws") throw new Error("boom");
      return key;
    };
    eq(
      utils.tr("greet", { name: "y'all" }, "Hello y'all"),
      "Hola y'all",
      "tr 3-arg translates with vars"
    );
    eq(lastCall, { key: "greet", vars: { name: "y'all" } }, "tr 3-arg passes vars to YL_T");
    eq(utils.tr("greet", "Hello"), "Hola ", "tr 2-arg calls YL_T with empty vars");
    eq(lastCall, { key: "greet", vars: {} }, "tr 2-arg passes {} to YL_T");
    eq(utils.tr("greet", null, "Hello"), "Hola ", "tr 3-arg with null vars passes {}");
    eq(
      utils.tr("untranslated.key", "English"),
      "English",
      "tr returns fallback when YL_T echoes key"
    );
    eq(
      utils.tr("empty", "English"),
      "English",
      "tr returns fallback when YL_T returns empty string"
    );
    eq(
      utils.tr("nonstring", "English"),
      "English",
      "tr returns fallback when YL_T returns non-string"
    );
    eq(utils.tr("throws", "English"), "English", "tr catches YL_T errors and returns fallback");
  } finally {
    if (prevWinTr === undefined) delete global.window;
    else global.window = prevWinTr;
  }

  // showLazyLoadAlert
  (function testShowLazyLoadAlert() {
    const prevDoc = global.document;
    const prevSetTimeout = global.setTimeout;
    const prevClearTimeout = global.clearTimeout;
    try {
      // Early return when document or document.body is absent
      delete global.document;
      eq(
        utils.showLazyLoadAlert("No document"),
        null,
        "showLazyLoadAlert returns null when document is absent"
      );
      global.document = { body: null };
      eq(
        utils.showLazyLoadAlert("No body"),
        null,
        "showLazyLoadAlert returns null when document.body is absent"
      );

      // Mock DOM and timers
      const children = [];
      const created = [];
      const makeEl = (tag) => {
        const attrs = {};
        return {
          tagName: tag.toUpperCase(),
          id: "",
          textContent: "",
          hidden: false,
          setAttribute: (k, v) => {
            attrs[k] = String(v);
          },
          getAttribute: (k) => (k in attrs ? attrs[k] : null)
        };
      };
      global.document = {
        body: {
          appendChild: (node) => {
            children.push(node);
            return node;
          }
        },
        getElementById: (id) => children.find((c) => c.id === id) || null,
        createElement: (tag) => {
          const el = makeEl(tag);
          created.push(el);
          return el;
        }
      };

      const scheduled = [];
      const cleared = [];
      global.setTimeout = (fn, ms) => {
        const handle = {
          fn,
          ms,
          unrefCalls: 0,
          unref() {
            this.unrefCalls++;
          }
        };
        scheduled.push(handle);
        return handle;
      };
      global.clearTimeout = (id) => {
        if (id !== undefined) cleared.push(id);
      };

      const el1 = utils.showLazyLoadAlert("First error");
      assert(el1 && el1.id === "yl-lazy-load-alert", "creates #yl-lazy-load-alert element");
      eq(el1.getAttribute("role"), "alert", "sets role='alert' on banner");
      eq(el1.textContent, "First error", "sets banner textContent");
      eq(el1.hidden, false, "unhides banner");
      eq(children.length, 1, "appends banner to document.body");
      eq(scheduled.length, 1, "schedules hide timeout");
      eq(scheduled[0].ms, 5000, "schedules 5000ms auto-hide timeout");
      eq(scheduled[0].unrefCalls, 1, "calls .unref() on Node timeout handle");

      // Second call reuses existing banner, clears prior timer, and schedules a new one
      el1.hidden = true;
      const el2 = utils.showLazyLoadAlert("Second error");
      assert(el2 === el1, "reuses existing #yl-lazy-load-alert element");
      eq(created.length, 1, "does not create duplicate alert elements");
      eq(el2.textContent, "Second error", "updates banner textContent on reuse");
      eq(el2.hidden, false, "unhides banner again on reuse");
      eq(cleared.length, 1, "clears previous timer via clearTimeout");
      assert(cleared[0] === scheduled[0], "clears the first timer handle");
      eq(scheduled.length, 2, "schedules replacement timeout");
      eq(scheduled[1].ms, 5000, "replacement timeout uses 5000ms");
      eq(scheduled[1].unrefCalls, 1, "calls .unref() on replacement timeout handle");

      // Timeout callback hides the alert
      scheduled[1].fn();
      eq(el2.hidden, true, "5000ms timeout callback hides #yl-lazy-load-alert");

      // Browser numeric timer ID without .unref() does not throw
      let numericCleared = null;
      global.setTimeout = () => 42;
      global.clearTimeout = (id) => {
        numericCleared = id;
      };
      const el3 = utils.showLazyLoadAlert("Numeric timer");
      assert(el3 === el1 && el3._ylHideT === 42, "handles numeric browser timer IDs safely");
      assert(numericCleared === scheduled[1], "clears previous timer before setting numeric ID");
    } finally {
      if (prevDoc === undefined) delete global.document;
      else global.document = prevDoc;
      global.setTimeout = prevSetTimeout;
      global.clearTimeout = prevClearTimeout;
    }

    // Deduplication: main.js and cart.js delegate to utils.showLazyLoadAlert
    const mainSrc = fs.readFileSync(path.join(ROOT, "assets/js/main.js"), "utf8");
    const cartSrc = fs.readFileSync(path.join(ROOT, "assets/js/cart.js"), "utf8");
    assert(
      mainSrc.includes("utils.showLazyLoadAlert") && !mainSrc.includes("yl-lazy-load-alert"),
      "main.js delegates #yl-lazy-load-alert to utils.showLazyLoadAlert without duplication"
    );
    assert(
      cartSrc.includes("utils.showLazyLoadAlert") && !cartSrc.includes("yl-lazy-load-alert"),
      "cart.js delegates #yl-lazy-load-alert to utils.showLazyLoadAlert without duplication"
    );
  })();

  // Consolidated checkout, network, Stripe key, and free-shipping helpers
  eq(utils.DEFAULT_FREE_SHIP, 40, "DEFAULT_FREE_SHIP is exported as 40");
  eq(
    utils.freeShipThreshold({ freeShippingThreshold: 75 }),
    75,
    "freeShipThreshold reads positive threshold"
  );
  eq(
    utils.freeShipThreshold({ freeShippingThreshold: 0 }),
    0,
    "freeShipThreshold preserves 0 (disabled)"
  );
  eq(
    utils.freeShipThreshold({ freeShippingThreshold: -5 }),
    0,
    "freeShipThreshold clamps negative to 0"
  );
  eq(
    utils.freeShipThreshold({ freeShippingThreshold: "" }),
    40,
    "freeShipThreshold defaults on empty string"
  );
  eq(
    utils.freeShipThreshold({ freeShippingThreshold: "nope" }),
    40,
    "freeShipThreshold defaults on NaN"
  );
  eq(utils.freeShipThreshold({}), 40, "freeShipThreshold defaults when field missing");
  (function testFreeShipContentFallbackAndEnsureProductsData() {
    const prevProducts = globalThis.YL_PRODUCTS;
    const prevContent = globalThis.YL_CONTENT;
    try {
      delete globalThis.YL_PRODUCTS;
      globalThis.YL_CONTENT = { site: { freeShippingThreshold: 65 } };
      eq(
        utils.freeShipThreshold(),
        65,
        "freeShipThreshold reads YL_CONTENT.site.freeShippingThreshold when YL_PRODUCTS is absent"
      );
      globalThis.YL_PRODUCTS = { shop: { freeShippingThreshold: 50 }, products: [] };
      eq(
        utils.freeShipThreshold(),
        50,
        "freeShipThreshold prefers YL_PRODUCTS.shop over YL_CONTENT.site when both exist"
      );
      let appliedTo = null;
      const prevApply = globalThis.YL_APPLY_LIVE_SNAPSHOT;
      globalThis.YL_APPLY_LIVE_SNAPSHOT = (data) => {
        appliedTo = data;
      };
      try {
        let resolved = null;
        utils.ensureProductsDataLoaded().then((v) => {
          resolved = v;
        });
        assert(
          typeof utils.ensureProductsDataLoaded === "function",
          "ensureProductsDataLoaded is exported on YL_UTILS"
        );
        eq(
          appliedTo,
          globalThis.YL_PRODUCTS,
          "ensureProductsDataLoaded invokes YL_APPLY_LIVE_SNAPSHOT with YL_PRODUCTS"
        );
        void resolved;
      } finally {
        if (prevApply === undefined) delete globalThis.YL_APPLY_LIVE_SNAPSHOT;
        else globalThis.YL_APPLY_LIVE_SNAPSHOT = prevApply;
      }
    } finally {
      if (prevProducts === undefined) delete globalThis.YL_PRODUCTS;
      else globalThis.YL_PRODUCTS = prevProducts;
      if (prevContent === undefined) delete globalThis.YL_CONTENT;
      else globalThis.YL_CONTENT = prevContent;
    }
  })();

  eq(
    cartMod.getStripePublishableKey({ site: { stripePublishableKey: "  pk_test_1234567890  " } }),
    "pk_test_1234567890",
    "getStripePublishableKey trims and accepts valid pk_ keys"
  );
  eq(
    cartMod.getStripePublishableKey({ site: { stripePublishableKey: "pk_short" } }),
    "",
    "getStripePublishableKey rejects keys shorter than 10 chars"
  );
  eq(
    cartMod.getStripePublishableKey({ site: { stripePublishableKey: "sk_test_1234567890" } }),
    "",
    "getStripePublishableKey rejects non-pk_ keys"
  );
  eq(
    cartMod.getStripePublishableKey(null),
    "",
    "getStripePublishableKey returns empty string for null"
  );

  assert(
    typeof cartOpsMod.isValidGiftEmail === "function",
    "cart-ops.js exports moved isValidGiftEmail()"
  );
  assert(
    typeof cartMod.getGiftWrapConfig === "function",
    "cart.js exports moved getGiftWrapConfig()"
  );

  const prevWinConsolidated = global.window;
  try {
    let capturedPost = null;
    global.window = {
      YL_T: (key, vars) =>
        key === "cart.err_sold_out"
          ? "Sold out!"
          : key === "tpl.err_min_order"
            ? `Min $${vars.min}`
            : key,
      YL_FETCH_JSON: {
        fetchWithTimeoutJson: (url, opts, timeoutMs) => {
          capturedPost = { url, opts, timeoutMs };
          return Promise.resolve({ ok: true, isJson: true, data: { ok: 1 } });
        }
      },
      YL_CHECKOUT_UTILS: { loadStripeJs: () => Promise.resolve("stub") }
    };

    eq(
      cartMod.serverErrorCopy("sold_out", null, "Fallback"),
      "Sold out!",
      "serverErrorCopy maps cart.err_<code> without params"
    );
    eq(
      cartMod.serverErrorCopy("min_order", { min: 20 }, "Fallback"),
      "Min $20",
      "serverErrorCopy maps tpl.err_<code> with params"
    );
    eq(
      cartMod.serverErrorCopy("INVALID-CODE", null, "Fallback"),
      "Fallback",
      "serverErrorCopy falls back on invalid errorCode characters"
    );
    eq(
      cartMod.serverErrorCopy("", null, "Fallback"),
      "Fallback",
      "serverErrorCopy falls back on empty code"
    );

    await utils.postJson("/api/test", { a: 1 }, 9000);
    eq(capturedPost.url, "/api/test", "postJson forwards URL to YL_FETCH_JSON");
    eq(capturedPost.opts.method, "POST", "postJson uses POST method");
    eq(capturedPost.opts.body, '{"a":1}', "postJson serializes JSON body");
    eq(capturedPost.timeoutMs, 9000, "postJson forwards timeoutMs");

    const loadedCu = await utils.loadModule("checkout-utils", "YL_CHECKOUT_UTILS");
    assert(
      typeof loadedCu.loadStripeJs === "function",
      "loadModule resolves window.YL_CHECKOUT_UTILS first"
    );

    // In a browser VM without DOM or YL_CHECKOUT_UTILS, embedded-checkout/express-checkout reject with canonical message
    const utilsSrc = fs.readFileSync(path.join(ROOT, "assets/js/storefront-utils.js"), "utf8");
    const embeddedSrc = fs.readFileSync(path.join(ROOT, "assets/js/embedded-checkout.js"), "utf8");
    const bareCtx = vm.createContext({ globalThis: {} });
    bareCtx.globalThis = bareCtx;
    bareCtx.window = bareCtx;
    vm.runInContext(utilsSrc, bareCtx, { filename: "storefront-utils.js" });
    vm.runInContext(embeddedSrc, bareCtx, { filename: "embedded-checkout.js" });
    let rejectedMsg = "";
    try {
      await bareCtx.YL_EMBEDDED_CHECKOUT.open("pk_test_1234567890", "cs_secret_123");
    } catch (e) {
      rejectedMsg = e && e.message;
    }
    eq(
      rejectedMsg,
      "Checkout utilities unavailable",
      "embedded-checkout loadCheckoutUtils rejects with canonical error when loader is unavailable"
    );
  } finally {
    if (prevWinConsolidated === undefined) delete global.window;
    else global.window = prevWinConsolidated;
  }

  // Zero duplicate helper definitions across consolidated cart/checkout modules
  const cartSrc = fs.readFileSync(path.join(ROOT, "assets/js/cart.js"), "utf8");
  const cartCheckoutSrc = fs.readFileSync(path.join(ROOT, "assets/js/cart-checkout.js"), "utf8");
  const cartMilestonesSrc = fs.readFileSync(
    path.join(ROOT, "assets/js/cart-milestones.js"),
    "utf8"
  );
  const promoBannerSrc = fs.readFileSync(path.join(ROOT, "assets/js/promo-banner.js"), "utf8");
  const cartAttendeesSrc = fs.readFileSync(path.join(ROOT, "assets/js/cart-attendees.js"), "utf8");
  const webmcpSrc = fs.readFileSync(path.join(ROOT, "assets/js/webmcp-tools.js"), "utf8");

  assert(!/var DEFAULT_FREE_SHIP\s*=/.test(cartSrc), "cart.js has no duplicate DEFAULT_FREE_SHIP");
  assert(
    !/var DEFAULT_FREE_SHIP\s*=/.test(cartMilestonesSrc),
    "cart-milestones.js has no duplicate DEFAULT_FREE_SHIP"
  );
  assert(
    !/fetchWithTimeoutJson/.test(cartCheckoutSrc),
    "cart-checkout.js delegates postJson instead of duplicating fetchWithTimeoutJson"
  );
  assert(
    !/stripePublishableKey/.test(cartCheckoutSrc),
    "cart-checkout.js delegates getStripePublishableKey instead of duplicating it"
  );
  assert(
    !/Promise\.resolve\(null\)/.test(cartCheckoutSrc),
    "cart-checkout.js loadCheckoutUtils no longer resolves null when unavailable"
  );
  assert(
    promoBannerSrc.includes("utils.GIFT_CARD_ID"),
    "promo-banner.js reads GIFT_CARD_ID from storefront-utils"
  );
  assert(
    cartAttendeesSrc.includes("TICKET_ID_PREFIX") && cartAttendeesSrc.includes("YL_UTILS"),
    "cart-attendees.js reads TICKET_ID_PREFIX from storefront-utils"
  );
  assert(
    webmcpSrc.includes("u.freeShipThreshold") && webmcpSrc.includes("u.shipsNothing"),
    "webmcp-tools.js delegates freeShipThreshold and shipsNothing to storefront-utils"
  );

  console.log(`\nstorefront-utils.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
