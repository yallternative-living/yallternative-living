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
    money,
    bundleMembersAvailable,
    getProductMap: getCartProductMap,
    deltaForLabel,
    tr,
    MAX_GIFT_CARDS,
    MAX_QTY,
    GIFT_CARD_ID,
    TICKET_ID_PREFIX,
    shipsNothing,
    clampQty,
    normalizeBundleVariants,
    normalizePromoCode,
    freeShipThreshold
  } = utils;

  var normalizeGiftCardCode = (code) => {
    var r = String(code ?? "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, ""),
      b = r.slice(4);
    return r.startsWith("YALL") && b
      ? "YALL-" + (b.length === 12 ? b.replace(/.{4}(?=.)/g, "$&-") : b)
      : r;
  };

  var pickupLabelFor = (evt) =>
    evt
      ? (evt.name || "Pop-up Market") +
        " \u2014 " +
        (evt.dateLabel || "") +
        " (" +
        (evt.location || "Landrum, SC") +
        ")"
      : "";

  var serverErrorCopy = (code, params, fb) =>
    code && /^[a-z0-9_]+$/.test(code)
      ? tr((params ? "tpl.err_" : "cart.err_") + code, params || null, fb)
      : fb;

  var getStripePublishableKey = (content) => {
    var c =
      content !== undefined
        ? content
        : (typeof window !== "undefined" && window.YL_CONTENT) ||
          root.YL_CONTENT ||
          globalThis.YL_CONTENT;
    var k = isStr(c?.site?.stripePublishableKey) ? c.site.stripePublishableKey.trim() : "";
    return k.startsWith("pk_") && k.length >= 10 ? k : "";
  };
  var a11y = root.YL_A11y || cjsReq("./modules/a11y-focus-live.js");

  var STORAGE_KEY = "yl-cart-v1";
  var ATT_KEY = "yl-cart-attendees-v1";
  var safeSt = (k) => {
    try {
      return globalThis[k];
    } catch {
      return null;
    }
  };
  var isTkt = (it) => !!it && String(it.id).startsWith(TICKET_ID_PREFIX);
  var CHECKOUT_URL = "/api/checkout"; // Cloudflare Worker route (workers/checkout.js)
  /* Marks a known-id table built without the calendar: every ticket id
     passes it (see knownItemIds). Not a string any real id can be. */
  var ANY_TICKET = "\u0000any-ticket";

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

  var catalogBundle = (id, catalog) => {
    var s = String(id || "");
    var bare = s.startsWith("bundle-") ? s.slice(7) : s;
    var cat = catalog || getCatalog();
    return (isArr(cat?.bundles) ? cat.bundles : []).find((b) => b?.id === bare) || null;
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

  var modOf = (g, f) => () => root[g] || cjsReq("./" + f + ".js");
  var getCompMod = modOf("YL_CART_COMPOSITE", "cart-composite");
  var compDeps = () => ({
    getCatalog,
    getCartProductMap,
    normalizeBundleVariants,
    catalogBundle,
    catalogEntry,
    boxChoiceMembers,
    bundleVariantMembersFor,
    bundleLinePrice,
    resolveBoxChoices,
    isOptionSoldOut,
    applyOptionStock,
    lineKey,
    findLineIndex,
    roomFor,
    clampQty
  });

  var customBoxLinePrice = (productIds, bundleVariants, catalog) =>
    getCompMod()?.customBoxLinePrice?.(productIds, bundleVariants, compDeps(), catalog) ?? 0;

  var compositeVariantMembersFor = (item, catalog) =>
    getCompMod()?.compositeVariantMembersFor?.(item, compDeps(), catalog) || [];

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
    if (item?.subscribe === true) {
      return Math.max(50, Math.round(base * 100 * 0.9)) / 100;
    }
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

  var catalogEntry = (id, catalog) => {
    var list = (catalog || getCatalog())?.products;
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
  var compositeMembers = (item, catalog) => {
    if (!item || item.id === GIFT_CARD_ID) return null;
    var ids =
      item.id === "custom-box"
        ? isArr(item.boxProductIds)
          ? item.boxProductIds
          : []
        : !catalogEntry(item.id, catalog)
          ? catalogBundle(item.id, catalog)?.productIds || null
          : null;
    if (!isArr(ids)) return null;
    var picked =
      item.bundleVariants && typeof item.bundleVariants === "object" ? item.bundleVariants : {};
    var byKey = {};
    var out = [];
    ids.forEach((rawId) => {
      var p = catalogEntry(String(rawId), catalog);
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
  var unitsOnShelf = (list, shelf, skip, catalog) => {
    var units = 0;
    for (var line of list) {
      if (!line || lineKey(line) === skip) continue;
      var qty = parseInt(line.qty, 10) || 0;
      var members = compositeMembers(line, catalog);
      if (members) {
        for (var m of members) if (m.key === shelf) units += qty * m.per;
      } else if (sharesStockAcrossLines(line) && stockKeyOf(line) === shelf) {
        units += qty;
      }
    }
    return units;
  };

  var roomFor = (list, item, cap, catalog) => {
    var key = lineKey(item);
    var members = compositeMembers(item, catalog);
    if (members) {
      var room = null;
      for (var m of members) {
        var sets = Math.max(
          0,
          Math.floor((m.stock - unitsOnShelf(list, m.key, key, catalog)) / m.per)
        );
        room = room === null ? sets : Math.min(room, sets);
      }
      return room;
    }
    if (item?.stockKey && cap === 0) return 0;
    if (!(cap > 0)) return null;
    return sharesStockAcrossLines(item)
      ? Math.max(0, cap - unitsOnShelf(list, stockKeyOf(item), key, catalog))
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
      if (item.subscribe === true) found.subscribe = true;
    } else if (room !== 0) {
      item.qty = clampQty(item.qty, room);
      list.push(item);
    }
    return list;
  };

  var getOpsMod = modOf("YL_CART_OPS", "cart-ops");

  var changeCompositeVariantInList = (items, key, memberId, nextLabel, catalog) =>
    getCompMod()?.changeCompositeVariantInList?.(
      items,
      key,
      memberId,
      nextLabel,
      compDeps(),
      catalog
    ) || { items: (items || []).slice(), item: null, key, changed: false };

  var replaceCustomBoxInList = (items, oldKey, nextBox, catalog) =>
    getCompMod()?.replaceCustomBoxInList?.(items, oldKey, nextBox, compDeps(), catalog) || {
      items: (items || []).slice(),
      item: null,
      key: oldKey,
      changed: false
    };

  /* assets/js/dispatch.js, shared with the product cards. */
  var dispatch = root.YL_DISPATCH || cjsReq("./dispatch.js") || {};
  var calculateDispatchStatus = dispatch.status;

  /* Shared POST-JSON (backed by YL_FETCH_JSON) and structured Worker error-code
     lookup live in assets/js/storefront-utils.js (destructured from utils above). */

  var getCheckoutMod = modOf("YL_CART_CHECKOUT", "cart-checkout");
  var getCoFlowMod = modOf("YL_CART_CHECKOUT_FLOW", "cart-checkout-flow");
  var getPromoMod = modOf("YL_CART_PROMO", "cart-promo");
  var getPickupMod = modOf("YL_CART_PICKUP", "cart-pickup");
  var getRewardsMod = modOf("YL_CART_REWARDS", "cart-rewards");
  var getMilestonesMod = modOf("YL_CART_MILESTONES", "cart-milestones");
  var getAttendeesMod = modOf("YL_CART_ATTENDEES", "cart-attendees");
  var getSubMod = modOf("YL_CART_SUBSCRIBE", "cart-subscribe");
  var getSavedMod = modOf("YL_CART_SAVED", "cart-saved");
  var SUB_INTERVALS = { "every-30-days": 1, "every-60-days": 1, "every-90-days": 1 };
  var normSubInterval = (v) => (isStr(v) && SUB_INTERVALS[v.trim()] ? v.trim() : "every-30-days");
  var getShippingMilestones = () =>
    getMilestonesMod()?.getShippingMilestones?.() || [
      { threshold: freeShipThreshold(), reward: "Free Tracked Shipping", icon: "truck" }
    ];
  var freeGiftFor = (physSub) => getMilestonesMod()?.freeGiftFor?.(physSub) || null;
  var selectedFreeGiftOption = (fg) =>
    getMilestonesMod()?.selectedFreeGiftOption?.(fg, state.freeGiftId) || null;
  var calculateMilestoneStatus = (physSub, milestones, isPickup) =>
    getMilestonesMod()?.calculateMilestoneStatus?.(physSub, milestones, isPickup) || null;

  var ORDERS_SESSION_KEY = "yl_orders_session_token";
  var ORDERS_SESSION_CHANNEL = "yl_orders_session";
  var ordersSessionChannel = null;
  var stGet = (st, k) => {
    try {
      return safeSt(st)?.getItem?.(k) ?? null;
    } catch {
      return null;
    }
  };
  var stPut = (st, k, v) => {
    try {
      var s = safeSt(st);
      v ? s?.setItem?.(k, v) : s?.removeItem?.(k);
    } catch {
      /* ignore */
    }
  };
  var getOrdersSessionToken = () => stGet("sessionStorage", ORDERS_SESSION_KEY) || "";
  var setOrdersSessionToken = (tok) => stPut("sessionStorage", ORDERS_SESSION_KEY, tok);

  /* The ?cart= parser lives in assets/js/shared-cart.js (loaded on shop.html
     and lazily when ?cart= is present). */
  var sharedMod = () => root.YL_SHARED_CART || cjsReq("./shared-cart.js");
  var parseSharedCartParam = (cartStr, catalog) => {
    var make = sharedMod();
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
  var cleanPts = (v) => {
    var n = parseInt(v, 10);
    return isNaN(n) || n < 0 ? 0 : n;
  };
  var getWalletPoints = () => cleanPts(stGet("localStorage", LOYALTY_STORAGE_KEY));
  var setWalletPoints = (pts) => {
    var clean = cleanPts(pts);
    stPut("localStorage", LOYALTY_STORAGE_KEY, String(clean));
    return clean;
  };

  var shopConfig = () => root.YL_PRODUCTS?.shop || window?.YL_PRODUCTS?.shop || {};

  var getGiftWrapConfig = (shop) => {
    var gw = shop?.giftWrap,
      p,
      c;
    if (
      !gw ||
      typeof gw != "object" ||
      isArr(gw) ||
      gw.enabled !== true ||
      (!isNum(gw.price) && !isStr(gw.price)) ||
      !isFinite((p = +gw.price)) ||
      p < 0.01 ||
      p > 100 ||
      !(c = Math.round(p * 100))
    )
      return null;
    return {
      enabled: true,
      label: String(gw.label ?? "").trim() || "Add gift wrapping",
      description: String(gw.description ?? "").trim(),
      price: c / 100,
      priceCents: c
    };
  };

  var giftWrapConfig = () => getGiftWrapConfig(shopConfig());

  /* Promo helpers live in lazy assets/js/cart-promo.js. */
  var promoDiscountFor = (promo, sub) => getPromoMod()?.promoDiscountFor?.(promo, sub) ?? 0;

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
    if (item.subscribe === true) line.subscribe = true;
    return line;
  };

  // Expose the pure helpers to Node for testing without touching the DOM layer.
  if (typeof module !== "undefined" && module.exports) {
    var checkoutMod = getCheckoutMod() || {};
    var milestonesMod = getMilestonesMod() || {};
    var opsMod = getOpsMod() || {};
    var promoMod = getPromoMod() || {};
    var pickupMod = getPickupMod() || {};
    var rewardsMod = getRewardsMod() || {};
    module.exports = {
      makeCartLine,
      sanitizeStoredItems,
      lineKey,
      normalizeBundleVariants,
      bundleVariantMembersFor,
      boxChoiceMembers,
      resolveBoxChoices,
      bundleLinePrice,
      customBoxLinePrice,
      compositeVariantMembersFor,
      deltaForLabel,
      clampQty,
      startQtyFromAttr,
      unitPrice,
      subtotal,
      physicalSubtotal,
      totalCount,
      addToList,
      changeVariantInList: (items, key, nextLabel, product) =>
        opsMod.changeVariantInList(items, key, nextLabel, product, compDeps()),
      changeCompositeVariantInList,
      replaceCustomBoxInList,
      cartSignature: promoMod.cartSignatureOf,
      setGiftDeliverInList: (items, key, nextDate) =>
        opsMod.setGiftDeliverInList(items, key, nextDate, compDeps()),
      setGiftRecipientInList: (items, key, nextEmail) =>
        opsMod.setGiftRecipientInList(items, key, nextEmail, compDeps()),
      invalidGiftDeliver: (items, now) => opsMod.invalidGiftDeliver(items, now, compDeps()),
      invalidGiftRecipient: (items) => opsMod.invalidGiftRecipient(items, compDeps()),
      optionCounted,
      stockOptionKey,
      applyOptionStock,
      toCheckoutPayload: checkoutMod.toCheckoutPayload,
      getStripePublishableKey,
      buildBuyNowPayload: checkoutMod.buildBuyNowPayload,
      checkoutLocale: checkoutMod.checkoutLocale,
      CHECKOUT_LOCALES: checkoutMod.CHECKOUT_LOCALES,
      checkGiftCardBalance: checkoutMod.checkGiftCardBalance,
      normalizeGiftCardCode,
      normalizePromoCode,
      normalizeAppliedPromo: promoMod.normalizeAppliedPromo,
      promoDiscountFor: promoMod.promoDiscountFor,
      promoReasonClass: promoMod.promoReasonClass,
      isFatalPromoReason: promoMod.isFatalPromoReason,
      checkPromoCode: (code, items, giftOpts) =>
        promoMod.checkPromoCode(code, items, giftOpts, getCheckoutMod),
      generateShareCartUrl: (items) =>
        (root.YL_CART_DRAWER || cjsReq("./cart-drawer.js"))?.generateShareCartUrl?.(
          items,
          normalizeBundleVariants
        ) || "",
      parseSharedCartParam,
      getWalletPoints,
      setWalletPoints,
      redeemLoyaltyPoints: (opts) =>
        rewardsMod.redeemLoyaltyPoints(
          opts,
          typeof document === "undefined" ? { getOrdersSessionToken } : drawerCtx()
        ),
      freeShipThreshold,
      getShippingMilestones: milestonesMod.getShippingMilestones,
      calculateMilestoneStatus: milestonesMod.calculateMilestoneStatus,
      freeGiftFor: milestonesMod.freeGiftFor,
      getGiftWrapConfig,
      giftWrapConfig,
      pickupLabelFor,
      serverErrorCopy,
      pickupOptionText: pickupMod.pickupOptionText,
      pickupDetailFor: pickupMod.pickupDetailFor,
      upcomingPickupEvents: pickupMod.upcomingPickupEvents,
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
      appliedLoyaltyRewards: [],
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
      orderNote: "",
      orderNoteOpen: false,
      isPickup: false,
      pickupMarket: "",
      subscribeInterval: "every-30-days",
      freeGiftId: "",
      declineFreeGift: false,
      loyaltySignInOpen: false,
      loyaltyLoading: false,
      loyaltyLoadError: "",
      optionsOpen: null,
      storageNotice: "",
      recoveryNotice: null,
      shareCartNotice: ""
    };
  };
  var state = defaultState();

  var GC_STORAGE_KEY = "yl_applied_gift_card";
  var PROMO_STORAGE_KEY = "yl_applied_promo";
  var LOYALTY_REWARDS_STORAGE_KEY = "yl_applied_loyalty_rewards";
  var PENDING_PROMO_KEY = "yl_pending_welcome_promo";
  var pendingPromoMem = "";
  var HIDE_PRICES_KEY = "yl_hide_prices";
  var BOOL_KEYS = [
    ["isGiftOrder", "yl_is_gift_order"],
    ["giftWrap", "yl_gift_wrap"],
    ["isPickup", "yl_cart_is_pickup"],
    ["declineFreeGift", "yl_decline_free_gift"]
  ];
  var STR_KEYS = [
    ["giftMessage", "yl_gift_message"],
    ["orderNote", "yl_order_note"],
    ["pickupMarket", "yl_cart_pickup_market"],
    ["freeGiftId", "yl_free_gift_id"]
  ];

  /* Every key load() reads. A `storage` event on any of them means another
     tab changed something this drawer renders. */
  var SYNCED_KEYS = [
    STORAGE_KEY,
    GC_STORAGE_KEY,
    PROMO_STORAGE_KEY,
    LOYALTY_REWARDS_STORAGE_KEY,
    HIDE_PRICES_KEY
  ].concat(
    BOOL_KEYS.map((x) => x[1]),
    STR_KEYS.map((x) => x[1])
  );

  /* Pickup market formatting, resolution, and event loading live in lazy assets/js/cart-pickup.js. */
  var pickupOptionText = (evt) => getPickupMod()?.pickupOptionText?.(evt) || "";
  var pickupDetailFor = (evt) =>
    getPickupMod()?.pickupDetailFor?.(evt) || { when: "", where: "", cutoff: "" };
  var upcomingPickupEvents = (nowMs) => getPickupMod()?.upcomingPickupEvents?.(nowMs) || [];
  var validatePickupState = () => getPickupMod()?.validatePickupState?.(state);
  var ensureEventsLoaded = () => {
    var m = getPickupMod();
    if (m) return m.ensureEventsLoaded(state, loadModule);
    var evP = !calendarUpcoming()
      ? loadModule("events-data", "YL_EVENTS", { v: "2.0", script: 1 }).catch(() => null)
      : Promise.resolve(root.YL_EVENTS);
    var timeP = !isFn(root.YL_EVENT_TIME_UTILS?.isPickupCutoffPassed)
      ? loadModule("event-time-utils", "YL_EVENT_TIME_UTILS", { v: "2.0", script: 1 }).catch(
          () => null
        )
      : null;
    return Promise.all([loadPickup().catch(() => null), evP, timeP]).then(([pm, ev]) => {
      if (pm && ev) pm.validatePickupState(state);
      return ev;
    });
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
        (known && !known[it.id] && !(known[ANY_TICKET] && isTkt(it)))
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
      if (it.id === "custom-box" && getCatalog()) {
        var boxCfg = root.YL_PRODUCTS?.shop?.customBox;
        var minBox = isNum(boxCfg?.minItems) ? boxCfg.minItems : 1;
        var maxBox = isNum(boxCfg?.maxItems) ? boxCfg.maxItems : 12;
        var boxCats = isArr(boxCfg?.eligibleCategories) ? boxCfg.eligibleCategories : [];
        if (
          siteConf().enableCustomBoxBuilder === false ||
          !isArr(it.boxProductIds) ||
          it.boxProductIds.length < minBox ||
          it.boxProductIds.length > maxBox
        ) {
          return dropped++;
        }
        var boxChoices = resolveBoxChoices(it.boxProductIds, it.bundleVariants);
        if (boxChoices.missing.length) return dropped++;
        var boxSum = 0;
        var pickedChoices = boxChoices.choices || {};
        var boxOk = it.boxProductIds.every((bid) => {
          var bp = catalogEntry(bid);
          if (
            !bp ||
            String(bid) === GIFT_CARD_ID ||
            isUnavailableProduct(bp) ||
            (boxCats.length && !boxCats.includes(bp.category))
          )
            return false;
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
        var boxPct = Number(boxCfg?.discountPercent) || 0;
        if (boxSum > 0) price = Math.round(boxSum * (1 - boxPct / 100) * 100) / 100;
      }
      var liveBundle = catalogBundle(it.id);
      if (liveBundle) {
        var checkedBundle = checkBundleChoices(liveBundle, it.bundleVariants, true);
        if (!checkedBundle) return dropped++;
        if (checkedBundle.hasMembers) it.bundleVariants = checkedBundle.picked;
        else delete it.bundleVariants;
      }
      var liveTicket = isTkt(it)
        ? (calendarUpcoming() || []).find((ev) => ev?.ticketId === it.id && Number(ev.price) > 0) ||
          null
        : null;
      if (liveBundle) {
        price = bundleLinePrice(liveBundle, it.bundleVariants, null) || price;
        if (isStr(liveBundle.name) && liveBundle.name) it.name = liveBundle.name;
        var setFirst = isArr(liveBundle.productIds) ? catalogEntry(liveBundle.productIds[0]) : null;
        if (setFirst?.image) it.image = setFirst.image;
      } else if (liveTicket || isTkt(it)) {
        if (liveTicket) price = Number(liveTicket.price);
        var attMod = getAttendeesMod();
        if (attMod && it.attendees) it.attendees = attMod.normalizeAttendees(it.attendees, it.qty);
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
      if (it.subscribe === true) {
        var subMod = getSubMod();
        var subOk = subMod
          ? subMod.isSubscribableItem(it, getCatalog())
          : ["salves", "soaks", "body", "ritual"].includes(
              String(live?.category || it.category || "").toLowerCase()
            ) &&
            it.id !== GIFT_CARD_ID &&
            it.id !== "custom-box" &&
            !String(it.id).startsWith("bundle-") &&
            !isTkt(it);
        if (!subOk) delete it.subscribe;
      } else if ("subscribe" in it) {
        delete it.subscribe;
      }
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
    if (getCoFlow()?.isInFlight?.()) return;
    var out = recheckLines(state.items);
    state.items = out.items;
    if (out.notice) {
      save();
      state.storageNotice = out.notice;
      announce(out.notice);
    }
    if (isDrawerOpen()) render();
  };

  var lsGet = (k) => stGet("localStorage", k);
  var lsPut = (k, v) => stPut("localStorage", k, v);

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
      var parsedCart = JSON.parse(lsGet(STORAGE_KEY) || "[]");
      state.subscribeInterval = normSubInterval(parsedCart?.subscribeInterval);
      var cleaned = recheckLines(
        isArr(parsedCart) ? parsedCart : isArr(parsedCart?.items) ? parsedCart.items : []
      );
      try {
        var ad = JSON.parse(stGet("sessionStorage", ATT_KEY) || "null");
        if (ad)
          cleaned.items.forEach((it) => {
            if (isTkt(it) && !it.attendees && isArr(ad[lineKey(it)]))
              it.attendees = ad[lineKey(it)];
          });
      } catch {
        /* ignore */
      }
      state.items = cleaned.items;
      dropped = cleaned.dropped;
      state.loadNotice = cleaned.notice;
    } catch {
      state.items = [];
    }
    var rawArr = (v) => (isArr(v) ? v : v ? [v] : []);
    state.appliedGiftCards = readJsonKey(
      GC_STORAGE_KEY,
      (raw) => (getRewardsMod() ? getRewardsMod().normalizeGiftCards(raw) : rawArr(raw)),
      []
    );
    state.appliedPromo = readJsonKey(
      PROMO_STORAGE_KEY,
      (raw) =>
        getPromoMod()
          ? getPromoMod().normalizeAppliedPromo(raw)
          : raw && typeof raw === "object" && raw.valid !== false && normalizePromoCode(raw.code)
            ? raw
            : null,
      null
    );
    state.appliedLoyaltyRewards = readJsonKey(
      LOYALTY_REWARDS_STORAGE_KEY,
      (raw) => (getRewardsMod() ? getRewardsMod().normalizeLoyaltyRewards(raw) : rawArr(raw)),
      []
    );
    BOOL_KEYS.forEach(([f, k]) => {
      state[f] = lsGet(k) === "true";
    });
    STR_KEYS.forEach(([f, k]) => {
      state[f] = lsGet(k) || "";
    });
    state.hidePrices = lsGet(HIDE_PRICES_KEY) !== "false";
    if (state.items.some((it) => it && String(it.id) === GIFT_CARD_ID)) {
      state.items.forEach((it) => delete it.subscribe);
    }
    if (state.items.some((it) => it?.subscribe === true) && state.isPickup) {
      state.isPickup = false;
      state.pickupMarket = "";
    }
    if (state.isPickup || state.pickupMarket) validatePickupState();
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
      var ad = {},
        hasAd = 0,
        persisted = state.items.map((it) => {
          if (!it?.attendees) return it;
          if (isTkt(it)) ((ad[lineKey(it)] = it.attendees), (hasAd = 1));
          var c = { ...it };
          delete c.attendees;
          return c;
        });
      stPut("sessionStorage", ATT_KEY, hasAd ? JSON.stringify(ad) : "");
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          version: STORAGE_VERSION,
          items: persisted,
          subscribeInterval: normSubInterval(state.subscribeInterval)
        })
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
    lsPut(
      LOYALTY_REWARDS_STORAGE_KEY,
      state.appliedLoyaltyRewards.length ? JSON.stringify(state.appliedLoyaltyRewards) : ""
    );
    lsPut(HIDE_PRICES_KEY, state.hidePrices ? "" : "false");
    BOOL_KEYS.forEach(([f, k]) => lsPut(k, state[f] ? "true" : ""));
    STR_KEYS.forEach(([f, k]) =>
      lsPut(k, f === "pickupMarket" ? (state.isPickup && state[f] ? state[f] : "") : state[f] || "")
    );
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

  /* ---------------- Lazy Drawer UI bridge ---------------- */

  var liveEl = null;
  var ensureLiveEl = () => {
    if (!liveEl) {
      liveEl =
        a11y?.ensureLiveRegion?.({ tagName: "div", className: "sr-only", atomic: false }) || null;
    }
    return liveEl;
  };
  var flashAdded = (b) => a11y?.flashInlineConfirm?.(b);

  var drawerCtrl = null;
  var pendingOpenId = 0;
  var applyLoyaltySession = (tok, broadcast) => {
    setOrdersSessionToken(tok);
    state.loyaltySignInOpen = false;
    state.loyaltyLoading = false;
    state.loyaltyLoadError = "";
    if (!tok) root.YL_LOYALTY_DRAWER?.reset?.();
    if (broadcast) {
      try {
        ordersSessionChannel?.postMessage(
          tok ? { type: "session", token: tok } : { type: "clear" }
        );
      } catch {
        /* ignore */
      }
      if (!tok) render();
    } else {
      render();
    }
  };
  var onLoyaltySession = (tok) => applyLoyaltySession(tok, 1);
  var trackPromoRejected = (reason) => callPromo((p) => p.trackPromoRejected(reason));
  var drawerCtx = () => {
    var c = Object.assign(compDeps(), {
      state,
      checkoutUrl: CHECKOUT_URL,
      save,
      render,
      updateBadges,
      announce,
      announceAdded,
      showNotice,
      ensureLiveEl,
      addToList,
      addItem,
      makeCartLine,
      lineQty,
      noteStockCap,
      unitPrice,
      subtotal,
      physicalSubtotal,
      gcBalanceCents,
      cartTotals,
      optionCounted,
      shipsNothing,
      getCompMod,
      getSubMod,
      loadCheckout,
      toggleSubscribe,
      setSubscribeInterval,
      normSubInterval,
      ensureCompositeLoaded,
      ensureAttendeesLoaded,
      ensureEventsLoaded,
      changeCompositeVariantInList,
      normalizePromoCode,
      promoDiscountFor,
      resolvePdpPromo,
      getShippingMilestones,
      calculateMilestoneStatus,
      freeGiftFor,
      selectedFreeGiftOption,
      giftWrapConfig,
      getActiveRuleForItem,
      ruleQualifyingCount,
      calculateDispatchStatus,
      upcomingPickupEvents,
      pickupLabelFor,
      pickupOptionText,
      pickupDetailFor,
      buyingGiftCard,
      pendingPromo,
      runPromo,
      syncPromoBanner,
      schedulePromoRevalidate,
      applyPendingPromo,
      checkAndApplyPromoCode,
      applyPromoCode,
      removePromo,
      applyLoyaltyReward,
      removeLoyaltyReward,
      applyGiftCard,
      checkGiftCardBalance,
      serverErrorCopy,
      trackPromoRejected,
      ticketRoster: (drawer, it, key, idx, esc) =>
        getAttendeesMod()?.roster?.(drawer, it, key, idx, esc, state, attH) || "",
      ticketFooterNote: () => getAttendeesMod()?.footerNoteHtml?.(state.items) || "",
      clearCheckoutError,
      restoreFooterFocus,
      lineControl,
      revealInDrawer,
      syncDockHeight,
      closeDrawer,
      getDrawer,
      getDrawerCtrl: () => drawerCtrl,
      getExpressCtx: () => expressCtx,
      drawerCtx: () => drawerCtx(),
      checkout,
      checkoutButtonLabel,
      syncCheckoutButton,
      isCheckoutBusy: () => !!getCoFlow()?.isBusy?.(),
      syncCartExpressCheckout,
      setExpressCtx: (ctx) => {
        expressCtx = ctx;
      },
      setExpressTotalDue: (val) => {
        if (expressCtx) expressCtx.totalDue = val;
      },
      track,
      totalCount,
      loadModule,
      getOrdersSessionToken,
      onLoyaltySession,
      redeemLoyaltyPoints
    });
    return Object.assign(c, getOpsMod()?.create?.(c));
  };
  var bindDrawer = (mod) => {
    if (!drawerCtrl && mod && isFn(mod.create)) drawerCtrl = mod.create(drawerCtx());
    return drawerCtrl;
  };
  var getDrawer = () => {
    if (!getRewardsMod()) return null;
    if (drawerCtrl) return drawerCtrl;
    var mod = root.YL_CART_DRAWER || cjsReq("./cart-drawer.js");
    var da = root.YL_A11yDrawer || cjsReq("./modules/a11y-drawer.js");
    return mod && da && getOpsMod() ? bindDrawer(mod) : null;
  };
  var ensureLazy = (need, cur, path, key) =>
    !need || cur
      ? Promise.resolve(cur)
      : loadModule(path, key)
          .then((m) => (m && drawerCtrl && render(), m))
          .catch(() => null);
  var ensureMilestonesLoaded = () =>
    ensureLazy(1, getMilestonesMod(), "cart-milestones", "YL_CART_MILESTONES");
  var ensureSavedLoaded = () => ensureLazy(1, getSavedMod(), "cart-saved", "YL_CART_SAVED");
  var ensureSubscribeLoaded = () =>
    ensureLazy(1, getSubMod(), "cart-subscribe", "YL_CART_SUBSCRIBE");
  var ensureCompositeLoaded = () =>
    ensureLazy(
      state.items.some(
        (it) => it?.id === "custom-box" || (!catalogEntry(it?.id) && catalogBundle(it?.id))
      ),
      getCompMod(),
      "cart-composite",
      "YL_CART_COMPOSITE"
    );
  var ensureAttendeesLoaded = () =>
    ensureLazy(state.items.some(isTkt), getAttendeesMod(), "cart-attendees", "YL_CART_ATTENDEES");
  var ensureProductsDataLoaded = () =>
    getCatalog()
      ? Promise.resolve(getCatalog())
      : (isFn(utils.ensureProductsDataLoaded)
          ? utils.ensureProductsDataLoaded()
          : utils.loadModule("products-data", "YL_PRODUCTS", { v: "2.0", script: 1 })
        ).catch(() => null);
  var ensureProductDetailsLoaded = () =>
    root.YL_PRODUCT_DETAILS
      ? Promise.resolve(root.YL_PRODUCT_DETAILS)
      : loadModule("products-details-data", "YL_PRODUCT_DETAILS", { v: "2.0", script: 1 })
          .then((d) => {
            if (d && drawerCtrl && isDrawerOpen()) {
              if (!Object.keys(state.upsellHold || {}).length) state.upsellSlots = [];
              render();
            }
            return d;
          })
          .catch(() => null);
  var warmDrawerDeps = () => {
    ensureMilestonesLoaded();
    ensureCompositeLoaded();
    ensureAttendeesLoaded();
    ensureSavedLoaded();
    ensureSubscribeLoaded();
    ensureProductDetailsLoaded();
  };
  var loadCartDrawer = () => {
    var existing = getDrawer();
    if (existing) {
      warmDrawerDeps();
      var deps = [];
      if (!getCatalog()) deps.push(ensureProductsDataLoaded());
      if (!calendarUpcoming()) deps.push(ensureEventsLoaded());
      return deps.length ? Promise.all(deps).then(() => existing) : Promise.resolve(existing);
    }
    var hasComp = state.items.some(
      (it) => it?.id === "custom-box" || (!catalogEntry(it?.id) && catalogBundle(it?.id))
    );
    var bgLoad = (p, k, guard) =>
      loadModule(p, k)
        .then((m) => (m && (!guard || guard()) && isDrawerOpen() && render(), m))
        .catch(() => null);
    var ready = Promise.all([
      loadModule("cart-drawer", "YL_CART_DRAWER"),
      loadModule("modules/a11y-drawer", "YL_A11yDrawer"),
      loadModule("cart-ops", "YL_CART_OPS"),
      loadModule("cart-milestones", "YL_CART_MILESTONES").catch(() => null),
      hasComp ? bgLoad("cart-composite", "YL_CART_COMPOSITE", () => false) : Promise.resolve(null),
      ensureAttendeesLoaded(),
      ensureEventsLoaded(),
      ensureProductsDataLoaded(),
      loadRewards(),
      state.appliedPromo ? ensurePromoLoaded() : Promise.resolve(null)
    ]).then((mods) => bindDrawer(mods[0]));
    if (!hasComp) bgLoad("cart-composite", "YL_CART_COMPOSITE", () => true);
    ensureSavedLoaded();
    ensureSubscribeLoaded();
    ensureProductDetailsLoaded();
    return ready;
  };
  var isDrawerOpen = () => !!(drawerCtrl && drawerCtrl.isOpen());
  var focusQuietly = (el) => !!a11y?.focusQuietly?.(el);
  var restoreFooterFocus = (sel) => !!drawerCtrl?.restoreFooterFocus?.(sel);
  var lineControl = (key, action) => drawerCtrl?.lineControl?.(key, action) || null;
  var revealInDrawer = (el) => a11y?.scrollIntoViewRespectingMotion?.(el);
  var syncDockHeight = () => drawerCtrl?.syncDockHeight?.();
  var showCartLoadError = (msg) => {
    announce(msg);
    utils.showLazyLoadAlert?.(msg);
  };
  var openDrawer = (opener) => {
    var dm = getDrawer();
    if (dm) {
      warmDrawerDeps();
      return dm.openDrawer(opener);
    }
    var capturedOpener =
      a11y?.pickOpener?.(opener, null) ||
      (typeof document !== "undefined" ? document.activeElement : null);
    var openId = ++pendingOpenId;
    loadCartDrawer().then(
      (d) => {
        if (!d || openId !== pendingOpenId) return;
        var h = a11y?.handoffModalDialog?.(null);
        if (h?.blocked) {
          updateBadges();
          syncPromoBanner();
          if (state.items.length) root.YL_REFRESH_STOCK?.();
          return;
        }
        var target =
          capturedOpener && h?.dialog?.contains?.(capturedOpener)
            ? h.opener || null
            : capturedOpener || h?.opener || null;
        d.openDrawer(target);
      },
      () => {
        showCartLoadError(
          "Couldn't open your cart right now. Please check your connection and try again."
        );
      }
    );
    return true;
  };
  var closeDrawer = () => {
    pendingOpenId++;
    drawerCtrl?.closeDrawer?.();
  };
  function physicalSubtotal(items) {
    var raw = (items || []).reduce((sum, it) => {
      if (shipsNothing(it)) return sum;
      return sum + unitPrice(it, items) * it.qty;
    }, 0);
    return Math.round(raw * 100) / 100;
  }

  var gcBalanceCents = () => getRewardsMod()?.gcBalanceCents?.(state) || 0;
  var cartTotals = () => {
    var m = getRewardsMod();
    if (m) return m.cartTotals(drawerCtx());
    var sub = subtotal(state.items);
    var physSub = physicalSubtotal(state.items);
    var shipThreshold = freeShipThreshold();
    var shippingCost =
      physSub > 0 && !state.isPickup && !(shipThreshold > 0 && physSub >= shipThreshold) ? 10 : 0;
    var gwCfg = giftWrapConfig();
    var giftWrapCost =
      physSub > 0 && state.isGiftOrder && state.giftWrap && gwCfg ? gwCfg.price : 0;
    var goodsSubtotal = Math.round((sub + giftWrapCost) * 100) / 100;
    return {
      subtotal: sub,
      physicalSubtotal: physSub,
      subscribeSavings: 0,
      hasSubscription: state.items.some((it) => it?.subscribe === true),
      giftWrapCost: giftWrapCost,
      goodsSubtotal: goodsSubtotal,
      shippingCost: shippingCost,
      gcDiscount: 0,
      gcShares: [],
      buyingGiftCard: buyingGiftCard(),
      promoEnabled: siteConf().enablePromoCodes !== false,
      promoActive: false,
      promoDiscount: 0,
      loyaltyActive: false,
      loyaltyDiscount: 0,
      minChargeCapped: false,
      estimatedTotal: Math.round((goodsSubtotal + shippingCost) * 100) / 100
    };
  };
  var render = (opts) => {
    var dm = getDrawer();
    if (dm) return dm.render(opts);
    updateBadges();
    syncPromoBanner();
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

  var commitAdd = (line, asked, btn, subscribeInterval) => {
    applyOptionStock(line);
    if (line.id === GIFT_CARD_ID) state.items.forEach((it) => delete it.subscribe);
    if (line.subscribe === true) {
      if (buyingGiftCard()) {
        delete line.subscribe;
      } else {
        if (subscribeInterval) state.subscribeInterval = normSubInterval(subscribeInterval);
        if (state.isPickup) {
          state.isPickup = false;
          state.pickupMarket = "";
        }
      }
    }
    var before = lineQty(line);
    state.items = addToList(state.items, line);
    save();
    updateBadges();
    if (!openDrawer()) flashAdded(btn);
    if (!noteStockCap(line, asked, before)) announceAdded(line.name);
    applyPendingPromo();
  };

  var addItemFromButton = (btn) => {
    var d = btn.dataset;
    var variantLabel = d.itemCustom1Value || "";
    var startQty = startQtyFromAttr(d.itemQuantity);
    var parsedMax = parseInt(d.itemMaxQuantity, 10);
    var item = {
      id: d.itemId,
      name: d.itemName,
      price: parseFloat(d.itemPrice) || 0,
      image: rootRelativeImage(d.itemImage),
      category: d.itemCategories || "",
      variantName: d.itemCustom1Name || "",
      variantLabel: variantLabel,
      variantDelta: deltaForLabel(d.itemCustom1Options, variantLabel),
      maxQty: !isNaN(parsedMax) && parsedMax > 0 ? parsedMax : null,
      qty: startQty
    };
    if (bundleAddBlocked(item)) return;
    if (d.itemId === GIFT_CARD_ID) {
      var presetAmount = /^Preset \$(\d+(?:\.\d{1,2})?)$/.exec(variantLabel.trim());
      if (presetAmount) {
        item.price = Math.min(
          GIFT_CARD_MAX_DOLLARS,
          Math.max(GIFT_CARD_MIN_DOLLARS, parseFloat(presetAmount[1]))
        );
        item.variantDelta = 0;
      }
      item.lineId = newLineId();
      item.giftRecipientEmail = d.itemCustom2Value || "";
      item.giftSenderName = d.itemCustom3Value || "";
      item.giftMessage = d.itemCustom4Value || "";
      item.giftDeliverOn = d.itemCustom5Value || "";
      item.giftTheme = d.itemCustom6Value || "classic";
      item.maxQty = 1;
    }
    commitAdd(item, startQty, btn);
  };

  var attH = {
    lineKey,
    save,
    clearError: () => clearCheckoutError(),
    render,
    focus: focusQuietly
  };

  /* Checkout preflight, redirect guard, express checkout, and Buy Now live in
     lazy assets/js/cart-checkout-flow.js. */
  var coFlow = null;
  var expressCtx = null;
  var coLoading = false;
  var getCoFlow = () => coFlow || (getCoFlowMod() && (coFlow = getCoFlowMod().create(drawerCtx())));
  var loadCoFlow = () =>
    getCoFlow()
      ? Promise.resolve(getCoFlow())
      : loadModule("cart-checkout-flow", "YL_CART_CHECKOUT_FLOW").then(getCoFlow);
  var checkoutButtonLabel = () => getCoFlow()?.checkoutButtonLabel?.() || "Checkout";
  var syncCheckoutButton = () => getCoFlow()?.syncCheckoutButton?.();
  var clearCheckoutError = () => getCoFlow()?.clearCheckoutError?.();
  var resetCheckoutUi = () => getCoFlow()?.resetCheckoutUi?.();
  var withCoFlow = (fn, fb) => {
    if (coLoading) return Promise.resolve(fb);
    var f = getCoFlow();
    if (f) return fn(f);
    coLoading = true;
    return loadCoFlow().then(
      (m) => ((coLoading = false), fn(m)),
      () => {
        coLoading = false;
        showCartLoadError(
          tr(
            "cart.checkoutUnavailable",
            "Sorry, checkout isn't available right now. Please try again in a moment."
          )
        );
        return fb;
      }
    );
  };

  var CART_CSS_HREF = "/assets/css/cart.css";
  var cartCssLoad = null;
  var ensureCartCss = () => {
    if (isFn(root.YL_ENSURE_CSS)) return root.YL_ENSURE_CSS(CART_CSS_HREF);
    if (cartCssLoad) return cartCssLoad;
    var head = typeof document !== "undefined" && document.head;
    if (!head || !isFn(document.createElement)) return Promise.resolve();
    var sel = 'link[rel="stylesheet"][href="' + CART_CSS_HREF + '"]';
    var el = head.querySelector?.(sel) || document.querySelector?.(sel);
    if (el && (el.sheet || el.dataset?.ylLoaded)) return (cartCssLoad = Promise.resolve());
    return (cartCssLoad = new Promise((resolve) => {
      var done = (ok) => {
        if (ok) el.dataset && (el.dataset.ylLoaded = "true");
        else ((cartCssLoad = null), el.parentNode?.removeChild?.(el));
        resolve();
      };
      var isNew = !el;
      if (isNew) {
        el = Object.assign(document.createElement("link"), {
          rel: "stylesheet",
          href: CART_CSS_HREF
        });
      }
      if (isFn(el.addEventListener)) {
        el.addEventListener("load", () => done(true), { once: true });
        el.addEventListener("error", () => done(false), { once: true });
        if (isNew) head.appendChild(el);
      } else {
        if (isNew) head.appendChild(el);
        done(true);
      }
    }));
  };

  var loadModule = (name, globalName, opts) => {
    var css =
      !/^(?:shared-cart|checkout-utils|events-data|event-time-utils|products-details-data|cart-pickup|cart-promo|cart-rewards|modules\/)/.test(
        name
      )
        ? ensureCartCss()
        : null;
    var p = utils.loadModule(name, globalName, opts);
    return css ? Promise.all([p, css]).then((r) => r[0]) : p;
  };
  var loadCheckout = () => loadModule("cart-checkout", "YL_CART_CHECKOUT");
  var loadPromo = () => loadModule("cart-promo", "YL_CART_PROMO");
  var loadPickup = () => loadModule("cart-pickup", "YL_CART_PICKUP");
  var loadRewards = () => loadModule("cart-rewards", "YL_CART_REWARDS");

  var syncCartExpressCheckout = () => {
    var pk = getStripePublishableKey();
    var ex = root.YL_EXPRESS_CHECKOUT;
    if ((!pk && !ex) || (!expressCtx && !ex)) return;
    var f = getCoFlow();
    if (f) return f.syncCartExpressCheckout();
    if (
      !expressCtx ||
      !isDrawerOpen() ||
      Math.round((Number(expressCtx.totalDue) || 0) * 100) < 50
    ) {
      return;
    }
    loadCoFlow()
      .then((m) => m.syncCartExpressCheckout())
      .catch(() => {});
  };

  var initPdpExpressCheckout = () => {
    if (!getStripePublishableKey() || !document.getElementById?.("pdpExpressCheckout")) return;
    var f = getCoFlow();
    if (f) return f.initPdpExpressCheckout();
    loadCoFlow()
      .then((m) => m.initPdpExpressCheckout())
      .catch(() => {});
  };

  var checkout = () => {
    if (state.items.length) withCoFlow((m) => m.checkout());
  };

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
      if (lang && lang !== "en") t.setAttribute("data-yl-localized", lang);
      else t.removeAttribute("data-yl-localized");
      delete t.__ylOriginalAriaLabel;
      t.setAttribute("aria-label", count > 0 ? base + ", " + count : base);
    });
  };

  var announce = (msg) => {
    var el = ensureLiveEl();
    if (el) el.textContent = msg;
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

  /* Drawer gift-card, loyalty, and subscribe handlers live in lazy assets/js/cart-rewards.js. */
  var rewardsLoadError = () => {
    showCartLoadError(
      "Couldn't load cart rewards right now. Please check your connection and try again."
    );
    return false;
  };
  var runRewards = (fn) => {
    var m = getRewardsMod();
    return m ? fn(m) : loadRewards().then(fn, rewardsLoadError);
  };
  var checkGiftCardBalance = (code) => {
    var m = getRewardsMod();
    return m
      ? m.checkGiftCardBalance(code, drawerCtx())
      : loadRewards().then(
          (rm) => rm.checkGiftCardBalance(code, drawerCtx()),
          () =>
            Promise.reject(
              new Error(tr("cart.giftCardDown", "Gift cards can't be checked right now."))
            )
        );
  };
  var toggleSubscribe = (key) => runRewards((m) => m.toggleSubscribe(key, drawerCtx()));
  var setSubscribeInterval = (key, next) =>
    runRewards((m) => m.setSubscribeInterval(key, next, drawerCtx()));

  var addItem = (item) => {
    if (!item || !item.id || bundleAddBlocked(item)) return;
    var line = makeCartLine(item);
    commitAdd(line, line.qty, undefined, item.subscribeInterval);
  };

  var addItems = (itemsArray) => {
    if (!isArr(itemsArray) || !itemsArray.length) return;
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
    updateBadges();
    if (!openDrawer()) flashAdded();
    if (capped.length) showNotice(capped.join(" "));
    else announce(itemsArray.length + " items added to cart");
    applyPendingPromo();
  };

  /* True while the cart holds the gift-card product: a code stays idle
     exactly as it does behind an applied card. */
  var buyingGiftCard = () => {
    return state.items.some((it) => it && String(it.id) === GIFT_CARD_ID);
  };

  var canStack = (list, code) =>
    !!code && (list.some((x) => x.code === code) || list.length < MAX_GIFT_CARDS);
  var applyLoyaltyReward = (rw) => {
    var m = getRewardsMod();
    if (m) return m.applyLoyaltyReward(rw, drawerCtx());
    var code = rw?.valid !== false ? normalizePromoCode(rw?.code) : "";
    if (
      !canStack(state.appliedLoyaltyRewards, code) ||
      !(Math.round(Number(rw.amountOffCents || rw.amountCents)) > 0)
    ) {
      return false;
    }
    loadRewards().then((rm) => rm.applyLoyaltyReward(rw, drawerCtx()), rewardsLoadError);
    return true;
  };
  var removeLoyaltyReward = (code) => runRewards((m) => m.removeLoyaltyReward(code, drawerCtx()));

  var promoCtrl = null;
  var getPromoCtrl = () =>
    promoCtrl || (getPromoMod() && (promoCtrl = getPromoMod().create(drawerCtx())));
  var callPromo = (fn) => {
    var p = getPromoCtrl();
    if (p) return fn(p);
    loadPromo().then(
      () => getPromoCtrl() && fn(getPromoCtrl()),
      () => {}
    );
  };
  var ensurePromoLoaded = () =>
    loadPromo().then(
      (pm) => (getPromoCtrl()?.hydrateStored?.(), pm),
      () => null
    );
  var removePromo = (focusToggle) => callPromo((p) => p.removePromo(focusToggle));
  var applyPromoCode = (v) => {
    var p = getPromoCtrl();
    if (p) return p.applyPromoCode(v);
    if (
      !v ||
      typeof v !== "object" ||
      v.valid === false ||
      !normalizePromoCode(v.code) ||
      !(v.kind === "percent"
        ? Number(v.percentOff) > 0
        : v.kind === "amount" && Number(v.amountOffCents) > 0)
    ) {
      return false;
    }
    callPromo((c) => c.applyPromoCode(v));
    return true;
  };
  var schedulePromoRevalidate = () =>
    (getPromoCtrl() || state.appliedPromo) && callPromo((p) => p.schedulePromoRevalidate());

  var applyGiftCard = (gc) => {
    var m = getRewardsMod();
    if (m) return m.applyGiftCard(gc, drawerCtx());
    var code = gc?.valid !== false && isStr(gc?.code) ? normalizeGiftCardCode(gc.code) : "";
    if (!canStack(state.appliedGiftCards, code) || !(Number(gc.balance) > 0)) return false;
    loadRewards().then((rm) => rm.applyGiftCard(gc, drawerCtx()), rewardsLoadError);
    return true;
  };

  var redeemLoyaltyPoints = (opts) => {
    var m = getRewardsMod();
    return m
      ? m.redeemLoyaltyPoints(opts, drawerCtx())
      : loadRewards().then((rm) => rm.redeemLoyaltyPoints(opts, drawerCtx()));
  };

  var restoreCartFromUrl = (searchStr) => {
    var loc = root.location;
    var search = searchStr !== undefined ? searchStr : loc?.search || "";
    if (!isStr(search) || !search.includes("cart=")) return false;
    var run = (m) =>
      isFn(m?.restore)
        ? m.restore(
            search,
            Object.assign(drawerCtx(), {
              siteConf,
              parseSharedCartParam,
              stripQueryParams,
              tr,
              openDrawer
            })
          )
        : false;
    var mod = sharedMod();
    if (mod) return run(mod);
    if (siteConf().enableShareCart === false && !/recovery=1|replenish=1/.test(search)) {
      return false;
    }
    if (/^\/shop(\.html)?$/.test(loc?.pathname || "")) {
      loadModule("shared-cart", "YL_SHARED_CART")
        .then(run)
        .catch(() => {});
    } else {
      loc?.replace?.(
        "/shop.html" + (search[0] === "?" ? search : "?" + search) + (loc?.hash || "")
      );
    }
    return false;
  };

  var buyNow = (itemOrBtn, btnEl) => withCoFlow((m) => m.buyNow(itemOrBtn, btnEl), false);

  /* ---------------- Init / wiring ---------------- */

  var initialized = false;
  var init = (opts) => {
    opts = opts || {};
    if (initialized && !opts.force) return;
    initialized = true;
    var flushLoadNotice = () => {
      if (!state.loadNotice) return;
      announce(state.loadNotice);
      /* Say it on screen too, not only to the live region (verify-B M-12). */
      state.storageNotice = state.loadNotice;
      state.loadNotice = "";
    };
    load();
    updateBadges();
    if (state.items.length && !getCatalog()) {
      ensureProductsDataLoaded().then((d) => {
        if (!d) return;
        load();
        flushLoadNotice();
        updateBadges();
        if (isDrawerOpen()) render();
      });
    }
    if (state.isPickup && (!calendarUpcoming() || !getPickupMod())) {
      ensureEventsLoaded().then(() => isDrawerOpen() && render());
    }
    if ((state.appliedGiftCards.length || state.appliedLoyaltyRewards.length) && !getRewardsMod()) {
      loadRewards()
        .then((rm) => rm.hydrateStored(drawerCtx()))
        .catch(() => {});
    }
    flushLoadNotice();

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
      if (market && siteCfg.enableLocalPickup !== false) {
        var runPickup = () => getPickupMod()?.applyUrlPickup?.(market, state, save, render);
        if (calendarUpcoming() && getPickupMod()) runPickup();
        else ensureEventsLoaded().then(runPickup);
      }
    }

    if (urlPromo) pendingPromo(urlPromo);
    restoreCartFromUrl();
    if (siteCfg.enablePromoCodes !== false && (urlPromo || pendingPromo() || state.appliedPromo)) {
      callPromo((p) => p.initPromo(urlPromo));
    }

    document.addEventListener("yl-language-changed", () => {
      if (state.storageNotice && state.noticeSpec) state.storageNotice = tr(...state.noticeSpec);
      updateBadges();
      if (isDrawerOpen()) render();
      if (state.appliedPromo || pendingPromo()) syncPromoBanner();
    });

    if (isFn(root.BroadcastChannel)) {
      try {
        if (ordersSessionChannel) ordersSessionChannel.close();
        ordersSessionChannel = new root.BroadcastChannel(ORDERS_SESSION_CHANNEL);
        ordersSessionChannel.addEventListener("message", (ev) => {
          var d = ev && ev.data;
          if (!d) return;
          if (d.type === "clear") applyLoyaltySession("");
          else if (d.type === "session" && isStr(d.token) && d.token.trim()) {
            applyLoyaltySession(d.token.trim());
          }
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
      if (isDrawerOpen() && drawerCtrl?.hasClaimedPage?.()) drawerCtrl.focusDrawer();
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
    updateBadges();
    openDrawer();
    if (noteStockCap(boxLine, 1, before)) return false;
    announce("Custom box added to cart.");
    applyPendingPromo();
    return true;
  };

  var replaceCustomBox = (oldKey, nextBox) => {
    if (!getCompMod()) ensureCompositeLoaded();
    var res = replaceCustomBoxInList(state.items, oldKey, nextBox);
    if (!res.changed) {
      if (res.stockCapped) showNotice(tr("cart.maxReached", "That's all we have of this one."));
      return false;
    }
    state.items = res.items;
    save();
    updateBadges();
    openDrawer();
    announce("Custom box updated" + (getOpsMod()?.compositeSuffix?.(res, cartTotals) || "") + ".");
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
    var prev =
      normalizePromoCode(stGet("sessionStorage", PENDING_PROMO_KEY) || "") || pendingPromoMem;
    if (!arguments.length) return prev;
    pendingPromoMem = val || "";
    stPut("sessionStorage", PENDING_PROMO_KEY, pendingPromoMem);
    if (pendingPromoMem !== prev) root.YL_PROMO_BANNER?.resetPending();
    return pendingPromoMem;
  }

  var runPromo = (fn, fb) =>
    Promise.all([
      loadModule("promo-banner", "YL_PROMO_BANNER"),
      getPromoMod() ? Promise.resolve(getPromoMod()) : loadPromo(),
      getRewardsMod() ? Promise.resolve(getRewardsMod()) : loadRewards().catch(() => null)
    ]).then(
      ([pb]) => fn(pb, getPromoCtrl().bannerCtx()),
      () => (isFn(fb) ? fb() : fb)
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
    ensureCartCss: ensureCartCss,
    whenDrawerReady: () => loadCartDrawer(),
    render: render,
    clear: clear,
    add: addItem,
    addItem: addItem,
    addItems: addItems,
    addCustomBox: addCustomBox,
    replaceCustomBox: replaceCustomBox,
    lineKey: lineKey,
    refreshStock: refreshStock,
    buyNow: buyNow,
    buildBuyNowPayload: (item, opts) => getCheckoutMod()?.buildBuyNowPayload?.(item, opts) ?? null,
    openEmbeddedCheckout: (clientSecret, fallbackUrl) =>
      withCoFlow((f) => f.openEmbeddedCheckout(clientSecret, fallbackUrl), false),
    getStripePublishableKey: getStripePublishableKey,
    serverErrorCopy: serverErrorCopy,
    pickupLabelFor: pickupLabelFor,
    applyGiftCard: applyGiftCard,
    applyPromoCode: applyPromoCode,
    applyLoyaltyReward: applyLoyaltyReward,
    removeLoyaltyReward: removeLoyaltyReward,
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
