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
  var nyFmt;

  function getPostalHolidays(year) {
    var holidays = {},
      wd = (m, d) => new Date(Date.UTC(year, m, d)).getUTCDay();

    for (var [m, d] of [
      [1, 1],
      [6, 19],
      [7, 4],
      [11, 11],
      [12, 25]
    ]) {
      var w = wd(m - 1, d);
      if (m === 1 && d === 1 && w === 6) continue;
      holidays[iso(year, m - 1, d + (w === 6 ? -1 : w ? 0 : 1))] = true;
    }

    if (new Date(Date.UTC(year + 1, 0, 1)).getUTCDay() === 6) {
      holidays[iso(year, 11, 31)] = true;
    }

    for (var [m2, day, n] of [
      [1, 1, 3],
      [2, 1, 3],
      [5, 1, 0],
      [9, 1, 1],
      [10, 1, 2],
      [11, 4, 4]
    ]) {
      holidays[
        n
          ? iso(year, m2 - 1, 1 + ((day - wd(m2 - 1, 1) + 7) % 7) + (n - 1) * 7)
          : iso(year, m2, -((wd(m2, 0) - day + 7) % 7))
      ] = true;
    }

    return holidays;
  }

  var isPostalHoliday = (y, m, d) => !!getPostalHolidays(y)[iso(y, m - 1, d)];

  var isDispatchBusinessDay = (y, m, d, wd) => wd !== 0 && wd !== 6 && !isPostalHoliday(y, m, d);

  function getNyDateTime(dateObj) {
    var d = dateObj instanceof Date ? dateObj : new Date(dateObj || Date.now());
    try {
      nyFmt =
        nyFmt ||
        new Intl.DateTimeFormat("en-US", {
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
      var p = {};
      for (var part of nyFmt.formatToParts(d)) p[part.type] = part.value;
      var w = "SunMonTueWedThuFriSat".indexOf(p.weekday);
      return {
        year: +p.year,
        month: +p.month,
        day: +p.day,
        weekday: w >= 0 ? w / 3 : d.getDay(),
        hour: +p.hour % 24,
        minute: +p.minute,
        second: +p.second
      };
    } catch {
      /* fallback below */
    }
    var e = new Date(d.getTime() + (d.getTimezoneOffset() - 240) * 6e4);
    return {
      year: e.getFullYear(),
      month: e.getMonth() + 1,
      day: e.getDate(),
      weekday: e.getDay(),
      hour: e.getHours(),
      minute: e.getMinutes(),
      second: e.getSeconds()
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
    var ny = getNyDateTime(now),
      cutoff = dispatchCutoff(),
      rem = cutoff.hour * 60 + cutoff.minute - (ny.hour * 60 + ny.minute) - 1;

    if (isDispatchBusinessDay(ny.year, ny.month, ny.day, ny.weekday) && rem >= 0) {
      var h = Math.floor(rem / 60),
        m = rem % 60;
      return {
        shipsToday: true,
        cutoffHour: cutoff.hour,
        hoursRemaining: h,
        minutesRemaining: m,
        secondsRemaining: 59 - ny.second,
        nextDispatchDayLabel: "Today",
        message: `Order in next ${h ? h + "h " + pad(m) : m}m to ship today from Landrum, SC!`
      };
    }

    var cur = new Date(Date.UTC(ny.year, ny.month - 1, ny.day + 1)),
      daysAhead = 1;
    while (
      daysAhead < 14 &&
      !isDispatchBusinessDay(
        cur.getUTCFullYear(),
        cur.getUTCMonth() + 1,
        cur.getUTCDate(),
        cur.getUTCDay()
      )
    ) {
      cur.setUTCDate(cur.getUTCDate() + 1);
      daysAhead++;
    }

    var next =
      daysAhead === 1
        ? "Tomorrow"
        : "Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday".split(",")[cur.getUTCDay()];
    return {
      shipsToday: false,
      cutoffHour: cutoff.hour,
      hoursRemaining: 0,
      minutesRemaining: 0,
      secondsRemaining: 0,
      nextDispatchDayLabel: next,
      cutoffLabel: cutoff.label,
      message: `Ships ${next} from Landrum, SC · Order by ${cutoff.label}`
    };
  }

  function giftDeliverBounds(min) {
    var p = min.split("-");
    return { min, max: iso(+p[0], +p[1] - 1, +p[2] + 365) };
  }

  var tr = (k, fb) => (root.YL_UTILS ? root.YL_UTILS.tr(k, fb) : fb);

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
