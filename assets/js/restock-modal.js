/* global module, require */
/**
 * @fileoverview On-demand Restock / Launch Alert Modal controller.
 * Extracted from assets/js/main.js so initial page loads skip downloading the
 * modal controller until a shopper clicks a .yl-notify-toggle button.
 */
(function (root) {
  "use strict";

  function makeRestockModal(deps) {
    var byId = deps.byId;
    var getProductMap = deps.getProductMap;
    var rootAbsImage = deps.rootAbsImage;
    var trapDialogTabFocus = deps.trapDialogTabFocus;
    var focusElementFallback = deps.focusElementFallback;
    var showFormFallback = deps.showFormFallback;
    var waitForFormTurnstile = deps.waitForFormTurnstile;
    var resetFormTurnstile = deps.resetFormTurnstile;
    var callFetchWithTimeoutJson = deps.callFetchWithTimeoutJson;
    var loadScentAlts = deps.loadScentAlts;

    var state = null;

    function getAltsMod() {
      return (
        (root && root.YL_SCENT_ALTS) ||
        (typeof module !== "undefined" && module.exports && typeof require === "function"
          ? require("./scent-alternatives.js")
          : null)
      );
    }

    function resetAlts(s) {
      var el = byId("restockAlternatives");
      if (el) {
        el.innerHTML = "";
        el.hidden = true;
      }
      if (s) s.altsSeq = (s.altsSeq || 0) + 1;
    }

    function populateAlts(s, id) {
      if (!s.successMsg || !id) return;
      var seq = (s.altsSeq = (s.altsSeq || 0) + 1);
      var run = function (mod) {
        if (seq !== s.altsSeq || !mod) return;
        var map = getProductMap();
        mod.renderModalAlternatives(s.successMsg, map.get(id), map, { rootAbsImage: rootAbsImage });
      };
      var mod = getAltsMod();
      if (mod) run(mod);
      else if (loadScentAlts) loadScentAlts().then(run, function () {});
    }

    function bindRestockState(s) {
      if (!s.form) {
        s.form = byId("restockAlertForm");
        s.emailInput = byId("restock-email-input");
        s.errorSpan = byId("restockEmailError");
        s.successMsg = byId("restockSuccessMessage");
        s.submitBtn = byId("restockSubmitBtn");
      }
      if (s.form && !s.formBound) {
        s.formBound = true;
        s.form.addEventListener("submit", function (e) {
          handleRestockFormSubmit(e, s);
        });
      }
    }

    function ensureState() {
      var modal = byId("restock-alert-modal");
      if (!modal) return null;
      if (state && state.modal === modal) return state;

      state = { modal: modal, lastFocusedElement: null, submitting: false, submitSeq: 0 };

      document.addEventListener("click", function (e) {
        var closeBtn =
          e.target &&
          typeof e.target.closest === "function" &&
          e.target.closest(
            '#closeRestockModalBtn, [data-action="close-restock-modal"], #restockDoneBtn'
          );
        if (closeBtn) {
          e.preventDefault();
          closeRestockModal(state);
        }
      });

      modal.addEventListener("click", function (e) {
        if (e.target === modal) {
          closeRestockModal(state);
        }
      });

      modal.addEventListener("keydown", function (e) {
        handleRestockModalKeydown(e, state);
      });

      bindRestockState(state);
      return state;
    }

    function openRestockModal(productId, variant, fallback, opener) {
      var s = ensureState();
      if (!s) return;
      window.YL_UTILS?.hydrateDialog?.(s.modal);
      bindRestockState(s);
      s.lastFocusedElement = opener || document.activeElement;

      // Reset state
      s.submitSeq = (s.submitSeq || 0) + 1;
      s.submitting = false;
      if (s.form) {
        s.form.reset();
        s.form.hidden = false;
        s.form.querySelectorAll(".form-fallback-note").forEach(function (note) {
          note.remove();
        });
      }
      if (s.emailInput) {
        s.emailInput.removeAttribute("aria-invalid");
        s.emailInput.removeAttribute("aria-describedby");
      }
      if (s.errorSpan) {
        s.errorSpan.textContent = "";
        s.errorSpan.hidden = true;
      }
      if (s.successMsg) s.successMsg.hidden = true;
      resetAlts(s);
      if (s.submitBtn) {
        s.submitBtn.disabled = false;
        var btnSpan = s.submitBtn.querySelector("span");
        if (btnSpan) btnSpan.textContent = "Notify Me When in Stock";
        else s.submitBtn.textContent = "Notify Me When in Stock";
      }

      // Find product details
      var p = getProductMap().get(productId);
      var chosenVariant = typeof variant === "string" ? variant.trim() : "";
      var fallbackName = fallback && typeof fallback.name === "string" ? fallback.name.trim() : "";
      var fallbackImage =
        fallback && typeof fallback.image === "string" ? fallback.image.trim() : "";

      var prodIdInput = byId("restockProductId");
      var prodNameInput = byId("restockProductNameInput");
      var variantInput = byId("restockVariantInput");
      var nameHeading = byId("restockProductName");
      var badge = byId("restockProductBadge");
      var img = byId("restockProductImg");

      var productName = (p && p.name) || fallbackName || productId;
      var productImage = (p && p.image) || fallbackImage;
      if (prodIdInput) prodIdInput.value = productId;
      if (prodNameInput) prodNameInput.value = productName;
      if (variantInput) variantInput.value = chosenVariant;
      if (nameHeading) {
        nameHeading.textContent = chosenVariant
          ? productName + " (" + chosenVariant + ")"
          : productName;
      }

      if (badge) {
        var isSoon = !chosenVariant && p && p.comingSoon;
        badge.textContent = isSoon ? "Coming Soon" : "Sold Out";
        badge.className = "stock-badge " + (isSoon ? "coming-soon" : "sold-out");
      }

      if (img) {
        if (productImage) {
          img.src = rootAbsImage(productImage);
          img.alt = productName;
          img.hidden = false;
        } else {
          img.hidden = true;
          /* Drop the attribute rather than blanking it: src="" is invalid and
             resolves to the current document (live audit 2026-09-02, N-1), so
             re-opening the modal for a product with no photo would leave the
             previous product's photo attached to a hidden element. */
          img.removeAttribute("src");
          img.alt = "";
        }
      }

      if (typeof s.modal.showModal === "function") {
        if (!s.modal.open && !s.modal.hasAttribute("open")) {
          s.modal.showModal();
        }
      } else {
        s.modal.setAttribute("open", "true");
      }

      setTimeout(function () {
        if (s.emailInput) s.emailInput.focus();
      }, 50);
    }

    function closeRestockModal(s) {
      var cur = s || state;
      if (!cur || !cur.modal) return;
      cur.submitSeq = (cur.submitSeq || 0) + 1;
      cur.submitting = false;
      if (typeof cur.modal.close === "function") {
        cur.modal.close();
      } else {
        cur.modal.removeAttribute("open");
      }
      if (cur.lastFocusedElement && typeof cur.lastFocusedElement.focus === "function") {
        cur.lastFocusedElement.focus();
      }
    }

    function handleRestockModalKeydown(e, s) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRestockModal(s);
        return;
      }
      if (e.key === "Tab") {
        trapDialogTabFocus(e, s.modal);
      }
    }

    function handleRestockFormSubmit(e, s) {
      e.preventDefault();
      if (s.submitting) return;

      // Honeypot check
      var hp = byId("restock-hp-field");
      if (hp && hp.value.trim() !== "") {
        s.form.hidden = true;
        if (s.successMsg) s.successMsg.hidden = false;
        focusElementFallback(
          [byId("restockDoneBtn"), s.successMsg, byId("closeRestockModalBtn")],
          true
        );
        return;
      }

      var email = s.emailInput ? s.emailInput.value.trim() : "";
      var emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!email || !emailPattern.test(email)) {
        if (s.errorSpan) {
          s.errorSpan.textContent = "Please enter a valid email address.";
          s.errorSpan.hidden = false;
        }
        if (s.emailInput) {
          s.emailInput.setAttribute("aria-invalid", "true");
          s.emailInput.setAttribute("aria-describedby", "restockEmailError");
          s.emailInput.focus();
        }
        return;
      }
      if (s.errorSpan) s.errorSpan.hidden = true;
      if (s.emailInput) {
        s.emailInput.removeAttribute("aria-invalid");
        s.emailInput.removeAttribute("aria-describedby");
      }

      /* The signup goes to the shop's own Worker (POST /api/restock): it tells
         the owner and stores the address so the hourly job can email the
         shopper itself when the product is back. Formspree was the old sink
         and never fed that job. */
      var restockEndpoint = "/api/restock";
      if (!restockEndpoint) {
        showFormFallback(
          s.form,
          "Restock alerts aren't connected yet -- you haven't been added to a list. Email us and we'll tell you when it lands: ",
          "shop@yallternativeliving.com"
        );
        return;
      }

      s.submitting = true;
      var seq = ++s.submitSeq;

      if (s.submitBtn) {
        s.submitBtn.disabled = true;
        var btnSpan = s.submitBtn.querySelector("span");
        if (btnSpan) btnSpan.textContent = "Saving…";
        else s.submitBtn.textContent = "Saving…";
      }

      var restoreRestockBtn = function () {
        if (!s.submitBtn) return;
        s.submitBtn.disabled = false;
        var btnSpan = s.submitBtn.querySelector("span");
        if (btnSpan) btnSpan.textContent = "Notify Me When in Stock";
        else s.submitBtn.textContent = "Notify Me When in Stock";
      };

      var restockPayload = {};
      new FormData(s.form).forEach(function (value, key) {
        restockPayload[key] = typeof value === "string" ? value : "";
      });
      var restockToken = restockPayload["cf-turnstile-response"]
        ? Promise.resolve(restockPayload["cf-turnstile-response"])
        : waitForFormTurnstile(s.form);
      restockToken
        .then(function (restockTs) {
          if (seq !== s.submitSeq) return null;
          if (restockTs) restockPayload["cf-turnstile-response"] = restockTs;
          return callFetchWithTimeoutJson(restockEndpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify(restockPayload)
          });
        })
        .then(function (result) {
          if (seq !== s.submitSeq || !result) return;
          s.submitting = false;
          var body = result.isJson ? result.data : null;
          if (result.ok && body && body.success === true) {
            var oldFallback = s.form.querySelector(".form-fallback-note");
            if (oldFallback) oldFallback.remove();
            resetFormTurnstile(s.form);
            s.form.hidden = true;
            if (s.successMsg) s.successMsg.hidden = false;
            var prodIdInput = byId("restockProductId");
            var confirmedId = prodIdInput ? prodIdInput.value : "";
            populateAlts(s, confirmedId);
            focusElementFallback(
              [byId("restockDoneBtn"), s.successMsg, byId("closeRestockModalBtn")],
              true
            );
            /* Restock Alert: fires only on a real, confirmed /api/restock submit --
               never on the honeypot's fake-success branch above, and never when
               the endpoint isn't configured (handled by the early return above
               this fetch). */
            if (typeof window.plausible === "function") {
              window.plausible("Restock Alert", {
                props: { product: confirmedId || "unknown" }
              });
            }
          } else {
            resetFormTurnstile(s.form);
            restoreRestockBtn();
            var serverError = body && typeof body.error === "string" ? body.error.trim() : "";
            showFormFallback(
              s.form,
              serverError || "That didn't go through. Please email us instead: ",
              "shop@yallternativeliving.com"
            );
          }
        })
        .catch(function () {
          if (seq !== s.submitSeq) return;
          s.submitting = false;
          resetFormTurnstile(s.form);
          restoreRestockBtn();
          showFormFallback(
            s.form,
            "That didn't go through. Please email us instead: ",
            "shop@yallternativeliving.com"
          );
        });
    }

    ensureState();

    return {
      open: openRestockModal,
      close: closeRestockModal
    };
  }

  if (root) root.YL_RESTOCK_MODAL = makeRestockModal;
  if (typeof module !== "undefined" && module.exports) module.exports = makeRestockModal;
})(typeof window !== "undefined" ? window : null);
