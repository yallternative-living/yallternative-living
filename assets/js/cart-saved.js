/**
 * @fileoverview Saved-for-later section renderer and actions for the cart drawer.
 * Loaded on demand in parallel with cart-drawer.js by assets/js/cart.js so
 * cart-drawer.js stays within its gzip performance budget.
 */
/* global module */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isFn = (v) => typeof v === "function";
  var isStr = (v) => typeof v === "string";
  var isNum = (v) => typeof v === "number";

  var wishNorm = (x) => [
    isStr(x) ? x.trim() : isStr(x?.id) ? x.id.trim() : "",
    isStr(x?.variantLabel) ? x.variantLabel.trim() : ""
  ];

  var wishRead = (win) => {
    var raw = win?.YL_WISHLIST?.getWishlist?.();
    if (isArr(raw)) return raw;
    try {
      raw = JSON.parse(win?.localStorage?.getItem?.("yl-wishlist") || "[]");
      return isArr(raw) ? raw : [];
    } catch {
      return [];
    }
  };

  var readSaved = (h) => {
    var pMap = h.getCartProductMap();
    var seen = {};
    var out = [];
    wishRead(h.root).forEach((it) => {
      var [id, v] = wishNorm(it);
      if (!id || seen[id + "\0" + v]) return;
      seen[id + "\0" + v] = 1;
      var p = pMap.get(id);
      if (!p) return;
      var opts = isArr(p.variants?.options) && p.variants.options.length ? p.variants.options : 0;
      var opt = opts
        ? (v && opts.find((o) => o?.label === v)) || h.pickUpsellOpt(h.upsellOpts(p), "") || opts[0]
        : null;
      var counted = h.ctx.optionCounted(p);
      var stock = opt && counted ? opt.stock : p.stock;
      var soldOut =
        p.inStock === false ||
        p.comingSoon === true ||
        (opt && h.ctx.isOptionSoldOut(opt)) ||
        (isNum(stock) && stock <= 0 && (!opts || counted));
      var line = h.ctx.makeCartLine({
        id,
        name: p.name,
        price: p.price,
        image: p.image,
        category: p.category,
        variantName: (opt && p.variants?.name) || "",
        variantLabel: opt?.label || "",
        variantDelta: opt?.priceDelta,
        maxQty: isNum(stock) && stock > 0 ? stock : null
      });
      var room = isFn(h.ctx.roomFor)
        ? h.ctx.roomFor(h.state.items, line, line.maxQty, h.ctx.getCatalog?.())
        : null;
      var curQty = (h.state.items || []).reduce(
        (sum, it) => (h.lineKey(it) === h.lineKey(line) ? sum + (Number(it.qty) || 0) : sum),
        0
      );
      out.push({
        id,
        v,
        p,
        opt,
        line,
        soldOut,
        canAdd: !soldOut && (room == null ? true : room > curQty)
      });
    });
    return out;
  };

  var dropSaved = (win, id, v) => {
    if (isFn(win?.YL_WISHLIST?.remove)) return win.YL_WISHLIST.remove(id, v);
    try {
      win?.localStorage?.setItem?.(
        "yl-wishlist",
        JSON.stringify(
          wishRead(win).filter((x) => {
            var [xi, xv] = wishNorm(x);
            return xi !== id || xv !== v;
          })
        )
      );
    } catch {
      /* ignore storage errors */
    }
  };

  function savedForLaterHTML(isEmpty, h) {
    if (!h) return "";
    var saved = readSaved(h);
    if (!saved.length) return "";
    var open = typeof h.state.savedOpen === "boolean" ? h.state.savedOpen : !!isEmpty;
    var esc = h.escapeHtml;
    var rows = saved
      .map((s) => {
        var vLbl = s.opt?.label || s.v;
        var attrs = ` data-id="${esc(s.id)}" data-variant="${esc(s.v)}"`;
        var nm = esc(s.p.name);
        var lbl = s.soldOut
          ? h.tr("shop.soldOut", "Sold out")
          : s.canAdd
            ? h.tr("cart.moveToBag", "Move to bag")
            : h.tr("cart.maxInBag", "Max in bag");
        return (
          `<div class="yl-cart-saved-item">` +
          (s.p.image
            ? `<img class="yl-cart-saved-img" src="${esc(h.rootRelativeImage(s.p.image))}" alt="" width="40" height="40" loading="lazy">`
            : "") +
          `<div class="yl-cart-saved-info"><span class="yl-cart-saved-name">${nm}</span>` +
          `<span class="yl-cart-saved-meta">${vLbl ? esc(vLbl) + " · " : ""}${esc(h.money(h.upsellPrice(s.p, s.opt)))}</span>` +
          `<div class="yl-cart-saved-actions">` +
          `<button type="button" class="btn btn-outline btn-sm yl-cart-saved-move" data-cart-action="move-saved"${attrs} aria-label="Move ${nm} to bag"${s.canAdd ? "" : " disabled"}>${esc(lbl)}</button>` +
          `<button type="button" class="yl-cart-save-btn yl-cart-saved-remove" data-cart-action="remove-saved"${attrs} aria-label="Remove ${nm} from saved items">${esc(h.tr("cart.remove", "Remove"))}</button>` +
          `</div></div></div>`
        );
      })
      .join("");
    return h.optToggle(
      " yl-cart-saved-wrap",
      open,
      "yl-cart-saved-panel",
      h.tr("cart.savedForLater", "Saved for later"),
      "",
      String(saved.length),
      rows,
      ' data-cart-action="toggle-saved"'
    );
  }

  function actSaved(id, v, move, h) {
    if (!h) return;
    var saved = readSaved(h);
    var idx = saved.findIndex((s) => s.id === id && s.v === v);
    var item = saved[idx];
    if (move && (!item || !item.canAdd)) return;
    if (move) h.state.items = h.ctx.addToList(h.state.items, item.line);
    dropSaved(h.root, id, v);
    if (move) h.save();
    h.render();
    if (move) {
      h.ctx.announceAdded(item.p.name);
      h.ctx.applyPendingPromo();
    } else if (item) {
      h.announce("Removed " + item.p.name + " from saved items.");
    }
    var sel = move ? ".yl-cart-saved-move" : ".yl-cart-saved-remove,.yl-cart-saved-move";
    var btns = h.drawer.querySelectorAll(sel);
    h.focusQuietly(
      btns[idx] ||
        (move ? h.lineControl(h.lineKey(item.line), "inc") : btns[btns.length - 1]) ||
        h.drawer.querySelector(
          '[data-cart-action="toggle-saved"],.yl-cart-empty-cta,.yl-cart-close'
        )
    );
  }

  root.YL_CART_SAVED = { savedForLaterHTML, actSaved };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_CART_SAVED;
})(typeof window !== "undefined" ? window : this);
