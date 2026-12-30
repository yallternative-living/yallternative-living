/* global module */
/**
 * @fileoverview Product Detail Page runtime: variant actions, live stock updates,
 * bundle sync, ritual builder, sticky bar, gallery swaps, and variant deep-linking.
 * Loaded only by generated products/*.html pages as a plain deferred <script>
 * BEFORE main.js.
 */
((root) => {
  "use strict";

  var makePdpEngine = (S) => {
    S = S || {};
    var {
      LOW_STOCK_THRESHOLD,
      _S,
      addToCartHTML,
      attachSwipe,
      attrEsc,
      bundleMembersAvailable,
      bundlePriceFor,
      bundleVariantMembers,
      byId,
      fetchLiveInventory,
      formatMoney,
      getDispatchBadgeHTML,
      getHdrBottom,
      getLoyaltyConfig,
      getProductMap,
      i18nTr,
      isVariantElSoldOut,
      lowStockBadgeHTML,
      loyaltyPointsForPrice,
      markOptionSoldOut,
      pictureHTML,
      qs,
      qsa,
      rootAbsImage,
      safeImageSrc,
      setTpl,
      sizeStockLeft,
      stockListeners,
      syncWishButtons,
      tr,
      trapDialogTabFocus,
      watchHeaderBottom
    } = S;
    var isBundleAvailable =
      typeof S.isBundleAvailable === "function"
        ? S.isBundleAvailable
        : (b, pMap) =>
            !!(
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

    var pdpProductBuyable =
      typeof S.pdpProductBuyable === "function"
        ? S.pdpProductBuyable
        : (p) =>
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
                )));

    var missingBundleMsg = (el) => {
      var lbl = el?.querySelector(".bundle-variant-label")?.textContent || "an option";
      return i18nTr(
        "tpl.bundleMissingOption",
        { option: lbl },
        "Choose " + lbl + " before adding this set."
      );
    };

    function refreshBundleCardPrice(card) {
      var btn = card.querySelector(".bundle-add-btn");
      if (!btn) return null;
      var chosen = {};
      var missingFields = [];
      var deltaSum = 0;
      card.querySelectorAll(".bundle-variant-field[data-product-id]").forEach((grp) => {
        var r = grp.querySelector('input[type="radio"]:checked');
        if (!r || !r.value || r.disabled) {
          missingFields.push(grp);
          return;
        }
        chosen[grp.getAttribute("data-product-id")] = r.value;
        deltaSum += Number(r.getAttribute("data-delta")) || 0;
      });
      var baseFull = parseFloat(btn.getAttribute("data-bundle-full-price")) || 0;
      var setPrice = parseFloat(btn.getAttribute("data-bundle-price"));
      var now = bundlePriceFor(
        {
          price: isFinite(setPrice) ? setPrice : undefined,
          discountPercent: Number(btn.getAttribute("data-bundle-discount")) || 0
        },
        baseFull,
        deltaSum
      );
      var nowEl = card.querySelector(".bundle-price-now");
      var fullEl = card.querySelector(".bundle-full-price");
      if (nowEl) nowEl.textContent = formatMoney(now);
      if (fullEl) fullEl.textContent = formatMoney(Math.round((baseFull + deltaSum) * 100) / 100);
      btn.setAttribute("data-item-price", now.toFixed(2));
      return { chosen, missing: missingFields[0] || null, missingFields };
    }

    var syncBundleCardOptions =
      typeof S.syncBundleCardOptions === "function"
        ? S.syncBundleCardOptions
        : function (card, pMap) {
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
          };

    function initPdpBundleCards() {
      var sec = byId("pdpBundlesSection");
      if (!sec) return;
      sec.addEventListener("change", (e) => {
        var r = e.target?.closest?.(".bundle-variant-radio");
        var card = r?.closest(".bundle-card");
        if (!card) return;
        r.closest(".bundle-variant-field")?.classList.remove("is-missing");
        var sel = refreshBundleCardPrice(card);
        var err = card.querySelector(".bundle-variant-error");
        if (err && sel && !sel.missing) {
          err.textContent = "";
          err.hidden = true;
        }
      });
      document.addEventListener("yl-language-changed", () => {
        sec.querySelectorAll(".bundle-card .bundle-variant-error:not([hidden])").forEach((err) => {
          var m = err.closest(".bundle-card")?.querySelector(".bundle-variant-field.is-missing");
          if (m) err.textContent = missingBundleMsg(m);
        });
      });
      sec.addEventListener("click", (e) => {
        var btn = e.target?.closest?.(".bundle-add-btn");
        var card = btn?.closest(".bundle-card");
        if (!card) return;
        e.preventDefault();
        var pMap = getProductMap();
        var b = pMap.get(card.getAttribute("data-bundle-id") || btn.getAttribute("data-item-id"));
        syncBundleCardOptions(card, pMap);
        var err = card.querySelector(".bundle-variant-error");
        if (b && !isBundleAvailable(b, pMap)) {
          if (err) {
            err.textContent = "This gift set is currently sold out.";
            err.hidden = false;
          }
          return;
        }
        var sel = refreshBundleCardPrice(card);
        if (!sel) return;
        if (sel.missing) {
          card.querySelectorAll(".bundle-variant-field[data-product-id]").forEach((f) => {
            f.classList.toggle("is-missing", sel.missingFields.includes(f));
          });
          if (err) {
            err.textContent = missingBundleMsg(sel.missing);
            err.hidden = false;
          }
          sel.missing.querySelector('input[type="radio"]:not(:disabled)')?.focus();
          return;
        }
        if (err) {
          err.textContent = "";
          err.hidden = true;
        }
        window.YLCart?.addItem?.({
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

    function setI18nText(el, key, fb) {
      el.removeAttribute("data-i18n-tpl");
      el.removeAttribute("data-i18n-vars");
      el.setAttribute("data-i18n", key);
      el.__ylOriginalText = undefined;
      el.textContent = tr(key, fb);
    }
    function syncPdpVariantActions(val, soldOut) {
      var doc = document;
      var actions = doc.querySelector(".pdp-actions");
      var addBtn =
        doc.getElementById("pdpAddToCart") || doc.querySelector(".pdp-actions .yl-add-item");
      var buyBtn = doc.getElementById("pdpBuyNow");
      if (!actions || (!addBtn && !buyBtn)) return;
      var stickyAdd = doc.querySelector("#pdpStickyBar .pdp-sticky-add-btn.yl-add-item");
      [actions.querySelector(".pdp-qty"), addBtn, buyBtn, stickyAdd].forEach((el) => {
        if (el) el.hidden = soldOut;
      });
      var notifyBtn = doc.getElementById("pdpVariantNotifyBtn");
      var stickyNotify = doc.getElementById("pdpStickyVariantNotifyBtn");
      if (soldOut) {
        var id =
          (addBtn && addBtn.getAttribute("data-item-id")) ||
          (buyBtn && buyBtn.getAttribute("data-item-id")) ||
          "";
        var ensureBtn = function (el, btnId, cls, parent, before) {
          if (!el && id && parent) {
            el = doc.createElement("button");
            el.type = "button";
            el.id = btnId;
            el.className = cls + " yl-notify-toggle";
            parent.insertBefore(el, before);
          }
          if (el) {
            el.setAttribute("data-notify-for", id);
            el.setAttribute("data-notify-variant", val || "");
            el.hidden = false;
          }
          return el;
        };
        notifyBtn = ensureBtn(
          notifyBtn,
          "pdpVariantNotifyBtn",
          "btn btn-primary btn-lg pdp-cta-btn",
          actions,
          actions.querySelector(".pdp-wish-btn")
        );
        if (notifyBtn) {
          if (val) {
            notifyBtn.removeAttribute("data-i18n");
            setTpl(notifyBtn, "Notify me when " + val + " is back", "tpl.pdpNotifyVariantBack", {
              variant: val
            });
          } else {
            setI18nText(notifyBtn, "pdp.notifyBack", "Notify me when it is back");
          }
        }
        stickyNotify = ensureBtn(
          stickyNotify,
          "pdpStickyVariantNotifyBtn",
          "btn btn-outline btn-sm pdp-sticky-add-btn",
          stickyAdd && stickyAdd.parentNode,
          stickyAdd && stickyAdd.nextSibling
        );
        if (stickyNotify) setI18nText(stickyNotify, "pdp.notifyMe", "Notify Me");
      } else {
        if (notifyBtn) notifyBtn.hidden = true;
        if (stickyNotify) stickyNotify.hidden = true;
      }
      if (pdpCtaRewatch) pdpCtaRewatch();
    }

    function syncPdpSoldOutOptions(p) {
      var group = qs(".pdp-details .pdp-variant-group");
      if (!group || !p?.variants?.options?.length) return;
      var stickyGroup = qs("#pdpStickyBar .pdp-sticky-variant-group");
      var displaced = false;
      group.querySelectorAll('input[type="radio"]').forEach((radio) => {
        var opt = p.variants.options.find((o) => o && o.label === radio.value);
        if (!opt?.soldOut || radio.getAttribute("data-sold-out") === "true") return;
        markOptionSoldOut(radio, true);
        stickyGroup?.querySelectorAll('input[type="radio"]').forEach((sRadio) => {
          if (sRadio.value === radio.value) markOptionSoldOut(sRadio, true);
        });
        if (radio.checked) displaced = !(radio.checked = false);
      });
      if (!displaced) return;
      var next = group.querySelector(
        'input[type="radio"]:not([data-sold-out="true"]):not([disabled])'
      );
      if (!next) return;
      next.checked = true;
      next.dispatchEvent(new Event("change", { bubbles: true }));
    }

    /* What the page's stock badge and quantity cap count: the size selected
     where sizes are counted separately, else the product. */
    function pdpStockLeft(p) {
      if (!p || p.stockByOption !== true || !p.variants) return p ? p.stock : undefined;
      var radio = qs('.pdp-details .pdp-variant-group input[type="radio"]:checked');
      return sizeStockLeft(p, radio ? radio.value : null);
    }

    var pdpStockRefresh = null;
    var pdpCtaRewatch = null;

    /* The PDP is static markup: patch its two Add to Cart buttons and the
     quantity cap from the live count. Sold out swaps the buttons for the
     same inert button build-site-data.js renders when the CMS says 0. */
    function applyLiveStockToPdp(p) {
      if (!p || typeof p.stock !== "number" || !Number.isFinite(p.stock)) return;
      if (p.stockByOption === true && p.stock > 0) syncPdpSoldOutOptions(p);
      /* `left` is what the badge and the cap count: the whole product's count,
       or -- sizes counted separately -- the selected size's. The page only
       goes "Sold Out" when the product as a whole has nothing left. */
      var rawLeft = p.stock <= 0 ? 0 : pdpStockLeft(p);
      var left = typeof rawLeft === "number" && Number.isFinite(rawLeft) ? rawLeft : p.stock;
      var btnSel = "#pdpAddToCart, .pdp-cta-btn.yl-add-item, .pdp-sticky-add-btn.yl-add-item";
      var buttons = qsa(btnSel);
      var qtyInput = byId("pdpQty");
      var actions = qs(".pdp-actions");
      if (!buttons.length) {
        /* Built as sold out, so there are only "Notify me" buttons. Restocked
         since in /admin's Live Inventory, they become Add to Cart. With sizes
         nothing is wired to the choice: that page waits for a publish. */
        var asks = qsa(".pdp-cta-btn.yl-notify-toggle, .pdp-sticky-add-btn.yl-notify-toggle");
        if (left <= 0 || p.variants || p.inStock === false || !asks.length) return;
        asks.forEach((ask) => {
          ask.outerHTML = addToCartHTML(
            p,
            ask.classList.contains("pdp-cta-btn") ? "btn-lg pdp-cta-btn" : "pdp-sticky-add-btn"
          );
        });
        qsa(".pdp-express, .pdp-details .stock-badge.sold-out").forEach((el) => {
          el.remove();
        });
        buttons = qsa(btnSel);
      }
      if (p.stock <= 0) {
        buttons.forEach((btn) => {
          var inert = document.createElement("button");
          inert.type = "button";
          inert.className = btn.className
            .replace(/\byl-add-item\b/, "")
            .replace(/\s+/g, " ")
            .trim();
          inert.disabled = true;
          inert.setAttribute("aria-disabled", "true");
          setI18nText(inert, "pdp.soldOut", "Sold Out");
          btn.parentNode.replaceChild(inert, btn);
        });
        if (qtyInput) qtyInput.disabled = true;
        qsa(".pdp-qty-btn").forEach((b) => (b.disabled = true));
        /* Buy Now was left live beside a disabled "Sold Out": it posts straight
         to checkout, which refuses the line, so the shopper got an error
         after "Redirecting..." (live audit 2026-12-09, cream deodorant). A
         page the BUILD knows is sold out offers the restock list in that
         spot; a page the LEDGER says is sold out now does the same. */
        var buyNow = byId("pdpBuyNow");
        if (buyNow?.parentNode && p.id) {
          var notify = document.createElement("button");
          notify.type = "button";
          notify.className = "btn btn-outline btn-lg pdp-buy-now-btn yl-notify-toggle";
          notify.setAttribute("data-notify-for", String(p.id));
          setI18nText(notify, "pdp.notifyBack", "Notify me when it is back");
          buyNow.parentNode.replaceChild(notify, buyNow);
        }
      } else if (left <= 0) {
        var checkedSold = qs('.pdp-details .pdp-variant-group input[type="radio"]:checked');
        syncPdpVariantActions(checkedSold ? checkedSold.value : "", true);
      } else {
        /* Two numbers, kept apart on purpose. The LINE's cap is the shelf:
         what the cart may hold of this product (or this size), the same
         number a shop card, a reload (cart.js sanitizeStoredItems) and the
         Worker use. The stepper's 10 is only how many one tap adds; it used
         to be written onto the button as the line cap too, so a line added
         here stopped at 10 and the same line after a reload went to 173. */
        var cap = Math.min(left, 10);
        buttons.forEach((btn) => {
          btn.setAttribute("data-item-max-quantity", String(left));
          // The button carries its own quantity too; a stale 5 over a cap of 2
          // only worked because cart.js re-clamps -- keep them in step anyway.
          if (parseInt(btn.getAttribute("data-item-quantity"), 10) > cap) {
            btn.setAttribute("data-item-quantity", String(cap));
          }
        });
        if (qtyInput) {
          qtyInput.setAttribute("max", String(cap));
          if (parseInt(qtyInput.value, 10) > cap) qtyInput.value = String(cap);
        }
      }
      /* The count baked into the page at build time ("Only 5 left in this
       batch") stayed on screen next to the live badge, so a sold-out page
       read "Only 5 left" and "Sold out" at once. The live number replaces
       it, whatever it says. */
      qsa(".pdp-details .stock-badge.low-stock").forEach((b) => {
        if (!b.closest(".pdp-live-stock")) b.remove();
      });
      if (actions) {
        /* The live badge is a SIBLING of .pdp-actions (inserted before it
         below), so looking for it inside .pdp-actions never found it and a
         second refresh stacked a second badge. */
        var badge = actions.parentNode.querySelector(".pdp-live-stock");
        var html =
          left <= 0
            ? '<span class="stock-badge sold-out" data-i18n="shop.soldOut">' +
              attrEsc(tr("shop.soldOut", "Sold out")) +
              "</span>"
            : left <= LOW_STOCK_THRESHOLD
              ? lowStockBadgeHTML(left)
              : "";
        if (!badge && html) {
          badge = document.createElement("div");
          badge.className = "pdp-live-stock";
          actions.parentNode.insertBefore(badge, actions);
        }
        if (badge) badge.innerHTML = html;
      }
      syncPdpBundlesSection(p);
    }

    function syncPdpBundlesSection(p) {
      var section = byId("pdpBundlesSection");
      if (!section) return;
      var pMap = getProductMap();
      var vis = [];
      section.querySelectorAll(".bundle-card[data-bundle-id]").forEach((card) => {
        var b = pMap.get(card.getAttribute("data-bundle-id"));
        var ok = !b || isBundleAvailable(b, pMap);
        card.hidden = !ok;
        if (ok) {
          syncBundleCardOptions(card, pMap);
          if (b) vis.push(b);
        }
      });
      var boxCard = section.querySelector(".pdp-custom-box-card");
      var hasBox = !!(
        boxCard && pdpProductBuyable(p || pMap.get(boxCard.getAttribute("data-custom-box-product")))
      );
      if (boxCard) boxCard.hidden = !hasBox;
      var jump = qs(".pdp-bundle-jump");
      var hide = !vis.length && !hasBox;
      section.hidden = hide;
      if (jump) jump.hidden = hide;
      var span = !hide && jump?.querySelector("span");
      if (!span) return;
      var pcts = vis.map((b) => +b.discountPercent || 0).filter(Boolean);
      var maxP = Math.max(0, ...pcts);
      var minP = pcts.length ? Math.min(...pcts) : 0;
      var boxP = hasBox ? +window.YL_PRODUCTS?.shop?.customBox?.discountPercent || 10 : 0;
      var n = vis.length;
      var topP = n && hasBox ? Math.max(maxP, boxP) : n ? maxP : boxP;
      var hasRange = n && (maxP !== minP || (hasBox && boxP && boxP !== topP));
      var sets = n === 1 ? "a gift set" : n + " gift sets";
      var jumpKey =
        n && hasBox
          ? hasRange
            ? n === 1
              ? "tpl.pdpJumpUpToOneOrBox"
              : "tpl.pdpJumpUpToManyOrBox"
            : n === 1
              ? "tpl.pdpJumpOneOrBox"
              : "tpl.pdpJumpManyOrBox"
          : n
            ? hasRange
              ? n === 1
                ? "tpl.pdpJumpUpToOne"
                : "tpl.pdpJumpUpToMany"
              : n === 1
                ? "tpl.pdpJumpOne"
                : "tpl.pdpJumpMany"
            : "tpl.pdpJumpBox";
      setTpl(
        span,
        "Save " +
          (hasRange ? "up to " : "") +
          topP +
          "% in " +
          (n && hasBox ? sets + " or a custom box" : n ? sets : "a Pick & Mix custom box"),
        jumpKey,
        n > 1 ? { pct: topP, count: n } : { pct: topP }
      );
    }

    /**
     * Initializes the PDP ritual section, dynamic bundle pricing, and 1-click add to cart.
     */
    /* A cart line for a ritual/cross-sell add. Reads the tile's inline variant
     <select> first so shoppers confirm sizes, scents, or blends directly inside
     the ritual card; falls back to the checked PDP variant radio on the
     product's own page, or the first in-stock option. */
    function ritualCartLine(product, section) {
      var line = {
        id: product.id,
        name: product.name,
        price: product.price,
        image: product.image,
        category: product.category,
        qty: 1
      };
      if (typeof product.stock === "number" && product.stock > 0) {
        line.maxQty = product.stock;
      }
      var variants = product.variants;
      if (!variants || !Array.isArray(variants.options) || !variants.options.length) return line;
      var chosen = null;
      var tileRow = null;
      if (section && typeof section.querySelectorAll === "function") {
        var rows = section.querySelectorAll(".pdp-ritual-item");
        for (var ri = 0; ri < rows.length; ri++) {
          if (rows[ri].getAttribute("data-product-id") === product.id) {
            tileRow = rows[ri];
            break;
          }
        }
      }
      var inlineRadio = tileRow
        ? tileRow.querySelector('.pdp-ritual-variant-group input[type="radio"]:checked')
        : null;
      if (inlineRadio && inlineRadio.value) {
        var radioVal = inlineRadio.value;
        chosen = variants.options.find(function (o) {
          return o && o.label === radioVal && !o.soldOut;
        });
      }
      if (!chosen) {
        var thisItem = section ? section.querySelector(".pdp-ritual-checkbox[disabled]") : null;
        var thisRow = thisItem?.closest?.(".pdp-ritual-item");
        var current = thisRow ? thisRow.getAttribute("data-product-id") : null;
        var radio = qs('.pdp-variant-group input[type="radio"]:checked');
        if (radio && document.body.classList.contains("pdp-page") && current === product.id) {
          var radioLabel = radio.value;
          chosen = variants.options.find(function (o) {
            return o && o.label === radioLabel && !o.soldOut;
          });
        }
      }
      if (!chosen) {
        chosen = variants.options.find(function (o) {
          return o && !o.soldOut;
        });
      }
      if (!chosen) return line;
      var delta = Number(chosen.priceDelta) || 0;
      line.variantName = variants.name || "Option";
      line.variantLabel = chosen.label;
      line.variantDelta = delta;
      /* Keep base product.price because cart.js computes unitPrice as
       item.price + item.variantDelta; adding delta here would double-apply it. */
      line.price = product.price;
      return line;
    }

    var pdpRitualRefresh = null;
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("yl-language-changed", function () {
        if (pdpRitualRefresh) pdpRitualRefresh();
      });
    }

    function initPdpRitualSection(containerEl) {
      if (typeof document === "undefined") return;
      var section = containerEl || byId("pdpRitualSection");
      if (!section) return;

      var checkboxes = section.querySelectorAll(".pdp-ritual-checkbox");
      var variantRadios = section.querySelectorAll(".pdp-ritual-variant-radio");
      var totalPriceEl =
        section.querySelector("#pdpRitualTotalPrice") ||
        section.querySelector(".pdp-ritual-total-price");
      var btnPriceEl = section.querySelector(".ritual-btn-price");
      var addBtn =
        section.querySelector("#pdpRitualAddBtn") || section.querySelector(".pdp-ritual-add-btn");
      var shippingBadge =
        section.querySelector("#pdpRitualShippingBadge") ||
        section.querySelector(".pdp-ritual-shipping-badge");

      function syncThisItemSelectFromPdp() {
        if (containerEl || !document.body.classList.contains("pdp-page")) return;
        var thisCb = section.querySelector(".pdp-ritual-checkbox[disabled]");
        var thisRow = thisCb?.closest?.(".pdp-ritual-item");
        var thisGroup = thisRow ? thisRow.querySelector(".pdp-ritual-variant-group") : null;
        if (!thisGroup) return;
        var radio = qs('.pdp-details .pdp-variant-group input[type="radio"]:checked');
        if (radio && radio.value) {
          Array.from(thisGroup.querySelectorAll('input[type="radio"]')).forEach(function (r) {
            if (r.value === radio.value && !r.checked && !r.disabled) r.checked = true;
          });
        }
      }

      /* Prices come from the line Add All would put in the cart, so the size on
       screen is the size in the total: the block quoted $30 and added $38
       after a size picked in the sticky bar, and the photo viewer always
       quoted the default size (live audit 2026-12-11). A partner that has
       sold out leaves the block; if this product has, the block goes. */
      function priceItems() {
        var pMap = getProductMap();
        checkboxes = [...checkboxes].filter(function (cb) {
          var row = cb.closest(".pdp-ritual-item");
          var product = row && pMap ? pMap.get(row.getAttribute("data-product-id")) : null;
          if (!product) return true;
          if (product.comingSoon || product.inStock === false || product.stock === 0) {
            if (cb.disabled) {
              section.hidden = true;
              return true;
            }
            var plus = row.previousElementSibling;
            if (plus && plus.classList.contains("pdp-ritual-plus")) plus.remove();
            row.remove();
            return false;
          }
          var line = ritualCartLine(product, section);
          var price = Math.max(0, (Number(line.price) || 0) + (Number(line.variantDelta) || 0));
          var priceEl = row.querySelector(".pdp-ritual-item-price");
          cb.setAttribute("data-price", price.toFixed(2));
          if (priceEl) priceEl.textContent = formatMoney(price);
          return true;
        });
        if (checkboxes.length < 2) section.hidden = true;
      }

      function updateTotals() {
        var sum = 0;
        var count = 0;
        syncThisItemSelectFromPdp();
        priceItems();
        var totalAvailable = checkboxes.length;
        checkboxes.forEach(function (cb) {
          var tile = cb.closest(".pdp-ritual-item");
          var tileGroup = tile ? tile.querySelector(".pdp-ritual-variant-group") : null;
          if (cb.checked) {
            sum += parseFloat(cb.getAttribute("data-price")) || 0;
            count++;
            if (tile) tile.classList.add("is-checked");
            if (tileGroup) tileGroup.disabled = false;
          } else {
            if (tile) tile.classList.remove("is-checked");
            if (tileGroup) tileGroup.disabled = true;
          }
        });

        if (totalPriceEl) totalPriceEl.textContent = formatMoney(sum);
        if (btnPriceEl) btnPriceEl.textContent = formatMoney(sum);

        if (addBtn) {
          var iconSvg =
            '<svg class="yl-icon" width="18" height="18" ' + _S.a + ">" + _S.cart + "</svg>";
          var label =
            count === totalAvailable
              ? tr("pdp.addAllToCart", null, "Add All to Cart")
              : count > 1
                ? tr(
                    "tpl.addSelectedToCart",
                    { count: count },
                    "Add Selected (" + count + ") to Cart"
                  )
                : count === 1
                  ? tr("pdp.addItemToCart", null, "Add Item to Cart")
                  : tr("pdp.selectItems", null, "Select Items");
          addBtn.innerHTML =
            iconSvg +
            "<span>" +
            attrEsc(label) +
            ' · <span class="ritual-btn-price">' +
            (count > 0 ? formatMoney(sum) : "$0") +
            "</span></span>";
          addBtn.disabled = count === 0;
        }

        if (shippingBadge) {
          var rawShipThresh =
            window.YL_PRODUCTS && window.YL_PRODUCTS.shop
              ? window.YL_PRODUCTS.shop.freeShippingThreshold
              : undefined;
          var shipThresh =
            rawShipThresh === null || rawShipThresh === undefined || rawShipThresh === ""
              ? 40
              : isFinite(Number(rawShipThresh))
                ? Number(rawShipThresh)
                : 40;
          if (shipThresh > 0 && sum >= shipThresh) {
            shippingBadge.hidden = false;
            shippingBadge.removeAttribute("hidden");
          } else {
            shippingBadge.hidden = true;
            shippingBadge.setAttribute("hidden", "");
          }
        }
      }

      checkboxes.forEach(function (cb) {
        cb.addEventListener("change", updateTotals);
      });

      variantRadios.forEach(function (rad) {
        rad.addEventListener("change", function () {
          if (!rad.checked) return;
          var row = rad.closest ? rad.closest(".pdp-ritual-item") : null;
          var isThisItem = Boolean(row && row.querySelector(".pdp-ritual-checkbox[disabled]"));
          if (isThisItem && !containerEl && document.body.classList.contains("pdp-page")) {
            var radios = qsa('.pdp-details .pdp-variant-group input[type="radio"]');
            for (var i = 0; i < radios.length; i++) {
              if (radios[i].value === rad.value) {
                if (!radios[i].checked) {
                  radios[i].checked = true;
                  radios[i].dispatchEvent(new Event("change", { bubbles: true }));
                }
                return;
              }
            }
          }
          updateTotals();
        });
      });

      /* The page's own block follows the size picker, the sticky bar's picker
       (syncVariant, which fires no event) and the live count. */
      if (!containerEl) {
        pdpRitualRefresh = updateTotals;
        stockListeners.push(updateTotals);
        qsa('.pdp-details .pdp-variant-group input[type="radio"]').forEach(function (radio) {
          radio.addEventListener("change", updateTotals);
        });
      }

      if (addBtn) {
        addBtn.addEventListener("click", function () {
          var itemsToAdd = [];
          var pMap = getProductMap();
          checkboxes.forEach(function (cb) {
            if (cb.checked) {
              var itemLabel = cb.closest(".pdp-ritual-item");
              var prodId = itemLabel ? itemLabel.getAttribute("data-product-id") : null;
              if (!prodId && cb.hasAttribute("data-product-id")) {
                prodId = cb.getAttribute("data-product-id");
              }
              var product = pMap ? pMap.get(prodId) : null;
              if (
                !product &&
                window.YL_SEARCH_INDEX &&
                Array.isArray(window.YL_SEARCH_INDEX.products)
              ) {
                product = window.YL_SEARCH_INDEX.products.find(function (p) {
                  return p && p.id === prodId;
                });
              }
              if (
                product &&
                !product.comingSoon &&
                product.inStock !== false &&
                product.stock !== 0
              ) {
                itemsToAdd.push(ritualCartLine(product, section));
              }
            }
          });

          if (itemsToAdd.length) {
            if (window.YLCart && typeof window.YLCart.addItems === "function") {
              window.YLCart.addItems(itemsToAdd);
            } else if (window.YLCart && typeof window.YLCart.addItem === "function") {
              itemsToAdd.forEach(function (item) {
                window.YLCart.addItem(item);
              });
            }
          }
        });
      }

      updateTotals();
    }

    /**
     * Initializes Mobile Sticky Add-to-Cart Bottom Bar on PDPs (R1).
     * Observes primary purchase CTA container via IntersectionObserver to toggle sticky bar visibility,
     * provides two-way variant selection and price synchronization, and interfaces with cart.js.
     */
    function initPdpStickyBar() {
      if (typeof document === "undefined") return;
      var stickyBar = byId("pdpStickyBar");
      if (!stickyBar) return;
      /* The bar is 65-141px tall depending on its variant control; the body
       reserve was a fixed 72px, so on narrow phones the bar sat over the last
       footer line for good. Measure it instead. */
      function syncStickyReserve() {
        var isVisible = stickyBar.classList.contains("is-visible");
        var h = isVisible ? stickyBar.offsetHeight || 0 : 0;
        /* At >=768px the bar is display:none (offsetHeight === 0), and while the
         bar is hidden (initial load or primary CTA in view) no reserve is
         needed; clear inline bottom padding and --pdp-sticky-h so nothing
         leaves stale dead space under the PDP footer. */
        if (!h) {
          document.body.style.paddingBottom = "";
          document.documentElement.style.removeProperty("--pdp-sticky-h");
          return;
        }
        document.body.style.paddingBottom = h + 12 + "px";
        /* For whatever else is pinned to the bottom edge (styles.css lifts the
         compare tray and the update toast, and reserves root scroll-padding-bottom,
         using this measured height). */
        document.documentElement.style.setProperty("--pdp-sticky-h", h + "px");
      }

      /* Show the sticky bar on mobile only after the shopper scrolls past the
       primary buy button (or #giftCardConfigurator on the gift card PDP) above
       the sticky header. Keeping it hidden on initial load avoids clipping
       above-the-fold variant pills and prevents bottom chrome stacking before
       scrolling. What is watched is the button itself, not the .pdp-actions
       row around it: "on screen" means at least 60% of the button is visible
       below the sticky header, so the bar and real button never double up. */
      var stickyAddLink = stickyBar.querySelector(".pdp-sticky-add-btn");
      var isGiftCardAnchor =
        !!stickyAddLink &&
        typeof stickyAddLink.getAttribute === "function" &&
        stickyAddLink.getAttribute("href") === "#giftCardConfigurator";

      function findPrimaryCta() {
        if (isGiftCardAnchor) {
          var configurator = byId("giftCardConfigurator");
          if (configurator) return configurator;
        }
        return (
          qs(".pdp-actions .pdp-cta-btn:not([hidden])") ||
          qs(".pdp-actions .pdp-cta-btn") ||
          qs(".pdp-actions") ||
          qs(".pdp-cta-btn") ||
          qs(".pdp-details")
        );
      }
      var primaryCta = findPrimaryCta();
      var ctaObserver = null;
      var observedHeaderBottom = -1;

      var stickyTrigger = stickyBar.querySelector(".pdp-sticky-variant-trigger");
      var stickySheet = stickyBar.querySelector(".pdp-sticky-variant-sheet");
      var stickySheetClose = stickyBar.querySelector(".pdp-sticky-variant-sheet-close");
      var stickyGroup = stickyBar.querySelector(".pdp-sticky-variant-group");
      var stickySelect = stickyBar.querySelector(".pdp-sticky-variant-select");

      function setStickySheetOpen(open, restoreFocus) {
        if (!stickySheet || !stickyTrigger) return;
        stickySheet.hidden = !open;
        stickyTrigger.setAttribute("aria-expanded", open ? "true" : "false");
        if (open) {
          var target =
            (stickyGroup &&
              stickyGroup.querySelector('input[type="radio"]:checked:not(:disabled)')) ||
            (stickyGroup && stickyGroup.querySelector('input[type="radio"]:not(:disabled)')) ||
            stickySheetClose;
          target?.focus?.();
        } else if (restoreFocus && typeof stickyTrigger.focus === "function") {
          stickyTrigger.focus();
        }
      }

      function isStickyViewport() {
        if (typeof window === "undefined") return true;
        var h = window.innerHeight;
        return window.innerWidth < 768 && (typeof h !== "number" || h === 0 || h > 500);
      }

      function setStickyVisible(show) {
        if (show && isStickyViewport()) {
          stickyBar.classList.add("is-visible");
          syncStickyReserve();
          stickyBar.setAttribute("aria-hidden", "false");
        } else {
          setStickySheetOpen(false, false);
          stickyBar.classList.remove("is-visible");
          stickyBar.setAttribute("aria-hidden", "true");
          syncStickyReserve();
        }
      }

      function observePrimaryCta(headerBottom) {
        if (!primaryCta || typeof IntersectionObserver === "undefined") return;
        if (typeof headerBottom !== "number" || headerBottom < 0) {
          headerBottom = getHdrBottom() >= 0 ? getHdrBottom() : 0;
        }
        if (ctaObserver && headerBottom === observedHeaderBottom) return;
        if (ctaObserver) ctaObserver.disconnect();
        observedHeaderBottom = headerBottom;
        var useConfiguratorThreshold =
          isGiftCardAnchor && primaryCta && primaryCta.id === "giftCardConfigurator";
        ctaObserver = new IntersectionObserver(
          function (entries) {
            var replaced = false;
            entries.forEach(function (entry) {
              /* applyLiveStockToPdp swaps a sold-out page's button for an inert
               one. The observer would go on reporting the detached button as
               off screen for ever, so pick up the one that replaced it. */
              if (entry.target && entry.target.isConnected === false) {
                replaced = true;
                return;
              }
              var isMobile = isStickyViewport();
              var ctaOnScreen = useConfiguratorThreshold
                ? entry.isIntersecting
                : entry.isIntersecting && entry.intersectionRatio >= 0.6;
              var scrolledPastCta = Boolean(
                entry.boundingClientRect && entry.boundingClientRect.top < headerBottom
              );
              setStickyVisible(isMobile && !ctaOnScreen && scrolledPastCta);
            });
            if (replaced) {
              primaryCta = findPrimaryCta();
              observedHeaderBottom = -1;
              observePrimaryCta(getHdrBottom() >= 0 ? getHdrBottom() : 0);
            }
          },
          {
            threshold: useConfiguratorThreshold ? 0 : [0, 0.6],
            rootMargin: "-" + headerBottom + "px 0px 0px 0px"
          }
        );
        ctaObserver.observe(primaryCta);
      }
      watchHeaderBottom(observePrimaryCta);

      /* IntersectionObserver does not fire when a fast scroll or anchor jump
       moves primaryCta from below the fold directly above the viewport (0 -> 0)
       or back to top; a rAF-throttled passive scroll check covers those jumps. */
      var stickyScrollRaf = 0;
      function syncStickyFromPosition() {
        stickyScrollRaf = 0;
        if (!primaryCta || !primaryCta.isConnected) return;
        if (typeof primaryCta.getBoundingClientRect !== "function") return;
        var rect = primaryCta.getBoundingClientRect();
        var vh = typeof window !== "undefined" ? window.innerHeight || 0 : 0;
        var hb =
          observedHeaderBottom >= 0
            ? observedHeaderBottom
            : getHdrBottom() >= 0
              ? getHdrBottom()
              : 0;
        var seen = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, hb));
        var ratio = rect.height > 0 ? seen / rect.height : 0;
        var isIntersecting = seen > 0;
        var isMobile = isStickyViewport();
        var useCfg = isGiftCardAnchor && primaryCta.id === "giftCardConfigurator";
        var ctaOnScreen = useCfg ? isIntersecting : isIntersecting && ratio >= 0.6;
        setStickyVisible(isMobile && !ctaOnScreen && rect.top < hb);
      }
      window.addEventListener(
        "scroll",
        function () {
          if (stickyScrollRaf) return;
          stickyScrollRaf =
            typeof window.requestAnimationFrame === "function"
              ? window.requestAnimationFrame(syncStickyFromPosition)
              : setTimeout(syncStickyFromPosition, 16);
        },
        { passive: true }
      );
      /* Selling out swaps the page's button. If the old one was off screen the
       observer had nothing more to report, and the bar stayed up over the new
       one: two "Sold Out" at once (live audit 2026-12-11). */
      pdpCtaRewatch = function () {
        var next = findPrimaryCta();
        if (primaryCta && primaryCta.isConnected && primaryCta === next) return;
        primaryCta = next;
        observedHeaderBottom = -1;
        observePrimaryCta(getHdrBottom() >= 0 ? getHdrBottom() : 0);
      };

      window.addEventListener(
        "resize",
        function () {
          if (!isStickyViewport()) {
            setStickyVisible(false);
          } else {
            syncStickyFromPosition();
            syncStickyReserve();
          }
        },
        { passive: true }
      );

      var mainSelect = qs(".pdp-details .variant-select");
      var mainGroup = qs(".pdp-details .pdp-variant-group");
      var variantCurrent = byId("pdpVariantCurrent");

      function syncVariant(selectedOpt, selectEl, targetSelect) {
        if (!selectedOpt) return;
        var val = selectedOpt.value;
        var delta = parseFloat(selectedOpt.getAttribute("data-delta")) || 0;
        var basePrice = parseFloat(selectEl.getAttribute("data-base-price")) || 0;
        var newPrice = basePrice + delta;

        if (targetSelect && targetSelect.value !== val) {
          targetSelect.value = val;
        }
        if (mainGroup) {
          mainGroup.querySelectorAll('input[type="radio"]').forEach(function (r) {
            if (r.value === val && !r.checked) r.checked = true;
          });
        }
        if (stickyGroup) {
          stickyGroup.querySelectorAll('input[type="radio"]').forEach(function (r) {
            if (r.value === val && !r.checked) r.checked = true;
          });
        }
        updatePdpVariantDom(
          val,
          newPrice,
          basePrice,
          selectedOpt.getAttribute ? selectedOpt.getAttribute("data-image") : "",
          isVariantElSoldOut(selectedOpt),
          true
        );
        if (pdpStockRefresh) pdpStockRefresh();
        if (pdpRitualRefresh) pdpRitualRefresh();
      }

      if (stickyTrigger && stickySheet) {
        stickyTrigger.addEventListener("click", function () {
          setStickySheetOpen(stickySheet.hidden, false);
        });
        if (stickySheetClose) {
          stickySheetClose.addEventListener("click", function () {
            setStickySheetOpen(false, true);
          });
        }
        stickySheet.addEventListener("keydown", function (e) {
          if (e.key === "Escape") {
            e.preventDefault();
            setStickySheetOpen(false, true);
          } else if (e.key === "Tab") {
            trapDialogTabFocus(e, stickySheet);
          } else if (
            (e.key === "Enter" || e.key === " ") &&
            e.target &&
            e.target.type === "radio"
          ) {
            e.preventDefault();
            if (!e.target.disabled && !e.target.checked) {
              e.target.checked = true;
              syncVariant(e.target, stickyGroup, mainSelect);
            }
            setStickySheetOpen(false, true);
          }
        });
        document.addEventListener("keydown", function (e) {
          if (e.key !== "Escape" || stickySheet.hidden) return;
          e.preventDefault();
          setStickySheetOpen(false, true);
        });
        document.addEventListener("click", function (e) {
          if (stickySheet.hidden) return;
          if (stickySheet.contains(e.target) || stickyTrigger.contains(e.target)) return;
          setStickySheetOpen(false, false);
        });
      }

      if (stickyGroup) {
        stickyGroup.addEventListener("change", function (e) {
          var radio = e.target;
          if (!radio || radio.type !== "radio" || !radio.checked) return;
          syncVariant(radio, stickyGroup, mainSelect);
        });
        stickyGroup.addEventListener("click", function (e) {
          if (!(e.detail > 0) || !stickySheet || stickySheet.hidden) return;
          var opt = e.target?.closest?.(".pdp-variant-option");
          if (!opt) return;
          var radio = opt.querySelector ? opt.querySelector('input[type="radio"]') : null;
          if (!radio || radio.disabled) return;
          if (typeof e.preventDefault === "function") e.preventDefault();
          if (!radio.checked) {
            radio.checked = true;
            syncVariant(radio, stickyGroup, mainSelect);
          }
          setStickySheetOpen(false, true);
        });
      }

      if (stickySelect) {
        stickySelect.addEventListener("change", function () {
          var opt = stickySelect.options[stickySelect.selectedIndex];
          syncVariant(opt, stickySelect, mainSelect);
        });
      }

      if (mainSelect) {
        mainSelect.addEventListener("change", function () {
          var opt = mainSelect.options[mainSelect.selectedIndex];
          syncVariant(opt, mainSelect, stickySelect);
        });
      }

      if (mainGroup) {
        mainGroup.addEventListener("change", function (e) {
          var radio = e.target;
          if (!radio || radio.type !== "radio" || !radio.checked) return;
          syncVariant(radio, mainGroup, stickySelect);
        });
        var checked = mainGroup.querySelector('input[type="radio"]:checked');
        if (checked && variantCurrent) variantCurrent.textContent = ": " + checked.value;
      }
    }

    /* ---------- PDP ?variant= deep-linking & URL sync ---------- */
    function matchVariantOption(options, rawParam) {
      if (!Array.isArray(options) || !rawParam || typeof rawParam !== "string") return null;
      var target = rawParam.trim().toLowerCase();
      if (!target) return null;
      for (var i = 0; i < options.length; i++) {
        var opt = options[i];
        if (!opt || opt.disabled) continue;
        var label =
          typeof opt.value === "string"
            ? opt.value
            : typeof opt.label === "string"
              ? opt.label
              : typeof opt.getAttribute === "function"
                ? opt.getAttribute("data-variant-value") || ""
                : "";
        if (label.trim().toLowerCase() === target) {
          return opt;
        }
      }
      return null;
    }

    function syncPdpVariantUrl(val) {
      if (
        !val ||
        typeof window === "undefined" ||
        !window.history ||
        !window.history.replaceState
      ) {
        return;
      }
      try {
        var params = new URLSearchParams(window.location.search || "");
        if (params.get("variant") === val) return;
        params.set("variant", val);
        var qs = params.toString();
        var nextUrl =
          window.location.pathname + (qs ? "?" + qs : "") + (window.location.hash || "");
        window.history.replaceState(window.history.state, "", nextUrl);
      } catch {
        /* ignore history restriction */
      }
    }

    function syncPdpPointsBadge(unitPrice, qty) {
      var doc = document;
      var badge = doc.querySelector(".pdp-price-row .alt-points-badge");
      if (!badge) return;
      var loyalty = getLoyaltyConfig();
      if (!loyalty.enabled) {
        badge.hidden = true;
        return;
      }
      badge.hidden = false;
      var price = unitPrice;
      if (typeof price !== "number" || !isFinite(price)) {
        var priceEl =
          doc.querySelector(".pdp-details .pdp-price") ||
          doc.querySelector(".pdp-price-row .price");
        var valEl =
          priceEl && typeof priceEl.querySelector === "function"
            ? priceEl.querySelector(".pdp-price-value")
            : null;
        var rawText = valEl || priceEl ? String((valEl || priceEl).textContent || "") : "";
        price = parseFloat(rawText.replace(/[^0-9.]/g, "")) || 0;
        if (!price) {
          var addBtn = byId("pdpAddToCart") || doc.querySelector(".pdp-details .yl-add-item");
          price = parseFloat(addBtn && addBtn.getAttribute("data-item-price")) || 0;
        }
      }
      var qtyEl = byId("pdpQty");
      var q =
        typeof qty === "number" && isFinite(qty) ? qty : parseInt(qtyEl && qtyEl.value, 10) || 1;
      var pts = loyaltyPointsForPrice(price, q, loyalty);
      var ptsUnit = pts === 1 && loyalty.singular ? loyalty.singular : loyalty.name;
      setTpl(badge, loyalty.emoji + " Earn " + pts + " " + ptsUnit, "tpl.earnPoints", {
        emoji: loyalty.emoji,
        points: String(pts),
        unit: ptsUnit
      });
    }

    function swapPdpGalleryImage(src, activeThumb) {
      if (!src) return;
      var safe = safeImageSrc(src);
      if (!safe) return;
      var doc = document;
      var mainImg = byId("pdpMainImage");
      if (!mainImg) return;
      var gallery =
        (typeof mainImg.closest === "function" && mainImg.closest(".pdp-gallery")) ||
        qs(".pdp-gallery");
      var normalized = String(safe).replace(/^(?:\/+|\.\.?\/)+/, "");
      var resolvedUrl = rootAbsImage(normalized);
      var thumbs =
        gallery && typeof gallery.querySelectorAll === "function"
          ? Array.from(gallery.querySelectorAll(".pdp-thumb"))
          : [];
      var matchedThumb =
        activeThumb ||
        thumbs.find(function (t) {
          return (
            String(
              (typeof t.getAttribute === "function" && t.getAttribute("data-image")) || ""
            ).replace(/^(?:\/+|\.\.?\/)+/, "") === normalized
          );
        }) ||
        null;
      var productId =
        gallery && typeof gallery.getAttribute === "function"
          ? gallery.getAttribute("data-product-id")
          : "";
      var product = productId ? getProductMap().get(productId) : null;
      var picture = typeof mainImg.closest === "function" ? mainImg.closest("picture") : null;
      var fallbackSwap = function () {
        if (picture && typeof picture.querySelectorAll === "function") {
          Array.from(picture.querySelectorAll("source")).forEach(function (s) {
            s.remove();
          });
        }
        mainImg.src = resolvedUrl;
      };
      if (product) {
        var idx = matchedThumb ? parseInt(matchedThumb.getAttribute("data-idx"), 10) || 0 : 0;
        var alt =
          (matchedThumb && matchedThumb.getAttribute("data-alt")) ||
          (idx > 0
            ? product.name + ", photo " + (idx + 1)
            : (product.imageAlt && String(product.imageAlt).trim()) || product.name);
        var html = pictureHTML(product, {
          imagePath: normalized,
          width: 800,
          height: 800,
          loading: "eager",
          sizes: "(max-width: 820px) 100vw, 50vw",
          alt: alt
        });
        var wrap = doc.createElement("div");
        wrap.innerHTML = html;
        var fresh = wrap.firstElementChild;
        var target = picture || mainImg;
        if (fresh && typeof target.replaceWith === "function") {
          var freshImg = fresh.tagName === "IMG" ? fresh : fresh.querySelector("img");
          if (freshImg) {
            freshImg.id = "pdpMainImage";
            freshImg.className = "pdp-main-image";
          }
          target.replaceWith(fresh);
        } else {
          fallbackSwap();
        }
      } else {
        fallbackSwap();
      }
      if (gallery && gallery.dataset) {
        gallery.dataset.currentImage = resolvedUrl;
      }
      if (thumbs.length) {
        thumbs.forEach(function (t) {
          var active = Boolean(matchedThumb && t === matchedThumb);
          t.classList.toggle("is-active", active);
          t.setAttribute("aria-pressed", active ? "true" : "false");
        });
      }
    }

    function updatePdpVariantDom(val, newPrice, basePrice, optImg, soldOut, updateUrl) {
      var doc = document;
      var formattedPrice = formatMoney(newPrice);
      var variantCurrent = doc.getElementById("pdpVariantCurrent");
      if (variantCurrent) variantCurrent.textContent = ": " + val;
      var mainPrice =
        doc.querySelector(".pdp-details .pdp-price") || doc.querySelector(".pdp-price-row .price");
      if (mainPrice) {
        var priceVal = mainPrice.querySelector(".pdp-price-value");
        if (priceVal) priceVal.textContent = formattedPrice.slice(1);
        else mainPrice.textContent = formattedPrice;
      }
      syncPdpPointsBadge(newPrice);
      var stickyBar = doc.getElementById("pdpStickyBar");
      var stickyPrice = stickyBar && stickyBar.querySelector(".pdp-sticky-price");
      if (stickyPrice) stickyPrice.textContent = formattedPrice;
      var stickySelect = stickyBar && stickyBar.querySelector(".pdp-sticky-variant-select");
      if (stickySelect && stickySelect.value !== val) stickySelect.value = val;
      var stickyValEl = stickyBar && stickyBar.querySelector(".pdp-sticky-variant-value");
      if (stickyValEl) stickyValEl.textContent = val;
      var stickySheetGroup = stickyBar && stickyBar.querySelector(".pdp-sticky-variant-group");
      if (stickySheetGroup && typeof stickySheetGroup.querySelectorAll === "function") {
        stickySheetGroup.querySelectorAll('input[type="radio"]').forEach(function (r) {
          if (r.value === val && !r.checked) r.checked = true;
        });
      }
      var mainAddBtn =
        doc.getElementById("pdpAddToCart") || doc.querySelector(".pdp-details .yl-add-item");
      var stickyAddBtn = stickyBar && stickyBar.querySelector(".pdp-sticky-add-btn");
      var btns = [mainAddBtn, stickyAddBtn].concat(
        Array.from(doc.querySelectorAll(".pdp-details .yl-buy-now, .pdp-actions .yl-buy-now"))
      );
      btns.forEach(function (btn) {
        if (!btn) return;
        if (btn === stickyAddBtn && btn.classList && !btn.classList.contains("yl-add-item")) return;
        btn.setAttribute("data-item-custom1-value", val);
        if (basePrice > 0) btn.setAttribute("data-item-price", basePrice.toFixed(2));
      });
      if (optImg) {
        swapPdpGalleryImage(optImg);
      }
      syncPdpVariantActions(val, Boolean(soldOut));
      var pdpWishBtn = doc?.querySelector?.(".pdp-wish-btn[data-id]") ?? null;
      if (pdpWishBtn) syncWishButtons(pdpWishBtn.getAttribute("data-id"));
      if (updateUrl) syncPdpVariantUrl(val);
    }

    function initPdpVariantDeepLink() {
      if (typeof document === "undefined" || typeof window === "undefined") return false;
      var mainGroup = qs(".pdp-details .pdp-variant-group");
      var mainSelect = qs(".pdp-details .variant-select");
      var variantButtons = Array.from(qsa(".pdp-details [data-variant-value]"));

      function applyChosenVariant(val, delta, basePrice, optImg, updateUrl, soldOut) {
        updatePdpVariantDom(val, basePrice + delta, basePrice, optImg, soldOut, updateUrl);
      }

      /* Even if a PDP lacks #pdpStickyBar, variant changes still update price, CTA, and ?variant=. */
      if (!byId("pdpStickyBar")) {
        if (mainGroup) {
          mainGroup.addEventListener("change", function (e) {
            var r = e.target;
            if (!r || r.type !== "radio" || !r.checked) return;
            var base = parseFloat(mainGroup.getAttribute("data-base-price")) || 0;
            var delta = parseFloat(r.getAttribute("data-delta")) || 0;
            applyChosenVariant(
              r.value,
              delta,
              base,
              r.getAttribute("data-image") || "",
              true,
              isVariantElSoldOut(r)
            );
          });
        }
        if (mainSelect) {
          mainSelect.addEventListener("change", function () {
            var opt = mainSelect.options[mainSelect.selectedIndex];
            if (!opt) return;
            var base = parseFloat(mainSelect.getAttribute("data-base-price")) || 0;
            var delta = parseFloat(opt.getAttribute("data-delta")) || 0;
            applyChosenVariant(
              opt.value,
              delta,
              base,
              opt.getAttribute("data-image") || "",
              true,
              isVariantElSoldOut(opt)
            );
          });
        }
      }

      var rawParam;
      try {
        rawParam = new URLSearchParams(window.location.search || "").get("variant") || "";
      } catch {
        rawParam = "";
      }
      if (!rawParam) return false;

      if (mainGroup) {
        var radios = Array.from(mainGroup.querySelectorAll('input[type="radio"]'));
        var matchedRadio = matchVariantOption(radios, rawParam);
        if (matchedRadio) {
          matchedRadio.checked = true;
          var baseG = parseFloat(mainGroup.getAttribute("data-base-price")) || 0;
          var deltaG = parseFloat(matchedRadio.getAttribute("data-delta")) || 0;
          applyChosenVariant(
            matchedRadio.value,
            deltaG,
            baseG,
            matchedRadio.getAttribute("data-image") || "",
            false,
            isVariantElSoldOut(matchedRadio)
          );
          try {
            matchedRadio.dispatchEvent(new Event("change", { bubbles: true }));
          } catch {
            /* ignore */
          }
          return true;
        }
      }

      if (mainSelect && mainSelect.options) {
        var opts = [...mainSelect.options];
        var matchedOpt = matchVariantOption(opts, rawParam);
        if (matchedOpt) {
          mainSelect.value = matchedOpt.value;
          var baseS = parseFloat(mainSelect.getAttribute("data-base-price")) || 0;
          var deltaS = parseFloat(matchedOpt.getAttribute("data-delta")) || 0;
          applyChosenVariant(
            matchedOpt.value,
            deltaS,
            baseS,
            matchedOpt.getAttribute("data-image") || "",
            false,
            isVariantElSoldOut(matchedOpt)
          );
          try {
            mainSelect.dispatchEvent(new Event("change", { bubbles: true }));
          } catch {
            /* ignore */
          }
          return true;
        }
      }

      if (variantButtons.length) {
        var matchedBtn = matchVariantOption(variantButtons, rawParam);
        if (matchedBtn && typeof matchedBtn.click === "function") {
          matchedBtn.click();
          return true;
        }
      }

      return false;
    }

    /* ---------- Product page: quantity, gallery, dispatch promise ---------- */
    function initPdpPage() {
      /* The PDP heart is static markup (aria-pressed="false"); reflect the
       saved state on load or the first tap silently un-saves the item. */
      syncWishButtons?.();
      if (typeof document === "undefined") return;
      var layout = qs(".pdp-layout");
      if (!layout) return;

      // Quantity stepper -> the add button's data-item-quantity (cart.js reads it).
      var qtyInput = byId("pdpQty");
      var addBtn = byId("pdpAddToCart");
      function clampQty(n) {
        var max = parseInt(qtyInput && qtyInput.getAttribute("max"), 10) || 10;
        if (!isFinite(n) || n < 1) n = 1;
        if (n > max) n = max;
        return n;
      }
      function applyQty(n) {
        var q = clampQty(n);
        if (qtyInput) qtyInput.value = String(q);
        if (addBtn) addBtn.setAttribute("data-item-quantity", String(q));
        /* The sticky bar's Add is the same purchase: with the stepper at 2 it
         added 1. */
        document
          .querySelectorAll("#pdpStickyBar .pdp-sticky-add-btn.yl-add-item")
          .forEach(function (stickyBtn) {
            stickyBtn.setAttribute("data-item-quantity", String(q));
          });
        document
          .querySelectorAll(".pdp-details .yl-buy-now, .pdp-actions .yl-buy-now")
          .forEach(function (buyBtn) {
            buyBtn.setAttribute("data-item-quantity", String(q));
          });
        syncPdpPointsBadge(undefined, q);
      }
      syncPdpPointsBadge();
      if (qtyInput) {
        qtyInput.addEventListener("change", function () {
          applyQty(parseInt(qtyInput.value, 10));
        });
        qsa(".pdp-qty-btn[data-qty-step]").forEach(function (btn) {
          btn.addEventListener("click", function () {
            applyQty(
              (parseInt(qtyInput.value, 10) || 1) + parseInt(btn.getAttribute("data-qty-step"), 10)
            );
          });
        });
      }

      /* "Size & fit guide" beside an apparel page's size pills. The link is a
       real in-page anchor, so it lands on the fit notes with no script at
       all; this opens the accordion it lands on (it ships closed) and moves
       focus there, so a keyboard or screen-reader user arrives at the notes
       and not at the top of a collapsed widget. */
      var sizeGuideLink = qs(".pdp-size-guide-link");
      if (sizeGuideLink) {
        sizeGuideLink.addEventListener("click", function (e) {
          var targetId = (sizeGuideLink.getAttribute("href") || "").replace(/^#/, "");
          var target = targetId ? byId(targetId) : null;
          if (!target) return;
          e.preventDefault();
          if (target.tagName === "DETAILS") target.open = true;
          var reduce =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          if (typeof target.scrollIntoView === "function") {
            target.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
          }
          var focusEl = target.tagName === "DETAILS" ? target.querySelector("summary") : target;
          if (focusEl && typeof focusEl.focus === "function") {
            if (focusEl.tagName !== "SUMMARY" && !focusEl.hasAttribute("tabindex")) {
              focusEl.setAttribute("tabindex", "-1");
            }
            try {
              focusEl.focus({ preventScroll: true });
            } catch {
              /* focus fallback */
            }
          }
        });
      }

      // Gallery: thumbnails swap the main photo; the main photo opens the lightbox.
      var gallery = qs(".pdp-gallery");
      if (gallery && byId("pdpMainImage")) {
        var productId = gallery.getAttribute("data-product-id");
        var thumbs = gallery.querySelectorAll(".pdp-thumb");
        thumbs.forEach(function (thumb) {
          thumb.addEventListener("click", function () {
            var src = thumb.getAttribute("data-image");
            if (!src) return;
            swapPdpGalleryImage(src, thumb);
          });
        });
        /* Step to the next/previous photo by activating its thumbnail, so the
         main image, the pressed state and the lightbox's "chosen" photo all
         move together. Until 2026-09-09 the only way to change the photo
         on a phone was to hit the 120px thumbnails. */
        function stepGallery(delta, focus) {
          if (!thumbs.length) return;
          var activeIdx = 0;
          thumbs.forEach(function (t, i) {
            if (t.classList.contains("is-active")) activeIdx = i;
          });
          var next = (activeIdx + delta + thumbs.length) % thumbs.length;
          thumbs[next].click();
          if (focus) thumbs[next].focus();
        }
        var thumbStrip = gallery.querySelector(".pdp-thumbs");
        if (thumbStrip && thumbs.length > 1) {
          thumbStrip.addEventListener("keydown", function (e) {
            if (!e.target.closest(".pdp-thumb")) return;
            if (e.key === "ArrowRight" || e.key === "ArrowDown") {
              e.preventDefault();
              stepGallery(1, true);
            } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
              e.preventDefault();
              stepGallery(-1, true);
            } else if (e.key === "Home") {
              e.preventDefault();
              thumbs[0].click();
              thumbs[0].focus();
            } else if (e.key === "End") {
              e.preventDefault();
              thumbs[thumbs.length - 1].click();
              thumbs[thumbs.length - 1].focus();
            }
          });
        }
        var openBtn = byId("pdpGalleryOpen");
        if (openBtn && thumbs.length > 1) {
          attachSwipe(
            openBtn,
            function () {
              stepGallery(1, false);
            },
            function () {
              stepGallery(-1, false);
            }
          );
        }
        if (openBtn) {
          openBtn.addEventListener("click", function () {
            var all = (gallery.getAttribute("data-images") || "").split("|").filter(Boolean);
            var current = (byId("pdpMainImage") || {}).currentSrc || all[0];
            var activeThumb = gallery.querySelector(".pdp-thumb.is-active");
            var swapped = (gallery.dataset && gallery.dataset.currentImage) || "";
            var chosen = swapped || (activeThumb ? activeThumb.getAttribute("data-image") : all[0]);
            if (chosen && all.indexOf(chosen) === -1) all = [chosen].concat(all);
            if (typeof window.openLightbox === "function" && all.length) {
              window.openLightbox(all, chosen || current, productId);
            }
          });
        }
      }

      // Delivery promise, the same one the shop cards and cart drawer make.
      var dispatch = byId("pdpDispatch");
      var pdpProduct = getProductMap().get(
        (qs(".pdp-gallery") || {}).getAttribute
          ? qs(".pdp-gallery").getAttribute("data-product-id")
          : ""
      );
      if (dispatch && pdpProduct) {
        dispatch.innerHTML = getDispatchBadgeHTML(pdpProduct);
      }
      initPdpBundleCards();
    }

    function initPdpLiveStock() {
      if (typeof document === "undefined" || !qs(".pdp-layout")) return;
      var addBtn = byId("pdpAddToCart");
      var notifyBtn = qs(".pdp-cta-btn[data-notify-for]");
      var pdpId = addBtn
        ? addBtn.getAttribute("data-item-id")
        : notifyBtn && notifyBtn.getAttribute("data-notify-for");
      var products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      if (!pdpId || !products.length) return;
      fetchLiveInventory(products, function () {
        var cur = getProductMap().get(pdpId);
        applyLiveStockToPdp(cur);
        syncPdpBundlesSection(cur);
        if (pdpCtaRewatch) pdpCtaRewatch();
        // "You might also like" is built with the page: mark what has since gone.
        qsa(".related-card").forEach(function (card) {
          var p = getProductMap().get(card.getAttribute("data-id"));
          var body = card.querySelector(".card-body");
          if (!p || p.stock !== 0 || !body || card.querySelector(".stock-badge")) return;
          body.insertAdjacentHTML(
            "beforeend",
            '<span class="stock-badge sold-out" data-i18n="pdp.soldOut">' +
              attrEsc(tr("pdp.soldOut", "Sold Out")) +
              "</span>"
          );
        });
      });
      /* Sizes counted separately: "Only 1 left" and the quantity cap belong to
       the size on screen, so they are re-read whenever another is picked
       (a tap, or the sticky bar's select, which checks the radio through
       syncVariant and reaches here by pdpStockRefresh). */
      var pdpProduct = getProductMap().get(pdpId);
      if (pdpProduct && pdpProduct.stockByOption === true) {
        pdpStockRefresh = function () {
          applyLiveStockToPdp(getProductMap().get(pdpId));
        };
        document.addEventListener("change", function (e) {
          var t = e && e.target;
          if (t && t.matches && t.matches('.pdp-variant-group input[type="radio"]')) {
            pdpStockRefresh();
          }
        });
      }
    }

    return {
      syncPdpVariantActions: syncPdpVariantActions,
      applyLiveStockToPdp: applyLiveStockToPdp,
      syncPdpBundlesSection: syncPdpBundlesSection,
      initPdpRitualSection: initPdpRitualSection,
      initPdpStickyBar: initPdpStickyBar,
      matchVariantOption: matchVariantOption,
      syncPdpVariantUrl: syncPdpVariantUrl,
      initPdpVariantDeepLink: initPdpVariantDeepLink,
      initPdpPage: initPdpPage,
      initPdpLiveStock: initPdpLiveStock
    };
  };

  root.YL_PDP_ENGINE = makePdpEngine;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makePdpEngine;
  }
})(typeof window !== "undefined" ? window : globalThis);
