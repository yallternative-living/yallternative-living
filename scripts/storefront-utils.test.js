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
const utils = require("../assets/js/storefront-utils.js");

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
  "todayInEastern",
  "getVolumePricingRules",
  "bundlePriceFor",
  "bundleMembersAvailable",
  "rootAbsImage",
  "getLoyaltyConfig",
  "escapeHtml",
  "safeLinkUrl",
  "normalizeGiftCardCode",
  "readJsonSafely",
  "money"
];

console.log("Running storefront-utils.js unit tests...\n");

/* 1. Module exports & UMD browser global parity */
EXPECTED_HELPERS.forEach((name) => {
  assert(typeof utils[name] === "function", `module.exports exposes ${name}()`);
});

(function testBrowserUmd() {
  const src = fs.readFileSync(path.join(ROOT, "assets/js/storefront-utils.js"), "utf8");
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: "storefront-utils.js" });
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
    browserUtils.normalizeGiftCardCode("yall abcd 1234 efgh"),
    utils.normalizeGiftCardCode("yall abcd 1234 efgh"),
    "browser and Node normalizeGiftCardCode match"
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

/* 4. normalizeGiftCardCode */
eq(utils.normalizeGiftCardCode(null), "", "normalizeGiftCardCode(null) -> empty");
eq(
  utils.normalizeGiftCardCode("yall abcd 2345 efgh"),
  "YALL-ABCD-2345-EFGH",
  "normalizes 12-char body into hyphenated groups of 4"
);
eq(
  utils.normalizeGiftCardCode("yall-12345678"),
  "YALL-12345678",
  "preserves single dash for legacy 8-char codes"
);
eq(utils.normalizeGiftCardCode("OTHER123"), "OTHER123", "leaves non-YALL prefix intact");
eq(utils.normalizeGiftCardCode("yall"), "YALL", "handles bare YALL prefix");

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
assert(
  /^\d{4}-\d{2}-\d{2}$/.test(utils.todayInEastern()),
  "todayInEastern returns YYYY-MM-DD format"
);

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
      /function\s+(todayInEastern|attrEsc|safeLinkUrl|rootAbsImage|getVolumePricingRules|getProductMap|bundlePriceFor|bundleMembersAvailable|getLoyaltyConfig)\s*\(/
    ],
    [
      "assets/js/cart.js",
      /function\s+(bundlePriceDollars|rootRelativeImage|getVolumePricingRules|normalizeGiftCardCode|readJsonSafely|money|todayInEasternCart|bundleMembersAvailable|getLoyaltyConfig|getCartProductMap|escapeHtml)\s*\(/
    ],
    ["assets/js/gift-card.js", /function\s+(money|normalizeGiftCardCode|readJson|escapeHtml)\s*\(/],
    ["assets/js/markdown.js", /function\s+(escapeHtml|safeLinkUrl)\s*\(/],
    ["assets/js/thank-you.js", /function\s+money\s*\(/],
    ["assets/js/modules/ugc-feed.js", /function\s+attrEsc\s*\(/]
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

  const htmlFiles = [
    ...fs.readdirSync(ROOT).filter((f) => f.endsWith(".html")),
    ...fs
      .readdirSync(path.join(ROOT, "products"))
      .filter((f) => f.endsWith(".html"))
      .map((f) => "products/" + f),
    ...fs
      .readdirSync(path.join(ROOT, "journal"))
      .filter((f) => f.endsWith(".html"))
      .map((f) => "journal/" + f)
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

/* 11. readJsonSafely (async) */
Promise.all([
  utils.readJsonSafely(null),
  utils.readJsonSafely({}),
  utils.readJsonSafely({
    json() {
      throw new Error("sync boom");
    }
  }),
  utils.readJsonSafely({
    json() {
      return Promise.reject(new Error("async boom"));
    }
  }),
  utils.readJsonSafely({
    json() {
      return Promise.resolve({ ok: true, balance: 25 });
    }
  })
]).then(([r1, r2, r3, r4, r5]) => {
  eq(r1, null, "readJsonSafely(null) resolves null");
  eq(r2, null, "readJsonSafely({}) resolves null");
  eq(r3, null, "readJsonSafely sync throw resolves null");
  eq(r4, null, "readJsonSafely rejection resolves null");
  eq(r5, { ok: true, balance: 25 }, "readJsonSafely returns parsed JSON");

  console.log(`\nstorefront-utils.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
});
