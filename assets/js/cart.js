/** @fileoverview On-site cart engine & drawer backed by Stripe Checkout (reads data-item-* attrs). */
/* global module, require */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isFn = (v) => typeof v === "function";
  var isStr = (v) => typeof v === "string";
  var isNum = (v) => typeof v === "number";
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;
  var siteConf = () => root.YL_CONTENT?.site || {};
  var utils = root.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var {
    bundlePriceFor: bundlePriceDollars,
    rootAbsImage: rootRelativeImage,
    DEFAULT_VOLUME_PRICING,
    getVolumePricingRules,
    normalizeGiftCardCode,
    money,
    todayInEastern: todayInEasternCart,
    bundleMembersAvailable,
    getLoyaltyConfig,
    loyaltyPointsForCents,
    getProductMap: getCartProductMap,
    escapeHtml,
    safeLinkUrl,
    pickupLabelFor,
    deltaForLabel
  } = utils;
  var a11y = root.YL_A11y || cjsReq("./modules/a11y-focus-live.js");

  var CART_SVGS = {
    gift: '<polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>',
    info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
    trash:
      '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    sparkle:
      '<path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/>',
    heart:
      '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
    truck:
      '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14v10Z"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
    check: '<polyline points="20 6 9 17 4 12"/>',
    leaf: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>',
    star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
    share:
      '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/>',
    chevron: '<polyline points="9 18 15 12 9 6"/>',
    tag: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>'
  };
  var cartSvg = (name, size, extraCls, strokeW) => {
    return (
      '<svg class="yl-cart-icon' +
      (extraCls ? " " + extraCls : "") +
      '" width="' +
      size +
      '" height="' +
      size +
      '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' +
      (strokeW || 2) +
      '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (CART_SVGS[name] || "") +
      "</svg>"
    );
  };
  var STORAGE_KEY = "yl-cart-v1";
  var CHECKOUT_URL = "/api/checkout"; // Cloudflare Worker route (workers/checkout.js)
  /* Same Worker, same-origin through the Netlify proxy. The legacy Netlify
     function path this replaced is deleted (404), so nothing on the site may
     name it any more. */
  var GIFT_CARD_BALANCE_URL = "/api/gift-card-balance";
  var GIFT_CARD_THROTTLED = "Too many attempts, try again in a minute.";
  /* The balance service is down or unreachable. Never a verdict on the card:
     a 503 used to read "Gift card code not found or exhausted." and a dropped
     connection printed the browser's own "Failed to fetch" (2026-12 audit),
     which tells someone holding a perfectly good card that it is worthless. */
  var GIFT_CARD_UNAVAILABLE =
    "Gift cards can't be checked right now. Your card is fine; try again in a moment.";
  /* The Worker's own words when a concurrent spend beat this session to the
     card. Only a fallback: it sends this text with the 409. */
  var GIFT_CARD_CONFLICT = "That gift card balance changed; please re-apply it.";
  /* Promo codes (Stripe promotion codes). The drawer asks the Worker whether
     a code works and for how much BEFORE checkout (workers/routes/promo-
     preview.js), so the total it shows is the total Stripe's page opens at.
     The same Worker attaches the code to the session; the drawer never
     decides a discount, it only previews one. */
  var PROMO_PREVIEW_URL = "/api/promo-preview";
  /* The Worker's own limit is 5 lookups a minute per client, so a cart
     edited line by line waits this long after the last change before it
     re-checks the code -- and the discount shown in between is recomputed
     locally from the code's own terms (see promoDiscountFor). */
  var PROMO_REVALIDATE_MS = 900;
  var PROMO_CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,39}$/;
  var DEFAULT_FREE_SHIP = 40; // products.json shop.freeShippingThreshold
  var MAX_QTY = 99;
  var GIFT_CARD_ID = "yallternative-gift-card";
  /* Workshop tickets: cart lines "ticket-<workshop id>", offered by the Buy
     Tickets button on an events-page workshop card and priced by the Worker
     from the same CMS entry (workers/state/tickets.js). */
  var TICKET_ID_PREFIX = "ticket-";
  /* Marks a known-id table built without the calendar: every ticket id
     passes it (see knownItemIds). Not a string any real id can be. */
  var ANY_TICKET = "\u0000any-ticket";

  /* A line that ships nothing: the gift card (emailed) and workshop tickets.
     Neither counts toward shipping, the free-shipping or free-salve
     milestones, the dispatch countdown or the pickup toggle -- the same split
     workers/checkout.js makes with physicalSubtotalCents. */
  var shipsNothing = (it) => {
    if (!it) return false;
    var id = String(it.id);
    return id === GIFT_CARD_ID || id.startsWith(TICKET_ID_PREFIX);
  };
  /* Flat shipping rate below the free-shipping threshold. Mirrors
     flatShippingRateCents in workers/checkout.js -- a business constant, not
     a CMS field -- so the drawer quotes the same number Stripe charges. */
  var FLAT_SHIPPING = 10;
  /* Bumping this means the stored cart shape changed; load() migrates
     anything older (see parseStoredCart). */
  var STORAGE_VERSION = 1;

  /* ---------------- Pure cart math (unit-testable in Node) ---------------- */

  /**
   * Computes a unique compound key identifying a cart line item.
   *
   * A line's identity equals product ID plus chosen variant label (e.g. "Tank Top / M").
   * Gift cards use unique `lineId` to preserve distinct recipient emails and messages.
   * Custom boxes key on constituent product IDs (`boxProductIds`).
   *
   * @param {!Object} item The cart line item.
   * @return {string} Composite line identifier.
   */
  var lineKey = (item) => {
    if (item.id === GIFT_CARD_ID) {
      return item.id + "|" + (item.lineId || item.variantLabel || "");
    }
    /* Two custom boxes with different contents are different lines, so key on
       the contents. Same shape of problem as gift cards, where two cards for
       different recipients mustn't merge into a quantity of 2. */
    if (item.id === "custom-box") {
      /* ...and on the scent/blend picked for each of them: a box of Shimmer
         Oil in Seduction is not the same box in Y'all Means All. */
      var boxKey = bundleVariantKey(item.bundleVariants);
      return item.id + "|" + (item.boxProductIds || []).join(",") + (boxKey ? "|" + boxKey : "");
    }
    /* A gift set whose members carry a size/scent/blend is identified by the
       choices too: "Pride Set / tee M" and "Pride Set / tee L" are two
       different things to pick, pack and ship, so they must not merge into
       one qty-2 line (live audit C1). */
    var bundleKey = bundleVariantKey(item.bundleVariants);
    if (bundleKey) return item.id + "|" + bundleKey;
    return item.id + "|" + (item.variantLabel || "");
  };

  /* The per-member choices a gift set was added with, as a stable string.
     Key order is sorted so two carts that recorded the same choices in a
     different order still collapse onto one line. */
  var bundleVariantKey = (bundleVariants) => {
    var clean = normalizeBundleVariants(bundleVariants);
    if (!clean) return "";
    return Object.keys(clean)
      .sort()
      .map((pid) => pid + "=" + clean[pid])
      .join(";");
  };

  /* Only ever a flat {productId: optionLabel} map of non-empty strings.
     localStorage and the ?cart= link are both shopper-writable, so anything
     else (nested objects, numbers, prototype junk) is discarded rather than
     carried into the checkout payload. */
  var normalizeBundleVariants = (raw) => {
    if (!raw || typeof raw !== "object" || isArr(raw)) return null;
    var plain = {};
    var found = 0;
    Object.keys(raw)
      .sort()
      .forEach((pid) => {
        var label = raw[pid];
        if (isStr(pid) && pid.trim() && isStr(label) && label.trim()) {
          plain[pid] = label;
          found = 1;
        }
      });
    return found ? plain : null;
  };

  var bundleVariantMembersFor = (bundle, catalog) => {
    if (!isArr(bundle?.productIds)) return [];
    var byId = getCartProductMap(catalog || getCatalog() || {});
    return bundle.productIds
      .map((id) => {
        var p = byId.get(id);
        return p?.variants?.options?.length
          ? { productId: id, product: p, options: p.variants.options }
          : null;
      })
      .filter(Boolean);
  };

  var isOptionSoldOut = (opt) => !!(opt && (opt.soldOut === true || opt.stock === 0));

  var boxChoiceMembers = (productIds, catalog) => {
    var byId = getCartProductMap(catalog || getCatalog() || {});
    var seen = {};
    return (isArr(productIds) ? productIds : [])
      .map((rawId) => {
        var id = String(rawId);
        if (seen[id]) return null;
        seen[id] = 1;
        var p = byId.get(id);
        if (!p?.variants?.options?.length) return null;
        var options = p.variants.options.filter((o) => o && isStr(o.label) && o.label);
        return {
          productId: id,
          product: p,
          variantName: p.variants.name || "Option",
          options,
          open: options.filter((o) => !isOptionSoldOut(o))
        };
      })
      .filter(Boolean);
  };

  var resolveBoxChoices = (productIds, picked, catalog) => {
    var clean = normalizeBundleVariants(picked) || {};
    var members = boxChoiceMembers(productIds, catalog);
    var out = {};
    var missing = [];
    members.forEach((m) => {
      var label = clean[m.productId];
      var opt = label
        ? m.open.find((o) => o.label === label)
        : m.open.length === 1
          ? m.open[0]
          : null;
      if (!opt) missing.push(m.productId);
      else out[m.productId] = opt.label;
    });
    return { choices: normalizeBundleVariants(out), missing, members };
  };

  var catalogBundle = (id) => {
    var s = String(id || "");
    var bare = s.startsWith("bundle-") ? s.slice(7) : s;
    return (
      (isArr(getCatalog()?.bundles) ? getCatalog().bundles : []).find((b) => b?.id === bare) || null
    );
  };

  var bundleLinePrice = (bundle, bundleVariants, catalog) => {
    if (!isArr(bundle?.productIds)) return 0;
    var byId = getCartProductMap(catalog || getCatalog() || {});
    var chosen = normalizeBundleVariants(bundleVariants) || {};
    var baseSum = 0;
    var deltaSum = 0;
    for (var id of bundle.productIds) {
      var p = byId.get(id);
      if (!p) return 0;
      baseSum += p.originalPrice || p.price || 0;
      var opt =
        chosen[id] && isArr(p.variants?.options)
          ? p.variants.options.find((o) => o?.label === chosen[id])
          : null;
      if (isNum(opt?.priceDelta)) deltaSum += opt.priceDelta;
    }
    return bundlePriceDollars(bundle, baseSum, deltaSum);
  };

  /* A bundle's price is either set outright (`price`) or worked out as a
   percentage off the sum of its parts (`discountPercent`, the older form
   and still the fallback). A chosen member option that costs more (the
   8 oz shea, the 24 oz soak) is added ON TOP:
     - explicit price: at face value, so a $5 upgrade costs $5;
     - percentage: folded into the full price before the discount, which is
       what that model has always done.
   Either way the picker never hands out a free upgrade. The identical rule
   lives in assets/js/cart.js, workers/checkout.js and
   scripts/build-site-data.js and the three MUST agree -- the Worker is the
   one that actually charges, and a mismatch means the drawer quotes a price
   the customer is not billed. */
  /* Gift-card amount bounds, the same numbers gift-card.js clamps to and
     workers/checkout.js enforces (GIFT_CARD_MIN / GIFT_CARD_MAX). */
  var GIFT_CARD_MIN_DOLLARS = 10;
  var GIFT_CARD_MAX_DOLLARS = 500;

  // cap: an optional per-product ceiling (from data-item-max-quantity, a
  // real stock count -- see main.js's addToCartHTML()), always additionally
  // bounded by the cart's own hard MAX_QTY.
  var clampQty = (n, cap) => {
    var q = parseInt(n, 10);
    if (isNaN(q) || q < 1) return 1;
    var ceiling = cap && cap > 0 ? Math.min(cap, MAX_QTY) : MAX_QTY;
    if (q > ceiling) return ceiling;
    return q;
  };

  /* Product pages carry a quantity stepper that writes data-item-quantity on
     the Add to Cart button; everywhere else the attribute is absent and the
     button adds one. This only decides the STARTING quantity for a brand
     new line (a tampered/huge value is still capped at MAX_QTY here) --
     addToList()/clampQty() re-clamp again, against the product's own
     maxQty, when the line is actually merged into the cart, so a tampered
     attribute can never exceed either ceiling. Kept a plain function
     (not routed through clampQty) because the two have different floors:
     an absent or 1-or-less attribute means "just one," not "clamp to 1." */
  var startQtyFromAttr = (rawQty) => {
    var parsedQty = parseInt(rawQty, 10);
    return !isNaN(parsedQty) && parsedQty > 1 ? Math.min(parsedQty, MAX_QTY) : 1;
  };

  var getCatalog = () =>
    root?.YL_PRODUCTS || globalThis.window?.YL_PRODUCTS || globalThis.YL_PRODUCTS || null;

  var getItemCategory = (item) => {
    if (!item?.id) return "";
    return (
      catalogEntry(item.id)?.category ||
      item.category ||
      (item.id === "frankincense-salve" || item.id === "sleep-salve" ? "salves" : "")
    );
  };

  var itemMatchesRule = (item, rule) => {
    if (!item?.id || !rule || rule.enabled === false || getItemCategory(item) !== rule.category) {
      return false;
    }
    if (!rule.qualifyingVariant) return true;
    var norm = (s) =>
      String(s || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, "");
    var normQ = norm(rule.qualifyingVariant);
    var v = item.variantLabel || item.variant;
    if (v) return norm(v) === normQ;
    if (String(item.id) === "miracle-balm") return false;
    if (String(item.id) === "sleep-salve") return true;
    var entry = catalogEntry(item.id);
    if (!entry || entry.variants?.options?.length) return false;
    return norm(
      (entry.name || "") + " " + (entry.blurb || "") + " " + (entry.description || "")
    ).includes(normQ);
  };

  var ruleQualifyingCount = (rule, items) => {
    if (!isArr(items) || !rule) return 0;
    return items.reduce(
      (sum, it) => sum + (itemMatchesRule(it, rule) ? Number(it.qty) || 1 : 0),
      0
    );
  };

  var salveRule = () =>
    getVolumePricingRules().find((r) => r.category === "salves") || DEFAULT_VOLUME_PRICING[0];

  var isQualifying2ozSalve = (item) => {
    return itemMatchesRule(item, salveRule());
  };

  var qualifying2ozSalveCount = (items) => {
    return ruleQualifyingCount(salveRule(), items);
  };

  var getActiveRuleForItem = (item, items) => {
    var matchedRule = null;
    var lowestPrice = null;
    for (var r of getVolumePricingRules()) {
      if (!itemMatchesRule(item, r)) continue;
      var count = isArr(items) ? ruleQualifyingCount(r, items) : item?.qty || 1;
      var minQ = isNum(r.minQuantity) ? r.minQuantity : 2;
      var price = Number(r.unitPrice);
      if (count >= minQ && (lowestPrice === null || price < lowestPrice)) {
        lowestPrice = price;
        matchedRule = r;
      }
    }
    return matchedRule;
  };

  /**
   * Calculates the effective unit price for an item, factoring in variant deltas
   * and any active volume pricing tiers.
   *
   * @param {!Object} item The item to evaluate.
   * @param {!Array<!Object>} items The full array of items currently in the cart.
   * @return {number} Unit price in dollars rounded to two decimal places.
   */
  var unitPrice = (item, items) => {
    var base =
      Math.round(Math.max(0, (Number(item.price) || 0) + (Number(item.variantDelta) || 0)) * 100) /
      100;
    var activeRule = getActiveRuleForItem(item, items);
    if (activeRule && isNum(activeRule.unitPrice)) {
      return Math.min(base, activeRule.unitPrice);
    }
    return base;
  };

  /**
   * Calculates the subtotal in dollars across all cart items.
   *
   * @param {!Array<!Object>} items Array of cart line items.
   * @return {number} Subtotal in dollars rounded to two decimal places.
   */
  var subtotal = (items) => {
    var raw = (items || []).reduce((sum, it) => sum + unitPrice(it, items) * it.qty, 0);
    return Math.round(raw * 100) / 100;
  };

  /**
   * Returns the aggregate count of all physical items in the cart.
   *
   * @param {!Array<!Object>} items Array of cart line items.
   * @return {number} Total unit count across all lines.
   */
  var totalCount = (items) => {
    return (items || []).reduce((n, it) => n + it.qty, 0);
  };

  /* Stock is counted per PRODUCT; a line is a product AND a size or scent.
     Capping each line on its own let a shopper put 4 of the 4 oz and 4 of
     the 8 oz in the cart for a butter with 4 on the shelf: the drawer quoted
     8, the Worker (which allocates per product across the whole cart) sold
     4, and the total at Stripe was not the one in the drawer (2026-12 audit).
     `roomFor` is what THIS line may hold once the product's other lines are
     counted: null for no cap, and 0 means the shelf is already spoken for.
     A gift card's cap of 1 is per recipient, not per shelf, and a custom
     box is keyed on its contents, so neither is shared across lines. */
  var sharesStockAcrossLines = (item) => {
    return !!item && item.id !== GIFT_CARD_ID && item.id !== "custom-box";
  };

  /* SIZES COUNTED SEPARATELY. When every option of a product carries its own
     `stock`, each size is its own shelf: the tee's L and 1X no longer share
     one number. The rule is workers/state/stock-units.js's (read its header)
     and scripts/stock-units.test.js holds this copy to it. Such a line gets
     a `stockKey` naming its size and takes the size's count as its cap, so
     two sizes of one tee stop sharing a cap while two lines of the SAME size
     (there are none today, but a key is cheaper than a promise) still do. A
     line with no stockKey shares by product id, exactly as before. */
  var stockOptionKey = (label) => {
    return String(label === null || label === undefined ? "" : label)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  };

  var optionCounted = (product) => {
    var options = product?.variants?.options;
    if (!isArr(options) || !options.length) return false;
    var seen = {};
    return options.every((o) => {
      if (!o || !isStr(o.label) || !isNum(o.stock) || !isFinite(o.stock)) {
        return false;
      }
      var key = stockOptionKey(o.label);
      if (!key || seen[key]) return false;
      return (seen[key] = true);
    });
  };

  var catalogEntry = (id) => {
    var list = getCatalog()?.products;
    return isArr(list) ? list.find((p) => p && p.id === id) || null : null;
  };

  /* Points a line at the size it draws from: sets `stockKey` and replaces
     `maxQty` with that size's own count. Leaves every other line (a product
     counted as a whole, a gift set, a gift card, a box) exactly as it came. */
  var applyOptionStock = (item, product) => {
    if (!sharesStockAcrossLines(item)) return item;
    var p = product || catalogEntry(item.id);
    var wanted = optionCounted(p) ? stockOptionKey(item.variantLabel) : "";
    var opt = wanted ? p.variants.options.find((o) => stockOptionKey(o.label) === wanted) : null;
    if (!opt) {
      delete item.stockKey;
      return item;
    }
    item.stockKey = item.id + "::" + wanted;
    item.maxQty = opt.stock > 0 ? Math.floor(opt.stock) : 0;
    return item;
  };

  var stockKeyOf = (item) => {
    return (item && item.stockKey) || (item && item.id);
  };

  /* GIFT SETS AND BOXES draw on their members' shelves: one unit of each
     member per set, from the size the set names or, failing that, the size
     the member's own page pre-selects -- workers/checkout.js allocateStock
     and stock-units.js unitFor, mirrored. They used to carry no cap at all,
     so the drawer quoted 13 sets of a kit whose shea butter had 4 on the
     shelf while the Worker quietly sold 4 (2026-12 audit). Returns
     [{key, stock, per}] for a set or box line, null for any other line. */
  var compositeMembers = (item) => {
    if (!item || item.id === GIFT_CARD_ID) return null;
    var ids =
      item.id === "custom-box"
        ? isArr(item.boxProductIds)
          ? item.boxProductIds
          : []
        : !catalogEntry(item.id)
          ? catalogBundle(item.id)?.productIds || null
          : null;
    if (!isArr(ids)) return null;
    var picked =
      item.bundleVariants && typeof item.bundleVariants === "object" ? item.bundleVariants : {};
    var byKey = {};
    var out = [];
    ids.forEach((rawId) => {
      var p = catalogEntry(String(rawId));
      if (!p) return;
      var key = null;
      var stock = null;
      if (optionCounted(p)) {
        var opts = p.variants.options;
        var want = stockOptionKey(picked[p.id]);
        var opt =
          (want && opts.find((o) => stockOptionKey(o.label) === want)) ||
          opts.find((o) => !o.soldOut && !o.priceDelta) ||
          opts.find((o) => !o.soldOut) ||
          opts.find((o) => !o.priceDelta) ||
          opts[0];
        key = p.id + "::" + stockOptionKey(opt.label);
        stock = Math.max(0, Math.floor(opt.stock));
      } else if (isNum(p.stock) && isFinite(p.stock)) {
        key = p.id;
        stock = Math.max(0, Math.floor(p.stock));
      }
      if (key === null) return;
      if (byKey[key]) byKey[key].per += 1;
      else out.push((byKey[key] = { key, stock, per: 1 }));
    });
    return out;
  };

  /* Units of shelf `shelf` the lines of `list` hold, leaving out line `skip`. */
  var unitsOnShelf = (list, shelf, skip) => {
    var units = 0;
    for (var line of list) {
      if (!line || lineKey(line) === skip) continue;
      var qty = parseInt(line.qty, 10) || 0;
      var members = compositeMembers(line);
      if (members) {
        for (var m of members) if (m.key === shelf) units += qty * m.per;
      } else if (sharesStockAcrossLines(line) && stockKeyOf(line) === shelf) {
        units += qty;
      }
    }
    return units;
  };

  var roomFor = (list, item, cap) => {
    var key = lineKey(item);
    var members = compositeMembers(item);
    if (members) {
      var room = null;
      for (var m of members) {
        var sets = Math.max(0, Math.floor((m.stock - unitsOnShelf(list, m.key, key)) / m.per));
        room = room === null ? sets : Math.min(room, sets);
      }
      return room;
    }
    if (item?.stockKey && cap === 0) return 0;
    if (!(cap > 0)) return null;
    return sharesStockAcrossLines(item)
      ? Math.max(0, cap - unitsOnShelf(list, stockKeyOf(item), key))
      : cap;
  };

  var findLineIndex = (list, key, skipIdx) =>
    list.findIndex((it, i) => i !== skipIdx && lineKey(it) === key);

  var addToList = (items, item) => {
    var list = items.slice();
    applyOptionStock(item);
    var idx = findLineIndex(list, lineKey(item));
    var found = idx !== -1 ? list[idx] : null;
    var cap = item.maxQty || item.maxQty === 0 ? item.maxQty : found?.maxQty;
    var room = roomFor(list, item, cap);
    if (found) {
      if (room !== 0) found.qty = clampQty(found.qty + item.qty, room);
      if (item.maxQty || item.maxQty === 0) found.maxQty = item.maxQty;
      if (item.stockKey) found.stockKey = item.stockKey;
    } else if (room !== 0) {
      item.qty = clampQty(item.qty, room);
      list.push(item);
    }
    return list;
  };

  var setGiftField = (items, key, prop, val) => {
    var list = (items || []).slice(),
      idx = findLineIndex(list, key),
      orig = list[idx],
      clean = String(val || "").trim();
    if (!orig || orig.id !== GIFT_CARD_ID || (orig[prop] || "") === clean) {
      return { items: list, item: orig || null, changed: false };
    }
    return { items: list, item: (list[idx] = { ...orig, [prop]: clean }), changed: true };
  };

  var setGiftDeliverInList = (items, key, nextDate) =>
    setGiftField(items, key, "giftDeliverOn", nextDate);

  var setGiftRecipientInList = (items, key, nextEmail) =>
    setGiftField(items, key, "giftRecipientEmail", nextEmail);

  var giftRecipientErr = (raw) =>
    utils.isValidGiftEmail(raw)
      ? ""
      : tr("gift.cartBadRecipient", "Please enter a valid recipient email.");

  var invalidGiftRecipient = (items) => {
    for (var it of items || []) {
      var err = it?.id === GIFT_CARD_ID ? giftRecipientErr(it.giftRecipientEmail) : "";
      if (err) return { key: lineKey(it), item: it, error: err };
    }
    return null;
  };

  var invalidGiftDeliver = (items, now) => {
    var min = todayInEasternCart(now);
    for (var it of items || []) {
      var err = it?.id === GIFT_CARD_ID ? dispatch.giftDeliverError(it.giftDeliverOn, min) : "";
      if (err) return { key: lineKey(it), item: it, error: err };
    }
    return null;
  };

  var changeVariantInList = (items, key, nextLabel, product) => {
    var list = (items || []).slice();
    var idx = findLineIndex(list, key);
    var orig = idx !== -1 ? list[idx] : null;
    if (
      !orig ||
      orig.id === GIFT_CARD_ID ||
      orig.id === "custom-box" ||
      normalizeBundleVariants(orig.bundleVariants)
    ) {
      return { items: list, item: orig, key: key, changed: false };
    }
    var p = product || catalogEntry(orig.id);
    var opts = isArr(p?.variants?.options) ? p.variants.options : null;
    var opt = opts && opts.length >= 2 ? opts.find((o) => o && o.label === nextLabel) : null;
    if (!opt || isOptionSoldOut(opt) || orig.variantLabel === opt.label) {
      return { items: list, item: orig, key: key, changed: false };
    }
    var updated = { ...orig, variantLabel: opt.label, variantDelta: Number(opt.priceDelta) || 0 };
    applyOptionStock(updated, p);
    var nextKey = lineKey(updated);
    var existingIdx = findLineIndex(list, nextKey, idx);
    var cap =
      updated.maxQty || updated.maxQty === 0
        ? updated.maxQty
        : existingIdx !== -1
          ? list[existingIdx].maxQty
          : null;
    list[idx] = updated;
    var room = roomFor(list, updated, cap);
    if (existingIdx !== -1) {
      var existing = { ...list[existingIdx] };
      if (room !== 0) existing.qty = clampQty(existing.qty + updated.qty, room);
      if (updated.maxQty || updated.maxQty === 0) existing.maxQty = updated.maxQty;
      if (updated.stockKey) existing.stockKey = updated.stockKey;
      list[existingIdx] = existing;
      list.splice(idx, 1);
      return { items: list, item: existing, key: nextKey, changed: true };
    }
    if (room !== null && room > 0) updated.qty = clampQty(updated.qty, room);
    return { items: list, item: updated, key: nextKey, changed: true };
  };

  // The exact payload shape workers/checkout.js validates. Gift-card lines
  // additionally carry recipient/sender/message so the Worker can attach
  // them to the Stripe session as metadata -- never as anything that
  // affects price (price for gift cards is derived server-side from the
  // The exact payload shape workers/checkout.js validates. Gift-card lines
  // additionally carry recipient/sender/message so the Worker can attach
  // them to the Stripe session as metadata -- never as anything that
  // affects price (price for gift cards is derived server-side from the
  // "Preset $NN" variant label alone, see workers/checkout.js).
  /* The nine codes assets/js/translator.js ships. Kept as a literal list
     rather than read off the translator: cart.js has to work on a page where
     translator.js failed to load, and an unvalidated string here would end up
     in an outbound Stripe parameter. These are SITE codes, not Stripe's own
     spelling of them -- workers/checkout.js maps es to es-419 and pt to
     pt-BR on the way out, because a cached copy of this file can outlive any
     mapping written here. */
  var CHECKOUT_LOCALES = ["en", "es"];

  /* Render a dictionary key through the translator, with the English as the
     fallback when the engine is not on the page (the Node harness, or a page
     where translator.js failed to load). Same shape as the milestone copy
     used already; extracted because the audit found seven more strings that
     were concatenated in English and unreachable by both the matcher and
     t(). A key the engine cannot resolve comes back as the key itself, which
     is refused here -- the English is always better than "tpl.something". */
  var tr = (key, vars, fallbackEn) => {
    if (fallbackEn === undefined) {
      fallbackEn = vars;
      vars = 0;
    }
    var t = root.YL_T;
    if (!isFn(t)) return fallbackEn;
    try {
      var out = t(key, vars || {});
      return isStr(out) && out && out !== key ? out : fallbackEn;
    } catch {
      return fallbackEn;
    }
  };

  var checkoutLocale = () => {
    var raw = null;
    try {
      raw = root.YL_TRANSLATOR?.getCurrentLanguage?.() || null;
    } catch {
      /* ignore */
    }
    if (!raw) {
      try {
        raw = root.localStorage?.getItem("yl-lang") || null;
      } catch {
        /* ignore */
      }
    }
    var code = isStr(raw) ? raw.trim().toLowerCase() : "";
    return CHECKOUT_LOCALES.includes(code) ? code : "en";
  };

  var MAX_GIFT_CARDS = 5;

  var toCheckoutPayload = (
    items,
    pickupMarket,
    giftCardCodes,
    isGiftOrder,
    giftMessage,
    discountCode,
    giftOptions,
    freeGiftPrefs
  ) => {
    var payload = {
      items: (items || []).map((it) => {
        var o = { id: it.id, qty: it.qty };
        if (it.variantLabel) o.variant = it.variantLabel;
        if (it.id === "custom-box" && isArr(it.boxProductIds)) {
          o.boxProductIds = it.boxProductIds.slice();
        }
        var bundleChoices = normalizeBundleVariants(it.bundleVariants);
        if (bundleChoices) o.bundleVariants = bundleChoices;
        if (it.id === GIFT_CARD_ID) {
          if (it.giftRecipientEmail) o.giftRecipientEmail = it.giftRecipientEmail;
          if (it.giftSenderName) o.giftSenderName = it.giftSenderName;
          if (it.giftMessage) o.giftMessage = it.giftMessage;
          if (it.giftDeliverOn) o.giftDeliverOn = it.giftDeliverOn;
        }
        return o;
      }),
      /* Say so when there is less on the shelf than the cart asks for,
         rather than selling a smaller order without a word. */
      exactQuantities: true,
      locale: checkoutLocale()
    };
    var setDual = (camel, snake, val) => {
      payload[camel] = payload[snake] = val;
    };
    if (pickupMarket) setDual("pickupMarket", "pickup_market", pickupMarket);
    var rawCards = isArr(giftCardCodes)
      ? giftCardCodes
      : isStr(giftCardCodes) && giftCardCodes
        ? [giftCardCodes]
        : [];
    var cleanCards = [];
    for (var rawC of rawCards) {
      if (cleanCards.length >= MAX_GIFT_CARDS) break;
      var cleanC = isStr(rawC) ? rawC.trim().toUpperCase() : "";
      if (cleanC && !cleanCards.includes(cleanC)) cleanCards.push(cleanC);
    }
    if (cleanCards.length) {
      setDual("giftCardCodes", "gift_card_codes", cleanCards);
      setDual("giftCardCode", "gift_card_code", cleanCards[0]);
    }
    var cleanPromo = normalizePromoCode(discountCode);
    if (cleanPromo && !payload.items.some((o) => o?.id === GIFT_CARD_ID)) {
      setDual("discountCode", "discount_code", cleanPromo);
    }
    if (isGiftOrder) {
      setDual("isGiftOrder", "is_gift_order", true);
      if (giftMessage) setDual("giftMessage", "gift_message", String(giftMessage).slice(0, 500));
      var gOpts = giftOptions || {};
      setDual("hidePrices", "hide_prices", gOpts.hidePrices !== false);
      if (gOpts.giftWrap) setDual("giftWrap", "gift_wrap", true);
    }
    if (freeGiftPrefs?.optOut) setDual("freeGiftOptOut", "free_gift_opt_out", true);
    else if (freeGiftPrefs?.id) setDual("freeGiftId", "free_gift_id", String(freeGiftPrefs.id));
    return payload;
  };

  /* The Stripe sessions this browser was sent to in the last half hour. A
     gift card's money is held by the session it was applied to until that
     session is paid or expires, so a shopper who presses Back from Stripe
     and checks out again needs the Worker to let the first one go. It only
     does that for a caller who can name the session, which is what this
     list is for: knowing the card's code is not enough. */
  var recentCheckoutSessions = (now) => {
    return utils.readCheckoutSessions(35 * 60 * 1000, now, root.localStorage);
  };
  var recentCheckoutSessionTokens = (now) => {
    return typeof utils.readCheckoutSessionTokens === "function"
      ? utils.readCheckoutSessionTokens(35 * 60 * 1000, now, root.localStorage)
      : null;
  };
  var rememberCheckoutSession = (data) => {
    /* The embedded answer carries the id; the hosted one is { url } and the
       id is in Stripe's URL (.../c/pay/cs_live_...). Express Checkout returns
       { paymentIntentId }. */
    var id = data && (data.sessionId || data.paymentIntentId || data.id);
    if (!isStr(id)) {
      var m = /(cs_(?:test|live)_[A-Za-z0-9]+)/.exec((data && data.url) || "");
      id = m ? m[1] : "";
    }
    utils.rememberCheckoutSession(id, root.localStorage, undefined, data && data.reclaimToken);
  };

  /* assets/js/dispatch.js, shared with the product cards. */
  var dispatch = root.YL_DISPATCH || cjsReq("./dispatch.js") || {};
  var calculateDispatchStatus = dispatch.status;

  /* Gift cards are issued as YALL-XXXX-XXXX-XXXX: twelve characters over an
     A-Z2-9 alphabet with the ambiguous letters removed. Shoppers type them in
     lowercase, paste them with the dashes stripped by their mail client, or
     copy them out of a PDF with a stray space in the middle -- every one of
     those is the same card, and sending them through unnormalised turns a
     valid card into a 404 the shopper cannot explain.

     Fold to one canonical form before the lookup, and display that form so
     the code on screen matches the code on the card. A code of any other
     length keeps its single dash rather than being regrouped into fours: the
     legacy 8-character cards (YALL-XXXXXXXX) are still live and still spend,
     so inventing dash positions for them would break a real code. */
  /* Query live remaining balance of a stored-value gift card.

     POSTed, not GETed: a code in the query string ends up in browser history,
     the Referer header, any CDN/proxy access log and the service worker's
     cache key. The Worker takes {code} as a JSON body and answers
     Cache-Control: no-store; sw.js additionally refuses to touch /api/ at all
     (see its fetch handler). */
  /* Shared fetch-with-timeout + safe JSON helper (assets/js/storefront-utils.js). */
  var fetchJsonHelper = root.YL_FETCH_JSON || utils.YL_FETCH_JSON || null;

  var postJson = (url, body, timeoutMs) => {
    return fetchJsonHelper.fetchWithTimeoutJson(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body)
      },
      timeoutMs
    );
  };

  /* Structured Worker error-code lookup (same fallback rule as promoCopy).
     Maps known errorCode -> cart.err_<code> / tpl.err_<code>; unknown codes
     fall back to the server's English `error` string. */
  var serverErrorCopy = (code, params, fallback) => {
    if (!code || !/^[a-z0-9_]+$/.test(code)) return fallback;
    return tr((params ? "tpl.err_" : "cart.err_") + code, params || null, fallback);
  };

  var checkGiftCardBalance = (code) => {
    var clean = normalizeGiftCardCode(code);
    if (!clean) {
      return Promise.reject(
        new Error(tr("cart.giftCardEnterCode", "Please enter a gift card code."))
      );
    }
    var downErr = () => new Error(tr("cart.giftCardDown", GIFT_CARD_UNAVAILABLE));
    return postJson(GIFT_CARD_BALANCE_URL, { code: clean }).then(
      (result) => {
        var data = result.data;
        if (!result.ok) {
          if (result.status === 429) {
            throw new Error(tr("cart.giftCardThrottled", GIFT_CARD_THROTTLED));
          }
          if (result.status >= 500 || !result.res) throw downErr();
          throw new Error(
            serverErrorCopy(
              data?.errorCode,
              data?.errorParams,
              data?.error ||
                tr("cart.giftCardNotFoundShort", "Gift card code not found or exhausted.")
            )
          );
        }
        if (!result.isJson || !data || typeof data !== "object") throw downErr();
        data.code = normalizeGiftCardCode(data.code) || clean;
        return data;
      },
      () => {
        throw downErr();
      }
    );
  };

  var ORDERS_SESSION_KEY = "yl_orders_session_token";
  var ORDERS_SESSION_CHANNEL = "yl_orders_session";
  var ordersSessionChannel = null;
  var getOrdersSessionToken = () => {
    try {
      return (
        (typeof sessionStorage !== "undefined" && sessionStorage.getItem(ORDERS_SESSION_KEY)) || ""
      );
    } catch {
      return "";
    }
  };
  var setOrdersSessionToken = (tok) => {
    try {
      if (typeof sessionStorage !== "undefined") {
        if (tok) sessionStorage.setItem(ORDERS_SESSION_KEY, tok);
        else sessionStorage.removeItem(ORDERS_SESSION_KEY);
      }
    } catch {
      /* ignore */
    }
  };

  /* Generate a shareable link that encodes the current cart state. */
  var generateShareCartUrl = (items) => {
    if (!items || !items.length) return "";
    var compact = items
      .map((it) => {
        var parts = [it.id, it.qty];
        /* Gift-set choices ride in the third field behind a "~" marker, as
           "~productId=Label|productId=Label". Each half is percent-encoded so
           a label containing a separator (or the marker itself) survives the
           round trip -- parseSharedCartParam decodes and then re-validates
           every pair against the catalog. */
        var bundleChoices = normalizeBundleVariants(it.bundleVariants);
        // A box names everything in it, picked scent or not.
        if (bundleChoices || it.boxProductIds) {
          parts.push(
            "~" +
              (it.boxProductIds || Object.keys(bundleChoices))
                .map((pid) => {
                  var label = (bundleChoices && bundleChoices[pid]) || "";
                  return encodeURIComponent(pid) + "=" + encodeURIComponent(label);
                })
                .join("|")
          );
        } else if (it.variantLabel) {
          parts.push(it.variantLabel);
        }
        return parts.join(":");
      })
      .join(",");
    var origin = root.location?.origin || "";
    return (origin ? origin : "") + "/shop.html?cart=" + encodeURIComponent(compact);
  };

  /* The ?cart= parser is in assets/js/shop-tools.js: a share link always
     opens /shop.html (generateShareCartUrl), the one page that loads it.
     Null on any other page. */
  var parseSharedCartParam = (cartStr, catalog) => {
    var make =
      root.YL_SHARED_CART || cjsReq("./shared-cart.js") || cjsReq("./shop-tools.js")?.sharedCart;
    return isFn(make)
      ? make({
          GIFT_CARD_ID,
          normalizeBundleVariants,
          bundleVariantMembersFor,
          bundleLinePrice,
          clampQty,
          isUnavailableProduct,
          resolveBoxChoices
        })(cartStr, catalog || getCatalog() || {})
      : null;
  };

  var LOYALTY_STORAGE_KEY = "yl_loyalty_points";
  var pointsStorage = () =>
    typeof localStorage !== "undefined" ? localStorage : root?.localStorage || null;
  var cleanPts = (v) => {
    var n = parseInt(v, 10);
    return isNaN(n) || n < 0 ? 0 : n;
  };
  var getWalletPoints = () => {
    try {
      return cleanPts(pointsStorage()?.getItem(LOYALTY_STORAGE_KEY));
    } catch {
      return 0;
    }
  };
  var setWalletPoints = (pts) => {
    var clean = cleanPts(pts);
    try {
      pointsStorage()?.setItem(LOYALTY_STORAGE_KEY, String(clean));
    } catch {
      /* storage unavailable */
    }
    return clean;
  };

  var shopConfig = () => root.YL_PRODUCTS?.shop || window?.YL_PRODUCTS?.shop || {};

  var freeShipThreshold = () => {
    var raw = shopConfig().freeShippingThreshold;
    if (raw == null || raw === "") return DEFAULT_FREE_SHIP;
    var n = Number(raw);
    return isFinite(n) ? (n > 0 ? n : 0) : DEFAULT_FREE_SHIP;
  };

  var getShippingMilestones = () => {
    var raw = shopConfig().shippingMilestones;
    if (isArr(raw) && raw.length) {
      var valid = raw
        .filter(
          (m) =>
            m && typeof m === "object" && isFinite(Number(m.threshold)) && Number(m.threshold) > 0
        )
        .map((m) => ({
          threshold: Number(m.threshold),
          reward: String(m.reward || "Reward").trim(),
          icon: String(m.icon || "truck").trim()
        }))
        .sort((a, b) => a.threshold - b.threshold);
      if (valid.length) return valid;
    }
    return [{ threshold: freeShipThreshold(), reward: "Free Tracked Shipping", icon: "truck" }];
  };

  /* Free gift line item. Reads shop.freeGift (threshold <= 0 disables it).
     Falls back to legacy shippingMilestones scan + $60 default ONLY when
     shop.freeGift is absent from an older products.json. */
  var DEFAULT_FREE_GIFT_THRESHOLD = 60;
  var DEFAULT_FREE_GIFT_NAME = "Free Handcrafted Pocket Salve";
  var normGiftName = (s) => {
    var t = String(s || "").trim();
    return !t ? DEFAULT_FREE_GIFT_NAME : /^free /i.test(t) ? t : "Free " + t;
  };
  var freeGiftFor = (physSub) => {
    var shop = shopConfig();
    var fg = shop.freeGift;
    var threshold = DEFAULT_FREE_GIFT_THRESHOLD;
    var name = DEFAULT_FREE_GIFT_NAME;
    if (fg === false) return null;
    if (fg && typeof fg === "object") {
      if (fg.enabled === false) return null;
      var rawT = fg.threshold;
      var n = rawT == null || rawT === "" ? NaN : Number(rawT);
      threshold = isFinite(n) ? (n > 0 ? n : 0) : DEFAULT_FREE_GIFT_THRESHOLD;
      if (threshold <= 0) return null;
      name = normGiftName(fg.name);
    } else {
      for (var m of isArr(shop.shippingMilestones) ? shop.shippingMilestones : []) {
        if (!m) continue;
        var reward = String(m.reward || "").trim();
        var dollars = Number(m.threshold);
        if ((m.icon === "gift" || /salve|gift/i.test(reward)) && isFinite(dollars) && dollars > 0) {
          threshold = dollars;
          if (reward) name = normGiftName(reward);
          break;
        }
      }
    }
    var subCents = Math.round((Number(physSub) || 0) * 100);
    if (subCents < Math.round(threshold * 100)) return null;
    var byId = getCartProductMap(getCatalog() || {});
    var rawOpts =
      fg && isArr(fg.options)
        ? fg.options.map((id) => (isStr(id) ? id.trim() : "")).filter(Boolean)
        : [];
    var options = rawOpts.reduce((acc, rawId) => {
      var p = byId.get(rawId);
      if (p && !p.comingSoon && p.inStock !== false && p.stock !== 0)
        acc.push({
          id: p.id,
          name: p.name || p.id,
          ingredients: isArr(p.ingredients)
            ? p.ingredients.map((x) => (isStr(x) ? x : x?.name || "")).filter(Boolean)
            : [],
          allergens: isArr(p.allergens) ? p.allergens.slice() : [],
          ingredientsNote: isStr(p.ingredientsNote) ? p.ingredientsNote.trim() : ""
        });
      return acc;
    }, []);
    if (rawOpts.length && !options.length) return null;
    return { name: name, threshold: threshold, options: options };
  };
  var selectedFreeGiftOption = (fg) =>
    fg?.options?.length ? fg.options.find((o) => o.id === state.freeGiftId) || fg.options[0] : null;

  var giftWrapConfig = () =>
    utils.getGiftWrapConfig ? utils.getGiftWrapConfig(shopConfig()) : null;

  var calculateMilestoneStatus = (physSub, milestones, isPickup) => {
    var list = isArr(milestones) && milestones.length > 0 ? milestones : getShippingMilestones();
    var maxThreshold = list.length > 0 ? list[list.length - 1].threshold : 0;
    var mk = (message, progressPercent, nextMilestone, remaining, isAllUnlocked, max) => ({
      message,
      progressPercent,
      nextMilestone,
      remaining,
      isAllUnlocked,
      milestones: list,
      maxThreshold: max === undefined ? maxThreshold : max
    });

    if (isPickup) {
      return mk(
        tr("cart.pickupSelected", "Local Market Pick-up Selected ($0 Shipping)"),
        100,
        null,
        0,
        true
      );
    }
    if (maxThreshold <= 0) return mk("", 0, null, 0, false, 0);

    var currentSub = Math.max(0, Number(physSub) || 0);
    var nextIndex = list.findIndex((m) => currentSub < m.threshold);
    var nextMilestone = nextIndex !== -1 ? list[nextIndex] : null;
    var pct = Math.min(100, Math.round((currentSub / maxThreshold) * 100));

    if (!nextMilestone) {
      var extras = list
        .slice(1)
        .map((m) => {
          var label = String(m.reward || "").trim();
          return !label ? "" : /^free /i.test(label) ? label : "Free " + label;
        })
        .filter(Boolean)
        .join(" + ");
      var r0 = list[0].reward;
      var singleReward = /^free/i.test(r0) ? r0.toLowerCase() : r0;
      var allMsg =
        list.length > 1 && extras
          ? tr(
              "tpl.milestoneAllUnlocked",
              { rewards: extras },
              "🎉 All perks unlocked! Free Shipping + " + extras + "!"
            )
          : list.length > 1
            ? tr("cart.milestoneAllUnlockedShipping", "🎉 All perks unlocked! Free Shipping!")
            : tr(
                "tpl.milestoneSingleUnlocked",
                { reward: singleReward },
                "🎉 You've unlocked " + singleReward + "!"
              );
      return mk(allMsg, 100, null, 0, true);
    }

    var remaining = Math.round((nextMilestone.threshold - currentSub) * 100) / 100;
    var rewardLabel = nextMilestone.reward;
    if (nextIndex !== 0 && !/^free /i.test(rewardLabel)) rewardLabel = "Free " + rewardLabel;
    var msg =
      nextIndex === 0
        ? tr(
            "tpl.milestoneFirst",
            { amount: money(remaining), reward: rewardLabel },
            "Add " + money(remaining) + " for " + rewardLabel + "!"
          )
        : tr(
            "tpl.milestoneNext",
            { amount: money(remaining), reward: rewardLabel },
            "Add " + money(remaining) + " more to unlock a " + rewardLabel + "!"
          );

    return mk(msg, pct, nextMilestone, remaining, false);
  };

  /* ---------------- Promo codes (pure, unit-testable in Node) ---------------- */

  /* Upper-case a typed code and drop the spacing a paste can carry. "" for
     anything that could not be a code -- the Worker applies the same rule
     (normalizePromoCode in workers/routes/promo-preview.js), so nothing that
     fails here is worth a request. */
  var normalizePromoCode = (raw) => {
    if (!isStr(raw)) return "";
    var code = raw.replace(/\s+/g, "").toUpperCase();
    return PROMO_CODE_RE.test(code) ? code : "";
  };

  /* The stored shape of an applied code: the Worker's verdict, kept so the
     discount can be re-estimated locally as the cart changes without a
     request per keystroke. Anything malformed (an older build, a hand edit
     of localStorage) is dropped rather than rendered. */
  var normalizeAppliedPromo = (raw) => {
    if (!raw || typeof raw !== "object" || raw.valid === false) return null;
    var code = normalizePromoCode(raw.code);
    if (!code) return null;
    var kind = raw.kind === "percent" || raw.kind === "amount" ? raw.kind : null;
    var percentOff = Number(raw.percentOff);
    var amountOffCents = Number(raw.amountOffCents);
    if (kind === "percent" && !(percentOff > 0)) return null;
    if (kind === "amount" && !(amountOffCents > 0)) return null;
    if (!kind) return null;
    var minimum = Number(raw.minimumAmountCents);
    var estimated = Number(raw.estimatedDiscountCents);
    var checkedAt = Number(raw.checkedAt);
    return {
      /* When the Worker last confirmed this code, so a page load does not
         re-ask Stripe for a code confirmed a minute ago. */
      checkedAt: checkedAt > 0 ? checkedAt : Date.now(),
      code,
      kind,
      percentOff: kind === "percent" ? Math.min(percentOff, 100) : null,
      amountOffCents: kind === "amount" ? Math.round(amountOffCents) : null,
      minimumAmountCents: minimum > 0 ? Math.round(minimum) : 0,
      firstTimeOnly: Boolean(
        raw.firstTimeOnly || (raw.restrictions && raw.restrictions.firstTimeOnly)
      ),
      estimatedDiscountCents: estimated > 0 ? Math.round(estimated) : 0
    };
  };

  /* What a stored code takes off a goods subtotal (dollars), by the same
     arithmetic the Worker's estimate uses: a percentage of the goods, or a
     fixed amount capped at the goods, and nothing at all under the code's
     minimum. Shipping is never discounted -- Stripe applies a promotion
     code to line items only. */
  var promoDiscountFor = (promo, subtotalDollars) => {
    var p = normalizeAppliedPromo(promo);
    var subCents = Math.round((Number(subtotalDollars) || 0) * 100);
    if (!p || subCents <= 0) return 0;
    if (p.minimumAmountCents > 0 && subCents < p.minimumAmountCents) return 0;
    var cents =
      p.kind === "percent"
        ? Math.round((subCents * p.percentOff) / 100)
        : Math.min(subCents, p.amountOffCents);
    return Math.max(0, Math.min(subCents, cents)) / 100;
  };

  /* The Worker's reasons are a closed set; anything else (a newer Worker, a
     mangled body) is reported as "other". This is what reaches analytics --
     never the code, never the server's sentence. */
  var PROMO_FATAL_REASONS =
    "unknown expired minimum_not_met not_applicable malformed gift_card gift_card_purchase disabled rejected".split(
      " "
    );
  var PROMO_REASONS = PROMO_FATAL_REASONS.concat([
    "rate_limited",
    "unavailable",
    "cart_invalid",
    "network"
  ]);
  var promoReasonClass = (r) => (PROMO_REASONS.includes(r) ? r : "other");
  var isFatalPromoReason = (r) => PROMO_FATAL_REASONS.includes(r);

  var PROMO_CHECK_TIMEOUT_MS = 15000;
  var checkPromoCode = (code, items, giftOpts) => {
    var clean = normalizePromoCode(code);
    if (!clean) return Promise.resolve({ valid: false, reason: "malformed" });
    var err = (msg, reason) => Object.assign(new Error(msg), { reason });
    var payload = { code: clean, items: toCheckoutPayload(items).items };
    if (giftOpts && giftOpts.isGiftOrder && giftOpts.giftWrap) {
      payload.isGiftOrder = true;
      payload.giftWrap = true;
    }
    return postJson(PROMO_PREVIEW_URL, payload, PROMO_CHECK_TIMEOUT_MS).then(
      (r) => {
        if (r.status === 429) throw err(GIFT_CARD_THROTTLED, "rate_limited");
        if (!r.ok || !r.data || typeof r.data !== "object") {
          throw err("Codes can't be checked right now.", "unavailable");
        }
        return r.data;
      },
      (e) => {
        throw err(
          "Codes can't be checked right now.",
          e?.name === "AbortError" ? "unavailable" : "network"
        );
      }
    );
  };

  var getStripePublishableKey = () => {
    var content = root.YL_CONTENT || globalThis.YL_CONTENT || globalThis.window?.YL_CONTENT;
    var key = isStr(content?.site?.stripePublishableKey)
      ? content.site.stripePublishableKey.trim()
      : "";
    return key.startsWith("pk_") && key.length >= 10 ? key : "";
  };

  /**
   * Builds a single-item Buy Now /api/checkout payload without mutating cart state.
   * @param {!Object} item Single product line { id, name?, variant?|variantLabel?, qty? }.
   * @param {Object=} opts Optional { uiMode, pickupMarket, giftCardCodes, isGiftOrder, giftMessage, discountCode, priorSessions }.
   * @return {?Object}
   */
  var buildBuyNowPayload = (item, opts) => {
    if (!item?.id) return null;
    var o = opts || {};
    var normalized = {
      ...item,
      id: String(item.id),
      qty: clampQty(item.qty || 1, item.maxQty),
      variantLabel: item.variantLabel || item.variant || ""
    };
    var ships = !shipsNothing(normalized);
    var payload = toCheckoutPayload(
      [normalized],
      ships ? o.pickupMarket || null : null,
      normalized.id === GIFT_CARD_ID ? null : o.giftCardCodes || null,
      Boolean(ships && o.isGiftOrder),
      o.giftMessage,
      normalized.id === GIFT_CARD_ID ? null : o.discountCode,
      ships && o.isGiftOrder
        ? { giftWrap: Boolean(o.giftWrap), hidePrices: o.hidePrices !== false }
        : null
    );
    if (normalized.id !== GIFT_CARD_ID && isArr(o.priorSessions) && o.priorSessions.length) {
      payload.priorSessions = o.priorSessions.slice();
      if (o.priorSessionTokens && typeof o.priorSessionTokens === "object") {
        payload.priorSessionTokens = o.priorSessionTokens;
      }
    }
    var uiMode = isStr(o.uiMode) ? o.uiMode : getStripePublishableKey() ? "embedded" : "";
    if (uiMode === "embedded") payload.uiMode = "embedded";
    payload.checkoutSource = "buy_now";
    return payload;
  };

  var makeCartLine = (item) => {
    var line = {
      id: item.id,
      name: item.name || item.id,
      price: Number(item.price) || 0,
      image: item.image || "",
      category: item.category || "",
      variantName: item.variantName || "",
      variantLabel: item.variantLabel || item.variant || "",
      variantDelta: Number(item.variantDelta) || 0,
      maxQty: item.maxQty || null,
      qty: Number(item.qty) > 0 ? Number(item.qty) : 1
    };
    var addBundleChoices = normalizeBundleVariants(item.bundleVariants);
    if (addBundleChoices) line.bundleVariants = addBundleChoices;
    if (isArr(item.boxProductIds) && item.boxProductIds.length) {
      var boxIds = item.boxProductIds.map((pid) => (isStr(pid) ? pid.trim() : "")).filter(Boolean);
      if (boxIds.length) line.boxProductIds = boxIds;
    }
    return line;
  };

  // Expose the pure helpers to Node for testing without touching the DOM layer.
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      makeCartLine,
      sanitizeStoredItems,
      lineKey,
      bundleVariantKey,
      normalizeBundleVariants,
      bundleVariantMembersFor,
      boxChoiceMembers,
      resolveBoxChoices,
      bundleLinePrice,
      deltaForLabel,
      clampQty,
      startQtyFromAttr,
      isQualifying2ozSalve,
      qualifying2ozSalveCount,
      unitPrice,
      effectiveUnitPrice: unitPrice,
      subtotal,
      physicalSubtotal,
      totalCount,
      addToList,
      changeVariantInList,
      setGiftDeliverInList,
      setGiftRecipientInList,
      invalidGiftDeliver,
      invalidGiftRecipient,
      optionCounted,
      stockOptionKey,
      applyOptionStock,
      toCheckoutPayload,
      getStripePublishableKey,
      buildBuyNowPayload,
      checkoutLocale,
      CHECKOUT_LOCALES,
      checkGiftCardBalance,
      normalizeGiftCardCode,
      normalizePromoCode,
      normalizeAppliedPromo,
      promoDiscountFor,
      promoReasonClass,
      isFatalPromoReason,
      checkPromoCode,
      generateShareCartUrl,
      parseSharedCartParam,
      getWalletPoints,
      setWalletPoints,
      redeemLoyaltyPoints,
      freeShipThreshold,
      getShippingMilestones,
      calculateMilestoneStatus,
      freeGiftFor,
      giftWrapConfig,
      pickupLabelFor,
      pickupOptionText,
      pickupDetailFor,
      money,
      getVolumePricingRules,
      itemMatchesRule,
      ruleQualifyingCount,
      getActiveRuleForItem,
      DEFAULT_VOLUME_PRICING,
      calculateDispatchStatus,
      getPostalHolidays: dispatch.getPostalHolidays,
      isDispatchBusinessDay: dispatch.isBusinessDay
    };
  }

  // Everything below needs a browser; bail cleanly under Node (tests).
  /* Defined above the no-DOM return so sanitizeStoredItems() (exported for
     its test) can run without a page. Ids the catalog will never list: a build-your-own box is priced by the
     Worker from its contents, and the gift card is a fixed SKU. */
  var PSEUDO_ITEM_IDS = ["custom-box", GIFT_CARD_ID];
  var calendarUpcoming = () => (isArr(root.YL_EVENTS?.upcoming) ? root.YL_EVENTS.upcoming : null);
  var isUnavailableProduct = (p) =>
    !!p && (p.comingSoon === true || p.stock === 0 || p.inStock === false);

  if (typeof document === "undefined") return;

  /* ---------------- State + persistence ---------------- */

  var defaultState = () => {
    return {
      items: [],
      appliedGiftCards: [],
      giftCardOpen: false,
      giftCardError: "",
      giftCardLoading: false,
      appliedPromo: null,
      promoOpen: false,
      promoError: "",
      promoLoading: false,
      promoDraft: "",
      giftCardDraft: "",
      upsellSlots: [],
      upsellHold: null,
      isGiftOrder: false,
      giftMessage: "",
      giftWrap: false,
      hidePrices: true,
      isPickup: false,
      pickupMarket: "",
      freeGiftId: "",
      declineFreeGift: false,
      loyaltySignInOpen: false,
      optionsOpen: null,
      storageNotice: "",
      recoveryNotice: null,
      shareCartNotice: ""
    };
  };
  var state = defaultState();

  /* The gift card box's own controls (see the note where they are bound). */
  var GC_WRAP = ".yl-cart-giftcard-wrap:not(.yl-cart-promo-wrap)";
  var GC_TOGGLE = ".yl-cart-giftcard-toggle:not(.yl-cart-promo-toggle)";
  var GC_INPUT = "#yl-cart-giftcard-input";
  var GC_APPLY = ".yl-cart-giftcard-btn:not(.yl-cart-promo-btn)";
  var GC_REMOVE = ".yl-cart-giftcard-remove:not(.yl-cart-promo-remove)";

  var GC_STORAGE_KEY = "yl_applied_gift_card";
  var PROMO_STORAGE_KEY = "yl_applied_promo";
  var PENDING_PROMO_KEY = "yl_pending_welcome_promo";
  var pendingPromoMem = "";
  /* A stored code confirmed within this long is trusted on page load. */
  var PROMO_RECHECK_MS = 15 * 60 * 1000;
  var GIFT_ORDER_KEY = "yl_is_gift_order";
  var GIFT_MESSAGE_KEY = "yl_gift_message";
  var GIFT_WRAP_KEY = "yl_gift_wrap";
  var HIDE_PRICES_KEY = "yl_hide_prices";
  var PICKUP_KEY = "yl_cart_is_pickup";
  var PICKUP_MARKET_KEY = "yl_cart_pickup_market";
  var FREE_GIFT_ID_KEY = "yl_free_gift_id";
  var DECLINE_FREE_GIFT_KEY = "yl_decline_free_gift";

  /* Every key load() reads. A `storage` event on any of them means another
     tab changed something this drawer renders. */
  var SYNCED_KEYS = [
    STORAGE_KEY,
    GC_STORAGE_KEY,
    PROMO_STORAGE_KEY,
    GIFT_ORDER_KEY,
    GIFT_MESSAGE_KEY,
    GIFT_WRAP_KEY,
    HIDE_PRICES_KEY,
    PICKUP_KEY,
    PICKUP_MARKET_KEY,
    FREE_GIFT_ID_KEY,
    DECLINE_FREE_GIFT_KEY
  ];

  /* Shown when there are no upcoming markets to choose from (see render()). */
  var FALLBACK_PICKUP_LABEL = "Landrum SC Farmers Market (Saturdays 9am-12pm)";

  /* What the pick-up <select> SHOWS for a market. The option's value stays
     the canonical label above -- it is what state, the deep link in main.js
     and the Worker's findPickupEvent all match on -- but as the option's
     text that label was cut off at "Merry Little Market — December 13, 2026
     · S" on a phone, hiding the day, the hours and the town (2026-12
     rendered audit). The option names the market and its date; the rest is
     spelled out under the select by pickupDetailFor(). */
  function pickupOptionText(evt) {
    if (!evt) return "";
    var name = evt.name || "Pop-up Market";
    var day = "";
    var iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(evt.date || ""));
    if (iso) {
      try {
        day = new Intl.DateTimeFormat(checkoutLocale(), {
          month: "short",
          day: "numeric",
          timeZone: "UTC"
        }).format(new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))));
      } catch {
        day = "";
      }
    }
    return day ? name + ", " + day : name;
  }

  /* The two facts the short option leaves out: when (the CMS's own date
     line, which carries the weekday and the hours) and where. */
  function pickupDetailFor(evt) {
    if (!evt) return { when: "", where: "" };
    var place = [];
    if (evt.venue) place.push(String(evt.venue));
    place.push(String(evt.location || "Landrum, SC"));
    var where = place.join(", ");
    /* A workshop stays on the list for the people going to it; anyone else
       would be turned away at the door. */
    if (evt.ticketUrl || isNum(evt.price)) {
      where = tr("tpl.ticketHolders", { place: where }, where + ". Ticket holders only.");
    }
    return { when: String(evt.dateLabel || ""), where: where };
  }

  var upcomingPickupEvents = () => {
    var list = isArr(root.YL_EVENTS?.upcoming) ? root.YL_EVENTS.upcoming : [];
    if (!list.length) return [];
    var today = todayInEasternCart();
    return list.filter((evt) => {
      if (!evt) return false;
      // Over once its own hours say so, not at midnight (main.js reads them).
      if (isFn(root.YL_EVENT_OVER) && root.YL_EVENT_OVER(evt)) return false;
      var lastDay = String(evt.endDate || evt.date || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(lastDay)) return true;
      return lastDay >= today;
    });
  };

  /* Map a deep-link value (event id, event name, or the full label) to the
     canonical pickup label of an UPCOMING market, or null. */
  var resolvePickupMarket = (value) => {
    var wanted = String(value || "")
      .trim()
      .toLowerCase();
    if (!wanted) return null;
    try {
      wanted = decodeURIComponent(wanted);
    } catch {
      /* keep raw */
    }
    var hit = upcomingPickupEvents().find((evt) => {
      var label = pickupLabelFor(evt);
      return (
        (evt.id && String(evt.id).toLowerCase() === wanted) ||
        (evt.name && String(evt.name).toLowerCase() === wanted) ||
        label.toLowerCase() === wanted
      );
    });
    return hit ? pickupLabelFor(hit) : null;
  };

  /* Cart storage was a bare JSON array, which left no room to say anything
     about the payload -- including which version wrote it. It is now
     {version, items}; a bare array is still read (and rewritten on the next
     save) so a returning shopper never loses the cart they left. */

  /* localStorage is shopper-writable and outlives the catalog: a discontinued
     product, a hand-edited entry, or a line written by a much older build can
     all still be sitting there. Anything that isn't a real, priceable line
     the Worker would accept is dropped here rather than rendered as NaN,
     crashed on, or POSTed to checkout only to be rejected. */
  function knownItemIds() {
    var catalog = getCatalog();
    var products = isArr(catalog?.products) ? catalog.products : null;
    /* No catalog on this page (or not loaded yet) is not evidence that an
       item is gone -- validate ids only when there is something to validate
       against. */
    if (!products || !products.length) return null;
    var bundles = isArr(catalog?.bundles) ? catalog.bundles : [];
    var ids = Object.create(null);
    for (var prod of products) if (prod?.id) ids[prod.id] = true;
    for (var b of bundles) if (b?.id) ids[b.id] = ids["bundle-" + b.id] = true;
    for (var pid of PSEUDO_ITEM_IDS) ids[pid] = true;
    var upcoming = calendarUpcoming();
    if (upcoming) {
      for (var ev of upcoming) if (isStr(ev?.ticketId) && ev.ticketId) ids[ev.ticketId] = true;
    } else {
      ids[ANY_TICKET] = true;
    }
    return ids;
  }

  function sanitizeStoredItems(rawItems) {
    var known = knownItemIds();
    var kept = [];
    var dropped = 0;
    (isArr(rawItems) ? rawItems : []).forEach((it) => {
      if (!it || typeof it !== "object" || isArr(it) || !isStr(it.id) || !it.id.trim()) {
        return dropped++;
      }
      var price = Number(it.price);
      if (
        !isFinite(price) ||
        price < 0 ||
        (known &&
          !known[it.id] &&
          !(known[ANY_TICKET] && String(it.id).startsWith(TICKET_ID_PREFIX)))
      )
        return dropped++;
      var live = catalogEntry(it.id);
      if (isUnavailableProduct(live)) return dropped++;
      if (it.id === GIFT_CARD_ID) {
        var gcMatch = it.variantLabel
          ? /^Preset \$(\d+(?:\.\d{1,2})?)$/.exec(String(it.variantLabel).trim())
          : null;
        if (it.variantLabel && !gcMatch) return dropped++;
        if (gcMatch) {
          var gcAmount = parseFloat(gcMatch[1]);
          if (
            !isFinite(gcAmount) ||
            gcAmount < GIFT_CARD_MIN_DOLLARS ||
            gcAmount > GIFT_CARD_MAX_DOLLARS
          ) {
            return dropped++;
          }
          price = gcAmount;
          it.variantDelta = 0;
          it.maxQty = 1;
        }
      } else if (isArr(live?.variants?.options)) {
        var opt = it.variantLabel
          ? live.variants.options.find((o) => o && o.label === it.variantLabel)
          : null;
        if (!opt || isOptionSoldOut(opt)) return dropped++;
      }
      if (it.id === "custom-box" && isArr(it.boxProductIds) && it.boxProductIds.length) {
        var boxChoices = resolveBoxChoices(it.boxProductIds, it.bundleVariants);
        if (boxChoices.missing.length) return dropped++;
        var boxSum = 0;
        var pickedChoices = boxChoices.choices || {};
        var boxOk = it.boxProductIds.every((bid) => {
          var bp = catalogEntry(bid);
          if (!bp || isUnavailableProduct(bp)) return false;
          var opt =
            pickedChoices[String(bid)] &&
            bp.variants?.options?.find((o) => o?.label === pickedChoices[String(bid)]);
          boxSum += Math.max(
            0,
            (Number(bp.price) || 0) + (isNum(opt?.priceDelta) ? opt.priceDelta : 0)
          );
          return true;
        });
        if (!boxOk) return dropped++;
        if (boxChoices.choices) it.bundleVariants = boxChoices.choices;
        else delete it.bundleVariants;
        var boxFirst = catalogEntry(it.boxProductIds[0]);
        if (boxFirst?.image) it.image = boxFirst.image;
        var boxPct = Number(root.YL_PRODUCTS?.shop?.customBox?.discountPercent) || 0;
        if (boxSum > 0) price = Math.round(boxSum * (1 - boxPct / 100) * 100) / 100;
      }
      var liveBundle = catalogBundle(it.id);
      if (liveBundle) {
        var checkedBundle = checkBundleChoices(liveBundle, it.bundleVariants, true);
        if (!checkedBundle) return dropped++;
        if (checkedBundle.hasMembers) it.bundleVariants = checkedBundle.picked;
        else delete it.bundleVariants;
      }
      var liveTicket = String(it.id).startsWith(TICKET_ID_PREFIX)
        ? (calendarUpcoming() || []).find((ev) => ev?.ticketId === it.id && Number(ev.price) > 0) ||
          null
        : null;
      if (liveBundle) {
        price = bundleLinePrice(liveBundle, it.bundleVariants, null) || price;
        if (isStr(liveBundle.name) && liveBundle.name) it.name = liveBundle.name;
        var setFirst = isArr(liveBundle.productIds) ? catalogEntry(liveBundle.productIds[0]) : null;
        if (setFirst?.image) it.image = setFirst.image;
      } else if (liveTicket) {
        price = Number(liveTicket.price);
      } else if (live && it.id !== GIFT_CARD_ID && isNum(live.price)) {
        price = live.price;
        if (isStr(live.name) && live.name) it.name = live.name;
        if (isStr(live.image) && live.image) it.image = live.image;
        if (isArr(live.variants?.options) && it.variantLabel) {
          var liveOpt = live.variants.options.find((o) => o && o.label === it.variantLabel);
          it.variantDelta = isNum(liveOpt?.priceDelta) ? liveOpt.priceDelta : 0;
        }
        it.maxQty = isNum(live.stock) && live.stock > 0 ? live.stock : null;
        applyOptionStock(it, live);
      }
      it.price = price;
      it.qty = clampQty(it.qty, it.maxQty);
      var room = roomFor(kept, it, it.maxQty);
      if (room === 0) return dropped++;
      if (room !== null && it.qty > room) it.qty = room;
      kept.push(it);
    });
    return { items: kept, dropped: dropped };
  }

  /* Re-checks lines against today's catalog and says, by name, what that took
     out or lowered. A shopper used to find a line gone, or 20 turned into 8,
     with nothing on screen saying so (live audit 2026-12-11). */
  var recheckLines = (raw) => {
    var list = isArr(raw) ? raw : [];
    var asked = list.map((it) => (it ? Number(it.qty) : 0));
    var out = sanitizeStoredItems(list);
    var gone = [];
    var fewer = [];
    list.forEach((it, i) => {
      if (!it || !it.name) return;
      var what = it.name + (it.variantLabel ? " (" + it.variantLabel + ")" : "");
      if (!out.items.includes(it)) gone.push(what);
      else if (it.qty < asked[i]) fewer.push(it.qty + " × " + what);
    });
    out.notice = [
      gone.length &&
        tr(
          "tpl.cartGone",
          { items: gone.join(", ") },
          "No longer available, so it left your cart: " + gone.join(", ") + "."
        ),
      fewer.length &&
        tr(
          "tpl.cartFewer",
          { items: fewer.join(", ") },
          "That's all there is, so your cart now has: " + fewer.join(", ") + "."
        )
    ]
      .filter(Boolean)
      .join(" ");
    return out;
  };

  /* main.js calls this when a live count moved. */
  var refreshStock = () => {
    if (checkoutInFlight) return;
    var out = recheckLines(state.items);
    state.items = out.items;
    if (out.notice) {
      save();
      state.storageNotice = out.notice;
      announce(out.notice);
    }
    if (drawerIsOpen) render();
  };

  var lsGet = (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  };

  var lsPut = (k, v) => {
    try {
      if (v) localStorage.setItem(k, v);
      else localStorage.removeItem(k);
    } catch {
      /* storage full / blocked */
    }
  };

  var load = () => {
    var dropped = 0;
    state.loadNotice = "";
    var readJsonKey = (k, norm, fb) => {
      try {
        var raw = lsGet(k);
        return norm(raw ? JSON.parse(raw) : null);
      } catch {
        return fb;
      }
    };
    try {
      var cleaned = recheckLines(
        ((p) => (isArr(p) ? p : isArr(p?.items) ? p.items : []))(
          JSON.parse(lsGet(STORAGE_KEY) || "[]")
        )
      );
      state.items = cleaned.items;
      dropped = cleaned.dropped;
      state.loadNotice = cleaned.notice;
    } catch {
      state.items = [];
    }
    state.appliedGiftCards = readJsonKey(GC_STORAGE_KEY, normalizeGiftCards, []);
    state.appliedPromo = readJsonKey(PROMO_STORAGE_KEY, normalizeAppliedPromo, null);
    state.isGiftOrder = lsGet(GIFT_ORDER_KEY) === "true";
    state.giftMessage = lsGet(GIFT_MESSAGE_KEY) || "";
    state.giftWrap = lsGet(GIFT_WRAP_KEY) === "true";
    state.hidePrices = lsGet(HIDE_PRICES_KEY) !== "false";
    state.isPickup = lsGet(PICKUP_KEY) === "true";
    state.pickupMarket = lsGet(PICKUP_MARKET_KEY) || "";
    state.freeGiftId = lsGet(FREE_GIFT_ID_KEY) || "";
    state.declineFreeGift = lsGet(DECLINE_FREE_GIFT_KEY) === "true";
    var upcoming = upcomingPickupEvents();
    if (isArr(root.YL_EVENTS?.upcoming) && !upcoming.length) {
      state.isPickup = false;
      state.pickupMarket = "";
    } else if (
      state.pickupMarket &&
      upcoming.length &&
      !upcoming.map(pickupLabelFor).includes(state.pickupMarket)
    ) {
      state.pickupMarket = "";
    }
    if (dropped > 0 || state.loadNotice) save();
  };

  var isQuotaError = (err) =>
    !!err &&
    (err.name === "QuotaExceededError" ||
      err.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      err.code === 22 ||
      err.code === 1014);

  var save = () => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ version: STORAGE_VERSION, items: state.items })
      );
      state.storageNotice = "";
      state.recoveryNotice = null;
    } catch (err) {
      if (isQuotaError(err)) {
        state.storageNotice = "Cart saved for this visit only — this device's storage is full.";
      }
    }
    lsPut(
      GC_STORAGE_KEY,
      state.appliedGiftCards.length ? JSON.stringify(state.appliedGiftCards) : ""
    );
    lsPut(PROMO_STORAGE_KEY, state.appliedPromo ? JSON.stringify(state.appliedPromo) : "");
    lsPut(GIFT_ORDER_KEY, state.isGiftOrder ? "true" : "");
    lsPut(GIFT_MESSAGE_KEY, state.giftMessage);
    lsPut(GIFT_WRAP_KEY, state.giftWrap ? "true" : "");
    lsPut(HIDE_PRICES_KEY, state.hidePrices ? "" : "false");
    lsPut(PICKUP_KEY, state.isPickup ? "true" : "");
    lsPut(PICKUP_MARKET_KEY, state.isPickup && state.pickupMarket ? state.pickupMarket : "");
    lsPut(FREE_GIFT_ID_KEY, state.freeGiftId || "");
    lsPut(DECLINE_FREE_GIFT_KEY, state.declineFreeGift ? "true" : "");
  };

  var normalizeGiftCard = (gc) => {
    if (!gc || typeof gc !== "object" || gc.valid === false) return null;
    var code = isStr(gc.code) ? normalizeGiftCardCode(gc.code) : "";
    var balance = Number(gc.balance);
    return code && isFinite(balance) && balance > 0
      ? { code, balance: Math.round(balance * 100) / 100, valid: true }
      : null;
  };

  var normalizeGiftCards = (raw) => {
    var out = [];
    (isArr(raw) ? raw : raw ? [raw] : []).forEach((x) => {
      if (out.length >= MAX_GIFT_CARDS) return;
      var card = normalizeGiftCard(x);
      if (card && !out.some((c) => c.code === card.code)) out.push(card);
    });
    return out;
  };

  // Unique-enough id for a single gift-card line (see lineKey() above) --
  // must be cryptographically secure to prevent ID guessing or collisions.
  var newLineId = () => {
    var c = root.crypto;
    try {
      if (isFn(c?.randomUUID)) return c.randomUUID();
      if (isFn(c?.getRandomValues)) {
        return Array.from(c.getRandomValues(new Uint32Array(4)), (n) =>
          n.toString(16).padStart(8, "0")
        ).join("");
      }
    } catch {
      /* fall through */
    }
    throw new Error("Secure random number generation is not supported by this browser.");
  };

  /* ---------------- Drawer UI ---------------- */

  var drawer, itemsEl, footEl, liveEl, dispatchEl, dispatchLiveEl, seasonalNoticeEl, milestonesEl;
  var lastDispatchMessage = null;
  /* Whatever had focus when the drawer opened -- the cart button, an Add to
     Cart button -- so close can hand it back instead of dumping the shopper
     at the top of the document. */
  var drawerOpener = null;
  /* Mirrors the panel's open state for THIS module. `popover="auto"` closes
     on a backdrop click and on the browser's own Escape without ever calling
     closeDrawer(), so the open/close side effects (inert, focus) hang off the
     popover `toggle` event as well as off these two functions, and both
     entry points are idempotent. Without that, one light-dismiss left the
     whole page inert and the site unusable. */
  var drawerIsOpen = false;

  var ensureDrawer = () => {
    if (drawer) return;
    drawer = document.createElement("div");
    drawer.id = "yl-cart-drawer";
    drawer.className = "yl-cart-drawer";
    drawer.setAttribute("popover", "auto");
    drawer.setAttribute("role", "dialog");
    /* popover="auto" is modal to pointer/Escape but doesn't set modal
       semantics for assistive tech the way <dialog>.showModal() does, so state
       it explicitly -- otherwise a screen reader keeps offering the page
       behind the drawer as if it were still available. */
    drawer.setAttribute("aria-modal", "true");
    drawer.setAttribute("aria-label", "Your cart");
    drawer.innerHTML =
      '<div class="yl-cart-head">' +
      "<h2>Your Cart</h2>" +
      '<button type="button" class="yl-cart-close" aria-label="Close cart">&times;</button>' +
      "</div>" +
      '<div class="yl-cart-seasonal-notice" id="yl-cart-seasonal-notice" role="region" aria-label="Seasonal announcement" style="display:none;"></div>' +
      '<div class="yl-cart-dispatch-banner" id="yl-cart-dispatch-banner"></div>' +
      '<div class="yl-cart-milestones-slot" id="yl-cart-milestones-slot" style="display:none;"></div>' +
      '<div class="yl-cart-items" id="yl-cart-items"></div>' +
      '<div class="yl-cart-foot" id="yl-cart-foot"></div>';
    document.body.appendChild(drawer);
    seasonalNoticeEl = drawer.querySelector("#yl-cart-seasonal-notice");
    dispatchEl = drawer.querySelector("#yl-cart-dispatch-banner");
    milestonesEl = drawer.querySelector("#yl-cart-milestones-slot");
    itemsEl = drawer.querySelector("#yl-cart-items");
    footEl = drawer.querySelector("#yl-cart-foot");

    drawer.querySelector(".yl-cart-close").addEventListener("click", closeDrawer);

    /* The source of truth for "the drawer just opened / just closed". These
       fire for every path the browser owns as well as for showPopover() and
       hidePopover(), which is what makes the inert bookkeeping safe.

       Closing is handled on `beforetoggle`, which the browser fires
       SYNCHRONOUSLY as the panel starts to hide; `toggle` is only queued for
       later. Something can need the page back in between: showModal() on a
       <dialog> -- the Cmd+K / "/" search -- first closes every open auto
       popover and then, in the same call, focuses inside the dialog. That
       dialog is a <body> child this module made inert, so while the release
       waited for `toggle` the focus silently failed and the shopper's first
       keystrokes went nowhere until the search modal's 50ms focus fallback
       in main.js caught up. `toggle` stays wired as the fallback
       (handleDrawerClosed() is idempotent), and it is still how an open is
       noticed. */
    a11y?.bindPopoverDrawer?.(drawer, handleDrawerOpened, handleDrawerClosed);

    /* Delegated from the DRAWER, not from .yl-cart-items. The undo button
       lives in the footer (`.yl-cart-foot`), so an items-only listener never
       saw it: removing a line and clicking Undo did nothing, the notice
       stayed on screen, and the shopper had no signal it had failed (live
       audit H1). The drawer root contains both regions. */
    var updateFreeGift = (nextAct) => {
      save();
      render();
      drawer.querySelector('[data-cart-action="' + nextAct + '"]')?.focus?.();
    };
    drawer.addEventListener("click", (e) => {
      /* Upsell cards are handled here rather than by a listener on the row,
         because the row is replaced on its own when an "Added" card gives
         way to the next suggestion (see releaseUpsellHold). */
      var upsellBtn = e.target.closest("[data-upsell-add]");
      if (upsellBtn) {
        addUpsell(
          upsellBtn.getAttribute("data-upsell-add"),
          upsellBtn.getAttribute("data-upsell-variant") || ""
        );
        return;
      }
      var btn = e.target.closest("[data-cart-action]");
      if (!btn) return;
      var key = btn.getAttribute("data-key");
      var action = btn.getAttribute("data-cart-action");
      if (action === "inc") {
        if (btn.getAttribute("aria-disabled") === "true") {
          announce(tr("cart.maxReached", "That's all we have of this one."));
          return;
        }
        changeQty(key, 1);
      } else if (action === "dec") changeQty(key, -1);
      else if (action === "deliver-now") setGiftDeliverOn(key, "");
      else if (action === "remove") removeLine(key);
      else if (action === "save") saveForLater(key);
      else if (action === "undo") undoRemove();
      else if (action === "decline-free-gift" || action === "restore-free-gift") {
        var dec = action === "decline-free-gift";
        state.declineFreeGift = dec;
        updateFreeGift((dec ? "restore" : "decline") + "-free-gift");
        announce(
          dec
            ? tr("cart.freeGiftDeclinedMsg", "Free salve removed from your order.")
            : tr("cart.freeGiftRestoredMsg", "Free salve added back to your order.")
        );
      } else if (action === "close") closeDrawer();
    });

    drawer.addEventListener("change", (e) => {
      var closestAct = (a) => e.target?.closest?.('[data-cart-action="' + a + '"]');
      var el = closestAct("variant");
      if (el) return changeVariant(el.getAttribute("data-key"), el.value);
      if ((el = closestAct("deliver-date")))
        return setGiftDeliverOn(el.getAttribute("data-key"), el.value);
      if ((el = closestAct("recipient-email")))
        return setGiftRecipientEmail(el.getAttribute("data-key"), el.value);
      if ((el = closestAct("free-gift-select"))) {
        state.freeGiftId = el.value;
        updateFreeGift("free-gift-select");
        var selOpt = selectedFreeGiftOption(freeGiftFor(physicalSubtotal(state.items)));
        if (selOpt) announce("Free salve changed to " + selOpt.name + ".");
        return;
      }
      var sel = e.target?.closest?.(".yl-cart-upsell-variant");
      var btn = sel?.closest(".yl-cart-upsell-wrap")?.querySelector("[data-upsell-add]");
      if (!btn || btn.classList.contains("is-added")) return;
      btn.setAttribute("data-upsell-variant", sel.value);
      var lbl = btn.querySelector(".yl-cart-upsell-add");
      var price = Number(sel.options?.[sel.selectedIndex]?.getAttribute("data-price"));
      if (lbl && isFinite(price)) {
        lbl.textContent = tr("tpl.upsellAdd", { price: money(price) }, "+ Add " + money(price));
      }
    });

    /* A finger on the Undo notice is someone about to use it: start its
       clock again rather than pull it out from under them. */
    drawer.addEventListener("pointerdown", (e) => {
      var onTarget = e.target && isFn(e.target.closest);
      /* A second tap on a card that already says "Added" is the double tap
         that card absorbs, not the shopper moving on. */
      if (!onTarget || !e.target.closest(".yl-cart-upsell-item.is-added")) {
        drawerTouchedAt = Date.now();
      }
      if (!state.undoItem || !onTarget) return;
      if (e.target.closest(".yl-cart-undo-notice")) armUndoTimer(UNDO_MS);
    });
    ["keydown", "wheel", "touchmove"].forEach((type) => {
      drawer.addEventListener(
        type,
        () => {
          drawerTouchedAt = Date.now();
        },
        { passive: true }
      );
    });

    var liveCfg = { tagName: "div", className: "sr-only", atomic: false };
    liveEl = a11y?.ensureLiveRegion?.(liveCfg) || null;
    dispatchLiveEl = a11y?.ensureLiveRegion?.(liveCfg) || null;
  };

  var footQuery = (sel) => footEl?.querySelector?.(sel) || null;
  var focusQuietly = (el) => !!a11y?.focusQuietly?.(el);
  var restoreFooterFocus = (sel) => focusQuietly(footQuery(sel));

  var lineControl = (key, action) => a11y?.findActionControl?.(itemsEl, key, action) || null;
  var restoreLineFocus = (key, action) =>
    !!a11y?.restoreActionFocus?.(itemsEl, key, action, {
      variant: ["variant", "inc", "dec", "remove"],
      "deliver-date": ["deliver-date", "deliver-now", "remove"],
      "recipient-email": ["recipient-email", "deliver-date", "remove"],
      inc: ["inc", "dec", "remove"],
      dec: ["dec", "inc", "remove"]
    });

  /* The .yl-cart-line a key belongs to. */

  /* True when keyboard focus is inside `selector` (or is nowhere at all,
     which is where a re-render leaves it). Used by the async code-check
     paths, which must not pull focus back from wherever the shopper has
     moved on to while the request was out. */
  var focusIsIn = (sel) => (a11y?.focusIsIn ? a11y.focusIsIn(sel) : true);
  var revealInDrawer = (el) => a11y?.scrollIntoViewRespectingMotion?.(el);

  /* On a phone the whole drawer is ONE scroller and the dock is pinned over
     its bottom edge (cart.css). The dock's height is not a constant -- a
     discount row, the Undo notice or a checkout error each add to it -- so
     the scroller's bottom scroll-padding is measured after every render
     instead of guessed. Without it, focus and scrollIntoView() park a
     control underneath the dock. */
  /* The dock's height also changes without a render: the translator swaps
     its words after the fact, and Spanish runs longer (193px measured, 217px
     real, so focused controls sat 11px under it). Watch the footer and
     re-measure whenever its box changes. */
  var dockSync = a11y?.createDockHeightSync?.(0.6);
  var syncDockHeight = () => dockSync?.(drawer, footQuery(".yl-cart-foot-dock"));

  /* render() rebuilds the footer with innerHTML, and the element that
     scrolls -- `.yl-cart-foot-scroll` -- is one of the nodes it replaces, so
     every re-render started the new one at scrollTop 0. Ticking "pick up at
     a market" or "this is a gift" re-renders, so the checkbox the shopper had
     just scrolled to jumped out of view along with the market picker or gift
     note it had revealed (red team, 2026-10-09: scroll to 120, tick pick-up,
     scrollTop 0). Read the offsets before the rebuild and put them back
     after. The footer box and the drawer itself are included: on a short
     screen cart.css makes the whole drawer the one scroller. */
  var nextFrame = (fn) =>
    root.requestAnimationFrame ? root.requestAnimationFrame(fn) : setTimeout(fn, 16);

  /* popover="auto" shows the drawer but leaves focus on whatever opened it
     (unlike <dialog>.showModal(), which moves focus in for you). Without
     this, a keyboard user hits Enter on the cart button, the drawer appears,
     and their focus is still out on the header -- the next Tab continues
     through the page behind the drawer instead of into it, and a screen
     reader never announces that anything opened. Move focus to the close
     button, which is both the first control and the escape hatch.

     The retry is not paranoia, it is the bug this function shipped with for
     months. cart.css held the closed panel at `visibility: hidden` and
     transitioned `visibility` over the 0.32s slide; a transition starts at
     progress 0, which for visibility is still `hidden`, so at the instant
     showPopover() returned the close button sat in a hidden subtree and
     Chromium refused to focus it. The call did nothing, silently, and
     `document.activeElement` stayed on `.cart-toggle`. cart.css now leaves
     `visibility` out of the OPEN direction's transition list so the first
     attempt succeeds; this re-attempts on the next frame anyway, because a
     focus() whose result is never checked is exactly how that shipped. */
  var focusDrawer = (attemptsLeft) => {
    a11y?.focusWithRetry?.(
      drawer?.querySelector?.(".yl-cart-close"),
      () => drawerIsOpen && !!drawer,
      attemptsLeft,
      nextFrame
    );
  };

  /* Whether THIS open took focus and the background, so close undoes exactly
     what open did. */
  var drawerClaimedPage = false;

  var handleDrawerOpened = (deferPostPaint) => {
    if (drawerIsOpen) return;
    drawerIsOpen = true;
    if (a11y?.hasOtherModalDialog?.(drawer)) {
      drawerClaimedPage = false;
      return;
    }
    drawerClaimedPage = true;
    focusDrawer();
    a11y?.setSiblingsInert?.(true, [drawer, liveEl, dispatchLiveEl], "data-yl-cart-inert");
    if (!deferPostPaint) {
      syncCartExpressCheckout();
    }
  };

  var handleDrawerClosed = () => {
    postOpenRafToken++;
    pendingStockRefresh = false;
    if (!drawerIsOpen) return;
    drawerIsOpen = false;
    if (!drawerClaimedPage) {
      drawerOpener = null;
      return;
    }
    drawerClaimedPage = false;
    // Inert first: focus() on an element still inside an inert subtree is a
    // no-op, which is the same class of silent failure as the bug above.
    a11y?.setSiblingsInert?.(false, [drawer, liveEl, dispatchLiveEl], "data-yl-cart-inert");
    a11y?.restoreFocus
      ? a11y.restoreFocus(drawerOpener, { fallback: [".cart-toggle"] })
      : a11y?.restoreOpener?.(drawerOpener);
    drawerOpener = null;
  };

  /* `opener` is optional -- the element to hand focus back to on close. Left
     out, the element that currently has focus is used, which is right for
     every real path (the cart button, an Add to Cart button). YLCart.open is
     exported as this function, so an accidental Event argument is rejected by
     the typeof-focus test rather than stored. */
  /* cart.css locks page scroll while the drawer is open by hiding <html>'s
     overflow. Where the page has a classic scrollbar -- one that takes up
     width -- hiding it widens the page and everything jumps sideways, so its
     width is measured before the lock goes on and held as padding-right via
     --yl-scroll-gutter for as long as the lock holds (works across Chrome
     160+, Firefox and Safari, where scrollbar-gutter: stable stops reserving
     space once overflow becomes hidden). Where there was no scrollbar (phones,
     overlay scrollbars, short pages) nothing is reserved. */
  var markScrollGutter = () => a11y?.markScrollGutter?.(root, drawerIsOpen);

  var flashAdded = (b) => a11y?.flashInlineConfirm?.(b);

  var postOpenRafToken = 0;
  var pendingStockRefresh = false;

  var flushDeferredDrawerWork = (runToken) => {
    var shouldRefreshStock = pendingStockRefresh && drawerIsOpen && state.items.length > 0;
    pendingStockRefresh = false;
    if (!drawerIsOpen || a11y?.hasOtherModalDialog?.(drawer)) return;
    if (runToken === postOpenRafToken) {
      syncDockHeight();
      syncCartExpressCheckout();
      var upsellSlot = footQuery(".yl-cart-upsell-slot");
      if (upsellSlot && state.items.length) {
        var html = upsellHTML();
        if (html && document.createElement) {
          var holder = document.createElement("div");
          holder.innerHTML = html;
          if (holder.firstChild && upsellSlot.parentNode) {
            upsellSlot.parentNode.replaceChild(holder.firstChild, upsellSlot);
          }
        } else if (upsellSlot.parentNode) {
          upsellSlot.parentNode.removeChild(upsellSlot);
        }
      }
    }
    if (shouldRefreshStock) root.YL_REFRESH_STOCK?.();
  };

  var openDrawer = (opener) => {
    markScrollGutter();
    ensureDrawer();
    var deferNonCritical = !drawerIsOpen && isFn(root.requestAnimationFrame);
    render(deferNonCritical ? { deferDockSync: true, deferUpsells: true } : null);
    var h = a11y?.handoffModalDialog?.(drawer);
    if (h?.blocked || a11y?.hasOtherModalDialog?.(drawer)) {
      if (state.items.length) root.YL_REFRESH_STOCK?.();
      return false;
    }
    var p = a11y?.pickOpener?.(opener || h?.opener, drawer) || h?.opener;
    if (p && h?.dialog?.contains?.(p)) p = h.opener || null;
    drawerOpener = p || drawerOpener;
    a11y?.showPopoverOrAttr?.(drawer);
    handleDrawerOpened(deferNonCritical);
    if (deferNonCritical) {
      var runToken = ++postOpenRafToken;
      pendingStockRefresh = state.items.length > 0;
      root.requestAnimationFrame(() => {
        setTimeout(() => flushDeferredDrawerWork(runToken), 0);
      });
    } else if (state.items.length) {
      root.YL_REFRESH_STOCK?.();
    }
    return true;
  };

  var closeDrawer = () => {
    if (!drawer) return;
    a11y?.hidePopoverOrAttr?.(drawer);
    handleDrawerClosed();
  };

  function physicalSubtotal(items) {
    var raw = (items || []).reduce((sum, it) => {
      if (shipsNothing(it)) return sum;
      return sum + unitPrice(it, items) * it.qty;
    }, 0);
    return Math.round(raw * 100) / 100;
  }

  var cardCents = (c) => Math.max(0, Math.round((Number(c.balance) || 0) * 100));
  var gcBalanceCents = () => state.appliedGiftCards.reduce((s, c) => s + cardCents(c), 0);

  /* The drawer's arithmetic, in one place. It lived inside render(), so
     nothing else could say what the total was -- and a quantity change has
     to announce the new total to someone who cannot see it. */
  var cartTotals = () => {
    var sub = subtotal(state.items);
    var physSub = physicalSubtotal(state.items);
    /* The drawer quoted a subtotal and nothing else, so a $28 order read as
       $28 right up until Stripe added $10 of shipping on the next screen.
       Same rule as workers/checkout.js: free at or above the threshold, free
       on pick-up, free when there is nothing physical to ship (gift cards are
       emailed), $10 otherwise. A threshold of 0 means the promise is switched
       off, so nothing qualifies. */
    var shipThreshold = freeShipThreshold();
    var shippingCost =
      physSub > 0 && !state.isPickup && !(shipThreshold > 0 && physSub >= shipThreshold)
        ? FLAT_SHIPPING
        : 0;

    var gwCfg = giftWrapConfig();
    var giftWrapCost =
      physSub > 0 && state.isGiftOrder && state.giftWrap && gwCfg ? gwCfg.price : 0;
    var buyingGC = buyingGiftCard();
    var siteCfg = siteConf();
    var promoEnabled = siteCfg.enablePromoCodes !== false;
    var promoActive = promoEnabled && !!state.appliedPromo && !buyingGC;
    var goodsCents = Math.round(sub * 100) + Math.round(giftWrapCost * 100);
    var promoDiscount = promoActive ? promoDiscountFor(state.appliedPromo, goodsCents / 100) : 0;

    var remGoodsCents = Math.max(0, goodsCents - Math.round(promoDiscount * 100));
    var shipCents = Math.round(shippingCost * 100);
    var maxCoverableCents = remGoodsCents + shipCents;
    var gcDiscountCents = 0;
    var gcShares = [];
    if (state.appliedGiftCards.length && !buyingGC) {
      var totalAvailCents = gcBalanceCents();
      gcDiscountCents = Math.min(maxCoverableCents, totalAvailCents);
      var dueAfterCardCents = maxCoverableCents - gcDiscountCents;
      if (dueAfterCardCents > 0 && dueAfterCardCents < 50) {
        gcDiscountCents = Math.max(0, maxCoverableCents - 50);
      }
      var leftToAlloc = gcDiscountCents;
      gcShares = state.appliedGiftCards.map((card) => {
        var take = Math.min(cardCents(card), leftToAlloc);
        leftToAlloc -= take;
        return { code: card.code, balance: card.balance, applied: take / 100 };
      });
    }
    var gcDiscount = gcDiscountCents / 100;
    return {
      subtotal: sub,
      physicalSubtotal: physSub,
      giftWrapCost: giftWrapCost,
      shippingCost: shippingCost,
      gcDiscount: gcDiscount,
      gcShares: gcShares,
      buyingGiftCard: buyingGC,
      promoEnabled: promoEnabled,
      promoActive: promoActive,
      promoDiscount: promoDiscount,
      estimatedTotal: Math.max(0, (maxCoverableCents - gcDiscountCents) / 100)
    };
  };

  /* A re-render rebuilds the drawer's markup. One that lands while a shopper
     is typing (a promo re-check, the share notice timing out, a live count)
     must leave the field, its text and the caret where they were: the rest
     of a gift note went nowhere (live audit 2026-12-11). */
  var render = (opts) => {
    var cap = a11y && a11y.captureFocus && footEl ? a11y.captureFocus(footEl) : null;
    renderDrawer(opts);
    if (cap && a11y.restoreFocus) a11y.restoreFocus(cap, { root: footEl });
  };

  var appliedBannerHTML = (wrapCls, icon, code, balCls, bal, note, btnCls, attrs, aria, rm) => {
    return (
      '<div class="yl-cart-giftcard-applied' +
      wrapCls +
      '"><div class="yl-cart-giftcard-applied-info"><span class="yl-cart-giftcard-applied-code">' +
      cartSvg(icon, 14) +
      " " +
      escapeHtml(code) +
      '</span><span class="yl-cart-giftcard-applied-bal' +
      balCls +
      '">' +
      bal +
      "</span>" +
      note +
      '</div><button type="button" class="yl-cart-giftcard-remove' +
      btnCls +
      '"' +
      attrs +
      ' aria-label="' +
      aria +
      '">' +
      rm +
      "</button></div>"
    );
  };

  var appliedGiftCardBannerHTML = (card, opts) => {
    var buyingGC = !!opts?.buyingGC;
    var share = Number(opts?.share) > 0 ? Number(opts.share) : 0;
    var left = tr(
      "tpl.cartCardLeft",
      { amount: money(card.balance) },
      money(card.balance) + " available"
    );
    var balText = buyingGC
      ? tr("cart.giftCardPaused", "Paused — gift cards cannot be used to buy another gift card.")
      : share > 0
        ? money(share) + " applied · " + left
        : left;
    var codeEsc = escapeHtml(card.code);
    return appliedBannerHTML(
      "",
      "gift",
      card.code,
      "",
      balText,
      opts?.showCheckoutNote
        ? '<span class="yl-cart-giftcard-applied-note">Credit applies automatically at checkout</span>'
        : "",
      "",
      ' data-gc-code="' + codeEsc + '"',
      "Remove gift card " + codeEsc,
      "Remove"
    );
  };

  var setSlot = (el, html) => {
    if (!el) return;
    el.innerHTML = html;
    el.style.display = html ? "block" : "none";
  };

  var formatDelta = (d) => {
    d = Number(d) || 0;
    if (!d) return "";
    var a = Math.abs(d);
    return " (" + (d > 0 ? "+" : "-") + (a % 1 === 0 ? "$" + a : money(a)) + ")";
  };

  var bindGcRemove = (container, focusSel, inItems) => {
    if (!container) return;
    [...container.querySelectorAll(GC_REMOVE)].forEach((btn) => {
      btn.addEventListener("click", () => {
        var code = btn.getAttribute("data-gc-code");
        state.appliedGiftCards = code
          ? state.appliedGiftCards.filter((c) => c && c.code !== code)
          : [];
        save();
        render();
        if (inItems) focusQuietly(itemsEl?.querySelector(focusSel));
        else restoreFooterFocus(focusSel);
        announce("Gift card removed");
      });
    });
  };

  var bindCodeInput = (input, btn, draftKey, onSubmit) => {
    if (btn) btn.addEventListener("click", onSubmit);
    if (input) {
      input.addEventListener("input", () => {
        state[draftKey] = input.value || "";
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onSubmit();
        }
      });
    }
  };

  var renderDrawer = (opts) => {
    var deferDockSync = !!(opts && opts.deferDockSync);
    var deferUpsells = !!(opts && opts.deferUpsells);
    if (!deferDockSync && !deferUpsells) postOpenRafToken++;
    ensureDrawer();
    var savedFootScroll =
      drawerIsOpen && footEl
        ? a11y?.captureScroll?.([footQuery(".yl-cart-foot-scroll"), footEl, drawer])
        : null;
    if (seasonalNoticeEl) {
      var seasonalCfg = siteConf().seasonalNotice;
      var rawSeasonalLink = isStr(seasonalCfg?.link) ? seasonalCfg.link.trim() : "";
      var safeSeasonalLink = rawSeasonalLink ? safeLinkUrl(rawSeasonalLink) : "";
      if (safeSeasonalLink && !/^(\/|([a-z]+:)?\/\/|mailto:|#)/i.test(safeSeasonalLink)) {
        safeSeasonalLink = "/" + safeSeasonalLink.replace(/^(\.\.?\/)+/, "");
      }
      var noticeInner =
        seasonalCfg?.enabled && seasonalCfg.showInCart && seasonalCfg.text
          ? safeSeasonalLink
            ? '<a href="' +
              escapeHtml(safeSeasonalLink) +
              '" class="yl-cart-seasonal-link">' +
              escapeHtml(seasonalCfg.text) +
              "</a>"
            : escapeHtml(seasonalCfg.text)
          : "";
      setSlot(
        seasonalNoticeEl,
        noticeInner
          ? '<div class="yl-cart-seasonal-content">' +
              cartSvg("info", 13, "yl-icon") +
              " <span>" +
              noticeInner +
              "</span></div>"
          : ""
      );
    }
    if (dispatchEl) {
      var dispatchEnabled = siteConf().enableDispatchCountdown !== false;
      var dispatchHasPhysical = state.items.some((it) => !shipsNothing(it));
      var dMsg = "";
      if (dispatchEnabled && dispatchHasPhysical && calculateDispatchStatus) {
        dMsg = calculateDispatchStatus().message;
        setSlot(
          dispatchEl,
          '<div class="yl-cart-dispatch-badge">' +
            cartSvg("truck", 13, "yl-icon") +
            " <span>" +
            escapeHtml(dMsg) +
            "</span></div>"
        );
      } else {
        setSlot(dispatchEl, "");
      }
      if (dispatchLiveEl && dMsg !== lastDispatchMessage) {
        lastDispatchMessage = dMsg;
        dispatchLiveEl.textContent = dMsg;
      }
    }
    syncPromoBanner();
    if (!state.items.length) {
      setSlot(milestonesEl, "");
      var emptyCta = /\/shop\.html$/.test(root.location?.pathname || "")
        ? '<button type="button" class="btn btn-outline btn-sm yl-cart-empty-cta" data-cart-action="close">Keep browsing</button>'
        : '<a class="btn btn-outline btn-sm yl-cart-empty-cta" href="/shop.html">Keep browsing</a>';
      var hasGC = state.appliedGiftCards.length > 0;
      var emptyActionsHTML = hasGC
        ? '<div class="yl-cart-empty-actions">' +
          '<a class="btn btn-primary btn-sm yl-cart-empty-cta yl-cart-empty-bestsellers" href="/shop.html?sort=bestsellers">Browse Bestsellers</a>' +
          emptyCta +
          "</div>"
        : emptyCta;
      var emptyGcHTML = hasGC
        ? state.appliedGiftCards
            .map((c) => appliedGiftCardBannerHTML(c, { showCheckoutNote: true }))
            .join("")
        : "";
      itemsEl.innerHTML =
        '<div class="yl-cart-empty-state' +
        (hasGC ? " yl-cart-empty-state--with-gc" : "") +
        '">' +
        emptyGcHTML +
        noticeBlockHTML(false) +
        '<p class="yl-cart-empty">Your cart is empty.</p>' +
        emptyActionsHTML +
        "</div>";
      if (hasGC) bindGcRemove(itemsEl, ".yl-cart-empty-cta", true);
      footEl.innerHTML = state.undoItem
        ? '<div class="yl-cart-foot-scroll">' + undoNoticeHTML() + "</div>"
        : "";
      if (!deferDockSync) syncDockHeight();
      if (lastExpressCtx) lastExpressCtx.totalDue = 0;
      syncCartExpressCheckout();
      updateBadges();
      return;
    }

    var todayEt = todayInEasternCart();
    var linesHTML = state.items
      .map((it, idx) => {
        var key = lineKey(it);
        var uPrice = unitPrice(it, state.items);
        var line = uPrice * it.qty;
        var variantRaw = it.variantLabel ? String(it.variantLabel) : "";
        var variantText = variantRaw ? escapeHtml(variantRaw) : "";
        /* A gift card's "variant" is the Worker's price token ("Preset $42",
           see addItemFromButton), and the line printed it raw: "Variant:
           Preset $42". Say what it is. */
        var isGiftCardAmount =
          String(it.id) === GIFT_CARD_ID &&
          /^Preset \$\d+(?:\.\d{1,2})?$/.test(String(it.variantLabel || "").trim());
        /* What is actually IN this line. A gift set lists the size/scent
           picked for each member (live audit C1) and a build-your-own box
           lists its contents (live audit M9) -- the box used to read only
           "Build-Your-Own Box (3 items)", with the picker already reset, so
           there was no way to check what you had chosen. */
        var lineContents = "";
        var lineBundleChoices = normalizeBundleVariants(it.bundleVariants);
        if (it.id === "custom-box" && isArr(it.boxProductIds)) {
          // Each product in the box, with the scent/size picked for it.
          lineContents = it.boxProductIds
            .map((pid) => {
              var boxed = catalogEntry(pid);
              var picked = lineBundleChoices ? lineBundleChoices[pid] : "";
              return (boxed ? boxed.name : pid) + (picked ? " (" + picked + ")" : "");
            })
            .join(" · ");
        } else if (lineBundleChoices) {
          lineContents = Object.keys(lineBundleChoices)
            .map((pid) => {
              var member = catalogEntry(pid);
              return (member ? member.name : pid) + ": " + lineBundleChoices[pid];
            })
            .join(" · ");
        }
        var activeRule = getActiveRuleForItem(it, state.items);
        var isDiscounted = !!activeRule;
        var baseUnitPrice =
          Math.round(Math.max(0, (Number(it.price) || 0) + (Number(it.variantDelta) || 0)) * 100) /
          100;

        var badgeLabel = "";
        if (isDiscounted) {
          var rawLabel =
            activeRule.label ||
            activeRule.minQuantity + "+ for " + money(activeRule.unitPrice) + " applied";
          badgeLabel = tr(
            "tpl.cartTier",
            { min: activeRule.minQuantity, price: money(activeRule.unitPrice) },
            rawLabel.includes("applied")
              ? rawLabel
              : rawLabel.replace(/\s*(each|ea)$/i, "") + " applied"
          );
        }

        /* --hide is a border/divider token; as text colour it rendered these
           two lines at roughly 2:1 against the drawer. --paper-dim is the
           site's muted *text* token and clears AA. */
        var recipientText =
          (it.giftRecipientEmail
            ? `<span class="yl-cart-recipient${it.id === GIFT_CARD_ID ? " sr-only" : ""}">${escapeHtml(tr("tpl.cartRecipient", { email: it.giftRecipientEmail }, "For: " + it.giftRecipientEmail))}</span>`
            : "") +
          (it.id === GIFT_CARD_ID
            ? utils.giftRecipientHtml(
                it.giftRecipientEmail,
                key,
                idx,
                tr("gift.cartRecipientLabel", "Recipient email"),
                giftRecipientErr(it.giftRecipientEmail)
              )
            : "");
        var deliverHTML =
          it.id === GIFT_CARD_ID && it.giftDeliverOn
            ? dispatch.giftDeliverHtml(it.giftDeliverOn, key, idx, todayEt, escapeHtml)
            : "";

        var prod = catalogEntry(it.id);
        var productHref = "";
        if (it.id && String(it.id).startsWith(TICKET_ID_PREFIX)) {
          productHref = "/events.html";
        } else if (
          it.id &&
          it.id !== "custom-box" &&
          !String(it.id).startsWith("bundle-") &&
          prod
        ) {
          productHref = "/products/" + encodeURIComponent(it.id) + ".html";
        }
        var titleHtml = productHref
          ? '<a class="yl-cart-name yl-cart-name-link" href="' +
            escapeHtml(productHref) +
            '">' +
            escapeHtml(it.name) +
            "</a>"
          : '<span class="yl-cart-name">' + escapeHtml(it.name) + "</span>";

        var variantOpts =
          prod?.variants?.options?.length >= 2 &&
          it.id !== GIFT_CARD_ID &&
          it.id !== "custom-box" &&
          !lineBundleChoices
            ? prod.variants.options
            : null;
        var variantHTML = "";
        if (variantOpts) {
          var soldOutTxt = tr("shop.soldOut", "Sold out");
          var vName = prod.variants.name || "Variant";
          var vAria = tr(
            "tpl.variantFor",
            { variant: vName, product: it.name },
            vName + " for " + it.name
          );
          variantHTML =
            '<select class="yl-cart-variant-select" name="cart-variant" data-cart-action="variant" data-key="' +
            escapeHtml(key) +
            '" aria-label="' +
            escapeHtml(vAria) +
            '">' +
            variantOpts
              .map((opt) => {
                var so = isOptionSoldOut(opt);
                var label =
                  opt.label + formatDelta(opt.priceDelta) + (so ? " (" + soldOutTxt + ")" : "");
                return (
                  '<option value="' +
                  escapeHtml(opt.label) +
                  '"' +
                  (opt.label === it.variantLabel ? " selected" : "") +
                  (so ? " disabled" : "") +
                  ">" +
                  escapeHtml(label) +
                  "</option>"
                );
              })
              .join("") +
            "</select>";
        } else if (variantText) {
          variantHTML =
            '<span class="yl-cart-variant">' +
            (isGiftCardAmount
              ? escapeHtml(
                  tr(
                    "tpl.cartGiftCardAmount",
                    { amount: money(uPrice) },
                    "Amount: " + money(uPrice)
                  )
                )
              : escapeHtml(
                  tr("tpl.cartVariant", { variant: variantRaw }, "Variant: " + variantRaw)
                )) +
            "</span>";
        }
        var canSave = !!(prod && it.id !== GIFT_CARD_ID && it.id !== "custom-box");
        var saveLbl = canSave ? tr("cart.saveForLater", "Save for later") : "";
        var activeLang = root.YL_TRANSLATOR?.getCurrentLanguage?.() || "en";
        var saveLocalizedAttr =
          activeLang && activeLang !== "en"
            ? ' data-yl-localized="' + escapeHtml(activeLang) + '"'
            : "";
        var saveBtnHTML = canSave
          ? '<button type="button" class="yl-cart-save-btn" data-cart-action="save" data-key="' +
            escapeHtml(key) +
            '"' +
            saveLocalizedAttr +
            ' aria-label="' +
            escapeHtml(saveLbl + ": " + it.name) +
            '">' +
            escapeHtml(saveLbl) +
            "</button>"
          : "";

        return (
          '<div class="yl-cart-line yl-cart-item">' +
          '<img class="yl-cart-thumb" src="' +
          escapeHtml(rootRelativeImage(it.image)) +
          '" alt="" width="60" height="60" loading="lazy">' +
          '<div class="yl-cart-details">' +
          '<div class="yl-cart-title-row">' +
          titleHtml +
          '<button type="button" class="yl-cart-remove" data-cart-action="remove" data-key="' +
          escapeHtml(key) +
          '" aria-label="Remove item">' +
          cartSvg("trash", 14, "yl-icon") +
          "</button>" +
          "</div>" +
          variantHTML +
          (lineContents
            ? '<span class="yl-cart-variant yl-cart-line-contents">' +
              escapeHtml(lineContents) +
              "</span>"
            : "") +
          (recipientText || "") +
          deliverHTML +
          (isDiscounted
            ? '<span class="yl-cart-badge">' + escapeHtml(badgeLabel) + "</span>"
            : "") +
          '<div class="yl-cart-actions-row">' +
          '<div class="yl-cart-qty-pill">' +
          '<button type="button" data-cart-action="dec" data-key="' +
          escapeHtml(key) +
          '" aria-label="Decrease quantity">-</button>' +
          '<span class="yl-cart-qty-val">' +
          escapeHtml(it.qty) +
          "</span>" +
          '<button type="button" data-cart-action="inc" data-key="' +
          escapeHtml(key) +
          '" aria-label="Increase quantity"' +
          ((lineRoom) => (lineRoom !== null && it.qty >= lineRoom ? ' aria-disabled="true"' : ""))(
            roomFor(state.items, it, it.maxQty)
          ) +
          ">+</button>" +
          "</div>" +
          '<div class="yl-cart-price-block">' +
          (isDiscounted
            ? '<div class="yl-cart-price-discount-row"><s class="yl-cart-price-strike">' +
              money(baseUnitPrice * it.qty) +
              '</s><span class="yl-cart-line-total">' +
              money(line) +
              "</span></div>"
            : '<span class="yl-cart-line-total">' + money(line) + "</span>") +
          (it.qty > 1 || isDiscounted
            ? '<span class="yl-cart-unit-price">' +
              tr("tpl.cartEach", { price: money(uPrice) }, money(uPrice) + " ea") +
              "</span>"
            : "") +
          "</div>" +
          "</div>" +
          saveBtnHTML +
          "</div>" +
          "</div>"
        );
      })
      .join("");

    var sub = subtotal(state.items);
    var physSub = physicalSubtotal(state.items);
    /* A gift-card-only cart has nothing to ship: no milestone bar, no
       pickup toggle, no dispatch countdown (verify-B H-5). */
    var hasPhysical = state.items.some((it) => !shipsNothing(it));
    /* The free pocket salve the Worker adds at checkout, as the last line of
       the order it belongs to. Deliberately NOT a .yl-cart-line: it has no
       quantity, no remove button and no key, and nothing that counts or
       walks the shopper's own lines should ever see it. */
    var freeGift = hasPhysical ? freeGiftFor(physSub) : null;
    var freeGiftHTML = "";
    if (freeGift) {
      var decGift = state.declineFreeGift;
      var giftNameHtml = '<span class="yl-cart-name">' + escapeHtml(freeGift.name) + "</span>";
      var giftInner;
      if (decGift) {
        giftInner =
          giftNameHtml +
          '<span class="yl-cart-variant">' +
          escapeHtml(tr("cart.freeGiftDeclined", "Opted out — not included in your order.")) +
          "</span>";
      } else {
        var selGift = selectedFreeGiftOption(freeGift);
        var ing = selGift ? selGift.ingredients.join(", ") : "";
        var allergenLabels = {
          "tree-nuts": tr("cart.allergenTreeNuts", "Contains Tree Nuts (Almond Oil)"),
          beeswax: tr("cart.allergenBeeswax", "Contains Beeswax"),
          "essential-oils": tr("cart.allergenEssentialOils", "Contains Essential Oils"),
          lanolin: tr("cart.allergenLanolin", "Contains Lanolin"),
          "baking-soda": tr("cart.allergenBakingSoda", "Contains Baking Soda"),
          sls: tr("cart.allergenSls", "Contains SLS")
        };
        giftInner =
          '<div class="yl-cart-title-row">' +
          giftNameHtml +
          '<span class="yl-cart-line-total yl-cart-gift-price">' +
          escapeHtml(tr("cart.shippingFree", "Free")) +
          "</span></div>" +
          (selGift
            ? '<select class="yl-cart-variant-select yl-cart-gift-select" name="free_gift_formula" data-cart-action="free-gift-select" aria-label="' +
              escapeHtml(tr("cart.freeGiftFormulaLabel", "Choose free salve formula")) +
              '">' +
              freeGift.options
                .map(
                  (o) =>
                    '<option value="' +
                    escapeHtml(o.id) +
                    '"' +
                    (o.id === selGift.id ? " selected" : "") +
                    ">" +
                    escapeHtml(o.name) +
                    "</option>"
                )
                .join("") +
              "</select>" +
              (selGift.allergens.length
                ? '<div class="yl-cart-gift-allergens">' +
                  selGift.allergens
                    .map(
                      (a) =>
                        '<span class="yl-cart-allergen-tag" data-allergen="' +
                        escapeHtml(a) +
                        '">' +
                        escapeHtml(allergenLabels[a] || a) +
                        "</span>"
                    )
                    .join("") +
                  "</div>"
                : "") +
              (ing || selGift.ingredientsNote
                ? '<details class="yl-cart-gift-ing"><summary>' +
                  escapeHtml(tr("cart.freeGiftIngredients", "Ingredients")) +
                  "</summary>" +
                  (ing ? "<p>" + escapeHtml(ing) + "</p>" : "") +
                  (selGift.ingredientsNote
                    ? '<p class="yl-cart-gift-note">' + escapeHtml(selGift.ingredientsNote) + "</p>"
                    : "") +
                  "</details>"
                : "")
            : '<span class="yl-cart-variant">' +
              escapeHtml(tr("cart.freeGiftNote", "Added to your order at checkout.")) +
              "</span>");
      }
      freeGiftHTML =
        '<div class="yl-cart-gift-line' +
        (decGift ? " is-declined" : "") +
        '"><span class="yl-cart-thumb yl-cart-gift-thumb" aria-hidden="true">' +
        cartSvg("gift", 26, "", "1.6") +
        '</span><div class="yl-cart-details">' +
        giftInner +
        '<button type="button" class="yl-cart-save-btn yl-cart-gift-toggle" data-cart-action="' +
        (decGift ? "restore" : "decline") +
        '-free-gift">' +
        escapeHtml(
          decGift
            ? tr("cart.freeGiftRestore", "Add back")
            : tr("cart.freeGiftDecline", "No thanks, skip free gift")
        ) +
        "</button></div></div>";
    }
    itemsEl.innerHTML = linesHTML + freeGiftHTML;
    var milestoneStatus = calculateMilestoneStatus(
      physSub,
      getShippingMilestones(),
      state.isPickup
    );
    var shipHTML = "";
    if (milestoneStatus.message && hasPhysical) {
      var pinsHTML = "";
      if (milestoneStatus.milestones && milestoneStatus.maxThreshold > 0) {
        pinsHTML = milestoneStatus.milestones
          .map((m) => {
            var pinPos = Math.min(
              100,
              Math.max(0, (m.threshold / milestoneStatus.maxThreshold) * 100)
            );
            var rawReward = String(m.reward || "");
            var isReached =
              (state.isPickup && (m.icon === "truck" || /shipping/i.test(rawReward))) ||
              physSub >= m.threshold;
            var pinIcon = cartSvg(
              { gift: "gift", sparkle: "sparkle", heart: "heart" }[m.icon] || "truck",
              12
            );
            var isFreeShip = /^Free\s+Tracked\s+Shipping$/i.test(rawReward);
            var isSalve = /^Free\s+Handcrafted\s+Pocket\s+Salve$/i.test(rawReward);
            var rewardTitle = isFreeShip
              ? tr("cart.freeTrackedShipping", rawReward)
              : isSalve
                ? tr("cart.freePocketSalve", rawReward)
                : rawReward;
            var shortLabel = isFreeShip
              ? tr("cart.milestoneFreeShipping", "Free shipping")
              : isSalve
                ? tr("cart.milestoneFreePocketSalve", "Free Pocket Salve")
                : /^Free\s+Handcrafted\s+/i.test(rawReward)
                  ? tr(
                      "tpl.cartMilestoneFreeItem",
                      { item: rawReward.replace(/^Free\s+Handcrafted\s+/i, "") },
                      rawReward.replace(/^Free\s+Handcrafted\s+/i, "Free ")
                    )
                  : rawReward;
            return (
              '<div class="yl-cart-milestone-pin' +
              (isReached ? " is-reached" : "") +
              '" style="left:' +
              pinPos.toFixed(2) +
              '%" title="' +
              escapeHtml(rewardTitle) +
              '">' +
              pinIcon +
              "<span>$" +
              m.threshold +
              "</span>" +
              (shortLabel
                ? '<span class="yl-cart-milestone-label">' + escapeHtml(shortLabel) + "</span>"
                : "") +
              "</div>"
            );
          })
          .join("");
      }

      var headerIcon = state.isPickup
        ? cartSvg("pin", 14)
        : milestoneStatus.isAllUnlocked
          ? cartSvg("check", 14)
          : milestoneStatus.nextMilestone?.icon === "gift"
            ? cartSvg("gift", 14)
            : cartSvg("truck", 14);

      shipHTML =
        '<div class="yl-cart-milestones yl-cart-ship" role="progressbar" aria-valuenow="' +
        physSub +
        '" aria-valuemin="0" aria-valuemax="' +
        milestoneStatus.maxThreshold +
        '" aria-label="Shipping and reward milestones">' +
        '<div class="yl-cart-milestones-msg yl-cart-ship-msg">' +
        headerIcon +
        " " +
        escapeHtml(milestoneStatus.message) +
        "</div>" +
        '<div class="yl-cart-milestones-track yl-cart-ship-bar">' +
        '<div class="yl-cart-milestones-fill" style="width:' +
        milestoneStatus.progressPercent +
        '%"></div>' +
        pinsHTML +
        "</div>" +
        "</div>";
    }
    setSlot(milestonesEl, shipHTML);

    var siteCfg = siteConf();
    var enableGiftOrders = siteCfg.enableGiftOrders !== false;
    var enableShareCart = siteCfg.enableShareCart !== false;

    /* Alt-Points credit server-side on paid orders; show whole-dollar preview
       or the live vault/redemption panel when an orders session is active. */
    var loyalty = getLoyaltyConfig();
    var loyaltyHTML = "";
    var ordersSess = loyalty.enabled ? getOrdersSessionToken() : "";
    var lvCtx = null;
    if (loyalty.enabled) {
      var promoOff =
        siteCfg.enablePromoCodes !== false && state.appliedPromo && !buyingGiftCard()
          ? promoDiscountFor(state.appliedPromo, sub)
          : 0;
      var gcGoodsOff = buyingGiftCard()
        ? 0
        : Math.min(Math.max(0, sub - promoOff), gcBalanceCents() / 100);
      var netGoods = Math.max(0, sub - promoOff - gcGoodsOff);
      var earnedPts = loyaltyPointsForCents(Math.round(netGoods * 100), loyalty);
      var earnHtml = "";
      if (earnedPts > 0) {
        var ptsLabel = earnedPts === 1 ? loyalty.singular : loyalty.name;
        earnHtml =
          '<div class="yl-cart-loyalty-earn"><span class="yl-cart-loyalty-earn-text">' +
          escapeHtml(
            tr(
              "tpl.cartLoyaltyEarn",
              { emoji: loyalty.emoji, points: "__PTS__", unit: ptsLabel },
              loyalty.emoji + " This order earns __PTS__ " + ptsLabel
            )
          ).replace("__PTS__", '<strong id="yl-cart-earn-points">' + earnedPts + "</strong>") +
          "</span></div>";
      }
      if (ordersSess || state.loyaltySignInOpen) {
        lvCtx = {
          sessionToken: ordersSess,
          signInOpen: !ordersSess && !!state.loyaltySignInOpen,
          earnHtml,
          loyalty,
          appliedPromo: state.appliedPromo,
          promosAllowed: siteCfg.enablePromoCodes !== false && !buyingGiftCard(),
          escapeHtml,
          tr,
          render,
          applyPromoCode,
          removePromo,
          redeemLoyaltyPoints,
          onSession: (tok) => {
            setOrdersSessionToken(tok);
            state.loyaltySignInOpen = false;
            if (!tok) root.YL_LOYALTY_DRAWER?.reset?.();
            try {
              ordersSessionChannel?.postMessage(
                tok ? { type: "session", token: tok } : { type: "clear" }
              );
            } catch {
              /* ignore */
            }
            if (!tok) render();
          }
        };
      }
      if (lvCtx && root.YL_LOYALTY_DRAWER) {
        loyaltyHTML = root.YL_LOYALTY_DRAWER.renderHTML(lvCtx) || "";
      } else if (lvCtx) {
        loadModule("loyalty-drawer", "YL_LOYALTY_DRAWER").then(
          (m) => (ordersSess ? m.ensureLoaded(lvCtx) : m.openSignIn(lvCtx)),
          () => {}
        );
      }
      if (!loyaltyHTML && earnHtml) {
        var lang = root.YL_TRANSLATOR?.getCurrentLanguage?.();
        loyaltyHTML =
          '<div class="yl-cart-loyalty-card"' +
          (lang && lang !== "en" ? ' data-yl-localized="' + escapeHtml(lang) + '"' : "") +
          ">" +
          earnHtml +
          '<div class="yl-cart-loyalty-summary"><span>' +
          escapeHtml(
            tr(
              "tpl.cartLoyaltyRate",
              { unit: loyalty.name },
              "100 " + loyalty.name + " = $5 off code emailed automatically."
            )
          ) +
          "</span>" +
          (ordersSess
            ? ""
            : ' <button type="button" class="yl-cart-loyalty-signin">' +
              escapeHtml(tr("loyalty.signInToRedeem", "Sign in to redeem")) +
              "</button>") +
          "</div></div>";
      }
    }

    var activeOpts = [];
    if (state.appliedGiftCards.length) {
      activeOpts.push(
        state.appliedGiftCards.length > 1
          ? tr(
              "tpl.cartOptGiftCards",
              { count: state.appliedGiftCards.length },
              "Gift cards (" + state.appliedGiftCards.length + ")"
            )
          : tr("cart.optGiftCard", "Gift card")
      );
    }
    if (state.appliedPromo) activeOpts.push(tr("cart.optPromo", "Promo"));
    if (state.isGiftOrder || (state.giftMessage && state.giftMessage.trim())) {
      activeOpts.push(tr("cart.optGift", "Gift"));
    }
    if (hasPhysical && state.isPickup) activeOpts.push(tr("cart.optPickup", "Pickup"));
    var hasActiveOption =
      activeOpts.length > 0 || state.giftCardOpen || state.promoOpen || !!state.shareCartNotice;
    var optionsExpanded = state.optionsOpen === null ? hasActiveOption : !!state.optionsOpen;

    var pickupHTML = "";
    if (siteCfg.enableLocalPickup === false) {
      state.isPickup = false;
      state.pickupMarket = "";
    } else {
      var eventsLoaded = !!(root.YL_EVENTS && isArr(root.YL_EVENTS.upcoming));
      var upcomingEvts = upcomingPickupEvents();

      if (eventsLoaded && !upcomingEvts.length) {
        state.isPickup = false;
        state.pickupMarket = "";
      } else {
        /* Resolve the selected market first: the option list marks its selection
           from state.pickupMarket, so defaulting afterwards rendered a list with
           nothing selected while state claimed a market. */
        if (!state.pickupMarket) {
          /* Default to the first open market, not a ticketed workshop: a
             private, ticket-only evening was the pre-selected pickup spot
             for anyone who just ticked the box (2026-12 audit). A workshop
             is still on the list for a ticket holder to pick. */
          var openMarket =
            upcomingEvts.filter((evt) => evt && !evt.ticketUrl && !isNum(evt.price))[0] ||
            upcomingEvts[0];
          state.pickupMarket = openMarket ? pickupLabelFor(openMarket) : FALLBACK_PICKUP_LABEL;
        }

        /* Value: the canonical label. Text: the market and its date (see
           pickupOptionText). The day, hours and town of whichever market is
           selected go in the detail line under the select. */
        var selectedPickupEvt = null;
        var optionsHTML = upcomingEvts
          .map((evt) => {
            var label = pickupLabelFor(evt);
            if (state.pickupMarket === label) selectedPickupEvt = evt;
            return (
              '<option value="' +
              escapeHtml(label) +
              '"' +
              (state.pickupMarket === label ? " selected" : "") +
              ">" +
              escapeHtml(pickupOptionText(evt)) +
              "</option>"
            );
          })
          .join("");
        /* With nothing chosen yet the browser shows the first option, so
           that is the market the detail line describes. */
        var pickupDetail = pickupDetailFor(selectedPickupEvt || upcomingEvts[0] || null);

        if (!optionsHTML) {
          optionsHTML =
            '<option value="' +
            escapeHtml(FALLBACK_PICKUP_LABEL) +
            '" selected>' +
            escapeHtml(FALLBACK_PICKUP_LABEL) +
            "</option>";
        }

        pickupHTML =
          '<div class="yl-cart-pickup-wrap' +
          (state.isPickup ? " is-active" : "") +
          '">' +
          '<label class="yl-cart-pickup-label" for="yl-cart-pickup-checkbox">' +
          '<input type="checkbox" name="pickup" id="yl-cart-pickup-checkbox"' +
          (state.isPickup ? " checked" : "") +
          ">" +
          '<span class="yl-cart-pickup-custom-check" aria-hidden="true"></span>' +
          '<div class="yl-cart-pickup-text">' +
          '<span class="yl-cart-pickup-title">Local Market Pick-up (Free)</span>' +
          '<span class="yl-cart-pickup-sub">Skip shipping &amp; collect at our next market booth</span>' +
          "</div>" +
          "</label>" +
          '<div id="yl-cart-pickup-select-container" class="yl-cart-pickup-select-container"' +
          (state.isPickup ? ' style="display: block;"' : ' style="display: none;"') +
          ">" +
          '<label for="yl-cart-pickup-select" class="yl-cart-pickup-select-label">Choose Upcoming Market Location:</label>' +
          '<div class="yl-cart-select-wrap">' +
          '<select id="yl-cart-pickup-select" name="pickup_location" class="yl-cart-pickup-select" aria-describedby="yl-cart-pickup-detail">' +
          optionsHTML +
          "</select>" +
          "</div>" +
          '<p class="yl-cart-pickup-detail" id="yl-cart-pickup-detail">' +
          '<span class="yl-cart-pickup-when">' +
          escapeHtml(pickupDetail.when) +
          "</span> " +
          '<span class="yl-cart-pickup-where">' +
          escapeHtml(pickupDetail.where) +
          "</span>" +
          "</p>" +
          "</div>" +
          "</div>";
      }
    }

    var volumeNudgesHTML;
    var allRules = getVolumePricingRules();
    var nudgeMessages = [];
    for (var rIdx = 0; rIdx < allRules.length; rIdx++) {
      var rule = allRules[rIdx];
      var count = ruleQualifyingCount(rule, state.items);
      var minQ = isNum(rule.minQuantity) ? rule.minQuantity : 2;
      /* Both of these come from products.json shop.volumePricing, which is
         CMS-editable, so they are untrusted text like any other content
         field -- not markup. */
      var catNoun =
        rule.category === "salves"
          ? tr("cart.catSalve", "salve")
          : rule.category === "soaks"
            ? tr("cart.catSoak", "soak")
            : String(rule.category || "");
      var variantPart = rule.qualifyingVariant ? String(rule.qualifyingVariant) + " " : "";
      var priceFormatted = money(rule.unitPrice);

      if (count > 0 && count < minQ) {
        var needed = minQ - count;
        var pluralUnit =
          minQ === 2 ? tr("cart.both", "both") : tr("tpl.allN", { n: String(minQ) }, "all " + minQ);
        nudgeMessages.push(
          '<div class="yl-cart-salve-nudge">' +
            cartSvg("leaf", 13) +
            " <strong>" +
            escapeHtml(tr("cart.mixMatchLabel", "Mix & Match:")) +
            "</strong> " +
            escapeHtml(
              tr(
                "tpl.mixMatchNeed",
                {
                  needed: String(needed),
                  item: variantPart + catNoun,
                  all: pluralUnit,
                  price: priceFormatted
                },
                "Add " +
                  needed +
                  " more " +
                  variantPart +
                  catNoun +
                  " to get " +
                  pluralUnit +
                  " for " +
                  priceFormatted +
                  " each!"
              )
            ) +
            "</div>"
        );
      } else if (count >= minQ) {
        /* Name the NEXT perk, whatever it is: once the $40 tier is reached
           this line kept saying "for FREE SHIPPING!" while the meter beside
           it was already counting toward the free pocket salve. */
        var nextPerk = milestoneStatus.nextMilestone?.reward
          ? milestoneStatus.nextMilestone.reward
          : tr("cart.freeShippingLower", "free shipping");
        var shipExtra =
          milestoneStatus.remaining > 0 && !state.isPickup && milestoneStatus.maxThreshold > 0
            ? " · " +
              tr(
                "tpl.mixMatchNext",
                { amount: money(milestoneStatus.remaining), perk: nextPerk },
                "Add " + money(milestoneStatus.remaining) + " for " + nextPerk + "!"
              )
            : "";
        nudgeMessages.push(
          '<div class="yl-cart-salve-nudge yl-cart-salve-nudge-active">' +
            cartSvg("star", 13) +
            " <strong>" +
            escapeHtml(tr("cart.mixMatchLabel", "Mix & Match:")) +
            "</strong> " +
            escapeHtml(
              tr(
                "tpl.mixMatchApplied",
                { price: priceFormatted, item: variantPart + catNoun },
                priceFormatted + "/ea " + variantPart + catNoun + " volume tier applied!"
              ) + shipExtra
            ) +
            "</div>"
        );
      }
    }
    volumeNudgesHTML = nudgeMessages.join("");

    /* The note is "for the packing slip", and a cart of gift cards or
       workshop tickets has no parcel to put one in. (A gift card carries its
       own message to its recipient.) The tick itself is kept in state, so
       adding something that ships brings it back as the shopper left it. */
    var giftOrderHTML = "";
    var gwCfg = giftWrapConfig();
    if (enableGiftOrders && hasPhysical) {
      var giftOpt = utils.renderGiftOptionRow;
      giftOrderHTML =
        '<div class="yl-cart-giftorder-wrap' +
        (state.isGiftOrder ? " is-active" : "") +
        '">' +
        '<label class="yl-cart-giftorder-label" for="yl-cart-giftorder-checkbox">' +
        '<input type="checkbox" id="yl-cart-giftorder-checkbox" name="gift_order"' +
        (state.isGiftOrder ? " checked" : "") +
        '><span class="yl-cart-giftorder-title">' +
        cartSvg("gift", 14) +
        " This order is a gift</span></label>" +
        '<div class="yl-cart-giftmessage-container"' +
        (state.isGiftOrder ? ' style="display: block;"' : ' style="display: none;"') +
        ">" +
        giftOpt(
          "yl-cart-hideprices-checkbox",
          "hide_prices",
          state.hidePrices !== false,
          "Hide prices on packing slip",
          "Recipient receives a price-free gift slip, even without a note."
        ) +
        (gwCfg
          ? giftOpt(
              "yl-cart-giftwrap-checkbox",
              "gift_wrap",
              state.giftWrap,
              escapeHtml(gwCfg.label),
              gwCfg.description ? escapeHtml(gwCfg.description) : "",
              "+" + money(gwCfg.price)
            )
          : "") +
        '<label class="yl-gift-note-lbl" for="yl-cart-giftmessage-input">Gift note (optional)</label>' +
        '<textarea id="yl-cart-giftmessage-input" name="gift_message" class="yl-cart-giftmessage-input" placeholder="Add a free gift note for the packing slip (Max 500 characters)..." maxlength="500" rows="2">' +
        escapeHtml(state.giftMessage || "") +
        "</textarea></div></div>";
    }

    var totals = cartTotals();
    var giftWrapCost = totals.giftWrapCost || 0;
    var shippingCost = totals.shippingCost;
    var gcShares = totals.gcShares || [];
    var buyingGC = totals.buyingGiftCard;
    var enablePromoCodes = totals.promoEnabled;
    var promoDiscount = totals.promoDiscount;
    var estimatedTotal = totals.estimatedTotal;
    if (totals.promoActive) schedulePromoRevalidate();

    var gcIcon = cartSvg("gift", 14);
    var gcRowsHTML = state.appliedGiftCards
      .map((card, idx) => {
        return appliedGiftCardBannerHTML(card, {
          buyingGC: buyingGC,
          share: gcShares[idx] ? gcShares[idx].applied : 0
        });
      })
      .join("");
    var codeFormHTML = (open, isPromo, ph, max, aria, draft, err, loading, hint) => {
      var k = isPromo ? "promo" : "giftcard";
      var x = (s) => (isPromo ? " yl-cart-promo-" + s : "");
      var msgId = "yl-cart-" + k + "-msg";
      return (
        '<div class="yl-cart-giftcard-form' +
        x("form") +
        '" style="display:' +
        (open ? "flex" : "none") +
        ';"><div class="yl-cart-giftcard-input-row"><input type="text" id="yl-cart-' +
        k +
        '-input" name="' +
        (isPromo ? "promo_code" : "gift_card_code") +
        '" class="yl-cart-giftcard-input' +
        x("input") +
        '" placeholder="' +
        ph +
        '" maxlength="' +
        max +
        '" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="' +
        aria +
        '" value="' +
        escapeHtml(draft || "") +
        '"' +
        (err ? ' aria-invalid="true" aria-describedby="' + msgId + '"' : "") +
        '><button type="button" class="yl-cart-giftcard-btn' +
        x("btn") +
        '"' +
        (loading ? " disabled" : "") +
        ">" +
        (loading ? tr("cart.checking", "Checking…") : tr("cart.apply", "Apply")) +
        "</button></div>" +
        (hint || "") +
        (err
          ? '<div class="yl-cart-giftcard-msg' +
            x("msg") +
            '" id="' +
            msgId +
            '" role="alert">' +
            escapeHtml(err) +
            "</div>"
          : "") +
        "</div>"
      );
    };

    var gcFormHTML =
      state.appliedGiftCards.length < MAX_GIFT_CARDS
        ? '<button type="button" class="yl-cart-giftcard-toggle" aria-expanded="' +
          (state.giftCardOpen ? "true" : "false") +
          '">' +
          gcIcon +
          (state.appliedGiftCards.length ? " Add another gift card" : " Add gift card") +
          "</button>" +
          (!state.appliedGiftCards.length || state.giftCardOpen
            ? codeFormHTML(
                state.giftCardOpen,
                false,
                "YALL-XXXX-XXXX-XXXX",
                24,
                "Gift card code",
                state.giftCardDraft,
                state.giftCardError,
                state.giftCardLoading
              )
            : "")
        : "";
    var giftCardHTML = '<div class="yl-cart-giftcard-wrap">' + gcRowsHTML + gcFormHTML + "</div>";

    var promoHTML = enablePromoCodes ? promoSectionHTML(siteCfg, promoDiscount, codeFormHTML) : "";
    var codesHTML = '<div class="yl-cart-codes">' + giftCardHTML + promoHTML + "</div>";

    var gcDiscountLinesHTML = gcShares
      .filter((s) => s.applied > 0)
      .map(
        (s) =>
          '<div class="yl-cart-discount-line"><span>' +
          tr("cart.giftCardDiscount", "Gift Card Discount") +
          " (" +
          escapeHtml(s.code) +
          ")</span><strong>-" +
          money(s.applied) +
          "</strong></div>"
      )
      .join("");
    var breakdownHTML =
      '<div class="yl-cart-breakdown">' +
      '<div class="yl-cart-subtotal"><span>Subtotal</span><strong>' +
      money(sub) +
      "</strong></div>" +
      (giftWrapCost > 0
        ? '<div class="yl-cart-subtotal yl-cart-total-giftwrap"><span>Gift wrap</span><strong>' +
          money(giftWrapCost) +
          "</strong></div>"
        : "") +
      '<div class="yl-cart-subtotal yl-cart-total-shipping"><span>Shipping</span><strong>' +
      (shippingCost > 0 ? money(shippingCost) : escapeHtml(tr("cart.shippingFree", "Free"))) +
      "</strong></div>" +
      (promoDiscount > 0
        ? '<div class="yl-cart-discount-line yl-cart-promo-line"><span>' +
          escapeHtml(
            tr(
              "tpl.promoDiscountLine",
              { code: state.appliedPromo.code },
              "Promo code (" + state.appliedPromo.code + ")"
            )
          ) +
          "</span><strong>-" +
          money(promoDiscount) +
          "</strong></div>"
        : "") +
      gcDiscountLinesHTML +
      "</div>";
    /* "Total Due" promised a final number this page cannot know: sales tax
       is calculated by Stripe against the address collected at checkout. */
    var estimatedTotalHTML =
      '<div class="yl-cart-subtotal yl-cart-total-due"><span>Estimated total (before tax)</span><strong>' +
      money(estimatedTotal) +
      "</strong></div>";

    var shareCartHTML = "";
    if (enableShareCart) {
      shareCartHTML =
        '<div class="yl-cart-share-wrap">' +
        /* No aria-label: "Share cart link" hid the visible "Share Cart with
           Friend" (and the "copied" notice that replaces it) from anyone
           using voice control, which addresses a button by what it shows
           (WCAG 2.5.3; axe label-content-name-mismatch, surfaced once the
           footer had room to show this button). */
        '<button type="button" class="yl-cart-share-btn">' +
        cartSvg("share", 13, "yl-icon") +
        " " +
        (state.shareCartNotice || "Share Cart with Friend") +
        "</button>" +
        "</div>";
    }

    /* Two regions. `.yl-cart-foot-scroll` holds everything a shopper scrolls
       to, in the order a shopper decides things: what changes the price
       (codes, pick-up), then the gift note, then what is on offer (the
       shipping meter, upsells, rewards), then Share Cart and the fine print.
       `.yl-cart-foot-dock` holds only what must never scroll away: the money
       (Subtotal, Shipping, discounts, the estimated total) and Checkout, plus
       a transient storage/undo notice and a checkout error. The dock once
       carried Share Cart and the note too -- ~289px pinned inside a footer
       capped at 62dvh -- which left the scroll area 12px tall on a landscape
       phone and 49px on an iPhone SE, so pick-up, the gift note and both code
       fields were effectively unreachable (red team, 2026-10-09). Nothing
       interactive belongs in it except Checkout and Undo. cart.css gives the
       scroll area a floor on a desktop-sized drawer; on a phone it drops the
       split entirely for one drawer-wide scroller with the dock pinned. */
    var trustBadgesHTML =
      '<div class="yl-cart-trust-badges" role="group" aria-label="Accepted payment methods">' +
      ["Apple Pay", "Google Pay", "Link", "Cards"]
        .map((b) => '<span class="yl-pay-badge">' + b + "</span>")
        .join("") +
      '<span class="yl-pay-trust-copy">Secure checkout via Stripe</span></div>';

    var orderOptionsHTML =
      '<div class="yl-cart-options-wrap' +
      (optionsExpanded ? " is-open" : "") +
      '">' +
      '<button type="button" class="yl-cart-options-toggle" aria-expanded="' +
      (optionsExpanded ? "true" : "false") +
      '" aria-controls="yl-cart-options-panel">' +
      '<span class="yl-cart-options-head">' +
      '<span class="yl-cart-options-title">' +
      escapeHtml(tr("cart.optionsTitle", "Order options & codes")) +
      "</span>" +
      '<span class="yl-cart-options-sub">' +
      escapeHtml(tr("cart.optionsSub", "Gift card, promo, gift note, pickup, share")) +
      "</span>" +
      "</span>" +
      (activeOpts.length
        ? '<span class="yl-cart-options-badge">' + escapeHtml(activeOpts.join(" · ")) + "</span>"
        : "") +
      cartSvg("chevron", 14, "yl-cart-options-chevron") +
      "</button>" +
      '<div class="yl-cart-options-panel" id="yl-cart-options-panel"' +
      (optionsExpanded ? "" : " hidden") +
      ">" +
      (codesHTML + (hasPhysical ? pickupHTML : "") + giftOrderHTML + shareCartHTML) +
      "</div>" +
      "</div>";

    var scrollHTML =
      loyaltyHTML +
      orderOptionsHTML +
      volumeNudgesHTML +
      (deferUpsells ? '<div class="yl-cart-upsell-slot"></div>' : upsellHTML()) +
      '<p class="yl-cart-note">Shipping &amp; sales tax finalized at checkout.</p>';
    var dockHeadHTML =
      noticeBlockHTML(true) +
      breakdownHTML +
      estimatedTotalHTML +
      /* A checkout error goes HERE, above the button. It used to be appended
         after it, which grew the dock upward and moved Checkout 69px out
         from under the finger that had just pressed it. */
      '<div class="yl-cart-error-slot"></div>' +
      '<button type="button" class="btn btn-primary btn-block yl-cart-checkout"' +
      (checkoutInFlight || checkoutPhase === "redirecting" ? " disabled" : "") +
      ">" +
      escapeHtml(checkoutButtonLabel()) +
      "</button>";
    var scrollEl = footQuery(".yl-cart-foot-scroll");
    var dockEl = footQuery(".yl-cart-foot-dock");
    var slot = footQuery(".yl-cart-express-slot");
    if (scrollEl && slot && slot.parentNode === dockEl && slot.insertAdjacentHTML) {
      scrollEl.innerHTML = scrollHTML;
      while (dockEl.firstChild !== slot) dockEl.removeChild(dockEl.firstChild);
      slot.insertAdjacentHTML("beforebegin", dockHeadHTML);
    } else {
      footEl.innerHTML =
        '<div class="yl-cart-foot-scroll">' +
        scrollHTML +
        '</div><div class="yl-cart-foot-dock">' +
        dockHeadHTML +
        '<div class="yl-cart-express-slot" hidden></div>' +
        trustBadgesHTML +
        "</div>";
    }
    if (drawerIsOpen && footEl && savedFootScroll) {
      a11y?.restoreScroll?.([footQuery(".yl-cart-foot-scroll"), footEl, drawer], savedFootScroll);
    }
    if (!deferDockSync) syncDockHeight();
    lastExpressCtx = { footEl: footEl, hasPhysical: hasPhysical, totalDue: estimatedTotal };
    if (!deferDockSync) syncCartExpressCheckout();

    var optionsToggleBtn = footQuery(".yl-cart-options-toggle");
    if (optionsToggleBtn) {
      optionsToggleBtn.addEventListener("click", () => {
        state.optionsOpen = !optionsExpanded;
        render();
        restoreFooterFocus(".yl-cart-options-toggle");
      });
    }

    var checkoutBtn = footQuery(".yl-cart-checkout");
    if (checkoutBtn) {
      /* A render triggered while the checkout request is still in flight (a
         cross-tab storage event, a quantity change) used to hand back a fresh,
         enabled Checkout button -- a second click then opened a second Stripe
         session for the same cart. The disabled state belongs to the request,
         so re-apply it on every render, not just at click time. */
      syncCheckoutButton();
      checkoutBtn.addEventListener("click", checkout);
    }

    /* The promo box borrows the gift card box's classes for its looks, so
       ".yl-cart-giftcard-btn" alone matches BOTH Apply buttons -- and once a
       gift card was applied (its own form gone) it matched only the promo
       one, which then ran a gift-card lookup on the promo code as well. The
       GC_* selectors name the gift card's own controls and nothing else. */
    var gcToggleBtn = footQuery(GC_TOGGLE);
    if (gcToggleBtn) {
      gcToggleBtn.addEventListener("click", () => {
        state.giftCardOpen = !state.giftCardOpen;
        state.giftCardError = "";
        render();
        /* Open: into the box. Closed: back on the toggle that was pressed,
           which the render replaced. */
        restoreFooterFocus(state.giftCardOpen ? GC_INPUT : GC_TOGGLE);
      });
    }

    var gcApplyBtn = footQuery(GC_APPLY);
    var gcInput = footQuery(GC_INPUT);
    /* Every path through here re-renders, and every render replaces the
       field. A refused or mistyped code therefore came back as an EMPTY box
       with focus on <body>: retype all nineteen characters, after finding
       the field again. The draft keeps what was typed and focus goes back to
       the box on each error (and stays in the form while the card is being
       checked, when Apply is disabled and cannot hold it). */
    var doApplyGC = () => {
      if (!gcInput) return;
      state.giftCardDraft = String(gcInput.value || "");
      var code = state.giftCardDraft.trim().toUpperCase();
      var failGc = (msg, keepFocus) => {
        state.giftCardError = msg;
        render();
        if (keepFocus) restoreFooterFocus(GC_INPUT);
      };
      if (!code) return failGc(tr("cart.giftCardEnterCode", "Please enter a gift card code."), 1);
      if (
        !state.appliedGiftCards.some((c) => c.code === code) &&
        state.appliedGiftCards.length >= MAX_GIFT_CARDS
      ) {
        return failGc("You can apply up to " + MAX_GIFT_CARDS + " gift cards per order.", 1);
      }
      state.giftCardLoading = true;
      failGc("", 1);
      checkGiftCardBalance(code)
        .then((data) => {
          state.giftCardLoading = false;
          var hadFocus = focusIsIn(GC_WRAP);
          if (applyGiftCard(data)) {
            state.giftCardDraft = "";
            if (hadFocus) restoreFooterFocus(GC_REMOVE);
          } else {
            failGc(
              serverErrorCopy(
                data?.errorCode,
                data?.errorParams,
                data?.error ||
                  tr("cart.giftCardNotFoundShort", "Gift card code not found or exhausted.")
              ),
              hadFocus
            );
          }
        })
        .catch((err) => {
          state.giftCardLoading = false;
          failGc(
            err?.message || tr("cart.giftCardCheckFailed", "Could not check gift card balance."),
            focusIsIn(GC_WRAP)
          );
        });
    };

    bindCodeInput(gcInput, gcApplyBtn, "giftCardDraft", doApplyGC);
    bindGcRemove(footEl, GC_TOGGLE, false);

    bindPromoControls();
    if (lvCtx && root.YL_LOYALTY_DRAWER) root.YL_LOYALTY_DRAWER.bind(footEl, lvCtx);
    var loyaltySignInBtn = footQuery(".yl-cart-loyalty-signin");
    if (loyaltySignInBtn) {
      loyaltySignInBtn.addEventListener("click", () => {
        state.loyaltySignInOpen = true;
        var open = (m) => {
          if (m && typeof m.openSignIn === "function") m.openSignIn({ render });
          else render();
        };
        if (root.YL_LOYALTY_DRAWER) open(root.YL_LOYALTY_DRAWER);
        else loadModule("loyalty-drawer", "YL_LOYALTY_DRAWER").then(open, () => {});
      });
    }

    var bindGiftCb = (id, fn) => {
      var sel = "#yl-cart-" + id + "-checkbox";
      var cb = footQuery(sel);
      if (cb) {
        cb.addEventListener("change", () => {
          var msg = fn(cb.checked);
          save();
          render();
          restoreFooterFocus(sel);
          announce(msg);
        });
      }
    };
    bindGiftCb("giftorder", (on) => {
      state.isGiftOrder = on;
      if (!on) state.giftWrap = false;
      state.optionsOpen = true;
      return on ? "Gift order on." : "Gift order off.";
    });
    bindGiftCb("hideprices", (on) => {
      state.hidePrices = on;
      return on ? "Prices hidden." : "Prices shown.";
    });
    bindGiftCb("giftwrap", (on) => {
      state.giftWrap = on;
      return on ? "Gift wrap added." : "Gift wrap removed.";
    });
    var giftMsgInput = footQuery("#yl-cart-giftmessage-input");
    if (giftMsgInput) {
      giftMsgInput.addEventListener("input", () => {
        state.giftMessage = giftMsgInput.value.slice(0, 500);
        save();
      });
    }

    var shareBtn = footQuery(".yl-cart-share-btn");
    if (shareBtn) {
      shareBtn.addEventListener("click", () => {
        var url = generateShareCartUrl(state.items);
        /* Fired here, on the click, rather than in the clipboard .then below:
           the link is produced either way -- when navigator.clipboard is
           missing (any insecure context, some webviews) the fallback prompt()
           shows the shopper the same URL to copy by hand. Hooking only the
           clipboard branch would have counted the good browsers and silently
           ignored the rest. The item count only; the share URL encodes the
           cart contents and is not reported. */
        track("Cart Shared", { itemCount: totalCount(state.items) });
        if (navigator.clipboard?.writeText) {
          navigator.clipboard
            .writeText(url)
            .catch(() => {
              prompt("Copy your cart share link:", url);
            })
            .then(() => {
              state.shareCartNotice = "Link Copied to Clipboard!";
              render();
              announce("Cart share link copied to clipboard");
              setTimeout(() => {
                state.shareCartNotice = "";
                render();
              }, 3000);
            });
        } else {
          prompt("Copy your cart share link:", url);
        }
      });
    }

    var pickupCb = footQuery("#yl-cart-pickup-checkbox");
    var pickupSelect = footQuery("#yl-cart-pickup-select");
    var pickupContainer = footQuery("#yl-cart-pickup-select-container");

    if (pickupCb) {
      pickupCb.addEventListener("change", () => {
        state.isPickup = pickupCb.checked;
        state.optionsOpen = true;
        if (pickupContainer) {
          pickupContainer.style.display = state.isPickup ? "block" : "none";
        }
        if (pickupSelect && pickupSelect.value) {
          state.pickupMarket = pickupSelect.value;
        }
        save();
        render();
        restoreFooterFocus("#yl-cart-pickup-checkbox");
        announce(
          state.isPickup
            ? tr("cart.pickupOn", "Local market pick-up selected. Shipping is free.") +
                (state.pickupMarket ? " " + state.pickupMarket : "")
            : tr("cart.pickupOff", "Local market pick-up deselected. Shipping applies.")
        );
      });
    }

    if (pickupSelect) {
      pickupSelect.addEventListener("change", () => {
        state.pickupMarket = pickupSelect.value;
        save();
        /* The detail line follows the selection without a re-render, which
           would close the picker's own focus ring on a keyboard user. */
        var chosen =
          upcomingPickupEvents().find((evt) => pickupLabelFor(evt) === state.pickupMarket) || null;
        var detail = pickupDetailFor(chosen);
        var whenEl = footQuery(".yl-cart-pickup-when");
        var whereEl = footQuery(".yl-cart-pickup-where");
        if (whenEl) whenEl.textContent = detail.when;
        if (whereEl) whereEl.textContent = detail.where;
        if (state.isPickup) syncCartExpressCheckout();
        announce("Pick-up market set to " + state.pickupMarket + ".");
      });
    }

    updateBadges();
  };

  /* ---------------- Upsell suggestions ----------------
     Best-practice cart-drawer lever: 2-3 relevant, one-click, variant-free
     suggestions typically add 5-10% to AOV. We only ever suggest real,
     in-stock products (from window.YL_PRODUCTS) that have no variant to
     pick (so "add" is truly one click) and aren't already in the cart. */
  var UPSELL_SLOTS = 3;
  /* How long a tapped card says "Added" before the next suggestion takes its
     place. Long enough to read, and longer than any double tap. */
  var UPSELL_HOLD_MS = 1800;
  /* Longer than a double tap, shorter than a thought. */
  var UPSELL_REVEAL_MS = 600;
  /* When the shopper last pressed, typed or scrolled in the drawer. */
  var drawerTouchedAt = 0;

  /* Everything a line already brings with it: its own product, and for a
     Build-a-Box or a gift set the products inside. The drawer used to offer
     "You Might Also Like: Miracle Balm" to someone whose box already held
     one (2026-12 rendered audit). */
  var productIdsInCart = () => {
    var held = {};
    state.items.forEach((it) => {
      if (!it) return;
      held[it.id] = true;
      var members = null;
      if (it.id === "custom-box") {
        members = it.boxProductIds;
      } else {
        var bundle = catalogBundle(it.id);
        if (bundle) members = bundle.productIds;
      }
      if (isArr(members)) {
        members.forEach((id) => {
          held[String(id)] = true;
        });
      }
    });
    return held;
  };

  var upsellOpts = (p) => {
    var opts = p?.variants?.options;
    if (!isArr(opts) || !opts.length) return null;
    var counted = optionCounted(p);
    return opts.filter((o) => o && !o.soldOut && (!counted || o.stock > 0));
  };

  var pickUpsellOpt = (opts, want) => {
    if (!opts?.length) return null;
    return (
      (want && opts.find((o) => o.label === want)) || opts.find((o) => !o.priceDelta) || opts[0]
    );
  };

  var upsellPrice = (p, opt) => {
    return (Number(p.price) || 0) + (opt ? Number(opt.priceDelta) || 0 : 0);
  };

  /* Every product that could be suggested, ranked by cart pairings,
     remaining shipping/gift milestone gap, featured flag, and catalog order. */
  var upsellCandidates = () => {
    var catalog = getCatalog()?.products || [];
    var inCart = productIdsInCart();
    var pMap = getCartProductMap();
    var pairs = {};
    Object.keys(inCart).forEach((id) => {
      (pMap.get(id)?.pairsWith || []).forEach((pid) => {
        pairs[pid] = (pairs[pid] || 0) + 1;
      });
    });
    var ms = calculateMilestoneStatus(physicalSubtotal(state.items), null, state.isPickup);
    var gap = !state.isPickup && ms && !ms.isAllUnlocked && ms.remaining > 0 ? ms.remaining : 0;
    var ranked = [];
    catalog.forEach((p, i) => {
      if (!p || p.stock === 0 || p.comingSoon || inCart[p.id] || p.id === GIFT_CARD_ID) return;
      var opts = upsellOpts(p);
      if (opts && !opts.length) return;
      var price = upsellPrice(p, pickUpsellOpt(opts));
      ranked.push([
        p,
        pairs[p.id] || 0,
        gap > 0 && price >= gap ? 1 : 0,
        gap > 0 ? Math.abs(price - gap) : 0,
        p.featured ? 1 : 0,
        i
      ]);
    });
    ranked.sort(
      (a, b) =>
        b[1] - a[1] || (gap > 0 ? b[2] - a[2] || a[3] - b[3] : 0) || b[4] - a[4] || a[5] - b[5]
    );
    return ranked.map((r) => r[0]);
  };

  /* The (up to three) cards on show, as [{product, added}]. A card keeps its
     PLACE for as long as it is on offer: the row was recomputed from scratch
     on every render, so adding the first suggestion slid the second one
     under the same finger, and a double tap bought both. Now a card that was
     just added stays put saying "Added" (state.upsellHold) and only its own
     slot is refilled afterwards; the others never move. */
  var upsellSlots = () => {
    var candidates = upsellCandidates();
    var byId = {};
    candidates.forEach((p) => {
      byId[p.id] = p;
    });
    var hold = state.upsellHold || {};
    var used = {};
    var slots = (state.upsellSlots || []).map((id) => {
      if (!byId[id] && !hold[id]) return null;
      used[id] = true;
      return id;
    });
    var pool = candidates.filter((p) => !used[p.id]);
    for (var i = 0; i < UPSELL_SLOTS; i++) {
      if (i >= slots.length) slots.push(null);
      if (slots[i] === null && pool.length) slots[i] = pool.shift().id;
    }
    slots = slots.filter((id) => id !== null).slice(0, UPSELL_SLOTS);
    state.upsellSlots = slots;
    var pMap = getCartProductMap();
    return slots
      .map((id) => {
        return { product: byId[id] || pMap.get(id), added: !!hold[id] };
      })
      .filter((slot) => !!slot.product);
  };

  var upsellHTML = () => {
    var picks = upsellSlots();
    if (!picks.length) return "";
    var hold = state.upsellHold || {};
    var cards = picks
      .map((slot) => {
        var p = slot.product;
        var opts = upsellOpts(p);
        var chosen = pickUpsellOpt(opts, slot.added && isStr(hold[p.id]) ? hold[p.id] : "");
        var price = upsellPrice(p, chosen);
        var selectHtml =
          opts && opts.length > 1
            ? '<select class="yl-cart-upsell-variant" aria-label="' +
              escapeHtml(((p.variants && p.variants.name) || "Option") + " for " + p.name) +
              '"' +
              (slot.added ? " disabled" : "") +
              ">" +
              opts
                .map(
                  (o) =>
                    '<option value="' +
                    escapeHtml(o.label) +
                    '" data-price="' +
                    upsellPrice(p, o) +
                    '"' +
                    (chosen && o.label === chosen.label ? " selected" : "") +
                    ">" +
                    escapeHtml(o.label + formatDelta(o.priceDelta)) +
                    "</option>"
                )
                .join("") +
              "</select>"
            : "";
        return (
          '<div class="yl-cart-upsell-wrap">' +
          '<button type="button" class="yl-cart-upsell-item' +
          (slot.added ? " is-added" : "") +
          '" data-upsell-add="' +
          escapeHtml(p.id) +
          '"' +
          (chosen ? ' data-upsell-variant="' + escapeHtml(chosen.label) + '"' : "") +
          /* aria-disabled, not disabled: a disabled button cannot keep the
             focus it was given, and this one was just pressed. addUpsell()
             ignores it while it reads "Added". */
          (slot.added ? ' aria-disabled="true"' : "") +
          ">" +
          '<img src="' +
          escapeHtml(rootRelativeImage(p.image || "")) +
          '" alt="" width="40" height="40" loading="lazy">' +
          '<div class="yl-cart-upsell-info">' +
          '<span class="yl-cart-upsell-name">' +
          escapeHtml(p.name) +
          "</span>" +
          '<span class="yl-cart-upsell-add">' +
          (slot.added
            ? cartSvg("check", 12, "", 3) + " " + escapeHtml(tr("cart.upsellAdded", "Added"))
            : escapeHtml(tr("tpl.upsellAdd", { price: money(price) }, "+ Add " + money(price)))) +
          "</span>" +
          "</div>" +
          "</button>" +
          selectHtml +
          "</div>"
        );
      })
      .join("");
    return (
      '<div class="yl-cart-upsell">' +
      '<p class="yl-cart-upsell-title">' +
      cartSvg("star", 12, "yl-icon") +
      " You Might Also Like</p>" +
      '<div class="yl-cart-upsell-track">' +
      '<div class="yl-cart-upsell-list">' +
      cards +
      "</div>" +
      "</div>" +
      "</div>"
    );
  };

  var upsellCard = (id) => {
    return (
      [...(footEl?.querySelectorAll?.("[data-upsell-add]") || [])].find(
        (c) => c?.getAttribute?.("data-upsell-add") === id
      ) || null
    );
  };

  /* The "Added" cards give way to the next suggestions. Only the upsell row
     is replaced -- a full render() here, two seconds after the tap, would
     wipe whatever the shopper had started typing in a code box or the gift
     note in the meantime. */
  var releaseUpsellHold = () => {
    var held = state.upsellHold || {};
    state.upsellHold = null;
    clearTimeout(state.upsellHoldTimer);
    state.upsellHoldTimer = null;
    if (!footEl || !state.items.length) return;
    var row = footQuery(".yl-cart-upsell");
    if (!row?.parentNode || !document.createElement) return;
    var focusedId = document.activeElement?.getAttribute?.("data-upsell-add") || null;
    var focusedSlot =
      focusedId && held[focusedId] ? (state.upsellSlots || []).indexOf(focusedId) : -1;
    var html = upsellHTML();
    if (html) {
      var holder = document.createElement("div");
      holder.innerHTML = html;
      if (holder.firstChild) row.parentNode.replaceChild?.(holder.firstChild, row);
    } else {
      row.parentNode.removeChild?.(row);
    }
    state.upsellSwapAt = Date.now();
    if (focusedSlot !== -1) {
      var nextId = (state.upsellSlots || [])[focusedSlot];
      if (!focusQuietly(nextId ? upsellCard(nextId) : null)) {
        var heldLabel = isStr(held[focusedId]) ? held[focusedId] : "";
        restoreLineFocus(lineKey({ id: focusedId, variantLabel: heldLabel }), "inc");
      }
    }
  };

  var addUpsell = (id, chosenLabel) => {
    if (state.upsellHold?.[id]) return;
    if (state.upsellSwapAt && Date.now() - state.upsellSwapAt < 400) return;
    var p = getCartProductMap().get(id);
    if (!p) return;
    var opts = upsellOpts(p);
    var opt = opts ? pickUpsellOpt(opts, chosenLabel) : null;
    if (opts && !opt) return;
    var variantLabel = opt?.label || "";
    var beforeTop = upsellCard(p.id)?.getBoundingClientRect?.().top ?? null;
    state.items = addToList(
      state.items,
      makeCartLine({
        id: p.id,
        name: p.name,
        price: p.price,
        image: p.image,
        category: p.category,
        variantName: (opt && p.variants?.name) || "",
        variantLabel,
        variantDelta: opt?.priceDelta,
        maxQty: isNum(p.stock) && p.stock > 0 ? p.stock : null
      })
    );
    state.upsellHold = state.upsellHold || {};
    state.upsellHold[p.id] = variantLabel || true;
    clearTimeout(state.upsellHoldTimer);
    state.upsellHoldTimer = setTimeout(releaseUpsellHold, UPSELL_HOLD_MS);
    save();
    render();
    var afterTop = upsellCard(p.id)?.getBoundingClientRect?.().top;
    if (beforeTop !== null && drawer && isNum(afterTop)) {
      var shift = afterTop - beforeTop;
      if (Math.abs(shift) > 1) drawer.scrollTop += shift;
    }
    var newKey = lineKey({ id: p.id, variantLabel: variantLabel });
    focusQuietly(upsellCard(p.id));
    var tappedAt = Date.now();
    drawerTouchedAt = 0;
    setTimeout(() => {
      if (drawerTouchedAt <= tappedAt)
        revealInDrawer(lineControl(newKey, "remove")?.closest?.(".yl-cart-line"));
    }, UPSELL_REVEAL_MS);
    announceAdded(p.name);
    applyPendingPromo();
  };

  /* ---------------- Cart operations ---------------- */

  function checkBundleChoices(liveBundle, bundleVariants, strict) {
    if (!bundleMembersAvailable(liveBundle)) return null;
    var members = bundleVariantMembersFor(liveBundle);
    var picked = normalizeBundleVariants(bundleVariants) || {};
    if (
      members.some((m) => {
        var label = picked[m.productId];
        if (!label) return strict || !m.options.some((o) => o && !isOptionSoldOut(o));
        var chosenOpt = m.options.find((o) => o && o.label === label);
        return !chosenOpt || isOptionSoldOut(chosenOpt);
      })
    ) {
      return null;
    }
    return { picked, hasMembers: !!members.length };
  }

  var bundleAddBlocked = (item) => {
    var liveBundle = catalogBundle(item?.id);
    if (!liveBundle || checkBundleChoices(liveBundle, item.bundleVariants, false)) return false;
    var label = liveBundle.name || item.name || "This set";
    ensureDrawer();
    openDrawer();
    showNotice(
      tr(
        "tpl.cartSoldOut",
        { item: label },
        label + " is sold out, so it couldn't go in your cart."
      )
    );
    return true;
  };

  var addItemFromButton = (btn) => {
    var d = btn.dataset;
    var variantLabel = d.itemCustom1Value || "";
    var variantName = d.itemCustom1Name || "";
    var variantDelta = deltaForLabel(d.itemCustom1Options, variantLabel);
    var parsedMax = parseInt(d.itemMaxQuantity, 10);
    var startQty = startQtyFromAttr(d.itemQuantity);
    var item = {
      id: d.itemId,
      name: d.itemName,
      price: parseFloat(d.itemPrice) || 0,
      image: rootRelativeImage(d.itemImage),
      category: d.itemCategories || "",
      variantName: variantName,
      variantLabel: variantLabel,
      variantDelta: variantDelta,
      maxQty: !isNaN(parsedMax) && parsedMax > 0 ? parsedMax : null,
      qty: startQty
    };
    if (bundleAddBlocked(item)) return;
    if (d.itemId === GIFT_CARD_ID) {
      /* The amount IS the label. workers/checkout.js prices a gift card by
         parsing "Preset $NN" (resolveGiftCardAmountCents) and clamping it to
         the allowed range, so the cart must do the same: a custom $37 card
         used to sit in the drawer at the $10 base price -- its label was not
         one of the six preset options, so the option-delta lookup found
         nothing -- and then Stripe charged the real $37. */
      var presetAmount = /^Preset \$(\d+(?:\.\d{1,2})?)$/.exec(variantLabel.trim());
      if (presetAmount) {
        item.price = Math.min(
          GIFT_CARD_MAX_DOLLARS,
          Math.max(GIFT_CARD_MIN_DOLLARS, parseFloat(presetAmount[1]))
        );
        item.variantDelta = 0;
      }
      // Every gift-card add is its own line (see lineKey()); capture the
      // recipient/sender/message fields gift-card.js keeps in sync on the
      // button so they travel through to Stripe as metadata at checkout.
      item.lineId = newLineId();
      item.giftRecipientEmail = d.itemCustom2Value || "";
      item.giftSenderName = d.itemCustom3Value || "";
      item.giftMessage = d.itemCustom4Value || "";
      item.giftDeliverOn = d.itemCustom5Value || "";
      item.maxQty = 1; // 1 card per line item ensures recipient isolation
    }
    applyOptionStock(item);
    var before = lineQty(item);
    state.items = addToList(state.items, item);
    save();
    if (!openDrawer()) flashAdded(btn);
    if (!noteStockCap(item, startQty, before)) announceAdded(item.name);
    applyPendingPromo();
  };

  /* True when "+" can add nothing: the product's stock, counted across all
     of its lines, is in the cart. */

  var changeQty = (key, delta) => {
    var changed = null;
    for (var i = 0; i < state.items.length; i++) {
      if (lineKey(state.items[i]) === key) {
        var next = state.items[i].qty + delta;
        if (next < 1) {
          removeLine(key);
          return;
        }
        var room = roomFor(state.items, state.items[i], state.items[i].maxQty);
        // room 0 with a line already in the cart (stock dropped since it was
        // added): the line may shrink but never grow.
        state.items[i].qty = room === 0 ? Math.min(state.items[i].qty, next) : clampQty(next, room);
        changed = state.items[i];
        break;
      }
    }
    save();
    render();
    if (!changed) return;
    /* The list was just rebuilt: put focus back on the button that was
       pressed and say what it did. Before this, "+" answered a screen reader
       with silence and a keyboard with focus on <body>. */
    restoreLineFocus(key, delta > 0 ? "inc" : "dec");
    var total = money(cartTotals().estimatedTotal);
    announce(
      tr(
        "tpl.cartQtyAnnounce",
        { qty: changed.qty, total: total },
        "Quantity " + changed.qty + ", estimated total " + total
      )
    );
    if (delta > 0) applyPendingPromo();
  };

  var changeVariant = (key, nextLabel) => {
    var res = changeVariantInList(state.items, key, nextLabel);
    if (!res.changed) {
      render();
      return;
    }
    state.items = res.items;
    save();
    render();
    restoreLineFocus(res.key, "variant");
    var total = money(cartTotals().estimatedTotal);
    announce(
      tr(
        "tpl.cartVariantAnnounce",
        { item: res.item.name, variant: res.item.variantLabel, total: total },
        res.item.name + " updated to " + res.item.variantLabel + ", estimated total " + total
      )
    );
    applyPendingPromo();
  };

  var updateGiftField = (fn, key, val, act, fallback) => {
    var res = fn(state.items, key, val);
    if (!res.changed) return;
    state.items = res.items;
    save();
    clearCheckoutError();
    render();
    var v = res.item?.[act === "deliver-date" ? "giftDeliverOn" : "giftRecipientEmail"] || "";
    restoreLineFocus(key, act === "deliver-date" ? v && act : act);
    announce(v || fallback);
  };
  var setGiftDeliverOn = (key, nextDate) =>
    updateGiftField(setGiftDeliverInList, key, nextDate, "deliver-date", "Send now");
  var setGiftRecipientEmail = (key, nextEmail) =>
    updateGiftField(
      setGiftRecipientInList,
      key,
      nextEmail,
      "recipient-email",
      tr("gift.cartRecipientCleared", "Recipient cleared")
    );

  var saveForLater = (key) => {
    var idx = findLineIndex(state.items, key);
    var item = idx !== -1 ? state.items[idx] : null;
    var id = item && item.id;
    if (!id) return;
    if (root.YL_WISHLIST?.add) {
      root.YL_WISHLIST.add(id, item.variantLabel || "");
    } else {
      try {
        var list = JSON.parse(localStorage.getItem("yl-wishlist") || "[]");
        if (!isArr(list)) list = [];
        if (!list.includes(id)) {
          list.push(id);
          localStorage.setItem("yl-wishlist", JSON.stringify(list));
        }
      } catch {
        /* storage unavailable */
      }
    }
    removeLine(key, true);
  };

  /* How long a removed line can be brought back. The notice's clock is
     restarted, not run out, while someone is on it (see armUndoTimer). */
  var UNDO_MS = 8000;
  var UNDO_RECHECK_MS = 3000;

  var undoNoticeHTML = () => {
    var name = state.undoItem?.item?.name || "item";
    var saved = !!state.undoItem?.saved;
    /* role="status": the notice is a message, and without a role it was a
       bare paragraph assistive tech had no reason to mention. The button is
       a real 44px control (cart.css); it was the browser's default grey
       48x21 chip. */
    return (
      '<p class="yl-cart-storage-notice yl-cart-undo-notice" role="status">' +
      '<span class="yl-cart-undo-text">' +
      escapeHtml(
        saved
          ? tr("tpl.cartSaved", { item: name }, "Saved " + name + " for later.")
          : tr("tpl.cartRemoved", { item: name }, "Removed " + name + ".")
      ) +
      "</span> " +
      '<button type="button" class="yl-cart-undo-btn" data-cart-action="undo">' +
      escapeHtml(tr("cart.undo", "Undo")) +
      "</button></p>"
    );
  };

  /* The Undo notice used to vanish eight seconds after the removal no matter
     what: a keyboard user who had tabbed to Undo, or a thumb hovering over
     it, watched it disappear mid-reach. It now leaves only when nobody is on
     it -- not focused, not hovered -- and checks again shortly if someone is. */
  var armUndoTimer = (ms) => {
    clearTimeout(state.undoTimer);
    state.undoTimer = setTimeout(() => {
      var notice = footQuery(".yl-cart-undo-notice");
      var active = document.activeElement;
      var inUse = false;
      if (notice) {
        try {
          inUse = !!(active && notice.contains?.(active)) || !!notice.matches?.(":hover");
        } catch {
          inUse = false;
        }
      }
      if (inUse) {
        armUndoTimer(UNDO_RECHECK_MS);
        return;
      }
      state.undoItem = null;
      state.undoTimer = null;
      // Remove only the undo banner instead of re-rendering footEl so
      // in-progress gift note / promo / gift-card typing is never wiped.
      if (notice && notice.parentNode) notice.parentNode.removeChild(notice);
      syncDockHeight();
    }, ms);
  };

  var removeLine = (key, saved) => {
    var idx = findLineIndex(state.items, key);
    var removed = idx !== -1 ? state.items[idx] : null;
    if (removed) {
      state.undoItem = { item: removed, index: idx, saved: !!saved };
      armUndoTimer(UNDO_MS);
    }
    state.items = state.items.filter((it) => lineKey(it) !== key);
    if (!state.items.length) {
      state.isPickup = false;
      state.pickupMarket = "";
      state.isGiftOrder = false;
      state.giftMessage = "";
      state.giftWrap = false;
      state.hidePrices = true;
    }
    save();
    render();
    if (!removed) return;
    restoreFooterFocus(".yl-cart-undo-btn");
    var name = removed.name || "Item";
    announce(
      saved
        ? tr(
            "tpl.cartSavedAnnounce",
            { item: name },
            "Saved " + name + " for later. Undo available"
          )
        : tr("tpl.cartRemovedAnnounce", { item: name }, "Removed " + name + ". Undo available")
    );
    if (removed.id === GIFT_CARD_ID) applyPendingPromo();
  };

  var undoRemove = () => {
    if (!state.undoItem) return;
    var entry = state.undoItem;
    state.undoItem = null;
    clearTimeout(state.undoTimer);
    state.undoTimer = null;
    var entryKey = lineKey(entry.item);
    var exists = state.items.some((it) => lineKey(it) === entryKey);
    /* Another size added since may hold the units this line had. */
    var asked = entry.item.qty;
    var before = lineQty(entry.item);
    var room = roomFor(state.items, entry.item, entry.item.maxQty);
    if (exists) {
      state.items = addToList(state.items, entry.item);
    } else if (room !== 0) {
      entry.item.qty = clampQty(asked, room);
      state.items.splice(Math.min(entry.index, state.items.length), 0, entry.item);
    }
    save();
    render();
    if (noteStockCap(entry.item, asked, before)) return;
    /* Undo has gone with its notice; focus lands on the line it restored. */
    restoreLineFocus(entryKey, "remove");
    revealInDrawer(lineControl(entryKey, "remove")?.closest?.(".yl-cart-line"));
    announce(entry.item.name + " put back in your cart");
    applyPendingPromo();
  };

  /* One checkout request at a time, ever. The old guard was the button's own
     disabled attribute, which every re-render threw away: a storage event or
     a quantity change mid-request handed back an enabled button, and a second
     click created a second Stripe session (two holds on the same card, two
     order emails). The flag lives out here instead, where nothing can
     re-render it away, and render() reads it back. */
  var checkoutInFlight = false;
  /* What the Checkout button is waiting on. "starting": the Worker has been
     asked for a session and has not answered -- the button said
     "Redirecting…" for all of that, including the twenty seconds a hung
     Worker takes to time out, when nothing was being redirected anywhere.
     "redirecting": a Stripe URL exists and the browser has been sent to it. */
  var checkoutPhase = "";
  var redirectGuardTimer = null;
  var activeBuyNowRestore = null;
  /* If the page is somehow still here this long after being sent to Stripe
     (the navigation was stopped, or blocked), give the button back. */
  var REDIRECT_GUARD_MS = 10000;
  var CHECKOUT_TIMEOUT_MS = 20000;
  var genericCheckoutError = () =>
    tr(
      "cart.checkoutUnavailable",
      "Sorry, checkout isn't available right now. Please try again in a moment."
    );

  var checkoutButtonLabel = () => {
    if (checkoutPhase === "redirecting") return tr("cart.redirecting", "Redirecting…");
    if (checkoutInFlight) return tr("cart.startingCheckout", "Starting checkout…");
    return "Checkout";
  };

  /* The button's state belongs to the request, not to whichever render last
     drew it; this is the one place that writes it. */
  var syncCheckoutButton = () => {
    var btn = footQuery(".yl-cart-checkout");
    if (!btn) return;
    btn.disabled = checkoutInFlight || checkoutPhase === "redirecting";
    btn.textContent = checkoutButtonLabel();
  };

  var clearRedirectGuard = () => {
    clearTimeout(redirectGuardTimer);
    redirectGuardTimer = null;
  };

  /* The browser has been pointed at Stripe. The button stays disabled and
     says so until the page is gone -- or comes back: see resetCheckoutUi(). */
  var markRedirecting = (onReset) => {
    checkoutPhase = "redirecting";
    activeBuyNowRestore = isFn(onReset) ? onReset : null;
    syncCheckoutButton();
    clearRedirectGuard();
    redirectGuardTimer = setTimeout(resetCheckoutUi, REDIRECT_GUARD_MS);
    /* Not a reason to keep a Node test process alive. */
    redirectGuardTimer?.unref?.();
  };

  /* Back from Stripe. A page restored from the back/forward cache is the
     SAME document, frozen as it was left: Checkout disabled, reading
     "Redirecting…", with no request left to ever re-enable it. A shopper who
     pressed Back to change one thing had a cart they could not check out
     (P0, 2026-12 rendered audit). */
  var resetCheckoutUi = () => {
    clearRedirectGuard();
    checkoutPhase = "";
    var restore = activeBuyNowRestore;
    activeBuyNowRestore = null;
    if (restore) restore();
    syncCheckoutButton();
  };

  var modLoads = {};
  var loadModule = (name, globalName) => {
    if (root[globalName]) return Promise.resolve(root[globalName]);
    var mod = cjsReq("./" + name + ".js");
    if (mod) return Promise.resolve(mod);
    return (modLoads[name] =
      modLoads[name] ||
      new Promise((resolve, reject) => {
        var s = document.createElement("script");
        s.src = "/assets/js/" + name + ".js";
        s.onload = () => {
          if (root[globalName]) resolve(root[globalName]);
          else {
            modLoads[name] = null;
            reject(new Error("Unavailable"));
          }
        };
        s.onerror = (e) => {
          modLoads[name] = null;
          reject(e);
        };
        document.head.appendChild(s);
      }));
  };

  var lastExpressCtx = null;

  var giftPayloadOpts = () => ({
    giftWrap: !!(state.giftWrap && giftWrapConfig()),
    hidePrices: state.hidePrices !== false
  });

  var buildCartCheckoutBody = (includePickup) => {
    var ships = state.items.some((it) => !shipsNothing(it));
    var fg = ships ? freeGiftFor(physicalSubtotal(state.items)) : null;
    var fgSel = selectedFreeGiftOption(fg);
    var fgPrefs = fg
      ? state.declineFreeGift
        ? { optOut: true }
        : fgSel && { id: fgSel.id }
      : null;
    var body = toCheckoutPayload(
      state.items,
      includePickup && state.isPickup && ships ? state.pickupMarket : null,
      state.appliedGiftCards.length && !buyingGiftCard()
        ? state.appliedGiftCards.map((c) => c.code)
        : null,
      state.isGiftOrder && ships,
      state.giftMessage,
      promoCodeToSend(),
      state.isGiftOrder && ships ? giftPayloadOpts() : null,
      fgPrefs
    );
    var earlier = recentCheckoutSessions().map((e) => e.id);
    if (earlier.length && state.items.some((it) => it && it.id !== GIFT_CARD_ID)) {
      body.priorSessions = earlier;
      var earlierTokens = recentCheckoutSessionTokens();
      if (earlierTokens) body.priorSessionTokens = earlierTokens;
    }
    return body;
  };

  var buyNowCtx = (checkoutItems, settle) => {
    return {
      state,
      settle,
      render,
      save,
      lineKey,
      catalogProduct: catalogEntry,
      checkoutItems,
      giftCardConflict: GIFT_CARD_CONFLICT,
      promoReasonClass,
      isFatalPromoReason,
      promoCopy,
      restoreCheckoutFocus: () => {
        if (drawerIsOpen && document.activeElement === document.body) {
          restoreFooterFocus(".yl-cart-checkout");
        }
      },
      setInFlight: (v) => {
        checkoutInFlight = !!v;
      },
      clearRedirectGuard,
      markRedirecting,
      clearRestore: (fn) => {
        if (activeBuyNowRestore === fn) activeBuyNowRestore = null;
      },
      startQtyFromAttr,
      buildBuyNowPayload: (item, opts) => {
        var o = opts || {};
        var merged = {
          giftCardCodes: state.appliedGiftCards.length
            ? state.appliedGiftCards.map((c) => c.code)
            : null,
          discountCode: promoCodeToSend(),
          priorSessions: recentCheckoutSessions().map((e) => e.id),
          priorSessionTokens: recentCheckoutSessionTokens(),
          ...o
        };
        if (o.includePickup === false) merged.pickupMarket = null;
        return buildBuyNowPayload(item, merged);
      },
      computeSubtotalCents: (item) => {
        if (!item?.id) return 0;
        var qty = Math.max(1, Number(item.qty) || 1);
        var entry = catalogEntry(item.id);
        if (!entry) return Math.round((Number(item.unitPrice) || 0) * 100) * qty;
        var variantLabel = item.variantLabel || item.variant || "";
        var delta = 0;
        if (variantLabel && isArr(entry.variants?.options)) {
          var vOpt = entry.variants.options.find((opt) => opt && opt.label === variantLabel);
          if (vOpt) delta = Number(vOpt.priceDelta) || 0;
        }
        return Math.round(
          subtotal([
            {
              id: entry.id,
              price: Number(entry.price) || 0,
              variantLabel: variantLabel,
              variantDelta: delta,
              category: entry.category || "",
              qty: qty
            }
          ]) * 100
        );
      },
      computeNetAmountCents: (item, sub, ship, noPromo) => {
        if (item?.id === GIFT_CARD_ID) return sub + ship;
        var p =
          !noPromo && siteConf().enablePromoCodes !== false && state.appliedPromo
            ? Math.round(promoDiscountFor(state.appliedPromo, sub / 100) * 100)
            : 0;
        var due = Math.max(0, sub - p) + ship;
        var gc = Math.min(due, gcBalanceCents());
        if (due - gc > 0 && due - gc < 50) gc = Math.max(0, due - 50);
        return Math.max(0, due - gc);
      },
      getPromoKey: () =>
        (state.appliedPromo
          ? state.appliedPromo.code + ":" + (state.appliedPromo.minimumAmountCents || 0)
          : "") +
        "|" +
        pendingPromo(),
      addItem,
      confirmPromo: (b, r, it, fn) =>
        root.YL_PROMO_BANNER?.showPdpConfirm?.(b, r, {
          ctx: buyNowCtx(),
          item: it,
          onConfirm: fn
        }),
      resolvePdpPromo: resolvePdpPromo,
      rememberCheckoutSession: rememberCheckoutSession,
      getStripePublishableKey: getStripePublishableKey,
      postCheckout: (b) => postJson(CHECKOUT_URL, b, CHECKOUT_TIMEOUT_MS),
      loadModule: loadModule,
      closeDrawer: closeDrawer,
      serverErrorCopy: serverErrorCopy,
      genericCheckoutError: genericCheckoutError,
      trackCheckoutFailed: trackCheckoutFailed,
      showCheckoutError: showCheckoutError,
      announce: announce,
      tr: tr,
      track: track
    };
  };

  var trackCheckoutFailed = (err) => {
    track("Checkout Failed", { reason: checkoutFailureReason(err) });
  };

  var syncCartExpressCheckout = () => {
    var pk = getStripePublishableKey();
    var ex = root.YL_EXPRESS_CHECKOUT;
    ex?.syncPdp?.();
    if (invalidGiftDeliver(state.items) || invalidGiftRecipient(state.items)) {
      if (ex && typeof ex.unmount === "function") ex.unmount("cart");
      if (ex && typeof ex.unmountCart === "function") ex.unmountCart();
      return;
    }
    if (!lastExpressCtx || (!pk && !ex)) return;
    var go = (m) => {
      m.syncCart(
        lastExpressCtx,
        pk,
        drawerIsOpen,
        state,
        physicalSubtotal,
        freeShipThreshold,
        buildCartCheckoutBody,
        showCheckoutError,
        syncDockHeight,
        buyNowCtx
      );
    };
    if (!pk || !drawerIsOpen || Math.round((Number(lastExpressCtx.totalDue) || 0) * 100) < 50) {
      if (ex) go(ex);
      return;
    }
    loadModule("express-checkout", "YL_EXPRESS_CHECKOUT")
      .then(go)
      .catch(() => {});
  };

  var initPdpExpressCheckout = () => {
    var pk = getStripePublishableKey();
    if (!pk || !document.getElementById?.("pdpExpressCheckout")) {
      return;
    }
    Promise.all([
      loadModule("express-checkout", "YL_EXPRESS_CHECKOUT"),
      loadModule("buy-now", "YL_BUY_NOW")
    ])
      .then((m) => {
        m[0].initPdp(pk, Math.round(freeShipThreshold() * 100), m[1], buyNowCtx());
      })
      .catch(() => {});
  };

  var checkout = () => {
    if (!state.items.length) return;
    if (checkoutInFlight || checkoutPhase === "redirecting") return;
    var badGift = invalidGiftDeliver(state.items) || invalidGiftRecipient(state.items);
    if (badGift) {
      render();
      showCheckoutError(badGift.error);
      var badAct = invalidGiftDeliver(state.items) ? "deliver-date" : "recipient-email";
      var badIn = lineControl(badGift.key, badAct);
      revealInDrawer(badIn);
      focusQuietly(badIn);
      return;
    }
    checkoutInFlight = true;
    checkoutPhase = "starting";
    clearRedirectGuard();
    syncCheckoutButton();
    clearCheckoutError();

    var stripePk = getStripePublishableKey();
    var checkoutBody = buildCartCheckoutBody(true);
    if (stripePk) checkoutBody.uiMode = "embedded";

    track("Checkout Start", {
      itemCount: totalCount(state.items),
      subtotalCents: Math.round(subtotal(state.items) * 100),
      isPickup: !!state.isPickup
    });

    var settle = () => {
      checkoutInFlight = false;
      checkoutPhase = "";
    };

    var postPromise = postJson(CHECKOUT_URL, checkoutBody, CHECKOUT_TIMEOUT_MS);
    /* Prevent unhandled rejection if postPromise rejects before buy-now.js loads. */
    postPromise.catch(() => {});

    var ctx = buyNowCtx(checkoutBody.items, settle);

    loadModule("buy-now", "YL_BUY_NOW")
      .then((bn) => bn.finishCartCheckout(postPromise, stripePk, ctx))
      .catch(() => {
        settle();
        render();
        showCheckoutError(genericCheckoutError());
      });
  };

  /** Maps a checkout rejection onto a small, fixed set of reason labels. */
  function checkoutFailureReason(err) {
    if (!err) return "unknown";
    if (err.name === "AbortError") return "timeout";
    if (err.clearGiftCard) return "gift-card";
    if (err.promoReason) return "promo-code";
    if (err.unavailable || err.shortened) return "unavailable";
    var status = err.checkoutStatus;
    if (!isNum(status) || status === 0) return "network";
    if (status >= 500) return "server-error";
    return (
      { 200: "no-session-url", 400: "rejected", 429: "rate-limited" }[status] || "http-" + status
    );
  }

  /* One guarded door for every analytics call in this file. window.plausible is
     the Umami adapter main.js installs; it is absent under file://, absent for
     anyone running a tracker blocker, and absent if main.js itself failed to
     load. None of those may throw, and none of them may delay the money path --
     every call site below is fire-and-forget. */
  var track = (name, props) => {
    try {
      if (isFn(root.plausible)) {
        root.plausible(name, props ? { props: props } : undefined);
      }
    } catch {
      /* analytics is best-effort */
    }
  };

  var clear = () => {
    Object.assign(state, defaultState());
    save();
    render();
  };

  /* ---------------- Badges + helpers ---------------- */

  var updateBadges = () => {
    var count = totalCount(state.items);
    var badges = document.querySelectorAll(".cart-toggle .badge, [data-cart-count]");
    badges.forEach((b) => {
      b.textContent = count > 0 ? String(count) : "";
    });
    var toggles = document.querySelectorAll(".cart-toggle");
    var lang = root.YL_TRANSLATOR?.getCurrentLanguage?.() || "en";
    toggles.forEach((t) => {
      var enBase = t.getAttribute("data-base-aria-label");
      if (!enBase) {
        enBase = t.getAttribute("aria-label") || "View your cart";
        t.setAttribute("data-base-aria-label", enBase);
      }
      var base =
        lang && lang !== "en" && root.YL_TRANSLATOR?.t
          ? root.YL_TRANSLATOR.t("nav.viewCart", enBase)
          : enBase;
      if (lang && lang !== "en") {
        t.setAttribute("data-yl-localized", lang);
        delete t.__ylOriginalAriaLabel;
      } else {
        t.removeAttribute("data-yl-localized");
        delete t.__ylOriginalAriaLabel;
      }
      t.setAttribute("aria-label", count > 0 ? base + ", " + count : base);
    });
  };

  var announce = (msg) => {
    if (liveEl) liveEl.textContent = msg;
  };

  /* "{item} added to cart" -- the item name in the middle means no single
     English phrase matches every product's version of this announcement, so
     it needs the template mechanism (tpl.itemAddedToCart; see
     translator.js's file header) rather than a plain dictionary entry.
     window.YL_T fills it in for whatever language is active right now, and
     falls back to plain English concatenation when translator.js has not
     loaded (this file's own unit tests run without a DOM at all). */
  /* Says so when an add was cut short by the shelf (see roomFor): without
     it the drawer opens on an unchanged quantity and a screen reader hears
     "added to cart". Returns true when it spoke. */
  var noteStockCap = (line, asked, before) => {
    var text = stockCapText(line, asked, before);
    if (text) showNotice(text);
    return !!text;
  };

  /* On screen and to a screen reader, until the cart next changes. */
  var showNotice = (text, spec) => {
    state.storageNotice = text;
    state.noticeSpec = spec || null;
    render();
    announce(text);
  };

  /* How many of exactly this line the cart holds. */
  var lineQty = (line) => {
    var key = lineKey(line);
    var found = state.items.filter((it) => lineKey(it) === key)[0];
    return found ? found.qty : 0;
  };

  /* Why `line` went up by less than `asked` from `before`, or "" if it did
     not. Stock can be held by the line itself, by the product's other sizes,
     or inside a gift set or box. */
  var stockCapText = (line, asked, before) => {
    if (line.id === GIFT_CARD_ID) return "";
    var now = lineQty(line);
    if (now - before >= asked) return "";
    var room = roomFor(state.items, line, line.maxQty);
    if (room === null || now < room) return "";
    var what = line.name || "this";
    if (line.stockKey && line.variantLabel) what += " (" + line.variantLabel + ")";
    if (line.stockKey && line.maxQty === 0) {
      return tr(
        "tpl.cartSoldOut",
        { item: what },
        what + " is sold out, so it couldn't go in your cart."
      );
    }
    if (line.maxQty > 0 && unitsOf(state.items, line) >= line.maxQty) {
      return tr(
        "tpl.cartAllInCart",
        { count: line.maxQty, item: what },
        "Only " + line.maxQty + " of " + what + " left, and they're in your cart."
      );
    }
    return tr(
      "tpl.cartNoRoom",
      { item: what },
      "There isn't enough left to add more of " + what + " to this cart."
    );
  };

  /* Units in the cart drawing on the same shelf as `item`: the product's, or
     the one size's where sizes are counted apart (stockKeyOf). */
  var unitsOf = (list, item) => {
    var shelf = stockKeyOf(item);
    return list.reduce(
      (sum, it) => (it && stockKeyOf(it) === shelf ? sum + (parseInt(it.qty, 10) || 0) : sum),
      0
    );
  };

  var announceAdded = (name) => {
    var label = name || "Item";
    announce(tr("tpl.itemAddedToCart", { item: label }, label + " added to cart"));
  };

  var showCheckoutError = (msg) => {
    if (!footEl) return;
    var existing = footQuery(".yl-cart-error");
    if (!existing) {
      existing = document.createElement("p");
      existing.className = "yl-cart-error";
      existing.setAttribute("role", "alert");
      /* In the dock, directly ABOVE Checkout: the refusal belongs where the
         click was, and the dock is the one part of the footer always on
         screen. Above, not below -- the dock is anchored to the bottom of
         the drawer, so anything added under the button pushed the button up
         and out from under the finger; a slot above it grows into the
         scrolling area instead and Checkout stays exactly where it was. */
      var slot = footQuery(".yl-cart-error-slot");
      var dock = footQuery(".yl-cart-foot-dock");
      (slot?.appendChild ? slot : dock?.appendChild ? dock : footEl).appendChild(existing);
    }
    existing.textContent = msg;
    syncDockHeight();
    /* Unpinned (see syncDockHeight), the dock can be below the fold: bring
       the refusal to the shopper rather than leave the tap unanswered. */
    if (drawer?.hasAttribute?.("data-yl-dock-tall")) {
      existing.scrollIntoView?.({ block: "nearest" });
    }
  };

  var clearCheckoutError = () => {
    var existing = footQuery(".yl-cart-error");
    if (!existing) return;
    existing.textContent = "";
    existing.parentNode?.removeChild?.(existing);
    syncDockHeight();
  };

  /* ---------------- Public add methods ---------------- */

  var addItem = (item) => {
    if (!item || !item.id || bundleAddBlocked(item)) return;
    ensureDrawer();
    var line = makeCartLine(item);
    var askedQty = line.qty;
    applyOptionStock(line);
    var before = lineQty(line);
    state.items = addToList(state.items, line);
    save();
    if (!openDrawer()) flashAdded();
    if (!noteStockCap(line, askedQty, before)) announceAdded(item.name);
    applyPendingPromo();
  };

  var addItems = (itemsArray) => {
    if (!isArr(itemsArray) || !itemsArray.length) return;
    ensureDrawer();
    var capped = [];
    itemsArray.forEach((item) => {
      if (!item || !item.id || bundleAddBlocked(item)) return;
      var line = makeCartLine(item);
      applyOptionStock(line);
      var asked = line.qty;
      var before = lineQty(line);
      state.items = addToList(state.items, line);
      var short = stockCapText(line, asked, before);
      if (short) capped.push(short);
    });
    save();
    if (!openDrawer()) flashAdded();
    if (capped.length) showNotice(capped.join(" "));
    else announce(itemsArray.length + " items added to cart");
    applyPendingPromo();
  };

  /* ---------------- Promo codes (drawer) ---------------- */

  var PROMO_UNAVAILABLE = "Codes can't be checked right now. Try again in a moment.";

  /* The sentence for a Worker reason, in the shopper's language. The Worker
     sends its own English in `error`; the dictionary entry for the reason is
     preferred so the sentence translates, and the Worker's text is the
     fallback for a reason this build does not know. */
  var PROMO_COPY_MAP = {
    unknown: ["cart.promoUnknown", "That code isn't valid."],
    expired: ["cart.promoExpired", "That code has expired or has already been used."],
    not_applicable: [
      "cart.promoNotApplicable",
      "That code doesn't apply to anything in this cart."
    ],
    malformed: ["cart.promoMalformed", "Codes are letters and numbers only, up to 40 characters."],
    gift_card: [
      "cart.promoLooksLikeGiftCard",
      "That looks like a gift card. Enter it in the gift card box instead."
    ],
    disabled: ["cart.promoDisabled", "Promo codes aren't available right now."],
    rate_limited: ["cart.promoThrottled", GIFT_CARD_THROTTLED],
    rejected: ["cart.promoRejected", "That code couldn't be applied to this order."]
  };

  var promoCopy = (reason, verdict) => {
    var fallback = verdict && isStr(verdict.error) ? verdict.error : "";
    if (reason === "minimum_not_met") {
      var minCents = verdict && Number(verdict.minimumAmountCents);
      var amount = minCents > 0 ? money(minCents / 100) : "";
      return tr(
        "tpl.promoMinimum",
        { amount: amount },
        fallback || "This code needs a subtotal of at least " + amount + "."
      );
    }
    if (reason === "gift_card_purchase") return promoGiftCardPurchaseNotice();
    if (reason === "cart_invalid") {
      return fallback || tr("cart.promoUnavailable", PROMO_UNAVAILABLE);
    }
    var pair = PROMO_COPY_MAP[reason];
    return pair
      ? tr(pair[0], fallback || pair[1])
      : tr("cart.promoUnavailable", fallback || PROMO_UNAVAILABLE);
  };
  /* Codes never discount the shop's own gift cards (workers/routes/promo-
     preview.js explains the arbitrage). Not CMS-editable: it states a rule
     the Worker enforces, not a preference. */
  var promoGiftCardPurchaseNotice = () => {
    return tr(
      "cart.promoGiftCardPurchase",
      "Codes can't be used to buy gift cards. Take the gift card out of the cart to use one."
    );
  };
  /* True while the cart holds the gift-card product: a code stays idle
     exactly as it does behind an applied card. */
  var buyingGiftCard = () => {
    return state.items.some((it) => it && String(it.id) === GIFT_CARD_ID);
  };

  var promoCodeToSend = () => {
    return siteConf().enablePromoCodes === false || !state.appliedPromo || buyingGiftCard()
      ? null
      : state.appliedPromo.code;
  };

  var promoSectionHTML = (siteCfg, promoDiscount, codeFormHTML) => {
    var prompt = utils.promoCodePromptFor
      ? utils.promoCodePromptFor(siteCfg)
      : isStr(siteCfg.promoCodePrompt) && siteCfg.promoCodePrompt.trim()
        ? siteCfg.promoCodePrompt.trim()
        : "Add promo code";
    var tagIcon = cartSvg("tag", 14);
    var promo = state.appliedPromo;
    var staged = !promo ? pendingPromo() : "";
    var buyingCard = buyingGiftCard();
    var html = '<div class="yl-cart-giftcard-wrap yl-cart-promo-wrap">';
    if (promo || staged) {
      var pb = root.YL_PROMO_BANNER;
      var minCents = promo ? promo.minimumAmountCents : pb ? pb.pendingMin() : 0;
      var detail = buyingCard
        ? promoGiftCardPurchaseNotice()
        : !promo
          ? pb
            ? pb.stagedDetail(minCents, Math.round(subtotal(state.items) * 100), tr)
            : ""
          : minCents > 0 && !(promoDiscount > 0)
            ? tr(
                "tpl.promoMinimum",
                { amount: money(minCents / 100) },
                "This code needs a subtotal of at least " + money(minCents / 100) + "."
              )
            : (promo.kind === "percent"
                ? tr(
                    "tpl.promoPercentOff",
                    { percent: promo.percentOff },
                    promo.percentOff + "% off"
                  )
                : tr(
                    "tpl.promoAmountOff",
                    { amount: money(promo.amountOffCents / 100) },
                    money(promo.amountOffCents / 100) + " off"
                  )) +
              (promo.firstTimeOnly ? " · " + tr("cart.promoFirstOrder", "first order only") : "");
      html += appliedBannerHTML(
        " yl-cart-promo-applied" + (buyingCard || !promo ? " yl-cart-promo-idle" : ""),
        "tag",
        promo ? promo.code : staged,
        buyingCard || !promo ? " yl-cart-promo-notice" : " yl-cart-promo-terms",
        escapeHtml(detail),
        "",
        " yl-cart-promo-remove",
        "",
        escapeHtml(tr("cart.promoRemove", "Remove promo code")),
        escapeHtml(tr("cart.remove", "Remove"))
      );
    } else {
      var ph = escapeHtml(tr("cart.promoPlaceholder", "Promo code"));
      html +=
        '<button type="button" class="yl-cart-giftcard-toggle yl-cart-promo-toggle" aria-expanded="' +
        (state.promoOpen ? "true" : "false") +
        '">' +
        tagIcon +
        " " +
        escapeHtml(prompt) +
        "</button>" +
        codeFormHTML(
          state.promoOpen,
          true,
          ph,
          48,
          ph,
          state.promoDraft,
          state.promoError,
          state.promoLoading,
          buyingCard
            ? '<div class="yl-cart-promo-hint">' +
                escapeHtml(promoGiftCardPurchaseNotice()) +
                "</div>"
            : ""
        );
    }
    return html + "</div>";
  };

  var bindPromoControls = () => {
    if (!footEl) return;
    var toggle = footQuery(".yl-cart-promo-toggle");
    if (toggle) {
      toggle.addEventListener("click", () => {
        state.promoOpen = !state.promoOpen;
        state.promoError = "";
        render();
        restoreFooterFocus(state.promoOpen ? ".yl-cart-promo-input" : ".yl-cart-promo-toggle");
      });
    }
    var applyBtn = footQuery(".yl-cart-promo-btn");
    var input = footQuery(".yl-cart-promo-input");
    var doApplyPromo = () => {
      if (!input) return;
      state.promoDraft = String(input.value || "");
      var code = state.promoDraft.trim() ? normalizePromoCode(state.promoDraft) : null;
      if (!code) {
        if (code === "") track("Promo Code Rejected", { reason: "malformed" });
        state.promoError =
          code === ""
            ? promoCopy("malformed")
            : tr("cart.promoEnterCode", "Please enter a promo code.");
        render();
        return restoreFooterFocus(".yl-cart-promo-input");
      }
      state.promoLoading = true;
      state.promoError = "";
      pendingPromo("");
      render();
      restoreFooterFocus(".yl-cart-promo-input");
      runPromo(
        (pb, c) => pb.applyFromDrawer(code, c),
        () => {
          state.promoLoading = false;
          state.promoError = promoCopy("unavailable");
          render();
          restoreFooterFocus(".yl-cart-promo-input");
        }
      );
    };
    bindCodeInput(input, applyBtn, "promoDraft", doApplyPromo);
    var removeBtn = footQuery(".yl-cart-promo-remove");
    if (removeBtn) removeBtn.addEventListener("click", () => removePromo(true));
  };

  var removePromo = (focusToggle) => {
    state.appliedPromo = null;
    state.promoOpen = false;
    state.promoError = "";
    state.promoDraft = "";
    promoCartSig = null;
    pendingPromo("");
    save();
    render();
    if (focusToggle) restoreFooterFocus(".yl-cart-promo-toggle");
    announce(tr("cart.promoRemoved", "Promo code removed"));
  };

  /* The id of the footer control that has focus, when it has one. A late
     answer re-renders the footer; the shopper may be typing in another box
     by then, and the re-render must hand that box its focus back. */
  var focusedFooterId = () => {
    var active = document.activeElement;
    if (!active || !footEl || typeof footEl.contains !== "function") return "";
    return footEl.contains(active) && /^[A-Za-z][\w-]*$/.test(active.id || "") ? active.id : "";
  };

  /* Attach a Worker verdict to the cart. False (nothing changes) unless the
     verdict is a valid one; the caller says why. Public on YLCart so a
     welcome or birthday page can hand its freshly minted code straight to
     the drawer. */
  var applyPromoCode = (verdict) => {
    var normalized = normalizeAppliedPromo(verdict);
    if (!normalized) return false;
    pendingPromo("");
    state.appliedPromo = normalized;
    state.promoOpen = false;
    state.promoError = "";
    state.promoDraft = "";
    promoCartSig = cartSignature(state.items);
    save();
    render();
    var t = cartTotals();
    var off = money(promoDiscountFor(normalized, t.subtotal + (t.giftWrapCost || 0)));
    announce(
      tr(
        "tpl.promoApplied",
        { code: normalized.code, amount: off },
        "Promo code " + normalized.code + " applied (" + off + " off)"
      )
    );
    /* No properties: the code itself is the owner's marketing, and which one
       was used is Stripe's report to make. That a code was applied is the
       thing worth counting. */
    track("Promo Code Applied");
    return true;
  };

  /* Re-check the code with the Worker once the cart has stopped changing.
     The estimate shown in the meantime is promoDiscountFor's, from the
     code's own terms, so the number is right before the request and the
     request only confirms (or, past a minimum or an expiry, withdraws) it. */
  var promoCartSig = null;
  var promoRevalidateTimer = null;
  var cartSignature = (items) => {
    return (
      (items || [])
        .map((it) =>
          [it.id, it.variantLabel || "", it.qty, (it.boxProductIds || []).join("+")].join(":")
        )
        .join("|") + (state.isGiftOrder && state.giftWrap ? "|gw" : "")
    );
  };
  var schedulePromoRevalidate = () => {
    var sig = cartSignature(state.items);
    if (promoCartSig === null) {
      promoCartSig = sig;
      return;
    }
    if (sig === promoCartSig) return;
    promoCartSig = sig;
    clearTimeout(promoRevalidateTimer);
    promoRevalidateTimer = setTimeout(revalidatePromo, PROMO_REVALIDATE_MS);
  };
  var revalidatePromo = () => {
    promoRevalidateTimer = null;
    if (state.appliedPromo && !buyingGiftCard() && state.items.length) {
      runPromo((pb, c) => pb.revalidate(c));
    }
  };

  /* The one supported way to attach a gift card to the cart. gift-card.js
     used to write yl_applied_gift_card straight into localStorage and hope
     the drawer picked it up: it stored the whole balance response, it wrote
     an unvalidated shape, and in the same tab nothing re-read storage, so the
     card only appeared after a reload. */
  var applyGiftCard = (gc) => {
    var normalized = normalizeGiftCard(gc);
    if (!normalized) return false;
    var idx = state.appliedGiftCards.findIndex((c) => c.code === normalized.code);
    if (idx !== -1) state.appliedGiftCards[idx] = normalized;
    else if (state.appliedGiftCards.length >= MAX_GIFT_CARDS) return false;
    else state.appliedGiftCards.push(normalized);
    state.giftCardOpen = false;
    state.giftCardError = "";
    save();
    render();
    announce(
      "Gift card " + normalized.code + " applied (" + money(normalized.balance) + " available)"
    );
    track("Gift Card Applied");
    return true;
  };

  function redeemLoyaltyPoints(opts) {
    var o = opts && typeof opts === "object" ? opts : {};
    var tok = (isStr(o.sessionToken) && o.sessionToken.trim()) || getOrdersSessionToken();
    var hasPts = isStr(o.email) && o.email.trim() && isStr(o.token) && o.token.trim();
    if (!tok && !hasPts) {
      return Promise.reject(
        new Error(tr("cart.loyaltyAuthRequired", "Open your orders link to redeem Alt-Points."))
      );
    }
    var ctx = { sessionToken: tok, tr, applyPromoCode };
    var mod = root.YL_LOYALTY_DRAWER || (cjsReq ? cjsReq("./loyalty-drawer.js") : null);
    if (mod && typeof mod.redeem === "function") return mod.redeem(o, ctx);
    return loadModule("loyalty-drawer", "YL_LOYALTY_DRAWER").then((m) => m.redeem(o, ctx));
  }

  var noticeBlockHTML = (withUndo) => {
    var base = state.storageNotice
      ? '<p class="yl-cart-storage-notice">' + escapeHtml(state.storageNotice) + "</p>"
      : withUndo && state.undoItem
        ? undoNoticeHTML()
        : "";
    var r = state.recoveryNotice;
    if (!r) return base;
    return (
      base +
      '<div class="yl-cart-storage-notice yl-cart-recovery" role="status"><p>' +
      escapeHtml(r.h) +
      "</p>" +
      (r.i.length
        ? "<ul>" +
          r.i
            .map(
              (x) =>
                "<li>" +
                (x.u
                  ? '<a href="' + escapeHtml(x.u) + '">' + escapeHtml(x.l) + "</a>"
                  : escapeHtml(x.l)) +
                "</li>"
            )
            .join("") +
          "</ul>"
        : "") +
      "</div>"
    );
  };

  var restoreCartFromUrl = (searchStr) => {
    var search = searchStr !== undefined ? searchStr : root.location?.search || "";
    if (!search) return false;

    var params = new URLSearchParams(search);
    var isRecovery = params.get("recovery") === "1";
    var isReplenish = params.get("replenish") === "1";
    var isSystemCart = isRecovery || isReplenish;
    var siteCfg = siteConf();
    if (!isSystemCart && siteCfg.enableShareCart === false) return false;

    var cartParam = params.get("cart");
    if (!cartParam) return false;

    var catalog = getCatalog();
    var parsedItems = parseSharedCartParam(cartParam, catalog);
    if (!parsedItems) {
      var curPath = (root.location && root.location.pathname) || "";
      if (curPath === "/shop.html" || curPath === "/shop") {
        loadModule("shared-cart", "YL_SHARED_CART")
          .then(() => root.YL_SHARED_CART && restoreCartFromUrl(searchStr))
          .catch(() => {});
        return false;
      }
      var qs = search.charAt(0) === "?" ? search : "?" + search;
      root.location?.replace?.("/shop.html" + qs + ((root.location && root.location.hash) || ""));
      return false;
    }
    var stripParams = () =>
      stripQueryParams(
        params,
        ["cart"].concat(isRecovery ? ["recovery"] : [], isReplenish ? ["replenish"] : [])
      );
    /* The other half of "Cart Shared": that event says a basket was sent, this
       one says somebody opened it. Without the pair, a shared cart looks like
       a dead end in the funnel even when it is the shop's best channel.
       Reported BEFORE the early return below, so a link whose products have
       since been retired still shows up -- itemCount 0 is the signal that a
       share link went stale, and it is the only thing sent. The basket itself
       never leaves the browser: ?cart= is not on ANALYTICS_ALLOWED_PARAMS, so
       the URL scrubber in main.js drops it from the page view too. */
    track("Shared Cart Opened", { itemCount: parsedItems.length });
    var lostDetails = isArr(parsedItems.lostDetails) ? parsedItems.lostDetails : [];
    var lostCount = parsedItems.lost || 0;
    var recovery = null;
    if (lostCount) {
      var h = isReplenish
        ? tr(
            "tpl.cartReplenishLost",
            { count: lostCount },
            "Items in this link we couldn't add (unavailable): " + lostCount + "."
          )
        : tr(
            "tpl.cartShareLost",
            { count: lostCount },
            "Items in this link we couldn't add (sold out, or a gift card): " + lostCount + "."
          );
      var recItems = lostDetails
        .filter((d) => d?.name)
        .map((d) => {
          var prod = d.id && catalogEntry(d.id);
          return {
            l: d.requestedVariant ? d.name + " (" + d.requestedVariant + ")" : d.name,
            u: prod ? "/products/" + encodeURIComponent(prod.id) + ".html" : ""
          };
        });
      var names = recItems.map((x) => x.l).join(", ");
      recovery = { h, i: recItems, s: names ? h + " " + names : h };
    }
    if (!parsedItems.length) {
      if (isSystemCart) stripParams();
      if (recovery) {
        state.recoveryNotice = recovery;
        openDrawer();
        render();
        announce(recovery.s);
      }
      return false;
    }

    if (isSystemCart && state.items.length) {
      var incomingKeys = new Set(parsedItems.map(lineKey));
      state.items = state.items.filter((existing) => !incomingKeys.has(lineKey(existing)));
    }
    parsedItems.forEach((item) => {
      state.items = addToList(state.items, item);
    });
    save();
    if (recovery) state.recoveryNotice = recovery;
    stripParams();
    openDrawer();
    var n = parsedItems.length;
    announce(
      tr(
        n === 1 ? "tpl.sharedCartLoadedOne" : "tpl.sharedCartLoadedOther",
        { count: n },
        "Shared cart loaded with " + n + " item" + (n === 1 ? "" : "s") + "!"
      ) + (recovery ? " " + recovery.s : "")
    );
    applyPendingPromo();
    return true;
  };

  var buyNow = (itemOrBtn, btnEl) => {
    if (checkoutInFlight || checkoutPhase === "redirecting") return Promise.resolve(false);
    var ctx = buyNowCtx();
    if (root.YL_BUY_NOW) return root.YL_BUY_NOW.run(itemOrBtn, btnEl, ctx);
    checkoutInFlight = true;
    return loadModule("buy-now", "YL_BUY_NOW").then(
      (bn) => {
        checkoutInFlight = false;
        return bn.run(itemOrBtn, btnEl, ctx);
      },
      () => {
        checkoutInFlight = false;
        showCheckoutError(genericCheckoutError());
        return false;
      }
    );
  };

  /* ---------------- Init / wiring ---------------- */

  var initialized = false;
  var init = (opts) => {
    opts = opts || {};
    if (initialized && !opts.force) return;
    initialized = true;
    load();
    ensureDrawer();
    updateBadges();
    /* A code restored from storage is re-checked once when its last check
       is older than PROMO_RECHECK_MS: it may have expired or been used up
       overnight, and until the cart changes nothing else would ask. Not on
       every page load -- each check is a Stripe lookup and a slot of the
       5-a-minute limiter. The Worker has the final word at checkout. */
    if (
      state.appliedPromo &&
      state.items.length &&
      Date.now() - Number(state.appliedPromo.checkedAt || 0) > PROMO_RECHECK_MS
    ) {
      promoCartSig = cartSignature(state.items);
      setTimeout(revalidatePromo, 0);
    }
    if (state.loadNotice) {
      announce(state.loadNotice);
      /* Say it on screen too, not only to the live region (verify-B M-12). */
      state.storageNotice = state.loadNotice;
      state.loadNotice = "";
    }

    var siteCfg = siteConf();
    var urlPromo = "";
    if (root.location?.search) {
      var params = new URLSearchParams(root.location.search);
      if (params.has("promo") || params.has("code") || params.has("ref")) {
        if (siteCfg.enablePromoCodes !== false) {
          urlPromo = normalizePromoCode(
            params.get("promo") || params.get("code") || params.get("ref") || ""
          );
        }
        stripQueryParams(params, ["promo", "code", "ref"]);
      }
      var market = params.get("pickup_market") || params.get("pickup");
      /* Only a market that is actually on the calendar switches pickup on,
         and it is stored under the same label the pickup <select> and the
         Worker (findPickupEvent) match on. Any slug used to flip isPickup
         with the raw text as the "market": a past event's card, or a typed
         URL, showed $0 shipping in the drawer and then the Worker -- which
         only honours upcoming markets -- charged shipping at Stripe. */
      var matchedPickup =
        market && siteCfg.enableLocalPickup !== false ? resolvePickupMarket(market) : null;
      if (matchedPickup) {
        state.isPickup = true;
        state.pickupMarket = matchedPickup;
        save();
        render();
      }
    }

    if (urlPromo) pendingPromo(urlPromo);
    restoreCartFromUrl();
    if (siteCfg.enablePromoCodes !== false) {
      var staged = pendingPromo();
      if (urlPromo && staged === urlPromo) checkAndApplyPromoCode(urlPromo, 1);
      else if (staged && state.items.length) applyPendingPromo();
      else if (staged || state.appliedPromo) syncPromoBanner();
    }

    document.addEventListener("yl-language-changed", () => {
      if (state.storageNotice && state.noticeSpec) state.storageNotice = tr(...state.noticeSpec);
      updateBadges();
      if (drawerIsOpen) render();
      if (state.appliedPromo || pendingPromo()) syncPromoBanner();
    });

    if (typeof root.BroadcastChannel === "function") {
      try {
        if (ordersSessionChannel) ordersSessionChannel.close();
        ordersSessionChannel = new root.BroadcastChannel(ORDERS_SESSION_CHANNEL);
        ordersSessionChannel.addEventListener("message", (ev) => {
          var d = ev && ev.data;
          if (!d) return;
          if (d.type === "clear") {
            setOrdersSessionToken("");
            root.YL_LOYALTY_DRAWER?.reset?.();
            state.loyaltySignInOpen = false;
            render();
            return;
          }
          if (d.type !== "session" || !isStr(d.token) || !d.token.trim()) return;
          setOrdersSessionToken(d.token.trim());
          state.loyaltySignInOpen = false;
          render();
        });
      } catch {
        /* BroadcastChannel unavailable */
      }
    }

    // Add to Cart (buttons keep their existing classes/attributes --
    // .yl-add-item is a holdover name for "the add-to-cart button class,"
    // not a reference to any particular cart backend).
    document.addEventListener("click", (e) => {
      var buyNowBtn = e.target.closest(".yl-buy-now");
      if (buyNowBtn) {
        e.preventDefault();
        buyNow(buyNowBtn, buyNowBtn);
        return;
      }
      var addBtn = e.target.closest(".yl-add-item, [data-yl-add]");
      if (addBtn) {
        e.preventDefault();
        addItemFromButton(addBtn);
        return;
      }
      // Cart icon in the nav opens our drawer.
      var toggle = e.target.closest(".cart-toggle, [data-yl-cart-open]");
      if (toggle) {
        e.preventDefault();
        /* Deliberately NOT inside openDrawer(): five of that function's six
           callers are auto-opens straight after an add, so hooking it there
           would have counted every Add to Cart twice over. This is the branch
           where the shopper actually reached for the cart. */
        track("Cart Opened", { itemCount: totalCount(state.items) });
        openDrawer();
      }
    });

    // Cross-tab sync: when the cart changes in another tab, this tab's
    // localStorage fires a `storage` event -- reload state and re-render so
    // the badge/drawer never show stale counts across tabs.
    /* Only the items key was watched, so applying a gift card or ticking
       "this is a gift" in one tab left every other tab showing the old
       totals -- and a null key (localStorage.clear()) went unnoticed
       entirely. Re-read on anything load() reads. */
    root.addEventListener("storage", (e) => {
      if (!e || e.key === null || e.key === undefined || SYNCED_KEYS.includes(e.key)) {
        load();
        render();
        updateBadges();
      }
    });

    /* Back from Stripe (or from anywhere) through the back/forward cache:
       the document is revived exactly as it was frozen. Give Checkout back
       (resetCheckoutUi), and re-read the cart -- no `storage` event reaches
       a frozen page, so it may be stale by a whole purchase. */
    root.addEventListener("pageshow", (e) => {
      if (!e || !e.persisted) return;
      resetCheckoutUi();
      load();
      render();
      updateBadges();
      /* The page came back with the drawer still open, and the re-render
         above replaced whatever had focus: the keyboard was left on <body>
         behind a modal drawer. */
      if (drawerIsOpen && drawerClaimedPage) focusDrawer();
    });
    initPdpExpressCheckout();
  };

  /* Add a build-your-own box built by main.js's initCustomBox(). The price
     passed in is for display in the drawer only -- workers/checkout.js
     recomputes it from boxProductIds before charging anything, so a tampered
     value here can't change what the customer actually pays. */
  var addCustomBox = (box) => {
    if (!box || !isArr(box.productIds) || !box.productIds.length) return false;
    /* The scent/blend/size for each member that has one (initCustomBox asks;
       resolveBoxChoices fills in a member with only one boxable option). A
       box still missing one is refused here too -- a caller that skipped
       the picker must not get a box fulfilment has to guess at. */
    var boxChoices = resolveBoxChoices(box.productIds, box.choices);
    if (boxChoices.missing.length) return false;
    ensureDrawer();
    var boxLine = {
      id: "custom-box",
      name: "Build-Your-Own Box (" + box.productIds.length + " items)",
      price: box.price,
      image:
        (box.productIds.length && catalogEntry(box.productIds[0])?.image) ||
        "assets/img/gift-card.png",
      variantLabel: "",
      variantDelta: 0,
      boxProductIds: box.productIds.slice(),
      qty: 1
    };
    // Where compositeMembers() looks, so the box draws on the chosen size's
    // shelf, and where toCheckoutPayload() sends it from.
    if (boxChoices.choices) boxLine.bundleVariants = boxChoices.choices;
    var before = lineQty(boxLine);
    state.items = addToList(state.items, boxLine);
    save();
    openDrawer();
    if (noteStockCap(boxLine, 1, before)) return false;
    announce("Custom box added to cart.");
    applyPendingPromo();
    return true;
  };

  var stripQueryParams = (params, keys) => {
    try {
      if (!root?.history?.replaceState) return;
      keys.forEach((k) => params.delete(k));
      var q = params.toString();
      root.history.replaceState(
        null,
        "",
        root.location.pathname + (q ? "?" + q : "") + root.location.hash
      );
    } catch {
      /* ignore */
    }
  };

  function pendingPromo(val) {
    var prev = pendingPromoMem;
    try {
      var s = typeof sessionStorage !== "undefined" ? sessionStorage : null;
      prev = s ? normalizePromoCode(s.getItem(PENDING_PROMO_KEY) || "") : prev;
      if (!arguments.length) return prev;
      pendingPromoMem = val || "";
      if (s) {
        if (pendingPromoMem) s.setItem(PENDING_PROMO_KEY, pendingPromoMem);
        else s.removeItem(PENDING_PROMO_KEY);
      }
    } catch {
      if (arguments.length) pendingPromoMem = val || "";
    }
    if (arguments.length && pendingPromoMem !== prev) root.YL_PROMO_BANNER?.resetPending();
    return pendingPromoMem;
  }

  var promoCtx = () => {
    return {
      state,
      siteConf,
      subtotal,
      promoGiftCardPurchaseNotice,
      tr,
      save,
      render,
      showNotice,
      announce,
      track,
      removePromo,
      pendingPromo,
      normalizePromoCode,
      normalizeAppliedPromo,
      checkPromoCode: (code, items, giftOpts) =>
        checkPromoCode(
          code,
          items,
          giftOpts !== undefined
            ? giftOpts
            : state.isGiftOrder && state.giftWrap && items === state.items && !shipsNothing(items)
              ? { isGiftOrder: true, giftWrap: true }
              : null
        ),
      applyPromoCode,
      promoDiscountFor,
      promoReasonClass,
      isFatalPromoReason,
      promoCopy,
      focusIsIn,
      focusedFooterId,
      restoreFooterFocus,
      clearSig: () => {
        promoCartSig = null;
      }
    };
  };
  var runPromo = (fn, fb) =>
    loadModule("promo-banner", "YL_PROMO_BANNER").then(
      (pb) => fn(pb, promoCtx()),
      () => (typeof fb === "function" ? fb() : fb)
    );

  var syncPromoBanner = () => {
    if (siteConf().enablePromoCodes === false || (!state.appliedPromo && !pendingPromo())) {
      root.YL_PROMO_BANNER?.sync(null);
      return;
    }
    runPromo((pb, c) => pb.sync(c));
  };

  var resolvePdpPromo = (item) => {
    return !pendingPromo() && !state.appliedPromo
      ? Promise.resolve({ discountCode: null, notice: "" })
      : runPromo((pb, c) => pb.resolvePdpPromo(item, c), { discountCode: null, notice: "" });
  };

  var applyPendingPromo = () => {
    if (siteConf().enablePromoCodes === false) {
      pendingPromo("");
      return Promise.resolve(false);
    }
    var pending = pendingPromo();
    return pending && state.items.length
      ? checkAndApplyPromoCode(pending, 1)
      : Promise.resolve(false);
  };

  var checkAndApplyPromoCode = (rawCode, showErrors) => {
    return siteConf().enablePromoCodes === false
      ? Promise.resolve(false)
      : runPromo((pb, c) => pb.checkAndApply(rawCode, showErrors, c), false);
  };

  root.YLCart = {
    init: init,
    open: openDrawer,
    close: closeDrawer,
    render: render,
    clear: clear,
    add: addItem,
    addItem: addItem,
    addItems: addItems,
    addCustomBox: addCustomBox,
    refreshStock: refreshStock,
    buyNow: buyNow,
    buildBuyNowPayload: buildBuyNowPayload,
    openEmbeddedCheckout: (clientSecret, fallbackUrl) =>
      loadModule("buy-now", "YL_BUY_NOW").then((bn) =>
        bn.openEmbeddedCheckout(clientSecret, fallbackUrl, buyNowCtx())
      ),
    getStripePublishableKey: getStripePublishableKey,
    applyGiftCard: applyGiftCard,
    applyPromoCode: applyPromoCode,
    checkAndApplyPromoCode: checkAndApplyPromoCode,
    normalizeGiftCardCode: normalizeGiftCardCode,
    getWalletPoints: getWalletPoints,
    setWalletPoints: setWalletPoints,
    redeemLoyaltyPoints: redeemLoyaltyPoints,
    restoreCartFromUrl: restoreCartFromUrl,
    parseSharedCartParam: parseSharedCartParam,
    getShippingMilestones: getShippingMilestones,
    calculateMilestoneStatus: calculateMilestoneStatus,
    count: () => totalCount(state.items),
    items: () => state.items.slice()
  };

  // Self-initialize: including this script on a page is the only setup
  // required. Runs after DOM parsing (this script is loaded with `defer`,
  // so DOMContentLoaded may already have fired by the time we get here).
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      init();
    });
  } else {
    init();
  }
})(typeof window !== "undefined" ? window : this);
