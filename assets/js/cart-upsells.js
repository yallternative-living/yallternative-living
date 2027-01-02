/**
 * @fileoverview Lazy-loaded Upsell Suggestions ranker, Mix & Match slot-1
 * badge/ranking, rail renderer, hold release, and quick-add handler.
 */
/* global module */
((root) => {
  "use strict";

  var isStr = (v) => typeof v === "string";
  var isNum = (v) => typeof v === "number";
  var SLOTS = 3;

  var addTxt = (h, price) => h.tr("tpl.upsellAdd", { price }, "+ Add " + price);

  var matchUnmet = (p, unmet, h) => {
    for (var r of unmet) {
      var m = h.findRuleOpt(p, r);
      if (m) return [r, m];
    }
  };

  var upsellSlots = (h, unmet) => {
    var { state, ctx, upsellOpts: uo, pickUpsellOpt: pu, upsellPrice: up } = h;
    var inCart = h.productIdsInCart();
    var pMap = h.getCartProductMap();
    var pairs = {};
    for (var id in inCart)
      for (var pid of h.root.YL_PRODUCT_DETAILS?.[id]?.pairsWith || pMap.get(id)?.pairsWith || [])
        pairs[pid] = (pairs[pid] || 0) + 1;
    var ms = ctx.calculateMilestoneStatus(h.physicalSubtotal(state.items), null, state.isPickup);
    var gap = !state.isPickup && !ms?.isAllUnlocked && ms?.remaining > 0 ? ms.remaining : 0;
    var ranked = [];
    (ctx.getCatalog()?.products || []).forEach((p, i) => {
      if (
        !p ||
        p.inStock === false ||
        p.stock === 0 ||
        p.comingSoon ||
        inCart[p.id] ||
        p.id === h.GIFT_CARD_ID
      )
        return;
      var opts = uo(p);
      if (opts && !opts.length) return;
      var vol = unmet.length ? matchUnmet(p, unmet, h) : null;
      var price = up(p, pu(opts, vol ? vol[1].label || "" : ""));
      ranked.push([
        p,
        vol ? 1 : 0,
        pairs[p.id] || 0,
        gap && price >= gap ? 1 : 0,
        gap ? Math.abs(price - gap) : 0,
        p.featured ? 1 : 0,
        i
      ]);
    });
    ranked.sort(
      (a, b) =>
        b[1] - a[1] ||
        b[2] - a[2] ||
        (gap ? b[3] - a[3] || a[4] - b[4] : 0) ||
        b[5] - a[5] ||
        a[6] - b[6]
    );
    var cs = ranked.map((r) => r[0]);
    var hold = state.upsellHold || {};
    var sl = (state.upsellSlots || []).map((sid) =>
      hold[sid] || cs.some((p) => p.id === sid) ? sid : null
    );
    var top = !Object.keys(hold).length && ranked[0]?.[1] && cs[0].id;
    if (top && sl[0] !== top) sl = [top, ...sl.filter((sid) => sid && sid !== top)].slice(0, SLOTS);
    var pool = cs.filter((p) => !sl.includes(p.id));
    for (var i = 0; i < SLOTS; i++) if (!sl[i] && pool.length) sl[i] = pool.shift().id;
    state.upsellSlots = sl = sl.filter(Boolean).slice(0, SLOTS);
    return sl
      .map((sid) => ({ product: pMap.get(sid), added: !!hold[sid] }))
      .filter((s) => s.product);
  };

  function upsellHTML(h) {
    if (!h) return "";
    var unmet = h.unmetRules();
    var picks = upsellSlots(h, unmet);
    if (!picks.length) return "";
    var {
      escapeHtml: e,
      rootRelativeImage: img,
      money,
      tr,
      cartSvg: svg,
      formatDelta: fd,
      upsellOpts: uo,
      pickUpsellOpt: pu,
      upsellPrice: up
    } = h;
    var hold = h.state.upsellHold || {};
    var cards = picks
      .map(({ product: p, added }) => {
        var opts = uo(p);
        var vol = !added && unmet.length ? matchUnmet(p, unmet, h) : null;
        var chosen = pu(
          opts,
          added && isStr(hold[p.id]) ? hold[p.id] : vol ? vol[1].label || "" : ""
        );
        var br = vol && vol[0];
        var bp = br && money(br.unitPrice).replace(/\.00$/, "");
        var badge = br
          ? `<span class="yl-cart-upsell-badge">${e(tr("tpl.mixMatchBadge", { price: bp }, `Mix & Match · ${bp}/ea`))}</span>`
          : "";
        var sel =
          opts?.length > 1
            ? `<select class="yl-cart-upsell-variant" name="upsell-variant-${e(p.id)}" aria-label="${e((p.variants?.name || "Option") + " for " + p.name)}"${added ? " disabled" : ""}>${opts
                .map(
                  (o) =>
                    `<option value="${e(o.label)}" data-price="${up(p, o)}"${br && h.ruleHit(p, br, o.label) ? ' data-vq="1"' : ""}${chosen?.label === o.label ? " selected" : ""}>${e(o.label + fd(o.priceDelta))}</option>`
                )
                .join("")}</select>`
            : "";
        return (
          `<div class="yl-cart-upsell-wrap"><button type="button" class="yl-cart-upsell-item${added ? " is-added" : ""}" data-upsell-add="${e(p.id)}"${chosen ? ` data-upsell-variant="${e(chosen.label)}"` : ""}${added ? ' aria-disabled="true"' : ""}>` +
          `<img src="${e(img(p.image || ""))}" alt="" width="40" height="40" loading="lazy">` +
          `<div class="yl-cart-upsell-info">${badge}<span class="yl-cart-upsell-name">${e(p.name)}</span><span class="yl-cart-upsell-add">${added ? `${svg("check", 12, "", 3)} ${e(tr("cart.upsellAdded", "Added"))}` : e(addTxt(h, money(up(p, chosen))))}</span></div></button>${sel}</div>`
        );
      })
      .join("");
    return `<div class="yl-cart-upsell"><p class="yl-cart-upsell-title">${svg("star", 12, "yl-icon")} You Might Also Like</p><div class="yl-cart-upsell-track"><div class="yl-cart-upsell-list">${cards}</div></div></div>`;
  }

  var upsellCard = (id, h) =>
    [...(h.footEl?.querySelectorAll?.(".yl-cart-upsell-item[data-upsell-add]") || [])].find(
      (c) => c?.getAttribute?.("data-upsell-add") === id
    ) || null;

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
    } else row.parentNode.removeChild?.(row);
    state.upsellSwapAt = Date.now();
    if (focusedSlot !== -1) {
      var nextId = (state.upsellSlots || [])[focusedSlot];
      if (!h.focusQuietly(nextId ? upsellCard(nextId, h) : null)) {
        h.restoreLineFocus(
          h.lineKey({ id: focusedId, variantLabel: isStr(held[focusedId]) ? held[focusedId] : "" }),
          "inc"
        );
      }
    }
  }

  function addUpsell(id, chosenLabel, h) {
    if (!h) return;
    var { state, ctx } = h;
    if (state.upsellHold?.[id] || (state.upsellSwapAt && Date.now() - state.upsellSwapAt < 400))
      return;
    var p = h.getCartProductMap().get(id);
    if (!p) return;
    var opts = h.upsellOpts(p);
    var opt = opts ? h.pickUpsellOpt(opts, chosenLabel) : null;
    if (opts && !opt) return;
    var variantLabel = opt?.label || "";
    var beforeTop = upsellCard(p.id, h)?.getBoundingClientRect?.().top ?? null;
    state.items = ctx.addToList(
      state.items,
      ctx.makeCartLine({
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
    (state.upsellHold = state.upsellHold || {})[p.id] = variantLabel || true;
    clearTimeout(state.upsellHoldTimer);
    state.upsellHoldTimer = setTimeout(() => releaseUpsellHold(h), 1800);
    h.save();
    h.render();
    var afterTop = upsellCard(p.id, h)?.getBoundingClientRect?.().top;
    if (beforeTop !== null && h.drawer && isNum(afterTop)) {
      var shift = afterTop - beforeTop;
      if (Math.abs(shift) > 1) h.drawer.scrollTop += shift;
    }
    var newKey = h.lineKey({ id: p.id, variantLabel });
    if (!h.focusQuietly(upsellCard(p.id, h))) h.restoreLineFocus?.(newKey, "inc");
    var tappedAt = Date.now();
    h.resetDrawerTouchedAt();
    setTimeout(() => {
      if (h.getDrawerTouchedAt() <= tappedAt)
        h.revealInDrawer(h.lineControl(newKey, "remove")?.closest?.(".yl-cart-line"));
    }, 600);
    ctx.announceAdded(p.name);
    ctx.applyPendingPromo();
  }

  root.YL_CART_UPSELLS = { upsellHTML, addUpsell, releaseUpsellHold };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_CART_UPSELLS;
})(typeof window !== "undefined" ? window : this);
