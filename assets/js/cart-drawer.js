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
    money,
    todayInEastern: todayInEasternCart,
    getLoyaltyConfig,
    loyaltyPointsForCents,
    getProductMap: getCartProductMap,
    escapeHtml,
    safeLinkUrl,
    tr,
    GIFT_CARD_ID,
    MAX_GIFT_CARDS,
    TICKET_ID_PREFIX
  } = utils;
  var a11y = root.YL_A11y || cjsReq("./modules/a11y-focus-live.js");
  var drawerA11y = () => root.YL_A11yDrawer || cjsReq("./modules/a11y-drawer.js");
  var getCompMod = () => root.YL_CART_COMPOSITE || cjsReq("./cart-composite.js");
  var getSavedMod = () => root.YL_CART_SAVED || cjsReq("./cart-saved.js");
  var getOptionsMod = () =>
    root.YL_CART_OPTIONS === false ? null : root.YL_CART_OPTIONS || cjsReq("./cart-options.js");
  var getUpsellsMod = () =>
    root.YL_CART_UPSELLS === false ? null : root.YL_CART_UPSELLS || cjsReq("./cart-upsells.js");
  var dispatch = root.YL_DISPATCH || cjsReq("./dispatch.js") || {};
  var cartMilestones = () => root.YL_CART_MILESTONES || cjsReq("./cart-milestones.js") || {};
  var getPromoMod = () => root.YL_PROMO_BANNER || cjsReq("./promo-banner.js");

  var promoCodePromptFor = (s) =>
    (isStr(s?.promoCodePrompt) ? s.promoCodePrompt.trim() : "") || "Add promo code";

  var renderGiftOptionRow = (...a) =>
    cartMilestones()?.renderGiftOptionRow?.(...a) ??
    `<label class="yl-gift-opt" for="${a[0]}"><input type="checkbox" id="${a[0]}" name="${a[1]}"${a[2] ? " checked" : ""}><span>${a[5] ? `<span><b>${a[3]}</b><em>${a[5]}</em></span>` : `<b>${a[3]}</b>`}${a[4] ? `<small>${a[4]}</small>` : ""}</span></label>`;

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

  var UNDO_MS = 8000;
  var FALLBACK_PICKUP_LABEL = "Landrum SC Farmers Market (Saturdays 9am-12pm)";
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

  /* Generate a shareable link that encodes the current cart state. */
  var generateShareCartUrl = (...a) => cartMilestones()?.generateShareCartUrl?.(...a) ?? "";

  var create = (ctx) => {
    var {
      state,
      save,
      announce,
      ensureLiveEl,
      lineKey,
      unitPrice,
      subtotal,
      physicalSubtotal,
      catalogEntry,
      removePromo,
      applyLoyaltyReward,
      removeLoyaltyReward,
      checkout,
      syncCartExpressCheckout,
      track,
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
      var q = (s) => drawer.querySelector(s);
      seasonalNoticeEl = q("#yl-cart-seasonal-notice");
      dispatchEl = q("#yl-cart-dispatch-banner");
      milestonesEl = q("#yl-cart-milestones-slot");
      itemsEl = q("#yl-cart-items");
      footEl = q("#yl-cart-foot");

      q(".yl-cart-close").addEventListener("click", closeDrawer);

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
            announce(tr("cart.maxReached", "That's all I have of this one right now."));
            return;
          }
          ctx.changeQty(key, 1);
        } else if (action === "dec") ctx.changeQty(key, -1);
        else if (action === "deliver-now") ctx.setGiftDeliverOn(key, "");
        else if (action === "toggle-subscribe") ctx.toggleSubscribe?.(key);
        else if (action === "remove") ctx.removeLine(key);
        else if (action === "save") ctx.saveForLater(key);
        else if (action === "edit-box") getCompMod()?.openEditBox?.(key, root, closeDrawer);
        else if (action === "undo") ctx.undoRemove();
        else if (action === "decline-free-gift" || action === "restore-free-gift") {
          var dec = action === "decline-free-gift";
          state.declineFreeGift = dec;
          updateFreeGift((dec ? "restore" : "decline") + "-free-gift");
          announce(
            dec
              ? tr("cart.freeGiftDeclinedMsg", "Free salve removed from your order.")
              : tr("cart.freeGiftRestoredMsg", "Free salve added back to your order.")
          );
        } else if (action === "toggle-saved") {
          state.savedOpen = !(typeof state.savedOpen === "boolean"
            ? state.savedOpen
            : !state.items.length);
          render();
          focusQuietly(drawer.querySelector('[data-cart-action="toggle-saved"]'));
        } else if (action === "move-saved" || action === "remove-saved") {
          actSaved(
            btn.getAttribute("data-id") || "",
            btn.getAttribute("data-variant") || "",
            action === "move-saved"
          );
        } else if (action === "move-all-saved") actSaved("", "", "all");
        else if (action === "close") closeDrawer();
      });

      drawer.addEventListener("change", (e) => {
        var closestAct = (a) => e.target?.closest?.('[data-cart-action="' + a + '"]');
        var el = closestAct("variant");
        if (el) return ctx.changeVariant(el.getAttribute("data-key"), el.value);
        if ((el = closestAct("saved-variant")))
          return actSaved(el.getAttribute("data-id") || "", el.getAttribute("data-variant") || "", {
            v: el.value
          });
        if ((el = closestAct("composite-variant")))
          return ctx.changeCompositeVariant(
            el.getAttribute("data-key"),
            el.getAttribute("data-member-id"),
            el.value
          );
        if ((el = closestAct("deliver-date")))
          return ctx.setGiftDeliverOn(el.getAttribute("data-key"), el.value);
        if ((el = closestAct("recipient-email")))
          return ctx.setGiftRecipientEmail(el.getAttribute("data-key"), el.value);
        if ((el = closestAct("subscribe-interval")))
          return ctx.setSubscribeInterval?.(el.getAttribute("data-key"), el.value);
        if ((el = closestAct("free-gift-select"))) {
          state.freeGiftId = el.value;
          updateFreeGift("free-gift-select");
          var selOpt = ctx.selectedFreeGiftOption(ctx.freeGiftFor(physicalSubtotal(state.items)));
          if (selOpt) announce("Free salve changed to " + selOpt.name + ".");
          return;
        }
        var sel = e.target?.closest?.(".yl-cart-upsell-variant");
        var btn = sel?.closest(".yl-cart-upsell-wrap")?.querySelector("[data-upsell-add]");
        if (!btn || btn.classList.contains("is-added")) return;
        btn.setAttribute("data-upsell-variant", sel.value);
        var optEl = sel.options?.[sel.selectedIndex];
        var lbl = btn.querySelector(".yl-cart-upsell-add");
        var price = Number(optEl?.getAttribute("data-price"));
        if (lbl && isFinite(price)) {
          lbl.textContent = tr("tpl.upsellAdd", { price: money(price) }, "+ Add " + money(price));
        }
        var badge = btn.querySelector(".yl-cart-upsell-badge");
        if (badge) badge.hidden = optEl?.getAttribute("data-vq") !== "1";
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
        if (e.target.closest(".yl-cart-undo-notice")) ctx.armUndoTimer(UNDO_MS);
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
    var onFoot = (sel, ev, fn) => {
      var el = footQuery(sel);
      if (el) el.addEventListener(ev, fn);
      return el;
    };
    var focusQuietly = (el) => !!a11y?.focusQuietly?.(el);
    var restoreFooterFocus = (sel) => focusQuietly(footQuery(sel));

    var fallbackOpts = (opts, sel) => {
      var soTxt = tr("shop.soldOut", "Sold out");
      return opts
        .map((o) => {
          var so = ctx.isOptionSoldOut(o);
          return `<option value="${escapeHtml(o.label)}"${o.label === sel ? " selected" : ""}${so ? " disabled" : ""}>${escapeHtml(o.label + formatDelta(o.priceDelta) + (so ? ` (${soTxt})` : ""))}</option>`;
        })
        .join("");
    };
    var lineControl = (key, action) =>
      drawerA11y()?.findActionControl?.(itemsEl, key, action) || null;
    var restoreLineFocus = (key, action, memberId) =>
      !!drawerA11y()?.restoreActionFocus?.(
        itemsEl,
        key,
        action,
        {
          variant: ["variant", "inc", "dec", "remove"],
          "composite-variant": ["composite-variant", "inc", "dec", "remove"],
          "deliver-date": ["deliver-date", "deliver-now", "remove"],
          "recipient-email": ["recipient-email", "deliver-date", "remove"],
          "toggle-subscribe": ["toggle-subscribe", "inc", "dec", "remove"],
          "subscribe-interval": ["subscribe-interval", "toggle-subscribe", "remove"],
          inc: ["inc", "dec", "remove"],
          dec: ["dec", "inc", "remove"]
        },
        memberId
      );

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
    var optionsLoading = false;
    var optionsLoadFailed = false;

    var ensureOptionsLoaded = (userTriggered) => {
      if (getOptionsMod() || optionsLoading) return;
      optionsLoading = true;
      utils.loadModule("cart-options", "YL_CART_OPTIONS").then(
        () => {
          optionsLoading = false;
          optionsLoadFailed = false;
          render();
          if (userTriggered) restoreFooterFocus(".yl-cart-options-toggle");
        },
        () => {
          optionsLoading = false;
          optionsLoadFailed = true;
          if (userTriggered) {
            var msg =
              "Couldn't load order options right now. Please check your connection and try again.";
            announce(msg);
            utils.showLazyLoadAlert?.(msg);
          }
        }
      );
    };

    var mountUpsellSlot = (runToken) => {
      var upsellSlot = footQuery(".yl-cart-upsell-slot");
      if (!upsellSlot || !state.items.length) return;
      var applyHtml = (m) => {
        if (!state.items.length || runToken !== postOpenRafToken) return;
        var slot = footQuery(".yl-cart-upsell-slot");
        if (!slot || !slot.parentNode) return;
        var html = m?.upsellHTML?.(upsellsCtx()) || "";
        if (html && document.createElement) {
          var holder = document.createElement("div");
          holder.innerHTML = html;
          if (holder.firstChild) slot.parentNode.replaceChild(holder.firstChild, slot);
        } else {
          slot.parentNode.removeChild(slot);
        }
      };
      var mod = getUpsellsMod();
      if (mod) applyHtml(mod);
      else {
        utils.loadModule("cart-upsells", "YL_CART_UPSELLS").then(applyHtml, () => {
          var slot = footQuery(".yl-cart-upsell-slot");
          if (slot?.parentNode) slot.parentNode.removeChild(slot);
        });
      }
    };

    var flushDeferredDrawerWork = (runToken) => {
      var shouldRefreshStock = pendingStockRefresh && drawerIsOpen && state.items.length > 0;
      pendingStockRefresh = false;
      if (!drawerIsOpen || a11y?.hasOtherModalDialog?.(drawer)) return;
      if (runToken === postOpenRafToken) {
        syncDockHeight();
        syncCartExpressCheckout();
        mountUpsellSlot(runToken);
      }
      if (shouldRefreshStock) root.YL_REFRESH_STOCK?.();
    };

    var openDrawer = (opener) => {
      optionsLoadFailed = false;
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
        var dispatchHasPhysical = state.items.some((it) => !ctx.shipsNothing(it));
        var dMsg = "";
        if (dispatchEnabled && dispatchHasPhysical && ctx.calculateDispatchStatus) {
          dMsg = ctx.calculateDispatchStatus().message;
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
      ctx.syncPromoBanner();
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
          "</div>" +
          savedForLaterHTML(true);
        if (hasGC) bindGcRemove(itemsEl, ".yl-cart-empty-cta", true);
        footEl.innerHTML = state.undoItem
          ? '<div class="yl-cart-foot-scroll">' + undoNoticeHTML() + "</div>"
          : "";
        if (!deferDockSync) syncDockHeight();
        ctx.setExpressTotalDue(0);
        syncCartExpressCheckout();
        ctx.updateBadges();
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
          var lineBundleChoices = ctx.normalizeBundleVariants(it.bundleVariants);
          var comp = getCompMod()?.renderCompositeParts?.(it, key, {
            ctx,
            escapeHtml,
            formatDelta,
            tr
          }) || { lineContents: "", compositeHTML: "", editBoxBtnHTML: "", bundleHref: "" };
          var { lineContents, compositeHTML, editBoxBtnHTML, renderOpts } = comp;
          var activeRule = ctx.getActiveRuleForItem(it, state.items);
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
                  ctx.giftRecipientErr(it.giftRecipientEmail)
                )
              : "");
          var deliverHTML =
            it.id === GIFT_CARD_ID && it.giftDeliverOn
              ? dispatch.giftDeliverHtml(it.giftDeliverOn, key, idx, todayEt, escapeHtml)
              : "";
          var themeLabels = {
            classic: "Classic",
            birthday: "Birthday",
            "thank-you": "Thank You",
            "self-care": "Self-Care",
            holiday: "Holiday"
          };
          var themeHTML =
            it.id === GIFT_CARD_ID && it.giftTheme && themeLabels[it.giftTheme]
              ? '<span class="yl-cart-variant yl-cart-theme">' +
                escapeHtml("Theme: " + themeLabels[it.giftTheme]) +
                "</span>"
              : "";

          var prod = catalogEntry(it.id);
          var productHref = comp.bundleHref || "";
          if (it.id && String(it.id).startsWith(TICKET_ID_PREFIX)) {
            productHref = "/events.html";
          } else if (
            !productHref &&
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
              (renderOpts || fallbackOpts)(variantOpts, it.variantLabel) +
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

          var rosterHTML = ctx.ticketRoster?.(drawer, it, key, idx, escapeHtml) || "";
          var subMod = ctx.getSubMod?.();
          var isSub = it.subscribe === true;
          var subCtrlHTML =
            subMod?.renderLineControl?.(it, key, state, ctx, escapeHtml, tr, money) || "";
          var priceBlockHTML =
            isSub && subMod?.renderPriceHTML
              ? subMod.renderPriceHTML(it, baseUnitPrice, uPrice, money, escapeHtml, tr)
              : (isDiscounted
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
                  : "");

          return (
            '<div class="yl-cart-line yl-cart-item' +
            (rosterHTML ? " yl-cart-line--ticket" : "") +
            (subCtrlHTML ? " yl-cart-line--sub" : "") +
            '">' +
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
            themeHTML +
            (lineContents
              ? '<span class="yl-cart-variant yl-cart-line-contents">' +
                escapeHtml(lineContents) +
                "</span>"
              : "") +
            compositeHTML +
            (recipientText || "") +
            deliverHTML +
            (isDiscounted && !isSub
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
              ctx.roomFor(state.items, it, it.maxQty)
            ) +
            ">+</button>" +
            "</div>" +
            '<div class="yl-cart-price-block">' +
            priceBlockHTML +
            "</div>" +
            "</div>" +
            '<div class="yl-cart-secondary-row">' +
            saveBtnHTML +
            editBoxBtnHTML +
            (!isSub ? subCtrlHTML : "") +
            "</div>" +
            "</div>" +
            (isSub ? subCtrlHTML : "") +
            rosterHTML +
            "</div>"
          );
        })
        .join("");

      var sub = subtotal(state.items);
      var physSub = physicalSubtotal(state.items);
      /* A gift-card-only cart has nothing to ship: no milestone bar, no
       pickup toggle, no dispatch countdown (verify-B H-5). */
      var hasPhysical = state.items.some((it) => !ctx.shipsNothing(it));
      /* The free pocket salve the Worker adds at checkout, as the last line of
       the order it belongs to. Deliberately NOT a .yl-cart-line: it has no
       quantity, no remove button and no key, and nothing that counts or
       walks the shopper's own lines should ever see it. */
      var freeGift = hasPhysical ? ctx.freeGiftFor(physSub) : null;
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
          var selGift = ctx.selectedFreeGiftOption(freeGift);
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
      var subScheduleHTML = ctx.getSubMod?.()?.renderScheduleNote?.(state, escapeHtml, tr) || "";
      itemsEl.innerHTML = linesHTML + subScheduleHTML + freeGiftHTML;
      var milestoneStatus = ctx.calculateMilestoneStatus(
        physSub,
        ctx.getShippingMilestones(),
        state.isPickup
      );
      var shipHTML = "";
      if (milestoneStatus?.message && hasPhysical) {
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
      var lr = state.appliedLoyaltyRewards || [];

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
      if (lr.length) {
        activeOpts.push(
          lr.length > 1
            ? tr("tpl.cartOptRewards", { count: lr.length }, "Rewards (" + lr.length + ")")
            : tr("cart.optReward", "Reward")
        );
      }
      if (state.isGiftOrder || (state.giftMessage && state.giftMessage.trim())) {
        activeOpts.push(tr("cart.optGift", "Gift"));
      }
      if (hasPhysical && state.orderNote && state.orderNote.trim()) {
        activeOpts.push(tr("cart.optOrderNote", "Note"));
      }
      if (hasPhysical && state.isPickup) activeOpts.push(tr("cart.optPickup", "Pickup"));
      var hasActiveOption =
        activeOpts.length > 0 ||
        state.giftCardOpen ||
        state.promoOpen ||
        state.orderNoteOpen ||
        !!state.shareCartNotice;
      var optionsExpanded = state.optionsOpen === null ? hasActiveOption : !!state.optionsOpen;

      var pickupHTML = "";
      if (siteCfg.enableLocalPickup === false) {
        state.isPickup = false;
        state.pickupMarket = "";
      } else {
        var eventsLoaded = !!(root.YL_EVENTS && isArr(root.YL_EVENTS.upcoming));
        var upcomingEvts = ctx.upcomingPickupEvents();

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
            state.pickupMarket = openMarket
              ? ctx.pickupLabelFor(openMarket)
              : FALLBACK_PICKUP_LABEL;
          }

          /* Value: the canonical label. Text: the market and its date (see
           pickupOptionText). The day, hours and town of whichever market is
           selected go in the detail line under the select. */
          var selectedPickupEvt = null;
          var optionsHTML = upcomingEvts
            .map((evt) => {
              var label = ctx.pickupLabelFor(evt);
              if (state.pickupMarket === label) selectedPickupEvt = evt;
              return (
                '<option value="' +
                escapeHtml(label) +
                '"' +
                (state.pickupMarket === label ? " selected" : "") +
                ">" +
                escapeHtml(ctx.pickupOptionText(evt)) +
                "</option>"
              );
            })
            .join("");
          /* With nothing chosen yet the browser shows the first option, so
           that is the market the detail line describes. */
          var pickupDetail = ctx.pickupDetailFor(selectedPickupEvt || upcomingEvts[0] || null);

          if (!optionsHTML) {
            optionsHTML =
              '<option value="' +
              escapeHtml(FALLBACK_PICKUP_LABEL) +
              '" selected>' +
              escapeHtml(FALLBACK_PICKUP_LABEL) +
              "</option>";
          }

          var hasSub = state.items.some((it) => it?.subscribe === true);
          var pickupSubHelper =
            hasSub && ctx.getSubMod?.()?.renderPickupHelper
              ? ctx.getSubMod().renderPickupHelper(state, escapeHtml, tr)
              : "";
          pickupHTML =
            '<div class="yl-cart-pickup-wrap' +
            (state.isPickup ? " is-active" : "") +
            (hasSub ? " is-disabled" : "") +
            '">' +
            '<label class="yl-cart-pickup-label" for="yl-cart-pickup-checkbox">' +
            '<input type="checkbox" name="pickup" id="yl-cart-pickup-checkbox"' +
            (state.isPickup ? " checked" : "") +
            (hasSub ? ' disabled aria-describedby="yl-cart-pickup-sub-note"' : "") +
            ">" +
            '<span class="yl-cart-pickup-custom-check" aria-hidden="true"></span>' +
            '<div class="yl-cart-pickup-text">' +
            '<span class="yl-cart-pickup-title">Local Market Pick-up (Free)</span>' +
            '<span class="yl-cart-pickup-sub">Skip shipping &amp; pick up at an upcoming market booth</span>' +
            "</div>" +
            "</label>" +
            pickupSubHelper +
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
            "</span> " +
            '<span class="yl-cart-pickup-cutoff">' +
            escapeHtml(pickupDetail.cutoff || "") +
            "</span>" +
            "</p>" +
            "</div>" +
            "</div>";
        }
      }

      var volumeNudgesHTML = renderVolumeNudgesHTML(milestoneStatus);

      var totals = ctx.cartTotals();
      var giftWrapCost = totals.giftWrapCost || 0;
      var shippingCost = totals.shippingCost;
      var gcShares = totals.gcShares || [];
      var buyingGC = totals.buyingGiftCard;
      var enablePromoCodes = totals.promoEnabled;
      var promoDiscount = totals.promoDiscount;
      var loyaltyDiscount = totals.loyaltyDiscount || 0;
      var estimatedTotal = totals.estimatedTotal;
      if (totals.promoActive) ctx.schedulePromoRevalidate();

      var loyalty = getLoyaltyConfig();
      var loyaltyHTML = "";
      var ordersSess = loyalty.enabled ? ctx.getOrdersSessionToken() : "";
      var lvCtx = null;
      var failLoyaltySignIn = () => {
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
      if (loyalty.enabled) {
        var netGoods = Math.max(0, sub - promoDiscount - loyaltyDiscount - totals.gcDiscount);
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
        if (ordersSess || state.loyaltySignInOpen || (lr.length && !buyingGC)) {
          lvCtx = {
            sessionToken: ordersSess,
            signInOpen: !ordersSess && !!state.loyaltySignInOpen,
            earnHtml,
            loyalty,
            rewards: lr,
            promosAllowed: enablePromoCodes && !buyingGC,
            escapeHtml,
            tr,
            render,
            applyRw: applyLoyaltyReward,
            rmRw: removeLoyaltyReward,
            redeemLoyaltyPoints,
            onSession: ctx.onLoyaltySession
          };
        }
        if (lvCtx && root.YL_LOYALTY_DRAWER) {
          loyaltyHTML = root.YL_LOYALTY_DRAWER.renderHTML(lvCtx) || "";
          if (loyaltyHTML && state.loyaltyLoadError)
            loyaltyHTML = loyaltyHTML.replace(
              /<\/div>$/,
              `<p class="yl-cart-lv-err" role="alert">${escapeHtml(state.loyaltyLoadError)}</p></div>`
            );
        } else if (lvCtx && !state.loyaltyLoading) {
          state.loyaltyLoading = true;
          ctx.loadModule("loyalty-drawer", "YL_LOYALTY_DRAWER").then(
            (m) => {
              state.loyaltyLoading = false;
              if (ordersSess) m?.ensureLoaded?.(lvCtx);
              else if (state.loyaltySignInOpen && isFn(m?.openSignIn)) m.openSignIn(lvCtx);
              else if (lr.length && m) render();
              else failLoyaltySignIn();
            },
            () => {
              state.loyaltyLoading = false;
              if (!ordersSess && state.loyaltySignInOpen) failLoyaltySignIn();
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
        (totals.subscribeSavings > 0
          ? ctx.getSubMod?.()?.renderSavingsRow?.(totals.subscribeSavings, escapeHtml, tr, money) ||
            '<div class="yl-cart-discount-line yl-cart-sub-savings-line"><span>Subscribe &amp; Save (10%)</span><strong>-' +
              money(totals.subscribeSavings) +
              "</strong></div>"
          : "") +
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
        (loyaltyDiscount > 0
          ? (() => {
              var pc = state.appliedPromo?.code || "";
              var uniq = lr.filter((r) => !pc || r.code !== pc);
              return (
                '<div class="yl-cart-discount-line yl-cart-loyalty-line"><span>' +
                escapeHtml(
                  uniq.length > 1
                    ? "Alt-Points rewards (" + uniq.length + ")"
                    : "Alt-Points reward (" + (uniq[0] || lr[0]).code + ")"
                ) +
                "</span><strong>-" +
                money(loyaltyDiscount) +
                "</strong></div>"
              );
            })()
          : "") +
        gcDiscountLinesHTML +
        "</div>";
      /* "Total Due" promised a final number this page cannot know: sales tax
       is calculated by Stripe against the address collected at checkout. */
      var estimatedTotalHTML =
        '<div class="yl-cart-subtotal yl-cart-total-due"><span>Estimated total (before tax)</span><strong>' +
        money(estimatedTotal) +
        "</strong></div>" +
        (totals.minChargeCapped
          ? '<p class="yl-cart-lv-cap">$0.50 minimum charge applies at checkout.</p>'
          : "");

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

      var optsCtx = {
        state,
        ctx,
        utils,
        footEl,
        footQuery,
        onFoot,
        save,
        render,
        announce,
        escapeHtml,
        money,
        tr,
        cartSvg,
        MAX_GIFT_CARDS,
        appliedBannerHTML,
        appliedGiftCardBannerHTML,
        renderGiftOptionRow,
        promoCodePromptFor,
        getPromoMod,
        subtotal,
        restoreFooterFocus,
        focusIsIn,
        bindGcRemove,
        removePromo,
        generateShareCartUrl,
        track,
        syncCartExpressCheckout,
        siteCfg,
        hasPhysical,
        enableGiftOrders,
        enableShareCart,
        enablePromoCodes,
        buyingGC,
        gcShares,
        promoDiscount,
        pickupHTML
      };
      var optionsMod = getOptionsMod();
      var needsOptions =
        optionsExpanded ||
        hasActiveOption ||
        !!ctx.pendingPromo() ||
        !!state.giftWrap ||
        !!(state.orderNote && state.orderNote.trim()) ||
        !!state.isPickup;
      var orderOptionsHTML = optToggle(
        "",
        optionsExpanded,
        "yl-cart-options-panel",
        tr("cart.optionsTitle", "Order options & codes"),
        tr("cart.optionsSub", "Gift card, promo, gift note, pickup, share"),
        activeOpts.join(" · "),
        optionsMod ? optionsMod.renderBody(optsCtx) : hasPhysical ? pickupHTML : "",
        ""
      );

      var upsellsMod = !deferUpsells ? getUpsellsMod() : null;
      var scrollHTML =
        loyaltyHTML +
        orderOptionsHTML +
        savedForLaterHTML(false) +
        volumeNudgesHTML +
        (deferUpsells || !upsellsMod ? '<div class="yl-cart-upsell-slot"></div>' : upsellHTML()) +
        '<p class="yl-cart-note">Shipping &amp; sales tax finalized at checkout.</p>';
      var dockHeadHTML =
        noticeBlockHTML(true) +
        breakdownHTML +
        estimatedTotalHTML +
        (ctx.getSubMod?.()?.renderFirstDeliveryDisclosure?.(state, escapeHtml, tr, money) || "") +
        (ctx.ticketFooterNote?.() || "") +
        /* A checkout error goes HERE, above the button. It used to be appended
         after it, which grew the dock upward and moved Checkout 69px out
         from under the finger that had just pressed it. */
        '<div class="yl-cart-error-slot"></div>' +
        '<button type="button" class="btn btn-primary btn-block yl-cart-checkout"' +
        (ctx.isCheckoutBusy() ? " disabled" : "") +
        ">" +
        escapeHtml(ctx.checkoutButtonLabel()) +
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
      ctx.setExpressCtx({ footEl: footEl, hasPhysical: hasPhysical, totalDue: estimatedTotal });
      if (!deferDockSync) syncCartExpressCheckout();

      onFoot(".yl-cart-options-toggle", "click", () => {
        state.optionsOpen = !optionsExpanded;
        optionsLoadFailed = false;
        render();
        restoreFooterFocus(".yl-cart-options-toggle");
        if (state.optionsOpen && !getOptionsMod()) ensureOptionsLoaded(true);
      });

      var checkoutBtn = onFoot(".yl-cart-checkout", "click", checkout);
      if (checkoutBtn) ctx.syncCheckoutButton();

      if (optionsMod) {
        optionsMod.bind(optsCtx);
      } else if (needsOptions && !optionsLoadFailed) {
        ensureOptionsLoaded(false);
      }
      if (!deferUpsells && !upsellsMod) {
        mountUpsellSlot(postOpenRafToken);
      }

      if (lvCtx && root.YL_LOYALTY_DRAWER) root.YL_LOYALTY_DRAWER.bind(footEl, lvCtx);
      onFoot(".yl-cart-loyalty-signin", "click", (e) => {
        var btn = e.currentTarget;
        if (btn.disabled || state.loyaltyLoading) return;
        state.loyaltySignInOpen = true;
        state.loyaltyLoadError = "";
        var open = (m) => {
          state.loyaltyLoading = false;
          if (isFn(m?.openSignIn)) m.openSignIn({ render });
          else failLoyaltySignIn();
        };
        if (root.YL_LOYALTY_DRAWER) open(root.YL_LOYALTY_DRAWER);
        else {
          state.loyaltyLoading = true;
          btn.disabled = true;
          ctx.loadModule("loyalty-drawer", "YL_LOYALTY_DRAWER").then(open, failLoyaltySignIn);
        }
      });

      ctx.updateBadges();
    };

    /* ---------------- Shared upsell/saved helpers & lazy bridges ---------------- */
    /* When the shopper last pressed, typed or scrolled in the drawer. */
    var drawerTouchedAt = 0;

    var upsellOpts = (p) => {
      var opts = p?.variants?.options;
      if (!isArr(opts) || !opts.length) return null;
      var counted = ctx.optionCounted(p);
      return opts.filter((o) => o && !o.soldOut && (!counted || o.stock > 0));
    };

    var pickUpsellOpt = (opts, want) =>
      opts?.length
        ? (want && opts.find((o) => o.label === want)) || opts.find((o) => !o.priceDelta) || opts[0]
        : null;

    var upsellPrice = (p, opt) => (Number(p.price) || 0) + (opt ? Number(opt.priceDelta) || 0 : 0);

    var optToggle = (cls, open, id, title, sub, badge, body, act) =>
      `<div class="yl-cart-options-wrap${cls}${open ? " is-open" : ""}">` +
      `<button type="button" class="yl-cart-options-toggle"${act} aria-expanded="${open}" aria-controls="${id}">` +
      `<span class="yl-cart-options-head"><span class="yl-cart-options-title">${escapeHtml(title)}</span>` +
      (sub ? `<span class="yl-cart-options-sub">${escapeHtml(sub)}</span>` : "") +
      `</span>${badge ? `<span class="yl-cart-options-badge">${escapeHtml(badge)}</span>` : ""}` +
      `${cartSvg("chevron", 14, "yl-cart-options-chevron")}</button>` +
      `<div class="yl-cart-options-panel" id="${id}"${open ? "" : " hidden"}>${body}</div></div>`;
    var savedCtx = () => ({
      root,
      state,
      ctx,
      drawer,
      save,
      render,
      announce,
      escapeHtml,
      rootRelativeImage,
      money,
      tr,
      getCartProductMap,
      upsellOpts,
      pickUpsellOpt,
      upsellPrice,
      optToggle,
      fallbackOpts,
      lineKey,
      lineControl,
      focusQuietly
    });
    var savedForLaterHTML = (isEmpty) =>
      getSavedMod()?.savedForLaterHTML?.(isEmpty, savedCtx()) || "";
    var actSaved = (id, v, move) => getSavedMod()?.actSaved?.(id, v, move, savedCtx());

    var productIdsInCart = () => {
      var held = {};
      state.items.forEach((it) => {
        if (!it) return;
        held[it.id] = true;
        var members =
          it.id === "custom-box" ? it.boxProductIds : ctx.catalogBundle(it.id)?.productIds;
        if (isArr(members)) members.forEach((id) => (held[String(id)] = true));
      });
      return held;
    };

    var ruleHit = (p, r, v) =>
      !!ctx.itemMatchesRule?.({ id: p.id, category: p.category, variantLabel: v || "" }, r);

    var findRuleOpt = (p, r) => {
      if (!p || p.inStock === false || p.comingSoon || p.id === GIFT_CARD_ID) return;
      var o = upsellOpts(p);
      return o
        ? o.find((x) => ruleHit(p, r, x.label))
        : p.stock !== 0 && ruleHit(p, r, "")
          ? {}
          : 0;
    };

    var unmetRules = () =>
      (utils.getVolumePricingRules?.() || []).filter((r) => {
        var c = r?.enabled !== false ? ctx.ruleQualifyingCount(r, state.items) : 0;
        return c > 0 && c < (r.minQuantity || 2);
      });

    var renderVolumeNudgesHTML = (ms) => {
      var rules = utils.getVolumePricingRules?.() || [];
      if (!rules.length) return "";
      var prods = ctx.getCatalog()?.products || [];
      var lbl = escapeHtml(tr("cart.mixMatchLabel", "Mix & Match:"));
      var inCart;
      var pick = (r) => {
        inCart = inCart || productIdsInCart();
        var best;
        for (var p of prods) {
          var o = findRuleOpt(p, r);
          var stk = o && (o.label && ctx.optionCounted(p) ? o.stock : p.stock);
          var k = o && lineKey({ id: p.id, variantLabel: o.label || "" });
          if (
            !o ||
            (stk != null &&
              (stk <= 0 ||
                state.items.reduce((s, it) => s + (lineKey(it) === k ? +it.qty || 1 : 0), 0) >=
                  stk))
          )
            continue;
          var sc = (inCart[p.id] ? 2 : 0) + (p.featured ? 0 : 1);
          if (!best || sc < best[2]) best = [p, o, sc];
        }
        return best;
      };
      return rules
        .map((r) => {
          var count = ctx.ruleQualifyingCount(r, state.items);
          var minQ = isNum(r.minQuantity) ? r.minQuantity : 2;
          if (count <= 0) return "";
          var cat =
            r.category === "salves"
              ? tr("cart.catSalve", "salve")
              : r.category === "soaks"
                ? tr("cart.catSoak", "soak")
                : String(r.category || "");
          var item = (r.qualifyingVariant ? String(r.qualifyingVariant) + " " : "") + cat;
          var price = money(r.unitPrice);
          var act = count >= minQ;
          var btn = "";
          var body;
          if (act) {
            var perk = ms?.nextMilestone?.reward || tr("cart.freeShippingLower", "free shipping");
            var rem =
              !state.isPickup && ms?.remaining > 0 && ms.maxThreshold && money(ms.remaining);
            body =
              tr(
                "tpl.mixMatchApplied",
                { price, item },
                `${price}/ea ${item} volume tier applied!`
              ) +
              (rem
                ? " · " + tr("tpl.mixMatchNext", { amount: rem, perk }, `Add ${rem} for ${perk}!`)
                : "");
          } else {
            var need = minQ - count;
            var all =
              minQ === 2
                ? tr("cart.both", "both")
                : tr("tpl.allN", { n: String(minQ) }, "all " + minQ);
            var ptr = pick(r);
            if (ptr) {
              var nm = ptr[0].name
                .trim()
                .replace(/\s+(?:Recovery\s+)?Epsom\s+Salt\b/i, "")
                .replace(/^.{12,}\s+(\S+\s+\S+)$/, "$1");
              btn = `<button type="button" class="yl-cart-salve-nudge-btn" data-upsell-add="${escapeHtml(
                ptr[0].id
              )}"${
                ptr[1].label ? ` data-upsell-variant="${escapeHtml(ptr[1].label)}"` : ""
              }>${escapeHtml(tr("tpl.mixMatchAdd", { name: nm }, "+ Add " + nm))}</button>`;
            }
            body = tr(
              "tpl.mixMatchNeed",
              { needed: String(need), item, all, price },
              `Add ${need} more ${item} to get ${all} for ${price} each!`
            );
          }
          return `<div class="yl-cart-salve-nudge${act ? " yl-cart-salve-nudge-active" : ""}"><span class="yl-cart-salve-nudge-copy">${cartSvg(act ? "star" : "leaf", 13)} <strong>${lbl}</strong> ${escapeHtml(body)}</span>${btn}</div>`;
        })
        .join("");
    };

    var upsellsCtx = () => ({
      root,
      state,
      ctx,
      drawer,
      footEl,
      footQuery,
      save,
      render,
      escapeHtml,
      rootRelativeImage,
      money,
      tr,
      cartSvg,
      formatDelta,
      getCartProductMap,
      ruleHit,
      findRuleOpt,
      unmetRules,
      productIdsInCart,
      physicalSubtotal,
      GIFT_CARD_ID,
      upsellOpts,
      pickUpsellOpt,
      upsellPrice,
      lineKey,
      lineControl,
      focusQuietly,
      restoreLineFocus,
      revealInDrawer,
      getDrawerTouchedAt: () => drawerTouchedAt,
      resetDrawerTouchedAt: () => {
        drawerTouchedAt = 0;
      }
    });
    var upsellHTML = () => getUpsellsMod()?.upsellHTML?.(upsellsCtx()) || "";
    var addUpsell = (id, chosenLabel) => {
      var mod = getUpsellsMod();
      if (mod?.addUpsell) return mod.addUpsell(id, chosenLabel, upsellsCtx());
      utils
        .loadModule("cart-upsells", "YL_CART_UPSELLS")
        .then((m) => m?.addUpsell?.(id, chosenLabel, upsellsCtx()))
        .catch(() => {});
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
      focusedFooterId
    };
  };

  root.YL_CART_DRAWER = {
    create,
    generateShareCartUrl,
    promoCodePromptFor,
    renderGiftOptionRow,
    giftRecipientHtml
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_CART_DRAWER;
})(typeof window !== "undefined" ? window : this);
