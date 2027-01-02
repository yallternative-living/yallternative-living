/* global module */
/**
 * @fileoverview Lazy 6-digit OTP and magic-link fallback sign-in controller
 * for orders.html. Loaded on demand by assets/js/orders.js via
 * YL_UTILS.loadModule("orders-otp", "YL_ORDERS_OTP").
 *
 * Security invariants:
 * - Zero innerHTML with server strings (strictly textContent).
 * - Anti-enumeration neutrality: confirmation copy comes from CMS/static DOM,
 *   never from the Worker's response string.
 * - Zero PII or tokens in the URL; zero analytics events emitted.
 * - Resets Turnstile widget on retries and when switching between order_code
 *   and order_link actions.
 */
(function (root) {
  "use strict";

  var CODE_ENDPOINT = "/api/orders/request-code";
  var VERIFY_ENDPOINT = "/api/orders/verify-code";
  var LINK_ENDPOINT = "/api/orders/request-link";
  var EMAIL_RE = /^[^\s@]+@[^\s@.]+\.[^\s@]+$/;
  var CODE_RE = /^\d{6}$/;

  var isFn = function (x) {
    return typeof x === "function";
  };
  var isStr = function (x) {
    return typeof x === "string";
  };
  var byId = function (id) {
    return typeof document !== "undefined" ? document.getElementById(id) : null;
  };
  var cleanCode = function (raw) {
    return String(raw || "")
      .trim()
      .replace(/[\s-]+/g, "");
  };

  function postJson(requestFn, url, payload) {
    return requestFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload)
    });
  }

  function waitForTurnstile(form) {
    var telemetry = root && root.YL_TELEMETRY;
    var p =
      telemetry && isFn(telemetry.waitForTurnstileToken)
        ? telemetry.waitForTurnstileToken(form)
        : Promise.resolve(
            telemetry && isFn(telemetry.getTurnstileToken) ? telemetry.getTurnstileToken(form) : ""
          );
    return p.then(function (tok) {
      if (tok) return tok;
      if (form && isFn(form.querySelector)) {
        var field =
          form.querySelector('input[name="cf-turnstile-response"]') ||
          (form.id === "ordersRequestForm" &&
          form.parentElement &&
          isFn(form.parentElement.querySelector)
            ? form.parentElement.querySelector(
                '.yl-turnstile-slot input[name="cf-turnstile-response"]'
              )
            : null);
        if (field && isStr(field.value)) return field.value.trim();
      }
      return "";
    });
  }

  function resetTurnstile(form) {
    var telemetry = root && root.YL_TELEMETRY;
    if (telemetry && isFn(telemetry.resetTurnstile)) {
      telemetry.resetTurnstile(form);
    }
  }

  /**
   * Mounts the OTP and magic-link fallback controller onto #ordersRequestCard.
   * Safe to call once; returns an API handle for forwarding initial triggers.
   *
   * @param {!Object} ctx Dependencies provided by assets/js/orders.js.
   * @return {!Object} Controller handle.
   */
  function mount(ctx) {
    var form = ctx.form || byId("ordersRequestForm");
    var emailInput = ctx.emailInput || byId("ordersEmailInput");
    var submitBtn = ctx.submitBtn || byId("ordersRequestBtn");
    var errorEl = ctx.errorEl || byId("ordersRequestError");
    var confirmEl = ctx.confirmEl || byId("ordersRequestConfirm");
    var emailHintEl = byId("ordersEmailHint");
    var useLinkBtn = byId("ordersUseLinkBtn");
    var verifyForm = byId("ordersVerifyForm");
    var codeInput = byId("ordersCodeInput");
    var verifyErrorEl = byId("ordersVerifyError");
    var verifyBtn = byId("ordersVerifyBtn");
    var resendBtn = byId("ordersResendCodeBtn");
    var changeEmailBtn = byId("ordersChangeEmailBtn");
    var fallbackLinkBtn = byId("ordersFallbackLinkBtn");
    var tryAnotherWrap = byId("ordersTryAnotherWrap");
    var tryAnotherBtn = byId("ordersTryAnotherBtn");

    var tr = isFn(ctx.tr)
      ? ctx.tr
      : function (_k, fb) {
          return fb;
        };
    var requestFn = ctx.request;
    var mailtoHref = ctx.mailtoHref;

    var btnLabelEl =
      submitBtn && isFn(submitBtn.querySelector) ? submitBtn.querySelector("span") : null;
    var codeBtnText = btnLabelEl ? btnLabelEl.textContent : "Email me a 6-digit code";
    var codeHintText = emailHintEl ? emailHintEl.textContent : "";
    var codeConfirmText = confirmEl ? confirmEl.textContent : "";
    var verifyBtnText = verifyBtn ? verifyBtn.textContent : "Verify code";
    var resendBtnText = resendBtn ? resendBtn.textContent : "Resend code";
    var fallbackBtnText = fallbackLinkBtn
      ? fallbackLinkBtn.textContent
      : "Prefer a link? Email a one-time link instead";

    var mode = "code";
    var pendingEmail = "";
    var busy = false;

    function clearError(el, input, defaultDesc) {
      if (el) {
        el.hidden = true;
        el.textContent = "";
      }
      if (input) {
        input.removeAttribute("aria-invalid");
        if (defaultDesc) input.setAttribute("aria-describedby", defaultDesc);
        else input.removeAttribute("aria-describedby");
      }
    }

    function showError(el, input, text, aboutField, defaultDesc) {
      if (el) {
        el.textContent = text;
        el.hidden = false;
      }
      if (input && aboutField) {
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", defaultDesc ? el.id + " " + defaultDesc : el.id);
      }
    }

    function focusNode(node) {
      if (!node || !isFn(node.focus)) return;
      node.setAttribute("tabindex", "-1");
      node.focus();
    }

    function appendSupportFailure(targetEl, isCodeMode) {
      if (!targetEl) return;
      targetEl.textContent = isCodeMode
        ? tr("orders.codeSendFailed", "Couldn't send a code just now. Try again in a minute, or")
        : tr("orders.sendFailed", "We couldn't send a link just now. Try again in a minute, or");
      targetEl.appendChild(document.createTextNode(" "));
      var a = document.createElement("a");
      a.textContent = tr("orders.emailUsLower", "email us");
      a.setAttribute(
        "href",
        isFn(mailtoHref) ? mailtoHref() : "mailto:orders@yallternativeliving.com"
      );
      targetEl.appendChild(a);
      targetEl.appendChild(
        document.createTextNode(tr("orders.sendFailedTail", " from the address you ordered with."))
      );
      targetEl.hidden = false;
    }

    function setMode(nextMode) {
      mode = nextMode === "link" ? "link" : "code";
      if (form && isFn(form.setAttribute)) {
        form.setAttribute("data-turnstile-action", mode === "link" ? "order_link" : "order_code");
      }
      resetTurnstile(form);
      if (btnLabelEl) {
        btnLabelEl.textContent =
          mode === "link" ? tr("orders.linkButtonText", "Email me a link") : codeBtnText;
      }
      if (emailHintEl) {
        emailHintEl.textContent =
          mode === "link"
            ? tr(
                "orders.linkEmailHint",
                "A one-time sign-in link will be emailed to that address. It opens once and expires in 24 hours."
              )
            : codeHintText;
      }
      if (useLinkBtn) {
        useLinkBtn.textContent =
          mode === "link"
            ? tr("orders.useCodeInstead", "Prefer a 6-digit code? Email a code instead")
            : tr("orders.useLinkInstead", "Prefer a link? Email a one-time link instead");
      }
    }

    function setRequestBusy(on, reqMode) {
      busy = on;
      if (submitBtn) submitBtn.disabled = on;
      if (useLinkBtn) useLinkBtn.disabled = on;
      if (btnLabelEl) {
        if (on) {
          btnLabelEl.textContent =
            reqMode === "link"
              ? tr("orders.sending", "Sending your link…")
              : tr("orders.sendingCode", "Sending your code…");
        } else {
          btnLabelEl.textContent =
            mode === "link" ? tr("orders.linkButtonText", "Email me a link") : codeBtnText;
        }
      }
    }

    function setVerifyBusy(on, action) {
      busy = on;
      if (verifyBtn) {
        verifyBtn.disabled = on;
        verifyBtn.textContent =
          on && action === "verify" ? tr("orders.verifyingCode", "Verifying…") : verifyBtnText;
      }
      if (resendBtn) {
        resendBtn.disabled = on;
        resendBtn.textContent =
          on && action === "resend"
            ? tr("orders.sendingCode", "Sending your code…")
            : resendBtnText;
      }
      if (changeEmailBtn) changeEmailBtn.disabled = on;
      if (fallbackLinkBtn) {
        fallbackLinkBtn.disabled = on;
        fallbackLinkBtn.textContent =
          on && action === "link" ? tr("orders.sending", "Sending your link…") : fallbackBtnText;
      }
    }

    function clearSpentNotice() {
      if (isFn(ctx.clearSpentNotice)) ctx.clearSpentNotice();
    }

    function showCodeStep() {
      clearSpentNotice();
      if (form) form.hidden = true;
      if (tryAnotherWrap) tryAnotherWrap.hidden = true;
      if (confirmEl) {
        confirmEl.textContent = codeConfirmText;
        confirmEl.hidden = false;
      }
      if (verifyForm) verifyForm.hidden = false;
      clearError(verifyErrorEl, codeInput, "");
      if (codeInput) {
        codeInput.value = "";
        if (isFn(codeInput.focus)) codeInput.focus();
      } else if (confirmEl) {
        focusNode(confirmEl);
      }
    }

    function showLinkConfirmedStep() {
      clearSpentNotice();
      if (form) form.hidden = true;
      if (verifyForm) verifyForm.hidden = true;
      clearError(verifyErrorEl, codeInput, "");
      if (confirmEl) {
        confirmEl.textContent = tr(
          "orders.linkConfirmation",
          "If there are orders for that address, a one-time link is on its way. It works once and expires in 24 hours. Nothing in your inbox? Check spam, then try again in ten minutes."
        );
        confirmEl.hidden = false;
        focusNode(confirmEl);
      }
      if (tryAnotherWrap) tryAnotherWrap.hidden = false;
    }

    function resetToEmailForm() {
      pendingEmail = "";
      if (confirmEl) {
        confirmEl.hidden = true;
        confirmEl.textContent = codeConfirmText;
      }
      if (verifyForm) verifyForm.hidden = true;
      if (tryAnotherWrap) tryAnotherWrap.hidden = true;
      clearError(errorEl, emailInput, "ordersEmailHint");
      clearError(verifyErrorEl, codeInput, "");
      if (codeInput) codeInput.value = "";
      setMode("code");
      if (form) form.hidden = false;
      if (emailInput) {
        emailInput.value = "";
        if (isFn(emailInput.focus)) emailInput.focus();
      }
    }

    function sendAuthRequest(
      email,
      reqMode,
      targetErrorEl,
      targetInput,
      defaultDesc,
      onSuccess,
      onDone
    ) {
      var endpoint = reqMode === "link" ? LINK_ENDPOINT : CODE_ENDPOINT;
      if (form && isFn(form.setAttribute)) {
        var action = reqMode === "link" ? "order_link" : "order_code";
        if (form.getAttribute("data-turnstile-action") !== action) {
          form.setAttribute("data-turnstile-action", action);
          resetTurnstile(form);
        }
      }
      return waitForTurnstile(form)
        .then(function (tsToken) {
          var payload = { email: email };
          if (isStr(tsToken) && tsToken.trim()) {
            payload["cf-turnstile-response"] = tsToken.trim();
          }
          return postJson(requestFn, endpoint, payload);
        })
        .then(
          function (res) {
            resetTurnstile(form);
            onDone();
            if (res.status === 200 && res.data && res.data.ok === true) {
              onSuccess();
              return;
            }
            if (res.status === 400 && res.data && res.data.error) {
              showError(
                targetErrorEl,
                targetInput,
                tr("orders.badEmail", "Please enter the email address you ordered with."),
                true,
                defaultDesc
              );
              if (targetInput && isFn(targetInput.focus)) targetInput.focus();
              return;
            }
            if (res.status === 429) {
              showError(
                targetErrorEl,
                targetInput,
                tr("orders.rateLimited", "Too many requests. Please try again in ten minutes."),
                false,
                defaultDesc
              );
            } else if (res.status === 404) {
              showError(
                targetErrorEl,
                targetInput,
                tr("orders.off", "Order history is switched off right now."),
                false,
                defaultDesc
              );
            } else if (res.status === 403 && res.data && res.data.error) {
              showError(targetErrorEl, targetInput, String(res.data.error), false, defaultDesc);
            } else {
              appendSupportFailure(targetErrorEl, reqMode !== "link");
            }
            focusNode(targetErrorEl);
          },
          function () {
            resetTurnstile(form);
            onDone();
            appendSupportFailure(targetErrorEl, reqMode !== "link");
            focusNode(targetErrorEl);
          }
        );
    }

    function submitEmailForm() {
      if (busy) return;
      var email = emailInput ? String(emailInput.value || "").trim() : "";
      clearError(errorEl, emailInput, "ordersEmailHint");
      if (!email || !EMAIL_RE.test(email)) {
        showError(
          errorEl,
          emailInput,
          tr("orders.badEmail", "Please enter the email address you ordered with."),
          true,
          "ordersEmailHint"
        );
        if (emailInput && isFn(emailInput.focus)) emailInput.focus();
        return;
      }
      pendingEmail = email;
      var reqMode = mode;
      setRequestBusy(true, reqMode);
      sendAuthRequest(
        email,
        reqMode,
        errorEl,
        emailInput,
        "ordersEmailHint",
        function () {
          if (reqMode === "link") showLinkConfirmedStep();
          else showCodeStep();
        },
        function () {
          setRequestBusy(false, reqMode);
        }
      );
    }

    function submitVerifyForm(e) {
      if (e) e.preventDefault();
      if (busy) return;
      clearError(verifyErrorEl, codeInput, "");
      var cleaned = cleanCode(codeInput ? codeInput.value : "");
      if (!CODE_RE.test(cleaned)) {
        showError(
          verifyErrorEl,
          codeInput,
          tr("orders.codeBadFormat", "Please enter the 6-digit code from your email."),
          true,
          ""
        );
        if (codeInput && isFn(codeInput.focus)) codeInput.focus();
        return;
      }
      var email = pendingEmail || (emailInput ? String(emailInput.value || "").trim() : "");
      if (!email) {
        resetToEmailForm();
        return;
      }
      setVerifyBusy(true, "verify");
      postJson(requestFn, VERIFY_ENDPOINT, { email: email, code: cleaned }).then(
        function (res) {
          setVerifyBusy(false, "verify");
          if (
            res.status === 200 &&
            res.data &&
            res.data.ok === true &&
            isStr(res.data.sessionToken) &&
            res.data.sessionToken
          ) {
            if (isFn(ctx.onSessionToken)) ctx.onSessionToken(res.data.sessionToken);
            return;
          }
          if (res.status === 429) {
            showError(
              verifyErrorEl,
              codeInput,
              tr("orders.rateLimited", "Too many requests. Please try again in ten minutes."),
              false,
              ""
            );
          } else if (res.status === 403 || res.status === 400) {
            var msg =
              res.data && isStr(res.data.error) && res.data.error
                ? res.data.error
                : tr(
                    "orders.codeInvalid",
                    "That code is invalid or has expired. Request a new code and try again."
                  );
            showError(verifyErrorEl, codeInput, msg, true, "");
          } else {
            showError(
              verifyErrorEl,
              codeInput,
              tr("orders.verifyFailed", "Could not verify that code right now. Please try again."),
              false,
              ""
            );
          }
          focusNode(verifyErrorEl);
        },
        function () {
          setVerifyBusy(false, "verify");
          showError(
            verifyErrorEl,
            codeInput,
            tr("orders.verifyFailed", "Could not verify that code right now. Please try again."),
            false,
            ""
          );
          focusNode(verifyErrorEl);
        }
      );
    }

    if (verifyForm) verifyForm.addEventListener("submit", submitVerifyForm);

    if (resendBtn) {
      resendBtn.addEventListener("click", function () {
        if (busy || !pendingEmail) return;
        clearError(verifyErrorEl, codeInput, "");
        setVerifyBusy(true, "resend");
        sendAuthRequest(
          pendingEmail,
          "code",
          verifyErrorEl,
          codeInput,
          "",
          function () {
            showCodeStep();
          },
          function () {
            setVerifyBusy(false, "resend");
          }
        );
      });
    }

    if (fallbackLinkBtn) {
      fallbackLinkBtn.addEventListener("click", function () {
        if (busy || !pendingEmail) return;
        clearError(verifyErrorEl, codeInput, "");
        setVerifyBusy(true, "link");
        sendAuthRequest(
          pendingEmail,
          "link",
          verifyErrorEl,
          codeInput,
          "",
          function () {
            showLinkConfirmedStep();
          },
          function () {
            setVerifyBusy(false, "link");
          }
        );
      });
    }

    if (changeEmailBtn) changeEmailBtn.addEventListener("click", resetToEmailForm);
    if (tryAnotherBtn) tryAnotherBtn.addEventListener("click", resetToEmailForm);

    return {
      submitEmail: submitEmailForm,
      toggleMode: function () {
        if (!busy) setMode(mode === "code" ? "link" : "code");
      },
      reset: resetToEmailForm
    };
  }

  var api = {
    mount: mount,
    cleanCode: cleanCode
  };

  if (root) root.YL_ORDERS_OTP = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null);
