/**
 * @fileoverview Lazy-loaded cart drawer DOM renderer, line-item controls,
 * upsell suggestions, and promo code drawer UI. Loaded on demand by
 * assets/js/cart.js on first drawer open, add-to-cart, or promo interaction.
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
  var siteConf = () => root.YL_CONTENT?.site || {};
  var utils = root.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var {
    rootAbsImage: rootRelativeImage,
    getVolumePricingRules,
    money,
    todayInEastern: todayInEasternCart,
    getLoyaltyConfig,
    loyaltyPointsForCents,
    getProductMap: getCartProductMap,
    escapeHtml,
    safeLinkUrl,
    pickupLabelFor,
    tr
  } = utils;
  var a11y = root.YL_A11y || cjsReq("./modules/a11y-focus-live.js");
  var drawerA11y = () => root.YL_A11yDrawer || cjsReq("./modules/a11y-drawer.js");
  var dispatch = root.YL_DISPATCH || cjsReq("./dispatch.js") || {};

  var promoCodePromptFor = (s) =>
    (isStr(s?.promoCodePrompt) ? s.promoCodePrompt.trim() : "") || "Add promo code";

  var renderGiftOptionRow = (id, name, chk, title, desc, price) =>
    `<label class="yl-gift-opt" for="${id}"><input type="checkbox" id="${id}" name="${name}"${chk ? " checked" : ""}><span>${price ? `<span><b>${title}</b><em>${price}</em></span>` : `<b>${title}</b>`}${desc ? `<small>${desc}</small>` : ""}</span></label>`;

  var giftRecipientHtml = (email, key, idx, lbl, err) => {
    var v = String(email || "").trim(),
      e = escapeHtml,
      c = "yl-cart-deliver",
      id = "yl-r-" + idx;
    return (
      `<div class="yl-cart-recipient-edit${err ? " is-invalid" : ""}"><label class="${c}-label" for="${id}">${e(lbl)}</label>` +
      `<div class="${c}-row"><input type="email" id="${id}" class="${c}-input" data-cart-action="recipient-email" data-key="${e(key)}" value="${e(v)}" autocomplete="email"${err ? ` aria-invalid="true" aria-describedby="${id}e"` : ""}></div>` +
      (err ? `<p class="${c}-alert" id="${id}e" role="alert">${e(err)}</p>` : "") +
      "</div>"
    );
  };

  var GIFT_CARD_ID = "yallternative-gift-card";
  var GIFT_CARD_THROTTLED = "Too many attempts, try again in a minute.";
  var MAX_GIFT_CARDS = 5;
  var TICKET_ID_PREFIX = "ticket-";
  var UNDO_MS = 8000;
  var FALLBACK_PICKUP_LABEL = "Landrum SC Farmers Market (Saturdays 9am-12pm)";
  /* The gift card box's own controls (see the note where they are bound). */
  var GC_WRAP = ".yl-cart-giftcard-wrap:not(.yl-cart-promo-wrap)";
  var GC_TOGGLE = ".yl-cart-giftcard-toggle:not(.yl-cart-promo-toggle)";
  var GC_INPUT = "#yl-cart-giftcard-input";
  var GC_APPLY = ".yl-cart-giftcard-btn:not(.yl-cart-promo-btn)";
  var GC_REMOVE = ".yl-cart-giftcard-remove:not(.yl-cart-promo-remove)";

  var CART_SVGS = {
    gift: '<polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>',
    info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
    trash:
      '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    sparkle:
      '<path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/>',
    heart:
      '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
    truck:
      '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.62l-3.48-4.35A1 1 0 0 0 17.52 8H14v10Z"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
    check: '<polyline points="20 6 9 17 4 12"/>',
    leaf: '<path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/>',
    star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
    share:
      '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/>',
    chevron: '<polyline points="9 18 15 12 9 6"/>',
    tag: '<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/>'
  };
  var cartSvg = (name, size, extraCls, strokeW) => {
    return (
      '<svg class="yl-cart-icon' +
      (extraCls ? " " + extraCls : "") +
      '" width="' +
      size +
      '" height="' +
      size +
      '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' +
      (strokeW || 2) +
      '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      (CART_SVGS[name] || "") +
      "</svg>"
    );
  };

  /* ---------------- Promo codes (drawer) ---------------- */

  var PROMO_UNAVAILABLE = "Codes can't be checked right now. Try again in a moment.";

  /* The sentence for a Worker reason, in the shopper's language. The Worker
     sends its own English in `error`; the dictionary entry for the reason is
     preferred so the sentence translates, and the Worker's text is the
     fallback for a reason this build does not know. */
  var PROMO_COPY_MAP = {
    unknown: ["cart.promoUnknown", "That code isn't valid."],
    expired: ["cart.promoExpired", "That code has expired or has already been used."],
    not_applicable: [
      "cart.promoNotApplicable",
      "That code doesn't apply to anything in this cart."
    ],
    malformed: ["cart.promoMalformed", "Codes are letters and numbers only, up to 40 characters."],
    gift_card: [
      "cart.promoLooksLikeGiftCard",
      "That looks like a gift card. Enter it in the gift card box instead."
    ],
    disabled: ["cart.promoDisabled", "Promo codes aren't available right now."],
    rate_limited: ["cart.promoThrottled", GIFT_CARD_THROTTLED],
    rejected: ["cart.promoRejected", "That code couldn't be applied to this order."]
  };

  var promoCopy = (reason, verdict) => {
    var fallback = verdict && isStr(verdict.error) ? verdict.error : "";
    if (reason === "minimum_not_met") {
      var minCents = verdict && Number(verdict.minimumAmountCents);
      if (Number.isFinite(minCents) && minCents > 0) {
        var amount = money(minCents / 100);
        return tr(
          "tpl.promoMinimum",
          { amount: amount },
          fallback || "This code needs a subtotal of at least " + amount + "."
        );
      }
      return fallback || tr("cart.promoRejected", "That code couldn't be applied to this order.");
    }
    if (reason === "gift_card_purchase") return promoGiftCardPurchaseNotice();
    if (reason === "cart_invalid") {
      return fallback || tr("cart.promoUnavailable", PROMO_UNAVAILABLE);
    }
    var pair = PROMO_COPY_MAP[reason];
    return pair
      ? tr(pair[0], fallback || pair[1])
      : tr("cart.promoUnavailable", fallback || PROMO_UNAVAILABLE);
  };
  /* Codes never discount the shop's own gift cards (workers/routes/promo-
     preview.js explains the arbitrage). Not CMS-editable: it states a rule
     the Worker enforces, not a preference. */
  var promoGiftCardPurchaseNotice = () => {
    return tr(
      "cart.promoGiftCardPurchase",
      "Codes can't be used to buy gift cards. Take the gift card out of the cart to use one."
    );
  };

  /* Generate a shareable link that encodes the current cart state. */
  var generateShareCartUrl = (items, norm) => {
    if (!items || !items.length) return "";
    var compact = items
      .map((it) => {
        var parts = [it.id, it.qty];
        /* Gift-set choices ride in the third field behind a "~" marker, as
           "~productId=Label|productId=Label". Each half is percent-encoded so
           a label containing a separator (or the marker itself) survives the
           round trip -- parseSharedCartParam decodes and then re-validates
           every pair against the catalog. */
        var bundleChoices = norm ? norm(it.bundleVariants) : it.bundleVariants || null;
        // A box names everything in it, picked scent or not.
        if (bundleChoices || it.boxProductIds) {
          parts.push(
            "~" +
              (it.boxProductIds || Object.keys(bundleChoices))
                .map((pid) => {
                  var label = (bundleChoices && bundleChoices[pid]) || "";
                  return encodeURIComponent(pid) + "=" + encodeURIComponent(label);
                })
                .join("|")
          );
        } else if (it.variantLabel) {
          parts.push(it.variantLabel);
        }
        return parts.join(":");
      })
      .join(",");
    var origin = root.location?.origin || "";
    return (origin ? origin : "") + "/shop.html?cart=" + encodeURIComponent(compact);
  };

  var create = (ctx) => {
    var {
      state,
      save,
      updateBadges,
      announce,
      announceAdded,
      ensureLiveEl,
      addToList,
      makeCartLine,
      lineKey,
      unitPrice,
      subtotal,
      physicalSubtotal,
      gcBalanceCents,
      cartTotals,
      roomFor,
      optionCounted,
      isOptionSoldOut,
      shipsNothing,
      catalogEntry,
      catalogBundle,
      getCatalog,
      normalizeBundleVariants,
      normalizePromoCode,
      promoDiscountFor,
      getShippingMilestones,
      calculateMilestoneStatus,
      freeGiftFor,
      selectedFreeGiftOption,
      giftWrapConfig,
      getActiveRuleForItem,
      ruleQualifyingCount,
      calculateDispatchStatus,
      upcomingPickupEvents,
      pickupOptionText,
      pickupDetailFor,
      giftRecipientErr,
      buyingGiftCard,
      pendingPromo,
      runPromo,
      syncPromoBanner,
      schedulePromoRevalidate,
      applyPendingPromo,
      applyPromoCode,
      removePromo,
      applyGiftCard,
      checkGiftCardBalance,
      serverErrorCopy,
      trackPromoRejected,
      changeQty,
      changeVariant,
      setGiftDeliverOn,
      setGiftRecipientEmail,
      saveForLater,
      armUndoTimer,
      removeLine,
      undoRemove,
      checkout,
      checkoutButtonLabel,
      syncCheckoutButton,
      isCheckoutBusy,
      syncCartExpressCheckout,
      setExpressCtx,
      setExpressTotalDue,
      track,
      totalCount,
      loadModule,
      getOrdersSessionToken,
      onLoyaltySession,
      redeemLoyaltyPoints
    } = ctx;

    /* ---------------- Drawer UI ---------------- */

    var drawer, itemsEl, footEl, dispatchEl, dispatchLiveEl, seasonalNoticeEl, milestonesEl;
    var lastDispatchMessage = null;
    /* Whatever had focus when the drawer opened -- the cart button, an Add to
     Cart button -- so close can hand it back instead of dumping the shopper
     at the top of the document. */
    var drawerOpener = null;
    /* Mirrors the panel's open state for THIS module. `popover="auto"` closes
     on a backdrop click and on the browser's own Escape without ever calling
     closeDrawer(), so the open/close side effects (inert, focus) hang off the
     popover `toggle` event as well as off these two functions, and both
     entry points are idempotent. Without that, one light-dismiss left the
     whole page inert and the site unusable. */
    var drawerIsOpen = false;

    var ensureDrawer = () => {
      if (drawer) return;
      drawer = document.createElement("div");
      drawer.id = "yl-cart-drawer";
      drawer.className = "yl-cart-drawer";
      drawer.setAttribute("popover", "auto");
      drawer.setAttribute("role", "dialog");
      /* popover="auto" is modal to pointer/Escape but doesn't set modal
       semantics for assistive tech the way <dialog>.showModal() does, so state
       it explicitly -- otherwise a screen reader keeps offering the page
       behind the drawer as if it were still available. */
      drawer.setAttribute("aria-modal", "true");
      drawer.setAttribute("aria-label", "Your cart");
      drawer.innerHTML =
        '<div class="yl-cart-head">' +
        "<h2>Your Cart</h2>" +
        '<button type="button" class="yl-cart-close" aria-label="Close cart">&times;</button>' +
        "</div>" +
        '<div class="yl-cart-seasonal-notice" id="yl-cart-seasonal-notice" role="region" aria-label="Seasonal announcement" style="display:none;"></div>' +
        '<div class="yl-cart-dispatch-banner" id="yl-cart-dispatch-banner"></div>' +
        '<div class="yl-cart-milestones-slot" id="yl-cart-milestones-slot" style="display:none;"></div>' +
        '<div class="yl-cart-items" id="yl-cart-items"></div>' +
        '<div class="yl-cart-foot" id="yl-cart-foot"></div>';
      document.body.appendChild(drawer);
      seasonalNoticeEl = drawer.querySelector("#yl-cart-seasonal-notice");
      dispatchEl = drawer.querySelector("#yl-cart-dispatch-banner");
      milestonesEl = drawer.querySelector("#yl-cart-milestones-slot");
      itemsEl = drawer.querySelector("#yl-cart-items");
      footEl = drawer.querySelector("#yl-cart-foot");

      drawer.querySelector(".yl-cart-close").addEventListener("click", closeDrawer);

      /* The source of truth for "the drawer just opened / just closed". These
       fire for every path the browser owns as well as for showPopover() and
       hidePopover(), which is what makes the inert bookkeeping safe.

       Closing is handled on `beforetoggle`, which the browser fires
       SYNCHRONOUSLY as the panel starts to hide; `toggle` is only queued for
       later. Something can need the page back in between: showModal() on a
       <dialog> -- the Cmd+K / "/" search -- first closes every open auto
       popover and then, in the same call, focuses inside the dialog. That
       dialog is a <body> child this module made inert, so while the release
       waited for `toggle` the focus silently failed and the shopper's first
       keystrokes went nowhere until the search modal's 50ms focus fallback
       in main.js caught up. `toggle` stays wired as the fallback
       (handleDrawerClosed() is idempotent), and it is still how an open is
       noticed. */
      drawerA11y()?.bindPopoverDrawer?.(drawer, handleDrawerOpened, handleDrawerClosed);

      /* Delegated from the DRAWER, not from .yl-cart-items. The undo button
       lives in the footer (`.yl-cart-foot`), so an items-only listener never
       saw it: removing a line and clicking Undo did nothing, the notice
       stayed on screen, and the shopper had no signal it had failed (live
       audit H1). The drawer root contains both regions. */
      var updateFreeGift = (nextAct) => {
        save();
        render();
        drawer.querySelector('[data-cart-action="' + nextAct + '"]')?.focus?.();
      };
      drawer.addEventListener("click", (e) => {
        /* Upsell cards are handled here rather than by a listener on the row,
         because the row is replaced on its own when an "Added" card gives
         way to the next suggestion (see releaseUpsellHold). */
        var upsellBtn = e.target.closest("[data-upsell-add]");
        if (upsellBtn) {
          addUpsell(
            upsellBtn.getAttribute("data-upsell-add"),
            upsellBtn.getAttribute("data-upsell-variant") || ""
          );
          return;
        }
        var btn = e.target.closest("[data-cart-action]");
        if (!btn) return;
        var key = btn.getAttribute("data-key");
        var action = btn.getAttribute("data-cart-action");
        if (action === "inc") {
          if (btn.getAttribute("aria-disabled") === "true") {
            announce(tr("cart.maxReached", "That's all we have of this one."));
            return;
          }
          changeQty(key, 1);
        } else if (action === "dec") changeQty(key, -1);
        else if (action === "deliver-now") setGiftDeliverOn(key, "");
        else if (action === "remove") removeLine(key);
        else if (action === "save") saveForLater(key);
        else if (action === "undo") undoRemove();
        else if (action === "decline-free-gift" || action === "restore-free-gift") {
          var dec = action === "decline-free-gift";
          state.declineFreeGift = dec;
          updateFreeGift((dec ? "restore" : "decline") + "-free-gift");
          announce(
            dec
              ? tr("cart.freeGiftDeclinedMsg", "Free salve removed from your order.")
              : tr("cart.freeGiftRestoredMsg", "Free salve added back to your order.")
          );
        } else if (action === "close") closeDrawer();
      });

      drawer.addEventListener("change", (e) => {
        var closestAct = (a) => e.target?.closest?.('[data-cart-action="' + a + '"]');
        var el = closestAct("variant");
        if (el) return changeVariant(el.getAttribute("data-key"), el.value);
        if ((el = closestAct("deliver-date")))
          return setGiftDeliverOn(el.getAttribute("data-key"), el.value);
        if ((el = closestAct("recipient-email")))
          return setGiftRecipientEmail(el.getAttribute("data-key"), el.value);
        if ((el = closestAct("free-gift-select"))) {
          state.freeGiftId = el.value;
          updateFreeGift("free-gift-select");
          var selOpt = selectedFreeGiftOption(freeGiftFor(physicalSubtotal(state.items)));
          if (selOpt) announce("Free salve changed to " + selOpt.name + ".");
          return;
        }
        var sel = e.target?.closest?.(".yl-cart-upsell-variant");
        var btn = sel?.closest(".yl-cart-upsell-wrap")?.querySelector("[data-upsell-add]");
        if (!btn || btn.classList.contains("is-added")) return;
        btn.setAttribute("data-upsell-variant", sel.value);
        var lbl = btn.querySelector(".yl-cart-upsell-add");
        var price = Number(sel.options?.[sel.selectedIndex]?.getAttribute("data-price"));
        if (lbl && isFinite(price)) {
          lbl.textContent = tr("tpl.upsellAdd", { price: money(price) }, "+ Add " + money(price));
        }
      });

      /* A finger on the Undo notice is someone about to use it: start its
       clock again rather than pull it out from under them. */
      drawer.addEventListener("pointerdown", (e) => {
        var onTarget = e.target && isFn(e.target.closest);
        /* A second tap on a card that already says "Added" is the double tap
         that card absorbs, not the shopper moving on. */
        if (!onTarget || !e.target.closest(".yl-cart-upsell-item.is-added")) {
          drawerTouchedAt = Date.now();
        }
        if (!state.undoItem || !onTarget) return;
        if (e.target.closest(".yl-cart-undo-notice")) armUndoTimer(UNDO_MS);
      });
      ["keydown", "wheel", "touchmove"].forEach((type) => {
        drawer.addEventListener(
          type,
          () => {
            drawerTouchedAt = Date.now();
          },
          { passive: true }
        );
      });

      var liveCfg = { tagName: "div", className: "sr-only", atomic: false };
      ensureLiveEl();
      dispatchLiveEl = a11y?.ensureLiveRegion?.(liveCfg) || null;
    };

    var footQuery = (sel) => footEl?.querySelector?.(sel) || null;
    var focusQuietly = (el) => !!a11y?.focusQuietly?.(el);
    var restoreFooterFocus = (sel) => focusQuietly(footQuery(sel));

    var lineControl = (key, action) =>
      drawerA11y()?.findActionControl?.(itemsEl, key, action) || null;
    var restoreLineFocus = (key, action) =>
      !!drawerA11y()?.restoreActionFocus?.(itemsEl, key, action, {
        variant: ["variant", "inc", "dec", "remove"],
        "deliver-date": ["deliver-date", "deliver-now", "remove"],
        "recipient-email": ["recipient-email", "deliver-date", "remove"],
        inc: ["inc", "dec", "remove"],
        dec: ["dec", "inc", "remove"]
      });

    /* The .yl-cart-line a key belongs to. */

    /* True when keyboard focus is inside `selector` (or is nowhere at all,
     which is where a re-render leaves it). Used by the async code-check
     paths, which must not pull focus back from wherever the shopper has
     moved on to while the request was out. */
    var focusIsIn = (sel) => (a11y?.focusIsIn ? a11y.focusIsIn(sel) : true);
    var revealInDrawer = (el) => a11y?.scrollIntoViewRespectingMotion?.(el);

    /* On a phone the whole drawer is ONE scroller and the dock is pinned over
     its bottom edge (cart.css). The dock's height is not a constant -- a
     discount row, the Undo notice or a checkout error each add to it -- so
     the scroller's bottom scroll-padding is measured after every render
     instead of guessed. Without it, focus and scrollIntoView() park a
     control underneath the dock. */
    /* The dock's height also changes without a render: the translator swaps
     its words after the fact, and Spanish runs longer (193px measured, 217px
     real, so focused controls sat 11px under it). Watch the footer and
     re-measure whenever its box changes. */
    var dockSync;
    var syncDockHeight = () =>
      (dockSync = dockSync || drawerA11y()?.createDockHeightSync?.(0.6))?.(
        drawer,
        footQuery(".yl-cart-foot-dock")
      );

    /* render() rebuilds the footer with innerHTML, and the element that
     scrolls -- `.yl-cart-foot-scroll` -- is one of the nodes it replaces, so
     every re-render started the new one at scrollTop 0. Ticking "pick up at
     a market" or "this is a gift" re-renders, so the checkbox the shopper had
     just scrolled to jumped out of view along with the market picker or gift
     note it had revealed (red team, 2026-10-09: scroll to 120, tick pick-up,
     scrollTop 0). Read the offsets before the rebuild and put them back
     after. The footer box and the drawer itself are included: on a short
     screen cart.css makes the whole drawer the one scroller. */
    var nextFrame = (fn) =>
      root.requestAnimationFrame ? root.requestAnimationFrame(fn) : setTimeout(fn, 16);

    /* popover="auto" shows the drawer but leaves focus on whatever opened it
     (unlike <dialog>.showModal(), which moves focus in for you). Without
     this, a keyboard user hits Enter on the cart button, the drawer appears,
     and their focus is still out on the header -- the next Tab continues
     through the page behind the drawer instead of into it, and a screen
     reader never announces that anything opened. Move focus to the close
     button, which is both the first control and the escape hatch.

     The retry is not paranoia, it is the bug this function shipped with for
     months. cart.css held the closed panel at `visibility: hidden` and
     transitioned `visibility` over the 0.32s slide; a transition starts at
     progress 0, which for visibility is still `hidden`, so at the instant
     showPopover() returned the close button sat in a hidden subtree and
     Chromium refused to focus it. The call did nothing, silently, and
     `document.activeElement` stayed on `.cart-toggle`. cart.css now leaves
     `visibility` out of the OPEN direction's transition list so the first
     attempt succeeds; this re-attempts on the next frame anyway, because a
     focus() whose result is never checked is exactly how that shipped. */
    var focusDrawer = (attemptsLeft) => {
      drawerA11y()?.focusWithRetry?.(
        drawer?.querySelector?.(".yl-cart-close"),
        () => drawerIsOpen && !!drawer,
        attemptsLeft,
        nextFrame
      );
    };

    /* Whether THIS open took focus and the background, so close undoes exactly
     what open did. */
    var drawerClaimedPage = false;

    var handleDrawerOpened = (deferPostPaint) => {
      if (drawerIsOpen) return;
      drawerIsOpen = true;
      if (a11y?.hasOtherModalDialog?.(drawer)) {
        drawerClaimedPage = false;
        return;
      }
      drawerClaimedPage = true;
      focusDrawer();
      a11y?.setSiblingsInert?.(
        true,
        [drawer, ensureLiveEl(), dispatchLiveEl],
        "data-yl-cart-inert"
      );
      if (!deferPostPaint) {
        syncCartExpressCheckout();
      }
    };

    var handleDrawerClosed = () => {
      postOpenRafToken++;
      pendingStockRefresh = false;
      if (!drawerIsOpen) return;
      drawerIsOpen = false;
      if (!drawerClaimedPage) {
        drawerOpener = null;
        return;
      }
      drawerClaimedPage = false;
      // Inert first: focus() on an element still inside an inert subtree is a
      // no-op, which is the same class of silent failure as the bug above.
      a11y?.setSiblingsInert?.(
        false,
        [drawer, ensureLiveEl(), dispatchLiveEl],
        "data-yl-cart-inert"
      );
      a11y?.restoreFocus
        ? a11y.restoreFocus(drawerOpener, { fallback: [".cart-toggle"] })
        : a11y?.restoreOpener?.(drawerOpener);
      drawerOpener = null;
    };

    /* `opener` is optional -- the element to hand focus back to on close. Left
     out, the element that currently has focus is used, which is right for
     every real path (the cart button, an Add to Cart button). YLCart.open is
     exported as this function, so an accidental Event argument is rejected by
     the typeof-focus test rather than stored. */
    /* cart.css locks page scroll while the drawer is open by hiding <html>'s
     overflow. Where the page has a classic scrollbar -- one that takes up
     width -- hiding it widens the page and everything jumps sideways, so its
     width is measured before the lock goes on and held as padding-right via
     --yl-scroll-gutter for as long as the lock holds (works across Chrome
     160+, Firefox and Safari, where scrollbar-gutter: stable stops reserving
     space once overflow becomes hidden). Where there was no scrollbar (phones,
     overlay scrollbars, short pages) nothing is reserved. */
    var markScrollGutter = () => drawerA11y()?.markScrollGutter?.(root, drawerIsOpen);

    var postOpenRafToken = 0;
    var pendingStockRefresh = false;

    var flushDeferredDrawerWork = (runToken) => {
      var shouldRefreshStock = pendingStockRefresh && drawerIsOpen && state.items.length > 0;
      pendingStockRefresh = false;
      if (!drawerIsOpen || a11y?.hasOtherModalDialog?.(drawer)) return;
      if (runToken === postOpenRafToken) {
        syncDockHeight();
        syncCartExpressCheckout();
        var upsellSlot = footQuery(".yl-cart-upsell-slot");
        if (upsellSlot && state.items.length) {
          var html = upsellHTML();
          if (html && document.createElement) {
            var holder = document.createElement("div");
            holder.innerHTML = html;
            if (holder.firstChild && upsellSlot.parentNode) {
              upsellSlot.parentNode.replaceChild(holder.firstChild, upsellSlot);
            }
          } else if (upsellSlot.parentNode) {
            upsellSlot.parentNode.removeChild(upsellSlot);
          }
        }
      }
      if (shouldRefreshStock) root.YL_REFRESH_STOCK?.();
    };

    var openDrawer = (opener) => {
      markScrollGutter();
      ensureDrawer();
      var deferNonCritical = !drawerIsOpen && isFn(root.requestAnimationFrame);
      render(deferNonCritical ? { deferDockSync: true, deferUpsells: true } : null);
      var h = a11y?.handoffModalDialog?.(drawer);
      if (h?.blocked || a11y?.hasOtherModalDialog?.(drawer)) {
        if (state.items.length) root.YL_REFRESH_STOCK?.();
        return false;
      }
      var p = a11y?.pickOpener?.(opener || h?.opener, drawer) || h?.opener;
      if (p && h?.dialog?.contains?.(p)) p = h.opener || null;
      drawerOpener = p || drawerOpener;
      drawerA11y()?.showPopoverOrAttr?.(drawer);
      handleDrawerOpened(deferNonCritical);
      if (deferNonCritical) {
        var runToken = ++postOpenRafToken;
        pendingStockRefresh = state.items.length > 0;
        root.requestAnimationFrame(() => {
          setTimeout(() => flushDeferredDrawerWork(runToken), 0);
        });
      } else if (state.items.length) {
        root.YL_REFRESH_STOCK?.();
      }
      return true;
    };

    var closeDrawer = () => {
      if (!drawer) return;
      drawerA11y()?.hidePopoverOrAttr?.(drawer);
      handleDrawerClosed();
    };

    var undoNoticeHTML = () => {
      var name = state.undoItem?.item?.name || "item";
      var saved = !!state.undoItem?.saved;
      /* role="status": the notice is a message, and without a role it was a
       bare paragraph assistive tech had no reason to mention. The button is
       a real 44px control (cart.css); it was the browser's default grey
       48x21 chip. */
      return (
        '<p class="yl-cart-storage-notice yl-cart-undo-notice" role="status">' +
        '<span class="yl-cart-undo-text">' +
        escapeHtml(
          saved
            ? tr("tpl.cartSaved", { item: name }, "Saved " + name + " for later.")
            : tr("tpl.cartRemoved", { item: name }, "Removed " + name + ".")
        ) +
        "</span> " +
        '<button type="button" class="yl-cart-undo-btn" data-cart-action="undo">' +
        escapeHtml(tr("cart.undo", "Undo")) +
        "</button></p>"
      );
    };

    var noticeBlockHTML = (withUndo) => {
      var base = state.storageNotice
        ? '<p class="yl-cart-storage-notice">' + escapeHtml(state.storageNotice) + "</p>"
        : withUndo && state.undoItem
          ? undoNoticeHTML()
          : "";
      var r = state.recoveryNotice;
      if (!r) return base;
      return (
        base +
        '<div class="yl-cart-storage-notice yl-cart-recovery" role="status"><p>' +
        escapeHtml(r.h) +
        "</p>" +
        (r.i.length
          ? "<ul>" +
            r.i
              .map(
                (x) =>
                  "<li>" +
                  (x.u
                    ? '<a href="' + escapeHtml(x.u) + '">' + escapeHtml(x.l) + "</a>"
                    : escapeHtml(x.l)) +
                  "</li>"
              )
              .join("") +
            "</ul>"
          : "") +
        "</div>"
      );
    };

    /* A re-render rebuilds the drawer's markup. One that lands while a shopper
     is typing (a promo re-check, the share notice timing out, a live count)
     must leave the field, its text and the caret where they were: the rest
     of a gift note went nowhere (live audit 2026-12-11). */
    var render = (opts) => {
      var da = drawerA11y();
      var cap = da && da.captureFocus && footEl ? da.captureFocus(footEl) : null;
      renderDrawer(opts);
      if (cap && a11y && a11y.restoreFocus) a11y.restoreFocus(cap, { root: footEl });
    };

    var appliedBannerHTML = (wrapCls, icon, code, balCls, bal, note, btnCls, attrs, aria, rm) => {
      return (
        '<div class="yl-cart-giftcard-applied' +
        wrapCls +
        '"><div class="yl-cart-giftcard-applied-info"><span class="yl-cart-giftcard-applied-code">' +
        cartSvg(icon, 14) +
        " " +
        escapeHtml(code) +
        '</span><span class="yl-cart-giftcard-applied-bal' +
        balCls +
        '">' +
        bal +
        "</span>" +
        note +
        '</div><button type="button" class="yl-cart-giftcard-remove' +
        btnCls +
        '"' +
        attrs +
        ' aria-label="' +
        aria +
        '">' +
        rm +
        "</button></div>"
      );
    };

    var appliedGiftCardBannerHTML = (card, opts) => {
      var buyingGC = !!opts?.buyingGC;
      var share = Number(opts?.share) > 0 ? Number(opts.share) : 0;
      var left = tr(
        "tpl.cartCardLeft",
        { amount: money(card.balance) },
        money(card.balance) + " available"
      );
      var balText = buyingGC
        ? tr("cart.giftCardPaused", "Paused — gift cards cannot be used to buy another gift card.")
        : share > 0
          ? money(share) + " applied · " + left
          : left;
      var codeEsc = escapeHtml(card.code);
      return appliedBannerHTML(
        "",
        "gift",
        card.code,
        "",
        balText,
        opts?.showCheckoutNote
          ? '<span class="yl-cart-giftcard-applied-note">Credit applies automatically at checkout</span>'
          : "",
        "",
        ' data-gc-code="' + codeEsc + '"',
        "Remove gift card " + codeEsc,
        "Remove"
      );
    };

    var setSlot = (el, html) => {
      if (!el) return;
      el.innerHTML = html;
      el.style.display = html ? "block" : "none";
    };

    var formatDelta = (d) => {
      d = Number(d) || 0;
      if (!d) return "";
      var a = Math.abs(d);
      return " (" + (d > 0 ? "+" : "-") + (a % 1 === 0 ? "$" + a : money(a)) + ")";
    };

    var bindGcRemove = (container, focusSel, inItems) => {
      if (!container) return;
      [...container.querySelectorAll(GC_REMOVE)].forEach((btn) => {
        btn.addEventListener("click", () => {
          var code = btn.getAttribute("data-gc-code");
          state.appliedGiftCards = code
            ? state.appliedGiftCards.filter((c) => c && c.code !== code)
            : [];
          save();
          render();
          if (inItems) focusQuietly(itemsEl?.querySelector(focusSel));
          else restoreFooterFocus(focusSel);
          announce("Gift card removed");
        });
      });
    };

    var bindCodeInput = (input, btn, draftKey, onSubmit) => {
      if (btn) btn.addEventListener("click", onSubmit);
      if (input) {
        input.addEventListener("input", () => {
          state[draftKey] = input.value || "";
        });
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onSubmit();
          }
        });
      }
    };

    var renderDrawer = (opts) => {
      var deferDockSync = !!(opts && opts.deferDockSync);
      var deferUpsells = !!(opts && opts.deferUpsells);
      if (!deferDockSync && !deferUpsells) postOpenRafToken++;
      ensureDrawer();
      var savedFootScroll =
        drawerIsOpen && footEl
          ? drawerA11y()?.captureScroll?.([footQuery(".yl-cart-foot-scroll"), footEl, drawer])
          : null;
      if (seasonalNoticeEl) {
        var seasonalCfg = siteConf().seasonalNotice;
        var rawSeasonalLink = isStr(seasonalCfg?.link) ? seasonalCfg.link.trim() : "";
        var safeSeasonalLink = rawSeasonalLink ? safeLinkUrl(rawSeasonalLink) : "";
        if (safeSeasonalLink && !/^(\/|([a-z]+:)?\/\/|mailto:|#)/i.test(safeSeasonalLink)) {
          safeSeasonalLink = "/" + safeSeasonalLink.replace(/^(\.\.?\/)+/, "");
        }
        var noticeInner =
          seasonalCfg?.enabled && seasonalCfg.showInCart && seasonalCfg.text
            ? safeSeasonalLink
              ? '<a href="' +
                escapeHtml(safeSeasonalLink) +
                '" class="yl-cart-seasonal-link">' +
                escapeHtml(seasonalCfg.text) +
                "</a>"
              : escapeHtml(seasonalCfg.text)
            : "";
        setSlot(
          seasonalNoticeEl,
          noticeInner
            ? '<div class="yl-cart-seasonal-content">' +
                cartSvg("info", 13, "yl-icon") +
                " <span>" +
                noticeInner +
                "</span></div>"
            : ""
        );
      }
      if (dispatchEl) {
        var dispatchEnabled = siteConf().enableDispatchCountdown !== false;
        var dispatchHasPhysical = state.items.some((it) => !shipsNothing(it));
        var dMsg = "";
        if (dispatchEnabled && dispatchHasPhysical && calculateDispatchStatus) {
          dMsg = calculateDispatchStatus().message;
          setSlot(
            dispatchEl,
            '<div class="yl-cart-dispatch-badge">' +
              cartSvg("truck", 13, "yl-icon") +
              " <span>" +
              escapeHtml(dMsg) +
              "</span></div>"
          );
        } else {
          setSlot(dispatchEl, "");
        }
        if (dispatchLiveEl && dMsg !== lastDispatchMessage) {
          lastDispatchMessage = dMsg;
          dispatchLiveEl.textContent = dMsg;
        }
      }
      syncPromoBanner();
      if (!state.items.length) {
        setSlot(milestonesEl, "");
        var emptyCta = /\/shop\.html$/.test(root.location?.pathname || "")
          ? '<button type="button" class="btn btn-outline btn-sm yl-cart-empty-cta" data-cart-action="close">Keep browsing</button>'
          : '<a class="btn btn-outline btn-sm yl-cart-empty-cta" href="/shop.html">Keep browsing</a>';
        var hasGC = state.appliedGiftCards.length > 0;
        var emptyActionsHTML = hasGC
          ? '<div class="yl-cart-empty-actions">' +
            '<a class="btn btn-primary btn-sm yl-cart-empty-cta yl-cart-empty-bestsellers" href="/shop.html?sort=bestsellers">Browse Bestsellers</a>' +
            emptyCta +
            "</div>"
          : emptyCta;
        var emptyGcHTML = hasGC
          ? state.appliedGiftCards
              .map((c) => appliedGiftCardBannerHTML(c, { showCheckoutNote: true }))
              .join("")
          : "";
        itemsEl.innerHTML =
          '<div class="yl-cart-empty-state' +
          (hasGC ? " yl-cart-empty-state--with-gc" : "") +
          '">' +
          emptyGcHTML +
          noticeBlockHTML(false) +
          '<p class="yl-cart-empty">Your cart is empty.</p>' +
          emptyActionsHTML +
          "</div>";
        if (hasGC) bindGcRemove(itemsEl, ".yl-cart-empty-cta", true);
        footEl.innerHTML = state.undoItem
          ? '<div class="yl-cart-foot-scroll">' + undoNoticeHTML() + "</div>"
          : "";
        if (!deferDockSync) syncDockHeight();
        setExpressTotalDue(0);
        syncCartExpressCheckout();
        updateBadges();
        return;
      }

      var todayEt = todayInEasternCart();
      var linesHTML = state.items
        .map((it, idx) => {
          var key = lineKey(it);
          var uPrice = unitPrice(it, state.items);
          var line = uPrice * it.qty;
          var variantRaw = it.variantLabel ? String(it.variantLabel) : "";
          var variantText = variantRaw ? escapeHtml(variantRaw) : "";
          /* A gift card's "variant" is the Worker's price token ("Preset $42",
           see addItemFromButton), and the line printed it raw: "Variant:
           Preset $42". Say what it is. */
          var isGiftCardAmount =
            String(it.id) === GIFT_CARD_ID &&
            /^Preset \$\d+(?:\.\d{1,2})?$/.test(String(it.variantLabel || "").trim());
          /* What is actually IN this line. A gift set lists the size/scent
           picked for each member (live audit C1) and a build-your-own box
           lists its contents (live audit M9) -- the box used to read only
           "Build-Your-Own Box (3 items)", with the picker already reset, so
           there was no way to check what you had chosen. */
          var lineContents = "";
          var lineBundleChoices = normalizeBundleVariants(it.bundleVariants);
          if (it.id === "custom-box" && isArr(it.boxProductIds)) {
            // Each product in the box, with the scent/size picked for it.
            lineContents = it.boxProductIds
              .map((pid) => {
                var boxed = catalogEntry(pid);
                var picked = lineBundleChoices ? lineBundleChoices[pid] : "";
                return (boxed ? boxed.name : pid) + (picked ? " (" + picked + ")" : "");
              })
              .join(" · ");
          } else if (lineBundleChoices) {
            lineContents = Object.keys(lineBundleChoices)
              .map((pid) => {
                var member = catalogEntry(pid);
                return (member ? member.name : pid) + ": " + lineBundleChoices[pid];
              })
              .join(" · ");
          }
          var activeRule = getActiveRuleForItem(it, state.items);
          var isDiscounted = !!activeRule;
          var baseUnitPrice =
            Math.round(
              Math.max(0, (Number(it.price) || 0) + (Number(it.variantDelta) || 0)) * 100
            ) / 100;

          var badgeLabel = "";
          if (isDiscounted) {
            var rawLabel =
              activeRule.label ||
              activeRule.minQuantity + "+ for " + money(activeRule.unitPrice) + " applied";
            badgeLabel = tr(
              "tpl.cartTier",
              { min: activeRule.minQuantity, price: money(activeRule.unitPrice) },
              rawLabel.includes("applied")
                ? rawLabel
                : rawLabel.replace(/\s*(each|ea)$/i, "") + " applied"
            );
          }

          /* --hide is a border/divider token; as text colour it rendered these
           two lines at roughly 2:1 against the drawer. --paper-dim is the
           site's muted *text* token and clears AA. */
          var recipientText =
            (it.giftRecipientEmail
              ? `<span class="yl-cart-recipient${it.id === GIFT_CARD_ID ? " sr-only" : ""}">${escapeHtml(tr("tpl.cartRecipient", { email: it.giftRecipientEmail }, "For: " + it.giftRecipientEmail))}</span>`
              : "") +
            (it.id === GIFT_CARD_ID
              ? giftRecipientHtml(
                  it.giftRecipientEmail,
                  key,
                  idx,
                  tr("gift.cartRecipientLabel", "Recipient email"),
                  giftRecipientErr(it.giftRecipientEmail)
                )
              : "");
          var deliverHTML =
            it.id === GIFT_CARD_ID && it.giftDeliverOn
              ? dispatch.giftDeliverHtml(it.giftDeliverOn, key, idx, todayEt, escapeHtml)
              : "";

          var prod = catalogEntry(it.id);
          var productHref = "";
          if (it.id && String(it.id).startsWith(TICKET_ID_PREFIX)) {
            productHref = "/events.html";
          } else if (
            it.id &&
            it.id !== "custom-box" &&
            !String(it.id).startsWith("bundle-") &&
            prod
          ) {
            productHref = "/products/" + encodeURIComponent(it.id) + ".html";
          }
          var titleHtml = productHref
            ? '<a class="yl-cart-name yl-cart-name-link" href="' +
              escapeHtml(productHref) +
              '">' +
              escapeHtml(it.name) +
              "</a>"
            : '<span class="yl-cart-name">' + escapeHtml(it.name) + "</span>";

          var variantOpts =
            prod?.variants?.options?.length >= 2 &&
            it.id !== GIFT_CARD_ID &&
            it.id !== "custom-box" &&
            !lineBundleChoices
              ? prod.variants.options
              : null;
          var variantHTML = "";
          if (variantOpts) {
            var soldOutTxt = tr("shop.soldOut", "Sold out");
            var vName = prod.variants.name || "Variant";
            var vAria = tr(
              "tpl.variantFor",
              { variant: vName, product: it.name },
              vName + " for " + it.name
            );
            variantHTML =
              '<span class="yl-select-wrap"><select class="yl-cart-variant-select" name="cart-variant" data-cart-action="variant" data-key="' +
              escapeHtml(key) +
              '" aria-label="' +
              escapeHtml(vAria) +
              '">' +
              variantOpts
                .map((opt) => {
                  var so = isOptionSoldOut(opt);
                  var label =
                    opt.label + formatDelta(opt.priceDelta) + (so ? " (" + soldOutTxt + ")" : "");
                  return (
                    '<option value="' +
                    escapeHtml(opt.label) +
                    '"' +
                    (opt.label === it.variantLabel ? " selected" : "") +
                    (so ? " disabled" : "") +
                    ">" +
                    escapeHtml(label) +
                    "</option>"
                  );
                })
                .join("") +
              "</select></span>";
          } else if (variantText) {
            variantHTML =
              '<span class="yl-cart-variant">' +
              (isGiftCardAmount
                ? escapeHtml(
                    tr(
                      "tpl.cartGiftCardAmount",
                      { amount: money(uPrice) },
                      "Amount: " + money(uPrice)
                    )
                  )
                : escapeHtml(
                    tr("tpl.cartVariant", { variant: variantRaw }, "Variant: " + variantRaw)
                  )) +
              "</span>";
          }
          var canSave = !!(prod && it.id !== GIFT_CARD_ID && it.id !== "custom-box");
          var saveLbl = canSave ? tr("cart.saveForLater", "Save for later") : "";
          var activeLang = root.YL_TRANSLATOR?.getCurrentLanguage?.() || "en";
          var saveLocalizedAttr =
            activeLang && activeLang !== "en"
              ? ' data-yl-localized="' + escapeHtml(activeLang) + '"'
              : "";
          var saveBtnHTML = canSave
            ? '<button type="button" class="yl-cart-save-btn" data-cart-action="save" data-key="' +
              escapeHtml(key) +
              '"' +
              saveLocalizedAttr +
              ' aria-label="' +
              escapeHtml(saveLbl + ": " + it.name) +
              '">' +
              escapeHtml(saveLbl) +
              "</button>"
            : "";

          return (
            '<div class="yl-cart-line yl-cart-item">' +
            '<img class="yl-cart-thumb" src="' +
            escapeHtml(rootRelativeImage(it.image)) +
            '" alt="" width="60" height="60" loading="lazy">' +
            '<div class="yl-cart-details">' +
            '<div class="yl-cart-title-row">' +
            titleHtml +
            '<button type="button" class="yl-cart-remove" data-cart-action="remove" data-key="' +
            escapeHtml(key) +
            '" aria-label="Remove item">' +
            cartSvg("trash", 14, "yl-icon") +
            "</button>" +
            "</div>" +
            variantHTML +
            (lineContents
              ? '<span class="yl-cart-variant yl-cart-line-contents">' +
                escapeHtml(lineContents) +
                "</span>"
              : "") +
            (recipientText || "") +
            deliverHTML +
            (isDiscounted
              ? '<span class="yl-cart-badge">' + escapeHtml(badgeLabel) + "</span>"
              : "") +
            '<div class="yl-cart-actions-row">' +
            '<div class="yl-cart-qty-pill">' +
            '<button type="button" data-cart-action="dec" data-key="' +
            escapeHtml(key) +
            '" aria-label="Decrease quantity">-</button>' +
            '<span class="yl-cart-qty-val">' +
            escapeHtml(it.qty) +
            "</span>" +
            '<button type="button" data-cart-action="inc" data-key="' +
            escapeHtml(key) +
            '" aria-label="Increase quantity"' +
            ((lineRoom) =>
              lineRoom !== null && it.qty >= lineRoom ? ' aria-disabled="true"' : "")(
              roomFor(state.items, it, it.maxQty)
            ) +
            ">+</button>" +
            "</div>" +
            '<div class="yl-cart-price-block">' +
            (isDiscounted
              ? '<div class="yl-cart-price-discount-row"><s class="yl-cart-price-strike">' +
                money(baseUnitPrice * it.qty) +
                '</s><span class="yl-cart-line-total">' +
                money(line) +
                "</span></div>"
              : '<span class="yl-cart-line-total">' + money(line) + "</span>") +
            (it.qty > 1 || isDiscounted
              ? '<span class="yl-cart-unit-price">' +
                tr("tpl.cartEach", { price: money(uPrice) }, money(uPrice) + " ea") +
                "</span>"
              : "") +
            "</div>" +
            "</div>" +
            saveBtnHTML +
            "</div>" +
            "</div>"
          );
        })
        .join("");

      var sub = subtotal(state.items);
      var physSub = physicalSubtotal(state.items);
      /* A gift-card-only cart has nothing to ship: no milestone bar, no
       pickup toggle, no dispatch countdown (verify-B H-5). */
      var hasPhysical = state.items.some((it) => !shipsNothing(it));
      /* The free pocket salve the Worker adds at checkout, as the last line of
       the order it belongs to. Deliberately NOT a .yl-cart-line: it has no
       quantity, no remove button and no key, and nothing that counts or
       walks the shopper's own lines should ever see it. */
      var freeGift = hasPhysical ? freeGiftFor(physSub) : null;
      var freeGiftHTML = "";
      if (freeGift) {
        var decGift = state.declineFreeGift;
        var giftNameHtml = '<span class="yl-cart-name">' + escapeHtml(freeGift.name) + "</span>";
        var giftInner;
        if (decGift) {
          giftInner =
            giftNameHtml +
            '<span class="yl-cart-variant">' +
            escapeHtml(tr("cart.freeGiftDeclined", "Opted out — not included in your order.")) +
            "</span>";
        } else {
          var selGift = selectedFreeGiftOption(freeGift);
          var ing = selGift ? selGift.ingredients.join(", ") : "";
          var allergenLabels = {
            "tree-nuts": tr("cart.allergenTreeNuts", "Contains Tree Nuts (Almond Oil)"),
            beeswax: tr("cart.allergenBeeswax", "Contains Beeswax"),
            "essential-oils": tr("cart.allergenEssentialOils", "Contains Essential Oils"),
            lanolin: tr("cart.allergenLanolin", "Contains Lanolin"),
            "baking-soda": tr("cart.allergenBakingSoda", "Contains Baking Soda"),
            sls: tr("cart.allergenSls", "Contains SLS")
          };
          giftInner =
            '<div class="yl-cart-title-row">' +
            giftNameHtml +
            '<span class="yl-cart-line-total yl-cart-gift-price">' +
            escapeHtml(tr("cart.shippingFree", "Free")) +
            "</span></div>" +
            (selGift
              ? '<span class="yl-select-wrap yl-select-wrap-block"><select class="yl-cart-variant-select yl-cart-gift-select" name="free_gift_formula" data-cart-action="free-gift-select" aria-label="' +
                escapeHtml(tr("cart.freeGiftFormulaLabel", "Choose free salve formula")) +
                '">' +
                freeGift.options
                  .map(
                    (o) =>
                      '<option value="' +
                      escapeHtml(o.id) +
                      '"' +
                      (o.id === selGift.id ? " selected" : "") +
                      ">" +
                      escapeHtml(o.name) +
                      "</option>"
                  )
                  .join("") +
                "</select></span>" +
                (selGift.allergens.length
                  ? '<div class="yl-cart-gift-allergens">' +
                    selGift.allergens
                      .map(
                        (a) =>
                          '<span class="yl-cart-allergen-tag" data-allergen="' +
                          escapeHtml(a) +
                          '">' +
                          escapeHtml(allergenLabels[a] || a) +
                          "</span>"
                      )
                      .join("") +
                    "</div>"
                  : "") +
                (ing || selGift.ingredientsNote
                  ? '<details class="yl-cart-gift-ing"><summary>' +
                    escapeHtml(tr("cart.freeGiftIngredients", "Ingredients")) +
                    "</summary>" +
                    (ing ? "<p>" + escapeHtml(ing) + "</p>" : "") +
                    (selGift.ingredientsNote
                      ? '<p class="yl-cart-gift-note">' +
                        escapeHtml(selGift.ingredientsNote) +
                        "</p>"
                      : "") +
                    "</details>"
                  : "")
              : '<span class="yl-cart-variant">' +
                escapeHtml(tr("cart.freeGiftNote", "Added to your order at checkout.")) +
                "</span>");
        }
        freeGiftHTML =
          '<div class="yl-cart-gift-line' +
          (decGift ? " is-declined" : "") +
          '"><span class="yl-cart-thumb yl-cart-gift-thumb" aria-hidden="true">' +
          cartSvg("gift", 26, "", "1.6") +
          '</span><div class="yl-cart-details">' +
          giftInner +
          '<button type="button" class="yl-cart-save-btn yl-cart-gift-toggle" data-cart-action="' +
          (decGift ? "restore" : "decline") +
          '-free-gift">' +
          escapeHtml(
            decGift
              ? tr("cart.freeGiftRestore", "Add back")
              : tr("cart.freeGiftDecline", "No thanks, skip free gift")
          ) +
          "</button></div></div>";
      }
      itemsEl.innerHTML = linesHTML + freeGiftHTML;
      var milestoneStatus = calculateMilestoneStatus(
        physSub,
        getShippingMilestones(),
        state.isPickup
      );
      var shipHTML = "";
      if (milestoneStatus.message && hasPhysical) {
        var pinsHTML = "";
        if (milestoneStatus.milestones && milestoneStatus.maxThreshold > 0) {
          pinsHTML = milestoneStatus.milestones
            .map((m) => {
              var pinPos = Math.min(
                100,
                Math.max(0, (m.threshold / milestoneStatus.maxThreshold) * 100)
              );
              var rawReward = String(m.reward || "");
              var isReached =
                (state.isPickup && (m.icon === "truck" || /shipping/i.test(rawReward))) ||
                physSub >= m.threshold;
              var pinIcon = cartSvg(
                { gift: "gift", sparkle: "sparkle", heart: "heart" }[m.icon] || "truck",
                12
              );
              var isFreeShip = /^Free\s+Tracked\s+Shipping$/i.test(rawReward);
              var isSalve = /^Free\s+Handcrafted\s+Pocket\s+Salve$/i.test(rawReward);
              var rewardTitle = isFreeShip
                ? tr("cart.freeTrackedShipping", rawReward)
                : isSalve
                  ? tr("cart.freePocketSalve", rawReward)
                  : rawReward;
              var shortLabel = isFreeShip
                ? tr("cart.milestoneFreeShipping", "Free shipping")
                : isSalve
                  ? tr("cart.milestoneFreePocketSalve", "Free Pocket Salve")
                  : /^Free\s+Handcrafted\s+/i.test(rawReward)
                    ? tr(
                        "tpl.cartMilestoneFreeItem",
                        { item: rawReward.replace(/^Free\s+Handcrafted\s+/i, "") },
                        rawReward.replace(/^Free\s+Handcrafted\s+/i, "Free ")
                      )
                    : rawReward;
              return (
                '<div class="yl-cart-milestone-pin' +
                (isReached ? " is-reached" : "") +
                '" style="left:' +
                pinPos.toFixed(2) +
                '%" title="' +
                escapeHtml(rewardTitle) +
                '">' +
                pinIcon +
                "<span>$" +
                m.threshold +
                "</span>" +
                (shortLabel
                  ? '<span class="yl-cart-milestone-label">' + escapeHtml(shortLabel) + "</span>"
                  : "") +
                "</div>"
              );
            })
            .join("");
        }

        var headerIcon = state.isPickup
          ? cartSvg("pin", 14)
          : milestoneStatus.isAllUnlocked
            ? cartSvg("check", 14)
            : milestoneStatus.nextMilestone?.icon === "gift"
              ? cartSvg("gift", 14)
              : cartSvg("truck", 14);

        shipHTML =
          '<div class="yl-cart-milestones yl-cart-ship" role="progressbar" aria-valuenow="' +
          physSub +
          '" aria-valuemin="0" aria-valuemax="' +
          milestoneStatus.maxThreshold +
          '" aria-label="Shipping and reward milestones">' +
          '<div class="yl-cart-milestones-msg yl-cart-ship-msg">' +
          headerIcon +
          " " +
          escapeHtml(milestoneStatus.message) +
          "</div>" +
          '<div class="yl-cart-milestones-track yl-cart-ship-bar">' +
          '<div class="yl-cart-milestones-fill" style="width:' +
          milestoneStatus.progressPercent +
          '%"></div>' +
          pinsHTML +
          "</div>" +
          "</div>";
      }
      setSlot(milestonesEl, shipHTML);

      var siteCfg = siteConf();
      var enableGiftOrders = siteCfg.enableGiftOrders !== false;
      var enableShareCart = siteCfg.enableShareCart !== false;

      /* Alt-Points credit server-side on paid orders; show whole-dollar preview
       or the live vault/redemption panel when an orders session is active. */
      var loyalty = getLoyaltyConfig();
      var loyaltyHTML = "";
      var ordersSess = loyalty.enabled ? getOrdersSessionToken() : "";
      var lvCtx = null;
      if (loyalty.enabled) {
        var promoOff =
          siteCfg.enablePromoCodes !== false && state.appliedPromo && !buyingGiftCard()
            ? promoDiscountFor(state.appliedPromo, sub)
            : 0;
        var gcGoodsOff = buyingGiftCard()
          ? 0
          : Math.min(Math.max(0, sub - promoOff), gcBalanceCents() / 100);
        var netGoods = Math.max(0, sub - promoOff - gcGoodsOff);
        var earnedPts = loyaltyPointsForCents(Math.round(netGoods * 100), loyalty);
        var earnHtml = "";
        if (earnedPts > 0) {
          var ptsLabel = earnedPts === 1 ? loyalty.singular : loyalty.name;
          earnHtml =
            '<div class="yl-cart-loyalty-earn"><span class="yl-cart-loyalty-earn-text">' +
            escapeHtml(
              tr(
                "tpl.cartLoyaltyEarn",
                { emoji: loyalty.emoji, points: "__PTS__", unit: ptsLabel },
                loyalty.emoji + " This order earns __PTS__ " + ptsLabel
              )
            ).replace("__PTS__", '<strong id="yl-cart-earn-points">' + earnedPts + "</strong>") +
            "</span></div>";
        }
        if (ordersSess || state.loyaltySignInOpen) {
          lvCtx = {
            sessionToken: ordersSess,
            signInOpen: !ordersSess && !!state.loyaltySignInOpen,
            earnHtml,
            loyalty,
            appliedPromo: state.appliedPromo,
            promosAllowed: siteCfg.enablePromoCodes !== false && !buyingGiftCard(),
            escapeHtml,
            tr,
            render,
            applyPromoCode,
            removePromo,
            redeemLoyaltyPoints,
            onSession: onLoyaltySession
          };
        }
        var loyaltySignInLoadErr = () =>
          tr(
            "tpl.cartLoyaltySignInLoadFailed",
            { unit: loyalty.name },
            "Could not open " + loyalty.name + " sign-in right now. Try again."
          );
        if (lvCtx && root.YL_LOYALTY_DRAWER) {
          loyaltyHTML = root.YL_LOYALTY_DRAWER.renderHTML(lvCtx) || "";
        } else if (lvCtx && !state.loyaltyLoading) {
          state.loyaltyLoading = true;
          loadModule("loyalty-drawer", "YL_LOYALTY_DRAWER").then(
            (m) => {
              state.loyaltyLoading = false;
              if (ordersSess) {
                if (m && isFn(m.ensureLoaded)) m.ensureLoaded(lvCtx);
              } else if (m && isFn(m.openSignIn)) {
                m.openSignIn(lvCtx);
              } else {
                state.loyaltySignInOpen = false;
                state.loyaltyLoadError = loyaltySignInLoadErr();
                render();
                if (drawerIsOpen) restoreFooterFocus(".yl-cart-loyalty-signin");
              }
            },
            () => {
              state.loyaltyLoading = false;
              if (!ordersSess) {
                state.loyaltySignInOpen = false;
                state.loyaltyLoadError = loyaltySignInLoadErr();
                render();
                if (drawerIsOpen) restoreFooterFocus(".yl-cart-loyalty-signin");
              }
            }
          );
        }
        if (!loyaltyHTML && earnHtml) {
          var lang = root.YL_TRANSLATOR?.getCurrentLanguage?.();
          loyaltyHTML =
            '<div class="yl-cart-loyalty-card"' +
            (lang && lang !== "en" ? ' data-yl-localized="' + escapeHtml(lang) + '"' : "") +
            ">" +
            earnHtml +
            '<div class="yl-cart-loyalty-summary"><span>' +
            escapeHtml(
              tr(
                "tpl.cartLoyaltyRate",
                { unit: loyalty.name },
                "100 " + loyalty.name + " = $5 off code emailed automatically."
              )
            ) +
            "</span>" +
            (ordersSess
              ? ""
              : ' <button type="button" class="yl-cart-loyalty-signin"' +
                (state.loyaltyLoading ? " disabled" : "") +
                ">" +
                escapeHtml(tr("loyalty.signInToRedeem", "Sign in to redeem")) +
                "</button>") +
            "</div>" +
            (!ordersSess && state.loyaltyLoadError
              ? '<p class="yl-cart-lv-err" role="alert">' +
                escapeHtml(state.loyaltyLoadError) +
                "</p>"
              : "") +
            "</div>";
        }
      }

      var activeOpts = [];
      if (state.appliedGiftCards.length) {
        activeOpts.push(
          state.appliedGiftCards.length > 1
            ? tr(
                "tpl.cartOptGiftCards",
                { count: state.appliedGiftCards.length },
                "Gift cards (" + state.appliedGiftCards.length + ")"
              )
            : tr("cart.optGiftCard", "Gift card")
        );
      }
      if (state.appliedPromo) activeOpts.push(tr("cart.optPromo", "Promo"));
      if (state.isGiftOrder || (state.giftMessage && state.giftMessage.trim())) {
        activeOpts.push(tr("cart.optGift", "Gift"));
      }
      if (hasPhysical && state.isPickup) activeOpts.push(tr("cart.optPickup", "Pickup"));
      var hasActiveOption =
        activeOpts.length > 0 || state.giftCardOpen || state.promoOpen || !!state.shareCartNotice;
      var optionsExpanded = state.optionsOpen === null ? hasActiveOption : !!state.optionsOpen;

      var pickupHTML = "";
      if (siteCfg.enableLocalPickup === false) {
        state.isPickup = false;
        state.pickupMarket = "";
      } else {
        var eventsLoaded = !!(root.YL_EVENTS && isArr(root.YL_EVENTS.upcoming));
        var upcomingEvts = upcomingPickupEvents();

        if (eventsLoaded && !upcomingEvts.length) {
          state.isPickup = false;
          state.pickupMarket = "";
        } else {
          /* Resolve the selected market first: the option list marks its selection
           from state.pickupMarket, so defaulting afterwards rendered a list with
           nothing selected while state claimed a market. */
          if (!state.pickupMarket) {
            /* Default to the first open market, not a ticketed workshop: a
             private, ticket-only evening was the pre-selected pickup spot
             for anyone who just ticked the box (2026-12 audit). A workshop
             is still on the list for a ticket holder to pick. */
            var openMarket =
              upcomingEvts.filter((evt) => evt && !evt.ticketUrl && !isNum(evt.price))[0] ||
              upcomingEvts[0];
            state.pickupMarket = openMarket ? pickupLabelFor(openMarket) : FALLBACK_PICKUP_LABEL;
          }

          /* Value: the canonical label. Text: the market and its date (see
           pickupOptionText). The day, hours and town of whichever market is
           selected go in the detail line under the select. */
          var selectedPickupEvt = null;
          var optionsHTML = upcomingEvts
            .map((evt) => {
              var label = pickupLabelFor(evt);
              if (state.pickupMarket === label) selectedPickupEvt = evt;
              return (
                '<option value="' +
                escapeHtml(label) +
                '"' +
                (state.pickupMarket === label ? " selected" : "") +
                ">" +
                escapeHtml(pickupOptionText(evt)) +
                "</option>"
              );
            })
            .join("");
          /* With nothing chosen yet the browser shows the first option, so
           that is the market the detail line describes. */
          var pickupDetail = pickupDetailFor(selectedPickupEvt || upcomingEvts[0] || null);

          if (!optionsHTML) {
            optionsHTML =
              '<option value="' +
              escapeHtml(FALLBACK_PICKUP_LABEL) +
              '" selected>' +
              escapeHtml(FALLBACK_PICKUP_LABEL) +
              "</option>";
          }

          pickupHTML =
            '<div class="yl-cart-pickup-wrap' +
            (state.isPickup ? " is-active" : "") +
            '">' +
            '<label class="yl-cart-pickup-label" for="yl-cart-pickup-checkbox">' +
            '<input type="checkbox" name="pickup" id="yl-cart-pickup-checkbox"' +
            (state.isPickup ? " checked" : "") +
            ">" +
            '<span class="yl-cart-pickup-custom-check" aria-hidden="true"></span>' +
            '<div class="yl-cart-pickup-text">' +
            '<span class="yl-cart-pickup-title">Local Market Pick-up (Free)</span>' +
            '<span class="yl-cart-pickup-sub">Skip shipping &amp; collect at our next market booth</span>' +
            "</div>" +
            "</label>" +
            '<div id="yl-cart-pickup-select-container" class="yl-cart-pickup-select-container"' +
            (state.isPickup ? ' style="display: block;"' : ' style="display: none;"') +
            ">" +
            '<label for="yl-cart-pickup-select" class="yl-cart-pickup-select-label">Choose Upcoming Market Location:</label>' +
            '<div class="yl-cart-select-wrap">' +
            '<select id="yl-cart-pickup-select" name="pickup_location" class="yl-cart-pickup-select" aria-describedby="yl-cart-pickup-detail">' +
            optionsHTML +
            "</select>" +
            "</div>" +
            '<p class="yl-cart-pickup-detail" id="yl-cart-pickup-detail">' +
            '<span class="yl-cart-pickup-when">' +
            escapeHtml(pickupDetail.when) +
            "</span> " +
            '<span class="yl-cart-pickup-where">' +
            escapeHtml(pickupDetail.where) +
            "</span>" +
            "</p>" +
            "</div>" +
            "</div>";
        }
      }

      var volumeNudgesHTML;
      var allRules = getVolumePricingRules();
      var nudgeMessages = [];
      for (var rIdx = 0; rIdx < allRules.length; rIdx++) {
        var rule = allRules[rIdx];
        var count = ruleQualifyingCount(rule, state.items);
        var minQ = isNum(rule.minQuantity) ? rule.minQuantity : 2;
        /* Both of these come from products.json shop.volumePricing, which is
         CMS-editable, so they are untrusted text like any other content
         field -- not markup. */
        var catNoun =
          rule.category === "salves"
            ? tr("cart.catSalve", "salve")
            : rule.category === "soaks"
              ? tr("cart.catSoak", "soak")
              : String(rule.category || "");
        var variantPart = rule.qualifyingVariant ? String(rule.qualifyingVariant) + " " : "";
        var priceFormatted = money(rule.unitPrice);

        if (count > 0 && count < minQ) {
          var needed = minQ - count;
          var pluralUnit =
            minQ === 2
              ? tr("cart.both", "both")
              : tr("tpl.allN", { n: String(minQ) }, "all " + minQ);
          nudgeMessages.push(
            '<div class="yl-cart-salve-nudge">' +
              cartSvg("leaf", 13) +
              " <strong>" +
              escapeHtml(tr("cart.mixMatchLabel", "Mix & Match:")) +
              "</strong> " +
              escapeHtml(
                tr(
                  "tpl.mixMatchNeed",
                  {
                    needed: String(needed),
                    item: variantPart + catNoun,
                    all: pluralUnit,
                    price: priceFormatted
                  },
                  "Add " +
                    needed +
                    " more " +
                    variantPart +
                    catNoun +
                    " to get " +
                    pluralUnit +
                    " for " +
                    priceFormatted +
                    " each!"
                )
              ) +
              "</div>"
          );
        } else if (count >= minQ) {
          /* Name the NEXT perk, whatever it is: once the $40 tier is reached
           this line kept saying "for FREE SHIPPING!" while the meter beside
           it was already counting toward the free pocket salve. */
          var nextPerk = milestoneStatus.nextMilestone?.reward
            ? milestoneStatus.nextMilestone.reward
            : tr("cart.freeShippingLower", "free shipping");
          var shipExtra =
            milestoneStatus.remaining > 0 && !state.isPickup && milestoneStatus.maxThreshold > 0
              ? " · " +
                tr(
                  "tpl.mixMatchNext",
                  { amount: money(milestoneStatus.remaining), perk: nextPerk },
                  "Add " + money(milestoneStatus.remaining) + " for " + nextPerk + "!"
                )
              : "";
          nudgeMessages.push(
            '<div class="yl-cart-salve-nudge yl-cart-salve-nudge-active">' +
              cartSvg("star", 13) +
              " <strong>" +
              escapeHtml(tr("cart.mixMatchLabel", "Mix & Match:")) +
              "</strong> " +
              escapeHtml(
                tr(
                  "tpl.mixMatchApplied",
                  { price: priceFormatted, item: variantPart + catNoun },
                  priceFormatted + "/ea " + variantPart + catNoun + " volume tier applied!"
                ) + shipExtra
              ) +
              "</div>"
          );
        }
      }
      volumeNudgesHTML = nudgeMessages.join("");

      /* The note is "for the packing slip", and a cart of gift cards or
       workshop tickets has no parcel to put one in. (A gift card carries its
       own message to its recipient.) The tick itself is kept in state, so
       adding something that ships brings it back as the shopper left it. */
      var giftOrderHTML = "";
      var gwCfg = giftWrapConfig();
      if (enableGiftOrders && hasPhysical) {
        var giftOpt = renderGiftOptionRow;
        giftOrderHTML =
          '<div class="yl-cart-giftorder-wrap' +
          (state.isGiftOrder ? " is-active" : "") +
          '">' +
          '<label class="yl-cart-giftorder-label" for="yl-cart-giftorder-checkbox">' +
          '<input type="checkbox" id="yl-cart-giftorder-checkbox" name="gift_order"' +
          (state.isGiftOrder ? " checked" : "") +
          '><span class="yl-cart-giftorder-title">' +
          cartSvg("gift", 14) +
          " This order is a gift</span></label>" +
          '<div class="yl-cart-giftmessage-container"' +
          (state.isGiftOrder ? ' style="display: block;"' : ' style="display: none;"') +
          ">" +
          giftOpt(
            "yl-cart-hideprices-checkbox",
            "hide_prices",
            state.hidePrices !== false,
            "Hide prices on packing slip",
            "Recipient receives a price-free gift slip, even without a note."
          ) +
          (gwCfg
            ? giftOpt(
                "yl-cart-giftwrap-checkbox",
                "gift_wrap",
                state.giftWrap,
                escapeHtml(gwCfg.label),
                gwCfg.description ? escapeHtml(gwCfg.description) : "",
                "+" + money(gwCfg.price)
              )
            : "") +
          '<label class="yl-gift-note-lbl" for="yl-cart-giftmessage-input">Gift note (optional)</label>' +
          '<textarea id="yl-cart-giftmessage-input" name="gift_message" class="yl-cart-giftmessage-input" placeholder="Add a free gift note for the packing slip (Max 500 characters)…" maxlength="500" rows="2">' +
          escapeHtml(state.giftMessage || "") +
          "</textarea></div></div>";
      }

      var totals = cartTotals();
      var giftWrapCost = totals.giftWrapCost || 0;
      var shippingCost = totals.shippingCost;
      var gcShares = totals.gcShares || [];
      var buyingGC = totals.buyingGiftCard;
      var enablePromoCodes = totals.promoEnabled;
      var promoDiscount = totals.promoDiscount;
      var estimatedTotal = totals.estimatedTotal;
      if (totals.promoActive) schedulePromoRevalidate();

      var gcIcon = cartSvg("gift", 14);
      var gcRowsHTML = state.appliedGiftCards
        .map((card, idx) => {
          return appliedGiftCardBannerHTML(card, {
            buyingGC: buyingGC,
            share: gcShares[idx] ? gcShares[idx].applied : 0
          });
        })
        .join("");
      var codeFormHTML = (open, isPromo, ph, max, aria, draft, err, loading, hint) => {
        var k = isPromo ? "promo" : "giftcard";
        var x = (s) => (isPromo ? " yl-cart-promo-" + s : "");
        var msgId = "yl-cart-" + k + "-msg";
        return (
          '<div class="yl-cart-giftcard-form' +
          x("form") +
          '" style="display:' +
          (open ? "flex" : "none") +
          ';"><div class="yl-cart-giftcard-input-row"><input type="text" id="yl-cart-' +
          k +
          '-input" name="' +
          (isPromo ? "promo_code" : "gift_card_code") +
          '" class="yl-cart-giftcard-input' +
          x("input") +
          '" placeholder="' +
          ph +
          '" maxlength="' +
          max +
          '" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="' +
          aria +
          '" value="' +
          escapeHtml(draft || "") +
          '"' +
          (err ? ' aria-invalid="true" aria-describedby="' + msgId + '"' : "") +
          '><button type="button" class="yl-cart-giftcard-btn' +
          x("btn") +
          '"' +
          (loading ? " disabled" : "") +
          ">" +
          (loading ? tr("cart.checking", "Checking…") : tr("cart.apply", "Apply")) +
          "</button></div>" +
          (hint || "") +
          (err
            ? '<div class="yl-cart-giftcard-msg' +
              x("msg") +
              '" id="' +
              msgId +
              '" role="alert">' +
              escapeHtml(err) +
              "</div>"
            : "") +
          "</div>"
        );
      };

      var gcFormHTML =
        state.appliedGiftCards.length < MAX_GIFT_CARDS
          ? '<button type="button" class="yl-cart-giftcard-toggle" aria-expanded="' +
            (state.giftCardOpen ? "true" : "false") +
            '">' +
            gcIcon +
            (state.appliedGiftCards.length ? " Add another gift card" : " Add gift card") +
            "</button>" +
            (!state.appliedGiftCards.length || state.giftCardOpen
              ? codeFormHTML(
                  state.giftCardOpen,
                  false,
                  "YALL-XXXX-XXXX-XXXX",
                  24,
                  "Gift card code",
                  state.giftCardDraft,
                  state.giftCardError,
                  state.giftCardLoading
                )
              : "")
          : "";
      var giftCardHTML = '<div class="yl-cart-giftcard-wrap">' + gcRowsHTML + gcFormHTML + "</div>";

      var promoHTML = enablePromoCodes
        ? promoSectionHTML(siteCfg, promoDiscount, codeFormHTML)
        : "";
      var codesHTML = '<div class="yl-cart-codes">' + giftCardHTML + promoHTML + "</div>";

      var gcDiscountLinesHTML = gcShares
        .filter((s) => s.applied > 0)
        .map(
          (s) =>
            '<div class="yl-cart-discount-line"><span>' +
            tr("cart.giftCardDiscount", "Gift Card Discount") +
            " (" +
            escapeHtml(s.code) +
            ")</span><strong>-" +
            money(s.applied) +
            "</strong></div>"
        )
        .join("");
      var breakdownHTML =
        '<div class="yl-cart-breakdown">' +
        '<div class="yl-cart-subtotal"><span>Subtotal</span><strong>' +
        money(sub) +
        "</strong></div>" +
        (giftWrapCost > 0
          ? '<div class="yl-cart-subtotal yl-cart-total-giftwrap"><span>Gift wrap</span><strong>' +
            money(giftWrapCost) +
            "</strong></div>"
          : "") +
        '<div class="yl-cart-subtotal yl-cart-total-shipping"><span>Shipping</span><strong>' +
        (shippingCost > 0 ? money(shippingCost) : escapeHtml(tr("cart.shippingFree", "Free"))) +
        "</strong></div>" +
        (promoDiscount > 0
          ? '<div class="yl-cart-discount-line yl-cart-promo-line"><span>' +
            escapeHtml(
              tr(
                "tpl.promoDiscountLine",
                { code: state.appliedPromo.code },
                "Promo code (" + state.appliedPromo.code + ")"
              )
            ) +
            "</span><strong>-" +
            money(promoDiscount) +
            "</strong></div>"
          : "") +
        gcDiscountLinesHTML +
        "</div>";
      /* "Total Due" promised a final number this page cannot know: sales tax
       is calculated by Stripe against the address collected at checkout. */
      var estimatedTotalHTML =
        '<div class="yl-cart-subtotal yl-cart-total-due"><span>Estimated total (before tax)</span><strong>' +
        money(estimatedTotal) +
        "</strong></div>";

      var shareCartHTML = "";
      if (enableShareCart) {
        shareCartHTML =
          '<div class="yl-cart-share-wrap">' +
          /* No aria-label: "Share cart link" hid the visible "Share Cart with
           Friend" (and the "copied" notice that replaces it) from anyone
           using voice control, which addresses a button by what it shows
           (WCAG 2.5.3; axe label-content-name-mismatch, surfaced once the
           footer had room to show this button). */
          '<button type="button" class="yl-cart-share-btn">' +
          cartSvg("share", 13, "yl-icon") +
          " " +
          (state.shareCartNotice || "Share Cart with Friend") +
          "</button>" +
          "</div>";
      }

      /* Two regions. `.yl-cart-foot-scroll` holds everything a shopper scrolls
       to, in the order a shopper decides things: what changes the price
       (codes, pick-up), then the gift note, then what is on offer (the
       shipping meter, upsells, rewards), then Share Cart and the fine print.
       `.yl-cart-foot-dock` holds only what must never scroll away: the money
       (Subtotal, Shipping, discounts, the estimated total) and Checkout, plus
       a transient storage/undo notice and a checkout error. The dock once
       carried Share Cart and the note too -- ~289px pinned inside a footer
       capped at 62dvh -- which left the scroll area 12px tall on a landscape
       phone and 49px on an iPhone SE, so pick-up, the gift note and both code
       fields were effectively unreachable (red team, 2026-10-09). Nothing
       interactive belongs in it except Checkout and Undo. cart.css gives the
       scroll area a floor on a desktop-sized drawer; on a phone it drops the
       split entirely for one drawer-wide scroller with the dock pinned. */
      var trustBadgesHTML =
        '<div class="yl-cart-trust-badges" role="group" aria-label="Accepted payment methods">' +
        ["Apple Pay", "Google Pay", "Link", "Cards"]
          .map((b) => '<span class="yl-pay-badge">' + b + "</span>")
          .join("") +
        '<span class="yl-pay-trust-copy">Secure checkout via Stripe</span></div>';

      var orderOptionsHTML =
        '<div class="yl-cart-options-wrap' +
        (optionsExpanded ? " is-open" : "") +
        '">' +
        '<button type="button" class="yl-cart-options-toggle" aria-expanded="' +
        (optionsExpanded ? "true" : "false") +
        '" aria-controls="yl-cart-options-panel">' +
        '<span class="yl-cart-options-head">' +
        '<span class="yl-cart-options-title">' +
        escapeHtml(tr("cart.optionsTitle", "Order options & codes")) +
        "</span>" +
        '<span class="yl-cart-options-sub">' +
        escapeHtml(tr("cart.optionsSub", "Gift card, promo, gift note, pickup, share")) +
        "</span>" +
        "</span>" +
        (activeOpts.length
          ? '<span class="yl-cart-options-badge">' + escapeHtml(activeOpts.join(" · ")) + "</span>"
          : "") +
        cartSvg("chevron", 14, "yl-cart-options-chevron") +
        "</button>" +
        '<div class="yl-cart-options-panel" id="yl-cart-options-panel"' +
        (optionsExpanded ? "" : " hidden") +
        ">" +
        (codesHTML + (hasPhysical ? pickupHTML : "") + giftOrderHTML + shareCartHTML) +
        "</div>" +
        "</div>";

      var scrollHTML =
        loyaltyHTML +
        orderOptionsHTML +
        volumeNudgesHTML +
        (deferUpsells ? '<div class="yl-cart-upsell-slot"></div>' : upsellHTML()) +
        '<p class="yl-cart-note">Shipping &amp; sales tax finalized at checkout.</p>';
      var dockHeadHTML =
        noticeBlockHTML(true) +
        breakdownHTML +
        estimatedTotalHTML +
        /* A checkout error goes HERE, above the button. It used to be appended
         after it, which grew the dock upward and moved Checkout 69px out
         from under the finger that had just pressed it. */
        '<div class="yl-cart-error-slot"></div>' +
        '<button type="button" class="btn btn-primary btn-block yl-cart-checkout"' +
        (isCheckoutBusy() ? " disabled" : "") +
        ">" +
        escapeHtml(checkoutButtonLabel()) +
        "</button>";
      var scrollEl = footQuery(".yl-cart-foot-scroll");
      var dockEl = footQuery(".yl-cart-foot-dock");
      var slot = footQuery(".yl-cart-express-slot");
      if (scrollEl && slot && slot.parentNode === dockEl && slot.insertAdjacentHTML) {
        scrollEl.innerHTML = scrollHTML;
        while (dockEl.firstChild !== slot) dockEl.removeChild(dockEl.firstChild);
        slot.insertAdjacentHTML("beforebegin", dockHeadHTML);
      } else {
        footEl.innerHTML =
          '<div class="yl-cart-foot-scroll">' +
          scrollHTML +
          '</div><div class="yl-cart-foot-dock">' +
          dockHeadHTML +
          '<div class="yl-cart-express-slot" hidden></div>' +
          trustBadgesHTML +
          "</div>";
      }
      if (drawerIsOpen && footEl && savedFootScroll) {
        drawerA11y()?.restoreScroll?.(
          [footQuery(".yl-cart-foot-scroll"), footEl, drawer],
          savedFootScroll
        );
      }
      if (!deferDockSync) syncDockHeight();
      setExpressCtx({ footEl: footEl, hasPhysical: hasPhysical, totalDue: estimatedTotal });
      if (!deferDockSync) syncCartExpressCheckout();

      var optionsToggleBtn = footQuery(".yl-cart-options-toggle");
      if (optionsToggleBtn) {
        optionsToggleBtn.addEventListener("click", () => {
          state.optionsOpen = !optionsExpanded;
          render();
          restoreFooterFocus(".yl-cart-options-toggle");
        });
      }

      var checkoutBtn = footQuery(".yl-cart-checkout");
      if (checkoutBtn) {
        /* A render triggered while the checkout request is still in flight (a
         cross-tab storage event, a quantity change) used to hand back a fresh,
         enabled Checkout button -- a second click then opened a second Stripe
         session for the same cart. The disabled state belongs to the request,
         so re-apply it on every render, not just at click time. */
        syncCheckoutButton();
        checkoutBtn.addEventListener("click", checkout);
      }

      /* The promo box borrows the gift card box's classes for its looks, so
       ".yl-cart-giftcard-btn" alone matches BOTH Apply buttons -- and once a
       gift card was applied (its own form gone) it matched only the promo
       one, which then ran a gift-card lookup on the promo code as well. The
       GC_* selectors name the gift card's own controls and nothing else. */
      var gcToggleBtn = footQuery(GC_TOGGLE);
      if (gcToggleBtn) {
        gcToggleBtn.addEventListener("click", () => {
          state.giftCardOpen = !state.giftCardOpen;
          state.giftCardError = "";
          render();
          /* Open: into the box. Closed: back on the toggle that was pressed,
           which the render replaced. */
          restoreFooterFocus(state.giftCardOpen ? GC_INPUT : GC_TOGGLE);
        });
      }

      var gcApplyBtn = footQuery(GC_APPLY);
      var gcInput = footQuery(GC_INPUT);
      /* Every path through here re-renders, and every render replaces the
       field. A refused or mistyped code therefore came back as an EMPTY box
       with focus on <body>: retype all nineteen characters, after finding
       the field again. The draft keeps what was typed and focus goes back to
       the box on each error (and stays in the form while the card is being
       checked, when Apply is disabled and cannot hold it). */
      var doApplyGC = () => {
        if (!gcInput || state.giftCardLoading) return;
        state.giftCardDraft = String(gcInput.value || "");
        var code = state.giftCardDraft.trim().toUpperCase();
        var failGc = (msg, keepFocus) => {
          state.giftCardError = msg;
          render();
          if (keepFocus) restoreFooterFocus(GC_INPUT);
        };
        if (!code) return failGc(tr("cart.giftCardEnterCode", "Please enter a gift card code."), 1);
        if (
          !state.appliedGiftCards.some((c) => c.code === code) &&
          state.appliedGiftCards.length >= MAX_GIFT_CARDS
        ) {
          return failGc("You can apply up to " + MAX_GIFT_CARDS + " gift cards per order.", 1);
        }
        state.giftCardLoading = true;
        failGc("", 1);
        checkGiftCardBalance(code)
          .then((data) => {
            state.giftCardLoading = false;
            var hadFocus = focusIsIn(GC_WRAP);
            if (applyGiftCard(data)) {
              state.giftCardDraft = "";
              if (hadFocus) restoreFooterFocus(GC_REMOVE);
            } else {
              failGc(
                serverErrorCopy(
                  data?.errorCode,
                  data?.errorParams,
                  data?.error ||
                    tr("cart.giftCardNotFoundShort", "Gift card code not found or exhausted.")
                ),
                hadFocus
              );
            }
          })
          .catch((err) => {
            state.giftCardLoading = false;
            failGc(
              err?.message || tr("cart.giftCardCheckFailed", "Could not check gift card balance."),
              focusIsIn(GC_WRAP)
            );
          });
      };

      bindCodeInput(gcInput, gcApplyBtn, "giftCardDraft", doApplyGC);
      bindGcRemove(footEl, GC_TOGGLE, false);

      bindPromoControls();
      if (lvCtx && root.YL_LOYALTY_DRAWER) root.YL_LOYALTY_DRAWER.bind(footEl, lvCtx);
      var loyaltySignInBtn = footQuery(".yl-cart-loyalty-signin");
      if (loyaltySignInBtn) {
        loyaltySignInBtn.addEventListener("click", () => {
          if (loyaltySignInBtn.disabled || state.loyaltyLoading) return;
          state.loyaltySignInOpen = true;
          state.loyaltyLoadError = "";
          var failOpen = () => {
            state.loyaltyLoading = false;
            state.loyaltySignInOpen = false;
            state.loyaltyLoadError = tr(
              "tpl.cartLoyaltySignInLoadFailed",
              { unit: loyalty.name },
              "Could not open " + loyalty.name + " sign-in right now. Try again."
            );
            render();
            if (drawerIsOpen) restoreFooterFocus(".yl-cart-loyalty-signin");
          };
          var open = (m) => {
            state.loyaltyLoading = false;
            if (m && isFn(m.openSignIn)) m.openSignIn({ render });
            else failOpen();
          };
          if (root.YL_LOYALTY_DRAWER) open(root.YL_LOYALTY_DRAWER);
          else {
            state.loyaltyLoading = true;
            loyaltySignInBtn.disabled = true;
            loadModule("loyalty-drawer", "YL_LOYALTY_DRAWER").then(open, failOpen);
          }
        });
      }

      var bindGiftCb = (id, fn) => {
        var sel = "#yl-cart-" + id + "-checkbox";
        var cb = footQuery(sel);
        if (cb) {
          cb.addEventListener("change", () => {
            var msg = fn(cb.checked);
            save();
            render();
            restoreFooterFocus(sel);
            announce(msg);
          });
        }
      };
      bindGiftCb("giftorder", (on) => {
        state.isGiftOrder = on;
        if (!on) state.giftWrap = false;
        state.optionsOpen = true;
        return on ? "Gift order on." : "Gift order off.";
      });
      bindGiftCb("hideprices", (on) => {
        state.hidePrices = on;
        return on ? "Prices hidden." : "Prices shown.";
      });
      bindGiftCb("giftwrap", (on) => {
        state.giftWrap = on;
        return on ? "Gift wrap added." : "Gift wrap removed.";
      });
      var giftMsgInput = footQuery("#yl-cart-giftmessage-input");
      if (giftMsgInput) {
        giftMsgInput.addEventListener("input", () => {
          state.giftMessage = giftMsgInput.value.slice(0, 500);
          save();
        });
      }

      var shareCart = () => {
        var url = generateShareCartUrl(state.items, normalizeBundleVariants);
        /* Fired here, on the click, rather than in the clipboard .then below:
           the link is produced either way -- when navigator.clipboard is
           missing (any insecure context, some webviews) the fallback prompt()
           shows the shopper the same URL to copy by hand. The item count only;
           the share URL encodes the cart contents and is not reported. */
        if (track) {
          track("Cart Shared", {
            itemCount: totalCount ? totalCount(state.items) : 0
          });
        }
        if (navigator.clipboard?.writeText) {
          navigator.clipboard
            .writeText(url)
            .catch(() => {
              prompt("Copy your cart share link:", url);
            })
            .then(() => {
              state.shareCartNotice = "Link Copied to Clipboard!";
              render();
              announce("Cart share link copied to clipboard");
              setTimeout(() => {
                state.shareCartNotice = "";
                render();
              }, 3000);
            });
        } else {
          prompt("Copy your cart share link:", url);
        }
      };

      var shareBtn = footQuery(".yl-cart-share-btn");
      if (shareBtn) shareBtn.addEventListener("click", shareCart);

      var pickupCb = footQuery("#yl-cart-pickup-checkbox");
      var pickupSelect = footQuery("#yl-cart-pickup-select");
      var pickupContainer = footQuery("#yl-cart-pickup-select-container");

      if (pickupCb) {
        pickupCb.addEventListener("change", () => {
          state.isPickup = pickupCb.checked;
          state.optionsOpen = true;
          if (pickupContainer) {
            pickupContainer.style.display = state.isPickup ? "block" : "none";
          }
          if (pickupSelect && pickupSelect.value) {
            state.pickupMarket = pickupSelect.value;
          }
          save();
          render();
          restoreFooterFocus("#yl-cart-pickup-checkbox");
          announce(
            state.isPickup
              ? tr("cart.pickupOn", "Local market pick-up selected. Shipping is free.") +
                  (state.pickupMarket ? " " + state.pickupMarket : "")
              : tr("cart.pickupOff", "Local market pick-up deselected. Shipping applies.")
          );
        });
      }

      if (pickupSelect) {
        pickupSelect.addEventListener("change", () => {
          state.pickupMarket = pickupSelect.value;
          save();
          /* The detail line follows the selection without a re-render, which
           would close the picker's own focus ring on a keyboard user. */
          var chosen =
            upcomingPickupEvents().find((evt) => pickupLabelFor(evt) === state.pickupMarket) ||
            null;
          var detail = pickupDetailFor(chosen);
          var whenEl = footQuery(".yl-cart-pickup-when");
          var whereEl = footQuery(".yl-cart-pickup-where");
          if (whenEl) whenEl.textContent = detail.when;
          if (whereEl) whereEl.textContent = detail.where;
          if (state.isPickup) syncCartExpressCheckout();
          announce("Pick-up market set to " + state.pickupMarket + ".");
        });
      }

      updateBadges();
    };

    /* ---------------- Upsell suggestions ----------------
     Best-practice cart-drawer lever: 2-3 relevant, one-click, variant-free
     suggestions typically add 5-10% to AOV. We only ever suggest real,
     in-stock products (from window.YL_PRODUCTS) that have no variant to
     pick (so "add" is truly one click) and aren't already in the cart. */
    var UPSELL_SLOTS = 3;
    /* How long a tapped card says "Added" before the next suggestion takes its
     place. Long enough to read, and longer than any double tap. */
    var UPSELL_HOLD_MS = 1800;
    /* Longer than a double tap, shorter than a thought. */
    var UPSELL_REVEAL_MS = 600;
    /* When the shopper last pressed, typed or scrolled in the drawer. */
    var drawerTouchedAt = 0;

    /* Everything a line already brings with it: its own product, and for a
     Build-a-Box or a gift set the products inside. The drawer used to offer
     "You Might Also Like: Miracle Balm" to someone whose box already held
     one (2026-12 rendered audit). */
    var productIdsInCart = () => {
      var held = {};
      state.items.forEach((it) => {
        if (!it) return;
        held[it.id] = true;
        var members = null;
        if (it.id === "custom-box") {
          members = it.boxProductIds;
        } else {
          var bundle = catalogBundle(it.id);
          if (bundle) members = bundle.productIds;
        }
        if (isArr(members)) {
          members.forEach((id) => {
            held[String(id)] = true;
          });
        }
      });
      return held;
    };

    var upsellOpts = (p) => {
      var opts = p?.variants?.options;
      if (!isArr(opts) || !opts.length) return null;
      var counted = optionCounted(p);
      return opts.filter((o) => o && !o.soldOut && (!counted || o.stock > 0));
    };

    var pickUpsellOpt = (opts, want) => {
      if (!opts?.length) return null;
      return (
        (want && opts.find((o) => o.label === want)) || opts.find((o) => !o.priceDelta) || opts[0]
      );
    };

    var upsellPrice = (p, opt) => {
      return (Number(p.price) || 0) + (opt ? Number(opt.priceDelta) || 0 : 0);
    };

    /* Every product that could be suggested, ranked by cart pairings,
     remaining shipping/gift milestone gap, featured flag, and catalog order. */
    var upsellCandidates = () => {
      var catalog = getCatalog()?.products || [];
      var inCart = productIdsInCart();
      var pMap = getCartProductMap();
      var pairs = {};
      Object.keys(inCart).forEach((id) => {
        (pMap.get(id)?.pairsWith || []).forEach((pid) => {
          pairs[pid] = (pairs[pid] || 0) + 1;
        });
      });
      var ms = calculateMilestoneStatus(physicalSubtotal(state.items), null, state.isPickup);
      var gap = !state.isPickup && ms && !ms.isAllUnlocked && ms.remaining > 0 ? ms.remaining : 0;
      var ranked = [];
      catalog.forEach((p, i) => {
        if (!p || p.stock === 0 || p.comingSoon || inCart[p.id] || p.id === GIFT_CARD_ID) return;
        var opts = upsellOpts(p);
        if (opts && !opts.length) return;
        var price = upsellPrice(p, pickUpsellOpt(opts));
        ranked.push([
          p,
          pairs[p.id] || 0,
          gap > 0 && price >= gap ? 1 : 0,
          gap > 0 ? Math.abs(price - gap) : 0,
          p.featured ? 1 : 0,
          i
        ]);
      });
      ranked.sort(
        (a, b) =>
          b[1] - a[1] || (gap > 0 ? b[2] - a[2] || a[3] - b[3] : 0) || b[4] - a[4] || a[5] - b[5]
      );
      return ranked.map((r) => r[0]);
    };

    /* The (up to three) cards on show, as [{product, added}]. A card keeps its
     PLACE for as long as it is on offer: the row was recomputed from scratch
     on every render, so adding the first suggestion slid the second one
     under the same finger, and a double tap bought both. Now a card that was
     just added stays put saying "Added" (state.upsellHold) and only its own
     slot is refilled afterwards; the others never move. */
    var upsellSlots = () => {
      var candidates = upsellCandidates();
      var byId = {};
      candidates.forEach((p) => {
        byId[p.id] = p;
      });
      var hold = state.upsellHold || {};
      var used = {};
      var slots = (state.upsellSlots || []).map((id) => {
        if (!byId[id] && !hold[id]) return null;
        used[id] = true;
        return id;
      });
      var pool = candidates.filter((p) => !used[p.id]);
      for (var i = 0; i < UPSELL_SLOTS; i++) {
        if (i >= slots.length) slots.push(null);
        if (slots[i] === null && pool.length) slots[i] = pool.shift().id;
      }
      slots = slots.filter((id) => id !== null).slice(0, UPSELL_SLOTS);
      state.upsellSlots = slots;
      var pMap = getCartProductMap();
      return slots
        .map((id) => {
          return { product: byId[id] || pMap.get(id), added: !!hold[id] };
        })
        .filter((slot) => !!slot.product);
    };

    var upsellHTML = () => {
      var picks = upsellSlots();
      if (!picks.length) return "";
      var hold = state.upsellHold || {};
      var cards = picks
        .map((slot) => {
          var p = slot.product;
          var opts = upsellOpts(p);
          var chosen = pickUpsellOpt(opts, slot.added && isStr(hold[p.id]) ? hold[p.id] : "");
          var price = upsellPrice(p, chosen);
          var selectHtml =
            opts && opts.length > 1
              ? '<select class="yl-cart-upsell-variant" name="upsell-variant-' +
                escapeHtml(p.id) +
                '" aria-label="' +
                escapeHtml(((p.variants && p.variants.name) || "Option") + " for " + p.name) +
                '"' +
                (slot.added ? " disabled" : "") +
                ">" +
                opts
                  .map(
                    (o) =>
                      '<option value="' +
                      escapeHtml(o.label) +
                      '" data-price="' +
                      upsellPrice(p, o) +
                      '"' +
                      (chosen && o.label === chosen.label ? " selected" : "") +
                      ">" +
                      escapeHtml(o.label + formatDelta(o.priceDelta)) +
                      "</option>"
                  )
                  .join("") +
                "</select>"
              : "";
          return (
            '<div class="yl-cart-upsell-wrap">' +
            '<button type="button" class="yl-cart-upsell-item' +
            (slot.added ? " is-added" : "") +
            '" data-upsell-add="' +
            escapeHtml(p.id) +
            '"' +
            (chosen ? ' data-upsell-variant="' + escapeHtml(chosen.label) + '"' : "") +
            /* aria-disabled, not disabled: a disabled button cannot keep the
             focus it was given, and this one was just pressed. addUpsell()
             ignores it while it reads "Added". */
            (slot.added ? ' aria-disabled="true"' : "") +
            ">" +
            '<img src="' +
            escapeHtml(rootRelativeImage(p.image || "")) +
            '" alt="" width="40" height="40" loading="lazy">' +
            '<div class="yl-cart-upsell-info">' +
            '<span class="yl-cart-upsell-name">' +
            escapeHtml(p.name) +
            "</span>" +
            '<span class="yl-cart-upsell-add">' +
            (slot.added
              ? cartSvg("check", 12, "", 3) + " " + escapeHtml(tr("cart.upsellAdded", "Added"))
              : escapeHtml(tr("tpl.upsellAdd", { price: money(price) }, "+ Add " + money(price)))) +
            "</span>" +
            "</div>" +
            "</button>" +
            selectHtml +
            "</div>"
          );
        })
        .join("");
      return (
        '<div class="yl-cart-upsell">' +
        '<p class="yl-cart-upsell-title">' +
        cartSvg("star", 12, "yl-icon") +
        " You Might Also Like</p>" +
        '<div class="yl-cart-upsell-track">' +
        '<div class="yl-cart-upsell-list">' +
        cards +
        "</div>" +
        "</div>" +
        "</div>"
      );
    };

    var upsellCard = (id) => {
      return (
        [...(footEl?.querySelectorAll?.("[data-upsell-add]") || [])].find(
          (c) => c?.getAttribute?.("data-upsell-add") === id
        ) || null
      );
    };

    /* The "Added" cards give way to the next suggestions. Only the upsell row
     is replaced -- a full render() here, two seconds after the tap, would
     wipe whatever the shopper had started typing in a code box or the gift
     note in the meantime. */
    var releaseUpsellHold = () => {
      var held = state.upsellHold || {};
      state.upsellHold = null;
      clearTimeout(state.upsellHoldTimer);
      state.upsellHoldTimer = null;
      if (!footEl || !state.items.length) return;
      var row = footQuery(".yl-cart-upsell");
      if (!row?.parentNode || !document.createElement) return;
      var focusedId = document.activeElement?.getAttribute?.("data-upsell-add") || null;
      var focusedSlot =
        focusedId && held[focusedId] ? (state.upsellSlots || []).indexOf(focusedId) : -1;
      var html = upsellHTML();
      if (html) {
        var holder = document.createElement("div");
        holder.innerHTML = html;
        if (holder.firstChild) row.parentNode.replaceChild?.(holder.firstChild, row);
      } else {
        row.parentNode.removeChild?.(row);
      }
      state.upsellSwapAt = Date.now();
      if (focusedSlot !== -1) {
        var nextId = (state.upsellSlots || [])[focusedSlot];
        if (!focusQuietly(nextId ? upsellCard(nextId) : null)) {
          var heldLabel = isStr(held[focusedId]) ? held[focusedId] : "";
          restoreLineFocus(lineKey({ id: focusedId, variantLabel: heldLabel }), "inc");
        }
      }
    };

    var addUpsell = (id, chosenLabel) => {
      if (state.upsellHold?.[id]) return;
      if (state.upsellSwapAt && Date.now() - state.upsellSwapAt < 400) return;
      var p = getCartProductMap().get(id);
      if (!p) return;
      var opts = upsellOpts(p);
      var opt = opts ? pickUpsellOpt(opts, chosenLabel) : null;
      if (opts && !opt) return;
      var variantLabel = opt?.label || "";
      var beforeTop = upsellCard(p.id)?.getBoundingClientRect?.().top ?? null;
      state.items = addToList(
        state.items,
        makeCartLine({
          id: p.id,
          name: p.name,
          price: p.price,
          image: p.image,
          category: p.category,
          variantName: (opt && p.variants?.name) || "",
          variantLabel,
          variantDelta: opt?.priceDelta,
          maxQty: isNum(p.stock) && p.stock > 0 ? p.stock : null
        })
      );
      state.upsellHold = state.upsellHold || {};
      state.upsellHold[p.id] = variantLabel || true;
      clearTimeout(state.upsellHoldTimer);
      state.upsellHoldTimer = setTimeout(releaseUpsellHold, UPSELL_HOLD_MS);
      save();
      render();
      var afterTop = upsellCard(p.id)?.getBoundingClientRect?.().top;
      if (beforeTop !== null && drawer && isNum(afterTop)) {
        var shift = afterTop - beforeTop;
        if (Math.abs(shift) > 1) drawer.scrollTop += shift;
      }
      var newKey = lineKey({ id: p.id, variantLabel: variantLabel });
      focusQuietly(upsellCard(p.id));
      var tappedAt = Date.now();
      drawerTouchedAt = 0;
      setTimeout(() => {
        if (drawerTouchedAt <= tappedAt)
          revealInDrawer(lineControl(newKey, "remove")?.closest?.(".yl-cart-line"));
      }, UPSELL_REVEAL_MS);
      announceAdded(p.name);
      applyPendingPromo();
    };

    var promoSectionHTML = (siteCfg, promoDiscount, codeFormHTML) => {
      var prompt = promoCodePromptFor(siteCfg);
      var tagIcon = cartSvg("tag", 14);
      var promo = state.appliedPromo;
      var staged = !promo ? pendingPromo() : "";
      var buyingCard = buyingGiftCard();
      var html = '<div class="yl-cart-giftcard-wrap yl-cart-promo-wrap">';
      if (promo || staged) {
        var pb = root.YL_PROMO_BANNER;
        var minCents = promo ? promo.minimumAmountCents : pb ? pb.pendingMin() : 0;
        var detail = buyingCard
          ? promoGiftCardPurchaseNotice()
          : !promo
            ? pb
              ? pb.stagedDetail(minCents, Math.round(subtotal(state.items) * 100), tr)
              : ""
            : minCents > 0 && !(promoDiscount > 0)
              ? tr(
                  "tpl.promoMinimum",
                  { amount: money(minCents / 100) },
                  "This code needs a subtotal of at least " + money(minCents / 100) + "."
                )
              : (promo.kind === "percent"
                  ? tr(
                      "tpl.promoPercentOff",
                      { percent: promo.percentOff },
                      promo.percentOff + "% off"
                    )
                  : tr(
                      "tpl.promoAmountOff",
                      { amount: money(promo.amountOffCents / 100) },
                      money(promo.amountOffCents / 100) + " off"
                    )) +
                (promo.firstTimeOnly ? " · " + tr("cart.promoFirstOrder", "first order only") : "");
        html += appliedBannerHTML(
          " yl-cart-promo-applied" + (buyingCard || !promo ? " yl-cart-promo-idle" : ""),
          "tag",
          promo ? promo.code : staged,
          buyingCard || !promo ? " yl-cart-promo-notice" : " yl-cart-promo-terms",
          escapeHtml(detail),
          "",
          " yl-cart-promo-remove",
          "",
          escapeHtml(tr("cart.promoRemove", "Remove promo code")),
          escapeHtml(tr("cart.remove", "Remove"))
        );
      } else {
        var ph = escapeHtml(tr("cart.promoPlaceholder", "Promo code"));
        html +=
          '<button type="button" class="yl-cart-giftcard-toggle yl-cart-promo-toggle" aria-expanded="' +
          (state.promoOpen ? "true" : "false") +
          '">' +
          tagIcon +
          " " +
          escapeHtml(prompt) +
          "</button>" +
          codeFormHTML(
            state.promoOpen,
            true,
            ph,
            48,
            ph,
            state.promoDraft,
            state.promoError,
            state.promoLoading,
            buyingCard
              ? '<div class="yl-cart-promo-hint">' +
                  escapeHtml(promoGiftCardPurchaseNotice()) +
                  "</div>"
              : ""
          );
      }
      return html + "</div>";
    };

    var bindPromoControls = () => {
      if (!footEl) return;
      var toggle = footQuery(".yl-cart-promo-toggle");
      if (toggle) {
        toggle.addEventListener("click", () => {
          state.promoOpen = !state.promoOpen;
          state.promoError = "";
          render();
          restoreFooterFocus(state.promoOpen ? ".yl-cart-promo-input" : ".yl-cart-promo-toggle");
        });
      }
      var applyBtn = footQuery(".yl-cart-promo-btn");
      var input = footQuery(".yl-cart-promo-input");
      var doApplyPromo = () => {
        if (!input || state.promoLoading) return;
        state.promoDraft = String(input.value || "");
        var code = state.promoDraft.trim() ? normalizePromoCode(state.promoDraft) : null;
        if (!code) {
          if (code === "") trackPromoRejected("malformed");
          state.promoError =
            code === ""
              ? promoCopy("malformed")
              : tr("cart.promoEnterCode", "Please enter a promo code.");
          render();
          return restoreFooterFocus(".yl-cart-promo-input");
        }
        state.promoLoading = true;
        state.promoError = "";
        pendingPromo("");
        render();
        restoreFooterFocus(".yl-cart-promo-input");
        runPromo(
          (pb, c) => pb.applyFromDrawer(code, c),
          () => {
            state.promoLoading = false;
            state.promoError = promoCopy("unavailable");
            render();
            restoreFooterFocus(".yl-cart-promo-input");
          }
        );
      };
      bindCodeInput(input, applyBtn, "promoDraft", doApplyPromo);
      var removeBtn = footQuery(".yl-cart-promo-remove");
      if (removeBtn) removeBtn.addEventListener("click", () => removePromo(true));
    };

    /* The id of the footer control that has focus, when it has one. A late
     answer re-renders the footer; the shopper may be typing in another box
     by then, and the re-render must hand that box its focus back. */
    var focusedFooterId = () => {
      var active = document.activeElement;
      if (!active || !footEl || typeof footEl.contains !== "function") return "";
      return footEl.contains(active) && /^[A-Za-z][\w-]*$/.test(active.id || "") ? active.id : "";
    };

    return {
      ensureDrawer,
      openDrawer,
      closeDrawer,
      render,
      isOpen: () => drawerIsOpen,
      hasClaimedPage: () => drawerClaimedPage,
      getDrawer: () => drawer,
      getFootEl: () => footEl,
      footQuery,
      focusQuietly,
      restoreFooterFocus,
      lineControl,
      restoreLineFocus,
      focusIsIn,
      revealInDrawer,
      syncDockHeight,
      focusDrawer,
      focusedFooterId,
      promoCopy,
      promoGiftCardPurchaseNotice
    };
  };

  root.YL_CART_DRAWER = {
    create,
    generateShareCartUrl,
    promoCopy,
    promoGiftCardPurchaseNotice,
    promoCodePromptFor,
    renderGiftOptionRow,
    giftRecipientHtml
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_CART_DRAWER;
})(typeof window !== "undefined" ? window : this);
