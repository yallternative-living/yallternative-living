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
      shared.tr ||
      ((key, vars, fallbackEn) => {
        try {
          var out = window?.YL_T?.(key, vars || {});
          return typeof out === "string" && out && out !== key ? out : fallbackEn;
        } catch {
          return fallbackEn;
        }
      });
    var MAX_REVIEW_PHOTOS = shared.MAX_REVIEW_PHOTOS || 3;

    var countStars = (list) => {
      var counts = [0, 0, 0, 0, 0];
      var total = 0;
      for (var r of Array.isArray(list) ? list : []) {
        var v = Math.round(r?.rating || 0);
        if (v >= 1 && v <= 5) {
          counts[v - 1]++;
          total++;
        }
      }
      return { counts, total };
    };

    var setPill = (el, on) => {
      if (!el) return;
      el.classList.toggle("active", on);
      el.setAttribute("aria-pressed", on ? "true" : "false");
    };

    var addProdOpt = (sel, p) => {
      var opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name;
      sel.appendChild(opt);
    };

    var q1 = (el, sel) => el?.querySelector?.(sel);
    var qsa = (el, sel) => Array.from(el?.querySelectorAll?.(sel) || []);

    var MONTHS = "JanFebMarAprMayJunJulAugSepOctNovDec";
    var cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    var byDate = (a, b) => cmp(String(b.date || ""), String(a.date || ""));
    var low = (s) => String(s || "").toLowerCase();
    var revWord = (n) => (n === 1 ? " review" : " reviews");

    function formatReviewDate(iso) {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
      if (!m) return "";
      var y = +m[1];
      var mo = +m[2];
      var day = +m[3];
      var max = mo - 2 ? 30 + ((mo + (mo > 7)) & 1) : y % 4 || (!(y % 100) && y % 400) ? 28 : 29;
      return mo >= 1 && mo <= 12 && day >= 1 && day <= max
        ? MONTHS.slice(mo * 3 - 3, mo * 3) + " " + m[1]
        : "";
    }

    function hasReviewPhotos(r) {
      return normalizeReviewPhotos(r && r.photos).length > 0;
    }

    function filterReviews(reviews, query, rating, productsById, opts) {
      if (!Array.isArray(reviews)) return [];
      var q = low(query).trim();
      var rTarget = rating && rating !== "all" ? +rating : null;
      var { productId, photosOnly, sortBy } = opts || {};
      var prodFilter = productId && productId !== "all" ? productId : null;
      productsById = productsById || {};

      var out = reviews.filter((r) => {
        if (!r) return false;
        if (rTarget !== null && Math.round(r.rating) !== rTarget) return false;
        if (prodFilter && r.productId !== prodFilter) return false;
        if (photosOnly && !hasReviewPhotos(r)) return false;
        if (q) {
          var product = r.productId && productsById[r.productId];
          if (![r.text, r.name, product?.name, product?.category].some((s) => low(s).includes(q))) {
            return false;
          }
        }
        return true;
      });

      if (sortBy) {
        out.sort((a, b) => {
          var d =
            sortBy === "highest"
              ? (+b.rating || 0) - (+a.rating || 0)
              : sortBy === "lowest"
                ? (+a.rating || 0) - (+b.rating || 0)
                : sortBy === "photos"
                  ? hasReviewPhotos(b) - hasReviewPhotos(a)
                  : 0;
          return d || byDate(a, b);
        });
      }
      return out;
    }

    function normalizeReviewPhotos(photos, reviewerName, productName) {
      if (!Array.isArray(photos) || !photos.length) return [];
      var raw = [];
      for (var it of photos) {
        if (raw.length >= MAX_REVIEW_PHOTOS) break;
        var s = (typeof it === "string" ? it : it?.photo || it?.src || it?.image || "").trim();
        if (!s) continue;
        if (/^assets\//i.test(s)) s = "/" + s;
        if (!/^(\/(?!\/)|https?:\/\/)/i.test(s)) continue;
        raw.push({ s, a: it?.alt?.trim?.() || "" });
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
      var photos = normalizeReviewPhotos(r?.photos, r?.name, product?.name);
      var n = photos.length;
      if (!n) return "";
      var buttons = photos
        .map((p, i) => {
          var lbl = tr(
            n > 1 ? "tpl.reviewViewPhotoMulti" : "tpl.reviewViewPhoto",
            { index: i + 1, total: n, alt: p.alt },
            "View customer photo" + (n > 1 ? " " + (i + 1) + " of " + n : "") + ": " + p.alt
          );
          var src = attrEsc(p.src);
          return (
            '<button type="button" class="review-photo-btn" data-photo-src="' +
            src +
            '" data-photo-index="' +
            i +
            '" aria-label="' +
            attrEsc(lbl) +
            '"><img src="' +
            src +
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
      var isPdp = !!opts?.isPdp;
      var full = Math.max(0, Math.min(5, Math.round(r.rating || 0)));
      var stars = "★".repeat(full) + "☆".repeat(5 - full);
      var verified =
        r.orderRef || r.verifiedBuyer === true
          ? '<span class="badge badge-verified" title="Verified Customer">' +
            '<svg class="icon-badge-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l3.09 2.22 3.79-.37 1.83 3.32 3.24 1.98-.79 3.72.79 3.72-3.24 1.98-1.83 3.32-3.79-.37L12 22l-3.09-2.22-3.79.37-1.83-3.32-3.24-1.98.79-3.72-.79-3.72 3.24-1.98 1.83-3.32 3.79.37L12 2z"/><polyline points="9 12 11 14 15 10"/></svg>' +
            " Verified buyer</span>"
          : "";
      var pName = product && attrEsc(product.name);
      var prodLbl =
        !isPdp && product
          ? typeof product.id === "string" && /^[a-z0-9][a-z0-9-]*$/.test(product.id)
            ? '<a class="review-product-link" href="' +
              attrEsc(rootAbsLink("products/" + product.id + ".html")) +
              '">' +
              pName +
              "</a>"
            : pName
          : "";
      var byline = [
        attrEsc(r.name || "A customer"),
        prodLbl,
        r.date && formatReviewDate(r.date),
        isPdp && /\(Etsy\)\s*$/i.test(r.name || "") && "posted on Etsy"
      ]
        .filter(Boolean)
        .join(" · ");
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
      var { counts, total } = countStars(reviews);
      if (!total) return "";

      var rows = "";
      var summaryParts = [];
      for (var star = 5; star; star--) {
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
        revWord(total) +
        ": " +
        attrEsc(summaryParts.join(", ")) +
        '"><div aria-hidden="true">' +
        rows +
        "</div></div>"
      );
    }

    function bindReviewSurface(
      grid,
      reviews,
      productsById,
      isPdp,
      chipRow,
      searchInput,
      productSelect,
      sortSelect
    ) {
      var pfx = isPdp ? "pdpReviews" : "reviews";
      var countBanner = byId(pfx + "CountBanner");
      var emptyState = byId(pfx + "EmptyState");
      var resetBtn = byId(pfx + "ResetBtn");
      var photoCount = reviews.filter(hasReviewPhotos).length;
      if (chipRow && !isPdp) {
        var starCounts = countStars(reviews).counts;
        var chip = (attr, lbl, txt, n) =>
          '<button class="filter-pill" type="button" ' +
          attr +
          ' aria-pressed="false"' +
          (n ? "" : ' disabled aria-disabled="true"') +
          ' aria-label="' +
          lbl +
          ", " +
          n +
          revWord(n) +
          '">' +
          txt +
          " (" +
          n +
          ")</button>";
        var chipHtml =
          '<button class="filter-pill active" type="button" data-rating="all" aria-pressed="true" data-i18n-tpl="tpl.reviewsAll" data-i18n-vars="' +
          i18nVarsAttr({ count: reviews.length }) +
          '">All ratings (' +
          reviews.length +
          ")</button>";
        for (var star = 5; star; star--) {
          chipHtml += chip(
            'data-rating="' + star + '"',
            star + " star",
            star + "\u2605",
            starCounts[star - 1]
          );
        }
        chipRow.innerHTML =
          chipHtml + chip('data-photo-filter="true"', "With photos", "With photos", photoCount);
      }

      if (productSelect) {
        var seen = {};
        reviews
          .map((r) => {
            var id = r?.productId;
            return id && !seen[id] && (seen[id] = productsById[id]);
          })
          .filter(Boolean)
          .sort((a, b) => cmp(low(a.name), low(b.name)))
          .forEach((p) => addProdOpt(productSelect, p));
      }

      var ratingChips = qsa(chipRow, "button[data-rating]");
      var photoBtn = q1(chipRow, "button[data-photo-filter]");
      var photoOpt = q1(sortSelect, 'option[value="photos"]');
      if (photoOpt) {
        photoOpt.disabled = !photoCount;
        if (!photoCount && sortSelect.value === "photos") sortSelect.value = "newest";
      }
      var on = (el, ev, fn) => el?.addEventListener?.(ev, fn);
      var currentRating = "all";
      var currentQuery = searchInput?.value || "";
      var currentProduct = productSelect?.value || "all";
      var currentPhotos = false;
      var currentSort = sortSelect?.value || "newest";

      function updateView(isInit) {
        var hydrate =
          isInit === true &&
          !currentQuery &&
          currentRating === "all" &&
          currentProduct === "all" &&
          !currentPhotos &&
          currentSort === "newest" &&
          reviews.length > 0 &&
          qsa(grid, ".review-card").filter((el) => el.parentNode === grid).length ===
            reviews.length;
        var filtered = hydrate
          ? reviews
          : filterReviews(reviews, currentQuery, currentRating, productsById, {
              productId: currentProduct,
              photosOnly: currentPhotos,
              sortBy: currentSort
            });

        if (countBanner) {
          var n = filtered.length;
          var q = currentQuery.trim();
          var hasRating = currentRating !== "all";
          var countText =
            "Showing " +
            n +
            revWord(n) +
            (q ? ' matching "' + q + '"' : "") +
            (currentProduct !== "all" && productsById[currentProduct]
              ? " for " + productsById[currentProduct].name
              : "") +
            (hasRating ? " (" + currentRating + "★ only)" : "") +
            (currentPhotos ? " with photos" : "");
          var countVars = { count: n };
          if (q) countVars.query = q;
          if (hasRating) countVars.rating = currentRating;
          var isOne = n === 1;
          setTpl(
            countBanner,
            countText,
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
                    : "tpl.reviewsShowing",
            countVars
          );
        }

        if (filtered.length === 0) {
          grid.innerHTML = "";
          if (emptyState) emptyState.hidden = false;
        } else {
          if (emptyState) emptyState.hidden = true;
          if (!hydrate) {
            grid.innerHTML = filtered
              .map((r) =>
                renderReviewCardHtml(
                  r,
                  r.productId && productsById[r.productId],
                  isPdp ? { isPdp: 1 } : null
                )
              )
              .join("");
          }
          var tx = window?.YL_TRANSLATOR;
          var lang = tx?.getCurrentLanguage?.();
          if (tx?.translateTree && lang !== "en") tx.translateTree(grid, lang);
          wireReveal(grid);
        }

        if (!isPdp) {
          var legacyEmpty = byId("siteReviewsEmpty");
          if (legacyEmpty) legacyEmpty.style.display = filtered.length ? "none" : "block";
        }
      }

      on(searchInput, "input", () => {
        currentQuery = searchInput.value;
        updateView();
      });
      on(productSelect, "change", () => {
        currentProduct = productSelect.value || "all";
        updateView();
      });
      on(sortSelect, "change", () => {
        currentSort = sortSelect.value || "newest";
        updateView();
      });
      ratingChips.forEach((btn) =>
        on(btn, "click", () => {
          ratingChips.forEach((b) => setPill(b, b === btn));
          currentRating = btn.getAttribute("data-rating") || "all";
          updateView();
        })
      );
      on(photoBtn, "click", () => {
        if (!photoCount) return;
        setPill(photoBtn, (currentPhotos = !currentPhotos));
        updateView();
      });
      on(resetBtn, "click", () => {
        currentQuery = "";
        currentRating = currentProduct = "all";
        currentPhotos = false;
        currentSort = "newest";
        if (searchInput) searchInput.value = "";
        if (productSelect) productSelect.value = "all";
        if (sortSelect) sortSelect.value = "newest";
        ratingChips.forEach((b) => setPill(b, b.getAttribute("data-rating") === "all"));
        setPill(photoBtn, false);
        updateView();
        focusElementFallback([searchInput, ratingChips[0], sortSelect]);
      });

      if (!isPdp) updateView(true);
      on(typeof document !== "undefined" ? document : null, "yl-language-changed", () =>
        updateView()
      );
    }

    function initReviewsEngine() {
      var prods = window.YL_PRODUCTS?.products || [];
      var productsById = {};
      for (var p of prods) productsById[p.id] = p;

      var allReviews = (window.YL_SITE_REVIEWS || []).slice().sort(byDate);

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
          var distLabel = q1(distContainer, ".review-distribution")?.getAttribute?.("aria-label");
          if (!distLabel || !distHtml.includes(distLabel)) {
            distContainer.innerHTML = distHtml;
          }
        } else if (distContainer) {
          distContainer.innerHTML = "";
        }

        bindReviewSurface(
          reviewsGrid,
          allReviews,
          productsById,
          0,
          qs(".review-rating-chips"),
          byId("reviewSearchInput"),
          byId("reviewProductFilter"),
          byId("reviewSortSelect")
        );

        var reviewProductSelect = byId("review_product");
        if (reviewProductSelect) prods.forEach((p) => addProdOpt(reviewProductSelect, p));
      }

      var pdpGrid = byId("pdpReviewsGrid");
      if (pdpGrid) {
        var pid = pdpGrid.getAttribute("data-product-id");
        var pdpReviews = allReviews.filter((r) => r?.productId === pid && +r.rating >= 1);
        if (pdpReviews.length) {
          bindReviewSurface(
            pdpGrid,
            pdpReviews,
            productsById,
            1,
            q1(byId("pdpReviews"), ".review-rating-chips"),
            null,
            null,
            byId("pdpReviewSort")
          );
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
