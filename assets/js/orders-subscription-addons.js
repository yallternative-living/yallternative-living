/* global module, require */
/** @fileoverview Lazy inline one-time add-on catalog picker and remove handler for Orders Portal subscriptions. */
(function (root) {
  "use strict";
  var P = "orders-sub-";
  var MAX_ADDONS = 5;
  var MAX_QTY = 5;
  var FALLBACK_ALLERGENS = {
    "tree-nuts": "Tree Nuts",
    beeswax: "Beeswax",
    "baking-soda": "Baking Soda",
    "essential-oils": "Essential Oils",
    lanolin: "Lanolin",
    soy: "Soy",
    fragrance: "Fragrance",
    sls: "Sodium Lauryl Sulfate (SLS)"
  };
  var EXCLUDED_CATS = { "gift-cards": 1, workshops: 1, "custom-boxes": 1, bundles: 1 };
  var WARN_SVG =
    '<svg class="orders-sub-allergen-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/>' +
    '<line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';

  var isSoldOutOpt = (o) => Boolean(o && (o.soldOut || o.inStock === false || o.stock === 0));

  function getAllergenState() {
    var prof =
      root?.YL_ALLERGEN_PROFILE ||
      (typeof module !== "undefined" && typeof require === "function"
        ? (() => {
            try {
              return require("./allergen-profile.js");
            } catch {
              return null;
            }
          })()
        : null);
    var map = root?.YL_CARD_UTILS?.ALLERGEN_MAP || FALLBACK_ALLERGENS;
    var labelFor = (k) => (prof?.labelFor ? prof.labelFor(k) : map[k] || String(k || ""));
    if (prof && typeof prof.get === "function") {
      return { excluded: prof.get(), labelFor };
    }
    var excluded = [];
    try {
      var raw = root?.localStorage?.getItem("yl_allergen_profile_v1");
      if (raw) {
        var parsed = JSON.parse(raw);
        var arr = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.exclude)
            ? parsed.exclude
            : [];
        arr.forEach((v) => {
          var k = String(v ?? "")
            .trim()
            .toLowerCase();
          if (k && Object.hasOwn(map, k) && !excluded.includes(k)) excluded.push(k);
        });
      }
    } catch {
      /* ignore storage errors */
    }
    return { excluded, labelFor };
  }

  function eligibleProducts() {
    var src = root?.YL_PRODUCTS;
    var list = Array.isArray(src) ? src : src?.products;
    if (!Array.isArray(list)) return [];
    return list.filter((p) => {
      if (!p || !p.id || p.comingSoon || p.inStock === false) return false;
      if (p.id === "yallternative-gift-card" || p.id === "custom-box") return false;
      if (p.isDigital || p.isWorkshop || p.isBundle || Array.isArray(p.products)) return false;
      if (EXCLUDED_CATS[String(p.category || "").toLowerCase()]) return false;
      if (typeof p.price !== "number" || p.price <= 0) return false;
      var opts = p.variants?.options;
      if (Array.isArray(opts) && opts.length && !opts.some((o) => o && !isSoldOutOpt(o))) {
        return false;
      }
      return true;
    });
  }

  var escHtml = (v) =>
    root?.YL_UTILS?.escapeHtml
      ? root.YL_UTILS.escapeHtml(v)
      : String(v ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");

  function addonsHtml(list, h) {
    if (!Array.isArray(list) || !list.length) return "";
    var esc = escHtml;
    return (
      '<div class="' +
      P +
      'addons"><div class="' +
      P +
      'addons-head">Added to next shipment (' +
      list.length +
      ")</div>" +
      list
        .map((a) => {
          var q0 = Math.max(1, +a.quantity || 1);
          var amt = (+a.amountCents || (+a.unitAmountCents || 0) * q0) / 100;
          var nm = esc(a.productName || a.productId || "One-time item");
          var vr = a.variantLabel ? " (" + esc(a.variantLabel) + ")" : "";
          return (
            '<div class="' +
            P +
            'addon-row" data-ii-id="' +
            esc(a.invoiceItemId || "") +
            '"><p class="' +
            P +
            'addon-meta"><strong>' +
            nm +
            "</strong>" +
            vr +
            " &middot; Qty " +
            q0 +
            " &middot; " +
            esc(h.money(amt)) +
            ' &middot; Ships free with box</p><button type="button" class="btn btn-outline btn-sm ' +
            P +
            'addon-remove-btn" data-ii-id="' +
            esc(a.invoiceItemId || "") +
            '">Remove</button></div>'
          );
        })
        .join("") +
      "</div>"
    );
  }

  function syncPendingSection(card, sub, h, q) {
    var existing = q(card, "addons");
    var html = addonsHtml(sub.pendingAddons, h);
    if (existing) existing.remove();
    if (html) {
      var anchor = q(card, "picker") || q(card, "confirm") || q(card, "feedback");
      if (anchor) anchor.insertAdjacentHTML("beforebegin", html);
      else card.insertAdjacentHTML("beforeend", html);
    }
    var count = Array.isArray(sub.pendingAddons) ? sub.pendingAddons.length : 0;
    var atCap = count >= MAX_ADDONS;
    card.querySelectorAll("." + P + "picker-add-btn").forEach((b) => {
      b.disabled = atCap;
    });
    var note = q(card, "picker-cap");
    if (note) note.hidden = !atCap;
  }

  function renderAll(sec, subs, h, api) {
    var q = Array.isArray(api) ? api[0] : api;
    if (Array.isArray(api)) bindRemove(sec, subs, h, api);
    sec.querySelectorAll("." + P + "card").forEach((c) => {
      var i = +c.dataset.subIdx;
      var s = subs[i];
      if (s && s.status === "active" && !s.cancelAtPeriodEnd && s.pendingAddons?.length) {
        syncPendingSection(c, s, h, q);
      }
    });
  }

  function buildPickerHtml(s, idx, h) {
    var esc = escHtml;
    var prods = eligibleProducts();
    var { excluded, labelFor } = getAllergenState();
    var renew = h.fmtDate(s.currentPeriodEnd);
    var heading = renew
      ? "Add a one-time item to your " + esc(renew) + " box"
      : "Add a one-time item to your next box";
    var allergenBar = excluded.length
      ? '<div class="' +
        P +
        'picker-allergen-row"><p class="' +
        P +
        'picker-sub">Checked against your allergen profile (Excluding: ' +
        esc(excluded.map(labelFor).join(", ")) +
        ')</p><label class="' +
        P +
        'picker-filter"><input type="checkbox" class="' +
        P +
        'picker-hide-allergens"><span>Hide items with my allergens</span></label></div>'
      : '<p class="' + P + 'picker-sub">In-stock items ship free with your upcoming box.</p>';

    var count = Array.isArray(s.pendingAddons) ? s.pendingAddons.length : 0;
    var atCap = count >= MAX_ADDONS;
    var rowsHtml = prods.length
      ? prods
          .map((p) => {
            var opts = Array.isArray(p.variants?.options) ? p.variants.options : [];
            var firstLive = opts.find((o) => o && !isSoldOutOpt(o)) || null;
            var basePrice = +p.price || 0;
            var initPrice = basePrice + (+(firstLive && firstLive.priceDelta) || 0);
            var matchedAllergens =
              excluded.length && Array.isArray(p.allergens)
                ? p.allergens.filter((a) => excluded.includes(a))
                : [];
            var hasConflict = matchedAllergens.length > 0;
            var badgeHtml = hasConflict
              ? '<div class="' +
                P +
                'allergen-wrap"><span class="' +
                P +
                'allergen-pill">' +
                WARN_SVG +
                "Contains " +
                esc(matchedAllergens.map(labelFor).join(", ")) +
                "</span></div>"
              : "";
            var varSelectHtml = opts.length
              ? '<select class="' +
                P +
                'picker-variant" aria-label="Select option for ' +
                esc(p.name) +
                '">' +
                opts
                  .map((o) => {
                    var oos = isSoldOutOpt(o);
                    var delta = +o.priceDelta || 0;
                    return (
                      '<option value="' +
                      esc(o.label) +
                      '" data-price="' +
                      (basePrice + delta).toFixed(2) +
                      '"' +
                      (firstLive && o.label === firstLive.label ? " selected" : "") +
                      (oos ? " disabled" : "") +
                      ">" +
                      esc(o.label + (oos ? " (Out of stock)" : "")) +
                      "</option>"
                    );
                  })
                  .join("") +
                "</select>"
              : "";
            var qtyHtml =
              '<div class="' +
              P +
              "qty " +
              P +
              'picker-qty"><button type="button" class="' +
              P +
              "qty-btn " +
              P +
              'picker-qty-btn" data-delta="-1" aria-label="Decrease ' +
              esc(p.name) +
              ' quantity" disabled>&minus;</button><span class="' +
              P +
              "qty-val " +
              P +
              'picker-qty-val">1</span><button type="button" class="' +
              P +
              "qty-btn " +
              P +
              'picker-qty-btn" data-delta="1" aria-label="Increase ' +
              esc(p.name) +
              ' quantity">+</button></div>';
            var addBtn =
              '<button type="button" class="btn ' +
              (hasConflict ? "btn-outline" : "btn-primary") +
              " btn-sm " +
              P +
              'picker-add-btn"' +
              (atCap ? " disabled" : "") +
              ">" +
              (hasConflict ? "Add" : "Add to next box") +
              "</button>";
            return (
              '<div class="' +
              P +
              'picker-item" data-product-id="' +
              esc(p.id) +
              '" data-product-name="' +
              esc(p.name) +
              '"' +
              (hasConflict ? ' data-allergen-conflict="true"' : "") +
              '><div class="' +
              P +
              'picker-info"><div class="' +
              P +
              'picker-name-row"><span class="' +
              P +
              'picker-name">' +
              esc(p.name) +
              '</span><span class="' +
              P +
              'picker-price">' +
              esc(h.money(initPrice)) +
              "</span></div>" +
              badgeHtml +
              '</div><div class="' +
              P +
              'picker-controls">' +
              varSelectHtml +
              qtyHtml +
              addBtn +
              "</div></div>"
            );
          })
          .join("")
      : '<p class="' +
        P +
        'picker-empty">No eligible in-stock add-on items are available right now.</p>';

    return (
      '<div class="' +
      P +
      'picker" id="sub-addon-picker-' +
      idx +
      '" role="region" aria-label="Add a one-time item"><div class="' +
      P +
      'picker-head"><h4 class="' +
      P +
      'picker-title">' +
      heading +
      '</h4><button type="button" class="btn btn-outline btn-sm ' +
      P +
      'picker-close" aria-label="Close one-time item picker">Close</button></div>' +
      allergenBar +
      '<p class="' +
      P +
      'picker-cap"' +
      (atCap ? "" : " hidden") +
      ">You have reached the 5-item limit for this shipment. Remove an item above to add another.</p>" +
      '<div class="' +
      P +
      'picker-list">' +
      rowsHtml +
      "</div></div>"
    );
  }

  function bindPicker(card, picker, idx, subs, h, api) {
    if (picker.dataset.addonPickerBound === "1") return;
    picker.dataset.addonPickerBound = "1";
    var [q, cl, mutate, , , done] = api;

    picker.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        picker.hidden = true;
        var openBtn = q(card, "addon-btn");
        if (openBtn) {
          openBtn.setAttribute("aria-expanded", "false");
          openBtn.focus({ preventScroll: true });
        }
      }
    });

    picker.addEventListener("change", (ev) => {
      var hideCb = cl(ev.target, "picker-hide-allergens");
      if (hideCb) {
        picker.querySelectorAll('[data-allergen-conflict="true"]').forEach((row) => {
          row.hidden = hideCb.checked;
        });
        return;
      }
      var sel = cl(ev.target, "picker-variant");
      if (sel) {
        ev.stopPropagation();
        var row = cl(sel, "picker-item");
        var opt = sel.options[sel.selectedIndex];
        var priceEl = row && q(row, "picker-price");
        if (opt && priceEl && opt.dataset.price) {
          priceEl.textContent = h.money(+opt.dataset.price);
        }
      }
    });

    picker.addEventListener("click", (ev) => {
      var t = ev.target;
      if (cl(t, "picker-close")) {
        ev.stopPropagation();
        picker.hidden = true;
        var openBtn = q(card, "addon-btn");
        if (openBtn) {
          openBtn.setAttribute("aria-expanded", "false");
          openBtn.focus({ preventScroll: true });
        }
        return;
      }
      var qBtn = cl(t, "picker-qty-btn");
      if (qBtn) {
        ev.stopPropagation();
        var row = cl(qBtn, "picker-item");
        var valEl = row && q(row, "picker-qty-val");
        if (!row || !valEl) return;
        var cur = Math.max(1, parseInt(valEl.textContent, 10) || 1);
        var next = Math.max(1, Math.min(MAX_QTY, cur + (+qBtn.dataset.delta || 0)));
        valEl.textContent = String(next);
        var btns = row.querySelectorAll("." + P + "picker-qty-btn");
        if (btns[0]) btns[0].disabled = next <= 1;
        if (btns[1]) btns[1].disabled = next >= MAX_QTY;
        return;
      }
      var addBtn = cl(t, "picker-add-btn");
      if (addBtn) {
        ev.stopPropagation();
        var itemRow = cl(addBtn, "picker-item");
        if (!itemRow) return;
        var productId = itemRow.dataset.productId || "";
        var productName = itemRow.dataset.productName || "Item";
        var varSel = q(itemRow, "picker-variant");
        var variantLabel = varSel ? varSel.value : "";
        var qtyEl = q(itemRow, "picker-qty-val");
        var quantity = Math.max(1, Math.min(MAX_QTY, parseInt(qtyEl?.textContent, 10) || 1));
        mutate(
          card,
          idx,
          "add-addon",
          { productId, variantLabel, quantity },
          "Adding " + productName + " to next shipment…",
          (sub) => {
            if (Array.isArray(sub.pendingAddons)) subs[idx].pendingAddons = sub.pendingAddons;
            done(card, idx);
            syncPendingSection(card, subs[idx], h, q);
            h.feedback(
              card,
              "Added " +
                productName +
                (variantLabel ? " (" + variantLabel + ")" : "") +
                " to your next shipment."
            );
          }
        );
      }
    });
  }

  function bindRemove(sec, subs, h, api) {
    if (!sec || sec.dataset.addonRemoveBound === "1") return;
    sec.dataset.addonRemoveBound = "1";
    var [q, cl, mutate, , , done] = api;
    sec.addEventListener("click", (ev) => {
      var btn = cl(ev.target, "addon-remove-btn");
      if (!btn) return;
      var card = cl(btn, "card");
      var idx = card ? +card.dataset.subIdx : -1;
      if (!card || !subs[idx]) return;
      var iiId = btn.dataset.iiId || cl(btn, "addon-row")?.dataset.iiId || "";
      if (!iiId) return;
      mutate(
        card,
        idx,
        "remove-addon",
        { invoiceItemId: iiId },
        "Removing one-time item…",
        (sub) => {
          if (Array.isArray(sub.pendingAddons)) {
            subs[idx].pendingAddons = sub.pendingAddons;
          } else {
            subs[idx].pendingAddons = (subs[idx].pendingAddons || []).filter(
              (a) => a.invoiceItemId !== iiId
            );
          }
          done(card, idx);
          syncPendingSection(card, subs[idx], h, q);
          h.feedback(card, "Removed one-time item from your next shipment.");
        }
      );
    });
  }

  function mountPicker(card, idx, subs, h, api, openBtn) {
    var [q] = api;
    var anchor = q(card, "confirm") || q(card, "feedback");
    var html = buildPickerHtml(subs[idx], idx, h);
    if (anchor) anchor.insertAdjacentHTML("beforebegin", html);
    else card.insertAdjacentHTML("beforeend", html);
    var picker = q(card, "picker");
    if (picker) {
      bindPicker(card, picker, idx, subs, h, api);
      if (openBtn) openBtn.setAttribute("aria-expanded", "true");
      picker.querySelector("select,button")?.focus?.({ preventScroll: true });
    }
  }

  function handle(card, idx, subs, token, h, api) {
    var [q] = api;
    var sec = card.closest("section") || card.parentElement;
    bindRemove(sec, subs, h, api);

    var openBtn = q(card, "addon-btn");
    var picker = q(card, "picker");
    if (picker) {
      var nextHidden = !picker.hidden;
      picker.hidden = nextHidden;
      if (openBtn) openBtn.setAttribute("aria-expanded", String(!nextHidden));
      if (!nextHidden) picker.querySelector("select,button")?.focus?.({ preventScroll: true });
      return;
    }
    if (!root?.YL_PRODUCTS && typeof root?.YL_UTILS?.ensureProductsDataLoaded === "function") {
      return root.YL_UTILS.ensureProductsDataLoaded()
        .catch(() => null)
        .then(() => {
          if (!q(card, "picker")) mountPicker(card, idx, subs, h, api, openBtn);
        });
    }
    mountPicker(card, idx, subs, h, api, openBtn);
  }

  var mod = { handle, renderAll, sync: syncPendingSection, eligibleProducts, getAllergenState };
  root.YL_ORDERS_SUB_ADDONS = mod;
  if (typeof module !== "undefined" && module.exports) module.exports = mod;
})(typeof window !== "undefined" ? window : globalThis);
