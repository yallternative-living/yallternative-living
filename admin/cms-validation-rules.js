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

  function loadModule(globalName, modulePath) {
    try {
      return (
        (root && root[globalName]) || (typeof require === "function" ? require(modulePath) : null)
      );
    } catch {
      return null;
    }
  }

  var sharedUtils = loadModule("YL_UTILS", "../assets/js/storefront-utils.js");
  var cardUtils = loadModule("YL_CARD_UTILS", "../assets/js/product-card-utils.js");
  var workshopUtils = loadModule("YL_WORKSHOP_UTILS", "../assets/js/workshop-utils.js");
  var searchQueryPolicy = loadModule("SearchQueryPolicy", "./search-query-policy.js");

  function safeLinkUrl(url) {
    if (sharedUtils && typeof sharedUtils.safeLinkUrl === "function") {
      return sharedUtils.safeLinkUrl(url);
    }
    // eslint-disable-next-line no-control-regex
    var s = url ? String(url).replace(/[\u0000-\u0020\u007f]+/g, "") : "";
    var m = /^([a-z][a-z0-9+.-]*):/i.exec(s);
    return !s || (m && !/^(https?|mailto)$/i.test(m[1])) ? "" : s;
  }

  function workshopSpotsGiven(v) {
    if (workshopUtils && typeof workshopUtils.workshopSpotsGiven === "function") {
      return workshopUtils.workshopSpotsGiven(v);
    }
    return typeof v === "number" || (typeof v === "string" && v.trim() !== "");
  }

  function workshopSellsOnSite(w) {
    if (workshopUtils && typeof workshopUtils.workshopSellsOnSite === "function") {
      return workshopUtils.workshopSellsOnSite(w);
    }
    if (!w || typeof w !== "object" || (typeof w.ticketUrl === "string" && w.ticketUrl.trim())) {
      return false;
    }
    var p = +w.price;
    var s = +w.spots;
    return workshopSpotsGiven(w.spots) && isFinite(p) && p > 0 && Number.isInteger(s) && s >= 0;
  }

  function instagramPermalink(url) {
    if (sharedUtils && typeof sharedUtils.instagramPermalink === "function") {
      return sharedUtils.instagramPermalink(url);
    }
    if (cardUtils && typeof cardUtils.instagramPermalink === "function") {
      return cardUtils.instagramPermalink(url);
    }
    var cleaned = url ? String(url).trim() : "";
    return /^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv)\/[A-Za-z0-9_-]+(?:\/)?(?:[?#].*)?$/i.test(
      cleaned
    )
      ? cleaned
      : "";
  }

  var ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  var OZ_LABEL_RE = /(\d)(\s*)(oz)\b/gi;
  var FORBIDDEN_VARIANT_CHARS_RE = /[[\]|]/;
  var GIFT_CARD_OPTION_LABEL_RE = /^Preset \$\d+(?:\.\d{1,2})?$/;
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
  var SERP_TITLE_MAX = 60;
  var SERP_DESC_MAX = 155;
  var INGREDIENTS_EXEMPT_CATEGORIES = ["apparel", "gift-cards"];
  var ALLOWED_IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];

  var VEGAN_BEESWAX_RE = /\bbeeswax\b|\bcera\s+alba\b/i;
  var VEGAN_LANOLIN_RE = /\blanolin\b/i;
  var METHYLISOTHIAZOLINONE_RE = /methylisothiazolinone/i;
  var PURE_ESSENTIAL_OILS_RE = /pure\s+essential\s+oils/i;
  var SYNTHETIC_PRESERVATIVE_RE = /germall|preservative|phenoxyethanol|diazolidinyl|urea/i;
  var PET_SAFETY_CLAIM_RE = /safe (?:around|for) pets|pet[- ]safe|safe around cats/i;
  var QUIZ_PRESCRIPTION_RE = /prescription/i;
  var SHIPPING_FAQ_QUESTION_RE = /ship|processing/i;
  var SHIPPING_FAQ_DEFERRAL_RE = /check the (?:specific )?product (?:description|page)/i;
  var SHIPPING_FAQ_OVER_DOLLAR_RE = /(?:orders?|shipping)[^<.]{0,40}\bover \$\d/i;
  var ANNOUNCEMENT_OVER_DOLLAR_RE = /over \$\d/i;
  var FREE_SHIPPING_PROMISE_RE = /orders of \$(\d+(?:\.\d+)?) or more/gi;

  var SITE_SOCIAL_CHANNELS = {
    instagram: "Instagram",
    tiktok: "TikTok",
    facebook: "Facebook",
    etsy: "Etsy shop",
    pinterest: "Pinterest",
    youtube: "YouTube"
  };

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

  function normalizeSquareSku(value) {
    return String(value == null ? "" : value)
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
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

  function formatDisplayValue(value) {
    if (value === null || value === undefined) return "blank";
    if (typeof value === "string") {
      var trimmed = value.trim();
      return trimmed ? '"' + trimmed + '"' : "blank";
    }
    if (typeof value === "number") {
      if (Number.isNaN(value)) return "not a number";
      if (!Number.isFinite(value)) return "not a valid number";
      return String(value);
    }
    if (typeof value === "boolean") {
      return String(value);
    }
    if (Array.isArray(value)) {
      return value.length === 0 ? "blank" : "a list";
    }
    if (typeof value === "object") {
      return "an unexpected value";
    }
    return String(value);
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
          "Product price must be greater than $0 (currently " + formatDisplayValue(price) + ").",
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
    var productId = typeof product.id === "string" ? product.id.trim() : "";
    var isGiftCard = productId === "yallternative-gift-card" || product.category === "gift-cards";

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

        if (isGiftCard && !GIFT_CARD_OPTION_LABEL_RE.test(optLabel)) {
          issues.push(
            makeIssue(
              "variant-label-gift-card-preset",
              "error",
              'Option name ("' + optLabel + '")',
              optPath + ".label",
              'Gift card option name "' +
                optLabel +
                '" must start with "Preset $" followed by a dollar amount.',
              'Rename the option to "Preset $" followed by the dollar amount (for example, "Preset $25" or "Preset $50").'
            )
          );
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
          "Sale price (currently " +
            formatDisplayValue(s.price) +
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

  function getDraftProduct(ctx, productId) {
    if (
      !ctx ||
      !ctx.draftProductsById ||
      typeof ctx.draftProductsById !== "object" ||
      !productId ||
      !Object.prototype.hasOwnProperty.call(ctx.draftProductsById, productId)
    ) {
      return null;
    }
    return ctx.draftProductsById[productId] || null;
  }

  /**
   * Rule 11: pairsWith self-pairing, valid product IDs, and optional ritualTitle.
   * Both pairsWith and ritualTitle are optional (required: false in admin/config.yml)
   * and may be omitted or blank.
   */
  function validatePairsWithProduct(product, context) {
    var issues = [];
    if (!product || typeof product !== "object") {
      return issues;
    }
    var ctx = context || {};
    var id = product.id || "unknown";

    if (product.pairsWith !== undefined && product.pairsWith !== null) {
      if (!Array.isArray(product.pairsWith)) {
        issues.push(
          makeIssue(
            "pairs-with-array",
            "error",
            "Pairs well with",
            "pairsWith",
            "Product '" + id + "' Pairs well with must be a list of products.",
            "Pick paired products from the list or leave it empty."
          )
        );
      } else {
        for (var i = 0; i < product.pairsWith.length; i++) {
          var pairedId = product.pairsWith[i];
          if (typeof pairedId !== "string" || !pairedId.trim()) {
            issues.push(
              makeIssue(
                "pairs-with-unknown-id",
                "error",
                "Pairs well with",
                "pairsWith." + i,
                "Product '" +
                  id +
                  "' Pairs well with contains an empty or invalid product selection.",
                "Remove the blank entry and select an existing product."
              )
            );
          } else if (product.id && pairedId === product.id) {
            issues.push(
              makeIssue(
                "pairs-with-self",
                "error",
                "Pairs well with",
                "pairsWith." + i,
                "Product '" + id + "' cannot pair with itself in Pairs well with.",
                "Remove this product from its own Pairs well with list."
              )
            );
          } else if (ctx.productsById && !ctx.productsById[pairedId]) {
            var draftPaired = getDraftProduct(ctx, pairedId);
            if (draftPaired) {
              var draftPairedLabel = draftPaired.name || pairedId;
              issues.push(
                makeIssue(
                  "pairs-with-draft-product",
                  "warning",
                  "Pairs well with",
                  "pairsWith." + i,
                  "Product '" +
                    id +
                    "' Pairs well with references '" +
                    draftPairedLabel +
                    "' (" +
                    pairedId +
                    "), which is currently saved as a draft.",
                  "The live storefront pauses this pairing automatically while '" +
                    draftPairedLabel +
                    "' is a draft — keep this selection so it restores automatically when you publish it again."
                )
              );
            } else {
              issues.push(
                makeIssue(
                  "pairs-with-unknown-id",
                  ctx.liveDataUnavailable ? "warning" : "error",
                  "Pairs well with",
                  "pairsWith." + i,
                  "Product '" +
                    id +
                    "' Pairs well with references an unknown product: '" +
                    pairedId +
                    "'.",
                  "Remove '" + pairedId + "' and select an existing product."
                )
              );
            }
          }
        }
      }
    }

    if (
      product.ritualTitle !== undefined &&
      product.ritualTitle !== null &&
      product.ritualTitle !== ""
    ) {
      if (typeof product.ritualTitle !== "string" || !product.ritualTitle.trim()) {
        issues.push(
          makeIssue(
            "pairs-with-ritual-title",
            "error",
            "Ritual section headline",
            "ritualTitle",
            "Product '" +
              id +
              "' Ritual section headline must be a non-empty text value or left blank.",
            "Enter a heading for the paired products section, or clear the field to use the default."
          )
        );
      }
    }

    return issues;
  }

  /**
   * Optional product.estimatedBatchDate validation.
   * Field is required: false in admin/config.yml (even on comingSoon products),
   * so omitted, null, or blank string values are valid; populated values must be
   * non-whitespace strings.
   */
  function validateProductEstimatedBatchDate(product) {
    var issues = [];
    if (!product || typeof product !== "object") {
      return issues;
    }
    var val = product.estimatedBatchDate;
    if (val === undefined || val === null || val === "") {
      return issues;
    }
    var id = product.id || "unknown";
    if (typeof val !== "string" || !val.trim()) {
      issues.push(
        makeIssue(
          "product-estimated-batch-date",
          "error",
          "Expected launch or restock",
          "estimatedBatchDate",
          "Product '" +
            id +
            "' Expected launch or restock must be a non-empty text value or left blank.",
          "Enter an expected launch or restock date (e.g. Early Autumn 2026), or clear the field."
        )
      );
    }
    return issues;
  }

  /**
   * Validates content.json site.seasonalNotice.
   * When enabled is true, text must be a non-empty string.
   * When enabled is false (or omitted), text may be omitted or blank.
   */
  function validateSeasonalNotice(seasonalNotice) {
    var issues = [];
    if (seasonalNotice === undefined || seasonalNotice === null) {
      return issues;
    }
    if (typeof seasonalNotice !== "object" || Array.isArray(seasonalNotice)) {
      issues.push(
        makeIssue(
          "seasonal-notice-object",
          "error",
          "Seasonal notice",
          "site.seasonalNotice",
          "site.seasonalNotice must be an object.",
          "Fix the Seasonal notice settings under Site Settings."
        )
      );
      return issues;
    }
    if (seasonalNotice.enabled !== undefined && typeof seasonalNotice.enabled !== "boolean") {
      issues.push(
        makeIssue(
          "seasonal-notice-enabled",
          "error",
          "Turn on seasonal notice",
          "site.seasonalNotice.enabled",
          "site.seasonalNotice.enabled must be true or false.",
          "Toggle 'Turn on seasonal notice' on or off."
        )
      );
    }
    if (seasonalNotice.showInCart !== undefined && typeof seasonalNotice.showInCart !== "boolean") {
      issues.push(
        makeIssue(
          "seasonal-notice-show-in-cart",
          "error",
          "Show in cart drawer",
          "site.seasonalNotice.showInCart",
          "site.seasonalNotice.showInCart must be true or false.",
          "Toggle 'Show in cart drawer' on or off."
        )
      );
    }
    if (
      seasonalNotice.showInHeader !== undefined &&
      typeof seasonalNotice.showInHeader !== "boolean"
    ) {
      issues.push(
        makeIssue(
          "seasonal-notice-show-in-header",
          "error",
          "Show banner at top of site",
          "site.seasonalNotice.showInHeader",
          "site.seasonalNotice.showInHeader must be true or false.",
          "Toggle 'Show banner at top of site' on or off."
        )
      );
    }
    if (
      seasonalNotice.text !== undefined &&
      seasonalNotice.text !== null &&
      typeof seasonalNotice.text !== "string"
    ) {
      issues.push(
        makeIssue(
          "seasonal-notice-text-type",
          "error",
          "Notice message",
          "site.seasonalNotice.text",
          "site.seasonalNotice.text must be a text string.",
          "Enter a short notice message or clear the field."
        )
      );
    } else if (
      seasonalNotice.enabled === true &&
      (typeof seasonalNotice.text !== "string" || !seasonalNotice.text.trim())
    ) {
      issues.push(
        makeIssue(
          "seasonal-notice-text-required",
          "error",
          "Notice message",
          "site.seasonalNotice.text",
          "Seasonal notice is turned on, so Notice message cannot be blank.",
          "Enter a notice message to display to shoppers, or turn off 'Turn on seasonal notice'."
        )
      );
    }
    if (
      seasonalNotice.link !== undefined &&
      seasonalNotice.link !== null &&
      typeof seasonalNotice.link !== "string"
    ) {
      issues.push(
        makeIssue(
          "seasonal-notice-link-type",
          "error",
          "Notice link (optional)",
          "site.seasonalNotice.link",
          "site.seasonalNotice.link must be a text string.",
          "Enter a page path or URL (e.g. events.html), or leave the field blank."
        )
      );
    } else if (
      typeof seasonalNotice.link === "string" &&
      seasonalNotice.link.trim() &&
      /^(?!https?:|mailto:)[a-z][a-z0-9+.-]*:/i.test(
        seasonalNotice.link.replace(/[\0- \x7f]+/g, "")
      )
    ) {
      issues.push(
        makeIssue(
          "seasonal-notice-link-scheme",
          "error",
          "Notice link (optional)",
          "site.seasonalNotice.link",
          "site.seasonalNotice.link uses an unsafe URL scheme.",
          "Use a relative page path (e.g. events.html) or an https:// URL."
        )
      );
    }
    return issues;
  }

  /**
   * Validates content.json site.social.
   * Any platform URL may be omitted or blank to hide it; every populated URL
   * must be a string starting with https://.
   */
  function validateSiteSocial(social) {
    var issues = [];
    if (social === undefined || social === null) {
      return issues;
    }
    if (typeof social !== "object" || Array.isArray(social)) {
      issues.push(
        makeIssue(
          "site-social-object",
          "error",
          "Social profile links",
          "site.social",
          "site.social must be an object.",
          "Fix the Social profile links under Site Settings."
        )
      );
      return issues;
    }
    var keys = Object.keys(social);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var val = social[key];
      if (val === undefined || val === null || val === "") {
        continue;
      }
      var label = SITE_SOCIAL_CHANNELS[key] || key;
      if (
        typeof val !== "string" ||
        !val.startsWith("https://") ||
        val.trim().length <= "https://".length
      ) {
        issues.push(
          makeIssue(
            "site-social-url",
            "error",
            "Social profile links -> " + label,
            "site.social." + key,
            "Social link '" +
              label +
              "' must start with https:// (currently " +
              formatDisplayValue(val) +
              ").",
            "Enter a full https:// URL for " + label + ", or leave the field blank to hide it."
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
            "Volume pricing rule #" + (idx + 1) + ": missing or invalid id.",
            "Fill in the Deal name and save again — Deal ID is generated automatically from the Deal name."
          )
        );
      } else if (seenRuleIds[r.id]) {
        issues.push(
          makeIssue(
            "volume-pricing-id-duplicate",
            "error",
            "Multi-buy deal #" + (idx + 1) + " -> Deal ID",
            pathPrefix + ".id",
            "Volume pricing rule #" + (idx + 1) + ": duplicate id '" + r.id + "'.",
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
            "Volume pricing rule '" + tag + "': missing or empty name.",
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
            "Volume pricing rule '" + tag + "': invalid category '" + r.category + "'.",
            "Select a valid product category."
          )
        );
      }

      if (
        typeof r.minQuantity !== "number" ||
        !Number.isFinite(r.minQuantity) ||
        r.minQuantity < 2
      ) {
        issues.push(
          makeIssue(
            "volume-pricing-min-qty",
            "error",
            "Multi-buy deal (" + tag + ") -> Minimum quantity",
            pathPrefix + ".minQuantity",
            "Volume pricing rule '" + tag + "': minQuantity must be a number >= 2.",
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
            "Volume pricing rule '" + tag + "': unitPrice must be a positive number.",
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
            "Volume pricing rule '" + tag + "': label must be a non-empty string.",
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
            "Volume pricing rule '" + tag + "': enabled must be a boolean if specified.",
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
              "Multi-buy deal '" + tag + "': Qualifying variant cannot contain [, ], or |.",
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
                "Multi-buy deal '" +
                  tag +
                  '\': Qualifying variant must use the "N oz" form (currently ' +
                  formatDisplayValue(r.qualifyingVariant) +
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
   * Checks whether a single product is sellable and eligible for the
   * Build-Your-Own Box, matching assets/js/shop-tools.js and
   * workers/checkout.js (in stock, not draft, not coming soon, not the gift
   * card, at least one open variant option when variants exist, and matching
   * eligibleCategories when specified).
   */
  function isCustomBoxEligibleProduct(product, eligibleCategories) {
    if (!product || typeof product !== "object") return false;
    if (product.draft === true) return false;
    if (product.comingSoon) return false;
    if (product.inStock === false) return false;
    if (typeof product.stock === "number" && product.stock <= 0) return false;
    if (product.id === "yallternative-gift-card") return false;
    var options =
      product.variants && Array.isArray(product.variants.options) ? product.variants.options : [];
    if (options.length > 0) {
      var hasOpenOption = options.some(function (opt) {
        return opt && typeof opt.label === "string" && opt.label.trim() && !opt.soldOut;
      });
      if (!hasOpenOption) return false;
    }
    var cats = Array.isArray(eligibleCategories) ? eligibleCategories : [];
    if (cats.length > 0 && cats.indexOf(product.category) === -1) return false;
    return true;
  }

  /**
   * Counts how many products in a list qualify for the given Build-Your-Own Box
   * configuration.
   */
  function countEligibleCustomBoxProducts(products, customBox) {
    if (!Array.isArray(products)) return 0;
    var cats =
      customBox && typeof customBox === "object" && Array.isArray(customBox.eligibleCategories)
        ? customBox.eligibleCategories
        : [];
    var count = 0;
    for (var i = 0; i < products.length; i++) {
      if (isCustomBoxEligibleProduct(products[i], cats)) count++;
    }
    return count;
  }

  /**
   * Validates Build-Your-Own Box settings (shop.customBox):
   * - minItems and maxItems must be integers from 2 to 20 with minItems <= maxItems
   * - discountPercent must be a number from 0 to 90
   * - eligibleCategories (when provided) must only contain known category IDs
   * - at least minItems sellable eligible products must exist when live product
   *   data is available (non-blocking warning when live product data is unavailable)
   */
  function validateCustomBox(customBox, categoryIds, products, options) {
    var issues = [];
    if (customBox === null || customBox === undefined) return issues;
    var opts = options || {};

    if (typeof customBox !== "object" || Array.isArray(customBox)) {
      issues.push(
        makeIssue(
          "custom-box-object",
          "error",
          "Build-Your-Own Box",
          "shop.customBox",
          "Build-Your-Own Box settings are malformed and could not be read.",
          "Re-enter the Build-Your-Own Box limits, discount, and categories in Shop & Catalog Settings."
        )
      );
      return issues;
    }

    var minItems = customBox.minItems;
    var maxItems = customBox.maxItems;
    var minValid =
      typeof minItems === "number" && Number.isInteger(minItems) && minItems >= 2 && minItems <= 20;
    var maxValid =
      typeof maxItems === "number" && Number.isInteger(maxItems) && maxItems >= 2 && maxItems <= 20;

    if (!minValid) {
      issues.push(
        makeIssue(
          "custom-box-min-items",
          "error",
          "Build-Your-Own Box -> Minimum items in a box",
          "shop.customBox.minItems",
          "Minimum items in a box must be a whole number from 2 to 20.",
          "Set Minimum items in a box to a whole number between 2 and 20."
        )
      );
    }

    if (!maxValid) {
      issues.push(
        makeIssue(
          "custom-box-max-items",
          "error",
          "Build-Your-Own Box -> Maximum items in a box",
          "shop.customBox.maxItems",
          "Maximum items in a box must be a whole number from 2 to 20.",
          "Set Maximum items in a box to a whole number between 2 and 20."
        )
      );
    }

    if (minValid && maxValid && minItems > maxItems) {
      issues.push(
        makeIssue(
          "custom-box-range-inverted",
          "error",
          "Build-Your-Own Box -> Minimum items in a box",
          "shop.customBox.minItems",
          "Minimum items in a box (" +
            minItems +
            ") cannot be greater than Maximum items in a box (" +
            maxItems +
            ").",
          "Lower Minimum items in a box or raise Maximum items in a box so Minimum items in a box is less than or equal to Maximum items in a box."
        )
      );
    }

    var discount = customBox.discountPercent;
    if (
      typeof discount !== "number" ||
      !Number.isFinite(discount) ||
      discount < 0 ||
      discount > 90
    ) {
      issues.push(
        makeIssue(
          "custom-box-discount-percent",
          "error",
          "Build-Your-Own Box -> Discount",
          "shop.customBox.discountPercent",
          "Build-Your-Own Box Discount must be a number between 0% and 90%.",
          "Set Discount to a number from 0 to 90."
        )
      );
    }

    var rawCats = customBox.eligibleCategories;
    var hasCats = Array.isArray(categoryIds) && categoryIds.length > 0;
    if (rawCats !== undefined && rawCats !== null && !Array.isArray(rawCats)) {
      issues.push(
        makeIssue(
          "custom-box-eligible-categories-array",
          "error",
          "Build-Your-Own Box -> Categories customers can pick from",
          "shop.customBox.eligibleCategories",
          "Categories customers can pick from must be a list of shop categories.",
          "Select one or more shop categories under Categories customers can pick from."
        )
      );
    } else if (Array.isArray(rawCats) && hasCats) {
      var unknownCats = [];
      var seenUnknown = {};
      for (var cIdx = 0; cIdx < rawCats.length; cIdx++) {
        var catVal = rawCats[cIdx];
        var catKey = typeof catVal === "string" ? catVal.trim() : String(catVal);
        if (typeof catVal !== "string" || !catKey || categoryIds.indexOf(catVal) === -1) {
          var label = catKey || "(blank)";
          if (!seenUnknown[label]) {
            seenUnknown[label] = true;
            unknownCats.push(label);
          }
        }
      }
      if (unknownCats.length > 0) {
        issues.push(
          makeIssue(
            "custom-box-unknown-category",
            "error",
            "Build-Your-Own Box -> Categories customers can pick from",
            "shop.customBox.eligibleCategories",
            "Categories customers can pick from includes unrecognized " +
              (unknownCats.length === 1 ? "category: " : "categories: ") +
              unknownCats.join(", ") +
              ".",
            "Remove unrecognized entries from Categories customers can pick from and pick only existing shop categories."
          )
        );
      }
    }

    if (minValid) {
      if (opts.liveDataUnavailable) {
        var unverifiedCount = Array.isArray(products)
          ? countEligibleCustomBoxProducts(products, customBox)
          : 0;
        if (!Array.isArray(products) || unverifiedCount < minItems) {
          issues.push(
            makeIssue(
              "custom-box-eligible-pool-unverified",
              "warning",
              "Build-Your-Own Box -> Categories customers can pick from",
              "shop.customBox.eligibleCategories",
              "Live catalog products could not be loaded to verify that at least " +
                minItems +
                " in-stock products qualify for Build-Your-Own Box.",
              "Double-check that at least " +
                minItems +
                " in-stock products belong to Categories customers can pick from before publishing."
            )
          );
        }
      } else if (Array.isArray(products)) {
        var eligibleCount = countEligibleCustomBoxProducts(products, customBox);
        if (eligibleCount < minItems) {
          issues.push(
            makeIssue(
              "custom-box-insufficient-products",
              "error",
              "Build-Your-Own Box -> Categories customers can pick from",
              "shop.customBox.eligibleCategories",
              "Only " +
                eligibleCount +
                " in-stock " +
                (eligibleCount === 1 ? "product qualifies" : "products qualify") +
                " for Build-Your-Own Box, which is fewer than the minimum of " +
                minItems +
                ".",
              "Add more categories under Categories customers can pick from, restock eligible products, or lower Minimum items in a box."
            )
          );
        }
      }
    }

    return issues;
  }

  /**
   * Rule 9: Restricted medical/pest router terms and substantiation claims in
   * search.extraSynonyms (shared with scripts/lib/search-enrichment-rules.js
   * via admin/search-query-policy.js).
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

    var medicalTerms =
      searchQueryPolicy && Array.isArray(searchQueryPolicy.MEDICAL_QUERY_TERMS)
        ? searchQueryPolicy.MEDICAL_QUERY_TERMS
        : null;
    var substantiationTerms =
      searchQueryPolicy && Array.isArray(searchQueryPolicy.QUERY_SIDE_SUBSTANTIATION_WORDS)
        ? searchQueryPolicy.QUERY_SIDE_SUBSTANTIATION_WORDS
        : null;
    var matchBest =
      searchQueryPolicy && typeof searchQueryPolicy.bestHit === "function"
        ? searchQueryPolicy.bestHit
        : searchQueryPolicy && typeof searchQueryPolicy.firstHit === "function"
          ? searchQueryPolicy.firstHit
          : null;

    function findPolicyHit(texts, list) {
      if (!matchBest || !list) return null;
      for (var tIdx = 0; tIdx < texts.length; tIdx++) {
        var hit = matchBest(texts[tIdx], list);
        if (hit) return hit;
      }
      return null;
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

      var rawKeyDisplay = entry.key.trim();
      var rawKeyText = rawKeyDisplay.replace(/_/g, " ");
      var normKeyText = key.replace(/_/g, " ");
      var keyTexts = rawKeyText === normKeyText ? [rawKeyText] : [rawKeyText, normKeyText];

      var subjects = [
        {
          display: rawKeyDisplay,
          texts: keyTexts,
          fieldLabel: 'Extra search words ("' + key + '") -> Key word',
          fieldPath: pathPrefix + ".key"
        }
      ];
      for (var termIdx = 0; termIdx < terms.length; termIdx++) {
        subjects.push({
          display: terms[termIdx],
          texts: [terms[termIdx]],
          fieldLabel: 'Extra search words ("' + key + '") -> Words customers type',
          fieldPath: pathPrefix + ".terms." + termIdx
        });
      }

      for (var sIdx = 0; sIdx < subjects.length; sIdx++) {
        var subject = subjects[sIdx];
        if (medicalTerms && substantiationTerms && matchBest) {
          var medHit = findPolicyHit(subject.texts, medicalTerms);
          if (medHit) {
            issues.push(
              makeIssue(
                "search-synonyms-banned-term",
                "error",
                subject.fieldLabel,
                subject.fieldPath,
                'Extra search words ("' +
                  key +
                  '"): "' +
                  subject.display +
                  '" contains "' +
                  medHit.term +
                  '", which is a restricted medical, condition, or pest router term and cannot map to a product.',
                'Remove "' +
                  medHit.term +
                  '" and use everyday lay sensory words instead (for example: "dry skin", "itchy skin", "rough hands", "sore feet", "can\'t sleep", or "porch nights").'
              )
            );
          }

          var subHit = findPolicyHit(subject.texts, substantiationTerms);
          if (subHit) {
            issues.push(
              makeIssue(
                "search-synonyms-banned-term",
                "error",
                subject.fieldLabel,
                subject.fieldPath,
                'Extra search words ("' +
                  key +
                  '"): "' +
                  subject.display +
                  '" contains "' +
                  subHit.term +
                  '", which is a restricted substantiation claim and cannot be used in Extra search words.',
                'Remove "' +
                  subHit.term +
                  '" and use everyday lay sensory words instead (for example: "dry skin", "sensitive skin", "herbal soak", or "tub tea").'
              )
            );
          }
        } else {
          var words = subject.texts[0]
            .toLowerCase()
            .split(/[^a-z0-9']+/)
            .filter(Boolean);
          for (var wIdx = 0; wIdx < words.length; wIdx++) {
            var word = words[wIdx];
            if (SEARCH_SYNONYM_BANNED.indexOf(word) !== -1) {
              issues.push(
                makeIssue(
                  "search-synonyms-banned-term",
                  "error",
                  subject.fieldLabel,
                  subject.fieldPath,
                  'search.extraSynonyms: "' +
                    subject.display +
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
   * Rule 10b: Workshop ticketing completeness, value validity, and external link
   * override diagnostics (aligned with assets/js/workshop-utils.js).
   */
  function validateWorkshopTicketing(events) {
    var issues = [];
    if (!events || typeof events !== "object") return issues;

    function checkWorkshop(w, listKey, idx) {
      if (!w || typeof w !== "object") return;
      var label = w.name || w.id || "(no name)";
      var pathPrefix = listKey + "." + idx;

      var priceGiven =
        typeof w.price === "number" || (typeof w.price === "string" && w.price.trim() !== "");
      var priceNum = Number(w.price);
      var validPrice = priceGiven && isFinite(priceNum) && priceNum > 0;

      var spotsGiven = workshopSpotsGiven(w.spots);
      var spotsNum = Number(w.spots);
      var validSpots =
        spotsGiven && isFinite(spotsNum) && Number.isInteger(spotsNum) && spotsNum >= 0;

      var rawUrl = typeof w.ticketUrl === "string" ? w.ticketUrl.trim() : "";
      var hasUrl = rawUrl !== "";
      var safeUrl = hasUrl ? safeLinkUrl(rawUrl) : "";

      if (priceGiven && !validPrice) {
        issues.push(
          makeIssue(
            "workshop-ticket-price-invalid",
            "error",
            'Workshop "' + label + '" -> Ticket price ($)',
            pathPrefix + ".price",
            'Workshop "' +
              label +
              '" has an invalid Ticket price (currently ' +
              formatDisplayValue(w.price) +
              "). Ticket price must be greater than 0.",
            "Enter a price above 0 (for example, 60), or leave Ticket price blank while tickets are not on sale yet."
          )
        );
      }

      if (spotsGiven && !validSpots) {
        issues.push(
          makeIssue(
            "workshop-ticket-spots-invalid",
            "error",
            'Workshop "' + label + '" -> Tickets available',
            pathPrefix + ".spots",
            'Workshop "' +
              label +
              '" has an invalid Tickets available count (currently ' +
              formatDisplayValue(w.spots) +
              "). Tickets available must be a whole number 0 or greater.",
            "Enter a whole number 0 or greater (0 means sold out), or leave Tickets available blank while tickets are not on sale yet."
          )
        );
      }

      if (hasUrl && !safeUrl) {
        issues.push(
          makeIssue(
            "workshop-ticket-url-unsafe",
            "error",
            'Workshop "' + label + '" -> Outside ticket link',
            pathPrefix + ".ticketUrl",
            'Workshop "' +
              label +
              '" has an unsupported Outside ticket link (currently ' +
              formatDisplayValue(rawUrl) +
              "). Only https://, http://, or mailto: links are allowed.",
            "Use a full https:// link (for example, https://checkout.square.site/...), or clear Outside ticket link to sell tickets on this website."
          )
        );
      }

      if (workshopSellsOnSite(w)) return;

      if (hasUrl && safeUrl && validSpots) {
        issues.push(
          makeIssue(
            "workshop-ticket-external-overrides-spots",
            "warning",
            'Workshop "' + label + '" -> Outside ticket link',
            pathPrefix + ".ticketUrl",
            'Workshop "' +
              label +
              '" has both Outside ticket link and Tickets available filled in -- the outside link overrides and disables on-site checkout.',
            "Clear Outside ticket link to sell tickets on this website, or clear Tickets available to sell exclusively through the external link."
          )
        );
        return;
      }

      if (!hasUrl && validPrice && !spotsGiven) {
        issues.push(
          makeIssue(
            "workshop-ticket-missing-spots",
            "warning",
            'Workshop "' + label + '" -> Tickets available',
            pathPrefix + ".spots",
            'Workshop "' +
              label +
              '" has a Ticket price but no Tickets available -- on-site checkout is disabled and the card shows "Tickets coming soon" until both are filled in.',
            'Fill in Tickets available to enable on-site checkout, add an Outside ticket link for external sales, or leave both blank for a "Tickets coming soon" announcement.'
          )
        );
      } else if (!hasUrl && !priceGiven && validSpots) {
        issues.push(
          makeIssue(
            "workshop-ticket-missing-price",
            "warning",
            'Workshop "' + label + '" -> Ticket price ($)',
            pathPrefix + ".price",
            'Workshop "' +
              label +
              '" has Tickets available but no Ticket price -- on-site checkout is disabled and the card shows "Tickets coming soon" until both are filled in.',
            'Fill in Ticket price ($) to enable on-site checkout, or clear Tickets available for a "Tickets coming soon" announcement.'
          )
        );
      }
    }

    var workshops = Array.isArray(events.workshops) ? events.workshops : [];
    for (var i = 0; i < workshops.length; i++) {
      checkWorkshop(workshops[i], "workshops", i);
    }

    var upcoming = Array.isArray(events.upcoming) ? events.upcoming : [];
    for (var j = 0; j < upcoming.length; j++) {
      if (upcoming[j] && upcoming[j].kind === "workshop") {
        checkWorkshop(upcoming[j], "upcoming", j);
      }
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
          var draftedIds = [];
          var unknownIds = [];
          for (var m = 0; m < missingIds.length; m++) {
            if (getDraftProduct(ctx, missingIds[m])) {
              draftedIds.push(missingIds[m]);
            } else {
              unknownIds.push(missingIds[m]);
            }
          }
          if (unknownIds.length) {
            issues.push(
              makeIssue(
                "bundle-dangling-product",
                ctx.liveDataUnavailable ? "warning" : "error",
                'Bundle "' + label + '" -> Products in this bundle',
                pathPrefix + ".productIds",
                'Bundle "' +
                  label +
                  '" references unknown product id(s): ' +
                  unknownIds.join(", ") +
                  ".",
                "Remove the deleted product(s) and select active products."
              )
            );
          }
          if (draftedIds.length) {
            var draftedLabels = draftedIds.map(function (pid) {
              var draftEntry = getDraftProduct(ctx, pid);
              return draftEntry && draftEntry.name ? draftEntry.name + " (" + pid + ")" : pid;
            });
            issues.push(
              makeIssue(
                "bundle-draft-product",
                "warning",
                'Bundle "' + label + '" -> Products in this bundle',
                pathPrefix + ".productIds",
                'Bundle "' +
                  label +
                  '" includes drafted product(s): ' +
                  draftedLabels.join(", ") +
                  ".",
                "The live storefront pauses this gift set automatically while those product(s) are saved as drafts — keep this selection to auto-restore the set when you publish them again."
              )
            );
          }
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
   * Shared SERP <title> length check (max 60 characters).
   * - Emits an error when seoTitle exceeds SERP_TITLE_MAX.
   * - Emits a warning when seoTitle is blank (or absent) and the primary title
   *   exceeds SERP_TITLE_MAX, because the build will truncate it at 60 characters.
   */
  function validateSerpTitle(opts) {
    var issues = [];
    if (!opts || typeof opts !== "object") return issues;
    var primaryRaw = opts.primaryTitle;
    var seoRaw = opts.seoTitle;
    var hasSeoTitleField = Boolean(opts.hasSeoTitleField);
    var primary = primaryRaw == null ? "" : String(primaryRaw).replace(/\s+/g, " ").trim();
    var seo = seoRaw == null ? "" : String(seoRaw).replace(/\s+/g, " ").trim();

    if (hasSeoTitleField && seo) {
      if (seo.length > SERP_TITLE_MAX) {
        issues.push(
          makeIssue(
            opts.seoRuleId || "seo-title-too-long",
            "error",
            opts.seoField || "Google / tab title (optional)",
            opts.seoFieldPath || "seoTitle",
            (opts.seoField || "Google / tab title (optional)") +
              " is " +
              seo.length +
              " characters (maximum " +
              SERP_TITLE_MAX +
              " for Google search results and browser tabs).",
            "Shorten Google / tab title (optional) to " + SERP_TITLE_MAX + " characters or fewer."
          )
        );
      }
      return issues;
    }

    if (primary.length > SERP_TITLE_MAX) {
      var fixText = hasSeoTitleField
        ? "Shorten " +
          (opts.primaryField || "the title") +
          " to " +
          SERP_TITLE_MAX +
          " characters or fewer, or enter a distinct custom Google / tab title (optional) under " +
          SERP_TITLE_MAX +
          " characters so Google results don't truncate or collide with another page."
        : "Shorten " +
          (opts.primaryField || "the title") +
          " to " +
          SERP_TITLE_MAX +
          " characters or fewer so Google search results and browser tabs don't truncate it.";
      issues.push(
        makeIssue(
          opts.primaryRuleId || "title-serp-length",
          "warning",
          opts.primaryField || "Title",
          opts.primaryFieldPath || "title",
          (opts.primaryField || "Title") +
            " is " +
            primary.length +
            " characters (over the " +
            SERP_TITLE_MAX +
            "-character Google search title limit); the build will truncate the page <title> to " +
            SERP_TITLE_MAX +
            " characters.",
          fixText
        )
      );
    }

    return issues;
  }

  /**
   * Mirrors scripts/lib/site-metadata.js#truncateForMeta so pre-save validation
   * produces the exact same <=155-char word-boundary meta description as the build.
   */
  function truncateForMeta(text, maxLen) {
    var limit = maxLen || SERP_DESC_MAX;
    var clean = String(text == null ? "" : text)
      .replace(/\s+/g, " ")
      .trim();
    if (clean.length <= limit) return clean;
    var slice = clean.slice(0, limit - 1);
    var lastSpace = slice.lastIndexOf(" ");
    var base = lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
    return base.replace(/[\s,;:.!?-]+$/, "") + "\u2026";
  }

  /**
   * Mirrors scripts/build-site-data.js#pdpPageTitle so pre-save validation
   * resolves the exact same <title> string checked by scripts/qa-check.js.
   */
  function resolveSerpTitle(primaryTitle, seoTitle) {
    var override = String(seoTitle == null ? "" : seoTitle)
      .replace(/\s+/g, " ")
      .trim();
    if (override) {
      return override.indexOf("|") !== -1
        ? truncateForMeta(override, SERP_TITLE_MAX)
        : resolveSerpTitle(override);
    }
    var clean = String(primaryTitle == null ? "" : primaryTitle)
      .replace(/\s+/g, " ")
      .trim();
    if (!clean) return "";
    if (/y'?allternative/i.test(clean)) return truncateForMeta(clean, SERP_TITLE_MAX);
    var full = clean + " | Y'allternative Living";
    if (full.length <= SERP_TITLE_MAX) return full;
    var shortTitle = clean + " | Y'allternative";
    return shortTitle.length <= SERP_TITLE_MAX
      ? shortTitle
      : truncateForMeta(clean, SERP_TITLE_MAX);
  }

  function resolveSerpDescription(explicitDesc, fallbackDesc) {
    var explicit = String(explicitDesc == null ? "" : explicitDesc)
      .replace(/\s+/g, " ")
      .trim();
    if (explicit) return truncateForMeta(explicit, SERP_DESC_MAX);
    var fallback = String(fallbackDesc == null ? "" : fallbackDesc)
      .replace(/\s+/g, " ")
      .trim();
    return fallback ? truncateForMeta(fallback, SERP_DESC_MAX) : "";
  }

  /**
   * Shared SERP <meta name="description"> length check (max 155 characters).
   * - Emits a blocking error when an explicit description / seoDescription
   *   exceeds SERP_DESC_MAX.
   * - Emits a non-blocking warning when the explicit blurb is blank and the
   *   fallback blurb / excerpt / summary exceeds SERP_DESC_MAX (because the
   *   build will truncate it at 155 characters).
   */
  function validateSerpDescription(opts) {
    var issues = [];
    if (!opts || typeof opts !== "object") return issues;
    var explicitRaw = opts.explicitDescription;
    var fallbackRaw = opts.fallbackDescription;
    var explicit = explicitRaw == null ? "" : String(explicitRaw).replace(/\s+/g, " ").trim();
    var fallback = fallbackRaw == null ? "" : String(fallbackRaw).replace(/\s+/g, " ").trim();
    var explicitField = opts.explicitField || "Search & share blurb";
    var explicitFieldPath = opts.explicitFieldPath || "description";
    var fallbackField = opts.fallbackField || "Product description";
    var fallbackFieldPath = opts.fallbackFieldPath || "blurb";

    if (explicit) {
      if (explicit.length > SERP_DESC_MAX) {
        issues.push(
          makeIssue(
            opts.explicitRuleId || "serp-description-too-long",
            "error",
            explicitField,
            explicitFieldPath,
            explicitField +
              " is " +
              explicit.length +
              " characters (maximum " +
              SERP_DESC_MAX +
              " for Google search results and link previews).",
            "Shorten " + explicitField + " to " + SERP_DESC_MAX + " characters or fewer."
          )
        );
      }
      return issues;
    }

    if (fallback.length > SERP_DESC_MAX) {
      issues.push(
        makeIssue(
          opts.fallbackRuleId || "serp-fallback-description-length",
          "warning",
          fallbackField,
          fallbackFieldPath,
          fallbackField +
            " is " +
            fallback.length +
            " characters (over the " +
            SERP_DESC_MAX +
            "-character search blurb limit); the build will truncate the search description at " +
            SERP_DESC_MAX +
            " characters.",
          "Shorten " +
            fallbackField +
            " to " +
            SERP_DESC_MAX +
            " characters or fewer, or enter a custom " +
            explicitField +
            " of " +
            SERP_DESC_MAX +
            " characters or fewer so Google results don't cut off the ending."
        )
      );
    }

    return issues;
  }

  /**
   * Cross-entry SERP uniqueness check across non-draft products and journal
   * posts. Mirrors scripts/qa-check.js#checkSerpText: blocks saving when the
   * resolved <title> or 155-character truncated <meta name="description">
   * matches another published entry in the validation context.
   */
  function validateSerpUniqueness(opts, context) {
    var issues = [];
    if (!opts || typeof opts !== "object") return issues;
    if (opts.draft === true) return issues;
    var ctx = context || {};
    if (ctx.liveDataUnavailable === true) return issues;

    var entryKind = opts.kind || "products";
    var entryId = opts.id == null ? "" : String(opts.id).trim();
    var resolvedTitle = resolveSerpTitle(opts.primaryTitle, opts.seoTitle);
    var resolvedDesc = resolveSerpDescription(opts.explicitDescription, opts.fallbackDescription);
    if (!resolvedTitle && !resolvedDesc) return issues;

    var hasExplicitSeoTitle = Boolean(
      opts.seoTitle != null && String(opts.seoTitle).replace(/\s+/g, " ").trim()
    );
    var hasExplicitDesc = Boolean(
      opts.explicitDescription != null &&
      String(opts.explicitDescription).replace(/\s+/g, " ").trim()
    );

    var siblingProducts = Array.isArray(ctx.products)
      ? ctx.products
      : ctx.productsById && typeof ctx.productsById === "object"
        ? Object.keys(ctx.productsById).map(function (k) {
            return ctx.productsById[k];
          })
        : [];
    var siblingJournalPosts = Array.isArray(ctx.journalPosts) ? ctx.journalPosts : [];

    var titleConflict = null;
    var descConflict = null;

    function checkSibling(sibKind, sib) {
      if (!sib || typeof sib !== "object" || sib.draft === true) return;
      var sibId = sib.id == null ? "" : String(sib.id).trim();
      if (sibKind === entryKind && entryId && sibId && sibId === entryId) return;

      var sibLabel =
        sibKind === "products"
          ? sib.name || sibId || "(untitled product)"
          : sib.title || sibId || "(untitled journal post)";
      var sibTypeName = sibKind === "products" ? "product" : "journal post";

      if (!titleConflict && resolvedTitle) {
        var sibTitle =
          sibKind === "products"
            ? resolveSerpTitle(sib.name, sib.seoTitle)
            : resolveSerpTitle(sib.title, sib.seoTitle);
        if (sibTitle && sibTitle === resolvedTitle) {
          titleConflict = {
            kind: sibKind,
            typeName: sibTypeName,
            id: sibId,
            label: sibLabel
          };
        }
      }

      if (!descConflict && resolvedDesc) {
        var sibDesc =
          sibKind === "products"
            ? resolveSerpDescription(sib.description, sib.blurb)
            : resolveSerpDescription(sib.seoDescription, sib.excerpt || sib.summary);
        if (sibDesc && sibDesc === resolvedDesc) {
          descConflict = {
            kind: sibKind,
            typeName: sibTypeName,
            id: sibId,
            label: sibLabel
          };
        }
      }
    }

    for (var i = 0; i < siblingProducts.length; i++) {
      checkSibling("products", siblingProducts[i]);
      if (titleConflict && descConflict) break;
    }
    if (!titleConflict || !descConflict) {
      for (var j = 0; j < siblingJournalPosts.length; j++) {
        checkSibling("journal", siblingJournalPosts[j]);
        if (titleConflict && descConflict) break;
      }
    }

    if (titleConflict) {
      var titleConflictRef = titleConflict.id
        ? titleConflict.typeName + ' "' + titleConflict.label + '" (' + titleConflict.id + ")"
        : titleConflict.typeName + ' "' + titleConflict.label + '"';
      var titleField = hasExplicitSeoTitle
        ? opts.seoField || "Google / tab title (optional)"
        : opts.primaryField || "Title";
      var titleFieldPath = hasExplicitSeoTitle
        ? opts.seoFieldPath || "seoTitle"
        : opts.primaryFieldPath || "title";
      issues.push(
        makeIssue(
          opts.duplicateTitleRuleId || "serp-title-duplicate",
          "error",
          titleField,
          titleFieldPath,
          'Search title "' + resolvedTitle + '" is already used by ' + titleConflictRef + ".",
          "Enter a unique Google / tab title (optional) or rename this entry so its search title does not match " +
            titleConflictRef +
            "."
        )
      );
    }

    if (descConflict) {
      var descConflictRef = descConflict.id
        ? descConflict.typeName + ' "' + descConflict.label + '" (' + descConflict.id + ")"
        : descConflict.typeName + ' "' + descConflict.label + '"';
      var descField = hasExplicitDesc
        ? opts.explicitField || "Search & share blurb"
        : opts.fallbackField || "Product description";
      var descFieldPath = hasExplicitDesc
        ? opts.explicitFieldPath || "description"
        : opts.fallbackFieldPath || "blurb";
      issues.push(
        makeIssue(
          opts.duplicateDescRuleId || "serp-description-duplicate",
          "error",
          descField,
          descFieldPath,
          (opts.explicitField || "Search & share blurb") +
            " matches " +
            descConflictRef +
            " after " +
            SERP_DESC_MAX +
            "-character search formatting.",
          "Write a distinct " +
            (opts.explicitField || "Search & share blurb") +
            " (" +
            SERP_DESC_MAX +
            " characters or fewer) so its opening " +
            SERP_DESC_MAX +
            " characters do not match " +
            descConflictRef +
            "."
        )
      );
    }

    return issues;
  }

  /**
   * Rule 12b: Journal post featuredProductId referential integrity, SERP title/blurb
   * limits, and cross-entry SERP uniqueness.
   */
  function validateJournalPost(post, context) {
    var issues = [];
    if (!post || typeof post !== "object") return issues;
    var hasExcerpt = Boolean(
      post.excerpt != null && String(post.excerpt).replace(/\s+/g, " ").trim()
    );
    var journalFallbackDesc = hasExcerpt ? post.excerpt : post.summary;
    var journalFallbackField = hasExcerpt ? "Short teaser" : "Summary";
    var journalFallbackFieldPath = hasExcerpt ? "excerpt" : "summary";
    var ctx = context || {};
    issues = issues
      .concat(
        validateSerpTitle({
          primaryTitle: post.title,
          seoTitle: post.seoTitle,
          hasSeoTitleField: true,
          primaryField: "Title",
          primaryFieldPath: "title",
          seoField: "Google / tab title (optional)",
          seoFieldPath: "seoTitle",
          primaryRuleId: "journal-title-serp-length",
          seoRuleId: "journal-seo-title-too-long"
        })
      )
      .concat(
        validateSerpDescription({
          explicitDescription: post.seoDescription,
          fallbackDescription: journalFallbackDesc,
          explicitField: "Search & share blurb (optional)",
          explicitFieldPath: "seoDescription",
          fallbackField: journalFallbackField,
          fallbackFieldPath: journalFallbackFieldPath,
          explicitRuleId: "journal-serp-description-too-long",
          fallbackRuleId: "journal-excerpt-serp-length"
        })
      )
      .concat(
        validateSerpUniqueness(
          {
            kind: "journal",
            id: post.id,
            draft: post.draft === true,
            primaryTitle: post.title,
            seoTitle: post.seoTitle,
            explicitDescription: post.seoDescription,
            fallbackDescription: journalFallbackDesc,
            primaryField: "Title",
            primaryFieldPath: "title",
            seoField: "Google / tab title (optional)",
            seoFieldPath: "seoTitle",
            explicitField: "Search & share blurb (optional)",
            explicitFieldPath: "seoDescription",
            fallbackField: journalFallbackField,
            fallbackFieldPath: journalFallbackFieldPath,
            duplicateTitleRuleId: "journal-serp-title-duplicate",
            duplicateDescRuleId: "journal-serp-description-duplicate"
          },
          ctx
        )
      );
    if (post.featuredProductId && ctx.productsById && !ctx.productsById[post.featuredProductId]) {
      var draftFeatured = getDraftProduct(ctx, post.featuredProductId);
      if (draftFeatured) {
        var draftFeaturedLabel = draftFeatured.name || post.featuredProductId;
        issues.push(
          makeIssue(
            "journal-draft-product",
            "warning",
            "Featured product",
            "featuredProductId",
            "Journal post '" +
              (post.id || post.title || "(untitled)") +
              "' features '" +
              draftFeaturedLabel +
              "' (" +
              post.featuredProductId +
              "), which is currently saved as a draft.",
            "The live storefront pauses this featured product link automatically while '" +
              draftFeaturedLabel +
              "' is a draft — keep this selection so it restores automatically when you publish it again."
          )
        );
      } else {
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
    var dMap = ctx.draftProductsById || {};
    var cMap = ctx.categoriesById || {};
    var bMap = ctx.bundlesById || {};
    var vMap = ctx.concernsById || {};
    var refSeverity = ctx.liveDataUnavailable ? "warning" : "error";
    var hasProducts =
      Object.keys(pMap).length > 0 || Object.keys(bMap).length > 0 || Object.keys(dMap).length > 0;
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
              "Quiz question '" +
                (q.id || qIdx) +
                "' option at index " +
                optIdx +
                " must be an object.",
              "Remove or fix the malformed answer."
            )
          );
          continue;
        }
        if (
          q.type !== "multi" &&
          (typeof opt.scoreWeight !== "number" ||
            !Number.isFinite(opt.scoreWeight) ||
            opt.scoreWeight <= 0)
        ) {
          var rawWeight =
            opt.scoreWeight === undefined
              ? "missing"
              : typeof opt.scoreWeight === "string"
                ? '"' + opt.scoreWeight + '"'
                : String(opt.scoreWeight);
          issues.push(
            makeIssue(
              "quiz-invalid-score-weight",
              "error",
              "Quiz answer '" + (opt.label || opt.value || optIdx) + "' -> Weight",
              optPath + ".scoreWeight",
              "Quiz option '" +
                (opt.value || opt.label || optIdx) +
                "' in question '" +
                (q.id || qIdx) +
                "' has invalid Weight (" +
                rawWeight +
                "). Weight must be a positive number (at least 1).",
              "Enter a positive whole number (at least 1, such as 5) in Weight."
            )
          );
        }
        if (Array.isArray(opt.recommendedProductIds) && (hasProducts || ctx.strictRefs)) {
          for (var rp = 0; rp < opt.recommendedProductIds.length; rp++) {
            var pid = opt.recommendedProductIds[rp];
            if (!pMap[pid] && !bMap[pid]) {
              var draftQuizProd = getDraftProduct(ctx, pid);
              if (draftQuizProd) {
                var draftQuizLabel = draftQuizProd.name || pid;
                issues.push(
                  makeIssue(
                    "quiz-draft-product",
                    "warning",
                    "Quiz answer '" +
                      (opt.label || opt.value || optIdx) +
                      "' -> Recommended products",
                    optPath + ".recommendedProductIds",
                    "Quiz option '" +
                      (opt.value || optIdx) +
                      "' in question '" +
                      (q.id || qIdx) +
                      "' recommends '" +
                      draftQuizLabel +
                      "' (" +
                      pid +
                      "), which is currently saved as a draft.",
                    "The live storefront pauses this recommendation automatically while '" +
                      draftQuizLabel +
                      "' is a draft — keep this selection so it restores automatically when you publish it again."
                  )
                );
              } else {
                issues.push(
                  makeIssue(
                    "quiz-dangling-product",
                    refSeverity,
                    "Quiz answer '" +
                      (opt.label || opt.value || optIdx) +
                      "' -> Recommended products",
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
                  "Quiz answer '" +
                    (opt.label || opt.value || optIdx) +
                    "' -> Recommended categories",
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

  function extractIngredientsText(product) {
    if (!product || !Array.isArray(product.ingredients)) return "";
    return product.ingredients
      .map(function (item) {
        return typeof item === "string" ? item : (item && item.name) || "";
      })
      .join(" ");
  }

  function resolveFreeShippingThreshold(raw) {
    if (raw === null || raw === undefined || raw === "") return null;
    var num = Number(raw);
    if (!isFinite(num)) return null;
    return Math.max(num, 0);
  }

  function extractPromisedThresholds(text) {
    var amounts = [];
    if (typeof text !== "string" || !text) return amounts;
    FREE_SHIPPING_PROMISE_RE.lastIndex = 0;
    var m;
    while ((m = FREE_SHIPPING_PROMISE_RE.exec(text))) {
      amounts.push(Number(m[1]));
    }
    return amounts;
  }

  /**
   * Returns true if a string has unmatched or improperly ordered parentheses
   * (for example, an ingredient blend split across rows at commas).
   */
  function hasUnbalancedParentheses(text) {
    if (typeof text !== "string") return false;
    var depth = 0;
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        depth -= 1;
        if (depth < 0) return true;
      }
    }
    return depth !== 0;
  }

  /**
   * Rule 13: Product ingredients required for non-exempt categories, plus
   * format/type validation for ingredients, ingredientsLabel, and ingredientsNote.
   */
  function validateProductIngredients(product) {
    var issues = [];
    if (!product || typeof product !== "object") return issues;

    var cat = String(product.category || "")
      .trim()
      .toLowerCase();
    var isExempt = INGREDIENTS_EXEMPT_CATEGORIES.indexOf(cat) !== -1;
    var ingredients = product.ingredients;

    if (ingredients === undefined || ingredients === null) {
      if (!isExempt) {
        issues.push(
          makeIssue(
            "product-ingredients-required",
            "error",
            "Ingredients",
            "ingredients",
            "Every product outside apparel and gift cards must list at least one ingredient.",
            "Add at least one ingredient to the Ingredients list before saving."
          )
        );
      }
    } else if (!Array.isArray(ingredients)) {
      issues.push(
        makeIssue(
          "product-ingredients-format",
          "error",
          "Ingredients",
          "ingredients",
          "Ingredients must be a list of non-empty text entries.",
          "Enter each ingredient as a separate non-empty item in the Ingredients list."
        )
      );
    } else if (ingredients.length === 0) {
      if (!isExempt) {
        issues.push(
          makeIssue(
            "product-ingredients-required",
            "error",
            "Ingredients",
            "ingredients",
            "Every product outside apparel and gift cards must list at least one ingredient.",
            "Add at least one ingredient to the Ingredients list before saving."
          )
        );
      }
    } else {
      var allNonEmptyStrings = ingredients.every(function (item) {
        return typeof item === "string" && item.trim().length > 0;
      });
      if (!allNonEmptyStrings) {
        issues.push(
          makeIssue(
            "product-ingredients-format",
            "error",
            "Ingredients",
            "ingredients",
            "Every item in the Ingredients list must be non-empty text.",
            "Remove any blank rows and enter a valid ingredient name for each item."
          )
        );
      }
      var unbalancedItems = [];
      for (var i = 0; i < ingredients.length; i++) {
        if (typeof ingredients[i] === "string" && hasUnbalancedParentheses(ingredients[i])) {
          unbalancedItems.push(ingredients[i].trim());
        }
      }
      if (unbalancedItems.length > 0) {
        issues.push(
          makeIssue(
            "product-ingredients-unbalanced-parens",
            "error",
            "Ingredients",
            "ingredients",
            "Ingredient entries have unbalanced parentheses (" +
              unbalancedItems
                .map(function (item) {
                  return '"' + item + '"';
                })
                .join(", ") +
              ").",
            "Combine any split parenthetical blend fragments back into a single ingredient row with matching opening and closing parentheses."
          )
        );
      }
    }

    if (product.ingredientsLabel != null && typeof product.ingredientsLabel !== "string") {
      issues.push(
        makeIssue(
          "product-ingredients-label-type",
          "error",
          "Ingredients heading",
          "ingredientsLabel",
          "Ingredients heading must be plain text.",
          "Enter a text heading or leave Ingredients heading blank."
        )
      );
    }

    if (product.ingredientsNote != null && typeof product.ingredientsNote !== "string") {
      issues.push(
        makeIssue(
          "product-ingredients-note-type",
          "error",
          "Ingredients note",
          "ingredientsNote",
          "Ingredients note must be plain text.",
          "Enter a text note or leave Ingredients note blank."
        )
      );
    }

    return issues;
  }

  /**
   * Rule 14: Products tagged "vegan" cannot list beeswax, cera alba, or lanolin
   * in ingredients or allergens.
   */
  function validateProductVeganConflict(product, options) {
    var issues = [];
    if (!product || typeof product !== "object") return issues;

    var tags = Array.isArray(product.tags) ? product.tags : [];
    var isVegan = tags.some(function (t) {
      return typeof t === "string" && t.trim().toLowerCase() === "vegan";
    });
    if (!isVegan) return issues;

    var ingredientsText = extractIngredientsText(product);
    var opts = options || {};
    var allergenList = [];
    if (Array.isArray(product.allergens)) {
      allergenList = allergenList.concat(product.allergens);
    }
    if (Array.isArray(opts.compiledAllergens)) {
      allergenList = allergenList.concat(opts.compiledAllergens);
    }
    var allergensText = allergenList
      .map(function (a) {
        return typeof a === "string" ? a : "";
      })
      .join(" ");

    var conflicts = [];
    if (VEGAN_BEESWAX_RE.test(ingredientsText) || VEGAN_BEESWAX_RE.test(allergensText)) {
      conflicts.push("beeswax");
    }
    if (VEGAN_LANOLIN_RE.test(ingredientsText) || VEGAN_LANOLIN_RE.test(allergensText)) {
      conflicts.push("lanolin");
    }

    if (conflicts.length) {
      issues.push(
        makeIssue(
          "product-vegan-conflict",
          "error",
          "Tags & Ingredients",
          "tags",
          'Product tagged "vegan" cannot include animal-derived ingredient or allergen: ' +
            conflicts.join(", ") +
            ".",
          'Remove the "vegan" tag, or remove ' +
            conflicts.join(" and ") +
            " from Ingredients and Allergens."
        )
      );
    }

    return issues;
  }

  /**
   * Rule 15 (M2, M3, M4): Product compliance copy checks for contact allergen
   * disclosure, preserved-formula purity overclaims, and pet-safety claims.
   */
  function validateProductComplianceCopy(product) {
    var issues = [];
    if (!product || typeof product !== "object") return issues;

    var ingredientsText = extractIngredientsText(product);
    var usageGuide =
      product.usageGuide && typeof product.usageGuide === "object" ? product.usageGuide : {};
    var patchTest = typeof usageGuide.patchTest === "string" ? usageGuide.patchTest : "";
    var howToApply = typeof usageGuide.howToApply === "string" ? usageGuide.howToApply : "";
    var blurb = typeof product.blurb === "string" ? product.blurb : "";
    var ingredientsNote =
      typeof product.ingredientsNote === "string" ? product.ingredientsNote : "";

    // M2: methylisothiazolinone disclosure in safety copy
    if (METHYLISOTHIAZOLINONE_RE.test(ingredientsText)) {
      var safetyCopy = [patchTest, ingredientsNote].join(" ");
      if (!METHYLISOTHIAZOLINONE_RE.test(safetyCopy)) {
        issues.push(
          makeIssue(
            "product-allergen-disclosure",
            "error",
            "Safety & Ingredients Note",
            "usageGuide.patchTest",
            'Ingredients include "methylisothiazolinone", which must also be disclosed in the Patch Test note or Ingredients Note.',
            'Mention "methylisothiazolinone" in Usage Guide -> Patch Test or in Ingredients Note so sensitive shoppers see the warning.'
          )
        );
      }
    }

    // M3: "pure essential oils" overclaim on a preserved formula
    var purityCopy = [patchTest, blurb, ingredientsNote].join(" ");
    if (
      PURE_ESSENTIAL_OILS_RE.test(purityCopy) &&
      SYNTHETIC_PRESERVATIVE_RE.test(ingredientsText)
    ) {
      issues.push(
        makeIssue(
          "product-preservative-purity-claim",
          "error",
          "Description & Safety Notes",
          "blurb",
          'Product copy says "pure essential oils", but the ingredient list includes a synthetic preservative.',
          'Remove "pure essential oils" from the description, Ingredients Note, and Patch Test note so the copy accurately describes the preserved formula.'
        )
      );
    }

    // M4: affirmative pet-safety claims
    var petCopy = [blurb, ingredientsNote, howToApply].join(" ");
    if (PET_SAFETY_CLAIM_RE.test(petCopy)) {
      issues.push(
        makeIssue(
          "product-pet-safety-claim",
          "error",
          "Description & Usage Guide",
          "blurb",
          "Product copy makes an affirmative pet-safety claim, which is not allowed.",
          'Remove phrases like "pet-safe" or "safe around pets/cats" from the description, Ingredients Note, and How to Apply, and use keep-out-of-reach wording instead.'
        )
      );
    }

    return issues;
  }

  /**
   * Rule 16 (M1): Quiz copy must not use the word "prescription".
   */
  function validateQuizCopy(quiz) {
    var issues = [];
    if (!quiz || typeof quiz !== "object") return issues;

    if (typeof quiz.subtitle === "string" && QUIZ_PRESCRIPTION_RE.test(quiz.subtitle)) {
      issues.push(
        makeIssue(
          "quiz-copy-prescription",
          "error",
          "Banner subtitle",
          "subtitle",
          'Banner subtitle uses the word "prescription", which reads like a medical claim.',
          'Replace "prescription" with "match" or "recommendation" in the Banner subtitle.'
        )
      );
    }

    if (typeof quiz.modalSubtitle === "string" && QUIZ_PRESCRIPTION_RE.test(quiz.modalSubtitle)) {
      issues.push(
        makeIssue(
          "quiz-copy-prescription",
          "error",
          "Quiz window subtitle",
          "modalSubtitle",
          'Quiz window subtitle uses the word "prescription", which reads like a medical claim.',
          'Replace "prescription" with "match" or "recommendation" in the Quiz window subtitle.'
        )
      );
    }

    return issues;
  }

  /**
   * Rule 16b: Store FAQ structure, whitespace, and duplicate validation.
   */
  function validateStoreFaq(faqList) {
    var issues = [];
    if (!Array.isArray(faqList)) return issues;

    if (faqList.length === 0) {
      issues.push(
        makeIssue(
          "store-faq-empty",
          "error",
          "FAQ",
          "faq",
          "FAQ list must contain at least one question.",
          "Add at least one FAQ question and answer before saving."
        )
      );
      return issues;
    }

    var seenQuestions = Object.create(null);

    for (var i = 0; i < faqList.length; i++) {
      var item = faqList[i];
      var isObj = Boolean(item && typeof item === "object");
      var rawQuestion = isObj && typeof item.question === "string" ? item.question : "";
      var trimmedQuestion = rawQuestion.trim();
      var rawAnswer = isObj && typeof item.answer === "string" ? item.answer : "";
      var trimmedAnswer = rawAnswer.trim();
      var cardLabel = trimmedQuestion ? 'FAQ -> "' + trimmedQuestion + '"' : "FAQ #" + (i + 1);
      var questionPath = "faq." + i + ".question";
      var answerPath = "faq." + i + ".answer";

      if (!isObj || typeof item.question !== "string" || !trimmedQuestion) {
        issues.push(
          makeIssue(
            "store-faq-question-required",
            "error",
            "FAQ #" + (i + 1) + " -> Question",
            questionPath,
            "FAQ question cannot be blank.",
            "Enter a question or remove this empty FAQ item."
          )
        );
      } else {
        if (rawQuestion !== trimmedQuestion) {
          issues.push(
            makeIssue(
              "store-faq-question-whitespace",
              "error",
              cardLabel,
              questionPath,
              "FAQ question has leading or trailing spaces, which breaks FAQ page matching.",
              "Remove any extra spaces at the start or end of this question."
            )
          );
        }

        var normKey = trimmedQuestion.toLowerCase();
        if (seenQuestions[normKey] !== undefined) {
          issues.push(
            makeIssue(
              "store-faq-duplicate-question",
              "error",
              cardLabel,
              questionPath,
              'Duplicate FAQ question "' +
                trimmedQuestion +
                '" (already appears at FAQ #' +
                (seenQuestions[normKey] + 1) +
                ").",
              "Merge or reword this question so every FAQ heading is unique."
            )
          );
        } else {
          seenQuestions[normKey] = i;
        }
      }

      if (!isObj || typeof item.answer !== "string" || !trimmedAnswer) {
        issues.push(
          makeIssue(
            "store-faq-answer-required",
            "error",
            cardLabel + " -> Answer",
            answerPath,
            "FAQ answer cannot be blank.",
            "Write an answer for this question or remove the FAQ item."
          )
        );
      }
    }

    return issues;
  }

  /**
   * Rule 17 (M5, L11, threshold parity): Shipping FAQ copy validation.
   */
  function validateShippingFaq(faqList, threshold) {
    var issues = [];
    if (!Array.isArray(faqList)) return issues;
    var activeThreshold = resolveFreeShippingThreshold(threshold);

    for (var i = 0; i < faqList.length; i++) {
      var item = faqList[i];
      if (!item || typeof item !== "object") continue;
      var question = typeof item.question === "string" ? item.question : "";
      var answer = typeof item.answer === "string" ? item.answer : "";
      var label = question ? 'FAQ -> "' + question + '"' : "FAQ #" + (i + 1);
      var answerPath = "faq." + i + ".answer";

      if (SHIPPING_FAQ_QUESTION_RE.test(question) && SHIPPING_FAQ_DEFERRAL_RE.test(answer)) {
        issues.push(
          makeIssue(
            "shipping-faq-deferral",
            "error",
            label,
            answerPath,
            "Shipping FAQ answer tells shoppers to check the product page for processing time instead of stating it directly.",
            "Write the actual processing time (for example, 1-3 business days) directly in this FAQ answer."
          )
        );
      }

      if (SHIPPING_FAQ_OVER_DOLLAR_RE.test(answer)) {
        issues.push(
          makeIssue(
            "shipping-over-dollar-wording",
            "error",
            label,
            answerPath,
            'FAQ uses "over $..." shipping wording instead of "$... or more", which leaves orders at the exact threshold unclear.',
            'Change "over $..." to "orders of $... or more" so it matches how free shipping applies at checkout.'
          )
        );
      }

      if (activeThreshold !== null) {
        var promised = extractPromisedThresholds(answer);
        for (var p = 0; p < promised.length; p++) {
          if (!(activeThreshold > 0) || promised[p] !== activeThreshold) {
            issues.push(
              makeIssue(
                "shipping-threshold-mismatch",
                "error",
                label,
                answerPath,
                'FAQ promises free shipping on "orders of $' +
                  promised[p] +
                  ' or more", which disagrees with the free-shipping threshold ($' +
                  activeThreshold +
                  ").",
                'Update this FAQ answer to say "orders of $' +
                  activeThreshold +
                  ' or more", or adjust the Free Shipping Threshold setting to match.'
              )
            );
          }
        }
      }
    }

    return issues;
  }

  /**
   * Rule 17b: Store Settings shipping FAQ + non-blocking stale-announcement warning.
   */
  function validateShippingCopy(configData, context) {
    var issues = [];
    if (!configData || typeof configData !== "object") return issues;
    var ctx = context || {};

    var rawThreshold =
      configData.shop && configData.shop.freeShippingThreshold !== undefined
        ? configData.shop.freeShippingThreshold
        : ctx.freeShippingThreshold;
    var activeThreshold = resolveFreeShippingThreshold(rawThreshold);

    issues = issues.concat(validateShippingFaq(configData.faq, activeThreshold));

    if (
      !ctx.liveDataUnavailable &&
      activeThreshold !== null &&
      typeof ctx.announcementText === "string" &&
      ctx.announcementText.trim()
    ) {
      var bannerPromised = extractPromisedThresholds(ctx.announcementText);
      for (var i = 0; i < bannerPromised.length; i++) {
        if (!(activeThreshold > 0) || bannerPromised[i] !== activeThreshold) {
          issues.push(
            makeIssue(
              "shipping-threshold-announcement-stale",
              "warning",
              "Free shipping threshold",
              "shop.freeShippingThreshold",
              'The site announcement bar currently says "orders of $' +
                bannerPromised[i] +
                ' or more", which does not match your new $' +
                activeThreshold +
                " threshold.",
              'After saving Store Settings, open Site Content and update the Banner wording to say "orders of $' +
                activeThreshold +
                ' or more".'
            )
          );
          break;
        }
      }
    }

    return issues;
  }

  /**
   * Rule 17c: Site Content announcement bar shipping wording & threshold parity.
   */
  function validateAnnouncementCopy(announcement, context) {
    var issues = [];
    if (!announcement || typeof announcement !== "object") return issues;
    var text = typeof announcement.text === "string" ? announcement.text : "";
    if (!text.trim()) return issues;

    if (ANNOUNCEMENT_OVER_DOLLAR_RE.test(text)) {
      issues.push(
        makeIssue(
          "shipping-over-dollar-wording",
          "error",
          "Banner wording",
          "site.announcement.text",
          'Announcement bar says "over $..." instead of "$... or more", which leaves orders at the exact threshold unclear.',
          'Change "over $..." to "orders of $... or more" so it matches how free shipping applies at checkout.'
        )
      );
    }

    var ctx = context || {};
    var activeThreshold = !ctx.liveDataUnavailable
      ? resolveFreeShippingThreshold(ctx.freeShippingThreshold)
      : null;
    if (activeThreshold !== null) {
      var promised = extractPromisedThresholds(text);
      for (var i = 0; i < promised.length; i++) {
        if (!(activeThreshold > 0) || promised[i] !== activeThreshold) {
          issues.push(
            makeIssue(
              "shipping-threshold-mismatch",
              "error",
              "Banner wording",
              "site.announcement.text",
              'Announcement bar says "orders of $' +
                promised[i] +
                ' or more", which does not match the active free-shipping threshold ($' +
                activeThreshold +
                ").",
              'Update the Banner wording to say "orders of $' +
                activeThreshold +
                ' or more", or update Free Shipping Threshold in Store Settings first.'
            )
          );
        }
      }
    }

    return issues;
  }

  /**
   * Rule 12d: Product draft check when Save as draft is turned on.
   * Blocks drafting the digital gift card (sold cards depend on it — pause sales
   * by turning off In stock instead).
   * For all other products, emits plain-language non-blocking warnings for
   * inbound references (pairsWith, gift bundles, quiz answers, customer reviews,
   * published journal posts, productOrder, and social feed posts) explaining how
   * the build automatically hides and later restores them.
   */
  function validateProductDraftReferences(product, context) {
    var issues = [];
    if (!product || typeof product !== "object" || product.draft !== true) return issues;
    var id = typeof product.id === "string" ? product.id.trim() : "";
    var productLabel = product.name || id || "this product";

    if (id === "yallternative-gift-card" || product.category === "gift-cards") {
      issues.push(
        makeIssue(
          "product-draft-gift-card",
          "error",
          "Save as draft",
          "draft",
          "The gift card can't be saved as a draft because cards already sold depend on it.",
          "Turn Save as draft off and uncheck 'In stock' instead if you want to pause gift card sales."
        )
      );
      return issues;
    }

    if (!id) return issues;

    var ctx = context || {};

    if (ctx.liveDataUnavailable) {
      issues.push(
        makeIssue(
          "product-draft-live-data-unavailable",
          "warning",
          "Save as draft",
          "draft",
          "Live store reference data could not be loaded, so inbound links to '" +
            productLabel +
            "' could not be checked right now.",
          "You can still save as a draft — the site build will automatically hide any gift sets or pairings pointing to it until you turn Save as draft off."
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
            "warning",
            "Save as draft",
            "draft",
            "Paired product '" +
              otherLabel +
              "' (" +
              other.id +
              ") lists '" +
              productLabel +
              "' under Pairs well with.",
            "Heads up: the site will automatically hide this pairing while '" +
              productLabel +
              "' is a draft, and restore it when you publish it again."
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
            "warning",
            "Save as draft",
            "draft",
            "Gift set '" +
              bundleLabel +
              "' includes '" +
              productLabel +
              "', so that gift set will also come off the shop while this product is a draft.",
            "It will come right back automatically when you turn Save as draft off — or swap its products under Shop & Catalog Settings -> Gift Bundles to keep the set live."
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
                "warning",
                "Save as draft",
                "draft",
                "Quiz answer '" +
                  optLabel +
                  "' (" +
                  qLabel +
                  ") recommends '" +
                  productLabel +
                  "'.",
                "Heads up: the quiz will automatically skip this product while it is a draft."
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
          "warning",
          "Save as draft",
          "draft",
          "Customer review by '" + reviewer + "' is attached to '" + productLabel + "'.",
          "Heads up: the review will stay on the Reviews page as a general shop review while this product is a draft, and re-attach when you publish it again."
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
          "warning",
          "Save as draft",
          "draft",
          "Journal post '" + postLabel + "' features '" + productLabel + "'.",
          "Heads up: the featured product card on that post will pause while this product is a draft."
        )
      );
    }

    // 6. catalog-config.json productOrder
    var productOrder = Array.isArray(ctx.productOrder) ? ctx.productOrder : [];
    if (productOrder.indexOf(id) !== -1) {
      issues.push(
        makeIssue(
          "product-draft-referenced-order",
          "warning",
          "Save as draft",
          "draft",
          "'" + productLabel + "' is listed in Shop & Catalog Settings -> Product display order.",
          "No action needed — the build skips drafted items in the display order and remembers its spot when you publish it again."
        )
      );
    }

    // 7. social-feed.json posts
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
          "Social feed post '" + spLabel + "' still tags '" + productLabel + "'.",
          "Optional: update or remove that post in Social Feed so shoppers aren't sent to a paused product."
        )
      );
    }

    // 8. catalog-config.json shop.freeGift.options
    var freeGift =
      ctx.freeGift && typeof ctx.freeGift === "object" && !Array.isArray(ctx.freeGift)
        ? ctx.freeGift
        : null;
    if (freeGift && freeGift.enabled !== false) {
      var rawFgThreshold = freeGift.threshold;
      var fgThreshold =
        rawFgThreshold === null || rawFgThreshold === undefined || rawFgThreshold === ""
          ? NaN
          : Number(rawFgThreshold);
      if (Number.isFinite(fgThreshold) && fgThreshold > 0 && Array.isArray(freeGift.options)) {
        var fgOptions = [];
        for (var fgIdx = 0; fgIdx < freeGift.options.length; fgIdx++) {
          var fgOpt =
            typeof freeGift.options[fgIdx] === "string" ? freeGift.options[fgIdx].trim() : "";
          if (fgOpt && fgOptions.indexOf(fgOpt) === -1) {
            fgOptions.push(fgOpt);
          }
        }
        if (fgOptions.indexOf(id) !== -1) {
          var otherFgIds = fgOptions.filter(function (optId) {
            return optId !== id;
          });
          var fgLookup = {};
          if (ctx.productsById && typeof ctx.productsById === "object") {
            var mapKeys = Object.keys(ctx.productsById);
            for (var mk = 0; mk < mapKeys.length; mk++) {
              fgLookup[mapKeys[mk]] = ctx.productsById[mapKeys[mk]];
            }
          }
          for (var fp = 0; fp < products.length; fp++) {
            if (products[fp] && products[fp].id) {
              fgLookup[products[fp].id] = products[fp];
            }
          }
          var remainingAvailable = 0;
          for (var oi = 0; oi < otherFgIds.length; oi++) {
            var otherProd = fgLookup[otherFgIds[oi]];
            if (
              otherProd &&
              otherProd.draft !== true &&
              !otherProd.comingSoon &&
              otherProd.inStock !== false &&
              !(typeof otherProd.stock === "number" && otherProd.stock <= 0)
            ) {
              remainingAvailable++;
            }
          }
          var leavesZeroOptions =
            otherFgIds.length === 0 || (!ctx.liveDataUnavailable && remainingAvailable === 0);
          issues.push(
            makeIssue(
              "product-draft-referenced-free-gift",
              "warning",
              "Save as draft",
              "draft",
              leavesZeroOptions
                ? "'" +
                    productLabel +
                    "' is listed in Free gift options (shop.freeGift.options), and drafting it leaves zero live in-stock free gift options."
                : "'" + productLabel + "' is listed in Free gift options (shop.freeGift.options).",
              leavesZeroOptions
                ? "Heads up: the site build will remove '" +
                    productLabel +
                    "' from compiled free gift options and hide the milestone free gift tier while no live in-stock option remains. Add another in-stock option under Shop & Catalog Settings -> Free gift, or publish '" +
                    productLabel +
                    "' again to restore it."
                : "Heads up: the site build will automatically remove '" +
                    productLabel +
                    "' from compiled free gift options while it is a draft and restore it when you publish it again."
            )
          );
        }
      }
    }

    return issues;
  }

  /**
   * Square SKU validation: mirrors scripts/qa-check.js so blank/non-string
   * entries, non-array lists, ID/prefix collisions, and cross-product or
   * bundle duplicates are blocked before publish.
   */
  function validateProductSquareSkus(product, context) {
    var issues = [];
    if (!product || typeof product !== "object" || product.squareSkus === undefined) {
      return issues;
    }

    if (!Array.isArray(product.squareSkus)) {
      issues.push(
        makeIssue(
          "square-skus-array",
          "error",
          "Square SKUs (register)",
          "squareSkus",
          "Square SKUs must be a list of text entries.",
          "Add one SKU per row in the Square SKUs list, or clear the list."
        )
      );
      return issues;
    }

    if (!product.squareSkus.length) {
      return issues;
    }

    var ctx = context || {};
    var selfId = typeof product.id === "string" ? product.id.trim() : "";
    var selfIdNorm = selfId ? normalizeSquareSku(selfId) : "";
    var otherIdsNorm = {};
    var otherAliasOwner = {};

    function registerCatalogEntry(entry, fallbackId) {
      if (!entry || typeof entry !== "object" || entry.draft === true) return;
      var entryId =
        typeof entry.id === "string" && entry.id.trim()
          ? entry.id.trim()
          : typeof fallbackId === "string" && fallbackId.trim()
            ? fallbackId.trim()
            : "";
      if (!entryId) return;
      var entryIdNorm = normalizeSquareSku(entryId);
      if (selfIdNorm && entryIdNorm === selfIdNorm) return;
      if (!otherIdsNorm[entryIdNorm]) {
        otherIdsNorm[entryIdNorm] = entryId;
      }
      if (Array.isArray(entry.squareSkus)) {
        for (var j = 0; j < entry.squareSkus.length; j++) {
          var otherRaw = entry.squareSkus[j];
          if (typeof otherRaw !== "string" || !otherRaw.trim()) continue;
          var otherSku = normalizeSquareSku(otherRaw);
          if (!otherAliasOwner[otherSku]) {
            otherAliasOwner[otherSku] = entryId;
          }
        }
      }
    }

    if (!ctx.liveDataUnavailable) {
      if (Array.isArray(ctx.products)) {
        for (var pIdx = 0; pIdx < ctx.products.length; pIdx++) {
          registerCatalogEntry(ctx.products[pIdx]);
        }
      }
      if (ctx.productsById && typeof ctx.productsById === "object") {
        var productKeys = Object.keys(ctx.productsById);
        for (var pk = 0; pk < productKeys.length; pk++) {
          registerCatalogEntry(ctx.productsById[productKeys[pk]], productKeys[pk]);
        }
      }
      if (Array.isArray(ctx.bundles)) {
        for (var bIdx = 0; bIdx < ctx.bundles.length; bIdx++) {
          registerCatalogEntry(ctx.bundles[bIdx]);
        }
      }
      if (ctx.bundlesById && typeof ctx.bundlesById === "object") {
        var bundleKeys = Object.keys(ctx.bundlesById);
        for (var bk = 0; bk < bundleKeys.length; bk++) {
          registerCatalogEntry(ctx.bundlesById[bundleKeys[bk]], bundleKeys[bk]);
        }
      }
    }

    for (var i = 0; i < product.squareSkus.length; i++) {
      var raw = product.squareSkus[i];
      if (typeof raw !== "string" || !raw.trim()) {
        issues.push(
          makeIssue(
            "square-sku-blank",
            "error",
            "Square SKUs (register) (#" + (i + 1) + ")",
            "squareSkus." + i,
            "Square SKU #" + (i + 1) + " is blank or not text.",
            "Enter a non-empty Square SKU or remove the blank entry."
          )
        );
        continue;
      }

      if (ctx.liveDataUnavailable) continue;

      var sku = normalizeSquareSku(raw);
      var head = sku.split(/[/:|\s]/)[0];

      if (otherIdsNorm[sku]) {
        issues.push(
          makeIssue(
            "square-sku-matches-id",
            "error",
            'Square SKU ("' + raw.trim() + '")',
            "squareSkus." + i,
            'Square SKU "' +
              raw +
              '" matches another product or bundle ID (' +
              otherIdsNorm[sku] +
              ").",
            "Use a SKU that does not match another product or bundle ID."
          )
        );
      } else if (head && head !== sku && otherIdsNorm[head]) {
        issues.push(
          makeIssue(
            "square-sku-prefix-collision",
            "error",
            'Square SKU ("' + raw.trim() + '")',
            "squareSkus." + i,
            'Square SKU "' +
              raw +
              '" starts with another product or bundle ID (' +
              otherIdsNorm[head] +
              ").",
            "Use a SKU that does not start with another product or bundle ID before /, :, |, or whitespace."
          )
        );
      } else if (otherAliasOwner[sku]) {
        issues.push(
          makeIssue(
            "square-sku-duplicate",
            "error",
            'Square SKU ("' + raw.trim() + '")',
            "squareSkus." + i,
            'Square SKU "' + raw + '" is already listed on ' + otherAliasOwner[sku] + ".",
            "Remove the duplicate SKU from one item or use a unique SKU."
          )
        );
      }
    }

    return issues;
  }

  /**
   * Validates a single product entry, including cross-checking any bundles that
   * include this product (so lowering a product's price below a bundle price is
   * caught immediately at save time) and checking draft-mode protections and
   * inbound reference notices.
   */
  function validateProduct(product, context) {
    var ctx = context || {};
    var issues = []
      .concat(validateProductPrice(product))
      .concat(validateProductVariants(product))
      .concat(validateProductSquareSkus(product, ctx))
      .concat(validateProductSale(product))
      .concat(validateProductRating(product, ctx))
      .concat(validatePairsWithProduct(product, ctx))
      .concat(validateProductEstimatedBatchDate(product))
      .concat(validateProductIngredients(product))
      .concat(validateProductVeganConflict(product))
      .concat(validateProductComplianceCopy(product))
      .concat(validateProductDraftReferences(product, ctx))
      .concat(
        product && typeof product === "object"
          ? validateSerpTitle({
              primaryTitle: product.name,
              seoTitle: product.seoTitle,
              hasSeoTitleField: true,
              primaryField: "Product name",
              primaryFieldPath: "name",
              seoField: "Google / tab title (optional)",
              seoFieldPath: "seoTitle",
              primaryRuleId: "product-title-serp-length",
              seoRuleId: "product-seo-title-too-long"
            })
              .concat(
                validateSerpDescription({
                  explicitDescription: product.description,
                  fallbackDescription: product.blurb,
                  explicitField: "Search & share blurb",
                  explicitFieldPath: "description",
                  fallbackField: "Product description",
                  fallbackFieldPath: "blurb",
                  explicitRuleId: "product-serp-description-too-long",
                  fallbackRuleId: "product-blurb-serp-length"
                })
              )
              .concat(
                validateSerpUniqueness(
                  {
                    kind: "products",
                    id: product.id,
                    draft: product.draft === true,
                    primaryTitle: product.name,
                    seoTitle: product.seoTitle,
                    explicitDescription: product.description,
                    fallbackDescription: product.blurb,
                    primaryField: "Product name",
                    primaryFieldPath: "name",
                    seoField: "Google / tab title (optional)",
                    seoFieldPath: "seoTitle",
                    explicitField: "Search & share blurb",
                    explicitFieldPath: "description",
                    fallbackField: "Product description",
                    fallbackFieldPath: "blurb",
                    duplicateTitleRuleId: "product-serp-title-duplicate",
                    duplicateDescRuleId: "product-serp-description-duplicate"
                  },
                  ctx
                )
              )
          : []
      );

    // Check bundles containing this product with its updated price (only when live)
    if (
      product &&
      product.draft !== true &&
      product.id &&
      Array.isArray(ctx.bundles) &&
      ctx.productsById
    ) {
      var updatedMap = Object.assign({}, ctx.productsById);
      updatedMap[product.id] = product;
      var affectedBundles = ctx.bundles.filter(function (b) {
        return b && Array.isArray(b.productIds) && b.productIds.indexOf(product.id) !== -1;
      });
      if (affectedBundles.length) {
        var bundleIssues = validateBundles(affectedBundles, {
          productsById: updatedMap,
          draftProductsById: ctx.draftProductsById,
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
   * Validates shop.giftWrap settings in assets/data/catalog-config.json.
   *
   * Paid gift wrap is silently hidden by assets/js/storefront-utils.js and
   * workers/checkout.js whenever enabled !== true or price <= 0. When enabled,
   * block saves with a blank, non-numeric, <= 0 (or sub-cent), or > 100 price,
   * and warn when label is blank so editors know the storefront falls back to
   * "Add gift wrapping".
   */
  function validateGiftWrap(giftWrap) {
    var issues = [];
    if (giftWrap === null || giftWrap === undefined) return issues;

    if (typeof giftWrap !== "object" || Array.isArray(giftWrap)) {
      issues.push(
        makeIssue(
          "gift-wrap-object",
          "error",
          "Gift wrapping",
          "shop.giftWrap",
          "Gift wrapping settings are malformed and could not be read.",
          "Re-enter the Gift wrapping toggle, wording, and price in Shop & Catalog Settings."
        )
      );
      return issues;
    }

    if (giftWrap.enabled !== true) {
      return issues;
    }

    function pushGiftWrapPriceError(message) {
      issues.push(
        makeIssue(
          "gift-wrap-price",
          "error",
          "Gift wrapping -> Gift wrap price",
          "shop.giftWrap.price",
          message,
          "Enter a positive price from $0.01 to $100.00, or toggle Enable gift wrapping off."
        )
      );
    }

    var rawPrice = giftWrap.price;
    var parsedPrice = Number(rawPrice);
    if (rawPrice == null || (typeof rawPrice === "string" && !rawPrice.trim())) {
      pushGiftWrapPriceError(
        "Gift wrap price is required when gift wrapping is enabled — a blank price hides gift wrapping in the cart drawer and Stripe Checkout."
      );
    } else if (
      typeof rawPrice === "boolean" ||
      typeof rawPrice === "object" ||
      !Number.isFinite(parsedPrice)
    ) {
      pushGiftWrapPriceError("Gift wrap price must be a number between $0.01 and $100.00.");
    } else if (parsedPrice < 0.01) {
      pushGiftWrapPriceError(
        "Gift wrap price must be at least $0.01 when gift wrapping is enabled — a $0 or negative price hides gift wrapping at runtime."
      );
    } else if (parsedPrice > 100) {
      pushGiftWrapPriceError("Gift wrap price cannot exceed $100.00.");
    }

    var rawLabel = giftWrap.label;
    if (typeof rawLabel !== "string" || !rawLabel.trim()) {
      issues.push(
        makeIssue(
          "gift-wrap-label-blank",
          "warning",
          "Gift wrapping -> Gift wrap label",
          "shop.giftWrap.label",
          'Gift wrap label is blank, so the cart drawer will fall back to "Add gift wrapping".',
          "Enter a custom Gift wrap label if you want different copy, or leave it blank to use the default."
        )
      );
    }

    return issues;
  }

  function formatTaxonomyNameList(items) {
    if (!Array.isArray(items) || !items.length) return "";
    return items.join(", ");
  }

  function formatTaxonomyGroupCount(count, singular, plural, names) {
    var label = count + " " + (count === 1 ? singular : plural);
    var formattedNames = formatTaxonomyNameList(names);
    return formattedNames ? label + " (" + formattedNames + ")" : label;
  }

  function joinNaturalList(parts) {
    if (!parts.length) return "";
    if (parts.length === 1) return parts[0];
    if (parts.length === 2) return parts[0] + " and " + parts[1];
    return parts.slice(0, -1).join(", ") + ", and " + parts[parts.length - 1];
  }

  function formatTaxonomyEntityLabel(id, lookupMap, fallbackPrefix) {
    var existing =
      lookupMap && Object.prototype.hasOwnProperty.call(lookupMap, id) ? lookupMap[id] : null;
    var displayName =
      existing && typeof existing.label === "string" && existing.label.trim()
        ? existing.label.trim()
        : existing && typeof existing.name === "string" && existing.name.trim()
          ? existing.name.trim()
          : "";
    if (displayName && displayName !== id) {
      return fallbackPrefix + " '" + displayName + "' (" + id + ")";
    }
    return fallbackPrefix + " '" + id + "'";
  }

  /**
   * Warns when saving storeConfig removes a category or concern/vibe that is
   * still referenced by published products, bundles, or quiz answers.
   * Non-blocking ("warning") so intentional catalog restructures can still save.
   */
  function validateStoreConfigTaxonomyReferences(configData, context) {
    var issues = [];
    if (!configData || typeof configData !== "object") return issues;
    var ctx = context || {};
    if (ctx.liveDataUnavailable) return issues;

    var hasCategories = Array.isArray(configData.categories);
    var hasConcerns = Array.isArray(configData.concerns);
    if (!hasCategories && !hasConcerns) return issues;

    var products = Array.isArray(ctx.products) ? ctx.products : [];
    var bundles = Array.isArray(configData.bundles) ? configData.bundles : [];
    var quiz = ctx.quiz && typeof ctx.quiz === "object" ? ctx.quiz : null;
    var questions = quiz ? quiz.questions || quiz.steps || [] : [];

    if (hasCategories) {
      var activeCategoryMap = {};
      for (var c = 0; c < configData.categories.length; c++) {
        var catEntry = configData.categories[c];
        var catId = catEntry && typeof catEntry.id === "string" ? catEntry.id.trim() : "";
        if (catId) activeCategoryMap[catId] = true;
      }

      var missingCategoryOrder = [];
      var missingCategoryRefs = {};
      function getCategoryBucket(id) {
        if (!Object.prototype.hasOwnProperty.call(missingCategoryRefs, id)) {
          missingCategoryOrder.push(id);
          missingCategoryRefs[id] = {
            products: [],
            productKeys: {},
            quizAnswers: [],
            quizKeys: {}
          };
        }
        return missingCategoryRefs[id];
      }

      for (var p = 0; p < products.length; p++) {
        var prod = products[p];
        if (!prod || typeof prod !== "object" || prod.draft === true) continue;
        var prodCat = typeof prod.category === "string" ? prod.category.trim() : "";
        if (!prodCat || activeCategoryMap[prodCat]) continue;
        var prodBucket = getCategoryBucket(prodCat);
        var prodKey = prod.id ? String(prod.id) : "#" + p;
        if (!prodBucket.productKeys[prodKey]) {
          prodBucket.productKeys[prodKey] = true;
          prodBucket.products.push(prod.name || prod.id || "Product #" + (p + 1));
        }
      }

      if (Array.isArray(questions)) {
        for (var qIdx = 0; qIdx < questions.length; qIdx++) {
          var q = questions[qIdx];
          if (!q || !Array.isArray(q.options)) continue;
          for (var oIdx = 0; oIdx < q.options.length; oIdx++) {
            var opt = q.options[oIdx];
            if (!opt || !Array.isArray(opt.categories)) continue;
            var optLabel = opt.label || opt.value || "Option #" + (oIdx + 1);
            var optKey = qIdx + ":" + oIdx;
            for (var oc = 0; oc < opt.categories.length; oc++) {
              var optCat = typeof opt.categories[oc] === "string" ? opt.categories[oc].trim() : "";
              if (!optCat || activeCategoryMap[optCat]) continue;
              var qBucket = getCategoryBucket(optCat);
              if (!qBucket.quizKeys[optKey]) {
                qBucket.quizKeys[optKey] = true;
                qBucket.quizAnswers.push(optLabel);
              }
            }
          }
        }
      }

      for (var mc = 0; mc < missingCategoryOrder.length; mc++) {
        var missingCatId = missingCategoryOrder[mc];
        var catRefs = missingCategoryRefs[missingCatId];
        var catParts = [];
        var catFixTargets = [];
        if (catRefs.products.length) {
          catParts.push(
            formatTaxonomyGroupCount(
              catRefs.products.length,
              "product",
              "products",
              catRefs.products
            )
          );
          catFixTargets.push("those products");
        }
        if (catRefs.quizAnswers.length) {
          catParts.push(
            formatTaxonomyGroupCount(
              catRefs.quizAnswers.length,
              "quiz answer",
              "quiz answers",
              catRefs.quizAnswers
            )
          );
          catFixTargets.push("those quiz answers");
        }
        if (!catParts.length) continue;

        issues.push(
          makeIssue(
            "store-config-removed-category-in-use",
            "warning",
            "Product categories",
            "categories",
            formatTaxonomyEntityLabel(missingCatId, ctx.categoriesById, "Category") +
              " is still used by " +
              joinNaturalList(catParts) +
              ". Removing it will orphan those products from shop category filters and strip the category from quiz answers.",
            "Keep this category, or reassign " +
              joinNaturalList(catFixTargets) +
              " to another category before removing it."
          )
        );
      }
    }

    if (hasConcerns) {
      var activeConcernMap = {};
      for (var v = 0; v < configData.concerns.length; v++) {
        var concernEntry = configData.concerns[v];
        var concernId =
          concernEntry && typeof concernEntry.id === "string" ? concernEntry.id.trim() : "";
        if (concernId) activeConcernMap[concernId] = true;
      }

      var missingConcernOrder = [];
      var missingConcernRefs = {};
      function getConcernBucket(id) {
        if (!Object.prototype.hasOwnProperty.call(missingConcernRefs, id)) {
          missingConcernOrder.push(id);
          missingConcernRefs[id] = {
            products: [],
            productKeys: {},
            bundles: [],
            bundleKeys: {},
            quizAnswers: [],
            quizKeys: {}
          };
        }
        return missingConcernRefs[id];
      }

      for (var cp = 0; cp < products.length; cp++) {
        var cProd = products[cp];
        if (!cProd || typeof cProd !== "object" || cProd.draft === true) continue;
        if (!Array.isArray(cProd.concerns)) continue;
        var cProdKey = cProd.id ? String(cProd.id) : "#" + cp;
        var cProdLabel = cProd.name || cProd.id || "Product #" + (cp + 1);
        for (var pc = 0; pc < cProd.concerns.length; pc++) {
          var prodConcern = typeof cProd.concerns[pc] === "string" ? cProd.concerns[pc].trim() : "";
          if (!prodConcern || activeConcernMap[prodConcern]) continue;
          var cpBucket = getConcernBucket(prodConcern);
          if (!cpBucket.productKeys[cProdKey]) {
            cpBucket.productKeys[cProdKey] = true;
            cpBucket.products.push(cProdLabel);
          }
        }
      }

      for (var b = 0; b < bundles.length; b++) {
        var bundle = bundles[b];
        if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.concerns)) continue;
        var bKey = bundle.id ? String(bundle.id) : "#" + b;
        var bLabel = bundle.name || bundle.id || "Gift Bundle #" + (b + 1);
        for (var bc = 0; bc < bundle.concerns.length; bc++) {
          var bundleConcern =
            typeof bundle.concerns[bc] === "string" ? bundle.concerns[bc].trim() : "";
          if (!bundleConcern || activeConcernMap[bundleConcern]) continue;
          var bBucket = getConcernBucket(bundleConcern);
          if (!bBucket.bundleKeys[bKey]) {
            bBucket.bundleKeys[bKey] = true;
            bBucket.bundles.push(bLabel);
          }
        }
      }

      if (Array.isArray(questions)) {
        for (var cqIdx = 0; cqIdx < questions.length; cqIdx++) {
          var cq = questions[cqIdx];
          if (!cq || !Array.isArray(cq.options)) continue;
          for (var coIdx = 0; coIdx < cq.options.length; coIdx++) {
            var cOpt = cq.options[coIdx];
            if (!cOpt || typeof cOpt !== "object") continue;
            var cOptLabel = cOpt.label || cOpt.value || "Option #" + (coIdx + 1);
            var cOptKey = cqIdx + ":" + coIdx;

            if (Array.isArray(cOpt.concerns)) {
              for (var ov = 0; ov < cOpt.concerns.length; ov++) {
                var optConcern =
                  typeof cOpt.concerns[ov] === "string" ? cOpt.concerns[ov].trim() : "";
                if (!optConcern || activeConcernMap[optConcern]) continue;
                var ovBucket = getConcernBucket(optConcern);
                if (!ovBucket.quizKeys[cOptKey]) {
                  ovBucket.quizKeys[cOptKey] = true;
                  ovBucket.quizAnswers.push(cOptLabel);
                }
              }
            }

            var shopConcern = typeof cOpt.shopConcern === "string" ? cOpt.shopConcern.trim() : "";
            if (shopConcern && !activeConcernMap[shopConcern]) {
              var scBucket = getConcernBucket(shopConcern);
              if (!scBucket.quizKeys[cOptKey]) {
                scBucket.quizKeys[cOptKey] = true;
                scBucket.quizAnswers.push(cOptLabel);
              }
            }
          }
        }
      }

      for (var mv = 0; mv < missingConcernOrder.length; mv++) {
        var missingConcernId = missingConcernOrder[mv];
        var concernRefs = missingConcernRefs[missingConcernId];
        var concernParts = [];
        var concernFixTargets = [];
        if (concernRefs.products.length) {
          concernParts.push(
            formatTaxonomyGroupCount(
              concernRefs.products.length,
              "product",
              "products",
              concernRefs.products
            )
          );
          concernFixTargets.push("those products");
        }
        if (concernRefs.bundles.length) {
          concernParts.push(
            formatTaxonomyGroupCount(
              concernRefs.bundles.length,
              "gift set",
              "gift sets",
              concernRefs.bundles
            )
          );
          concernFixTargets.push("those gift sets");
        }
        if (concernRefs.quizAnswers.length) {
          concernParts.push(
            formatTaxonomyGroupCount(
              concernRefs.quizAnswers.length,
              "quiz answer",
              "quiz answers",
              concernRefs.quizAnswers
            )
          );
          concernFixTargets.push("those quiz answers");
        }
        if (!concernParts.length) continue;

        issues.push(
          makeIssue(
            "store-config-removed-concern-in-use",
            "warning",
            "Vibe filters",
            "concerns",
            formatTaxonomyEntityLabel(missingConcernId, ctx.concernsById, "Vibe") +
              " is still used by " +
              joinNaturalList(concernParts) +
              ". Removing it will drop this vibe filter from those items and strip it from quiz routing.",
            "Keep this vibe filter, or update " +
              joinNaturalList(concernFixTargets) +
              " to another vibe before removing it."
          )
        );
      }
    }

    return issues;
  }

  /**
   * Validates shop.freeGift settings in assets/data/catalog-config.json.
   *
   * Mirrors admin/config.yml bounds (threshold integer 0..1000), warns on
   * blank names or drafted/out-of-stock/coming-soon options, blocks unknown
   * or duplicate option IDs, and blocks non-empty option lists with zero live
   * in-stock products so the storefront milestone bar never promises a gift
   * that cart.js / workers/checkout.js silently drop.
   */
  function validateFreeGift(freeGift, context) {
    var issues = [];
    if (freeGift === null || freeGift === undefined || freeGift === false) return issues;

    if (typeof freeGift !== "object" || Array.isArray(freeGift)) {
      issues.push(
        makeIssue(
          "free-gift-object",
          "error",
          "Free gift",
          "shop.freeGift",
          "Free gift settings are malformed and could not be read.",
          "Re-enter the Free gift threshold, name, and options in Shop & Catalog Settings."
        )
      );
      return issues;
    }

    if (freeGift.enabled === false) {
      return issues;
    }

    var ctx = context || {};
    var rawThreshold = freeGift.threshold;
    var isBlankThreshold =
      rawThreshold === null ||
      rawThreshold === undefined ||
      (typeof rawThreshold === "string" && !rawThreshold.trim());
    var thresholdValid = false;
    var parsedThreshold = NaN;

    if (isBlankThreshold || typeof rawThreshold === "boolean" || typeof rawThreshold === "object") {
      issues.push(
        makeIssue(
          "free-gift-threshold",
          "error",
          "Free gift -> Free gift threshold",
          "shop.freeGift.threshold",
          "Free gift threshold must be a whole dollar amount from $0 to $1,000.",
          "Enter a whole number from 0 to 1000 (enter 0 to turn the free gift off)."
        )
      );
    } else {
      parsedThreshold = Number(rawThreshold);
      if (!Number.isFinite(parsedThreshold)) {
        issues.push(
          makeIssue(
            "free-gift-threshold",
            "error",
            "Free gift -> Free gift threshold",
            "shop.freeGift.threshold",
            "Free gift threshold must be a whole dollar amount from $0 to $1,000.",
            "Enter a whole number from 0 to 1000 (enter 0 to turn the free gift off)."
          )
        );
      } else if (!Number.isInteger(parsedThreshold)) {
        issues.push(
          makeIssue(
            "free-gift-threshold",
            "error",
            "Free gift -> Free gift threshold",
            "shop.freeGift.threshold",
            "Free gift threshold must be a whole dollar amount without cents.",
            "Enter a whole number from 0 to 1000 (enter 0 to turn the free gift off)."
          )
        );
      } else if (parsedThreshold < 0) {
        issues.push(
          makeIssue(
            "free-gift-threshold",
            "error",
            "Free gift -> Free gift threshold",
            "shop.freeGift.threshold",
            "Free gift threshold cannot be negative.",
            "Enter 0 to turn the free gift off, or a whole dollar amount from $1 to $1,000."
          )
        );
      } else if (parsedThreshold > 1000) {
        issues.push(
          makeIssue(
            "free-gift-threshold",
            "error",
            "Free gift -> Free gift threshold",
            "shop.freeGift.threshold",
            "Free gift threshold cannot exceed $1,000.",
            "Enter a whole dollar amount from $0 to $1,000."
          )
        );
      } else {
        thresholdValid = true;
      }
    }

    // Threshold 0 turns the promotion off cleanly with zero free gift errors or warnings.
    if (thresholdValid && parsedThreshold === 0) {
      return issues;
    }

    var rawName = freeGift.name;
    if (typeof rawName !== "string" || !rawName.trim()) {
      issues.push(
        makeIssue(
          "free-gift-name-blank",
          "warning",
          "Free gift -> Free gift name",
          "shop.freeGift.name",
          'Free gift name is blank, so the storefront will fall back to "Free Handcrafted Pocket Salve".',
          "Enter a custom Free gift name if you want different copy, or leave it blank to use the default."
        )
      );
    }

    if (freeGift.options !== undefined && freeGift.options !== null) {
      if (!Array.isArray(freeGift.options)) {
        issues.push(
          makeIssue(
            "free-gift-options-array",
            "error",
            "Free gift -> Free gift options",
            "shop.freeGift.options",
            "Free gift options must be a list of product IDs.",
            "Select one or more products in Free gift options, or clear the list."
          )
        );
      } else if (freeGift.options.length > 0) {
        var seenOptionIds = {};
        var uniqueOptionIds = [];
        var hasMalformedOption = false;

        for (var i = 0; i < freeGift.options.length; i++) {
          var rawOpt = freeGift.options[i];
          var optId = typeof rawOpt === "string" ? rawOpt.trim() : "";
          if (!optId) {
            hasMalformedOption = true;
            issues.push(
              makeIssue(
                "free-gift-option-unknown",
                "error",
                "Free gift -> Free gift options",
                "shop.freeGift.options",
                "Free gift option #" + (i + 1) + " is blank or invalid.",
                "Remove the blank entry and select active products in Free gift options."
              )
            );
            continue;
          }
          if (seenOptionIds[optId]) {
            issues.push(
              makeIssue(
                "free-gift-option-duplicate",
                "error",
                "Free gift -> Free gift options",
                "shop.freeGift.options",
                'Free gift option "' + optId + '" is listed more than once.',
                "Remove the duplicate product from Free gift options."
              )
            );
            continue;
          }
          seenOptionIds[optId] = true;
          uniqueOptionIds.push(optId);
        }

        // Skip cross-file product lookups gracefully when offline or catalog data wasn't loaded.
        var hasCatalogData =
          !ctx.liveDataUnavailable &&
          ((ctx.productsById && typeof ctx.productsById === "object") ||
            Array.isArray(ctx.products));

        if (hasCatalogData) {
          var productsMap = {};
          if (ctx.productsById && typeof ctx.productsById === "object") {
            var pKeys = Object.keys(ctx.productsById);
            for (var pk = 0; pk < pKeys.length; pk++) {
              productsMap[pKeys[pk]] = ctx.productsById[pKeys[pk]];
            }
          }
          if (Array.isArray(ctx.products)) {
            for (var pi = 0; pi < ctx.products.length; pi++) {
              var prodEntry = ctx.products[pi];
              if (prodEntry && prodEntry.id && !productsMap[prodEntry.id]) {
                productsMap[prodEntry.id] = prodEntry;
              }
            }
          }

          var availableCount = 0;
          for (var u = 0; u < uniqueOptionIds.length; u++) {
            var id = uniqueOptionIds[u];
            var prod = productsMap[id];
            var draftProd = getDraftProduct(ctx, id);

            if ((prod && prod.draft === true) || (!prod && draftProd)) {
              var draftEntry = prod && prod.draft === true ? prod : draftProd;
              var draftLabel =
                draftEntry && draftEntry.name ? draftEntry.name + " (" + id + ")" : id;
              issues.push(
                makeIssue(
                  "free-gift-option-draft",
                  "warning",
                  "Free gift -> Free gift options",
                  "shop.freeGift.options",
                  'Free gift option "' +
                    draftLabel +
                    '" is saved as a draft and is hidden from shoppers.',
                  "Publish the product again to restore it as a free gift option, or remove it from Free gift options."
                )
              );
            } else if (!prod) {
              issues.push(
                makeIssue(
                  "free-gift-option-unknown",
                  "error",
                  "Free gift -> Free gift options",
                  "shop.freeGift.options",
                  'Free gift option "' + id + '" does not match any product in the catalog.',
                  "Remove the unknown product ID and choose active products in Free gift options."
                )
              );
            } else {
              var prodLabel = prod.name ? prod.name + " (" + id + ")" : id;
              var isComingSoon = Boolean(prod.comingSoon);
              var isOutOfStock =
                prod.inStock === false || (typeof prod.stock === "number" && prod.stock <= 0);
              if (isComingSoon) {
                issues.push(
                  makeIssue(
                    "free-gift-option-coming-soon",
                    "warning",
                    "Free gift -> Free gift options",
                    "shop.freeGift.options",
                    'Free gift option "' +
                      prodLabel +
                      '" is marked Coming soon and is hidden from shoppers.',
                    "Launch the product or pick an in-stock product in Free gift options."
                  )
                );
              } else if (isOutOfStock) {
                issues.push(
                  makeIssue(
                    "free-gift-option-out-of-stock",
                    "warning",
                    "Free gift -> Free gift options",
                    "shop.freeGift.options",
                    'Free gift option "' +
                      prodLabel +
                      '" is out of stock and is hidden from shoppers.',
                    "Restock the product or pick another in-stock product in Free gift options."
                  )
                );
              } else {
                availableCount++;
              }
            }
          }

          if ((uniqueOptionIds.length > 0 || hasMalformedOption) && availableCount === 0) {
            issues.push(
              makeIssue(
                "free-gift-no-available-options",
                "error",
                "Free gift -> Free gift options",
                "shop.freeGift.options",
                "None of the configured Free gift options are currently published and in stock, so shoppers who reach the threshold would receive no gift.",
                "Add at least one published, in-stock product to Free gift options, restock/publish an existing option, or set Free gift threshold to 0 to pause the promotion."
              )
            );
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
        validateCustomBox(data.shop && data.shop.customBox, categoryIds, ctx.products, {
          liveDataUnavailable: ctx.liveDataUnavailable
        })
      )
      .concat(
        validateFreeGift(data.shop && data.shop.freeGift, {
          products: ctx.products,
          productsById: ctx.productsById,
          draftProductsById: ctx.draftProductsById,
          liveDataUnavailable: ctx.liveDataUnavailable
        })
      )
      .concat(validateGiftWrap(data.shop && data.shop.giftWrap))
      .concat(
        validateBundles(data.bundles, {
          productsById: ctx.productsById,
          draftProductsById: ctx.draftProductsById,
          liveDataUnavailable: ctx.liveDataUnavailable,
          includeBundleDiscountWarnings: true
        })
      )
      .concat(validateStoreConfigTaxonomyReferences(data, ctx))
      .concat(validateStoreFaq(data.faq))
      .concat(validateShippingCopy(data, ctx));
  }

  /**
   * Validates the content singleton (assets/data/content.json).
   */
  function validateContent(contentData, context) {
    if (!contentData || typeof contentData !== "object") return [];
    var issues = [];
    var search = contentData.search;
    if (search && typeof search === "object") {
      issues = issues.concat(validateSearchExtraSynonyms(search.extraSynonyms));
    }
    var site = contentData.site;
    if (site && typeof site === "object") {
      issues = issues
        .concat(validateSeasonalNotice(site.seasonalNotice))
        .concat(validateSiteSocial(site.social));
      if (site.announcement) {
        issues = issues.concat(validateAnnouncementCopy(site.announcement, context));
      }
    }
    var journal = contentData.journal;
    if (journal && typeof journal === "object") {
      issues = issues.concat(
        validateSerpTitle({
          primaryTitle: journal.title,
          hasSeoTitleField: false,
          primaryField: "Journal page -> Page title",
          primaryFieldPath: "journal.title",
          primaryRuleId: "content-journal-title-serp-length"
        })
      );
    }
    return issues;
  }

  /**
   * Validates the Customer Reviews singleton (assets/data/site-reviews.json).
   * - Draft productId -> warning (review-draft-product)
   * - Unknown productId -> error (or warning when liveDataUnavailable) (review-dangling-product)
   * - Blank productId -> valid whole-shop review (no issues)
   * - verifiedBuyer === true without orderRef -> non-blocking warning (review-verified-without-order-ref)
   * - Non-empty date failing ISO_DAY_RE -> error (review-date-format)
   */
  function validateReviews(reviewsData, context) {
    var issues = [];
    if (!reviewsData || typeof reviewsData !== "object") return issues;
    var ctx = context || {};
    var list = Array.isArray(reviewsData)
      ? reviewsData
      : Array.isArray(reviewsData.reviews)
        ? reviewsData.reviews
        : [];

    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (!r || typeof r !== "object") continue;
      var label = r.name || r.id || "#" + (i + 1);
      var pathPrefix = "reviews." + i;

      if (!isBlankValue(r.productId) && ctx.productsById) {
        var pid = String(r.productId).trim();
        if (!ctx.productsById[pid]) {
          var draftProd = getDraftProduct(ctx, pid);
          if (draftProd) {
            var draftLabel = draftProd.name || pid;
            issues.push(
              makeIssue(
                "review-draft-product",
                "warning",
                'Review "' + label + '" -> Product',
                pathPrefix + ".productId",
                'Review "' +
                  label +
                  "\" references '" +
                  draftLabel +
                  "' (" +
                  pid +
                  "), which is currently saved as a draft.",
                "The live storefront hides this product link automatically while '" +
                  draftLabel +
                  "' is a draft (showing it as a whole-shop review) — keep this selection so it restores automatically when you publish it again."
              )
            );
          } else {
            issues.push(
              makeIssue(
                "review-dangling-product",
                ctx.liveDataUnavailable ? "warning" : "error",
                'Review "' + label + '" -> Product',
                pathPrefix + ".productId",
                'Review "' +
                  label +
                  "\" has productId '" +
                  pid +
                  "', which is not a product in products.json.",
                "Pick an existing product in Product, or leave it blank for a whole-shop review."
              )
            );
          }
        }
      }

      if (r.verifiedBuyer === true && isBlankValue(r.orderRef)) {
        issues.push(
          makeIssue(
            "review-verified-without-order-ref",
            "warning",
            'Review "' + label + '" -> Verified buyer?',
            pathPrefix + ".verifiedBuyer",
            'Review "' +
              label +
              '" is marked as a Verified buyer without a Matched order reference.',
            "Add the matched order reference in Matched order reference (which shows the Verified buyer badge automatically), or turn off Verified buyer? unless confirmed via Etsy or an in-person market."
          )
        );
      }

      if (!isBlankValue(r.date) && (typeof r.date !== "string" || !ISO_DAY_RE.test(r.date))) {
        issues.push(
          makeIssue(
            "review-date-format",
            "error",
            'Review "' + label + '" -> Review date',
            pathPrefix + ".date",
            'Review "' +
              label +
              '" has an invalid Review date ("' +
              String(r.date) +
              '"). Expected YYYY-MM-DD format.',
            "Pick a date using the Review date calendar (YYYY-MM-DD), or clear the field."
          )
        );
      }
    }

    return issues;
  }

  /**
   * Rule 12d: Social Feed Backup URL permalink and productId referential integrity.
   */
  function validateSocialFeed(socialFeed, context) {
    var issues = [];
    if (!socialFeed || typeof socialFeed !== "object") return issues;
    var posts = Array.isArray(socialFeed.posts)
      ? socialFeed.posts
      : Array.isArray(socialFeed)
        ? socialFeed
        : [];
    var ctx = context || {};

    for (var i = 0; i < posts.length; i++) {
      var post = posts[i];
      if (!post || typeof post !== "object") continue;
      var postLabel = post.id || post.productName || "Social post #" + (i + 1);

      if (!isBlankValue(post.url) && !instagramPermalink(post.url)) {
        issues.push(
          makeIssue(
            "social-feed-invalid-url",
            "error",
            "Instagram post link",
            "posts." + i + ".url",
            "Social feed post '" +
              postLabel +
              "' has an invalid Instagram post link ('" +
              String(post.url).trim() +
              "').",
            "Paste an https://instagram.com /p/, /reel/, or /tv/ post link, or leave the field blank for a product spotlight."
          )
        );
      }

      var pid = typeof post.productId === "string" ? post.productId.trim() : "";
      if (pid && ctx.productsById && !ctx.productsById[pid]) {
        var draftProduct = getDraftProduct(ctx, pid);
        if (draftProduct) {
          var draftLabel = draftProduct.name || pid;
          issues.push(
            makeIssue(
              "social-feed-draft-product",
              "warning",
              "Tagged product",
              "posts." + i + ".productId",
              "Social feed post '" +
                postLabel +
                "' tags '" +
                draftLabel +
                "' (" +
                pid +
                "), which is currently saved as a draft.",
              "The live storefront pauses this product tag automatically while '" +
                draftLabel +
                "' is a draft — keep this selection so it restores automatically when you publish it again."
            )
          );
        } else {
          issues.push(
            makeIssue(
              "social-feed-dangling-product",
              ctx.liveDataUnavailable ? "warning" : "error",
              "Tagged product",
              "posts." + i + ".productId",
              "Social feed post '" +
                postLabel +
                "' has productId '" +
                pid +
                "', which is not a product in products.json.",
              "Pick an existing product in Tagged product, or clear the field."
            )
          );
        }
      }
    }

    return issues;
  }

  /**
   * Validates a single CMS image path string against the shared media contract:
   * - Must live directly inside /assets/img/ (accepts both "/assets/img/<file>"
   *   and "assets/img/<file>"; rejects external URLs, subfolders, traversal,
   *   and non-printable characters).
   * - Must end with a lowercase .jpg, .jpeg, .png, or .webp extension.
   * - Blank/omitted values are ignored here (required fields are enforced by
   *   the CMS widget schema).
   */
  function validateImagePath(value, fieldLabel, fieldPath) {
    if (isBlankValue(value)) return [];
    var label = fieldLabel || "Photo";
    var fPath = fieldPath || "image";
    if (typeof value !== "string") {
      return [
        makeIssue(
          "media-image-path",
          "error",
          label,
          fPath,
          label +
            " must be a photo stored directly in the Photos & Media folder (/assets/img/), not a subfolder or external link.",
          "Choose or upload a JPG, PNG, or WebP photo using the photo picker."
        )
      ];
    }

    var trimmed = value.trim();
    if (!trimmed) return [];

    var rel = trimmed.charAt(0) === "/" ? trimmed.slice(1) : trimmed;
    var hasValidPrefix = trimmed.indexOf("//") !== 0 && rel.indexOf("assets/img/") === 0;
    var filename = hasValidPrefix ? rel.slice("assets/img/".length) : "";
    var hasUnsafeChars =
      !filename ||
      filename === "." ||
      filename === ".." ||
      filename.indexOf("/") !== -1 ||
      filename.indexOf("\\") !== -1 ||
      filename.indexOf("?") !== -1 ||
      filename.indexOf("#") !== -1 ||
      /[^\x20-\x7e]/.test(filename);

    if (!hasValidPrefix || hasUnsafeChars) {
      return [
        makeIssue(
          "media-image-path",
          "error",
          label,
          fPath,
          label +
            ' ("' +
            trimmed +
            '") must be a photo stored directly in the Photos & Media folder (/assets/img/), not a subfolder or external link.',
          "Choose or upload a JPG, PNG, or WebP photo using the photo picker."
        )
      ];
    }

    var dotIdx = filename.lastIndexOf(".");
    var ext = dotIdx > 0 ? filename.slice(dotIdx) : "";
    if (/^\.(heic|heif)$/i.test(ext)) {
      return [
        makeIssue(
          "media-image-heic",
          "error",
          label,
          fPath,
          label +
            ' ("' +
            trimmed +
            '") is still in Apple HEIC/HEIF format, which cannot be published directly.',
          "Re-upload the photo through the photo picker so it converts automatically, or save it as a JPG or PNG on your device and upload it again."
        )
      ];
    }
    if (ALLOWED_IMAGE_EXTENSIONS.indexOf(ext) !== -1) {
      return [];
    }
    if (ALLOWED_IMAGE_EXTENSIONS.indexOf(ext.toLowerCase()) !== -1) {
      return [
        makeIssue(
          "media-image-extension-case",
          "error",
          label,
          fPath,
          label +
            ' ("' +
            trimmed +
            '") has an uppercase file extension. Photo filenames must end in lowercase .jpg, .jpeg, .png, or .webp.',
          "Re-upload the photo through Photos & Media (which tidies the filename automatically) or rename the extension to lowercase."
        )
      ];
    }

    return [
      makeIssue(
        "media-image-extension",
        "error",
        label,
        fPath,
        label +
          ' ("' +
          trimmed +
          '") uses an unsupported file type. Only JPG, JPEG, PNG, and WebP photos can be published.',
        "Replace it with a .jpg, .jpeg, .png, or .webp photo from Photos & Media."
      )
    ];
  }

  /**
   * Validates all image fields on a CMS entry before Save so unsupported file
   * types (.gif, .svg, .avif, unconverted .heic/.heif, non-images) and paths
   * outside /assets/img/ are blocked immediately in /admin.
   */
  function validateEntryImages(target, data) {
    var issues = [];
    if (!data || typeof data !== "object") return issues;

    function pushImage(val, label, fieldPath) {
      var found = validateImagePath(val, label, fieldPath);
      for (var k = 0; k < found.length; k++) {
        issues.push(found[k]);
      }
    }

    if (target === "products" || target === "product") {
      pushImage(data.image, "Main photo", "image");
      if (Array.isArray(data.images)) {
        for (var pIdx = 0; pIdx < data.images.length; pIdx++) {
          var gItem = data.images[pIdx];
          if (gItem && typeof gItem === "object") {
            pushImage(gItem.photo, "Gallery photo #" + (pIdx + 1), "images." + pIdx + ".photo");
          } else if (typeof gItem === "string") {
            pushImage(gItem, "Gallery photo #" + (pIdx + 1), "images." + pIdx);
          }
        }
      }
    } else if (target === "journal") {
      pushImage(data.image, "Featured photo", "image");
    } else if (target === "events") {
      if (Array.isArray(data.upcoming)) {
        for (var uIdx = 0; uIdx < data.upcoming.length; uIdx++) {
          var ev = data.upcoming[uIdx];
          if (!ev || typeof ev !== "object") continue;
          var evLabel = ev.title || ev.name || "Event #" + (uIdx + 1);
          pushImage(
            ev.image,
            'Event "' + evLabel + '" -> Event image',
            "upcoming." + uIdx + ".image"
          );
        }
      }
      if (Array.isArray(data.workshops)) {
        for (var wIdx = 0; wIdx < data.workshops.length; wIdx++) {
          var ws = data.workshops[wIdx];
          if (!ws || typeof ws !== "object") continue;
          var wsLabel = ws.title || ws.name || "Workshop #" + (wIdx + 1);
          pushImage(
            ws.image,
            'Workshop "' + wsLabel + '" -> Ticket image',
            "workshops." + wIdx + ".image"
          );
        }
      }
    } else if (target === "reviews") {
      var revList = Array.isArray(data) ? data : Array.isArray(data.reviews) ? data.reviews : [];
      for (var rIdx = 0; rIdx < revList.length; rIdx++) {
        var rev = revList[rIdx];
        if (!rev || typeof rev !== "object" || !Array.isArray(rev.photos)) continue;
        var revLabel = rev.name || rev.id || "#" + (rIdx + 1);
        for (var rpIdx = 0; rpIdx < rev.photos.length; rpIdx++) {
          var rp = rev.photos[rpIdx];
          var rpVal = rp && typeof rp === "object" ? rp.photo : rp;
          pushImage(
            rpVal,
            'Review "' + revLabel + '" -> Photo #' + (rpIdx + 1),
            "reviews." + rIdx + ".photos." + rpIdx + ".photo"
          );
        }
      }
    } else if (target === "content") {
      if (data.site && typeof data.site === "object") {
        pushImage(data.site.logoDesktop, "Desktop logo", "site.logoDesktop");
        pushImage(data.site.logoMobile, "Mobile logo", "site.logoMobile");
        pushImage(data.site.ogImage, "Link preview image", "site.ogImage");
      }
      if (data.home && typeof data.home === "object") {
        pushImage(data.home.heroImage, "Hero photo", "home.heroImage");
        pushImage(data.home.featureImage, "Story photo", "home.featureImage");
      }
      if (data.about && typeof data.about === "object") {
        pushImage(data.about.bioImage, "Main bio photo", "about.bioImage");
        pushImage(data.about.secondaryImage, "Second photo", "about.secondaryImage");
      }
      if (data.shop && typeof data.shop === "object") {
        pushImage(data.shop.giftCardImage, "Gift card banner photo", "shop.giftCardImage");
      }
      if (data.contact && typeof data.contact === "object") {
        pushImage(data.contact.image, "Contact photo", "contact.image");
      }
    } else if (target === "socialFeed") {
      var postList = Array.isArray(data) ? data : Array.isArray(data.posts) ? data.posts : [];
      for (var sIdx = 0; sIdx < postList.length; sIdx++) {
        var sp = postList[sIdx];
        if (!sp || typeof sp !== "object") continue;
        var spLabel = sp.id || sp.productName || "Social post #" + (sIdx + 1);
        pushImage(sp.image, 'Social post "' + spLabel + '" -> Photo', "posts." + sIdx + ".image");
      }
    }

    return issues;
  }

  var PRESCRIPTION_CHECK_TARGETS = {
    content: true,
    storeConfig: true,
    events: true,
    reviews: true,
    journal: true,
    quiz: true,
    wholesale: true,
    socialFeed: true,
    products: true,
    product: true
  };

  var PRESCRIPTION_LABEL_OVERRIDES = {
    faq: "FAQ",
    seo: "SEO",
    seoTitle: "Google / tab title",
    seoDescription: "Google search description",
    ogImage: "Link preview image",
    blurb: "Short description",
    cta: "Button text",
    url: "Link",
    id: "ID",
    sku: "SKU",
    usageGuide: "Usage guide",
    howToApply: "How to apply",
    ingredientsNote: "Ingredients note",
    extraSynonyms: "Extra search words",
    modalSubtitle: "Quiz window subtitle"
  };

  function humanizeFieldKey(key) {
    if (Object.prototype.hasOwnProperty.call(PRESCRIPTION_LABEL_OVERRIDES, key)) {
      return PRESCRIPTION_LABEL_OVERRIDES[key];
    }
    var spaced = String(key)
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!spaced) return "Field";
    return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
  }

  function formatPrescriptionFieldLabel(labelParts) {
    if (!labelParts || labelParts.length === 0) return "Copy";
    return labelParts.join(" -> ");
  }

  /**
   * Cross-collection pre-save check matching scripts/qa-check.js (/prescription/i):
   * blocks saving any CMS entry that renders into TOP_PAGES when any string field
   * contains "prescription" (case-insensitive, including plurals and hyphenated
   * forms like "non-prescription").
   *
   * Skips quiz.subtitle, quiz.modalSubtitle (covered by validateQuizCopy /
   * quiz-copy-prescription) and content.search.extraSynonyms (covered by
   * validateSearchExtraSynonyms) so existing rules never emit duplicate errors.
   */
  function validatePrescriptionCopy(target, data) {
    var issues = [];
    if (!target || !PRESCRIPTION_CHECK_TARGETS[target]) return issues;
    if (!data || typeof data !== "object") return issues;

    function shouldSkipPath(fieldPath) {
      if (target === "quiz" && (fieldPath === "subtitle" || fieldPath === "modalSubtitle")) {
        return true;
      }
      if (
        target === "content" &&
        (fieldPath === "search.extraSynonyms" || fieldPath.indexOf("search.extraSynonyms.") === 0)
      ) {
        return true;
      }
      return false;
    }

    function walk(node, pathParts, labelParts) {
      if (node === null || node === undefined) return;
      var fieldPath = pathParts.join(".");
      if (fieldPath && shouldSkipPath(fieldPath)) return;

      if (typeof node === "string") {
        if (QUIZ_PRESCRIPTION_RE.test(node)) {
          var fieldLabel = formatPrescriptionFieldLabel(labelParts);
          issues.push(
            makeIssue(
              "copy-prescription-word",
              "error",
              fieldLabel,
              fieldPath || "copy",
              fieldLabel +
                ' uses the word "prescription", which reads as a drug/medical claim and blocks publishing.',
              "Rephrase " +
                fieldLabel +
                ' without the word "prescription" (for example, use "match", "recommendation", or "routine").'
            )
          );
        }
        return;
      }

      if (Array.isArray(node)) {
        for (var i = 0; i < node.length; i++) {
          var item = node[i];
          var itemPath = pathParts.concat([String(i)]);
          var itemLabelParts = labelParts.slice();
          var itemIndexTag = "#" + (i + 1);
          if (itemLabelParts.length > 0) {
            itemLabelParts[itemLabelParts.length - 1] =
              itemLabelParts[itemLabelParts.length - 1] + " " + itemIndexTag;
          } else {
            itemLabelParts.push("Item " + itemIndexTag);
          }
          walk(item, itemPath, itemLabelParts);
        }
        return;
      }

      if (typeof node === "object") {
        var keys = Object.keys(node);
        for (var k = 0; k < keys.length; k++) {
          var key = keys[k];
          walk(node[key], pathParts.concat([key]), labelParts.concat([humanizeFieldKey(key)]));
        }
      }
    }

    if (Array.isArray(data)) {
      if (target === "reviews") {
        walk(data, ["reviews"], ["Review"]);
      } else if (target === "socialFeed") {
        walk(data, ["posts"], ["Social post"]);
      } else {
        walk(data, [], []);
      }
    } else {
      walk(data, [], []);
    }

    return issues;
  }

  /**
   * Unified entry-point for Sveltia CMS preSave validation.
   * @param {string} target - "products" | "storeConfig" | "events" | "content" | "journal" | "quiz" | "reviews" | "wholesale" | "socialFeed"
   * @param {Object} data - Plain JS entry data object
   * @param {Object} [context] - Optional cross-file context ({ products, productsById, draftProductsById, bundles, bundlesById, categoriesById, concernsById, siteReviews, reviewedProductIds, etsyListingIds, freeShippingThreshold, announcementText, liveDataUnavailable })
   */
  var WHOLESALE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var WHOLESALE_PORTAL_URL_RE = /^(https:\/\/[^\s"'<>]+|\/assets\/[^\s"'<>]+)$/;

  function validateWholesale(wholesale, context) {
    var issues = [];
    if (!wholesale || typeof wholesale !== "object") return issues;
    var ctx = context || {};

    var email = typeof wholesale.wholesaleEmail === "string" ? wholesale.wholesaleEmail.trim() : "";
    if (!email || !WHOLESALE_EMAIL_RE.test(email)) {
      issues.push(
        makeIssue(
          "wholesale-invalid-email",
          "error",
          "Wholesale email",
          "wholesaleEmail",
          email
            ? "Wholesale email ('" + email + "') is not a valid email address."
            : "Wholesale email is required.",
          "Enter a valid email address such as wholesale@yallternativeliving.com."
        )
      );
    }

    var tiers = Array.isArray(wholesale.marginTiers) ? wholesale.marginTiers : [];
    if (!tiers.length) {
      issues.push(
        makeIssue(
          "wholesale-empty-margin-tiers",
          "error",
          "Volume margin tiers",
          "marginTiers",
          "At least one volume margin tier is required (it populates the stockist form's Estimated Order Tier dropdown).",
          "Add at least one tier such as '$200–$400' with '50% off MSRP'."
        )
      );
    } else {
      var seenTiers = {};
      for (var t = 0; t < tiers.length; t++) {
        var tierRow = tiers[t];
        var tierLabel = tierRow && typeof tierRow.tier === "string" ? tierRow.tier.trim() : "";
        var tierMargin = tierRow && typeof tierRow.margin === "string" ? tierRow.margin.trim() : "";
        if (!tierLabel) {
          issues.push(
            makeIssue(
              "wholesale-tier-blank-label",
              "error",
              "Volume margin tiers",
              "marginTiers." + t + ".tier",
              "Margin tier #" + (t + 1) + " is missing an Order tier label.",
              "Fill in an order range such as '$200–$400' or delete the empty row."
            )
          );
        } else {
          var tierKey = tierLabel.toLowerCase();
          if (seenTiers[tierKey]) {
            issues.push(
              makeIssue(
                "wholesale-tier-duplicate",
                "error",
                "Volume margin tiers",
                "marginTiers." + t + ".tier",
                "Duplicate volume margin tier '" + tierLabel + "'.",
                "Keep each Order tier unique so the stockist form dropdown has no duplicate choices."
              )
            );
          }
          seenTiers[tierKey] = true;
        }
        if (!tierMargin) {
          issues.push(
            makeIssue(
              "wholesale-tier-blank-margin",
              "error",
              "Volume margin tiers",
              "marginTiers." + t + ".margin",
              "Margin tier #" + (t + 1) + " is missing its Margin / perk wording.",
              "Fill in the wholesale margin or perk (for example, '50% off MSRP')."
            )
          );
        }
      }
    }

    var featured = Array.isArray(wholesale.featuredProducts) ? wholesale.featuredProducts : [];
    var seenFeatured = {};
    for (var f = 0; f < featured.length; f++) {
      var item = featured[f];
      if (!item || typeof item !== "object") continue;
      var pid = typeof item.id === "string" ? item.id.trim() : "";
      var casePack = typeof item.casePack === "string" ? item.casePack.trim() : "";
      if (!pid) {
        issues.push(
          makeIssue(
            "wholesale-featured-blank-product",
            "error",
            "Featured wholesale-ready products",
            "featuredProducts." + f + ".id",
            "Featured wholesale SKU #" + (f + 1) + " has no product selected.",
            "Pick a published product or remove the empty row."
          )
        );
        continue;
      }
      if (seenFeatured[pid]) {
        issues.push(
          makeIssue(
            "wholesale-featured-duplicate",
            "error",
            "Featured wholesale-ready products",
            "featuredProducts." + f + ".id",
            "Featured wholesale SKU '" + pid + "' is listed more than once.",
            "Remove the duplicate row so each shelf staple appears once."
          )
        );
      }
      seenFeatured[pid] = true;
      if (!casePack) {
        issues.push(
          makeIssue(
            "wholesale-featured-blank-case-pack",
            "warning",
            "Featured wholesale-ready products",
            "featuredProducts." + f + ".casePack",
            "Featured wholesale SKU '" +
              pid +
              "' has no Case pack set (will fall back to '6-pack').",
            "Enter a case pack such as '6-pack' or '12-pack'."
          )
        );
      }
      if (ctx.productsById) {
        var prod = ctx.productsById[pid];
        if (!prod) {
          var draftProd = getDraftProduct(ctx, pid);
          if (draftProd) {
            issues.push(
              makeIssue(
                "wholesale-featured-draft",
                "error",
                "Featured wholesale-ready products",
                "featuredProducts." + f + ".id",
                "Featured wholesale SKU '" +
                  (draftProd.name || pid) +
                  "' is still a draft and is not published on the storefront.",
                "Publish the product first or pick a live catalog item."
              )
            );
          } else {
            issues.push(
              makeIssue(
                "wholesale-featured-unknown",
                "error",
                "Featured wholesale-ready products",
                "featuredProducts." + f + ".id",
                "Featured wholesale SKU '" + pid + "' does not match any published product.",
                "Choose a live product from the catalog or remove this entry."
              )
            );
          }
        } else if (prod.isGiftCard || pid === "yallternative-gift-card") {
          issues.push(
            makeIssue(
              "wholesale-featured-gift-card",
              "error",
              "Featured wholesale-ready products",
              "featuredProducts." + f + ".id",
              "Digital gift card ('" +
                (prod.name || pid) +
                "') cannot be featured as a wholesale case-pack SKU.",
              "Pick a physical small-batch product instead."
            )
          );
        } else if (prod.comingSoon) {
          issues.push(
            makeIssue(
              "wholesale-featured-coming-soon",
              "error",
              "Featured wholesale-ready products",
              "featuredProducts." + f + ".id",
              "Featured wholesale SKU '" +
                (prod.name || pid) +
                "' is marked Coming Soon and cannot be ordered yet.",
              "Pick an active wholesale-ready product instead."
            )
          );
        } else if (prod.inStock === false) {
          issues.push(
            makeIssue(
              "wholesale-featured-sold-out",
              "warning",
              "Featured wholesale-ready products",
              "featuredProducts." + f + ".id",
              "Featured wholesale SKU '" +
                (prod.name || pid) +
                "' is currently marked out of stock.",
              "Confirm you still want it showcased to stockists or swap in an in-stock staple."
            )
          );
        }
      }
    }

    if (Array.isArray(wholesale.additionalTerms)) {
      for (var a = 0; a < wholesale.additionalTerms.length; a++) {
        var extra = wholesale.additionalTerms[a];
        var eLabel = extra && typeof extra.label === "string" ? extra.label.trim() : "";
        var eValue = extra && typeof extra.value === "string" ? extra.value.trim() : "";
        if (!eLabel || !eValue) {
          issues.push(
            makeIssue(
              "wholesale-additional-term-incomplete",
              "error",
              "Additional policy & terms rows",
              "additionalTerms." + a,
              "Additional policy row #" +
                (a + 1) +
                " must include both a Term label and Term details.",
              "Fill in both fields or delete the incomplete row."
            )
          );
        }
      }
    }

    if (Array.isArray(wholesale.retailChannels)) {
      var nonEmptyChannels = 0;
      var seenChannels = {};
      for (var c = 0; c < wholesale.retailChannels.length; c++) {
        var ch =
          typeof wholesale.retailChannels[c] === "string" ? wholesale.retailChannels[c].trim() : "";
        if (!ch) {
          issues.push(
            makeIssue(
              "wholesale-retail-channel-blank",
              "error",
              "Form retail channel options",
              "retailChannels." + c,
              "Retail channel option #" + (c + 1) + " is blank.",
              "Enter a channel name (for example, 'Brick-and-Mortar Boutique') or delete the blank row."
            )
          );
          continue;
        }
        nonEmptyChannels++;
        var chKey = ch.toLowerCase();
        if (seenChannels[chKey]) {
          issues.push(
            makeIssue(
              "wholesale-retail-channel-duplicate",
              "error",
              "Form retail channel options",
              "retailChannels." + c,
              "Duplicate retail channel option '" + ch + "'.",
              "Remove the duplicate option."
            )
          );
        }
        seenChannels[chKey] = true;
      }
      if (nonEmptyChannels === 0) {
        issues.push(
          makeIssue(
            "wholesale-retail-channels-empty",
            "error",
            "Form retail channel options",
            "retailChannels",
            "Form retail channel options cannot be empty.",
            "Keep at least one option such as 'Brick-and-Mortar Boutique'."
          )
        );
      }
    }

    var pLabel = typeof wholesale.portalLabel === "string" ? wholesale.portalLabel.trim() : "";
    var pUrl = typeof wholesale.portalUrl === "string" ? wholesale.portalUrl.trim() : "";
    if (pUrl && !WHOLESALE_PORTAL_URL_RE.test(pUrl)) {
      issues.push(
        makeIssue(
          "wholesale-portal-invalid-url",
          "error",
          "Direct ordering / line sheet URL",
          "portalUrl",
          "Direct ordering / line sheet URL ('" + pUrl + "') must start with https:// or /assets/.",
          "Use an https:// URL (such as your Faire Direct link) or a /assets/... PDF path."
        )
      );
    }
    if ((pLabel && !pUrl) || (!pLabel && pUrl)) {
      issues.push(
        makeIssue(
          "wholesale-portal-incomplete",
          "warning",
          "Direct ordering / line sheet button",
          pLabel ? "portalUrl" : "portalLabel",
          "Both Direct ordering / line sheet button label and URL are needed for the button to appear on wholesale.html.",
          "Fill in both fields or clear both to hide the button."
        )
      );
    }

    return issues;
  }

  function validateEntry(target, data, context) {
    var issues = [];
    if (target === "products" || target === "product") {
      issues = validateProduct(data, context);
    } else if (target === "storeConfig") {
      issues = validateStoreConfig(data, context);
    } else if (target === "events") {
      issues = [].concat(validateEventDateRanges(data)).concat(validateWorkshopTicketing(data));
    } else if (target === "content") {
      issues = validateContent(data, context);
    } else if (target === "journal") {
      issues = validateJournalPost(data, context);
    } else if (target === "quiz") {
      issues = [].concat(validateQuizCopy(data)).concat(validateQuizReferences(data, context));
    } else if (target === "reviews") {
      issues = validateReviews(data, context);
    } else if (target === "wholesale") {
      issues = validateWholesale(data, context);
    } else if (target === "socialFeed") {
      issues = validateSocialFeed(data, context);
    }

    issues = issues.concat(validateEntryImages(target, data));
    issues = issues.concat(validatePrescriptionCopy(target, data));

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
    GIFT_CARD_OPTION_LABEL_RE: GIFT_CARD_OPTION_LABEL_RE,
    SEARCH_SYNONYM_BANNED: SEARCH_SYNONYM_BANNED,
    BUNDLE_DISCOUNT_MIN_PCT: BUNDLE_DISCOUNT_MIN_PCT,
    BUNDLE_DISCOUNT_MAX_PCT: BUNDLE_DISCOUNT_MAX_PCT,
    SERP_TITLE_MAX: SERP_TITLE_MAX,
    SERP_DESC_MAX: SERP_DESC_MAX,
    INGREDIENTS_EXEMPT_CATEGORIES: INGREDIENTS_EXEMPT_CATEGORIES,
    ALLOWED_IMAGE_EXTENSIONS: ALLOWED_IMAGE_EXTENSIONS,
    malformedOzFragments: malformedOzFragments,
    formatDisplayValue: formatDisplayValue,
    optionStockKey: optionStockKey,
    normalizeSynonymKey: normalizeSynonymKey,
    normalizeSquareSku: normalizeSquareSku,
    bundlePricing: bundlePricing,
    validateProductPrice: validateProductPrice,
    validateProductVariants: validateProductVariants,
    validateProductSquareSkus: validateProductSquareSkus,
    validateProductSale: validateProductSale,
    validateProductRating: validateProductRating,
    validatePairsWithProduct: validatePairsWithProduct,
    validateProductEstimatedBatchDate: validateProductEstimatedBatchDate,
    validateSeasonalNotice: validateSeasonalNotice,
    validateSiteSocial: validateSiteSocial,
    validateProductIngredients: validateProductIngredients,
    validateProductVeganConflict: validateProductVeganConflict,
    validateProductComplianceCopy: validateProductComplianceCopy,
    validateCategorySales: validateCategorySales,
    validateVolumePricing: validateVolumePricing,
    isCustomBoxEligibleProduct: isCustomBoxEligibleProduct,
    countEligibleCustomBoxProducts: countEligibleCustomBoxProducts,
    validateCustomBox: validateCustomBox,
    validateFreeGift: validateFreeGift,
    validateGiftWrap: validateGiftWrap,
    validateSearchExtraSynonyms: validateSearchExtraSynonyms,
    validateEventDateRanges: validateEventDateRanges,
    validateWorkshopTicketing: validateWorkshopTicketing,
    validateBundles: validateBundles,
    validateJournalPost: validateJournalPost,
    validateWholesale: validateWholesale,
    validateSocialFeed: validateSocialFeed,
    validateQuizCopy: validateQuizCopy,
    validateQuizReferences: validateQuizReferences,
    validateProductDraftReferences: validateProductDraftReferences,
    validateStoreFaq: validateStoreFaq,
    validateShippingFaq: validateShippingFaq,
    validateShippingCopy: validateShippingCopy,
    validateAnnouncementCopy: validateAnnouncementCopy,
    truncateForMeta: truncateForMeta,
    resolveSerpTitle: resolveSerpTitle,
    resolveSerpDescription: resolveSerpDescription,
    validateSerpTitle: validateSerpTitle,
    validateSerpDescription: validateSerpDescription,
    validateSerpUniqueness: validateSerpUniqueness,
    validateProduct: validateProduct,
    validateStoreConfigTaxonomyReferences: validateStoreConfigTaxonomyReferences,
    validateStoreConfig: validateStoreConfig,
    validateContent: validateContent,
    validateReviews: validateReviews,
    validateImagePath: validateImagePath,
    validateEntryImages: validateEntryImages,
    validatePrescriptionCopy: validatePrescriptionCopy,
    validateEntry: validateEntry
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.CmsValidationRules = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
