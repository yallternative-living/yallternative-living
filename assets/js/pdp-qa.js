/* global module, require */
/** @fileoverview Lazy interactive product Q&A loader and submission controller. */
(function (root) {
  "use strict";
  var utils =
    (root && root.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && require("./storefront-utils.js")) ||
    {};
  var esc = utils.escapeHtml || ((s) => String(s ?? ""));
  var tr = utils.tr || ((k, v, fb) => (fb !== undefined ? fb : v));

  function ensureCss() {
    if (typeof document === "undefined" || document.querySelector('link[href*="pdp-qa.css"]'))
      return;
    var link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/assets/css/pdp-qa.css";
    (document.head || document.documentElement).appendChild(link);
  }

  function renderItems(listEl, items) {
    if (!listEl) return;
    if (!items || !items.length) {
      if (!listEl.children.length) {
        listEl.innerHTML =
          '<li class="pdp-qa-empty muted">' +
          esc(tr("qa.empty", "No questions yet — ask about scent, texture, or ingredients.")) +
          "</li>";
      }
      return;
    }
    listEl.querySelectorAll(".pdp-qa-empty").forEach((n) => n.remove());
    var seen = new Set(
      Array.from(listEl.querySelectorAll("[data-qa-id]")).map((el) => el.getAttribute("data-qa-id"))
    );
    items.forEach((q) => {
      if (!q || (q.id && seen.has(q.id))) return;
      if (q.id) seen.add(q.id);
      var li = document.createElement("li");
      li.className = "pdp-qa-item";
      li.setAttribute("data-qa-id", q.id || "");
      li.innerHTML =
        '<p class="pdp-qa-q">Q: ' +
        esc(q.question || "") +
        "</p>" +
        (q.answer ? '<p class="pdp-qa-a">A: ' + esc(q.answer) + "</p>" : "") +
        '<p class="pdp-qa-meta">' +
        esc(q.askerName || "Shopper") +
        "</p>";
      listEl.appendChild(li);
    });
  }

  function init(section) {
    if (!section || section._qaInit) return;
    section._qaInit = true;
    ensureCss();
    var productId = section.getAttribute("data-product-id") || "";
    var listEl = section.querySelector("#pdpQaList");
    var toggleBtn = section.querySelector("#pdpQaToggleBtn");
    var form = section.querySelector("#pdpQaForm");
    var statusEl = section.querySelector("#pdpQaStatus");
    var setStatus = (msg, isErr) => {
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.hidden = !msg;
      statusEl.className = isErr ? "contact-form-error" : "muted";
    };

    if (toggleBtn && form) {
      toggleBtn.addEventListener("click", () => {
        var open = form.hidden;
        form.hidden = !open;
        toggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
        if (open) {
          var first = form.querySelector("#qa_name");
          if (first) first.focus();
        }
      });
    }

    if (productId && typeof fetch === "function") {
      fetch("/api/product-questions?product=" + encodeURIComponent(productId))
        .then((r) => (r && r.ok ? r.json() : null))
        .then((data) => {
          if (data && Array.isArray(data.questions)) renderItems(listEl, data.questions);
        })
        .catch(() => {});
    }

    if (form) {
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        var btn = form.querySelector('button[type="submit"]');
        var askerName = (form.querySelector("#qa_name")?.value || "").trim();
        var askerEmail = (form.querySelector("#qa_email")?.value || "").trim();
        var question = (form.querySelector("#qa_question")?.value || "").trim();
        var hp = form.querySelector("#qa_website")?.value || "";
        if (!askerName || question.length < 10) {
          return setStatus(
            tr("qa.validation", "Please enter your name and a question (10+ characters)."),
            true
          );
        }
        var tel = root.YL_TELEMETRY;
        var tsReady =
          tel && typeof tel.waitForTurnstileToken === "function"
            ? tel.waitForTurnstileToken(form)
            : Promise.resolve(
                tel && typeof tel.getTurnstileToken === "function"
                  ? tel.getTurnstileToken(form)
                  : ""
              );
        var resetTs = () => {
          if (root.YL_TELEMETRY && typeof root.YL_TELEMETRY.resetTurnstile === "function") {
            root.YL_TELEMETRY.resetTurnstile(form);
          }
        };
        if (btn) btn.disabled = true;
        setStatus(tr("qa.sending", "Sending your question…"), false);
        tsReady
          .then((tsToken) => {
            var token =
              tsToken || (form.querySelector('[name="cf-turnstile-response"]')?.value || "").trim();
            return utils.postJson(
              "/api/product-questions",
              {
                productId: productId,
                askerName: askerName,
                askerEmail: askerEmail,
                question: question,
                qa_website: hp,
                "cf-turnstile-response": token
              },
              15000
            );
          })
          .then((res) => {
            if (res && res.ok && res.data && res.data.sent !== false) {
              setStatus(
                tr("qa.sent", "Thanks! Savanna will review and post an answer soon."),
                false
              );
              form.reset();
            } else {
              setStatus(
                (res && res.data && res.data.error) ||
                  tr("qa.error", "Could not submit your question right now."),
                true
              );
            }
          })
          .catch(() => setStatus(tr("qa.error", "Could not submit your question right now."), true))
          .finally(() => {
            resetTs();
            if (btn) btn.disabled = false;
          });
      });
    }
  }

  var api = { init: init, renderItems: renderItems };
  root.YL_PDP_QA = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
