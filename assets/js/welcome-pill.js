/* global module */
/**
 * @fileoverview Deferred Welcome 10% Off floating teaser pill and modal opener.
 *
 * Loaded after initial paint by main.js only when welcomeOffer.enabled === true
 * and the visitor is not on a suppressed path, dismissed, or subscribed — or on
 * demand when a [data-welcome-trigger] button (such as the announcement bar CTA)
 * is clicked.
 *
 * Publishes window.YL_WELCOME_PILL (called once by main.js). In Node (unit
 * tests) main.js imports it with require("./welcome-pill.js").
 */
(function (root) {
  "use strict";

  function makeWelcomePill(S) {
    S = S || {};
    var byId = S.byId;
    var dismissWelcomePill = S.dismissWelcomePill;
    var isNewsletterSubscribed = S.isNewsletterSubscribed;
    var isWelcomePillDismissed = S.isWelcomePillDismissed;
    var isWelcomePillSuppressedPath = S.isWelcomePillSuppressedPath;
    var lazyLoadFail = S.lazyLoadFail;
    var loadLazyModule = S.loadLazyModule;
    var loadLazyStylesheet = S.loadLazyStylesheet;
    var submitNewsletterForm = S.submitNewsletterForm;
    var trapDialogTabFocus = S.trapDialogTabFocus;

    var welcomeModal = null;
    var pendingWelcomeReqId = 0;

    function openWelcomeModal(opener) {
      if (welcomeModal) {
        welcomeModal.open(opener);
        return;
      }
      var reqId = ++pendingWelcomeReqId;
      Promise.all([
        loadLazyModule("welcome-modal", "YL_WELCOME_MODAL"),
        loadLazyModule("modules/a11y-modal", "YL_A11yModal").catch(function () {
          return null;
        }),
        loadLazyStylesheet("welcome-modal").catch(function () {})
      ])
        .then(function (res) {
          var fn = res[0];
          if (!welcomeModal && typeof fn === "function") {
            welcomeModal = fn({
              byId: byId,
              submitNewsletterForm: submitNewsletterForm,
              trapDialogTabFocus: trapDialogTabFocus,
              isNewsletterSubscribed: isNewsletterSubscribed
            });
          }
          if (welcomeModal && reqId === pendingWelcomeReqId) {
            welcomeModal.open(opener);
          }
        })
        .catch(function () {
          if (reqId === pendingWelcomeReqId) lazyLoadFail("open the welcome offer");
        });
    }

    function initWelcomeOfferPill() {
      var siteCfg = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
      var welcomeOffer = siteCfg.welcomeOffer;
      if (!welcomeOffer || welcomeOffer.enabled !== true) return null;
      if (isWelcomePillSuppressedPath(window.location && window.location.pathname)) return null;
      if (isNewsletterSubscribed() || isWelcomePillDismissed()) return null;
      var existing = byId("yl-welcome-pill");
      if (existing) return existing;

      var pillLabel =
        typeof welcomeOffer.pillLabel === "string" && welcomeOffer.pillLabel.trim()
          ? welcomeOffer.pillLabel.trim()
          : "Get 10% Off";

      var pill = document.createElement("div");
      pill.id = "yl-welcome-pill";
      pill.className = "yl-welcome-pill";
      pill.setAttribute("role", "region");
      pill.setAttribute("aria-label", "First-order discount offer");

      var trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "yl-welcome-pill-trigger";
      trigger.setAttribute("data-welcome-trigger", "pill");
      trigger.setAttribute("aria-haspopup", "dialog");
      trigger.textContent = pillLabel;

      var dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.className = "yl-welcome-pill-dismiss";
      dismiss.setAttribute("aria-label", "Dismiss 10% off teaser");
      dismiss.innerHTML =
        '<svg class="yl-icon" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12"/></svg>';
      dismiss.addEventListener("click", function (e) {
        e.preventDefault();
        dismissWelcomePill();
      });

      pill.appendChild(trigger);
      pill.appendChild(dismiss);
      if (typeof loadLazyStylesheet === "function") {
        Promise.resolve(loadLazyStylesheet("welcome-pill")).catch(function () {});
      }
      if (document.body) document.body.appendChild(pill);
      return pill;
    }

    return {
      openWelcomeModal: openWelcomeModal,
      initWelcomeOfferPill: initWelcomeOfferPill
    };
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeWelcomePill;
  }
  if (root) {
    root.YL_WELCOME_PILL = makeWelcomePill;
  }
})(typeof window !== "undefined" ? window : null);
