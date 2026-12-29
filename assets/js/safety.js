/**
 * @fileoverview safety.html -- the MoCRA "report a reaction" form.
 *
 * PROGRESSIVE ENHANCEMENT, NOT A REQUIREMENT.
 * The form in the markup is a plain `POST /api/safety-report` and works with
 * JavaScript switched off: the Worker (workers/routes/safety-report.js) reads a
 * form-encoded body and answers a form post with a 303 back to this page
 * carrying `?report=received&ref=<reference>`. This file makes that nicer --
 * it fills the product list from the real catalogue, validates before the round
 * trip, and swaps in a success panel without a reload. Everything it does is an
 * improvement on a path that already works.
 *
 * NO ANALYTICS. Not one event, not even a content-free "form submitted" ping.
 * What a person types into this form is health information about themselves;
 * the shop's analytics vendor has no business knowing that a visitor on this
 * page reached the submit button, and a counter is not worth the argument.
 *
 * ERRORS ARE ANNOUNCED, NOT JUST COLOURED. Each field's message lives in an
 * element the input points at with aria-describedby, `aria-invalid` is set on
 * the control, focus moves to the first bad field, and the form-level message
 * sits in a `role="alert"` region so a screen reader hears it without hunting.
 */
(function () {
  "use strict";

  var form = document.getElementById("safetyForm");
  if (!form) return;

  var successPanel = document.getElementById("safetySuccess");
  var emailUsPanel = document.getElementById("safetyEmailUs");
  var referenceOut = document.getElementById("safetyReference");
  var emailedNote = document.getElementById("safetyEmailedNote");
  var formError = document.getElementById("safetyFormError");
  var submitBtn = document.getElementById("safetySubmit");
  var productSelect = document.getElementById("safety-product");

  var ENDPOINT = form.getAttribute("action") || "/api/safety-report";

  var tr = function (key, fallback) {
    return window.YL_UTILS && typeof window.YL_UTILS.tr === "function"
      ? window.YL_UTILS.tr(key, fallback)
      : fallback;
  };

  /* ------------------------------------------------------------ product list
     Built from the same window.YL_PRODUCTS every other page reads, so a
     product added in /admin appears here on the next build with no edit to
     this file. "Other, or I'm not sure" is in the static markup and stays
     last: a person who cannot identify the jar still has to be able to file. */
  function fillProducts() {
    if (!productSelect) return;
    var catalog = window.YL_PRODUCTS || {};
    var products = Array.isArray(catalog.products) ? catalog.products : [];
    if (!products.length) return;
    /* The build already injects the catalogue (so the list works with
       JavaScript off); only fill it here when that did not happen. */
    if (productSelect.querySelectorAll("option").length > 2) return;
    var other = productSelect.querySelector('option[value="other"]');
    products.forEach(function (product) {
      if (!product || !product.id || !product.name) return;
      /* A digital gift card cannot cause a reaction; leave it off the list. */
      if (product.id === "yallternative-gift-card" || product.category === "gift-cards") return;
      var option = document.createElement("option");
      option.value = String(product.id);
      option.textContent = String(product.name);
      if (other) productSelect.insertBefore(option, other);
      else productSelect.appendChild(option);
    });
  }

  /* ------------------------------------------------------------- validation */

  /* Today where the reporter is, as the date field writes it. */
  function today() {
    var d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  }

  /* Both dates are optional. A typo in one ("2027", or a reaction before the
     first use) used to be filed as it stood, in a record kept for years. */
  var FIELDS = [
    {
      input: "safety-first-use",
      error: "safety-first-use-error",
      key: "safety.errFirstUseFuture",
      message: "That date hasn't happened yet. Check it, or leave it blank.",
      valid: function (value) {
        return !value || value <= today();
      }
    },
    {
      input: "safety-reaction-date",
      error: "safety-reaction-date-error",
      key: "safety.errReactionDate",
      message:
        "That date is in the future or before the first use. Check both, or leave them blank.",
      valid: function (value) {
        var first = (document.getElementById("safety-first-use") || {}).value || "";
        return !value || (value <= today() && (!first || first > today() || value >= first));
      }
    },
    {
      input: "safety-description",
      error: "safety-description-error",
      key: "safety.errDescription",
      message: "Please tell us what happened, in your own words.",
      valid: function (value) {
        return value.trim().length >= 2;
      }
    },
    {
      input: "safety-email",
      error: "safety-email-error",
      key: "safety.errEmail",
      message: "Please give an email address we can reach you at.",
      valid: function (value) {
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
      }
    }
  ];

  function setFieldError(spec, message) {
    var input = document.getElementById(spec.input);
    var target = document.getElementById(spec.error);
    if (!input || !target) return;
    if (message) {
      target.textContent = message;
      target.hidden = false;
      input.setAttribute("aria-invalid", "true");
    } else {
      target.textContent = "";
      target.hidden = true;
      input.removeAttribute("aria-invalid");
    }
  }

  var lastFormError = null;
  var lastSuccessState = null;

  function renderFormErrorText(message) {
    if (!formError) return;
    formError.textContent = message;
    formError.hidden = !message;
    if (!message) return;
    /* Every failure message here ends by naming the safety address. It was
       plain text: on a phone, the one moment someone needs to reach us was a
       string to memorise and retype. Make it a link (DOM calls only; the
       message itself may carry the Worker's words). */
    var SAFETY_ADDRESS = "safety@yallternativeliving.com";
    var at = message.indexOf(SAFETY_ADDRESS);
    if (at !== -1 && typeof document.createElement === "function") {
      formError.textContent = message.slice(0, at);
      var mail = document.createElement("a");
      mail.href = "mailto:" + SAFETY_ADDRESS + "?subject=" + encodeURIComponent("Safety report");
      mail.textContent = SAFETY_ADDRESS;
      formError.appendChild(mail);
      formError.appendChild(document.createTextNode(message.slice(at + SAFETY_ADDRESS.length)));
    }
  }

  function showFormError(message, i18nKey, fallbackEn) {
    if (!formError) return;
    lastFormError = message && i18nKey ? { key: i18nKey, fallbackEn: fallbackEn || message } : null;
    renderFormErrorText(message);
    if (!message) return;
    /* The message used to land 2,000px above the button with no scroll and
       no focus, so a refused report looked like nothing happened (verify-D
       M-3). Bring it into view and give it focus, as the success panel does. */
    formError.setAttribute("tabindex", "-1");
    if (typeof formError.scrollIntoView === "function") {
      formError.scrollIntoView({ block: "center", behavior: "smooth" });
    }
    formError.focus({ preventScroll: true });
  }

  /** @returns {HTMLElement|null} the first invalid control, or null. */
  function validate() {
    var firstBad = null;
    FIELDS.forEach(function (spec) {
      var input = document.getElementById(spec.input);
      if (!input) return;
      if (spec.valid(input.value || "")) {
        setFieldError(spec, "");
        return;
      }
      setFieldError(spec, tr(spec.key, spec.message));
      if (!firstBad) firstBad = input;
    });
    return firstBad;
  }

  // Clear a field's error as soon as it becomes valid, so the message does not
  // sit there contradicting what the person is looking at.
  var reactionDateSpec = FIELDS.find(function (s) {
    return s.input === "safety-reaction-date";
  });
  FIELDS.forEach(function (spec) {
    var input = document.getElementById(spec.input);
    if (!input) return;
    function clearIfValid() {
      if (spec.valid(input.value || "")) setFieldError(spec, "");
      if (spec.input === "safety-first-use" && reactionDateSpec) {
        var reactionInput = document.getElementById(reactionDateSpec.input);
        if (reactionInput && reactionDateSpec.valid(reactionInput.value || "")) {
          setFieldError(reactionDateSpec, "");
        }
      }
    }
    input.addEventListener("input", clearIfValid);
    input.addEventListener("change", clearIfValid);
  });

  /* ---------------------------------------------------------------- payload */

  function collect() {
    var data = new FormData(form);
    var body = {};
    [
      "product_id",
      "lot",
      "channel",
      "first_use_date",
      "reaction_date",
      "body_area",
      "description",
      "stopped_use",
      "reporter_name",
      "email",
      "reporter_phone",
      "age_range",
      "sex",
      "website_hp"
    ].forEach(function (key) {
      var value = data.get(key);
      body[key] = value === null ? "" : String(value);
    });
    body.outcomes = data.getAll("outcomes").map(String);
    body.contact_consent = Boolean(data.get("contact_consent"));
    return body;
  }

  /* -------------------------------------------------------------- rendering */

  /* `emailed` is the Worker's word that Resend accepted the reporter's own
     copy. The page used to promise "we've emailed it to you as well" either
     way (2026-12 audit), so the claim now shows only when that is true, and
     a missing reference no longer points at an email that may not exist. */
  function showSuccess(reference, emailed) {
    lastSuccessState = { reference: reference || "", emailed: emailed === true };
    if (referenceOut) {
      referenceOut.textContent =
        reference ||
        (emailed
          ? tr("safety.refEmailed", "in the email we just sent you")
          : tr("safety.refNotShown", "not shown here, so email us and we will look it up"));
    }
    if (emailedNote) emailedNote.hidden = emailed !== true;
    if (emailUsPanel) emailUsPanel.hidden = true;
    showFormError("");
    if (successPanel) {
      successPanel.hidden = false;
      successPanel.setAttribute("tabindex", "-1");
      successPanel.focus();
    }
    form.hidden = true;
  }

  /* The Worker accepted the request but filed nothing (the honeypot path).
     The form stays on screen -- a false positive on that hidden field is
     exactly the case this exists for, and the person may well want to try
     again -- but nothing here may read like a receipt (live audit M11). */
  function showEmailUs() {
    showFormError("");
    if (emailUsPanel) {
      emailUsPanel.hidden = false;
      emailUsPanel.setAttribute("tabindex", "-1");
      emailUsPanel.focus();
      return;
    }
    showFormError(
      tr(
        "safety.errNotSaved",
        "We could not file that report and nothing was saved. Please email " +
          "safety@yallternativeliving.com and tell us what happened."
      ),
      "safety.errNotSaved",
      "We could not file that report and nothing was saved. Please email " +
        "safety@yallternativeliving.com and tell us what happened."
    );
  }

  /* ------------------------------------------------------------ the no-JS
     return trip. The Worker's 303 lands back here with the outcome in the
     query string; render it the same way an in-page submit would, then scrub
     the parameters out of the address bar so a refresh or a shared link does
     not re-announce someone's report. */
  function readReturnState() {
    var params;
    try {
      params = new URLSearchParams(window.location.search);
    } catch (e) {
      return;
    }
    var state = params.get("report");
    if (!state) return;
    if (state === "received") {
      showSuccess(params.get("ref") || "", params.get("emailed") === "1");
    } else if (state === "email-us") {
      showEmailUs();
    } else {
      showFormError(
        tr(
          "safety.errCouldNotFile",
          "We could not file that report. Please try again, or email " +
            "safety@yallternativeliving.com so it does not get lost."
        ),
        "safety.errCouldNotFile",
        "We could not file that report. Please try again, or email " +
          "safety@yallternativeliving.com so it does not get lost."
      );
    }
    if (window.history && window.history.replaceState) {
      params.delete("report");
      params.delete("ref");
      params.delete("emailed");
      var remaining = params.toString();
      var nextUrl =
        window.location.pathname + (remaining ? "?" + remaining : "") + window.location.hash;
      window.history.replaceState({}, "", nextUrl);
    }
  }

  /* --------------------------------------------------------------- submit */

  form.addEventListener("submit", function (event) {
    if (!window.fetch) return; // let the plain POST happen
    event.preventDefault();

    var firstBad = validate();
    if (firstBad) {
      if (formError) {
        lastFormError = {
          key: "safety.errMissingFields",
          fallbackEn: "There's a bit still missing. Check the highlighted fields below."
        };
        formError.textContent = tr(lastFormError.key, lastFormError.fallbackEn);
        formError.hidden = false;
      }
      firstBad.focus();
      return;
    }
    showFormError("");

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = tr("safety.sending", "Sending…");
    }

    fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(collect())
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (payload) {
            return { ok: res.ok, status: res.status, payload: payload };
          });
      })
      .then(function (result) {
        if (result.ok && result.payload && result.payload.ok) {
          if (result.payload.filed === false) {
            showEmailUs();
            return;
          }
          showSuccess(result.payload.reference, result.payload.emailed === true);
          return;
        }
        /* Never print the server's own error string: a shopper filing a
           reaction report must always get a plain explanation and the email
           fallback, whatever the Worker or the edge answered. The one code
           worth translating is the rate limit. */
        var code =
          result.payload && typeof result.payload.error === "string" ? result.payload.error : "";
        var isRateLimited = code === "rate_limited" || result.status === 429;
        var errKey = isRateLimited ? "safety.errRateLimited" : "safety.errSubmitFailed";
        var errFallback = isRateLimited
          ? "That is a few tries in a row; give it a minute and send it again. " +
            "If it still will not go through, email safety@yallternativeliving.com so it does not get lost."
          : "We could not file that report just now. Please try again in a moment. " +
            "If it still will not go through, email safety@yallternativeliving.com so it does not get lost.";
        showFormError(tr(errKey, errFallback), errKey, errFallback);
      })
      .catch(function () {
        var netFallback =
          "We could not reach the server. Check your connection and try again, or email " +
          "safety@yallternativeliving.com so it does not get lost.";
        showFormError(tr("safety.errNetwork", netFallback), "safety.errNetwork", netFallback);
      })
      .then(function () {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = tr("safety.sendReport", "Send Report");
        }
      });
  });

  function rerenderDynamicCopy() {
    FIELDS.forEach(function (spec) {
      var input = document.getElementById(spec.input);
      var target = document.getElementById(spec.error);
      if (input && target && !target.hidden && input.getAttribute("aria-invalid") === "true") {
        target.textContent = tr(spec.key, spec.message);
      }
    });
    if (formError && !formError.hidden && lastFormError) {
      renderFormErrorText(tr(lastFormError.key, lastFormError.fallbackEn));
    }
    if (submitBtn) {
      submitBtn.textContent = submitBtn.disabled
        ? tr("safety.sending", "Sending…")
        : tr("safety.sendReport", "Send Report");
    }
    if (
      successPanel &&
      !successPanel.hidden &&
      referenceOut &&
      lastSuccessState &&
      !lastSuccessState.reference
    ) {
      referenceOut.textContent = lastSuccessState.emailed
        ? tr("safety.refEmailed", "in the email we just sent you")
        : tr("safety.refNotShown", "not shown here, so email us and we will look it up");
    }
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("yl-language-changed", rerenderDynamicCopy);
  }

  // Native validation is switched off only once this script is running, so a
  // visitor with JS disabled keeps the browser's own required-field handling.
  form.noValidate = true;

  fillProducts();
  readReturnState();
})();
