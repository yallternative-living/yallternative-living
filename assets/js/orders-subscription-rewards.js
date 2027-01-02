/* global module */
/** @fileoverview Lazy inline Alt-Points & referral reward picker for Orders Portal subscriptions. */
(function (root) {
  "use strict";
  var P = "orders-sub-";

  var escHtml = (v) =>
    root?.YL_UTILS?.escapeHtml
      ? root.YL_UTILS.escapeHtml(v)
      : String(v ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");

  function collectRewards(data) {
    var nowMs = Date.now();
    var seen = Object.create(null);
    var list = [];
    var push = (items, source, fallbackCents) => {
      if (!Array.isArray(items)) return;
      for (var i = 0; i < items.length; i++) {
        var r = items[i];
        var code = r && typeof r.code === "string" ? r.code.trim() : "";
        if (!code) continue;
        var key = code.toUpperCase();
        if (seen[key]) continue;
        var expRaw = Number(r.expiresAt) || 0;
        var expMs = expRaw > 1e12 ? expRaw : expRaw * 1000;
        if (expMs > 0 && expMs <= nowMs) continue;
        seen[key] = 1;
        list.push({
          code: code,
          amountCents: Math.max(100, Number(r.amountCents) || fallbackCents || 500),
          expiresAtMs: expMs,
          source: source
        });
      }
    };
    var loy = data?.loyalty || null;
    var ref = data?.referral || null;
    push(loy?.rewards, "Alt-Points reward", Number(loy?.rewardCents) || 500);
    push(ref?.activeRewards, "Referral reward", Number(ref?.discountCents) || 500);
    var balance = Math.max(0, Number(loy?.balance) || 0);
    var threshold = Number(loy?.threshold) || 100;
    var rewardCents = Number(loy?.rewardCents) || 500;
    var canRedeem = Boolean(
      loy && (loy.canRedeem === true || (loy.canRedeem !== false && balance >= threshold))
    );
    return { list, loy, balance, threshold, rewardCents, canRedeem };
  }

  function syncDiscount(card, sub, h, q) {
    var disc = sub?.appliedDiscount || null;
    var existing = q(card, "discount");
    if (existing) existing.remove();
    if (disc) {
      var info = q(card, "info");
      var html =
        '<p class="' +
        P +
        'discount">' +
        escHtml(h.money((+disc.amountOffCents || 500) / 100)) +
        " off next shipment" +
        (disc.code ? " &middot; " + escHtml(disc.code) : "") +
        "</p>";
      if (info) info.insertAdjacentHTML("beforeend", html);
    }
    var btn = q(card, "reward-btn");
    if (btn) {
      if (disc) {
        btn.disabled = true;
        btn.dataset.locked = "1";
        btn.setAttribute("aria-expanded", "false");
      } else {
        delete btn.dataset.locked;
      }
    }
  }

  function buildTrayHtml(s, idx, h, info) {
    var esc = escHtml;
    var renew = h.fmtDate(s.currentPeriodEnd);
    var heading = renew
      ? "Apply a $5 reward to your " + esc(renew) + " shipment"
      : "Apply a $5 reward to your next shipment";
    var rowsHtml = info.list.length
      ? info.list
          .map((rw, ri) => {
            var off = esc(h.money(rw.amountCents / 100));
            var exp = rw.expiresAtMs ? " &middot; Expires " + esc(h.fmtDate(rw.expiresAtMs)) : "";
            var offShort = esc("$" + Math.round(rw.amountCents / 100));
            return (
              '<div class="' +
              P +
              "picker-item " +
              P +
              'reward-item" data-reward-code="' +
              esc(rw.code) +
              '" data-reward-cents="' +
              rw.amountCents +
              '"><div class="' +
              P +
              'picker-info"><p class="' +
              P +
              'reward-line"><strong>' +
              esc(rw.code) +
              "</strong> &middot; " +
              off +
              " off" +
              exp +
              '</p><p class="' +
              P +
              "picker-sub " +
              P +
              'reward-source">' +
              esc(rw.source) +
              '</p></div><button type="button" class="btn ' +
              (ri === 0 ? "btn-primary" : "btn-outline") +
              " btn-sm " +
              P +
              'reward-select-btn">Apply ' +
              offShort +
              " off</button></div>"
            );
          })
          .join("")
      : '<p class="' +
        P +
        'picker-empty">No active reward codes yet.' +
        (info.canRedeem ? " Redeem your Alt-Points below to apply $5.00 off." : "") +
        "</p>";

    var footerHtml = info.loy
      ? '<div class="' +
        P +
        'reward-footer"><p class="' +
        P +
        "picker-sub " +
        P +
        'reward-balance">' +
        info.balance +
        " Alt-Points available</p>" +
        (info.canRedeem
          ? '<button type="button" class="btn btn-outline btn-sm ' +
            P +
            'reward-redeem-btn">Redeem ' +
            info.threshold +
            " Alt-Points &amp; apply</button>"
          : "") +
        "</div>"
      : "";

    return (
      '<div class="' +
      P +
      "picker " +
      P +
      'reward-tray" id="sub-reward-picker-' +
      idx +
      '" role="region" aria-label="Apply a reward to next shipment"><div class="' +
      P +
      'picker-head"><h4 class="' +
      P +
      'picker-title">' +
      heading +
      '</h4><button type="button" class="btn btn-outline btn-sm ' +
      P +
      "picker-close " +
      P +
      'reward-close" aria-label="Close reward picker">Close</button></div><div class="' +
      P +
      'picker-list">' +
      rowsHtml +
      "</div>" +
      footerHtml +
      '<div class="' +
      P +
      'reward-confirm" hidden><p class="' +
      P +
      'reward-confirm-text"></p><div class="' +
      P +
      'confirm-actions"><button type="button" class="btn btn-primary btn-sm ' +
      P +
      'reward-confirm-btn">Confirm apply</button><button type="button" class="btn btn-outline btn-sm ' +
      P +
      'reward-cancel-btn">Cancel</button></div></div></div>'
    );
  }

  function bindTray(card, tray, idx, subs, token, h, api, info) {
    if (tray.dataset.rewardTrayBound === "1") return;
    tray.dataset.rewardTrayBound = "1";
    var [q, cl, mutate, , , done] = api;
    var pending = null;

    var closeTray = () => {
      tray.hidden = true;
      var openBtn = q(card, "reward-btn");
      if (openBtn) {
        openBtn.setAttribute("aria-expanded", "false");
        if (!openBtn.disabled) openBtn.focus({ preventScroll: true });
      }
    };

    var openConfirm = (mode, code, cents) => {
      pending = { mode, code, cents };
      var box = q(tray, "reward-confirm");
      var txt = q(tray, "reward-confirm-text");
      var okBtn = q(tray, "reward-confirm-btn");
      if (!box || !txt || !okBtn) return;
      var off = h.money((cents || 500) / 100);
      if (mode === "redeem") {
        txt.textContent =
          "Redeem " +
          info.threshold +
          " Alt-Points for " +
          off +
          " off and apply it to your next shipment? This single-use reward cannot be undone.";
        okBtn.textContent = "Confirm redeem & apply";
      } else {
        txt.textContent =
          "Apply single-use reward " +
          code +
          " (" +
          off +
          " off) to your next shipment? This code can only be used once.";
        okBtn.textContent = "Confirm apply";
      }
      box.hidden = false;
      okBtn.focus({ preventScroll: true });
    };

    var finishApplied = (code, appliedDiscount, nextLoyalty) => {
      subs[idx].appliedDiscount = appliedDiscount;
      tray.remove();
      syncDiscount(card, subs[idx], h, q);
      done(card, idx);
      h.opts?.onRewardsChanged?.({ code, loyalty: nextLoyalty });
      var sec = card.closest?.("section") || card.parentElement;
      sec?.querySelectorAll("." + P + "reward-tray").forEach((other) => {
        var otherCard = other.closest?.("." + P + "card");
        other.remove();
        var otherBtn = otherCard && q(otherCard, "reward-btn");
        if (otherBtn) otherBtn.setAttribute("aria-expanded", "false");
      });
      var box = q(card, "confirm");
      if (box && !box.hidden && box.dataset.action === "order-now" && h.orderNowMsg) {
        var ct = q(box, "confirm-text");
        if (ct) ct.textContent = h.orderNowMsg(subs[idx]);
      }
      var off = h.money((+(appliedDiscount && appliedDiscount.amountOffCents) || 500) / 100);
      h.feedback(card, off + " off applied to your next shipment.");
    };

    tray.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        closeTray();
      }
    });

    tray.addEventListener("click", (ev) => {
      var t = ev.target;
      if (cl(t, "reward-close")) {
        ev.stopPropagation();
        return closeTray();
      }
      var selBtn = cl(t, "reward-select-btn");
      if (selBtn) {
        ev.stopPropagation();
        var row = cl(selBtn, "reward-item");
        if (!row) return;
        return openConfirm("code", row.dataset.rewardCode || "", +row.dataset.rewardCents || 500);
      }
      if (cl(t, "reward-redeem-btn")) {
        ev.stopPropagation();
        return openConfirm("redeem", "", info.rewardCents || 500);
      }
      if (cl(t, "reward-cancel-btn")) {
        ev.stopPropagation();
        pending = null;
        var cbox = q(tray, "reward-confirm");
        if (cbox) cbox.hidden = true;
        return;
      }
      if (cl(t, "reward-confirm-btn") && pending) {
        ev.stopPropagation();
        var choice = pending;
        pending = null;
        if (choice.mode === "code") {
          return mutate(
            card,
            idx,
            "apply-reward",
            { code: choice.code },
            "Applying reward…",
            (sub) => {
              var disc = sub.appliedDiscount || {
                code: choice.code,
                amountOffCents: choice.cents || 500
              };
              finishApplied(choice.code, disc, null);
            }
          );
        }
        var subId = card.dataset.subId;
        if (!subId) return;
        h.setBusy(card, true);
        h.feedback(card, "Redeeming " + info.threshold + " Alt-Points…");
        var idemKey =
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : "sub-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
        h.post("/api/loyalty/redeem", token, { idempotencyKey: idemKey }).then((rRes) => {
          if (!rRes.ok || !rRes.d?.ok || !rRes.d?.reward?.code) {
            done(card, idx);
            h.feedback(card, rRes.d?.error || "Could not redeem Alt-Points right now.", true);
            return;
          }
          var mintedCode = String(rRes.d.reward.code);
          var nextLoyalty = rRes.d.loyalty || null;
          h.opts?.onRewardsChanged?.({ loyalty: nextLoyalty });
          h.feedback(card, "Applying " + mintedCode + " to your next shipment…");
          h.post(h.API + "/" + encodeURIComponent(subId) + "/apply-reward", token, {
            code: mintedCode
          }).then((aRes) => {
            if (!aRes.ok || !aRes.d?.ok) {
              done(card, idx);
              h.feedback(
                card,
                aRes.d?.error ||
                  "Code " +
                    mintedCode +
                    " was added to your reward vault, but could not be applied.",
                true
              );
              return;
            }
            var sub = aRes.d.subscription || {};
            subs[idx] = { ...subs[idx], ...sub };
            var disc = aRes.d.appliedDiscount ||
              sub.appliedDiscount || {
                code: mintedCode,
                amountOffCents: Number(rRes.d.reward.amountCents) || 500
              };
            finishApplied(mintedCode, disc, nextLoyalty);
          });
        });
      }
    });
  }

  function handle(card, idx, subs, token, h, api) {
    var [q] = api;
    var sub = subs[idx];
    if (!sub || sub.appliedDiscount) return;
    var openBtn = q(card, "reward-btn");
    var existing = q(card, "reward-tray");
    if (existing) {
      var nextHidden = !existing.hidden;
      existing.hidden = nextHidden;
      if (openBtn) openBtn.setAttribute("aria-expanded", String(!nextHidden));
      if (!nextHidden) existing.querySelector("button")?.focus?.({ preventScroll: true });
      return;
    }
    var info = collectRewards(h.opts?.getRewards ? h.opts.getRewards() : {});
    var anchor = q(card, "confirm") || q(card, "feedback");
    var html = buildTrayHtml(sub, idx, h, info);
    if (anchor) anchor.insertAdjacentHTML("beforebegin", html);
    else card.insertAdjacentHTML("beforeend", html);
    var tray = q(card, "reward-tray");
    if (tray) {
      bindTray(card, tray, idx, subs, token, h, api, info);
      if (openBtn) openBtn.setAttribute("aria-expanded", "true");
      tray.querySelector("button")?.focus?.({ preventScroll: true });
    }
  }

  var mod = { handle, syncDiscount, collectRewards };
  root.YL_ORDERS_SUB_REWARDS = mod;
  if (typeof module !== "undefined" && module.exports) module.exports = mod;
})(typeof window !== "undefined" ? window : globalThis);
