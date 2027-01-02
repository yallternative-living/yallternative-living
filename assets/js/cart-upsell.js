/**
 * @fileoverview Mix & Match nudges and upsell rail for cart-drawer.js.
 */
/* global module */
((root) => {
  "use strict";

  var SLOTS = 3;

  function make(h) {
    var {
        escapeHtml: e,
        tr,
        money,
        rootAbsImage,
        getProductMap,
        getVolumePricingRules,
        GIFT_CARD_ID
      } = h.u || root.YL_UTILS,
      { svg, ctx, state, uo, pu, up, fd, lk } = h,
      prods = ctx.getCatalog()?.products || [],
      rules = getVolumePricingRules() || [],
      hold = state.upsellHold || {},
      pMap = getProductMap(),
      avail = (p) => p && p.inStock !== false && !p.comingSoon && p.id !== GIFT_CARD_ID,
      hit = (p, r, v) =>
        !!ctx.itemMatchesRule?.({ id: p.id, category: p.category, variantLabel: v || "" }, r),
      unmet = rules.filter((r) => {
        var c = r?.enabled !== false ? ctx.ruleQualifyingCount(r, state.items) : 0;
        return c > 0 && c < (r.minQuantity || 2);
      }),
      findOpt = (p, r) => {
        if (!avail(p)) return;
        var o = uo(p);
        return o ? o.find((x) => hit(p, r, x.label)) : p.stock !== 0 && hit(p, r) ? {} : 0;
      },
      matchUnmet = (p) => {
        for (var r of unmet) {
          var o = findOpt(p, r);
          if (o) return [r, o];
        }
      },
      cands = () => {
        var inCart = h.ic(),
          pairs = {};
        for (var id in inCart)
          for (var pid of root.YL_PRODUCT_DETAILS?.[id]?.pairsWith || pMap.get(id)?.pairsWith || [])
            pairs[pid] = (pairs[pid] || 0) + 1;
        var ms = ctx.calculateMilestoneStatus(h.ps(state.items), null, state.isPickup),
          gap = !state.isPickup && !ms?.isAllUnlocked && ms?.remaining > 0 ? ms.remaining : 0,
          ranked = [];
        prods.forEach((p, i) => {
          if (!avail(p) || p.stock === 0 || inCart[p.id]) return;
          var o = uo(p);
          if (o && !o.length) return;
          var vol = unmet.length ? matchUnmet(p) : null,
            pr = up(p, pu(o, vol ? vol[1].label || "" : ""));
          ranked.push([
            p,
            vol ? 1 : 0,
            pairs[p.id] || 0,
            gap && pr >= gap ? 1 : 0,
            gap ? Math.abs(pr - gap) : 0,
            p.featured ? 1 : 0,
            i
          ]);
        });
        return ranked
          .sort(
            (a, b) =>
              b[1] - a[1] || b[2] - a[2] || b[3] - a[3] || a[4] - b[4] || b[5] - a[5] || a[6] - b[6]
          )
          .map((r) => r[0]);
      },
      slots = () => {
        var cs = cands(),
          sl = (state.upsellSlots || []).map((id) =>
            hold[id] || cs.some((p) => p.id === id) ? id : null
          ),
          top = !Object.keys(hold).length && unmet.length && cs[0] && matchUnmet(cs[0]) && cs[0].id;
        if (top && sl[0] !== top)
          sl = [top, ...sl.filter((id) => id && id !== top)].slice(0, SLOTS);
        var pool = cs.filter((p) => !sl.includes(p.id));
        for (var i = 0; i < SLOTS; i++) if (!sl[i] && pool.length) sl[i] = pool.shift().id;
        state.upsellSlots = sl = sl.filter(Boolean).slice(0, SLOTS);
        return sl
          .map((id) => ({ product: pMap.get(id), added: !!hold[id] }))
          .filter((s) => s.product);
      },
      nudges = (ms) => {
        var lbl = e(tr("cart.mixMatchLabel", "Mix & Match:")),
          inCart;
        var pick = (r) => {
          inCart = inCart || h.ic();
          var best;
          for (var p of prods) {
            var o = findOpt(p, r),
              stk = o && (o.label && ctx.optionCounted(p) ? o.stock : p.stock),
              k = o && lk({ id: p.id, variantLabel: o.label || "" });
            if (
              !o ||
              (stk != null &&
                (stk <= 0 ||
                  state.items.reduce((s, it) => s + (lk(it) === k ? +it.qty || 1 : 0), 0) >= stk))
            )
              continue;
            var sc = (inCart[p.id] ? 2 : 0) + (p.featured ? 0 : 1);
            if (!best || sc < best[2]) best = [p, o, sc];
          }
          return best;
        };
        return rules
          .map((r) => {
            var count = ctx.ruleQualifyingCount(r, state.items),
              minQ = r.minQuantity || 2;
            if (count <= 0) return "";
            var cat =
                r.category === "salves"
                  ? tr("cart.catSalve", "salve")
                  : r.category === "soaks"
                    ? tr("cart.catSoak", "soak")
                    : r.category || "",
              item = (r.qualifyingVariant ? r.qualifyingVariant + " " : "") + cat,
              price = money(r.unitPrice),
              act = count >= minQ,
              btn = "",
              body;
            if (act) {
              var perk = ms?.nextMilestone?.reward || tr("cart.freeShippingLower", "free shipping"),
                rem =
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
              var need = minQ - count,
                all =
                  minQ === 2 ? tr("cart.both", "both") : tr("tpl.allN", { n: minQ }, "all " + minQ),
                ptr = pick(r);
              if (ptr) {
                var nm = ptr[0].name.trim().replace(/^.{12,}\s+(\S+\s+\S+)$/, "$1");
                btn = `<button type="button" class="yl-cart-salve-nudge-btn" data-upsell-add="${e(ptr[0].id)}"${
                  ptr[1].label ? ` data-upsell-variant="${e(ptr[1].label)}"` : ""
                }>${e(tr("tpl.mixMatchAdd", { name: nm }, "+ Add " + nm))}</button>`;
              }
              body = tr(
                "tpl.mixMatchNeed",
                { needed: need, item, all, price },
                `Add ${need} more ${item} to get ${all} for ${price} each!`
              );
            }
            return `<div class="yl-cart-salve-nudge${act ? " yl-cart-salve-nudge-active" : ""}"><span class="yl-cart-salve-nudge-copy">${svg(act ? "star" : "leaf", 13)} <strong>${lbl}</strong> ${e(body)}</span>${btn}</div>`;
          })
          .join("");
      },
      html = () => {
        var picks = slots();
        if (!picks.length) return "";
        var cards = picks
          .map(({ product: p, added }) => {
            var o = uo(p),
              vol = !added && unmet.length ? matchUnmet(p) : null,
              ch = pu(
                o,
                added && typeof hold[p.id] === "string" ? hold[p.id] : vol ? vol[1].label || "" : ""
              ),
              br = vol && vol[0],
              bp = br && money(br.unitPrice).replace(/\.00$/, ""),
              badge = br
                ? `<span class="yl-cart-upsell-badge">${e(
                    tr("tpl.mixMatchBadge", { price: bp }, `Mix & Match · ${bp}/ea`)
                  )}</span>`
                : "",
              sel =
                o?.length > 1
                  ? `<select class="yl-cart-upsell-variant" name="upsell-variant-${e(p.id)}" aria-label="${e(
                      (p.variants?.name || "Option") + " for " + p.name
                    )}"${added ? " disabled" : ""}>${o
                      .map(
                        (x) =>
                          `<option value="${e(x.label)}" data-price="${up(p, x)}"${
                            br && hit(p, br, x.label) ? ' data-vq="1"' : ""
                          }${ch?.label === x.label ? " selected" : ""}>${e(
                            x.label + fd(x.priceDelta)
                          )}</option>`
                      )
                      .join("")}</select>`
                  : "",
              pr = money(up(p, ch));
            return `<div class="yl-cart-upsell-wrap"><button type="button" class="yl-cart-upsell-item${
              added ? " is-added" : ""
            }" data-upsell-add="${e(p.id)}"${ch ? ` data-upsell-variant="${e(ch.label)}"` : ""}${
              added ? ' aria-disabled="true"' : ""
            }><img src="${e(rootAbsImage(p.image || ""))}" alt="" width="40" height="40" loading="lazy"><div class="yl-cart-upsell-info">${badge}<span class="yl-cart-upsell-name">${e(
              p.name
            )}</span><span class="yl-cart-upsell-add">${
              added
                ? `${svg("check", 12, "", 3)} ${e(tr("cart.upsellAdded", "Added"))}`
                : e(tr("tpl.upsellAdd", { price: pr }, "+ Add " + pr))
            }</span></div></button>${sel}</div>`;
          })
          .join("");
        return `<div class="yl-cart-upsell"><p class="yl-cart-upsell-title">${svg("star", 12, "yl-icon")} You Might Also Like</p><div class="yl-cart-upsell-track"><div class="yl-cart-upsell-list">${cards}</div></div></div>`;
      };

    return [nudges, cands, slots, html];
  }

  root.YL_CART_UPSELL = {
    volumeNudgesHTML: (ms, h) => (h ? make(h)[0](ms) : ""),
    upsellCandidates: (h) => (h ? make(h)[1]() : []),
    upsellSlots: (h) => (h ? make(h)[2]() : []),
    upsellHTML: (h) => (h ? make(h)[3]() : "")
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_CART_UPSELL;
})(typeof window !== "undefined" ? window : this);
