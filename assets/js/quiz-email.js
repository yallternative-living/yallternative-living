/* global module, require */
/** @fileoverview Lazy Apothecary Quiz "Email My Routine" form controller. */
(function (root) {
  "use strict";
  var utils =
    (root && root.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && require("./storefront-utils.js")) ||
    {};
  var esc = utils.escapeHtml || ((s) => String(s ?? ""));
  var tr = utils.tr || ((k, v, fb) => (fb !== undefined ? fb : v));

  function ensureForm(host, getPayload) {
    if (!host) return null;
    var existing = host.querySelector("#quizEmailForm");
    if (existing) return existing;
    var wrap = document.createElement("form");
    wrap.id = "quizEmailForm";
    wrap.className = "quiz-email-form field";
    wrap.setAttribute("data-turnstile-action", "quiz_routine");
    wrap.innerHTML =
      '<label for="quizEmailInput">' +
      esc(tr("quiz.emailLabel", "Email address for your saved routine")) +
      "</label>" +
      '<div class="quiz-email-row inline-signup">' +
      '<input type="email" id="quizEmailInput" name="email" required autocomplete="email" placeholder="you@email.com">' +
      '<button type="submit" class="btn btn-primary btn-sm">' +
      esc(tr("quiz.emailSend", "Send routine")) +
      "</button></div>" +
      '<div class="yl-turnstile-slot quiz-email-ts"></div>' +
      '<div class="form-hp" aria-hidden="true" inert><label for="quiz_website">Leave blank</label>' +
      '<input type="text" id="quiz_website" name="quiz_website" tabindex="-1" autocomplete="off"></div>' +
      '<p class="muted quiz-email-status" id="quizEmailStatus" role="status" aria-live="polite" hidden></p>';
    host.appendChild(wrap);
    var statusEl = wrap.querySelector("#quizEmailStatus");
    var setStatus = (msg, isErr) => {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.hidden = !msg;
      statusEl.setAttribute("role", isErr ? "alert" : "status");
      statusEl.className = isErr
        ? "form-fallback-note quiz-email-status"
        : "muted quiz-email-status";
    };
    wrap.addEventListener("submit", (e) => {
      e.preventDefault();
      var inp = wrap.querySelector("#quizEmailInput");
      var btn = wrap.querySelector('button[type="submit"]');
      var hp = wrap.querySelector("#quiz_website");
      var email = inp ? inp.value.trim() : "";
      if (!email)
        return setStatus(tr("form.badEmail", "Please enter a valid email address."), true);
      var payload = (typeof getPayload === "function" && getPayload()) || {};
      var tel = root.YL_TELEMETRY;
      var tsReady =
        tel && typeof tel.waitForTurnstileToken === "function"
          ? tel.waitForTurnstileToken(wrap)
          : Promise.resolve(
              tel && typeof tel.getTurnstileToken === "function" ? tel.getTurnstileToken(wrap) : ""
            );
      var resetTs = () => {
        if (root.YL_TELEMETRY && typeof root.YL_TELEMETRY.resetTurnstile === "function") {
          root.YL_TELEMETRY.resetTurnstile(wrap);
        }
      };
      if (btn) btn.disabled = true;
      setStatus(tr("quiz.emailSending", "Sending your routine…"), false);
      tsReady
        .then((tsToken) => {
          var token =
            tsToken || (wrap.querySelector('[name="cf-turnstile-response"]')?.value || "").trim();
          return utils.postJson(
            "/api/quiz-routine-email",
            {
              email: email,
              quiz_website: hp ? hp.value : "",
              "cf-turnstile-response": token,
              productIds: payload.productIds || [],
              excludedAllergens: payload.excludedAllergens || [],
              routinePath: payload.routinePath || ""
            },
            15000
          );
        })
        .then((res) => {
          if (res && res.ok && res.data && res.data.sent !== false) {
            setStatus(tr("quiz.emailSent", "Routine sent! Check your inbox shortly."), false);
            wrap.reset();
          } else {
            var errMsg =
              (res && res.data && res.data.error) ||
              tr("quiz.emailError", "Could not email your routine right now. Try again shortly.");
            setStatus(errMsg, true);
          }
        })
        .catch(() => {
          setStatus(
            tr("quiz.emailError", "Could not email your routine right now. Try again shortly."),
            true
          );
        })
        .finally(() => {
          resetTs();
          if (btn) btn.disabled = false;
        });
    });
    return wrap;
  }

  var api = {
    toggle(host, getPayload) {
      var form = ensureForm(host, getPayload);
      if (!form) return null;
      var show = form.hidden === true || form.style.display === "none";
      if (!form._init) {
        form._init = true;
        form.hidden = false;
        form.style.display = "";
      } else {
        form.hidden = !show;
        form.style.display = show ? "" : "none";
      }
      if (!form.hidden) {
        var inp = form.querySelector("#quizEmailInput");
        if (inp) inp.focus();
      }
      return form;
    }
  };
  root.YL_QUIZ_EMAIL = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
