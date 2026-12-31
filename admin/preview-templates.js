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

  const root =
    typeof window !== "undefined" ? window : typeof global !== "undefined" ? global : this;

  if (!root.CMS || typeof root.CMS.registerPreviewTemplate !== "function") {
    if (typeof module === "undefined") return;
  }
  if (typeof root.createClass !== "function" || typeof root.h !== "function") {
    if (typeof module === "undefined") return;
  }

  const h = root.h;
  const createClass = root.createClass;

  function el(tag) {
    return (props, ...children) => {
      return h(tag, typeof props === "string" ? { className: props } : props, ...children);
    };
  }
  const hDiv = el("div");
  const hSpan = el("span");
  const hP = el("p");

  function renderPreviewAlert(baseClass, extraClass, title, items, copy) {
    return hDiv(
      { className: baseClass + (extraClass ? " " + extraClass : ""), role: "alert" },
      hDiv(baseClass + "-title", title),
      copy ? hP(baseClass + "-copy", copy) : null,
      h("ul", { className: baseClass + "-list" }, items)
    );
  }

  function renderIssueItems(issues) {
    return issues.map((issue, idx) => {
      return h(
        "li",
        { key: issue.ruleId || idx },
        issue.message + (issue.fix ? " " + issue.fix : "")
      );
    });
  }

  // Register storefront and preview stylesheets with Sveltia CMS preview frame
  if (root.CMS && typeof root.CMS.registerPreviewStyle === "function") {
    root.CMS.registerPreviewStyle("/assets/css/styles.css");
    root.CMS.registerPreviewStyle("/admin/preview.css");
  }

  function loadShared(globalName, modulePath, fallback) {
    try {
      return (
        (root && root[globalName]) ||
        (typeof require === "function" ? require(modulePath) : fallback || null)
      );
    } catch {
      return null;
    }
  }

  // Resolve shared storefront, Markdown, dispatch, workshop, and product card helpers
  const sharedMarkdown = loadShared("YL_MARKDOWN", "../assets/js/markdown.js");
  const sharedUtils = loadShared("YL_UTILS", "../assets/js/storefront-utils.js");
  const sharedDispatch = loadShared("YL_DISPATCH", "../assets/js/dispatch.js");
  const sharedWorkshopUtils = loadShared("YL_WORKSHOP_UTILS", "../assets/js/workshop-utils.js");

  // Resolve shared CMS validation rules dynamically (cms-validation-rules.js loads after preview-templates.js in admin/index.html)
  function getValidationRules() {
    return loadShared("CmsValidationRules", "./cms-validation-rules.js");
  }

  const sharedCardUtils = loadShared(
    "YL_CARD_UTILS",
    "../assets/js/product-card-utils.js",
    sharedUtils
  );

  const CATEGORY_MAP = {
    apparel: "Apparel",
    salves: "Salves & Balms",
    body: "Body & Skin",
    soaks: "Soaks",
    potions: "Potions & Spellwork",
    ritual: "Ritual & Home",
    "gift-sets": "Gift Sets",
    "gift-cards": "Gift Cards"
  };

  const TAG_MAP = {
    vegan: "Vegan",
    "sensitive-safe": "Sensitive Skin Safe",
    unscented: "Unscented",
    "essential-oil-free": "Essential Oil Free",
    "cruelty-free": "Cruelty-Free",
    organic: "Organic Ingredients",
    "locally-sourced": "Locally Sourced",
    "instant-delivery": "Instant Delivery"
  };

  const ALLERGEN_MAP = (sharedCardUtils && sharedCardUtils.ALLERGEN_MAP) || {};

  const FREE_GIFT_ALLERGEN_LABELS = {
    "tree-nuts": "Contains Tree Nuts (Almond Oil)",
    beeswax: "Contains Beeswax",
    "essential-oils": "Contains Essential Oils",
    lanolin: "Contains Lanolin",
    "baking-soda": "Contains Baking Soda",
    sls: "Contains SLS"
  };

  function resolveFreeGiftAllergenLabel(code) {
    if (typeof code !== "string") return "";
    const key = code.trim();
    if (!key) return "";
    if (Object.prototype.hasOwnProperty.call(FREE_GIFT_ALLERGEN_LABELS, key)) {
      return FREE_GIFT_ALLERGEN_LABELS[key];
    }
    if (Object.prototype.hasOwnProperty.call(ALLERGEN_MAP, key)) {
      return "Contains " + ALLERGEN_MAP[key];
    }
    return key;
  }

  const PLACEHOLDER_IMAGE = "/assets/img/placeholder-coming-soon-1200.png";
  const MAX_GALLERY_DOTS = 8;
  const MAX_INGREDIENTS = 100;
  const MAX_TAG_PILLS = 20;
  const MAX_VARIANTS = 30;
  const MAX_SIZE_ROWS = 20;
  const MAX_ALLERGENS = 20;
  const MAX_PAIRS_WITH = 12;
  const MAX_MARKDOWN_BLOCKS = 120;
  const MAX_LIST_ITEMS = 40;
  const MAX_FAQ_ITEMS = 30;
  const MAX_QUIZ_QUESTIONS = 10;
  const MAX_QUIZ_OPTIONS = 12;
  const MAX_SOCIAL_POSTS = 24;
  const LOW_STOCK_THRESHOLD = 5;

  // =========================================================================
  // Shared Catalog & Product Data Store (fetched from assets/data/*.json)
  // =========================================================================

  const catalogState = {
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
  const catalogListeners = [];
  let catalogLoadGen = 0;

  function initDefaultCategories() {
    const map = Object.create(null);
    Object.keys(CATEGORY_MAP).forEach((k) => {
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
    for (let i = 0; i < catalogListeners.length; i++) {
      const inst = catalogListeners[i];
      if (typeof inst?.setState === "function") {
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
      const nextCats = initDefaultCategories();
      cfg.categories.slice(0, 60).forEach((c) => {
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
      const nextConcerns = Object.create(null);
      cfg.concerns.slice(0, 60).forEach((c) => {
        if (c && typeof c === "object" && typeof c.id === "string" && c.id.trim()) {
          nextConcerns[c.id.trim()] = c;
        }
      });
      catalogState.concernsById = nextConcerns;
    }
    if (Array.isArray(cfg.sales)) {
      const nextSales = Object.create(null);
      cfg.sales.slice(0, 60).forEach((s) => {
        if (s && typeof s === "object" && typeof s.category === "string" && s.category.trim()) {
          const pct = Number(s.percentOff);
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
      const nextBundles = Object.create(null);
      cfg.bundles.slice(0, 60).forEach((b) => {
        if (b && typeof b === "object" && typeof b.id === "string" && b.id.trim()) {
          nextBundles[b.id.trim()] = b;
        }
      });
      catalogState.bundlesById = nextBundles;
    }
    if (Array.isArray(cfg.volumePricing)) {
      const nextVolume = [];
      cfg.volumePricing.slice(0, 60).forEach((r) => {
        if (!r || typeof r !== "object") return;
        if (typeof r.category !== "string" || !r.category.trim()) return;
        const unitPrice = Number(r.unitPrice);
        if (!isFinite(unitPrice) || unitPrice < 0) return;
        let minQty = parseInt(r.minQuantity, 10);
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
          unitPrice,
          label: typeof r.label === "string" && r.label.trim() ? r.label.trim() : "",
          enabled: r.enabled !== false
        });
      });
      catalogState.volumePricing = nextVolume;
    }
  }

  function applyContentData(contentData) {
    if (!contentData || typeof contentData !== "object") return;
    const rawSite =
      contentData.site && typeof contentData.site === "object" ? contentData.site : contentData;
    const cleanSite = Object.create(null);
    [
      "enableLoyaltyPoints",
      "loyaltyPointsName",
      "loyaltyPointsSingular",
      "loyaltyPointsPerDollar",
      "loyaltyBadgeEmoji"
    ].forEach((k) => {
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
      const cleanRitualDefaults = Object.create(null);
      if (Object.prototype.hasOwnProperty.call(rawSite.ritualDefaults, "title")) {
        const defaultRitualTitle = safeString(rawSite.ritualDefaults.title);
        if (defaultRitualTitle) {
          cleanRitualDefaults.title = defaultRitualTitle;
        }
      }
      cleanSite.ritualDefaults = cleanRitualDefaults;
    }
    catalogState.content = { site: cleanSite };
  }

  function applyProductsData(prodData) {
    const list = Array.isArray(prodData)
      ? prodData
      : prodData && Array.isArray(prodData.products)
        ? prodData.products
        : null;
    if (!list) return;
    const nextMap = Object.create(null);
    list.slice(0, 200).forEach((p) => {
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
    const gen = catalogLoadGen;

    const fetches = [
      fetch("/assets/data/catalog-config.json", { credentials: "same-origin" })
        .then((res) => {
          return res && res.ok ? res.json() : null;
        })
        .then((json) => {
          if (gen === catalogLoadGen && json) applyCatalogConfig(json);
        })
        .catch(() => {
          /* graceful offline/test fallback */
        }),
      fetch("/assets/data/products.json", { credentials: "same-origin" })
        .then((res) => {
          return res && res.ok ? res.json() : null;
        })
        .then((json) => {
          if (gen === catalogLoadGen && json) applyProductsData(json);
        })
        .catch(() => {
          /* graceful offline/test fallback */
        }),
      fetch("/assets/data/content.json", { credentials: "same-origin" })
        .then((res) => {
          return res && res.ok ? res.json() : null;
        })
        .then((json) => {
          if (gen === catalogLoadGen && json) applyContentData(json);
        })
        .catch(() => {
          /* graceful offline/test fallback */
        })
    ];

    Promise.all(fetches).then(() => {
      if (gen !== catalogLoadGen) return;
      catalogState.loaded = true;
      catalogState.loading = false;
      notifyCatalogListeners();
    });
  }

  function subscribeCatalog(inst) {
    if (!catalogListeners.includes(inst)) {
      catalogListeners.push(inst);
    }
    loadCatalogDataOnce();
  }

  function unsubscribeCatalog(inst) {
    const idx = catalogListeners.indexOf(inst);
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

  function resolveCategoryLabel(categoryId, localCategoriesById) {
    if (typeof categoryId !== "string" || !categoryId.trim()) return "Apothecary";
    const id = categoryId.trim();
    const localLabel = localCategoriesById ? safeLookup(localCategoriesById, id, null) : null;
    if (typeof localLabel === "string" && localLabel.trim()) return localLabel.trim();
    const liveLabel = safeLookup(catalogState.categories, id, null);
    if (typeof liveLabel === "string" && liveLabel) return liveLabel;
    const defaultLabel = safeLookup(CATEGORY_MAP, id, null);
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
    const cleanId = concernId.trim();
    if (!cleanId) return "";
    const concern =
      (localConcernsById ? safeLookup(localConcernsById, cleanId, null) : null) ||
      resolveConcernById(cleanId);
    if (concern && typeof concern === "object") {
      const label = safeString(concern.name);
      const icon = safeString(concern.icon);
      if (label) return (icon ? icon + " " : "") + label;
    }
    return cleanId;
  }

  function preventLinkClick(e) {
    if (typeof e?.preventDefault === "function") e.preventDefault();
  }

  function resolveEntryData(props) {
    const entry = props && props.entry;
    const data =
      typeof entry?.toJS === "function" ? entry.toJS().data : (entry && entry.data) || {};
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
    let url = rawUrl.replace(/[\x00-\x1f\x7f]/g, "").trim();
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
    const trimmed = rawPath.trim();
    if (sanitizeImageUrl(trimmed) === PLACEHOLDER_IMAGE) return PLACEHOLDER_IMAGE;
    const asset = typeof getAsset === "function" ? getAsset(trimmed) : null;
    const url = asset ? asset.url || asset.toString() : trimmed;
    return sanitizeImageUrl(url);
  }

  function sanitizeLinkUrl(rawUrl) {
    if (typeof rawUrl !== "string") return "";
    // eslint-disable-next-line no-control-regex
    const url = rawUrl.replace(/[\x00-\x1f\x7f]/g, "").trim();
    if (!url || url.startsWith("//")) return "";
    if (/^(?:https?:\/\/|mailto:)/i.test(url) || url.startsWith("/")) return url;
    if (/^[a-zA-Z0-9._/-]+(?:\?[a-zA-Z0-9._&=%+-]+)?(?:#[a-zA-Z0-9._-]+)?$/.test(url))
      return "/" + url;
    return "";
  }

  function clampRating(val) {
    const num = Number(val);
    if (!isFinite(num)) return 5;
    return Math.max(0, Math.min(5, num));
  }

  function getStarCount(val) {
    return Math.round(clampRating(val));
  }

  function renderStarsText(val) {
    const fullCount = getStarCount(val);
    return "★★★★★".slice(0, fullCount) + "☆☆☆☆☆".slice(fullCount, 5);
  }

  function renderStarsNode(val, className) {
    const fullCount = getStarCount(val);
    const resolvedClass = className === undefined ? "stars" : className;
    const props = {
      "data-stars": String(fullCount),
      "aria-hidden": "true"
    };
    if (resolvedClass) {
      props.className = resolvedClass;
    }
    return hSpan(props, renderStarsText(fullCount));
  }

  const isOptionSoldOut = sharedCardUtils.isOptionSoldOut;
  const isSoldOutProduct = sharedCardUtils.isSoldOutProduct;
  const getCardFlag = sharedCardUtils.getCardFlag;
  const cardHasPicker = sharedCardUtils.cardHasPicker;
  const cardDefaultOptionIndex = sharedCardUtils.cardDefaultOptionIndex;

  function formatCompactMoney(val) {
    const n = Number(val);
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
    let basePrice = Number(data && data.price);
    if (!isFinite(basePrice) || basePrice < 0) basePrice = 0;

    let activeSale = false;
    let saleLabel = "";
    let effectiveBase = basePrice;
    let originalBase = NaN;

    const rawSale = data && data.sale;
    if (rawSale && typeof rawSale === "object") {
      const explicitSalePrice = Number(rawSale.price);
      if (isFinite(explicitSalePrice) && explicitSalePrice > 0) {
        activeSale = true;
        saleLabel = safeString(rawSale.label, "Sale");
        originalBase = basePrice;
        effectiveBase = explicitSalePrice;
      } else {
        activeSale = true;
        saleLabel = safeString(rawSale.label, "Sale");
        const preBakedOrig = Number(data && data.originalPrice);
        if (isFinite(preBakedOrig) && preBakedOrig > basePrice) {
          originalBase = preBakedOrig;
        }
      }
    } else if (rawSale) {
      activeSale = true;
      saleLabel = "Sale";
      const origNum = Number(data && data.originalPrice);
      if (isFinite(origNum) && origNum > basePrice) {
        originalBase = origNum;
      }
    } else if (typeof data?.category === "string" && data.category.trim()) {
      const catSale = safeLookup(catalogState.salesByCategory, data.category.trim(), null);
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

    const delta =
      typeof selectedOption?.priceDelta === "number" && isFinite(selectedOption.priceDelta)
        ? selectedOption.priceDelta
        : 0;

    const vp = sharedCardUtils.resolveVariantSalePricing(
      effectiveBase,
      originalBase,
      delta,
      activeSale
    );

    return {
      activeSale,
      saleLabel,
      effectiveBase,
      effectivePrice: vp.price,
      showStrike: vp.showStrike,
      originalPrice: vp.showStrike ? vp.originalPrice : NaN
    };
  }

  function syncPreviewDocumentTheme(props, theme) {
    try {
      const doc = (props && props.document) || (typeof document !== "undefined" ? document : null);
      if (doc && doc.documentElement && typeof doc.documentElement.setAttribute === "function") {
        doc.documentElement.setAttribute("data-theme", theme === "light" ? "light" : "dark");
      }
    } catch {
      /* ignore cross-document errors */
    }
  }

  function renderPreviewToolbar(label, theme, onSelectTheme) {
    return hDiv(
      "cms-preview-toolbar",
      hDiv(
        "cms-preview-header",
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
      hDiv(
        { className: "cms-preview-theme-switch", role: "group", "aria-label": "Preview theme" },
        h(
          "button",
          {
            type: "button",
            className: "cms-preview-theme-btn" + (theme === "dark" ? " is-active" : ""),
            "aria-pressed": theme === "dark" ? "true" : "false",
            onClick: () => {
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
            onClick: () => {
              onSelectTheme("light");
            }
          },
          "Light"
        )
      )
    );
  }

  function createPreviewClass(spec) {
    const withCatalog = Boolean(spec.subscribeCatalog);
    const def = {
      getInitialState: function () {
        const state = { previewTheme: "dark" };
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
    const previewTheme = inst.state && inst.state.previewTheme === "light" ? "light" : "dark";
    syncPreviewDocumentTheme(inst.props, previewTheme);
    return hDiv(
      { className: "cms-preview-wrapper", "data-preview-theme": previewTheme },
      renderPreviewToolbar(label, previewTheme, (nextTheme) => {
        inst.setState({ previewTheme: nextTheme });
      }),
      ...children
    );
  }

  function renderSectionCard(opts, ...children) {
    const props = Object.assign(
      { className: opts.className ? "cms-section-card " + opts.className : "cms-section-card" },
      opts.props
    );
    const heading = opts.title
      ? h("h2", { className: "cms-section-title" }, opts.title)
      : opts.subtitle
        ? h("h3", { className: "cms-section-subtitle" }, opts.subtitle)
        : null;
    return h(
      "section",
      props,
      opts.beforeHeader || null,
      opts.eyebrow ? hDiv("cms-section-eyebrow", opts.eyebrow) : null,
      heading,
      ...children
    );
  }

  // =========================================================================
  // 1. ProductPreview (Card + Collapsible PDP Detail Summary)
  // =========================================================================

  function renderPdpDetailsSection(data) {
    const sections = [];

    // a. Scent & Scent Profile
    const scentSummary = safeString(data.scent);
    const sp =
      data.scentProfile && typeof data.scentProfile === "object" ? data.scentProfile : null;
    const top = sp ? safeString(sp.top) : "";
    const heart = sp ? safeString(sp.heart) : "";
    const base = sp ? safeString(sp.base) : "";
    const intensity = sp ? safeString(sp.intensity) : "";
    const rawScoreVal = sp ? sp.intensityScore : undefined;
    const hasRawScore =
      (typeof rawScoreVal === "number" && isFinite(rawScoreVal)) ||
      (typeof rawScoreVal === "string" &&
        rawScoreVal.trim() !== "" &&
        isFinite(Number(rawScoreVal)));
    const scoreNum = hasRawScore ? Number(rawScoreVal) : NaN;
    const isUnscented = intensity === "Unscented" || (hasRawScore && scoreNum === 0);
    const hasScore = isUnscented || (hasRawScore && scoreNum > 0);
    const clampedScore = isUnscented
      ? 0
      : hasScore
        ? Math.max(1, Math.min(5, Math.round(scoreNum)))
        : 0;

    if (scentSummary || top || heart || base || intensity || hasScore) {
      const noteRows = [];
      if (scentSummary) {
        noteRows.push(
          hDiv(
            { className: "cms-pdp-note-row", key: "scent" },
            h("strong", null, "Scent: "),
            scentSummary
          )
        );
      }
      if (top) {
        noteRows.push(
          hDiv({ className: "cms-pdp-note-row", key: "top" }, h("strong", null, "Top: "), top)
        );
      }
      if (heart) {
        noteRows.push(
          hDiv({ className: "cms-pdp-note-row", key: "heart" }, h("strong", null, "Heart: "), heart)
        );
      }
      if (base) {
        noteRows.push(
          hDiv({ className: "cms-pdp-note-row", key: "base" }, h("strong", null, "Base: "), base)
        );
      }
      let intensityEl = null;
      if (intensity || hasScore) {
        const dots = [];
        for (let d = 1; d <= 5; d++) {
          dots.push(
            hSpan({
              key: d,
              className: "cms-intensity-dot" + (d <= clampedScore ? " is-filled" : ""),
              "aria-hidden": "true"
            })
          );
        }
        const intensityLabelText = isUnscented
          ? "Intensity: Unscented (0/5)"
          : "Intensity: " + (intensity || clampedScore + "/5");
        const intensityValueText = isUnscented
          ? "Unscented (0 out of 5)"
          : (intensity ? intensity + " (" : "") +
            clampedScore +
            " out of 5" +
            (intensity ? ")" : "");
        intensityEl = hDiv(
          {
            className: "cms-pdp-intensity",
            role: hasScore ? "meter" : undefined,
            "aria-label": hasScore ? "Scent intensity" : undefined,
            "aria-valuemin": hasScore ? 0 : undefined,
            "aria-valuemax": hasScore ? 5 : undefined,
            "aria-valuenow": hasScore ? clampedScore : undefined,
            "aria-valuetext": hasScore ? intensityValueText : undefined
          },
          hSpan("cms-pdp-intensity-label", intensityLabelText),
          hasScore ? hSpan("cms-intensity-dots", dots) : null
        );
      }
      const unscentedNoteEl = isUnscented
        ? hP(
            "cms-pdp-copy cms-pdp-unscented-note",
            "Naturally unscented and free from added essential oils or synthetic fragrances. Perfect for sensitive skin."
          )
        : null;
      sections.push(
        hDiv(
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
      const ug = data.usageGuide;
      const howToApply = safeString(ug.howToApply);
      const storage = safeString(ug.storage);
      const patchTest = safeString(ug.patchTest);
      if (howToApply || storage || patchTest) {
        sections.push(
          hDiv(
            { className: "cms-pdp-block", key: "usage" },
            h("h4", { className: "cms-pdp-heading" }, "How to Use & Storage"),
            howToApply ? hP("cms-pdp-copy", h("strong", null, "How to Apply: "), howToApply) : null,
            storage ? hP("cms-pdp-copy", h("strong", null, "Storage: "), storage) : null,
            patchTest ? hP("cms-pdp-copy", h("strong", null, "Patch Test: "), patchTest) : null
          )
        );
      }
    }

    // c. Size Chart
    if (data.sizeChart && typeof data.sizeChart === "object") {
      const fitNote = safeString(data.sizeChart.fitNote);
      const rows = Array.isArray(data.sizeChart.rows)
        ? data.sizeChart.rows
            .filter((r) => {
              return r && typeof r === "object";
            })
            .slice(0, MAX_SIZE_ROWS)
        : [];
      if (fitNote || rows.length > 0) {
        const tableEl =
          rows.length > 0
            ? hDiv(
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
                    rows.map((r, idx) => {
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
          hDiv(
            { className: "cms-pdp-block", key: "sizeChart" },
            h("h4", { className: "cms-pdp-heading" }, "Size Chart"),
            fitNote ? hP("cms-pdp-copy", fitNote) : null,
            tableEl
          )
        );
      }
    }

    // d. Allergens
    if (Array.isArray(data.allergens) && data.allergens.length > 0) {
      const allergenChips = data.allergens
        .filter((a) => {
          return typeof a === "string" && a.trim().length > 0;
        })
        .slice(0, MAX_ALLERGENS)
        .map((a, idx) => {
          const key = a.trim();
          const label = safeLookup(ALLERGEN_MAP, key, key);
          return hSpan({ className: "cms-allergen-pill", key: idx }, String(label));
        });
      if (allergenChips.length > 0) {
        sections.push(
          hDiv(
            { className: "cms-pdp-block", key: "allergens" },
            h("h4", { className: "cms-pdp-heading" }, "Allergens"),
            hDiv("cms-pdp-chips", allergenChips)
          )
        );
      }
    }

    // e. Pairs With
    if (Array.isArray(data.pairsWith) && data.pairsWith.length > 0) {
      const pairChips = data.pairsWith
        .filter((pid) => {
          return typeof pid === "string" && pid.trim().length > 0;
        })
        .slice(0, MAX_PAIRS_WITH)
        .map((pid, idx) => {
          const cleanId = pid.trim();
          const linked = resolveProductById(cleanId);
          const label = typeof linked?.name === "string" ? linked.name : cleanId;
          return hSpan({ className: "cms-pair-pill", key: idx }, label);
        });
      if (pairChips.length > 0) {
        const siteRitualDefaults =
          catalogState.content &&
          catalogState.content.site &&
          catalogState.content.site.ritualDefaults;
        const defaultRitualTitle =
          siteRitualDefaults && typeof siteRitualDefaults === "object"
            ? safeString(siteRitualDefaults.title, "Botanical Pairing")
            : "Botanical Pairing";
        const ritualTitle = safeString(data.ritualTitle, defaultRitualTitle);
        sections.push(
          hDiv(
            { className: "cms-pdp-block", key: "pairsWith" },
            h("h4", { className: "cms-pdp-heading" }, "Complete the Ritual: " + ritualTitle),
            hDiv("cms-pdp-chips", pairChips)
          )
        );
      }
    }

    if (!sections.length) return null;

    return h(
      "details",
      { className: "cms-pdp-details", open: true },
      h("summary", { className: "cms-pdp-summary" }, "Product Detail Page Preview"),
      hDiv("cms-pdp-body", sections)
    );
  }

  const ProductPreview = createPreviewClass({
    subscribeCatalog: true,
    initialState: { activeImageIndex: 0, selectedVariantIndex: null },

    render: function () {
      const self = this;
      const data = resolveEntryData(this.props);
      const getAsset = this.props && this.props.getAsset;

      // Title, Blurb & Main Image Alt (Type guarded to avoid React child object errors)
      const nameText = safeString(data.name, "Untitled Product");
      const blurbText = safeString(data.blurb, "No description provided yet.");
      const imageAltText = safeString(data.imageAlt, nameText);

      // 1. Product Images & Gallery (preserve per-photo alt text, dedupe by resolved URL)
      const rawImages = [];
      if (typeof data.image === "string" && data.image.trim()) {
        rawImages.push({
          rawSrc: data.image.trim(),
          alt: imageAltText
        });
      }
      if (Array.isArray(data.images)) {
        data.images.forEach((img) => {
          const src =
            typeof img === "string"
              ? img.trim()
              : typeof img?.photo === "string"
                ? img.photo.trim()
                : "";
          if (!src) return;
          const alt = img && typeof img === "object" ? safeString(img.alt, nameText) : nameText;
          rawImages.push({ rawSrc: src, alt });
        });
      }

      const resolvedImages = [];
      const seenUrls = Object.create(null);
      rawImages.forEach((item) => {
        const resolvedSrc = resolveAssetUrl(getAsset, item.rawSrc);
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

      let activeIdx = parseInt(this.state && this.state.activeImageIndex, 10) || 0;
      if (activeIdx < 0 || activeIdx >= resolvedImages.length) {
        activeIdx = 0;
      }
      const currentImage = resolvedImages[activeIdx];

      let galleryDots = null;
      if (resolvedImages.length > 1) {
        const displayCount = Math.min(resolvedImages.length, MAX_GALLERY_DOTS);
        const dots = [];
        for (let dIdx = 0; dIdx < displayCount; dIdx++) {
          ((idx) => {
            dots.push(
              h("button", {
                key: idx,
                type: "button",
                className: "card-gallery-dot" + (idx === activeIdx ? " active" : ""),
                "aria-label": "View photo " + (idx + 1) + " of " + resolvedImages.length,
                "aria-pressed": idx === activeIdx ? "true" : "false",
                onClick: (e) => {
                  preventLinkClick(e);
                  self.setState({ activeImageIndex: idx });
                }
              })
            );
          })(dIdx);
        }
        galleryDots = hDiv("card-gallery-dots", dots);
      }

      // 2. Category Eyebrow (Dynamic catalog-config.json lookup with safe fallback)
      const catLabel = resolveCategoryLabel(data.category);

      // 3. Tag Pills (Excludes "bestseller" to match assets/js/main.js)
      let tagPills = null;
      if (Array.isArray(data.tags) && data.tags.length > 0) {
        const pills = data.tags
          .filter((tagKey) => {
            return typeof tagKey === "string" && tagKey.length > 0 && tagKey !== "bestseller";
          })
          .slice(0, MAX_TAG_PILLS)
          .map((tagKey) => {
            const tagLabel = safeLookup(TAG_MAP, tagKey, tagKey);
            return hSpan({ className: "tag-pill", key: tagKey }, String(tagLabel));
          });
        if (pills.length > 0) {
          tagPills = hDiv("tag-pills", pills);
        }
      }

      // 3b. Featured Badge & Vibe / Concern Chips
      const featuredBadgeEl =
        data.featured === true ? hSpan("cms-featured-badge", "★ Featured") : null;

      let concernChipsEl = null;
      if (Array.isArray(data.concerns) && data.concerns.length > 0) {
        const concernPills = data.concerns
          .filter((cid) => {
            return typeof cid === "string" && cid.trim().length > 0;
          })
          .slice(0, MAX_TAG_PILLS)
          .map((cid, idx) => {
            return hSpan(
              { className: "cms-filter-chip cms-vibe-chip", key: cid.trim() + "-" + idx },
              formatConcernLabel(cid)
            );
          });
        if (concernPills.length > 0) {
          concernChipsEl = hDiv("cms-chip-list cms-product-concerns", concernPills);
        }
      }

      // 4. Star Rating (Safe number parsing & bounds clamping)
      let ratingEl = null;
      if (data.rating && typeof data.rating === "object") {
        let ratingVal = Number(data.rating.value);
        let ratingCount = parseInt(data.rating.count, 10);
        if (!isFinite(ratingVal)) ratingVal = 5;
        if (!isFinite(ratingCount) || ratingCount < 1) ratingCount = 0;

        if (ratingCount >= 1) {
          ratingVal = Math.max(0, Math.min(5, ratingVal));
          const reviewSuffix = ratingCount === 1 ? " review" : " reviews";
          const ratingText = ratingVal.toFixed(1) + " · " + ratingCount + reviewSuffix;

          ratingEl = hDiv(
            "card-rating",
            renderStarsNode(ratingVal, ""),
            hSpan("card-rating-count", ratingText)
          );
        }
      }

      // 5. Draft Banner
      const isDraft = data.draft === true;
      const draftBannerEl = isDraft
        ? hDiv(
            { className: "cms-banner-bar cms-banner-draft", role: "status" },
            h("strong", null, "Draft — "),
            "Hidden from the live store, search, feeds, sitemap, and gift sets until Save as draft is turned off."
          )
        : null;

      // 6. Variants Selector (Shared cardHasPicker + first in-stock default option + storefront radio pills)
      let variantOptions = [];
      if (data.variants && Array.isArray(data.variants.options)) {
        variantOptions = data.variants.options
          .filter((opt) => {
            return opt && typeof opt === "object";
          })
          .slice(0, MAX_VARIANTS);
      }
      const hasVariants = variantOptions.length > 0;
      const cardProduct = hasVariants
        ? Object.assign({}, data, { variants: { options: variantOptions } })
        : data;
      const isSoldOut = isSoldOutProduct(cardProduct);
      const showPicker = cardHasPicker(cardProduct);
      const defaultOptIdx = cardDefaultOptionIndex(cardProduct);

      const rawSelectedIdx = this.state ? this.state.selectedVariantIndex : null;
      const parsedSelectedIdx =
        rawSelectedIdx !== null && rawSelectedIdx !== undefined
          ? parseInt(rawSelectedIdx, 10)
          : NaN;
      const selectedOptIdx =
        isFinite(parsedSelectedIdx) &&
        parsedSelectedIdx >= 0 &&
        parsedSelectedIdx < variantOptions.length &&
        !isOptionSoldOut(variantOptions[parsedSelectedIdx])
          ? parsedSelectedIdx
          : defaultOptIdx >= 0
            ? defaultOptIdx
            : 0;
      const selectedOption = showPicker && hasVariants ? variantOptions[selectedOptIdx] : null;
      const selectedOptionSoldOut = !!(selectedOption && isOptionSoldOut(selectedOption));

      // 7. Pricing Math (sale.price + active category sales + shared variant strikethrough suppression)
      const pricing = computeProductPricing(data, selectedOption);

      let variantPicker = null;
      if (showPicker) {
        const variantGroupName = safeString(data.variants && data.variants.name, "Option");
        const pricesDiffer = variantOptions.some((opt) => {
          return (
            typeof opt?.priceDelta === "number" && isFinite(opt.priceDelta) && opt.priceDelta !== 0
          );
        });
        const radioName = "cms-variant-" + safeString(data.id, "preview");
        const optionPills = variantOptions.map((opt, idx) => {
          const label = safeString(opt.label, "Option " + (idx + 1));
          const optOut = isOptionSoldOut(opt);
          const delta =
            typeof opt.priceDelta === "number" && isFinite(opt.priceDelta) ? opt.priceDelta : 0;
          const optPrice = Math.max(0, pricing.effectiveBase + delta);
          const isChecked = !optOut && idx === selectedOptIdx;
          let suffixEl = null;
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
              onChange: () => {
                if (!optOut) {
                  self.setState({ selectedVariantIndex: idx });
                }
              }
            }),
            hSpan(null, label, suffixEl ? " " : null, suffixEl)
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

      let priceString = "$" + pricing.effectivePrice.toFixed(2);
      if (hasVariants && variantOptions.length > 1 && !selectedOption) {
        priceString = "From " + priceString;
      }

      let priceEl = hSpan("price", priceString);
      if (pricing.showStrike && isFinite(pricing.originalPrice)) {
        priceEl = hSpan(
          "price",
          priceString + " ",
          h("s", { className: "original-price" }, "$" + pricing.originalPrice.toFixed(2))
        );
      }

      // 8. Volume Pricing Note & Alt-Points Loyalty Badge (recalculated per selected variant)
      const unavailable = !!data.comingSoon || isSoldOut;
      let volumeNoteEl = null;
      if (!unavailable) {
        const volumeProduct = Object.assign({}, cardProduct, { price: pricing.effectiveBase });
        const vRule = getMatchingVolumeRuleForPreview(
          volumeProduct,
          selectedOption ? selectedOption.label : undefined
        );
        if (vRule) {
          const promoFormatted = safeString(
            vRule.label,
            vRule.minQuantity + "+ for " + formatCompactMoney(vRule.unitPrice) + " each"
          );
          volumeNoteEl = hP(
            "volume-pricing-note",
            formatCompactMoney(pricing.effectivePrice) +
              " each · " +
              promoFormatted +
              " (Mix & Match)"
          );
        }
      }

      const loyalty = resolveLoyaltyConfig();
      let cardMetaEl = null;
      if (loyalty && loyalty.enabled) {
        const earnedPts =
          typeof sharedUtils?.loyaltyPointsForPrice === "function"
            ? sharedUtils.loyaltyPointsForPrice(pricing.effectivePrice, 1, loyalty)
            : Math.floor(Math.floor(pricing.effectivePrice) * loyalty.rate);
        const singularUnit = safeString(loyalty.singular);
        const loyaltyUnit = earnedPts === 1 && singularUnit ? singularUnit : loyalty.name;
        cardMetaEl = hDiv(
          "card-meta",
          hSpan(
            "alt-points-badge",
            loyalty.emoji + " Earn ",
            hSpan("pts-val", String(earnedPts)),
            " " + loyaltyUnit
          )
        );
      }

      // 7. Single priority photo flag (.card-flag in .card-media) + price-adjacent stock/batch badge
      const flagInfo = getCardFlag(
        cardProduct,
        pricing.activeSale ? pricing.saleLabel || "Sale" : ""
      );
      const cardFlagEl = flagInfo ? hSpan(flagInfo.className, flagInfo.label) : null;

      let priceBadgeEl = null;
      if (data.comingSoon) {
        const batchDateText = safeString(data.estimatedBatchDate);
        if (batchDateText) {
          priceBadgeEl = hSpan("stock-badge badge-batch-date", "Batch: " + batchDateText);
        }
      } else if (!isSoldOut) {
        let lowStockCount = null;
        if (typeof selectedOption?.stock === "number" && isFinite(selectedOption.stock)) {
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
          priceBadgeEl = hSpan("stock-badge low-stock", "Only " + lowStockCount + " left");
        }
      }

      // 8. Action Button
      let buttonText = "Add to Cart";
      let buttonClass = "btn btn-primary btn-sm";
      let buttonDisabled = false;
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
      const actionButton = h(
        "button",
        { type: "button", className: buttonClass, disabled: buttonDisabled },
        buttonText
      );

      // 9. Ingredients (Sanitized children, bounds capped, includes ingredientsNote)
      let ingredientsEl = null;
      if (Array.isArray(data.ingredients) && data.ingredients.length > 0) {
        const ingredientItems = data.ingredients
          .filter((item) => {
            return item != null && typeof item !== "object";
          })
          .slice(0, MAX_INGREDIENTS)
          .map((item, idx) => {
            return h("li", { key: idx }, String(item));
          });
        if (ingredientItems.length > 0) {
          const ingredientsNoteText = safeString(data.ingredientsNote);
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
            ingredientsNoteText ? hP("ingredients-note", ingredientsNoteText) : null
          );
        }
      }

      // 11. Collapsible PDP Details Preview
      const pdpDetailsEl = renderPdpDetailsSection(data);

      const mediaImg = h("img", {
        src: currentImage.src,
        alt: currentImage.alt,
        loading: "lazy"
      });
      const mediaContent = galleryDots ? hDiv("card-gallery", mediaImg, galleryDots) : mediaImg;

      // Assemble Product Card + PDP Details
      return renderPreviewShell(
        this,
        "Live Storefront Preview",
        hDiv(
          "cms-preview-card-wrap",
          draftBannerEl,
          h(
            "article",
            { className: "card" },
            hDiv("card-media", mediaContent, cardFlagEl),
            hDiv(
              "card-body",
              hDiv("cms-card-eyebrow-row", hSpan("card-cat", catLabel), featuredBadgeEl),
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
              hP("card-blurb", blurbText),
              tagPills,
              concernChipsEl,
              ingredientsEl,
              hDiv(
                "card-foot",
                variantPicker,
                volumeNoteEl,
                cardMetaEl,
                hDiv("card-foot-row", hDiv("card-price-block", priceEl, priceBadgeEl), actionButton)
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
    let out = [];
    if (!Array.isArray(tokens)) return out;
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok || typeof tok !== "object") continue;
      const k = keyPrefix + "-" + i;
      if (tok.type === "text") {
        out.push(String(tok.text || ""));
      } else if (tok.type === "strong") {
        out.push(h("strong", { key: k }, renderInlineTokensToVdom(tok.children, k)));
      } else if (tok.type === "em") {
        out.push(h("em", { key: k }, renderInlineTokensToVdom(tok.children, k)));
      } else if (tok.type === "link") {
        const safeHref = sanitizeLinkUrl(tok.href);
        const linkChildren = renderInlineTokensToVdom(tok.children, k);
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
      return [hP({ key: "empty" }, "Start writing your Journal post on the left...")];
    }
    if (typeof sharedMarkdown?.parseMarkdown === "function") {
      const parsed = sharedMarkdown.parseMarkdown(rawContent, { headingLevel: 2 });
      const vdomBlocks = [];
      const limit = Math.min(parsed.length, MAX_MARKDOWN_BLOCKS);
      for (let i = 0; i < limit; i++) {
        const b = parsed[i];
        if (!b || typeof b !== "object") continue;
        if (b.type === "p") {
          vdomBlocks.push(hP({ key: "p-" + i }, renderInlineTokensToVdom(b.children, "p-" + i)));
        } else if (b.type === "hr") {
          vdomBlocks.push(h("hr", { key: "hr-" + i, className: "cms-journal-hr" }));
        } else if (b.type === "h") {
          const lvl = Math.max(2, Math.min(6, Number(b.level) || 2));
          vdomBlocks.push(
            h("h" + lvl, { key: "h-" + i }, renderInlineTokensToVdom(b.children, "h-" + i))
          );
        } else if (b.type === "ul" || b.type === "ol") {
          const listItems = Array.isArray(b.items) ? b.items : [];
          vdomBlocks.push(
            h(
              b.type,
              { key: b.type + "-" + i },
              listItems.map((itemTokens, idx) => {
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
        : [hP({ key: "empty" }, "Start writing your Journal post on the left...")];
    }

    // Graceful plain-text fallback if assets/js/markdown.js is unavailable
    return rawContent
      .replace(/\r\n?/g, "\n")
      .split(/\n{2,}/)
      .slice(0, MAX_MARKDOWN_BLOCKS)
      .map((para, idx) => {
        return hP({ key: "fb-" + idx }, para);
      });
  }

  function renderJournalFeaturedProduct(featuredProductId) {
    const cleanId = safeString(featuredProductId);
    if (!cleanId) return null;

    const product = resolveProductById(cleanId);
    if (!product) {
      return h(
        "aside",
        { className: "cms-journal-featured", "aria-label": "Featured Product" },
        hDiv(
          "cms-journal-featured-header",
          hSpan("cms-journal-featured-pill", "Featured in this Article"),
          h("h4", null, "Linked Product: " + cleanId)
        ),
        hP(
          "cms-journal-featured-note",
          "Product card will display automatically on the published post."
        )
      );
    }

    const pricing = computeProductPricing(product, null);
    const thumbUrl = sanitizeImageUrl(product.image);
    const catLabel = resolveCategoryLabel(product.category);
    const scentLabel = safeString(product.scent);
    const prodName = safeString(product.name, cleanId);
    const prodBlurb = safeString(product.blurb);
    const isGiftCard = safeString(product.id, cleanId) === "yallternative-gift-card";
    const isComingSoon = !!product.comingSoon;
    const isSoldOut = isSoldOutProduct(product);
    let ctaLabel = "+ Add to Cart";
    let ctaClass = "btn btn-primary btn-sm cms-preview-inert-btn";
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
      hDiv(
        "cms-journal-featured-header",
        hSpan("cms-journal-featured-pill", "Featured in this Article"),
        h("h4", null, "Small-Batch Botanical Care")
      ),
      hDiv(
        "cms-journal-featured-body",
        h("img", {
          className: "cms-journal-featured-thumb",
          src: thumbUrl,
          alt: prodName,
          width: 96,
          height: 96,
          loading: "lazy"
        }),
        hDiv(
          "cms-journal-featured-details",
          hDiv(
            "cms-journal-featured-badges",
            hSpan("cms-journal-tag", catLabel),
            scentLabel ? hSpan("cms-journal-tag", scentLabel) : null
          ),
          h("h5", { className: "cms-journal-featured-title" }, prodName),
          prodBlurb ? hP("cms-journal-featured-blurb", prodBlurb) : null,
          hDiv(
            "cms-journal-featured-foot",
            hSpan(
              "price",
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
            hSpan(ctaClass, ctaLabel)
          )
        )
      )
    );
  }

  const JOURNAL_MONTHS = [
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
    const str = String(iso ?? "");
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str);
    if (!m) return str;
    const monthIdx = Number(m[2]) - 1;
    const day = Number(m[3]);
    if (!(monthIdx >= 0 && monthIdx < 12) || !(day >= 1 && day <= 31)) return str;
    return JOURNAL_MONTHS[monthIdx] + " " + day + ", " + m[1];
  }

  const JournalPreview = createPreviewClass({
    subscribeCatalog: true,

    render: function () {
      const data = resolveEntryData(this.props);
      const getAsset = this.props && this.props.getAsset;

      const title = safeString(data.title, "Untitled Post");
      const excerpt = safeString(data.excerpt);
      const content = typeof data.content === "string" ? data.content : "";
      const dateStr = safeString(data.date);
      const isDraft = data.draft === true;

      const readingTime =
        safeString(data.readingTime) ||
        Math.max(1, Math.ceil(content.trim().split(/\s+/).filter(Boolean).length / 200)) +
          " min read";

      const draftBannerEl = isDraft
        ? hDiv(
            { className: "cms-banner-bar cms-banner-draft", role: "status" },
            h("strong", null, "Draft — "),
            "Hidden from the live store, RSS feed, search, and sitemap until Save as draft is turned off."
          )
        : null;

      let heroEl = null;
      if (typeof data.image === "string" && data.image.trim()) {
        const resolvedUrl = resolveAssetUrl(getAsset, data.image.trim());
        heroEl = h("img", {
          className: "cms-journal-hero",
          src: resolvedUrl,
          alt: safeString(data.imageAlt, "")
        });
      }

      let tagsEl = null;
      if (Array.isArray(data.tags) && data.tags.length > 0) {
        const tagNodes = data.tags
          .filter((t) => {
            return typeof t === "string" && t.trim().length > 0;
          })
          .slice(0, MAX_TAG_PILLS)
          .map((t, idx) => {
            return hSpan({ className: "cms-journal-tag", key: idx }, t.trim());
          });
        if (tagNodes.length) {
          tagsEl = hDiv("cms-journal-tags", tagNodes);
        }
      }

      const metaParts = [];
      if (dateStr) metaParts.push("Published on " + formatJournalDate(dateStr));
      metaParts.push(readingTime);

      const featuredProductEl = renderJournalFeaturedProduct(data.featuredProductId);

      return renderPreviewShell(
        this,
        "Live Journal Preview",
        h(
          "article",
          { className: "cms-journal-preview" },
          draftBannerEl,
          heroEl,
          hDiv(
            "cms-journal-inner",
            hDiv("cms-journal-meta", metaParts.join(" · ")),
            h("h1", { className: "cms-journal-title" }, title),
            tagsEl,
            excerpt ? hP("cms-journal-excerpt", excerpt) : null,
            hDiv("cms-journal-body", renderJournalMarkdown(content)),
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
    const text = safeString(rawAnswer, "");
    if (!text) return [];

    if (typeof sharedMarkdown?.parseMarkdown === "function") {
      const parsed = sharedMarkdown.parseMarkdown(text, { headingLevel: 3 });
      const blocks = [];
      const limit = Math.min(parsed.length, MAX_MARKDOWN_BLOCKS);
      for (let i = 0; i < limit; i++) {
        const b = parsed[i];
        if (!b || typeof b !== "object") continue;
        const k = keyPrefix + "-" + i;
        if (b.type === "p") {
          blocks.push(hP({ key: k }, renderInlineTokensToVdom(b.children, k)));
        } else if (b.type === "hr") {
          blocks.push(h("hr", { key: k, className: "cms-faq-hr" }));
        } else if (b.type === "h") {
          const lvl = Math.max(3, Math.min(6, Number(b.level) || 3));
          blocks.push(h("h" + lvl, { key: k }, renderInlineTokensToVdom(b.children, k)));
        } else if (b.type === "ul" || b.type === "ol") {
          const listItems = Array.isArray(b.items) ? b.items : [];
          blocks.push(
            h(
              b.type,
              { key: k },
              listItems.map((itemTokens, idx) => {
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
      return [hP({ key: keyPrefix + "-raw" }, text)];
    }

    const linkRe = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
    const nodes = [];
    let lastIndex = 0;
    let match;
    let linkIdx = 0;
    while ((match = linkRe.exec(text)) !== null) {
      if (match.index > lastIndex) {
        nodes.push(text.slice(lastIndex, match.index));
      }
      const label = match[1];
      const safeHref = sanitizeLinkUrl(match[2]);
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
    return [hP({ key: keyPrefix + "-fb" }, nodes.length > 0 ? nodes : text)];
  }

  function computeBundlePreviewPrice(bundle) {
    if (!bundle || typeof bundle !== "object") {
      return { price: null, fullPrice: null, savingsPercent: null };
    }

    let fullPrice = null;
    if (Array.isArray(bundle.productIds) && bundle.productIds.length > 0) {
      let baseSum = 0;
      let allResolved = true;
      for (let i = 0; i < bundle.productIds.length; i++) {
        const prod = resolveProductById(bundle.productIds[i]);
        if (!prod) {
          allResolved = false;
          break;
        }
        const origPrice = Number(prod.originalPrice);
        const compPrice = isFinite(origPrice) && origPrice > 0 ? origPrice : Number(prod.price);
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

    const rawPrice = bundle.price;
    const hasExplicitPrice =
      rawPrice !== null &&
      rawPrice !== undefined &&
      !(typeof rawPrice === "string" && !rawPrice.trim());

    if (hasExplicitPrice) {
      const explicitNum = Number(rawPrice);
      if (isFinite(explicitNum) && explicitNum > 0) {
        const bundlePrice = Math.round(explicitNum * 100) / 100;
        let explicitSavings = null;
        if (fullPrice !== null && fullPrice > bundlePrice) {
          const pct = Math.round(((fullPrice - bundlePrice) / fullPrice) * 100);
          if (pct > 0) explicitSavings = pct;
        }
        return {
          price: bundlePrice,
          fullPrice,
          savingsPercent: explicitSavings
        };
      }
    }

    const rawDisc = Number(bundle.discountPercent);
    const discountPercent = isFinite(rawDisc) ? Math.max(0, Math.min(99, rawDisc)) : 0;
    const roundedDisc = Math.round(discountPercent);
    const fallbackSavings = roundedDisc > 0 ? roundedDisc : null;

    if (fullPrice === null) {
      return { price: null, fullPrice: null, savingsPercent: fallbackSavings };
    }

    let computed;
    if (typeof sharedUtils?.bundlePriceFor === "function") {
      computed = sharedUtils.bundlePriceFor({ price: null, discountPercent }, fullPrice, 0);
    } else {
      computed = Math.round(fullPrice * (1 - discountPercent / 100) * 100) / 100;
    }

    return {
      price: isFinite(computed) && computed > 0 ? computed : null,
      fullPrice,
      savingsPercent: fallbackSavings
    };
  }

  function isFiniteNonPositive(val) {
    return typeof val === "number" && isFinite(val) && val <= 0;
  }

  function resolveBundlePreviewMembers(bundle, hasLoadedProducts) {
    if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.productIds)) {
      return [];
    }
    const members = [];
    for (let i = 0; i < bundle.productIds.length && members.length < MAX_LIST_ITEMS; i++) {
      const rawId = bundle.productIds[i];
      if (typeof rawId !== "string") continue;
      const memberId = rawId.trim();
      if (!memberId) continue;
      const product = resolveProductById(memberId);
      if (product && typeof product === "object") {
        const isDraft = product.draft === true;
        const isComingSoon = Boolean(product.comingSoon);
        const isOutOfStock =
          product.inStock === false ||
          isFiniteNonPositive(product.stock) ||
          isFiniteNonPositive(product.stockCount);
        const variantOptions =
          product.variants && Array.isArray(product.variants.options)
            ? product.variants.options
            : null;
        const hasVariantOptions = Boolean(variantOptions && variantOptions.length > 0);
        const hasOpenVariant =
          !hasVariantOptions ||
          variantOptions.some((opt) => {
            return opt && opt.soldOut !== true && !isFiniteNonPositive(opt.stock);
          });
        const allVariantsSoldOut = hasVariantOptions && !hasOpenVariant;

        let statusBadge = "";
        let unavailableReason = "";
        let reasonText = "";
        if (isDraft) {
          statusBadge = "Draft";
          unavailableReason = "draft";
          reasonText = "saved as Draft";
        } else if (isComingSoon) {
          statusBadge = "Coming soon";
          unavailableReason = "coming-soon";
          reasonText = "marked Coming soon";
        } else if (isOutOfStock) {
          statusBadge = "Out of stock";
          unavailableReason = "out-of-stock";
          reasonText = "out of stock";
        } else if (allVariantsSoldOut) {
          statusBadge = "All variants sold out";
          unavailableReason = "variants-sold-out";
          reasonText = "all variants sold out";
        }

        members.push({
          id: memberId,
          name: safeString(product.name, memberId),
          available: !statusBadge,
          unavailableReason,
          reasonText,
          statusBadge,
          missing: false
        });
      } else {
        members.push({
          id: memberId,
          name: hasLoadedProducts ? "Missing product (" + memberId + ")" : memberId,
          available: !hasLoadedProducts,
          unavailableReason: hasLoadedProducts ? "missing" : "loading",
          reasonText: hasLoadedProducts ? "not found in the product catalog" : "",
          statusBadge: hasLoadedProducts ? "Missing" : "",
          missing: Boolean(hasLoadedProducts)
        });
      }
    }
    return members;
  }

  const StoreConfigPreview = createPreviewClass({
    subscribeCatalog: true,
    initialState: {
      giftWrapChecked: true,
      selectedFreeGiftId: null,
      freeGiftIngredientsOpen: true
    },

    render: function () {
      const self = this;
      const data = resolveEntryData(this.props);

      const shop = data.shop && typeof data.shop === "object" ? data.shop : {};
      const shopName = safeString(shop.name, "Y'allternative Living");
      const shopRating = clampRating(shop.rating);
      const reviewCount = Math.max(0, parseInt(shop.reviewCount, 10) || 0);
      const rawShopSales = shop.sales;
      const parsedShopSales =
        rawShopSales !== null &&
        rawShopSales !== undefined &&
        typeof rawShopSales !== "boolean" &&
        typeof rawShopSales !== "object" &&
        String(rawShopSales).trim() !== ""
          ? Number(rawShopSales)
          : NaN;
      const shopSalesCount = isFinite(parsedShopSales) ? Math.floor(parsedShopSales) : 0;
      const safeEtsyShopUrl = sanitizeLinkUrl(shop.etsyShopUrl);
      const rawFreeShip = shop.freeShippingThreshold;
      const isFreeShipBlank =
        rawFreeShip === null ||
        rawFreeShip === undefined ||
        (typeof rawFreeShip === "string" && !rawFreeShip.trim());
      const parsedFreeShip = isFreeShipBlank ? 40 : Number(rawFreeShip);
      const freeShipAmount = isFinite(parsedFreeShip) ? Math.max(0, parsedFreeShip) : 40;
      const freeShipDisabled = freeShipAmount === 0;
      const freeShipPillText = freeShipDisabled
        ? "Free Shipping: Off"
        : "Free Shipping at $" + freeShipAmount.toFixed(0);

      const rawMilestones = Array.isArray(shop.shippingMilestones)
        ? shop.shippingMilestones.filter((m) => {
            return m && typeof m === "object";
          })
        : [];
      const isShippingMilestone = (m) => {
        return Boolean(m) && /shipping|postage/i.test(String(m.reward || ""));
      };
      const isGiftMilestone = (m) => {
        return (
          Boolean(m) &&
          !isShippingMilestone(m) &&
          (m.icon === "gift" || /salve|gift/i.test(String(m.reward || "")))
        );
      };
      const normalizeGiftLabel = (val) => {
        const trimmed = safeString(val, "");
        if (!trimmed) return "Free Handcrafted Pocket Salve";
        return /^free /i.test(trimmed) ? trimmed : "Free " + trimmed;
      };

      const rawFreeGift = shop.freeGift;
      const hasExplicitFreeGift =
        rawFreeGift === false || (rawFreeGift && typeof rawFreeGift === "object");
      let freeGiftAmount = 60;
      let freeGiftName = "Free Handcrafted Pocket Salve";
      if (rawFreeGift === false) {
        freeGiftAmount = 0;
      } else if (rawFreeGift && typeof rawFreeGift === "object") {
        if (rawFreeGift.enabled === false) {
          freeGiftAmount = 0;
        } else {
          const rawGiftThresh = rawFreeGift.threshold;
          const isGiftBlank =
            rawGiftThresh === null ||
            rawGiftThresh === undefined ||
            (typeof rawGiftThresh === "string" && !rawGiftThresh.trim());
          const parsedGiftThresh = isGiftBlank ? 60 : Number(rawGiftThresh);
          freeGiftAmount = isFinite(parsedGiftThresh) ? Math.max(0, parsedGiftThresh) : 60;
        }
        freeGiftName = normalizeGiftLabel(rawFreeGift.name);
      } else {
        for (let gi = 0; gi < rawMilestones.length; gi++) {
          const gm = rawMilestones[gi];
          const gd = Number(gm.threshold);
          if (isGiftMilestone(gm) && isFinite(gd) && gd > 0) {
            freeGiftAmount = gd;
            freeGiftName = normalizeGiftLabel(gm.reward);
            break;
          }
        }
      }
      const freeGiftDisabled = freeGiftAmount === 0;
      const freeGiftPillText = freeGiftDisabled
        ? "Free Gift: Off"
        : "Free Gift at $" + freeGiftAmount.toFixed(0) + " — " + freeGiftName;

      let milestones = rawMilestones
        .filter((m) => {
          if (freeShipDisabled && isShippingMilestone(m)) return false;
          if (hasExplicitFreeGift && freeGiftDisabled && isGiftMilestone(m)) return false;
          return true;
        })
        .map((m) => {
          if (!freeShipDisabled && isShippingMilestone(m)) {
            return Object.assign({}, m, { threshold: freeShipAmount });
          }
          return m;
        });
      if (hasExplicitFreeGift && !freeGiftDisabled) {
        let syncedGift = false;
        milestones = milestones.map((m) => {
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

      const sales = Array.isArray(data.sales)
        ? data.sales
            .filter((s) => {
              return s && typeof s === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      const volumePricing = Array.isArray(data.volumePricing)
        ? data.volumePricing
            .filter((v) => {
              return v && typeof v === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      const categories = Array.isArray(data.categories)
        ? data.categories
            .filter((c) => {
              return c && typeof c === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      const concerns = Array.isArray(data.concerns)
        ? data.concerns
            .filter((c) => {
              return c && typeof c === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      const localCategoriesById = Object.create(null);
      categories.forEach((c) => {
        const catId = typeof c.id === "string" ? c.id.trim() : "";
        const catLabel = safeString(c.label);
        if (catId && catLabel) {
          localCategoriesById[catId] = catLabel;
        }
      });

      const localConcernsById = Object.create(null);
      concerns.forEach((c) => {
        if (typeof c.id === "string" && c.id.trim()) {
          localConcernsById[c.id.trim()] = c;
        }
      });

      const productOrder = Array.isArray(data.productOrder)
        ? data.productOrder
            .filter((pid) => {
              return typeof pid === "string" && pid.trim().length > 0;
            })
            .map((pid) => {
              return pid.trim();
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      const bundles = Array.isArray(data.bundles)
        ? data.bundles
            .filter((b) => {
              return b && typeof b === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      const faq = Array.isArray(data.faq)
        ? data.faq
            .filter((f) => {
              return f && typeof f === "object";
            })
            .slice(0, MAX_FAQ_ITEMS)
        : [];

      const customBox =
        shop.customBox && typeof shop.customBox === "object" ? shop.customBox : null;
      const validationRules = getValidationRules();
      const liveProducts = Object.keys(catalogState.productsById).map((id) => {
        return catalogState.productsById[id];
      });
      const hasLoadedProducts = catalogState.loaded || liveProducts.length > 0;
      let configCategoryIds = categories
        .map((c) => {
          return c && c.id;
        })
        .filter(Boolean);
      if (!configCategoryIds.length) {
        configCategoryIds = Object.keys(catalogState.categories);
      }
      const customBoxIssues =
        customBox && validationRules && typeof validationRules.validateCustomBox === "function"
          ? validationRules.validateCustomBox(
              customBox,
              configCategoryIds,
              hasLoadedProducts ? liveProducts : null,
              { liveDataUnavailable: false }
            )
          : [];
      const customBoxEligibleCount =
        customBox &&
        hasLoadedProducts &&
        validationRules &&
        typeof validationRules.countEligibleCustomBoxProducts === "function"
          ? validationRules.countEligibleCustomBoxProducts(liveProducts, customBox)
          : null;
      const customBoxMinDisplay =
        customBox &&
        customBox.minItems !== null &&
        customBox.minItems !== undefined &&
        String(customBox.minItems).trim() !== "" &&
        isFinite(Number(customBox.minItems))
          ? Number(customBox.minItems)
          : 3;
      const customBoxMaxDisplay =
        customBox &&
        customBox.maxItems !== null &&
        customBox.maxItems !== undefined &&
        String(customBox.maxItems).trim() !== "" &&
        isFinite(Number(customBox.maxItems))
          ? Number(customBox.maxItems)
          : 5;
      const customBoxPctDisplay =
        customBox &&
        customBox.discountPercent !== null &&
        customBox.discountPercent !== undefined &&
        String(customBox.discountPercent).trim() !== "" &&
        isFinite(Number(customBox.discountPercent))
          ? Number(customBox.discountPercent)
          : 0;
      const customBoxHasIssues = customBoxIssues.length > 0;
      const customBoxPillText = customBox
        ? "Custom Box: " +
          customBoxMinDisplay +
          "\u2013" +
          customBoxMaxDisplay +
          " items (" +
          customBoxPctDisplay +
          "% off)" +
          (customBoxEligibleCount !== null ? " \u00b7 " + customBoxEligibleCount + " eligible" : "")
        : "";

      const rawGiftWrap = shop.giftWrap;
      const giftWrap =
        rawGiftWrap && typeof rawGiftWrap === "object" && !Array.isArray(rawGiftWrap)
          ? rawGiftWrap
          : null;
      const giftWrapEnabled = Boolean(giftWrap && giftWrap.enabled === true);
      const giftWrapIssues =
        rawGiftWrap !== undefined &&
        rawGiftWrap !== null &&
        validationRules &&
        typeof validationRules.validateGiftWrap === "function"
          ? validationRules.validateGiftWrap(rawGiftWrap)
          : [];
      const giftWrapErrors = giftWrapIssues.filter((issue) => {
        return issue && issue.severity === "error";
      });
      const giftWrapWarnings = giftWrapIssues.filter((issue) => {
        return issue && issue.severity !== "error";
      });
      const rawGiftWrapPrice = giftWrap ? giftWrap.price : null;
      const isGiftWrapPriceBlank =
        rawGiftWrapPrice === null ||
        rawGiftWrapPrice === undefined ||
        (typeof rawGiftWrapPrice === "string" && !rawGiftWrapPrice.trim());
      const parsedGiftWrapPrice =
        !isGiftWrapPriceBlank &&
        typeof rawGiftWrapPrice !== "boolean" &&
        typeof rawGiftWrapPrice !== "object"
          ? Number(rawGiftWrapPrice)
          : NaN;
      const giftWrapPriceValid =
        isFinite(parsedGiftWrapPrice) && parsedGiftWrapPrice >= 0.01 && parsedGiftWrapPrice <= 100;
      const giftWrapPriceStr = giftWrapPriceValid
        ? "+$" + (Math.round(parsedGiftWrapPrice * 100) / 100).toFixed(2)
        : "";
      const giftWrapLabel = safeString(giftWrap && giftWrap.label, "Add gift wrapping");
      const giftWrapDescription = safeString(giftWrap && giftWrap.description, "");
      const giftWrapChecked =
        this.state && typeof this.state.giftWrapChecked === "boolean"
          ? this.state.giftWrapChecked
          : true;
      const giftWrapHasError =
        giftWrapErrors.length > 0 || (giftWrapEnabled && !giftWrapPriceValid);
      const giftWrapHasWarning = !giftWrapHasError && giftWrapWarnings.length > 0;
      let giftWrapPillClass = "cms-stat-pill";
      let giftWrapPillText = "Gift Wrap: Off";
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
      const rawFreeGiftOptions =
        rawFreeGift && typeof rawFreeGift === "object" && Array.isArray(rawFreeGift.options)
          ? rawFreeGift.options.slice(0, MAX_LIST_ITEMS)
          : [];
      const resolvedFreeGiftOptions = rawFreeGiftOptions.reduce((acc, rawId) => {
        if (typeof rawId !== "string") return acc;
        const optId = rawId.trim();
        if (!optId) return acc;
        const product = Object.prototype.hasOwnProperty.call(catalogState.productsById, optId)
          ? catalogState.productsById[optId]
          : null;
        if (product && typeof product === "object") {
          const isComingSoon = Boolean(product.comingSoon);
          const isOutOfStock = product.inStock === false || product.stock === 0;
          const isAvailable = !isComingSoon && !isOutOfStock;
          const unavailableReason = isComingSoon
            ? "coming-soon"
            : isOutOfStock
              ? "out-of-stock"
              : "";
          const statusBadge = isComingSoon ? "Coming soon" : isOutOfStock ? "Out of stock" : "";
          const ingredientsList = Array.isArray(product.ingredients)
            ? product.ingredients
                .slice(0, MAX_INGREDIENTS)
                .map((item) => {
                  if (typeof item === "string") return item.trim();
                  if (item && typeof item === "object" && typeof item.name === "string") {
                    return item.name.trim();
                  }
                  return "";
                })
                .filter(Boolean)
            : [];
          const allergensList = Array.isArray(product.allergens)
            ? product.allergens
                .slice(0, MAX_ALLERGENS)
                .map((a) => {
                  return typeof a === "string" ? a.trim() : "";
                })
                .filter(Boolean)
            : [];
          acc.push({
            id: optId,
            name: safeString(product.name, optId),
            available: isAvailable,
            unavailableReason,
            statusBadge,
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

      const availableFreeGiftOptions = resolvedFreeGiftOptions.filter((o) => {
        return o.available;
      });
      const unavailableFreeGiftOptions = hasLoadedProducts
        ? resolvedFreeGiftOptions.filter((o) => {
            return !o.available;
          })
        : [];
      const freeGiftHasIssues = !freeGiftDisabled && unavailableFreeGiftOptions.length > 0;

      const bundleEntries = bundles.map((b) => {
        const pricing = computeBundlePreviewPrice(b);
        const members = resolveBundlePreviewMembers(b, hasLoadedProducts);
        const unavailableMembers = hasLoadedProducts
          ? members.filter((m) => {
              return !m.available;
            })
          : [];
        const hasMissingMember = unavailableMembers.some((m) => {
          return m.missing;
        });
        return {
          bundle: b,
          pricing,
          members,
          unavailableMembers,
          hasMissingMember,
          isBlocked: unavailableMembers.length > 0
        };
      });
      const hiddenBundleCount = bundleEntries.filter((entry) => {
        return entry.isBlocked;
      }).length;

      const stateSelectedGiftId =
        this.state && typeof this.state.selectedFreeGiftId === "string"
          ? this.state.selectedFreeGiftId
          : null;
      let activeFreeGiftOption = null;
      if (resolvedFreeGiftOptions.length > 0) {
        if (stateSelectedGiftId) {
          for (let sgi = 0; sgi < resolvedFreeGiftOptions.length; sgi++) {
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
      const freeGiftIngredientsOpen =
        this.state && typeof this.state.freeGiftIngredientsOpen === "boolean"
          ? this.state.freeGiftIngredientsOpen
          : true;
      const activeGiftIngredientsText =
        activeFreeGiftOption && activeFreeGiftOption.ingredients.length > 0
          ? activeFreeGiftOption.ingredients.join(", ")
          : "";
      const activeGiftIngredientsNote =
        activeFreeGiftOption && activeFreeGiftOption.ingredientsNote
          ? activeFreeGiftOption.ingredientsNote
          : "";
      let freeGiftPillClass = "cms-stat-pill";
      if (freeGiftDisabled) {
        freeGiftPillClass += " is-muted";
      } else if (freeGiftHasIssues) {
        freeGiftPillClass += " is-warning";
      }

      return renderPreviewShell(
        this,
        "Shop & Catalog Settings Preview",
        hDiv(
          "cms-singleton-preview",
          // Shop Summary
          renderSectionCard(
            { eyebrow: "Storefront Header & Cart Bar", title: shopName },
            hDiv(
              "cms-stat-row",
              hSpan(
                "cms-stat-pill",
                renderStarsNode(shopRating),
                shopRating.toFixed(1) + " (" + reviewCount + " reviews)"
              ),
              shopSalesCount > 0
                ? hSpan("cms-stat-pill cms-etsy-sales-pill", shopSalesCount + "+ orders")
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
              hSpan("cms-stat-pill" + (freeShipDisabled ? " is-muted" : ""), freeShipPillText),
              hSpan(freeGiftPillClass, freeGiftPillText),
              customBox
                ? hSpan(
                    "cms-stat-pill" + (customBoxHasIssues ? " is-warning" : ""),
                    customBoxPillText
                  )
                : null,
              hSpan(giftWrapPillClass, giftWrapPillText)
            ),
            customBoxHasIssues
              ? renderPreviewAlert(
                  "cms-custom-box-alert",
                  "",
                  "Build-Your-Own Box needs attention" +
                    (customBoxEligibleCount !== null
                      ? " (" +
                        customBoxEligibleCount +
                        " eligible in-stock " +
                        (customBoxEligibleCount === 1 ? "product" : "products") +
                        ")"
                      : ""),
                  renderIssueItems(customBoxIssues)
                )
              : null,
            giftWrapEnabled
              ? hDiv(
                  "cms-gift-wrap-card",
                  hDiv("cms-gift-wrap-eyebrow", "Cart Drawer Gift Wrap Preview"),
                  h(
                    "label",
                    { className: "cms-gift-wrap-row" },
                    h("input", {
                      type: "checkbox",
                      className: "cms-gift-wrap-checkbox",
                      checked: giftWrapChecked,
                      onChange: (e) => {
                        self.setState({
                          giftWrapChecked: Boolean(e && e.target && e.target.checked)
                        });
                      }
                    }),
                    hSpan(
                      "cms-gift-wrap-content",
                      hSpan(
                        "cms-gift-wrap-head",
                        hSpan("cms-gift-wrap-label", giftWrapLabel),
                        hSpan(
                          "cms-gift-wrap-price" + (giftWrapHasError ? " is-invalid" : ""),
                          giftWrapPriceValid ? giftWrapPriceStr : "Price required"
                        )
                      ),
                      giftWrapDescription ? hSpan("cms-gift-wrap-desc", giftWrapDescription) : null
                    )
                  ),
                  giftWrapIssues.length > 0
                    ? renderPreviewAlert(
                        "cms-gift-wrap-alert",
                        giftWrapHasError ? "is-error" : "",
                        giftWrapHasError
                          ? "Gift wrap needs attention before saving"
                          : "Gift wrap notice",
                        renderIssueItems(giftWrapIssues)
                      )
                    : hP(
                        "cms-gift-wrap-status",
                        giftWrapChecked
                          ? "Paid gift wrap active \u00b7 Positive price verified ($0.01\u2013$100.00)"
                          : "Paid gift wrap unchecked \u00b7 Option remains available in cart drawer"
                      )
                )
              : null,
            milestones.length > 0
              ? hDiv(
                  "cms-milestone-list",
                  milestones.map((m, idx) => {
                    const thresh = Number(m.threshold);
                    const threshStr =
                      isFinite(thresh) && thresh >= 0 ? "$" + thresh.toFixed(0) : "$0";
                    return hDiv(
                      { className: "cms-milestone-item", key: idx },
                      h("strong", null, threshStr + "+"),
                      " — " + safeString(m.reward, "Reward")
                    );
                  })
                )
              : null,
            !freeGiftDisabled
              ? hDiv(
                  "cms-free-gift-card",
                  hDiv("cms-free-gift-eyebrow", "Cart Drawer Free Gift Preview"),
                  hDiv(
                    "cms-free-gift-head",
                    hDiv(
                      "cms-free-gift-title-wrap",
                      hSpan(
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
                      hSpan("cms-free-gift-title", freeGiftName)
                    ),
                    hSpan("cms-free-gift-badge", "Free")
                  ),
                  resolvedFreeGiftOptions.length > 0
                    ? hDiv(
                        "cms-free-gift-selector",
                        hSpan("cms-free-gift-label", "Choose free salve formula"),
                        hDiv(
                          {
                            className: "cms-free-gift-chips",
                            role: "group",
                            "aria-label": "Choose free salve formula"
                          },
                          resolvedFreeGiftOptions.map((opt, idx) => {
                            const isSelected =
                              activeFreeGiftOption && activeFreeGiftOption.id === opt.id;
                            const isUnavailable = hasLoadedProducts && !opt.available;
                            const chipClass =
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
                                onClick: () => {
                                  self.setState({ selectedFreeGiftId: opt.id });
                                }
                              },
                              hSpan("cms-free-gift-chip-name", opt.name),
                              isUnavailable && opt.statusBadge
                                ? hSpan("cms-free-gift-chip-badge", opt.statusBadge)
                                : null
                            );
                          })
                        ),
                        activeFreeGiftOption && activeFreeGiftOption.allergens.length > 0
                          ? hDiv(
                              "cms-free-gift-allergens",
                              activeFreeGiftOption.allergens.map((code, aIdx) => {
                                return hSpan(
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
                          ? hDiv(
                              "cms-free-gift-ingredients",
                              h(
                                "button",
                                {
                                  type: "button",
                                  className: "cms-free-gift-ingredients-toggle",
                                  "aria-expanded": freeGiftIngredientsOpen ? "true" : "false",
                                  onClick: () => {
                                    self.setState({
                                      freeGiftIngredientsOpen: !freeGiftIngredientsOpen
                                    });
                                  }
                                },
                                hSpan(null, "Ingredients"),
                                hSpan(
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
                                ? hDiv(
                                    "cms-free-gift-ingredients-body",
                                    activeGiftIngredientsText
                                      ? hP(
                                          "cms-free-gift-ingredients-copy",
                                          activeGiftIngredientsText
                                        )
                                      : null,
                                    activeGiftIngredientsNote
                                      ? hP(
                                          "cms-free-gift-ingredients-note",
                                          activeGiftIngredientsNote
                                        )
                                      : null
                                  )
                                : null
                            )
                          : null,
                        unavailableFreeGiftOptions.length > 0
                          ? renderPreviewAlert(
                              "cms-free-gift-alert",
                              "",
                              availableFreeGiftOptions.length === 0
                                ? "All configured free gift options are hidden from shoppers"
                                : unavailableFreeGiftOptions.length === 1
                                  ? "1 free gift option is hidden from shoppers"
                                  : unavailableFreeGiftOptions.length +
                                    " free gift options are hidden from shoppers",
                              unavailableFreeGiftOptions.map((opt, uIdx) => {
                                const reasonText =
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
                              }),
                              "The live cart drawer automatically hides out-of-stock, coming-soon, and missing products:"
                            )
                          : null,
                        hasLoadedProducts
                          ? hP(
                              "cms-free-gift-status" +
                                (unavailableFreeGiftOptions.length > 0 ? " is-warning" : ""),
                              availableFreeGiftOptions.length +
                                " of " +
                                resolvedFreeGiftOptions.length +
                                " configured " +
                                (resolvedFreeGiftOptions.length === 1 ? "formula" : "formulas") +
                                " in stock for shoppers"
                            )
                          : hP(
                              "cms-free-gift-status",
                              resolvedFreeGiftOptions.length +
                                " configured " +
                                (resolvedFreeGiftOptions.length === 1 ? "formula" : "formulas")
                            )
                      )
                    : hP(
                        "cms-free-gift-empty",
                        "Added to your order at checkout. Pick products under Free gift options to let shoppers choose a formula in the cart drawer."
                      )
                )
              : null
          ),

          // Active Sales & Volume Pricing
          renderSectionCard(
            {
              eyebrow: "Promotions & Multi-Buy",
              subtitle: "Category Sales (" + sales.length + ")"
            },
            sales.length > 0
              ? hDiv(
                  "cms-chip-list",
                  sales.map((s, idx) => {
                    const pct = Math.max(0, Math.min(99, Number(s.percentOff) || 0));
                    return hSpan(
                      { className: "cms-badge-sale-chip", key: idx },
                      safeString(s.label, pct + "% Off") +
                        " · " +
                        resolveCategoryLabel(s.category, localCategoriesById) +
                        " (" +
                        pct +
                        "% off)"
                    );
                  })
                )
              : hP("cms-muted-note", "No active category-wide sales configured."),
            volumePricing.length > 0
              ? hDiv(
                  "cms-subblock",
                  h("h4", { className: "cms-pdp-heading" }, "Volume Pricing"),
                  hDiv(
                    "cms-chip-list",
                    volumePricing.map((v, idx) => {
                      const enabled = v.enabled !== false;
                      const dealName = safeString(v.name, "Multi-Buy");
                      const dealLabel = safeString(v.label, "");
                      const catLabel = resolveCategoryLabel(v.category, localCategoriesById);
                      const variant = safeString(v.qualifyingVariant, "");
                      const minQty = parseInt(v.minQuantity, 10);
                      const minQtyStr = isFinite(minQty) && minQty > 0 ? minQty + "+" : "";
                      const unitPriceNum = Number(v.unitPrice);
                      const unitPriceStr =
                        isFinite(unitPriceNum) && unitPriceNum > 0
                          ? "$" + unitPriceNum.toFixed(2)
                          : "";
                      const detailParts = [catLabel];
                      if (variant) detailParts.push(variant);
                      if (minQtyStr && unitPriceStr) {
                        detailParts.push(minQtyStr + " @ " + unitPriceStr + " ea");
                      } else if (minQtyStr) {
                        detailParts.push("Min " + minQtyStr);
                      } else if (unitPriceStr) {
                        detailParts.push(unitPriceStr + " ea");
                      }
                      return hSpan(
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
            hDiv(
              "cms-chip-list",
              categories.map((c, idx) => {
                return hSpan(
                  { className: "cms-filter-chip", key: idx },
                  safeString(c.label, safeString(c.id, "Category"))
                );
              })
            ),
            concerns.length > 0
              ? hDiv(
                  "cms-subblock",
                  h("h4", { className: "cms-pdp-heading" }, "Shop by Vibe / Concern"),
                  hDiv(
                    "cms-chip-list",
                    concerns.map((c, idx) => {
                      const icon = safeString(c.icon);
                      const label = safeString(c.name, safeString(c.id, "Concern"));
                      return hSpan(
                        { className: "cms-filter-chip", key: idx },
                        (icon ? icon + " " : "") + label
                      );
                    })
                  )
                )
              : null
          ),

          // Gift Sets / Bundles
          bundleEntries.length > 0
            ? renderSectionCard(
                {
                  eyebrow: "Curated Gift Sets",
                  subtitle:
                    "Bundles (" +
                    bundleEntries.length +
                    ")" +
                    (hasLoadedProducts && hiddenBundleCount > 0
                      ? " · " + hiddenBundleCount + " hidden on live shop"
                      : "")
                },
                hDiv(
                  "cms-card-grid",
                  bundleEntries.map((entry, idx) => {
                    const b = entry.bundle;
                    const bundlePricing = entry.pricing;
                    const priceStr =
                      bundlePricing && bundlePricing.price !== null
                        ? "$" + bundlePricing.price.toFixed(2)
                        : "";
                    const savingsPercent =
                      bundlePricing && bundlePricing.savingsPercent > 0
                        ? bundlePricing.savingsPercent
                        : 0;
                    const prodCount = Array.isArray(b.productIds) ? b.productIds.length : 0;
                    const bundleConcerns = Array.isArray(b.concerns)
                      ? b.concerns
                          .filter((cid) => {
                            return typeof cid === "string" && cid.trim().length > 0;
                          })
                          .slice(0, MAX_TAG_PILLS)
                      : [];
                    const isBlocked = entry.isBlocked;
                    const missingSavingsOmitted =
                      entry.hasMissingMember &&
                      (!bundlePricing ||
                        (bundlePricing.fullPrice === null && !(bundlePricing.savingsPercent > 0)));
                    const alertCopy =
                      "The live shop automatically hides any gift set with a missing, draft, coming-soon, or sold-out product." +
                      (missingSavingsOmitted
                        ? " Savings percentage is also omitted until every member product exists in the catalog."
                        : "");
                    return hDiv(
                      {
                        className: "cms-mini-card" + (isBlocked ? " is-unavailable" : ""),
                        key: idx
                      },
                      hDiv(
                        "cms-mini-card-head",
                        h("strong", null, safeString(b.name, "Untitled Bundle")),
                        priceStr ? hSpan("price", priceStr) : null
                      ),
                      hDiv(
                        "cms-mini-card-meta",
                        prodCount +
                          (prodCount === 1 ? " item" : " items") +
                          (savingsPercent > 0 ? " · Save " + savingsPercent + "%" : "")
                      ),
                      safeString(b.blurb) ? hP("cms-mini-card-copy", safeString(b.blurb)) : null,
                      entry.members.length > 0
                        ? hDiv(
                            "cms-bundle-members",
                            entry.members.map((member, mIdx) => {
                              const memberUnavailable = hasLoadedProducts && !member.available;
                              return hSpan(
                                {
                                  className:
                                    "cms-bundle-member-chip" +
                                    (memberUnavailable ? " is-unavailable" : ""),
                                  key: member.id + "-" + mIdx
                                },
                                hSpan("cms-bundle-member-name", member.name),
                                memberUnavailable && member.statusBadge
                                  ? hSpan("cms-bundle-member-badge", member.statusBadge)
                                  : null
                              );
                            })
                          )
                        : null,
                      bundleConcerns.length > 0
                        ? hDiv(
                            "cms-chip-list cms-bundle-concerns",
                            bundleConcerns.map((cid, cIdx) => {
                              return hSpan(
                                {
                                  className: "cms-filter-chip cms-vibe-chip",
                                  key: cid.trim() + "-" + cIdx
                                },
                                formatConcernLabel(cid, localConcernsById)
                              );
                            })
                          )
                        : null,
                      isBlocked
                        ? renderPreviewAlert(
                            "cms-bundle-alert",
                            "",
                            "Hidden on live shop (" +
                              entry.unavailableMembers.length +
                              (entry.unavailableMembers.length === 1
                                ? " unavailable item)"
                                : " unavailable items)"),
                            entry.unavailableMembers.map((member, uIdx) => {
                              return h(
                                "li",
                                { key: member.id + "-" + uIdx },
                                member.name + " \u2014 " + member.reasonText
                              );
                            }),
                            alertCopy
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
                  productOrder.map((pid, idx) => {
                    const linkedProduct = resolveProductById(pid);
                    const displayName =
                      typeof linkedProduct?.name === "string" && linkedProduct.name.trim()
                        ? linkedProduct.name.trim()
                        : hasLoadedProducts
                          ? "Missing product (" + pid + ")"
                          : pid;
                    return h(
                      "li",
                      { className: "cms-product-order-item", key: pid + "-" + idx },
                      hSpan("cms-product-order-index", String(idx + 1) + "."),
                      hSpan("cms-product-order-name", displayName)
                    );
                  })
                )
              )
            : null,

          // FAQ Preview
          faq.length > 0
            ? renderSectionCard(
                { eyebrow: "Help & Policies", subtitle: "FAQ (" + faq.length + ")" },
                hDiv(
                  "cms-faq-list",
                  faq.map((item, idx) => {
                    const faqCategory = safeString(item.category, "General");
                    return h(
                      "details",
                      { className: "cms-faq-item", key: idx },
                      h(
                        "summary",
                        { className: "cms-faq-summary" },
                        hSpan("cms-faq-question", safeString(item.question, "Untitled Question")),
                        hSpan("cms-faq-category-pill", faqCategory)
                      ),
                      hDiv("cms-faq-answer", renderFaqAnswerBlocks(item.answer, "faq-" + idx))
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
    const priceGiven =
      typeof ev.price === "number" || (typeof ev.price === "string" && ev.price.trim() !== "");
    const priceNum = Number(ev.price);
    const validPrice = priceGiven && isFinite(priceNum) && priceNum > 0;

    const spotsGiven = sharedWorkshopUtils.workshopSpotsGiven(ev.spots);
    const spotsNum = Number(ev.spots);
    const validSpots =
      spotsGiven && isFinite(spotsNum) && Number.isInteger(spotsNum) && spotsNum >= 0;

    const rawUrl = typeof ev.ticketUrl === "string" ? ev.ticketUrl.trim() : "";
    const hasUrl = rawUrl !== "";
    const safeUrl = hasUrl ? sanitizeLinkUrl(rawUrl) : "";

    const errorParts = [];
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
    const m = /T(\d{2}):(\d{2})/.exec(String(isoDate || ""));
    if (!m) return "";
    const hour = parseInt(m[1], 10);
    const minute = m[2];
    if (isNaN(hour)) return "";
    const suffix = hour >= 12 ? "pm" : "am";
    let display = hour % 12;
    if (display === 0) display = 12;
    return display + (minute === "00" ? "" : ":" + minute) + suffix;
  }

  function formatPreviewEventDateLabel(ev) {
    const startDate = safeString(ev && ev.date);
    const endDate = safeString(ev && ev.endDate);
    const rawDateLabel = safeString(ev && ev.dateLabel);
    if (rawDateLabel) {
      if (/\d\s*(?:am|pm)/i.test(rawDateLabel)) return rawDateLabel;
      const startTime = formatPreviewEventStartTime(startDate);
      return startTime ? rawDateLabel + " · from " + startTime : rawDateLabel;
    }
    if (startDate) {
      return endDate && endDate !== startDate ? startDate + " – " + endDate : startDate;
    }
    return "Date TBD";
  }

  function resolvePreviewNowMs(rawNow) {
    if (rawNow instanceof Date && isFinite(rawNow.getTime())) {
      return rawNow.getTime();
    }
    if (typeof rawNow === "number" && isFinite(rawNow)) {
      return rawNow;
    }
    if (typeof rawNow === "string" && rawNow.trim()) {
      const parsed = Date.parse(rawNow.trim());
      if (isFinite(parsed)) return parsed;
    }
    return Date.now();
  }

  function getPreviewTodayInEastern(nowMs) {
    if (typeof sharedUtils?.todayInEastern === "function") {
      return sharedUtils.todayInEastern(nowMs);
    }
    const t = isFinite(nowMs) ? nowMs : Date.now();
    const y = Number(new Date(t).toISOString().slice(0, 4));
    const d = new Date(Date.UTC(y, 2, 7)).getUTCDay();
    const offsetHours = t >= Date.UTC(y, 2, 14 - d, 7) && t < Date.UTC(y, 10, 7 - d, 6) ? 4 : 5;
    return new Date(t - offsetHours * 36e5).toISOString().slice(0, 10);
  }

  function extractPreviewEventIsoDay(rawDate) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(safeString(rawDate));
    if (!m) return "";
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const day = Number(m[3]);
    if (mo < 1 || mo > 12 || day < 1) return "";
    const maxDay =
      mo === 2 ? (y % 4 || (!(y % 100) && y % 400) ? 28 : 29) : 30 + ((mo + (mo > 7 ? 1 : 0)) & 1);
    if (day > maxDay) return "";
    return m[1] + "-" + m[2] + "-" + m[3];
  }

  function parsePreviewEventSortMs(rawDate) {
    const raw = safeString(rawDate);
    if (!extractPreviewEventIsoDay(raw)) return null;
    const ms = new Date(raw).getTime();
    return isFinite(ms) ? ms : null;
  }

  // Mirrors labelClockMinutes / labelStartClock / labelEndClock / eventStartMs /
  // eventEndMs / eventIsOver in assets/js/main.js for Eastern-time closing cutoffs.
  function previewLabelClockMinutes(label) {
    const text = String(label || "");
    const TOKEN =
      /(^|[^\d:])(?:\b(?:12\s*)?(noon|midnight)\b|(\d{1,2})(?::([0-5]\d))?(?!\d)(?:\s*([ap])\.?\s?m(?![a-z])\.?|([ap])(?![a-z]))?)/gi;
    const SEP = /^\s*(?:-|–|—|\/|to|till?|['’]til|until|thru|through)\s*$/i;
    const tokens = [];
    let m;
    while ((m = TOKEN.exec(text))) {
      const t = { at: m.index + m[1].length, end: TOKEN.lastIndex, value: null, endValue: null };
      if (m[2]) {
        const isNoon = m[2].toLowerCase() === "noon";
        t.value = isNoon ? 720 : 0;
        t.endValue = isNoon ? 720 : 1440;
        t.kind = "fixed";
      } else {
        const h = parseInt(m[3], 10);
        const min = m[4] ? parseInt(m[4], 10) : 0;
        const mer = (m[5] || m[6] || "").toLowerCase();
        if (mer) {
          if (h < 1 || h > 12) continue;
          t.value = t.endValue = ((h % 12) + (mer === "p" ? 12 : 0)) * 60 + min;
          t.kind = "fixed";
        } else if (m[4]) {
          if (h > 23) continue;
          if (h >= 13 || h === 0 || m[3].charAt(0) === "0") {
            t.value = t.endValue = h * 60 + min;
            t.kind = "h24";
          } else {
            t.kind = "bare";
          }
        } else {
          if (h < 1 || h > 12) continue;
          t.kind = "hour";
        }
        t.h = h;
        t.min = min;
      }
      tokens.push(t);
    }
    function borrow(tok, endValue) {
      const pm = ((tok.h % 12) + 12) * 60 + tok.min;
      return pm < endValue ? pm : (tok.h % 12) * 60 + tok.min;
    }
    for (let i = 0; i + 1 < tokens.length; i++) {
      const a = tokens[i];
      const b = tokens[i + 1];
      if (a.value !== null || b.value === null) continue;
      if (!SEP.test(text.slice(a.end, b.at))) continue;
      a.value = b.kind === "h24" ? a.h * 60 + a.min : borrow(a, b.endValue);
    }
    for (let j = tokens.length - 1; j >= 0; j--) {
      const c = tokens[j];
      if (c.kind !== "bare" || c.value !== null) continue;
      let next = null;
      for (let k = j + 1; k < tokens.length && !next; k++) {
        if (tokens[k].value !== null) next = tokens[k];
      }
      if (!next || next.kind === "h24") c.value = c.h * 60 + c.min;
      else c.value = borrow(c, next.endValue !== null ? next.endValue : next.value);
    }
    const minutes = [];
    for (let n = 0; n < tokens.length; n++) {
      if (tokens[n].value !== null) minutes.push(tokens[n].value);
    }
    return minutes;
  }

  function previewLabelStartClock(label) {
    const mins = previewLabelClockMinutes(label);
    return mins.length ? { hour: Math.floor(mins[0] / 60), minute: mins[0] % 60 } : null;
  }

  function previewLabelEndClock(label) {
    const mins = previewLabelClockMinutes(label);
    if (mins.length < 2) return null;
    const last = mins[mins.length - 1];
    return { hour: Math.floor(last / 60), minute: last % 60 };
  }

  function getPreviewEasternOffsetForDate(dateObj) {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        timeZoneName: "shortOffset"
      }).formatToParts(dateObj);
      const tzPart = parts.find((p) => {
        return p.type === "timeZoneName";
      });
      const raw = tzPart ? tzPart.value : "";
      const m = /GMT([+-])(\d{1,2})(?::?(\d{2}))?/.exec(raw);
      if (!m) return null;
      return m[1] + m[2].padStart(2, "0") + ":" + (m[3] || "00");
    } catch {
      return null;
    }
  }

  function previewEventStartMs(evt) {
    const date = String(evt.date || "");
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!day) return new Date(date).getTime();
    let hour = 9;
    let minute = 0;
    const clock = previewLabelStartClock(evt.dateLabel);
    if (clock) {
      hour = clock.hour;
      minute = clock.minute;
    }
    const y = Number(day[1]);
    const m = Number(day[2]);
    const d = Number(day[3]);
    const offset = getPreviewEasternOffsetForDate(new Date(Date.UTC(y, m - 1, d, 12)));
    if (!offset) return new Date(y, m - 1, d, hour, minute, 0).getTime();
    return new Date(
      date +
        "T" +
        String(hour).padStart(2, "0") +
        ":" +
        String(minute).padStart(2, "0") +
        ":00" +
        offset
    ).getTime();
  }

  function previewEventEndMs(evt) {
    const clock = previewLabelEndClock(evt && evt.dateLabel);
    const lastDay = extractPreviewEventIsoDay(
      safeString(evt && evt.endDate) || safeString(evt && evt.date)
    );
    if (!clock || !lastDay) return null;
    return previewEventStartMs({
      date: lastDay,
      dateLabel:
        String(clock.hour % 12 || 12) +
        ":" +
        String(clock.minute).padStart(2, "0") +
        (clock.hour >= 12 ? "pm" : "am")
    });
  }

  function previewEventIsOver(evt, nowMs) {
    const end = previewEventEndMs(evt);
    return end !== null && end < nowMs;
  }

  function isPreviewEventExpired(ev, todayStr, nowMs) {
    const rawCutoff = safeString(ev && ev.endDate) || safeString(ev && ev.date);
    const cutoffDay = extractPreviewEventIsoDay(rawCutoff);
    if (!cutoffDay) return false;
    return cutoffDay < todayStr || previewEventIsOver(ev, nowMs);
  }

  function sortPreviewEvents(items, direction, getEv) {
    const epochFallback = Date.UTC(1970, 0, 1);
    return items
      .map((item, idx) => {
        const ev = getEv ? getEv(item) : item;
        const parsed = parsePreviewEventSortMs(ev && ev.date);
        return {
          item,
          idx,
          ms: direction === "desc" ? (parsed !== null ? parsed : epochFallback) : parsed
        };
      })
      .sort((a, b) => {
        if (direction === "desc") {
          if (b.ms !== a.ms) return b.ms - a.ms;
          return a.idx - b.idx;
        }
        if (a.ms !== null && b.ms !== null) {
          if (a.ms !== b.ms) return a.ms - b.ms;
          return a.idx - b.idx;
        }
        if (a.ms !== null) return -1;
        if (b.ms !== null) return 1;
        return a.idx - b.idx;
      })
      .map((x) => {
        return x.item;
      });
  }

  function renderEventCard(ev, idx, kind, getAsset, autoArchivedFrom) {
    const emoji = safeString(ev.emoji);
    const name = safeString(ev.name, "Untitled Event");
    const dateLabel = formatPreviewEventDateLabel(ev);
    const typeLabel = safeString(
      ev.type,
      kind === "workshop" || autoArchivedFrom === "workshop" ? "Workshop" : "Market"
    );
    const venue = safeString(ev.venue);
    const location = safeString(ev.location);
    const address = safeString(ev.address);
    const zip = safeString(ev.zip);
    const includeZip = Boolean(zip && !location.includes(zip) && !address.includes(zip));
    const locationWithZip = location ? (includeZip ? location + " " + zip : location) : "";
    const placeParts = [venue, locationWithZip].filter(Boolean);
    if (!locationWithZip && includeZip && !address) {
      placeParts.push(zip);
    }
    const addressWithZip = address
      ? !locationWithZip && includeZip
        ? address + " " + zip
        : address
      : "";
    const placeText =
      placeParts.join(" · ") +
      (addressWithZip
        ? placeParts.length > 0
          ? " (" + addressWithZip + ")"
          : addressWithZip
        : "");
    const note = safeString(ev.note);
    const goodToKnow = safeString(ev.goodToKnow);
    const includes = Array.isArray(ev.includes)
      ? ev.includes
          .filter((x) => {
            return typeof x === "string" && x.trim();
          })
          .slice(0, 12)
      : [];

    const rawImage = safeString(ev.image);
    const safeSeoImageUrl = rawImage ? resolveAssetUrl(getAsset, rawImage) : "";
    const hasValidSeoImage = Boolean(safeSeoImageUrl && safeSeoImageUrl !== PLACEHOLDER_IMAGE);
    const imageAlt = safeString(ev.imageAlt);
    const seoImageNoteEl = hasValidSeoImage
      ? hP(
          "cms-event-seo-note",
          "Google Search image attached · Not shown on live card" +
            (imageAlt ? " · Alt: " + imageAlt : "")
        )
      : null;

    const autoArchivedText =
      autoArchivedFrom === "workshop"
        ? "Auto-archived on live site · Still in Workshops list"
        : autoArchivedFrom === "upcoming"
          ? "Auto-archived on live site · Still in Upcoming list"
          : "";
    const autoArchivedNoteEl = autoArchivedText
      ? hP({ className: "cms-event-auto-archived-note", role: "status" }, autoArchivedText)
      : null;

    const ticket = kind === "workshop" ? classifyPreviewWorkshopTicket(ev) : null;
    const priceBadgeText = ticket
      ? ticket.priceText
      : (() => {
          const p = Number(ev.price);
          return isFinite(p) && p > 0 ? "$" + p.toFixed(0) : "";
        })();

    let ticketNoticeEl = null;
    let ticketCtaEl = null;
    let ticketDiagnosticEl = null;
    if (kind === "workshop") {
      if (ticket.state === "sold-out") {
        ticketNoticeEl = hP("cms-event-spots is-sold-out", "Sold out");
        ticketCtaEl = hSpan(
          {
            className: "btn btn-primary btn-sm cms-preview-inert-btn is-disabled",
            "aria-disabled": "true"
          },
          "Sold Out"
        );
      } else if (ticket.state === "low-stock") {
        ticketNoticeEl = hP(
          "cms-event-spots is-low-stock",
          "Only " + ticket.left + (ticket.left === 1 ? " spot" : " spots") + " left"
        );
        ticketCtaEl = hSpan(
          "btn btn-primary btn-sm cms-preview-inert-btn",
          "Buy Tickets — " + ticket.priceText
        );
      } else if (ticket.state === "available") {
        ticketNoticeEl =
          ticket.left !== null ? hP("cms-event-spots", ticket.left + " spots available") : null;
        ticketCtaEl = hSpan(
          "btn btn-primary btn-sm cms-preview-inert-btn",
          "Buy Tickets — " + ticket.priceText
        );
      } else if (ticket.state === "external") {
        ticketCtaEl = hSpan(
          "btn btn-primary btn-sm cms-preview-inert-btn",
          ticket.priceText ? "Get Tickets — " + ticket.priceText : "Get Tickets"
        );
      } else {
        ticketNoticeEl = hP("cms-event-spots", "Tickets coming soon");
      }

      const ticketDiag = diagnosePreviewWorkshopTicket(ev);
      if (ticketDiag) {
        ticketDiagnosticEl = hDiv(
          {
            className:
              "cms-event-ticket-diagnostic" + (ticketDiag.severity === "error" ? " is-error" : ""),
            role: ticketDiag.severity === "error" ? "alert" : "status"
          },
          ticketDiag.text
        );
      }
    } else if (kind === "upcoming" && sanitizeLinkUrl(ev.url)) {
      ticketCtaEl = hSpan("btn btn-primary btn-sm cms-preview-inert-btn", "More Info / RSVP");
    }

    return h(
      "article",
      { className: "cms-event-card" + (kind === "past" ? " is-past" : ""), key: idx },
      hDiv(
        "cms-event-top",
        hSpan("cms-journal-tag", typeLabel),
        priceBadgeText ? hSpan("price", priceBadgeText) : null
      ),
      h(
        "h4",
        { className: "cms-event-name" },
        (kind !== "past" && emoji ? emoji + " " : "") + name
      ),
      hDiv("cms-event-date", dateLabel),
      placeText ? hDiv("cms-event-place", placeText) : null,
      note ? hP("cms-mini-card-copy", note) : null,
      includes.length > 0
        ? h(
            "ul",
            { className: "cms-event-includes" },
            includes.map((inc, i) => {
              return h("li", { key: i }, inc.trim());
            })
          )
        : null,
      goodToKnow ? hP("cms-muted-note", goodToKnow) : null,
      ticketNoticeEl,
      ticketCtaEl,
      ticketDiagnosticEl,
      autoArchivedNoteEl,
      seoImageNoteEl
    );
  }

  const EventsPreview = createPreviewClass({
    render: function () {
      const data = resolveEntryData(this.props);
      const getAsset = this.props && this.props.getAsset;
      const nowMs = resolvePreviewNowMs(this.props && this.props.now);
      const todayStr = getPreviewTodayInEastern(nowMs);

      const rawUpcoming = Array.isArray(data.upcoming)
        ? data.upcoming
            .filter((e) => {
              return e && typeof e === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];
      const rawWorkshops = Array.isArray(data.workshops)
        ? data.workshops
            .filter((e) => {
              return e && typeof e === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];
      const rawPast = Array.isArray(data.past)
        ? data.past
            .filter((e) => {
              return e && typeof e === "object";
            })
            .slice(0, MAX_LIST_ITEMS)
        : [];

      const activeUpcoming = [];
      const activeWorkshops = [];
      const pastItems = [];

      rawUpcoming.forEach((ev) => {
        if (isPreviewEventExpired(ev, todayStr, nowMs)) {
          pastItems.push({ ev, autoArchivedFrom: "upcoming" });
        } else {
          activeUpcoming.push(ev);
        }
      });

      rawWorkshops.forEach((ev) => {
        if (isPreviewEventExpired(ev, todayStr, nowMs)) {
          pastItems.push({ ev, autoArchivedFrom: "workshop" });
        } else {
          activeWorkshops.push(ev);
        }
      });

      rawPast.forEach((ev) => {
        pastItems.push({ ev, autoArchivedFrom: null });
      });

      const upcoming = sortPreviewEvents(activeUpcoming, "asc");
      const workshops = sortPreviewEvents(activeWorkshops, "asc");
      const past = sortPreviewEvents(pastItems, "desc", (item) => {
        return item.ev;
      });

      const showUpcomingSection = upcoming.length > 0 || workshops.length === 0;

      return renderPreviewShell(
        this,
        "Markets & Pop-Ups Preview",
        hDiv(
          "cms-singleton-preview",
          showUpcomingSection
            ? renderSectionCard(
                {
                  eyebrow: "Events Calendar",
                  title: "Upcoming Markets & Pop-Ups (" + upcoming.length + ")"
                },
                upcoming.length > 0
                  ? hDiv(
                      "cms-card-grid",
                      upcoming.map((ev, idx) => {
                        return renderEventCard(ev, idx, "upcoming", getAsset);
                      })
                    )
                  : hP(
                      "cms-muted-note",
                      "No upcoming markets listed right now — shoppers will see the follow-for-dates notice."
                    )
              )
            : null,

          workshops.length > 0
            ? renderSectionCard(
                {
                  eyebrow: "After Dark & Gatherings",
                  subtitle: "Workshops (" + workshops.length + ")"
                },
                hDiv(
                  "cms-card-grid",
                  workshops.map((ev, idx) => {
                    return renderEventCard(ev, idx, "workshop", getAsset);
                  })
                )
              )
            : null,

          past.length > 0
            ? renderSectionCard(
                { eyebrow: "Archive", subtitle: "Past Events (" + past.length + ")" },
                hDiv(
                  "cms-card-grid",
                  past.slice(0, 12).map((item, idx) => {
                    return renderEventCard(item.ev, idx, "past", getAsset, item.autoArchivedFrom);
                  })
                ),
                past.length > 12
                  ? hP(
                      "cms-event-archive-note",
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

  const PREVIEW_REVIEW_MONTHS = "JanFebMarAprMayJunJulAugSepOctNovDec";

  function formatPreviewReviewDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(safeString(iso));
    if (!m) return "";
    const y = +m[1];
    const mo = +m[2];
    const day = +m[3];
    const max = mo - 2 ? 30 + ((mo + (mo > 7)) & 1) : y % 4 || (!(y % 100) && y % 400) ? 28 : 29;
    if (!mo || mo > 12 || !day || day > max) return "";
    return PREVIEW_REVIEW_MONTHS.slice(mo * 3 - 3, mo * 3) + " " + m[1];
  }

  const ReviewsPreview = createPreviewClass({
    subscribeCatalog: true,

    render: function () {
      const self = this;
      const data = resolveEntryData(this.props);

      const allReviews = Array.isArray(data.reviews)
        ? data.reviews.filter((r) => {
            return r && typeof r === "object";
          })
        : [];

      let sum = 0;
      allReviews.forEach((r) => {
        sum += clampRating(r.rating);
      });
      const avg = allReviews.length > 0 ? sum / allReviews.length : 5;

      const sortedReviews = allReviews.slice().sort((a, b) => {
        const bDate = safeString(b.date);
        const aDate = safeString(a.date);
        return bDate < aDate ? -1 : bDate > aDate ? 1 : 0;
      });
      const visibleReviews = sortedReviews.slice(0, MAX_LIST_ITEMS);
      const hiddenCount = allReviews.length - visibleReviews.length;

      return renderPreviewShell(
        this,
        "Customer Reviews Preview",
        hDiv(
          "cms-singleton-preview",
          renderSectionCard(
            { eyebrow: "Social Proof", title: "What Y'all Are Saying" },
            hDiv(
              "cms-stat-row",
              hSpan(
                "cms-stat-pill",
                renderStarsNode(avg),
                avg.toFixed(1) +
                  " average across " +
                  allReviews.length +
                  (allReviews.length === 1 ? " review" : " reviews")
              )
            ),
            visibleReviews.length > 0
              ? hDiv(
                  "cms-card-grid",
                  visibleReviews.map((r, idx) => {
                    const reviewer = safeString(r.name, "Anonymous");
                    const text = safeString(r.text, "");
                    const dateStr = formatPreviewReviewDate(r.date);
                    const ownerReply = safeString(r.ownerReply);
                    const prodId = safeString(r.productId);
                    const linkedProd = prodId ? resolveProductById(prodId) : null;
                    const prodLabel =
                      typeof linkedProd?.name === "string" ? linkedProd.name : prodId;
                    const isVerified = Boolean(safeString(r.orderRef)) || r.verifiedBuyer === true;

                    return h(
                      "article",
                      { className: "cms-review-card", key: idx },
                      hDiv(
                        "cms-review-head",
                        renderStarsNode(r.rating),
                        isVerified ? hSpan("cms-journal-tag", "Verified Buyer") : null,
                        r.featured ? hSpan("cms-badge-sale-chip", "Featured") : null
                      ),
                      hP("cms-review-quote", "“" + text + "”"),
                      Array.isArray(r.photos) && r.photos.length > 0
                        ? hDiv(
                            {
                              className: "cms-review-photos",
                              style: {
                                display: "flex",
                                flexWrap: "wrap",
                                gap: "8px",
                                margin: "8px 0"
                              }
                            },
                            r.photos.slice(0, 3).map((item, pIdx) => {
                              const src =
                                typeof item === "string"
                                  ? item.trim()
                                  : item && typeof item === "object"
                                    ? safeString(item.photo || item.src || item.image)
                                    : "";
                              if (!src) return null;
                              const alt =
                                item && typeof item === "object"
                                  ? safeString(item.alt, "Customer review photo " + (pIdx + 1))
                                  : "Customer review photo " + (pIdx + 1);
                              return h("img", {
                                key: pIdx,
                                src: resolveAssetUrl(self.props && self.props.getAsset, src),
                                alt,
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
                      hDiv(
                        "cms-review-meta",
                        h("strong", null, reviewer),
                        prodLabel ? " · " + prodLabel : "",
                        dateStr ? " · " + dateStr : ""
                      ),
                      ownerReply
                        ? hDiv(
                            "cms-owner-reply",
                            hP("cms-owner-reply-label", "Reply from Savanna"),
                            h("p", null, ownerReply)
                          )
                        : null
                    );
                  })
                )
              : hP("cms-muted-note", "No customer reviews added yet."),
            hiddenCount > 0
              ? hP(
                  "cms-review-archive-note",
                  "+" +
                    hiddenCount +
                    " more " +
                    (hiddenCount === 1 ? "review" : "reviews") +
                    " · Preview displays the " +
                    MAX_LIST_ITEMS +
                    " most recent"
                )
              : null
          )
        )
      );
    }
  });

  // =========================================================================
  // 6. ContentPreview (assets/data/content.json)
  // =========================================================================

  const CONTENT_SECTIONS = [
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

  const SITE_FLAG_GROUPS = [
    {
      title: "Shop & Catalog",
      flags: [
        { key: "enableApothecaryQuiz", label: "Product Quiz" },
        { key: "enableCustomBoxBuilder", label: "Custom Box Builder" },
        { key: "enableScentFilter", label: "Scent Filter" },
        { key: "enableAllergenFilters", label: "Allergen Filters" },
        { key: "enableIngredientsModal", label: "Ingredients Info" },
        { key: "enableLocalPickup", label: "Local Pick-Up" },
        { key: "enableRestockAlerts", label: "Launch Alerts" },
        { key: "showLiveStock", label: "Live Stock Counts" },
        { key: "enableSquareSync", label: "Square Stock Sync" },
        { key: "enableLoyaltyPoints", label: "Loyalty Points" },
        { key: "enableOrderStatusLookup", label: "Order Lookup" },
        { key: "enableOrderHistory", label: "Your Orders Page" },
        { key: "enablePromoCodes", label: "Promo Codes" }
      ]
    },
    {
      title: "Sitewide & Content",
      flags: [
        { key: "enableLiveChat", label: "Live Chat (Tawk.to)", defaultOn: false },
        { key: "enableJournal", label: "Journal (Blog)", defaultOn: false },
        { key: "enableSocialFeed", label: "Social Feed" },
        { key: "enableCountdownTicker", label: "Event Countdown" },
        { key: "enableDispatchCountdown", label: "Shipping Cutoff", defaultOn: false },
        { key: "enableEventJsonLd", label: "Google Event Search" }
      ]
    },
    {
      title: "Emails & Automations",
      flags: [
        { key: "enableOrderEmails", label: "Order Emails" },
        { key: "enableUsageGuideEmails", label: "Usage Guide Emails" },
        { key: "enableReplenishmentEmails", label: "Restock Reminders" },
        { key: "enableLowStockAlerts", label: "Low-Stock Alerts", defaultOn: false },
        { key: "enableOrderDigest", label: "Daily Order Digest" },
        { key: "enableMarketReminders", label: "Market Reminders" },
        { key: "enableWorkshopReminders", label: "Workshop Reminders" },
        { key: "enableReactionExport", label: "Reaction Reports" }
      ]
    }
  ];

  const SITE_AUTOMATION_EMAILS = [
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

  const ANNOUNCEMENT_ACCENTS = ["default", "whiskey", "moss", "lavender", "rust"];

  const SOCIAL_PLATFORM_LABELS = {
    instagram: "Instagram",
    tiktok: "TikTok",
    facebook: "Facebook",
    etsy: "Etsy shop",
    pinterest: "Pinterest",
    youtube: "YouTube"
  };

  const LOYALTY_SAMPLE_PRICE = 24;
  const USAGE_GUIDE_DEFAULT_DAYS = 4;
  const USAGE_GUIDE_MAX_DAYS = 60;
  const REPLENISHMENT_MIN_DAYS = 7;
  const REPLENISHMENT_MAX_DAYS = 180;

  function formatSocialPlatformLabel(key) {
    const raw = safeString(key);
    if (!raw) return "";
    const lower = raw.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(SOCIAL_PLATFORM_LABELS, lower)) {
      return SOCIAL_PLATFORM_LABELS[lower];
    }
    return raw;
  }

  function splitCopyParagraphs(raw) {
    const text = safeString(raw);
    if (!text) return [];
    return text
      .replace(/\r\n?/g, "\n")
      .split(/\n\s*\n/)
      .map((para) => {
        return para.trim();
      })
      .filter(Boolean);
  }

  function renderCopyParagraphs(raw, fieldName) {
    const paragraphs = splitCopyParagraphs(raw);
    if (paragraphs.length === 0) return null;
    const props = { className: "cms-copy-paragraphs" };
    if (fieldName) props["data-copy-field"] = fieldName;
    return hDiv(
      props,
      paragraphs.map((para, idx) => {
        return hP({ className: "cms-pdp-copy", key: idx }, para);
      })
    );
  }

  function resolveSiteLoyalty(site) {
    return sharedUtils.getLoyaltyConfig({ site });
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
    const enabled = site.enableUsageGuideEmails !== false;
    const raw = site.usageGuideDelayDays;
    let days = USAGE_GUIDE_DEFAULT_DAYS;
    if (raw !== "" && raw !== null && raw !== undefined && typeof raw !== "boolean") {
      const parsed = Number(raw);
      if (isFinite(parsed) && parsed >= 0) {
        days = Math.min(parsed, USAGE_GUIDE_MAX_DAYS);
      }
    }
    const dayWord = days === 1 ? "day" : "days";
    return {
      enabled,
      days,
      summary: days + " " + dayWord + " after shipping"
    };
  }

  function resolveReplenishmentSchedule(site) {
    const enabled = site.enableReplenishmentEmails !== false;
    const raw = site.replenishmentDelayDays;
    let usingCategoryDefaults = true;
    let days = null;
    if (raw !== "" && raw !== null && raw !== undefined && typeof raw !== "boolean") {
      const parsed = Number(raw);
      if (isFinite(parsed) && parsed > 0) {
        days = Math.min(
          Math.max(Math.round(parsed), REPLENISHMENT_MIN_DAYS),
          REPLENISHMENT_MAX_DAYS
        );
        usingCategoryDefaults = false;
      }
    }
    return {
      enabled,
      usingCategoryDefaults,
      days,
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
    const val = raw.trim().toLowerCase();
    return ANNOUNCEMENT_ACCENTS.includes(val) ? val : "default";
  }

  function safeObj(val) {
    return val && typeof val === "object" && !Array.isArray(val) ? val : {};
  }

  function isSiteFlagOn(site, flag) {
    return flag.defaultOn !== false ? site[flag.key] !== false : site[flag.key] === true;
  }

  function renderContentSiteSection(site, getAsset) {
    const announcement = safeObj(site.announcement);
    const seasonal = safeObj(site.seasonalNotice);
    const ritual = safeObj(site.ritualDefaults);
    const social = safeObj(site.social);
    const automations = safeObj(site.automations);
    const socialLabels = Object.keys(social)
      .filter((k) => {
        return typeof social[k] === "string" && social[k].trim();
      })
      .slice(0, 12)
      .map(formatSocialPlatformLabel)
      .filter(Boolean);

    const loyalty = resolveSiteLoyalty(site);
    const loyaltySample = formatLoyaltySample(LOYALTY_SAMPLE_PRICE, loyalty);
    const loyaltySingularText = loyalty.emoji + " Earn 1 " + loyalty.singular;
    const loyaltyRateNote =
      loyalty.rate +
      (loyalty.rate === 1 ? " pt" : " pts") +
      " per $1 · Singular: " +
      loyaltySingularText;

    const dispatchCutoff = resolveSiteDispatchCutoff(site);
    const dispatchCountdownOn = site.enableDispatchCountdown === true;

    const promoEnabled = site.enablePromoCodes !== false;
    const promoPrompt = resolveSitePromoPrompt(site);

    const usageGuideSchedule = resolveUsageGuideSchedule(site);
    const replenishmentSchedule = resolveReplenishmentSchedule(site);

    const announcementAccent = normalizeAnnouncementAccent(announcement.accent);
    const announcementLink = sanitizeLinkUrl(announcement.link);
    const announcementProps = {
      className:
        "cms-banner-bar cms-banner-announcement" +
        (announcementAccent !== "default" ? " announcement-accent-" + announcementAccent : "")
    };
    if (announcementAccent !== "default") {
      announcementProps["data-banner-accent"] = announcementAccent;
    }

    const seasonalLink = sanitizeLinkUrl(seasonal.link);
    const showInHeader = Boolean(seasonal.showInHeader);
    const showInCart = Boolean(seasonal.showInCart);

    const logoImg =
      typeof site.logoDesktop === "string" && site.logoDesktop.trim()
        ? resolveAssetUrl(getAsset, site.logoDesktop.trim())
        : null;
    const logoMobileImg =
      typeof site.logoMobile === "string" && site.logoMobile.trim()
        ? resolveAssetUrl(getAsset, site.logoMobile.trim())
        : null;
    const ogImg =
      typeof site.ogImage === "string" && site.ogImage.trim()
        ? resolveAssetUrl(getAsset, site.ogImage.trim())
        : null;

    return hDiv(
      { className: "cms-content-group", "data-content-section": "site" },
      announcement.enabled
        ? hDiv(
            announcementProps,
            hSpan(
              "cms-banner-copy",
              h("strong", null, "Announcement: "),
              safeString(announcement.text, "Announcement enabled (add text)")
            ),
            announcementLink
              ? hSpan(
                  { className: "cms-banner-link", "data-banner-link": announcementLink },
                  "→ " + announcementLink
                )
              : null
          )
        : null,
      seasonal.enabled
        ? hDiv(
            "cms-banner-bar cms-banner-seasonal",
            hSpan(
              "cms-banner-copy",
              h("strong", null, "Seasonal Notice: "),
              safeString(seasonal.text, "Seasonal notice enabled (add text)")
            ),
            seasonalLink
              ? hSpan(
                  { className: "cms-banner-link", "data-banner-link": seasonalLink },
                  "→ " + seasonalLink
                )
              : null,
            hSpan(
              "cms-banner-badges",
              showInHeader
                ? hSpan(
                    { className: "cms-banner-pill", "data-seasonal-placement": "header" },
                    "Header"
                  )
                : null,
              showInCart
                ? hSpan(
                    { className: "cms-banner-pill", "data-seasonal-placement": "cart" },
                    "Cart Drawer"
                  )
                : null,
              !showInHeader && !showInCart
                ? hSpan(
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
        hDiv(
          "cms-card-grid",
          hDiv(
            "cms-mini-card",
            h("strong", null, safeString(site.newsletterTitle, "Get 10% Off Your First Order")),
            hP("cms-mini-card-copy", safeString(site.newsletterSubtext, "")),
            safeString(site.welcomeCode)
              ? hSpan("cms-journal-tag", "Welcome Code: " + safeString(site.welcomeCode))
              : null
          ),
          hDiv(
            "cms-mini-card",
            h("strong", null, safeString(site.birthdayTitle, "Join The Birthday Club")),
            hP("cms-mini-card-copy", safeString(site.birthdaySubtext, ""))
          )
        ),
        safeString(ritual.title) || safeString(ritual.subtitle)
          ? hP(
              "cms-muted-note",
              "Pairings heading: " +
                [safeString(ritual.title), safeString(ritual.subtitle)].filter(Boolean).join(" — ")
            )
          : null,
        socialLabels.length > 0
          ? hP(
              { className: "cms-muted-note", "data-social-profiles": "true" },
              "Social profiles: " + socialLabels.join(", ")
            )
          : null,
        logoImg || logoMobileImg || ogImg
          ? hDiv(
              "cms-subblock cms-brand-media-grid",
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
          ? hP("cms-muted-note", "Footer: " + safeString(site.footerTagline))
          : null
      ),
      renderSectionCard(
        {
          eyebrow: "Storefront Experience & Timing",
          title: "Rewards, Shipping, Promo & Emails",
          props: { "data-content-card": "storefront-experience" }
        },
        hDiv(
          "cms-card-grid cms-storefront-grid",
          hDiv(
            {
              className:
                "cms-mini-card cms-storefront-card" + (loyalty.enabled ? "" : " is-inactive"),
              "data-preview-card": "loyalty",
              "data-card-active": loyalty.enabled ? "true" : "false"
            },
            hDiv(
              "cms-storefront-card-head",
              h("strong", null, "Loyalty Rewards Badge"),
              hSpan(
                {
                  className:
                    "cms-storefront-status" + (loyalty.enabled ? " is-active" : " is-paused"),
                  "data-loyalty-state": loyalty.enabled ? "active" : "inactive"
                },
                loyalty.enabled ? "Active" : "Inactive"
              )
            ),
            hDiv(
              "cms-storefront-preview-slot",
              hSpan(
                {
                  className: "alt-points-badge cms-loyalty-pill",
                  "data-loyalty-badge-sample": "plural"
                },
                loyaltySample.text
              )
            ),
            hP({ className: "cms-mini-card-copy", "data-loyalty-meta": "true" }, loyaltyRateNote)
          ),
          hDiv(
            {
              className:
                "cms-mini-card cms-storefront-card" + (dispatchCountdownOn ? "" : " is-inactive"),
              "data-preview-card": "dispatch",
              "data-card-active": dispatchCountdownOn ? "true" : "false"
            },
            hDiv(
              "cms-storefront-card-head",
              h("strong", null, "Shipping Cutoff"),
              hSpan(
                {
                  className:
                    "cms-storefront-status" + (dispatchCountdownOn ? " is-active" : " is-paused"),
                  "data-dispatch-state": dispatchCountdownOn ? "active" : "paused"
                },
                dispatchCountdownOn ? "Countdown live" : "Countdown paused"
              )
            ),
            hDiv(
              "cms-storefront-preview-slot",
              hSpan(
                { className: "cms-dispatch-pill", "data-dispatch-cutoff": dispatchCutoff.label },
                "Order by " + dispatchCutoff.label + " to ship today"
              )
            ),
            hP(
              "cms-mini-card-copy",
              dispatchCountdownOn ? "Public countdown active" : "Countdown paused"
            )
          ),
          hDiv(
            {
              className: "cms-mini-card cms-storefront-card" + (promoEnabled ? "" : " is-inactive"),
              "data-preview-card": "promo",
              "data-card-active": promoEnabled ? "true" : "false"
            },
            hDiv(
              "cms-storefront-card-head",
              h("strong", null, "Cart Promo Prompt"),
              hSpan(
                {
                  className: "cms-storefront-status" + (promoEnabled ? " is-active" : " is-paused"),
                  "data-promo-state": promoEnabled ? "active" : "paused"
                },
                promoEnabled ? "Active in cart" : "Paused"
              )
            ),
            hDiv(
              {
                className: "cms-promo-prompt-box" + (promoEnabled ? "" : " is-paused"),
                "data-promo-prompt": promoPrompt,
                "aria-disabled": "true"
              },
              renderInertTagIcon(),
              hSpan("cms-promo-prompt-text", promoPrompt)
            )
          ),
          hDiv(
            {
              className: "cms-mini-card cms-storefront-card",
              "data-preview-card": "emails"
            },
            hDiv("cms-storefront-card-head", h("strong", null, "Post-Purchase Emails")),
            hDiv(
              "cms-email-schedule",
              hDiv(
                {
                  className: "cms-email-row" + (usageGuideSchedule.enabled ? "" : " is-paused"),
                  "data-email-schedule": "usageGuide",
                  "data-email-active": usageGuideSchedule.enabled ? "true" : "false"
                },
                hSpan("cms-email-row-copy", "Usage Guide — " + usageGuideSchedule.summary),
                hSpan(
                  "cms-storefront-status" +
                    (usageGuideSchedule.enabled ? " is-active" : " is-paused"),
                  usageGuideSchedule.enabled ? "Active" : "Paused"
                )
              ),
              hDiv(
                {
                  className: "cms-email-row" + (replenishmentSchedule.enabled ? "" : " is-paused"),
                  "data-email-schedule": "replenishment",
                  "data-email-active": replenishmentSchedule.enabled ? "true" : "false"
                },
                hSpan("cms-email-row-copy", "Restock Reminder — " + replenishmentSchedule.summary),
                hSpan(
                  "cms-storefront-status" +
                    (replenishmentSchedule.enabled ? " is-active" : " is-paused"),
                  replenishmentSchedule.enabled ? "Active" : "Paused"
                )
              )
            )
          )
        )
      ),
      renderSectionCard(
        { eyebrow: "Storefront Feature Switches", subtitle: "Active & Inactive Features" },
        hDiv(
          "cms-flag-groups",
          SITE_FLAG_GROUPS.map((group, gIdx) => {
            return hDiv(
              { className: "cms-flag-group", key: gIdx },
              hDiv("cms-flag-group-title", group.title),
              hDiv(
                "cms-chip-list",
                group.flags.map((f) => {
                  const on = isSiteFlagOn(site, f);
                  return hSpan(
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
        hDiv(
          "cms-card-grid",
          SITE_AUTOMATION_EMAILS.map((item) => {
            const copy = safeString(automations[item.key]);
            const isCustom = copy.length > 0;
            return hDiv(
              {
                className: "cms-mini-card",
                key: item.key,
                "data-automation-key": item.key,
                "data-automation-custom": isCustom ? "true" : "false"
              },
              h("strong", null, item.label),
              isCustom
                ? hP("cms-mini-card-copy", copy)
                : hP("cms-muted-note", "Using built-in default wording.")
            );
          })
        )
      )
    );
  }

  function renderContentHomeSection(home, getAsset) {
    const heroTitle = safeString(home.heroTitle, "Self-Care For The Black Sheep & Bold Hearts");
    const heroText = safeString(home.heroText, "");
    const heroImg =
      typeof home.heroImage === "string" && home.heroImage.trim()
        ? resolveAssetUrl(getAsset, home.heroImage.trim())
        : null;
    const featureImg =
      typeof home.featureImage === "string" && home.featureImage.trim()
        ? resolveAssetUrl(getAsset, home.featureImage.trim())
        : null;
    const badgesObj = safeObj(home.badges);
    const trustBadges = [];
    for (let bIdx = 1; bIdx <= 4; bIdx++) {
      const bTitle = safeString(badgesObj["badge" + bIdx + "Title"]);
      const bText = safeString(badgesObj["badge" + bIdx + "Text"]);
      if (bTitle || bText) trustBadges.push({ title: bTitle, text: bText });
    }
    const featured = safeObj(home.featured);
    const story = safeObj(home.story);
    const reviews = safeObj(home.reviews);
    const community = safeObj(home.community);
    const findUs = safeObj(home.findUs);

    return hDiv(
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
        heroText ? hP("cms-hero-sub", heroText) : null,
        trustBadges.length > 0
          ? hDiv(
              "cms-card-grid",
              trustBadges.map((b, idx) => {
                return hDiv(
                  { className: "cms-mini-card", key: idx },
                  h("strong", null, b.title),
                  b.text ? hP("cms-mini-card-copy", b.text) : null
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
            hDiv(
              "cms-card-grid",
              [
                { label: "Featured", obj: featured },
                { label: "Reviews", obj: reviews },
                { label: "Community", obj: community },
                { label: "Find Us", obj: findUs }
              ]
                .filter((s) => {
                  return (
                    safeString(s.obj.title) || safeString(s.obj.eyebrow) || safeString(s.obj.text)
                  );
                })
                .map((s, idx) => {
                  return hDiv(
                    { className: "cms-mini-card", key: idx },
                    hDiv("cms-mini-card-meta", safeString(s.obj.eyebrow, s.label)),
                    safeString(s.obj.title) ? h("strong", null, safeString(s.obj.title)) : null,
                    safeString(s.obj.text) ? hP("cms-mini-card-copy", safeString(s.obj.text)) : null
                  );
                })
            )
          )
        : null
    );
  }

  function renderContentAboutSection(about, getAsset) {
    const bioImg =
      typeof about.bioImage === "string" && about.bioImage.trim()
        ? resolveAssetUrl(getAsset, about.bioImage.trim())
        : null;
    const secImg =
      typeof about.secondaryImage === "string" && about.secondaryImage.trim()
        ? resolveAssetUrl(getAsset, about.secondaryImage.trim())
        : null;
    const community = safeObj(about.community);
    const closing = safeObj(about.closing);

    return renderSectionCard(
      {
        eyebrow: "About Page",
        title: safeString(about.heroTitle, "About Y'allternative Living"),
        props: { "data-content-section": "about" }
      },
      safeString(about.heroIntro) ? hP("cms-hero-sub", safeString(about.heroIntro)) : null,
      safeString(about.bioHeading) || safeString(about.bio) || bioImg || secImg
        ? hDiv(
            "cms-subblock",
            safeString(about.bioHeading)
              ? h("h3", { className: "cms-section-subtitle" }, safeString(about.bioHeading))
              : null,
            bioImg || secImg
              ? hDiv(
                  "cms-about-images",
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
        ? hDiv(
            "cms-subblock",
            safeString(community.title)
              ? h("h3", { className: "cms-section-subtitle" }, safeString(community.title))
              : null,
            safeString(community.text) ? hP("cms-pdp-copy", safeString(community.text)) : null,
            safeString(community.quote)
              ? h("blockquote", { className: "cms-quote-box" }, safeString(community.quote))
              : null
          )
        : null,
      safeString(closing.title) || safeString(closing.text)
        ? hDiv(
            "cms-subblock",
            safeString(closing.title)
              ? h("h3", { className: "cms-section-subtitle" }, safeString(closing.title))
              : null,
            safeString(closing.text) ? hP("cms-pdp-copy", safeString(closing.text)) : null
          )
        : null
    );
  }

  function renderContentShopSection(shop, getAsset) {
    const sections = safeObj(shop.sections);
    const filterUi = safeObj(shop.filterUi);
    const safetyNotes = safeObj(shop.safetyNotes);
    const giftImg =
      typeof shop.giftCardImage === "string" && shop.giftCardImage.trim()
        ? resolveAssetUrl(getAsset, shop.giftCardImage.trim())
        : null;
    const filterLabels = Object.keys(filterUi)
      .map((k) => {
        return safeString(filterUi[k]);
      })
      .filter(Boolean)
      .slice(0, MAX_LIST_ITEMS);
    const safetyList = Object.keys(safetyNotes)
      .map((k) => {
        return safeString(safetyNotes[k]);
      })
      .filter(Boolean)
      .slice(0, MAX_LIST_ITEMS);
    const sectionCards = [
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
    ].filter((c) => {
      return c.title || c.text;
    });

    return renderSectionCard(
      {
        eyebrow: "Shop Page",
        title: safeString(shop.heroTitle, "Shop Collection"),
        props: { "data-content-section": "shop" }
      },
      safeString(shop.heroIntro) ? hP("cms-hero-sub", safeString(shop.heroIntro)) : null,
      giftImg
        ? h("img", {
            className: "cms-about-thumb",
            src: giftImg,
            alt: safeString(shop.giftCardImageAlt, "Gift card artwork"),
            loading: "lazy"
          })
        : null,
      sectionCards.length > 0
        ? hDiv(
            "cms-card-grid",
            sectionCards.map((c, idx) => {
              return hDiv(
                { className: "cms-mini-card", key: idx },
                c.eyebrow ? hDiv("cms-mini-card-meta", c.eyebrow) : null,
                c.title ? h("strong", null, c.title) : null,
                c.text ? hP("cms-mini-card-copy", c.text) : null
              );
            })
          )
        : null,
      filterLabels.length > 0
        ? hDiv(
            "cms-subblock",
            hDiv("cms-flag-group-title", "Filter & Sort UI Labels"),
            hDiv(
              "cms-chip-list",
              filterLabels.map((lbl, idx) => {
                return hSpan({ className: "cms-filter-chip", key: idx }, lbl);
              })
            )
          )
        : null,
      safetyList.length > 0
        ? hDiv(
            "cms-subblock",
            hDiv("cms-flag-group-title", "Product Safety Notes"),
            h(
              "ul",
              { className: "cms-event-includes" },
              safetyList.map((note, idx) => {
                return h("li", { key: idx }, note);
              })
            )
          )
        : null
    );
  }

  function renderContentEventsSection(events) {
    const sections = safeObj(events.sections);
    const items = [
      { title: safeString(sections.upcomingTitle), text: "" },
      { title: safeString(sections.workshopsTitle), text: safeString(sections.workshopsIntro) },
      { title: safeString(sections.recentTitle), text: "" },
      { title: safeString(sections.followTitle), text: safeString(sections.followText) }
    ].filter((c) => {
      return c.title || c.text;
    });

    return renderSectionCard(
      {
        eyebrow: "Events Page",
        title: safeString(events.heroTitle, "Events & Pop-Ups"),
        props: { "data-content-section": "events" }
      },
      safeString(events.heroIntro) ? hP("cms-hero-sub", safeString(events.heroIntro)) : null,
      items.length > 0
        ? hDiv(
            "cms-card-grid",
            items.map((c, idx) => {
              return hDiv(
                { className: "cms-mini-card", key: idx },
                c.title ? h("strong", null, c.title) : null,
                c.text ? hP("cms-mini-card-copy", c.text) : null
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
      safeString(orders.lede) ? hP("cms-hero-sub", safeString(orders.lede)) : null,
      hDiv(
        "cms-mini-card",
        safeString(orders.emailLabel) ? h("strong", null, safeString(orders.emailLabel)) : null,
        safeString(orders.emailHint)
          ? hP("cms-mini-card-copy", safeString(orders.emailHint))
          : null,
        hDiv(
          "cms-subblock",
          hSpan(
            "btn btn-primary btn-sm cms-preview-inert-btn",
            safeString(orders.buttonText, "Email me a link")
          )
        ),
        safeString(orders.confirmation)
          ? hP("cms-muted-note", safeString(orders.confirmation))
          : null
      )
    );
  }

  function renderContentContactSection(contact, getAsset) {
    const sections = safeObj(contact.sections);
    const contactImg =
      typeof contact.image === "string" && contact.image.trim()
        ? resolveAssetUrl(getAsset, contact.image.trim())
        : null;
    const contactEmail = safeString(contact.email);
    const namePlaceholder = safeString(contact.namePlaceholder, "Your name or handle");
    const emailPlaceholder = safeString(contact.emailPlaceholder, "you@email.com");
    const messagePlaceholder = safeString(
      contact.messagePlaceholder,
      "Got a custom salve blend in mind, need 50 favors for your gay wedding, or checking market stock before Saturday?"
    );
    const directTitle = safeString(sections.directTitle);
    const findTitle = safeString(sections.findTitle);
    const findText1 = safeString(sections.findText1);
    const findText2 = safeString(sections.findText2);
    const closingTitle = safeString(sections.closingTitle);
    const closingText = safeString(sections.closingText);

    return renderSectionCard(
      {
        eyebrow: "Contact Page",
        title: safeString(contact.heroTitle, "Contact Us"),
        props: { "data-content-section": "contact" }
      },
      safeString(contact.heroIntro) ? hP("cms-hero-sub", safeString(contact.heroIntro)) : null,
      contactImg
        ? h("img", {
            className: "cms-about-thumb",
            src: contactImg,
            alt: safeString(contact.imageAlt, "Contact photo"),
            loading: "lazy"
          })
        : null,
      hDiv(
        "cms-card-grid",
        hDiv(
          { className: "cms-mini-card", "data-contact-card": "form" },
          h("strong", null, safeString(sections.formTitle, "Send a Message")),
          safeString(sections.formDesc)
            ? hP("cms-mini-card-copy", safeString(sections.formDesc))
            : null,
          hDiv(
            { className: "cms-subblock", "data-contact-placeholders": "true" },
            hP(
              { className: "cms-muted-note", "data-contact-placeholder": "name" },
              "Name hint: " + namePlaceholder
            ),
            hP(
              { className: "cms-muted-note", "data-contact-placeholder": "email" },
              "Email hint: " + emailPlaceholder
            ),
            hP(
              { className: "cms-muted-note", "data-contact-placeholder": "message" },
              "Message hint: " + messagePlaceholder
            )
          )
        ),
        directTitle || contactEmail
          ? hDiv(
              { className: "cms-mini-card", "data-contact-card": "direct" },
              h("strong", null, directTitle || "Direct & Socials"),
              contactEmail ? hP("cms-muted-note", "Email: " + contactEmail) : null
            )
          : null,
        findTitle || findText1 || findText2
          ? hDiv(
              { className: "cms-mini-card", "data-contact-card": "find" },
              h("strong", null, findTitle || "Find Us In Person"),
              findText1 ? hP("cms-mini-card-copy", findText1) : null,
              findText2 ? hP("cms-mini-card-copy", findText2) : null
            )
          : null,
        closingTitle || closingText
          ? hDiv(
              { className: "cms-mini-card", "data-contact-card": "closing" },
              closingTitle ? h("strong", null, closingTitle) : null,
              closingText ? hP("cms-mini-card-copy", closingText) : null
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
      safeString(faq.heroIntro) ? hP("cms-hero-sub", safeString(faq.heroIntro)) : null
    );
  }

  function renderContentJournalSection(journal, site) {
    const siteObj = safeObj(site);
    const journalOn = isSiteFlagOn(siteObj, { key: "enableJournal", defaultOn: false });
    const disabledBannerEl = !journalOn
      ? hDiv(
          { className: "cms-banner-bar cms-banner-draft", role: "status" },
          h("strong", null, "Journal is turned off — "),
          "The Journal page, posts, navigation link, and RSS feed stay hidden until Site · Show the Journal (blog) is enabled under Switches & branding."
        )
      : null;

    const navLabels = [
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
      disabledBannerEl,
      safeString(journal.lede) ? hP("cms-hero-sub", safeString(journal.lede)) : null,
      navLabels.length > 0
        ? hDiv(
            "cms-chip-list",
            navLabels.map((lbl, idx) => {
              return hSpan({ className: "cms-journal-tag", key: idx }, lbl);
            })
          )
        : null
    );
  }

  // Static allowlist of vDOM SVG icon descriptors matching SEARCH_CHIP_ICONS in
  // scripts/build-site-data.js and assets/js/main.js (zero dangerouslySetInnerHTML).
  const SEARCH_CHIP_ICON_SPECS = {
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
    const key = safeString(rawIcon, "");
    return key && Object.hasOwn(SEARCH_CHIP_ICON_SPECS, key) ? key : "sparkle";
  }

  function renderSearchChipIcon(rawIcon) {
    const iconKey = resolveSearchChipIconKey(rawIcon);
    const shapes = SEARCH_CHIP_ICON_SPECS[iconKey];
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
      shapes.map((shape, idx) => {
        return h(shape[0], Object.assign({ key: idx }, shape[1]));
      })
    );
  }

  function renderContentSearchSection(search) {
    const chips = Array.isArray(search.popularChips)
      ? search.popularChips
          .filter((c) => {
            return c && typeof c === "object" && safeString(c.label);
          })
          .slice(0, MAX_LIST_ITEMS)
      : [];
    const synonymRows = [];
    if (Array.isArray(search.extraSynonyms)) {
      search.extraSynonyms.slice(0, MAX_LIST_ITEMS).forEach((s, idx) => {
        if (typeof s === "string" && s.trim()) {
          synonymRows.push(
            hDiv(
              { className: "cms-synonym-row", key: "str-" + idx },
              hSpan("cms-synonym-key", s.trim())
            )
          );
          return;
        }
        if (!s || typeof s !== "object") return;
        const synKey = safeString(s.key);
        const terms = Array.isArray(s.terms)
          ? s.terms
              .slice(0, MAX_LIST_ITEMS)
              .map((t) => {
                if (typeof t === "string") return t.trim();
                if (t && typeof t === "object") return safeString(t.term);
                return "";
              })
              .filter(Boolean)
          : [];
        if (!synKey && terms.length === 0) return;
        synonymRows.push(
          hDiv(
            { className: "cms-synonym-row", key: (synKey || "syn") + "-" + idx },
            hSpan("cms-synonym-key", synKey || "—"),
            hSpan({ className: "cms-synonym-arrow", "aria-hidden": "true" }, "→"),
            hSpan("cms-synonym-terms", terms.length > 0 ? terms.join(", ") : "No search terms yet")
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
        ? hDiv(
            "cms-chip-list",
            chips.map((c, idx) => {
              const q = safeString(c.query);
              return hSpan(
                { className: "cms-filter-chip cms-search-chip", key: idx },
                renderSearchChipIcon(c.icon),
                hSpan("cms-search-chip-text", safeString(c.label) + (q ? " → " + q : ""))
              );
            })
          )
        : hP("cms-muted-note", "No popular search chips configured yet."),
      synonymRows.length > 0
        ? hDiv(
            "cms-subblock",
            h(
              "h4",
              { className: "cms-pdp-heading" },
              "Extra Search Synonyms (" + synonymRows.length + ")"
            ),
            hDiv("cms-synonym-list", synonymRows)
          )
        : null
    );
  }

  function renderContentLegalSection(legal) {
    const privacy = safeObj(legal.privacy);
    const terms = safeObj(legal.terms);
    const policies = safeObj(legal.policies);

    return renderSectionCard(
      {
        eyebrow: "Legal Pages",
        title: "Privacy, Terms & Store Policies",
        props: { "data-content-section": "legal" }
      },
      hDiv(
        "cms-card-grid",
        [
          { name: "Privacy Policy", obj: privacy },
          { name: "Terms & Conditions", obj: terms },
          { name: "Store Policies", obj: policies }
        ].map((item, idx) => {
          const updated = safeString(item.obj.lastUpdated);
          return hDiv(
            { className: "cms-mini-card", key: idx },
            h("strong", null, item.name),
            updated ? hDiv("cms-mini-card-meta", "Updated " + updated) : null,
            safeString(item.obj.intro) ? hP("cms-mini-card-copy", safeString(item.obj.intro)) : null
          );
        })
      )
    );
  }

  const ContentPreview = createPreviewClass({
    initialState: { activeSection: "all" },

    render: function () {
      const self = this;
      const data = resolveEntryData(this.props);
      const getAsset = this.props && this.props.getAsset;
      const activeSection =
        this.state && typeof this.state.activeSection === "string"
          ? this.state.activeSection
          : "all";

      const show = (id) => {
        return activeSection === "all" || activeSection === id;
      };

      const tabItems = [{ id: "all", label: "All" }].concat(CONTENT_SECTIONS);

      return renderPreviewShell(
        this,
        "Site Settings & Copy Preview",
        hDiv(
          {
            className: "cms-section-tabs",
            role: "group",
            "aria-label": "Site Settings section filter"
          },
          tabItems.map((tab) => {
            const isActive = activeSection === tab.id;
            return h(
              "button",
              {
                type: "button",
                key: tab.id,
                className: "cms-section-tab" + (isActive ? " is-active" : ""),
                "aria-pressed": isActive ? "true" : "false",
                "data-section-tab": tab.id,
                onClick: () => {
                  self.setState({ activeSection: tab.id });
                }
              },
              tab.label
            );
          })
        ),
        hDiv(
          "cms-singleton-preview",
          show("site") ? renderContentSiteSection(safeObj(data.site), getAsset) : null,
          show("home") ? renderContentHomeSection(safeObj(data.home), getAsset) : null,
          show("about") ? renderContentAboutSection(safeObj(data.about), getAsset) : null,
          show("shop") ? renderContentShopSection(safeObj(data.shop), getAsset) : null,
          show("events") ? renderContentEventsSection(safeObj(data.events)) : null,
          show("orders") ? renderContentOrdersSection(safeObj(data.orders)) : null,
          show("contact") ? renderContentContactSection(safeObj(data.contact), getAsset) : null,
          show("faq") ? renderContentFaqSection(safeObj(data.faq)) : null,
          show("journal")
            ? renderContentJournalSection(safeObj(data.journal), safeObj(data.site))
            : null,
          show("search") ? renderContentSearchSection(safeObj(data.search)) : null,
          show("legal") ? renderContentLegalSection(safeObj(data.legal)) : null
        )
      );
    }
  });

  // =========================================================================
  // 7. QuizPreview (assets/data/quiz.json)
  // =========================================================================

  const QuizPreview = createPreviewClass({
    subscribeCatalog: true,

    render: function () {
      const data = resolveEntryData(this.props);

      const eyebrow = safeString(data.eyebrow, "Apothecary Matchmaker");
      const title = safeString(data.title, "Find Your Custom Self-Care Match");
      const subtitle = safeString(data.subtitle, "");
      const buttonText = safeString(data.buttonText, "Take the Quiz");
      const modalTitle = safeString(data.modalTitle, "Your Questions");
      const modalSubtitle = safeString(data.modalSubtitle, "");

      const questions = Array.isArray(data.questions)
        ? data.questions
            .filter((q) => {
              return q && typeof q === "object";
            })
            .slice(0, MAX_QUIZ_QUESTIONS)
        : [];

      return renderPreviewShell(
        this,
        "Apothecary Quiz Preview",
        hDiv(
          "cms-singleton-preview",
          // Intro Banner
          renderSectionCard(
            { className: "cms-quiz-banner", eyebrow, title },
            subtitle ? hP("cms-pdp-copy", subtitle) : null,
            hSpan("btn btn-primary btn-sm cms-preview-inert-btn", buttonText)
          ),

          // Modal Questions Preview
          renderSectionCard(
            { eyebrow: "Quiz Modal Steps", subtitle: modalTitle },
            modalSubtitle ? hP("cms-muted-note", modalSubtitle) : null,
            questions.length > 0
              ? questions.map((q, qIdx) => {
                  const opts = Array.isArray(q.options)
                    ? q.options
                        .filter((o) => {
                          return o && typeof o === "object";
                        })
                        .slice(0, MAX_QUIZ_OPTIONS)
                    : [];
                  const stepSubtitle = safeString(q.subtitle);
                  const isMulti = safeString(q.type) === "multi";
                  const isOptional = Boolean(q.optional || isMulti);
                  const stepBadges = [];
                  if (isMulti) {
                    stepBadges.push(
                      hSpan(
                        { className: "cms-quiz-badge cms-quiz-badge-multi", key: "multi" },
                        "Multi-select filter"
                      )
                    );
                  }
                  if (isOptional) {
                    stepBadges.push(
                      hSpan(
                        { className: "cms-quiz-badge cms-quiz-badge-optional", key: "optional" },
                        "Optional"
                      )
                    );
                  }
                  return hDiv(
                    {
                      className: "cms-quiz-step" + (isMulti ? " is-multi" : ""),
                      "data-step-type": isMulti ? "multi" : "single",
                      key: qIdx
                    },
                    hDiv(
                      "cms-quiz-step-header",
                      h(
                        "h4",
                        { className: "cms-quiz-step-title" },
                        safeString(q.title, "Step " + (qIdx + 1))
                      ),
                      stepBadges.length > 0 ? hDiv("cms-quiz-step-badges", stepBadges) : null
                    ),
                    stepSubtitle ? hP("cms-muted-note cms-quiz-step-subtitle", stepSubtitle) : null,
                    hDiv(
                      "cms-card-grid",
                      opts.map((opt, oIdx) => {
                        const recProdIds = Array.isArray(opt.recommendedProductIds)
                          ? opt.recommendedProductIds
                              .map((id) => {
                                return safeString(id);
                              })
                              .filter(Boolean)
                          : [];
                        const recBundleIds = Array.isArray(opt.recommendedBundleIds)
                          ? opt.recommendedBundleIds
                              .map((id) => {
                                return safeString(id);
                              })
                              .filter(Boolean)
                          : [];
                        const recProdCount = recProdIds.length;
                        const recBundleCount = recBundleIds.length;
                        const recProdNames = recProdIds.slice(0, 20).map((id) => {
                          const prod = resolveProductById(id);
                          return typeof prod?.name === "string" && prod.name.trim()
                            ? prod.name.trim()
                            : id;
                        });
                        const recBundleNames = recBundleIds.slice(0, 20).map((id) => {
                          const bundle = resolveBundleById(id);
                          return typeof bundle?.name === "string" && bundle.name.trim()
                            ? bundle.name.trim()
                            : id;
                        });
                        const hasWeight =
                          typeof opt.scoreWeight === "number" && isFinite(opt.scoreWeight);
                        const weightText = hasWeight
                          ? "Weight: " + opt.scoreWeight
                          : "Weight: 5 (default)";
                        const shopConcernId = safeString(opt.shopConcern);
                        const shopConcernObj = shopConcernId
                          ? resolveConcernById(shopConcernId)
                          : null;
                        const shopConcernLabel =
                          typeof shopConcernObj?.name === "string" && shopConcernObj.name.trim()
                            ? shopConcernObj.name.trim()
                            : shopConcernId;
                        const optCategoryIds = Array.isArray(opt.categories)
                          ? opt.categories
                              .map((id) => {
                                return safeString(id);
                              })
                              .filter(Boolean)
                              .slice(0, MAX_TAG_PILLS)
                          : [];
                        const optIcon = safeString(opt.icon);
                        const isExclusive = Boolean(opt.exclusive);
                        const ruleChips = [];
                        if (!isMulti) {
                          ruleChips.push(
                            hSpan({ className: "cms-stat-pill", key: "weight" }, weightText)
                          );
                        }
                        if (shopConcernLabel) {
                          ruleChips.push(
                            hSpan(
                              { className: "cms-stat-pill", key: "concern" },
                              "Shop shelf: " + shopConcernLabel
                            )
                          );
                        }
                        optCategoryIds.forEach((catId, cIdx) => {
                          ruleChips.push(
                            hSpan(
                              { className: "cms-stat-pill", key: "cat-" + cIdx },
                              "Category: " + resolveCategoryLabel(catId)
                            )
                          );
                        });
                        if (opt.matchBundles) {
                          ruleChips.push(
                            hSpan(
                              { className: "cms-stat-pill", key: "match-bundles" },
                              "Matches gift bundles"
                            )
                          );
                        }
                        if (opt.matchFeatured) {
                          ruleChips.push(
                            hSpan(
                              { className: "cms-stat-pill", key: "match-featured" },
                              "Matches featured products"
                            )
                          );
                        }
                        const optionBody = hDiv(
                          "cms-quiz-option-body",
                          h(
                            "strong",
                            { className: "cms-quiz-option-label" },
                            optIcon
                              ? hSpan(
                                  { className: "cms-quiz-option-icon", "aria-hidden": "true" },
                                  optIcon
                                )
                              : null,
                            safeString(opt.label, "Option " + (oIdx + 1))
                          ),
                          safeString(opt.description)
                            ? hP("cms-mini-card-copy", safeString(opt.description))
                            : null,
                          isExclusive
                            ? hSpan(
                                "cms-quiz-badge cms-quiz-exclusive-badge",
                                "Clears other choices"
                              )
                            : null,
                          recProdCount || recBundleCount
                            ? hDiv(
                                "cms-mini-card-meta",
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
                            ? hDiv(
                                "cms-mini-card-meta cms-quiz-rec-products",
                                "Products: " + recProdNames.join(", ")
                              )
                            : null,
                          recBundleNames.length
                            ? hDiv(
                                "cms-mini-card-meta cms-quiz-rec-bundles",
                                "Bundles: " + recBundleNames.join(", ")
                              )
                            : null,
                          ruleChips.length > 0
                            ? hDiv("cms-chip-list cms-quiz-rule-chips", ruleChips)
                            : null
                        );
                        return hDiv(
                          {
                            className: "cms-mini-card" + (isMulti ? " cms-quiz-option-multi" : ""),
                            key: oIdx
                          },
                          isMulti
                            ? hSpan({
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
              : hP("cms-muted-note", "No quiz questions configured yet.")
          )
        )
      );
    }
  });

  // =========================================================================
  // 8. SocialFeedPreview (assets/data/social-feed.json)
  // =========================================================================

  const SocialFeedPreview = createPreviewClass({
    subscribeCatalog: true,

    render: function () {
      const data = resolveEntryData(this.props);
      const getAsset = this.props && this.props.getAsset;

      const posts = Array.isArray(data.posts)
        ? data.posts
            .filter((p) => {
              return p && typeof p === "object";
            })
            .slice(0, MAX_SOCIAL_POSTS)
        : [];

      return renderPreviewShell(
        this,
        "Social Feed Backup Preview",
        hDiv(
          "cms-singleton-preview",
          renderSectionCard(
            {
              eyebrow: "Customer Community",
              title: "Backup Social Photo Strip (" + posts.length + ")"
            },
            posts.length > 0
              ? hDiv(
                  "cms-social-grid",
                  posts.map((post, idx) => {
                    const imgUrl = resolveAssetUrl(getAsset, post.image);
                    const caption = safeString(post.caption, "");
                    const handle = safeString(post.handle, "@yallternativeliving");
                    const prodId = safeString(post.productId, "");
                    const linkedProd = prodId ? resolveProductById(prodId) : null;
                    const catalogProdName =
                      typeof linkedProd?.name === "string" && linkedProd.name.trim()
                        ? linkedProd.name.trim()
                        : "";
                    const prodDisplayName = safeString(post.productName, "") || catalogProdName;
                    const prodName = prodDisplayName || prodId;
                    const rawUrl = safeString(post.url, "");
                    const postLink =
                      typeof sharedUtils?.instagramPermalink === "function"
                        ? sharedUtils.instagramPermalink(rawUrl)
                        : "";
                    const hasInvalidUrl = Boolean(rawUrl && !postLink);
                    const isReel = Boolean(
                      post.isReel ||
                      post.mediaType === "VIDEO" ||
                      (postLink && /^https:\/\/(?:www\.)?instagram\.com\/reel\//i.test(postLink))
                    );
                    const badgeLabel = isReel ? "Reel" : safeString(post.badge, "Instagram");
                    const badgeNode = postLink
                      ? hDiv(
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
                          hSpan(null, badgeLabel)
                        )
                      : null;

                    let actionLinkNode = null;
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

                    const invalidUrlNotice = hasInvalidUrl
                      ? hDiv(
                          { className: "cms-social-url-warning", role: "alert" },
                          "Invalid Instagram link: storefront hides the badge and View Post link. Use an https://instagram.com /p/, /reel/, or /tv/ URL, or leave blank."
                        )
                      : null;

                    const customImageAlt = safeString(post.imageAlt, "");
                    const fallbackAltText = safeString(post.altText, "");
                    const imgAlt =
                      customImageAlt ||
                      fallbackAltText ||
                      (caption
                        ? "Instagram post: " + caption.slice(0, 80)
                        : "Y'allternative Living customer post");

                    return h(
                      "article",
                      { className: "cms-social-card", key: idx },
                      hDiv(
                        "cms-social-media",
                        h("img", {
                          className: "cms-social-img",
                          src: imgUrl,
                          alt: imgAlt,
                          loading: "lazy"
                        }),
                        badgeNode
                      ),
                      hDiv(
                        "cms-social-body",
                        hDiv("cms-social-handle", handle),
                        caption ? hP("cms-mini-card-copy", caption) : null,
                        prodName ? hSpan("cms-journal-tag", prodName) : null,
                        customImageAlt
                          ? hP("cms-muted-note cms-social-alt-note", "Alt: " + customImageAlt)
                          : null,
                        invalidUrlNotice,
                        actionLinkNode
                      )
                    );
                  })
                )
              : hP("cms-muted-note", "No backup social posts added yet.")
          )
        )
      );
    }
  });

  // =========================================================================
  // Registration & Exports
  // =========================================================================

  const ALL_PREVIEWS = {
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
    Object.keys(ALL_PREVIEWS).forEach((name) => {
      root.CMS.registerPreviewTemplate(name, ALL_PREVIEWS[name]);
    });
  }

  root.YL_CMS_PREVIEWS = Object.assign({}, ALL_PREVIEWS, {
    setCatalogData,
    resetCatalogData,
    sanitizeImageUrl,
    sanitizeLinkUrl
  });

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      ProductPreview,
      JournalPreview,
      StoreConfigPreview,
      EventsPreview,
      ReviewsPreview,
      ContentPreview,
      QuizPreview,
      SocialFeedPreview,
      ALL_PREVIEWS,
      CATEGORY_MAP,
      TAG_MAP,
      SEARCH_CHIP_ICON_SPECS,
      sanitizeImageUrl,
      sanitizeLinkUrl,
      setCatalogData,
      resetCatalogData
    };
  }
})();
