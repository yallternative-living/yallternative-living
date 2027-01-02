/* global module */
/**
 * @fileoverview Shared event clock parsing, Eastern DST offset lookup,
 * closing-cutoff calculation, and start-time label formatting for
 * Y'allternative Living.
 *
 * Shared across storefront pages (`assets/js/main.js`, `assets/js/events-engine.js`,
 * `assets/js/countdown-ticker.js`), CMS live preview (`admin/preview-templates.js`),
 * and the static build (`scripts/build-site-data.js`).
 * Loaded with `defer` before `main.js` / `preview-templates.js` (publishing
 * `window.YL_EVENT_TIME_UTILS`) and `require()`d in Node with zero DOM side
 * effects on load.
 */
(function (root) {
  "use strict";

  /* Parse every clock time in a free-text dateLabel into minutes since
     midnight, in order. Handles ranges ("10–12pm", "8–noon", "6–9pm",
     "6:30 til 9pm", "6:30/9pm", "9–midnight"), 12-hour ("6:30 p.m.",
     "6p", "9a", "noon", "midnight"), and 24-hour ("18:30", "00:30",
     "10:00–16:00"). A start without am/pm borrows from the end of its
     range so "10–12pm" opens at 10am, "8–noon" at 8am, and "6–9pm" at 6pm.
     A bare "H:MM" is 24-hour only when the hour is 13+, 0, or zero-padded;
     otherwise it borrows from the next time after it ("Doors 5:30" before
     a 6pm class is 5:30pm) and is read as written only when nothing follows.
     A bare hour with no am/pm ("Oct 17", "Table 4") is never a time on its
     own -- only as the start of a range.
     No lookbehind: the file must parse in older Safari, so group 1 carries
     the character before each token instead. */
  function labelClockMinutes(label) {
    var text = String(label || "");
    var TOKEN =
      /(^|[^\d:])(?:\b(?:12\s*)?(noon|midnight)\b|(\d{1,2})(?::([0-5]\d))?(?!\d)(?:\s*([ap])\.?\s?m(?![a-z])\.?|([ap])(?![a-z]))?)/gi;
    var SEP = /^\s*(?:-|–|—|\/|to|till?|['’]til|until|thru|through)\s*$/i;
    var tokens = [];
    var m;
    while ((m = TOKEN.exec(text))) {
      var t = { at: m.index + m[1].length, end: TOKEN.lastIndex, value: null, endValue: null };
      if (m[2]) {
        var isNoon = m[2].toLowerCase() === "noon";
        t.value = isNoon ? 720 : 0;
        // As the END of a range, midnight closes the day.
        t.endValue = isNoon ? 720 : 1440;
        t.kind = "fixed";
      } else {
        var h = parseInt(m[3], 10);
        var min = m[4] ? parseInt(m[4], 10) : 0;
        var mer = (m[5] || m[6] || "").toLowerCase();
        if (mer) {
          if (h < 1 || h > 12) continue;
          t.value = t.endValue = ((h % 12) + (mer === "p" ? 12 : 0)) * 60 + min;
          t.kind = "fixed";
        } else if (m[4]) {
          if (h > 23) continue;
          if (h >= 13 || h === 0 || m[3].charAt(0) === "0") {
            t.value = t.endValue = h * 60 + min;
            t.kind = "h24";
          } else {
            t.kind = "bare";
          }
        } else {
          if (h < 1 || h > 12) continue;
          t.kind = "hour";
        }
        t.h = h;
        t.min = min;
      }
      tokens.push(t);
    }
    function borrow(tok, endValue) {
      var pm = ((tok.h % 12) + 12) * 60 + tok.min;
      return pm < endValue ? pm : (tok.h % 12) * 60 + tok.min;
    }
    // Ranges: a start with no am/pm of its own takes it from the end.
    for (var i = 0; i + 1 < tokens.length; i++) {
      var a = tokens[i];
      var b = tokens[i + 1];
      if (a.value !== null || b.value === null) continue;
      if (!SEP.test(text.slice(a.end, b.at))) continue;
      a.value = b.kind === "h24" ? a.h * 60 + a.min : borrow(a, b.endValue);
    }
    // A bare H:MM outside a range borrows from the next time after it.
    for (var j = tokens.length - 1; j >= 0; j--) {
      var c = tokens[j];
      if (c.kind !== "bare" || c.value !== null) continue;
      var next = null;
      for (var k = j + 1; k < tokens.length && !next; k++) {
        if (tokens[k].value !== null) next = tokens[k];
      }
      if (!next || next.kind === "h24") c.value = c.h * 60 + c.min;
      else c.value = borrow(c, next.endValue !== null ? next.endValue : next.value);
    }
    var minutes = [];
    for (var n = 0; n < tokens.length; n++) {
      if (tokens[n].value !== null) minutes.push(tokens[n].value);
    }
    return minutes;
  }

  function labelStartClock(label) {
    var mins = labelClockMinutes(label);
    return mins.length ? { hour: Math.floor(mins[0] / 60), minute: mins[0] % 60 } : null;
  }

  /* The closing time: the last of two or more times in the label
     ("10am–4pm"). A label with one time names only the start. */
  function labelEndClock(label) {
    var mins = labelClockMinutes(label);
    if (mins.length < 2) return null;
    var last = mins[mins.length - 1];
    return { hour: Math.floor(last / 60), minute: last % 60 };
  }

  /* Resolves the real America/New_York UTC offset ("-04:00" EDT or "-05:00"
     EST) for a given calendar date, so a market's start time can be
     serialized as a correct, DST-aware ISO-8601 timestamp regardless of
     which side of a March/November transition it falls on. Uses noon UTC
     of that calendar date -- comfortably inside the same Eastern calendar
     day on either side of midnight, so it can never resolve to the wrong
     day's offset near a transition. Returns null if Intl can't answer
     (extremely old engines only; every call site treats null as "omit the
     offset" rather than guessing). */
  function getEasternOffsetForDate(dateObj) {
    try {
      var parts = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        timeZoneName: "shortOffset"
      }).formatToParts(dateObj);
      var tzPart = parts.find(function (p) {
        return p.type === "timeZoneName";
      });
      var raw = tzPart ? tzPart.value : "";
      var m = /GMT([+-])(\d{1,2})(?::?(\d{2}))?/.exec(raw);
      if (!m) return null;
      return m[1] + m[2].padStart(2, "0") + ":" + (m[3] || "00");
    } catch {
      return null;
    }
  }

  /* Extracts a validated YYYY-MM-DD calendar day prefix from either a
     date-only string ("2026-10-24") or an ISO-8601 datetime string
     ("2026-10-24T10:00:00-04:00"). Returns "" for invalid dates. */
  function extractEventIsoDay(rawDate) {
    var str = typeof rawDate === "string" ? rawDate.trim() : "";
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(str);
    if (!m) return "";
    var y = Number(m[1]);
    var mo = Number(m[2]);
    var day = Number(m[3]);
    if (mo < 1 || mo > 12 || day < 1) return "";
    var maxDay =
      mo === 2 ? (y % 4 || (!(y % 100) && y % 400) ? 28 : 29) : 30 + ((mo + (mo > 7 ? 1 : 0)) & 1);
    if (day > maxDay) return "";
    return m[1] + "-" + m[2] + "-" + m[3];
  }

  function eventStartMs(evt) {
    var date = String((evt && evt.date) || "");
    var day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!day) return new Date(date).getTime();
    var hour = 9;
    var minute = 0;
    var clock = labelStartClock(evt && evt.dateLabel);
    if (clock) {
      hour = clock.hour;
      minute = clock.minute;
    }
    var y = Number(day[1]);
    var m = Number(day[2]);
    var d = Number(day[3]);
    var offset = getEasternOffsetForDate(new Date(Date.UTC(y, m - 1, d, 12)));
    if (!offset) return new Date(y, m - 1, d, hour, minute, 0).getTime();
    return new Date(
      date +
        "T" +
        String(hour).padStart(2, "0") +
        ":" +
        String(minute).padStart(2, "0") +
        ":00" +
        offset
    ).getTime();
  }

  /* When the event's last day closes, in ms, or null when the label gives
     no closing time or neither endDate nor date carries a valid ISO day. */
  function eventEndMs(evt) {
    var clock = labelEndClock(evt && evt.dateLabel);
    var rawEnd = evt && typeof evt.endDate === "string" && evt.endDate.trim() ? evt.endDate : "";
    var rawStart = evt && typeof evt.date === "string" && evt.date.trim() ? evt.date : "";
    var lastDay = extractEventIsoDay(rawEnd || rawStart);
    if (!clock || !lastDay) return null;
    return eventStartMs({
      date: lastDay,
      dateLabel:
        String(clock.hour % 12 || 12) +
        ":" +
        String(clock.minute).padStart(2, "0") +
        (clock.hour >= 12 ? "pm" : "am")
    });
  }

  function eventIsOver(evt, nowMs) {
    var end = eventEndMs(evt);
    var now = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now();
    return end !== null && end < now;
  }

  /* Take the clock time from an ISO datetime string literally rather than
     through Date, so a visitor in another timezone is told the market's
     local hours and not their own. */
  function eventStartTimeLabel(isoDate) {
    var m = /T(\d{2}):(\d{2})/.exec(String(isoDate || ""));
    if (!m) return "";
    var hour = parseInt(m[1], 10);
    var minute = m[2];
    if (isNaN(hour)) return "";
    var suffix = hour >= 12 ? "pm" : "am";
    var display = hour % 12;
    if (display === 0) display = 12;
    return display + (minute === "00" ? "" : ":" + minute) + suffix;
  }

  function eventDateLabelWithTime(ev) {
    var label = (ev && ev.dateLabel) || "";
    if (!label) return label;
    // Already carries hours (every past event does) -- leave it alone.
    if (/\d\s*(?:am|pm)/i.test(label)) return label;
    var start = eventStartTimeLabel(ev && ev.date);
    if (!start) return label;
    return label + " \u00b7 from " + start;
  }

  /* Returns the Eastern-time pre-market pickup cutoff timestamp in ms,
     anchored to evt.date (first day for multi-day events), or null for
     dateless standing markets. When pickupCutoffHours is set (finite >= 0),
     counts back from eventStartMs(evt); otherwise defaults to 6:00 PM ET
     the calendar evening before evt.date. */
  function pickupCutoffMs(evt) {
    var day = extractEventIsoDay(evt && evt.date);
    if (!day) return null;
    var h = evt && evt.pickupCutoffHours;
    if (h !== undefined && h !== null && h !== "" && typeof h !== "boolean") {
      var hrs = Number(h);
      if (isFinite(hrs) && hrs >= 0) {
        var start = eventStartMs(evt);
        if (isFinite(start)) return start - hrs * 36e5;
      }
    }
    var p = day.split("-");
    var prevIso = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) - 1))
      .toISOString()
      .slice(0, 10);
    return eventStartMs({ date: prevIso, dateLabel: "6pm" });
  }

  function isPickupCutoffPassed(evt, nowMs) {
    var cutoff = pickupCutoffMs(evt);
    if (cutoff === null) return false;
    var now = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now();
    return now >= cutoff;
  }

  function formatPickupCutoff(evt, lang) {
    var cutoff = pickupCutoffMs(evt);
    if (cutoff === null) return "";
    try {
      return (
        new Intl.DateTimeFormat(lang || "en", {
          timeZone: "America/New_York",
          weekday: "short",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit"
        })
          .format(new Date(cutoff))
          .replace(/:00(?=\s|$)/, "") + " ET"
      );
    } catch {
      return "";
    }
  }

  /* Mirrors workers/checkout-internals.js isStillOnCalendar(): keeps events
     whose endDate || date is on or after Eastern today, and preserves
     dateless standing markets (no valid ISO day). */
  function isStillOnCalendar(evt, todayStr) {
    if (!evt) return false;
    var rawEnd = typeof evt.endDate === "string" && evt.endDate.trim() ? evt.endDate : "";
    var rawStart = typeof evt.date === "string" && evt.date.trim() ? evt.date : "";
    var lastDay = extractEventIsoDay(rawEnd || rawStart);
    if (!lastDay || !todayStr) return true;
    return !(lastDay < String(todayStr).slice(0, 10));
  }

  var api = {
    labelClockMinutes: labelClockMinutes,
    labelStartClock: labelStartClock,
    labelEndClock: labelEndClock,
    getEasternOffsetForDate: getEasternOffsetForDate,
    extractEventIsoDay: extractEventIsoDay,
    eventStartMs: eventStartMs,
    eventEndMs: eventEndMs,
    eventIsOver: eventIsOver,
    eventStartTimeLabel: eventStartTimeLabel,
    eventDateLabelWithTime: eventDateLabelWithTime,
    pickupCutoffMs: pickupCutoffMs,
    isPickupCutoffPassed: isPickupCutoffPassed,
    formatPickupCutoff: formatPickupCutoff,
    isStillOnCalendar: isStillOnCalendar
  };

  if (root) root.YL_EVENT_TIME_UTILS = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis.window || globalThis.self || globalThis);
