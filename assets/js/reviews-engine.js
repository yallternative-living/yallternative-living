/* global module */
/**
 * @fileoverview Customer reviews filter, distribution, and card renderer.
 * Only reviews.html hosts the interactive review wall, so this lives outside
 * main.js to stay within the core bundle budget (scripts/perf-budget-check.js),
 * matching order-status.js and shop-tools.js.
 *
 * reviews.html loads this as a plain deferred <script> BEFORE main.js. It
 * publishes window.YL_REVIEWS_ENGINE (called once by main.js). In Node (the
 * unit tests) main.js imports it with require("./reviews-engine.js").
 */
(function (root) {
  "use strict";

  function makeReviewsEngine(shared) {
    var { byId, qs, attrEsc, rootAbsLink, i18nVarsAttr, setTpl, wireReveal, focusElementFallback } =
      shared;
    var tr =
      typeof shared.tr === "function"
        ? shared.tr
        : (key, vars, fallbackEn) => {
            try {
              var out = window?.YL_T?.(key, vars || {});
              return typeof out === "string" && out && out !== key ? out : fallbackEn;
            } catch {
              return fallbackEn;
            }
          };
    var MAX_REVIEW_PHOTOS = shared.MAX_REVIEW_PHOTOS || 3;

    var countStars = (list) => {
      var counts = [0, 0, 0, 0, 0];
      var total = 0;
      (Array.isArray(list) ? list : []).forEach((r) => {
        var v = Math.round((r && r.rating) || 0);
        if (v >= 1 && v <= 5) {
          counts[v - 1]++;
          total++;
        }
      });
      return { counts, total };
    };

    var setPill = (el, on) => {
      el.classList.toggle("active", on);
      el.setAttribute("aria-pressed", on ? "true" : "false");
    };

    var addProdOpt = (sel, p) => {
      var opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name;
      sel.appendChild(opt);
    };

    function activeDateLocale() {
      try {
        if (window?.YL_TRANSLATOR?.getCurrentLanguage?.() === "es") return "es-ES";
      } catch {
        /* ignore */
      }
      return "en-US";
    }

    function formatReviewDate(iso) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return "";
      var d = new Date(iso + "T00:00:00");
      return isNaN(d.getTime())
        ? ""
        : d.toLocaleDateString(activeDateLocale(), { month: "short", year: "numeric" });
    }

    function hasReviewPhotos(r) {
      return normalizeReviewPhotos(r && r.photos).length > 0;
    }

    function filterReviews(reviews, query, rating, productsById, opts) {
      if (!Array.isArray(reviews)) return [];
      var q = (query || "").trim().toLowerCase();
      var rTarget = rating && rating !== "all" ? parseInt(rating, 10) : null;
      var o = opts || {};
      var prodFilter = o.productId && o.productId !== "all" ? o.productId : null;
      var photosOnly = Boolean(o.photosOnly);
      productsById = productsById || {};

      var out = reviews.filter((r) => {
        if (!r) return false;
        if (rTarget !== null && Math.round(r.rating) !== rTarget) return false;
        if (prodFilter && r.productId !== prodFilter) return false;
        if (photosOnly && !hasReviewPhotos(r)) return false;
        if (q) {
          var product = r.productId && productsById[r.productId];
          var hay = [r.text, r.name, product && product.name, product && product.category];
          if (!hay.some((s) => (s || "").toLowerCase().indexOf(q) !== -1)) return false;
        }
        return true;
      });

      var sortBy = o.sortBy || "newest";
      if (o.sortBy) {
        out = out.slice().sort((a, b) => {
          var d =
            sortBy === "highest"
              ? (+b.rating || 0) - (+a.rating || 0)
              : sortBy === "lowest"
                ? (+a.rating || 0) - (+b.rating || 0)
                : sortBy === "photos"
                  ? (hasReviewPhotos(b) ? 1 : 0) - (hasReviewPhotos(a) ? 1 : 0)
                  : 0;
          return d || String(b.date || "").localeCompare(String(a.date || ""));
        });
      }
      return out;
    }

    function normalizeReviewPhotos(photos, reviewerName, productName) {
      if (!Array.isArray(photos) || !photos.length) return [];
      var raw = [];
      for (var i = 0; i < photos.length && raw.length < MAX_REVIEW_PHOTOS; i++) {
        var it = photos[i];
        var s = (
          typeof it === "string" ? it : (it && (it.photo || it.src || it.image)) || ""
        ).trim();
        if (!s) continue;
        if (/^assets\//i.test(s)) s = "/" + s;
        if (!(/^\/(?!\/)/.test(s) || /^https?:\/\//i.test(s))) continue;
        raw.push({ s, a: it && typeof it.alt === "string" ? it.alt.trim() : "" });
      }
      var n = raw.length;
      var who = String(reviewerName || tr("reviews.aCustomer", null, "a customer")).trim();
      var prod = String(productName || "").trim();
      return raw.map((e, i) => ({
        src: e.s,
        alt:
          e.a ||
          tr(
            prod
              ? n > 1
                ? "tpl.reviewPhotoAltProdMulti"
                : "tpl.reviewPhotoAltProd"
              : n > 1
                ? "tpl.reviewPhotoAltMulti"
                : "tpl.reviewPhotoAlt",
            { who, product: prod, index: i + 1, total: n },
            "Customer photo by " +
              who +
              (prod ? " of " + prod : "") +
              (n > 1 ? " (" + (i + 1) + " of " + n + ")" : "")
          )
      }));
    }

    function renderReviewPhotosHtml(r, product) {
      var photos = normalizeReviewPhotos(r && r.photos, r && r.name, product && product.name);
      var n = photos.length;
      if (!n) return "";
      var buttons = photos
        .map((p, i) => {
          var lbl = tr(
            n > 1 ? "tpl.reviewViewPhotoMulti" : "tpl.reviewViewPhoto",
            { index: i + 1, total: n, alt: p.alt },
            "View customer photo" + (n > 1 ? " " + (i + 1) + " of " + n : "") + ": " + p.alt
          );
          return (
            '<button type="button" class="review-photo-btn" data-photo-src="' +
            attrEsc(p.src) +
            '" data-photo-index="' +
            i +
            '" aria-label="' +
            attrEsc(lbl) +
            '"><img src="' +
            attrEsc(p.src) +
            '" alt="' +
            attrEsc(p.alt) +
            '" width="72" height="72" loading="lazy" decoding="async"></button>'
          );
        })
        .join("");
      return (
        '<div class="review-photos" role="group" aria-label="' +
        attrEsc(tr("reviews.customerPhotos", null, "Customer photos")) +
        '" data-i18n-aria-label="reviews.customerPhotos">' +
        buttons +
        "</div>"
      );
    }

    function renderReviewCardHtml(r, product, opts) {
      if (!r) return "";
      var isPdp = Boolean(opts && opts.isPdp);
      var full = Math.max(0, Math.min(5, Math.round(r.rating || 0)));
      var stars = "★".repeat(full) + "☆".repeat(5 - full);
      var verified =
        r.orderRef || r.verifiedBuyer === true
          ? '<span class="badge badge-verified" title="Verified Customer">' +
            '<svg class="icon-badge-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l3.09 2.22 3.79-.37 1.83 3.32 3.24 1.98-.79 3.72.79 3.72-3.24 1.98-1.83 3.32-3.79-.37L12 22l-3.09-2.22-3.79.37-1.83-3.32-3.24-1.98.79-3.72-.79-3.72 3.24-1.98 1.83-3.32 3.79.37L12 2z"/><polyline points="9 12 11 14 15 10"/></svg>' +
            " Verified buyer</span>"
          : "";
      var prodLbl =
        !isPdp && product
          ? typeof product.id === "string" && /^[a-z0-9][a-z0-9-]*$/.test(product.id)
            ? '<a class="review-product-link" href="' +
              attrEsc(rootAbsLink("products/" + product.id + ".html")) +
              '">' +
              attrEsc(product.name) +
              "</a>"
            : attrEsc(product.name)
          : "";
      var byline =
        attrEsc(r.name || "A customer") +
        (prodLbl ? " · " + prodLbl : "") +
        (r.date ? " · " + formatReviewDate(r.date) : "") +
        (isPdp && /\(Etsy\)\s*$/i.test(r.name || "") ? " · posted on Etsy" : "");
      return (
        '<div class="quote-card review-card reveal"><div class="review-card-top"><span class="stars" aria-hidden="true">' +
        stars +
        '</span><span class="sr-only" data-i18n-tpl="tpl.reviewRatedSr" data-i18n-vars="' +
        i18nVarsAttr({ value: String(r.rating) }) +
        '">Rated ' +
        attrEsc(r.rating) +
        " out of 5 stars.</span>" +
        verified +
        "</div><p>&ldquo;" +
        attrEsc(r.text || "") +
        "&rdquo;</p>" +
        renderReviewPhotosHtml(r, product) +
        "<footer>" +
        byline +
        "</footer>" +
        (r.ownerReply
          ? '<div class="review-owner-reply"><p class="review-owner-reply-label">Reply from Savanna</p><p>' +
            attrEsc(r.ownerReply) +
            "</p></div>"
          : "") +
        "</div>"
      );
    }

    function reviewDistributionHTML(reviews) {
      var stats = countStars(reviews);
      var counts = stats.counts;
      var total = stats.total;
      if (!total) return "";

      var rows = "";
      var summaryParts = [];
      for (var star = 5; star >= 1; star--) {
        var count = counts[star - 1];
        summaryParts.push(count + " " + star + "-star");
        rows +=
          '<div class="review-dist-row"><span class="review-dist-label">' +
          star +
          '★</span><span class="review-dist-track"><span class="review-dist-fill" style="width:' +
          Math.round((count / total) * 100) +
          '%"></span></span><span class="review-dist-count">' +
          count +
          "</span></div>";
      }

      return (
        '<div class="review-distribution" role="img" aria-label="Rating breakdown out of ' +
        total +
        " " +
        (total === 1 ? "review" : "reviews") +
        ": " +
        attrEsc(summaryParts.join(", ")) +
        '"><div aria-hidden="true">' +
        rows +
        "</div></div>"
      );
    }

    function bindReviewSurface(cfg) {
      var {
        grid,
        reviews,
        productsById,
        chipRow,
        searchInput,
        productSelect,
        sortSelect,
        countBanner,
        emptyState,
        resetBtn
      } = cfg;
      var isPdp = Boolean(cfg.isPdp);

      if (chipRow && !isPdp) {
        var starCounts = countStars(reviews).counts;
        var chipHtml =
          '<button class="filter-pill active" type="button" data-rating="all" aria-pressed="true" data-i18n-tpl="tpl.reviewsAll" data-i18n-vars="' +
          i18nVarsAttr({ count: reviews.length }) +
          '">All ratings (' +
          reviews.length +
          ")</button>";
        for (var star = 5; star >= 1; star--) {
          var starCount = starCounts[star - 1];
          chipHtml +=
            '<button class="filter-pill" type="button" data-rating="' +
            star +
            '" aria-pressed="false"' +
            (starCount === 0 ? ' disabled aria-disabled="true"' : "") +
            ' aria-label="' +
            star +
            " star, " +
            starCount +
            (starCount === 1 ? " review" : " reviews") +
            '">' +
            star +
            "\u2605 (" +
            starCount +
            ")</button>";
        }
        chipRow.innerHTML =
          chipHtml +
          '<button class="filter-pill" type="button" data-photo-filter="true" aria-pressed="false">With photos</button>';
      }

      if (productSelect) {
        var seen = {};
        reviews
          .map(
            (r) =>
              r &&
              r.productId &&
              !seen[r.productId] &&
              (seen[r.productId] = productsById[r.productId])
          )
          .filter(Boolean)
          .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
          .forEach((p) => addProdOpt(productSelect, p));
      }

      var ratingChips = chipRow ? chipRow.querySelectorAll("button[data-rating]") : [];
      var photoBtn = chipRow ? chipRow.querySelector("button[data-photo-filter]") : null;
      var currentRating = "all";
      var currentQuery = "";
      var currentProduct = "all";
      var currentPhotos = false;
      var currentSort = (sortSelect && sortSelect.value) || "newest";

      function updateView() {
        var filtered = filterReviews(reviews, currentQuery, currentRating, productsById, {
          productId: currentProduct,
          photosOnly: currentPhotos,
          sortBy: currentSort
        });

        if (countBanner) {
          var isOne = filtered.length === 1;
          var countText = "Showing " + filtered.length + (isOne ? " review" : " reviews");
          var q = currentQuery.trim();
          var hasRating = currentRating !== "all";
          if (q) countText += ' matching "' + q + '"';
          if (currentProduct !== "all" && productsById[currentProduct]) {
            countText += " for " + productsById[currentProduct].name;
          }
          if (hasRating) countText += " (" + currentRating + "★ only)";
          if (currentPhotos) countText += " with photos";
          var countTplKey =
            q && hasRating
              ? isOne
                ? "tpl.reviewsShowingQueryRatingOne"
                : "tpl.reviewsShowingQueryRating"
              : q
                ? isOne
                  ? "tpl.reviewsShowingQueryOne"
                  : "tpl.reviewsShowingQuery"
                : hasRating
                  ? isOne
                    ? "tpl.reviewsShowingRatingOne"
                    : "tpl.reviewsShowingRating"
                  : isOne
                    ? "tpl.reviewsShowingOne"
                    : "tpl.reviewsShowing";
          var countVars = { count: filtered.length };
          if (q) countVars.query = q;
          if (hasRating) countVars.rating = currentRating;
          setTpl(countBanner, countText, countTplKey, countVars);
        }

        if (filtered.length === 0) {
          grid.innerHTML = "";
          if (emptyState) emptyState.hidden = false;
        } else {
          if (emptyState) emptyState.hidden = true;
          grid.innerHTML = filtered
            .map((r) =>
              renderReviewCardHtml(
                r,
                r.productId && productsById[r.productId],
                isPdp ? { isPdp: 1 } : null
              )
            )
            .join("");
          var tx = typeof window !== "undefined" ? window.YL_TRANSLATOR : null;
          if (tx?.translateTree && tx.getCurrentLanguage() !== "en") {
            tx.translateTree(grid, tx.getCurrentLanguage());
          }
          wireReveal(grid);
        }

        if (!isPdp) {
          var legacyEmpty = byId("siteReviewsEmpty");
          if (legacyEmpty) legacyEmpty.style.display = filtered.length ? "none" : "block";
        }
      }

      if (searchInput)
        searchInput.addEventListener("input", () => {
          currentQuery = searchInput.value;
          updateView();
        });
      if (productSelect)
        productSelect.addEventListener("change", () => {
          currentProduct = productSelect.value || "all";
          updateView();
        });
      if (sortSelect)
        sortSelect.addEventListener("change", () => {
          currentSort = sortSelect.value || "newest";
          updateView();
        });
      Array.from(ratingChips).forEach((btn) => {
        btn.addEventListener("click", () => {
          Array.from(ratingChips).forEach((b) => setPill(b, b === btn));
          currentRating = btn.getAttribute("data-rating") || "all";
          updateView();
        });
      });
      if (photoBtn) {
        photoBtn.addEventListener("click", () => {
          currentPhotos = !currentPhotos;
          setPill(photoBtn, currentPhotos);
          updateView();
        });
      }
      if (resetBtn) {
        resetBtn.addEventListener("click", () => {
          currentQuery = "";
          currentRating = currentProduct = "all";
          currentPhotos = false;
          currentSort = "newest";
          if (searchInput) searchInput.value = "";
          if (productSelect) productSelect.value = "all";
          if (sortSelect) sortSelect.value = "newest";
          Array.from(ratingChips).forEach((b) =>
            setPill(b, (b.getAttribute("data-rating") || "") === "all")
          );
          if (photoBtn) setPill(photoBtn, false);
          updateView();
          focusElementFallback([
            searchInput,
            chipRow && chipRow.querySelector("button"),
            sortSelect
          ]);
        });
      }

      if (!isPdp) updateView();
      if (typeof document !== "undefined" && document.addEventListener) {
        document.addEventListener("yl-language-changed", updateView);
      }
    }

    function initReviewsEngine() {
      var prods = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      var productsById = {};
      prods.forEach((p) => {
        productsById[p.id] = p;
      });

      var allReviews = (window.YL_SITE_REVIEWS || [])
        .slice()
        .sort((a, b) => (b.date || "").localeCompare(a.date || ""));

      var reviewsGrid = byId("reviewsGrid") || byId("siteReviewsList");
      if (reviewsGrid) {
        var distHtml = reviewDistributionHTML(allReviews);
        var distContainer = byId("reviewsDistribution");
        if (distHtml) {
          if (!distContainer) {
            distContainer = document.createElement("div");
            distContainer.id = "reviewsDistribution";
            reviewsGrid.parentNode?.insertBefore(distContainer, reviewsGrid);
          }
          distContainer.innerHTML = distHtml;
        } else if (distContainer) {
          distContainer.innerHTML = "";
        }

        bindReviewSurface({
          grid: reviewsGrid,
          reviews: allReviews,
          productsById,
          chipRow: qs(".review-rating-chips"),
          searchInput: byId("reviewSearchInput"),
          productSelect: byId("reviewProductFilter"),
          sortSelect: byId("reviewSortSelect"),
          countBanner: byId("reviewsCountBanner"),
          emptyState: byId("reviewsEmptyState"),
          resetBtn: byId("reviewsResetBtn")
        });

        var reviewProductSelect = byId("review_product");
        if (reviewProductSelect) prods.forEach((p) => addProdOpt(reviewProductSelect, p));
      }

      var pdpGrid = byId("pdpReviewsGrid");
      if (pdpGrid) {
        var pid = pdpGrid.getAttribute("data-product-id");
        var pdpSection = byId("pdpReviews");
        var pdpReviews = allReviews.filter(
          (r) => r && r.productId === pid && Number(r.rating) >= 1
        );
        if (pdpReviews.length) {
          bindReviewSurface({
            grid: pdpGrid,
            reviews: pdpReviews,
            productsById,
            isPdp: true,
            chipRow: pdpSection && pdpSection.querySelector(".review-rating-chips"),
            sortSelect: byId("pdpReviewSort"),
            countBanner: byId("pdpReviewsCountBanner"),
            emptyState: byId("pdpReviewsEmptyState"),
            resetBtn: byId("pdpReviewsResetBtn")
          });
        }
      }
    }

    return {
      formatReviewDate,
      filterReviews,
      renderReviewPhotosHtml,
      renderReviewCardHtml,
      reviewDistributionHTML,
      initReviewsEngine
    };
  }

  root.YL_REVIEWS_ENGINE = makeReviewsEngine;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeReviewsEngine;
  }
})(typeof window !== "undefined" ? window : globalThis);
