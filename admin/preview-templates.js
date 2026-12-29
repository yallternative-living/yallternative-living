/**
 * @fileoverview Sveltia CMS Live Preview Templates for Y'allternative Living.
 *
 * Implements real-time storefront-styled previews for all 8 CMS sections in the
 * Sveltia CMS split-pane editor using Sveltia's built-in React-compatible
 * preview engine (window.createClass, window.h, window.CMS.registerPreviewTemplate):
 *   1. products    — Product Card + Collapsible PDP Detail Preview
 *   2. journal     — Journal Post (shared assets/js/markdown.js tokens) + Featured Product Card
 *   3. storeConfig — Shop & Catalog Settings (catalog-config.json)
 *   4. events      — Markets, Pop-Ups & Workshops (events.json)
 *   5. reviews     — Customer Reviews (site-reviews.json)
 *   6. content     — Site Settings, Banners & Homepage Copy (content.json)
 *   7. quiz        — Apothecary Product Quiz (quiz.json)
 *   8. socialFeed  — Social Feed Backup Photo Strip (social-feed.json)
 *
 * Every preview includes a 1-click Dark / Light theme toggle and is hardened
 * against adversarial inputs:
 * - Prototype pollution defense (Object.prototype.hasOwnProperty / null-proto maps)
 * - Safe protocol validation (blocks protocol-relative //, javascript:, vbscript:,
 *   data:text/html, data:image/svg+xml, and control-char obfuscation)
 * - Clamped, non-negative price math (handles NaN, Infinity, and negative deltas)
 * - Strict type checking on strings, arrays, ratings, variants, and ingredients
 * - Explicit DOM flood caps across every collection and nested list
 * - Zero dangerouslySetInnerHTML: all Journal Markdown renders via safe vDOM nodes
 *   built from assets/js/markdown.js's shared parseMarkdown() token output
 * - Zero live interactive checkout forms, external embeds, or clickable links
 *
 * @see https://sveltiacms.app/en/docs/api/preview-templates
 * @see https://sveltiacms.app/en/docs/api/preview-styles
 */
(function () {
  "use strict";

  var root = typeof window !== "undefined" ? window : typeof global !== "undefined" ? global : this;

  if (!root.CMS || typeof root.CMS.registerPreviewTemplate !== "function") {
    if (typeof module === "undefined") return;
  }
  if (typeof root.createClass !== "function" || typeof root.h !== "function") {
    if (typeof module === "undefined") return;
  }

  var h = root.h;
  var createClass = root.createClass;

  // Register storefront and preview stylesheets with Sveltia CMS preview frame
  if (root.CMS && typeof root.CMS.registerPreviewStyle === "function") {
    root.CMS.registerPreviewStyle("/assets/css/styles.css");
    root.CMS.registerPreviewStyle("/admin/preview.css");
  }

  // Resolve shared Markdown parser (browser global from assets/js/markdown.js or Node require)
  var sharedMarkdown =
    (root && root.YL_MARKDOWN) ||
    (typeof require === "function"
      ? (function () {
          try {
            return require("../assets/js/markdown.js");
          } catch {
            return null;
          }
        })()
      : null);

  // Resolve shared storefront utilities (browser global from assets/js/storefront-utils.js or Node require)
  var sharedUtils =
    (root && root.YL_UTILS) ||
    (typeof require === "function"
      ? (function () {
          try {
            return require("../assets/js/storefront-utils.js");
          } catch {
            return null;
          }
        })()
      : null);

  // Resolve shared dispatch cutoff utilities (browser global from assets/js/dispatch.js or Node require)
  var sharedDispatch =
    (root && root.YL_DISPATCH) ||
    (typeof require === "function"
      ? (function () {
          try {
            return require("../assets/js/dispatch.js");
          } catch {
            return null;
          }
        })()
      : null);

  // Resolve shared workshop ticketing utilities (browser global from assets/js/workshop-utils.js or Node require)
  var sharedWorkshopUtils =
    (root && root.YL_WORKSHOP_UTILS) ||
    (typeof require === "function"
      ? (function () {
          try {
            return require("../assets/js/workshop-utils.js");
          } catch {
            return null;
          }
        })()
      : null);

  // Resolve shared CMS validation rules dynamically (cms-validation-rules.js loads after preview-templates.js in admin/index.html)
  function getValidationRules() {
    if (root && root.CmsValidationRules) return root.CmsValidationRules;
    if (typeof require === "function") {
      try {
        return require("./cms-validation-rules.js");
      } catch {
        return null;
      }
    }
    return null;
  }

  // Resolve shared product card state helpers (browser global from assets/js/product-card-utils.js or Node require)
  var sharedCardUtils =
    (root && root.YL_CARD_UTILS) ||
    (typeof require === "function"
      ? (function () {
          try {
            return require("../assets/js/product-card-utils.js");
          } catch {
            return null;
          }
        })()
      : sharedUtils);

  var CATEGORY_MAP = {
    apparel: "Apparel",
    salves: "Salves & Balms",
    body: "Body & Skin",
    soaks: "Soaks",
    potions: "Potions & Spellwork",
    ritual: "Ritual & Home",
    "gift-sets": "Gift Sets",
    "gift-cards": "Gift Cards"
  };

  var TAG_MAP = {
    vegan: "Vegan",
    "sensitive-safe": "Sensitive Skin Safe",
    unscented: "Unscented",
    "essential-oil-free": "Essential Oil Free",
    "cruelty-free": "Cruelty-Free",
    organic: "Organic Ingredients",
    "locally-sourced": "Locally Sourced",
    "instant-delivery": "Instant Delivery"
  };

  var ALLERGEN_MAP = (sharedCardUtils && sharedCardUtils.ALLERGEN_MAP) || {};

  var FREE_GIFT_ALLERGEN_LABELS = {
    "tree-nuts": "Contains Tree Nuts (Almond Oil)",
    beeswax: "Contains Beeswax",
    "essential-oils": "Contains Essential Oils",
    lanolin: "Contains Lanolin",
    "baking-soda": "Contains Baking Soda",
    sls: "Contains SLS"
  };

  function resolveFreeGiftAllergenLabel(code) {
    if (typeof code !== "string") return "";
    var key = code.trim();
    if (!key) return "";
    if (Object.prototype.hasOwnProperty.call(FREE_GIFT_ALLERGEN_LABELS, key)) {
      return FREE_GIFT_ALLERGEN_LABELS[key];
    }
    if (Object.prototype.hasOwnProperty.call(ALLERGEN_MAP, key)) {
      return "Contains " + ALLERGEN_MAP[key];
    }
    return key;
  }

  var PLACEHOLDER_IMAGE = "/assets/img/placeholder-coming-soon-1200.png";
  var MAX_GALLERY_DOTS = 8;
  var MAX_INGREDIENTS = 100;
  var MAX_TAG_PILLS = 20;
  var MAX_VARIANTS = 30;
  var MAX_SIZE_ROWS = 20;
  var MAX_ALLERGENS = 20;
  var MAX_PAIRS_WITH = 12;
  var MAX_MARKDOWN_BLOCKS = 120;
  var MAX_LIST_ITEMS = 40;
  var MAX_FAQ_ITEMS = 30;
  var MAX_QUIZ_QUESTIONS = 10;
  var MAX_QUIZ_OPTIONS = 12;
  var MAX_SOCIAL_POSTS = 24;
  var LOW_STOCK_THRESHOLD = 5;

  // =========================================================================
  // Shared Catalog & Product Data Store (fetched from assets/data/*.json)
  // =========================================================================

  var catalogState = {
    categories: Object.create(null),
    concernsById: Object.create(null),
    salesByCategory: Object.create(null),
    bundlesById: Object.create(null),
    productsById: Object.create(null),
    volumePricing: [],
    content: null,
    loaded: false,
    loading: false,
    revision: 0
  };
  var catalogListeners = [];
  var catalogLoadGen = 0;

  function initDefaultCategories() {
    var map = Object.create(null);
    Object.keys(CATEGORY_MAP).forEach(function (k) {
      map[k] = CATEGORY_MAP[k];
    });
    return map;
  }

  function resetCatalogData() {
    catalogLoadGen += 1;
    catalogState.categories = initDefaultCategories();
    catalogState.concernsById = Object.create(null);
    catalogState.salesByCategory = Object.create(null);
    catalogState.bundlesById = Object.create(null);
    catalogState.productsById = Object.create(null);
    catalogState.volumePricing = [];
    catalogState.content = null;
    catalogState.loaded = false;
    catalogState.loading = false;
    catalogState.revision += 1;
  }

  function notifyCatalogListeners() {
    catalogState.revision += 1;
    for (var i = 0; i < catalogListeners.length; i++) {
      var inst = catalogListeners[i];
      if (inst && typeof inst.setState === "function") {
        try {
          inst.setState({ catalogRevision: catalogState.revision });
        } catch {
          /* ignore unmounted component */
        }
      }
    }
  }

  function applyCatalogConfig(cfg) {
    if (!cfg || typeof cfg !== "object") return;
    if (Array.isArray(cfg.categories)) {
      var nextCats = initDefaultCategories();
      cfg.categories.slice(0, 60).forEach(function (c) {
        if (
          c &&
          typeof c === "object" &&
          typeof c.id === "string" &&
          c.id.trim() &&
          typeof c.label === "string" &&
          c.label.trim()
        ) {
          nextCats[c.id.trim()] = c.label.trim();
        }
      });
      catalogState.categories = nextCats;
    }
    if (Array.isArray(cfg.concerns)) {
      var nextConcerns = Object.create(null);
      cfg.concerns.slice(0, 60).forEach(function (c) {
        if (c && typeof c === "object" && typeof c.id === "string" && c.id.trim()) {
          nextConcerns[c.id.trim()] = c;
        }
      });
      catalogState.concernsById = nextConcerns;
    }
    if (Array.isArray(cfg.sales)) {
      var nextSales = Object.create(null);
      cfg.sales.slice(0, 60).forEach(function (s) {
        if (s && typeof s === "object" && typeof s.category === "string" && s.category.trim()) {
          var pct = Number(s.percentOff);
          if (isFinite(pct) && pct > 0 && pct < 100) {
            nextSales[s.category.trim()] = {
              category: s.category.trim(),
              percentOff: pct,
              label: typeof s.label === "string" && s.label.trim() ? s.label.trim() : "Sale"
            };
          }
        }
      });
      catalogState.salesByCategory = nextSales;
    }
    if (Array.isArray(cfg.bundles)) {
      var nextBundles = Object.create(null);
      cfg.bundles.slice(0, 60).forEach(function (b) {
        if (b && typeof b === "object" && typeof b.id === "string" && b.id.trim()) {
          nextBundles[b.id.trim()] = b;
        }
      });
      catalogState.bundlesById = nextBundles;
    }
    if (Array.isArray(cfg.volumePricing)) {
      var nextVolume = [];
      cfg.volumePricing.slice(0, 60).forEach(function (r) {
        if (!r || typeof r !== "object") return;
        if (typeof r.category !== "string" || !r.category.trim()) return;
        var unitPrice = Number(r.unitPrice);
        if (!isFinite(unitPrice) || unitPrice < 0) return;
        var minQty = parseInt(r.minQuantity, 10);
        if (!isFinite(minQty) || minQty < 1) minQty = 2;
        nextVolume.push({
          id: typeof r.id === "string" && r.id.trim() ? r.id.trim() : "",
          name: typeof r.name === "string" && r.name.trim() ? r.name.trim() : "",
          category: r.category.trim(),
          qualifyingVariant:
            typeof r.qualifyingVariant === "string" && r.qualifyingVariant.trim()
              ? r.qualifyingVariant.trim()
              : "",
          minQuantity: minQty,
          unitPrice: unitPrice,
          label: typeof r.label === "string" && r.label.trim() ? r.label.trim() : "",
          enabled: r.enabled !== false
        });
      });
      catalogState.volumePricing = nextVolume;
    }
  }

  function applyContentData(contentData) {
    if (!contentData || typeof contentData !== "object") return;
    var rawSite =
      contentData.site && typeof contentData.site === "object" ? contentData.site : contentData;
    var cleanSite = Object.create(null);
    [
      "enableLoyaltyPoints",
      "loyaltyPointsName",
      "loyaltyPointsSingular",
      "loyaltyPointsPerDollar",
      "loyaltyBadgeEmoji"
    ].forEach(function (k) {
      if (Object.prototype.hasOwnProperty.call(rawSite, k)) {
        cleanSite[k] = rawSite[k];
      }
    });
    if (
      Object.prototype.hasOwnProperty.call(rawSite, "ritualDefaults") &&
      rawSite.ritualDefaults &&
      typeof rawSite.ritualDefaults === "object" &&
      !Array.isArray(rawSite.ritualDefaults)
    ) {
      var cleanRitualDefaults = Object.create(null);
      if (Object.prototype.hasOwnProperty.call(rawSite.ritualDefaults, "title")) {
        var defaultRitualTitle = safeString(rawSite.ritualDefaults.title);
        if (defaultRitualTitle) {
          cleanRitualDefaults.title = defaultRitualTitle;
        }
      }
      cleanSite.ritualDefaults = cleanRitualDefaults;
    }
    catalogState.content = { site: cleanSite };
  }

  function applyProductsData(prodData) {
    var list = Array.isArray(prodData)
      ? prodData
      : prodData && Array.isArray(prodData.products)
        ? prodData.products
        : null;
    if (!list) return;
    var nextMap = Object.create(null);
    list.slice(0, 200).forEach(function (p) {
      if (p && typeof p === "object" && typeof p.id === "string" && p.id.trim()) {
        nextMap[p.id.trim()] = p;
      }
    });
    catalogState.productsById = nextMap;
  }

  function setCatalogData(opts) {
    if (!opts || typeof opts !== "object") return;
    catalogLoadGen += 1;
    if (
      Array.isArray(opts.categories) ||
      Array.isArray(opts.concerns) ||
      Array.isArray(opts.sales) ||
      Array.isArray(opts.bundles) ||
      Array.isArray(opts.volumePricing)
    ) {
      applyCatalogConfig(opts);
    }
    if (opts.products) {
      applyProductsData(opts.products);
    }
    if (opts.content || opts.site) {
      applyContentData(opts.content || opts);
    }
    catalogState.loaded = true;
    catalogState.loading = false;
    notifyCatalogListeners();
  }

  function loadCatalogDataOnce() {
    if (catalogState.loaded || catalogState.loading) return;
    catalogState.loading = true;
    var gen = catalogLoadGen;

    var fetches = [
      fetch("/assets/data/catalog-config.json", { credentials: "same-origin" })
        .then(function (res) {
          return res && res.ok ? res.json() : null;
        })
        .then(function (json) {
          if (gen === catalogLoadGen && json) applyCatalogConfig(json);
        })
        .catch(function () {
          /* graceful offline/test fallback */
        }),
      fetch("/assets/data/products.json", { credentials: "same-origin" })
        .then(function (res) {
          return res && res.ok ? res.json() : null;
        })
        .then(function (json) {
          if (gen === catalogLoadGen && json) applyProductsData(json);
        })
        .catch(function () {
          /* graceful offline/test fallback */
        }),
      fetch("/assets/data/content.json", { credentials: "same-origin" })
        .then(function (res) {
          return res && res.ok ? res.json() : null;
        })
        .then(function (json) {
          if (gen === catalogLoadGen && json) applyContentData(json);
        })
        .catch(function () {
          /* graceful offline/test fallback */
        })
    ];

    Promise.all(fetches).then(function () {
      if (gen !== catalogLoadGen) return;
      catalogState.loaded = true;
      catalogState.loading = false;
      notifyCatalogListeners();
    });
  }

  function subscribeCatalog(inst) {
    if (catalogListeners.indexOf(inst) === -1) {
      catalogListeners.push(inst);
    }
    loadCatalogDataOnce();
  }

  function unsubscribeCatalog(inst) {
    var idx = catalogListeners.indexOf(inst);
    if (idx !== -1) catalogListeners.splice(idx, 1);
  }

  resetCatalogData();
  if (typeof window !== "undefined") {
    loadCatalogDataOnce();
  }

  // =========================================================================
  // Shared Sanitizers & Helpers
  // =========================================================================

  function safeString(val, fallback) {
    if (typeof val === "string" && val.trim()) return val.trim();
    return fallback !== undefined ? fallback : "";
  }

  function safeLookup(map, key, fallback) {
    if (typeof key !== "string" || !key) return fallback;
    if (map && Object.prototype.hasOwnProperty.call(map, key)) {
      return map[key];
    }
    return fallback;
  }

  function resolveCategoryLabel(categoryId) {
    if (typeof categoryId !== "string" || !categoryId.trim()) return "Apothecary";
    var id = categoryId.trim();
    var liveLabel = safeLookup(catalogState.categories, id, null);
    if (typeof liveLabel === "string" && liveLabel) return liveLabel;
    var defaultLabel = safeLookup(CATEGORY_MAP, id, null);
    if (typeof defaultLabel === "string" && defaultLabel) return defaultLabel;
    return id;
  }

  function resolveProductById(productId) {
    if (typeof productId !== "string" || !productId.trim()) return null;
    return safeLookup(catalogState.productsById, productId.trim(), null);
  }

  function resolveBundleById(bundleId) {
    if (typeof bundleId !== "string" || !bundleId.trim()) return null;
    return safeLookup(catalogState.bundlesById, bundleId.trim(), null);
  }

  function resolveConcernById(concernId) {
    if (typeof concernId !== "string" || !concernId.trim()) return null;
    return safeLookup(catalogState.concernsById, concernId.trim(), null);
  }

  function formatConcernLabel(concernId, localConcernsById) {
    if (typeof concernId !== "string") return "";
    var cleanId = concernId.trim();
    if (!cleanId) return "";
    var concern =
      (localConcernsById ? safeLookup(localConcernsById, cleanId, null) : null) ||
      resolveConcernById(cleanId);
    if (concern && typeof concern === "object") {
      var label = safeString(concern.name);
      var icon = safeString(concern.icon);
      if (label) return (icon ? icon + " " : "") + label;
    }
    return cleanId;
  }

  function preventLinkClick(e) {
    if (e && typeof e.preventDefault === "function") e.preventDefault();
  }

  function resolveEntryData(props) {
    var entry = props && props.entry;
    var data =
      entry && typeof entry.toJS === "function" ? entry.toJS().data : (entry && entry.data) || {};
    if (!data || typeof data !== "object") return {};
    return data;
  }

  /**
   * Sanitizes image URLs to prevent script execution via dangerous protocols.
   * Only allows relative paths, http(s), blob, or raster data:image/* schemes.
   *
   * @param {string} rawUrl
   * @returns {string} Safe image URL or fallback placeholder
   */
  function sanitizeImageUrl(rawUrl) {
    if (typeof rawUrl !== "string") return PLACEHOLDER_IMAGE;
    // Strip ASCII control characters and surrounding whitespace before checking scheme
    // eslint-disable-next-line no-control-regex
    var url = rawUrl.replace(/[\x00-\x1f\x7f]/g, "").trim();
    if (!url) return PLACEHOLDER_IMAGE;

    // Block protocol-relative URLs (//evil.example/...) and dangerous URI schemes
    // (javascript:, vbscript:, data:text/html, data:image/svg+xml, etc.)
    if (
      url.startsWith("//") ||
      /^(?:javascript|vbscript):/i.test(url) ||
      /^data:image\/svg\+xml/i.test(url) ||
      /^(?!data:image\/(?:png|jpe?g|gif|webp|avif);)data:/i.test(url)
    ) {
      return PLACEHOLDER_IMAGE;
    }

    // Ensure relative paths have leading slash for predictable preview resolution
    if (
      !url.startsWith("/") &&
      !url.startsWith("http://") &&
      !url.startsWith("https://") &&
      !url.startsWith("blob:") &&
      !url.startsWith("data:image/")
    ) {
      url = "/" + url;
    }
    return url;
  }

  function resolveAssetUrl(getAsset, rawPath) {
    if (typeof rawPath !== "string" || !rawPath.trim()) return PLACEHOLDER_IMAGE;
    var trimmed = rawPath.trim();
    if (sanitizeImageUrl(trimmed) === PLACEHOLDER_IMAGE) return PLACEHOLDER_IMAGE;
    var asset = typeof getAsset === "function" ? getAsset(trimmed) : null;
    var url = asset ? asset.url || asset.toString() : trimmed;
    return sanitizeImageUrl(url);
  }

  function sanitizeLinkUrl(rawUrl) {
    if (typeof rawUrl !== "string") return "";
    // eslint-disable-next-line no-control-regex
    var url = rawUrl.replace(/[\x00-\x1f\x7f]/g, "").trim();
    if (!url || url.startsWith("//")) return "";
    if (/^(?:https?:\/\/|mailto:)/i.test(url) || url.startsWith("/")) return url;
    if (/^[a-zA-Z0-9._/-]+(?:\?[a-zA-Z0-9._&=%+-]+)?(?:#[a-zA-Z0-9._-]+)?$/.test(url))
      return "/" + url;
    return "";
  }

  function clampRating(val) {
    var num = Number(val);
    if (!isFinite(num)) return 5;
    return Math.max(0, Math.min(5, num));
  }

  function getStarCount(val) {
    return Math.round(clampRating(val));
  }

  function renderStarsText(val) {
    var fullCount = getStarCount(val);
    return "★★★★★".slice(0, fullCount) + "☆☆☆☆☆".slice(fullCount, 5);
  }

  function renderStarsNode(val, className) {
    var fullCount = getStarCount(val);
    var resolvedClass = className === undefined ? "stars" : className;
    var props = {
      "data-stars": String(fullCount),
      "aria-hidden": "true"
    };
    if (resolvedClass) {
      props.className = resolvedClass;
    }
    return h("span", props, renderStarsText(fullCount));
  }

  var isOptionSoldOut = sharedCardUtils.isOptionSoldOut;
  var isSoldOutProduct = sharedCardUtils.isSoldOutProduct;
  var getCardFlag = sharedCardUtils.getCardFlag;
  var cardHasPicker = sharedCardUtils.cardHasPicker;
  var cardDefaultOptionIndex = sharedCardUtils.cardDefaultOptionIndex;

  function formatCompactMoney(val) {
    var n = Number(val);
    return sharedUtils.money(isFinite(n) && n >= 0 ? n : 0);
  }

  function resolveLoyaltyConfig() {
    return sharedUtils.getLoyaltyConfig(catalogState.content);
  }

  function getMatchingVolumeRuleForPreview(product, selectedLabel) {
    if (!product || !catalogState.volumePricing.length) return null;
    return sharedCardUtils.getMatchingVolumeRule(
      product,
      catalogState.volumePricing,
      selectedLabel
    );
  }

  function computeProductPricing(data, selectedOption) {
    var basePrice = Number(data && data.price);
    if (!isFinite(basePrice) || basePrice < 0) basePrice = 0;

    var activeSale = false;
    var saleLabel = "";
    var effectiveBase = basePrice;
    var originalBase = NaN;

    var rawSale = data && data.sale;
    if (rawSale && typeof rawSale === "object") {
      var explicitSalePrice = Number(rawSale.price);
      if (isFinite(explicitSalePrice) && explicitSalePrice > 0) {
        activeSale = true;
        saleLabel = safeString(rawSale.label, "Sale");
        originalBase = basePrice;
        effectiveBase = explicitSalePrice;
      } else {
        activeSale = true;
        saleLabel = safeString(rawSale.label, "Sale");
        var preBakedOrig = Number(data && data.originalPrice);
        if (isFinite(preBakedOrig) && preBakedOrig > basePrice) {
          originalBase = preBakedOrig;
        }
      }
    } else if (rawSale) {
      activeSale = true;
      saleLabel = "Sale";
      var origNum = Number(data && data.originalPrice);
      if (isFinite(origNum) && origNum > basePrice) {
        originalBase = origNum;
      }
    } else if (data && typeof data.category === "string" && data.category.trim()) {
      var catSale = safeLookup(catalogState.salesByCategory, data.category.trim(), null);
      if (
        catSale &&
        isFinite(catSale.percentOff) &&
        catSale.percentOff > 0 &&
        catSale.percentOff < 100
      ) {
        activeSale = true;
        saleLabel = safeString(catSale.label, "Sale");
        originalBase = basePrice;
        effectiveBase = Math.max(
          0,
          Math.round(basePrice * (1 - catSale.percentOff / 100) * 100) / 100
        );
      }
    }

    var delta =
      selectedOption &&
      typeof selectedOption.priceDelta === "number" &&
      isFinite(selectedOption.priceDelta)
        ? selectedOption.priceDelta
        : 0;

    var vp = sharedCardUtils.resolveVariantSalePricing(
      effectiveBase,
      originalBase,
      delta,
      activeSale
    );

    return {
      activeSale: activeSale,
      saleLabel: saleLabel,
      effectiveBase: effectiveBase,
      effectivePrice: vp.price,
      showStrike: vp.showStrike,
      originalPrice: vp.showStrike ? vp.originalPrice : NaN
    };
  }

  function syncPreviewDocumentTheme(props, theme) {
    try {
      var doc = (props && props.document) || (typeof document !== "undefined" ? document : null);
      if (doc && doc.documentElement && typeof doc.documentElement.setAttribute === "function") {
        doc.documentElement.setAttribute("data-theme", theme === "light" ? "light" : "dark");
      }
    } catch {
      /* ignore cross-document errors */
    }
  }

  function renderPreviewToolbar(label, theme, onSelectTheme) {
    return h(
      "div",
      { className: "cms-preview-toolbar" },
      h(
        "div",
        { className: "cms-preview-header" },
        h(
          "svg",
          {
            width: 14,
            height: 14,
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            strokeWidth: 2,
            strokeLinecap: "round",
            strokeLinejoin: "round",
            style: { marginRight: 4 }
          },
          h("circle", { cx: 12, cy: 12, r: 10 }),
          h("path", { d: "M12 8v4" }),
          h("path", { d: "m12 16 .01 0" })
        ),
        label
      ),
      h(
        "div",
        { className: "cms-preview-theme-switch", role: "group", "aria-label": "Preview theme" },
        h(
          "button",
          {
            type: "button",
            className: "cms-preview-theme-btn" + (theme === "dark" ? " is-active" : ""),
            "aria-pressed": theme === "dark" ? "true" : "false",
            onClick: function () {
              onSelectTheme("dark");
            }
          },
          "Dark"
        ),
        h(
          "button",
          {
            type: "button",
            className: "cms-preview-theme-btn" + (theme === "light" ? " is-active" : ""),
            "aria-pressed": theme === "light" ? "true" : "false",
            onClick: function () {
              onSelectTheme("light");
            }
          },
          "Light"
        )
      )
    );
  }

  function createPreviewClass(spec) {
    var withCatalog = Boolean(spec.subscribeCatalog);
    var def = {
      getInitialState: function () {
        var state = { previewTheme: "dark" };
        if (withCatalog) state.catalogRevision = catalogState.revision;
        if (spec.initialState) Object.assign(state, spec.initialState);
        return state;
      },
      render: spec.render
    };
    if (withCatalog) {
      def.componentDidMount = function () {
        subscribeCatalog(this);
      };
      def.componentWillUnmount = function () {
        unsubscribeCatalog(this);
      };
    }
    return createClass(def);
  }

  function renderPreviewShell(inst, label, ...children) {
    var previewTheme = inst.state && inst.state.previewTheme === "light" ? "light" : "dark";
    syncPreviewDocumentTheme(inst.props, previewTheme);
    return h(
      "div",
      { className: "cms-preview-wrapper", "data-preview-theme": previewTheme },
      renderPreviewToolbar(label, previewTheme, function (nextTheme) {
        inst.setState({ previewTheme: nextTheme });
      }),
      ...children
    );
  }

  function renderSectionCard(opts, ...children) {
    var props = Object.assign(
      { className: opts.className ? "cms-section-card " + opts.className : "cms-section-card" },
      opts.props
    );
    var heading = opts.title
      ? h("h2", { className: "cms-section-title" }, opts.title)
      : opts.subtitle
        ? h("h3", { className: "cms-section-subtitle" }, opts.subtitle)
        : null;
    return h(
      "section",
      props,
      opts.beforeHeader || null,
      opts.eyebrow ? h("div", { className: "cms-section-eyebrow" }, opts.eyebrow) : null,
      heading,
      ...children
    );
  }

  // =========================================================================
  // 1. ProductPreview (Card + Collapsible PDP Detail Summary)
  // =========================================================================

  function renderPdpDetailsSection(data) {
    var sections = [];

    // a. Scent & Scent Profile
    var scentSummary = safeString(data.scent);
    var sp = data.scentProfile && typeof data.scentProfile === "object" ? data.scentProfile : null;
    var top = sp ? safeString(sp.top) : "";
    var heart = sp ? safeString(sp.heart) : "";
    var base = sp ? safeString(sp.base) : "";
    var intensity = sp ? safeString(sp.intensity) : "";
    var rawScoreVal = sp ? sp.intensityScore : undefined;
    var hasRawScore =
      (typeof rawScoreVal === "number" && isFinite(rawScoreVal)) ||
      (typeof rawScoreVal === "string" &&
        rawScoreVal.trim() !== "" &&
        isFinite(Number(rawScoreVal)));
    var scoreNum = hasRawScore ? Number(rawScoreVal) : NaN;
    var isUnscented = intensity === "Unscented" || (hasRawScore && scoreNum === 0);
    var hasScore = isUnscented || (hasRawScore && scoreNum > 0);
    var clampedScore = isUnscented
      ? 0
      : hasScore
        ? Math.max(1, Math.min(5, Math.round(scoreNum)))
        : 0;

    if (scentSummary || top || heart || base || intensity || hasScore) {
      var noteRows = [];
      if (scentSummary) {
        noteRows.push(
          h(
            "div",
            { className: "cms-pdp-note-row", key: "scent" },
            h("strong", null, "Scent: "),
            scentSummary
          )
        );
      }
      if (top) {
        noteRows.push(
          h("div", { className: "cms-pdp-note-row", key: "top" }, h("strong", null, "Top: "), top)
        );
      }
      if (heart) {
        noteRows.push(
          h(
            "div",
            { className: "cms-pdp-note-row", key: "heart" },
            h("strong", null, "Heart: "),
            heart
          )
        );
      }
      if (base) {
        noteRows.push(
          h(
            "div",
            { className: "cms-pdp-note-row", key: "base" },
            h("strong", null, "Base: "),
            base
          )
        );
      }
      var intensityEl = null;
      if (intensity || hasScore) {
        var dots = [];
        for (var d = 1; d <= 5; d++) {
          dots.push(
            h("span", {
              key: d,
              className: "cms-intensity-dot" + (d <= clampedScore ? " is-filled" : ""),
              "aria-hidden": "true"
            })
          );
        }
        var intensityLabelText = isUnscented
          ? "Intensity: Unscented (0/5)"
          : "Intensity: " + (intensity || clampedScore + "/5");
        var intensityValueText = isUnscented
          ? "Unscented (0 out of 5)"
          : (intensity ? intensity + " (" : "") +
            clampedScore +
            " out of 5" +
            (intensity ? ")" : "");
        intensityEl = h(
          "div",
          {
            className: "cms-pdp-intensity",
            role: hasScore ? "meter" : undefined,
            "aria-label": hasScore ? "Scent intensity" : undefined,
            "aria-valuemin": hasScore ? 0 : undefined,
            "aria-valuemax": hasScore ? 5 : undefined,
            "aria-valuenow": hasScore ? clampedScore : undefined,
            "aria-valuetext": hasScore ? intensityValueText : undefined
          },
          h("span", { className: "cms-pdp-intensity-label" }, intensityLabelText),
          hasScore ? h("span", { className: "cms-intensity-dots" }, dots) : null
        );
      }
      var unscentedNoteEl = isUnscented
        ? h(
            "p",
            { className: "cms-pdp-copy cms-pdp-unscented-note" },
            "Naturally unscented and free from added essential oils or synthetic fragrances. Perfect for sensitive skin."
          )
        : null;
      sections.push(
        h(
          "div",
          { className: "cms-pdp-block", key: "scent" },
          h("h4", { className: "cms-pdp-heading" }, "Scent Profile"),
          noteRows,
          intensityEl,
          unscentedNoteEl
        )
      );
    }

    // b. Usage Guide
    if (data.usageGuide && typeof data.usageGuide === "object") {
      var ug = data.usageGuide;
      var howToApply = safeString(ug.howToApply);
      var storage = safeString(ug.storage);
      var patchTest = safeString(ug.patchTest);
      if (howToApply || storage || patchTest) {
        sections.push(
          h(
            "div",
            { className: "cms-pdp-block", key: "usage" },
            h("h4", { className: "cms-pdp-heading" }, "How to Use & Storage"),
            howToApply
              ? h(
                  "p",
                  { className: "cms-pdp-copy" },
                  h("strong", null, "How to Apply: "),
                  howToApply
                )
              : null,
            storage
              ? h("p", { className: "cms-pdp-copy" }, h("strong", null, "Storage: "), storage)
              : null,
            patchTest
              ? h("p", { className: "cms-pdp-copy" }, h("strong", null, "Patch Test: "), patchTest)
              : null
          )
        );
      }
    }

    // c. Size Chart
    if (data.sizeChart && typeof data.sizeChart === "object") {
      var fitNote = safeString(data.sizeChart.fitNote);
      var rows = Array.isArray(data.sizeChart.rows)
        ? data.sizeChart.rows
            .filter(function (r) {
              return r && typeof r === "object";
            })
            .slice(0, MAX_SIZE_ROWS)
        : [];
      if (fitNote || rows.length > 0) {
        var tableEl =
          rows.length > 0
            ? h(
                "div",
                {
                  className: "cms-size-chart-scroll",
                  role: "region",
                  "aria-label": "Size chart",
                  tabIndex: 0
                },
                h(
                  "table",
                  { className: "cms-size-chart-table" },
                  h(
                    "thead",
                    null,
                    h(
                      "tr",
                      null,
                      h("th", null, "Size"),
                      h("th", null, "Chest"),
                      h("th", null, "Length"),
                      h("th", null, "Notes")
                    )
                  ),
                  h(
                    "tbody",
                    null,
                    rows.map(function (r, idx) {
                      return h(
                        "tr",
                        { key: idx },
                        h("td", null, safeString(r.size, "—")),
                        h("td", null, safeString(r.chest, "—")),
                        h("td", null, safeString(r.length, "—")),
                        h("td", null, safeString(r.notes, "—"))
                      );
                    })
                  )
                )
              )
            : null;
        sections.push(
          h(
            "div",
            { className: "cms-pdp-block", key: "sizeChart" },
            h("h4", { className: "cms-pdp-heading" }, "Size Chart"),
            fitNote ? h("p", { className: "cms-pdp-copy" }, fitNote) : null,
            tableEl
          )
        );
      }
    }

    // d. Allergens
    if (Array.isArray(data.allergens) && data.allergens.length > 0) {
      var allergenChips = data.allergens
        .filter(function (a) {
          return typeof a === "string" && a.trim().length > 0;
        })
        .slice(0, MAX_ALLERGENS)
        .map(function (a, idx) {
          var key = a.trim();
          var label = safeLookup(ALLERGEN_MAP, key, key);
          return h("span", { className: "cms-allergen-pill", key: idx }, String(label));
        });
      if (allergenChips.length > 0) {
        sections.push(
          h(
            "div",
            { className: "cms-pdp-block", key: "allergens" },
            h("h4", { className: "cms-pdp-heading" }, "Allergens"),
            h("div", { className: "cms-pdp-chips" }, allergenChips)
          )
        );
      }
    }

    // e. Pairs With
    if (Array.isArray(data.pairsWith) && data.pairsWith.length > 0) {
      var pairChips = data.pairsWith
        .filter(function (pid) {
          return typeof pid === "string" && pid.trim().length > 0;
        })
        .slice(0, MAX_PAIRS_WITH)
        .map(function (pid, idx) {
          var cleanId = pid.trim();
          var linked = resolveProductById(cleanId);
          var label = linked && typeof linked.name === "string" ? linked.name : cleanId;
          return h("span", { className: "cms-pair-pill", key: idx }, label);
        });
      if (pairChips.length > 0) {
        var siteRitualDefaults =
          catalogState.content &&
          catalogState.content.site &&
          catalogState.content.site.ritualDefaults;
        var defaultRitualTitle =
          siteRitualDefaults && typeof siteRitualDefaults === "object"
            ? safeString(siteRitualDefaults.title, "Botanical Pairing")
            : "Botanical Pairing";
        var ritualTitle = safeString(data.ritualTitle, defaultRitualTitle);
        sections.push(
          h(
            "div",
            { className: "cms-pdp-block", key: "pairsWith" },
            h("h4", { className: "cms-pdp-heading" }, "Complete the Ritual: " + ritualTitle),
            h("div", { className: "cms-pdp-chips" }, pairChips)
          )
        );
      }
    }

    if (!sections.length) return null;

    return h(
      "details",
      { className: "cms-pdp-details", open: true },
      h("summary", { className: "cms-pdp-summary" }, "Product Detail Page Preview"),
      h("div", { className: "cms-pdp-body" }, sections)
    );
  }

  var ProductPreview = createPreviewClass({
    subscribeCatalog: true,
    initialState: { activeImageIndex: 0, selectedVariantIndex: null },

    render: function () {
      var self = this;
      var data = resolveEntryData(this.props);
      var getAsset = this.props && this.props.getAsset;

      // Title, Blurb & Main Image Alt (Type guarded to avoid React child object errors)
      var nameText = safeString(data.name, "Untitled Product");
      var blurbText = safeString(data.blurb, "No description provided yet.");
      var imageAltText = safeString(data.imageAlt, nameText);

      // 1. Product Images & Gallery (preserve per-photo alt text, dedupe by resolved URL)
      var rawImages = [];
      if (typeof data.image === "string" && data.image.trim()) {
        rawImages.push({
          rawSrc: data.image.trim(),
          alt: imageAltText
        });
      }
      if (Array.isArray(data.images)) {
        data.images.forEach(function (img) {
          var src =
            typeof img === "string"
              ? img.trim()
              : img && typeof img.photo === "string"
                ? img.photo.trim()
                : "";
          if (!src) return;
          var alt = img && typeof img === "object" ? safeString(img.alt, nameText) : nameText;
          rawImages.push({ rawSrc: src, alt: alt });
        });
      }

      var resolvedImages = [];
      var seenUrls = Object.create(null);
      rawImages.forEach(function (item) {
        var resolvedSrc = resolveAssetUrl(getAsset, item.rawSrc);
        if (resolvedSrc && !seenUrls[resolvedSrc]) {
          seenUrls[resolvedSrc] = true;
          resolvedImages.push({
            src: resolvedSrc,
            alt: item.alt
          });
        }
      });

      if (!resolvedImages.length) {
        resolvedImages.push({
          src: PLACEHOLDER_IMAGE,
          alt: imageAltText
        });
      }

      var activeIdx = parseInt(this.state && this.state.activeImageIndex, 10) || 0;
      if (activeIdx < 0 || activeIdx >= resolvedImages.length) {
        activeIdx = 0;
      }
      var currentImage = resolvedImages[activeIdx];

      var galleryDots = null;
      if (resolvedImages.length > 1) {
        var displayCount = Math.min(resolvedImages.length, MAX_GALLERY_DOTS);
        var dots = [];
        for (var dIdx = 0; dIdx < displayCount; dIdx++) {
          (function (idx) {
            dots.push(
              h("button", {
                key: idx,
                type: "button",
                className: "card-gallery-dot" + (idx === activeIdx ? " active" : ""),
                "aria-label": "View photo " + (idx + 1) + " of " + resolvedImages.length,
                onClick: function (e) {
                  preventLinkClick(e);
                  self.setState({ activeImageIndex: idx });
                }
              })
            );
          })(dIdx);
        }
        galleryDots = h("div", { className: "card-gallery-dots" }, dots);
      }

      // 2. Category Eyebrow (Dynamic catalog-config.json lookup with safe fallback)
      var catLabel = resolveCategoryLabel(data.category);

      // 3. Tag Pills (Excludes "bestseller" to match assets/js/main.js)
      var tagPills = null;
      if (Array.isArray(data.tags) && data.tags.length > 0) {
        var pills = data.tags
          .filter(function (tagKey) {
            return typeof tagKey === "string" && tagKey.length > 0 && tagKey !== "bestseller";
          })
          .slice(0, MAX_TAG_PILLS)
          .map(function (tagKey) {
            var tagLabel = safeLookup(TAG_MAP, tagKey, tagKey);
            return h("span", { className: "tag-pill", key: tagKey }, String(tagLabel));
          });
        if (pills.length > 0) {
          tagPills = h("div", { className: "tag-pills" }, pills);
        }
      }

      // 3b. Featured Badge & Vibe / Concern Chips
      var featuredBadgeEl =
        data.featured === true
          ? h("span", { className: "cms-featured-badge" }, "★ Featured")
          : null;

      var concernChipsEl = null;
      if (Array.isArray(data.concerns) && data.concerns.length > 0) {
        var concernPills = data.concerns
          .filter(function (cid) {
            return typeof cid === "string" && cid.trim().length > 0;
          })
          .slice(0, MAX_TAG_PILLS)
          .map(function (cid, idx) {
            return h(
              "span",
              { className: "cms-filter-chip cms-vibe-chip", key: cid.trim() + "-" + idx },
              formatConcernLabel(cid)
            );
          });
        if (concernPills.length > 0) {
          concernChipsEl = h("div", { className: "cms-chip-list cms-product-concerns" }, concernPills);
        }
      }

      // 4. Star Rating (Safe number parsing & bounds clamping)
      var ratingEl = null;
      if (data.rating && typeof data.rating === "object") {
        var ratingVal = Number(data.rating.value);
        var ratingCount = parseInt(data.rating.count, 10);
        if (!isFinite(ratingVal)) ratingVal = 5;
        if (!isFinite(ratingCount) || ratingCount < 1) ratingCount = 0;

        if (ratingCount >= 1) {
          ratingVal = Math.max(0, Math.min(5, ratingVal));
          var reviewSuffix = ratingCount === 1 ? " review" : " reviews";
          var ratingText = ratingVal.toFixed(1) + " · " + ratingCount + reviewSuffix;

          ratingEl = h(
            "div",
            { className: "card-rating" },
            renderStarsNode(ratingVal, ""),
            h("span", { className: "card-rating-count" }, ratingText)
          );
        }
      }

      // 5. Draft Banner
      var isDraft = data.draft === true;
      var draftBannerEl = isDraft
        ? h(
            "div",
            { className: "cms-banner-bar cms-banner-draft", role: "status" },
            h("strong", null, "Draft — "),
            "Hidden from the live store, search, feeds, sitemap, and gift sets until Save as draft is turned off."
          )
        : null;

      // 6. Variants Selector (Shared cardHasPicker + first in-stock default option + storefront radio pills)
      var variantOptions = [];
      if (data.variants && Array.isArray(data.variants.options)) {
        variantOptions = data.variants.options
          .filter(function (opt) {
            return opt && typeof opt === "object";
          })
          .slice(0, MAX_VARIANTS);
      }
      var hasVariants = variantOptions.length > 0;
      var cardProduct = hasVariants
        ? Object.assign({}, data, { variants: { options: variantOptions } })
        : data;
      var isSoldOut = isSoldOutProduct(cardProduct);
      var showPicker = cardHasPicker(cardProduct);
      var defaultOptIdx = cardDefaultOptionIndex(cardProduct);

      var rawSelectedIdx = this.state ? this.state.selectedVariantIndex : null;
      var parsedSelectedIdx =
        rawSelectedIdx !== null && rawSelectedIdx !== undefined
          ? parseInt(rawSelectedIdx, 10)
          : NaN;
      var selectedOptIdx =
        isFinite(parsedSelectedIdx) &&
        parsedSelectedIdx >= 0 &&
        parsedSelectedIdx < variantOptions.length &&
        !isOptionSoldOut(variantOptions[parsedSelectedIdx])
          ? parsedSelectedIdx
          : defaultOptIdx >= 0
            ? defaultOptIdx
            : 0;
      var selectedOption = showPicker && hasVariants ? variantOptions[selectedOptIdx] : null;
      var selectedOptionSoldOut = !!(selectedOption && isOptionSoldOut(selectedOption));

      // 7. Pricing Math (sale.price + active category sales + shared variant strikethrough suppression)
      var pricing = computeProductPricing(data, selectedOption);

      var variantPicker = null;
      if (showPicker) {
        var variantGroupName = safeString(data.variants && data.variants.name, "Option");
        var pricesDiffer = variantOptions.some(function (opt) {
          return (
            opt &&
            typeof opt.priceDelta === "number" &&
            isFinite(opt.priceDelta) &&
            opt.priceDelta !== 0
          );
        });
        var radioName = "cms-variant-" + safeString(data.id, "preview");
        var optionPills = variantOptions.map(function (opt, idx) {
          var label = safeString(opt.label, "Option " + (idx + 1));
          var optOut = isOptionSoldOut(opt);
          var delta =
            typeof opt.priceDelta === "number" && isFinite(opt.priceDelta) ? opt.priceDelta : 0;
          var optPrice = Math.max(0, pricing.effectiveBase + delta);
          var isChecked = !optOut && idx === selectedOptIdx;
          var suffixEl = null;
          if (optOut) {
            suffixEl = h("small", null, "sold out");
          } else if (pricesDiffer) {
            suffixEl = h(
              "small",
              { className: "pdp-variant-price" },
              "· " + formatCompactMoney(optPrice)
            );
          }
          return h(
            "label",
            {
              key: idx,
              className: "pdp-variant-option" + (optOut ? " is-sold-out" : "")
            },
            h("input", {
              type: "radio",
              className: "variant-pill-input",
              name: radioName,
              value: String(idx),
              checked: isChecked,
              disabled: optOut,
              "aria-disabled": optOut ? "true" : undefined,
              "data-sold-out": optOut ? "true" : undefined,
              "data-delta": String(delta),
              onChange: function () {
                if (!optOut) {
                  self.setState({ selectedVariantIndex: idx });
                }
              }
            }),
            h("span", null, label, suffixEl ? " " : null, suffixEl)
          );
        });
        variantPicker = h(
          "fieldset",
          {
            className: "variant-pill-group pdp-variant-group",
            "aria-label": variantGroupName + " for " + nameText
          },
          h("legend", { className: "variant-select-label" }, variantGroupName),
          optionPills
        );
      }

      var priceString = "$" + pricing.effectivePrice.toFixed(2);
      if (hasVariants && variantOptions.length > 1 && !selectedOption) {
        priceString = "From " + priceString;
      }

      var priceEl = h("span", { className: "price" }, priceString);
      if (pricing.showStrike && isFinite(pricing.originalPrice)) {
        priceEl = h(
          "span",
          { className: "price" },
          priceString + " ",
          h("s", { className: "original-price" }, "$" + pricing.originalPrice.toFixed(2))
        );
      }

      // 8. Volume Pricing Note & Alt-Points Loyalty Badge (recalculated per selected variant)
      var unavailable = !!data.comingSoon || isSoldOut;
      var volumeNoteEl = null;
      if (!unavailable) {
        var volumeProduct = Object.assign({}, cardProduct, { price: pricing.effectiveBase });
        var vRule = getMatchingVolumeRuleForPreview(
          volumeProduct,
          selectedOption ? selectedOption.label : undefined
        );
        if (vRule) {
          var promoFormatted = safeString(
            vRule.label,
            vRule.minQuantity + "+ for " + formatCompactMoney(vRule.unitPrice) + " each"
          );
          volumeNoteEl = h(
            "p",
            { className: "volume-pricing-note" },
            formatCompactMoney(pricing.effectivePrice) +
              " each · " +
              promoFormatted +
              " (Mix & Match)"
          );
        }
      }

      var loyalty = resolveLoyaltyConfig();
      var cardMetaEl = null;
      if (loyalty && loyalty.enabled) {
        var earnedPts =
          sharedUtils && typeof sharedUtils.loyaltyPointsForPrice === "function"
            ? sharedUtils.loyaltyPointsForPrice(pricing.effectivePrice, 1, loyalty)
            : Math.floor(Math.floor(pricing.effectivePrice) * loyalty.rate);
        var singularUnit = safeString(loyalty.singular);
        var loyaltyUnit = earnedPts === 1 && singularUnit ? singularUnit : loyalty.name;
        cardMetaEl = h(
          "div",
          { className: "card-meta" },
          h(
            "span",
            { className: "alt-points-badge" },
            loyalty.emoji + " Earn ",
            h("span", { className: "pts-val" }, String(earnedPts)),
            " " + loyaltyUnit
          )
        );
      }

      // 7. Single priority photo flag (.card-flag in .card-media) + price-adjacent stock/batch badge
      var flagInfo = getCardFlag(
        cardProduct,
        pricing.activeSale ? pricing.saleLabel || "Sale" : ""
      );
      var cardFlagEl = flagInfo
        ? h("span", { className: flagInfo.className }, flagInfo.label)
        : null;

      var priceBadgeEl = null;
      if (data.comingSoon) {
        var batchDateText = safeString(data.estimatedBatchDate);
        if (batchDateText) {
          priceBadgeEl = h(
            "span",
            { className: "stock-badge badge-batch-date" },
            "Batch: " + batchDateText
          );
        }
      } else if (!isSoldOut) {
        var lowStockCount = null;
        if (
          selectedOption &&
          typeof selectedOption.stock === "number" &&
          isFinite(selectedOption.stock)
        ) {
          if (selectedOption.stock > 0 && selectedOption.stock <= LOW_STOCK_THRESHOLD) {
            lowStockCount = Math.floor(selectedOption.stock);
          }
        } else if (
          typeof data.stock === "number" &&
          isFinite(data.stock) &&
          data.stock > 0 &&
          data.stock <= LOW_STOCK_THRESHOLD
        ) {
          lowStockCount = Math.floor(data.stock);
        }
        if (lowStockCount !== null) {
          priceBadgeEl = h(
            "span",
            { className: "stock-badge low-stock" },
            "Only " + lowStockCount + " left"
          );
        }
      }

      // 8. Action Button
      var buttonText = "Add to Cart";
      var buttonClass = "btn btn-primary btn-sm";
      var buttonDisabled = false;
      if (safeString(data.id) === "yallternative-gift-card") {
        buttonText = "Configure Card";
        buttonClass = "btn btn-outline btn-sm";
        buttonDisabled = false;
      } else if (data.comingSoon) {
        buttonText = "Coming Soon";
        buttonClass = "btn btn-outline btn-sm";
        buttonDisabled = true;
      } else if (isSoldOut || selectedOptionSoldOut) {
        buttonText = "Sold Out";
        buttonClass = "btn btn-outline btn-sm";
        buttonDisabled = true;
      }
      var actionButton = h(
        "button",
        { type: "button", className: buttonClass, disabled: buttonDisabled },
        buttonText
      );

      // 9. Ingredients (Sanitized children, bounds capped, includes ingredientsNote)
      var ingredientsEl = null;
      if (Array.isArray(data.ingredients) && data.ingredients.length > 0) {
        var ingredientItems = data.ingredients
          .filter(function (item) {
            return item != null && typeof item !== "object";
          })
          .slice(0, MAX_INGREDIENTS)
          .map(function (item, idx) {
            return h("li", { key: idx }, String(item));
          });
        if (ingredientItems.length > 0) {
          var ingredientsNoteText = safeString(data.ingredientsNote);
          ingredientsEl = h(
            "details",
            { className: "card-ingredients" },
            h(
              "summary",
              null,
              safeString(
                data.ingredientsLabel,
                data.category === "apparel" || data.category === "potions"
                  ? "Materials"
                  : "Ingredients"
              )
            ),
            h("ul", null, ingredientItems),
            ingredientsNoteText
              ? h("p", { className: "ingredients-note" }, ingredientsNoteText)
              : null
          );
        }
      }

      // 11. Collapsible PDP Details Preview
      var pdpDetailsEl = renderPdpDetailsSection(data);

      // Assemble Product Card + PDP Details
      return renderPreviewShell(
        this,
        "Live Storefront Preview",
        h(
          "div",
          { className: "cms-preview-card-wrap" },
          draftBannerEl,
          h(
            "article",
            { className: "card" },
            h(
              "div",
              { className: "card-media" },
              h("img", {
                src: currentImage.src,
                alt: currentImage.alt,
                loading: "lazy"
              }),
              cardFlagEl,
              galleryDots
            ),
            h(
              "div",
              { className: "card-body" },
              h(
                "div",
                { className: "cms-card-eyebrow-row" },
                h("span", { className: "card-cat" }, catLabel),
                featuredBadgeEl
              ),
              h(
                "h3",
                null,
                h(
                  "a",
                  {
                    className: "card-title-link",
                    href: "#",
                    onClick: preventLinkClick
                  },
                  nameText
                )
              ),
              ratingEl,
              h("p", { className: "card-blurb" }, blurbText),
              tagPills,
              concernChipsEl,
              ingredientsEl,
              h(
                "div",
                { className: "card-foot" },
                variantPicker,
                volumeNoteEl,
                cardMetaEl,
                h(
                  "div",
                  { className: "card-foot-row" },
                  h("div", { className: "card-price-block" }, priceEl, priceBadgeEl),
                  actionButton
                )
              )
            )
          ),
          pdpDetailsEl
        )
      );
    }
  });

  // =========================================================================
  // 2. JournalPreview (Shared assets/js/markdown.js tokens + Featured Product)
  // =========================================================================

  function renderInlineTokensToVdom(tokens, keyPrefix) {
    var out = [];
    if (!Array.isArray(tokens)) return out;
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      if (!tok || typeof tok !== "object") continue;
      var k = keyPrefix + "-" + i;
      if (tok.type === "text") {
        out.push(String(tok.text || ""));
      } else if (tok.type === "strong") {
        out.push(h("strong", { key: k }, renderInlineTokensToVdom(tok.children, k)));
      } else if (tok.type === "em") {
        out.push(h("em", { key: k }, renderInlineTokensToVdom(tok.children, k)));
      } else if (tok.type === "link") {
        var safeHref = sanitizeLinkUrl(tok.href);
        var linkChildren = renderInlineTokensToVdom(tok.children, k);
        if (safeHref) {
          out.push(
            h(
              "a",
              {
                key: k,
                href: safeHref,
                onClick: preventLinkClick
              },
              linkChildren
            )
          );
        } else {
          out = out.concat(linkChildren);
        }
      }
    }
    return out;
  }

  function renderJournalMarkdown(rawContent) {
    if (typeof rawContent !== "string" || !rawContent.trim()) {
      return [h("p", { key: "empty" }, "Start writing your Journal post on the left...")];
    }
    if (sharedMarkdown && typeof sharedMarkdown.parseMarkdown === "function") {
      var parsed = sharedMarkdown.parseMarkdown(rawContent, { headingLevel: 2 });
      var vdomBlocks = [];
      var limit = Math.min(parsed.length, MAX_MARKDOWN_BLOCKS);
      for (var i = 0; i < limit; i++) {
        var b = parsed[i];
        if (!b || typeof b !== "object") continue;
        if (b.type === "p") {
          vdomBlocks.push(
            h("p", { key: "p-" + i }, renderInlineTokensToVdom(b.children, "p-" + i))
          );
        } else if (b.type === "hr") {
          vdomBlocks.push(h("hr", { key: "hr-" + i, className: "cms-journal-hr" }));
        } else if (b.type === "h") {
          var lvl = Math.max(2, Math.min(6, Number(b.level) || 2));
          vdomBlocks.push(
            h("h" + lvl, { key: "h-" + i }, renderInlineTokensToVdom(b.children, "h-" + i))
          );
        } else if (b.type === "ul" || b.type === "ol") {
          var listItems = Array.isArray(b.items) ? b.items : [];
          vdomBlocks.push(
            h(
              b.type,
              { key: b.type + "-" + i },
              listItems.map(function (itemTokens, idx) {
                return h(
                  "li",
                  { key: idx },
                  renderInlineTokensToVdom(itemTokens, "li-" + i + "-" + idx)
                );
              })
            )
          );
        }
      }
      return vdomBlocks.length
        ? vdomBlocks
        : [h("p", { key: "empty" }, "Start writing your Journal post on the left...")];
    }

    // Graceful plain-text fallback if assets/js/markdown.js is unavailable
    return rawContent
      .replace(/\r\n?/g, "\n")
      .split(/\n{2,}/)
      .slice(0, MAX_MARKDOWN_BLOCKS)
      .map(function (para, idx) {
        return h("p", { key: "fb-" + idx }, para);
      });
  }

  function renderJournalFeaturedProduct(featuredProductId) {
    var cleanId = safeString(featuredProductId);
    if (!cleanId) return null;

    var product = resolveProductById(cleanId);
    if (!product) {
      return h(
        "aside",
        { className: "cms-journal-featured", "aria-label": "Featured Product" },
        h(
          "div",
          { className: "cms-journal-featured-header" },
          h("span", { className: "cms-journal-featured-pill" }, "Featured in this Article"),
          h("h4", null, "Linked Product: " + cleanId)
        ),
        h(
          "p",
          { className: "cms-journal-featured-note" },
          "Product card will display automatically on the published post."
        )
      );
    }

    var pricing = computeProductPricing(product, null);
    var thumbUrl = sanitizeImageUrl(product.image);
    var catLabel = resolveCategoryLabel(product.category);
    var scentLabel = safeString(product.scent);
    var prodName = safeString(product.name, cleanId);
    var prodBlurb = safeString(product.blurb);
    var isGiftCard = safeString(product.id, cleanId) === "yallternative-gift-card";
    var isComingSoon = !!product.comingSoon;
    var isSoldOut = isSoldOutProduct(product);
    var ctaLabel = "+ Add to Cart";
    var ctaClass = "btn btn-primary btn-sm cms-preview-inert-btn";
    if (isGiftCard) {
      ctaLabel = "Configure Card";
      ctaClass = "btn btn-primary btn-sm cms-preview-inert-btn";
    } else if (isComingSoon) {
      ctaLabel = "Coming Soon";
      ctaClass = "btn btn-outline btn-sm cms-preview-inert-btn";
    } else if (isSoldOut) {
      ctaLabel = "Sold Out";
      ctaClass = "btn btn-outline btn-sm cms-preview-inert-btn";
    }

    return h(
      "aside",
      { className: "cms-journal-featured", "aria-label": "Featured Product" },
      h(
        "div",
        { className: "cms-journal-featured-header" },
        h("span", { className: "cms-journal-featured-pill" }, "Featured in this Article"),
        h("h4", null, "Small-Batch Botanical Care")
      ),
      h(
        "div",
        { className: "cms-journal-featured-body" },
        h("img", {
          className: "cms-journal-featured-thumb",
          src: thumbUrl,
          alt: prodName,
          width: 96,
          height: 96,
          loading: "lazy"
        }),
        h(
          "div",
          { className: "cms-journal-featured-details" },
          h(
            "div",
            { className: "cms-journal-featured-badges" },
            h("span", { className: "cms-journal-tag" }, catLabel),
            scentLabel ? h("span", { className: "cms-journal-tag" }, scentLabel) : null
          ),
          h("h5", { className: "cms-journal-featured-title" }, prodName),
          prodBlurb ? h("p", { className: "cms-journal-featured-blurb" }, prodBlurb) : null,
          h(
            "div",
            { className: "cms-journal-featured-foot" },
            h(
              "span",
              { className: "price" },
              "$" + pricing.effectivePrice.toFixed(2),
              pricing.activeSale &&
                isFinite(pricing.originalPrice) &&
                pricing.originalPrice > pricing.effectivePrice
                ? [
                    " ",
                    h(
                      "s",
                      { key: "orig", className: "original-price" },
                      "$" + pricing.originalPrice.toFixed(2)
                    )
                  ]
                : null
            ),
            h("span", { className: ctaClass }, ctaLabel)
          )
        )
      )
    );
  }

  var JOURNAL_MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December"
  ];

  function formatJournalDate(iso) {
    var str = String(iso == null ? "" : iso);
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str);
    if (!m) return str;
    var monthIdx = Number(m[2]) - 1;
    var day = Number(m[3]);
    if (!(monthIdx >= 0 && monthIdx < 12) || !(day >= 1 && day <= 31)) return str;
    return JOURNAL_MONTHS[monthIdx] + " " + day + ", " + m[1];
  }

  var JournalPreview = createPreviewClass({
    subscribeCatalog: true,

    render: function () {
      var data = resolveEntryData(this.props);
      var getAsset = this.props && this.props.getAsset;

      var title = safeString(data.title, "Untitled Post");
      var excerpt = safeString(data.excerpt);
      var content = typeof data.content === "string" ? data.content : "";
      var dateStr = safeString(data.date);
      var isDraft = data.draft === true;

      var readingTime =
        safeString(data.readingTime) ||
        Math.max(1, Math.ceil(content.trim().split(/\s+/).filter(Boolean).length / 200)) +
          " min read";

      var draftBannerEl = isDraft
        ? h(
            "div",
            { className: "cms-banner-bar cms-banner-draft", role: "status" },
            h("strong", null, "Draft — "),
            "Hidden from the live store, RSS feed, search, and sitemap until Save as draft is turned off."
          )
        : null;

      var heroEl = null;
      if (typeof data.image === "string" && data.image.trim()) {
        var resolvedUrl = resolveAssetUrl(getAsset, data.image.trim());
        heroEl = h("img", {
          className: "cms-journal-hero",
          src: resolvedUrl,
          alt: safeString(data.imageAlt, "")
        });
      }

      var tagsEl = null;
      if (Array.isArray(data.tags) && data.tags.length > 0) {
        var tagNodes = data.tags
          .filter(function (t) {
            return typeof t === "string" && t.trim().length > 0;
          })
          .slice(0, MAX_TAG_PILLS)
          .map(function (t, idx) {
            return h("span", { className: "cms-journal-tag", key: idx }, t.trim());
          });
        if (tagNodes.length) {
          tagsEl = h("div", { className: "cms-journal-tags" }, tagNodes);
        }
      }

      var metaParts = [];
      if (dateStr) metaParts.push("Published on " + formatJournalDate(dateStr));
      metaParts.push(readingTime);

      var featuredProductEl = renderJournalFeaturedProduct(data.featuredProductId);

      return renderPreviewShell(
        this,
        "Live Journal Preview",
        h(
          "article",
          { className: "cms-journal-preview" },
          draftBannerEl,
          heroEl,
          h(
            "div",
            { className: "cms-journal-inner" },
            h("div", { className: "cms-journal-meta" }, metaParts.join(" · ")),
            h("h1", { className: "cms-journal-title" }, title),
            tagsEl,
            excerpt ? h("p", { className: "cms-journal-excerpt" }, excerpt) : null,
            h("div", { className: "cms-journal-body" }, renderJournalMarkdown(content)),
            featuredProductEl
          )
        )
      );
    }
  });

  // =========================================================================
  // 3. StoreConfigPreview (assets/data/catalog-config.json)
  // =========================================================================

  function renderFaqAnswerBlocks(rawAnswer, keyPrefix) {
    var text = safeString(rawAnswer, "");
    if (!text) return [];

    if (sharedMarkdown && typeof sharedMarkdown.parseMarkdown === "function") {
      var parsed = sharedMarkdown.parseMarkdown(text, { headingLevel: 3 });
      var blocks = [];
      var limit = Math.min(parsed.length, MAX_MARKDOWN_BLOCKS);
      for (var i = 0; i < limit; i++) {
        var b = parsed[i];
        if (!b || typeof b !== "object") continue;
        var k = keyPrefix + "-" + i;
        if (b.type === "p") {
          blocks.push(h("p", { key: k }, renderInlineTokensToVdom(b.children, k)));
        } else if (b.type === "hr") {
          blocks.push(h("hr", { key: k, className: "cms-faq-hr" }));
        } else if (b.type === "h") {
          var lvl = Math.max(3, Math.min(6, Number(b.level) || 3));
          blocks.push(h("h" + lvl, { key: k }, renderInlineTokensToVdom(b.children, k)));
        } else if (b.type === "ul" || b.type === "ol") {
          var listItems = Array.isArray(b.items) ? b.items : [];
          blocks.push(
            h(
              b.type,
              { key: k },
              listItems.map(function (itemTokens, idx) {
                return h(
                  "li",
                  { key: idx },
                  renderInlineTokensToVdom(itemTokens, k + "-li-" + idx)
                );
              })
            )
          );
        }
      }
      if (blocks.length > 0) return blocks;
      return [h("p", { key: keyPrefix + "-raw" }, text)];
    }

    var linkRe = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
    var nodes = [];
    var lastIndex = 0;
    var match;
    var linkIdx = 0;
    while ((match = linkRe.exec(text)) !== null) {
      if (match.index > lastIndex) {
        nodes.push(text.slice(lastIndex, match.index));
      }
      var label = match[1];
      var safeHref = sanitizeLinkUrl(match[2]);
      if (safeHref) {
        nodes.push(
          h(
            "a",
            {
              key: keyPrefix + "-fb-" + linkIdx,
              href: safeHref,
              onClick: preventLinkClick
            },
            label
          )
        );
      } else {
        nodes.push(label);
      }
      linkIdx += 1;
      lastIndex = linkRe.lastIndex;
    }
    if (lastIndex < text.length) {
      nodes.push(text.slice(lastIndex));
    }
    return [h("p", { key: keyPrefix + "-fb" }, nodes.length > 0 ? nodes : text)];
  }

  function computeBundlePreviewPrice(bundle) {
    if (!bundle || typeof bundle !== "object") {
      return { price: null, fullPrice: null, savingsPercent: null };
    }

    var fullPrice = null;
    if (Array.isArray(bundle.productIds) && bundle.productIds.length > 0) {
      var baseSum = 0;
      var allResolved = true;
      for (var i = 0; i < bundle.productIds.length; i++) {
        var prod = resolveProductById(bundle.productIds[i]);
        if (!prod) {
          allResolved = false;
          break;
        }
        var origPrice = Number(prod.originalPrice);
        var compPrice = isFinite(origPrice) && origPrice > 0 ? origPrice : Number(prod.price);
        if (!isFinite(compPrice) || compPrice <= 0) {
          allResolved = false;
          break;
        }
        baseSum += compPrice;
      }
      if (allResolved && baseSum > 0) {
        fullPrice = Math.round(baseSum * 100) / 100;
      }
    }

    var rawPrice = bundle.price;
    var hasExplicitPrice =
      rawPrice !== null &&
      rawPrice !== undefined &&
      !(typeof rawPrice === "string" && !rawPrice.trim());

    if (hasExplicitPrice) {
      var explicitNum = Number(rawPrice);
      if (isFinite(explicitNum) && explicitNum > 0) {
        var bundlePrice = Math.round(explicitNum * 100) / 100;
        var explicitSavings = null;
        if (fullPrice !== null && fullPrice > bundlePrice) {
          var pct = Math.round(((fullPrice - bundlePrice) / fullPrice) * 100);
          if (pct > 0) explicitSavings = pct;
        }
        return {
          price: bundlePrice,
          fullPrice: fullPrice,
          savingsPercent: explicitSavings
        };
      }
    }

    var rawDisc = Number(bundle.discountPercent);
    var discountPercent = isFinite(rawDisc) ? Math.max(0, Math.min(99, rawDisc)) : 0;
    var roundedDisc = Math.round(discountPercent);
    var fallbackSavings = roundedDisc > 0 ? roundedDisc : null;

    if (fullPrice === null) {
      return { price: null, fullPrice: null, savingsPercent: fallbackSavings };
    }

    var computed;
    if (sharedUtils && typeof sharedUtils.bundlePriceFor === "function") {
      computed = sharedUtils.bundlePriceFor(
        { price: null, discountPercent: discountPercent },
        fullPrice,
        0
      );
    } else {
      computed = Math.round(fullPrice * (1 - discountPercent / 100) * 100) / 100;
    }

    return {
      price: isFinite(computed) && computed > 0 ? computed : null,
      fullPrice: fullPrice,
      savingsPercent: fallbackSavings
    };
  }

  var StoreConfigPreview = createPreviewClass({
    subscribeCatalog: true,
    initialState: {
      giftWrapChecked: true,
      selectedFreeGiftId: null,
      freeGiftIngredientsOpen: true
    },

    render: function () {
      var self = this;
      var data = resolveEntryData(this.props);

      var shop = data.shop && typeof data.shop === "object" ? data.shop : {};
      var shopName = safeString(shop.name, "Y'allternative Living");
      var shopRating = clampRating(shop.rating);
      var reviewCount = Math.max(0, parseInt(shop.reviewCount, 10) || 0);
      var rawShopSales = shop.sales;
      var parsedShopSales =
        rawShopSales !== null &&
        rawShopSales !== undefined &&
        typeof rawShopSales !== "boolean" &&
        typeof rawShopSales !== "object" &&
        String(rawShopSales).trim() !== ""
          ? Number(rawShopSales)
          : NaN;
      var shopSalesCount = isFinite(parsedShopSales) ? Math.floor(parsedShopSales) : 0;
      var safeEtsyShopUrl = sanitizeLinkUrl(shop.etsyShopUrl);
      var rawFreeShip = shop.freeShippingThreshold;
      var isFreeShipBlank =
        rawFreeShip === null ||
        rawFreeShip === undefined ||
        (typeof rawFreeShip === "string" && !rawFreeShip.trim());
      var parsedFreeShip = isFreeShipBlank ? 40 : Number(rawFreeShip);
      var freeShipAmount = isFinite(parsedFreeShip) ? Math.max(0, parsedFreeShip) : 40;
      var freeShipDisabled = freeShipAmount === 0;
      var freeShipPillText = freeShipDisabled
        ? "Free Shipping: Off"
        : "Free Shipping at $" + freeShipAmount.toFixed(0);

      var rawMilestones = Array.isArray(shop.shippingMilestones)
        ? shop.shippingMilestones.filter(function (m) {
            return m && typeof m === "object";
          })
        : [];
      var isShippingMilestone = function (m) {
        return Boolean(m) && /shipping|postage/i.test(String(m.reward || ""));
      };
      var isGiftMilestone = function (m) {
        return (
          Boolean(m) &&
          !isShippingMilestone(m) &&
          (m.icon === "gift" || /salve|gift/i.test(String(m.reward || "")))
        );
      };
      var normalizeGiftLabel = function (val) {
        var trimmed = safeString(val, "");
        if (!trimmed) return "Free Handcrafted Pocket Salve";
        return /^free /i.test(trimmed) ? trimmed : "Free " + trimmed;
      };

      var rawFreeGift = shop.freeGift;
      var hasExplicitFreeGift =
        rawFreeGift === false || (rawFreeGift && typeof rawFreeGift === "object");
      var freeGiftAmount = 60;
      var freeGiftName = "Free Handcrafted Pocket Salve";
      if (rawFreeGift === false) {
        freeGiftAmount = 0;
      } else if (rawFreeGift && typeof rawFreeGift === "object") {
        if (rawFreeGift.enabled === false) {
          freeGiftAmount = 0;
        } else {
          var rawGiftThresh = rawFreeGift.threshold;
          var isGiftBlank =
            rawGiftThresh === null ||
            rawGiftThresh === undefined ||
            (typeof rawGiftThresh === "string" && !rawGiftThresh.trim());
          var parsedGiftThresh = isGiftBlank ? 60 : Number(rawGiftThresh);
          freeGiftAmount = isFinite(parsedGiftThresh) ? Math.max(0, parsedGiftThresh) : 60;
        }
        freeGiftName = normalizeGiftLabel(rawFreeGift.name);
      } else {
        for (var gi = 0; gi < rawMilestones.length; gi++) {
          var gm = rawMilestones[gi];
          var gd = Number(gm.threshold);
          if (isGiftMilestone(gm) && isFinite(gd) && gd > 0) {
            freeGiftAmount = gd;
            freeGiftName = normalizeGiftLabel(gm.reward);
            break;
          }
        }
      }
      var freeGiftDisabled = freeGiftAmount === 0;
      var freeGiftPillText = freeGiftDisabled
        ? "Free Gift: Off"
        : "Free Gift at $" + freeGiftAmount.toFixed(0) + " — " + freeGiftName;

      var milestones = rawMilestones
        .filter(function (m) {
          if (freeShipDisabled && isShippingMilestone(m)) return false;
          if (hasExplicitFreeGift && freeGiftDisabled && isGiftMilestone(m)) return false;
          return true;
        })
        .map(function (m) {
          if (!freeShipDisabled && isShippingMilestone(m)) {
            return Object.assign({}, m, { threshold: freeShipAmount });
          }
          return m;
        });
      if (hasExplicitFreeGift && !freeGiftDisabled) {
        var syncedGift = false;
        milestones = milestones.map(function (m) {
          if (!syncedGift && isGiftMilestone(m)) {
            syncedGift = true;
            return Object.assign({}, m, {
              threshold: freeGiftAmount,
              reward: freeGiftName,
              icon: "gift"
            });
          }
          return m;
        });
        if (!syncedGift) {
          milestones.push({
            threshold: freeGiftAmount,
            reward: freeGiftName,
            icon: "gift"
          });
        }
      }
      milestones = milestones.slice(0, 8);

      var sales = Array.isArray(data.sales)
        ? data.sales
            .filter(function (s) {
              return s && typeof s === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      var volumePricing = Array.isArray(data.volumePricing)
        ? data.volumePricing
            .filter(function (v) {
              return v && typeof v === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      var categories = Array.isArray(data.categories)
        ? data.categories
            .filter(function (c) {
              return c && typeof c === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      var concerns = Array.isArray(data.concerns)
        ? data.concerns
            .filter(function (c) {
              return c && typeof c === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      var localConcernsById = Object.create(null);
      concerns.forEach(function (c) {
        if (typeof c.id === "string" && c.id.trim()) {
          localConcernsById[c.id.trim()] = c;
        }
      });

      var productOrder = Array.isArray(data.productOrder)
        ? data.productOrder
            .filter(function (pid) {
              return typeof pid === "string" && pid.trim().length > 0;
            })
            .map(function (pid) {
              return pid.trim();
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      var bundles = Array.isArray(data.bundles)
        ? data.bundles
            .filter(function (b) {
              return b && typeof b === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      var faq = Array.isArray(data.faq)
        ? data.faq
            .filter(function (f) {
              return f && typeof f === "object";
            })
            .slice(0, MAX_FAQ_ITEMS)
        : [];

      var customBox = shop.customBox && typeof shop.customBox === "object" ? shop.customBox : null;
      var validationRules = getValidationRules();
      var liveProducts = Object.keys(catalogState.productsById).map(function (id) {
        return catalogState.productsById[id];
      });
      var hasLoadedProducts = catalogState.loaded || liveProducts.length > 0;
      var configCategoryIds = categories
        .map(function (c) {
          return c && c.id;
        })
        .filter(Boolean);
      if (!configCategoryIds.length) {
        configCategoryIds = Object.keys(catalogState.categories);
      }
      var customBoxIssues =
        customBox && validationRules && typeof validationRules.validateCustomBox === "function"
          ? validationRules.validateCustomBox(
              customBox,
              configCategoryIds,
              hasLoadedProducts ? liveProducts : null,
              { liveDataUnavailable: false }
            )
          : [];
      var customBoxEligibleCount =
        customBox &&
        hasLoadedProducts &&
        validationRules &&
        typeof validationRules.countEligibleCustomBoxProducts === "function"
          ? validationRules.countEligibleCustomBoxProducts(liveProducts, customBox)
          : null;
      var customBoxMinDisplay =
        customBox &&
        customBox.minItems !== null &&
        customBox.minItems !== undefined &&
        String(customBox.minItems).trim() !== "" &&
        isFinite(Number(customBox.minItems))
          ? Number(customBox.minItems)
          : 3;
      var customBoxMaxDisplay =
        customBox &&
        customBox.maxItems !== null &&
        customBox.maxItems !== undefined &&
        String(customBox.maxItems).trim() !== "" &&
        isFinite(Number(customBox.maxItems))
          ? Number(customBox.maxItems)
          : 5;
      var customBoxPctDisplay =
        customBox &&
        customBox.discountPercent !== null &&
        customBox.discountPercent !== undefined &&
        String(customBox.discountPercent).trim() !== "" &&
        isFinite(Number(customBox.discountPercent))
          ? Number(customBox.discountPercent)
          : 0;
      var customBoxHasIssues = customBoxIssues.length > 0;
      var customBoxPillText = customBox
        ? "Custom Box: " +
          customBoxMinDisplay +
          "\u2013" +
          customBoxMaxDisplay +
          " items (" +
          customBoxPctDisplay +
          "% off)" +
          (customBoxEligibleCount !== null ? " \u00b7 " + customBoxEligibleCount + " eligible" : "")
        : "";

      var rawGiftWrap = shop.giftWrap;
      var giftWrap =
        rawGiftWrap && typeof rawGiftWrap === "object" && !Array.isArray(rawGiftWrap)
          ? rawGiftWrap
          : null;
      var giftWrapEnabled = Boolean(giftWrap && giftWrap.enabled === true);
      var giftWrapIssues =
        rawGiftWrap !== undefined &&
        rawGiftWrap !== null &&
        validationRules &&
        typeof validationRules.validateGiftWrap === "function"
          ? validationRules.validateGiftWrap(rawGiftWrap)
          : [];
      var giftWrapErrors = giftWrapIssues.filter(function (issue) {
        return issue && issue.severity === "error";
      });
      var giftWrapWarnings = giftWrapIssues.filter(function (issue) {
        return issue && issue.severity !== "error";
      });
      var rawGiftWrapPrice = giftWrap ? giftWrap.price : null;
      var isGiftWrapPriceBlank =
        rawGiftWrapPrice === null ||
        rawGiftWrapPrice === undefined ||
        (typeof rawGiftWrapPrice === "string" && !rawGiftWrapPrice.trim());
      var parsedGiftWrapPrice =
        !isGiftWrapPriceBlank &&
        typeof rawGiftWrapPrice !== "boolean" &&
        typeof rawGiftWrapPrice !== "object"
          ? Number(rawGiftWrapPrice)
          : NaN;
      var giftWrapPriceValid =
        isFinite(parsedGiftWrapPrice) &&
        parsedGiftWrapPrice >= 0.01 &&
        parsedGiftWrapPrice <= 100;
      var giftWrapPriceStr = giftWrapPriceValid
        ? "+$" + (Math.round(parsedGiftWrapPrice * 100) / 100).toFixed(2)
        : "";
      var giftWrapLabel = safeString(giftWrap && giftWrap.label, "Add gift wrapping");
      var giftWrapDescription = safeString(giftWrap && giftWrap.description, "");
      var giftWrapChecked =
        this.state && typeof this.state.giftWrapChecked === "boolean"
          ? this.state.giftWrapChecked
          : true;
      var giftWrapHasError = giftWrapErrors.length > 0 || (giftWrapEnabled && !giftWrapPriceValid);
      var giftWrapHasWarning = !giftWrapHasError && giftWrapWarnings.length > 0;
      var giftWrapPillClass = "cms-stat-pill";
      var giftWrapPillText = "Gift Wrap: Off";
      if (!giftWrapEnabled) {
        giftWrapPillClass += " is-muted";
      } else if (giftWrapHasError) {
        giftWrapPillClass += " is-warning";
        giftWrapPillText = "Gift Wrap: Needs price";
      } else if (giftWrapHasWarning) {
        giftWrapPillClass += " is-warning";
        giftWrapPillText = "Gift Wrap: " + giftWrapPriceStr;
      } else {
        giftWrapPillClass += " is-accent";
        giftWrapPillText = "Gift Wrap: " + giftWrapPriceStr;
      }

      // Resolve shop.freeGift.options against live catalogState.productsById using cart.js availability rules
      var rawFreeGiftOptions =
        rawFreeGift && typeof rawFreeGift === "object" && Array.isArray(rawFreeGift.options)
          ? rawFreeGift.options.slice(0, MAX_LIST_ITEMS)
          : [];
      var resolvedFreeGiftOptions = rawFreeGiftOptions.reduce(function (acc, rawId) {
        if (typeof rawId !== "string") return acc;
        var optId = rawId.trim();
        if (!optId) return acc;
        var product = Object.prototype.hasOwnProperty.call(catalogState.productsById, optId)
          ? catalogState.productsById[optId]
          : null;
        if (product && typeof product === "object") {
          var isComingSoon = Boolean(product.comingSoon);
          var isOutOfStock = product.inStock === false || product.stock === 0;
          var isAvailable = !isComingSoon && !isOutOfStock;
          var unavailableReason = isComingSoon
            ? "coming-soon"
            : isOutOfStock
              ? "out-of-stock"
              : "";
          var statusBadge = isComingSoon
            ? "Coming soon"
            : isOutOfStock
              ? "Out of stock"
              : "";
          var ingredientsList = Array.isArray(product.ingredients)
            ? product.ingredients
                .slice(0, MAX_INGREDIENTS)
                .map(function (item) {
                  if (typeof item === "string") return item.trim();
                  if (item && typeof item === "object" && typeof item.name === "string") {
                    return item.name.trim();
                  }
                  return "";
                })
                .filter(Boolean)
            : [];
          var allergensList = Array.isArray(product.allergens)
            ? product.allergens
                .slice(0, MAX_ALLERGENS)
                .map(function (a) {
                  return typeof a === "string" ? a.trim() : "";
                })
                .filter(Boolean)
            : [];
          acc.push({
            id: optId,
            name: safeString(product.name, optId),
            available: isAvailable,
            unavailableReason: unavailableReason,
            statusBadge: statusBadge,
            ingredients: ingredientsList,
            ingredientsNote: safeString(product.ingredientsNote, ""),
            allergens: allergensList,
            missing: false
          });
        } else {
          acc.push({
            id: optId,
            name: hasLoadedProducts ? "Missing product (" + optId + ")" : optId,
            available: false,
            unavailableReason: hasLoadedProducts ? "missing" : "loading",
            statusBadge: hasLoadedProducts ? "Missing" : "Loading",
            ingredients: [],
            ingredientsNote: "",
            allergens: [],
            missing: hasLoadedProducts
          });
        }
        return acc;
      }, []);

      var availableFreeGiftOptions = resolvedFreeGiftOptions.filter(function (o) {
        return o.available;
      });
      var unavailableFreeGiftOptions = hasLoadedProducts
        ? resolvedFreeGiftOptions.filter(function (o) {
            return !o.available;
          })
        : [];
      var freeGiftHasIssues = !freeGiftDisabled && unavailableFreeGiftOptions.length > 0;

      var stateSelectedGiftId =
        this.state && typeof this.state.selectedFreeGiftId === "string"
          ? this.state.selectedFreeGiftId
          : null;
      var activeFreeGiftOption = null;
      if (resolvedFreeGiftOptions.length > 0) {
        if (stateSelectedGiftId) {
          for (var sgi = 0; sgi < resolvedFreeGiftOptions.length; sgi++) {
            if (resolvedFreeGiftOptions[sgi].id === stateSelectedGiftId) {
              activeFreeGiftOption = resolvedFreeGiftOptions[sgi];
              break;
            }
          }
        }
        if (!activeFreeGiftOption) {
          activeFreeGiftOption =
            availableFreeGiftOptions.length > 0
              ? availableFreeGiftOptions[0]
              : resolvedFreeGiftOptions[0];
        }
      }
      var freeGiftIngredientsOpen =
        this.state && typeof this.state.freeGiftIngredientsOpen === "boolean"
          ? this.state.freeGiftIngredientsOpen
          : true;
      var activeGiftIngredientsText =
        activeFreeGiftOption && activeFreeGiftOption.ingredients.length > 0
          ? activeFreeGiftOption.ingredients.join(", ")
          : "";
      var activeGiftIngredientsNote =
        activeFreeGiftOption && activeFreeGiftOption.ingredientsNote
          ? activeFreeGiftOption.ingredientsNote
          : "";
      var freeGiftPillClass = "cms-stat-pill";
      if (freeGiftDisabled) {
        freeGiftPillClass += " is-muted";
      } else if (freeGiftHasIssues) {
        freeGiftPillClass += " is-warning";
      }

      return renderPreviewShell(
        this,
        "Shop & Catalog Settings Preview",
        h(
          "div",
          { className: "cms-singleton-preview" },
          // Shop Summary
          renderSectionCard(
            { eyebrow: "Storefront Header & Cart Bar", title: shopName },
            h(
              "div",
              { className: "cms-stat-row" },
              h(
                "span",
                { className: "cms-stat-pill" },
                renderStarsNode(shopRating),
                shopRating.toFixed(1) + " (" + reviewCount + " reviews)"
              ),
              shopSalesCount > 0
                ? h(
                    "span",
                    { className: "cms-stat-pill cms-etsy-sales-pill" },
                    shopSalesCount + "+ orders"
                  )
                : null,
              safeEtsyShopUrl
                ? h(
                    "a",
                    {
                      className: "cms-stat-pill cms-etsy-link",
                      href: safeEtsyShopUrl,
                      onClick: preventLinkClick
                    },
                    "Etsy: " + safeEtsyShopUrl
                  )
                : null,
              h(
                "span",
                { className: "cms-stat-pill" + (freeShipDisabled ? " is-muted" : "") },
                freeShipPillText
              ),
              h(
                "span",
                { className: freeGiftPillClass },
                freeGiftPillText
              ),
              customBox
                ? h(
                    "span",
                    {
                      className: "cms-stat-pill" + (customBoxHasIssues ? " is-warning" : "")
                    },
                    customBoxPillText
                  )
                : null,
              h("span", { className: giftWrapPillClass }, giftWrapPillText)
            ),
            customBoxHasIssues
              ? h(
                  "div",
                  { className: "cms-custom-box-alert", role: "alert" },
                  h(
                    "div",
                    { className: "cms-custom-box-alert-title" },
                    "Build-Your-Own Box needs attention" +
                      (customBoxEligibleCount !== null
                        ? " (" +
                          customBoxEligibleCount +
                          " eligible in-stock " +
                          (customBoxEligibleCount === 1 ? "product" : "products") +
                          ")"
                        : "")
                  ),
                  h(
                    "ul",
                    { className: "cms-custom-box-alert-list" },
                    customBoxIssues.map(function (issue, idx) {
                      return h(
                        "li",
                        { key: issue.ruleId || idx },
                        issue.message + (issue.fix ? " " + issue.fix : "")
                      );
                    })
                  )
                )
              : null,
            giftWrapEnabled
              ? h(
                  "div",
                  { className: "cms-gift-wrap-card" },
                  h("div", { className: "cms-gift-wrap-eyebrow" }, "Cart Drawer Gift Wrap Preview"),
                  h(
                    "label",
                    { className: "cms-gift-wrap-row" },
                    h("input", {
                      type: "checkbox",
                      className: "cms-gift-wrap-checkbox",
                      checked: giftWrapChecked,
                      onChange: function (e) {
                        self.setState({ giftWrapChecked: Boolean(e && e.target && e.target.checked) });
                      }
                    }),
                    h(
                      "span",
                      { className: "cms-gift-wrap-content" },
                      h(
                        "span",
                        { className: "cms-gift-wrap-head" },
                        h("span", { className: "cms-gift-wrap-label" }, giftWrapLabel),
                        h(
                          "span",
                          {
                            className:
                              "cms-gift-wrap-price" + (giftWrapHasError ? " is-invalid" : "")
                          },
                          giftWrapPriceValid ? giftWrapPriceStr : "Price required"
                        )
                      ),
                      giftWrapDescription
                        ? h("span", { className: "cms-gift-wrap-desc" }, giftWrapDescription)
                        : null
                    )
                  ),
                  giftWrapIssues.length > 0
                    ? h(
                        "div",
                        {
                          className:
                            "cms-gift-wrap-alert" + (giftWrapHasError ? " is-error" : ""),
                          role: "alert"
                        },
                        h(
                          "div",
                          { className: "cms-gift-wrap-alert-title" },
                          giftWrapHasError
                            ? "Gift wrap needs attention before saving"
                            : "Gift wrap notice"
                        ),
                        h(
                          "ul",
                          { className: "cms-gift-wrap-alert-list" },
                          giftWrapIssues.map(function (issue, idx) {
                            return h(
                              "li",
                              { key: issue.ruleId || idx },
                              issue.message + (issue.fix ? " " + issue.fix : "")
                            );
                          })
                        )
                      )
                    : h(
                        "p",
                        { className: "cms-gift-wrap-status" },
                        giftWrapChecked
                          ? "Paid gift wrap active \u00b7 Positive price verified ($0.01\u2013$100.00)"
                          : "Paid gift wrap unchecked \u00b7 Option remains available in cart drawer"
                      )
                )
              : null,
            milestones.length > 0
              ? h(
                  "div",
                  { className: "cms-milestone-list" },
                  milestones.map(function (m, idx) {
                    var thresh = Number(m.threshold);
                    var threshStr =
                      isFinite(thresh) && thresh >= 0 ? "$" + thresh.toFixed(0) : "$0";
                    return h(
                      "div",
                      { className: "cms-milestone-item", key: idx },
                      h("strong", null, threshStr + "+"),
                      " — " + safeString(m.reward, "Reward")
                    );
                  })
                )
              : null,
            !freeGiftDisabled
              ? h(
                  "div",
                  { className: "cms-free-gift-card" },
                  h("div", { className: "cms-free-gift-eyebrow" }, "Cart Drawer Free Gift Preview"),
                  h(
                    "div",
                    { className: "cms-free-gift-head" },
                    h(
                      "div",
                      { className: "cms-free-gift-title-wrap" },
                      h(
                        "span",
                        { className: "cms-free-gift-icon", "aria-hidden": "true" },
                        h(
                          "svg",
                          {
                            width: "18",
                            height: "18",
                            viewBox: "0 0 24 24",
                            fill: "none",
                            stroke: "currentColor",
                            strokeWidth: "1.8",
                            strokeLinecap: "round",
                            strokeLinejoin: "round"
                          },
                          h("polyline", { points: "20 12 20 22 4 22 4 12" }),
                          h("rect", { x: "2", y: "7", width: "20", height: "5" }),
                          h("line", { x1: "12", y1: "22", x2: "12", y2: "7" }),
                          h("path", { d: "M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z" }),
                          h("path", { d: "M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z" })
                        )
                      ),
                      h("span", { className: "cms-free-gift-title" }, freeGiftName)
                    ),
                    h("span", { className: "cms-free-gift-badge" }, "Free")
                  ),
                  resolvedFreeGiftOptions.length > 0
                    ? h(
                        "div",
                        { className: "cms-free-gift-selector" },
                        h(
                          "span",
                          { className: "cms-free-gift-label" },
                          "Choose free salve formula"
                        ),
                        h(
                          "div",
                          {
                            className: "cms-free-gift-chips",
                            role: "group",
                            "aria-label": "Choose free salve formula"
                          },
                          resolvedFreeGiftOptions.map(function (opt, idx) {
                            var isSelected =
                              activeFreeGiftOption && activeFreeGiftOption.id === opt.id;
                            var isUnavailable = hasLoadedProducts && !opt.available;
                            var chipClass =
                              "cms-free-gift-chip" +
                              (isSelected ? " is-active" : "") +
                              (isUnavailable ? " is-unavailable" : "");
                            return h(
                              "button",
                              {
                                type: "button",
                                key: opt.id + "-" + idx,
                                className: chipClass,
                                "aria-pressed": isSelected ? "true" : "false",
                                onClick: function () {
                                  self.setState({ selectedFreeGiftId: opt.id });
                                }
                              },
                              h("span", { className: "cms-free-gift-chip-name" }, opt.name),
                              isUnavailable && opt.statusBadge
                                ? h(
                                    "span",
                                    { className: "cms-free-gift-chip-badge" },
                                    opt.statusBadge
                                  )
                                : null
                            );
                          })
                        ),
                        activeFreeGiftOption && activeFreeGiftOption.allergens.length > 0
                          ? h(
                              "div",
                              { className: "cms-free-gift-allergens" },
                              activeFreeGiftOption.allergens.map(function (code, aIdx) {
                                return h(
                                  "span",
                                  {
                                    className: "cms-free-gift-allergen",
                                    key: code + "-" + aIdx
                                  },
                                  resolveFreeGiftAllergenLabel(code)
                                );
                              })
                            )
                          : null,
                        activeFreeGiftOption &&
                          (activeGiftIngredientsText || activeGiftIngredientsNote)
                          ? h(
                              "div",
                              { className: "cms-free-gift-ingredients" },
                              h(
                                "button",
                                {
                                  type: "button",
                                  className: "cms-free-gift-ingredients-toggle",
                                  "aria-expanded": freeGiftIngredientsOpen ? "true" : "false",
                                  onClick: function () {
                                    self.setState({
                                      freeGiftIngredientsOpen: !freeGiftIngredientsOpen
                                    });
                                  }
                                },
                                h("span", null, "Ingredients"),
                                h(
                                  "span",
                                  {
                                    className:
                                      "cms-free-gift-ingredients-chevron" +
                                      (freeGiftIngredientsOpen ? " is-open" : ""),
                                    "aria-hidden": "true"
                                  },
                                  "\u25be"
                                )
                              ),
                              freeGiftIngredientsOpen
                                ? h(
                                    "div",
                                    { className: "cms-free-gift-ingredients-body" },
                                    activeGiftIngredientsText
                                      ? h(
                                          "p",
                                          { className: "cms-free-gift-ingredients-copy" },
                                          activeGiftIngredientsText
                                        )
                                      : null,
                                    activeGiftIngredientsNote
                                      ? h(
                                          "p",
                                          { className: "cms-free-gift-ingredients-note" },
                                          activeGiftIngredientsNote
                                        )
                                      : null
                                  )
                                : null
                            )
                          : null,
                        unavailableFreeGiftOptions.length > 0
                          ? h(
                              "div",
                              { className: "cms-free-gift-alert", role: "alert" },
                              h(
                                "div",
                                { className: "cms-free-gift-alert-title" },
                                availableFreeGiftOptions.length === 0
                                  ? "All configured free gift options are hidden from shoppers"
                                  : unavailableFreeGiftOptions.length === 1
                                    ? "1 free gift option is hidden from shoppers"
                                    : unavailableFreeGiftOptions.length +
                                      " free gift options are hidden from shoppers"
                              ),
                              h(
                                "p",
                                { className: "cms-free-gift-alert-copy" },
                                "The live cart drawer automatically hides out-of-stock, coming-soon, and missing products:"
                              ),
                              h(
                                "ul",
                                { className: "cms-free-gift-alert-list" },
                                unavailableFreeGiftOptions.map(function (opt, uIdx) {
                                  var reasonText =
                                    opt.unavailableReason === "coming-soon"
                                      ? "marked Coming soon"
                                      : opt.unavailableReason === "out-of-stock"
                                        ? "out of stock"
                                        : "not found in the product catalog";
                                  return h(
                                    "li",
                                    { key: opt.id + "-" + uIdx },
                                    opt.name + " \u2014 " + reasonText
                                  );
                                })
                              )
                            )
                          : null,
                        hasLoadedProducts
                          ? h(
                              "p",
                              {
                                className:
                                  "cms-free-gift-status" +
                                  (unavailableFreeGiftOptions.length > 0 ? " is-warning" : "")
                              },
                              availableFreeGiftOptions.length +
                                " of " +
                                resolvedFreeGiftOptions.length +
                                " configured " +
                                (resolvedFreeGiftOptions.length === 1 ? "formula" : "formulas") +
                                " in stock for shoppers"
                            )
                          : h(
                              "p",
                              { className: "cms-free-gift-status" },
                              resolvedFreeGiftOptions.length +
                                " configured " +
                                (resolvedFreeGiftOptions.length === 1 ? "formula" : "formulas")
                            )
                      )
                    : h(
                        "p",
                        { className: "cms-free-gift-empty" },
                        "Added to your order at checkout. Pick products under Free gift options to let shoppers choose a formula in the cart drawer."
                      )
                )
              : null
          ),

          // Active Sales & Volume Pricing
          renderSectionCard(
            { eyebrow: "Promotions & Multi-Buy", subtitle: "Category Sales (" + sales.length + ")" },
            sales.length > 0
              ? h(
                  "div",
                  { className: "cms-chip-list" },
                  sales.map(function (s, idx) {
                    var pct = Math.max(0, Math.min(99, Number(s.percentOff) || 0));
                    return h(
                      "span",
                      { className: "cms-badge-sale-chip", key: idx },
                      safeString(s.label, pct + "% Off") +
                        " · " +
                        resolveCategoryLabel(s.category) +
                        " (" +
                        pct +
                        "% off)"
                    );
                  })
                )
              : h(
                  "p",
                  { className: "cms-muted-note" },
                  "No active category-wide sales configured."
                ),
            volumePricing.length > 0
              ? h(
                  "div",
                  { className: "cms-subblock" },
                  h("h4", { className: "cms-pdp-heading" }, "Volume Pricing"),
                  h(
                    "div",
                    { className: "cms-chip-list" },
                    volumePricing.map(function (v, idx) {
                      var enabled = v.enabled !== false;
                      var dealName = safeString(v.name, "Multi-Buy");
                      var dealLabel = safeString(v.label, "");
                      var catLabel = resolveCategoryLabel(v.category);
                      var variant = safeString(v.qualifyingVariant, "");
                      var minQty = parseInt(v.minQuantity, 10);
                      var minQtyStr = isFinite(minQty) && minQty > 0 ? minQty + "+" : "";
                      var unitPriceNum = Number(v.unitPrice);
                      var unitPriceStr =
                        isFinite(unitPriceNum) && unitPriceNum > 0
                          ? "$" + unitPriceNum.toFixed(2)
                          : "";
                      var detailParts = [catLabel];
                      if (variant) detailParts.push(variant);
                      if (minQtyStr && unitPriceStr) {
                        detailParts.push(minQtyStr + " @ " + unitPriceStr + " ea");
                      } else if (minQtyStr) {
                        detailParts.push("Min " + minQtyStr);
                      } else if (unitPriceStr) {
                        detailParts.push(unitPriceStr + " ea");
                      }
                      return h(
                        "span",
                        {
                          className: "cms-stat-pill" + (enabled ? "" : " is-muted"),
                          key: idx
                        },
                        dealName +
                          (dealLabel ? ": " + dealLabel : "") +
                          " · " +
                          detailParts.join(" · ") +
                          (enabled ? "" : " (Paused)")
                      );
                    })
                  )
                )
              : null
          ),

          // Categories & Concerns
          renderSectionCard(
            { eyebrow: "Shop Filter Chips", subtitle: "Categories (" + categories.length + ")" },
            h(
              "div",
              { className: "cms-chip-list" },
              categories.map(function (c, idx) {
                return h(
                  "span",
                  { className: "cms-filter-chip", key: idx },
                  safeString(c.label, safeString(c.id, "Category"))
                );
              })
            ),
            concerns.length > 0
              ? h(
                  "div",
                  { className: "cms-subblock" },
                  h("h4", { className: "cms-pdp-heading" }, "Shop by Vibe / Concern"),
                  h(
                    "div",
                    { className: "cms-chip-list" },
                    concerns.map(function (c, idx) {
                      var icon = safeString(c.icon);
                      var label = safeString(c.name, safeString(c.id, "Concern"));
                      return h(
                        "span",
                        { className: "cms-filter-chip", key: idx },
                        (icon ? icon + " " : "") + label
                      );
                    })
                  )
                )
              : null
          ),

          // Gift Sets / Bundles
          bundles.length > 0
            ? renderSectionCard(
                { eyebrow: "Curated Gift Sets", subtitle: "Bundles (" + bundles.length + ")" },
                h(
                  "div",
                  { className: "cms-card-grid" },
                  bundles.map(function (b, idx) {
                    var bundlePricing = computeBundlePreviewPrice(b);
                    var priceStr =
                      bundlePricing && bundlePricing.price !== null
                        ? "$" + bundlePricing.price.toFixed(2)
                        : "";
                    var savingsPercent =
                      bundlePricing && bundlePricing.savingsPercent > 0
                        ? bundlePricing.savingsPercent
                        : 0;
                    var prodCount = Array.isArray(b.productIds) ? b.productIds.length : 0;
                    var bundleConcerns = Array.isArray(b.concerns)
                      ? b.concerns
                          .filter(function (cid) {
                            return typeof cid === "string" && cid.trim().length > 0;
                          })
                          .slice(0, MAX_TAG_PILLS)
                      : [];
                    return h(
                      "div",
                      { className: "cms-mini-card", key: idx },
                      h(
                        "div",
                        { className: "cms-mini-card-head" },
                        h("strong", null, safeString(b.name, "Untitled Bundle")),
                        priceStr ? h("span", { className: "price" }, priceStr) : null
                      ),
                      h(
                        "div",
                        { className: "cms-mini-card-meta" },
                        prodCount +
                          (prodCount === 1 ? " item" : " items") +
                          (savingsPercent > 0 ? " · Save " + savingsPercent + "%" : "")
                      ),
                      safeString(b.blurb)
                        ? h("p", { className: "cms-mini-card-copy" }, safeString(b.blurb))
                        : null,
                      bundleConcerns.length > 0
                        ? h(
                            "div",
                            { className: "cms-chip-list cms-bundle-concerns" },
                            bundleConcerns.map(function (cid, cIdx) {
                              return h(
                                "span",
                                {
                                  className: "cms-filter-chip cms-vibe-chip",
                                  key: cid.trim() + "-" + cIdx
                                },
                                formatConcernLabel(cid, localConcernsById)
                              );
                            })
                          )
                        : null
                    );
                  })
                )
              )
            : null,

          // Product Display Order
          productOrder.length > 0
            ? renderSectionCard(
                {
                  eyebrow: "Catalog Merchandising",
                  subtitle: "Product Display Order (" + productOrder.length + ")"
                },
                h(
                  "ol",
                  { className: "cms-product-order-list" },
                  productOrder.map(function (pid, idx) {
                    var linkedProduct = resolveProductById(pid);
                    var displayName =
                      linkedProduct && typeof linkedProduct.name === "string" && linkedProduct.name.trim()
                        ? linkedProduct.name.trim()
                        : hasLoadedProducts
                          ? "Missing product (" + pid + ")"
                          : pid;
                    return h(
                      "li",
                      { className: "cms-product-order-item", key: pid + "-" + idx },
                      h("span", { className: "cms-product-order-index" }, String(idx + 1) + "."),
                      h("span", { className: "cms-product-order-name" }, displayName)
                    );
                  })
                )
              )
            : null,

          // FAQ Preview
          faq.length > 0
            ? renderSectionCard(
                { eyebrow: "Help & Policies", subtitle: "FAQ (" + faq.length + ")" },
                h(
                  "div",
                  { className: "cms-faq-list" },
                  faq.map(function (item, idx) {
                    var faqCategory = safeString(item.category, "General");
                    return h(
                      "details",
                      { className: "cms-faq-item", key: idx },
                      h(
                        "summary",
                        { className: "cms-faq-summary" },
                        h(
                          "span",
                          { className: "cms-faq-question" },
                          safeString(item.question, "Untitled Question")
                        ),
                        h("span", { className: "cms-faq-category-pill" }, faqCategory)
                      ),
                      h(
                        "div",
                        { className: "cms-faq-answer" },
                        renderFaqAnswerBlocks(item.answer, "faq-" + idx)
                      )
                    );
                  })
                )
              )
            : null
        )
      );
    }
  });

  // =========================================================================
  // 4. EventsPreview (assets/data/events.json)
  // =========================================================================

  function classifyPreviewWorkshopTicket(ev) {
    return sharedWorkshopUtils.classifyWorkshopTicket(ev, {
      useCms: true,
      lowStock: LOW_STOCK_THRESHOLD,
      safeUrl: sanitizeLinkUrl
    });
  }

  function diagnosePreviewWorkshopTicket(ev) {
    if (!ev || typeof ev !== "object") return null;
    var priceGiven =
      typeof ev.price === "number" || (typeof ev.price === "string" && ev.price.trim() !== "");
    var priceNum = Number(ev.price);
    var validPrice = priceGiven && isFinite(priceNum) && priceNum > 0;

    var spotsGiven = sharedWorkshopUtils.workshopSpotsGiven(ev.spots);
    var spotsNum = Number(ev.spots);
    var validSpots =
      spotsGiven && isFinite(spotsNum) && Number.isInteger(spotsNum) && spotsNum >= 0;

    var rawUrl = typeof ev.ticketUrl === "string" ? ev.ticketUrl.trim() : "";
    var hasUrl = rawUrl !== "";
    var safeUrl = hasUrl ? sanitizeLinkUrl(rawUrl) : "";

    var errorParts = [];
    if (priceGiven && !validPrice) {
      errorParts.push(
        "Ticket price must be greater than 0 to enable on-site checkout. Enter a positive price or leave it blank."
      );
    }
    if (spotsGiven && !validSpots) {
      errorParts.push(
        "Tickets available must be a whole number 0 or greater to enable on-site checkout. Fix the count or leave it blank."
      );
    }
    if (hasUrl && !safeUrl) {
      errorParts.push(
        "Outside ticket link uses an unsupported URL scheme and is ignored on the storefront. Use an https:// link or clear it to sell on site."
      );
    }
    if (errorParts.length > 0) {
      return {
        severity: "error",
        text: "Editor note: " + errorParts.join(" ")
      };
    }

    if (hasUrl && safeUrl && validSpots) {
      return {
        severity: "warning",
        text: "Editor note: Outside ticket link overrides Tickets available, so on-site checkout is disabled. Clear Outside ticket link to sell on site, or clear Tickets available for external sales."
      };
    }

    if (!hasUrl && validPrice && !spotsGiven) {
      return {
        severity: "warning",
        text: "Editor note: On-site checkout is inactive because Tickets available is missing. Fill in Tickets available to enable on-site sales, or add an Outside ticket link."
      };
    }

    if (!hasUrl && !priceGiven && validSpots) {
      return {
        severity: "warning",
        text: "Editor note: On-site checkout is inactive because Ticket price is missing. Fill in Ticket price ($) to enable on-site sales."
      };
    }

    return null;
  }

  function formatPreviewEventStartTime(isoDate) {
    var m = /T(\d{2}):(\d{2})/.exec(String(isoDate || ""));
    if (!m) return "";
    var hour = parseInt(m[1], 10);
    var minute = m[2];
    if (isNaN(hour)) return "";
    var suffix = hour >= 12 ? "pm" : "am";
    var display = hour % 12;
    if (display === 0) display = 12;
    return display + (minute === "00" ? "" : ":" + minute) + suffix;
  }

  function formatPreviewEventDateLabel(ev) {
    var startDate = safeString(ev && ev.date);
    var endDate = safeString(ev && ev.endDate);
    var rawDateLabel = safeString(ev && ev.dateLabel);
    if (rawDateLabel) {
      if (/\d\s*(?:am|pm)/i.test(rawDateLabel)) return rawDateLabel;
      var startTime = formatPreviewEventStartTime(startDate);
      return startTime ? rawDateLabel + " · from " + startTime : rawDateLabel;
    }
    if (startDate) {
      return endDate && endDate !== startDate ? startDate + " – " + endDate : startDate;
    }
    return "Date TBD";
  }

  function renderEventCard(ev, idx, kind, getAsset) {
    var emoji = safeString(ev.emoji);
    var name = safeString(ev.name, "Untitled Event");
    var dateLabel = formatPreviewEventDateLabel(ev);
    var typeLabel = safeString(ev.type, kind === "workshop" ? "Workshop" : "Market");
    var venue = safeString(ev.venue);
    var location = safeString(ev.location);
    var address = safeString(ev.address);
    var zip = safeString(ev.zip);
    var includeZip = Boolean(zip && location.indexOf(zip) === -1 && address.indexOf(zip) === -1);
    var locationWithZip = location ? (includeZip ? location + " " + zip : location) : "";
    var placeParts = [venue, locationWithZip].filter(Boolean);
    if (!locationWithZip && includeZip && !address) {
      placeParts.push(zip);
    }
    var addressWithZip = address ? (!locationWithZip && includeZip ? address + " " + zip : address) : "";
    var placeText =
      placeParts.join(" · ") +
      (addressWithZip ? (placeParts.length > 0 ? " (" + addressWithZip + ")" : addressWithZip) : "");
    var note = safeString(ev.note);
    var goodToKnow = safeString(ev.goodToKnow);
    var includes = Array.isArray(ev.includes)
      ? ev.includes
          .filter(function (x) {
            return typeof x === "string" && x.trim();
          })
          .slice(0, 12)
      : [];

    var rawImage = safeString(ev.image);
    var safeSeoImageUrl = rawImage ? resolveAssetUrl(getAsset, rawImage) : "";
    var hasValidSeoImage = Boolean(safeSeoImageUrl && safeSeoImageUrl !== PLACEHOLDER_IMAGE);
    var imageAlt = safeString(ev.imageAlt);
    var seoImageNoteEl = hasValidSeoImage
      ? h(
          "p",
          { className: "cms-event-seo-note" },
          "Google Search image attached · Not shown on live card" +
            (imageAlt ? " · Alt: " + imageAlt : "")
        )
      : null;

    var ticket = kind === "workshop" ? classifyPreviewWorkshopTicket(ev) : null;
    var priceBadgeText = ticket
      ? ticket.priceText
      : (function () {
          var p = Number(ev.price);
          return isFinite(p) && p > 0 ? "$" + p.toFixed(0) : "";
        })();

    var ticketNoticeEl = null;
    var ticketCtaEl = null;
    var ticketDiagnosticEl = null;
    if (kind === "workshop") {
      if (ticket.state === "sold-out") {
        ticketNoticeEl = h("p", { className: "cms-event-spots is-sold-out" }, "Sold out");
        ticketCtaEl = h(
          "span",
          {
            className: "btn btn-primary btn-sm cms-preview-inert-btn is-disabled",
            "aria-disabled": "true"
          },
          "Sold Out"
        );
      } else if (ticket.state === "low-stock") {
        ticketNoticeEl = h(
          "p",
          { className: "cms-event-spots is-low-stock" },
          "Only " + ticket.left + (ticket.left === 1 ? " spot" : " spots") + " left"
        );
        ticketCtaEl = h(
          "span",
          { className: "btn btn-primary btn-sm cms-preview-inert-btn" },
          "Buy Tickets — " + ticket.priceText
        );
      } else if (ticket.state === "available") {
        ticketNoticeEl =
          ticket.left !== null
            ? h("p", { className: "cms-event-spots" }, ticket.left + " spots available")
            : null;
        ticketCtaEl = h(
          "span",
          { className: "btn btn-primary btn-sm cms-preview-inert-btn" },
          "Buy Tickets — " + ticket.priceText
        );
      } else if (ticket.state === "external") {
        ticketCtaEl = h(
          "span",
          { className: "btn btn-primary btn-sm cms-preview-inert-btn" },
          ticket.priceText ? "Get Tickets — " + ticket.priceText : "Get Tickets"
        );
      } else {
        ticketNoticeEl = h("p", { className: "cms-event-spots" }, "Tickets coming soon");
      }

      var ticketDiag = diagnosePreviewWorkshopTicket(ev);
      if (ticketDiag) {
        ticketDiagnosticEl = h(
          "div",
          {
            className:
              "cms-event-ticket-diagnostic" + (ticketDiag.severity === "error" ? " is-error" : ""),
            role: ticketDiag.severity === "error" ? "alert" : "status"
          },
          ticketDiag.text
        );
      }
    } else if (kind === "upcoming" && sanitizeLinkUrl(ev.url)) {
      ticketCtaEl = h(
        "span",
        { className: "btn btn-primary btn-sm cms-preview-inert-btn" },
        "More Info / RSVP"
      );
    }

    return h(
      "article",
      { className: "cms-event-card" + (kind === "past" ? " is-past" : ""), key: idx },
      h(
        "div",
        { className: "cms-event-top" },
        h("span", { className: "cms-journal-tag" }, typeLabel),
        priceBadgeText ? h("span", { className: "price" }, priceBadgeText) : null
      ),
      h("h4", { className: "cms-event-name" }, (kind !== "past" && emoji ? emoji + " " : "") + name),
      h("div", { className: "cms-event-date" }, dateLabel),
      placeText ? h("div", { className: "cms-event-place" }, placeText) : null,
      note ? h("p", { className: "cms-mini-card-copy" }, note) : null,
      includes.length > 0
        ? h(
            "ul",
            { className: "cms-event-includes" },
            includes.map(function (inc, i) {
              return h("li", { key: i }, inc.trim());
            })
          )
        : null,
      goodToKnow ? h("p", { className: "cms-muted-note" }, goodToKnow) : null,
      ticketNoticeEl,
      ticketCtaEl,
      ticketDiagnosticEl,
      seoImageNoteEl
    );
  }

  var EventsPreview = createPreviewClass({
    render: function () {
      var data = resolveEntryData(this.props);
      var getAsset = this.props && this.props.getAsset;

      var upcoming = Array.isArray(data.upcoming)
        ? data.upcoming
            .filter(function (e) {
              return e && typeof e === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];
      var workshops = Array.isArray(data.workshops)
        ? data.workshops
            .filter(function (e) {
              return e && typeof e === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];
      var past = Array.isArray(data.past)
        ? data.past
            .filter(function (e) {
              return e && typeof e === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      return renderPreviewShell(
        this,
        "Markets & Pop-Ups Preview",
        h(
          "div",
          { className: "cms-singleton-preview" },
          renderSectionCard(
            {
              eyebrow: "Events Calendar",
              title: "Upcoming Markets & Pop-Ups (" + upcoming.length + ")"
            },
            upcoming.length > 0
              ? h(
                  "div",
                  { className: "cms-card-grid" },
                  upcoming.map(function (ev, idx) {
                    return renderEventCard(ev, idx, "upcoming", getAsset);
                  })
                )
              : h(
                  "p",
                  { className: "cms-muted-note" },
                  "No upcoming markets listed right now — shoppers will see the follow-for-dates notice."
                )
          ),

          workshops.length > 0
            ? renderSectionCard(
                {
                  eyebrow: "After Dark & Gatherings",
                  subtitle: "Workshops (" + workshops.length + ")"
                },
                h(
                  "div",
                  { className: "cms-card-grid" },
                  workshops.map(function (ev, idx) {
                    return renderEventCard(ev, idx, "workshop", getAsset);
                  })
                )
              )
            : null,

          past.length > 0
            ? renderSectionCard(
                { eyebrow: "Archive", subtitle: "Past Events (" + past.length + ")" },
                h(
                  "div",
                  { className: "cms-card-grid" },
                  past.slice(0, 12).map(function (ev, idx) {
                    return renderEventCard(ev, idx, "past", getAsset);
                  })
                ),
                past.length > 12
                  ? h(
                      "p",
                      { className: "cms-event-archive-note" },
                      "+" +
                        (past.length - 12) +
                        " more past " +
                        (past.length - 12 === 1 ? "event" : "events") +
                        " in archive · Live Events page displays the 3 most recent in a carousel"
                    )
                  : null
              )
            : null
        )
      );
    }
  });

  // =========================================================================
  // 5. ReviewsPreview (assets/data/site-reviews.json)
  // =========================================================================

  var ReviewsPreview = createPreviewClass({
    subscribeCatalog: true,

    render: function () {
      var self = this;
      var data = resolveEntryData(this.props);

      var reviews = Array.isArray(data.reviews)
        ? data.reviews
            .filter(function (r) {
              return r && typeof r === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      var sum = 0;
      reviews.forEach(function (r) {
        sum += clampRating(r.rating);
      });
      var avg = reviews.length > 0 ? sum / reviews.length : 5;

      return renderPreviewShell(
        this,
        "Customer Reviews Preview",
        h(
          "div",
          { className: "cms-singleton-preview" },
          renderSectionCard(
            { eyebrow: "Social Proof", title: "What Y'all Are Saying" },
            h(
              "div",
              { className: "cms-stat-row" },
              h(
                "span",
                { className: "cms-stat-pill" },
                renderStarsNode(avg),
                avg.toFixed(1) +
                  " average across " +
                  reviews.length +
                  (reviews.length === 1 ? " review" : " reviews")
              )
            ),
            reviews.length > 0
              ? h(
                  "div",
                  { className: "cms-card-grid" },
                  reviews.map(function (r, idx) {
                    var reviewer = safeString(r.name, "Anonymous");
                    var text = safeString(r.text, "");
                    var dateStr = safeString(r.date);
                    var ownerReply = safeString(r.ownerReply);
                    var prodId = safeString(r.productId);
                    var linkedProd = prodId ? resolveProductById(prodId) : null;
                    var prodLabel =
                      linkedProd && typeof linkedProd.name === "string" ? linkedProd.name : prodId;
                    var isVerified = Boolean(safeString(r.orderRef)) || r.verifiedBuyer === true;

                    return h(
                      "article",
                      { className: "cms-review-card", key: idx },
                      h(
                        "div",
                        { className: "cms-review-head" },
                        renderStarsNode(r.rating),
                        isVerified
                          ? h("span", { className: "cms-journal-tag" }, "Verified Buyer")
                          : null,
                        r.featured
                          ? h("span", { className: "cms-badge-sale-chip" }, "Featured")
                          : null
                      ),
                      h("p", { className: "cms-review-quote" }, "“" + text + "”"),
                      Array.isArray(r.photos) && r.photos.length > 0
                        ? h(
                            "div",
                            {
                              className: "cms-review-photos",
                              style: {
                                display: "flex",
                                flexWrap: "wrap",
                                gap: "8px",
                                margin: "8px 0"
                              }
                            },
                            r.photos.slice(0, 3).map(function (item, pIdx) {
                              var src =
                                typeof item === "string"
                                  ? item.trim()
                                  : item && typeof item === "object"
                                    ? safeString(item.photo || item.src || item.image)
                                    : "";
                              if (!src) return null;
                              var alt =
                                item && typeof item === "object"
                                  ? safeString(item.alt, "Customer review photo " + (pIdx + 1))
                                  : "Customer review photo " + (pIdx + 1);
                              return h("img", {
                                key: pIdx,
                                src: resolveAssetUrl(self.props && self.props.getAsset, src),
                                alt: alt,
                                style: {
                                  width: "56px",
                                  height: "56px",
                                  objectFit: "cover",
                                  borderRadius: "6px"
                                }
                              });
                            })
                          )
                        : null,
                      h(
                        "div",
                        { className: "cms-review-meta" },
                        h("strong", null, reviewer),
                        prodLabel ? " · " + prodLabel : "",
                        dateStr ? " · " + dateStr : ""
                      ),
                      ownerReply
                        ? h(
                            "div",
                            { className: "cms-owner-reply" },
                            h("strong", null, "Savanna replied: "),
                            ownerReply
                          )
                        : null
                    );
                  })
                )
              : h("p", { className: "cms-muted-note" }, "No customer reviews added yet.")
          )
        )
      );
    }
  });

  // =========================================================================
  // 6. ContentPreview (assets/data/content.json)
  // =========================================================================

  var CONTENT_SECTIONS = [
    { id: "site", label: "Site" },
    { id: "home", label: "Home" },
    { id: "about", label: "About" },
    { id: "shop", label: "Shop" },
    { id: "events", label: "Events" },
    { id: "orders", label: "Orders" },
    { id: "contact", label: "Contact" },
    { id: "faq", label: "FAQ" },
    { id: "journal", label: "Journal" },
    { id: "search", label: "Search" },
    { id: "legal", label: "Legal" }
  ];

  var SITE_FLAG_GROUPS = [
    {
      title: "Shop & Catalog",
      flags: [
        { key: "enableApothecaryQuiz", label: "Product Quiz", defaultOn: true },
        { key: "enableCustomBoxBuilder", label: "Custom Box Builder", defaultOn: true },
        { key: "enableScentFilter", label: "Scent Filter", defaultOn: true },
        { key: "enableAllergenFilters", label: "Allergen Filters", defaultOn: true },
        { key: "enableIngredientsModal", label: "Ingredients Info", defaultOn: true },
        { key: "enableLocalPickup", label: "Local Pick-Up", defaultOn: true },
        { key: "enableRestockAlerts", label: "Launch Alerts", defaultOn: true },
        { key: "showLiveStock", label: "Live Stock Counts", defaultOn: true },
        { key: "enableSquareSync", label: "Square Stock Sync", defaultOn: true },
        { key: "enableLoyaltyPoints", label: "Loyalty Points", defaultOn: true },
        { key: "enableOrderStatusLookup", label: "Order Lookup", defaultOn: true },
        { key: "enableOrderHistory", label: "Your Orders Page", defaultOn: true },
        { key: "enablePromoCodes", label: "Promo Codes", defaultOn: true }
      ]
    },
    {
      title: "Sitewide & Content",
      flags: [
        { key: "enableLiveChat", label: "Live Chat (Tawk.to)", defaultOn: false },
        { key: "enableJournal", label: "Journal (Blog)", defaultOn: true },
        { key: "enableSocialFeed", label: "Social Feed", defaultOn: true },
        { key: "enableCountdownTicker", label: "Event Countdown", defaultOn: true },
        { key: "enableDispatchCountdown", label: "Shipping Cutoff", defaultOn: false },
        { key: "enableEventJsonLd", label: "Google Event Search", defaultOn: true }
      ]
    },
    {
      title: "Emails & Automations",
      flags: [
        { key: "enableOrderEmails", label: "Order Emails", defaultOn: true },
        { key: "enableUsageGuideEmails", label: "Usage Guide Emails", defaultOn: true },
        { key: "enableReplenishmentEmails", label: "Restock Reminders", defaultOn: true },
        { key: "enableLowStockAlerts", label: "Low-Stock Alerts", defaultOn: false },
        { key: "enableOrderDigest", label: "Daily Order Digest", defaultOn: true },
        { key: "enableMarketReminders", label: "Market Reminders", defaultOn: true },
        { key: "enableWorkshopReminders", label: "Workshop Reminders", defaultOn: true },
        { key: "enableReactionExport", label: "Reaction Reports", defaultOn: true }
      ]
    }
  ];

  var SITE_AUTOMATION_EMAILS = [
    { key: "orderConfirmationIntro", label: "Order confirmation email" },
    { key: "shipNoticeIntro", label: "Shipping & tracking email" },
    { key: "usageGuideIntro", label: "Post-delivery 'how to use it' email" },
    { key: "reviewRequestIntro", label: "Review request email" },
    { key: "replenishmentEmailIntro", label: "Replenishment reminder email" },
    { key: "restockEmailIntro", label: "Back-in-stock alert email" },
    { key: "marketReminderIntro", label: "Day-before market reminder email" },
    { key: "sizeConfirmationIntro", label: "Bundle / gift-set size check email" },
    { key: "recoveryEmailIntro", label: "Abandoned cart reminder email" },
    { key: "birthdayEmailIntro", label: "Birthday club email" },
    {
      key: "giftCardRecipientNote",
      label: "Gift card delivery email — extra note from the shop"
    },
    { key: "orderLinkIntro", label: "Order history login link email" }
  ];

  var ANNOUNCEMENT_ACCENTS = ["default", "whiskey", "moss", "lavender", "rust"];

  var SOCIAL_PLATFORM_LABELS = {
    instagram: "Instagram",
    tiktok: "TikTok",
    facebook: "Facebook",
    etsy: "Etsy shop",
    pinterest: "Pinterest",
    youtube: "YouTube"
  };

  var LOYALTY_SAMPLE_PRICE = 24;
  var USAGE_GUIDE_DEFAULT_DAYS = 4;
  var USAGE_GUIDE_MAX_DAYS = 60;
  var REPLENISHMENT_MIN_DAYS = 7;
  var REPLENISHMENT_MAX_DAYS = 180;

  function formatSocialPlatformLabel(key) {
    var raw = safeString(key);
    if (!raw) return "";
    var lower = raw.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(SOCIAL_PLATFORM_LABELS, lower)) {
      return SOCIAL_PLATFORM_LABELS[lower];
    }
    return raw;
  }

  function splitCopyParagraphs(raw) {
    var text = safeString(raw);
    if (!text) return [];
    return text
      .replace(/\r\n?/g, "\n")
      .split(/\n\s*\n/)
      .map(function (para) {
        return para.trim();
      })
      .filter(Boolean);
  }

  function renderCopyParagraphs(raw, fieldName) {
    var paragraphs = splitCopyParagraphs(raw);
    if (paragraphs.length === 0) return null;
    var props = { className: "cms-copy-paragraphs" };
    if (fieldName) props["data-copy-field"] = fieldName;
    return h(
      "div",
      props,
      paragraphs.map(function (para, idx) {
        return h("p", { className: "cms-pdp-copy", key: idx }, para);
      })
    );
  }

  function resolveSiteLoyalty(site) {
    return sharedUtils.getLoyaltyConfig({ site: site });
  }

  function formatLoyaltySample(price, loyalty) {
    return sharedUtils.formatLoyaltyBadgeText(price, Object.assign({}, loyalty, { enabled: true }));
  }

  function resolveSiteDispatchCutoff(site) {
    return sharedDispatch.cutoff(safeObj(site.dispatch));
  }

  function resolveSitePromoPrompt(site) {
    return sharedUtils.promoCodePromptFor(site);
  }

  function resolveUsageGuideSchedule(site) {
    var enabled = site.enableUsageGuideEmails !== false;
    var raw = site.usageGuideDelayDays;
    var days = USAGE_GUIDE_DEFAULT_DAYS;
    if (raw !== "" && raw !== null && raw !== undefined && typeof raw !== "boolean") {
      var parsed = Number(raw);
      if (isFinite(parsed) && parsed >= 0) {
        days = Math.min(parsed, USAGE_GUIDE_MAX_DAYS);
      }
    }
    var dayWord = days === 1 ? "day" : "days";
    return {
      enabled: enabled,
      days: days,
      summary: days + " " + dayWord + " after shipping"
    };
  }

  function resolveReplenishmentSchedule(site) {
    var enabled = site.enableReplenishmentEmails !== false;
    var raw = site.replenishmentDelayDays;
    var usingCategoryDefaults = true;
    var days = null;
    if (raw !== "" && raw !== null && raw !== undefined && typeof raw !== "boolean") {
      var parsed = Number(raw);
      if (isFinite(parsed) && parsed > 0) {
        days = Math.min(
          Math.max(Math.round(parsed), REPLENISHMENT_MIN_DAYS),
          REPLENISHMENT_MAX_DAYS
        );
        usingCategoryDefaults = false;
      }
    }
    return {
      enabled: enabled,
      usingCategoryDefaults: usingCategoryDefaults,
      days: days,
      summary: usingCategoryDefaults
        ? "Category defaults (30d soaks · 40d salves · 45d body & ritual)"
        : days + " days after shipping"
    };
  }

  function renderInertTagIcon() {
    return h(
      "svg",
      {
        className: "cms-promo-prompt-icon",
        width: "14",
        height: "14",
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "2",
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true"
      },
      h("path", {
        d: "M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"
      }),
      h("line", { x1: "7", y1: "7", x2: "7.01", y2: "7" })
    );
  }

  function normalizeAnnouncementAccent(raw) {
    if (typeof raw !== "string") return "default";
    var val = raw.trim().toLowerCase();
    return ANNOUNCEMENT_ACCENTS.indexOf(val) !== -1 ? val : "default";
  }

  function safeObj(val) {
    return val && typeof val === "object" && !Array.isArray(val) ? val : {};
  }

  function isSiteFlagOn(site, flag) {
    return flag.defaultOn ? site[flag.key] !== false : site[flag.key] === true;
  }

  function renderContentSiteSection(site, getAsset) {
    var announcement = safeObj(site.announcement);
    var seasonal = safeObj(site.seasonalNotice);
    var ritual = safeObj(site.ritualDefaults);
    var social = safeObj(site.social);
    var automations = safeObj(site.automations);
    var socialLabels = Object.keys(social)
      .filter(function (k) {
        return typeof social[k] === "string" && social[k].trim();
      })
      .slice(0, 12)
      .map(formatSocialPlatformLabel)
      .filter(Boolean);

    var loyalty = resolveSiteLoyalty(site);
    var loyaltySample = formatLoyaltySample(LOYALTY_SAMPLE_PRICE, loyalty);
    var loyaltySingularText = loyalty.emoji + " Earn 1 " + loyalty.singular;
    var loyaltyRateNote =
      loyalty.rate + (loyalty.rate === 1 ? " pt" : " pts") + " per $1 · Singular: " + loyaltySingularText;

    var dispatchCutoff = resolveSiteDispatchCutoff(site);
    var dispatchCountdownOn = site.enableDispatchCountdown === true;

    var promoEnabled = site.enablePromoCodes !== false;
    var promoPrompt = resolveSitePromoPrompt(site);

    var usageGuideSchedule = resolveUsageGuideSchedule(site);
    var replenishmentSchedule = resolveReplenishmentSchedule(site);

    var announcementAccent = normalizeAnnouncementAccent(announcement.accent);
    var announcementLink = sanitizeLinkUrl(announcement.link);
    var announcementProps = {
      className:
        "cms-banner-bar cms-banner-announcement" +
        (announcementAccent !== "default" ? " announcement-accent-" + announcementAccent : "")
    };
    if (announcementAccent !== "default") {
      announcementProps["data-banner-accent"] = announcementAccent;
    }

    var seasonalLink = sanitizeLinkUrl(seasonal.link);
    var showInHeader = Boolean(seasonal.showInHeader);
    var showInCart = Boolean(seasonal.showInCart);

    var logoImg =
      typeof site.logoDesktop === "string" && site.logoDesktop.trim()
        ? resolveAssetUrl(getAsset, site.logoDesktop.trim())
        : null;
    var logoMobileImg =
      typeof site.logoMobile === "string" && site.logoMobile.trim()
        ? resolveAssetUrl(getAsset, site.logoMobile.trim())
        : null;
    var ogImg =
      typeof site.ogImage === "string" && site.ogImage.trim()
        ? resolveAssetUrl(getAsset, site.ogImage.trim())
        : null;

    return h(
      "div",
      { className: "cms-content-group", "data-content-section": "site" },
      announcement.enabled
        ? h(
            "div",
            announcementProps,
            h(
              "span",
              { className: "cms-banner-copy" },
              h("strong", null, "Announcement: "),
              safeString(announcement.text, "Announcement enabled (add text)")
            ),
            announcementLink
              ? h(
                  "span",
                  { className: "cms-banner-link", "data-banner-link": announcementLink },
                  "→ " + announcementLink
                )
              : null
          )
        : null,
      seasonal.enabled
        ? h(
            "div",
            { className: "cms-banner-bar cms-banner-seasonal" },
            h(
              "span",
              { className: "cms-banner-copy" },
              h("strong", null, "Seasonal Notice: "),
              safeString(seasonal.text, "Seasonal notice enabled (add text)")
            ),
            seasonalLink
              ? h(
                  "span",
                  { className: "cms-banner-link", "data-banner-link": seasonalLink },
                  "→ " + seasonalLink
                )
              : null,
            h(
              "span",
              { className: "cms-banner-badges" },
              showInHeader
                ? h(
                    "span",
                    { className: "cms-banner-pill", "data-seasonal-placement": "header" },
                    "Header"
                  )
                : null,
              showInCart
                ? h(
                    "span",
                    { className: "cms-banner-pill", "data-seasonal-placement": "cart" },
                    "Cart Drawer"
                  )
                : null,
              !showInHeader && !showInCart
                ? h(
                    "span",
                    {
                      className: "cms-banner-pill is-inactive",
                      "data-seasonal-placement": "none"
                    },
                    "No placement active"
                  )
                : null
            )
          )
        : null,
      renderSectionCard(
        { eyebrow: "Switches & Branding", title: "Newsletter, Birthday Club & Brand" },
        h(
          "div",
          { className: "cms-card-grid" },
          h(
            "div",
            { className: "cms-mini-card" },
            h("strong", null, safeString(site.newsletterTitle, "Get 10% Off Your First Order")),
            h("p", { className: "cms-mini-card-copy" }, safeString(site.newsletterSubtext, "")),
            safeString(site.welcomeCode)
              ? h(
                  "span",
                  { className: "cms-journal-tag" },
                  "Welcome Code: " + safeString(site.welcomeCode)
                )
              : null
          ),
          h(
            "div",
            { className: "cms-mini-card" },
            h("strong", null, safeString(site.birthdayTitle, "Join The Birthday Club")),
            h("p", { className: "cms-mini-card-copy" }, safeString(site.birthdaySubtext, ""))
          )
        ),
        safeString(ritual.title) || safeString(ritual.subtitle)
          ? h(
              "p",
              { className: "cms-muted-note" },
              "Pairings heading: " +
                [safeString(ritual.title), safeString(ritual.subtitle)].filter(Boolean).join(" — ")
            )
          : null,
        socialLabels.length > 0
          ? h(
              "p",
              { className: "cms-muted-note", "data-social-profiles": "true" },
              "Social profiles: " + socialLabels.join(", ")
            )
          : null,
        logoImg || logoMobileImg || ogImg
          ? h(
              "div",
              { className: "cms-subblock cms-brand-media-grid" },
              logoImg
                ? h(
                    "figure",
                    { className: "cms-brand-media-item", "data-brand-media": "logoDesktop" },
                    h("figcaption", { className: "cms-brand-media-label" }, "Desktop Logo"),
                    h("img", {
                      className: "cms-brand-logo-thumb",
                      src: logoImg,
                      alt: safeString(site.logoDesktopAlt, "Site logo"),
                      loading: "lazy"
                    })
                  )
                : null,
              logoMobileImg
                ? h(
                    "figure",
                    { className: "cms-brand-media-item", "data-brand-media": "logoMobile" },
                    h("figcaption", { className: "cms-brand-media-label" }, "Mobile Logo"),
                    h("img", {
                      className: "cms-brand-logo-thumb",
                      src: logoMobileImg,
                      alt: safeString(site.logoMobileAlt, "Mobile logo"),
                      loading: "lazy"
                    })
                  )
                : null,
              ogImg
                ? h(
                    "figure",
                    { className: "cms-brand-media-item", "data-brand-media": "ogImage" },
                    h("figcaption", { className: "cms-brand-media-label" }, "Social Share (OG)"),
                    h("img", {
                      className: "cms-brand-og-thumb",
                      src: ogImg,
                      alt: safeString(site.ogImageAlt, "Link preview image"),
                      loading: "lazy"
                    })
                  )
                : null
            )
          : null,
        safeString(site.footerTagline)
          ? h("p", { className: "cms-muted-note" }, "Footer: " + safeString(site.footerTagline))
          : null
      ),
      renderSectionCard(
        {
          eyebrow: "Storefront Experience & Timing",
          title: "Rewards, Shipping, Promo & Emails",
          props: { "data-content-card": "storefront-experience" }
        },
        h(
          "div",
          { className: "cms-card-grid cms-storefront-grid" },
          h(
            "div",
            {
              className: "cms-mini-card cms-storefront-card" + (loyalty.enabled ? "" : " is-inactive"),
              "data-preview-card": "loyalty",
              "data-card-active": loyalty.enabled ? "true" : "false"
            },
            h(
              "div",
              { className: "cms-storefront-card-head" },
              h("strong", null, "Loyalty Rewards Badge"),
              h(
                "span",
                {
                  className:
                    "cms-storefront-status" + (loyalty.enabled ? " is-active" : " is-paused"),
                  "data-loyalty-state": loyalty.enabled ? "active" : "inactive"
                },
                loyalty.enabled ? "Active" : "Inactive"
              )
            ),
            h(
              "div",
              { className: "cms-storefront-preview-slot" },
              h(
                "span",
                {
                  className: "alt-points-badge cms-loyalty-pill",
                  "data-loyalty-badge-sample": "plural"
                },
                loyaltySample.text
              )
            ),
            h(
              "p",
              { className: "cms-mini-card-copy", "data-loyalty-meta": "true" },
              loyaltyRateNote
            )
          ),
          h(
            "div",
            {
              className:
                "cms-mini-card cms-storefront-card" + (dispatchCountdownOn ? "" : " is-inactive"),
              "data-preview-card": "dispatch",
              "data-card-active": dispatchCountdownOn ? "true" : "false"
            },
            h(
              "div",
              { className: "cms-storefront-card-head" },
              h("strong", null, "Shipping Cutoff"),
              h(
                "span",
                {
                  className:
                    "cms-storefront-status" + (dispatchCountdownOn ? " is-active" : " is-paused"),
                  "data-dispatch-state": dispatchCountdownOn ? "active" : "paused"
                },
                dispatchCountdownOn ? "Countdown live" : "Countdown paused"
              )
            ),
            h(
              "div",
              { className: "cms-storefront-preview-slot" },
              h(
                "span",
                { className: "cms-dispatch-pill", "data-dispatch-cutoff": dispatchCutoff.label },
                "Order by " + dispatchCutoff.label + " to ship today"
              )
            ),
            h(
              "p",
              { className: "cms-mini-card-copy" },
              dispatchCountdownOn ? "Public countdown active" : "Countdown paused"
            )
          ),
          h(
            "div",
            {
              className: "cms-mini-card cms-storefront-card" + (promoEnabled ? "" : " is-inactive"),
              "data-preview-card": "promo",
              "data-card-active": promoEnabled ? "true" : "false"
            },
            h(
              "div",
              { className: "cms-storefront-card-head" },
              h("strong", null, "Cart Promo Prompt"),
              h(
                "span",
                {
                  className: "cms-storefront-status" + (promoEnabled ? " is-active" : " is-paused"),
                  "data-promo-state": promoEnabled ? "active" : "paused"
                },
                promoEnabled ? "Active in cart" : "Paused"
              )
            ),
            h(
              "div",
              {
                className: "cms-promo-prompt-box" + (promoEnabled ? "" : " is-paused"),
                "data-promo-prompt": promoPrompt,
                "aria-disabled": "true"
              },
              renderInertTagIcon(),
              h("span", { className: "cms-promo-prompt-text" }, promoPrompt)
            )
          ),
          h(
            "div",
            {
              className: "cms-mini-card cms-storefront-card",
              "data-preview-card": "emails"
            },
            h(
              "div",
              { className: "cms-storefront-card-head" },
              h("strong", null, "Post-Purchase Emails")
            ),
            h(
              "div",
              { className: "cms-email-schedule" },
              h(
                "div",
                {
                  className:
                    "cms-email-row" + (usageGuideSchedule.enabled ? "" : " is-paused"),
                  "data-email-schedule": "usageGuide",
                  "data-email-active": usageGuideSchedule.enabled ? "true" : "false"
                },
                h(
                  "span",
                  { className: "cms-email-row-copy" },
                  "Usage Guide — " + usageGuideSchedule.summary
                ),
                h(
                  "span",
                  {
                    className:
                      "cms-storefront-status" +
                      (usageGuideSchedule.enabled ? " is-active" : " is-paused")
                  },
                  usageGuideSchedule.enabled ? "Active" : "Paused"
                )
              ),
              h(
                "div",
                {
                  className:
                    "cms-email-row" + (replenishmentSchedule.enabled ? "" : " is-paused"),
                  "data-email-schedule": "replenishment",
                  "data-email-active": replenishmentSchedule.enabled ? "true" : "false"
                },
                h(
                  "span",
                  { className: "cms-email-row-copy" },
                  "Restock Reminder — " + replenishmentSchedule.summary
                ),
                h(
                  "span",
                  {
                    className:
                      "cms-storefront-status" +
                      (replenishmentSchedule.enabled ? " is-active" : " is-paused")
                  },
                  replenishmentSchedule.enabled ? "Active" : "Paused"
                )
              )
            )
          )
        )
      ),
      renderSectionCard(
        { eyebrow: "Storefront Feature Switches", subtitle: "Active & Inactive Features" },
        h(
          "div",
          { className: "cms-flag-groups" },
          SITE_FLAG_GROUPS.map(function (group, gIdx) {
            return h(
              "div",
              { className: "cms-flag-group", key: gIdx },
              h("div", { className: "cms-flag-group-title" }, group.title),
              h(
                "div",
                { className: "cms-chip-list" },
                group.flags.map(function (f) {
                  var on = isSiteFlagOn(site, f);
                  return h(
                    "span",
                    {
                      className: "cms-stat-pill" + (on ? "" : " is-muted"),
                      key: f.key,
                      "data-flag-key": f.key,
                      "data-flag-on": on ? "true" : "false"
                    },
                    (on ? "✓ " : "✕ ") + f.label
                  );
                })
              )
            );
          })
        )
      ),
      renderSectionCard(
        {
          eyebrow: "Automated Email Messages",
          subtitle: "Customer Email Openings",
          props: { "data-content-card": "automations" }
        },
        h(
          "div",
          { className: "cms-card-grid" },
          SITE_AUTOMATION_EMAILS.map(function (item) {
            var copy = safeString(automations[item.key]);
            var isCustom = copy.length > 0;
            return h(
              "div",
              {
                className: "cms-mini-card",
                key: item.key,
                "data-automation-key": item.key,
                "data-automation-custom": isCustom ? "true" : "false"
              },
              h("strong", null, item.label),
              isCustom
                ? h("p", { className: "cms-mini-card-copy" }, copy)
                : h("p", { className: "cms-muted-note" }, "Using built-in default wording.")
            );
          })
        )
      )
    );
  }

  function renderContentHomeSection(home, getAsset) {
    var heroTitle = safeString(home.heroTitle, "Self-Care For The Black Sheep & Bold Hearts");
    var heroText = safeString(home.heroText, "");
    var heroImg =
      typeof home.heroImage === "string" && home.heroImage.trim()
        ? resolveAssetUrl(getAsset, home.heroImage.trim())
        : null;
    var featureImg =
      typeof home.featureImage === "string" && home.featureImage.trim()
        ? resolveAssetUrl(getAsset, home.featureImage.trim())
        : null;
    var badgesObj = safeObj(home.badges);
    var trustBadges = [];
    for (var bIdx = 1; bIdx <= 4; bIdx++) {
      var bTitle = safeString(badgesObj["badge" + bIdx + "Title"]);
      var bText = safeString(badgesObj["badge" + bIdx + "Text"]);
      if (bTitle || bText) trustBadges.push({ title: bTitle, text: bText });
    }
    var featured = safeObj(home.featured);
    var story = safeObj(home.story);
    var reviews = safeObj(home.reviews);
    var community = safeObj(home.community);
    var findUs = safeObj(home.findUs);

    return h(
      "div",
      { className: "cms-content-group", "data-content-section": "home" },
      renderSectionCard(
        {
          className: "cms-hero-card",
          beforeHeader: heroImg
            ? h("img", {
                className: "cms-hero-img",
                src: heroImg,
                alt: safeString(home.heroImageAlt, heroTitle),
                loading: "lazy"
              })
            : null,
          eyebrow: "Homepage Hero"
        },
        h("h1", { className: "cms-hero-title" }, heroTitle),
        heroText ? h("p", { className: "cms-hero-sub" }, heroText) : null,
        trustBadges.length > 0
          ? h(
              "div",
              { className: "cms-card-grid" },
              trustBadges.map(function (b, idx) {
                return h(
                  "div",
                  { className: "cms-mini-card", key: idx },
                  h("strong", null, b.title),
                  b.text ? h("p", { className: "cms-mini-card-copy" }, b.text) : null
                );
              })
            )
          : null
      ),
      safeString(story.title) || safeString(story.body) || featureImg
        ? renderSectionCard(
            {
              eyebrow: safeString(story.eyebrow, "Our Story"),
              title: safeString(story.title),
              props: { "data-content-card": "home-story" }
            },
            featureImg
              ? h("img", {
                  className: "cms-story-img",
                  src: featureImg,
                  alt: safeString(home.featureImageAlt, safeString(story.title, "Story photo")),
                  loading: "lazy",
                  "data-home-media": "featureImage"
                })
              : null,
            renderCopyParagraphs(story.body, "home.story.body")
          )
        : null,
      safeString(featured.title) ||
        safeString(reviews.title) ||
        safeString(community.title) ||
        safeString(findUs.title)
        ? renderSectionCard(
            { eyebrow: "Homepage Sections" },
            h(
              "div",
              { className: "cms-card-grid" },
              [
                { label: "Featured", obj: featured },
                { label: "Reviews", obj: reviews },
                { label: "Community", obj: community },
                { label: "Find Us", obj: findUs }
              ]
                .filter(function (s) {
                  return (
                    safeString(s.obj.title) || safeString(s.obj.eyebrow) || safeString(s.obj.text)
                  );
                })
                .map(function (s, idx) {
                  return h(
                    "div",
                    { className: "cms-mini-card", key: idx },
                    h(
                      "div",
                      { className: "cms-mini-card-meta" },
                      safeString(s.obj.eyebrow, s.label)
                    ),
                    safeString(s.obj.title) ? h("strong", null, safeString(s.obj.title)) : null,
                    safeString(s.obj.text)
                      ? h("p", { className: "cms-mini-card-copy" }, safeString(s.obj.text))
                      : null
                  );
                })
            )
          )
        : null
    );
  }

  function renderContentAboutSection(about, getAsset) {
    var bioImg =
      typeof about.bioImage === "string" && about.bioImage.trim()
        ? resolveAssetUrl(getAsset, about.bioImage.trim())
        : null;
    var secImg =
      typeof about.secondaryImage === "string" && about.secondaryImage.trim()
        ? resolveAssetUrl(getAsset, about.secondaryImage.trim())
        : null;
    var community = safeObj(about.community);
    var closing = safeObj(about.closing);

    return renderSectionCard(
      {
        eyebrow: "About Page",
        title: safeString(about.heroTitle, "About Y'allternative Living"),
        props: { "data-content-section": "about" }
      },
      safeString(about.heroIntro)
        ? h("p", { className: "cms-hero-sub" }, safeString(about.heroIntro))
        : null,
      safeString(about.bioHeading) || safeString(about.bio) || bioImg || secImg
        ? h(
            "div",
            { className: "cms-subblock" },
            safeString(about.bioHeading)
              ? h("h3", { className: "cms-section-subtitle" }, safeString(about.bioHeading))
              : null,
            bioImg || secImg
              ? h(
                  "div",
                  { className: "cms-about-images" },
                  bioImg
                    ? h("img", {
                        className: "cms-about-thumb",
                        src: bioImg,
                        alt: safeString(
                          about.bioImageAlt,
                          safeString(about.bioHeading, "Maker bio")
                        ),
                        loading: "lazy"
                      })
                    : null,
                  secImg
                    ? h("img", {
                        className: "cms-about-thumb",
                        src: secImg,
                        alt: safeString(about.secondaryImageAlt, "Workshop & goods"),
                        loading: "lazy"
                      })
                    : null
                )
              : null,
            renderCopyParagraphs(about.bio, "about.bio")
          )
        : null,
      safeString(community.title) || safeString(community.text) || safeString(community.quote)
        ? h(
            "div",
            { className: "cms-subblock" },
            safeString(community.title)
              ? h("h3", { className: "cms-section-subtitle" }, safeString(community.title))
              : null,
            safeString(community.text)
              ? h("p", { className: "cms-pdp-copy" }, safeString(community.text))
              : null,
            safeString(community.quote)
              ? h("blockquote", { className: "cms-quote-box" }, safeString(community.quote))
              : null
          )
        : null,
      safeString(closing.title) || safeString(closing.text)
        ? h(
            "div",
            { className: "cms-subblock" },
            safeString(closing.title)
              ? h("h3", { className: "cms-section-subtitle" }, safeString(closing.title))
              : null,
            safeString(closing.text)
              ? h("p", { className: "cms-pdp-copy" }, safeString(closing.text))
              : null
          )
        : null
    );
  }

  function renderContentShopSection(shop, getAsset) {
    var sections = safeObj(shop.sections);
    var filterUi = safeObj(shop.filterUi);
    var safetyNotes = safeObj(shop.safetyNotes);
    var giftImg =
      typeof shop.giftCardImage === "string" && shop.giftCardImage.trim()
        ? resolveAssetUrl(getAsset, shop.giftCardImage.trim())
        : null;
    var filterLabels = Object.keys(filterUi)
      .map(function (k) {
        return safeString(filterUi[k]);
      })
      .filter(Boolean)
      .slice(0, MAX_LIST_ITEMS);
    var safetyList = Object.keys(safetyNotes)
      .map(function (k) {
        return safeString(safetyNotes[k]);
      })
      .filter(Boolean)
      .slice(0, MAX_LIST_ITEMS);
    var sectionCards = [
      { title: safeString(sections.giftSetsTitle), text: "" },
      { title: safeString(sections.customTitle), text: safeString(sections.customText) },
      { title: safeString(sections.reviewsTitle), text: "" },
      {
        title: safeString(sections.ugcTitle),
        text: safeString(sections.ugcText),
        eyebrow: safeString(sections.ugcEyebrow)
      },
      {
        title: safeString(sections.faqTitle),
        text: safeString(sections.faqText),
        eyebrow: safeString(sections.faqEyebrow)
      }
    ].filter(function (c) {
      return c.title || c.text;
    });

    return renderSectionCard(
      {
        eyebrow: "Shop Page",
        title: safeString(shop.heroTitle, "Shop Collection"),
        props: { "data-content-section": "shop" }
      },
      safeString(shop.heroIntro)
        ? h("p", { className: "cms-hero-sub" }, safeString(shop.heroIntro))
        : null,
      giftImg
        ? h("img", {
            className: "cms-about-thumb",
            src: giftImg,
            alt: safeString(shop.giftCardImageAlt, "Gift card artwork"),
            loading: "lazy"
          })
        : null,
      sectionCards.length > 0
        ? h(
            "div",
            { className: "cms-card-grid" },
            sectionCards.map(function (c, idx) {
              return h(
                "div",
                { className: "cms-mini-card", key: idx },
                c.eyebrow ? h("div", { className: "cms-mini-card-meta" }, c.eyebrow) : null,
                c.title ? h("strong", null, c.title) : null,
                c.text ? h("p", { className: "cms-mini-card-copy" }, c.text) : null
              );
            })
          )
        : null,
      filterLabels.length > 0
        ? h(
            "div",
            { className: "cms-subblock" },
            h("div", { className: "cms-flag-group-title" }, "Filter & Sort UI Labels"),
            h(
              "div",
              { className: "cms-chip-list" },
              filterLabels.map(function (lbl, idx) {
                return h("span", { className: "cms-filter-chip", key: idx }, lbl);
              })
            )
          )
        : null,
      safetyList.length > 0
        ? h(
            "div",
            { className: "cms-subblock" },
            h("div", { className: "cms-flag-group-title" }, "Product Safety Notes"),
            h(
              "ul",
              { className: "cms-event-includes" },
              safetyList.map(function (note, idx) {
                return h("li", { key: idx }, note);
              })
            )
          )
        : null
    );
  }

  function renderContentEventsSection(events) {
    var sections = safeObj(events.sections);
    var items = [
      { title: safeString(sections.upcomingTitle), text: "" },
      { title: safeString(sections.workshopsTitle), text: safeString(sections.workshopsIntro) },
      { title: safeString(sections.recentTitle), text: "" },
      { title: safeString(sections.followTitle), text: safeString(sections.followText) }
    ].filter(function (c) {
      return c.title || c.text;
    });

    return renderSectionCard(
      {
        eyebrow: "Events Page",
        title: safeString(events.heroTitle, "Events & Pop-Ups"),
        props: { "data-content-section": "events" }
      },
      safeString(events.heroIntro)
        ? h("p", { className: "cms-hero-sub" }, safeString(events.heroIntro))
        : null,
      items.length > 0
        ? h(
            "div",
            { className: "cms-card-grid" },
            items.map(function (c, idx) {
              return h(
                "div",
                { className: "cms-mini-card", key: idx },
                c.title ? h("strong", null, c.title) : null,
                c.text ? h("p", { className: "cms-mini-card-copy" }, c.text) : null
              );
            })
          )
        : null
    );
  }

  function renderContentOrdersSection(orders) {
    return renderSectionCard(
      {
        eyebrow: safeString(orders.eyebrow, "Your Orders Page"),
        title: safeString(orders.headline, "Your Orders"),
        props: { "data-content-section": "orders" }
      },
      safeString(orders.lede)
        ? h("p", { className: "cms-hero-sub" }, safeString(orders.lede))
        : null,
      h(
        "div",
        { className: "cms-mini-card" },
        safeString(orders.emailLabel) ? h("strong", null, safeString(orders.emailLabel)) : null,
        safeString(orders.emailHint)
          ? h("p", { className: "cms-mini-card-copy" }, safeString(orders.emailHint))
          : null,
        h(
          "div",
          { className: "cms-subblock" },
          h(
            "span",
            { className: "btn btn-primary btn-sm cms-preview-inert-btn" },
            safeString(orders.buttonText, "Email me a link")
          )
        ),
        safeString(orders.confirmation)
          ? h("p", { className: "cms-muted-note" }, safeString(orders.confirmation))
          : null
      )
    );
  }

  function renderContentContactSection(contact, getAsset) {
    var sections = safeObj(contact.sections);
    var contactImg =
      typeof contact.image === "string" && contact.image.trim()
        ? resolveAssetUrl(getAsset, contact.image.trim())
        : null;
    var contactEmail = safeString(contact.email);
    var namePlaceholder = safeString(contact.namePlaceholder, "Your name or handle");
    var emailPlaceholder = safeString(contact.emailPlaceholder, "you@email.com");
    var messagePlaceholder = safeString(
      contact.messagePlaceholder,
      "Got a custom salve blend in mind, need 50 favors for your gay wedding, or checking market stock before Saturday?"
    );
    var directTitle = safeString(sections.directTitle);
    var findTitle = safeString(sections.findTitle);
    var findText1 = safeString(sections.findText1);
    var findText2 = safeString(sections.findText2);
    var closingTitle = safeString(sections.closingTitle);
    var closingText = safeString(sections.closingText);

    return renderSectionCard(
      {
        eyebrow: "Contact Page",
        title: safeString(contact.heroTitle, "Contact Us"),
        props: { "data-content-section": "contact" }
      },
      safeString(contact.heroIntro)
        ? h("p", { className: "cms-hero-sub" }, safeString(contact.heroIntro))
        : null,
      contactImg
        ? h("img", {
            className: "cms-about-thumb",
            src: contactImg,
            alt: safeString(contact.imageAlt, "Contact photo"),
            loading: "lazy"
          })
        : null,
      h(
        "div",
        { className: "cms-card-grid" },
        h(
          "div",
          { className: "cms-mini-card", "data-contact-card": "form" },
          h("strong", null, safeString(sections.formTitle, "Send a Message")),
          safeString(sections.formDesc)
            ? h("p", { className: "cms-mini-card-copy" }, safeString(sections.formDesc))
            : null,
          h(
            "div",
            { className: "cms-subblock", "data-contact-placeholders": "true" },
            h(
              "p",
              { className: "cms-muted-note", "data-contact-placeholder": "name" },
              "Name hint: " + namePlaceholder
            ),
            h(
              "p",
              { className: "cms-muted-note", "data-contact-placeholder": "email" },
              "Email hint: " + emailPlaceholder
            ),
            h(
              "p",
              { className: "cms-muted-note", "data-contact-placeholder": "message" },
              "Message hint: " + messagePlaceholder
            )
          )
        ),
        directTitle || contactEmail
          ? h(
              "div",
              { className: "cms-mini-card", "data-contact-card": "direct" },
              h("strong", null, directTitle || "Direct & Socials"),
              contactEmail
                ? h("p", { className: "cms-muted-note" }, "Email: " + contactEmail)
                : null
            )
          : null,
        findTitle || findText1 || findText2
          ? h(
              "div",
              { className: "cms-mini-card", "data-contact-card": "find" },
              h("strong", null, findTitle || "Find Us In Person"),
              findText1 ? h("p", { className: "cms-mini-card-copy" }, findText1) : null,
              findText2 ? h("p", { className: "cms-mini-card-copy" }, findText2) : null
            )
          : null,
        closingTitle || closingText
          ? h(
              "div",
              { className: "cms-mini-card", "data-contact-card": "closing" },
              closingTitle ? h("strong", null, closingTitle) : null,
              closingText ? h("p", { className: "cms-mini-card-copy" }, closingText) : null
            )
          : null
      )
    );
  }

  function renderContentFaqSection(faq) {
    return renderSectionCard(
      {
        eyebrow: "FAQ Page",
        title: safeString(faq.heroTitle, "Frequently Asked Questions"),
        props: { "data-content-section": "faq" }
      },
      safeString(faq.heroIntro)
        ? h("p", { className: "cms-hero-sub" }, safeString(faq.heroIntro))
        : null
    );
  }

  function renderContentJournalSection(journal) {
    var navLabels = [
      safeString(journal.backLabel),
      safeString(journal.newerLabel),
      safeString(journal.olderLabel)
    ].filter(Boolean);

    return renderSectionCard(
      {
        eyebrow: "Journal Page",
        title: safeString(journal.title, "Journal"),
        props: { "data-content-section": "journal" }
      },
      safeString(journal.lede)
        ? h("p", { className: "cms-hero-sub" }, safeString(journal.lede))
        : null,
      navLabels.length > 0
        ? h(
            "div",
            { className: "cms-chip-list" },
            navLabels.map(function (lbl, idx) {
              return h("span", { className: "cms-journal-tag", key: idx }, lbl);
            })
          )
        : null
    );
  }

  // Static allowlist of vDOM SVG icon descriptors matching SEARCH_CHIP_ICONS in
  // scripts/build-site-data.js and assets/js/main.js (zero dangerouslySetInnerHTML).
  var SEARCH_CHIP_ICON_SPECS = {
    moon: [["path", { d: "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" }]],
    waves: [
      ["path", { d: "M2 6c2 0 3-1.5 5-1.5S10 6 12 6s3-1.5 5-1.5S20 6 22 6" }],
      ["path", { d: "M2 12c2 0 3-1.5 5-1.5S10 12 12 12s3-1.5 5-1.5S20 12 22 12" }],
      ["path", { d: "M2 18c2 0 3-1.5 5-1.5S10 18 12 18s3-1.5 5-1.5S20 18 22 18" }]
    ],
    droplet: [["path", { d: "M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" }]],
    shield: [["path", { d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" }]],
    calendar: [
      ["rect", { x: "3", y: "4", width: "18", height: "18", rx: "2", ry: "2" }],
      ["line", { x1: "16", y1: "2", x2: "16", y2: "6" }],
      ["line", { x1: "8", y1: "2", x2: "8", y2: "6" }],
      ["line", { x1: "3", y1: "10", x2: "21", y2: "10" }]
    ],
    gift: [
      ["polyline", { points: "20 12 20 22 4 22 4 12" }],
      ["rect", { x: "2", y: "7", width: "20", height: "5" }],
      ["line", { x1: "12", y1: "22", x2: "12", y2: "7" }],
      ["path", { d: "M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z" }],
      ["path", { d: "M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z" }]
    ],
    sparkle: [["path", { d: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" }]],
    leaf: [
      [
        "path",
        {
          d: "M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10z"
        }
      ],
      ["path", { d: "M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" }]
    ]
  };

  function resolveSearchChipIconKey(rawIcon) {
    var key = safeString(rawIcon, "");
    return key && Object.hasOwn(SEARCH_CHIP_ICON_SPECS, key) ? key : "sparkle";
  }

  function renderSearchChipIcon(rawIcon) {
    var iconKey = resolveSearchChipIconKey(rawIcon);
    var shapes = SEARCH_CHIP_ICON_SPECS[iconKey];
    return h(
      "svg",
      {
        className: "cms-search-chip-icon",
        "data-search-icon": iconKey,
        "aria-hidden": "true",
        width: "14",
        height: "14",
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "2",
        strokeLinecap: "round",
        strokeLinejoin: "round"
      },
      shapes.map(function (shape, idx) {
        return h(shape[0], Object.assign({ key: idx }, shape[1]));
      })
    );
  }

  function renderContentSearchSection(search) {
    var chips = Array.isArray(search.popularChips)
      ? search.popularChips
          .filter(function (c) {
            return c && typeof c === "object" && safeString(c.label);
          })
          .slice(0, MAX_LIST_ITEMS)
      : [];
    var synonymRows = [];
    if (Array.isArray(search.extraSynonyms)) {
      search.extraSynonyms.slice(0, MAX_LIST_ITEMS).forEach(function (s, idx) {
        if (typeof s === "string" && s.trim()) {
          synonymRows.push(
            h(
              "div",
              { className: "cms-synonym-row", key: "str-" + idx },
              h("span", { className: "cms-synonym-key" }, s.trim())
            )
          );
          return;
        }
        if (!s || typeof s !== "object") return;
        var synKey = safeString(s.key);
        var terms = Array.isArray(s.terms)
          ? s.terms
              .slice(0, MAX_LIST_ITEMS)
              .map(function (t) {
                if (typeof t === "string") return t.trim();
                if (t && typeof t === "object") return safeString(t.term);
                return "";
              })
              .filter(Boolean)
          : [];
        if (!synKey && terms.length === 0) return;
        synonymRows.push(
          h(
            "div",
            { className: "cms-synonym-row", key: (synKey || "syn") + "-" + idx },
            h("span", { className: "cms-synonym-key" }, synKey || "—"),
            h("span", { className: "cms-synonym-arrow", "aria-hidden": "true" }, "→"),
            h(
              "span",
              { className: "cms-synonym-terms" },
              terms.length > 0 ? terms.join(", ") : "No search terms yet"
            )
          )
        );
      });
    }

    return renderSectionCard(
      {
        eyebrow: "Search Settings",
        title: safeString(search.chipsTitle, "Popular Searches"),
        props: { "data-content-section": "search" }
      },
      chips.length > 0
        ? h(
            "div",
            { className: "cms-chip-list" },
            chips.map(function (c, idx) {
              var q = safeString(c.query);
              return h(
                "span",
                { className: "cms-filter-chip cms-search-chip", key: idx },
                renderSearchChipIcon(c.icon),
                h(
                  "span",
                  { className: "cms-search-chip-text" },
                  safeString(c.label) + (q ? " → " + q : "")
                )
              );
            })
          )
        : h("p", { className: "cms-muted-note" }, "No popular search chips configured yet."),
      synonymRows.length > 0
        ? h(
            "div",
            { className: "cms-subblock" },
            h(
              "h4",
              { className: "cms-pdp-heading" },
              "Extra Search Synonyms (" + synonymRows.length + ")"
            ),
            h("div", { className: "cms-synonym-list" }, synonymRows)
          )
        : null
    );
  }

  function renderContentLegalSection(legal) {
    var privacy = safeObj(legal.privacy);
    var terms = safeObj(legal.terms);
    var policies = safeObj(legal.policies);

    return renderSectionCard(
      {
        eyebrow: "Legal Pages",
        title: "Privacy, Terms & Store Policies",
        props: { "data-content-section": "legal" }
      },
      h(
        "div",
        { className: "cms-card-grid" },
        [
          { name: "Privacy Policy", obj: privacy },
          { name: "Terms & Conditions", obj: terms },
          { name: "Store Policies", obj: policies }
        ].map(function (item, idx) {
          var updated = safeString(item.obj.lastUpdated);
          return h(
            "div",
            { className: "cms-mini-card", key: idx },
            h("strong", null, item.name),
            updated ? h("div", { className: "cms-mini-card-meta" }, "Updated " + updated) : null,
            safeString(item.obj.intro)
              ? h("p", { className: "cms-mini-card-copy" }, safeString(item.obj.intro))
              : null
          );
        })
      )
    );
  }

  var ContentPreview = createPreviewClass({
    initialState: { activeSection: "all" },

    render: function () {
      var self = this;
      var data = resolveEntryData(this.props);
      var getAsset = this.props && this.props.getAsset;
      var activeSection =
        this.state && typeof this.state.activeSection === "string"
          ? this.state.activeSection
          : "all";

      var show = function (id) {
        return activeSection === "all" || activeSection === id;
      };

      var tabItems = [{ id: "all", label: "All" }].concat(CONTENT_SECTIONS);

      return renderPreviewShell(
        this,
        "Site Settings & Copy Preview",
        h(
          "div",
          {
            className: "cms-section-tabs",
            role: "group",
            "aria-label": "Site Settings section filter"
          },
          tabItems.map(function (tab) {
            var isActive = activeSection === tab.id;
            return h(
              "button",
              {
                type: "button",
                key: tab.id,
                className: "cms-section-tab" + (isActive ? " is-active" : ""),
                "aria-pressed": isActive ? "true" : "false",
                "data-section-tab": tab.id,
                onClick: function () {
                  self.setState({ activeSection: tab.id });
                }
              },
              tab.label
            );
          })
        ),
        h(
          "div",
          { className: "cms-singleton-preview" },
          show("site") ? renderContentSiteSection(safeObj(data.site), getAsset) : null,
          show("home") ? renderContentHomeSection(safeObj(data.home), getAsset) : null,
          show("about") ? renderContentAboutSection(safeObj(data.about), getAsset) : null,
          show("shop") ? renderContentShopSection(safeObj(data.shop), getAsset) : null,
          show("events") ? renderContentEventsSection(safeObj(data.events)) : null,
          show("orders") ? renderContentOrdersSection(safeObj(data.orders)) : null,
          show("contact") ? renderContentContactSection(safeObj(data.contact), getAsset) : null,
          show("faq") ? renderContentFaqSection(safeObj(data.faq)) : null,
          show("journal") ? renderContentJournalSection(safeObj(data.journal)) : null,
          show("search") ? renderContentSearchSection(safeObj(data.search)) : null,
          show("legal") ? renderContentLegalSection(safeObj(data.legal)) : null
        )
      );
    }
  });

  // =========================================================================
  // 7. QuizPreview (assets/data/quiz.json)
  // =========================================================================

  var QuizPreview = createPreviewClass({
    subscribeCatalog: true,

    render: function () {
      var data = resolveEntryData(this.props);

      var eyebrow = safeString(data.eyebrow, "Apothecary Matchmaker");
      var title = safeString(data.title, "Find Your Custom Self-Care Match");
      var subtitle = safeString(data.subtitle, "");
      var buttonText = safeString(data.buttonText, "Take the Quiz");
      var modalTitle = safeString(data.modalTitle, "Your Questions");
      var modalSubtitle = safeString(data.modalSubtitle, "");

      var questions = Array.isArray(data.questions)
        ? data.questions
            .filter(function (q) {
              return q && typeof q === "object";
            })
            .slice(0, MAX_QUIZ_QUESTIONS)
        : [];

      return renderPreviewShell(
        this,
        "Apothecary Quiz Preview",
        h(
          "div",
          { className: "cms-singleton-preview" },
          // Intro Banner
          renderSectionCard(
            { className: "cms-quiz-banner", eyebrow: eyebrow, title: title },
            subtitle ? h("p", { className: "cms-pdp-copy" }, subtitle) : null,
            h("span", { className: "btn btn-primary btn-sm cms-preview-inert-btn" }, buttonText)
          ),

          // Modal Questions Preview
          renderSectionCard(
            { eyebrow: "Quiz Modal Steps", subtitle: modalTitle },
            modalSubtitle ? h("p", { className: "cms-muted-note" }, modalSubtitle) : null,
            questions.length > 0
              ? questions.map(function (q, qIdx) {
                  var opts = Array.isArray(q.options)
                    ? q.options
                        .filter(function (o) {
                          return o && typeof o === "object";
                        })
                        .slice(0, MAX_QUIZ_OPTIONS)
                    : [];
                  var stepSubtitle = safeString(q.subtitle);
                  var isMulti = safeString(q.type) === "multi";
                  var isOptional = Boolean(q.optional || isMulti);
                  var stepBadges = [];
                  if (isMulti) {
                    stepBadges.push(
                      h(
                        "span",
                        { className: "cms-quiz-badge cms-quiz-badge-multi", key: "multi" },
                        "Multi-select filter"
                      )
                    );
                  }
                  if (isOptional) {
                    stepBadges.push(
                      h(
                        "span",
                        { className: "cms-quiz-badge cms-quiz-badge-optional", key: "optional" },
                        "Optional"
                      )
                    );
                  }
                  return h(
                    "div",
                    {
                      className: "cms-quiz-step" + (isMulti ? " is-multi" : ""),
                      "data-step-type": isMulti ? "multi" : "single",
                      key: qIdx
                    },
                    h(
                      "div",
                      { className: "cms-quiz-step-header" },
                      h(
                        "h4",
                        { className: "cms-quiz-step-title" },
                        safeString(q.title, "Step " + (qIdx + 1))
                      ),
                      stepBadges.length > 0
                        ? h("div", { className: "cms-quiz-step-badges" }, stepBadges)
                        : null
                    ),
                    stepSubtitle
                      ? h("p", { className: "cms-muted-note cms-quiz-step-subtitle" }, stepSubtitle)
                      : null,
                    h(
                      "div",
                      { className: "cms-card-grid" },
                      opts.map(function (opt, oIdx) {
                        var recProdIds = Array.isArray(opt.recommendedProductIds)
                          ? opt.recommendedProductIds
                              .map(function (id) {
                                return safeString(id);
                              })
                              .filter(Boolean)
                          : [];
                        var recBundleIds = Array.isArray(opt.recommendedBundleIds)
                          ? opt.recommendedBundleIds
                              .map(function (id) {
                                return safeString(id);
                              })
                              .filter(Boolean)
                          : [];
                        var recProdCount = recProdIds.length;
                        var recBundleCount = recBundleIds.length;
                        var recProdNames = recProdIds.slice(0, 20).map(function (id) {
                          var prod = resolveProductById(id);
                          return prod && typeof prod.name === "string" && prod.name.trim()
                            ? prod.name.trim()
                            : id;
                        });
                        var recBundleNames = recBundleIds.slice(0, 20).map(function (id) {
                          var bundle = resolveBundleById(id);
                          return bundle && typeof bundle.name === "string" && bundle.name.trim()
                            ? bundle.name.trim()
                            : id;
                        });
                        var hasWeight =
                          typeof opt.scoreWeight === "number" && isFinite(opt.scoreWeight);
                        var weightText = hasWeight
                          ? "Weight: " + opt.scoreWeight
                          : "Weight: 5 (default)";
                        var shopConcernId = safeString(opt.shopConcern);
                        var shopConcernObj = shopConcernId
                          ? resolveConcernById(shopConcernId)
                          : null;
                        var shopConcernLabel =
                          shopConcernObj &&
                          typeof shopConcernObj.name === "string" &&
                          shopConcernObj.name.trim()
                            ? shopConcernObj.name.trim()
                            : shopConcernId;
                        var optCategoryIds = Array.isArray(opt.categories)
                          ? opt.categories
                              .map(function (id) {
                                return safeString(id);
                              })
                              .filter(Boolean)
                              .slice(0, MAX_TAG_PILLS)
                          : [];
                        var optIcon = safeString(opt.icon);
                        var isExclusive = Boolean(opt.exclusive);
                        var ruleChips = [];
                        if (!isMulti) {
                          ruleChips.push(
                            h("span", { className: "cms-stat-pill", key: "weight" }, weightText)
                          );
                        }
                        if (shopConcernLabel) {
                          ruleChips.push(
                            h(
                              "span",
                              { className: "cms-stat-pill", key: "concern" },
                              "Shop shelf: " + shopConcernLabel
                            )
                          );
                        }
                        optCategoryIds.forEach(function (catId, cIdx) {
                          ruleChips.push(
                            h(
                              "span",
                              { className: "cms-stat-pill", key: "cat-" + cIdx },
                              "Category: " + resolveCategoryLabel(catId)
                            )
                          );
                        });
                        if (opt.matchBundles) {
                          ruleChips.push(
                            h(
                              "span",
                              { className: "cms-stat-pill", key: "match-bundles" },
                              "Matches gift bundles"
                            )
                          );
                        }
                        if (opt.matchFeatured) {
                          ruleChips.push(
                            h(
                              "span",
                              { className: "cms-stat-pill", key: "match-featured" },
                              "Matches featured products"
                            )
                          );
                        }
                        var optionBody = h(
                          "div",
                          { className: "cms-quiz-option-body" },
                          h(
                            "strong",
                            { className: "cms-quiz-option-label" },
                            optIcon
                              ? h(
                                  "span",
                                  { className: "cms-quiz-option-icon", "aria-hidden": "true" },
                                  optIcon
                                )
                              : null,
                            safeString(opt.label, "Option " + (oIdx + 1))
                          ),
                          safeString(opt.description)
                            ? h(
                                "p",
                                { className: "cms-mini-card-copy" },
                                safeString(opt.description)
                              )
                            : null,
                          isExclusive
                            ? h(
                                "span",
                                { className: "cms-quiz-badge cms-quiz-exclusive-badge" },
                                "Clears other choices"
                              )
                            : null,
                          recProdCount || recBundleCount
                            ? h(
                                "div",
                                { className: "cms-mini-card-meta" },
                                [
                                  recProdCount
                                    ? recProdCount + (recProdCount === 1 ? " product" : " products")
                                    : "",
                                  recBundleCount
                                    ? recBundleCount +
                                      (recBundleCount === 1 ? " bundle" : " bundles")
                                    : ""
                                ]
                                  .filter(Boolean)
                                  .join(" · ")
                              )
                            : null,
                          recProdNames.length
                            ? h(
                                "div",
                                { className: "cms-mini-card-meta cms-quiz-rec-products" },
                                "Products: " + recProdNames.join(", ")
                              )
                            : null,
                          recBundleNames.length
                            ? h(
                                "div",
                                { className: "cms-mini-card-meta cms-quiz-rec-bundles" },
                                "Bundles: " + recBundleNames.join(", ")
                              )
                            : null,
                          ruleChips.length > 0
                            ? h("div", { className: "cms-chip-list cms-quiz-rule-chips" }, ruleChips)
                            : null
                        );
                        return h(
                          "div",
                          {
                            className:
                              "cms-mini-card" + (isMulti ? " cms-quiz-option-multi" : ""),
                            key: oIdx
                          },
                          isMulti
                            ? h("span", {
                                className: "cms-quiz-checkbox",
                                "aria-hidden": "true"
                              })
                            : null,
                          optionBody
                        );
                      })
                    )
                  );
                })
              : h("p", { className: "cms-muted-note" }, "No quiz questions configured yet.")
          )
        )
      );
    }
  });

  // =========================================================================
  // 8. SocialFeedPreview (assets/data/social-feed.json)
  // =========================================================================

  var SocialFeedPreview = createPreviewClass({
    subscribeCatalog: true,

    render: function () {
      var data = resolveEntryData(this.props);
      var getAsset = this.props && this.props.getAsset;

      var posts = Array.isArray(data.posts)
        ? data.posts
            .filter(function (p) {
              return p && typeof p === "object";
            })
            .slice(0, MAX_SOCIAL_POSTS)
        : [];

      return renderPreviewShell(
        this,
        "Social Feed Backup Preview",
        h(
          "div",
          { className: "cms-singleton-preview" },
          renderSectionCard(
            {
              eyebrow: "Customer Community",
              title: "Backup Social Photo Strip (" + posts.length + ")"
            },
            posts.length > 0
              ? h(
                  "div",
                  { className: "cms-social-grid" },
                  posts.map(function (post, idx) {
                    var imgUrl = resolveAssetUrl(getAsset, post.image);
                    var caption = safeString(post.caption, "");
                    var handle = safeString(
                      post.handle,
                      safeString(post.author, "@yallternativeliving")
                    );
                    var prodId = safeString(post.productId, "");
                    var linkedProd = prodId ? resolveProductById(prodId) : null;
                    var catalogProdName =
                      linkedProd && typeof linkedProd.name === "string" && linkedProd.name.trim()
                        ? linkedProd.name.trim()
                        : "";
                    var prodDisplayName = safeString(post.productName, "") || catalogProdName;
                    var prodName = prodDisplayName || prodId;
                    var rawUrl = safeString(post.url, "");
                    var postLink =
                      sharedUtils && typeof sharedUtils.instagramPermalink === "function"
                        ? sharedUtils.instagramPermalink(rawUrl)
                        : "";
                    var hasInvalidUrl = Boolean(rawUrl && !postLink);
                    var isReel = Boolean(
                      post.isReel ||
                      post.mediaType === "VIDEO" ||
                      (postLink && /\/reel\//i.test(postLink))
                    );
                    var badgeLabel = isReel ? "Reel" : safeString(post.badge, "Instagram");
                    var badgeNode = postLink
                      ? h(
                          "div",
                          {
                            className: "cms-social-badge",
                            "data-badge-type": isReel ? "reel" : "instagram"
                          },
                          isReel
                            ? h(
                                "svg",
                                {
                                  className: "cms-social-badge-icon",
                                  "aria-hidden": "true",
                                  width: "12",
                                  height: "12",
                                  viewBox: "0 0 24 24",
                                  fill: "currentColor",
                                  stroke: "none"
                                },
                                h("polygon", { points: "6 3 20 12 6 21 6 3" })
                              )
                            : h(
                                "svg",
                                {
                                  className: "cms-social-badge-icon",
                                  "aria-hidden": "true",
                                  width: "14",
                                  height: "14",
                                  viewBox: "0 0 24 24",
                                  fill: "none",
                                  stroke: "currentColor",
                                  strokeWidth: "2",
                                  strokeLinecap: "round",
                                  strokeLinejoin: "round"
                                },
                                h("rect", { x: "3", y: "3", width: "18", height: "18", rx: "5" }),
                                h("circle", { cx: "12", cy: "12", r: "4" }),
                                h("circle", { cx: "17.2", cy: "6.8", r: "1" })
                              ),
                          h("span", null, badgeLabel)
                        )
                      : null;

                    var actionLinkNode = null;
                    if (postLink) {
                      actionLinkNode = h(
                        "a",
                        {
                          className: "cms-social-link cms-social-post-link",
                          href: postLink,
                          onClick: preventLinkClick
                        },
                        "View Post \u2197"
                      );
                    } else if (prodId && prodDisplayName) {
                      actionLinkNode = h(
                        "a",
                        {
                          className: "cms-social-link cms-social-product-link",
                          href: "shop.html#" + encodeURIComponent(prodId),
                          onClick: preventLinkClick
                        },
                        "Shop " + prodDisplayName + " \u2192"
                      );
                    }

                    var invalidUrlNotice = hasInvalidUrl
                      ? h(
                          "div",
                          { className: "cms-social-url-warning", role: "alert" },
                          "Invalid Instagram link: storefront hides the badge and View Post link. Use an https://instagram.com /p/, /reel/, or /tv/ URL, or leave blank."
                        )
                      : null;

                    var customImageAlt = safeString(post.imageAlt, "");
                    var fallbackAltText = safeString(post.altText, "");
                    var imgAlt =
                      customImageAlt ||
                      fallbackAltText ||
                      (caption
                        ? "Instagram post: " + caption.slice(0, 80)
                        : "Y'allternative Living customer post");

                    return h(
                      "article",
                      { className: "cms-social-card", key: idx },
                      h(
                        "div",
                        { className: "cms-social-media" },
                        h("img", {
                          className: "cms-social-img",
                          src: imgUrl,
                          alt: imgAlt,
                          loading: "lazy"
                        }),
                        badgeNode
                      ),
                      h(
                        "div",
                        { className: "cms-social-body" },
                        h("div", { className: "cms-social-handle" }, handle),
                        caption ? h("p", { className: "cms-mini-card-copy" }, caption) : null,
                        prodName ? h("span", { className: "cms-journal-tag" }, prodName) : null,
                        customImageAlt
                          ? h(
                              "p",
                              { className: "cms-muted-note cms-social-alt-note" },
                              "Alt: " + customImageAlt
                            )
                          : null,
                        invalidUrlNotice,
                        actionLinkNode
                      )
                    );
                  })
                )
              : h("p", { className: "cms-muted-note" }, "No backup social posts added yet.")
          )
        )
      );
    }
  });

  // =========================================================================
  // Registration & Exports
  // =========================================================================

  var ALL_PREVIEWS = {
    products: ProductPreview,
    journal: JournalPreview,
    storeConfig: StoreConfigPreview,
    events: EventsPreview,
    reviews: ReviewsPreview,
    content: ContentPreview,
    quiz: QuizPreview,
    socialFeed: SocialFeedPreview
  };

  if (root.CMS && typeof root.CMS.registerPreviewTemplate === "function") {
    Object.keys(ALL_PREVIEWS).forEach(function (name) {
      root.CMS.registerPreviewTemplate(name, ALL_PREVIEWS[name]);
    });
  }

  root.YL_CMS_PREVIEWS = Object.assign({}, ALL_PREVIEWS, {
    setCatalogData: setCatalogData,
    resetCatalogData: resetCatalogData,
    sanitizeImageUrl: sanitizeImageUrl,
    sanitizeLinkUrl: sanitizeLinkUrl
  });

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      ProductPreview: ProductPreview,
      JournalPreview: JournalPreview,
      StoreConfigPreview: StoreConfigPreview,
      EventsPreview: EventsPreview,
      ReviewsPreview: ReviewsPreview,
      ContentPreview: ContentPreview,
      QuizPreview: QuizPreview,
      SocialFeedPreview: SocialFeedPreview,
      ALL_PREVIEWS: ALL_PREVIEWS,
      CATEGORY_MAP: CATEGORY_MAP,
      TAG_MAP: TAG_MAP,
      SEARCH_CHIP_ICON_SPECS: SEARCH_CHIP_ICON_SPECS,
      sanitizeImageUrl: sanitizeImageUrl,
      sanitizeLinkUrl: sanitizeLinkUrl,
      setCatalogData: setCatalogData,
      resetCatalogData: resetCatalogData
    };
  }
})();
