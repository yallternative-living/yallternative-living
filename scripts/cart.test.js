/**
 * @fileoverview Unit tests for the browser-side cart functionality in assets/js/cart.js
 * Run: node scripts/cart.test.js
 */

const storage = new Map();
const mockLocalStorage = {
  getItem: (key) => storage.get(key) || null,
  setItem: (key, val) => storage.set(key, String(val)),
  removeItem: (key) => storage.delete(key),
  clear: () => storage.clear()
};

const { createMockElement } = require("./lib/mock-dom.js");

const CART_MOCK_OPTS = {
  autoCreateQuerySelector: true,
  overrides: {
    // Test-only: run the handlers a real click would.
    _fire: function (type) {
      (this._listeners[type] || []).slice().forEach((fn) =>
        fn({
          type,
          target: this,
          preventDefault: () => {},
          stopPropagation: () => {}
        })
      );
    }
  }
};
const createEl = (tagName = "div") => createMockElement(tagName, CART_MOCK_OPTS);

const mockDocument = {
  documentElement: createEl("html"),
  createElement: (tag) => createEl(tag),
  body: createEl("body"),
  addEventListener: () => {},
  readyState: "complete",
  querySelectorAll: function () {
    return [createEl("div")];
  }
};

/* Listeners cart.js puts on window, kept so a test can fire one: `pageshow`
   is how a page restored from the back/forward cache finds out. */
const windowListeners = {};
const mockWindow = {
  document: mockDocument,
  localStorage: mockLocalStorage,
  addEventListener: (type, fn) => {
    (windowListeners[type] = windowListeners[type] || []).push(fn);
  },
  YL_CONTENT: { site: { loyaltyPointsPerDollar: 1 } }
};

global.window = mockWindow;
global.document = mockDocument;
global.localStorage = mockLocalStorage;
global.crypto = { randomUUID: () => "uuid-1234" };

require("../assets/js/cart.js");

const YLCart = global.window.YLCart;

let passed = 0;
let failed = 0;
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

/* `checkedAt` is the wall clock at normalization (when the Worker last confirmed
   the code); the shape assertions below compare the code's terms, not the time. */
function stripCheckedAt(obj) {
  if (!obj || typeof obj !== "object") return obj;
  const copy = { ...obj };
  delete copy.checkedAt;
  return copy;
}

function assert(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

/* The top-level elements of an HTML fragment, as {tag, className, html}
   (html is the element's outer HTML). A depth-counting tag scanner -- the
   fragments here are cart.js's own well-formed template output -- so that a
   structural assertion reads the markup render() wrote rather than the mock
   DOM's querySelector(), which answers every selector with an element. */
const VOID_TAGS = new Set(["input", "br", "img", "hr", "meta", "link", "source", "wbr"]);
function topLevelElements(html) {
  const out = [];
  const tagRe = /<(\/)?([a-zA-Z][\w-]*)\b([^>]*)>/g;
  let depth = 0;
  let current = null;
  let m;
  while ((m = tagRe.exec(html))) {
    const closing = !!m[1];
    const tag = m[2].toLowerCase();
    const selfClosing = VOID_TAGS.has(tag) || /\/\s*$/.test(m[3]);
    if (closing) {
      depth--;
      if (depth === 0 && current) {
        current.html = html.slice(current.start, tagRe.lastIndex);
        out.push(current);
        current = null;
      }
      continue;
    }
    if (depth === 0) {
      const cls = /\bclass="([^"]*)"/.exec(m[3]);
      current = { tag, className: cls ? cls[1] : "", start: m.index };
      if (selfClosing) {
        current.html = m[0];
        out.push(current);
        current = null;
        continue;
      }
    }
    if (!selfClosing) depth++;
  }
  return out;
}

console.log("Running cart.js browser-side unit tests...\n");

/* Test load/save persistence */
storage.clear();
YLCart.clear();
eq(YLCart.items(), [], "clear resets items");
eq(YLCart.count(), 0, "clear resets count");

// Manually seed local storage
const mockItems = [{ id: "test", qty: 2, price: 10, name: "Test Item" }];
storage.set("yl-cart-v1", JSON.stringify(mockItems));

// Re-initialize to trigger load()
YLCart.init({ force: true });

eq(YLCart.items().length, 1, "load() reads from localStorage");
eq(YLCart.items()[0].id, "test", "load() sets correct items");
eq(YLCart.count(), 2, "count() matches loaded quantities");

/* The cart is persisted as {version, items} rather than a bare array, so
   these read it back through the same envelope the browser writes. */
function storedCart() {
  const raw = storage.get("yl-cart-v1");
  return raw ? JSON.parse(raw) : null;
}
function storedItems() {
  const parsed = storedCart();
  if (!parsed) return [];
  return Array.isArray(parsed) ? parsed : parsed.items || [];
}

// Add an item using YLCart.addCustomBox (which triggers save)
YLCart.addCustomBox({ productIds: ["p1", "p2"], price: 30 });
eq(YLCart.items().length, 2, "addCustomBox adds to items");
const savedData = storedItems();
eq(savedData.length, 2, "save() writes back to localStorage");
assert(
  savedData.some((i) => i.id === "custom-box"),
  "save() includes the added item"
);

// Verify Drawer Rendering
// We need to trigger render(), which is called by openDrawer() and addCustomBox()
// The drawer is appended to the body
const drawer = mockDocument.body.children.find((el) => el.id === "yl-cart-drawer");
assert(drawer != null, "Drawer element is appended to body");

if (drawer) {
  const itemsEl = drawer.querySelector("#yl-cart-items");
  assert(itemsEl.innerHTML.includes("Test Item"), "render() populates items correctly");
  assert(
    itemsEl.innerHTML.includes("Build-Your-Own Box"),
    "render() populates custom box correctly"
  );

  const footEl = drawer.querySelector("#yl-cart-foot");
  assert(footEl.innerHTML.includes("Subtotal"), "render() populates subtotal footer");

  /* The footer's two regions, read out of the markup render() actually
     wrote. This mock's querySelector() hands back an element for ANY
     selector, so asserting `footEl.querySelector(".yl-cart-foot-dock
     .yl-cart-checkout")` proved nothing: deleting both wrapper divs from
     cart.js left the suite green (red team, 2026-10-09). The structure is
     parsed from innerHTML instead. */
  const footHtml = footEl.innerHTML;
  const topLevel = topLevelElements(footHtml);
  eq(
    topLevel.map((e) => e.className),
    ["yl-cart-foot-scroll", "yl-cart-foot-dock"],
    "footer is exactly two top-level regions: the scroll area, then the dock"
  );
  const scrollRegion = (topLevel[0] && topLevel[0].html) || "";
  const dockRegion = (topLevel[1] && topLevel[1].html) || "";
  const footerParts = {
    checkout: 'class="btn btn-primary btn-block yl-cart-checkout"',
    "estimated total": "yl-cart-total-due",
    "pick-up checkbox": 'id="yl-cart-pickup-checkbox"',
    "gift order checkbox": 'id="yl-cart-giftorder-checkbox"',
    "gift card prompt": 'class="yl-cart-giftcard-toggle"',
    "promo code prompt": "yl-cart-promo-toggle",
    "subtotal breakdown": 'class="yl-cart-breakdown"',
    "shipping row": "yl-cart-total-shipping",
    "checkout error slot": 'class="yl-cart-error-slot"',
    "Share Cart": "yl-cart-share-btn",
    "fine print": "yl-cart-note"
  };
  Object.keys(footerParts).forEach((name) => {
    assert(
      footHtml.split(footerParts[name]).length === 2,
      "footer renders the " + name + " exactly once"
    );
  });
  /* The dock is the money and the button: Subtotal, Shipping and the total
     they add up to, then the slot a checkout error is written into, then
     Checkout. The breakdown used to scroll, which left "Estimated total $28"
     docked over an $18 line with the $10 of shipping out of sight (2026-12
     rendered audit). */
  [
    "subtotal breakdown",
    "shipping row",
    "estimated total",
    "checkout error slot",
    "checkout"
  ].forEach((name) => {
    assert(dockRegion.includes(footerParts[name]), name + " is in the dock");
    assert(!scrollRegion.includes(footerParts[name]), name + " is not in the scroll area");
  });
  /* Nothing a shopper types into or toggles belongs in the dock: that is
     what once grew it to 289px and squeezed the scroll area to 12px. */
  [
    "pick-up checkbox",
    "gift order checkbox",
    "gift card prompt",
    "promo code prompt",
    "Share Cart",
    "fine print"
  ].forEach((name) => {
    assert(scrollRegion.includes(footerParts[name]), name + " is in the scroll area");
    assert(!dockRegion.includes(footerParts[name]), name + " is not in the dock");
  });
  const inOrder = (html, names) =>
    names.every((name, i) => {
      const at = html.indexOf(footerParts[name]);
      return at !== -1 && (i === 0 || at > html.indexOf(footerParts[names[i - 1]]));
    });
  assert(
    inOrder(dockRegion, [
      "subtotal breakdown",
      "estimated total",
      "checkout error slot",
      "checkout"
    ]),
    "dock reads breakdown, total, error slot, Checkout: an error lands ABOVE the button"
  );
  assert(
    inOrder(scrollRegion, [
      "gift card prompt",
      "promo code prompt",
      "pick-up checkbox",
      "gift order checkbox",
      "Share Cart",
      "fine print"
    ]),
    "scroll area leads with what changes the price: codes, pick-up, then the gift note"
  );
  assert(!/<(input|select|textarea)\b/.test(dockRegion), "dock holds no form field");

  // Test drawer state
  YLCart.open();
  assert(drawer.getAttribute("data-open") === "true", "open() sets data-open");

  YLCart.close();
  assert(drawer.getAttribute("data-open") === null, "close() removes data-open");
}

// Malformed JSON recovery
storage.set("yl-cart-v1", "{bad json}");
YLCart.init({ force: true });
eq(YLCart.items(), [], "load() recovers from malformed JSON");
/* The stored payload is versioned, and a pre-version bare array -- which is
   what every existing shopper has in localStorage right now -- still loads
   and is rewritten in the new shape on the next save. */
storage.set(
  "yl-cart-v1",
  JSON.stringify([{ id: "legacy-item", qty: 3, price: 5, name: "Legacy Item" }])
);
YLCart.init({ force: true });
eq(YLCart.items().length, 1, "load() migrates a pre-version bare array");
eq(YLCart.count(), 3, "load() keeps quantities through the migration");
YLCart.addCustomBox({ productIds: ["p1"], price: 12 });
eq(storedCart().version, 1, "save() writes a versioned cart envelope");
assert(Array.isArray(storedCart().items), "save() keeps the lines under .items");
eq(storedItems().length, 2, "a migrated cart keeps its original line");

/* ==========================================================
   freeShipThreshold(): reads YL_PRODUCTS.shop.freeShippingThreshold
   ----------------------------------------------------------
   The drawer's free-shipping progress line used to be driven by a
   `window.YL_FREE_SHIP` global that nothing on the site ever assigned, so the
   threshold silently pinned to the DEFAULT_FREE_SHIP fallback of 40 no matter
   what products.json said. Editing shop.freeShippingThreshold moved the number
   on the product cards but not in the cart, so the two disagreed. The helper
   now reads the same products.json field the rest of the site does.

   Scope note: cart-engine.test.js covers freeShipThreshold() as a pure
   function (return values for configured / 0 / missing / non-numeric inputs).
   This block deliberately does NOT re-assert those numbers. It covers the
   layer above -- that render() actually threads the resolved threshold into
   the drawer copy a shopper reads -- which is where the original drift lived:
   the helper and the rendered promise disagreeing.

   These assertions therefore drive the helper through its observable output:
   the drawer footer rendered by render(), which openDrawer() calls.

   This block sets up its own cart state and restores every global it touches,
   so it neither depends on nor disturbs the sections above.
   ========================================================== */
const savedYlProducts = mockWindow.YL_PRODUCTS;
const savedYlFreeShip = mockWindow.YL_FREE_SHIP;

// $50 of physical (non-gift-card) goods: enough to clear a 40 threshold and
// fall short of a 75 one, so the two cases produce different copy.
function seedPhysicalCart() {
  storage.set(
    "yl-cart-v1",
    JSON.stringify([{ id: "physical-item", qty: 2, price: 25, name: "Physical Item" }])
  );
  YLCart.init({ force: true });
}

function drawerFootHTML() {
  YLCart.open();
  const drawerNode = mockDocument.body.children.find((child) => child.id === "yl-cart-drawer");
  const milestones = drawerNode.querySelector("#yl-cart-milestones-slot");
  const el = drawerNode.querySelector("#yl-cart-foot");
  YLCart.close();
  return (milestones ? milestones.innerHTML : "") + el.innerHTML;
}

seedPhysicalCart();
eq(YLCart.items().length, 1, "free-ship fixture seeded a single physical line");

// Fallback: no YL_PRODUCTS at all -> DEFAULT_FREE_SHIP of 40, which $50 clears.
delete mockWindow.YL_PRODUCTS;
let footHTML = drawerFootHTML();
assert(
  footHTML.includes("Free Tracked Shipping") && footHTML.includes("unlocked"),
  "freeShipThreshold falls back to 40 when YL_PRODUCTS is absent ($50 cart qualifies)"
);

// Configured: 75 leaves $25 to go, so the copy must switch to the shortfall
// message AND name the exact remaining amount.
mockWindow.YL_PRODUCTS = { shop: { freeShippingThreshold: 75 } };
footHTML = drawerFootHTML();
assert(
  footHTML.includes("Add $25 for Free Tracked Shipping!"),
  "freeShipThreshold uses configured 75 (a $50 cart is $25.00 short)"
);
assert(
  !footHTML.includes("unlocked"),
  "freeShipThreshold does not report free shipping unlocked below the configured threshold"
);

// A configured threshold the $50 cart clears must flip the copy back, proving
// the helper tracks the config rather than latching onto one branch.
mockWindow.YL_PRODUCTS = { shop: { freeShippingThreshold: 30 } };
footHTML = drawerFootHTML();
assert(
  footHTML.includes("unlocked"),
  "freeShipThreshold uses configured 30 (a $50 cart qualifies)"
);

// Regression pin for the actual bug: the OLD implementation read
// window.YL_FREE_SHIP. Setting only that global must now change nothing --
// this assertion is what fails if the helper is reverted to the old source.
delete mockWindow.YL_PRODUCTS;
mockWindow.YL_FREE_SHIP = 500;
footHTML = drawerFootHTML();
assert(
  footHTML.includes("unlocked"),
  "freeShipThreshold ignores the stale YL_FREE_SHIP global (reads products.json config only)"
);
assert(
  !footHTML.includes("Add $450"),
  "freeShipThreshold does not resurrect YL_FREE_SHIP as the threshold source"
);

/* A threshold of 0 is the CMS's documented "disable free shipping" switch
   ("Set to 0 to disable", admin/config.yml), NOT an unusable value: the drawer
   must drop the whole progress meter rather than fall back to 40 and keep
   advertising a tier checkout no longer honours. */
mockWindow.YL_FREE_SHIP = savedYlFreeShip;
mockWindow.YL_PRODUCTS = { shop: { freeShippingThreshold: 0 } };
footHTML = drawerFootHTML();
assert(
  !footHTML.includes("free shipping") &&
    !footHTML.includes("Free Tracked Shipping") &&
    !footHTML.includes("yl-cart-ship") &&
    !footHTML.includes("yl-cart-milestones"),
  "drawer drops the free-shipping meter entirely when the threshold is 0 (disabled)"
);
assert(footHTML.includes("Subtotal"), "drawer still renders its subtotal with free shipping off");

// Genuinely unusable values fall back to 40 rather than rendering NaN copy.
for (const bad of ["not-a-number", null, undefined, ""]) {
  mockWindow.YL_PRODUCTS = { shop: { freeShippingThreshold: bad } };
  footHTML = drawerFootHTML();
  assert(
    footHTML.includes("unlocked") && !footHTML.includes("NaN"),
    `drawer falls back to the default threshold for unusable value ${JSON.stringify(bad)}`
  );
}

/* ==========================================================
   Multi-Tier Milestone Progress Meter DOM Suite (R3)
   ========================================================== */
mockWindow.YL_PRODUCTS = {
  shop: {
    shippingMilestones: [
      { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
      { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
    ]
  }
};

// 1. Tier 0 ($25 subtotal) -> Short of $40 milestone 1
storage.set(
  "yl-cart-v1",
  JSON.stringify([{ id: "item-25", qty: 1, price: 25.0, name: "Item 25" }])
);
YLCart.init({ force: true });
footHTML = drawerFootHTML();

assert(
  footHTML.includes("Add $15 for Free Tracked Shipping!"),
  "Multi-tier DOM: $25 subtotal shows countdown to $40 shipping threshold"
);
assert(
  footHTML.includes('role="progressbar"'),
  "Multi-tier DOM: Progress bar includes role='progressbar'"
);
assert(
  footHTML.includes('aria-valuenow="25"'),
  "Multi-tier DOM: aria-valuenow reflects current physical subtotal ($25)"
);
assert(
  footHTML.includes('aria-valuemax="60"'),
  "Multi-tier DOM: aria-valuemax reflects highest milestone ($60)"
);
assert(
  footHTML.includes('aria-label="Shipping and reward milestones"'),
  "Multi-tier DOM: aria-label configured for accessibility"
);
assert(
  footHTML.includes('class="yl-cart-milestones-fill" style="width:42%"'),
  "Multi-tier DOM: fill bar rendered with correct width percentage (25/60 = 42%)"
);
assert(
  footHTML.includes('style="left:66.67%"') &&
    footHTML.includes("<span>$40</span>") &&
    footHTML.includes('<span class="yl-cart-milestone-label">Free shipping</span>'),
  "Multi-tier DOM: $40 milestone pin rendered at 66.67% with visible Free shipping label"
);
assert(
  footHTML.includes('style="left:100.00%"') &&
    footHTML.includes("<span>$60</span>") &&
    footHTML.includes('<span class="yl-cart-milestone-label">Free Pocket Salve</span>'),
  "Multi-tier DOM: $60 milestone pin rendered at 100.00% with visible Free Pocket Salve label"
);
assert(
  footHTML.includes('class="yl-cart-options-toggle" aria-expanded="false"') &&
    footHTML.includes("Order options &amp; codes") &&
    footHTML.includes('id="yl-cart-options-panel" hidden'),
  "Order options & codes disclosure is collapsed by default when no secondary option is active"
);
assert(
  !footHTML.includes("is-reached"),
  "Multi-tier DOM: neither pin has .is-reached class at $25 subtotal"
);

// 2. Tier 1 ($40 subtotal) -> Unlocks Tier 1 ($40), counts down to Tier 2 ($60)
storage.set(
  "yl-cart-v1",
  JSON.stringify([{ id: "item-40", qty: 2, price: 20.0, name: "Item 40" }])
);
YLCart.init({ force: true });
footHTML = drawerFootHTML();

assert(
  footHTML.includes("Add $20 more to unlock a Free Handcrafted Pocket Salve!"),
  "Multi-tier DOM: $40 subtotal unlocks shipping and prompts for gift milestone"
);
assert(
  footHTML.includes('class="yl-cart-milestones-fill" style="width:67%"'),
  "Multi-tier DOM: fill bar at 67% width for $40 subtotal"
);
assert(
  footHTML.includes('class="yl-cart-milestone-pin is-reached" style="left:66.67%"'),
  "Multi-tier DOM: $40 milestone pin has .is-reached class"
);

// 3. Float Precision Safety ($51.99 subtotal) -> Exactly $8.01 remaining
storage.set(
  "yl-cart-v1",
  JSON.stringify([{ id: "item-float", qty: 1, price: 51.99, name: "Item Float" }])
);
YLCart.init({ force: true });
footHTML = drawerFootHTML();

assert(
  footHTML.includes("Add $8.01 more to unlock a Free Handcrafted Pocket Salve!"),
  "Multi-tier DOM: $51.99 subtotal computes $8.01 without floating point noise"
);
assert(
  footHTML.includes('class="yl-cart-milestones-fill" style="width:87%"'),
  "Multi-tier DOM: fill bar at 87% width for $51.99 subtotal"
);

// 4. Tier 2 ($60 subtotal) -> Unlocks all perks
storage.set(
  "yl-cart-v1",
  JSON.stringify([{ id: "item-60", qty: 3, price: 20.0, name: "Item 60" }])
);
YLCart.init({ force: true });
footHTML = drawerFootHTML();

assert(
  footHTML.includes("🎉 All perks unlocked! Free Shipping + Free Handcrafted Pocket Salve!"),
  "Multi-tier DOM: $60 subtotal displays all perks unlocked celebration message"
);
assert(
  footHTML.includes('class="yl-cart-milestones-fill" style="width:100%"'),
  "Multi-tier DOM: fill bar at 100% width for $60 subtotal"
);
assert(
  footHTML.includes('class="yl-cart-milestone-pin is-reached" style="left:66.67%"') &&
    footHTML.includes('class="yl-cart-milestone-pin is-reached" style="left:100.00%"'),
  "Multi-tier DOM: both $40 and $60 pins carry .is-reached class"
);

// Restore globals so nothing after this block inherits the fixture.
if (savedYlProducts === undefined) delete mockWindow.YL_PRODUCTS;
else mockWindow.YL_PRODUCTS = savedYlProducts;
if (savedYlFreeShip === undefined) delete mockWindow.YL_FREE_SHIP;
else mockWindow.YL_FREE_SHIP = savedYlFreeShip;
/* ==========================================================
   2oz Salve Mix-and-Match Volume Pricing Drawer DOM Suite
   ========================================================== */
function drawerItemsHTML() {
  YLCart.open();
  const el = mockDocument.body.children
    .find((child) => child.id === "yl-cart-drawer")
    .querySelector("#yl-cart-items");
  YLCart.close();
  return el.innerHTML;
}

// 1. Single qualifying 2oz salve in cart
storage.set(
  "yl-cart-v1",
  JSON.stringify([
    {
      id: "frankincense-salve",
      category: "salves",
      qty: 1,
      price: 20,
      variantDelta: 0,
      variantLabel: "2 oz",
      name: "Frankincense Salve"
    }
  ])
);
YLCart.init({ force: true });
let itemsHTML = drawerItemsHTML();
footHTML = drawerFootHTML();
assert(itemsHTML.includes("$20</span>"), "1x 2oz salve renders at $20");
assert(
  !itemsHTML.includes("2+ for $15 applied"),
  "1x 2oz salve does not have 2+ for $15 applied badge"
);
assert(
  footHTML.includes("Add 1 more 2 oz salve to get both for $15 each"),
  "1x 2oz salve renders mix-and-match nudge in footer"
);

// 2. Two qualifying 2oz salves in cart (2x Frankincense 2oz)
storage.set(
  "yl-cart-v1",
  JSON.stringify([
    {
      id: "frankincense-salve",
      category: "salves",
      qty: 2,
      price: 20,
      variantDelta: 0,
      variantLabel: "2 oz",
      name: "Frankincense Salve"
    }
  ])
);
YLCart.init({ force: true });
itemsHTML = drawerItemsHTML();
footHTML = drawerFootHTML();
assert(itemsHTML.includes("$30</span>"), "2x 2oz salve renders $30 total");
assert(itemsHTML.includes("$15 ea"), "2x 2oz salve renders $15 ea unit price");
assert(itemsHTML.includes("2+ for $15 applied"), "2x 2oz salve renders applied badge");
assert(footHTML.includes("$30</strong>"), "2x 2oz salve renders $30 subtotal in footer");
assert(
  footHTML.includes("$15/ea 2 oz salve volume tier applied"),
  "2x 2oz salve renders celebration banner in footer"
);

// 3. Mix & Match: 1x Frankincense 2oz + 1x Sleep Salve 2oz
storage.set(
  "yl-cart-v1",
  JSON.stringify([
    {
      id: "frankincense-salve",
      category: "salves",
      qty: 1,
      price: 20,
      variantDelta: 0,
      variantLabel: "2 oz",
      name: "Frankincense Salve"
    },
    {
      id: "sleep-salve",
      category: "salves",
      qty: 1,
      price: 20,
      variantDelta: 0,
      variantLabel: "2 oz",
      name: "Sleep Salve"
    }
  ])
);
YLCart.init({ force: true });
itemsHTML = drawerItemsHTML();
footHTML = drawerFootHTML();
assert(itemsHTML.includes("2+ for $15 applied"), "Mix & match renders applied badge on both lines");
assert(footHTML.includes("$30</strong>"), "Mix & match renders $30 subtotal in footer");
assert(
  footHTML.includes("$15/ea 2 oz salve volume tier applied"),
  "Mix & match renders celebration banner in footer"
);

// 4. Multi-Rule Volume Pricing Drawer DOM Rendering (Salves + Soaks)
mockWindow.YL_PRODUCTS = {
  shop: {
    volumePricing: [
      {
        id: "salves-2oz",
        name: "2oz Salve Multi-Buy",
        category: "salves",
        qualifyingVariant: "2oz",
        minQuantity: 2,
        unitPrice: 15,
        label: "2+ for $15 each",
        enabled: true
      },
      {
        id: "soaks-all",
        name: "Soaks Multi-Buy",
        category: "soaks",
        minQuantity: 2,
        unitPrice: 16.0,
        label: "2+ for $16 each",
        enabled: true
      }
    ]
  },
  products: [
    { id: "frankincense-salve", category: "salves", price: 20 },
    { id: "lavender-soak", category: "soaks", price: 18.0 },
    { id: "ritual-soak", category: "soaks", price: 18.0 }
  ]
};

storage.set(
  "yl-cart-v1",
  JSON.stringify([
    {
      id: "frankincense-salve",
      category: "salves",
      qty: 2,
      price: 20,
      variantDelta: 0,
      variantLabel: "2oz",
      name: "Frankincense Salve"
    },
    {
      id: "lavender-soak",
      category: "soaks",
      qty: 1,
      price: 18.0,
      variantDelta: 0,
      name: "Lavender Soak"
    },
    {
      id: "ritual-soak",
      category: "soaks",
      qty: 1,
      price: 18.0,
      variantDelta: 0,
      name: "Ritual Soak"
    }
  ])
);
YLCart.init({ force: true });
itemsHTML = drawerItemsHTML();
footHTML = drawerFootHTML();

assert(
  itemsHTML.includes("2+ for $15 applied"),
  "Multi-rule: Salves have 2+ for $15 badge in drawer"
);
assert(
  itemsHTML.includes("2+ for $16 applied"),
  "Multi-rule: Soaks have 2+ for $16 applied badge in drawer"
);
assert(footHTML.includes("$62</strong>"), "Multi-rule: Drawer renders combined subtotal $62");
assert(
  footHTML.includes("$15/ea 2oz salve volume tier applied"),
  "Multi-rule: Salve celebration banner present"
);
assert(
  footHTML.includes("$16/ea soak volume tier applied"),
  "Multi-rule: Soak celebration banner present"
);

/* ==========================================================
   Mix & Match nudge must never say "free shipping" once the $40 tier is
   already unlocked and a further milestone (here, $60) remains -- the
   nudge's "next perk" text used to be hardcoded to "free shipping"
   regardless of which milestone was actually next (see the "Name the NEXT
   perk, whatever it is" comment in cart.js's drawer renderer). This
   exercises the exact combination that bug shipped in: a qualifying
   volume-pricing item AND a multi-tier shippingMilestones config, at a
   subtotal past the first tier.
   ========================================================== */
mockWindow.YL_PRODUCTS = {
  shop: {
    shippingMilestones: [
      { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
      { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
    ]
  }
};
storage.set(
  "yl-cart-v1",
  JSON.stringify([
    {
      id: "frankincense-salve",
      category: "salves",
      qty: 3, // 3 * $15.00 volume price = $45.00: past the $40 tier, short of $60
      price: 20,
      variantDelta: 0,
      variantLabel: "2 oz",
      name: "Frankincense Salve"
    }
  ])
);
YLCart.init({ force: true });
footHTML = drawerFootHTML();
assert(
  footHTML.includes(
    "$15/ea 2 oz salve volume tier applied! · Add $15 for Free Handcrafted Pocket Salve!"
  ),
  "Mix & Match nudge names the real next milestone reward once the $40 tier is already crossed"
);
const footOnlyHTML = mockDocument.body.children
  .find((child) => child.id === "yl-cart-drawer")
  .querySelector("#yl-cart-foot").innerHTML;
assert(
  !/free shipping/i.test(footOnlyHTML),
  "Nothing in the drawer footer says 'free shipping' once the $40 tier is already unlocked and a further tier remains"
);
assert(
  footHTML.includes("Add $15 more to unlock a Free Handcrafted Pocket Salve!"),
  "The milestone banner itself also names the real next reward, not 'free shipping'"
);

/* ==========================================================
   2026-12 rendered audit: the free pocket salve is a line in the order,
   and the pick-up picker says when and where
   ----------------------------------------------------------
   The meter promised "Free Handcrafted Pocket Salve unlocked" and then the
   order summary showed nothing of the kind: the Worker adds the line at
   checkout, so the drawer never listed it. freeGiftFor() applies the
   Worker's own rule (resolveFreeGiftThresholdCents in workers/checkout.js:
   the first milestone with the gift icon or "salve"/"gift" in its reward,
   else $60, against the PHYSICAL subtotal).
   ========================================================== */
{
  const internals = require("../assets/js/cart.js");
  const {
    resolveFreeGift,
    resolveFreeGiftThresholdCents
  } = require("../workers/checkout-internals.js");
  eq(typeof internals.freeGiftFor, "function", "cart.js exports freeGiftFor");
  eq(
    typeof resolveFreeGiftThresholdCents,
    "function",
    "the Worker exports its free gift threshold to compare against"
  );
  eq(typeof resolveFreeGift, "function", "the Worker exports resolveFreeGift");

  const SHOPS = [
    ["no shop settings at all (legacy fallback)", undefined],
    [
      "dedicated freeGift default",
      {
        freeGift: { threshold: 60, name: "Free Handcrafted Pocket Salve" },
        shippingMilestones: [
          { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
          { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
        ]
      }
    ],
    [
      "dedicated freeGift renamed & raised threshold",
      {
        freeGift: { threshold: 75, name: "Free Lavender Lip Balm" },
        shippingMilestones: [
          { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
          { threshold: 50, reward: "Free Unrelated Milestone", icon: "gift" }
        ]
      }
    ],
    [
      "dedicated freeGift without Free prefix",
      {
        freeGift: { threshold: 55, name: "Lavender Lip Balm" },
        shippingMilestones: []
      }
    ],
    [
      "legacy shipped milestones (no freeGift field)",
      {
        shippingMilestones: [
          { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
          { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
        ]
      }
    ],
    [
      "legacy raised gift milestone",
      {
        shippingMilestones: [
          { threshold: 50, reward: "Free Tracked Shipping", icon: "truck" },
          { threshold: 75, reward: "Handcrafted Pocket Salve", icon: "gift" }
        ]
      }
    ],
    [
      "legacy gift milestone named only by its reward",
      { shippingMilestones: [{ threshold: 45.5, reward: "A little gift from us" }] }
    ],
    [
      "legacy malformed gift milestone",
      { shippingMilestones: [{ threshold: "soon", reward: "Free Pocket Salve", icon: "gift" }] }
    ]
  ];
  SHOPS.forEach(([label, shop]) => {
    mockWindow.YL_PRODUCTS = shop ? { products: [], shop } : null;
    const cents = resolveFreeGiftThresholdCents(shop ? { shop } : null);
    const workerGift = resolveFreeGift(shop ? { shop } : null);
    const dollars = cents / 100;
    eq(
      internals.freeGiftFor(dollars - 0.01),
      null,
      `free gift, ${label}: a cent under the Worker's $${dollars} earns nothing`
    );
    const earned = internals.freeGiftFor(dollars);
    eq(
      earned && earned.threshold,
      dollars,
      `free gift, ${label}: exactly the Worker's $${dollars} earns it`
    );
    eq(
      earned && earned.name,
      workerGift && workerGift.name,
      `free gift, ${label}: cart drawer gift name matches Worker (${earned && earned.name})`
    );
    assert(
      earned && /^Free /.test(earned.name) && !/^Free Free/.test(earned.name),
      `free gift, ${label}: the line is named "Free ..." once (${earned && earned.name})`
    );
  });

  /* Dedicated freeGift disabled (threshold: 0): never falls back to $60 or milestones. */
  mockWindow.YL_PRODUCTS = {
    products: [],
    shop: {
      freeShippingThreshold: 40,
      freeGift: { threshold: 0, name: "Free Handcrafted Pocket Salve" },
      shippingMilestones: [
        { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
        { threshold: 50, reward: "Mystery Gift Perk", icon: "gift" }
      ]
    }
  };
  eq(
    resolveFreeGiftThresholdCents({ shop: mockWindow.YL_PRODUCTS.shop }),
    0,
    "disabled freeGift: Worker resolves threshold to 0"
  );
  eq(
    resolveFreeGift({ shop: mockWindow.YL_PRODUCTS.shop }),
    null,
    "disabled freeGift: Worker resolveFreeGift returns null"
  );
  eq(
    internals.freeGiftFor(150),
    null,
    "disabled freeGift: cart freeGiftFor returns null even at $150 with gift-icon milestone"
  );

  /* In the drawer: a line of its own once earned, never before, never for
     a cart with nothing to ship, and never one of the shopper's lines. */
  mockWindow.YL_PRODUCTS = null;
  const giftCart = (items) => {
    storage.set("yl-cart-v1", JSON.stringify(items));
    YLCart.init({ force: true });
    return drawerItemsHTML();
  };
  const under = giftCart([{ id: "physical-item", qty: 2, price: 29.99, name: "Physical Item" }]);
  assert(under.includes("yl-cart-line"), "free gift fixture: the $59.98 cart renders its line");
  assert(!under.includes("yl-cart-gift-line"), "at $59.98 no free gift line is shown");
  const over = giftCart([{ id: "physical-item", qty: 2, price: 30, name: "Physical Item" }]);
  const overTop = topLevelElements(over);
  const giftLines = overTop.filter((el) => /\byl-cart-gift-line\b/.test(el.className));
  eq(giftLines.length, 1, "at $60 the free gift is one line in the order");
  if (giftLines.length === 1) {
    const html = giftLines[0].html;
    assert(html.includes("Free Handcrafted Pocket Salve"), "...named for what it is");
    assert(/yl-cart-gift-price">Free</.test(html), '...priced "Free"');
    assert(
      !/data-key|data-cart-action="(?:inc|dec|remove|save)"/.test(html),
      "...with no key and no line quantity/remove controls"
    );
    assert(html.includes('data-cart-action="decline-free-gift"'), "...with an opt-out control");
    assert(
      !giftLines[0].className.split(/\s+/).includes("yl-cart-line"),
      "...and not a .yl-cart-line, so nothing that counts the shopper's lines sees it"
    );
    eq(overTop.indexOf(giftLines[0]), overTop.length - 1, "...after the shopper's own lines");
  }
  eq(YLCart.items().length, 1, "...and the cart itself still holds one line");

  /* Free gift formula options, allergen tags, collapsible ingredients, opt-out persistence, and payload. */
  mockWindow.YL_PRODUCTS = {
    products: [
      {
        id: "frankincense-salve",
        name: "Y'all Heal Now Miracle Frankincense Salve",
        price: 20,
        category: "salves",
        ingredients: ["Beeswax", "Almond Oil", "Essential Oils (Lavender)"],
        allergens: ["tree-nuts", "beeswax", "essential-oils"],
        ingredientsNote:
          "Now made with almond oil (a tree nut). Not recommended if you have a nut allergy."
      },
      {
        id: "sleep-salve",
        name: "Hush Y'all Magnesium Arnica Sleep Salve",
        price: 20,
        category: "salves",
        ingredients: ["Shea Butter", "Sweet Almond Oil", "Beeswax", "Essential Oils (Lavender)"],
        allergens: ["tree-nuts", "beeswax", "essential-oils"]
      },
      {
        id: "beard-salve",
        name: "Bourbon Beard Salve",
        price: 14,
        category: "body",
        ingredients: ["Shea Butter", "Sweet Almond Oil", "Beeswax", "Fragrance & Essential Oils"],
        allergens: ["tree-nuts", "beeswax", "essential-oils"]
      }
    ],
    shop: {
      freeShippingThreshold: 40,
      freeGift: {
        threshold: 60,
        name: "Free Handcrafted Pocket Salve",
        options: ["frankincense-salve", "sleep-salve", "beard-salve"]
      }
    }
  };
  const resolvedGift = internals.freeGiftFor(60);
  eq(resolvedGift && resolvedGift.options.length, 3, "freeGiftFor resolves all 3 salve options");
  eq(
    resolvedGift.options[0].ingredientsNote,
    "Now made with almond oil (a tree nut). Not recommended if you have a nut allergy.",
    "freeGiftFor preserves ingredientsNote on resolved option"
  );
  eq(
    resolvedGift.options[1].allergens.join(","),
    "tree-nuts,beeswax,essential-oils",
    "freeGiftFor resolves allergen list on each option"
  );

  storage.delete("yl_free_gift_id");
  storage.delete("yl_decline_free_gift");
  const salveHtml = giftCart([
    {
      id: "frankincense-salve",
      qty: 4,
      price: 20,
      name: "Y'all Heal Now Miracle Frankincense Salve"
    }
  ]);
  assert(
    salveHtml.includes('data-cart-action="free-gift-select"') &&
      salveHtml.includes('value="frankincense-salve"') &&
      salveHtml.includes('value="sleep-salve"') &&
      salveHtml.includes('value="beard-salve"'),
    "drawer renders formula selector with all configured salve options"
  );
  assert(
    salveHtml.includes('data-allergen="tree-nuts"') &&
      salveHtml.includes('data-allergen="beeswax"') &&
      salveHtml.includes('data-allergen="essential-oils"'),
    "drawer renders allergen tags for tree-nuts, beeswax, and essential-oils"
  );
  assert(
    salveHtml.includes('<details class="yl-cart-gift-ing">') &&
      salveHtml.includes("Now made with almond oil (a tree nut)"),
    "drawer renders collapsible ingredient list and nut allergy note"
  );

  storage.set("yl_free_gift_id", "sleep-salve");
  const sleepSelectedHtml = giftCart([
    {
      id: "frankincense-salve",
      qty: 4,
      price: 20,
      name: "Y'all Heal Now Miracle Frankincense Salve"
    }
  ]);
  assert(
    sleepSelectedHtml.includes('value="sleep-salve" selected'),
    "persisted yl_free_gift_id selects Sleep Salve on reload"
  );

  storage.set("yl_decline_free_gift", "true");
  const declinedHtml = giftCart([
    {
      id: "frankincense-salve",
      qty: 4,
      price: 20,
      name: "Y'all Heal Now Miracle Frankincense Salve"
    }
  ]);
  assert(
    declinedHtml.includes("yl-cart-gift-line is-declined") &&
      declinedHtml.includes('data-cart-action="restore-free-gift"') &&
      !declinedHtml.includes('data-cart-action="free-gift-select"'),
    "persisted opt-out renders declined state with restore button"
  );

  const declinedUnderHtml = giftCart([
    {
      id: "frankincense-salve",
      qty: 1,
      price: 20,
      name: "Y'all Heal Now Miracle Frankincense Salve"
    }
  ]);
  assert(
    !declinedUnderHtml.includes("yl-cart-gift-line") &&
      storage.get("yl_decline_free_gift") === "true",
    "declined flag stays inert below $60 while remaining persisted"
  );
  const declinedAgainHtml = giftCart([
    {
      id: "frankincense-salve",
      qty: 4,
      price: 20,
      name: "Y'all Heal Now Miracle Frankincense Salve"
    }
  ]);
  assert(
    declinedAgainHtml.includes("yl-cart-gift-line is-declined"),
    "declined state resumes when cart qualifies at $60+ again"
  );
  storage.delete("yl_free_gift_id");
  storage.delete("yl_decline_free_gift");

  const payloadOptOut = internals.toCheckoutPayload(
    [{ id: "physical-item", qty: 2 }],
    null,
    null,
    false,
    "",
    null,
    null,
    { optOut: true }
  );
  eq(payloadOptOut.freeGiftOptOut, true, "toCheckoutPayload sets freeGiftOptOut");
  eq(payloadOptOut.free_gift_opt_out, true, "toCheckoutPayload sets free_gift_opt_out");
  eq(payloadOptOut.freeGiftId, undefined, "toCheckoutPayload omits freeGiftId on opt-out");

  const payloadFormula = internals.toCheckoutPayload(
    [{ id: "physical-item", qty: 2 }],
    null,
    null,
    false,
    "",
    null,
    null,
    { id: "beard-salve" }
  );
  eq(payloadFormula.freeGiftId, "beard-salve", "toCheckoutPayload sets freeGiftId");
  eq(payloadFormula.free_gift_id, "beard-salve", "toCheckoutPayload sets free_gift_id");
  eq(
    payloadFormula.freeGiftOptOut,
    undefined,
    "toCheckoutPayload omits freeGiftOptOut when active"
  );

  /* Drawer with freeGift disabled hides gift line even above $60. */
  mockWindow.YL_PRODUCTS = {
    products: [],
    shop: {
      freeShippingThreshold: 40,
      freeGift: { threshold: 0, name: "Free Handcrafted Pocket Salve" },
      shippingMilestones: [{ threshold: 40, reward: "Free Tracked Shipping", icon: "truck" }]
    }
  };
  const disabledHtml = giftCart([
    { id: "physical-item", qty: 3, price: 30, name: "Physical Item" }
  ]);
  assert(
    !disabledHtml.includes("yl-cart-gift-line"),
    "drawer hides free gift line when shop.freeGift.threshold is 0"
  );

  /* Drawer with renamed freeGift renders the configured name at the new threshold. */
  mockWindow.YL_PRODUCTS = {
    products: [],
    shop: {
      freeShippingThreshold: 40,
      freeGift: { threshold: 75, name: "Free Lavender Lip Balm" },
      shippingMilestones: [
        { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
        { threshold: 75, reward: "Free Lavender Lip Balm", icon: "gift" }
      ]
    }
  };
  const underRenamed = giftCart([
    { id: "physical-item", qty: 1, price: 70, name: "Physical Item" }
  ]);
  assert(!underRenamed.includes("yl-cart-gift-line"), "renamed freeGift not shown below $75");
  const overRenamed = giftCart([{ id: "physical-item", qty: 1, price: 75, name: "Physical Item" }]);
  assert(
    overRenamed.includes("yl-cart-gift-line") && overRenamed.includes("Free Lavender Lip Balm"),
    "renamed freeGift renders 'Free Lavender Lip Balm' at $75"
  );

  mockWindow.YL_PRODUCTS = null;
  const cardsOnly = giftCart([
    {
      id: "yallternative-gift-card",
      qty: 1,
      price: 100,
      name: "Gift Card",
      variantName: "Amount",
      variantLabel: "Preset $100"
    }
  ]);
  assert(cardsOnly.includes("yl-cart-line"), "free gift fixture: the $100 gift card renders");
  assert(
    !cardsOnly.includes("yl-cart-gift-line"),
    "a $100 gift card earns no pocket salve: nothing ships, as at the Worker"
  );

  /* The pick-up picker. */
  eq(typeof internals.pickupOptionText, "function", "cart.js exports pickupOptionText");
  eq(typeof internals.pickupDetailFor, "function", "cart.js exports pickupDetailFor");
  const market = {
    id: "merry-little-market",
    name: "Merry Little Market",
    date: "2026-12-13",
    dateLabel: "December 13, 2026 · Sunday, 11am to 4pm",
    venue: "The Depot",
    location: "Landrum, SC"
  };
  eq(
    internals.pickupOptionText(market),
    "Merry Little Market, Dec 13",
    "the option shows the market and its date, short enough for a phone"
  );
  eq(
    internals.pickupLabelFor(market),
    "Merry Little Market — December 13, 2026 · Sunday, 11am to 4pm (Landrum, SC)",
    "the label checkout matches on is unchanged"
  );
  eq(
    internals.pickupDetailFor(market),
    {
      when: "December 13, 2026 · Sunday, 11am to 4pm",
      where: "The Depot, Landrum, SC",
      cutoff: ""
    },
    "the detail line carries the weekday, the hours, the venue and the town (cutoff empty without event-time-utils)"
  );
  {
    const prevEtu = mockWindow.YL_EVENT_TIME_UTILS;
    mockWindow.YL_EVENT_TIME_UTILS = require("../assets/js/event-time-utils.js");
    const detailWithCutoff = internals.pickupDetailFor(market);
    assert(
      detailWithCutoff.cutoff.startsWith("Order by ") &&
        detailWithCutoff.cutoff.includes("Dec 12") &&
        detailWithCutoff.cutoff.includes("ET"),
      "pickupDetailFor formats evening-before Eastern cutoff when event-time-utils is loaded"
    );
    eq(
      internals.pickupDetailFor({ name: "Standing Market" }).cutoff,
      "",
      "dateless standing market has no cutoff text"
    );
    const prevEvents = mockWindow.YL_EVENTS;
    mockWindow.YL_EVENTS = {
      upcoming: [
        {
          id: "closed-today",
          name: "Today Market",
          date: "2027-02-13",
          dateLabel: "February 13, 2027 · Saturday, 11am–6pm",
          location: "Anderson, SC"
        },
        {
          id: "open-future",
          name: "Future Market",
          date: "2027-02-20",
          dateLabel: "February 20, 2027 · Saturday, 11am–6pm",
          location: "Rock Hill, SC"
        },
        {
          id: "standing",
          name: "Standing Market",
          dateLabel: "Saturdays 9am–12pm",
          location: "Landrum, SC"
        }
      ]
    };
    const filtered = internals.upcomingPickupEvents(Date.parse("2027-02-13T10:00:00-05:00"));
    eq(
      filtered.map((e) => e.id),
      ["open-future", "standing"],
      "upcomingPickupEvents excludes same-day post-cutoff markets while keeping open and dateless markets"
    );
    mockWindow.YL_EVENTS = prevEvents;
    if (prevEtu === undefined) delete mockWindow.YL_EVENT_TIME_UTILS;
    else mockWindow.YL_EVENT_TIME_UTILS = prevEtu;
  }
  eq(
    internals.pickupOptionText({ name: "Mystery Market", dateLabel: "Sometime soon" }),
    "Mystery Market",
    "a market with no ISO date is named without one"
  );
  eq(
    internals.pickupOptionText({ name: "Late Market", date: "2026-12-31T23:30:00-05:00" }),
    "Late Market, Dec 31",
    "the day is the calendar day in the date, not shifted by a time zone"
  );
  eq(
    internals.pickupDetailFor({ name: "Bare Market" }),
    { when: "", where: "Landrum, SC", cutoff: "" },
    "a market with no venue or town falls back to Landrum, as the label does"
  );
  eq(
    ["ticketUrl", "price"].map(
      (k) => internals.pickupDetailFor(Object.assign({ [k]: 35 }, market)).where
    ),
    Array(2).fill("The Depot, Landrum, SC. Ticket holders only."),
    "a ticketed workshop says who can collect there"
  );
  eq(internals.pickupDetailFor(null), { when: "", where: "", cutoff: "" }, "no market, no detail");
}

mockWindow.YL_PRODUCTS = null;

// Milestone 1 Tests: Gifting UI, Share Cart Hydration & Loyalty Wallet in Cart Drawer

// 1. Gifting UI & Feature Flag Gate
mockWindow.YL_CONTENT = {
  site: {
    enableGiftOrders: true,
    enableShareCart: true,
    enableLoyaltyPoints: true,
    loyaltyPointsName: "Alt-Points",
    loyaltyPointsPerDollar: 1
  }
};
mockWindow.YL_PRODUCTS = {
  products: [
    { id: "lavender-soak", name: "Lavender Soak", price: 18.0, category: "soaks" },
    {
      id: "frankincense-salve",
      name: "Frankincense Salve",
      price: 20,
      category: "salves",
      variants: {
        name: "Size",
        options: [{ name: "2oz", priceDelta: 0 }]
      }
    }
  ]
};

storage.set(
  "yl-cart-v1",
  JSON.stringify([{ id: "lavender-soak", qty: 1, price: 18.0, name: "Lavender Soak" }])
);
YLCart.init({ force: true });
footHTML = drawerFootHTML();
assert(
  footHTML.includes("yl-cart-giftorder-wrap"),
  "Gifting: Renders gift order wrap when enabled"
);
assert(footHTML.includes("This order is a gift"), "Gifting: Renders gift order checkbox label");
assert(footHTML.includes("yl-cart-giftmessage-input"), "Gifting: Renders gift message textarea");

// When enableGiftOrders is false
mockWindow.YL_CONTENT.site.enableGiftOrders = false;
footHTML = drawerFootHTML();
assert(
  !footHTML.includes("yl-cart-giftorder-wrap"),
  "Gifting: Omits gift order wrap when enableGiftOrders is false"
);
mockWindow.YL_CONTENT.site.enableGiftOrders = true;

// 2. Share Cart UI & Feature Flag Gate
footHTML = drawerFootHTML();
assert(footHTML.includes("yl-cart-share-wrap"), "Share Cart: Renders share cart wrap when enabled");
assert(footHTML.includes("yl-cart-share-btn"), "Share Cart: Renders share cart button");

// When enableShareCart is false
mockWindow.YL_CONTENT.site.enableShareCart = false;
footHTML = drawerFootHTML();
assert(
  !footHTML.includes("yl-cart-share-wrap"),
  "Share Cart: Omits share cart wrap when enableShareCart is false"
);
mockWindow.YL_CONTENT.site.enableShareCart = true;

// 3. Share Cart URL Hydration (restoreCartFromUrl)
storage.clear();
YLCart.init({ force: true });
eq(YLCart.items().length, 0, "Cart empty prior to shared URL hydration");

const restored = YLCart.restoreCartFromUrl("?cart=lavender-soak:2,frankincense-salve:1:2oz");
assert(restored, "restoreCartFromUrl returns true on successful parse and addition");
eq(YLCart.items().length, 2, "restoreCartFromUrl adds valid products to cart items");
eq(YLCart.count(), 3, "restoreCartFromUrl restores exact quantities (2 + 1 = 3)");
const storedAfterShare = storedItems();
eq(storedAfterShare.length, 2, "restoreCartFromUrl persists restored items to localStorage");

// 3b. Recovery Cart URL Hydration (?cart=...&recovery=1)
let lastReplacedUrl = null;
const prevReplaceState = mockWindow.history && mockWindow.history.replaceState;
const prevLocation = mockWindow.location;
mockWindow.location = { pathname: "/shop.html", search: "", hash: "" };
mockWindow.history = mockWindow.history || {};
mockWindow.history.replaceState = function (_state, _title, url) {
  lastReplacedUrl = url;
};

// Even when enableShareCart is false, recovery=1 still restores.
mockWindow.YL_CONTENT.site.enableShareCart = false;
storage.clear();
YLCart.init({ force: true });
eq(
  YLCart.restoreCartFromUrl("?cart=lavender-soak:2"),
  false,
  "plain share link stays disabled when enableShareCart is false"
);
const recoveredDisabledShare = YLCart.restoreCartFromUrl(
  "?cart=lavender-soak:2,frankincense-salve:1:2oz&recovery=1&utm_source=email"
);
assert(recoveredDisabledShare, "recovery=1 restores cart even when enableShareCart is false");
eq(YLCart.count(), 3, "recovery=1 restores exact quantities");
assert(
  lastReplacedUrl &&
    !lastReplacedUrl.includes("cart=") &&
    !lastReplacedUrl.includes("recovery=") &&
    lastReplacedUrl.includes("utm_source=email"),
  "recovery=1 strips cart and recovery params while preserving other query params"
);

// Opening recovery link in the same browser that already holds the cart must NOT double quantities.
const recoveredAgain = YLCart.restoreCartFromUrl(
  "?cart=lavender-soak:2,frankincense-salve:1:2oz&recovery=1"
);
assert(recoveredAgain, "recovery=1 returns true on repeat open");
eq(YLCart.items().length, 2, "recovery=1 does not duplicate matching lines");
eq(
  YLCart.count(),
  3,
  "recovery=1 does not double quantities already in localStorage (still 2 + 1 = 3)"
);

// Sold-out / unavailable items in a recovery link are reported via tpl.cartShareLost while keeping available items.
const recoveredWithLost = YLCart.restoreCartFromUrl(
  "?cart=lavender-soak:1,does-not-exist-item:1&recovery=1"
);
assert(recoveredWithLost, "recovery=1 restores available items when another line is unavailable");
eq(
  YLCart.items().find((i) => i.id === "lavender-soak").qty,
  1,
  "recovery=1 replaces matching line quantity rather than incrementing"
);
const drawerFoot = mockDocument.body.children
  .find((child) => child.id === "yl-cart-drawer")
  .querySelector("#yl-cart-foot");
assert(
  drawerFoot.innerHTML.includes("yl-cart-storage-notice") &&
    (drawerFoot.innerHTML.includes("couldn't add") ||
      drawerFoot.innerHTML.includes("couldn&#39;t add")),
  "recovery=1 surfaces lost-item notice when a line cannot be restored"
);

// 3c. Replenishment Cart URL Hydration (?cart=...&replenish=1)
storage.clear();
YLCart.init({ force: true });
lastReplacedUrl = null;
const replenishedDisabledShare = YLCart.restoreCartFromUrl(
  "?cart=lavender-soak:2,frankincense-salve:1:2oz&replenish=1&utm_source=replenish"
);
assert(replenishedDisabledShare, "replenish=1 restores cart even when enableShareCart is false");
eq(YLCart.count(), 3, "replenish=1 restores exact consumable quantities");
assert(
  lastReplacedUrl &&
    !lastReplacedUrl.includes("cart=") &&
    !lastReplacedUrl.includes("replenish=") &&
    lastReplacedUrl.includes("utm_source=replenish"),
  "replenish=1 strips cart and replenish params while preserving other query params"
);
const replenishedAgain = YLCart.restoreCartFromUrl(
  "?cart=lavender-soak:2,frankincense-salve:1:2oz&replenish=1"
);
assert(replenishedAgain, "replenish=1 returns true on repeat open");
eq(YLCart.items().length, 2, "replenish=1 does not duplicate matching lines");
eq(YLCart.count(), 3, "replenish=1 does not double quantities on repeat open");

// 3d. Stale replenishment link recovery notice (sold-out variant -> drawer opens, names item, links to /products/<id>.html, omits gift-card copy, announces)
{
  storage.clear();
  YLCart.init({ force: true });
  const salve = mockWindow.YL_PRODUCTS.products.find((p) => p.id === "frankincense-salve");
  const prevOptions = salve.variants.options.slice();
  salve.variants.options.push({ name: "1oz", priceDelta: -6, soldOut: true });
  try {
    const staleResult = YLCart.restoreCartFromUrl("?cart=frankincense-salve:2:1oz&replenish=1");
    eq(staleResult, false, "stale replenish=1 link with sold-out variant returns false");
    eq(YLCart.count(), 0, "stale replenish=1 link does not substitute another variant");
    const drawerEl = mockDocument.body.children.find((child) => child.id === "yl-cart-drawer");
    const itemsSlot = drawerEl.querySelector("#yl-cart-items");
    assert(
      itemsSlot.innerHTML.includes("yl-cart-recovery"),
      "stale replenish=1 link renders dedicated recovery notice block"
    );
    assert(
      !/gift card/i.test(itemsSlot.innerHTML),
      "stale replenish=1 recovery notice omits gift card wording"
    );
    assert(
      itemsSlot.innerHTML.includes("Frankincense Salve (1oz)") &&
        itemsSlot.innerHTML.includes('href="/products/frankincense-salve.html"'),
      "stale replenish=1 recovery notice displays product + variant and links to /products/frankincense-salve.html"
    );
    const liveRegion = mockDocument.body.children.find(
      (child) => child.getAttribute && child.getAttribute("aria-live") === "polite"
    );
    assert(
      liveRegion && liveRegion.textContent.includes("Frankincense Salve (1oz)"),
      "stale replenish=1 link announces recovery summary via live region"
    );

    // Mixed replenish link: adds exact in-stock item + renders recovery block for sold-out variant
    const mixedResult = YLCart.restoreCartFromUrl(
      "?cart=lavender-soak:1,frankincense-salve:2:1oz&replenish=1"
    );
    eq(
      mixedResult,
      true,
      "mixed replenish=1 link returns true when at least one exact item is in stock"
    );
    eq(YLCart.count(), 1, "mixed replenish=1 link adds only the exact in-stock item");
    const mixedFoot = drawerEl.querySelector("#yl-cart-foot");
    assert(
      mixedFoot.innerHTML.includes("yl-cart-recovery") &&
        mixedFoot.innerHTML.includes("Frankincense Salve (1oz)") &&
        mixedFoot.innerHTML.includes('href="/products/frankincense-salve.html"') &&
        !/gift card/i.test(
          mixedFoot.innerHTML.slice(
            mixedFoot.innerHTML.indexOf("yl-cart-recovery"),
            mixedFoot.innerHTML.indexOf("yl-cart-breakdown")
          )
        ),
      "mixed replenish=1 link renders recovery notice in footer dock without gift-card wording"
    );
  } finally {
    salve.variants.options = prevOptions;
  }
}

mockWindow.YL_CONTENT.site.enableShareCart = true;
mockWindow.location = prevLocation;
if (prevReplaceState) mockWindow.history.replaceState = prevReplaceState;

// 4. Alt-Points Loyalty Wallet UI & 1-Click Redemption
storage.clear();
storage.set(
  "yl-cart-v1",
  JSON.stringify([{ id: "lavender-soak", qty: 2, price: 18.0, name: "Lavender Soak" }])
);
// Seed 150 points in customer wallet
YLCart.setWalletPoints(150);
eq(YLCart.getWalletPoints(), 150, "Wallet points initialized to 150");

YLCart.init({ force: true });
footHTML = drawerFootHTML();

assert(footHTML.includes("yl-cart-loyalty-card"), "Loyalty: Renders loyalty earn preview card");
assert(
  footHTML.includes("yl-cart-earn-points"),
  "Loyalty: Renders live order earn preview element"
);
assert(
  footHTML.includes(">36</strong> Alt-Points"),
  "Loyalty: Displays exact whole-dollar earn preview (36 Alt-Points for $36 subtotal)"
);
assert(
  footHTML.includes("100 Alt-Points = $5 off code emailed automatically"),
  "Loyalty: Explains 100-point $5 automatic email reward rule"
);
assert(
  footHTML.includes("yl-cart-loyalty-signin") &&
    footHTML.includes("Sign in to redeem") &&
    !footHTML.includes('href="/orders.html"'),
  "Loyalty: Renders inline Sign in to redeem button instead of /orders.html navigation"
);
assert(
  !footHTML.includes("yl-loyalty-wallet-balance") && !footHTML.includes("150"),
  "Loyalty: Never renders localStorage wallet balance in the cart drawer UI"
);
assert(
  !footHTML.includes("Redeem 100") && !footHTML.includes("yl-cart-redeem-btn"),
  "Loyalty: no Alt-Points redeem button is rendered"
);

(async () => {
  try {
    const originalFetch = global.fetch;

    /* ==========================================================
       Alt-Points redemption: refuses unauthenticated calls without
       touching the network (audit C-1), and redeems via POST
       /api/loyalty/redeem + applyPromoCode when authenticated.
       ========================================================== */
    let fetchCalls = 0;
    let lastRedeemAuth = "";
    global.fetch = async (url, init = {}) => {
      fetchCalls++;
      lastRedeemAuth = (init.headers && init.headers.Authorization) || "";
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          reward: { code: "ALT5-8K2M", amountCents: 500, status: "active" },
          promo: {
            valid: true,
            code: "ALT5-8K2M",
            kind: "amount",
            amountOffCents: 500,
            minimumAmountCents: 0,
            firstTimeOnly: false
          },
          loyalty: {
            balance: 40,
            threshold: 100,
            rewardCents: 500,
            pointsToReward: 60,
            canRedeem: false,
            entries: [],
            rewards: [{ code: "ALT5-8K2M", amountCents: 500, status: "active" }]
          }
        })
      };
    };

    let redeemError = null;
    try {
      await YLCart.redeemLoyaltyPoints();
    } catch (err) {
      redeemError = err;
    }
    assert(redeemError instanceof Error, "redeemLoyaltyPoints rejects without auth");
    assert(
      /orders link/i.test(String(redeemError && redeemError.message)),
      "redeemLoyaltyPoints rejects with auth-required message"
    );
    eq(fetchCalls, 0, "unauthenticated redeemLoyaltyPoints makes no network call");
    eq(YLCart.getWalletPoints(), 150, "unauthenticated redeemLoyaltyPoints leaves wallet alone");

    const redeemed = await YLCart.redeemLoyaltyPoints({ sessionToken: "sess_tok_test" });
    eq(fetchCalls, 1, "authenticated redeemLoyaltyPoints calls /api/loyalty/redeem");
    eq(lastRedeemAuth, "Bearer sess_tok_test", "redeemLoyaltyPoints sends Bearer session token");
    eq(redeemed.reward.code, "ALT5-8K2M", "redeemLoyaltyPoints resolves with minted reward");
    footHTML = drawerFootHTML();
    assert(
      footHTML.includes("ALT5-8K2M") &&
        (footHTML.includes("-$5.00") || footHTML.includes("Alt-Points reward")),
      "redeemLoyaltyPoints applies the $5 reward code to the cart drawer"
    );

    /* ==========================================================
       Gift cards: applied through YLCart.applyGiftCard, stored as
       {code, balance, valid}, capped against subtotal + shipping, and
       dropped by clear().
       ========================================================== */
    mockWindow.YL_PRODUCTS = null;
    storage.clear();
    storage.set(
      "yl-cart-v1",
      JSON.stringify({
        version: 1,
        items: [{ id: "physical-item", qty: 1, price: 20, name: "Physical Item" }]
      })
    );
    YLCart.init({ force: true });

    eq(typeof YLCart.applyGiftCard, "function", "YLCart exposes applyGiftCard");
    eq(YLCart.applyGiftCard(null), false, "applyGiftCard rejects a missing object");
    eq(
      YLCart.applyGiftCard({ code: "YALL-NOPE" }),
      false,
      "applyGiftCard rejects a card with no balance"
    );
    eq(
      YLCart.applyGiftCard({ code: "YALL-NOPE", balance: 5, valid: false }),
      false,
      "applyGiftCard rejects a card the endpoint marked invalid"
    );
    eq(
      YLCart.applyGiftCard({ code: "  yall-good1  ", balance: 50, valid: true }),
      true,
      "applyGiftCard accepts a well-formed card"
    );
    eq(
      JSON.parse(mockLocalStorage.getItem("yl_applied_gift_card")),
      [{ code: "YALL-GOOD1", balance: 50, valid: true }],
      "applyGiftCard stores an array of {code, balance, valid}"
    );

    /* The same card typed three ways is one card. gift-card.js hands
       whatever the endpoint echoed straight to applyGiftCard, so the
       canonical form has to be enforced here rather than at the caller. */
    eq(
      typeof YLCart.normalizeGiftCardCode,
      "function",
      "YLCart exposes normalizeGiftCardCode for the balance checker"
    );
    eq(
      YLCart.normalizeGiftCardCode("yallabc1def2gh34"),
      "YALL-ABC1-DEF2-GH34",
      "YLCart.normalizeGiftCardCode restores the dashes of a 12-character code"
    );
    eq(
      YLCart.normalizeGiftCardCode("yall-ab12cd34"),
      "YALL-AB12CD34",
      "YLCart.normalizeGiftCardCode passes a legacy 8-character code through"
    );
    [" yall-abc1-def2-gh34 ", "yallabc1def2gh34", "YALL-ABC1DEF2-GH34"].forEach((typed) => {
      YLCart.applyGiftCard({ code: typed, balance: 50, valid: true });
      const stored = JSON.parse(mockLocalStorage.getItem("yl_applied_gift_card"));
      eq(
        stored.filter((c) => c.code === "YALL-ABC1-DEF2-GH34").length,
        1,
        `applyGiftCard stores ${JSON.stringify(typed)} once in its canonical form`
      );
    });
    YLCart.clear();
    storage.set(
      "yl-cart-v1",
      JSON.stringify({
        version: 1,
        items: [{ id: "physical-item", qty: 1, price: 20, name: "Physical Item" }]
      })
    );
    YLCart.init({ force: true });
    YLCart.applyGiftCard({ code: "  yall-good1  ", balance: 50, valid: true });

    footHTML = drawerFootHTML();
    /* $20 of goods is under the $40 default threshold, so $10 shipping
       applies. The $50 card covers both the $20 of goods and the $10 shipping
       ($30 total), leaving $0 estimated total. */
    assert(
      footHTML.includes("<span>Shipping</span><strong>$10"),
      "Shipping line charges $10.00 below the threshold"
    );
    assert(
      footHTML.includes("-$30"),
      "Gift card covers goods subtotal plus shipping ($20 + $10 = $30)"
    );
    assert(
      /Estimated total \(before tax\)<\/span><strong>\$0/.test(footHTML.replace(/\s+/g, " ")) ||
        footHTML.includes("$0.00</strong>") ||
        footHTML.includes("<strong>$0</strong>"),
      "The estimate shows $0 when the gift card covers goods and shipping"
    );
    assert(
      footHTML.includes("Estimated total (before tax)"),
      "Totals row is labelled as an estimate before tax"
    );
    assert(!footHTML.includes("Total Due"), "The old Total Due label is gone");

    YLCart.applyGiftCard({
      code: "YALL-GOOD2",
      balance: 12.34,
      valid: true,
      formattedBalance: "$12.34",
      initialAmount: 50
    });
    eq(
      Object.keys(JSON.parse(mockLocalStorage.getItem("yl_applied_gift_card"))[1]).sort(),
      ["balance", "code", "valid"],
      "applyGiftCard drops every other field the balance endpoint returns"
    );

    YLCart.clear();
    eq(
      mockLocalStorage.getItem("yl_applied_gift_card"),
      null,
      "clear() removes the stored gift card"
    );
    footHTML = drawerFootHTML();
    assert(!footHTML.includes("Gift Card Discount"), "clear() drops the applied gift card");

    /* ==========================================================
       Shipping line
       ========================================================== */
    storage.set(
      "yl-cart-v1",
      JSON.stringify({
        version: 1,
        items: [{ id: "physical-item", qty: 2, price: 25, name: "Physical Item" }]
      })
    );
    YLCart.init({ force: true });
    footHTML = drawerFootHTML();
    assert(
      footHTML.includes("<span>Shipping</span><strong>Free"),
      "A $50 cart clears the default $40 threshold and ships free"
    );

    /* A card that would leave 1-49 cents due: Stripe refuses that amount, so
       the Worker trims the coupon to leave its 50-cent minimum and the drawer
       must quote the same (workers/checkout.js STRIPE_MIN_CHARGE_CENTS). */
    YLCart.applyGiftCard({ code: "YALL-NEAR1", balance: 49.8, valid: true });
    footHTML = drawerFootHTML();
    assert(
      footHTML.includes("-$49.50") && !footHTML.includes("-$49.80"),
      "A card leaving 20 cents due is trimmed to leave Stripe's 50-cent minimum"
    );
    assert(
      /Estimated total \(before tax\)<\/span><strong>\$0\.50/.test(footHTML),
      "...and the estimate says 50 cents, which is what checkout will charge"
    );
    YLCart.applyGiftCard({ code: "YALL-FULL1", balance: 50, valid: true });
    footHTML = drawerFootHTML();
    assert(
      /Estimated total \(before tax\)<\/span><strong>\$0(\.00)?</.test(footHTML),
      "A card that covers the goods exactly still brings the total to zero"
    );
    YLCart.clear();

    storage.set(
      "yl-cart-v1",
      JSON.stringify({
        version: 1,
        items: [{ id: "physical-item", qty: 1, price: 10, name: "Physical Item" }]
      })
    );
    YLCart.init({ force: true });
    footHTML = drawerFootHTML();
    assert(
      footHTML.includes("<span>Shipping</span><strong>$10"),
      "A $10 cart is under the threshold and is quoted $10.00 shipping"
    );
    assert(
      footHTML.includes("Estimated total (before tax)</span><strong>$20"),
      "Estimated total adds shipping to the subtotal"
    );

    /* ==========================================================
       Pick-up survives a reload and is re-validated against the
       markets the site is currently advertising.
       ========================================================== */
    mockWindow.YL_EVENTS = {
      upcoming: [
        { name: "Landrum Market", dateLabel: "Sat Sep 6", location: "Landrum, SC" },
        { name: "Tryon Market", dateLabel: "Sat Sep 13", location: "Tryon, NC" }
      ]
    };
    storage.set("yl_cart_is_pickup", "true");
    storage.set("yl_cart_pickup_market", "Tryon Market — Sat Sep 13 (Tryon, NC)");
    YLCart.init({ force: true });
    footHTML = drawerFootHTML();
    assert(
      footHTML.includes('id="yl-cart-pickup-checkbox" checked'),
      "A stored pick-up preference survives a reload"
    );
    assert(
      footHTML.includes('value="Tryon Market — Sat Sep 13 (Tryon, NC)" selected'),
      "The stored market label is re-selected"
    );
    assert(
      footHTML.includes("<span>Shipping</span><strong>Free"),
      "Pick-up ships free whatever the subtotal"
    );

    storage.set("yl_cart_pickup_market", "Ghost Market — Sat Jan 1 (Nowhere, SC)");
    YLCart.init({ force: true });
    footHTML = drawerFootHTML();
    assert(
      !footHTML.includes("Ghost Market"),
      "A stored market that is no longer upcoming is discarded on load"
    );
    assert(
      footHTML.includes('value="Landrum Market — Sat Sep 6 (Landrum, SC)" selected'),
      "The next real market is selected in its place"
    );
    delete mockWindow.YL_EVENTS;
    storage.delete("yl_cart_is_pickup");
    storage.delete("yl_cart_pickup_market");

    /* ==========================================================
       load() drops lines the catalog no longer has, and lines that are
       not priceable at all, and says how many it dropped.
       ========================================================== */
    mockWindow.YL_PRODUCTS = {
      products: [{ id: "lavender-soak", name: "Lavender Soak", price: 18.0 }],
      bundles: [{ id: "starter-kit", name: "Starter Kit", price: 40 }]
    };
    storage.set(
      "yl-cart-v1",
      JSON.stringify({
        version: 1,
        items: [
          { id: "lavender-soak", qty: 1, price: 18, name: "Lavender Soak" },
          { id: "bundle-starter-kit", qty: 1, price: 40, name: "Starter Kit" },
          { id: "custom-box", qty: 1, price: 30, name: "Build-Your-Own Box" },
          { id: "yallternative-gift-card", qty: 1, price: 25, name: "Gift Card" },
          { id: "discontinued-salve", qty: 1, price: 19, name: "Discontinued" },
          { id: "lavender-soak", qty: 1, price: "not-a-price", name: "Broken Price" },
          { id: "", qty: 1, price: 5, name: "No Id" },
          null,
          42
        ]
      })
    );
    YLCart.init({ force: true });
    eq(
      YLCart.items().map((i) => i.id),
      ["lavender-soak", "bundle-starter-kit", "custom-box", "yallternative-gift-card"],
      "load() keeps catalog products, bundles and the two pseudo-ids only"
    );
    eq(storedItems().length, 4, "load() persists the cleaned cart so bad lines do not come back");

    const liveRegion = mockDocument.body.children.find(
      (el) => el.getAttribute && el.getAttribute("aria-live") === "polite"
    );
    eq(
      liveRegion && liveRegion.textContent,
      "No longer available, so it left your cart: Discontinued, Broken Price, No Id.",
      "load() names the lines it dropped"
    );

    storage.set(
      "yl-cart-v1",
      JSON.stringify({
        version: 1,
        items: [{ id: "lavender-soak", qty: 5000, price: 18, name: "Lavender Soak" }]
      })
    );
    YLCart.init({ force: true });
    eq(YLCart.count(), 99, "load() clamps a stored quantity to the hard ceiling");

    storage.set(
      "yl-cart-v1",
      JSON.stringify({
        version: 1,
        items: [
          {
            id: "lavender-soak",
            qty: "<img src=x onerror=alert(1)>",
            price: 18,
            name: "Lavender Soak"
          }
        ]
      })
    );
    YLCart.init({ force: true });
    itemsHTML = drawerItemsHTML();
    assert(
      !itemsHTML.includes("<img src=x"),
      "A non-numeric stored quantity never reaches the drawer as markup"
    );

    /* With no catalog on the page there is nothing to validate against, so
       nothing may be dropped. */
    mockWindow.YL_PRODUCTS = null;
    storage.set(
      "yl-cart-v1",
      JSON.stringify({
        version: 1,
        items: [{ id: "some-unknown-id", qty: 1, price: 9, name: "Unknown" }]
      })
    );
    YLCart.init({ force: true });
    eq(YLCart.items().length, 1, "load() keeps every line when no catalog is loaded");

    /* ==========================================================
       Checkout: one request in flight at a time, curated 400 text
       shown verbatim, a 409 that also drops the spent gift card, and a
       generic message for everything else.
       ========================================================== */
    storage.clear();
    storage.set(
      "yl-cart-v1",
      JSON.stringify({
        version: 1,
        items: [{ id: "physical-item", qty: 1, price: 20, name: "Physical Item" }]
      })
    );
    YLCart.init({ force: true });

    function drawerFoot() {
      return mockDocument.body.children
        .find((child) => child.id === "yl-cart-drawer")
        .querySelector("#yl-cart-foot");
    }
    function checkoutButton() {
      return drawerFoot().querySelector(".yl-cart-checkout");
    }
    function errorText() {
      const el = drawerFoot().querySelector(".yl-cart-error");
      return el ? el.textContent : "";
    }

    /* ==========================================================
       Checkout Start analytics: fires the moment the checkout POST is
       issued, carrying item count, subtotal in cents, and isPickup --
       so a real dashboard can build the Add to Cart -> Checkout Start ->
       Purchase funnel (docs/archive/2026-09-01/research/research-L-analytics.md
       §3). window.plausible is never called by this repo's own code --
       it's the Umami adapter main.js defines -- so this spies on it
       directly rather than asserting a network call.
       ========================================================== */
    const plausibleCalls = [];
    mockWindow.plausible = (name, opts) => plausibleCalls.push({ name, opts });
    global.fetch = () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ url: "https://checkout.stripe.com/pay/cs_test_xyz" })
      });
    checkoutButton()._listeners = {};
    YLCart.open();
    checkoutButton()._fire("click");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    const checkoutStartCall = plausibleCalls.find((c) => c.name === "Checkout Start");
    assert(
      checkoutStartCall,
      "Checkout Start analytics event fires the moment the checkout POST is issued"
    );
    eq(
      checkoutStartCall && checkoutStartCall.opts.props,
      { itemCount: 1, subtotalCents: 2000, isPickup: false },
      "Checkout Start carries item count, subtotal in cents, and isPickup"
    );
    delete mockWindow.plausible;
    (windowListeners.pageshow || []).forEach((fn) => fn({ type: "pageshow", persisted: true }));

    let checkoutCalls = 0;
    let lastCheckoutOpts = null;
    let resolveCheckout = null;
    global.fetch = (url, opts) => {
      checkoutCalls++;
      lastCheckoutOpts = opts;
      return new Promise((resolve) => {
        resolveCheckout = resolve;
      });
    };

    // Drop handlers accumulated by earlier renders, then render once so the
    // button carries exactly one click handler.
    checkoutButton()._listeners = {};
    YLCart.open();

    checkoutButton()._fire("click");
    checkoutButton()._fire("click");
    eq(checkoutCalls, 1, "A second click while a checkout is in flight starts no second session");
    assert(
      lastCheckoutOpts && lastCheckoutOpts.signal,
      "The checkout request carries an AbortController signal"
    );
    YLCart.open();
    eq(
      checkoutButton().disabled,
      true,
      "A re-render mid-request keeps the Checkout button disabled"
    );

    resolveCheckout({
      ok: false,
      status: 400,
      json: async () => ({ error: "That gift card has already been used." })
    });
    await new Promise((r) => setTimeout(r, 0));
    eq(
      errorText(),
      "That gift card has already been used.",
      "A 400 shows the Worker's curated message verbatim"
    );
    eq(checkoutButton().disabled, false, "The Checkout button is usable again after a failure");

    /* ==========================================================
       C-2 follow-on: the 409 the gift-card ledger returns when a
       concurrent spend beat this session to the card.
       ----------------------------------------------------------
       It reads like a 400 to the shopper -- the Worker's own words, and
       Checkout usable again -- but the card in state is spent, so it has to
       go from state AND from localStorage. Leaving it there sends the same
       dead code on every retry and fails the same way forever, and a reload
       resurrects it.
       ========================================================== */
    eq(
      YLCart.applyGiftCard({ code: "yall-abc1-def2-gh34", balance: 25, valid: true }),
      true,
      "409 setup: a gift card is applied before checkout"
    );
    eq(
      JSON.parse(mockLocalStorage.getItem("yl_applied_gift_card"))[0].code,
      "YALL-ABC1-DEF2-GH34",
      "409 setup: the applied card is stored in its normalised form"
    );
    assert(
      drawerFootHTML().includes("Gift Card Discount"),
      "409 setup: the drawer shows the gift card discount line"
    );

    let conflictBody = null;
    global.fetch = (url, opts) => {
      conflictBody = JSON.parse(opts.body);
      return Promise.resolve({
        ok: false,
        status: 409,
        json: async () => ({ error: "That gift card balance changed; please re-apply it." })
      });
    };
    checkoutButton()._listeners = {};
    YLCart.open();
    checkoutButton()._fire("click");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    eq(
      conflictBody && conflictBody.giftCardCode,
      "YALL-ABC1-DEF2-GH34",
      "The checkout payload carried the normalised gift card code"
    );
    eq(
      errorText(),
      "That gift card balance changed; please re-apply it.",
      "A 409 shows the Worker's message verbatim, like a 400"
    );
    eq(checkoutButton().disabled, false, "A 409 leaves the Checkout button usable again");
    eq(
      mockLocalStorage.getItem("yl_applied_gift_card"),
      null,
      "A 409 removes the spent gift card from storage"
    );
    assert(
      !drawerFootHTML().includes("Gift Card Discount"),
      "A 409 drops the gift card discount line from the drawer"
    );

    // The retry after a 409 must not re-send the code that just failed.
    conflictBody = null;
    checkoutButton()._listeners = {};
    YLCart.open();
    checkoutButton()._fire("click");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    eq(
      conflictBody && conflictBody.giftCardCode,
      undefined,
      "The retry after a 409 sends no gift card code at all"
    );

    /* A 409 with no usable body still says something true, and still drops
       the card -- the conflict is real whether or not the Worker explained
       it. */
    global.fetch = async () => ({
      ok: false,
      status: 409,
      json: async () => {
        throw new SyntaxError("Unexpected token < in JSON at position 0");
      }
    });
    YLCart.applyGiftCard({ code: "YALL-ZZZZ-ZZZZ-ZZZZ", balance: 25, valid: true });
    checkoutButton()._listeners = {};
    YLCart.open();
    checkoutButton()._fire("click");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    eq(
      errorText(),
      "That gift card balance changed; please re-apply it.",
      "A bodyless 409 falls back to the balance-changed message"
    );
    eq(
      mockLocalStorage.getItem("yl_applied_gift_card"),
      null,
      "A bodyless 409 still removes the spent gift card"
    );

    /* A 400 is not a gift-card conflict: whatever else is wrong with the
       cart, the shopper's card must survive it. */
    YLCart.applyGiftCard({ code: "YALL-KEEP-KEEP-KEEP", balance: 25, valid: true });
    global.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: "Product not found: some-unknown-id" })
    });
    checkoutButton()._listeners = {};
    YLCart.open();
    checkoutButton()._fire("click");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    eq(
      errorText(),
      "Product not found: some-unknown-id",
      "A 400 still shows the Worker's curated message"
    );
    eq(
      JSON.parse(mockLocalStorage.getItem("yl_applied_gift_card") || "null") &&
        JSON.parse(mockLocalStorage.getItem("yl_applied_gift_card"))[0].code,
      "YALL-KEEP-KEEP-KEEP",
      "A 400 leaves the applied gift card alone"
    );
    YLCart.clear();
    storage.set(
      "yl-cart-v1",
      JSON.stringify({
        version: 1,
        items: [{ id: "physical-item", qty: 1, price: 20, name: "Physical Item" }]
      })
    );
    YLCart.init({ force: true });

    global.fetch = async () => ({
      ok: false,
      status: 500,
      json: async () => {
        throw new SyntaxError("Unexpected token < in JSON at position 0");
      }
    });
    checkoutButton()._listeners = {};
    YLCart.open();
    checkoutButton()._fire("click");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    eq(
      errorText(),
      "Sorry, checkout isn't available right now. Please try again in a moment.",
      "A non-JSON 500 falls back to the generic message instead of a parser error"
    );

    /* ==========================================================
       Availability auto-fix: a 400 that carries `unavailable` removes the
       named line(s), persists, says what went and why, and leaves the
       shopper to click Checkout again -- no auto-retry, no redirect.
       ========================================================== */
    const savedProductsForAutofix = mockWindow.YL_PRODUCTS;
    mockWindow.YL_PRODUCTS = {
      products: [
        { id: "keep-soak", name: "Keep Soak", price: 18, category: "soaks" },
        { id: "backroad-soak", name: "Backroad Soak", price: 12, category: "soaks" },
        {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          price: 19.99,
          category: "salves",
          variants: {
            name: "Size",
            options: [
              { label: "2oz", priceDelta: 0 },
              { label: "4oz", priceDelta: 15, soldOut: true }
            ]
          }
        },
        { id: "shimmer-oil", name: "Shimmer Oil", price: 20, category: "body" }
      ],
      bundles: [
        {
          id: "pride-set",
          name: "Pride Set",
          productIds: ["keep-soak", "shimmer-oil"],
          discountPercent: 10
        }
      ],
      shop: { freeShippingThreshold: 40 }
    };
    function seedAutofixCart() {
      storage.clear();
      storage.set(
        "yl-cart-v1",
        JSON.stringify({
          version: 1,
          items: [
            { id: "keep-soak", qty: 1, price: 18, name: "Keep Soak" },
            { id: "backroad-soak", qty: 2, price: 12, name: "Backroad Soak" },
            {
              id: "frankincense-salve",
              qty: 1,
              price: 19.99,
              name: "Frankincense Salve",
              variantLabel: "2oz"
            },
            { id: "bundle-pride-set", qty: 1, price: 34.2, name: "Pride Set" }
          ]
        })
      );
      YLCart.init({ force: true });
    }
    function autofixLiveText() {
      const el = mockDocument.body.children.find(
        (c) => c.getAttribute && c.getAttribute("aria-live") === "polite"
      );
      return el ? el.textContent : "";
    }
    function storedIds() {
      const raw = JSON.parse(mockLocalStorage.getItem("yl-cart-v1") || "{}");
      return (raw.items || []).map((i) => i.id);
    }

    seedAutofixCart();
    eq(
      YLCart.items().map((i) => i.id),
      ["keep-soak", "backroad-soak", "frankincense-salve", "bundle-pride-set"],
      "autofix setup: four sellable lines load"
    );

    let autofixCalls = 0;
    const locationBefore = mockWindow.location;
    global.fetch = async () => {
      autofixCalls++;
      return {
        ok: false,
        status: 400,
        json: async () => ({
          error: "Sold out: Backroad Soak",
          unavailable: [
            { id: "backroad-soak", reason: "sold_out" },
            { id: "bundle-pride-set", reason: "member_unavailable", member: "shimmer-oil" }
          ]
        })
      };
    };
    checkoutButton()._listeners = {};
    YLCart.open();
    checkoutButton()._fire("click");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    eq(
      YLCart.items().map((i) => i.id),
      ["keep-soak", "frankincense-salve"],
      "the two lines the Worker named are removed; the other two stay"
    );
    eq(
      storedIds(),
      ["keep-soak", "frankincense-salve"],
      "...and the removal is persisted, so a reload does not bring them back"
    );
    eq(
      errorText(),
      "Sold out: Backroad Soak was removed from your cart. " +
        "Pride Set was removed from your cart: Shimmer Oil is unavailable.",
      "the drawer names each removed line and why, in plain text"
    );
    assert(
      /Backroad Soak was removed from your cart/.test(autofixLiveText()),
      "the aria-live region announces the removal"
    );
    eq(autofixCalls, 1, "checkout is NOT retried on the shopper's behalf");
    eq(mockWindow.location, locationBefore, "...and nothing navigates to Stripe");
    eq(
      checkoutButton().disabled,
      false,
      "the Checkout button is ready for the shopper's next click"
    );

    /* A refusal that names an option only removes the line holding THAT
       option: the sold-out 4oz must not take the 2oz out of the cart. With
       nothing matching, the Worker's own message is shown as before. */
    global.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        error: "Product not purchasable: frankincense-salve",
        unavailable: [{ id: "frankincense-salve", variant: "4oz", reason: "sold_out" }]
      })
    });
    checkoutButton()._listeners = {};
    YLCart.open();
    checkoutButton()._fire("click");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    eq(
      YLCart.items().map((i) => i.id),
      ["keep-soak", "frankincense-salve"],
      "a sold-out 4oz does not remove the 2oz line"
    );
    eq(
      errorText(),
      "Product not purchasable: frankincense-salve",
      "...and with nothing removed the Worker's message is shown verbatim"
    );

    /* The option match is forgiving the way the Worker's is (case, space). */
    global.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        error: "Sold out: Frankincense Salve (2oz)",
        unavailable: [{ id: "frankincense-salve", variant: " 2OZ ", reason: "sold_out" }]
      })
    });
    checkoutButton()._listeners = {};
    YLCart.open();
    checkoutButton()._fire("click");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    eq(
      YLCart.items().map((i) => i.id),
      ["keep-soak"],
      "the matching 2oz line is removed"
    );
    eq(
      errorText(),
      "Sold out: Frankincense Salve (2oz) was removed from your cart.",
      "...and the notice carries the option label"
    );

    /* Fewer left than the cart holds: the line comes down to what there is
       and the drawer says so. The Worker used to sell the smaller order
       without a word (2026-12-11). */
    YLCart.add({ id: "keep-soak", name: "Keep Soak", price: 10, qty: 2 });
    let sentBody = null;
    const refuseShort = (shortened) => async (url, opts) => {
      sentBody = JSON.parse(opts.body);
      return {
        ok: false,
        status: 400,
        json: async () => ({ error: "Only 2 left of Keep Soak.", shortened })
      };
    };
    for (const [shortened, qty, why] of [
      [[null, { line: 7, id: "keep-soak", qty: 1 }], 3, "a line number that is not in the cart"],
      [[{ line: 0, id: "other", qty: 1 }], 3, "an id that does not match its line"],
      [[{ line: 0, id: "keep-soak", qty: 9 }], 3, "a larger number than was asked for"],
      [[{ line: 0, id: "keep-soak", qty: 2 }], 2, "what is left"]
    ]) {
      global.fetch = refuseShort(shortened);
      checkoutButton()._listeners = {};
      YLCart.open();
      checkoutButton()._fire("click");
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      eq(YLCart.items()[0].qty, qty, "shortened by " + why + ": the cart holds " + qty);
    }
    eq(sentBody.exactQuantities, true, "checkout asks to be told, not cut short");
    assert(
      /^Only 2 left of .*your cart now has 2 instead of 3/.test(errorText()),
      "the drawer says what changed and why -- got " + errorText()
    );

    /* A hostile body is data, never markup or a crash: an entry with no id,
       a non-object entry, and an id that is not in the cart all do nothing. */
    global.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({
        error: "Sold out: <b>x</b>",
        unavailable: [null, 42, { reason: "sold_out" }, { id: "not-in-cart", reason: "sold_out" }]
      })
    });
    checkoutButton()._listeners = {};
    YLCart.open();
    checkoutButton()._fire("click");
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    eq(
      YLCart.items().map((i) => i.id),
      ["keep-soak"],
      "junk entries remove nothing"
    );
    eq(errorText(), "Sold out: <b>x</b>", "...and the message is shown as text, not markup");

    /* The normal path: a set whose member is unavailable never reaches the
       Worker at all -- load() drops it, as it drops a sold-out product. */
    mockWindow.YL_PRODUCTS.products[3].stock = 0; // shimmer-oil, the Pride Set's member
    seedAutofixCart();
    eq(
      YLCart.items().map((i) => i.id),
      ["keep-soak", "backroad-soak", "frankincense-salve"],
      "load() drops a saved gift set whose member has sold out"
    );
    eq(storedIds().indexOf("bundle-pride-set"), -1, "...and persists the drop");
    delete mockWindow.YL_PRODUCTS.products[3].stock;
    mockWindow.YL_PRODUCTS.products[1].inStock = false; // backroad-soak
    seedAutofixCart();
    eq(
      YLCart.items().map((i) => i.id),
      ["keep-soak", "frankincense-salve", "bundle-pride-set"],
      "load() drops a saved product whose catalog entry says inStock: false"
    );

    mockWindow.YL_PRODUCTS = savedProductsForAutofix;
    storage.clear();
    storage.set(
      "yl-cart-v1",
      JSON.stringify({
        version: 1,
        items: [{ id: "physical-item", qty: 1, price: 20, name: "Physical Item" }]
      })
    );
    YLCart.init({ force: true });

    /* ==========================================================
       2026-12 rendered audit: what Checkout says while it waits, where a
       refusal goes, and getting the button back after Back from Stripe
       ========================================================== */
    {
      const tick = () => new Promise((r) => setTimeout(r, 0));
      const GENERIC = "Sorry, checkout isn't available right now. Please try again in a moment.";
      const OFFLINE = "Looks like you're offline. Check your connection, then try Checkout again.";

      /* A 500, then a retry that never answers. */
      global.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
      checkoutButton()._listeners = {};
      YLCart.open();
      eq(checkoutButton().textContent, "Checkout", "idle, the button reads Checkout");
      checkoutButton()._fire("click");
      eq(
        checkoutButton().textContent,
        "Starting checkout…",
        'while the Worker is asked the button reads "Starting checkout…", not "Redirecting…"'
      );
      eq(checkoutButton().disabled, true, "...and is disabled");
      await tick();
      await tick();
      eq(errorText(), GENERIC, "a 500 shows the house sentence");
      assert(!/--|—/.test(errorText()), "...which carries no double hyphen or dash");
      eq(checkoutButton().textContent, "Checkout", "...and the button reads Checkout again");
      eq(checkoutButton().disabled, false, "...and is enabled again");

      let answer = null;
      global.fetch = () =>
        new Promise((resolve) => {
          answer = resolve;
        });
      checkoutButton()._listeners = {};
      YLCart.open();
      checkoutButton()._fire("click");
      eq(
        errorText(),
        "",
        "a retry clears the last attempt's error before the new answer comes back"
      );
      eq(
        checkoutButton().textContent,
        "Starting checkout…",
        "...while the button says it is trying"
      );
      assert(typeof answer === "function", "the retry reached the Worker");

      /* The Worker answers with a URL: only now is it "Redirecting…". */
      answer({
        ok: true,
        status: 200,
        json: async () => ({ url: "https://checkout.stripe.com/pay/cs_test_back" })
      });
      await tick();
      await tick();
      eq(
        checkoutButton().textContent,
        "Redirecting…",
        'once the Worker has answered with a URL the button reads "Redirecting…"'
      );
      eq(checkoutButton().disabled, true, "...and stays disabled while the page leaves");

      /* Back from Stripe: the page comes out of the back/forward cache
         exactly as it was frozen, and only `pageshow` says so. */
      const pageshow = windowListeners.pageshow || [];
      assert(pageshow.length > 0, "cart.js listens for pageshow on window");
      pageshow.forEach((fn) => fn({ type: "pageshow", persisted: false }));
      eq(
        checkoutButton().disabled,
        true,
        "an ordinary pageshow (a first load, not a restore) leaves the redirect alone"
      );
      /* The purchase went through in the meantime, in another tab. */
      storage.set(
        "yl-cart-v1",
        JSON.stringify({
          version: 1,
          items: [{ id: "physical-item", qty: 3, price: 20, name: "Physical Item" }]
        })
      );
      eq(YLCart.count(), 1, "(the frozen page still holds the cart it was left with)");
      pageshow.forEach((fn) => fn({ type: "pageshow", persisted: true }));
      eq(
        checkoutButton().disabled,
        false,
        "a page restored from the back/forward cache gets an enabled Checkout back"
      );
      eq(checkoutButton().textContent, "Checkout", "...reading Checkout, not Redirecting…");
      eq(YLCart.count(), 3, "...and re-reads the cart, which no storage event reached");

      /* Offline says so. navigator.onLine is believed only when it is false,
         and only for a request that got no answer at all. */
      const navDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
      const setOnline = (onLine) =>
        Object.defineProperty(globalThis, "navigator", {
          value: { onLine },
          configurable: true,
          writable: true
        });
      const attempt = async (fetchImpl) => {
        global.fetch = fetchImpl;
        checkoutButton()._listeners = {};
        YLCart.open();
        checkoutButton()._fire("click");
        await tick();
        await tick();
        return errorText();
      };
      const dropped = () => Promise.reject(new TypeError("Failed to fetch"));
      const refused = async () => ({ ok: false, status: 503, json: async () => ({}) });
      try {
        setOnline(false);
        eq(await attempt(dropped), OFFLINE, "offline and unanswered: the error says so");
        eq(
          await attempt(refused),
          GENERIC,
          "offline flag but the Worker DID answer: its refusal is not blamed on the connection"
        );
        setOnline(true);
        eq(await attempt(dropped), GENERIC, "online and unanswered: the house sentence");
      } finally {
        if (navDescriptor) Object.defineProperty(globalThis, "navigator", navDescriptor);
        else delete globalThis.navigator;
      }
      eq(checkoutButton().disabled, false, "every one of those leaves Checkout usable");

      /* ---- A gift note belongs to a parcel ----
         The tick box is not offered on a cart of gift cards, so a tick left
         over from an earlier cart must not reach the Worker either. */
      const savedContent = mockWindow.YL_CONTENT;
      mockWindow.YL_CONTENT = { site: { enableGiftOrders: true } };
      const sendCart = async (items) => {
        storage.clear();
        storage.set("yl-cart-v1", JSON.stringify({ version: 1, items }));
        storage.set("yl_is_gift_order", "true");
        storage.set("yl_gift_message", "Happy birthday, Mama");
        YLCart.init({ force: true });
        let body = null;
        global.fetch = (url, opts) => {
          body = JSON.parse(opts.body);
          return Promise.resolve({ ok: false, status: 400, json: async () => ({ error: "stop" }) });
        };
        checkoutButton()._listeners = {};
        const foot = drawerFootHTML();
        YLCart.open();
        checkoutButton()._fire("click");
        await tick();
        await tick();
        return { body, foot, lines: drawerItemsHTML() };
      };
      const CARD = {
        id: "yallternative-gift-card",
        qty: 1,
        price: 42,
        name: "Gift Card",
        variantName: "Amount",
        variantLabel: "Preset $42"
      };
      const SOAP = { id: "physical-item", qty: 1, price: 20, name: "Physical Item" };

      const cardOnly = await sendCart([CARD]);
      eq(YLCart.items().length, 1, "gift-card-only fixture: the card is the cart's one line");
      assert(cardOnly.body, "gift-card-only cart: checkout reached the Worker");
      eq(
        cardOnly.body &&
          ["isGiftOrder", "is_gift_order", "giftMessage", "gift_message"].filter(
            (k) => k in cardOnly.body
          ),
        [],
        "gift-card-only cart: no gift flag and no packing-slip note are sent"
      );
      assert(
        !cardOnly.foot.includes("yl-cart-giftorder-wrap"),
        "gift-card-only cart: the gift note is not offered"
      );
      assert(cardOnly.lines.includes("Amount: $42"), 'the gift card line reads "Amount: $42"');
      assert(!/Variant:|Preset \$42</.test(cardOnly.lines), '...not "Variant: Preset $42"');

      const withParcel = await sendCart([CARD, SOAP]);
      eq(YLCart.items().length, 2, "mixed fixture: both lines survive");
      eq(
        withParcel.body && [withParcel.body.isGiftOrder, withParcel.body.gift_message],
        [true, "Happy birthday, Mama"],
        "with something to pack, the gift flag and the note are sent as before"
      );
      assert(withParcel.foot.includes("yl-cart-giftorder-wrap"), "...and the gift note is offered");
      mockWindow.YL_CONTENT = savedContent;
      storage.clear();
      storage.set(
        "yl-cart-v1",
        JSON.stringify({
          version: 1,
          items: [{ id: "physical-item", qty: 1, price: 20, name: "Physical Item" }]
        })
      );
      YLCart.init({ force: true });
    }

    // Verify inline two-step sign-in flow in loyalty-drawer.js + BroadcastChannel sync
    const loyaltyDrawer = require("../assets/js/loyalty-drawer.js");
    loyaltyDrawer.reset();
    global.window.YL_LOYALTY_DRAWER = loyaltyDrawer;

    const apiCalls = [];
    let signInStepRenders = 0;
    let savedTok = "";
    const fakeCardListeners = {};
    const fakeInput = { value: "" };
    const fakeSubmitBtn = { disabled: false, textContent: "Verify & unlock" };
    const fakeResendBtn = { disabled: false, textContent: "Resend code" };
    const fakeChangeBtn = { disabled: false, textContent: "Change" };
    let fakeCardConnected = true;
    const fakeCard = {
      get isConnected() {
        return fakeCardConnected;
      },
      addEventListener(ev, fn) {
        fakeCardListeners[ev] = fn;
      },
      querySelector(sel) {
        if (sel === "#yl-cart-lv-in") return fakeInput;
        if (sel === ".yl-cart-lv-resend") return fakeResendBtn;
        if (sel === ".yl-cart-lv-submit") return fakeSubmitBtn;
        return null;
      },
      querySelectorAll(sel) {
        if (sel.includes(".yl-cart-lv-submit")) {
          return [fakeSubmitBtn, fakeResendBtn, fakeChangeBtn];
        }
        return [];
      }
    };
    const fakeFoot = {
      querySelector(sel) {
        return sel === ".yl-cart-loyalty-vault" ? fakeCard : null;
      }
    };
    const signInCtx = {
      sessionToken: "",
      signInOpen: true,
      earnHtml: '<div class="yl-cart-earn-points">Earn <strong>36</strong> Alt-Points</div>',
      loyalty: { name: "Alt-Points", pointsPerDollar: 1, rewardThreshold: 100, rewardCents: 500 },
      appliedPromo: null,
      promosAllowed: true,
      escapeHtml: (s) =>
        String(s || "").replace(
          /[&<>"']/g,
          (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
        ),
      tr: (_k, p, fb) => (typeof p === "string" ? p : fb || ""),
      render: () => {
        signInStepRenders++;
        // Simulate real cart.js footEl.innerHTML rebuild detaching the prior card
        fakeCardConnected = false;
      },
      applyPromoCode: () => {},
      removePromo: () => {},
      redeemLoyaltyPoints: () => Promise.resolve({}),
      onSession: (tok) => {
        savedTok = tok;
        signInCtx.sessionToken = tok;
      }
    };

    loyaltyDrawer.openSignIn(signInCtx);
    const emailStepHtml = loyaltyDrawer.renderHTML(signInCtx);
    assert(
      emailStepHtml.includes('data-turnstile-action="order_code"') &&
        emailStepHtml.includes('type="email"') &&
        emailStepHtml.includes("Send 6-digit code"),
      "Loyalty inline sign-in: renders email step with Turnstile hook"
    );

    global.fetch = async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : {};
      apiCalls.push({ url, body, auth: init.headers?.Authorization || "" });
      if (url === "/api/orders/request-code") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, message: "Code sent to shopper@example.com." })
        };
      }
      if (url === "/api/orders/verify-code") {
        if (body.code === "000000") {
          return {
            ok: false,
            status: 403,
            json: async () => ({ error: "That code is invalid or expired." })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            sessionToken: "sess_inline_tok_123",
            expiresInSeconds: 1800
          })
        };
      }
      if (url === "/api/loyalty-balance") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            balance: 140,
            threshold: 100,
            rewardCents: 500,
            canRedeem: true,
            rewards: [{ code: "ALT5-LIVE", amountCents: 500, status: "active" }]
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    loyaltyDrawer.bind(fakeFoot, signInCtx);
    fakeInput.value = "shopper@example.com";
    fakeCardListeners.submit({ preventDefault() {}, target: fakeCard });
    await new Promise((r) => setTimeout(r, 10));

    const codeStepHtml = loyaltyDrawer.renderHTML(signInCtx);
    assert(
      apiCalls.some(
        (c) => c.url === "/api/orders/request-code" && c.body.email === "shopper@example.com"
      ),
      "Loyalty inline sign-in: submitting email posts /api/orders/request-code"
    );
    assert(
      codeStepHtml.includes('inputmode="numeric"') &&
        codeStepHtml.includes('autocomplete="one-time-code"') &&
        codeStepHtml.includes("Verify & unlock") &&
        codeStepHtml.includes("Resend code"),
      "Loyalty inline sign-in: transitions to 6-digit numeric code step with Resend control"
    );

    // Wrong code -> inline role="alert" error
    fakeInput.value = "000000";
    fakeCardListeners.submit({ preventDefault() {}, target: fakeCard });
    await new Promise((r) => setTimeout(r, 10));
    const errHtml = loyaltyDrawer.renderHTML(signInCtx);
    assert(
      errHtml.includes('role="alert"') && errHtml.includes("invalid or expired"),
      "Loyalty inline sign-in: invalid code displays inline alert error"
    );

    // Input listener ignores events from elements other than #yl-cart-lv-in
    fakeCardListeners.input({ target: { id: "yl-cart-lv-in", value: "112233" } });
    fakeCardListeners.input({ target: { id: "cf-turnstile-input", value: "NOISE" } });
    const scopedInputHtml = loyaltyDrawer.renderHTML(signInCtx);
    assert(
      scopedInputHtml.includes('value="112233"') && !scopedInputHtml.includes("NOISE"),
      "Loyalty inline sign-in: input listener updates auth only for #yl-cart-lv-in"
    );

    // Resend code disables controls in place BEFORE Turnstile resolves WITHOUT detaching card
    let resolveTurnstile = null;
    let turnstileCardWasConnected = false;
    fakeCardConnected = true;
    fakeSubmitBtn.disabled = false;
    fakeSubmitBtn.textContent = "Verify & unlock";
    fakeResendBtn.disabled = false;
    fakeResendBtn.textContent = "Resend code";
    fakeChangeBtn.disabled = false;
    const savedTelemetry = global.window.YL_TELEMETRY;
    global.window.YL_TELEMETRY = {
      waitForTurnstileToken: (cardEl) => {
        turnstileCardWasConnected = Boolean(cardEl && cardEl.isConnected);
        return new Promise((resolve) => {
          resolveTurnstile = resolve;
        });
      },
      resetTurnstile: () => {}
    };
    const reqCountBefore = apiCalls.filter((c) => c.url === "/api/orders/request-code").length;
    const rendersBeforeResend = signInStepRenders;
    fakeCardListeners.click({
      target: {
        closest: () => ({ classList: { contains: (k) => k === "yl-cart-lv-resend" } })
      }
    });
    const resendingHtml = loyaltyDrawer.renderHTML(signInCtx);
    assert(
      signInStepRenders === rendersBeforeResend &&
        turnstileCardWasConnected &&
        fakeSubmitBtn.disabled &&
        fakeResendBtn.disabled &&
        fakeChangeBtn.disabled &&
        fakeResendBtn.textContent === "Sending…" &&
        typeof resolveTurnstile === "function" &&
        !resendingHtml.includes("Verifying…") &&
        resendingHtml.includes("Sending…") &&
        resendingHtml.includes("disabled"),
      "Loyalty inline sign-in: Resend code keeps Turnstile card connected while disabling controls in place with Sending… state"
    );
    resolveTurnstile("ts_unit_tok_1");
    await new Promise((r) => setTimeout(r, 10));
    global.window.YL_TELEMETRY = savedTelemetry;
    const reqCallsAfterResend = apiCalls.filter((c) => c.url === "/api/orders/request-code");
    assert(
      reqCallsAfterResend.length === reqCountBefore + 1 &&
        reqCallsAfterResend[reqCallsAfterResend.length - 1].body["cf-turnstile-response"] ===
          "ts_unit_tok_1",
      "Loyalty inline sign-in: Resend code requests a fresh code with Turnstile token"
    );

    // Valid code -> verifies, saves session token, calls ensureLoaded -> renders live vault
    fakeInput.value = "654 321";
    fakeCardListeners.submit({ preventDefault() {}, target: fakeCard });
    await new Promise((r) => setTimeout(r, 10));
    const vaultHtml = loyaltyDrawer.renderHTML(signInCtx);
    assert(
      savedTok === "sess_inline_tok_123" &&
        apiCalls.some(
          (c) => c.url === "/api/loyalty-balance" && c.auth === "Bearer sess_inline_tok_123"
        ) &&
        vaultHtml.includes("140 Alt-Points available") &&
        vaultHtml.includes("ALT5-LIVE") &&
        signInStepRenders >= 3,
      "Loyalty inline sign-in: valid code stores session token and immediately unlocks live vault"
    );

    // Non-401/403 balance failures (500, 429, network) trigger render(), show alert + retry, and recover on retry
    for (const errMode of [
      {
        label: "500",
        res: () =>
          Promise.resolve({ ok: false, status: 500, json: async () => ({ error: "Server busy." }) })
      },
      {
        label: "429",
        res: () =>
          Promise.resolve({
            ok: false,
            status: 429,
            json: async () => ({ error: "Rate limited." })
          })
      },
      { label: "network", res: () => Promise.reject(new Error("offline")) }
    ]) {
      loyaltyDrawer.reset();
      signInCtx.sessionToken = "sess_err_" + errMode.label;
      let errRenders = 0;
      let balanceCalls = 0;
      const errCtx = {
        ...signInCtx,
        render: () => {
          errRenders++;
        }
      };
      global.fetch = async (url) => {
        if (url === "/api/loyalty-balance") {
          balanceCalls++;
          if (balanceCalls === 1) return errMode.res();
          return {
            ok: true,
            status: 200,
            json: async () => ({
              balance: 120,
              threshold: 100,
              rewardCents: 500,
              canRedeem: true,
              rewards: []
            })
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      };
      await loyaltyDrawer.ensureLoaded(errCtx);
      const failHtml = loyaltyDrawer.renderHTML(errCtx);
      assert(
        errRenders >= 1 &&
          failHtml.includes('role="alert"') &&
          failHtml.includes("yl-cart-lv-retry") &&
          !failHtml.includes("Verifying…"),
        `Loyalty balance ${errMode.label} failure: triggers render() and displays retryable alert error`
      );
      loyaltyDrawer.bind(fakeFoot, errCtx);
      fakeCardListeners.click({
        target: {
          closest: () => ({ classList: { contains: (k) => k === "yl-cart-lv-retry" } })
        }
      });
      await new Promise((r) => setTimeout(r, 10));
      const recoveredHtml = loyaltyDrawer.renderHTML(errCtx);
      assert(
        balanceCalls === 2 && recoveredHtml.includes("120 Alt-Points available"),
        `Loyalty balance ${errMode.label} failure: clicking retry recovers into live vault`
      );
    }

    // 401 and 403 balance failures clear the session via onSession("")
    for (const code of [401, 403]) {
      loyaltyDrawer.reset();
      let cleared = null;
      const authErrCtx = {
        ...signInCtx,
        sessionToken: "sess_expired_" + code,
        onSession: (t) => {
          cleared = t;
        }
      };
      global.fetch = async () => ({
        ok: false,
        status: code,
        json: async () => ({ error: "Unauthorized" })
      });
      await loyaltyDrawer.ensureLoaded(authErrCtx);
      assert(cleared === "", `Loyalty balance ${code}: clears session via onSession("")`);
    }

    // Restore fetch mock for BroadcastChannel tests
    global.fetch = async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : {};
      apiCalls.push({ url, body, auth: init.headers?.Authorization || "" });
      if (url === "/api/loyalty-balance") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            balance: 140,
            threshold: 100,
            rewardCents: 500,
            canRedeem: true,
            rewards: [{ code: "ALT5-LIVE", amountCents: 500, status: "active" }]
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    };

    // BroadcastChannel sync from /orders.html unlocks cart drawer
    let bcInstance = null;
    const origBC = global.window.BroadcastChannel;
    global.window.BroadcastChannel = class FakeBC {
      constructor(name) {
        this.name = name;
        this.listeners = {};
        bcInstance = this;
      }
      addEventListener(ev, fn) {
        this.listeners[ev] = fn;
      }
      postMessage() {}
      close() {}
    };
    const ssMap = new Map();
    const origSS = global.sessionStorage;
    global.sessionStorage = {
      getItem: (k) => (ssMap.has(k) ? ssMap.get(k) : null),
      setItem: (k, v) => ssMap.set(k, String(v)),
      removeItem: (k) => ssMap.delete(k)
    };
    loyaltyDrawer.reset();
    YLCart.init({ force: true });
    assert(
      bcInstance &&
        bcInstance.name === "yl_orders_session" &&
        typeof bcInstance.listeners.message === "function",
      "Loyalty BroadcastChannel: cart subscribes to yl_orders_session"
    );
    bcInstance.listeners.message({ data: { type: "session", token: "sess_from_orders_tab" } });
    await new Promise((r) => setTimeout(r, 10));
    assert(
      ssMap.get("yl_orders_session_token") === "sess_from_orders_tab" &&
        apiCalls.some(
          (c) => c.url === "/api/loyalty-balance" && c.auth === "Bearer sess_from_orders_tab"
        ),
      "Loyalty BroadcastChannel: session broadcast from /orders.html unlocks cart drawer automatically"
    );
    bcInstance.listeners.message({ data: { type: "clear" } });
    assert(
      !ssMap.has("yl_orders_session_token"),
      "Loyalty BroadcastChannel: clear broadcast removes stored session token"
    );
    global.window.BroadcastChannel = origBC;
    global.sessionStorage = origSS;
    loyaltyDrawer.reset();
    delete global.window.YL_LOYALTY_DRAWER;

    global.fetch = originalFetch;

    /* ==========================================================
       H-12: the footer scrolls instead of pushing Checkout off screen
       ========================================================== */
    const fs = require("fs");
    const path = require("path");
    const cartCss = fs.readFileSync(
      path.join(__dirname, "..", "assets", "css", "cart.css"),
      "utf8"
    );
    const drawerRule = cartCss.match(/\.yl-cart-drawer\s*\{[^}]*\}/);
    assert(
      drawerRule && /overflow-y:\s*auto/.test(drawerRule[0]),
      "cart.css: the whole drawer is a single unified vertical scroller on desktop and mobile"
    );
    assert(
      drawerRule && /scroll-padding-bottom:\s*calc\(var\(--yl-cart-dock-h/.test(drawerRule[0]),
      "cart.css: the unified scroller keeps focus clear of the dock by the dock's measured height"
    );
    const headRule = cartCss.match(/\.yl-cart-head\s*\{[^}]*\}/);
    assert(
      headRule && /position:\s*sticky/.test(headRule[0]),
      "cart.css: the header stays pinned at the top of the unified scroller"
    );
    const footRule = cartCss.match(/\.yl-cart-foot\s*\{[^}]*\}/);
    assert(
      footRule && /display:\s*contents/.test(footRule[0]),
      "cart.css: .yl-cart-foot lifts its regions into the drawer's unified scroll column"
    );
    const itemsRule = cartCss.match(/\.yl-cart-items\s*\{[^}]*\}/);
    assert(
      itemsRule &&
        /overflow:\s*visible/.test(itemsRule[0]) &&
        /flex:\s*0\s+0\s+auto/.test(itemsRule[0]),
      "cart.css: .yl-cart-items flows inside the unified scroller instead of nesting a second scroller"
    );
    const shortQuery = cartCss.match(
      /@media\s*\(max-width:\s*600px\),\s*\(max-height:\s*500px\)\s*\{([\s\S]*?)\n\}/
    );
    const shortBody = shortQuery ? shortQuery[1] : "";
    assert(shortBody.length > 0, "cart.css: compact mobile/short-screen overrides remain in place");
    /* The scroll lock has to be on <html>: styles.css gives <html> an
       overflow of its own, so the viewport never consults <body>. */
    assert(
      /html:has\(\.yl-cart-drawer:popover-open\)[^{]*\{[^}]*overflow:\s*hidden/.test(cartCss),
      "cart.css: the open drawer locks scroll on <html>"
    );
    assert(
      !/body:has\([^)]*\)\s*\{[^}]*overflow:\s*hidden/.test(cartCss),
      "cart.css: no scroll lock is left on <body>, where it does nothing"
    );
    const dockRule = cartCss.match(/\.yl-cart-foot-dock\s*\{[^}]*\}/);
    assert(
      dockRule && /position:\s*sticky/.test(dockRule[0]) && /bottom:\s*0/.test(dockRule[0]),
      "cart.css: the dock is pinned to the bottom of whatever scrolls it"
    );
    assert(
      cartCss.indexOf("*/") < cartCss.indexOf("/* Monoline SVG Icon System */"),
      "cart.css: the file header comment is closed before the next comment"
    );

    /* ==========================================================
       Milestone 2: Cart Drawer Seasonal Workshop / Hiatus Notice
       ========================================================== */
    console.log("\n--- Milestone 2: Cart Drawer Seasonal Notice Tests ---");
    // 1. Enabled with link and showInCart = true
    mockWindow.YL_CONTENT = {
      site: {
        seasonalNotice: {
          enabled: true,
          showInCart: true,
          text: "Spring Foraging Hiatus: Orders ship next week.",
          link: "events.html"
        }
      }
    };
    YLCart.render();
    const seasonalEl = drawer.querySelector("#yl-cart-seasonal-notice");
    assert(seasonalEl != null, "Drawer contains #yl-cart-seasonal-notice element");
    eq(
      seasonalEl.style.display,
      "block",
      "Seasonal notice is visible when enabled and showInCart is true"
    );
    assert(
      seasonalEl.innerHTML.includes("Spring Foraging Hiatus: Orders ship next week."),
      "Seasonal notice renders configured text"
    );
    assert(
      seasonalEl.innerHTML.includes('href="/events.html"'),
      "Seasonal notice renders link when provided"
    );
    assert(
      seasonalEl.innerHTML.includes("yl-cart-seasonal-content"),
      "Seasonal notice contains .yl-cart-seasonal-content container"
    );

    // 2. Disabled seasonalNotice (enabled = false)
    mockWindow.YL_CONTENT = {
      site: {
        seasonalNotice: {
          enabled: false,
          showInCart: true,
          text: "Hidden notice"
        }
      }
    };
    YLCart.render();
    eq(seasonalEl.style.display, "none", "Seasonal notice is hidden when enabled is false");
    eq(seasonalEl.innerHTML, "", "Seasonal notice innerHTML is cleared when disabled");

    // 3. showInCart = false
    mockWindow.YL_CONTENT = {
      site: {
        seasonalNotice: {
          enabled: true,
          showInCart: false,
          text: "Header only notice"
        }
      }
    };
    YLCart.render();
    eq(seasonalEl.style.display, "none", "Seasonal notice is hidden when showInCart is false");

    /* ---- Checkout locale ------------------------------------------------
       The shop reads in six languages but Stripe Checkout used to render from
       Accept-Language, so a shopper browsing in Japanese could be handed an
       English payment page at the one step where confusion costs the order.
       The payload now carries the language the shop is being displayed in,
       read from the same `yl-lang` key assets/js/translator.js writes, and
       validated here rather than at the Worker alone: `locale` is a Stripe
       enum, and an unknown value fails the whole session. */
    {
      const cartInternals = require("../assets/js/cart.js");
      const { toCheckoutPayload, checkoutLocale, CHECKOUT_LOCALES } = cartInternals;
      assert(typeof checkoutLocale === "function", "cart.js exports checkoutLocale");
      eq(
        CHECKOUT_LOCALES,
        ["en", "es"],
        "checkout locale allow-list is exactly the languages the picker offers"
      );

      const savedTranslator = mockWindow.YL_TRANSLATOR;
      mockWindow.YL_TRANSLATOR = null;

      mockLocalStorage.removeItem("yl-lang");
      eq(checkoutLocale(), "en", "no stored preference falls back to en");

      CHECKOUT_LOCALES.forEach((code) => {
        mockLocalStorage.setItem("yl-lang", code);
        eq(checkoutLocale(), code, `stored preference ${code} is used verbatim`);
      });

      mockLocalStorage.setItem("yl-lang", "ES");
      eq(checkoutLocale(), "es", "stored preference is normalised to lower case");
      mockLocalStorage.setItem("yl-lang", "  es  ");
      eq(checkoutLocale(), "es", "stored preference is trimmed");

      /* "de" and "ja" were real choices until 2026-10-23; a shopper who picked
         one still has it in storage, and must check out in English. */
      ["de", "ja", "es-MX", "pt-BR", "klingon", "", "<script>", "../../etc/passwd"].forEach(
        (bad) => {
          mockLocalStorage.setItem("yl-lang", bad);
          eq(
            checkoutLocale(),
            "en",
            `unrecognised stored value ${JSON.stringify(bad)} falls back to en`
          );
        }
      );

      /* The live translator wins over storage: a ?lang= link changes the
         language of the page being read without rewriting storage first. */
      mockLocalStorage.setItem("yl-lang", "en");
      mockWindow.YL_TRANSLATOR = { getCurrentLanguage: () => "es" };
      eq(checkoutLocale(), "es", "the translator's live language beats the stored one");
      mockLocalStorage.setItem("yl-lang", "es");
      mockWindow.YL_TRANSLATOR = {
        getCurrentLanguage: () => {
          throw new Error("translator exploded");
        }
      };
      eq(checkoutLocale(), "es", "a throwing translator falls back to the stored preference");
      mockWindow.YL_TRANSLATOR = null;

      mockLocalStorage.setItem("yl-lang", "es");
      const payload = toCheckoutPayload([{ id: "lavender-soak", qty: 1 }], null, null, false, "");
      eq(payload.locale, "es", "the checkout payload carries the shopper's language");
      assert(
        Array.isArray(payload.items) && payload.items.length === 1,
        "adding the locale did not disturb the line items"
      );

      mockLocalStorage.setItem("yl-lang", "not-a-language");
      eq(
        toCheckoutPayload([{ id: "lavender-soak", qty: 1 }], null, null, false, "").locale,
        "en",
        "an unrecognised stored language never reaches the payload"
      );

      mockLocalStorage.removeItem("yl-lang");
      mockWindow.YL_TRANSLATOR = savedTranslator;
    }

    /* ==========================================================
       Promo codes: previewed by the Worker, applied through
       YLCart.applyPromoCode, stored as yl_applied_promo, re-estimated
       locally as the cart changes, one-or-the-other with a gift card,
       sent as discount_code, and dropped when the Worker refuses it.
       ========================================================== */
    {
      const internals = require("../assets/js/cart.js");
      const savedContent = mockWindow.YL_CONTENT;
      mockWindow.YL_CONTENT = { site: { loyaltyPointsPerDollar: 1 } };

      // ---- pure helpers
      eq(
        internals.normalizePromoCode(" wel come10 "),
        "WELCOME10",
        "normalizePromoCode strips spacing, upper-cases"
      );
      eq(internals.normalizePromoCode("A"), "", "normalizePromoCode: one character is not a code");
      eq(
        internals.normalizePromoCode("BAD!CODE"),
        "",
        "normalizePromoCode: punctuation is refused"
      );
      eq(
        internals.normalizePromoCode("A".repeat(41)),
        "",
        "normalizePromoCode: over 40 characters is refused"
      );
      eq(internals.normalizePromoCode(42), "", "normalizePromoCode: a non-string is refused");
      eq(internals.normalizeAppliedPromo(null), null, "normalizeAppliedPromo: nothing is nothing");
      eq(
        internals.normalizeAppliedPromo({ code: "X10", kind: "percent" }),
        null,
        "normalizeAppliedPromo: a percent code needs a percent"
      );
      eq(
        internals.normalizeAppliedPromo({ code: "X10", kind: "amount", amountOffCents: 0 }),
        null,
        "normalizeAppliedPromo: an amount code needs an amount"
      );
      eq(
        internals.normalizeAppliedPromo({
          valid: false,
          code: "X10",
          kind: "percent",
          percentOff: 10
        }),
        null,
        "normalizeAppliedPromo: a refused verdict is not stored"
      );
      eq(
        stripCheckedAt(
          internals.normalizeAppliedPromo({
            valid: true,
            code: "welcome10",
            kind: "percent",
            percentOff: 10,
            amountOffCents: null,
            minimumAmountCents: 0,
            restrictions: { firstTimeOnly: true },
            estimatedDiscountCents: 180,
            subtotalCents: 1800
          })
        ),
        {
          code: "WELCOME10",
          kind: "percent",
          percentOff: 10,
          amountOffCents: null,
          minimumAmountCents: 0,
          firstTimeOnly: true,
          estimatedDiscountCents: 180
        },
        "normalizeAppliedPromo keeps exactly the code's terms, canonical code, no ids"
      );
      const tenPct = { code: "TEN", kind: "percent", percentOff: 10 };
      const fiveOff = { code: "FIVE", kind: "amount", amountOffCents: 500 };
      const bigMin = { code: "BIG", kind: "percent", percentOff: 25, minimumAmountCents: 5000 };
      eq(internals.promoDiscountFor(tenPct, 18), 1.8, "promoDiscountFor: 10% of $18");
      eq(
        internals.promoDiscountFor(tenPct, 10.05),
        1.01,
        "promoDiscountFor: rounds to the cent like the Worker"
      );
      eq(internals.promoDiscountFor(fiveOff, 18), 5, "promoDiscountFor: $5 off $18");
      eq(
        internals.promoDiscountFor(fiveOff, 3),
        3,
        "promoDiscountFor: $5 off $3 is $3, never negative"
      );
      eq(
        internals.promoDiscountFor(bigMin, 18),
        0,
        "promoDiscountFor: nothing under the code's minimum"
      );
      eq(
        internals.promoDiscountFor(bigMin, 54),
        13.5,
        "promoDiscountFor: 25% once the minimum is met"
      );
      eq(internals.promoDiscountFor(tenPct, 0), 0, "promoDiscountFor: nothing on an empty cart");
      eq(internals.promoDiscountFor(null, 50), 0, "promoDiscountFor: no code, no discount");
      eq(
        internals.promoReasonClass("expired"),
        "expired",
        "promoReasonClass passes a known reason"
      );
      eq(
        internals.promoReasonClass("Stripe said no: WELCOME10"),
        "other",
        "promoReasonClass never passes free text through"
      );
      eq(internals.isFatalPromoReason("expired"), true, "an expired code is dropped");
      eq(internals.isFatalPromoReason("rate_limited"), false, "a throttled check keeps the code");
      eq(
        internals.isFatalPromoReason("unavailable"),
        false,
        "an unreachable Worker keeps the code"
      );

      // ---- the payload: discount_code, and never beside a gift card
      const withPromo = internals.toCheckoutPayload(
        [{ id: "a", qty: 1 }],
        null,
        null,
        false,
        "",
        " welcome10 "
      );
      eq(withPromo.discount_code, "WELCOME10", "toCheckoutPayload sends discount_code, normalized");
      eq(withPromo.discountCode, "WELCOME10", "...and its camelCase twin");
      const both = internals.toCheckoutPayload(
        [{ id: "a", qty: 1 }],
        null,
        "YALL-AAAA-BBBB-CCCC",
        false,
        "",
        "WELCOME10"
      );
      eq(both.gift_card_code, "YALL-AAAA-BBBB-CCCC", "with a gift card the card is sent");
      eq(both.gift_card_codes, ["YALL-AAAA-BBBB-CCCC"], "...alongside gift_card_codes array");
      eq(both.discount_code, "WELCOME10", "...and the promo code is sent too (stacking)");
      eq(
        internals.toCheckoutPayload([{ id: "a", qty: 1 }], null, null, false, "", "!!")
          .discount_code,
        undefined,
        "a malformed code is never sent"
      );
      eq(
        internals.toCheckoutPayload([{ id: "a", qty: 1 }], null, null, false, "").discount_code,
        undefined,
        "no code, no field"
      );

      // ---- the drawer
      storage.clear();
      storage.set(
        "yl-cart-v1",
        JSON.stringify({
          version: 1,
          items: [{ id: "physical-item", qty: 1, price: 20, name: "Physical Item" }]
        })
      );
      YLCart.init({ force: true });
      const promoCalls = [];
      mockWindow.plausible = (name, opts) => promoCalls.push({ name, opts });

      let foot = drawerFootHTML();
      assert(
        foot.includes("yl-cart-promo-toggle") && foot.includes("Add promo code"),
        "the drawer offers 'Add promo code' beside the gift card prompt"
      );
      assert(foot.includes('class="yl-cart-codes"'), "...in the shared codes row");
      assert(!foot.includes("yl-cart-promo-line"), "no discount line before a code is applied");

      eq(typeof YLCart.applyPromoCode, "function", "YLCart exposes applyPromoCode");
      eq(
        YLCart.applyPromoCode({ valid: false, reason: "unknown" }),
        false,
        "applyPromoCode rejects a refused verdict"
      );
      eq(
        YLCart.applyPromoCode({
          valid: true,
          code: "welcome10",
          kind: "percent",
          percentOff: 10,
          estimatedDiscountCents: 200
        }),
        true,
        "applyPromoCode accepts a valid verdict"
      );
      eq(
        stripCheckedAt(JSON.parse(mockLocalStorage.getItem("yl_applied_promo"))),
        {
          code: "WELCOME10",
          kind: "percent",
          percentOff: 10,
          amountOffCents: null,
          minimumAmountCents: 0,
          firstTimeOnly: false,
          estimatedDiscountCents: 200
        },
        "the applied code persists as yl_applied_promo in its normalized shape"
      );
      assert(
        promoCalls.some((c) => c.name === "Promo Code Applied" && c.opts === undefined),
        "Promo Code Applied is tracked with no properties"
      );

      foot = drawerFootHTML();
      assert(
        foot.includes("Promo code (WELCOME10)") && foot.includes("-$2"),
        "the totals show the estimated discount line"
      );
      assert(
        foot.includes("yl-cart-promo-applied") && foot.includes("10% off"),
        "the applied panel shows the code's terms"
      );
      assert(
        /Estimated total \(before tax\)<\/span><strong>\$28/.test(foot),
        "estimated total is goods + shipping - promo ($20 + $10 - $2)"
      );

      // Reload: the code survives, exactly like the gift card.
      YLCart.init({ force: true });
      foot = drawerFootHTML();
      assert(foot.includes("Promo code (WELCOME10)"), "a reload keeps the applied code");

      // A gift card stacks with the promo code: both apply (promo on goods, gift card on remaining goods + shipping).
      YLCart.applyGiftCard({ code: "YALL-GOOD1", balance: 50, valid: true });
      foot = drawerFootHTML();
      assert(
        foot.includes("Promo code (WELCOME10)") && foot.includes("-$2"),
        "with a gift card applied the promo line stays active"
      );
      assert(
        !foot.includes("yl-cart-promo-idle"),
        "...and the promo panel is no longer marked idle"
      );
      assert(
        foot.includes("-$28"),
        "...while the gift card covers remaining goods + shipping ($18 + $10)"
      );
      assert(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo")).code === "WELCOME10",
        "...the code stays stored alongside the gift card"
      );
      /* The gift card's own Remove, by the selector cart.js binds it with:
         the promo box shares the bare class (see GC_REMOVE in cart.js). */
      const gcRemove = drawerFoot().querySelector(
        ".yl-cart-giftcard-remove:not(.yl-cart-promo-remove)"
      );
      gcRemove._listeners = {};
      YLCart.open();
      gcRemove._fire("click");
      YLCart.close();
      foot = drawerFootHTML();
      assert(
        foot.includes("Promo code (WELCOME10)") && foot.includes("-$2"),
        "removing the gift card leaves the promo code active"
      );

      // A minimum the cart does not reach: the code stays, the line drops.
      YLCart.applyPromoCode({
        valid: true,
        code: "BIG25",
        kind: "percent",
        percentOff: 25,
        minimumAmountCents: 5000
      });
      foot = drawerFootHTML();
      assert(!foot.includes("yl-cart-promo-line"), "under the minimum there is no discount line");
      assert(foot.includes("at least $50"), "...and the applied panel says what is needed");

      // The CMS switch: no box, no line, nothing sent.
      YLCart.applyPromoCode({ valid: true, code: "welcome10", kind: "percent", percentOff: 10 });
      mockWindow.YL_CONTENT = { site: { enablePromoCodes: false } };
      foot = drawerFootHTML();
      assert(
        !foot.includes("yl-cart-promo-toggle") && !foot.includes("yl-cart-promo-applied"),
        "site.enablePromoCodes false hides the promo box entirely"
      );
      assert(!foot.includes("yl-cart-promo-line"), "...and applies no discount");
      let sentBody = null;
      global.fetch = (url, opts) => {
        sentBody = JSON.parse(opts.body);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ url: "https://checkout.stripe.com/pay/x" })
        });
      };
      checkoutButton()._listeners = {};
      YLCart.open();
      checkoutButton()._fire("click");
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      eq(sentBody && sentBody.discount_code, undefined, "...and sends no discount_code");
      (windowListeners.pageshow || []).forEach((fn) => fn({ type: "pageshow", persisted: true }));
      mockWindow.YL_CONTENT = { site: { loyaltyPointsPerDollar: 1 } };

      // Checkout carries the code...
      sentBody = null;
      checkoutButton()._listeners = {};
      YLCart.open();
      checkoutButton()._fire("click");
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      eq(
        sentBody && sentBody.discount_code,
        "WELCOME10",
        "checkout POSTs the applied code as discount_code"
      );
      (windowListeners.pageshow || []).forEach((fn) => fn({ type: "pageshow", persisted: true }));

      // ...and a Worker refusal naming the code drops it, says why, and
      // reports the class.
      promoCalls.length = 0;
      global.fetch = () =>
        Promise.resolve({
          ok: false,
          status: 400,
          json: async () => ({
            error: "That code has expired or has already been used.",
            promo: { code: "WELCOME10", applied: false, reason: "expired" }
          })
        });
      checkoutButton()._listeners = {};
      YLCart.open();
      checkoutButton()._fire("click");
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      eq(
        mockLocalStorage.getItem("yl_applied_promo"),
        null,
        "a code the Worker refuses at checkout is dropped from storage"
      );
      foot = drawerFootHTML();
      assert(
        foot.includes("yl-cart-promo-msg") && foot.includes("expired"),
        "...and the reason is shown by the reopened code box"
      );
      assert(!foot.includes("yl-cart-promo-line"), "...with no discount line left behind");
      const failed = promoCalls.find((c) => c.name === "Checkout Failed");
      eq(
        failed && failed.opts.props,
        { reason: "promo-code" },
        "Checkout Failed reports the promo-code class"
      );
      const rejected = promoCalls.find((c) => c.name === "Promo Code Rejected");
      eq(
        rejected && rejected.opts.props,
        { reason: "expired" },
        "Promo Code Rejected reports the Worker's reason class, never the code"
      );

      // A Worker that could not ask Stripe (503) keeps the code.
      YLCart.applyPromoCode({ valid: true, code: "welcome10", kind: "percent", percentOff: 10 });
      global.fetch = () =>
        Promise.resolve({
          ok: false,
          status: 503,
          json: async () => ({
            error: "Codes can't be checked right now.",
            promo: { code: "WELCOME10", applied: false, reason: "unavailable" }
          })
        });
      checkoutButton()._listeners = {};
      YLCart.open();
      checkoutButton()._fire("click");
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      assert(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo")).code === "WELCOME10",
        "an unavailable lookup at checkout keeps the code for the retry"
      );

      // Applying through the box: the Worker's verdict decides.
      YLCart.clear();
      eq(mockLocalStorage.getItem("yl_applied_promo"), null, "clear() drops the applied code");
      storage.set(
        "yl-cart-v1",
        JSON.stringify({
          version: 1,
          items: [{ id: "physical-item", qty: 1, price: 20, name: "Physical Item" }]
        })
      );
      YLCart.init({ force: true });
      const previewBodies = [];
      global.fetch = (url, opts) => {
        previewBodies.push({ url, body: JSON.parse(opts.body) });
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ valid: false, reason: "unknown", error: "That code isn't valid." })
        });
      };
      YLCart.open();
      const promoToggle = drawerFoot().querySelector(".yl-cart-promo-toggle");
      promoToggle._listeners = {};
      YLCart.open();
      promoToggle._fire("click");
      const promoInput = drawerFoot().querySelector(".yl-cart-promo-input");
      const promoBtn = drawerFoot().querySelector(".yl-cart-promo-btn");
      promoInput.value = "nope";
      promoBtn._listeners = {};
      YLCart.open();
      promoBtn._fire("click");
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      eq(previewBodies.length, 1, "Apply asks /api/promo-preview once");
      eq(previewBodies[0].url, "/api/promo-preview", "...at the preview route");
      eq(previewBodies[0].body.code, "NOPE", "...with the normalized code");
      eq(
        previewBodies[0].body.items,
        [{ id: "physical-item", qty: 1 }],
        "...and the cart's lines, in checkout's own shape"
      );
      foot = drawerFootHTML();
      assert(
        foot.includes("yl-cart-promo-msg") && foot.includes("valid."),
        "an unknown code shows the curated sentence"
      );
      eq(mockLocalStorage.getItem("yl_applied_promo"), null, "...and stores nothing");

      global.fetch = () =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            valid: true,
            code: "FIVEOFF",
            kind: "amount",
            percentOff: null,
            amountOffCents: 500,
            minimumAmountCents: 0,
            restrictions: { firstTimeOnly: false },
            estimatedDiscountCents: 500,
            subtotalCents: 2000
          })
        });
      promoInput.value = "fiveoff";
      promoBtn._listeners = {};
      YLCart.open();
      promoBtn._fire("click");
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo")).code,
        "FIVEOFF",
        "a valid verdict applies the code"
      );
      foot = drawerFootHTML();
      assert(
        foot.includes("Promo code (FIVEOFF)") && foot.includes("-$5"),
        "...with its discount line"
      );

      // A throttled check is not a verdict: the shopper is told to wait.
      global.fetch = () =>
        Promise.resolve({
          ok: false,
          status: 429,
          json: async () => ({ valid: false, reason: "rate_limited" })
        });
      YLCart.clear();
      storage.set(
        "yl-cart-v1",
        JSON.stringify({
          version: 1,
          items: [{ id: "physical-item", qty: 1, price: 20, name: "Physical Item" }]
        })
      );
      YLCart.init({ force: true });
      YLCart.open();
      drawerFoot().querySelector(".yl-cart-promo-toggle")._listeners = {};
      YLCart.open();
      drawerFoot().querySelector(".yl-cart-promo-toggle")._fire("click");
      drawerFoot().querySelector(".yl-cart-promo-input").value = "welcome10";
      drawerFoot().querySelector(".yl-cart-promo-btn")._listeners = {};
      YLCart.open();
      drawerFoot().querySelector(".yl-cart-promo-btn")._fire("click");
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      foot = drawerFootHTML();
      assert(
        foot.includes("Too many attempts"),
        "a 429 says 'too many attempts', never 'not valid'"
      );

      // Re-validation after the cart changes, debounced, withdrawing a code
      // that no longer works.
      YLCart.applyPromoCode({ valid: true, code: "welcome10", kind: "percent", percentOff: 10 });
      const revalidations = [];
      global.fetch = (url, opts) => {
        revalidations.push(JSON.parse(opts.body));
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            valid: false,
            reason: "expired",
            error: "That code has expired or has already been used."
          })
        });
      };
      YLCart.addCustomBox({ productIds: ["p1", "p2", "p3"], price: 30 });
      YLCart.addCustomBox({ productIds: ["p1", "p2", "p4"], price: 30 });
      eq(revalidations.length, 0, "a cart change does not re-check the code immediately");
      await new Promise((r) => setTimeout(r, 1100));
      eq(revalidations.length, 1, "...one re-check follows once the cart has stopped changing");
      eq(revalidations[0].code, "WELCOME10", "...for the applied code");
      eq(revalidations[0].items.length, 3, "...against the cart as it is now");
      eq(
        mockLocalStorage.getItem("yl_applied_promo"),
        null,
        "a code the re-check refuses is withdrawn"
      );
      foot = drawerFootHTML();
      assert(
        foot.includes("yl-cart-promo-msg") && foot.includes("expired"),
        "...with the reason shown by the reopened box"
      );

      // A re-check that cannot answer (offline) keeps the code and the local estimate.
      YLCart.applyPromoCode({ valid: true, code: "welcome10", kind: "percent", percentOff: 10 });
      global.fetch = () => Promise.reject(new TypeError("Failed to fetch"));
      YLCart.addCustomBox({ productIds: ["p1", "p2", "p5"], price: 30 });
      await new Promise((r) => setTimeout(r, 1100));
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo")).code,
        "WELCOME10",
        "an unanswered re-check keeps the code"
      );
      foot = drawerFootHTML();
      assert(
        foot.includes("Promo code (WELCOME10)") && foot.includes("-$11"),
        "...and the discount is re-estimated locally (10% of $110)"
      );

      // ---- Auto-apply promo links (?promo= / ?code=), URL scrubbing, and staging ----
      const sessionMap = new Map();
      const mockSessionStorage = {
        getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
        setItem: (k, v) => sessionMap.set(k, String(v)),
        removeItem: (k) => sessionMap.delete(k),
        clear: () => sessionMap.clear()
      };
      const origSessionStorage = global.sessionStorage;
      const origLocation = mockWindow.location;
      const origHistory = mockWindow.history;
      const origCatalog = mockWindow.YL_PRODUCTS;
      global.sessionStorage = mockSessionStorage;
      const replacedUrls = [];
      mockWindow.history = {
        replaceState: (_s, _t, url) => {
          replacedUrls.push(url);
          const qIdx = String(url).indexOf("?");
          mockWindow.location.search = qIdx === -1 ? "" : String(url).slice(qIdx);
        }
      };

      const flush = async () => {
        await new Promise((r) => setTimeout(r, 0));
        await new Promise((r) => setTimeout(r, 0));
      };

      // 1) Empty cart + ?promo=WELCOME10 -> scrubbed, staged in sessionStorage, no preview request
      YLCart.clear();
      sessionMap.clear();
      replacedUrls.length = 0;
      const linkPreviewCalls = [];
      global.fetch = (url, opts) => {
        linkPreviewCalls.push({ url, body: JSON.parse(opts.body) });
        const code = JSON.parse(opts.body).code;
        if (code === "BADCODE") {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              valid: false,
              reason: "expired",
              error: "That code has expired or has already been used."
            })
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            valid: true,
            code,
            kind: "percent",
            percentOff: 10,
            estimatedDiscountCents: 200
          })
        });
      };
      mockWindow.location = {
        pathname: "/shop.html",
        search: "?promo=welcome10&sort=price",
        hash: "#grid"
      };
      YLCart.init({ force: true });
      await flush();
      eq(
        replacedUrls[0],
        "/shop.html?sort=price#grid",
        "?promo= is scrubbed from the URL while preserving other params and hash"
      );
      eq(
        sessionMap.get("yl_pending_welcome_promo"),
        "WELCOME10",
        "empty cart stages normalized ?promo= code in sessionStorage"
      );
      eq(linkPreviewCalls.length, 0, "empty cart does not call /api/promo-preview");

      // First addItem() consumes staged code and auto-applies it
      YLCart.addItem({ id: "physical-item", name: "Physical Item", price: 20, qty: 1 });
      await flush();
      eq(linkPreviewCalls.length, 1, "first addItem() validates the staged code");
      eq(linkPreviewCalls[0].body.code, "WELCOME10", "...sending the normalized staged code");
      eq(sessionMap.get("yl_pending_welcome_promo"), undefined, "...and clears the staged key");
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo")).code,
        "WELCOME10",
        "...and applies the promo code"
      );
      foot = drawerFootHTML();
      assert(
        foot.includes("Promo code WELCOME10 applied"),
        "auto-applied promo shows confirmation notice banner"
      );

      // 2) Non-empty cart + ?code=FIVEOFF -> scrubbed and applied immediately
      replacedUrls.length = 0;
      linkPreviewCalls.length = 0;
      mockWindow.location = { pathname: "/shop.html", search: "?code=fiveoff", hash: "" };
      YLCart.init({ force: true });
      await flush();
      eq(replacedUrls[0], "/shop.html", "?code= alias is scrubbed from the URL");
      eq(linkPreviewCalls.length, 1, "non-empty cart validates ?code= immediately on init");
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo")).code,
        "FIVEOFF",
        "...and applies FIVEOFF immediately"
      );

      // 3) Malformed ?promo= preserves existing state.appliedPromo
      replacedUrls.length = 0;
      linkPreviewCalls.length = 0;
      mockWindow.location = { pathname: "/shop.html", search: "?promo=!!!", hash: "" };
      YLCart.init({ force: true });
      await flush();
      eq(replacedUrls[0], "/shop.html", "malformed ?promo= is still scrubbed from the URL");
      eq(linkPreviewCalls.length, 0, "malformed ?promo= makes no preview request");
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo")).code,
        "FIVEOFF",
        "malformed ?promo= preserves existing applied promo"
      );

      // 4) Staged invalid code -> rejected on addItems(), opens promo box, shows curated error, clears staged key
      YLCart.clear();
      sessionMap.clear();
      linkPreviewCalls.length = 0;
      mockWindow.location = { pathname: "/shop.html", search: "?promo=badcode", hash: "" };
      YLCart.init({ force: true });
      YLCart.addItems([{ id: "physical-item", name: "Physical Item", price: 20, qty: 1 }]);
      await flush();
      eq(sessionMap.get("yl_pending_welcome_promo"), undefined, "rejected staged code clears key");
      eq(mockLocalStorage.getItem("yl_applied_promo"), null, "rejected staged code is not applied");
      foot = drawerFootHTML();
      assert(
        foot.includes("yl-cart-promo-msg") && foot.includes("expired"),
        "rejected staged code opens promo section with curated promoCopy() error"
      );

      // 5) addCustomBox() consumes staged code
      YLCart.clear();
      sessionMap.clear();
      linkPreviewCalls.length = 0;
      sessionMap.set("yl_pending_welcome_promo", "BOX10");
      YLCart.addCustomBox({ productIds: ["p1", "p2", "p3"], price: 30 });
      await flush();
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo")).code,
        "BOX10",
        "addCustomBox() auto-applies staged promo code"
      );

      // 6) restoreCartFromUrl() consumes staged code
      YLCart.clear();
      sessionMap.clear();
      linkPreviewCalls.length = 0;
      mockWindow.YL_PRODUCTS = {
        products: [{ id: "sleep-salve", name: "Sleep Salve", price: 18, inStock: true }]
      };
      sessionMap.set("yl_pending_welcome_promo", "RESTORE10");
      mockWindow.location = { pathname: "/shop.html", search: "?cart=sleep-salve:1", hash: "" };
      YLCart.restoreCartFromUrl("?cart=sleep-salve:1");
      await flush();
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo")).code,
        "RESTORE10",
        "restoreCartFromUrl() auto-applies staged promo code"
      );

      // 7) Gift-card-only cart keeps staged code paused with promoGiftCardPurchaseNotice()
      YLCart.clear();
      sessionMap.clear();
      linkPreviewCalls.length = 0;
      mockWindow.location = { pathname: "/shop.html", search: "?promo=GCWAIT", hash: "" };
      YLCart.init({ force: true });
      YLCart.addItem({ id: "yallternative-gift-card", name: "Gift Card", price: 25, qty: 1 });
      await flush();
      eq(
        linkPreviewCalls.length,
        0,
        "gift-card-only cart pauses staged promo without preview call"
      );
      eq(
        sessionMap.get("yl_pending_welcome_promo"),
        "GCWAIT",
        "gift-card-only cart keeps staged code in sessionStorage"
      );
      foot = drawerFootHTML();
      assert(
        foot.includes("buy gift cards"),
        "gift-card-only cart displays promoGiftCardPurchaseNotice()"
      );

      // 8) Manual apply / remove clears staged code
      YLCart.clear();
      sessionMap.clear();
      sessionMap.set("yl_pending_welcome_promo", "STAGED1");
      YLCart.addItem({ id: "physical-item", name: "Physical Item", price: 20, qty: 1 });
      await flush();
      sessionMap.set("yl_pending_welcome_promo", "STAGED2");
      YLCart.applyPromoCode({ valid: true, code: "MANUAL10", kind: "percent", percentOff: 10 });
      eq(
        sessionMap.get("yl_pending_welcome_promo"),
        undefined,
        "applyPromoCode clears any staged code"
      );
      sessionMap.set("yl_pending_welcome_promo", "STAGED3");
      const rmPromoBtn = drawerFoot().querySelector(".yl-cart-promo-remove");
      rmPromoBtn._listeners = {};
      YLCart.open();
      rmPromoBtn._fire("click");
      eq(
        sessionMap.get("yl_pending_welcome_promo"),
        undefined,
        "removing a promo code clears any staged code"
      );

      // 9) site.enablePromoCodes === false ignores ?promo=
      YLCart.clear();
      sessionMap.clear();
      linkPreviewCalls.length = 0;
      mockWindow.YL_CONTENT = { site: { enablePromoCodes: false } };
      mockWindow.location = { pathname: "/shop.html", search: "?promo=DISABLED10", hash: "" };
      YLCart.init({ force: true });
      await flush();
      eq(
        sessionMap.get("yl_pending_welcome_promo"),
        undefined,
        "enablePromoCodes false does not stage ?promo="
      );
      eq(linkPreviewCalls.length, 0, "enablePromoCodes false makes no preview request");
      mockWindow.YL_CONTENT = { site: { loyaltyPointsPerDollar: 1 } };

      // 10) sessionStorage unavailable does not throw
      YLCart.clear();
      linkPreviewCalls.length = 0;
      global.sessionStorage = {
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {
          throw new Error("SecurityError");
        },
        removeItem: () => {
          throw new Error("SecurityError");
        }
      };
      mockWindow.location = { pathname: "/shop.html", search: "?promo=MEMONLY10", hash: "" };
      let storageThrew = false;
      try {
        YLCart.init({ force: true });
        YLCart.addItem({ id: "physical-item", name: "Physical Item", price: 20, qty: 1 });
        await flush();
      } catch {
        storageThrew = true;
      }
      eq(storageThrew, false, "unavailable sessionStorage never throws");
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo")).code,
        "MEMONLY10",
        "...and in-memory fallback still auto-applies on addItem()"
      );

      // 11) minimum_not_met preserves pendingPromo + minimumAmountCents, and crossing $20 auto-applies
      global.sessionStorage = mockSessionStorage;
      YLCart.clear();
      sessionMap.clear();
      linkPreviewCalls.length = 0;
      global.fetch = (url, opts) => {
        const body = JSON.parse(opts.body);
        linkPreviewCalls.push({ url, body });
        if (String(url).includes("/api/promo-preview")) {
          const total = (body.items || []).reduce((s, it) => s + (it.qty || 1) * 1400, 0);
          if (body.code === "BDAY5" && total < 2000) {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: async () => ({
                valid: false,
                reason: "minimum_not_met",
                minimumAmountCents: 2000,
                error: "This code needs a subtotal of at least $20."
              })
            });
          }
          if (body.code === "BDAY5") {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: async () => ({
                valid: true,
                code: "BDAY5",
                kind: "amount",
                amountOffCents: 500,
                minimumAmountCents: 2000,
                estimatedDiscountCents: 500
              })
            });
          }
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ url: "https://checkout.stripe.com/test" })
        });
      };
      mockWindow.location = { pathname: "/shop.html", search: "?promo=BDAY5", hash: "" };
      YLCart.init({ force: true });
      await flush();
      YLCart.addItem({ id: "salve-14", name: "Salve 14", price: 14, qty: 1 });
      await flush();
      eq(
        sessionMap.get("yl_pending_welcome_promo"),
        "BDAY5",
        "minimum_not_met keeps BDAY5 staged in sessionStorage"
      );
      eq(
        sessionMap.get("yl_pending_promo_min"),
        "2000",
        "minimum_not_met stores minimumAmountCents alongside staged code"
      );
      eq(
        mockLocalStorage.getItem("yl_applied_promo"),
        null,
        "under-$20 cart does not apply BDAY5 yet"
      );
      foot = drawerFootHTML();
      assert(
        foot.includes("BDAY5") && foot.includes("$6") && foot.includes("$20 minimum"),
        "drawer shows staged BDAY5 with remaining $6 shortfall and $20 minimum"
      );
      // Second $14 add pushes subtotal to $28 -> auto-applies BDAY5
      YLCart.addItem({ id: "salve-14b", name: "Salve 14B", price: 14, qty: 1 });
      await flush();
      eq(
        sessionMap.get("yl_pending_welcome_promo"),
        undefined,
        "crossing $20 clears staged BDAY5 after apply"
      );
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo")).code,
        "BDAY5",
        "crossing $20 auto-applies BDAY5"
      );

      // 12) Removing a gift card from a mixed cart auto-applies previously staged promo
      YLCart.clear();
      sessionMap.clear();
      linkPreviewCalls.length = 0;
      mockWindow.location = { pathname: "/shop.html", search: "?promo=BDAY5", hash: "" };
      YLCart.init({ force: true });
      await flush();
      YLCart.addItems([
        { id: "salve-14", name: "Salve 14", price: 14, qty: 2 },
        { id: "yallternative-gift-card", name: "Gift Card", price: 25, qty: 1 }
      ]);
      await flush();
      eq(
        sessionMap.get("yl_pending_welcome_promo"),
        "BDAY5",
        "mixed cart with gift card keeps BDAY5 staged"
      );
      eq(mockLocalStorage.getItem("yl_applied_promo"), null, "...and does not apply yet");
      const drawerEl12 = mockDocument.body.children.find((el) => el.id === "yl-cart-drawer");
      const itemsEl = drawerEl12 ? drawerEl12.querySelector("#yl-cart-items") : null;
      const gcKeyMatch = (itemsEl ? itemsEl.innerHTML : "").match(
        /data-cart-action="remove"[^>]*data-key="([^"]*yallternative-gift-card[^"]*)"/
      );
      assert(!!gcKeyMatch, "gift card remove button is rendered with data-key");
      const gcKey = gcKeyMatch[1];
      const fakeGcBtn = {
        getAttribute: (k) => (k === "data-cart-action" ? "remove" : k === "data-key" ? gcKey : null)
      };
      (drawerEl12._listeners.click || []).forEach((fn) =>
        fn({
          type: "click",
          target: {
            closest: (sel) => (sel === "[data-cart-action]" ? fakeGcBtn : null)
          },
          preventDefault() {},
          stopPropagation() {}
        })
      );
      await flush();
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo"))?.code,
        "BDAY5",
        "removing the gift card auto-applies staged BDAY5 on remaining eligible items"
      );

      // 13) buildBuyNowPayload never forwards discountCode on gift cards
      const gcPayload = YLCart.buildBuyNowPayload(
        { id: "yallternative-gift-card", name: "Gift Card", price: 25, qty: 1 },
        { discountCode: "BDAY5" }
      );
      eq(
        gcPayload.discountCode,
        undefined,
        "buildBuyNowPayload never attaches discountCode to gift cards"
      );

      // 14) PDP buyNow validates staged promo: under-min pauses with confirmation gate, eligible attaches discountCode
      YLCart.clear();
      sessionMap.clear();
      sessionMap.set("yl_pending_welcome_promo", "BDAY5");
      const checkoutBodies = [];
      let pdpPreviewCalls = 0;
      global.fetch = (url, opts) => {
        const body = JSON.parse(opts.body);
        if (String(url).includes("/api/promo-preview")) {
          pdpPreviewCalls++;
          const qty = (body.items && body.items[0] && body.items[0].qty) || 1;
          const is25 = body.items && body.items[0] && body.items[0].id === "item-25";
          if (body.code === "EXPIRED10") {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: async () => ({
                valid: false,
                reason: "expired",
                error: "That code has expired."
              })
            });
          }
          if (!is25 && qty < 2) {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: async () => ({
                valid: false,
                reason: "minimum_not_met",
                minimumAmountCents: 2000,
                error: "This code needs a subtotal of at least $20."
              })
            });
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              valid: true,
              code: body.code || "BDAY5",
              kind: "amount",
              amountOffCents: 500,
              minimumAmountCents: 2000,
              estimatedDiscountCents: 500
            })
          });
        }
        checkoutBodies.push(body);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ url: "https://checkout.stripe.com/ok" })
        });
      };
      // Under-minimum $14 item: pauses checkout, restores button, renders inline notice with confirm + add-to-cart controls
      const findByClass = (node, cls) => {
        if (!node) return null;
        if (node.className && node.className.split(" ").includes(cls)) return node;
        for (const ch of node.children || []) {
          const hit = findByClass(ch, cls);
          if (hit) return hit;
        }
        return null;
      };
      const pdpParent = createEl("div");
      const origAppend = pdpParent.appendChild;
      pdpParent.appendChild = (ch) => {
        ch.parentNode = pdpParent;
        return origAppend(ch);
      };
      pdpParent.removeChild = (ch) => {
        const idx = pdpParent.children.indexOf(ch);
        if (idx >= 0) pdpParent.children.splice(idx, 1);
        ch.parentNode = null;
        return ch;
      };
      pdpParent.querySelector = (sel) => findByClass(pdpParent, sel.replace(/^\./, ""));
      const pdpBtn14 = createEl("button");
      pdpBtn14.textContent = "Buy Now";
      pdpBtn14.parentNode = pdpParent;
      pdpBtn14.dataset = { itemId: "item-14", itemName: "Salve 14", itemQuantity: "1" };
      pdpParent.appendChild(pdpBtn14);
      await YLCart.buyNow(pdpBtn14, pdpBtn14);
      eq(checkoutBodies.length, 0, "under-minimum PDP Buy Now pauses before posting checkout");
      eq(pdpBtn14.disabled, false, "...restores Buy Now button enabled");
      eq(pdpBtn14.textContent, "Buy Now", "...restores Buy Now button label");
      const note14 = findByClass(pdpParent, "yl-buy-now-promo-note");
      assert(
        findByClass(note14, "yl-buy-now-promo-msg")?.textContent.includes("$20"),
        "...renders an inline status note explaining the $20 minimum"
      );
      const confirm14 = findByClass(note14, "yl-buy-now-promo-confirm");
      const add14 = findByClass(note14, "yl-buy-now-promo-add");
      assert(!!confirm14, "...includes a Continue at full price action");
      assert(!!add14, "...includes an Add to cart recovery action");
      eq(
        sessionMap.get("yl_pending_welcome_promo"),
        "BDAY5",
        "...while keeping BDAY5 staged in sessionStorage"
      );
      // Clicking "Continue at full price" submits checkout with discountCode omitted
      confirm14._fire("click");
      await flush();
      eq(checkoutBodies.length, 1, "confirming full price posts to /api/checkout");
      eq(
        checkoutBodies[0].discountCode,
        undefined,
        "...omitting discountCode so /api/checkout never returns HTTP 400"
      );

      // Eligible $25 item: simulate return from hosted checkout (pageshow) then verify discountCode
      (windowListeners.pageshow || []).forEach((fn) => fn({ type: "pageshow", persisted: true }));
      checkoutBodies.length = 0;
      const pdpBtn25 = createEl("button");
      pdpBtn25.dataset = { itemId: "item-25", itemName: "Salve 25", itemQuantity: "1" };
      await YLCart.buyNow(pdpBtn25, pdpBtn25);
      eq(checkoutBodies.length, 1, "eligible PDP Buy Now posts to /api/checkout");
      eq(
        checkoutBodies[0].discountCode,
        "BDAY5",
        "...and attaches the validated staged discountCode"
      );
      (windowListeners.pageshow || []).forEach((fn) => fn({ type: "pageshow", persisted: true }));

      // 15) Applied cart promo with higher minimum ($40) fails locally with 0 /api/promo-preview calls, pauses Buy Now, preserves cart promo
      mockWindow.YL_PRODUCTS = {
        products: [
          { id: "item-14", name: "Salve 14", price: 14 },
          { id: "item-25", name: "Salve 25", price: 25 }
        ]
      };
      YLCart.clear();
      sessionMap.clear();
      YLCart.addItem({ id: "item-25", name: "Salve 25", price: 25, qty: 2 });
      YLCart.applyPromoCode({
        valid: true,
        code: "SAVE40",
        kind: "percent",
        percentOff: 20,
        minimumAmountCents: 4000,
        estimatedDiscountCents: 1000
      });
      await flush();
      checkoutBodies.length = 0;
      pdpPreviewCalls = 0;
      await YLCart.buyNow(pdpBtn14, pdpBtn14);
      eq(
        pdpPreviewCalls,
        0,
        "applied promo under local minimumAmountCents consumes 0 /api/promo-preview calls"
      );
      eq(checkoutBodies.length, 0, "applied promo under minimum pauses Buy Now before checkout");
      const noteApplied = findByClass(pdpParent, "yl-buy-now-promo-note");
      assert(
        findByClass(noteApplied, "yl-buy-now-promo-msg")?.textContent.includes("$40"),
        "...shows inline $40 minimum notice"
      );
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo"))?.code,
        "SAVE40",
        "...preserves applied cart promo in cart state"
      );
      // Confirm full price -> posts without discountCode and keeps cart promo intact
      findByClass(noteApplied, "yl-buy-now-promo-confirm")._fire("click");
      await flush();
      eq(checkoutBodies.length, 1, "confirmed full-price Buy Now posts to /api/checkout");
      eq(checkoutBodies[0].discountCode, undefined, "...with discountCode omitted");
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo"))?.code,
        "SAVE40",
        "...and cart promo SAVE40 remains applied in the drawer"
      );
      (windowListeners.pageshow || []).forEach((fn) => fn({ type: "pageshow", persisted: true }));

      // Add-to-cart recovery action adds item to cart and preserves applied promo
      await YLCart.buyNow(pdpBtn14, pdpBtn14);
      const addRecBtn = findByClass(
        findByClass(pdpParent, "yl-buy-now-promo-note"),
        "yl-buy-now-promo-add"
      );
      assert(!!addRecBtn, "recovery notice exposes Add to cart button");
      addRecBtn._fire("click");
      await flush();
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_promo"))?.code,
        "SAVE40",
        "Add to cart recovery keeps SAVE40 applied"
      );

      // 16) Expired staged promo pauses Buy Now, clears staged code, and requires confirmation
      YLCart.clear();
      sessionMap.clear();
      sessionMap.set("yl_pending_welcome_promo", "EXPIRED10");
      checkoutBodies.length = 0;
      pdpPreviewCalls = 0;
      await YLCart.buyNow(pdpBtn14, pdpBtn14);
      eq(checkoutBodies.length, 0, "expired staged promo pauses Buy Now instead of redirecting");
      eq(sessionMap.get("yl_pending_welcome_promo"), undefined, "...clears expired staged promo");
      assert(
        !!findByClass(findByClass(pdpParent, "yl-buy-now-promo-note"), "yl-buy-now-promo-confirm"),
        "...shows confirmation control for expired staged promo"
      );

      // 17) Single-item preview results are cached per item, qty, and code
      YLCart.clear();
      sessionMap.clear();
      YLCart.addItem({ id: "item-25", name: "Salve 25", price: 25, qty: 2 });
      YLCart.applyPromoCode({
        valid: true,
        code: "NOMIN10",
        kind: "percent",
        percentOff: 10,
        minimumAmountCents: 0,
        estimatedDiscountCents: 500
      });
      await flush();
      pdpPreviewCalls = 0;
      checkoutBodies.length = 0;
      await YLCart.buyNow(pdpBtn25, pdpBtn25);
      (windowListeners.pageshow || []).forEach((fn) => fn({ type: "pageshow", persisted: true }));
      await YLCart.buyNow(pdpBtn25, pdpBtn25);
      eq(
        pdpPreviewCalls,
        1,
        "repeated Buy Now for same item/qty/code reuses cached preview result"
      );
      (windowListeners.pageshow || []).forEach((fn) => fn({ type: "pageshow", persisted: true }));

      // Clean up staged promo in memory and storage so later suites start clean
      const banner14 = mockDocument.body.children.find((el) => el.id === "yl-promo-banner");
      const bannerRm14 = banner14 ? banner14.querySelector(".yl-promo-banner-remove") : null;
      if (bannerRm14) bannerRm14._fire("click");
      sessionMap.clear();

      // 15) Promo banner height var (--promo-banner-h), focus recovery, and dismiss announcement
      {
        const promoBannerMod = require("../assets/js/promo-banner.js");
        const origStyle = mockDocument.documentElement.style;
        const origGetById = mockDocument.getElementById;
        const origDocQs = mockDocument.querySelector;
        const origActive = mockDocument.activeElement;
        const origBodyAppend = mockDocument.body.appendChild;
        const cssVars = new Map();
        mockDocument.documentElement.style = {
          setProperty: (k, v) => cssVars.set(k, String(v)),
          removeProperty: (k) => cssVars.delete(k)
        };
        const mountedNodes = [];
        const mainLandmark = createEl("main");
        mainLandmark.focus = () => {
          mockDocument.activeElement = mainLandmark;
        };
        const makeTrackable = (node) => {
          const origAppend = node.appendChild;
          node.appendChild = (ch) => {
            ch.parentNode = node;
            return origAppend(ch);
          };
          node.removeChild = (ch) => {
            const idx = node.children.indexOf(ch);
            if (idx !== -1) node.children.splice(idx, 1);
            ch.parentNode = null;
          };
          node.contains = (target) => {
            if (!target) return false;
            if (target === node) return true;
            return node.children.some((c) => c === target || (c.contains && c.contains(target)));
          };
          return node;
        };
        makeTrackable(mainLandmark);
        const origCreate = mockDocument.createElement;
        mockDocument.createElement = (tag) => {
          const el = makeTrackable(origCreate(tag));
          if (tag === "div") el.offsetHeight = 64;
          el.focus = () => {
            mockDocument.activeElement = el;
          };
          return el;
        };
        mockDocument.querySelector = (sel) => (sel === "main" ? mainLandmark : null);
        mockDocument.getElementById = (id) =>
          mountedNodes.find((n) => n.id === id) ||
          mainLandmark.children.find((n) => n.id === id) ||
          null;
        mockDocument.body.appendChild = (ch) => {
          ch.parentNode = mockDocument.body;
          mountedNodes.push(ch);
          return origBodyAppend(ch);
        };

        const announcements = [];
        let removePromoCalls = 0;
        const makeCtx = () => ({
          state: { items: [], appliedPromo: null },
          siteConf: () => ({ enablePromoCodes: true }),
          subtotal: () => 0,
          pendingPromo: () => "BDAY5",
          promoGiftCardPurchaseNotice: () => "",
          promoDiscountFor: () => 0,
          tr: (_k, _v, fb) => fb,
          announce: (msg) => announcements.push(msg),
          removePromo: (focusToggle) => {
            removePromoCalls++;
            eq(focusToggle, false, "banner remove calls removePromo(false)");
            promoBannerMod.sync(null);
          }
        });

        promoBannerMod.clearDismissed();
        promoBannerMod.sync(makeCtx());
        const bannerEl = mockDocument.getElementById("yl-promo-banner");
        assert(!!bannerEl, "promo-banner.sync mounts #yl-promo-banner");
        eq(
          cssVars.get("--promo-banner-h"),
          "64px",
          "sync sets --promo-banner-h on documentElement"
        );

        const dismissBtn = findByClass(bannerEl, "yl-promo-banner-dismiss");
        assert(!!dismissBtn, "banner renders .yl-promo-banner-dismiss");
        mockDocument.activeElement = dismissBtn;
        dismissBtn._fire("click");
        eq(
          mockDocument.getElementById("yl-promo-banner"),
          null,
          "clicking dismiss removes #yl-promo-banner"
        );
        eq(
          cssVars.has("--promo-banner-h"),
          false,
          "clicking dismiss clears --promo-banner-h from documentElement"
        );
        assert(
          mockDocument.activeElement && mockDocument.activeElement !== mockDocument.body,
          "clicking dismiss while focused inside banner moves focus off document.body"
        );
        eq(
          announcements[announcements.length - 1],
          "Promo banner dismissed",
          "clicking dismiss announces Promo banner dismissed"
        );

        // Re-mount and test remove button focus recovery + --promo-banner-h cleanup
        promoBannerMod.clearDismissed();
        promoBannerMod.sync(makeCtx());
        const bannerEl2 = mockDocument.getElementById("yl-promo-banner");
        eq(cssVars.get("--promo-banner-h"), "64px", "re-sync sets --promo-banner-h");
        const removeBtn = findByClass(bannerEl2, "yl-promo-banner-remove");
        assert(!!removeBtn, "banner renders .yl-promo-banner-remove");
        mockDocument.activeElement = removeBtn;
        removeBtn._fire("click");
        eq(removePromoCalls, 1, "clicking remove invokes ctx.removePromo(false)");
        eq(
          cssVars.has("--promo-banner-h"),
          false,
          "clicking remove clears --promo-banner-h from documentElement"
        );
        assert(
          mockDocument.activeElement && mockDocument.activeElement !== mockDocument.body,
          "clicking remove while focused inside banner moves focus off document.body"
        );

        // Restore mockDocument overrides
        mockDocument.documentElement.style = origStyle;
        mockDocument.getElementById = origGetById;
        mockDocument.querySelector = origDocQs;
        mockDocument.createElement = origCreate;
        mockDocument.activeElement = origActive;
        mockDocument.body.appendChild = origBodyAppend;
        promoBannerMod.clearDismissed();
      }

      // Restore mocks
      global.sessionStorage = origSessionStorage;
      mockWindow.location = origLocation;
      mockWindow.history = origHistory;
      mockWindow.YL_PRODUCTS = origCatalog;

      delete mockWindow.plausible;
      mockWindow.YL_CONTENT = savedContent;
      global.fetch = undefined;
    }

    /* ---- Drawer focus management + background inert ----------------------
       The drawer declares role="dialog" aria-modal="true", which is a promise
       that the page behind it is unavailable. Until 2026-09-16 it was not
       kept: openDrawer()'s focus() landed on a node that was still inside a
       visibility:hidden subtree for one frame and did nothing, nothing was
       ever made inert, and a forward Tab from the cart button walked ~200
       background controls before reaching a drawer that sits at the end of
       <body> -- Checkout was unreachable going forwards. These assert the
       three halves of the fix: focus goes in, the background goes inert, and
       both are undone on close. */
    {
      // Earlier suites leave the drawer open; start from a known state.
      YLCart.close();

      const drawerEl = mockDocument.body.children.find((el) => el.id === "yl-cart-drawer");
      assert(!!drawerEl, "the cart drawer is in the document");
      const closeBtn = drawerEl.querySelector(".yl-cart-close");

      /* This Node DOM has no page chrome of its own, so without a landmark to
         mark there would be nothing for setBackgroundInert to do and every
         assertion below would pass over an empty list (AGENTS.md: "an absent
         subject is a failure, not an exemption"). */
      const landmark = createEl("main");
      mockDocument.body.appendChild(landmark);
      // Something inert for its own reasons must still be inert afterwards.
      const alreadyInert = createEl("div");
      alreadyInert.setAttribute("inert", "");
      mockDocument.body.appendChild(alreadyInert);

      // Give the mock DOM just enough of a focus model to observe.
      const focusable = (el) => {
        el.focus = () => {
          mockDocument.activeElement = el;
        };
        return el;
      };
      focusable(closeBtn);
      const opener = focusable(createEl("button"));
      mockDocument.activeElement = opener;

      YLCart.open();
      assert(
        mockDocument.activeElement === closeBtn,
        "opening the drawer moves focus to its close button"
      );
      assert(landmark.hasAttribute("inert"), "...and the page behind it goes inert");
      eq(
        landmark.getAttribute("data-yl-cart-inert"),
        "1",
        "...marked, so only what the cart made inert is released again"
      );
      assert(!drawerEl.hasAttribute("inert"), "...and never the drawer itself");

      YLCart.close();
      assert(!landmark.hasAttribute("inert"), "closing the drawer releases the background");
      assert(!landmark.hasAttribute("data-yl-cart-inert"), "...and clears the marker with it");
      assert(
        alreadyInert.hasAttribute("inert"),
        "...leaving alone anything that was inert for its own reasons"
      );
      assert(
        mockDocument.activeElement === opener,
        "closing returns focus to whatever opened the drawer"
      );

      /* Add to Cart auto-opens the drawer. The audit measured
         document.activeElement becoming <body> on this path; it has to route
         through the same focus handling as the cart button. */
      const addBtn = focusable(createEl("button"));
      mockDocument.activeElement = addBtn;
      YLCart.addItem({ id: "focus-probe", name: "Focus Probe", price: 5 });
      assert(
        mockDocument.activeElement === closeBtn,
        "an add that auto-opens the drawer puts focus inside it, not on <body>"
      );
      YLCart.close();
      assert(
        mockDocument.activeElement === addBtn,
        "...and closing hands focus back to the Add to Cart button"
      );

      /* The browser can close the drawer on its own: showModal() on the
         Cmd+K search dialog hides every open auto popover and then focuses
         inside the dialog IN THE SAME CALL. The dialog is a <body> child the
         cart made inert, so the release has to happen on the synchronous
         `beforetoggle`, not wait for the queued `toggle`. */
      const fireOn = (el, type, newState) =>
        (el._listeners[type] || []).slice().forEach((fn) => fn({ type, newState }));
      mockDocument.activeElement = opener;
      YLCart.open();
      assert(landmark.hasAttribute("inert"), "(re)opened: the page behind is inert again");
      fireOn(drawerEl, "beforetoggle", "closed");
      assert(
        !landmark.hasAttribute("inert"),
        "a browser-initiated close releases the background on beforetoggle, before toggle"
      );
      assert(
        mockDocument.activeElement === opener,
        "...and hands focus back to the opener there too"
      );
      mockDocument.activeElement = closeBtn; // stand-in for focus the dialog took
      fireOn(drawerEl, "toggle", "closed");
      assert(
        !landmark.hasAttribute("inert") && mockDocument.activeElement === closeBtn,
        "the later toggle event is a no-op: nothing re-inerted, focus not moved again"
      );
      fireOn(drawerEl, "beforetoggle", "open");
      assert(
        !landmark.hasAttribute("inert"),
        "beforetoggle for an OPEN does nothing (openDrawer and toggle own that)"
      );
      mockDocument.activeElement = opener;
      YLCart.open();
      assert(
        landmark.hasAttribute("inert") && mockDocument.activeElement === closeBtn,
        "the drawer still opens as a modal after a browser-initiated close"
      );
      YLCart.close();
      assert(!landmark.hasAttribute("inert"), "...and closes cleanly again");

      /* ---- Shared modal-to-cart handoff contract --------------------------- */
      {
        const origQuerySelector = mockDocument.querySelector;
        let activeDialog = null;
        mockDocument.querySelector = (sel) => {
          if (sel === "dialog[open]") {
            return activeDialog && (activeDialog.open || activeDialog.hasAttribute("open"))
              ? activeDialog
              : null;
          }
          return origQuerySelector ? origQuerySelector.call(mockDocument, sel) : null;
        };

        // 1. Blocking modal without opt-out closes synchronously and hands off opener
        const trigger = focusable(createEl("button"));
        const modal = createEl("dialog");
        modal.open = true;
        modal.setAttribute("open", "");
        modal._ylOpener = trigger;
        const innerBtn = focusable(createEl("button"));
        modal.appendChild(innerBtn);
        modal.close = () => {
          modal.open = false;
          modal.removeAttribute("open");
        };
        activeDialog = modal;
        mockDocument.activeElement = innerBtn;

        const openedFromModal = YLCart.open();
        eq(openedFromModal, true, "openDrawer returns true after closing a blocking modal dialog");
        assert(
          !modal.open && !modal.hasAttribute("open"),
          "...blocking dialog closed synchronously"
        );
        assert(modal._ylCartHandoff === true, "...marks dialog with _ylCartHandoff flag");
        assert(
          mockDocument.activeElement === closeBtn,
          "...moves focus into the cart drawer close button"
        );
        assert(landmark.hasAttribute("inert"), "...marks background inert");
        YLCart.close();
        assert(
          mockDocument.activeElement === trigger,
          "...closing the drawer restores focus to the dismissed modal's page trigger"
        );
        assert(!landmark.hasAttribute("inert"), "...and clears inert on close");

        // 2. Opt-out modal (data-yl-keep-open-on-cart) stays open and suppresses drawer
        const searchModal = createEl("dialog");
        searchModal.open = true;
        searchModal.setAttribute("open", "");
        searchModal.setAttribute("data-yl-keep-open-on-cart", "1");
        const searchBtn = focusable(createEl("button"));
        searchBtn.textContent = "+ Add";
        searchBtn.closest = (sel) => (sel === "[data-yl-keep-open-on-cart]" ? searchModal : null);
        searchModal.appendChild(searchBtn);
        activeDialog = searchModal;
        mockDocument.activeElement = searchBtn;

        const suppressedOptOut = YLCart.open();
        eq(
          suppressedOptOut,
          false,
          "openDrawer returns false when dialog opts out via data-yl-keep-open-on-cart"
        );
        assert(searchModal.open, "...opt-out dialog remains open");
        YLCart.addItem({ id: "search-probe", name: "Search Probe", price: 9 });
        eq(
          searchBtn.textContent,
          "+ Add",
          "...does not clobber button text inside an opt-out dialog managing its own inline state"
        );

        // 3. Unclosable modal without opt-out suppresses drawer and triggers fallback confirmation
        const stuckModal = createEl("dialog");
        stuckModal.open = true;
        stuckModal.setAttribute("open", "");
        stuckModal.close = () => {
          /* intentionally refuses to close */
        };
        const fallbackBtn = focusable(createEl("button"));
        fallbackBtn.textContent = "Add to Cart";
        fallbackBtn.closest = () => null;
        stuckModal.appendChild(fallbackBtn);
        activeDialog = stuckModal;
        mockDocument.activeElement = fallbackBtn;

        YLCart.addItem({ id: "fallback-probe", name: "Fallback Probe", price: 11 });
        eq(
          fallbackBtn.textContent,
          "✓ Added",
          "suppressed add without opt-out shows brief fallback confirmation on trigger button"
        );
        assert(
          fallbackBtn.classList.contains("is-added"),
          "...and applies is-added class to the trigger button"
        );

        activeDialog = null;
        mockDocument.querySelector = origQuerySelector;
      }

      const kids = mockDocument.body.children;
      [landmark, alreadyInert].forEach((el) => kids.splice(kids.indexOf(el), 1));
      delete mockDocument.activeElement;
    }

    // Multi-gift-card cap (max 5), legacy single-object migration, and targeted 409 removal
    {
      storage.clear();
      storage.set(
        "yl-cart-v1",
        JSON.stringify({
          version: 1,
          items: [{ id: "physical-item", qty: 2, price: 20, name: "Physical Item" }]
        })
      );
      // Legacy single-object format auto-migrates to array on init
      mockLocalStorage.setItem(
        "yl_applied_gift_card",
        JSON.stringify({ code: "YALL-LEGC-0001-AAAA", balance: 10, valid: true })
      );
      YLCart.init({ force: true });
      eq(
        YLCart.applyGiftCard({ code: "YALL-CARD-0002-BBBB", balance: 10, valid: true }),
        true,
        "multi-card: 2nd card stacks onto migrated legacy card"
      );
      eq(
        YLCart.applyGiftCard({ code: "YALL-CARD-0003-CCCC", balance: 5, valid: true }),
        true,
        "multi-card: 3rd card accepted"
      );
      eq(
        YLCart.applyGiftCard({ code: "YALL-CARD-0004-DDDD", balance: 5, valid: true }),
        true,
        "multi-card: 4th card accepted"
      );
      eq(
        YLCart.applyGiftCard({ code: "YALL-CARD-0005-EEEE", balance: 5, valid: true }),
        true,
        "multi-card: 5th card accepted"
      );
      eq(
        YLCart.applyGiftCard({ code: "YALL-CARD-0006-FFFF", balance: 5, valid: true }),
        false,
        "multi-card: 6th card refused at MAX_GIFT_CARDS=5"
      );
      eq(
        JSON.parse(mockLocalStorage.getItem("yl_applied_gift_card")).length,
        5,
        "multi-card: exactly 5 cards stored in order"
      );

      // Targeted 409 naming only the 2nd card removes only that card and keeps the other 4
      global.fetch = async () => ({
        ok: false,
        status: 409,
        json: async () => ({
          error: "Gift card YALL-****-****-BBBB balance changed.",
          giftCardCode: "YALL-CARD-0002-BBBB"
        })
      });
      checkoutButton()._listeners = {};
      YLCart.open();
      checkoutButton()._fire("click");
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
      const remaining = JSON.parse(mockLocalStorage.getItem("yl_applied_gift_card"));
      eq(remaining.length, 4, "targeted 409: only the named card is removed");
      assert(
        !remaining.some((c) => c.code === "YALL-CARD-0002-BBBB"),
        "targeted 409: the named card is gone while the other 4 survive"
      );
    }

    /* ==========================================================
       Lock Checkout and Buy Now buttons until Stripe mounts or redirects
       ========================================================== */
    {
      const tick = () => new Promise((r) => setTimeout(r, 0));
      const savedContent = mockWindow.YL_CONTENT;
      const savedEmbedded = mockWindow.YL_EMBEDDED_CHECKOUT;
      const savedFetch = global.fetch;
      const savedLocation = mockWindow.location;
      const pageshow = windowListeners.pageshow || [];
      let lastLocation = null;

      try {
        storage.clear();
        storage.set(
          "yl-cart-v1",
          JSON.stringify({
            version: 1,
            items: [{ id: "physical-item", qty: 1, price: 20, name: "Physical Item" }]
          })
        );
        mockWindow.YL_CONTENT = {
          site: { loyaltyPointsPerDollar: 1, stripePublishableKey: "pk_test_lock_buttons" }
        };
        Object.defineProperty(mockWindow, "location", {
          configurable: true,
          get: () => lastLocation || savedLocation,
          set: (val) => {
            lastLocation = val;
          }
        });
        YLCart.init({ force: true });

        /* 1. checkout(): button stays locked while openEmbeddedCheckout() is pending,
              then unlocks after mount resolves. */
        let fetchCount = 0;
        let resolveMount = null;
        mockWindow.YL_EMBEDDED_CHECKOUT = {
          open: () =>
            new Promise((resolve) => {
              resolveMount = resolve;
            })
        };
        global.fetch = async () => {
          fetchCount++;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              clientSecret: "cs_test_lock_checkout",
              url: "https://checkout.stripe.com/pay/cs_test_lock_checkout"
            })
          };
        };

        checkoutButton()._listeners = {};
        YLCart.open();
        checkoutButton()._fire("click");
        await tick();
        await tick();
        eq(fetchCount, 1, "checkout() sends one POST /api/checkout request");
        assert(
          typeof resolveMount === "function",
          "openEmbeddedCheckout() started after 200 response"
        );
        eq(
          checkoutButton().disabled,
          true,
          "checkout() keeps Checkout button disabled while Stripe embedded checkout mounts"
        );
        eq(
          checkoutButton().textContent,
          "Starting checkout…",
          "checkout() keeps transitional label while Stripe embedded checkout mounts"
        );
        checkoutButton()._fire("click");
        const blockedBuyNow = await YLCart.buyNow({ id: "physical-item", qty: 1 });
        eq(blockedBuyNow, false, "buyNow() is blocked while drawer embedded checkout is mounting");
        eq(fetchCount, 1, "duplicate clicks during embedded mount do not trigger a second POST");

        resolveMount({ mode: "embedded" });
        await tick();
        await tick();
        eq(
          checkoutButton().disabled,
          false,
          "checkout() re-enables Checkout button after embedded mount resolves"
        );
        eq(
          checkoutButton().textContent,
          "Checkout",
          "checkout() restores Checkout label after embedded mount resolves"
        );

        /* 2. checkout(): mount rejection without fallback URL recovers cleanly. */
        mockWindow.YL_EMBEDDED_CHECKOUT = {
          open: () => Promise.reject(new Error("Stripe init failed"))
        };
        global.fetch = async () => {
          fetchCount++;
          return {
            ok: true,
            status: 200,
            json: async () => ({ clientSecret: "cs_test_reject_no_fallback" })
          };
        };
        checkoutButton()._listeners = {};
        YLCart.open();
        checkoutButton()._fire("click");
        await tick();
        await tick();
        eq(
          checkoutButton().disabled,
          false,
          "checkout() re-enables Checkout button if embedded mount rejects without fallback"
        );
        eq(
          checkoutButton().textContent,
          "Checkout",
          "checkout() restores Checkout label after mount rejection"
        );
        assert(errorText().length > 0, "checkout() displays an error after mount rejection");

        /* 3. checkout(): hosted fallback keeps button locked with Redirecting… and
              blocks duplicate clicks until pageshow restores it. */
        lastLocation = null;
        mockWindow.YL_EMBEDDED_CHECKOUT = {
          open: () => Promise.reject(new Error("Stripe mount failed"))
        };
        global.fetch = async () => {
          fetchCount++;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              clientSecret: "cs_test_hosted_fallback",
              url: "https://checkout.stripe.com/pay/hosted_fallback"
            })
          };
        };
        checkoutButton()._listeners = {};
        YLCart.open();
        checkoutButton()._fire("click");
        await tick();
        await tick();
        const countAfterFallback = fetchCount;
        eq(
          lastLocation,
          "https://checkout.stripe.com/pay/hosted_fallback",
          "checkout() hosted fallback redirects window.location"
        );
        eq(
          checkoutButton().disabled,
          true,
          "checkout() hosted fallback keeps Checkout button disabled"
        );
        eq(
          checkoutButton().textContent,
          "Redirecting…",
          "checkout() hosted fallback sets Redirecting… label"
        );
        checkoutButton()._fire("click");
        eq(
          fetchCount,
          countAfterFallback,
          "duplicate Checkout click during hosted redirect is blocked"
        );
        pageshow.forEach((fn) => fn({ type: "pageshow", persisted: true }));
        eq(
          checkoutButton().disabled,
          false,
          "pageshow restores Checkout button after hosted fallback"
        );
        eq(checkoutButton().textContent, "Checkout", "...and restores Checkout label");

        /* 4. buyNow(): stays locked during delayed embedded mount, then unlocks on mount. */
        const makeBuyNowBtn = () => {
          const parent = createEl("div");
          parent.querySelector = function (sel) {
            if (sel === ".yl-buy-now-error") {
              return (
                this.children.find(
                  (c) => c.className && c.className.includes("yl-buy-now-error")
                ) || null
              );
            }
            return null;
          };
          const btn = createEl("button");
          btn.textContent = "Buy Now";
          btn.disabled = false;
          btn.parentNode = parent;
          parent.appendChild(btn);
          return { btn, parent };
        };

        const { btn: bnEmbedBtn } = makeBuyNowBtn();
        let resolveBnMount = null;
        mockWindow.YL_EMBEDDED_CHECKOUT = {
          open: () =>
            new Promise((resolve) => {
              resolveBnMount = resolve;
            })
        };
        global.fetch = async () => {
          fetchCount++;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              clientSecret: "cs_test_bn_embed",
              url: "https://checkout.stripe.com/pay/bn_embed_fb"
            })
          };
        };
        const countBeforeBnEmbed = fetchCount;
        const bnEmbedPromise = YLCart.buyNow({ id: "physical-item", qty: 1 }, bnEmbedBtn);
        await tick();
        await tick();
        eq(fetchCount, countBeforeBnEmbed + 1, "buyNow() sends one POST /api/checkout request");
        assert(typeof resolveBnMount === "function", "buyNow() invoked openEmbeddedCheckout()");
        eq(
          bnEmbedBtn.disabled,
          true,
          "buyNow() keeps button disabled while embedded checkout is mounting"
        );
        eq(
          bnEmbedBtn.textContent,
          "Starting checkout…",
          "buyNow() keeps Starting checkout… label while embedded checkout is mounting"
        );
        eq(
          await YLCart.buyNow({ id: "physical-item", qty: 1 }, bnEmbedBtn),
          false,
          "duplicate buyNow() click during embedded mount is blocked"
        );
        eq(
          fetchCount,
          countBeforeBnEmbed + 1,
          "blocked duplicate buyNow() does not send a second POST"
        );

        resolveBnMount({ mode: "embedded" });
        const bnEmbedResult = await bnEmbedPromise;
        eq(bnEmbedResult.mode, "embedded", "buyNow() resolves with embedded result");
        eq(bnEmbedBtn.disabled, false, "buyNow() re-enables button after embedded checkout mounts");
        eq(bnEmbedBtn.textContent, "Buy Now", "buyNow() restores button label after mount");

        /* 5. buyNow(): mount rejection without fallback URL restores button and shows error. */
        const { btn: bnRejectBtn, parent: bnRejectParent } = makeBuyNowBtn();
        mockWindow.YL_EMBEDDED_CHECKOUT = {
          open: () => Promise.reject(new Error("Stripe init failed"))
        };
        global.fetch = async () => {
          fetchCount++;
          return {
            ok: true,
            status: 200,
            json: async () => ({ clientSecret: "cs_test_bn_reject" })
          };
        };
        const bnRejectResult = await YLCart.buyNow({ id: "physical-item", qty: 1 }, bnRejectBtn);
        eq(bnRejectResult, false, "buyNow() returns false when embedded mount rejects");
        eq(bnRejectBtn.disabled, false, "buyNow() re-enables button on mount rejection");
        eq(bnRejectBtn.textContent, "Buy Now", "buyNow() restores label on mount rejection");
        assert(
          bnRejectParent.querySelector(".yl-buy-now-error") &&
            bnRejectParent.querySelector(".yl-buy-now-error").textContent.length > 0,
          "buyNow() renders an error message on mount rejection"
        );

        /* 6. buyNow(): hosted fallback locks button with Redirecting… until pageshow. */
        const { btn: bnFbBtn } = makeBuyNowBtn();
        lastLocation = null;
        mockWindow.YL_EMBEDDED_CHECKOUT = {
          open: () => Promise.reject(new Error("Stripe mount failed"))
        };
        global.fetch = async () => {
          fetchCount++;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              clientSecret: "cs_test_bn_fb",
              url: "https://checkout.stripe.com/pay/bn_hosted_fallback"
            })
          };
        };
        const bnFbResult = await YLCart.buyNow({ id: "physical-item", qty: 1 }, bnFbBtn);
        const countAfterBnFb = fetchCount;
        eq(bnFbResult.mode, "hosted-fallback", "buyNow() resolves with hosted-fallback mode");
        eq(
          lastLocation,
          "https://checkout.stripe.com/pay/bn_hosted_fallback",
          "buyNow() hosted fallback redirects window.location"
        );
        eq(bnFbBtn.disabled, true, "buyNow() hosted fallback keeps button disabled");
        eq(bnFbBtn.textContent, "Redirecting…", "buyNow() hosted fallback sets Redirecting… label");
        eq(
          await YLCart.buyNow({ id: "physical-item", qty: 1 }, bnFbBtn),
          false,
          "duplicate buyNow() click during hosted fallback redirect is blocked"
        );
        eq(fetchCount, countAfterBnFb, "...and does not issue another POST");
        pageshow.forEach((fn) => fn({ type: "pageshow", persisted: false }));
        eq(bnFbBtn.disabled, true, "non-persisted pageshow leaves Buy Now redirect locked");
        pageshow.forEach((fn) => fn({ type: "pageshow", persisted: true }));
        eq(bnFbBtn.disabled, false, "persisted pageshow restores Buy Now button after fallback");
        eq(bnFbBtn.textContent, "Buy Now", "...and restores Buy Now label");

        /* 7. buyNow(): direct hosted redirect locks button with Redirecting… until pageshow. */
        const { btn: bnHostedBtn } = makeBuyNowBtn();
        lastLocation = null;
        mockWindow.YL_CONTENT = { site: { loyaltyPointsPerDollar: 1 } };
        global.fetch = async () => {
          fetchCount++;
          return {
            ok: true,
            status: 200,
            json: async () => ({ url: "https://checkout.stripe.com/pay/bn_direct_hosted" })
          };
        };
        const bnHostedResult = await YLCart.buyNow({ id: "physical-item", qty: 1 }, bnHostedBtn);
        const countAfterBnHosted = fetchCount;
        eq(bnHostedResult.mode, "hosted", "buyNow() direct hosted returns hosted mode");
        eq(
          lastLocation,
          "https://checkout.stripe.com/pay/bn_direct_hosted",
          "buyNow() direct hosted sets window.location"
        );
        eq(bnHostedBtn.disabled, true, "buyNow() direct hosted keeps button disabled");
        eq(
          bnHostedBtn.textContent,
          "Redirecting…",
          "buyNow() direct hosted sets Redirecting… label"
        );
        eq(
          await YLCart.buyNow({ id: "physical-item", qty: 1 }, bnHostedBtn),
          false,
          "duplicate buyNow() during direct hosted redirect is blocked"
        );
        checkoutButton()._listeners = {};
        YLCart.open();
        checkoutButton()._fire("click");
        eq(
          fetchCount,
          countAfterBnHosted,
          "drawer Checkout is also blocked during Buy Now redirect"
        );
        pageshow.forEach((fn) => fn({ type: "pageshow", persisted: true }));
        eq(
          bnHostedBtn.disabled,
          false,
          "persisted pageshow restores Buy Now button after direct hosted redirect"
        );
        eq(bnHostedBtn.textContent, "Buy Now", "...and restores Buy Now label");
        eq(checkoutButton().disabled, false, "...and restores drawer Checkout button");
      } finally {
        mockWindow.YL_CONTENT = savedContent;
        if (savedEmbedded === undefined) delete mockWindow.YL_EMBEDDED_CHECKOUT;
        else mockWindow.YL_EMBEDDED_CHECKOUT = savedEmbedded;
        global.fetch = savedFetch;
        Object.defineProperty(mockWindow, "location", {
          configurable: true,
          writable: true,
          value: savedLocation
        });
      }
    }

    /* Empty cart drawer with applied gift card: banner, Browse Bestsellers,
       working Remove button with focus restoration, and Undo coexistence. */
    {
      storage.clear();
      YLCart.init({ force: true });
      YLCart.clear();

      const drawerEl = mockDocument.body.children.find((c) => c.id === "yl-cart-drawer");
      const itemsEl = drawerEl.querySelector("#yl-cart-items");
      const gcRemoveSel = ".yl-cart-giftcard-remove:not(.yl-cart-promo-remove)";

      // Without a gift card, empty cart shows only the empty message and Keep browsing.
      let html = drawerItemsHTML();
      assert(
        !html.includes("yl-cart-giftcard-applied"),
        "empty cart without a gift card renders no gift card banner"
      );
      assert(
        !html.includes("/shop.html?sort=bestsellers"),
        "empty cart without a gift card omits the Browse Bestsellers link"
      );

      // Apply a gift card to an empty cart.
      eq(
        YLCart.applyGiftCard({ code: "YALL-GIFT-2026-8842", balance: 50, valid: true }),
        true,
        "applyGiftCard succeeds on an empty cart"
      );
      html = drawerItemsHTML();
      assert(
        html.includes("yl-cart-giftcard-applied") && html.includes("YALL-GIFT-2026-8842"),
        "empty cart renders the applied gift card banner and code"
      );
      assert(
        html.includes("$50 available") && html.includes("Credit applies automatically at checkout"),
        "empty cart gift card banner displays available balance and checkout note"
      );
      assert(
        html.includes("yl-cart-giftcard-remove") &&
          html.includes('href="/shop.html?sort=bestsellers"') &&
          html.includes("Browse Bestsellers") &&
          html.includes("Keep browsing"),
        "empty cart with gift card shows Remove button, Browse Bestsellers link, and Keep browsing CTA"
      );

      // Removing the gift card from an empty cart clears storage, removes banner, and focuses .yl-cart-empty-cta.
      let focusedEmptyCta = false;
      const emptyCtaEl = itemsEl.querySelector(".yl-cart-empty-cta");
      emptyCtaEl.focus = () => {
        focusedEmptyCta = true;
      };
      const emptyGcRemoveBtn = itemsEl.querySelector(gcRemoveSel);
      emptyGcRemoveBtn._listeners = {};
      YLCart.open();
      emptyGcRemoveBtn._fire("click");
      YLCart.close();
      eq(
        mockLocalStorage.getItem("yl_applied_gift_card"),
        null,
        "clicking Remove in empty cart clears the stored gift card"
      );
      html = drawerItemsHTML();
      assert(
        !html.includes("yl-cart-giftcard-applied") && !html.includes("Browse Bestsellers"),
        "clicking Remove in empty cart removes the banner and Browse Bestsellers link"
      );
      assert(
        focusedEmptyCta,
        "removing a gift card from an empty cart restores focus to .yl-cart-empty-cta"
      );

      // Removing the last item while a gift card is applied preserves both the Undo notice in footEl and the gift card banner in itemsEl.
      YLCart.applyGiftCard({ code: "YALL-KEEP-5000-0001", balance: 50, valid: true });
      YLCart.add({ id: "salve-test", name: "Test Salve", price: 20, qty: 1 });
      const removeTarget = {
        closest: (sel) =>
          sel === "[data-cart-action]"
            ? {
                getAttribute: (name) =>
                  name === "data-cart-action"
                    ? "remove"
                    : name === "data-key"
                      ? "salve-test|"
                      : null
              }
            : null
      };
      (drawerEl._listeners.click || []).forEach((fn) => fn({ target: removeTarget }));
      const itemsAfterLastRemove = drawerItemsHTML();
      const footAfterLastRemove = drawerFootHTML();
      assert(
        itemsAfterLastRemove.includes("yl-cart-giftcard-applied") &&
          itemsAfterLastRemove.includes("YALL-KEEP-5000-0001"),
        "removing the last item keeps the applied gift card banner in itemsEl"
      );
      assert(
        footAfterLastRemove.includes("yl-cart-undo-btn"),
        "removing the last item with an applied gift card still keeps the Undo notice in footEl"
      );
    }

    /* ==========================================================
       Spanish localization of checkout refusals, gift-card errors,
       unavailable removal notices, and Mix & Match nudges.
       ========================================================== */
    {
      const esLocale = JSON.parse(
        fs.readFileSync(path.join(__dirname, "../assets/data/locales/es.json"), "utf8")
      );
      mockWindow.YL_T = (key, vars) => {
        const tpl = esLocale.phrases && esLocale.phrases[key];
        if (!tpl) return key;
        return tpl.replace(/\{(\w+)\}/g, (_, k) =>
          vars && Object.hasOwn(vars, k) ? String(vars[k]) : "{" + k + "}"
        );
      };

      // 1. Mix & Match nudge uses Spanish category noun ("ungüento") and "envío gratis"
      storage.clear();
      mockWindow.YL_PRODUCTS = {
        products: [
          {
            id: "frankincense-salve",
            name: "Frankincense Magnesium Salve",
            category: "salves",
            price: 19,
            available: true
          }
        ],
        shop: {
          volumePricing: [{ category: "salves", minQuantity: 2, unitPrice: 15 }]
        }
      };
      storage.set(
        "yl-cart-v1",
        JSON.stringify({
          version: 1,
          items: [
            {
              id: "frankincense-salve",
              name: "Frankincense Magnesium Salve",
              price: 19,
              qty: 1
            }
          ]
        })
      );
      YLCart.init({ force: true });
      YLCart.open();
      const drawerElEs = mockDocument.body.children.find((child) => child.id === "yl-cart-drawer");
      const drawerTextEs =
        (drawerElEs.querySelector("#yl-cart-body")
          ? drawerElEs.querySelector("#yl-cart-body").innerHTML
          : "") + drawerFootHTML();
      assert(
        drawerTextEs.includes("ungüento"),
        "Spanish Mix & Match nudge translates 'salve' to 'ungüento'"
      );
      assert(
        !drawerTextEs.includes("1 more salve"),
        "Spanish Mix & Match nudge does not leak English 'salve'"
      );

      // 2. Checkout refusal with known errorCode + errorParams renders Spanish
      global.fetch = () =>
        Promise.resolve({
          ok: false,
          status: 400,
          json: async () => ({
            error: "Sold out: Frankincense Magnesium Salve",
            errorCode: "item_sold_out",
            errorParams: { item: "Frankincense Magnesium Salve" }
          })
        });
      checkoutButton()._listeners = {};
      YLCart.open();
      checkoutButton()._fire("click");
      await new Promise((r) => setTimeout(r, 0));
      eq(
        errorText(),
        "Agotado: Frankincense Magnesium Salve",
        "Spanish checkout refusal translates item_sold_out with errorParams.item"
      );

      // 3. Checkout refusal with unknown errorCode falls back cleanly to raw error text
      global.fetch = () =>
        Promise.resolve({
          ok: false,
          status: 400,
          json: async () => ({
            error: "Custom unmapped worker message",
            errorCode: "future_unknown_code"
          })
        });
      checkoutButton()._listeners = {};
      YLCart.open();
      checkoutButton()._fire("click");
      await new Promise((r) => setTimeout(r, 0));
      eq(
        errorText(),
        "Custom unmapped worker message",
        "Unknown errorCode falls back cleanly to raw server error text"
      );

      // 4. Gift-card balance check refusal with errorCode renders Spanish
      global.fetch = () =>
        Promise.resolve({
          ok: false,
          status: 404,
          json: async () => ({
            error: "We could not find a gift card with that code.",
            errorCode: "gift_card_not_found"
          })
        });
      let gcErrMsg = null;
      try {
        await require("../assets/js/cart.js").checkGiftCardBalance("YALL-0000-0000-0000");
      } catch (e) {
        gcErrMsg = e && e.message;
      }
      eq(
        gcErrMsg,
        esLocale.phrases["cart.err_gift_card_not_found"],
        "Spanish gift card check localizes gift_card_not_found via errorCode"
      );

      delete mockWindow.YL_T;
    }

    // =========================================================================
    // Ranked Cart Upsells: Multi-Variant Inclusion, Pairings, Milestones & Variants
    // =========================================================================
    {
      console.log("\n--- Ranked Cart Upsells (Pairings, Milestones & Variants) ---");
      const drawerEl = mockDocument.body.children.find((el) => el.id === "yl-cart-drawer");
      const footEl = drawerEl.querySelector("#yl-cart-foot");

      const upsellIdsFromFoot = () => {
        const html = footEl.innerHTML || "";
        return [...html.matchAll(/data-upsell-add="([^"]+)"/g)].map((m) => m[1]);
      };
      const upsellVariantsFromFoot = () => {
        const html = footEl.innerHTML || "";
        const map = {};
        for (const m of html.matchAll(
          /data-upsell-add="([^"]+)"(?:\s+data-upsell-variant="([^"]*)")?/g
        )) {
          map[m[1]] = m[2] || "";
        }
        return map;
      };

      const testCatalog = {
        shop: {
          freeShippingThreshold: 40,
          shippingMilestones: [
            { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
            { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
          ]
        },
        products: [
          {
            id: "base-item",
            name: "Base Item",
            price: 28,
            stock: 10,
            featured: false,
            pairsWith: ["paired-variant", "paired-plain"]
          },
          {
            id: "second-item",
            name: "Second Item",
            price: 14,
            stock: 10,
            featured: false,
            pairsWith: ["paired-variant"]
          },
          {
            id: "paired-variant",
            name: "Paired Variant Salve",
            price: 20,
            stock: 10,
            featured: true,
            variants: {
              name: "Size",
              options: [
                { label: "1 oz", priceDelta: -6, stock: 5 },
                { label: "2 oz", priceDelta: 0, stock: 0 },
                { label: "4 oz", priceDelta: 10, stock: 4 }
              ]
            }
          },
          {
            id: "paired-plain",
            name: "Paired Plain Scrub",
            price: 12,
            stock: 10,
            featured: false
          },
          {
            id: "soldout-variants",
            name: "All Sold Out Tee",
            price: 30,
            stock: 5,
            featured: true,
            variants: {
              name: "Size",
              options: [
                { label: "S", priceDelta: 0, soldOut: true, stock: 0 },
                { label: "M", priceDelta: 0, stock: 0 }
              ]
            }
          },
          {
            id: "gap-12-fit",
            name: "Twelve Dollar Soak",
            price: 12,
            stock: 10,
            featured: false,
            variants: {
              name: "Size",
              options: [
                { label: "10 oz", priceDelta: 0, stock: 5 },
                { label: "24 oz", priceDelta: 8, stock: 3 }
              ]
            }
          },
          {
            id: "gap-18-fit",
            name: "Eighteen Dollar Butter",
            price: 18,
            stock: 10,
            featured: false,
            variants: {
              name: "Size",
              options: [
                { label: "4 oz", priceDelta: 0, stock: 4 },
                { label: "8 oz", priceDelta: 5, stock: 2 }
              ]
            }
          },
          {
            id: "featured-high",
            name: "Featured Oil",
            price: 25,
            stock: 10,
            featured: true
          },
          {
            id: "cheap-short",
            name: "Cheap Balm",
            price: 8,
            stock: 10,
            featured: false
          },
          {
            id: "yallternative-gift-card",
            name: "Digital Gift Card",
            price: 10,
            featured: true,
            variants: {
              name: "Amount",
              options: [{ label: "Preset $10", priceDelta: 0 }]
            }
          }
        ]
      };

      mockWindow.YL_PRODUCTS = testCatalog;

      // 1. Multi-variant inclusion, sold-out variant exclusion, gift card exclusion, & pairsWith ranking
      YLCart.clear();
      YLCart.addItems([
        { id: "base-item", name: "Base Item", price: 28, qty: 1 },
        { id: "second-item", name: "Second Item", price: 14, qty: 1 }
      ]);
      // Subtotal = $42 -> gap to $60 free gift is $18.
      // pairsWith counts: paired-variant (2 matches), paired-plain (1 match).
      // Remaining non-paired: gap-18-fit ($18, closes $18 gap with 0 diff) beats featured-high ($25, +$7).
      const idsAfterPair = upsellIdsFromFoot();
      eq(
        idsAfterPair.join(","),
        "paired-variant,paired-plain,gap-18-fit",
        "Upsells rank by pairsWith match count (2 -> 1), then $60 milestone gap ($18 exact fit)"
      );
      assert(
        !idsAfterPair.includes("soldout-variants"),
        "Multi-variant product with all options sold out/0 stock is excluded"
      );
      assert(
        !idsAfterPair.includes("yallternative-gift-card"),
        "Digital gift card remains excluded from upsells"
      );

      // Default variant skips 2 oz (stock: 0 on option-counted product) and falls back to first available (1 oz, -6 => $14)
      const variantsMap = upsellVariantsFromFoot();
      eq(
        variantsMap["paired-variant"],
        "1 oz",
        "Default option skips stock <= 0 on option-counted product and picks first available option"
      );
      assert(
        footEl.innerHTML.includes("+ Add $14") &&
          footEl.innerHTML.includes('class="yl-cart-upsell-variant"') &&
          footEl.innerHTML.includes('aria-label="Size for Paired Variant Salve"'),
        "Multi-variant upsell renders effective default price and accessible sibling <select>"
      );
      assert(
        !footEl.innerHTML.includes("<button[^>]*><select") &&
          footEl.innerHTML.includes('class="yl-cart-upsell-wrap"'),
        "Variant <select> is rendered outside <button> inside .yl-cart-upsell-wrap"
      );

      // 2. $40 free-shipping milestone gap ranking (no pairsWith on cart item)
      YLCart.clear();
      YLCart.addItem({ id: "cheap-short", name: "Cheap Balm", price: 28, qty: 1 });
      // Subtotal = $28 -> $12 gap to $40 free shipping.
      // Candidates closing $12 gap: paired-plain ($12, diff 0), gap-12-fit ($12, diff 0), paired-variant ($14, diff 2)
      const idsGap40 = upsellIdsFromFoot();
      eq(idsGap40[0], "paired-plain", "$40 milestone gap ($12) ranks $12 closing candidate first");
      eq(
        idsGap40[1],
        "gap-12-fit",
        "$40 milestone gap ($12) ranks second $12 multi-variant candidate next"
      );
      eq(
        upsellVariantsFromFoot()["gap-12-fit"],
        "10 oz",
        "Default variant prefers first available priceDelta === 0 option (10 oz)"
      );

      // 3. All milestones unlocked (>= $60) skips milestone gap scoring -> falls back to pairsWith, featured, catalog order
      YLCart.clear();
      YLCart.addItem({ id: "cheap-short", name: "Cheap Balm", price: 65, qty: 1 });
      const idsUnlocked = upsellIdsFromFoot();
      eq(
        idsUnlocked.slice(0, 2).join(","),
        "paired-variant,featured-high",
        "When all milestones are unlocked, upsells fall back to featured then catalog order"
      );

      // 4. Local pickup skips milestone gap scoring -> falls back to featured then catalog order
      YLCart.clear();
      storage.set("yl_cart_is_pickup", "true");
      YLCart.init({ force: true });
      YLCart.addItem({ id: "cheap-short", name: "Cheap Balm", price: 28, qty: 1 });
      const idsPickup = upsellIdsFromFoot();
      eq(
        idsPickup.slice(0, 2).join(","),
        "paired-variant,featured-high",
        "When local pickup is selected, milestone gap scoring is skipped"
      );
      storage.delete("yl_cart_is_pickup");
      YLCart.init({ force: true });

      // 5. Changing <select> updates sibling button price & data-upsell-variant, and clicking adds variant metadata
      YLCart.clear();
      YLCart.addItem({ id: "cheap-short", name: "Cheap Balm", price: 28, qty: 1 });
      const mockLabel = createEl("span");
      mockLabel.textContent = "+ Add $12.00";
      const mockBtn = createEl("button");
      mockBtn.setAttribute("data-upsell-add", "gap-12-fit");
      mockBtn.setAttribute("data-upsell-variant", "10 oz");
      mockBtn.querySelector = (sel) => (sel === ".yl-cart-upsell-add" ? mockLabel : null);
      mockBtn.closest = (sel) => (sel === "[data-upsell-add]" ? mockBtn : null);
      const mockWrap = createEl("div");
      mockWrap.querySelector = (sel) => (sel === "[data-upsell-add]" ? mockBtn : null);
      const mockOpt24 = createEl("option");
      mockOpt24.setAttribute("data-price", "20");
      const mockSelect = createEl("select");
      mockSelect.value = "24 oz";
      mockSelect.selectedIndex = 1;
      mockSelect.options = [createEl("option"), mockOpt24];
      mockSelect.closest = (sel) =>
        sel === ".yl-cart-upsell-variant"
          ? mockSelect
          : sel === ".yl-cart-upsell-wrap"
            ? mockWrap
            : null;

      // Fire delegated change listener on drawer
      (drawerEl._listeners.change || []).forEach((fn) => fn({ target: mockSelect }));
      eq(
        mockBtn.getAttribute("data-upsell-variant"),
        "24 oz",
        "Changing upsell <select> updates sibling button data-upsell-variant"
      );
      eq(
        mockLabel.textContent,
        "+ Add $20",
        "Changing upsell <select> updates sibling button price label"
      );

      // Fire delegated click listener on drawer to add the selected 24 oz variant
      (drawerEl._listeners.click || []).forEach((fn) => fn({ target: mockBtn }));
      const addedLine = YLCart.items().find((it) => it.id === "gap-12-fit");
      assert(!!addedLine, "Clicking multi-variant upsell adds item to cart");
      eq(addedLine.variantName, "Size", "Added upsell item preserves variantName");
      eq(addedLine.variantLabel, "24 oz", "Added upsell item preserves selected variantLabel");
      eq(addedLine.variantDelta, 8, "Added upsell item preserves selected variantDelta");
      eq(
        addedLine.stockKey,
        "gap-12-fit::24-oz",
        "Added option-counted upsell item enforces per-option stockKey via applyOptionStock"
      );
      eq(addedLine.maxQty, 3, "Added option-counted upsell item enforces per-option maxQty");
    }

    /* ==========================================================
       Inline Variant Switcher & Save for Later
       ========================================================== */
    {
      mockWindow.YL_PRODUCTS = {
        products: [
          {
            id: "frankincense-salve",
            name: "Frankincense Magnesium Salve",
            price: 20,
            image: "/assets/images/frankincense.jpg",
            variants: {
              name: "Size",
              options: [
                { label: "2 oz Tin", priceDelta: 0, stock: 5 },
                { label: "1 oz Travel Tin", priceDelta: -6, stock: 3 },
                { label: "4 oz Jar", priceDelta: 12, soldOut: true }
              ]
            }
          },
          {
            id: "backroad-soak",
            name: "Backroad Bath Soak",
            price: 16,
            image: "/assets/images/soak.jpg",
            variants: {
              name: "Size",
              options: [
                { label: "8 oz Pouch", priceDelta: 0, stock: 10 },
                { label: "16 oz Pouch", priceDelta: 8, stock: 4 }
              ]
            }
          },
          {
            id: "night-set",
            name: "Night Ritual Set",
            price: 34,
            image: "/assets/images/set.jpg",
            bundleMembers: ["frankincense-salve", "backroad-soak"]
          }
        ]
      };
      storage.clear();
      YLCart.init({ force: true });
      YLCart.addItem({
        id: "frankincense-salve",
        name: "Frankincense Magnesium Salve",
        price: 20,
        variantName: "Size",
        variantLabel: "2 oz Tin",
        variantDelta: 0,
        qty: 1
      });
      YLCart.addItem({
        id: "backroad-soak",
        name: "Backroad Bath Soak",
        price: 16,
        variantName: "Size",
        variantLabel: "8 oz Pouch",
        variantDelta: 0,
        qty: 1
      });
      YLCart.addItem({
        id: "yallternative-gift-card",
        name: "Gift Card",
        price: 50,
        variantName: "Amount",
        variantLabel: "Preset $50",
        qty: 1
      });
      YLCart.addItem({
        id: "custom-box",
        name: "Build-Your-Own Box",
        price: 45,
        boxProductIds: ["frankincense-salve", "backroad-soak"],
        qty: 1
      });
      YLCart.addItem({
        id: "night-set",
        name: "Night Ritual Set",
        price: 34,
        bundleVariants: { "frankincense-salve": "2 oz Tin" },
        qty: 1
      });

      const html = drawerItemsHTML();
      assert(
        html.includes('class="yl-cart-variant-select"') &&
          html.includes('data-cart-action="variant"'),
        "Multi-variant catalog items render inline <select> with data-cart-action=variant"
      );
      assert(
        html.includes("1 oz Travel Tin (-$6)"),
        "Negative priceDelta is formatted as (-$6) in option label"
      );
      assert(
        html.includes("16 oz Pouch (+$8)"),
        "Positive priceDelta is formatted as (+$8) in option label"
      );
      assert(
        html.includes('value="4 oz Jar" disabled>4 oz Jar (+$12) (Sold out)</option>'),
        "Sold-out option is disabled with (Sold out) suffix"
      );
      assert(
        html.includes("Amount: $50") &&
          !html.includes('data-cart-action="variant" data-key="yallternative-gift-card') &&
          !html.includes('data-cart-action="save" data-key="yallternative-gift-card'),
        "Gift card keeps static Amount display and omits variant <select> and Save for later"
      );
      assert(
        !html.includes('data-cart-action="save" data-key="custom-box'),
        "Custom box omits Save for later button"
      );
      assert(
        !html.includes('data-cart-action="variant" data-key="night-set'),
        "Composite bundle with bundleVariants keeps static display instead of <select>"
      );

      const fireOnDrawer = (type, target) => {
        (drawer._listeners[type] || [])
          .slice()
          .forEach((fn) =>
            fn({ type, target, preventDefault: () => {}, stopPropagation: () => {} })
          );
      };

      // Trigger delegated change on drawer to switch frankincense-salve to 1 oz Travel Tin
      const salveKey = "frankincense-salve|2 oz Tin";
      const fakeSelect = {
        value: "1 oz Travel Tin",
        getAttribute: (a) =>
          a === "data-key" ? salveKey : a === "data-cart-action" ? "variant" : null,
        closest: (s) => (s === '[data-cart-action="variant"]' ? fakeSelect : null)
      };
      fireOnDrawer("change", fakeSelect);
      const updatedSalve = YLCart.items().find((i) => i.id === "frankincense-salve");
      eq(
        updatedSalve && updatedSalve.variantLabel,
        "1 oz Travel Tin",
        "Delegated change event updates cart line variantLabel"
      );
      eq(
        updatedSalve && updatedSalve.variantDelta,
        -6,
        "Delegated change event updates cart line variantDelta"
      );

      // Save for later uses window.YL_WISHLIST.add(id) when present
      const wishAdded = [];
      mockWindow.YL_WISHLIST = {
        add: (id) => {
          wishAdded.push(id);
          return true;
        }
      };
      const nextSalveKey = "frankincense-salve|1 oz Travel Tin";
      const fakeSaveBtn = {
        getAttribute: (a) =>
          a === "data-key" ? nextSalveKey : a === "data-cart-action" ? "save" : null,
        closest: (s) => (s === "[data-cart-action]" ? fakeSaveBtn : null)
      };
      fireOnDrawer("click", fakeSaveBtn);
      eq(wishAdded, ["frankincense-salve"], "Save for later calls window.YL_WISHLIST.add(id)");
      assert(
        !YLCart.items().some((i) => i.id === "frankincense-salve"),
        "Save for later removes the line from the cart"
      );
      assert(
        drawerFootHTML().includes("Saved Frankincense Magnesium Salve for later."),
        "Save for later displays Saved-for-later Undo notice"
      );

      // Undo restores the saved line
      const fakeUndoBtn = {
        getAttribute: (a) => (a === "data-cart-action" ? "undo" : null),
        closest: (s) => (s === "[data-cart-action]" ? fakeUndoBtn : null)
      };
      fireOnDrawer("click", fakeUndoBtn);
      assert(
        YLCart.items().some(
          (i) => i.id === "frankincense-salve" && i.variantLabel === "1 oz Travel Tin"
        ),
        "Undo restores the saved-for-later line with its variant"
      );

      // Fallback to localStorage yl-wishlist when window.YL_WISHLIST is absent
      delete mockWindow.YL_WISHLIST;
      mockLocalStorage.setItem("yl-wishlist", JSON.stringify(["existing-item"]));
      const soakKey = "backroad-soak|8 oz Pouch";
      const fakeSaveSoak = {
        getAttribute: (a) =>
          a === "data-key" ? soakKey : a === "data-cart-action" ? "save" : null,
        closest: (s) => (s === "[data-cart-action]" ? fakeSaveSoak : null)
      };
      fireOnDrawer("click", fakeSaveSoak);
      const storedWish = JSON.parse(mockLocalStorage.getItem("yl-wishlist") || "[]");
      eq(
        storedWish,
        ["existing-item", "backroad-soak"],
        "Save for later falls back to idempotent yl-wishlist localStorage write when YL_WISHLIST is absent"
      );
    }

    // ------------------------------------------------------------------
    // Live bundle availability guard on addItem()
    // ------------------------------------------------------------------
    {
      mockWindow.YL_PRODUCTS = {
        products: [
          {
            id: "salve-ok",
            name: "Salve OK",
            price: 20,
            stock: 5,
            variants: {
              name: "Size",
              options: [
                { label: "2 oz", priceDelta: 0 },
                { label: "1 oz", priceDelta: -6, soldOut: true }
              ]
            }
          },
          { id: "soak-out", name: "Soak Out", price: 16, stock: 0 },
          { id: "balm-ok", name: "Balm OK", price: 14, stock: 4 }
        ],
        bundles: [
          { id: "sold-out-set", name: "Sold Out Set", productIds: ["salve-ok", "soak-out"] },
          { id: "live-set", name: "Live Set", productIds: ["salve-ok", "balm-ok"] }
        ]
      };
      storage.clear();
      YLCart.init({ force: true });

      YLCart.addItem({
        id: "bundle-sold-out-set",
        name: "Sold Out Set",
        price: 30,
        bundleVariants: { "salve-ok": "2 oz" },
        qty: 1
      });
      eq(YLCart.items().length, 0, "addItem blocks bundle-* when a member product has stock === 0");

      YLCart.addItem({
        id: "bundle-live-set",
        name: "Live Set",
        price: 30,
        bundleVariants: { "salve-ok": "1 oz" },
        qty: 1
      });
      eq(
        YLCart.items().length,
        0,
        "addItem blocks bundle-* when a selected variant option is soldOut"
      );

      YLCart.addItem({
        id: "bundle-live-set",
        name: "Live Set",
        price: 30,
        bundleVariants: { "salve-ok": "2 oz" },
        qty: 1
      });
      eq(
        YLCart.items().length,
        1,
        "addItem permits bundle-* when all members and selected variant options are available"
      );
    }

    // ------------------------------------------------------------------
    // Buy Now refusal reconciliation: 409 gift card conflict, 400 fatal
    // promo rejection, 200 skipped promo blocking Stripe launch, and
    // 5xx/network state preservation.
    // ------------------------------------------------------------------
    {
      const savedFetch = global.fetch;
      const savedProducts = mockWindow.YL_PRODUCTS;
      const savedContent = mockWindow.YL_CONTENT;
      const savedEmbedded = mockWindow.YL_EMBEDDED_CHECKOUT;
      const savedExpress = mockWindow.YL_EXPRESS_CHECKOUT;
      const savedPlausible = mockWindow.plausible;
      const savedLocation = mockWindow.location;
      const plausibleCalls = [];
      let syncPdpCount = 0;
      let embeddedOpenCount = 0;
      let lastRedirect = null;

      const makeBuyNowBtn = () => {
        const parent = createMockElement("div");
        parent.querySelector = function (sel) {
          if (sel === ".yl-buy-now-error") {
            return (
              this.children.find((c) => c.className && c.className.includes("yl-buy-now-error")) ||
              null
            );
          }
          if (sel === ".yl-buy-now-promo-note") {
            return (
              this.children.find(
                (c) => c.className && c.className.includes("yl-buy-now-promo-note")
              ) || null
            );
          }
          return null;
        };
        const btn = createMockElement("button");
        btn.textContent = "Buy Now";
        btn.disabled = false;
        btn.parentNode = parent;
        parent.appendChild(btn);
        return { btn, parent };
      };

      const readSavedGiftCards = () => JSON.parse(storage.get("yl_applied_gift_card") || "[]");
      const readSavedPromo = () => {
        const raw = storage.get("yl_applied_promo");
        return raw ? JSON.parse(raw) : null;
      };

      try {
        mockWindow.YL_PRODUCTS = {
          products: [{ id: "salve-ok", name: "Salve OK", price: 24, stock: 5 }],
          bundles: []
        };
        mockWindow.YL_CONTENT = {
          site: {
            stripePublishableKey: "pk_test_buy_now_reconcile",
            enablePromoCodes: true,
            loyaltyPointsPerDollar: 1
          }
        };
        mockWindow.YL_EXPRESS_CHECKOUT = {
          syncPdp: () => {
            syncPdpCount++;
          },
          syncCart: () => Promise.resolve({ mounted: false })
        };
        mockWindow.YL_EMBEDDED_CHECKOUT = {
          open: () => {
            embeddedOpenCount++;
            return Promise.resolve({ mode: "embedded" });
          }
        };
        mockWindow.plausible = (name, opts) => plausibleCalls.push({ name, opts });
        Object.defineProperty(mockWindow, "location", {
          configurable: true,
          get: () => savedLocation,
          set: (val) => {
            lastRedirect = val;
          }
        });

        /* 1. HTTP 409 gift card conflict clears only the conflicted card, saves, renders
              (syncing PDP Express Checkout) without opening drawer, and tracks gift-card. */
        storage.clear();
        storage.set(
          "yl_applied_gift_card",
          JSON.stringify([
            { code: "YALL-1111-2222-3333", balance: 10 },
            { code: "YALL-4444-5555-6666", balance: 5 }
          ])
        );
        YLCart.init({ force: true });
        const drawerEl = mockDocument.body.children.find((c) => c.id === "yl-cart-drawer");
        const { btn: gcBtn, parent: gcParent } = makeBuyNowBtn();
        const checkoutPayloads = [];
        syncPdpCount = 0;
        plausibleCalls.length = 0;
        global.fetch = async (url, opts) => {
          checkoutPayloads.push(JSON.parse(opts.body));
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: "Gift card YALL-1111-2222-3333 balance changed; please re-apply it.",
              errorCode: "gift_card_conflict",
              giftCardCode: "YALL-1111-2222-3333"
            })
          };
        };

        const gcRes = await YLCart.buyNow({ id: "salve-ok", qty: 1 }, gcBtn);
        eq(gcRes, false, "Buy Now 409 conflict resolves to false");
        eq(gcBtn.disabled, false, "Buy Now 409 conflict restores button enabled state");
        eq(gcBtn.textContent, "Buy Now", "Buy Now 409 conflict restores button label");
        assert(
          gcParent.querySelector(".yl-buy-now-error")?.textContent.length > 0,
          "Buy Now 409 conflict renders inline error next to button"
        );
        assert(
          !drawerEl.classList.contains("is-open"),
          "Buy Now 409 conflict does not open the cart drawer"
        );
        assert(syncPdpCount >= 1, "Buy Now 409 conflict calls render() and syncs PDP Express");
        eq(
          JSON.stringify(readSavedGiftCards().map((c) => c.code)),
          JSON.stringify(["YALL-4444-5555-6666"]),
          "Buy Now 409 conflict removes only conflicted gift card and persists state"
        );
        const gcFailEv = plausibleCalls.find((c) => c.name === "Checkout Failed");
        eq(
          gcFailEv?.opts?.props?.reason,
          "gift-card",
          "Buy Now 409 conflict reports Checkout Failed reason=gift-card"
        );

        // Second tap sends only the remaining gift card and launches cleanly.
        global.fetch = async (url, opts) => {
          checkoutPayloads.push(JSON.parse(opts.body));
          return {
            ok: true,
            status: 200,
            json: async () => ({ clientSecret: "cs_test_retry_ok" })
          };
        };
        const retryRes = await YLCart.buyNow({ id: "salve-ok", qty: 1 }, gcBtn);
        eq(retryRes.mode, "embedded", "Buy Now retry after 409 launches checkout cleanly");
        eq(
          JSON.stringify(checkoutPayloads[1].giftCardCodes),
          JSON.stringify(["YALL-4444-5555-6666"]),
          "Buy Now retry payload excludes the removed conflicted gift card"
        );

        /* 2. HTTP 400 fatal promo rejection clears appliedPromo, saves, tracks
              Promo Code Rejected + Checkout Failed (reason=promo-code), and shows error. */
        storage.clear();
        storage.set(
          "yl_applied_promo",
          JSON.stringify({
            code: "EXPIRED10",
            kind: "percent",
            percentOff: 10,
            checkedAt: Date.now()
          })
        );
        YLCart.init({ force: true });
        const { btn: promo400Btn, parent: promo400Parent } = makeBuyNowBtn();
        plausibleCalls.length = 0;
        syncPdpCount = 0;
        let promo400SentBody = null;
        global.fetch = async (url, opts) => {
          if (String(url).includes("/api/promo-preview")) {
            throw new TypeError("preview network failure");
          }
          promo400SentBody = JSON.parse(opts.body);
          return {
            ok: false,
            status: 400,
            json: async () => ({
              error: "That code has expired.",
              promo: { code: "EXPIRED10", applied: false, reason: "expired" }
            })
          };
        };

        const promo400Res = await YLCart.buyNow({ id: "salve-ok", qty: 1 }, promo400Btn);
        eq(
          promo400SentBody?.discountCode,
          "EXPIRED10",
          "Buy Now 400 test actually sent EXPIRED10 in checkout payload"
        );
        eq(promo400Res, false, "Buy Now 400 fatal promo resolves to false");
        eq(promo400Btn.disabled, false, "Buy Now 400 fatal promo restores button");
        assert(
          promo400Parent.querySelector(".yl-buy-now-error")?.textContent.length > 0,
          "Buy Now 400 fatal promo renders inline promo error"
        );
        eq(
          readSavedPromo(),
          null,
          "Buy Now 400 fatal promo clears appliedPromo and persists state"
        );
        assert(syncPdpCount >= 1, "Buy Now 400 fatal promo calls render() after reconciliation");
        assert(
          !drawerEl.classList.contains("is-open"),
          "Buy Now 400 fatal promo does not open the cart drawer"
        );
        const promoRejectedEv = plausibleCalls.find((c) => c.name === "Promo Code Rejected");
        eq(
          promoRejectedEv?.opts?.props?.reason,
          "expired",
          "Buy Now 400 fatal promo tracks Promo Code Rejected with reason=expired"
        );
        const promo400FailEv = plausibleCalls.find((c) => c.name === "Checkout Failed");
        eq(
          promo400FailEv?.opts?.props?.reason,
          "promo-code",
          "Buy Now 400 fatal promo tracks Checkout Failed with reason=promo-code"
        );

        /* 3. HTTP 200 with skipped promo blocks Stripe launch and reconciles refusal. */
        storage.clear();
        storage.set(
          "yl_applied_promo",
          JSON.stringify({
            code: "SKIPME10",
            kind: "percent",
            percentOff: 10,
            checkedAt: Date.now()
          })
        );
        YLCart.init({ force: true });
        const { btn: promo200Btn, parent: promo200Parent } = makeBuyNowBtn();
        plausibleCalls.length = 0;
        embeddedOpenCount = 0;
        lastRedirect = null;
        let promo200SentBody = null;
        global.fetch = async (url, opts) => {
          if (String(url).includes("/api/promo-preview")) {
            throw new TypeError("preview network failure");
          }
          promo200SentBody = JSON.parse(opts.body);
          return {
            ok: true,
            status: 200,
            json: async () => ({
              clientSecret: "cs_test_should_not_launch",
              url: "https://checkout.stripe.com/pay/should_not_launch",
              promo: { code: "SKIPME10", applied: false, reason: "expired" }
            })
          };
        };

        const promo200Res = await YLCart.buyNow({ id: "salve-ok", qty: 1 }, promo200Btn);
        eq(
          promo200SentBody?.discountCode,
          "SKIPME10",
          "Buy Now 200 skipped promo test actually sent SKIPME10 in checkout payload"
        );
        eq(promo200Res, false, "Buy Now 200 skipped promo resolves to false");
        eq(embeddedOpenCount, 0, "Buy Now 200 skipped promo blocks embedded Stripe launch");
        eq(lastRedirect, null, "Buy Now 200 skipped promo blocks hosted Stripe redirect");
        eq(promo200Btn.disabled, false, "Buy Now 200 skipped promo restores button");
        assert(
          promo200Parent.querySelector(".yl-buy-now-error")?.textContent.length > 0,
          "Buy Now 200 skipped promo renders inline promo error"
        );
        eq(readSavedPromo(), null, "Buy Now 200 skipped promo clears fatal appliedPromo");
        eq(
          plausibleCalls.find((c) => c.name === "Promo Code Rejected")?.opts?.props?.reason,
          "expired",
          "Buy Now 200 skipped promo tracks Promo Code Rejected"
        );
        eq(
          plausibleCalls.find((c) => c.name === "Checkout Failed")?.opts?.props?.reason,
          "promo-code",
          "Buy Now 200 skipped promo tracks Checkout Failed reason=promo-code"
        );

        /* 4. HTTP 503 and network error preserve appliedGiftCards and appliedPromo. */
        storage.clear();
        storage.set(
          "yl_applied_gift_card",
          JSON.stringify([{ code: "YALL-KEEP-1111-2222", balance: 15 }])
        );
        storage.set(
          "yl_applied_promo",
          JSON.stringify({
            code: "KEEP10",
            kind: "percent",
            percentOff: 10,
            checkedAt: Date.now()
          })
        );
        YLCart.init({ force: true });
        const { btn: err503Btn, parent: err503Parent } = makeBuyNowBtn();
        global.fetch = async (url) => {
          if (String(url).includes("/api/promo-preview")) {
            throw new TypeError("preview network failure");
          }
          return {
            ok: false,
            status: 503,
            json: async () => ({
              error: "Temporarily unavailable.",
              promo: { code: "KEEP10", applied: false, reason: "unavailable" }
            })
          };
        };

        const res503 = await YLCart.buyNow({ id: "salve-ok", qty: 1 }, err503Btn);
        eq(res503, false, "Buy Now 503 resolves to false");
        eq(err503Btn.disabled, false, "Buy Now 503 restores button");
        assert(
          err503Parent.querySelector(".yl-buy-now-error")?.textContent.length > 0,
          "Buy Now 503 shows inline error"
        );
        eq(
          JSON.stringify(readSavedGiftCards().map((c) => c.code)),
          JSON.stringify(["YALL-KEEP-1111-2222"]),
          "Buy Now 503 preserves appliedGiftCards"
        );
        eq(readSavedPromo()?.code, "KEEP10", "Buy Now 503 preserves appliedPromo");

        plausibleCalls.length = 0;
        global.fetch = async () => {
          throw new TypeError("Failed to fetch");
        };
        const resNet = await YLCart.buyNow({ id: "salve-ok", qty: 1 }, err503Btn);
        eq(resNet, false, "Buy Now network error resolves to false");
        eq(err503Btn.disabled, false, "Buy Now network error restores button");
        eq(
          JSON.stringify(readSavedGiftCards().map((c) => c.code)),
          JSON.stringify(["YALL-KEEP-1111-2222"]),
          "Buy Now network error preserves appliedGiftCards"
        );
        eq(readSavedPromo()?.code, "KEEP10", "Buy Now network error preserves appliedPromo");
        eq(
          plausibleCalls.find((c) => c.name === "Checkout Failed")?.opts?.props?.reason,
          "network",
          "Buy Now network error tracks Checkout Failed reason=network"
        );
      } finally {
        global.fetch = savedFetch;
        mockWindow.YL_PRODUCTS = savedProducts;
        mockWindow.YL_CONTENT = savedContent;
        if (savedEmbedded === undefined) delete mockWindow.YL_EMBEDDED_CHECKOUT;
        else mockWindow.YL_EMBEDDED_CHECKOUT = savedEmbedded;
        if (savedExpress === undefined) delete mockWindow.YL_EXPRESS_CHECKOUT;
        else mockWindow.YL_EXPRESS_CHECKOUT = savedExpress;
        if (savedPlausible === undefined) delete mockWindow.plausible;
        else mockWindow.plausible = savedPlausible;
        Object.defineProperty(mockWindow, "location", {
          configurable: true,
          writable: true,
          value: savedLocation
        });
      }
    }

    // ------------------------------------------------------------------
    // Decouple Buy Now from cart fulfillment flags + reset flags on last item removal
    // ------------------------------------------------------------------
    {
      const origEvents = mockWindow.YL_EVENTS;
      const origFetch = global.fetch;
      const origLocation = mockWindow.location;
      const futureIso = new Date(Date.now() + 7 * 86400 * 1000).toISOString();
      const marketEvt = {
        name: "Landrum Farmers Market",
        date: futureIso,
        dateLabel: "Sat Next",
        city: "Landrum, SC",
        pickupEnabled: true
      };
      const marketLabel = require("../assets/js/cart.js").pickupLabelFor(marketEvt);
      mockWindow.YL_EVENTS = { upcoming: [marketEvt] };

      const postedBodies = [];
      global.fetch = (url, opts) => {
        if (String(url).includes("/api/checkout")) {
          postedBodies.push(JSON.parse(opts.body));
          return Promise.resolve({
            ok: false,
            status: 400,
            json: async () => ({ error: "mock stop" })
          });
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      };

      storage.clear();
      storage.set(
        "yl-cart-v1",
        JSON.stringify({
          version: 1,
          items: [
            { id: "salve-ok", name: "Salve OK", price: 20, variantLabel: "2 oz", qty: 1 },
            { id: "balm-ok", name: "Balm OK", price: 14, qty: 1 }
          ]
        })
      );
      storage.set("yl_cart_is_pickup", "true");
      storage.set("yl_cart_pickup_market", marketLabel);
      storage.set("yl_is_gift_order", "true");
      storage.set("yl_gift_message", "Happy birthday!");
      storage.set("yl_order_note", "Leave on side porch");
      YLCart.init({ force: true });

      // 1) Buy Now omits cart pickup, gift, and order note flags by default
      await YLCart.buyNow({
        id: "salve-ok",
        name: "Salve OK",
        price: 20,
        variantLabel: "2 oz",
        qty: 1
      });
      const buyNowBody = postedBodies[postedBodies.length - 1];
      eq(buyNowBody?.pickupMarket, undefined, "Buy Now omits cart pickupMarket");
      eq(buyNowBody?.pickup_market, undefined, "Buy Now omits cart pickup_market");
      eq(buyNowBody?.isGiftOrder, undefined, "Buy Now omits cart isGiftOrder");
      eq(buyNowBody?.is_gift_order, undefined, "Buy Now omits cart is_gift_order");
      eq(buyNowBody?.giftMessage, undefined, "Buy Now omits cart giftMessage");
      eq(buyNowBody?.gift_message, undefined, "Buy Now omits cart gift_message");
      eq(buyNowBody?.orderNote, undefined, "Buy Now omits cart orderNote");
      eq(buyNowBody?.order_note, undefined, "Buy Now omits cart order_note");

      // 2) Direct buildBuyNowPayload still accepts explicit option overrides
      const explicitPayload = YLCart.buildBuyNowPayload(
        { id: "salve-ok", name: "Salve OK", price: 20, variantLabel: "2 oz", qty: 1 },
        {
          pickupMarket: marketLabel,
          isGiftOrder: true,
          giftMessage: "Explicit note",
          discountCode: "SAVE10"
        }
      );
      eq(
        explicitPayload.pickupMarket,
        marketLabel,
        "buildBuyNowPayload accepts explicit pickupMarket"
      );
      eq(explicitPayload.isGiftOrder, true, "buildBuyNowPayload accepts explicit isGiftOrder");
      eq(
        explicitPayload.giftMessage,
        "Explicit note",
        "buildBuyNowPayload accepts explicit giftMessage"
      );
      eq(
        explicitPayload.discountCode,
        "SAVE10",
        "buildBuyNowPayload preserves explicit discountCode"
      );

      // 3) Cart drawer checkout still sends pickupMarket, isGiftOrder, and giftMessage
      checkoutButton()._listeners = {};
      YLCart.open();
      checkoutButton()._fire("click");
      await new Promise((r) => setTimeout(r, 20));
      const cartBody = postedBodies[postedBodies.length - 1];
      eq(cartBody?.pickupMarket, marketLabel, "Cart drawer checkout sends pickupMarket");
      eq(cartBody?.isGiftOrder, true, "Cart drawer checkout sends isGiftOrder");
      eq(cartBody?.giftMessage, "Happy birthday!", "Cart drawer checkout sends giftMessage");
      eq(cartBody?.orderNote, "Leave on side porch", "Cart drawer checkout sends orderNote");
      eq(cartBody?.order_note, "Leave on side porch", "Cart drawer checkout sends order_note");

      // 4) Removing a non-final item preserves pickup and gift flags
      const fireDrawerClick = (action, key) => {
        const fakeBtn = {
          getAttribute: (a) => (a === "data-cart-action" ? action : a === "data-key" ? key : null),
          closest: (s) => (s === "[data-cart-action]" ? fakeBtn : null)
        };
        (drawer._listeners.click || []).slice().forEach((fn) =>
          fn({
            type: "click",
            target: fakeBtn,
            preventDefault: () => {},
            stopPropagation: () => {}
          })
        );
      };
      fireDrawerClick("remove", "salve-ok|2 oz");
      eq(YLCart.items().length, 1, "one item remains after removing first of two");
      eq(storage.get("yl_cart_is_pickup"), "true", "pickup flag preserved while cart has items");
      eq(storage.get("yl_is_gift_order"), "true", "gift flag preserved while cart has items");
      eq(
        storage.get("yl_order_note"),
        "Leave on side porch",
        "order note preserved while cart has items"
      );

      // 5) Removing the final item clears pickup and gift flags from localStorage and memory
      fireDrawerClick("remove", require("../assets/js/cart.js").lineKey(YLCart.items()[0]));
      eq(YLCart.items().length, 0, "cart is empty after removing final item");
      eq(
        storage.get("yl_cart_is_pickup"),
        undefined,
        "removing last item clears yl_cart_is_pickup"
      );
      eq(
        storage.get("yl_cart_pickup_market"),
        undefined,
        "removing last item clears yl_cart_pickup_market"
      );
      eq(storage.get("yl_is_gift_order"), undefined, "removing last item clears yl_is_gift_order");
      eq(storage.get("yl_gift_message"), undefined, "removing last item clears yl_gift_message");
      eq(storage.get("yl_order_note"), undefined, "removing last item clears yl_order_note");

      // 5b) en/es locale parity for collapsible order note keys
      const enLoc = JSON.parse(
        fs.readFileSync(path.join(__dirname, "..", "assets/data/locales/en.json"), "utf8")
      );
      const esLoc = JSON.parse(
        fs.readFileSync(path.join(__dirname, "..", "assets/data/locales/es.json"), "utf8")
      );
      [
        "cart.optOrderNote",
        "cart.orderNoteToggle",
        "cart.orderNoteLabel",
        "cart.orderNotePlaceholder"
      ].forEach((k) => {
        assert(
          typeof enLoc.phrases[k] === "string" && enLoc.phrases[k].trim().length > 0,
          "en.json defines " + k
        );
        assert(
          typeof esLoc.phrases[k] === "string" && esLoc.phrases[k].trim().length > 0,
          "es.json defines " + k
        );
      });

      // 6) ?pickup= URL activation still works on an empty cart
      mockWindow.location = {
        pathname: "/shop.html",
        search: "?pickup=" + encodeURIComponent(marketEvt.name),
        hash: ""
      };
      YLCart.init({ force: true });
      eq(storage.get("yl_cart_is_pickup"), "true", "?pickup= activates pickup on an empty cart");
      eq(
        storage.get("yl_cart_pickup_market"),
        marketLabel,
        "?pickup= persists matched pickupMarket on an empty cart"
      );

      mockWindow.location = origLocation;
      mockWindow.YL_EVENTS = origEvents;
      global.fetch = origFetch;
    }

    /* ---- Batched DOM reads & deferred drawer open work ---- */
    {
      YLCart.close();
      if (!YLCart.items().length) {
        YLCart.addItem({
          id: "salve-ok",
          name: "Salve OK",
          price: 20,
          variantLabel: "2 oz",
          qty: 1
        });
        YLCart.close();
      }
      let captureCalls = 0;
      let restoreCalls = 0;
      let gutterOrder = [];
      const origCapture = mockWindow.YL_A11yDrawer.captureScroll;
      const origRestore = mockWindow.YL_A11yDrawer.restoreScroll;
      const origGutter = mockWindow.YL_A11yDrawer.markScrollGutter;
      const origRaf = mockWindow.requestAnimationFrame;

      mockWindow.YL_A11yDrawer.captureScroll = (els) => {
        captureCalls++;
        return origCapture(els);
      };
      mockWindow.YL_A11yDrawer.restoreScroll = (els, saved) => {
        restoreCalls++;
        return origRestore(els, saved);
      };
      mockWindow.YL_A11yDrawer.markScrollGutter = (...args) => {
        gutterOrder.push("markScrollGutter");
        return origGutter(...args);
      };

      // When drawer is closed, render() must skip captureScroll and restoreScroll.
      YLCart.render();
      eq(captureCalls, 0, "renderDrawer skips captureScroll when drawer is closed");
      eq(restoreCalls, 0, "renderDrawer skips restoreScroll when drawer is closed");

      // When requestAnimationFrame is available, openDrawer runs markScrollGutter first and
      // defers upsell rendering into the scheduled post-paint callback.
      const queuedRafs = [];
      mockWindow.requestAnimationFrame = (fn) => {
        queuedRafs.push(fn);
        return queuedRafs.length;
      };
      gutterOrder = [];
      YLCart.open();
      eq(gutterOrder[0], "markScrollGutter", "openDrawer runs markScrollGutter before opening");
      assert(
        queuedRafs.length === 1,
        "openDrawer schedules post-open work via requestAnimationFrame"
      );
      const drawerFoot = drawer.querySelector("#yl-cart-foot");
      assert(
        drawerFoot.innerHTML.includes("yl-cart-upsell-slot"),
        "openDrawer defers upsell HTML to placeholder slot on initial open frame"
      );

      // While open, subsequent render() calls captureScroll and restoreScroll.
      captureCalls = 0;
      restoreCalls = 0;
      YLCart.render();
      eq(captureCalls, 1, "renderDrawer calls captureScroll when drawer is open");
      eq(restoreCalls, 1, "renderDrawer calls restoreScroll when drawer is open");

      // Restore mocks
      mockWindow.YL_A11yDrawer.captureScroll = origCapture;
      mockWindow.YL_A11yDrawer.restoreScroll = origRestore;
      mockWindow.YL_A11yDrawer.markScrollGutter = origGutter;
      mockWindow.requestAnimationFrame = origRaf;
      YLCart.close();
    }

    /* ==========================================================================
       Fixture-backed adversarial free-salve tests:
       - All configured options sold out (stock: 0, inStock: false, comingSoon: true)
       - Legacy fallback preserved when shop.freeGift.options is absent or empty
       - DOM click/change event dispatch on decline-free-gift, restore-free-gift,
         and free-gift-select with focus return and aria-live announce() checks
       ========================================================================== */
    {
      const fixtureProductsJson = require("./fixtures/catalog/products.json");
      const cloneFixtureCatalog = (freeGiftOverride) => {
        const clone = structuredClone(fixtureProductsJson);
        const allergenById = {
          "frankincense-salve": ["tree-nuts", "beeswax", "essential-oils"],
          "sleep-salve": ["tree-nuts", "beeswax"],
          "beard-salve": ["beeswax", "essential-oils"]
        };
        clone.products.forEach((p) => {
          if (allergenById[p.id]) p.allergens = allergenById[p.id].slice();
        });
        clone.shop = {
          ...(clone.shop || {}),
          freeGift:
            freeGiftOverride !== undefined
              ? freeGiftOverride
              : {
                  threshold: 60,
                  name: "Free Handcrafted Pocket Salve",
                  options: ["frankincense-salve", "sleep-salve", "beard-salve"]
                }
        };
        return clone;
      };

      const cartInternals = require("../assets/js/cart.js");
      const drawerEl = mockDocument.body.children.find((el) => el.id === "yl-cart-drawer");
      const liveRegion = mockDocument.body.children.find(
        (child) => child.getAttribute && child.getAttribute("aria-live") === "polite"
      );

      // 1) All configured options sold out (stock: 0, inStock: false, comingSoon: true)
      const soldOutCatalog = cloneFixtureCatalog();
      soldOutCatalog.products.forEach((p) => {
        if (p.id === "frankincense-salve") p.stock = 0;
        if (p.id === "sleep-salve") p.inStock = false;
        if (p.id === "beard-salve") p.comingSoon = true;
      });
      mockWindow.YL_PRODUCTS = soldOutCatalog;
      storage.clear();
      eq(
        cartInternals.freeGiftFor(65),
        null,
        "fixture all-options-sold-out: freeGiftFor returns null when every configured salve is unavailable"
      );
      storage.set(
        "yl-cart-v1",
        JSON.stringify([
          { id: "bug-spray", qty: 6, price: 12, name: "Bug Off B*tch Natural Bug Spray" }
        ])
      );
      YLCart.init({ force: true });
      YLCart.render();
      assert(
        !drawerEl.querySelector("#yl-cart-items").innerHTML.includes("yl-cart-gift-line"),
        "fixture all-options-sold-out: drawer suppresses free gift row when zero options remain in stock"
      );

      // 2) Legacy fallback preserved when shop.freeGift.options is absent or empty
      for (const [label, optsVal] of [
        ["absent", undefined],
        ["empty array", []]
      ]) {
        const legacyCfg = { threshold: 60, name: "Free Handcrafted Pocket Salve" };
        if (optsVal !== undefined) legacyCfg.options = optsVal;
        mockWindow.YL_PRODUCTS = cloneFixtureCatalog(legacyCfg);
        const legacyGift = cartInternals.freeGiftFor(65);
        assert(
          legacyGift !== null &&
            legacyGift.name === "Free Handcrafted Pocket Salve" &&
            Array.isArray(legacyGift.options) &&
            legacyGift.options.length === 0,
          `fixture legacy fallback (${label}): freeGiftFor preserves generic gift object`
        );
      }

      // 3) Interactive DOM click/change event dispatch on decline-free-gift, restore-free-gift,
      //    and free-gift-select, verifying focus return and aria-live announce() output
      mockWindow.YL_PRODUCTS = cloneFixtureCatalog();
      storage.clear();
      storage.set(
        "yl-cart-v1",
        JSON.stringify([
          { id: "bug-spray", qty: 6, price: 12, name: "Bug Off B*tch Natural Bug Spray" }
        ])
      );
      YLCart.init({ force: true });

      const focusedSelectors = [];
      const origDrawerQs = drawerEl.querySelector.bind(drawerEl);
      drawerEl.querySelector = (sel) => {
        const el = origDrawerQs(sel);
        if (sel.startsWith('[data-cart-action="') && el) {
          el.focus = () => {
            focusedSelectors.push(sel);
          };
        }
        return el;
      };

      try {
        const dispatchDrawerEvent = (type, action, value) => {
          const fakeTarget = {
            value,
            getAttribute: (k) => (k === "data-cart-action" ? action : null),
            closest: (sel) =>
              sel === "[data-cart-action]" || sel === '[data-cart-action="' + action + '"]'
                ? fakeTarget
                : null
          };
          (drawerEl._listeners[type] || []).forEach((fn) =>
            fn({
              type,
              target: fakeTarget,
              preventDefault() {},
              stopPropagation() {}
            })
          );
        };

        // Change free-gift-select to sleep-salve
        focusedSelectors.length = 0;
        if (liveRegion) liveRegion.textContent = "";
        dispatchDrawerEvent("change", "free-gift-select", "sleep-salve");
        eq(
          storage.get("yl_free_gift_id"),
          "sleep-salve",
          "DOM change on free-gift-select persists selected formula to localStorage"
        );
        eq(
          focusedSelectors[focusedSelectors.length - 1],
          '[data-cart-action="free-gift-select"]',
          "DOM change on free-gift-select returns focus to free-gift-select"
        );
        const afterSelectHtml = drawerEl.querySelector("#yl-cart-items").innerHTML;
        assert(
          afterSelectHtml.includes('value="sleep-salve" selected') &&
            afterSelectHtml.includes('data-allergen="tree-nuts"') &&
            afterSelectHtml.includes('data-allergen="beeswax"') &&
            !afterSelectHtml.includes('data-allergen="essential-oils"'),
          "DOM change on free-gift-select updates rendered option and allergen tags"
        );
        assert(
          liveRegion && liveRegion.textContent.includes("Hush Y'all Magnesium Arnica Sleep Salve"),
          "DOM change on free-gift-select announces the selected salve name to aria-live region"
        );

        // Click decline-free-gift
        focusedSelectors.length = 0;
        if (liveRegion) liveRegion.textContent = "";
        dispatchDrawerEvent("click", "decline-free-gift");
        eq(
          storage.get("yl_decline_free_gift"),
          "true",
          "DOM click on decline-free-gift persists opt-out in localStorage"
        );
        eq(
          focusedSelectors[focusedSelectors.length - 1],
          '[data-cart-action="restore-free-gift"]',
          "DOM click on decline-free-gift returns focus to restore-free-gift"
        );
        assert(
          liveRegion && /removed/i.test(liveRegion.textContent),
          "DOM click on decline-free-gift announces removal to aria-live region"
        );

        // Click restore-free-gift
        focusedSelectors.length = 0;
        if (liveRegion) liveRegion.textContent = "";
        dispatchDrawerEvent("click", "restore-free-gift");
        eq(
          storage.get("yl_decline_free_gift") || "",
          "",
          "DOM click on restore-free-gift clears opt-out in localStorage"
        );
        eq(
          focusedSelectors[focusedSelectors.length - 1],
          '[data-cart-action="decline-free-gift"]',
          "DOM click on restore-free-gift returns focus to decline-free-gift"
        );
        assert(
          liveRegion && /added back/i.test(liveRegion.textContent),
          "DOM click on restore-free-gift announces restoration to aria-live region"
        );
      } finally {
        drawerEl.querySelector = origDrawerQs;
      }
    }

    // Clean up
    mockWindow.YL_PRODUCTS = null;
    storage.clear();
    YLCart.init({ force: true });

    // --- Lazy cart.css loader (ensureCartCss) ---
    {
      const headChildren = [];
      const linkListeners = new WeakMap();
      const origHead = mockDocument.head;
      const origCreate = mockDocument.createElement;
      const origDocQs = mockDocument.querySelector;
      const origGetById = mockDocument.getElementById;
      const origMatchMedia = mockWindow.matchMedia;
      const origEnsureCss = mockWindow.YL_ENSURE_CSS;
      const origLoc = mockWindow.location;
      mockDocument.getElementById = () => null;
      mockDocument.querySelector = () => null;
      mockWindow.location = {
        pathname: "/",
        search: "",
        hash: "",
        origin: "https://yallternativeliving.com"
      };
      mockWindow.matchMedia = () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {}
      });
      const mainMod = require("../assets/js/main.js");
      mainMod._resetState();
      mockWindow.YL_ENSURE_CSS = mainMod.ensureCss;
      const makeHead = () => ({
        children: headChildren,
        querySelector: (sel) => {
          if (sel === 'link[rel="stylesheet"][href="/assets/css/cart.css"]') {
            return (
              headChildren.find(
                (el) =>
                  el.tagName === "LINK" &&
                  el.rel === "stylesheet" &&
                  el.href === "/assets/css/cart.css"
              ) || null
            );
          }
          return null;
        },
        appendChild: (el) => {
          el.parentNode = mockDocument.head;
          headChildren.push(el);
          return el;
        },
        removeChild: (el) => {
          const idx = headChildren.indexOf(el);
          if (idx !== -1) headChildren.splice(idx, 1);
          el.parentNode = null;
          return el;
        }
      });
      try {
        mockDocument.head = makeHead();
        mockDocument.querySelector = () => null;
        mockDocument.createElement = (tag) => {
          const el = origCreate(tag);
          if (String(tag).toLowerCase() === "link") {
            const map = {};
            linkListeners.set(el, map);
            el.addEventListener = (type, fn) => {
              (map[type] = map[type] || []).push(fn);
            };
          }
          return el;
        };

        // 1. Error fallback settles cleanly and removes failed <link> so next call can retry
        const pErr1 = YLCart.ensureCartCss();
        const pErr2 = YLCart.ensureCartCss();
        assert(pErr1 === pErr2, "ensureCartCss deduplicates concurrent calls while loading");
        eq(headChildren.length, 1, "ensureCartCss injects a single <link> element");
        const failedLink = headChildren[0];
        eq(failedLink.href, "/assets/css/cart.css", "injected <link> targets /assets/css/cart.css");
        (linkListeners.get(failedLink).error || []).forEach((fn) => fn());
        await pErr1;
        eq(headChildren.length, 0, "failed cart.css <link> is removed on error so retries work");

        // 2. Retry after error injects fresh <link> and resolves on load
        const pLoad = YLCart.ensureCartCss();
        eq(headChildren.length, 1, "retry after error injects a fresh <link>");
        const loadedLink = headChildren[0];
        (linkListeners.get(loadedLink).load || []).forEach((fn) => fn());
        await pLoad;
        eq(
          loadedLink.dataset.ylLoaded,
          "true",
          "loaded <link> is marked dataset.ylLoaded = 'true'"
        );

        // 3. Subsequent calls reuse the loaded stylesheet without injecting another <link>
        await YLCart.ensureCartCss();
        eq(headChildren.length, 1, "subsequent ensureCartCss calls do not inject duplicate <link>");
      } finally {
        mockDocument.head = origHead;
        mockDocument.createElement = origCreate;
        mockDocument.querySelector = origDocQs;
        mockDocument.getElementById = origGetById;
        mockWindow.matchMedia = origMatchMedia;
        mockWindow.YL_ENSURE_CSS = origEnsureCss;
        mockWindow.location = origLoc;
      }

      // 4. Static contract: zero HTML files eagerly link cart.css, and sw.js excludes it from ASSETS_TO_CACHE
      const fs = require("fs");
      const path = require("path");
      const rootDir = path.resolve(__dirname, "..");
      const htmlFiles = [
        ...fs
          .readdirSync(rootDir)
          .filter((f) => f.endsWith(".html"))
          .map((f) => path.join(rootDir, f)),
        ...fs
          .readdirSync(path.join(rootDir, "products"))
          .filter((f) => f.endsWith(".html"))
          .map((f) => path.join(rootDir, "products", f))
      ];
      const eagerCartCssHtml = htmlFiles.filter((f) =>
        /<link\b[^>]*rel=["']stylesheet["'][^>]*cart\.css/i.test(fs.readFileSync(f, "utf8"))
      );
      eq(
        eagerCartCssHtml.length,
        0,
        "zero storefront HTML files include an eager <link rel='stylesheet' ... cart.css>"
      );
      const swSrc = fs.readFileSync(path.join(rootDir, "sw.js"), "utf8");
      const swCacheBlock =
        (swSrc.match(/const ASSETS_TO_CACHE\s*=\s*\[([\s\S]*?)\];/) || [])[1] || "";
      assert(
        !swCacheBlock.includes("/assets/css/cart.css"),
        "sw.js excludes /assets/css/cart.css from ASSETS_TO_CACHE"
      );
      assert(
        !swCacheBlock.includes("/assets/js/events-data.js"),
        "sw.js excludes /assets/js/events-data.js from ASSETS_TO_CACHE"
      );
    }

    // ------------------------------------------------------------------
    // Lazy-loaded events-data.js + event-time-utils.js for cart drawer & active pickup validation
    // ------------------------------------------------------------------
    {
      const origEvents = mockWindow.YL_EVENTS;
      const origEventTimeUtils = mockWindow.YL_EVENT_TIME_UTILS;
      const origEventOver = mockWindow.YL_EVENT_OVER;
      const origHead = mockDocument.head;
      const origCreate = mockDocument.createElement;
      const origDocQs = mockDocument.querySelector;
      const appendedScripts = [];
      const eventTimeUtilsMod = require(path.join(__dirname, "../assets/js/event-time-utils.js"));
      try {
        // Settle any pending events-data or event-time-utils scripts appended by an earlier test
        (mockDocument.body.children || []).slice().forEach((el) => {
          if (
            el &&
            (el.src === "/assets/js/events-data.js?v=2.0" ||
              el.src === "/assets/js/event-time-utils.js?v=2.0") &&
            typeof el.onerror === "function"
          ) {
            el.onerror(new Error("reset"));
          }
        });
        await new Promise((r) => setTimeout(r, 0));
        delete mockWindow.YL_EVENTS;
        delete mockWindow.YL_EVENT_TIME_UTILS;
        delete mockWindow.YL_EVENT_OVER;
        mockDocument.head = {
          querySelector: () => null,
          appendChild: (el) => {
            appendedScripts.push(el);
            if (el.src === "/assets/js/events-data.js?v=2.0") {
              queueMicrotask(() => {
                mockWindow.YL_EVENTS = {
                  upcoming: [
                    {
                      id: "ended-past-market",
                      name: "Expired Market",
                      date: "2020-01-01",
                      dateLabel: "Jan 1 · 10am–4pm"
                    }
                  ]
                };
                if (typeof el.onload === "function") el.onload();
              });
            } else if (el.src === "/assets/js/event-time-utils.js?v=2.0") {
              queueMicrotask(() => {
                mockWindow.YL_EVENT_TIME_UTILS = eventTimeUtilsMod;
                if (typeof el.onload === "function") el.onload();
              });
            }
            return el;
          }
        };
        mockDocument.querySelector = () => null;
        mockDocument.createElement = (tag) => {
          const el = origCreate.call(mockDocument, tag);
          el.parentNode = { removeChild: () => {} };
          return el;
        };

        // 1. Persisted isPickup=true on a non-event page lazy-loads events-data.js and event-time-utils.js in parallel and clears expired pickup in memory without mutating storage on passive load
        storage.clear();
        storage.set("yl_cart_is_pickup", "true");
        storage.set("yl_cart_pickup_market", "Expired Market — Jan 1");
        YLCart.init({ force: true });
        await new Promise((r) => setTimeout(r, 10));
        assert(
          appendedScripts.some((s) => s.src === "/assets/js/events-data.js?v=2.0"),
          "init() with persisted isPickup=true lazy-loads /assets/js/events-data.js?v=2.0"
        );
        assert(
          appendedScripts.some((s) => s.src === "/assets/js/event-time-utils.js?v=2.0"),
          "init() with persisted isPickup=true lazy-loads /assets/js/event-time-utils.js?v=2.0"
        );
        eq(
          storage.get("yl_cart_is_pickup"),
          "true",
          "passive init() does not mutate yl_cart_is_pickup in localStorage (matches load())"
        );
        YLCart.addItem({ id: "salve-ok", name: "Salve OK", price: 20, qty: 1 });
        eq(
          storage.get("yl_cart_is_pickup"),
          undefined,
          "expired pickup flag cleared in memory and persisted on next cart save"
        );
        eq(
          storage.get("yl_cart_pickup_market"),
          undefined,
          "expired pickup market cleared in memory and persisted on next cart save"
        );

        // 2. whenDrawerReady() lazy-loads events-data.js?v=2.0 and event-time-utils.js?v=2.0 when absent and handles network failure gracefully
        delete mockWindow.YL_EVENTS;
        delete mockWindow.YL_EVENT_TIME_UTILS;
        delete mockWindow.YL_EVENT_OVER;
        appendedScripts.length = 0;
        mockDocument.head = {
          querySelector: () => null,
          appendChild: (el) => {
            appendedScripts.push(el);
            if (
              el.src === "/assets/js/events-data.js?v=2.0" ||
              el.src === "/assets/js/event-time-utils.js?v=2.0"
            ) {
              if (typeof el.onerror === "function") el.onerror(new Error("offline"));
            }
            return el;
          }
        };
        const drawer = await YLCart.whenDrawerReady();
        assert(drawer, "whenDrawerReady() still resolves drawer when events-data.js fails to load");
        assert(
          appendedScripts.some((s) => s.src === "/assets/js/events-data.js?v=2.0"),
          "whenDrawerReady() attempts to lazy-load /assets/js/events-data.js?v=2.0"
        );
        assert(
          appendedScripts.some((s) => s.src === "/assets/js/event-time-utils.js?v=2.0"),
          "whenDrawerReady() attempts to lazy-load /assets/js/event-time-utils.js?v=2.0"
        );
      } finally {
        if (origEvents === undefined) delete mockWindow.YL_EVENTS;
        else mockWindow.YL_EVENTS = origEvents;
        if (origEventTimeUtils === undefined) delete mockWindow.YL_EVENT_TIME_UTILS;
        else mockWindow.YL_EVENT_TIME_UTILS = origEventTimeUtils;
        if (origEventOver === undefined) delete mockWindow.YL_EVENT_OVER;
        else mockWindow.YL_EVENT_OVER = origEventOver;
        mockDocument.head = origHead;
        mockDocument.createElement = origCreate;
        mockDocument.querySelector = origDocQs;
        storage.clear();
        YLCart.init({ force: true });
      }
    }

    /* =========================================================================
       Batch 50: Stackable Alt-Points loyalty rewards + red-team #5 hardening
       ========================================================================= */
    {
      storage.clear();
      mockWindow.YL_CONTENT = {
        site: {
          enablePromoCodes: true,
          freeShippingThreshold: 40,
          shippingCost: 6,
          loyalty: { enabled: true, name: "Alt-Points", singular: "Alt-Point", pointsPerDollar: 1 }
        }
      };
      mockWindow.YL_PRODUCTS = [
        { id: "soap-bar", name: "Goat Milk Soap Bar", price: 16, stock: 10 },
        { id: "tallow-balm", name: "Whipped Tallow Balm", price: 20, stock: 10 }
      ];
      YLCart.init({ force: true });
      YLCart.addItem({ id: "soap-bar", name: "Goat Milk Soap Bar", price: 16, qty: 2 });
      YLCart.addItem({ id: "tallow-balm", name: "Whipped Tallow Balm", price: 20, qty: 1 });

      YLCart.applyPromoCode({
        valid: true,
        code: "WELCOME15",
        kind: "percent",
        percentOff: 15,
        minimumAmountCents: 0
      });
      eq(
        YLCart.applyLoyaltyReward({ valid: true, code: "ALT-5A9K", amountOffCents: 500 }),
        true,
        "applyLoyaltyReward accepts first $5 reward alongside promo"
      );
      eq(
        YLCart.applyLoyaltyReward({ valid: true, code: "ALT-8M2P", amountOffCents: 500 }),
        true,
        "applyLoyaltyReward stacks second $5 reward"
      );
      // Duplicate code in appliedLoyaltyRewards updates in place
      YLCart.applyLoyaltyReward({ valid: true, code: "alt-5a9k", amountOffCents: 500 });

      let footHTML = drawerFootHTML();
      assert(
        footHTML.includes("Promo code (WELCOME15)") && footHTML.includes("-$7.80"),
        "drawer shows marketing promo discount line (-$7.80)"
      );
      assert(
        footHTML.includes("Alt-Points rewards (2)") &&
          (footHTML.includes("-$10.00") || footHTML.includes("-$10<")),
        "drawer shows stacked Alt-Points rewards line (-$10)"
      );
      assert(footHTML.includes("$34.20"), "drawer shows stacked estimated total ($34.20)");

      // Red-team #5a: dedupe when the same code sits in BOTH appliedPromo and appliedLoyaltyRewards
      YLCart.applyPromoCode({
        valid: true,
        code: "ALT-5A9K",
        kind: "amount",
        amountOffCents: 500,
        minimumAmountCents: 0
      });
      footHTML = drawerFootHTML();
      assert(
        footHTML.includes("$42.00") || footHTML.includes("$42<"),
        "duplicate code in appliedPromo and appliedLoyaltyRewards is never double-counted ($52 - $5 - $5 = $42)"
      );

      // Red-team #5b: checkout payload preserves orderNote (param 8) AND loyaltyRewardCodes (param 9)
      const cartCheckout = require("../assets/js/cart-checkout.js");
      const payload = cartCheckout.toCheckoutPayload(
        [{ id: "soap-bar", qty: 2 }],
        "",
        [],
        false,
        "",
        "WELCOME15",
        null,
        null,
        "Leave on porch",
        ["ALT-5A9K", "ALT-8M2P"]
      );
      eq(payload.order_note, "Leave on porch", "toCheckoutPayload preserves param 8 order_note");
      eq(
        payload.loyalty_reward_codes,
        ["ALT-5A9K", "ALT-8M2P"],
        "toCheckoutPayload sends param 9 loyalty_reward_codes"
      );

      // Red-team #5c: buy-now reconcileCheckoutRefusal removes ONLY the rejected loyalty reward
      const buyNow = require("../assets/js/buy-now.js");
      const stateRef = {
        appliedPromo: { code: "WELCOME15", valid: true, kind: "percent", percentOff: 15 },
        appliedLoyaltyRewards: [
          { code: "ALT-5A9K", amountOffCents: 500, valid: true },
          { code: "ALT-8M2P", amountOffCents: 500, valid: true }
        ],
        loyaltyLoadError: "",
        promoError: "",
        promoOpen: false
      };
      const bnCtx = {
        state: stateRef,
        save: () => {},
        track: () => {},
        tr: (_k, _p, fb) => fb,
        promoReasonClass: (r) => r,
        isFatalPromoReason: () => true,
        promoCopy: (r) => "Rejected: " + r
      };
      const errObj = buyNow.classifyCheckoutRefusal(
        { status: 400 },
        { promo: { code: "ALT-8M2P", applied: false, reason: "expired" } },
        bnCtx
      );
      buyNow.reconcileCheckoutRefusal(errObj, bnCtx);
      eq(
        stateRef.appliedPromo && stateRef.appliedPromo.code,
        "WELCOME15",
        "rejecting a stacked loyalty reward leaves appliedPromo intact"
      );
      eq(
        stateRef.appliedLoyaltyRewards.map((r) => r.code),
        ["ALT-5A9K"],
        "rejecting a stacked loyalty reward removes ONLY the matching code"
      );

      // Inline Subscribe & Save + Mixed-Cart Checkout
      const cartSub = require("../assets/js/cart-subscribe.js");
      assert(
        cartSub.isSubscribableItem({ id: "salve-1", category: "salves", price: 24 }),
        "salves item is subscribable"
      );
      assert(
        cartSub.isSubscribableItem({ id: "soak-1", category: "soaks", price: 16 }),
        "soaks item is subscribable"
      );
      assert(
        !cartSub.isSubscribableItem({ id: "tee-1", category: "merch", price: 28 }),
        "merch item is not subscribable"
      );
      assert(
        !cartSub.isSubscribableItem({
          id: "gc-1",
          category: "salves",
          isGiftCard: true,
          price: 50
        }),
        "gift card is not subscribable"
      );
      assert(
        !cartSub.isSubscribableItem({
          id: "salve-2",
          category: "salves",
          soldOut: true,
          price: 24
        }),
        "sold-out item is not subscribable"
      );
      eq(cartSub.computeUnitDollars(24), 21.6, "10% off $24 is $21.60");
      eq(cartSub.computeUnitDollars(0.4), 0.5, "minimum subscription unit price is $0.50");
      eq(cartSub.normalizeInterval("every-60-days"), "every-60-days", "valid cadence preserved");
      eq(
        cartSub.normalizeInterval("every-999-days"),
        "every-30-days",
        "invalid cadence falls back to every-30-days"
      );
      const noConflict = cartSub.subscriptionConflict({ isPickup: false, items: [] });
      eq(noConflict.blocked, false, "no conflict when neither pickup nor gift card is present");
      eq(noConflict.hasGiftCard, false, "no conflict flags hasGiftCard false");
      eq(noConflict.hasPickup, false, "no conflict flags hasPickup false");
      eq(noConflict.reason, "", "no conflict has empty reason");
      const pickupConflict = cartSub.subscriptionConflict({ isPickup: true, items: [] });
      eq(pickupConflict.blocked, true, "pickup conflict blocks subscription");
      eq(pickupConflict.hasPickup, true, "pickup conflict flags hasPickup");
      const gcConflict = cartSub.subscriptionConflict({
        isPickup: false,
        items: [{ id: "yallternative-gift-card" }]
      });
      eq(gcConflict.blocked, true, "gift card conflict blocks subscription");
      eq(gcConflict.hasGiftCard, true, "gift card conflict flags hasGiftCard");
      const bothConflict = cartSub.subscriptionConflict({
        isPickup: true,
        items: [{ id: "yallternative-gift-card" }]
      });
      eq(bothConflict.blocked, true, "combined gift card + pickup conflict blocks subscription");
      eq(bothConflict.hasGiftCard, true, "combined conflict flags hasGiftCard");
      eq(bothConflict.hasPickup, true, "combined conflict flags hasPickup");
      assert(
        bothConflict.reason.includes("local market pickup or gift cards"),
        "combined conflict reason mentions both local market pickup and gift cards"
      );
      eq(
        cartSub.subscriptionSavings([
          { price: 24, qty: 1, subscribe: true },
          { price: 28, qty: 1, subscribe: false }
        ]),
        2.4,
        "subscriptionSavings computes 10% savings across subscribed lines only"
      );

      // cart-subscribe.js DOM & HTML renderers (ensureCss, renderPriceHTML,
      // renderLineControl, renderScheduleNote, renderSavingsRow, renderPickupHelper)
      {
        const escapeHtmlFn = (s) =>
          String(s ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
        const trFn = (_k, varsOrFb, fb) => (fb !== undefined ? fb : varsOrFb);
        const moneyFn = (n) => "$" + Number(n).toFixed(2);

        // 1) ensureCss: delegates to YL_ENSURE_CSS when present, otherwise injects <link> once
        const prevEnsureCss = mockWindow.YL_ENSURE_CSS;
        const prevHead = mockDocument.head;
        const prevDocQuerySelector = mockDocument.querySelector;
        try {
          const delegatedHrefs = [];
          mockWindow.YL_ENSURE_CSS = (href) => delegatedHrefs.push(href);
          cartSub.ensureCss();
          eq(
            delegatedHrefs,
            ["/assets/css/cart-subscribe.css"],
            "ensureCss delegates to window.YL_ENSURE_CSS when available"
          );

          delete mockWindow.YL_ENSURE_CSS;
          const fakeHead = createEl("head");
          mockDocument.head = fakeHead;
          mockDocument.querySelector = (sel) =>
            fakeHead.children.find(
              (c) =>
                sel.includes("cart-subscribe.css") &&
                String(c.href || "").includes("cart-subscribe.css")
            ) || null;
          cartSub.ensureCss();
          eq(fakeHead.children.length, 1, "ensureCss injects <link> into document.head");
          eq(fakeHead.children[0].rel, "stylesheet", "injected link has rel=stylesheet");
          eq(
            fakeHead.children[0].href,
            "/assets/css/cart-subscribe.css",
            "injected link points to /assets/css/cart-subscribe.css"
          );
          cartSub.ensureCss();
          eq(
            fakeHead.children.length,
            1,
            "ensureCss does not duplicate <link> when stylesheet is already present"
          );
        } finally {
          if (prevEnsureCss === undefined) delete mockWindow.YL_ENSURE_CSS;
          else mockWindow.YL_ENSURE_CSS = prevEnsureCss;
          if (prevHead === undefined) delete mockDocument.head;
          else mockDocument.head = prevHead;
          if (prevDocQuerySelector === undefined) delete mockDocument.querySelector;
          else mockDocument.querySelector = prevDocQuerySelector;
        }

        // 2) renderPriceHTML: single-qty and multi-qty
        const singlePriceHtml = cartSub.renderPriceHTML(
          { qty: 1 },
          24,
          21.6,
          moneyFn,
          escapeHtmlFn,
          trFn
        );
        assert(
          singlePriceHtml.includes('<s class="yl-cart-price-strike">$24.00</s>') &&
            singlePriceHtml.includes('<span class="yl-cart-line-total">$21.60</span>') &&
            singlePriceHtml.includes('<span class="yl-cart-sub-save-pill">Save 10%</span>') &&
            !singlePriceHtml.includes("yl-cart-unit-price"),
          "renderPriceHTML renders struck-through base, discounted total, save pill, and omits unit price for qty=1"
        );
        const multiPriceHtml = cartSub.renderPriceHTML(
          { qty: 3 },
          24,
          21.6,
          moneyFn,
          escapeHtmlFn,
          trFn
        );
        assert(
          multiPriceHtml.includes('<s class="yl-cart-price-strike">$72.00</s>') &&
            multiPriceHtml.includes('<span class="yl-cart-line-total">$64.80</span>') &&
            multiPriceHtml.includes('<span class="yl-cart-unit-price">$21.60 ea</span>'),
          "renderPriceHTML multiplies totals and renders per-unit price for qty > 1"
        );

        // 3) renderLineControl: ineligible, inactive, multi-qty inactive, active, and conflicts
        const subCatalog = {
          products: [
            { id: "salve-1", name: "Healing Salve", category: "salves", price: 24, stock: 5 },
            { id: "tee-1", name: "Band Tee", category: "merch", price: 28, stock: 5 }
          ]
        };
        const subCtx = { getCatalog: () => subCatalog };
        eq(
          cartSub.renderLineControl(
            { id: "tee-1", name: "Band Tee", category: "merch", price: 28, qty: 1 },
            "tee-1",
            { items: [], isPickup: false },
            subCtx,
            escapeHtmlFn,
            trFn,
            moneyFn
          ),
          "",
          "renderLineControl returns empty string for ineligible merch item"
        );

        const inactiveHtml = cartSub.renderLineControl(
          { id: "salve-1", name: "Healing Salve", category: "salves", price: 24, qty: 2 },
          "salve-1|2 oz",
          { items: [], isPickup: false },
          subCtx,
          escapeHtmlFn,
          trFn,
          moneyFn
        );
        assert(
          inactiveHtml.includes('class="yl-cart-sub-upgrade"') &&
            inactiveHtml.includes('data-cart-action="toggle-subscribe"') &&
            inactiveHtml.includes('data-key="salve-1|2 oz"') &&
            inactiveHtml.includes('aria-pressed="false"') &&
            inactiveHtml.includes("$43.20") &&
            !inactiveHtml.includes(" disabled") &&
            !inactiveHtml.includes("yl-cart-sub-helper"),
          "renderLineControl renders enabled upgrade button with multi-qty discounted price when inactive"
        );

        const activeHtml = cartSub.renderLineControl(
          {
            id: "salve-1",
            name: "Healing Salve",
            category: "salves",
            price: 24,
            qty: 1,
            subscribe: true
          },
          "salve-1|2 oz",
          {
            items: [{ id: "salve-1", subscribe: true }],
            isPickup: false,
            subscribeInterval: "every-60-days"
          },
          subCtx,
          escapeHtmlFn,
          trFn,
          moneyFn
        );
        assert(
          activeHtml.includes('role="switch"') &&
            activeHtml.includes('aria-checked="true"') &&
            activeHtml.includes('data-cart-action="toggle-subscribe"') &&
            activeHtml.includes('data-cart-action="subscribe-interval"') &&
            activeHtml.includes('<option value="every-60-days" selected>Every 60 days</option>'),
          "renderLineControl renders active switch and cadence select with current interval selected"
        );

        const conflictPickupHtml = cartSub.renderLineControl(
          { id: "salve-1", name: "Healing Salve", category: "salves", price: 24, qty: 1 },
          "salve-1|2 oz",
          { items: [], isPickup: true },
          subCtx,
          escapeHtmlFn,
          trFn,
          moneyFn
        );
        assert(
          conflictPickupHtml.includes('disabled aria-describedby="yl-sub-help-salve-1_2_oz"') &&
            conflictPickupHtml.includes(
              '<p class="yl-cart-sub-helper" id="yl-sub-help-salve-1_2_oz">'
            ) &&
            conflictPickupHtml.includes("local market pickup"),
          "renderLineControl disables upgrade button with aria-describedby helper on pickup conflict"
        );

        const conflictGcActiveHtml = cartSub.renderLineControl(
          {
            id: "salve-1",
            name: "Healing Salve",
            category: "salves",
            price: 24,
            qty: 1,
            subscribe: true
          },
          "salve-1",
          {
            items: [{ id: "salve-1", subscribe: true }, { id: "yallternative-gift-card" }],
            isPickup: true
          },
          subCtx,
          escapeHtmlFn,
          trFn,
          moneyFn
        );
        assert(
          !conflictGcActiveHtml.includes('role="switch"') &&
            conflictGcActiveHtml.includes('disabled aria-describedby="yl-sub-help-salve-1"') &&
            conflictGcActiveHtml.includes("local market pickup or gift cards"),
          "renderLineControl falls back to disabled upgrade button with combined conflict reason when gift card is present"
        );

        // 4) renderScheduleNote
        eq(
          cartSub.renderScheduleNote({ items: [{ id: "salve-1" }] }, escapeHtmlFn, trFn),
          "",
          "renderScheduleNote returns empty string when no subscribed items exist"
        );
        assert(
          cartSub
            .renderScheduleNote({ items: [{ id: "salve-1", subscribe: true }] }, escapeHtmlFn, trFn)
            .includes(
              '<p class="yl-cart-sub-schedule-note">Subscribed items share one delivery schedule.</p>'
            ),
          "renderScheduleNote renders shared schedule note when subscribed items exist"
        );

        // 5) renderSavingsRow
        eq(
          cartSub.renderSavingsRow(0, escapeHtmlFn, trFn, moneyFn),
          "",
          "renderSavingsRow returns empty string for 0 savings"
        );
        eq(
          cartSub.renderSavingsRow(-2, escapeHtmlFn, trFn, moneyFn),
          "",
          "renderSavingsRow returns empty string for negative savings"
        );
        assert(
          cartSub
            .renderSavingsRow(2.4, escapeHtmlFn, trFn, moneyFn)
            .includes("yl-cart-sub-savings-line") &&
            cartSub.renderSavingsRow(2.4, escapeHtmlFn, trFn, moneyFn).includes("-$2.40"),
          "renderSavingsRow renders formatted discount row for positive savings"
        );

        // 6) renderPickupHelper
        eq(
          cartSub.renderPickupHelper({ items: [{ id: "salve-1" }] }, escapeHtmlFn, trFn),
          "",
          "renderPickupHelper returns empty string when no subscribed items exist"
        );
        const pickupHelperHtml = cartSub.renderPickupHelper(
          { items: [{ id: "salve-1", subscribe: true }] },
          escapeHtmlFn,
          trFn
        );
        assert(
          pickupHelperHtml.includes(
            '<p class="yl-cart-sub-helper" id="yl-cart-pickup-sub-note">'
          ) && pickupHelperHtml.includes("local market pickup"),
          "renderPickupHelper renders #yl-cart-pickup-sub-note when subscribed items exist"
        );
      }

      // toCheckoutPayload serializes subscribe flag and subscribeInterval when subscribed
      const subPayload = cartCheckout.toCheckoutPayload(
        [
          { id: "salve-1", qty: 1, subscribe: true },
          { id: "tee-1", qty: 1 }
        ],
        "",
        [],
        false,
        "",
        "",
        null,
        null,
        "",
        [],
        "every-60-days"
      );
      eq(subPayload.items[0].subscribe, true, "subscribed line includes subscribe: true");
      eq(subPayload.items[1].subscribe, undefined, "one-time line omits subscribe property");
      eq(
        subPayload.subscribeInterval,
        "every-60-days",
        "mixed-cart payload includes subscribeInterval"
      );
      eq(subPayload.intervalKey, "every-60-days", "mixed-cart payload includes intervalKey");

      const oneTimePayload = cartCheckout.toCheckoutPayload(
        [{ id: "tee-1", qty: 1 }],
        "",
        [],
        false,
        "",
        "",
        null,
        null,
        "",
        [],
        "every-60-days"
      );
      eq(
        oneTimePayload.subscribeInterval,
        undefined,
        "one-time-only payload omits subscribeInterval"
      );

      // cart.js state persistence, sanitizeStoredItems, load() pickup clearing,
      // toggleSubscribe, setSubscribeInterval, cart-drawer.js delegation & rendering
      const prevSubMod = mockWindow.YL_CART_SUBSCRIBE;
      const prevProductsForSub = mockWindow.YL_PRODUCTS;
      const prevEventsForSub = mockWindow.YL_EVENTS;
      const prevA11yDrawer = mockWindow.YL_A11yDrawer;
      try {
        mockWindow.YL_CART_SUBSCRIBE = cartSub;
        const subTestCatalog = {
          products: [
            { id: "salve-1", name: "Healing Salve", category: "salves", price: 24, stock: 5 },
            { id: "soak-1", name: "Epsom Soak", category: "soaks", price: 16, stock: 5 },
            { id: "tee-1", name: "Band Tee", category: "merch", price: 28, stock: 5 },
            {
              id: "yallternative-gift-card",
              name: "Gift Card",
              category: "gift-cards",
              isGiftCard: true,
              price: 50,
              stock: 99
            }
          ]
        };
        mockWindow.YL_PRODUCTS = subTestCatalog;
        mockWindow.YL_CATALOG = subTestCatalog.products;
        mockWindow.YL_EVENTS = {
          upcoming: [
            {
              id: "future-market",
              name: "Future Night Market",
              date: "2030-06-15",
              dateLabel: "Jun 15, 2030",
              location: "Landrum, SC"
            }
          ]
        };

        // sanitizeStoredItems strips subscribe from ineligible items and subscribe:false,
        // and load() clears isPickup & pickupMarket when subscribed items exist
        storage.clear();
        storage.set(
          "yl-cart-v1",
          JSON.stringify({
            v: 1,
            items: [
              {
                id: "salve-1",
                name: "Healing Salve",
                category: "salves",
                price: 24,
                qty: 1,
                subscribe: true
              },
              {
                id: "soak-1",
                name: "Epsom Soak",
                category: "soaks",
                price: 16,
                qty: 1,
                subscribe: false
              },
              {
                id: "tee-1",
                name: "Band Tee",
                category: "merch",
                price: 28,
                qty: 1,
                subscribe: true
              },
              {
                id: "custom-box",
                name: "Build-Your-Own Box",
                price: 30,
                qty: 1,
                boxProductIds: ["salve-1", "soak-1"],
                subscribe: true
              }
            ],
            subscribeInterval: "every-90-days"
          })
        );
        storage.set("yl_cart_is_pickup", "true");
        storage.set("yl_cart_pickup_market", "Future Night Market — Jun 15, 2030");
        YLCart.init({ force: true });

        const loadedItems = YLCart.items();
        const loadedSalve = loadedItems.find((i) => i.id === "salve-1");
        const loadedSoak = loadedItems.find((i) => i.id === "soak-1");
        const loadedTee = loadedItems.find((i) => i.id === "tee-1");
        const loadedBox = loadedItems.find((i) => i.id === "custom-box");
        eq(
          loadedSalve && loadedSalve.subscribe,
          true,
          "sanitizeStoredItems preserves subscribe:true on eligible salve"
        );
        eq(
          "subscribe" in (loadedSoak || {}),
          false,
          "sanitizeStoredItems removes subscribe:false property"
        );
        eq(
          "subscribe" in (loadedTee || {}),
          false,
          "sanitizeStoredItems strips subscribe:true from ineligible merch item"
        );
        eq(
          "subscribe" in (loadedBox || {}),
          false,
          "sanitizeStoredItems strips subscribe:true from custom-box"
        );

        const drawerElSub = mockDocument.body.children.find((el) => el.id === "yl-cart-drawer");
        const itemsElSub = drawerElSub.querySelector("#yl-cart-items");
        const liveRegionSub = mockDocument.body.children.find(
          (child) => child.getAttribute && child.getAttribute("aria-live") === "polite"
        );
        const subFootHTML = drawerFootHTML();
        const expectedSubTotal = (21.6 + 16 + 28 + (loadedBox ? loadedBox.price : 0)).toFixed(2);
        assert(
          subFootHTML.includes(`$${expectedSubTotal}`),
          `cart drawer subtotal applies 10% discount to subscribed line ($${expectedSubTotal})`
        );
        assert(
          subFootHTML.includes("yl-cart-sub-savings-line") && subFootHTML.includes("-$2.40"),
          "cart-drawer footer renders Subscribe & Save savings row"
        );
        assert(
          subFootHTML.includes(
            'id="yl-cart-pickup-checkbox" disabled aria-describedby="yl-cart-pickup-sub-note"'
          ) &&
            subFootHTML.includes('class="yl-cart-pickup-wrap is-disabled"') &&
            subFootHTML.includes('id="yl-cart-pickup-sub-note"'),
          "load() clears isPickup when subscribed items exist and drawer disables #yl-cart-pickup-checkbox with aria-describedby"
        );
        assert(
          itemsElSub.innerHTML.includes("yl-cart-line--sub") &&
            itemsElSub.innerHTML.includes("yl-cart-price-discount-row") &&
            itemsElSub.innerHTML.includes("yl-cart-sub-save-pill") &&
            itemsElSub.innerHTML.includes("yl-cart-sub-schedule-note"),
          "cart-drawer renders subscription line class, discounted price row, save pill, and shared schedule note"
        );

        const savedAfterReload = JSON.parse(storage.get("yl-cart-v1"));
        eq(
          savedAfterReload.subscribeInterval,
          "every-90-days",
          "subscribeInterval persists in yl-cart-v1"
        );
        eq(
          savedAfterReload.items[0].subscribe,
          true,
          "line subscribe boolean persists in yl-cart-v1"
        );

        // Spy on focus restoration for toggleSubscribe and setSubscribeInterval
        const focusRestores = [];
        const realA11yDrawer = require("../assets/js/modules/a11y-drawer.js");
        mockWindow.YL_A11yDrawer = Object.assign({}, realA11yDrawer, {
          restoreActionFocus: (container, key, action, fallbackMap, memberId) => {
            focusRestores.push({ key, action });
            return realA11yDrawer.restoreActionFocus(container, key, action, fallbackMap, memberId);
          }
        });

        const fireDrawerEv = (type, target) => {
          (drawerElSub._listeners[type] || [])
            .slice()
            .forEach((fn) =>
              fn({ type, target, preventDefault: () => {}, stopPropagation: () => {} })
            );
        };

        // Delegated change on subscribe-interval calls setSubscribeInterval
        const salveKeySub = YLCart.lineKey(loadedSalve);
        const fakeIntervalSelect = {
          value: "every-60-days",
          getAttribute: (a) =>
            a === "data-key" ? salveKeySub : a === "data-cart-action" ? "subscribe-interval" : null,
          closest: (s) =>
            s === '[data-cart-action="subscribe-interval"]' ? fakeIntervalSelect : null
        };
        fireDrawerEv("change", fakeIntervalSelect);
        eq(
          JSON.parse(storage.get("yl-cart-v1")).subscribeInterval,
          "every-60-days",
          "delegated subscribe-interval change persists new interval"
        );
        eq(
          focusRestores[focusRestores.length - 1],
          { key: salveKeySub, action: "subscribe-interval" },
          "setSubscribeInterval restores focus to subscribe-interval control"
        );
        assert(
          liveRegionSub &&
            liveRegionSub.textContent.includes(
              "Delivery schedule updated to Every 60 days for all subscribed items."
            ),
          "setSubscribeInterval announces schedule update to live region"
        );

        // No-op when setting same interval
        const focusCountBeforeNoop = focusRestores.length;
        if (liveRegionSub) liveRegionSub.textContent = "";
        fireDrawerEv("change", fakeIntervalSelect);
        eq(
          focusRestores.length,
          focusCountBeforeNoop,
          "setSubscribeInterval is a no-op when interval is unchanged"
        );
        eq(
          liveRegionSub ? liveRegionSub.textContent : "",
          "",
          "setSubscribeInterval does not re-announce when interval is unchanged"
        );

        // Delegated click on toggle-subscribe turns subscription OFF
        const fakeToggleSalve = {
          getAttribute: (a) =>
            a === "data-key" ? salveKeySub : a === "data-cart-action" ? "toggle-subscribe" : null,
          closest: (s) => (s === "[data-cart-action]" ? fakeToggleSalve : null)
        };
        fireDrawerEv("click", fakeToggleSalve);
        eq(
          YLCart.items().find((i) => i.id === "salve-1").subscribe,
          undefined,
          "delegated toggle-subscribe click turns subscription off"
        );
        eq(
          focusRestores[focusRestores.length - 1],
          { key: salveKeySub, action: "toggle-subscribe" },
          "toggleSubscribe restores focus to toggle-subscribe button when turning off"
        );
        assert(
          liveRegionSub &&
            liveRegionSub.textContent.includes("Healing Salve switched to one-time purchase."),
          "toggleSubscribe announces switch to one-time purchase"
        );
        assert(
          !drawerFootHTML().includes('id="yl-cart-pickup-checkbox" disabled'),
          "turning off last subscription re-enables #yl-cart-pickup-checkbox"
        );

        // Delegated click on toggle-subscribe turns subscription ON for soak-1
        const soakKeySub = YLCart.lineKey(loadedSoak);
        const fakeToggleSoak = {
          getAttribute: (a) =>
            a === "data-key" ? soakKeySub : a === "data-cart-action" ? "toggle-subscribe" : null,
          closest: (s) => (s === "[data-cart-action]" ? fakeToggleSoak : null)
        };
        fireDrawerEv("click", fakeToggleSoak);
        eq(
          YLCart.items().find((i) => i.id === "soak-1").subscribe,
          true,
          "delegated toggle-subscribe click turns subscription on for eligible item"
        );
        eq(
          focusRestores[focusRestores.length - 1],
          { key: soakKeySub, action: "toggle-subscribe" },
          "toggleSubscribe restores focus to toggle-subscribe control when turning on"
        );
        assert(
          liveRegionSub &&
            liveRegionSub.textContent.includes(
              "Epsom Soak switched to Subscribe & Save 10%, Every 60 days."
            ),
          "toggleSubscribe announces switch to Subscribe & Save with active cadence"
        );

        // Delegated click on ineligible merch item does not subscribe it
        const teeKeySub = YLCart.lineKey(loadedTee);
        const fakeToggleTee = {
          getAttribute: (a) =>
            a === "data-key" ? teeKeySub : a === "data-cart-action" ? "toggle-subscribe" : null,
          closest: (s) => (s === "[data-cart-action]" ? fakeToggleTee : null)
        };
        fireDrawerEv("click", fakeToggleTee);
        eq(
          YLCart.items().find((i) => i.id === "tee-1").subscribe,
          undefined,
          "toggleSubscribe ignores ineligible merch items"
        );

        // Conflict blocking: pickup blocks toggleSubscribe and announces conflict
        fireDrawerEv("click", fakeToggleSoak); // turn soak off first
        storage.set("yl_cart_is_pickup", "true");
        YLCart.init({ force: true });
        if (liveRegionSub) liveRegionSub.textContent = "";
        fireDrawerEv("click", fakeToggleSoak);
        eq(
          YLCart.items().find((i) => i.id === "soak-1").subscribe,
          undefined,
          "toggleSubscribe blocks enabling subscription when local pickup is active"
        );
        assert(
          liveRegionSub && liveRegionSub.textContent.includes("local market pickup"),
          "toggleSubscribe announces pickup conflict reason to live region"
        );

        // Adding a gift card clears subscribe on existing items and blocks toggleSubscribe
        storage.set("yl_cart_is_pickup", "false");
        YLCart.init({ force: true });
        fireDrawerEv("click", fakeToggleSoak);
        eq(
          YLCart.items().find((i) => i.id === "soak-1").subscribe,
          true,
          "soak re-subscribed before gift card addition"
        );
        YLCart.add({
          id: "yallternative-gift-card",
          name: "Gift Card",
          category: "gift-cards",
          isGiftCard: true,
          price: 50
        });
        const savedAfterGc = JSON.parse(storage.get("yl-cart-v1"));
        eq(
          savedAfterGc.items.some((it) => it.subscribe),
          false,
          "adding a gift card clears subscribe on existing lines"
        );
        if (liveRegionSub) liveRegionSub.textContent = "";
        fireDrawerEv("click", fakeToggleSoak);
        eq(
          YLCart.items().find((i) => i.id === "soak-1").subscribe,
          undefined,
          "toggleSubscribe blocks enabling subscription when gift card is in cart"
        );
        assert(
          liveRegionSub && liveRegionSub.textContent.includes("gift card"),
          "toggleSubscribe announces gift card conflict reason to live region"
        );

        // cart-checkout.js: syncCartExpressCheckout unmounts express checkout when subscribed
        const prevExpressMod = mockWindow.YL_EXPRESS_CHECKOUT;
        const prevContentForSub = mockWindow.YL_CONTENT;
        const prevFetchForSub = global.fetch;
        try {
          const exCalls = [];
          mockWindow.YL_EXPRESS_CHECKOUT = {
            syncPdp: () => exCalls.push("syncPdp"),
            unmount: (target) => exCalls.push(`unmount:${target}`),
            unmountCart: () => exCalls.push("unmountCart"),
            syncCart: () => exCalls.push("syncCart")
          };
          cartCheckout.syncCartExpressCheckout({
            state: { items: [{ id: "salve-1", qty: 1, subscribe: true }] },
            getExpressCtx: () => ({ totalDue: 21.6 }),
            isDrawerOpen: () => true
          });
          assert(
            exCalls.includes("unmount:cart") &&
              exCalls.includes("unmountCart") &&
              !exCalls.includes("syncCart"),
            "syncCartExpressCheckout unmounts express checkout and skips syncCart when any item is subscribed"
          );

          // cart-checkout.js: checkout() routes subscribed cart to /api/subscribe-checkout
          // and omits uiMode: "embedded" even when stripePublishableKey is configured
          mockWindow.YL_CONTENT = {
            site: { loyaltyPointsPerDollar: 1, stripePublishableKey: "pk_test_1234567890" }
          };
          const checkoutReqs = [];
          global.fetch = (url, opts) => {
            checkoutReqs.push({
              url,
              body: opts && opts.body ? JSON.parse(opts.body) : null
            });
            return Promise.resolve({
              ok: true,
              status: 200,
              json: async () => ({ ok: true, url: "https://checkout.stripe.com/c/pay/cs_sub_1" })
            });
          };
          const makeCheckoutCtx = (items) => ({
            state: {
              items,
              isPickup: false,
              pickupMarket: "",
              appliedGiftCards: [],
              appliedPromo: null,
              appliedLoyaltyRewards: [],
              isGiftOrder: false,
              giftMessage: "",
              giftWrap: false,
              hidePrices: true,
              orderNote: "",
              freeGiftId: "",
              declineFreeGift: false,
              subscribeInterval: "every-60-days"
            },
            checkoutUrl: "/api/checkout",
            isCheckoutBusy: () => false,
            setCheckoutStarting: () => {},
            clearRedirectGuard: () => {},
            syncCheckoutButton: () => {},
            clearCheckoutError: () => {},
            settleCheckout: () => {},
            render: () => {},
            showCheckoutError: () => {},
            genericCheckoutError: () => "Checkout failed",
            track: () => {},
            totalCount: (list) => list.reduce((s, it) => s + (it.qty || 1), 0),
            subtotal: (list) => list.reduce((s, it) => s + (it.price || 0) * (it.qty || 1), 0),
            physicalSubtotal: (list) =>
              list.reduce((s, it) => s + (it.price || 0) * (it.qty || 1), 0),
            freeGiftFor: () => null,
            selectedFreeGiftOption: () => null,
            promoCodeToSend: () => null,
            buyingGiftCard: () => false,
            giftWrapConfig: () => null,
            loadModule: () => Promise.resolve({ finishCartCheckout: () => Promise.resolve() })
          });

          cartCheckout.checkout(
            makeCheckoutCtx([
              { id: "salve-1", price: 24, qty: 1, subscribe: true },
              { id: "tee-1", price: 28, qty: 1 }
            ])
          );
          await new Promise((r) => setTimeout(r, 0));
          eq(
            checkoutReqs[0] && checkoutReqs[0].url,
            "/api/subscribe-checkout",
            "checkout() routes mixed subscribed cart to /api/subscribe-checkout"
          );
          eq(
            checkoutReqs[0] && checkoutReqs[0].body && checkoutReqs[0].body.uiMode,
            undefined,
            "checkout() omits uiMode when hasSub is true even with stripePublishableKey"
          );
          eq(
            checkoutReqs[0] && checkoutReqs[0].body && checkoutReqs[0].body.subscribeInterval,
            "every-60-days",
            "checkout() includes subscribeInterval in /api/subscribe-checkout body"
          );

          cartCheckout.checkout(makeCheckoutCtx([{ id: "tee-1", price: 28, qty: 1 }]));
          await new Promise((r) => setTimeout(r, 0));
          eq(
            checkoutReqs[1] && checkoutReqs[1].url,
            "/api/checkout",
            "checkout() routes one-time-only cart to /api/checkout"
          );
          eq(
            checkoutReqs[1] && checkoutReqs[1].body && checkoutReqs[1].body.uiMode,
            "embedded",
            "checkout() sets uiMode: embedded for one-time cart when stripePublishableKey is set"
          );
        } finally {
          if (prevExpressMod === undefined) delete mockWindow.YL_EXPRESS_CHECKOUT;
          else mockWindow.YL_EXPRESS_CHECKOUT = prevExpressMod;
          mockWindow.YL_CONTENT = prevContentForSub;
          global.fetch = prevFetchForSub;
        }
      } finally {
        if (prevSubMod === undefined) delete mockWindow.YL_CART_SUBSCRIBE;
        else mockWindow.YL_CART_SUBSCRIBE = prevSubMod;
        if (prevProductsForSub === undefined) delete mockWindow.YL_PRODUCTS;
        else mockWindow.YL_PRODUCTS = prevProductsForSub;
        if (prevEventsForSub === undefined) delete mockWindow.YL_EVENTS;
        else mockWindow.YL_EVENTS = prevEventsForSub;
        if (prevA11yDrawer === undefined) delete mockWindow.YL_A11yDrawer;
        else mockWindow.YL_A11yDrawer = prevA11yDrawer;
      }

      storage.clear();
      YLCart.init({ force: true });
    }

    console.log(`\ncart.test.js: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  } catch (err) {
    console.error("Async cart test failure:", err);
    process.exit(1);
  }
})();
