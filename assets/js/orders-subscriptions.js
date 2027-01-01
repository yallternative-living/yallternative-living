/* global module, require */
/** @fileoverview Lazy Orders Portal subscriptions panel with self-serve controls and Stripe Billing Portal. */
(function (root) {
  "use strict";
  var u =
    (root && root.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && require("./storefront-utils.js")) ||
    {};
  var esc = u.escapeHtml || ((s) => String(s ?? ""));
  var money = u.money || ((n) => "$" + Number(n || 0).toFixed(2));
  var tr = u.tr || ((k, v, fb) => (fb !== undefined ? fb : v));
  var API = "/api/orders/subscriptions";
  var CAD = { "every-30-days": 1, "every-60-days": 2, "every-90-days": 3 };
  var ST = { active: "Active", paused: "Paused", past_due: "Past due", canceled: "Canceled" };
  var P = "orders-sub-";

  function cadLabel(k) {
    return CAD[k] ? "Every " + CAD[k] * 30 + " days" : k || "Every 30 days";
  }

  function fmtDate(ms) {
    return ms
      ? new Date(Number(ms)).toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
          timeZone: "UTC"
        })
      : "";
  }

  function post(url, token, body) {
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body || {})
    })
      .then((r) =>
        r
          .json()
          .catch(() => ({}))
          .then((d) => ({ ok: Boolean(r && r.ok), d: d || {} }))
      )
      .catch(() => ({ ok: false, d: {} }));
  }

  function btnHtml(cls, txt, pri) {
    return (
      '<button type="button" class="btn ' +
      (pri ? "btn-primary" : "btn-outline") +
      " btn-sm " +
      P +
      cls +
      '">' +
      txt +
      "</button>"
    );
  }

  function cardHtml(s, i) {
    var st = String(s.status || "active");
    var active = st === "active" && !s.cancelAtPeriodEnd;
    var paused = st === "paused" && !s.cancelAtPeriodEnd;
    var key = CAD[s.intervalKey] ? s.intervalKey : "every-30-days";
    var qty = Math.max(1, Math.min(10, Number(s.quantity) || 1));
    var unit = esc(money((Number(s.unitAmountCents) || 0) / 100));
    var renew = fmtDate(s.currentPeriodEnd);
    var name =
      (s.productName || s.productId || "") + (s.variantLabel ? " (" + s.variantLabel + ")" : "");
    var opts = Object.keys(CAD)
      .map(
        (k) =>
          '<option value="' +
          k +
          '"' +
          (k === key ? " selected" : "") +
          ">" +
          cadLabel(k) +
          "</option>"
      )
      .join("");
    var dateHtml = renew
      ? " &middot; " +
        (paused ? "Resumes: " : "Next shipment: ") +
        '<span class="' +
        P +
        'next-date">' +
        esc(renew) +
        "</span>"
      : "";
    var meta = active
      ? unit + " each" + dateHtml
      : "Qty " + qty + " &middot; " + unit + " &middot; " + cadLabel(key) + dateHtml;
    var ctrl = active
      ? '<div class="' +
        P +
        'controls"><div class="' +
        P +
        'inputs"><div class="' +
        P +
        'field"><span class="' +
        P +
        'label">Quantity</span><div class="' +
        P +
        'qty"><button type="button" class="' +
        P +
        'qty-btn" data-qty="-1" aria-label="Decrease quantity"' +
        (qty <= 1 ? " disabled" : "") +
        '>&minus;</button><span class="' +
        P +
        'qty-val">' +
        qty +
        '</span><button type="button" class="' +
        P +
        'qty-btn" data-qty="1" aria-label="Increase quantity"' +
        (qty >= 10 ? " disabled" : "") +
        '>+</button></div></div><div class="' +
        P +
        'field"><label class="' +
        P +
        'label" for="sub-cad-' +
        i +
        '">Delivery cadence</label><select class="' +
        P +
        'select" id="sub-cad-' +
        i +
        '" data-prev="' +
        key +
        '">' +
        opts +
        '</select></div></div><div class="' +
        P +
        'actions">' +
        btnHtml("order-now-btn", "Send now") +
        btnHtml("skip-btn", "Skip next shipment") +
        btnHtml("pause-btn", "Pause") +
        "</div></div>"
      : paused
        ? '<div class="' + P + 'actions">' + btnHtml("resume-btn", "Resume plan") + "</div>"
        : "";
    var conf =
      active || paused
        ? '<div class="' +
          P +
          'confirm" hidden><div class="' +
          P +
          'confirm-body"><p class="' +
          P +
          'confirm-text"></p>' +
          (active
            ? '<label class="' +
              P +
              'pause-field" hidden><span class="' +
              P +
              'label">Pause for</span><select class="' +
              P +
              'pause-months"><option value="1">1 month</option><option value="2">2 months</option><option value="3">3 months</option></select></label>'
            : "") +
          '</div><div class="' +
          P +
          'confirm-actions">' +
          btnHtml("confirm-btn", "Confirm", 1) +
          btnHtml("cancel-btn", "Keep date") +
          "</div></div>"
        : "";
    return (
      '<article class="' +
      P +
      'card" data-sub-idx="' +
      i +
      '" data-sub-id="' +
      esc(s.subscriptionId || "") +
      '"><div class="' +
      P +
      'row"><div class="' +
      P +
      'info"><div class="' +
      P +
      'title-row"><h3 class="' +
      P +
      'name">' +
      esc(name) +
      '</h3><span class="' +
      P +
      "badge" +
      (active ? " is-active" : paused ? " is-paused" : "") +
      '">' +
      esc(s.cancelAtPeriodEnd ? "Ending soon" : ST[st] || st) +
      '</span></div><p class="' +
      P +
      'meta">' +
      meta +
      "</p></div>" +
      (paused ? ctrl : "") +
      "</div>" +
      (active ? ctrl : "") +
      conf +
      '<p class="' +
      P +
      'feedback" role="status" aria-live="polite" hidden></p></article>'
    );
  }

  function feedback(card, msg, err) {
    var el = card.querySelector("." + P + "feedback");
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg || "";
    el.classList.toggle("is-error", Boolean(err));
  }

  function setBusy(card, busy, qty) {
    card.querySelectorAll("select,button").forEach((el) => (el.disabled = busy));
    if (!busy && qty) {
      var b = card.querySelectorAll("." + P + "qty-btn");
      if (b[0]) b[0].disabled = qty <= 1;
      if (b[1]) b[1].disabled = qty >= 10;
    }
  }

  function loadActions() {
    if (root && root.YL_ORDERS_SUB_ACTIONS) return Promise.resolve(root.YL_ORDERS_SUB_ACTIONS);
    if (typeof module !== "undefined" && module.exports) {
      return Promise.resolve(require("./orders-subscriptions-actions.js"));
    }
    if (u && typeof u.loadModule === "function") {
      return u
        .loadModule("orders-subscriptions-actions", "YL_ORDERS_SUB_ACTIONS")
        .catch(() => null);
    }
    return Promise.resolve(null);
  }

  function mount(container, token) {
    if (!container || !token || typeof fetch !== "function") return Promise.resolve(null);
    return fetch(API, { headers: { Authorization: "Bearer " + token } })
      .then((r) => (r && r.ok ? r.json() : null))
      .then((data) => {
        if (!data || !Array.isArray(data.subscriptions) || !data.subscriptions.length) return null;
        var subs = data.subscriptions.map((x) => Object.assign({}, x));
        var prevSec = container.querySelector("#ordersSubscriptionsSection");
        if (prevSec) prevSec.remove();
        var sec = document.createElement("section");
        sec.id = "ordersSubscriptionsSection";
        sec.className = "orders-subscriptions";
        sec.setAttribute("aria-labelledby", "ordersSubHeading");
        sec.innerHTML =
          '<h2 id="ordersSubHeading" class="' +
          P +
          'heading">' +
          esc(tr("orders.activeSubscriptions", "Active Subscriptions")) +
          '</h2><div class="' +
          P +
          'list">' +
          subs.map(cardHtml).join("") +
          "</div>" +
          (data.canOpenBillingPortal
            ? '<div class="' +
              P +
              'footer"><button type="button" class="btn btn-outline btn-sm" id="ordersBillingPortalBtn">' +
              esc(tr("orders.manageSubscriptions", "Manage payment & cancel")) +
              '</button><p class="' +
              P +
              'portal-hint muted">Update card details or cancel in Stripe Billing Portal.</p></div>'
            : "") +
          '<p class="muted ' +
          P +
          'status" id="ordersSubStatus" role="status" aria-live="polite" hidden></p>';
        container.prepend(sec);

        var btn = sec.querySelector("#ordersBillingPortalBtn");
        var statusEl = sec.querySelector("#ordersSubStatus");
        if (btn) {
          btn.addEventListener("click", () => {
            btn.disabled = true;
            if (statusEl) {
              statusEl.hidden = false;
              statusEl.textContent = "Opening billing portal…";
            }
            post("/api/orders/billing-portal", token).then((res) => {
              if (res.ok && res.d.url) return window.location.assign(res.d.url);
              if (statusEl)
                statusEl.textContent = res.d.error || "Could not open billing portal right now.";
              btn.disabled = false;
            });
          });
        }

        var helpers = {
          API: API,
          CAD: CAD,
          cadLabel: cadLabel,
          cardHtml: cardHtml,
          feedback: feedback,
          fmtDate: fmtDate,
          money: money,
          post: post,
          setBusy: setBusy
        };
        return loadActions().then((act) => {
          if (act && typeof act.bind === "function") act.bind(sec, subs, token, helpers);
          return sec;
        });
      })
      .catch(() => null);
  }

  var api = { mount: mount };
  root.YL_ORDERS_SUBSCRIPTIONS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
