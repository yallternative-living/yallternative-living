/* global module */
/**
 * @fileoverview Lazy-loaded cart drawer Alt-Points rewards vault & one-click
 * redemption panel. Loaded by assets/js/cart.js only when `yl_orders_session_token`
 * is present in sessionStorage, keeping core cart.js within its gzip budget.
 */
(function (root) {
  "use strict";

  var cache = {
    token: "",
    failedToken: "",
    snapshot: null,
    loading: false,
    redeeming: false,
    error: ""
  };

  function moneyDollars(cents) {
    var n = Number(cents);
    if (!isFinite(n) || n <= 0) return "$5.00";
    return "$" + (Math.round(n) / 100).toFixed(2);
  }

  function moneyWhole(cents) {
    var n = Math.round(Number(cents) || 500);
    return n % 100 === 0 ? "$" + n / 100 : "$" + (n / 100).toFixed(2);
  }

  function setSnapshot(snapshot, token) {
    if (snapshot && typeof snapshot === "object") {
      if (
        !Array.isArray(snapshot.activeRewards) &&
        cache.snapshot &&
        Array.isArray(cache.snapshot.activeRewards)
      ) {
        snapshot = Object.assign({}, snapshot, { activeRewards: cache.snapshot.activeRewards });
      }
      cache.snapshot = snapshot;
      cache.error = "";
      cache.failedToken = "";
    }
    if (typeof token === "string" && token) cache.token = token;
  }

  function reset() {
    cache.token = "";
    cache.failedToken = "";
    cache.snapshot = null;
    cache.loading = false;
    cache.redeeming = false;
    cache.error = "";
  }

  function clearStoredOrdersSession() {
    try {
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.removeItem("yl_orders_session_token");
      }
    } catch (e) {
      void e;
    }
  }

  function ensureLoaded(ctx) {
    var tok = ctx && typeof ctx.sessionToken === "string" ? ctx.sessionToken : "";
    if (!tok) return Promise.resolve(null);
    if (cache.token === tok && (cache.snapshot || cache.loading || cache.failedToken === tok)) {
      return Promise.resolve(cache.snapshot);
    }
    cache.token = tok;
    cache.failedToken = "";
    cache.loading = true;
    cache.error = "";
    if (typeof fetch !== "function") {
      cache.loading = false;
      return Promise.resolve(null);
    }
    return fetch("/api/loyalty-balance", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: "Bearer " + tok
      },
      body: "{}"
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            return { ok: res.ok, status: res.status, data: data };
          });
      })
      .then(function (r) {
        cache.loading = false;
        if (r.ok && r.data && typeof r.data.balance === "number") {
          cache.snapshot = r.data;
          cache.failedToken = "";
          if (ctx && typeof ctx.render === "function") ctx.render();
          return r.data;
        }
        cache.failedToken = tok;
        if (r.status === 401 || r.status === 403) {
          clearStoredOrdersSession();
        }
        return null;
      })
      .catch(function () {
        cache.loading = false;
        cache.failedToken = tok;
        return null;
      });
  }

  function renderHTML(ctx) {
    var esc = ctx.escapeHtml;
    var tr = ctx.tr;
    var loyalty = ctx.loyalty || {};
    var name = loyalty.name || "Alt-Points";
    var snap = cache.snapshot;

    if (!snap) {
      if (!cache.loading && ctx.sessionToken && cache.failedToken !== ctx.sessionToken) {
        ensureLoaded(ctx);
      }
      return "";
    }

    var bal = Math.max(0, Number(snap.balance) || 0);
    var threshold = Number(snap.threshold) || 100;
    var rewardCents = Number(snap.rewardCents) || 500;
    var rewards = Array.isArray(snap.rewards) ? snap.rewards : [];
    var refRewards = Array.isArray(snap.activeRewards)
      ? snap.activeRewards.filter(function (rw) {
          return rw && rw.code;
        })
      : [];
    var promosAllowed = ctx.promosAllowed !== false;
    var canRedeem =
      promosAllowed && (snap.canRedeem === true || (snap.canRedeem !== false && bal >= threshold));
    var applied = promosAllowed ? ctx.appliedPromo : null;
    var appliedMatchesReward =
      applied &&
      rewards.concat(refRewards).some(function (rw) {
        return rw && String(rw.code).toUpperCase() === String(applied.code).toUpperCase();
      });
    var activeReward = promosAllowed && rewards.length > 0 ? rewards[0] : null;
    var activeRefRewards = promosAllowed ? refRewards : [];
    var rewardWhole = moneyWhole(rewardCents);

    function renderApplyRow(rw) {
      var cents = rw.amountCents || rewardCents;
      return (
        '<div class="yl-cart-lv-code-row">' +
        '<span class="yl-cart-lv-code-wrap"><code class="yl-cart-lv-code">' +
        esc(rw.code) +
        '</code> <span class="yl-cart-lv-off">(' +
        esc(moneyDollars(cents)) +
        ")</span></span>" +
        '<button type="button" class="yl-cart-lv-apply" data-code="' +
        esc(rw.code) +
        '" data-cents="' +
        esc(String(cents)) +
        '">' +
        esc(
          tr(
            "tpl.cartLoyaltyApplyBtn",
            { reward: moneyWhole(cents) },
            "Apply " + moneyWhole(cents) + " reward"
          )
        ) +
        "</button></div>"
      );
    }

    var html =
      '<div class="yl-cart-loyalty-card yl-cart-loyalty-vault">' +
      '<div class="yl-cart-lv-head">' +
      '<span class="yl-cart-lv-title">' +
      esc(tr("tpl.cartLoyaltyRewardsTitle", { name: name }, name + " Rewards")) +
      "</span>" +
      '<span class="yl-cart-lv-bal">' +
      esc(
        tr(
          "tpl.cartLoyaltyAvailable",
          { balance: String(bal), name: name },
          bal + " " + name + " available"
        )
      ) +
      "</span></div>";

    if (appliedMatchesReward) {
      var offStr = moneyDollars(applied.amountOffCents || rewardCents);
      html +=
        '<div class="yl-cart-lv-code-row">' +
        '<span class="yl-cart-lv-code-wrap"><code class="yl-cart-lv-code">' +
        esc(applied.code) +
        '</code> <span class="yl-cart-lv-off">(-' +
        esc(offStr) +
        ")</span></span>" +
        '<button type="button" class="yl-cart-lv-rm">' +
        esc(tr("cart.remove", "Remove")) +
        "</button></div>";
    } else {
      if (activeReward && activeReward.code) html += renderApplyRow(activeReward);
      for (var ri = 0; ri < activeRefRewards.length; ri++) {
        html += renderApplyRow(activeRefRewards[ri]);
      }
    }

    if (canRedeem) {
      var redeemLabel = appliedMatchesReward
        ? tr(
            "tpl.cartLoyaltyRedeemAnother",
            { threshold: String(threshold), reward: rewardWhole },
            "Redeem " + threshold + " pts for another " + rewardWhole
          )
        : tr(
            "tpl.cartLoyaltyRedeemBtn",
            { threshold: String(threshold), reward: rewardWhole },
            "Redeem " + threshold + " pts for " + rewardWhole
          );
      html +=
        '<button type="button" class="yl-cart-lv-redeem"' +
        (cache.redeeming ? " disabled" : "") +
        ">" +
        esc(cache.redeeming ? tr("cart.loyaltyRedeeming", "Issuing reward…") : redeemLabel) +
        "</button>";
    } else if (!activeReward && !activeRefRewards.length && !appliedMatchesReward) {
      var toGo = Math.max(0, threshold - bal);
      html +=
        '<div class="yl-cart-loyalty-summary"><span>' +
        esc(
          tr(
            "tpl.cartLoyaltyPointsToGo",
            { points: String(toGo), reward: rewardWhole },
            toGo + " more pts for " + rewardWhole + " off."
          )
        ) +
        '</span> <a class="yl-cart-loyalty-link" href="/orders.html">' +
        esc(tr("loyalty.viewHistory", "View history")) +
        "</a></div>";
    }

    if (cache.error) {
      html += '<p class="yl-cart-lv-err" role="alert">' + esc(cache.error) + "</p>";
    }

    return html + "</div>";
  }

  function bind(footEl, ctx) {
    if (!footEl) return;
    var applyBtns = footEl.querySelectorAll(".yl-cart-lv-apply");
    for (var i = 0; i < applyBtns.length; i++) {
      (function (applyBtn) {
        applyBtn.addEventListener("click", function () {
          var code = applyBtn.getAttribute("data-code") || "";
          var cents = Number(applyBtn.getAttribute("data-cents")) || 500;
          if (!code) return;
          ctx.applyPromoCode({
            valid: true,
            code: code,
            kind: "amount",
            amountOffCents: cents,
            minimumAmountCents: 0,
            firstTimeOnly: false
          });
        });
      })(applyBtns[i]);
    }
    var rmBtn = footEl.querySelector(".yl-cart-lv-rm");
    if (rmBtn) {
      rmBtn.addEventListener("click", function () {
        ctx.removePromo(false);
      });
    }
    var redeemBtn = footEl.querySelector(".yl-cart-lv-redeem");
    if (redeemBtn) {
      redeemBtn.addEventListener("click", function () {
        if (cache.redeeming) return;
        cache.redeeming = true;
        cache.error = "";
        ctx.render();
        var idemKey =
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : "cart-" + Date.now() + "-" + Math.random().toString(36).slice(2, 10);
        ctx
          .redeemLoyaltyPoints({ idempotencyKey: idemKey })
          .then(function (data) {
            cache.redeeming = false;
            if (data && data.loyalty) cache.snapshot = data.loyalty;
            ctx.render();
          })
          .catch(function (err) {
            cache.redeeming = false;
            cache.error =
              (err && err.message) ||
              ctx.tr("cart.loyaltyRedeemFailed", "Could not redeem Alt-Points right now.");
            ctx.render();
          });
      });
    }
  }

  function redeem(opts, ctx) {
    var o = opts && typeof opts === "object" ? opts : {};
    var tok =
      (typeof o.sessionToken === "string" && o.sessionToken.trim()) ||
      (ctx && ctx.sessionToken) ||
      "";
    var hasPointsAuth =
      typeof o.email === "string" &&
      o.email.trim() &&
      typeof o.token === "string" &&
      o.token.trim();
    if (!tok && !hasPointsAuth) {
      return Promise.reject(
        new Error(ctx.tr("cart.loyaltyAuthRequired", "Open your orders link to redeem Alt-Points."))
      );
    }
    var headers = { "Content-Type": "application/json", Accept: "application/json" };
    var payload = {};
    if (tok) headers.Authorization = "Bearer " + tok;
    else {
      payload.email = o.email.trim();
      payload.token = o.token.trim();
    }
    if (typeof o.idempotencyKey === "string" && o.idempotencyKey.trim()) {
      payload.idempotencyKey = o.idempotencyKey.trim();
    }
    if (typeof fetch !== "function") {
      return Promise.reject(
        new Error(ctx.tr("cart.loyaltyRedeemFailed", "Could not redeem Alt-Points right now."))
      );
    }
    return fetch("/api/loyalty/redeem", {
      method: "POST",
      headers: headers,
      body: JSON.stringify(payload)
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            return { ok: res.ok, data: data };
          });
      })
      .then(function (r) {
        if (!r.ok || !r.data || !r.data.ok) {
          throw new Error(
            (r.data && r.data.error) ||
              ctx.tr("cart.loyaltyRedeemFailed", "Could not redeem Alt-Points right now.")
          );
        }
        var promo =
          r.data.promo ||
          (r.data.reward && {
            valid: true,
            code: r.data.reward.code,
            kind: "amount",
            amountOffCents: r.data.reward.amountCents || 500,
            minimumAmountCents: 0,
            firstTimeOnly: false
          });
        if (promo && o.autoApply !== false && typeof ctx.applyPromoCode === "function") {
          ctx.applyPromoCode(promo);
        }
        if (r.data.loyalty) setSnapshot(r.data.loyalty, tok);
        return r.data;
      });
  }

  var api = {
    ensureLoaded: ensureLoaded,
    renderHTML: renderHTML,
    bind: bind,
    redeem: redeem,
    setSnapshot: setSnapshot,
    reset: reset
  };

  root.YL_LOYALTY_DRAWER = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : this);
