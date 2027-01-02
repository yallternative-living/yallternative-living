/**
 * @fileoverview Lazy-loaded cart drawer line mutation, gift-card validation,
 * variant swap, save-for-later, and undo timer handlers.
 * Loaded on demand in parallel with assets/js/cart-drawer.js inside loadCartDrawer().
 */
/* global module, require */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isFn = (v) => typeof v === "function";
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;
  var env = () => (typeof window !== "undefined" ? window : root);
  var getUtils = () => env().YL_UTILS || root.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var getDispatch = () => env().YL_DISPATCH || root.YL_DISPATCH || cjsReq("./dispatch.js") || {};
  var tr = (...a) => getUtils().tr(...a);
  var money = (v) => getUtils().money(v);
  var clampQty = (qty, maxQty) => getUtils().clampQty(qty, maxQty);
  var normalizeBundleVariants = (raw) => getUtils().normalizeBundleVariants(raw);
  var GIFT_CARD_ID = getUtils().GIFT_CARD_ID;

  /* How long a removed line can be brought back. The notice's clock is
     restarted, not run out, while someone is on it (see armUndoTimer). */
  var UNDO_MS = 8000;
  var UNDO_RECHECK_MS = 3000;

  var setGiftField = (items, key, prop, val, d) => {
    var list = (items || []).slice(),
      idx = d.findLineIndex(list, key),
      orig = list[idx],
      clean = String(val || "").trim();
    if (!orig || orig.id !== GIFT_CARD_ID || (orig[prop] || "") === clean) {
      return { items: list, item: orig || null, changed: false };
    }
    return { items: list, item: (list[idx] = { ...orig, [prop]: clean }), changed: true };
  };

  var setGiftDeliverInList = (items, key, nextDate, d) =>
    setGiftField(items, key, "giftDeliverOn", nextDate, d);

  var setGiftRecipientInList = (items, key, nextEmail, d) =>
    setGiftField(items, key, "giftRecipientEmail", nextEmail, d);

  var isValidGiftEmail = (raw) => {
    var v = String(raw ?? "").trim();
    return !v || (v.length <= 254 && /^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/.test(v));
  };

  var giftRecipientErr = (raw) =>
    isValidGiftEmail(raw)
      ? ""
      : tr("gift.cartBadRecipient", "Please enter a valid recipient email.");

  var invalidGiftRecipient = (items, d) => {
    for (var it of items || []) {
      var err = it?.id === GIFT_CARD_ID ? giftRecipientErr(it.giftRecipientEmail) : "";
      if (err) return { key: d.lineKey(it), item: it, error: err };
    }
    return null;
  };

  var invalidGiftDeliver = (items, now, d) => {
    var min = getUtils().todayInEastern(now);
    var disp = getDispatch();
    for (var it of items || []) {
      var err = it?.id === GIFT_CARD_ID ? disp.giftDeliverError(it.giftDeliverOn, min) : "";
      if (err) return { key: d.lineKey(it), item: it, error: err };
    }
    return null;
  };

  var changeVariantInList = (items, key, nextLabel, product, d) => {
    var list = (items || []).slice();
    var idx = d.findLineIndex(list, key);
    var orig = idx !== -1 ? list[idx] : null;
    if (
      !orig ||
      orig.id === GIFT_CARD_ID ||
      orig.id === "custom-box" ||
      normalizeBundleVariants(orig.bundleVariants)
    ) {
      return { items: list, item: orig, key: key, changed: false };
    }
    var p = product || d.catalogEntry(orig.id);
    var opts = isArr(p?.variants?.options) ? p.variants.options : null;
    var opt = opts && opts.length >= 2 ? opts.find((o) => o && o.label === nextLabel) : null;
    if (!opt || d.isOptionSoldOut(opt) || orig.variantLabel === opt.label) {
      return { items: list, item: orig, key: key, changed: false };
    }
    var updated = { ...orig, variantLabel: opt.label, variantDelta: Number(opt.priceDelta) || 0 };
    d.applyOptionStock(updated, p);
    var nextKey = d.lineKey(updated);
    var existingIdx = d.findLineIndex(list, nextKey, idx);
    var cap =
      updated.maxQty || updated.maxQty === 0
        ? updated.maxQty
        : existingIdx !== -1
          ? list[existingIdx].maxQty
          : null;
    list[idx] = updated;
    var room = d.roomFor(list, updated, cap);
    if (existingIdx !== -1) {
      var existing = { ...list[existingIdx] };
      if (room !== 0) existing.qty = clampQty(existing.qty + updated.qty, room);
      if (updated.maxQty || updated.maxQty === 0) existing.maxQty = updated.maxQty;
      if (updated.stockKey) existing.stockKey = updated.stockKey;
      list[existingIdx] = existing;
      list.splice(idx, 1);
      return { items: list, item: existing, key: nextKey, changed: true };
    }
    if (room !== null && room > 0) updated.qty = clampQty(updated.qty, room);
    return { items: list, item: updated, key: nextKey, changed: true };
  };

  var compositeSuffix = (res, cartTotals) =>
    (res.merged ? ", merged with matching item" : "") +
    (res.stockCapped ? ", quantity adjusted to available stock" : "") +
    ", estimated total " +
    money(cartTotals().estimatedTotal);

  var create = (c) => {
    var state = c.state;
    var restoreLineFocus = (key, action, memberId) =>
      !!c.getDrawer?.()?.restoreLineFocus?.(key, action, memberId);

    /* The Undo notice used to vanish eight seconds after the removal no matter
       what: a keyboard user who had tabbed to Undo, or a thumb hovering over
       it, watched it disappear mid-reach. It now leaves only when nobody is on
       it -- not focused, not hovered -- and checks again shortly if someone is. */
    var armUndoTimer = (ms) => {
      clearTimeout(state.undoTimer);
      state.undoTimer = setTimeout(() => {
        var notice = c.getDrawer?.()?.footQuery?.(".yl-cart-undo-notice") || null;
        var active = typeof document !== "undefined" ? document.activeElement : null;
        var inUse = false;
        if (notice) {
          try {
            inUse = !!(active && notice.contains?.(active)) || !!notice.matches?.(":hover");
          } catch {
            inUse = false;
          }
        }
        if (inUse) {
          armUndoTimer(UNDO_RECHECK_MS);
          return;
        }
        state.undoItem = null;
        state.undoTimer = null;
        // Remove only the undo banner instead of re-rendering footEl so
        // in-progress gift note / promo / gift-card typing is never wiped.
        if (notice && notice.parentNode) notice.parentNode.removeChild(notice);
        c.syncDockHeight();
      }, ms);
    };

    var removeLine = (key, saved) => {
      var idx = c.findLineIndex(state.items, key);
      var removed = idx !== -1 ? state.items[idx] : null;
      if (removed) {
        state.undoItem = { item: removed, index: idx, saved: !!saved };
        armUndoTimer(UNDO_MS);
      }
      state.items = state.items.filter((it) => c.lineKey(it) !== key);
      if (!state.items.length) {
        state.isPickup = false;
        state.pickupMarket = "";
        state.isGiftOrder = false;
        state.giftMessage = "";
        state.giftWrap = false;
        state.hidePrices = true;
        state.orderNote = "";
        state.orderNoteOpen = false;
      }
      c.save();
      c.render();
      if (!removed) return;
      c.restoreFooterFocus(".yl-cart-undo-btn");
      var name = removed.name || "Item";
      c.announce(
        saved
          ? tr(
              "tpl.cartSavedAnnounce",
              { item: name },
              "Saved " + name + " for later. Undo available"
            )
          : tr("tpl.cartRemovedAnnounce", { item: name }, "Removed " + name + ". Undo available")
      );
      if (removed.id === GIFT_CARD_ID) c.applyPendingPromo();
    };

    var changeQty = (key, delta) => {
      var changed = null;
      for (var i = 0; i < state.items.length; i++) {
        if (c.lineKey(state.items[i]) === key) {
          var next = state.items[i].qty + delta;
          if (next < 1) {
            removeLine(key);
            return;
          }
          var room = c.roomFor(state.items, state.items[i], state.items[i].maxQty);
          // room 0 with a line already in the cart (stock dropped since it was
          // added): the line may shrink but never grow.
          state.items[i].qty =
            room === 0 ? Math.min(state.items[i].qty, next) : clampQty(next, room);
          changed = state.items[i];
          break;
        }
      }
      c.save();
      c.render();
      if (!changed) return;
      /* The list was just rebuilt: put focus back on the button that was
         pressed and say what it did. Before this, "+" answered a screen reader
         with silence and a keyboard with focus on <body>. */
      restoreLineFocus(key, delta > 0 ? "inc" : "dec");
      var total = money(c.cartTotals().estimatedTotal);
      c.announce(
        tr(
          "tpl.cartQtyAnnounce",
          { qty: changed.qty, total: total },
          "Quantity " + changed.qty + ", estimated total " + total
        )
      );
      if (delta > 0) c.applyPendingPromo();
    };

    var changeVariant = (key, nextLabel) => {
      var res = changeVariantInList(state.items, key, nextLabel, null, c);
      if (!res.changed) {
        c.render();
        return;
      }
      state.items = res.items;
      c.save();
      c.render();
      restoreLineFocus(res.key, "variant");
      var total = money(c.cartTotals().estimatedTotal);
      c.announce(
        tr(
          "tpl.cartVariantAnnounce",
          { item: res.item.name, variant: res.item.variantLabel, total: total },
          res.item.name + " updated to " + res.item.variantLabel + ", estimated total " + total
        )
      );
      c.applyPendingPromo();
    };

    var changeCompositeVariant = (key, memberId, nextLabel) => {
      if (!c.getCompMod()) c.ensureCompositeLoaded();
      var res = c.changeCompositeVariantInList(state.items, key, memberId, nextLabel);
      if (!res.changed) {
        c.render();
        if (res.stockCapped)
          c.announce(tr("cart.maxReached", "That's all I have of this one right now."));
        restoreLineFocus(key, "composite-variant", memberId);
        return false;
      }
      state.items = res.items;
      c.save();
      c.render();
      restoreLineFocus(res.key, "composite-variant", memberId);
      c.announce(
        (c.catalogEntry(memberId)?.name || res.item.name) +
          " updated to " +
          nextLabel +
          compositeSuffix(res, c.cartTotals)
      );
      c.applyPendingPromo();
      return true;
    };

    var updateGiftField = (fn, key, val, act, fallback) => {
      var res = fn(state.items, key, val, c);
      if (!res.changed) return;
      state.items = res.items;
      c.save();
      c.clearCheckoutError();
      c.render();
      var v = res.item?.[act === "deliver-date" ? "giftDeliverOn" : "giftRecipientEmail"] || "";
      restoreLineFocus(key, act === "deliver-date" ? v && act : act);
      c.announce(v || fallback);
    };

    var setGiftDeliverOn = (key, nextDate) =>
      updateGiftField(setGiftDeliverInList, key, nextDate, "deliver-date", "Send now");

    var setGiftRecipientEmail = (key, nextEmail) =>
      updateGiftField(
        setGiftRecipientInList,
        key,
        nextEmail,
        "recipient-email",
        tr("gift.cartRecipientCleared", "Recipient cleared")
      );

    var saveForLater = (key) => {
      var idx = c.findLineIndex(state.items, key);
      var item = idx !== -1 ? state.items[idx] : null;
      var id = item && item.id;
      if (!id) return;
      var w = env();
      if (w.YL_WISHLIST?.add) {
        w.YL_WISHLIST.add(id, item.variantLabel || "");
      } else {
        try {
          var list = JSON.parse(localStorage.getItem("yl-wishlist") || "[]");
          if (!isArr(list)) list = [];
          if (!list.includes(id)) {
            list.push(id);
            localStorage.setItem("yl-wishlist", JSON.stringify(list));
          }
        } catch {
          /* storage unavailable */
        }
      }
      removeLine(key, true);
    };

    var undoRemove = () => {
      if (!state.undoItem) return;
      var entry = state.undoItem;
      state.undoItem = null;
      clearTimeout(state.undoTimer);
      state.undoTimer = null;
      var entryKey = c.lineKey(entry.item);
      var exists = state.items.some((it) => c.lineKey(it) === entryKey);
      /* Another size added since may hold the units this line had. */
      var asked = entry.item.qty;
      var before = c.lineQty(entry.item);
      var room = c.roomFor(state.items, entry.item, entry.item.maxQty);
      if (exists) {
        state.items = c.addToList(state.items, entry.item);
      } else if (room !== 0) {
        entry.item.qty = clampQty(asked, room);
        state.items.splice(Math.min(entry.index, state.items.length), 0, entry.item);
      }
      c.save();
      c.render();
      if (c.noteStockCap(entry.item, asked, before)) return;
      /* Undo has gone with its notice; focus lands on the line it restored. */
      restoreLineFocus(entryKey, "remove");
      c.revealInDrawer(c.lineControl(entryKey, "remove")?.closest?.(".yl-cart-line"));
      c.announce(entry.item.name + " put back in your cart");
      c.applyPendingPromo();
    };

    return {
      giftRecipientErr,
      invalidGiftDeliver: (items, now) => invalidGiftDeliver(items, now, c),
      invalidGiftRecipient: (items) => invalidGiftRecipient(items, c),
      changeQty,
      changeVariant,
      changeCompositeVariant,
      setGiftDeliverOn,
      setGiftRecipientEmail,
      saveForLater,
      armUndoTimer,
      removeLine,
      undoRemove
    };
  };

  root.YL_CART_OPS = {
    isValidGiftEmail,
    setGiftField,
    setGiftDeliverInList,
    setGiftRecipientInList,
    giftRecipientErr,
    invalidGiftRecipient,
    invalidGiftDeliver,
    changeVariantInList,
    compositeSuffix,
    create
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.YL_CART_OPS;
  }
})(typeof window !== "undefined" ? window : globalThis);
