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
  const promoObj = (code, c) => ({ valid: true, code, amountOffCents: c || 500 });
  const redeemErr = (ctx) =>
    ctx.tr("cart.loyaltyRedeemFailed", "Could not redeem Alt-Points right now.");
  const focusIn = () =>
    typeof document < "u" &&
    setTimeout(() => document.getElementById?.("yl-cart-lv-in")?.focus?.());
  const drawFocus = (ctx) => {
    ctx.render();
    focusIn();
  };
  const setSnapshot = (s, tok) => {
    if (s && typeof s === "object") {
      const ar = cache.snapshot?.activeRewards;
      cache.snapshot = !s.activeRewards && ar ? { ...s, activeRewards: ar } : s;
      cache.error = cache.failed = "";
    }
    if (tok) cache.token = "" + tok;
  };

  const LOAD_ERR = "Could not load Alt-Points right now. Try again.";
  const SENDING = "Sending…";
  const INVALID_CODE = "Invalid or expired code.";
  const trim = (v) => (v || "").trim();
  const up = (v) => ("" + (v || "")).toUpperCase();
  const unauth = (r) => r.status === 401 || r.status === 403;
  const postJson = (url, body = {}, tok) =>
    typeof fetch !== "function"
      ? Promise.resolve({})
      : fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(tok && { Authorization: "Bearer " + tok })
          },
          body: JSON.stringify(body)
        })
          .then((r) =>
            r
              .json()
              .catch(() => null)
              .then((data) => ({ ok: r.ok, status: r.status, data }))
          )
          .catch(() => ({}));

  function ensureLoaded(ctx, retry) {
    const tok = ctx?.sessionToken || "";
    if (
      !tok ||
      (!retry && cache.token === tok && (cache.snapshot || cache.loading || cache.failed))
    )
      return Promise.resolve(tok ? cache.snapshot || null : null);
    cache = { token: tok, loading: 1, retrying: retry ? 1 : 0 };
    const run = ep;
    if (retry) ctx?.render?.();
    return postJson("/api/loyalty-balance", {}, tok).then((r) => {
      if (run !== ep) return null;
      cache.loading = cache.retrying = 0;
      if (r.ok && typeof r.data?.balance === "number") {
        cache.snapshot = r.data;
        cache.error = "";
      } else {
        cache.failed = tok;
        if (unauth(r)) {
          cache.error = "";
          ctx?.onSession?.("");
          return null;
        }
        cache.error = r.data?.error || LOAD_ERR;
      }
      ctx?.render?.();
      return cache.snapshot || null;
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
    const ok = ctx.promosAllowed !== false;
    const al = ok && Array.isArray(ctx.rewards) ? ctx.rewards : [];
    const name = ctx.loyalty?.name || "Alt-Points";
    const rc = snap?.rewardCents || 500;
    const codeRow = (code, c, isRm) => {
      const ec = esc(code);
      return `<div class="yl-cart-lv-code-row"><span class="yl-cart-lv-code-wrap"><code class="yl-cart-lv-code">${ec}</code> <span class="yl-cart-lv-off">(${
        isRm ? "-" : ""
      }${esc(money(c))})</span></span>${
        isRm
          ? btn("rm", t("cart.remove", "Remove"), ` data-code="${ec}"`)
          : btn(
              "apply",
              t("tpl.cartLoyaltyApplyBtn", { reward: money(c, 1) }, `Apply ${money(c, 1)} reward`),
              ` data-code="${ec}" data-cents="${+c || rc}"`
            )
      }</div>`;
    };
    const cap = '<p class="yl-cart-lv-cap">Up to 5 rewards stack with your promo code</p>';
    const earnHr = ctx.earnHtml ? ctx.earnHtml + '<hr class="yl-cart-lv-hr">' : "";
    let body;
    let err;

    if (!snap && (tok || ctx.signInOpen || auth.step || !al.length)) {
      if (tok) {
        if (cache.token === tok && (cache.failed || cache.retrying)) {
          body =
            earnHr +
            btn(
              "retry",
              cache.loading ? "Loading…" : "Try again",
              cache.loading ? " disabled" : ""
            );
          err = cache.loading ? "" : cache.error || LOAD_ERR;
        } else {
          ensureLoaded(ctx);
          return "";
        }
      } else if (ctx.signInOpen || auth.step) {
        const c = auth.step === "code";
        const dis = auth.busy ? " disabled" : "";
        body =
          earnHr +
          (c
            ? `<div class="yl-cart-lv-head"><p class="yl-cart-lv-note">${esc(auth.notice || "")}</p>${btn("change", "Change", dis)}</div>`
            : '<p class="yl-cart-lv-note">Email for a 6-digit code.</p>') +
          `<form class="yl-cart-lv-form" data-turnstile-action="order_code" novalidate><label class="sr-only" for="yl-cart-lv-in">${c ? "6-digit code" : "Email"}</label><input id="yl-cart-lv-in" class="yl-cart-lv-input${c ? " yl-cart-lv-otp" : ""}" name="${c ? "code" : "email"}" type="${c ? 'text" inputmode="numeric" autocomplete="one-time-code" placeholder="000000' : 'email" autocomplete="email" placeholder="you@example.com'}" value="${esc(auth[c ? "code" : "email"] || "")}" required>${btn("submit", c ? (auth.busy === "verify" ? "Verifying…" : "Verify & unlock") : auth.busy ? SENDING : "Send 6-digit code", dis, "submit")}</form>` +
          (c ? btn("resend", auth.busy === "send" ? SENDING : "Resend code", dis) : "");
        err = auth.error;
      } else {
        return "";
      }
    } else {
      const bal = snap ? Math.max(0, +snap.balance || 0) : null;
      const { threshold = 100, rewards = [], activeRewards: ref = [] } = snap || {};
      const canStack = al.length < 5;
      const rwW = money(rc, 1);
      const seen = {};
      al.forEach((r) => (seen[up(r.code)] = 1));
      const extra =
        snap && ok && canStack
          ? [...rewards, ...ref].filter((r) => {
              const uc = up(r?.code);
              return uc && !seen[uc] && (seen[uc] = 1);
            })
          : [];
      const hasRow = al.length + extra.length;
      body =
        `<div class="yl-cart-lv-head"><span class="yl-cart-lv-title">${t(
          "tpl.cartLoyaltyRewardsTitle",
          { name },
          `${name} Rewards`
        )}</span>${
          bal != null
            ? `<span class="yl-cart-lv-bal">${t(
                "tpl.cartLoyaltyAvailable",
                { balance: "" + bal, name },
                `${bal} ${name} available`
              )}</span>`
            : ""
        }</div>` +
        al.map((r) => codeRow(r.code, r.amountOffCents || rc, 1)).join("") +
        extra.map((r) => codeRow(r.code, r.amountCents || rc)).join("");
      if (snap && ok && canStack && (snap.canRedeem ?? bal >= threshold)) {
        body += btn(
          "redeem",
          cache.redeeming
            ? t("cart.loyaltyRedeeming", "Issuing reward…")
            : t(
                al.length ? "tpl.cartLoyaltyRedeemAnother" : "tpl.cartLoyaltyRedeemBtn",
                { threshold: "" + threshold, reward: rwW },
                `Redeem ${threshold} pts for ${al.length ? "another " : ""}${rwW}`
              ),
          cache.redeeming ? " disabled" : ""
        );
      } else if (snap && !hasRow) {
        const need = Math.max(0, threshold - bal);
        body += `<div class="yl-cart-loyalty-summary"><span>${t(
          "tpl.cartLoyaltyPointsToGo",
          { points: "" + need, reward: rwW },
          `${need} more pts for ${rwW} off.`
        )}</span> <a class="yl-cart-loyalty-link" href="/orders.html">${t("loyalty.viewHistory", "View history")}</a></div>`;
      }
      if (ok && hasRow) body += cap;
      err = snap ? cache.error : "";
    }

    return `<div class="yl-cart-loyalty-card yl-cart-loyalty-vault"${snap ? "" : ' data-turnstile-action="order_code"'}>${body}${err ? `<p class="yl-cart-lv-err" role="alert">${esc(err)}</p>` : ""}</div>`;
  }

  function submitAuth(isCode, raw, card, ctx) {
    const clean = trim(raw).replace(isCode ? /[\s-]+/g : "", "");
    if (!(isCode ? /^\d{6}$/ : /^[^\s@]+@[^\s@]+\.[^\s@]+$/).test(clean)) {
      auth.error = isCode ? "Enter the 6-digit code." : "Enter a valid email.";
      return drawFocus(ctx);
    }
    if (!isCode) auth.email = clean;
    auth.busy = isCode ? "verify" : "send";
    auth.error = "";
    const tel = root.YL_TELEMETRY;
    if (isCode) ctx.render();
    else if (card) {
      const q = (s) => card.querySelector?.(s);
      card
        .querySelectorAll?.(".yl-cart-lv-submit, .yl-cart-lv-resend, .yl-cart-lv-change")
        ?.forEach((b) => (b.disabled = true));
      const bb = q(".yl-cart-lv-" + (auth.step === "code" ? "resend" : "submit"));
      if (bb) bb.textContent = SENDING;
      q(".yl-cart-lv-err")?.remove?.();
    }
    const run = ep;
    const fail = (msg) => {
      if (!isCode) tel?.resetTurnstile?.(card);
      auth.busy = 0;
      auth.error = msg;
      drawFocus(ctx);
    };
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
            return drawFocus(ctx);
          }
          fail(d?.error || (isCode ? INVALID_CODE : "Could not send code."));
        });
      })
      .catch(() => {
        if (run === ep) fail(isCode ? INVALID_CODE : "Verification failed. Please try again.");
      });
  }

  function bind(footEl, ctx) {
    const card = footEl?.querySelector(".yl-cart-loyalty-vault");
    if (!card) return;
    const on = (ev, fn) => card.addEventListener(ev, fn);
    on("input", (e) => {
      if (e.target?.id === "yl-cart-lv-in")
        auth[auth.step === "code" ? "code" : "email"] = e.target.value;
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
      const ga = (k) => b.getAttribute("data-" + k);
      if (is("change") && !auth.busy) {
        auth = { step: "email", email: auth.email };
        drawFocus(ctx);
      } else if (is("resend") && !auth.busy) {
        submitAuth(0, auth.email, card, ctx);
      } else if (is("retry") && !cache.loading) {
        ensureLoaded(ctx, 1);
      } else if (is("apply")) {
        const code = ga("code");
        if (code) ctx.applyRw?.(promoObj(code, +ga("cents")));
      } else if (is("rm")) {
        ctx.rmRw?.(ga("code") || false);
      } else if (is("redeem") && !cache.redeeming) {
        if (!ctx.sessionToken) {
          cache.error = ctx.tr(
            "cart.loyaltyAuthRequired",
            "Open your orders link to redeem Alt-Points."
          );
          ctx.render();
          return;
        }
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
    const tok = trim(o.sessionToken || ctx?.sessionToken);
    const payload = tok ? {} : { email: trim(o.email), token: trim(o.token) };
    if (!tok && !(payload.email && payload.token)) {
      return Promise.reject(
        new Error(ctx.tr("cart.loyaltyAuthRequired", "Open your orders link to redeem Alt-Points."))
      );
    }
    const ik = trim(o.idempotencyKey);
    if (ik) payload.idempotencyKey = ik;
    return postJson("/api/loyalty/redeem", payload, tok).then((r) => {
      const d = r.data;
      if (!r.ok || !d?.ok) {
        if (tok && unauth(r)) {
          cache = {};
          ctx?.onSession?.("");
        }
        throw new Error(d?.error || redeemErr(ctx));
      }
      const promo = d.promo || (d.reward && promoObj(d.reward.code, d.reward.amountCents));
      if (promo && o.autoApply !== false) (ctx.applyRw || ctx.applyPromoCode)?.(promo);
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
