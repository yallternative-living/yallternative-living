/* global module */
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
      qsa,
      wireReveal
    } = S;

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

    function isBundleAvailable(b, pMap) {
      return !!(
        b &&
        bundleMembersAvailable(b, pMap) &&
        bundleVariantMembers(b, pMap).every((m) =>
          m.options.some(
            (o) =>
              o &&
              o.soldOut !== true &&
              !(typeof o.stock === "number" && Number.isFinite(o.stock) && o.stock <= 0)
          )
        )
      );
    }

    function isProductBuyable(p) {
      return (
        !p ||
        (!p.comingSoon &&
          p.inStock !== false &&
          !(typeof p.stock === "number" && Number.isFinite(p.stock) && p.stock <= 0) &&
          (!p.variants?.options?.length ||
            p.variants.options.some(
              (o) =>
                o &&
                o.soldOut !== true &&
                !(typeof o.stock === "number" && Number.isFinite(o.stock) && o.stock <= 0)
            )))
      );
    }

    function syncBundleCardOptions(card, pMap) {
      var displaced;
      card.querySelectorAll(".bundle-variant-radio").forEach((radio) => {
        var opt = pMap
          .get(radio.getAttribute("data-product-id"))
          ?.variants?.options?.find((o) => o && o.label === radio.value);
        if (!opt) return;
        if (opt.soldOut && radio.checked) displaced = !(radio.checked = false);
        markOptionSoldOut(radio, !!opt.soldOut, true);
      });
      if (displaced) refreshBundleCardPrice(card);
    }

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

    /* Read every option picker on one gift-set card: what has been chosen,
       what is still missing, and what the choices add to the full price. */
    function bundleCardSelection(card) {
      var groups = card.querySelectorAll(".bundle-variant-field[data-product-id]");
      var chosen = {};
      var missing = null;
      var missingFields = [];
      var deltaSum = 0;
      [...groups].forEach((grp) => {
        var checked = grp.querySelector('input[type="radio"]:checked');
        if (!checked || !checked.value || checked.disabled) {
          if (!missing) missing = grp;
          missingFields.push(grp);
          return;
        }
        chosen[grp.getAttribute("data-product-id")] = checked.value;
        deltaSum += Number(checked.getAttribute("data-delta")) || 0;
      });
      return {
        chosen: chosen,
        missing: missing,
        missingFields: missingFields,
        deltaSum: deltaSum,
        total: groups.length
      };
    }

    /* Upgrading a member (e.g., the 24 oz soak) genuinely costs more, so the
       set's price moves with the choice instead of selling an $8 upgrade for
       nothing. resolveBundlePriceDollars() in workers/checkout.js does the
       identical arithmetic and is what actually charges. */
    function refreshBundleCardPrice(card) {
      var btn = card.querySelector(".bundle-add-btn");
      if (!btn) return null;
      var baseFull = parseFloat(btn.getAttribute("data-bundle-full-price")) || 0;
      var discount = Number(btn.getAttribute("data-bundle-discount")) || 0;
      var setPrice = parseFloat(btn.getAttribute("data-bundle-price"));
      var sel = bundleCardSelection(card);
      var full = Math.round((baseFull + sel.deltaSum) * 100) / 100;
      var now = bundlePriceFor(
        { price: isFinite(setPrice) ? setPrice : undefined, discountPercent: discount },
        baseFull,
        sel.deltaSum
      );
      var nowEl = card.querySelector(".bundle-price-now");
      var fullEl = card.querySelector(".bundle-full-price");
      if (nowEl) nowEl.textContent = formatMoney(now);
      if (fullEl) fullEl.textContent = formatMoney(full);
      btn.setAttribute("data-item-price", now.toFixed(2));
      return sel;
    }

    function formatBundleMissingError(option) {
      return i18nTr(
        "tpl.bundleMissingOption",
        { option: option },
        "Choose " + option + " before adding this set."
      );
    }

    var listenersBound = false;
    function initShopBundles() {
      if (listenersBound || typeof document === "undefined") return;
      listenersBound = true;

      document.addEventListener("change", (e) => {
        var radio = e.target?.closest?.(".bundle-variant-radio");
        if (!radio) return;
        var field = radio.closest(".bundle-variant-field");
        if (field) field.classList.remove("is-missing");
        var card = radio.closest(".bundle-card");
        if (!card) return;
        var sel = refreshBundleCardPrice(card);
        var err = card.querySelector(".bundle-variant-error");
        if (err && sel && !sel.missing) {
          err.textContent = "";
          err.hidden = true;
        }
      });

      document.addEventListener("yl-language-changed", () => {
        qsa(".bundle-card .bundle-variant-error:not([hidden])").forEach((err) => {
          var missing = err
            .closest(".bundle-card")
            ?.querySelector(".bundle-variant-field.is-missing");
          if (!missing) return;
          var label = missing.querySelector(".bundle-variant-label");
          err.textContent = formatBundleMissingError(label ? label.textContent : "an option");
        });
      });

      document.addEventListener("click", function (e) {
        var btn = e.target?.closest?.(".bundle-add-btn");
        if (!btn) return;
        var card = btn.closest(".bundle-card");
        if (!card) return;
        e.preventDefault();
        var pMap = getProductMap();
        var bundle = pMap.get(
          card.getAttribute("data-bundle-id") || btn.getAttribute("data-item-id")
        );
        syncBundleCardOptions(card, pMap);
        var err = card.querySelector(".bundle-variant-error");
        if (bundle && !isBundleAvailable(bundle, pMap)) {
          if (err) {
            err.textContent = "This gift set is currently sold out.";
            err.hidden = false;
          }
          return;
        }
        var sel = refreshBundleCardPrice(card);
        if (!sel) return;
        if (sel.missing) {
          /* Refuse the add and say which choice is outstanding, rather than
             disabling a button with no explanation. role="alert" on the notice
             means a screen reader hears it without moving focus off the set. */
          card.querySelectorAll(".bundle-variant-field[data-product-id]").forEach((f) => {
            f.classList.toggle("is-missing", sel.missingFields.includes(f));
          });
          var label = sel.missing.querySelector(".bundle-variant-label");
          if (err) {
            err.textContent = formatBundleMissingError(label ? label.textContent : "an option");
            err.hidden = false;
          }
          var firstRadio = sel.missing.querySelector('input[type="radio"]:not(:disabled)');
          if (firstRadio) firstRadio.focus();
          return;
        }
        if (err) {
          err.textContent = "";
          err.hidden = true;
        }
        if (!(window.YLCart && typeof window.YLCart.addItem === "function")) return;
        window.YLCart.addItem({
          id: btn.getAttribute("data-item-id"),
          name: btn.getAttribute("data-item-name"),
          price: parseFloat(btn.getAttribute("data-item-price")) || 0,
          image: btn.getAttribute("data-item-image") || "",
          category: btn.getAttribute("data-item-categories") || "bundle",
          bundleVariants: sel.chosen,
          qty: 1
        });
      });
    }

    function renderBundles(data, query, concern, scent, tags, excludeAllergens, price, inStock) {
      var bundlesList = byId("bundlesList");
      var bundlesSection = qs(".bundles-section");
      if (!bundlesList) return;
      if (!data.bundles || !data.bundles.length) {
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
        if (!tpl._o) {
          var hydrateBundles = () => {
            if (bundlesSection && bundlesSection.style.display === "none") return;
            if (tpl._o) tpl._o.disconnect();
            tpl.remove();
            renderBundles(data);
          };
          tpl._o = window.YL_UTILS.observeNear(bundlesSection || bundlesList, hydrateBundles);
          if (!tpl._h && typeof window.addEventListener === "function") {
            tpl._h = () => {
              if (/^#(?:gift-sets|(?:set|bundle)-)/.test(window.location?.hash || "")) {
                hydrateBundles();
                window.removeEventListener("hashchange", tpl._h);
              }
            };
            window.addEventListener("hashchange", tpl._h);
          }
        }
        return;
      }
      if (tpl?._o) tpl._o.disconnect();
      if (tpl?._h && typeof window.removeEventListener === "function") {
        window.removeEventListener("hashchange", tpl._h);
      }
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

  root.YL_SHOP_BUNDLES = makeShopBundles;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeShopBundles;
  }
})(typeof window !== "undefined" ? window : globalThis);
