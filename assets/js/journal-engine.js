/* global module */
/**
 * @fileoverview Journal list, card, tag-filter, and fallback detail renderer.
 * Only journal.html hosts the interactive journal view, so this lives outside
 * main.js to stay within the core bundle budget (scripts/perf-budget-check.js),
 * matching reviews-engine.js, faq-filter.js, and order-status.js.
 *
 * journal.html loads this as a plain deferred <script> BEFORE main.js. It
 * publishes window.YL_JOURNAL_ENGINE (called once by main.js). In Node (the
 * unit tests) main.js imports it with require("./journal-engine.js").
 */
(function (root) {
  "use strict";

  var JOURNAL_CARD_SIZES = "(max-width: 600px) 92vw, (max-width: 980px) 46vw, 400px";

  function makeJournalEngine(shared) {
    var byId = shared.byId;
    var attrEsc = shared.attrEsc;
    var rootAbsImage = shared.rootAbsImage;
    var formatMoney = shared.formatMoney;
    var renderMarkdown = shared.renderMarkdown;
    var wireReveal = shared.wireReveal;
    var enableJournal = shared.enableJournal;

    function getActiveLang() {
      var tx = typeof window !== "undefined" ? window.YL_TRANSLATOR : null;
      return tx && typeof tx.getCurrentLanguage === "function"
        ? tx.getCurrentLanguage() || "en"
        : "en";
    }

    function getReadingTime(post) {
      if (!post) return "1 min read";
      if (post.readingTime) return post.readingTime;
      var text = (post.content || "") + " " + (post.excerpt || "");
      var words = text
        .replace(/<[^>]*>/g, "")
        .trim()
        .split(/\s+/)
        .filter(Boolean).length;
      var mins = Math.max(1, Math.ceil(words / 200));
      return mins + " min read";
    }

    function renderReadingTimeSpanHtml(raw) {
      var text = String(raw || "");
      var m = /^(\d+)\s+min\s+read$/i.exec(text.trim());
      if (!m) return attrEsc(text);
      return (
        '<span data-i18n-tpl="tpl.journalReadTime" data-i18n-vars="' +
        attrEsc(JSON.stringify({ mins: Number(m[1]) })) +
        '">' +
        attrEsc(text) +
        "</span>"
      );
    }

    function formatPostDate(iso, langOverride) {
      var d = new Date(String(iso || "") + (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? "T00:00:00Z" : ""));
      if (isNaN(d.getTime())) return String(iso || "");
      var lang = langOverride || getActiveLang();
      return d.toLocaleDateString(lang === "es" ? "es" : "en-US", {
        month: "long",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC"
      });
    }

    function renderClockIconSvg() {
      return '<svg class="journal-clock-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';
    }

    function renderJournalTagsHtml(tags) {
      if (!Array.isArray(tags) || !tags.length) return "";
      return (
        '<div class="journal-tags" role="group" aria-label="Article topics">' +
        tags
          .map(function (t) {
            return (
              '<button type="button" class="journal-tag journal-tag-pill" data-tag="' +
              attrEsc(t) +
              '">' +
              attrEsc(t) +
              "</button>"
            );
          })
          .join("") +
        "</div>"
      );
    }

    function renderJournalCardHtml(post, index) {
      var url = "/journal/" + encodeURIComponent(post.id) + ".html";
      var image = post.cardImage || (post.image ? { src: rootAbsImage(post.image) } : null);
      var media = "";
      if (image && image.src) {
        var sizesAttr = ' sizes="' + JOURNAL_CARD_SIZES + '"';
        media =
          '<div class="card-media"><picture>' +
          (image.avif
            ? '<source type="image/avif" srcset="' + attrEsc(image.avif) + '"' + sizesAttr + ">"
            : "") +
          (image.webp
            ? '<source type="image/webp" srcset="' + attrEsc(image.webp) + '"' + sizesAttr + ">"
            : "") +
          '<img src="' +
          attrEsc(image.src) +
          '" alt="" width="400" height="340"' +
          (index === 0 ? ' fetchpriority="high"' : index < 3 ? "" : ' loading="lazy"') +
          ' decoding="async">' +
          "</picture></div>";
      }
      var formattedDate = formatPostDate(post.date);
      var readTime = post.readingTime || post.readTime || getReadingTime(post);
      return (
        '<article class="card journal-card reveal">' +
        media +
        '<div class="card-body">' +
        '<div class="journal-card-meta">' +
        '<span class="card-cat" data-post-date="' +
        attrEsc(String(post.date || "")) +
        '" data-i18n-tpl="tpl.journalPublished" data-i18n-vars="' +
        attrEsc(JSON.stringify({ date: formattedDate })) +
        '">Published ' +
        attrEsc(formattedDate) +
        "</span>" +
        '<span class="journal-reading-time">' +
        renderClockIconSvg() +
        " " +
        renderReadingTimeSpanHtml(readTime) +
        "</span>" +
        "</div>" +
        '<h3><a class="journal-card-link" href="' +
        attrEsc(url) +
        '">' +
        attrEsc(post.title) +
        "</a></h3>" +
        renderJournalTagsHtml(post.tags) +
        "<p>" +
        attrEsc(post.excerpt) +
        "</p>" +
        '<div class="card-foot">' +
        '<div class="card-foot-row">' +
        '<a href="' +
        attrEsc(url) +
        '" class="btn btn-outline btn-sm" tabindex="-1" aria-hidden="true">Read Post →</a>' +
        "</div>" +
        "</div>" +
        "</div>" +
        "</article>"
      );
    }

    function renderJournalListHtml(posts, published) {
      var list = (published && Array.isArray(posts) && posts) || [];
      if (!list.length) {
        return (
          '<div class="section-head reveal">' +
          "  <h2>Journal Coming Soon</h2>" +
          "  <p>Savanna is stirring up some stories. Check back soon for herbal folklore, batch updates, and behind-the-scenes thoughts.</p>" +
          "</div>"
        );
      }
      return (
        '<h2 class="sr-only">Latest Articles</h2>' +
        '<div class="grid grid-3 stagger">' +
        list.map(renderJournalCardHtml).join("") +
        "</div>"
      );
    }

    function findFeaturedProduct(productId) {
      if (!productId) return null;
      var products = (window.YL_PRODUCTS && window.YL_PRODUCTS.products) || [];
      if (!products.length) return null;

      var direct = products.find(function (p) {
        return p.id === productId;
      });
      if (direct) return direct;

      var aliases = {
        "magnesium-body-butter": "sleep-salve",
        "pine-tar-salve": "frankincense-salve",
        "magnesium-salve": "sleep-salve",
        "lavender-butter": "shea-butter"
      };
      if (aliases[productId]) {
        var mapped = products.find(function (p) {
          return p.id === aliases[productId];
        });
        if (mapped) return mapped;
      }

      return (
        products.find(function (p) {
          return (
            p.id.indexOf(productId) !== -1 ||
            productId.indexOf(p.id) !== -1 ||
            (p.name &&
              p.name.toLowerCase().indexOf(productId.toLowerCase().replace(/-/g, " ")) !== -1)
          );
        }) || null
      );
    }

    function renderFeaturedProductCardHtml(productId) {
      var featProd = findFeaturedProduct(productId);
      if (!featProd) return "";

      var featOptions =
        featProd.variants &&
        Array.isArray(featProd.variants.options) &&
        featProd.variants.options.length
          ? featProd.variants.options
          : [];
      var openOpts = featOptions.filter(function (o) {
        return o && !o.soldOut && o.stock !== 0;
      });
      var displayPrice =
        (Number(featProd.price) || 0) + (openOpts.length ? Number(openOpts[0].priceDelta) || 0 : 0);
      var priceFormatted = formatMoney(displayPrice);
      var priceAttr = displayPrice.toFixed(2);
      var featImg = rootAbsImage(featProd.image || "");
      var scentBadgeHtml = featProd.scent
        ? '<span class="journal-featured-scent">' + attrEsc(featProd.scent) + "</span>"
        : "";
      var categoryBadgeHtml = featProd.category
        ? '<span class="journal-featured-cat">' + attrEsc(featProd.category) + "</span>"
        : "";

      return (
        '<aside class="journal-featured-card reveal" aria-labelledby="journalFeaturedHeading">' +
        '  <div class="journal-featured-inner">' +
        '    <div class="journal-featured-header">' +
        '      <span class="journal-featured-pill">Featured in this Article</span>' +
        '      <h4 id="journalFeaturedHeading">Small-Batch Botanical Care</h4>' +
        "    </div>" +
        '    <div class="journal-featured-body">' +
        '      <img class="journal-featured-thumb" src="' +
        attrEsc(featImg) +
        '" alt="' +
        attrEsc(featProd.name) +
        '" width="100" height="100" loading="lazy">' +
        '      <div class="journal-featured-details">' +
        '        <div class="journal-featured-badges">' +
        categoryBadgeHtml +
        scentBadgeHtml +
        "        </div>" +
        '        <h5 class="journal-featured-title"><a href="/products/' +
        attrEsc(featProd.id) +
        '.html">' +
        attrEsc(featProd.name) +
        "</a></h5>" +
        '        <p class="journal-featured-blurb">' +
        attrEsc(featProd.blurb || featProd.description || "") +
        "</p>" +
        '        <div class="journal-featured-action">' +
        '          <span class="journal-featured-price">' +
        priceFormatted +
        "</span>" +
        (function () {
          if (featProd.id === "yallternative-gift-card") {
            return '<a href="/shop.html#gift-cards" class="btn btn-sm btn-outline">Configure Card</a>';
          }
          if (
            featProd.comingSoon ||
            featProd.inStock === false ||
            featProd.stock === 0 ||
            (featOptions.length && !openOpts.length)
          ) {
            return (
              '<a href="/products/' +
              attrEsc(featProd.id) +
              '.html" class="btn btn-sm btn-outline">' +
              (featOptions.length && !openOpts.length ? "Sold Out" : "Notify me") +
              "</a>"
            );
          }
          var varAttrs = "";
          if (featOptions.length && openOpts.length) {
            var optStr = openOpts
              .map(function (o) {
                var d = Number(o.priceDelta) || 0;
                return o.label + (d !== 0 ? "[" + (d > 0 ? "+" : "") + d.toFixed(2) + "]" : "");
              })
              .join("|");
            varAttrs =
              ' data-item-custom1-name="' +
              attrEsc(featProd.variants.name || "Option") +
              '" data-item-custom1-options="' +
              attrEsc(optStr) +
              '" data-item-custom1-value="' +
              attrEsc(openOpts[0].label) +
              '"';
          }
          var maxAttr =
            typeof featProd.stock === "number" && featProd.stock > 0
              ? ' data-item-max-quantity="' + featProd.stock + '"'
              : "";
          return (
            '          <button type="button" class="btn btn-sm btn-primary yl-add-item" ' +
            '            data-item-id="' +
            attrEsc(featProd.id) +
            '" ' +
            '            data-item-name="' +
            attrEsc(featProd.name) +
            '" ' +
            '            data-item-price="' +
            priceAttr +
            '" ' +
            '            data-item-image="' +
            attrEsc(featProd.image) +
            '" ' +
            '            data-item-categories="' +
            attrEsc(featProd.category || "") +
            '"' +
            varAttrs +
            maxAttr +
            ">" +
            '            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg> ' +
            "            + Add to Cart" +
            "          </button>"
          );
        })() +
        "        </div>" +
        "      </div>" +
        "    </div>" +
        "  </div>" +
        "</aside>"
      );
    }

    function initJournalEngine() {
      var journalApp = byId("journalApp");
      if (!journalApp || !window.YL_JOURNAL) return;
      var journalPosts = window.YL_JOURNAL.posts || [];
      var currentJournalTagFilter = null;
      var journalListRendered = false;
      var activePostId = null;

      function syncTagHash(tag) {
        var next = tag ? "#tag=" + encodeURIComponent(tag) : "";
        if ((window.location.hash || "") === next) return;
        if (
          !next &&
          typeof window.history !== "undefined" &&
          window.history &&
          typeof window.history.pushState === "function"
        ) {
          window.history.pushState(
            null,
            "",
            (window.location.pathname || "") + (window.location.search || "")
          );
          return;
        }
        window.location.hash = next;
      }

      function translateJournalApp() {
        var tx = typeof window !== "undefined" ? window.YL_TRANSLATOR : null;
        var lang = getActiveLang();
        if (tx && typeof tx.translateTree === "function" && lang !== "en") {
          tx.translateTree(journalApp, lang);
        }
      }

      function restoreFocus(selector) {
        var target =
          (selector && journalApp.querySelector(selector)) ||
          journalApp.querySelector(".journal-card-link, .journal-tag");
        if (target && typeof target.focus === "function") target.focus();
      }

      function renderJournalList(forceRender) {
        activePostId = null;
        if (!enableJournal || journalPosts.length === 0) {
          var adoptEmpty =
            !forceRender &&
            !journalListRendered &&
            getActiveLang() === "en" &&
            !!journalApp.querySelector(".section-head");
          journalListRendered = true;
          if (!adoptEmpty) {
            journalApp.innerHTML = renderJournalListHtml([], false);
          }
          translateJournalApp();
          wireReveal(journalApp, !forceRender);
          return;
        }

        var filteredPosts = currentJournalTagFilter
          ? journalPosts.filter(function (p) {
              return Array.isArray(p.tags) && p.tags.indexOf(currentJournalTagFilter) !== -1;
            })
          : journalPosts;

        var filterBannerHtml = currentJournalTagFilter
          ? '<div class="journal-filter-banner reveal">' +
            '  <span data-i18n-tpl="tpl.journalTaggedWith" data-i18n-vars="' +
            attrEsc(JSON.stringify({ tag: currentJournalTagFilter })) +
            '">Showing articles tagged with: ' +
            attrEsc(currentJournalTagFilter) +
            "</span>" +
            '  <button type="button" class="btn btn-sm btn-outline" id="journalClearFilter">Clear Filter ✕</button>' +
            "</div>"
          : "";

        var staticCards = journalApp.querySelectorAll("article.journal-card");
        var adoptStatic =
          !forceRender &&
          !currentJournalTagFilter &&
          !journalListRendered &&
          getActiveLang() === "en" &&
          staticCards.length === journalPosts.length;
        journalListRendered = true;
        if (!adoptStatic) {
          journalApp.innerHTML =
            filterBannerHtml +
            (filteredPosts.length
              ? renderJournalListHtml(filteredPosts, true)
              : '<h2 class="sr-only">Latest Articles</h2><div class="grid grid-3 stagger"></div>');
        }

        journalApp.querySelectorAll(".journal-tag").forEach(function (btn) {
          var tag = btn.getAttribute("data-tag");
          btn.setAttribute("aria-pressed", currentJournalTagFilter === tag ? "true" : "false");
          btn.addEventListener("click", function (e) {
            e.preventDefault();
            e.stopPropagation();
            var nextTag = currentJournalTagFilter === tag ? null : tag;
            currentJournalTagFilter = nextTag;
            syncTagHash(nextTag);
            renderJournalList(true);
            restoreFocus(
              nextTag ? '.journal-tag[data-tag="' + nextTag.replace(/["\\]/g, "\\$&") + '"]' : null
            );
          });
        });

        var clearBtn = byId("journalClearFilter");
        if (clearBtn) {
          clearBtn.addEventListener("click", function () {
            currentJournalTagFilter = null;
            syncTagHash(null);
            renderJournalList(true);
            restoreFocus(null);
          });
        }

        translateJournalApp();
        wireReveal(journalApp);
      }

      function renderJournalDetail(postId) {
        var post = journalPosts.find(function (p) {
          return p.id === postId;
        });
        if (!post) {
          renderJournalList();
          return;
        }

        activePostId = post.id;
        var body = renderMarkdown(post.content);
        var readTime = getReadingTime(post);
        var formattedDate = formatPostDate(post.date);
        var tagsHtml = renderJournalTagsHtml(post.tags);
        var featuredCardHtml = post.featuredProductId
          ? renderFeaturedProductCardHtml(post.featuredProductId)
          : "";

        journalApp.innerHTML =
          '<div class="journal-detail">' +
          '  <button type="button" class="back-link reveal" id="journalBackBtn">← Back to Journal</button>' +
          '  <h2 class="reveal">' +
          attrEsc(post.title) +
          "</h2>" +
          '  <div class="meta reveal">' +
          '    <span class="journal-detail-date" data-post-date="' +
          attrEsc(String(post.date || "")) +
          '" data-i18n-tpl="tpl.journalPublishedOn" data-i18n-vars="' +
          attrEsc(JSON.stringify({ date: formattedDate })) +
          '">Published on ' +
          attrEsc(formattedDate) +
          "</span>" +
          '    <span class="journal-meta-sep">·</span>' +
          '    <span class="journal-reading-time">' +
          renderClockIconSvg() +
          " " +
          renderReadingTimeSpanHtml(readTime) +
          "</span>" +
          "  </div>" +
          (tagsHtml ? '  <div class="journal-detail-tags reveal">' + tagsHtml + "</div>" : "") +
          (post.image
            ? '  <img class="reveal" src="' +
              attrEsc(rootAbsImage(post.image)) +
              '" alt="' +
              attrEsc(post.title) +
              '">'
            : "") +
          '  <div class="content reveal">' +
          body +
          "</div>" +
          featuredCardHtml +
          "</div>";

        byId("journalBackBtn").addEventListener("click", function () {
          currentJournalTagFilter = null;
          syncTagHash(null);
          renderJournalList(true);
        });

        journalApp.querySelectorAll(".journal-tag").forEach(function (btn) {
          btn.addEventListener("click", function (e) {
            e.preventDefault();
            var tag = btn.getAttribute("data-tag");
            currentJournalTagFilter = tag || null;
            syncTagHash(currentJournalTagFilter);
            renderJournalList(true);
          });
        });

        translateJournalApp();
        wireReveal(journalApp);
      }

      function decodeHashPart(part) {
        try {
          return decodeURIComponent(part);
        } catch {
          return part;
        }
      }

      function staticPostUrl(postId) {
        var post = journalPosts.find(function (p) {
          return p.id === postId;
        });
        return post && enableJournal ? "/journal/" + encodeURIComponent(post.id) + ".html" : "";
      }

      function routeJournal() {
        var hash = window.location.hash || "";
        if (hash.indexOf("#post-") === 0) {
          var postId = decodeHashPart(hash.replace("#post-", ""));
          var target = staticPostUrl(postId);
          if (target) {
            window.location.replace(target);
            return;
          }
          renderJournalDetail(postId);
        } else if (hash.indexOf("#tag=") === 0) {
          var tag = decodeHashPart(hash.slice("#tag=".length)) || null;
          if (!activePostId && journalListRendered && currentJournalTagFilter === tag) return;
          currentJournalTagFilter = tag;
          renderJournalList();
        } else {
          if (!activePostId && journalListRendered && currentJournalTagFilter === null) return;
          currentJournalTagFilter = null;
          renderJournalList();
        }
      }

      window.addEventListener("hashchange", routeJournal);
      window.addEventListener("popstate", routeJournal);
      if (typeof document !== "undefined" && document.addEventListener) {
        document.addEventListener("yl-language-changed", function () {
          if (activePostId) {
            renderJournalDetail(activePostId);
          } else {
            renderJournalList(true);
          }
        });
      }
      routeJournal();
    }

    return {
      getReadingTime: getReadingTime,
      formatPostDate: formatPostDate,
      renderClockIconSvg: renderClockIconSvg,
      renderJournalTagsHtml: renderJournalTagsHtml,
      renderJournalCardHtml: renderJournalCardHtml,
      renderJournalListHtml: renderJournalListHtml,
      findFeaturedProduct: findFeaturedProduct,
      renderFeaturedProductCardHtml: renderFeaturedProductCardHtml,
      initJournalEngine: initJournalEngine
    };
  }

  if (root) root.YL_JOURNAL_ENGINE = makeJournalEngine;
  if (typeof module !== "undefined" && module.exports) module.exports = makeJournalEngine;
})(typeof window !== "undefined" ? window : globalThis);
