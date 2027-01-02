/* global module */
/** @fileoverview Lazy mutation handlers for Orders Portal subscriptions. */
(function (root) {
  "use strict";
  var P = "orders-sub-",
    q = (e, c) => e.querySelector("." + P + c),
    cl = (e, c) => e?.closest?.("." + P + c),
    addM = (ms, m) => {
      var d = new Date(+ms || Date.now()),
        day = d.getUTCDate();
      d.setUTCMonth(d.getUTCMonth() + m);
      if (d.getUTCDate() < day) d.setUTCDate(0);
      return +d;
    };

  function bind(sec, subs, tok, h) {
    if (!sec || sec.dataset.sb) return;
    sec.dataset.sb = 1;
    var E = "Could not update subscription right now.",
      fb = h.feedback,
      fd = h.fmtDate,
      setT = (e, c, t) => ((q(e, c) || {}).textContent = t),
      nm = (s, d) => s.productName || s.productId || d,
      done = (c, i) => h.setBusy(c, false, subs[i]?.quantity || 1),
      pl = (w, n) => n + " " + w + (n > 1 ? "s" : ""),
      attachConfirm = (card) => {
        var a = q(card, "pause-btn");
        if ((!a && !q(card, "resume-btn")) || q(card, "confirm")) return;
        q(card, "feedback")?.insertAdjacentHTML(
          "beforebegin",
          '<div class="orders-sub-confirm" hidden><div class="orders-sub-confirm-body"><p class="orders-sub-confirm-text"></p>' +
            (a
              ? '<label class="orders-sub-pause-field" hidden><span class="orders-sub-label">Pause for</span><select class="orders-sub-pause-months"><option value="1">1 month</option><option value="2">2 months</option><option value="3">3 months</option></select></label>'
              : "") +
            '</div><div class="orders-sub-confirm-actions">' +
            h.btnHtml("confirm-btn", "", 1) +
            h.btnHtml("cancel-btn", "") +
            "</div></div>"
        );
      },
      pauseMsg = (s, m) =>
        "Pause billing for " +
        pl("month", m) +
        "? Resumes " +
        fd(addM(Math.max(+s.currentPeriodEnd || 0, Date.now()), m)) +
        ".",
      orderNowMsg = (s) => {
        var ads = s.pendingAddons || [],
          n = ads.length;
        return (
          "Bill " +
          h.money(
            ((s.isMultiItem ? 1 : +s.quantity || 1) * (+s.unitAmountCents || 0) +
              ads.reduce((t, a) => t + (+a.amountCents || 0), 0)) /
              100
          ) +
          " and ship " +
          nm(s, "this item") +
          (n ? " + " + pl("add-on", n) : "") +
          " right away? Your next cycle will reset from today."
        );
      },
      mutate = (card, idx, ep, body, busyMsg, onOk, onFail) => {
        var id = card.dataset.subId;
        if (!id) return;
        h.setBusy(card, true);
        fb(card, busyMsg);
        h.post(h.API + "/" + encodeURIComponent(id) + "/" + ep, tok, body).then((res) => {
          if (res.ok && res.d.ok) {
            var sub = res.d.subscription || {};
            subs[idx] = { ...subs[idx], ...sub };
            onOk(sub);
          } else {
            done(card, idx);
            onFail?.();
            fb(card, res.d.error || E, true);
          }
        });
      },
      rerender = (card, idx, status, sub, msg) => {
        subs[idx].status = status;
        card.insertAdjacentHTML("afterend", h.cardHtml(subs[idx], idx));
        var next = card.nextElementSibling;
        attachConfirm(next);
        card.remove();
        next.querySelector("button,select")?.focus({ preventScroll: true });
        fb(next, msg);
      },
      openConfirm = (card, act, text, ok, no = "Keep date") => {
        var box = q(card, "confirm");
        if (!box) return;
        box.dataset.action = act;
        setT(box, "confirm-text", text);
        setT(box, "confirm-btn", ok);
        setT(box, "cancel-btn", no);
        (q(box, "pause-field") || {}).hidden = act !== "pause";
        box.hidden = false;
      },
      api = [q, cl, mutate, openConfirm, rerender, done],
      on = (ev, fn) =>
        sec.addEventListener(ev, (e) => {
          var c = cl(e.target, "card"),
            i = c ? +c.dataset.subIdx : -1;
          if (subs[i]) fn(e.target, c, i, subs[i]);
        });

    sec.querySelectorAll("." + P + "card").forEach((c, i) => (attachConfirm(c), done(c, i)));

    on("change", (t, card, idx, s) => {
      var pm = cl(t, "pause-months");
      if (pm) return setT(card, "confirm-text", pauseMsg(s, +pm.value || 1));
      var sel = cl(t, "select"),
        prev = sel?.dataset.prev,
        next = sel?.value;
      if (sel && next !== prev)
        mutate(
          card,
          idx,
          "cadence",
          { intervalKey: next },
          "Updating delivery cadence…",
          (sub) => {
            done(card, idx);
            sel.dataset.prev = next;
            if (sub.currentPeriodEnd) setT(card, "next-date", fd(sub.currentPeriodEnd));
            fb(card, "Delivery cadence updated to " + h.cadLabel(next) + ".");
          },
          () => (sel.value = prev)
        );
    });

    on("click", (t, card, idx, s) => {
      var b = (c) => cl(t, c + "-btn"),
        box = q(card, "confirm"),
        lm = b("addon") ? "addons" : b("reward") && "rewards";
      if (lm)
        return root.YL_UTILS?.loadModule?.(
          "orders-subscription-" + lm,
          "YL_ORDERS_SUB_" + lm.toUpperCase()
        )
          .then((m) => m.handle(card, idx, subs, tok, h, api))
          .catch(() => fb(card, E, true));
      var qBtn = b("qty");
      if (qBtn) {
        var nq = (+s.quantity || 1) + (+qBtn.dataset.qty || 0);
        if (nq < 1 || nq > 10) return;
        return mutate(card, idx, "quantity", { quantity: nq }, "Updating quantity…", (sub) => {
          var v = +sub.quantity || nq;
          subs[idx].quantity = v;
          done(card, idx);
          setT(card, "qty-val", v);
          if (box && !box.hidden && box.dataset.action === "order-now")
            setT(box, "confirm-text", orderNowMsg(subs[idx]));
          fb(card, "Quantity updated to " + v + ".");
        });
      }
      var pmv = () => +q(card, "pause-months")?.value || 1;
      if (b("skip"))
        openConfirm(
          card,
          "skip",
          "Move next shipment to " + fd(addM(s.currentPeriodEnd, h.CAD[s.intervalKey] || 1)) + "?",
          "Confirm skip"
        );
      else if (b("pause"))
        openConfirm(card, "pause", pauseMsg(s, pmv()), "Confirm pause", "Cancel");
      else if (b("order-now")) openConfirm(card, "order-now", orderNowMsg(s), "Confirm send now");
      else if (b("resume"))
        openConfirm(
          card,
          "resume",
          "Resume billing for " + nm(s, "this subscription") + "?",
          "Confirm resume",
          "Keep paused"
        );
      else if (b("cancel") && box) box.hidden = true;
      else if (b("confirm") && box) {
        var act = box.dataset.action || "skip",
          p = act === "pause";
        mutate(
          card,
          idx,
          act,
          p ? { months: pmv() } : {},
          act === "skip" ? "Skipping next shipment…" : "Updating subscription…",
          (sub) => {
            var ds = fd(sub.currentPeriodEnd),
              onow = act === "order-now";
            if (p || act === "resume")
              return rerender(
                card,
                idx,
                p ? "paused" : "active",
                sub,
                "Subscription " +
                  (p
                    ? "paused" + (ds ? " until " + ds : "") + "."
                    : "resumed." + (ds ? " Next shipment: " + ds + "." : ""))
              );
            done(card, idx);
            box.hidden = true;
            if (onow) {
              subs[idx].pendingAddons = [];
              root.YL_ORDERS_SUB_ADDONS?.sync?.(card, subs[idx], h, q);
              q(card, "addons")?.remove();
            }
            if (ds) setT(card, "next-date", ds);
            fb(
              card,
              onow
                ? "Immediate shipment requested." + (ds ? " Next cycle: " + ds + "." : "")
                : ds
                  ? "Next shipment moved to " + ds + "."
                  : "Next shipment skipped."
            );
          }
        );
      }
    });

    root.YL_ORDERS_SUB_SWAP?.bind(sec, subs, tok, h, api);
  }

  root.YL_ORDERS_SUB_ACTIONS = { bind };
  if (typeof module != "undefined") module.exports = root.YL_ORDERS_SUB_ACTIONS;
})(typeof window != "undefined" ? window : globalThis);
