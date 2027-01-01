/**
 * @fileoverview Lazy-loaded workshop attendee roster renderer, draft state
 * normalizer, inline validator, and checkout payload sanitizer.
 * Loaded on demand by assets/js/cart.js alongside cart-drawer.js.
 */
/* global module, require */
((root) => {
  "use strict";

  var TICKET_ID_PREFIX =
    (
      (root && root.YL_UTILS) ||
      (typeof module !== "undefined" && module.exports && typeof require === "function"
        ? require("./storefront-utils.js")
        : {})
    ).TICKET_ID_PREFIX || "ticket-";
  var MAX_NAME_LEN = 160;
  var MAX_EMAIL_LEN = 160;
  var MAX_ALLERGY_LEN = 300;
  var MAX_DRAFT_SEATS = 99;
  var VISIBLE_SEATS = 2;
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  var isArr = Array.isArray;
  var isTicketItem = (it) => !!it && String(it.id || "").startsWith(TICKET_ID_PREFIX);
  var stripCtrl = (s) => {
    var out = "";
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c >= 32 && c !== 127) out += s[i];
      else if (c === 9 || c === 10 || c === 13) out += " ";
    }
    return out;
  };
  var capStr = (v, max) => stripCtrl(String(v == null ? "" : v)).slice(0, max);

  var defaultSeat = (idx) => ({
    useBuyer: idx === 0,
    name: "",
    email: "",
    allergies: ""
  });

  /**
   * Normalizes per-seat attendee drafts while preserving entries across
   * quantity increases and decreases.
   */
  var normalizeAttendees = (raw, qty) => {
    var count = Math.max(1, Math.min(MAX_DRAFT_SEATS, parseInt(qty, 10) || 1));
    var src = isArr(raw) ? raw : [];
    var len = Math.max(count, Math.min(src.length, MAX_DRAFT_SEATS));
    var out = [];
    for (var i = 0; i < len; i++) {
      var cur = src[i] && typeof src[i] === "object" && !isArr(src[i]) ? src[i] : null;
      var useBuyer =
        i === 0 ? (cur && typeof cur.useBuyer === "boolean" ? cur.useBuyer : true) : false;
      out.push({
        useBuyer,
        name: cur ? capStr(cur.name, MAX_NAME_LEN) : "",
        email: cur ? capStr(cur.email, MAX_EMAIL_LEN) : "",
        allergies: cur ? capStr(cur.allergies, MAX_ALLERGY_LEN) : "",
        ...(cur && cur.nameTouched ? { nameTouched: true } : {})
      });
    }
    return out;
  };

  var setAttendeeFieldInList = (items, key, seatIdx, field, value, lineKeyFn) => {
    var list = (items || []).slice();
    var idx = list.findIndex((it) => it && lineKeyFn(it) === key);
    var orig = idx !== -1 ? list[idx] : null;
    var sIdx = parseInt(seatIdx, 10);
    if (!orig || !isTicketItem(orig) || isNaN(sIdx) || sIdx < 0 || sIdx >= MAX_DRAFT_SEATS) {
      return { items: list, item: orig, changed: false };
    }
    var qty = Math.max(1, parseInt(orig.qty, 10) || 1);
    var seats = normalizeAttendees(orig.attendees, Math.max(qty, sIdx + 1));
    var cur = { ...seats[sIdx] };
    var changed = false;
    if (field === "buyer" && sIdx === 0) {
      var nextUse = Boolean(value);
      if (cur.useBuyer !== nextUse) {
        cur.useBuyer = nextUse;
        changed = true;
      }
    } else if (field === "name") {
      var nextName = capStr(value, MAX_NAME_LEN);
      if (cur.name !== nextName || !cur.nameTouched) {
        cur.name = nextName;
        cur.nameTouched = true;
        changed = true;
      }
    } else if (field === "email") {
      var nextEmail = capStr(value, MAX_EMAIL_LEN);
      if (cur.email !== nextEmail) {
        cur.email = nextEmail;
        changed = true;
      }
    } else if (field === "allergies") {
      var nextAllergy = capStr(value, MAX_ALLERGY_LEN);
      if (cur.allergies !== nextAllergy) {
        cur.allergies = nextAllergy;
        changed = true;
      }
    }
    if (!changed) return { items: list, item: orig, changed: false };
    seats[sIdx] = cur;
    var updated = { ...orig, attendees: seats };
    list[idx] = updated;
    return { items: list, item: updated, changed: true };
  };

  var seatEmailError = (seat, seatIdx) => {
    var em = String((seat && seat.email) || "").trim();
    if (!em) return "";
    if (em.length > MAX_EMAIL_LEN || !EMAIL_RE.test(em)) {
      return "Please enter a valid guest email for Seat " + (seatIdx + 1) + ".";
    }
    return "";
  };

  var seatNameError = (seat, seatIdx, showMissing) => {
    if (seatIdx === 0 && seat && seat.useBuyer) return "";
    var nm = String((seat && seat.name) || "").trim();
    if (!nm && (showMissing || (seat && seat.nameTouched))) {
      return "Please enter an attendee name for Seat " + (seatIdx + 1) + ".";
    }
    return "";
  };

  var invalidTicketAttendee = (items, lineKeyFn) => {
    for (var it of items || []) {
      if (!isTicketItem(it)) continue;
      var qty = Math.max(1, parseInt(it.qty, 10) || 1);
      var seats = normalizeAttendees(it.attendees, qty);
      for (var i = 0; i < qty; i++) {
        var s = seats[i];
        var nErr = seatNameError(s, i, true);
        if (nErr) {
          return { key: lineKeyFn(it), item: it, seatIdx: i, action: "attendee-name", error: nErr };
        }
        var eErr = seatEmailError(s, i);
        if (eErr) {
          return {
            key: lineKeyFn(it),
            item: it,
            seatIdx: i,
            action: "attendee-email",
            error: eErr
          };
        }
      }
    }
    return null;
  };

  var toPayloadAttendees = (item) => {
    if (!isTicketItem(item)) return null;
    var qty = Math.max(1, parseInt(item.qty, 10) || 1);
    var seats = normalizeAttendees(item.attendees, qty);
    var out = [];
    for (var i = 0; i < qty; i++) {
      var s = seats[i] || defaultSeat(i);
      var useBuyer = i === 0 && s.useBuyer === true;
      out.push({
        seatIndex: i,
        useBuyer,
        name: useBuyer ? "" : capStr(s.name, MAX_NAME_LEN).trim(),
        email: useBuyer ? "" : capStr(s.email, MAX_EMAIL_LEN).trim(),
        allergies: capStr(s.allergies, MAX_ALLERGY_LEN).trim()
      });
    }
    return out;
  };

  var renderSeatHtml = (seat, seatIdx, key, lineIdx, e, showMissing) => {
    var pfx = "yl-att-" + lineIdx + "-" + seatIdx;
    var isBuyer = seatIdx === 0 && seat.useBuyer === true;
    var nErr = seatNameError(seat, seatIdx, showMissing);
    var eErr = seatEmailError(seat, seatIdx);
    var keyAttr = e(key);
    var html =
      '<div class="yl-cart-roster-seat" data-seat-index="' +
      seatIdx +
      '"><p class="yl-cart-roster-seat-label">Seat ' +
      (seatIdx + 1) +
      "</p>";

    if (seatIdx === 0) {
      html +=
        '<label class="yl-cart-roster-check" for="' +
        pfx +
        '-buyer"><input type="checkbox" id="' +
        pfx +
        '-buyer" name="attendee_buyer_' +
        lineIdx +
        '_0" data-cart-action="attendee-buyer" data-key="' +
        keyAttr +
        '" data-seat="0"' +
        (isBuyer ? " checked" : "") +
        "><span>Use my checkout name &amp; email</span></label>";
    }

    if (!isBuyer) {
      html +=
        '<div class="yl-cart-roster-field' +
        (nErr ? " is-invalid" : "") +
        '"><label class="yl-cart-deliver-label" for="' +
        pfx +
        '-name">Attendee name</label><input type="text" id="' +
        pfx +
        '-name" name="attendee_name_' +
        lineIdx +
        "_" +
        seatIdx +
        '" class="yl-cart-deliver-input" maxlength="' +
        MAX_NAME_LEN +
        '" data-cart-action="attendee-name" data-key="' +
        keyAttr +
        '" data-seat="' +
        seatIdx +
        '" value="' +
        e(seat.name) +
        '" autocomplete="name"' +
        (nErr ? ' aria-invalid="true" aria-describedby="' + pfx + '-ne"' : "") +
        ">" +
        (nErr
          ? '<p class="yl-cart-deliver-alert" id="' + pfx + '-ne" role="alert">' + e(nErr) + "</p>"
          : "") +
        "</div>" +
        '<div class="yl-cart-roster-field' +
        (eErr ? " is-invalid" : "") +
        '"><label class="yl-cart-deliver-label" for="' +
        pfx +
        '-email">Guest email (optional, for 24-hour reminder)</label><input type="email" id="' +
        pfx +
        '-email" name="attendee_email_' +
        lineIdx +
        "_" +
        seatIdx +
        '" class="yl-cart-deliver-input" maxlength="' +
        MAX_EMAIL_LEN +
        '" data-cart-action="attendee-email" data-key="' +
        keyAttr +
        '" data-seat="' +
        seatIdx +
        '" value="' +
        e(seat.email) +
        '" autocomplete="email"' +
        (eErr ? ' aria-invalid="true" aria-describedby="' + pfx + '-ee"' : "") +
        ">" +
        (eErr
          ? '<p class="yl-cart-deliver-alert" id="' + pfx + '-ee" role="alert">' + e(eErr) + "</p>"
          : "") +
        "</div>";
    }

    html +=
      '<div class="yl-cart-roster-field"><label class="yl-cart-deliver-label" for="' +
      pfx +
      '-allergy">Botanical or food allergies (optional)</label><input type="text" id="' +
      pfx +
      '-allergy" name="attendee_allergies_' +
      lineIdx +
      "_" +
      seatIdx +
      '" class="yl-cart-deliver-input" maxlength="' +
      MAX_ALLERGY_LEN +
      '" data-cart-action="attendee-allergies" data-key="' +
      keyAttr +
      '" data-seat="' +
      seatIdx +
      '" value="' +
      e(seat.allergies) +
      '" placeholder="e.g., lavender, tree nuts"></div></div>';
    return html;
  };

  var renderRosterHtml = (item, key, lineIdx, escapeHtml, showMissing) => {
    if (!isTicketItem(item)) return "";
    var qty = Math.max(1, parseInt(item.qty, 10) || 1);
    var seats = normalizeAttendees(item.attendees, qty);
    var e = escapeHtml || ((s) => String(s || ""));
    var visibleCount = Math.min(qty, VISIBLE_SEATS);
    var visibleHtml = "";
    for (var i = 0; i < visibleCount; i++) {
      visibleHtml += renderSeatHtml(seats[i], i, key, lineIdx, e, showMissing);
    }
    var extraHtml = "";
    if (qty > VISIBLE_SEATS) {
      var hasExtraErr = false;
      var inner = "";
      for (var j = VISIBLE_SEATS; j < qty; j++) {
        if (seatNameError(seats[j], j, showMissing) || seatEmailError(seats[j], j)) {
          hasExtraErr = true;
        }
        inner += renderSeatHtml(seats[j], j, key, lineIdx, e, showMissing);
      }
      var rangeLbl = qty === 3 ? "Seat 3" : "Seats 3\u2013" + qty;
      extraHtml =
        '<details class="yl-cart-roster-more"' +
        (hasExtraErr ? " open" : "") +
        '><summary class="yl-cart-roster-more-toggle">More attendees (' +
        rangeLbl +
        ')</summary><div class="yl-cart-roster-more-body">' +
        inner +
        "</div></details>";
    }
    return (
      '<div class="yl-cart-roster"><h4 class="yl-cart-roster-title">Attendee Roster (' +
      qty +
      (qty === 1 ? " seat" : " seats") +
      ")</h4>" +
      visibleHtml +
      extraHtml +
      "</div>"
    );
  };

  var bindDrawerEvents = (drawer, onSet) => {
    if (!drawer || drawer._ylAttBound || !onSet) return;
    drawer._ylAttBound = true;
    var handle = (e, isChange) => {
      var el = e.target?.closest?.('[data-cart-action^="attendee-"]');
      if (!el || (!isChange && el.type === "checkbox")) return;
      onSet(
        el.getAttribute("data-key"),
        el.getAttribute("data-seat"),
        el.getAttribute("data-cart-action").slice(9),
        el.type === "checkbox" ? el.checked : el.value,
        isChange
      );
    };
    drawer.addEventListener("input", (e) => handle(e, false));
    drawer.addEventListener("change", (e) => handle(e, true));
  };

  var footerNoteHtml = (items) =>
    (items || []).some(isTicketItem)
      ? '<p class="yl-cart-roster-note">Guests with an email receive the 24-hour venue reminder.</p>'
      : "";

  var focusInvalidAttendee = (items, lineKeyFn, h) => {
    var bad = invalidTicketAttendee(items, lineKeyFn);
    if (!bad) return false;
    h.onInvalid(bad);
    var drawer = typeof document !== "undefined" && document.getElementById("yl-cart-drawer");
    var el = drawer?.querySelector(
      '[data-cart-action="' +
        bad.action +
        '"][data-key="' +
        (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(bad.key) : bad.key) +
        '"][data-seat="' +
        bad.seatIdx +
        '"]'
    );
    if (el) {
      h.reveal(el);
      h.focus(el);
    }
    return true;
  };

  var roster = (drawer, it, key, idx, esc, state, h) => {
    if (!isTicketItem(it)) return "";
    bindDrawerEvents(drawer, (k, s, f, v, r) => applyAttendeeChange(state, k, s, f, v, r, h));
    return renderRosterHtml(it, key, idx, esc, !!state.rosterValidated);
  };

  var applyAttendeeChange = (state, key, seatIdx, field, value, shouldRender, h) => {
    var res = setAttendeeFieldInList(state.items, key, seatIdx, field, value, h.lineKey);
    if (!res.changed) return;
    state.items = res.items;
    h.save();
    h.clearError();
    if (!shouldRender) return;
    var actEl = typeof document !== "undefined" ? document.activeElement : null;
    var fAct = actEl?.getAttribute?.("data-cart-action");
    var fKey = actEl?.getAttribute?.("data-key");
    var fSeat = actEl?.getAttribute?.("data-seat");
    h.render();
    if (fAct && fKey && fSeat !== null && fSeat !== undefined) {
      var escCss = (v) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(v) : v);
      var target = document
        .getElementById("yl-cart-drawer")
        ?.querySelector(
          '[data-cart-action="' +
            fAct +
            '"][data-key="' +
            escCss(fKey) +
            '"][data-seat="' +
            escCss(fSeat) +
            '"]'
        );
      if (target) h.focus(target);
    }
  };

  var ATTENDEES_STORAGE_KEY = "yl-cart-attendees-v1";
  var safeStorage = (kind) => {
    try {
      return typeof globalThis !== "undefined" ? globalThis[kind] : null;
    } catch {
      return null;
    }
  };

  var stripStoredAttendees = (items, storageKey, storageVersion) => {
    try {
      safeStorage("sessionStorage")?.removeItem?.(ATTENDEES_STORAGE_KEY);
    } catch {
      /* ignore */
    }
    if (!(items || []).some((it) => it && it.attendees)) return;
    try {
      var clean = items.map((it) => {
        if (!it || !it.attendees) return it;
        var copy = { ...it };
        delete copy.attendees;
        return copy;
      });
      safeStorage("localStorage")?.setItem?.(
        storageKey,
        JSON.stringify({ version: storageVersion, items: clean })
      );
    } catch {
      /* ignore */
    }
  };

  var api = {
    TICKET_ID_PREFIX,
    MAX_NAME_LEN,
    MAX_EMAIL_LEN,
    MAX_ALLERGY_LEN,
    isTicketItem,
    normalizeAttendees,
    setAttendeeFieldInList,
    invalidTicketAttendee,
    toPayloadAttendees,
    renderRosterHtml,
    bindDrawerEvents,
    footerNoteHtml,
    focusInvalidAttendee,
    applyAttendeeChange,
    stripStoredAttendees,
    roster
  };

  root.YL_CART_ATTENDEES = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
