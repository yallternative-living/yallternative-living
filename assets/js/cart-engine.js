/**
 * @fileoverview Lazy-loaded cart math, catalog sanitization, stock checks,
 * and add-to-cart / custom-box mutation handlers.
 * Loaded on demand by assets/js/cart.js when the cart has items, ?cart= is
 * present, the drawer opens, or a shopper adds/mutates cart items.
 * Resolved synchronously in Node via CommonJS require("./cart-engine.js").
 */
/* global module, require */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isFn = (v) => typeof v === "function";
  var isStr = (v) => typeof v === "string";
  var isNum = (v) => typeof v === "number";
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;
  var env = () => (typeof window !== "undefined" ? window : root);
  var getUtils = () => env().YL_UTILS || root.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var modOf = (g, f) => () => env()[g] || root[g] || cjsReq("./" + f + ".js");
  var getCompMod = modOf("YL_CART_COMPOSITE", "cart-composite");
  var getAttendeesMod = modOf("YL_CART_ATTENDEES", "cart-attendees");
  var getSubMod = modOf("YL_CART_SUBSCRIBE", "cart-subscribe");

  var utils = getUtils();
  var {
    bundlePriceFor: bundlePriceDollars,
    rootAbsImage: rootRelativeImage,
    getVolumePricingRules,
    bundleMembersAvailable,
    getProductMap: getCartProductMap,
    deltaForLabel,
    tr,
    MAX_QTY,
    GIFT_CARD_ID,
    TICKET_ID_PREFIX,
    shipsNothing,
    clampQty,
    normalizeBundleVariants,
    freeShipThreshold
  } = utils;

  var isTkt = (it) => !!it && String(it.id).startsWith(TICKET_ID_PREFIX);
  var ANY_TICKET = "\u0000any-ticket";
  var GIFT_CARD_MIN_DOLLARS = 10;
  var GIFT_CARD_MAX_DOLLARS = 500;
  var PSEUDO_ITEM_IDS = ["custom-box", GIFT_CARD_ID];

  var getCatalog = () =>
    root?.YL_PRODUCTS || globalThis.window?.YL_PRODUCTS || globalThis.YL_PRODUCTS || null;
  var siteConf = () =>
    (root?.YL_CONTENT || globalThis.window?.YL_CONTENT || globalThis.YL_CONTENT)?.site || {};
  var shopConfig = () => getCatalog()?.shop || {};
  var calendarUpcoming = () => {
    var ev = root?.YL_EVENTS || globalThis.window?.YL_EVENTS || globalThis.YL_EVENTS;
    return isArr(ev?.upcoming) ? ev.upcoming : null;
  };
  var isUnavailableProduct = (p) =>
    !!p && (p.comingSoon === true || p.stock === 0 || p.inStock === false);

  /* ---------------- Composite, bundle, and custom-box variant math ---------------- */

  var bundleVariantKey = (bundleVariants) => {
    var clean = normalizeBundleVariants(bundleVariants);
    if (!clean) return "";
    return Object.keys(clean)
      .sort()
      .map((pid) => pid + "=" + clean[pid])
      .join(";");
  };

  var lineKey = (item) => {
    if (item.id === GIFT_CARD_ID) {
      return item.id + "|" + (item.lineId || item.variantLabel || "");
    }
    if (item.id === "custom-box") {
      var boxKey = bundleVariantKey(item.bundleVariants);
      return item.id + "|" + (item.boxProductIds || []).join(",") + (boxKey ? "|" + boxKey : "");
    }
    var bundleKey = bundleVariantKey(item.bundleVariants);
    if (bundleKey) return item.id + "|" + bundleKey;
    return item.id + "|" + (item.variantLabel || "");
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

  var startQtyFromAttr = (rawQty) => {
    var parsedQty = parseInt(rawQty, 10);
    return !isNaN(parsedQty) && parsedQty > 1 ? Math.min(parsedQty, MAX_QTY) : 1;
  };

  /* ---------------- Volume pricing, option stock & list mutation math ---------------- */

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

  var subtotal = (items) => {
    var raw = (items || []).reduce((sum, it) => sum + unitPrice(it, items) * it.qty, 0);
    return Math.round(raw * 100) / 100;
  };

  var physicalSubtotal = (items) => {
    var raw = (items || []).reduce((sum, it) => {
      if (shipsNothing(it)) return sum;
      return sum + unitPrice(it, items) * it.qty;
    }, 0);
    return Math.round(raw * 100) / 100;
  };

  var totalCount = (items) => (items || []).reduce((n, it) => n + (it ? it.qty || 0 : 0), 0);

  var sharesStockAcrossLines = (item) =>
    !!item && item.id !== GIFT_CARD_ID && item.id !== "custom-box";

  var stockOptionKey = (label) =>
    String(label === null || label === undefined ? "" : label)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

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

  var stockKeyOf = (item) => (item && item.stockKey) || (item && item.id);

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

  /* ---------------- Gift-wrap config and line-item factory ---------------- */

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

  /* ---------------- Stored-cart sanitization and stock refresh ---------------- */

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

  function knownItemIds() {
    var catalog = getCatalog();
    var products = isArr(catalog?.products) ? catalog.products : null;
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
        var boxCfg = getCatalog()?.shop?.customBox;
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

  var refreshStock = (ctx) => {
    if (ctx.isCheckoutInFlight?.()) return;
    var out = recheckLines(ctx.state.items);
    ctx.state.items = out.items;
    if (out.notice) {
      ctx.save();
      ctx.state.storageNotice = out.notice;
      ctx.announce(out.notice);
    }
    if (ctx.isDrawerOpen()) ctx.render();
  };

  /* ---------------- Stock-cap notices & totals fallback ---------------- */

  var lineQty = (items, line) => {
    var key = lineKey(line);
    var found = items.filter((it) => lineKey(it) === key)[0];
    return found ? found.qty : 0;
  };

  var unitsOf = (list, item) => {
    var shelf = stockKeyOf(item);
    return list.reduce(
      (sum, it) => (it && stockKeyOf(it) === shelf ? sum + (parseInt(it.qty, 10) || 0) : sum),
      0
    );
  };

  var stockCapText = (items, line, asked, before) => {
    if (line.id === GIFT_CARD_ID) return "";
    var now = lineQty(items, line);
    if (now - before >= asked) return "";
    var room = roomFor(items, line, line.maxQty);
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
    if (line.maxQty > 0 && unitsOf(items, line) >= line.maxQty) {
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

  var noteStockCap = (line, asked, before, ctx) => {
    var text = stockCapText(ctx.state.items, line, asked, before);
    if (text) ctx.showNotice(text);
    return !!text;
  };

  var cartTotalsFallback = (state, buyingGiftCard) => {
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

  /* ---------------- Interactive add-to-cart & custom-box handlers ---------------- */

  var bundleAddBlocked = (item, ctx) => {
    var liveBundle = catalogBundle(item?.id);
    if (!liveBundle || checkBundleChoices(liveBundle, item.bundleVariants, false)) return false;
    var label = liveBundle.name || item.name || "This set";
    ctx.openDrawer();
    ctx.showNotice(
      tr(
        "tpl.cartSoldOut",
        { item: label },
        label + " is sold out, so it couldn't go in your cart."
      )
    );
    return true;
  };

  var commitAdd = (line, asked, btn, subscribeInterval, ctx) => {
    var state = ctx.state;
    applyOptionStock(line);
    if (line.id === GIFT_CARD_ID) state.items.forEach((it) => delete it.subscribe);
    if (line.subscribe === true) {
      if (ctx.buyingGiftCard()) {
        delete line.subscribe;
      } else {
        if (subscribeInterval) state.subscribeInterval = ctx.normSubInterval(subscribeInterval);
        if (state.isPickup) {
          state.isPickup = false;
          state.pickupMarket = "";
        }
      }
    }
    var before = lineQty(state.items, line);
    state.items = addToList(state.items, line);
    ctx.save();
    ctx.updateBadges();
    if (!ctx.openDrawer()) ctx.flashAdded(btn);
    if (!noteStockCap(line, asked, before, ctx)) ctx.announceAdded(line.name);
    ctx.applyPendingPromo();
  };

  var addItemFromButton = (btn, ctx) => {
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
    if (bundleAddBlocked(item, ctx)) return;
    if (d.itemId === GIFT_CARD_ID) {
      var presetAmount = /^Preset \$(\d+(?:\.\d{1,2})?)$/.exec(variantLabel.trim());
      if (presetAmount) {
        item.price = Math.min(
          GIFT_CARD_MAX_DOLLARS,
          Math.max(GIFT_CARD_MIN_DOLLARS, parseFloat(presetAmount[1]))
        );
        item.variantDelta = 0;
      }
      item.lineId = ctx.newLineId();
      item.giftRecipientEmail = d.itemCustom2Value || "";
      item.giftSenderName = d.itemCustom3Value || "";
      item.giftMessage = d.itemCustom4Value || "";
      item.giftDeliverOn = d.itemCustom5Value || "";
      item.giftTheme = d.itemCustom6Value || "classic";
      item.maxQty = 1;
    }
    var isSub = d.itemSubscribe === "true" && d.itemId !== GIFT_CARD_ID;
    if (isSub) item.subscribe = true;
    commitAdd(item, startQty, btn, isSub ? d.itemSubscribeInterval : undefined, ctx);
  };

  var addItem = (item, ctx) => {
    if (!item || !item.id || bundleAddBlocked(item, ctx)) return;
    var line = makeCartLine(item);
    commitAdd(line, line.qty, undefined, item.subscribeInterval, ctx);
  };

  var addItems = (itemsArray, ctx) => {
    if (!isArr(itemsArray) || !itemsArray.length) return;
    var state = ctx.state;
    var capped = [];
    itemsArray.forEach((item) => {
      if (!item || !item.id || bundleAddBlocked(item, ctx)) return;
      var line = makeCartLine(item);
      applyOptionStock(line);
      var asked = line.qty;
      var before = lineQty(state.items, line);
      state.items = addToList(state.items, line);
      var short = stockCapText(state.items, line, asked, before);
      if (short) capped.push(short);
    });
    ctx.save();
    ctx.updateBadges();
    if (!ctx.openDrawer()) ctx.flashAdded();
    if (capped.length) ctx.showNotice(capped.join(" "));
    else ctx.announce(itemsArray.length + " items added to cart");
    ctx.applyPendingPromo();
  };

  var addCustomBox = (box, ctx) => {
    if (!box || !isArr(box.productIds) || !box.productIds.length) return false;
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
    if (boxChoices.choices) boxLine.bundleVariants = boxChoices.choices;
    var state = ctx.state;
    var before = lineQty(state.items, boxLine);
    state.items = addToList(state.items, boxLine);
    ctx.save();
    ctx.updateBadges();
    ctx.openDrawer();
    if (noteStockCap(boxLine, 1, before, ctx)) return false;
    ctx.announce("Custom box added to cart.");
    ctx.applyPendingPromo();
    return true;
  };

  var replaceCustomBox = (oldKey, nextBox, ctx) => {
    if (!ctx.getCompMod()) ctx.ensureCompositeLoaded();
    var state = ctx.state;
    var res = replaceCustomBoxInList(state.items, oldKey, nextBox);
    if (!res.changed) {
      if (res.stockCapped)
        ctx.showNotice(tr("cart.maxReached", "That's all I have of this one right now."));
      return false;
    }
    state.items = res.items;
    ctx.save();
    ctx.updateBadges();
    ctx.openDrawer();
    ctx.announce(
      "Custom box updated" + (ctx.getOpsMod()?.compositeSuffix?.(res, ctx.cartTotals) || "") + "."
    );
    ctx.applyPendingPromo();
    return true;
  };

  var api = {
    getCatalog,
    isUnavailableProduct,
    lineKey,
    bundleVariantKey,
    bundleVariantMembersFor,
    isOptionSoldOut,
    boxChoiceMembers,
    resolveBoxChoices,
    catalogBundle,
    bundleLinePrice,
    compDeps,
    customBoxLinePrice,
    compositeVariantMembersFor,
    startQtyFromAttr,
    getItemCategory,
    itemMatchesRule,
    ruleQualifyingCount,
    getActiveRuleForItem,
    unitPrice,
    subtotal,
    physicalSubtotal,
    totalCount,
    sharesStockAcrossLines,
    stockOptionKey,
    optionCounted,
    catalogEntry,
    applyOptionStock,
    stockKeyOf,
    compositeMembers,
    unitsOnShelf,
    roomFor,
    findLineIndex,
    addToList,
    changeCompositeVariantInList,
    replaceCustomBoxInList,
    getGiftWrapConfig,
    giftWrapConfig,
    makeCartLine,
    knownItemIds,
    sanitizeStoredItems,
    recheckLines,
    refreshStock,
    lineQty,
    unitsOf,
    stockCapText,
    noteStockCap,
    cartTotalsFallback,
    checkBundleChoices,
    bundleAddBlocked,
    commitAdd,
    addItemFromButton,
    addItem,
    addItems,
    addCustomBox,
    replaceCustomBox
  };

  root.YL_CART_ENGINE = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : this);
