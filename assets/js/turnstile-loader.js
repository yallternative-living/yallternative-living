/**
 * @fileoverview Lazy on-demand Cloudflare Turnstile loader and token helper for
 * Y'allternative Living protected storefront forms.
 *
 * Loaded on demand by `assets/js/telemetry.js` only when `site.turnstileSiteKey`
 * is configured and a shopper interacts with or submits a protected form.
 */
/* global module */
(function (root) {
  "use strict";

  var TURNSTILE_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  var TURNSTILE_FORM_SELECTOR =
    ".contact-form, .review-form, #restock-alert-modal, #restockAlertForm, #eventsMarketAlertForm, #ordersRequestForm, .yl-cart-loyalty-vault, #quizEmailForm, #pdpQaForm";
  var TURNSTILE_RETRY_GRACE_MS = 2500;
  /* Set by an active Turnstile loader: mounts the widget into a form. */
  var mountTurnstileInto = null;
  var activeWin = null;

  /**
   * Resolves the stable Turnstile action name (1-32 chars, [A-Za-z0-9_-]) for
   * each protected form surface. Must match `TURNSTILE_ACTIONS` in
   * `workers/routes/turnstile.js`.
   * @param {?Element} targetForm
   * @return {string}
   */
  function resolveTurnstileAction(targetForm) {
    if (!targetForm) return "";
    var explicit =
      typeof targetForm.getAttribute === "function"
        ? String(targetForm.getAttribute("data-turnstile-action") || "").trim()
        : "";
    if (/^[A-Za-z0-9_-]{1,32}$/.test(explicit)) return explicit;
    var id = String(targetForm.id || "");
    var cls = typeof targetForm.className === "string" ? targetForm.className : "";
    if (id === "ordersRequestForm") return "order_code";
    if (id === "quizEmailForm") return "quiz_routine";
    if (id === "pdpQaForm") return "product_question";
    if (id === "eventsMarketAlertForm" || cls.indexOf("events-market-alert-form") !== -1) {
      return "market_alert";
    }
    if (
      id === "restockAlertForm" ||
      id === "restock-alert-modal" ||
      cls.indexOf("restock-alert-form") !== -1
    ) {
      return "restock_alert";
    }
    if (cls.indexOf("review-form") !== -1) return "review";
    if (cls.indexOf("contact-form") !== -1) return "contact";
    return "";
  }

  function resolveTurnstileTarget(container) {
    if (!container) return null;
    if (container.tagName === "FORM") return container;
    var inner =
      typeof container.querySelector === "function" ? container.querySelector("form") : null;
    return inner && inner.tagName === "FORM" ? inner : container;
  }

  function findTurnstileSlot(targetForm) {
    var slot =
      targetForm && typeof targetForm.querySelector === "function"
        ? targetForm.querySelector(".yl-turnstile-slot")
        : null;
    if (
      !slot &&
      targetForm &&
      targetForm.id === "ordersRequestForm" &&
      targetForm.parentElement &&
      typeof targetForm.parentElement.querySelector === "function"
    ) {
      slot = targetForm.parentElement.querySelector(".yl-turnstile-slot");
    }
    return slot;
  }

  /**
   * Reads the current single-use `cf-turnstile-response` token for a form.
   * @param {?Element} form
   * @param {?Object=} winOverride
   * @return {string}
   */
  function getTurnstileToken(form, winOverride) {
    var target = resolveTurnstileTarget(form);
    if (!target) return "";
    try {
      var input =
        typeof target.querySelector === "function"
          ? target.querySelector('input[name="cf-turnstile-response"]')
          : null;
      if (!input) {
        var slot = findTurnstileSlot(target);
        input =
          slot && typeof slot.querySelector === "function"
            ? slot.querySelector('input[name="cf-turnstile-response"]')
            : null;
      }
      if (input && typeof input.value === "string" && input.value.trim()) {
        return input.value.trim();
      }
      var w = winOverride || root;
      var widgetId =
        target._ylTurnstileWidgetId !== undefined
          ? target._ylTurnstileWidgetId
          : typeof target.getAttribute === "function"
            ? target.getAttribute("data-yl-turnstile-widget-id")
            : null;
      if (
        widgetId !== null &&
        widgetId !== undefined &&
        widgetId !== "" &&
        w &&
        w.turnstile &&
        typeof w.turnstile.getResponse === "function"
      ) {
        return String(w.turnstile.getResponse(widgetId) || "").trim();
      }
    } catch {
      /* ignore */
    }
    return "";
  }

  /**
   * Resets a form's explicitly rendered Turnstile widget after an AJAX
   * submission attempt so retries always receive a fresh single-use token.
   * @param {?Element} form
   * @param {?Object=} winOverride
   * @return {boolean}
   */
  function resetTurnstile(form, winOverride) {
    var target = resolveTurnstileTarget(form);
    if (!target) return false;
    try {
      var w = winOverride || root;
      var widgetId =
        target._ylTurnstileWidgetId !== undefined
          ? target._ylTurnstileWidgetId
          : typeof target.getAttribute === "function"
            ? target.getAttribute("data-yl-turnstile-widget-id")
            : null;
      var desiredAction = resolveTurnstileAction(target);
      var actionChanged = Boolean(
        target._ylTurnstileAction && desiredAction && target._ylTurnstileAction !== desiredAction
      );
      if (widgetId !== null && widgetId !== undefined && widgetId !== "" && w && w.turnstile) {
        if (actionChanged) {
          if (typeof w.turnstile.remove === "function") w.turnstile.remove(widgetId);
          delete target._ylTurnstileWidgetId;
          delete target._ylTurnstileAction;
          if (typeof target.removeAttribute === "function") {
            target.removeAttribute("data-yl-turnstile-rendered");
            target.removeAttribute("data-yl-turnstile-widget-id");
          }
          var oldSlot = findTurnstileSlot(target);
          if (oldSlot) oldSlot.textContent = "";
          return true;
        }
        if (typeof w.turnstile.reset === "function") {
          w.turnstile.reset(widgetId);
          return true;
        }
      } else if (actionChanged) {
        delete target._ylTurnstileWidgetId;
        delete target._ylTurnstileAction;
        if (typeof target.removeAttribute === "function") {
          target.removeAttribute("data-yl-turnstile-rendered");
          target.removeAttribute("data-yl-turnstile-widget-id");
        }
        var staleSlot = findTurnstileSlot(target);
        if (staleSlot) staleSlot.textContent = "";
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  /**
   * Lazily loads Cloudflare Turnstile only when site.turnstileSiteKey is configured
   * and a visitor focuses or interacts with one of the protected forms.
   * Completely inert when unset.
   * @param {Object=} deps Optional dependencies for testing.
   * @return {{active: boolean, loadScript: Function, mountIntoForm: Function}}
   */
  function initTurnstileLoader(deps) {
    var d = deps || {};
    var win = d.window || root;
    var doc = d.document || (typeof document !== "undefined" ? document : null);
    var siteKey =
      win &&
      win.YL_CONTENT &&
      win.YL_CONTENT.site &&
      typeof win.YL_CONTENT.site.turnstileSiteKey === "string"
        ? win.YL_CONTENT.site.turnstileSiteKey.trim()
        : "";

    if (!siteKey || !doc || typeof doc.addEventListener !== "function") {
      return {
        active: false,
        loadScript: function () {
          return Promise.resolve(null);
        },
        mountIntoForm: function () {}
      };
    }

    var scriptPromise = null;

    function loadScript() {
      if (win && win.turnstile && typeof win.turnstile.render === "function") {
        return Promise.resolve(win.turnstile);
      }
      if (scriptPromise) return scriptPromise;
      scriptPromise = new Promise(function (resolve) {
        try {
          var existing =
            typeof doc.querySelector === "function"
              ? doc.querySelector('script[src*="challenges.cloudflare.com/turnstile"]')
              : null;
          if (existing) {
            existing.addEventListener(
              "load",
              function () {
                resolve((win && win.turnstile) || null);
              },
              { once: true }
            );
            existing.addEventListener(
              "error",
              function () {
                scriptPromise = null;
                if (existing.parentNode && typeof existing.parentNode.removeChild === "function") {
                  existing.parentNode.removeChild(existing);
                }
                resolve(null);
              },
              { once: true }
            );
            return;
          }
          var s = doc.createElement("script");
          s.src = TURNSTILE_SRC;
          s.async = true;
          s.defer = true;
          s.addEventListener(
            "load",
            function () {
              resolve((win && win.turnstile) || null);
            },
            { once: true }
          );
          s.addEventListener(
            "error",
            function () {
              scriptPromise = null;
              if (s.parentNode && typeof s.parentNode.removeChild === "function") {
                s.parentNode.removeChild(s);
              }
              resolve(null);
            },
            { once: true }
          );
          (doc.head || doc.body || doc.documentElement).appendChild(s);
        } catch {
          scriptPromise = null;
          resolve(null);
        }
      });
      return scriptPromise;
    }

    function mountIntoForm(container) {
      if (!container) return;
      var form =
        container.tagName === "FORM"
          ? container
          : typeof container.querySelector === "function"
            ? container.querySelector("form")
            : null;
      var targetForm = form || container;
      var action = resolveTurnstileAction(targetForm) || resolveTurnstileAction(container);
      if (
        targetForm.getAttribute &&
        targetForm.getAttribute("data-yl-turnstile-rendered") === "1"
      ) {
        if (!targetForm._ylTurnstileAction || targetForm._ylTurnstileAction === action) {
          return;
        }
        resetTurnstile(targetForm, win);
      }
      targetForm._ylTurnstileAction = action;
      targetForm._ylTurnstileFailed = false;
      delete targetForm._ylTurnstileFailedAt;
      if (targetForm.setAttribute) {
        targetForm.setAttribute("data-yl-turnstile-rendered", "1");
      }
      loadScript().then(function (api) {
        if (!api || typeof api.render !== "function") {
          // waitForTurnstileToken stops waiting on a script that never loaded.
          targetForm._ylTurnstileFailed = true;
          if (targetForm.removeAttribute) {
            targetForm.removeAttribute("data-yl-turnstile-rendered");
          }
          return;
        }
        try {
          var slot = findTurnstileSlot(targetForm);
          if (!slot) {
            slot = doc.createElement("div");
            slot.className = "yl-turnstile-slot";
            var submitBtn =
              typeof targetForm.querySelector === "function"
                ? targetForm.querySelector('button[type="submit"]')
                : null;
            if (
              submitBtn &&
              submitBtn.parentNode &&
              typeof submitBtn.parentNode.insertBefore === "function"
            ) {
              submitBtn.parentNode.insertBefore(slot, submitBtn);
            } else if (typeof targetForm.appendChild === "function") {
              targetForm.appendChild(slot);
            }
          }
          var renderOpts = {
            sitekey: siteKey,
            appearance: "interaction-only",
            responseField: true,
            responseFieldName: "cf-turnstile-response",
            /* A widget that errors or times out used to leave the submit
               waiting out the full 6s in waitForTurnstileToken with a
               disabled button, because only a failed SCRIPT load set the
               flag it watches. Now the widget's own failure sets it too, so
               the form sends at once and the Worker decides; a later
               successful challenge clears it again. */
            callback: function () {
              targetForm._ylTurnstileFailed = false;
            },
            "error-callback": function () {
              targetForm._ylTurnstileFailed = true;
              targetForm._ylTurnstileFailedAt = Date.now();
              return true;
            },
            "timeout-callback": function () {
              targetForm._ylTurnstileFailed = true;
              targetForm._ylTurnstileFailedAt = Date.now();
            }
          };
          if (action) renderOpts.action = action;
          var widgetId = api.render(slot, renderOpts);
          if (widgetId !== undefined && widgetId !== null) {
            targetForm._ylTurnstileWidgetId = widgetId;
            if (targetForm.setAttribute) {
              targetForm.setAttribute("data-yl-turnstile-widget-id", String(widgetId));
            }
          }
        } catch {
          /* never break form submission */
        }
      });
    }

    function onFormInteract(e) {
      try {
        var target = e && e.target;
        if (!target || typeof target.closest !== "function") return;
        var match = target.closest(TURNSTILE_FORM_SELECTOR);
        if (match) mountIntoForm(match);
      } catch {
        /* ignore */
      }
    }

    mountTurnstileInto = mountIntoForm;
    activeWin = win;
    if (d.listen !== false) {
      doc.addEventListener("focusin", onFormInteract);
      doc.addEventListener("pointerdown", onFormInteract);
    }

    return {
      active: true,
      loadScript: loadScript,
      mountIntoForm: mountIntoForm
    };
  }

  /**
   * Resolves with the form's Turnstile token once there is one. Submit used
   * to read whatever token existed at that instant, and the widget only starts
   * loading on the first focus in the form, so a quick (or autofilled) submit
   * went out with none and the Worker answered "Bot check failed" (2026-12
   * audit). Resolves at once with "" when Turnstile is not configured, as
   * soon as the script has failed to load (a blocked challenges.cloudflare.com),
   * and with "" after `timeoutMs` otherwise. The caller sends either way and
   * lets the Worker decide: whether it enforces the check is its own config.
   * @param {Element} form
   * @param {number=} timeoutMs default 6000
   * @return {!Promise<string>}
   */
  function waitForTurnstileToken(form, timeoutMs, winOverride) {
    var w = winOverride || activeWin || root;
    var target = resolveTurnstileTarget(form);
    var now = getTurnstileToken(target, w);
    if (now || !mountTurnstileInto || !target) return Promise.resolve(now);
    try {
      var rendered =
        typeof target.getAttribute === "function" &&
        target.getAttribute("data-yl-turnstile-rendered") === "1";
      var desired = resolveTurnstileAction(target);
      if (
        !rendered ||
        (target._ylTurnstileAction && desired && target._ylTurnstileAction !== desired)
      ) {
        mountTurnstileInto(form);
      }
    } catch {
      /* never block a submission on the widget */
    }
    var limit = typeof timeoutMs === "number" && timeoutMs >= 0 ? timeoutMs : 6000;
    var started = Date.now();
    return new Promise(function (resolve) {
      (function check() {
        var token = getTurnstileToken(target, w);
        /* A script that never loaded has no retry coming, so it ends the wait
           at once. A widget that errored retries by itself: a submit in the
           first moments after the error waits out that retry instead of
           going to the Worker with no token and coming back "Bot check
           failed". */
        var failed =
          target._ylTurnstileFailed &&
          (typeof target._ylTurnstileFailedAt !== "number" ||
            Date.now() - target._ylTurnstileFailedAt >= TURNSTILE_RETRY_GRACE_MS);
        if (token || failed || Date.now() - started >= limit) {
          resolve(token);
          return;
        }
        setTimeout(check, 100);
      })();
    });
  }

  var api = {
    TURNSTILE_SRC: TURNSTILE_SRC,
    TURNSTILE_FORM_SELECTOR: TURNSTILE_FORM_SELECTOR,
    resolveTurnstileAction: resolveTurnstileAction,
    resolveTurnstileTarget: resolveTurnstileTarget,
    getTurnstileToken: getTurnstileToken,
    waitForTurnstileToken: waitForTurnstileToken,
    resetTurnstile: resetTurnstile,
    initTurnstileLoader: initTurnstileLoader
  };

  if (root && typeof root === "object") {
    root.YL_TURNSTILE_LOADER = api;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : this);
