/* global module */
/**
 * @fileoverview On-demand Email preferences card for orders.html.
 * Loaded lazily by assets/js/orders.js only when `emailPreferences` is present.
 *
 * SECURITY INVARIANT: Never uses innerHTML; all strings are written via
 * textContent and DOM nodes are constructed via el()/createElement().
 */
(function (root) {
  "use strict";

  var EMAIL_PREFS_ENDPOINT = "/api/orders/email-preferences";
  var CONTACT_EMAIL = "orders@yallternativeliving.com";

  function create(ctx) {
    var el = ctx.el;
    var tr = ctx.tr;
    var request = ctx.request;
    var readSession = ctx.readSession;
    var txt = (s) => document.createTextNode(s);
    var isFn = (x) => typeof x === "function";

    function mkBtn(cls, text, onClick) {
      var b = el("button", cls, text);
      b.type = "button";
      if (onClick) b.addEventListener("click", onClick);
      return b;
    }

    function renderEmailPreferences(emailPreferences, ordersData) {
      var box = el("section", "orders-email-prefs");
      box.setAttribute("aria-label", tr("orders.emailPrefsAria", "Email preferences"));

      var isBounced = Boolean(emailPreferences && emailPreferences.bounced);
      var isManual = Boolean(emailPreferences && emailPreferences.manualSuppressed);
      var isReadOnly = isBounced || isManual;
      var topicsState =
        emailPreferences && emailPreferences.topics && typeof emailPreferences.topics === "object"
          ? emailPreferences.topics
          : {};

      box.appendChild(
        el(
          "span",
          "orders-email-prefs-eyebrow",
          tr("orders.emailPrefsEyebrow", "Email preferences")
        )
      );
      box.appendChild(
        el(
          "h3",
          "orders-email-prefs-title",
          tr("orders.emailPrefsHeading", "Manage your automated emails")
        )
      );
      box.appendChild(
        el(
          "p",
          "orders-email-prefs-intro",
          tr(
            "orders.emailPrefsIntro",
            "Choose which automated emails you want from Y'allternative Living. Order receipts and shipping notices always go through."
          )
        )
      );

      if (isReadOnly) {
        var notice = el("div", "orders-email-prefs-notice");
        notice.setAttribute("role", "status");
        notice.appendChild(
          el(
            "strong",
            "orders-email-prefs-notice-title",
            tr("orders.emailPrefsPausedHeading", "Email delivery is paused")
          )
        );
        notice.appendChild(
          el(
            "p",
            "",
            isBounced
              ? tr(
                  "orders.emailPrefsBouncedBody",
                  "A previous email to this address bounced, so automated emails are paused and topic settings cannot be changed here."
                )
              : tr(
                  "orders.emailPrefsManualBody",
                  "Automated emails to this address are currently paused and topic settings cannot be changed here."
                )
          )
        );
        var supportLine = el("p", "", "");
        supportLine.appendChild(
          txt(tr("orders.emailPrefsSupportPrefix", "To restore delivery, email us at "))
        );
        var mailLink = el("a", "orders-email-prefs-support-link", CONTACT_EMAIL);
        mailLink.href = "mailto:" + CONTACT_EMAIL;
        supportLine.appendChild(mailLink);
        supportLine.appendChild(
          txt(tr("orders.emailPrefsSupportSuffix", " and we'll get you sorted out."))
        );
        notice.appendChild(supportLine);
        box.appendChild(notice);
      }

      var topicDefs = [
        {
          id: "lifecycle",
          label: tr("orders.emailPrefsLifecycleLabel", "Order follow-ups & loyalty"),
          desc: tr(
            "orders.emailPrefsLifecycleDesc",
            "Usage guides, review requests, replenishment reminders, loyalty rewards, and welcome codes."
          )
        },
        {
          id: "restock",
          label: tr("orders.emailPrefsRestockLabel", "Back-in-stock alerts"),
          desc: tr(
            "orders.emailPrefsRestockDesc",
            "One-time notifications when a sold-out item you asked about returns."
          )
        },
        {
          id: "market",
          label: tr("orders.emailPrefsMarketLabel", "Local market reminders"),
          desc: tr(
            "orders.emailPrefsMarketDesc",
            "A day-before heads-up when we'll have a table at an upcoming market."
          )
        },
        {
          id: "birthday",
          label: tr("orders.emailPrefsBirthdayLabel", "Birthday club rewards"),
          desc: tr(
            "orders.emailPrefsBirthdayDesc",
            "Your annual birthday treat and birthday date confirmations."
          )
        }
      ];

      var fieldset = el("fieldset");
      fieldset.className = "orders-email-prefs-fieldset";
      if (isReadOnly) fieldset.disabled = true;
      var legend = el("legend", "sr-only", tr("orders.emailPrefsLegend", "Email topics"));
      fieldset.appendChild(legend);

      var list = el("div", "orders-email-prefs-list" + (isReadOnly ? " is-readonly" : ""));
      var checkboxes = {};
      for (var ti = 0; ti < topicDefs.length; ti++) {
        var def = topicDefs[ti];
        var rowLabel = el("label", "orders-email-prefs-row");
        var cb = el("input");
        cb.type = "checkbox";
        cb.className = "orders-email-prefs-check";
        cb.name = "email_topic_" + def.id;
        cb.setAttribute("data-topic", def.id);
        cb.checked = !isReadOnly && Boolean(topicsState[def.id]);
        if (isReadOnly) cb.disabled = true;
        checkboxes[def.id] = cb;
        rowLabel.appendChild(cb);

        var textWrap = el("span", "orders-email-prefs-text");
        textWrap.appendChild(el("span", "orders-email-prefs-label", def.label));
        textWrap.appendChild(el("span", "orders-email-prefs-desc", def.desc));
        rowLabel.appendChild(textWrap);
        list.appendChild(rowLabel);
      }
      fieldset.appendChild(list);
      box.appendChild(fieldset);

      if (isReadOnly) return box;

      var footer = el("div", "orders-email-prefs-footer");
      var actions = el("div", "orders-email-prefs-actions");
      var saveBtn = mkBtn(
        "btn btn-primary btn-sm orders-email-prefs-save",
        tr("orders.emailPrefsSaveBtn", "Save preferences")
      );
      var unsubBtn = mkBtn(
        "btn btn-outline btn-sm orders-email-prefs-unsub",
        tr("orders.emailPrefsUnsubBtn", "Unsubscribe from all emails")
      );
      actions.appendChild(saveBtn);
      actions.appendChild(unsubBtn);
      footer.appendChild(actions);

      var statusEl = el("p", "orders-email-prefs-status", "");
      statusEl.setAttribute("role", "status");
      statusEl.setAttribute("aria-live", "polite");
      footer.appendChild(statusEl);
      box.appendChild(footer);

      function submitPrefs(payload) {
        var saveErr = tr(
          "orders.emailPrefsSaveError",
          "Could not update email preferences right now."
        );
        function setPrefsStatus(msg, cls) {
          statusEl.classList.remove("is-error", "is-saved");
          if (cls) statusEl.classList.add(cls);
          statusEl.textContent = msg;
        }
        var sessionToken = isFn(readSession) ? readSession() : "";
        if (!sessionToken) {
          setPrefsStatus(
            tr(
              "orders.emailPrefsSessionExpired",
              "Your orders session expired. Request a fresh link to update email preferences."
            ),
            "is-error"
          );
          return;
        }
        saveBtn.disabled = unsubBtn.disabled = true;
        setPrefsStatus(tr("orders.emailPrefsSaving", "Saving preferences…"));

        request(EMAIL_PREFS_ENDPOINT, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: "Bearer " + sessionToken
          },
          cache: "no-store",
          body: JSON.stringify(payload)
        })
          .then((res) => {
            if (!res || res.status !== 200 || !res.data || !res.data.emailPreferences) {
              throw new Error((res && res.data && res.data.error) || saveErr);
            }
            var nextPrefs = res.data.emailPreferences;
            if (ordersData) ordersData.emailPreferences = nextPrefs;
            if (nextPrefs.bounced || nextPrefs.manualSuppressed) {
              var readOnlyCard = renderEmailPreferences(nextPrefs, ordersData);
              if (box.parentNode) box.parentNode.replaceChild(readOnlyCard, box);
              var noticeEl = readOnlyCard.querySelector(".orders-email-prefs-notice");
              if (noticeEl) {
                noticeEl.setAttribute("tabindex", "-1");
                if (isFn(noticeEl.focus)) noticeEl.focus();
              }
              return;
            }
            if (res.data.ok !== true) {
              throw new Error((res.data && res.data.error) || saveErr);
            }
            var nextTopics = nextPrefs.topics || {};
            var anyOn = false;
            for (var k = 0; k < topicDefs.length; k++) {
              var id = topicDefs[k].id;
              var on = Boolean(nextTopics[id]);
              if (checkboxes[id]) checkboxes[id].checked = on;
              if (on) anyOn = true;
            }
            saveBtn.disabled = unsubBtn.disabled = false;
            setPrefsStatus(
              anyOn
                ? tr("orders.emailPrefsSaved", "Preferences saved")
                : tr("orders.emailPrefsUnsubSaved", "Unsubscribed from automated emails"),
              "is-saved"
            );
          })
          .catch((err) => {
            saveBtn.disabled = unsubBtn.disabled = false;
            setPrefsStatus((err && err.message) || saveErr, "is-error");
          });
      }

      saveBtn.addEventListener("click", () => {
        var topics = {};
        for (var t of topicDefs) topics[t.id] = Boolean(checkboxes[t.id]?.checked);
        submitPrefs({ topics: topics });
      });

      unsubBtn.addEventListener("click", () => {
        var topics = {};
        for (var t of topicDefs) topics[t.id] = false;
        submitPrefs({ unsubscribeAll: true, topics: topics });
      });

      return box;
    }

    return { renderEmailPreferences: renderEmailPreferences };
  }

  var api = { create: create };
  if (root) root.YL_ORDERS_EMAIL_PREFS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
