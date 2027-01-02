/* global module, require */
/**
 * @fileoverview On-demand Loyalty points and Refer a Friend panels for orders.html.
 * Loaded lazily by assets/js/orders.js only when `data.loyalty` or `data.referral`
 * is present in an authenticated order-history response.
 *
 * SECURITY INVARIANT: Uses DOM APIs + textContent exclusively (zero innerHTML)
 * and never logs or writes session/magic-link tokens to URLs or analytics.
 */
(function (root) {
  "use strict";

  var LOYALTY_REDEEM_ENDPOINT = "/api/loyalty/redeem";
  var isFn = (x) => typeof x === "function";
  var isStr = (x) => typeof x === "string";
  var isArr = Array.isArray;
  var win = () => (typeof window !== "undefined" ? window : null);
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;

  function create(ctx) {
    var el = ctx.el;
    var tr = ctx.tr;
    var inSpanish = ctx.inSpanish;
    var money = ctx.money;
    var mkBtn = ctx.mkBtn;
    var readSession = ctx.readSession;
    var onLoyaltyUpdate = ctx.onLoyaltyUpdate;
    var txt = (s) => document.createTextNode(s);

    /**
     * Resolves the configured loyalty points plural name from storefront-utils.
     *
     * @return {string} Normalized points name, falling back to "Alt-Points".
     */
    function getLoyaltyPointsName() {
      var u = win()?.YL_UTILS || ctx.utils || cjsReq("./storefront-utils.js");
      var cfg = u && isFn(u.getLoyaltyConfig) ? u.getLoyaltyConfig() : null;
      var name = isStr(cfg?.name) ? cfg.name.trim() : "";
      return name || "Alt-Points";
    }

    function formatShortDate(ms) {
      var n = Number(ms);
      if (!isFinite(n) || n <= 0) return "";
      var d = new Date(n);
      if (isNaN(d.getTime())) return "";
      try {
        return d.toLocaleDateString(inSpanish() ? "es" : undefined, {
          month: "short",
          day: "numeric"
        });
      } catch (e) {
        void e;
        return d.toISOString().slice(5, 10);
      }
    }

    function formatRewardExpiry(expiresAtSec) {
      var exp = Number(expiresAtSec);
      if (!isFinite(exp) || exp <= 0) return "";
      var days = Math.ceil((exp * 1000 - Date.now()) / 86400000);
      if (days <= 0) return tr("orders.rewardExpiresToday", "Expires today");
      if (days === 1) return tr("orders.rewardExpiresOneDay", "Expires in 1 day");
      return tr("orders.rewardExpiresDays", { days: days }, "Expires in " + days + " days");
    }

    function formatLoyaltyActivity(entry) {
      var reason = String((entry && entry.reason) || "").toLowerCase();
      var oid = isStr(entry?.orderId) ? entry.orderId.trim() : "";
      if (reason === "order" && oid) {
        var shortId = oid
          .replace(/^cs_(?:test|live)_/, "")
          .slice(-8)
          .toUpperCase();
        return tr("orders.loyaltyActivityOrder", { id: shortId }, "Order #" + shortId);
      }
      if (reason === "redemption") {
        return tr("orders.loyaltyActivityClaimed", "Reward claimed");
      }
      if (reason === "payout_restored" || reason === "redemption_failed") {
        return tr("orders.loyaltyActivityRestored", "Points restored");
      }
      if (reason === "order_refunded" || reason === "refund") {
        return tr("orders.loyaltyActivityRefunded", "Order refunded");
      }
      if (reason === "order_disputed") {
        return tr("orders.loyaltyActivityDisputed", "Order disputed");
      }
      if (reason === "birthday") {
        return tr("orders.loyaltyActivityBirthday", "Birthday bonus");
      }
      return Number(entry && entry.points) >= 0
        ? tr("orders.loyaltyActivityEarned", "Points earned")
        : tr("orders.loyaltyActivityUsed", "Points used");
    }

    function formatDollarsFull(cents) {
      var n = Number(cents);
      if (!isFinite(n) || n <= 0) return "";
      return "$" + (Math.round(n) / 100).toFixed(2);
    }

    function renderRewardRow(rw, fallbackCents, statusEl, extraClasses) {
      if (!rw || !rw.code) return null;
      var extra = extraClasses || {};
      var codeStr = String(rw.code);
      var row = el("div", "orders-loyalty-reward-row" + (extra.row ? " " + extra.row : ""));
      var info = el("div", "orders-loyalty-reward-info");
      info.appendChild(el("code", "orders-loyalty-code", codeStr));
      var offText = formatDollarsFull(rw.amountCents || fallbackCents);
      if (offText) {
        info.appendChild(
          el(
            "span",
            "orders-loyalty-reward-amount",
            tr("orders.rewardAmountOff", { amount: offText }, offText + " off")
          )
        );
      }
      var expText = formatRewardExpiry(rw.expiresAt);
      if (expText) {
        info.appendChild(el("span", "orders-loyalty-reward-expiry muted", expText));
      }
      row.appendChild(info);

      var actions = el("div", "orders-loyalty-reward-actions");
      var copyLabel = tr("orders.copyCodeBtn", "Copy code");
      var copyBtn = mkBtn(
        "btn orders-loyalty-copy-btn" + (extra.copyBtn ? " " + extra.copyBtn : ""),
        copyLabel,
        () => {
          var done = () => {
            copyBtn.textContent = tr("orders.copiedCodeBtn", "Copied");
            statusEl.classList.remove("is-error");
            statusEl.textContent = tr(
              "orders.copiedCodeNotice",
              { code: codeStr },
              "Copied " + codeStr + " to clipboard."
            );
            win()?.setTimeout?.(() => {
              copyBtn.textContent = copyLabel;
            }, 1800);
          };
          if (navigator.clipboard && isFn(navigator.clipboard.writeText)) {
            navigator.clipboard.writeText(codeStr).then(done, done);
          } else {
            done();
          }
        }
      );
      actions.appendChild(copyBtn);

      var applyBtn = mkBtn(
        "btn btn-primary orders-loyalty-apply-btn" + (extra.applyBtn ? " " + extra.applyBtn : ""),
        tr("orders.applyToCartBtn", "Apply to cart"),
        () => {
          var applyFn =
            window.YLCart &&
            (isFn(window.YLCart.applyLoyaltyReward)
              ? window.YLCart.applyLoyaltyReward
              : isFn(window.YLCart.applyPromoCode)
                ? window.YLCart.applyPromoCode
                : null);
          if (applyFn) {
            var applied = applyFn({
              valid: true,
              code: codeStr,
              kind: "amount",
              amountOffCents: Number(rw.amountCents) || fallbackCents,
              minimumAmountCents: 0,
              firstTimeOnly: false
            });
            if (applied) {
              statusEl.classList.remove("is-error");
              statusEl.textContent = tr(
                "orders.rewardAppliedNotice",
                { code: codeStr },
                "Applied " + codeStr + " to your cart."
              );
              window.YLCart.open?.();
            }
          }
        }
      );
      actions.appendChild(applyBtn);
      row.appendChild(actions);
      return row;
    }

    /**
     * Renders the loyalty points balance card, active reward codes vault, manual
     * redemption button, and points history table for the order history view.
     *
     * @param {!Object} loyalty Loyalty account snapshot from GET /api/orders.
     * @return {!HTMLElement} The rendered loyalty balance container DOM node.
     */
    function renderLoyalty(loyalty) {
      var box = el("section", "orders-loyalty");
      box.setAttribute("aria-labelledby", "orders-loyalty-heading");
      var points = Math.max(0, Number(loyalty.balance) || 0);
      var threshold = Number(loyalty.threshold) || 100;
      var rewardCents = Number(loyalty.rewardCents) || 500;
      var name = getLoyaltyPointsName();
      var reward = money(rewardCents, "usd") || "$5";
      var toGo = Number(loyalty.pointsToReward);
      var canRedeem =
        loyalty.canRedeem === true || (loyalty.canRedeem !== false && points >= threshold);
      var rewards = isArr(loyalty.rewards) ? loyalty.rewards : [];
      var entries = isArr(loyalty.entries) ? loyalty.entries : [];

      var balText = tr(
        "orders.points",
        { name: name, points: points },
        name + " balance: " + points
      );
      var balP = el("p", "orders-loyalty-balance", balText);
      balP.id = "orders-loyalty-heading";
      box.appendChild(balP);

      var head = el("div", "orders-loyalty-head");
      var summary = el("div", "orders-loyalty-summary");

      if (canRedeem) {
        var remaining = Math.max(0, points - threshold);
        summary.appendChild(
          el(
            "p",
            "muted orders-loyalty-sub",
            remaining > 0
              ? tr(
                  "orders.pointsRemainAfterRedeem",
                  { remaining: remaining, reward: reward },
                  remaining + " points remain after redeeming one " + reward + " reward."
                )
              : tr(
                  "orders.pointsReadyToRedeem",
                  { reward: reward },
                  "Ready to redeem for one " + reward + " reward."
                )
          )
        );
      } else if (isFinite(toGo) && toGo > 0 && reward) {
        summary.appendChild(
          el(
            "p",
            "muted orders-loyalty-sub",
            tr(
              "orders.pointsToGo",
              { points: toGo, reward: reward },
              toGo + " more points until your next " + reward + " reward."
            )
          )
        );
      } else if (reward) {
        summary.appendChild(
          el(
            "p",
            "muted orders-loyalty-sub",
            tr(
              "orders.pointsReady",
              "Your next reward code is on its way, or already in your inbox."
            )
          )
        );
      }
      head.appendChild(summary);

      var statusEl = el("p", "orders-loyalty-status");
      statusEl.setAttribute("role", "status");
      statusEl.setAttribute("aria-live", "polite");

      if (canRedeem) {
        var redeemBtn = mkBtn(
          "btn btn-primary orders-loyalty-redeem-btn",
          tr(
            "orders.redeemPointsBtn",
            { threshold: threshold, reward: reward },
            "Redeem " + threshold + " points for " + reward
          )
        );
        redeemBtn.addEventListener("click", () => {
          var sessionToken = isFn(readSession) ? readSession() : "";
          if (!sessionToken) {
            statusEl.textContent = tr(
              "orders.redeemSessionExpired",
              "Your orders session expired. Request a fresh link to redeem points."
            );
            statusEl.classList.add("is-error");
            return;
          }
          redeemBtn.disabled = true;
          statusEl.classList.remove("is-error");
          statusEl.textContent = tr("orders.redeemingPoints", "Issuing your reward code…");
          var idemKey =
            typeof crypto !== "undefined" && isFn(crypto.randomUUID)
              ? crypto.randomUUID()
              : "ord-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
          fetch(LOYALTY_REDEEM_ENDPOINT, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + sessionToken
            },
            body: JSON.stringify({ idempotencyKey: idemKey })
          })
            .then((r) => {
              return r
                .json()
                .catch(() => {
                  return null;
                })
                .then((j) => {
                  return { ok: r.ok, data: j };
                });
            })
            .then((res) => {
              if (!res.ok || !res.data || !res.data.ok) {
                throw new Error(
                  (res.data && res.data.error) ||
                    tr("orders.redeemFailed", "Could not redeem points right now.")
                );
              }
              var nextLoyalty = res.data.loyalty || loyalty;
              if (isFn(onLoyaltyUpdate)) onLoyaltyUpdate(nextLoyalty);
              win()?.YL_LOYALTY_DRAWER?.setSnapshot?.(nextLoyalty);
              var nextBox = renderLoyalty(nextLoyalty);
              var nextStatus = nextBox.querySelector(".orders-loyalty-status");
              if (nextStatus && res.data.reward && res.data.reward.code) {
                nextStatus.textContent = tr(
                  "orders.redeemSuccess",
                  { code: res.data.reward.code },
                  "Reward code " + res.data.reward.code + " is ready below."
                );
              }
              if (box.parentNode) box.parentNode.replaceChild(nextBox, box);
            })
            .catch((err) => {
              redeemBtn.disabled = false;
              statusEl.classList.add("is-error");
              statusEl.textContent =
                (err && err.message) ||
                tr("orders.redeemFailed", "Could not redeem points right now.");
            });
        });
        head.appendChild(redeemBtn);
      }

      box.appendChild(head);
      box.appendChild(statusEl);

      if (rewards.length > 0) {
        var vaultWrap = el("div", "orders-loyalty-rewards");
        vaultWrap.appendChild(
          el(
            "h3",
            "orders-loyalty-section-title",
            tr("orders.activeRewardsHeading", "Active reward codes")
          )
        );
        for (var i = 0; i < rewards.length; i++) {
          var rewardRow = renderRewardRow(rewards[i], rewardCents, statusEl);
          if (rewardRow) vaultWrap.appendChild(rewardRow);
        }
        box.appendChild(vaultWrap);
      }

      if (entries.length > 0) {
        var histWrap = el("div", "orders-loyalty-history");
        histWrap.appendChild(
          el(
            "h3",
            "orders-loyalty-section-title",
            tr("orders.pointsHistoryHeading", "Points history")
          )
        );
        var tableWrap = el("div", "orders-loyalty-table-wrap");
        var table = el("table", "orders-loyalty-table");
        var thead = el("thead");
        var headRow = el("tr");
        headRow.appendChild(el("th", "", tr("orders.historyColDate", "Date")));
        headRow.appendChild(el("th", "", tr("orders.historyColActivity", "Activity")));
        headRow.appendChild(
          el("th", "orders-loyalty-pts-col", tr("orders.historyColPoints", "Points"))
        );
        thead.appendChild(headRow);
        table.appendChild(thead);

        var tbody = el("tbody");
        var shown = Math.min(entries.length, 15);
        for (var j = 0; j < shown; j++) {
          var entry = entries[j] || {};
          var trEl = el("tr");
          trEl.appendChild(el("td", "orders-loyalty-date-cell", formatShortDate(entry.createdAt)));
          trEl.appendChild(el("td", "orders-loyalty-activity-cell", formatLoyaltyActivity(entry)));
          var ptsVal = Number(entry.points) || 0;
          var ptsCell = el(
            "td",
            "orders-loyalty-pts-cell " + (ptsVal >= 0 ? "is-credit" : "is-debit"),
            (ptsVal > 0 ? "+" : "") + ptsVal
          );
          trEl.appendChild(ptsCell);
          tbody.appendChild(trEl);
        }
        table.appendChild(tbody);
        tableWrap.appendChild(table);
        histWrap.appendChild(tableWrap);
        box.appendChild(histWrap);
      }

      return box;
    }

    /**
     * Renders the Refer a Friend card alongside Alt-Points in the order portal.
     *
     * @param {!Object} referral Referral link and counts returned from /api/orders.
     * @return {!HTMLElement}
     */
    function renderReferral(referral) {
      var box = el("section", "orders-referral");
      box.setAttribute("data-referral-anchor", "true");
      box.setAttribute("aria-label", tr("orders.referralAria", "Refer a Friend"));

      var head = el("div", "orders-referral-head");
      var titleWrap = el("div", "orders-referral-copy");
      titleWrap.appendChild(
        el("span", "orders-referral-eyebrow", tr("orders.referralEyebrow", "Refer a Friend"))
      );
      titleWrap.appendChild(
        el("p", "orders-referral-title", tr("orders.referralTitle", "Give $5, Get $5"))
      );
      titleWrap.appendChild(
        el(
          "p",
          "muted",
          tr(
            "orders.referralDesc",
            "Send a friend $5 off their first $20+ order. Once they check out, your $5 off code appears here, in your cart, and by email."
          )
        )
      );
      head.appendChild(titleWrap);

      var completed = Math.max(0, Math.round(Number(referral.completedReferrals) || 0));
      var earned = Math.max(0, Math.round(Number(referral.earnedRewards) || 0));
      var stats = el("div", "orders-referral-stats");
      var statCompleted = el("div", "orders-referral-stat");
      statCompleted.appendChild(el("span", "orders-referral-stat-val", String(completed)));
      statCompleted.appendChild(
        el(
          "span",
          "orders-referral-stat-label",
          tr("orders.referralCompletedLabel", completed === 1 ? "Referral" : "Referrals")
        )
      );
      var statEarned = el("div", "orders-referral-stat");
      statEarned.appendChild(el("span", "orders-referral-stat-val", String(earned)));
      statEarned.appendChild(
        el(
          "span",
          "orders-referral-stat-label",
          tr("orders.referralRewardsLabel", earned === 1 ? "$5 reward" : "$5 rewards")
        )
      );
      stats.appendChild(statCompleted);
      stats.appendChild(statEarned);
      head.appendChild(stats);
      box.appendChild(head);

      var shareUrl = String(referral.shareUrl || "").trim();
      var code = String(referral.code || "").trim();
      if (shareUrl) {
        var row = el("div", "orders-referral-input-row");
        var input = el("input");
        input.type = "text";
        input.readOnly = true;
        input.className = "orders-referral-input";
        input.value = shareUrl;
        input.setAttribute("aria-label", tr("orders.referralLinkAria", "Your referral link"));
        row.appendChild(input);

        var statusNote = el("span", "sr-only", "");
        statusNote.setAttribute("role", "status");
        statusNote.setAttribute("aria-live", "polite");

        var copyBtn = mkBtn(
          "btn btn-primary btn-sm orders-referral-copy-btn",
          tr("orders.referralCopy", "Copy Link")
        );
        var doCopy = () => {
          var finish = () => {
            copyBtn.textContent = tr("orders.referralCopied", "Copied!");
            statusNote.textContent = tr("orders.referralCopiedStatus", "Referral link copied.");
            win()?.setTimeout?.(() => {
              copyBtn.textContent = tr("orders.referralCopy", "Copy Link");
            }, 1800);
          };
          if (
            typeof navigator !== "undefined" &&
            navigator.clipboard &&
            isFn(navigator.clipboard.writeText)
          ) {
            navigator.clipboard.writeText(shareUrl).then(finish, finish);
          } else {
            if (isFn(input.select)) input.select();
            finish();
          }
        };
        copyBtn.addEventListener("click", doCopy);
        row.appendChild(copyBtn);

        var shareBtn = mkBtn(
          "btn btn-outline btn-sm orders-referral-share-btn",
          tr("orders.referralShare", "Share"),
          () => {
            if (typeof navigator !== "undefined" && isFn(navigator.share)) {
              navigator
                .share({
                  title: "Give $5, Get $5 at Y'allternative Living",
                  text:
                    "Get $5 off your first $20+ order of handmade self-care from Y'allternative Living" +
                    (code ? " with code " + code : "") +
                    ":",
                  url: shareUrl
                })
                .catch(() => {});
            } else {
              doCopy();
            }
          }
        );
        row.appendChild(shareBtn);
        box.appendChild(row);
        box.appendChild(statusNote);
      }

      if (code) {
        var codeLine = el("p", "muted orders-referral-code-line", "");
        codeLine.appendChild(txt(tr("orders.referralCodePrefix", "Or share code ")));
        codeLine.appendChild(el("code", "orders-referral-code", code));
        box.appendChild(codeLine);
      }

      var activeRewards = isArr(referral.activeRewards) ? referral.activeRewards : [];
      var discountCents = Number(referral.discountCents) || 500;
      if (activeRewards.length > 0) {
        var rewardsWrap = el("div", "orders-referral-rewards orders-loyalty-rewards");
        rewardsWrap.appendChild(
          el(
            "h3",
            "orders-loyalty-section-title",
            tr("orders.activeReferralRewardsHeading", "Active referral rewards")
          )
        );
        var rewardStatusEl = el("p", "orders-loyalty-status orders-referral-reward-status");
        rewardStatusEl.setAttribute("role", "status");
        rewardStatusEl.setAttribute("aria-live", "polite");
        rewardsWrap.appendChild(rewardStatusEl);

        for (var ri = 0; ri < activeRewards.length; ri++) {
          var rwRow = renderRewardRow(activeRewards[ri], discountCents, rewardStatusEl, {
            row: "orders-referral-reward-row",
            copyBtn: "orders-referral-reward-copy-btn",
            applyBtn: "orders-referral-reward-apply-btn"
          });
          if (rwRow) rewardsWrap.appendChild(rwRow);
        }
        box.appendChild(rewardsWrap);
      }

      return box;
    }

    return {
      getLoyaltyPointsName: getLoyaltyPointsName,
      renderLoyalty: renderLoyalty,
      renderReferral: renderReferral
    };
  }

  var api = { create: create };
  if (root) root.YL_ORDERS_LOYALTY = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
