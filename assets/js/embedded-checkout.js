/* global module, require */
/**
 * @fileoverview Stripe's embedded checkout: loads Stripe.js, opens the dialog
 * and mounts the form in it.
 *
 * Only a shop with a publishable key set in the CMS (site.stripePublishableKey)
 * ever needs this, so cart.js fetches it at that moment instead of every page
 * carrying it. Without a key checkout goes to Stripe's hosted page and this
 * file is never requested. In Node (the unit tests) cart.js require()s it.
 */
(function (root) {
  "use strict";

  var utils =
    (root && root.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./storefront-utils.js")
      : {});
  function loadCheckoutUtils() {
    var w = typeof window !== "undefined" ? window : root;
    var cu = (w && w.YL_CHECKOUT_UTILS) || (root && root.YL_CHECKOUT_UTILS);
    if (cu) return Promise.resolve(cu);
    var u = (w && w.YL_UTILS) || utils;
    if (u && typeof u.loadModule === "function") {
      return u.loadModule("checkout-utils", "YL_CHECKOUT_UTILS").catch(function (e) {
        throw e instanceof Error && e.message !== "Unavailable"
          ? e
          : new Error("Checkout utilities unavailable");
      });
    }
    if (typeof module !== "undefined" && module.exports && typeof require === "function") {
      return Promise.resolve(require("./checkout-utils.js"));
    }
    return Promise.reject(new Error("Checkout utilities unavailable"));
  }
  var activeEmbeddedCheckout = null;
  var embeddedDialogEl = null;

  function destroyActiveEmbeddedCheckout() {
    if (activeEmbeddedCheckout) {
      try {
        if (typeof activeEmbeddedCheckout.destroy === "function") {
          activeEmbeddedCheckout.destroy();
        }
      } catch {
        /* ignore cleanup errors */
      }
      activeEmbeddedCheckout = null;
    }
  }

  function getA11y() {
    if (root && root.YL_A11y) return root.YL_A11y;
    if (typeof window !== "undefined" && window.YL_A11y) return window.YL_A11y;
    return null;
  }

  function focusFallbackElement(el) {
    if (!el || typeof el.focus !== "function") return false;
    if (el.isConnected === false || el.disabled || el.hidden) return false;
    if (typeof el.closest === "function" && el.closest("[hidden], [inert], [aria-hidden='true']")) {
      return false;
    }
    if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) return false;
    try {
      el.focus({ preventScroll: true });
    } catch {
      try {
        el.focus();
      } catch {
        return false;
      }
    }
    return true;
  }

  var lastOpenerEl = null;
  var fallbackOpenerEl = null;

  function restoreDialogOpenerFocus() {
    var primary = lastOpenerEl;
    var secondary = fallbackOpenerEl;
    lastOpenerEl = null;
    fallbackOpenerEl = null;
    if (!primary && !secondary) return;
    var a11y = getA11y();
    if (a11y && typeof a11y.restoreFocus === "function") {
      a11y.restoreFocus(primary, {
        fallback: [
          secondary,
          ".cart-toggle",
          "[data-yl-cart-open]",
          "[data-cart-open]",
          ".yl-cart-fab"
        ]
      });
      return;
    }
    if (focusFallbackElement(primary)) return;
    if (focusFallbackElement(secondary)) return;
    if (typeof document !== "undefined") {
      focusFallbackElement(
        document.querySelector(".cart-toggle, [data-yl-cart-open], [data-cart-open], .yl-cart-fab")
      );
    }
  }

  function ensureEmbeddedCheckoutDialog() {
    if (embeddedDialogEl) return embeddedDialogEl;
    embeddedDialogEl = document.createElement("dialog");
    embeddedDialogEl.className = "yl-embedded-checkout-dialog";
    embeddedDialogEl.id = "ylEmbeddedCheckoutDialog";
    embeddedDialogEl.setAttribute("aria-label", "Secure checkout");
    embeddedDialogEl.innerHTML =
      '<div class="yl-embedded-checkout-head">' +
      '  <h2 class="yl-embedded-checkout-title">Secure Checkout</h2>' +
      '  <button type="button" class="yl-embedded-checkout-close" aria-label="Close checkout">&times;</button>' +
      "</div>" +
      '<div class="yl-embedded-checkout-mount" id="ylEmbeddedCheckoutMount"></div>';
    document.body.appendChild(embeddedDialogEl);

    var closeBtn = embeddedDialogEl.querySelector(".yl-embedded-checkout-close");
    if (closeBtn) {
      closeBtn.addEventListener("click", function () {
        destroyActiveEmbeddedCheckout();
        if (typeof embeddedDialogEl.close === "function") {
          embeddedDialogEl.close();
          restoreDialogOpenerFocus();
        } else {
          embeddedDialogEl.removeAttribute("open");
          restoreDialogOpenerFocus();
        }
      });
    }
    embeddedDialogEl.addEventListener("close", function () {
      destroyActiveEmbeddedCheckout();
      restoreDialogOpenerFocus();
    });
    return embeddedDialogEl;
  }

  /**
   * @param {{pk: string, clientSecret: string, onReady: function(), opener?: !Element}} opts
   * @return {!Promise<{mode: string, checkout: !Object, dialog: !Element}>}
   */
  function open(opts) {
    var capturedOpener =
      (opts && opts.opener) || (typeof document !== "undefined" ? document.activeElement : null);
    if (
      capturedOpener &&
      typeof document !== "undefined" &&
      (capturedOpener === document.body || capturedOpener === document.documentElement)
    ) {
      capturedOpener = null;
    }

    return loadCheckoutUtils()
      .then(function (coUtils) {
        return coUtils.loadStripeJs();
      })
      .then(function (StripeCtor) {
        var stripe = StripeCtor(opts.pk);
        if (!stripe || typeof stripe.initEmbeddedCheckout !== "function") {
          throw new Error("Stripe initEmbeddedCheckout unavailable");
        }
        return stripe.initEmbeddedCheckout({ clientSecret: opts.clientSecret });
      })
      .then(function (embeddedCheckout) {
        destroyActiveEmbeddedCheckout();
        activeEmbeddedCheckout = embeddedCheckout;
        var dlg = ensureEmbeddedCheckoutDialog();
        var mountEl = dlg.querySelector("#ylEmbeddedCheckoutMount");
        if (mountEl) mountEl.innerHTML = "";
        lastOpenerEl = capturedOpener;
        if (opts && typeof opts.onReady === "function") opts.onReady();
        fallbackOpenerEl =
          typeof document !== "undefined" &&
          document.activeElement &&
          document.activeElement !== document.body &&
          document.activeElement !== document.documentElement
            ? document.activeElement
            : null;
        if (typeof dlg.showModal === "function") dlg.showModal();
        else dlg.setAttribute("open", "");
        embeddedCheckout.mount(mountEl || "#ylEmbeddedCheckoutMount");
        return { mode: "embedded", checkout: embeddedCheckout, dialog: dlg };
      })
      .catch(function (err) {
        lastOpenerEl = null;
        fallbackOpenerEl = null;
        destroyActiveEmbeddedCheckout();
        throw err;
      });
  }

  root.YL_EMBEDDED_CHECKOUT = { open: open };
  if (typeof module !== "undefined" && module.exports) module.exports = { open: open };
})(typeof window !== "undefined" ? window : this);
