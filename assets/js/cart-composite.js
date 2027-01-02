/**
 * @fileoverview Lazy-loaded composite line (curated bundle & custom box) engine & drawer helpers.
 * Loaded on demand alongside assets/js/cart-drawer.js when the cart drawer opens or edit mode starts.
 */
/* global module */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isNum = (v) => typeof v === "number";
  var isStr = (v) => typeof v === "string";
  var EDIT_BOX_KEY = "yl-edit-box-key";

  var compRes = (items, item, key, changed, merged, stockCapped) => ({
    items,
    item,
    key,
    changed: !!changed,
    merged: !!merged,
    stockCapped: !!stockCapped
  });

  var customBoxLinePrice = (productIds, bundleVariants, deps, catalog) => {
    if (!isArr(productIds) || !productIds.length) return 0;
    var cat = catalog || deps.getCatalog?.() || {},
      byId = deps.getCartProductMap(cat),
      chosen = deps.normalizeBundleVariants(bundleVariants) || {},
      full = 0;
    for (var rawId of productIds) {
      var id = String(rawId),
        p = byId.get(id);
      if (!p || !isNum(p.price)) return null;
      var opt = chosen[id] && p.variants?.options?.find?.((o) => o?.label === chosen[id]);
      full += Math.max(0, p.price + (isNum(opt?.priceDelta) ? opt.priceDelta : 0));
    }
    var rawPct = cat.shop?.customBox?.discountPercent;
    var safePct = Math.min(Math.max(isNum(rawPct) ? rawPct : 0, 0), 90);
    return Math.round(Math.max(0, full) * (1 - safePct / 100) * 100) / 100;
  };

  var compositeVariantMembersFor = (item, ctx, catalog) => {
    if (!item || item.id === "yallternative-gift-card") return [];
    var cat = catalog || ctx.getCatalog?.() || {};
    var chosen = ctx.normalizeBundleVariants?.(item.bundleVariants) || {};
    var ids =
      item.id === "custom-box" ? item.boxProductIds : ctx.catalogBundle?.(item.id, cat)?.productIds;
    return (ctx.boxChoiceMembers?.(ids, cat) || [])
      .filter((m) => m.options.length >= 2)
      .map((m) => ({
        ...m,
        selected:
          (chosen[m.productId] && m.options.find((o) => o.label === chosen[m.productId])?.label) ||
          m.open.find((o) => !o.priceDelta)?.label ||
          m.open[0]?.label ||
          m.options[0].label
      }));
  };

  var placeCompositeLine = (items, idx, orig, updated, deps, catalog) => {
    var list = (items || []).slice(),
      nextKey = deps.lineKey(updated),
      existingIdx = deps.findLineIndex(list, nextKey, idx);
    list[idx] = updated;
    var room = deps.roomFor(list, updated, null, catalog);
    if (room === 0) return compRes((items || []).slice(), orig, deps.lineKey(orig), 0, 0, 1);
    if (existingIdx !== -1) {
      var existing = { ...list[existingIdx] },
        combined = (existing.qty || 1) + (updated.qty || 1);
      existing.qty = deps.clampQty(combined, room);
      list[existingIdx] = existing;
      list.splice(idx, 1);
      return compRes(list, existing, nextKey, 1, 1, room !== null && combined > room);
    }
    var capped = room !== null && (updated.qty || 1) > room;
    if (room > 0) updated.qty = deps.clampQty(updated.qty, room);
    return compRes(list, updated, nextKey, 1, 0, capped);
  };

  var changeCompositeVariantInList = (items, key, memberId, nextLabel, deps, catalog) => {
    var list = (items || []).slice(),
      idx = deps.findLineIndex(list, key),
      orig = idx !== -1 ? list[idx] : null;
    if (!orig || !memberId || !isStr(nextLabel)) return compRes(list, orig, key);
    var cat = catalog || deps.getCatalog?.() || {},
      cur = deps.normalizeBundleVariants(orig.bundleVariants) || {},
      nextChoices = { ...cur, [memberId]: nextLabel },
      nextBV,
      nextPrice = orig.price;
    if (orig.id === "custom-box") {
      var boxOpts = orig.boxProductIds?.includes(memberId)
        ? deps.catalogEntry(memberId, cat)?.variants?.options
        : null;
      var boxOpt = boxOpts?.length >= 2 ? boxOpts.find((o) => o?.label === nextLabel) : null;
      if (!boxOpt || deps.isOptionSoldOut(boxOpt) || cur[memberId] === boxOpt.label)
        return compRes(list, orig, key);
      var resolved = deps.resolveBoxChoices(orig.boxProductIds, nextChoices, cat);
      if (resolved.missing.length) return compRes(list, orig, key);
      nextBV = resolved.choices;
      var cb = customBoxLinePrice(orig.boxProductIds, nextBV, deps, cat);
      if (isNum(cb)) nextPrice = cb;
    } else {
      var bundle = deps.catalogBundle(orig.id, cat),
        member =
          bundle &&
          deps
            .bundleVariantMembersFor(bundle, cat)
            .find((m) => m.productId === memberId && m.options.length >= 2),
        opt = member?.options.find((o) => o?.label === nextLabel);
      if (!opt || deps.isOptionSoldOut(opt) || cur[memberId] === opt.label)
        return compRes(list, orig, key);
      nextBV = deps.normalizeBundleVariants(nextChoices);
      var bp = deps.bundleLinePrice(bundle, nextBV, cat);
      if (bp > 0) nextPrice = bp;
    }
    var updated = { ...orig, price: nextPrice };
    if (nextBV) updated.bundleVariants = nextBV;
    else delete updated.bundleVariants;
    return placeCompositeLine(items, idx, orig, updated, deps, cat);
  };

  var replaceCustomBoxInList = (items, oldKey, nextBox, deps, catalog) => {
    var list = (items || []).slice(),
      idx = deps.findLineIndex(list, oldKey),
      orig = idx !== -1 ? list[idx] : null;
    if (!orig || orig.id !== "custom-box" || !isArr(nextBox?.productIds))
      return compRes(list, orig, oldKey);
    var productIds = nextBox.productIds.map((rawId) => String(rawId || "")).filter(Boolean);
    if (!productIds.length) return compRes(list, orig, oldKey);
    var cat = catalog || deps.getCatalog?.() || {},
      cfg = cat.shop?.customBox;
    if (
      cfg &&
      (productIds.length < (isNum(cfg.minItems) ? cfg.minItems : 1) ||
        productIds.length > (isNum(cfg.maxItems) ? cfg.maxItems : 12))
    )
      return compRes(list, orig, oldKey);
    var hasCat = isArr(cat.products) && cat.products.length > 0;
    if (
      hasCat &&
      productIds.some((id) => {
        var p = deps.catalogEntry(id, cat);
        return !p || p.comingSoon || p.inStock === false || (isNum(p.stock) && p.stock <= 0);
      })
    )
      return compRes(list, orig, oldKey);
    var boxChoices = deps.resolveBoxChoices(productIds, nextBox.choices, cat);
    if (boxChoices.missing.length) return compRes(list, orig, oldKey);
    var computed = hasCat ? customBoxLinePrice(productIds, boxChoices.choices, deps, cat) : null;
    var nextLine = {
      id: "custom-box",
      name: "Build-Your-Own Box (" + productIds.length + " items)",
      price: isNum(computed) ? computed : Number(nextBox.price) || 0,
      image:
        deps.catalogEntry(productIds[0], cat)?.image || orig.image || "assets/img/gift-card.png",
      variantLabel: "",
      variantDelta: 0,
      boxProductIds: productIds,
      qty: orig.qty || 1
    };
    if (boxChoices.choices) nextLine.bundleVariants = boxChoices.choices;
    return placeCompositeLine(items, idx, orig, nextLine, deps, cat);
  };

  var renderCompositeParts = (it, key, helpers) => {
    var { ctx, escapeHtml, formatDelta, tr } = helpers;
    var soldOutTxt = tr("shop.soldOut", "Sold out");
    var renderOpts = (opts, selVal) =>
      opts
        .map((opt) => {
          var so = ctx.isOptionSoldOut(opt);
          var label = opt.label + formatDelta(opt.priceDelta) + (so ? " (" + soldOutTxt + ")" : "");
          return (
            '<option value="' +
            escapeHtml(opt.label) +
            '"' +
            (opt.label === selVal ? " selected" : "") +
            (so ? " disabled" : "") +
            ">" +
            escapeHtml(label) +
            "</option>"
          );
        })
        .join("");
    var lineBundleChoices = ctx.normalizeBundleVariants(it.bundleVariants);
    var members = compositeVariantMembersFor(it, ctx);
    var compositeIds = new Set(members.map((m) => m.productId));
    var lineContents = "";
    if (it.id === "custom-box" && isArr(it.boxProductIds)) {
      lineContents = it.boxProductIds
        .filter((pid) => !compositeIds.has(String(pid)))
        .map((pid) => {
          var boxed = ctx.catalogEntry(pid);
          var picked = lineBundleChoices ? lineBundleChoices[pid] : "";
          return (boxed ? boxed.name : pid) + (picked ? " (" + picked + ")" : "");
        })
        .join(" · ");
    } else if (lineBundleChoices) {
      lineContents = Object.keys(lineBundleChoices)
        .filter((pid) => !compositeIds.has(String(pid)))
        .map((pid) => {
          var member = ctx.catalogEntry(pid);
          return (member ? member.name : pid) + ": " + lineBundleChoices[pid];
        })
        .join(" · ");
    }
    var compositeHTML = members.length
      ? '<div class="yl-cart-composite-variants">' +
        members
          .map((m) => {
            var mAria = tr(
              "tpl.variantFor",
              { variant: m.variantName, product: m.product.name },
              m.variantName + " for " + m.product.name
            );
            var mQty =
              it.id === "custom-box" && isArr(it.boxProductIds)
                ? it.boxProductIds.filter((pid) => String(pid) === m.productId).length
                : 1;
            return (
              '<label class="yl-cart-composite-row"><span class="yl-cart-composite-label">' +
              escapeHtml(
                m.product.name + (mQty > 1 ? " \u00d7" + mQty : "") + " \u2014 " + m.variantName
              ) +
              '</span><span class="yl-select-wrap"><select class="yl-cart-variant-select yl-cart-composite-select" name="cart-composite-variant" data-cart-action="composite-variant" data-key="' +
              escapeHtml(key) +
              '" data-member-id="' +
              escapeHtml(m.productId) +
              '" aria-label="' +
              escapeHtml(mAria) +
              '">' +
              renderOpts(m.options, m.selected) +
              "</select></span></label>"
            );
          })
          .join("") +
        "</div>"
      : "";
    var editBoxBtnHTML =
      it.id === "custom-box"
        ? '<button type="button" class="yl-cart-save-btn yl-cart-edit-box-btn" data-cart-action="edit-box" data-key="' +
          escapeHtml(key) +
          '">Edit box</button>'
        : "";
    var bundleHref =
      it.id && it.id !== "custom-box" && !ctx.catalogEntry?.(it.id) && ctx.catalogBundle?.(it.id)
        ? "/shop.html#gift-sets"
        : "";
    return { lineContents, compositeHTML, editBoxBtnHTML, bundleHref, renderOpts };
  };

  var openEditBox = (key, win, closeDrawer) => {
    try {
      sessionStorage.setItem(EDIT_BOX_KEY, key);
    } catch {
      /* ignore */
    }
    closeDrawer?.();
    if (/^\/shop(\.html)?$/.test(win?.location?.pathname || "")) {
      win.dispatchEvent?.(new win.CustomEvent("yl-edit-custom-box", { detail: { key } }));
    } else {
      win?.location?.assign?.("/shop.html?editBox=1#custom-box-section");
    }
  };

  var api = {
    EDIT_BOX_KEY,
    customBoxLinePrice,
    compositeVariantMembersFor,
    changeCompositeVariantInList,
    replaceCustomBoxInList,
    renderCompositeParts,
    openEditBox
  };

  root.YL_CART_COMPOSITE = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
