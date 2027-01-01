/* global module */
/**
 * @fileoverview On-demand mobile navigation drawer controller.
 * Extracted from assets/js/main.js so initial page loads skip downloading the
 * mobile sheet, preferences controls, focus trap, and viewport listeners until
 * a visitor taps .nav-toggle.
 */
(function (root) {
  "use strict";

  function makeMobileNav(deps) {
    var navToggle = deps.navToggle;
    var navLinks = deps.navLinks;
    var navMQ = deps.navMQ;
    var a11y = deps.a11y;
    var tr = deps.tr;
    var svgAttrs = deps.svgAttrs;
    var currentTheme = deps.currentTheme;
    var applyTheme = deps.applyTheme;
    var rootAbsLink = deps.rootAbsLink;
    var trapDialogTabFocus = deps.trapDialogTabFocus;

    function syncNavSheet(isOpen, header) {
      var docRoot = document.documentElement;
      if (docRoot && docRoot.classList && typeof docRoot.classList.toggle === "function") {
        docRoot.classList.toggle("nav-open", !!isOpen);
      }
      if (!navLinks.style) return;
      if (!isOpen || !header || typeof header.getBoundingClientRect !== "function") {
        navLinks.style.minHeight = "";
        navLinks.style.maxHeight = "";
        return;
      }
      var headerRect = header.getBoundingClientRect();
      if (docRoot && docRoot.style && docRoot.style.setProperty && headerRect.height > 0) {
        docRoot.style.setProperty("--header-h", Math.round(headerRect.height) + "px");
      }
      var viewportH =
        (window.visualViewport && window.visualViewport.height) ||
        window.innerHeight ||
        (docRoot && docRoot.clientHeight) ||
        0;
      var headerBorder = 0;
      if (typeof window.getComputedStyle === "function") {
        headerBorder = parseFloat(window.getComputedStyle(header).borderBottomWidth) || 0;
      }
      var room = Math.round(viewportH - headerRect.bottom + headerBorder);
      if (room > 120) {
        navLinks.style.minHeight = room + "px";
        navLinks.style.maxHeight = room + "px";
      }
    }

    function syncNavInert() {
      var open = navLinks.classList.contains("open");
      var isModal = !!(navMQ.matches && open);
      if (navMQ.matches && !open) {
        navLinks.setAttribute("inert", "");
      } else {
        navLinks.removeAttribute("inert");
      }
      if (isModal) {
        navLinks.setAttribute("data-i18n-aria-label", "nav.mainNavigation");
        navLinks.setAttribute("aria-label", tr("nav.mainNavigation", null, "Main Navigation"));
        navLinks.__ylOriginalAriaLabel = "Main Navigation";
      } else {
        navLinks.removeAttribute("aria-label");
        navLinks.removeAttribute("data-i18n-aria-label");
        delete navLinks.__ylOriginalAriaLabel;
      }
      var header = navLinks?.closest?.("header") ?? null;
      a11y?.setSiblingsInert?.(isModal, [navLinks, navToggle], "data-nav-inert", {
        ancestorAware: true
      });
      syncNavSheet(isModal, header);
    }

    function syncOpenNavSheet() {
      if (!navLinks.classList.contains("open")) return;
      var header = navLinks?.closest?.("header") ?? null;
      syncNavSheet(navMQ.matches, header);
    }

    var menuIconSVG =
      '<svg class="yl-icon" width="20" height="20" ' +
      svgAttrs +
      '><line x1="3" y1="12" x2="21" y2="12"></line><line x1="3" y1="6" x2="21" y2="6"></line><line x1="3" y1="18" x2="21" y2="18"></line></svg>';
    var closeIconSVG =
      '<svg class="yl-icon" width="20" height="20" ' +
      svgAttrs +
      '><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

    function closeNav(restoreFocus) {
      navLinks.classList.remove("open");
      navToggle.setAttribute("aria-expanded", "false");
      navToggle.setAttribute("aria-label", "Open menu");
      navToggle.innerHTML = menuIconSVG;
      syncNavInert();
      if (restoreFocus === true) {
        if (a11y && a11y.restoreOpener) a11y.restoreOpener(navToggle);
        else navToggle.focus();
      }
    }

    function toggle() {
      if (navLinks.classList.contains("open")) {
        closeNav(true);
        return;
      }
      navLinks.classList.add("open");
      navToggle.setAttribute("aria-expanded", "true");
      navToggle.setAttribute("aria-label", "Close menu");
      navToggle.innerHTML = closeIconSVG;
      syncNavInert();
      var firstLink = navLinks.querySelector("a");
      if (firstLink) {
        if (a11y && a11y.focusQuietly) {
          a11y.focusQuietly(firstLink);
        } else {
          try {
            firstLink.focus({ preventScroll: true });
          } catch {
            firstLink.focus();
          }
        }
      }
    }

    if (typeof window.addEventListener === "function") {
      window.addEventListener(
        "resize",
        function () {
          if (navLinks.classList.contains("open")) syncNavInert();
        },
        { passive: true }
      );
    }
    if (window.visualViewport && typeof window.visualViewport.addEventListener === "function") {
      window.visualViewport.addEventListener(
        "resize",
        function () {
          if (navLinks.classList.contains("open")) syncNavInert();
        },
        { passive: true }
      );
    }
    if (typeof navMQ.addEventListener === "function") {
      navMQ.addEventListener("change", function () {
        if (!navMQ.matches && navLinks.classList.contains("open")) {
          closeNav(false);
          return;
        }
        syncNavInert();
      });
    }

    (function addSecondaryNavLinks() {
      if (navLinks.querySelector(".nav-secondary")) return;
      var extras = [
        { href: "/faq.html", label: "FAQ" },
        { href: "/reviews.html", label: "Reviews" },
        { href: "/policies.html", label: "Policies" }
      ];
      var shopLink = navLinks.querySelector('a[href$="shop.html"]');
      var shopLi = shopLink && shopLink.parentNode;
      if (shopLi && shopLi.parentNode === navLinks) {
        var catsLi = document.createElement("li");
        catsLi.className = "nav-secondary nav-shop-cats";
        [
          { hash: "salves", label: "Salves & Balms" },
          { hash: "body", label: "Body & Skin" },
          { hash: "soaks", label: "Soaks" },
          { hash: "gift-sets", label: "Gift Sets" },
          { hash: "apparel", label: "Apparel" }
        ].forEach(function (cat) {
          var chip = document.createElement("a");
          chip.href = rootAbsLink("shop.html#" + cat.hash);
          chip.textContent = cat.label;
          catsLi.appendChild(chip);
        });
        navLinks.insertBefore(catsLi, shopLi.nextSibling);
      }

      var heading = document.createElement("li");
      heading.className = "nav-secondary nav-secondary-heading";
      heading.setAttribute("aria-hidden", "true");
      heading.textContent = "More";
      navLinks.appendChild(heading);
      extras.forEach(function (item) {
        var li = document.createElement("li");
        li.className = "nav-secondary";
        var a = document.createElement("a");
        a.href = item.href;
        a.textContent = item.label;
        li.appendChild(a);
        navLinks.appendChild(li);
      });

      var prefHeading = document.createElement("li");
      prefHeading.className = "nav-secondary nav-secondary-heading";
      prefHeading.setAttribute("aria-hidden", "true");
      prefHeading.textContent = "Preferences";
      navLinks.appendChild(prefHeading);

      var prefsLi = document.createElement("li");
      prefsLi.className = "nav-secondary nav-mobile-prefs";

      var themeRow = document.createElement("div");
      themeRow.className = "nav-mobile-pref-row";
      var themeLabel = document.createElement("span");
      themeLabel.className = "nav-mobile-pref-label";
      themeLabel.textContent = "Appearance";
      var mobileThemeBtn = document.createElement("button");
      mobileThemeBtn.type = "button";
      mobileThemeBtn.className = "theme-toggle nav-mobile-theme-toggle";
      mobileThemeBtn.id = "mobileThemeToggle";
      mobileThemeBtn.setAttribute("role", "switch");
      mobileThemeBtn.setAttribute("aria-checked", currentTheme() === "light" ? "true" : "false");
      mobileThemeBtn.setAttribute("aria-label", "Toggle dark and light mode");
      mobileThemeBtn.innerHTML =
        '<span class="knob" aria-hidden="true">' +
        '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-moon"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>' +
        '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-sun"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>' +
        "</span>";
      mobileThemeBtn.addEventListener("click", function () {
        var next = currentTheme() === "light" ? "dark" : "light";
        try {
          localStorage.setItem("yl-theme", next);
        } catch {
          /* ignore */
        }
        applyTheme(next);
      });
      themeRow.appendChild(themeLabel);
      themeRow.appendChild(mobileThemeBtn);
      prefsLi.appendChild(themeRow);

      var langRow = document.createElement("div");
      langRow.className = "nav-mobile-pref-row";
      var langLabel = document.createElement("label");
      langLabel.className = "nav-mobile-pref-label";
      langLabel.setAttribute("for", "mobileLangSelect");
      langLabel.textContent = "Language";
      var langSelect = document.createElement("select");
      langSelect.id = "mobileLangSelect";
      langSelect.name = "mobile_language";
      langSelect.className = "nav-mobile-lang-select";
      langSelect.setAttribute("translate", "no");

      var langs = (window.YL_TRANSLATOR && window.YL_TRANSLATOR.LANGUAGES) || [
        { code: "en", name: "English" },
        { code: "es", name: "Español" }
      ];
      var activeLang =
        (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.getCurrentLanguage === "function"
          ? window.YL_TRANSLATOR.getCurrentLanguage()
          : (function () {
              try {
                return localStorage.getItem("yl-lang") || "en";
              } catch {
                return "en";
              }
            })()) || "en";
      langs.forEach(function (l) {
        var opt = document.createElement("option");
        opt.value = l.code;
        opt.textContent = l.name;
        opt.setAttribute("lang", l.code);
        if (l.code === activeLang) opt.selected = true;
        langSelect.appendChild(opt);
      });
      var langRequest = 0;
      langSelect.addEventListener("change", function () {
        var select = this;
        if (window.YL_TRANSLATOR && typeof window.YL_TRANSLATOR.setLanguage === "function") {
          var mine = ++langRequest;
          var settle = function (lang) {
            if (mine !== langRequest) return;
            var current =
              typeof window.YL_TRANSLATOR.getCurrentLanguage === "function"
                ? window.YL_TRANSLATOR.getCurrentLanguage()
                : null;
            var resolved = typeof lang === "string" && lang ? lang : current;
            if (resolved && select.value !== resolved) select.value = resolved;
          };
          var result;
          try {
            result = window.YL_TRANSLATOR.setLanguage(select.value);
          } catch {
            result = null;
          }
          Promise.resolve(result).then(settle, function () {
            settle(null);
          });
        } else {
          try {
            localStorage.setItem("yl-lang", this.value);
          } catch {
            /* ignore */
          }
        }
      });
      document.addEventListener("yl-language-changed", function (e) {
        if (e.detail && e.detail.lang) {
          langSelect.value = e.detail.lang;
        }
        if (navMQ.matches && navLinks.classList.contains("open")) {
          navLinks.setAttribute("aria-label", tr("nav.mainNavigation", null, "Main Navigation"));
        }
      });
      langRow.appendChild(langLabel);
      langRow.appendChild(langSelect);
      prefsLi.appendChild(langRow);

      navLinks.appendChild(prefsLi);

      if (
        activeLang !== "en" &&
        window.YL_TRANSLATOR &&
        typeof window.YL_TRANSLATOR.translateTree === "function"
      ) {
        window.YL_TRANSLATOR.translateTree(navLinks, activeLang);
      }
    })();

    navLinks.querySelectorAll("a").forEach(function (a) {
      a.addEventListener("click", function () {
        closeNav(false);
      });
    });

    document.addEventListener("keydown", function (e) {
      if (e.key !== "Tab") return;
      if (!navMQ.matches || !navLinks.classList.contains("open")) return;
      trapDialogTabFocus(e, navLinks, { extraStops: [navToggle] });
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && navMQ.matches && navLinks.classList.contains("open")) {
        closeNav(true);
      }
    });
    document.addEventListener("click", function (e) {
      if (
        navLinks.classList.contains("open") &&
        !navLinks.contains(e.target) &&
        !navToggle.contains(e.target)
      ) {
        closeNav(false);
      }
    });

    return {
      toggle: toggle,
      closeNav: closeNav,
      syncNavInert: syncNavInert,
      syncOpenNavSheet: syncOpenNavSheet
    };
  }

  if (root) root.YL_MOBILE_NAV = makeMobileNav;
  if (typeof module !== "undefined" && module.exports) module.exports = makeMobileNav;
})(typeof window !== "undefined" ? window : globalThis);
