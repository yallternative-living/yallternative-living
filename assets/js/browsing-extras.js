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
    rootAbsImage
  }) => {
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
    var MAX_RECENTLY_VIEWED = 8;
    var recentlyViewedCache = null;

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
        targetSection.hidden = true;
        targetSection.setAttribute("hidden", "");
        if (track) track.innerHTML = "";
        return;
      }

      targetSection.hidden = false;
      targetSection.removeAttribute("hidden");
      if (!track) return;

      var catLabels = {
        apparel: "Apparel",
        salves: "Salves & Balms",
        body: "Body & Skin",
        soaks: "Soaks",
        potions: "Potions & Spellwork",
        ritual: "Ritual & Home",
        "gift-cards": "Gift Cards"
      };

      track.innerHTML = displayList
        .map((item) => {
          var cat = catLabels[item.category] || item.category || "Handmade";
          var imgSrc = item.image || "assets/img/logo.png";
          if (
            isPdp &&
            !imgSrc.startsWith("http") &&
            !imgSrc.startsWith("../") &&
            !imgSrc.startsWith("/")
          ) {
            imgSrc = "../" + imgSrc;
          }
          var pdpUrl = (isPdp ? "" : "products/") + attrEsc(item.id) + ".html";
          var priceDisplay = item.priceRange ? attrEsc(item.priceRange) : formatMoney(item.price);

          var liveRvMap = getProductMap();
          var liveRvProd = liveRvMap ? liveRvMap.get(item.id) : null;
          var trustedImg = liveRvProd && liveRvProd.image ? liveRvProd.image : safeImageSrc(imgSrc);
          return (
            '<div class="card recently-viewed-card" data-id="' +
            attrEsc(item.id) +
            '">' +
            '  <div class="recently-viewed-media">' +
            '    <a href="' +
            pdpUrl +
            '" tabindex="-1" aria-hidden="true">' +
            '      <img class="recently-viewed-img" src="' +
            attrEsc(rootAbsImage(trustedImg)) +
            '" alt="' +
            attrEsc(item.name) +
            '" width="240" height="240" loading="lazy">' +
            "    </a>" +
            "  </div>" +
            '  <div class="recently-viewed-body">' +
            '    <span class="recently-viewed-cat">' +
            attrEsc(cat) +
            "</span>" +
            '    <h3 class="recently-viewed-title"><a href="' +
            pdpUrl +
            '">' +
            attrEsc(item.name) +
            "</a></h3>" +
            '    <div class="recently-viewed-foot">' +
            '      <span class="price">' +
            priceDisplay +
            "</span>" +
            '      <a href="' +
            pdpUrl +
            '" class="btn btn-outline btn-sm recently-viewed-btn">View</a>' +
            "    </div>" +
            "  </div>" +
            "</div>"
          );
        })
        .join("");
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

    return {
      initHoverPrefetch,
      getRecentlyViewed,
      recordRecentlyViewed,
      renderRecentlyViewedCarousel,
      initRecentlyViewed,
      _reset: () => {
        recentlyViewedCache = null;
      }
    };
  };

  root.YL_BROWSING_EXTRAS = makeBrowsingExtras;
  if (typeof module !== "undefined" && module.exports) module.exports = makeBrowsingExtras;
})(typeof window !== "undefined" ? window : globalThis);
