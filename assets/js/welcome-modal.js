/* global module */
/**
 * @fileoverview On-demand Welcome 10% Off Modal controller.
 * Lazy-loaded alongside assets/css/welcome-modal.css when a visitor clicks the
 * announcement bar trigger or bottom-left teaser pill (see assets/js/main.js).
 */
(function (root) {
  "use strict";

  var FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  var DEFAULT_TITLE = "Get 10% Off Your First Order";
  var DEFAULT_SUBTEXT =
    "Drop your email for a welcome code, plus new batch alerts, market dates, and the occasional bad pun. No spam, unsubscribe whenever.";

  function makeWelcomeModal(deps) {
    deps = deps || {};
    var byId =
      deps.byId ||
      function (id) {
        return typeof document !== "undefined" ? document.getElementById(id) : null;
      };
    var submitNewsletterForm = deps.submitNewsletterForm;
    var trapDialogTabFocus = deps.trapDialogTabFocus;
    var isNewsletterSubscribed =
      typeof deps.isNewsletterSubscribed === "function"
        ? deps.isNewsletterSubscribed
        : function () {
            return false;
          };

    var state = null;

    function getSiteCopy() {
      var site =
        (typeof window !== "undefined" && window.YL_CONTENT && window.YL_CONTENT.site) || {};
      var title =
        typeof site.newsletterTitle === "string" && site.newsletterTitle.trim()
          ? site.newsletterTitle.trim()
          : DEFAULT_TITLE;
      var subtext =
        typeof site.newsletterSubtext === "string" && site.newsletterSubtext.trim()
          ? site.newsletterSubtext.trim()
          : DEFAULT_SUBTEXT;
      return { title: title, subtext: subtext };
    }

    function buildDialog() {
      var existing = byId("yl-welcome-modal");
      if (existing) return existing;
      var copy = getSiteCopy();
      var dialog = document.createElement("dialog");
      dialog.id = "yl-welcome-modal";
      dialog.className = "yl-welcome-modal";
      dialog.setAttribute("aria-labelledby", "yl-welcome-modal-title");
      dialog.setAttribute("aria-modal", "true");

      var closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.id = "yl-welcome-modal-close";
      closeBtn.className = "yl-welcome-modal-close";
      closeBtn.setAttribute("aria-label", "Close welcome modal");
      closeBtn.innerHTML =
        '<svg class="yl-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13"/></svg>';
      dialog.appendChild(closeBtn);

      var body = document.createElement("div");
      body.className = "yl-welcome-modal-body footer-signup";

      var eyebrow = document.createElement("p");
      eyebrow.className = "yl-welcome-modal-eyebrow";
      eyebrow.textContent = "First-Order Welcome";
      body.appendChild(eyebrow);

      var heading = document.createElement("h2");
      heading.id = "yl-welcome-modal-title";
      heading.className = "yl-welcome-modal-title";
      heading.textContent = copy.title;
      body.appendChild(heading);

      var sub = document.createElement("p");
      sub.className = "yl-welcome-modal-sub";
      sub.textContent = copy.subtext;
      body.appendChild(sub);

      var confirm = document.createElement("p");
      confirm.className = "footer-signup-confirm";
      confirm.setAttribute("role", "status");
      confirm.setAttribute("aria-live", "polite");
      var glyph = document.createElement("span");
      glyph.className = "glyph";
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = "\u2713";
      confirm.appendChild(glyph);
      confirm.appendChild(
        document.createTextNode(" You're on the list, y'all! Keep an eye on your inbox.")
      );
      body.appendChild(confirm);

      var form = document.createElement("form");
      form.className = "yl-welcome-modal-form";
      form.setAttribute("action", "/api/newsletter-signup");
      form.setAttribute("method", "post");

      var field = document.createElement("div");
      field.className = "yl-welcome-field";
      var label = document.createElement("label");
      label.className = "yl-welcome-label";
      label.setAttribute("for", "yl-welcome-email");
      label.textContent = "Email address";
      var input = document.createElement("input");
      input.className = "yl-welcome-input";
      input.type = "email";
      input.id = "yl-welcome-email";
      input.name = "email_address";
      input.placeholder = "you@email.com";
      input.required = true;
      input.autocomplete = "email";
      field.appendChild(label);
      field.appendChild(input);
      form.appendChild(field);

      var submitBtn = document.createElement("button");
      submitBtn.type = "submit";
      submitBtn.className = "btn btn-primary yl-welcome-submit";
      submitBtn.textContent = "Join The List";
      form.appendChild(submitBtn);

      var note = document.createElement("p");
      note.className = "yl-welcome-modal-note";
      note.textContent = "Single-use code sent straight to your inbox.";
      form.appendChild(note);

      var hpWrap = document.createElement("div");
      hpWrap.className = "form-hp";
      hpWrap.setAttribute("aria-hidden", "true");
      hpWrap.setAttribute("inert", "");
      var hpLabel = document.createElement("label");
      hpLabel.setAttribute("for", "yl-welcome-website");
      hpLabel.textContent = "Leave this field blank";
      var hpInput = document.createElement("input");
      hpInput.type = "text";
      hpInput.id = "yl-welcome-website";
      hpInput.name = "footer_website";
      hpInput.tabIndex = -1;
      hpInput.autocomplete = "section-hp off";
      hpInput.setAttribute("data-lpignore", "true");
      hpInput.setAttribute("data-1p-ignore", "true");
      hpInput.setAttribute("data-bwignore", "true");
      hpInput.setAttribute("data-form-type", "other");
      hpInput.setAttribute("aria-hidden", "true");
      hpWrap.appendChild(hpLabel);
      hpWrap.appendChild(hpInput);
      form.appendChild(hpWrap);

      body.appendChild(form);
      dialog.appendChild(body);
      document.body.appendChild(dialog);
      return dialog;
    }

    function ensureState() {
      var dialog = buildDialog();
      if (!dialog) return null;
      if (state && state.dialog === dialog) return state;

      state = {
        dialog: dialog,
        body: dialog.querySelector(".yl-welcome-modal-body"),
        form: dialog.querySelector(".yl-welcome-modal-form"),
        emailInput: dialog.querySelector("#yl-welcome-email"),
        hpInput: dialog.querySelector("#yl-welcome-website"),
        closeBtn: dialog.querySelector("#yl-welcome-modal-close"),
        heading: dialog.querySelector("#yl-welcome-modal-title"),
        confirmEl: dialog.querySelector(".footer-signup-confirm"),
        lastOpener: null
      };

      if (state.closeBtn) {
        state.closeBtn.addEventListener("click", function (e) {
          e.preventDefault();
          close();
        });
      }

      dialog.addEventListener("click", function (e) {
        if (e.target === dialog) close();
      });

      dialog.addEventListener("cancel", function (e) {
        e.preventDefault();
        close();
      });

      dialog.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          e.preventDefault();
          close();
          return;
        }
        if (e.key === "Tab") {
          var a11y = typeof window !== "undefined" ? window.YL_A11y : null;
          if (a11y && typeof a11y.trapDialogTabFocus === "function") {
            a11y.trapDialogTabFocus(e, dialog, FOCUSABLE_SELECTOR);
          } else if (typeof trapDialogTabFocus === "function") {
            trapDialogTabFocus(e, dialog);
          }
        }
      });

      if (state.form) {
        state.form.addEventListener("submit", function (e) {
          e.preventDefault();
          if (state.hpInput && state.hpInput.value) return;
          if (typeof submitNewsletterForm === "function") {
            submitNewsletterForm(state.form, state.hpInput);
          }
        });
      }

      return state;
    }

    function open(opener) {
      var s = ensureState();
      if (!s) return;
      var a11y = typeof window !== "undefined" ? window.YL_A11y : null;
      s.lastOpener =
        a11y && typeof a11y.pickOpener === "function"
          ? a11y.pickOpener(opener, s.dialog)
          : opener || (typeof document !== "undefined" ? document.activeElement : null);

      var subscribed = isNewsletterSubscribed();
      if (s.body && s.body.classList) {
        s.body.classList.toggle("is-subscribed", Boolean(subscribed));
      }
      if (!subscribed && s.form) {
        var oldFallback = s.form.querySelector(".form-fallback-note");
        if (oldFallback) oldFallback.remove();
      }

      if (typeof s.dialog.showModal === "function") {
        if (!s.dialog.open && !s.dialog.hasAttribute("open")) {
          s.dialog.showModal();
        }
      } else {
        s.dialog.setAttribute("open", "");
      }

      var target = subscribed ? s.confirmEl || s.heading || s.closeBtn : s.emailInput || s.heading;
      if (target) {
        if (target === s.confirmEl || target === s.heading) {
          target.setAttribute("tabindex", "-1");
        }
        if (a11y && typeof a11y.focusQuietly === "function") {
          a11y.focusQuietly(target);
        } else if (typeof target.focus === "function") {
          target.focus();
        }
      }
    }

    function close() {
      if (!state || !state.dialog) return;
      if (typeof state.dialog.close === "function") {
        if (state.dialog.open || state.dialog.hasAttribute("open")) {
          state.dialog.close();
        }
      } else {
        state.dialog.removeAttribute("open");
      }

      var opener = state.lastOpener;
      state.lastOpener = null;
      var a11y = typeof window !== "undefined" ? window.YL_A11y : null;
      if (a11y && typeof a11y.restoreFocus === "function") {
        a11y.restoreFocus(opener, {
          fallback: ['[data-welcome-trigger="announcement"]', "main"],
          allowProgrammatic: true
        });
      } else if (opener && typeof opener.focus === "function") {
        opener.focus();
      }
    }

    return {
      open: open,
      close: close
    };
  }

  if (root) root.YL_WELCOME_MODAL = makeWelcomeModal;
  if (typeof module !== "undefined" && module.exports) module.exports = makeWelcomeModal;
})(typeof window !== "undefined" ? window : globalThis);
