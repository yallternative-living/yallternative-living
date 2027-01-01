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

    var num = (v) => Math.max(0, Math.round(+v || 0));
    var lc = (v) =>
      String(v || "")
        .trim()
        .toLowerCase();
    var svg = (c, d) =>
      '<svg class="' +
      c +
      '" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
      d +
      "</svg>";

    var setPill = (el, active, cls = "active") =>
      el && (el.classList.toggle(cls, !!active), el.setAttribute?.("aria-pressed", "" + !!active));

    var addProdOpt = (sel, p) => {
      var opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name;
      sel.appendChild(opt);
    };

    var MONTHS = "JanFebMarAprMayJunJulAugSepOctNovDec";
    var cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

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
      if (!Array.isArray(photos)) return [];
      var raw = [];
      for (var it of photos) {
        if (raw.length >= MAX_REVIEW_PHOTOS) break;
        var ps = (typeof it === "string" ? it : it?.photo || it?.src || it?.image || "")
          .trim()
          .replace(/^assets\//i, "/assets/");
        /^(\/(?!\/)|https?:\/\/)/i.test(ps) && raw.push({ s: ps, a: it?.alt?.trim?.() || "" });
      }
      var n = raw.length;
      var who = String(reviewerName || tr("reviews.aCustomer", 0, "a customer")).trim();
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

    var helpfulScore = (r, counts) => num(r?.helpfulCount) + num(counts?.[r?.id]);

    var filterReviews = (reviews, query, rating, productsById, opts) => {
      if (!Array.isArray(reviews)) return [];
      var q = lc(query),
        rTarget = rating !== "all" && +rating,
        o = opts || {},
        { productId, photosOnly, sortBy, variant, helpfulCounts, skinType, scentFeel } = o,
        flt = (v) => v && v !== "all" && lc(v),
        prodFilter = productId !== "all" && productId,
        varFilter = flt(variant),
        skinFilter = flt(skinType),
        scentFilter = flt(scentFeel);

      var out = reviews.filter(
        (r) =>
          r &&
          (!rTarget || Math.round(r.rating) === rTarget) &&
          (!prodFilter || r.productId === prodFilter) &&
          (!varFilter || lc(r.variant) === varFilter) &&
          (!skinFilter || lc(r.skinType) === skinFilter) &&
          (!scentFilter || lc(r.scentFeel) === scentFilter) &&
          (!photosOnly || hasReviewPhotos(r)) &&
          (!q ||
            [
              r.text,
              r.name,
              r.variant,
              r.skinType,
              r.scentFeel,
              productsById?.[r.productId]?.name,
              productsById?.[r.productId]?.category
            ].some((s) => lc(s).includes(q)))
      );

      if (sortBy) {
        var score = (r) =>
          sortBy === "helpful"
            ? helpfulScore(r, helpfulCounts)
            : sortBy === "highest"
              ? +r.rating || 0
              : sortBy === "lowest"
                ? -(+r.rating || 0)
                : sortBy === "photos"
                  ? +hasReviewPhotos(r)
                  : 0;
        out.sort((a, b) => score(b) - score(a) || cmp(b.date || "", a.date || ""));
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
      var full = Math.min(5, num(r.rating));
      var stars = "★".repeat(full) + "☆".repeat(5 - full);
      var vRaw = String(r.variant || "").trim();
      var vName = product?.variants?.name;
      var vTag = vRaw
        ? '<span class="review-variant-tag">' +
          attrEsc(vName && !vRaw.includes(":") ? vName + ": " + vRaw : vRaw) +
          "</span>"
        : "";
      var verified =
        r.orderRef || r.verifiedBuyer === true
          ? '<span class="badge badge-verified" title="Verified Customer">' +
            svg("icon-badge-check", '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>') +
            " Verified buyer</span>"
          : "";
      var badges =
        vTag || verified ? '<div class="review-card-badges">' + vTag + verified + "</div>" : "";
      var attrs =
        (r.skinType
          ? '<span class="review-attr-badge">Skin: ' + attrEsc(r.skinType) + "</span>"
          : "") +
        (r.scentFeel
          ? '<span class="review-attr-badge">Scent: ' + attrEsc(r.scentFeel) + "</span>"
          : "");
      if (attrs) attrs = '<div class="review-card-attrs">' + attrs + "</div>";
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
      var fa = tr("reviews.aCustomer", 0, "a customer"),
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
      var seed = num(r.helpfulCount),
        hc = helpfulScore(r, opts?.helpfulCounts),
        voted = !!(r.id && opts?.votedIds?.has?.(r.id));
      return (
        '<div class="quote-card review-card reveal"><div class="review-card-top"><span class="stars" data-stars="' +
        full +
        '" aria-hidden="true">' +
        stars +
        '</span><span class="sr-only" data-i18n-tpl="tpl.reviewRatedSr" data-i18n-vars="' +
        i18nVarsAttr({ value: String(r.rating) }) +
        '">Rated ' +
        attrEsc(r.rating) +
        " out of 5 stars.</span>" +
        badges +
        "</div>" +
        attrs +
        "<p>&ldquo;" +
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
        '<div class="review-card-actions"><button type="button" class="review-helpful-btn' +
        (voted ? " is-voted" : "") +
        '" data-review-id="' +
        attrEsc(r.id || "") +
        '" data-product-id="' +
        attrEsc(r.productId || product?.id || "") +
        '" data-seed-count="' +
        seed +
        '" aria-pressed="' +
        voted +
        '">' +
        svg(
          "icon-thumb-up",
          '<path d="M7 10v12M15 6l-1 4h6a2 2 0 0 1 2 2.5l-2 8A2 2 0 0 1 18 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h3l4-8a3 3 0 0 1 4 4Z"/>'
        ) +
        ' Helpful (<span class="review-helpful-count">' +
        hc +
        "</span>)</button></div></div>"
      );
    };

    var reviewDistributionHTML = (reviews) => {
      var { counts, total } = countStars(reviews);
      if (!total) return "";

      var rows = "";
      var summaryParts = [];
      for (var star = 5; star >= 1; star--) {
        var count = counts[star - 1];
        summaryParts.push(
          tr(
            star === 1 ? "tpl.reviewDistStarOne" : "tpl.reviewDistStar",
            { count, star },
            count + " " + star + "-star"
          )
        );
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
        "Rating breakdown out of " +
          total +
          (total === 1 ? " review" : " reviews") +
          ": " +
          distParts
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
      var p = isPdp ? "pdpReview" : "review",
        pfx = p + "s",
        chipRow = qs((isPdp ? "#pdpReviews " : "") + ".review-rating-chips"),
        searchInput = byId(p + "SearchInput"),
        productSelect = !isPdp && byId("reviewProductFilter"),
        variantSelect = isPdp && byId("pdpReviewVariantFilter"),
        sortSelect = byId(isPdp ? "pdpReviewSort" : "reviewSortSelect"),
        countBanner = byId(pfx + "CountBanner"),
        emptyState = byId(pfx + "EmptyState"),
        resetBtn = byId(pfx + "ResetBtn"),
        distContainer = byId(pfx + "Distribution"),
        starCounts = countStars(reviews).counts,
        photoCount = reviews.filter(hasReviewPhotos).length,
        helpfulCounts = {},
        votedIds = new Set(),
        pendingVotes = new Set(),
        surfacePid = isPdp ? grid?.getAttribute?.("data-product-id") || "" : "",
        voteLive = null;
      if (chipRow && !isPdp) {
        var chipHtml =
          '<button class="filter-pill active" type="button" data-rating="all" aria-pressed="true" data-i18n-tpl="tpl.reviewsAll" data-i18n-vars="' +
          i18nVarsAttr({ count: reviews.length }) +
          '">All ratings (' +
          reviews.length +
          ")</button>";
        for (var star = 5; star; star--) {
          var starCount = starCounts[star - 1];
          chipHtml +=
            '<button class="filter-pill" type="button" data-rating="' +
            star +
            '" aria-pressed="false"' +
            (starCount ? "" : ' disabled aria-disabled="true"') +
            ">" +
            star +
            "\u2605 (" +
            starCount +
            ")</button>";
        }
        chipRow.innerHTML =
          chipHtml +
          '<button class="filter-pill" type="button" data-photo-filter="true" aria-pressed="false"' +
          (photoCount ? "" : ' disabled aria-disabled="true"') +
          ' aria-label="With photos, ' +
          photoCount +
          (photoCount === 1 ? " review" : " reviews") +
          '">With photos (' +
          photoCount +
          ")</button>";
      }

      if (productSelect) {
        var seen = {};
        reviews.forEach((r) => {
          var p = productsById[r?.productId];
          if (p) seen[p.id] = p;
        });
        Object.values(seen)
          .sort((a, b) => cmp(lc(a.name), lc(b.name)))
          .forEach((p) => addProdOpt(productSelect, p));
      }

      var ratingChips = [...(chipRow?.querySelectorAll?.("button[data-rating]") || [])],
        photoBtn = chipRow?.querySelector?.("button[data-photo-filter]"),
        attrChips = !isPdp
          ? [...(qs(".review-attr-filters")?.querySelectorAll?.("button") || [])]
          : [],
        photoOpt = sortSelect?.querySelector?.('option[value="photos"]');
      if (photoOpt && (photoOpt.disabled = !photoCount) && sortSelect.value === "photos") {
        sortSelect.value = "newest";
      }
      var currentRating = "all",
        currentPhotos = false,
        af = {};

      var syncChrome = () => {
        if (distContainer) {
          var dh = reviewDistributionHTML(reviews),
            dl = distContainer
              .querySelector?.(".review-distribution")
              ?.getAttribute?.("aria-label");
          if (!dl || !dh.includes(dl)) distContainer.innerHTML = dh;
        }
        ratingChips.forEach((btn) => {
          var s = +btn?.getAttribute?.("data-rating"),
            sc = starCounts[s - 1];
          if (s) {
            btn?.setAttribute?.(
              "aria-label",
              tr(
                sc === 1 ? "tpl.reviewsStarAriaOne" : "tpl.reviewsStarAria",
                { star: s, count: sc },
                s + " star, " + sc + (sc === 1 ? " review" : " reviews")
              )
            );
          }
        });
        if (photoBtn) {
          var wp = tr("reviews.withPhotos", 0, "With photos");
          photoBtn.textContent = wp + " (" + photoCount + ")";
          photoBtn?.setAttribute?.(
            "aria-label",
            wp + ", " + photoCount + (photoCount === 1 ? " review" : " reviews")
          );
        }
      };

      var syncHelpfulBtns = () => {
        for (var btn of grid?.querySelectorAll?.(".review-helpful-btn") || []) {
          var rid = btn?.getAttribute?.("data-review-id");
          if (!rid) continue;
          setPill(btn, votedIds.has(rid), "is-voted");
          var cEl = btn.querySelector?.(".review-helpful-count");
          if (cEl)
            cEl.textContent =
              "" + (num(btn?.getAttribute?.("data-seed-count")) + num(helpfulCounts[rid]));
        }
      };

      var applyVotes = () => {
        syncHelpfulBtns();
        if (sortSelect?.value === "helpful") updateView();
      };

      var announceVote = (msg) => {
        if (!voteLive && grid?.parentNode) {
          voteLive = document.createElement("div");
          voteLive.className = "sr-only";
          voteLive.setAttribute?.("aria-live", "polite");
          grid.parentNode.insertBefore?.(voteLive, grid);
        }
        if (voteLive) voteLive.textContent = msg;
      };

      var updateView = (isInit) => {
        var lang = getLang();
        var currentQuery = searchInput?.value || "";
        var currentProduct = productSelect?.value || "all";
        var currentVariant = variantSelect?.value || "all";
        var currentSort = sortSelect?.value || "newest";
        var hydrate =
          isInit === true &&
          lang === "en" &&
          !currentQuery &&
          currentProduct === "all" &&
          currentVariant === "all" &&
          currentSort === "newest" &&
          reviews.length &&
          [...(grid?.querySelectorAll?.(".review-card") || [])].filter(
            (el) => el.parentNode === grid
          ).length === reviews.length;
        var filtered = hydrate
          ? reviews
          : filterReviews(reviews, currentQuery, currentRating, productsById, {
              productId: currentProduct,
              variant: currentVariant,
              photosOnly: currentPhotos,
              skinType: af.skinType,
              scentFeel: af.scentFeel,
              sortBy: currentSort,
              helpfulCounts
            });

        if (countBanner) {
          var n = filtered.length,
            q = currentQuery.trim(),
            prodName = currentProduct !== "all" && productsById[currentProduct]?.name;
          setTpl(
            countBanner,
            [
              tr(
                n === 1 ? "tpl.reviewsShowingOne" : "tpl.reviewsShowing",
                { count: n },
                "Showing " + n + (n === 1 ? " review" : " reviews")
              ),
              q && tr("tpl.reviewsFilterQuery", { query: q }, 'matching "' + q + '"'),
              prodName && tr("tpl.reviewsFilterProduct", { product: prodName }, "for " + prodName),
              currentVariant !== "all" && "for " + currentVariant,
              currentRating !== "all" &&
                tr(
                  "tpl.reviewsFilterRating",
                  { rating: currentRating },
                  "(" + currentRating + "★ only)"
                ),
              currentPhotos && lc(tr("reviews.withPhotos", 0, "With photos")),
              af.skinType && "Skin: " + af.skinType,
              af.scentFeel && "Scent: " + af.scentFeel
            ]
              .filter(Boolean)
              .join(" ")
          );
        }

        if (emptyState) emptyState.hidden = !!filtered.length;
        if (!filtered.length) grid.innerHTML = "";
        else {
          if (!hydrate) {
            grid.innerHTML = filtered
              .map((r) =>
                renderReviewCardHtml(r, productsById[r.productId], {
                  isPdp,
                  helpfulCounts,
                  votedIds
                })
              )
              .join("");
          } else syncHelpfulBtns();
          if (lang !== "en") window?.YL_TRANSLATOR?.translateTree?.(grid, lang);
          wireReveal(grid);
        }
      };

      searchInput?.addEventListener?.("input", updateView);
      [productSelect, variantSelect, sortSelect].forEach((el) =>
        el?.addEventListener?.("change", updateView)
      );
      ratingChips.forEach((btn) =>
        btn?.addEventListener?.("click", () => {
          ratingChips.forEach((b) => setPill(b, b === btn));
          currentRating = btn?.getAttribute?.("data-rating") || "all";
          updateView();
        })
      );
      photoBtn?.addEventListener?.("click", () => {
        if (!photoCount) return;
        currentPhotos = !currentPhotos;
        setPill(photoBtn, currentPhotos);
        updateView();
      });
      attrChips.forEach((btn) =>
        btn?.addEventListener?.("click", () => {
          var k = btn?.getAttribute?.("data-attr"),
            v = btn?.getAttribute?.("data-val");
          af[k] = af[k] === v ? "" : v;
          attrChips.forEach((b) =>
            setPill(b, af[b?.getAttribute?.("data-attr")] === b?.getAttribute?.("data-val"))
          );
          updateView();
        })
      );
      resetBtn?.addEventListener?.("click", () => {
        currentRating = "all";
        currentPhotos = false;
        af = {};
        if (searchInput) searchInput.value = "";
        if (productSelect) productSelect.value = "all";
        if (variantSelect) variantSelect.value = "all";
        if (sortSelect) sortSelect.value = "newest";
        ratingChips.forEach((b, i) => setPill(b, !i));
        attrChips.forEach((b) => setPill(b, false));
        setPill(photoBtn, false);
        updateView();
        focusElementFallback([searchInput, variantSelect, ratingChips[0], sortSelect]);
      });

      var API = "/api/reviews/helpfulness",
        J = "application/json",
        hasFetch = typeof fetch === "function",
        touchedIds = new Set();
      grid?.addEventListener?.("click", (e) => {
        var btn = e?.target?.closest?.(".review-helpful-btn");
        var rid = btn?.getAttribute?.("data-review-id");
        if (!rid || pendingVotes.has(rid)) return;
        touchedIds.add(rid);
        var wasVoted = votedIds.has(rid);
        var prevCount = num(helpfulCounts[rid]);
        var nextCount = num(prevCount + (wasVoted ? -1 : 1));
        helpfulCounts[rid] = nextCount;
        wasVoted ? votedIds.delete(rid) : votedIds.add(rid);
        syncHelpfulBtns();
        announceVote(
          (wasVoted ? "Removed helpful vote. " : "Marked review helpful. ") +
            (num(btn?.getAttribute?.("data-seed-count")) + nextCount) +
            " helpful."
        );
        if (!hasFetch) return;
        pendingVotes.add(rid);
        fetch(API, {
          method: "POST",
          headers: { "Content-Type": J, Accept: J },
          body: JSON.stringify({
            reviewId: rid,
            productId: btn?.getAttribute?.("data-product-id") || surfacePid
          })
        })
          .then((r) => r?.ok && r.json())
          .then((d) => {
            if (!d?.ok) throw 0;
            helpfulCounts[rid] = num(d.count);
            d.voted ? votedIds.add(rid) : votedIds.delete(rid);
            applyVotes();
          })
          .catch(() => {
            helpfulCounts[rid] = prevCount;
            wasVoted ? votedIds.add(rid) : votedIds.delete(rid);
            syncHelpfulBtns();
            announceVote("Could not save your vote. Please try again.");
          })
          .finally(() => pendingVotes.delete(rid));
      });

      if (hasFetch) {
        fetch(API + (surfacePid ? "?productId=" + encodeURIComponent(surfacePid) : ""), {
          headers: { Accept: J },
          signal: root.AbortSignal?.timeout?.(4000)
        })
          .then((r) => r?.ok && r.json())
          .then((d) => {
            if (!d?.ok) return;
            for (var k in d.counts) {
              if (!touchedIds.has(k)) helpfulCounts[k] = num(d.counts[k]);
            }
            for (var id of d.voted || []) {
              if (!touchedIds.has(id)) votedIds.add(id);
            }
            applyVotes();
          })
          .catch(() => {});
      }

      syncChrome();
      if (!isPdp || getLang() !== "en") updateView(!isPdp);
      document?.addEventListener?.("yl-language-changed", () => {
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
        var pid = pdpGrid?.getAttribute?.("data-product-id");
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
  typeof module !== "undefined" && (module.exports = makeReviewsEngine);
})(typeof window !== "undefined" ? window : globalThis);
