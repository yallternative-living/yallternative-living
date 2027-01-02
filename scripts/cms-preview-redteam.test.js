/**
 * @fileoverview Adversarial Red-Team & Fuzzing Test Suite for Sveltia CMS Live Preview Templates.
 *
 * Tests the ProductPreview component under extreme and hostile inputs:
 * 1. Prototype pollution attacks (toString, valueOf, __proto__, constructor).
 * 2. Protocol injection and XSS schemes in media URLs (javascript:, vbscript:, data:text/html).
 * 3. Numerical fuzzing and boundary violations (negative prices, negative deltas, NaN, Infinity).
 * 4. Layout flood and memory overflow defenses (100+ images, 200+ ingredients, massive tag arrays).
 * 5. Type corruption (objects passed as strings, nulls, undefined, non-array collections).
 *
 * Run via: node scripts/cms-preview-redteam.test.js
 */

const assert = require("assert");

// Setup mock browser/Sveltia environment for Node execution
function createMockH() {
  return function h(type, props, ...children) {
    const flatChildren = children
      .flat(Infinity)
      .filter((c) => c !== null && c !== undefined && c !== false);
    return {
      type,
      props: props || {},
      children: flatChildren
    };
  };
}

function createMockClass() {
  return function createClass(spec) {
    function Component(props) {
      this.props = props || {};
      this.state =
        typeof spec.getInitialState === "function" ? spec.getInitialState.call(this) : {};
    }
    Component.prototype = Object.assign({}, spec);
    Component.prototype.setState = function (partial) {
      Object.assign(this.state, partial);
    };
    return Component;
  };
}

// Helper to recursively collect all text content from a vdom node
function extractText(node) {
  if (node === null || node === undefined) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join(" ");
  if (typeof node === "object" && node.children) {
    return extractText(node.children);
  }
  return "";
}

// Helper to recursively find nodes by type
function findNodesByType(node, type) {
  const matches = [];
  if (!node || typeof node !== "object") return matches;
  if (node.type === type) matches.push(node);
  if (Array.isArray(node.children)) {
    node.children.forEach((child) => {
      matches.push(...findNodesByType(child, type));
    });
  }
  return matches;
}

// Helper to recursively find nodes with a specific CSS class
function findNodesByClass(node, className) {
  const matches = [];
  if (!node || typeof node !== "object") return matches;
  if (node.props && node.props.className && node.props.className.split(" ").includes(className)) {
    matches.push(node);
  }
  if (Array.isArray(node.children)) {
    node.children.forEach((child) => {
      matches.push(...findNodesByClass(child, className));
    });
  }
  return matches;
}

// Inject globals before requiring preview-templates.js
global.window = {
  CMS: {
    registerPreviewStyle: () => {},
    registerPreviewTemplate: () => {}
  },
  createClass: createMockClass(),
  h: createMockH()
};

const fs = require("fs");
const path = require("path");
const yaml = require("js-yaml");

const {
  ProductPreview,
  JournalPreview,
  StoreConfigPreview,
  EventsPreview,
  ReviewsPreview,
  ContentPreview,
  QuizPreview,
  WholesalePreview,
  SocialFeedPreview,
  ALL_PREVIEWS,
  SEARCH_CHIP_ICON_SPECS,
  MILESTONE_ICON_SPECS,
  sanitizeImageUrl,
  setCatalogData,
  resetCatalogData
} = require("../admin/preview-templates.js");

let passed = 0;
let failed = 0;
const asyncTests = [];

function runTest(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
}

function runAsyncTest(name, fn) {
  asyncTests.push({ name, fn });
}

console.log("Running Sveltia CMS Preview Red-Team & Adversarial Fuzzing Tests...\n");

// --- SECTION 1: PROTOTYPE POLLUTION DEFENSES ---
console.log("1. Prototype Pollution Vectors:");

runTest("CATEGORY_MAP resists toString prototype property", () => {
  const inst = new ProductPreview({
    entry: { data: { category: "toString", name: "Pollution Test" } }
  });
  const vdom = inst.render();
  const text = extractText(vdom);
  assert(!text.includes("[Function"), "Should not render function body for toString category");
  assert(text.includes("toString"), "Should render category string safely");
});

runTest("CATEGORY_MAP resists __proto__ and valueOf", () => {
  const inst = new ProductPreview({
    entry: { data: { category: "__proto__", name: "Proto Test" } }
  });
  const vdom = inst.render();
  const text = extractText(vdom);
  assert(!text.includes("[object Object]"), "Should not render raw object for __proto__");
});

runTest("TAG_MAP resists Object prototype properties in tags array", () => {
  const inst = new ProductPreview({
    entry: {
      data: {
        tags: ["toString", "valueOf", "__proto__", "constructor", "vegan"],
        name: "Tag Poison Test"
      }
    }
  });
  const vdom = inst.render();
  const pills = findNodesByClass(vdom, "tag-pill");
  assert.strictEqual(pills.length, 5, "Should render 5 tag pills");
  const pillTexts = pills.map((p) => extractText(p));
  assert(pillTexts.includes("Vegan"), "Valid mapped tag 'vegan' resolves to 'Vegan'");
  assert(pillTexts.includes("toString"), "'toString' rendered as safe literal string");
  assert(pillTexts.includes("valueOf"), "'valueOf' rendered as safe literal string");
});

// --- SECTION 2: PROTOCOL INJECTION & XSS ATTACKS ---
console.log("\n2. Protocol Injection & Malicious URLs:");

runTest("Blocks javascript: protocol in primary image", () => {
  const inst = new ProductPreview({
    entry: {
      data: {
        image: "javascript:alert(document.cookie)",
        name: "XSS Product"
      }
    }
  });
  const vdom = inst.render();
  const imgs = findNodesByType(vdom, "img");
  assert.strictEqual(imgs.length, 1);
  assert(
    !imgs[0].props.src.toLowerCase().includes("javascript:"),
    "javascript: URL must be stripped"
  );
  assert.strictEqual(
    imgs[0].props.src,
    "/assets/img/placeholder-coming-soon-1200.png",
    "Should fallback to placeholder"
  );
});

runTest("Blocks vbscript: protocol in images list", () => {
  const inst = new ProductPreview({
    entry: {
      data: {
        images: ["vbscript:msgbox(1)"],
        name: "VBScript Test"
      }
    }
  });
  const vdom = inst.render();
  const imgs = findNodesByType(vdom, "img");
  assert.strictEqual(imgs.length, 1);
  assert.strictEqual(imgs[0].props.src, "/assets/img/placeholder-coming-soon-1200.png");
});

runTest("Blocks data:text/html payload in image", () => {
  const dangerousDataUrl = "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==";
  const result = sanitizeImageUrl(dangerousDataUrl);
  assert.strictEqual(result, "/assets/img/placeholder-coming-soon-1200.png");
});

runTest("Blocks protocol-relative //evil.example URL in image", () => {
  const result = sanitizeImageUrl("//evil.example/tracker.png");
  assert.strictEqual(result, "/assets/img/placeholder-coming-soon-1200.png");
});

runTest("Blocks data:image/svg+xml payload in image", () => {
  const result = sanitizeImageUrl("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>");
  assert.strictEqual(result, "/assets/img/placeholder-coming-soon-1200.png");
});

runTest("Blocks control-char obfuscated javascript: scheme in image", () => {
  const result = sanitizeImageUrl("java\tscript:alert(1)");
  assert.strictEqual(result, "/assets/img/placeholder-coming-soon-1200.png");
});

runTest("Permits legitimate data:image/png URI", () => {
  const validDataUrl =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const result = sanitizeImageUrl(validDataUrl);
  assert.strictEqual(result, validDataUrl);
});

runTest("Permits legitimate https:// CDN image", () => {
  const cdnUrl = "https://images.unsplash.com/photo-1544367567-0f2fcb009e0b";
  const result = sanitizeImageUrl(cdnUrl);
  assert.strictEqual(result, cdnUrl);
});

runTest("Permits legitimate blob: image preview", () => {
  const blobUrl = "blob:https://yallternativeliving.com/uuid-1234";
  const result = sanitizeImageUrl(blobUrl);
  assert.strictEqual(result, blobUrl);
});

// --- SECTION 3: NUMERICAL FUZZING & PRICE CLAMPING ---
console.log("\n3. Numerical Fuzzing & Price Bounds:");

runTest("Clamps negative base price to $0.00 floor", () => {
  const inst = new ProductPreview({
    entry: { data: { price: -49.99, name: "Negative Price Item" } }
  });
  const vdom = inst.render();
  const text = extractText(vdom);
  assert(text.includes("$0.00"), "Negative price must clamp to $0.00");
  assert(!text.includes("$-"), "Must never render negative dollar sign");
});

runTest("Clamps negative variant delta when delta exceeds base price", () => {
  const inst = new ProductPreview({
    entry: {
      data: {
        price: 15.0,
        variants: {
          name: "Discount",
          options: [{ label: "Huge Discount", priceDelta: -50.0 }]
        }
      }
    }
  });
  const vdom = inst.render();
  const text = extractText(vdom);
  assert(text.includes("$0.00"), "Base $15 + Delta -$50 must clamp to $0.00");
  assert(!text.includes("$-35"), "Must not display negative price difference");
});

runTest("Handles NaN and non-numeric price gracefully", () => {
  const inst = new ProductPreview({
    entry: { data: { price: "invalid_string_price" } }
  });
  const vdom = inst.render();
  const text = extractText(vdom);
  assert(text.includes("$0.00"), "Invalid string price defaults safely to $0.00");
  assert(!text.includes("NaN"), "Must not display NaN");
});

runTest("Handles Infinity price gracefully", () => {
  const inst = new ProductPreview({
    entry: { data: { price: Infinity } }
  });
  const vdom = inst.render();
  const text = extractText(vdom);
  assert(text.includes("$0.00"), "Infinity price clamped safely to $0.00");
  assert(!text.includes("Infinity"), "Must not display Infinity");
});

runTest("Negative stock counts render as Sold Out, not 'Only -X left'", () => {
  const inst = new ProductPreview({
    entry: { data: { stock: -3, inStock: true } }
  });
  const vdom = inst.render();
  const flags = findNodesByClass(vdom, "card-flag-sold-out");
  assert.strictEqual(flags.length, 1, "Negative stock must trigger card-flag-sold-out photo flag");
  assert.strictEqual(extractText(flags[0]), "Sold out");
  const lowStock = findNodesByClass(vdom, "low-stock");
  assert.strictEqual(lowStock.length, 0, "Negative stock must NOT trigger low-stock badge");
});

runTest("Star rating clamps out-of-bound values [0, 5]", () => {
  const instOver = new ProductPreview({
    entry: { data: { rating: { value: 999999, count: 12 } } }
  });
  const vdomOver = instOver.render();
  const ratingTextOver = extractText(findNodesByClass(vdomOver, "card-rating-count")[0]);
  assert(ratingTextOver.startsWith("5.0"), "Rating value over 5 must clamp to 5.0");

  const instUnder = new ProductPreview({
    entry: { data: { rating: { value: -10, count: 5 } } }
  });
  const vdomUnder = instUnder.render();
  const ratingTextUnder = extractText(findNodesByClass(vdomUnder, "card-rating-count")[0]);
  assert(ratingTextUnder.startsWith("0.0"), "Rating value below 0 must clamp to 0.0");
});

runTest("Star rating ignores NaN, Infinity, and zero/negative counts", () => {
  const inst = new ProductPreview({
    entry: { data: { rating: { value: NaN, count: 0 } } }
  });
  const vdom = inst.render();
  const ratings = findNodesByClass(vdom, "card-rating");
  assert.strictEqual(ratings.length, 0, "Rating element must not render when count is 0");
});

// --- SECTION 4: DOM FLOOD & OVERFLOW DEFENSES ---
console.log("\n4. DOM Flood & Overflow Defenses:");

runTest("Caps gallery dots at MAX_GALLERY_DOTS (8) when 100 images provided", () => {
  const massiveImages = [];
  for (let i = 0; i < 100; i++) {
    massiveImages.push(`/assets/img/photo-${i}.jpg`);
  }
  const inst = new ProductPreview({
    entry: { data: { images: massiveImages } }
  });
  const vdom = inst.render();
  const cardMedia = findNodesByClass(vdom, "card-media")[0];
  assert(cardMedia, "ProductPreview must render .card-media");
  const galleries = findNodesByClass(cardMedia, "card-gallery");
  assert.strictEqual(galleries.length, 1, "Multi-photo preview must render one .card-gallery");
  assert.strictEqual(
    findNodesByType(galleries[0], "img").length,
    1,
    ".card-gallery must wrap the preview <img>"
  );
  assert.strictEqual(
    findNodesByClass(galleries[0], "card-gallery-dots").length,
    1,
    ".card-gallery must wrap .card-gallery-dots"
  );
  const dots = findNodesByClass(galleries[0], "card-gallery-dot");
  assert.strictEqual(dots.length, 8, "Gallery dots must be capped at 8 to prevent DOM overflow");
  assert.strictEqual(
    dots[0].props["aria-pressed"],
    "true",
    "Active dot must have aria-pressed=true"
  );
  for (let i = 1; i < dots.length; i++) {
    assert.strictEqual(
      dots[i].props["aria-pressed"],
      "false",
      `Inactive dot ${i} must have aria-pressed=false`
    );
  }
});

runTest("Caps ingredients list at MAX_INGREDIENTS (100) and filters non-primitives", () => {
  const massiveIngredients = [];
  for (let i = 0; i < 250; i++) {
    massiveIngredients.push(`Herb ${i}`);
  }
  massiveIngredients.push({ evil: "object child" });
  massiveIngredients.push(null);

  const inst = new ProductPreview({
    entry: { data: { ingredients: massiveIngredients } }
  });
  const vdom = inst.render();
  const items = findNodesByType(vdom, "li");
  assert.strictEqual(items.length, 100, "Ingredients must be capped at 100 items");
  assert(!extractText(vdom).includes("[object Object]"), "Object children must be filtered");
});

runTest("Caps tag pills at MAX_TAG_PILLS (20)", () => {
  const massiveTags = [];
  for (let i = 0; i < 80; i++) {
    massiveTags.push(`tag-${i}`);
  }
  const inst = new ProductPreview({
    entry: { data: { tags: massiveTags } }
  });
  const vdom = inst.render();
  const pills = findNodesByClass(vdom, "tag-pill");
  assert.strictEqual(pills.length, 20, "Tag pills must be capped at 20");
});

// --- SECTION 5: MALFORMED & EMPTY ENTRY RESILIENCE ---
console.log("\n5. Malformed & Empty Entry Resilience:");

runTest("Renders default placeholder card when entry is null", () => {
  const inst = new ProductPreview({ entry: null });
  const vdom = inst.render();
  assert(vdom !== null, "Must return valid virtual DOM");
  const text = extractText(vdom);
  assert(text.includes("Untitled Product"));
  assert(text.includes("$0.00"));
});

runTest("Renders default placeholder card when data is empty object", () => {
  const inst = new ProductPreview({ entry: { data: {} } });
  const vdom = inst.render();
  const text = extractText(vdom);
  assert(text.includes("Untitled Product"));
  assert(text.includes("No description provided yet."));
});

runTest("Handles non-string product name and blurb without React child errors", () => {
  const inst = new ProductPreview({
    entry: {
      data: {
        name: { title: "Nested Name Object" },
        blurb: ["Array blurb item 1", "item 2"]
      }
    }
  });
  const vdom = inst.render();
  const text = extractText(vdom);
  assert(text.includes("Untitled Product"), "Non-string name falls back to untitled");
  assert(text.includes("No description provided yet."), "Non-string blurb falls back to default");
});

runTest("Filters corrupt variant options (null, numbers, strings)", () => {
  const inst = new ProductPreview({
    entry: {
      data: {
        variants: {
          name: "Size",
          options: [null, "corrupt-string-option", 123, { label: "Valid 4oz", priceDelta: 4 }]
        }
      }
    }
  });
  const vdom = inst.render();
  const fieldsets = findNodesByClass(vdom, "variant-pill-group");
  assert.strictEqual(fieldsets.length, 1, "Variant radio pill fieldset must render");
  const radios = findNodesByType(vdom, "input").filter((n) => n.props.type === "radio");
  assert.strictEqual(radios.length, 1, "Only the 1 valid option should render");
  const pills = findNodesByClass(vdom, "pdp-variant-option");
  assert.strictEqual(pills.length, 1, "Only the 1 valid pill label should render");
  assert(extractText(pills[0]).includes("Valid 4oz"));
});

// --- SECTION 6: LIGHT/DARK PREVIEW TOGGLE & JOURNAL LIVE PREVIEW ---
console.log("\n6. Light/Dark Preview Toggle & Journal Live Preview:");

runTest("ProductPreview switches cleanly between dark and light previewTheme", () => {
  const inst = new ProductPreview({ entry: { data: { name: "Moon Salve", price: 20 } } });
  const darkVdom = inst.render();
  assert.strictEqual(darkVdom.props["data-preview-theme"], "dark");
  inst.setState({ previewTheme: "light" });
  const lightVdom = inst.render();
  assert.strictEqual(lightVdom.props["data-preview-theme"], "light");
});

runTest("JournalPreview renders safe Markdown blocks, tags, and blocks malicious hero URLs", () => {
  const inst = new JournalPreview({
    entry: {
      data: {
        title: "Small-Batch Notes",
        date: "2026-11-27",
        excerpt: "Why we pour in tiny batches.",
        image: "javascript:alert(1)",
        tags: ["Apothecary", "Small Batch"],
        content:
          "## Pouring Day\n\nWe stir **beeswax** and *calendula*.\n\n- Fresh botanicals\n- <script>alert(1)</script>"
      }
    }
  });
  const vdom = inst.render();
  const imgs = findNodesByType(vdom, "img");
  assert.strictEqual(imgs.length, 1);
  assert.strictEqual(imgs[0].props.src, "/assets/img/placeholder-coming-soon-1200.png");
  const h2s = findNodesByType(vdom, "h2");
  assert.strictEqual(h2s.length, 1);
  assert(extractText(h2s[0]).includes("Pouring Day"));
  const strongs = findNodesByType(vdom, "strong");
  assert(strongs.some((s) => extractText(s) === "beeswax"));
  const scripts = findNodesByType(vdom, "script");
  assert.strictEqual(scripts.length, 0, "Raw HTML <script> must never become a script element");
});

runTest(
  "JournalPreview parses safe Markdown links, strips javascript: links, and preserves Bug Off B*tch",
  () => {
    const inst = new JournalPreview({
      entry: {
        data: {
          title: "Outdoor Notes",
          content:
            "Try Bug Off B*tch and another Bug Off B*tch, or [shop here](/shop.html) and [bad](javascript:alert(1))."
        }
      }
    });
    const vdom = inst.render();
    const ems = findNodesByType(vdom, "em");
    assert.strictEqual(
      ems.length,
      0,
      "Mid-word asterisks in 'Bug Off B*tch' must not turn into italics"
    );
    const links = findNodesByType(vdom, "a");
    assert.strictEqual(
      links.length,
      1,
      "Only the safe /shop.html Markdown link should render as <a>"
    );
    assert.strictEqual(links[0].props.href, "/shop.html");
    assert(extractText(vdom).includes("Bug Off B*tch"), "Brand name preserved verbatim");
    assert(extractText(vdom).includes("bad"), "Unsafe link falls back to plain label text");
  }
);

runTest("ProductPreview syncs preview iframe document data-theme on Light/Dark switch", () => {
  let themeAttr = null;
  const mockDoc = {
    documentElement: {
      setAttribute: (k, v) => {
        if (k === "data-theme") themeAttr = v;
      }
    }
  };
  const inst = new ProductPreview({
    document: mockDoc,
    entry: { data: { name: "Moon Salve", price: 20 } }
  });
  inst.render();
  assert.strictEqual(themeAttr, "dark");
  inst.setState({ previewTheme: "light" });
  inst.render();
  assert.strictEqual(themeAttr, "light");
});

runTest(
  "ProductPreview strips legacy 'bestseller' from tag pills while keeping Bestseller photo flag",
  () => {
    const inst = new ProductPreview({
      entry: {
        data: {
          name: "Miracle Balm",
          price: 8,
          tags: ["bestseller", "unscented", "sensitive-safe"]
        }
      }
    });
    const vdom = inst.render();
    const pills = findNodesByClass(vdom, "tag-pill").map((p) => extractText(p));
    assert.deepStrictEqual(
      pills,
      ["Unscented", "Sensitive Skin Safe"],
      "Preview tag pills must strip 'bestseller' just like tagPillsHTML() on the storefront"
    );
    const flags = findNodesByClass(vdom, "card-flag-bestseller").map((b) => extractText(b));
    assert.deepStrictEqual(
      flags,
      ["Bestseller"],
      "Legacy 'bestseller' tag should render the card-flag-bestseller photo flag"
    );
  }
);

runTest(
  "ProductPreview renders Bestseller photo flag from boolean bestseller without a tag pill",
  () => {
    const inst = new ProductPreview({
      entry: {
        data: {
          name: "Frankincense Salve",
          price: 20,
          bestseller: true,
          tags: ["instant-delivery"]
        }
      }
    });
    const vdom = inst.render();
    const pills = findNodesByClass(vdom, "tag-pill").map((p) => extractText(p));
    assert.deepStrictEqual(
      pills,
      ["Instant Delivery"],
      "Preview tag pills should render valid tags without adding Bestseller"
    );
    const flags = findNodesByClass(vdom, "card-flag-bestseller").map((b) => extractText(b));
    assert.deepStrictEqual(
      flags,
      ["Bestseller"],
      "Boolean bestseller: true should render the card-flag-bestseller photo flag"
    );
  }
);

// --- SECTION 7: STOREFRONT PARITY (PRODUCT & JOURNAL) ---
console.log("\n7. Storefront Parity (Product & Journal Previews):");

runTest(
  "ProductPreview computes sale pricing from data.sale.price and strikes original price",
  () => {
    resetCatalogData();
    const inst = new ProductPreview({
      entry: {
        data: {
          name: "Frankincense Salve",
          price: 20,
          sale: { price: 15, label: "Spring Sale" }
        }
      }
    });
    const vdom = inst.render();
    const text = extractText(vdom);
    assert(text.includes("$15.00"), "Sale price $15.00 must be displayed");
    const strikes = findNodesByType(vdom, "s");
    assert.strictEqual(strikes.length, 1, "Original price must render in <s> tag");
    assert.strictEqual(extractText(strikes[0]), "$20.00");
    assert(text.includes("Spring Sale"), "Sale label badge must render");
  }
);

runTest("ProductPreview applies active category sales from catalog-config.json", () => {
  resetCatalogData();
  setCatalogData({
    categories: [{ id: "soaks", label: "Soaks" }],
    sales: [{ category: "soaks", percentOff: 25, label: "25% Off Soaks" }]
  });
  const inst = new ProductPreview({
    entry: {
      data: {
        name: "Backroad Soak",
        category: "soaks",
        price: 16
      }
    }
  });
  const vdom = inst.render();
  const text = extractText(vdom);
  assert(text.includes("Soaks"), "Dynamic category label 'Soaks' must be used");
  assert(!text.includes("Bath Soaks"), "Stale hardcoded 'Bath Soaks' must not appear");
  assert(text.includes("$12.00"), "25% off $16 must compute to $12.00");
  const strikes = findNodesByType(vdom, "s");
  assert.strictEqual(strikes.length, 1);
  assert.strictEqual(extractText(strikes[0]), "$16.00");
  assert(text.includes("25% Off Soaks"), "Category sale label must render");
  resetCatalogData();
});

runTest(
  "ProductPreview marks zero-stock option disabled and auto-selects first in-stock variant",
  () => {
    const inst = new ProductPreview({
      entry: {
        data: {
          name: "Rainbow Stag Tee",
          price: 28,
          variants: {
            name: "Size",
            options: [
              { label: "S", priceDelta: 0, stock: 0 },
              { label: "M", priceDelta: 2, stock: 4 }
            ]
          }
        }
      }
    });
    const vdom = inst.render();
    const fieldsets = findNodesByClass(vdom, "variant-pill-group");
    assert.strictEqual(fieldsets.length, 1, "Variant pill fieldset must render");
    const pills = findNodesByClass(vdom, "pdp-variant-option");
    const radios = findNodesByType(vdom, "input").filter((n) => n.props.type === "radio");
    assert.strictEqual(pills.length, 2);
    assert.strictEqual(radios.length, 2);
    assert.strictEqual(radios[0].props.disabled, true, "Zero-stock variant must be disabled");
    assert.strictEqual(radios[0].props.checked, false, "Zero-stock variant must not be checked");
    assert(extractText(pills[0]).includes("sold out"), "Zero-stock pill shows sold out suffix");
    assert.strictEqual(radios[1].props.disabled, false, "In-stock variant stays enabled");
    assert.strictEqual(
      radios[1].props.checked,
      true,
      "Picker must auto-select first in-stock option (index 1) when option 0 is sold out"
    );
    const priceBlocks = findNodesByClass(vdom, "card-price-block");
    assert.strictEqual(priceBlocks.length, 1);
    const priceBlockText = extractText(priceBlocks[0]);
    assert(priceBlockText.includes("$30.00"), "Price must reflect auto-selected variant delta");
    assert(
      priceBlockText.includes("Only 4 left"),
      "Low-stock badge for auto-selected variant must sit inside .card-price-block"
    );

    const buttons = findNodesByType(vdom, "button").filter((b) =>
      (b.props.className || "").split(" ").includes("btn")
    );
    assert.strictEqual(
      buttons[0].props.disabled,
      false,
      "Auto-selected in-stock variant enables Add to Cart button"
    );
    assert.strictEqual(extractText(buttons[0]), "Add to Cart");
  }
);

runTest(
  "ProductPreview does not fall back to stale top-level stock when selected variant has stock > 5",
  () => {
    const inst = new ProductPreview({
      entry: {
        data: {
          name: "Rainbow Stag Tank",
          price: 28,
          stock: 4,
          variants: {
            name: "Size",
            options: [
              { label: "S", priceDelta: 0, stock: 8 },
              { label: "M", priceDelta: 0, stock: 10 }
            ]
          }
        }
      }
    });
    const vdom = inst.render();
    const lowStockBadges = findNodesByClass(vdom, "low-stock");
    assert.strictEqual(
      lowStockBadges.length,
      0,
      "Well-stocked variant (stock: 8) must not render a low-stock badge from stale data.stock: 4"
    );
    const priceBlockText = extractText(findNodesByClass(vdom, "card-price-block")[0]);
    assert(
      !priceBlockText.includes("Only"),
      "Price block must not show 'Only N left' when selected option has stock > LOW_STOCK_THRESHOLD"
    );
  }
);

runTest(
  "ProductPreview toggles low-stock badge when switching radios between low-stock and well-stocked variants",
  () => {
    const inst = new ProductPreview({
      entry: {
        data: {
          name: "Whipped Shea Butter",
          price: 20,
          stock: 4,
          variants: {
            name: "Scent",
            options: [
              { label: "Lavender", priceDelta: 0, stock: 3 },
              { label: "Unscented", priceDelta: 0, stock: 8 }
            ]
          }
        }
      }
    });

    const initialVdom = inst.render();
    const initialPriceBlock = extractText(findNodesByClass(initialVdom, "card-price-block")[0]);
    assert(
      initialPriceBlock.includes("Only 3 left"),
      "Initial low-stock option (stock: 3) must render 'Only 3 left'"
    );

    const initialRadios = findNodesByType(initialVdom, "input").filter(
      (n) => n.props.type === "radio"
    );
    assert.strictEqual(initialRadios.length, 2);
    initialRadios[1].props.onChange();

    const switchedVdom = inst.render();
    assert.strictEqual(
      findNodesByClass(switchedVdom, "low-stock").length,
      0,
      "Switching to well-stocked option (stock: 8) must remove the low-stock badge despite data.stock: 4"
    );
    const switchedPriceBlock = extractText(findNodesByClass(switchedVdom, "card-price-block")[0]);
    assert(
      !switchedPriceBlock.includes("Only"),
      "Well-stocked option must not display any 'Only N left' badge"
    );

    const switchedRadios = findNodesByType(switchedVdom, "input").filter(
      (n) => n.props.type === "radio"
    );
    switchedRadios[0].props.onChange();

    const restoredVdom = inst.render();
    const restoredPriceBlock = extractText(findNodesByClass(restoredVdom, "card-price-block")[0]);
    assert(
      restoredPriceBlock.includes("Only 3 left"),
      "Switching back to low-stock option (stock: 3) must restore 'Only 3 left'"
    );
  }
);

runTest(
  "ProductPreview falls back to top-level data.stock for shared-stock variant products without per-option stock",
  () => {
    const inst = new ProductPreview({
      entry: {
        data: {
          name: "Shared Stock Tank",
          price: 26,
          stock: 4,
          variants: {
            name: "Size",
            options: [
              { label: "S", priceDelta: 0 },
              { label: "M", priceDelta: 0 }
            ]
          }
        }
      }
    });
    const vdom = inst.render();
    const lowStockBadges = findNodesByClass(vdom, "low-stock");
    assert.strictEqual(
      lowStockBadges.length,
      1,
      "Shared-stock variant product must render low-stock badge from top-level data.stock"
    );
    const priceBlockText = extractText(findNodesByClass(vdom, "card-price-block")[0]);
    assert(
      priceBlockText.includes("Only 4 left"),
      "Shared-stock variant product with data.stock: 4 must render 'Only 4 left'"
    );
  }
);

runTest(
  "ProductPreview triggers Bestseller photo flag from boolean bestseller or tags, excludes bestseller pill",
  () => {
    // 1. data.bestseller = true WITHOUT tag -> Bestseller photo flag shown (matches #211)
    const instBoolOnly = new ProductPreview({
      entry: { data: { name: "Test Salve", price: 15, bestseller: true, tags: ["vegan"] } }
    });
    const vdomBoolOnly = instBoolOnly.render();
    assert.strictEqual(
      findNodesByClass(vdomBoolOnly, "card-flag-bestseller").length,
      1,
      "data.bestseller: true must render card-flag-bestseller photo flag"
    );

    // 2. tags includes 'bestseller' -> Bestseller photo flag shown, NOT in tag pills
    const instTagged = new ProductPreview({
      entry: { data: { name: "Test Salve", price: 15, tags: ["vegan", "bestseller"] } }
    });
    const vdomTagged = instTagged.render();
    assert.strictEqual(
      findNodesByClass(vdomTagged, "card-flag-bestseller").length,
      1,
      "tags:['bestseller'] must render card-flag-bestseller photo flag"
    );
    const pills = findNodesByClass(vdomTagged, "tag-pill");
    assert.strictEqual(pills.length, 1, "bestseller must be excluded from tag pills");
    assert.strictEqual(extractText(pills[0]), "Vegan");
  }
);

runTest(
  "ProductPreview renders collapsible PDP details (scentProfile, usageGuide, sizeChart, allergens, pairsWith)",
  () => {
    setCatalogData({
      products: [{ id: "frankincense-salve", name: "Frankincense Salve", price: 18 }]
    });
    const inst = new ProductPreview({
      entry: {
        data: {
          name: "Backroad Soak",
          price: 16,
          scentProfile: {
            top: "Peppermint",
            heart: "Lavender",
            base: "Cedarwood",
            intensity: "Strong",
            intensityScore: 4
          },
          usageGuide: {
            howToApply: "Add 1/2 cup to warm water.",
            storage: "Keep dry.",
            patchTest: "Test on forearm."
          },
          sizeChart: {
            fitNote: "Relaxed fit",
            rows: [{ size: "M", chest: "38-41 in", length: "29 in", notes: "Unisex" }]
          },
          allergens: ["essential-oils", "toString"],
          pairsWith: ["frankincense-salve", "unknown-id"]
        }
      }
    });
    const vdom = inst.render();
    const pdp = findNodesByClass(vdom, "cms-pdp-details");
    assert.strictEqual(pdp.length, 1, "Collapsible PDP details section must render");
    const pdpText = extractText(pdp[0]);
    assert(pdpText.includes("Peppermint"), "scentProfile top note rendered");
    assert(pdpText.includes("Add 1/2 cup to warm water."), "usageGuide howToApply rendered");
    assert(pdpText.includes("Relaxed fit"), "sizeChart fitNote rendered");
    assert(pdpText.includes("38-41 in"), "sizeChart row rendered");
    assert(pdpText.includes("Essential Oils"), "allergen mapped cleanly");
    assert(!pdpText.includes("[Function"), "prototype-safe allergen lookup");
    assert(pdpText.includes("Frankincense Salve"), "pairsWith resolves product name");
    assert(pdpText.includes("unknown-id"), "pairsWith falls back to raw ID");
    resetCatalogData();
  }
);

runTest(
  "JournalPreview renders _italic_, __bold__, *** divider, + bullets, and featuredProductId card",
  () => {
    setCatalogData({
      categories: [{ id: "salves", label: "Salves & Balms" }],
      products: [
        {
          id: "sleep-salve",
          name: "Hush Y'all Sleep Salve",
          category: "salves",
          scent: "Lavender & Cedar",
          price: 18,
          blurb: "Magnesium & arnica bedtime salve.",
          image: "assets/img/sleep-salve.jpg"
        }
      ]
    });
    const inst = new JournalPreview({
      entry: {
        data: {
          title: "Herbal Rituals",
          featuredProductId: "sleep-salve",
          content: "Use _calendula_ and __beeswax__.\n\n***\n\n+ First herb\n+ Second herb"
        }
      }
    });
    const vdom = inst.render();
    assert(
      findNodesByType(vdom, "em").some((n) => extractText(n) === "calendula"),
      "_italic_ must render as <em>"
    );
    assert(
      findNodesByType(vdom, "strong").some((n) => extractText(n) === "beeswax"),
      "__bold__ must render as <strong>"
    );
    assert.strictEqual(findNodesByType(vdom, "hr").length, 1, "*** must render as <hr>");
    const lis = findNodesByType(vdom, "li");
    assert.strictEqual(lis.length, 2, "+ bullets must render as <li> items");
    const featured = findNodesByClass(vdom, "cms-journal-featured");
    assert.strictEqual(featured.length, 1, "featuredProductId must render featured product card");
    const featText = extractText(featured[0]);
    assert(featText.includes("Hush Y'all Sleep Salve"), "Featured product name rendered");
    assert(featText.includes("$18.00"), "Featured product price rendered");
    resetCatalogData();
  }
);

// --- SECTION 8: ALL SIX SINGLETON PREVIEWS & ADVERSARIAL HARDENING ---
console.log("\n8. All Six Singleton Previews & Adversarial Hardening:");

const SINGLETON_CASES = [
  {
    name: "StoreConfigPreview",
    Comp: StoreConfigPreview,
    sample: {
      shop: {
        name: "Y'allternative Living",
        rating: 4.9,
        reviewCount: 35,
        freeShippingThreshold: 40
      },
      sales: [{ category: "salves", percentOff: 15, label: "Salve Sale" }],
      categories: [{ id: "soaks", label: "Soaks" }],
      bundles: [{ name: "Starter Set", price: 40, productIds: ["a", "b"], blurb: "Great trio." }],
      faq: [{ question: "Where do you ship?", answer: "From Landrum, SC." }]
    },
    expectText: ["Y'allternative Living", "Salve Sale", "Starter Set", "Where do you ship?"]
  },
  {
    name: "EventsPreview",
    Comp: EventsPreview,
    sample: {
      upcoming: [
        {
          name: "Night Market",
          dateLabel: "Oct 31",
          venue: "Landrum Depot",
          location: "Landrum, SC"
        }
      ],
      workshops: [
        { name: "Potion Night", price: 50, ticketUrl: "javascript:alert(1)", includes: ["Herbs"] }
      ],
      past: [{ name: "Spring Fair", dateLabel: "Apr 10" }]
    },
    expectText: ["Night Market", "Potion Night", "$50", "Spring Fair"]
  },
  {
    name: "ReviewsPreview",
    Comp: ReviewsPreview,
    sample: {
      reviews: [
        {
          name: "Valerie",
          rating: 99,
          text: "Love this salve!",
          verifiedBuyer: true,
          ownerReply: "Thank you!"
        }
      ]
    },
    expectText: ["Valerie", "Love this salve!", "Verified Buyer", "Thank you!"]
  },
  {
    name: "ContentPreview",
    Comp: ContentPreview,
    sample: {
      site: {
        announcement: {
          enabled: true,
          text: "Free shipping $40+",
          accent: "whiskey",
          link: "shop.html"
        },
        seasonalNotice: {
          enabled: true,
          text: "Holiday cutoff Dec 18",
          link: "events.html",
          showInHeader: true,
          showInCart: true
        },
        logoDesktop: "assets/img/logo.png",
        logoDesktopAlt: "Desktop brand mark",
        logoMobile: "assets/img/logo.png",
        logoMobileAlt: "Mobile brand mark",
        ogImage: "assets/img/og-image.jpg",
        ogImageAlt: "Social share card",
        newsletterTitle: "Join The Inner Circle",
        welcomeCode: "YALL10"
      },
      home: {
        heroTitle: "Bold Self-Care",
        heroImage: "javascript:alert(1)",
        featureImage: "assets/img/shea-butter.jpg",
        featureImageAlt: "Small-batch shea butter jar",
        badges: { badge1Title: "Small Batch", badge1Text: "Made by hand." }
      }
    },
    expectText: [
      "Free shipping $40+",
      "/shop.html",
      "Holiday cutoff Dec 18",
      "/events.html",
      "Header",
      "Cart Drawer",
      "Bold Self-Care",
      "YALL10"
    ]
  },
  {
    name: "QuizPreview",
    Comp: QuizPreview,
    sample: {
      eyebrow: "Matchmaker",
      title: "Find Your Match",
      buttonText: "Start Quiz",
      questions: [
        { title: "Step 1", options: [{ label: "Gothic Calm", description: "Lavender & cedar" }] }
      ]
    },
    expectText: ["Matchmaker", "Find Your Match", "Start Quiz", "Gothic Calm"]
  },
  {
    name: "SocialFeedPreview",
    Comp: SocialFeedPreview,
    sample: {
      posts: [
        {
          image: "javascript:alert(1)",
          caption: "Fresh pour!",
          handle: "@yallternativeliving",
          productName: "Sleep Salve"
        }
      ]
    },
    expectText: ["Fresh pour!", "@yallternativeliving", "Sleep Salve"]
  }
];

SINGLETON_CASES.forEach(({ name, Comp, sample, expectText }) => {
  runTest(`${name} renders storefront data cleanly in Dark and Light themes`, () => {
    const inst = new Comp({ entry: { data: sample } });
    const darkVdom = inst.render();
    assert.strictEqual(darkVdom.props["data-preview-theme"], "dark");
    const text = extractText(darkVdom);
    expectText.forEach((needle) => {
      assert(text.includes(needle), `${name} must render '${needle}'`);
    });
    // Ensure malicious image URLs are sanitized to placeholder
    findNodesByType(darkVdom, "img").forEach((img) => {
      assert(
        !String(img.props.src || "")
          .toLowerCase()
          .includes("javascript:"),
        `${name} must block javascript: image URLs`
      );
    });
    // Ensure zero interactive <form> or <iframe> elements
    assert.strictEqual(
      findNodesByType(darkVdom, "form").length,
      0,
      `${name} must render no <form>`
    );
    assert.strictEqual(
      findNodesByType(darkVdom, "iframe").length,
      0,
      `${name} must render no <iframe>`
    );
    // Switch to Light theme
    inst.setState({ previewTheme: "light" });
    const lightVdom = inst.render();
    assert.strictEqual(lightVdom.props["data-preview-theme"], "light");
  });

  runTest(`${name} resists null/corrupt entry without throwing`, () => {
    const instNull = new Comp({ entry: null });
    assert(instNull.render() !== null, `${name} handles null entry`);
    const instCorrupt = new Comp({
      entry: {
        data: { shop: "bad", reviews: "bad", upcoming: 42, posts: [null, 123], questions: [null] }
      }
    });
    assert(instCorrupt.render() !== null, `${name} handles corrupt field types`);
  });
});

runTest(
  "ReviewsPreview honors non-empty orderRef for Verified Buyer badge without leaking orderRef",
  () => {
    const inst = new ReviewsPreview({
      entry: {
        data: {
          reviews: [
            {
              name: "OrderRef Only",
              rating: 5,
              text: "Matched via order reference.",
              verifiedBuyer: false,
              orderRef: "ORD-1042"
            },
            {
              name: "Trimmed OrderRef",
              rating: 5,
              text: "Matched with surrounding spaces.",
              verifiedBuyer: false,
              orderRef: "  ORD-1043  "
            },
            {
              name: "Whitespace OrderRef",
              rating: 4,
              text: "Blank spaces should not verify.",
              verifiedBuyer: false,
              orderRef: "   "
            },
            {
              name: "Unverified Reviewer",
              rating: 4,
              text: "No orderRef and verifiedBuyer false.",
              verifiedBuyer: false
            },
            {
              name: "Adversarial Non-String",
              rating: 5,
              text: "Non-string orderRef and truthy string verifiedBuyer.",
              verifiedBuyer: "true",
              orderRef: 12345
            },
            {
              name: "Legacy Verified",
              rating: 5,
              text: "Explicit boolean verifiedBuyer.",
              verifiedBuyer: true
            }
          ]
        }
      }
    });

    ["dark", "light"].forEach((theme) => {
      inst.setState({ previewTheme: theme });
      const vdom = inst.render();
      const cards = findNodesByClass(vdom, "cms-review-card");
      assert.strictEqual(cards.length, 6, `renders all 6 review cards in ${theme} theme`);

      const fullText = extractText(vdom);
      assert(!fullText.includes("ORD-1042"), `orderRef never renders as visible text (${theme})`);
      assert(!fullText.includes("ORD-1043"), `trimmed orderRef never renders (${theme})`);

      const expectVerified = [true, true, false, false, false, true];
      cards.forEach((card, i) => {
        const cardText = extractText(card);
        const hasBadge = cardText.includes("Verified Buyer");
        assert.strictEqual(
          hasBadge,
          expectVerified[i],
          `card ${i} Verified Buyer state in ${theme} theme`
        );
      });
    });
  }
);

// --- SECTION 9: CMS CONFIG COVERAGE & ZERO dangerouslySetInnerHTML ---
console.log("\n9. CMS Config Coverage & Security Invariants:");

runTest(
  "All 9 CMS sections in admin/config.yml enable live preview and have registered templates",
  () => {
    const cfg = yaml.load(fs.readFileSync(path.join(__dirname, "../admin/config.yml"), "utf8"));
    const sections = []
      .concat(cfg.collections || [])
      .concat((cfg.singletons || []).filter((s) => s && s.name));
    assert.strictEqual(
      sections.length,
      9,
      "Expected 9 CMS sections (2 collections + 7 singletons)"
    );
    sections.forEach((sec) => {
      const previewEnabled = !(sec.editor && sec.editor.preview === false);
      assert(previewEnabled, `CMS section '${sec.name}' must have editor.preview enabled`);
      assert(
        typeof ALL_PREVIEWS[sec.name] === "function",
        `CMS section '${sec.name}' must have a registered preview template`
      );
    });
  }
);

runTest("admin/preview-templates.js contains zero dangerouslySetInnerHTML", () => {
  const src = fs
    .readFileSync(path.join(__dirname, "../admin/preview-templates.js"), "utf8")
    .replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
  assert(!src.includes("dangerouslySetInnerHTML"), "Must never use dangerouslySetInnerHTML");
});

// --- SECTION 10: SITE SETTINGS PARITY, WORKSHOP TICKETING & JOURNAL DRAFT ---
console.log("\n10. Site Settings Section/Flag Parity, Workshop Ticketing & Journal Draft:");

function findNodesByProp(node, propName, propValue) {
  const matches = [];
  if (!node || typeof node !== "object") return matches;
  if (
    node.props &&
    Object.hasOwn(node.props, propName) &&
    (propValue === undefined || node.props[propName] === propValue)
  ) {
    matches.push(node);
  }
  if (Array.isArray(node.children)) {
    node.children.forEach((child) => {
      matches.push(...findNodesByProp(child, propName, propValue));
    });
  }
  return matches;
}

runTest(
  "ContentPreview covers all 11 top-level content sections in admin/config.yml with working tabs",
  () => {
    const cfg = yaml.load(fs.readFileSync(path.join(__dirname, "../admin/config.yml"), "utf8"));
    const contentSingleton = (cfg.singletons || []).find((s) => s && s.name === "content");
    assert(contentSingleton, "content singleton must exist in admin/config.yml");
    const schemaSections = (contentSingleton.fields || []).map((f) => f.name);
    assert(schemaSections.length >= 11, "Expected at least 11 top-level content sections");

    const realContent = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../assets/data/content.json"), "utf8")
    );
    const inst = new ContentPreview({ entry: { data: realContent } });
    const allVdom = inst.render();

    const tabs = findNodesByProp(allVdom, "data-section-tab");
    const tabIds = tabs.map((t) => t.props["data-section-tab"]);
    assert(tabIds.includes("all"), "ContentPreview must render an 'all' overview tab");

    schemaSections.forEach((secName) => {
      assert(
        tabIds.includes(secName),
        `ContentPreview must render a section tab for '${secName}' from admin/config.yml`
      );
      const rendered = findNodesByProp(allVdom, "data-content-section", secName);
      assert.strictEqual(
        rendered.length,
        1,
        `ContentPreview overview must render section '${secName}'`
      );
    });

    // Clicking an individual tab filters down to just that section
    const aboutTab = tabs.find((t) => t.props["data-section-tab"] === "about");
    aboutTab.props.onClick();
    const aboutOnlyVdom = inst.render();
    const visibleSections = findNodesByProp(aboutOnlyVdom, "data-content-section").map(
      (n) => n.props["data-content-section"]
    );
    assert.deepStrictEqual(
      visibleSections,
      ["about"],
      "Selecting the About tab must display only the about section"
    );
  }
);

runTest(
  "ContentPreview reflects edits in all 11 sections and never shadows about.bioHeading",
  () => {
    const sample = {
      site: { footerTagline: "Unique Footer Marker 101" },
      home: {
        heroTitle: "Unique Home Hero 102",
        story: { title: "Home Story Heading Should Not Shadow Bio" }
      },
      about: {
        heroTitle: "Unique About Hero 103",
        bioHeading: "Unique Bio Heading 104",
        bio: "Unique Bio Copy 105",
        bioImage: "assets/img/unisex-tshirt.jpg",
        secondaryImage: "assets/img/beard-salve.jpg",
        community: { title: "Unique About Community 106", quote: "Unique Quote 107" },
        closing: { title: "Unique About Closing 108" }
      },
      shop: { heroTitle: "Unique Shop Hero 109" },
      events: { heroTitle: "Unique Events Hero 110" },
      orders: { headline: "Unique Orders Headline 111", buttonText: "Send Magic Link 112" },
      contact: { heroTitle: "Unique Contact Hero 113", email: "hi@example.com" },
      faq: { heroTitle: "Unique FAQ Hero 114" },
      journal: { title: "Unique Journal Title 115", backLabel: "Back Marker 116" },
      search: {
        chipsTitle: "Unique Search Title 117",
        popularChips: [{ label: "Unique Chip 118", query: "salve" }]
      },
      legal: {
        privacy: { intro: "Unique Privacy Intro 119", lastUpdated: "Dec 25, 2026" },
        terms: { intro: "Unique Terms Intro 120" },
        policies: { intro: "Unique Policies Intro 121" }
      }
    };
    const inst = new ContentPreview({ entry: { data: sample } });
    const text = extractText(inst.render());
    [
      "Unique Footer Marker 101",
      "Unique Home Hero 102",
      "Home Story Heading Should Not Shadow Bio",
      "Unique About Hero 103",
      "Unique Bio Heading 104",
      "Unique Bio Copy 105",
      "Unique About Community 106",
      "Unique Quote 107",
      "Unique About Closing 108",
      "Unique Shop Hero 109",
      "Unique Events Hero 110",
      "Unique Orders Headline 111",
      "Send Magic Link 112",
      "Unique Contact Hero 113",
      "hi@example.com",
      "Unique FAQ Hero 114",
      "Unique Journal Title 115",
      "Back Marker 116",
      "Unique Search Title 117",
      "Unique Chip 118",
      "Unique Privacy Intro 119",
      "Unique Terms Intro 120",
      "Unique Policies Intro 121"
    ].forEach((needle) => {
      assert(text.includes(needle), `ContentPreview must render '${needle}'`);
    });
  }
);

runTest(
  "ContentPreview renders all 24 enable* flags plus showLiveStock from admin/config.yml with accurate on/off states",
  () => {
    const cfg = yaml.load(fs.readFileSync(path.join(__dirname, "../admin/config.yml"), "utf8"));
    const contentSingleton = (cfg.singletons || []).find((s) => s && s.name === "content");
    const siteField = (contentSingleton.fields || []).find((f) => f && f.name === "site");
    const schemaFlags = (siteField.fields || [])
      .filter((f) => f && (f.name.startsWith("enable") || f.name === "showLiveStock"))
      .map((f) => f.name);
    const enableOnly = schemaFlags.filter((n) => n.startsWith("enable"));
    assert(enableOnly.length >= 24, "Expected at least 24 enable* flags in admin/config.yml");

    // All ON
    const allOnSite = {};
    schemaFlags.forEach((k) => {
      allOnSite[k] = true;
    });
    const vdomOn = new ContentPreview({ entry: { data: { site: allOnSite } } }).render();
    schemaFlags.forEach((flagKey) => {
      const nodes = findNodesByProp(vdomOn, "data-flag-key", flagKey);
      assert.strictEqual(
        nodes.length,
        1,
        `ContentPreview must render switch pill for '${flagKey}'`
      );
      assert.strictEqual(
        nodes[0].props["data-flag-on"],
        "true",
        `Switch '${flagKey}' must report on when set to true`
      );
    });

    // All OFF
    const allOffSite = {};
    schemaFlags.forEach((k) => {
      allOffSite[k] = false;
    });
    const vdomOff = new ContentPreview({ entry: { data: { site: allOffSite } } }).render();
    schemaFlags.forEach((flagKey) => {
      const nodes = findNodesByProp(vdomOff, "data-flag-key", flagKey);
      assert.strictEqual(
        nodes[0].props["data-flag-on"],
        "false",
        `Switch '${flagKey}' must report off when set to false`
      );
      assert(
        String(nodes[0].props.className || "").includes("is-muted"),
        `Switch '${flagKey}' must have is-muted class when off`
      );
    });
  }
);

runTest(
  "ContentPreview renders all 5 announcement accents, safe/rejected banner links, and seasonal placement badges in dark and light themes",
  () => {
    const accents = ["default", "whiskey", "moss", "lavender", "rust"];
    accents.forEach((accent) => {
      const inst = new ContentPreview({
        entry: {
          data: {
            site: {
              announcement: {
                enabled: true,
                text: "Promo for " + accent,
                accent,
                link: "shop.html"
              }
            }
          }
        }
      });
      ["dark", "light"].forEach((theme) => {
        inst.setState({ previewTheme: theme });
        const vdom = inst.render();
        assert.strictEqual(vdom.props["data-preview-theme"], theme);
        const banners = findNodesByClass(vdom, "cms-banner-announcement");
        assert.strictEqual(banners.length, 1, `Expected announcement banner for ${accent}`);
        const cls = String(banners[0].props.className || "");
        if (accent === "default") {
          assert(
            !cls.includes("announcement-accent-"),
            `default accent must not add announcement-accent-* class (got '${cls}')`
          );
          assert.strictEqual(
            banners[0].props["data-banner-accent"],
            undefined,
            "default accent must omit data-banner-accent"
          );
        } else {
          assert(
            cls.includes("announcement-accent-" + accent),
            `${accent} must add announcement-accent-${accent} class (got '${cls}')`
          );
          assert.strictEqual(
            banners[0].props["data-banner-accent"],
            accent,
            `${accent} must set data-banner-accent='${accent}'`
          );
        }
        const links = findNodesByProp(banners[0], "data-banner-link", "/shop.html");
        assert.strictEqual(links.length, 1, `Expected safe link label on ${accent} (${theme})`);
      });
    });

    // Unrecognized, missing, and prototype-key accents fall back to default; unsafe links are dropped
    [undefined, "", "neon-pink", "toString", "__proto__"].forEach((badAccent) => {
      const vdom = new ContentPreview({
        entry: {
          data: {
            site: {
              announcement: {
                enabled: true,
                text: "Fallback test",
                accent: badAccent,
                link: "javascript:alert(1)"
              },
              seasonalNotice: {
                enabled: true,
                text: "Unsafe seasonal link",
                link: "data:text/html,<script>alert(1)</script>",
                showInHeader: false,
                showInCart: false
              }
            }
          }
        }
      }).render();
      const ann = findNodesByClass(vdom, "cms-banner-announcement")[0];
      assert(
        !String(ann.props.className || "").includes("announcement-accent-"),
        `Invalid accent '${String(badAccent)}' must fall back to default`
      );
      assert.strictEqual(ann.props["data-banner-accent"], undefined);
      assert.strictEqual(
        findNodesByClass(vdom, "cms-banner-link").length,
        0,
        "Unsafe javascript: and data: banner links must be dropped"
      );
      const text = extractText(vdom);
      assert(!text.includes("javascript:"), "javascript: link must not appear in preview text");
      assert(!text.includes("data:text/html"), "data: link must not appear in preview text");
    });

    // Seasonal placement badge matrix: header only, cart only, both, neither
    const placementCases = [
      { showInHeader: true, showInCart: false, expected: ["header"], inactive: false },
      { showInHeader: false, showInCart: true, expected: ["cart"], inactive: false },
      { showInHeader: true, showInCart: true, expected: ["header", "cart"], inactive: false },
      { showInHeader: false, showInCart: false, expected: ["none"], inactive: true }
    ];
    placementCases.forEach(({ showInHeader, showInCart, expected, inactive }) => {
      const vdom = new ContentPreview({
        entry: {
          data: {
            site: {
              seasonalNotice: {
                enabled: true,
                text: "Foraging break",
                link: "events.html",
                showInHeader,
                showInCart
              }
            }
          }
        }
      }).render();
      const seasonalBars = findNodesByClass(vdom, "cms-banner-seasonal");
      assert.strictEqual(seasonalBars.length, 1, "Enabled seasonal notice must stay visible");
      const pills = findNodesByProp(seasonalBars[0], "data-seasonal-placement");
      assert.deepStrictEqual(
        pills.map((p) => p.props["data-seasonal-placement"]),
        expected,
        `Placement badges mismatch for header=${showInHeader}, cart=${showInCart}`
      );
      if (inactive) {
        assert(
          String(pills[0].props.className || "").includes("is-inactive"),
          "Inactive placement badge must carry is-inactive class"
        );
      }
      assert.strictEqual(
        findNodesByProp(seasonalBars[0], "data-banner-link", "/events.html").length,
        1,
        "Seasonal notice must display sanitized link target"
      );
    });
  }
);

runTest(
  "ContentPreview renders site.logoMobile, site.ogImage, and home.featureImage with alt text and URL sanitization",
  () => {
    const getAsset = (p) => ({ url: "/resolved/" + p });
    const inst = new ContentPreview({
      getAsset,
      entry: {
        data: {
          site: {
            logoDesktop: "assets/img/logo.png",
            logoDesktopAlt: "Desktop Logo Alt",
            logoMobile: "assets/img/logo-mobile.png",
            logoMobileAlt: "Mobile Logo Alt",
            ogImage: "assets/img/og-image.jpg",
            ogImageAlt: "Social Share Alt"
          },
          home: {
            heroTitle: "Homepage",
            featureImage: "assets/img/shea-butter.jpg",
            featureImageAlt: "Hand-poured shea butter"
            // Intentionally omit home.story.title and home.story.body to verify image-only story card renders
          }
        }
      }
    });

    ["dark", "light"].forEach((theme) => {
      inst.setState({ previewTheme: theme });
      const vdom = inst.render();
      assert.strictEqual(vdom.props["data-preview-theme"], theme);

      const desktopWrap = findNodesByProp(vdom, "data-brand-media", "logoDesktop");
      const mobileWrap = findNodesByProp(vdom, "data-brand-media", "logoMobile");
      const ogWrap = findNodesByProp(vdom, "data-brand-media", "ogImage");
      assert.strictEqual(desktopWrap.length, 1, "Expected logoDesktop figure");
      assert.strictEqual(mobileWrap.length, 1, "Expected logoMobile figure");
      assert.strictEqual(ogWrap.length, 1, "Expected ogImage figure");

      const desktopImg = findNodesByType(desktopWrap[0], "img")[0];
      const mobileImg = findNodesByType(mobileWrap[0], "img")[0];
      const ogImg = findNodesByType(ogWrap[0], "img")[0];
      assert.strictEqual(desktopImg.props.src, "/resolved/assets/img/logo.png");
      assert.strictEqual(desktopImg.props.alt, "Desktop Logo Alt");
      assert.strictEqual(mobileImg.props.src, "/resolved/assets/img/logo-mobile.png");
      assert.strictEqual(mobileImg.props.alt, "Mobile Logo Alt");
      assert.strictEqual(ogImg.props.src, "/resolved/assets/img/og-image.jpg");
      assert.strictEqual(ogImg.props.alt, "Social Share Alt");

      const storyCards = findNodesByProp(vdom, "data-content-card", "home-story");
      assert.strictEqual(
        storyCards.length,
        1,
        "Story card must render when home.featureImage is set even if story title and body are blank"
      );
      const storyImgs = findNodesByProp(storyCards[0], "data-home-media", "featureImage");
      assert.strictEqual(storyImgs.length, 1, "Expected home.featureImage inside story card");
      assert.strictEqual(storyImgs[0].props.src, "/resolved/assets/img/shea-butter.jpg");
      assert.strictEqual(storyImgs[0].props.alt, "Hand-poured shea butter");
    });

    // Malicious image URLs on logoMobile, ogImage, and featureImage are replaced with safe placeholder
    const badVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            logoMobile: "javascript:alert(1)",
            ogImage: "data:text/html,<b>bad</b>"
          },
          home: {
            featureImage: "//evil.example/x.jpg"
          }
        }
      }
    }).render();
    findNodesByType(badVdom, "img").forEach((img) => {
      const src = String(img.props.src || "");
      assert.strictEqual(
        src,
        "/assets/img/placeholder-coming-soon-1200.png",
        `Malicious image URL must sanitize to placeholder, got '${src}'`
      );
    });
  }
);

runTest(
  "EventsPreview renders workshop ticketing states, storefront-aligned dates, RSVP links, SEO image notes, and archive truncation",
  () => {
    const inst = new EventsPreview({
      now: "2026-10-01T12:00:00Z",
      getAsset: (p) => ({ url: "/resolved/" + p }),
      entry: {
        data: {
          upcoming: [
            {
              name: "Autumn Weekend Market",
              date: "2026-10-17",
              endDate: "2026-10-18",
              url: "https://example.com/rsvp",
              image: "assets/img/market.jpg",
              imageAlt: "Outdoor market table"
            },
            {
              name: "Uncommon Holiday Market",
              date: "2026-12-05",
              endDate: "2026-12-06",
              dateLabel: "December 5–6, 2026 · Sat & Sun, 10am–4pm",
              url: "https://example.com/holiday-market",
              image: "assets/img/holiday-flyer.jpg"
            },
            {
              name: "No Link Market",
              date: "2026-10-24T10:00",
              dateLabel: "October 24, 2026",
              ticketUrl: "https://example.com/ignored-ticket-url"
            },
            {
              name: "Unsafe Link Market",
              date: "2026-10-31",
              url: "javascript:alert(1)"
            }
          ],
          workshops: [
            {
              name: "Sold Out Salve Class",
              date: "2026-11-01",
              price: 45,
              spots: 0,
              image: "assets/img/salve-class.jpg",
              imageAlt: "Salve pouring jars"
            },
            {
              name: "Low Stock Soak Class",
              date: "2026-11-08",
              endDate: "2026-11-09",
              dateLabel: "Sun Nov 8",
              price: 55,
              spots: 3
            },
            {
              name: "Final Spot Class",
              date: "2026-11-12",
              price: 40,
              spots: 1
            },
            {
              name: "Open Spots Class",
              date: "2026-11-15",
              price: 60,
              spots: 12
            },
            {
              name: "External Ticket Class",
              date: "2026-11-22",
              price: 35,
              ticketUrl: "https://square.link/u/workshop"
            },
            {
              name: "Coming Soon Blank Spots",
              date: "2026-11-29",
              price: 50,
              spots: ""
            },
            {
              name: "Evil Image Workshop",
              date: "2026-12-06",
              image: "javascript:alert(1)"
            }
          ],
          past: Array.from({ length: 22 }, (_, i) => ({
            name: "Archived Market #" + (i + 1),
            date: "2025-12-" + String(22 - i).padStart(2, "0"),
            dateLabel: "December " + (22 - i) + ", 2025 · 11am–4pm",
            url: "https://example.com/past-rsvp",
            ticketUrl: "https://example.com/past-ticket"
          }))
        }
      }
    });

    const vdom = inst.render();
    const cards = findNodesByClass(vdom, "cms-event-card");
    const cardByName = (needle) => cards.find((c) => extractText(c).includes(needle));

    // Upcoming multi-day market without dateLabel falls back to ISO range, renders RSVP button, omits banner <img>, and shows SEO metadata note with alt
    const marketCard = cardByName("Autumn Weekend Market");
    assert(
      extractText(marketCard).includes("2026-10-17 – 2026-10-18"),
      "Blank dateLabel falls back to multi-day ISO date range"
    );
    assert(
      extractText(marketCard).includes("More Info / RSVP"),
      "Upcoming event with valid ev.url renders More Info / RSVP button"
    );
    assert.strictEqual(
      findNodesByType(marketCard, "img").length,
      0,
      "Event card must not render phantom banner <img> elements"
    );
    const marketSeoNotes = findNodesByClass(marketCard, "cms-event-seo-note");
    assert.strictEqual(marketSeoNotes.length, 1, "Valid ev.image renders SEO metadata note");
    assert(
      extractText(marketSeoNotes[0]).includes(
        "Google Search image attached · Not shown on live card · Alt: Outdoor market table"
      ),
      "SEO metadata note includes alt text when provided"
    );

    // Multi-day event with formatted dateLabel must NOT append raw ISO endDate
    const holidayCard = cardByName("Uncommon Holiday Market");
    const holidayText = extractText(holidayCard);
    assert(
      holidayText.includes("December 5–6, 2026 · Sat & Sun, 10am–4pm"),
      "Formatted multi-day dateLabel preserved verbatim"
    );
    assert(
      !holidayText.includes("2026-12-06"),
      "Formatted dateLabel must not append raw ISO endDate suffix"
    );
    assert(
      holidayText.includes("More Info / RSVP"),
      "Upcoming holiday market renders More Info / RSVP button"
    );
    const holidaySeoNotes = findNodesByClass(holidayCard, "cms-event-seo-note");
    assert.strictEqual(holidaySeoNotes.length, 1, "Valid ev.image without alt renders SEO note");
    assert.strictEqual(
      extractText(holidaySeoNotes[0]),
      "Google Search image attached · Not shown on live card"
    );

    // Upcoming event without ev.url (even with ev.ticketUrl) renders no RSVP button; ISO start time appends when dateLabel lacks hours
    const noLinkCard = cardByName("No Link Market");
    assert(
      extractText(noLinkCard).includes("October 24, 2026 · from 10am"),
      "dateLabel without hours appends start time from ISO date matching eventDateLabelWithTime"
    );
    assert.strictEqual(
      findNodesByClass(noLinkCard, "cms-preview-inert-btn").length,
      0,
      "Upcoming event without ev.url must not render RSVP or Get Tickets button"
    );

    // Unsafe ev.url must not render RSVP button
    const unsafeLinkCard = cardByName("Unsafe Link Market");
    assert.strictEqual(
      findNodesByClass(unsafeLinkCard, "cms-preview-inert-btn").length,
      0,
      "Upcoming event with unsafe ev.url must not render RSVP button"
    );

    // Sold Out (spots === 0) + SEO image note without banner <img>
    const soldOutCard = cardByName("Sold Out Salve Class");
    assert(extractText(soldOutCard).includes("Sold Out"), "spots: 0 renders Sold Out button");
    assert(extractText(soldOutCard).includes("Sold out"), "spots: 0 renders Sold out notice");
    assert(
      !extractText(soldOutCard).includes("Buy Tickets"),
      "spots: 0 must not render Buy Tickets"
    );
    assert.strictEqual(
      findNodesByType(soldOutCard, "img").length,
      0,
      "Workshop card must not render phantom banner <img>"
    );
    const soldOutSeoNotes = findNodesByClass(soldOutCard, "cms-event-seo-note");
    assert.strictEqual(soldOutSeoNotes.length, 1, "Workshop ev.image renders SEO metadata note");
    assert(
      extractText(soldOutSeoNotes[0]).includes("Alt: Salve pouring jars"),
      "Workshop SEO metadata note includes imageAlt"
    );

    // Low stock (spots === 3) + dateLabel preserved without ISO endDate suffix
    const lowStockCard = cardByName("Low Stock Soak Class");
    assert(
      extractText(lowStockCard).includes("Only 3 spots left"),
      "spots: 3 renders low-stock notice"
    );
    assert(
      extractText(lowStockCard).includes("Buy Tickets — $55"),
      "spots: 3 renders Buy Tickets CTA"
    );
    assert(
      extractText(lowStockCard).includes("Sun Nov 8") &&
        !extractText(lowStockCard).includes("2026-11-09"),
      "Workshop dateLabel must not append raw ISO endDate"
    );

    // Singular low stock (spots === 1)
    const oneSpotCard = cardByName("Final Spot Class");
    assert(extractText(oneSpotCard).includes("Only 1 spot left"), "spots: 1 uses singular 'spot'");
    assert(
      extractText(oneSpotCard).includes("Buy Tickets — $40"),
      "spots: 1 renders Buy Tickets CTA"
    );

    // Normal stock (spots === 12)
    const openCard = cardByName("Open Spots Class");
    assert(
      extractText(openCard).includes("Buy Tickets — $60"),
      "spots: 12 renders Buy Tickets CTA"
    );
    assert(!extractText(openCard).includes("Only 12"), "spots: 12 does not show low-stock warning");

    // External ticketUrl
    const extCard = cardByName("External Ticket Class");
    assert(
      extractText(extCard).includes("Get Tickets — $35"),
      "Valid ticketUrl renders Get Tickets CTA"
    );

    // Blank spots -> Tickets coming soon
    const soonCard = cardByName("Coming Soon Blank Spots");
    assert(
      extractText(soonCard).includes("Tickets coming soon"),
      "Blank spots renders Tickets coming soon"
    );
    assert(
      !extractText(soonCard).includes("Sold Out") && !extractText(soonCard).includes("Buy Tickets"),
      "Blank spots must never render Sold Out or Buy Tickets"
    );

    // Malicious image URL sanitized: zero <img> tags and zero SEO image note
    const evilCard = cardByName("Evil Image Workshop");
    assert.strictEqual(findNodesByType(evilCard, "img").length, 0);
    assert.strictEqual(
      findNodesByClass(evilCard, "cms-event-seo-note").length,
      0,
      "Malicious ev.image URL must not render SEO image metadata note"
    );

    // Past events archive: 22 entries -> 12 rendered past cards, zero action buttons, and +10 archive truncation notice
    const pastCards = findNodesByClass(vdom, "is-past");
    assert.strictEqual(pastCards.length, 12, "Past events grid slices to 12 cards");
    pastCards.forEach((pc) => {
      assert.strictEqual(
        findNodesByClass(pc, "cms-preview-inert-btn").length,
        0,
        "Past event cards must not render action buttons"
      );
    });
    const archiveNotes = findNodesByClass(vdom, "cms-event-archive-note");
    assert.strictEqual(archiveNotes.length, 1, "Archive truncation notice rendered when past > 12");
    assert(
      extractText(archiveNotes[0]).includes("+10 more past events in archive"),
      "Archive truncation notice displays exact omitted count (+10 more past events in archive)"
    );

    // Boundary check: 13 past events uses singular "event", 12 past events omits archive notice
    const inst13 = new EventsPreview({
      entry: {
        data: {
          past: Array.from({ length: 13 }, (_, i) => ({ name: "Past #" + (i + 1) }))
        }
      }
    });
    const note13 = findNodesByClass(inst13.render(), "cms-event-archive-note");
    assert.strictEqual(note13.length, 1, "13 past events renders archive truncation notice");
    assert(
      extractText(note13[0]).includes("+1 more past event in archive"),
      "13 past events uses singular 'event'"
    );

    const inst12 = new EventsPreview({
      entry: {
        data: {
          past: Array.from({ length: 12 }, (_, i) => ({ name: "Past #" + (i + 1) }))
        }
      }
    });
    assert.strictEqual(
      findNodesByClass(inst12.render(), "cms-event-archive-note").length,
      0,
      "12 or fewer past events omits archive truncation notice"
    );
  }
);

runTest(
  "EventsPreview shows editor-only diagnostic callouts for partial, overridden, and invalid workshop tickets",
  () => {
    const inst = new EventsPreview({
      now: "2026-10-01T12:00:00Z",
      entry: {
        data: {
          workshops: [
            {
              name: "Price Only Workshop",
              date: "2026-11-10",
              price: 60,
              spots: ""
            },
            {
              name: "Spots Only Workshop",
              date: "2026-11-11",
              spots: 8
            },
            {
              name: "External Override Workshop",
              date: "2026-11-12",
              price: 55,
              spots: 10,
              ticketUrl: "https://square.link/u/override"
            },
            {
              name: "Invalid Values Workshop",
              date: "2026-11-13",
              price: 0,
              spots: 2.5
            },
            {
              name: "Unsafe Link Workshop",
              date: "2026-11-14",
              price: 40,
              ticketUrl: "javascript:alert(1)"
            },
            {
              name: "Intentional Draft Workshop",
              date: "2026-11-15"
            },
            {
              name: "Clean On-Site Workshop",
              date: "2026-11-16",
              price: 50,
              spots: 12
            },
            {
              name: "Clean External Workshop",
              date: "2026-11-17",
              price: 60,
              ticketUrl: "https://checkout.square.site/merchant/TEST/checkout/123"
            }
          ]
        }
      }
    });

    const vdom = inst.render();
    const cards = findNodesByClass(vdom, "cms-event-card");
    const cardByName = (needle) => cards.find((c) => extractText(c).includes(needle));
    const diagOf = (needle) => findNodesByClass(cardByName(needle), "cms-event-ticket-diagnostic");

    const priceOnlyDiag = diagOf("Price Only Workshop");
    assert.strictEqual(priceOnlyDiag.length, 1, "Price without spots must render diagnostic note");
    assert(
      extractText(priceOnlyDiag[0]).includes("Tickets available is missing"),
      "Price without spots diagnostic must explain Tickets available is missing"
    );
    assert.strictEqual(priceOnlyDiag[0].props.role, "status");

    const spotsOnlyDiag = diagOf("Spots Only Workshop");
    assert.strictEqual(spotsOnlyDiag.length, 1, "Spots without price must render diagnostic note");
    assert(
      extractText(spotsOnlyDiag[0]).includes("Ticket price is missing"),
      "Spots without price diagnostic must explain Ticket price is missing"
    );

    const overrideDiag = diagOf("External Override Workshop");
    assert.strictEqual(overrideDiag.length, 1, "External link + spots must render override note");
    assert(
      extractText(overrideDiag[0]).includes("Outside ticket link overrides Tickets available"),
      "Override diagnostic must explain that external link disables on-site checkout"
    );

    const invalidDiag = diagOf("Invalid Values Workshop");
    assert.strictEqual(invalidDiag.length, 1, "Invalid price/spots must render error diagnostic");
    assert.strictEqual(invalidDiag[0].props.role, "alert");
    assert(
      String(invalidDiag[0].props.className).includes("is-error"),
      "Invalid ticket values diagnostic must have is-error class"
    );

    const unsafeDiag = diagOf("Unsafe Link Workshop");
    assert.strictEqual(unsafeDiag.length, 1, "Unsafe ticketUrl must render error diagnostic");
    assert.strictEqual(unsafeDiag[0].props.role, "alert");

    assert.strictEqual(
      diagOf("Intentional Draft Workshop").length,
      0,
      "Intentional blank coming-soon workshop must not render diagnostic callout"
    );
    assert.strictEqual(
      diagOf("Clean On-Site Workshop").length,
      0,
      "Active on-site workshop must not render diagnostic callout"
    );
    assert.strictEqual(
      diagOf("Clean External Workshop").length,
      0,
      "External workshop without spots must not render diagnostic callout"
    );
  }
);

runTest(
  "EventsPreview renders pickup cutoff deadlines, overrides, blank-hours fallbacks, and closed notices on upcoming and workshop cards only",
  () => {
    const inst = new EventsPreview({
      // Sat Oct 17, 2026 at 10:00 AM EDT (14:00 UTC)
      now: "2026-10-17T14:00:00Z",
      entry: {
        data: {
          upcoming: [
            {
              name: "Default Cutoff Market",
              date: "2026-10-24",
              dateLabel: "October 24, 2026 · 10am–4pm",
              url: "https://example.com/default-market"
            },
            {
              name: "Override Cutoff Market",
              date: "2026-10-25",
              dateLabel: "October 25, 2026 · 10am–4pm",
              pickupCutoffHours: 24,
              url: "https://example.com/override-market"
            },
            {
              name: "Zero Hour Fallback Market",
              date: "2026-10-31",
              dateLabel: "October 31, 2026",
              pickupCutoffHours: 0
            },
            {
              name: "Closed Cutoff Market",
              date: "2026-10-17",
              dateLabel: "October 17, 2026 · 11am–5pm",
              url: "https://example.com/closed-market"
            },
            {
              name: "Dateless Standing Market",
              dateLabel: "Every Saturday · 9am–1pm"
            },
            {
              name: "Auto-Archived Past Market",
              date: "2026-10-10",
              dateLabel: "October 10, 2026 · 10am–4pm"
            }
          ],
          workshops: [
            {
              name: "Open Cutoff Workshop",
              date: "2026-10-24",
              dateLabel: "October 24, 2026 · 6pm–8pm",
              price: 45,
              spots: 6
            },
            {
              name: "Closed Cutoff Workshop",
              date: "2026-10-17",
              dateLabel: "October 17, 2026 · 6pm–8pm",
              price: 55,
              spots: 4
            }
          ],
          past: [
            {
              name: "Explicit Past Market",
              date: "2026-09-12",
              dateLabel: "September 12, 2026 · 10am–4pm"
            }
          ]
        }
      }
    });

    const vdom = inst.render();
    const cards = findNodesByClass(vdom, "cms-event-card");
    const cardByName = (needle) => cards.find((c) => extractText(c).includes(needle));
    const cutoffsOf = (needle) => findNodesByClass(cardByName(needle), "cms-event-pickup-cutoff");

    // 1. Default 6 PM ET evening-before cutoff
    const defaultCutoffs = cutoffsOf("Default Cutoff Market");
    assert.strictEqual(
      defaultCutoffs.length,
      1,
      "Default upcoming market renders cutoff paragraph"
    );
    assert.strictEqual(
      extractText(defaultCutoffs[0]),
      "Pre-order pickup closes Fri, Oct 23, 6 PM ET",
      "Blank pickupCutoffHours defaults to 6 PM ET the evening before"
    );
    assert(
      !String(defaultCutoffs[0].props.className).includes("is-closed"),
      "Open cutoff must not include is-closed class"
    );

    // 2. Explicit pickupCutoffHours override (24h before 10am ET -> Sat Oct 24, 10 AM ET)
    const overrideCutoffs = cutoffsOf("Override Cutoff Market");
    assert.strictEqual(overrideCutoffs.length, 1, "Override market renders cutoff paragraph");
    assert.strictEqual(
      extractText(overrideCutoffs[0]),
      "Pre-order pickup closes Sat, Oct 24, 10 AM ET",
      "pickupCutoffHours: 24 counts back from 10am ET start"
    );

    // 3. pickupCutoffHours: 0 with blank hours falls back to 9 AM ET start
    const zeroCutoffs = cutoffsOf("Zero Hour Fallback Market");
    assert.strictEqual(zeroCutoffs.length, 1, "Zero-hour override market renders cutoff paragraph");
    assert.strictEqual(
      extractText(zeroCutoffs[0]),
      "Pre-order pickup closes Sat, Oct 31, 9 AM ET",
      "pickupCutoffHours: 0 with blank hours falls back to 9 AM ET"
    );

    // 4. Closed market notice
    const closedMarketCutoffs = cutoffsOf("Closed Cutoff Market");
    assert.strictEqual(closedMarketCutoffs.length, 1, "Closed market renders cutoff paragraph");
    assert.strictEqual(
      extractText(closedMarketCutoffs[0]),
      "Pre-order pickup for this market has closed — shop in person at the booth!",
      "Closed market renders storefront booth copy"
    );
    assert(
      String(closedMarketCutoffs[0].props.className).includes("is-closed"),
      "Closed market cutoff carries is-closed class"
    );

    // 5. Open workshop cutoff and card placement (after ticketNoticeEl, before ticketCtaEl)
    const openWorkshopCard = cardByName("Open Cutoff Workshop");
    const openWorkshopCutoffs = cutoffsOf("Open Cutoff Workshop");
    assert.strictEqual(openWorkshopCutoffs.length, 1, "Open workshop renders cutoff paragraph");
    assert.strictEqual(
      extractText(openWorkshopCutoffs[0]),
      "Pre-order pickup closes Fri, Oct 23, 6 PM ET",
      "Open workshop defaults to 6 PM ET evening-before cutoff"
    );
    const workshopChildren = openWorkshopCard.children.filter(Boolean);
    const spotsIdx = workshopChildren.findIndex((n) =>
      String(n && n.props && n.props.className).includes("cms-event-spots")
    );
    const cutoffIdx = workshopChildren.findIndex((n) =>
      String(n && n.props && n.props.className).includes("cms-event-pickup-cutoff")
    );
    const ctaIdx = workshopChildren.findIndex((n) =>
      String(n && n.props && n.props.className).includes("cms-preview-inert-btn")
    );
    assert(
      spotsIdx >= 0 && cutoffIdx === spotsIdx + 1 && ctaIdx === cutoffIdx + 1,
      "Pickup cutoff must render immediately after ticketNoticeEl and before ticketCtaEl"
    );

    // 6. Closed workshop notice
    const closedWorkshopCutoffs = cutoffsOf("Closed Cutoff Workshop");
    assert.strictEqual(closedWorkshopCutoffs.length, 1, "Closed workshop renders cutoff paragraph");
    assert.strictEqual(
      extractText(closedWorkshopCutoffs[0]),
      "Pre-order pickup for this event has closed.",
      "Closed workshop renders storefront workshop copy"
    );
    assert(
      String(closedWorkshopCutoffs[0].props.className).includes("is-closed"),
      "Closed workshop cutoff carries is-closed class"
    );

    // 7. Dateless standing market omits pickup cutoff
    assert.strictEqual(
      cutoffsOf("Dateless Standing Market").length,
      0,
      "Dateless standing market must omit pickup cutoff paragraph"
    );

    // 8. Past and auto-archived cards omit pickup cutoff
    assert.strictEqual(
      cutoffsOf("Auto-Archived Past Market").length,
      0,
      "Auto-archived card must omit pickup cutoff paragraph"
    );
    assert.strictEqual(
      cutoffsOf("Explicit Past Market").length,
      0,
      "Explicit past card must omit pickup cutoff paragraph"
    );
  }
);

runTest(
  "EventsPreview mirrors storefront Eastern-time auto-archiving, sorting, workshop-only empty-state hiding, and malformed-date stability",
  () => {
    // 1. Eastern-time EST & EDT day cutoff boundaries + same-day closing time + multi-day endDate
    const frozenUpcoming = Object.freeze({
      name: "Midnight EST Market",
      date: "2026-12-11",
      dateLabel: "December 11, 2026",
      emoji: "🕯️",
      url: "https://example.com/rsvp"
    });
    const frozenMultiDay = Object.freeze({
      name: "Two-Day Holiday Market",
      date: "2026-12-10",
      endDate: "2026-12-12",
      dateLabel: "December 10–12, 2026",
      url: "https://example.com/two-day"
    });
    const frozenWorkshop = Object.freeze({
      name: "Yuletide Gathering Workshop",
      date: "2026-12-11",
      endDate: "2026-12-11",
      dateLabel: "December 11, 2026 · Friday, 6:30pm–8:30pm",
      emoji: "🌲",
      price: 60,
      ticketUrl: "https://checkout.square.site/merchant/TEST/checkout/123"
    });

    // At 2026-12-12T01:29:00Z (8:29pm EST on Dec 11): all three are still active
    const beforeCloseVdom = new EventsPreview({
      now: "2026-12-12T01:29:00Z",
      entry: {
        data: {
          upcoming: [frozenUpcoming, frozenMultiDay],
          workshops: [frozenWorkshop],
          past: []
        }
      }
    }).render();
    assert.strictEqual(
      findNodesByClass(beforeCloseVdom, "is-past").length,
      0,
      "At 8:29pm EST on Dec 11, Dec 11 workshop (closes 8:30pm), Dec 11 market, and Dec 10–12 market must all remain active"
    );
    assert(
      extractText(beforeCloseVdom).includes("Get Tickets — $60"),
      "Active workshop before closing time renders Get Tickets CTA"
    );
    // Soonest-first sort check: Two-Day Holiday Market (Dec 10) must come before Midnight EST Market (Dec 11)
    const activeNames = findNodesByClass(beforeCloseVdom, "cms-event-name").map((n) =>
      extractText(n).trim()
    );
    assert(
      activeNames[0].includes("Two-Day Holiday Market") &&
        activeNames[1].includes("Midnight EST Market"),
      "Active upcoming markets must sort soonest-first by ev.date"
    );

    // At 2026-12-12T01:31:00Z (8:31pm EST on Dec 11): workshop auto-archives, no-closing-time market stays active
    const afterCloseVdom = new EventsPreview({
      now: "2026-12-12T01:31:00Z",
      entry: {
        data: {
          upcoming: [frozenUpcoming, frozenMultiDay],
          workshops: [frozenWorkshop],
          past: []
        }
      }
    }).render();
    const pastAfterClose = findNodesByClass(afterCloseVdom, "is-past");
    assert.strictEqual(
      pastAfterClose.length,
      1,
      "At 8:31pm EST on Dec 11, workshop closing at 8:30pm must auto-archive while same-day market without closing time stays active"
    );
    const archivedWsText = extractText(pastAfterClose[0]);
    assert(
      archivedWsText.includes("Yuletide Gathering Workshop") &&
        !archivedWsText.includes("🌲") &&
        !archivedWsText.includes("Get Tickets"),
      "Auto-archived workshop must render as past card without emoji or Get Tickets CTA"
    );
    assert(
      archivedWsText.includes("Workshop"),
      "Auto-archived workshop without explicit ev.type preserves Workshop badge"
    );
    assert(
      archivedWsText.includes("Auto-archived on live site · Still in Workshops list"),
      "Auto-archived workshop must display CMS-only auto-archive badge"
    );
    assert.strictEqual(
      findNodesByClass(pastAfterClose[0], "cms-preview-inert-btn").length,
      0,
      "Auto-archived workshop must not render any action buttons"
    );

    // At 2026-12-12T04:30:00Z (11:30pm EST on Dec 11): Midnight EST Market is STILL active (still Dec 11 in Eastern!)
    const lateEstVdom = new EventsPreview({
      now: "2026-12-12T04:30:00Z",
      entry: { data: { upcoming: [frozenUpcoming], workshops: [], past: [] } }
    }).render();
    assert.strictEqual(
      findNodesByClass(lateEstVdom, "is-past").length,
      0,
      "At 11:30pm EST (04:30 UTC next day), same-day market without closing time must stay active"
    );

    // At 2026-12-12T05:01:00Z (12:01am EST on Dec 12): Midnight EST Market auto-archives, Two-Day (endDate Dec 12) stays active
    const nextDayEstVdom = new EventsPreview({
      now: "2026-12-12T05:01:00Z",
      entry: {
        data: {
          upcoming: [frozenUpcoming, frozenMultiDay],
          workshops: [],
          past: []
        }
      }
    }).render();
    const pastNextDay = findNodesByClass(nextDayEstVdom, "is-past");
    assert.strictEqual(
      pastNextDay.length,
      1,
      "At 12:01am EST on Dec 12, Dec 11 market auto-archives while Dec 10–12 multi-day market stays active through endDate"
    );
    const archivedMarketText = extractText(pastNextDay[0]);
    assert(
      archivedMarketText.includes("Midnight EST Market") &&
        !archivedMarketText.includes("🕯️") &&
        !archivedMarketText.includes("More Info / RSVP") &&
        archivedMarketText.includes("Auto-archived on live site · Still in Upcoming list"),
      "Auto-archived upcoming market removes emoji/RSVP CTA and shows Upcoming auto-archive badge"
    );
    assert.strictEqual(
      "autoArchivedFrom" in frozenUpcoming || "autoArchivedFrom" in frozenWorkshop,
      false,
      "Auto-archiving must not mutate source entry objects"
    );

    // EDT summer boundary check: 2026-07-05T03:30:00Z is July 4 11:30pm EDT (active); 04:01Z is July 5 12:01am EDT (archived)
    const summerEv = { name: "July 4th Market", date: "2026-07-04" };
    assert.strictEqual(
      findNodesByClass(
        new EventsPreview({
          now: "2026-07-05T03:30:00Z",
          entry: { data: { upcoming: [summerEv] } }
        }).render(),
        "is-past"
      ).length,
      0,
      "At 11:30pm EDT (03:30 UTC), July 4 event stays active"
    );
    assert.strictEqual(
      findNodesByClass(
        new EventsPreview({
          now: "2026-07-05T04:01:00Z",
          entry: { data: { upcoming: [summerEv] } }
        }).render(),
        "is-past"
      ).length,
      1,
      "At 12:01am EDT (04:01 UTC), July 4 event auto-archives"
    );

    // 2. Workshop-only empty-markets suppression + soonest-first workshop sorting
    const workshopOnlyVdom = new EventsPreview({
      now: "2026-12-30T16:00:00Z",
      entry: {
        data: {
          upcoming: [{ name: "Expired Market", date: "2026-12-01" }],
          workshops: [
            { name: "Later Workshop", date: "2027-02-15", price: 50, spots: 10 },
            { name: "Sooner Workshop", date: "2027-01-10", price: 45, spots: 8 }
          ],
          past: []
        }
      }
    }).render();
    const workshopOnlyText = extractText(workshopOnlyVdom);
    assert(
      !workshopOnlyText.includes("No upcoming markets listed right now"),
      "Must hide empty-markets notice when only workshops remain active"
    );
    assert(
      !workshopOnlyText.includes("Upcoming Markets & Pop-Ups"),
      "Must omit empty Upcoming Markets section when active workshops exist"
    );
    const activeWsCards = findNodesByClass(workshopOnlyVdom, "cms-event-card").filter(
      (c) => !String(c.props.className).includes("is-past")
    );
    assert.strictEqual(activeWsCards.length, 2, "Both future workshops remain active");
    assert(
      extractText(activeWsCards[0]).includes("Sooner Workshop") &&
        extractText(activeWsCards[1]).includes("Later Workshop"),
      "Active workshops must sort soonest-first"
    );

    // 3. Past newest-first sorting, 12-card slice, and combined truncation count (12 past + 1 auto-archived = 13 -> +1 more)
    const pastArchiveVdom = new EventsPreview({
      now: "2026-12-30T16:00:00Z",
      entry: {
        data: {
          upcoming: [],
          workshops: [frozenWorkshop], // 2026-12-11
          past: [
            { name: "Older Past Event", date: "2025-05-01" },
            { name: "Newest Past Event", date: "2026-12-19" },
            ...Array.from({ length: 10 }, (_, i) => ({
              name: "Mid Past #" + (i + 1),
              date: "2026-01-" + String(10 + i).padStart(2, "0")
            }))
          ]
        }
      }
    }).render();
    const pastArchiveText = extractText(pastArchiveVdom);
    assert(
      pastArchiveText.includes("Recent Appearances (13)"),
      "Auto-archived entries must count toward Recent Appearances total"
    );
    assert(
      pastArchiveText.includes("+1 more past event in archive"),
      "Auto-archived entries must count toward archive truncation notice"
    );
    assert(
      pastArchiveText.includes("No upcoming markets listed right now"),
      "When both active markets and active workshops are empty, empty-markets notice must appear"
    );
    const sortedPastCards = findNodesByClass(pastArchiveVdom, "is-past");
    assert.strictEqual(sortedPastCards.length, 12, "Combined past list slices to 12 cards");
    assert(
      extractText(sortedPastCards[0]).includes("Newest Past Event") &&
        extractText(sortedPastCards[1]).includes("Yuletide Gathering Workshop"),
      "Combined past events must sort newest-first (Dec 19 before auto-archived Dec 11)"
    );

    // 4. Malformed or missing dates stay in their original section and preserve relative order
    const malformedVdom = new EventsPreview({
      now: "2026-12-30T16:00:00Z",
      entry: {
        data: {
          upcoming: [
            { name: "Blank Date First", date: "" },
            { name: "Valid Future Market", date: "2027-03-01" },
            { name: "Invalid Calendar Market", date: "2026-02-30" },
            { name: "Slash Date Market", date: "12/01/2025" },
            { name: "TBD Market", date: "TBD" }
          ],
          workshops: [],
          past: [
            { name: "Undated Past A", date: "" },
            { name: "Dated Past 2025", date: "2025-11-01" },
            { name: "Undated Past B", date: "not-a-date" }
          ]
        }
      }
    }).render();
    const malformedCards = findNodesByClass(malformedVdom, "cms-event-card");
    const malformedActive = malformedCards
      .filter((c) => !String(c.props.className).includes("is-past"))
      .map((c) => extractText(findNodesByClass(c, "cms-event-name")[0]).trim());
    assert.deepStrictEqual(
      malformedActive,
      [
        "Valid Future Market",
        "Blank Date First",
        "Invalid Calendar Market",
        "Slash Date Market",
        "TBD Market"
      ],
      "Blank and unparseable dates must stay in Upcoming and preserve relative order after valid dated events"
    );
    const malformedPast = malformedCards
      .filter((c) => String(c.props.className).includes("is-past"))
      .map((c) => extractText(findNodesByClass(c, "cms-event-name")[0]).trim());
    assert.deepStrictEqual(
      malformedPast,
      ["Dated Past 2025", "Undated Past A", "Undated Past B"],
      "Undated/unparseable past events must sort after dated past events and preserve relative order"
    );
  }
);

runTest(
  "JournalPreview renders Draft banner when data.draft is true and omits it otherwise",
  () => {
    const draftVdom = new JournalPreview({
      entry: { data: { title: "Unfinished Draft", draft: true, content: "Still writing..." } }
    }).render();
    const draftBanners = findNodesByClass(draftVdom, "cms-banner-draft");
    assert.strictEqual(draftBanners.length, 1, "Draft post must render cms-banner-draft banner");
    const bannerText = extractText(draftBanners[0]);
    assert(bannerText.includes("Draft"), "Draft banner must state Draft");
    assert(
      bannerText.includes("RSS") && bannerText.includes("sitemap"),
      "Draft banner must explain visibility exclusion"
    );

    const pubFalseVdom = new JournalPreview({
      entry: { data: { title: "Published Post", draft: false, content: "Live!" } }
    }).render();
    assert.strictEqual(
      findNodesByClass(pubFalseVdom, "cms-banner-draft").length,
      0,
      "draft: false must omit Draft banner"
    );

    const pubAbsentVdom = new JournalPreview({
      entry: { data: { title: "Legacy Published Post", content: "Live!" } }
    }).render();
    assert.strictEqual(
      findNodesByClass(pubAbsentVdom, "cms-banner-draft").length,
      0,
      "Absent draft field must omit Draft banner"
    );
  }
);

runTest(
  "ProductPreview renders Draft banner when data.draft is true and omits it otherwise",
  () => {
    const draftVdom = new ProductPreview({
      entry: { data: { name: "Seasonal Draft Salve", price: 18, draft: true } }
    }).render();
    const draftBanners = findNodesByClass(draftVdom, "cms-banner-draft");
    assert.strictEqual(draftBanners.length, 1, "Draft product must render cms-banner-draft banner");
    const bannerText = extractText(draftBanners[0]);
    assert(bannerText.includes("Draft"), "Product draft banner must state Draft");
    assert(
      bannerText.includes("gift sets") && bannerText.includes("sitemap"),
      "Product draft banner must explain live store, search, feeds, sitemap, and gift sets exclusion"
    );

    const pubFalseVdom = new ProductPreview({
      entry: { data: { name: "Live Salve", price: 18, draft: false } }
    }).render();
    assert.strictEqual(
      findNodesByClass(pubFalseVdom, "cms-banner-draft").length,
      0,
      "draft: false must omit Draft banner"
    );

    const pubAbsentVdom = new ProductPreview({
      entry: { data: { name: "Live Salve", price: 18 } }
    }).render();
    assert.strictEqual(
      findNodesByClass(pubAbsentVdom, "cms-banner-draft").length,
      0,
      "Absent draft field must omit Draft banner"
    );
  }
);

runTest(
  "ProductPreview places one priority .card-flag inside .card-media, removes .card-badges-row, and puts stock/batch in .card-price-block",
  () => {
    // 1. Coming Soon outranks Sold out, Sale, and Bestseller; batch date sits in .card-price-block
    const soonVdom = new ProductPreview({
      entry: {
        data: {
          name: "Autumn Balm",
          price: 20,
          comingSoon: true,
          estimatedBatchDate: "October 2026",
          stock: 0,
          sale: { price: 15, label: "Fall Sale" },
          bestseller: true
        }
      }
    }).render();
    const soonMedia = findNodesByClass(soonVdom, "card-media")[0];
    const soonFlags = findNodesByClass(soonMedia, "card-flag");
    assert.strictEqual(soonFlags.length, 1, "At most one .card-flag renders inside .card-media");
    assert.strictEqual(extractText(soonFlags[0]), "Coming Soon");
    assert.strictEqual(
      findNodesByClass(soonVdom, "card-badges-row").length,
      0,
      "Legacy stacked .card-badges-row must not render"
    );
    const soonPriceBlock = findNodesByClass(soonVdom, "card-price-block")[0];
    assert(
      extractText(soonPriceBlock).includes("Batch: October 2026"),
      "Coming-soon batch date must render inside .card-price-block"
    );

    // 2. Sold out outranks Sale and Bestseller
    const soldVdom = new ProductPreview({
      entry: {
        data: {
          name: "Empty Jar",
          price: 20,
          stock: 0,
          sale: { price: 15, label: "Sale" },
          bestseller: true
        }
      }
    }).render();
    const soldFlags = findNodesByClass(findNodesByClass(soldVdom, "card-media")[0], "card-flag");
    assert.strictEqual(soldFlags.length, 1);
    assert.strictEqual(extractText(soldFlags[0]), "Sold out");

    // 3. Sale outranks Bestseller; low stock sits beside price in .card-price-block
    const saleVdom = new ProductPreview({
      entry: {
        data: {
          name: "Bestseller On Sale",
          price: 20,
          stock: 3,
          sale: { price: 16, label: "20% Off" },
          bestseller: true
        }
      }
    }).render();
    const saleFlags = findNodesByClass(findNodesByClass(saleVdom, "card-media")[0], "card-flag");
    assert.strictEqual(saleFlags.length, 1);
    assert.strictEqual(extractText(saleFlags[0]), "20% Off");
    const salePriceBlock = findNodesByClass(saleVdom, "card-price-block")[0];
    assert(
      extractText(salePriceBlock).includes("Only 3 left"),
      "Low stock badge must render beside the price inside .card-price-block"
    );
  }
);

runTest(
  "ProductPreview hides .variant-pill-group for coming-soon, all-sold-out, and yallternative-gift-card entries",
  () => {
    const comingSoonVdom = new ProductPreview({
      entry: {
        data: {
          id: "future-salve",
          name: "Future Salve",
          price: 16,
          comingSoon: true,
          variants: {
            name: "Size",
            options: [
              { label: "1 oz", stock: 5 },
              { label: "2 oz", priceDelta: 6, stock: 5 }
            ]
          }
        }
      }
    }).render();
    assert.strictEqual(
      findNodesByClass(comingSoonVdom, "variant-pill-group").length,
      0,
      "Picker must be hidden on coming-soon products"
    );

    const allSoldOutVdom = new ProductPreview({
      entry: {
        data: {
          id: "sold-tee",
          name: "Sold Tee",
          price: 28,
          variants: {
            name: "Size",
            options: [
              { label: "S", stock: 0 },
              { label: "M", soldOut: true }
            ]
          }
        }
      }
    }).render();
    assert.strictEqual(
      findNodesByClass(allSoldOutVdom, "variant-pill-group").length,
      0,
      "Picker must be hidden when all variants are sold out"
    );
    assert.strictEqual(
      findNodesByClass(allSoldOutVdom, "card-flag-sold-out").length,
      1,
      "All-sold-out variants must show Sold out photo flag"
    );

    const giftCardVdom = new ProductPreview({
      entry: {
        data: {
          id: "yallternative-gift-card",
          name: "Digital Gift Card",
          price: 10,
          variants: {
            name: "Amount",
            options: [
              { label: "$10", priceDelta: 0 },
              { label: "$25", priceDelta: 15 }
            ]
          }
        }
      }
    }).render();
    assert.strictEqual(
      findNodesByClass(giftCardVdom, "variant-pill-group").length,
      0,
      "Picker must be hidden on yallternative-gift-card"
    );
    assert(
      extractText(findNodesByClass(giftCardVdom, "card-price-block")[0]).includes("From $10.00"),
      "Gift card without picker renders From price"
    );
  }
);

runTest(
  "ProductPreview renders ingredientsNote, imageAlt (with name fallback), and sls allergen label",
  () => {
    const vdom = new ProductPreview({
      entry: {
        data: {
          name: "Foaming Body Wash",
          image: "/assets/img/body-wash.jpg",
          imageAlt: "Amber glass bottle of Foaming Body Wash on cedar shelf",
          ingredients: ["Water", "Sodium Lauryl Sulfate", "Aloe"],
          ingredientsNote: "Small-batch formula — color varies slightly by harvest.",
          allergens: ["sls", "essential-oils"]
        }
      }
    }).render();

    const imgs = findNodesByType(vdom, "img");
    assert.strictEqual(
      imgs[0].props.alt,
      "Amber glass bottle of Foaming Body Wash on cedar shelf",
      "Preview img alt must use data.imageAlt when non-empty"
    );

    const ingredientsDetails = findNodesByClass(vdom, "card-ingredients")[0];
    const notes = findNodesByClass(ingredientsDetails, "ingredients-note");
    assert.strictEqual(notes.length, 1, "ingredientsNote must render inside .card-ingredients");
    assert.strictEqual(
      extractText(notes[0]),
      "Small-batch formula — color varies slightly by harvest."
    );

    const allergenText = findNodesByClass(vdom, "cms-allergen-pill").map((n) => extractText(n));
    assert.deepStrictEqual(
      allergenText,
      ["Sodium Lauryl Sulfate (SLS)", "Essential Oils"],
      "sls allergen must map to Sodium Lauryl Sulfate (SLS)"
    );

    // Fallback alt when imageAlt is blank
    const fallbackVdom = new ProductPreview({
      entry: { data: { name: "Plain Salve", imageAlt: "   " } }
    }).render();
    const fallbackImgs = findNodesByType(fallbackVdom, "img");
    assert.strictEqual(
      fallbackImgs[0].props.alt,
      "Plain Salve",
      "Blank imageAlt must fall back to product nameText"
    );
  }
);

// --- SECTION 11: STORE CONFIG PREVIEW (FAQ LINKS, SHIPPING OFF, BUNDLES, VOLUME RULES) ---
console.log("\n11. StoreConfigPreview FAQ Links, Free Shipping, Bundles & Volume Rules:");

runTest(
  "StoreConfigPreview renders fixture FAQ Markdown links as inert <a> tags with zero raw brackets and handles live FAQs",
  () => {
    const assertFaqLinksInert = (faqList, labelPrefix) => {
      const inst = new StoreConfigPreview({ entry: { data: { faq: faqList } } });
      const vdom = inst.render();
      const faqDetails = findNodesByClass(vdom, "cms-faq-item");
      assert.strictEqual(faqDetails.length, faqList.length);

      faqDetails.forEach((detail, idx) => {
        const links = findNodesByType(detail, "a");
        assert(
          links.length >= 1,
          `${labelPrefix} FAQ item #${idx} must render at least one <a> element`
        );
        links.forEach((a) => {
          assert(
            typeof a.props.href === "string" && a.props.href.startsWith("/"),
            `${labelPrefix} FAQ link href '${a.props.href}' must be sanitized to a safe path`
          );
          let prevented = false;
          assert.strictEqual(
            typeof a.props.onClick,
            "function",
            `${labelPrefix} FAQ link must attach preventLinkClick`
          );
          a.props.onClick({
            preventDefault: () => {
              prevented = true;
            }
          });
          assert.strictEqual(
            prevented,
            true,
            `Clicking ${labelPrefix} FAQ preview link must call preventDefault()`
          );
        });
        const renderedText = extractText(detail);
        assert(
          !/\[[^\]]+\]\([^)]+\)/.test(renderedText),
          `${labelPrefix} FAQ item #${idx} must not expose raw [text](url) syntax: ${renderedText}`
        );
      });
    };

    const fixtureCfg = JSON.parse(
      fs.readFileSync(path.join(__dirname, "fixtures/catalog/catalog-config.json"), "utf8")
    );
    const fixtureFaqWithLinks = (fixtureCfg.faq || []).filter((item) =>
      /\[[^\]]+\]\([^)]+\)/.test(String(item.answer || ""))
    );
    assert(
      fixtureFaqWithLinks.length >= 7,
      `Expected at least 7 fixture FAQ entries with Markdown links, found ${fixtureFaqWithLinks.length}`
    );
    assertFaqLinksInert(fixtureFaqWithLinks, "Fixture");

    const liveCfg = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../assets/data/catalog-config.json"), "utf8")
    );
    const liveFaqWithLinks = (liveCfg.faq || []).filter((item) =>
      /\[[^\]]+\]\([^)]+\)/.test(String(item.answer || ""))
    );
    if (liveFaqWithLinks.length > 0) {
      assertFaqLinksInert(liveFaqWithLinks, "Live");
    }
  }
);

runTest(
  "StoreConfigPreview strips unsafe FAQ link protocols (javascript:, vbscript:, //evil) to plain text",
  () => {
    const inst = new StoreConfigPreview({
      entry: {
        data: {
          faq: [
            {
              question: "Security test?",
              answer:
                "Click [bad js](javascript:alert(1)), [bad vbs](vbscript:msgbox(1)), [bad proto](//evil.example/x), or [safe page](orders.html)."
            }
          ]
        }
      }
    });
    const vdom = inst.render();
    const faqItem = findNodesByClass(vdom, "cms-faq-item")[0];
    const links = findNodesByType(faqItem, "a");
    assert.strictEqual(links.length, 1, "Only the safe orders.html link should render as <a>");
    assert.strictEqual(links[0].props.href, "/orders.html");
    const text = extractText(faqItem);
    assert(text.includes("bad js"), "Unsafe javascript: link label preserved as plain text");
    assert(text.includes("bad vbs"), "Unsafe vbscript: link label preserved as plain text");
    assert(
      text.includes("bad proto"),
      "Unsafe protocol-relative link label preserved as plain text"
    );
    assert(!text.includes("javascript:"), "javascript: protocol must not appear in rendered text");
  }
);

runTest(
  "StoreConfigPreview renders multi-paragraph, list, emphasis, heading, and link FAQ answers with build parity",
  () => {
    const sampleAnswer = [
      "Orders ship **fast** and _tracked_ from SC. See [Your Orders](orders.html).",
      "",
      "- **Standard**: 1–3 business days",
      "- _Free_ on orders $40+",
      "",
      "1. Add items to cart",
      "2. Checkout with Stripe",
      "",
      "## Extra Details",
      "### Subnote",
      "",
      "Skip [unsafe](javascript:alert(1)) links."
    ].join("\n");

    const inst = new StoreConfigPreview({
      entry: {
        data: {
          faq: [{ question: "How does shipping work?", answer: sampleAnswer }]
        }
      }
    });
    const vdom = inst.render();
    const faqItem = findNodesByClass(vdom, "cms-faq-item")[0];
    const answerWrap = findNodesByClass(faqItem, "cms-faq-answer")[0];
    assert(answerWrap, "StoreConfigPreview must wrap FAQ answer blocks in .cms-faq-answer");

    const blockTypes = (answerWrap.children || [])
      .filter((n) => n && typeof n === "object" && n.type)
      .map((n) => n.type);
    assert.deepStrictEqual(
      blockTypes,
      ["p", "ul", "ol", "h3", "h4", "p"],
      "Preview FAQ blocks must match renderFaqAnswerHtml block sequence (p, ul, ol, h3, h4, p)"
    );

    const paragraphs = findNodesByType(answerWrap, "p");
    paragraphs.forEach((p) => {
      assert.strictEqual(
        findNodesByType(p, "p").length,
        1,
        "No nested <p> tags inside FAQ preview"
      );
      assert.strictEqual(findNodesByType(p, "ul").length, 0, "No <ul> nested inside <p>");
      assert.strictEqual(findNodesByType(p, "ol").length, 0, "No <ol> nested inside <p>");
    });

    assert.strictEqual(
      findNodesByType(answerWrap, "strong").length,
      2,
      "Renders <strong> emphasis"
    );
    assert.strictEqual(findNodesByType(answerWrap, "em").length, 2, "Renders <em> emphasis");
    assert.strictEqual(findNodesByType(answerWrap, "li").length, 4, "Renders all 4 list items");
    const links = findNodesByType(answerWrap, "a");
    assert.strictEqual(links.length, 1, "Renders only the safe link");
    assert.strictEqual(links[0].props.href, "/orders.html");

    const renderedText = extractText(answerWrap);
    assert(!renderedText.includes("**"), "No raw bold markers in preview");
    assert(!renderedText.includes("_tracked_"), "No raw italic markers in preview");
    assert(!renderedText.includes("javascript:"), "No javascript: protocol in preview");
    assert(renderedText.includes("unsafe"), "Dropped unsafe link preserves label text");

    const buildScript = require("./build-site-data.js");
    const liveHtml = buildScript.renderFaqAnswerHtml(sampleAnswer);
    assert(
      liveHtml.includes("<strong>fast</strong>") &&
        liveHtml.includes("<em>tracked</em>") &&
        liveHtml.includes("<ul><li><strong>Standard</strong>: 1–3 business days</li>") &&
        liveHtml.includes("<ol><li>Add items to cart</li><li>Checkout with Stripe</li></ol>") &&
        liveHtml.includes("<h3>Extra Details</h3><h4>Subnote</h4>") &&
        liveHtml.includes('<a href="orders.html">Your Orders</a>') &&
        !liveHtml.includes("javascript:"),
      "Live renderFaqAnswerHtml matches StoreConfigPreview structure and sanitization"
    );
  }
);

runTest(
  "StoreConfigPreview handles freeShippingThreshold 0 (Off), blank/null ($40 default), and positive values",
  () => {
    const cases = [
      { threshold: 0, expect: "Free Shipping: Off", forbid: "$40", muted: true },
      { threshold: "0", expect: "Free Shipping: Off", forbid: "$40", muted: true },
      { threshold: "", expect: "Free Shipping at $40", forbid: "Off", muted: false },
      { threshold: null, expect: "Free Shipping at $40", forbid: "Off", muted: false },
      { threshold: undefined, expect: "Free Shipping at $40", forbid: "Off", muted: false },
      { threshold: 50, expect: "Free Shipping at $50", forbid: "Off", muted: false },
      { threshold: 60, expect: "Free Shipping at $60", forbid: "Off", muted: false }
    ];

    cases.forEach(({ threshold, expect, forbid, muted }) => {
      const shop = threshold === undefined ? {} : { freeShippingThreshold: threshold };
      const vdom = new StoreConfigPreview({ entry: { data: { shop } } }).render();
      const pills = findNodesByClass(vdom, "cms-stat-pill");
      const shipPill = pills.find((p) => extractText(p).includes("Free Shipping"));
      assert(shipPill, `Free Shipping stat pill must render for threshold=${String(threshold)}`);
      const text = extractText(shipPill);
      assert.strictEqual(
        text,
        expect,
        `threshold=${JSON.stringify(threshold)} expected '${expect}', got '${text}'`
      );
      assert(
        !text.includes(forbid),
        `threshold=${JSON.stringify(threshold)} must not include '${forbid}'`
      );
      assert.strictEqual(
        String(shipPill.props.className || "").includes("is-muted"),
        muted,
        `threshold=${JSON.stringify(threshold)} is-muted class mismatch`
      );
    });
  }
);

runTest("StoreConfigPreview renders Free Gift pill (Off vs active) and syncs reward tiers", () => {
  const offVdom = new StoreConfigPreview({
    entry: {
      data: {
        shop: {
          freeShippingThreshold: 40,
          freeGift: { threshold: 0, name: "Free Handcrafted Pocket Salve" },
          shippingMilestones: [
            { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
            { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
          ]
        }
      }
    }
  }).render();
  const offPills = findNodesByClass(offVdom, "cms-stat-pill");
  const offGiftPill = offPills.find((p) => extractText(p).includes("Free Gift"));
  assert(offGiftPill, "Free Gift stat pill must render when threshold=0");
  assert.strictEqual(extractText(offGiftPill), "Free Gift: Off");
  assert(
    String(offGiftPill.props.className || "").includes("is-muted"),
    "Free Gift: Off pill must carry is-muted class"
  );
  const offMilestones = findNodesByClass(offVdom, "cms-milestone-item");
  assert.strictEqual(offMilestones.length, 1, "Gift milestone is stripped from preview when off");
  assert(
    extractText(offMilestones[0]).includes("Free Tracked Shipping"),
    "Free shipping milestone stays visible when gift is off"
  );

  const renamedVdom = new StoreConfigPreview({
    entry: {
      data: {
        shop: {
          freeShippingThreshold: 40,
          freeGift: { threshold: 75, name: "Free Lavender Lip Balm" },
          shippingMilestones: [
            { threshold: 40, reward: "Free Tracked Shipping", icon: "truck" },
            { threshold: 60, reward: "Free Handcrafted Pocket Salve", icon: "gift" }
          ]
        }
      }
    }
  }).render();
  const activePills = findNodesByClass(renamedVdom, "cms-stat-pill");
  const activeGiftPill = activePills.find((p) => extractText(p).includes("Free Gift"));
  assert(activeGiftPill, "Free Gift stat pill must render when active");
  assert.strictEqual(extractText(activeGiftPill), "Free Gift at $75 — Free Lavender Lip Balm");
  assert(
    !String(activeGiftPill.props.className || "").includes("is-muted"),
    "Active Free Gift pill must not carry is-muted class"
  );
  const activeMilestones = findNodesByClass(renamedVdom, "cms-milestone-item");
  assert.strictEqual(activeMilestones.length, 2, "Both shipping and gift tiers render");
  assert(
    extractText(activeMilestones[1]).includes("$75+") &&
      extractText(activeMilestones[1]).includes("Free Lavender Lip Balm"),
    "Synced gift milestone reflects updated threshold and name in preview"
  );
});

runTest(
  "StoreConfigPreview subscribes to catalogState and computes discountPercent fallback bundle prices",
  () => {
    resetCatalogData();
    const inst = new StoreConfigPreview({
      entry: {
        data: {
          bundles: [
            {
              name: "Blank String Price Bundle",
              price: "",
              discountPercent: 10,
              productIds: ["salve-a", "scrub-b"]
            },
            {
              name: "Null Price Bundle",
              price: null,
              discountPercent: 20,
              productIds: ["salve-a", "scrub-b"]
            },
            {
              name: "Omitted Price Bundle",
              discountPercent: 15,
              productIds: ["salve-a", "scrub-b"]
            },
            {
              name: "Missing Product Bundle",
              price: "",
              discountPercent: 10,
              productIds: ["salve-a", "does-not-exist"]
            },
            {
              name: "Explicit Fixed Price Bundle",
              price: 34,
              discountPercent: 10,
              productIds: ["does-not-exist"]
            }
          ]
        }
      }
    });

    // Before catalog loads, blank-price bundles omit price instead of showing $0.00
    inst.componentDidMount();
    const beforeVdom = inst.render();
    const beforeCards = findNodesByClass(beforeVdom, "cms-mini-card");
    assert.strictEqual(
      findNodesByClass(beforeCards[0], "price").length,
      0,
      "Blank price bundle must omit price badge before catalog loads"
    );
    assert(
      !extractText(beforeVdom).includes("$0.00"),
      "Blank/null bundle prices must never coerce to $0.00"
    );

    // Load catalog data -> subscribed instance receives catalogRevision update
    const prevRev = inst.state.catalogRevision;
    setCatalogData({
      products: [
        { id: "salve-a", name: "Salve A", price: 18, originalPrice: 20 },
        { id: "scrub-b", name: "Scrub B", price: 20 }
      ]
    });
    assert(
      inst.state.catalogRevision > prevRev,
      "StoreConfigPreview must update catalogRevision when catalog data loads"
    );

    const afterVdom = inst.render();
    const cards = findNodesByClass(afterVdom, "cms-mini-card");
    const cardPrice = (idx) => {
      const nodes = findNodesByClass(cards[idx], "price");
      return nodes.length ? extractText(nodes[0]) : null;
    };

    // Component sum uses originalPrice || price => 20 + 20 = 40
    assert.strictEqual(cardPrice(0), "$36.00", 'price: "" with 10% off $40 => $36.00');
    assert.strictEqual(cardPrice(1), "$32.00", "price: null with 20% off $40 => $32.00");
    assert.strictEqual(cardPrice(2), "$34.00", "omitted price with 15% off $40 => $34.00");
    assert.strictEqual(
      cardPrice(3),
      null,
      "Missing product ID with blank price must omit price badge (no $0.00 or NaN)"
    );
    assert.strictEqual(cardPrice(4), "$34.00", "Explicit positive price still renders $34.00");
    assert(!extractText(afterVdom).includes("$0.00"), "Must never render $0.00 for blank prices");
    assert(!extractText(afterVdom).includes("NaN"), "Must never render NaN for bundle prices");

    inst.componentWillUnmount();
    resetCatalogData();
  }
);

runTest(
  "StoreConfigPreview computes bundle savings from set price and constituent products instead of backup discountPercent",
  () => {
    resetCatalogData();
    const bundles = [
      {
        name: "Starter Self-Care Set",
        price: 40,
        discountPercent: 10,
        productIds: ["salve-18", "scrub-14", "spray-12"] // sum = 44 -> 9%
      },
      {
        name: "Bourbon and Grit Set",
        price: 23,
        discountPercent: 10,
        productIds: ["beard-12", "scrub-14"] // sum = 26 -> 12%
      },
      {
        name: "Night Ritual Set",
        price: 34,
        discountPercent: 10,
        productIds: ["sleep-18", "shea-20"] // sum = 38 -> 11%
      },
      {
        name: "On-Sale Component Bundle",
        price: 40,
        discountPercent: 10,
        productIds: ["sale-item-orig-20", "butter-24"] // originalPrice 20 + 24 = 44 -> 9%
      },
      {
        name: "Equal Price Bundle",
        price: 26,
        discountPercent: 10,
        productIds: ["beard-12", "scrub-14"] // sum = 26 -> 0% (omit)
      },
      {
        name: "Overpriced Bundle",
        price: 30,
        discountPercent: 10,
        productIds: ["beard-12", "scrub-14"] // sum = 26 -> negative (omit)
      },
      {
        name: "Rounds To Zero Bundle",
        price: 999,
        discountPercent: 10,
        productIds: ["luxury-1000"] // 0.1% rounds to 0% (omit)
      },
      {
        name: "Unresolved Product Explicit Price",
        price: 34,
        discountPercent: 10,
        productIds: ["salve-18", "missing-id"] // explicit $34.00, omit Save
      },
      {
        name: "Unset Price Fallback Discount",
        price: "",
        discountPercent: 15,
        productIds: ["beard-12", "scrub-14"] // fallback Save 15%
      },
      {
        name: "Unset Price Zero Discount",
        price: null,
        discountPercent: 0,
        productIds: ["beard-12", "scrub-14"] // omit Save
      }
    ];

    const inst = new StoreConfigPreview({ entry: { data: { bundles } } });
    inst.componentDidMount();

    // Before catalog loads: explicit-price bundle keeps price badge and omits Save X%
    const beforeCards = findNodesByClass(inst.render(), "cms-mini-card");
    const beforeStarterMeta = extractText(
      findNodesByClass(beforeCards[0], "cms-mini-card-meta")[0]
    );
    const beforeStarterPrice = extractText(findNodesByClass(beforeCards[0], "price")[0]);
    assert.strictEqual(beforeStarterPrice, "$40.00", "Explicit price renders before catalog loads");
    assert(
      !beforeStarterMeta.includes("Save"),
      `Explicit-price bundle must omit Save label before catalog loads, got: ${beforeStarterMeta}`
    );

    // Load catalog data
    setCatalogData({
      products: [
        { id: "salve-18", name: "Salve", price: 18 },
        { id: "scrub-14", name: "Scrub", price: 14 },
        { id: "spray-12", name: "Spray", price: 12 },
        { id: "beard-12", name: "Beard Salve", price: 12 },
        { id: "sleep-18", name: "Sleep Salve", price: 18 },
        { id: "shea-20", name: "Shea Butter", price: 20 },
        { id: "sale-item-orig-20", name: "On-Sale Salve", price: 16, originalPrice: 20 },
        { id: "butter-24", name: "Body Butter", price: 24 },
        { id: "luxury-1000", name: "Luxury Item", price: 1000 }
      ]
    });

    const cards = findNodesByClass(inst.render(), "cms-mini-card");
    const cardMeta = (idx) => extractText(findNodesByClass(cards[idx], "cms-mini-card-meta")[0]);
    const cardPrice = (idx) => {
      const nodes = findNodesByClass(cards[idx], "price");
      return nodes.length ? extractText(nodes[0]) : null;
    };

    assert.strictEqual(cardMeta(0), "3 items · Save 9%", "40 vs 44 shows Save 9%, not backup 10%");
    assert.strictEqual(
      cardMeta(1),
      "2 items · Save 12%",
      "23 vs 26 shows Save 12%, not backup 10%"
    );
    assert.strictEqual(
      cardMeta(2),
      "2 items · Save 11%",
      "34 vs 38 shows Save 11%, not backup 10%"
    );
    assert.strictEqual(
      cardMeta(3),
      "2 items · Save 9%",
      "On-sale component uses originalPrice || price (40 vs 44 -> Save 9%)"
    );
    assert.strictEqual(cardPrice(4), "$26.00", "Equal-price bundle still renders explicit price");
    assert.strictEqual(cardMeta(4), "2 items", "price === fullPrice omits Save label");
    assert.strictEqual(cardPrice(5), "$30.00", "Overpriced bundle still renders explicit price");
    assert.strictEqual(cardMeta(5), "2 items", "price > fullPrice omits Save label");
    assert.strictEqual(cardPrice(6), "$999.00", "Sub-0.5% discount bundle still renders price");
    assert.strictEqual(cardMeta(6), "1 item", "Savings rounding to 0% omits Save label");
    assert.strictEqual(
      cardPrice(7),
      "$34.00",
      "Unresolved product with explicit price still renders price"
    );
    assert.strictEqual(
      cardMeta(7),
      "2 items",
      "Unresolved product with explicit price omits Save label instead of using backup discountPercent"
    );
    assert.strictEqual(cardPrice(8), "$22.10", "Unset price computes fallback discounted price");
    assert.strictEqual(
      cardMeta(8),
      "2 items · Save 15%",
      "Unset price falls back to discountPercent for Save label"
    );
    assert.strictEqual(cardMeta(9), "2 items", "Unset price with 0% discount omits Save label");

    inst.componentWillUnmount();
    resetCatalogData();
  }
);

function assertBundleSavingsParity(catalogConfig, catalogProducts, label) {
  const bundles = Array.isArray(catalogConfig.bundles) ? catalogConfig.bundles : [];
  setCatalogData({
    products: catalogProducts.products,
    catalogConfig
  });

  const prodMap = new Map(catalogProducts.products.map((p) => [p.id, p]));
  const inst = new StoreConfigPreview({ entry: { data: catalogConfig } });
  const cards = findNodesByClass(inst.render(), "cms-mini-card");
  assert.strictEqual(cards.length, bundles.length, `Every ${label} bundle renders a preview card`);

  bundles.forEach((b, idx) => {
    const meta = extractText(findNodesByClass(cards[idx], "cms-mini-card-meta")[0]);
    const fullPrice = (b.productIds || []).reduce((sum, id) => {
      const p = prodMap.get(id);
      return sum + (p ? Number(p.originalPrice) || Number(p.price) : 0);
    }, 0);
    const hasSetPrice = typeof b.price === "number" && Number.isFinite(b.price) && b.price > 0;
    const expectedSavings = hasSetPrice
      ? fullPrice > b.price
        ? Math.round(((fullPrice - b.price) / fullPrice) * 100)
        : 0
      : Math.round(Math.max(0, Math.min(99, Number(b.discountPercent) || 0)));
    if (expectedSavings > 0) {
      assert(
        meta.includes(`Save ${expectedSavings}%`),
        `${label} bundle ${b.id} must show Save ${expectedSavings}%, got: ${meta}`
      );
    } else {
      assert(!meta.includes("Save"), `${label} bundle ${b.id} must omit Save label, got: ${meta}`);
    }
  });
}

runTest("StoreConfigPreview bundle savings parity across fixture and live catalog bundles", () => {
  resetCatalogData();
  const fixtureConfig = JSON.parse(
    fs.readFileSync(path.join(__dirname, "fixtures/catalog/catalog-config.json"), "utf8")
  );
  const fixtureProducts = JSON.parse(
    fs.readFileSync(path.join(__dirname, "fixtures/catalog/products.json"), "utf8")
  );
  const fixtureBundles = Array.isArray(fixtureConfig.bundles) ? fixtureConfig.bundles : [];
  assert(
    fixtureBundles.length > 0,
    "Expected fixture bundles in fixtures/catalog/catalog-config.json"
  );
  assertBundleSavingsParity(fixtureConfig, fixtureProducts, "Fixture");

  resetCatalogData();
  const liveConfig = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/catalog-config.json"), "utf8")
  );
  const liveProducts = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/products.json"), "utf8")
  );
  assert(
    liveConfig.bundles === undefined || Array.isArray(liveConfig.bundles),
    "Live catalog-config.json bundles, when present, must be an array"
  );
  assertBundleSavingsParity(liveConfig, liveProducts, "Live");

  resetCatalogData();
});

runTest(
  "StoreConfigPreview renders volumePricing category, optional qualifyingVariant, minQuantity, unitPrice, and paused state",
  () => {
    resetCatalogData();
    const inst = new StoreConfigPreview({
      entry: {
        data: {
          volumePricing: [
            {
              name: "2 oz Salve Multi-Buy",
              category: "salves",
              qualifyingVariant: "2 oz",
              minQuantity: 2,
              unitPrice: 15,
              label: "2+ for $15 each",
              enabled: true
            },
            {
              name: "Soak Trio Deal",
              category: "soaks",
              minQuantity: 3,
              unitPrice: 12.5,
              label: "3+ for $12.50",
              enabled: false
            },
            {
              name: "Proto Deal",
              category: "toString",
              minQuantity: 2,
              unitPrice: 10,
              label: "Proto Badge",
              enabled: true
            }
          ]
        }
      }
    });
    const vdom = inst.render();
    const subblocks = findNodesByClass(vdom, "cms-subblock");
    const volBlock = subblocks.find((b) => extractText(b).includes("Volume Pricing"));
    assert(volBlock, "Volume Pricing subblock must render");
    const pills = findNodesByClass(volBlock, "cms-stat-pill");
    assert.strictEqual(pills.length, 3, "Expected 3 volume pricing pills");

    const activeText = extractText(pills[0]);
    assert(activeText.includes("2 oz Salve Multi-Buy"), "Deal name rendered");
    assert(activeText.includes("2+ for $15 each"), "Deal badge label rendered");
    assert(activeText.includes("Salves & Balms"), "Resolved category label rendered");
    assert(activeText.includes("2 oz"), "Qualifying variant rendered");
    assert(activeText.includes("2+"), "Minimum quantity rendered");
    assert(activeText.includes("$15.00"), "Formatted unit price rendered");
    assert(!activeText.includes("(Paused)"), "Enabled rule must not show (Paused)");
    assert(!String(pills[0].props.className || "").includes("is-muted"));

    const pausedText = extractText(pills[1]);
    assert(pausedText.includes("Soak Trio Deal"), "Paused deal name rendered");
    assert(pausedText.includes("Soaks"), "Paused deal category label rendered");
    assert(pausedText.includes("3+"), "Paused deal minQuantity rendered");
    assert(pausedText.includes("$12.50"), "Paused deal unitPrice rendered");
    assert(pausedText.includes("(Paused)"), "Disabled rule must show (Paused)");
    assert(String(pills[1].props.className || "").includes("is-muted"));

    const protoText = extractText(pills[2]);
    assert(!protoText.includes("[Function"), "Prototype-safe category lookup for volumePricing");
    assert(protoText.includes("toString"), "Unknown category ID falls back to literal string");
  }
);

runTest(
  "StoreConfigPreview resolves unsaved draft category renames, new draft categories, blank draft labels, and prototype keys in sales and volumePricing",
  () => {
    resetCatalogData();
    setCatalogData({
      categories: [
        { id: "salves", label: "Salves & Balms" },
        { id: "soaks", label: "Saved Bath Soaks" }
      ]
    });

    const inst = new StoreConfigPreview({
      entry: {
        data: {
          categories: [
            { id: "salves", label: "  Herbal Salves & Balms  " },
            { id: "tinctures", label: "Botanical Tinctures" },
            { id: "soaks", label: "   " },
            { id: "mists", label: "" },
            { id: "   ", label: "Ignored Blank ID" },
            { id: "toString", label: "   " },
            { id: "__proto__", label: "" }
          ],
          sales: [
            { label: "Salve Flash", category: "salves", percentOff: 15 },
            { label: "New Tincture Promo", category: "tinctures", percentOff: 20 },
            { label: "Soak Promo", category: "soaks", percentOff: 10 },
            { label: "Mist Promo", category: "mists", percentOff: 12 },
            { label: "Proto Sale", category: "toString", percentOff: 5 },
            { label: "Dunder Sale", category: "__proto__", percentOff: 5 },
            { label: "Ctor Sale", category: "constructor", percentOff: 5 }
          ],
          volumePricing: [
            {
              name: "Salve Deal",
              category: "salves",
              minQuantity: 2,
              unitPrice: 15,
              enabled: true
            },
            {
              name: "Tincture Deal",
              category: "tinctures",
              minQuantity: 3,
              unitPrice: 18,
              enabled: true
            },
            {
              name: "Soak Deal",
              category: "soaks",
              minQuantity: 2,
              unitPrice: 12,
              enabled: true
            },
            {
              name: "Mist Deal",
              category: "mists",
              minQuantity: 2,
              unitPrice: 14,
              enabled: true
            },
            {
              name: "Proto Deal",
              category: "toString",
              minQuantity: 2,
              unitPrice: 10,
              enabled: true
            },
            {
              name: "Dunder Deal",
              category: "__proto__",
              minQuantity: 2,
              unitPrice: 10,
              enabled: true
            },
            {
              name: "Ctor Deal",
              category: "constructor",
              minQuantity: 2,
              unitPrice: 10,
              enabled: true
            }
          ]
        }
      }
    });

    const vdom = inst.render();
    const saleChips = findNodesByClass(vdom, "cms-badge-sale-chip").map((n) =>
      extractText(n).trim()
    );
    assert.strictEqual(saleChips.length, 7, "Expected 7 category sale chips");
    assert.strictEqual(
      saleChips[0],
      "Salve Flash · Herbal Salves & Balms (15% off)",
      "Renamed saved category should render unsaved draft label in Category Sales"
    );
    assert.strictEqual(
      saleChips[1],
      "New Tincture Promo · Botanical Tinctures (20% off)",
      "Newly added draft category should render draft label in Category Sales"
    );
    assert.strictEqual(
      saleChips[2],
      "Soak Promo · Saved Bath Soaks (10% off)",
      "Blank draft label should fall back to saved catalog label in Category Sales"
    );
    assert.strictEqual(
      saleChips[3],
      "Mist Promo · mists (12% off)",
      "Blank draft label for new category should fall back to raw ID in Category Sales"
    );
    assert.strictEqual(
      saleChips[4],
      "Proto Sale · toString (5% off)",
      "toString key must fall back to literal string in Category Sales"
    );
    assert.strictEqual(
      saleChips[5],
      "Dunder Sale · __proto__ (5% off)",
      "__proto__ key must fall back to literal string in Category Sales"
    );
    assert.strictEqual(
      saleChips[6],
      "Ctor Sale · constructor (5% off)",
      "constructor key must fall back to literal string in Category Sales"
    );

    const subblocks = findNodesByClass(vdom, "cms-subblock");
    const volBlock = subblocks.find((b) => extractText(b).includes("Volume Pricing"));
    assert(volBlock, "Volume Pricing subblock must render");
    const volPills = findNodesByClass(volBlock, "cms-stat-pill").map((n) => extractText(n).trim());
    assert.strictEqual(volPills.length, 7, "Expected 7 volume pricing pills");
    assert(
      volPills[0].includes("Herbal Salves & Balms") && !volPills[0].includes("· Salves & Balms"),
      "Renamed saved category should render unsaved draft label in Volume Pricing"
    );
    assert(
      volPills[1].includes("Botanical Tinctures") && !volPills[1].includes("tinctures"),
      "Newly added draft category should render draft label in Volume Pricing"
    );
    assert(
      volPills[2].includes("Saved Bath Soaks"),
      "Blank draft label should fall back to saved catalog label in Volume Pricing"
    );
    assert(
      volPills[3].includes("· mists ·"),
      "Blank draft label for new category should fall back to raw ID in Volume Pricing"
    );
    assert(
      volPills[4].includes("· toString ·") && !volPills[4].includes("[Function"),
      "toString key must remain prototype-safe in Volume Pricing"
    );
    assert(
      volPills[5].includes("· __proto__ ·") && !volPills[5].includes("[Function"),
      "__proto__ key must remain prototype-safe in Volume Pricing"
    );
    assert(
      volPills[6].includes("· constructor ·") && !volPills[6].includes("[Function"),
      "constructor key must remain prototype-safe in Volume Pricing"
    );

    resetCatalogData();
  }
);

runTest(
  "StoreConfigPreview validates customBox against catalogState.productsById, shows eligible count, and renders role='alert' on failure",
  () => {
    resetCatalogData();
    setCatalogData({
      products: [
        { id: "salve-a", name: "Salve A", category: "salves", inStock: true, stock: 4 },
        { id: "body-a", name: "Body A", category: "body", inStock: true },
        { id: "soak-a", name: "Soak A", category: "soaks", inStock: true },
        { id: "sold-out-salve", name: "Sold Out", category: "salves", inStock: false },
        { id: "yallternative-gift-card", name: "Gift Card", category: "salves", inStock: true }
      ]
    });

    // Valid customBox: normal pill with eligible count, zero alert callouts
    const validVdom = new StoreConfigPreview({
      entry: {
        data: {
          categories: [
            { id: "salves", label: "Salves" },
            { id: "body", label: "Body" },
            { id: "soaks", label: "Soaks" }
          ],
          shop: {
            customBox: {
              minItems: 3,
              maxItems: 5,
              discountPercent: 10,
              eligibleCategories: ["salves", "body", "soaks"]
            }
          }
        }
      }
    }).render();

    const validPills = findNodesByClass(validVdom, "cms-stat-pill");
    const validBoxPill = validPills.find((p) => extractText(p).includes("Custom Box:"));
    assert(validBoxPill, "Valid customBox renders summary pill");
    assert(
      extractText(validBoxPill).includes("3 eligible"),
      "Valid customBox pill shows eligible product count"
    );
    assert(
      !String(validBoxPill.props.className || "").includes("is-warning"),
      "Valid customBox pill must not carry is-warning class"
    );
    assert.strictEqual(
      findNodesByClass(validVdom, "cms-custom-box-alert").length,
      0,
      "Valid customBox must not render alert callout"
    );

    // Invalid customBox (inverted range + insufficient eligible pool)
    const invalidVdom = new StoreConfigPreview({
      entry: {
        data: {
          categories: [
            { id: "salves", label: "Salves" },
            { id: "body", label: "Body" },
            { id: "soaks", label: "Soaks" }
          ],
          shop: {
            customBox: {
              minItems: 6,
              maxItems: 4,
              discountPercent: 10,
              eligibleCategories: ["salves"]
            }
          }
        }
      }
    }).render();

    const invalidPills = findNodesByClass(invalidVdom, "cms-stat-pill");
    const invalidBoxPill = invalidPills.find((p) => extractText(p).includes("Custom Box:"));
    assert(invalidBoxPill, "Invalid customBox renders warning pill");
    assert(
      String(invalidBoxPill.props.className || "").includes("is-warning"),
      "Invalid customBox pill carries is-warning class"
    );
    assert(
      extractText(invalidBoxPill).includes("1 eligible"),
      "Invalid customBox pill shows current eligible count"
    );

    const alerts = findNodesByClass(invalidVdom, "cms-custom-box-alert");
    assert.strictEqual(alerts.length, 1, "Invalid customBox renders alert callout");
    assert.strictEqual(alerts[0].props.role, "alert", "Custom box alert callout has role='alert'");
    const alertText = extractText(alerts[0]);
    assert(
      alertText.includes("1 eligible in-stock product"),
      "Alert callout displays eligible product count"
    );
    assert(
      alertText.includes(
        "Minimum items in a box (6) cannot be greater than Maximum items in a box (4)"
      ),
      "Alert callout displays inverted range message"
    );
    assert(
      alertText.includes("Only 1 in-stock product qualifies"),
      "Alert callout displays insufficient eligible product count message"
    );

    resetCatalogData();
  }
);

runTest(
  "StoreConfigPreview renders Gift Wrap pill, live cart-row card, alerts, and dark/light themes",
  () => {
    // 1. Active valid giftWrap
    const activeInst = new StoreConfigPreview({
      entry: {
        data: {
          shop: {
            giftWrap: {
              enabled: true,
              label: "Add gift wrapping",
              description: "Hand-wrapped in kraft paper, twine, and dried botanical sprig.",
              price: 5
            }
          }
        }
      }
    });
    const darkVdom = activeInst.render();
    assert.strictEqual(darkVdom.props["data-preview-theme"], "dark");
    const activePill = findNodesByClass(darkVdom, "cms-stat-pill").find((p) =>
      extractText(p).includes("Gift Wrap:")
    );
    assert(activePill, "Active giftWrap renders Gift Wrap status pill");
    assert.strictEqual(extractText(activePill), "Gift Wrap: +$5.00");
    assert(
      String(activePill.props.className || "").includes("is-accent"),
      "Valid active giftWrap pill uses is-accent class"
    );
    const activeCards = findNodesByClass(darkVdom, "cms-gift-wrap-card");
    assert.strictEqual(activeCards.length, 1, "Active giftWrap renders live preview card");
    const cardText = extractText(activeCards[0]);
    assert(cardText.includes("Add gift wrapping"), "Preview card shows gift wrap label");
    assert(cardText.includes("+$5.00"), "Preview card shows formatted price");
    assert(
      cardText.includes("Hand-wrapped in kraft paper, twine, and dried botanical sprig."),
      "Preview card shows gift wrap description"
    );
    assert(
      cardText.includes("Positive price verified"),
      "Valid preview card shows positive verification status"
    );
    assert.strictEqual(
      findNodesByClass(darkVdom, "cms-gift-wrap-alert").length,
      0,
      "Valid giftWrap must not render an inline alert"
    );

    // Light theme toggle keeps pill and card intact
    activeInst.setState({ previewTheme: "light" });
    const lightVdom = activeInst.render();
    assert.strictEqual(lightVdom.props["data-preview-theme"], "light");
    assert.strictEqual(
      findNodesByClass(lightVdom, "cms-gift-wrap-card").length,
      1,
      "Light theme renders giftWrap preview card"
    );

    // 2. Disabled giftWrap renders muted Off pill and hides active preview card
    const offVdom = new StoreConfigPreview({
      entry: {
        data: {
          shop: {
            giftWrap: {
              enabled: false,
              label: "Add gift wrapping",
              price: 5
            }
          }
        }
      }
    }).render();
    const offPill = findNodesByClass(offVdom, "cms-stat-pill").find((p) =>
      extractText(p).includes("Gift Wrap:")
    );
    assert(offPill, "Disabled giftWrap renders Gift Wrap: Off pill");
    assert.strictEqual(extractText(offPill), "Gift Wrap: Off");
    assert(
      String(offPill.props.className || "").includes("is-muted"),
      "Disabled giftWrap pill carries is-muted class"
    );
    assert.strictEqual(
      findNodesByClass(offVdom, "cms-gift-wrap-card").length,
      0,
      "Disabled giftWrap omits active cart-row preview card"
    );

    // 3. Enabled with $0 price renders warning pill and blocking inline role="alert"
    const zeroPriceVdom = new StoreConfigPreview({
      entry: {
        data: {
          shop: {
            giftWrap: {
              enabled: true,
              label: "Add gift wrapping",
              price: 0
            }
          }
        }
      }
    }).render();
    const zeroPill = findNodesByClass(zeroPriceVdom, "cms-stat-pill").find((p) =>
      extractText(p).includes("Gift Wrap:")
    );
    assert(
      zeroPill && String(zeroPill.props.className || "").includes("is-warning"),
      "Zero-price giftWrap pill carries is-warning class"
    );
    const zeroAlerts = findNodesByClass(zeroPriceVdom, "cms-gift-wrap-alert");
    assert.strictEqual(zeroAlerts.length, 1, "Zero-price giftWrap renders inline alert");
    assert.strictEqual(zeroAlerts[0].props.role, "alert");
    assert(
      extractText(zeroAlerts[0]).includes("$0.01"),
      "Zero-price inline alert explains positive price requirement"
    );

    // 4. Enabled with blank label falls back to "Add gift wrapping" and shows warning alert
    const blankLabelVdom = new StoreConfigPreview({
      entry: {
        data: {
          shop: {
            giftWrap: {
              enabled: true,
              label: "",
              price: 5
            }
          }
        }
      }
    }).render();
    const blankLabelCard = findNodesByClass(blankLabelVdom, "cms-gift-wrap-card")[0];
    assert(
      extractText(blankLabelCard).includes("Add gift wrapping"),
      "Blank label falls back to 'Add gift wrapping' in preview card"
    );
    const blankLabelAlerts = findNodesByClass(blankLabelVdom, "cms-gift-wrap-alert");
    assert.strictEqual(blankLabelAlerts.length, 1, "Blank label renders inline warning alert");
    assert.strictEqual(blankLabelAlerts[0].props.role, "alert");
  }
);

runTest(
  "SocialFeedPreview mirrors storefront Instagram/Reel badges, View Post, Shop fallback, and invalid URL notice",
  () => {
    const vdom = new SocialFeedPreview({
      entry: {
        data: {
          posts: [
            {
              image: "assets/img/shea-butter.jpg",
              caption: "Standard post",
              handle: "@yallternativeliving",
              productId: "shea-butter",
              productName: "Lavender Shea Body Butter",
              url: "https://www.instagram.com/p/DF12345/"
            },
            {
              image: "assets/img/backroad-soak.jpg",
              caption: "Reel post",
              handle: "@yallternativeliving",
              url: "https://instagram.com/reel/DF99999?igsh=abc"
            },
            {
              image: "assets/img/sleep-salve.jpg",
              caption: "Spotlight post",
              handle: "@yallternativeliving",
              productId: "sleep-salve",
              productName: "Sleep Salve",
              url: ""
            },
            {
              image: "assets/img/sleep-salve.jpg",
              caption: "Broken profile link",
              handle: "@yallternativeliving",
              productId: "sleep-salve",
              productName: "Sleep Salve",
              url: "https://www.instagram.com/yallternativeliving"
            },
            {
              image: "assets/img/sleep-salve.jpg",
              caption: "Malicious URL",
              handle: "@yallternativeliving",
              url: "javascript:alert(1)"
            }
          ]
        }
      }
    }).render();

    const cards = findNodesByClass(vdom, "cms-social-card");
    assert.strictEqual(cards.length, 5, "All 5 social preview cards should render");

    // Card 0: valid /p/ permalink -> Instagram badge + View Post link, no warning
    const pBadges = findNodesByClass(cards[0], "cms-social-badge");
    assert.strictEqual(pBadges.length, 1, "Valid /p/ URL renders Instagram badge");
    assert.strictEqual(pBadges[0].props["data-badge-type"], "instagram");
    assert(extractText(pBadges[0]).includes("Instagram"));
    const pLinks = findNodesByClass(cards[0], "cms-social-post-link");
    assert.strictEqual(pLinks.length, 1, "Valid /p/ URL renders View Post link");
    assert.strictEqual(pLinks[0].props.href, "https://www.instagram.com/p/DF12345/");
    assert(extractText(pLinks[0]).includes("View Post"));
    assert.strictEqual(findNodesByClass(cards[0], "cms-social-url-warning").length, 0);

    // Card 1: valid /reel/ permalink -> Reel badge + View Post link
    const reelBadges = findNodesByClass(cards[1], "cms-social-badge");
    assert.strictEqual(reelBadges.length, 1, "Valid /reel/ URL renders Reel badge");
    assert.strictEqual(reelBadges[0].props["data-badge-type"], "reel");
    assert(extractText(reelBadges[0]).includes("Reel"));
    const reelLinks = findNodesByClass(cards[1], "cms-social-post-link");
    assert.strictEqual(reelLinks.length, 1, "Valid /reel/ URL renders View Post link");

    // Card 2: blank URL + product tag -> no badge, no warning, Shop <productName> link
    assert.strictEqual(findNodesByClass(cards[2], "cms-social-badge").length, 0);
    assert.strictEqual(findNodesByClass(cards[2], "cms-social-url-warning").length, 0);
    assert.strictEqual(findNodesByClass(cards[2], "cms-social-post-link").length, 0);
    const shopLinks = findNodesByClass(cards[2], "cms-social-product-link");
    assert.strictEqual(shopLinks.length, 1, "Blank URL with product tag renders Shop fallback");
    assert(extractText(shopLinks[0]).includes("Shop Sleep Salve"));

    // Card 3: invalid profile URL -> no badge, no View Post, inline warning + Shop fallback
    assert.strictEqual(findNodesByClass(cards[3], "cms-social-badge").length, 0);
    assert.strictEqual(findNodesByClass(cards[3], "cms-social-post-link").length, 0);
    const warnings = findNodesByClass(cards[3], "cms-social-url-warning");
    assert.strictEqual(warnings.length, 1, "Invalid profile URL renders inline warning");
    assert.strictEqual(warnings[0].props.role, "alert");
    assert.strictEqual(findNodesByClass(cards[3], "cms-social-product-link").length, 1);

    // Card 4: javascript: URL -> never placed in href, renders inline warning
    assert.strictEqual(findNodesByType(cards[4], "a").length, 0);
    assert.strictEqual(findNodesByClass(cards[4], "cms-social-url-warning").length, 1);
  }
);

// --- SECTION 12: LIVE OVERLAY BRIDGE & ALL SIX SUBSCRIBED PREVIEW TEMPLATES ---
console.log("\n12. Live Overlay Bridge & All Six Subscribed Preview Templates:");

runTest(
  "QuizPreview subscribes to catalogState, resolves product and bundle names alongside counts, and resists prototype keys",
  () => {
    resetCatalogData();
    const inst = new QuizPreview({
      entry: {
        data: {
          title: "Apothecary Match",
          questions: [
            {
              title: "Step 1",
              options: [
                {
                  label: "Southern Gothic Calm",
                  description: "Lavender & dark cedar",
                  recommendedProductIds: ["sleep-salve", "new-cedar-balm", "toString"],
                  recommendedBundleIds: ["night-ritual-set", "__proto__"]
                }
              ]
            }
          ]
        }
      }
    });

    inst.componentDidMount();
    const beforeVdom = inst.render();
    const beforeText = extractText(beforeVdom);
    assert(beforeText.includes("3 products · 2 bundles"), "Shows raw counts before catalog loads");
    assert(
      beforeText.includes("sleep-salve"),
      "Falls back to raw product slug before catalog loads"
    );
    assert(
      beforeText.includes("night-ritual-set"),
      "Falls back to raw bundle slug before catalog loads"
    );
    assert(
      !beforeText.includes("[Function"),
      "Prototype keys must not resolve to Object.prototype"
    );

    const prevRev = inst.state.catalogRevision;
    setCatalogData({
      products: [
        { id: "sleep-salve", name: "Magnesium Sleep Salve", price: 18 },
        { id: "new-cedar-balm", name: "Cedar & Sage Balm", price: 20 }
      ],
      bundles: [{ id: "night-ritual-set", name: "Backwoods Burnout Recovery Kit" }]
    });
    assert(
      inst.state.catalogRevision > prevRev,
      "QuizPreview must update catalogRevision on setCatalogData()"
    );

    const afterVdom = inst.render();
    const afterText = extractText(afterVdom);
    assert(afterText.includes("Magnesium Sleep Salve"), "Resolves product name from catalogState");
    assert(afterText.includes("Cedar & Sage Balm"), "Resolves newly added product name");
    assert(
      afterText.includes("Backwoods Burnout Recovery Kit"),
      "Resolves bundle name from catalogState.bundlesById"
    );
    assert(
      afterText.includes("3 products · 2 bundles"),
      "Retains count summary alongside resolved names"
    );

    // Clearing bundles & removing a product reverts to raw slugs
    setCatalogData({
      products: [{ id: "sleep-salve", name: "Magnesium Sleep Salve", price: 18 }],
      bundles: []
    });
    const clearedText = extractText(inst.render());
    assert(
      !clearedText.includes("Cedar & Sage Balm") && clearedText.includes("new-cedar-balm"),
      "Removing a product reverts QuizPreview to raw product slug"
    );
    assert(
      !clearedText.includes("Backwoods Burnout Recovery Kit") &&
        clearedText.includes("night-ritual-set"),
      "Clearing bundles via bundles: [] empties bundlesById and reverts QuizPreview to raw bundle slug"
    );

    inst.componentWillUnmount();
    resetCatalogData();
  }
);

runTest(
  "QuizPreview renders question subtitles and scoring/matching chips with concern resolution, weight defaults, caps, and prototype-key safety",
  () => {
    resetCatalogData();
    const manyCategories = [];
    for (let i = 0; i < 25; i++) {
      manyCategories.push("cat-" + i);
    }
    const inst = new QuizPreview({
      entry: {
        data: {
          title: "Apothecary Match",
          questions: [
            {
              title: "Step 1 of 3: Choose Your Vibe",
              subtitle: "Pick the mood that matches your evening.",
              options: [
                {
                  label: "Southern Gothic Calm",
                  description: "Lavender & dark cedar",
                  shopConcern: "sleep-relaxation",
                  scoreWeight: 12,
                  categories: ["salves", "body", "custom-unknown-cat"],
                  matchBundles: true,
                  matchFeatured: true
                },
                {
                  label: "Zero Weight Option",
                  scoreWeight: 0,
                  shopConcern: "__proto__",
                  categories: ["toString", "__proto__"],
                  matchBundles: false,
                  matchFeatured: false
                },
                {
                  label: "Omitted Weight & Flood Categories",
                  shopConcern: "toString",
                  categories: manyCategories
                }
              ]
            },
            {
              title: "Step 2 of 3: No Subtitle Step",
              options: [
                {
                  label: "Non-Finite Weight Option",
                  scoreWeight: NaN
                }
              ]
            }
          ]
        }
      }
    });

    inst.componentDidMount();
    const beforeVdom = inst.render();
    const steps = findNodesByClass(beforeVdom, "cms-quiz-step");
    assert.strictEqual(steps.length, 2, "Both quiz steps should render");

    const step0Subtitles = findNodesByClass(steps[0], "cms-quiz-step-subtitle");
    assert.strictEqual(step0Subtitles.length, 1, "Question subtitle renders when present");
    assert(
      extractText(step0Subtitles[0]).includes("Pick the mood that matches your evening."),
      "Question subtitle text matches q.subtitle"
    );
    assert.strictEqual(
      findNodesByClass(steps[1], "cms-quiz-step-subtitle").length,
      0,
      "Question subtitle is omitted when q.subtitle is absent"
    );

    const step0Cards = findNodesByClass(steps[0], "cms-mini-card");
    assert.strictEqual(step0Cards.length, 3, "All 3 options in Step 1 should render");

    // Option 0 before catalog loads: raw concern slug, default category labels, explicit weight, both toggles
    const opt0ChipsBefore = findNodesByClass(step0Cards[0], "cms-stat-pill").map(extractText);
    assert(opt0ChipsBefore.includes("Weight: 12"), "Positive scoreWeight renders as Weight: 12");
    assert(
      opt0ChipsBefore.includes("Shop shelf: sleep-relaxation"),
      "Unknown/unloaded shopConcern falls back to raw slug"
    );
    assert(
      opt0ChipsBefore.includes("Category: Salves & Balms"),
      "Known category resolves via resolveCategoryLabel"
    );
    assert(
      opt0ChipsBefore.includes("Category: Body & Skin"),
      "Second known category resolves via resolveCategoryLabel"
    );
    assert(
      opt0ChipsBefore.includes("Category: custom-unknown-cat"),
      "Unknown category falls back to raw slug"
    );
    assert(
      opt0ChipsBefore.includes("Matches gift bundles"),
      "Truthy matchBundles renders plain-language chip"
    );
    assert(
      opt0ChipsBefore.includes("Matches featured products"),
      "Truthy matchFeatured renders plain-language chip"
    );

    // Option 1: scoreWeight: 0 is explicit (not default 5), prototype keys safe, falsy toggles omitted
    const opt1Chips = findNodesByClass(step0Cards[1], "cms-stat-pill").map(extractText);
    assert(opt1Chips.includes("Weight: 0"), "scoreWeight: 0 renders as Weight: 0, not default");
    assert(
      !opt1Chips.some((t) => t.includes("(default)")),
      "scoreWeight: 0 must not fall back to default"
    );
    assert(
      opt1Chips.includes("Shop shelf: __proto__"),
      "Prototype key __proto__ in shopConcern falls back safely to raw string"
    );
    assert(
      opt1Chips.includes("Category: toString") && opt1Chips.includes("Category: __proto__"),
      "Prototype keys in categories fall back safely to raw strings"
    );
    assert(
      !opt1Chips.some((t) => t.includes("[Function") || t.includes("function ")),
      "Prototype keys must never resolve to Object.prototype functions"
    );
    assert(
      !opt1Chips.includes("Matches gift bundles") &&
        !opt1Chips.includes("Matches featured products"),
      "Falsy matchBundles and matchFeatured omit toggle chips"
    );

    // Option 2: omitted weight defaults to 5, categories capped at MAX_TAG_PILLS (20)
    const opt2Chips = findNodesByClass(step0Cards[2], "cms-stat-pill").map(extractText);
    assert(
      opt2Chips.includes("Weight: 5 (default)"),
      "Omitted scoreWeight renders as Weight: 5 (default)"
    );
    assert(
      opt2Chips.includes("Shop shelf: toString"),
      "Prototype key toString in shopConcern falls back safely"
    );
    const opt2CatChips = opt2Chips.filter((t) => t.startsWith("Category: "));
    assert.strictEqual(opt2CatChips.length, 20, "Rendered category chips are capped at 20");

    // Step 2 option: NaN weight falls back to default 5
    const step1Cards = findNodesByClass(steps[1], "cms-mini-card");
    const nanChips = findNodesByClass(step1Cards[0], "cms-stat-pill").map(extractText);
    assert(
      nanChips.includes("Weight: 5 (default)"),
      "Non-finite scoreWeight (NaN) falls back to Weight: 5 (default)"
    );

    // Load concerns and custom category via setCatalogData -> resolves concern shelf name & custom category label
    setCatalogData({
      concerns: [{ id: "sleep-relaxation", name: "Wind-Down & Relaxation", icon: "🌙" }],
      categories: [{ id: "custom-unknown-cat", label: "Custom Rituals" }]
    });
    const afterVdom = inst.render();
    const opt0ChipsAfter = findNodesByClass(
      findNodesByClass(findNodesByClass(afterVdom, "cms-quiz-step")[0], "cms-mini-card")[0],
      "cms-stat-pill"
    ).map(extractText);
    assert(
      opt0ChipsAfter.includes("Shop shelf: Wind-Down & Relaxation"),
      "shopConcern resolves to concern name from catalogState.concernsById"
    );
    assert(
      opt0ChipsAfter.includes("Category: Custom Rituals"),
      "Custom category resolves to label from catalogState.categories"
    );

    // Clearing concerns via concerns: [] reverts to raw concern slug
    setCatalogData({ concerns: [] });
    const clearedVdom = inst.render();
    const opt0ChipsCleared = findNodesByClass(
      findNodesByClass(findNodesByClass(clearedVdom, "cms-quiz-step")[0], "cms-mini-card")[0],
      "cms-stat-pill"
    ).map(extractText);
    assert(
      opt0ChipsCleared.includes("Shop shelf: sleep-relaxation") &&
        !opt0ChipsCleared.includes("Shop shelf: Wind-Down & Relaxation"),
      "Clearing concerns via concerns: [] reverts shopConcern to raw slug"
    );

    inst.componentWillUnmount();
    resetCatalogData();
  }
);

runAsyncTest(
  "QuizPreview resolves human concern names and live renames from cms-labels.js startup sync and storeConfig saves",
  async () => {
    const cmsLabels = require("../admin/cms-labels.js");
    const prevFetch = global.fetch;
    const prevPreviews = global.window.YL_CMS_PREVIEWS;
    const prevLocation = global.window.location;
    const prevLocalStorage = global.window.localStorage;

    const quizEntry = {
      title: "Apothecary Match",
      questions: [
        {
          title: "What do you need?",
          options: [
            {
              label: "Deep Sleep",
              shopConcern: "sleep-relaxation",
              scoreWeight: 8
            }
          ]
        }
      ]
    };

    try {
      resetCatalogData();
      cmsLabels.invalidateValidationContext();
      global.window.YL_CMS_PREVIEWS = { setCatalogData };
      global.window.location = { hostname: "localhost" };
      global.window.localStorage = {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {}
      };
      global.fetch = async (url) => {
        if (url === "/assets/data/products.json") {
          return { ok: true, status: 200, json: async () => ({ products: [] }) };
        }
        if (url === "/assets/data/catalog-config.json") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              categories: [{ id: "salves", label: "Salves" }],
              concerns: [{ id: "sleep-relaxation", name: "Sleep & Wind-Down", icon: "🌙" }],
              sales: [],
              bundles: []
            })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      };

      const inst = new QuizPreview({ entry: { data: quizEntry } });
      inst.componentDidMount();

      // Startup sync pushes concerns through pushCatalogSnapshotToPreviews -> setCatalogData
      await cmsLabels.loadValidationContext();
      const startupChips = findNodesByClass(
        findNodesByClass(findNodesByClass(inst.render(), "cms-quiz-step")[0], "cms-mini-card")[0],
        "cms-stat-pill"
      ).map(extractText);
      assert(
        startupChips.includes("Shop shelf: Sleep & Wind-Down"),
        "QuizPreview must render human concern name after cms-labels startup sync"
      );

      // Live storeConfig edit renames the concern
      cmsLabels.recordSessionSave("storeConfig", {
        categories: [{ id: "salves", label: "Salves" }],
        concerns: [{ id: "sleep-relaxation", name: "Nighttime Calm", icon: "🌙" }],
        sales: [],
        bundles: []
      });
      const renamedChips = findNodesByClass(
        findNodesByClass(findNodesByClass(inst.render(), "cms-quiz-step")[0], "cms-mini-card")[0],
        "cms-stat-pill"
      ).map(extractText);
      assert(
        renamedChips.includes("Shop shelf: Nighttime Calm") &&
          !renamedChips.includes("Shop shelf: Sleep & Wind-Down"),
        "QuizPreview must reflect live concern rename from recordSessionSave('storeConfig')"
      );

      // Clearing all concerns reverts cleanly to raw slug
      cmsLabels.recordSessionSave("storeConfig", {
        categories: [{ id: "salves", label: "Salves" }],
        concerns: [],
        sales: [],
        bundles: []
      });
      const clearedChips = findNodesByClass(
        findNodesByClass(findNodesByClass(inst.render(), "cms-quiz-step")[0], "cms-mini-card")[0],
        "cms-stat-pill"
      ).map(extractText);
      assert(
        clearedChips.includes("Shop shelf: sleep-relaxation") &&
          !clearedChips.includes("Shop shelf: Nighttime Calm"),
        "QuizPreview must fall back to raw slug after clearing concerns via recordSessionSave('storeConfig')"
      );

      inst.componentWillUnmount();
    } finally {
      cmsLabels.invalidateValidationContext();
      resetCatalogData();
      global.fetch = prevFetch;
      if (prevPreviews === undefined) {
        delete global.window.YL_CMS_PREVIEWS;
      } else {
        global.window.YL_CMS_PREVIEWS = prevPreviews;
      }
      if (prevLocation === undefined) {
        delete global.window.location;
      } else {
        global.window.location = prevLocation;
      }
      if (prevLocalStorage === undefined) {
        delete global.window.localStorage;
      } else {
        global.window.localStorage = prevLocalStorage;
      }
    }
  }
);

runTest(
  "QuizPreview renders Step 4 allergen multi-select parity, exclusive badge, option icons, and suppresses Weight chips",
  () => {
    resetCatalogData();
    const quizData = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../assets/data/quiz.json"), "utf8")
    );
    const inst = new QuizPreview({ entry: { data: quizData } });
    inst.componentDidMount();
    const vdom = inst.render();
    const steps = findNodesByClass(vdom, "cms-quiz-step");
    assert.strictEqual(steps.length, 4, "All 4 steps from assets/data/quiz.json must render");

    // Steps 1-3 remain single-select with Weight chips and no checkboxes or step badges
    for (let i = 0; i < 3; i++) {
      assert.strictEqual(
        steps[i].props["data-step-type"],
        "single",
        `Step ${i + 1} must be single-select`
      );
      assert.strictEqual(
        findNodesByClass(steps[i], "cms-quiz-badge-multi").length,
        0,
        `Step ${i + 1} must not show Multi-select filter badge`
      );
      assert.strictEqual(
        findNodesByClass(steps[i], "cms-quiz-badge-optional").length,
        0,
        `Step ${i + 1} must not show Optional badge`
      );
      assert.strictEqual(
        findNodesByClass(steps[i], "cms-quiz-checkbox").length,
        0,
        `Step ${i + 1} must not render checkboxes`
      );
      const stepCards = findNodesByClass(steps[i], "cms-mini-card");
      assert(stepCards.length > 0, `Step ${i + 1} must render option cards`);
      stepCards.forEach((card, cIdx) => {
        const pills = findNodesByClass(card, "cms-stat-pill").map(extractText);
        assert(
          pills.some((t) => t.startsWith("Weight: ")),
          `Step ${i + 1} option ${cIdx + 1} must retain its Weight pill`
        );
      });
    }

    // Step 4 (allergens): multi-select badges, inert checkboxes, exclusive badge, zero Weight pills
    const step4 = steps[3];
    assert.strictEqual(
      step4.props["data-step-type"],
      "multi",
      "Step 4 must have data-step-type=multi"
    );
    const step4MultiBadges = findNodesByClass(step4, "cms-quiz-badge-multi").map(extractText);
    const step4OptBadges = findNodesByClass(step4, "cms-quiz-badge-optional").map(extractText);
    assert.deepStrictEqual(
      step4MultiBadges,
      ["Multi-select filter"],
      "Step 4 must render Multi-select filter badge"
    );
    assert.deepStrictEqual(step4OptBadges, ["Optional"], "Step 4 must render Optional badge");

    const step4Cards = findNodesByClass(step4, "cms-mini-card");
    assert.strictEqual(step4Cards.length, 7, "Step 4 must render all 7 allergen option cards");
    step4Cards.forEach((card, idx) => {
      const checkboxes = findNodesByClass(card, "cms-quiz-checkbox");
      assert.strictEqual(
        checkboxes.length,
        1,
        `Step 4 option ${idx + 1} must render an inert checkbox`
      );
      assert.strictEqual(
        checkboxes[0].props["aria-hidden"],
        "true",
        "Preview checkbox indicator must be aria-hidden and inert"
      );
      const pills = findNodesByClass(card, "cms-stat-pill").map(extractText);
      assert(
        !pills.some((t) => t.includes("Weight:")),
        `Step 4 option ${idx + 1} must suppress Weight chips`
      );
      assert.strictEqual(
        findNodesByClass(card, "cms-quiz-rule-chips").length,
        0,
        `Step 4 option ${idx + 1} must not render an empty rule-chips container`
      );
    });

    const noSensBadges = findNodesByClass(step4Cards[0], "cms-quiz-exclusive-badge").map(
      extractText
    );
    assert.deepStrictEqual(
      noSensBadges,
      ["Clears other choices"],
      "No Sensitivities must display the Clears other choices exclusive badge"
    );
    for (let i = 1; i < step4Cards.length; i++) {
      assert.strictEqual(
        findNodesByClass(step4Cards[i], "cms-quiz-exclusive-badge").length,
        0,
        `Non-exclusive Step 4 option ${i + 1} must not display an exclusive badge`
      );
    }

    // Standalone optional single-select, implicit-optional multi-select, and opt.icon rendering
    const customInst = new QuizPreview({
      entry: {
        data: {
          title: "Custom Quiz",
          questions: [
            {
              title: "Optional Single Step",
              type: "single",
              optional: true,
              options: [
                { label: "Moonlit Calm", icon: "🌙", scoreWeight: 7 },
                { label: "Blank Icon Option", icon: "   ", scoreWeight: 3 }
              ]
            },
            {
              title: "Multi Without Explicit Optional Flag",
              type: "multi",
              options: [
                { label: "No Sensitivities", icon: "🌿", exclusive: true },
                { label: "Beeswax", icon: 42 }
              ]
            }
          ]
        }
      }
    });
    const customVdom = customInst.render();
    const customSteps = findNodesByClass(customVdom, "cms-quiz-step");
    assert.strictEqual(
      findNodesByClass(customSteps[0], "cms-quiz-badge-multi").length,
      0,
      "Optional single-select step must not show Multi-select filter badge"
    );
    assert.strictEqual(
      findNodesByClass(customSteps[0], "cms-quiz-badge-optional").length,
      1,
      "Optional single-select step must show Optional badge"
    );
    const singleCards = findNodesByClass(customSteps[0], "cms-mini-card");
    const icon0 = findNodesByClass(singleCards[0], "cms-quiz-option-icon");
    assert.strictEqual(icon0.length, 1, "Single-select option with icon must render icon span");
    assert.strictEqual(extractText(icon0[0]), "🌙", "Option icon must render emoji text");
    assert.strictEqual(
      findNodesByClass(singleCards[1], "cms-quiz-option-icon").length,
      0,
      "Whitespace-only icon must not render icon span"
    );

    // Multi step without explicit optional: true still shows both badges (build-site-data.js parity)
    assert.strictEqual(
      findNodesByClass(customSteps[1], "cms-quiz-badge-multi").length,
      1,
      "Multi step must show Multi-select filter badge"
    );
    assert.strictEqual(
      findNodesByClass(customSteps[1], "cms-quiz-badge-optional").length,
      1,
      "Multi step must implicitly show Optional badge even when optional is omitted"
    );
    const multiCards = findNodesByClass(customSteps[1], "cms-mini-card");
    const multiIcon0 = findNodesByClass(multiCards[0], "cms-quiz-option-icon");
    assert.strictEqual(multiIcon0.length, 1, "Multi-select option with icon must render icon span");
    assert.strictEqual(
      extractText(multiIcon0[0]),
      "🌿",
      "Multi-select icon must render emoji text"
    );
    assert.strictEqual(
      findNodesByClass(multiCards[1], "cms-quiz-option-icon").length,
      0,
      "Non-string icon must not render icon span"
    );

    inst.componentWillUnmount();
    resetCatalogData();
  }
);

runTest(
  "admin/config.yml quiz schema declares type, optional, exclusive, and optional scoreWeight without condition rules",
  () => {
    const configText = fs.readFileSync(path.join(__dirname, "../admin/config.yml"), "utf8");
    const cfg = yaml.load(configText);
    assert.deepStrictEqual(
      cfg.backend && cfg.backend.auth_methods,
      ["oauth", "token"],
      "backend.auth_methods must remain [oauth, token]"
    );
    const quiz = (cfg.singletons || []).find((s) => s && s.name === "quiz");
    assert(quiz, "quiz singleton must exist in admin/config.yml");
    const questionsField = (quiz.fields || []).find((f) => f && f.name === "questions");
    assert(questionsField, "quiz.questions field must exist");
    const qFields = questionsField.fields || [];
    const typeField = qFields.find((f) => f && f.name === "type");
    const optionalField = qFields.find((f) => f && f.name === "optional");
    const optionsField = qFields.find((f) => f && f.name === "options");
    const qIdField = qFields.find((f) => f && f.name === "id");
    const qNameField = qFields.find((f) => f && f.name === "name");

    assert(typeField && typeField.widget === "select", "quiz question type must be a select field");
    assert.strictEqual(typeField.required, false, "quiz question type must be optional");
    const typeValues = (typeField.options || []).map((o) =>
      typeof o === "string" ? o : o && o.value
    );
    assert(
      typeValues.includes("single") && typeValues.includes("multi"),
      "quiz question type select must include single and multi values"
    );

    assert(
      optionalField && optionalField.widget === "boolean",
      "quiz question optional must be a boolean field"
    );
    assert.strictEqual(optionalField.required, false, "quiz question optional must be optional");

    const optFields = (optionsField && optionsField.fields) || [];
    const exclusiveField = optFields.find((f) => f && f.name === "exclusive");
    const weightField = optFields.find((f) => f && f.name === "scoreWeight");
    const optValField = optFields.find((f) => f && f.name === "value");

    assert(
      exclusiveField && exclusiveField.widget === "boolean",
      "quiz option exclusive must be a boolean field"
    );
    assert.strictEqual(exclusiveField.required, false, "quiz option exclusive must be optional");
    assert(weightField, "quiz option scoreWeight must exist");
    assert.strictEqual(
      weightField.required,
      false,
      "quiz option scoreWeight must be required: false so filter options save cleanly"
    );
    assert(
      qIdField &&
        qIdField.widget === "hidden" &&
        qNameField &&
        qNameField.widget === "hidden" &&
        optValField &&
        optValField.widget === "hidden",
      "Internal quiz keys (id, name, value) must remain hidden"
    );
    assert(
      qFields.every((f) => !f.condition) && optFields.every((f) => !f.condition),
      "Quiz schema fields must not use Sveltia condition rules"
    );
  }
);

runTest(
  "SocialFeedPreview subscribes to catalogState and resolves missing productName (including Shop fallback link)",
  () => {
    resetCatalogData();
    const inst = new SocialFeedPreview({
      entry: {
        data: {
          posts: [
            {
              image: "assets/img/sleep-salve.jpg",
              caption: "No explicit productName",
              handle: "@yallternativeliving",
              productId: "pending-salve",
              url: ""
            },
            {
              image: "assets/img/shea-butter.jpg",
              caption: "Explicit productName preserved",
              handle: "@yallternativeliving",
              productId: "pending-salve",
              productName: "Custom Override Label",
              url: ""
            }
          ]
        }
      }
    });

    inst.componentDidMount();
    const beforeCards = findNodesByClass(inst.render(), "cms-social-card");
    assert(
      extractText(beforeCards[0]).includes("pending-salve"),
      "Falls back to raw slug before catalog resolves"
    );
    assert.strictEqual(
      findNodesByClass(beforeCards[0], "cms-social-product-link").length,
      0,
      "Omits Shop fallback link when neither productName nor catalog entry exists"
    );

    const prevRev = inst.state.catalogRevision;
    setCatalogData({
      products: [{ id: "pending-salve", name: "Midnight Cedar Salve", price: 19 }]
    });
    assert(
      inst.state.catalogRevision > prevRev,
      "SocialFeedPreview must update catalogRevision on setCatalogData()"
    );

    const afterCards = findNodesByClass(inst.render(), "cms-social-card");
    assert(
      extractText(afterCards[0]).includes("Midnight Cedar Salve"),
      "Resolves missing productName from catalogState.productsById"
    );
    const shopLinks = findNodesByClass(afterCards[0], "cms-social-product-link");
    assert.strictEqual(
      shopLinks.length,
      1,
      "Renders Shop fallback link when catalog resolves productName"
    );
    assert(
      extractText(shopLinks[0]).includes("Shop Midnight Cedar Salve"),
      "Shop fallback link uses resolved catalog product name"
    );
    const img0 = findNodesByType(afterCards[0], "img")[0];
    assert.strictEqual(
      img0.props.alt,
      "Instagram post: No explicit productName",
      "Image alt follows storefront caption fallback when imageAlt/altText are unset"
    );

    // Explicit productName still takes precedence
    assert(
      extractText(afterCards[1]).includes("Custom Override Label"),
      "Explicit post.productName remains preserved"
    );

    // Deleting/drafting the product drops the resolved name and Shop link
    setCatalogData({ products: [] });
    const removedCards = findNodesByClass(inst.render(), "cms-social-card");
    assert(
      !extractText(removedCards[0]).includes("Midnight Cedar Salve") &&
        extractText(removedCards[0]).includes("pending-salve"),
      "Deleting/drafting product reverts SocialFeedPreview tag to raw slug"
    );
    assert.strictEqual(
      findNodesByClass(removedCards[0], "cms-social-product-link").length,
      0,
      "Deleting/drafting product hides Shop fallback link when productName is omitted"
    );

    inst.componentWillUnmount();
    resetCatalogData();
  }
);

runTest(
  "SocialFeedPreview aligns blank/whitespace handle fallback to @yallternativeliving (ignoring post.author) alongside catalog lookup and /reel/ detection",
  () => {
    resetCatalogData();
    setCatalogData({
      products: [{ id: "parity-salve", name: "Parity Pine Salve", price: 18 }]
    });

    const vdom = new SocialFeedPreview({
      entry: {
        data: {
          posts: [
            {
              image: "assets/img/sleep-salve.jpg",
              caption: "Blank handle with legacy author",
              handle: "",
              author: "@legacyauthor",
              productId: "parity-salve",
              url: ""
            },
            {
              image: "assets/img/backroad-soak.jpg",
              caption: "Whitespace handle on reel",
              handle: "   ",
              author: "@reelauthor",
              url: "https://www.instagram.com/reel/ParityReel999/"
            },
            {
              image: "assets/img/shea-butter.jpg",
              caption: "Trimmed explicit handle",
              handle: "  @shopper  ",
              author: "@ignoredauthor",
              url: ""
            }
          ]
        }
      }
    }).render();

    const cards = findNodesByClass(vdom, "cms-social-card");
    assert.strictEqual(cards.length, 3, "All 3 parity preview cards should render");

    // Card 0: blank handle ignores post.author and resolves catalog productName
    const handle0 = findNodesByClass(cards[0], "cms-social-handle");
    assert.strictEqual(
      extractText(handle0[0]),
      "@yallternativeliving",
      "Blank post.handle must default directly to @yallternativeliving instead of post.author"
    );
    const shopLinks0 = findNodesByClass(cards[0], "cms-social-product-link");
    assert.strictEqual(shopLinks0.length, 1, "Catalog productName enables Shop fallback link");
    assert(extractText(shopLinks0[0]).includes("Shop Parity Pine Salve"));

    // Card 1: whitespace handle ignores post.author and /reel/ URL renders Reel badge
    const handle1 = findNodesByClass(cards[1], "cms-social-handle");
    assert.strictEqual(
      extractText(handle1[0]),
      "@yallternativeliving",
      "Whitespace-only post.handle must default directly to @yallternativeliving"
    );
    const reelBadges = findNodesByClass(cards[1], "cms-social-badge");
    assert.strictEqual(reelBadges.length, 1, "/reel/ URL renders Reel badge");
    assert.strictEqual(reelBadges[0].props["data-badge-type"], "reel");
    assert(extractText(reelBadges[0]).includes("Reel"));

    // Card 2: padded explicit handle is trimmed
    const handle2 = findNodesByClass(cards[2], "cms-social-handle");
    assert.strictEqual(
      extractText(handle2[0]),
      "@shopper",
      "Explicit handle with surrounding whitespace is trimmed"
    );

    resetCatalogData();
  }
);

runTest(
  "All six subscribed preview templates react to merged setCatalogData() updates (add, edit, clear sales, delete/draft)",
  () => {
    resetCatalogData();

    const prodInst = new ProductPreview({
      entry: {
        data: {
          id: "hero-balm",
          name: "Hero Balm",
          category: "custom-elixirs",
          price: 20,
          inStock: true,
          pairsWith: ["pending-oil"]
        }
      }
    });
    const journalInst = new JournalPreview({
      entry: {
        data: {
          title: "Launch Story",
          body: "Trying out our newest batch.",
          featuredProductId: "pending-oil"
        }
      }
    });
    const storeInst = new StoreConfigPreview({
      entry: {
        data: {
          bundles: [
            {
              id: "launch-bundle",
              name: "Launch Bundle",
              price: "",
              discountPercent: 10,
              productIds: ["hero-balm", "pending-oil"]
            }
          ]
        }
      }
    });
    const reviewsInst = new ReviewsPreview({
      entry: {
        data: {
          reviews: [{ name: "Sam", rating: 5, text: "Love it", productId: "pending-oil" }]
        }
      }
    });
    const quizInst = new QuizPreview({
      entry: {
        data: {
          questions: [
            {
              title: "Pick",
              options: [
                {
                  label: "Glow",
                  recommendedProductIds: ["pending-oil"],
                  recommendedBundleIds: ["launch-bundle"]
                }
              ]
            }
          ]
        }
      }
    });
    const socialInst = new SocialFeedPreview({
      entry: {
        data: {
          posts: [{ image: "assets/img/shimmer-oil.jpg", productId: "pending-oil", url: "" }]
        }
      }
    });

    const allInsts = [prodInst, journalInst, storeInst, reviewsInst, quizInst, socialInst];
    allInsts.forEach((inst) => inst.componentDidMount());

    // Before overlay push: Journal shows fallback, StoreConfig hides price
    assert(
      extractText(journalInst.render()).includes(
        "Product card will display automatically on the published post."
      ),
      "JournalPreview shows fallback before pending product arrives"
    );
    assert.strictEqual(
      findNodesByClass(storeInst.render(), "price").length,
      0,
      "StoreConfigPreview hides bundle price before pending product arrives"
    );

    // Push merged overlay with new product, custom category label, category sale, and bundle
    setCatalogData({
      categories: [{ id: "custom-elixirs", label: "Botanical Elixirs" }],
      sales: [{ category: "custom-elixirs", percentOff: 25, label: "Elixir Flash Sale" }],
      bundles: [{ id: "launch-bundle", name: "Fresh Launch Bundle" }],
      products: [
        {
          id: "hero-balm",
          name: "Hero Balm",
          category: "custom-elixirs",
          price: 20,
          inStock: true
        },
        {
          id: "pending-oil",
          name: "Pending Shimmer Oil",
          category: "custom-elixirs",
          price: 30,
          inStock: true
        }
      ]
    });

    const prodText = extractText(prodInst.render());
    assert(
      prodText.includes("Botanical Elixirs"),
      "ProductPreview resolves pending category label"
    );
    assert(prodText.includes("Elixir Flash Sale"), "ProductPreview applies pending category sale");
    assert(prodText.includes("$15.00"), "ProductPreview computes 25% off $20 => $15.00");
    assert(prodText.includes("Pending Shimmer Oil"), "ProductPreview resolves pairsWith name");

    const journalText = extractText(journalInst.render());
    assert(
      !journalText.includes("Product card will display automatically on the published post.") &&
        journalText.includes("Pending Shimmer Oil"),
      "JournalPreview renders full product card for pending product"
    );

    const storePrices = findNodesByClass(storeInst.render(), "price");
    assert.strictEqual(storePrices.length, 1, "StoreConfigPreview computes bundle price");
    assert.strictEqual(
      extractText(storePrices[0]),
      "$45.00",
      "Bundle of $20 + $30 with 10% off computes $45.00"
    );

    assert(
      extractText(reviewsInst.render()).includes("Pending Shimmer Oil"),
      "ReviewsPreview resolves pending product name"
    );
    assert(
      extractText(quizInst.render()).includes("Pending Shimmer Oil") &&
        extractText(quizInst.render()).includes("Fresh Launch Bundle"),
      "QuizPreview resolves pending product and bundle names"
    );
    assert(
      extractText(socialInst.render()).includes("Shop Pending Shimmer Oil"),
      "SocialFeedPreview resolves pending product name for Shop link"
    );

    // Clear all sales and remove pending-oil (deleted or drafted)
    setCatalogData({
      categories: [],
      sales: [],
      bundles: [],
      products: [
        { id: "hero-balm", name: "Hero Balm", category: "custom-elixirs", price: 20, inStock: true }
      ]
    });

    const clearedProdText = extractText(prodInst.render());
    assert(
      !clearedProdText.includes("Elixir Flash Sale") && clearedProdText.includes("$20.00"),
      "Clearing sales via sales: [] removes category sale from ProductPreview"
    );
    assert(
      !clearedProdText.includes("Botanical Elixirs"),
      "Clearing categories via categories: [] removes custom category label"
    );
    assert(
      extractText(journalInst.render()).includes(
        "Product card will display automatically on the published post."
      ),
      "Deleting/drafting product reverts JournalPreview to missing-product fallback"
    );
    assert.strictEqual(
      findNodesByClass(storeInst.render(), "price").length,
      0,
      "Deleting/drafting product hides StoreConfigPreview bundle price"
    );
    assert(
      !extractText(reviewsInst.render()).includes("Pending Shimmer Oil") &&
        extractText(reviewsInst.render()).includes("pending-oil"),
      "Deleting/drafting product reverts ReviewsPreview to raw slug"
    );

    allInsts.forEach((inst) => inst.componentWillUnmount());
    resetCatalogData();
  }
);

// --- SECTION 13: PRODUCT CARD PARITY (RADIO PILLS, VOLUME RULES, LOYALTY, STRIKETHROUGH, TAG ORDER) ---
console.log(
  "\n13. Product Card Parity (Radio Pills, Volume Rules, Loyalty, Strikethrough & Tag Order):"
);

runTest(
  "ProductPreview renders inline .pdp-variant-price only when option deltas differ and updates state on radio change",
  () => {
    resetCatalogData();
    // 1. Differing deltas -> inline prices rendered
    const pricedInst = new ProductPreview({
      entry: {
        data: {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          category: "salves",
          price: 20,
          variants: {
            name: "Size",
            options: [
              { label: "2 oz", priceDelta: 0 },
              { label: "1 oz", priceDelta: -6 }
            ]
          }
        }
      }
    });
    const pricedVdom = pricedInst.render();
    const inlinePrices = findNodesByClass(pricedVdom, "pdp-variant-price");
    assert.strictEqual(inlinePrices.length, 2, "Differing deltas must show inline prices");
    assert(extractText(inlinePrices[0]).includes("$20"));
    assert(extractText(inlinePrices[1]).includes("$14"));
    const unitBadges = findNodesByClass(pricedVdom, "pdp-variant-unit");
    const savingsBadges = findNodesByClass(pricedVdom, "pdp-variant-savings");
    assert.strictEqual(
      unitBadges.length,
      2,
      "Frankincense Salve must render 2 .pdp-variant-unit badges"
    );
    assert.strictEqual(extractText(unitBadges[0]), "$10.00 per oz");
    assert.strictEqual(extractText(unitBadges[1]), "$14.00 per oz");
    assert.strictEqual(
      savingsBadges.length,
      1,
      "Frankincense Salve must render 1 .pdp-variant-savings badge"
    );
    assert.strictEqual(extractText(savingsBadges[0]), "Save 29%");
    assert.strictEqual(
      findNodesByType(pricedVdom, "select").length,
      0,
      "Legacy <select> must not render"
    );

    // Selecting option 1 via radio onChange updates price and points
    const radios = findNodesByType(pricedVdom, "input").filter((n) => n.props.type === "radio");
    radios[1].props.onChange();
    const afterSelect = pricedInst.render();
    assert(
      extractText(findNodesByClass(afterSelect, "card-price-block")[0]).includes("$14.00"),
      "Selecting 1 oz updates main price to $14.00"
    );
    assert.strictEqual(
      extractText(findNodesByClass(afterSelect, "pts-val")[0]),
      "14",
      "Selecting 1 oz recalculates Alt-Points to 14"
    );

    // 2. Bath tea ("per soak") and multi-pack ("each") unit pricing & savings badges
    const bathTeaVdom = new ProductPreview({
      entry: {
        data: {
          id: "bath-tea",
          name: "Moonlit Meadow Bath Tea",
          category: "ritual",
          price: 12,
          variants: {
            name: "Size",
            options: [
              { label: "Single Soak", priceDelta: 0 },
              { label: "3-Pack", priceDelta: 12 }
            ]
          }
        }
      }
    }).render();
    const soakUnits = findNodesByClass(bathTeaVdom, "pdp-variant-unit");
    const soakSavings = findNodesByClass(bathTeaVdom, "pdp-variant-savings");
    assert.strictEqual(soakUnits.length, 2, "Bath tea must render 2 per-soak unit badges");
    assert.strictEqual(extractText(soakUnits[0]), "$12.00 per soak");
    assert.strictEqual(extractText(soakUnits[1]), "$8.00 per soak");
    assert.strictEqual(soakSavings.length, 1, "Bath tea 3-Pack must render Save 33% badge");
    assert.strictEqual(extractText(soakSavings[0]), "Save 33%");

    const packVdom = new ProductPreview({
      entry: {
        data: {
          id: "incense-pack",
          name: "Cedar Cones",
          category: "ritual",
          price: 10,
          variants: {
            name: "Pack",
            options: [
              { label: "2-Pack", priceDelta: 0 },
              { label: "6-Pack", priceDelta: 10 }
            ]
          }
        }
      }
    }).render();
    const eachUnits = findNodesByClass(packVdom, "pdp-variant-unit");
    const eachSavings = findNodesByClass(packVdom, "pdp-variant-savings");
    assert.strictEqual(eachUnits.length, 2, "Non-soak packs must render 2 'each' unit badges");
    assert.strictEqual(extractText(eachUnits[0]), "$5.00 each");
    assert.strictEqual(extractText(eachUnits[1]), "$3.33 each");
    assert.strictEqual(eachSavings.length, 1);
    assert.strictEqual(extractText(eachSavings[0]), "Save 33%");

    // 3. Equal deltas (all 0) -> no inline .pdp-variant-price, .pdp-variant-unit, or .pdp-variant-savings
    const flatVdom = new ProductPreview({
      entry: {
        data: {
          id: "unisex-tshirt",
          name: "Rainbow Stag Tee",
          price: 28,
          variants: {
            name: "Size",
            options: [
              { label: "S", priceDelta: 0 },
              { label: "M", priceDelta: 0 }
            ]
          }
        }
      }
    }).render();
    assert.strictEqual(
      findNodesByClass(flatVdom, "pdp-variant-price").length,
      0,
      "Uniform deltas must omit inline .pdp-variant-price"
    );
    assert.strictEqual(
      findNodesByClass(flatVdom, "pdp-variant-unit").length,
      0,
      "Uniform-price apparel must omit .pdp-variant-unit"
    );
    assert.strictEqual(
      findNodesByClass(flatVdom, "pdp-variant-savings").length,
      0,
      "Uniform-price apparel must omit .pdp-variant-savings"
    );

    // 4. Sold-out option renders only 'sold out' with 0 unit/savings badges
    const soldOutOptVdom = new ProductPreview({
      entry: {
        data: {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          category: "salves",
          price: 20,
          variants: {
            name: "Size",
            options: [
              { label: "2 oz", priceDelta: 0, soldOut: true },
              { label: "1 oz", priceDelta: -6 }
            ]
          }
        }
      }
    }).render();
    const soldOutPills = findNodesByClass(soldOutOptVdom, "is-sold-out");
    assert.strictEqual(soldOutPills.length, 1, "Sold-out option pill must render");
    assert(extractText(soldOutPills[0]).includes("sold out"), "Sold-out pill must say 'sold out'");
    assert.strictEqual(
      findNodesByClass(soldOutPills[0], "pdp-variant-price").length,
      0,
      "Sold-out pill must omit .pdp-variant-price"
    );
    assert.strictEqual(
      findNodesByClass(soldOutPills[0], "pdp-variant-unit").length,
      0,
      "Sold-out pill must omit .pdp-variant-unit"
    );
    assert.strictEqual(
      findNodesByClass(soldOutPills[0], "pdp-variant-savings").length,
      0,
      "Sold-out pill must omit .pdp-variant-savings"
    );
    assert.strictEqual(
      findNodesByClass(soldOutOptVdom, "pdp-variant-savings").length,
      0,
      "No savings badge when the larger discounted option is sold out"
    );

    // 5. Missing/zero price and single-size products omit both badges without errors
    const missingPriceVdom = new ProductPreview({
      entry: {
        data: {
          id: "draft-salve",
          name: "Draft Salve",
          variants: {
            name: "Size",
            options: [
              { label: "2 oz", priceDelta: 0 },
              { label: "4 oz", priceDelta: 10 }
            ]
          }
        }
      }
    }).render();
    assert.strictEqual(findNodesByClass(missingPriceVdom, "pdp-variant-unit").length, 0);
    assert.strictEqual(findNodesByClass(missingPriceVdom, "pdp-variant-savings").length, 0);

    const zeroPriceVdom = new ProductPreview({
      entry: {
        data: {
          id: "zero-salve",
          name: "Zero Salve",
          price: 0,
          variants: {
            name: "Size",
            options: [
              { label: "2 oz", priceDelta: 0 },
              { label: "4 oz", priceDelta: 10 }
            ]
          }
        }
      }
    }).render();
    assert.strictEqual(findNodesByClass(zeroPriceVdom, "pdp-variant-unit").length, 0);
    assert.strictEqual(findNodesByClass(zeroPriceVdom, "pdp-variant-savings").length, 0);

    const singleSizeVdom = new ProductPreview({
      entry: {
        data: {
          id: "single-salve",
          name: "Single Size Salve",
          price: 18,
          variants: {
            name: "Size",
            options: [{ label: "2 oz", priceDelta: 0 }]
          }
        }
      }
    }).render();
    assert.strictEqual(findNodesByClass(singleSizeVdom, "pdp-variant-unit").length, 0);
    assert.strictEqual(findNodesByClass(singleSizeVdom, "pdp-variant-savings").length, 0);
  }
);

runTest(
  "ProductPreview recalculates .pdp-variant-unit and .pdp-variant-savings from pricing.effectiveBase under product and category sales",
  () => {
    resetCatalogData();
    // 1. Product-level sale: $20 -> $16 effectiveBase; 2 oz = $16 ($8.00/oz), 1 oz = $10 ($10.00/oz), Save 20%
    const prodSaleVdom = new ProductPreview({
      entry: {
        data: {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          category: "salves",
          price: 20,
          sale: { price: 16, label: "20% Off" },
          variants: {
            name: "Size",
            options: [
              { label: "2 oz", priceDelta: 0 },
              { label: "1 oz", priceDelta: -6 }
            ]
          }
        }
      }
    }).render();
    const prodSaleUnits = findNodesByClass(prodSaleVdom, "pdp-variant-unit");
    const prodSaleSavings = findNodesByClass(prodSaleVdom, "pdp-variant-savings");
    assert.strictEqual(prodSaleUnits.length, 2, "Product sale must render 2 unit price badges");
    assert.strictEqual(extractText(prodSaleUnits[0]), "$8.00 per oz");
    assert.strictEqual(extractText(prodSaleUnits[1]), "$10.00 per oz");
    assert.strictEqual(prodSaleSavings.length, 1, "Product sale must render recalculated savings");
    assert.strictEqual(extractText(prodSaleSavings[0]), "Save 20%");

    // 2. Category-level sale: 25% off salves ($20 -> $15 effectiveBase); 2 oz = $15 ($7.50/oz), 1 oz = $9 ($9.00/oz), Save 17%
    setCatalogData({
      categories: [{ id: "salves", label: "Salves & Balms" }],
      sales: [{ category: "salves", percentOff: 25, label: "25% Off Salves" }]
    });
    const catSaleVdom = new ProductPreview({
      entry: {
        data: {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          category: "salves",
          price: 20,
          variants: {
            name: "Size",
            options: [
              { label: "2 oz", priceDelta: 0 },
              { label: "1 oz", priceDelta: -6 }
            ]
          }
        }
      }
    }).render();
    const catSaleUnits = findNodesByClass(catSaleVdom, "pdp-variant-unit");
    const catSaleSavings = findNodesByClass(catSaleVdom, "pdp-variant-savings");
    assert.strictEqual(catSaleUnits.length, 2, "Category sale must render 2 unit price badges");
    assert.strictEqual(extractText(catSaleUnits[0]), "$7.50 per oz");
    assert.strictEqual(extractText(catSaleUnits[1]), "$9.00 per oz");
    assert.strictEqual(catSaleSavings.length, 1, "Category sale must render recalculated savings");
    assert.strictEqual(extractText(catSaleSavings[0]), "Save 17%");
    resetCatalogData();
  }
);

runTest(
  "ProductPreview suppresses <s class='original-price'> when selected variant has non-zero priceDelta",
  () => {
    resetCatalogData();
    const inst = new ProductPreview({
      entry: {
        data: {
          id: "sale-salve",
          name: "Sale Salve",
          category: "salves",
          price: 20,
          sale: { price: 16, label: "20% Off" },
          variants: {
            name: "Size",
            options: [
              { label: "2 oz", priceDelta: 0 },
              { label: "1 oz", priceDelta: -6 }
            ]
          }
        }
      }
    });
    const vdom0 = inst.render();
    assert.strictEqual(
      findNodesByType(vdom0, "s").length,
      1,
      "Zero-delta variant on sale item keeps <s class='original-price'>"
    );
    assert.strictEqual(extractText(findNodesByType(vdom0, "s")[0]), "$20.00");

    // Switch to non-zero delta variant (-6)
    const radios = findNodesByType(vdom0, "input").filter((n) => n.props.type === "radio");
    radios[1].props.onChange();
    const vdom1 = inst.render();
    assert.strictEqual(
      findNodesByType(vdom1, "s").length,
      0,
      "Non-zero delta variant on sale item suppresses <s class='original-price'>"
    );
    assert(
      extractText(findNodesByClass(vdom1, "card-price-block")[0]).includes("$10.00"),
      "Sale base $16 + (-6) = $10.00"
    );
  }
);

runTest(
  "ProductPreview hydrates volumePricing and content.json loyalty config, toggling volume note on variant switch",
  () => {
    resetCatalogData();
    setCatalogData({
      volumePricing: [
        {
          id: "salves-2oz",
          name: "2 oz Salve Multi-Buy",
          category: "salves",
          qualifyingVariant: "2 oz",
          minQuantity: 2,
          unitPrice: 15,
          label: "2+ for $15 each",
          enabled: true
        }
      ],
      content: {
        site: {
          enableLoyaltyPoints: true,
          loyaltyPointsName: "Alt-Points",
          loyaltyPointsPerDollar: 2,
          loyaltyBadgeEmoji: "★"
        }
      }
    });

    const inst = new ProductPreview({
      entry: {
        data: {
          id: "frankincense-salve",
          name: "Frankincense Salve",
          category: "salves",
          price: 20,
          variants: {
            name: "Size",
            options: [
              { label: "2 oz", priceDelta: 0 },
              { label: "1 oz", priceDelta: -6 }
            ]
          }
        }
      }
    });

    const vdom2oz = inst.render();
    const notes2oz = findNodesByClass(vdom2oz, "volume-pricing-note");
    assert.strictEqual(notes2oz.length, 1, "2 oz variant displays .volume-pricing-note");
    assert(extractText(notes2oz[0]).includes("$20 each · 2+ for $15 each (Mix & Match)"));

    const meta2oz = findNodesByClass(vdom2oz, "card-meta");
    assert.strictEqual(meta2oz.length, 1, ".card-meta wraps .alt-points-badge");
    assert.strictEqual(findNodesByClass(meta2oz[0], "alt-points-badge").length, 1);
    assert.strictEqual(
      extractText(findNodesByClass(meta2oz[0], "pts-val")[0]),
      "40",
      "Rate 2 * $20 = 40 Alt-Points"
    );

    // Switch to non-qualifying 1 oz variant
    const radios = findNodesByType(vdom2oz, "input").filter((n) => n.props.type === "radio");
    radios[1].props.onChange();
    const vdom1oz = inst.render();
    assert.strictEqual(
      findNodesByClass(vdom1oz, "volume-pricing-note").length,
      0,
      "Switching to 1 oz hides .volume-pricing-note"
    );
    assert.strictEqual(
      extractText(findNodesByClass(vdom1oz, "pts-val")[0]),
      "28",
      "Rate 2 * $14 = 28 Alt-Points"
    );

    // Disabling loyalty points omits .alt-points-badge and .card-meta
    setCatalogData({ content: { site: { enableLoyaltyPoints: false } } });
    const vdomNoLoyalty = inst.render();
    assert.strictEqual(
      findNodesByClass(vdomNoLoyalty, "alt-points-badge").length,
      0,
      "Disabled loyalty config omits .alt-points-badge"
    );
    assert.strictEqual(findNodesByClass(vdomNoLoyalty, "card-meta").length, 0);

    // Adversarial volumePricing entries (disabled, NaN unitPrice, prototype pollution) are ignored
    setCatalogData({
      volumePricing: [
        null,
        { category: "salves", unitPrice: NaN, minQuantity: 2, enabled: true },
        { category: "salves", unitPrice: 10, minQuantity: 2, enabled: false },
        { category: "__proto__", unitPrice: 5, minQuantity: 2, enabled: true }
      ]
    });
    const vdomAdv = new ProductPreview({
      entry: { data: { id: "sleep-salve", name: "Sleep Salve", category: "salves", price: 20 } }
    }).render();
    assert.strictEqual(findNodesByClass(vdomAdv, "volume-pricing-note").length, 0);

    resetCatalogData();
  }
);

runTest(
  "ProductPreview places .tag-pills after <h3>, .card-rating-row (containing .card-rating), and .card-blurb in dark and light themes",
  () => {
    resetCatalogData();
    const inst = new ProductPreview({
      entry: {
        data: {
          id: "tagged-salve",
          name: "Tagged Salve",
          category: "salves",
          price: 18,
          blurb: "Small-batch botanical salve.",
          rating: { value: 4.9, count: 12 },
          tags: ["vegan", "sensitive-safe"]
        }
      }
    });

    ["dark", "light"].forEach((theme) => {
      inst.setState({ previewTheme: theme });
      const vdom = inst.render();
      const body = findNodesByClass(vdom, "card-body")[0];
      const children = body.children.filter(Boolean);
      const h3Idx = children.findIndex((c) => c.type === "h3");
      const ratingRowIdx = children.findIndex((c) =>
        ((c.props && c.props.className) || "").split(" ").includes("card-rating-row")
      );
      const blurbIdx = children.findIndex((c) =>
        ((c.props && c.props.className) || "").split(" ").includes("card-blurb")
      );
      const tagsIdx = children.findIndex((c) =>
        ((c.props && c.props.className) || "").split(" ").includes("tag-pills")
      );
      assert(h3Idx >= 0, `h3 present in ${theme} theme`);
      assert(ratingRowIdx > h3Idx, `.card-rating-row follows h3 in ${theme} theme`);
      assert.strictEqual(
        findNodesByClass(children[ratingRowIdx], "card-rating").length,
        1,
        `.card-rating-row contains .card-rating in ${theme} theme`
      );
      assert(blurbIdx > ratingRowIdx, `.card-blurb follows .card-rating-row in ${theme} theme`);
      assert(tagsIdx > blurbIdx, `.tag-pills follows .card-blurb in ${theme} theme`);
    });
  }
);

function assertProductPreviewCatalogParity(catalogConfig, contentJson, productsJson, cardUtils) {
  setCatalogData({
    categories: catalogConfig.categories,
    sales: catalogConfig.sales,
    volumePricing: catalogConfig.volumePricing,
    products: productsJson.products,
    content: contentJson
  });

  const loyaltyEnabled = !(
    contentJson &&
    contentJson.site &&
    contentJson.site.enableLoyaltyPoints === false
  );

  productsJson.products.forEach((p) => {
    const vdom = new ProductPreview({ entry: { data: p } }).render();
    const expectPicker = cardUtils.cardHasPicker(p);
    assert.strictEqual(
      findNodesByClass(vdom, "variant-pill-group").length,
      expectPicker ? 1 : 0,
      `${p.id}: picker presence matches cardHasPicker()`
    );

    const defaultOpt = cardUtils.cardDefaultOption(p);
    const unavailable = !!p.comingSoon || cardUtils.isSoldOutProduct(p);
    const expectVolume =
      !unavailable &&
      !!cardUtils.getMatchingVolumeRule(
        p,
        catalogConfig.volumePricing || [],
        defaultOpt ? defaultOpt.label : undefined
      );
    assert.strictEqual(
      findNodesByClass(vdom, "volume-pricing-note").length,
      expectVolume ? 1 : 0,
      `${p.id}: .volume-pricing-note matches getMatchingVolumeRule()`
    );

    assert.strictEqual(
      findNodesByClass(vdom, "alt-points-badge").length,
      loyaltyEnabled ? 1 : 0,
      `${p.id}: .alt-points-badge ${loyaltyEnabled ? "renders when loyalty enabled" : "omitted when loyalty disabled"}`
    );

    const visibleTags = (p.tags || []).filter((t) => t && t !== "bestseller");
    if (visibleTags.length > 0) {
      const bodyChildren = findNodesByClass(vdom, "card-body")[0].children.filter(Boolean);
      const blurbIdx = bodyChildren.findIndex((c) =>
        ((c.props && c.props.className) || "").split(" ").includes("card-blurb")
      );
      const tagsIdx = bodyChildren.findIndex((c) =>
        ((c.props && c.props.className) || "").split(" ").includes("tag-pills")
      );
      assert(tagsIdx > blurbIdx, `${p.id}: .tag-pills appears after .card-blurb`);
    }
  });
}

runTest("ProductPreview parity across fixed catalog fixtures in scripts/fixtures/catalog/", () => {
  resetCatalogData();
  const fixtureConfig = JSON.parse(
    fs.readFileSync(path.join(__dirname, "fixtures/catalog/catalog-config.json"), "utf8")
  );
  const fixtureContent = JSON.parse(
    fs.readFileSync(path.join(__dirname, "fixtures/catalog/content.json"), "utf8")
  );
  const fixtureProducts = JSON.parse(
    fs.readFileSync(path.join(__dirname, "fixtures/catalog/products.json"), "utf8")
  );
  const cardUtils = require("../assets/js/product-card-utils.js");

  assert.strictEqual(fixtureProducts.products.length, 22, "Fixture catalog contains 22 products");
  assertProductPreviewCatalogParity(fixtureConfig, fixtureContent, fixtureProducts, cardUtils);

  // Also verify loyalty disabled omits .alt-points-badge cleanly
  const loyaltyOffContent = {
    ...fixtureContent,
    site: { ...(fixtureContent.site || {}), enableLoyaltyPoints: false }
  };
  assertProductPreviewCatalogParity(fixtureConfig, loyaltyOffContent, fixtureProducts, cardUtils);

  resetCatalogData();
});

runTest("ProductPreview structural parity across live catalog products in assets/data/", () => {
  resetCatalogData();
  const catalogConfig = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/catalog-config.json"), "utf8")
  );
  const contentJson = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/content.json"), "utf8")
  );
  const productsJson = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/products.json"), "utf8")
  );
  const cardUtils = require("../assets/js/product-card-utils.js");

  assert(Array.isArray(productsJson.products), "Live products.json exposes a products array");
  assertProductPreviewCatalogParity(catalogConfig, contentJson, productsJson, cardUtils);

  resetCatalogData();
});

runTest(
  "ProductPreview renders custom ritualTitle, ritualDefaults.title fallback, and Botanical Pairing default",
  () => {
    resetCatalogData();
    setCatalogData({
      products: [{ id: "frankincense-salve", name: "Frankincense Salve" }],
      content: { site: { ritualDefaults: { title: "Southern Ritual" } } }
    });

    // 1. Custom data.ritualTitle wins over site ritualDefaults.title
    const vdomCustom = new ProductPreview({
      entry: {
        data: {
          id: "sleep-salve",
          name: "Sleep Salve",
          pairsWith: ["frankincense-salve"],
          ritualTitle: "  Evening Wind-Down  "
        }
      }
    }).render();
    const customHeadings = findNodesByClass(vdomCustom, "cms-pdp-heading").map(extractText);
    assert(
      customHeadings.includes("Complete the Ritual: Evening Wind-Down"),
      `Expected custom ritual heading, got: ${JSON.stringify(customHeadings)}`
    );

    // 2. Blank or non-string data.ritualTitle falls back to site.ritualDefaults.title
    ["", "   ", null, { toString: () => "evil" }].forEach((badTitle) => {
      const vdomFallback = new ProductPreview({
        entry: {
          data: {
            id: "sleep-salve",
            name: "Sleep Salve",
            pairsWith: ["frankincense-salve"],
            ritualTitle: badTitle
          }
        }
      }).render();
      const headings = findNodesByClass(vdomFallback, "cms-pdp-heading").map(extractText);
      assert(
        headings.includes("Complete the Ritual: Southern Ritual"),
        `Expected site ritualDefaults.title fallback, got: ${JSON.stringify(headings)}`
      );
      assert(!extractText(vdomFallback).includes("[object Object]"));
    });

    // 3. Missing or invalid ritualDefaults.title falls back to "Botanical Pairing"
    setCatalogData({
      content: { site: { ritualDefaults: Object.create({ title: "Inherited Prototype Title" }) } }
    });
    const vdomProto = new ProductPreview({
      entry: {
        data: {
          id: "sleep-salve",
          name: "Sleep Salve",
          pairsWith: ["frankincense-salve"]
        }
      }
    }).render();
    const protoHeadings = findNodesByClass(vdomProto, "cms-pdp-heading").map(extractText);
    assert(
      protoHeadings.includes("Complete the Ritual: Botanical Pairing"),
      `Inherited prototype title must be ignored, got: ${JSON.stringify(protoHeadings)}`
    );

    setCatalogData({
      content: { site: { ritualDefaults: { title: { evil: true } } } }
    });
    const vdomDefault = new ProductPreview({
      entry: {
        data: {
          id: "sleep-salve",
          name: "Sleep Salve",
          pairsWith: ["frankincense-salve"]
        }
      }
    }).render();
    const defaultHeadings = findNodesByClass(vdomDefault, "cms-pdp-heading").map(extractText);
    assert(
      defaultHeadings.includes("Complete the Ritual: Botanical Pairing"),
      `Expected default Botanical Pairing heading, got: ${JSON.stringify(defaultHeadings)}`
    );

    resetCatalogData();
  }
);

runTest(
  "ProductPreview renders PDP scent row with and without scentProfile while excluding concerns",
  () => {
    resetCatalogData();

    // 1. Scent without scentProfile renders .cms-pdp-note-row inside Scent Profile block
    const vdomScentOnly = new ProductPreview({
      entry: {
        data: {
          id: "eucalyptus-salve",
          name: "Eucalyptus Salve",
          scent: "Crisp Eucalyptus & Mint",
          concerns: ["dry-skin", "muscle-tension"]
        }
      }
    }).render();
    const scentRowsOnly = findNodesByClass(vdomScentOnly, "cms-pdp-note-row").map(extractText);
    assert(
      scentRowsOnly.some(
        (row) => row.includes("Scent:") && row.includes("Crisp Eucalyptus & Mint")
      ),
      `Expected Scent row without scentProfile, got: ${JSON.stringify(scentRowsOnly)}`
    );
    const pdpTextOnly = extractText(findNodesByClass(vdomScentOnly, "cms-pdp-details"));
    assert(
      !pdpTextOnly.includes("dry-skin"),
      "concerns must remain excluded from PDP scent details"
    );
    assert(
      !pdpTextOnly.includes("muscle-tension"),
      "concerns must remain excluded from PDP scent details"
    );

    // 2. Scent alongside scentProfile renders Scent row plus note rows
    const vdomBoth = new ProductPreview({
      entry: {
        data: {
          id: "lavender-soak",
          name: "Lavender Soak",
          scent: "Herbal Lavender & Cedar",
          scentProfile: {
            top: "Lavender",
            heart: "Clary Sage",
            base: "Cedarwood",
            intensity: "Moderate",
            intensityScore: 3
          }
        }
      }
    }).render();
    const bothRows = findNodesByClass(vdomBoth, "cms-pdp-note-row").map(extractText);
    assert.strictEqual(bothRows.length, 4, "Scent + Top + Heart + Base rows render");
    assert(bothRows[0].includes("Scent:") && bothRows[0].includes("Herbal Lavender & Cedar"));
    assert(bothRows[1].includes("Top:") && bothRows[1].includes("Lavender"));

    // 3. Adversarial non-string or blank scent renders nothing and does not throw
    const vdomBadScent = new ProductPreview({
      entry: {
        data: {
          id: "unscented-balm",
          name: "Unscented Balm",
          scent: { toString: () => "bad" }
        }
      }
    }).render();
    assert.strictEqual(findNodesByClass(vdomBadScent, "cms-pdp-note-row").length, 0);
    assert(!extractText(vdomBadScent).includes("[object Object]"));
  }
);

runTest(
  "ProductPreview renders enabled Configure Card outline button for yallternative-gift-card and preserves regular button states",
  () => {
    resetCatalogData();

    const findCardActionButtons = (vdom) =>
      findNodesByType(vdom, "button").filter((b) =>
        ((b.props && b.props.className) || "").split(" ").includes("btn")
      );

    const vdomGiftCard = new ProductPreview({
      entry: {
        data: {
          id: "yallternative-gift-card",
          name: "Digital Gift Card",
          category: "gift-cards",
          price: 25
        }
      }
    }).render();
    const gcButtons = findCardActionButtons(vdomGiftCard);
    assert.strictEqual(gcButtons.length, 1, "Gift card renders one action button");
    assert.strictEqual(gcButtons[0].props.type, "button", "Gift card CTA stays non-navigating");
    assert.strictEqual(gcButtons[0].props.className, "btn btn-outline btn-sm");
    assert.strictEqual(gcButtons[0].props.disabled, false, "Gift card CTA is enabled");
    assert.strictEqual(extractText(gcButtons[0]).trim(), "Configure Card");

    // Regular in-stock, comingSoon, sold-out, and non-string id products preserve expected CTA states
    const vdomRegular = new ProductPreview({
      entry: { data: { id: "sleep-salve", name: "Sleep Salve", price: 18, stock: 5 } }
    }).render();
    const regBtn = findCardActionButtons(vdomRegular)[0];
    assert.strictEqual(regBtn.props.className, "btn btn-primary btn-sm");
    assert.strictEqual(regBtn.props.disabled, false);
    assert.strictEqual(extractText(regBtn).trim(), "Add to Cart");

    const vdomComingSoon = new ProductPreview({
      entry: { data: { id: "new-salve", name: "New Salve", price: 18, comingSoon: true } }
    }).render();
    const csBtn = findCardActionButtons(vdomComingSoon)[0];
    assert.strictEqual(csBtn.props.className, "btn btn-outline btn-sm");
    assert.strictEqual(csBtn.props.disabled, true);
    assert.strictEqual(extractText(csBtn).trim(), "Coming Soon");

    const vdomSoldOut = new ProductPreview({
      entry: { data: { id: "empty-salve", name: "Empty Salve", price: 18, stock: 0 } }
    }).render();
    const soBtn = findCardActionButtons(vdomSoldOut)[0];
    assert.strictEqual(soBtn.props.className, "btn btn-outline btn-sm");
    assert.strictEqual(soBtn.props.disabled, true);
    assert.strictEqual(extractText(soBtn).trim(), "Sold Out");

    const vdomBadId = new ProductPreview({
      entry: {
        data: { id: { toString: () => "yallternative-gift-card" }, name: "Bad ID", price: 10 }
      }
    }).render();
    const badIdBtn = findCardActionButtons(vdomBadId)[0];
    assert.strictEqual(extractText(badIdBtn).trim(), "Add to Cart");
  }
);

runTest(
  "ProductPreview uses singular loyalty unit at 1 point and plural at 0 and 2+ points",
  () => {
    resetCatalogData();
    setCatalogData({
      content: {
        site: {
          enableLoyaltyPoints: true,
          loyaltyPointsName: "Alt-Points",
          loyaltyPointsSingular: "Alt-Point",
          loyaltyPointsPerDollar: 1,
          loyaltyBadgeEmoji: "★"
        }
      }
    });

    const badgeTextForPrice = (price) => {
      const vdom = new ProductPreview({
        entry: { data: { id: "loyalty-item", name: "Loyalty Item", price } }
      }).render();
      const badge = findNodesByClass(vdom, "alt-points-badge")[0];
      assert(badge, `Expected .alt-points-badge for price ${price}`);
      return extractText(badge).replace(/\s+/g, " ").trim();
    };

    assert.strictEqual(badgeTextForPrice(0), "★ Earn 0 Alt-Points", "0 points uses plural");
    assert.strictEqual(badgeTextForPrice(1), "★ Earn 1 Alt-Point", "1 point uses singular");
    assert.strictEqual(badgeTextForPrice(2), "★ Earn 2 Alt-Points", "2 points uses plural");
    assert.strictEqual(badgeTextForPrice(15), "★ Earn 15 Alt-Points", "15 points uses plural");

    // Custom singular/plural copy
    setCatalogData({
      content: {
        site: {
          enableLoyaltyPoints: true,
          loyaltyPointsName: "Hex Stars",
          loyaltyPointsSingular: "Hex Star",
          loyaltyPointsPerDollar: 1,
          loyaltyBadgeEmoji: "✦"
        }
      }
    });
    assert.strictEqual(badgeTextForPrice(1), "✦ Earn 1 Hex Star", "1 point uses custom singular");
    assert.strictEqual(badgeTextForPrice(3), "✦ Earn 3 Hex Stars", "3 points uses custom plural");

    resetCatalogData();
  }
);

// --- SECTION 14: SITE SETTINGS STOREFRONT PREVIEW CARDS, SOCIAL LABELS & PARAGRAPH SPLITTING ---
console.log("\n14. Site Settings Storefront Preview Cards, Social Labels & Paragraph Splitting:");

runTest(
  "ContentPreview renders loyalty rewards card with custom branding, earn rate, singular/plural, and inactive toggle",
  () => {
    const defaultVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            enableLoyaltyPoints: true,
            loyaltyBadgeEmoji: "★",
            loyaltyPointsName: "Alt-Points",
            loyaltyPointsSingular: "Alt-Point",
            loyaltyPointsPerDollar: 1
          }
        }
      }
    }).render();

    const loyaltyCards = findNodesByClass(defaultVdom, "cms-storefront-card").filter(
      (n) => n.props["data-preview-card"] === "loyalty"
    );
    assert.strictEqual(loyaltyCards.length, 1, "Should render loyalty preview card");
    assert.strictEqual(loyaltyCards[0].props["data-card-active"], "true");
    const defaultText = extractText(loyaltyCards[0]);
    assert(defaultText.includes("★ Earn 24 Alt-Points"), "Default plural badge sample");
    assert(
      defaultText.includes("1 pt per $1 · Singular: ★ Earn 1 Alt-Point"),
      "Default rate & singular"
    );
    assert(defaultText.includes("Active"), "Active status label");

    // Custom branding & earn rate
    const customVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            enableLoyaltyPoints: true,
            loyaltyBadgeEmoji: "✨",
            loyaltyPointsName: "Porch Points",
            loyaltyPointsSingular: "Porch Point",
            loyaltyPointsPerDollar: 1.5
          }
        }
      }
    }).render();
    const customCard = findNodesByClass(customVdom, "cms-storefront-card").find(
      (n) => n.props["data-preview-card"] === "loyalty"
    );
    const customText = extractText(customCard);
    assert(
      customText.includes("✨ Earn 36 Porch Points"),
      "Custom rate 1.5 * $24 = 36 Porch Points"
    );
    assert(
      customText.includes("1.5 pts per $1 · Singular: ✨ Earn 1 Porch Point"),
      "Custom plural pts and singular label"
    );

    // Disabled state marks card inactive
    const disabledVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            enableLoyaltyPoints: false,
            loyaltyBadgeEmoji: "✨",
            loyaltyPointsName: "Porch Points",
            loyaltyPointsSingular: "Porch Point",
            loyaltyPointsPerDollar: 2
          }
        }
      }
    }).render();
    const disabledCard = findNodesByClass(disabledVdom, "cms-storefront-card").find(
      (n) => n.props["data-preview-card"] === "loyalty"
    );
    assert.strictEqual(disabledCard.props["data-card-active"], "false");
    assert(disabledCard.props.className.includes("is-inactive"), "Disabled card has is-inactive");
    assert(extractText(disabledCard).includes("Inactive"), "Disabled card shows Inactive");

    // Adversarial invalid/non-numeric inputs safely fall back without throwing
    const badVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            loyaltyBadgeEmoji: "   ",
            loyaltyPointsName: { bad: true },
            loyaltyPointsSingular: null,
            loyaltyPointsPerDollar: -999
          }
        }
      }
    }).render();
    const badCard = findNodesByClass(badVdom, "cms-storefront-card").find(
      (n) => n.props["data-preview-card"] === "loyalty"
    );
    const badText = extractText(badCard);
    assert(badText.includes("★ Earn 24 Alt-Points"), "Adversarial loyalty inputs fall back safely");
    assert(badText.includes("1 pt per $1 · Singular: ★ Earn 1 Alt-Point"));
  }
);

runTest(
  "ContentPreview renders shipping cutoff card in Eastern Time with fallback and countdown toggle",
  () => {
    const cases = [
      { dispatch: { cutoffHour: 14, cutoffMinute: 0 }, expected: "2 PM ET" },
      { dispatch: { cutoffHour: 16, cutoffMinute: 30 }, expected: "4:30 PM ET" },
      { dispatch: { cutoffHour: 0, cutoffMinute: 5 }, expected: "12:05 AM ET" },
      { dispatch: { cutoffHour: 12, cutoffMinute: 0 }, expected: "12 PM ET" },
      { dispatch: { cutoffHour: "", cutoffMinute: "" }, expected: "2 PM ET" },
      { dispatch: { cutoffHour: -3, cutoffMinute: 99 }, expected: "2 PM ET" },
      { dispatch: { cutoffHour: 24, cutoffMinute: "abc" }, expected: "2 PM ET" },
      { dispatch: { cutoffHour: NaN, cutoffMinute: Infinity }, expected: "2 PM ET" },
      { dispatch: null, expected: "2 PM ET" }
    ];

    cases.forEach(({ dispatch, expected }) => {
      const vdom = new ContentPreview({
        entry: { data: { site: { dispatch, enableDispatchCountdown: false } } }
      }).render();
      const card = findNodesByClass(vdom, "cms-storefront-card").find(
        (n) => n.props["data-preview-card"] === "dispatch"
      );
      assert(card, "Dispatch card must render");
      const text = extractText(card);
      assert(
        text.includes(`Order by ${expected} to ship today`),
        `Expected '${expected}' for ${JSON.stringify(dispatch)}, got: ${text}`
      );
      assert.strictEqual(card.props["data-card-active"], "false");
      assert(text.includes("Countdown paused"));
    });

    const activeVdom = new ContentPreview({
      entry: {
        data: {
          site: { enableDispatchCountdown: true, dispatch: { cutoffHour: 15, cutoffMinute: 15 } }
        }
      }
    }).render();
    const activeCard = findNodesByClass(activeVdom, "cms-storefront-card").find(
      (n) => n.props["data-preview-card"] === "dispatch"
    );
    assert.strictEqual(activeCard.props["data-card-active"], "true");
    assert(!activeCard.props.className.includes("is-inactive"));
    assert(extractText(activeCard).includes("Order by 3:15 PM ET to ship today"));
    assert(extractText(activeCard).includes("Countdown live"));
  }
);

runTest(
  "ContentPreview renders inert cart promo prompt with trimming, fallback, and paused state",
  () => {
    const customVdom = new ContentPreview({
      entry: { data: { site: { enablePromoCodes: true, promoCodePrompt: "  Have a code?  " } } }
    }).render();
    const customCard = findNodesByClass(customVdom, "cms-storefront-card").find(
      (n) => n.props["data-preview-card"] === "promo"
    );
    assert.strictEqual(customCard.props["data-card-active"], "true");
    assert(extractText(customCard).includes("Have a code?"));
    assert(extractText(customCard).includes("Active in cart"));
    assert.strictEqual(findNodesByType(customCard, "form").length, 0, "Promo preview has no form");
    assert.strictEqual(findNodesByType(customCard, "a").length, 0, "Promo preview has no links");

    const fallbackVdom = new ContentPreview({
      entry: { data: { site: { enablePromoCodes: false, promoCodePrompt: "   " } } }
    }).render();
    const fallbackCard = findNodesByClass(fallbackVdom, "cms-storefront-card").find(
      (n) => n.props["data-preview-card"] === "promo"
    );
    assert.strictEqual(fallbackCard.props["data-card-active"], "false");
    assert(fallbackCard.props.className.includes("is-inactive"));
    assert(extractText(fallbackCard).includes("Add promo code"), "Blank prompt defaults cleanly");
    assert(extractText(fallbackCard).includes("Paused"));
  }
);

runTest(
  "ContentPreview renders post-purchase email delays with clamping, category defaults, and active/paused states",
  () => {
    // Default/active state with blank replenishment -> category defaults
    const blankRepVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            enableUsageGuideEmails: true,
            usageGuideDelayDays: 4,
            enableReplenishmentEmails: true,
            replenishmentDelayDays: ""
          }
        }
      }
    }).render();
    const emailCard = findNodesByClass(blankRepVdom, "cms-storefront-card").find(
      (n) => n.props["data-preview-card"] === "emails"
    );
    const blankText = extractText(emailCard);
    assert(blankText.includes("Usage Guide — 4 days after shipping"));
    assert(
      blankText.includes(
        "Restock Reminder — Category defaults (30d soaks · 40d salves · 45d body & ritual)"
      ),
      "Blank replenishmentDelayDays shows category defaults"
    );

    // Clamping boundaries + singular day + paused switches
    const clampedVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            enableUsageGuideEmails: false,
            usageGuideDelayDays: 999,
            enableReplenishmentEmails: false,
            replenishmentDelayDays: 2
          }
        }
      }
    }).render();
    const clampedCard = findNodesByClass(clampedVdom, "cms-storefront-card").find(
      (n) => n.props["data-preview-card"] === "emails"
    );
    const clampedText = extractText(clampedCard);
    assert(
      clampedText.includes("Usage Guide — 60 days after shipping"),
      "Usage guide clamped at 60"
    );
    assert(
      clampedText.includes("Restock Reminder — 7 days after shipping"),
      "Restock clamped at min 7"
    );
    const rows = findNodesByClass(clampedCard, "cms-email-row");
    assert.strictEqual(rows.length, 2);
    assert.strictEqual(rows[0].props["data-email-active"], "false");
    assert.strictEqual(rows[1].props["data-email-active"], "false");

    // Upper clamp (180), 0-day usage guide, negative/NaN fallbacks
    const edgeVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            usageGuideDelayDays: 0,
            replenishmentDelayDays: 500
          }
        }
      }
    }).render();
    const edgeCard = findNodesByClass(edgeVdom, "cms-storefront-card").find(
      (n) => n.props["data-preview-card"] === "emails"
    );
    const edgeText = extractText(edgeCard);
    assert(
      edgeText.includes("Usage Guide — 0 days after shipping"),
      "0 days is valid for usage guide"
    );
    assert(
      edgeText.includes("Restock Reminder — 180 days after shipping"),
      "Restock clamped at max 180"
    );

    const invalidVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            usageGuideDelayDays: -5,
            replenishmentDelayDays: -10
          }
        }
      }
    }).render();
    const invalidCard = findNodesByClass(invalidVdom, "cms-storefront-card").find(
      (n) => n.props["data-preview-card"] === "emails"
    );
    const invalidText = extractText(invalidCard);
    assert(
      invalidText.includes("Usage Guide — 4 days after shipping"),
      "Negative usage guide falls back to 4"
    );
    assert(
      invalidText.includes("Category defaults"),
      "Negative replenishment falls back to category defaults"
    );
  }
);

runTest(
  "ContentPreview maps site.social keys to formatted platform labels with prototype-safe fallback",
  () => {
    const vdom = new ContentPreview({
      entry: {
        data: {
          site: {
            social: {
              instagram: "https://instagram.com/yall",
              tiktok: "https://tiktok.com/@yall",
              facebook: "https://facebook.com/yall",
              etsy: "https://etsy.com/shop/yall",
              pinterest: "https://pinterest.com/yall",
              youtube: "https://youtube.com/@yall",
              bluesky: "https://bsky.app/profile/yall",
              toString: "https://example.com/safe"
            }
          }
        }
      }
    }).render();

    const socialNode = findNodesByClass(vdom, "cms-muted-note").find(
      (n) => n.props && n.props["data-social-profiles"] === "true"
    );
    assert(socialNode, "Social profiles line must render");
    const text = extractText(socialNode);
    assert.strictEqual(
      text,
      "Social profiles: Instagram, TikTok, Facebook, Etsy shop, Pinterest, YouTube, bluesky, toString"
    );
  }
);

runTest(
  "ContentPreview splits blank-line-separated home.story.body and about.bio into multiple <p> elements",
  () => {
    const vdom = new ContentPreview({
      entry: {
        data: {
          home: {
            story: {
              title: "Small Batch, Big Feels",
              body: "First story paragraph.\n\nSecond story paragraph.\r\n\r\n   \nThird story paragraph."
            }
          },
          about: {
            bioHeading: "Meet Savanna",
            bio: "First bio paragraph.\n\nSecond bio paragraph."
          }
        }
      }
    }).render();

    const storyCopyWrap = findNodesByClass(vdom, "cms-copy-paragraphs").find(
      (n) => n.props["data-copy-field"] === "home.story.body"
    );
    assert(storyCopyWrap, "home.story.body paragraph wrapper must render");
    const storyParas = findNodesByType(storyCopyWrap, "p");
    assert.strictEqual(storyParas.length, 3, "home.story.body splits into 3 <p> elements");
    assert.strictEqual(extractText(storyParas[0]), "First story paragraph.");
    assert.strictEqual(extractText(storyParas[1]), "Second story paragraph.");
    assert.strictEqual(extractText(storyParas[2]), "Third story paragraph.");

    const bioCopyWrap = findNodesByClass(vdom, "cms-copy-paragraphs").find(
      (n) => n.props["data-copy-field"] === "about.bio"
    );
    assert(bioCopyWrap, "about.bio paragraph wrapper must render");
    const bioParas = findNodesByType(bioCopyWrap, "p");
    assert.strictEqual(bioParas.length, 2, "about.bio splits into 2 <p> elements");
    assert.strictEqual(extractText(bioParas[0]), "First bio paragraph.");
    assert.strictEqual(extractText(bioParas[1]), "Second bio paragraph.");
  }
);

runTest(
  "ProductPreview renders Unscented 0/5 meter with 5 unfilled dots and note for intensityScore: 0 or Unscented, and ignores blank/null scores",
  () => {
    const expectedNote =
      "Naturally unscented and free from added essential oils or synthetic fragrances. Perfect for sensitive skin.";

    // 1. intensityScore: 0 (numeric) without intensity string
    const vdomZero = new ProductPreview({
      entry: {
        data: {
          name: "Miracle Balm",
          scentProfile: { intensityScore: 0 }
        }
      }
    }).render();
    const zeroMeters = findNodesByClass(vdomZero, "cms-pdp-intensity");
    assert.strictEqual(zeroMeters.length, 1, "intensityScore: 0 must render intensity meter");
    assert.strictEqual(zeroMeters[0].props.role, "meter");
    assert.strictEqual(zeroMeters[0].props["aria-valuenow"], 0);
    assert.strictEqual(zeroMeters[0].props["aria-valuetext"], "Unscented (0 out of 5)");
    assert(
      extractText(zeroMeters[0]).includes("Intensity: Unscented (0/5)"),
      "intensityScore: 0 must display Intensity: Unscented (0/5)"
    );
    const zeroDots = findNodesByClass(vdomZero, "cms-intensity-dot");
    assert.strictEqual(zeroDots.length, 5, "0/5 meter must render 5 dots");
    assert.strictEqual(
      findNodesByClass(vdomZero, "is-filled").length,
      0,
      "0/5 meter must have 0 filled dots"
    );
    const zeroNotes = findNodesByClass(vdomZero, "cms-pdp-unscented-note");
    assert.strictEqual(zeroNotes.length, 1, "Unscented note must render for intensityScore: 0");
    assert.strictEqual(extractText(zeroNotes[0]), expectedNote);

    // 2. intensity: "Unscented" without intensityScore
    const vdomUnscentedLabel = new ProductPreview({
      entry: {
        data: {
          name: "Naked Whipped Butter",
          scentProfile: { intensity: "Unscented" }
        }
      }
    }).render();
    const labelMeters = findNodesByClass(vdomUnscentedLabel, "cms-pdp-intensity");
    assert.strictEqual(labelMeters.length, 1);
    assert(extractText(labelMeters[0]).includes("Intensity: Unscented (0/5)"));
    assert.strictEqual(findNodesByClass(vdomUnscentedLabel, "cms-intensity-dot").length, 5);
    assert.strictEqual(findNodesByClass(vdomUnscentedLabel, "is-filled").length, 0);
    assert.strictEqual(
      extractText(findNodesByClass(vdomUnscentedLabel, "cms-pdp-unscented-note")[0]),
      expectedNote
    );

    // 3. Empty string, whitespace, null, and false intensityScore must NOT coerce to 0
    for (const emptyScore of ["", "   ", null, undefined, false]) {
      const vdomEmpty = new ProductPreview({
        entry: {
          data: {
            name: "Draft Salve",
            scentProfile: { intensityScore: emptyScore }
          }
        }
      }).render();
      assert.strictEqual(
        findNodesByClass(vdomEmpty, "cms-pdp-intensity").length,
        0,
        `intensityScore: ${JSON.stringify(emptyScore)} must not render 0/5 meter`
      );
      assert.strictEqual(
        findNodesByClass(vdomEmpty, "cms-pdp-unscented-note").length,
        0,
        `intensityScore: ${JSON.stringify(emptyScore)} must not render unscented note`
      );
    }
  }
);

runTest(
  "ProductPreview binds per-photo alt text across gallery dots, falls back to nameText, and deduplicates by resolved URL",
  () => {
    const inst = new ProductPreview({
      entry: {
        data: {
          name: "Bourbon Beard Salve",
          image: "assets/img/beard-main.jpg",
          imageAlt: "2 oz amber tin of Bourbon Beard Salve",
          images: [
            // Duplicate of primary image with leading slash — should be deduplicated
            { photo: "/assets/img/beard-main.jpg", alt: "Duplicate primary" },
            { photo: "assets/img/beard-open.jpg", alt: "Open tin showing golden beeswax texture" },
            { photo: "assets/img/beard-label.jpg", alt: "   " },
            "assets/img/beard-lifestyle.jpg"
          ]
        }
      }
    });

    const vdom0 = inst.render();
    const dots0 = findNodesByClass(vdom0, "card-gallery-dot");
    assert.strictEqual(
      dots0.length,
      4,
      "Duplicate primary URL must be deduplicated, leaving 4 unique slides"
    );
    assert.deepStrictEqual(
      dots0.map((d) => d.props["aria-pressed"]),
      ["true", "false", "false", "false"],
      "Initial aria-pressed state must mark dot 0 active"
    );
    const img0 = findNodesByType(vdom0, "img")[0];
    assert.strictEqual(img0.props.src, "/assets/img/beard-main.jpg");
    assert.strictEqual(img0.props.alt, "2 oz amber tin of Bourbon Beard Salve");

    // Click dot 1 -> custom per-photo alt
    dots0[1].props.onClick();
    const vdom1 = inst.render();
    const dots1 = findNodesByClass(vdom1, "card-gallery-dot");
    assert.deepStrictEqual(
      dots1.map((d) => d.props["aria-pressed"]),
      ["false", "true", "false", "false"],
      "Clicking dot 1 must update aria-pressed"
    );
    const img1 = findNodesByType(vdom1, "img")[0];
    assert.strictEqual(img1.props.src, "/assets/img/beard-open.jpg");
    assert.strictEqual(img1.props.alt, "Open tin showing golden beeswax texture");

    // Click dot 2 -> blank alt falls back to nameText (not data.imageAlt)
    dots1[2].props.onClick();
    const vdom2 = inst.render();
    const dots2 = findNodesByClass(vdom2, "card-gallery-dot");
    assert.deepStrictEqual(
      dots2.map((d) => d.props["aria-pressed"]),
      ["false", "false", "true", "false"],
      "Clicking dot 2 must update aria-pressed"
    );
    const img2 = findNodesByType(vdom2, "img")[0];
    assert.strictEqual(img2.props.src, "/assets/img/beard-label.jpg");
    assert.strictEqual(img2.props.alt, "Bourbon Beard Salve");

    // Click dot 3 -> string path entry falls back to nameText
    dots2[3].props.onClick();
    const vdom3 = inst.render();
    const dots3 = findNodesByClass(vdom3, "card-gallery-dot");
    assert.deepStrictEqual(
      dots3.map((d) => d.props["aria-pressed"]),
      ["false", "false", "false", "true"],
      "Clicking dot 3 must update aria-pressed"
    );
    const img3 = findNodesByType(vdom3, "img")[0];
    assert.strictEqual(img3.props.src, "/assets/img/beard-lifestyle.jpg");
    assert.strictEqual(img3.props.alt, "Bourbon Beard Salve");
  }
);

runTest(
  "ProductPreview wraps multi-photo img and dots in .card-gallery, omits wrapper for single-photo, and keeps .card-flag inside .card-media",
  () => {
    const multiInst = new ProductPreview({
      entry: {
        data: {
          id: "backroad-soak",
          name: "Backroad Recovery Epsom Salt Soak",
          image: "assets/img/backroad-soak.jpg",
          images: [{ photo: "assets/img/backroad-soak-alt1.jpg" }],
          tags: ["bestseller"]
        }
      }
    });
    const multiVdom = multiInst.render();
    const multiCard = findNodesByClass(multiVdom, "card")[0];
    const multiMedia = findNodesByClass(multiVdom, "card-media")[0];
    assert(multiCard && multiMedia, "Multi-photo preview must render .card and .card-media");
    assert.strictEqual(
      multiCard.props["data-id"],
      undefined,
      "Preview card must not expose data-id"
    );

    const directGallery = multiMedia.children.find(
      (c) => c.props && c.props.className === "card-gallery"
    );
    assert(directGallery, "Multi-photo .card-media must contain direct child .card-gallery");
    assert.strictEqual(
      directGallery.props["data-product-id"],
      undefined,
      ".card-gallery must not expose data-product-id"
    );
    assert.strictEqual(
      directGallery.props["data-id"],
      undefined,
      ".card-gallery must not expose data-id"
    );
    assert(
      directGallery.children.some((c) => c.type === "img"),
      ".card-gallery must directly contain <img>"
    );
    assert(
      directGallery.children.some((c) => c.props && c.props.className === "card-gallery-dots"),
      ".card-gallery must directly contain .card-gallery-dots"
    );
    assert(
      multiMedia.children.some(
        (c) => c.props && c.props.className && c.props.className.split(" ").includes("card-flag")
      ),
      ".card-flag must remain a direct child of .card-media"
    );
    assert.strictEqual(
      findNodesByClass(directGallery, "card-flag").length,
      0,
      ".card-flag must not be nested inside .card-gallery"
    );

    // Single-photo product omits .card-gallery and keeps <img> and .card-flag directly in .card-media
    const singleInst = new ProductPreview({
      entry: {
        data: {
          id: "single-salve",
          name: "Single Photo Salve",
          image: "assets/img/single-salve.jpg",
          tags: ["bestseller"]
        }
      }
    });
    const singleVdom = singleInst.render();
    const singleMedia = findNodesByClass(singleVdom, "card-media")[0];
    assert(singleMedia, "Single-photo preview must render .card-media");
    assert.strictEqual(
      findNodesByClass(singleVdom, "card-gallery").length,
      0,
      "Single-photo preview must omit .card-gallery"
    );
    assert.strictEqual(
      findNodesByClass(singleVdom, "card-gallery-dots").length,
      0,
      "Single-photo preview must omit .card-gallery-dots"
    );
    assert(
      singleMedia.children.some((c) => c.type === "img"),
      "Single-photo .card-media must directly contain <img>"
    );
    assert(
      singleMedia.children.some(
        (c) => c.props && c.props.className && c.props.className.split(" ").includes("card-flag")
      ),
      "Single-photo .card-flag must remain a direct child of .card-media"
    );
  }
);

runTest(
  "JournalPreview uses imageAlt (blank stays decorative), formats dates as 'Published on Month D, YYYY', and matches featured product CTAs",
  () => {
    // 1. Decorative hero alt when imageAlt is omitted or whitespace + formatted ISO date
    const vdomBlankAlt = new JournalPreview({
      entry: {
        data: {
          title: "Winter Pouring Notes",
          date: "2026-07-15",
          image: "assets/img/journal-hero.jpg",
          imageAlt: "   ",
          content: "Warm beeswax and botanicals."
        }
      }
    }).render();
    const blankHero = findNodesByClass(vdomBlankAlt, "cms-journal-hero")[0];
    assert.strictEqual(
      blankHero.props.alt,
      "",
      "Blank or whitespace journal imageAlt must stay decorative empty string"
    );
    const metaText = extractText(findNodesByClass(vdomBlankAlt, "cms-journal-meta")[0]);
    assert(
      metaText.includes("Published on July 15, 2026"),
      `Expected formatted journal date, got: ${metaText}`
    );

    // 2. Custom hero alt + unparseable date fallback
    const vdomCustomAlt = new JournalPreview({
      entry: {
        data: {
          title: "Autumn Apothecary",
          date: "Fall 2026",
          image: "assets/img/journal-hero.jpg",
          imageAlt: "Dried calendula petals on a wooden apothecary table",
          content: "Harvest notes."
        }
      }
    }).render();
    const customHero = findNodesByClass(vdomCustomAlt, "cms-journal-hero")[0];
    assert.strictEqual(
      customHero.props.alt,
      "Dried calendula petals on a wooden apothecary table",
      "Custom journal imageAlt must bind to hero img alt"
    );
    const rawMetaText = extractText(findNodesByClass(vdomCustomAlt, "cms-journal-meta")[0]);
    assert(
      rawMetaText.includes("Published on Fall 2026"),
      `Invalid ISO date must fall back to raw string, got: ${rawMetaText}`
    );

    // 3. Featured product CTA parity across all 4 storefront states
    setCatalogData({
      products: [
        {
          id: "yallternative-gift-card",
          name: "Digital Gift Card",
          category: "gift-cards",
          price: 25
        },
        {
          id: "soon-salve",
          name: "Solstice Salve",
          category: "salves",
          price: 20,
          comingSoon: true
        },
        {
          id: "sold-out-soak",
          name: "Midnight Soak",
          category: "soaks",
          price: 16,
          stock: 0
        },
        {
          id: "all-variants-out",
          name: "Apparel Tee",
          category: "apparel",
          price: 28,
          variants: {
            name: "Size",
            options: [
              { label: "S", soldOut: true },
              { label: "M", stock: 0 }
            ]
          }
        },
        {
          id: "in-stock-balm",
          name: "Miracle Balm",
          category: "salves",
          price: 14,
          inStock: true,
          stock: 8
        }
      ]
    });

    const cases = [
      { id: "yallternative-gift-card", label: "Configure Card", cls: "btn-primary" },
      { id: "soon-salve", label: "Coming Soon", cls: "btn-outline" },
      { id: "sold-out-soak", label: "Sold Out", cls: "btn-outline" },
      { id: "all-variants-out", label: "Sold Out", cls: "btn-outline" },
      { id: "in-stock-balm", label: "+ Add to Cart", cls: "btn-primary" }
    ];

    for (const c of cases) {
      const vdom = new JournalPreview({
        entry: {
          data: {
            title: "CTA Parity Post",
            featuredProductId: c.id,
            content: "Body copy."
          }
        }
      }).render();
      const ctaNodes = findNodesByClass(vdom, "cms-preview-inert-btn");
      assert.strictEqual(ctaNodes.length, 1, `Expected 1 featured CTA for ${c.id}`);
      assert.strictEqual(
        extractText(ctaNodes[0]),
        c.label,
        `Featured CTA label mismatch for ${c.id}`
      );
      assert(
        ctaNodes[0].props.className.split(" ").includes(c.cls),
        `Featured CTA class mismatch for ${c.id}: ${ctaNodes[0].props.className}`
      );
    }

    resetCatalogData();
  }
);

console.log("\n15. Shop Free Gift Relation Schema & Interactive Preview Selector:");

runTest(
  "admin/config.yml declares shop.freeGift.options relation without condition rules and preserves auth_methods",
  () => {
    const configPath = path.join(__dirname, "..", "admin", "config.yml");
    const cfg = yaml.load(fs.readFileSync(configPath, "utf8"));
    assert(
      cfg && cfg.backend && Array.isArray(cfg.backend.auth_methods),
      "backend.auth_methods must be defined"
    );
    assert.deepStrictEqual(
      cfg.backend.auth_methods,
      ["oauth", "token"],
      "backend.auth_methods must preserve [oauth, token]"
    );
    const storeConfig = (cfg.singletons || []).find((s) => s.name === "storeConfig");
    assert(storeConfig, "storeConfig singleton must exist in admin/config.yml");
    const shopField = (storeConfig.fields || []).find((f) => f.name === "shop");
    assert(shopField, "shop field must exist in storeConfig");
    const freeGiftField = (shopField.fields || []).find((f) => f.name === "freeGift");
    assert(freeGiftField, "shop.freeGift field must exist");
    const fgFields = freeGiftField.fields || [];
    const byName = Object.fromEntries(fgFields.map((f) => [f.name, f]));

    for (const childName of ["threshold", "name", "options"]) {
      assert(byName[childName], `shop.freeGift.${childName} must exist`);
      assert.strictEqual(
        byName[childName].condition,
        undefined,
        `shop.freeGift.${childName} must not declare a Sveltia condition rule`
      );
    }

    const opts = byName.options;
    assert.strictEqual(opts.label, "Free gift options");
    assert.strictEqual(opts.widget, "relation");
    assert.strictEqual(opts.multiple, true);
    assert.strictEqual(opts.required, false);
    assert.strictEqual(opts.collection, "products");
    assert.strictEqual(opts.value_field, "id");
    assert.deepStrictEqual(opts.display_fields, ["name"]);
    assert.deepStrictEqual(opts.search_fields, ["name"]);
  }
);

runTest(
  "StoreConfigPreview renders interactive Free Gift Selector, switches formulas without mutating entry, and supports dark/light themes",
  () => {
    resetCatalogData();
    setCatalogData({
      products: [
        {
          id: "frankincense-salve",
          name: "Y'all Heal Now Miracle Frankincense Salve",
          inStock: true,
          stock: 173,
          allergens: ["tree-nuts", "beeswax", "essential-oils"],
          ingredients: ["Beeswax", "Shea Butter", "Almond Oil", "Frankincense"],
          ingredientsNote: "Now made with almond oil (a tree nut)."
        },
        {
          id: "sleep-salve",
          name: "Hush Y'all Magnesium Arnica Sleep Salve",
          inStock: true,
          stock: 15,
          allergens: ["beeswax", "essential-oils"],
          ingredients: ["Shea Butter", "Arnica", "Magnesium", "Lavender"]
        },
        {
          id: "beard-salve",
          name: "Bourbon Beard Salve",
          inStock: true,
          stock: 188,
          allergens: ["tree-nuts", "beeswax"],
          ingredients: ["Shea Butter", "Sweet Almond Oil", "Beeswax"]
        }
      ]
    });

    const entryData = {
      shop: {
        name: "Y'allternative Living",
        freeShippingThreshold: 40,
        freeGift: {
          threshold: 60,
          name: "Free Handcrafted Pocket Salve",
          options: ["frankincense-salve", "sleep-salve", "beard-salve"]
        }
      }
    };
    const snapshotBefore = JSON.stringify(entryData);

    const inst = new StoreConfigPreview({ entry: { data: entryData } });
    const vdom1 = inst.render();
    assert.strictEqual(vdom1.props["data-preview-theme"], "dark");

    const card1 = findNodesByClass(vdom1, "cms-free-gift-card")[0];
    assert(card1, "Active free gift must render Cart Drawer Free Gift Preview card");
    const chips1 = findNodesByClass(card1, "cms-free-gift-chip");
    assert.strictEqual(chips1.length, 3, "Should render 3 interactive formula chips");
    assert.strictEqual(chips1[0].props["aria-pressed"], "true", "First chip active by default");
    assert.strictEqual(chips1[1].props["aria-pressed"], "false");
    assert(
      extractText(chips1[0]).includes("Y'all Heal Now Miracle Frankincense Salve") &&
        !extractText(chips1[0]).includes("frankincense-salve"),
      "Chip displays product name rather than internal ID"
    );
    const allergens1 = findNodesByClass(card1, "cms-free-gift-allergen").map(extractText);
    assert.deepStrictEqual(allergens1, [
      "Contains Tree Nuts (Almond Oil)",
      "Contains Beeswax",
      "Contains Essential Oils"
    ]);
    assert(
      extractText(card1).includes("Beeswax, Shea Butter, Almond Oil, Frankincense"),
      "Displays ingredients for active formula"
    );
    assert(
      extractText(card1).includes("Now made with almond oil (a tree nut)."),
      "Displays ingredientsNote when present"
    );
    assert(
      extractText(card1).includes("3 of 3 configured formulas in stock for shoppers"),
      "Displays stock count summary"
    );
    assert.strictEqual(
      findNodesByClass(card1, "cms-free-gift-alert").length,
      0,
      "No warning banner when all options are in stock"
    );

    // Click second chip (sleep-salve)
    chips1[1].props.onClick();
    const vdom2 = inst.render();
    const card2 = findNodesByClass(vdom2, "cms-free-gift-card")[0];
    const chips2 = findNodesByClass(card2, "cms-free-gift-chip");
    assert.strictEqual(chips2[0].props["aria-pressed"], "false");
    assert.strictEqual(chips2[1].props["aria-pressed"], "true", "Second chip becomes active");
    const allergens2 = findNodesByClass(card2, "cms-free-gift-allergen").map(extractText);
    assert.deepStrictEqual(allergens2, ["Contains Beeswax", "Contains Essential Oils"]);
    assert(
      extractText(card2).includes("Shea Butter, Arnica, Magnesium, Lavender"),
      "Ingredients update when switching formulas"
    );

    // Collapse Ingredients disclosure
    const ingToggle = findNodesByClass(card2, "cms-free-gift-ingredients-toggle")[0];
    assert.strictEqual(ingToggle.props["aria-expanded"], "true");
    ingToggle.props.onClick();
    const vdom3 = inst.render();
    const card3 = findNodesByClass(vdom3, "cms-free-gift-card")[0];
    const ingToggle3 = findNodesByClass(card3, "cms-free-gift-ingredients-toggle")[0];
    assert.strictEqual(ingToggle3.props["aria-expanded"], "false");
    assert.strictEqual(
      findNodesByClass(card3, "cms-free-gift-ingredients-copy").length,
      0,
      "Collapsed disclosure hides ingredient copy"
    );

    // Light theme preserves selector
    inst.setState({ previewTheme: "light" });
    const lightVdom = inst.render();
    assert.strictEqual(lightVdom.props["data-preview-theme"], "light");
    assert.strictEqual(findNodesByClass(lightVdom, "cms-free-gift-card").length, 1);

    // Entry data was never mutated by interactive preview state
    assert.strictEqual(
      JSON.stringify(entryData),
      snapshotBefore,
      "Interactive formula selection must not mutate CMS entry data"
    );
    resetCatalogData();
  }
);

runTest(
  "StoreConfigPreview flags out-of-stock, zero-stock, coming-soon, and missing free gift options and hides selector when threshold is 0",
  () => {
    resetCatalogData();
    setCatalogData({
      products: [
        { id: "ok-salve", name: "Good Salve", inStock: true, stock: 10 },
        { id: "oos-flag", name: "Sold Out Flag Salve", inStock: false, stock: 5 },
        { id: "zero-stock", name: "Zero Count Salve", inStock: true, stock: 0 },
        { id: "soon-salve", name: "Upcoming Salve", inStock: true, stock: 12, comingSoon: true }
      ]
    });

    const warnVdom = new StoreConfigPreview({
      entry: {
        data: {
          shop: {
            freeGift: {
              threshold: 60,
              name: "Free Handcrafted Pocket Salve",
              options: ["ok-salve", "oos-flag", "zero-stock", "soon-salve", "deleted-id"]
            }
          }
        }
      }
    }).render();

    const giftPill = findNodesByClass(warnVdom, "cms-stat-pill").find((p) =>
      extractText(p).includes("Free Gift")
    );
    assert(
      giftPill && String(giftPill.props.className || "").includes("is-warning"),
      "Free Gift stat pill carries is-warning class when options are unavailable"
    );

    const card = findNodesByClass(warnVdom, "cms-free-gift-card")[0];
    const badges = findNodesByClass(card, "cms-free-gift-chip-badge").map(extractText);
    assert.deepStrictEqual(badges, ["Out of stock", "Out of stock", "Coming soon", "Missing"]);

    const alertBox = findNodesByClass(card, "cms-free-gift-alert")[0];
    assert(alertBox && alertBox.props.role === "alert", "Inline role=alert warning must render");
    const alertText = extractText(alertBox);
    assert(alertText.includes("4 free gift options are hidden from shoppers"));
    assert(alertText.includes("Sold Out Flag Salve"));
    assert(alertText.includes("Zero Count Salve"));
    assert(alertText.includes("Upcoming Salve"));
    assert(alertText.includes("deleted-id"));
    assert(
      extractText(card).includes("1 of 5 configured formulas in stock for shoppers"),
      "Status line reflects 1 of 5 in stock"
    );

    // Threshold 0 hides selector while preserving options on the entry
    const pausedOptions = ["ok-salve", "oos-flag"];
    const offEntry = {
      shop: {
        freeGift: {
          threshold: 0,
          name: "Free Handcrafted Pocket Salve",
          options: pausedOptions
        }
      }
    };
    const offVdom = new StoreConfigPreview({ entry: { data: offEntry } }).render();
    assert.strictEqual(
      findNodesByClass(offVdom, "cms-free-gift-card").length,
      0,
      "Threshold 0 hides Free Gift Selector card"
    );
    const offPill = findNodesByClass(offVdom, "cms-stat-pill").find((p) =>
      extractText(p).includes("Free Gift")
    );
    assert.strictEqual(extractText(offPill), "Free Gift: Off");
    assert.deepStrictEqual(
      offEntry.shop.freeGift.options,
      ["ok-salve", "oos-flag"],
      "Options array remains intact when threshold is 0"
    );

    // Adversarial prototype-pollution options & allergens do not leak functions
    const fuzzVdom = new StoreConfigPreview({
      entry: {
        data: {
          shop: {
            freeGift: {
              threshold: 60,
              name: "Free Gift",
              options: ["__proto__", "toString", "constructor", null, 42, "ok-salve"]
            }
          }
        }
      }
    }).render();
    const fuzzText = extractText(fuzzVdom);
    assert(!fuzzText.includes("[Function"), "Prototype keys must never leak function bodies");
    assert(fuzzText.includes("Good Salve"), "Valid product still renders alongside hostile keys");

    resetCatalogData();
  }
);

console.log("\n16. Contact Sections, Search Chip Icons & Social Feed Alt Parity:");

runTest(
  "ContentPreview renders all six Contact section fields without shadowing directTitle",
  () => {
    const vdom = new ContentPreview({
      entry: {
        data: {
          contact: {
            heroTitle: "Let's Talk, Y'all",
            heroIntro: "Reach out anytime.",
            email: "hello@yallternativeliving.com",
            sections: {
              formTitle: "Send a Message",
              formDesc: "We usually reply within two business days.",
              directTitle: "Direct & Socials",
              findTitle: "Find Us In Person",
              findText1: "Based in Landrum, SC, popping up at local markets.",
              findText2: "Follow @yallternativeliving on socials to see where we're heading next.",
              closingTitle: "Can't Wait To Hear From You",
              closingText:
                "While you wait on us to write back, go on and treat yourself to small-batch salves."
            }
          }
        }
      }
    }).render();

    const contactSection = findNodesByClass(vdom, "cms-section-card").find(
      (n) => n.props && n.props["data-content-section"] === "contact"
    );
    assert(contactSection, "Contact section card must render");

    const miniCards = findNodesByClass(contactSection, "cms-mini-card");
    assert.strictEqual(
      miniCards.length,
      4,
      "Contact section must render 4 distinct cards (form, direct, find, closing)"
    );

    const byType = {};
    miniCards.forEach((card) => {
      byType[card.props["data-contact-card"]] = extractText(card);
    });

    assert(byType.form.includes("Send a Message"), "Form card renders formTitle");
    assert(
      byType.form.includes("We usually reply within two business days."),
      "Form card renders formDesc"
    );
    assert(
      !byType.form.includes("hello@yallternativeliving.com"),
      "Email moves to Direct & Socials card rather than Form card"
    );

    assert(
      byType.direct.includes("Direct & Socials"),
      "Direct card renders directTitle without being shadowed by findTitle"
    );
    assert(
      byType.direct.includes("Email: hello@yallternativeliving.com"),
      "Direct card renders contact.email"
    );

    assert(byType.find.includes("Find Us In Person"), "Find card renders findTitle");
    assert(
      byType.find.includes("Based in Landrum, SC, popping up at local markets."),
      "Find card renders findText1"
    );
    assert(
      byType.find.includes(
        "Follow @yallternativeliving on socials to see where we're heading next."
      ),
      "Find card renders findText2"
    );

    assert(
      byType.closing.includes("Can't Wait To Hear From You"),
      "Closing card renders closingTitle"
    );
    assert(
      byType.closing.includes(
        "While you wait on us to write back, go on and treat yourself to small-batch salves."
      ),
      "Closing card renders closingText"
    );

    // Closing card also renders when only closingText is populated (closingTitle blank)
    const closingOnlyTextVdom = new ContentPreview({
      entry: {
        data: {
          contact: {
            sections: {
              closingTitle: "",
              closingText: "Only closing paragraph text"
            }
          }
        }
      }
    }).render();
    const closingOnlyCards = findNodesByClass(closingOnlyTextVdom, "cms-mini-card").filter(
      (c) => c.props && c.props["data-contact-card"] === "closing"
    );
    assert.strictEqual(closingOnlyCards.length, 1, "Closing card renders with closingText alone");
    assert(extractText(closingOnlyCards[0]).includes("Only closing paragraph text"));
  }
);

runTest(
  "ContentPreview renders all 8 search chip inline SVG icons with sparkle fallback and build-site-data parity",
  () => {
    const buildSiteData = require("./build-site-data.js");
    const storefrontIconKeys = Object.keys(buildSiteData.SEARCH_CHIP_ICONS).sort();
    const previewIconKeys = Object.keys(SEARCH_CHIP_ICON_SPECS).sort();

    assert.strictEqual(storefrontIconKeys.length, 8, "Expected 8 storefront search chip icons");
    assert.deepStrictEqual(
      previewIconKeys,
      storefrontIconKeys,
      "Preview SEARCH_CHIP_ICON_SPECS keys must match build-site-data.js SEARCH_CHIP_ICONS"
    );

    const chips = storefrontIconKeys
      .map((icon) => ({
        label: "Chip " + icon,
        query: icon,
        icon
      }))
      .concat([
        { label: "Missing Icon", query: "missing" },
        { label: "Blank Icon", query: "blank", icon: "   " },
        { label: "Unknown Icon", query: "unknown", icon: "rocket" },
        { label: "Proto Icon", query: "proto", icon: "toString" },
        { label: "Dunder Proto", query: "dunder", icon: "__proto__" }
      ]);

    const vdom = new ContentPreview({
      entry: {
        data: {
          search: {
            chipsTitle: "Popular Searches",
            popularChips: chips
          }
        }
      }
    }).render();

    const searchSection = findNodesByClass(vdom, "cms-section-card").find(
      (n) => n.props && n.props["data-content-section"] === "search"
    );
    assert(searchSection, "Search section card must render");

    const renderedChips = findNodesByClass(searchSection, "cms-search-chip");
    assert.strictEqual(renderedChips.length, chips.length, "All configured chips must render");

    renderedChips.forEach((chipNode, idx) => {
      const svgs = findNodesByType(chipNode, "svg");
      assert.strictEqual(svgs.length, 1, `Chip ${idx} must contain exactly one inline <svg>`);
      assert.strictEqual(
        svgs[0].props["aria-hidden"],
        "true",
        `Chip ${idx} <svg> must set aria-hidden="true"`
      );
      assert(
        Array.isArray(svgs[0].children) && svgs[0].children.length > 0,
        `Chip ${idx} <svg> must render vDOM shape children`
      );
      const expectedIcon = idx < storefrontIconKeys.length ? storefrontIconKeys[idx] : "sparkle";
      assert.strictEqual(
        svgs[0].props["data-search-icon"],
        expectedIcon,
        `Chip ${idx} should resolve to icon '${expectedIcon}'`
      );
    });
  }
);

runTest(
  "SocialFeedPreview resolves img alt with storefront priority chain and surfaces custom imageAlt note",
  () => {
    const longCaption =
      "A very long Instagram caption about whipping up small-batch lavender shea body butter in Landrum SC for the weekend market.";
    const vdom = new SocialFeedPreview({
      entry: {
        data: {
          posts: [
            {
              image: "assets/img/shea-butter.jpg",
              imageAlt: "Glass jar of whipped lavender shea body butter on rustic wood table",
              altText: "Ignored fallback altText",
              caption: "Ignored caption for alt",
              handle: "@yallternativeliving",
              productName: "Lavender Shea Body Butter"
            },
            {
              image: "assets/img/backroad-soak.jpg",
              imageAlt: "   ",
              altText: "Synced Instagram alt text",
              caption: "Caption should not override altText",
              handle: "@yallternativeliving"
            },
            {
              image: "assets/img/sleep-salve.jpg",
              imageAlt: "",
              altText: "",
              caption: longCaption,
              handle: "@yallternativeliving"
            },
            {
              image: "assets/img/sleep-salve.jpg",
              imageAlt: { malicious: true },
              altText: null,
              caption: "",
              handle: "@yallternativeliving",
              productName: "Sleep Salve"
            }
          ]
        }
      }
    }).render();

    const cards = findNodesByClass(vdom, "cms-social-card");
    assert.strictEqual(cards.length, 4, "All 4 social feed cards must render");

    // Card 0: post.imageAlt wins and renders muted Alt note
    const img0 = findNodesByType(cards[0], "img")[0];
    assert.strictEqual(
      img0.props.alt,
      "Glass jar of whipped lavender shea body butter on rustic wood table"
    );
    const altNotes0 = findNodesByClass(cards[0], "cms-social-alt-note");
    assert.strictEqual(altNotes0.length, 1, "Custom imageAlt renders muted alt note");
    assert.strictEqual(
      extractText(altNotes0[0]),
      "Alt: Glass jar of whipped lavender shea body butter on rustic wood table"
    );

    // Card 1: whitespace imageAlt falls back to post.altText and omits muted alt note
    const img1 = findNodesByType(cards[1], "img")[0];
    assert.strictEqual(img1.props.alt, "Synced Instagram alt text");
    assert.strictEqual(
      findNodesByClass(cards[1], "cms-social-alt-note").length,
      0,
      "Blank imageAlt must not render muted alt note"
    );

    // Card 2: falls back to 80-char caption snippet and omits muted alt note
    const img2 = findNodesByType(cards[2], "img")[0];
    assert.strictEqual(img2.props.alt, "Instagram post: " + longCaption.slice(0, 80));
    assert.strictEqual(findNodesByClass(cards[2], "cms-social-alt-note").length, 0);

    // Card 3: falls back to default customer post label (not prodName || handle) and omits alt note
    const img3 = findNodesByType(cards[3], "img")[0];
    assert.strictEqual(img3.props.alt, "Y'allternative Living customer post");
    assert.strictEqual(findNodesByClass(cards[3], "cms-social-alt-note").length, 0);
  }
);

// --- SECTION 17: STAR ATTRIBUTE & JOURNAL H3 TYPOGRAPHY PARITY ---
console.log("\n17. Star Attribute & Journal H3 Typography Parity:");

runTest(
  "ProductPreview emits half-up data-stars (0..5) and 5-char forced-colors fallback on .card-rating > span:first-child",
  () => {
    const cases = [
      { value: 0, expectedStars: "0", expectedGlyphs: "☆☆☆☆☆" },
      { value: 2.4, expectedStars: "2", expectedGlyphs: "★★☆☆☆" },
      { value: 2.5, expectedStars: "3", expectedGlyphs: "★★★☆☆" },
      { value: 3.0, expectedStars: "3", expectedGlyphs: "★★★☆☆" },
      { value: 4.2, expectedStars: "4", expectedGlyphs: "★★★★☆" },
      { value: 5.0, expectedStars: "5", expectedGlyphs: "★★★★★" },
      { value: -2, expectedStars: "0", expectedGlyphs: "☆☆☆☆☆" },
      { value: 9.9, expectedStars: "5", expectedGlyphs: "★★★★★" },
      { value: NaN, expectedStars: "5", expectedGlyphs: "★★★★★" }
    ];

    for (const tc of cases) {
      const vdom = new ProductPreview({
        entry: { data: { name: "Test Balm", rating: { value: tc.value, count: 7 } } }
      }).render();
      const ratingBlocks = findNodesByClass(vdom, "card-rating");
      assert.strictEqual(ratingBlocks.length, 1, `Expected 1 .card-rating for value=${tc.value}`);
      const starSpan = ratingBlocks[0].children[0];
      assert.strictEqual(starSpan.type, "span", "First child of .card-rating must be a <span>");
      assert.strictEqual(
        starSpan.props["data-stars"],
        tc.expectedStars,
        `ProductPreview rating ${tc.value} must emit data-stars="${tc.expectedStars}"`
      );
      assert.strictEqual(
        starSpan.props["aria-hidden"],
        "true",
        "Star span must remain aria-hidden='true'"
      );
      const glyphText = extractText(starSpan);
      assert.strictEqual(
        glyphText,
        tc.expectedGlyphs,
        `ProductPreview rating ${tc.value} must keep 5-char fallback "${tc.expectedGlyphs}"`
      );
      assert.strictEqual(glyphText.length, 5, "Forced-colors star fallback must be 5 characters");
    }
  }
);

runTest(
  "StoreConfigPreview renders .stars with half-up data-stars and 5-char fallback inside shop rating pill",
  () => {
    const cases = [
      { rating: 0, count: 3, expectedStars: "0", expectedGlyphs: "☆☆☆☆☆" },
      { rating: 2.4, count: 10, expectedStars: "2", expectedGlyphs: "★★☆☆☆" },
      { rating: 2.5, count: 10, expectedStars: "3", expectedGlyphs: "★★★☆☆" },
      { rating: 4.9, count: 42, expectedStars: "5", expectedGlyphs: "★★★★★" }
    ];

    for (const tc of cases) {
      const vdom = new StoreConfigPreview({
        entry: { data: { shop: { rating: tc.rating, reviewCount: tc.count } } }
      }).render();
      const pills = findNodesByClass(vdom, "cms-stat-pill");
      assert(pills.length >= 1, "StoreConfigPreview must render stat pills");
      const ratingPill = pills[0];
      const starNodes = findNodesByClass(ratingPill, "stars");
      assert.strictEqual(
        starNodes.length,
        1,
        `StoreConfigPreview rating pill must contain a .stars node for rating=${tc.rating}`
      );
      assert.strictEqual(starNodes[0].props["data-stars"], tc.expectedStars);
      assert.strictEqual(starNodes[0].props["aria-hidden"], "true");
      assert.strictEqual(extractText(starNodes[0]), tc.expectedGlyphs);
      assert(
        extractText(ratingPill).includes(`${tc.rating.toFixed(1)} (${tc.count} reviews)`),
        "Rating pill must retain numeric rating and review count text"
      );
    }
  }
);

runTest(
  "ReviewsPreview renders .stars with accurate data-stars on summary pill and every review card with zero .cms-review-stars",
  () => {
    // Average of [0, 2.4, 2.5, 4.2, 5.0] = 14.1 / 5 = 2.82 -> rounds half-up to "3"
    const reviews = [
      { name: "Zero Star", rating: 0, text: "Not for me" },
      { name: "Two Four", rating: 2.4, text: "Okay" },
      { name: "Two Five", rating: 2.5, text: "Half up to 3" },
      { name: "Four Two", rating: 4.2, text: "Great" },
      { name: "Five Zero", rating: 5.0, text: "Amazing" }
    ];
    const expectedCardStars = [
      { stars: "0", glyphs: "☆☆☆☆☆" },
      { stars: "2", glyphs: "★★☆☆☆" },
      { stars: "3", glyphs: "★★★☆☆" },
      { stars: "4", glyphs: "★★★★☆" },
      { stars: "5", glyphs: "★★★★★" }
    ];

    const vdom = new ReviewsPreview({ entry: { data: { reviews } } }).render();

    assert.strictEqual(
      findNodesByClass(vdom, "cms-review-stars").length,
      0,
      "ReviewsPreview must emit zero obsolete .cms-review-stars nodes"
    );

    const pills = findNodesByClass(vdom, "cms-stat-pill");
    assert.strictEqual(pills.length, 1, "ReviewsPreview must render the average rating pill");
    const avgStars = findNodesByClass(pills[0], "stars");
    assert.strictEqual(avgStars.length, 1, "Average rating pill must contain a .stars node");
    assert.strictEqual(avgStars[0].props["data-stars"], "3", "Average 2.82 must round to 3 stars");
    assert.strictEqual(avgStars[0].props["aria-hidden"], "true");
    assert.strictEqual(extractText(avgStars[0]), "★★★☆☆");

    const cards = findNodesByClass(vdom, "cms-review-card");
    assert.strictEqual(cards.length, reviews.length, "All review cards must render");
    cards.forEach((card, idx) => {
      const head = findNodesByClass(card, "cms-review-head")[0];
      assert(head, `Review card ${idx} must have .cms-review-head`);
      const cardStars = findNodesByClass(head, "stars");
      assert.strictEqual(cardStars.length, 1, `Review card ${idx} header must contain 1 .stars`);
      assert.strictEqual(cardStars[0].props["data-stars"], expectedCardStars[idx].stars);
      assert.strictEqual(cardStars[0].props["aria-hidden"], "true");
      assert.strictEqual(extractText(cardStars[0]), expectedCardStars[idx].glyphs);
    });
  }
);

runTest(
  "ReviewsPreview renders .review-variant-tag with product prefixing/pass-through, coerces helpfulCount, and escapes HTML as plain text",
  () => {
    resetCatalogData();
    try {
      setCatalogData({
        products: [
          {
            id: "frankincense-salve",
            name: "Frankincense & Myrrh Salve",
            price: 18,
            variants: { name: "Size" }
          },
          {
            id: "plain-soak",
            name: "Plain Botanical Soak",
            price: 16
          }
        ]
      });

      const xssPayload = "<img src=x onerror=alert(1)>";
      const reviews = [
        {
          name: "Prefixed",
          productId: "frankincense-salve",
          variant: "2 oz",
          helpfulCount: 7,
          rating: 5,
          date: "2026-09-08",
          text: "Works great"
        },
        {
          name: "ColonPassThrough",
          productId: "frankincense-salve",
          variant: "Blend: Lavender & Cedar",
          helpfulCount: 3.6,
          rating: 5,
          date: "2026-09-07",
          text: "Smells lovely"
        },
        {
          name: "NoVariantGroup",
          productId: "plain-soak",
          variant: "Travel Tin",
          helpfulCount: "5",
          rating: 4,
          date: "2026-09-06",
          text: "Handy size"
        },
        {
          name: "WhitespaceVariant",
          productId: "frankincense-salve",
          variant: "   ",
          helpfulCount: -3,
          rating: 5,
          date: "2026-09-05",
          text: "Clean skin"
        },
        {
          name: "MissingVariantNaN",
          productId: "frankincense-salve",
          helpfulCount: NaN,
          rating: 5,
          date: "2026-09-04",
          text: "NaN count"
        },
        {
          name: "InfinityAndXss",
          productId: "plain-soak",
          variant: xssPayload,
          helpfulCount: Infinity,
          rating: 5,
          date: "2026-09-03",
          text: "Infinity count"
        },
        {
          name: "NonNumericAndBool",
          productId: "plain-soak",
          variant: "",
          helpfulCount: true,
          rating: 5,
          date: "2026-09-02",
          text: "Bool count"
        }
      ];

      const vdom = new ReviewsPreview({ entry: { data: { reviews } } }).render();
      const cards = findNodesByClass(vdom, "cms-review-card");
      assert.strictEqual(cards.length, reviews.length, "All review cards must render");

      const expected = [
        { variant: "Size: 2 oz", helpful: "Helpful (7)" },
        { variant: "Blend: Lavender & Cedar", helpful: "Helpful (4)" },
        { variant: "Travel Tin", helpful: "Helpful (5)" },
        { variant: null, helpful: "Helpful (0)" },
        { variant: null, helpful: "Helpful (0)" },
        { variant: xssPayload, helpful: "Helpful (0)" },
        { variant: null, helpful: "Helpful (0)" }
      ];

      cards.forEach((card, idx) => {
        const head = findNodesByClass(card, "cms-review-head")[0];
        assert(head, `Card ${idx} must render .cms-review-head`);
        const variantTags = findNodesByClass(head, "review-variant-tag");
        if (expected[idx].variant === null) {
          assert.strictEqual(
            variantTags.length,
            0,
            `Card ${idx} must omit .review-variant-tag when variant is empty/missing`
          );
        } else {
          assert.strictEqual(
            variantTags.length,
            1,
            `Card ${idx} must render exactly 1 .review-variant-tag inside .cms-review-head`
          );
          assert.strictEqual(variantTags[0].type, "span");
          assert.strictEqual(
            variantTags[0].props && variantTags[0].props.dangerouslySetInnerHTML,
            undefined,
            "Variant tag must render via plain React text children, not dangerouslySetInnerHTML"
          );
          assert.strictEqual(extractText(variantTags[0]), expected[idx].variant);
        }

        const actions = findNodesByClass(card, "cms-review-actions");
        assert.strictEqual(actions.length, 1, `Card ${idx} must render .cms-review-actions`);
        const badges = findNodesByClass(actions[0], "cms-review-helpful-badge");
        assert.strictEqual(
          badges.length,
          1,
          `Card ${idx} must render .cms-review-helpful-badge inside .cms-review-actions`
        );
        assert.strictEqual(
          badges[0].type,
          "span",
          "Helpful badge in preview must be a non-interactive span"
        );
        assert.strictEqual(extractText(badges[0]), expected[idx].helpful);
      });
    } finally {
      resetCatalogData();
    }
  }
);

// --- SECTION 18: ALL 12 PREVIOUSLY OMITTED STOREFRONT PREVIEW FIELDS ---
console.log("\n18. All 12 Storefront-Visible Preview Fields & Adversarial Defenses:");

runTest(
  "StoreConfigPreview renders shop.sales, sanitized inert shop.etsyShopUrl, faq[].category, bundles[].concerns, and productOrder[]",
  () => {
    resetCatalogData();
    setCatalogData({
      products: [
        { id: "frankincense-salve", name: "Frankincense & Myrrh Salve", price: 18 },
        { id: "backroad-soak", name: "Backroad Botanical Soak", price: 16 }
      ],
      concerns: [
        { id: "dry-skin", name: "Dry Skin Relief", icon: "💧" },
        { id: "sleep-relaxation", name: "Wind-Down & Relaxation", icon: "🌙" }
      ]
    });

    const entryData = {
      shop: {
        name: "Y'allternative Living",
        rating: 4.9,
        reviewCount: 42,
        sales: 325,
        etsyShopUrl: "https://www.etsy.com/shop/YallternativeLivinCO"
      },
      concerns: [{ id: "local-vibe", name: "Porch Nights", icon: "🕯️" }],
      bundles: [
        {
          id: "starter-set",
          name: "Starter Set",
          productIds: ["frankincense-salve", "backroad-soak"],
          price: 30,
          concerns: ["dry-skin", "local-vibe", "unmapped-vibe", "toString", "__proto__"]
        }
      ],
      productOrder: ["frankincense-salve", "backroad-soak", "missing-id", "constructor"],
      faq: [
        { category: "Shipping & Markets", question: "Where do you ship?", answer: "Landrum, SC." },
        { category: "   ", question: "Blank category?", answer: "Defaults to General." },
        { question: "Omitted category?", answer: "Also defaults to General." }
      ]
    };

    ["dark", "light"].forEach((theme) => {
      const inst = new StoreConfigPreview({ entry: { data: entryData } });
      inst.setState({ previewTheme: theme });
      const vdom = inst.render();

      // 1. shop.sales
      const salesPills = findNodesByClass(vdom, "cms-etsy-sales-pill");
      assert.strictEqual(salesPills.length, 1, `sales pill renders in ${theme}`);
      assert.strictEqual(extractText(salesPills[0]).trim(), "325+ orders");

      // 2. shop.etsyShopUrl (sanitized + inert)
      const etsyLinks = findNodesByClass(vdom, "cms-etsy-link");
      assert.strictEqual(etsyLinks.length, 1, `Etsy link renders in ${theme}`);
      assert.strictEqual(etsyLinks[0].type, "a");
      assert.strictEqual(etsyLinks[0].props.href, "https://www.etsy.com/shop/YallternativeLivinCO");
      let prevented = false;
      etsyLinks[0].props.onClick({ preventDefault: () => (prevented = true) });
      assert.strictEqual(prevented, true, "Etsy preview link must remain inert");

      // 3. faq[].category
      const faqCats = findNodesByClass(vdom, "cms-faq-category-pill").map((n) =>
        extractText(n).trim()
      );
      assert.deepStrictEqual(faqCats, ["Shipping & Markets", "General", "General"]);

      // 4. bundles[].concerns
      const bundleConcernChips = findNodesByClass(vdom, "cms-bundle-concerns")[0];
      assert(bundleConcernChips, `bundle concerns container renders in ${theme}`);
      const chipTexts = findNodesByClass(bundleConcernChips, "cms-vibe-chip").map((n) =>
        extractText(n).trim()
      );
      assert.deepStrictEqual(chipTexts, [
        "💧 Dry Skin Relief",
        "🕯️ Porch Nights",
        "unmapped-vibe",
        "toString",
        "__proto__"
      ]);

      // 5. productOrder[]
      const orderItems = findNodesByClass(vdom, "cms-product-order-item").map((n) =>
        extractText(n).trim()
      );
      assert.deepStrictEqual(orderItems, [
        "1. Frankincense & Myrrh Salve",
        "2. Backroad Botanical Soak",
        "3. Missing product (missing-id)",
        "4. Missing product (constructor)"
      ]);
      assert(
        !extractText(vdom).includes("[Function"),
        "Prototype keys must not leak function bodies"
      );
    });

    // Adversarial checks: malicious URL schemes, invalid sales, and list caps
    [
      "javascript:alert(1)",
      "vbscript:msgbox(1)",
      "//evil.example/shop",
      "data:text/html,x"
    ].forEach((badUrl) => {
      const vdomBadUrl = new StoreConfigPreview({
        entry: {
          data: {
            shop: { etsyShopUrl: badUrl, sales: 0 }
          }
        }
      }).render();
      assert.strictEqual(
        findNodesByClass(vdomBadUrl, "cms-etsy-link").length,
        0,
        `Malicious etsyShopUrl must be blocked: ${badUrl}`
      );
      assert.strictEqual(
        findNodesByClass(vdomBadUrl, "cms-etsy-sales-pill").length,
        0,
        "Zero sales must omit orders pill"
      );
    });

    [false, true, -5, NaN, "  ", { valueOf: () => 99 }].forEach((badSales) => {
      const vdomBadSales = new StoreConfigPreview({
        entry: { data: { shop: { sales: badSales } } }
      }).render();
      assert.strictEqual(findNodesByClass(vdomBadSales, "cms-etsy-sales-pill").length, 0);
    });

    const floodVdom = new StoreConfigPreview({
      entry: {
        data: {
          bundles: [
            {
              name: "Flood Bundle",
              concerns: Array.from({ length: 80 }, (_, i) => "vibe-" + i)
            }
          ],
          productOrder: Array.from({ length: 120 }, (_, i) => "prod-" + i)
        }
      }
    }).render();
    assert.strictEqual(
      findNodesByClass(floodVdom, "cms-vibe-chip").length,
      20,
      "bundles[].concerns must be capped at 20"
    );
    assert.strictEqual(
      findNodesByClass(floodVdom, "cms-product-order-item").length,
      40,
      "productOrder must be capped at 40"
    );

    resetCatalogData();
  }
);

runTest(
  "StoreConfigPreview renders bundle member chips, per-member availability badges, and inline alerts across all unavailable states",
  () => {
    resetCatalogData();

    // 1. Pre-load state (hasLoadedProducts === false): raw IDs, zero Missing badges or alerts
    const preLoadVdom = new StoreConfigPreview({
      entry: {
        data: {
          bundles: [
            {
              id: "starter-set",
              name: "Starter Self-Care Set",
              productIds: ["frankincense-salve", "backroad-soak"],
              price: 30
            }
          ]
        }
      }
    }).render();

    const preLoadCard = findNodesByClass(preLoadVdom, "cms-mini-card")[0];
    assert(preLoadCard, "Pre-load bundle card renders");
    assert(
      !String(preLoadCard.props.className || "").includes("is-unavailable"),
      "Pre-load bundle card must not be marked unavailable"
    );
    const preLoadChips = findNodesByClass(preLoadCard, "cms-bundle-member-chip").map((n) =>
      extractText(n).trim()
    );
    assert.deepStrictEqual(preLoadChips, ["frankincense-salve", "backroad-soak"]);
    assert.strictEqual(
      findNodesByClass(preLoadCard, "cms-bundle-member-badge").length,
      0,
      "Pre-load bundle chips must not show Missing badges"
    );
    assert.strictEqual(
      findNodesByClass(preLoadCard, "cms-bundle-alert").length,
      0,
      "Pre-load bundle card must not render availability alert"
    );

    // 2. Loaded catalog with healthy bundle + all 5 unavailable member states
    setCatalogData({
      products: [
        { id: "ok-salve", name: "Good Salve", price: 18, inStock: true, stock: 10 },
        {
          id: "ok-variants",
          name: "Open Variant Tee",
          price: 26,
          inStock: true,
          variants: {
            options: [
              { id: "s", label: "S", soldOut: true },
              { id: "m", label: "M", stock: 0 },
              { id: "l", label: "L", stock: 4 }
            ]
          }
        },
        { id: "draft-prod", name: "Draft Balm", price: 14, draft: true, inStock: true, stock: 5 },
        {
          id: "soon-prod",
          name: "Coming Soon Soak",
          price: 16,
          comingSoon: true,
          inStock: true,
          stock: 8
        },
        { id: "oos-flag", name: "Flagged OOS Salve", price: 18, inStock: false, stock: 5 },
        { id: "oos-stock", name: "Zero Stock Scrub", price: 20, inStock: true, stock: 0 },
        { id: "oos-neg", name: "Negative Stock Oil", price: 22, inStock: true, stock: -2 },
        {
          id: "oos-count",
          name: "Zero StockCount Mist",
          price: 15,
          inStock: true,
          stockCount: 0
        },
        {
          id: "variants-gone",
          name: "Sold Out Tee",
          price: 28,
          inStock: true,
          variants: {
            options: [
              { id: "s", label: "S", soldOut: true },
              { id: "m", label: "M", stock: 0 },
              { id: "l", label: "L", stock: -1 }
            ]
          }
        }
      ]
    });

    // Healthy-only render: member names shown, zero alerts, clean subtitle
    const healthyVdom = new StoreConfigPreview({
      entry: {
        data: {
          bundles: [
            {
              id: "healthy-set",
              name: "Healthy Ritual Set",
              productIds: ["ok-salve", "ok-variants"],
              price: 38
            }
          ]
        }
      }
    }).render();
    const healthyText = extractText(healthyVdom);
    assert(healthyText.includes("Bundles (1)"), "Healthy subtitle renders standard bundle count");
    assert(
      !healthyText.includes("hidden on live shop"),
      "Healthy subtitle must not mention hidden bundles"
    );
    const healthyCard = findNodesByClass(healthyVdom, "cms-mini-card")[0];
    assert(!String(healthyCard.props.className || "").includes("is-unavailable"));
    assert.deepStrictEqual(
      findNodesByClass(healthyCard, "cms-bundle-member-chip").map((n) => extractText(n).trim()),
      ["Good Salve", "Open Variant Tee"]
    );
    assert.strictEqual(findNodesByClass(healthyCard, "cms-bundle-member-badge").length, 0);
    assert.strictEqual(findNodesByClass(healthyCard, "cms-bundle-alert").length, 0);

    // Mixed render covering healthy + all unavailable reasons across dark and light themes
    const mixedEntry = {
      bundles: [
        {
          id: "healthy",
          name: "Healthy Set",
          productIds: ["ok-salve", "ok-variants"],
          price: 38
        },
        {
          id: "missing-set",
          name: "Missing Member Set",
          productIds: ["ok-salve", "deleted-product"],
          price: 25
        },
        {
          id: "draft-set",
          name: "Draft Member Set",
          productIds: ["ok-salve", "draft-prod"],
          price: 28
        },
        {
          id: "soon-set",
          name: "Coming Soon Set",
          productIds: ["ok-salve", "soon-prod"],
          price: 30
        },
        {
          id: "oos-flag-set",
          name: "OOS Flag Set",
          productIds: ["ok-salve", "oos-flag"],
          price: 30
        },
        {
          id: "oos-stock-set",
          name: "OOS Stock Set",
          productIds: ["ok-salve", "oos-stock", "oos-neg"],
          price: 50
        },
        {
          id: "oos-count-set",
          name: "OOS StockCount Set",
          productIds: ["ok-salve", "oos-count"],
          price: 28
        },
        {
          id: "variants-set",
          name: "Sold Out Variants Set",
          productIds: ["ok-salve", "variants-gone"],
          price: 40
        }
      ]
    };

    ["dark", "light"].forEach((theme) => {
      const inst = new StoreConfigPreview({ entry: { data: mixedEntry } });
      inst.setState({ previewTheme: theme });
      const vdom = inst.render();

      assert(
        extractText(vdom).includes("Bundles (8) · 7 hidden on live shop"),
        `Section subtitle reflects hidden bundle count in ${theme}`
      );

      const cards = findNodesByClass(vdom, "cms-mini-card");
      assert.strictEqual(cards.length, 8);

      // Card 0: Healthy
      assert(!String(cards[0].props.className || "").includes("is-unavailable"));
      assert.strictEqual(findNodesByClass(cards[0], "cms-bundle-alert").length, 0);

      // Card 1: Missing member -> Missing badge + savings omission copy
      assert(String(cards[1].props.className || "").includes("is-unavailable"));
      assert.deepStrictEqual(
        findNodesByClass(cards[1], "cms-bundle-member-badge").map(extractText),
        ["Missing"]
      );
      const missingAlert = findNodesByClass(cards[1], "cms-bundle-alert")[0];
      assert(missingAlert && missingAlert.props.role === "alert");
      const missingAlertText = extractText(missingAlert);
      assert(missingAlertText.includes("Missing product (deleted-product)"));
      assert(
        missingAlertText.includes("Savings percentage is also omitted"),
        "Missing member alert explains omitted savings percentage"
      );

      // Card 2: Draft
      assert.deepStrictEqual(
        findNodesByClass(cards[2], "cms-bundle-member-badge").map(extractText),
        ["Draft"]
      );
      const draftAlert = findNodesByClass(cards[2], "cms-bundle-alert")[0];
      assert(draftAlert && draftAlert.props.role === "alert");
      assert(extractText(draftAlert).includes("Draft Balm"));
      assert(
        !extractText(draftAlert).includes("Savings percentage is also omitted"),
        "Non-missing blocked bundle must not show missing-member savings omission copy"
      );

      // Card 3: Coming soon
      assert.deepStrictEqual(
        findNodesByClass(cards[3], "cms-bundle-member-badge").map(extractText),
        ["Coming soon"]
      );
      assert.strictEqual(findNodesByClass(cards[3], "cms-bundle-alert")[0].props.role, "alert");

      // Card 4: Out of stock (inStock: false)
      assert.deepStrictEqual(
        findNodesByClass(cards[4], "cms-bundle-member-badge").map(extractText),
        ["Out of stock"]
      );

      // Card 5: Out of stock (stock: 0 and stock: -2)
      assert.deepStrictEqual(
        findNodesByClass(cards[5], "cms-bundle-member-badge").map(extractText),
        ["Out of stock", "Out of stock"]
      );
      const multiOosAlert = findNodesByClass(cards[5], "cms-bundle-alert")[0];
      assert(extractText(multiOosAlert).includes("2 unavailable items"));

      // Card 6: Out of stock (stockCount: 0)
      assert.deepStrictEqual(
        findNodesByClass(cards[6], "cms-bundle-member-badge").map(extractText),
        ["Out of stock"]
      );

      // Card 7: All variants sold out
      assert.deepStrictEqual(
        findNodesByClass(cards[7], "cms-bundle-member-badge").map(extractText),
        ["All variants sold out"]
      );
      assert(
        extractText(findNodesByClass(cards[7], "cms-bundle-alert")[0]).includes("Sold Out Tee")
      );
    });

    // 3. Adversarial prototype keys, invalid entries, and MAX_LIST_ITEMS cap
    const fuzzVdom = new StoreConfigPreview({
      entry: {
        data: {
          bundles: [
            {
              id: "fuzz-bundle",
              name: "Fuzz Bundle",
              productIds: ["__proto__", "toString", "constructor", null, 42, "   ", "ok-salve"]
            },
            {
              id: "flood-bundle",
              name: "Flood Bundle",
              productIds: Array.from({ length: 60 }, (_, i) => "missing-" + i)
            }
          ]
        }
      }
    }).render();

    const fuzzCards = findNodesByClass(fuzzVdom, "cms-mini-card");
    const fuzzText = extractText(fuzzCards[0]);
    assert(!fuzzText.includes("[Function"), "Prototype keys must never leak function bodies");
    assert(fuzzText.includes("Good Salve"), "Valid member renders alongside hostile keys");
    assert.strictEqual(
      findNodesByClass(fuzzCards[0], "cms-bundle-member-chip").length,
      4,
      "Non-string and blank productIds entries must be ignored"
    );
    assert.strictEqual(
      findNodesByClass(fuzzCards[1], "cms-bundle-member-chip").length,
      40,
      "Bundle member chips must be capped at MAX_LIST_ITEMS (40)"
    );

    resetCatalogData();
  }
);

runTest(
  "EventsPreview renders ev.zip across upcoming, workshops, and past without duplicating existing ZIP codes",
  () => {
    const vdom = new EventsPreview({
      entry: {
        data: {
          upcoming: [
            {
              name: "Spring Market",
              venue: "Main Plaza",
              location: "Greenville, SC",
              address: "100 Main St",
              zip: "29601"
            },
            {
              name: "Dup Location Market",
              venue: "Trailblazer Park",
              location: "Travelers Rest, SC 29690",
              address: "235 Trailblazer Dr",
              zip: "29690"
            }
          ],
          workshops: [
            {
              name: "Salve Workshop",
              venue: "Half Rooted",
              location: "Greenville, SC",
              address: "1419 Wade Hampton Blvd",
              zip: "29609"
            },
            {
              name: "Dup Address Workshop",
              venue: "Studio",
              location: "Landrum, SC",
              address: "55 Trade Ave, 29356",
              zip: "29356"
            }
          ],
          past: [
            {
              name: "Holiday Market",
              venue: "Depot",
              location: "Spartanburg, SC",
              address: "298 Magnolia St",
              zip: "29306"
            },
            {
              name: "Bad Zip Past",
              venue: "Barn",
              location: "Tryon, NC",
              zip: { toString: () => "28782" }
            }
          ]
        }
      }
    }).render();

    const places = findNodesByClass(vdom, "cms-event-place").map((n) => extractText(n).trim());
    assert.strictEqual(places[0], "Main Plaza · Greenville, SC 29601 (100 Main St)");
    assert.strictEqual(
      places[1],
      "Trailblazer Park · Travelers Rest, SC 29690 (235 Trailblazer Dr)"
    );
    assert.strictEqual(places[2], "Half Rooted · Greenville, SC 29609 (1419 Wade Hampton Blvd)");
    assert.strictEqual(places[3], "Studio · Landrum, SC (55 Trade Ave, 29356)");
    assert.strictEqual(places[4], "Depot · Spartanburg, SC 29306 (298 Magnolia St)");
    assert.strictEqual(places[5], "Barn · Tryon, NC");
  }
);

runTest(
  "ProductPreview renders featured badge alongside photo flag and resolves concerns as Vibe chips",
  () => {
    resetCatalogData();
    setCatalogData({
      concerns: [
        { id: "dry-skin", name: "Dry Skin Relief", icon: "💧" },
        { id: "sore-muscles", name: "After a Long Day", icon: "🌿" }
      ]
    });

    const entryData = {
      id: "frankincense-salve",
      name: "Frankincense Salve",
      category: "salves",
      price: 18,
      bestseller: true,
      featured: true,
      concerns: ["dry-skin", "sore-muscles", "custom-vibe", "__proto__", "toString"]
    };

    ["dark", "light"].forEach((theme) => {
      const inst = new ProductPreview({ entry: { data: entryData } });
      inst.setState({ previewTheme: theme });
      const vdom = inst.render();

      const featuredBadges = findNodesByClass(vdom, "cms-featured-badge");
      assert.strictEqual(featuredBadges.length, 1, `Featured badge renders in ${theme}`);
      assert(extractText(featuredBadges[0]).includes("Featured"));

      // Existing bestseller photo flag in .card-media stays intact
      const cardFlags = findNodesByClass(vdom, "card-flag");
      assert.strictEqual(cardFlags.length, 1, `Bestseller photo flag preserved in ${theme}`);
      assert.strictEqual(extractText(cardFlags[0]).trim(), "Bestseller");

      // Resolved Vibe chips
      const vibeChips = findNodesByClass(vdom, "cms-vibe-chip").map((n) => extractText(n).trim());
      assert.deepStrictEqual(vibeChips, [
        "💧 Dry Skin Relief",
        "🌿 After a Long Day",
        "custom-vibe",
        "__proto__",
        "toString"
      ]);
    });

    // Non-true featured values must not render badge; concerns list capped at 20
    const nonFeaturedVdom = new ProductPreview({
      entry: {
        data: {
          name: "Plain Balm",
          featured: "true",
          concerns: Array.from({ length: 60 }, (_, i) => "concern-" + i)
        }
      }
    }).render();
    assert.strictEqual(findNodesByClass(nonFeaturedVdom, "cms-featured-badge").length, 0);
    assert.strictEqual(findNodesByClass(nonFeaturedVdom, "cms-vibe-chip").length, 20);

    resetCatalogData();
  }
);

runTest(
  "ContentPreview renders search.extraSynonyms key -> terms rows with flood caps and type safety",
  () => {
    const inst = new ContentPreview({
      entry: {
        data: {
          search: {
            chipsTitle: "Popular Searches",
            popularChips: [{ label: "Sleep", query: "lavender", icon: "moon" }],
            extraSynonyms: [
              { key: "bath tea", terms: ["tub tea", "herbal soak"] },
              { key: "salve", terms: [{ term: "balm" }, "ointment", { bad: true }] },
              { key: "toString", terms: ["__proto__", "constructor"] },
              { key: { evil: true }, terms: [] }
            ]
          }
        }
      }
    });

    ["dark", "light"].forEach((theme) => {
      inst.setState({ previewTheme: theme, activeTab: "all" });
      const vdom = inst.render();
      const rows = findNodesByClass(vdom, "cms-synonym-row");
      assert.strictEqual(rows.length, 3, `3 valid synonym rows render in ${theme}`);
      assert(extractText(rows[0]).includes("bath tea"));
      assert(extractText(rows[0]).includes("tub tea, herbal soak"));
      assert(extractText(rows[1]).includes("salve"));
      assert(extractText(rows[1]).includes("balm, ointment"));
      assert(extractText(rows[2]).includes("toString"));
      assert(extractText(rows[2]).includes("__proto__, constructor"));
      assert(!extractText(vdom).includes("[object Object]"));
    });

    // Flood cap on both extraSynonyms rows and terms per row
    const floodVdom = new ContentPreview({
      entry: {
        data: {
          search: {
            extraSynonyms: Array.from({ length: 80 }, (_, i) => ({
              key: "key-" + i,
              terms: Array.from({ length: 80 }, (_, j) => "term-" + j)
            }))
          }
        }
      }
    }).render();
    const floodRows = findNodesByClass(floodVdom, "cms-synonym-row");
    assert.strictEqual(floodRows.length, 40, "extraSynonyms rows capped at 40");
    const firstTerms = extractText(findNodesByClass(floodRows[0], "cms-synonym-terms")[0]).split(
      ", "
    );
    assert.strictEqual(firstTerms.length, 40, "extraSynonyms terms per row capped at 40");
  }
);

runTest(
  "Mutating every one of the 12 previously omitted fields produces a distinct VDOM diff",
  () => {
    resetCatalogData();
    const serialize = (PreviewClass, data) =>
      JSON.stringify(new PreviewClass({ entry: { data } }).render());

    const checks = [
      [
        "storeConfig.shop.etsyShopUrl",
        StoreConfigPreview,
        { shop: { etsyShopUrl: "https://www.etsy.com/shop/One" } },
        { shop: { etsyShopUrl: "https://www.etsy.com/shop/Two" } }
      ],
      [
        "storeConfig.shop.sales",
        StoreConfigPreview,
        { shop: { sales: 100 } },
        { shop: { sales: 250 } }
      ],
      [
        "storeConfig.faq[].category",
        StoreConfigPreview,
        { faq: [{ category: "Shipping", question: "Q?", answer: "A." }] },
        { faq: [{ category: "Orders", question: "Q?", answer: "A." }] }
      ],
      [
        "storeConfig.bundles[].concerns",
        StoreConfigPreview,
        { bundles: [{ name: "Set", concerns: ["dry-skin"] }] },
        { bundles: [{ name: "Set", concerns: ["sore-muscles"] }] }
      ],
      [
        "storeConfig.productOrder[]",
        StoreConfigPreview,
        { productOrder: ["salve-a", "salve-b"] },
        { productOrder: ["salve-b", "salve-a"] }
      ],
      [
        "events.upcoming[].zip",
        EventsPreview,
        { upcoming: [{ name: "M1", location: "Greenville, SC", zip: "29601" }] },
        { upcoming: [{ name: "M1", location: "Greenville, SC", zip: "29609" }] }
      ],
      [
        "events.workshops[].zip",
        EventsPreview,
        { workshops: [{ name: "W1", location: "Greenville, SC", zip: "29601" }] },
        { workshops: [{ name: "W1", location: "Greenville, SC", zip: "29609" }] }
      ],
      [
        "events.past[].zip",
        EventsPreview,
        { past: [{ name: "P1", location: "Greenville, SC", zip: "29601" }] },
        { past: [{ name: "P1", location: "Greenville, SC", zip: "29609" }] }
      ],
      [
        "products.featured",
        ProductPreview,
        { name: "Balm", featured: false },
        { name: "Balm", featured: true }
      ],
      [
        "products.concerns",
        ProductPreview,
        { name: "Balm", concerns: ["dry-skin"] },
        { name: "Balm", concerns: ["sore-muscles"] }
      ],
      [
        "content.search.extraSynonyms[].key",
        ContentPreview,
        { search: { extraSynonyms: [{ key: "bath tea", terms: ["soak"] }] } },
        { search: { extraSynonyms: [{ key: "tub soak", terms: ["soak"] }] } }
      ],
      [
        "content.search.extraSynonyms[].terms[]",
        ContentPreview,
        { search: { extraSynonyms: [{ key: "bath tea", terms: ["soak"] }] } },
        { search: { extraSynonyms: [{ key: "bath tea", terms: ["herbal soak"] }] } }
      ]
    ];

    checks.forEach(([label, PreviewClass, before, after]) => {
      assert.notStrictEqual(
        serialize(PreviewClass, before),
        serialize(PreviewClass, after),
        `Mutating ${label} must produce a non-empty VDOM diff`
      );
    });
  }
);

runTest(
  "admin/preview.css matches production journal h3 typography, aligns .cms-stat-pill, and removes .cms-review-stars",
  () => {
    const previewCssPath = path.join(__dirname, "..", "admin", "preview.css");
    const previewCss = fs.readFileSync(previewCssPath, "utf8");

    const bodyMatch = previewCss.match(/\.cms-journal-body\s*\{([^}]*)\}/);
    assert(bodyMatch, "admin/preview.css must define .cms-journal-body");
    assert(
      /line-height:\s*1\.68\b/.test(bodyMatch[1]),
      ".cms-journal-body must set line-height: 1.68"
    );

    const h3Match = previewCss.match(/\.cms-journal-body\s+h3\s*\{([^}]*)\}/);
    assert(h3Match, "admin/preview.css must define .cms-journal-body h3");
    assert(
      /font-family:\s*var\(--font-body\)/.test(h3Match[1]),
      ".cms-journal-body h3 must use var(--font-body)"
    );
    assert(
      /font-weight:\s*700\b/.test(h3Match[1]),
      ".cms-journal-body h3 must use font-weight: 700"
    );
    assert(
      /font-size:\s*1\.2rem\b/.test(h3Match[1]),
      ".cms-journal-body h3 must use font-size: 1.2rem"
    );

    const pillMatch = previewCss.match(/\.cms-stat-pill\s*\{([^}]*display:\s*inline-flex[^}]*)\}/);
    assert(pillMatch, ".cms-stat-pill must define display: inline-flex for star alignment");
    assert(
      /align-items:\s*center\b/.test(pillMatch[1]),
      ".cms-stat-pill must vertically center stars with align-items: center"
    );

    assert(
      !/\.cms-review-stars\b/.test(previewCss),
      "Obsolete .cms-review-stars rule must be removed from admin/preview.css"
    );
  }
);

runTest(
  "admin/preview.css aligns dark-mode and light-mode product preview card colors with storefront tokens",
  () => {
    const previewCssPath = path.join(__dirname, "..", "admin", "preview.css");
    const stylesCssPath = path.join(__dirname, "..", "assets", "css", "styles.css");
    const previewCss = fs.readFileSync(previewCssPath, "utf8");
    const stylesCss = fs.readFileSync(stylesCssPath, "utf8");

    const extractBalancedBlock = (css, headerRe) => {
      const m = headerRe.exec(css);
      if (!m) return null;
      const openIdx = m.index + m[0].length - 1;
      let depth = 0;
      for (let i = openIdx; i < css.length; i++) {
        if (css[i] === "{") depth++;
        else if (css[i] === "}") {
          depth--;
          if (depth === 0) return css.slice(openIdx + 1, i);
        }
      }
      return null;
    };

    const previewDarkBlock = extractBalancedBlock(previewCss, /\.cms-preview-wrapper\s*\{/);
    assert(previewDarkBlock, "admin/preview.css must define dark-mode .cms-preview-wrapper block");

    const previewLightBlock = extractBalancedBlock(
      previewCss,
      /\.cms-preview-wrapper\[data-preview-theme="light"\]\s*\{/
    );
    assert(previewLightBlock, "admin/preview.css must define light-mode token block");

    assert(
      !/\[data-preview-theme=["']light["']\][^{}]*\.card-body\s+p\b/.test(previewCss) &&
        !/\.card-body\s+p\b/.test(previewLightBlock),
      "admin/preview.css must not override .card-body p color in light mode"
    );

    const cardRuleMatch = previewCss.match(
      /\.cms-preview-card-wrap\s+\.card,\s*\.cms-preview-card-wrap\s+\.card\.reveal\s*\{([^}]*)\}/
    );
    assert(
      cardRuleMatch,
      "admin/preview.css must define .cms-preview-card-wrap .card and .card.reveal"
    );
    assert(
      /background:\s*var\(--ink-2\)\s*;/.test(cardRuleMatch[1]),
      ".cms-preview-card-wrap .card must use background: var(--ink-2)"
    );

    const titlePriceMatch =
      previewLightBlock.match(/\.card-title-link,\s*\.price\s*\{([^}]*)\}/) ||
      previewCss.match(
        /\.cms-preview-wrapper\[data-preview-theme="light"\]\s+\.card-title-link,\s*\.cms-preview-wrapper\[data-preview-theme="light"\]\s+\.price\s*\{([^}]*)\}/
      );
    assert(
      titlePriceMatch,
      "admin/preview.css must define light-mode .card-title-link and .price color rule"
    );
    assert(
      /color:\s*var\(--paper\)\s*;/.test(titlePriceMatch[1]),
      "Light-mode .card-title-link and .price must use color: var(--paper)"
    );

    assert(
      /--card-bg:\s*#ffffff\s*;/i.test(previewLightBlock),
      "admin/preview.css must keep light-mode --card-bg: #ffffff for non-storefront CMS panels"
    );

    const storefrontDarkMatch = stylesCss.match(/:root\s*\{([^}]*)\}/);
    assert(storefrontDarkMatch, "assets/css/styles.css must define dark :root tokens");

    const storefrontLightMatch = stylesCss.match(/:root\[data-theme="light"\]\s*\{([^}]*)\}/);
    assert(storefrontLightMatch, 'assets/css/styles.css must define :root[data-theme="light"]');

    const readToken = (block, token) => {
      const m = block.match(new RegExp(`${token}:\\s*([^;]+);`));
      return m ? m[1].trim().toLowerCase() : null;
    };

    for (const token of ["--ink-2", "--ink-3", "--paper", "--paper-dim", "--whiskey", "--hide"]) {
      const previewVal = readToken(previewDarkBlock, token);
      const storefrontVal = readToken(storefrontDarkMatch[1], token);
      assert(previewVal, `admin/preview.css dark theme must define ${token}`);
      assert(storefrontVal, `assets/css/styles.css dark theme must define ${token}`);
      assert.strictEqual(
        previewVal,
        storefrontVal,
        `Dark-mode ${token} in admin/preview.css (${previewVal}) must match assets/css/styles.css (${storefrontVal})`
      );
    }

    const darkInk2 = readToken(previewDarkBlock, "--ink-2");
    for (const panelToken of ["--surface", "--card-bg"]) {
      const panelVal = readToken(previewDarkBlock, panelToken);
      assert(panelVal, `admin/preview.css dark theme must define ${panelToken}`);
      assert.strictEqual(
        panelVal,
        darkInk2,
        `Dark-mode ${panelToken} in admin/preview.css (${panelVal}) must match --ink-2 (${darkInk2})`
      );
    }

    for (const token of ["--ink-2", "--ink-3", "--paper", "--paper-dim", "--whiskey", "--hide"]) {
      const previewVal = readToken(previewLightBlock, token);
      const storefrontVal = readToken(storefrontLightMatch[1], token);
      assert(previewVal, `admin/preview.css light theme must define ${token}`);
      assert(storefrontVal, `assets/css/styles.css light theme must define ${token}`);
      assert.strictEqual(
        previewVal,
        storefrontVal,
        `Light-mode ${token} in admin/preview.css (${previewVal}) must match assets/css/styles.css (${storefrontVal})`
      );
    }
  }
);

runTest(
  "Contact preview renders form placeholder hints, Shop preview ignores faqBannerTitle, and Past Events preview omits emoji",
  () => {
    const contactVdom = new ContentPreview({
      entry: {
        data: {
          contact: {
            heroTitle: "Reach Out",
            namePlaceholder: "Custom Name Hint",
            emailPlaceholder: "custom@example.com",
            messagePlaceholder: "Tell us about your custom batch"
          }
        }
      }
    }).render();
    const contactFormCard = findNodesByClass(contactVdom, "cms-mini-card").find(
      (n) => n.props && n.props["data-contact-card"] === "form"
    );
    assert(contactFormCard, "Contact form preview card must render");
    const formCardText = extractText(contactFormCard);
    assert(
      formCardText.includes("Custom Name Hint"),
      "Contact preview must render contact.namePlaceholder"
    );
    assert(
      formCardText.includes("custom@example.com"),
      "Contact preview must render contact.emailPlaceholder"
    );
    assert(
      formCardText.includes("Tell us about your custom batch"),
      "Contact preview must render contact.messagePlaceholder"
    );

    const shopVdom = new ContentPreview({
      entry: {
        data: {
          shop: {
            sections: {
              faqTitle: "",
              faqBannerTitle: "Legacy Dead Banner Heading",
              faqText: "FAQ summary copy"
            }
          }
        }
      }
    }).render();
    const shopSection = findNodesByClass(shopVdom, "cms-section-card").find(
      (n) => n.props && n.props["data-content-section"] === "shop"
    );
    assert(shopSection, "Shop preview section must render");
    assert(
      !extractText(shopSection).includes("Legacy Dead Banner Heading"),
      "Shop preview must ignore deprecated shop.sections.faqBannerTitle fallback"
    );

    const eventsVdom = new EventsPreview({
      entry: {
        data: {
          upcoming: [{ name: "Spring Market", dateLabel: "May 2027", emoji: "🌿" }],
          past: [{ name: "Autumn Market", dateLabel: "Oct 2026", emoji: "🎃" }]
        }
      }
    }).render();
    const allCards = findNodesByClass(eventsVdom, "cms-event-card");
    const upcomingCard = allCards.find((c) => !c.props.className.includes("is-past"));
    const pastCard = allCards.find((c) => c.props.className.includes("is-past"));
    assert(upcomingCard && pastCard, "Both upcoming and past event preview cards must render");
    assert(
      extractText(upcomingCard).includes("🌿 Spring Market"),
      "Upcoming event preview card still renders emoji"
    );
    assert(
      !extractText(pastCard).includes("🎃") && extractText(pastCard).includes("Autumn Market"),
      "Past event preview card omits emoji to match live storefront rendering"
    );
  }
);

runTest(
  "ReviewsPreview formats dates as Mon YYYY, omits invalid dates, renders block Reply from Savanna, and sorts newest-first",
  () => {
    const reviews = [
      {
        name: "Older Reviewer",
        rating: 5,
        date: "2024-02-29",
        text: "Leap day salve!",
        ownerReply: "So glad it helped!"
      },
      {
        name: "Invalid Date Reviewer",
        rating: 4,
        date: "2026-02-30",
        text: "Impossible February date"
      },
      {
        name: "Newest Reviewer",
        rating: 5,
        date: "2026-04-15",
        text: "Brand new favorite"
      },
      {
        name: "Undated Reviewer",
        rating: 5,
        text: "No date supplied"
      },
      {
        name: "Non-Leap Feb 29",
        rating: 4,
        date: "2025-02-29",
        text: "Invalid non-leap date"
      }
    ];

    const vdom = new ReviewsPreview({ entry: { data: { reviews } } }).render();
    const cards = findNodesByClass(vdom, "cms-review-card");
    assert.strictEqual(cards.length, 5, "All 5 review cards must render");

    // Newest-first lexicographical order: 2026-04-15, 2026-02-30, 2025-02-29, 2024-02-29, ""
    const metas = cards.map((card) =>
      extractText(findNodesByClass(card, "cms-review-meta")[0]).replace(/\s+/g, " ").trim()
    );
    assert.strictEqual(
      metas[0],
      "Newest Reviewer · Apr 2026",
      "Valid ISO date formats as Mon YYYY"
    );
    assert.strictEqual(
      metas[1],
      "Invalid Date Reviewer",
      "Impossible calendar date 2026-02-30 is omitted without trailing separator"
    );
    assert.strictEqual(
      metas[2],
      "Non-Leap Feb 29",
      "Invalid non-leap 2025-02-29 is omitted without trailing separator"
    );
    assert.strictEqual(
      metas[3],
      "Older Reviewer · Feb 2024",
      "Valid leap-year date 2024-02-29 formats as Feb 2024"
    );
    assert.strictEqual(
      metas[4],
      "Undated Reviewer",
      "Undated review omits date separator and sorts after dated reviews"
    );

    const fullText = extractText(vdom);
    assert(!fullText.includes("2026-04-15"), "Raw ISO date must not leak into preview");
    assert(!fullText.includes("2024-02-29"), "Raw leap-day ISO date must not leak into preview");
    assert(!fullText.includes("2026-02-30"), "Invalid ISO date must not leak into preview");
    assert(
      !fullText.includes("Savanna replied:"),
      "Obsolete inline 'Savanna replied:' must not render"
    );

    const replyBoxes = findNodesByClass(cards[3], "cms-owner-reply");
    assert.strictEqual(replyBoxes.length, 1, "Owner reply container must render on replied review");
    const replyLabels = findNodesByClass(replyBoxes[0], "cms-owner-reply-label");
    assert.strictEqual(replyLabels.length, 1, "Owner reply must have block .cms-owner-reply-label");
    assert.strictEqual(replyLabels[0].type, "p", "Owner reply label must be a <p> element");
    assert.strictEqual(extractText(replyLabels[0]), "Reply from Savanna");
    const replyParagraphs = (replyBoxes[0].children || []).filter((c) => c && c.type === "p");
    assert.strictEqual(
      replyParagraphs.length,
      2,
      "Owner reply must render separate label and body <p> nodes"
    );
    assert.strictEqual(extractText(replyParagraphs[1]), "So glad it helped!");
  }
);

runTest(
  "ContentPreview omitted-flag defaults match all 30 boolean defaults in admin/config.yml",
  () => {
    const cfg = yaml.load(fs.readFileSync(path.join(__dirname, "../admin/config.yml"), "utf8"));
    const contentSingleton = (cfg.singletons || []).find((s) => s && s.name === "content");
    const siteField = (contentSingleton.fields || []).find((f) => f && f.name === "site");
    const schemaFlagFields = (siteField.fields || []).filter(
      (f) => f && (f.name.startsWith("enable") || f.name === "showLiveStock")
    );
    assert.strictEqual(
      schemaFlagFields.length,
      30,
      `Expected 30 boolean site flags in admin/config.yml, got ${schemaFlagFields.length}`
    );

    const vdomOmitted = new ContentPreview({ entry: { data: { site: {} } } }).render();
    schemaFlagFields.forEach((field) => {
      const expectedOn = field.default === true;
      const nodes = findNodesByProp(vdomOmitted, "data-flag-key", field.name);
      assert.strictEqual(
        nodes.length,
        1,
        `ContentPreview must render switch pill for '${field.name}' when omitted`
      );
      assert.strictEqual(
        nodes[0].props["data-flag-on"],
        expectedOn ? "true" : "false",
        `Omitted '${field.name}' must default to ${expectedOn} matching admin/config.yml`
      );
      const isMuted = String(nodes[0].props.className || "").includes("is-muted");
      assert.strictEqual(
        isMuted,
        !expectedOn,
        `Omitted '${field.name}' muted class must match default ${expectedOn}`
      );
    });
  }
);

runTest(
  "ReviewsPreview computes full-list stats past 40 reviews and renders singular/plural truncation note",
  () => {
    // 40 five-star newer reviews + 5 one-star older reviews => 205 / 45 = 4.555... => "4.6"
    const fortyFive = [];
    for (let i = 0; i < 40; i++) {
      const day = String((i % 28) + 1).padStart(2, "0");
      const month = i < 28 ? "04" : "03";
      fortyFive.push({
        name: `Newer ${i + 1}`,
        rating: 5,
        date: `2026-${month}-${day}`,
        text: "Five star review"
      });
    }
    for (let i = 0; i < 5; i++) {
      fortyFive.push({
        name: `Older ${i + 1}`,
        rating: 1,
        date: `2025-01-0${i + 1}`,
        text: "One star review"
      });
    }

    const vdom45 = new ReviewsPreview({ entry: { data: { reviews: fortyFive } } }).render();
    const pill45 = extractText(findNodesByClass(vdom45, "cms-stat-pill")[0]);
    assert(
      pill45.includes("4.6 average across 45 reviews"),
      `45-review stat pill must reflect full-list average and count, got: ${pill45}`
    );
    assert.strictEqual(
      findNodesByClass(vdom45, "cms-review-card").length,
      40,
      "45-review fixture must cap rendered cards at 40"
    );
    const notes45 = findNodesByClass(vdom45, "cms-review-archive-note");
    assert.strictEqual(notes45.length, 1, "45-review fixture must render truncation note");
    assert(
      extractText(notes45[0]).includes("+5 more reviews"),
      `45-review truncation note must include '+5 more reviews', got: ${extractText(notes45[0])}`
    );

    // 41 reviews => singular "+1 more review"
    const vdom41 = new ReviewsPreview({
      entry: { data: { reviews: fortyFive.slice(0, 41) } }
    }).render();
    const notes41 = findNodesByClass(vdom41, "cms-review-archive-note");
    assert.strictEqual(notes41.length, 1, "41-review fixture must render truncation note");
    assert(
      /\+1 more review(?!s)/.test(extractText(notes41[0])),
      `41-review truncation note must use singular 'review', got: ${extractText(notes41[0])}`
    );

    // 40 reviews => no truncation note
    const vdom40 = new ReviewsPreview({
      entry: { data: { reviews: fortyFive.slice(0, 40) } }
    }).render();
    assert.strictEqual(
      findNodesByClass(vdom40, "cms-review-archive-note").length,
      0,
      "40-review fixture must not render a truncation note"
    );
  }
);

runTest(
  "ContentPreview renders off-state status banner on Journal Page when enableJournal is false or omitted and hides it when true",
  () => {
    const journalCopy = {
      title: "Apothecary Journal",
      lede: "Stories from the kitchen.",
      backLabel: "← Back to Journal"
    };

    for (const [label, site] of [
      ["omitted", {}],
      ["false", { enableJournal: false }]
    ]) {
      const vdom = new ContentPreview({
        entry: { data: { site, journal: journalCopy } }
      }).render();
      const journalSections = findNodesByProp(vdom, "data-content-section", "journal");
      assert.strictEqual(
        journalSections.length,
        1,
        `ContentPreview must keep [data-content-section='journal'] when enableJournal is ${label}`
      );
      const banners = findNodesByClass(journalSections[0], "cms-banner-draft");
      assert.strictEqual(
        banners.length,
        1,
        `Journal Page card must show off-state .cms-banner-draft banner when enableJournal is ${label}`
      );
      assert.strictEqual(
        banners[0].props.role,
        "status",
        "Journal off-state banner must use role='status'"
      );
      assert(
        String(banners[0].props.className || "").includes("cms-banner-bar"),
        "Journal off-state banner must reuse .cms-banner-bar"
      );
      const bannerText = extractText(banners[0]);
      assert(
        bannerText.includes("Site · Show the Journal (blog)") &&
          bannerText.includes("RSS feed") &&
          !bannerText.includes("enableJournal") &&
          !bannerText.includes("content.json"),
        "Journal off-state banner must use plain-English on-screen labels without raw developer keys"
      );
    }

    const vdomOn = new ContentPreview({
      entry: { data: { site: { enableJournal: true }, journal: journalCopy } }
    }).render();
    const journalSectionsOn = findNodesByProp(vdomOn, "data-content-section", "journal");
    assert.strictEqual(
      journalSectionsOn.length,
      1,
      "ContentPreview must render [data-content-section='journal'] when enableJournal is true"
    );
    const bannersOn = findNodesByClass(journalSectionsOn[0], "cms-banner-draft");
    assert.strictEqual(
      bannersOn.length,
      0,
      "Journal Page card must omit off-state banner when enableJournal is true"
    );
  }
);

runTest(
  "ContentPreview renders home.discovery and home.quizBanner, defaults quiz flag on, warns cleanly when false, and ignores non-string/blank fields",
  () => {
    const discoveryCopy = {
      eyebrow: "Browse The Apothecary",
      title: "Shop by Category",
      text: "Jump straight to the shelf you need.",
      vibeScentLabel: "Browse by Vibe & Scent:"
    };
    const quizCopy = {
      eyebrow: "Apothecary Matchmaker",
      title: "Find Your Custom Self-Care Match",
      text: "Answer 4 quick questions to match you.",
      buttonText: "Take the Quiz"
    };

    for (const [label, site] of [
      ["omitted", {}],
      ["true", { enableApothecaryQuiz: true }]
    ]) {
      const vdom = new ContentPreview({
        entry: { data: { site, home: { discovery: discoveryCopy, quizBanner: quizCopy } } }
      }).render();
      const discCards = findNodesByProp(vdom, "data-content-card", "home-discovery");
      const quizCards = findNodesByProp(vdom, "data-content-card", "home-quiz-banner");
      assert.strictEqual(discCards.length, 1, `home-discovery must render when quiz is ${label}`);
      assert.strictEqual(quizCards.length, 1, `home-quiz-banner must render when quiz is ${label}`);
      const discText = extractText(discCards[0]);
      const quizText = extractText(quizCards[0]);
      for (const val of Object.values(discoveryCopy)) {
        assert(discText.includes(val), `home-discovery must include ${val}`);
      }
      for (const val of Object.values(quizCopy)) {
        assert(quizText.includes(val), `home-quiz-banner must include ${val}`);
      }
      assert.strictEqual(
        findNodesByClass(quizCards[0], "cms-banner-draft").length,
        0,
        `home-quiz-banner must omit off-state banner when enableApothecaryQuiz is ${label}`
      );
    }

    const vdomOff = new ContentPreview({
      entry: {
        data: {
          site: { enableApothecaryQuiz: false },
          home: { discovery: discoveryCopy, quizBanner: quizCopy }
        }
      }
    }).render();
    const quizOffCards = findNodesByProp(vdomOff, "data-content-card", "home-quiz-banner");
    assert.strictEqual(quizOffCards.length, 1, "home-quiz-banner stays visible when quiz is off");
    const draftBanners = findNodesByClass(quizOffCards[0], "cms-banner-draft");
    assert.strictEqual(draftBanners.length, 1, "home-quiz-banner renders off-state banner");
    assert.strictEqual(draftBanners[0].props.role, "status", "off-state banner uses role='status'");
    assert(
      String(draftBanners[0].props.className || "").includes("cms-banner-bar"),
      "off-state banner reuses .cms-banner-bar"
    );
    const bannerText = extractText(draftBanners[0]);
    assert(
      bannerText.includes("Shop · Show the product quiz") &&
        !bannerText.includes("enableApothecaryQuiz") &&
        !bannerText.includes("content.json"),
      "off-state banner uses plain-English label without raw developer keys"
    );

    // Non-string inputs and completely blank cards must be omitted cleanly
    const vdomBad = new ContentPreview({
      entry: {
        data: {
          site: {},
          home: {
            discovery: { eyebrow: 123, title: { bad: true }, text: ["x"], vibeScentLabel: "   " },
            quizBanner: { eyebrow: false, title: null, text: "  ", buttonText: {} }
          }
        }
      }
    }).render();
    assert.strictEqual(
      findNodesByProp(vdomBad, "data-content-card", "home-discovery").length,
      0,
      "Blank/non-string home.discovery skips card rendering"
    );
    assert.strictEqual(
      findNodesByProp(vdomBad, "data-content-card", "home-quiz-banner").length,
      0,
      "Blank/non-string home.quizBanner skips card rendering"
    );
  }
);

runTest(
  "StoreConfigPreview renders milestone SVG icons for all 4 config options and falls back to truck for unknown or prototype keys",
  () => {
    const configYml = yaml.load(
      fs.readFileSync(path.join(__dirname, "..", "admin", "config.yml"), "utf8")
    );
    const storeConfigFile = (configYml.singletons || []).find((s) => s.name === "storeConfig");
    assert(storeConfigFile, "storeConfig singleton must exist in admin/config.yml");
    const shopField = storeConfigFile.fields.find((f) => f.name === "shop");
    const milestonesField = shopField.fields.find((f) => f.name === "shippingMilestones");
    const iconField = milestonesField.fields.find((f) => f.name === "icon");
    const configIconKeys = iconField.options.map((o) => o.value).sort();
    const previewIconKeys = Object.keys(MILESTONE_ICON_SPECS).sort();

    assert.deepStrictEqual(
      previewIconKeys,
      ["gift", "heart", "sparkle", "truck"],
      "MILESTONE_ICON_SPECS must expose exactly truck, gift, sparkle, heart"
    );
    assert.deepStrictEqual(
      previewIconKeys,
      configIconKeys,
      "Preview MILESTONE_ICON_SPECS keys must match admin/config.yml shippingMilestones[].icon options"
    );

    const validMilestones = [
      { threshold: 30, reward: "Perk Truck", icon: "truck" },
      { threshold: 50, reward: "Perk Gift", icon: "gift" },
      { threshold: 70, reward: "Perk Sparkle", icon: "sparkle" },
      { threshold: 90, reward: "Perk Heart", icon: "heart" }
    ];
    const fallbackMilestones = [
      { threshold: 100, reward: "Perk Missing" },
      { threshold: 110, reward: "Perk Blank", icon: "   " },
      { threshold: 120, reward: "Perk Unknown", icon: "rocket" },
      { threshold: 130, reward: "Perk ToString", icon: "toString" },
      { threshold: 140, reward: "Perk Proto", icon: "__proto__" },
      { threshold: 150, reward: "Perk Constructor", icon: "constructor" }
    ];

    const assertMilestoneIcons = (milestonesInput, expectedIcons) => {
      const vdom = new StoreConfigPreview({
        entry: {
          data: {
            shop: {
              freeShippingThreshold: 30,
              freeGift: { threshold: 50, name: "Perk Gift" },
              shippingMilestones: milestonesInput
            }
          }
        }
      }).render();

      const items = findNodesByClass(vdom, "cms-milestone-item");
      assert.strictEqual(
        items.length,
        expectedIcons.length,
        "Expected milestone items must all render"
      );

      items.forEach((itemNode, idx) => {
        const svgs = findNodesByType(itemNode, "svg");
        assert.strictEqual(svgs.length, 1, `Milestone ${idx} must render exactly one inline <svg>`);
        assert.strictEqual(
          svgs[0].props["aria-hidden"],
          "true",
          `Milestone ${idx} <svg> must set aria-hidden="true"`
        );
        assert.strictEqual(
          svgs[0].props["data-milestone-icon"],
          expectedIcons[idx],
          `Milestone ${idx} should resolve icon '${expectedIcons[idx]}'`
        );
        assert(
          Array.isArray(svgs[0].children) && svgs[0].children.length > 0,
          `Milestone ${idx} <svg> must render vDOM shape children`
        );
        assert(
          !svgs[0].props.dangerouslySetInnerHTML,
          `Milestone ${idx} <svg> must never use dangerouslySetInnerHTML`
        );
      });
    };

    assertMilestoneIcons(validMilestones, ["truck", "gift", "sparkle", "heart"]);
    // Note: freeGift appends a synced gift tier when none is in fallbackMilestones
    assertMilestoneIcons(fallbackMilestones, [
      "truck",
      "truck",
      "truck",
      "truck",
      "truck",
      "truck",
      "gift"
    ]);
  }
);

runTest(
  "ContentPreview findUs card falls back to 'Find Me In Person' when eyebrow is blank and keeps custom eyebrow",
  () => {
    const blankEyebrowVdom = new ContentPreview({
      entry: {
        data: {
          home: {
            findUs: {
              eyebrow: "   ",
              title: "Popping Up In The Wild",
              text: "Catch my folding table at local markets."
            }
          }
        }
      }
    }).render();
    const blankCards = findNodesByClass(blankEyebrowVdom, "cms-mini-card");
    const blankFindUsCard = blankCards.find((c) =>
      extractText(c).includes("Popping Up In The Wild")
    );
    assert(blankFindUsCard, "findUs mini card must render when title is present");
    const blankMeta = findNodesByClass(blankFindUsCard, "cms-mini-card-meta")[0];
    assert.strictEqual(
      extractText(blankMeta),
      "Find Me In Person",
      "Blank findUs.eyebrow must fall back to 'Find Me In Person'"
    );

    const customEyebrowVdom = new ContentPreview({
      entry: {
        data: {
          home: {
            findUs: {
              eyebrow: "Catch Me Locally",
              title: "Popping Up In The Wild",
              text: "Catch my folding table at local markets."
            }
          }
        }
      }
    }).render();
    const customCards = findNodesByClass(customEyebrowVdom, "cms-mini-card");
    const customFindUsCard = customCards.find((c) =>
      extractText(c).includes("Popping Up In The Wild")
    );
    assert(customFindUsCard, "findUs mini card must render with custom eyebrow");
    const customMeta = findNodesByClass(customFindUsCard, "cms-mini-card-meta")[0];
    assert.strictEqual(
      extractText(customMeta),
      "Catch Me Locally",
      "Populated findUs.eyebrow must override the fallback label"
    );
  }
);

runTest(
  "WholesalePreview renders all editable wholesale.json fields, resolves product names/MSRP, and handles empty data safely",
  () => {
    assert.strictEqual(
      ALL_PREVIEWS.wholesale,
      WholesalePreview,
      "ALL_PREVIEWS must register WholesalePreview under wholesale"
    );
    resetCatalogData();
    setCatalogData({
      products: [
        { id: "frankincense-salve", name: "Y'all Heal Now Salve", price: 20 },
        { id: "backroad-soak", name: "Backroad Recovery Soak", price: 16 }
      ]
    });
    const sample = {
      eyebrow: "Stockist Partnership",
      heroTitle: "Stock Y'allternative Living in Your Shop",
      heroIntro: "Small-batch botanical salves and soaks from Landrum, SC.",
      termsTitle: "Wholesale Program Terms",
      openingMinimum: "$200",
      reorderMinimum: "$100",
      wholesaleMargin: "50% off MSRP",
      marginTiers: [
        { tier: "$200–$400", margin: "50% off MSRP" },
        { tier: "$750+", margin: "52% off MSRP + complimentary testers" }
      ],
      leadTime: "5 to 7 business days",
      testerPolicy: "1 free tester per 6-unit case",
      shippingTerms: "Orders ship from Landrum, SC via UPS Ground or USPS Priority.",
      responseTime: "Replies within two business days.",
      wholesaleEmail: "wholesale@yallternativeliving.com",
      bestsellersEyebrow: "Shelf Staples",
      bestsellersTitle: "Wholesale-Ready Bestsellers",
      featuredProducts: [
        { id: "frankincense-salve", casePack: "6-pack" },
        { id: "unknown-sku", casePack: "12-pack" }
      ],
      formEyebrow: "New Account Inquiry",
      formTitle: "Apply for a Stockist Account",
      formIntro: "Share a few details about your shop below.",
      supportEyebrow: "Apothecary Desk",
      supportTitle: "Direct Wholesale Support",
      supportIntro: "The Landrum studio handles all stockist accounts in-house."
    };
    const vdom = new WholesalePreview({ entry: { data: sample } }).render();
    const text = extractText(vdom);
    for (const expected of [
      sample.eyebrow,
      sample.heroTitle,
      sample.heroIntro,
      sample.termsTitle,
      sample.openingMinimum,
      sample.reorderMinimum,
      sample.wholesaleMargin,
      "$200–$400",
      "$750+",
      "52% off MSRP + complimentary testers",
      sample.leadTime,
      sample.testerPolicy,
      sample.shippingTerms,
      sample.responseTime,
      sample.wholesaleEmail,
      sample.bestsellersEyebrow,
      sample.bestsellersTitle,
      "Y'all Heal Now Salve",
      "MSRP $20",
      "6-pack",
      "unknown-sku",
      "12-pack",
      sample.formEyebrow,
      sample.formTitle,
      sample.formIntro,
      sample.supportEyebrow,
      sample.supportTitle,
      sample.supportIntro
    ]) {
      assert(text.includes(expected), `WholesalePreview must render "${expected}"`);
    }

    const emptyVdom = new WholesalePreview({ entry: { data: {} } }).render();
    const emptyText = extractText(emptyVdom);
    assert(
      emptyText.includes("No wholesale terms configured yet."),
      "WholesalePreview must render empty terms note"
    );
    assert(
      emptyText.includes("No featured wholesale SKUs selected yet."),
      "WholesalePreview must render empty featured SKUs note"
    );
    resetCatalogData();
  }
);

runTest(
  "ReviewsPreview renders .review-card-attrs and .review-attr-badge for skinType and scentFeel with plain-text escaping",
  () => {
    resetCatalogData();
    const xssSkin = '<img src=x onerror="alert(1)">';
    const xssScent = "<script>alert(2)</script>";
    const reviews = [
      {
        name: "BothAttrs",
        rating: 5,
        text: "Great salve.",
        skinType: "Dry & Sensitive",
        scentFeel: "Earthy & Subtle"
      },
      {
        name: "SkinOnly",
        rating: 5,
        text: "Super soothing.",
        skinType: "Eczema-Prone",
        scentFeel: "   "
      },
      {
        name: "ScentOnly",
        rating: 4,
        text: "Smells amazing.",
        skinType: "",
        scentFeel: "Warm & Woodsy"
      },
      {
        name: "OmittedAttrs",
        rating: 5,
        text: "No attributes here.",
        skinType: "   ",
        scentFeel: ""
      },
      {
        name: "EscapedAttrs",
        rating: 5,
        text: "XSS attempt.",
        skinType: xssSkin,
        scentFeel: xssScent
      }
    ];

    const vdom = new ReviewsPreview({ entry: { data: { reviews } } }).render();
    const cards = findNodesByClass(vdom, "cms-review-card");
    assert.strictEqual(cards.length, 5, "All 5 review cards must render");

    // Card 0: both badges between .cms-review-head and .cms-review-quote
    const card0Children = cards[0].children.filter(Boolean);
    const headIdx = card0Children.findIndex((c) =>
      ((c.props && c.props.className) || "").split(" ").includes("cms-review-head")
    );
    const attrsIdx = card0Children.findIndex((c) =>
      ((c.props && c.props.className) || "").split(" ").includes("review-card-attrs")
    );
    const quoteIdx = card0Children.findIndex((c) =>
      ((c.props && c.props.className) || "").split(" ").includes("cms-review-quote")
    );
    assert(
      headIdx >= 0 && attrsIdx === headIdx + 1 && quoteIdx === attrsIdx + 1,
      ".review-card-attrs must sit directly below .cms-review-head and above .cms-review-quote"
    );
    const card0Badges = findNodesByClass(cards[0], "review-attr-badge");
    assert.strictEqual(card0Badges.length, 2, "Card 0 must render 2 attribute badges");
    assert.strictEqual(extractText(card0Badges[0]), "Skin: Dry & Sensitive");
    assert.strictEqual(extractText(card0Badges[1]), "Scent: Earthy & Subtle");

    // Card 1: skin-only
    assert.strictEqual(findNodesByClass(cards[1], "review-card-attrs").length, 1);
    const card1Badges = findNodesByClass(cards[1], "review-attr-badge");
    assert.strictEqual(card1Badges.length, 1, "Card 1 must render only Skin badge");
    assert.strictEqual(extractText(card1Badges[0]), "Skin: Eczema-Prone");

    // Card 2: scent-only
    assert.strictEqual(findNodesByClass(cards[2], "review-card-attrs").length, 1);
    const card2Badges = findNodesByClass(cards[2], "review-attr-badge");
    assert.strictEqual(card2Badges.length, 1, "Card 2 must render only Scent badge");
    assert.strictEqual(extractText(card2Badges[0]), "Scent: Warm & Woodsy");

    // Card 3: omitted / whitespace-only
    assert.strictEqual(
      findNodesByClass(cards[3], "review-card-attrs").length,
      0,
      "Card 3 must omit .review-card-attrs when both values are empty/whitespace"
    );
    assert.strictEqual(findNodesByClass(cards[3], "review-attr-badge").length, 0);

    // Card 4: plain-text escaping (no dangerouslySetInnerHTML)
    const card4Badges = findNodesByClass(cards[4], "review-attr-badge");
    assert.strictEqual(card4Badges.length, 2);
    card4Badges.forEach((badge) => {
      assert.strictEqual(badge.type, "span");
      assert.strictEqual(
        badge.props && badge.props.dangerouslySetInnerHTML,
        undefined,
        "Attribute badge must render via plain React text children"
      );
    });
    assert.strictEqual(extractText(card4Badges[0]), "Skin: " + xssSkin);
    assert.strictEqual(extractText(card4Badges[1]), "Scent: " + xssScent);
  }
);

runTest(
  "ProductPreview renders .card-rating-row and .card-intensity-badge across rating/intensity combinations and fallback",
  () => {
    resetCatalogData();

    // 1. Rating + scentProfile.intensity
    const vdomBoth = new ProductPreview({
      entry: {
        data: {
          id: "both-salve",
          name: "Both Salve",
          category: "salves",
          price: 18,
          rating: { value: 4.8, count: 9 },
          scentProfile: { intensity: "Medium" }
        }
      }
    }).render();
    const bothRows = findNodesByClass(vdomBoth, "card-rating-row");
    assert.strictEqual(bothRows.length, 1, "Rating + intensity must render .card-rating-row");
    assert.strictEqual(findNodesByClass(bothRows[0], "card-rating").length, 1);
    const bothBadges = findNodesByClass(bothRows[0], "card-intensity-badge");
    assert.strictEqual(bothBadges.length, 1);
    assert.strictEqual(bothBadges[0].props["data-intensity"], "Medium");
    assert.strictEqual(extractText(bothBadges[0]), "Scent: Medium");

    // 2. Intensity-only (e.g. Unscented without rating)
    const vdomIntensityOnly = new ProductPreview({
      entry: {
        data: {
          id: "unscented-balm",
          name: "Unscented Balm",
          category: "salves",
          price: 16,
          scentProfile: { intensity: "Unscented" }
        }
      }
    }).render();
    const intensityOnlyRows = findNodesByClass(vdomIntensityOnly, "card-rating-row");
    assert.strictEqual(
      intensityOnlyRows.length,
      1,
      "Intensity-only product must still render .card-rating-row"
    );
    assert.strictEqual(findNodesByClass(intensityOnlyRows[0], "card-rating").length, 0);
    const unscentedBadges = findNodesByClass(intensityOnlyRows[0], "card-intensity-badge");
    assert.strictEqual(unscentedBadges.length, 1);
    assert.strictEqual(unscentedBadges[0].props["data-intensity"], "Unscented");
    assert.strictEqual(extractText(unscentedBadges[0]), "Scent: Unscented");

    // 3. Rating-only
    const vdomRatingOnly = new ProductPreview({
      entry: {
        data: {
          id: "rated-only",
          name: "Rated Only",
          category: "salves",
          price: 15,
          rating: { value: 5, count: 3 }
        }
      }
    }).render();
    const ratingOnlyRows = findNodesByClass(vdomRatingOnly, "card-rating-row");
    assert.strictEqual(ratingOnlyRows.length, 1);
    assert.strictEqual(findNodesByClass(ratingOnlyRows[0], "card-rating").length, 1);
    assert.strictEqual(findNodesByClass(ratingOnlyRows[0], "card-intensity-badge").length, 0);

    // 4. Neither rating nor intensity (including whitespace-only intensity)
    const vdomNeither = new ProductPreview({
      entry: {
        data: {
          id: "plain-item",
          name: "Plain Item",
          category: "apparel",
          price: 25,
          scentProfile: { intensity: "   " },
          intensity: " "
        }
      }
    }).render();
    assert.strictEqual(
      findNodesByClass(vdomNeither, "card-rating-row").length,
      0,
      "Product with neither rating nor non-empty intensity must omit .card-rating-row"
    );

    // 5. Top-level data.intensity fallback
    const vdomFallback = new ProductPreview({
      entry: {
        data: {
          id: "fallback-oil",
          name: "Fallback Oil",
          category: "body",
          price: 22,
          intensity: "Bold"
        }
      }
    }).render();
    const fallbackRows = findNodesByClass(vdomFallback, "card-rating-row");
    assert.strictEqual(
      fallbackRows.length,
      1,
      "Top-level intensity fallback must render .card-rating-row"
    );
    const fallbackBadges = findNodesByClass(fallbackRows[0], "card-intensity-badge");
    assert.strictEqual(fallbackBadges.length, 1);
    assert.strictEqual(fallbackBadges[0].props["data-intensity"], "Bold");
    assert.strictEqual(extractText(fallbackBadges[0]), "Scent: Bold");
  }
);

runTest(
  "WholesalePreview subscribes to async catalog updates, replaces raw slugs with product names/MSRP, and renders sanitized product photos",
  () => {
    resetCatalogData();
    const sample = {
      bestsellersEyebrow: "Shelf Staples",
      bestsellersTitle: "Wholesale-Ready Bestsellers",
      featuredProducts: [
        { id: "frankincense-salve", casePack: "6-pack" },
        { id: "backroad-soak", casePack: "12-pack" },
        { id: "unknown-sku", casePack: "6-pack" }
      ]
    };

    const inst = new WholesalePreview({ entry: { data: sample } });
    let setStateCalls = 0;
    const origSetState = inst.setState.bind(inst);
    inst.setState = function (patch) {
      setStateCalls++;
      return origSetState(patch);
    };

    // Initial render before async catalog load: raw IDs and placeholder images
    const initialVdom = inst.render();
    const initialText = extractText(initialVdom);
    assert(
      initialText.includes("frankincense-salve") && initialText.includes("backroad-soak"),
      "Initial render before catalog load should fall back to raw product IDs"
    );
    const initialImgs = findNodesByType(initialVdom, "img");
    assert.strictEqual(initialImgs.length, 3, "Initial render must include 3 SKU img elements");
    for (const img of initialImgs) {
      assert.strictEqual(
        img.props.src,
        "/assets/img/placeholder-coming-soon-1200.png",
        "Unloaded catalog SKUs must use the sanitized placeholder image"
      );
    }

    assert.strictEqual(
      typeof inst.componentDidMount,
      "function",
      "WholesalePreview must attach componentDidMount via subscribeCatalog: true"
    );
    assert.strictEqual(
      typeof inst.componentWillUnmount,
      "function",
      "WholesalePreview must attach componentWillUnmount via subscribeCatalog: true"
    );

    inst.componentDidMount();
    setCatalogData({
      products: [
        {
          id: "frankincense-salve",
          name: "Y'all Heal Now Salve",
          price: 20,
          image: "assets/img/frankincense-salve.jpg"
        },
        {
          id: "backroad-soak",
          name: "Backroad Recovery Soak",
          price: 16,
          image: "javascript:alert(1)"
        }
      ]
    });

    assert(
      setStateCalls >= 1,
      "Async setCatalogData after componentDidMount must trigger setState on WholesalePreview"
    );

    const updatedVdom = inst.render();
    const updatedText = extractText(updatedVdom);
    assert(
      !updatedText.includes("frankincense-salve"),
      "Known SKU raw slug frankincense-salve must disappear after catalog sync"
    );
    assert(
      !updatedText.includes("backroad-soak"),
      "Known SKU raw slug backroad-soak must disappear after catalog sync"
    );
    assert(updatedText.includes("Y'all Heal Now Salve"), "Synced product name must appear");
    assert(updatedText.includes("MSRP $20"), "Synced product MSRP must appear");
    assert(
      updatedText.includes("Backroad Recovery Soak"),
      "Second synced product name must appear"
    );
    assert(updatedText.includes("MSRP $16"), "Second synced product MSRP must appear");
    assert(updatedText.includes("unknown-sku"), "Unknown SKU must keep raw ID fallback");

    const cards = findNodesByClass(updatedVdom, "cms-wholesale-sku-card");
    assert.strictEqual(cards.length, 3, "Must render 3 .cms-wholesale-sku-card elements");

    const updatedImgs = findNodesByType(updatedVdom, "img");
    assert.strictEqual(updatedImgs.length, 3, "Must render 3 product <img> elements");
    assert.strictEqual(
      updatedImgs[0].props.src,
      "/assets/img/frankincense-salve.jpg",
      "Known product image must resolve with leading slash"
    );
    assert.strictEqual(
      updatedImgs[0].props.alt,
      "Y'all Heal Now Salve",
      "Known product image alt must match product name"
    );
    assert.strictEqual(
      updatedImgs[1].props.src,
      "/assets/img/placeholder-coming-soon-1200.png",
      "Unsafe javascript: image URL must be sanitized to placeholder"
    );
    assert.strictEqual(
      updatedImgs[1].props.alt,
      "Backroad Recovery Soak",
      "Second product image alt must match product name"
    );
    assert.strictEqual(
      updatedImgs[2].props.src,
      "/assets/img/placeholder-coming-soon-1200.png",
      "Unknown SKU must fall back to placeholder image"
    );
    assert.strictEqual(
      updatedImgs[2].props.alt,
      "unknown-sku",
      "Unknown SKU image alt must match fallback ID"
    );

    const callsBeforeUnmount = setStateCalls;
    inst.componentWillUnmount();
    setCatalogData({ products: [] });
    assert.strictEqual(
      setStateCalls,
      callsBeforeUnmount,
      "componentWillUnmount must unsubscribe WholesalePreview from future catalog updates"
    );
    resetCatalogData();
  }
);

runTest(
  "WholesalePreview renders additionalTerms, sanitized portalUrl CTA, retailChannels, formSubmitLabel, and paused banner",
  () => {
    const activeVdom = new WholesalePreview({
      entry: {
        data: {
          openingMinimum: "$250",
          additionalTerms: [{ label: "Payment Terms", value: "Net 30 after 3 orders" }],
          portalLabel: "Order on Faire Direct",
          portalUrl: "https://faire.com/direct/yallternative",
          acceptingInquiries: true,
          retailChannels: ["Boutique", "Apothecary"],
          formSubmitLabel: "Send Stockist Application"
        }
      }
    }).render();
    const activeText = extractText(activeVdom);
    assert(activeText.includes("Payment Terms"), "additionalTerms label must render");
    assert(activeText.includes("Net 30 after 3 orders"), "additionalTerms value must render");
    assert(activeText.includes("Order on Faire Direct"), "valid https portalLabel must render");
    assert(activeText.includes("Boutique · Apothecary"), "retailChannels summary must render");
    assert(activeText.includes("Send Stockist Application"), "formSubmitLabel must render");
    assert.strictEqual(
      findNodesByClass(activeVdom, "cms-wholesale-paused-banner").length,
      0,
      "Paused banner must not render when acceptingInquiries is true"
    );

    const pausedHostileVdom = new WholesalePreview({
      entry: {
        data: {
          portalLabel: "Bad Link",
          portalUrl: "javascript:alert(1)",
          acceptingInquiries: false,
          pausedTitle: "Books Paused for Pride",
          pausedMessage: "Back open next month."
        }
      }
    }).render();
    assert.strictEqual(
      findNodesByClass(pausedHostileVdom, "cms-wholesale-portal-cta").length,
      0,
      "javascript: portalUrl must be stripped from WholesalePreview"
    );
    const pausedBanners = findNodesByClass(pausedHostileVdom, "cms-wholesale-paused-banner");
    assert.strictEqual(pausedBanners.length, 1, "Paused banner must render when paused");
    const pausedText = extractText(pausedBanners[0]);
    assert(pausedText.includes("Books Paused for Pride"), "Custom pausedTitle must render");
    assert(pausedText.includes("Back open next month."), "Custom pausedMessage must render");
  }
);

runTest(
  "ContentPreview renders site.welcomeOffer triggers, label fallbacks, blank announcement omission, and hidden state",
  () => {
    // 1. Enabled with custom whitespace-padded labels
    const customVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            announcement: { enabled: true, text: "Free shipping over $40" },
            welcomeOffer: {
              enabled: true,
              announcementLabel: "  Claim 10% Off  ",
              pillLabel: "  Save 10%  "
            }
          }
        }
      }
    }).render();
    const banner = findNodesByClass(customVdom, "cms-banner-announcement")[0];
    assert(banner, "Announcement banner must render when announcement.enabled is true");
    const bannerBtns = findNodesByClass(banner, "announcement-welcome-btn");
    assert.strictEqual(
      bannerBtns.length,
      1,
      "Enabled welcomeOffer must append .announcement-welcome-btn inside .cms-banner-announcement"
    );
    assert.strictEqual(
      extractText(bannerBtns[0]).trim(),
      "Claim 10% Off",
      "announcementLabel must be trimmed"
    );
    const pills = findNodesByClass(customVdom, "yl-welcome-pill");
    assert.strictEqual(pills.length, 1, "Enabled welcomeOffer must render inline .yl-welcome-pill");
    const triggers = findNodesByClass(pills[0], "yl-welcome-pill-trigger");
    const dismisses = findNodesByClass(pills[0], "yl-welcome-pill-dismiss");
    assert.strictEqual(triggers.length, 1, "Pill must render .yl-welcome-pill-trigger");
    assert.strictEqual(dismisses.length, 1, "Pill must render .yl-welcome-pill-dismiss");
    assert.strictEqual(extractText(triggers[0]).trim(), "Save 10%", "pillLabel must be trimmed");

    // 2. Enabled with omitted labels -> both fall back to "Get 10% Off"
    const defaultLabelsVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            announcement: { enabled: true, text: "Shop news" },
            welcomeOffer: { enabled: true }
          }
        }
      }
    }).render();
    assert.strictEqual(
      extractText(findNodesByClass(defaultLabelsVdom, "announcement-welcome-btn")[0]).trim(),
      "Get 10% Off",
      "Omitted announcementLabel must fall back to 'Get 10% Off'"
    );
    assert.strictEqual(
      extractText(findNodesByClass(defaultLabelsVdom, "yl-welcome-pill-trigger")[0]).trim(),
      "Get 10% Off",
      "Omitted pillLabel must fall back to 'Get 10% Off'"
    );

    // 3. Blank announcementLabel omits banner button; blank pillLabel falls back to "Get 10% Off"
    for (const blankVal of ["", "   "]) {
      const blankVdom = new ContentPreview({
        entry: {
          data: {
            site: {
              announcement: { enabled: true, text: "Shop news" },
              welcomeOffer: {
                enabled: true,
                announcementLabel: blankVal,
                pillLabel: blankVal
              }
            }
          }
        }
      }).render();
      assert.strictEqual(
        findNodesByClass(blankVdom, "announcement-welcome-btn").length,
        0,
        `Blank announcementLabel (${JSON.stringify(blankVal)}) must omit .announcement-welcome-btn`
      );
      assert.strictEqual(
        extractText(findNodesByClass(blankVdom, "yl-welcome-pill-trigger")[0]).trim(),
        "Get 10% Off",
        `Blank pillLabel (${JSON.stringify(blankVal)}) must fall back to 'Get 10% Off'`
      );
    }

    // 4. announcement.enabled === false + welcomeOffer.enabled === true -> hide banner, show pill
    const noBannerVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            announcement: { enabled: false, text: "Hidden banner" },
            welcomeOffer: { enabled: true, pillLabel: "First Order 10%" }
          }
        }
      }
    }).render();
    assert.strictEqual(
      findNodesByClass(noBannerVdom, "cms-banner-announcement").length,
      0,
      "Disabled announcement must hide .cms-banner-announcement"
    );
    assert.strictEqual(
      findNodesByClass(noBannerVdom, "announcement-welcome-btn").length,
      0,
      "Disabled announcement must not render .announcement-welcome-btn"
    );
    assert.strictEqual(
      extractText(findNodesByClass(noBannerVdom, "yl-welcome-pill-trigger")[0]).trim(),
      "First Order 10%",
      "Enabled welcomeOffer must still render inline .yl-welcome-pill when announcement is off"
    );

    // 5. welcomeOffer.enabled === false -> hide both triggers and show muted note
    const disabledVdom = new ContentPreview({
      entry: {
        data: {
          site: {
            announcement: { enabled: true, text: "Shop news" },
            welcomeOffer: {
              enabled: false,
              announcementLabel: "Hidden Btn",
              pillLabel: "Hidden Pill"
            }
          }
        }
      }
    }).render();
    assert.strictEqual(
      findNodesByClass(disabledVdom, "announcement-welcome-btn").length,
      0,
      "Disabled welcomeOffer must hide .announcement-welcome-btn"
    );
    assert.strictEqual(
      findNodesByClass(disabledVdom, "yl-welcome-pill").length,
      0,
      "Disabled welcomeOffer must hide .yl-welcome-pill"
    );
    const hiddenNotes = findNodesByProp(disabledVdom, "data-welcome-offer-state", "hidden");
    assert.strictEqual(hiddenNotes.length, 1, "Disabled welcomeOffer must render muted note");
    assert(
      String(hiddenNotes[0].props.className || "").includes("cms-muted-note"),
      "Hidden welcomeOffer note must use .cms-muted-note"
    );
  }
);

runTest(
  "ContentPreview site.welcomeOffer resists omitted, malformed, and non-string fuzz inputs",
  () => {
    const malformedOffers = [
      undefined,
      null,
      "true",
      123,
      ["enabled"],
      {},
      { enabled: "true", announcementLabel: "Sneaky", pillLabel: "Sneaky" },
      { enabled: 1, announcementLabel: "Sneaky", pillLabel: "Sneaky" }
    ];
    for (const badOffer of malformedOffers) {
      const vdom = new ContentPreview({
        entry: {
          data: {
            site: {
              announcement: { enabled: true, text: "Fuzz banner" },
              welcomeOffer: badOffer
            }
          }
        }
      }).render();
      assert.strictEqual(
        findNodesByClass(vdom, "announcement-welcome-btn").length,
        0,
        `Non-true welcomeOffer (${JSON.stringify(badOffer)}) must hide .announcement-welcome-btn`
      );
      assert.strictEqual(
        findNodesByClass(vdom, "yl-welcome-pill").length,
        0,
        `Non-true welcomeOffer (${JSON.stringify(badOffer)}) must hide .yl-welcome-pill`
      );
      assert.strictEqual(
        findNodesByProp(vdom, "data-welcome-offer-state", "hidden").length,
        1,
        `Non-true welcomeOffer (${JSON.stringify(badOffer)}) must show muted hidden note`
      );
    }

    const nonStringLabels = [null, 42, true, { evil: "obj" }, ["arr"]];
    for (const badLabel of nonStringLabels) {
      const vdom = new ContentPreview({
        entry: {
          data: {
            site: {
              announcement: { enabled: true, text: "Fuzz labels" },
              welcomeOffer: {
                enabled: true,
                announcementLabel: badLabel,
                pillLabel: badLabel
              }
            }
          }
        }
      }).render();
      const text = extractText(vdom);
      assert(!text.includes("[object Object]"), "Non-string fuzz labels must not render objects");
      assert.strictEqual(
        extractText(findNodesByClass(vdom, "announcement-welcome-btn")[0]).trim(),
        "Get 10% Off",
        `Non-string announcementLabel (${JSON.stringify(badLabel)}) must fall back to 'Get 10% Off'`
      );
      assert.strictEqual(
        extractText(findNodesByClass(vdom, "yl-welcome-pill-trigger")[0]).trim(),
        "Get 10% Off",
        `Non-string pillLabel (${JSON.stringify(badLabel)}) must fall back to 'Get 10% Off'`
      );
    }
  }
);

console.log("\nSubscribe & Save 10% ProductPreview Block:");

runTest(
  "ProductPreview renders Subscribe & Save 10% preview for all 4 eligible categories including whitespace/case",
  () => {
    const eligibleInputs = [
      { category: "salves", price: 20, expectedOnce: "$20.00", expectedSub: "$18.00" },
      { category: "  SOAKS  ", price: 16, expectedOnce: "$16.00", expectedSub: "$14.40" },
      { category: "Body", price: 24.5, expectedOnce: "$24.50", expectedSub: "$22.05" },
      { category: "ritual", price: 32, expectedOnce: "$32.00", expectedSub: "$28.80" }
    ];
    for (const tc of eligibleInputs) {
      const vdom = new ProductPreview({
        entry: {
          data: {
            id: "test-" + tc.category.trim().toLowerCase(),
            name: "Eligible Item",
            category: tc.category,
            price: tc.price
          }
        }
      }).render();

      // Opens .cms-pdp-details even when no other PDP detail fields exist
      const pdpDetails = findNodesByClass(vdom, "cms-pdp-details");
      assert.strictEqual(
        pdpDetails.length,
        1,
        `Eligible category ${tc.category} with no other PDP fields must open .cms-pdp-details`
      );
      const subBlocks = findNodesByClass(vdom, "cms-pdp-subscribe-box");
      assert.strictEqual(subBlocks.length, 1, `Expected 1 subscribe box for ${tc.category}`);
      // Non-interactive: no <input>, <select>, or <button> inside the preview block
      assert.strictEqual(findNodesByType(subBlocks[0], "input").length, 0);
      assert.strictEqual(findNodesByType(subBlocks[0], "select").length, 0);
      assert.strictEqual(findNodesByType(subBlocks[0], "button").length, 0);

      const onceNode = findNodesByProp(subBlocks[0], "data-subscribe-role", "once-price")[0];
      const discNode = findNodesByProp(subBlocks[0], "data-subscribe-role", "discount-price")[0];
      assert.strictEqual(extractText(onceNode).trim(), tc.expectedOnce);
      assert.strictEqual(extractText(discNode).trim(), tc.expectedSub);

      const cadences = findNodesByClass(subBlocks[0], "cms-pdp-subscribe-cadence").map((n) =>
        extractText(n).trim()
      );
      assert.deepStrictEqual(cadences, ["Every 30 days", "Every 60 days", "Every 90 days"]);
      assert(
        extractText(subBlocks[0]).includes("Skip, pause, or cancel anytime."),
        "Subscribe note copy must render"
      );
    }
  }
);

runTest(
  "ProductPreview recalculates Subscribe & Save 10% price when switching variants with priceDelta",
  () => {
    const inst = new ProductPreview({
      entry: {
        data: {
          id: "sleep-salve",
          name: "Hush Y'all Sleep Salve",
          category: "salves",
          price: 18,
          variants: {
            name: "Size",
            options: [
              { label: "2 oz", priceDelta: 0, stock: 5 },
              { label: "4 oz", priceDelta: 12, stock: 5 }
            ]
          }
        }
      }
    });

    const vdomDefault = inst.render();
    const boxDefault = findNodesByClass(vdomDefault, "cms-pdp-subscribe-box")[0];
    assert.strictEqual(
      extractText(findNodesByProp(boxDefault, "data-subscribe-role", "once-price")[0]).trim(),
      "$18.00"
    );
    assert.strictEqual(
      extractText(findNodesByProp(boxDefault, "data-subscribe-role", "discount-price")[0]).trim(),
      "$16.20"
    );

    // Switch to 4 oz (+$12 => $30.00 one-time, $27.00 subscribe)
    inst.setState({ selectedVariantIndex: 1 });
    const vdomLarge = inst.render();
    const boxLarge = findNodesByClass(vdomLarge, "cms-pdp-subscribe-box")[0];
    assert.strictEqual(
      extractText(findNodesByProp(boxLarge, "data-subscribe-role", "once-price")[0]).trim(),
      "$30.00"
    );
    assert.strictEqual(
      extractText(findNodesByProp(boxLarge, "data-subscribe-role", "discount-price")[0]).trim(),
      "$27.00"
    );
  }
);

runTest(
  "ProductPreview enforces $0.50 floor on Subscribe & Save 10% for $0, sub-dollar, and negative prices",
  () => {
    for (const rawPrice of [0, -15, 0.4, 0.55, NaN, Infinity]) {
      const vdom = new ProductPreview({
        entry: {
          data: {
            id: "floor-test-salve",
            name: "Floor Test Salve",
            category: "salves",
            price: rawPrice
          }
        }
      }).render();
      const box = findNodesByClass(vdom, "cms-pdp-subscribe-box")[0];
      assert(box, `Expected subscribe box for price=${String(rawPrice)}`);
      assert.strictEqual(
        extractText(findNodesByProp(box, "data-subscribe-role", "discount-price")[0]).trim(),
        "$0.50",
        `Discounted price must clamp to $0.50 for raw price=${String(rawPrice)}`
      );
    }
  }
);

runTest(
  "ProductPreview omits Subscribe & Save 10% for ineligible categories, gift cards, comingSoon, sold-out, and hostile inputs",
  () => {
    const excludedCases = [
      { label: "apparel category", data: { id: "tee", category: "apparel", price: 28 } },
      { label: "potions category", data: { id: "mug", category: "potions", price: 18 } },
      { label: "bundles category", data: { id: "duo", category: "bundles", price: 36 } },
      {
        label: "gift card by id",
        data: { id: "yallternative-gift-card", category: "salves", price: 25 }
      },
      {
        label: "gift card by slug",
        data: { id: "custom-id", slug: "yallternative-gift-card", category: "salves", price: 25 }
      },
      {
        label: "comingSoon item",
        data: { id: "future-salve", category: "salves", price: 22, comingSoon: true }
      },
      {
        label: "sold-out item (stock 0)",
        data: { id: "empty-salve", category: "salves", price: 22, stock: 0 }
      },
      {
        label: "sold-out variants",
        data: {
          id: "empty-variants",
          category: "soaks",
          price: 16,
          variants: {
            name: "Size",
            options: [{ label: "8 oz", stock: 0 }]
          }
        }
      },
      {
        label: "prototype pollution category toString",
        data: { id: "proto-1", category: "toString", price: 20 }
      },
      {
        label: "prototype pollution category __proto__",
        data: { id: "proto-2", category: "__proto__", price: 20 }
      },
      {
        label: "prototype pollution category constructor",
        data: { id: "proto-3", category: "constructor", price: 20 }
      },
      {
        label: "object category",
        data: { id: "obj-cat", category: { toString: () => "salves" }, price: 20 }
      },
      {
        label: "array category",
        data: { id: "arr-cat", category: ["salves"], price: 20 }
      }
    ];

    for (const tc of excludedCases) {
      const vdom = new ProductPreview({
        entry: {
          data: Object.assign({ name: "Excluded Test" }, tc.data)
        }
      }).render();
      assert.strictEqual(
        findNodesByClass(vdom, "cms-pdp-subscribe-box").length,
        0,
        `Subscribe & Save block must be omitted for ${tc.label}`
      );
      const text = extractText(vdom);
      assert(
        !text.includes("[object Object]") && !text.includes("[Function"),
        `Hostile input (${tc.label}) must not leak raw objects/functions`
      );
    }
  }
);

(async () => {
  for (const t of asyncTests) {
    try {
      await t.fn();
      passed++;
      console.log(`  ✓ ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`  ✗ ${t.name}`);
      console.error(`    ${err.message}`);
    }
  }

  console.log(`\nRed-Team Test Summary: ${passed} passed, ${failed} failed.\n`);

  if (failed > 0) {
    process.exit(1);
  }
})();
