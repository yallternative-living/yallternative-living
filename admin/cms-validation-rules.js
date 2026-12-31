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

  const sharedUtils = loadModule("YL_UTILS", "../assets/js/storefront-utils.js");
  const cardUtils = loadModule("YL_CARD_UTILS", "../assets/js/product-card-utils.js");
  const workshopUtils = loadModule("YL_WORKSHOP_UTILS", "../assets/js/workshop-utils.js");
  const searchQueryPolicy = loadModule("SearchQueryPolicy", "./search-query-policy.js");

  function safeLinkUrl(url) {
    if (typeof sharedUtils?.safeLinkUrl === "function") {
      return sharedUtils.safeLinkUrl(url);
    }
    // eslint-disable-next-line no-control-regex
    const s = url ? String(url).replace(/[\u0000-\u0020\u007f]+/g, "") : "";
    const m = /^([a-z][a-z0-9+.-]*):/i.exec(s);
    return !s || (m && !/^(https?|mailto)$/i.test(m[1])) ? "" : s;
  }

  function workshopSpotsGiven(v) {
    if (typeof workshopUtils?.workshopSpotsGiven === "function") {
      return workshopUtils.workshopSpotsGiven(v);
    }
    return typeof v === "number" || (typeof v === "string" && v.trim() !== "");
  }

  function workshopSellsOnSite(w) {
    if (typeof workshopUtils?.workshopSellsOnSite === "function") {
      return workshopUtils.workshopSellsOnSite(w);
    }
    if (!w || typeof w !== "object" || (typeof w.ticketUrl === "string" && w.ticketUrl.trim())) {
      return false;
    }
    const p = +w.price;
    const s = +w.spots;
    return workshopSpotsGiven(w.spots) && isFinite(p) && p > 0 && Number.isInteger(s) && s >= 0;
  }

  function instagramPermalink(url) {
    if (typeof sharedUtils?.instagramPermalink === "function") {
      return sharedUtils.instagramPermalink(url);
    }
    if (typeof cardUtils?.instagramPermalink === "function") {
      return cardUtils.instagramPermalink(url);
    }
    const cleaned = url ? String(url).trim() : "";
    return /^https:\/\/(?:www\.)?instagram\.com\/(?:p|reel|tv)\/[A-Za-z0-9_-]+(?:\/)?(?:[?#].*)?$/i.test(
      cleaned
    )
      ? cleaned
      : "";
  }

  const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const OZ_LABEL_RE = /(\d)(\s*)(oz)\b/gi;
  const FORBIDDEN_VARIANT_CHARS_RE = /[[\]|]/;
  const GIFT_CARD_OPTION_LABEL_RE = /^Preset \$\d+(?:\.\d{1,2})?$/;
  const ETSY_LISTING_RE = /\/listing\/(\d+)(?:\/|$)/;

  /* Words refused anywhere in search.extraSynonyms because they read as a
     medical or treatment claim. Shared with scripts/build-site-data.js. */
  const SEARCH_SYNONYM_BANNED = [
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

  const BUNDLE_DISCOUNT_MIN_PCT = 5;
  const BUNDLE_DISCOUNT_MAX_PCT = 20;
  const SERP_TITLE_MAX = 60;
  const SERP_DESC_MAX = 155;
  const INGREDIENTS_EXEMPT_CATEGORIES = ["apparel", "gift-cards"];
  const ALLOWED_IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"];

  const VEGAN_BEESWAX_RE = /\bbeeswax\b|\bcera\s+alba\b/i;
  const VEGAN_LANOLIN_RE = /\blanolin\b/i;
  const METHYLISOTHIAZOLINONE_RE = /methylisothiazolinone/i;
  const PURE_ESSENTIAL_OILS_RE = /pure\s+essential\s+oils/i;
  const SYNTHETIC_PRESERVATIVE_RE = /germall|preservative|phenoxyethanol|diazolidinyl|urea/i;
  const PET_SAFETY_CLAIM_RE = /safe (?:around|for) pets|pet[- ]safe|safe around cats/i;
  const QUIZ_PRESCRIPTION_RE = /prescription/i;
  const SHIPPING_FAQ_QUESTION_RE = /ship|processing/i;
  const SHIPPING_FAQ_DEFERRAL_RE = /check the (?:specific )?product (?:description|page)/i;
  const SHIPPING_FAQ_OVER_DOLLAR_RE = /(?:orders?|shipping)[^<.]{0,40}\bover \$\d/i;
  const ANNOUNCEMENT_OVER_DOLLAR_RE = /over \$\d/i;
  const FREE_SHIPPING_PROMISE_RE = /orders of \$(\d+(?:\.\d+)?) or more/gi;

  const SITE_SOCIAL_CHANNELS = {
    instagram: "Instagram",
    tiktok: "TikTok",
    facebook: "Facebook",
    etsy: "Etsy shop",
    pinterest: "Pinterest",
    youtube: "YouTube"
  };

  function makeIssue(ruleId, severity, field, fieldPath, message, fix) {
    return {
      ruleId,
      severity,
      field,
      fieldPath,
      message,
      fix
    };
  }

  /**
   * Returns any malformed ounce fragments in a size label (e.g. "2oz",
   * "2  oz", "2 OZ"). Canonical form is "N oz" (single space, lowercase unit).
   */
  function malformedOzFragments(label) {
    const bad = [];
    let m;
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
    return String(value ?? "")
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
    const map = productsMap || {};
    if (!bundle || !Array.isArray(bundle.productIds)) return null;
    const missing = bundle.productIds.filter((id) => {
      return !map[id];
    });
    if (missing.length) return null;
    const fullPrice = bundle.productIds.reduce((sum, id) => {
      const prod = map[id];
      const original = prod.originalPrice || prod.price;
      return sum + original;
    }, 0);
    const fixed = bundle.price;
    const bundlePrice =
      typeof fixed === "number" && Number.isFinite(fixed) && fixed > 0
        ? Math.round(fixed * 100) / 100
        : Math.round(fullPrice * (1 - (bundle.discountPercent || 0) / 100) * 100) / 100;
    return { fullPrice, bundlePrice };
  }

  function formatDisplayValue(value) {
    if (value === null || value === undefined) return "blank";
    if (typeof value === "string") {
      const trimmed = value.trim();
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
    const issues = [];
    if (!product || typeof product !== "object") return issues;
    const price = product.price;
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
    const issues = [];
    if (!product || !product.variants) return issues;
    const v = product.variants;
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

    const seenLabels = {};
    let hasZeroDelta = false;
    const countedOptions = [];
    const productId = typeof product.id === "string" ? product.id.trim() : "";
    const isGiftCard = productId === "yallternative-gift-card" || product.category === "gift-cards";

    for (let i = 0; i < v.options.length; i++) {
      const o = v.options[i] || {};
      const optPath = "variants.options." + i;
      const optLabel = typeof o.label === "string" ? o.label : "";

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
          const badOz = malformedOzFragments(optLabel);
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
      const keys = v.options.map((opt) => {
        return optionStockKey(opt && opt.label);
      });
      const badKey = keys.some((k, idx) => {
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
    const issues = [];
    if (!product || !product.sale) return issues;
    const s = product.sale;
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

    const regularPrice = typeof product.price === "number" ? product.price : NaN;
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
    const issues = [];
    if (!product || product.rating == null) return issues;
    const r = product.rating;
    const ctx = context || {};

    const rangeOk =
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
    const hasContext =
      ctx.reviewedProductIds != null ||
      ctx.siteReviews != null ||
      ctx.etsyListingIds != null ||
      ctx.liveDataUnavailable;
    if (!hasContext) return issues;

    const listingMatch = ETSY_LISTING_RE.exec(String(product.etsyUrl || ""));
    const hasEtsyListing =
      ctx.etsyListingIds != null
        ? !!(listingMatch && ctx.etsyListingIds[listingMatch[1]])
        : !!listingMatch;

    let reviewedMap = ctx.reviewedProductIds || null;
    if (!reviewedMap && Array.isArray(ctx.siteReviews)) {
      reviewedMap = {};
      for (let i = 0; i < ctx.siteReviews.length; i++) {
        const rev = ctx.siteReviews[i];
        if (rev && rev.productId) reviewedMap[rev.productId] = true;
      }
    }
    const hasSiteReview = !!(reviewedMap && product.id && reviewedMap[product.id]);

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
    const issues = [];
    if (!product || typeof product !== "object") {
      return issues;
    }
    const ctx = context || {};
    const id = product.id || "unknown";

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
        for (let i = 0; i < product.pairsWith.length; i++) {
          const pairedId = product.pairsWith[i];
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
            const draftPaired = getDraftProduct(ctx, pairedId);
            if (draftPaired) {
              const draftPairedLabel = draftPaired.name || pairedId;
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
    const issues = [];
    if (!product || typeof product !== "object") {
      return issues;
    }
    const val = product.estimatedBatchDate;
    if (val === undefined || val === null || val === "") {
      return issues;
    }
    const id = product.id || "unknown";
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
    const issues = [];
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
    const issues = [];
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
    const keys = Object.keys(social);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const val = social[key];
      if (val === undefined || val === null || val === "") {
        continue;
      }
      const label = SITE_SOCIAL_CHANNELS[key] || key;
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
    const issues = [];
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

    const hasCats = Array.isArray(categoryIds) && categoryIds.length > 0;
    for (let i = 0; i < sales.length; i++) {
      const s = sales[i] || {};
      const prefix = "Category sale #" + (i + 1);
      if (hasCats && !categoryIds.includes(s.category)) {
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
    const issues = [];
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

    const hasCats = Array.isArray(categoryIds) && categoryIds.length > 0;
    const seenRuleIds = {};

    for (let idx = 0; idx < volRules.length; idx++) {
      const r = volRules[idx] || {};
      const tag = r.id || "#" + (idx + 1);
      const pathPrefix = "volumePricing." + idx;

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

      if (hasCats && (!r.category || !categoryIds.includes(r.category))) {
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
        const qvStr = String(r.qualifyingVariant);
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
          const badRuleOz = malformedOzFragments(qvStr);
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
        const normQ = String(r.qualifyingVariant || "")
          .trim()
          .toLowerCase()
          .replace(/\s+/g, "");
        for (let pIdx = 0; pIdx < products.length; pIdx++) {
          const p = products[pIdx];
          if (!p || p.category !== r.category) continue;
          let qualifies = true;
          if (normQ) {
            const options = (p.variants && p.variants.options) || [];
            if (options.length) {
              qualifies = options.some((opt) => {
                return String(opt.label).trim().toLowerCase().replace(/\s+/g, "") === normQ;
              });
            } else {
              const text = (
                String(p.name || "") +
                " " +
                String(p.blurb || "") +
                " " +
                String(p.description || "")
              )
                .toLowerCase()
                .replace(/\s+/g, "");
              qualifies = text.includes(normQ);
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
    const options =
      product.variants && Array.isArray(product.variants.options) ? product.variants.options : [];
    if (options.length > 0) {
      const hasOpenOption = options.some((opt) => {
        return typeof opt?.label === "string" && opt.label.trim() && !opt.soldOut;
      });
      if (!hasOpenOption) return false;
    }
    const cats = Array.isArray(eligibleCategories) ? eligibleCategories : [];
    if (cats.length > 0 && !cats.includes(product.category)) return false;
    return true;
  }

  /**
   * Counts how many products in a list qualify for the given Build-Your-Own Box
   * configuration.
   */
  function countEligibleCustomBoxProducts(products, customBox) {
    if (!Array.isArray(products)) return 0;
    const cats =
      customBox && typeof customBox === "object" && Array.isArray(customBox.eligibleCategories)
        ? customBox.eligibleCategories
        : [];
    let count = 0;
    for (let i = 0; i < products.length; i++) {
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
    const issues = [];
    if (customBox === null || customBox === undefined) return issues;
    const opts = options || {};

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

    const minItems = customBox.minItems;
    const maxItems = customBox.maxItems;
    const minValid =
      typeof minItems === "number" && Number.isInteger(minItems) && minItems >= 2 && minItems <= 20;
    const maxValid =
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

    const discount = customBox.discountPercent;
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

    const rawCats = customBox.eligibleCategories;
    const hasCats = Array.isArray(categoryIds) && categoryIds.length > 0;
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
      const unknownCats = [];
      const seenUnknown = {};
      for (let cIdx = 0; cIdx < rawCats.length; cIdx++) {
        const catVal = rawCats[cIdx];
        const catKey = typeof catVal === "string" ? catVal.trim() : String(catVal);
        if (typeof catVal !== "string" || !catKey || !categoryIds.includes(catVal)) {
          const label = catKey || "(blank)";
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
        const unverifiedCount = Array.isArray(products)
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
        const eligibleCount = countEligibleCustomBoxProducts(products, customBox);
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
    const issues = [];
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

    const medicalTerms =
      searchQueryPolicy && Array.isArray(searchQueryPolicy.MEDICAL_QUERY_TERMS)
        ? searchQueryPolicy.MEDICAL_QUERY_TERMS
        : null;
    const substantiationTerms =
      searchQueryPolicy && Array.isArray(searchQueryPolicy.QUERY_SIDE_SUBSTANTIATION_WORDS)
        ? searchQueryPolicy.QUERY_SIDE_SUBSTANTIATION_WORDS
        : null;
    const matchBest =
      typeof searchQueryPolicy?.bestHit === "function"
        ? searchQueryPolicy.bestHit
        : typeof searchQueryPolicy?.firstHit === "function"
          ? searchQueryPolicy.firstHit
          : null;

    function findPolicyHit(texts, list) {
      if (!matchBest || !list) return null;
      for (let tIdx = 0; tIdx < texts.length; tIdx++) {
        const hit = matchBest(texts[tIdx], list);
        if (hit) return hit;
      }
      return null;
    }

    for (let i = 0; i < extra.length; i++) {
      const entry = extra[i];
      const pathPrefix = "search.extraSynonyms." + i;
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

      const key = normalizeSynonymKey(entry.key);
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

      const terms = (Array.isArray(entry.terms) ? entry.terms : [])
        .filter((t) => {
          return typeof t === "string" && t.trim();
        })
        .map((t) => {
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

      const rawKeyDisplay = entry.key.trim();
      const rawKeyText = rawKeyDisplay.replace(/_/g, " ");
      const normKeyText = key.replace(/_/g, " ");
      const keyTexts = rawKeyText === normKeyText ? [rawKeyText] : [rawKeyText, normKeyText];

      const subjects = [
        {
          display: rawKeyDisplay,
          texts: keyTexts,
          fieldLabel: 'Extra search words ("' + key + '") -> Key word',
          fieldPath: pathPrefix + ".key"
        }
      ];
      for (let termIdx = 0; termIdx < terms.length; termIdx++) {
        subjects.push({
          display: terms[termIdx],
          texts: [terms[termIdx]],
          fieldLabel: 'Extra search words ("' + key + '") -> Words customers type',
          fieldPath: pathPrefix + ".terms." + termIdx
        });
      }

      for (let sIdx = 0; sIdx < subjects.length; sIdx++) {
        const subject = subjects[sIdx];
        if (medicalTerms && substantiationTerms && matchBest) {
          const medHit = findPolicyHit(subject.texts, medicalTerms);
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

          const subHit = findPolicyHit(subject.texts, substantiationTerms);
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
          const words = subject.texts[0]
            .toLowerCase()
            .split(/[^a-z0-9']+/)
            .filter(Boolean);
          for (let wIdx = 0; wIdx < words.length; wIdx++) {
            const word = words[wIdx];
            if (SEARCH_SYNONYM_BANNED.includes(word)) {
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
    const issues = [];
    if (!events || typeof events !== "object") return issues;

    function checkEvent(evt, kind, listKey, idx) {
      if (!evt || typeof evt !== "object") return;
      const start = String(evt.date || "");
      const end = String(evt.endDate || "");
      if (!ISO_DAY_RE.test(start) || !ISO_DAY_RE.test(end) || end >= start) return;
      const label = evt.name || evt.id || "(no name)";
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

    const upcoming = Array.isArray(events.upcoming) ? events.upcoming : [];
    for (let i = 0; i < upcoming.length; i++) {
      const ev = upcoming[i];
      checkEvent(ev, ev && ev.kind === "workshop" ? "workshop" : "event", "upcoming", i);
    }
    const workshops = Array.isArray(events.workshops) ? events.workshops : [];
    for (let j = 0; j < workshops.length; j++) {
      checkEvent(workshops[j], "workshop", "workshops", j);
    }

    return issues;
  }

  /**
   * Rule 10b: Workshop ticketing completeness, value validity, and external link
   * override diagnostics (aligned with assets/js/workshop-utils.js).
   */
  function validateWorkshopTicketing(events) {
    const issues = [];
    if (!events || typeof events !== "object") return issues;

    function checkWorkshop(w, listKey, idx) {
      if (!w || typeof w !== "object") return;
      const label = w.name || w.id || "(no name)";
      const pathPrefix = listKey + "." + idx;

      const priceGiven =
        typeof w.price === "number" || (typeof w.price === "string" && w.price.trim() !== "");
      const priceNum = Number(w.price);
      const validPrice = priceGiven && isFinite(priceNum) && priceNum > 0;

      const spotsGiven = workshopSpotsGiven(w.spots);
      const spotsNum = Number(w.spots);
      const validSpots =
        spotsGiven && isFinite(spotsNum) && Number.isInteger(spotsNum) && spotsNum >= 0;

      const rawUrl = typeof w.ticketUrl === "string" ? w.ticketUrl.trim() : "";
      const hasUrl = rawUrl !== "";
      const safeUrl = hasUrl ? safeLinkUrl(rawUrl) : "";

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

    const workshops = Array.isArray(events.workshops) ? events.workshops : [];
    for (let i = 0; i < workshops.length; i++) {
      checkWorkshop(workshops[i], "workshops", i);
    }

    const upcoming = Array.isArray(events.upcoming) ? events.upcoming : [];
    for (let j = 0; j < upcoming.length; j++) {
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
    const issues = [];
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

    const ctx = context || {};
    const productsMap = ctx.productsById || null;
    const seenIds = {};

    for (let i = 0; i < bundles.length; i++) {
      const b = bundles[i] || {};
      const label = b.name || b.id || "Bundle #" + (i + 1);
      const pathPrefix = "bundles." + i;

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
        const missingIds = b.productIds.filter((pid) => {
          return !productsMap[pid];
        });
        if (missingIds.length) {
          const draftedIds = [];
          const unknownIds = [];
          for (let m = 0; m < missingIds.length; m++) {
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
            const draftedLabels = draftedIds.map((pid) => {
              const draftEntry = getDraftProduct(ctx, pid);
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
          const pricing = bundlePricing(b, productsMap);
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
              const pct = ((pricing.fullPrice - pricing.bundlePrice) / pricing.fullPrice) * 100;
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
    const issues = [];
    if (!opts || typeof opts !== "object") return issues;
    const primaryRaw = opts.primaryTitle;
    const seoRaw = opts.seoTitle;
    const hasSeoTitleField = Boolean(opts.hasSeoTitleField);
    const primary = primaryRaw == null ? "" : String(primaryRaw).replace(/\s+/g, " ").trim();
    const seo = seoRaw == null ? "" : String(seoRaw).replace(/\s+/g, " ").trim();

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
      const fixText = hasSeoTitleField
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
    const limit = maxLen || SERP_DESC_MAX;
    const clean = String(text ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (clean.length <= limit) return clean;
    const slice = clean.slice(0, limit - 1);
    const lastSpace = slice.lastIndexOf(" ");
    const base = lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
    return base.replace(/[\s,;:.!?-]+$/, "") + "\u2026";
  }

  /**
   * Mirrors scripts/build-site-data.js#pdpPageTitle so pre-save validation
   * resolves the exact same <title> string checked by scripts/qa-check.js.
   */
  function resolveSerpTitle(primaryTitle, seoTitle) {
    const override = String(seoTitle ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (override) {
      return override.includes("|")
        ? truncateForMeta(override, SERP_TITLE_MAX)
        : resolveSerpTitle(override);
    }
    const clean = String(primaryTitle ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean) return "";
    if (/y'?allternative/i.test(clean)) return truncateForMeta(clean, SERP_TITLE_MAX);
    const full = clean + " | Y'allternative Living";
    if (full.length <= SERP_TITLE_MAX) return full;
    const shortTitle = clean + " | Y'allternative";
    return shortTitle.length <= SERP_TITLE_MAX
      ? shortTitle
      : truncateForMeta(clean, SERP_TITLE_MAX);
  }

  function resolveSerpDescription(explicitDesc, fallbackDesc) {
    const explicit = String(explicitDesc ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (explicit) return truncateForMeta(explicit, SERP_DESC_MAX);
    const fallback = String(fallbackDesc ?? "")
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
    const issues = [];
    if (!opts || typeof opts !== "object") return issues;
    const explicitRaw = opts.explicitDescription;
    const fallbackRaw = opts.fallbackDescription;
    const explicit = explicitRaw == null ? "" : String(explicitRaw).replace(/\s+/g, " ").trim();
    const fallback = fallbackRaw == null ? "" : String(fallbackRaw).replace(/\s+/g, " ").trim();
    const explicitField = opts.explicitField || "Search & share blurb";
    const explicitFieldPath = opts.explicitFieldPath || "description";
    const fallbackField = opts.fallbackField || "Product description";
    const fallbackFieldPath = opts.fallbackFieldPath || "blurb";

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
    const issues = [];
    if (!opts || typeof opts !== "object") return issues;
    if (opts.draft === true) return issues;
    const ctx = context || {};
    if (ctx.liveDataUnavailable === true) return issues;

    const entryKind = opts.kind || "products";
    const entryId = opts.id == null ? "" : String(opts.id).trim();
    const resolvedTitle = resolveSerpTitle(opts.primaryTitle, opts.seoTitle);
    const resolvedDesc = resolveSerpDescription(opts.explicitDescription, opts.fallbackDescription);
    if (!resolvedTitle && !resolvedDesc) return issues;

    const hasExplicitSeoTitle = Boolean(
      opts.seoTitle != null && String(opts.seoTitle).replace(/\s+/g, " ").trim()
    );
    const hasExplicitDesc = Boolean(
      opts.explicitDescription != null &&
      String(opts.explicitDescription).replace(/\s+/g, " ").trim()
    );

    const siblingProducts = Array.isArray(ctx.products)
      ? ctx.products
      : ctx.productsById && typeof ctx.productsById === "object"
        ? Object.keys(ctx.productsById).map((k) => {
            return ctx.productsById[k];
          })
        : [];
    const siblingJournalPosts = Array.isArray(ctx.journalPosts) ? ctx.journalPosts : [];

    let titleConflict = null;
    let descConflict = null;

    function checkSibling(sibKind, sib) {
      if (!sib || typeof sib !== "object" || sib.draft === true) return;
      const sibId = sib.id == null ? "" : String(sib.id).trim();
      if (sibKind === entryKind && entryId && sibId && sibId === entryId) return;

      const sibLabel =
        sibKind === "products"
          ? sib.name || sibId || "(untitled product)"
          : sib.title || sibId || "(untitled journal post)";
      const sibTypeName = sibKind === "products" ? "product" : "journal post";

      if (!titleConflict && resolvedTitle) {
        const sibTitle =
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
        const sibDesc =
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

    for (let i = 0; i < siblingProducts.length; i++) {
      checkSibling("products", siblingProducts[i]);
      if (titleConflict && descConflict) break;
    }
    if (!titleConflict || !descConflict) {
      for (let j = 0; j < siblingJournalPosts.length; j++) {
        checkSibling("journal", siblingJournalPosts[j]);
        if (titleConflict && descConflict) break;
      }
    }

    if (titleConflict) {
      const titleConflictRef = titleConflict.id
        ? titleConflict.typeName + ' "' + titleConflict.label + '" (' + titleConflict.id + ")"
        : titleConflict.typeName + ' "' + titleConflict.label + '"';
      const titleField = hasExplicitSeoTitle
        ? opts.seoField || "Google / tab title (optional)"
        : opts.primaryField || "Title";
      const titleFieldPath = hasExplicitSeoTitle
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
      const descConflictRef = descConflict.id
        ? descConflict.typeName + ' "' + descConflict.label + '" (' + descConflict.id + ")"
        : descConflict.typeName + ' "' + descConflict.label + '"';
      const descField = hasExplicitDesc
        ? opts.explicitField || "Search & share blurb"
        : opts.fallbackField || "Product description";
      const descFieldPath = hasExplicitDesc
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
    let issues = [];
    if (!post || typeof post !== "object") return issues;
    const hasExcerpt = Boolean(
      post.excerpt != null && String(post.excerpt).replace(/\s+/g, " ").trim()
    );
    const journalFallbackDesc = hasExcerpt ? post.excerpt : post.summary;
    const journalFallbackField = hasExcerpt ? "Short teaser" : "Summary";
    const journalFallbackFieldPath = hasExcerpt ? "excerpt" : "summary";
    const ctx = context || {};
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
      const draftFeatured = getDraftProduct(ctx, post.featuredProductId);
      if (draftFeatured) {
        const draftFeaturedLabel = draftFeatured.name || post.featuredProductId;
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
    const issues = [];
    if (!quiz) return issues;
    const questions = quiz.questions || quiz.steps || [];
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

    const ctx = context || {};
    const pMap = ctx.productsById || {};
    const dMap = ctx.draftProductsById || {};
    const cMap = ctx.categoriesById || {};
    const bMap = ctx.bundlesById || {};
    const vMap = ctx.concernsById || {};
    const refSeverity = ctx.liveDataUnavailable ? "warning" : "error";
    const hasProducts =
      Object.keys(pMap).length > 0 || Object.keys(bMap).length > 0 || Object.keys(dMap).length > 0;
    const hasBundles = Object.keys(bMap).length > 0;
    const hasCategories = Object.keys(cMap).length > 0;
    const hasConcerns = Object.keys(vMap).length > 0;

    for (let qIdx = 0; qIdx < questions.length; qIdx++) {
      const q = questions[qIdx];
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
      const options = q.options || [];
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
      for (let optIdx = 0; optIdx < options.length; optIdx++) {
        const opt = options[optIdx];
        const optPath = "questions." + qIdx + ".options." + optIdx;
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
          const rawWeight =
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
          for (let rp = 0; rp < opt.recommendedProductIds.length; rp++) {
            const pid = opt.recommendedProductIds[rp];
            if (!pMap[pid] && !bMap[pid]) {
              const draftQuizProd = getDraftProduct(ctx, pid);
              if (draftQuizProd) {
                const draftQuizLabel = draftQuizProd.name || pid;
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
          for (let rb = 0; rb < opt.recommendedBundleIds.length; rb++) {
            const bid = opt.recommendedBundleIds[rb];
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
          for (let rc = 0; rc < opt.categories.length; rc++) {
            const cat = opt.categories[rc];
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
          for (let rv = 0; rv < opt.concerns.length; rv++) {
            const con = opt.concerns[rv];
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
        const shopConcern = opt.shopConcern;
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
      .map((item) => {
        return typeof item === "string" ? item : (item && item.name) || "";
      })
      .join(" ");
  }

  function resolveFreeShippingThreshold(raw) {
    if (raw === null || raw === undefined || raw === "") return null;
    const num = Number(raw);
    if (!isFinite(num)) return null;
    return Math.max(num, 0);
  }

  function extractPromisedThresholds(text) {
    const amounts = [];
    if (typeof text !== "string" || !text) return amounts;
    FREE_SHIPPING_PROMISE_RE.lastIndex = 0;
    let m;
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
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text.charAt(i);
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
    const issues = [];
    if (!product || typeof product !== "object") return issues;

    const cat = String(product.category || "")
      .trim()
      .toLowerCase();
    const isExempt = INGREDIENTS_EXEMPT_CATEGORIES.includes(cat);
    const ingredients = product.ingredients;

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
      const allNonEmptyStrings = ingredients.every((item) => {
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
      const unbalancedItems = [];
      for (let i = 0; i < ingredients.length; i++) {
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
                .map((item) => {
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
    const issues = [];
    if (!product || typeof product !== "object") return issues;

    const tags = Array.isArray(product.tags) ? product.tags : [];
    const isVegan = tags.some((t) => {
      return typeof t === "string" && t.trim().toLowerCase() === "vegan";
    });
    if (!isVegan) return issues;

    const ingredientsText = extractIngredientsText(product);
    const opts = options || {};
    let allergenList = [];
    if (Array.isArray(product.allergens)) {
      allergenList = allergenList.concat(product.allergens);
    }
    if (Array.isArray(opts.compiledAllergens)) {
      allergenList = allergenList.concat(opts.compiledAllergens);
    }
    const allergensText = allergenList
      .map((a) => {
        return typeof a === "string" ? a : "";
      })
      .join(" ");

    const conflicts = [];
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
    const issues = [];
    if (!product || typeof product !== "object") return issues;

    const ingredientsText = extractIngredientsText(product);
    const usageGuide =
      product.usageGuide && typeof product.usageGuide === "object" ? product.usageGuide : {};
    const patchTest = typeof usageGuide.patchTest === "string" ? usageGuide.patchTest : "";
    const howToApply = typeof usageGuide.howToApply === "string" ? usageGuide.howToApply : "";
    const blurb = typeof product.blurb === "string" ? product.blurb : "";
    const ingredientsNote =
      typeof product.ingredientsNote === "string" ? product.ingredientsNote : "";

    // M2: methylisothiazolinone disclosure in safety copy
    if (METHYLISOTHIAZOLINONE_RE.test(ingredientsText)) {
      const safetyCopy = [patchTest, ingredientsNote].join(" ");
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
    const purityCopy = [patchTest, blurb, ingredientsNote].join(" ");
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
    const petCopy = [blurb, ingredientsNote, howToApply].join(" ");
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
    const issues = [];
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
    const issues = [];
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

    const seenQuestions = Object.create(null);

    for (let i = 0; i < faqList.length; i++) {
      const item = faqList[i];
      const isObj = Boolean(item && typeof item === "object");
      const rawQuestion = isObj && typeof item.question === "string" ? item.question : "";
      const trimmedQuestion = rawQuestion.trim();
      const rawAnswer = isObj && typeof item.answer === "string" ? item.answer : "";
      const trimmedAnswer = rawAnswer.trim();
      const cardLabel = trimmedQuestion ? 'FAQ -> "' + trimmedQuestion + '"' : "FAQ #" + (i + 1);
      const questionPath = "faq." + i + ".question";
      const answerPath = "faq." + i + ".answer";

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

        const normKey = trimmedQuestion.toLowerCase();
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
    const issues = [];
    if (!Array.isArray(faqList)) return issues;
    const activeThreshold = resolveFreeShippingThreshold(threshold);

    for (let i = 0; i < faqList.length; i++) {
      const item = faqList[i];
      if (!item || typeof item !== "object") continue;
      const question = typeof item.question === "string" ? item.question : "";
      const answer = typeof item.answer === "string" ? item.answer : "";
      const label = question ? 'FAQ -> "' + question + '"' : "FAQ #" + (i + 1);
      const answerPath = "faq." + i + ".answer";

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
        const promised = extractPromisedThresholds(answer);
        for (let p = 0; p < promised.length; p++) {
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
    let issues = [];
    if (!configData || typeof configData !== "object") return issues;
    const ctx = context || {};

    const rawThreshold =
      configData.shop && configData.shop.freeShippingThreshold !== undefined
        ? configData.shop.freeShippingThreshold
        : ctx.freeShippingThreshold;
    const activeThreshold = resolveFreeShippingThreshold(rawThreshold);

    issues = issues.concat(validateShippingFaq(configData.faq, activeThreshold));

    if (
      !ctx.liveDataUnavailable &&
      activeThreshold !== null &&
      typeof ctx.announcementText === "string" &&
      ctx.announcementText.trim()
    ) {
      const bannerPromised = extractPromisedThresholds(ctx.announcementText);
      for (let i = 0; i < bannerPromised.length; i++) {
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
    const issues = [];
    if (!announcement || typeof announcement !== "object") return issues;
    const text = typeof announcement.text === "string" ? announcement.text : "";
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

    const ctx = context || {};
    const activeThreshold = !ctx.liveDataUnavailable
      ? resolveFreeShippingThreshold(ctx.freeShippingThreshold)
      : null;
    if (activeThreshold !== null) {
      const promised = extractPromisedThresholds(text);
      for (let i = 0; i < promised.length; i++) {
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
    const issues = [];
    if (!product || typeof product !== "object" || product.draft !== true) return issues;
    const id = typeof product.id === "string" ? product.id.trim() : "";
    const productLabel = product.name || id || "this product";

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

    const ctx = context || {};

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
    const products = Array.isArray(ctx.products) ? ctx.products : [];
    for (let p = 0; p < products.length; p++) {
      const other = products[p];
      if (!other || !other.id || other.id === id || other.draft === true) continue;
      if (Array.isArray(other.pairsWith) && other.pairsWith.includes(id)) {
        const otherLabel = other.name || other.id;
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
    const bundles = Array.isArray(ctx.bundles) ? ctx.bundles : [];
    for (let b = 0; b < bundles.length; b++) {
      const bundle = bundles[b];
      if (!bundle || !Array.isArray(bundle.productIds)) continue;
      if (bundle.productIds.includes(id)) {
        const bundleLabel = bundle.name || bundle.id || "Gift Bundle #" + (b + 1);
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
    const quiz = ctx.quiz && typeof ctx.quiz === "object" ? ctx.quiz : null;
    const questions = quiz ? quiz.questions || quiz.steps || [] : [];
    if (Array.isArray(questions)) {
      for (let qIdx = 0; qIdx < questions.length; qIdx++) {
        const q = questions[qIdx];
        if (!q || !Array.isArray(q.options)) continue;
        const qLabel = q.title || q.id || "Question #" + (qIdx + 1);
        for (let oIdx = 0; oIdx < q.options.length; oIdx++) {
          const opt = q.options[oIdx];
          if (!opt || !Array.isArray(opt.recommendedProductIds)) continue;
          if (opt.recommendedProductIds.includes(id)) {
            const optLabel = opt.label || opt.value || "Option #" + (oIdx + 1);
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
    const reviews = Array.isArray(ctx.siteReviews) ? ctx.siteReviews : [];
    for (let r = 0; r < reviews.length; r++) {
      const rev = reviews[r];
      if (!rev || rev.productId !== id) continue;
      const reviewer = rev.name || rev.author || rev.id || "Customer review #" + (r + 1);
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
    const journalPosts = Array.isArray(ctx.journalPosts) ? ctx.journalPosts : [];
    for (let j = 0; j < journalPosts.length; j++) {
      const post = journalPosts[j];
      if (!post || post.draft === true || post.featuredProductId !== id) continue;
      const postLabel = post.title || post.id || "Journal post #" + (j + 1);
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
    const productOrder = Array.isArray(ctx.productOrder) ? ctx.productOrder : [];
    if (productOrder.includes(id)) {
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
    const socialPosts = Array.isArray(ctx.socialFeedPosts) ? ctx.socialFeedPosts : [];
    for (let s = 0; s < socialPosts.length; s++) {
      const sp = socialPosts[s];
      if (!sp || sp.productId !== id) continue;
      const spLabel = sp.id || sp.productName || "Social post #" + (s + 1);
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
    const freeGift =
      ctx.freeGift && typeof ctx.freeGift === "object" && !Array.isArray(ctx.freeGift)
        ? ctx.freeGift
        : null;
    if (freeGift && freeGift.enabled !== false) {
      const rawFgThreshold = freeGift.threshold;
      const fgThreshold =
        rawFgThreshold === null || rawFgThreshold === undefined || rawFgThreshold === ""
          ? NaN
          : Number(rawFgThreshold);
      if (Number.isFinite(fgThreshold) && fgThreshold > 0 && Array.isArray(freeGift.options)) {
        const fgOptions = [];
        for (let fgIdx = 0; fgIdx < freeGift.options.length; fgIdx++) {
          const fgOpt =
            typeof freeGift.options[fgIdx] === "string" ? freeGift.options[fgIdx].trim() : "";
          if (fgOpt && !fgOptions.includes(fgOpt)) {
            fgOptions.push(fgOpt);
          }
        }
        if (fgOptions.includes(id)) {
          const otherFgIds = fgOptions.filter((optId) => {
            return optId !== id;
          });
          const fgLookup = {};
          if (ctx.productsById && typeof ctx.productsById === "object") {
            const mapKeys = Object.keys(ctx.productsById);
            for (let mk = 0; mk < mapKeys.length; mk++) {
              fgLookup[mapKeys[mk]] = ctx.productsById[mapKeys[mk]];
            }
          }
          for (let fp = 0; fp < products.length; fp++) {
            if (products[fp] && products[fp].id) {
              fgLookup[products[fp].id] = products[fp];
            }
          }
          let remainingAvailable = 0;
          for (let oi = 0; oi < otherFgIds.length; oi++) {
            const otherProd = fgLookup[otherFgIds[oi]];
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
          const leavesZeroOptions =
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
    const issues = [];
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

    const ctx = context || {};
    const selfId = typeof product.id === "string" ? product.id.trim() : "";
    const selfIdNorm = selfId ? normalizeSquareSku(selfId) : "";
    const otherIdsNorm = {};
    const otherAliasOwner = {};

    function registerCatalogEntry(entry, fallbackId) {
      if (!entry || typeof entry !== "object" || entry.draft === true) return;
      const entryId =
        typeof entry.id === "string" && entry.id.trim()
          ? entry.id.trim()
          : typeof fallbackId === "string" && fallbackId.trim()
            ? fallbackId.trim()
            : "";
      if (!entryId) return;
      const entryIdNorm = normalizeSquareSku(entryId);
      if (selfIdNorm && entryIdNorm === selfIdNorm) return;
      if (!otherIdsNorm[entryIdNorm]) {
        otherIdsNorm[entryIdNorm] = entryId;
      }
      if (Array.isArray(entry.squareSkus)) {
        for (let j = 0; j < entry.squareSkus.length; j++) {
          const otherRaw = entry.squareSkus[j];
          if (typeof otherRaw !== "string" || !otherRaw.trim()) continue;
          const otherSku = normalizeSquareSku(otherRaw);
          if (!otherAliasOwner[otherSku]) {
            otherAliasOwner[otherSku] = entryId;
          }
        }
      }
    }

    if (!ctx.liveDataUnavailable) {
      if (Array.isArray(ctx.products)) {
        for (let pIdx = 0; pIdx < ctx.products.length; pIdx++) {
          registerCatalogEntry(ctx.products[pIdx]);
        }
      }
      if (ctx.productsById && typeof ctx.productsById === "object") {
        const productKeys = Object.keys(ctx.productsById);
        for (let pk = 0; pk < productKeys.length; pk++) {
          registerCatalogEntry(ctx.productsById[productKeys[pk]], productKeys[pk]);
        }
      }
      if (Array.isArray(ctx.bundles)) {
        for (let bIdx = 0; bIdx < ctx.bundles.length; bIdx++) {
          registerCatalogEntry(ctx.bundles[bIdx]);
        }
      }
      if (ctx.bundlesById && typeof ctx.bundlesById === "object") {
        const bundleKeys = Object.keys(ctx.bundlesById);
        for (let bk = 0; bk < bundleKeys.length; bk++) {
          registerCatalogEntry(ctx.bundlesById[bundleKeys[bk]], bundleKeys[bk]);
        }
      }
    }

    for (let i = 0; i < product.squareSkus.length; i++) {
      const raw = product.squareSkus[i];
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

      const sku = normalizeSquareSku(raw);
      const head = sku.split(/[/:|\s]/)[0];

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
    const ctx = context || {};
    const issues = []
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
      const updatedMap = Object.assign({}, ctx.productsById);
      updatedMap[product.id] = product;
      const affectedBundles = ctx.bundles.filter((b) => {
        return b && Array.isArray(b.productIds) && b.productIds.includes(product.id);
      });
      if (affectedBundles.length) {
        const bundleIssues = validateBundles(affectedBundles, {
          productsById: updatedMap,
          draftProductsById: ctx.draftProductsById,
          liveDataUnavailable: ctx.liveDataUnavailable
        });
        for (let i = 0; i < bundleIssues.length; i++) {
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
    const issues = [];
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

    const rawPrice = giftWrap.price;
    const parsedPrice = Number(rawPrice);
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

    const rawLabel = giftWrap.label;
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
    const label = count + " " + (count === 1 ? singular : plural);
    const formattedNames = formatTaxonomyNameList(names);
    return formattedNames ? label + " (" + formattedNames + ")" : label;
  }

  function joinNaturalList(parts) {
    if (!parts.length) return "";
    if (parts.length === 1) return parts[0];
    if (parts.length === 2) return parts[0] + " and " + parts[1];
    return parts.slice(0, -1).join(", ") + ", and " + parts[parts.length - 1];
  }

  function formatTaxonomyEntityLabel(id, lookupMap, fallbackPrefix) {
    const existing =
      lookupMap && Object.prototype.hasOwnProperty.call(lookupMap, id) ? lookupMap[id] : null;
    const displayName =
      typeof existing?.label === "string" && existing.label.trim()
        ? existing.label.trim()
        : typeof existing?.name === "string" && existing.name.trim()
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
    const issues = [];
    if (!configData || typeof configData !== "object") return issues;
    const ctx = context || {};
    if (ctx.liveDataUnavailable) return issues;

    const hasCategories = Array.isArray(configData.categories);
    const hasConcerns = Array.isArray(configData.concerns);
    if (!hasCategories && !hasConcerns) return issues;

    const products = Array.isArray(ctx.products) ? ctx.products : [];
    const bundles = Array.isArray(configData.bundles) ? configData.bundles : [];
    const quiz = ctx.quiz && typeof ctx.quiz === "object" ? ctx.quiz : null;
    const questions = quiz ? quiz.questions || quiz.steps || [] : [];

    if (hasCategories) {
      const activeCategoryMap = {};
      for (let c = 0; c < configData.categories.length; c++) {
        const catEntry = configData.categories[c];
        const catId = typeof catEntry?.id === "string" ? catEntry.id.trim() : "";
        if (catId) activeCategoryMap[catId] = true;
      }

      const missingCategoryOrder = [];
      const missingCategoryRefs = {};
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

      for (let p = 0; p < products.length; p++) {
        const prod = products[p];
        if (!prod || typeof prod !== "object" || prod.draft === true) continue;
        const prodCat = typeof prod.category === "string" ? prod.category.trim() : "";
        if (!prodCat || activeCategoryMap[prodCat]) continue;
        const prodBucket = getCategoryBucket(prodCat);
        const prodKey = prod.id ? String(prod.id) : "#" + p;
        if (!prodBucket.productKeys[prodKey]) {
          prodBucket.productKeys[prodKey] = true;
          prodBucket.products.push(prod.name || prod.id || "Product #" + (p + 1));
        }
      }

      if (Array.isArray(questions)) {
        for (let qIdx = 0; qIdx < questions.length; qIdx++) {
          const q = questions[qIdx];
          if (!q || !Array.isArray(q.options)) continue;
          for (let oIdx = 0; oIdx < q.options.length; oIdx++) {
            const opt = q.options[oIdx];
            if (!opt || !Array.isArray(opt.categories)) continue;
            const optLabel = opt.label || opt.value || "Option #" + (oIdx + 1);
            const optKey = qIdx + ":" + oIdx;
            for (let oc = 0; oc < opt.categories.length; oc++) {
              const optCat =
                typeof opt.categories[oc] === "string" ? opt.categories[oc].trim() : "";
              if (!optCat || activeCategoryMap[optCat]) continue;
              const qBucket = getCategoryBucket(optCat);
              if (!qBucket.quizKeys[optKey]) {
                qBucket.quizKeys[optKey] = true;
                qBucket.quizAnswers.push(optLabel);
              }
            }
          }
        }
      }

      for (let mc = 0; mc < missingCategoryOrder.length; mc++) {
        const missingCatId = missingCategoryOrder[mc];
        const catRefs = missingCategoryRefs[missingCatId];
        const catParts = [];
        const catFixTargets = [];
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
      const activeConcernMap = {};
      for (let v = 0; v < configData.concerns.length; v++) {
        const concernEntry = configData.concerns[v];
        const concernId = typeof concernEntry?.id === "string" ? concernEntry.id.trim() : "";
        if (concernId) activeConcernMap[concernId] = true;
      }

      const missingConcernOrder = [];
      const missingConcernRefs = {};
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

      for (let cp = 0; cp < products.length; cp++) {
        const cProd = products[cp];
        if (!cProd || typeof cProd !== "object" || cProd.draft === true) continue;
        if (!Array.isArray(cProd.concerns)) continue;
        const cProdKey = cProd.id ? String(cProd.id) : "#" + cp;
        const cProdLabel = cProd.name || cProd.id || "Product #" + (cp + 1);
        for (let pc = 0; pc < cProd.concerns.length; pc++) {
          const prodConcern =
            typeof cProd.concerns[pc] === "string" ? cProd.concerns[pc].trim() : "";
          if (!prodConcern || activeConcernMap[prodConcern]) continue;
          const cpBucket = getConcernBucket(prodConcern);
          if (!cpBucket.productKeys[cProdKey]) {
            cpBucket.productKeys[cProdKey] = true;
            cpBucket.products.push(cProdLabel);
          }
        }
      }

      for (let b = 0; b < bundles.length; b++) {
        const bundle = bundles[b];
        if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.concerns)) continue;
        const bKey = bundle.id ? String(bundle.id) : "#" + b;
        const bLabel = bundle.name || bundle.id || "Gift Bundle #" + (b + 1);
        for (let bc = 0; bc < bundle.concerns.length; bc++) {
          const bundleConcern =
            typeof bundle.concerns[bc] === "string" ? bundle.concerns[bc].trim() : "";
          if (!bundleConcern || activeConcernMap[bundleConcern]) continue;
          const bBucket = getConcernBucket(bundleConcern);
          if (!bBucket.bundleKeys[bKey]) {
            bBucket.bundleKeys[bKey] = true;
            bBucket.bundles.push(bLabel);
          }
        }
      }

      if (Array.isArray(questions)) {
        for (let cqIdx = 0; cqIdx < questions.length; cqIdx++) {
          const cq = questions[cqIdx];
          if (!cq || !Array.isArray(cq.options)) continue;
          for (let coIdx = 0; coIdx < cq.options.length; coIdx++) {
            const cOpt = cq.options[coIdx];
            if (!cOpt || typeof cOpt !== "object") continue;
            const cOptLabel = cOpt.label || cOpt.value || "Option #" + (coIdx + 1);
            const cOptKey = cqIdx + ":" + coIdx;

            if (Array.isArray(cOpt.concerns)) {
              for (let ov = 0; ov < cOpt.concerns.length; ov++) {
                const optConcern =
                  typeof cOpt.concerns[ov] === "string" ? cOpt.concerns[ov].trim() : "";
                if (!optConcern || activeConcernMap[optConcern]) continue;
                const ovBucket = getConcernBucket(optConcern);
                if (!ovBucket.quizKeys[cOptKey]) {
                  ovBucket.quizKeys[cOptKey] = true;
                  ovBucket.quizAnswers.push(cOptLabel);
                }
              }
            }

            const shopConcern = typeof cOpt.shopConcern === "string" ? cOpt.shopConcern.trim() : "";
            if (shopConcern && !activeConcernMap[shopConcern]) {
              const scBucket = getConcernBucket(shopConcern);
              if (!scBucket.quizKeys[cOptKey]) {
                scBucket.quizKeys[cOptKey] = true;
                scBucket.quizAnswers.push(cOptLabel);
              }
            }
          }
        }
      }

      for (let mv = 0; mv < missingConcernOrder.length; mv++) {
        const missingConcernId = missingConcernOrder[mv];
        const concernRefs = missingConcernRefs[missingConcernId];
        const concernParts = [];
        const concernFixTargets = [];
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
    const issues = [];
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

    const ctx = context || {};
    const rawThreshold = freeGift.threshold;
    const isBlankThreshold =
      rawThreshold === null ||
      rawThreshold === undefined ||
      (typeof rawThreshold === "string" && !rawThreshold.trim());
    let thresholdValid = false;
    let parsedThreshold = NaN;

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

    const rawName = freeGift.name;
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
        const seenOptionIds = {};
        const uniqueOptionIds = [];
        let hasMalformedOption = false;

        for (let i = 0; i < freeGift.options.length; i++) {
          const rawOpt = freeGift.options[i];
          const optId = typeof rawOpt === "string" ? rawOpt.trim() : "";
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
        const hasCatalogData =
          !ctx.liveDataUnavailable &&
          ((ctx.productsById && typeof ctx.productsById === "object") ||
            Array.isArray(ctx.products));

        if (hasCatalogData) {
          const productsMap = {};
          if (ctx.productsById && typeof ctx.productsById === "object") {
            const pKeys = Object.keys(ctx.productsById);
            for (let pk = 0; pk < pKeys.length; pk++) {
              productsMap[pKeys[pk]] = ctx.productsById[pKeys[pk]];
            }
          }
          if (Array.isArray(ctx.products)) {
            for (let pi = 0; pi < ctx.products.length; pi++) {
              const prodEntry = ctx.products[pi];
              if (prodEntry && prodEntry.id && !productsMap[prodEntry.id]) {
                productsMap[prodEntry.id] = prodEntry;
              }
            }
          }

          let availableCount = 0;
          for (let u = 0; u < uniqueOptionIds.length; u++) {
            const id = uniqueOptionIds[u];
            const prod = productsMap[id];
            const draftProd = getDraftProduct(ctx, id);

            if ((prod && prod.draft === true) || (!prod && draftProd)) {
              const draftEntry = prod && prod.draft === true ? prod : draftProd;
              const draftLabel =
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
              const prodLabel = prod.name ? prod.name + " (" + id + ")" : id;
              const isComingSoon = Boolean(prod.comingSoon);
              const isOutOfStock =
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
    const ctx = context || {};
    const data = configData || {};
    const categoryIds = Array.isArray(data.categories)
      ? data.categories
          .map((c) => {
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
    let issues = [];
    const search = contentData.search;
    if (search && typeof search === "object") {
      issues = issues.concat(validateSearchExtraSynonyms(search.extraSynonyms));
    }
    const site = contentData.site;
    if (site && typeof site === "object") {
      issues = issues
        .concat(validateSeasonalNotice(site.seasonalNotice))
        .concat(validateSiteSocial(site.social));
      if (site.announcement) {
        issues = issues.concat(validateAnnouncementCopy(site.announcement, context));
      }
    }
    const journal = contentData.journal;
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
    const issues = [];
    if (!reviewsData || typeof reviewsData !== "object") return issues;
    const ctx = context || {};
    const list = Array.isArray(reviewsData)
      ? reviewsData
      : Array.isArray(reviewsData.reviews)
        ? reviewsData.reviews
        : [];

    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (!r || typeof r !== "object") continue;
      const label = r.name || r.id || "#" + (i + 1);
      const pathPrefix = "reviews." + i;

      if (!isBlankValue(r.productId) && ctx.productsById) {
        const pid = String(r.productId).trim();
        if (!ctx.productsById[pid]) {
          const draftProd = getDraftProduct(ctx, pid);
          if (draftProd) {
            const draftLabel = draftProd.name || pid;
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
    const issues = [];
    if (!socialFeed || typeof socialFeed !== "object") return issues;
    const posts = Array.isArray(socialFeed.posts)
      ? socialFeed.posts
      : Array.isArray(socialFeed)
        ? socialFeed
        : [];
    const ctx = context || {};

    for (let i = 0; i < posts.length; i++) {
      const post = posts[i];
      if (!post || typeof post !== "object") continue;
      const postLabel = post.id || post.productName || "Social post #" + (i + 1);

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

      const pid = typeof post.productId === "string" ? post.productId.trim() : "";
      if (pid && ctx.productsById && !ctx.productsById[pid]) {
        const draftProduct = getDraftProduct(ctx, pid);
        if (draftProduct) {
          const draftLabel = draftProduct.name || pid;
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
    const label = fieldLabel || "Photo";
    const fPath = fieldPath || "image";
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

    const trimmed = value.trim();
    if (!trimmed) return [];

    const rel = trimmed.charAt(0) === "/" ? trimmed.slice(1) : trimmed;
    const hasValidPrefix = !trimmed.startsWith("//") && rel.startsWith("assets/img/");
    const filename = hasValidPrefix ? rel.slice("assets/img/".length) : "";
    const hasUnsafeChars =
      !filename ||
      filename === "." ||
      filename === ".." ||
      filename.includes("/") ||
      filename.includes("\\") ||
      filename.includes("?") ||
      filename.includes("#") ||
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

    const dotIdx = filename.lastIndexOf(".");
    const ext = dotIdx > 0 ? filename.slice(dotIdx) : "";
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
    if (ALLOWED_IMAGE_EXTENSIONS.includes(ext)) {
      return [];
    }
    if (ALLOWED_IMAGE_EXTENSIONS.includes(ext.toLowerCase())) {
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
    const issues = [];
    if (!data || typeof data !== "object") return issues;

    function pushImage(val, label, fieldPath) {
      const found = validateImagePath(val, label, fieldPath);
      for (let k = 0; k < found.length; k++) {
        issues.push(found[k]);
      }
    }

    if (target === "products" || target === "product") {
      pushImage(data.image, "Main photo", "image");
      if (Array.isArray(data.images)) {
        for (let pIdx = 0; pIdx < data.images.length; pIdx++) {
          const gItem = data.images[pIdx];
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
        for (let uIdx = 0; uIdx < data.upcoming.length; uIdx++) {
          const ev = data.upcoming[uIdx];
          if (!ev || typeof ev !== "object") continue;
          const evLabel = ev.title || ev.name || "Event #" + (uIdx + 1);
          pushImage(
            ev.image,
            'Event "' + evLabel + '" -> Event image',
            "upcoming." + uIdx + ".image"
          );
        }
      }
      if (Array.isArray(data.workshops)) {
        for (let wIdx = 0; wIdx < data.workshops.length; wIdx++) {
          const ws = data.workshops[wIdx];
          if (!ws || typeof ws !== "object") continue;
          const wsLabel = ws.title || ws.name || "Workshop #" + (wIdx + 1);
          pushImage(
            ws.image,
            'Workshop "' + wsLabel + '" -> Ticket image',
            "workshops." + wIdx + ".image"
          );
        }
      }
    } else if (target === "reviews") {
      const revList = Array.isArray(data) ? data : Array.isArray(data.reviews) ? data.reviews : [];
      for (let rIdx = 0; rIdx < revList.length; rIdx++) {
        const rev = revList[rIdx];
        if (!rev || typeof rev !== "object" || !Array.isArray(rev.photos)) continue;
        const revLabel = rev.name || rev.id || "#" + (rIdx + 1);
        for (let rpIdx = 0; rpIdx < rev.photos.length; rpIdx++) {
          const rp = rev.photos[rpIdx];
          const rpVal = rp && typeof rp === "object" ? rp.photo : rp;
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
      const postList = Array.isArray(data) ? data : Array.isArray(data.posts) ? data.posts : [];
      for (let sIdx = 0; sIdx < postList.length; sIdx++) {
        const sp = postList[sIdx];
        if (!sp || typeof sp !== "object") continue;
        const spLabel = sp.id || sp.productName || "Social post #" + (sIdx + 1);
        pushImage(sp.image, 'Social post "' + spLabel + '" -> Photo', "posts." + sIdx + ".image");
      }
    }

    return issues;
  }

  const PRESCRIPTION_CHECK_TARGETS = {
    content: true,
    storeConfig: true,
    events: true,
    reviews: true,
    journal: true,
    quiz: true,
    socialFeed: true,
    products: true,
    product: true
  };

  const PRESCRIPTION_LABEL_OVERRIDES = {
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
    const spaced = String(key)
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
    const issues = [];
    if (!target || !PRESCRIPTION_CHECK_TARGETS[target]) return issues;
    if (!data || typeof data !== "object") return issues;

    function shouldSkipPath(fieldPath) {
      if (target === "quiz" && (fieldPath === "subtitle" || fieldPath === "modalSubtitle")) {
        return true;
      }
      if (
        target === "content" &&
        (fieldPath === "search.extraSynonyms" || fieldPath.startsWith("search.extraSynonyms."))
      ) {
        return true;
      }
      return false;
    }

    function walk(node, pathParts, labelParts) {
      if (node === null || node === undefined) return;
      const fieldPath = pathParts.join(".");
      if (fieldPath && shouldSkipPath(fieldPath)) return;

      if (typeof node === "string") {
        if (QUIZ_PRESCRIPTION_RE.test(node)) {
          const fieldLabel = formatPrescriptionFieldLabel(labelParts);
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
        for (let i = 0; i < node.length; i++) {
          const item = node[i];
          const itemPath = pathParts.concat([String(i)]);
          const itemLabelParts = labelParts.slice();
          const itemIndexTag = "#" + (i + 1);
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
        const keys = Object.keys(node);
        for (let k = 0; k < keys.length; k++) {
          const key = keys[k];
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
   * @param {string} target - "products" | "storeConfig" | "events" | "content" | "journal" | "quiz" | "reviews" | "socialFeed"
   * @param {Object} data - Plain JS entry data object
   * @param {Object} [context] - Optional cross-file context ({ products, productsById, draftProductsById, bundles, bundlesById, categoriesById, concernsById, siteReviews, reviewedProductIds, etsyListingIds, freeShippingThreshold, announcementText, liveDataUnavailable })
   */
  function validateEntry(target, data, context) {
    let issues = [];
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
    } else if (target === "socialFeed") {
      issues = validateSocialFeed(data, context);
    }

    issues = issues.concat(validateEntryImages(target, data));
    issues = issues.concat(validatePrescriptionCopy(target, data));

    const errors = issues.filter((item) => {
      return item.severity === "error";
    });
    const warnings = issues.filter((item) => {
      return item.severity !== "error";
    });
    return {
      valid: errors.length === 0,
      errors,
      warnings,
      issues
    };
  }

  const api = {
    ISO_DAY_RE,
    OZ_LABEL_RE,
    FORBIDDEN_VARIANT_CHARS_RE,
    GIFT_CARD_OPTION_LABEL_RE,
    SEARCH_SYNONYM_BANNED,
    BUNDLE_DISCOUNT_MIN_PCT,
    BUNDLE_DISCOUNT_MAX_PCT,
    SERP_TITLE_MAX,
    SERP_DESC_MAX,
    INGREDIENTS_EXEMPT_CATEGORIES,
    ALLOWED_IMAGE_EXTENSIONS,
    malformedOzFragments,
    formatDisplayValue,
    optionStockKey,
    normalizeSynonymKey,
    normalizeSquareSku,
    bundlePricing,
    validateProductPrice,
    validateProductVariants,
    validateProductSquareSkus,
    validateProductSale,
    validateProductRating,
    validatePairsWithProduct,
    validateProductEstimatedBatchDate,
    validateSeasonalNotice,
    validateSiteSocial,
    validateProductIngredients,
    validateProductVeganConflict,
    validateProductComplianceCopy,
    validateCategorySales,
    validateVolumePricing,
    isCustomBoxEligibleProduct,
    countEligibleCustomBoxProducts,
    validateCustomBox,
    validateFreeGift,
    validateGiftWrap,
    validateSearchExtraSynonyms,
    validateEventDateRanges,
    validateWorkshopTicketing,
    validateBundles,
    validateJournalPost,
    validateSocialFeed,
    validateQuizCopy,
    validateQuizReferences,
    validateProductDraftReferences,
    validateStoreFaq,
    validateShippingFaq,
    validateShippingCopy,
    validateAnnouncementCopy,
    truncateForMeta,
    resolveSerpTitle,
    resolveSerpDescription,
    validateSerpTitle,
    validateSerpDescription,
    validateSerpUniqueness,
    validateProduct,
    validateStoreConfigTaxonomyReferences,
    validateStoreConfig,
    validateContent,
    validateReviews,
    validateImagePath,
    validateEntryImages,
    validatePrescriptionCopy,
    validateEntry
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.CmsValidationRules = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
