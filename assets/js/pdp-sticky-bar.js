/* global module */
/**
 * @fileoverview Lazy-loaded mobile sticky add-to-cart bottom bar for Product Detail Pages.
 * Loaded on demand by assets/js/pdp-engine.js via YL_UTILS.loadModule only when the
 * viewport matches (max-width: 767px) and #pdpStickyBar exists (or synchronously via
 * CommonJS in Node unit tests).
 */
((root) => {
  "use strict";

  function init(stickyBar, deps) {
    if (typeof document === "undefined" || !stickyBar || stickyBar._ylStickyInit) return;
    stickyBar._ylStickyInit = true;
    deps = deps || {};
    var byId = deps.byId || ((id) => document.getElementById(id));
    var qs = deps.qs || ((sel) => document.querySelector(sel));
    var getHdrBottom = deps.getHdrBottom || (() => 0);
    var watchHeaderBottom = deps.watchHeaderBottom || ((cb) => cb(0));
    var loadA11yModal = deps.loadA11yModal;
    var trapDialogTabFocus = deps.trapDialogTabFocus || (() => {});
    var syncVariant = deps.syncVariant || (() => {});
    var setCtaRewatch = deps.setCtaRewatch || (() => {});

    /* The bar is 65-141px tall depending on its variant control; the body
     reserve was a fixed 72px, so on narrow phones the bar sat over the last
     footer line for good. Measure it instead. */
    function syncStickyReserve() {
      var isVisible = stickyBar.classList.contains("is-visible");
      var h = isVisible ? stickyBar.offsetHeight || 0 : 0;
      /* At >=768px the bar is display:none (offsetHeight === 0), and while the
       bar is hidden (initial load or primary CTA in view) no reserve is
       needed; clear inline bottom padding and --pdp-sticky-h so nothing
       leaves stale dead space under the PDP footer. */
      if (!h) {
        document.body.style.paddingBottom = "";
        document.documentElement.style.removeProperty("--pdp-sticky-h");
        return;
      }
      document.body.style.paddingBottom = h + 12 + "px";
      /* For whatever else is pinned to the bottom edge (styles.css lifts the
       compare tray and the update toast, and reserves root scroll-padding-bottom,
       using this measured height). */
      document.documentElement.style.setProperty("--pdp-sticky-h", h + "px");
    }

    /* Show the sticky bar on mobile only after the shopper scrolls past the
     primary buy button (or #giftCardConfigurator on the gift card PDP) above
     the sticky header. Keeping it hidden on initial load avoids clipping
     above-the-fold variant pills and prevents bottom chrome stacking before
     scrolling. What is watched is the button itself, not the .pdp-actions
     row around it: "on screen" means at least 60% of the button is visible
     below the sticky header, so the bar and real button never double up. */
    var stickyAddLink = stickyBar.querySelector(".pdp-sticky-add-btn");
    var isGiftCardAnchor =
      !!stickyAddLink &&
      typeof stickyAddLink.getAttribute === "function" &&
      stickyAddLink.getAttribute("href") === "#giftCardConfigurator";

    function findPrimaryCta() {
      if (isGiftCardAnchor) {
        var configurator = byId("giftCardConfigurator");
        if (configurator) return configurator;
      }
      return (
        qs(".pdp-actions .pdp-cta-btn:not([hidden])") ||
        qs(".pdp-actions .pdp-cta-btn") ||
        qs(".pdp-actions") ||
        qs(".pdp-cta-btn") ||
        qs(".pdp-details")
      );
    }
    var primaryCta = findPrimaryCta();
    var ctaObserver = null;
    var observedHeaderBottom = -1;

    var stickyTrigger = stickyBar.querySelector(".pdp-sticky-variant-trigger");
    var stickySheet = stickyBar.querySelector(".pdp-sticky-variant-sheet");
    var stickySheetClose = stickyBar.querySelector(".pdp-sticky-variant-sheet-close");
    var stickyGroup = stickyBar.querySelector(".pdp-sticky-variant-group");
    var stickySelect = stickyBar.querySelector(".pdp-sticky-variant-select");
    var mainSelect = qs(".pdp-details .variant-select");

    function setStickySheetOpen(open, restoreFocus) {
      if (!stickySheet || !stickyTrigger) return;
      stickySheet.hidden = !open;
      stickyTrigger.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) {
        loadA11yModal?.();
        var target =
          (stickyGroup &&
            stickyGroup.querySelector('input[type="radio"]:checked:not(:disabled)')) ||
          (stickyGroup && stickyGroup.querySelector('input[type="radio"]:not(:disabled)')) ||
          stickySheetClose;
        target?.focus?.();
      } else if (restoreFocus && typeof stickyTrigger.focus === "function") {
        stickyTrigger.focus();
      }
    }

    function isStickyViewport() {
      if (typeof window === "undefined") return true;
      var h = window.innerHeight;
      return window.innerWidth < 768 && (typeof h !== "number" || h === 0 || h > 500);
    }

    var stickyCssHref = "/assets/css/pdp-sticky-bar.css";
    var stickyWantVisible = false;

    function applyStickyVisible() {
      if (!stickyWantVisible || !isStickyViewport()) return;
      stickyBar.classList.add("is-visible");
      syncStickyReserve();
      stickyBar.setAttribute("aria-hidden", "false");
    }

    function setStickyVisible(show) {
      if (show && isStickyViewport()) {
        stickyWantVisible = true;
        if (typeof window !== "undefined" && typeof window.YL_ENSURE_CSS === "function") {
          var m = stickySheet && !window.YL_A11yModal && loadA11yModal?.();
          window.YL_ENSURE_CSS(
            stickyCssHref,
            m ? () => m.then(applyStickyVisible) : applyStickyVisible
          );
        } else {
          applyStickyVisible();
        }
      } else {
        stickyWantVisible = false;
        setStickySheetOpen(false, false);
        stickyBar.classList.remove("is-visible");
        stickyBar.setAttribute("aria-hidden", "true");
        syncStickyReserve();
      }
    }

    function observePrimaryCta(headerBottom) {
      if (!primaryCta || typeof IntersectionObserver === "undefined") return;
      if (typeof headerBottom !== "number" || headerBottom < 0) {
        headerBottom = getHdrBottom() >= 0 ? getHdrBottom() : 0;
      }
      if (ctaObserver && headerBottom === observedHeaderBottom) return;
      if (ctaObserver) ctaObserver.disconnect();
      observedHeaderBottom = headerBottom;
      var useConfiguratorThreshold =
        isGiftCardAnchor && primaryCta && primaryCta.id === "giftCardConfigurator";
      ctaObserver = new IntersectionObserver(
        function (entries) {
          var replaced = false;
          entries.forEach(function (entry) {
            /* applyLiveStockToPdp swaps a sold-out page's button for an inert
             one. The observer would go on reporting the detached button as
             off screen for ever, so pick up the one that replaced it. */
            if (entry.target && entry.target.isConnected === false) {
              replaced = true;
              return;
            }
            var isMobile = isStickyViewport();
            var ctaOnScreen = useConfiguratorThreshold
              ? entry.isIntersecting
              : entry.isIntersecting && entry.intersectionRatio >= 0.6;
            var scrolledPastCta = Boolean(
              entry.boundingClientRect && entry.boundingClientRect.top < headerBottom
            );
            setStickyVisible(isMobile && !ctaOnScreen && scrolledPastCta);
          });
          if (replaced) {
            primaryCta = findPrimaryCta();
            observedHeaderBottom = -1;
            observePrimaryCta(getHdrBottom() >= 0 ? getHdrBottom() : 0);
          }
        },
        {
          threshold: useConfiguratorThreshold ? 0 : [0, 0.6],
          rootMargin: "-" + headerBottom + "px 0px 0px 0px"
        }
      );
      ctaObserver.observe(primaryCta);
    }
    watchHeaderBottom(observePrimaryCta);

    /* IntersectionObserver does not fire when a fast scroll or anchor jump
     moves primaryCta from below the fold directly above the viewport (0 -> 0)
     or back to top; a rAF-throttled passive scroll check covers those jumps. */
    var stickyScrollRaf = 0;
    function syncStickyFromPosition() {
      stickyScrollRaf = 0;
      if (!primaryCta || !primaryCta.isConnected) return;
      if (typeof primaryCta.getBoundingClientRect !== "function") return;
      var rect = primaryCta.getBoundingClientRect();
      var vh = typeof window !== "undefined" ? window.innerHeight || 0 : 0;
      var hb =
        observedHeaderBottom >= 0 ? observedHeaderBottom : getHdrBottom() >= 0 ? getHdrBottom() : 0;
      var seen = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, hb));
      var ratio = rect.height > 0 ? seen / rect.height : 0;
      var isIntersecting = seen > 0;
      var isMobile = isStickyViewport();
      var useCfg = isGiftCardAnchor && primaryCta.id === "giftCardConfigurator";
      var ctaOnScreen = useCfg ? isIntersecting : isIntersecting && ratio >= 0.6;
      setStickyVisible(isMobile && !ctaOnScreen && rect.top < hb);
    }
    window.addEventListener(
      "scroll",
      function () {
        if (stickyScrollRaf) return;
        stickyScrollRaf =
          typeof window.requestAnimationFrame === "function"
            ? window.requestAnimationFrame(syncStickyFromPosition)
            : setTimeout(syncStickyFromPosition, 16);
      },
      { passive: true }
    );
    /* Selling out swaps the page's button. If the old one was off screen the
     observer had nothing more to report, and the bar stayed up over the new
     one: two "Sold Out" at once (live audit 2026-12-11). */
    setCtaRewatch(function () {
      var next = findPrimaryCta();
      if (primaryCta && primaryCta.isConnected && primaryCta === next) return;
      primaryCta = next;
      observedHeaderBottom = -1;
      observePrimaryCta(getHdrBottom() >= 0 ? getHdrBottom() : 0);
    });

    window.addEventListener(
      "resize",
      function () {
        if (!isStickyViewport()) {
          setStickyVisible(false);
        } else {
          syncStickyFromPosition();
          syncStickyReserve();
        }
      },
      { passive: true }
    );

    if (stickyTrigger && stickySheet) {
      stickyTrigger.addEventListener("click", function () {
        setStickySheetOpen(stickySheet.hidden, false);
      });
      if (stickySheetClose) {
        stickySheetClose.addEventListener("click", function () {
          setStickySheetOpen(false, true);
        });
      }
      stickySheet.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          e.preventDefault();
          setStickySheetOpen(false, true);
        } else if (e.key === "Tab") {
          trapDialogTabFocus(e, stickySheet);
        } else if ((e.key === "Enter" || e.key === " ") && e.target && e.target.type === "radio") {
          e.preventDefault();
          if (!e.target.disabled && !e.target.checked) {
            e.target.checked = true;
            syncVariant(e.target, stickyGroup, mainSelect);
          }
          setStickySheetOpen(false, true);
        }
      });
      document.addEventListener("keydown", function (e) {
        if (e.key !== "Escape" || stickySheet.hidden) return;
        e.preventDefault();
        setStickySheetOpen(false, true);
      });
      document.addEventListener("click", function (e) {
        if (stickySheet.hidden) return;
        if (stickySheet.contains(e.target) || stickyTrigger.contains(e.target)) return;
        setStickySheetOpen(false, false);
      });
    }

    if (stickyGroup) {
      stickyGroup.addEventListener("change", function (e) {
        var radio = e.target;
        if (!radio || radio.type !== "radio" || !radio.checked) return;
        syncVariant(radio, stickyGroup, mainSelect);
      });
      stickyGroup.addEventListener("click", function (e) {
        if (!(e.detail > 0) || !stickySheet || stickySheet.hidden) return;
        var opt = e.target?.closest?.(".pdp-variant-option");
        if (!opt) return;
        var radio = opt.querySelector ? opt.querySelector('input[type="radio"]') : null;
        if (!radio || radio.disabled) return;
        if (typeof e.preventDefault === "function") e.preventDefault();
        if (!radio.checked) {
          radio.checked = true;
          syncVariant(radio, stickyGroup, mainSelect);
        }
        setStickySheetOpen(false, true);
      });
    }

    if (stickySelect) {
      stickySelect.addEventListener("change", function () {
        var opt = stickySelect.options[stickySelect.selectedIndex];
        syncVariant(opt, stickySelect, mainSelect);
      });
    }
  }

  var api = { init: init };
  root.YL_PDP_STICKY_BAR = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
