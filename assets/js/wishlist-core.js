/* global module */
/**
 * @fileoverview On-demand Wishlist state normalization, localStorage persistence,
 * button-sync, and badge management engine.
 *
 * Extracted from assets/js/main.js so non-wishlist visits skip downloading the
 * full wishlist engine on initial load. Loaded in parallel with
 * assets/js/wishlist-drawer.js by ensureWishlistDrawerLoaded().
 */
(function (root) {
  "use strict";

  function makeWishlistCore(deps) {
    var {
      WISH_KEY,
      wishHeartSVG,
      byId,
      qs,
      qsa,
      cssAttrEsc,
      getProductMap,
      cardDefaultOption,
      openWishDrawer,
      renderWishDrawer,
      clearWishUndoState
    } = deps;

    var wishCache = null;
    var wishSet = null;

    function wishKey(id, variantLabel) {
      return String(id || "") + "\u0000" + String(variantLabel || "");
    }

    function normalizeWishEntry(item) {
      if (typeof item === "string") {
        var s = item.trim();
        return s ? { id: s, variantLabel: "" } : null;
      }
      if (item && typeof item === "object" && typeof item.id === "string") {
        var id = item.id.trim();
        if (!id) return null;
        var v = typeof item.variantLabel === "string" ? item.variantLabel.trim() : "";
        return { id: id, variantLabel: v };
      }
      return null;
    }

    function normalizeWishlist(list) {
      if (!Array.isArray(list)) return [];
      var seen = new Set();
      var out = [];
      for (var i = 0; i < list.length; i++) {
        var entry = normalizeWishEntry(list[i]);
        if (!entry) continue;
        var key = wishKey(entry.id, entry.variantLabel);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(entry);
      }
      return out;
    }

    function buildWishSet(entries) {
      var set = new Set();
      for (var i = 0; i < entries.length; i++) {
        set.add(wishKey(entries[i].id, entries[i].variantLabel));
      }
      return set;
    }

    function getActiveVariantForWishBtn(btn) {
      if (!btn) return "";
      if (typeof btn.closest === "function") {
        var card = btn.closest(".card");
        if (card && typeof card.querySelector === "function") {
          var pill = card.querySelector('.variant-pill-group input[type="radio"]:checked');
          if (pill && typeof pill.value === "string") return pill.value.trim();
          var sel = card.querySelector(".variant-select");
          if (sel && typeof sel.value === "string") return sel.value.trim();
        }
        var isPdp =
          (btn.classList && btn.classList.contains("pdp-wish-btn")) ||
          !!btn.closest(".pdp-details");
        if (
          isPdp &&
          typeof document !== "undefined" &&
          typeof document.querySelector === "function"
        ) {
          var checked =
            document.querySelector('.pdp-details input[name="pdpVariant"]:checked') ||
            document.querySelector('input[name="pdpVariant"]:checked');
          if (checked && typeof checked.value === "string") return checked.value.trim();
          var pdpSel = document.querySelector(".pdp-details .variant-select");
          if (pdpSel && typeof pdpSel.value === "string") return pdpSel.value.trim();
        }
      }
      var attr = btn?.getAttribute?.("data-variant") ?? "";
      return attr ? attr.trim() : "";
    }

    function getWishlist() {
      if (wishCache === null) {
        var hadLegacyStrings = false;
        try {
          var raw = localStorage.getItem(WISH_KEY);
          var parsed = raw ? JSON.parse(raw) : [];
          if (Array.isArray(parsed)) {
            hadLegacyStrings = parsed.some((x) => typeof x === "string");
            wishCache = normalizeWishlist(parsed);
          } else {
            wishCache = [];
          }
        } catch {
          wishCache = [];
        }
        wishSet = buildWishSet(wishCache);
        if (hadLegacyStrings) {
          try {
            localStorage.setItem(WISH_KEY, JSON.stringify(wishCache));
          } catch {
            /* ignore storage restrictions */
          }
        }
      }
      return wishCache;
    }

    function saveWishlist(list) {
      wishCache = normalizeWishlist(list);
      wishSet = buildWishSet(wishCache);
      try {
        localStorage.setItem(WISH_KEY, JSON.stringify(wishCache));
      } catch {
        /* storage unavailable -- badge/drawer below still reflect this
           session's in-memory state, it just won't persist on reload */
      }
      updateWishBadge();
      if (typeof renderWishDrawer === "function") renderWishDrawer();
    }

    function isDefaultVariantOption(id, variantLabel) {
      if (!id || !variantLabel) return false;
      var p = getProductMap().get(id);
      var def = p ? cardDefaultOption(p) : null;
      return !!(def && def.label === variantLabel);
    }

    function isWished(id, variantLabel) {
      if (wishSet === null) {
        getWishlist();
      }
      var v = typeof variantLabel === "string" ? variantLabel.trim() : "";
      if (wishSet.has(wishKey(id, v))) return true;
      return !!(v && wishSet.has(wishKey(id, "")) && isDefaultVariantOption(id, v));
    }

    function syncWishButtons(id) {
      var buttons = id
        ? qsa('.wish-btn[data-id="' + cssAttrEsc(id) + '"]')
        : qsa(".wish-btn[data-id]");

      buttons.forEach(function (btn) {
        var itemID = btn.getAttribute("data-id");
        var active = isWished(itemID, getActiveVariantForWishBtn(btn));
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", active ? "true" : "false");
        if (!btn.hasAttribute("aria-label")) return;

        var product = getProductMap().get(itemID);
        var name = product ? product.name : "";
        var tplKey = active ? "tpl.removeFromSaved" : "tpl.saveForLater";
        var englishLabel = active
          ? "Remove " + name + " from saved items"
          : "Save " + name + " for later";
        btn.setAttribute("aria-label", englishLabel);
        btn.setAttribute("data-i18n-tpl-aria-label", tplKey);
        btn.setAttribute("data-i18n-vars", JSON.stringify({ product: name }));
        btn.__ylOriginalAriaLabel = undefined;
        if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.translateNode === "function") {
          window.YL_TRANSLATOR.translateNode(btn, window.YL_TRANSLATOR.getCurrentLanguage());
        }
      });
    }

    function toggleWish(id, variantLabel) {
      var cleanId = typeof id === "string" ? id.trim() : "";
      if (!cleanId) return;
      var cleanVariant = typeof variantLabel === "string" ? variantLabel.trim() : "";
      var list = getWishlist().slice();
      var idx = -1;
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === cleanId && list[i].variantLabel === cleanVariant) {
          idx = i;
          break;
        }
      }
      if (idx === -1 && cleanVariant && isDefaultVariantOption(cleanId, cleanVariant)) {
        for (var j = 0; j < list.length; j++) {
          if (list[j].id === cleanId && list[j].variantLabel === "") {
            idx = j;
            break;
          }
        }
      }
      var added = idx === -1;
      if (added) list.push({ id: cleanId, variantLabel: cleanVariant });
      else list.splice(idx, 1);
      if (typeof clearWishUndoState === "function") clearWishUndoState();
      saveWishlist(list);
      syncWishButtons(cleanId);
      if (added && cleanId && typeof window.plausible === "function") {
        window.plausible("Wishlist Add", { props: { product: cleanId } });
      }
    }

    function addWish(id, variantLabel) {
      var cleanId = typeof id === "string" ? id.trim() : "";
      if (!cleanId) return false;
      var cleanVariant = typeof variantLabel === "string" ? variantLabel.trim() : "";
      var list = getWishlist().slice();
      var exists = list.some(
        (e) =>
          e.id === cleanId &&
          (e.variantLabel === cleanVariant ||
            (cleanVariant &&
              e.variantLabel === "" &&
              isDefaultVariantOption(cleanId, cleanVariant)))
      );
      if (!exists) {
        list.push({ id: cleanId, variantLabel: cleanVariant });
        if (typeof clearWishUndoState === "function") clearWishUndoState();
        saveWishlist(list);
        syncWishButtons(cleanId);
        if (window.plausible) {
          window.plausible("Wishlist Add", { props: { product: cleanId } });
        }
      } else {
        updateWishBadge();
        if (typeof renderWishDrawer === "function") renderWishDrawer();
        syncWishButtons(cleanId);
      }
      return !exists;
    }

    function removeWish(id, variantLabel) {
      var cleanId = typeof id === "string" ? id.trim() : "";
      if (!cleanId) return false;
      var cleanVariant = typeof variantLabel === "string" ? variantLabel.trim() : "";
      var list = getWishlist();
      var next = list.filter(function (entry) {
        if (entry.id !== cleanId) return true;
        if (entry.variantLabel === cleanVariant) return false;
        if (
          cleanVariant &&
          entry.variantLabel === "" &&
          isDefaultVariantOption(cleanId, cleanVariant)
        )
          return false;
        if (
          !cleanVariant &&
          entry.variantLabel &&
          isDefaultVariantOption(cleanId, entry.variantLabel)
        )
          return false;
        return true;
      });
      if (next.length === list.length) return false;
      if (typeof clearWishUndoState === "function") clearWishUndoState();
      saveWishlist(next);
      syncWishButtons(cleanId);
      return true;
    }

    function updateWishBadge() {
      var badge = byId("wishCount");
      var count = getWishlist().length;
      if (badge) badge.textContent = count > 0 ? String(count) : "";
      var toggle = byId("wishToggle");
      if (toggle) {
        var enBase =
          toggle.getAttribute("data-base-aria-label") ||
          toggle.getAttribute("aria-label") ||
          "Open your saved items";
        if (!toggle.getAttribute("data-base-aria-label")) {
          toggle.setAttribute("data-base-aria-label", enBase);
        }
        var lang =
          window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.getCurrentLanguage === "function"
            ? window.YL_TRANSLATOR.getCurrentLanguage()
            : "en";
        var base =
          lang &&
          lang !== "en" &&
          window.YL_TRANSLATOR &&
          typeof window.YL_TRANSLATOR.t === "function"
            ? window.YL_TRANSLATOR.t("nav.savedItems", enBase)
            : enBase;
        if (lang && lang !== "en") {
          toggle.setAttribute("data-yl-localized", lang);
          delete toggle.__ylOriginalAriaLabel;
        } else {
          toggle.removeAttribute("data-yl-localized");
          delete toggle.__ylOriginalAriaLabel;
        }
        toggle.setAttribute("aria-label", count > 0 ? base + ", " + count : base);
      }
    }

    function initWishNavButton() {
      var navCta = qs(".nav-cta");
      if (!navCta || byId("wishToggle")) return;
      var btn = document.createElement("button");
      btn.className = "wish-toggle";
      btn.id = "wishToggle";
      btn.type = "button";
      btn.setAttribute("aria-label", "Open your saved items");
      btn.setAttribute("data-base-aria-label", "Open your saved items");
      btn.setAttribute("aria-expanded", "false");
      btn.setAttribute("aria-controls", "wishDrawer");
      btn.innerHTML =
        wishHeartSVG + '<span class="badge" id="wishCount" aria-live="polite"></span>';
      navCta.insertBefore(btn, navCta.firstChild);
      btn.addEventListener("click", openWishDrawer);
      updateWishBadge();
    }

    function _reset() {
      wishCache = null;
      wishSet = null;
    }

    function onStorageChange() {
      _reset();
      getWishlist();
      updateWishBadge();
      if (typeof renderWishDrawer === "function") renderWishDrawer();
      syncWishButtons();
    }

    return {
      wishKey,
      normalizeWishEntry,
      normalizeWishlist,
      buildWishSet,
      getActiveVariantForWishBtn,
      getWishlist,
      saveWishlist,
      isDefaultVariantOption,
      isWished,
      syncWishButtons,
      toggleWish,
      addWish,
      removeWish,
      updateWishBadge,
      initWishNavButton,
      onStorageChange,
      _reset
    };
  }

  if (root) root.YL_WISHLIST_CORE = makeWishlistCore;
  if (typeof module !== "undefined" && module.exports) module.exports = makeWishlistCore;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null);
