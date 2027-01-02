/* global module, require */
/** @fileoverview Lazy Orders Portal subscriptions panel with self-serve controls and Stripe Billing Portal. */
(function (root) {
  "use strict";
  var u =
    root?.YL_UTILS || (typeof module != "undefined" && require("./storefront-utils.js")) || {};
  var esc =
    u.escapeHtml ||
    ((s) => String(s ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";"));
  var money = u.money;
  var tr = u.tr || ((k, v) => v);
  var API = "/api/orders/subscriptions",
    CAD = { "every-30-days": 1, "every-60-days": 2, "every-90-days": 3 },
    ST = { active: "Active", paused: "Paused", past_due: "Past due", canceled: "Canceled" },
    cadLabel = (k) => (CAD[k] ? "Every " + CAD[k] * 30 + " days" : k || "Every 30 days"),
    fmtDate = (ms) =>
      ms
        ? new Date(+ms).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
            timeZone: "UTC"
          })
        : "",
    post = (url, token, body) =>
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
        body: JSON.stringify(body || {})
      })
        .then((r) =>
          r
            .json()
            .catch(() => ({}))
            .then((d) => ({ ok: !!r?.ok, d: d || {} }))
        )
        .catch(() => ({ ok: false, d: {} })),
    btnHtml = (cls, txt, pri) =>
      '<button type="button" class="btn btn-' +
      (pri ? "primary" : "outline") +
      " btn-sm orders-sub-" +
      cls +
      '">' +
      txt +
      "</button>",
    show = (el, msg, fn) => {
      if (!el) return;
      el.hidden = !msg;
      if (msg && fn) {
        el.innerHTML = esc(msg) + " " + btnHtml("retry-btn", "Try again");
        el.lastChild.onclick = (e) => ((e.target.disabled = 1), fn());
      } else el.textContent = msg || "";
    };

  function cardHtml(s, i) {
    var st = s.status || "active",
      end = s.cancelAtPeriodEnd,
      active = st === "active" && !end,
      paused = st === "paused" && !end;
    var multi = !!s.isMultiItem;
    var key = CAD[s.intervalKey] ? s.intervalKey : "every-30-days";
    var qty = Math.max(1, Math.min(10, +s.quantity || 1));
    var unit =
      money((+s.unitAmountCents || 0) / 100) + (multi ? "/shipment" : active ? " each" : "");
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
        '<span class="orders-sub-next-date">' +
        renew +
        "</span>"
      : "";
    var meta = active
      ? unit + dateHtml
      : (multi ? "" : "Qty " + qty + " &middot; ") + unit + " &middot; " + cadLabel(key) + dateHtml;
    var qtyField = multi
      ? ""
      : '<div class="orders-sub-field"><span class="orders-sub-label">Quantity</span><div class="orders-sub-qty"><button type="button" class="orders-sub-qty-btn" data-qty="-1" aria-label="Decrease quantity"' +
        (qty <= 1 ? " disabled" : "") +
        '>&minus;</button><span class="orders-sub-qty-val">' +
        qty +
        '</span><button type="button" class="orders-sub-qty-btn" data-qty="1" aria-label="Increase quantity"' +
        (qty >= 10 ? " disabled" : "") +
        ">+</button></div></div>";
    var ctrl = active
      ? '<div class="orders-sub-controls"><div class="orders-sub-inputs">' +
        qtyField +
        '<div class="orders-sub-field"><label class="orders-sub-label" for="sub-cad-' +
        i +
        '">Delivery cadence</label><select class="orders-sub-select" id="sub-cad-' +
        i +
        '" data-prev="' +
        key +
        '">' +
        opts +
        '</select></div></div><div class="orders-sub-actions">' +
        btnHtml("order-now-btn", "Send now") +
        btnHtml("skip-btn", "Skip next shipment") +
        btnHtml("pause-btn", "Pause") +
        btnHtml("addon-btn", "Add one-time item") +
        "</div></div>"
      : paused
        ? '<div class="orders-sub-actions">' + btnHtml("resume-btn", "Resume plan") + "</div>"
        : "";
    return (
      '<article class="orders-sub-card" data-sub-idx="' +
      i +
      '" data-sub-id="' +
      esc(s.subscriptionId || "") +
      '"><div class="orders-sub-row"><div class="orders-sub-info"><div class="orders-sub-title-row"><h3 class="orders-sub-name">' +
      esc(name) +
      '</h3><span class="orders-sub-badge' +
      (active ? " is-active" : paused ? " is-paused" : "") +
      '">' +
      esc(end ? "Ending soon" : ST[st] || st) +
      '</span></div><p class="orders-sub-meta">' +
      meta +
      "</p></div>" +
      (paused ? ctrl : "") +
      "</div>" +
      (active ? ctrl : "") +
      '<p class="orders-sub-feedback" role="status" aria-live="polite" hidden></p></article>'
    );
  }

  function feedback(card, msg, err) {
    var el = card.querySelector(".orders-sub-feedback");
    show(el, msg);
    el?.classList.toggle("is-error", !!err);
  }

  function setBusy(card, busy, qty) {
    card.querySelectorAll("select,button").forEach((el) => (el.disabled = busy));
    if (!busy && qty)
      card
        .querySelectorAll(".orders-sub-qty-btn")
        .forEach((b, j) => (b.disabled = j ? qty >= 10 : qty <= 1));
  }

  function mount(container, token, onSwapFail) {
    if (!container || !token || typeof fetch != "function") return Promise.resolve(null);
    return fetch(API, { headers: { Authorization: "Bearer " + token } })
      .then((r) => r?.ok && r.json())
      .then((data) => {
        var list = data?.subscriptions;
        if (!list?.length) return null;
        var subs = list.map((x) => ({ ...x }));
        container.querySelector("#ordersSubscriptionsSection")?.remove();
        var sec = document.createElement("section");
        sec.id = "ordersSubscriptionsSection";
        sec.className = "orders-subscriptions";
        sec.setAttribute("aria-labelledby", "ordersSubHeading");
        sec.innerHTML =
          '<h2 id="ordersSubHeading" class="orders-sub-heading">' +
          esc(tr("orders.activeSubscriptions", "Active Subscriptions")) +
          '</h2><div class="orders-sub-list">' +
          subs.map(cardHtml).join("") +
          "</div>" +
          (data.canOpenBillingPortal
            ? '<div class="orders-sub-footer">' +
              btnHtml(
                'portal-btn" id="ordersBillingPortalBtn',
                esc(tr("orders.manageSubscriptions", "Update payment method"))
              ) +
              '<p class="orders-sub-portal-hint muted">Update your card or billing details in Stripe Billing Portal.</p></div>'
            : "") +
          '<p class="orders-sub-status muted" id="ordersSubStatus" role="status" aria-live="polite" hidden></p>';
        container.prepend(sec);
        setBusy(sec.querySelector(".orders-sub-list"), 1);

        var btn = sec.querySelector("#ordersBillingPortalBtn"),
          statusEl = sec.querySelector("#ordersSubStatus");
        if (btn)
          btn.onclick = () => {
            btn.disabled = 1;
            show(statusEl, "Opening billing portal…");
            post("/api/orders/billing-portal", token).then((res) => {
              var loc = root.location,
                u0 = res.ok && typeof res.d.url == "string" ? res.d.url : "",
                o = loc?.origin;
              if (/^https:\/\//i.test(u0) || (o?.startsWith("http") && u0.startsWith(o + "/")))
                return loc.assign(u0);
              show(statusEl, res.d.error || "Could not open billing portal right now.");
              btn.disabled = 0;
            });
          };

        var helpers = {
          API,
          CAD,
          btnHtml,
          cadLabel,
          cardHtml,
          feedback,
          fmtDate,
          money,
          post,
          setBusy,
          show
        };
        var load = () =>
          Promise.resolve(
            root?.YL_ORDERS_SUB_ACTIONS ||
              (typeof module != "undefined" && require("./orders-subscriptions-actions.js")) ||
              u
                .loadModule?.("orders-subscriptions-actions", "YL_ORDERS_SUB_ACTIONS")
                .catch(() => {})
          ).then((act) => {
            if (act?.bind) {
              var api = act.bind(sec, subs, token, helpers);
              show(statusEl);
              onSwapFail?.(sec, subs, helpers, api);
            } else show(statusEl, "Subscription controls couldn't load.", load);
            return sec;
          });
        return load();
      })
      .catch(() => null);
  }

  root.YL_ORDERS_SUBSCRIPTIONS = { mount };
  if (typeof module != "undefined") module.exports = root.YL_ORDERS_SUBSCRIPTIONS;
})(typeof window != "undefined" ? window : globalThis);
