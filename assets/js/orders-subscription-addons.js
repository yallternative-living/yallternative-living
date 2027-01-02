/* global module, require */
/** @fileoverview Lazy inline one-time add-on catalog picker and remove handler for Orders Portal subscriptions. */
(function (root) {
  "use strict";
  var P = "orders-sub-",
    isArr = Array.isArray,
    focusEl = (el) => el?.focus?.({ preventScroll: true }),
    MAX_ADDONS = 5,
    MAX_QTY = 5;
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
        var arr = isArr(parsed) ? parsed : isArr(parsed?.exclude) ? parsed.exclude : [];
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

  function catalogList() {
    var src = root?.YL_PRODUCTS,
      list = isArr(src) ? src : src?.products;
    return isArr(list) ? list : null;
  }

  function eligibleProducts() {
    var list = catalogList();
    if (!list) return [];
    return list.filter((p) => {
      if (
        !p ||
        !p.id ||
        p.comingSoon ||
        p.inStock === false ||
        p.isDigital ||
        p.isWorkshop ||
        p.isTicket ||
        p.isBundle ||
        isArr(p.products) ||
        isArr(p.productIds) ||
        /^(yallternative-gift-card|custom-box|ticket-)/.test(p.id) ||
        EXCLUDED_CATS[String(p.category || "").toLowerCase()] ||
        typeof p.price !== "number" ||
        p.price <= 0
      )
        return false;
      var opts = p.variants?.options;
      return !isArr(opts) || !opts.length || opts.some((o) => o && !isSoldOutOpt(o));
    });
  }

  var escHtml =
    root?.YL_UTILS?.escapeHtml ||
    ((v) => String(v ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";"));

  function addonsHtml(list, h) {
    if (!isArr(list) || !list.length) return "";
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
          var q0 = Math.max(1, +a.quantity || 1),
            amt = (+a.amountCents || (+a.unitAmountCents || 0) * q0) / 100,
            id = escHtml(a.invoiceItemId || "");
          return (
            '<div class="' +
            P +
            'addon-row" data-ii-id="' +
            id +
            '"><p class="' +
            P +
            'addon-meta"><strong>' +
            escHtml(a.productName || a.productId || "One-time item") +
            "</strong>" +
            (a.variantLabel ? " (" + escHtml(a.variantLabel) + ")" : "") +
            " &middot; Qty " +
            q0 +
            " &middot; " +
            escHtml(h.money(amt)) +
            " &middot; Ships free with box</p>" +
            h.btnHtml("addon-remove-btn", "Remove").replace(">", ' data-ii-id="' + id + '">') +
            "</div>"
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
    var count = isArr(sub.pendingAddons) ? sub.pendingAddons.length : 0;
    var atCap = count >= MAX_ADDONS;
    card.querySelectorAll("." + P + "picker-add-btn").forEach((b) => {
      b.disabled = atCap;
    });
    var note = q(card, "picker-cap");
    if (note) note.hidden = !atCap;
  }

  function renderAll(sec, subs, h, api) {
    var q = isArr(api) ? api[0] : api;
    if (isArr(api)) bindRemove(sec, subs, h, api);
    sec.querySelectorAll("." + P + "card").forEach((c) => {
      var i = +c.dataset.subIdx;
      var s = subs[i];
      if (s && s.status === "active" && !s.cancelAtPeriodEnd && s.pendingAddons?.length) {
        syncPendingSection(c, s, h, q);
      }
    });
  }

  function buildPickerHtml(s, idx, h) {
    var prods = eligibleProducts();
    var { excluded, labelFor } = getAllergenState();
    var renew = h.fmtDate(s.currentPeriodEnd);
    var heading = renew
      ? "Add a one-time item to your " + escHtml(renew) + " box"
      : "Add a one-time item to your next box";
    var allergenBar = excluded.length
      ? '<div class="' +
        P +
        'picker-allergen-row"><p class="' +
        P +
        'picker-sub">Checked against your allergen profile (Excluding: ' +
        escHtml(excluded.map(labelFor).join(", ")) +
        ')</p><label class="' +
        P +
        'picker-filter"><input type="checkbox" class="' +
        P +
        'picker-hide-allergens"><span>Hide items with my allergens</span></label></div>'
      : '<p class="' + P + 'picker-sub">In-stock items ship free with your upcoming box.</p>';

    var count = isArr(s.pendingAddons) ? s.pendingAddons.length : 0;
    var atCap = count >= MAX_ADDONS;
    var rowsHtml = prods.length
      ? prods
          .map((p) => {
            var opts = isArr(p.variants?.options) ? p.variants.options : [],
              firstLive = opts.find((o) => o && !isSoldOutOpt(o)) || null,
              basePrice = +p.price || 0,
              initPrice = basePrice + (+(firstLive && firstLive.priceDelta) || 0),
              matchedAllergens =
                excluded.length && isArr(p.allergens)
                  ? p.allergens.filter((a) => excluded.includes(a))
                  : [],
              hasConflict = matchedAllergens.length > 0,
              pName = escHtml(p.name),
              badgeHtml = hasConflict
                ? '<div class="' +
                  P +
                  'allergen-wrap"><span class="' +
                  P +
                  'allergen-pill">' +
                  WARN_SVG +
                  "Contains " +
                  escHtml(matchedAllergens.map(labelFor).join(", ")) +
                  "</span></div>"
                : "",
              varSelectHtml = opts.length
                ? '<select class="' +
                  P +
                  'picker-variant" aria-label="Select option for ' +
                  pName +
                  '">' +
                  opts
                    .map((o) => {
                      var oos = isSoldOutOpt(o);
                      return (
                        '<option value="' +
                        escHtml(o.label) +
                        '" data-price="' +
                        (basePrice + (+o.priceDelta || 0)).toFixed(2) +
                        '"' +
                        (firstLive && o.label === firstLive.label ? " selected" : "") +
                        (oos ? " disabled" : "") +
                        ">" +
                        escHtml(o.label + (oos ? " (Out of stock)" : "")) +
                        "</option>"
                      );
                    })
                    .join("") +
                  "</select>"
                : "",
              qtyHtml =
                '<div class="' +
                P +
                "qty " +
                P +
                'picker-qty"><button type="button" class="' +
                P +
                "qty-btn " +
                P +
                'picker-qty-btn" data-delta="-1" aria-label="Decrease ' +
                pName +
                ' quantity" disabled>&minus;</button><span class="' +
                P +
                "qty-val " +
                P +
                'picker-qty-val">1</span><button type="button" class="' +
                P +
                "qty-btn " +
                P +
                'picker-qty-btn" data-delta="1" aria-label="Increase ' +
                pName +
                ' quantity">+</button></div>',
              addBtn = h
                .btnHtml("picker-add-btn", hasConflict ? "Add" : "Add to next box", !hasConflict)
                .replace(">", (atCap ? " disabled" : "") + ">");
            return (
              '<div class="' +
              P +
              'picker-item" data-product-id="' +
              escHtml(p.id) +
              '" data-product-name="' +
              pName +
              '"' +
              (hasConflict ? ' data-allergen-conflict="true"' : "") +
              '><div class="' +
              P +
              'picker-info"><div class="' +
              P +
              'picker-name-row"><span class="' +
              P +
              'picker-name">' +
              pName +
              '</span><span class="' +
              P +
              'picker-price">' +
              escHtml(h.money(initPrice)) +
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
      "</h4>" +
      h.btnHtml("picker-close", "Close").replace(">", ' aria-label="Close one-time item picker">') +
      "</div>" +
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

    var closePicker = () => {
      picker.hidden = true;
      var openBtn = q(card, "addon-btn");
      openBtn?.setAttribute("aria-expanded", "false");
      focusEl(openBtn);
    };

    picker.onkeydown = (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        closePicker();
      }
    };

    picker.onchange = (ev) => {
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
    };

    picker.onclick = (ev) => {
      var t = ev.target;
      if (cl(t, "picker-close")) {
        ev.stopPropagation();
        return closePicker();
      }
      var qBtn = cl(t, "picker-qty-btn");
      if (qBtn) {
        ev.stopPropagation();
        var row = cl(qBtn, "picker-item");
        var valEl = row && q(row, "picker-qty-val");
        if (!row || !valEl) return;
        var next = Math.max(
          1,
          Math.min(MAX_QTY, (parseInt(valEl.textContent, 10) || 1) + (+qBtn.dataset.delta || 0))
        );
        valEl.textContent = String(next);
        row
          .querySelectorAll("." + P + "picker-qty-btn")
          .forEach((b, j) => (b.disabled = j ? next >= MAX_QTY : next <= 1));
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
            if (isArr(sub.pendingAddons)) subs[idx].pendingAddons = sub.pendingAddons;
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
    };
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
          if (isArr(sub.pendingAddons)) {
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
      openBtn?.setAttribute("aria-expanded", "true");
      focusEl(picker.querySelector("select,button"));
    }
  }

  function handle(card, idx, subs, token, h, api) {
    var [q] = api;
    bindRemove(card.closest("section") || card.parentElement, subs, h, api);
    var openBtn = q(card, "addon-btn"),
      picker = q(card, "picker");
    if (picker) {
      var h0 = (picker.hidden = !picker.hidden);
      openBtn?.setAttribute("aria-expanded", String(!h0));
      if (!h0) focusEl(picker.querySelector("select,button"));
      return;
    }
    var catErr = () => h.feedback(card, "Could not load item catalog. Please try again.", true);
    if (catalogList()) {
      h.feedback(card, "");
      return mountPicker(card, idx, subs, h, api, openBtn);
    }
    if (card.dataset.addonLoading) return;
    var load = root?.YL_UTILS?.ensureProductsDataLoaded;
    if (typeof load !== "function") return catErr();
    card.dataset.addonLoading = "1";
    if (openBtn) openBtn.disabled = true;
    var fin = (ok) => {
      delete card.dataset.addonLoading;
      if (openBtn) openBtn.disabled = false;
      if (!ok || !catalogList()) return catErr();
      h.feedback(card, "");
      if (!q(card, "picker")) mountPicker(card, idx, subs, h, api, openBtn);
    };
    return load().then(
      () => fin(1),
      () => fin(0)
    );
  }

  var mod = { handle, renderAll, sync: syncPendingSection, eligibleProducts, getAllergenState };
  root.YL_ORDERS_SUB_ADDONS = mod;
  if (typeof module !== "undefined" && module.exports) module.exports = mod;
})(typeof window !== "undefined" ? window : globalThis);
