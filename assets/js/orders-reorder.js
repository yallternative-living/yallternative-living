/* global module */
/**
 * @fileoverview On-demand catalog rebuilding and reorder engine for orders.html
 * and order-status.html. Loaded lazily by assets/js/orders.js on Reorder click
 * and when post-auth item rows need live catalog status via cartLinesFor().
 *
 * SECURITY INVARIANT: Uses DOM APIs + textContent exclusively (zero innerHTML)
 * and never logs or writes session/magic-link tokens to URLs or analytics.
 */
(function (root) {
  "use strict";

  var isFn = (x) => typeof x === "function";
  var isArr = Array.isArray;

  function create(ctx) {
    var el = ctx.el;
    var mkBtn = ctx.mkBtn;
    var label = ctx.label;
    var tr = ctx.tr;
    var siteFlagEnabled = ctx.siteFlagEnabled;
    var txt = (s) => document.createTextNode(s);
    var add = (p, ...kids) => {
      for (var k of kids) if (k) p.appendChild(k);
      return p;
    };
    var attr = (n, k, v) => {
      n.setAttribute(k, v);
      return n;
    };
    var aEl = (cls, text, href) => attr(el("a", cls, text), "href", href);

    function catalogProduct(id) {
      var cat = window.YL_PRODUCTS || {};
      var list = isArr(cat.products) ? cat.products : [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === id) return list[i];
      }
      return null;
    }

    function catalogBundle(id) {
      var bare = String(id || "").replace(/^bundle-/, "");
      if (!bare) return null;
      var cat = window.YL_PRODUCTS || {};
      var list = isArr(cat.bundles) ? cat.bundles : [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === bare) return list[i];
      }
      return null;
    }

    function isUnavailableEntry(entry) {
      return (
        !entry ||
        entry.inStock === false ||
        entry.comingSoon === true ||
        (typeof entry.stock === "number" && entry.stock <= 0)
      );
    }

    function isOptionUnavailable(opt) {
      return (
        !opt ||
        opt.inStock === false ||
        opt.soldOut === true ||
        (typeof opt.stock === "number" && opt.stock <= 0)
      );
    }

    function matchVariantOption(options, wanted) {
      var clean = String(wanted || "").trim();
      if (!clean) return null;
      for (var k = 0; k < options.length; k++) {
        var o = options[k] || {};
        if (o.label === clean || o.name === clean || o.id === clean) return o;
      }
      return null;
    }

    function isKitLine(line) {
      var kind = String((line && line.kind) || "");
      var pid = String((line && line.productId) || "");
      return (
        kind === "gift-set" ||
        kind === "bundle" ||
        kind === "custom-box" ||
        pid === "custom-box" ||
        Boolean(pid && catalogBundle(pid))
      );
    }

    function liveBundlePrice(bundle, baseSum, deltaSum) {
      var utils = window.YL_UTILS;
      if (utils && isFn(utils.bundlePriceFor)) {
        return utils.bundlePriceFor(bundle, baseSum, deltaSum);
      }
      var explicit = Number(bundle.price);
      if (explicit > 0) return Math.round((explicit + deltaSum) * 100) / 100;
      var pct = Number(bundle.discountPercent) || 0;
      return Math.round((baseSum + deltaSum) * (1 - pct / 100) * 100) / 100;
    }

    function safeProductHref(id) {
      var s = String(id || "").trim();
      return /^[a-z0-9-]+$/i.test(s) ? "/products/" + s + ".html" : "";
    }

    function makeNotifyBtn(d, displayName) {
      var labelName = displayName || d.name || d.productName || d.productId;
      var b = mkBtn(
        "btn btn-outline btn-sm orders-notify-btn yl-notify-toggle",
        tr("orders.notifyMe", "Notify me")
      );
      attr(b, "data-notify-for", String(d.productId || ""));
      if (d.variant) attr(b, "data-notify-variant", String(d.variant));
      if (d.productName) attr(b, "data-notify-name", String(d.productName));
      if (d.productImage) attr(b, "data-notify-image", String(d.productImage));
      label(
        b,
        tr(
          "orders.notifyMeAria",
          { item: labelName },
          "Notify me when " + labelName + " is back in stock"
        )
      );
      return b;
    }

    function skipRes(name, productId, variant, reason, opts) {
      var o = opts || {};
      return {
        ok: false,
        entry: o.entry || null,
        detail: {
          name: name,
          productId: productId,
          variant: variant || "",
          reason: reason,
          unavailableMembers: o.missing || [],
          isKit: Boolean(o.kit),
          canNotify: Boolean(o.notify),
          productName: (o.entry && o.entry.name) || "",
          productImage: (o.entry && o.entry.image) || ""
        }
      };
    }

    function kitFail(reason, missing) {
      return { cartLine: null, reason: reason, unavailableMembers: missing || [] };
    }

    function savedVariantsOf(line) {
      return line.bundleVariants &&
        typeof line.bundleVariants === "object" &&
        !isArr(line.bundleVariants)
        ? line.bundleVariants
        : {};
    }

    function pickMemberOpt(member, pid, saved, allowSingle, missing, picked) {
      var opts = member.variants && isArr(member.variants.options) ? member.variants.options : null;
      if (!opts || !opts.length) return { ok: true, delta: 0, picked: false };
      var opt = matchVariantOption(opts, saved[pid]);
      if (allowSingle && !opt && !saved[pid]) {
        var open = opts.filter((o) => !isOptionUnavailable(o));
        if (open.length === 1) opt = open[0];
      }
      if (isOptionUnavailable(opt)) {
        var vLabel = String(saved[pid] || "").trim();
        missing.push((member.name || pid) + (vLabel ? " (" + vLabel + ")" : ""));
        return { ok: false, delta: 0, picked: false };
      }
      picked[pid] = opt.label || String(saved[pid]).trim();
      return {
        ok: true,
        delta: typeof opt.priceDelta === "number" ? opt.priceDelta : 0,
        picked: true
      };
    }

    function rebuildBundleCartLine(line, bundle) {
      if (isUnavailableEntry(bundle) || !isArr(bundle.productIds) || !bundle.productIds.length) {
        return kitFail("kit_unavailable");
      }
      var saved = savedVariantsOf(line);
      var picked = {};
      var hasPicked = false;
      var baseSum = 0;
      var deltaSum = 0;
      var firstMember = null;
      var missing = [];
      for (var m = 0; m < bundle.productIds.length; m++) {
        var pid = String(bundle.productIds[m] || "");
        var member = catalogProduct(pid);
        if (isUnavailableEntry(member)) {
          missing.push((member && member.name) || pid);
          continue;
        }
        if (!firstMember) firstMember = member;
        baseSum += Number(member.originalPrice) || Number(member.price) || 0;
        var pick = pickMemberOpt(member, pid, saved, false, missing, picked);
        if (!pick.ok) continue;
        if (pick.picked) hasPicked = true;
        deltaSum += pick.delta;
      }
      if (missing.length) return kitFail("kit_member_unavailable", missing);
      var cartLine = {
        id: "bundle-" + bundle.id,
        name: bundle.name || line.name || bundle.id,
        price: liveBundlePrice(bundle, baseSum, deltaSum),
        image: bundle.image || (firstMember && firstMember.image) || "",
        category: bundle.category || "",
        qty: Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1
      };
      if (hasPicked) cartLine.bundleVariants = picked;
      return { cartLine: cartLine, reason: "", unavailableMembers: [] };
    }

    function rebuildCustomBoxCartLine(line) {
      var ids = isArr(line.boxProductIds)
        ? line.boxProductIds.map((id) => String(id || "").trim()).filter(Boolean)
        : [];
      var cfg = (window.YL_PRODUCTS || {}).shop?.customBox;
      if (
        !ids.length ||
        !cfg ||
        !siteFlagEnabled("enableCustomBoxBuilder") ||
        ids.length < (Number(cfg.minItems) || 3) ||
        ids.length > (Number(cfg.maxItems) || 5)
      ) {
        return kitFail("kit_unavailable");
      }
      var eligible = isArr(cfg.eligibleCategories) ? cfg.eligibleCategories : [];
      var saved = savedVariantsOf(line);
      var picked = {};
      var hasPicked = false;
      var sum = 0;
      var firstMember = null;
      var missing = [];
      var neededByPid = Object.create(null);
      for (var pid of ids) {
        if (pid === "yallternative-gift-card" || pid === "gift-card") {
          missing.push(pid);
          continue;
        }
        var member = catalogProduct(pid);
        if (
          isUnavailableEntry(member) ||
          (eligible.length && eligible.indexOf(member.category) === -1)
        ) {
          missing.push((member && member.name) || pid);
          continue;
        }
        if (!firstMember) firstMember = member;
        var pick = pickMemberOpt(member, pid, saved, true, missing, picked);
        if (!pick.ok) continue;
        if (pick.picked) hasPicked = true;
        neededByPid[pid] = (neededByPid[pid] || 0) + 1;
        var optObj =
          picked[pid] && isArr(member.variants?.options)
            ? member.variants.options.find((o) => o && o.label === picked[pid])
            : null;
        var stockCap =
          optObj && typeof optObj.stock === "number"
            ? optObj.stock
            : typeof member.stock === "number"
              ? member.stock
              : null;
        if (stockCap !== null && neededByPid[pid] > stockCap) {
          if (missing.indexOf(member.name || pid) === -1) missing.push(member.name || pid);
          continue;
        }
        sum += Math.max(0, (Number(member.price) || 0) + pick.delta);
      }
      if (missing.length) return kitFail("kit_member_unavailable", missing);
      var pct = Number(cfg.discountPercent) || 0;
      var boxLine = {
        id: "custom-box",
        name: "Build-Your-Own Box (" + ids.length + " items)",
        price: Math.round(sum * (1 - pct / 100) * 100) / 100,
        image: (firstMember && firstMember.image) || "assets/img/gift-card.png",
        category: "",
        variantLabel: "",
        variantDelta: 0,
        boxProductIds: ids.slice(),
        qty: Number(line.quantity) > 0 ? Math.round(Number(line.quantity)) : 1
      };
      if (hasPicked) boxLine.bundleVariants = picked;
      return { cartLine: boxLine, reason: "", unavailableMembers: [] };
    }

    function cartLinesFor(order, rowsOut) {
      var items = [];
      var skipped = 0;
      var skippedKits = 0;
      var skippedDetails = [];
      var lines = (order && order.items) || [];
      for (var i = 0; i < lines.length; i++) {
        var l = lines[i] || {};
        var pid = String(l.productId || "");
        var name = String(l.name == null ? "Item" : l.name);
        var wanted = String(l.variant || "").trim();
        var kit = isKitLine(l);
        var res = null;
        if (!l.reorderable || !pid) {
          res = skipRes(name, pid, wanted, kit ? "kit_legacy" : "not_reorderable", { kit: kit });
        } else if (l.kind === "custom-box" || pid === "custom-box") {
          var boxRes = rebuildCustomBoxCartLine(l);
          res = boxRes.cartLine
            ? { ok: true, cartLine: boxRes.cartLine, entry: null }
            : skipRes(name, "custom-box", "", boxRes.reason || "kit_unavailable", {
                kit: true,
                missing: boxRes.unavailableMembers
              });
        } else {
          var bundle = catalogBundle(pid);
          if (bundle) {
            var bRes = rebuildBundleCartLine(l, bundle);
            res = bRes.cartLine
              ? { ok: true, cartLine: bRes.cartLine, entry: null }
              : skipRes(name || bundle.name || pid, pid, "", bRes.reason || "kit_unavailable", {
                  kit: true,
                  missing: bRes.unavailableMembers
                });
          } else {
            var entry = catalogProduct(pid);
            if (!entry) {
              res = skipRes(name, pid, wanted, "discontinued", { kit: kit });
            } else if (isUnavailableEntry(entry)) {
              res = skipRes(
                name || entry.name || entry.id,
                entry.id,
                wanted,
                entry.comingSoon ? "coming_soon" : "sold_out",
                { entry: entry, kit: kit, notify: true }
              );
            } else {
              var cartLine = {
                id: entry.id,
                name: entry.name || l.name || entry.id,
                price: Number(entry.price) || 0,
                image: entry.image || "",
                category: entry.category || "",
                qty: Number(l.quantity) > 0 ? Math.round(Number(l.quantity)) : 1
              };
              if (typeof entry.stock === "number" && entry.stock > 0) cartLine.maxQty = entry.stock;
              var options =
                entry.variants && isArr(entry.variants.options) ? entry.variants.options : null;
              if (options && options.length) {
                var opt = matchVariantOption(options, wanted);
                if (isOptionUnavailable(opt)) {
                  res = skipRes(
                    name || entry.name || entry.id,
                    entry.id,
                    (opt && opt.label) || wanted,
                    opt ? "sold_out" : "variant_unavailable",
                    { entry: entry, notify: Boolean(opt || wanted) }
                  );
                } else {
                  cartLine.variantName = entry.variants.name || entry.variants.label || "Option";
                  cartLine.variantLabel = opt.label || wanted;
                  cartLine.variantDelta = Number(opt.priceDelta) || 0;
                  if (typeof opt.stock === "number" && opt.stock > 0) cartLine.maxQty = opt.stock;
                }
              }
              if (!res) res = { ok: true, cartLine: cartLine, entry: entry };
            }
          }
        }
        if (rowsOut) rowsOut.push(res);
        if (res.ok && res.cartLine) {
          items.push(res.cartLine);
        } else {
          skipped++;
          if (res.detail && res.detail.isKit) skippedKits++;
          if (res.detail) skippedDetails.push(res.detail);
        }
      }
      return {
        items: items,
        skipped: skipped,
        skippedKits: skippedKits,
        skippedDetails: skippedDetails
      };
    }

    function skippedReasonText(d) {
      if (
        d.reason === "kit_member_unavailable" &&
        isArr(d.unavailableMembers) &&
        d.unavailableMembers.length
      ) {
        return tr(
          "orders.unavailableMembers",
          { items: d.unavailableMembers.join(", ") },
          "Unavailable: " + d.unavailableMembers.join(", ")
        );
      }
      var map = {
        sold_out: ["orders.soldOut", "Sold out"],
        coming_soon: ["orders.comingSoon", "Coming soon"],
        variant_unavailable: ["orders.optionUnavailable", "Option unavailable"],
        discontinued: ["orders.noLongerInShop", "No longer in the shop"]
      };
      var pair = map[d.reason];
      return pair
        ? tr(pair[0], pair[1])
        : tr("orders.pickFreshFromShop", "Picked fresh from the shop");
    }

    function renderSkippedBanner(statusEl, summaryText, details) {
      statusEl.textContent = "";
      statusEl.classList.add("is-partial");
      add(statusEl, el("p", "orders-reorder-summary", summaryText));
      if (!details || !details.length) return;
      var ul = el("ul", "orders-skipped-list");
      for (var i = 0; i < details.length; i++) {
        var d = details[i];
        var info = add(
          el("span", "orders-skipped-info"),
          el("span", "orders-skipped-name", d.name || "Item"),
          txt(" — " + skippedReasonText(d)),
          d.isKit
            ? aEl(
                "orders-rebuild-link",
                tr("orders.rebuildInShop", "Rebuild in the shop"),
                "shop.html"
              )
            : catalogProduct(d.productId) && safeProductHref(d.productId)
              ? aEl(
                  "orders-skipped-link",
                  tr("orders.viewProduct", "View product"),
                  safeProductHref(d.productId)
                )
              : null
        );
        add(
          ul,
          add(
            el("li", "orders-skipped-item"),
            info,
            d.canNotify && d.productId ? makeNotifyBtn(d) : null
          )
        );
      }
      add(statusEl, ul);
    }

    /**
     * Adds eligible items from a past order into the active shopping cart.
     *
     * @param {!Object} order Order data structure containing line items.
     * @param {?HTMLElement=} statusEl Optional DOM element for displaying status feedback.
     * @return {{items: !Array<!Object>, skipped: number, skippedKits: number, skippedDetails: !Array<!Object>}} Resulting reorder plan.
     */
    function reorder(order, statusEl) {
      var plan = cartLinesFor(order);
      if (!plan.items.length) {
        if (statusEl) {
          var noneMsg = tr(
            "orders.nothingToReorder",
            "Nothing from this order can go straight back in the cart. Gift cards, boxes, and gift sets are picked fresh from the shop."
          );
          if (plan.skippedDetails.length) {
            renderSkippedBanner(statusEl, noneMsg, plan.skippedDetails);
          } else {
            statusEl.classList.remove("is-partial");
            statusEl.textContent = noneMsg;
          }
        }
        return plan;
      }
      if (window.YLCart && isFn(window.YLCart.addItems)) {
        window.YLCart.addItems(plan.items);
      }
      if (statusEl) {
        if (plan.skipped && plan.skippedDetails.length) {
          var partMsg = tr(
            "orders.reorderedSomeNamed",
            { count: plan.items.length, skipped: plan.skipped },
            plan.items.length +
              (plan.items.length === 1 ? " item" : " items") +
              " added to your cart. " +
              plan.skipped +
              " could not be re-added:"
          );
          renderSkippedBanner(statusEl, partMsg, plan.skippedDetails);
        } else {
          statusEl.classList.remove("is-partial");
          statusEl.textContent = tr(
            "orders.reorderedAll",
            { count: plan.items.length },
            "Added to your cart. Same order, same good stuff."
          );
        }
      }
      return plan;
    }

    return {
      catalogProduct: catalogProduct,
      catalogBundle: catalogBundle,
      safeProductHref: safeProductHref,
      makeNotifyBtn: makeNotifyBtn,
      cartLinesFor: cartLinesFor,
      renderSkippedBanner: renderSkippedBanner,
      reorder: reorder
    };
  }

  var api = { create: create };
  if (root) root.YL_ORDERS_REORDER = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
