/* global module */
/**
 * @fileoverview Lazy-loaded shop search suggestions popover & zero-results
 * recovery UI for shop.html. Reuses helpers exported by assets/js/global-search.js
 * so shop-filters.js and global-search.js stay within their gzipped budgets.
 */
((root) => {
  "use strict";

  function makeShopSearchUi(deps) {
    deps = deps || {};
    var gs = deps.gs;
    var _S = deps._S || { b: "", search: "" };
    var byId =
      deps.byId ||
      function (id) {
        return typeof document !== "undefined" ? document.getElementById(id) : null;
      };
    var esc =
      deps.attrEsc ||
      function (s) {
        return String(s == null ? "" : s)
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
      };

    function getPopularChipsHtml() {
      if (!gs || typeof gs.getSearchChips !== "function") return "";
      return gs.renderSearchChipsHtml(gs.getSearchChips());
    }

    function buildNoResultsInnerHtml() {
      var quizOff =
        typeof window !== "undefined" &&
        window.YL_CONTENT &&
        window.YL_CONTENT.site &&
        window.YL_CONTENT.site.enableApothecaryQuiz === false;
      return (
        '<span class="yl-no-results-icon"><svg class="yl-icon" width="36" height="36" ' +
        _S.b +
        ">" +
        _S.search +
        '<line x1="8" y1="11" x2="14" y2="11"></line></svg></span>' +
        '<h3 class="yl-no-results-title">No Apothecary Items Found</h3>' +
        '<p class="yl-no-results-text">No salves, soaks, or goods in the shop matched that search or active filter. Try a popular search below or reset filters.</p>' +
        '<div class="yl-no-results-chips" role="group" aria-label="Popular searches">' +
        getPopularChipsHtml() +
        "</div>" +
        '<div class="yl-no-results-actions"><button type="button" class="btn btn-outline btn-sm" id="resetFiltersBtn">Reset Filters &amp; Search</button></div>' +
        '<div class="yl-no-results-links">' +
        (quizOff
          ? ""
          : '<a class="search-empty-link" href="#apothecary-quiz-section" data-shop-quiz-open>Take the Apothecary Quiz &rarr;</a>') +
        '<a class="search-empty-link" href="/contact.html">Ask the shop directly &rarr;</a>' +
        "</div>"
      );
    }

    function syncNoResults(panel) {
      if (!panel) return;
      panel.setAttribute("data-shop-search-scope", "");
      var host = panel.querySelector(".yl-no-results-chips");
      if (host) {
        host.innerHTML = getPopularChipsHtml();
      } else {
        panel.innerHTML = buildNoResultsInnerHtml();
      }
    }

    function recordSearch(rawQuery, resultCount, medicalQueryRoute) {
      var clean = String(rawQuery || "").trim();
      if (!clean || resultCount <= 0 || !gs || typeof gs.recordRecentSearch !== "function") return;
      if (typeof medicalQueryRoute === "function" && medicalQueryRoute(clean)) return;
      gs.recordRecentSearch(clean, { medical: false, totalCount: resultCount });
    }

    function initPopover(opts) {
      if (!opts || !opts.input || !opts.popover || !gs) return null;
      var form = opts.form || opts.input.form || opts.popover.parentNode;
      var input = opts.input;
      var popover = opts.popover;
      var onSelectQuery = typeof opts.onSelectQuery === "function" ? opts.onSelectQuery : null;
      if (popover._ylShopPopoverApi) return popover._ylShopPopoverApi;

      var activeIdx = -1;

      function getItems() {
        return Array.from(popover.querySelectorAll(".search-chip"));
      }

      function setActive(idx) {
        var items = getItems();
        items.forEach(function (el, i) {
          el.classList.toggle("is-active", i === idx);
        });
        activeIdx = idx;
        if (idx >= 0 && items[idx]) {
          input.setAttribute("aria-activedescendant", items[idx].id);
        } else {
          input.removeAttribute("aria-activedescendant");
        }
      }

      function renderPopover() {
        var recent = typeof gs.getRecentSearches === "function" ? gs.getRecentSearches() : [];
        var popular = typeof gs.getSearchChips === "function" ? gs.getSearchChips() : [];
        var chipsTitle =
          (typeof window !== "undefined" &&
            window.YL_CONTENT &&
            window.YL_CONTENT.search &&
            window.YL_CONTENT.search.chipsTitle) ||
          "Popular Searches";
        var html = "";
        if (recent.length) {
          html +=
            '<div class="shop-search-popover-section">' +
            '  <div class="shop-search-popover-head">' +
            '    <span class="shop-search-popover-title">Recent Searches</span>' +
            '    <button type="button" class="search-recent-clear" aria-label="Clear recent searches">Clear</button>' +
            "  </div>" +
            '  <div class="shop-search-chips" role="group" aria-label="Recent searches">' +
            recent
              .map(function (q) {
                return (
                  '<button type="button" class="search-chip shop-search-recent-chip" data-search-query="' +
                  esc(q) +
                  '">' +
                  esc(q) +
                  "</button>"
                );
              })
              .join("") +
            "  </div>" +
            "</div>";
        }
        if (popular.length) {
          html +=
            '<div class="shop-search-popover-section">' +
            '  <div class="shop-search-popover-head">' +
            '    <span class="shop-search-popover-title">' +
            esc(chipsTitle) +
            "</span>" +
            "  </div>" +
            '  <div class="shop-search-chips" role="group" aria-label="' +
            esc(chipsTitle) +
            '">' +
            gs.renderSearchChipsHtml(popular) +
            "  </div>" +
            "</div>";
        }
        popover.innerHTML = html;
        getItems().forEach(function (el, i) {
          el.id = "shop-search-opt-" + i;
        });
        setActive(-1);
      }

      function open() {
        if (input.value.trim()) {
          close();
          return;
        }
        renderPopover();
        if (!popover.innerHTML) {
          close();
          return;
        }
        popover.hidden = false;
        input.setAttribute("aria-expanded", "true");
      }

      function close(closeOpts) {
        if (!popover.hidden) {
          popover.hidden = true;
        }
        input.setAttribute("aria-expanded", "false");
        setActive(-1);
        if (closeOpts && closeOpts.restoreFocus && typeof input.focus === "function") {
          input.focus();
        }
      }

      popover.addEventListener("mousedown", function (e) {
        if (e.target.closest("button")) e.preventDefault();
      });

      popover.addEventListener("click", function (e) {
        var clearBtn = e.target.closest(".search-recent-clear");
        if (clearBtn) {
          e.preventDefault();
          if (typeof gs.clearRecentSearches === "function") gs.clearRecentSearches();
          renderPopover();
          if (typeof input.focus === "function") input.focus();
          return;
        }
        var chip = e.target.closest(".search-chip");
        if (chip) {
          e.preventDefault();
          var query = chip.getAttribute("data-search-query") || chip.textContent.trim();
          close();
          if (onSelectQuery) onSelectQuery(query);
        }
      });

      input.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          if (!popover.hidden) {
            e.preventDefault();
            close({ restoreFocus: true });
          }
          return;
        }
        if (e.key === "Tab") {
          if (!popover.hidden) close();
          return;
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          if (popover.hidden) {
            if (!input.value.trim()) {
              open();
            } else {
              return;
            }
          }
          var items = getItems();
          if (!items.length) return;
          e.preventDefault();
          var nextIdx =
            e.key === "ArrowDown"
              ? (activeIdx + 1) % items.length
              : activeIdx <= 0
                ? items.length - 1
                : activeIdx - 1;
          setActive(nextIdx);
          return;
        }
        if (e.key === "Enter" && !popover.hidden && activeIdx >= 0) {
          var current = getItems()[activeIdx];
          if (current) {
            e.preventDefault();
            var selected = current.getAttribute("data-search-query") || current.textContent.trim();
            close();
            if (onSelectQuery) onSelectQuery(selected);
          }
        }
      });

      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("click", function (e) {
          if (!popover.hidden && form && !form.contains(e.target)) {
            close();
          }
        });
      }

      var api = { open: open, close: close, refresh: renderPopover };
      popover._ylShopPopoverApi = api;
      return api;
    }

    function openQuizFromNoResults(e) {
      var trigger = byId("shop-quiz-entry-link") || byId("open-apothecary-quiz-btn");
      if (trigger) {
        e.preventDefault();
        trigger.click();
      }
    }

    return {
      syncNoResults: syncNoResults,
      recordSearch: recordSearch,
      initPopover: initPopover,
      openQuizFromNoResults: openQuizFromNoResults
    };
  }

  if (root) root.YL_SHOP_SEARCH_UI = makeShopSearchUi;
  if (typeof module !== "undefined" && module.exports) module.exports = makeShopSearchUi;
})(typeof window !== "undefined" ? window : null);
