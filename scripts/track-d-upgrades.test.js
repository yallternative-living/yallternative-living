/**
 * @fileoverview Unit tests for Track D build/SEO/PWA/UCP/OG/perf upgrades.
 * Run: node scripts/track-d-upgrades.test.js
 */

const fs = require("fs");
const path = require("path");
const yaml = require("js-yaml");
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
  },
  {
    id: "frankincense-salve",
    name: "Frankincense Salve",
    category: "salves",
    price: 20,
    blurb: "Mixed by hand in a 2 oz tin in Landrum, SC.",
    image: "assets/img/frankincense-salve.jpg",
    inStock: true,
    variants: {
      name: "Size",
      options: [
        { label: "2 oz", priceDelta: 0 },
        { label: "1 oz", priceDelta: -6 }
      ]
    }
  },
  {
    id: "protection-keychain",
    name: "Protection Potion Keychain",
    category: "potions",
    price: 8,
    blurb: "Mini spell jar clipped to a sturdy keyring.",
    image: "assets/img/protection-keychain.jpg",
    inStock: true,
    variants: {
      name: "Blend",
      options: [
        { label: "Black Lava & Pink Himalayan Salt", priceDelta: 0 },
        { label: "Black Lava Salt & Rosemary", priceDelta: 0 }
      ]
    }
  }
];

const xml = generateMerchantFeed(
  sampleProducts,
  { apparel: "Apparel", salves: "Salves", potions: "Potions" },
  "https://yallternativeliving.com",
  { freeShippingThreshold: 40 }
);

const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
assert(
  items.length === 8,
  "emits 3 tee + 1 sleep salve + 2 frankincense salve + 2 keychain items (excludes gift card)"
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
const salve1ozItem = items.find((i) => i.includes("<g:id>frankincense-salve-1-oz</g:id>"));
assert(
  salve1ozItem && salve1ozItem.includes("in a 1 oz tin") && !salve1ozItem.includes("2 oz"),
  "substitutes active 1 oz size into frankincense-salve-1-oz description"
);
const keychainItems = items.filter((i) =>
  i.includes("<g:item_group_id>protection-keychain</g:item_group_id>")
);
assert(
  keychainItems.length === 2 &&
    keychainItems.every(
      (i) =>
        i.includes("<g:age_group>adult</g:age_group>") &&
        i.includes("<g:gender>unisex</g:gender>") &&
        i.includes("<g:color>Black</g:color>") &&
        i.includes("<g:material>") &&
        i.includes("<g:attribute_name>Blend</g:attribute_name>") &&
        !i.includes("<g:size>")
    ),
  "protection-keychain emits US apparel attributes, g:material, g:product_detail, and omits blend labels from g:size"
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
const dependabotPath = path.join(ROOT, ".github/dependabot.yml");
assert(fs.existsSync(dependabotPath), ".github/dependabot.yml exists");
const dependabot = yaml.load(fs.readFileSync(dependabotPath, "utf8"));
assert(
  dependabot && dependabot.version === 2 && Array.isArray(dependabot.updates),
  ".github/dependabot.yml parses as valid Dependabot v2 config with updates array"
);
const npmUpdate = (dependabot.updates || []).find((u) => u["package-ecosystem"] === "npm");
const actionsUpdate = (dependabot.updates || []).find(
  (u) => u["package-ecosystem"] === "github-actions"
);
assert(Boolean(npmUpdate), ".github/dependabot.yml defines an npm update entry");
assert(Boolean(actionsUpdate), ".github/dependabot.yml defines a github-actions update entry");

if (npmUpdate) {
  assert(
    npmUpdate.schedule &&
      npmUpdate.schedule.interval === "weekly" &&
      npmUpdate.schedule.day === "monday",
    "npm Dependabot entry preserves weekly Monday schedule"
  );
  assert(
    npmUpdate["commit-message"] && npmUpdate["commit-message"].prefix === "chore(deps)",
    "npm Dependabot entry preserves chore(deps) commit prefix"
  );
  assert(
    Array.isArray(npmUpdate.labels) && npmUpdate.labels.includes("dependencies"),
    "npm Dependabot entry preserves dependencies label"
  );
  assert(
    npmUpdate.cooldown && npmUpdate.cooldown["default-days"] === 7,
    "npm Dependabot entry configures a 7-day cooldown"
  );
  const npmGroups =
    npmUpdate.groups && typeof npmUpdate.groups === "object" ? Object.values(npmUpdate.groups) : [];
  assert(
    npmGroups.length > 0 &&
      npmGroups.some(
        (g) =>
          g &&
          g["dependency-type"] === "development" &&
          Array.isArray(g["update-types"]) &&
          g["update-types"].includes("minor") &&
          g["update-types"].includes("patch") &&
          !g["update-types"].includes("major")
      ),
    "npm Dependabot entry groups minor/patch devDependencies while keeping major updates ungrouped"
  );
  assert(
    Array.isArray(npmUpdate.ignore) &&
      npmUpdate.ignore.some(
        (rule) =>
          rule &&
          rule["dependency-name"] === "@sveltia/cms" &&
          Array.isArray(rule["update-types"]) &&
          rule["update-types"].includes("version-update:semver-minor") &&
          rule["update-types"].includes("version-update:semver-patch")
      ),
    "npm Dependabot entry ignores routine @sveltia/cms minor/patch updates"
  );
}

if (actionsUpdate) {
  assert(
    actionsUpdate.schedule &&
      actionsUpdate.schedule.interval === "weekly" &&
      actionsUpdate.schedule.day === "monday",
    "github-actions Dependabot entry preserves weekly Monday schedule"
  );
  assert(
    actionsUpdate["commit-message"] && actionsUpdate["commit-message"].prefix === "chore(ci)",
    "github-actions Dependabot entry preserves chore(ci) commit prefix"
  );
  assert(
    Array.isArray(actionsUpdate.labels) && actionsUpdate.labels.includes("dependencies"),
    "github-actions Dependabot entry preserves dependencies label"
  );
  assert(
    actionsUpdate.cooldown && actionsUpdate.cooldown["default-days"] === 7,
    "github-actions Dependabot entry configures a 7-day cooldown"
  );
  const actionGroups =
    actionsUpdate.groups && typeof actionsUpdate.groups === "object"
      ? Object.values(actionsUpdate.groups)
      : [];
  assert(
    actionGroups.length > 0 &&
      actionGroups.some(
        (g) =>
          g &&
          Array.isArray(g["update-types"]) &&
          g["update-types"].includes("minor") &&
          g["update-types"].includes("patch") &&
          !g["update-types"].includes("major")
      ),
    "github-actions Dependabot entry groups minor/patch action updates while keeping major updates ungrouped"
  );
}

if (passed === 0) {
  console.error("track-d-upgrades.test.js: 0 assertions ran!");
  process.exit(1);
}
console.log(`\ntrack-d-upgrades.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
