/* global module, require */
/** @fileoverview Lazy Orders Portal subscriptions panel with self-serve skip, cadence, and Stripe Billing Portal. */
(function (root) {
  "use strict";
  var utils =
    (root && root.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && require("./storefront-utils.js")) ||
    {};
  var esc = utils.escapeHtml || ((s) => String(s ?? ""));
  var money = utils.money || ((n) => "$" + Number(n || 0).toFixed(2));
  var tr = utils.tr || ((k, v, fb) => (fb !== undefined ? fb : v));
  var API = "/api/orders/subscriptions";
  var CAD = { "every-30-days": 1, "every-60-days": 2, "every-90-days": 3 };
  var STATUS = { active: "Active", paused: "Paused", past_due: "Past due", canceled: "Canceled" };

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

  function addMonths(ms, m) {
    var d = new Date(Number(ms) || Date.now());
    var day = d.getUTCDate();
    d.setUTCMonth(d.getUTCMonth() + m);
    if (d.getUTCDate() < day) d.setUTCDate(0);
    return d.getTime();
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

  function cardHtml(s, i) {
    var st = String(s.status || "active");
    var active = st === "active" && !s.cancelAtPeriodEnd;
    var key = CAD[s.intervalKey] ? s.intervalKey : "every-30-days";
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
    return (
      '<article class="orders-sub-card" data-sub-id="' +
      esc(s.subscriptionId || "") +
      '" data-sub-end="' +
      esc(s.currentPeriodEnd || "") +
      '" data-sub-interval="' +
      key +
      '"><div class="orders-sub-row"><div class="orders-sub-info"><div class="orders-sub-title-row"><h3 class="orders-sub-name">' +
      esc(name) +
      '</h3><span class="orders-sub-badge' +
      (active ? " is-active" : "") +
      '">' +
      esc(s.cancelAtPeriodEnd ? "Ending soon" : STATUS[st] || st) +
      '</span></div><p class="orders-sub-meta">Qty ' +
      esc(s.quantity || 1) +
      " &middot; " +
      esc(money((Number(s.unitAmountCents) || 0) / 100)) +
      (!active ? " &middot; " + cadLabel(key) : "") +
      (renew
        ? ' &middot; Next shipment: <span class="orders-sub-next-date">' + esc(renew) + "</span>"
        : "") +
      "</p></div>" +
      (active
        ? '<div class="orders-sub-controls"><div class="orders-sub-field"><label class="orders-sub-label" for="sub-cad-' +
          i +
          '">Delivery cadence</label><select class="orders-sub-select" id="sub-cad-' +
          i +
          '" data-prev="' +
          key +
          '">' +
          opts +
          '</select></div><button type="button" class="btn btn-outline btn-sm orders-sub-skip-btn">Skip next shipment</button></div>'
        : "") +
      "</div>" +
      (active
        ? '<div class="orders-sub-confirm" hidden><p class="orders-sub-confirm-text"></p><div class="orders-sub-confirm-actions"><button type="button" class="btn btn-primary btn-sm orders-sub-confirm-btn">Confirm skip</button><button type="button" class="btn btn-outline btn-sm orders-sub-cancel-btn">Keep date</button></div></div>'
        : "") +
      '<p class="orders-sub-feedback" role="status" aria-live="polite" hidden></p></article>'
    );
  }

  function feedback(card, msg, err) {
    var el = card.querySelector(".orders-sub-feedback");
    if (!el) return;
    el.hidden = !msg;
    el.textContent = msg || "";
    el.classList.toggle("is-error", Boolean(err));
  }

  function syncDate(card, ms) {
    if (!ms) return "";
    var ds = fmtDate(ms);
    card.dataset.subEnd = String(ms);
    var dEl = card.querySelector(".orders-sub-next-date");
    if (dEl && ds) dEl.textContent = ds;
    return ds;
  }

  function setBusy(card, busy) {
    card.querySelectorAll("select,button").forEach((el) => (el.disabled = busy));
  }

  function mount(container, token) {
    if (!container || !token || typeof fetch !== "function") return Promise.resolve(null);
    return fetch(API, { headers: { Authorization: "Bearer " + token } })
      .then((r) => (r && r.ok ? r.json() : null))
      .then((data) => {
        if (!data || !Array.isArray(data.subscriptions) || !data.subscriptions.length) return null;
        var prevSec = container.querySelector("#ordersSubscriptionsSection");
        if (prevSec) prevSec.remove();
        var sec = document.createElement("section");
        sec.id = "ordersSubscriptionsSection";
        sec.className = "orders-subscriptions";
        sec.setAttribute("aria-labelledby", "ordersSubHeading");
        sec.innerHTML =
          '<h2 id="ordersSubHeading" class="orders-sub-heading">' +
          esc(tr("orders.activeSubscriptions", "Active Subscriptions")) +
          '</h2><div class="orders-sub-list">' +
          data.subscriptions.map(cardHtml).join("") +
          "</div>" +
          (data.canOpenBillingPortal
            ? '<div class="orders-sub-footer"><button type="button" class="btn btn-outline btn-sm" id="ordersBillingPortalBtn">' +
              esc(tr("orders.manageSubscriptions", "Manage payment & cancel")) +
              '</button><p class="orders-sub-portal-hint muted">Update card details or cancel in Stripe Billing Portal.</p></div>'
            : "") +
          '<p class="muted orders-sub-status" id="ordersSubStatus" role="status" aria-live="polite" hidden></p>';
        container.prepend(sec);

        sec.addEventListener("change", (ev) => {
          var sel = ev.target?.closest?.(".orders-sub-select");
          if (!sel) return;
          var card = sel.closest(".orders-sub-card");
          var id = card.dataset.subId;
          var prev = sel.dataset.prev || "every-30-days";
          var next = sel.value;
          if (!id || next === prev) return;
          setBusy(card, true);
          feedback(card, "Updating delivery cadence…");
          post(API + "/" + encodeURIComponent(id) + "/cadence", token, { intervalKey: next }).then(
            (res) => {
              setBusy(card, false);
              if (res.ok && res.d.ok) {
                sel.dataset.prev = card.dataset.subInterval = next;
                syncDate(card, res.d.subscription?.currentPeriodEnd);
                feedback(card, "Delivery cadence updated to " + cadLabel(next) + ".");
              } else {
                sel.value = prev;
                feedback(card, res.d.error || "Could not update subscription right now.", true);
              }
            }
          );
        });

        sec.addEventListener("click", (ev) => {
          var t = ev.target;
          var card = t?.closest?.(".orders-sub-card");
          if (!card) return;
          var box = card.querySelector(".orders-sub-confirm");
          if (t.closest(".orders-sub-skip-btn") && box) {
            box.querySelector(".orders-sub-confirm-text").textContent =
              "Move next shipment to " +
              fmtDate(addMonths(card.dataset.subEnd, CAD[card.dataset.subInterval] || 1)) +
              "?";
            box.hidden = false;
          } else if (t.closest(".orders-sub-cancel-btn") && box) {
            box.hidden = true;
          } else if (t.closest(".orders-sub-confirm-btn")) {
            var id = card.dataset.subId;
            if (!id) return;
            setBusy(card, true);
            feedback(card, "Skipping next shipment…");
            post(API + "/" + encodeURIComponent(id) + "/skip", token).then((res) => {
              setBusy(card, false);
              if (res.ok && res.d.ok && res.d.subscription) {
                var ds = syncDate(card, res.d.subscription.currentPeriodEnd);
                if (box) box.hidden = true;
                feedback(
                  card,
                  ds ? "Next shipment moved to " + ds + "." : "Next shipment skipped."
                );
              } else {
                feedback(card, res.d.error || "Could not update subscription right now.", true);
              }
            });
          }
        });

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
        return sec;
      })
      .catch(() => null);
  }

  var api = { mount: mount };
  root.YL_ORDERS_SUBSCRIPTIONS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
