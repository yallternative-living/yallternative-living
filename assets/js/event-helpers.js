/* global module, require */
/**
 * @fileoverview Shared calendar, RFC 5545 .ics, and map-directions helpers
 * (`window.YL_EVENT_HELPERS`). Loaded by events.html and on demand by
 * thank-you.js for pickup and workshop order confirmations.
 */
((root) => {
  "use strict";

  var defaultTimeUtils =
    (root && root.YL_EVENT_TIME_UTILS) ||
    (typeof module !== "undefined" && module.exports && typeof require === "function"
      ? require("./event-time-utils.js")
      : {});

  function defaultSafeUrl(url) {
    var trimmed = url ? String(url).trim() : "";
    return /^((https?:)?\/\/|\/)/i.test(trimmed) ? trimmed : "";
  }

  function makeEventHelpers(deps) {
    deps = deps || {};
    var clock = (root && root.__ylEventClock) || {};
    var timeUtils = (root && root.YL_EVENT_TIME_UTILS) || defaultTimeUtils;
    var labelStartClock =
      deps.labelStartClock || clock.labelStartClock || timeUtils.labelStartClock;
    var labelEndClock = deps.labelEndClock || clock.labelEndClock || timeUtils.labelEndClock;
    var eventStartMs = deps.eventStartMs || clock.eventStartMs || timeUtils.eventStartMs;
    var eventEndMs = deps.eventEndMs || clock.eventEndMs || timeUtils.eventEndMs;
    var safeUrl = deps.safeUrl || clock.safeUrl || defaultSafeUrl;
    var DEFAULT_LOC = "Landrum, SC";
    var clean = (v) => (typeof v === "string" ? v.trim() : "");
    var pad2 = (n) => String(n).padStart(2, "0");

    function getEventDateParts(dateStr) {
      if (!dateStr) return null;
      var parts = String(dateStr).slice(0, 10).split("-").map(Number);
      if (parts.length !== 3 || parts.some(isNaN)) return null;
      return {
        year: parts[0],
        month: parts[1],
        day: parts[2],
        str: String(parts[0]) + pad2(parts[1]) + pad2(parts[2])
      };
    }

    function getNextDayStr(dateStr) {
      var p = getEventDateParts(dateStr);
      if (!p) return "";
      var d = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
      return "" + d.getUTCFullYear() + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate());
    }

    function getCalendarDates(ev) {
      var startP = getEventDateParts(ev && ev.date);
      var startStr = startP ? startP.str : "";
      var lastDayStr =
        ev && (ev.endDate || ev.date) ? String(ev.endDate || ev.date).slice(0, 10) : "";
      return { start: startStr, end: lastDayStr ? getNextDayStr(lastDayStr) : startStr };
    }

    function calendarLocation(ev) {
      if (!ev) return DEFAULT_LOC;
      var venue = clean(ev.venue);
      var address = clean(ev.address);
      var city = clean(ev.location);
      if (!venue && !address) {
        if (!city) return DEFAULT_LOC;
        return ev.name ? ev.name + ", " + city : city;
      }
      var where = [venue, address, city].filter(Boolean).join(", ");
      var zip = clean(ev.zip);
      return zip ? where + " " + zip : where;
    }

    function getCalendarTimes(ev) {
      if (!ev || !/^\d{4}-\d{2}-\d{2}$/.test(String(ev.date || ""))) return null;
      if (ev.endDate && String(ev.endDate).slice(0, 10) !== String(ev.date)) return null;
      var plain = Object.assign({}, ev, {
        dateLabel: String(ev.dateLabel || "").replace(/\([^)]*\)/g, " ")
      });
      if (!labelStartClock || !labelEndClock || !eventStartMs || !eventEndMs) return null;
      if (!labelStartClock(plain.dateLabel) || !labelEndClock(plain.dateLabel)) return null;
      var startMs = eventStartMs(plain);
      var endMs = eventEndMs(plain);
      if (endMs === null || isNaN(startMs) || isNaN(endMs) || endMs <= startMs) return null;
      var stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, "") + "Z";
      return { start: stamp(startMs), end: stamp(endMs) };
    }

    function calendarHoursLine(ev) {
      return ev && typeof ev.dateLabel === "string" && ev.dateLabel.trim()
        ? "When: " + ev.dateLabel.trim() + "\n\n"
        : "";
    }

    function eventTitle(ev) {
      return ev.name && ev.name.includes("Y'allternative")
        ? ev.name
        : "Y'allternative Living at " + (ev.name || "Pop-Up Market");
    }

    function eventSlug(ev, fallback) {
      return (
        ((ev && (ev.id || ev.name)) || fallback || "event")
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") ||
        fallback ||
        "event"
      );
    }

    function generateGoogleCalendarUrl(ev) {
      if (!ev) return "";
      var dates = getCalendarDates(ev);
      var times = getCalendarTimes(ev);
      var title = eventTitle(ev);
      var details =
        calendarHoursLine(ev) + (ev.note || "Handmade small-batch apothecary goods & apparel.");
      if (ev.url) {
        details += "\n\nMore info: " + ev.url;
      }
      var location = calendarLocation(ev);

      return (
        "https://calendar.google.com/calendar/render?action=TEMPLATE" +
        "&text=" +
        encodeURIComponent(title) +
        "&dates=" +
        encodeURIComponent(times ? times.start + "/" + times.end : dates.start + "/" + dates.end) +
        "&details=" +
        encodeURIComponent(details) +
        "&location=" +
        encodeURIComponent(location)
      );
    }

    function escapeIcsText(str) {
      if (!str) return "";
      return String(str)
        .replace(/\\/g, "\\\\")
        .replace(/;/g, "\\;")
        .replace(/,/g, "\\,")
        .replace(/\r?\n/g, "\\n");
    }

    function utf8OctetLength(ch) {
      var code = ch.codePointAt(0);
      if (code < 0x80) return 1;
      if (code < 0x800) return 2;
      if (code < 0x10000) return 3;
      return 4;
    }

    function foldIcsLine(line) {
      var str = String(line == null ? "" : line);
      var out = "";
      var used = 0;
      var isContinuation = false;
      for (var i = 0; i < str.length; i++) {
        var ch = str.charAt(i);
        var code = str.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
          ch += str.charAt(i + 1);
          i++;
        }
        var octets = utf8OctetLength(ch);
        var limit = isContinuation ? 74 : 75;
        if (used + octets > limit) {
          out += "\r\n ";
          used = 1;
          isContinuation = true;
        }
        out += ch;
        used += octets;
      }
      return out;
    }

    function generateIcsContent(ev) {
      if (!ev) return "";
      var dates = getCalendarDates(ev);
      var title = eventTitle(ev);
      var uid =
        "yl-event-" + eventSlug(ev, "market") + "-" + dates.start + "@yallternativeliving.com";
      var dtstamp = (dates.start || "19700101") + "T000000Z";
      var description =
        calendarHoursLine(ev) +
        (ev.note || "Handmade small-batch apothecary goods & apparel in Landrum, SC.");
      var eventUrl = safeUrl(ev.url);
      if (eventUrl) {
        description += " More info: " + eventUrl;
      }
      var location = calendarLocation(ev);
      var icsTimes = getCalendarTimes(ev);

      var lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Y'allternative Living//Pop-Up Calendar//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "BEGIN:VEVENT",
        "UID:" + uid,
        "DTSTAMP:" + dtstamp,
        icsTimes ? "DTSTART:" + icsTimes.start : "DTSTART;VALUE=DATE:" + dates.start,
        icsTimes ? "DTEND:" + icsTimes.end : "DTEND;VALUE=DATE:" + dates.end,
        "SUMMARY:" + escapeIcsText(title),
        "DESCRIPTION:" + escapeIcsText(description),
        "LOCATION:" + escapeIcsText(location),
        "STATUS:CONFIRMED",
        "END:VEVENT",
        "END:VCALENDAR"
      ];
      return lines.map(foldIcsLine).join("\r\n");
    }

    function generateIcsDataUri(ev) {
      var content = generateIcsContent(ev);
      if (!content) return "";
      return "data:text/calendar;charset=utf-8," + encodeURIComponent(content);
    }

    function getEventIcsFilename(ev) {
      return eventSlug(ev, "event") + ".ics";
    }

    function noteAddress(ev) {
      var match =
        ev && ev.note && ev.zip && String(ev.note).includes(ev.zip)
          ? String(ev.note).match(/^([^.]+?\b\d{5}\b)/)
          : null;
      return match ? match[1].trim() : "";
    }

    function formatEventMapDestination(ev) {
      if (!ev) return DEFAULT_LOC;
      var coords = ev.coordinates;
      if (coords) {
        if (clean(coords)) return clean(coords);
        if (typeof coords === "object") {
          var lat = coords.lat ?? coords.latitude;
          var lng = coords.lng ?? coords.lon ?? coords.longitude;
          if (lat != null && lng != null) return lat + "," + lng;
        }
      }
      if (ev.address) {
        var addr = String(ev.address).trim();
        var addrParts = [];
        if (ev.venue && !addr.includes(ev.venue)) addrParts.push(String(ev.venue).trim());
        addrParts.push(addr);
        if (ev.location && !addr.includes(ev.location)) addrParts.push(ev.location);
        if (ev.zip && !addr.includes(ev.zip) && (!ev.location || !ev.location.includes(ev.zip))) {
          addrParts.push(ev.zip);
        }
        return addrParts.join(", ");
      }
      var fromNote = noteAddress(ev);
      if (fromNote) return fromNote;
      var parts = [ev.venue || ev.name, ev.location].filter(Boolean);
      if (ev.zip && (!ev.location || !ev.location.includes(ev.zip))) parts.push(ev.zip);
      return parts.length ? parts.join(", ") : DEFAULT_LOC;
    }

    function getEventStreetAddress(ev) {
      if (ev && ev.address) return String(ev.address).trim();
      if (!ev || !ev.note || !/^\d/.test(String(ev.note).trim())) return "";
      var full = noteAddress(ev);
      if (!full) return "";
      var commaIdx = full.indexOf(",");
      return commaIdx > 0 ? full.slice(0, commaIdx).trim() : full;
    }

    function generateGoogleMapsDirUrl(ev) {
      return (
        "https://www.google.com/maps/dir/?api=1&destination=" +
        encodeURIComponent(formatEventMapDestination(ev))
      );
    }

    function generateAppleMapsDirUrl(ev) {
      return "https://maps.apple.com/?daddr=" + encodeURIComponent(formatEventMapDestination(ev));
    }

    function resolveMarketEvent(marketLabel, eventsData) {
      var raw = clean(marketLabel);
      var data = eventsData || (root && root.YL_EVENTS);
      if (!raw || !data) return null;
      var needle = raw.toLowerCase();
      var byName = null;
      for (var arr of [data.upcoming, data.past]) {
        if (!Array.isArray(arr)) continue;
        for (var ev of arr) {
          if (!ev) continue;
          var full =
            (ev.name || "Pop-up Market") +
            " \u2014 " +
            (ev.dateLabel || "") +
            " (" +
            (ev.location || DEFAULT_LOC) +
            ")";
          if (full.toLowerCase() === needle) return ev;
          if (!byName && clean(ev.name).toLowerCase() === needle) byName = ev;
        }
      }
      return byName;
    }

    return {
      getEventDateParts,
      getNextDayStr,
      getCalendarDates,
      calendarLocation,
      getCalendarTimes,
      generateGoogleCalendarUrl,
      escapeIcsText,
      foldIcsLine,
      generateIcsContent,
      generateIcsDataUri,
      getEventIcsFilename,
      formatEventMapDestination,
      getEventStreetAddress,
      generateGoogleMapsDirUrl,
      generateAppleMapsDirUrl,
      resolveMarketEvent
    };
  }

  var api = makeEventHelpers();
  api.create = makeEventHelpers;

  if (root) root.YL_EVENT_HELPERS = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
