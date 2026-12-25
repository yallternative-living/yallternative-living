/**
 * @fileoverview Progressive-enhancement FAQ category + live-text filter (faq.html only).
 * Without JavaScript, #faqFilters stays hidden and all static Q&A blocks
 * remain visible. Reads live textContent on every filter pass so Spanish
 * translations applied by translator.js remain searchable.
 */
(function () {
  "use strict";

  function byId(id) {
    return document.getElementById(id);
  }

  function initFaqFilter() {
    if (typeof document === "undefined") return;
    var toolbar = byId("faqFilters");
    if (!toolbar) return;
    var container = toolbar.closest ? toolbar.closest(".contact-faq") : toolbar.parentNode;
    if (!container) return;

    var blocks = Array.prototype.slice.call(container.querySelectorAll('[id^="faq-"]'));
    if (!blocks.length) return;

    var items = blocks.map(function (el) {
      var next = el.nextElementSibling;
      var hr = next && next.tagName === "HR" ? next : null;
      return {
        el: el,
        hr: hr,
        category: el.getAttribute("data-faq-category") || "General"
      };
    });

    var searchInput = byId("faqSearchInput");
    var countEl = byId("faqFilterCount");
    var emptyEl = byId("faqEmptyState");
    var resetBtn = byId("faqResetBtn");
    var pills = Array.prototype.slice.call(toolbar.querySelectorAll("[data-faq-filter]"));

    var activeCategory = "all";
    var query = "";

    function syncPills() {
      pills.forEach(function (btn) {
        var isActive = (btn.getAttribute("data-faq-filter") || "all") === activeCategory;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
    }

    function applyFilter() {
      var q = query.trim().toLowerCase();
      var visible = [];
      items.forEach(function (item) {
        var catMatch = activeCategory === "all" || item.category === activeCategory;
        var textMatch = !q || (item.el.textContent || "").toLowerCase().indexOf(q) !== -1;
        var show = catMatch && textMatch;
        item.el.hidden = !show;
        if (item.hr) item.hr.hidden = true;
        if (show) visible.push(item);
      });
      for (var i = 0; i < visible.length - 1; i++) {
        if (visible[i].hr) visible[i].hr.hidden = false;
      }
      if (countEl) {
        var total = items.length;
        var tplKey = total === 1 ? "tpl.faqShowingOne" : "tpl.faqShowing";
        var vars = { visible: visible.length, total: total };
        var fallbackEn =
          "Showing " + visible.length + " of " + total + (total === 1 ? " question" : " questions");
        countEl.textContent = fallbackEn;
        countEl.setAttribute("data-i18n-tpl", tplKey);
        countEl.setAttribute("data-i18n-vars", JSON.stringify(vars));
        countEl.__ylOriginalText = undefined;
        var tx = typeof window !== "undefined" ? window.YL_TRANSLATOR : null;
        if (tx && typeof tx.translateNode === "function") {
          tx.translateNode(countEl, tx.getCurrentLanguage());
        } else if (typeof window !== "undefined" && typeof window.YL_T === "function") {
          var rendered = window.YL_T(tplKey, vars);
          if (typeof rendered === "string" && rendered && rendered !== tplKey) {
            countEl.textContent = rendered;
          }
        }
      }
      if (emptyEl) {
        emptyEl.hidden = visible.length > 0;
      }
    }

    function resetFilters(focusInput) {
      activeCategory = "all";
      query = "";
      if (searchInput) searchInput.value = "";
      syncPills();
      applyFilter();
      if (focusInput && searchInput && typeof searchInput.focus === "function") {
        searchInput.focus();
      }
    }

    function revealHashTarget(hashValue) {
      var raw =
        typeof hashValue === "string" ? hashValue : (window.location && window.location.hash) || "";
      if (!/^#faq-\d+$/.test(raw)) return;
      var target = byId(raw.slice(1));
      if (!target) return;
      if (target.hidden || activeCategory !== "all" || query.trim()) {
        resetFilters(false);
        if (typeof target.scrollIntoView === "function") {
          target.scrollIntoView({ block: "start" });
        }
      }
    }

    pills.forEach(function (btn) {
      btn.addEventListener("click", function () {
        activeCategory = btn.getAttribute("data-faq-filter") || "all";
        syncPills();
        applyFilter();
      });
    });

    if (searchInput) {
      searchInput.addEventListener("input", function () {
        query = searchInput.value || "";
        applyFilter();
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener("click", function () {
        resetFilters(true);
      });
    }

    var pageIndex = container.querySelector("nav.page-index");
    if (pageIndex) {
      pageIndex.addEventListener("click", function (e) {
        var link = e.target && e.target.closest ? e.target.closest('a[href^="#faq-"]') : null;
        if (link) {
          revealHashTarget(link.getAttribute("href"));
        }
      });
    }

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("hashchange", function () {
        revealHashTarget();
      });
    }

    document.addEventListener("yl-language-changed", function () {
      applyFilter();
    });

    toolbar.hidden = false;
    syncPills();
    applyFilter();
    revealHashTarget();
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", initFaqFilter);
    } else {
      initFaqFilter();
    }
  }
})();
