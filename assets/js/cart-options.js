/**
 * @fileoverview Lazy-loaded Order Options & Codes panel renderer and event
 * wiring for the cart drawer (gift cards, promo codes, order notes, gift
 * order options, pickup controls, and share cart). Loaded on demand by
 * assets/js/cart-drawer.js when the shopper expands #yl-cart-options-panel or
 * opens a cart with an active code, note, gift option, or pickup state.
 */
/* global module */
((root) => {
  "use strict";

  /* The gift card box's own controls: the promo box borrows the gift card
   box's classes for its looks, so ".yl-cart-giftcard-btn" alone matches BOTH
   Apply buttons. The GC_* selectors name the gift card's own controls and
   nothing else. */
  var GC_WRAP = ".yl-cart-giftcard-wrap:not(.yl-cart-promo-wrap)";
  var GC_TOGGLE = ".yl-cart-giftcard-toggle:not(.yl-cart-promo-toggle)";
  var GC_INPUT = "#yl-cart-giftcard-input";
  var GC_APPLY = ".yl-cart-giftcard-btn:not(.yl-cart-promo-btn)";

  var bindCodeInput = (state, input, btn, draftKey, onSubmit) => {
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

  function renderBody(h) {
    var {
      state,
      ctx,
      utils,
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
      render,
      siteCfg,
      hasPhysical,
      enableGiftOrders,
      enableShareCart,
      enablePromoCodes,
      buyingGC,
      gcShares,
      promoDiscount,
      pickupHTML
    } = h;

    var noteFieldHtml = (id, name, lbl, ph, val) =>
      '<label class="yl-gift-note-lbl" for="' +
      id +
      '">' +
      escapeHtml(lbl) +
      '</label><textarea id="' +
      id +
      '" name="' +
      name +
      '" class="yl-cart-giftmessage-input" placeholder="' +
      escapeHtml(ph) +
      '" maxlength="500" rows="2">' +
      escapeHtml(val || "") +
      "</textarea>";

    var orderNoteHTML = "";
    if (hasPhysical) {
      var onOpen = !!state.orderNoteOpen;
      orderNoteHTML =
        '<div class="yl-cart-ordernote-wrap' +
        (onOpen || (state.orderNote && state.orderNote.trim()) ? " is-active" : "") +
        '"><button type="button" class="yl-cart-ordernote-toggle" aria-expanded="' +
        (onOpen ? "true" : "false") +
        '" aria-controls="yl-cart-ordernote-panel">' +
        cartSvg("chevron", 14) +
        " " +
        escapeHtml(tr("cart.orderNoteToggle", "Add order or delivery note")) +
        '</button><div class="yl-cart-ordernote-container" id="yl-cart-ordernote-panel"' +
        (onOpen ? "" : " hidden") +
        ">" +
        noteFieldHtml(
          "yl-cart-ordernote-input",
          "order_note",
          tr("cart.orderNoteLabel", "Order or delivery note (optional)"),
          tr(
            "cart.orderNotePlaceholder",
            "Delivery instructions, porch drop-off, or pickup notes (Max 500 characters)…"
          ),
          state.orderNote
        ) +
        "</div></div>";
    }

    /* The note is "for the packing slip", and a cart of gift cards or
     workshop tickets has no parcel to put one in. (A gift card carries its
     own message to its recipient.) The tick itself is kept in state, so
     adding something that ships brings it back as the shopper left it. */
    var giftOrderHTML = "";
    var gwCfg = ctx.giftWrapConfig();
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
        noteFieldHtml(
          "yl-cart-giftmessage-input",
          "gift_message",
          "Gift note (optional)",
          "Add a free gift note for the packing slip (Max 500 characters)…",
          state.giftMessage
        ) +
        "</div></div>";
    }

    var gcIcon = cartSvg("gift", 14);
    var gcRowsHTML = state.appliedGiftCards
      .map((card, idx) =>
        appliedGiftCardBannerHTML(card, {
          buyingGC: buyingGC,
          share: gcShares[idx] ? gcShares[idx].applied : 0
        })
      )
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

    var pb = enablePromoCodes ? getPromoMod() : null;
    var promoHTML = "";
    if (enablePromoCodes) {
      var tagIcon = cartSvg("tag", 14);
      var prompt = promoCodePromptFor(siteCfg);
      if (pb?.promoSectionHTML) {
        promoHTML = pb.promoSectionHTML({
          state,
          promoDiscount,
          codeFormHTML,
          pendingPromo: ctx.pendingPromo,
          buyingCard: buyingGC,
          subtotal,
          appliedBannerHTML,
          tagIcon,
          prompt
        });
      } else {
        promoHTML =
          '<div class="yl-cart-giftcard-wrap yl-cart-promo-wrap">' +
          '<button type="button" class="yl-cart-giftcard-toggle yl-cart-promo-toggle" aria-expanded="false">' +
          tagIcon +
          " " +
          escapeHtml(prompt) +
          "</button></div>";
        if (state.appliedPromo || ctx.pendingPromo() || state.promoOpen) {
          utils.loadModule("promo-banner", "YL_PROMO_BANNER").then(
            () => render(),
            () => {}
          );
        }
      }
    }
    var codesHTML = '<div class="yl-cart-codes">' + giftCardHTML + promoHTML + "</div>";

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

    return (
      codesHTML + (hasPhysical ? pickupHTML : "") + orderNoteHTML + giftOrderHTML + shareCartHTML
    );
  }

  function bind(h) {
    var {
      state,
      ctx,
      utils,
      footEl,
      footQuery,
      onFoot,
      save,
      render,
      announce,
      tr,
      MAX_GIFT_CARDS,
      restoreFooterFocus,
      focusIsIn,
      bindGcRemove,
      getPromoMod,
      enablePromoCodes,
      removePromo,
      generateShareCartUrl,
      track,
      syncCartExpressCheckout
    } = h;

    onFoot(GC_TOGGLE, "click", () => {
      state.giftCardOpen = !state.giftCardOpen;
      state.giftCardError = "";
      render();
      /* Open: into the box. Closed: back on the toggle that was pressed,
       which the render replaced. */
      restoreFooterFocus(state.giftCardOpen ? GC_INPUT : GC_TOGGLE);
    });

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
      ctx
        .checkGiftCardBalance(code)
        .then((data) => {
          state.giftCardLoading = false;
          var hadFocus = focusIsIn(GC_WRAP);
          if (ctx.applyGiftCard(data)) {
            state.giftCardDraft = "";
            if (hadFocus) restoreFooterFocus(".yl-cart-giftcard-remove:not(.yl-cart-promo-remove)");
          } else {
            failGc(
              ctx.serverErrorCopy(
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

    var bindCode = (input, btn, draftKey, onSubmit) =>
      bindCodeInput(state, input, btn, draftKey, onSubmit);
    bindCode(gcInput, gcApplyBtn, "giftCardDraft", doApplyGC);
    bindGcRemove(footEl, GC_TOGGLE, false);

    var pb = enablePromoCodes ? getPromoMod() : null;
    if (pb?.bindPromoControls) {
      pb.bindPromoControls({
        footEl,
        footQuery,
        onFoot,
        state,
        render,
        restoreFooterFocus,
        ctx,
        bindCodeInput: bindCode,
        removePromo
      });
    } else if (enablePromoCodes) {
      onFoot(".yl-cart-promo-toggle", "click", () => {
        utils.loadModule("promo-banner", "YL_PROMO_BANNER").then(
          () => {
            state.promoOpen = true;
            state.promoError = "";
            render();
            restoreFooterFocus(".yl-cart-promo-input");
          },
          () => {
            var msg =
              "Couldn't load promo codes right now. Please check your connection and try again.";
            announce(msg);
            utils.showLazyLoadAlert?.(msg);
          }
        );
      });
    }

    var bindGiftCb = (id, fn) => {
      var sel = "#yl-cart-" + id + "-checkbox";
      onFoot(sel, "change", (e) => {
        var msg = fn(e.target.checked);
        save();
        render();
        restoreFooterFocus(sel);
        announce(msg);
      });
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
    var bindNoteInput = (id, key) =>
      onFoot("#" + id, "input", (e) => {
        state[key] = e.target.value.slice(0, 500);
        save();
      });
    bindNoteInput("yl-cart-giftmessage-input", "giftMessage");
    bindNoteInput("yl-cart-ordernote-input", "orderNote");
    onFoot(".yl-cart-ordernote-toggle", "click", () => {
      state.orderNoteOpen = !state.orderNoteOpen;
      state.optionsOpen = true;
      render();
      restoreFooterFocus(
        state.orderNoteOpen ? "#yl-cart-ordernote-input" : ".yl-cart-ordernote-toggle"
      );
    });

    onFoot(".yl-cart-share-btn", "click", () => {
      var url = generateShareCartUrl(state.items, ctx.normalizeBundleVariants);
      if (!url) return;
      if (track)
        track("Cart Shared", { itemCount: ctx.totalCount ? ctx.totalCount(state.items) : 0 });
      var fallback = () => prompt("Copy your cart share link:", url);
      if (navigator.clipboard?.writeText) {
        navigator.clipboard
          .writeText(url)
          .catch(fallback)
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
        fallback();
      }
    });

    var pickupSelect = onFoot("#yl-cart-pickup-select", "change", () => {
      state.pickupMarket = pickupSelect.value;
      save();
      /* The detail line follows the selection without a re-render, which
       would close the picker's own focus ring on a keyboard user. */
      var chosen =
        ctx.upcomingPickupEvents().find((evt) => ctx.pickupLabelFor(evt) === state.pickupMarket) ||
        null;
      var detail = ctx.pickupDetailFor(chosen);
      var whenEl = footQuery(".yl-cart-pickup-when");
      var whereEl = footQuery(".yl-cart-pickup-where");
      var cutoffEl = footQuery(".yl-cart-pickup-cutoff");
      if (whenEl) whenEl.textContent = detail.when;
      if (whereEl) whereEl.textContent = detail.where;
      if (cutoffEl) cutoffEl.textContent = detail.cutoff || "";
      if (state.isPickup) syncCartExpressCheckout();
      announce("Pick-up market set to " + state.pickupMarket + ".");
    });
    var pickupContainer = footQuery("#yl-cart-pickup-select-container");

    bindGiftCb("pickup", (on) => {
      state.isPickup = on;
      state.optionsOpen = true;
      if (pickupContainer) pickupContainer.style.display = on ? "block" : "none";
      if (pickupSelect?.value) state.pickupMarket = pickupSelect.value;
      return on
        ? tr("cart.pickupOn", "Local market pick-up selected. Shipping is free.") +
            (state.pickupMarket ? " " + state.pickupMarket : "")
        : tr("cart.pickupOff", "Local market pick-up deselected. Shipping applies.");
    });
  }

  root.YL_CART_OPTIONS = { renderBody, bind };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_CART_OPTIONS;
})(typeof window !== "undefined" ? window : this);
