/* global module */
/**
 * @fileoverview On-demand Wishlist Drawer UI, shared-wishlist notice renderer,
 * cart-line builders, share-link fallback, and focus controller.
 * Extracted from assets/js/main.js so initial page loads skip downloading the
 * drawer until a shopper clicks #wishToggle or visits a ?wishlist= URL.
 */
(function (root) {
  "use strict";

  function makeWishlistDrawer(deps) {
    var byId = deps.byId;
    var attrEsc = deps.attrEsc;
    var tr = deps.tr;
    var a11y = deps.a11y;
    var _S = deps._S;
    var getProductMap = deps.getProductMap;
    var getIndividualProductMap = deps.getIndividualProductMap;
    var findVariantOption = deps.findVariantOption;

    function isWishlistProduct(p) {
      return !!(
        p &&
        typeof p === "object" &&
        typeof p.id === "string" &&
        p.id &&
        !Array.isArray(p.productIds) &&
        typeof p.price === "number" &&
        isFinite(p.price)
      );
    }

    function getWishlistProductMap() {
      if (typeof getIndividualProductMap === "function") {
        return getIndividualProductMap();
      }
      var full = typeof getProductMap === "function" ? getProductMap() : null;
      var filtered = new Map();
      if (full && typeof full.forEach === "function") {
        full.forEach(function (val, key) {
          if (val && key === val.id && !Array.isArray(val.productIds)) {
            filtered.set(key, val);
          }
        });
      }
      return filtered;
    }
    var sizeStockLeft = deps.sizeStockLeft;
    var pictureHTML = deps.pictureHTML;
    var cardPriceHTML = deps.cardPriceHTML;
    var addToCartHTML = deps.addToCartHTML;
    var getWishlist = deps.getWishlist;
    var normalizeWishlist = deps.normalizeWishlist;
    var wishKey = deps.wishKey;
    var saveWishlist = deps.saveWishlist;
    var syncWishButtons = deps.syncWishButtons;
    var addWish = deps.addWish;
    var toggleWish = deps.toggleWish;
    var updateWishBadge = deps.updateWishBadge;
    var trapDialogTabFocus = deps.trapDialogTabFocus;

    var sharedWishlist = [];
    var sharedWishlistMeta = null;
    var wishUndoState = null;
    var wishStatusMessage = "";
    var MAX_SHARED_WISHLIST_ITEMS = 50;

    function getWishState() {
      return {
        sharedWishlist: sharedWishlist,
        sharedWishlistMeta: sharedWishlistMeta,
        wishUndoState: wishUndoState,
        wishStatusMessage: wishStatusMessage
      };
    }

    function clearWishUndoState() {
      wishUndoState = null;
    }

    function resetSharedWishlistState() {
      sharedWishlist = [];
      sharedWishlistMeta = null;
      wishUndoState = null;
      wishStatusMessage = "";
    }

    /**
     * Generates a stateless shareable link encoding saved wishlist items and variants.
     *
     * @param {!Array<string|{id: string, variantLabel: (string|undefined)}>=} items Optional list (defaults to current wishlist).
     * @return {string} Shareable URL or empty string when empty.
     */
    function generateShareWishlistUrl(items) {
      var entries = normalizeWishlist(items !== undefined ? items : getWishlist());
      if (!entries.length) return "";
      var compact = entries
        .map(function (it) {
          return it.variantLabel ? it.id + ":" + it.variantLabel : it.id;
        })
        .join(",");
      var origin =
        typeof window !== "undefined" && window.location && window.location.origin
          ? window.location.origin
          : "";
      return origin + "/shop.html?wishlist=" + encodeURIComponent(compact);
    }

    function attachSharedWishlistMeta(arr, unavailableCount, defaultedVariantCount) {
      return Object.defineProperties(arr, {
        unavailableCount: { value: unavailableCount, configurable: true },
        defaultedVariantCount: { value: defaultedVariantCount, configurable: true }
      });
    }

    /**
     * Parses and validates a ?wishlist= query parameter against the product catalog.
     * Caps token count, rejects unknown IDs and prototype keys, and tracks unavailable
     * products and defaulted variant labels via non-enumerable metadata on the returned array.
     *
     * @param {string} wishlistStr Raw wishlist parameter value.
     * @param {(!Array<!Object>|!Object)=} catalog Optional catalog array or { products } object.
     * @return {!Array<{id: string, variantLabel: string}>} Validated wishlist entries.
     */
    function parseSharedWishlistParam(wishlistStr, catalog) {
      if (!wishlistStr || typeof wishlistStr !== "string") {
        return attachSharedWishlistMeta([], 0, 0);
      }
      var pMap;
      if (catalog) {
        var list = Array.isArray(catalog)
          ? catalog
          : Array.isArray(catalog.products)
            ? catalog.products
            : [];
        pMap = new Map();
        for (var c = 0; c < list.length; c++) {
          if (list[c] && list[c].id && !Array.isArray(list[c].productIds)) {
            pMap.set(list[c].id, list[c]);
          }
        }
      } else {
        pMap = getWishlistProductMap();
      }

      var tokens = wishlistStr.split(",").slice(0, MAX_SHARED_WISHLIST_ITEMS);
      var seen = new Set();
      var out = [];
      var unavailableCount = 0;
      var defaultedVariantCount = 0;
      for (var i = 0; i < tokens.length; i++) {
        var token = tokens[i].trim();
        if (!token) continue;
        var parts = token.split(":");
        var id = parts[0].trim();
        if (!id || id === "__proto__" || id === "constructor" || id === "prototype") {
          unavailableCount++;
          continue;
        }
        var product = pMap.get(id);
        if (!isWishlistProduct(product)) {
          unavailableCount++;
          continue;
        }
        var rawVariant = parts.slice(1).join(":").trim();
        var variantValid = !!(rawVariant && findVariantOption(product, rawVariant));
        var validVariant = variantValid ? rawVariant : "";
        var key = wishKey(id, validVariant);
        if (seen.has(key)) continue;
        seen.add(key);
        if (rawVariant && !variantValid) defaultedVariantCount++;
        out.push({ id: id, variantLabel: validVariant });
      }
      return attachSharedWishlistMeta(out, unavailableCount, defaultedVariantCount);
    }

    function hydrateSharedWishlist() {
      if (
        typeof window === "undefined" ||
        !window.location ||
        typeof window.location.search !== "string" ||
        !window.location.search
      ) {
        return false;
      }
      var params;
      try {
        params = new URLSearchParams(window.location.search);
      } catch {
        return false;
      }
      var param = params.get("wishlist");
      if (!param) return false;
      var parsed = parseSharedWishlistParam(param);
      var stripWishlistParam = function () {
        if (window.history && typeof window.history.replaceState === "function") {
          try {
            params.delete("wishlist");
            var nextSearch = params.toString();
            var nextUrl =
              (window.location.pathname || "") +
              (nextSearch ? "?" + nextSearch : "") +
              (window.location.hash || "");
            window.history.replaceState(null, "", nextUrl);
          } catch {
            /* ignore history restriction */
          }
        }
      };
      sharedWishlist = parsed.slice();
      sharedWishlistMeta = {
        unavailableCount: parsed.unavailableCount || 0,
        defaultedVariantCount: parsed.defaultedVariantCount || 0,
        emptyInvalid: !parsed.length
      };
      wishUndoState = null;
      wishStatusMessage = "";
      openWishDrawer();
      stripWishlistParam();
      return true;
    }

    function saveAllSharedWishlist() {
      if (!sharedWishlist.length) return false;
      var prevList = getWishlist().map(function (entry) {
        return { id: entry.id, variantLabel: entry.variantLabel };
      });
      var prevShared = sharedWishlist.slice();
      var prevMeta = sharedWishlistMeta ? Object.assign({}, sharedWishlistMeta) : null;
      var merged = normalizeWishlist(prevList.concat(prevShared));
      var addedCount = Math.max(0, merged.length - prevList.length);
      sharedWishlist = [];
      sharedWishlistMeta = null;
      wishStatusMessage = "";
      wishUndoState = {
        prevList: prevList,
        sharedItems: prevShared,
        sharedMeta: prevMeta,
        addedCount: addedCount,
        totalShared: prevShared.length
      };
      saveWishlist(merged);
      syncWishButtons();
      return true;
    }

    function undoSaveAllSharedWishlist() {
      if (!wishUndoState) return false;
      var snap = wishUndoState;
      wishUndoState = null;
      sharedWishlist = snap.sharedItems.slice();
      sharedWishlistMeta = snap.sharedMeta;
      wishStatusMessage = { k: "wish.restoredList", f: "Restored your saved list." };
      saveWishlist(snap.prevList);
      syncWishButtons();
      return true;
    }

    function dismissSharedWishlist() {
      sharedWishlist = [];
      sharedWishlistMeta = null;
      wishUndoState = null;
      wishStatusMessage = "";
      renderWishDrawer();
    }

    function saveOneSharedWishlistItem(id, variantLabel) {
      var cleanId = typeof id === "string" ? id.trim() : "";
      if (!cleanId) return false;
      var cleanVariant = typeof variantLabel === "string" ? variantLabel.trim() : "";
      var p = getWishlistProductMap().get(cleanId);
      sharedWishlist = sharedWishlist.filter(function (entry) {
        return !(entry.id === cleanId && (entry.variantLabel || "") === cleanVariant);
      });
      if (
        !sharedWishlist.length &&
        sharedWishlistMeta &&
        !sharedWishlistMeta.unavailableCount &&
        !sharedWishlistMeta.defaultedVariantCount &&
        !sharedWishlistMeta.emptyInvalid
      ) {
        sharedWishlistMeta = null;
      }
      wishStatusMessage = p
        ? {
            k: "tpl.wishSavedItem",
            v: { product: p.name },
            f: "Saved " + p.name + " to your list."
          }
        : { k: "wish.savedItemFallback", f: "Saved item to your list." };
      addWish(cleanId, cleanVariant);
      return true;
    }

    function ensureWishDrawer() {
      if (byId("wishDrawer")) return;
      var backdrop = document.createElement("div");
      backdrop.className = "wish-backdrop";
      backdrop.id = "wishBackdrop";
      var drawer = document.createElement("div");
      drawer.className = "wish-drawer";
      drawer.id = "wishDrawer";
      drawer.setAttribute("role", "dialog");
      drawer.setAttribute("aria-modal", "true");
      drawer.setAttribute("aria-labelledby", "wishDrawerTitle");
      /* Same off-canvas-but-still-in-the-DOM issue as the mobile nav:
         closed just moves the drawer off-screen via transform, so its
         close/checkout/remove buttons stay tabbable and screen-reader-
         visible unless explicitly made inert while closed. */
      drawer.setAttribute("inert", "");
      drawer.innerHTML =
        '<div class="wish-drawer-head"><h3 id="wishDrawerTitle" data-i18n="wish.title">' +
        attrEsc(tr("wish.title", null, "Saved For Later")) +
        "</h3>" +
        '<button class="wish-drawer-close" id="wishClose" type="button" aria-label="' +
        attrEsc(tr("wish.close", null, "Close saved items")) +
        '" data-i18n-aria-label="wish.close">&times;</button></div>' +
        '<div class="wish-drawer-body" id="wishBody"></div>' +
        '<div class="wish-drawer-foot">' +
        '<button class="btn btn-primary btn-block wish-add-all-btn" id="wishAddAllBtn" type="button" data-i18n="pdp.addAllToCart">' +
        attrEsc(tr("pdp.addAllToCart", null, "Add All to Cart")) +
        "</button>" +
        '<button class="btn btn-outline btn-block" type="button" data-yl-cart-open data-i18n="wish.viewCartCheckout">' +
        attrEsc(tr("wish.viewCartCheckout", null, "View Cart & Checkout")) +
        "</button>" +
        '<button class="btn btn-outline btn-block wish-share-btn" id="wishShareBtn" type="button" data-i18n="wish.share">' +
        attrEsc(tr("wish.share", null, "Share Wishlist")) +
        "</button>" +
        '<div class="wish-share-fallback" id="wishShareFallback" hidden>' +
        '<label class="sr-only" for="wishShareInput">Wishlist share link</label>' +
        '<div class="wish-share-fallback-row">' +
        '<input class="wish-share-input" id="wishShareInput" name="wishlistShareUrl" type="text" readonly>' +
        '<button class="btn btn-outline btn-sm wish-share-copy-btn" id="wishShareCopyBtn" type="button">Copy</button>' +
        "</div>" +
        '<p class="wish-share-status muted" id="wishShareStatus" role="status" aria-live="polite"></p>' +
        "</div>" +
        '<p class="muted" data-i18n="wish.storageNote">' +
        attrEsc(
          tr(
            "wish.storageNote",
            null,
            'Saved items live in this browser only. Tap "Add to Cart" on anything above, then check out securely right here.'
          )
        ) +
        "</p>" +
        "</div>";
      document.body.appendChild(backdrop);
      document.body.appendChild(drawer);
      if (a11y && typeof a11y.announce === "function") {
        a11y.announce("", { container: drawer });
      }
      backdrop.addEventListener("click", closeWishDrawer);
      byId("wishClose").addEventListener("click", closeWishDrawer);
      var wishShareBtn = byId("wishShareBtn");
      var wishShareFallback = byId("wishShareFallback");
      var wishShareInput = byId("wishShareInput");
      var wishShareCopyBtn = byId("wishShareCopyBtn");
      var wishShareStatus = byId("wishShareStatus");
      var wishShareTimer = null;
      var wishCopyTimer = null;
      var selectShareInput = function () {
        if (!wishShareInput) return;
        wishShareInput?.focus?.();
        wishShareInput?.select?.();
      };
      var copyViaClipboard = function (url, onOk, onFail) {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          navigator.clipboard.writeText(url).then(onOk).catch(onFail);
        } else {
          onFail();
        }
      };
      var showShareFallback = function (url) {
        if (!wishShareFallback || !wishShareInput) return;
        wishShareInput.value = url;
        wishShareFallback.hidden = false;
        if (wishShareStatus) {
          wishShareStatus.textContent = tr(
            "wish.copyPrompt",
            null,
            "Copy your wishlist share link:"
          );
        }
        selectShareInput();
      };
      function syncWishShareLabel() {
        if (!wishShareBtn) return;
        var copied = wishShareTimer !== null;
        var key = copied ? "wish.linkCopied" : "wish.share";
        var en = copied ? "Link Copied to Clipboard!" : "Share Wishlist";
        wishShareBtn.setAttribute("data-i18n", key);
        wishShareBtn.textContent = tr(key, null, en);
        wishShareBtn.__ylOriginalText = en;
      }
      function syncWishDrawerChrome() {
        var titleEl = byId("wishDrawerTitle");
        if (titleEl) {
          titleEl.textContent = tr("wish.title", null, "Saved For Later");
          titleEl.__ylOriginalText = "Saved For Later";
        }
        var closeEl = byId("wishClose");
        if (closeEl) {
          closeEl.setAttribute("aria-label", tr("wish.close", null, "Close saved items"));
          closeEl.__ylOriginalAriaLabel = "Close saved items";
        }
        var addAllEl = byId("wishAddAllBtn");
        if (addAllEl) {
          addAllEl.textContent = tr("pdp.addAllToCart", null, "Add All to Cart");
          addAllEl.__ylOriginalText = "Add All to Cart";
        }
        var checkoutEl =
          typeof drawer.querySelector === "function"
            ? drawer.querySelector("[data-yl-cart-open]")
            : null;
        if (checkoutEl) {
          checkoutEl.textContent = tr("wish.viewCartCheckout", null, "View Cart & Checkout");
          checkoutEl.__ylOriginalText = "View Cart & Checkout";
        }
        var noteEl =
          typeof drawer.querySelector === "function"
            ? drawer.querySelector('[data-i18n="wish.storageNote"]')
            : null;
        if (noteEl) {
          var noteEn =
            'Saved items live in this browser only. Tap "Add to Cart" on anything above, then check out securely right here.';
          noteEl.textContent = tr("wish.storageNote", null, noteEn);
          noteEl.__ylOriginalText = noteEn;
        }
        syncWishShareLabel();
        var wishBodyEl = byId("wishBody");
        if (wishBodyEl && (wishBodyEl.innerHTML || (drawer && drawer.classList.contains("open")))) {
          renderWishDrawer();
        }
      }
      syncWishDrawerChrome();
      document.addEventListener("yl-language-changed", function () {
        syncWishDrawerChrome();
        updateWishBadge();
      });
      if (wishShareBtn) {
        wishShareBtn.addEventListener("click", function () {
          var url = generateShareWishlistUrl(getWishlist());
          if (!url) return;
          copyViaClipboard(
            url,
            function () {
              if (wishShareFallback) wishShareFallback.hidden = true;
              if (wishShareTimer) clearTimeout(wishShareTimer);
              wishShareTimer = setTimeout(function () {
                wishShareTimer = null;
                syncWishShareLabel();
              }, 3000);
              syncWishShareLabel();
              if (a11y && typeof a11y.announce === "function") {
                a11y.announce(tr("wish.linkCopied", null, "Wishlist link copied to clipboard"), {
                  container: drawer
                });
              }
            },
            function () {
              showShareFallback(url);
            }
          );
        });
      }
      if (wishShareCopyBtn) {
        wishShareCopyBtn.addEventListener("click", function () {
          var url =
            (wishShareInput && wishShareInput.value) || generateShareWishlistUrl(getWishlist());
          if (!url) return;
          selectShareInput();
          var markCopied = function () {
            wishShareCopyBtn.textContent = "Copied!";
            if (wishShareStatus) wishShareStatus.textContent = "Link copied to clipboard.";
            if (wishCopyTimer) clearTimeout(wishCopyTimer);
            wishCopyTimer = setTimeout(function () {
              wishShareCopyBtn.textContent = "Copy";
              wishCopyTimer = null;
            }, 3000);
          };
          copyViaClipboard(url, markCopied, function () {
            if (wishShareStatus) {
              wishShareStatus.textContent = "Link selected \u2014 press Ctrl+C or Cmd+C to copy.";
            }
          });
        });
      }
      /* Close and release background inert before cart.js's document-level click
         handler opens #yl-cart-drawer, so the cart drawer is never left inert. */
      drawer.addEventListener("click", function (e) {
        if (
          e.target &&
          typeof e.target.closest === "function" &&
          e.target.closest("[data-yl-cart-open], .yl-add-item, [data-yl-add]")
        ) {
          closeWishDrawer();
        }
      });
    }

    function setWishBackgroundInert(on) {
      a11y?.setSiblingsInert?.(on, [byId("wishDrawer"), byId("wishBackdrop")], "data-wish-inert");
    }

    function openWishDrawer() {
      ensureWishDrawer();
      renderWishDrawer();
      var backdrop = byId("wishBackdrop");
      if (backdrop) backdrop.classList.add("open");
      var d = byId("wishDrawer");
      if (d) {
        d.classList.add("open");
        d.removeAttribute("inert");
      }
      setWishBackgroundInert(true);
      var wishToggle = byId("wishToggle");
      if (wishToggle) wishToggle.setAttribute("aria-expanded", "true");
      var closeBtn = byId("wishClose");
      if (closeBtn) closeBtn.focus();
    }

    function closeWishDrawer() {
      var b = byId("wishBackdrop"),
        d = byId("wishDrawer");
      var wasOpen = !!(d && d.classList.contains("open"));
      if (b) b.classList.remove("open");
      if (d) {
        d.classList.remove("open");
        d.setAttribute("inert", "");
      }
      var fallback = byId("wishShareFallback");
      if (fallback) fallback.hidden = true;
      setWishBackgroundInert(false);
      var wishToggle = byId("wishToggle");
      if (wishToggle) wishToggle.setAttribute("aria-expanded", "false");
      if (wasOpen) {
        var trigger = byId("wishToggle");
        if (trigger) trigger.focus();
      }
    }

    function buildSharedWishlistNotice(sharedCount, meta) {
      if (!meta) return "";
      var u = meta.unavailableCount || 0;
      var d = meta.defaultedVariantCount || 0;
      var unavailMsg = function (all) {
        if (all && u > 1) {
          return tr(
            "tpl.wishSharedAllUnavailableOther",
            { count: u },
            "All " + u + " items in this link are no longer available."
          );
        }
        return tr(
          u === 1 ? "tpl.wishSharedUnavailableOne" : "tpl.wishSharedUnavailableOther",
          { count: u },
          u +
            (u === 1 ? " item in this link is" : " items in this link are") +
            " no longer available."
        );
      };
      if (!sharedCount) {
        if (u > 0) return unavailMsg(true);
        return meta.emptyInvalid
          ? tr(
              "wish.sharedAllUnavailable",
              null,
              "The items in this shared link are no longer available."
            )
          : "";
      }
      var parts = [];
      if (u > 0) parts.push(unavailMsg(false));
      if (d > 0) {
        parts.push(
          tr(
            d === 1 ? "tpl.wishSharedDefaultedOne" : "tpl.wishSharedDefaultedOther",
            { count: d },
            d +
              (d === 1 ? " item\u2019s option was" : " items\u2019 options were") +
              " unavailable and defaulted to the standard option."
          )
        );
      }
      return parts.join(" ");
    }

    function resolveWishItems(entries, pMap) {
      var map = pMap || getWishlistProductMap();
      return entries
        .map(function (entry) {
          var product = map.get(entry.id);
          return isWishlistProduct(product)
            ? { product: product, variantLabel: entry.variantLabel || "" }
            : null;
        })
        .filter(Boolean);
    }

    function buildWishlistCartLines(resolvedItems) {
      var items = [];
      var skippedCount = 0;
      (resolvedItems || []).forEach(function (entry) {
        var p = entry && entry.product;
        if (
          !isWishlistProduct(p) ||
          p.id === "yallternative-gift-card" ||
          p.comingSoon ||
          p.stock === 0 ||
          p.inStock === false
        ) {
          skippedCount++;
          return;
        }
        var opts = p.variants && Array.isArray(p.variants.options) ? p.variants.options : [];
        var avail = opts.filter(function (o) {
          return o && !o.soldOut;
        });
        var req = typeof entry.variantLabel === "string" ? entry.variantLabel.trim() : "";
        var reqOpt = req ? findVariantOption(p, req) : null;
        if ((opts.length && !avail.length) || (reqOpt && reqOpt.soldOut)) {
          skippedCount++;
          return;
        }
        var opt = reqOpt && !reqOpt.soldOut ? reqOpt : avail[0] || null;
        var cap = sizeStockLeft(p, opt ? opt.label : null);
        if (cap === 0) {
          skippedCount++;
          return;
        }
        var line = {
          id: p.id,
          name: p.name,
          price: p.price,
          image: p.image || p.img || "",
          category: p.category || "",
          qty: 1
        };
        if (typeof cap === "number" && cap > 0) line.maxQty = cap;
        if (opt) {
          line.variantName = p.variants.name || "Option";
          line.variantLabel = opt.label;
          line.variantDelta = Number(opt.priceDelta) || 0;
        }
        items.push(line);
      });
      return { items: items, skippedCount: skippedCount };
    }

    function addAllWishlistToCart(source) {
      var state = getWishState();
      var bulk = buildWishlistCartLines(
        resolveWishItems(
          source === "shared" ? state.sharedWishlist : getWishlist(),
          getWishlistProductMap()
        )
      );
      if (!bulk.items.length) return false;
      closeWishDrawer();
      if (window.YLCart && typeof window.YLCart.addItems === "function") {
        window.YLCart.addItems(bulk.items);
      } else if (window.YLCart && typeof window.YLCart.addItem === "function") {
        bulk.items.forEach(window.YLCart.addItem);
      }
      if (bulk.skippedCount > 0 && a11y && typeof a11y.announce === "function") {
        var n = bulk.items.length;
        var s = bulk.skippedCount;
        var skipMsg =
          n +
          (n === 1 ? " item" : " items") +
          " added to cart. " +
          s +
          (s === 1
            ? " unavailable or gift card item was"
            : " unavailable or gift card items were") +
          " skipped.";
        var emitSkip = function () {
          var cartDrawer = byId("yl-cart-drawer");
          a11y.announce(skipMsg, cartDrawer ? { container: cartDrawer } : undefined);
        };
        if (byId("yl-cart-drawer")) {
          emitSkip();
        } else if (window.YLCart && typeof window.YLCart.whenDrawerReady === "function") {
          window.YLCart.whenDrawerReady().then(emitSkip, emitSkip);
        } else {
          emitSkip();
        }
      }
      return true;
    }

    function wishItemHTML(item, isShared) {
      var p = item && item.product;
      if (!isWishlistProduct(p)) return "";
      var v = item.variantLabel;
      var variantHTML = v
        ? '<p class="wish-item-variant muted">' +
          attrEsc(p.variants && p.variants.name ? p.variants.name + ": " + v : v) +
          "</p>"
        : "";
      var itemLabel = v ? p.name + " (" + v + ")" : p.name;
      var secondaryBtn = isShared
        ? '<button class="wish-text-btn wish-save-one" type="button" aria-label="' +
          attrEsc(
            tr(
              "tpl.wishSaveToSaved",
              { product: itemLabel },
              "Save " + itemLabel + " to saved items"
            )
          ) +
          '" data-id="' +
          attrEsc(p.id) +
          '" data-variant="' +
          attrEsc(v) +
          '">' +
          attrEsc(tr("wish.save", null, "Save")) +
          "</button>"
        : '<button class="wish-remove" type="button" aria-label="' +
          attrEsc(
            tr(
              "tpl.removeFromSaved",
              { product: itemLabel },
              "Remove " + itemLabel + " from saved items"
            )
          ) +
          '" data-id="' +
          attrEsc(p.id) +
          '" data-variant="' +
          attrEsc(v) +
          '">' +
          attrEsc(tr("orders.claimRemovePhoto", null, "Remove")) +
          "</button>";
      return (
        '<div class="wish-item">' +
        pictureHTML(p, { single: true, width: 64, height: 64 }) +
        '<div class="wish-item-body">' +
        "<h4>" +
        attrEsc(p.name) +
        "</h4>" +
        variantHTML +
        cardPriceHTML(p, v) +
        '<div class="wish-item-actions">' +
        addToCartHTML(p, "", v ? { variantLabel: v } : undefined) +
        secondaryBtn +
        "</div>" +
        "</div></div>"
      );
    }

    function renderWishDrawer() {
      var body = byId("wishBody");
      if (!body) return;
      var state = getWishState();
      var drawer = document.getElementById("wishDrawer");
      var foot =
        (drawer && typeof drawer.querySelector === "function"
          ? drawer.querySelector(".wish-drawer-foot")
          : null) || document.querySelector(".wish-drawer-foot");
      var pMap = getWishlistProductMap();
      var items = resolveWishItems(getWishlist(), pMap);
      var sharedItems = resolveWishItems(state.sharedWishlist, pMap);
      var personalBulk = buildWishlistCartLines(items);
      var sharedBulk = buildWishlistCartLines(sharedItems);
      var addAllBtn =
        byId("wishAddAllBtn") ||
        (foot && typeof foot.querySelector === "function"
          ? foot.querySelector("#wishAddAllBtn")
          : null);
      var noticeText = buildSharedWishlistNotice(sharedItems.length, state.sharedWishlistMeta);
      var hasSharedSection = !!(sharedItems.length || noticeText);
      var hasUndoBar = !!state.wishUndoState;

      var statusText = state.wishStatusMessage
        ? typeof state.wishStatusMessage === "string"
          ? state.wishStatusMessage
          : tr(
              state.wishStatusMessage.k,
              state.wishStatusMessage.v || null,
              state.wishStatusMessage.f
            )
        : "";

      if (!items.length && !hasSharedSection && !hasUndoBar) {
        if (foot) foot.hidden = true;
        if (addAllBtn) addAllBtn.hidden = true;
        var loc = typeof window !== "undefined" && window.location;
        var onShop = !!(
          loc &&
          typeof loc.pathname === "string" &&
          /\/shop\.html$/.test(loc.pathname)
        );
        body.innerHTML =
          (statusText
            ? '<p class="wish-status-note muted" role="status" aria-live="polite">' +
              attrEsc(statusText) +
              "</p>"
            : "") +
          '<div class="wish-empty"><span class="glyph" aria-hidden="true"><svg class="yl-icon" width="20" height="20" ' +
          _S.b +
          '><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg></span><p>' +
          attrEsc(
            tr(
              "wish.empty",
              null,
              "Nothing saved yet. Tap the heart on anything in the shop to keep it here."
            )
          ) +
          "</p>" +
          (onShop
            ? ""
            : '<a class="btn btn-outline btn-sm wish-empty-cta" href="/shop.html">' +
              attrEsc(tr("wish.browseShop", null, "Browse shop")) +
              "</a>") +
          "</div>";
        return;
      }

      if (foot) foot.hidden = !items.length;
      if (addAllBtn) addAllBtn.hidden = !personalBulk.items.length;
      var html = "";
      if (hasSharedSection) {
        var sn = sharedItems.length;
        var sharedHeading = sn
          ? tr(
              sn === 1 ? "tpl.wishSharedWithYouOne" : "tpl.wishSharedWithYouOther",
              { count: sn },
              "Shared With You (" + sn + " " + (sn === 1 ? "item" : "items") + ")"
            )
          : tr("wish.sharedWithYou", null, "Shared With You");
        html +=
          '<section class="wish-shared-card" aria-labelledby="wishSharedHeading">' +
          '<div class="wish-shared-head">' +
          '<h4 class="wish-shared-title" id="wishSharedHeading">' +
          attrEsc(sharedHeading) +
          "</h4>" +
          '<div class="wish-shared-actions">' +
          (sharedBulk.items.length
            ? '<button class="btn btn-primary btn-sm wish-shared-add-all" type="button">' +
              attrEsc(tr("pdp.addAllToCart", null, "Add All to Cart")) +
              "</button>"
            : "") +
          (sn
            ? '<button class="btn ' +
              (sharedBulk.items.length ? "btn-outline" : "btn-primary") +
              ' btn-sm wish-save-all" type="button">' +
              attrEsc(tr("wish.saveAll", null, "Save All to My List")) +
              "</button>"
            : "") +
          '<button class="wish-text-btn wish-dismiss" type="button">' +
          attrEsc(tr("wish.dismiss", null, "Dismiss")) +
          "</button>" +
          "</div></div>" +
          (noticeText
            ? '<p class="wish-notice" role="status" aria-live="polite">' +
              attrEsc(noticeText) +
              "</p>"
            : "") +
          (sn
            ? '<div class="wish-shared-list">' +
              sharedItems
                .map(function (item) {
                  return wishItemHTML(item, true);
                })
                .join("") +
              "</div>"
            : "") +
          "</section>" +
          '<hr class="wish-divider">';
      }
      if (hasUndoBar) {
        var ac = state.wishUndoState.addedCount;
        var undoText =
          ac > 0
            ? tr(
                ac === 1 ? "tpl.wishSavedSharedOne" : "tpl.wishSavedSharedOther",
                { count: ac },
                "Saved " + ac + " shared " + (ac === 1 ? "item" : "items") + " to your list."
              )
            : tr("wish.allSharedAlreadySaved", null, "All shared items were already in your list.");
        html +=
          '<div class="wish-undo-bar" role="status" aria-live="polite">' +
          "<span>" +
          attrEsc(undoText) +
          "</span>" +
          '<button class="wish-text-btn wish-undo" type="button">' +
          attrEsc(tr("cart.undo", null, "Undo")) +
          "</button>" +
          "</div>";
      } else if (statusText) {
        html +=
          '<p class="wish-status-note muted" role="status" aria-live="polite">' +
          attrEsc(statusText) +
          "</p>";
      }

      if (hasSharedSection || hasUndoBar) {
        html +=
          '<section class="wish-saved-section" aria-labelledby="wishSavedHeading">' +
          '<h4 class="wish-section-label" id="wishSavedHeading">' +
          attrEsc(
            tr(
              "tpl.wishYourSavedItems",
              { count: items.length },
              "Your Saved Items (" + items.length + ")"
            )
          ) +
          "</h4>" +
          (items.length
            ? items
                .map(function (item) {
                  return wishItemHTML(item, false);
                })
                .join("")
            : '<p class="wish-saved-empty muted">' +
              attrEsc(tr("wish.noPersonalSaved", null, "No personal items saved yet.")) +
              "</p>") +
          "</section>";
      } else {
        html += items
          .map(function (item) {
            return wishItemHTML(item, false);
          })
          .join("");
      }
      body.innerHTML = html;
    }

    function focusWishControl(sel) {
      var body = byId("wishBody");
      var el = (body && body.querySelector(sel)) || byId("wishClose");
      if (el) el.focus();
    }

    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("keydown", function (e) {
        var drawer = byId("wishDrawer");
        if (!drawer) return;
        if (e.key === "Escape") {
          closeWishDrawer();
          return;
        }
        if (e.key === "Tab" && drawer.classList.contains("open")) {
          trapDialogTabFocus(e, drawer);
        }
      });

      document.addEventListener("click", function (e) {
        if (!e.target || typeof e.target.closest !== "function") return;
        var removeBtn = e.target.closest(".wish-remove");
        var addAllPersonalBtn = e.target.closest("#wishAddAllBtn");
        var addAllSharedBtn = e.target.closest(".wish-shared-add-all");
        var saveAllBtn = e.target.closest(".wish-save-all");
        var undoBtn = e.target.closest(".wish-undo");
        var dismissBtn = e.target.closest(".wish-dismiss");
        var saveOneBtn = e.target.closest(".wish-save-one");
        if (addAllPersonalBtn) {
          addAllWishlistToCart("personal");
        } else if (addAllSharedBtn) {
          addAllWishlistToCart("shared");
        } else if (saveAllBtn) {
          saveAllSharedWishlist();
          focusWishControl(".wish-undo");
        } else if (undoBtn) {
          undoSaveAllSharedWishlist();
          focusWishControl(".wish-save-all");
        } else if (dismissBtn) {
          dismissSharedWishlist();
          focusWishControl(".wish-remove");
        } else if (saveOneBtn) {
          var bodyOne = byId("wishBody");
          var idxOne = bodyOne
            ? Array.from(bodyOne.querySelectorAll(".wish-save-one")).indexOf(saveOneBtn)
            : -1;
          saveOneSharedWishlistItem(
            saveOneBtn.getAttribute("data-id"),
            saveOneBtn.getAttribute("data-variant") || ""
          );
          if (bodyOne) {
            var afterSave = bodyOne.querySelectorAll(".wish-save-one");
            if (afterSave.length) {
              afterSave[idxOne >= 0 ? Math.min(idxOne, afterSave.length - 1) : 0].focus();
            } else {
              focusWishControl(".wish-dismiss, .wish-remove");
            }
          }
        } else if (removeBtn) {
          var drawer = document.getElementById("wishDrawer");
          var drawerOpen = !!(drawer && drawer.classList.contains("open"));
          var body = document.getElementById("wishBody");
          var removeIdx = -1;
          if (drawerOpen && body) {
            var beforeBtns = Array.from(body.querySelectorAll(".wish-remove"));
            removeIdx = beforeBtns.indexOf(removeBtn);
          }
          toggleWish(
            removeBtn.getAttribute("data-id"),
            removeBtn.getAttribute("data-variant") || ""
          );
          if (drawerOpen && body) {
            var afterBtns = body.querySelectorAll(".wish-remove");
            if (afterBtns.length) {
              var nextIdx = removeIdx >= 0 ? Math.min(removeIdx, afterBtns.length - 1) : 0;
              afterBtns[nextIdx].focus();
            } else {
              var closeBtn = document.getElementById("wishClose");
              if (closeBtn) closeBtn.focus();
            }
          }
        }
      });
    }

    return {
      ensureWishDrawer: ensureWishDrawer,
      openWishDrawer: openWishDrawer,
      closeWishDrawer: closeWishDrawer,
      buildSharedWishlistNotice: buildSharedWishlistNotice,
      resolveWishItems: resolveWishItems,
      buildWishlistCartLines: buildWishlistCartLines,
      addAllWishlistToCart: addAllWishlistToCart,
      renderWishDrawer: renderWishDrawer,
      generateShareWishlistUrl: generateShareWishlistUrl,
      parseSharedWishlistParam: parseSharedWishlistParam,
      hydrateSharedWishlist: hydrateSharedWishlist,
      saveAllSharedWishlist: saveAllSharedWishlist,
      undoSaveAllSharedWishlist: undoSaveAllSharedWishlist,
      dismissSharedWishlist: dismissSharedWishlist,
      saveOneSharedWishlistItem: saveOneSharedWishlistItem,
      clearWishUndoState: clearWishUndoState,
      _reset: resetSharedWishlistState
    };
  }

  if (root) root.YL_WISHLIST_DRAWER = makeWishlistDrawer;
  if (typeof module !== "undefined" && module.exports) module.exports = makeWishlistDrawer;
})(typeof window !== "undefined" ? window : null);
