/**
 * @fileoverview Lazy-loaded checkout payload assembly, session tracking,
 * gift-card balance lookup, Buy-Now context, and Express Checkout orchestration.
 * Loaded on demand by assets/js/cart.js when a shopper initiates Checkout,
 * Buy Now, Express Checkout, or a gift-card balance check.
 */
/* global module, require */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isFn = (v) => typeof v === "function";
  var isStr = (v) => typeof v === "string";
  var isNum = (v) => typeof v === "number";
  var cjsReq = (p) => (typeof module < "u" && module.exports && isFn(require) ? require(p) : null);
  var env = () => (typeof window < "u" ? window : root);
  var getUtils = () => env().YL_UTILS || root.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var tr = (...a) => getUtils().tr(...a);
  var normalizeGiftCardCode = (v) => getUtils().normalizeGiftCardCode(v);

  var CHECKOUT_LOCALES = ["en", "es"];
  var MAX_GIFT_CARDS = 5;
  var MAX_QTY = 99;
  var GIFT_CARD_ID = "yallternative-gift-card";
  var TICKET_ID_PREFIX = "ticket-";
  var PROMO_CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,39}$/;
  var CHECKOUT_TIMEOUT_MS = 20000;

  var shipsNothing = (it) => {
    if (!it) return false;
    var id = String(it.id);
    return id === GIFT_CARD_ID || id.startsWith(TICKET_ID_PREFIX);
  };

  var clampQty = (qty, maxQty) => {
    var n = Math.floor(Number(qty));
    if (!isFinite(n) || n < 1) n = 1;
    var cap = maxQty && Number(maxQty) > 0 ? Math.min(Number(maxQty), MAX_QTY) : MAX_QTY;
    return Math.min(n, cap);
  };

  var normalizeBundleVariants = (raw) => {
    if (!raw || typeof raw !== "object" || isArr(raw)) return null;
    var plain = {};
    var found = 0;
    Object.keys(raw)
      .sort()
      .forEach((pid) => {
        var label = raw[pid];
        if (isStr(pid) && pid.trim() && isStr(label) && label.trim()) {
          plain[pid] = label;
          found = 1;
        }
      });
    return found ? plain : null;
  };

  var normalizePromoCode = (raw) => {
    if (!isStr(raw)) return "";
    var code = raw.replace(/\s+/g, "").toUpperCase();
    return PROMO_CODE_RE.test(code) ? code : "";
  };

  var getStripePublishableKey = () => {
    var w = env();
    var content = w.YL_CONTENT || root.YL_CONTENT || globalThis.YL_CONTENT;
    var key = isStr(content?.site?.stripePublishableKey)
      ? content.site.stripePublishableKey.trim()
      : "";
    return key.startsWith("pk_") && key.length >= 10 ? key : "";
  };

  var checkoutLocale = () => {
    var w = env();
    var raw = null;
    try {
      raw = w.YL_TRANSLATOR?.getCurrentLanguage?.() || null;
    } catch {
      /* ignore */
    }
    if (!raw) {
      try {
        raw = w.localStorage?.getItem("yl-lang") || null;
      } catch {
        /* ignore */
      }
    }
    var code = isStr(raw) ? raw.trim().toLowerCase() : "";
    return CHECKOUT_LOCALES.includes(code) ? code : "en";
  };

  var toCheckoutPayload = (
    items,
    pickupMarket,
    giftCardCodes,
    isGiftOrder,
    giftMessage,
    discountCode,
    giftOptions,
    freeGiftPrefs,
    orderNote,
    loyaltyRewardCodes
  ) => {
    var payload = {
      items: (items || []).map((it) => {
        var o = { id: it.id, qty: it.qty };
        if (it.variantLabel) o.variant = it.variantLabel;
        if (it.id === "custom-box" && isArr(it.boxProductIds)) {
          o.boxProductIds = it.boxProductIds.slice();
        }
        var bundleChoices = normalizeBundleVariants(it.bundleVariants);
        if (bundleChoices) o.bundleVariants = bundleChoices;
        if (it.id === GIFT_CARD_ID) {
          for (var k of ["giftRecipientEmail", "giftSenderName", "giftMessage", "giftDeliverOn"]) {
            if (it[k]) o[k] = it[k];
          }
        }
        return o;
      }),
      exactQuantities: true,
      locale: checkoutLocale()
    };
    var setDual = (camel, snake, val) => {
      payload[camel] = payload[snake] = val;
    };
    if (pickupMarket) setDual("pickupMarket", "pickup_market", pickupMarket);
    var dedupeCodes = (raw, norm, skip) => {
      var out = [];
      for (var v of raw) {
        if (out.length >= MAX_GIFT_CARDS) break;
        var c = norm(v);
        if (c && c !== skip && !out.includes(c)) out.push(c);
      }
      return out;
    };
    var cleanCards = dedupeCodes(
      isArr(giftCardCodes) ? giftCardCodes : isStr(giftCardCodes) ? [giftCardCodes] : [],
      (v) => (isStr(v) ? v.trim().toUpperCase() : "")
    );
    if (cleanCards.length) {
      setDual("giftCardCodes", "gift_card_codes", cleanCards);
      setDual("giftCardCode", "gift_card_code", cleanCards[0]);
    }
    var hasGC = payload.items.some((o) => o?.id === GIFT_CARD_ID);
    var cleanPromo = normalizePromoCode(discountCode);
    if (cleanPromo && !hasGC) setDual("discountCode", "discount_code", cleanPromo);
    if (!hasGC && isArr(loyaltyRewardCodes)) {
      var cleanRewards = dedupeCodes(loyaltyRewardCodes, normalizePromoCode, cleanPromo);
      if (cleanRewards.length) setDual("loyaltyRewardCodes", "loyalty_reward_codes", cleanRewards);
    }
    if (isGiftOrder) {
      setDual("isGiftOrder", "is_gift_order", true);
      if (giftMessage) setDual("giftMessage", "gift_message", String(giftMessage).slice(0, 500));
      var gOpts = giftOptions || {};
      setDual("hidePrices", "hide_prices", gOpts.hidePrices !== false);
      if (gOpts.giftWrap) setDual("giftWrap", "gift_wrap", true);
    }
    var cleanOrderNote = isStr(orderNote) ? orderNote.trim().slice(0, 500) : "";
    if (cleanOrderNote && (items || []).some((it) => it && !shipsNothing(it))) {
      setDual("orderNote", "order_note", cleanOrderNote);
    }
    if (freeGiftPrefs?.optOut) setDual("freeGiftOptOut", "free_gift_opt_out", true);
    else if (freeGiftPrefs?.id) setDual("freeGiftId", "free_gift_id", String(freeGiftPrefs.id));
    return payload;
  };

  var buildBuyNowPayload = (item, opts) => {
    if (!item?.id) return null;
    var o = opts || {};
    var normalized = {
      ...item,
      id: String(item.id),
      qty: clampQty(item.qty || 1, item.maxQty),
      variantLabel: item.variantLabel || item.variant || ""
    };
    var ships = !shipsNothing(normalized);
    var isGC = normalized.id === GIFT_CARD_ID;
    var payload = toCheckoutPayload(
      [normalized],
      ships ? o.pickupMarket || null : null,
      isGC ? null : o.giftCardCodes || null,
      Boolean(ships && o.isGiftOrder),
      o.giftMessage,
      isGC ? null : o.discountCode,
      ships && o.isGiftOrder
        ? { giftWrap: Boolean(o.giftWrap), hidePrices: o.hidePrices !== false }
        : null,
      null,
      null,
      isGC ? null : o.loyaltyRewardCodes
    );
    if (!isGC && isArr(o.priorSessions) && o.priorSessions.length) {
      payload.priorSessions = o.priorSessions.slice();
      if (o.priorSessionTokens && typeof o.priorSessionTokens === "object") {
        payload.priorSessionTokens = o.priorSessionTokens;
      }
    }
    var uiMode = isStr(o.uiMode) ? o.uiMode : getStripePublishableKey() ? "embedded" : "";
    if (uiMode === "embedded") payload.uiMode = "embedded";
    payload.checkoutSource = "buy_now";
    return payload;
  };

  var getCheckoutUtils = () =>
    env().YL_CHECKOUT_UTILS || root.YL_CHECKOUT_UTILS || cjsReq("./checkout-utils.js") || null;
  var loadCheckoutUtils = () => {
    var cu = getCheckoutUtils();
    if (cu) return Promise.resolve(cu);
    var u = getUtils();
    return isFn(u.loadModule)
      ? u.loadModule("checkout-utils", "YL_CHECKOUT_UTILS")
      : Promise.resolve(null);
  };
  var readCheckout = (fn, now, fb) => {
    var cu = getCheckoutUtils();
    return cu && isFn(cu[fn]) ? cu[fn](35 * 60 * 1000, now, env().localStorage) : fb;
  };
  var recentCheckoutSessions = (now) => readCheckout("readCheckoutSessions", now, []);
  var recentCheckoutSessionTokens = (now) => readCheckout("readCheckoutSessionTokens", now, null);
  var rememberCheckoutSession = (data) => {
    var id = data && (data.sessionId || data.paymentIntentId || data.id);
    if (!isStr(id)) {
      var m = /(cs_(?:test|live)_[A-Za-z0-9]+)/.exec((data && data.url) || "");
      id = m ? m[1] : "";
    }
    var cu = getCheckoutUtils();
    if (cu && isFn(cu.rememberCheckoutSession)) {
      cu.rememberCheckoutSession(id, env().localStorage, undefined, data && data.reclaimToken);
    } else {
      loadCheckoutUtils()
        .then((m) =>
          m?.rememberCheckoutSession?.(id, env().localStorage, undefined, data && data.reclaimToken)
        )
        .catch(() => {});
    }
  };

  var postJson = (url, body, timeoutMs) => {
    var fh = env().YL_FETCH_JSON || getUtils().YL_FETCH_JSON || null;
    return fh.fetchWithTimeoutJson(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body)
      },
      timeoutMs
    );
  };

  var serverErrorCopy = (code, params, fallback) => {
    if (!code || !/^[a-z0-9_]+$/.test(code)) return fallback;
    return tr((params ? "tpl.err_" : "cart.err_") + code, params || null, fallback);
  };

  var checkGiftCardBalance = (code) => {
    var clean = normalizeGiftCardCode(code);
    if (!clean) {
      return Promise.reject(
        new Error(tr("cart.giftCardEnterCode", "Please enter a gift card code."))
      );
    }
    var downErr = () =>
      new Error(
        tr(
          "cart.giftCardDown",
          "Gift cards can't be checked right now. Your card is fine; try again in a moment."
        )
      );
    return postJson("/api/gift-card-balance", { code: clean }).then(
      (result) => {
        var data = result.data;
        if (!result.ok) {
          if (result.status === 429) {
            throw new Error(
              tr("cart.giftCardThrottled", "Too many attempts, try again in a minute.")
            );
          }
          if (result.status >= 500 || !result.res) throw downErr();
          throw new Error(
            serverErrorCopy(
              data?.errorCode,
              data?.errorParams,
              data?.error ||
                tr("cart.giftCardNotFoundShort", "Gift card code not found or exhausted.")
            )
          );
        }
        if (!result.isJson || !data || typeof data !== "object") throw downErr();
        data.code = normalizeGiftCardCode(data.code) || clean;
        return data;
      },
      () => {
        throw downErr();
      }
    );
  };

  /** Maps a checkout rejection onto a small, fixed set of reason labels. */
  function checkoutFailureReason(err) {
    if (!err) return "unknown";
    if (err.name === "AbortError") return "timeout";
    if (err.clearGiftCard) return "gift-card";
    if (err.promoReason) return "promo-code";
    if (err.unavailable || err.shortened) return "unavailable";
    var status = err.checkoutStatus;
    if (!isNum(status) || status === 0) return "network";
    if (status >= 500) return "server-error";
    return (
      { 200: "no-session-url", 400: "rejected", 429: "rate-limited" }[status] || "http-" + status
    );
  }

  var trackCheckoutFailed = (ctx, err) => {
    ctx.track("Checkout Failed", { reason: checkoutFailureReason(err) });
  };

  var appliedGcCodes = (s) =>
    s.appliedGiftCards.length ? s.appliedGiftCards.map((card) => card.code) : null;
  var priorSessionIds = () => recentCheckoutSessions().map((e) => e.id);

  var buildCartCheckoutBody = (c, includePickup) => {
    var state = c.state;
    var ships = state.items.some((it) => !shipsNothing(it));
    var fg = ships ? c.freeGiftFor(c.physicalSubtotal(state.items)) : null;
    var fgSel = c.selectedFreeGiftOption(fg);
    var fgPrefs = fg
      ? state.declineFreeGift
        ? { optOut: true }
        : fgSel && { id: fgSel.id }
      : null;
    var body = toCheckoutPayload(
      state.items,
      includePickup && state.isPickup && ships ? state.pickupMarket : null,
      !c.buyingGiftCard() ? appliedGcCodes(state) : null,
      state.isGiftOrder && ships,
      state.giftMessage,
      c.promoCodeToSend(),
      state.isGiftOrder && ships
        ? {
            giftWrap: !!(state.giftWrap && c.giftWrapConfig()),
            hidePrices: state.hidePrices !== false
          }
        : null,
      fgPrefs,
      ships ? state.orderNote : "",
      c.loyaltyRewardCodesToSend?.() || null
    );
    var earlier = priorSessionIds();
    if (earlier.length && state.items.some((it) => it && it.id !== GIFT_CARD_ID)) {
      body.priorSessions = earlier;
      var earlierTokens = recentCheckoutSessionTokens();
      if (earlierTokens) body.priorSessionTokens = earlierTokens;
    }
    return body;
  };

  var buyNowCtx = (c, checkoutItems, settle) => {
    var state = c.state;
    return {
      state,
      settle,
      render: c.render,
      save: c.save,
      lineKey: c.lineKey,
      catalogProduct: c.catalogEntry,
      checkoutItems,
      giftCardConflict: "That gift card balance changed; please re-apply it.",
      promoReasonClass: c.promoReasonClass,
      isFatalPromoReason: c.isFatalPromoReason,
      promoCopy: c.promoCopy,
      restoreCheckoutFocus: () => {
        if (c.isDrawerOpen() && document.activeElement === document.body) {
          c.restoreFooterFocus(".yl-cart-checkout");
        }
      },
      setInFlight: c.setInFlight,
      clearRedirectGuard: c.clearRedirectGuard,
      markRedirecting: c.markRedirecting,
      clearRestore: c.clearRestore,
      startQtyFromAttr: c.startQtyFromAttr,
      buildBuyNowPayload: (item, opts) => {
        var o = opts || {};
        var merged = {
          giftCardCodes: appliedGcCodes(state),
          discountCode: c.promoCodeToSend(),
          loyaltyRewardCodes: c.loyaltyRewardCodesToSend?.() || null,
          priorSessions: priorSessionIds(),
          priorSessionTokens: recentCheckoutSessionTokens(),
          ...o
        };
        if (o.includePickup === false) merged.pickupMarket = null;
        return buildBuyNowPayload(item, merged);
      },
      computeSubtotalCents: (item) => {
        if (!item?.id) return 0;
        var qty = Math.max(1, Number(item.qty) || 1);
        var entry = c.catalogEntry(item.id);
        if (!entry) return Math.round((Number(item.unitPrice) || 0) * 100) * qty;
        var vLbl = item.variantLabel || item.variant || "";
        var vOpt =
          vLbl && isArr(entry.variants?.options)
            ? entry.variants.options.find((opt) => opt?.label === vLbl)
            : null;
        return Math.round(
          c.subtotal([
            {
              id: entry.id,
              price: Number(entry.price) || 0,
              variantLabel: vLbl,
              variantDelta: Number(vOpt?.priceDelta) || 0,
              category: entry.category || "",
              qty
            }
          ]) * 100
        );
      },
      computeNetAmountCents: (item, sub, ship, noPromo) => {
        if (item?.id === GIFT_CARD_ID) return sub + ship;
        var ok = !noPromo && c.siteConf().enablePromoCodes !== false;
        var p =
          ok && state.appliedPromo
            ? Math.round(c.promoDiscountFor(state.appliedPromo, sub / 100) * 100)
            : 0;
        var lr =
          ok && state.appliedLoyaltyRewards?.length
            ? state.appliedLoyaltyRewards.reduce((s, r) => s + (r.amountOffCents || 0), 0)
            : 0;
        var due = Math.max(0, sub - p - lr) + ship;
        var gc = Math.min(due, c.gcBalanceCents());
        if (due - gc > 0 && due - gc < 50) gc = Math.max(0, due - 50);
        return Math.max(0, due - gc);
      },
      getPromoKey: () =>
        (state.appliedPromo
          ? state.appliedPromo.code + ":" + (state.appliedPromo.minimumAmountCents || 0)
          : "") +
        "|" +
        (state.appliedLoyaltyRewards || []).map((r) => r.code).join(",") +
        "|" +
        c.pendingPromo(),
      addItem: c.addItem,
      confirmPromo: (b, r, it, fn) =>
        env().YL_PROMO_BANNER?.showPdpConfirm?.(b, r, {
          ctx: buyNowCtx(c),
          item: it,
          onConfirm: fn
        }),
      resolvePdpPromo: c.resolvePdpPromo,
      rememberCheckoutSession: rememberCheckoutSession,
      getStripePublishableKey: getStripePublishableKey,
      postCheckout: (b) => postJson(c.checkoutUrl, b, CHECKOUT_TIMEOUT_MS),
      loadModule: c.loadModule,
      closeDrawer: c.closeDrawer,
      serverErrorCopy: serverErrorCopy,
      genericCheckoutError: c.genericCheckoutError,
      trackCheckoutFailed: (err) => trackCheckoutFailed(c, err),
      showCheckoutError: c.showCheckoutError,
      announce: c.announce,
      tr: tr,
      track: c.track
    };
  };

  var syncCartExpressCheckout = (c) => {
    var pk = getStripePublishableKey();
    var ex = env().YL_EXPRESS_CHECKOUT;
    ex?.syncPdp?.();
    var state = c.state;
    if (c.invalidGiftDeliver(state.items) || c.invalidGiftRecipient(state.items)) {
      ex?.unmount?.("cart");
      ex?.unmountCart?.();
      return;
    }
    var lastExpressCtx = c.getExpressCtx();
    if (!lastExpressCtx || (!pk && !ex)) return;
    var go = (m) => {
      m.syncCart(
        lastExpressCtx,
        pk,
        c.isDrawerOpen(),
        state,
        c.physicalSubtotal,
        c.freeShipThreshold,
        (inc) => buildCartCheckoutBody(c, inc),
        c.showCheckoutError,
        c.syncDockHeight,
        (items, settle) => buyNowCtx(c, items, settle)
      );
    };
    if (!pk || !c.isDrawerOpen() || Math.round((Number(lastExpressCtx.totalDue) || 0) * 100) < 50) {
      if (ex) go(ex);
      return;
    }
    Promise.all([c.loadModule("express-checkout", "YL_EXPRESS_CHECKOUT"), loadCheckoutUtils()])
      .then((m) => go(m[0]))
      .catch(() => {});
  };

  var loadBuyNow = (c) => c.loadModule("buy-now", "YL_BUY_NOW");

  var initPdpExpressCheckout = (c) => {
    var pk = getStripePublishableKey();
    if (!pk || !document.getElementById?.("pdpExpressCheckout")) {
      return;
    }
    Promise.all([
      c.loadModule("express-checkout", "YL_EXPRESS_CHECKOUT"),
      loadBuyNow(c),
      loadCheckoutUtils()
    ])
      .then((m) => {
        m[0].initPdp(pk, Math.round(c.freeShipThreshold() * 100), m[1], buyNowCtx(c));
      })
      .catch(() => {});
  };

  var checkout = (ctx) => {
    var state = ctx.state;
    if (!state.items.length || ctx.isCheckoutBusy()) return;
    var badDeliv = ctx.invalidGiftDeliver(state.items);
    var badGift = badDeliv || ctx.invalidGiftRecipient(state.items);
    if (badGift) {
      ctx.render();
      ctx.showCheckoutError(badGift.error);
      var badIn = ctx.lineControl(badGift.key, badDeliv ? "deliver-date" : "recipient-email");
      ctx.revealInDrawer(badIn);
      ctx.focusQuietly(badIn);
      return;
    }
    ctx.setCheckoutStarting();
    ctx.clearRedirectGuard();
    ctx.syncCheckoutButton();
    ctx.clearCheckoutError();

    var fail = () => {
      ctx.settleCheckout();
      ctx.render();
      ctx.showCheckoutError(ctx.genericCheckoutError());
    };

    var go = () => {
      var stripePk = getStripePublishableKey();
      var checkoutBody = buildCartCheckoutBody(ctx, true);
      if (stripePk) checkoutBody.uiMode = "embedded";

      ctx.track("Checkout Start", {
        itemCount: ctx.totalCount(state.items),
        subtotalCents: Math.round(ctx.subtotal(state.items) * 100),
        isPickup: !!state.isPickup
      });

      var postPromise = postJson(ctx.checkoutUrl, checkoutBody, CHECKOUT_TIMEOUT_MS);
      postPromise.catch(() => {});

      loadBuyNow(ctx)
        .then((bn) =>
          bn.finishCartCheckout(
            postPromise,
            stripePk,
            buyNowCtx(ctx, checkoutBody.items, ctx.settleCheckout)
          )
        )
        .catch(fail);
    };

    if (getCheckoutUtils()) go();
    else loadCheckoutUtils().then(go, fail);
  };

  var buyNow = (c, itemOrBtn, btnEl) => {
    if (c.isCheckoutBusy()) return Promise.resolve(false);
    var ctx = buyNowCtx(c);
    var w = env();
    if (w.YL_BUY_NOW && getCheckoutUtils()) return w.YL_BUY_NOW.run(itemOrBtn, btnEl, ctx);
    c.setInFlight(true);
    return Promise.all([loadBuyNow(c), loadCheckoutUtils()]).then(
      (m) => {
        c.setInFlight(false);
        return m[0].run(itemOrBtn, btnEl, ctx);
      },
      () => {
        c.setInFlight(false);
        c.showCheckoutError(c.genericCheckoutError());
        return false;
      }
    );
  };

  var openEmbeddedCheckout = (c, clientSecret, fallbackUrl) =>
    loadBuyNow(c)
      .then((bn) => bn.openEmbeddedCheckout(clientSecret, fallbackUrl, buyNowCtx(c)))
      .catch((err) => {
        if (fallbackUrl) return ((env().location = fallbackUrl), { mode: "hosted-fallback" });
        throw err;
      });

  root.YL_CART_CHECKOUT = {
    CHECKOUT_LOCALES,
    checkoutLocale,
    toCheckoutPayload,
    buildBuyNowPayload,
    recentCheckoutSessions,
    recentCheckoutSessionTokens,
    rememberCheckoutSession,
    checkGiftCardBalance,
    serverErrorCopy,
    checkoutFailureReason,
    buildCartCheckoutBody,
    buyNowCtx,
    syncCartExpressCheckout,
    initPdpExpressCheckout,
    checkout,
    buyNow,
    openEmbeddedCheckout
  };

  if (typeof module < "u" && module.exports) {
    module.exports = root.YL_CART_CHECKOUT;
  }
})(typeof window < "u" ? window : globalThis);
