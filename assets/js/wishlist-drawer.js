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
    var {
      byId,
      attrEsc,
      tr,
      a11y,
      _S,
      getProductMap,
      getIndividualProductMap,
      findVariantOption,
      sizeStockLeft,
      pictureHTML,
      cardPriceHTML,
      addToCartHTML,
      getWishlist,
      normalizeWishlist,
      wishKey,
      saveWishlist,
      syncWishButtons,
      addWish,
      toggleWish,
      updateWishBadge,
      trapDialogTabFocus
    } = deps;
    var isFn = (v) => typeof v === "function";
    var isStr = (v) => typeof v === "string";
    var isArr = Array.isArray;
    var optSoldOut = (p, o) =>
      !!(o && (o.soldOut || o.stock === 0 || sizeStockLeft(p, o.label) === 0));

    function isWishlistProduct(p) {
      return !!(
        p &&
        typeof p === "object" &&
        isStr(p.id) &&
        p.id &&
        !isArr(p.productIds) &&
        typeof p.price === "number" &&
        isFinite(p.price)
      );
    }

    function getWishlistProductMap() {
      if (isFn(getIndividualProductMap)) return getIndividualProductMap();
      var full = isFn(getProductMap) ? getProductMap() : null;
      var filtered = new Map();
      full?.forEach?.((val, key) => {
        if (val && key === val.id && !isArr(val.productIds)) filtered.set(key, val);
      });
      return filtered;
    }

    var sharedWishlist = [];
    var sharedWishlistMeta = null;
    var wishUndoState = null;
    var wishStatusMessage = "";
    var MAX_SHARED_WISHLIST_ITEMS = 50;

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
        .map((it) => (it.variantLabel ? it.id + ":" + it.variantLabel : it.id))
        .join(",");
      var origin = (typeof window !== "undefined" && window.location?.origin) || "";
      return origin + "/shop.html?wishlist=" + encodeURIComponent(compact);
    }

    function attachSharedWishlistMeta(arr, unavailableCount, defaultedVariantCount) {
      return Object.defineProperties(arr, {
        unavailableCount: { value: unavailableCount, configurable: true },
        defaultedVariantCount: { value: defaultedVariantCount, configurable: true }
      });
    }

    function parseSharedWishlistParam(wishlistStr, catalog) {
      if (!wishlistStr || !isStr(wishlistStr)) return attachSharedWishlistMeta([], 0, 0);
      var pMap;
      if (catalog) {
        var list = isArr(catalog) ? catalog : isArr(catalog.products) ? catalog.products : [];
        pMap = new Map();
        list.forEach((c) => {
          if (c?.id && !isArr(c.productIds)) pMap.set(c.id, c);
        });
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
        out.push({ id, variantLabel: validVariant });
      }
      return attachSharedWishlistMeta(out, unavailableCount, defaultedVariantCount);
    }

    function hydrateSharedWishlist() {
      var search = typeof window !== "undefined" ? window.location?.search : "";
      if (!isStr(search) || !search) return false;
      var params;
      try {
        params = new URLSearchParams(search);
      } catch {
        return false;
      }
      var param = params.get("wishlist");
      if (!param) return false;
      var parsed = parseSharedWishlistParam(param);
      sharedWishlist = parsed.slice();
      sharedWishlistMeta = {
        unavailableCount: parsed.unavailableCount || 0,
        defaultedVariantCount: parsed.defaultedVariantCount || 0,
        emptyInvalid: !parsed.length
      };
      wishUndoState = null;
      wishStatusMessage = "";
      openWishDrawer();
      if (isFn(window.history?.replaceState)) {
        try {
          params.delete("wishlist");
          var nextSearch = params.toString();
          window.history.replaceState(
            null,
            "",
            (window.location.pathname || "") +
              (nextSearch ? "?" + nextSearch : "") +
              (window.location.hash || "")
          );
        } catch {
          /* ignore history restriction */
        }
      }
      return true;
    }

    function saveAllSharedWishlist() {
      if (!sharedWishlist.length) return false;
      var prevList = getWishlist().map((e) => ({ id: e.id, variantLabel: e.variantLabel }));
      var prevShared = sharedWishlist.slice();
      var prevMeta = sharedWishlistMeta ? Object.assign({}, sharedWishlistMeta) : null;
      var merged = normalizeWishlist(prevList.concat(prevShared));
      sharedWishlist = [];
      sharedWishlistMeta = null;
      wishStatusMessage = "";
      wishUndoState = {
        prevList,
        sharedItems: prevShared,
        sharedMeta: prevMeta,
        addedCount: Math.max(0, merged.length - prevList.length),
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
      resetSharedWishlistState();
      renderWishDrawer();
    }

    function saveOneSharedWishlistItem(id, variantLabel) {
      var cleanId = isStr(id) ? id.trim() : "";
      if (!cleanId) return false;
      var cleanVariant = isStr(variantLabel) ? variantLabel.trim() : "";
      var p = getWishlistProductMap().get(cleanId);
      sharedWishlist = sharedWishlist.filter(
        (e) => !(e.id === cleanId && (e.variantLabel || "") === cleanVariant)
      );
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
        '<div class="wish-drawer-head"><h3 id="wishDrawerTitle" data-i18n="wish.title"></h3>' +
        '<button class="wish-drawer-close" id="wishClose" type="button" data-i18n-aria-label="wish.close">&times;</button></div>' +
        '<div class="wish-drawer-body" id="wishBody"></div>' +
        '<div class="wish-drawer-foot">' +
        '<button class="btn btn-primary btn-block wish-add-all-btn" id="wishAddAllBtn" type="button" data-i18n="pdp.addAllToCart"></button>' +
        '<button class="btn btn-outline btn-block" type="button" data-yl-cart-open data-i18n="wish.viewCartCheckout"></button>' +
        '<button class="btn btn-outline btn-block wish-share-btn" id="wishShareBtn" type="button" data-i18n="wish.share"></button>' +
        '<div class="wish-share-fallback" id="wishShareFallback" hidden>' +
        '<label class="sr-only" for="wishShareInput">Wishlist share link</label>' +
        '<div class="wish-share-fallback-row">' +
        '<input class="wish-share-input" id="wishShareInput" name="wishlistShareUrl" type="text" readonly>' +
        '<button class="btn btn-outline btn-sm wish-share-copy-btn" id="wishShareCopyBtn" type="button">Copy</button>' +
        "</div>" +
        '<p class="wish-share-status muted" id="wishShareStatus" role="status" aria-live="polite"></p>' +
        "</div>" +
        '<p class="muted" data-i18n="wish.storageNote"></p>' +
        "</div>";
      document.body.appendChild(backdrop);
      document.body.appendChild(drawer);
      a11y?.announce?.("", { container: drawer });
      backdrop.addEventListener("click", closeWishDrawer);
      byId("wishClose").addEventListener("click", closeWishDrawer);
      var wishShareBtn = byId("wishShareBtn"),
        wishShareFallback = byId("wishShareFallback"),
        wishShareInput = byId("wishShareInput"),
        wishShareCopyBtn = byId("wishShareCopyBtn"),
        wishShareStatus = byId("wishShareStatus"),
        wishShareTimer = null,
        wishCopyTimer = null;
      var selectShareInput = () => {
        wishShareInput?.focus?.();
        wishShareInput?.select?.();
      };
      var copyViaClipboard = (url, onOk, onFail) =>
        isFn(navigator.clipboard?.writeText)
          ? navigator.clipboard.writeText(url).then(onOk).catch(onFail)
          : onFail();
      var showShareFallback = (url) => {
        if (!wishShareFallback || !wishShareInput) return;
        wishShareInput.value = url;
        wishShareFallback.hidden = false;
        if (wishShareStatus)
          wishShareStatus.textContent = tr(
            "wish.copyPrompt",
            null,
            "Copy your wishlist share link:"
          );
        selectShareInput();
      };
      function syncWishShareLabel() {
        if (!wishShareBtn) return;
        var copied = wishShareTimer !== null,
          key = copied ? "wish.linkCopied" : "wish.share",
          en = copied ? "Link Copied to Clipboard!" : "Share Wishlist";
        wishShareBtn.setAttribute("data-i18n", key);
        wishShareBtn.textContent = tr(key, null, en);
        wishShareBtn.__ylOriginalText = en;
      }
      function syncWishDrawerChrome() {
        var setT = (el, k, en) => {
          if (el) {
            el.textContent = tr(k, null, en);
            el.__ylOriginalText = en;
          }
        };
        setT(byId("wishDrawerTitle"), "wish.title", "Saved For Later");
        var closeEl = byId("wishClose");
        if (closeEl) {
          closeEl.setAttribute("aria-label", tr("wish.close", null, "Close saved items"));
          closeEl.__ylOriginalAriaLabel = "Close saved items";
        }
        setT(byId("wishAddAllBtn"), "pdp.addAllToCart", "Add All to Cart");
        setT(
          drawer.querySelector?.("[data-yl-cart-open]"),
          "wish.viewCartCheckout",
          "View Cart & Checkout"
        );
        setT(
          drawer.querySelector?.('[data-i18n="wish.storageNote"]'),
          "wish.storageNote",
          'Saved items live in this browser only. Tap "Add to Cart" on anything above, then check out securely right here.'
        );
        syncWishShareLabel();
        var wishBodyEl = byId("wishBody");
        if (wishBodyEl && (wishBodyEl.innerHTML || drawer?.classList.contains("open"))) {
          renderWishDrawer();
        }
      }
      syncWishDrawerChrome();
      document.addEventListener("yl-language-changed", () => {
        syncWishDrawerChrome();
        updateWishBadge();
      });
      wishShareBtn?.addEventListener("click", () => {
        var url = generateShareWishlistUrl(getWishlist());
        if (!url) return;
        copyViaClipboard(
          url,
          () => {
            if (wishShareFallback) wishShareFallback.hidden = true;
            if (wishShareTimer) clearTimeout(wishShareTimer);
            wishShareTimer = setTimeout(() => {
              wishShareTimer = null;
              syncWishShareLabel();
            }, 3000);
            syncWishShareLabel();
            a11y?.announce?.(tr("wish.linkCopied", null, "Wishlist link copied to clipboard"), {
              container: drawer
            });
          },
          () => showShareFallback(url)
        );
      });
      wishShareCopyBtn?.addEventListener("click", () => {
        var url = wishShareInput?.value || generateShareWishlistUrl(getWishlist());
        if (!url) return;
        selectShareInput();
        copyViaClipboard(
          url,
          () => {
            wishShareCopyBtn.textContent = "Copied!";
            if (wishShareStatus) wishShareStatus.textContent = "Link copied to clipboard.";
            if (wishCopyTimer) clearTimeout(wishCopyTimer);
            wishCopyTimer = setTimeout(() => {
              wishShareCopyBtn.textContent = "Copy";
              wishCopyTimer = null;
            }, 3000);
          },
          () => {
            if (wishShareStatus)
              wishShareStatus.textContent = "Link selected \u2014 press Ctrl+C or Cmd+C to copy.";
          }
        );
      });
      /* Close and release background inert before cart.js's document-level click
         handler opens #yl-cart-drawer, so the cart drawer is never left inert. */
      drawer.addEventListener("click", (e) => {
        if (e.target?.closest?.("[data-yl-cart-open], .yl-add-item, [data-yl-add]")) {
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
      byId("wishBackdrop")?.classList.add("open");
      var d = byId("wishDrawer");
      if (d) {
        d.classList.add("open");
        d.removeAttribute("inert");
      }
      setWishBackgroundInert(true);
      byId("wishToggle")?.setAttribute("aria-expanded", "true");
      byId("wishClose")?.focus?.();
    }

    function closeWishDrawer() {
      var d = byId("wishDrawer"),
        wasOpen = !!d?.classList.contains("open");
      byId("wishBackdrop")?.classList.remove("open");
      if (d) {
        d.classList.remove("open");
        d.setAttribute("inert", "");
      }
      var fallback = byId("wishShareFallback");
      if (fallback) fallback.hidden = true;
      setWishBackgroundInert(false);
      var t = byId("wishToggle");
      t?.setAttribute("aria-expanded", "false");
      if (wasOpen) t?.focus?.();
    }

    function buildSharedWishlistNotice(sharedCount, meta) {
      if (!meta) return "";
      var u = meta.unavailableCount || 0,
        d = meta.defaultedVariantCount || 0,
        unavailMsg = (all) =>
          all && u > 1
            ? tr(
                "tpl.wishSharedAllUnavailableOther",
                { count: u },
                `All ${u} items in this link are no longer available.`
              )
            : tr(
                u === 1 ? "tpl.wishSharedUnavailableOne" : "tpl.wishSharedUnavailableOther",
                { count: u },
                `${u} ${u === 1 ? "item in this link is" : "items in this link are"} no longer available.`
              );
      if (!sharedCount) {
        return u > 0
          ? unavailMsg(true)
          : meta.emptyInvalid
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
            `${d} ${d === 1 ? "item\u2019s option was" : "items\u2019 options were"} unavailable and defaulted to the standard option.`
          )
        );
      }
      return parts.join(" ");
    }

    function resolveWishItems(entries, pMap) {
      var map = pMap || getWishlistProductMap();
      return entries
        .map((e) => {
          var p = map.get(e.id);
          return isWishlistProduct(p) ? { product: p, variantLabel: e.variantLabel || "" } : null;
        })
        .filter(Boolean);
    }

    function buildWishlistCartLines(resolvedItems) {
      var items = [];
      var skippedCount = 0;
      (resolvedItems || []).forEach((entry) => {
        var p = entry?.product;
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
        var opts = isArr(p.variants?.options) ? p.variants.options : [];
        var avail = opts.filter((o) => o && !o.soldOut);
        var req = isStr(entry.variantLabel) ? entry.variantLabel.trim() : "";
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
      return { items, skippedCount };
    }

    function addAllWishlistToCart(source) {
      var bulk = buildWishlistCartLines(
        resolveWishItems(
          source === "shared" ? sharedWishlist : getWishlist(),
          getWishlistProductMap()
        )
      );
      if (!bulk.items.length) return false;
      closeWishDrawer();
      if (isFn(window.YLCart?.addItems)) window.YLCart.addItems(bulk.items);
      else if (isFn(window.YLCart?.addItem)) bulk.items.forEach(window.YLCart.addItem);
      if (bulk.skippedCount > 0 && isFn(a11y?.announce)) {
        var n = bulk.items.length;
        var s = bulk.skippedCount;
        var skipMsg = `${n} item${n === 1 ? "" : "s"} added to cart. ${s} unavailable or gift card item${s === 1 ? " was" : "s were"} skipped.`;
        var emitSkip = () => {
          var cd = byId("yl-cart-drawer");
          a11y.announce(skipMsg, cd ? { container: cd } : undefined);
        };
        if (!byId("yl-cart-drawer") && isFn(window.YLCart?.whenDrawerReady)) {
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
      var opts =
        isArr(p.variants?.options) && p.id !== "yallternative-gift-card" ? p.variants.options : [];
      var avail = opts.filter((o) => !optSoldOut(p, o));
      var curOpt = (v ? findVariantOption(p, v) : null) || avail[0] || opts[0] || null;
      var curLabel = curOpt ? curOpt.label : v;
      var curSO = optSoldOut(p, curOpt);
      var vName = p.variants?.name || "Option";
      var variantHTML = "";
      if (!isShared && opts.length >= 2) {
        var soTxt = tr("shop.soldOut", null, "Sold out");
        var vAria = tr(
          "tpl.variantFor",
          { variant: vName, product: p.name },
          vName + " for " + p.name
        );
        var optHtml = opts
          .map((o) => {
            var so = optSoldOut(p, o);
            var d = Number(o.priceDelta) || 0;
            var dTxt = d
              ? ` (${d > 0 ? "+" : "-"}$${Math.abs(d).toFixed(2).replace(/\.00$/, "")})`
              : "";
            return `<option value="${attrEsc(o.label)}"${o.label === curLabel ? " selected" : ""}${so ? " disabled" : ""}>${attrEsc(o.label + dTxt + (so ? ` (${soTxt})` : ""))}</option>`;
          })
          .join("");
        variantHTML =
          `<label class="wish-variant-field"><span class="wish-variant-label">${attrEsc(vName)}</span><span class="yl-select-wrap yl-select-wrap-block">` +
          `<select class="wish-variant-select" data-id="${attrEsc(p.id)}" data-variant="${attrEsc(v)}" aria-label="${attrEsc(vAria)}">${optHtml}</select></span></label>` +
          (curSO && avail.length && p.inStock !== false && !p.comingSoon
            ? `<p class="wish-oos-note">Sold out. Pick an in-stock ${attrEsc(vName.toLowerCase())}.</p>`
            : "");
      } else if (v) {
        variantHTML = `<p class="wish-item-variant muted">${attrEsc(p.variants?.name ? p.variants.name + ": " + v : v)}</p>`;
      }
      var itemLabel = curLabel ? p.name + " (" + curLabel + ")" : p.name;
      var secondaryBtn = isShared
        ? `<button class="wish-text-btn wish-save-one" type="button" aria-label="${attrEsc(tr("tpl.wishSaveToSaved", { product: itemLabel }, "Save " + itemLabel + " to saved items"))}" data-id="${attrEsc(p.id)}" data-variant="${attrEsc(v)}">${attrEsc(tr("wish.save", null, "Save"))}</button>`
        : `<button class="wish-remove" type="button" aria-label="${attrEsc(tr("tpl.removeFromSaved", { product: itemLabel }, "Remove " + itemLabel + " from saved items"))}" data-id="${attrEsc(p.id)}" data-variant="${attrEsc(v)}">${attrEsc(tr("orders.claimRemovePhoto", null, "Remove"))}</button>`;
      var ctaHTML =
        curSO && curOpt && !curOpt.soldOut
          ? `<button type="button" class="btn btn-outline btn-sm" disabled aria-disabled="true">${attrEsc(tr("pdp.soldOut", null, "Sold Out"))}</button>`
          : addToCartHTML(p, "", curLabel ? { variantLabel: curLabel } : undefined);
      return (
        `<div class="wish-item">${pictureHTML(p, { single: true, width: 64, height: 64 })}<div class="wish-item-body">` +
        `<h4><a class="wish-item-link" href="/products/${encodeURIComponent(p.id)}.html">${attrEsc(p.name)}</a></h4>` +
        cardPriceHTML(p, curLabel) +
        variantHTML +
        `<div class="wish-item-actions">${ctaHTML}${secondaryBtn}</div></div></div>`
      );
    }

    function changeWishVariant(id, oldVariant, newVariant) {
      var cid = isStr(id) ? id.trim() : "";
      var nextV = isStr(newVariant) ? newVariant.trim() : "";
      if (!cid || !nextV) return false;
      var oldV = isStr(oldVariant) ? oldVariant.trim() : "";
      var list = getWishlist().slice();
      var idx = list.findIndex((e) => e.id === cid && e.variantLabel === oldV);
      if (idx === -1) return false;
      if (list.some((e, i) => i !== idx && e.id === cid && e.variantLabel === nextV))
        list.splice(idx, 1);
      else list[idx] = { id: cid, variantLabel: nextV };
      clearWishUndoState();
      saveWishlist(list);
      syncWishButtons(cid);
      var drawer = byId("wishDrawer");
      Array.from(byId("wishBody")?.querySelectorAll?.(".wish-variant-select") || [])
        .find(
          (el) => el.getAttribute("data-id") === cid && el.getAttribute("data-variant") === nextV
        )
        ?.focus?.();
      var p = getWishlistProductMap().get(cid);
      if (isFn(a11y?.announce) && p) {
        a11y.announce(
          p.name + " updated to " + nextV + ".",
          drawer ? { container: drawer } : undefined
        );
      }
      return true;
    }

    function renderWishDrawer() {
      var body = byId("wishBody");
      if (!body) return;
      var drawer = byId("wishDrawer"),
        foot =
          drawer?.querySelector?.(".wish-drawer-foot") ||
          document.querySelector(".wish-drawer-foot"),
        pMap = getWishlistProductMap(),
        items = resolveWishItems(getWishlist(), pMap),
        sharedItems = resolveWishItems(sharedWishlist, pMap),
        personalBulk = buildWishlistCartLines(items),
        sharedBulk = buildWishlistCartLines(sharedItems),
        addAllBtn = byId("wishAddAllBtn") || foot?.querySelector?.("#wishAddAllBtn"),
        noticeText = buildSharedWishlistNotice(sharedItems.length, sharedWishlistMeta),
        hasSharedSection = !!(sharedItems.length || noticeText),
        hasUndoBar = !!wishUndoState,
        sm = wishStatusMessage,
        statusText = sm ? (isStr(sm) ? sm : tr(sm.k, sm.v || null, sm.f)) : "";

      if (!items.length && !hasSharedSection && !hasUndoBar) {
        if (foot) foot.hidden = true;
        if (addAllBtn) addAllBtn.hidden = true;
        var onShop = /\/shop\.html$/.test(
          (typeof window !== "undefined" && window.location?.pathname) || ""
        );
        body.innerHTML =
          (statusText
            ? `<p class="wish-status-note muted" role="status" aria-live="polite">${attrEsc(statusText)}</p>`
            : "") +
          `<div class="wish-empty"><span class="glyph" aria-hidden="true"><svg class="yl-icon" width="20" height="20" ${_S.b}><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg></span><p>` +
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
            : `<a class="btn btn-outline btn-sm wish-empty-cta" href="/shop.html">${attrEsc(tr("wish.browseShop", null, "Browse shop"))}</a>`) +
          "</div>";
        return;
      }

      if (foot) foot.hidden = !items.length;
      if (addAllBtn) addAllBtn.hidden = !personalBulk.items.length;
      var html = "";
      if (hasSharedSection) {
        var sn = sharedItems.length,
          sharedHeading = sn
            ? tr(
                sn === 1 ? "tpl.wishSharedWithYouOne" : "tpl.wishSharedWithYouOther",
                { count: sn },
                `Shared With You (${sn} ${sn === 1 ? "item" : "items"})`
              )
            : tr("wish.sharedWithYou", null, "Shared With You");
        html +=
          `<section class="wish-shared-card" aria-labelledby="wishSharedHeading"><div class="wish-shared-head">` +
          `<h4 class="wish-shared-title" id="wishSharedHeading">${attrEsc(sharedHeading)}</h4><div class="wish-shared-actions">` +
          (sharedBulk.items.length
            ? `<button class="btn btn-primary btn-sm wish-shared-add-all" type="button">${attrEsc(tr("pdp.addAllToCart", null, "Add All to Cart"))}</button>`
            : "") +
          (sn
            ? `<button class="btn ${sharedBulk.items.length ? "btn-outline" : "btn-primary"} btn-sm wish-save-all" type="button">${attrEsc(tr("wish.saveAll", null, "Save All to My List"))}</button>`
            : "") +
          `<button class="wish-text-btn wish-dismiss" type="button">${attrEsc(tr("wish.dismiss", null, "Dismiss"))}</button></div></div>` +
          (noticeText
            ? `<p class="wish-notice" role="status" aria-live="polite">${attrEsc(noticeText)}</p>`
            : "") +
          (sn
            ? `<div class="wish-shared-list">${sharedItems.map((i) => wishItemHTML(i, true)).join("")}</div>`
            : "") +
          `</section><hr class="wish-divider">`;
      }
      if (hasUndoBar) {
        var ac = wishUndoState.addedCount,
          undoText =
            ac > 0
              ? tr(
                  ac === 1 ? "tpl.wishSavedSharedOne" : "tpl.wishSavedSharedOther",
                  { count: ac },
                  `Saved ${ac} shared ${ac === 1 ? "item" : "items"} to your list.`
                )
              : tr(
                  "wish.allSharedAlreadySaved",
                  null,
                  "All shared items were already in your list."
                );
        html += `<div class="wish-undo-bar" role="status" aria-live="polite"><span>${attrEsc(undoText)}</span><button class="wish-text-btn wish-undo" type="button">${attrEsc(tr("cart.undo", null, "Undo"))}</button></div>`;
      } else if (statusText) {
        html += `<p class="wish-status-note muted" role="status" aria-live="polite">${attrEsc(statusText)}</p>`;
      }
      var personalRows = items.map((i) => wishItemHTML(i, false)).join("");
      html +=
        hasSharedSection || hasUndoBar
          ? `<section class="wish-saved-section" aria-labelledby="wishSavedHeading"><h4 class="wish-section-label" id="wishSavedHeading">${attrEsc(tr("tpl.wishYourSavedItems", { count: items.length }, `Your Saved Items (${items.length})`))}</h4>${
              items.length
                ? personalRows
                : `<p class="wish-saved-empty muted">${attrEsc(tr("wish.noPersonalSaved", null, "No personal items saved yet."))}</p>`
            }</section>`
          : personalRows;
      body.innerHTML = html;
    }

    function focusWishControl(sel) {
      var body = byId("wishBody");
      var el = (body && body.querySelector(sel)) || byId("wishClose");
      if (el) el.focus();
    }

    if (typeof document !== "undefined" && isFn(document.addEventListener)) {
      document.addEventListener("keydown", (e) => {
        var drawer = byId("wishDrawer");
        if (!drawer) return;
        if (e.key === "Escape") return closeWishDrawer();
        if (e.key === "Tab" && drawer.classList.contains("open")) trapDialogTabFocus(e, drawer);
      });

      document.addEventListener("click", (e) => {
        var hit = (s) => e.target?.closest?.(s);
        var btn;
        if (hit("#wishAddAllBtn")) addAllWishlistToCart("personal");
        else if (hit(".wish-shared-add-all")) addAllWishlistToCart("shared");
        else if (hit(".wish-save-all")) {
          saveAllSharedWishlist();
          focusWishControl(".wish-undo");
        } else if (hit(".wish-undo")) {
          undoSaveAllSharedWishlist();
          focusWishControl(".wish-save-all");
        } else if (hit(".wish-dismiss")) {
          dismissSharedWishlist();
          focusWishControl(".wish-remove");
        } else if ((btn = hit(".wish-save-one, .wish-remove"))) {
          var isSave = btn.classList.contains("wish-save-one"),
            sel = isSave ? ".wish-save-one" : ".wish-remove",
            drawer = byId("wishDrawer"),
            body = byId("wishBody"),
            open = isSave || !!drawer?.classList.contains("open"),
            idx = open && body ? Array.from(body.querySelectorAll(sel)).indexOf(btn) : -1;
          (isSave ? saveOneSharedWishlistItem : toggleWish)(
            btn.getAttribute("data-id"),
            btn.getAttribute("data-variant") || ""
          );
          if (open && body) {
            var after = body.querySelectorAll(sel);
            if (after.length) after[idx >= 0 ? Math.min(idx, after.length - 1) : 0].focus();
            else focusWishControl(isSave ? ".wish-dismiss, .wish-remove" : "#wishClose");
          }
        }
      });

      document.addEventListener("change", (e) => {
        var sel = e.target?.closest?.(".wish-variant-select");
        if (sel) {
          changeWishVariant(
            sel.getAttribute("data-id") || "",
            sel.getAttribute("data-variant") || "",
            sel.value
          );
        }
      });
    }

    return {
      ensureWishDrawer,
      openWishDrawer,
      closeWishDrawer,
      buildSharedWishlistNotice,
      resolveWishItems,
      buildWishlistCartLines,
      addAllWishlistToCart,
      changeWishVariant,
      renderWishDrawer,
      generateShareWishlistUrl,
      parseSharedWishlistParam,
      hydrateSharedWishlist,
      saveAllSharedWishlist,
      undoSaveAllSharedWishlist,
      dismissSharedWishlist,
      saveOneSharedWishlistItem,
      clearWishUndoState,
      _reset: resetSharedWishlistState
    };
  }

  if (root) root.YL_WISHLIST_DRAWER = makeWishlistDrawer;
  if (typeof module !== "undefined" && module.exports) module.exports = makeWishlistDrawer;
})(typeof window !== "undefined" ? window : null);
