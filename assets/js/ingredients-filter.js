/**
 * @fileoverview Progressive-enhancement text and allergen filter for /ingredients.html.
 * Without JavaScript, #ingredientsFilterBar stays hidden and all 65 static
 * ingredient cards, allergen legend links, and A-Z jump anchors remain fully
 * visible and usable. Reads live textContent on every filter pass so Spanish
 * translations applied by translator.js remain searchable.
 */
(function () {
  "use strict";

  function byId(id) {
    return document.getElementById(id);
  }

  function initIngredientsFilter() {
    if (typeof document === "undefined") return;
    var toolbar = byId("ingredientsFilterBar");
    if (!toolbar) return;

    var cards = Array.from(document.querySelectorAll(".ingredient-card"));
    var sections = Array.from(document.querySelectorAll(".glossary-letter-section"));
    if (!cards.length) return;

    var searchInput = byId("ingredientSearchInput");
    var statusEl = byId("ingredientsFilterStatus");
    var emptyEl = byId("ingredientsEmptyState");
    var resetBtn = byId("ingredientsResetBtn");
    var pills = Array.from(toolbar.querySelectorAll("[data-allergen-filter]"));
    var azLinks = Array.from(document.querySelectorAll("a.az-link[data-letter]"));

    var activeAllergen = "all";
    var query = "";

    function syncPills() {
      pills.forEach(function (btn) {
        var isActive = (btn.getAttribute("data-allergen-filter") || "all") === activeAllergen;
        btn.classList.toggle("active", isActive);
        btn.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
    }

    function updateCount(visibleCount, totalCount) {
      if (!statusEl) return;
      var tplKey = totalCount === 1 ? "tpl.ingredientsShowingOne" : "tpl.ingredientsShowing";
      var vars = { visible: visibleCount, total: totalCount };
      var fallbackEn =
        "Showing " +
        visibleCount +
        " of " +
        totalCount +
        (totalCount === 1 ? " ingredient" : " ingredients");
      statusEl.textContent = fallbackEn;
      statusEl.setAttribute("data-i18n-tpl", tplKey);
      statusEl.setAttribute("data-i18n-vars", JSON.stringify(vars));
      statusEl.__ylOriginalText = undefined;
      var tx = typeof window !== "undefined" ? window.YL_TRANSLATOR : null;
      if (tx && typeof tx.translateNode === "function") {
        tx.translateNode(statusEl, tx.getCurrentLanguage());
      } else if (typeof window !== "undefined" && typeof window.YL_T === "function") {
        var rendered = window.YL_T(tplKey, vars);
        if (typeof rendered === "string" && rendered && rendered !== tplKey) {
          statusEl.textContent = rendered;
        }
      }
    }

    function applyFilter() {
      var q = query.trim().toLowerCase();
      var visibleTotal = 0;

      cards.forEach(function (card) {
        var rawAllergens = (card.getAttribute("data-allergens") || "").trim();
        var allergenList = rawAllergens ? rawAllergens.split(",") : [];
        var allergenMatch = activeAllergen === "all" || allergenList.indexOf(activeAllergen) !== -1;
        var textMatch = !q || (card.textContent || "").toLowerCase().indexOf(q) !== -1;
        var show = allergenMatch && textMatch;
        card.hidden = !show;
        if (show) visibleTotal++;
      });

      var activeLetters = {};
      sections.forEach(function (section) {
        var hasVisible = Boolean(section.querySelector(".ingredient-card:not([hidden])"));
        section.hidden = !hasVisible;
        if (hasVisible) {
          var letter = section.getAttribute("data-letter");
          if (letter) activeLetters[letter] = true;
        }
      });

      azLinks.forEach(function (link) {
        var letter = link.getAttribute("data-letter");
        var available = Boolean(letter && activeLetters[letter]);
        link.classList.toggle("is-empty", !available);
        if (!available) link.classList.remove("active");
      });

      updateCount(visibleTotal, cards.length);
      if (emptyEl) emptyEl.hidden = visibleTotal > 0;
    }

    function resetFilters(focusInput) {
      activeAllergen = "all";
      query = "";
      if (searchInput) searchInput.value = "";
      syncPills();
      applyFilter();
      if (focusInput && searchInput && typeof searchInput.focus === "function") {
        searchInput.focus();
      }
    }

    function decodeHashId(raw) {
      try {
        return decodeURIComponent(raw.slice(1));
      } catch {
        return "";
      }
    }

    function revealHashTarget(hashValue) {
      var raw =
        typeof hashValue === "string" ? hashValue : (window.location && window.location.hash) || "";
      if (!raw || raw.charAt(0) !== "#") return;
      var id = decodeHashId(raw);
      if (!id) return;
      var target = byId(id);
      if (!target) return;
      var section = target.closest ? target.closest(".glossary-letter-section") : null;
      if (target.hidden || (section && section.hidden)) {
        resetFilters(false);
        if (typeof target.scrollIntoView === "function") {
          target.scrollIntoView({ block: "start" });
        }
      }
    }

    pills.forEach(function (btn) {
      btn.addEventListener("click", function () {
        activeAllergen = btn.getAttribute("data-allergen-filter") || "all";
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

    azLinks.forEach(function (link) {
      link.addEventListener("click", function () {
        azLinks.forEach(function (l) {
          l.classList.toggle("active", l === link);
        });
        revealHashTarget(link.getAttribute("href"));
      });
    });

    document.addEventListener("click", function (e) {
      var anchor =
        e.target && e.target.closest
          ? e.target.closest(".ingredient-card-xref a, .ingredients-legend-item")
          : null;
      if (anchor) {
        revealHashTarget(anchor.getAttribute("href"));
      }
    });

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("hashchange", function () {
        revealHashTarget();
      });
    }

    toolbar.hidden = false;
    syncPills();
    applyFilter();
    revealHashTarget();
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", initIngredientsFilter);
    } else {
      initIngredientsFilter();
    }
  }
})();
