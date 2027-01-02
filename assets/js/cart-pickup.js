/**
 * @fileoverview Lazy-loaded local pickup market formatting, resolution,
 * validation, and event-data loading for assets/js/cart.js.
 * Loaded on demand via loadModule("cart-pickup", "YL_CART_PICKUP") when the
 * cart drawer opens, pickup mode is active, or a pickup query param is present.
 */
/* global module, require */
((root) => {
  "use strict";

  var isArr = Array.isArray;
  var isFn = (v) => typeof v === "function";
  var isNum = (v) => typeof v === "number";
  var cjsReq = (p) =>
    typeof module !== "undefined" && module.exports && isFn(require) ? require(p) : null;
  var env = () => (typeof window !== "undefined" ? window : root);
  var getUtils = () => env().YL_UTILS || root.YL_UTILS || cjsReq("./storefront-utils.js") || {};
  var tr = (...a) => getUtils().tr(...a);
  var pickupLabelFor = (evt) =>
    (env().YLCart || root.YLCart || cjsReq("./cart.js") || {}).pickupLabelFor?.(evt) || "";
  var todayInEasternCart = () => getUtils().todayInEastern();
  var calendarUpcoming = () => {
    var w = env();
    var ev = w.YL_EVENTS || root.YL_EVENTS;
    return isArr(ev?.upcoming) ? ev.upcoming : null;
  };

  function pickupOptionText(evt) {
    if (!evt) return "";
    var name = evt.name || "Pop-up Market";
    var day = "";
    var iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(evt.date || ""));
    if (iso) {
      try {
        day = new Intl.DateTimeFormat(env().YL_TRANSLATOR?.getCurrentLanguage?.() || "en", {
          month: "short",
          day: "numeric",
          timeZone: "UTC"
        }).format(new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]))));
      } catch {
        day = "";
      }
    }
    return day ? name + ", " + day : name;
  }

  function pickupDetailFor(evt) {
    if (!evt) return { when: "", where: "", cutoff: "" };
    var place = [];
    if (evt.venue) place.push(String(evt.venue));
    place.push(String(evt.location || "Landrum, SC"));
    var where = place.join(", ");
    if (evt.ticketUrl || isNum(evt.price)) {
      where = tr("tpl.ticketHolders", { place: where }, where + ". Ticket holders only.");
    }
    var w = env();
    var fmt = w.YL_EVENT_TIME_UTILS?.formatPickupCutoff;
    var lang = w.YL_TRANSLATOR?.getCurrentLanguage?.() || "en";
    var rawCutoff = isFn(fmt) ? fmt(evt, lang) : "";
    var cutoff = rawCutoff ? "Order by " + rawCutoff : "";
    return { when: String(evt.dateLabel || ""), where: where, cutoff: cutoff };
  }

  function upcomingPickupEvents(nowMs) {
    var list = calendarUpcoming() || [];
    if (!list.length) return [];
    var w = env();
    var today = todayInEasternCart();
    var tu = w.YL_EVENT_TIME_UTILS;
    var cutoffCheck = tu?.isPickupCutoffPassed;
    var onCalendar = tu?.isStillOnCalendar;
    return list.filter((evt) => {
      if (!evt) return false;
      var isOver = root.YL_EVENT_OVER || root.YL_EVENT_TIME_UTILS?.eventIsOver;
      if (isFn(isOver) && isOver(evt, nowMs)) return false;
      if (isFn(onCalendar)) {
        if (!onCalendar(evt, today)) return false;
      } else {
        var lastDay = String(evt.endDate || evt.date || "").slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(lastDay) && lastDay < today) return false;
      }
      if (isFn(cutoffCheck)) return !cutoffCheck(evt, nowMs);
      var firstDay = String(evt.date || "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(firstDay)) return true;
      return firstDay > today;
    });
  }

  var resolvePickupMarket = (value) => {
    var wanted = String(value || "")
      .trim()
      .toLowerCase();
    if (!wanted) return null;
    try {
      wanted = decodeURIComponent(wanted);
    } catch {
      /* keep raw */
    }
    var hit = upcomingPickupEvents().find((evt) => {
      var label = pickupLabelFor(evt);
      return (
        (evt.id && String(evt.id).toLowerCase() === wanted) ||
        (evt.name && String(evt.name).toLowerCase() === wanted) ||
        label.toLowerCase() === wanted
      );
    });
    return hit ? pickupLabelFor(hit) : null;
  };

  var validatePickupState = (state) => {
    var upcoming = upcomingPickupEvents();
    if (calendarUpcoming() && !upcoming.length) {
      state.isPickup = false;
      state.pickupMarket = "";
    } else if (
      state.pickupMarket &&
      upcoming.length &&
      !upcoming.map(pickupLabelFor).includes(state.pickupMarket)
    ) {
      state.pickupMarket = "";
    }
  };

  var ensureEventsLoaded = (state, loadModule) => {
    var w = env();
    var needEv = !calendarUpcoming(),
      needTime = !isFn(w.YL_EVENT_TIME_UTILS?.isPickupCutoffPassed);
    if (!needEv && !needTime) return Promise.resolve(w.YL_EVENTS);
    return Promise.all([
      needEv
        ? loadModule("events-data", "YL_EVENTS", { v: "2.0", script: 1 }).catch(() => null)
        : Promise.resolve(w.YL_EVENTS),
      needTime
        ? loadModule("event-time-utils", "YL_EVENT_TIME_UTILS", { v: "2.0", script: 1 }).catch(
            () => null
          )
        : null
    ]).then(([ev]) => {
      if (ev && state) validatePickupState(state);
      return ev;
    });
  };

  var applyUrlPickup = (market, state, save, render) => {
    if (Array.isArray(state?.items) && state.items.some((it) => it?.subscribe === true)) return;
    var matchedPickup = resolvePickupMarket(market);
    if (matchedPickup) {
      state.isPickup = true;
      state.pickupMarket = matchedPickup;
      save();
      render();
    }
  };

  root.YL_CART_PICKUP = {
    pickupOptionText,
    pickupDetailFor,
    upcomingPickupEvents,
    resolvePickupMarket,
    validatePickupState,
    ensureEventsLoaded,
    applyUrlPickup
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = root.YL_CART_PICKUP;
  }
})(typeof window !== "undefined" ? window : globalThis);
