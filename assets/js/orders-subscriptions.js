/* global module, require */
/** @fileoverview Lazy Orders Portal subscriptions panel with self-serve controls and Stripe Billing Portal. */
(function (root) {
  "use strict";
  var u =
      root?.YL_UTILS || (typeof module != "undefined" && require("./storefront-utils.js")) || {},
    esc =
      u.escapeHtml ||
      ((s) => String(s ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";")),
    money = u.money || ((n) => "$" + (+n || 0).toFixed(2)),
    tr = u.tr || ((k, v) => v),
    qs = (e, s) => e.querySelector(s),
    qsa = (e, s) => e.querySelectorAll(s),
    API = "/api/orders/subscriptions",
    CAD = { "every-30-days": 1, "every-60-days": 2, "every-90-days": 3 },
    ST = { active: "Active", paused: "Paused", past_due: "Past due", canceled: "Canceled" },
    cadLabel = (k) => (CAD[k] ? "Every " + CAD[k] * 30 + " days" : k),
    fmtDate = (ms) =>
      ms
        ? new Date(+ms).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
            timeZone: "UTC"
          })
        : "",
    post = async (url, token, body = {}) => {
      try {
        var r = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
          body: JSON.stringify(body)
        });
        return { ok: !!r?.ok, d: await r.json().catch(() => ({})) };
      } catch {
        return { ok: false, d: {} };
      }
    },
    btnHtml = (cls, txt, pri) =>
      '<button type="button" class="btn btn-' +
      (pri ? "primary" : "outline") +
      " btn-sm orders-sub-" +
      cls +
      '">' +
      txt +
      "</button>",
    show = (el, msg, err) =>
      el &&
      ((el.hidden = !msg), (el.textContent = msg || ""), el.classList.toggle("is-error", !!err)),
    feedback = (c, m, e) => show(qs(c, ".orders-sub-feedback"), m, e),
    M = (c) => esc(money((+c || 0) / 100));

  function cardHtml(s, i) {
    var st = s.status || "active",
      ok = !s.cancelAtPeriodEnd,
      active = ok && st === "active",
      paused = ok && st === "paused",
      multi = !!s.isMultiItem,
      disc = s.appliedDiscount,
      key = CAD[s.intervalKey] ? s.intervalKey : "every-30-days",
      q0 = +s.quantity || 1,
      qty = q0 < 1 ? 1 : q0 > 10 ? 10 : q0,
      renew = fmtDate(s.currentPeriodEnd),
      dateHtml = renew
        ? " &middot; " +
          (paused ? "Resumes: " : "Next shipment: ") +
          '<span class="orders-sub-next-date">' +
          esc(renew) +
          "</span>"
        : "",
      meta =
        (active || multi ? "" : "Qty " + qty + " &middot; ") +
        M(s.unitAmountCents) +
        (multi ? "/shipment" : active ? " each" : "") +
        (active ? "" : " &middot; " + cadLabel(key)) +
        dateHtml,
      ctrl = active
        ? '<div class="orders-sub-controls"><div class="orders-sub-inputs">' +
          (multi
            ? ""
            : '<div class="orders-sub-field"><span class="orders-sub-label">Quantity</span><div class="orders-sub-qty"><button type="button" class="orders-sub-qty-btn" data-qty="-1" aria-label="Decrease quantity"' +
              (qty <= 1 ? " disabled" : "") +
              '>&minus;</button><span class="orders-sub-qty-val">' +
              qty +
              '</span><button type="button" class="orders-sub-qty-btn" data-qty="1" aria-label="Increase quantity"' +
              (qty >= 10 ? " disabled" : "") +
              ">+</button></div></div>") +
          '<div class="orders-sub-field"><label class="orders-sub-label" for="sub-cad-' +
          i +
          '">Delivery cadence</label><select class="orders-sub-select" id="sub-cad-' +
          i +
          '" data-prev="' +
          key +
          '">' +
          Object.keys(CAD)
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
            .join("") +
          '</select></div></div><div class="orders-sub-actions">' +
          btnHtml("order-now-btn", "Send now") +
          btnHtml("skip-btn", "Skip next shipment") +
          btnHtml("pause-btn", "Pause") +
          btnHtml("addon-btn", "Add one-time item") +
          btnHtml("reward-btn", "Apply reward", 1) +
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
      esc(
        (s.productName || s.productId || "") + (s.variantLabel ? " (" + s.variantLabel + ")" : "")
      ) +
      '</h3><span class="orders-sub-badge' +
      (active ? " is-active" : paused ? " is-paused" : "") +
      '">' +
      esc(ok ? ST[st] || st : "Ending soon") +
      '</span></div><p class="orders-sub-meta">' +
      meta +
      "</p>" +
      (disc
        ? '<p class="orders-sub-discount">' +
          M(disc.amountOffCents || 500) +
          " off next shipment" +
          (disc.code ? " &middot; " + esc(disc.code) : "") +
          "</p>"
        : "") +
      "</div>" +
      (paused ? ctrl : "") +
      "</div>" +
      (active ? ctrl : "") +
      '<p class="orders-sub-feedback" role="status" aria-live="polite" hidden></p></article>'
    );
  }

  function setBusy(card, busy, qty) {
    qsa(card, "select,button").forEach((el) => (el.disabled = busy));
    if (!busy) {
      if (qty)
        qsa(card, ".orders-sub-qty-btn").forEach(
          (el, i) => (el.disabled = i ? qty >= 10 : qty <= 1)
        );
      if (qs(card, ".orders-sub-discount")) (qs(card, ".orders-sub-reward-btn") || {}).disabled = 1;
    }
  }

  async function mount(container, token, opts) {
    if (!container || !token || typeof fetch != "function") return null;
    try {
      var r = await fetch(API, { headers: { Authorization: "Bearer " + token } }),
        data = r?.ok ? await r.json() : null,
        subs = data?.subscriptions;
      if (!subs?.length) return null;
      qs(container, "#ordersSubscriptionsSection")?.remove();
      container.insertAdjacentHTML(
        "afterbegin",
        '<section id="ordersSubscriptionsSection" class="orders-subscriptions" aria-labelledby="ordersSubHeading"><h2 class="orders-sub-heading" id="ordersSubHeading">' +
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
          '<p class="orders-sub-status muted" id="ordersSubStatus" role="status" aria-live="polite" hidden></p></section>'
      );
      var sec = container.firstElementChild,
        btn = qs(sec, "#ordersBillingPortalBtn"),
        stEl = qs(sec, "#ordersSubStatus");
      qsa(sec, ".orders-sub-card").forEach((c) => setBusy(c, 1));
      if (btn)
        btn.onclick = async () => {
          btn.disabled = 1;
          show(stEl, "Opening...");
          var { ok, d } = await post("/api/orders/billing-portal", token),
            l = root.location,
            u0 = ok && d.url,
            o = l?.origin;
          if (
            typeof u0 == "string" &&
            (/^https:\/\//i.test(u0) || (o?.[0] == "h" && u0.startsWith(o + "/")))
          )
            return l.assign(u0);
          show(stEl, d.error || "Billing Portal couldn't load.");
          btn.disabled = 0;
        };
      var mod = "orders-subscriptions-actions",
        k = "YL_ORDERS_SUB_ACTIONS",
        act =
          root?.[k] ||
          (typeof module != "undefined" && require("./" + mod + ".js")) ||
          (await u.loadModule?.(mod, k).catch(() => {}));
      if (act?.bind)
        act.bind(sec, subs, token, {
          API,
          CAD,
          btnHtml,
          cadLabel,
          cardHtml,
          feedback,
          fmtDate,
          money,
          opts,
          post,
          setBusy
        });
      else show(stEl, "Controls couldn't load.");
      return sec;
    } catch {
      return null;
    }
  }

  root.YL_ORDERS_SUBSCRIPTIONS = { mount };
  if (typeof module != "undefined") module.exports = root.YL_ORDERS_SUBSCRIPTIONS;
})(typeof window != "undefined" ? window : globalThis);
