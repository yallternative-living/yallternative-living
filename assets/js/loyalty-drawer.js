/* global module */
/** @fileoverview Cart drawer Alt-Points vault, inline sign-in, and redemption. */
(function (root) {
  "use strict";

  // Private state: cache {t:token, s:snapshot, l:loading, r:retrying, f:failed, e:error, d:redeeming}
  // auth {o:open, c:codeStep, b:busy(1=send,2=verify), e:error, m:email, k:code, n:notice}
  let cache = {};
  let auth = {};
  let ep = 0;

  const money = (c, w) =>
    "$" +
    ((c = +c > 0 && +c < 1 / 0 ? (c + 0.5) | 0 : 500),
    w && !(c % 100) ? c / 100 : (c / 100).toFixed(2));
  const promoObj = (code, c) => ({ valid: true, code, amountOffCents: c || 500 });
  const redeemErr = (ctx) =>
    ctx.tr("cart.loyaltyRedeemFailed", "Could not redeem Alt-Points right now.");
  const focusIn = () =>
    typeof document < "u" &&
    setTimeout(() => document.getElementById?.("yl-cart-lv-in")?.focus?.());
  const drawFocus = (ctx) => {
    ctx?.render?.();
    focusIn();
  };
  const S = (v) => "" + (v || "");
  const setSnapshot = (s, tok) => {
    if (s && typeof s === "object") {
      const ar = cache.s?.activeRewards;
      cache.s = !s.activeRewards && ar ? { ...s, activeRewards: ar } : s;
      cache.e = cache.f = "";
    }
    if (tok) cache.t = S(tok);
  };
  const LOAD_ERR = "Could not load Alt-Points right now. Try again.";
  const SENDING = "Sending…";
  const INVALID_CODE = "Invalid or expired code.";
  const trim = (v) => S(v).trim();
  const up = (v) => S(v).toUpperCase();
  const unauth = (r) => r.status === 401 || r.status === 403;
  const postJson = (url, body = {}, tok) =>
    typeof fetch < "u"
      ? fetch(url, {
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
              .catch(() => {})
              .then((data) => ({ ok: r.ok, status: r.status, data }))
          )
          .catch(() => ({}))
      : Promise.resolve({});

  function ensureLoaded(ctx, retry) {
    const tok = ctx?.sessionToken || "";
    if (!tok || (!retry && cache.t === tok && (cache.s || cache.l || cache.f)))
      return Promise.resolve((tok && cache.s) || null);
    cache = { t: tok, l: 1, r: retry };
    const run = ep;
    if (retry) ctx?.render?.();
    return postJson("/api/loyalty-balance", {}, tok).then((r) => {
      if (run !== ep) return null;
      cache.l = cache.r = 0;
      if (r.ok && typeof r.data?.balance === "number") {
        cache.s = r.data;
        cache.e = "";
      } else {
        cache.f = 1;
        if (unauth(r)) return ((cache.e = ""), ctx?.onSession?.(""), null);
        cache.e = r.data?.error || LOAD_ERR;
      }
      ctx?.render?.();
      return cache.s || null;
    });
  }

  function renderHTML(ctx) {
    const { escapeHtml: esc, tr, sessionToken: tok = "" } = ctx;
    const t = (...a) => esc(tr(...a));
    const btn = (cls, txt, ex = "", tp = "button") =>
      `<button type="${tp}" class="yl-cart-lv-${cls}"${ex}>${txt}</button>`;
    if (cache.t && cache.t !== tok) cache = {};
    const snap = tok && cache.t === tok ? cache.s : null;
    const ok = ctx.promosAllowed !== false;
    const al = ok && Array.isArray(ctx.rewards) ? ctx.rewards : [];
    const name = ctx.loyalty?.name || "Alt-Points";
    const rc = snap?.rewardCents || 500;
    const codeRow = (r, isRm) => {
      const ec = esc(r.code);
      const c = (isRm ? r.amountOffCents : r.amountCents) || rc;
      const w = money(c, 1);
      return `<div class="yl-cart-lv-code-row"><span class="yl-cart-lv-code-wrap"><code class="yl-cart-lv-code">${ec}</code> <span class="yl-cart-lv-off">(${
        isRm ? "-" : ""
      }${money(c)})</span></span>${btn(
        isRm ? "rm" : "apply",
        isRm
          ? t("cart.remove", "Remove")
          : t("tpl.cartLoyaltyApplyBtn", { reward: w }, `Apply ${w} reward`),
        ` data-code="${ec}"` + (isRm ? "" : ` data-cents="${+c}"`)
      )}</div>`;
    };
    const earnHr = ctx.earnHtml ? ctx.earnHtml + '<hr class="yl-cart-lv-hr">' : "";
    let body;
    let err;

    if (!snap && (tok || ctx.signInOpen || auth.o || !al.length)) {
      if (tok) {
        if (cache.t === tok && (cache.f || cache.r)) {
          body =
            earnHr + btn("retry", cache.l ? "Loading…" : "Try again", cache.l ? " disabled" : "");
          err = cache.l ? "" : cache.e || LOAD_ERR;
        } else {
          ensureLoaded(ctx);
          return "";
        }
      } else if (ctx.signInOpen || auth.o) {
        const c = auth.c;
        const dis = auth.b ? " disabled" : "";
        body =
          earnHr +
          (c
            ? `<div class="yl-cart-lv-head"><p class="yl-cart-lv-note">${esc(auth.n || "")}</p>${btn("change", "Change", dis)}</div>`
            : '<p class="yl-cart-lv-note">Email for a 6-digit code.</p>') +
          `<form class="yl-cart-lv-form" data-turnstile-action="order_code" novalidate><label class="sr-only" for="yl-cart-lv-in">${c ? "6-digit code" : "Email"}</label><input id="yl-cart-lv-in" class="yl-cart-lv-input${c ? " yl-cart-lv-otp" : ""}" name="${c ? "code" : "email"}" type="${c ? 'text" inputmode="numeric" autocomplete="one-time-code" placeholder="000000' : 'email" autocomplete="email" placeholder="you@example.com'}" value="${esc(auth[c ? "k" : "m"] || "")}" required>${btn("submit", c ? (auth.b === 2 ? "Verifying…" : "Verify & unlock") : auth.b ? SENDING : "Send 6-digit code", dis, "submit")}</form>` +
          (c ? btn("resend", auth.b === 1 ? SENDING : "Resend code", dis) : "");
        err = auth.e;
      } else {
        return "";
      }
    } else {
      const bal = snap && +snap.balance > 0 ? +snap.balance : 0;
      const th = snap?.threshold ?? 100;
      const room = snap && ok && al.length < 5;
      const rwW = money(rc, 1);
      const seen = {};
      al.forEach((r) => (seen[up(r.code)] = 1));
      const extra = room
        ? [...(snap.rewards || []), ...(snap.activeRewards || [])].filter((r) => {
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
          snap
            ? `<span class="yl-cart-lv-bal">${t(
                "tpl.cartLoyaltyAvailable",
                { balance: "" + bal, name },
                `${bal} ${name} available`
              )}</span>`
            : ""
        }</div>` +
        al.map((r) => codeRow(r, 1)).join("") +
        extra.map((r) => codeRow(r, 0)).join("");
      if (room && (snap.canRedeem ?? bal >= th)) {
        body += btn(
          "redeem",
          cache.d
            ? t("cart.loyaltyRedeeming", "Issuing reward…")
            : t(
                al.length ? "tpl.cartLoyaltyRedeemAnother" : "tpl.cartLoyaltyRedeemBtn",
                { threshold: "" + th, reward: rwW },
                `Redeem ${th} pts for ${al.length ? "another " : ""}${rwW}`
              ),
          cache.d ? " disabled" : ""
        );
      } else if (snap && !hasRow) {
        const need = th > bal ? th - bal : 0;
        body += `<div class="yl-cart-loyalty-summary"><span>${t(
          "tpl.cartLoyaltyPointsToGo",
          { points: "" + need, reward: rwW },
          `${need} more pts for ${rwW} off.`
        )}</span> <a class="yl-cart-loyalty-link" href="/orders.html">${t("loyalty.viewHistory", "View history")}</a></div>`;
      }
      if (ok && hasRow)
        body += '<p class="yl-cart-lv-cap">Up to 5 rewards stack with your promo code</p>';
      err = snap ? cache.e : "";
    }

    return `<div class="yl-cart-loyalty-card yl-cart-loyalty-vault"${snap ? "" : ' data-turnstile-action="order_code"'}>${body}${err ? `<p class="yl-cart-lv-err" role="alert">${esc(err)}</p>` : ""}</div>`;
  }

  function submitAuth(isCode, raw, card, ctx) {
    const clean = trim(raw).replace(isCode ? /[\s-]+/g : "", "");
    if (!(isCode ? /^\d{6}$/ : /^[^\s@]+@[^\s@]+\.[^\s@]+$/).test(clean)) {
      auth.e = isCode ? "Enter the 6-digit code." : "Enter a valid email.";
      return drawFocus(ctx);
    }
    if (!isCode) auth.m = clean;
    auth.b = isCode ? 2 : 1;
    auth.e = "";
    const tel = root.YL_TELEMETRY;
    if (isCode) ctx.render();
    else if (card) {
      const q = (s) => card.querySelector?.(".yl-cart-lv-" + s);
      card
        .querySelectorAll?.(".yl-cart-lv-submit,.yl-cart-lv-resend,.yl-cart-lv-change")
        ?.forEach((b) => (b.disabled = true));
      const bb = q(auth.c ? "resend" : "submit");
      if (bb) bb.textContent = SENDING;
      q("err")?.remove?.();
    }
    const run = ep;
    const fail = (msg) => {
      if (!isCode) tel?.resetTurnstile?.(card);
      auth.b = 0;
      auth.e = msg;
      drawFocus(ctx);
    };
    Promise.resolve(!isCode && tel?.waitForTurnstileToken?.(card))
      .then((ts) => {
        if (run !== ep) return;
        if (!isCode) ctx.render();
        return postJson(
          "/api/orders/" + (isCode ? "verify-code" : "request-code"),
          isCode
            ? { email: auth.m, code: clean }
            : { email: clean, ...(ts && { "cf-turnstile-response": ts }) }
        ).then((r) => {
          if (run !== ep) return;
          const d = r.data;
          if (r.ok) {
            if (isCode && d?.sessionToken) {
              const tok = S(d.sessionToken);
              ctx.onSession?.(tok);
              auth = {};
              return ensureLoaded({ ...ctx, sessionToken: tok });
            }
            if (!isCode && d?.ok) {
              auth = { o: 1, c: 1, m: clean, k: "", n: d.message };
              return drawFocus(ctx);
            }
          }
          fail(d?.error || (isCode ? INVALID_CODE : "Could not send code."));
        });
      })
      .catch(
        () => run === ep && fail(isCode ? INVALID_CODE : "Verification failed. Please try again.")
      );
  }

  function bind(footEl, ctx) {
    const card = footEl?.querySelector(".yl-cart-loyalty-vault");
    if (!card) return;
    const on = (ev, fn) => card.addEventListener(ev, fn);
    on("input", (e) => {
      if (e.target?.id === "yl-cart-lv-in") auth[auth.c ? "k" : "m"] = e.target.value;
    });
    on("submit", (e) => {
      e.preventDefault();
      if (!auth.b) submitAuth(auth.c, card.querySelector("#yl-cart-lv-in")?.value, card, ctx);
    });
    on("click", (e) => {
      const b = e.target.closest("button");
      const cl = b?.classList;
      if (!cl) return;
      const is = (k) => cl.contains("yl-cart-lv-" + k);
      if (is("change") && !auth.b) {
        auth = { o: 1, m: auth.m };
        drawFocus(ctx);
      } else if (is("resend") && !auth.b) {
        submitAuth(0, auth.m, card, ctx);
      } else if (is("retry") && !cache.l) {
        ensureLoaded(ctx, 1);
      } else if (is("apply")) {
        const { code, cents } = b.dataset;
        if (code) ctx.applyRw?.(promoObj(code, +cents));
      } else if (is("rm")) {
        ctx.rmRw?.(b.dataset.code || false);
      } else if (is("redeem") && !cache.d) {
        cache.d = 1;
        cache.e = "";
        ctx.render();
        ctx
          .redeemLoyaltyPoints({ idempotencyKey: "cart-" + Date.now() })
          .then((d) => d?.loyalty && setSnapshot(d.loyalty))
          .catch((err) => (cache.e = err?.message || redeemErr(ctx)))
          .finally(() => {
            cache.d = 0;
            ctx.render();
          });
      }
    });
  }

  function redeem(o, ctx) {
    o = o || {};
    const tok = trim(o.sessionToken || ctx?.sessionToken);
    const body = tok ? {} : { email: trim(o.email), token: trim(o.token) };
    if (!tok && !(body.email && body.token))
      return Promise.reject(
        new Error(ctx.tr("cart.loyaltyAuthRequired", "Open your orders link to redeem Alt-Points."))
      );
    const ik = trim(o.idempotencyKey);
    if (ik) body.idempotencyKey = ik;
    return postJson("/api/loyalty/redeem", body, tok).then((r) => {
      const d = r.data;
      if (!r.ok || !d?.ok) {
        if (tok && unauth(r)) {
          cache = {};
          ctx.onSession?.("");
        }
        throw new Error(d?.error || redeemErr(ctx));
      }
      const p = d.promo || (d.reward && promoObj(d.reward.code, d.reward.amountCents));
      if (p && o.autoApply !== false) ctx.applyLoyaltyReward?.(p);
      if (d.loyalty) setSnapshot(d.loyalty, tok);
      return d;
    });
  }

  root.YL_LOYALTY_DRAWER = {
    ensureLoaded,
    redeem,
    openSignIn(ctx) {
      auth.o = 1;
      auth.e = "";
      drawFocus(ctx);
    },
    renderHTML,
    bind,
    setSnapshot,
    reset() {
      ep++;
      cache = {};
      auth = {};
    }
  };
  typeof module < "u" && module.exports && (module.exports = root.YL_LOYALTY_DRAWER);
})(typeof window < "u" ? window : this);
