/* global module */
/** @fileoverview Lazy inline itemized rows for multi-item Orders Portal subscriptions. */
(function (root) {
  "use strict";
  var P = "orders-sub-";
  var esc =
    root?.YL_UTILS?.escapeHtml ||
    ((s) => String(s ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";"));
  var isSoldOut = (o) => Boolean(o && (o.soldOut || o.inStock === false || o.stock === 0));
  var subUnitCents = (base, delta) =>
    Math.max(50, Math.round(Math.max(0, Math.round(((+base || 0) + (+delta || 0)) * 100)) * 0.9));

  function findProduct(id) {
    var src = root?.YL_PRODUCTS;
    var list = Array.isArray(src) ? src : src?.products;
    return Array.isArray(list) ? list.find((p) => p && p.id === id) || null : null;
  }

  function findItemRow(card, id) {
    return (
      Array.from(card.querySelectorAll("." + P + "item-row")).find(
        (r) => r.dataset.itemId === id
      ) || null
    );
  }

  function variantOptions(productId) {
    var prod = findProduct(productId);
    var opts = prod?.variants?.options;
    if (!Array.isArray(opts)) return null;
    var live = opts.filter((o) => o && !isSoldOut(o));
    return live.length >= 2 ? { prod, opts } : null;
  }

  function calcTotalCents(items) {
    return (items || []).reduce(
      (sum, it) => sum + Math.max(0, +it.unitAmountCents || 0) * Math.max(1, +it.quantity || 1),
      0
    );
  }

  function syncMetaTotal(card, s, h) {
    var meta = card?.querySelector("." + P + "meta");
    if (!meta || !s) return;
    var total = +s.unitAmountCents || calcTotalCents(s.items);
    var nextEl = meta.querySelector("." + P + "next-date");
    var dateHtml = nextEl
      ? ' &middot; Next shipment: <span class="' +
        P +
        'next-date">' +
        esc(nextEl.textContent) +
        "</span>"
      : "";
    meta.innerHTML = esc(h.money(total / 100)) + "/shipment" + dateHtml;
  }

  function syncCardQtyBtns(card, s) {
    if (!card || !s || !Array.isArray(s.items)) return;
    card.querySelectorAll("." + P + "item-row").forEach((row) => {
      var id = row.dataset.itemId || "";
      var it = s.items.find((x) => x && x.stripeItemId === id);
      var qty = Math.max(1, Math.min(10, +(it && it.quantity) || 1));
      var [dec, inc] = row.querySelectorAll("." + P + "item-qty-btn");
      if (dec) dec.disabled = qty <= 1;
      if (inc) inc.disabled = qty >= 10;
    });
  }

  function rowHtml(it, subIdx, rowIdx, h) {
    var itemId = String(it.stripeItemId || "");
    var name = String(it.productName || it.productId || "Recurring item");
    var cur = String(it.variantLabel || "").trim();
    var qty = Math.max(1, Math.min(10, +it.quantity || 1));
    var unitCents = Math.max(0, +it.unitAmountCents || 0);
    var found = variantOptions(it.productId);
    var displayName = !found && cur ? name + " (" + cur + ")" : name;
    var varField = "";
    if (found) {
      var { prod, opts } = found;
      var showPrice = opts.some((o) => Number(o.priceDelta) !== 0);
      var matched =
        opts.find((o) => o.label && o.label.toLowerCase() === cur.toLowerCase()) ||
        opts.find((o) => !isSoldOut(o));
      var curVal = matched ? matched.label : cur;
      var optsHtml = opts
        .map((o) => {
          var oos = isSoldOut(o);
          var priceStr = showPrice
            ? " — " + h.money(subUnitCents(prod.price, o.priceDelta) / 100)
            : "";
          return (
            '<option value="' +
            esc(o.label) +
            '"' +
            (o.label === curVal ? " selected" : "") +
            (oos ? " disabled" : "") +
            ">" +
            esc(o.label + priceStr + (oos ? " (Out of stock)" : "")) +
            "</option>"
          );
        })
        .join("");
      varField =
        '<div class="' +
        P +
        "field " +
        P +
        'variant-field"><label class="' +
        P +
        'label" for="sub-item-var-' +
        subIdx +
        "-" +
        rowIdx +
        '">Scent or size</label><select class="' +
        P +
        "variant-select " +
        P +
        'item-variant" id="sub-item-var-' +
        subIdx +
        "-" +
        rowIdx +
        '" data-item-id="' +
        esc(itemId) +
        '" data-prev="' +
        esc(curVal) +
        '">' +
        optsHtml +
        "</select></div>";
    }
    var qtyField =
      '<div class="' +
      P +
      'field"><span class="' +
      P +
      'label">Quantity</span><div class="' +
      P +
      'qty"><button type="button" class="' +
      P +
      'item-qty-btn" data-item-id="' +
      esc(itemId) +
      '" data-qty="-1" aria-label="Decrease quantity for ' +
      esc(name) +
      '"' +
      (qty <= 1 ? " disabled" : "") +
      '>&minus;</button><span class="' +
      P +
      'item-qty-val">' +
      qty +
      '</span><button type="button" class="' +
      P +
      'item-qty-btn" data-item-id="' +
      esc(itemId) +
      '" data-qty="1" aria-label="Increase quantity for ' +
      esc(name) +
      '"' +
      (qty >= 10 ? " disabled" : "") +
      ">+</button></div></div>";
    return (
      '<div class="' +
      P +
      'item-row" data-item-id="' +
      esc(itemId) +
      '"><div class="' +
      P +
      'item-info"><p class="' +
      P +
      'item-name">' +
      esc(displayName) +
      '</p><p class="' +
      P +
      'item-price">' +
      esc(h.money(unitCents / 100)) +
      ' each</p></div><div class="' +
      P +
      'item-controls">' +
      varField +
      qtyField +
      "</div></div>"
    );
  }

  function renderCard(card, idx, s, h) {
    if (!card || !s || !s.isMultiItem || !Array.isArray(s.items) || !s.items.length) return;
    if (!card.querySelector("." + P + "pause-btn") || card.querySelector("." + P + "items")) return;
    var row = card.querySelector("." + P + "row");
    if (!row) return;
    var html =
      '<div class="' +
      P +
      'items" role="region" aria-label="Items in this shipment"><div class="' +
      P +
      'items-head">Items in this shipment</div>' +
      s.items.map((it, rIdx) => rowHtml(it, idx, rIdx, h)).join("") +
      "</div>";
    row.insertAdjacentHTML("afterend", html);
    syncCardQtyBtns(card, s);
  }

  function revertItemSelects(card, skipEl) {
    card?.querySelectorAll("." + P + "item-variant").forEach((sel) => {
      if (sel === skipEl) return;
      if (sel.dataset.prev) sel.value = sel.dataset.prev;
      sel.classList.remove("is-pending");
    });
  }

  function clearPending(card, box) {
    card
      ?.querySelectorAll("." + P + "item-variant.is-pending")
      .forEach((sel) => sel.classList.remove("is-pending"));
    if (box) {
      delete box.dataset.itemId;
      delete box.dataset.variant;
      delete box.dataset.unitCents;
    }
  }

  function bind(sec, subs, _token, h, api) {
    if (!sec || sec.dataset.subItemsBound) return;
    sec.dataset.subItemsBound = "1";
    var [q, cl, mutate, openConfirm, , done] = api;

    var refreshOrderNow = (card, sub) => {
      var box = q(card, "confirm");
      if (box && !box.hidden && box.dataset.action === "order-now" && h.orderNowMsg) {
        var ct = q(box, "confirm-text");
        if (ct) ct.textContent = h.orderNowMsg(sub);
      }
    };

    var origSetBusy = h.setBusy;
    if (origSetBusy && !h._itemsWrapped) {
      h._itemsWrapped = 1;
      h.setBusy = function (card, busy, qty) {
        origSetBusy(card, busy, qty);
        if (!busy && card) syncCardQtyBtns(card, subs[+card.dataset.subIdx]);
      };
    }

    function renderAll() {
      sec.querySelectorAll("." + P + "card").forEach((c) => {
        var i = +c.dataset.subIdx;
        if (subs[i]) renderCard(c, i, subs[i], h);
      });
    }
    renderAll();

    var listEl = q(sec, "list");
    if (listEl && typeof MutationObserver === "function") {
      new MutationObserver(renderAll).observe(listEl, { childList: true });
    }

    function ctx(ev) {
      var c = cl(ev.target, "card");
      var i = c ? +c.dataset.subIdx : -1;
      return subs[i] ? [c, i, subs[i]] : null;
    }

    sec.addEventListener(
      "change",
      (ev) => {
        var sel = cl(ev.target, "item-variant");
        if (!sel) return;
        ev.stopImmediatePropagation();
        var hit = ctx(ev);
        if (!hit) return;
        var [card, , s] = hit;
        var itemId = sel.dataset.itemId || "";
        var item = (s.items || []).find((x) => x && x.stripeItemId === itemId);
        var prev = sel.dataset.prev || "";
        var next = sel.value;
        var box = q(card, "confirm");
        if (!item || !next || next === prev) {
          sel.classList.remove("is-pending");
          if (box && box.dataset.itemId === itemId) {
            clearPending(card, box);
            box.hidden = true;
          }
          return;
        }
        var prod = findProduct(item.productId);
        var opt = prod?.variants?.options?.find((o) => o && o.label === next);
        if (!prod || !opt || isSoldOut(opt)) {
          sel.value = prev;
          return;
        }
        revertItemSelects(card, sel);
        sel.classList.add("is-pending");
        var nextCents = subUnitCents(prod.price, opt.priceDelta);
        var projectedTotal = (s.items || []).reduce((sum, it) => {
          var u = it.stripeItemId === itemId ? nextCents : Math.max(0, +it.unitAmountCents || 0);
          return sum + u * Math.max(1, +it.quantity || 1);
        }, 0);
        if (box) {
          var std = q(box, "confirm-actions");
          var save = q(box, "save-actions");
          if (std) std.hidden = false;
          if (save) save.hidden = true;
        }
        var itemName = item.productName || item.productId || "this item";
        openConfirm(
          card,
          "swap",
          "Switch " +
            itemName +
            " to " +
            next +
            " (" +
            h.money(nextCents / 100) +
            " each)? Next shipment total becomes " +
            h.money(projectedTotal / 100) +
            ".",
          "Confirm switch",
          "Keep current"
        );
        if (box) {
          box.dataset.itemId = itemId;
          box.dataset.variant = next;
          box.dataset.unitCents = String(nextCents);
        }
      },
      true
    );

    sec.addEventListener(
      "click",
      (ev) => {
        var hit = ctx(ev);
        if (!hit) return;
        var [card, idx, s] = hit;
        var t = ev.target;
        var box = q(card, "confirm");

        var qBtn = cl(t, "item-qty-btn");
        if (qBtn) {
          ev.stopImmediatePropagation();
          var qItemId = qBtn.dataset.itemId || "";
          var qItem = (s.items || []).find((x) => x && x.stripeItemId === qItemId);
          if (!qItem) return;
          var nq = (+qItem.quantity || 1) + (+qBtn.dataset.qty || 0);
          if (nq < 1 || nq > 10) return;
          mutate(
            card,
            idx,
            "quantity",
            { stripeItemId: qItemId, quantity: nq },
            "Updating quantity…",
            (sub) => {
              var nextItems = Array.isArray(sub.items)
                ? sub.items
                : (subs[idx].items || []).map((it) =>
                    it.stripeItemId === qItemId ? { ...it, quantity: nq } : it
                  );
              subs[idx].items = nextItems;
              var updatedItem = nextItems.find((it) => it.stripeItemId === qItemId) || qItem;
              var v = +updatedItem.quantity || nq;
              subs[idx].unitAmountCents = +sub.unitAmountCents || calcTotalCents(nextItems);
              var row = findItemRow(card, qItemId);
              var valEl = row?.querySelector("." + P + "item-qty-val");
              if (valEl) valEl.textContent = String(v);
              syncMetaTotal(card, subs[idx], h);
              refreshOrderNow(card, subs[idx]);
              done(card, idx);
              h.feedback(
                card,
                "Updated " +
                  (updatedItem.productName || "item") +
                  " quantity to " +
                  v +
                  ". Next shipment total: " +
                  h.money(subs[idx].unitAmountCents / 100) +
                  "."
              );
            }
          );
          return;
        }

        if (
          cl(t, "skip-btn") ||
          cl(t, "pause-btn") ||
          cl(t, "order-now-btn") ||
          cl(t, "cancel-plan-btn")
        ) {
          revertItemSelects(card);
          clearPending(card, box);
          return;
        }

        if (cl(t, "cancel-btn") && box && box.dataset.action === "swap" && box.dataset.itemId) {
          revertItemSelects(card);
          clearPending(card, box);
          return;
        }

        if (cl(t, "confirm-btn") && box && box.dataset.action === "swap" && box.dataset.itemId) {
          ev.stopImmediatePropagation();
          var sItemId = box.dataset.itemId;
          var nextVar = box.dataset.variant || "";
          var sItem = (s.items || []).find((x) => x && x.stripeItemId === sItemId);
          if (!nextVar || !sItem) return;
          var fallbackCents = +box.dataset.unitCents || +sItem.unitAmountCents || 0;
          mutate(
            card,
            idx,
            "swap",
            { stripeItemId: sItemId, variantLabel: nextVar },
            "Updating scent or size…",
            (sub) => {
              var nextItems = Array.isArray(sub.items)
                ? sub.items
                : (subs[idx].items || []).map((it) =>
                    it.stripeItemId === sItemId
                      ? { ...it, variantLabel: nextVar, unitAmountCents: fallbackCents }
                      : it
                  );
              subs[idx].items = nextItems;
              var updatedItem = nextItems.find((it) => it.stripeItemId === sItemId) || sItem;
              var lbl = updatedItem.variantLabel || nextVar;
              var cents = +updatedItem.unitAmountCents || fallbackCents;
              subs[idx].unitAmountCents = +sub.unitAmountCents || calcTotalCents(nextItems);
              var row = findItemRow(card, sItemId);
              var priceEl = row?.querySelector("." + P + "item-price");
              if (priceEl) priceEl.textContent = h.money(cents / 100) + " each";
              var sel = row?.querySelector("." + P + "item-variant");
              if (sel) {
                sel.dataset.prev = lbl;
                sel.value = lbl;
                sel.classList.remove("is-pending");
              }
              clearPending(card, box);
              box.hidden = true;
              syncMetaTotal(card, subs[idx], h);
              refreshOrderNow(card, subs[idx]);
              done(card, idx);
              h.feedback(
                card,
                "Updated " +
                  (updatedItem.productName || "item") +
                  " to " +
                  lbl +
                  " (" +
                  h.money(cents / 100) +
                  " each). Next shipment total: " +
                  h.money(subs[idx].unitAmountCents / 100) +
                  "."
              );
            },
            () => {
              revertItemSelects(card);
              clearPending(card, box);
            }
          );
        }
      },
      true
    );
  }

  var out = { bind, renderCard };
  root.YL_ORDERS_SUB_ITEMS = out;
  if (typeof module !== "undefined" && module.exports) module.exports = out;
})(typeof window !== "undefined" ? window : globalThis);
