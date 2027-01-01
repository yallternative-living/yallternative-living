/* global module */
/**
 * @fileoverview Lazy-loaded market-alert email capture markup and submission
 * controller for /events.html. Extracted from assets/js/events-engine.js.
 */
((root) => {
  "use strict";

  /* The sentence shown under the input, and the promise the shop is making.
   workers/routes/market-alerts.js stores this EXACT string on every row as
   `consent_text`, so a subscriber's record always says what they were told
   -- CONSENT_TEXT there and this constant are asserted equal by
   scripts/worker-market-alerts.test.js. Change one, change the other. */
  var MARKET_ALERT_CONSENT = "One email the day before each market. Unsubscribe any time.";

  var makeEventsMarketAlerts = (deps) => {
    deps = deps || {};
    var { attrEsc, callFetchWithTimeoutJson, resetFormTurnstile, tr, waitForFormTurnstile } = deps;

    function eventEmailCaptureHTML() {
      return (
        '<form class="events-market-alert-form" id="eventsMarketAlertForm" action="/api/market-alerts" method="post">' +
        '<p class="events-market-alert-title" id="eventsMarketAlertTitle" data-i18n="events.wantNextMarketDate">Want the next market date in your inbox?</p>' +
        '<label for="events_alert_email" class="sr-only" data-i18n="events.emailForMarketDates">Email address for market dates</label>' +
        '<input type="email" id="events_alert_email" name="email" placeholder="you@email.com" required autocomplete="email" aria-describedby="eventsMarketAlertTitle eventsMarketAlertConsent">' +
        '<button class="btn btn-primary btn-sm" type="submit" data-i18n="events.emailMeNextMarketDate">Email Me the Next Market Date</button>' +
        '<p class="muted events-market-alert-consent" id="eventsMarketAlertConsent" data-i18n="events.marketAlertConsent">' +
        attrEsc(MARKET_ALERT_CONSENT) +
        "</p>" +
        '<p class="muted" id="eventsMarketAlertStatus" role="status" aria-live="polite" hidden></p>' +
        '<div class="form-hp" aria-hidden="true" inert>' +
        '<label for="events_alert_website">Leave this field blank</label>' +
        '<input type="text" id="events_alert_website" name="website_hp" tabindex="-1" autocomplete="section-hp off" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-form-type="other" aria-hidden="true">' +
        "</div>" +
        "</form>"
      );
    }

    function initMarketAlertForm(scopeRoot) {
      var scope = scopeRoot || document;
      var form = scope.querySelector ? scope.querySelector("#eventsMarketAlertForm") : null;
      var status = scope.querySelector ? scope.querySelector("#eventsMarketAlertStatus") : null;
      if (!status) return;

      function say(message, isError, i18nKey) {
        if (i18nKey && status.setAttribute) {
          status.setAttribute("data-i18n", i18nKey);
        } else if (status.removeAttribute) {
          status.removeAttribute("data-i18n");
        }
        status.textContent = message;
        status.hidden = false;
        /* A failure has to be announced as one: role="status" is polite and
         does not imply severity. */
        status.setAttribute("role", isError ? "alert" : "status");
      }

      try {
        var landed = new URLSearchParams(window.location.search).get("market-alerts");
        if (landed === "saved") {
          say(
            tr("market.saved", "You're on the list. We'll write the day before each market."),
            false,
            "market.saved"
          );
        } else if (landed === "error") {
          say(
            tr("market.check", "That didn't save. Check the email address and try again."),
            true,
            "market.check"
          );
        }
      } catch {
        /* A URL we cannot parse is not worth breaking the page over. */
      }

      if (!form || !form.addEventListener) return;
      if (form.dataset && form.dataset.ylAlertBound === "1") return;
      if (form.dataset) form.dataset.ylAlertBound = "1";

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        var emailInput = form.querySelector('input[name="email"]');
        var honeypot = form.querySelector('input[name="website_hp"]');
        if (honeypot && honeypot.value) return; /* silent, same as every other form here */

        var email = emailInput ? String(emailInput.value || "").trim() : "";
        if (!email) {
          say(
            tr("market.need", "We need an email address to send the reminder to."),
            true,
            "market.need"
          );
          return;
        }

        var button = form.querySelector('button[type="submit"]');
        var label = button ? button.textContent : "";
        if (button) {
          button.disabled = true;
          button.textContent = tr("market.saving", "Saving...");
        }

        var marketPayload = { email: email };
        waitForFormTurnstile(form)
          .then((marketTs) => {
            if (marketTs) marketPayload["cf-turnstile-response"] = marketTs;
            return callFetchWithTimeoutJson(form.action, {
              method: "POST",
              headers: { "Content-Type": "application/json", Accept: "application/json" },
              body: JSON.stringify(marketPayload)
            });
          })
          .then((result) => {
            var body =
              result.isJson && result.data && typeof result.data === "object" ? result.data : {};
            resetFormTurnstile(form);
            if (button) {
              button.disabled = false;
              button.textContent = label;
            }
            if (result.ok && body.ok) {
              say(
                body.message ||
                  tr("market.saved", "You're on the list. We'll write the day before each market."),
                false,
                body.message ? null : "market.saved"
              );
              if (emailInput) emailInput.value = "";
              /* Confirmed saves only -- never the honeypot branch, never a
               refusal. No properties: the only thing anyone could attach here
               is the address that was just typed in. */
              if (window.plausible) {
                window.plausible("Market Alert Signup");
              }
            } else {
              say(
                body.error || tr("market.error", "That didn't save. Please try again in a moment."),
                true,
                body.error ? null : "market.error"
              );
            }
          })
          .catch(() => {
            resetFormTurnstile(form);
            if (button) {
              button.disabled = false;
              button.textContent = label;
            }
            say(
              tr("market.conn", "That didn't save. Please check your connection and try again."),
              true,
              "market.conn"
            );
          });
      });
    }

    return {
      MARKET_ALERT_CONSENT: MARKET_ALERT_CONSENT,
      eventEmailCaptureHTML: eventEmailCaptureHTML,
      initMarketAlertForm: initMarketAlertForm
    };
  };

  makeEventsMarketAlerts.MARKET_ALERT_CONSENT = MARKET_ALERT_CONSENT;

  root.YL_EVENTS_MARKET_ALERTS = makeEventsMarketAlerts;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = makeEventsMarketAlerts;
  }
})(typeof window !== "undefined" ? window : globalThis);
