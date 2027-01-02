/* global module */
/**
 * @fileoverview Product-card grid rendering, static card hydration, photo
 * gallery dot interactions, variant-picker sync, and card-ingredients
 * disclosure engine.
 *
 * Loaded only on pages that render product-card grids (index.html, shop.html,
 * and 404.html) as a plain deferred <script> BEFORE main.js.
 *
 * Publishes window.YL_PRODUCT_CARD_GRID (called once by main.js). In Node
 * (unit tests) main.js imports it with require("./product-card-grid.js").
 */
(function (root) {
  "use strict";

  function makeProductCardGrid(S) {
    S = S || {};
    var EAGER_CARD_COUNT = S.EAGER_CARD_COUNT || 3;
    var _S = S._S;
    var addToCartHTML = S.addToCartHTML;
    var attrEsc = S.attrEsc;
    var byId = S.byId;
    var cardDefaultOption = S.cardDefaultOption;
    var cardDisplayPrice = S.cardDisplayPrice;
    var cardFlagHTML = S.cardFlagHTML;
    var cardHasPicker = S.cardHasPicker;
    var cardPriceHTML = S.cardPriceHTML;
    var cardUtils = S.cardUtils;
    var compareAscii = S.compareAscii;
    var cssAttrEsc = S.cssAttrEsc;
    var fetchLiveInventory = S.fetchLiveInventory;
    var findVariantOption = S.findVariantOption;
    var formatMoney = S.formatMoney;
    var getCompareIds = S.getCompareIds;
    var getDispatchBadgeHTML = S.getDispatchBadgeHTML;
    var getLoyaltyConfig = S.getLoyaltyConfig;
    var getProductMap = S.getProductMap;
    var getShopBundles = S.getShopBundles;
    var getShopFilters = S.getShopFilters;
    var getVolumePricingRules = S.getVolumePricingRules;
    var hasProductCompare = S.hasProductCompare;
    var i18nTplAttr = S.i18nTplAttr;
    var i18nTr = S.i18nTr;
    var i18nVarsAttr = S.i18nVarsAttr;
    var imgItemAlt = S.imgItemAlt;
    var imgItemSrc = S.imgItemSrc;
    var isInCompare = S.isInCompare;
    var isSoldOutProduct = S.isSoldOutProduct;
    var isWished = S.isWished;
    var loyaltyPointsForPrice = S.loyaltyPointsForPrice;
    var matchVolumeRule = S.matchVolumeRule;
    var pictureHTML = S.pictureHTML;
    var qs = S.qs;
    var qsa = S.qsa;
    var setTpl = S.setTpl;
    var sizeStockBadgeHTML = S.sizeStockBadgeHTML;
    var sizeStockLeft = S.sizeStockLeft;
    var stockBadgeHTML = S.stockBadgeHTML;
    var syncWishButtons = S.syncWishButtons;
    var utils = S.utils;
    var variantSelectHTML = S.variantSelectHTML;
    var wireReveal = S.wireReveal;
    var wishHeartSVG = S.wishHeartSVG;

    var CARD_IMAGE_SIZES = "(max-width: 980px) 50vw, 33vw";

    /**
     * Generates the multi-image gallery HTML markup for a product card.
     * @param {!Object} p Product data object.
     * @param {Object=} opts Display options such as eager loading.
     * @return {string} HTML markup string for the card photo gallery.
     */
    function cardGalleryHTML(p, opts) {
      opts = opts || {};
      var firstSlideOpts = opts.eager
        ? {
            width: 600,
            height: 510,
            loading: "eager",
            fetchpriority: opts.highPriority ? "high" : undefined
          }
        : { width: 600, height: 510 };
      firstSlideOpts.sizes = CARD_IMAGE_SIZES;
      var extra = Array.isArray(p.images) ? p.images : [];
      var allImages = [{ photo: p.image, alt: p.imageAlt || "" }].concat(
        extra
          .map(function (it) {
            return { photo: imgItemSrc(it), alt: imgItemAlt(it) };
          })
          .filter(function (it) {
            return Boolean(it.photo);
          })
      );
      var linkOpen =
        '<a class="card-media-link" href="/products/' +
        attrEsc(p.id) +
        '.html" tabindex="-1" aria-hidden="true">';
      if (allImages.length <= 1) {
        return linkOpen + pictureHTML(p, firstSlideOpts) + "</a>";
      }
      var slides = allImages
        .map(function (item, i) {
          if (i === 0) {
            var o = Object.assign({}, firstSlideOpts, { imagePath: item.photo });
            return (
              '<div class="card-gallery-slide active" data-idx="0">' + pictureHTML(p, o) + "</div>"
            );
          }
          return (
            '<div class="card-gallery-slide" data-idx="' +
            i +
            '" data-image="' +
            attrEsc(item.photo) +
            '"' +
            (item.alt ? ' data-alt="' + attrEsc(item.alt) + '"' : "") +
            "></div>"
          );
        })
        .join("");
      var dots = allImages
        .map(function (_, i) {
          return (
            '<button type="button" class="card-gallery-dot' +
            (i === 0 ? " active" : "") +
            '"' +
            ' data-idx="' +
            i +
            '"' +
            ' tabindex="' +
            (i === 0 ? "0" : "-1") +
            '"' +
            ' data-i18n-tpl-aria-label="tpl.viewPhotoOf" data-i18n-vars="' +
            i18nVarsAttr({ n: i + 1, total: allImages.length, product: p.name }) +
            '"' +
            ' aria-label="View photo ' +
            (i + 1) +
            " of " +
            allImages.length +
            " for " +
            attrEsc(p.name) +
            '"' +
            ' aria-pressed="' +
            (i === 0 ? "true" : "false") +
            '"></button>'
          );
        })
        .join("");
      return (
        '<div class="card-gallery" data-count="' +
        allImages.length +
        '" data-product-id="' +
        attrEsc(p.id) +
        '">' +
        linkOpen +
        slides +
        "</a>" +
        '<div class="card-gallery-dots">' +
        dots +
        "</div>" +
        "</div>"
      );
    }

    function getMatchingVolumeRule(p, selectedVariantLabel) {
      return matchVolumeRule
        ? matchVolumeRule(p, getVolumePricingRules(), selectedVariantLabel)
        : null;
    }

    function refreshLiveCards(ids) {
      var map = getProductMap();
      ids.forEach(function (id) {
        var p = map.get(id);
        if (!p) return;
        var cards = qsa('article.card[data-id="' + cssAttrEsc(id) + '"]');
        [...cards].forEach(function (old) {
          var holder = document.createElement("div");
          holder.innerHTML = cardHTML(p, { eager: true });
          var fresh = holder.firstElementChild;
          if (!fresh || !old.parentNode) return;
          if (old.classList.contains("in")) fresh.classList.add("in");
          var active = document.activeElement;
          var refocus = null;
          if (active && old.contains(active)) {
            var classes = String(active.className || "")
              .trim()
              .split(/\s+/)
              .filter(Boolean);
            refocus =
              active.tagName.toLowerCase() + (classes.length ? "." + classes.join(".") : "");
          }
          old.parentNode.replaceChild(fresh, old);
          if (refocus) {
            var again;
            try {
              again = fresh.querySelector(refocus);
            } catch {
              again = null;
            }
            again?.focus?.({ preventScroll: true });
          }
        });
      });
    }

    function unitPriceHTML(p, variantLabel) {
      var opts = p && p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
      var opt = (variantLabel ? findVariantOption(p, variantLabel) : null) || cardDefaultOption(p);
      var fn =
        cardUtils && typeof cardUtils.getUnitPricing === "function"
          ? cardUtils.getUnitPricing
          : null;
      if (!opt || !fn) return "";
      var d = Number(opt.priceDelta);
      var price = p.price + (Number.isFinite(d) ? d : 0);
      var up = fn(opt.label, price, opts, p.price);
      if (!up) return "";
      var ps = "$" + up.perUnit.toFixed(2);
      var isSoak = up.unit === "soak";
      var isEach = up.unit === "each";
      var unitKey = isSoak
        ? "tpl.unitPricePerSoak"
        : isEach
          ? "tpl.unitPriceEach"
          : "tpl.unitPricePerOz";
      var unitFallback = ps + (isSoak ? " per soak" : isEach ? " each" : " per oz");
      var html =
        "<span" +
        i18nTplAttr(unitKey, { price: ps }) +
        ">" +
        attrEsc(i18nTr(unitKey, { price: ps }, unitFallback)) +
        "</span>";
      if (up.savingsPct > 0) {
        var pct = String(up.savingsPct);
        html +=
          ' <span class="yl-compare-savings"' +
          i18nTplAttr("tpl.savePct", { pct: pct }) +
          ">" +
          attrEsc(i18nTr("tpl.savePct", { pct: pct }, "Save " + pct + "%")) +
          "</span>";
      }
      return html;
    }

    function hydrateGallerySlide(gallery, slide) {
      if (!slide) return;
      var imgPath = slide.getAttribute("data-image");
      if (!imgPath) return;
      var productId = gallery.getAttribute("data-product-id");
      var p = getProductMap().get(productId);
      if (!p) return;
      var idx = parseInt(slide.getAttribute("data-idx"), 10);
      var total = parseInt(gallery.getAttribute("data-count"), 10);
      var alt =
        slide.getAttribute("data-alt") ||
        (idx > 0 && total > 1 ? p.name + ", photo " + (idx + 1) + " of " + total : p.name);
      slide.innerHTML = pictureHTML(p, {
        width: 600,
        height: 510,
        imagePath: imgPath,
        alt: alt,
        sizes: CARD_IMAGE_SIZES
      });
      slide.removeAttribute("data-image");
    }

    function prefetchGallerySlide(dot) {
      var gallery = dot.closest(".card-gallery");
      if (!gallery) return;
      var idx = dot.getAttribute("data-idx");
      hydrateGallerySlide(
        gallery,
        gallery.querySelector('.card-gallery-slide[data-idx="' + idx + '"]')
      );
    }

    function isDisabledOption(opt) {
      return !!opt && (opt.disabled || opt.getAttribute("aria-disabled") === "true");
    }

    function restoreVariantSelection(control) {
      var card = control?.closest?.(".card") ?? null;
      var addBtn = card ? card.querySelector(".yl-add-item") : null;
      var carried = addBtn ? addBtn.getAttribute("data-item-custom1-value") : null;
      if (control.options) {
        var opts = control.options || [];
        var firstAvailable = -1;
        for (var i = 0; i < opts.length; i++) {
          if (isDisabledOption(opts[i])) continue;
          if (carried !== null && opts[i].value === carried) {
            control.selectedIndex = i;
            return;
          }
          if (firstAvailable === -1) firstAvailable = i;
        }
        if (firstAvailable !== -1) control.selectedIndex = firstAvailable;
        return;
      }
      var radios = control.querySelectorAll ? control.querySelectorAll('input[type="radio"]') : [];
      var firstRadio = null;
      for (var j = 0; j < radios.length; j++) {
        if (isDisabledOption(radios[j])) continue;
        if (carried !== null && radios[j].value === carried) {
          radios[j].checked = true;
          return;
        }
        if (!firstRadio) firstRadio = radios[j];
      }
      if (firstRadio) firstRadio.checked = true;
    }

    /**
     * Applies the chosen variant option to its card: visible price, loyalty
     * points, Add button's variant, stock badge, and multi-buy note.
     * @param {!Element} control A `.variant-pill-group` or legacy `.variant-select`.
     * @param {Element=} chosenRadio The checked radio input when using pills.
     */
    function syncVariantSelection(control, chosenRadio) {
      var opt =
        chosenRadio ||
        (control.options
          ? control.options[control.selectedIndex]
          : control.querySelector('input[type="radio"]:checked'));
      if (!opt) return;
      if (isDisabledOption(opt)) {
        restoreVariantSelection(control);
        return;
      }
      var delta = parseFloat(opt.getAttribute("data-delta")) || 0;
      var basePrice = parseFloat(control.getAttribute("data-base-price")) || 0;
      var newPrice = basePrice + delta;
      var card = control.closest(".card");
      if (!card) return;
      var priceEl = card.querySelector(".card-foot .price");
      if (priceEl) priceEl.textContent = formatMoney(newPrice);
      var loyalty = getLoyaltyConfig();
      var pointsTag = card.querySelector(".alt-points-badge");
      if (pointsTag) {
        var nextPts = loyaltyPointsForPrice(newPrice, 1, loyalty);
        var ptsUnit = nextPts === 1 && loyalty.singular ? loyalty.singular : loyalty.name;
        setTpl(pointsTag, loyalty.emoji + " Earn " + nextPts + " " + ptsUnit, "tpl.earnPoints", {
          emoji: loyalty.emoji,
          points: String(nextPts),
          unit: ptsUnit
        });
      }
      var addBtn = card.querySelector(".yl-add-item");
      if (addBtn) {
        addBtn.setAttribute("data-item-custom1-value", opt.value);
      }
      var sizedProduct = card.getAttribute("data-id")
        ? getProductMap().get(card.getAttribute("data-id"))
        : null;
      if (sizedProduct && sizedProduct.stockByOption === true) {
        var sizeLeft = sizeStockLeft(sizedProduct, opt.value);
        if (addBtn) {
          if (sizeLeft > 0) addBtn.setAttribute("data-item-max-quantity", String(sizeLeft));
          else addBtn.removeAttribute("data-item-max-quantity");
        }
        var sizeBadge = card.querySelector(".card-size-stock");
        if (sizeBadge) sizeBadge.innerHTML = sizeStockBadgeHTML(sizedProduct, opt.value);
      }

      var cardId = card.getAttribute("data-id");
      var volumeProduct = cardId ? getProductMap().get(cardId) : null;
      var stillQualifies = volumeProduct
        ? !!getMatchingVolumeRule(volumeProduct, opt.value)
        : false;
      var volumeNote = card.querySelector(".volume-pricing-note");
      if (volumeNote) volumeNote.hidden = !stillQualifies;

      if (cardId) syncWishButtons(cardId);

      if (cardId && typeof window.plausible === "function") {
        window.plausible("Variant Selected", {
          props: { product: cardId, variant: opt.value || "default" }
        });
      }
    }

    function tagIcon(paths, label) {
      return (
        '<svg class="yl-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        paths +
        "</svg>" +
        label
      );
    }
    var TAG_LABELS = {
      vegan: tagIcon(
        '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"></path><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"></path>',
        "Vegan"
      ),
      unscented: tagIcon(
        '<path d="M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2"/><path d="M9.6 4.6A2 2 0 1 1 11 8H2"/><path d="M12.6 19.4A2 2 0 1 0 14 16H2"/>',
        "Unscented"
      ),
      "essential-oil-free": tagIcon(
        '<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>',
        "EO-Free"
      ),
      "sensitive-safe": tagIcon(
        '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
        "Sensitive Safe"
      ),
      "cruelty-free": tagIcon(
        '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
        "Cruelty-Free"
      ),
      organic: tagIcon(
        '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 3.5 1 9.8a7 7 0 0 1-9 8.2Z"/><path d="M19 2c-2.26 4.33-5.27 7.14-8 10"/>',
        "Organic"
      ),
      "locally-sourced": tagIcon(
        '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
        "Locally Sourced"
      ),
      "instant-delivery": tagIcon(
        '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
        "Instant delivery"
      )
    };
    function tagPillsHTML(p) {
      var tags = (p.tags || []).filter(function (t) {
        return t !== "bestseller";
      });
      if (!tags.length) return "";
      return (
        '<div class="tag-pills">' +
        tags
          .map(function (t) {
            return '<span class="tag-pill">' + (TAG_LABELS[t] || attrEsc(t)) + "</span>";
          })
          .join("") +
        "</div>"
      );
    }

    function sortProducts(list, mode) {
      var arr = list.slice();
      var shown = cardDisplayPrice;
      if (mode === "price-asc")
        arr.sort(function (a, b) {
          return shown(a) - shown(b);
        });
      else if (mode === "price-desc")
        arr.sort(function (a, b) {
          return shown(b) - shown(a);
        });
      else if (mode === "name-asc")
        arr.sort(function (a, b) {
          return compareAscii(a.name, b.name);
        });
      else if (mode === "rating-desc") {
        arr.sort(function (a, b) {
          var av = a && a.rating && a.rating.count >= 1 ? a.rating.value : -1;
          var bv = b && b.rating && b.rating.count >= 1 ? b.rating.value : -1;
          return (
            bv - av ||
            ((b && b.rating && b.rating.count) || 0) - ((a && a.rating && a.rating.count) || 0)
          );
        });
      }
      var buyable = [];
      var later = [];
      arr.forEach(function (p) {
        (p && p.comingSoon ? later : buyable).push(p);
      });
      return buyable.concat(later);
    }

    function pickFeatured(products) {
      if (!Array.isArray(products)) return [];
      return products.filter(function (p) {
        return p.featured === true;
      });
    }

    function pickNotFoundPopular(products, limit) {
      if (!Array.isArray(products)) return [];
      var max = typeof limit === "number" ? limit : 3;
      var available = products.filter(function (p) {
        return p && !p.comingSoon && !isSoldOutProduct(p);
      });
      var bestsellers = available.filter(function (p) {
        return p.bestseller === true || (Array.isArray(p.tags) && p.tags.includes("bestseller"));
      });
      var featured = available.filter(function (p) {
        return p.featured === true && !bestsellers.includes(p);
      });
      var rest = available.filter(function (p) {
        return !bestsellers.includes(p) && !featured.includes(p);
      });
      return bestsellers.concat(featured, rest).slice(0, max);
    }

    function renderNotFoundPopular(grid, section, catalogData) {
      if (!grid) return 0;
      var picks = catalogData ? pickNotFoundPopular(catalogData.products, 3) : [];
      if (!picks.length) {
        grid.innerHTML = "";
        if (section) section.hidden = true;
        return 0;
      }
      if (section) section.hidden = false;
      renderCards(grid, picks, { eagerFirst: false });
      return picks.length;
    }

    function ratingHTML(p) {
      if (!p.rating || !(p.rating.count >= 1)) return "";
      var full = Math.max(0, Math.min(5, Math.round(Number(p.rating.value) || 0)));
      var stars = "";
      for (var i = 0; i < 5; i++) stars += i < full ? "★" : "☆";
      var reviewWord = p.rating.count === 1 ? "review" : "reviews";
      var valueText = p.rating.value.toFixed(1);
      var plural = p.rating.count === 1 ? "One" : "Other";
      var ratingVars = i18nVarsAttr({ value: valueText, count: p.rating.count });
      return (
        '<div class="card-rating">' +
        '<span data-stars="' +
        full +
        '" aria-hidden="true">' +
        stars +
        "</span>" +
        '<span class="card-rating-count" aria-hidden="true" data-i18n-tpl="tpl.cardRatingVisible' +
        plural +
        '" data-i18n-vars="' +
        ratingVars +
        '">' +
        valueText +
        " &middot; " +
        p.rating.count +
        " " +
        reviewWord +
        "</span>" +
        '<span class="sr-only" data-i18n-tpl="tpl.cardRatingSr' +
        plural +
        '" data-i18n-vars="' +
        ratingVars +
        '">Rated ' +
        valueText +
        " out of 5 stars, " +
        p.rating.count +
        " " +
        reviewWord +
        "</span>" +
        "</div>"
      );
    }

    function intensityBadgeHTML(p) {
      var intensity = p && typeof p.intensity === "string" ? p.intensity.trim() : "";
      if (!intensity) return "";
      return (
        '<span class="card-intensity-badge" data-intensity="' +
        attrEsc(intensity) +
        '">Scent: ' +
        attrEsc(intensity) +
        "</span>"
      );
    }

    function ingredientsHTML(p) {
      if (!p.ingredients || !p.ingredients.length) return "";
      var site = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
      if (site.enableIngredientsModal === false) return "";
      var label =
        (p.ingredientsLabel && p.ingredientsLabel.trim()) ||
        (p.category === "apparel" || p.category === "potions" ? "Materials" : "Ingredients");
      return (
        '<details class="card-ingredients" data-ingredients-for="' +
        attrEsc(p.id) +
        '"><summary>' +
        attrEsc(label) +
        "</summary></details>"
      );
    }

    function renderPointsBadgeHTML(price, loyalty) {
      if (!loyalty || !loyalty.enabled) return "";
      var badge = utils.formatLoyaltyBadgeText
        ? utils.formatLoyaltyBadgeText(price, loyalty)
        : (function () {
            var pts = loyaltyPointsForPrice(price, 1, loyalty);
            var unit = pts === 1 && loyalty.singular ? loyalty.singular : loyalty.name;
            return {
              points: pts,
              unit: unit,
              text: loyalty.emoji + " Earn " + pts + " " + unit
            };
          })();
      return (
        '<span class="alt-points-badge" data-i18n-tpl="tpl.earnPoints" data-i18n-vars="' +
        i18nVarsAttr({ emoji: loyalty.emoji, points: String(badge.points), unit: badge.unit }) +
        '">' +
        attrEsc(badge.text) +
        "</span>"
      );
    }

    function cardHTML(p, opts) {
      opts = opts || {};
      var loyalty = getLoyaltyConfig();
      var shownPrice = cardDisplayPrice(p);
      var defaultOpt = cardDefaultOption(p);
      var unavailable = !!p.comingSoon || isSoldOutProduct(p);
      var pointsBadgeHTML = renderPointsBadgeHTML(shownPrice, loyalty);
      var dispatchHTML = getDispatchBadgeHTML(p);
      var catLabel =
        {
          apparel: "Apparel",
          salves: "Salves & Balms",
          body: "Body & Skin",
          soaks: "Soaks",
          potions: "Potions & Spellwork",
          ritual: "Ritual & Home",
          "gift-cards": "Gift Cards"
        }[p.category] || p.category;
      var wished = isWished(p.id, defaultOpt ? defaultOpt.label : "");
      var compareHTML = "";
      if (
        p.id !== "yallternative-gift-card" &&
        ((typeof hasProductCompare === "function" && hasProductCompare()) ||
          (typeof window !== "undefined" && typeof window.YL_PRODUCT_COMPARE === "function"))
      ) {
        var comparing = isInCompare(p.id);
        compareHTML =
          '<button class="card-compare-btn' +
          (comparing ? " is-comparing" : "") +
          '" type="button" data-id="' +
          attrEsc(p.id) +
          '" data-compare-id="' +
          attrEsc(p.id) +
          '" aria-pressed="' +
          (comparing ? "true" : "false") +
          '" aria-label="' +
          (comparing ? "Comparing " + attrEsc(p.name) : "Compare " + attrEsc(p.name)) +
          '">' +
          '<svg class="yl-icon" width="14" height="14" ' +
          _S.a +
          '><path d="M18 20V10M12 20V4M6 20v-6"/></svg>' +
          "<span>" +
          (comparing ? "Comparing" : "Compare") +
          "</span></button>";
      }
      var vRule = unavailable
        ? null
        : getMatchingVolumeRule(p, defaultOpt ? defaultOpt.label : undefined);
      var volumeNoteHTML = "";
      if (vRule) {
        var promoFormatted =
          vRule.label || vRule.minQuantity + "+ for " + formatMoney(vRule.unitPrice) + " each";
        volumeNoteHTML =
          '<p class="volume-pricing-note" data-i18n-tpl="tpl.volumeNote" data-i18n-vars="' +
          i18nVarsAttr({
            base: formatMoney(shownPrice),
            min: String(vRule.minQuantity),
            price: formatMoney(vRule.unitPrice)
          }) +
          '">' +
          formatMoney(shownPrice) +
          " each · " +
          attrEsc(promoFormatted) +
          " (Mix &amp; Match)</p>";
      }
      return (
        '<article class="card reveal' +
        (unavailable ? " card-unavailable" : "") +
        '" data-id="' +
        attrEsc(p.id) +
        '" data-category="' +
        attrEsc(p.category) +
        '">' +
        '<div class="card-media">' +
        cardGalleryHTML(p, { eager: !!opts.eager, highPriority: !!opts.highPriority }) +
        cardFlagHTML(p) +
        '<button class="wish-btn' +
        (wished ? " active" : "") +
        '" type="button" data-id="' +
        attrEsc(p.id) +
        '" aria-pressed="' +
        (wished ? "true" : "false") +
        '" data-i18n-tpl-aria-label="' +
        (wished ? "tpl.removeFromSaved" : "tpl.saveForLater") +
        '" data-i18n-vars="' +
        i18nVarsAttr({ product: p.name }) +
        '" aria-label="' +
        (wished
          ? "Remove " + attrEsc(p.name) + " from saved items"
          : "Save " + attrEsc(p.name) + " for later") +
        '">' +
        wishHeartSVG +
        "</button>" +
        "</div>" +
        '<div class="card-body">' +
        '<div class="card-topline">' +
        '<span class="card-cat">' +
        attrEsc(catLabel) +
        "</span>" +
        compareHTML +
        "</div>" +
        '<h3><a class="card-title-link" href="/products/' +
        attrEsc(p.id) +
        '.html">' +
        attrEsc(p.name) +
        "</a></h3>" +
        (ratingHTML(p) || intensityBadgeHTML(p)
          ? '<div class="card-rating-row">' + ratingHTML(p) + intensityBadgeHTML(p) + "</div>"
          : "") +
        '<p class="card-blurb">' +
        attrEsc(p.blurb) +
        "</p>" +
        tagPillsHTML(p) +
        ingredientsHTML(p) +
        '<div class="card-foot">' +
        (cardHasPicker(p) ? variantSelectHTML(p) : "") +
        volumeNoteHTML +
        (dispatchHTML || pointsBadgeHTML
          ? '<div class="card-meta">' + dispatchHTML + pointsBadgeHTML + "</div>"
          : "") +
        '<div class="card-foot-row">' +
        '<div class="card-price-block">' +
        cardPriceHTML(p) +
        stockBadgeHTML(p) +
        "</div>" +
        addToCartHTML(p, "", { notifyOnly: true }) +
        "</div>" +
        "</div>" +
        "</div>" +
        "</article>"
      );
    }

    function renderCards(container, products, opts) {
      opts = opts || {};
      var eagerFirst = opts.eagerFirst !== false;
      if (!products || !products.length) {
        container.innerHTML =
          '<div class="yl-no-results" style="grid-column: 1 / -1; text-align: center; padding: 3rem 1.5rem; background: var(--ink-2); border: 1px dashed var(--hide); border-radius: var(--radius-md); margin: 1rem 0;">' +
          '  <span style="display: flex; justify-content: center; margin-bottom: 0.75rem;"><svg class="yl-icon" width="36" height="36" ' +
          _S.b +
          ' style="color: var(--whiskey);">' +
          _S.search +
          '<line x1="8" y1="11" x2="14" y2="11"></line></svg></span>' +
          '  <h3 style="font-family: var(--font-display); margin-bottom: 0.5rem; color: var(--whiskey);">No Apothecary Items Found</h3>' +
          '  <p style="color: var(--paper-dim); max-width: 420px; margin: 0 auto 1.25rem; font-size: 0.9rem;">We couldn\'t find any salves, soaks, or goods matching your search or active filter.</p>' +
          '  <button type="button" class="btn btn-outline btn-sm" id="resetFiltersBtn">Reset Filters & Search</button>' +
          "</div>";
        var resetBtn = container.querySelector("#resetFiltersBtn");
        if (resetBtn) {
          resetBtn.addEventListener("click", function () {
            var searchInput = byId("shopSearch");
            if (searchInput) {
              searchInput.value = "";
              searchInput.dispatchEvent(new Event("input"));
            }
            var allPill = qs('.filter-pill[data-filter="all"]');
            if (allPill) allPill.click();
            var allConcernPill = qs('.concern-pill[data-concern="all"]');
            if (allConcernPill) allConcernPill.click();
            var scentSelect = byId("scentSelect");
            if (scentSelect) {
              scentSelect.value = "all";
              scentSelect.dispatchEvent(new Event("change"));
            }
          });
        }
        return;
      }
      container.innerHTML = products
        .map(function (p, i) {
          return cardHTML(p, {
            eager: eagerFirst && i < EAGER_CARD_COUNT,
            highPriority: eagerFirst && i === 0
          });
        })
        .join("");
      wireReveal(container, eagerFirst);
    }

    function directStaticCards(container) {
      if (!container || typeof container.querySelectorAll !== "function") return [];
      return Array.from(container.querySelectorAll("article.card[data-id]")).filter(function (el) {
        return el.parentNode === container;
      });
    }

    function canHydrateStaticCards(container, products) {
      if (!products || !products.length) return false;
      var cards = directStaticCards(container);
      if (cards.length !== products.length) return false;
      for (var i = 0; i < products.length; i++) {
        if (cards[i].getAttribute("data-id") !== products[i].id) return false;
      }
      return true;
    }

    function hydrateStaticCards(container, products, opts) {
      var eagerFirst = !opts || opts.eagerFirst !== false;
      var cards = directStaticCards(container);
      var loyalty = getLoyaltyConfig();
      var compareIds = getCompareIds();
      for (var i = 0; i < products.length; i++) {
        var p = products[i];
        var card = cards[i];
        if (!card) continue;
        var cBtn = compareIds.length && card.querySelector(".card-compare-btn");
        if (cBtn) {
          var cmp = compareIds.includes(p.id);
          cBtn.classList.toggle("is-comparing", cmp);
          cBtn.setAttribute("aria-pressed", cmp ? "true" : "false");
          cBtn.setAttribute("aria-label", cmp ? "Comparing " + p.name : "Compare " + p.name);
          var cSpan = cBtn.querySelector("span");
          if (cSpan) cSpan.textContent = cmp ? "Comparing" : "Compare";
        }
        var foot = card.querySelector(".card-foot");
        if (foot) {
          var metaHtml =
            getDispatchBadgeHTML(p) + renderPointsBadgeHTML(cardDisplayPrice(p), loyalty);
          var metaEl = foot.querySelector(".card-meta");
          if (metaHtml) {
            if (!metaEl) {
              metaEl = document.createElement("div");
              metaEl.className = "card-meta";
              var footRow = foot.querySelector(".card-foot-row");
              foot.insertBefore(metaEl, footRow || null);
            }
            metaEl.innerHTML = metaHtml;
          } else if (metaEl && metaEl.parentNode) {
            metaEl.parentNode.removeChild(metaEl);
          }
          if (p.stockByOption === true) {
            var priceBlock = foot.querySelector(".card-price-block");
            if (priceBlock) priceBlock.innerHTML = cardPriceHTML(p) + stockBadgeHTML(p);
            var addBtn = foot.querySelector(".yl-add-item");
            var defOpt = cardDefaultOption(p);
            var cap = sizeStockLeft(p, defOpt ? defOpt.label : null);
            if (addBtn && typeof cap === "number" && cap > 0) {
              addBtn.setAttribute("data-item-max-quantity", String(cap));
            }
          }
        }
      }
      syncWishButtons();
      wireReveal(container, eagerFirst);
    }

    function initGrids() {
      var shopGrid = byId("shopGrid");
      var featuredGrid = byId("featuredGrid");
      var notFoundPopularGrid = byId("notFoundPopularGrid");
      var notFoundPopularSection = byId("notFoundPopularSection");
      var filterRow = byId("filterRow");
      var sortSelect = byId("sortSelect");
      var shopCount = byId("shopCount");
      var shopSearch = byId("shopSearch");

      if (shopGrid || featuredGrid || notFoundPopularGrid) {
        var data = window.YL_PRODUCTS;
        if (data) {
          if (featuredGrid) {
            var featuredProducts = pickFeatured(data.products);
            if (canHydrateStaticCards(featuredGrid, featuredProducts)) {
              hydrateStaticCards(featuredGrid, featuredProducts, { eagerFirst: false });
            } else {
              renderCards(featuredGrid, featuredProducts, { eagerFirst: false });
            }
          }
          if (notFoundPopularGrid)
            renderNotFoundPopular(notFoundPopularGrid, notFoundPopularSection, data);
          if (shopGrid) {
            var sf = getShopFilters();
            if (filterRow && sf) {
              sf.buildFilters(
                filterRow,
                data.categories,
                shopGrid,
                data.products,
                sortSelect,
                shopCount,
                shopSearch
              );
            } else {
              renderCards(shopGrid, data.products);
            }
          }
          var sbCatalog = getShopBundles();
          if (!(shopGrid && filterRow) && sbCatalog) sbCatalog.renderBundles(data);
          var sfPickup = getShopFilters();
          if (sfPickup) sfPickup.handlePickupMarketDeepLink();

          fetchLiveInventory(data.products, refreshLiveCards);
        } else {
          if (notFoundPopularGrid)
            renderNotFoundPopular(notFoundPopularGrid, notFoundPopularSection, null);
          console.warn("Product data (assets/js/products-data.js) did not load.");
        }
      }
    }

    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("click", function (e) {
        var dot = e.target?.closest?.(".card-gallery-dot");
        if (!dot) return;
        var gallery = dot.closest(".card-gallery");
        if (!gallery) return;
        var idx = dot.getAttribute("data-idx");
        gallery.setAttribute("data-gallery-pinned", "true");
        var targetSlide = gallery.querySelector('.card-gallery-slide[data-idx="' + idx + '"]');
        hydrateGallerySlide(gallery, targetSlide);
        gallery.querySelectorAll(".card-gallery-slide").forEach(function (slide) {
          slide.classList.toggle("active", slide.getAttribute("data-idx") === idx);
        });
        gallery.querySelectorAll(".card-gallery-dot").forEach(function (d) {
          var active = d === dot;
          d.classList.toggle("active", active);
          d.setAttribute("aria-pressed", active ? "true" : "false");
          d.setAttribute("tabindex", active ? "0" : "-1");
        });
      });

      document.addEventListener("keydown", function (e) {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        var dot = e.target?.closest?.(".card-gallery-dot");
        if (!dot || !dot.parentNode) return;
        var dots = Array.from(dot.parentNode.querySelectorAll(".card-gallery-dot")).filter(
          function (d) {
            return d === dot || d.offsetParent !== null;
          }
        );
        var at = dots.indexOf(dot);
        if (at === -1 || dots.length < 2) return;
        var next = dots[(at + (e.key === "ArrowRight" ? 1 : dots.length - 1)) % dots.length];
        e.preventDefault();
        next.click();
        next.focus();
      });

      function supportsFineHover() {
        return (
          typeof window !== "undefined" &&
          typeof window.matchMedia === "function" &&
          window.matchMedia("(hover: hover) and (pointer: fine)").matches
        );
      }
      document.addEventListener("mouseover", function (e) {
        var dot = e.target?.closest?.(".card-gallery-dot");
        if (dot) prefetchGallerySlide(dot);
        if (!supportsFineHover()) return;
        var gallery = e.target?.closest?.(".card-gallery");
        if (gallery) {
          hydrateGallerySlide(gallery, gallery.querySelector('.card-gallery-slide[data-idx="1"]'));
        }
      });
      document.addEventListener("mouseout", function (e) {
        var gallery = e.target?.closest?.(".card-gallery");
        if (!gallery || !gallery.hasAttribute("data-gallery-pinned")) return;
        if (e.relatedTarget && gallery.contains(e.relatedTarget)) return;
        gallery.removeAttribute("data-gallery-pinned");
      });
      document.addEventListener("focusin", function (e) {
        var dot = e.target?.closest?.(".card-gallery-dot");
        if (dot) prefetchGallerySlide(dot);
      });

      document.addEventListener("change", function (e) {
        var pill = e.target?.closest?.(".variant-pill-input");
        if (pill) {
          var group = pill.closest(".variant-pill-group");
          if (group) syncVariantSelection(group, pill);
          return;
        }
        var select = e.target?.closest?.(".variant-select");
        if (!select) return;
        syncVariantSelection(select);
      });

      document.addEventListener(
        "toggle",
        function (e) {
          var el = e.target;
          if (!el?.open || !el.classList?.contains("card-ingredients") || el.querySelector?.("ul"))
            return;
          var p = getProductMap().get(
            el.getAttribute("data-ingredients-for") ||
              el.closest?.(".card")?.getAttribute("data-id")
          );
          if (!p?.ingredients?.length) return;
          var label =
            (p.ingredientsLabel && p.ingredientsLabel.trim()) ||
            (p.category === "apparel" || p.category === "potions" ? "Materials" : "Ingredients");
          var isTopical =
            p.category !== "apparel" &&
            p.category !== "gift-cards" &&
            p.category !== "potions" &&
            label !== "Materials";
          var g = window.YL_INGREDIENT_GLOSSARY;
          var gItems = (g && g.items) || null;
          var gLabels = (g && g.allergens) || {};
          el.insertAdjacentHTML(
            "beforeend",
            "<ul>" +
              p.ingredients
                .map(function (i) {
                  var entry =
                    gItems &&
                    gItems[
                      String(i || "")
                        .trim()
                        .toLowerCase()
                    ];
                  if (!entry) return "<li>" + attrEsc(i) + "</li>";
                  var badges =
                    isTopical && Array.isArray(entry.a)
                      ? entry.a
                          .map(function (k) {
                            return (
                              '<span class="ing-badge ing-badge--allergen" data-allergen="' +
                              attrEsc(k) +
                              '">' +
                              attrEsc(gLabels[k] || k) +
                              "</span>"
                            );
                          })
                          .join("")
                      : "";
                  var links = "";
                  if (entry.s) {
                    var qName =
                      entry.b ||
                      String(i || "")
                        .replace(/\s*\([^)]*\)\s*$/, "")
                        .trim();
                    links =
                      '<div class="ing-glossary-links">' +
                      '<a href="/ingredients.html#' +
                      attrEsc(entry.s) +
                      '">Glossary entry</a>' +
                      '<a href="/shop.html?q=' +
                      encodeURIComponent(qName) +
                      '">Shop matching products</a>' +
                      "</div>";
                  }
                  var details = entry.n
                    ? '<details class="ing-glossary"><summary class="ing-glossary-toggle" aria-label="What it is: ' +
                      attrEsc(i) +
                      '">What it is</summary><p class="ing-glossary-note">' +
                      attrEsc(entry.n) +
                      "</p>" +
                      links +
                      "</details>"
                    : "";
                  if (!badges && !details) return "<li>" + attrEsc(i) + "</li>";
                  return (
                    '<li class="ing-item"><span class="ing-row"><span class="ing-name">' +
                    attrEsc(i) +
                    "</span>" +
                    badges +
                    "</span>" +
                    details +
                    "</li>"
                  );
                })
                .join("") +
              "</ul>" +
              (p.ingredientsNote
                ? '<p class="ingredients-note">' + attrEsc(p.ingredientsNote) + "</p>"
                : "") +
              '<p class="ingredients-caveat">Have a sensitivity or allergy? Double-check this list before use, and message us with any questions.</p>'
          );
          var lang = window.YL_TRANSLATOR?.getCurrentLanguage?.();
          if (lang && lang !== "en") window.YL_TRANSLATOR.translateTree?.(el, lang);
        },
        true
      );
    }

    return {
      cardGalleryHTML: cardGalleryHTML,
      getMatchingVolumeRule: getMatchingVolumeRule,
      refreshLiveCards: refreshLiveCards,
      unitPriceHTML: unitPriceHTML,
      hydrateGallerySlide: hydrateGallerySlide,
      syncVariantSelection: syncVariantSelection,
      tagPillsHTML: tagPillsHTML,
      sortProducts: sortProducts,
      pickFeatured: pickFeatured,
      pickNotFoundPopular: pickNotFoundPopular,
      renderNotFoundPopular: renderNotFoundPopular,
      ratingHTML: ratingHTML,
      intensityBadgeHTML: intensityBadgeHTML,
      ingredientsHTML: ingredientsHTML,
      renderPointsBadgeHTML: renderPointsBadgeHTML,
      cardHTML: cardHTML,
      renderCards: renderCards,
      directStaticCards: directStaticCards,
      canHydrateStaticCards: canHydrateStaticCards,
      hydrateStaticCards: hydrateStaticCards,
      initGrids: initGrids
    };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeProductCardGrid;
  }
  if (root) {
    root.YL_PRODUCT_CARD_GRID = makeProductCardGrid;
  }
})(typeof window !== "undefined" ? window : null);
