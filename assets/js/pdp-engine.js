/* global module, require */
/**
 * @fileoverview Product Detail Page runtime: variant actions, live stock updates,
 * bundle sync, ritual builder, sticky bar, gallery swaps, and variant deep-linking.
 * Loaded only by generated products/*.html pages as a plain deferred <script>
 * BEFORE main.js.
 */
((root) => {
  "use strict";

  var cjsReq =
    typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require
      : null;

  var getBundleUtils = () =>
    (root && root.YL_BUNDLE_UTILS) || (cjsReq ? cjsReq("./bundle-card-utils.js") : null);

  var getCardUtils = () =>
    (root && root.YL_CARD_UTILS) || (cjsReq ? cjsReq("./product-card-utils.js") : null);

  var getScentAlts = () =>
    (root && root.YL_SCENT_ALTS) || (cjsReq ? cjsReq("./scent-alternatives.js") : null);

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
      loadScentAlts,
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
    var isBundleAvailable =
      typeof S.isBundleAvailable === "function"
        ? S.isBundleAvailable
        : (b, pMap) => bundleUtils.isBundleAvailable(b, pMap, bundleDeps);

    var pdpProductBuyable =
      typeof S.pdpProductBuyable === "function"
        ? S.pdpProductBuyable
        : (p) => bundleUtils.isProductBuyable(p);

    var syncBundleCardOptions =
      typeof S.syncBundleCardOptions === "function"
        ? S.syncBundleCardOptions
        : (card, pMap) => bundleUtils.syncBundleCardOptions(card, pMap, bundleDeps);

    function initPdpBundleCards() {
      var sec = byId("pdpBundlesSection");
      if (!sec) return;
      bundleUtils.bindBundleCardInteractions(sec, {
        ...bundleDeps,
        isBundleAvailable,
        syncBundleCardOptions
      });
    }

    var altMountSeq = 0;

    function clearPdpAlternatives() {
      altMountSeq++;
      var shelf = byId("pdpAlternativesShelf");
      if (shelf) shelf.remove();
    }

    function getBuyableSiblingVariants() {
      var list = [];
      qsa('.pdp-details .pdp-variant-group input[type="radio"]').forEach((r) => {
        if (!r.disabled && !isVariantElSoldOut(r) && r.value) list.push(r.value);
      });
      return list;
    }

    function selectSiblingVariant(label) {
      var radio = [...qsa('.pdp-details .pdp-variant-group input[type="radio"]')].find(
        (r) => r.value === label && !r.disabled && !isVariantElSoldOut(r)
      );
      if (!radio) return;
      radio.checked = true;
      radio.dispatchEvent(new Event("change", { bubbles: true }));
    }

    function syncPdpAlternatives(product, siblingVariants) {
      if (!product || product.comingSoon) return clearPdpAlternatives();
      var seq = ++altMountSeq;
      var runMount = (mod) => {
        if (seq !== altMountSeq || !mod) return;
        mod.mountPdpAlternatives(product, getProductMap(), {
          rootAbsImage: rootAbsImage,
          siblingVariants: siblingVariants || [],
          onSelectVariant: selectSiblingVariant
        });
      };
      var mod = getScentAlts();
      if (mod) return runMount(mod);
      if (typeof loadScentAlts === "function") {
        loadScentAlts()
          .then(runMount)
          .catch(() => {});
      }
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
        syncPdpAlternatives(id ? getProductMap().get(id) : null, getBuyableSiblingVariants());
      } else {
        if (notifyBtn) notifyBtn.hidden = true;
        if (stickyNotify) stickyNotify.hidden = true;
        clearPdpAlternatives();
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
        clearPdpAlternatives();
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
        syncPdpAlternatives(p, []);
      } else if (left <= 0) {
        var checkedSold = qs('.pdp-details .pdp-variant-group input[type="radio"]:checked');
        syncPdpVariantActions(checkedSold ? checkedSold.value : "", true);
      } else {
        clearPdpAlternatives();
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

    var pdpRitualRefresh = null;
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("yl-language-changed", function () {
        if (pdpRitualRefresh) pdpRitualRefresh();
      });
    }

    /**
     * Lazy-loads assets/js/pdp-ritual.js when #pdpRitualSection nears the viewport
     * (300px IntersectionObserver margin) or receives pointerdown/focusin, or loads
     * synchronously via CommonJS in Node unit tests.
     */
    function initPdpRitualSection(containerEl) {
      if (typeof document === "undefined") return;
      var section = containerEl || byId("pdpRitualSection");
      if (!section) return;

      var ritualDeps = {
        _S,
        attrEsc,
        formatMoney,
        getProductMap,
        qs,
        qsa,
        stockListeners,
        tr,
        setRitualRefresh: (fn) => {
          pdpRitualRefresh = fn;
        }
      };

      var loaded = root?.YL_PDP_RITUAL || (cjsReq && cjsReq("./pdp-ritual.js"));
      if (loaded?.init) {
        loaded.init(section, ritualDeps, containerEl);
        return;
      }

      var u = root?.YL_UTILS;
      if (!u?.loadModule) return;
      var started = false;
      var io = null;
      var pendingAddClicks = 0;
      var onPreChange = (e) => {
        if (section._ylRitualInit) return;
        var t = e?.target;
        if (t?.classList?.contains("pdp-ritual-checkbox")) {
          var tile = t.closest?.(".pdp-ritual-item");
          if (tile) tile.classList.toggle("is-checked", !!t.checked);
        }
        bootRitual();
      };
      var onPreClick = (e) => {
        if (section._ylRitualInit) return;
        var btn = e?.target?.closest?.("#pdpRitualAddBtn, .pdp-ritual-add-btn");
        if (!btn) return;
        pendingAddClicks++;
        bootRitual();
      };
      var bootRitual = () => {
        if (started) return;
        started = true;
        io?.disconnect?.();
        io = null;
        section.removeEventListener("pointerdown", bootRitual);
        section.removeEventListener("focusin", bootRitual);
        u.loadModule("pdp-ritual", "YL_PDP_RITUAL")
          .then((mod) => {
            section.removeEventListener("change", onPreChange);
            section.removeEventListener("click", onPreClick);
            mod?.init?.(section, ritualDeps, containerEl);
            if (pendingAddClicks > 0) {
              var n = pendingAddClicks;
              pendingAddClicks = 0;
              var btn =
                section.querySelector("#pdpRitualAddBtn") ||
                section.querySelector(".pdp-ritual-add-btn");
              if (btn) {
                for (var i = 0; i < n; i++) btn.click();
              }
            }
          })
          .catch(() => {
            started = false;
            pendingAddClicks = 0;
          });
      };
      if (!containerEl) {
        stockListeners.push(() => {
          if (section._ylRitualInit || started) return;
          var map = getProductMap();
          var items = section.querySelectorAll(".pdp-ritual-item[data-product-id]");
          for (var i = 0; i < items.length; i++) {
            var p = map.get(items[i].getAttribute("data-product-id"));
            if (p && (p.soldOut || p.stock === 0)) {
              bootRitual();
              return;
            }
          }
        });
      }
      if (u.observeNear) {
        io = u.observeNear(section, bootRitual, "300px");
      } else if (typeof IntersectionObserver === "function") {
        io = new IntersectionObserver(
          (entries) => {
            if (entries.some((e) => e.isIntersecting)) bootRitual();
          },
          { rootMargin: "300px" }
        );
        io.observe(section);
      } else {
        bootRitual();
        return;
      }
      section.addEventListener("pointerdown", bootRitual, { passive: true, once: true });
      section.addEventListener("focusin", bootRitual, { once: true });
      section.addEventListener("change", onPreChange);
      section.addEventListener("click", onPreClick);
    }

    function syncVariant(selectedOpt, selectEl, targetSelect) {
      if (!selectedOpt) return;
      var val = selectedOpt.value;
      var delta = parseFloat(selectedOpt.getAttribute("data-delta")) || 0;
      var basePrice = parseFloat(selectEl.getAttribute("data-base-price")) || 0;
      var newPrice = basePrice + delta;

      if (targetSelect && targetSelect.value !== val) {
        targetSelect.value = val;
      }
      var mainGroup = qs(".pdp-details .pdp-variant-group");
      var stickyBar = byId("pdpStickyBar");
      var stickyGroup = stickyBar && stickyBar.querySelector(".pdp-sticky-variant-group");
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

    /**
     * Initializes main PDP variant sync listeners immediately and lazy-loads
     * assets/js/pdp-sticky-bar.js on mobile viewports (<768px) when #pdpStickyBar
     * exists (or synchronously via CommonJS in Node unit tests).
     */
    function initPdpStickyBar() {
      if (typeof document === "undefined") return;
      var stickyBar = byId("pdpStickyBar");
      if (!stickyBar) return;

      var stickySelect = stickyBar.querySelector(".pdp-sticky-variant-select");
      var mainSelect = qs(".pdp-details .variant-select");
      var mainGroup = qs(".pdp-details .pdp-variant-group");
      var variantCurrent = byId("pdpVariantCurrent");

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

      var stickyDeps = {
        byId: byId,
        qs: qs,
        getHdrBottom: getHdrBottom,
        watchHeaderBottom: watchHeaderBottom,
        trapDialogTabFocus: trapDialogTabFocus,
        syncVariant: syncVariant,
        setCtaRewatch: function (fn) {
          pdpCtaRewatch = fn;
        }
      };

      var loaded = root && root.YL_PDP_STICKY_BAR;
      if (!loaded && cjsReq) loaded = cjsReq("./pdp-sticky-bar.js");
      if (loaded && typeof loaded.init === "function") {
        loaded.init(stickyBar, stickyDeps);
        return;
      }

      var mql =
        typeof window !== "undefined" && typeof window.matchMedia === "function"
          ? window.matchMedia("(max-width: 767px)")
          : null;
      var stickyLoaded = false;
      var bootSticky = function () {
        if (stickyLoaded) return;
        stickyLoaded = true;
        var u = root && root.YL_UTILS;
        if (!u || typeof u.loadModule !== "function") {
          stickyLoaded = false;
          return;
        }
        u.loadModule("pdp-sticky-bar", "YL_PDP_STICKY_BAR")
          .then(function (mod) {
            if (mod && typeof mod.init === "function") mod.init(stickyBar, stickyDeps);
          })
          .catch(function () {
            stickyLoaded = false;
          });
      };

      var isNarrow = mql ? mql.matches : typeof window !== "undefined" && window.innerWidth < 768;
      if (isNarrow) {
        bootSticky();
      } else if (mql) {
        var onMqlChange = function (e) {
          if (e && e.matches) {
            if (typeof mql.removeEventListener === "function") {
              mql.removeEventListener("change", onMqlChange);
            } else if (typeof mql.removeListener === "function") {
              mql.removeListener(onMqlChange);
            }
            bootSticky();
          }
        };
        if (typeof mql.addEventListener === "function") {
          mql.addEventListener("change", onMqlChange);
        } else if (typeof mql.addListener === "function") {
          mql.addListener(onMqlChange);
        }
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

    function syncPdpUnitPrice(val, price) {
      var el = byId("pdpUnitPrice") || qs(".pdp-price-row .pdp-unit-price");
      if (!el) return;
      var cu = getCardUtils();
      var sibs = Array.from(qsa('.pdp-variant-group input[name="pdpVariant"]')).map(function (inp) {
        return { label: inp.value };
      });
      var up =
        cu && typeof cu.getUnitPricing === "function"
          ? cu.getUnitPricing(val, price, sibs.length ? sibs : null)
          : null;
      if (!up) {
        el.hidden = true;
        el.textContent = "";
        return;
      }
      var priceStr = "$" + up.perUnit.toFixed(2);
      var key =
        up.unit === "soak"
          ? "tpl.unitPricePerSoak"
          : up.unit === "each"
            ? "tpl.unitPriceEach"
            : "tpl.unitPricePerOz";
      el.hidden = false;
      setTpl(
        el,
        priceStr + (up.unit === "soak" ? " per soak" : up.unit === "each" ? " each" : " per oz"),
        key,
        {
          price: priceStr
        }
      );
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
      syncPdpUnitPrice(val, newPrice);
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

      var u = root.YL_UTILS;
      var subBox = byId("pdpSubscribeBox");
      if (subBox && u?.loadModule) {
        u.loadModule("pdp-subscribe", "YL_PDP_SUBSCRIBE")
          .then((m) => m?.init?.(subBox))
          .catch(() => {});
      }
      var qaSec = byId("pdpQa");
      if (qaSec && u?.loadModule) {
        var bootQa = () =>
          u
            .loadModule("pdp-qa", "YL_PDP_QA")
            .then((m) => m?.init?.(qaSec))
            .catch(() => {});
        if (u.observeNear) u.observeNear(qaSec, bootQa, "400px 0px");
        else bootQa();
      }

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
      root.YL_ALLERGEN_PROFILE?.initPdp?.(document);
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
