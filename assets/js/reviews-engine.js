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
((root) => {
  "use strict";

  var makeReviewsEngine = (S) => {
    var { byId, qs, attrEsc, rootAbsLink, i18nVarsAttr, setTpl, wireReveal, focusElementFallback } =
      S;
    var tr = S.tr || ((k, v, f) => f);
    var MAX_REVIEW_PHOTOS = S.MAX_REVIEW_PHOTOS || 3;
    var getLang = () => window?.YL_TRANSLATOR?.getCurrentLanguage?.() || "en";
    var aCustomer = () => tr("reviews.aCustomer", 0, "a customer");
    var attr = (el, k, v) => (v === undefined ? el?.getAttribute?.(k) : el?.setAttribute?.(k, v));

    var countStars = (list) => {
      var counts = [0, 0, 0, 0, 0],
        total = 0;
      for (var r of list || []) {
        var v = Math.round(r?.rating || 0);
        if (v >= 1 && v <= 5) {
          counts[v - 1]++;
          total++;
        }
      }
      return { counts, total };
    };

    var setPill = (el, on) =>
      el && (el.classList.toggle("active", on), attr(el, "aria-pressed", "" + !!on));

    var addProdOpt = (sel, p) => {
      var opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name;
      sel.appendChild(opt);
    };

    var qsa = (el, sel) => [...(el?.querySelectorAll?.(sel) || [])];

    var MONTHS = "JanFebMarAprMayJunJulAugSepOctNovDec";
    var cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    var low = (s) => String(s || "").toLowerCase();
    var revWord = (n) => (n === 1 ? " review" : " reviews");
    var withPhotos = () => tr("reviews.withPhotos", 0, "With photos");

    var formatReviewDate = (iso) => {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
      if (!m) return "";
      var y = +m[1];
      var mo = +m[2];
      var day = +m[3];
      var max = mo - 2 ? 30 + ((mo + (mo > 7)) & 1) : y % 4 || (!(y % 100) && y % 400) ? 28 : 29;
      if (!mo || mo > 12 || !day || day > max) return "";
      var lang = getLang();
      try {
        if (lang !== "en") {
          return new Intl.DateTimeFormat(lang, {
            month: "short",
            year: "numeric",
            timeZone: "UTC"
          }).format(Date.UTC(y, mo - 1, day));
        }
      } catch {
        // Fall back to English abbreviation below.
      }
      return MONTHS.slice(mo * 3 - 3, mo * 3) + " " + m[1];
    };

    var normalizeReviewPhotos = (photos, reviewerName, productName) => {
      if (!Array.isArray(photos) || !photos.length) return [];
      var raw = [];
      for (var it of photos) {
        if (raw.length >= MAX_REVIEW_PHOTOS) break;
        var ps = (typeof it === "string" ? it : it?.photo || it?.src || it?.image || "")
          .trim()
          .replace(/^assets\//i, "/assets/");
        /^(\/(?!\/)|https?:\/\/)/i.test(ps) && raw.push({ s: ps, a: it?.alt?.trim?.() || "" });
      }
      var n = raw.length;
      var who = String(reviewerName || aCustomer()).trim();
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
    };

    var hasReviewPhotos = (r) => {
      return normalizeReviewPhotos(r?.photos).length > 0;
    };

    var filterReviews = (reviews, query, rating, productsById, opts) => {
      if (!Array.isArray(reviews)) return [];
      var q = low(query).trim();
      var rTarget = rating !== "all" && +rating;
      var { productId, photosOnly, sortBy } = opts || {};
      var prodFilter = productId !== "all" && productId;

      var out = reviews.filter((r) => {
        if (!r) return false;
        if (rTarget && Math.round(r.rating) !== rTarget) return false;
        if (prodFilter && r.productId !== prodFilter) return false;
        if (photosOnly && !hasReviewPhotos(r)) return false;
        if (q) {
          var p = productsById?.[r.productId];
          if (![r.text, r.name, p?.name, p?.category].some((s) => low(s).includes(q))) return false;
        }
        return true;
      });

      if (sortBy) {
        out.sort((a, b) => {
          return (
            (sortBy === "highest"
              ? (+b.rating || 0) - (+a.rating || 0)
              : sortBy === "lowest"
                ? (+a.rating || 0) - (+b.rating || 0)
                : sortBy === "photos"
                  ? hasReviewPhotos(b) - hasReviewPhotos(a)
                  : 0) || cmp(b.date || "", a.date || "")
          );
        });
      }
      return out;
    };

    var renderReviewPhotosHtml = (r, product) => {
      var photos = normalizeReviewPhotos(r?.photos, r?.name, product?.name);
      var n = photos.length;
      if (!n) return "";
      var buttons = photos
        .map((p, i) => {
          var src = attrEsc(p.src),
            lbl = tr(
              n > 1 ? "tpl.reviewViewPhotoMulti" : "tpl.reviewViewPhoto",
              { index: i + 1, total: n, alt: p.alt },
              "View customer photo" + (n > 1 ? " " + (i + 1) + " of " + n : "") + ": " + p.alt
            );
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
        attrEsc(tr("reviews.customerPhotos", 0, "Customer photos")) +
        '" data-i18n-aria-label="reviews.customerPhotos">' +
        buttons +
        "</div>"
      );
    };

    var renderReviewCardHtml = (r, product, opts) => {
      if (!r) return "";
      var isPdp = !!opts?.isPdp;
      var full = Math.max(0, Math.min(5, Math.round(r.rating || 0)));
      var stars = "★".repeat(full) + "☆".repeat(5 - full);
      var verified =
        r.orderRef || r.verifiedBuyer === true
          ? '<span class="badge badge-verified" title="Verified Customer"><svg class="icon-badge-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="9 12 11 14 15 10"/></svg> Verified buyer</span>'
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
      var fa = aCustomer(),
        byline = [
          attrEsc(r.name || fa[0].toUpperCase() + fa.slice(1)),
          prodLbl,
          r.date && formatReviewDate(r.date),
          isPdp &&
            /\(Etsy\)\s*$/i.test(r.name || "") &&
            attrEsc(tr("reviews.postedOnEtsy", 0, "posted on Etsy"))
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
    };

    var reviewDistributionHTML = (reviews) => {
      var { counts, total } = countStars(reviews);
      if (!total) return "";

      var rows = "";
      var summaryParts = [];
      for (var star = 5; star >= 1; star--) {
        var count = counts[star - 1];
        summaryParts.push(tr("tpl.reviewDistStar", { count, star }, count + " " + star + "-star"));
        rows +=
          '<div class="review-dist-row"><span class="review-dist-label">' +
          star +
          '★</span><span class="review-dist-track"><span class="review-dist-fill" style="width:' +
          Math.round((count / total) * 100) +
          '%"></span></span><span class="review-dist-count">' +
          count +
          "</span></div>";
      }

      var distParts = summaryParts.join(", ");
      var distAria = tr(
        total === 1 ? "tpl.reviewDistLabelOne" : "tpl.reviewDistLabel",
        { total, parts: distParts },
        "Rating breakdown out of " + total + revWord(total) + ": " + distParts
      );
      return (
        '<div class="review-distribution" role="img" aria-label="' +
        attrEsc(distAria) +
        '"><div aria-hidden="true">' +
        rows +
        "</div></div>"
      );
    };

    var bindReviewSurface = (grid, reviews, productsById, isPdp) => {
      var q = (el, sel) => el?.querySelector?.(sel),
        pfx = isPdp ? "pdpReviews" : "reviews",
        chipRow = qs((isPdp ? "#pdpReviews " : "") + ".review-rating-chips"),
        searchInput = !isPdp && byId("reviewSearchInput"),
        productSelect = !isPdp && byId("reviewProductFilter"),
        sortSelect = byId(isPdp ? "pdpReviewSort" : "reviewSortSelect"),
        countBanner = byId(pfx + "CountBanner"),
        emptyState = byId(pfx + "EmptyState"),
        resetBtn = byId(pfx + "ResetBtn"),
        distContainer = byId(pfx + "Distribution"),
        starCounts = countStars(reviews).counts,
        photoCount = reviews.filter(hasReviewPhotos).length;
      if (chipRow && !isPdp) {
        var pill = (cls, attrs, txt) =>
          '<button class="filter-pill' + cls + '" type="button" ' + attrs + ">" + txt + "</button>";
        var chipHtml = pill(
          " active",
          'data-rating="all" aria-pressed="true" data-i18n-tpl="tpl.reviewsAll" data-i18n-vars="' +
            i18nVarsAttr({ count: reviews.length }) +
            '"',
          "All ratings (" + reviews.length + ")"
        );
        for (var star = 5; star; star--) {
          var starCount = starCounts[star - 1];
          chipHtml += pill(
            "",
            'data-rating="' +
              star +
              '" aria-pressed="false"' +
              (starCount ? "" : ' disabled aria-disabled="true"'),
            star + "\u2605 (" + starCount + ")"
          );
        }
        chipRow.innerHTML =
          chipHtml +
          pill(
            "",
            'data-photo-filter="true" aria-pressed="false"' +
              (photoCount ? "" : ' disabled aria-disabled="true"') +
              ' aria-label="With photos, ' +
              photoCount +
              revWord(photoCount) +
              '"',
            "With photos (" + photoCount + ")"
          );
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

      var ratingChips = qsa(chipRow, "button[data-rating]"),
        photoBtn = q(chipRow, "button[data-photo-filter]"),
        photoOpt = q(sortSelect, 'option[value="photos"]');
      if (photoOpt && (photoOpt.disabled = !photoCount) && sortSelect.value === "photos") {
        sortSelect.value = "newest";
      }
      var on = (el, ev, fn) => el?.addEventListener?.(ev, fn);
      var currentRating = "all",
        currentPhotos = false;

      var syncChrome = () => {
        if (distContainer) {
          var dh = reviewDistributionHTML(reviews),
            dl = attr(q(distContainer, ".review-distribution"), "aria-label");
          if (!dl || !dh.includes(dl)) distContainer.innerHTML = dh;
        }
        ratingChips.forEach((btn) => {
          var s = +attr(btn, "data-rating"),
            sc = starCounts[s - 1];
          if (s) {
            attr(
              btn,
              "aria-label",
              tr(
                sc === 1 ? "tpl.reviewsStarAriaOne" : "tpl.reviewsStarAria",
                { star: s, count: sc },
                s + " star, " + sc + revWord(sc)
              )
            );
          }
        });
        if (photoBtn) {
          var wp = withPhotos();
          photoBtn.textContent = wp + " (" + photoCount + ")";
          attr(photoBtn, "aria-label", wp + ", " + photoCount + revWord(photoCount));
        }
      };

      var updateView = (isInit) => {
        var lang = getLang();
        var currentQuery = searchInput?.value || "";
        var currentProduct = productSelect?.value || "all";
        var currentSort = sortSelect?.value || "newest";
        var hydrate =
          isInit &&
          lang === "en" &&
          !currentQuery &&
          currentRating === "all" &&
          currentProduct === "all" &&
          !currentPhotos &&
          currentSort === "newest" &&
          reviews.length &&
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
          var prodName = currentProduct !== "all" && productsById[currentProduct]?.name;
          var parts = [
            tr(
              n === 1 ? "tpl.reviewsShowingOne" : "tpl.reviewsShowing",
              { count: n },
              "Showing " + n + revWord(n)
            )
          ];
          if (q) parts.push(tr("tpl.reviewsFilterQuery", { query: q }, 'matching "' + q + '"'));
          if (prodName)
            parts.push(tr("tpl.reviewsFilterProduct", { product: prodName }, "for " + prodName));
          if (currentRating !== "all") {
            parts.push(
              tr(
                "tpl.reviewsFilterRating",
                { rating: currentRating },
                "(" + currentRating + "★ only)"
              )
            );
          }
          if (currentPhotos) parts.push(low(withPhotos()));
          setTpl(countBanner, parts.join(" "));
        }

        if (emptyState) emptyState.hidden = !!filtered.length;
        if (!filtered.length) {
          grid.innerHTML = "";
        } else {
          if (!hydrate) {
            grid.innerHTML = filtered
              .map((r) =>
                renderReviewCardHtml(r, r.productId && productsById[r.productId], { isPdp })
              )
              .join("");
          }
          if (lang !== "en") window?.YL_TRANSLATOR?.translateTree?.(grid, lang);
          wireReveal(grid);
        }
      };

      var rerender = () => updateView();
      on(searchInput, "input", rerender);
      on(productSelect, "change", rerender);
      on(sortSelect, "change", rerender);
      ratingChips.forEach((btn) =>
        on(btn, "click", () => {
          ratingChips.forEach((b) => setPill(b, b === btn));
          currentRating = attr(btn, "data-rating") || "all";
          updateView();
        })
      );
      on(photoBtn, "click", () => {
        if (!photoCount) return;
        currentPhotos = !currentPhotos;
        setPill(photoBtn, currentPhotos);
        updateView();
      });
      on(resetBtn, "click", () => {
        currentRating = "all";
        currentPhotos = false;
        if (searchInput) searchInput.value = "";
        if (productSelect) productSelect.value = "all";
        if (sortSelect) sortSelect.value = "newest";
        ratingChips.forEach((b, i) => setPill(b, !i));
        setPill(photoBtn, false);
        updateView();
        focusElementFallback([searchInput, ratingChips[0], sortSelect]);
      });

      syncChrome();
      if (!isPdp || getLang() !== "en") updateView(!isPdp);
      on(document, "yl-language-changed", () => {
        syncChrome();
        updateView();
      });
    };

    var initReviewsEngine = () => {
      var prods = window.YL_PRODUCTS?.products || [];
      var productsById = {};
      for (var p of prods) productsById[p.id] = p;

      var allReviews = [...(window.YL_SITE_REVIEWS || [])].sort((a, b) =>
        cmp(b.date || "", a.date || "")
      );

      var reviewsGrid = byId("reviewsGrid");
      if (reviewsGrid) {
        bindReviewSurface(reviewsGrid, allReviews, productsById, 0);
        var reviewProductSelect = byId("review_product");
        if (reviewProductSelect) prods.forEach((p) => addProdOpt(reviewProductSelect, p));
      }

      var pdpGrid = byId("pdpReviewsGrid");
      if (pdpGrid) {
        var pid = attr(pdpGrid, "data-product-id");
        var pdpReviews = allReviews.filter((r) => r?.productId === pid && +r.rating >= 1);
        if (pdpReviews.length) bindReviewSurface(pdpGrid, pdpReviews, productsById, 1);
      }
    };

    return {
      formatReviewDate,
      filterReviews,
      renderReviewPhotosHtml,
      renderReviewCardHtml,
      reviewDistributionHTML,
      initReviewsEngine
    };
  };

  root.YL_REVIEWS_ENGINE = makeReviewsEngine;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeReviewsEngine;
  }
})(typeof window !== "undefined" ? window : globalThis);
