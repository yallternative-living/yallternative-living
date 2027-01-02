/* global module, require */
/**
 * @fileoverview Shop gift-set bundles grid renderer, filter, variant picker,
 * and price-refresh / add-to-cart handlers. Loaded only by shop.html as a
 * plain deferred <script> BEFORE main.js.
 *
 * Publishes window.YL_SHOP_BUNDLES (called once by main.js). In Node (the
 * unit tests) main.js imports it with require("./shop-bundles.js").
 */
((root) => {
  "use strict";

  var getBundleUtils = () =>
    (root && root.YL_BUNDLE_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./bundle-card-utils.js")
      : null);

  var makeShopBundles = (S) => {
    S = S || {};
    var {
      attrEsc,
      bundleMembersAvailable,
      bundlePriceFor,
      bundleVariantMembers,
      byId,
      cardDisplayPrice,
      formatMoney,
      getProdFrom,
      getProductMap,
      i18nTr,
      i18nVarsAttr,
      markOptionSoldOut,
      pictureHTML,
      qs,
      wireReveal
    } = S;

    var bundleUtils = getBundleUtils();
    var bundleDeps = {
      bundleMembersAvailable,
      bundlePriceFor,
      bundleVariantMembers,
      formatMoney,
      getProductMap,
      i18nTr,
      markOptionSoldOut
    };

    /* A set's price is either set outright (`price`) or worked out as a
       percentage off the sum of its parts (`discountPercent`, the older form
       and still the fallback). A chosen member upgrade (the 8 oz shea, the
       24 oz soak) is added ON TOP: at face value against an explicit price,
       folded in before the discount on the percentage path. Either way the
       picker never gives an upgrade away. bundleLinePrice() in cart.js,
       resolveBundlePriceDollars() in workers/checkout.js and bundlePricing()
       in scripts/build-site-data.js run the identical rule and the four MUST
       agree -- the Worker is what actually charges, so a mismatch means the
       card advertises a price the customer is not billed. */
    function bundleVariantPickerHTML(bundle, members) {
      if (!members.length) return "";
      var fields = members
        .map(function (m) {
          var radioName = "bundle-variant-" + bundle.id + "-" + m.productId;
          var memberBase = m.product && typeof m.product.price === "number" ? m.product.price : 0;
          var pricesDiffer = m.options.some((o) => {
            return o && Number(o.priceDelta);
          });
          var options = m.options
            .map((o) => {
              var delta = Number(o.priceDelta) || 0;
              var suffixHtml = o.soldOut
                ? " <small>sold out</small>"
                : pricesDiffer && memberBase > 0
                  ? ' <small class="pdp-variant-price">&middot; ' +
                    formatMoney(memberBase + delta) +
                    "</small>"
                  : "";
              return (
                '<label class="pdp-variant-option' +
                (o.soldOut ? " is-sold-out" : "") +
                '">' +
                '<input type="radio" class="bundle-variant-radio" name="' +
                attrEsc(radioName) +
                '" value="' +
                attrEsc(o.label) +
                '" data-delta="' +
                delta +
                '" data-product-id="' +
                attrEsc(m.productId) +
                '"' +
                (o.soldOut ? ' disabled aria-disabled="true" data-sold-out="true"' : "") +
                ">" +
                "<span>" +
                attrEsc(o.label) +
                suffixHtml +
                "</span>" +
                "</label>"
              );
            })
            .join("");
          return (
            '<fieldset class="bundle-variant-field pdp-variant-group bundle-variant-group" data-product-id="' +
            attrEsc(m.productId) +
            '" data-variant-name="' +
            attrEsc(m.variantName) +
            '" data-required="true">' +
            '<legend class="bundle-variant-label" data-i18n-tpl="tpl.bundleVariantLabel" data-i18n-vars="' +
            i18nVarsAttr({ product: m.product.name, variant: m.variantName }) +
            '">' +
            attrEsc(m.product.name) +
            " \u2014 " +
            attrEsc(m.variantName) +
            "</legend>" +
            options +
            "</fieldset>"
          );
        })
        .join("");
      return (
        '<div class="bundle-variants">' +
        '<p class="bundle-variants-hint">' +
        (members.length > 1
          ? "This set needs a choice for each of these before it can go in the cart."
          : "This set needs a choice before it can go in the cart.") +
        "</p>" +
        fields +
        '<p class="bundle-variant-error" role="alert" hidden></p>' +
        "</div>"
      );
    }

    /* The shop's scent filter, for a gift set: a set has no scent of its own,
       only its members do. A set matches a scent when ANY member carries it
       ("a set with something lavender in it"), except "Unscented", which a set
       only matches when EVERY member that has a scent is unscented -- anyone
       filtering for unscented is avoiding fragrance, and one lavender salve in
       the box defeats that. Members with no scent field at all (a tee, a
       keychain) neither match nor spoil a match. Sets used to ignore the
       filter entirely: all eight showed under every scent (2026-12 audit). */
    function bundleMatchesScent(b, scent, pMap) {
      if (!scent || scent === "all") return true;
      if (!Array.isArray(b?.productIds)) return false;
      var scents = b.productIds
        .map((id) => {
          var sc = pMap?.get?.(id)?.scent;
          return typeof sc === "string" ? sc.trim() : "";
        })
        .filter(Boolean);
      return (
        !!scents.length &&
        (scent === "Unscented" ? scents.every((s) => s === "Unscented") : scents.includes(scent))
      );
    }

    function matchList(arr, req, negate) {
      return (
        !req?.length ||
        (negate
          ? !req.some((v) => (arr || []).includes(v))
          : req.every((v) => (arr || []).includes(v)))
      );
    }

    function bundleMatchesAttributes(b, tags, excl, pMap) {
      if (!tags?.length && !excl?.length) return true;
      if (!Array.isArray(b?.productIds)) return false;
      var members = b.productIds.map((id) => pMap?.get?.(id)).filter(Boolean);
      if (tags?.length) {
        var topical = members.filter(
          (p) => p.category !== "apparel" && p.category !== "gift-cards" && p.category !== "potions"
        );
        if (!topical.length || !topical.every((p) => matchList(p.tags, tags))) return false;
      }
      return !excl?.length || members.every((p) => matchList(p.allergens, excl, 1));
    }

    var isBundleAvailable = (b, pMap) => bundleUtils.isBundleAvailable(b, pMap, bundleDeps);
    var isProductBuyable = (p) => bundleUtils.isProductBuyable(p);
    var refreshBundleCardPrice = (card) => bundleUtils.refreshBundleCardPrice(card, bundleDeps);
    var syncBundleCardOptions = (card, pMap) =>
      bundleUtils.syncBundleCardOptions(card, pMap, bundleDeps);

    function matchesPriceBand(price, band) {
      if (!band || band === "all") return true;
      var n = Number(price);
      if (!Number.isFinite(n)) return false;
      if (band === "under-15") return n < 15;
      if (band === "15-25") return n >= 15 && n < 25;
      if (band === "25-40") return n >= 25 && n < 40;
      if (band === "40-plus") return n >= 40;
      return true;
    }

    function productMatchesPrice(p, band) {
      if (!band || band === "all") return true;
      if (!p || typeof p.price !== "number") return false;
      var opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
      var open = opts.filter((o) => {
        return o && !o.soldOut;
      });
      var pool = open.length ? open : opts;
      if (pool.length) {
        return pool.some((o) => {
          return matchesPriceBand(p.price + (Number(o.priceDelta) || 0), band);
        });
      }
      return matchesPriceBand(cardDisplayPrice(p), band);
    }

    function bundleBasePrice(b, pMap) {
      var full = (b.productIds || []).reduce((sum, id) => {
        var p = pMap ? pMap.get(id) : null;
        return sum + (p ? p.originalPrice || p.price || 0 : 0);
      }, 0);
      return bundlePriceFor(b, full, 0);
    }

    function filterBundlesList(
      bundles,
      pMap,
      q,
      concern,
      scent,
      tags,
      excl,
      expandedTokens,
      price,
      inStock
    ) {
      var c = (concern || "all").trim();
      return (bundles || []).filter((b) => {
        if (
          !isBundleAvailable(b, pMap) ||
          (inStock &&
            (b.comingSoon === true ||
              b.inStock === false ||
              (typeof b.stock === "number" && b.stock <= 0) ||
              (Array.isArray(b.productIds) &&
                b.productIds.some((id) => {
                  var p = pMap?.get?.(id);
                  return !p || !isProductBuyable(p);
                })))) ||
          !bundleMatchesScent(b, scent, pMap) ||
          !bundleMatchesAttributes(b, tags, excl, pMap) ||
          (c !== "all" && !b.concerns?.includes(c)) ||
          (price && price !== "all" && !matchesPriceBand(bundleBasePrice(b, pMap), price))
        )
          return false;
        if (!q) return true;
        var haystack = (
          b.name +
          " " +
          b.blurb +
          " " +
          b.productIds.map((id) => pMap.get(id)?.name || "").join(" ")
        ).toLowerCase();
        return (
          haystack.includes(q) ||
          !!(expandedTokens && [...expandedTokens].some((t) => haystack.includes(t)))
        );
      });
    }

    function bundlesHTML(bundles, productsById) {
      var pMap = getProductMap();
      return bundles
        .map((b) => {
          var items = b.productIds.map((id) => getProdFrom(id, productsById, pMap)).filter(Boolean);
          if (items.length !== b.productIds.length) return ""; // a referenced product went missing -- skip rather than show a broken card
          var fullPrice = items.reduce((sum, p) => sum + (p.originalPrice || p.price), 0);
          var bundlePrice = bundlePriceFor(b, fullPrice, 0);
          var members = bundleVariantMembers(b, productsById);
          var firstImage = items[0].image;
          var includesList = items.map((p) => "<li>" + attrEsc(p.name) + "</li>").join("");
          return (
            '<article class="card bundle-card reveal" data-bundle-id="' +
            attrEsc(b.id) +
            '">' +
            '<div class="card-media">' +
            pictureHTML(items[0], { imagePath: firstImage, alt: b.name }) +
            "</div>" +
            '<div class="card-body">' +
            '<span class="card-cat">Gift Set</span>' +
            "<h3>" +
            attrEsc(b.name) +
            "</h3>" +
            "<p>" +
            attrEsc(b.blurb) +
            "</p>" +
            '<ul class="bundle-includes">' +
            includesList +
            "</ul>" +
            bundleVariantPickerHTML(b, members) +
            '<div class="card-foot">' +
            '<div class="card-foot-row">' +
            '<span class="price"><span class="bundle-price-now">' +
            formatMoney(bundlePrice) +
            '</span> <s class="bundle-full-price">' +
            formatMoney(fullPrice) +
            "</s></span>" +
            '<button type="button" class="btn btn-primary btn-sm ' +
            (members.length ? "bundle-add-btn" : "yl-add-item") +
            '"' +
            ' data-item-id="bundle-' +
            attrEsc(b.id) +
            '"' +
            ' data-item-name="' +
            attrEsc(b.name) +
            '"' +
            ' data-item-price="' +
            bundlePrice.toFixed(2) +
            '"' +
            ' data-item-description="' +
            attrEsc(b.blurb) +
            '"' +
            ' data-item-image="' +
            attrEsc(firstImage) +
            '"' +
            ' data-bundle-full-price="' +
            fullPrice.toFixed(2) +
            '"' +
            ' data-bundle-discount="' +
            (Number(b.discountPercent) || 0) +
            '"' +
            (typeof b.price === "number" && isFinite(b.price) && b.price > 0
              ? ' data-bundle-price="' + b.price.toFixed(2) + '"'
              : "") +
            ' data-item-categories="bundle">' +
            "Add Set to Cart" +
            "</button>" +
            "</div>" +
            "</div>" +
            "</div>" +
            "</article>"
          );
        })
        .join("");
    }

    var listenersBound = false;
    function initShopBundles() {
      if (listenersBound || typeof document === "undefined") return;
      listenersBound = true;
      bundleUtils.bindBundleCardInteractions(document, bundleDeps);
    }

    var deferredObserver = null;
    var deferredHashHandler = null;
    var deferredTemplate = null;
    var deferredData = null;

    function teardownDeferredHydration() {
      if (deferredObserver) {
        if (typeof deferredObserver.disconnect === "function") {
          deferredObserver.disconnect();
        }
        deferredObserver = null;
      }
      if (
        deferredHashHandler &&
        typeof window !== "undefined" &&
        typeof window.removeEventListener === "function"
      ) {
        window.removeEventListener("hashchange", deferredHashHandler);
      }
      deferredHashHandler = null;
      deferredTemplate = null;
      deferredData = null;
    }

    function renderBundles(data, query, concern, scent, tags, excludeAllergens, price, inStock) {
      var bundlesList = byId("bundlesList");
      var bundlesSection = qs(".bundles-section");
      if (!bundlesList) return;
      if (!data || !data.bundles || !data.bundles.length) {
        teardownDeferredHydration();
        bundlesList.innerHTML = "";
        bundlesList.removeAttribute("data-yl-bundles");
        if (bundlesSection) bundlesSection.style.display = "none";
        return;
      }
      var tpl = bundlesList.querySelector?.("template");
      var hash = window.location?.hash || "";
      var hashTargetsBundles = /^#(?:gift-sets|(?:set|bundle)-)/.test(hash);
      if (
        tpl &&
        !(query && query.trim()) &&
        (!concern || concern === "all") &&
        (!scent || scent === "all") &&
        (!price || price === "all") &&
        !(tags && tags.length) &&
        !(excludeAllergens && excludeAllergens.length) &&
        !inStock &&
        !hashTargetsBundles &&
        window.YL_UTILS?.observeNear
      ) {
        if (bundlesSection) bundlesSection.style.display = "";
        if (deferredTemplate === tpl) {
          deferredData = data;
          return;
        }
        teardownDeferredHydration();
        deferredTemplate = tpl;
        deferredData = data;
        var hydrated = false;
        var hydrateBundles = () => {
          if (hydrated || deferredTemplate !== tpl) return;
          if (bundlesSection && bundlesSection.style.display === "none") return;
          hydrated = true;
          var nextData = deferredData;
          teardownDeferredHydration();
          tpl.remove();
          renderBundles(nextData);
        };
        if (typeof window.addEventListener === "function") {
          deferredHashHandler = () => {
            if (/^#(?:gift-sets|(?:set|bundle)-)/.test(window.location?.hash || "")) {
              hydrateBundles();
            }
          };
          window.addEventListener("hashchange", deferredHashHandler);
        }
        var obs = window.YL_UTILS.observeNear(bundlesSection || bundlesList, hydrateBundles);
        if (hydrated) {
          if (obs && typeof obs.disconnect === "function") obs.disconnect();
        } else {
          deferredObserver = obs || null;
        }
        return;
      }
      teardownDeferredHydration();
      var pMap = getProductMap();
      var filteredBundles = filterBundlesList(
        data.bundles,
        pMap,
        (query || "").trim().toLowerCase(),
        concern,
        scent,
        tags,
        excludeAllergens,
        null,
        price,
        inStock
      );

      if (!filteredBundles.length) {
        bundlesList.innerHTML = "";
        bundlesList.removeAttribute("data-yl-bundles");
        if (bundlesSection) bundlesSection.style.display = "none";
        return;
      }
      if (bundlesSection) bundlesSection.style.display = "";
      var bundleSig = filteredBundles
        .map((b) => {
          return b.id;
        })
        .join("|");
      if (
        bundlesList.getAttribute("data-yl-bundles") === bundleSig &&
        bundlesList.children &&
        bundlesList.children.length === filteredBundles.length
      ) {
        return;
      }
      bundlesList.innerHTML = bundlesHTML(filteredBundles, pMap);
      bundlesList.setAttribute("data-yl-bundles", bundleSig);
      wireReveal(bundlesList);
    }

    return {
      bundleBasePrice: bundleBasePrice,
      bundlesHTML: bundlesHTML,
      bundleVariantPickerHTML: bundleVariantPickerHTML,
      filterBundlesList: filterBundlesList,
      initShopBundles: initShopBundles,
      isBundleAvailable: isBundleAvailable,
      matchList: matchList,
      productMatchesPrice: productMatchesPrice,
      refreshBundleCardPrice: refreshBundleCardPrice,
      renderBundles: renderBundles,
      syncBundleCardOptions: syncBundleCardOptions
    };
  };

  var DRAFT_KEY = "yl_custom_box_draft";
  var safeDec = (s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  var qtyOf = (chosen, id) => chosen.filter((x) => x === id).length;
  var uniqueChosen = (chosen) => [...new Set(chosen)];
  var groupChosen = (chosen, choices) =>
    uniqueChosen(chosen).map((id) => ({
      id,
      variant: (choices && choices[id]) || "",
      qty: qtyOf(chosen, id)
    }));
  var stockCap = (p, maxItems, hasVariants, openOpts, choices) => {
    if (!p) return 0;
    var open = hasVariants(p) ? openOpts(p) : [],
      sel = open.length === 1 ? open[0].label : choices?.[p.id],
      opt = sel && open.find((o) => o.label === sel),
      raw =
        Number.isFinite(opt?.stock) && opt.stock >= 0
          ? opt.stock
          : Number.isFinite(p.stock) && p.stock >= 0
            ? p.stock
            : maxItems;
    return Math.max(0, Math.min(maxItems, Math.floor(raw)));
  };
  var clampToStock = (chosen, pid, cap) => {
    var drop = qtyOf(chosen, pid) - cap;
    if (drop <= 0) return false;
    for (var i = chosen.length - 1; i >= 0 && drop > 0; i--) {
      if (chosen[i] === pid) {
        chosen.splice(i, 1);
        drop--;
      }
    }
    return true;
  };
  var parseBoxParam = (raw) =>
    String(raw || "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean)
      .map((tok) => {
        var parts = tok.split(":"),
          id = safeDec(parts[0]);
        if (parts.length === 1) return { id, variant: "", qty: 1 };
        if (parts.length === 2)
          return /^\d+$/.test(parts[1])
            ? { id, variant: "", qty: +parts[1] || 1 }
            : { id, variant: safeDec(parts[1]), qty: 1 };
        return {
          id,
          variant: safeDec(parts.slice(1, -1).join(":")),
          qty: parseInt(parts[parts.length - 1], 10) || 1
        };
      });
  var enc2 = (s) => encodeURIComponent(encodeURIComponent(s));
  var serializeBoxUrl = (loc, hash, chosen, choices) =>
    (loc.origin || "") +
    (loc.pathname || "/shop.html") +
    "?box=" +
    groupChosen(chosen, choices)
      .map((g) => enc2(g.id) + ":" + enc2(g.variant) + ":" + g.qty)
      .join(",") +
    hash;
  var clearDraft = () => {
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch {
      /* ignore */
    }
  };
  var saveDraft = (editingKey, chosen, choices) => {
    if (editingKey) return;
    try {
      var items = groupChosen(chosen, choices);
      if (items.length) localStorage.setItem(DRAFT_KEY, JSON.stringify({ items }));
      else localStorage.removeItem(DRAFT_KEY);
    } catch {
      /* ignore */
    }
  };
  var readDraft = () => {
    try {
      var parsed = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
      return Array.isArray(parsed?.items) && parsed.items.length ? parsed.items : null;
    } catch {
      return null;
    }
  };
  var applyEntries = (entries, ctx) => {
    var { eligibleMap, chosen, choices, maxItems, hasVariants, hasOpenOpt, capOf, prodName } = ctx,
      dropped = [];
    entries.forEach((e) => {
      var pid = String(e?.id || "").trim();
      if (!pid) return;
      var p = eligibleMap.get(pid);
      if (!p) {
        var n = prodName(pid);
        if (!dropped.includes(n)) dropped.push(n);
        return;
      }
      var v = typeof e.variant == "string" ? e.variant.trim() : "";
      if (v && hasVariants(p)) {
        if (hasOpenOpt(p, v)) {
          choices[pid] = v;
          clampToStock(chosen, pid, capOf(p));
        } else dropped.push(p.name + " (" + v + ")");
      }
      var add = Math.max(
        0,
        Math.min(
          Math.max(1, parseInt(e.qty, 10) || 1),
          maxItems - chosen.length,
          capOf(p) - qtyOf(chosen, pid)
        )
      );
      while (add-- > 0) chosen.push(pid);
    });
    return dropped;
  };
  var shareBox = (url, st, tr) => {
    var t = typeof tr == "function" ? tr : (_k, _v, fb) => fb;
    var set = (m) => st && ((st.textContent = m), (st.hidden = false));
    var clip = typeof navigator != "undefined" && navigator?.clipboard?.writeText;
    var promptCopy = () => set(t("shop.boxLinkCopyPrompt", { url }, "Copy this box link: " + url));
    if (typeof clip == "function")
      Promise.resolve(navigator.clipboard.writeText(url)).then(
        () => set(t("shop.boxLinkCopied", null, "Box link copied to clipboard.")),
        promptCopy
      );
    else promptCopy();
  };

  makeShopBundles.boxHelpers = {
    DRAFT_KEY,
    qtyOf,
    uniqueChosen,
    groupChosen,
    stockCap,
    clampToStock,
    parseBoxParam,
    serializeBoxUrl,
    clearDraft,
    saveDraft,
    readDraft,
    applyEntries,
    shareBox
  };

  root.YL_SHOP_BUNDLES = makeShopBundles;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeShopBundles;
  }
})(typeof window !== "undefined" ? window : globalThis);
