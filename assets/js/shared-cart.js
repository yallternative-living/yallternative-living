/* global module, require */
/** @fileoverview Shared cart URL parser (?cart=), loaded only on shop.html. */
((root) => {
  "use strict";

  var gcId;

  /* Reads a shared cart link (?cart=) for cart.js, which owns the helpers. */
  var sharedCart = ({
    GIFT_CARD_ID,
    normalizeBundleVariants,
    bundleVariantMembersFor,
    bundleLinePrice,
    clampQty,
    isUnavailableProduct,
    resolveBoxChoices
  }) => {
    if (GIFT_CARD_ID) gcId = GIFT_CARD_ID;
    var parsePairs = (str, strict) => {
      var ids = [],
        picked = {};
      if (str[0] !== "~") return strict ? null : { ids, picked };
      for (var pair of str.slice(1).split("|")) {
        var eq = pair.indexOf("=");
        if (eq < 0) {
          if (strict) return null;
          continue;
        }
        try {
          var dec = decodeURIComponent,
            pid = dec(pair.slice(0, eq)),
            label = dec(pair.slice(eq + 1));
          ids.push(pid);
          if (pid && label) picked[pid] = label;
        } catch {
          if (strict) return null;
        }
      }
      return { ids, picked };
    };

    /* Parse a compact shared cart query parameter string and validate against catalog. */
    var parseSharedCartParam = (cartStr, catalog) => {
      if (!cartStr || typeof cartStr !== "string") return [];
      var pMap = new Map();
      catalog.products?.forEach((p) => p?.id && pMap.set(p.id, p));
      catalog.bundles?.forEach((b) => b?.id && pMap.set(b.id, b).set("bundle-" + b.id, b));

      var tokens = cartStr.split(",");
      var items = [];
      var lostDetails = [];
      var addLost = (id = "", name = "", requestedVariant = "", reason = "unavailable") =>
        lostDetails.push({ id, name, requestedVariant, reason });
      var optErr = (c, o) =>
        !c ? "variant_required" : !o ? "unavailable" : o.soldOut || o.stock === 0 ? "sold_out" : "";
      tokens.forEach((t) => {
        var token = t.trim();
        if (!token) return;
        var parts = token.split(":");
        var id = parts[0];
        var variantLabel = parts.slice(2).join(":") || "";
        if (!id) return addLost("", "", variantLabel);
        var rawQty = parseInt(parts[1], 10);
        if (id === "custom-box") {
          var box = sharedBox(variantLabel, rawQty, catalog);
          if (box) items.push(box);
          else addLost(id, "Build-Your-Own Box");
          return;
        }
        var product = pMap.get(id);
        if (!product) return addLost(id, "", variantLabel);

        /* Gift set: "~pid=Label|pid=Label"; reject unknown/sold-out/missing choices. */
        if (Array.isArray(product.productIds) && !product.variants) {
          var emptyBundle = !product.productIds.length;
          if (
            isUnavailableProduct(product) ||
            emptyBundle ||
            product.productIds.some((pid) => !pMap.get(pid) || isUnavailableProduct(pMap.get(pid)))
          ) {
            return addLost(
              product.id,
              product.name,
              "",
              product.comingSoon || emptyBundle ? "unavailable" : "sold_out"
            );
          }
          var members = bundleVariantMembersFor(product, catalog);
          var picked = parsePairs(variantLabel, false).picked;
          var fail = "";
          var allowedPicked = {};
          members.forEach((m) => {
            var c = picked[m.productId];
            var o = c && m.options.find((x) => x?.label === c);
            fail ||= optErr(c, o);
            if (o) allowedPicked[m.productId] = o.label;
          });
          if (fail) return addLost(product.id, product.name, "", fail);
          var bundleChoices = members.length ? normalizeBundleVariants(allowedPicked) : null;
          items.push({
            id: "bundle-" + product.id,
            name: product.name,
            price: bundleLinePrice(product, bundleChoices, catalog),
            image: pMap.get(product.productIds[0])?.image || product.image || "",
            category: "bundle",
            variantName: "",
            variantLabel: "",
            variantDelta: 0,
            bundleVariants: bundleChoices,
            maxQty: null,
            qty: clampQty(rawQty, null)
          });
          return;
        }

        var isGC = product.id === GIFT_CARD_ID;
        if (isGC || isUnavailableProduct(product)) {
          return addLost(
            product.id,
            product.name,
            variantLabel,
            isGC ? "gift_card" : product.comingSoon ? "unavailable" : "sold_out"
          );
        }
        var maxQty = product.stock > 0 ? product.stock : null;
        var qty = clampQty(rawQty, maxQty);
        var variantDelta = 0;
        var opts = product.variants?.options;
        if (opts?.length) {
          var opt =
            variantLabel && opts.find((o) => o && [o.name, o.label, o.id].includes(variantLabel));
          var err = optErr(variantLabel, opt);
          if (err) return addLost(product.id, product.name, variantLabel, err);
          variantLabel = opt.label || opt.name || "";
          variantDelta = +opt.priceDelta || 0;
        } else variantLabel = "";

        items.push({
          id: product.id,
          name: product.name,
          price: +product.price || 0,
          image: product.image || "",
          category: product.category || "",
          variantName: variantLabel ? product.variants?.name || "Option" : "",
          variantLabel,
          variantDelta,
          maxQty,
          qty
        });
      });
      items.lostDetails = lostDetails;
      items.lost = lostDetails.length;
      return items;
    };

    /* A build-your-own box: "~id=Scent|id=" in the order it was packed, held
       to the rules the builder and the Worker keep. Null if it cannot be
       rebuilt exactly. */
    var sharedBox = (field, rawQty, catalog) => {
      var cfg = catalog.shop?.customBox;
      var parsed = cfg && parsePairs(field, true);
      if (!parsed) return null;
      var { ids, picked } = parsed;
      if (ids.length < (cfg.minItems || 3) || ids.length > (cfg.maxItems || 5)) return null;
      var choices = resolveBoxChoices(ids, picked, catalog);
      if (choices.missing.length) return null;
      var pickedChoices = choices.choices || {};
      var sum = 0;
      var cats = cfg.eligibleCategories || [];
      var u =
        [root?.YL_CARD_UTILS, root?.YL_UTILS].find((x) => x?.optionDelta) ||
        (typeof require == "function" ? require("./product-card-utils.js") : {});
      var members = ids.map((id) => {
        var p = catalog.products.find((x) => x?.id === id);
        if (!p || id === GIFT_CARD_ID || isUnavailableProduct(p)) return null;
        if (cats.length && !cats.includes(p.category)) return null;
        sum += Math.max(0, (+p.price || 0) + u.optionDelta(p, pickedChoices[String(id)]));
        return p;
      });
      if (members.includes(null)) return null;
      var line = {
        id: "custom-box",
        name: "Build-Your-Own Box (" + ids.length + " items)",
        price: u.discPrice(sum, cfg.discountPercent),
        image: members[0].image || "",
        variantLabel: "",
        variantDelta: 0,
        boxProductIds: ids,
        qty: clampQty(rawQty, null)
      };
      if (choices.choices) line.bundleVariants = choices.choices;
      return line;
    };
    return parseSharedCartParam;
  };

  sharedCart.restore = (search, ctx) => {
    var params = new URLSearchParams(search);
    var p = (k) => params.get(k);
    var isReplenish = p("replenish") === "1";
    var isSys = p("recovery") === "1" || isReplenish;
    var cartParam = p("cart");
    if (!cartParam || (!isSys && ctx.siteConf().enableShareCart === false)) return false;
    var items = ctx.parseSharedCartParam(cartParam, ctx.getCatalog());
    if (!items) return false;
    var strip = () =>
      ctx.stripQueryParams(params, ["cart", "recovery", "replenish", "subscribe", "interval"]);
    ctx.track("Shared Cart Opened", { itemCount: items.length });
    var lostCount = items.lost;
    var recovery = null;
    if (lostCount) {
      var h = ctx.tr(
        isReplenish ? "tpl.cartReplenishLost" : "tpl.cartShareLost",
        { count: lostCount },
        "Items in this link we couldn't add (" +
          (isReplenish ? "unavailable" : "sold out, or a gift card") +
          "): " +
          lostCount +
          "."
      );
      var recItems = (items.lostDetails || [])
        .filter((d) => d?.name)
        .map((d) => {
          var ce = d.id && ctx.catalogEntry(d.id);
          return {
            l: d.requestedVariant ? d.name + " (" + d.requestedVariant + ")" : d.name,
            u: ce ? "/products/" + encodeURIComponent(ce.id) + ".html" : ""
          };
        });
      var names = recItems.map((x) => x.l).join(", ");
      recovery = { h, i: recItems, s: names ? h + " " + names : h };
    }
    var st = ctx.state;
    if (!items.length) {
      if (isSys) strip();
      if (recovery) {
        st.recoveryNotice = recovery;
        ctx.openDrawer();
        ctx.render();
        ctx.announce(recovery.s);
      }
      return false;
    }
    var subConflict = "";
    var subConflictSpec = null;
    if (p("subscribe") === "1") {
      var eligible = items.filter((it) => /^(salves|soaks|body|ritual)$/i.test(it.category));
      if (eligible.length) {
        var hasGC = st.items.some(
          (x) => x.isGiftCard || x.id === (gcId || "yallternative-gift-card")
        );
        if (!hasGC && !st.isPickup) {
          var iv = (p("interval") || "").trim();
          eligible.forEach((it) => (it.subscribe = true));
          st.subscribeInterval =
            iv === "every-60-days" || iv === "every-90-days" ? iv : "every-30-days";
        } else {
          var conflictKey = hasGC
            ? st.isPickup
              ? "cart.subConflictBoth"
              : "cart.subConflictGiftCard"
            : "cart.subConflictPickup";
          var conflictFallback = "Gift card/pickup conflict.";
          subConflictSpec = [conflictKey, conflictFallback];
          subConflict = ctx.tr(conflictKey, conflictFallback);
        }
      }
    }
    if (isSys && st.items.length) {
      var keys = new Set(items.map(ctx.lineKey));
      st.items = st.items.filter((x) => !keys.has(ctx.lineKey(x)));
    }
    items.forEach((it) => {
      st.items = ctx.addToList(st.items, it);
    });
    ctx.save();
    if (recovery) st.recoveryNotice = recovery;
    if (subConflict) {
      st.storageNotice = subConflict;
      st.noticeSpec = subConflictSpec;
    }
    strip();
    ctx.openDrawer();
    var n = items.length;
    ctx.announce(
      ctx.tr(
        n === 1 ? "tpl.sharedCartLoadedOne" : "tpl.sharedCartLoadedOther",
        { count: n },
        "Shared cart loaded with " + n + " item" + (n === 1 ? "" : "s") + "!"
      ) +
        (recovery ? " " + recovery.s : "") +
        (subConflict ? " " + subConflict : "")
    );
    ctx.applyPendingPromo();
    return true;
  };

  root.YL_SHARED_CART = sharedCart;
  if (typeof module !== "undefined" && module.exports) module.exports = sharedCart;
})(typeof window !== "undefined" ? window : this);
