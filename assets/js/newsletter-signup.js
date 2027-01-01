/* global module */
/**
 * @fileoverview On-demand footer newsletter signup handler.
 * Extracted from assets/js/main.js so initial page loads skip downloading the
 * submission flow until a visitor submits .footer-signup-form.
 */
(function (root) {
  "use strict";

  function makeNewsletterSignup(deps) {
    var tr = deps.tr;
    var callFetchWithTimeoutJson = deps.callFetchWithTimeoutJson;
    var showFormFallback = deps.showFormFallback;
    var focusConfirmation = deps.focusConfirmation;
    var onSubscribed = typeof deps.onSubscribed === "function" ? deps.onSubscribed : null;
    var HELLO_EMAIL = "hello@yallternativeliving.com";

    function handleSubmit(form, hp) {
      if (form.action.includes("YOUR_KIT_FORM_ACTION_URL")) {
        showFormFallback(
          form,
          "Our newsletter isn't connected yet, so you haven't been subscribed. Email us to be added: ",
          HELLO_EMAIL
        );
        return;
      }

      var button = form.querySelector('button[type="submit"]');
      var buttonLabel = button ? button.textContent : "";
      if (button) {
        button.disabled = true;
        button.textContent = "Joining...";
      }

      var restoreButton = function () {
        if (!button) return;
        button.disabled = false;
        button.textContent = buttonLabel;
      };

      var emailInput = form.querySelector('input[name="email_address"], input[type="email"]');
      var payload = {
        email_address: emailInput ? emailInput.value.trim() : "",
        footer_website: hp ? hp.value : ""
      };

      callFetchWithTimeoutJson(form.getAttribute("action") || "/api/newsletter-signup", {
        method: "POST",
        body: JSON.stringify(payload),
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json"
        }
      })
        .then(function (result) {
          var data = result.data;
          var isObj = !!data && typeof data === "object" && !Array.isArray(data);
          var hasError =
            !isObj ||
            Boolean(data.error) ||
            (Array.isArray(data.errors) ? data.errors.length > 0 : Boolean(data.errors)) ||
            data.ok === false ||
            data.success === false ||
            data.status === "error";
          if (!result.ok || !result.isJson || hasError) {
            restoreButton();
            var code = isObj && typeof data.code === "string" ? data.code : "";
            var serverError = isObj && typeof data.error === "string" ? data.error.trim() : "";
            var fbMsg, fbMail;
            if (code === "invalid_email") {
              fbMsg = tr(
                "footer.signupInvalidEmail",
                {},
                serverError || "Please enter a valid email address."
              );
            } else if (code === "rate_limited" || result.status === 429) {
              fbMsg = tr(
                "footer.signupRateLimited",
                {},
                serverError || "Too many tries in a row. Please wait a minute and try again."
              );
            } else if (
              code !== "service_unavailable" &&
              result.status >= 400 &&
              result.status < 500
            ) {
              fbMsg =
                serverError ||
                tr("footer.signupInvalidEmail", {}, "Please enter a valid email address.");
            } else {
              fbMsg =
                tr(
                  "footer.signupUnavailable",
                  {},
                  "Newsletter signup is temporarily unavailable. Email us and we'll add you:"
                ) + " ";
              fbMail = HELLO_EMAIL;
            }
            showFormFallback(form, fbMsg, fbMail);
            return;
          }
          var oldFallback = form.querySelector(".form-fallback-note");
          if (oldFallback) oldFallback.remove();
          var box = form.closest(".footer-signup");
          if (box) {
            box.classList.add("is-subscribed");
            var confirmEl = box.querySelector(".footer-signup-confirm");
            if (confirmEl && data.welcomeDelivery === "queued") {
              var queuedText = tr(
                "footer.signupQueued",
                {},
                "You're on the list, y'all! Your welcome code email is queued and on its way."
              );
              var glyph =
                typeof confirmEl.querySelector === "function"
                  ? confirmEl.querySelector(".glyph")
                  : null;
              confirmEl.textContent = "";
              if (glyph && typeof confirmEl.appendChild === "function") {
                confirmEl.appendChild(glyph);
                confirmEl.appendChild(document.createTextNode(" " + queuedText));
              } else {
                confirmEl.textContent = queuedText;
              }
            }
            focusConfirmation(confirmEl);
          }
          if (onSubscribed) onSubscribed(data, form);
        })
        .catch(function () {
          restoreButton();
          showFormFallback(
            form,
            tr(
              "footer.signupNetworkError",
              {},
              "We couldn't reach the server, so you haven't been subscribed. Email us and we'll add you:"
            ) + " ",
            HELLO_EMAIL
          );
        });
    }

    return {
      handleSubmit: handleSubmit
    };
  }

  if (root) root.YL_NEWSLETTER_SIGNUP = makeNewsletterSignup;
  if (typeof module !== "undefined" && module.exports) module.exports = makeNewsletterSignup;
})(typeof window !== "undefined" ? window : globalThis);
