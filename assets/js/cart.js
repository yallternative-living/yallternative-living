/** @fileoverview On-site cart engine & drawer backed by Stripe Checkout (reads data-item-* attrs). */
/* global module, require */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isFn = (v) => typeof v === "function";
  var isStr = (v) => typeof v === "string";
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;
  var siteConf = () => root.YL_CONTENT?.site || {};
  var utils = root.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var {
    DEFAULT_VOLUME_PRICING,
    getVolumePricingRules,
    money,
    deltaForLabel,
    tr,
    MAX_GIFT_CARDS,
    GIFT_CARD_ID,
    TICKET_ID_PREFIX,
    shipsNothing,
    clampQty,
    normalizeBundleVariants,
    normalizePromoCode,
    freeShipThreshold
  } = utils;

  var normalizeGiftCardCode = (code) => {
    var r = String(code ?? "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, ""),
      b = r.slice(4);
    return r.startsWith("YALL") && b
      ? "YALL-" + (b.length === 12 ? b.replace(/.{4}(?=.)/g, "$&-") : b)
      : r;
  };

  var pickupLabelFor = (evt) =>
    evt
      ? (evt.name || "Pop-up Market") +
        " \u2014 " +
        (evt.dateLabel || "") +
        " (" +
        (evt.location || "Landrum, SC") +
        ")"
      : "";

  var serverErrorCopy = (code, params, fb) =>
    code && /^[a-z0-9_]+$/.test(code)
      ? tr((params ? "tpl.err_" : "cart.err_") + code, params || null, fb)
      : fb;

  var getStripePublishableKey = (content) => {
    var c =
      content !== undefined
        ? content
        : (typeof window !== "undefined" && window.YL_CONTENT) ||
          root.YL_CONTENT ||
          globalThis.YL_CONTENT;
    var k = isStr(c?.site?.stripePublishableKey) ? c.site.stripePublishableKey.trim() : "";
    return k.startsWith("pk_") && k.length >= 10 ? k : "";
  };
  var a11y = root.YL_A11y || cjsReq("./modules/a11y-focus-live.js");

  var STORAGE_KEY = "yl-cart-v1";
  var ATT_KEY = "yl-cart-attendees-v1";
  var safeSt = (k) => {
    try {
      return globalThis[k];
    } catch {
      return null;
    }
  };
  var isTkt = (it) => !!it && String(it.id).startsWith(TICKET_ID_PREFIX);
  var CHECKOUT_URL = "/api/checkout"; // Cloudflare Worker route (workers/checkout.js)

  /* Bumping this means the stored cart shape changed; load() migrates
     anything older (see parseStoredCart). */
  var STORAGE_VERSION = 1;

  /* ---------------- Lazy cart-engine bridge (sync in Node CJS) ---------------- */

  var modOf = (g, f) => () => root[g] || cjsReq("./" + f + ".js");
  var getEngineMod = modOf("YL_CART_ENGINE", "cart-engine");
  var getCompMod = modOf("YL_CART_COMPOSITE", "cart-composite");
  var getOpsMod = modOf("YL_CART_OPS", "cart-ops");
  var getCheckoutMod = modOf("YL_CART_CHECKOUT", "cart-checkout");
  var getCoFlowMod = modOf("YL_CART_CHECKOUT_FLOW", "cart-checkout-flow");
  var getPromoMod = modOf("YL_CART_PROMO", "cart-promo");
  var getPickupMod = modOf("YL_CART_PICKUP", "cart-pickup");
  var getRewardsMod = modOf("YL_CART_REWARDS", "cart-rewards");
  var getMilestonesMod = modOf("YL_CART_MILESTONES", "cart-milestones");
  var getAttendeesMod = modOf("YL_CART_ATTENDEES", "cart-attendees");
  var getSubMod = modOf("YL_CART_SUBSCRIBE", "cart-subscribe");
  var getSavedMod = modOf("YL_CART_SAVED", "cart-saved");

  var bundleVariantKey = (bv) => {
    var clean = normalizeBundleVariants(bv);
    return clean
      ? Object.keys(clean)
          .sort()
          .map((pid) => pid + "=" + clean[pid])
          .join(";")
      : "";
  };
  var lineKey = (item) => {
    var eng = getEngineMod();
    if (eng) return eng.lineKey(item);
    if (item.id === GIFT_CARD_ID) return item.id + "|" + (item.lineId || item.variantLabel || "");
    var bk = bundleVariantKey(item.bundleVariants);
    if (item.id === "custom-box") {
      return item.id + "|" + (item.boxProductIds || []).join(",") + (bk ? "|" + bk : "");
    }
    return item.id + "|" + (bk || item.variantLabel || "");
  };

  var totalCount = (items) => (items || []).reduce((n, it) => n + (it ? it.qty || 0 : 0), 0);

  /* assets/js/dispatch.js, shared with the product cards. */
  var dispatch = root.YL_DISPATCH || cjsReq("./dispatch.js") || {};
  var calculateDispatchStatus = dispatch.status;

  /* Shared POST-JSON (backed by YL_FETCH_JSON) and structured Worker error-code
     lookup live in assets/js/storefront-utils.js (destructured from utils above). */

  var SUB_INTERVALS = { "every-30-days": 1, "every-60-days": 1, "every-90-days": 1 };
  var normSubInterval = (v) => (isStr(v) && SUB_INTERVALS[v.trim()] ? v.trim() : "every-30-days");
  var getShippingMilestones = () =>
    getMilestonesMod()?.getShippingMilestones?.() || [
      { threshold: freeShipThreshold(), reward: "Free Tracked Shipping", icon: "truck" }
    ];
  var freeGiftFor = (physSub) => getMilestonesMod()?.freeGiftFor?.(physSub) || null;
  var selectedFreeGiftOption = (fg) =>
    getMilestonesMod()?.selectedFreeGiftOption?.(fg, state.freeGiftId) || null;
  var calculateMilestoneStatus = (physSub, milestones, isPickup) =>
    getMilestonesMod()?.calculateMilestoneStatus?.(physSub, milestones, isPickup) || null;

  var ORDERS_SESSION_KEY = "yl_orders_session_token";
  var ORDERS_SESSION_CHANNEL = "yl_orders_session";
  var ordersSessionChannel = null;
  var stGet = (st, k) => {
    try {
      return safeSt(st)?.getItem?.(k) ?? null;
    } catch {
      return null;
    }
  };
  var stPut = (st, k, v) => {
    try {
      var s = safeSt(st);
      v ? s?.setItem?.(k, v) : s?.removeItem?.(k);
    } catch {
      /* ignore */
    }
  };
  var getOrdersSessionToken = () => stGet("sessionStorage", ORDERS_SESSION_KEY) || "";
  var setOrdersSessionToken = (tok) => stPut("sessionStorage", ORDERS_SESSION_KEY, tok);

  /* The ?cart= parser lives in assets/js/shared-cart.js (loaded on shop.html
     and lazily when ?cart= is present). */
  var sharedMod = () => root.YL_SHARED_CART || cjsReq("./shared-cart.js");
  var parseSharedCartParam = (cartStr, catalog) => {
    var make = sharedMod();
    var eng = getEngineMod();
    return isFn(make) && eng
      ? make({
          GIFT_CARD_ID,
          normalizeBundleVariants,
          bundleVariantMembersFor: eng.bundleVariantMembersFor,
          bundleLinePrice: eng.bundleLinePrice,
          clampQty,
          isUnavailableProduct: eng.isUnavailableProduct,
          resolveBoxChoices: eng.resolveBoxChoices
        })(cartStr, catalog || eng.getCatalog() || {})
      : null;
  };

  var LOYALTY_STORAGE_KEY = "yl_loyalty_points";
  var cleanPts = (v) => {
    var n = parseInt(v, 10);
    return isNaN(n) || n < 0 ? 0 : n;
  };
  var getWalletPoints = () => cleanPts(stGet("localStorage", LOYALTY_STORAGE_KEY));
  var setWalletPoints = (pts) => {
    var clean = cleanPts(pts);
    stPut("localStorage", LOYALTY_STORAGE_KEY, String(clean));
    return clean;
  };

  /* Promo helpers live in lazy assets/js/cart-promo.js. */
  var promoDiscountFor = (promo, sub) => getPromoMod()?.promoDiscountFor?.(promo, sub) ?? 0;

  // Expose the pure helpers to Node for testing without touching the DOM layer.
  if (typeof module !== "undefined" && module.exports) {
    var engMod = getEngineMod() || {};
    var checkoutMod = getCheckoutMod() || {};
    var milestonesMod = getMilestonesMod() || {};
    var opsMod = getOpsMod() || {};
    var promoMod = getPromoMod() || {};
    var pickupMod = getPickupMod() || {};
    var rewardsMod = getRewardsMod() || {};
    module.exports = {
      makeCartLine: engMod.makeCartLine,
      sanitizeStoredItems: engMod.sanitizeStoredItems,
      lineKey: engMod.lineKey,
      normalizeBundleVariants,
      bundleVariantMembersFor: engMod.bundleVariantMembersFor,
      boxChoiceMembers: engMod.boxChoiceMembers,
      resolveBoxChoices: engMod.resolveBoxChoices,
      bundleLinePrice: engMod.bundleLinePrice,
      customBoxLinePrice: engMod.customBoxLinePrice,
      compositeVariantMembersFor: engMod.compositeVariantMembersFor,
      deltaForLabel,
      clampQty,
      startQtyFromAttr: engMod.startQtyFromAttr,
      unitPrice: engMod.unitPrice,
      subtotal: engMod.subtotal,
      physicalSubtotal: engMod.physicalSubtotal,
      totalCount,
      addToList: engMod.addToList,
      changeVariantInList: (items, key, nextLabel, product) =>
        opsMod.changeVariantInList(items, key, nextLabel, product, engMod.compDeps()),
      changeCompositeVariantInList: engMod.changeCompositeVariantInList,
      replaceCustomBoxInList: engMod.replaceCustomBoxInList,
      cartSignature: promoMod.cartSignatureOf,
      setGiftDeliverInList: (items, key, nextDate) =>
        opsMod.setGiftDeliverInList(items, key, nextDate, engMod.compDeps()),
      setGiftRecipientInList: (items, key, nextEmail) =>
        opsMod.setGiftRecipientInList(items, key, nextEmail, engMod.compDeps()),
      invalidGiftDeliver: (items, now) => opsMod.invalidGiftDeliver(items, now, engMod.compDeps()),
      invalidGiftRecipient: (items) => opsMod.invalidGiftRecipient(items, engMod.compDeps()),
      optionCounted: engMod.optionCounted,
      stockOptionKey: engMod.stockOptionKey,
      applyOptionStock: engMod.applyOptionStock,
      toCheckoutPayload: checkoutMod.toCheckoutPayload,
      getStripePublishableKey,
      buildBuyNowPayload: checkoutMod.buildBuyNowPayload,
      checkoutLocale: checkoutMod.checkoutLocale,
      CHECKOUT_LOCALES: checkoutMod.CHECKOUT_LOCALES,
      checkGiftCardBalance: checkoutMod.checkGiftCardBalance,
      normalizeGiftCardCode,
      normalizePromoCode,
      normalizeAppliedPromo: promoMod.normalizeAppliedPromo,
      promoDiscountFor: promoMod.promoDiscountFor,
      promoReasonClass: promoMod.promoReasonClass,
      isFatalPromoReason: promoMod.isFatalPromoReason,
      checkPromoCode: (code, items, giftOpts) =>
        promoMod.checkPromoCode(code, items, giftOpts, getCheckoutMod),
      generateShareCartUrl: (items) =>
        (root.YL_CART_DRAWER || cjsReq("./cart-drawer.js"))?.generateShareCartUrl?.(
          items,
          normalizeBundleVariants
        ) || "",
      parseSharedCartParam,
      getWalletPoints,
      setWalletPoints,
      redeemLoyaltyPoints: (opts) =>
        rewardsMod.redeemLoyaltyPoints(
          opts,
          typeof document === "undefined" ? { getOrdersSessionToken } : drawerCtx()
        ),
      freeShipThreshold,
      getShippingMilestones: milestonesMod.getShippingMilestones,
      calculateMilestoneStatus: milestonesMod.calculateMilestoneStatus,
      freeGiftFor: milestonesMod.freeGiftFor,
      getGiftWrapConfig: engMod.getGiftWrapConfig,
      giftWrapConfig: engMod.giftWrapConfig,
      pickupLabelFor,
      serverErrorCopy,
      pickupOptionText: pickupMod.pickupOptionText,
      pickupDetailFor: pickupMod.pickupDetailFor,
      upcomingPickupEvents: pickupMod.upcomingPickupEvents,
      money,
      getVolumePricingRules,
      itemMatchesRule: engMod.itemMatchesRule,
      ruleQualifyingCount: engMod.ruleQualifyingCount,
      getActiveRuleForItem: engMod.getActiveRuleForItem,
      DEFAULT_VOLUME_PRICING,
      calculateDispatchStatus,
      getPostalHolidays: dispatch.getPostalHolidays,
      isDispatchBusinessDay: dispatch.isBusinessDay
    };
  }

  // Everything below needs a browser; bail cleanly under Node (tests).
  var calendarUpcoming = () => (isArr(root.YL_EVENTS?.upcoming) ? root.YL_EVENTS.upcoming : null);

  if (typeof document === "undefined") return;

  /* ---------------- State + persistence ---------------- */

  var defaultState = () => {
    return {
      items: [],
      appliedGiftCards: [],
      giftCardOpen: false,
      giftCardError: "",
      giftCardLoading: false,
      appliedPromo: null,
      appliedLoyaltyRewards: [],
      promoOpen: false,
      promoError: "",
      promoLoading: false,
      promoDraft: "",
      giftCardDraft: "",
      upsellSlots: [],
      upsellHold: null,
      isGiftOrder: false,
      giftMessage: "",
      giftWrap: false,
      hidePrices: true,
      orderNote: "",
      orderNoteOpen: false,
      isPickup: false,
      pickupMarket: "",
      subscribeInterval: "every-30-days",
      freeGiftId: "",
      declineFreeGift: false,
      loyaltySignInOpen: false,
      loyaltyLoading: false,
      loyaltyLoadError: "",
      optionsOpen: null,
      storageNotice: "",
      recoveryNotice: null,
      shareCartNotice: ""
    };
  };
  var state = defaultState();

  var GC_STORAGE_KEY = "yl_applied_gift_card";
  var PROMO_STORAGE_KEY = "yl_applied_promo";
  var LOYALTY_REWARDS_STORAGE_KEY = "yl_applied_loyalty_rewards";
  var PENDING_PROMO_KEY = "yl_pending_welcome_promo";
  var pendingPromoMem = "";
  var HIDE_PRICES_KEY = "yl_hide_prices";
  var BOOL_KEYS = [
    ["isGiftOrder", "yl_is_gift_order"],
    ["giftWrap", "yl_gift_wrap"],
    ["isPickup", "yl_cart_is_pickup"],
    ["declineFreeGift", "yl_decline_free_gift"]
  ];
  var STR_KEYS = [
    ["giftMessage", "yl_gift_message"],
    ["orderNote", "yl_order_note"],
    ["pickupMarket", "yl_cart_pickup_market"],
    ["freeGiftId", "yl_free_gift_id"]
  ];

  /* Every key load() reads. A `storage` event on any of them means another
     tab changed something this drawer renders. */
  var SYNCED_KEYS = [
    STORAGE_KEY,
    GC_STORAGE_KEY,
    PROMO_STORAGE_KEY,
    LOYALTY_REWARDS_STORAGE_KEY,
    HIDE_PRICES_KEY
  ].concat(
    BOOL_KEYS.map((x) => x[1]),
    STR_KEYS.map((x) => x[1])
  );

  /* Pickup market formatting, resolution, and event loading live in lazy assets/js/cart-pickup.js. */
  var pickupOptionText = (evt) => getPickupMod()?.pickupOptionText?.(evt) || "";
  var pickupDetailFor = (evt) =>
    getPickupMod()?.pickupDetailFor?.(evt) || { when: "", where: "", cutoff: "" };
  var upcomingPickupEvents = (nowMs) => getPickupMod()?.upcomingPickupEvents?.(nowMs) || [];
  var validatePickupState = () => getPickupMod()?.validatePickupState?.(state);
  var ensureEventsLoaded = () => {
    var m = getPickupMod();
    if (m) return m.ensureEventsLoaded(state, loadModule);
    var evP = !calendarUpcoming()
      ? loadModule("events-data", "YL_EVENTS", { v: "2.0", script: 1 }).catch(() => null)
      : Promise.resolve(root.YL_EVENTS);
    var timeP = !isFn(root.YL_EVENT_TIME_UTILS?.isPickupCutoffPassed)
      ? loadModule("event-time-utils", "YL_EVENT_TIME_UTILS", { v: "2.0", script: 1 }).catch(
          () => null
        )
      : null;
    return Promise.all([loadPickup().catch(() => null), evP, timeP]).then(([pm, ev]) => {
      if (pm && ev) pm.validatePickupState(state);
      return ev;
    });
  };

  /* Cart storage was a bare JSON array, which left no room to say anything
     about the payload -- including which version wrote it. It is now
     {version, items}; a bare array is still read (and rewritten on the next
     save) so a returning shopper never loses the cart they left. */

  /* Stored-cart sanitization & stock refresh live in lazy assets/js/cart-engine.js. */
  var refreshStock = () => {
    if (!state.items.length) return;
    var eng = getEngineMod();
    if (eng) return eng.refreshStock(engineCtx());
    loadEngine()
      .then((m) => m && state.items.length && m.refreshStock(engineCtx()))
      .catch(() => {});
  };

  var lsGet = (k) => stGet("localStorage", k);
  var lsPut = (k, v) => stPut("localStorage", k, v);

  var hydrateAttendees = (items) => {
    try {
      var ad = JSON.parse(stGet("sessionStorage", ATT_KEY) || "null");
      if (ad)
        items.forEach((it) => {
          if (isTkt(it) && !it.attendees && isArr(ad[lineKey(it)])) it.attendees = ad[lineKey(it)];
        });
    } catch {
      /* ignore */
    }
  };

  var enforceCartInvariants = () => {
    if (state.items.some((it) => it && String(it.id) === GIFT_CARD_ID)) {
      state.items.forEach((it) => it && delete it.subscribe);
    }
    if (state.items.some((it) => it?.subscribe === true) && state.isPickup) {
      state.isPickup = false;
      state.pickupMarket = "";
    }
  };

  var load = () => {
    cartGen++;
    pendingAdds = [];
    rollbackSnap = null;
    var dropped = 0;
    state.loadNotice = "";
    var readJsonKey = (k, norm, fb) => {
      try {
        var raw = lsGet(k);
        return norm(raw ? JSON.parse(raw) : null);
      } catch {
        return fb;
      }
    };
    try {
      var parsedCart = JSON.parse(lsGet(STORAGE_KEY) || "[]");
      state.subscribeInterval = normSubInterval(parsedCart?.subscribeInterval);
      var rawItems = isArr(parsedCart)
        ? parsedCart
        : isArr(parsedCart?.items)
          ? parsedCart.items
          : [];
      if (!rawItems.length) {
        state.items = [];
      } else {
        var eng = getEngineMod();
        if (eng) {
          var cleaned = eng.recheckLines(rawItems);
          hydrateAttendees(cleaned.items);
          state.items = cleaned.items;
          dropped = cleaned.dropped;
          state.loadNotice = cleaned.notice;
        } else {
          hydrateAttendees(rawItems);
          state.items = rawItems;
          loadEngine()
            .then((m) => {
              if (!m || !state.items.length) return;
              var out = m.recheckLines(state.items);
              hydrateAttendees(out.items);
              state.items = out.items;
              enforceCartInvariants();
              if (out.dropped > 0 || out.notice) save();
              if (out.notice) {
                state.storageNotice = out.notice;
                announce(out.notice);
              }
              updateBadges();
              if (isDrawerOpen()) render();
            })
            .catch(() => {});
        }
      }
    } catch {
      state.items = [];
    }
    var rawArr = (v) => (isArr(v) ? v : v ? [v] : []);
    state.appliedGiftCards = readJsonKey(
      GC_STORAGE_KEY,
      (raw) => (getRewardsMod() ? getRewardsMod().normalizeGiftCards(raw) : rawArr(raw)),
      []
    );
    state.appliedPromo = readJsonKey(
      PROMO_STORAGE_KEY,
      (raw) =>
        getPromoMod()
          ? getPromoMod().normalizeAppliedPromo(raw)
          : raw && typeof raw === "object" && raw.valid !== false && normalizePromoCode(raw.code)
            ? raw
            : null,
      null
    );
    state.appliedLoyaltyRewards = readJsonKey(
      LOYALTY_REWARDS_STORAGE_KEY,
      (raw) => (getRewardsMod() ? getRewardsMod().normalizeLoyaltyRewards(raw) : rawArr(raw)),
      []
    );
    BOOL_KEYS.forEach(([f, k]) => {
      state[f] = lsGet(k) === "true";
    });
    STR_KEYS.forEach(([f, k]) => {
      state[f] = lsGet(k) || "";
    });
    state.hidePrices = lsGet(HIDE_PRICES_KEY) !== "false";
    enforceCartInvariants();
    if (state.isPickup || state.pickupMarket) validatePickupState();
    if (dropped > 0 || state.loadNotice) save();
  };

  var isQuotaError = (err) =>
    !!err &&
    (err.name === "QuotaExceededError" ||
      err.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
      err.code === 22 ||
      err.code === 1014);

  var save = () => {
    try {
      var ad = {},
        hasAd = 0,
        persisted = state.items.map((it) => {
          if (!it?.attendees) return it;
          if (isTkt(it)) ((ad[lineKey(it)] = it.attendees), (hasAd = 1));
          var c = { ...it };
          delete c.attendees;
          return c;
        });
      stPut("sessionStorage", ATT_KEY, hasAd ? JSON.stringify(ad) : "");
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          version: STORAGE_VERSION,
          items: persisted,
          subscribeInterval: normSubInterval(state.subscribeInterval)
        })
      );
      state.storageNotice = "";
      state.recoveryNotice = null;
    } catch (err) {
      if (isQuotaError(err)) {
        state.storageNotice = "Cart saved for this visit only — this device's storage is full.";
      }
    }
    lsPut(
      GC_STORAGE_KEY,
      state.appliedGiftCards.length ? JSON.stringify(state.appliedGiftCards) : ""
    );
    lsPut(PROMO_STORAGE_KEY, state.appliedPromo ? JSON.stringify(state.appliedPromo) : "");
    lsPut(
      LOYALTY_REWARDS_STORAGE_KEY,
      state.appliedLoyaltyRewards.length ? JSON.stringify(state.appliedLoyaltyRewards) : ""
    );
    lsPut(HIDE_PRICES_KEY, state.hidePrices ? "" : "false");
    BOOL_KEYS.forEach(([f, k]) => lsPut(k, state[f] ? "true" : ""));
    STR_KEYS.forEach(([f, k]) =>
      lsPut(k, f === "pickupMarket" ? (state.isPickup && state[f] ? state[f] : "") : state[f] || "")
    );
  };

  // Unique-enough id for a single gift-card line (see lineKey() above) --
  // must be cryptographically secure to prevent ID guessing or collisions.
  var newLineId = () => {
    var c = root.crypto;
    try {
      if (isFn(c?.randomUUID)) return c.randomUUID();
      if (isFn(c?.getRandomValues)) {
        return Array.from(c.getRandomValues(new Uint32Array(4)), (n) =>
          n.toString(16).padStart(8, "0")
        ).join("");
      }
    } catch {
      /* fall through */
    }
    throw new Error("Secure random number generation is not supported by this browser.");
  };

  /* ---------------- Lazy Drawer UI bridge ---------------- */

  var liveEl = null;
  var ensureLiveEl = () => {
    if (!liveEl) {
      liveEl =
        a11y?.ensureLiveRegion?.({ tagName: "div", className: "sr-only", atomic: false }) || null;
    }
    return liveEl;
  };
  var hasA11yModal = () => !!(root.YL_A11yModal || cjsReq("./modules/a11y-modal.js"));
  var ensureA11yModal = () => loadModule("modules/a11y-modal", "YL_A11yModal").catch(() => null);
  var flashAdded = (b) => {
    var target = b || (typeof document !== "undefined" ? document.activeElement : null);
    if (hasA11yModal()) return a11y?.flashInlineConfirm?.(target);
    ensureA11yModal().then((m) => {
      if (m) a11y?.flashInlineConfirm?.(target);
    });
    return false;
  };

  var drawerCtrl = null;
  var pendingOpenId = 0;
  var applyLoyaltySession = (tok, broadcast) => {
    setOrdersSessionToken(tok);
    state.loyaltySignInOpen = false;
    state.loyaltyLoading = false;
    state.loyaltyLoadError = "";
    if (!tok) root.YL_LOYALTY_DRAWER?.reset?.();
    if (broadcast) {
      try {
        ordersSessionChannel?.postMessage(
          tok ? { type: "session", token: tok } : { type: "clear" }
        );
      } catch {
        /* ignore */
      }
      if (!tok) render();
    } else {
      render();
    }
  };
  var onLoyaltySession = (tok) => applyLoyaltySession(tok, 1);
  var trackPromoRejected = (reason) => callPromo((p) => p.trackPromoRejected(reason));
  var engineCtx = () => ({
    state,
    save,
    render,
    updateBadges,
    announce,
    announceAdded,
    showNotice,
    flashAdded,
    openDrawer,
    isDrawerOpen,
    buyingGiftCard,
    applyPendingPromo,
    normSubInterval,
    newLineId,
    isCheckoutInFlight: () => !!getCoFlow()?.isInFlight?.(),
    ensureCompositeLoaded,
    getCompMod,
    getOpsMod,
    cartTotals
  });
  var drawerCtx = () => {
    var eng = getEngineMod();
    var c = Object.assign(eng ? eng.compDeps() : { lineKey, clampQty, normalizeBundleVariants }, {
      state,
      checkoutUrl: CHECKOUT_URL,
      save,
      render,
      updateBadges,
      announce,
      announceAdded,
      showNotice,
      ensureLiveEl,
      addToList: (...a) => getEngineMod()?.addToList(...a),
      addItem,
      makeCartLine: (...a) => getEngineMod()?.makeCartLine(...a),
      lineQty,
      noteStockCap: (line, asked, before) =>
        getEngineMod()?.noteStockCap(line, asked, before, engineCtx()) || false,
      unitPrice: (...a) => getEngineMod()?.unitPrice(...a) ?? 0,
      subtotal: (...a) => getEngineMod()?.subtotal(...a) ?? 0,
      physicalSubtotal: (...a) => getEngineMod()?.physicalSubtotal(...a) ?? 0,
      gcBalanceCents,
      cartTotals,
      optionCounted: (...a) => !!getEngineMod()?.optionCounted(...a),
      shipsNothing,
      getCompMod,
      getSubMod,
      loadCheckout,
      toggleSubscribe,
      setSubscribeInterval,
      normSubInterval,
      ensureCompositeLoaded,
      ensureAttendeesLoaded,
      ensureEventsLoaded,
      changeCompositeVariantInList: (...a) => getEngineMod()?.changeCompositeVariantInList(...a),
      normalizePromoCode,
      promoDiscountFor,
      resolvePdpPromo,
      getShippingMilestones,
      calculateMilestoneStatus,
      freeGiftFor,
      selectedFreeGiftOption,
      giftWrapConfig: () => getEngineMod()?.giftWrapConfig?.() || null,
      getActiveRuleForItem: (...a) => getEngineMod()?.getActiveRuleForItem(...a) || null,
      itemMatchesRule: (...a) => getEngineMod()?.itemMatchesRule(...a) || false,
      ruleQualifyingCount: (...a) => getEngineMod()?.ruleQualifyingCount(...a) || 0,
      calculateDispatchStatus,
      upcomingPickupEvents,
      pickupLabelFor,
      pickupOptionText,
      pickupDetailFor,
      buyingGiftCard,
      pendingPromo,
      runPromo,
      syncPromoBanner,
      schedulePromoRevalidate,
      applyPendingPromo,
      checkAndApplyPromoCode,
      applyPromoCode,
      removePromo,
      applyLoyaltyReward,
      removeLoyaltyReward,
      applyGiftCard,
      checkGiftCardBalance,
      serverErrorCopy,
      trackPromoRejected,
      ticketRoster: (drawer, it, key, idx, esc) =>
        getAttendeesMod()?.roster?.(drawer, it, key, idx, esc, state, attH) || "",
      ticketFooterNote: () => getAttendeesMod()?.footerNoteHtml?.(state.items) || "",
      clearCheckoutError,
      restoreFooterFocus,
      lineControl,
      revealInDrawer,
      syncDockHeight,
      closeDrawer,
      getDrawer,
      getDrawerCtrl: () => drawerCtrl,
      getExpressCtx: () => expressCtx,
      drawerCtx: () => drawerCtx(),
      checkout,
      checkoutButtonLabel,
      syncCheckoutButton,
      isCheckoutBusy: () => !!getCoFlow()?.isBusy?.(),
      syncCartExpressCheckout,
      setExpressCtx: (ctx) => {
        expressCtx = ctx;
      },
      setExpressTotalDue: (val) => {
        if (expressCtx) expressCtx.totalDue = val;
      },
      track,
      totalCount,
      loadModule,
      getOrdersSessionToken,
      onLoyaltySession,
      redeemLoyaltyPoints
    });
    return Object.assign(c, getOpsMod()?.create?.(c));
  };
  var bindDrawer = (mod) => {
    if (!drawerCtrl && mod && isFn(mod.create)) drawerCtrl = mod.create(drawerCtx());
    return drawerCtrl;
  };
  var getDrawer = () => {
    if (!getEngineMod() || !getRewardsMod()) return null;
    if (drawerCtrl) return drawerCtrl;
    var mod = root.YL_CART_DRAWER || cjsReq("./cart-drawer.js");
    var da = root.YL_A11yDrawer || cjsReq("./modules/a11y-drawer.js");
    return mod && da && getOpsMod() ? bindDrawer(mod) : null;
  };
  var ensureLazy = (need, cur, path, key) =>
    !need || cur
      ? Promise.resolve(cur)
      : loadModule(path, key)
          .then((m) => (m && drawerCtrl && render(), m))
          .catch(() => null);
  var ensureMilestonesLoaded = () =>
    ensureLazy(1, getMilestonesMod(), "cart-milestones", "YL_CART_MILESTONES");
  var ensureSavedLoaded = () => ensureLazy(1, getSavedMod(), "cart-saved", "YL_CART_SAVED");
  var ensureSubscribeLoaded = () =>
    ensureLazy(1, getSubMod(), "cart-subscribe", "YL_CART_SUBSCRIBE");
  var hasCompositeItem = () => {
    var eng = getEngineMod();
    return state.items.some(
      (it) =>
        it?.id === "custom-box" ||
        String(it?.id || "").startsWith("bundle-") ||
        (eng && !eng.catalogEntry(it?.id) && eng.catalogBundle(it?.id))
    );
  };
  var ensureCompositeLoaded = () =>
    ensureLazy(hasCompositeItem(), getCompMod(), "cart-composite", "YL_CART_COMPOSITE");
  var ensureAttendeesLoaded = () =>
    ensureLazy(state.items.some(isTkt), getAttendeesMod(), "cart-attendees", "YL_CART_ATTENDEES");
  var ensureProductsDataLoaded = () =>
    root.YL_PRODUCTS
      ? Promise.resolve(root.YL_PRODUCTS)
      : (isFn(utils.ensureProductsDataLoaded)
          ? utils.ensureProductsDataLoaded()
          : utils.loadModule("products-data", "YL_PRODUCTS", { v: "2.0", script: 1 })
        ).catch(() => null);
  var ensureProductDetailsLoaded = () =>
    root.YL_PRODUCT_DETAILS
      ? Promise.resolve(root.YL_PRODUCT_DETAILS)
      : loadModule("products-details-data", "YL_PRODUCT_DETAILS", { v: "2.0", script: 1 })
          .then((d) => {
            if (d && drawerCtrl && isDrawerOpen()) {
              if (!Object.keys(state.upsellHold || {}).length) state.upsellSlots = [];
              render();
            }
            return d;
          })
          .catch(() => null);
  var warmDrawerDeps = () => {
    ensureMilestonesLoaded();
    ensureCompositeLoaded();
    ensureAttendeesLoaded();
    ensureSavedLoaded();
    ensureSubscribeLoaded();
    ensureProductDetailsLoaded();
  };
  var loadCartDrawer = () => {
    var existing = getDrawer();
    if (existing) {
      warmDrawerDeps();
      var deps = [];
      if (!root.YL_PRODUCTS) deps.push(ensureProductsDataLoaded());
      if (!calendarUpcoming()) deps.push(ensureEventsLoaded());
      return deps.length ? Promise.all(deps).then(() => existing) : Promise.resolve(existing);
    }
    var hasComp = hasCompositeItem();
    var bgLoad = (p, k, guard) =>
      loadModule(p, k)
        .then((m) => (m && (!guard || guard()) && isDrawerOpen() && render(), m))
        .catch(() => null);
    var ready = Promise.all([
      loadModule("cart-drawer", "YL_CART_DRAWER"),
      loadModule("modules/a11y-drawer", "YL_A11yDrawer"),
      ensureA11yModal(),
      loadModule("cart-ops", "YL_CART_OPS"),
      ensureEngineLoaded(),
      loadModule("cart-milestones", "YL_CART_MILESTONES").catch(() => null),
      hasComp ? bgLoad("cart-composite", "YL_CART_COMPOSITE", () => false) : Promise.resolve(null),
      ensureAttendeesLoaded(),
      ensureEventsLoaded(),
      ensureProductsDataLoaded(),
      loadRewards(),
      state.appliedPromo ? ensurePromoLoaded() : Promise.resolve(null)
    ]).then((mods) => bindDrawer(mods[0]));
    if (!hasComp) bgLoad("cart-composite", "YL_CART_COMPOSITE", () => true);
    ensureSavedLoaded();
    ensureSubscribeLoaded();
    ensureProductDetailsLoaded();
    return ready;
  };
  var isDrawerOpen = () => !!(drawerCtrl && drawerCtrl.isOpen());
  var focusQuietly = (el) => !!a11y?.focusQuietly?.(el);
  var restoreFooterFocus = (sel) => !!drawerCtrl?.restoreFooterFocus?.(sel);
  var lineControl = (key, action) => drawerCtrl?.lineControl?.(key, action) || null;
  var revealInDrawer = (el) => a11y?.scrollIntoViewRespectingMotion?.(el);
  var syncDockHeight = () => drawerCtrl?.syncDockHeight?.();
  var showCartLoadError = (msg) => {
    announce(msg);
    utils.showLazyLoadAlert?.(msg);
  };
  var openDrawer = (opener) => {
    var dm = getDrawer();
    if (dm) {
      warmDrawerDeps();
      return dm.openDrawer(opener);
    }
    var capturedOpener =
      a11y?.pickOpener?.(opener, null) ||
      (opener && typeof opener.focus === "function" ? opener : null) ||
      (typeof document !== "undefined" ? document.activeElement : null);
    var openId = ++pendingOpenId;
    loadCartDrawer().then(
      (d) => {
        if (!d || openId !== pendingOpenId) return;
        var h = a11y?.handoffModalDialog?.(null);
        if (h?.blocked) {
          updateBadges();
          syncPromoBanner();
          if (state.items.length) root.YL_REFRESH_STOCK?.();
          return;
        }
        var target =
          capturedOpener && h?.dialog?.contains?.(capturedOpener)
            ? h.opener || null
            : capturedOpener || h?.opener || null;
        d.openDrawer(target);
      },
      () => {
        showCartLoadError(
          "Couldn't open your cart right now. Please check your connection and try again."
        );
      }
    );
    return true;
  };
  var closeDrawer = () => {
    pendingOpenId++;
    drawerCtrl?.closeDrawer?.();
  };
  var gcBalanceCents = () => getRewardsMod()?.gcBalanceCents?.(state) || 0;
  var cartTotals = () => {
    var m = getRewardsMod();
    if (m) return m.cartTotals(drawerCtx());
    var eng = getEngineMod();
    if (eng) return eng.cartTotalsFallback(state, buyingGiftCard);
    return {
      subtotal: 0,
      physicalSubtotal: 0,
      subscribeSavings: 0,
      hasSubscription: false,
      giftWrapCost: 0,
      goodsSubtotal: 0,
      shippingCost: 0,
      gcDiscount: 0,
      gcShares: [],
      buyingGiftCard: buyingGiftCard(),
      promoEnabled: siteConf().enablePromoCodes !== false,
      promoActive: false,
      promoDiscount: 0,
      loyaltyActive: false,
      loyaltyDiscount: 0,
      minChargeCapped: false,
      estimatedTotal: 0
    };
  };
  var render = (opts) => {
    var dm = getDrawer();
    if (dm) return dm.render(opts);
    updateBadges();
    syncPromoBanner();
  };
  /* ---------------- Cart operations (lazy cart-engine.js) ---------------- */

  var cartGen = 0;
  var pendingEngineSync = null;
  var pendingAdds = [];
  var rollbackSnap = null;

  var optKey = (s) =>
    String(s ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

  var quickOptStock = (line) => {
    if (!line || line.id === GIFT_CARD_ID || line.id === "custom-box") return;
    var p = root.YL_PRODUCTS?.products?.find?.((x) => x && x.id === line.id);
    var opts = p?.variants?.options;
    if (
      !isArr(opts) ||
      !opts.length ||
      !opts.every((o) => o && isStr(o.label) && typeof o.stock === "number" && isFinite(o.stock))
    ) {
      return;
    }
    var w = optKey(line.variantLabel);
    var opt = w && opts.find((o) => optKey(o.label) === w);
    if (!opt) return;
    line.stockKey = line.id + "::" + w;
    line.maxQty = opt.stock > 0 ? Math.floor(opt.stock) : 0;
  };

  var quickLine = (item) => {
    var line = {
      id: item.id,
      name: item.name || item.id,
      price: Number(item.price) || 0,
      image: item.image || "",
      category: item.category || "",
      variantName: item.variantName || "",
      variantLabel: item.variantLabel || item.variant || "",
      variantDelta: Number(item.variantDelta) || 0,
      maxQty: item.maxQty || null,
      qty: Number(item.qty) > 0 ? Number(item.qty) : 1
    };
    var bv = normalizeBundleVariants(item.bundleVariants);
    if (bv) line.bundleVariants = bv;
    if (isArr(item.boxProductIds) && item.boxProductIds.length) {
      var boxIds = item.boxProductIds.map((pid) => (isStr(pid) ? pid.trim() : "")).filter(Boolean);
      if (boxIds.length) line.boxProductIds = boxIds;
    }
    if (item.subscribe === true) line.subscribe = true;
    return line;
  };

  var quickMerge = (line, subInterval) => {
    quickOptStock(line);
    if (line.id === GIFT_CARD_ID) state.items.forEach((it) => delete it.subscribe);
    if (line.subscribe === true) {
      if (buyingGiftCard()) {
        delete line.subscribe;
      } else {
        if (subInterval) state.subscribeInterval = normSubInterval(subInterval);
        if (state.isPickup) {
          state.isPickup = false;
          state.pickupMarket = "";
        }
      }
    }
    var before = lineQty(line);
    var asked = line.qty;
    if (!(line.stockKey && line.maxQty === 0)) {
      var key = lineKey(line);
      var found = state.items.find((it) => lineKey(it) === key);
      var cap = line.maxQty || line.maxQty === 0 ? line.maxQty : found?.maxQty;
      if (found) {
        found.qty = clampQty(found.qty + line.qty, cap);
        if (line.maxQty || line.maxQty === 0) found.maxQty = line.maxQty;
        if (line.stockKey) found.stockKey = line.stockKey;
        if (line.subscribe === true) found.subscribe = true;
      } else {
        line.qty = clampQty(line.qty, cap);
        state.items.push(line);
      }
    }
    pendingAdds.push({ line, asked, before });
  };

  var beginOptimistic = () => {
    if (!rollbackSnap) {
      rollbackSnap = {
        items: state.items.map((it) => (it ? { ...it } : it)),
        sub: state.subscribeInterval,
        isPickup: state.isPickup,
        pickupMarket: state.pickupMarket
      };
    }
  };

  var reconcileEngine = () => {
    if (pendingEngineSync) return pendingEngineSync;
    var gen = cartGen;
    pendingEngineSync = loadEngine().then(
      (m) => {
        pendingEngineSync = null;
        var adds = pendingAdds;
        pendingAdds = [];
        rollbackSnap = null;
        if (cartGen !== gen || !m) return;
        var notices = [];
        var noticeSpec = null;
        var rCtx = Object.assign(engineCtx(), {
          openDrawer: () => false,
          showNotice: (text, spec) => {
            if (text) notices.push(text);
            noticeSpec = spec || null;
          }
        });
        var changed = false;
        adds.forEach((a) => {
          if (m.bundleAddBlocked(a.line, rCtx)) {
            var idx = state.items.indexOf(a.line);
            if (idx !== -1) state.items.splice(idx, 1);
            changed = true;
          } else {
            m.noteStockCap(a.line, a.asked, a.before, rCtx);
          }
        });
        if (changed) {
          save();
          updateBadges();
        }
        if (notices.length) {
          showNotice(notices.join(" "), notices.length === 1 ? noticeSpec : null);
        }
        applyPendingPromo();
        if (isDrawerOpen()) render();
      },
      () => {
        pendingEngineSync = null;
        var snap = rollbackSnap;
        pendingAdds = [];
        rollbackSnap = null;
        if (cartGen === gen && snap) {
          state.items = snap.items;
          state.subscribeInterval = snap.sub;
          state.isPickup = snap.isPickup;
          state.pickupMarket = snap.pickupMarket;
          save();
          updateBadges();
          closeDrawer();
        }
        showCartLoadError(
          "Couldn't update your cart right now. Please check your connection and try again."
        );
      }
    );
    return pendingEngineSync;
  };

  var runEngine = (fn, fb) => {
    var eng = getEngineMod();
    if (eng) return fn(eng);
    return loadEngine().then(fn, () => {
      showCartLoadError(
        "Couldn't update your cart right now. Please check your connection and try again."
      );
      return fb;
    });
  };
  var addItemFromButton = (btn) => {
    var eng = getEngineMod();
    if (eng) return eng.addItemFromButton(btn, engineCtx());
    var d = btn?.dataset;
    if (d?.itemId && d.itemId !== GIFT_CARD_ID) {
      var parsedMax = parseInt(d.itemMaxQuantity, 10);
      var vl = d.itemCustom1Value || "";
      var isSub = d.itemSubscribe === "true";
      beginOptimistic();
      var qLine = {
        id: d.itemId,
        name: d.itemName,
        price: parseFloat(d.itemPrice) || 0,
        image: utils.rootAbsImage ? utils.rootAbsImage(d.itemImage) : d.itemImage || "",
        category: d.itemCategories || "",
        variantName: d.itemCustom1Name || "",
        variantLabel: vl,
        variantDelta: deltaForLabel(d.itemCustom1Options, vl),
        maxQty: !isNaN(parsedMax) && parsedMax > 0 ? parsedMax : null,
        qty: parseInt(d.itemQuantity, 10) || 1
      };
      if (isSub) qLine.subscribe = true;
      quickMerge(qLine, isSub ? d.itemSubscribeInterval : undefined);
      save();
      updateBadges();
      if (!openDrawer()) flashAdded(btn);
      announceAdded(d.itemName);
      return reconcileEngine();
    }
    return runEngine((m) => m.addItemFromButton(btn, engineCtx()));
  };

  var attH = {
    lineKey,
    save,
    clearError: () => clearCheckoutError(),
    render,
    focus: focusQuietly
  };

  /* Checkout preflight, redirect guard, express checkout, and Buy Now live in
     lazy assets/js/cart-checkout-flow.js. */
  var coFlow = null;
  var expressCtx = null;
  var coLoading = false;
  var getCoFlow = () => coFlow || (getCoFlowMod() && (coFlow = getCoFlowMod().create(drawerCtx())));
  var loadCoFlow = () =>
    getCoFlow() && getEngineMod()
      ? Promise.resolve(getCoFlow())
      : Promise.all([
          loadModule("cart-checkout-flow", "YL_CART_CHECKOUT_FLOW"),
          ensureEngineLoaded()
        ]).then(getCoFlow);
  var checkoutButtonLabel = () => getCoFlow()?.checkoutButtonLabel?.() || "Checkout";
  var syncCheckoutButton = () => getCoFlow()?.syncCheckoutButton?.();
  var clearCheckoutError = () => getCoFlow()?.clearCheckoutError?.();
  var resetCheckoutUi = () => getCoFlow()?.resetCheckoutUi?.();
  var withCoFlow = (fn, fb) => {
    if (coLoading) return Promise.resolve(fb);
    var f = getCoFlow();
    if (f) return fn(f);
    coLoading = true;
    return loadCoFlow().then(
      (m) => ((coLoading = false), fn(m)),
      () => {
        coLoading = false;
        showCartLoadError(
          tr(
            "cart.checkoutUnavailable",
            "Sorry, checkout isn't available right now. Please try again in a moment."
          )
        );
        return fb;
      }
    );
  };

  var CART_CSS_HREF = "/assets/css/cart.css";
  var cartCssLoad = null;
  var ensureCartCss = () => {
    if (isFn(root.YL_ENSURE_CSS)) return root.YL_ENSURE_CSS(CART_CSS_HREF);
    if (cartCssLoad) return cartCssLoad;
    var head = typeof document !== "undefined" && document.head;
    if (!head || !isFn(document.createElement)) return Promise.resolve();
    var sel = 'link[rel="stylesheet"][href="' + CART_CSS_HREF + '"]';
    var el = head.querySelector?.(sel) || document.querySelector?.(sel);
    if (el && (el.sheet || el.dataset?.ylLoaded)) return (cartCssLoad = Promise.resolve());
    return (cartCssLoad = new Promise((resolve) => {
      var done = (ok) => {
        if (ok) el.dataset && (el.dataset.ylLoaded = "true");
        else ((cartCssLoad = null), el.parentNode?.removeChild?.(el));
        resolve();
      };
      var isNew = !el;
      if (isNew) {
        el = Object.assign(document.createElement("link"), {
          rel: "stylesheet",
          href: CART_CSS_HREF
        });
      }
      if (isFn(el.addEventListener)) {
        el.addEventListener("load", () => done(true), { once: true });
        el.addEventListener("error", () => done(false), { once: true });
        if (isNew) head.appendChild(el);
      } else {
        if (isNew) head.appendChild(el);
        done(true);
      }
    }));
  };

  var loadModule = (name, globalName, opts) => {
    var css =
      !/^(?:cart-engine|shared-cart|checkout-utils|events-data|event-time-utils|products-details-data|cart-pickup|cart-promo|cart-rewards|modules\/)/.test(
        name
      )
        ? ensureCartCss()
        : null;
    var p = utils.loadModule(name, globalName, opts);
    return css ? Promise.all([p, css]).then((r) => r[0]) : p;
  };
  var loadEngine = () => loadModule("cart-engine", "YL_CART_ENGINE");
  var ensureEngineLoaded = () => (getEngineMod() ? Promise.resolve(getEngineMod()) : loadEngine());
  var loadCheckout = () => loadModule("cart-checkout", "YL_CART_CHECKOUT");
  var loadPromo = () => loadModule("cart-promo", "YL_CART_PROMO");
  var loadPickup = () => loadModule("cart-pickup", "YL_CART_PICKUP");
  var loadRewards = () => loadModule("cart-rewards", "YL_CART_REWARDS");

  var syncCartExpressCheckout = () => {
    var pk = getStripePublishableKey();
    var ex = root.YL_EXPRESS_CHECKOUT;
    if ((!pk && !ex) || (!expressCtx && !ex)) return;
    var f = getCoFlow();
    if (f) return f.syncCartExpressCheckout();
    if (
      !expressCtx ||
      !isDrawerOpen() ||
      Math.round((Number(expressCtx.totalDue) || 0) * 100) < 50
    ) {
      return;
    }
    loadCoFlow()
      .then((m) => m.syncCartExpressCheckout())
      .catch(() => {});
  };

  var initPdpExpressCheckout = () => {
    if (!getStripePublishableKey() || !document.getElementById?.("pdpExpressCheckout")) return;
    var f = getCoFlow();
    if (f) return f.initPdpExpressCheckout();
    loadCoFlow()
      .then((m) => m.initPdpExpressCheckout())
      .catch(() => {});
  };

  var checkout = () => {
    if (state.items.length) withCoFlow((m) => m.checkout());
  };

  /* One guarded door for every analytics call in this file. window.plausible is
     the Umami adapter main.js installs; it is absent under file://, absent for
     anyone running a tracker blocker, and absent if main.js itself failed to
     load. None of those may throw, and none of them may delay the money path --
     every call site below is fire-and-forget. */
  var track = (name, props) => {
    try {
      if (isFn(root.plausible)) {
        root.plausible(name, props ? { props: props } : undefined);
      }
    } catch {
      /* analytics is best-effort */
    }
  };

  var clear = () => {
    cartGen++;
    pendingAdds = [];
    rollbackSnap = null;
    Object.assign(state, defaultState());
    save();
    render();
  };

  /* ---------------- Badges + helpers ---------------- */

  var updateBadges = () => {
    var count = totalCount(state.items);
    var badges = document.querySelectorAll(".cart-toggle .badge, [data-cart-count]");
    badges.forEach((b) => {
      b.textContent = count > 0 ? String(count) : "";
    });
    var toggles = document.querySelectorAll(".cart-toggle");
    var lang = root.YL_TRANSLATOR?.getCurrentLanguage?.() || "en";
    toggles.forEach((t) => {
      var enBase = t.getAttribute("data-base-aria-label");
      if (!enBase) {
        enBase = t.getAttribute("aria-label") || "View your cart";
        t.setAttribute("data-base-aria-label", enBase);
      }
      var base =
        lang && lang !== "en" && root.YL_TRANSLATOR?.t
          ? root.YL_TRANSLATOR.t("nav.viewCart", enBase)
          : enBase;
      if (lang && lang !== "en") t.setAttribute("data-yl-localized", lang);
      else t.removeAttribute("data-yl-localized");
      delete t.__ylOriginalAriaLabel;
      t.setAttribute("aria-label", count > 0 ? base + ", " + count : base);
    });
  };

  var announce = (msg) => {
    var el = ensureLiveEl();
    if (el) el.textContent = msg;
  };

  /* On screen and to a screen reader, until the cart next changes. */
  var showNotice = (text, spec) => {
    state.storageNotice = text;
    state.noticeSpec = spec || null;
    render();
    announce(text);
  };

  /* How many of exactly this line the cart holds. */
  var lineQty = (line) => {
    var key = lineKey(line);
    var found = state.items.filter((it) => lineKey(it) === key)[0];
    return found ? found.qty : 0;
  };

  var announceAdded = (name) => {
    var label = name || "Item";
    announce(tr("tpl.itemAddedToCart", { item: label }, label + " added to cart"));
  };

  /* Drawer gift-card, loyalty, and subscribe handlers live in lazy assets/js/cart-rewards.js. */
  var rewardsLoadError = () => {
    showCartLoadError(
      "Couldn't load cart rewards right now. Please check your connection and try again."
    );
    return false;
  };
  var runRewards = (fn) => {
    var m = getRewardsMod();
    return m ? fn(m) : loadRewards().then(fn, rewardsLoadError);
  };
  var checkGiftCardBalance = (code) => {
    var m = getRewardsMod();
    return m
      ? m.checkGiftCardBalance(code, drawerCtx())
      : loadRewards().then(
          (rm) => rm.checkGiftCardBalance(code, drawerCtx()),
          () =>
            Promise.reject(
              new Error(tr("cart.giftCardDown", "Gift cards can't be checked right now."))
            )
        );
  };
  var toggleSubscribe = (key) => runRewards((m) => m.toggleSubscribe(key, drawerCtx()));
  var setSubscribeInterval = (key, next) =>
    runRewards((m) => m.setSubscribeInterval(key, next, drawerCtx()));

  var addItem = (item) => {
    var eng = getEngineMod();
    if (eng) return eng.addItem(item, engineCtx());
    if (!item || !item.id) return;
    beginOptimistic();
    var line = quickLine(item);
    quickMerge(line, item.subscribeInterval);
    save();
    updateBadges();
    openDrawer();
    announceAdded(line.name);
    return reconcileEngine();
  };
  var addItems = (itemsArray) => {
    var eng = getEngineMod();
    if (eng) return eng.addItems(itemsArray, engineCtx());
    if (!isArr(itemsArray) || !itemsArray.length) return;
    beginOptimistic();
    itemsArray.forEach((item) => {
      if (item && item.id) quickMerge(quickLine(item));
    });
    save();
    updateBadges();
    openDrawer();
    announce(itemsArray.length + " items added to cart");
    return reconcileEngine();
  };

  /* True while the cart holds the gift-card product: a code stays idle
     exactly as it does behind an applied card. */
  var buyingGiftCard = () => {
    return state.items.some((it) => it && String(it.id) === GIFT_CARD_ID);
  };

  var canStack = (list, code) =>
    !!code && (list.some((x) => x.code === code) || list.length < MAX_GIFT_CARDS);
  var applyLoyaltyReward = (rw) => {
    var m = getRewardsMod();
    if (m) return m.applyLoyaltyReward(rw, drawerCtx());
    var code = rw?.valid !== false ? normalizePromoCode(rw?.code) : "";
    if (
      !canStack(state.appliedLoyaltyRewards, code) ||
      !(Math.round(Number(rw.amountOffCents || rw.amountCents)) > 0)
    ) {
      return false;
    }
    loadRewards().then((rm) => rm.applyLoyaltyReward(rw, drawerCtx()), rewardsLoadError);
    return true;
  };
  var removeLoyaltyReward = (code) => runRewards((m) => m.removeLoyaltyReward(code, drawerCtx()));

  var promoCtrl = null;
  var getPromoCtrl = () =>
    promoCtrl || (getPromoMod() && (promoCtrl = getPromoMod().create(drawerCtx())));
  var callPromo = (fn) => {
    var p = getPromoCtrl();
    if (p) return fn(p);
    loadPromo().then(
      () => getPromoCtrl() && fn(getPromoCtrl()),
      () => {}
    );
  };
  var ensurePromoLoaded = () =>
    loadPromo().then(
      (pm) => (getPromoCtrl()?.hydrateStored?.(), pm),
      () => null
    );
  var removePromo = (focusToggle) => callPromo((p) => p.removePromo(focusToggle));
  var applyPromoCode = (v) => {
    var p = getPromoCtrl();
    if (p) return p.applyPromoCode(v);
    if (
      !v ||
      typeof v !== "object" ||
      v.valid === false ||
      !normalizePromoCode(v.code) ||
      !(v.kind === "percent"
        ? Number(v.percentOff) > 0
        : v.kind === "amount" && Number(v.amountOffCents) > 0)
    ) {
      return false;
    }
    callPromo((c) => c.applyPromoCode(v));
    return true;
  };
  var schedulePromoRevalidate = () =>
    (getPromoCtrl() || state.appliedPromo) && callPromo((p) => p.schedulePromoRevalidate());

  var applyGiftCard = (gc) => {
    var m = getRewardsMod();
    if (m) return m.applyGiftCard(gc, drawerCtx());
    var code = gc?.valid !== false && isStr(gc?.code) ? normalizeGiftCardCode(gc.code) : "";
    if (!canStack(state.appliedGiftCards, code) || !(Number(gc.balance) > 0)) return false;
    loadRewards().then((rm) => rm.applyGiftCard(gc, drawerCtx()), rewardsLoadError);
    return true;
  };

  var redeemLoyaltyPoints = (opts) => {
    var m = getRewardsMod();
    return m
      ? m.redeemLoyaltyPoints(opts, drawerCtx())
      : loadRewards().then((rm) => rm.redeemLoyaltyPoints(opts, drawerCtx()));
  };

  var restoreCartFromUrl = (searchStr) => {
    var loc = root.location;
    var search = searchStr !== undefined ? searchStr : loc?.search || "";
    if (!isStr(search) || !search.includes("cart=")) return false;
    var run = (m) =>
      isFn(m?.restore)
        ? m.restore(
            search,
            Object.assign(drawerCtx(), {
              siteConf,
              parseSharedCartParam,
              stripQueryParams,
              tr,
              openDrawer
            })
          )
        : false;
    var mod = sharedMod();
    if (mod && getEngineMod()) return run(mod);
    if (siteConf().enableShareCart === false && !/recovery=1|replenish=1/.test(search)) {
      return false;
    }
    if (/^\/shop(\.html)?$/.test(loc?.pathname || "")) {
      Promise.all([
        mod ? Promise.resolve(mod) : loadModule("shared-cart", "YL_SHARED_CART"),
        ensureEngineLoaded()
      ])
        .then(([m]) => m && run(m))
        .catch(() => {});
    } else {
      loc?.replace?.(
        "/shop.html" + (search[0] === "?" ? search : "?" + search) + (loc?.hash || "")
      );
    }
    return false;
  };

  var buyNow = (itemOrBtn, btnEl) => withCoFlow((m) => m.buyNow(itemOrBtn, btnEl), false);

  /* ---------------- Init / wiring ---------------- */

  var initialized = false;
  var init = (opts) => {
    opts = opts || {};
    if (initialized && !opts.force) return;
    initialized = true;
    var flushLoadNotice = () => {
      if (!state.loadNotice) return;
      announce(state.loadNotice);
      /* Say it on screen too, not only to the live region (verify-B M-12). */
      state.storageNotice = state.loadNotice;
      state.loadNotice = "";
    };
    load();
    updateBadges();
    if (state.items.length && !root.YL_PRODUCTS) {
      ensureProductsDataLoaded().then((d) => {
        if (!d) return;
        load();
        flushLoadNotice();
        updateBadges();
        if (isDrawerOpen()) render();
      });
    }
    if (state.isPickup && (!calendarUpcoming() || !getPickupMod())) {
      ensureEventsLoaded().then(() => isDrawerOpen() && render());
    }
    if ((state.appliedGiftCards.length || state.appliedLoyaltyRewards.length) && !getRewardsMod()) {
      loadRewards()
        .then((rm) => rm.hydrateStored(drawerCtx()))
        .catch(() => {});
    }
    flushLoadNotice();

    var siteCfg = siteConf();
    var urlPromo = "";
    if (root.location?.search) {
      var params = new URLSearchParams(root.location.search);
      if (params.has("promo") || params.has("code") || params.has("ref")) {
        if (siteCfg.enablePromoCodes !== false) {
          urlPromo = normalizePromoCode(
            params.get("promo") || params.get("code") || params.get("ref") || ""
          );
        }
        stripQueryParams(params, ["promo", "code", "ref"]);
      }
      var market = params.get("pickup_market") || params.get("pickup");
      if (market && siteCfg.enableLocalPickup !== false) {
        var runPickup = () => getPickupMod()?.applyUrlPickup?.(market, state, save, render);
        if (calendarUpcoming() && getPickupMod()) runPickup();
        else ensureEventsLoaded().then(runPickup);
      }
    }

    if (urlPromo) pendingPromo(urlPromo);
    restoreCartFromUrl();
    if (siteCfg.enablePromoCodes !== false && (urlPromo || pendingPromo() || state.appliedPromo)) {
      callPromo((p) => p.initPromo(urlPromo));
    }

    document.addEventListener("yl-language-changed", () => {
      if (state.storageNotice && state.noticeSpec) state.storageNotice = tr(...state.noticeSpec);
      updateBadges();
      if (isDrawerOpen()) render();
      if (state.appliedPromo || pendingPromo()) syncPromoBanner();
    });

    if (isFn(root.BroadcastChannel)) {
      try {
        if (ordersSessionChannel) ordersSessionChannel.close();
        ordersSessionChannel = new root.BroadcastChannel(ORDERS_SESSION_CHANNEL);
        ordersSessionChannel.addEventListener("message", (ev) => {
          var d = ev && ev.data;
          if (!d) return;
          if (d.type === "clear") applyLoyaltySession("");
          else if (d.type === "session" && isStr(d.token) && d.token.trim()) {
            applyLoyaltySession(d.token.trim());
          }
        });
      } catch {
        /* BroadcastChannel unavailable */
      }
    }

    // Add to Cart (buttons keep their existing classes/attributes --
    // .yl-add-item is a holdover name for "the add-to-cart button class,"
    // not a reference to any particular cart backend).
    document.addEventListener("click", (e) => {
      var buyNowBtn = e.target.closest(".yl-buy-now");
      if (buyNowBtn) {
        e.preventDefault();
        buyNow(buyNowBtn, buyNowBtn);
        return;
      }
      var addBtn = e.target.closest(".yl-add-item, [data-yl-add]");
      if (addBtn) {
        e.preventDefault();
        addItemFromButton(addBtn);
        return;
      }
      // Cart icon in the nav opens our drawer.
      var toggle = e.target.closest(".cart-toggle, [data-yl-cart-open]");
      if (toggle) {
        e.preventDefault();
        /* Deliberately NOT inside openDrawer(): five of that function's six
           callers are auto-opens straight after an add, so hooking it there
           would have counted every Add to Cart twice over. This is the branch
           where the shopper actually reached for the cart. */
        track("Cart Opened", { itemCount: totalCount(state.items) });
        openDrawer();
      }
    });

    // Cross-tab sync: when the cart changes in another tab, this tab's
    // localStorage fires a `storage` event -- reload state and re-render so
    // the badge/drawer never show stale counts across tabs.
    /* Only the items key was watched, so applying a gift card or ticking
       "this is a gift" in one tab left every other tab showing the old
       totals -- and a null key (localStorage.clear()) went unnoticed
       entirely. Re-read on anything load() reads. */
    root.addEventListener("storage", (e) => {
      if (!e || e.key === null || e.key === undefined || SYNCED_KEYS.includes(e.key)) {
        load();
        render();
        updateBadges();
      }
    });

    /* Back from Stripe (or from anywhere) through the back/forward cache:
       the document is revived exactly as it was frozen. Give Checkout back
       (resetCheckoutUi), and re-read the cart -- no `storage` event reaches
       a frozen page, so it may be stale by a whole purchase. */
    root.addEventListener("pageshow", (e) => {
      if (!e || !e.persisted) return;
      resetCheckoutUi();
      load();
      render();
      updateBadges();
      /* The page came back with the drawer still open, and the re-render
         above replaced whatever had focus: the keyboard was left on <body>
         behind a modal drawer. */
      if (isDrawerOpen() && drawerCtrl?.hasClaimedPage?.()) drawerCtrl.focusDrawer();
    });
    initPdpExpressCheckout();
  };

  var addCustomBox = (box) => {
    var eng = getEngineMod();
    if (eng) return eng.addCustomBox(box, engineCtx());
    if (!box || !isArr(box.productIds) || !box.productIds.length) return false;
    var prods = root.YL_PRODUCTS?.products || [];
    var need = {};
    var boxName = "Build-Your-Own Box (" + box.productIds.length + " items)";
    for (var pid of box.productIds) {
      var id = String(pid);
      need[id] = (need[id] || 0) + 1;
      var p = prods.find((x) => x && x.id === id);
      if (p && typeof p.stock === "number" && isFinite(p.stock) && p.stock < need[id]) {
        openDrawer();
        showNotice(
          tr(
            "tpl.cartNoRoom",
            { item: boxName },
            "There isn't enough left to add more of " + boxName + " to this cart."
          )
        );
        return false;
      }
    }
    beginOptimistic();
    var firstImg = prods.find((x) => x && x.id === box.productIds[0])?.image;
    var boxLine = {
      id: "custom-box",
      name: boxName,
      price: box.price,
      image: firstImg || "assets/img/gift-card.png",
      variantLabel: "",
      variantDelta: 0,
      boxProductIds: box.productIds.slice(),
      qty: 1
    };
    var bv = normalizeBundleVariants(box.choices);
    if (bv) boxLine.bundleVariants = bv;
    quickMerge(boxLine);
    save();
    updateBadges();
    openDrawer();
    announce("Custom box added to cart.");
    reconcileEngine();
    return true;
  };
  var replaceCustomBox = (oldKey, nextBox) =>
    runEngine((eng) => eng.replaceCustomBox(oldKey, nextBox, engineCtx()), false);

  var stripQueryParams = (params, keys) => {
    try {
      if (!root?.history?.replaceState) return;
      keys.forEach((k) => params.delete(k));
      var q = params.toString();
      root.history.replaceState(
        null,
        "",
        root.location.pathname + (q ? "?" + q : "") + root.location.hash
      );
    } catch {
      /* ignore */
    }
  };

  function pendingPromo(val) {
    var prev =
      normalizePromoCode(stGet("sessionStorage", PENDING_PROMO_KEY) || "") || pendingPromoMem;
    if (!arguments.length) return prev;
    pendingPromoMem = val || "";
    stPut("sessionStorage", PENDING_PROMO_KEY, pendingPromoMem);
    if (pendingPromoMem !== prev) root.YL_PROMO_BANNER?.resetPending();
    return pendingPromoMem;
  }

  var runPromo = (fn, fb) =>
    Promise.all([
      loadModule("promo-banner", "YL_PROMO_BANNER"),
      ensureA11yModal(),
      getPromoMod() ? Promise.resolve(getPromoMod()) : loadPromo(),
      getRewardsMod() ? Promise.resolve(getRewardsMod()) : loadRewards().catch(() => null)
    ]).then(
      ([pb]) => fn(pb, getPromoCtrl().bannerCtx()),
      () => (isFn(fb) ? fb() : fb)
    );

  var syncPromoBanner = () => {
    if (siteConf().enablePromoCodes === false || (!state.appliedPromo && !pendingPromo())) {
      root.YL_PROMO_BANNER?.sync(null);
      return;
    }
    runPromo((pb, c) => pb.sync(c));
  };

  var resolvePdpPromo = (item) => {
    return !pendingPromo() && !state.appliedPromo
      ? Promise.resolve({ discountCode: null, notice: "" })
      : runPromo((pb, c) => pb.resolvePdpPromo(item, c), { discountCode: null, notice: "" });
  };

  var applyPendingPromo = () => {
    if (siteConf().enablePromoCodes === false) {
      pendingPromo("");
      return Promise.resolve(false);
    }
    var pending = pendingPromo();
    return pending && state.items.length
      ? checkAndApplyPromoCode(pending, 1)
      : Promise.resolve(false);
  };

  var checkAndApplyPromoCode = (rawCode, showErrors) => {
    return siteConf().enablePromoCodes === false
      ? Promise.resolve(false)
      : runPromo((pb, c) => pb.checkAndApply(rawCode, showErrors, c), false);
  };

  root.YLCart = {
    init: init,
    open: openDrawer,
    close: closeDrawer,
    ensureCartCss: ensureCartCss,
    whenDrawerReady: () => loadCartDrawer(),
    render: render,
    clear: clear,
    add: addItem,
    addItem: addItem,
    addItems: addItems,
    addCustomBox: addCustomBox,
    replaceCustomBox: replaceCustomBox,
    lineKey: lineKey,
    refreshStock: refreshStock,
    buyNow: buyNow,
    buildBuyNowPayload: (item, opts) => getCheckoutMod()?.buildBuyNowPayload?.(item, opts) ?? null,
    openEmbeddedCheckout: (clientSecret, fallbackUrl) =>
      withCoFlow((f) => f.openEmbeddedCheckout(clientSecret, fallbackUrl), false),
    getStripePublishableKey: getStripePublishableKey,
    serverErrorCopy: serverErrorCopy,
    pickupLabelFor: pickupLabelFor,
    applyGiftCard: applyGiftCard,
    applyPromoCode: applyPromoCode,
    applyLoyaltyReward: applyLoyaltyReward,
    removeLoyaltyReward: removeLoyaltyReward,
    checkAndApplyPromoCode: checkAndApplyPromoCode,
    normalizeGiftCardCode: normalizeGiftCardCode,
    getWalletPoints: getWalletPoints,
    setWalletPoints: setWalletPoints,
    redeemLoyaltyPoints: redeemLoyaltyPoints,
    restoreCartFromUrl: restoreCartFromUrl,
    parseSharedCartParam: parseSharedCartParam,
    getShippingMilestones: getShippingMilestones,
    calculateMilestoneStatus: calculateMilestoneStatus,
    count: () => totalCount(state.items),
    items: () => state.items.slice()
  };

  // Self-initialize: including this script on a page is the only setup
  // required. Runs after DOM parsing (this script is loaded with `defer`,
  // so DOMContentLoaded may already have fired by the time we get here).
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      init();
    });
  } else {
    init();
  }
})(typeof window !== "undefined" ? window : this);
