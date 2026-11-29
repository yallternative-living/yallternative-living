/**
 * @fileoverview Unit tests for Track D build/SEO/PWA/UCP/OG/perf upgrades.
 * Run: node scripts/track-d-upgrades.test.js
 */

const fs = require("fs");
const path = require("path");
const { generateMerchantFeed } = require("./build-site-data.js");
const { wrapLines } = require("./generate-og-cards.js");

const ROOT = path.join(__dirname, "..");

let passed = 0;
let failed = 0;

function assert(cond, label) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error("  FAIL: " + label);
  }
}

console.log("Testing Google Merchant Center per-variant feed generation...");

const sampleProducts = [
  {
    id: "unisex-tshirt",
    sku: "YL-TEE",
    name: "Unisex T-Shirt",
    category: "apparel",
    price: 31,
    description: "Soft cotton tee",
    image: "assets/img/unisex-tshirt.jpg",
    inStock: true,
    variants: {
      name: "Size",
      options: [
        { label: "S", priceDelta: 0, soldOut: false },
        { label: "L", priceDelta: 0, soldOut: false },
        { label: "XL", priceDelta: 2, soldOut: true }
      ]
    }
  },
  {
    id: "sleep-salve",
    sku: "YL-SLEEP",
    name: "Sleep Salve",
    category: "salves",
    price: 20,
    description: "Magnesium bedtime salve",
    image: "assets/img/sleep-salve.jpg",
    inStock: true
  },
  {
    id: "yallternative-gift-card",
    name: "Gift Card",
    category: "gifts",
    price: 25,
    image: "assets/img/gift-card.jpg",
    inStock: true
  }
];

const xml = generateMerchantFeed(
  sampleProducts,
  { apparel: "Apparel", salves: "Salves" },
  "https://yallternativeliving.com",
  { freeShippingThreshold: 40 }
);

const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
assert(
  items.length === 4,
  "emits 3 variant items for tee + 1 single item for salve (excludes gift card)"
);
assert(
  xml.indexOf("yallternative-gift-card") === -1,
  "excludes digital gift card from Merchant feed"
);
assert(
  !/<g:size>[^<]*\/[^<]*<\/g:size>/.test(xml),
  "never packs multiple sizes like S/L/XL into one g:size"
);
assert(
  xml.indexOf("<g:item_group_id>unisex-tshirt</g:item_group_id>") !== -1,
  "groups multi-variant apparel with g:item_group_id"
);
assert(xml.indexOf("?variant=XL") !== -1, "links each variant item to its ?variant= deep-link URL");
assert(
  xml.indexOf("<g:price>33.00 USD</g:price>") !== -1,
  "computes exact per-variant priceDelta for XL"
);
assert(
  xml.indexOf("<g:availability>out_of_stock</g:availability>") !== -1,
  "marks soldOut variant as out_of_stock"
);

console.log("Testing OG card text wrapping helper...");
const wrapped = wrapLines("Hush Y'all Magnesium Arnica Sleep Salve for Restful Nights", 22, 3);
assert(wrapped.length >= 2 && wrapped.length <= 3, "wraps long product titles within 3 lines");
assert(
  wrapped.every((l) => l.length <= 23),
  "each wrapped line respects max width"
);

console.log("Testing PWA manifest & Dependabot config...");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "site.webmanifest"), "utf8"));
const anyIcons = (manifest.icons || []).filter((i) => i.purpose === "any");
const maskIcons = (manifest.icons || []).filter((i) => i.purpose === "maskable");
assert(
  anyIcons.length >= 2 && maskIcons.length >= 2,
  "manifest declares separate any and maskable icons"
);
assert(
  maskIcons.every((m) => anyIcons.every((a) => a.src !== m.src)),
  "maskable icons use dedicated safe-zone padded artwork distinct from any icons"
);
assert(
  Array.isArray(manifest.shortcuts) && manifest.shortcuts.length >= 3,
  "manifest defines PWA shortcuts"
);
assert(
  Array.isArray(manifest.categories) && manifest.categories.includes("shopping"),
  "manifest sets shopping category"
);
assert(fs.existsSync(path.join(ROOT, ".github/dependabot.yml")), ".github/dependabot.yml exists");

if (passed === 0) {
  console.error("track-d-upgrades.test.js: 0 assertions ran!");
  process.exit(1);
}
console.log(`\ntrack-d-upgrades.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
