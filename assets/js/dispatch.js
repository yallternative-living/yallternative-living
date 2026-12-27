/* global module */
/**
 * @fileoverview When the next parcel leaves Landrum, SC: business days, postal
 * holidays and the CMS's same-day cutoff, in Eastern time.
 *
 * The product cards (main.js) and the cart drawer (cart.js) each worked this
 * out for themselves, and only the drawer knew about holidays: on a Friday
 * Christmas a card promised "to ship today" beside a drawer that said Monday.
 * Both read it from here. Loaded before either; in Node they require() it.
 */
(function (root) {
  "use strict";

  /* ---------------- Dispatch Status calculation (Landrum, SC; default 2 PM ET cutoff) ---------------- */

  var pad = (n) => (n < 10 ? "0" : "") + n;
  var iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);

  function getPostalHolidays(year) {
    var holidays = {};
    var add = (y, m, d) => (holidays[y + "-" + pad(m) + "-" + pad(d)] = true);
    var addObserved = (y, m, d) => {
      var dt = new Date(Date.UTC(y, m - 1, d));
      var day = dt.getUTCDay();
      if (day === 0 || day === 6) dt.setUTCDate(dt.getUTCDate() + (day ? -1 : 1));
      add(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    };
    var nthDay = (y, m, wd, n, last) => {
      var count = 0,
        hit = 1;
      for (var d = 1; d <= 31; d++) {
        var dt = new Date(Date.UTC(y, m - 1, d));
        if (dt.getUTCMonth() !== m - 1) break;
        if (dt.getUTCDay() === wd) {
          hit = d;
          if (!last && ++count === n) return d;
        }
      }
      return hit;
    };

    addObserved(year, 1, 1);
    add(year, 1, nthDay(year, 1, 1, 3));
    add(year, 2, nthDay(year, 2, 1, 3));
    add(year, 5, nthDay(year, 5, 1, 0, 1));
    addObserved(year, 6, 19);
    addObserved(year, 7, 4);
    add(year, 9, nthDay(year, 9, 1, 1));
    add(year, 10, nthDay(year, 10, 1, 2));
    addObserved(year, 11, 11);
    add(year, 11, nthDay(year, 11, 4, 4));
    addObserved(year, 12, 25);

    return holidays;
  }

  var isPostalHoliday = (y, m, d) => !!getPostalHolidays(y)[y + "-" + pad(m) + "-" + pad(d)];

  var isDispatchBusinessDay = (y, m, d, wd) => wd !== 0 && wd !== 6 && !isPostalHoliday(y, m, d);

  function getNyDateTime(dateObj) {
    var d = dateObj instanceof Date ? dateObj : new Date(dateObj || Date.now());
    try {
      var formatter = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        weekday: "short",
        hour: "numeric",
        minute: "numeric",
        second: "numeric",
        hour12: false
      });
      var parts = formatter.formatToParts(d);
      var p = {};
      for (var i = 0; i < parts.length; i++) {
        p[parts[i].type] = parts[i].value;
      }
      var hour = +p.hour;
      if (hour === 24) hour = 0;
      var w = "SunMonTueWedThuFriSat".indexOf(p.weekday);
      return {
        year: +p.year,
        month: +p.month,
        day: +p.day,
        weekday: w >= 0 ? w / 3 : d.getDay(),
        hour: hour,
        minute: +p.minute,
        second: +p.second
      };
    } catch {
      /* fallback below */
    }
    var utc = d.getTime() + d.getTimezoneOffset() * 60000;
    var etDate = new Date(utc - 3600000 * 4);
    return {
      year: etDate.getFullYear(),
      month: etDate.getMonth() + 1,
      day: etDate.getDate(),
      weekday: etDate.getDay(),
      hour: etDate.getHours(),
      minute: etDate.getMinutes(),
      second: etDate.getSeconds()
    };
  }

  /* The same-day cutoff is editable in /admin (content.json site.dispatch:
     cutoffHour / cutoffMinute, Eastern). 2:00 PM when unset or nonsense. */
  function dispatchCutoff(d) {
    d =
      d ||
      (
        root.YL_CONTENT ||
        (typeof globalThis !== "undefined" &&
          (globalThis.YL_CONTENT || globalThis.window?.YL_CONTENT))
      )?.site?.dispatch ||
      {};
    var p = (v, max, fb) =>
      v === "" || v == null || typeof v === "boolean" || !isFinite((v = +v)) || v < 0 || v > max
        ? fb
        : Math.floor(v);
    var h = p(d.cutoffHour, 23, 14),
      m = p(d.cutoffMinute, 59, 0);
    return {
      hour: h,
      minute: m,
      label: (h % 12 || 12) + (m ? ":" + pad(m) : "") + (h < 12 ? " AM" : " PM") + " ET"
    };
  }

  function calculateDispatchStatus(now) {
    var ny = getNyDateTime(now);
    var isTodayBusiness = isDispatchBusinessDay(ny.year, ny.month, ny.day, ny.weekday);
    var cutoff = dispatchCutoff();
    var cutoffHour = cutoff.hour;
    var cutoffMinutes = cutoff.hour * 60 + cutoff.minute;
    var nowMinutes = ny.hour * 60 + ny.minute;

    if (isTodayBusiness && nowMinutes < cutoffMinutes) {
      var remaining = cutoffMinutes - nowMinutes - 1;
      var hoursRemaining = Math.floor(remaining / 60);
      var minutesRemaining = remaining % 60;
      var secondsRemaining = 59 - ny.second;
      var timeStr =
        hoursRemaining > 0
          ? hoursRemaining + "h " + pad(minutesRemaining) + "m"
          : minutesRemaining + "m";
      return {
        shipsToday: true,
        cutoffHour: cutoffHour,
        hoursRemaining: hoursRemaining,
        minutesRemaining: minutesRemaining,
        secondsRemaining: secondsRemaining,
        nextDispatchDayLabel: "Today",
        message: "Order in next " + timeStr + " to ship today from Landrum, SC!"
      };
    }

    var curDate = new Date(Date.UTC(ny.year, ny.month - 1, ny.day + 1));
    var daysAhead = 1;
    while (daysAhead < 14) {
      var y = curDate.getUTCFullYear();
      var m = curDate.getUTCMonth() + 1;
      var d = curDate.getUTCDate();
      var wd = curDate.getUTCDay();
      if (isDispatchBusinessDay(y, m, d, wd)) {
        break;
      }
      curDate.setUTCDate(curDate.getUTCDate() + 1);
      daysAhead++;
    }

    var dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    var nextDayLabel = daysAhead === 1 ? "Tomorrow" : dayNames[curDate.getUTCDay()];
    return {
      shipsToday: false,
      cutoffHour: cutoffHour,
      hoursRemaining: 0,
      minutesRemaining: 0,
      secondsRemaining: 0,
      nextDispatchDayLabel: nextDayLabel,
      cutoffLabel: cutoff.label,
      message: "Ships " + nextDayLabel + " from Landrum, SC · Order by " + cutoff.label
    };
  }

  function giftDeliverBounds(min) {
    var p = min.split("-");
    return { min, max: iso(+p[0], +p[1] - 1, +p[2] + 365) };
  }

  var tr = (k, fb) => {
    var o = root.YL_T?.(k);
    return o && o !== k ? o : fb;
  };

  function giftDeliverError(raw, min) {
    var v = String(raw || "").trim();
    if (!v) return "";
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (!m || iso(+m[1], +m[2] - 1, +m[3]) !== v) {
      return tr("gift.invalidDeliverOn", "Please pick a valid send date.");
    }
    var b = giftDeliverBounds(min);
    if (v < b.min)
      return tr("gift.cartPastDeliverOn", "Send date passed (ET). Pick a new date or Send now.");
    if (v > b.max) return tr("gift.cartMaxDeliverOn", "Max 365 days ahead (ET).");
    return "";
  }

  function giftDeliverHtml(val, key, idx, min, esc) {
    var b = giftDeliverBounds(min),
      err = giftDeliverError(val, min),
      k = esc(key),
      c = "yl-cart-deliver",
      id = "yl-d-" + idx;
    return (
      `<div class="${c}${err ? " is-invalid" : ""}"><label class="${c}-label" for="${id}">${esc(tr("gift.cartSendOnEt", "Send on (ET)"))}</label>` +
      `<div class="${c}-row"><input type="date" id="${id}" class="${c}-input" data-cart-action="deliver-date" data-key="${k}" value="${esc(val)}" min="${b.min}" max="${b.max}"${err ? ` aria-invalid="true" aria-describedby="${id}e"` : ""}>` +
      `<button type="button" class="${c}-now" data-cart-action="deliver-now" data-key="${k}">${esc(tr("orders.giftSendNow", "Send now"))}</button></div>` +
      (err ? `<p class="${c}-alert" id="${id}e" role="alert">${esc(err)}</p>` : "") +
      "</div>"
    );
  }

  root.YL_DISPATCH = {
    status: calculateDispatchStatus,
    cutoff: dispatchCutoff,
    getPostalHolidays,
    isBusinessDay: isDispatchBusinessDay,
    giftDeliverBounds,
    giftDeliverError,
    giftDeliverHtml
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_DISPATCH;
})(typeof window !== "undefined" ? window : this);
