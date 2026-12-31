/**
 * @fileoverview Single-use welcome promo code generator for welcome.html.
 *
 * WHY THIS FILE EXISTS
 * The welcome discount used to be one string in the CMS (site.welcomeCode),
 * printed on this page for every visitor, forever, with no expiry and no usage
 * cap -- a public 10%-off code behind a signup wall that checked nothing. This
 * asks the Worker for a real Stripe Promotion Code instead: minted per address,
 * `max_redemptions: 1`, expiring in 45 days, and refused at checkout once the
 * address has ordered. The Worker EMAILS the code to the address it was made
 * for and never returns it here (2026-12 audit: anyone could type someone
 * else's address and read their code off this page), and it gives the same
 * answer for every address so the page can't be used to learn who
 * subscribed. See POST /api/welcome-code in workers/routes/retention.js.
 *
 * WHY IT LOADS BEFORE main.js
 * main.js has its own block that writes site.welcomeCode into #welcomeCode and
 * unhides the card (assets/js/main.js, "Welcome page: show the subscriber
 * discount code"). Two writers for one card means a race and a flash of the
 * shared code. Deferred scripts run in document order, so this file runs first
 * and RENAMES that element's id -- main.js then finds nothing, does nothing,
 * and this file owns every state the card can be in, including falling back to
 * the CMS string when the route reports it is not configured.
 *
 * That rename is the one piece of coupling here: if main.js's block is ever
 * removed, delete the rename with it (the element keeps working either way,
 * because everything below addresses it by the reference taken here).
 */
(function () {
  "use strict";

  var card = document.getElementById("welcomeCodeCard");
  var codeEl = document.getElementById("welcomeCode");
  var noCode = document.getElementById("welcomeNoCode");
  var form = document.getElementById("welcomeCodeForm");
  var status = document.getElementById("welcomeCodeStatus");
  var lede = document.getElementById("welcomeLede");
  var shopCta = document.getElementById("welcomeShopCta");
  var copyBtn = document.getElementById("welcomeCodeCopyBtn");
  var copyStatus = document.getElementById("welcomeCodeCopyStatus");
  if (!codeEl) return;
  if (!card) {
    var staticSite = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    var staticCode = staticSite.welcomeCode;
    if (staticCode && staticCode !== "YOUR_WELCOME_CODE") {
      codeEl.textContent = staticCode;
    } else if (noCode) {
      noCode.hidden = false;
    }
    return;
  }

  var DEFAULT_MAYBE_SENT =
    "If that address is on our list and hasn't ordered with us before, your code is on its way to its inbox.";

  /**
   * Translates a locale key using window.YL_T when available, falling back to
   * the English literal (with optional {name} interpolation) before
   * translator.js has loaded.
   *
   * @param {string} key Locale dictionary key.
   * @param {string} fallbackEn English fallback string.
   * @param {Object<string, *>=} vars Optional template variables.
   * @return {string} Localized or fallback string.
   */
  function tr(key, fallbackEn, vars) {
    var t = typeof window !== "undefined" ? window.YL_T : null;
    if (typeof t === "function") {
      try {
        var out = t(key, vars || {});
        if (typeof out === "string" && out && out !== key) return out;
      } catch {
        /* fall back to English literal */
      }
    }
    if (!vars) return fallbackEn;
    return String(fallbackEn).replace(/\{(\w+)\}/g, function (match, name) {
      return Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match;
    });
  }

  /**
   * Keeps one solid primary CTA on screen at a time: while #welcomeCodeForm is
   * visible its "Email my code" submit button is the primary action and
   * "Start Shopping" steps back to .btn-outline; once the form hides,
   * "Start Shopping" becomes .btn-primary again.
   *
   * @param {boolean} isPrimary Whether Start Shopping should be styled as primary.
   * @return {void}
   */
  function setShopCtaPrimary(isPrimary) {
    if (!shopCta || !shopCta.classList) return;
    shopCta.classList.toggle("btn-primary", isPrimary);
    shopCta.classList.toggle("btn-outline", !isPrimary);
  }

  var activeLede = null;
  var activeStatus = null;
  var isClaiming = false;
  var copiedCode = "";

  /* The page opened with "Here's 10% off your first order, as promised."
     over nothing but an email box: the code is emailed, never shown here
     (see the header), so the sentence promised something the page could not
     do. It now says what is actually about to happen in each state. */
  function setLede(key, fallbackEn) {
    activeLede = { key: key, fallbackEn: fallbackEn };
    if (lede) lede.textContent = tr(key, fallbackEn);
  }

  /* Claim the card. See the header: this is what stops main.js writing the
     shared CMS code into it a moment later. */
  codeEl.removeAttribute("id");

  var ENDPOINT = "/api/welcome-code";
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  /**
   * Updates the visual and accessible status message region with a raw string.
   *
   * @param {string} message Text message to announce to the user.
   * @param {boolean} isError Whether the message represents an error condition.
   * @return {void}
   */
  function say(message, isError) {
    activeStatus = { key: null, fallbackEn: message, vars: null, isError: isError };
    if (!status) return;
    status.textContent = message;
    status.hidden = false;
    status.setAttribute("role", isError ? "alert" : "status");
  }

  /**
   * Updates the visual and accessible status message region with a locale key.
   *
   * @param {string} key Locale dictionary key.
   * @param {string} fallbackEn English fallback string.
   * @param {boolean} isError Whether the message represents an error condition.
   * @param {Object<string, *>=} vars Optional template variables.
   * @return {void}
   */
  function sayKey(key, fallbackEn, isError, vars) {
    activeStatus = { key: key, fallbackEn: fallbackEn, vars: vars || null, isError: isError };
    if (!status) return;
    status.textContent = tr(key, fallbackEn, vars);
    status.hidden = false;
    status.setAttribute("role", isError ? "alert" : "status");
  }

  /**
   * Clears and hides the status message region.
   *
   * @return {void}
   */
  function clearStatus() {
    activeStatus = null;
    if (!status) return;
    status.textContent = "";
    status.hidden = true;
  }

  /**
   * Re-renders any visible dynamic copy after translator.js switches languages.
   *
   * @return {void}
   */
  function rerenderDynamicCopy() {
    if (activeLede && lede) {
      lede.textContent = tr(activeLede.key, activeLede.fallbackEn);
    }
    if (activeStatus && status && !status.hidden && activeStatus.key) {
      status.textContent = tr(activeStatus.key, activeStatus.fallbackEn, activeStatus.vars);
    }
    var submitBtn = form ? form.querySelector('button[type="submit"]') : null;
    if (submitBtn && isClaiming) {
      submitBtn.textContent = tr("welcome.gettingIt", "Getting it...");
    }
    if (copyBtn && copiedCode) {
      copyBtn.textContent = tr("welcome.copied", "Copied!");
      if (copyStatus) {
        copyStatus.textContent = tr(
          "tpl.welcomeCodeCopied",
          "Discount code {code} copied to clipboard",
          { code: copiedCode }
        );
      }
    }
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("yl-language-changed", rerenderDynamicCopy);
  }

  /**
   * Displays the minted welcome promotion code and reveals the code card.
   *
   * @param {string} code Promotion discount code string to display.
   * @return {void}
   */
  function showCode(code) {
    codeEl.textContent = code;
    card.hidden = false;
    if (form) {
      form.hidden = true;
      form.style.display = "none";
    }
    setShopCtaPrimary(true);
    clearStatus();
    if (window.YLCart && typeof window.YLCart.checkAndApplyPromoCode === "function") {
      try {
        window.YLCart.checkAndApplyPromoCode(code);
      } catch {
        /* non-blocking */
      }
    } else {
      try {
        sessionStorage.setItem("yl_pending_welcome_promo", String(code));
      } catch {
        /* storage unavailable */
      }
    }
  }

  /**
   * The Worker accepted the request and, if the address qualifies, emailed
   * the code. Say exactly what the Worker said: it is deliberately the same
   * for every address, so this page must not promise more than it does.
   *
   * @param {string} message The Worker's answer.
   * @return {void}
   */
  function showEmailed(message) {
    if (form) {
      form.hidden = true;
      form.style.display = "none";
    }
    setShopCtaPrimary(true);
    setLede("welcome.checkInbox", "Check your inbox: that's where your 10% off code lands.");
    if (!message || message === DEFAULT_MAYBE_SENT) {
      sayKey("welcome.maybeSent", DEFAULT_MAYBE_SENT, false);
    } else {
      say(message, false);
    }
  }

  /**
   * Reveals the email submission form with an optional guidance message.
   *
   * Falls back to static code display if the form element is absent in the DOM.
   *
   * @param {?(string|{key: ?string, fallbackEn: string})=} message Optional message or locale spec.
   * @return {void}
   */
  function showForm(message) {
    if (!form) {
      /* No form in the markup to fall back to: say where the code is coming
         from rather than leaving a blank page. */
      showFallbackOrNothing();
      return;
    }
    form.hidden = false;
    form.style.display = "flex";
    setShopCtaPrimary(false);
    setLede(
      "welcome.codeGoesToInbox",
      "Your 10% off code goes to your inbox, so it only ever reaches you. Tell us which one."
    );
    if (message && typeof message === "object" && message.key) {
      sayKey(message.key, message.fallbackEn, false);
    } else if (message) {
      say(typeof message === "string" ? message : message.fallbackEn, false);
    }
  }

  /**
   * Displays the static fallback discount code or the email arrival notice.
   *
   * Used as a last resort when the backend worker has no welcome coupon configured
   * or when fetch is unavailable in older browsers.
   *
   * @return {void}
   */
  function showFallbackOrNothing() {
    var site = (window.YL_CONTENT && window.YL_CONTENT.site) || {};
    var fallback = site.welcomeCode;
    if (fallback && fallback !== "YOUR_WELCOME_CODE") {
      /* The form's lede ("...goes to your inbox. Tell us which one.") is
         untrue once the code is on the page instead. */
      setLede("welcome.tenPercentPromise", "Here's 10% off your first order, as promised.");
      showCode(fallback);
      return;
    }
    if (form) {
      form.hidden = true;
      form.style.display = "none";
    }
    setShopCtaPrimary(true);
    clearStatus();
    if (noCode) noCode.hidden = false;
  }

  /**
   * Sends a claim payload ({ email } or { token }) to POST /api/welcome-code.
   *
   * @param {!Object} payload Request JSON body.
   * @return {!Promise<{ok: boolean, status: number, body: !Object}>} Network response promise with payload.
   */
  function request(payload) {
    return fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.json().then(
        function (body) {
          return { ok: res.ok, status: res.status, body: body || {} };
        },
        function () {
          return { ok: false, status: res.status, body: {} };
        }
      );
    });
  }

  /**
   * Claims a single-use welcome code using a signed inbox token (?t=).
   *
   * Reveals #welcomeCodeCard and auto-applies the promo on success; falls back
   * to the manual form state without revealing any code if the token is invalid.
   *
   * @param {string} token Signed welcome-claim token from the welcome email.
   * @return {!Promise<void>} Async task completion promise.
   */
  function claimWithToken(token) {
    sayKey("welcome.loadingCode", "Loading your welcome code...", false);
    return request({ token: token })
      .then(function (result) {
        if (result.ok && result.body.configured === false) {
          showFallbackOrNothing();
          return;
        }
        if (result.ok && typeof result.body.code === "string" && result.body.code.trim()) {
          setLede("welcome.tenPercentPromise", "Here's 10% off your first order, as promised.");
          showCode(result.body.code.trim());
          return;
        }
        var workerSays =
          result.status >= 400 &&
          result.status < 500 &&
          result.status !== 403 &&
          result.status !== 429 &&
          result.body &&
          typeof result.body.error === "string"
            ? result.body.error.trim()
            : "";
        var messageSpec =
          result.status === 429
            ? {
                key: "welcome.slow",
                fallbackEn: "A few tries in a row; give it a minute and try again."
              }
            : workerSays
              ? { key: null, fallbackEn: workerSays }
              : {
                  key: "welcome.invalidLink",
                  fallbackEn: "That welcome link is not valid any more. Enter your email below."
                };
        showForm(messageSpec);
      })
      .catch(function () {
        showForm({
          key: "welcome.tokenDown",
          fallbackEn: "We couldn't reach the server. Enter your email below to try again."
        });
      });
  }

  /**
   * Claims a single-use welcome code for the given email address.
   *
   * Updates button state, submits the mint request, renders the code on success,
   * or displays an actionable error message on failure.
   *
   * @param {string} email Subscriber email address.
   * @param {boolean} fromForm Whether the claim originated from manual form submission.
   * @return {!Promise<void>} Async task completion promise.
   */
  function claim(email, fromForm) {
    /* The button is disabled while it works, which drops keyboard focus to
       <body>: leave it on the answer. Not on a page that claimed by itself. */
    return attemptClaim(email, fromForm).then(function () {
      var target = card.hidden ? status : codeEl;
      if (!fromForm || !target || target.hidden) return;
      target.setAttribute("tabindex", "-1");
      if (typeof target.focus === "function") target.focus();
    });
  }

  function attemptClaim(email, fromForm) {
    var button = form ? form.querySelector('button[type="submit"]') : null;
    var label = button ? button.textContent : "";
    isClaiming = true;
    if (button) {
      button.disabled = true;
      button.textContent = tr("welcome.gettingIt", "Getting it...");
    }
    sayKey("welcome.sending", "Sending your code...", false);

    return request({ email: email })
      .then(function (result) {
        isClaiming = false;
        if (button) {
          button.disabled = false;
          button.textContent = tr("welcome.emailMyCode", label || "Email my code");
        }
        if (result.ok && result.body.configured === false) {
          /* Documented state, not a failure: no shared coupon id is set on the
             Worker yet. */
          showFallbackOrNothing();
          return;
        }
        if (result.ok && result.body.emailed === true) {
          showEmailed(typeof result.body.message === "string" ? result.body.message.trim() : "");
          return;
        }
        /* A real refusal. Never invent a code and never silently show the
           shared one as if it were personal -- say what happened, and let them
           try again if they typed the address wrong. */
        /* A 4xx carries the Worker's own reason ("Please enter the email
           address you just subscribed with."); show it rather than a generic
           "couldn't make your code" (2026-12 audit). */
        var workerSays =
          result.status >= 400 &&
          result.status < 500 &&
          result.status !== 429 &&
          result.body &&
          typeof result.body.error === "string"
            ? result.body.error.trim()
            : "";
        var messageSpec =
          result.status === 429
            ? {
                key: "welcome.slow",
                fallbackEn: "A few tries in a row; give it a minute and try again."
              }
            : workerSays
              ? { key: null, fallbackEn: workerSays }
              : {
                  key: "welcome.failed",
                  fallbackEn: "We couldn't send your code just now. Try again in a moment."
                };
        if (fromForm) {
          if (messageSpec.key) sayKey(messageSpec.key, messageSpec.fallbackEn, true);
          else say(messageSpec.fallbackEn, true);
        } else {
          showForm(messageSpec);
        }
      })
      .catch(function () {
        isClaiming = false;
        if (button) {
          button.disabled = false;
          button.textContent = tr("welcome.emailMyCode", label || "Email my code");
        }
        var messageSpec = {
          key: "welcome.down",
          fallbackEn: "We couldn't reach the server. Try again in a moment."
        };
        if (fromForm) sayKey(messageSpec.key, messageSpec.fallbackEn, true);
        else showForm(messageSpec);
      });
  }

  if (form) {
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (isClaiming) return;
      var input = document.getElementById("welcome_email");
      var typed = input ? input.value.trim() : "";
      if (!EMAIL_RE.test(typed)) {
        sayKey("welcome.badEmail", "That doesn't look like an email address.", true);
        if (input) {
          input.setAttribute("aria-invalid", "true");
          if (status && status.id) input.setAttribute("aria-describedby", status.id);
          if (typeof input.focus === "function") input.focus();
        }
        return;
      }
      input.removeAttribute("aria-invalid");
      claim(typed, true);
    });
  }

  /* Read either a signed inbox claim token (?t=...) or a legacy email query
     parameter, then scrub the query string from browser history immediately so
     neither a token nor an email sits in the address bar or shared URLs. */
  var tokenFromUrl;
  var emailFromUrl;
  try {
    var params = new URLSearchParams(window.location.search);
    tokenFromUrl = (params.get("t") || params.get("token") || "").trim();
    emailFromUrl = (
      params.get("email") ||
      params.get("email_address") ||
      params.get("subscriber_email") ||
      ""
    ).trim();
  } catch {
    tokenFromUrl = "";
    emailFromUrl = "";
  }
  if (
    (tokenFromUrl || emailFromUrl) &&
    window.history &&
    typeof window.history.replaceState === "function"
  ) {
    try {
      window.history.replaceState(null, "", window.location.pathname + window.location.hash);
    } catch {
      /* Ignore URL manipulation failures. */
    }
  }

  if (tokenFromUrl) {
    claimWithToken(tokenFromUrl);
  } else if (EMAIL_RE.test(emailFromUrl)) {
    claim(emailFromUrl, false);
  } else {
    /* Direct visit without a signed link: show the manual email form fallback. */
    showForm();
  }

  if (copyBtn) {
    copyBtn.addEventListener("click", function () {
      var code = codeEl ? codeEl.textContent.trim() : "";
      if (!code) return;

      function onCopied() {
        copiedCode = code;
        copyBtn.textContent = tr("welcome.copied", "Copied!");
        if (copyStatus) {
          copyStatus.textContent = tr(
            "tpl.welcomeCodeCopied",
            "Discount code {code} copied to clipboard",
            { code: code }
          );
        }
        setTimeout(function () {
          copiedCode = "";
          copyBtn.textContent = tr("welcome.copyCode", "Copy Code");
          if (copyStatus) {
            copyStatus.textContent = "";
          }
        }, 2500);
      }

      function fallbackSelect() {
        try {
          var range = document.createRange();
          range.selectNodeContents(codeEl);
          var sel = window.getSelection();
          if (sel) {
            sel.removeAllRanges();
            sel.addRange(range);
          }
        } catch {
          /* Ignore selection failures. */
        }
        copiedCode = "";
        copyBtn.textContent = "Select & copy";
        if (copyStatus) {
          copyStatus.textContent =
            "Copying is unavailable here. Discount code " +
            code +
            " is selected; copy it manually.";
        }
      }

      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        navigator.clipboard.writeText(code).then(onCopied).catch(fallbackSelect);
      } else {
        fallbackSelect();
      }
    });
  }
})();
