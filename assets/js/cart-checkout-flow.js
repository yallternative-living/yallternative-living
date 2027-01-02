/**
 * @fileoverview Lazy-loaded checkout preflight, redirect guard, Express Checkout,
 * and Buy Now orchestration for assets/js/cart.js.
 * Loaded on demand via loadModule("cart-checkout-flow", "YL_CART_CHECKOUT_FLOW")
 * only when a shopper starts Checkout, Buy Now, Embedded Checkout, or PDP/Cart Express Checkout.
 */
/* global module, require */
((root) => {
  "use strict";

  var isFn = (v) => typeof v === "function";
  var isStr = (v) => typeof v === "string";
  var isArr = Array.isArray;
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;
  var env = () => (typeof window !== "undefined" ? window : root);
  var getUtils = () => env().YL_UTILS || root.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var getA11y = () => env().YL_A11y || root.YL_A11y || cjsReq("./modules/a11y-focus-live.js");
  var tr = (...a) => getUtils().tr(...a);
  var getStripePublishableKey = () =>
    (env().YLCart || root.YLCart || cjsReq("./cart.js") || {}).getStripePublishableKey?.() || "";
  var siteConf = () => env().YL_CONTENT?.site || {};
  var isTkt = (it) => !!it && String(it.id).startsWith(getUtils().TICKET_ID_PREFIX);
  var getCheckoutMod = () => env().YL_CART_CHECKOUT || cjsReq("./cart-checkout.js");
  var getAttendeesMod = () => env().YL_CART_ATTENDEES || cjsReq("./cart-attendees.js");
  var getPromoMod = () => env().YL_CART_PROMO || cjsReq("./cart-promo.js");
  var calendarUpcoming = () => (isArr(env().YL_EVENTS?.upcoming) ? env().YL_EVENTS.upcoming : null);
  var startQtyFromAttr = (rawQty) => {
    var parsedQty = parseInt(rawQty, 10);
    return !isNaN(parsedQty) && parsedQty > 1 ? Math.min(parsedQty, getUtils().MAX_QTY) : 1;
  };
  var promoReasonClass = (r) => getPromoMod()?.promoReasonClass?.(r) || "other";
  var isFatalPromoReason = (r) => !!getPromoMod()?.isFatalPromoReason?.(r);
  var promoCopy = (reason, verdict) =>
    getPromoMod()?.promoCopy?.(reason, verdict) ||
    (verdict && isStr(verdict.error) ? verdict.error : "") ||
    tr("cart.promoUnavailable", "Codes can't be checked right now. Try again in a moment.");

  var REDIRECT_GUARD_MS = 10000;
  var STORAGE_KEY = "yl-cart-v1";
  var ATT_KEY = "yl-cart-attendees-v1";
  var STORAGE_VERSION = 1;

  var create = (c) => {
    var state = c.state;
    var checkoutInFlight = false;
    var checkoutPhase = "";
    var redirectGuardTimer = null;
    var activeBuyNowRestore = null;
    var footQuery = (sel) => c.getDrawerCtrl()?.footQuery?.(sel) || null;
    var focusQuietly = (el) => !!getA11y()?.focusQuietly?.(el);
    var isDrawerOpen = () => !!c.getDrawerCtrl()?.isOpen?.();

    var genericCheckoutError = () =>
      tr(
        "cart.checkoutUnavailable",
        "Sorry, checkout isn't available right now. Please try again in a moment."
      );

    var checkoutButtonLabel = () => {
      if (checkoutPhase === "redirecting") return tr("cart.redirecting", "Redirecting…");
      if (checkoutInFlight) return tr("cart.startingCheckout", "Starting checkout…");
      return "Checkout";
    };

    var syncCheckoutButton = () => {
      var btn = footQuery(".yl-cart-checkout");
      if (!btn) return;
      btn.disabled = checkoutInFlight || checkoutPhase === "redirecting";
      btn.textContent = checkoutButtonLabel();
    };

    var clearRedirectGuard = () => {
      clearTimeout(redirectGuardTimer);
      redirectGuardTimer = null;
    };

    var stripStoredAttendees = () => {
      try {
        globalThis.sessionStorage?.removeItem?.(ATT_KEY);
      } catch {
        /* ignore */
      }
      getAttendeesMod()?.stripStoredAttendees?.(state.items, STORAGE_KEY, STORAGE_VERSION);
    };

    var resetCheckoutUi = () => {
      clearRedirectGuard();
      checkoutPhase = "";
      var restore = activeBuyNowRestore;
      activeBuyNowRestore = null;
      if (restore) restore();
      syncCheckoutButton();
    };

    var markRedirecting = (onReset) => {
      checkoutPhase = "redirecting";
      activeBuyNowRestore = isFn(onReset) ? onReset : null;
      stripStoredAttendees();
      syncCheckoutButton();
      clearRedirectGuard();
      redirectGuardTimer = setTimeout(resetCheckoutUi, REDIRECT_GUARD_MS);
      /* Not a reason to keep a Node test process alive. */
      redirectGuardTimer?.unref?.();
    };

    var showCheckoutError = (msg) => {
      var drawerCtrl = c.getDrawerCtrl();
      var footEl = drawerCtrl?.getFootEl?.();
      if (!footEl) {
        c.announce(msg);
        getUtils().showLazyLoadAlert?.(msg);
        return;
      }
      var existing = footQuery(".yl-cart-error");
      if (!existing) {
        existing = document.createElement("p");
        existing.className = "yl-cart-error";
        existing.setAttribute("role", "alert");
        var slot = footQuery(".yl-cart-error-slot");
        var dock = footQuery(".yl-cart-foot-dock");
        (slot?.appendChild ? slot : dock?.appendChild ? dock : footEl).appendChild(existing);
      }
      existing.textContent = msg;
      c.syncDockHeight();
      if (drawerCtrl?.getDrawer?.()?.hasAttribute?.("data-yl-dock-tall")) {
        existing.scrollIntoView?.({ block: "nearest" });
      }
    };

    var clearCheckoutError = () => {
      var existing = footQuery(".yl-cart-error");
      if (!existing) return;
      existing.textContent = "";
      existing.parentNode?.removeChild?.(existing);
      c.syncDockHeight();
    };

    var checkoutCtx = () =>
      Object.assign(c.drawerCtx(), {
        siteConf,
        isTkt,
        startQtyFromAttr,
        freeShipThreshold: () => getUtils().freeShipThreshold(),
        promoReasonClass,
        isFatalPromoReason,
        promoCopy,
        promoCodeToSend: () =>
          siteConf().enablePromoCodes === false || !state.appliedPromo || c.buyingGiftCard()
            ? null
            : state.appliedPromo.code,
        loyaltyRewardCodesToSend: () =>
          siteConf().enablePromoCodes === false ||
          !state.appliedLoyaltyRewards.length ||
          c.buyingGiftCard()
            ? null
            : state.appliedLoyaltyRewards.map((r) => r.code),
        footQuery,
        focusQuietly,
        isDrawerOpen,
        invalidTicketAttendee: (items) =>
          getAttendeesMod()?.invalidTicketAttendee?.(items, c.lineKey) || null,
        validateTicketAttendees: () =>
          !!getAttendeesMod()?.focusInvalidAttendee?.(state.items, c.lineKey, {
            onInvalid: (bad) => {
              state.rosterValidated = true;
              c.render();
              showCheckoutError(bad.error);
            },
            reveal: c.revealInDrawer,
            focus: focusQuietly
          }),
        setCheckoutStarting: () => {
          checkoutInFlight = true;
          checkoutPhase = "starting";
        },
        settleCheckout: () => {
          checkoutInFlight = false;
          checkoutPhase = "";
        },
        setInFlight: (v) => {
          checkoutInFlight = !!v;
        },
        clearRedirectGuard,
        markRedirecting,
        stripStoredAttendees,
        clearRestore: (fn) => {
          if (activeBuyNowRestore === fn) activeBuyNowRestore = null;
        },
        genericCheckoutError,
        showCheckoutError
      });

    var syncCartExpressCheckout = () => {
      var pk = getStripePublishableKey();
      var ex = env().YL_EXPRESS_CHECKOUT;
      var lastExpressCtx = c.getExpressCtx();
      if (!pk && !ex) return;
      if (!lastExpressCtx && !ex) return;
      var mod = getCheckoutMod();
      if (mod) return mod.syncCartExpressCheckout(checkoutCtx());
      if (
        !lastExpressCtx ||
        !isDrawerOpen() ||
        Math.round((Number(lastExpressCtx.totalDue) || 0) * 100) < 50
      ) {
        return;
      }
      c.loadCheckout()
        .then((co) => co.syncCartExpressCheckout(checkoutCtx()))
        .catch(() => {});
    };

    var initPdpExpressCheckout = () => {
      if (!getStripePublishableKey() || !document.getElementById?.("pdpExpressCheckout")) {
        return;
      }
      var mod = getCheckoutMod();
      if (mod) return mod.initPdpExpressCheckout(checkoutCtx());
      c.loadCheckout()
        .then((co) => co.initPdpExpressCheckout(checkoutCtx()))
        .catch(() => {});
    };

    var checkout = () => {
      if (!state.items.length || checkoutInFlight || checkoutPhase === "redirecting") return;
      var hasTkt = state.items.some(isTkt),
        needEv = state.isPickup && !calendarUpcoming(),
        needAtt = hasTkt && !getAttendeesMod(),
        mod = getCheckoutMod();
      if (mod && !needEv && !needAtt) return mod.checkout(checkoutCtx());
      checkoutInFlight = true;
      checkoutPhase = "starting";
      syncCheckoutButton();
      clearCheckoutError();
      Promise.all([
        mod || c.loadCheckout(),
        needEv && c.ensureEventsLoaded(),
        needAtt && c.ensureAttendeesLoaded()
      ]).then(
        (res) => {
          checkoutInFlight = false;
          checkoutPhase = "";
          if (
            hasTkt &&
            !getAttendeesMod() &&
            state.items.some((it) => isTkt(it) && (it.qty > 1 || it.attendees?.length))
          ) {
            syncCheckoutButton();
            showCheckoutError(
              tr("cart.attendeesLoadFailed", "Could not load attendee details. Please try again.")
            );
            return;
          }
          res[0].checkout(checkoutCtx());
        },
        () => {
          checkoutInFlight = false;
          checkoutPhase = "";
          syncCheckoutButton();
          showCheckoutError(genericCheckoutError());
        }
      );
    };

    var buyNow = (itemOrBtn, btnEl) => {
      if (checkoutInFlight || checkoutPhase === "redirecting") return Promise.resolve(false);
      var mod = getCheckoutMod();
      if (mod) return mod.buyNow(checkoutCtx(), itemOrBtn, btnEl);
      checkoutInFlight = true;
      return c.loadCheckout().then(
        (co) => {
          checkoutInFlight = false;
          return co.buyNow(checkoutCtx(), itemOrBtn, btnEl);
        },
        () => {
          checkoutInFlight = false;
          showCheckoutError(genericCheckoutError());
          return false;
        }
      );
    };

    var openEmbeddedCheckout = (clientSecret, fallbackUrl) => {
      var mod = getCheckoutMod();
      if (mod) return mod.openEmbeddedCheckout(checkoutCtx(), clientSecret, fallbackUrl);
      return c
        .loadCheckout()
        .then((co) => co.openEmbeddedCheckout(checkoutCtx(), clientSecret, fallbackUrl));
    };

    return {
      isInFlight: () => checkoutInFlight,
      isBusy: () => checkoutInFlight || checkoutPhase === "redirecting",
      genericCheckoutError,
      checkoutButtonLabel,
      syncCheckoutButton,
      clearRedirectGuard,
      stripStoredAttendees,
      markRedirecting,
      resetCheckoutUi,
      showCheckoutError,
      clearCheckoutError,
      checkoutCtx,
      syncCartExpressCheckout,
      initPdpExpressCheckout,
      checkout,
      buyNow,
      openEmbeddedCheckout
    };
  };

  root.YL_CART_CHECKOUT_FLOW = { create };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.YL_CART_CHECKOUT_FLOW;
  }
})(typeof window !== "undefined" ? window : globalThis);
