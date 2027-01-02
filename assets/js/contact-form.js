/* global module */
/**
 * @fileoverview Contact form order prefill, topic/bulk field sync, and
 * first-party /api/contact submit handler.
 *
 * Loaded only by contact.html as a plain deferred <script> BEFORE main.js.
 * Publishes window.YL_CONTACT_FORM (called once by main.js). In Node unit
 * tests main.js imports it with require("./contact-form.js").
 */
(function (root) {
  "use strict";

  function makeContactForm(shared) {
    shared = shared || {};
    var qsa = shared.qsa;
    var focusConfirmation = shared.focusConfirmation;
    var waitForFormTurnstile = shared.waitForFormTurnstile;
    var resetFormTurnstile = shared.resetFormTurnstile;
    var callFetchWithTimeoutJson = shared.callFetchWithTimeoutJson;
    var showFormFallback = shared.showFormFallback;

    var ORDER_REF_RE = /^[A-Za-z0-9_-]{3,40}$/;

    function sanitizeOrderRef(raw) {
      if (typeof raw !== "string") return "";
      var trimmed = raw.trim();
      return ORDER_REF_RE.test(trimmed) ? trimmed : "";
    }

    function prefillContactOrderRef(forms, searchStr) {
      if (!forms || !forms.length) return "";
      var search =
        searchStr !== undefined
          ? searchStr
          : typeof window !== "undefined" && window.location
            ? window.location.search
            : "";
      if (!search) return "";
      var orderRef = "";
      try {
        orderRef = sanitizeOrderRef(new URLSearchParams(search).get("order"));
      } catch {
        orderRef = "";
      }
      if (!orderRef) return "";
      [...forms].forEach(function (form) {
        if (!form || typeof form.querySelector !== "function") return;
        var orderInput = form.querySelector('input[name="order"], input[name="order_ref"], #order');
        if (orderInput && !String(orderInput.value || "").trim()) {
          orderInput.value = orderRef;
          return;
        }
        var msgField = form.querySelector('textarea[name="message"], #message');
        if (msgField && !String(msgField.value || "").trim()) {
          msgField.value = "Order reference: " + orderRef + "\n\n";
        }
      });
      return orderRef;
    }

    var WHOLESALE_EMAIL = "wholesale@yallternativeliving.com";
    var HELLO_EMAIL = "hello@yallternativeliving.com";

    var normalizeContactTopic = (raw) => {
      var v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
      return /^(wholesale|stockist|retail)$/.test(v)
        ? "wholesale"
        : /^(custom|bulk|event)$/.test(v)
          ? "custom"
          : "general";
    };
    var isWholesaleTopic = (t) => t === "wholesale" || t === "custom";
    var getContactFallbackEmail = (form) => {
      var sel = form?.querySelector?.('select[name="topic"], input[name="topic"], #topic');
      if (sel && isWholesaleTopic(normalizeContactTopic(sel.value))) {
        var doc = form?.ownerDocument || (typeof document !== "undefined" ? document : null);
        var link = doc?.querySelector?.(".wholesale-email-link");
        var href = String(link?.getAttribute?.("href") || "");
        var fromHref = href.toLowerCase().startsWith("mailto:")
          ? href.slice(7).split("?")[0].trim()
          : "";
        var candidate = fromHref || String(link?.textContent || "").trim();
        if (candidate && EMAIL_RE.test(candidate)) return candidate;
        return WHOLESALE_EMAIL;
      }
      return HELLO_EMAIL;
    };
    function syncContactTopic(form, searchStr) {
      var sel = form?.querySelector?.('select[name="topic"], input[name="topic"], #topic');
      if (!form?.querySelector) return "general";
      if (searchStr && sel && sel.tagName === "SELECT") {
        try {
          var rt = new URLSearchParams(searchStr).get("topic");
          if (rt) sel.value = normalizeContactTopic(rt);
        } catch {
          // Ignore malformed query string
        }
      }
      var active = sel ? normalizeContactTopic(sel.value) : "general";
      var showBulk = isWholesaleTopic(active);
      var bulk = form.querySelector("#contactBulkFields, .contact-bulk-fields");
      if (bulk) {
        bulk.hidden = !showBulk;
        bulk.querySelectorAll?.("input, textarea, select").forEach((el) => {
          el.disabled = !showBulk;
        });
      }
      return active;
    }

    var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    function fieldErrorMessage(el) {
      var val = String(el.value || "").trim();
      var id = (el.id || el.name || "").toLowerCase();
      if (!val) {
        if (el.tagName === "SELECT") return "Please select an option.";
        if (id.includes("name")) return "Please enter your name.";
        if (el.type === "email" || id.includes("email"))
          return "Please enter a valid email address.";
        if (id.includes("message")) return "Please enter a message.";
        return "Please fill out this field.";
      }
      if (el.type === "email" && !EMAIL_RE.test(val)) {
        return "Please enter a valid email address.";
      }
      return "";
    }

    function clearFieldError(el) {
      if (!el || typeof el.removeAttribute !== "function") return;
      el.removeAttribute("aria-invalid");
      var errId = el.id ? el.id + "-error" : "";
      var wrap = typeof el.closest === "function" ? el.closest(".field") : null;
      var errEl = wrap && errId ? wrap.querySelector("#" + errId) : null;
      if (errEl && errEl.parentNode) errEl.parentNode.removeChild(errEl);
      var desc = el.getAttribute("aria-describedby") || "";
      if (desc && errId) {
        var next = desc
          .split(/\s+/)
          .filter((t) => t && t !== errId)
          .join(" ");
        if (next) el.setAttribute("aria-describedby", next);
        else el.removeAttribute("aria-describedby");
      }
    }

    function setFieldError(el, msg) {
      if (!el || typeof el.setAttribute !== "function") return;
      el.setAttribute("aria-invalid", "true");
      var wrap = typeof el.closest === "function" ? el.closest(".field") : null;
      if (!wrap || typeof wrap.ownerDocument?.createElement !== "function") return;
      var errId = (el.id || el.name || "field") + "-error";
      var errEl = wrap.querySelector("#" + errId);
      if (!errEl) {
        errEl = wrap.ownerDocument.createElement("p");
        errEl.id = errId;
        errEl.className = "field-error";
        errEl.setAttribute("role", "alert");
        wrap.appendChild(errEl);
      }
      errEl.textContent = msg;
      var desc = el.getAttribute("aria-describedby") || "";
      var tokens = desc.split(/\s+/).filter(Boolean);
      if (!tokens.includes(errId)) {
        tokens.push(errId);
        el.setAttribute("aria-describedby", tokens.join(" "));
      }
    }

    function validateContactForm(form) {
      if (!form || typeof form.querySelectorAll !== "function")
        return { valid: true, firstInvalid: null };
      var controls = [...form.querySelectorAll("[required]")];
      var firstInvalid = null;
      controls.forEach((el) => {
        if (el.disabled) return;
        var msg = fieldErrorMessage(el);
        if (msg) {
          setFieldError(el, msg);
          if (!firstInvalid) firstInvalid = el;
        } else {
          clearFieldError(el);
        }
      });
      return { valid: !firstInvalid, firstInvalid: firstInvalid };
    }

    function initContactForms() {
      var contactForms = qsa(".contact-form");
      if (!contactForms.length) return;
      if (window.location.search.includes("sent=1")) {
        contactForms.forEach((form) => {
          var col = form.closest(".contact-form-col");
          if (col) col.classList.add("is-submitted");
        });
        if (window.history && window.history.replaceState) {
          window.history.replaceState({}, "", window.location.pathname + window.location.hash);
        }
      }
      prefillContactOrderRef(contactForms, window.location.search);
      contactForms.forEach(function (form) {
        syncContactTopic(form, window.location.search);
        var topicSel = form.querySelector('select[name="topic"], #topic');
        if (topicSel) {
          topicSel.addEventListener("change", () => {
            syncContactTopic(form);
          });
        }
        var onFieldEdit = (ev) => {
          var el = ev && ev.target;
          if (!el || el.getAttribute?.("aria-invalid") !== "true") return;
          if (!fieldErrorMessage(el)) clearFieldError(el);
        };
        form.addEventListener("input", onFieldEdit);
        form.addEventListener("change", onFieldEdit);
        form.addEventListener("submit", function (e) {
          var check = validateContactForm(form);
          if (!check.valid) {
            e.preventDefault();
            if (check.firstInvalid && typeof check.firstInvalid.focus === "function") {
              check.firstInvalid.focus();
            }
            return;
          }
          var col = form.closest(".contact-form-col");
          var fallbackEmail = getContactFallbackEmail(form);
          if (form.action.includes("YOUR_FORM_ID")) {
            e.preventDefault();
            showFormFallback(
              form,
              "This form isn't connected yet, so your message wasn't sent. Please email us directly at ",
              fallbackEmail
            );
            return;
          }
          if (!window.fetch) return;
          e.preventDefault();
          var submitBtn = form.querySelector('button[type="submit"]');
          var submitLabel = submitBtn ? submitBtn.textContent : "";
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = "Sending…";
          }
          var restoreBtn = function () {
            if (!submitBtn) return;
            submitBtn.disabled = false;
            submitBtn.textContent = submitLabel;
          };
          waitForFormTurnstile(form)
            .then(() => {
              return callFetchWithTimeoutJson(form.action, {
                method: "POST",
                body: new FormData(form),
                headers: { Accept: "application/json" }
              });
            })
            .then(function (result) {
              var body = result.isJson ? result.data : null;
              /* Success is the Worker SAYING so ({ ok: true, sent: true }), not
                 merely a 200: a proxy or edge page that answers 200 with
                 HTML used to wipe the form and thank the shopper for a
                 message that went nowhere. */
              if (result.ok && body && body.sent === true) {
                var oldFallback = form.querySelector(".form-fallback-note");
                if (oldFallback) oldFallback.remove();
                if (col) {
                  col.classList.add("is-submitted");
                  if (typeof col.scrollIntoView === "function") {
                    col.scrollIntoView({ behavior: "smooth", block: "start" });
                  }
                  focusConfirmation(col.querySelector(".contact-form-confirm"));
                }
                form.reset();
                form.querySelectorAll?.("[aria-invalid='true']").forEach(clearFieldError);
                syncContactTopic(form);
                resetFormTurnstile(form);
                restoreBtn();
              } else {
                resetFormTurnstile(form);
                restoreBtn();
                showFormFallback(
                  form,
                  (body && body.error) ||
                    "Could not send your message right now. Please email us directly at ",
                  fallbackEmail
                );
              }
            })
            .catch(() => {
              resetFormTurnstile(form);
              restoreBtn();
              showFormFallback(
                form,
                "Could not send your message right now. Please email us directly at ",
                fallbackEmail
              );
            });
        });
      });
    }

    return {
      sanitizeOrderRef: sanitizeOrderRef,
      prefillContactOrderRef: prefillContactOrderRef,
      normalizeContactTopic: normalizeContactTopic,
      syncContactTopic: syncContactTopic,
      getContactFallbackEmail: getContactFallbackEmail,
      validateContactForm: validateContactForm,
      initContactForms: initContactForms
    };
  }

  if (root) root.YL_CONTACT_FORM = makeContactForm;
  if (typeof module !== "undefined" && module.exports) module.exports = makeContactForm;
})(typeof window !== "undefined" ? window : globalThis);
