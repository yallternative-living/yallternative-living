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
    getProductMap: getCartProductMap,
    pickupLabelFor,
    deltaForLabel,
    tr
  } = utils;
  var a11y = root.YL_A11y || cjsReq("./modules/a11y-focus-live.js");

  var STORAGE_KEY = "yl-cart-v1";
  var ATT_KEY = "yl-cart-attendees-v1";
  var safeSt = (k) => {
    try {
      return typeof globalThis < "u" ? globalThis[k] : root?.[k];
    } catch {
      return null;
    }
  };
  var isTkt = (it) => !!it && String(it.id).startsWith(TICKET_ID_PREFIX);
  var CHECKOUT_URL = "/api/checkout"; // Cloudflare Worker route (workers/checkout.js)
  var GIFT_CARD_THROTTLED = "Too many attempts, try again in a minute.";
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

  var getCompMod = () => root.YL_CART_COMPOSITE || cjsReq("./cart-composite.js");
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

  var cartSignatureOf = (items, giftWrap) => {
    return (
      (items || [])
        .map((it) =>
          [
            it.id,
            it.variantLabel || "",
            it.qty,
            (it.boxProductIds || []).join("+"),
            bundleVariantKey(it.bundleVariants)
          ].join(":")
        )
        .join("|") + (giftWrap ? "|gw" : "")
    );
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
  var MAX_GIFT_CARDS = 5;

  /* assets/js/dispatch.js, shared with the product cards. */
  var dispatch = root.YL_DISPATCH || cjsReq("./dispatch.js") || {};
  var calculateDispatchStatus = dispatch.status;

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

  var getCheckoutMod = () => root.YL_CART_CHECKOUT || cjsReq("./cart-checkout.js");
  var getMilestonesMod = () => root.YL_CART_MILESTONES || cjsReq("./cart-milestones.js");
  var getAttendeesMod = () => root.YL_CART_ATTENDEES || cjsReq("./cart-attendees.js");
  var getShippingMilestones = () =>
    getMilestonesMod()?.getShippingMilestones?.() || [
      { threshold: freeShipThreshold(), reward: "Free Tracked Shipping", icon: "truck" }
    ];
  var freeGiftFor = (physSub) => getMilestonesMod()?.freeGiftFor?.(physSub) || null;
  var selectedFreeGiftOption = (fg) =>
    getMilestonesMod()?.selectedFreeGiftOption?.(fg, state.freeGiftId) || null;
  var calculateMilestoneStatus = (physSub, milestones, isPickup) =>
    getMilestonesMod()?.calculateMilestoneStatus?.(physSub, milestones, isPickup) || null;

  var checkGiftCardBalance = (code) => {
    var mod = getCheckoutMod();
    if (mod) return mod.checkGiftCardBalance(code);
    return loadCheckout().then(
      (co) => co.checkGiftCardBalance(code),
      () =>
        Promise.reject(
          new Error(
            tr(
              "cart.giftCardDown",
              "Gift cards can't be checked right now. Your card is fine; try again in a moment."
            )
          )
        )
    );
  };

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

  var freeShipThreshold = () => {
    var raw = shopConfig().freeShippingThreshold;
    if (raw == null || raw === "") return DEFAULT_FREE_SHIP;
    var n = Number(raw);
    return isFinite(n) ? (n > 0 ? n : 0) : DEFAULT_FREE_SHIP;
  };

  var giftWrapConfig = () =>
    utils.getGiftWrapConfig ? utils.getGiftWrapConfig(shopConfig()) : null;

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
    var run = (co) => {
      var payload = { code: clean, items: co.toCheckoutPayload(items).items };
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
    var mod = getCheckoutMod();
    return mod
      ? run(mod)
      : loadCheckout().then(run, () => {
          throw err("Codes can't be checked right now.", "unavailable");
        });
  };

  var getStripePublishableKey = () => {
    var content = root.YL_CONTENT || globalThis.YL_CONTENT || globalThis.window?.YL_CONTENT;
    var key = isStr(content?.site?.stripePublishableKey)
      ? content.site.stripePublishableKey.trim()
      : "";
    return key.startsWith("pk_") && key.length >= 10 ? key : "";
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
    var checkoutMod = cjsReq("./cart-checkout.js") || {};
    var milestonesMod = cjsReq("./cart-milestones.js") || {};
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
      changeVariantInList,
      changeCompositeVariantInList,
      replaceCustomBoxInList,
      cartSignature: cartSignatureOf,
      setGiftDeliverInList,
      setGiftRecipientInList,
      invalidGiftDeliver,
      invalidGiftRecipient,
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
      normalizeAppliedPromo,
      promoDiscountFor,
      promoReasonClass,
      isFatalPromoReason,
      checkPromoCode,
      generateShareCartUrl: (items) =>
        (root.YL_CART_DRAWER || cjsReq("./cart-drawer.js"))?.generateShareCartUrl?.(
          items,
          normalizeBundleVariants
        ) || "",
      parseSharedCartParam,
      getWalletPoints,
      setWalletPoints,
      redeemLoyaltyPoints,
      freeShipThreshold,
      getShippingMilestones: milestonesMod.getShippingMilestones,
      calculateMilestoneStatus: milestonesMod.calculateMilestoneStatus,
      freeGiftFor: milestonesMod.freeGiftFor,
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
  /* A stored code confirmed within this long is trusted on page load. */
  var PROMO_RECHECK_MS = 15 * 60 * 1000;
  var GIFT_ORDER_KEY = "yl_is_gift_order";
  var GIFT_MESSAGE_KEY = "yl_gift_message";
  var GIFT_WRAP_KEY = "yl_gift_wrap";
  var HIDE_PRICES_KEY = "yl_hide_prices";
  var ORDER_NOTE_KEY = "yl_order_note";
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
    LOYALTY_REWARDS_STORAGE_KEY,
    GIFT_ORDER_KEY,
    GIFT_MESSAGE_KEY,
    GIFT_WRAP_KEY,
    HIDE_PRICES_KEY,
    ORDER_NOTE_KEY,
    PICKUP_KEY,
    PICKUP_MARKET_KEY,
    FREE_GIFT_ID_KEY,
    DECLINE_FREE_GIFT_KEY
  ];

  /* Shown when there are no upcoming markets to choose from (see render()). */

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
        day = new Intl.DateTimeFormat(root.YL_TRANSLATOR?.getCurrentLanguage?.() || "en", {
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
    var list = calendarUpcoming() || [];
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
      var cleaned = recheckLines(
        ((p) => (isArr(p) ? p : isArr(p?.items) ? p.items : []))(
          JSON.parse(lsGet(STORAGE_KEY) || "[]")
        )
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
    state.appliedGiftCards = readJsonKey(GC_STORAGE_KEY, normalizeGiftCards, []);
    state.appliedPromo = readJsonKey(PROMO_STORAGE_KEY, normalizeAppliedPromo, null);
    state.appliedLoyaltyRewards = readJsonKey(
      LOYALTY_REWARDS_STORAGE_KEY,
      normalizeLoyaltyRewards,
      []
    );
    state.isGiftOrder = lsGet(GIFT_ORDER_KEY) === "true";
    state.giftMessage = lsGet(GIFT_MESSAGE_KEY) || "";
    state.giftWrap = lsGet(GIFT_WRAP_KEY) === "true";
    state.hidePrices = lsGet(HIDE_PRICES_KEY) !== "false";
    state.orderNote = lsGet(ORDER_NOTE_KEY) || "";
    state.isPickup = lsGet(PICKUP_KEY) === "true";
    state.pickupMarket = lsGet(PICKUP_MARKET_KEY) || "";
    state.freeGiftId = lsGet(FREE_GIFT_ID_KEY) || "";
    state.declineFreeGift = lsGet(DECLINE_FREE_GIFT_KEY) === "true";
    validatePickupState();
    if (dropped > 0 || state.loadNotice) save();
  };

  var validatePickupState = () => {
    var upcoming = upcomingPickupEvents();
    if (calendarUpcoming() && !upcoming.length) {
      state.isPickup = false;
      state.pickupMarket = "";
    } else if (
      state.pickupMarket &&
      upcoming.length &&
      !upcoming.map(pickupLabelFor).includes(state.pickupMarket)
    ) {
      state.pickupMarket = "";
    }
  };

  var ensureEventsLoaded = () =>
    calendarUpcoming()
      ? Promise.resolve(root.YL_EVENTS)
      : loadModule("events-data", "YL_EVENTS", { v: "2.0", script: 1 })
          .then((ev) => {
            validatePickupState();
            return ev;
          })
          .catch(() => null);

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
        JSON.stringify({ version: STORAGE_VERSION, items: persisted })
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
    lsPut(GIFT_ORDER_KEY, state.isGiftOrder ? "true" : "");
    lsPut(GIFT_MESSAGE_KEY, state.giftMessage);
    lsPut(GIFT_WRAP_KEY, state.giftWrap ? "true" : "");
    lsPut(HIDE_PRICES_KEY, state.hidePrices ? "" : "false");
    lsPut(ORDER_NOTE_KEY, state.orderNote);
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

  var normalizeLoyaltyReward = (rw) => {
    if (!rw || typeof rw !== "object" || rw.valid === false) return null;
    var code = normalizePromoCode(rw.code);
    var c = Math.round(Number(rw.amountOffCents || rw.amountCents));
    return code && isFinite(c) && c > 0 ? { code, amountOffCents: c, valid: true } : null;
  };

  var normalizeLoyaltyRewards = (raw) => {
    var out = [];
    (isArr(raw) ? raw : raw ? [raw] : []).forEach((x) => {
      if (out.length >= MAX_GIFT_CARDS) return;
      var rw = normalizeLoyaltyReward(x);
      if (rw && !out.some((r) => r.code === rw.code)) out.push(rw);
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
  var onLoyaltySession = (tok) => {
    setOrdersSessionToken(tok);
    state.loyaltySignInOpen = false;
    state.loyaltyLoading = false;
    state.loyaltyLoadError = "";
    if (!tok) root.YL_LOYALTY_DRAWER?.reset?.();
    try {
      ordersSessionChannel?.postMessage(tok ? { type: "session", token: tok } : { type: "clear" });
    } catch {
      /* ignore */
    }
    if (!tok) render();
  };
  var trackPromoRejected = (reason) => {
    track("Promo Code Rejected", { reason: promoReasonClass(reason) });
  };
  var drawerCtx = () => ({
    state,
    save,
    updateBadges,
    announce,
    announceAdded,
    ensureLiveEl,
    addToList,
    makeCartLine,
    lineKey,
    unitPrice,
    subtotal,
    physicalSubtotal,
    gcBalanceCents,
    cartTotals,
    roomFor,
    optionCounted,
    isOptionSoldOut,
    shipsNothing,
    catalogEntry,
    catalogBundle,
    getCatalog,
    normalizeBundleVariants,
    boxChoiceMembers,
    normalizePromoCode,
    promoDiscountFor,
    getShippingMilestones,
    calculateMilestoneStatus,
    freeGiftFor,
    selectedFreeGiftOption,
    giftWrapConfig,
    getActiveRuleForItem,
    ruleQualifyingCount,
    calculateDispatchStatus,
    upcomingPickupEvents,
    pickupOptionText,
    pickupDetailFor,
    giftRecipientErr,
    buyingGiftCard,
    pendingPromo,
    runPromo,
    syncPromoBanner,
    schedulePromoRevalidate,
    applyPendingPromo,
    applyPromoCode,
    removePromo,
    applyLoyaltyReward,
    removeLoyaltyReward,
    applyGiftCard,
    checkGiftCardBalance,
    serverErrorCopy,
    trackPromoRejected,
    changeQty,
    changeVariant,
    changeCompositeVariant,
    setGiftDeliverOn,
    setGiftRecipientEmail,
    ticketRoster: (drawer, it, key, idx, esc) =>
      getAttendeesMod()?.roster?.(drawer, it, key, idx, esc, state, attH) || "",
    ticketFooterNote: () => getAttendeesMod()?.footerNoteHtml?.(state.items) || "",
    saveForLater,
    armUndoTimer,
    removeLine,
    undoRemove,
    checkout,
    checkoutButtonLabel,
    syncCheckoutButton,
    isCheckoutBusy: () => checkoutInFlight || checkoutPhase === "redirecting",
    syncCartExpressCheckout,
    setExpressCtx: (ctx) => {
      lastExpressCtx = ctx;
    },
    setExpressTotalDue: (val) => {
      if (lastExpressCtx) lastExpressCtx.totalDue = val;
    },
    track,
    totalCount,
    loadModule,
    getOrdersSessionToken,
    onLoyaltySession,
    redeemLoyaltyPoints
  });
  var bindDrawer = (mod) => {
    if (!drawerCtrl && mod && isFn(mod.create)) drawerCtrl = mod.create(drawerCtx());
    return drawerCtrl;
  };
  var getDrawer = () => {
    if (drawerCtrl) return drawerCtrl;
    var mod = root.YL_CART_DRAWER || cjsReq("./cart-drawer.js");
    var da = root.YL_A11yDrawer || cjsReq("./modules/a11y-drawer.js");
    return mod && da ? bindDrawer(mod) : null;
  };
  var ensureLazy = (need, cur, path, key) =>
    !need || cur
      ? Promise.resolve(cur)
      : loadModule(path, key)
          .then((m) => (m && drawerCtrl && render(), m))
          .catch(() => null);
  var ensureMilestonesLoaded = () =>
    ensureLazy(1, getMilestonesMod(), "cart-milestones", "YL_CART_MILESTONES");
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
  var loadCartDrawer = () => {
    var existing = getDrawer();
    if (existing) {
      ensureMilestonesLoaded();
      ensureCompositeLoaded();
      ensureAttendeesLoaded();
      return calendarUpcoming()
        ? Promise.resolve(existing)
        : ensureEventsLoaded().then(() => existing);
    }
    var hasComp = state.items.some(
      (it) => it?.id === "custom-box" || (!catalogEntry(it?.id) && catalogBundle(it?.id))
    );
    var compP = loadModule("cart-composite", "YL_CART_COMPOSITE")
      .then((m) => {
        if (m && !hasComp && isDrawerOpen()) render();
        return m;
      })
      .catch(() => null);
    return Promise.all([
      loadModule("cart-drawer", "YL_CART_DRAWER"),
      loadModule("modules/a11y-drawer", "YL_A11yDrawer"),
      loadModule("cart-milestones", "YL_CART_MILESTONES").catch(() => null),
      hasComp ? compP : Promise.resolve(null),
      ensureAttendeesLoaded(),
      ensureEventsLoaded()
    ]).then((mods) => bindDrawer(mods[0]));
  };
  var isDrawerOpen = () => !!(drawerCtrl && drawerCtrl.isOpen());
  var footQuery = (sel) => drawerCtrl?.footQuery?.(sel) || null;
  var focusQuietly = (el) => !!a11y?.focusQuietly?.(el);
  var restoreFooterFocus = (sel) => !!drawerCtrl?.restoreFooterFocus?.(sel);
  var lineControl = (key, action) => drawerCtrl?.lineControl?.(key, action) || null;
  var restoreLineFocus = (key, action, memberId) =>
    !!drawerCtrl?.restoreLineFocus?.(key, action, memberId);
  var focusIsIn = (sel) => (a11y?.focusIsIn ? a11y.focusIsIn(sel) : true);
  var revealInDrawer = (el) => a11y?.scrollIntoViewRespectingMotion?.(el);
  var syncDockHeight = () => drawerCtrl?.syncDockHeight?.();
  var focusedFooterId = () => drawerCtrl?.focusedFooterId?.() || "";
  var promoCopy = (reason, verdict) => {
    var dm = getDrawer() || root.YL_CART_DRAWER;
    if (dm && isFn(dm.promoCopy)) return dm.promoCopy(reason, verdict);
    var fb = verdict && isStr(verdict.error) ? verdict.error : "";
    return (
      fb || tr("cart.promoUnavailable", "Codes can't be checked right now. Try again in a moment.")
    );
  };
  var promoGiftCardPurchaseNotice = () => {
    var dm = getDrawer() || root.YL_CART_DRAWER;
    if (dm && isFn(dm.promoGiftCardPurchaseNotice)) return dm.promoGiftCardPurchaseNotice();
    return tr(
      "cart.promoGiftCardPurchase",
      "Codes can't be used to buy gift cards. Take the gift card out of the cart to use one."
    );
  };
  var showCartLoadError = (msg) => {
    announce(msg);
    if (typeof document === "undefined" || !document.body) return;
    var el = document.getElementById("yl-lazy-load-alert");
    if (!el) {
      el = document.createElement("div");
      el.id = "yl-lazy-load-alert";
      el.setAttribute("role", "alert");
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(el._ylHideT);
    el._ylHideT = setTimeout(() => {
      el.hidden = true;
    }, 5000);
  };
  var openDrawer = (opener) => {
    var dm = getDrawer();
    if (dm) {
      ensureMilestonesLoaded();
      ensureCompositeLoaded();
      ensureAttendeesLoaded();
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
    var promoCents = Math.round(promoDiscount * 100);
    var promoCode = promoActive ? normalizePromoCode(state.appliedPromo.code) : "";
    var dedupedRewards =
      promoEnabled && !buyingGC
        ? state.appliedLoyaltyRewards.filter((r) => !promoCode || r.code !== promoCode)
        : [];
    var loyaltyActive = dedupedRewards.length > 0;
    var rawLoyaltyCents = loyaltyActive
      ? dedupedRewards.reduce((s, r) => s + (r.amountOffCents || 0), 0)
      : 0;
    var loyaltyCents = Math.min(Math.max(0, goodsCents - promoCents), rawLoyaltyCents);

    var remGoodsCents = Math.max(0, goodsCents - promoCents - loyaltyCents);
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
    var minChargeCapped = false;
    if (
      !gcDiscountCents &&
      ((promoActive && loyaltyActive) || dedupedRewards.length >= 2) &&
      maxCoverableCents > 0 &&
      maxCoverableCents < 50
    ) {
      loyaltyCents = Math.max(0, loyaltyCents - (50 - maxCoverableCents));
      maxCoverableCents = Math.max(0, goodsCents - promoCents - loyaltyCents) + shipCents;
      minChargeCapped = true;
    }
    var gcDiscount = gcDiscountCents / 100;
    return {
      subtotal: sub,
      physicalSubtotal: physSub,
      giftWrapCost: giftWrapCost,
      goodsSubtotal: goodsCents / 100,
      shippingCost: shippingCost,
      gcDiscount: gcDiscount,
      gcShares: gcShares,
      buyingGiftCard: buyingGC,
      promoEnabled: promoEnabled,
      promoActive: promoActive,
      promoDiscount: promoDiscount,
      loyaltyActive: loyaltyActive,
      loyaltyDiscount: loyaltyCents / 100,
      minChargeCapped: minChargeCapped,
      estimatedTotal: Math.max(0, (maxCoverableCents - gcDiscountCents) / 100)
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
    updateBadges();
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

  var compositeSuffix = (res) =>
    (res.merged ? ", merged with matching item" : "") +
    (res.stockCapped ? ", quantity adjusted to available stock" : "") +
    ", estimated total " +
    money(cartTotals().estimatedTotal);

  var changeCompositeVariant = (key, memberId, nextLabel) => {
    if (!getCompMod()) ensureCompositeLoaded();
    var res = changeCompositeVariantInList(state.items, key, memberId, nextLabel);
    if (!res.changed) {
      render();
      if (res.stockCapped) announce(tr("cart.maxReached", "That's all we have of this one."));
      restoreLineFocus(key, "composite-variant", memberId);
      return false;
    }
    state.items = res.items;
    save();
    render();
    restoreLineFocus(res.key, "composite-variant", memberId);
    announce(
      (catalogEntry(memberId)?.name || res.item.name) +
        " updated to " +
        nextLabel +
        compositeSuffix(res)
    );
    applyPendingPromo();
    return true;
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

  var attH = {
    lineKey,
    save,
    clearError: clearCheckoutError,
    render,
    focus: focusQuietly
  };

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
      state.orderNote = "";
      state.orderNoteOpen = false;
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
  var stripStoredAttendees = () => {
    stPut("sessionStorage", ATT_KEY, "");
    getAttendeesMod()?.stripStoredAttendees?.(state.items, STORAGE_KEY, STORAGE_VERSION);
  };

  var markRedirecting = (onReset) => {
    checkoutPhase = "redirecting";
    activeBuyNowRestore = isFn(onReset) ? onReset : null;
    stripStoredAttendees();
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
        if (ok) {
          if (el.dataset) el.dataset.ylLoaded = "true";
        } else {
          cartCssLoad = null;
          el.parentNode?.removeChild?.(el);
        }
        resolve();
      };
      var isNew = !el;
      if (isNew) {
        el = document.createElement("link");
        el.rel = "stylesheet";
        el.href = CART_CSS_HREF;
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
    var css = !/^(?:shared-cart|checkout-utils|events-data|modules\/)/.test(name)
      ? ensureCartCss()
      : null;
    var p = utils.loadModule(name, globalName, opts);
    return css ? Promise.all([p, css]).then((r) => r[0]) : p;
  };
  var loadCheckout = () => loadModule("cart-checkout", "YL_CART_CHECKOUT");

  var lastExpressCtx = null;

  var checkoutCtx = () =>
    Object.assign(drawerCtx(), {
      siteConf,
      checkoutUrl: CHECKOUT_URL,
      render,
      promoCodeToSend,
      loyaltyRewardCodesToSend,
      freeShipThreshold,
      promoReasonClass,
      isFatalPromoReason,
      promoCopy,
      addItem,
      resolvePdpPromo,
      invalidGiftDeliver,
      invalidGiftRecipient,
      validateTicketAttendees: () =>
        !!getAttendeesMod()?.focusInvalidAttendee?.(state.items, lineKey, {
          onInvalid: (bad) => {
            state.rosterValidated = true;
            render();
            showCheckoutError(bad.error);
          },
          reveal: revealInDrawer,
          focus: focusQuietly
        }),
      lineControl,
      revealInDrawer,
      focusQuietly,
      isDrawerOpen,
      restoreFooterFocus,
      syncDockHeight,
      closeDrawer,
      startQtyFromAttr,
      setCheckoutStarting: () => {
        checkoutInFlight = true;
        checkoutPhase = "starting";
      },
      settleCheckout: () => {
        checkoutInFlight = false;
        checkoutPhase = "";
      },
      setInFlight: (v) => {
        checkoutInFlight = !!v;
      },
      clearRedirectGuard,
      markRedirecting,
      stripStoredAttendees,
      clearRestore: (fn) => {
        if (activeBuyNowRestore === fn) activeBuyNowRestore = null;
      },
      clearCheckoutError,
      genericCheckoutError,
      showCheckoutError,
      track,
      getExpressCtx: () => lastExpressCtx
    });

  var syncCartExpressCheckout = () => {
    var pk = getStripePublishableKey();
    var ex = root.YL_EXPRESS_CHECKOUT;
    if (!pk && !ex) return;
    if (!lastExpressCtx && !ex) return;
    var mod = getCheckoutMod();
    if (mod) return mod.syncCartExpressCheckout(checkoutCtx());
    if (
      !lastExpressCtx ||
      !isDrawerOpen() ||
      Math.round((Number(lastExpressCtx.totalDue) || 0) * 100) < 50
    ) {
      return;
    }
    loadCheckout()
      .then((co) => co.syncCartExpressCheckout(checkoutCtx()))
      .catch(() => {});
  };

  var initPdpExpressCheckout = () => {
    if (!getStripePublishableKey() || !document.getElementById?.("pdpExpressCheckout")) {
      return;
    }
    var mod = getCheckoutMod();
    if (mod) return mod.initPdpExpressCheckout(checkoutCtx());
    loadCheckout()
      .then((co) => co.initPdpExpressCheckout(checkoutCtx()))
      .catch(() => {});
  };

  var checkout = () => {
    if (!state.items.length || checkoutInFlight || checkoutPhase === "redirecting") return;
    var hasTkt = state.items.some(isTkt),
      needEv = state.isPickup && !calendarUpcoming(),
      needAtt = hasTkt && !getAttendeesMod(),
      mod = getCheckoutMod();
    if (mod && !needEv && !needAtt) return mod.checkout(checkoutCtx());
    checkoutInFlight = true;
    checkoutPhase = "starting";
    syncCheckoutButton();
    clearCheckoutError();
    Promise.all([
      mod || loadCheckout(),
      needEv && ensureEventsLoaded(),
      needAtt && ensureAttendeesLoaded()
    ]).then(
      (res) => {
        checkoutInFlight = false;
        checkoutPhase = "";
        if (
          hasTkt &&
          !getAttendeesMod() &&
          state.items.some((it) => isTkt(it) && (it.qty > 1 || it.attendees?.length))
        ) {
          syncCheckoutButton();
          showCheckoutError(
            tr("cart.attendeesLoadFailed", "Could not load attendee details. Please try again.")
          );
          return;
        }
        res[0].checkout(checkoutCtx());
      },
      () => {
        checkoutInFlight = false;
        checkoutPhase = "";
        syncCheckoutButton();
        showCheckoutError(genericCheckoutError());
      }
    );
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

  var showCheckoutError = (msg) => {
    var footEl = drawerCtrl?.getFootEl?.();
    if (!footEl) {
      showCartLoadError(msg);
      return;
    }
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
    if (drawerCtrl?.getDrawer?.()?.hasAttribute?.("data-yl-dock-tall")) {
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
    var line = makeCartLine(item);
    var askedQty = line.qty;
    applyOptionStock(line);
    var before = lineQty(line);
    state.items = addToList(state.items, line);
    save();
    updateBadges();
    if (!openDrawer()) flashAdded();
    if (!noteStockCap(line, askedQty, before)) announceAdded(item.name);
    applyPendingPromo();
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

  var promoCodeToSend = () => {
    return siteConf().enablePromoCodes === false || !state.appliedPromo || buyingGiftCard()
      ? null
      : state.appliedPromo.code;
  };

  var loyaltyRewardCodesToSend = () =>
    siteConf().enablePromoCodes === false || !state.appliedLoyaltyRewards.length || buyingGiftCard()
      ? null
      : state.appliedLoyaltyRewards.map((r) => r.code);

  var applyLoyaltyReward = (rw) => {
    var normalized = normalizeLoyaltyReward(rw);
    if (!normalized) return false;
    var idx = state.appliedLoyaltyRewards.findIndex((r) => r.code === normalized.code);
    if (idx !== -1) state.appliedLoyaltyRewards[idx] = normalized;
    else if (state.appliedLoyaltyRewards.length >= MAX_GIFT_CARDS) return false;
    else state.appliedLoyaltyRewards.push(normalized);
    save();
    render();
    announce(
      "Alt-Points reward " +
        normalized.code +
        " applied (" +
        money(normalized.amountOffCents / 100) +
        " off)"
    );
    return true;
  };

  var removeLoyaltyReward = (code) => {
    var clean = normalizePromoCode(code);
    state.appliedLoyaltyRewards = clean
      ? state.appliedLoyaltyRewards.filter((r) => r.code !== clean)
      : [];
    save();
    render();
    announce("Alt-Points reward removed");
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
    var off = money(promoDiscountFor(normalized, cartTotals().goodsSubtotal));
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
  var cartSignature = (items) => cartSignatureOf(items, state.isGiftOrder && state.giftWrap);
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
    var ctx = {
      sessionToken: getOrdersSessionToken(),
      tr,
      applyPromoCode,
      applyRw: applyLoyaltyReward,
      onSession: onLoyaltySession
    };
    var mod = root.YL_LOYALTY_DRAWER || cjsReq("./loyalty-drawer.js");
    if (mod && isFn(mod.redeem)) return mod.redeem(opts, ctx);
    return loadModule("loyalty-drawer", "YL_LOYALTY_DRAWER").then((m) => m.redeem(opts, ctx));
  }

  var restoreCartFromUrl = (searchStr) => {
    var loc = root.location;
    var search = searchStr !== undefined ? searchStr : loc?.search || "";
    if (!isStr(search) || !search.includes("cart=")) return false;
    var run = (m) =>
      isFn(m?.restore)
        ? m.restore(
            search,
            Object.assign(checkoutCtx(), {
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

  var buyNow = (itemOrBtn, btnEl) => {
    if (checkoutInFlight || checkoutPhase === "redirecting") return Promise.resolve(false);
    var mod = getCheckoutMod();
    if (mod) return mod.buyNow(checkoutCtx(), itemOrBtn, btnEl);
    checkoutInFlight = true;
    return loadCheckout().then(
      (co) => {
        checkoutInFlight = false;
        return co.buyNow(checkoutCtx(), itemOrBtn, btnEl);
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
    updateBadges();
    if (state.isPickup && !calendarUpcoming()) {
      ensureEventsLoaded().then(() => isDrawerOpen() && render());
    }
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
      var applyUrlPickup = () => {
        var matchedPickup = resolvePickupMarket(market);
        if (matchedPickup) {
          state.isPickup = true;
          state.pickupMarket = matchedPickup;
          save();
          render();
        }
      };
      if (market && siteCfg.enableLocalPickup !== false) {
        if (calendarUpcoming()) applyUrlPickup();
        else ensureEventsLoaded().then(applyUrlPickup);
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
          if (d.type === "clear") {
            setOrdersSessionToken("");
            root.YL_LOYALTY_DRAWER?.reset?.();
            state.loyaltySignInOpen = false;
            state.loyaltyLoading = false;
            state.loyaltyLoadError = "";
            render();
            return;
          }
          if (d.type !== "session" || !isStr(d.token) || !d.token.trim()) return;
          setOrdersSessionToken(d.token.trim());
          state.loyaltySignInOpen = false;
          state.loyaltyLoading = false;
          state.loyaltyLoadError = "";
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
    announce("Custom box updated" + compositeSuffix(res) + ".");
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
      promoGoodsSubtotal: () => cartTotals().goodsSubtotal,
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
    openEmbeddedCheckout: (clientSecret, fallbackUrl) => {
      var mod = getCheckoutMod();
      if (mod) return mod.openEmbeddedCheckout(checkoutCtx(), clientSecret, fallbackUrl);
      return loadCheckout().then((co) =>
        co.openEmbeddedCheckout(checkoutCtx(), clientSecret, fallbackUrl)
      );
    },
    getStripePublishableKey: getStripePublishableKey,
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
