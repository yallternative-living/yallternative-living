/* global module */
/**
 * @fileoverview Speculative hover prefetching and Recently Viewed carousel.
 * Extracted from main.js so every page stays comfortably under the 75 KB core
 * JS budget (lazy-loaded in browsers, require()d synchronously in Node tests).
 */
((root) => {
  "use strict";

  var makeBrowsingExtras = ({
    byId,
    qs,
    attrEsc,
    formatMoney,
    getProductMap,
    safeImageSrc,
    rootAbsImage,
    cardFlagHTML,
    cardPriceHTML,
    stockBadgeHTML,
    variantSelectHTML,
    addToCartHTML,
    cardHasPicker,
    isSoldOutProduct,
    i18nTr,
    onLang
  }) => {
    var tr = typeof i18nTr === "function" ? i18nTr : (k, v, fb) => fb;
    var initHoverPrefetch = () => {
      if (typeof document === "undefined" || typeof window === "undefined") {
        return {
          prefetchUrl: () => {},
          getPrefetchedUrls: () => [],
          isPrefetched: () => false,
          clearPrefetchCache: () => {},
          _canPrefetch: () => false,
          _getCleanCandidateUrl: () => null
        };
      }

      var prefetchedUrls = new Set();
      var hoverTimer = null;
      var currentCandidateUrl = null;
      var DEBOUNCE_MS = 65;

      var canPrefetch = () => {
        var conn = navigator.connection;
        if (conn) {
          if (conn.saveData === true) return false;
          var et = String(conn.effectiveType || "").toLowerCase();
          if (et === "slow-2g" || et === "2g" || et === "3g") return false;
        }
        return true;
      };

      var getCleanCandidateUrl = (linkEl) => {
        if (!linkEl) return null;
        var href = linkEl.getAttribute("href");
        if (!href || typeof href !== "string") return null;
        var trimmed = href.trim();
        if (
          !trimmed ||
          trimmed.startsWith("#") ||
          trimmed.startsWith("javascript:") ||
          trimmed.startsWith("mailto:") ||
          trimmed.startsWith("tel:") ||
          trimmed.startsWith("blob:") ||
          trimmed.startsWith("data:")
        ) {
          return null;
        }
        if (linkEl.getAttribute("rel") && linkEl.getAttribute("rel").includes("nofollow")) {
          return null;
        }
        if (linkEl.hasAttribute("download") || linkEl.hasAttribute("data-no-prefetch")) {
          return null;
        }

        try {
          var resolved = new URL(linkEl.href, window.location.href);
          if (resolved.origin !== window.location.origin) return null;
          if (
            resolved.pathname.startsWith("/api/") ||
            resolved.pathname.startsWith("/admin") ||
            resolved.pathname.startsWith("/.netlify/")
          ) {
            return null;
          }
          if (
            resolved.pathname === window.location.pathname &&
            resolved.search === window.location.search
          ) {
            return null;
          }
          return resolved.pathname + resolved.search;
        } catch {
          return null;
        }
      };

      var prefetchUrl = (url) => {
        if (!url || typeof url !== "string" || prefetchedUrls.has(url) || !canPrefetch()) {
          return false;
        }
        prefetchedUrls.add(url);

        try {
          /* Always <link rel=prefetch>, never a per-URL inline speculationrules
             script: the hash-based CSP refuses that (Chrome ignores
             'inline-speculation-rules' once hashes are listed), every refusal
             posted a CSP report -- one per hovered or focused link -- and the
             prefetch never happened (2026-12 audit). The page's own hashed
             document rules still cover speculation-capable browsers. */
          var link = document.createElement("link");
          link.rel = "prefetch";
          link.href = url;
          link.as = "document";
          document.head.appendChild(link);
          return true;
        } catch {
          return false;
        }
      };

      var onPointerEnter = (e) => {
        if (!e.target || typeof e.target.closest !== "function") return;
        var link = e.target.closest("a[href]");
        if (!link) return;
        var url = getCleanCandidateUrl(link);
        if (!url || prefetchedUrls.has(url)) return;

        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        currentCandidateUrl = url;
        hoverTimer = setTimeout(() => {
          if (currentCandidateUrl === url) {
            prefetchUrl(url);
          }
        }, DEBOUNCE_MS);
      };

      var onPointerLeave = (e) => {
        if (!e.target || typeof e.target.closest !== "function") return;
        var link = e.target.closest("a[href]");
        if (link) {
          if (hoverTimer) {
            clearTimeout(hoverTimer);
            hoverTimer = null;
          }
          currentCandidateUrl = null;
        }
      };

      document.addEventListener("pointerenter", onPointerEnter, { capture: true, passive: true });
      document.addEventListener("pointerleave", onPointerLeave, { capture: true, passive: true });
      document.addEventListener("focusin", onPointerEnter, { capture: true, passive: true });
      document.addEventListener("focusout", onPointerLeave, { capture: true, passive: true });

      return {
        prefetchUrl,
        getPrefetchedUrls: () => [...prefetchedUrls],
        isPrefetched: (url) => prefetchedUrls.has(url),
        clearPrefetchCache: () => {
          prefetchedUrls.clear();
          if (hoverTimer) {
            clearTimeout(hoverTimer);
            hoverTimer = null;
          }
          currentCandidateUrl = null;
        },
        _canPrefetch: canPrefetch,
        _getCleanCandidateUrl: getCleanCandidateUrl
      };
    };

    var RECENTLY_VIEWED_KEY = "yl-recently-viewed";
    var RECENTLY_VIEWED_CSS_HREF = "/assets/css/recently-viewed.css";
    var MAX_RECENTLY_VIEWED = 8;
    var recentlyViewedCache = null;
    var renderedIds = new Set();
    var rvStylesheetState = "idle";
    var rvStylesheetCallbacks = [];

    var flushRecentlyViewedStylesheet = () => {
      rvStylesheetState = "ready";
      var callbacks = rvStylesheetCallbacks.splice(0, rvStylesheetCallbacks.length);
      for (var i = 0; i < callbacks.length; i++) {
        callbacks[i]();
      }
    };

    var ensureRecentlyViewedStylesheet = (onReady) => {
      if (
        typeof document === "undefined" ||
        !document.head ||
        typeof document.createElement !== "function"
      ) {
        onReady();
        return;
      }

      var selector = 'link[rel="stylesheet"][href="' + RECENTLY_VIEWED_CSS_HREF + '"]';
      var existing =
        typeof document.head.querySelector === "function"
          ? document.head.querySelector(selector)
          : null;
      if (!existing && typeof document.querySelector === "function") {
        existing = document.querySelector(selector);
      }

      if (existing) {
        if (
          rvStylesheetState === "ready" ||
          existing.sheet ||
          (existing.dataset && existing.dataset.ylLoaded === "true")
        ) {
          rvStylesheetState = "ready";
          onReady();
          return;
        }
        rvStylesheetCallbacks.push(onReady);
        if (rvStylesheetState !== "loading") {
          rvStylesheetState = "loading";
          var onExistingLoad = () => {
            if (existing.dataset) existing.dataset.ylLoaded = "true";
            flushRecentlyViewedStylesheet();
          };
          var onExistingError = () => {
            rvStylesheetState = "idle";
            if (existing.parentNode) existing.parentNode.removeChild(existing);
            var cbs = rvStylesheetCallbacks.splice(0, rvStylesheetCallbacks.length);
            for (var i = 0; i < cbs.length; i++) cbs[i]();
          };
          if (typeof existing.addEventListener === "function") {
            existing.addEventListener("load", onExistingLoad, { once: true });
            existing.addEventListener("error", onExistingError, { once: true });
          } else {
            onExistingLoad();
          }
        }
        return;
      }

      rvStylesheetState = "loading";
      rvStylesheetCallbacks.push(onReady);

      var link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = RECENTLY_VIEWED_CSS_HREF;
      if (typeof link.setAttribute === "function") {
        link.setAttribute("rel", "stylesheet");
        link.setAttribute("href", RECENTLY_VIEWED_CSS_HREF);
      }
      var onLoad = () => {
        if (link.dataset) link.dataset.ylLoaded = "true";
        flushRecentlyViewedStylesheet();
      };
      var onError = () => {
        rvStylesheetState = "idle";
        if (link.parentNode) link.parentNode.removeChild(link);
        var cbs = rvStylesheetCallbacks.splice(0, rvStylesheetCallbacks.length);
        for (var i = 0; i < cbs.length; i++) cbs[i]();
      };
      if (typeof link.addEventListener === "function") {
        link.addEventListener("load", onLoad, { once: true });
        link.addEventListener("error", onError, { once: true });
      } else {
        onLoad();
      }
      document.head.appendChild(link);
    };

    var getRecentlyViewed = () => {
      if (recentlyViewedCache !== null) return recentlyViewedCache;
      try {
        var raw = localStorage.getItem(RECENTLY_VIEWED_KEY);
        recentlyViewedCache = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(recentlyViewedCache)) recentlyViewedCache = [];
      } catch {
        recentlyViewedCache = [];
      }
      return recentlyViewedCache;
    };

    var recordRecentlyViewed = (product) => {
      if (!product || typeof product !== "object" || !product.id) {
        return getRecentlyViewed();
      }
      var list = getRecentlyViewed()
        .slice()
        .filter((item) => item && item.id !== product.id);
      var entry = {
        id: String(product.id),
        name: product.name ? String(product.name) : String(product.id),
        price: typeof product.price === "number" ? product.price : parseFloat(product.price) || 0,
        image: product.image ? String(product.image).replace(/^\.\.\//, "") : "",
        category: product.category ? String(product.category) : "",
        timestamp: typeof product.timestamp === "number" ? product.timestamp : Date.now()
      };
      if (product.priceRange) {
        entry.priceRange = String(product.priceRange);
      }
      list.unshift(entry);
      if (list.length > MAX_RECENTLY_VIEWED) {
        list = list.slice(0, MAX_RECENTLY_VIEWED);
      }
      recentlyViewedCache = list;
      try {
        localStorage.setItem(RECENTLY_VIEWED_KEY, JSON.stringify(list));
      } catch {
        /* storage unavailable or quota exceeded */
      }
      return list;
    };

    var renderRecentlyViewedCarousel = () => {
      var shopSection = byId("recently-viewed-section");
      var pdpSection = byId("pdpRecentlyViewedSection");
      if (!shopSection && !pdpSection) return;

      var isPdp =
        (typeof document !== "undefined" &&
          document.body &&
          document.body.classList.contains("pdp-page")) ||
        (!!pdpSection && !shopSection);
      var currentPdpId = "";
      if (
        isPdp &&
        typeof window !== "undefined" &&
        window.location &&
        typeof window.location.pathname === "string"
      ) {
        currentPdpId = window.location.pathname
          .split("/")
          .pop()
          .replace(".html", "")
          .replace(/^[#/]/, "");
      }

      /* Every id here becomes "products/<id>.html" below. The list comes out
         of localStorage, which another script on the origin (or the visitor)
         can write, so an id is only usable if it looks like the product slugs
         the build actually emits. Anything else is dropped, not escaped into a
         link that goes nowhere. */
      var list = getRecentlyViewed().filter(
        (item) => item && typeof item.id === "string" && /^[a-z0-9-]+$/.test(item.id)
      );
      var displayList =
        isPdp && currentPdpId ? list.filter((item) => item && item.id !== currentPdpId) : list;

      var targetSection = isPdp ? pdpSection || shopSection : shopSection;
      if (!targetSection) return;

      var track =
        targetSection.querySelector(".recently-viewed-track") ||
        targetSection.querySelector("#recentlyViewedTrack") ||
        targetSection.querySelector("#pdpRecentlyViewedTrack");

      if (displayList.length < 2) {
        renderedIds.clear();
        targetSection.hidden = true;
        targetSection.setAttribute("hidden", "");
        if (track) track.innerHTML = "";
        return;
      }

      renderedIds = new Set(displayList.map((item) => item.id));
      if (rvStylesheetState !== "ready") {
        targetSection.hidden = true;
        targetSection.setAttribute("hidden", "");
      }
      ensureRecentlyViewedStylesheet(() => {
        if (renderedIds.size < 2) return;
        targetSection.hidden = false;
        targetSection.removeAttribute("hidden");
      });
      if (!track) return;

      /* Preserve chosen variants and keyboard focus across live /api/inventory
         re-renders so background stock updates never silently revert a shopper's
         picked size/scent or drop focus onto a newly disabled radio. */
      var savedSelections = new Map();
      if (typeof track.querySelectorAll === "function") {
        var existingCards = track.querySelectorAll(".recently-viewed-card[data-id]");
        for (var cIdx = 0; cIdx < existingCards.length; cIdx++) {
          var existingCard = existingCards[cIdx];
          var existingId = existingCard.getAttribute("data-id");
          var checkedRadio = existingCard.querySelector(
            '.variant-pill-group input[type="radio"]:checked'
          );
          if (existingId && checkedRadio && checkedRadio.value) {
            savedSelections.set(existingId, checkedRadio.value);
          }
        }
      }

      var activeEl = typeof document !== "undefined" ? document.activeElement : null;
      var focusCardId = null;
      var focusSelector = null;
      if (
        activeEl &&
        typeof track.contains === "function" &&
        track.contains(activeEl) &&
        typeof activeEl.closest === "function"
      ) {
        var activeCard = activeEl.closest(".recently-viewed-card[data-id]");
        if (activeCard) {
          focusCardId = activeCard.getAttribute("data-id");
          if (
            activeEl.tagName &&
            activeEl.tagName.toLowerCase() === "input" &&
            activeEl.type === "radio"
          ) {
            focusSelector =
              'input[type="radio"][value="' +
              String(activeEl.value || "")
                .replace(/\\/g, "\\\\")
                .replace(/"/g, '\\"') +
              '"]';
          } else {
            var cls = String(activeEl.className || "")
              .trim()
              .split(/\s+/)
              .filter(Boolean);
            focusSelector =
              String(activeEl.tagName || "").toLowerCase() +
              (cls.length ? "." + cls.join(".") : "");
          }
        }
      }

      var catLabels = {
        apparel: tr("shop.apparel", null, "Apparel"),
        salves: tr("shop.salvesBalms", null, "Salves & Balms"),
        body: tr("shop.bodySkin", null, "Body & Skin"),
        soaks: tr("shop.soaks", null, "Soaks"),
        potions: tr("shop.potionsSpellwork", null, "Potions & Spellwork"),
        ritual: tr("shop.ritualHome", null, "Ritual & Home"),
        "gift-cards": tr("shop.giftCards", null, "Gift Cards")
      };

      var liveRvMap = getProductMap();

      track.innerHTML = displayList
        .map((item) => {
          var liveRvProd = liveRvMap ? liveRvMap.get(item.id) : null;
          var catKey = (liveRvProd && liveRvProd.category) || item.category;
          var cat = catLabels[catKey] || catKey || "Handmade";
          var displayName = (liveRvProd && liveRvProd.name) || item.name;
          var rawImg = String(item.image || "").replace(/^(?:\.\.\/)+/, "");
          var pdpUrl = (isPdp ? "" : "products/") + attrEsc(item.id) + ".html";
          var trustedImg =
            (liveRvProd && liveRvProd.image) || safeImageSrc(rawImg) || "assets/img/logo.png";

          var unavailable = !!(
            liveRvProd &&
            (liveRvProd.comingSoon ||
              (typeof isSoldOutProduct === "function" && isSoldOutProduct(liveRvProd)))
          );
          var flagHtml =
            liveRvProd && typeof cardFlagHTML === "function" ? cardFlagHTML(liveRvProd) : "";
          var pickerHtml =
            liveRvProd &&
            typeof cardHasPicker === "function" &&
            cardHasPicker(liveRvProd) &&
            typeof variantSelectHTML === "function"
              ? variantSelectHTML(liveRvProd, "rv-variant-")
              : "";
          var priceHtml =
            liveRvProd && typeof cardPriceHTML === "function"
              ? cardPriceHTML(liveRvProd)
              : '<span class="price">' +
                (item.priceRange ? attrEsc(item.priceRange) : formatMoney(item.price)) +
                "</span>";
          var stockHtml =
            liveRvProd && typeof stockBadgeHTML === "function" ? stockBadgeHTML(liveRvProd) : "";
          var actionHtml =
            liveRvProd && typeof addToCartHTML === "function"
              ? addToCartHTML(liveRvProd, "recently-viewed-btn", { notifyOnly: true })
              : '<a href="' +
                pdpUrl +
                '" class="btn btn-outline btn-sm recently-viewed-btn">' +
                attrEsc(tr("shop.view", null, "View")) +
                "</a>";

          return (
            '<div class="card recently-viewed-card' +
            (unavailable ? " card-unavailable" : "") +
            '" data-id="' +
            attrEsc(item.id) +
            '">' +
            '  <div class="recently-viewed-media">' +
            '    <a href="' +
            pdpUrl +
            '" tabindex="-1" aria-hidden="true">' +
            '      <img class="recently-viewed-img" src="' +
            attrEsc(rootAbsImage(trustedImg)) +
            '" alt="' +
            attrEsc(displayName) +
            '" width="240" height="240" loading="lazy">' +
            "    </a>" +
            flagHtml +
            "  </div>" +
            '  <div class="recently-viewed-body">' +
            '    <span class="recently-viewed-cat">' +
            attrEsc(cat) +
            "</span>" +
            '    <h3 class="recently-viewed-title"><a href="' +
            pdpUrl +
            '">' +
            attrEsc(displayName) +
            "</a></h3>" +
            '    <div class="card-foot recently-viewed-foot">' +
            pickerHtml +
            '      <div class="card-foot-row recently-viewed-foot-row">' +
            '        <div class="card-price-block">' +
            priceHtml +
            stockHtml +
            "        </div>" +
            actionHtml +
            "      </div>" +
            "    </div>" +
            "  </div>" +
            "</div>"
          );
        })
        .join("");

      if (savedSelections.size && typeof track.querySelectorAll === "function") {
        var nextCards = track.querySelectorAll(".recently-viewed-card[data-id]");
        for (var nIdx = 0; nIdx < nextCards.length; nIdx++) {
          var nextCard = nextCards[nIdx];
          var nextId = nextCard.getAttribute("data-id");
          var wantedVal = nextId ? savedSelections.get(nextId) : null;
          if (!wantedVal) continue;
          var escapedVal = String(wantedVal).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
          var matchedRadio = nextCard.querySelector(
            '.variant-pill-group input[type="radio"][value="' + escapedVal + '"]'
          );
          if (
            matchedRadio &&
            !matchedRadio.disabled &&
            matchedRadio.getAttribute("aria-disabled") !== "true" &&
            !matchedRadio.checked
          ) {
            matchedRadio.checked = true;
            try {
              matchedRadio.dispatchEvent(new Event("change", { bubbles: true }));
            } catch {
              /* ignore synthetic event errors in test stubs */
            }
          }
        }
      }

      if (focusCardId && typeof track.querySelector === "function") {
        var escapedCardId = focusCardId.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        var freshCard = track.querySelector(
          '.recently-viewed-card[data-id="' + escapedCardId + '"]'
        );
        if (freshCard && typeof freshCard.querySelector === "function") {
          var targetEl = null;
          if (focusSelector) {
            try {
              targetEl = freshCard.querySelector(focusSelector);
            } catch {
              targetEl = null;
            }
          }
          if (
            targetEl &&
            (targetEl.disabled ||
              (typeof targetEl.getAttribute === "function" &&
                targetEl.getAttribute("aria-disabled") === "true"))
          ) {
            targetEl = null;
          }
          if (!targetEl) {
            targetEl = freshCard.querySelector(
              'input[type="radio"]:checked:not(:disabled), .yl-add-item, .yl-notify-toggle, .recently-viewed-btn, .recently-viewed-title a'
            );
          }
          if (targetEl && typeof targetEl.focus === "function") {
            targetEl.focus({ preventScroll: true });
          }
        }
      }
    };

    var refreshForStock = (ids) => {
      if (!Array.isArray(ids) || !ids.length || !renderedIds.size) return false;
      if (!ids.some((id) => renderedIds.has(id))) return false;
      renderRecentlyViewedCarousel();
      return true;
    };

    var initRecentlyViewed = () => {
      if (typeof document === "undefined") return;

      var isPdp =
        (document.body && document.body.classList.contains("pdp-page")) || !!qs(".pdp-layout");

      if (isPdp) {
        var pathId = "";
        if (
          typeof window !== "undefined" &&
          window.location &&
          typeof window.location.pathname === "string"
        ) {
          pathId = window.location.pathname
            .split("/")
            .pop()
            .replace(".html", "")
            .replace(/^[#/]/, "");
        }

        var pMap = getProductMap();
        var prod = pMap.get(pathId);
        if (!prod && window.YL_SEARCH_INDEX && Array.isArray(window.YL_SEARCH_INDEX.products)) {
          prod = window.YL_SEARCH_INDEX.products.find((p) => p && p.id === pathId);
        }
        if (prod) {
          recordRecentlyViewed(prod);
        } else if (pathId) {
          var titleEl = qs(".pdp-title") || qs("h1");
          var priceEl = qs(".pdp-price");
          var imgEl = qs(".pdp-main-image");
          var catEl = qs(".pdp-details .eyebrow");
          recordRecentlyViewed({
            id: pathId,
            name: titleEl ? titleEl.textContent.trim() : pathId,
            price: priceEl ? parseFloat(priceEl.textContent.replace(/[^0-9.]/g, "")) || 0 : 0,
            image: imgEl ? imgEl.getAttribute("src") : "",
            category: catEl ? catEl.textContent.trim().toLowerCase() : ""
          });
        }
      }

      renderRecentlyViewedCarousel();
    };

    if (typeof onLang === "function") {
      onLang(() => {
        if (renderedIds.size) renderRecentlyViewedCarousel();
      });
    }

    return {
      initHoverPrefetch,
      getRecentlyViewed,
      recordRecentlyViewed,
      renderRecentlyViewedCarousel,
      refreshForStock,
      initRecentlyViewed,
      _reset: () => {
        recentlyViewedCache = null;
        renderedIds.clear();
        rvStylesheetState = "idle";
        rvStylesheetCallbacks = [];
      }
    };
  };

  root.YL_BROWSING_EXTRAS = makeBrowsingExtras;
  if (typeof module !== "undefined" && module.exports) module.exports = makeBrowsingExtras;
})(typeof window !== "undefined" ? window : globalThis);
