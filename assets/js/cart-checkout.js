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
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;
  var env = () => (typeof window !== "undefined" ? window : root);
  var getUtils = () => env().YL_UTILS || root.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var tr = (...a) => getUtils().tr(...a);
  var normalizeGiftCardCode = (v) => getUtils().normalizeGiftCardCode(v);

  var CHECKOUT_LOCALES = ["en", "es"];
  var MAX_GIFT_CARDS = 5;
  var MAX_QTY = 99;
  var GIFT_CARD_ID = "yallternative-gift-card";
  var TICKET_ID_PREFIX = "ticket-";
  var PROMO_CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,39}$/;
  var GIFT_CARD_BALANCE_URL = "/api/gift-card-balance";
  var GIFT_CARD_THROTTLED = "Too many attempts, try again in a minute.";
  var GIFT_CARD_UNAVAILABLE =
    "Gift cards can't be checked right now. Your card is fine; try again in a moment.";
  var GIFT_CARD_CONFLICT = "That gift card balance changed; please re-apply it.";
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
          if (it.giftRecipientEmail) o.giftRecipientEmail = it.giftRecipientEmail;
          if (it.giftSenderName) o.giftSenderName = it.giftSenderName;
          if (it.giftMessage) o.giftMessage = it.giftMessage;
          if (it.giftDeliverOn) o.giftDeliverOn = it.giftDeliverOn;
        }
        if (String(it.id).startsWith(TICKET_ID_PREFIX)) {
          var am = getAttMod();
          var att = am
            ? am.toPayloadAttendees(it)
            : isArr(it.attendees) &&
              it.attendees.slice(0, Math.max(1, +it.qty || 1)).map((s, i) => {
                var b = !i && s?.useBuyer === true;
                return {
                  seatIndex: i,
                  useBuyer: b,
                  name: b ? "" : String(s?.name || "").trim(),
                  email: b ? "" : String(s?.email || "").trim(),
                  allergies: String(s?.allergies || "").trim()
                };
              });
          if (att?.length) o.attendees = att;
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
    var rawCards = isArr(giftCardCodes)
      ? giftCardCodes
      : isStr(giftCardCodes) && giftCardCodes
        ? [giftCardCodes]
        : [];
    var cleanCards = [];
    for (var rawC of rawCards) {
      if (cleanCards.length >= MAX_GIFT_CARDS) break;
      var cleanC = isStr(rawC) ? rawC.trim().toUpperCase() : "";
      if (cleanC && !cleanCards.includes(cleanC)) cleanCards.push(cleanC);
    }
    if (cleanCards.length) {
      setDual("giftCardCodes", "gift_card_codes", cleanCards);
      setDual("giftCardCode", "gift_card_code", cleanCards[0]);
    }
    var hasGC = payload.items.some((o) => o?.id === GIFT_CARD_ID);
    var cleanPromo = normalizePromoCode(discountCode);
    if (cleanPromo && !hasGC) {
      setDual("discountCode", "discount_code", cleanPromo);
    }
    if (!hasGC && isArr(loyaltyRewardCodes)) {
      var cleanRewards = [];
      for (var rawR of loyaltyRewardCodes) {
        if (cleanRewards.length >= MAX_GIFT_CARDS) break;
        var cleanR = normalizePromoCode(rawR);
        if (cleanR && cleanR !== cleanPromo && !cleanRewards.includes(cleanR)) {
          cleanRewards.push(cleanR);
        }
      }
      if (cleanRewards.length) {
        setDual("loyaltyRewardCodes", "loyalty_reward_codes", cleanRewards);
      }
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
    var payload = toCheckoutPayload(
      [normalized],
      ships ? o.pickupMarket || null : null,
      normalized.id === GIFT_CARD_ID ? null : o.giftCardCodes || null,
      Boolean(ships && o.isGiftOrder),
      o.giftMessage,
      normalized.id === GIFT_CARD_ID ? null : o.discountCode,
      ships && o.isGiftOrder
        ? { giftWrap: Boolean(o.giftWrap), hidePrices: o.hidePrices !== false }
        : null,
      null,
      null,
      normalized.id === GIFT_CARD_ID ? null : o.loyaltyRewardCodes
    );
    if (normalized.id !== GIFT_CARD_ID && isArr(o.priorSessions) && o.priorSessions.length) {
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

  var getAttMod = () =>
    env().YL_CART_ATTENDEES || root.YL_CART_ATTENDEES || cjsReq("./cart-attendees.js");
  var lsOf = () => {
    try {
      return env()?.localStorage || null;
    } catch {
      return null;
    }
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
  var recentCheckoutSessions = (now) =>
    getCheckoutUtils()?.readCheckoutSessions?.(21e5, now, lsOf()) || [];
  var recentCheckoutSessionTokens = (now) =>
    getCheckoutUtils()?.readCheckoutSessionTokens?.(21e5, now, lsOf()) || null;
  var rememberCheckoutSession = (data) => {
    var id =
      data?.sessionId ||
      data?.paymentIntentId ||
      data?.id ||
      /(cs_(?:test|live)_[A-Za-z0-9]+)/.exec(data?.url || "")?.[1] ||
      "";
    var ls = lsOf();
    var cu = getCheckoutUtils();
    cu?.rememberCheckoutSession
      ? cu.rememberCheckoutSession(id, ls, undefined, data?.reclaimToken)
      : loadCheckoutUtils()
          .then((m) => m?.rememberCheckoutSession?.(id, ls, undefined, data?.reclaimToken))
          .catch(() => {});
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
    var downErr = () => new Error(tr("cart.giftCardDown", GIFT_CARD_UNAVAILABLE));
    return postJson(GIFT_CARD_BALANCE_URL, { code: clean }).then(
      (result) => {
        var data = result.data;
        if (!result.ok) {
          if (result.status === 429) {
            throw new Error(tr("cart.giftCardThrottled", GIFT_CARD_THROTTLED));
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
      state.appliedGiftCards.length && !c.buyingGiftCard()
        ? state.appliedGiftCards.map((card) => card.code)
        : null,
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
    var earlier = recentCheckoutSessions().map((e) => e.id);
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
      giftCardConflict: GIFT_CARD_CONFLICT,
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
      stripStoredAttendees: c.stripStoredAttendees,
      clearRestore: c.clearRestore,
      startQtyFromAttr: c.startQtyFromAttr,
      buildBuyNowPayload: (item, opts) => {
        var o = opts || {};
        var merged = {
          giftCardCodes: state.appliedGiftCards.length
            ? state.appliedGiftCards.map((card) => card.code)
            : null,
          discountCode: c.promoCodeToSend(),
          loyaltyRewardCodes: c.loyaltyRewardCodesToSend?.() || null,
          priorSessions: recentCheckoutSessions().map((e) => e.id),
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
        var variantLabel = item.variantLabel || item.variant || "";
        var delta = 0;
        if (variantLabel && isArr(entry.variants?.options)) {
          var vOpt = entry.variants.options.find((opt) => opt && opt.label === variantLabel);
          if (vOpt) delta = Number(vOpt.priceDelta) || 0;
        }
        return Math.round(
          c.subtotal([
            {
              id: entry.id,
              price: Number(entry.price) || 0,
              variantLabel: variantLabel,
              variantDelta: delta,
              category: entry.category || "",
              qty: qty
            }
          ]) * 100
        );
      },
      computeNetAmountCents: (item, sub, ship, noPromo) => {
        if (item?.id === GIFT_CARD_ID) return sub + ship;
        var p =
          !noPromo && c.siteConf().enablePromoCodes !== false && state.appliedPromo
            ? Math.round(c.promoDiscountFor(state.appliedPromo, sub / 100) * 100)
            : 0;
        var pCode = p > 0 && state.appliedPromo ? normalizePromoCode(state.appliedPromo.code) : "";
        var lr =
          !noPromo && c.siteConf().enablePromoCodes !== false && state.appliedLoyaltyRewards?.length
            ? Math.min(
                Math.max(0, sub - p),
                state.appliedLoyaltyRewards.reduce(
                  (s, r) => s + (r.code !== pCode ? r.amountOffCents || 0 : 0),
                  0
                )
              )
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
    var hasTicket = state.items.some((it) => it && String(it.id).startsWith(TICKET_ID_PREFIX));
    if (
      c.invalidGiftDeliver(state.items) ||
      c.invalidGiftRecipient(state.items) ||
      (hasTicket && !getAttMod()) ||
      c.invalidTicketAttendee?.(state.items)
    ) {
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

  var initPdpExpressCheckout = (c) => {
    var pk = getStripePublishableKey();
    if (!pk || !document.getElementById?.("pdpExpressCheckout")) {
      return;
    }
    Promise.all([
      c.loadModule("express-checkout", "YL_EXPRESS_CHECKOUT"),
      c.loadModule("buy-now", "YL_BUY_NOW"),
      loadCheckoutUtils()
    ])
      .then((m) => {
        m[0].initPdp(pk, Math.round(c.freeShipThreshold() * 100), m[1], buyNowCtx(c));
      })
      .catch(() => {});
  };

  var checkout = (ctx) => {
    var state = ctx.state;
    if (!state.items.length) return;
    if (ctx.isCheckoutBusy()) return;
    var badGift = ctx.invalidGiftDeliver(state.items) || ctx.invalidGiftRecipient(state.items);
    if (badGift) {
      ctx.render();
      ctx.showCheckoutError(badGift.error);
      var badAct = ctx.invalidGiftDeliver(state.items) ? "deliver-date" : "recipient-email";
      var badIn = ctx.lineControl(badGift.key, badAct);
      ctx.revealInDrawer(badIn);
      ctx.focusQuietly(badIn);
      return;
    }
    if (ctx.validateTicketAttendees?.()) return;
    ctx.setCheckoutStarting();
    ctx.clearRedirectGuard();
    ctx.syncCheckoutButton();
    ctx.clearCheckoutError();

    var go = () => {
      var stripePk = getStripePublishableKey();
      var checkoutBody = buildCartCheckoutBody(ctx, true);
      if (stripePk) checkoutBody.uiMode = "embedded";

      ctx.track("Checkout Start", {
        itemCount: ctx.totalCount(state.items),
        subtotalCents: Math.round(ctx.subtotal(state.items) * 100),
        isPickup: !!state.isPickup
      });

      var settle = ctx.settleCheckout;
      var postPromise = postJson(ctx.checkoutUrl, checkoutBody, CHECKOUT_TIMEOUT_MS);
      postPromise.catch(() => {});

      var bnCtx = buyNowCtx(ctx, checkoutBody.items, settle);

      ctx
        .loadModule("buy-now", "YL_BUY_NOW")
        .then((bn) => bn.finishCartCheckout(postPromise, stripePk, bnCtx))
        .catch(() => {
          settle();
          ctx.render();
          ctx.showCheckoutError(ctx.genericCheckoutError());
        });
    };

    if (getCheckoutUtils()) go();
    else
      loadCheckoutUtils().then(go, () => {
        ctx.settleCheckout();
        ctx.render();
        ctx.showCheckoutError(ctx.genericCheckoutError());
      });
  };

  var buyNow = (c, itemOrBtn, btnEl) => {
    if (c.isCheckoutBusy()) return Promise.resolve(false);
    var ctx = buyNowCtx(c);
    var w = env();
    if (w.YL_BUY_NOW && getCheckoutUtils()) return w.YL_BUY_NOW.run(itemOrBtn, btnEl, ctx);
    c.setInFlight(true);
    return Promise.all([c.loadModule("buy-now", "YL_BUY_NOW"), loadCheckoutUtils()]).then(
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
    c
      .loadModule("buy-now", "YL_BUY_NOW")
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

  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.YL_CART_CHECKOUT;
  }
})(typeof window !== "undefined" ? window : globalThis);
