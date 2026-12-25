/**
 * @fileoverview Shared CMS & CI validation rules for Y'allternative Living.
 *
 * Runs in both the browser (/admin, via `window.CmsValidationRules`) and
 * Node.js (`scripts/qa-check.js`, `scripts/build-site-data.js`, via
 * `module.exports`) with zero runtime dependencies or build step.
 *
 * Every validator returns an array of structured issue objects:
 *   {
 *     ruleId: string,
 *     severity: "error" | "warning",
 *     field: string,
 *     fieldPath: string,
 *     message: string,
 *     fix: string
 *   }
 *
 * "error" blocks saving in /admin and fails CI.
 * "warning" is advisory only and never blocks saving.
 */
(function (root) {
  "use strict";

  var ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  var OZ_LABEL_RE = /(\d)(\s*)(oz)\b/gi;
  var FORBIDDEN_VARIANT_CHARS_RE = /[[\]|]/;
  var ETSY_LISTING_RE = /\/listing\/(\d+)(?:\/|$)/;

  /* Words refused anywhere in search.extraSynonyms because they read as a
     medical or treatment claim. Shared with scripts/build-site-data.js. */
  var SEARCH_SYNONYM_BANNED = [
    "wound",
    "infection",
    "psoriasis",
    "cure",
    "cures",
    "treats",
    "treatment",
    "diagnose",
    "prescription",
    "medicine",
    "medical"
  ];

  var BUNDLE_DISCOUNT_MIN_PCT = 5;
  var BUNDLE_DISCOUNT_MAX_PCT = 20;

  function makeIssue(ruleId, severity, field, fieldPath, message, fix) {
    return {
      ruleId: ruleId,
      severity: severity,
      field: field,
      fieldPath: fieldPath,
      message: message,
      fix: fix
    };
  }

  /**
   * Returns any malformed ounce fragments in a size label (e.g. "2oz",
   * "2  oz", "2 OZ"). Canonical form is "N oz" (single space, lowercase unit).
   */
  function malformedOzFragments(label) {
    var bad = [];
    var m;
    OZ_LABEL_RE.lastIndex = 0;
    while ((m = OZ_LABEL_RE.exec(String(label)))) {
      if (m[2] !== " " || m[3] !== "oz") bad.push(m[0]);
    }
    return bad;
  }

  function isBlankValue(v) {
    return v === undefined || v === null || (typeof v === "string" && v.trim() === "");
  }

  function optionStockKey(label) {
    return String(label)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  function normalizeSynonymKey(rawKey) {
    return String(rawKey)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9\s_]/g, "")
      .replace(/\s+/g, "_");
  }

  /**
   * Computes fullPrice (sum of component original/base prices) and bundlePrice
   * (fixed price if set, else percentage off fullPrice). Returns null if any
   * referenced product ID is missing from productsMap.
   */
  function bundlePricing(bundle, productsMap) {
    var map = productsMap || {};
    if (!bundle || !Array.isArray(bundle.productIds)) return null;
    var missing = bundle.productIds.filter(function (id) {
      return !map[id];
    });
    if (missing.length) return null;
    var fullPrice = bundle.productIds.reduce(function (sum, id) {
      var prod = map[id];
      var original = prod.originalPrice || prod.price;
      return sum + original;
    }, 0);
    var fixed = bundle.price;
    var bundlePrice =
      typeof fixed === "number" && Number.isFinite(fixed) && fixed > 0
        ? Math.round(fixed * 100) / 100
        : Math.round(fullPrice * (1 - (bundle.discountPercent || 0) / 100) * 100) / 100;
    return { fullPrice: fullPrice, bundlePrice: bundlePrice };
  }

  /**
   * Rule 1: Positive product price.
   */
  function validateProductPrice(product) {
    var issues = [];
    if (!product || typeof product !== "object") return issues;
    var price = product.price;
    if (typeof price !== "number" || !Number.isFinite(price) || !(price > 0)) {
      issues.push(
        makeIssue(
          "product-price-positive",
          "error",
          "Price",
          "price",
          "Product price must be greater than $0 (currently " + JSON.stringify(price) + ").",
          "Enter a positive dollar amount in Price, such as 16 or 16.50."
        )
      );
    }
    return issues;
  }

  /**
   * Rules 2, 3, 4: Variant option labels ([ ] |, duplicates, "N oz" spacing),
   * base priceDelta === 0, and all-or-none per-option stock counts.
   */
  function validateProductVariants(product) {
    var issues = [];
    if (!product || !product.variants) return issues;
    var v = product.variants;
    if (typeof v !== "object") {
      issues.push(
        makeIssue(
          "variant-structure",
          "error",
          "Variants (Sizes / Scents)",
          "variants",
          "Variants must be an object with a name and options list.",
          "Fill in Variant type and at least one option, or clear the Variants section."
        )
      );
      return issues;
    }

    if (!v.name || typeof v.name !== "string" || !v.name.trim()) {
      issues.push(
        makeIssue(
          "variant-name-required",
          "error",
          "Variant type",
          "variants.name",
          "Variant type is required when Variants are enabled.",
          'Enter a variant type such as "Size", "Scent", or "Blend".'
        )
      );
    }

    if (!Array.isArray(v.options) || !v.options.length) {
      issues.push(
        makeIssue(
          "variant-options-required",
          "error",
          "Variants -> Options",
          "variants.options",
          "Variants must include at least one option.",
          "Add at least one option or clear the Variants section for a single-option product."
        )
      );
      return issues;
    }

    var seenLabels = {};
    var hasZeroDelta = false;
    var countedOptions = [];

    for (var i = 0; i < v.options.length; i++) {
      var o = v.options[i] || {};
      var optPath = "variants.options." + i;
      var optLabel = typeof o.label === "string" ? o.label : "";

      if (typeof o.label !== "string" || !o.label.trim()) {
        issues.push(
          makeIssue(
            "variant-label-required",
            "error",
            "Option name (option #" + (i + 1) + ")",
            optPath + ".label",
            "Variant option #" + (i + 1) + " is missing an option name.",
            'Enter a clear option name such as "2 oz" or "Lavender".'
          )
        );
      } else {
        if (seenLabels[optLabel]) {
          issues.push(
            makeIssue(
              "variant-label-duplicate",
              "error",
              'Option name ("' + optLabel + '")',
              optPath + ".label",
              'Duplicate variant option name "' + optLabel + '".',
              "Give each variant option a unique name."
            )
          );
        }
        seenLabels[optLabel] = true;

        if (FORBIDDEN_VARIANT_CHARS_RE.test(optLabel)) {
          issues.push(
            makeIssue(
              "variant-label-forbidden-chars",
              "error",
              'Option name ("' + optLabel + '")',
              optPath + ".label",
              'Option name "' + optLabel + '" contains [, ], or |, which breaks the cart.',
              "Remove [, ], and | from the option name."
            )
          );
        }

        if (/\d\s*oz\b/i.test(optLabel)) {
          var badOz = malformedOzFragments(optLabel);
          if (badOz.length) {
            issues.push(
              makeIssue(
                "variant-label-oz-spacing",
                "error",
                'Option name ("' + optLabel + '")',
                optPath + ".label",
                'Size label "' +
                  optLabel +
                  '" has invalid ounce formatting (' +
                  badOz.join(", ") +
                  ").",
                'Use one space and lowercase "oz" (for example, "2 oz" instead of "2oz" or "2 OZ").'
              )
            );
          }
        }
      }

      if (o.priceDelta !== undefined && o.priceDelta !== null && o.priceDelta !== "") {
        if (typeof o.priceDelta !== "number" || !Number.isFinite(o.priceDelta)) {
          issues.push(
            makeIssue(
              "variant-price-delta-numeric",
              "error",
              'Price difference ("' + (optLabel || "#" + (i + 1)) + '")',
              optPath + ".priceDelta",
              'Price difference for "' + (optLabel || "#" + (i + 1)) + '" must be a number.',
              "Enter 0 for the base option or a positive/negative dollar difference."
            )
          );
        } else if (o.priceDelta === 0) {
          hasZeroDelta = true;
        }
      } else {
        hasZeroDelta = true;
      }

      if (o.soldOut !== undefined && typeof o.soldOut !== "boolean") {
        issues.push(
          makeIssue(
            "variant-sold-out-boolean",
            "error",
            'Sold out? ("' + (optLabel || "#" + (i + 1)) + '")',
            optPath + ".soldOut",
            'Sold out flag for "' + (optLabel || "#" + (i + 1)) + '" must be true or false.',
            "Use the Sold out? toggle switch."
          )
        );
      }

      if (o.squareSku !== undefined && o.squareSku !== null && typeof o.squareSku !== "string") {
        issues.push(
          makeIssue(
            "variant-square-sku-string",
            "error",
            'Square SKU ("' + (optLabel || "#" + (i + 1)) + '")',
            optPath + ".squareSku",
            'Square SKU for "' + (optLabel || "#" + (i + 1)) + '" must be text.',
            "Enter the SKU as plain text or leave it blank."
          )
        );
      }

      if (!isBlankValue(o.stock)) {
        countedOptions.push({ option: o, index: i, label: optLabel });
        if (typeof o.stock !== "number" || !Number.isInteger(o.stock) || o.stock < 0) {
          issues.push(
            makeIssue(
              "variant-stock-integer",
              "error",
              'Stock count ("' + (optLabel || "#" + (i + 1)) + '")',
              optPath + ".stock",
              'Stock count for "' +
                (optLabel || "#" + (i + 1)) +
                '" must be a whole number, 0 or more.',
              "Enter a whole number (0 or higher), or clear all per-option stock counts."
            )
          );
        }
      }
    }

    if (!hasZeroDelta) {
      issues.push(
        makeIssue(
          "variant-base-price-delta-zero",
          "error",
          "Variants -> Price difference",
          "variants.options",
          "No variant option has Price difference = $0, so the base product price does not match any option.",
          "Set Price difference to 0 on your base size/option, and adjust the other options relative to it."
        )
      );
    }

    if (countedOptions.length > 0 && countedOptions.length !== v.options.length) {
      issues.push(
        makeIssue(
          "variant-stock-all-or-none",
          "error",
          "Variants -> Stock count for this option",
          "variants.options",
          "Only " +
            countedOptions.length +
            " of " +
            v.options.length +
            " variant options have a Stock count.",
          "Fill in a Stock count for every option, or leave Stock count blank on all options."
        )
      );
    } else if (countedOptions.length > 0) {
      var keys = v.options.map(function (opt) {
        return optionStockKey(opt && opt.label);
      });
      var badKey = keys.some(function (k, idx) {
        return !k || keys.indexOf(k) !== idx;
      });
      if (badKey) {
        issues.push(
          makeIssue(
            "variant-stock-unique-keys",
            "error",
            "Variants -> Option name",
            "variants.options",
            "Two separately counted options normalize to the same stock key (" +
              keys.join(", ") +
              ").",
            "Give each option a distinct letter/number name so live stock counts do not collide."
          )
        );
      }
    }

    return issues;
  }

  /**
   * Rule 5: Product sale.price < price with non-empty sale.label.
   */
  function validateProductSale(product) {
    var issues = [];
    if (!product || !product.sale) return issues;
    var s = product.sale;
    if (typeof s !== "object") {
      issues.push(
        makeIssue(
          "product-sale-object",
          "error",
          "Sale",
          "sale",
          "Product sale must specify both a Sale price and a Sale name.",
          "Enter a valid Sale price and Sale name, or clear the Sale section."
        )
      );
      return issues;
    }

    var regularPrice = typeof product.price === "number" ? product.price : NaN;
    if (
      typeof s.price !== "number" ||
      !Number.isFinite(s.price) ||
      !(s.price > 0) ||
      (Number.isFinite(regularPrice) && s.price >= regularPrice)
    ) {
      issues.push(
        makeIssue(
          "product-sale-price",
          "error",
          "Sale -> Sale price",
          "sale.price",
          "Sale price (" +
            JSON.stringify(s.price) +
            ") must be a positive number lower than the regular Price ($" +
            (Number.isFinite(regularPrice) ? regularPrice.toFixed(2) : "?") +
            ").",
          "Lower Sale price below the regular Price, or remove the Sale section."
        )
      );
    }

    if (typeof s.label !== "string" || !s.label.trim()) {
      issues.push(
        makeIssue(
          "product-sale-label",
          "error",
          "Sale -> Sale name customers see",
          "sale.label",
          "Sale name cannot be empty when a product is on sale.",
          'Enter a short sale label such as "Spring Sale", or remove the Sale section.'
        )
      );
    }

    return issues;
  }

  /**
   * Rule 8: Product rating range (value 0-5, count positive integer) and
   * backing source (Etsy listing URL/snapshot OR site review).
   */
  function validateProductRating(product, context) {
    var issues = [];
    if (!product || product.rating == null) return issues;
    var r = product.rating;
    var ctx = context || {};

    var rangeOk =
      r &&
      typeof r === "object" &&
      typeof r.value === "number" &&
      Number.isFinite(r.value) &&
      r.value >= 0 &&
      r.value <= 5 &&
      typeof r.count === "number" &&
      Number.isInteger(r.count) &&
      r.count > 0;

    if (!rangeOk) {
      issues.push(
        makeIssue(
          "product-rating-range",
          "error",
          "This item's own Etsy rating",
          "rating",
          "Product rating must have a Star rating between 0 and 5 and a whole Number of reviews greater than 0.",
          "Enter a Star rating from 0 to 5 and a review count of at least 1, or clear the rating."
        )
      );
      return issues;
    }

    // Backing source check (runs when review/snapshot context is provided or
    // when liveDataUnavailable signals an offline browser check).
    var hasContext =
      ctx.reviewedProductIds != null ||
      ctx.siteReviews != null ||
      ctx.etsyListingIds != null ||
      ctx.liveDataUnavailable;
    if (!hasContext) return issues;

    var listingMatch = ETSY_LISTING_RE.exec(String(product.etsyUrl || ""));
    var hasEtsyListing =
      ctx.etsyListingIds != null
        ? !!(listingMatch && ctx.etsyListingIds[listingMatch[1]])
        : !!listingMatch;

    var reviewedMap = ctx.reviewedProductIds || null;
    if (!reviewedMap && Array.isArray(ctx.siteReviews)) {
      reviewedMap = {};
      for (var i = 0; i < ctx.siteReviews.length; i++) {
        var rev = ctx.siteReviews[i];
        if (rev && rev.productId) reviewedMap[rev.productId] = true;
      }
    }
    var hasSiteReview = !!(reviewedMap && product.id && reviewedMap[product.id]);

    if (!hasEtsyListing && !hasSiteReview) {
      if (ctx.liveDataUnavailable) {
        issues.push(
          makeIssue(
            "product-rating-unbacked",
            "warning",
            "This item's own Etsy rating",
            "rating",
            "Could not verify site reviews offline — this product has a rating without an Etsy /listing/<id> URL.",
            "Add an Etsy listing URL or make sure this product has a review in Customer Reviews before publishing."
          )
        );
      } else {
        issues.push(
          makeIssue(
            "product-rating-unbacked",
            "error",
            "This item's own Etsy rating",
            "rating",
            "Product rating has no backing Etsy listing URL or website review.",
            "Add a live Etsy /listing/<id> URL, add a review for this product in Customer Reviews, or clear the rating."
          )
        );
      }
    }

    return issues;
  }

  /**
   * Rule 11: pairsWith self-pairing, valid product IDs, and ritualTitle.
   */
  function validatePairsWithProduct(product, context) {
    var issues = [];
    if (!product || product.pairsWith === undefined || product.pairsWith === null) {
      return issues;
    }
    var ctx = context || {};
    var id = product.id || "unknown";

    if (!Array.isArray(product.pairsWith)) {
      issues.push(
        makeIssue(
          "pairs-with-array",
          "error",
          "Pairs well with",
          "pairsWith",
          "Product '" + id + "' pairsWith must be an array.",
          "Pick paired products from the list or leave it empty."
        )
      );
      return issues;
    }

    for (var i = 0; i < product.pairsWith.length; i++) {
      var pairedId = product.pairsWith[i];
      if (product.id && pairedId === product.id) {
        issues.push(
          makeIssue(
            "pairs-with-self",
            "error",
            "Pairs well with",
            "pairsWith." + i,
            "Product '" + id + "' cannot pair with itself in pairsWith.",
            "Remove this product from its own Pairs well with list."
          )
        );
      } else if (ctx.productsById && !ctx.productsById[pairedId]) {
        issues.push(
          makeIssue(
            "pairs-with-unknown-id",
            ctx.liveDataUnavailable ? "warning" : "error",
            "Pairs well with",
            "pairsWith." + i,
            "Product '" + id + "' pairsWith references unknown product ID: '" + pairedId + "'.",
            "Remove '" + pairedId + "' and select an existing product."
          )
        );
      }
    }

    if (product.ritualTitle !== undefined && product.ritualTitle !== null) {
      if (typeof product.ritualTitle !== "string" || !product.ritualTitle.trim()) {
        issues.push(
          makeIssue(
            "pairs-with-ritual-title",
            "error",
            "Pairing heading",
            "ritualTitle",
            "Product '" + id + "' ritualTitle must be a non-empty string.",
            "Enter a heading for the paired products section, or clear the field."
          )
        );
      }
    }

    return issues;
  }

  /**
   * Rule 6: Category sales (percentOff 1..99, non-empty label, valid category).
   */
  function validateCategorySales(sales, categoryIds) {
    var issues = [];
    if (!sales) return issues;
    if (!Array.isArray(sales)) {
      issues.push(
        makeIssue(
          "category-sales-array",
          "error",
          "Category sales",
          "sales",
          "Category sales must be a list.",
          "Fix the Category sales list in Shop & Catalog Settings."
        )
      );
      return issues;
    }

    var hasCats = Array.isArray(categoryIds) && categoryIds.length > 0;
    for (var i = 0; i < sales.length; i++) {
      var s = sales[i] || {};
      var prefix = "Category sale #" + (i + 1);
      if (hasCats && categoryIds.indexOf(s.category) === -1) {
        issues.push(
          makeIssue(
            "category-sale-category",
            "error",
            prefix + " -> Category",
            "sales." + i + ".category",
            "Category sale #" + i + ": references invalid category '" + s.category + "'.",
            "Choose a valid product category from the dropdown."
          )
        );
      }
      if (
        typeof s.percentOff !== "number" ||
        !Number.isFinite(s.percentOff) ||
        s.percentOff < 1 ||
        s.percentOff > 99
      ) {
        issues.push(
          makeIssue(
            "category-sale-percent",
            "error",
            prefix + " -> Percent off",
            "sales." + i + ".percentOff",
            "Category sale #" + i + ": percentOff must be between 1 and 99.",
            "Enter a whole number percentage between 1 and 99."
          )
        );
      }
      if (typeof s.label !== "string" || !s.label.trim()) {
        issues.push(
          makeIssue(
            "category-sale-label",
            "error",
            prefix + " -> Sale name customers see",
            "sales." + i + ".label",
            "Category sale #" + i + ": label must be a non-empty string.",
            'Enter a customer-facing sale name such as "Body Care Sale".'
          )
        );
      }
    }

    return issues;
  }

  /**
   * Rule 7: Volume pricing rules (unique id, name, valid category,
   * minQuantity >= 2, unitPrice > 0, label, boolean enabled, "N oz"
   * qualifyingVariant). Also emits non-blocking warnings when a qualifying
   * product's price is already <= rule.unitPrice.
   */
  function validateVolumePricing(volRules, categoryIds, products) {
    var issues = [];
    if (!volRules) return issues;
    if (!Array.isArray(volRules)) {
      issues.push(
        makeIssue(
          "volume-pricing-array",
          "error",
          "Multi-buy deals",
          "volumePricing",
          "volumePricing must be an array.",
          "Fix the Multi-buy deals list in Shop & Catalog Settings."
        )
      );
      return issues;
    }

    var hasCats = Array.isArray(categoryIds) && categoryIds.length > 0;
    var seenRuleIds = {};

    for (var idx = 0; idx < volRules.length; idx++) {
      var r = volRules[idx] || {};
      var tag = r.id || "#" + (idx + 1);
      var pathPrefix = "volumePricing." + idx;

      if (!r.id || typeof r.id !== "string" || !r.id.trim()) {
        issues.push(
          makeIssue(
            "volume-pricing-id-required",
            "error",
            "Multi-buy deal #" + (idx + 1) + " -> Deal ID",
            pathPrefix + ".id",
            "Volume pricing rule #" + idx + ": missing or invalid id.",
            'Enter a unique short ID such as "salves-2oz".'
          )
        );
      } else if (seenRuleIds[r.id]) {
        issues.push(
          makeIssue(
            "volume-pricing-id-duplicate",
            "error",
            "Multi-buy deal #" + (idx + 1) + " -> Deal ID",
            pathPrefix + ".id",
            "Volume pricing rule #" + idx + ": duplicate id '" + r.id + "'.",
            "Give each multi-buy deal a unique Deal ID."
          )
        );
      } else {
        seenRuleIds[r.id] = true;
      }

      if (!r.name || typeof r.name !== "string" || !r.name.trim()) {
        issues.push(
          makeIssue(
            "volume-pricing-name",
            "error",
            "Multi-buy deal (" + tag + ") -> Deal name",
            pathPrefix + ".name",
            "Volume pricing rule '" + (r.id || idx) + "': missing or empty name.",
            "Enter a descriptive name for this multi-buy deal."
          )
        );
      }

      if (hasCats && (!r.category || categoryIds.indexOf(r.category) === -1)) {
        issues.push(
          makeIssue(
            "volume-pricing-category",
            "error",
            "Multi-buy deal (" + tag + ") -> Category",
            pathPrefix + ".category",
            "Volume pricing rule '" + (r.id || idx) + "': invalid category '" + r.category + "'.",
            "Select a valid product category."
          )
        );
      }

      if (typeof r.minQuantity !== "number" || !Number.isFinite(r.minQuantity) || r.minQuantity < 2) {
        issues.push(
          makeIssue(
            "volume-pricing-min-qty",
            "error",
            "Multi-buy deal (" + tag + ") -> Minimum quantity",
            pathPrefix + ".minQuantity",
            "Volume pricing rule '" + (r.id || idx) + "': minQuantity must be a number >= 2.",
            "Set Minimum quantity to 2 or more."
          )
        );
      }

      if (typeof r.unitPrice !== "number" || !Number.isFinite(r.unitPrice) || r.unitPrice <= 0) {
        issues.push(
          makeIssue(
            "volume-pricing-unit-price",
            "error",
            "Multi-buy deal (" + tag + ") -> Discounted unit price",
            pathPrefix + ".unitPrice",
            "Volume pricing rule '" + (r.id || idx) + "': unitPrice must be a positive number.",
            "Enter a positive discounted unit price above $0."
          )
        );
      }

      if (!r.label || typeof r.label !== "string" || !r.label.trim()) {
        issues.push(
          makeIssue(
            "volume-pricing-label",
            "error",
            "Multi-buy deal (" + tag + ") -> Deal badge wording",
            pathPrefix + ".label",
            "Volume pricing rule '" + (r.id || idx) + "': label must be a non-empty string.",
            'Enter badge wording such as "2+ for $15 each".'
          )
        );
      }

      if (r.enabled !== undefined && typeof r.enabled !== "boolean") {
        issues.push(
          makeIssue(
            "volume-pricing-enabled",
            "error",
            "Multi-buy deal (" + tag + ") -> Deal enabled",
            pathPrefix + ".enabled",
            "Volume pricing rule '" + (r.id || idx) + "': enabled must be a boolean if specified.",
            "Use the Deal enabled toggle switch."
          )
        );
      }

      if (r.qualifyingVariant) {
        var qvStr = String(r.qualifyingVariant);
        if (FORBIDDEN_VARIANT_CHARS_RE.test(qvStr)) {
          issues.push(
            makeIssue(
              "volume-pricing-variant-chars",
              "error",
              "Multi-buy deal (" + tag + ") -> Qualifying variant",
              pathPrefix + ".qualifyingVariant",
              "Volume pricing rule '" +
                (r.id || idx) +
                "': qualifyingVariant cannot contain [, ], or |.",
              "Remove [, ], and | from Qualifying variant."
            )
          );
        }
        if (/\d\s*oz\b/i.test(qvStr)) {
          var badRuleOz = malformedOzFragments(qvStr);
          if (badRuleOz.length) {
            issues.push(
              makeIssue(
                "volume-pricing-variant-oz",
                "error",
                "Multi-buy deal (" + tag + ") -> Qualifying variant",
                pathPrefix + ".qualifyingVariant",
                "Volume pricing rule '" +
                  (r.id || idx) +
                  '\': qualifyingVariant must use the "N oz" form (' +
                  JSON.stringify(r.qualifyingVariant) +
                  ").",
                'Write ounce sizes with one space and lowercase "oz" (for example, "2 oz").'
              )
            );
          }
        }
      }

      // Non-blocking editorial warning: qualifying product already priced <= unitPrice
      if (
        r.enabled !== false &&
        typeof r.unitPrice === "number" &&
        Number.isFinite(r.unitPrice) &&
        Array.isArray(products)
      ) {
        var normQ = String(r.qualifyingVariant || "")
          .trim()
          .toLowerCase()
          .replace(/\s+/g, "");
        for (var pIdx = 0; pIdx < products.length; pIdx++) {
          var p = products[pIdx];
          if (!p || p.category !== r.category) continue;
          var qualifies = true;
          if (normQ) {
            var options = (p.variants && p.variants.options) || [];
            if (options.length) {
              qualifies = options.some(function (opt) {
                return String(opt.label).trim().toLowerCase().replace(/\s+/g, "") === normQ;
              });
            } else {
              var text = (
                String(p.name || "") +
                " " +
                String(p.blurb || "") +
                " " +
                String(p.description || "")
              )
                .toLowerCase()
                .replace(/\s+/g, "");
              qualifies = text.indexOf(normQ) !== -1;
            }
          }
          if (!qualifies) continue;
          if (typeof p.price === "number" && !(p.price > r.unitPrice)) {
            issues.push(
              makeIssue(
                "volume-pricing-no-saving",
                "warning",
                "Multi-buy deal (" + tag + ") -> Discounted unit price",
                pathPrefix + ".unitPrice",
                "'" +
                  p.id +
                  "' qualifies for volume rule '" +
                  (r.id || r.name) +
                  "' but its price ($" +
                  Number(p.price).toFixed(2) +
                  ") is not above the rule unit price ($" +
                  r.unitPrice.toFixed(2) +
                  '), so "' +
                  (r.label || "the multi-buy offer") +
                  '" offers no saving.',
                "Lower the deal unit price below $" +
                  Number(p.price).toFixed(2) +
                  " if you want this product to get a discount."
              )
            );
          }
        }
      }
    }

    return issues;
  }

  /**
   * Rule 9: Banned treatment terms in search.extraSynonyms.
   */
  function validateSearchExtraSynonyms(extra) {
    var issues = [];
    if (extra === undefined || extra === null) return issues;
    if (!Array.isArray(extra)) {
      issues.push(
        makeIssue(
          "search-synonyms-array",
          "error",
          "Search -> Extra search words",
          "search.extraSynonyms",
          "content.json search.extraSynonyms must be a list of { key, terms } entries.",
          "Format Extra search words as a list of key + words entries."
        )
      );
      return issues;
    }

    for (var i = 0; i < extra.length; i++) {
      var entry = extra[i];
      var pathPrefix = "search.extraSynonyms." + i;
      if (!entry || typeof entry.key !== "string") {
        issues.push(
          makeIssue(
            "search-synonyms-key-missing",
            "error",
            "Extra search words #" + (i + 1) + " -> Key word",
            pathPrefix + ".key",
            "search.extraSynonyms[" + i + "] needs a key.",
            "Enter a key word for this synonym group."
          )
        );
        continue;
      }

      var key = normalizeSynonymKey(entry.key);
      if (!key) {
        issues.push(
          makeIssue(
            "search-synonyms-key-empty",
            "error",
            "Extra search words #" + (i + 1) + " -> Key word",
            pathPrefix + ".key",
            "search.extraSynonyms[" + i + "] has an empty key.",
            "Use letters or numbers in the key word."
          )
        );
        continue;
      }

      var terms = (Array.isArray(entry.terms) ? entry.terms : [])
        .filter(function (t) {
          return typeof t === "string" && t.trim();
        })
        .map(function (t) {
          return t.trim().toLowerCase().slice(0, 60);
        });

      if (!terms.length) {
        issues.push(
          makeIssue(
            "search-synonyms-terms-empty",
            "error",
            'Extra search words ("' + key + '") -> Words customers type',
            pathPrefix + ".terms",
            "search.extraSynonyms[" + i + "] (" + key + ") has no words.",
            "Add at least one search word customers might type, or remove this group."
          )
        );
        continue;
      }

      var phrases = [key.replace(/_/g, " ")].concat(terms);
      for (var pIdx = 0; pIdx < phrases.length; pIdx++) {
        var phrase = phrases[pIdx];
        var words = phrase.split(/\s+/);
        for (var wIdx = 0; wIdx < words.length; wIdx++) {
          var word = words[wIdx];
          if (SEARCH_SYNONYM_BANNED.indexOf(word) !== -1) {
            issues.push(
              makeIssue(
                "search-synonyms-banned-term",
                "error",
                'Extra search words ("' + key + '")',
                pathPrefix,
                'search.extraSynonyms: "' +
                  phrase +
                  '" (' +
                  key +
                  ") reads as a treatment claim and is refused.",
                'Remove "' +
                  word +
                  '" (banned treatment terms: ' +
                  SEARCH_SYNONYM_BANNED.join(", ") +
                  ")."
              )
            );
          }
        }
      }
    }

    return issues;
  }

  /**
   * Rule 10: Event and workshop endDate >= date.
   */
  function validateEventDateRanges(events) {
    var issues = [];
    if (!events || typeof events !== "object") return issues;

    function checkEvent(evt, kind, listKey, idx) {
      if (!evt || typeof evt !== "object") return;
      var start = String(evt.date || "");
      var end = String(evt.endDate || "");
      if (!ISO_DAY_RE.test(start) || !ISO_DAY_RE.test(end) || end >= start) return;
      var label = evt.name || evt.id || "(no name)";
      issues.push(
        makeIssue(
          "event-date-order",
          "error",
          (kind === "workshop" ? "Workshop" : "Event") + ' "' + label + '" -> End date',
          listKey + "." + idx + ".endDate",
          "The " +
            kind +
            ' "' +
            label +
            '" in assets/data/events.json ends before it starts: its End date (' +
            end +
            ") is earlier than its Date (" +
            start +
            ").",
          "Set End date to " +
            start +
            " (for a one-day " +
            kind +
            ") or a later date, or clear End date."
        )
      );
    }

    var upcoming = Array.isArray(events.upcoming) ? events.upcoming : [];
    for (var i = 0; i < upcoming.length; i++) {
      var ev = upcoming[i];
      checkEvent(ev, ev && ev.kind === "workshop" ? "workshop" : "event", "upcoming", i);
    }
    var workshops = Array.isArray(events.workshops) ? events.workshops : [];
    for (var j = 0; j < workshops.length; j++) {
      checkEvent(workshops[j], "workshop", "workshops", j);
    }

    return issues;
  }

  /**
   * Rule 12a: Bundle schema, dangling productIds, and bundlePrice < fullPrice.
   */
  function validateBundles(bundles, context) {
    var issues = [];
    if (!bundles) return issues;
    if (!Array.isArray(bundles)) {
      issues.push(
        makeIssue(
          "bundles-array",
          "error",
          "Gift bundles",
          "bundles",
          "Bundles must be a list.",
          "Fix the Gift bundles list in Shop & Catalog Settings."
        )
      );
      return issues;
    }

    var ctx = context || {};
    var productsMap = ctx.productsById || null;
    var seenIds = {};

    for (var i = 0; i < bundles.length; i++) {
      var b = bundles[i] || {};
      var label = b.name || b.id || "Bundle #" + (i + 1);
      var pathPrefix = "bundles." + i;

      if (b.id) {
        if (typeof b.id !== "string") {
          issues.push(
            makeIssue(
              "bundle-id-invalid",
              "error",
              'Bundle "' + label + '" -> Bundle ID',
              pathPrefix + ".id",
              'Bundle "' + label + '" has an invalid id.',
              "Use a short lowercase slug for Bundle ID, or leave blank to auto-generate."
            )
          );
        } else if (seenIds[b.id]) {
          issues.push(
            makeIssue(
              "bundle-id-duplicate",
              "error",
              'Bundle "' + label + '" -> Bundle ID',
              pathPrefix + ".id",
              'Duplicate bundle ID "' + b.id + '".',
              "Give every gift bundle a unique Bundle ID."
            )
          );
        } else {
          seenIds[b.id] = true;
        }
      } else if (ctx.requireBundleId) {
        issues.push(
          makeIssue(
            "bundle-id-missing",
            "error",
            'Bundle "' + label + '" -> Bundle ID',
            pathPrefix + ".id",
            'Bundle "' + label + '" is missing an id.',
            "Set a Bundle ID for this gift set."
          )
        );
      }

      if (!b.name || typeof b.name !== "string" || !b.name.trim()) {
        issues.push(
          makeIssue(
            "bundle-name-required",
            "error",
            "Bundle #" + (i + 1) + " -> Bundle name",
            pathPrefix + ".name",
            "Bundle #" + (i + 1) + " is missing a name.",
            "Enter a customer-facing Bundle name."
          )
        );
      }

      if (ctx.requireBundleBlurb && (!b.blurb || typeof b.blurb !== "string" || !b.blurb.trim())) {
        issues.push(
          makeIssue(
            "bundle-blurb-required",
            "error",
            'Bundle "' + label + '" -> Blurb',
            pathPrefix + ".blurb",
            'Bundle "' + label + '" is missing a blurb.',
            "Add a short description for this gift bundle."
          )
        );
      }

      if (!Array.isArray(b.productIds) || b.productIds.length < 2) {
        issues.push(
          makeIssue(
            "bundle-products-min",
            "error",
            'Bundle "' + label + '" -> Products in this bundle',
            pathPrefix + ".productIds",
            'Bundle "' + label + '" must include at least 2 products.',
            "Select at least 2 products for this gift bundle."
          )
        );
      } else if (productsMap) {
        var missingIds = b.productIds.filter(function (pid) {
          return !productsMap[pid];
        });
        if (missingIds.length) {
          issues.push(
            makeIssue(
              "bundle-dangling-product",
              ctx.liveDataUnavailable ? "warning" : "error",
              'Bundle "' + label + '" -> Products in this bundle',
              pathPrefix + ".productIds",
              'Bundle "' +
                label +
                '" references unknown product id(s): ' +
                missingIds.join(", ") +
                ".",
              "Remove the deleted product(s) and select active products."
            )
          );
        } else {
          var pricing = bundlePricing(b, productsMap);
          if (pricing) {
            if (!(pricing.bundlePrice < pricing.fullPrice)) {
              issues.push(
                makeIssue(
                  "bundle-price-inversion",
                  ctx.liveDataUnavailable ? "warning" : "error",
                  'Bundle "' + label + '" -> Bundle price',
                  pathPrefix + ".price",
                  'Bundle "' +
                    (b.id || label) +
                    '" costs $' +
                    pricing.bundlePrice.toFixed(2) +
                    " but its parts add up to $" +
                    pricing.fullPrice.toFixed(2) +
                    " — a gift set must be cheaper than buying the pieces separately.",
                  "Lower the bundle price below $" + pricing.fullPrice.toFixed(2) + "."
                )
              );
            } else if (ctx.includeBundleDiscountWarnings) {
              var pct = ((pricing.fullPrice - pricing.bundlePrice) / pricing.fullPrice) * 100;
              if (pct < BUNDLE_DISCOUNT_MIN_PCT || pct > BUNDLE_DISCOUNT_MAX_PCT) {
                issues.push(
                  makeIssue(
                    "bundle-discount-range",
                    "warning",
                    'Bundle "' + label + '" -> Bundle price',
                    pathPrefix + ".price",
                    'Bundle "' +
                      (b.id || label) +
                      '" now saves ' +
                      pct.toFixed(1) +
                      "% ($" +
                      pricing.bundlePrice.toFixed(2) +
                      " of $" +
                      pricing.fullPrice.toFixed(2) +
                      "), outside the usual " +
                      BUNDLE_DISCOUNT_MIN_PCT +
                      "–" +
                      BUNDLE_DISCOUNT_MAX_PCT +
                      "% range.",
                    "Double-check the bundle price to confirm the discount is intentional."
                  )
                );
              }
            }
          }
        }
      }

      if (
        b.discountPercent !== undefined &&
        b.discountPercent !== null &&
        (typeof b.discountPercent !== "number" ||
          !Number.isFinite(b.discountPercent) ||
          b.discountPercent < 0 ||
          b.discountPercent > 90)
      ) {
        issues.push(
          makeIssue(
            "bundle-discount-percent",
            "error",
            'Bundle "' + label + '" -> Discount percent',
            pathPrefix + ".discountPercent",
            'Bundle "' + label + '" discountPercent must be a number between 0 and 90.',
            "Enter a discount percentage between 0 and 90."
          )
        );
      } else if (ctx.requireDiscountPercent && typeof b.discountPercent !== "number") {
        issues.push(
          makeIssue(
            "bundle-discount-percent",
            "error",
            'Bundle "' + label + '" -> Discount percent',
            pathPrefix + ".discountPercent",
            'Bundle "' + label + '" discountPercent must be a number between 0 and 90.',
            "Enter a discount percentage between 0 and 90."
          )
        );
      }
    }

    return issues;
  }

  /**
   * Rule 12b: Journal post featuredProductId referential integrity.
   */
  function validateJournalPost(post, context) {
    var issues = [];
    if (!post || typeof post !== "object") return issues;
    var ctx = context || {};
    if (post.featuredProductId && ctx.productsById && !ctx.productsById[post.featuredProductId]) {
      issues.push(
        makeIssue(
          "journal-dangling-product",
          ctx.liveDataUnavailable ? "warning" : "error",
          "Featured product",
          "featuredProductId",
          "Journal post '" +
            (post.id || post.title || "(untitled)") +
            "' has featuredProductId '" +
            post.featuredProductId +
            "', which is not a product in products.json.",
          "Pick an existing product in Featured product, or clear the field."
        )
      );
    }
    return issues;
  }

  /**
   * Rule 12c: Quiz referential integrity (products, bundles, categories, concerns).
   */
  function validateQuizReferences(quiz, context) {
    var issues = [];
    if (!quiz) return issues;
    var questions = quiz.questions || quiz.steps || [];
    if (!Array.isArray(questions)) {
      issues.push(
        makeIssue(
          "quiz-questions-array",
          "error",
          "Questions",
          "questions",
          "Quiz questions must be an array.",
          "Fix the Questions list in the Quiz editor."
        )
      );
      return issues;
    }

    var ctx = context || {};
    var pMap = ctx.productsById || {};
    var cMap = ctx.categoriesById || {};
    var bMap = ctx.bundlesById || {};
    var vMap = ctx.concernsById || {};
    var refSeverity = ctx.liveDataUnavailable ? "warning" : "error";
    var hasProducts = Object.keys(pMap).length > 0 || Object.keys(bMap).length > 0;
    var hasBundles = Object.keys(bMap).length > 0;
    var hasCategories = Object.keys(cMap).length > 0;
    var hasConcerns = Object.keys(vMap).length > 0;

    for (var qIdx = 0; qIdx < questions.length; qIdx++) {
      var q = questions[qIdx];
      if (!q || typeof q !== "object") {
        issues.push(
          makeIssue(
            "quiz-question-object",
            "error",
            "Question #" + (qIdx + 1),
            "questions." + qIdx,
            "Quiz question at index " + qIdx + " must be an object.",
            "Remove or fix the malformed quiz question."
          )
        );
        continue;
      }
      var options = q.options || [];
      if (!Array.isArray(options)) {
        issues.push(
          makeIssue(
            "quiz-options-array",
            "error",
            "Question '" + (q.id || qIdx) + "' -> Answers",
            "questions." + qIdx + ".options",
            "Quiz question '" + (q.id || qIdx) + "' options must be an array.",
            "Fix the Answers list for this question."
          )
        );
        continue;
      }
      for (var optIdx = 0; optIdx < options.length; optIdx++) {
        var opt = options[optIdx];
        var optPath = "questions." + qIdx + ".options." + optIdx;
        if (!opt || typeof opt !== "object") {
          issues.push(
            makeIssue(
              "quiz-option-object",
              "error",
              "Question '" + (q.id || qIdx) + "' -> Answer #" + (optIdx + 1),
              optPath,
              "Quiz question '" + (q.id || qIdx) + "' option at index " + optIdx + " must be an object.",
              "Remove or fix the malformed answer."
            )
          );
          continue;
        }
        if (Array.isArray(opt.recommendedProductIds) && (hasProducts || ctx.strictRefs)) {
          for (var rp = 0; rp < opt.recommendedProductIds.length; rp++) {
            var pid = opt.recommendedProductIds[rp];
            if (!pMap[pid] && !bMap[pid]) {
              issues.push(
                makeIssue(
                  "quiz-dangling-product",
                  refSeverity,
                  "Quiz answer '" + (opt.label || opt.value || optIdx) + "' -> Recommended products",
                  optPath + ".recommendedProductIds",
                  "Quiz option '" +
                    (opt.value || optIdx) +
                    "' in question '" +
                    (q.id || qIdx) +
                    "' references unknown product/bundle ID: '" +
                    pid +
                    "'.",
                  "Remove '" + pid + "' and pick an existing product."
                )
              );
            }
          }
        }
        if (Array.isArray(opt.recommendedBundleIds) && (hasBundles || ctx.strictRefs)) {
          for (var rb = 0; rb < opt.recommendedBundleIds.length; rb++) {
            var bid = opt.recommendedBundleIds[rb];
            if (!bMap[bid]) {
              issues.push(
                makeIssue(
                  "quiz-dangling-bundle",
                  refSeverity,
                  "Quiz answer '" + (opt.label || opt.value || optIdx) + "' -> Recommended bundles",
                  optPath + ".recommendedBundleIds",
                  "Quiz option '" +
                    (opt.value || optIdx) +
                    "' in question '" +
                    (q.id || qIdx) +
                    "' references unknown gift set ID: '" +
                    bid +
                    "'.",
                  "Remove '" + bid + "' and pick an existing gift bundle."
                )
              );
            }
          }
        }
        if (Array.isArray(opt.categories) && hasCategories) {
          for (var rc = 0; rc < opt.categories.length; rc++) {
            var cat = opt.categories[rc];
            if (!cMap[cat]) {
              issues.push(
                makeIssue(
                  "quiz-dangling-category",
                  refSeverity,
                  "Quiz answer '" + (opt.label || opt.value || optIdx) + "' -> Recommended categories",
                  optPath + ".categories",
                  "Quiz option '" +
                    (opt.value || optIdx) +
                    "' in question '" +
                    (q.id || qIdx) +
                    "' references unknown category ID: '" +
                    cat +
                    "'.",
                  "Remove '" + cat + "' and select an existing category."
                )
              );
            }
          }
        }
        if (Array.isArray(opt.concerns) && hasConcerns) {
          for (var rv = 0; rv < opt.concerns.length; rv++) {
            var con = opt.concerns[rv];
            if (!vMap[con]) {
              issues.push(
                makeIssue(
                  "quiz-dangling-concern",
                  refSeverity,
                  "Quiz answer '" + (opt.label || opt.value || optIdx) + "' -> Concerns",
                  optPath + ".concerns",
                  "Quiz option '" +
                    (opt.value || optIdx) +
                    "' in question '" +
                    (q.id || qIdx) +
                    "' references unknown concern/vibe ID: '" +
                    con +
                    "'.",
                  "Remove '" + con + "' and select an existing concern."
                )
              );
            }
          }
        }
        var shopConcern = opt.shopConcern;
        if (shopConcern != null && shopConcern !== "") {
          if (typeof shopConcern !== "string" || (hasConcerns && !vMap[shopConcern])) {
            issues.push(
              makeIssue(
                "quiz-dangling-shop-concern",
                refSeverity,
                "Quiz answer '" + (opt.label || opt.value || optIdx) + "' -> Shop shelf",
                optPath + ".shopConcern",
                "Quiz option '" +
                  (opt.value || optIdx) +
                  "' in question '" +
                  (q.id || qIdx) +
                  "' opens unknown shop shelf (shopConcern): '" +
                  shopConcern +
                  "'.",
                "Select an existing vibe/concern shelf or clear the field."
              )
            );
          }
        }
      }
    }

    return issues;
  }

  /**
   * Rule 12d: Inbound reference check when saving an existing product as a draft.
   * Blocks drafting if active products (pairsWith), bundles, quiz options,
   * customer reviews, or published journal posts still reference the product.
   * Emits non-blocking warnings for catalog-config productOrder and social-feed posts.
   * Fails open with a non-blocking warning when live reference data is unavailable.
   */
  function validateProductDraftReferences(product, context) {
    var issues = [];
    if (!product || typeof product !== "object" || product.draft !== true) return issues;
    var id = typeof product.id === "string" ? product.id.trim() : "";
    if (!id) return issues;

    var ctx = context || {};
    var productLabel = product.name || id;
    var refSeverity = ctx.liveDataUnavailable ? "warning" : "error";

    if (ctx.liveDataUnavailable) {
      issues.push(
        makeIssue(
          "product-draft-live-data-unavailable",
          "warning",
          "Save as draft",
          "draft",
          "Live store reference data could not be loaded, so inbound links to '" +
            productLabel +
            "' could not be fully checked.",
          "You can still save as draft, but double-check bundles, paired products, quiz answers, reviews, and journal posts so publishing stays green."
        )
      );
    }

    // 1. Other published products' pairsWith
    var products = Array.isArray(ctx.products) ? ctx.products : [];
    for (var p = 0; p < products.length; p++) {
      var other = products[p];
      if (!other || !other.id || other.id === id || other.draft === true) continue;
      if (Array.isArray(other.pairsWith) && other.pairsWith.indexOf(id) !== -1) {
        var otherLabel = other.name || other.id;
        issues.push(
          makeIssue(
            "product-draft-referenced-pairs-with",
            refSeverity,
            "Save as draft",
            "draft",
            "Paired product '" +
              otherLabel +
              "' (" +
              other.id +
              ") still lists '" +
              productLabel +
              "' under Pairs well with.",
            "Open '" +
              otherLabel +
              "' in Products, remove '" +
              productLabel +
              "' from Pairs well with, and save it before hiding this product."
          )
        );
      }
    }

    // 2. catalog-config.json bundles
    var bundles = Array.isArray(ctx.bundles) ? ctx.bundles : [];
    for (var b = 0; b < bundles.length; b++) {
      var bundle = bundles[b];
      if (!bundle || !Array.isArray(bundle.productIds)) continue;
      if (bundle.productIds.indexOf(id) !== -1) {
        var bundleLabel = bundle.name || bundle.id || "Gift Bundle #" + (b + 1);
        issues.push(
          makeIssue(
            "product-draft-referenced-bundle",
            refSeverity,
            "Save as draft",
            "draft",
            "Gift bundle '" +
              bundleLabel +
              "' still includes '" +
              productLabel +
              "'.",
            "Open Shop & Catalog Settings -> Gift Bundles, remove '" +
              productLabel +
              "' from '" +
              bundleLabel +
              "', and save before hiding this product."
          )
        );
      }
    }

    // 3. quiz.json options
    var quiz = ctx.quiz && typeof ctx.quiz === "object" ? ctx.quiz : null;
    var questions = quiz ? quiz.questions || quiz.steps || [] : [];
    if (Array.isArray(questions)) {
      for (var qIdx = 0; qIdx < questions.length; qIdx++) {
        var q = questions[qIdx];
        if (!q || !Array.isArray(q.options)) continue;
        var qLabel = q.title || q.id || "Question #" + (qIdx + 1);
        for (var oIdx = 0; oIdx < q.options.length; oIdx++) {
          var opt = q.options[oIdx];
          if (!opt || !Array.isArray(opt.recommendedProductIds)) continue;
          if (opt.recommendedProductIds.indexOf(id) !== -1) {
            var optLabel = opt.label || opt.value || "Option #" + (oIdx + 1);
            issues.push(
              makeIssue(
                "product-draft-referenced-quiz",
                refSeverity,
                "Save as draft",
                "draft",
                "Quiz answer '" +
                  optLabel +
                  "' (" +
                  qLabel +
                  ") still recommends '" +
                  productLabel +
                  "'.",
                "Open Apothecary Quiz, remove '" +
                  productLabel +
                  "' from answer '" +
                  optLabel +
                  "', and save before hiding this product."
              )
            );
          }
        }
      }
    }

    // 4. site-reviews.json reviews
    var reviews = Array.isArray(ctx.siteReviews) ? ctx.siteReviews : [];
    for (var r = 0; r < reviews.length; r++) {
      var rev = reviews[r];
      if (!rev || rev.productId !== id) continue;
      var reviewer = rev.name || rev.author || rev.id || "Customer review #" + (r + 1);
      issues.push(
        makeIssue(
          "product-draft-referenced-review",
          refSeverity,
          "Save as draft",
          "draft",
          "Customer review by '" +
            reviewer +
            "' is still attached to '" +
            productLabel +
            "'.",
          "Open Customer Reviews and remove or reassign the review by '" +
            reviewer +
            "' before hiding this product."
        )
      );
    }

    // 5. Published journal posts (featuredProductId)
    var journalPosts = Array.isArray(ctx.journalPosts) ? ctx.journalPosts : [];
    for (var j = 0; j < journalPosts.length; j++) {
      var post = journalPosts[j];
      if (!post || post.draft === true || post.featuredProductId !== id) continue;
      var postLabel = post.title || post.id || "Journal post #" + (j + 1);
      issues.push(
        makeIssue(
          "product-draft-referenced-journal",
          refSeverity,
          "Save as draft",
          "draft",
          "Journal post '" +
            postLabel +
            "' still features '" +
            productLabel +
            "'.",
          "Open Apothecary Journal -> '" +
            postLabel +
            "' and clear or change its Featured product before hiding this product."
        )
      );
    }

    // 6. Non-blocking warning: catalog-config.json productOrder
    if (Array.isArray(ctx.productOrder) && ctx.productOrder.indexOf(id) !== -1) {
      issues.push(
        makeIssue(
          "product-draft-referenced-product-order",
          "warning",
          "Save as draft",
          "draft",
          "'" +
            productLabel +
            "' is still listed in Shop & Catalog Settings -> Product display order.",
          "No action required to save — the build skips draft items automatically, or you can remove it from Product display order anytime."
        )
      );
    }

    // 7. Non-blocking warning: social-feed.json posts
    var socialPosts = Array.isArray(ctx.socialFeedPosts) ? ctx.socialFeedPosts : [];
    for (var s = 0; s < socialPosts.length; s++) {
      var sp = socialPosts[s];
      if (!sp || sp.productId !== id) continue;
      var spLabel = sp.id || sp.productName || "Social post #" + (s + 1);
      issues.push(
        makeIssue(
          "product-draft-referenced-social-feed",
          "warning",
          "Save as draft",
          "draft",
          "Social feed post '" +
            spLabel +
            "' still tags '" +
            productLabel +
            "'.",
          "Optional: update or remove that post in Social Feed so shoppers aren't sent to a hidden product."
        )
      );
    }

    return issues;
  }

  /**
   * Validates a single product entry, including cross-checking any bundles that
   * include this product (so lowering a product's price below a bundle price is
   * caught immediately at save time) and checking inbound references when saving
   * an existing product as a draft.
   */
  function validateProduct(product, context) {
    var ctx = context || {};
    var issues = []
      .concat(validateProductPrice(product))
      .concat(validateProductVariants(product))
      .concat(validateProductSale(product))
      .concat(validateProductRating(product, ctx))
      .concat(validatePairsWithProduct(product, ctx))
      .concat(validateProductDraftReferences(product, ctx));

    // Check bundles containing this product with its updated price (only when live)
    if (product && product.draft !== true && product.id && Array.isArray(ctx.bundles) && ctx.productsById) {
      var updatedMap = Object.assign({}, ctx.productsById);
      updatedMap[product.id] = product;
      var affectedBundles = ctx.bundles.filter(function (b) {
        return b && Array.isArray(b.productIds) && b.productIds.indexOf(product.id) !== -1;
      });
      if (affectedBundles.length) {
        var bundleIssues = validateBundles(affectedBundles, {
          productsById: updatedMap,
          liveDataUnavailable: ctx.liveDataUnavailable
        });
        for (var i = 0; i < bundleIssues.length; i++) {
          if (bundleIssues[i].ruleId === "bundle-price-inversion") {
            issues.push(bundleIssues[i]);
          }
        }
      }
    }

    return issues;
  }

  /**
   * Validates the storeConfig singleton (assets/data/catalog-config.json).
   */
  function validateStoreConfig(configData, context) {
    var ctx = context || {};
    var data = configData || {};
    var categoryIds = Array.isArray(data.categories)
      ? data.categories
          .map(function (c) {
            return c && c.id;
          })
          .filter(Boolean)
      : ctx.categoryIds || [];

    return []
      .concat(validateCategorySales(data.sales, categoryIds))
      .concat(validateVolumePricing(data.volumePricing, categoryIds, ctx.products))
      .concat(
        validateBundles(data.bundles, {
          productsById: ctx.productsById,
          liveDataUnavailable: ctx.liveDataUnavailable,
          includeBundleDiscountWarnings: true
        })
      );
  }

  /**
   * Validates the content singleton (assets/data/content.json).
   */
  function validateContent(contentData) {
    if (!contentData || typeof contentData !== "object") return [];
    var search = contentData.search;
    if (!search || typeof search !== "object") return [];
    return validateSearchExtraSynonyms(search.extraSynonyms);
  }

  /**
   * Unified entry-point for Sveltia CMS preSave validation.
   * @param {string} target - "products" | "storeConfig" | "events" | "content" | "journal" | "quiz"
   * @param {Object} data - Plain JS entry data object
   * @param {Object} [context] - Optional cross-file context ({ products, productsById, bundles, bundlesById, categoriesById, concernsById, siteReviews, reviewedProductIds, etsyListingIds, liveDataUnavailable })
   */
  function validateEntry(target, data, context) {
    var issues = [];
    if (target === "products" || target === "product") {
      issues = validateProduct(data, context);
    } else if (target === "storeConfig") {
      issues = validateStoreConfig(data, context);
    } else if (target === "events") {
      issues = validateEventDateRanges(data);
    } else if (target === "content") {
      issues = validateContent(data);
    } else if (target === "journal") {
      issues = validateJournalPost(data, context);
    } else if (target === "quiz") {
      issues = validateQuizReferences(data, context);
    }

    var errors = issues.filter(function (item) {
      return item.severity === "error";
    });
    var warnings = issues.filter(function (item) {
      return item.severity !== "error";
    });
    return {
      valid: errors.length === 0,
      errors: errors,
      warnings: warnings,
      issues: issues
    };
  }

  var api = {
    ISO_DAY_RE: ISO_DAY_RE,
    OZ_LABEL_RE: OZ_LABEL_RE,
    FORBIDDEN_VARIANT_CHARS_RE: FORBIDDEN_VARIANT_CHARS_RE,
    SEARCH_SYNONYM_BANNED: SEARCH_SYNONYM_BANNED,
    BUNDLE_DISCOUNT_MIN_PCT: BUNDLE_DISCOUNT_MIN_PCT,
    BUNDLE_DISCOUNT_MAX_PCT: BUNDLE_DISCOUNT_MAX_PCT,
    malformedOzFragments: malformedOzFragments,
    optionStockKey: optionStockKey,
    normalizeSynonymKey: normalizeSynonymKey,
    bundlePricing: bundlePricing,
    validateProductPrice: validateProductPrice,
    validateProductVariants: validateProductVariants,
    validateProductSale: validateProductSale,
    validateProductRating: validateProductRating,
    validatePairsWithProduct: validatePairsWithProduct,
    validateCategorySales: validateCategorySales,
    validateVolumePricing: validateVolumePricing,
    validateSearchExtraSynonyms: validateSearchExtraSynonyms,
    validateEventDateRanges: validateEventDateRanges,
    validateBundles: validateBundles,
    validateJournalPost: validateJournalPost,
    validateQuizReferences: validateQuizReferences,
    validateProductDraftReferences: validateProductDraftReferences,
    validateProduct: validateProduct,
    validateStoreConfig: validateStoreConfig,
    validateContent: validateContent,
    validateEntry: validateEntry
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.CmsValidationRules = api;
  }
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null);
