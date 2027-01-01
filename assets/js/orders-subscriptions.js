/* global module, require */
/** @fileoverview Lazy Orders Portal subscriptions panel and Stripe Billing Portal launcher. */
(function (root) {
  "use strict";
  var utils =
    (root && root.YL_UTILS) ||
    (typeof module !== "undefined" && module.exports && require("./storefront-utils.js")) ||
    {};
  var esc = utils.escapeHtml || ((s) => String(s ?? ""));
  var money = utils.money || ((n) => "$" + Number(n || 0).toFixed(2));
  var tr = utils.tr || ((k, v, fb) => (fb !== undefined ? fb : v));

  var CADENCE_LABELS = {
    "every-30-days": "Every 30 days",
    "every-60-days": "Every 60 days",
    "every-90-days": "Every 90 days"
  };

  function mount(container, token) {
    if (!container || !token || typeof fetch !== "function") return Promise.resolve(null);
    return fetch("/api/orders/subscriptions", {
      headers: { Authorization: "Bearer " + token }
    })
      .then((r) => (r && r.ok ? r.json() : null))
      .then((data) => {
        if (!data || !Array.isArray(data.subscriptions) || !data.subscriptions.length) return null;
        var existing = container.querySelector("#ordersSubscriptionsSection");
        if (existing) existing.remove();
        var sec = document.createElement("section");
        sec.id = "ordersSubscriptionsSection";
        sec.className = "orders-subscriptions";
        var rows = data.subscriptions
          .map((s) => {
            var cadence = CADENCE_LABELS[s.intervalKey] || s.intervalKey || "Monthly";
            var renew = s.currentPeriodEnd
              ? new Date(s.currentPeriodEnd).toLocaleDateString("en-US")
              : "";
            var name =
              (s.productName || s.productId) + (s.variantLabel ? " (" + s.variantLabel + ")" : "");
            return (
              '<li class="orders-sub-item">' +
              "<strong>" +
              esc(name) +
              "</strong> &times; " +
              esc(String(s.quantity || 1)) +
              ' <span class="muted">· ' +
              esc(money((Number(s.unitAmountCents) || 0) / 100)) +
              " · " +
              esc(cadence) +
              " · " +
              esc(s.status || "active") +
              (renew ? " · Next: " + esc(renew) : "") +
              "</span></li>"
            );
          })
          .join("");
        sec.innerHTML =
          "<h3>" +
          esc(tr("orders.activeSubscriptions", "Active Subscriptions")) +
          '</h3><ul class="orders-sub-list">' +
          rows +
          "</ul>" +
          (data.canOpenBillingPortal
            ? '<button type="button" class="btn btn-outline btn-sm" id="ordersBillingPortalBtn">' +
              esc(tr("orders.manageSubscriptions", "Manage Subscription")) +
              "</button>"
            : "") +
          '<p class="muted" id="ordersSubStatus" role="status" aria-live="polite" hidden></p>';
        container.prepend(sec);
        var btn = sec.querySelector("#ordersBillingPortalBtn");
        var statusEl = sec.querySelector("#ordersSubStatus");
        if (btn) {
          btn.addEventListener("click", () => {
            btn.disabled = true;
            if (statusEl) {
              statusEl.hidden = false;
              statusEl.textContent = tr("orders.openingPortal", "Opening billing portal…");
            }
            fetch("/api/orders/billing-portal", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: "Bearer " + token
              },
              body: "{}"
            })
              .then((r) => r.json().then((d) => ({ ok: r.ok, d: d })))
              .then((res) => {
                if (res.ok && res.d && res.d.url) {
                  window.location.assign(res.d.url);
                  return;
                }
                if (statusEl)
                  statusEl.textContent =
                    (res.d && res.d.error) ||
                    tr("orders.portalError", "Could not open billing portal right now.");
                btn.disabled = false;
              })
              .catch(() => {
                if (statusEl)
                  statusEl.textContent = tr(
                    "orders.portalError",
                    "Could not open billing portal right now."
                  );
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
