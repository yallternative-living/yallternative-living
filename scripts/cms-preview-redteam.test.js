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
  SocialFeedPreview,
  ALL_PREVIEWS,
  sanitizeImageUrl,
  setCatalogData,
  resetCatalogData
} = require("../admin/preview-templates.js");

let passed = 0;
let failed = 0;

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
  const badges = findNodesByClass(vdom, "sold-out");
  assert.strictEqual(badges.length, 1, "Negative stock must trigger Sold Out badge");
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
  const dots = findNodesByClass(vdom, "card-gallery-dot");
  assert.strictEqual(dots.length, 8, "Gallery dots must be capped at 8 to prevent DOM overflow");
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
  const select = findNodesByType(vdom, "select");
  assert.strictEqual(select.length, 1, "Select element must render");
  const options = findNodesByType(vdom, "option");
  assert.strictEqual(options.length, 1, "Only the 1 valid option should render");
  assert(extractText(options[0]).includes("Valid 4oz"));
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
  "ProductPreview strips legacy 'bestseller' from tag pills while keeping Bestseller badge",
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
    const badges = findNodesByClass(vdom, "bestseller-badge").map((b) => extractText(b));
    assert.deepStrictEqual(
      badges,
      ["Bestseller"],
      "Legacy 'bestseller' tag should still render the Bestseller badge"
    );
  }
);

runTest(
  "ProductPreview renders Bestseller badge from boolean bestseller without a tag pill",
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
    const badges = findNodesByClass(vdom, "bestseller-badge").map((b) => extractText(b));
    assert.deepStrictEqual(
      badges,
      ["Bestseller"],
      "Boolean bestseller: true should render the Bestseller badge"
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

runTest("ProductPreview marks variant with opt.stock === 0 as sold out and disables button", () => {
  const inst = new ProductPreview({
    entry: {
      data: {
        name: "Rainbow Stag Tee",
        price: 28,
        variants: {
          name: "Size",
          options: [
            { label: "S", priceDelta: 0, stock: 0 },
            { label: "M", priceDelta: 0, stock: 4 }
          ]
        }
      }
    }
  });
  const vdom = inst.render();
  const options = findNodesByType(vdom, "option");
  assert.strictEqual(options.length, 2);
  assert.strictEqual(options[0].props.disabled, true, "Zero-stock variant must be disabled");
  assert(extractText(options[0]).includes("sold out"), "Zero-stock option shows sold out suffix");
  assert.strictEqual(options[1].props.disabled, false, "In-stock variant stays enabled");
  const buttons = findNodesByType(vdom, "button").filter((b) =>
    (b.props.className || "").split(" ").includes("btn")
  );
  assert.strictEqual(buttons[0].props.disabled, true, "Selected zero-stock option disables button");
  assert.strictEqual(extractText(buttons[0]), "Sold Out");

  // Switch to M (stock: 4) -> enabled + low stock badge
  inst.setState({ selectedVariantIndex: 1 });
  const vdomM = inst.render();
  assert(extractText(vdomM).includes("Only 4 left"), "Low-stock variant shows Only 4 left");
  const buttonsM = findNodesByType(vdomM, "button").filter((b) =>
    (b.props.className || "").split(" ").includes("btn")
  );
  assert.strictEqual(buttonsM[0].props.disabled, false, "In-stock variant enables button");
});

runTest(
  "ProductPreview triggers Bestseller from boolean bestseller or tags, excludes bestseller pill",
  () => {
    // 1. data.bestseller = true WITHOUT tag -> Bestseller badge shown (matches #211)
    const instBoolOnly = new ProductPreview({
      entry: { data: { name: "Test Salve", price: 15, bestseller: true, tags: ["vegan"] } }
    });
    const vdomBoolOnly = instBoolOnly.render();
    assert.strictEqual(
      findNodesByClass(vdomBoolOnly, "bestseller-badge").length,
      1,
      "data.bestseller: true must render Bestseller badge"
    );

    // 2. tags includes 'bestseller' -> Bestseller badge shown, NOT in tag pills
    const instTagged = new ProductPreview({
      entry: { data: { name: "Test Salve", price: 15, tags: ["vegan", "bestseller"] } }
    });
    const vdomTagged = instTagged.render();
    assert.strictEqual(
      findNodesByClass(vdomTagged, "bestseller-badge").length,
      1,
      "tags:['bestseller'] must render Bestseller badge"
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
        announcement: { enabled: true, text: "Free shipping $40+" },
        seasonalNotice: { enabled: true, text: "Holiday cutoff Dec 18" },
        newsletterTitle: "Join The Inner Circle",
        welcomeCode: "YALL10"
      },
      home: {
        heroTitle: "Bold Self-Care",
        heroImage: "javascript:alert(1)",
        badges: { badge1Title: "Small Batch", badge1Text: "Made by hand." }
      }
    },
    expectText: ["Free shipping $40+", "Holiday cutoff Dec 18", "Bold Self-Care", "YALL10"]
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

// --- SECTION 9: CMS CONFIG COVERAGE & ZERO dangerouslySetInnerHTML ---
console.log("\n9. CMS Config Coverage & Security Invariants:");

runTest(
  "All 8 CMS sections in admin/config.yml enable live preview and have registered templates",
  () => {
    const cfg = yaml.load(fs.readFileSync(path.join(__dirname, "../admin/config.yml"), "utf8"));
    const sections = []
      .concat(cfg.collections || [])
      .concat((cfg.singletons || []).filter((s) => s && s.name));
    assert.strictEqual(
      sections.length,
      8,
      "Expected 8 CMS sections (2 collections + 6 singletons)"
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

console.log(`\nRed-Team Test Summary: ${passed} passed, ${failed} failed.\n`);

if (failed > 0) {
  process.exit(1);
}
