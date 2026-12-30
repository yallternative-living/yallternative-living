/* global module */
/** @fileoverview Cart drawer Alt-Points vault, inline sign-in, and redemption. */
(function (root) {
  "use strict";

  let cache = {};
  let auth = {};
  let ep = 0;

  const money = (c, w) => {
    const n = +c > 0 && +c < 1 / 0 ? (c + 0.5) | 0 : 500;
    return "$" + (w && n % 100 === 0 ? n / 100 : (n / 100).toFixed(2));
  };
  const promoObj = (code, c) => ({
    valid: true,
    code,
    kind: "amount",
    amountOffCents: c || 500,
    minimumAmountCents: 0,
    firstTimeOnly: false
  });
  const redeemErr = (ctx) =>
    ctx.tr("cart.loyaltyRedeemFailed", "Could not redeem Alt-Points right now.");
  const focusIn = () =>
    typeof document < "u" &&
    setTimeout(() => document.getElementById?.("yl-cart-lv-in")?.focus?.());
  const setSnapshot = (s, tok) => {
    if (s && typeof s === "object") {
      const ar = cache.snapshot?.activeRewards;
      cache.snapshot = !s.activeRewards && ar ? { ...s, activeRewards: ar } : s;
      cache.error = cache.failed = "";
    }
    if (tok) cache.token = "" + tok;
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

  function ensureLoaded(ctx, retry) {
    const tok = ctx?.sessionToken || "";
    if (
      !tok ||
      (!retry && cache.token === tok && (cache.snapshot || cache.loading || cache.failed))
    ) {
      return Promise.resolve(tok ? cache.snapshot || null : null);
    }
    cache = { token: tok, loading: 1, retrying: retry ? 1 : 0 };
    const run = ep;
    if (retry) ctx?.render?.();
    return postJson("/api/loyalty-balance", {}, tok).then((r) => {
      if (run !== ep) return null;
      cache.loading = 0;
      cache.retrying = 0;
      if (r.ok && typeof r.data?.balance === "number") {
        cache.snapshot = r.data;
        cache.error = "";
        ctx?.render?.();
        return r.data;
      }
      cache.failed = tok;
      if (r.status === 401 || r.status === 403) {
        cache.error = "";
        ctx?.onSession?.("");
      } else {
        cache.error = r.data?.error || "Could not load Alt-Points right now. Try again.";
        ctx?.render?.();
      }
      return null;
    });
  }

  function renderHTML(ctx) {
    const { escapeHtml: esc, tr } = ctx;
    const t = (...a) => esc(tr(...a));
    const btn = (cls, txt, ex = "", tp = "button") =>
      `<button type="${tp}" class="yl-cart-lv-${cls}"${ex}>${txt}</button>`;
    const tok = ctx.sessionToken || "";
    if (cache.token && cache.token !== tok) cache = {};
    const snap = tok && cache.token === tok ? cache.snapshot : null;
    let body;
    let err;

    if (!snap) {
      if (tok) {
        if (cache.token === tok && (cache.failed || cache.retrying)) {
          body =
            (ctx.earnHtml ? ctx.earnHtml + '<hr class="yl-cart-lv-hr">' : "") +
            btn(
              "retry",
              cache.loading ? "Loading…" : "Try again",
              cache.loading ? " disabled" : ""
            );
          err = cache.loading
            ? ""
            : cache.error || "Could not load Alt-Points right now. Try again.";
        } else {
          ensureLoaded(ctx);
          return "";
        }
      } else {
        if (!(ctx.signInOpen || auth.step)) return "";
        const c = auth.step === "code";
        const dis = auth.busy ? " disabled" : "";
        body =
          (ctx.earnHtml ? ctx.earnHtml + '<hr class="yl-cart-lv-hr">' : "") +
          (c
            ? `<div class="yl-cart-lv-head"><p class="yl-cart-lv-note">${esc(auth.notice || "")}</p>${btn("change", "Change", dis)}</div>`
            : '<p class="yl-cart-lv-note">Email for a 6-digit code.</p>') +
          `<form class="yl-cart-lv-form" data-turnstile-action="order_code" novalidate><label class="sr-only" for="yl-cart-lv-in">${c ? "6-digit code" : "Email"}</label><input id="yl-cart-lv-in" class="yl-cart-lv-input${c ? " yl-cart-lv-otp" : ""}" name="${c ? "code" : "email"}" type="${c ? 'text" inputmode="numeric" autocomplete="one-time-code" placeholder="000000' : 'email" autocomplete="email" placeholder="you@example.com'}" value="${esc(auth[c ? "code" : "email"] || "")}" required>${btn("submit", c ? (auth.busy === "verify" ? "Verifying…" : "Verify & unlock") : auth.busy ? "Sending…" : "Send 6-digit code", dis, "submit")}</form>` +
          (c ? btn("resend", auth.busy === "send" ? "Sending…" : "Resend code", dis) : "");
        err = auth.error;
      }
    } else {
      const name = ctx.loyalty?.name || "Alt-Points";
      const bal = +snap.balance > 0 ? +snap.balance : 0;
      const {
        threshold = 100,
        rewardCents: rc = 500,
        rewards = [],
        activeRewards: ref = []
      } = snap;
      const ok = ctx.promosAllowed !== false;
      const canRedeem = ok && (snap.canRedeem ?? bal >= threshold);
      const applied = ok ? ctx.appliedPromo : null;
      const matched =
        applied &&
        [...rewards, ...ref].some(
          (r) => r?.code && ("" + r.code).toUpperCase() === ("" + applied.code).toUpperCase()
        );
      const rwW = money(rc, 1);
      const need = threshold > bal ? threshold - bal : 0;
      const codeRow = (code, c, isRm) => {
        const w = money(c, 1);
        return `<div class="yl-cart-lv-code-row"><span class="yl-cart-lv-code-wrap"><code class="yl-cart-lv-code">${esc(
          code
        )}</code> <span class="yl-cart-lv-off">(${isRm ? "-" : ""}${esc(money(c))})</span></span>${
          isRm
            ? btn("rm", t("cart.remove", "Remove"))
            : btn(
                "apply",
                t("tpl.cartLoyaltyApplyBtn", { reward: w }, `Apply ${w} reward`),
                ` data-code="${esc(code)}" data-cents="${+c || rc}"`
              )
        }</div>`;
      };

      body = `<div class="yl-cart-lv-head"><span class="yl-cart-lv-title">${t(
        "tpl.cartLoyaltyRewardsTitle",
        { name },
        `${name} Rewards`
      )}</span><span class="yl-cart-lv-bal">${t(
        "tpl.cartLoyaltyAvailable",
        { balance: "" + bal, name },
        `${bal} ${name} available`
      )}</span></div>`;

      let hasRow = matched;
      if (matched) {
        body += codeRow(applied.code, applied.amountOffCents || rc, 1);
      } else if (ok) {
        for (const r of [rewards[0], ...ref]) {
          if (r?.code) {
            hasRow = 1;
            body += codeRow(r.code, r.amountCents || rc);
          }
        }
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
      } else if (!hasRow) {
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
    auth.busy = isCode ? "verify" : "send";
    auth.error = "";
    const tel = root.YL_TELEMETRY;
    if (isCode) {
      ctx.render();
    } else if (card) {
      card
        .querySelectorAll?.(".yl-cart-lv-submit, .yl-cart-lv-resend, .yl-cart-lv-change")
        ?.forEach((b) => {
          b.disabled = true;
        });
      const busyBtn = card.querySelector?.(
        auth.step === "code" ? ".yl-cart-lv-resend" : ".yl-cart-lv-submit"
      );
      if (busyBtn) busyBtn.textContent = "Sending…";
      card.querySelector?.(".yl-cart-lv-err")?.remove?.();
    }
    const run = ep;
    let tsP;
    try {
      tsP = Promise.resolve(!isCode && tel?.waitForTurnstileToken?.(card));
    } catch (e) {
      tsP = Promise.reject(e);
    }
    tsP
      .then((ts) => {
        if (run !== ep) return;
        if (!isCode) ctx.render();
        return postJson(
          "/api/orders/" + (isCode ? "verify-code" : "request-code"),
          isCode
            ? { email: auth.email, code: clean }
            : { email: clean, ...(ts && { "cf-turnstile-response": ts }) }
        ).then((r) => {
          if (run !== ep) return;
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
          auth.busy = 0;
          auth.error = d?.error || (isCode ? "Invalid or expired code." : "Could not send code.");
          ctx.render();
          focusIn();
        });
      })
      .catch(() => {
        if (run !== ep) return;
        if (!isCode) tel?.resetTurnstile?.(card);
        auth.busy = 0;
        auth.error = isCode ? "Invalid or expired code." : "Verification failed. Please try again.";
        ctx.render();
        focusIn();
      });
  }

  function bind(footEl, ctx) {
    const card = footEl?.querySelector(".yl-cart-loyalty-vault");
    if (!card) return;
    const on = (ev, fn) => card.addEventListener(ev, fn);
    on("input", (e) => {
      if (e.target?.id === "yl-cart-lv-in") {
        auth[auth.step === "code" ? "code" : "email"] = e.target.value;
      }
    });
    on("submit", (e) => {
      e.preventDefault();
      if (!auth.busy)
        submitAuth(auth.step === "code", card.querySelector("#yl-cart-lv-in")?.value, card, ctx);
    });
    on("click", (e) => {
      const b = e.target.closest("button");
      const cl = b?.classList;
      if (!cl) return;
      const is = (k) => cl.contains("yl-cart-lv-" + k);
      if (is("change") && !auth.busy) {
        auth = { step: "email", email: auth.email };
        ctx.render();
        focusIn();
      } else if (is("resend") && !auth.busy) {
        submitAuth(0, auth.email, card, ctx);
      } else if (is("retry") && !cache.loading) {
        ensureLoaded(ctx, 1);
      } else if (is("apply")) {
        const code = b.getAttribute("data-code");
        if (code) ctx.applyPromoCode(promoObj(code, +b.getAttribute("data-cents")));
      } else if (is("rm")) {
        ctx.removePromo(false);
      } else if (is("redeem") && !cache.redeeming) {
        cache.redeeming = 1;
        cache.error = "";
        ctx.render();
        ctx
          .redeemLoyaltyPoints({ idempotencyKey: "cart-" + Date.now() })
          .then((d) => {
            if (d?.loyalty) setSnapshot(d.loyalty);
          })
          .catch((err) => {
            cache.error = err?.message || redeemErr(ctx);
          })
          .finally(() => {
            cache.redeeming = 0;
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
      const d = r.data;
      if (!r.ok || !d?.ok) {
        if (tok && (r.status === 401 || r.status === 403)) {
          cache = {};
          ctx?.onSession?.("");
        }
        throw new Error(d?.error || redeemErr(ctx));
      }
      const promo = d.promo || (d.reward && promoObj(d.reward.code, d.reward.amountCents));
      if (promo && o.autoApply !== false) ctx.applyPromoCode?.(promo);
      if (d.loyalty) setSnapshot(d.loyalty, tok);
      return d;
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
      ep++;
      cache = {};
      auth = {};
    }
  };
  if (typeof module < "u" && module.exports) module.exports = root.YL_LOYALTY_DRAWER;
})(typeof window < "u" ? window : this);
