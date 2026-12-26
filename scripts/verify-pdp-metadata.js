/**
 * @fileoverview Product detail page (PDP) metadata and structured data verification suite.
 *
 * Validates that every generated product page carries valid OpenGraph tags,
 * Twitter card metadata, canonical URLs, and schema.org JSON-LD blocks
 * (Product and BreadcrumbList) consistent with products.json and merchant policies.
 */

const fs = require("fs");
const path = require("path");
const { escapeHtml, truncateForMeta } = require("./lib/site-metadata.js");

const ROOT = path.resolve(__dirname, "..");
const productsJsonPath = path.join(ROOT, "assets/data/products.json");
const productsData = JSON.parse(fs.readFileSync(productsJsonPath, "utf8"));
// A size whose own count is 0 is sold out, as the build reads it.
require("./build-site-data.js").normalizeOptionStock(productsData.products);
const DOMAIN = "https://yallternativeliving.com";

console.log("===================================================================");
console.log("   EMPIRICAL PDP METADATA (JSON-LD & OPENGRAPH) VERIFICATION       ");
console.log("===================================================================\n");

let passed = 0;
let failed = 0;
const errors = [];

/**
 * Asserts that a condition is true, recording success or failure with descriptive logs.
 * @param {*} condition Condition expression to evaluate.
 * @param {string} label Descriptive label for the test assertion.
 * @param {string=} detail Optional supplementary detail or error context.
 * @return {void}
 */
function assert(condition, label, detail = "") {
  if (condition) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    const msg = `  ✗ ${label}${detail ? " — " + detail : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

const PDP_TITLE_MAX = 60;

/**
 * Formats a product detail page title within search engine length constraints (~60 characters).
 *
 * Long product names pushed the title past the ~60 characters Google renders,
 * and the brand at the end was what got truncated (live audit 2026-09-02, L-7).
 *
 * @param {?string} name Product name to format.
 * @return {string} Formatted title string with appropriate branding suffix.
 */
function pdpPageTitle(name) {
  const clean = String(name == null ? "" : name).trim();
  if (/y'?allternative/i.test(clean)) return clean;
  const full = clean + " | Y'allternative Living";
  if (full.length <= PDP_TITLE_MAX) return full;
  const short = clean + " | Y'allternative";
  return short.length <= PDP_TITLE_MAX ? short : clean;
}

/**
 * Computes the lowest buyable variant price for a product.
 *
 * The advertised price is the cheapest buyable variant, which is not the base
 * price when a variant has a negative delta (frankincense-salve's 1oz option is -$6).
 *
 * @param {!Object} product Product definition from products.json.
 * @return {number} Lowest available variant price in dollars.
 */
function advertisedLowPrice(product) {
  const options =
    product.variants && Array.isArray(product.variants.options) ? product.variants.options : [];
  const available = options.filter((o) => !o.soldOut);
  const pool = available.length ? available : options;
  if (!pool.length) return product.price;
  return Math.min.apply(
    null,
    pool.map((o) => product.price + (o.priceDelta || 0))
  );
}

console.log(`Auditing metadata across all ${productsData.products.length} products...\n`);

productsData.products.forEach((entry) => {
  /* On sale -- its own Sale box in /admin, or its category's -- an item
     sells and is advertised at the sale price, as buildSiteData() bakes it. */
  const categorySale = (productsData.sales || []).find((sale) => sale.category === entry.category);
  let price = entry.price;
  if (entry.sale && entry.sale.price) price = entry.sale.price;
  else if (categorySale) price = Math.round(price * (100 - categorySale.percentOff)) / 100;
  const product = Object.assign({}, entry, { price });
  const pdpPath = path.join(ROOT, "products", `${product.id}.html`);
  console.log(`--- Checking Metadata for: ${product.id} ---`);

  assert(fs.existsSync(pdpPath), `PDP file exists for ${product.id}`);
  if (!fs.existsSync(pdpPath)) return;

  const html = fs.readFileSync(pdpPath, "utf8");

  // 1. Title & Meta Description
  const expectedTitle = escapeHtml(
    product.seoTitle && String(product.seoTitle).trim()
      ? String(product.seoTitle).trim().includes("|")
        ? String(product.seoTitle).trim()
        : pdpPageTitle(String(product.seoTitle).trim())
      : pdpPageTitle(product.name)
  );
  const rawDesc = product.description || product.blurb || "";
  const expectedDesc = escapeHtml(rawDesc);
  const expectedMetaDesc = escapeHtml(truncateForMeta(rawDesc, 155));
  const expectedLowPrice = advertisedLowPrice(product).toFixed(2);
  /* The headline price is the pre-selected option (first not sold out), the
     same figure the radio group starts on; the range lives in the JSON-LD. */
  const firstOpen =
    product.variants && Array.isArray(product.variants.options)
      ? product.variants.options.find(function (o) {
          return o && !o.soldOut;
        })
      : null;
  /* The visible headline follows the site's display rule (formatMoney in
     scripts/build-site-data.js): whole dollars with no cents, two decimals
     only when the amount has cents. */
  const selectedPriceValue = firstOpen
    ? product.price + (Number(firstOpen.priceDelta) || 0)
    : advertisedLowPrice(product);
  const selectedCents = Math.round(selectedPriceValue * 100);
  const expectedSelectedPrice =
    selectedCents % 100 === 0 ? String(selectedCents / 100) : (selectedCents / 100).toFixed(2);
  /* Mirrors renderProductPdpHtml() in scripts/build-site-data.js: prefer the
     build-generated 1200x630 branded OpenGraph card when present on disk,
     otherwise fall back to the raster product photo (never SVG). */
  const ogCardRel = `assets/img/og/${product.id}.jpg`;
  const hasBrandedOg = fs.existsSync(path.join(ROOT, ogCardRel));
  const expectedOgImage =
    DOMAIN +
    "/" +
    (hasBrandedOg
      ? ogCardRel
      : /\.svg$/i.test(String(product.image))
        ? "assets/img/placeholder-coming-soon-og.jpg"
        : String(product.image).replace(/^\/+/, ""));
  const expectedOgUrl = DOMAIN + "/products/" + product.id + ".html";

  assert(html.includes(`<title>${expectedTitle}</title>`), `${product.id}: <title> tag matches`);
  assert(
    html.includes(`<meta name="description" content="${expectedMetaDesc}">`),
    `${product.id}: meta description matches (truncated at a word boundary)`
  );
  // Measured on the text a reader (and Google) actually sees, i.e. before
  // HTML-escaping turns one apostrophe into six characters.
  assert(
    truncateForMeta(rawDesc, 155).length <= 155,
    `${product.id}: meta description is 155 characters or fewer`
  );
  assert(
    html.includes(`<link rel="canonical" href="${DOMAIN}/products/${product.id}.html">`),
    `${product.id}: canonical link points to the product page itself`
  );

  /* Real, indexable pages since 2026-09-01 (the H-15 doorway decision was
     reversed): no noindex, no redirect, and the page carries its own
     Product + BreadcrumbList JSON-LD. */
  assert(
    !/<meta name="robots" content="[^"]*noindex/.test(html),
    `${product.id}: PDP is indexable (no noindex)`
  );
  assert(!html.includes("window.location.replace"), `${product.id}: PDP does not redirect away`);
  const validVariantOptions =
    product.variants && Array.isArray(product.variants.options)
      ? product.variants.options.filter((o) => o && o.label)
      : [];
  const isMultiVariant = validVariantOptions.length > 1;
  const variantKind = String((product.variants && product.variants.name) || "")
    .trim()
    .toLowerCase();
  const isAggregateOfferMulti = isMultiVariant && variantKind === "amount";
  const isProductGroup = isMultiVariant && !isAggregateOfferMulti;
  const expectedEntityType = isProductGroup ? "ProductGroup" : "Product";
  {
    const ldBlocks = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) || [];
    let parsedOk = true;
    const types = [];
    let productLd = null;
    ldBlocks.forEach((b) => {
      try {
        const ld = JSON.parse(b.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, ""));
        types.push(ld["@type"]);
        if (ld["@type"] === "Product" || ld["@type"] === "ProductGroup") productLd = ld;
      } catch (e) {
        parsedOk = false;
      }
    });
    assert(parsedOk, `${product.id}: every JSON-LD block parses`);
    assert(
      types.includes(expectedEntityType) && types.includes("BreadcrumbList"),
      `${product.id}: PDP carries ${expectedEntityType} and BreadcrumbList JSON-LD (got ${types.join(", ") || "none"})`
    );

    /* The return policy Google reads has to agree with the one the shop
       publishes. policies.html makes opened salves, scrubs, balms and soaks
       FINAL SALE and offers a 14-day exchange only on unworn apparel and
       still-sealed goods; every PDP nonetheless advertised a blanket 14-day
       MerchantReturnFiniteReturnWindow, i.e. a return right on exactly the
       products where it is refused (live audit M4). */
    if (productLd) {
      const FINAL_SALE_CATEGORIES = ["salves", "body", "soaks", "ritual", "potions"];
      const allOffers = isProductGroup
        ? (Array.isArray(productLd.hasVariant) ? productLd.hasVariant : []).map(
            (v) => (v && v.offers) || {}
          )
        : isAggregateOfferMulti
          ? Array.isArray(productLd.offers && productLd.offers.offers)
            ? productLd.offers.offers
            : []
          : [productLd.offers || {}];
      assert(
        allOffers.length === (isMultiVariant ? validVariantOptions.length : 1),
        `${product.id}: JSON-LD carries expected offer count (${allOffers.length})`
      );
      if (isAggregateOfferMulti && product.id === "yallternative-gift-card") {
        assert(
          !(productLd.offers && productLd.offers.hasMerchantReturnPolicy) &&
            !(productLd.offers && productLd.offers.shippingDetails),
          `${product.id}: AggregateOffer omits hasMerchantReturnPolicy and shippingDetails`
        );
      }
      allOffers.forEach((offers, idx) => {
        const label = isMultiVariant ? `${product.id} variant #${idx + 1}` : product.id;
        const policy = offers.hasMerchantReturnPolicy;
        if (product.id === "yallternative-gift-card") {
          assert(
            !policy,
            `${label}: emailed gift card advertises no return policy`,
            JSON.stringify(policy || null)
          );
          assert(
            !offers.shippingDetails,
            `${label}: emailed gift card advertises no shippingDetails`,
            JSON.stringify(offers.shippingDetails || null)
          );
        } else if (FINAL_SALE_CATEGORIES.indexOf(product.category) !== -1) {
          assert(
            !!policy &&
              policy.returnPolicyCategory === "https://schema.org/MerchantReturnNotPermitted",
            `${label}: final-sale category "${product.category}" declares MerchantReturnNotPermitted`,
            JSON.stringify((policy && policy.returnPolicyCategory) || null)
          );
          assert(
            !!policy &&
              policy.merchantReturnDays === undefined &&
              policy.returnMethod === undefined &&
              policy.returnFees === undefined,
            `${label}: final-sale policy carries no return window, method or fee`,
            JSON.stringify(policy || null)
          );
        } else {
          assert(
            !!policy &&
              policy.returnPolicyCategory ===
                "https://schema.org/MerchantReturnFiniteReturnWindow" &&
              policy.merchantReturnDays === 14 &&
              policy.returnFees === "https://schema.org/ReturnFeesCustomerResponsibility" &&
              policy.returnShippingFeesAmount === undefined,
            `${label}: exchangeable category "${product.category}" declares the real 14-day window and customer-paid return postage`,
            JSON.stringify(policy || null)
          );
        }
      });
      if (Array.isArray(productLd.review) && productLd.review.length > 0) {
        assert(
          !!productLd.aggregateRating &&
            productLd.aggregateRating["@type"] === "AggregateRating" &&
            Number(productLd.aggregateRating.reviewCount) >= productLd.review.length,
          `${product.id}: PDP ${expectedEntityType} with review[] also declares aggregateRating`,
          JSON.stringify(productLd.aggregateRating || null)
        );
      }
    }
  }
  assert(
    !html.includes("#category-"),
    `${product.id}: no dead shop.html#category- breadcrumb anchor`
  );
  assert(
    html.includes(`href="../shop.html#${product.category}"`),
    `${product.id}: category breadcrumb points at shop.html#${product.category}`
  );

  // 2. OpenGraph Meta Tags
  assert(
    html.includes('<meta property="og:type" content="product">'),
    `${product.id}: og:type is product`
  );
  assert(
    html.includes(`<meta property="og:title" content="${expectedTitle}">`),
    `${product.id}: og:title matches`
  );
  assert(
    html.includes(`<meta property="og:description" content="${expectedMetaDesc}">`),
    `${product.id}: og:description matches`
  );
  assert(
    html.includes(`<meta property="og:image" content="${expectedOgImage}">`),
    `${product.id}: og:image is absolute and matches`
  );
  assert(
    html.includes(`<meta property="og:url" content="${expectedOgUrl}">`),
    `${product.id}: og:url is absolute and matches`
  );
  assert(
    html.includes('<meta property="og:site_name" content="Y\'allternative Living">'),
    `${product.id}: og:site_name matches`
  );

  // 3. Twitter Card Tags
  assert(
    html.includes('<meta name="twitter:card" content="summary_large_image">'),
    `${product.id}: twitter:card is summary_large_image`
  );
  assert(
    html.includes(`<meta name="twitter:title" content="${expectedTitle}">`),
    `${product.id}: twitter:title matches`
  );
  assert(
    html.includes(`<meta name="twitter:description" content="${expectedMetaDesc}">`),
    `${product.id}: twitter:description matches`
  );
  assert(
    html.includes(`<meta name="twitter:image" content="${expectedOgImage}">`),
    `${product.id}: twitter:image matches`
  );

  // 4. E-Commerce OpenGraph Tags
  assert(
    html.includes(`<meta property="product:price:amount" content="${expectedLowPrice}">`),
    `${product.id}: product:price:amount is the cheapest buyable variant (${expectedLowPrice})`
  );
  assert(
    html.includes('<meta property="product:price:currency" content="USD">'),
    `${product.id}: product:price:currency is USD`
  );
  /* Coming-soon products report "out of stock", matching
     schemaAvailability() in build-site-data.js. They used to say "preorder",
     which asserts an order can be placed -- these pages offer a waitlist and
     a disabled buy button (2026-09-02 live audit, M-5). The og value and the
     JSON-LD value are checked against each other further down, so the two can
     never drift apart again. */
  const expectedAvailability =
    product.inStock === false || product.stock === 0 || product.comingSoon
      ? "out of stock"
      : "in stock";
  assert(
    html.includes(`<meta property="product:availability" content="${expectedAvailability}">`),
    `${product.id}: product:availability is ${expectedAvailability}`
  );

  /* The OG value and the JSON-LD value have to say the same thing. They have
     agreed so far by luck of both being derived from the same helper; nothing
     checked it, so the day one of the two mappings changed on its own the page
     would have advertised two different availabilities to two different
     crawlers. Parse the block rather than substring-matching, and assert it
     was found -- a missing offers object must fail, not quietly pass. */
  const OG_TO_SCHEMA = {
    "in stock": "https://schema.org/InStock",
    "out of stock": "https://schema.org/OutOfStock",
    preorder: "https://schema.org/PreOrder"
  };
  const productLdMatch = html.match(
    /<script type="application\/ld\+json">\s*(\{[\s\S]*?"@type": "(?:Product|ProductGroup)"[\s\S]*?)\s*<\/script>/
  );
  let productLd;
  try {
    productLd = productLdMatch ? JSON.parse(productLdMatch[1].split("<\\/").join("</")) : null;
  } catch (e) {
    productLd = null;
  }
  if (isProductGroup) {
    assert(
      !!(productLd && productLd["@type"] === "ProductGroup" && Array.isArray(productLd.hasVariant)),
      `${product.id}: ProductGroup JSON-LD hasVariant block parses`
    );
    if (productLd && Array.isArray(productLd.hasVariant)) {
      const avails = productLd.hasVariant.map((v) => v && v.offers && v.offers.availability);
      const schemaMatchesOg =
        expectedAvailability === "in stock"
          ? avails.includes("https://schema.org/InStock")
          : avails.every((a) => a === OG_TO_SCHEMA[expectedAvailability]);
      assert(
        schemaMatchesOg,
        `${product.id}: JSON-LD variant availability agrees with product:availability`,
        `${avails.join(", ")} vs ${OG_TO_SCHEMA[expectedAvailability]}`
      );
    }
  } else {
    assert(!!(productLd && productLd.offers), `${product.id}: Product JSON-LD offers block parses`);
    if (productLd && productLd.offers) {
      assert(
        productLd.offers.availability === OG_TO_SCHEMA[expectedAvailability],
        `${product.id}: JSON-LD availability agrees with product:availability`,
        `${productLd.offers.availability} vs ${OG_TO_SCHEMA[expectedAvailability]}`
      );
    }
  }

  /* 5. Exactly ONE schema.org Product or ProductGroup entity, and it is the JSON-LD one.
     Every PDP used to carry a second, thin Product in microdata alongside
     the complete JSON-LD block: name, image, description and a flat price,
     with no availability, url, brand or sku. Rich Results Test reported two
     Product items per page, and on frankincense-salve the microdata claimed
     a single price while the JSON-LD correctly declared an AggregateOffer of
     $13.99-$19.99 (audit C, finding L5). These assertions replace the old
     itemprop ones one-for-one -- same facts, asserted against the vocabulary
     the site actually kept, so nothing stopped being checked. */
  assert(
    !/\bitemscope\b/.test(html) && !/\bitemprop=/.test(html),
    `${product.id}: no schema.org microdata left to compete with the JSON-LD ${expectedEntityType}`
  );
  {
    const ldBlocks = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) || [];
    const products = [];
    ldBlocks.forEach((b) => {
      try {
        const ld = JSON.parse(b.replace(/^<script[^>]*>/, "").replace(/<\/script>$/, ""));
        if (ld && (ld["@type"] === "Product" || ld["@type"] === "ProductGroup")) products.push(ld);
      } catch (e) {
        /* the "every JSON-LD block parses" assertion above owns this case */
      }
    });
    assert(
      products.length === 1,
      `${product.id}: exactly one top-level Product/ProductGroup entity on the page (found ${products.length})`
    );
    const ld = products[0] || {};
    assert(
      ld["@type"] === expectedEntityType,
      `${product.id}: JSON-LD @type is ${expectedEntityType} (got ${ld["@type"]})`
    );
    assert(ld.name === product.name, `${product.id}: JSON-LD ${expectedEntityType} name matches`);
    assert(
      ld.description === (product.description || product.blurb || ""),
      `${product.id}: JSON-LD ${expectedEntityType} description matches the visible blurb`
    );
    const ldImages = [].concat(ld.image || []);
    assert(
      ldImages.length > 0 && ldImages.every((u) => /^https:\/\//.test(u) && !/\.svg$/i.test(u)),
      `${product.id}: JSON-LD ${expectedEntityType} image(s) are absolute and raster (${ldImages.length})`
    );
    if (isProductGroup) {
      assert(
        ld.productGroupID === product.id,
        `${product.id}: ProductGroup productGroupID matches product.id`
      );
      const EXPECTED_VARIES_BY = {
        size: "https://schema.org/size",
        color: "https://schema.org/color",
        material: "https://schema.org/material",
        pattern: "https://schema.org/pattern",
        blend: "https://schema.org/material",
        scent: "https://schema.org/pattern"
      };
      const expectedVariesUri = EXPECTED_VARIES_BY[variantKind];
      assert(
        Array.isArray(ld.variesBy) &&
          ld.variesBy.length > 0 &&
          (!expectedVariesUri || ld.variesBy.includes(expectedVariesUri)),
        `${product.id}: ProductGroup declares non-empty variesBy (${JSON.stringify(ld.variesBy)})`
      );
      const variants = Array.isArray(ld.hasVariant) ? ld.hasVariant : [];
      assert(
        variants.length === validVariantOptions.length,
        `${product.id}: ProductGroup hasVariant count matches options (${variants.length} vs ${validVariantOptions.length})`
      );
      const variesProps = (Array.isArray(ld.variesBy) ? ld.variesBy : [])
        .map((uri) => {
          const m = String(uri || "").match(/\/([^/]+)$/);
          return m ? m[1] : "";
        })
        .filter(Boolean);
      const seenTuples = new Set();
      let allVariantPropsUnique = variesProps.length > 0;
      variants.forEach((v) => {
        const vals = variesProps.map((prop) =>
          typeof (v && v[prop]) === "string" ? v[prop].trim() : ""
        );
        if (!vals.every(Boolean)) {
          allVariantPropsUnique = false;
          return;
        }
        const key = vals.join("|").toLowerCase();
        if (seenTuples.has(key)) allVariantPropsUnique = false;
        seenTuples.add(key);
      });
      assert(
        allVariantPropsUnique,
        `${product.id}: every hasVariant entry carries unique non-empty variesBy properties (${variesProps.join(", ")})`
      );
      const buyablePrices = variants
        .filter((v) => v && v.offers && v.offers.availability === "https://schema.org/InStock")
        .map((v) => Number(v.offers.price));
      const allPrices = variants
        .filter((v) => v && v.offers && typeof v.offers.price === "string")
        .map((v) => Number(v.offers.price));
      const floorPool = buyablePrices.length > 0 ? buyablePrices : allPrices;
      const ldLow = floorPool.length > 0 ? Math.min.apply(null, floorPool).toFixed(2) : "";
      assert(
        ldLow === expectedLowPrice,
        `${product.id}: ProductGroup hasVariant advertises the cheapest buyable variant (${expectedLowPrice}, got ${ldLow})`
      );
      assert(
        variants.every(
          (v) =>
            v &&
            v["@type"] === "Product" &&
            v.offers &&
            v.offers["@type"] === "Offer" &&
            v.offers.priceCurrency === "USD" &&
            typeof v.offers.availability === "string" &&
            v.offers.availability.startsWith("https://schema.org/") &&
            typeof v.sku === "string" &&
            v.sku.length <= 50 &&
            typeof v.url === "string" &&
            v.url.includes("?variant=")
        ),
        `${product.id}: every hasVariant entry is a valid Product with SKU, ?variant= URL, and priced USD Offer`
      );
      assert(!!ld.url && !!ld.brand, `${product.id}: JSON-LD ProductGroup has url and brand`);
    } else if (isAggregateOfferMulti) {
      const offers = ld.offers || {};
      assert(
        offers["@type"] === "AggregateOffer",
        `${product.id}: JSON-LD uses AggregateOffer for Amount variants (got ${offers["@type"]})`
      );
      assert(
        offers.priceCurrency === "USD",
        `${product.id}: JSON-LD AggregateOffer priceCurrency is USD (got ${offers.priceCurrency})`
      );
      assert(
        String(offers.lowPrice) === expectedLowPrice,
        `${product.id}: JSON-LD AggregateOffer lowPrice matches cheapest variant (${expectedLowPrice}, got ${offers.lowPrice})`
      );
      assert(
        typeof offers.highPrice === "string" && Number(offers.highPrice) >= Number(offers.lowPrice),
        `${product.id}: JSON-LD AggregateOffer highPrice is valid (${offers.highPrice})`
      );
      assert(
        offers.offerCount === validVariantOptions.length &&
          Array.isArray(offers.offers) &&
          offers.offers.length === validVariantOptions.length,
        `${product.id}: JSON-LD AggregateOffer carries ${validVariantOptions.length} individual offers`
      );
      assert(
        typeof offers.availability === "string" &&
          offers.availability.startsWith("https://schema.org/"),
        `${product.id}: JSON-LD AggregateOffer declares availability (${offers.availability})`
      );
      assert(
        !!ld.url && !!ld.sku && !!ld.brand,
        `${product.id}: JSON-LD Product has url, sku and brand`
      );
    } else {
      const offers = ld.offers || {};
      assert(
        offers.priceCurrency === "USD",
        `${product.id}: JSON-LD offer priceCurrency is USD (got ${offers.priceCurrency})`
      );
      const ldLow = String(offers.price);
      assert(
        ldLow === expectedLowPrice,
        `${product.id}: JSON-LD advertises the cheapest buyable variant (${expectedLowPrice}, got ${ldLow})`
      );
      assert(
        typeof offers.availability === "string" &&
          offers.availability.startsWith("https://schema.org/"),
        `${product.id}: JSON-LD offer declares availability (${offers.availability})`
      );
      assert(
        !!ld.url && !!ld.sku && !!ld.brand,
        `${product.id}: JSON-LD Product has url, sku and brand`
      );
    }
  }
  /* The visible headline price is still the pre-selected option (the first
     variant not sold out), which is what the radio group starts on. It just
     is not a schema.org claim any more -- main.js rewrites it on every size
     change through the .pdp-price-value hook. */
  if (product.id === "yallternative-gift-card") {
    assert(
      html.includes('<span class="pdp-price-value">25</span>') &&
        html.includes('<p class="pdp-sticky-price">$25</p>'),
      `${product.id}: visible headline and sticky prices show the default $25 gift card amount`
    );
  } else {
    assert(
      html.includes(`<span class="pdp-price-value">${expectedSelectedPrice}</span>`),
      `${product.id}: visible headline price is the pre-selected option (${expectedSelectedPrice})`
    );
  }
  assert(
    html.includes(`<p class="pdp-blurb">${expectedDesc}</p>`),
    `${product.id}: visible blurb matches products.json`
  );

  // 6. Image File Existence on Disk
  const imageLocalPath = path.join(ROOT, String(product.image).replace(/^\/+/, ""));
  assert(
    fs.existsSync(imageLocalPath),
    `${product.id}: image file exists on disk at ${product.image}`
  );
});

console.log("\n===================================================================");
console.log(`METADATA VERIFICATION SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log("===================================================================");

if (failed > 0) {
  console.error(`\nFAILED ASSERTIONS:`);
  errors.forEach((e) => console.error(e));
  process.exit(1);
} else {
  console.log("\nALL PDP OPENGRAPH & SCHEMA.ORG METADATA ASSERTIONS PASSED (100% GREEN).");
  process.exit(0);
}
