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

  function getPostalHolidays(year) {
    var holidays = {};
    function add(y, m, d) {
      var mm = m < 10 ? "0" + m : "" + m;
      var dd = d < 10 ? "0" + d : "" + d;
      holidays[y + "-" + mm + "-" + dd] = true;
    }
    function addObserved(y, m, d) {
      var dt = new Date(Date.UTC(y, m - 1, d));
      var day = dt.getUTCDay();
      if (day === 0) {
        var next = new Date(Date.UTC(y, m - 1, d + 1));
        add(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
      } else if (day === 6) {
        var prev = new Date(Date.UTC(y, m - 1, d - 1));
        add(prev.getUTCFullYear(), prev.getUTCMonth() + 1, prev.getUTCDate());
      } else {
        add(y, m, d);
      }
    }
    function getNthWeekdayOfMonth(y, m, weekday, n) {
      var count = 0;
      for (var d = 1; d <= 31; d++) {
        var dt = new Date(Date.UTC(y, m - 1, d));
        if (dt.getUTCMonth() !== m - 1) break;
        if (dt.getUTCDay() === weekday) {
          count++;
          if (count === n) return d;
        }
      }
      return 1;
    }
    function getLastWeekdayOfMonth(y, m, weekday) {
      var last = 1;
      for (var d = 1; d <= 31; d++) {
        var dt = new Date(Date.UTC(y, m - 1, d));
        if (dt.getUTCMonth() !== m - 1) break;
        if (dt.getUTCDay() === weekday) last = d;
      }
      return last;
    }

    addObserved(year, 1, 1);
    add(year, 1, getNthWeekdayOfMonth(year, 1, 1, 3));
    add(year, 2, getNthWeekdayOfMonth(year, 2, 1, 3));
    add(year, 5, getLastWeekdayOfMonth(year, 5, 1));
    addObserved(year, 6, 19);
    addObserved(year, 7, 4);
    add(year, 9, getNthWeekdayOfMonth(year, 9, 1, 1));
    add(year, 10, getNthWeekdayOfMonth(year, 10, 1, 2));
    addObserved(year, 11, 11);
    add(year, 11, getNthWeekdayOfMonth(year, 11, 4, 4));
    addObserved(year, 12, 25);

    return holidays;
  }

  function isPostalHoliday(year, month, day) {
    var holidays = getPostalHolidays(year);
    var mm = month < 10 ? "0" + month : "" + month;
    var dd = day < 10 ? "0" + day : "" + day;
    return !!holidays[year + "-" + mm + "-" + dd];
  }

  function isDispatchBusinessDay(year, month, day, weekday) {
    if (weekday === 0 || weekday === 6) return false;
    return !isPostalHoliday(year, month, day);
  }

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
      var hour = parseInt(p.hour, 10);
      if (hour === 24) hour = 0;
      var weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      var weekday = weekdayMap[p.weekday] !== undefined ? weekdayMap[p.weekday] : d.getDay();
      return {
        year: parseInt(p.year, 10),
        month: parseInt(p.month, 10),
        day: parseInt(p.day, 10),
        weekday: weekday,
        hour: hour,
        minute: parseInt(p.minute, 10),
        second: parseInt(p.second, 10)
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
  function dispatchCutoff() {
    var content =
      root.YL_CONTENT ||
      (typeof globalThis !== "undefined" &&
        (globalThis.YL_CONTENT || (globalThis.window && globalThis.window.YL_CONTENT))) ||
      null;
    var site = (content && content.site) || {};
    var d = site.dispatch || {};
    var h = Number(d.cutoffHour);
    var m = Number(d.cutoffMinute);
    if (!isFinite(h) || h < 0 || h > 23) h = 14;
    if (!isFinite(m) || m < 0 || m > 59) m = 0;
    var hh = h % 12 === 0 ? 12 : h % 12;
    var label =
      hh + (m ? ":" + (m < 10 ? "0" : "") + m : "") + " " + (h >= 12 ? "PM" : "AM") + " ET";
    return { hour: h, minute: m, label: label };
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
          ? hoursRemaining + "h " + (minutesRemaining < 10 ? "0" : "") + minutesRemaining + "m"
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
    return {
      min,
      max: new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + 365)).toISOString().slice(0, 10)
    };
  }

  function giftDeliverError(raw, min) {
    var v = String(raw || "").trim();
    if (!v) return "";
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (!m || new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10) !== v) {
      return "Please pick a valid send date.";
    }
    var b = giftDeliverBounds(min);
    if (v < b.min) return "Send date passed (ET). Pick a new date or Send now.";
    if (v > b.max) return "Max 365 days ahead (ET).";
    return "";
  }

  function giftDeliverHtml(val, key, idx, min, esc) {
    var b = giftDeliverBounds(min),
      err = giftDeliverError(val, min),
      k = esc(key),
      c = "yl-cart-deliver",
      id = "yl-d-" + idx;
    return (
      `<div class="${c}${err ? " is-invalid" : ""}"><label class="${c}-label" for="${id}">Send on (ET)</label>` +
      `<div class="${c}-row"><input type="date" id="${id}" class="${c}-input" data-cart-action="deliver-date" data-key="${k}" value="${esc(val)}" min="${b.min}" max="${b.max}"${err ? ` aria-invalid="true" aria-describedby="${id}e"` : ""}>` +
      `<button type="button" class="${c}-now" data-cart-action="deliver-now" data-key="${k}">Send now</button></div>` +
      (err ? `<p class="${c}-alert" id="${id}e" role="alert">${esc(err)}</p>` : "") +
      "</div>"
    );
  }

  root.YL_DISPATCH = {
    status: calculateDispatchStatus,
    getPostalHolidays: getPostalHolidays,
    isBusinessDay: isDispatchBusinessDay,
    giftDeliverBounds: giftDeliverBounds,
    giftDeliverError: giftDeliverError,
    giftDeliverHtml: giftDeliverHtml
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YL_DISPATCH;
})(typeof window !== "undefined" ? window : this);
