/**
 * @fileoverview Lazy-loaded Upsell Suggestions ranker, rail renderer, hold
 * release, and quick-add handler for the cart drawer. Loaded asynchronously
 * after first paint by assets/js/cart-drawer.js via utils.loadModule so
 * first-open cart JS stays lean.
 */
/* global module */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isStr = (v) => typeof v === "string";
  var isNum = (v) => typeof v === "number";

  /* Best-practice cart-drawer lever: 2-3 relevant, one-click suggestions
   typically add 5-10% to AOV. We only ever suggest real, in-stock products
   that aren't already in the cart. */
  var UPSELL_SLOTS = 3;
  /* How long a tapped card says "Added" before the next suggestion takes its
   place. Long enough to read, and longer than any double tap. */
  var UPSELL_HOLD_MS = 1800;
  /* Longer than a double tap, shorter than a thought. */
  var UPSELL_REVEAL_MS = 600;

  /* Everything a line already brings with it: its own product, and for a
   Build-a-Box or a gift set the products inside. The drawer used to offer
   "You Might Also Like: Miracle Balm" to someone whose box already held
   one (2026-12 rendered audit). */
  var productIdsInCart = (h) => {
    var held = {};
    h.state.items.forEach((it) => {
      if (!it) return;
      held[it.id] = true;
      var members = null;
      if (it.id === "custom-box") {
        members = it.boxProductIds;
      } else {
        var bundle = h.ctx.catalogBundle(it.id);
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

  /* Every product that could be suggested, ranked by cart pairings,
   remaining shipping/gift milestone gap, featured flag, and catalog order. */
  var upsellCandidates = (h) => {
    var catalog = h.ctx.getCatalog()?.products || [];
    var inCart = productIdsInCart(h);
    var pMap = h.getCartProductMap();
    var pairs = {};
    Object.keys(inCart).forEach((id) => {
      (h.root.YL_PRODUCT_DETAILS?.[id]?.pairsWith || pMap.get(id)?.pairsWith || []).forEach(
        (pid) => {
          pairs[pid] = (pairs[pid] || 0) + 1;
        }
      );
    });
    var ms = h.ctx.calculateMilestoneStatus(
      h.physicalSubtotal(h.state.items),
      null,
      h.state.isPickup
    );
    var gap = !h.state.isPickup && ms && !ms.isAllUnlocked && ms.remaining > 0 ? ms.remaining : 0;
    var ranked = [];
    catalog.forEach((p, i) => {
      if (!p || p.stock === 0 || p.comingSoon || inCart[p.id] || p.id === h.GIFT_CARD_ID) return;
      var opts = h.upsellOpts(p);
      if (opts && !opts.length) return;
      var price = h.upsellPrice(p, h.pickUpsellOpt(opts));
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
  var upsellSlots = (h) => {
    var candidates = upsellCandidates(h);
    var byId = {};
    candidates.forEach((p) => (byId[p.id] = p));
    var hold = h.state.upsellHold || {};
    var used = {};
    var slots = (h.state.upsellSlots || []).map((id) =>
      byId[id] || hold[id] ? ((used[id] = 1), id) : null
    );
    var pool = candidates.filter((p) => !used[p.id]);
    for (var i = 0; i < UPSELL_SLOTS; i++) {
      if (slots[i] == null && pool.length) slots[i] = pool.shift().id;
    }
    h.state.upsellSlots = slots = slots.filter(Boolean).slice(0, UPSELL_SLOTS);
    var pMap = h.getCartProductMap();
    return slots
      .map((id) => ({ product: byId[id] || pMap.get(id), added: !!hold[id] }))
      .filter((s) => s.product);
  };

  function upsellHTML(h) {
    if (!h) return "";
    var picks = upsellSlots(h);
    if (!picks.length) return "";
    var { escapeHtml, rootRelativeImage, money, tr, cartSvg, formatDelta } = h;
    var hold = h.state.upsellHold || {};
    var cards = picks
      .map((slot) => {
        var p = slot.product;
        var opts = h.upsellOpts(p);
        var chosen = h.pickUpsellOpt(opts, slot.added && isStr(hold[p.id]) ? hold[p.id] : "");
        var price = h.upsellPrice(p, chosen);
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
                    h.upsellPrice(p, o) +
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
  }

  var upsellCard = (id, h) => {
    return (
      [...(h.footEl?.querySelectorAll?.("[data-upsell-add]") || [])].find(
        (c) => c?.getAttribute?.("data-upsell-add") === id
      ) || null
    );
  };

  /* The "Added" cards give way to the next suggestions. Only the upsell row
   is replaced -- a full render() here, two seconds after the tap, would
   wipe whatever the shopper had started typing in a code box or the gift
   note in the meantime. */
  function releaseUpsellHold(h) {
    if (!h) return;
    var state = h.state;
    var held = state.upsellHold || {};
    state.upsellHold = null;
    clearTimeout(state.upsellHoldTimer);
    state.upsellHoldTimer = null;
    if (!h.footEl || !state.items.length) return;
    var row = h.footQuery(".yl-cart-upsell");
    if (!row?.parentNode || !document.createElement) return;
    var focusedId = document.activeElement?.getAttribute?.("data-upsell-add") || null;
    var focusedSlot =
      focusedId && held[focusedId] ? (state.upsellSlots || []).indexOf(focusedId) : -1;
    var html = upsellHTML(h);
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
      if (!h.focusQuietly(nextId ? upsellCard(nextId, h) : null)) {
        var heldLabel = isStr(held[focusedId]) ? held[focusedId] : "";
        h.restoreLineFocus(h.lineKey({ id: focusedId, variantLabel: heldLabel }), "inc");
      }
    }
  }

  function addUpsell(id, chosenLabel, h) {
    if (!h) return;
    var state = h.state;
    if (state.upsellHold?.[id]) return;
    if (state.upsellSwapAt && Date.now() - state.upsellSwapAt < 400) return;
    var p = h.getCartProductMap().get(id);
    if (!p) return;
    var opts = h.upsellOpts(p);
    var opt = opts ? h.pickUpsellOpt(opts, chosenLabel) : null;
    if (opts && !opt) return;
    var variantLabel = opt?.label || "";
    var beforeTop = upsellCard(p.id, h)?.getBoundingClientRect?.().top ?? null;
    state.items = h.ctx.addToList(
      state.items,
      h.ctx.makeCartLine({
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
    state.upsellHoldTimer = setTimeout(() => releaseUpsellHold(h), UPSELL_HOLD_MS);
    h.save();
    h.render();
    var afterTop = upsellCard(p.id, h)?.getBoundingClientRect?.().top;
    if (beforeTop !== null && h.drawer && isNum(afterTop)) {
      var shift = afterTop - beforeTop;
      if (Math.abs(shift) > 1) h.drawer.scrollTop += shift;
    }
    var newKey = h.lineKey({ id: p.id, variantLabel: variantLabel });
    h.focusQuietly(upsellCard(p.id, h));
    var tappedAt = Date.now();
    h.resetDrawerTouchedAt();
    setTimeout(() => {
      if (h.getDrawerTouchedAt() <= tappedAt)
        h.revealInDrawer(h.lineControl(newKey, "remove")?.closest?.(".yl-cart-line"));
    }, UPSELL_REVEAL_MS);
    h.ctx.announceAdded(p.name);
    h.ctx.applyPendingPromo();
  }

  function onVariantChange(sel, h) {
    if (!sel || !h) return;
    var btn = sel.closest(".yl-cart-upsell-wrap")?.querySelector("[data-upsell-add]");
    if (!btn || btn.classList.contains("is-added")) return;
    btn.setAttribute("data-upsell-variant", sel.value);
    var lbl = btn.querySelector(".yl-cart-upsell-add");
    var price = Number(sel.options?.[sel.selectedIndex]?.getAttribute("data-price"));
    if (lbl && isFinite(price)) {
      lbl.textContent = h.tr("tpl.upsellAdd", { price: h.money(price) }, "+ Add " + h.money(price));
    }
  }

  root.YL_CART_UPSELLS = { upsellHTML, addUpsell, releaseUpsellHold, onVariantChange };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_CART_UPSELLS;
})(typeof window !== "undefined" ? window : this);
