/* global module */
/** @fileoverview Cart drawer Alt-Points vault, inline sign-in, and redemption. */
(function (root) {
  "use strict";

  let cache = {};
  let auth = {};

  const money = (c, w) => {
    const n = +c > 0 && isFinite(c) ? Math.round(c) : 500;
    return "$" + (w && n % 100 === 0 ? n / 100 : (n / 100).toFixed(2));
  };
  const promoObj = (code, cents) => ({
    valid: true,
    code,
    kind: "amount",
    amountOffCents: cents || 500,
    minimumAmountCents: 0,
    firstTimeOnly: false
  });
  const redeemErr = (ctx) =>
    ctx.tr("cart.loyaltyRedeemFailed", "Could not redeem Alt-Points right now.");
  const focusIn = () =>
    typeof document !== "undefined" &&
    setTimeout(() => document.getElementById?.("yl-cart-lv-in")?.focus?.(), 0);
  const setSnapshot = (snapshot, token) => {
    if (snapshot && typeof snapshot === "object")
      Object.assign(cache, { snapshot, error: "", failed: "" });
    if (token) cache.token = "" + token;
  };

  function postJson(url, body = {}, tok = "") {
    if (typeof fetch !== "function") return Promise.resolve({});
    const headers = { "Content-Type": "application/json" };
    if (tok) headers.Authorization = "Bearer " + tok;
    return fetch(url, { method: "POST", headers, body: JSON.stringify(body) })
      .then((r) =>
        r
          .json()
          .catch(() => null)
          .then((data) => ({ ok: r.ok, status: r.status, data }))
      )
      .catch(() => ({}));
  }

  function ensureLoaded(ctx) {
    const tok = ctx?.sessionToken || "";
    if (!tok) return Promise.resolve(null);
    if (cache.token === tok && (cache.snapshot || cache.loading || cache.failed)) {
      return Promise.resolve(cache.snapshot || null);
    }
    cache = { token: tok, loading: true };
    return postJson("/api/loyalty-balance", {}, tok).then((r) => {
      cache.loading = false;
      if (r.ok && typeof r.data?.balance === "number") {
        cache.snapshot = r.data;
        ctx?.render?.();
        return r.data;
      }
      cache.failed = tok;
      if (r.status === 401 || r.status === 403) ctx?.onSession?.("");
      return null;
    });
  }

  function renderHTML(ctx) {
    const { escapeHtml: esc, tr } = ctx;
    const t = (...a) => esc(tr(...a));
    const btn = (cls, txt, ex = "") =>
      `<button type="button" class="yl-cart-lv-${cls}"${ex}>${txt}</button>`;
    const snap = cache.snapshot;
    let body;
    let err;

    if (!snap) {
      if (ctx.sessionToken) {
        ensureLoaded(ctx);
        return "";
      }
      if (!(ctx.signInOpen || auth.step)) return "";
      const c = auth.step === "code";
      const dis = auth.busy ? " disabled" : "";
      body =
        (ctx.earnHtml ? ctx.earnHtml + '<hr class="yl-cart-lv-hr">' : "") +
        (c
          ? `<div class="yl-cart-lv-head"><p class="yl-cart-lv-note">${esc(auth.notice || "")}</p>${btn("change", "Change")}</div>`
          : '<p class="yl-cart-lv-note">Email for a 6-digit code.</p>') +
        `<form class="yl-cart-lv-form" novalidate><label class="sr-only" for="yl-cart-lv-in">${c ? "6-digit code" : "Email"}</label><input id="yl-cart-lv-in" class="yl-cart-lv-input${c ? " yl-cart-lv-otp" : ""}" type="${c ? 'text" inputmode="numeric" autocomplete="one-time-code" placeholder="000000' : 'email" placeholder="you@example.com'}" value="${esc(auth[c ? "code" : "email"] || "")}" required><button type="submit" class="yl-cart-lv-submit"${dis}>${c ? (auth.busy ? "Verifying…" : "Verify & unlock") : auth.busy ? "Sending…" : "Send 6-digit code"}</button></form>` +
        (c ? btn("resend", "Resend code", dis) : "");
      err = auth.error;
    } else {
      const name = ctx.loyalty?.name || "Alt-Points";
      const bal = Math.max(0, +snap.balance || 0);
      const { threshold = 100, rewardCents: rc = 500, rewards = [] } = snap;
      const ok = ctx.promosAllowed !== false;
      const canRedeem = ok && (snap.canRedeem ?? bal >= threshold);
      const applied = ok ? ctx.appliedPromo : null;
      const matched =
        applied &&
        rewards.some(
          (rw) => rw && String(rw.code).toUpperCase() === String(applied.code).toUpperCase()
        );
      const active = ok && rewards[0]?.code ? rewards[0] : null;
      const rwW = money(rc, 1);
      const row = matched ? applied : active;
      const need = Math.max(0, threshold - bal);

      body = `<div class="yl-cart-lv-head"><span class="yl-cart-lv-title">${t(
        "tpl.cartLoyaltyRewardsTitle",
        { name },
        `${name} Rewards`
      )}</span><span class="yl-cart-lv-bal">${t(
        "tpl.cartLoyaltyAvailable",
        { balance: "" + bal, name },
        `${bal} ${name} available`
      )}</span></div>`;

      if (row) {
        const c = (matched ? applied.amountOffCents : active.amountCents) || rc;
        body += `<div class="yl-cart-lv-code-row"><span class="yl-cart-lv-code-wrap"><code class="yl-cart-lv-code">${esc(
          row.code
        )}</code> <span class="yl-cart-lv-off">(${matched ? "-" : ""}${esc(money(c))})</span></span>${
          matched
            ? btn("rm", t("cart.remove", "Remove"))
            : btn(
                "apply",
                t(
                  "tpl.cartLoyaltyApplyBtn",
                  { reward: money(c, 1) },
                  `Apply ${money(c, 1)} reward`
                ),
                ` data-code="${esc(active.code)}" data-cents="${esc("" + c)}"`
              )
        }</div>`;
      }

      if (canRedeem) {
        body += btn(
          "redeem",
          cache.redeeming
            ? t("cart.loyaltyRedeeming", "Issuing reward…")
            : t(
                matched ? "tpl.cartLoyaltyRedeemAnother" : "tpl.cartLoyaltyRedeemBtn",
                { threshold: "" + threshold, reward: rwW },
                `Redeem ${threshold} pts for ${matched ? "another " : ""}${rwW}`
              ),
          cache.redeeming ? " disabled" : ""
        );
      } else if (!row) {
        body += `<div class="yl-cart-loyalty-summary"><span>${t(
          "tpl.cartLoyaltyPointsToGo",
          { points: "" + need, reward: rwW },
          `${need} more pts for ${rwW} off.`
        )}</span> <a class="yl-cart-loyalty-link" href="/orders.html">${t("loyalty.viewHistory", "View history")}</a></div>`;
      }
      err = cache.error;
    }

    return `<div class="yl-cart-loyalty-card yl-cart-loyalty-vault"${snap ? "" : ' data-turnstile-action="order_code"'}>${body}${err ? `<p class="yl-cart-lv-err" role="alert">${esc(err)}</p>` : ""}</div>`;
  }

  function submitAuth(isCode, raw, card, ctx) {
    const clean = (raw || "").trim().replace(isCode ? /[\s-]+/g : "", "");
    if (!(isCode ? /^\d{6}$/ : /^[^\s@]+@[^\s@]+\.[^\s@]+$/).test(clean)) {
      auth.error = isCode ? "Enter the 6-digit code." : "Enter a valid email.";
      ctx.render();
      return focusIn();
    }
    if (!isCode) auth.email = clean;
    auth.busy = true;
    auth.error = "";
    const tel = root.YL_TELEMETRY;
    (!isCode && tel?.waitForTurnstileToken
      ? tel.waitForTurnstileToken(card)
      : Promise.resolve("")
    ).then((ts) => {
      ctx.render();
      return postJson(
        "/api/orders/" + (isCode ? "verify-code" : "request-code"),
        isCode
          ? { email: auth.email, code: clean }
          : { email: clean, ...(ts && { "cf-turnstile-response": ts }) }
      ).then((r) => {
        const d = r.data;
        if (r.ok && isCode && d?.sessionToken) {
          const tok = "" + d.sessionToken;
          ctx.onSession?.(tok);
          auth = {};
          return ensureLoaded({ ...ctx, sessionToken: tok });
        }
        if (r.ok && !isCode && d?.ok) {
          auth = { step: "code", email: clean, code: "", notice: d.message };
          ctx.render();
          return focusIn();
        }
        if (!isCode) tel?.resetTurnstile?.(card);
        auth.busy = false;
        auth.error = d?.error || (isCode ? "Invalid or expired code." : "Could not send code.");
        ctx.render();
        if (isCode) focusIn();
      });
    });
  }

  function bind(footEl, ctx) {
    const card = footEl?.querySelector(".yl-cart-loyalty-vault");
    if (!card) return;
    const on = (ev, fn) => card.addEventListener(ev, fn);
    on("input", (e) => {
      auth[auth.step === "code" ? "code" : "email"] = e.target.value;
    });
    on("submit", (e) => {
      e.preventDefault();
      if (!auth.busy)
        submitAuth(
          auth.step === "code",
          e.target.querySelector("#yl-cart-lv-in")?.value,
          card,
          ctx
        );
    });
    on("click", (e) => {
      const b = e.target.closest("button");
      const cl = b?.classList;
      if (!cl) return;
      const is = (k) => cl.contains("yl-cart-lv-" + k);
      if (is("change")) {
        auth = { step: "email", email: auth.email };
        ctx.render();
        focusIn();
      } else if (is("resend") && !auth.busy) {
        submitAuth(false, auth.email, card, ctx);
      } else if (is("apply")) {
        const code = b.getAttribute("data-code");
        if (code) ctx.applyPromoCode(promoObj(code, +b.getAttribute("data-cents")));
      } else if (is("rm")) {
        ctx.removePromo(false);
      } else if (is("redeem") && !cache.redeeming) {
        cache.redeeming = true;
        cache.error = "";
        ctx.render();
        ctx
          .redeemLoyaltyPoints({ idempotencyKey: crypto?.randomUUID?.() || "cart-" + Date.now() })
          .then((d) => {
            if (d?.loyalty) cache.snapshot = d.loyalty;
          })
          .catch((err) => {
            cache.error = err?.message || redeemErr(ctx);
          })
          .finally(() => {
            cache.redeeming = false;
            ctx.render();
          });
      }
    });
  }

  function redeem(opts, ctx) {
    const o = opts || {};
    const tok = (o.sessionToken || ctx?.sessionToken || "").trim();
    const payload = tok ? {} : { email: (o.email || "").trim(), token: (o.token || "").trim() };
    if (!tok && !(payload.email && payload.token)) {
      return Promise.reject(
        new Error(ctx.tr("cart.loyaltyAuthRequired", "Open your orders link to redeem Alt-Points."))
      );
    }
    const ik = o.idempotencyKey?.trim();
    if (ik) payload.idempotencyKey = ik;
    return postJson("/api/loyalty/redeem", payload, tok).then((r) => {
      if (!r.ok || !r.data?.ok) throw new Error(r.data?.error || redeemErr(ctx));
      const promo =
        r.data.promo || (r.data.reward && promoObj(r.data.reward.code, r.data.reward.amountCents));
      if (promo && o.autoApply !== false) ctx.applyPromoCode?.(promo);
      if (r.data.loyalty) setSnapshot(r.data.loyalty, tok);
      return r.data;
    });
  }

  root.YL_LOYALTY_DRAWER = {
    ensureLoaded,
    openSignIn(ctx) {
      auth.step = auth.step || "email";
      auth.error = "";
      ctx?.render?.();
      focusIn();
    },
    renderHTML,
    bind,
    redeem,
    setSnapshot,
    reset() {
      cache = {};
      auth = {};
    }
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_LOYALTY_DRAWER;
})(typeof window !== "undefined" ? window : this);
