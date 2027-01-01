#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for { photo, alt } product gallery schema unwrapping
 * in OG card generation, shop tools (custom box + quiz), and live Merchant Center feeds.
 * Run: node scripts/product-gallery-schema.test.js
 */

const { resolveProductImage, resolveRasterPath } = require("./generate-og-cards.js");
const { productImageSrc } = require("./lib/site-metadata.js");
const shopToolsFactory = require("../assets/js/shop-tools.js");
const { createMockElement } = require("./lib/mock-dom.js");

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

function eq(actual, expected, label) {
  if (actual === expected) {
    passed++;
  } else {
    failed++;
    console.error(
      `  FAIL: ${label}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`
    );
  }
}

/* ---------- 1. scripts/generate-og-cards.js ---------- */
console.log("Testing generate-og-cards.js photo object unwrapping...");

eq(
  productImageSrc({ photo: "assets/img/backroad-soak-alt1.jpg", alt: "Closeup" }),
  "assets/img/backroad-soak-alt1.jpg",
  "productImageSrc unwraps { photo, alt } object"
);
eq(
  productImageSrc("assets/img/backroad-soak-alt1.jpg"),
  "assets/img/backroad-soak-alt1.jpg",
  "productImageSrc preserves legacy string fallback"
);
eq(productImageSrc({ photo: "" }), "", "productImageSrc returns empty string for blank photo");
eq(
  productImageSrc({ photo: "   " }),
  "",
  "productImageSrc trims whitespace-only photo to empty string"
);
eq(productImageSrc(null), "", "productImageSrc handles null");
eq(productImageSrc(undefined), "", "productImageSrc handles undefined");

const objImg = resolveProductImage({
  id: "backroad-soak",
  image: "assets/img/backroad-soak.jpg",
  images: [{ photo: "assets/img/backroad-soak-alt1.jpg", alt: "Open pouch" }]
});
eq(
  objImg,
  "assets/img/backroad-soak-alt1.jpg",
  "resolveProductImage unwraps first { photo, alt } entry"
);
assert(
  resolveRasterPath(objImg) !== null,
  "resolveRasterPath resolves unwrapped gallery photo path on disk"
);
eq(
  resolveRasterPath({ photo: "assets/img/backroad-soak-alt1.jpg" }),
  null,
  "resolveRasterPath rejects raw gallery object without unwrapping"
);
eq(
  resolveProductImage({
    id: "backroad-soak",
    image: "assets/img/backroad-soak.jpg",
    images: ["assets/img/backroad-soak-alt2.jpg"]
  }),
  "assets/img/backroad-soak-alt2.jpg",
  "resolveProductImage keeps legacy string fallback"
);
eq(
  resolveProductImage({
    id: "backroad-soak",
    image: "assets/img/backroad-soak.jpg",
    images: [{ photo: "" }]
  }),
  "assets/img/backroad-soak.jpg",
  "resolveProductImage falls back to p.image when first gallery entry has empty photo"
);
eq(
  resolveProductImage({
    id: "gift-card",
    image: "assets/img/gift-card.png",
    images: []
  }),
  "assets/img/gift-card.png",
  "resolveProductImage falls back to p.image when images is empty array"
);
eq(
  resolveProductImage({
    id: "bath-tea",
    image: "assets/img/bath-tea.jpg"
  }),
  "assets/img/bath-tea.jpg",
  "resolveProductImage falls back to p.image when images is omitted"
);
eq(
  resolveProductImage({
    id: "placeholder-only",
    images: [{ photo: "" }]
  }),
  "assets/img/og-image.jpg",
  "resolveProductImage falls back to default OG image when both gallery and primary are empty"
);

/* ---------- 2. assets/js/shop-tools.js ---------- */
console.log("Testing shop-tools.js photo object unwrapping (custom box + quiz)...");

function makeElement(id) {
  const el = createMockElement("div", {
    overrides: {
      trigger: function (ev, eventObj) {
        (this._listeners[ev] || []).forEach(function (fn) {
          fn(eventObj);
        });
      },
      querySelector: function () {
        return null;
      },
      scrollIntoView: function () {}
    }
  });
  if (id) el.id = id;
  return el;
}

function runWithDomMocks(fn) {
  const prevWindow = global.window;
  const prevDocument = global.document;
  try {
    fn();
  } finally {
    if (prevWindow === undefined) delete global.window;
    else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document;
    else global.document = prevDocument;
  }
}

runWithDomMocks(function () {
  const pictureCalls = [];
  const boxProducts = [
    {
      id: "obj-gallery-prod",
      name: "Object Gallery Salve",
      category: "salves",
      price: 20,
      inStock: true,
      images: [{ photo: "assets/img/sleep-salve-alt1.jpg", alt: "Closeup" }]
    },
    {
      id: "str-gallery-prod",
      name: "String Gallery Soak",
      category: "soaks",
      price: 12,
      inStock: true,
      images: ["assets/img/backroad-soak-alt1.jpg"]
    },
    {
      id: "empty-photo-prod",
      name: "Empty Photo Balm",
      category: "salves",
      price: 15,
      inStock: true,
      images: [{ photo: "" }]
    },
    {
      id: "omitted-images-prod",
      name: "Omitted Images Scrub",
      category: "body",
      price: 18,
      inStock: true
    }
  ];

  const section = makeElement("custom-box-section");
  const card = makeElement("customBoxCard");
  const elsById = {
    "custom-box-section": section,
    customBoxCard: card
  };

  global.window = {
    YL_CONTENT: { site: { enableCustomBoxBuilder: true } },
    YL_PRODUCTS: {
      products: boxProducts,
      bundles: [],
      shop: { customBox: { minItems: 3, maxItems: 5, discountPercent: 15 } }
    },
    YL_I18N: null,
    location: { search: "" }
  };
  global.document = {
    getElementById: function (id) {
      return elsById[id] || null;
    }
  };

  const tools = shopToolsFactory({
    attrEsc: function (s) {
      return String(s == null ? "" : s);
    },
    cssAttrEsc: function (s) {
      return String(s == null ? "" : s);
    },
    i18nVarsAttr: function () {
      return "";
    },
    formatMoney: function (n) {
      return "$" + Number(n || 0).toFixed(2);
    },
    pictureHTML: function (prod, opts) {
      pictureCalls.push({
        id: prod && prod.id,
        imagePath: opts && opts.imagePath,
        width: opts && opts.width
      });
      return '<img src="' + String(opts && opts.imagePath) + '">';
    },
    wireReveal: function () {},
    rootAbsLink: function (p) {
      return "/" + p;
    },
    pricePrefixFrom: function () {
      return "";
    },
    priceFromHTML: function (n) {
      return "$" + Number(n || 0).toFixed(2);
    },
    getProductMap: function () {
      return new Map(
        boxProducts.map(function (p) {
          return [p.id, p];
        })
      );
    },
    bundlePriceFor: function () {
      return 0;
    },
    getLoyaltyConfig: function () {
      return { enabled: false };
    },
    quizParamName: function (q, i) {
      return (q && q.id) || "q" + i;
    },
    onStockChange: function () {}
  });

  tools.initCustomBox();

  // Check option thumbnail calls (width: 48)
  const objThumbCall = pictureCalls.find(function (c) {
    return c.id === "obj-gallery-prod" && c.width === 48;
  });
  const strThumbCall = pictureCalls.find(function (c) {
    return c.id === "str-gallery-prod" && c.width === 48;
  });
  const emptyThumbCall = pictureCalls.find(function (c) {
    return c.id === "empty-photo-prod" && c.width === 48;
  });

  eq(
    objThumbCall && objThumbCall.imagePath,
    "assets/img/sleep-salve-alt1.jpg",
    "custom box option thumbnail unwraps { photo, alt } object"
  );
  eq(
    strThumbCall && strThumbCall.imagePath,
    "assets/img/backroad-soak-alt1.jpg",
    "custom box option thumbnail preserves legacy string fallback"
  );
  eq(
    emptyThumbCall,
    undefined,
    "custom box option thumbnail renders placeholder instead of pictureHTML for { photo: '' }"
  );
  assert(
    !card.innerHTML.includes("[object Object]"),
    "custom box initial render never serializes an object into HTML"
  );

  // Select obj-gallery-prod to test slot visualizer (width: 20)
  pictureCalls.length = 0;
  var mockStep = {
    dataset: { productId: "obj-gallery-prod", action: "inc" },
    getAttribute: function (attr) {
      return attr === "data-product-id"
        ? "obj-gallery-prod"
        : attr === "data-action"
          ? "inc"
          : null;
    }
  };
  card.trigger("click", {
    target: {
      closest: function (sel) {
        return sel === ".custom-box-step-btn" ? mockStep : null;
      }
    }
  });
  const slotObjCall = pictureCalls.find(function (c) {
    return c.id === "obj-gallery-prod" && c.width === 20;
  });
  eq(
    slotObjCall && slotObjCall.imagePath,
    "assets/img/sleep-salve-alt1.jpg",
    "custom box filled slot unwraps { photo, alt } object"
  );
  assert(
    !card.innerHTML.includes("[object Object]"),
    "custom box slot render never serializes an object into HTML"
  );

  // Variant row price syncing: positive/negative priceDelta, checkbox re-renders, uncheck reset, single-open-option
  const variantProducts = [
    {
      id: "soak-plus",
      name: "Lavender Soak",
      category: "soaks",
      price: 12,
      inStock: true,
      variants: {
        name: "Size",
        options: [
          { label: "12 oz", priceDelta: 0 },
          { label: "24 oz", priceDelta: 8 }
        ]
      }
    },
    {
      id: "salve-minus",
      name: "Frankincense Salve",
      category: "salves",
      price: 20,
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
      id: "single-open",
      name: "Single Open Balm",
      category: "salves",
      price: 16,
      inStock: true,
      variants: {
        name: "Size",
        options: [
          { label: "Small", priceDelta: 0, soldOut: true },
          { label: "Large", priceDelta: 4, soldOut: false }
        ]
      }
    },
    {
      id: "plain-item",
      name: "Plain Scrub",
      category: "body",
      price: 10,
      inStock: true
    }
  ];

  const vSection = makeElement("custom-box-section");
  const vCard = makeElement("customBoxCard");
  const vSummary = { innerHTML: "" };
  const vBadges = {
    "soak-plus": { textContent: "$12.00" },
    "salve-minus": { textContent: "$20.00" }
  };
  vCard.querySelector = function (sel) {
    if (sel === ".custom-box-summary") return vSummary;
    const m = sel.match(/^\.custom-box-option-price\[data-product-id="([^"]+)"\]$/);
    if (m) return vBadges[m[1]] || null;
    return null;
  };
  const vEls = {
    "custom-box-section": vSection,
    customBoxCard: vCard
  };

  global.window = {
    YL_CONTENT: { site: { enableCustomBoxBuilder: true } },
    YL_PRODUCTS: {
      products: variantProducts,
      bundles: [],
      shop: { customBox: { minItems: 3, maxItems: 5, discountPercent: 15 } }
    },
    YL_I18N: null,
    location: { search: "" }
  };
  global.document = {
    getElementById: function (id) {
      return vEls[id] || null;
    }
  };

  const vTools = shopToolsFactory({
    attrEsc: function (s) {
      return String(s == null ? "" : s);
    },
    cssAttrEsc: function (s) {
      return String(s == null ? "" : s);
    },
    i18nVarsAttr: function () {
      return "";
    },
    formatMoney: function (n) {
      return "$" + Number(n || 0).toFixed(2);
    },
    pictureHTML: function () {
      return "";
    },
    wireReveal: function () {},
    rootAbsLink: function (p) {
      return "/" + p;
    },
    pricePrefixFrom: function () {
      return "";
    },
    priceFromHTML: function (n) {
      return "$" + Number(n || 0).toFixed(2);
    },
    getProductMap: function () {
      return new Map(
        variantProducts.map(function (p) {
          return [p.id, p];
        })
      );
    },
    bundlePriceFor: function () {
      return 0;
    },
    getLoyaltyConfig: function () {
      return { enabled: false };
    },
    quizParamName: function (q, i) {
      return (q && q.id) || "q" + i;
    },
    onStockChange: function () {}
  });

  vTools.initCustomBox();

  assert(
    vCard.innerHTML.includes(
      '<span class="custom-box-option-price" data-product-id="soak-plus">$12.00</span>'
    ),
    "custom box initial render shows base price with data-product-id for multi-option product"
  );
  assert(
    vCard.innerHTML.includes(
      '<span class="custom-box-option-price" data-product-id="single-open">$20.00</span>'
    ),
    "custom box initial render applies sole open option priceDelta for single-open-option product"
  );

  function triggerBoxCheckbox(id, checked) {
    const action = checked ? "inc" : "dec";
    const step = {
      dataset: { productId: id, action: action },
      getAttribute: function (attr) {
        return attr === "data-product-id" ? id : attr === "data-action" ? action : null;
      }
    };
    vCard.trigger("click", {
      target: {
        closest: function (sel) {
          return sel === ".custom-box-step-btn" ? step : null;
        }
      }
    });
  }

  function triggerBoxRadio(pid, value) {
    const radio = {
      checked: true,
      value: value,
      dataset: { productId: pid },
      getAttribute: function (attr) {
        return attr === "data-product-id" ? pid : null;
      },
      closest: function () {
        return null;
      }
    };
    vCard.trigger("change", {
      target: {
        closest: function (sel) {
          return sel === ".custom-box-choice-radio" ? radio : null;
        }
      }
    });
  }

  triggerBoxCheckbox("soak-plus", true);
  triggerBoxCheckbox("salve-minus", true);
  const htmlBeforeRadio = vCard.innerHTML;

  // Positive priceDelta (+$8) updates row badge and summary in place without re-rendering
  triggerBoxRadio("soak-plus", "24 oz");
  eq(
    vBadges["soak-plus"].textContent,
    "$20.00",
    "custom box radio change updates row badge in place for positive priceDelta"
  );
  eq(vCard.innerHTML, htmlBeforeRadio, "custom box radio change does not re-render card HTML");
  assert(
    vSummary.innerHTML.includes("$40.00"),
    "custom box radio change updates summary subtotal for positive priceDelta"
  );

  // Negative priceDelta (-$6) updates row badge and summary in place
  triggerBoxRadio("salve-minus", "1 oz");
  eq(
    vBadges["salve-minus"].textContent,
    "$14.00",
    "custom box radio change updates row badge in place for negative priceDelta"
  );
  assert(
    vSummary.innerHTML.includes("$34.00"),
    "custom box radio change updates summary subtotal for negative priceDelta"
  );

  // Checking another product triggers render() while preserving chosen variant row prices
  triggerBoxCheckbox("plain-item", true);
  assert(
    vCard.innerHTML.includes(
      '<span class="custom-box-option-price" data-product-id="soak-plus">$20.00</span>'
    ) &&
      vCard.innerHTML.includes(
        '<span class="custom-box-option-price" data-product-id="salve-minus">$14.00</span>'
      ),
    "custom box checkbox re-render preserves chosen variant row prices"
  );

  // Unchecking a product resets its row badge to base price while preserving other choices
  triggerBoxCheckbox("salve-minus", false);
  assert(
    vCard.innerHTML.includes(
      '<span class="custom-box-option-price" data-product-id="salve-minus">$20.00</span>'
    ) &&
      vCard.innerHTML.includes(
        '<span class="custom-box-option-price" data-product-id="soak-plus">$20.00</span>'
      ),
    "custom box uncheck resets unchecked product row badge to base price"
  );

  // Quiz result image resolution with { photo, alt } when product.image is absent
  const quizCases = [
    {
      label: "{ photo, alt } object",
      product: {
        id: "quiz-obj-prod",
        name: "Quiz Object Salve",
        category: "salves",
        price: 20,
        inStock: true,
        images: [{ photo: "assets/img/sleep-salve-alt1.jpg", alt: "Open tin" }]
      },
      expected: "assets/img/sleep-salve-alt1.jpg"
    },
    {
      label: "legacy string",
      product: {
        id: "quiz-str-prod",
        name: "Quiz String Salve",
        category: "salves",
        price: 20,
        inStock: true,
        images: ["assets/img/backroad-soak-alt1.jpg"]
      },
      expected: "assets/img/backroad-soak-alt1.jpg"
    },
    {
      label: "{ photo: '' } fallback to logo",
      product: {
        id: "quiz-empty-prod",
        name: "Quiz Empty Photo Salve",
        category: "salves",
        price: 20,
        inStock: true,
        images: [{ photo: "" }]
      },
      expected: "assets/img/logo.png"
    }
  ];

  quizCases.forEach(function (tc) {
    const quizSection = makeElement("apothecary-quiz-section");
    const quizResults = makeElement("quiz-results-container");
    const quizStep = makeElement("quiz-step-0");
    quizStep.className = "quiz-step";
    quizSection.querySelectorAll = function (sel) {
      if (sel === ".quiz-step") return [quizStep];
      return [];
    };
    quizSection.querySelector = function (sel) {
      if (sel.indexOf(":checked") !== -1) return { value: "opt-a" };
      return null;
    };

    const qEls = {
      "apothecary-quiz-section": quizSection,
      "quiz-results-container": quizResults
    };
    const qPictureCalls = [];

    global.window = {
      YL_CONTENT: {
        site: { enableQuiz: true },
        quiz: {
          questions: [
            {
              id: "vibe",
              prompt: "Pick a vibe",
              options: [{ value: "opt-a", label: "Cozy", tags: ["salves"] }]
            }
          ]
        }
      },
      YL_PRODUCTS: {
        products: [tc.product],
        bundles: []
      },
      location: { search: "" }
    };
    global.document = {
      getElementById: function (id) {
        return qEls[id] || null;
      }
    };

    const qTools = shopToolsFactory({
      attrEsc: function (s) {
        return String(s == null ? "" : s);
      },
      cssAttrEsc: function (s) {
        return String(s == null ? "" : s);
      },
      i18nVarsAttr: function () {
        return "";
      },
      formatMoney: function (n) {
        return "$" + Number(n || 0).toFixed(2);
      },
      pictureHTML: function (prod, opts) {
        var resolved = (opts && opts.imagePath) || (prod && prod.image);
        qPictureCalls.push(resolved);
        return '<img src="' + String(resolved) + '">';
      },
      wireReveal: function () {},
      rootAbsLink: function (p) {
        return "/" + p;
      },
      pricePrefixFrom: function () {
        return "";
      },
      priceFromHTML: function (n) {
        return "$" + Number(n || 0).toFixed(2);
      },
      getProductMap: function () {
        return new Map([[tc.product.id, tc.product]]);
      },
      bundlePriceFor: function () {
        return 0;
      },
      getLoyaltyConfig: function () {
        return { enabled: false };
      },
      quizParamName: function (q, i) {
        return (q && q.id) || "q" + i;
      },
      onStockChange: function () {}
    });

    qTools.initApothecaryQuiz();
    quizSection.trigger("click", {
      target: {
        closest: function (sel) {
          return sel === "#quiz-submit-btn" ? {} : null;
        }
      }
    });

    eq(
      qPictureCalls[0],
      tc.expected,
      "quiz result pictureHTML receives unwrapped string URL for " + tc.label
    );
    assert(
      quizResults.innerHTML.includes('data-item-image="' + tc.expected + '"') &&
        !quizResults.innerHTML.includes("[object Object]"),
      "quiz result data-item-image uses unwrapped string URL for " + tc.label
    );
  });
});

/* ---------- 3. workers/routes/live-feeds.js ---------- */
(async function () {
  console.log("Testing workers/routes/live-feeds.js photo object unwrapping...");
  const { buildMerchantFeedXml } = await import("../workers/routes/live-feeds.js");
  const xml = buildMerchantFeedXml(
    {
      categories: [{ id: "soaks", label: "Soaks" }],
      products: [
        {
          id: "backroad-soak",
          name: "Backroad Recovery Epsom Salt Soak",
          category: "soaks",
          price: 10,
          blurb: "Warm herbal soak.",
          image: "assets/img/backroad-soak.jpg",
          images: [
            { photo: "assets/img/backroad-soak-alt1.jpg", alt: "Open bag" },
            "assets/img/backroad-soak-alt2.jpg",
            { photo: "" }
          ],
          inStock: true
        }
      ]
    },
    null,
    "https://yallternativeliving.com"
  );

  assert(
    xml.includes(
      "<g:additional_image_link>https://yallternativeliving.com/assets/img/backroad-soak-alt1.jpg</g:additional_image_link>"
    ),
    "live Merchant Center feed emits additional_image_link for { photo, alt } gallery entry"
  );
  assert(
    xml.includes(
      "<g:additional_image_link>https://yallternativeliving.com/assets/img/backroad-soak-alt2.jpg</g:additional_image_link>"
    ),
    "live Merchant Center feed preserves legacy string fallback in additional_image_link"
  );
  assert(!xml.includes("[object Object]"), "live Merchant Center feed never emits [object Object]");

  console.log(`\nproduct-gallery-schema.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
