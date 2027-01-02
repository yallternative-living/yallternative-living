/**
 * @fileoverview Saved-for-later section renderer and actions for the cart drawer.
 * Loaded on demand in parallel with cart-drawer.js by assets/js/cart.js so
 * cart-drawer.js stays within its gzip performance budget.
 */
/* global module */
((root) => {
  "use strict";

  var K = "yl-wishlist",
    norm = (x) =>
      typeof x === "string"
        ? [x.trim(), ""]
        : [x?.id?.trim?.() || "", x?.variantLabel?.trim?.() || ""];

  var wishRead = (w) => {
    var r = w?.YL_WISHLIST?.getWishlist?.();
    if (Array.isArray(r)) return r;
    try {
      return Array.isArray((r = JSON.parse(w?.localStorage?.getItem?.(K) || "[]"))) ? r : [];
    } catch {
      return [];
    }
  };

  var wishMut = (w, id, oldV, newV) => {
    var wl = w?.YL_WISHLIST;
    if (wl?.remove) {
      wl.remove(id, oldV);
      if (newV != null) wl.add?.(id, newV);
      return;
    }
    var s = {},
      out = [];
    wishRead(w).forEach((x) => {
      var [a, b] = norm(x);
      if (a === id && b === oldV) {
        if (newV == null) return;
        b = newV;
      }
      if (a && !s[a + "\0" + b]) s[a + "\0" + b] = out.push({ id: a, variantLabel: b });
    });
    try {
      w?.localStorage?.setItem?.(K, JSON.stringify(out));
    } catch {
      /* ignore */
    }
  };

  var canFit = (h, l) => {
    var r = h.ctx.roomFor?.(h.state.items, l, l.maxQty, h.ctx.getCatalog?.());
    return (
      r == null ||
      r > h.state.items.reduce((s, i) => s + (h.lineKey(i) === h.lineKey(l) ? +i.qty || 0 : 0), 0)
    );
  };

  var readSaved = (h) => {
    var pMap = h.getCartProductMap(),
      seen = {},
      out = [],
      c = h.ctx;
    wishRead(h.root).forEach((it) => {
      var [id, v] = norm(it),
        k = id + "\0" + v;
      if (!id || seen[k]) return;
      seen[k] = 1;
      var p = pMap.get(id);
      if (!p) return;
      var o = p.variants?.options,
        av = h.upsellOpts(p),
        opt = o?.length
          ? (v && o.find((x) => x?.label === v)) || h.pickUpsellOpt(av) || o[0]
          : null,
        cnt = c.optionCounted(p),
        stk = opt && cnt ? opt.stock : p.stock,
        pOos = p.inStock === false || p.comingSoon,
        s = pOos || (opt && c.isOptionSoldOut(opt)) || (stk != null && stk <= 0 && (!o || cnt)),
        l = c.makeCartLine({
          ...p,
          variantName: opt ? p.variants.name : "",
          variantLabel: opt?.label || "",
          variantDelta: opt?.priceDelta,
          maxQty: stk > 0 ? stk : null
        });
      c.applyOptionStock?.(l, p);
      out.push([id, v, p, o, opt, l, s, s && !pOos && av?.length, !s && canFit(h, l)]);
    });
    return out;
  };

  function savedForLaterHTML(isEmpty, h) {
    var saved = h && readSaved(h);
    if (!saved?.length) return "";
    var e = h.escapeHtml,
      t = h.tr,
      btn = (cls, act, ex, txt) =>
        `<button type="button" class="${cls}" data-cart-action="${act}-saved"${ex}>${txt}</button>`,
      rows = saved
        .map(([i, v, p, o, c, , s, a, k]) => {
          var vLbl = c?.label || v,
            at = ` data-id="${e(i)}" data-variant="${e(v)}"`,
            nm = e(p.name),
            lbl = s
              ? t("shop.soldOut", "Sold out")
              : k
                ? t("cart.moveToBag", "Move to bag")
                : t("cart.maxInBag", "Max in bag"),
            vn = p.variants?.name || "Option",
            m = o?.length > 1 && vn !== "Amount";
          return (
            `<div class="yl-cart-saved-item">` +
            (p.image
              ? `<img class="yl-cart-saved-img" src="${e(h.rootRelativeImage(p.image))}" alt="" width="40" height="40" loading="lazy">`
              : "") +
            `<div class="yl-cart-saved-info"><a class="yl-cart-saved-name" href="/products/${e(i)}.html">${nm}</a>` +
            `<span class="yl-cart-saved-meta">${!m && vLbl ? e(vLbl) + " · " : ""}${h.money(h.upsellPrice(p, c))}</span>` +
            (m
              ? `<span class="yl-select-wrap"><select class="yl-cart-variant-select" data-cart-action="saved-variant"${at} aria-label="${e(vn)} for ${nm}">${h.fallbackOpts(o, vLbl)}</select></span>` +
                (a
                  ? `<span class="yl-cart-saved-oos">Sold out. Pick an in-stock option.</span>`
                  : "")
              : "") +
            `<div class="yl-cart-saved-actions">` +
            btn(
              "btn btn-outline btn-sm yl-cart-saved-move",
              "move",
              `${at} aria-label="Move ${nm} to bag"${k ? "" : " disabled"}`,
              lbl
            ) +
            btn(
              "yl-cart-save-btn yl-cart-saved-remove",
              "remove",
              `${at} aria-label="Remove ${nm} from saved items"`,
              t("cart.remove", "Remove")
            ) +
            `</div></div></div>`
          );
        })
        .join("");
    return h.optToggle(
      " yl-cart-saved-wrap",
      h.state.savedOpen ?? !!isEmpty,
      "yl-cart-saved-panel",
      t("cart.savedForLater", "Saved for later"),
      "",
      saved.length + "",
      (saved.some((x) => x[8])
        ? btn("btn btn-outline btn-sm", "move-all", "", "Move all to bag")
        : "") + rows,
      ' data-cart-action="toggle-saved"'
    );
  }

  function actSaved(id, v, move, h) {
    if (!h) return;
    var w = h.root,
      c = h.ctx,
      d = h.drawer,
      fq = h.focusQuietly,
      saved = readSaved(h),
      nv = move?.v,
      all = move === "all",
      idx = all ? -1 : saved.findIndex((x) => x[0] === id && x[1] === v),
      item = saved[idx],
      fk = "",
      m = 0,
      sk = 0;
    if (nv) {
      if (!id) return;
      wishMut(w, id, v, nv);
    } else if (move) {
      (all ? saved : item ? [item] : []).forEach((s) => {
        if (!s[6] && canFit(h, s[5])) {
          var before = h.state.items.reduce((n, x) => n + (+x.qty || 0), 0);
          h.state.items = c.addToList(h.state.items, s[5]);
          var after = h.state.items.reduce((n, x) => n + (+x.qty || 0), 0);
          if (after > before) {
            wishMut(w, s[0], s[1]);
            m++;
            fk = fk || h.lineKey(s[5]);
          } else sk++;
        } else sk++;
      });
      if (!m) return;
      h.save();
    } else wishMut(w, id, v);
    h.render();
    if (nv) {
      if (item) h.announce(`${item[2].name} updated to ${nv}.`);
      var escId = String(id).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      return fq(d.querySelector(`select[data-id="${escId}"]`));
    }
    if (move) c.applyPendingPromo();
    if (all) h.announce(`Moved ${m} to bag${sk ? ` (${sk} sold out skipped)` : ""}.`);
    else if (move) c.announceAdded(item[2].name);
    else if (item) h.announce(`Removed ${item[2].name} from saved items.`);
    var btns = d.querySelectorAll(".yl-cart-saved-actions button");
    fq(
      (!all && btns[idx]) ||
        (fk && h.lineControl(fk, "inc")) ||
        (!move && btns[btns.length - 1]) ||
        d.querySelector('[data-cart-action="toggle-saved"],.yl-cart-empty-cta,.yl-cart-close')
    );
  }

  root.YL_CART_SAVED = { savedForLaterHTML, actSaved };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_CART_SAVED;
})(typeof window !== "undefined" ? window : this);
