/* global module */
/** @fileoverview Lazy mutation handlers (cadence, quantity, skip, pause, resume, send-now) for Orders Portal subscriptions. */
(function (root) {
  "use strict";
  var P = "orders-sub-";
  var q = (el, c) => el.querySelector("." + P + c);
  var cl = (el, c) => el?.closest?.("." + P + c);

  function addMonths(ms, m) {
    var d = new Date(+ms || Date.now()),
      day = d.getUTCDate();
    d.setUTCMonth(d.getUTCMonth() + m);
    if (d.getUTCDate() < day) d.setUTCDate(0);
    return d.getTime();
  }

  function bind(sec, subs, token, h) {
    if (!sec || sec.dataset.subActionsBound === "1") return;
    sec.dataset.subActionsBound = "1";

    function attachConfirm(card) {
      var active = !!q(card, "pause-btn");
      if ((!active && !q(card, "resume-btn")) || q(card, "confirm")) return;
      q(card, "feedback")?.insertAdjacentHTML(
        "beforebegin",
        '<div class="' +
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
          h.btnHtml("confirm-btn", "Confirm", 1) +
          h.btnHtml("cancel-btn", "Keep date") +
          "</div></div>"
      );
    }

    var done = (c, i) => h.setBusy(c, false, subs[i]?.quantity || 1);
    sec.querySelectorAll("." + P + "card").forEach((c, idx) => {
      attachConfirm(c);
      done(c, idx);
    });

    function pauseMsg(s, m) {
      return (
        "Pause billing for " +
        m +
        (m === 1 ? " month" : " months") +
        "? Resumes " +
        h.fmtDate(addMonths(Math.max(+s.currentPeriodEnd || 0, Date.now()), m)) +
        "."
      );
    }

    function orderNowMsg(s) {
      return (
        "Bill " +
        h.money(((s.isMultiItem ? 1 : +s.quantity || 1) * (+s.unitAmountCents || 0)) / 100) +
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
          subs[idx] = { ...subs[idx], ...sub };
          onOk(sub);
        } else {
          done(card, idx);
          if (onFail) onFail();
          h.feedback(card, res.d.error || "Could not update subscription right now.", true);
        }
      });
    }

    function rerender(card, idx, status, sub, msg) {
      subs[idx] = { ...subs[idx], status, ...sub };
      var tmp = document.createElement("div");
      tmp.innerHTML = h.cardHtml(subs[idx], idx);
      var next = tmp.firstElementChild;
      attachConfirm(next);
      card.replaceWith(next);
      next.querySelector("button,select")?.focus?.({ preventScroll: true });
      h.feedback(next, msg);
    }

    function openConfirm(card, act, text, okLbl, noLbl) {
      var box = q(card, "confirm");
      if (!box) return;
      box.dataset.action = act;
      q(box, "confirm-text").textContent = text;
      q(box, "confirm-btn").textContent = okLbl;
      q(box, "cancel-btn").textContent = noLbl;
      var pf = q(box, "pause-field");
      if (pf) pf.hidden = act !== "pause";
      box.hidden = false;
    }

    function cardCtx(ev) {
      var c = cl(ev.target, "card"),
        i = c ? +c.dataset.subIdx : -1;
      return subs[i] ? [c, i, subs[i]] : null;
    }

    sec.addEventListener("change", (ev) => {
      var hit = cardCtx(ev);
      if (!hit) return;
      var [card, idx, s] = hit;
      var pm = cl(ev.target, "pause-months");
      if (pm) {
        q(card, "confirm-text").textContent = pauseMsg(s, +pm.value || 1);
        return;
      }
      var sel = cl(ev.target, "select");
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
          done(card, idx);
          sel.dataset.prev = next;
          var dEl = q(card, "next-date");
          if (dEl && sub.currentPeriodEnd) dEl.textContent = h.fmtDate(sub.currentPeriodEnd);
          h.feedback(card, "Delivery cadence updated to " + h.cadLabel(next) + ".");
        },
        () => {
          sel.value = prev;
        }
      );
    });

    sec.addEventListener("click", (ev) => {
      var hit = cardCtx(ev);
      if (!hit) return;
      var [card, idx, s] = hit;
      var t = ev.target;
      var box = q(card, "confirm");
      var qBtn = cl(t, "qty-btn");
      if (qBtn) {
        var nq = Math.max(1, +s.quantity || 1) + (+qBtn.dataset.qty || 0);
        if (nq < 1 || nq > 10) return;
        mutate(card, idx, "quantity", { quantity: nq }, "Updating quantity…", (sub) => {
          var v = +sub.quantity || nq;
          h.setBusy(card, false, v);
          var vEl = q(card, "qty-val");
          if (vEl) vEl.textContent = String(v);
          if (box && !box.hidden && box.dataset.action === "order-now") {
            q(box, "confirm-text").textContent = orderNowMsg(subs[idx]);
          }
          h.feedback(card, "Quantity updated to " + v + ".");
        });
        return;
      }
      if (cl(t, "skip-btn")) {
        openConfirm(
          card,
          "skip",
          "Move next shipment to " +
            h.fmtDate(addMonths(s.currentPeriodEnd, h.CAD[s.intervalKey] || 1)) +
            "?",
          "Confirm skip",
          "Keep date"
        );
      } else if (cl(t, "pause-btn")) {
        var pm = q(card, "pause-months");
        openConfirm(card, "pause", pauseMsg(s, +(pm && pm.value) || 1), "Confirm pause", "Cancel");
      } else if (cl(t, "order-now-btn")) {
        openConfirm(card, "order-now", orderNowMsg(s), "Confirm send now", "Keep date");
      } else if (cl(t, "resume-btn")) {
        openConfirm(
          card,
          "resume",
          "Resume billing for " + (s.productName || s.productId || "this subscription") + "?",
          "Confirm resume",
          "Keep paused"
        );
      } else if (cl(t, "cancel-btn") && box) {
        box.hidden = true;
      } else if (cl(t, "confirm-btn") && box) {
        var act = box.dataset.action || "skip";
        var body = act === "pause" ? { months: +q(card, "pause-months")?.value || 1 } : {};
        mutate(
          card,
          idx,
          act,
          body,
          act === "skip" ? "Skipping next shipment…" : "Updating subscription…",
          (sub) => {
            var ds = h.fmtDate(sub.currentPeriodEnd);
            if (act === "pause" || act === "resume") {
              var p = act === "pause";
              rerender(
                card,
                idx,
                p ? "paused" : "active",
                sub,
                p
                  ? ds
                    ? "Subscription paused until " + ds + "."
                    : "Subscription paused."
                  : ds
                    ? "Subscription resumed. Next shipment: " + ds + "."
                    : "Subscription resumed."
              );
              return;
            }
            done(card, idx);
            box.hidden = true;
            var dEl = q(card, "next-date");
            if (dEl && ds) dEl.textContent = ds;
            h.feedback(
              card,
              act === "order-now"
                ? "Immediate shipment requested." + (ds ? " Next cycle: " + ds + "." : "")
                : ds
                  ? "Next shipment moved to " + ds + "."
                  : "Next shipment skipped."
            );
          }
        );
      }
    });

    root.YL_ORDERS_SUB_SWAP?.bind(sec, subs, token, h, [
      q,
      cl,
      mutate,
      openConfirm,
      rerender,
      done
    ]);
  }

  root.YL_ORDERS_SUB_ACTIONS = { bind };
  if (typeof module != "undefined") module.exports = root.YL_ORDERS_SUB_ACTIONS;
})(typeof window != "undefined" ? window : globalThis);
