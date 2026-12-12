/* global module */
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

  var stripeJsPromise = null;
  var activeEmbeddedCheckout = null;
  var embeddedDialogEl = null;

  function loadStripeJs() {
    if (root && typeof root.Stripe === "function") {
      return Promise.resolve(root.Stripe);
    }
    if (typeof window !== "undefined" && typeof window.Stripe === "function") {
      return Promise.resolve(window.Stripe);
    }
    if (stripeJsPromise) return stripeJsPromise;
    stripeJsPromise = new Promise(function (resolve, reject) {
      if (typeof document === "undefined" || typeof document.createElement !== "function") {
        stripeJsPromise = null;
        reject(new Error("Stripe.js requires a browser document"));
        return;
      }
      var existing =
        typeof document.querySelector === "function"
          ? document.querySelector('script[src="https://js.stripe.com/v3/"]')
          : null;
      var onLoaded = function () {
        var ctor = (root && root.Stripe) || (typeof window !== "undefined" && window.Stripe);
        if (typeof ctor === "function") {
          resolve(ctor);
        } else {
          stripeJsPromise = null;
          reject(new Error("Stripe.js loaded without Stripe global"));
        }
      };
      var onFailed = function () {
        stripeJsPromise = null;
        reject(new Error("Failed to load Stripe.js"));
      };
      if (existing) {
        existing.addEventListener("load", onLoaded, { once: true });
        existing.addEventListener("error", onFailed, { once: true });
        return;
      }
      var script = document.createElement("script");
      script.src = "https://js.stripe.com/v3/";
      script.async = true;
      script.addEventListener("load", onLoaded, { once: true });
      script.addEventListener("error", onFailed, { once: true });
      (document.head || document.body || document.documentElement).appendChild(script);
    });
    return stripeJsPromise;
  }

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
        if (typeof embeddedDialogEl.close === "function") embeddedDialogEl.close();
        else embeddedDialogEl.removeAttribute("open");
      });
    }
    embeddedDialogEl.addEventListener("close", function () {
      destroyActiveEmbeddedCheckout();
    });
    return embeddedDialogEl;
  }

  /**
   * @param {{pk: string, clientSecret: string, onReady: function()}} opts
   * @return {!Promise<{mode: string, checkout: !Object, dialog: !Element}>}
   */
  function open(opts) {
    return loadStripeJs()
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
        opts.onReady();
        if (typeof dlg.showModal === "function") dlg.showModal();
        else dlg.setAttribute("open", "");
        embeddedCheckout.mount(mountEl || "#ylEmbeddedCheckoutMount");
        return { mode: "embedded", checkout: embeddedCheckout, dialog: dlg };
      })
      .catch(function (err) {
        destroyActiveEmbeddedCheckout();
        throw err;
      });
  }

  root.YL_EMBEDDED_CHECKOUT = { open: open };
  if (typeof module !== "undefined" && module.exports) module.exports = { open: open };
})(typeof window !== "undefined" ? window : this);
