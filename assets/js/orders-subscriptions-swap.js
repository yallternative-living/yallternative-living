/* global module */
/** @fileoverview Lazy inline variant swap and cancel-save bar for Orders Portal subscriptions. */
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

  function variantOptions(s) {
    if (!s || s.isMultiItem) return null;
    var prod = findProduct(s.productId);
    var opts = prod?.variants?.options;
    if (!Array.isArray(opts)) return null;
    var live = opts.filter((o) => o && !isSoldOut(o));
    return live.length >= 2 ? { prod, opts } : null;
  }

  function hydrateCard(card, idx, s, h) {
    if (!card || !s || !card.querySelector("." + P + "pause-btn")) return;
    var actions = card.querySelector("." + P + "actions");
    if (actions && !actions.querySelector("." + P + "cancel-plan-btn")) {
      actions.insertAdjacentHTML("beforeend", h.btnHtml("cancel-plan-btn", "Cancel plan"));
    }
    var inputs = card.querySelector("." + P + "inputs");
    var found = variantOptions(s);
    if (!inputs || !found || inputs.querySelector("." + P + "variant-select")) return;
    var { prod, opts } = found;
    var showPrice = opts.some((o) => Number(o.priceDelta) !== 0);
    var cur = String(s.variantLabel || "").trim();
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
    var fieldHtml =
      '<div class="' +
      P +
      "field " +
      P +
      'variant-field"><label class="' +
      P +
      'label" for="sub-var-' +
      idx +
      '">Scent or size</label><select class="' +
      P +
      'variant-select" id="sub-var-' +
      idx +
      '" data-prev="' +
      esc(curVal) +
      '">' +
      optsHtml +
      "</select></div>";
    var cadField = inputs.querySelector("." + P + "select")?.closest("." + P + "field");
    if (cadField) cadField.insertAdjacentHTML("beforebegin", fieldHtml);
    else inputs.insertAdjacentHTML("beforeend", fieldHtml);
  }

  function revert(card) {
    card?.querySelectorAll("." + P + "variant-select").forEach((sel) => {
      if (sel.dataset.prev) sel.value = sel.dataset.prev;
      sel.classList.remove("is-pending");
    });
  }

  function restoreStdConfirm(card, box, keepSwap) {
    if (!keepSwap && box?.dataset.action === "swap") revert(card);
    var std = box?.querySelector("." + P + "confirm-actions");
    var save = box?.querySelector("." + P + "save-actions");
    if (std) std.hidden = false;
    if (save) save.hidden = true;
  }

  function openSaveBar(card, h, q) {
    var box = q(card, "confirm");
    if (!box) return;
    revert(card);
    box.dataset.action = "cancel-save";
    q(box, "confirm-text").textContent =
      "Need a break instead of canceling? Try one of these options for your next shipment.";
    var pf = q(box, "pause-field");
    if (pf) pf.hidden = true;
    var std = q(box, "confirm-actions");
    if (std) std.hidden = true;
    var save = q(box, "save-actions");
    if (!save) {
      save = document.createElement("div");
      save.className = P + "save-actions";
      box.appendChild(save);
    }
    var hasSwap = Boolean(q(card, "variant-select"));
    save.innerHTML =
      h.btnHtml("save-skip-btn", "Skip next shipment") +
      h.btnHtml("save-pause-btn", "Pause 1 month") +
      (hasSwap ? h.btnHtml("save-swap-btn", "Switch scent or size") : "") +
      h.btnHtml("save-portal-btn", "Continue to cancel") +
      h.btnHtml("save-keep-btn", "Keep plan", 1);
    save.hidden = false;
    box.hidden = false;
    save.querySelector("button")?.focus?.({ preventScroll: true });
  }

  function bind(sec, subs, token, h, api) {
    var [q, cl, mutate, openConfirm, rerender, done] = api;

    function hydrateAll() {
      sec.querySelectorAll("." + P + "card").forEach((c) => {
        var i = +c.dataset.subIdx;
        if (subs[i]) hydrateCard(c, i, subs[i], h);
      });
    }
    hydrateAll();

    var listEl = q(sec, "list");
    if (listEl && typeof MutationObserver === "function") {
      new MutationObserver(hydrateAll).observe(listEl, { childList: true });
    }

    function ctx(ev) {
      var c = cl(ev.target, "card");
      var i = c ? +c.dataset.subIdx : -1;
      return subs[i] ? [c, i, subs[i]] : null;
    }

    // Capture phase so cadence change listener in orders-subscriptions-actions.js ignores variant select.
    sec.addEventListener(
      "change",
      (ev) => {
        var sel = cl(ev.target, "variant-select");
        if (!sel || sel.dataset.itemId) return;
        ev.stopImmediatePropagation();
        var hit = ctx(ev);
        if (!hit) return;
        var [card, , s] = hit;
        var prev = sel.dataset.prev || "";
        var next = sel.value;
        if (!next || next === prev) return;
        var prod = findProduct(s.productId);
        var opt = prod?.variants?.options?.find((o) => o && o.label === next);
        if (!prod || !opt || isSoldOut(opt)) {
          revert(card);
          return;
        }
        var nextCents = subUnitCents(prod.price, opt.priceDelta);
        var box = q(card, "confirm");
        restoreStdConfirm(card, box, true);
        openConfirm(
          card,
          "swap",
          "Switch to " +
            next +
            " (" +
            h.money(nextCents / 100) +
            " each)? Billing updates on your next cycle.",
          "Confirm switch",
          "Keep current"
        );
        if (box) {
          box.dataset.variant = next;
          box.dataset.unitCents = String(nextCents);
        }
      },
      true
    );

    // Capture phase so swap confirm/cancel and standard action resets run before orders-subscriptions-actions.js.
    sec.addEventListener(
      "click",
      (ev) => {
        var hit = ctx(ev);
        if (!hit) return;
        var [card, idx, s] = hit;
        var t = ev.target;
        var box = q(card, "confirm");

        if (
          cl(t, "skip-btn") ||
          cl(t, "pause-btn") ||
          cl(t, "order-now-btn") ||
          cl(t, "resume-btn")
        ) {
          restoreStdConfirm(card, box, false);
          return;
        }
        if (cl(t, "cancel-btn") && box) {
          if (box.dataset.action === "swap") revert(card);
          return;
        }
        if (cl(t, "confirm-btn") && box && box.dataset.action === "swap" && !box.dataset.itemId) {
          ev.stopImmediatePropagation();
          var nextVar = box.dataset.variant || q(card, "variant-select")?.value || "";
          if (!nextVar) return;
          mutate(
            card,
            idx,
            "swap",
            { variantLabel: nextVar },
            "Updating scent or size…",
            (sub) => {
              var lbl = sub.variantLabel || nextVar;
              var cents = +sub.unitAmountCents || +box.dataset.unitCents || +s.unitAmountCents || 0;
              rerender(
                card,
                idx,
                sub.status || s.status || "active",
                { ...sub, variantLabel: lbl, unitAmountCents: cents },
                "Updated to " +
                  lbl +
                  " (" +
                  h.money(cents / 100) +
                  " each). Applies on your next shipment."
              );
            },
            () => revert(card)
          );
          return;
        }

        if (cl(t, "cancel-plan-btn")) {
          openSaveBar(card, h, q);
        } else if (cl(t, "save-keep-btn") && box) {
          box.hidden = true;
          q(card, "cancel-plan-btn")?.focus?.({ preventScroll: true });
        } else if (cl(t, "save-swap-btn") && box) {
          box.hidden = true;
          q(card, "variant-select")?.focus?.({ preventScroll: true });
          h.feedback(card, "Choose a new scent or size above to switch for your next shipment.");
        } else if (cl(t, "save-skip-btn") && box) {
          mutate(card, idx, "skip", {}, "Skipping next shipment…", (sub) => {
            done(card, idx);
            box.hidden = true;
            var ds = h.fmtDate(sub.currentPeriodEnd);
            var dEl = q(card, "next-date");
            if (dEl && ds) dEl.textContent = ds;
            h.feedback(card, ds ? "Next shipment moved to " + ds + "." : "Next shipment skipped.");
          });
        } else if (cl(t, "save-pause-btn") && box) {
          mutate(card, idx, "pause", { months: 1 }, "Updating subscription…", (sub) => {
            var ds = h.fmtDate(sub.currentPeriodEnd);
            rerender(
              card,
              idx,
              "paused",
              sub,
              ds ? "Subscription paused until " + ds + "." : "Subscription paused."
            );
          });
        } else if (cl(t, "save-portal-btn")) {
          var btn = cl(t, "save-portal-btn");
          if (btn) btn.disabled = true;
          h.feedback(card, "Opening billing portal…");
          h.post("/api/orders/billing-portal", token).then((res) => {
            var loc = window.location,
              u0 = res.ok && typeof res.d.url == "string" ? res.d.url : "",
              o = loc?.origin;
            if (/^https:\/\//i.test(u0) || (o?.startsWith("http") && u0.startsWith(o + "/")))
              return loc.assign(u0);
            h.feedback(card, res.d.error || "Could not open billing portal right now.", true);
            if (btn) btn.disabled = false;
          });
        }
      },
      true
    );
    if (subs.some((s) => s?.pendingAddons?.length)) {
      Promise.resolve(
        root.YL_ORDERS_SUB_ADDONS ||
          root.YL_UTILS?.loadModule?.("orders-subscription-addons", "YL_ORDERS_SUB_ADDONS").catch(
            () => null
          )
      ).then((m) => m?.renderAll?.(sec, subs, h, api));
    }
    if (subs.some((s) => s?.isMultiItem && s?.items?.length)) {
      Promise.resolve(
        root.YL_ORDERS_SUB_ITEMS ||
          root.YL_UTILS?.loadModule?.("orders-subscriptions-items", "YL_ORDERS_SUB_ITEMS").catch(
            () => null
          )
      ).then((m) => m?.bind?.(sec, subs, token, h, api));
    }
  }

  var api = { bind };
  root.YL_ORDERS_SUB_SWAP = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
