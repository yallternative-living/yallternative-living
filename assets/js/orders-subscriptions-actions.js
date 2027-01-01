/* global module */
/** @fileoverview Lazy mutation handlers (cadence, quantity, skip, pause, resume, send-now) for Orders Portal subscriptions. */
(function (root) {
  "use strict";
  var P = "orders-sub-";

  function addMonths(ms, m) {
    var d = new Date(Number(ms) || Date.now());
    var day = d.getUTCDate();
    d.setUTCMonth(d.getUTCMonth() + m);
    if (d.getUTCDate() < day) d.setUTCDate(0);
    return d.getTime();
  }

  function bind(sec, subs, token, h) {
    if (!sec || sec.dataset.subActionsBound === "1") return;
    sec.dataset.subActionsBound = "1";

    function pauseMsg(s, m) {
      var base = Math.max(Number(s.currentPeriodEnd) || 0, Date.now());
      return (
        "Pause billing for " +
        m +
        (m === 1 ? " month" : " months") +
        "? Resumes " +
        h.fmtDate(addMonths(base, m)) +
        "."
      );
    }

    function orderNowMsg(s) {
      var q = Number(s.quantity) || 1;
      return (
        "Bill " +
        h.money((q * (Number(s.unitAmountCents) || 0)) / 100) +
        " and ship " +
        (s.productName || s.productId || "this item") +
        " right away? Your next cycle will reset from today."
      );
    }

    function mutate(card, idx, ep, body, busyMsg, onOk, onFail) {
      var id = card.dataset.subId;
      if (!id) return;
      h.setBusy(card, true);
      h.feedback(card, busyMsg);
      h.post(h.API + "/" + encodeURIComponent(id) + "/" + ep, token, body).then((res) => {
        if (res.ok && res.d.ok) {
          var sub = res.d.subscription || {};
          subs[idx] = Object.assign({}, subs[idx], sub);
          onOk(sub);
        } else {
          h.setBusy(card, false, subs[idx].quantity || 1);
          if (onFail) onFail();
          h.feedback(card, res.d.error || "Could not update subscription right now.", true);
        }
      });
    }

    function rerender(card, idx, status, sub, msg) {
      subs[idx] = Object.assign({}, subs[idx], { status: status }, sub);
      var tmp = document.createElement("div");
      tmp.innerHTML = h.cardHtml(subs[idx], idx);
      var next = tmp.firstElementChild;
      card.replaceWith(next);
      h.feedback(next, msg);
    }

    function openConfirm(card, act, text, okLbl, noLbl) {
      var box = card.querySelector("." + P + "confirm");
      if (!box) return;
      box.dataset.action = act;
      box.querySelector("." + P + "confirm-text").textContent = text;
      box.querySelector("." + P + "confirm-btn").textContent = okLbl;
      box.querySelector("." + P + "cancel-btn").textContent = noLbl;
      var pf = box.querySelector("." + P + "pause-field");
      if (pf) pf.hidden = act !== "pause";
      box.hidden = false;
    }

    sec.addEventListener("change", (ev) => {
      var card = ev.target?.closest?.("." + P + "card");
      if (!card) return;
      var idx = Number(card.dataset.subIdx);
      var s = subs[idx];
      if (!s) return;
      var pm = ev.target.closest("." + P + "pause-months");
      if (pm) {
        card.querySelector("." + P + "confirm-text").textContent = pauseMsg(
          s,
          Number(pm.value) || 1
        );
        return;
      }
      var sel = ev.target.closest("." + P + "select");
      if (!sel || sel.value === (sel.dataset.prev || "every-30-days")) return;
      var prev = sel.dataset.prev || "every-30-days";
      var next = sel.value;
      mutate(
        card,
        idx,
        "cadence",
        { intervalKey: next },
        "Updating delivery cadence…",
        (sub) => {
          h.setBusy(card, false, s.quantity || 1);
          sel.dataset.prev = next;
          var dEl = card.querySelector("." + P + "next-date");
          if (dEl && sub.currentPeriodEnd) dEl.textContent = h.fmtDate(sub.currentPeriodEnd);
          h.feedback(card, "Delivery cadence updated to " + h.cadLabel(next) + ".");
        },
        () => {
          sel.value = prev;
        }
      );
    });

    sec.addEventListener("click", (ev) => {
      var t = ev.target;
      var card = t?.closest?.("." + P + "card");
      if (!card) return;
      var idx = Number(card.dataset.subIdx);
      var s = subs[idx];
      if (!s) return;
      var box = card.querySelector("." + P + "confirm");
      var qBtn = t.closest("." + P + "qty-btn");
      if (qBtn) {
        var nq = Math.max(1, Number(s.quantity) || 1) + Number(qBtn.dataset.qty || 0);
        if (nq < 1 || nq > 10) return;
        mutate(card, idx, "quantity", { quantity: nq }, "Updating quantity…", (sub) => {
          var q = Number(sub.quantity) || nq;
          h.setBusy(card, false, q);
          var vEl = card.querySelector("." + P + "qty-val");
          if (vEl) vEl.textContent = String(q);
          if (box && !box.hidden && box.dataset.action === "order-now") {
            box.querySelector("." + P + "confirm-text").textContent = orderNowMsg(subs[idx]);
          }
          h.feedback(card, "Quantity updated to " + q + ".");
        });
        return;
      }
      if (t.closest("." + P + "skip-btn")) {
        openConfirm(
          card,
          "skip",
          "Move next shipment to " +
            h.fmtDate(addMonths(s.currentPeriodEnd, h.CAD[s.intervalKey] || 1)) +
            "?",
          "Confirm skip",
          "Keep date"
        );
      } else if (t.closest("." + P + "pause-btn")) {
        var pm = card.querySelector("." + P + "pause-months");
        openConfirm(
          card,
          "pause",
          pauseMsg(s, Number(pm && pm.value) || 1),
          "Confirm pause",
          "Cancel"
        );
      } else if (t.closest("." + P + "order-now-btn")) {
        openConfirm(card, "order-now", orderNowMsg(s), "Confirm send now", "Keep date");
      } else if (t.closest("." + P + "resume-btn")) {
        openConfirm(
          card,
          "resume",
          "Resume billing for " + (s.productName || s.productId || "this subscription") + "?",
          "Confirm resume",
          "Keep paused"
        );
      } else if (t.closest("." + P + "cancel-btn") && box) {
        box.hidden = true;
      } else if (t.closest("." + P + "confirm-btn") && box) {
        var act = box.dataset.action || "skip";
        var body =
          act === "pause"
            ? { months: Number(card.querySelector("." + P + "pause-months")?.value) || 1 }
            : {};
        mutate(
          card,
          idx,
          act,
          body,
          act === "skip" ? "Skipping next shipment…" : "Updating subscription…",
          (sub) => {
            var ds = h.fmtDate(sub.currentPeriodEnd);
            if (act === "pause") {
              rerender(
                card,
                idx,
                "paused",
                sub,
                ds ? "Subscription paused until " + ds + "." : "Subscription paused."
              );
            } else if (act === "resume") {
              rerender(
                card,
                idx,
                "active",
                sub,
                ds ? "Subscription resumed. Next shipment: " + ds + "." : "Subscription resumed."
              );
            } else {
              h.setBusy(card, false, subs[idx].quantity || 1);
              box.hidden = true;
              var dEl = card.querySelector("." + P + "next-date");
              if (dEl && ds) dEl.textContent = ds;
              h.feedback(
                card,
                act === "order-now"
                  ? ds
                    ? "Immediate shipment requested. Next cycle: " + ds + "."
                    : "Immediate shipment requested."
                  : ds
                    ? "Next shipment moved to " + ds + "."
                    : "Next shipment skipped."
              );
            }
          }
        );
      }
    });
  }

  var api = { bind: bind };
  root.YL_ORDERS_SUB_ACTIONS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
