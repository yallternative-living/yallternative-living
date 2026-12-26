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
    var byId = shared.byId;
    var qs = shared.qs;
    var attrEsc = shared.attrEsc;
    var rootAbsLink = shared.rootAbsLink;
    var i18nVarsAttr = shared.i18nVarsAttr;
    var setTpl = shared.setTpl;
    var tr =
      typeof shared.tr === "function"
        ? shared.tr
        : function (key, vars, fallbackEn) {
            var t = typeof window !== "undefined" ? window.YL_T : null;
            if (typeof t !== "function") return fallbackEn;
            var out;
            try {
              out = t(key, vars || {});
            } catch {
              return fallbackEn;
            }
            return typeof out === "string" && out && out !== key ? out : fallbackEn;
          };
    var wireReveal = shared.wireReveal;
    var focusElementFallback = shared.focusElementFallback;
    var MAX_REVIEW_PHOTOS = shared.MAX_REVIEW_PHOTOS || 3;

    function activeDateLocale() {
      try {
        if (
          typeof window !== "undefined" &&
          window.YL_TRANSLATOR &&
          typeof window.YL_TRANSLATOR.getCurrentLanguage === "function"
        ) {
          var lang = window.YL_TRANSLATOR.getCurrentLanguage();
          if (lang === "es") return "es-ES";
        }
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

      var out = reviews.filter(function (r) {
        if (!r) return false;
        if (rTarget !== null && Math.round(r.rating) !== rTarget) return false;
        if (prodFilter && r.productId !== prodFilter) return false;
        if (photosOnly && !hasReviewPhotos(r)) return false;
        if (q) {
          var textMatch = (r.text || "").toLowerCase().indexOf(q) !== -1;
          var nameMatch = (r.name || "").toLowerCase().indexOf(q) !== -1;
          var product = r.productId && productsById[r.productId];
          var prodNameMatch = product && (product.name || "").toLowerCase().indexOf(q) !== -1;
          var prodCatMatch = product && (product.category || "").toLowerCase().indexOf(q) !== -1;
          if (!textMatch && !nameMatch && !prodNameMatch && !prodCatMatch) return false;
        }
        return true;
      });

      var sortBy = o.sortBy || "newest";
      if (sortBy === "highest" || sortBy === "lowest" || sortBy === "photos" || o.sortBy) {
        out = out.slice().sort(function (a, b) {
          if (sortBy === "highest") {
            var hd = (Number(b.rating) || 0) - (Number(a.rating) || 0);
            if (hd) return hd;
          } else if (sortBy === "lowest") {
            var ld = (Number(a.rating) || 0) - (Number(b.rating) || 0);
            if (ld) return ld;
          } else if (sortBy === "photos") {
            var pd = (hasReviewPhotos(b) ? 1 : 0) - (hasReviewPhotos(a) ? 1 : 0);
            if (pd) return pd;
          }
          return String(b.date || "").localeCompare(String(a.date || ""));
        });
      }
      return out;
    }

    function normalizeReviewPhotos(photos, reviewerName, productName) {
      if (!Array.isArray(photos) || !photos.length) return [];
      var raw = [];
      for (var i = 0; i < photos.length && raw.length < MAX_REVIEW_PHOTOS; i++) {
        var item = photos[i];
        var rawSrc =
          typeof item === "string"
            ? item.trim()
            : item && typeof item === "object"
              ? String(item.photo || item.src || item.image || "").trim()
              : "";
        if (!rawSrc) continue;
        var src = /^assets\//i.test(rawSrc) ? "/" + rawSrc : rawSrc;
        if (!(/^\/(?!\/)/.test(src) || /^https?:\/\//i.test(src))) continue;
        var customAlt =
          item && typeof item === "object" && typeof item.alt === "string" ? item.alt.trim() : "";
        raw.push({ src: src, customAlt: customAlt });
      }
      var total = raw.length;
      var who = String(reviewerName || tr("reviews.aCustomer", null, "a customer")).trim();
      var prod = String(productName || "").trim();
      return raw.map(function (entry, idx) {
        var fallbackEn =
          "Customer photo by " +
          who +
          (prod ? " of " + prod : "") +
          (total > 1 ? " (" + (idx + 1) + " of " + total + ")" : "");
        var altKey = prod
          ? total > 1
            ? "tpl.reviewPhotoAltProdMulti"
            : "tpl.reviewPhotoAltProd"
          : total > 1
            ? "tpl.reviewPhotoAltMulti"
            : "tpl.reviewPhotoAlt";
        var fallbackAlt = tr(
          altKey,
          { who: who, product: prod, index: idx + 1, total: total },
          fallbackEn
        );
        return { src: entry.src, alt: entry.customAlt || fallbackAlt };
      });
    }

    function renderReviewPhotosHtml(r, product) {
      var photos = normalizeReviewPhotos(r && r.photos, r && r.name, product && product.name);
      if (!photos.length) return "";
      var total = photos.length;
      var buttons = photos
        .map(function (photo, idx) {
          var labelEn =
            "View customer photo" +
            (total > 1 ? " " + (idx + 1) + " of " + total : "") +
            ": " +
            photo.alt;
          var label = tr(
            total > 1 ? "tpl.reviewViewPhotoMulti" : "tpl.reviewViewPhoto",
            { index: idx + 1, total: total, alt: photo.alt },
            labelEn
          );
          return (
            '<button type="button" class="review-photo-btn" data-photo-src="' +
            attrEsc(photo.src) +
            '" data-photo-index="' +
            idx +
            '" aria-label="' +
            attrEsc(label) +
            '"><img src="' +
            attrEsc(photo.src) +
            '" alt="' +
            attrEsc(photo.alt) +
            '" width="72" height="72" loading="lazy" decoding="async"></button>'
          );
        })
        .join("");
      var groupLabel = tr("reviews.customerPhotos", null, "Customer photos");
      return (
        '<div class="review-photos" role="group" aria-label="' +
        attrEsc(groupLabel) +
        '" data-i18n-aria-label="reviews.customerPhotos">' +
        buttons +
        "</div>"
      );
    }

    function renderReviewCardHtml(r, product, opts) {
      if (!r) return "";
      var isPdp = Boolean(opts && opts.isPdp);
      var full = Math.max(0, Math.min(5, Math.round(r.rating || 0)));
      var stars = "";
      for (var i = 0; i < 5; i++) stars += i < full ? "★" : "☆";

      var isVerified = Boolean(r.orderRef) || r.verifiedBuyer === true;
      var verifiedBadgeHtml = isVerified
        ? '<span class="badge badge-verified" title="Verified Customer">' +
          '<svg class="icon-badge-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l3.09 2.22 3.79-.37 1.83 3.32 3.24 1.98-.79 3.72.79 3.72-3.24 1.98-1.83 3.32-3.79-.37L12 22l-3.09-2.22-3.79.37-1.83-3.32-3.24-1.98.79-3.72-.79-3.72 3.24-1.98 1.83-3.32 3.79.37L12 2z"/><polyline points="9 12 11 14 15 10"/></svg>' +
          " Verified buyer</span>"
        : "";

      var productLabel = "";
      if (!isPdp && product) {
        productLabel =
          typeof product.id === "string" && /^[a-z0-9][a-z0-9-]*$/.test(product.id)
            ? '<a class="review-product-link" href="' +
              attrEsc(rootAbsLink("products/" + product.id + ".html")) +
              '">' +
              attrEsc(product.name) +
              "</a>"
            : attrEsc(product.name);
      }
      var fromEtsy = isPdp && /\(Etsy\)\s*$/i.test(r.name || "");
      var byline =
        attrEsc(r.name || "A customer") +
        (productLabel ? " · " + productLabel : "") +
        (r.date ? " · " + formatReviewDate(r.date) : "") +
        (fromEtsy ? " · posted on Etsy" : "");

      var photosHtml = renderReviewPhotosHtml(r, product);

      var ownerReplyHtml = r.ownerReply
        ? '<div class="review-owner-reply"><p class="review-owner-reply-label">Reply from Savanna</p><p>' +
          attrEsc(r.ownerReply) +
          "</p></div>"
        : "";

      return (
        '<div class="quote-card review-card reveal">' +
        '<div class="review-card-top">' +
        '<span class="stars" aria-hidden="true">' +
        stars +
        "</span>" +
        '<span class="sr-only" data-i18n-tpl="tpl.reviewRatedSr" data-i18n-vars="' +
        i18nVarsAttr({ value: String(r.rating) }) +
        '">Rated ' +
        attrEsc(r.rating) +
        " out of 5 stars.</span>" +
        verifiedBadgeHtml +
        "</div>" +
        "<p>&ldquo;" +
        attrEsc(r.text || "") +
        "&rdquo;</p>" +
        photosHtml +
        "<footer>" +
        byline +
        "</footer>" +
        ownerReplyHtml +
        "</div>"
      );
    }

    function reviewDistributionHTML(reviews) {
      var list = Array.isArray(reviews) ? reviews : [];
      var counts = [0, 0, 0, 0, 0];
      var total = 0;
      list.forEach(function (r) {
        var v = Math.round((r && r.rating) || 0);
        if (v >= 1 && v <= 5) {
          counts[v - 1]++;
          total++;
        }
      });
      if (!total) return "";

      var rows = "";
      var summaryParts = [];
      for (var star = 5; star >= 1; star--) {
        var count = counts[star - 1];
        var pct = Math.round((count / total) * 100);
        summaryParts.push(count + " " + star + "-star");
        rows +=
          '<div class="review-dist-row">' +
          '<span class="review-dist-label">' +
          star +
          "★</span>" +
          '<span class="review-dist-track"><span class="review-dist-fill" style="width:' +
          pct +
          '%"></span></span>' +
          '<span class="review-dist-count">' +
          count +
          "</span>" +
          "</div>";
      }

      return (
        '<div class="review-distribution" role="img" aria-label="Rating breakdown out of ' +
        total +
        " " +
        (total === 1 ? "review" : "reviews") +
        ": " +
        attrEsc(summaryParts.join(", ")) +
        '">' +
        '<div aria-hidden="true">' +
        rows +
        "</div>" +
        "</div>"
      );
    }

    function bindReviewSurface(cfg) {
      var grid = cfg.grid;
      var reviews = cfg.reviews;
      var productsById = cfg.productsById;
      var isPdp = Boolean(cfg.isPdp);
      var chipRow = cfg.chipRow;
      var searchInput = cfg.searchInput;
      var productSelect = cfg.productSelect;
      var sortSelect = cfg.sortSelect;
      var countBanner = cfg.countBanner;
      var emptyState = cfg.emptyState;
      var resetBtn = cfg.resetBtn;

      if (chipRow && !isPdp) {
        var starCounts = [0, 0, 0, 0, 0];
        reviews.forEach(function (r) {
          var v = Math.round((r && r.rating) || 0);
          if (v >= 1 && v <= 5) starCounts[v - 1]++;
        });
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
        chipHtml +=
          '<button class="filter-pill" type="button" data-photo-filter="true" aria-pressed="false">With photos</button>';
        chipRow.innerHTML = chipHtml;
      }

      if (productSelect) {
        var seen = {};
        var prodList = [];
        reviews.forEach(function (r) {
          if (r && r.productId && !seen[r.productId] && productsById[r.productId]) {
            seen[r.productId] = true;
            prodList.push(productsById[r.productId]);
          }
        });
        prodList.sort(function (a, b) {
          return String(a.name || "").localeCompare(String(b.name || ""));
        });
        prodList.forEach(function (p) {
          var opt = document.createElement("option");
          opt.value = p.id;
          opt.textContent = p.name;
          productSelect.appendChild(opt);
        });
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
            .map(function (r) {
              var product = r.productId && productsById[r.productId];
              return renderReviewCardHtml(r, product, isPdp ? { isPdp: true } : null);
            })
            .join("");
          var tx = typeof window !== "undefined" ? window.YL_TRANSLATOR : null;
          if (tx && typeof tx.translateTree === "function" && tx.getCurrentLanguage() !== "en") {
            tx.translateTree(grid, tx.getCurrentLanguage());
          }
          wireReveal(grid);
        }

        if (!isPdp) {
          var legacyEmpty = byId("siteReviewsEmpty");
          if (legacyEmpty) legacyEmpty.style.display = filtered.length ? "none" : "block";
        }
      }

      if (searchInput) {
        searchInput.addEventListener("input", function () {
          currentQuery = searchInput.value;
          updateView();
        });
      }
      if (productSelect) {
        productSelect.addEventListener("change", function () {
          currentProduct = productSelect.value || "all";
          updateView();
        });
      }
      if (sortSelect) {
        sortSelect.addEventListener("change", function () {
          currentSort = sortSelect.value || "newest";
          updateView();
        });
      }
      if (ratingChips && ratingChips.length) {
        Array.prototype.forEach.call(ratingChips, function (btn) {
          btn.addEventListener("click", function () {
            Array.prototype.forEach.call(ratingChips, function (b) {
              b.classList.remove("active");
              b.setAttribute("aria-pressed", "false");
            });
            btn.classList.add("active");
            btn.setAttribute("aria-pressed", "true");
            currentRating = btn.getAttribute("data-rating") || "all";
            updateView();
          });
        });
      }
      if (photoBtn) {
        photoBtn.addEventListener("click", function () {
          currentPhotos = !currentPhotos;
          photoBtn.classList.toggle("active", currentPhotos);
          photoBtn.setAttribute("aria-pressed", currentPhotos ? "true" : "false");
          updateView();
        });
      }
      if (resetBtn) {
        resetBtn.addEventListener("click", function () {
          currentQuery = "";
          currentRating = "all";
          currentProduct = "all";
          currentPhotos = false;
          currentSort = "newest";
          if (searchInput) searchInput.value = "";
          if (productSelect) productSelect.value = "all";
          if (sortSelect) sortSelect.value = "newest";
          if (ratingChips && ratingChips.length) {
            Array.prototype.forEach.call(ratingChips, function (b) {
              var isAll = (b.getAttribute("data-rating") || "") === "all";
              b.classList.toggle("active", isAll);
              b.setAttribute("aria-pressed", isAll ? "true" : "false");
            });
          }
          if (photoBtn) {
            photoBtn.classList.remove("active");
            photoBtn.setAttribute("aria-pressed", "false");
          }
          updateView();
          focusElementFallback([
            searchInput,
            chipRow && chipRow.querySelector("button"),
            sortSelect
          ]);
        });
      }

      if (!isPdp) updateView();
      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("yl-language-changed", function () {
          updateView();
        });
      }
    }

    function initReviewsEngine() {
      var productsById = {};
      ((window.YL_PRODUCTS && window.YL_PRODUCTS.products) || []).forEach(function (p) {
        productsById[p.id] = p;
      });

      var allReviews = (window.YL_SITE_REVIEWS || []).slice().sort(function (a, b) {
        return (b.date || "").localeCompare(a.date || "");
      });

      var reviewsGrid = byId("reviewsGrid") || byId("siteReviewsList");
      if (reviewsGrid) {
        var distHtml = reviewDistributionHTML(allReviews);
        var distContainer = byId("reviewsDistribution");
        if (distHtml) {
          if (!distContainer) {
            distContainer = document.createElement("div");
            distContainer.id = "reviewsDistribution";
            if (reviewsGrid.parentNode) {
              reviewsGrid.parentNode.insertBefore(distContainer, reviewsGrid);
            }
          }
          distContainer.innerHTML = distHtml;
        } else if (distContainer) {
          distContainer.innerHTML = "";
        }

        bindReviewSurface({
          grid: reviewsGrid,
          reviews: allReviews,
          productsById: productsById,
          chipRow: qs(".review-rating-chips"),
          searchInput: byId("reviewSearchInput"),
          productSelect: byId("reviewProductFilter"),
          sortSelect: byId("reviewSortSelect"),
          countBanner: byId("reviewsCountBanner"),
          emptyState: byId("reviewsEmptyState"),
          resetBtn: byId("reviewsResetBtn")
        });

        var reviewProductSelect = byId("review_product");
        if (reviewProductSelect && window.YL_PRODUCTS && window.YL_PRODUCTS.products) {
          window.YL_PRODUCTS.products.forEach(function (p) {
            var opt = document.createElement("option");
            opt.value = p.id;
            opt.textContent = p.name;
            reviewProductSelect.appendChild(opt);
          });
        }
      }

      var pdpGrid = byId("pdpReviewsGrid");
      if (pdpGrid) {
        var pid = pdpGrid.getAttribute("data-product-id");
        var pdpSection = byId("pdpReviews");
        var pdpReviews = allReviews.filter(function (r) {
          return r && r.productId === pid && Number(r.rating) >= 1;
        });
        if (pdpReviews.length) {
          bindReviewSurface({
            grid: pdpGrid,
            reviews: pdpReviews,
            productsById: productsById,
            isPdp: true,
            chipRow: pdpSection ? pdpSection.querySelector(".review-rating-chips") : null,
            sortSelect: byId("pdpReviewSort"),
            countBanner: byId("pdpReviewsCountBanner"),
            emptyState: byId("pdpReviewsEmptyState"),
            resetBtn: byId("pdpReviewsResetBtn")
          });
        }
      }
    }

    return {
      formatReviewDate: formatReviewDate,
      filterReviews: filterReviews,
      renderReviewPhotosHtml: renderReviewPhotosHtml,
      renderReviewCardHtml: renderReviewCardHtml,
      reviewDistributionHTML: reviewDistributionHTML,
      initReviewsEngine: initReviewsEngine
    };
  }

  root.YL_REVIEWS_ENGINE = makeReviewsEngine;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeReviewsEngine;
  }
})(typeof window !== "undefined" ? window : globalThis);
