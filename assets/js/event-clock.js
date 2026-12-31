/* global module */
/**
 * @fileoverview Eastern-time market event clock parsing and cutoff helpers.
 * Loaded as a deferred <script> BEFORE main.js on index.html, shop.html,
 * events.html, and thank-you.html, and loaded on demand by cart.js when
 * opening the cart drawer on non-event pages.
 *
 * Publishes window.YL_EVENT_CLOCK, window.__ylEventClock, and
 * window.YL_EVENT_OVER. In Node unit tests main.js imports it with
 * require("./event-clock.js").
 */
(function (root) {
  "use strict";

  function safeUrl(url) {
    if (!url) return "";
    var trimmed = String(url).trim();
    if (/^(https?:)?\/\//i.test(trimmed) || /^\//.test(trimmed)) return trimmed;
    return "";
  }

  /* The opening clock time in a dateLabel, as {hour, minute} in 24h, or null.
     The FIRST time in the label wins, whichever way it is written:
       "6:30pm", "6:30 p.m.", "11am", "6p", "9a"   -- its own am/pm
       "6:30–9pm", "6–9pm", "6:30 til 9pm",
       "6:30/9pm", "6 to 9pm", "8–noon"            -- a range: the start takes
                                                      the end's half of the day
       "noon–4pm", "midnight"                      -- the words
       "18:30", "08:00"                            -- 24-hour
       "Doors 5:30, class 6–9pm"                   -- a bare H:MM borrows from
                                                      the next time in the label
     A range start borrows from its END, converted to 24h first: the start is
     the pm reading unless that would land at or after the end, in which case
     it is the morning. So "11–2pm" opens at 11am, "10–12pm" at 10am (12pm is
     noon, the EARLIEST pm hour -- the old rule treated 12 as the latest and
     read 22:00), "8–noon" at 8am and "6–9pm" at 6pm. A bare "H:MM" is
     24-hour only when the hour is 13+ or zero-padded; otherwise it borrows
     the same way from the next time after it ("Doors 5:30" before a 6pm
     class is 5:30pm) and is read as written only when nothing follows. A
     bare hour with no am/pm ("Oct 17", "Table 4") is never a time on its own
     -- only as the start of a range. Red team, 2026-10-08 and 2026-10-09.
     No lookbehind: the file still has to parse in older Safari, so group 1
     carries the character before each token instead. */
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

  /* When the event's last day closes, in ms, or null when the label gives
     no closing time (then the whole last day counts, as before). */
  function eventEndMs(evt) {
    var clock = labelEndClock(evt && evt.dateLabel);
    var lastDay = String((evt && (evt.endDate || evt.date)) || "");
    if (!clock || !/^\d{4}-\d{2}-\d{2}$/.test(lastDay)) return null;
    return eventStartMs({
      date: lastDay,
      dateLabel:
        String(clock.hour % 12 || 12) +
        ":" +
        String(clock.minute).padStart(2, "0") +
        (clock.hour >= 12 ? "pm" : "am")
    });
  }

  function eventIsOver(evt) {
    var end = eventEndMs(evt);
    return end !== null && end < Date.now();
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
      var tzPart = parts.find((p) => {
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

  function eventStartMs(evt) {
    var date = String(evt.date);
    var day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!day) return new Date(date).getTime();
    var hour = 9;
    var minute = 0;
    var clock = labelStartClock(evt.dateLabel);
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

  var api = {
    safeUrl: safeUrl,
    labelClockMinutes: labelClockMinutes,
    labelStartClock: labelStartClock,
    labelEndClock: labelEndClock,
    eventStartMs: eventStartMs,
    eventEndMs: eventEndMs,
    eventIsOver: eventIsOver,
    getEasternOffsetForDate: getEasternOffsetForDate
  };

  if (root) {
    root.YL_EVENT_CLOCK = api;
    root.__ylEventClock = api;
    root.YL_EVENT_OVER = eventIsOver;
  }
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
