/**
 * @fileoverview Unit tests for Milestone 2: Events & Pop-up Market Calendar Experience.
 * Tests RFC 5545 .ics generation, Google Calendar URL encoding, Apple/Google Maps directions,
 * pickup booth deep-linking parameter resolution, and event card HTML rendering.
 *
 * Run: node scripts/events-engine.test.js
 */

const fs = require("fs");
const path = require("path");

const { createMockElement, installMockDomGlobals } = require("./lib/mock-dom.js");

// Mock browser environment for Node.js test execution
const { window: mockWindow, document: mockDocument } = installMockDomGlobals({
  pathname: "/events.html"
});

const main = require("../assets/js/main.js");
const mainSource =
  fs.readFileSync(path.join(__dirname, "..", "assets/js/main.js"), "utf8") +
  "\n" +
  fs.readFileSync(path.join(__dirname, "..", "assets/js/events-engine.js"), "utf8") +
  "\n" +
  fs.readFileSync(path.join(__dirname, "..", "assets/js/countdown-ticker.js"), "utf8");
const shippedEventsData = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../assets/data/events.json"), "utf8")
);

/* Synthetic markets, not real ones. events.json is live: the build archives a
   market once its last day has passed, so "summerville-punk-flea-market is
   upcoming" was a fact with an expiry date, and the day it expired this suite
   started failing for a reason that had nothing to do with the code it tests.
   These two exist purely to exercise id / name / location matching. */
const eventsData = {
  upcoming: [
    {
      id: "test-harbor-night-market",
      date: "2099-08-15",
      endDate: "2099-08-16",
      dateLabel: "August 15-16, 2099",
      name: "Harbor Night Market",
      type: "Night Market",
      location: "Ladson, SC",
      zip: "29456",
      url: "https://example.com/harbor-night-market",
      note: "Two-day night market -- come find our table."
    },
    {
      id: "test-gothic-punk-night-market",
      date: "2099-08-21",
      dateLabel: "August 21, 2099",
      name: "Gothic Punk Night Market",
      type: "Night Market",
      location: "Charlotte, NC",
      zip: "28202",
      url: "https://example.com/gothic-punk-night-market",
      note: "One-night market with handmade salves, soaks & soaps."
    }
  ],
  past: []
};

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

console.log("Running events-engine.test.js (Milestone 2 unit tests)...\n");

/* -------------------------------------------------------------------------- */
/* 1. Date math & string parsing (getEventDateParts, getNextDayStr, getCalendarDates) */
/* -------------------------------------------------------------------------- */
console.log("1. Date calculations and formatting:");

eq(
  main.getEventDateParts("2026-08-15"),
  { year: 2026, month: 8, day: 15, str: "20260815" },
  "getEventDateParts parses YYYY-MM-DD"
);
eq(
  main.getEventDateParts("2026-10-17T09:00:00-04:00"),
  { year: 2026, month: 10, day: 17, str: "20261017" },
  "getEventDateParts parses ISO timestamp string"
);
eq(main.getEventDateParts(null), null, "getEventDateParts returns null for null");
eq(
  main.getEventDateParts("invalid-date"),
  null,
  "getEventDateParts returns null for invalid string"
);

eq(main.getNextDayStr("2026-08-15"), "20260816", "getNextDayStr increments standard day");
eq(
  main.getNextDayStr("2026-08-31"),
  "20260901",
  "getNextDayStr rolls over August 31 to September 1"
);
eq(
  main.getNextDayStr("2026-12-31"),
  "20270101",
  "getNextDayStr rolls over December 31 to January 1 of next year"
);
eq(
  main.getNextDayStr("2028-02-28"),
  "20280229",
  "getNextDayStr handles leap year Feb 28 -> Feb 29"
);
eq(main.getNextDayStr("2028-02-29"), "20280301", "getNextDayStr handles leap year Feb 29 -> Mar 1");

// Single day event
const singleDayEvent = {
  id: "night-market",
  name: "Gothic Punk Night Market",
  date: "2026-08-21",
  location: "Charlotte, NC"
};
eq(
  main.getCalendarDates(singleDayEvent),
  { start: "20260821", end: "20260822" },
  "getCalendarDates: single day event has exclusive end date next day"
);

// Multi-day event
const multiDayEvent = {
  id: "punk-flea",
  name: "Summerville Punk Flea Market",
  date: "2026-08-15",
  endDate: "2026-08-16",
  location: "Ladson, SC"
};
eq(
  main.getCalendarDates(multiDayEvent),
  { start: "20260815", end: "20260817" },
  "getCalendarDates: multi-day event end date is day after endDate"
);

/* -------------------------------------------------------------------------- */
/* 2. RFC 5545 iCalendar (.ics) Generation */
/* -------------------------------------------------------------------------- */
console.log("\n2. RFC 5545 iCalendar (.ics) generation:");

eq(
  main.escapeIcsText("Hello, World; Testing \\ Escaping\nSecond Line"),
  "Hello\\, World\\; Testing \\\\ Escaping\\nSecond Line",
  "escapeIcsText escapes semicolons, commas, backslashes, and newlines"
);

const icsOutput = main.generateIcsContent(multiDayEvent);
assert(
  icsOutput.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0"),
  "ICS starts with VCALENDAR 2.0 header"
);
assert(
  icsOutput.includes("PRODID:-//Y'allternative Living//Pop-Up Calendar//EN"),
  "ICS contains correct PRODID"
);
assert(icsOutput.includes("BEGIN:VEVENT"), "ICS contains BEGIN:VEVENT");
assert(
  icsOutput.includes("UID:yl-event-punk-flea-20260815@yallternativeliving.com"),
  "ICS contains deterministic UID"
);
assert(icsOutput.includes("DTSTART;VALUE=DATE:20260815"), "ICS contains DTSTART DATE value");
assert(
  icsOutput.includes("DTEND;VALUE=DATE:20260817"),
  "ICS contains exclusive multi-day DTEND DATE value"
);
assert(
  icsOutput.includes("SUMMARY:Y'allternative Living at Summerville Punk Flea Market"),
  "ICS contains formatted summary"
);
assert(
  icsOutput.includes("LOCATION:Summerville Punk Flea Market\\, Ladson\\, SC"),
  "ICS contains escaped location"
);

// An event with a venue and street address: the calendar entry carries them,
// so a phone's map can find the place, and the description carries the hours
// that live only in dateLabel. It used to send "name, city" (2026-12 audit).
const venueIcs = main
  .generateIcsContent({
    id: "yuletide-2026-12-11",
    date: "2026-12-11",
    endDate: "2026-12-11",
    dateLabel: "December 11, 2026 · Friday, 6:30pm–8:30pm",
    name: "Sip, Sparkle & Create",
    location: "Greenville, SC",
    zip: "29609",
    venue: "Half Rooted Colombian Restaurant",
    address: "1419 Wade Hampton Blvd",
    note: "A Yule workshop."
  })
  .split("\r\n ")
  .join("");
assert(
  venueIcs.includes(
    "LOCATION:Half Rooted Colombian Restaurant\\, 1419 Wade Hampton Blvd\\, Greenville\\, SC 29609"
  ),
  "ICS location is the venue and street address when events.json has them"
);
assert(
  venueIcs.includes(
    "DESCRIPTION:When: December 11\\, 2026 · Friday\\, 6:30pm–8:30pm\\n\\nA Yule workshop."
  ),
  "...and the description carries the hours from dateLabel"
);
const venueGcal = main.generateGoogleCalendarUrl({
  date: "2026-12-11",
  name: "Sip, Sparkle & Create",
  location: "Greenville, SC",
  venue: "Half Rooted Colombian Restaurant",
  address: "1419 Wade Hampton Blvd"
});
assert(
  new URL(venueGcal).searchParams.get("location") ===
    "Half Rooted Colombian Restaurant, 1419 Wade Hampton Blvd, Greenville, SC",
  "Google Calendar gets the same venue and address"
);
/* A one-day event whose label gives both hours is saved WITH those hours.
   It used to be all-day: a 6:30pm ticketed workshop the header counted down
   to the minute landed in the shopper's calendar with no time on it.
   6:30pm-8:30pm Eastern on 11 December (EST, UTC-5) is 23:30Z-01:30Z. */
const workshop = {
  id: "yuletide-2026-12-11",
  date: "2026-12-11",
  endDate: "2026-12-11",
  dateLabel: "December 11, 2026 · Friday, 6:30pm–8:30pm",
  name: "Sip, Sparkle & Create",
  location: "Greenville, SC"
};
eq(
  main.getCalendarTimes(workshop),
  { start: "20261211T233000Z", end: "20261212T013000Z" },
  "getCalendarTimes: a one-day event with both hours is timed, in UTC"
);
assert(
  venueIcs.includes("DTSTART:20261211T233000Z") && venueIcs.includes("DTEND:20261212T013000Z"),
  "ICS for that event carries the timed start and end"
);
assert(!venueIcs.includes("VALUE=DATE"), "...and is no longer an all-day entry");
assert(
  new URL(main.generateGoogleCalendarUrl(workshop)).searchParams.get("dates") ===
    "20261211T233000Z/20261212T013000Z",
  "Google Calendar gets the same timed range"
);
/* Summer: the offset is EDT (UTC-4), not a constant. */
eq(
  main.getCalendarTimes({ date: "2026-08-21", dateLabel: "August 21, 2026 · Friday, 6:30pm–9pm" }),
  { start: "20260821T223000Z", end: "20260822T010000Z" },
  "getCalendarTimes: daylight time uses the daylight offset"
);
/* An aside in the label is not the event's hours: the last clock in
   "11am–3pm (rain date Dec 12, 1pm)" used to become the end time. */
eq(
  main.getCalendarTimes({
    date: "2026-12-13",
    dateLabel: "December 13, 2026 · Sunday, 11am–3pm (rain date Dec 12, 1pm)"
  }),
  { start: "20261213T160000Z", end: "20261213T200000Z" },
  "getCalendarTimes: a parenthetical aside does not move the end time"
);
/* Everything else stays all-day rather than guess. */
eq(
  main.getCalendarTimes({
    date: "2026-12-05",
    endDate: "2026-12-06",
    dateLabel: "December 5–6, 2026 · Sat & Sun, 10am–4pm"
  }),
  null,
  "getCalendarTimes: a multi-day market stays all-day"
);
eq(
  main.getCalendarTimes({ date: "2026-11-06", dateLabel: "November 6, 2026 · Friday, 6:30pm" }),
  null,
  "getCalendarTimes: a start with no end stays all-day (no invented duration)"
);
eq(main.getCalendarTimes(singleDayEvent), null, "getCalendarTimes: no label, no times");
assert(icsOutput.includes("STATUS:CONFIRMED"), "ICS contains STATUS:CONFIRMED");
assert(
  icsOutput.endsWith("END:VEVENT\r\nEND:VCALENDAR"),
  "ICS ends with VEVENT and VCALENDAR footers"
);
assert(icsOutput.includes("\r\n"), "ICS uses CRLF line endings per RFC 5545");

const icsDataUri = main.generateIcsDataUri(multiDayEvent);
assert(
  icsDataUri.startsWith("data:text/calendar;charset=utf-8,"),
  "generateIcsDataUri produces calendar data URI"
);
assert(
  decodeURIComponent(icsDataUri.replace("data:text/calendar;charset=utf-8,", "")) === icsOutput,
  "generateIcsDataUri encodes exact RFC 5545 payload"
);

eq(
  main.getEventIcsFilename(multiDayEvent),
  "punk-flea.ics",
  "getEventIcsFilename formats slug with .ics extension"
);

/* -------------------------------------------------------------------------- */
/* 3. Google Calendar URL generation */
/* -------------------------------------------------------------------------- */
console.log("\n3. Google Calendar URL generation:");

const gCalUrl = main.generateGoogleCalendarUrl(multiDayEvent);
assert(
  gCalUrl.startsWith("https://calendar.google.com/calendar/render?action=TEMPLATE"),
  "Google Calendar URL points to render template"
);
assert(
  gCalUrl.includes("dates=20260815%2F20260817") || gCalUrl.includes("dates=20260815/20260817"),
  "Google Calendar URL contains start/end date range"
);
assert(
  gCalUrl.includes(encodeURIComponent("Y'allternative Living at Summerville Punk Flea Market")),
  "Google Calendar URL encodes event title"
);

const singleGCalUrl = main.generateGoogleCalendarUrl(singleDayEvent);
assert(
  singleGCalUrl.includes("dates=20260821%2F20260822") ||
    singleGCalUrl.includes("dates=20260821/20260822"),
  "Google Calendar URL encodes single-day exclusive date range"
);

/* -------------------------------------------------------------------------- */
/* 4. Maps Direct Navigation (Google Maps & Apple Maps) */
/* -------------------------------------------------------------------------- */
console.log("\n4. Google Maps & Apple Maps directions navigation:");

const eventWithAddressNote = {
  name: "Summerville Punk Flea Market",
  location: "Ladson, SC",
  zip: "29456",
  note: "9850 Highway 78, Ladson, SC 29456. Two-day punk flea market — come find our table."
};

eq(
  main.formatEventMapDestination(eventWithAddressNote),
  "9850 Highway 78, Ladson, SC 29456",
  "formatEventMapDestination extracts street address and zip from note"
);

const gMapsDir = main.generateGoogleMapsDirUrl(eventWithAddressNote);
eq(
  gMapsDir,
  "https://www.google.com/maps/dir/?api=1&destination=9850%20Highway%2078%2C%20Ladson%2C%20SC%2029456",
  "generateGoogleMapsDirUrl formats Google Maps directions API URL"
);

const appleMapsDir = main.generateAppleMapsDirUrl(eventWithAddressNote);
eq(
  appleMapsDir,
  "https://maps.apple.com/?daddr=9850%20Highway%2078%2C%20Ladson%2C%20SC%2029456",
  "generateAppleMapsDirUrl formats Apple Maps directions URL"
);

const eventWithoutStreet = {
  name: "Autumn Apothecary Faire",
  location: "Landrum, SC",
  zip: "29356",
  note: "Pop-up market table with handmade salves, soaks & soaps."
};
eq(
  main.formatEventMapDestination(eventWithoutStreet),
  "Autumn Apothecary Faire, Landrum, SC, 29356",
  "formatEventMapDestination combines name, location, and zip when no street address in note"
);

const eventWithCoords = {
  name: "Coords Market",
  coordinates: "35.1764,-82.1884"
};
eq(
  main.formatEventMapDestination(eventWithCoords),
  "35.1764,-82.1884",
  "formatEventMapDestination returns string coordinates directly"
);

const eventWithCoordObj = {
  name: "Coord Obj Market",
  coordinates: { lat: 35.1764, lng: -82.1884 }
};
eq(
  main.formatEventMapDestination(eventWithCoordObj),
  "35.1764,-82.1884",
  "formatEventMapDestination formats coordinate object"
);

const eventWithAddressVenue = {
  name: "Venue Market",
  venue: "Tryon International",
  address: "25 International Blvd",
  location: "Mill Spring, NC",
  zip: "28756"
};
eq(
  main.formatEventMapDestination(eventWithAddressVenue),
  "Tryon International, 25 International Blvd, Mill Spring, NC, 28756",
  "formatEventMapDestination builds destination from venue, address, location, and zip"
);

/* -------------------------------------------------------------------------- */
/* 5. Pickup Booth Deep-Linking Parameter Resolution */
/* -------------------------------------------------------------------------- */
console.log("\n5. Pickup booth deep-linking parameter parsing:");

// Match by ID
const matchById = main.parsePickupMarketParam("test-harbor-night-market", eventsData);
assert(matchById && matchById.event, "parsePickupMarketParam matches upcoming event by id");
eq(
  matchById.event.name,
  "Harbor Night Market",
  "parsePickupMarketParam returns correct matched event object"
);

// Match by Name
const matchByName = main.parsePickupMarketParam("Gothic Punk Night Market", eventsData);
assert(matchByName && matchByName.event, "parsePickupMarketParam matches upcoming event by name");
eq(
  matchByName.marketName,
  "Gothic Punk Night Market",
  "parsePickupMarketParam extracts market name"
);

// Match by Substring / Location
const matchBySub = main.parsePickupMarketParam("Ladson, SC", eventsData);
assert(
  matchBySub && matchBySub.event,
  "parsePickupMarketParam matches upcoming event by location substring"
);

// An unlisted market is ignored, not echoed back: the old fallback object
// let any slug (a past market, a typo, an invented name) tick the pickup box
// and promise free pickup the Worker would never honour.
eq(
  main.parsePickupMarketParam("Charleston Farmers Market", eventsData),
  null,
  "parsePickupMarketParam returns null for a market that is not upcoming"
);

/* -------------------------------------------------------------------------- */
/* 6. Event Card HTML Rendering */
/* -------------------------------------------------------------------------- */
console.log("\n6. Event card HTML rendering (eventCardHTML):");

/* The shipped file still has to have the shape the engine reads. Assert that
   much against the real data, then render from the synthetic market. */
assert(
  Array.isArray(shippedEventsData.upcoming) && Array.isArray(shippedEventsData.past),
  "events.json exposes upcoming and past arrays"
);
/* What the pages load, not the file the editor saves: "Event ID" is blank on a
   market the owner has just added, and the build fills it in. A past
   appearance's date is optional in the editor. */
const builtEvents = JSON.parse(
  fs
    .readFileSync(path.join(__dirname, "../assets/js/events-data.js"), "utf8")
    .split("window.YL_EVENTS = ")[1]
    .trim()
    .replace(/;$/, "")
);
builtEvents.upcoming.forEach(function (ev) {
  assert(!!ev.id && !!ev.date && !!ev.name, "every upcoming event has an id, date and name");
});
builtEvents.past.forEach(function (ev) {
  assert(!!ev.id && !!ev.name, "every past event has an id and name");
});

const sampleEvent = eventsData.upcoming[0];
const cardHtml = main.eventCardHTML(sampleEvent);

assert(
  cardHtml.includes('<article class="card event-card reveal"'),
  "Card has semantic article wrapper"
);
assert(
  cardHtml.includes('id="' + sampleEvent.id + '"'),
  "Card carries the event id so search results can deep-link to events.html#<id>"
);
const pastCardHtml = main.eventCardHTML(sampleEvent, { past: true });
assert(
  !pastCardHtml.includes("pickup_market=") &&
    !pastCardHtml.includes("calendar.google.com") &&
    !pastCardHtml.includes("event-map-link"),
  "A past event card offers no pickup, calendar or directions actions"
);
assert(cardHtml.includes(sampleEvent.name), "Card contains event name");
assert(
  cardHtml.includes(main.attrEsc(sampleEvent.dateLabel)),
  "Card contains formatted date label"
);
assert(cardHtml.includes("Google Maps"), "Card contains Google Maps directions link");
assert(cardHtml.includes("Apple Maps"), "Card contains Apple Maps directions link");
assert(
  cardHtml.includes(
    'aria-label="Get directions to ' + main.attrEsc(sampleEvent.name) + ' on Google Maps"'
  ),
  "Card contains accessible aria-label on Google Maps link"
);
assert(
  cardHtml.includes(
    'aria-label="Get directions to ' + main.attrEsc(sampleEvent.name) + ' on Apple Maps"'
  ),
  "Card contains accessible aria-label on Apple Maps link"
);
assert(
  cardHtml.includes("https://www.google.com/maps/dir/?api=1"),
  "Card contains Google Maps directions URL"
);
assert(
  cardHtml.includes("https://maps.apple.com/?daddr="),
  "Card contains Apple Maps directions URL"
);
assert(
  cardHtml.includes("Reserve / Pick Up at This Booth"),
  "Card contains Reserve / Pick Up at This Booth button"
);
assert(
  cardHtml.includes("shop.html?pickup_market=test-harbor-night-market#shop-catalog"),
  "Card contains deep link to shop.html with pickup_market and #shop-catalog anchor"
);
assert(cardHtml.includes("Add to Google Calendar"), "Card contains Add to Google Calendar button");
assert(cardHtml.includes("iCal / Apple Calendar (.ics)"), "Card contains iCal download button");
assert(
  cardHtml.includes('download="test-harbor-night-market.ics"'),
  "Card iCal link specifies download attribute"
);
assert(cardHtml.includes("data:text/calendar;charset=utf-8,"), "Card iCal link points to data URI");

/* -------------------------------------------------------------------------- */
/* 7. Audit fixes: Eastern "today", RFC 5545 folding, deterministic DTSTAMP,   */
/*    vetted event URL, encoded Google Calendar date range, no leaked timers.  */
/* -------------------------------------------------------------------------- */
console.log("\n7. Timezone, RFC 5545 folding and listener/timer lifetime:");

/* "today" must be the calendar date in Landrum, SC -- not in UTC. Comparing
   an events.json date against a UTC "today" moved that evening's market into
   Past Events from 8pm Eastern onwards. */
assert(typeof main.todayInEastern === "function", "todayInEastern is exported");
const easternToday = main.todayInEastern();
assert(/^\d{4}-\d{2}-\d{2}$/.test(easternToday), "todayInEastern returns an ISO calendar date");
const easternExpected = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
}).format(new Date());
eq(easternToday, easternExpected, "todayInEastern matches America/New_York, not UTC");
assert(
  mainSource.indexOf("new Date().toISOString().slice(0, 10)") === -1 ||
    mainSource.indexOf("function todayInEastern") !== -1,
  "no event comparison is left on a UTC today"
);
assert(
  mainSource.indexOf("var todayStr = todayInEastern();") !== -1,
  "the events page splits upcoming/past on the Eastern date"
);
assert(
  mainSource.indexOf("pickNextEvent(upcomingList, todayInEastern())") !== -1,
  "the countdown picks the next event on the Eastern date"
);

/* RFC 5545 3.1: no content line over 75 octets. */
assert(typeof main.foldIcsLine === "function", "foldIcsLine is exported");
eq(main.foldIcsLine("SHORT:line"), "SHORT:line", "foldIcsLine leaves a short line alone");
const longLine = "DESCRIPTION:" + "a".repeat(200);
const folded = main.foldIcsLine(longLine);
folded.split("\r\n").forEach((seg, i) => {
  assert(
    Buffer.byteLength(seg, "utf8") <= 75,
    `folded segment ${i} is at most 75 octets (got ${Buffer.byteLength(seg, "utf8")})`
  );
  if (i > 0) assert(seg.charAt(0) === " ", `continuation segment ${i} starts with a space`);
});
eq(folded.split("\r\n ").join(""), longLine, "unfolding a folded line reproduces it exactly");
// Multi-byte characters must be counted as octets and never split.
const emLine = "LOCATION:" + "—".repeat(60);
const emFolded = main.foldIcsLine(emLine);
emFolded.split("\r\n").forEach((seg) => {
  assert(
    Buffer.byteLength(seg, "utf8") <= 75,
    "an em-dash run is folded on octets, not characters"
  );
});
eq(emFolded.split("\r\n ").join(""), emLine, "multi-byte folding is lossless");

const longEvent = {
  id: "long-note-market",
  name: "Summerville Punk Flea Market",
  date: "2026-08-15",
  endDate: "2026-08-16",
  location: "Ladson, SC",
  note:
    "A very long note about the market that runs well past seventy-five octets so the " +
    "DESCRIPTION property has to be folded to stay inside RFC 5545's line length limit."
};
const longIcs = main.generateIcsContent(longEvent);
longIcs.split("\r\n").forEach((line) => {
  assert(
    Buffer.byteLength(line, "utf8") <= 75,
    `every generated ICS line is at most 75 octets (got ${Buffer.byteLength(line, "utf8")})`
  );
});
assert(longIcs.indexOf("\r\n ") !== -1, "a long DESCRIPTION is actually folded");

/* DTSTAMP was hardcoded to the day the feature shipped. */
assert(
  longIcs.indexOf("DTSTAMP:20260815T000000Z") !== -1,
  "DTSTAMP is derived from the event's own date"
);
assert(longIcs.indexOf("20260901T000000Z") === -1, "the hardcoded DTSTAMP is gone");
eq(main.generateIcsContent(longEvent), longIcs, "ICS generation stays deterministic across calls");

/* ev.url is CMS-editable and is handed to a calendar client. */
const hostileUrlEvent = {
  id: "hostile",
  name: "Hostile Market",
  date: "2026-08-15",
  location: "Ladson, SC",
  note: "Come see us.",
  url: "javascript:alert(1)"
};
const hostileIcs = main.generateIcsContent(hostileUrlEvent);
assert(
  hostileIcs.indexOf("javascript:") === -1,
  "a javascript: event URL never reaches the .ics DESCRIPTION"
);
const goodUrlEvent = Object.assign({}, hostileUrlEvent, {
  url: "https://example.com/market"
});
assert(
  main.generateIcsContent(goodUrlEvent).indexOf("https://example.com/market") !== -1,
  "a legitimate event URL still reaches the .ics DESCRIPTION"
);

/* The Google Calendar date range is a URL parameter and must be encoded. */
const encodedGcal = main.generateGoogleCalendarUrl(longEvent);
assert(
  encodedGcal.indexOf("dates=20260815%2F20260817") !== -1,
  "the Google Calendar dates parameter is percent-encoded"
);
assert(
  encodedGcal.indexOf("dates=20260815/20260817") === -1,
  "the raw slash is no longer emitted into the query string"
);

/* Timer and listener lifetime. */
assert(
  mainSource.indexOf("setInterval(update, 1000)") === -1,
  "the countdown no longer starts an unstoppable 1Hz interval"
);
assert(
  mainSource.indexOf("clearInterval(countdownIntervalId)") !== -1,
  "the countdown clears its interval once the ticker is gone"
);
assert(
  mainSource.indexOf("var pastEventsMqlBound = false;") !== -1 &&
    mainSource.indexOf("if (!pastEventsMqlBound) {") !== -1,
  "the past-events media-query listener is registered once"
);

/* -------------------------------------------------------------------------- */
/* 8. Event JSON-LD structured data (Growth: local discovery §3/§6)          */
/* -------------------------------------------------------------------------- */
console.log("\n8. Event JSON-LD structured data:");

const jsonLdEventWithTime = {
  id: "test-jsonld-time",
  name: "Test JSON-LD Market",
  date: "2026-10-17T09:00:00-04:00",
  location: "Landrum, SC",
  zip: "29356",
  note: "Pop-up market table with handmade salves, soaks & soaps."
};
const ldWithTime = main.buildEventJsonLd(jsonLdEventWithTime);
eq(ldWithTime["@context"], "https://schema.org", "buildEventJsonLd sets @context to schema.org");
eq(ldWithTime["@type"], "Event", "buildEventJsonLd sets @type to Event");
eq(
  ldWithTime.name,
  "Y'allternative Living at Test JSON-LD Market",
  "buildEventJsonLd names the event 'Y'allternative Living at <event name>'"
);
eq(
  ldWithTime.startDate,
  "2026-10-17T09:00:00-04:00",
  "buildEventJsonLd derives the correct EDT (-04:00) offset for an October date"
);
eq(
  ldWithTime.eventStatus,
  "https://schema.org/EventScheduled",
  "buildEventJsonLd sets eventStatus to EventScheduled"
);
eq(
  ldWithTime.eventAttendanceMode,
  "https://schema.org/OfflineEventAttendanceMode",
  "buildEventJsonLd sets eventAttendanceMode to OfflineEventAttendanceMode"
);
assert(
  !("organizer" in ldWithTime),
  "buildEventJsonLd never sets organizer -- this shop is a vendor, not the host"
);
assert(
  !("offers" in ldWithTime),
  "buildEventJsonLd never sets offers -- there is no ticket to buy"
);
assert(
  !("endDate" in ldWithTime),
  "buildEventJsonLd omits endDate for a single-day event with no ev.endDate"
);
/* A workshop is the shop's own ticketed night (red team, 2026-10-08): its own
   name, the shop as organizer, and an offer while tickets are on sale. */
const ldWorkshop = main.buildEventJsonLd({
  id: "potions-night-2099-11-06",
  kind: "workshop",
  ticketId: "ticket-potions-night-2099-11-06",
  name: "Potions Night",
  date: "2099-11-06",
  location: "Landrum, SC",
  price: 60
});
eq(ldWorkshop.name, "Potions Night", "a workshop's Event JSON-LD is named as itself");
eq(
  ldWorkshop.organizer,
  {
    "@type": "Organization",
    name: "Y'allternative Living",
    url: "https://yallternativeliving.com"
  },
  "a workshop's Event JSON-LD names this shop as organizer"
);
eq(
  ldWorkshop.offers,
  {
    "@type": "Offer",
    price: "60.00",
    priceCurrency: "USD",
    url: "https://yallternativeliving.com/events.html#potions-night-2099-11-06"
  },
  "a workshop selling on the site offers its ticket, linking to its card"
);
assert(
  !(
    "offers" in
    main.buildEventJsonLd({ kind: "workshop", name: "Soon", date: "2099-11-06", price: 60 })
  ),
  "a workshop with no ticket on sale (no ticketId, no link) has no offer"
);
eq(
  main.buildEventJsonLd({
    kind: "workshop",
    name: "Square Night",
    date: "2099-11-06",
    price: 45,
    ticketUrl: "https://square.link/u/x"
  }).offers.url,
  "https://square.link/u/x",
  "a workshop sold elsewhere offers its outside https link"
);
assert(
  !(
    "offers" in
    main.buildEventJsonLd({
      kind: "workshop",
      name: "Bad Link",
      date: "2099-11-06",
      price: 45,
      ticketUrl: "javascript:alert(1)"
    })
  ),
  "a non-https outside link is never offered"
);
eq(
  ldWithTime.location,
  {
    "@type": "Place",
    address: {
      "@type": "PostalAddress",
      addressCountry: "US",
      addressLocality: "Landrum",
      addressRegion: "SC",
      postalCode: "29356"
    }
  },
  "buildEventJsonLd builds a Place/PostalAddress from location + zip, no street (note doesn't start with one)"
);
eq(
  ldWithTime.description,
  "Pop-up market table with handmade salves, soaks & soaps.",
  "buildEventJsonLd populates description from ev.note"
);
eq(
  ldWithTime.image,
  "https://yallternativeliving.com/assets/img/og-image.jpg",
  "buildEventJsonLd defaults image to the canonical brand share image"
);
eq(
  ldWithTime.performer,
  {
    "@type": "PerformingGroup",
    name: "Y'allternative Living",
    url: "https://yallternativeliving.com"
  },
  "buildEventJsonLd sets performer to Y'allternative Living"
);
eq(
  main.buildEventJsonLd({
    name: "Venue Named Market",
    date: "2026-10-17",
    location: "Landrum, SC",
    venue: "Landrum Depot",
    image: "assets/img/logo.png"
  }).location.name,
  "Landrum Depot",
  "buildEventJsonLd populates location.name when ev.venue is provided"
);
eq(
  main.buildEventJsonLd({
    name: "Venue Named Market",
    date: "2026-10-17",
    location: "Landrum, SC",
    venue: "Landrum Depot",
    image: "assets/img/logo.png"
  }).image,
  "https://yallternativeliving.com/assets/img/logo.png",
  "buildEventJsonLd resolves relative ev.image paths to absolute https URLs"
);

// A December date must resolve to EST (-05:00), not EDT.
const wintertimeEvent = {
  id: "test-jsonld-winter",
  name: "Winter Market",
  date: "2026-12-05T10:00:00-05:00",
  location: "Landrum, SC"
};
eq(
  main.buildEventJsonLd(wintertimeEvent).startDate,
  "2026-12-05T10:00:00-05:00",
  "buildEventJsonLd derives the correct EST (-05:00) offset for a December date, DST-aware"
);

// Multi-day event: endDate only included when ev.endDate is actually set,
// and a street address is included when the note genuinely starts with one.
const jsonLdMultiDay = {
  id: "test-jsonld-multiday",
  name: "Test Two-Day Market",
  date: "2026-08-15",
  endDate: "2026-08-16",
  location: "Ladson, SC",
  zip: "29456",
  note: "9850 Highway 78, Ladson, SC 29456. Two-day punk flea market."
};
const ldMultiDay = main.buildEventJsonLd(jsonLdMultiDay);
eq(
  ldMultiDay.startDate,
  "2026-08-15",
  "buildEventJsonLd emits a bare YYYY-MM-DD startDate when the source date carries no time"
);
eq(
  ldMultiDay.endDate,
  "2026-08-16",
  "buildEventJsonLd includes endDate for a genuine multi-day event (ev.endDate set)"
);
eq(
  ldMultiDay.location.address.streetAddress,
  "9850 Highway 78",
  "buildEventJsonLd includes streetAddress when the note actually starts with one"
);

// A venue-name-first note (doesn't start with a street address) yields no
// streetAddress at all -- never a guessed one.
const jsonLdVenueFirst = {
  id: "test-jsonld-venue",
  name: "Venue First Market",
  date: "2026-09-01",
  location: "Charlotte, NC",
  zip: "28206",
  note: "NoDa Brewing Company, 150 W 32nd St, Charlotte, NC 28206."
};
assert(
  !("streetAddress" in main.buildEventJsonLd(jsonLdVenueFirst).location.address),
  "buildEventJsonLd omits streetAddress when the note starts with a venue name, not a street address"
);

// buildEventJsonLd / buildEventsJsonLd guard against unusable input.
eq(main.buildEventJsonLd(null), null, "buildEventJsonLd returns null for a null event");
eq(
  main.buildEventJsonLd({ date: "2026-08-15" }),
  null,
  "buildEventJsonLd returns null for an event with no name"
);
eq(
  main.buildEventJsonLd({ name: "No Date Market" }),
  null,
  "buildEventJsonLd returns null for an event with no parseable date"
);

const mixedEvents = [
  jsonLdEventWithTime,
  { name: "Bad Event", date: "not-a-date" },
  jsonLdMultiDay
];
const builtLdArray = main.buildEventsJsonLd(mixedEvents);
eq(builtLdArray.length, 2, "buildEventsJsonLd filters out events it can't build valid JSON-LD for");
eq(
  builtLdArray.map((ld) => ld.name),
  ["Y'allternative Living at Test JSON-LD Market", "Y'allternative Living at Test Two-Day Market"],
  "buildEventsJsonLd preserves order and keeps only the buildable events"
);
eq(main.buildEventsJsonLd([]), [], "buildEventsJsonLd returns an empty array for no events");
eq(main.buildEventsJsonLd(null), [], "buildEventsJsonLd guards a non-array input");

/* -------------------------------------------------------------------------- */
/* 9. Organizer invite line + event-specific market-date email capture       */
/* -------------------------------------------------------------------------- */
console.log("\n9. Organizer invite + market-date email capture:");

const inviteHtml = main.eventInviteOrganizerHTML();
assert(
  inviteHtml.indexOf('href="mailto:events@yallternativeliving.com') !== -1,
  "eventInviteOrganizerHTML links to the shop's real inbox"
);
assert(
  inviteHtml.toLowerCase().indexOf("invite") !== -1,
  "eventInviteOrganizerHTML actually invites organizers to reach out"
);

/* The form no longer posts to Kit. It posts to this site's own Worker, which
   stores the address and sends the day-before reminder itself -- the Kit
   version depended on somebody remembering to write a broadcast the night
   before every market, and the whole point of the change is that nobody has
   to. These assertions are the pins that used to hold the Kit action. */
const captureHtml = main.eventEmailCaptureHTML();
assert(
  captureHtml.indexOf('action="/api/market-alerts"') !== -1,
  "eventEmailCaptureHTML posts to the shop's own Worker route, not to Kit"
);
assert(
  captureHtml.indexOf("kit.com") === -1 && captureHtml.indexOf("fields[interest]") === -1,
  "eventEmailCaptureHTML carries no Kit action and no Kit-specific hidden field any more"
);
assert(
  captureHtml.indexOf('method="post"') !== -1,
  "eventEmailCaptureHTML stays a plain HTML POST, so it works with JavaScript off"
);
assert(
  captureHtml.indexOf('name="email"') !== -1,
  "eventEmailCaptureHTML posts the field name the Worker route reads"
);
assert(
  captureHtml.indexOf('name="website_hp"') !== -1,
  "eventEmailCaptureHTML uses the shared website_hp honeypot name the Worker checks"
);
assert(
  captureHtml.indexOf('class="form-hp"') !== -1,
  "eventEmailCaptureHTML carries the shared honeypot field"
);
assert(
  captureHtml.indexOf(main.MARKET_ALERT_CONSENT) !== -1,
  "eventEmailCaptureHTML shows the consent sentence the Worker stores on the row"
);
assert(
  /unsubscribe/i.test(main.MARKET_ALERT_CONSENT) && /day before/i.test(main.MARKET_ALERT_CONSENT),
  "…and that sentence says both what arrives (one email the day before) and how to stop it"
);
assert(
  captureHtml.indexOf('id="eventsMarketAlertTitle"') !== -1,
  "eventEmailCaptureHTML keeps the heading id the Worker's 303 redirect targets"
);
assert(
  captureHtml.indexOf('id="eventsMarketAlertStatus"') !== -1,
  "eventEmailCaptureHTML carries the live region the JS path writes its result into"
);

/* It renders unconditionally now: there is no external form action that can be
   missing, so an absent site config is no longer a reason to show nothing. */
assert(
  main.eventEmailCaptureHTML({}) === captureHtml &&
    main.eventEmailCaptureHTML(null) === captureHtml,
  "eventEmailCaptureHTML no longer depends on site config -- the route is always there"
);

/* -------------------------------------------------------------------------- */
/* 10. Past Events carousel accessibility (WCAG 2.2 SC 2.2.2 / 2.4.3 / 4.1.2) */
/* -------------------------------------------------------------------------- */
console.log("\n10. Past Events carousel accessibility:");

assert(
  mainSource.indexOf('class="carousel-pause"') !== -1 &&
    mainSource.indexOf('aria-pressed="false"') !== -1 &&
    mainSource.indexOf('aria-label="Pause slide rotation"') !== -1,
  "renderPastEventsCarousel emits a pause toggle button with initial aria-pressed and aria-label"
);
assert(
  mainSource.indexOf('<button type="button" class="carousel-arrow carousel-prev"') !== -1 &&
    mainSource.indexOf('<button type="button" class="carousel-arrow carousel-next"') !== -1 &&
    mainSource.indexOf('<button type="button" class="carousel-dot') !== -1,
  "carousel controls declare explicit type='button'"
);
assert(
  mainSource.indexOf('aria-current="true"') !== -1 &&
    mainSource.indexOf("(prefers-reduced-motion: reduce)") !== -1,
  "carousel markup sets initial aria-current='true' and checks prefers-reduced-motion"
);
assert(
  mainSource.indexOf(
    '<div class="carousel-status sr-only" aria-live="polite" aria-atomic="true"></div>'
  ) !== -1,
  "renderPastEventsCarousel emits a visually hidden polite live region (.carousel-status)"
);
assert(
  mainSource.indexOf(
    '<button type="button" class="btn btn-outline btn-sm" id="toggleAllPastEvents" data-i18n-tpl="tpl.allPastPopups"'
  ) !== -1 &&
    mainSource.indexOf(
      '<button type="button" class="btn btn-outline btn-sm" id="toggleAllPastEvents">Show Carousel</button>'
    ) !== -1,
  "both #toggleAllPastEvents buttons declare explicit type='button'"
);

// Regression tests: every dynamically rendered event/workshop control emits a
// valid data-i18n-vars="..." JSON attribute that assets/js/translator.js
// parses and substitutes in Spanish (es).
{
  function decodeHtmlEntities(str) {
    return String(str)
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  }

  function parseElementTagFromHtml(html, attrMatcher) {
    const tagRe = /<([a-zA-Z0-9-]+)\b([^>]*)>/g;
    let match;
    while ((match = tagRe.exec(html)) !== null) {
      const tagName = match[1];
      const attrSrc = match[2];
      if (!attrMatcher.test(attrSrc)) continue;
      const node = createMockElement(tagName);
      node.nodeType = 1;
      node.childNodes = [];
      const attrRe = /([a-zA-Z0-9:-]+)="([^"]*)"/g;
      let am;
      while ((am = attrRe.exec(attrSrc)) !== null) {
        node.setAttribute(am[1], decodeHtmlEntities(am[2]));
      }
      const closeIdx = html.indexOf("</" + tagName + ">", match.index + match[0].length);
      if (closeIdx !== -1) {
        node.textContent = decodeHtmlEntities(
          html.slice(match.index + match[0].length, closeIdx).replace(/<[^>]*>/g, "")
        );
      }
      return node;
    }
    return null;
  }

  require("../assets/js/locales/en.js");
  require("../assets/js/locales/es.js");
  const translator = require("../assets/js/translator.js");

  // 1. Past-events carousel dots (tpl.goToSlide) & #toggleAllPastEvents (tpl.allPastPopups)
  const pastSamples = [1, 2, 3, 4].map((n) => ({
    id: "i18n-past-" + n,
    date: "2026-0" + n + "-01",
    dateLabel: "Date " + n,
    name: "Past Market " + n,
    type: "Pop-Up Market",
    location: "Greenville, SC"
  }));
  const appendedContainers = [];
  const pastContainer = createMockElement("div");
  pastContainer.appendChild = (child) => {
    appendedContainers.push(child);
    return child;
  };
  main.renderPastEventsCarousel(pastContainer, pastSamples);

  const dotEl = parseElementTagFromHtml(
    pastContainer.innerHTML,
    /data-i18n-tpl-aria-label="tpl\.goToSlide"/
  );
  assert(Boolean(dotEl), "carousel dot renders with data-i18n-tpl-aria-label='tpl.goToSlide'");
  assert(
    dotEl && dotEl.hasAttribute("data-i18n-vars"),
    "carousel dot emits a data-i18n-vars attribute"
  );
  eq(
    dotEl ? JSON.parse(dotEl.getAttribute("data-i18n-vars")) : null,
    { n: 1 },
    "carousel dot data-i18n-vars parses to { n: 1 }"
  );
  translator.translateNode(dotEl, "es");
  eq(
    dotEl.getAttribute("aria-label"),
    "Ir a la diapositiva 1",
    "translator.js substitutes {n} in Spanish for carousel dot aria-label"
  );

  const toggleHtml = appendedContainers.map((c) => c.innerHTML).join("");
  const toggleEl = parseElementTagFromHtml(toggleHtml, /id="toggleAllPastEvents"/);
  assert(Boolean(toggleEl), "#toggleAllPastEvents renders in past-events footer");
  assert(
    toggleEl && toggleEl.hasAttribute("data-i18n-vars"),
    "#toggleAllPastEvents emits a data-i18n-vars attribute"
  );
  eq(
    toggleEl ? JSON.parse(toggleEl.getAttribute("data-i18n-vars")) : null,
    { count: 4 },
    "#toggleAllPastEvents data-i18n-vars parses to { count: 4 }"
  );
  translator.translateNode(toggleEl, "es");
  eq(
    toggleEl.textContent,
    "Ver todos los mercados anteriores (4)",
    "translator.js substitutes {count} in Spanish for #toggleAllPastEvents"
  );

  // 2. On-site workshop ticket button (tpl.buyTickets)
  const onsiteWorkshopHtml = main.eventCardHTML({
    id: "i18n-onsite-workshop",
    kind: "workshop",
    date: "2099-10-18",
    dateLabel: "October 18, 2099",
    name: "Herbcraft & Potions",
    type: "Workshop",
    location: "Landrum, SC",
    ticketId: "ws-herbcraft",
    price: 45,
    spots: 12
  });
  const buyTicketsEl = parseElementTagFromHtml(
    onsiteWorkshopHtml,
    /data-i18n-tpl="tpl\.buyTickets"/
  );
  assert(Boolean(buyTicketsEl), "on-site workshop emits data-i18n-tpl='tpl.buyTickets'");
  assert(
    buyTicketsEl && buyTicketsEl.hasAttribute("data-i18n-vars"),
    "on-site workshop ticket button emits a data-i18n-vars attribute"
  );
  eq(
    buyTicketsEl ? JSON.parse(buyTicketsEl.getAttribute("data-i18n-vars")) : null,
    { price: "$45" },
    "on-site workshop data-i18n-vars parses to { price: '$45' }"
  );
  translator.translateNode(buyTicketsEl, "es");
  eq(
    buyTicketsEl.textContent,
    "Comprar boletos — $45",
    "translator.js substitutes {price} in Spanish for tpl.buyTickets"
  );

  // 3. External workshop ticket button (tpl.getTickets)
  const externalWorkshopHtml = main.eventCardHTML({
    id: "i18n-external-workshop",
    kind: "workshop",
    date: "2099-11-08",
    dateLabel: "November 8, 2099",
    name: "Tincture Making 101",
    type: "Workshop",
    location: "Greenville, SC",
    ticketUrl: "https://example.com/tickets",
    price: 35
  });
  const getTicketsEl = parseElementTagFromHtml(
    externalWorkshopHtml,
    /data-i18n-tpl="tpl\.getTickets"/
  );
  assert(Boolean(getTicketsEl), "external workshop emits data-i18n-tpl='tpl.getTickets'");
  assert(
    getTicketsEl && getTicketsEl.hasAttribute("data-i18n-vars"),
    "external workshop ticket span emits a data-i18n-vars attribute"
  );
  eq(
    getTicketsEl ? JSON.parse(getTicketsEl.getAttribute("data-i18n-vars")) : null,
    { price: "$35" },
    "external workshop data-i18n-vars parses to { price: '$35' }"
  );
  translator.translateNode(getTicketsEl, "es");
  eq(
    getTicketsEl.textContent,
    "Conseguir boletos — $35",
    "translator.js substitutes {price} in Spanish for tpl.getTickets"
  );

  // 4. Google Maps & Apple Maps direction links (tpl.directionsGoogle, tpl.directionsApple)
  const mapEventHtml = main.eventCardHTML({
    id: "i18n-map-event",
    date: "2099-09-20",
    dateLabel: "September 20, 2099",
    name: "Y'all's Night Market",
    type: "Night Market",
    location: "Spartanburg, SC"
  });
  const googleMapsEl = parseElementTagFromHtml(
    mapEventHtml,
    /data-i18n-tpl-aria-label="tpl\.directionsGoogle"/
  );
  assert(
    Boolean(googleMapsEl),
    "map directions emit data-i18n-tpl-aria-label='tpl.directionsGoogle'"
  );
  assert(
    googleMapsEl && googleMapsEl.hasAttribute("data-i18n-vars"),
    "Google Maps link emits a data-i18n-vars attribute"
  );
  eq(
    googleMapsEl ? JSON.parse(googleMapsEl.getAttribute("data-i18n-vars")) : null,
    { event: "Y'all's Night Market" },
    "Google Maps data-i18n-vars parses to { event: \"Y'all's Night Market\" }"
  );
  translator.translateNode(googleMapsEl, "es");
  eq(
    googleMapsEl.getAttribute("aria-label"),
    "Cómo llegar a Y'all's Night Market con Google Maps",
    "translator.js substitutes {event} in Spanish for tpl.directionsGoogle"
  );

  const appleMapsEl = parseElementTagFromHtml(
    mapEventHtml,
    /data-i18n-tpl-aria-label="tpl\.directionsApple"/
  );
  assert(
    Boolean(appleMapsEl),
    "map directions emit data-i18n-tpl-aria-label='tpl.directionsApple'"
  );
  assert(
    appleMapsEl && appleMapsEl.hasAttribute("data-i18n-vars"),
    "Apple Maps link emits a data-i18n-vars attribute"
  );
  eq(
    appleMapsEl ? JSON.parse(appleMapsEl.getAttribute("data-i18n-vars")) : null,
    { event: "Y'all's Night Market" },
    "Apple Maps data-i18n-vars parses to { event: \"Y'all's Night Market\" }"
  );
  translator.translateNode(appleMapsEl, "es");
  eq(
    appleMapsEl.getAttribute("aria-label"),
    "Cómo llegar a Y'all's Night Market con Apple Maps",
    "translator.js substitutes {event} in Spanish for tpl.directionsApple"
  );
}

const eventsHtmlSource = fs.readFileSync(path.join(__dirname, "..", "events.html"), "utf8");
assert(
  eventsHtmlSource.indexOf('<h2 id="recentAppearancesHeading">') !== -1 &&
    eventsHtmlSource.indexOf(
      '<div id="pastEvents" class="events-carousel" role="region" aria-labelledby="recentAppearancesHeading">'
    ) !== -1,
  "events.html defines #recentAppearancesHeading and labels #pastEvents as a region"
);
assert(
  eventsHtmlSource.indexOf('role="group" aria-roledescription="slide" aria-label="1 of 3"') !==
    -1 &&
    eventsHtmlSource.indexOf(
      '<div class="carousel-status sr-only" aria-live="polite" aria-atomic="true"></div>'
    ) !== -1,
  "events.html prerendered past events include slide ARIA attributes and polite live region"
);

function createInteractiveMockEl(tagName) {
  const el = createMockElement(tagName);
  const listeners = new Map();
  el.focusCalls = 0;
  el.focusArgs = [];
  el.focus = (...args) => {
    el.focusCalls++;
    el.focusArgs.push(args[0]);
  };
  el.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(fn);
  };
  el.dispatch = (type, eventObj) => {
    (listeners.get(type) || []).forEach((fn) => fn.call(el, eventObj || {}));
  };
  el.classList.toggle = function (name, force) {
    if (force === undefined) {
      if (this._list.has(name)) this._list.delete(name);
      else this._list.add(name);
    } else if (force) {
      this._list.add(name);
    } else {
      this._list.delete(name);
    }
  };
  return el;
}

function buildCarouselFixture() {
  const container = createInteractiveMockEl("div");
  const inner = createInteractiveMockEl("div");
  const titles = ["Christmas Market", "Merry Little Market", "Yuletide Gathering"];
  const cards = titles.map((title) => {
    const card = createInteractiveMockEl("article");
    const heading = createInteractiveMockEl("h3");
    heading.textContent = title;
    card.querySelector = (sel) => (sel === "h3" ? heading : null);
    return card;
  });
  const dots = [0, 1, 2].map((i) => {
    const dot = createInteractiveMockEl("button");
    dot.setAttribute("data-index", String(i));
    if (i === 0) dot.setAttribute("aria-current", "true");
    return dot;
  });
  const prevBtn = createInteractiveMockEl("button");
  const nextBtn = createInteractiveMockEl("button");
  const pauseBtn = createInteractiveMockEl("button");
  const statusEl = createInteractiveMockEl("div");
  pauseBtn.setAttribute("aria-pressed", "false");
  pauseBtn.setAttribute("aria-label", "Pause slide rotation");

  container.querySelector = (sel) => {
    if (sel === ".events-carousel-inner") return inner;
    if (sel === ".carousel-prev") return prevBtn;
    if (sel === ".carousel-next") return nextBtn;
    if (sel === ".carousel-pause") return pauseBtn;
    if (sel === ".carousel-status") return statusEl;
    return null;
  };
  container.querySelectorAll = (sel) => {
    if (sel === ".event-card") return cards;
    if (sel === ".carousel-dot") return dots;
    return [];
  };
  return { container, inner, cards, dots, prevBtn, nextBtn, pauseBtn, statusEl };
}

{
  const origMatchMedia = mockWindow.matchMedia;
  const origSetInterval = global.setInterval;
  const origClearInterval = global.clearInterval;
  let activeIntervals = 0;
  let nextTimerId = 1;
  let lastIntervalCallback = null;
  global.setInterval = (cb) => {
    activeIntervals++;
    lastIntervalCallback = cb;
    return nextTimerId++;
  };
  global.clearInterval = () => {
    if (activeIntervals > 0) activeIntervals--;
  };

  try {
    // Case A: Mobile viewport without reduced motion
    main._resetState();
    let mobileMatches = true;
    let reducedMotionMatches = false;
    const mqlListeners = [];
    mockWindow.matchMedia = (q) => {
      if (q.indexOf("prefers-reduced-motion") !== -1) {
        return { matches: reducedMotionMatches, addEventListener: () => {} };
      }
      return {
        get matches() {
          return mobileMatches;
        },
        addEventListener: (_ev, fn) => mqlListeners.push(fn)
      };
    };

    const fx = buildCarouselFixture();
    main.setupPastEventsRotation(fx.container);

    eq(
      fx.container.getAttribute("aria-roledescription"),
      "carousel",
      "mobile mode sets aria-roledescription='carousel' on #pastEvents"
    );
    eq(fx.cards[0].getAttribute("role"), "group", "slide 0 gets role='group' in mobile mode");
    eq(
      fx.cards[0].getAttribute("aria-roledescription"),
      "slide",
      "slide 0 gets aria-roledescription='slide' in mobile mode"
    );
    eq(fx.cards[0].getAttribute("aria-label"), "1 of 3", "slide 0 gets aria-label='1 of 3'");
    eq(fx.cards[2].getAttribute("aria-label"), "3 of 3", "slide 2 gets aria-label='3 of 3'");
    eq(fx.statusEl.textContent, "", "live region starts empty on initial mobile enter");
    eq(fx.cards[0].hasAttribute("inert"), false, "active slide 0 is not inert in mobile mode");
    eq(
      fx.cards[0].getAttribute("aria-hidden"),
      null,
      "active slide 0 has no aria-hidden in mobile mode"
    );
    eq(fx.cards[1].hasAttribute("inert"), true, "off-screen slide 1 is inert in mobile mode");
    eq(
      fx.cards[1].getAttribute("aria-hidden"),
      "true",
      "off-screen slide 1 has aria-hidden='true' in mobile mode"
    );
    eq(fx.cards[2].hasAttribute("inert"), true, "off-screen slide 2 is inert in mobile mode");
    eq(fx.dots[0].getAttribute("aria-current"), "true", "dot 0 has aria-current='true' initially");
    eq(fx.dots[1].getAttribute("aria-current"), null, "inactive dot 1 omits aria-current");
    eq(fx.pauseBtn.getAttribute("aria-pressed"), "false", "pause button starts unpressed");
    eq(activeIntervals, 1, "autoplay starts on mobile when reduced motion is off");

    // Automatic timer tick advances slide silently without announcing in live region
    lastIntervalCallback();
    eq(fx.cards[1].hasAttribute("inert"), false, "autoplay tick advances to slide 1");
    eq(
      fx.statusEl.textContent,
      "",
      "autoplay tick keeps .carousel-status silent so screen readers are not interrupted"
    );

    // Return to slide 0 via prev button -> announces politely
    fx.prevBtn.dispatch("click");
    eq(
      fx.statusEl.textContent,
      "Slide 1 of 3: Christmas Market",
      "manual prev click announces active slide number and title in .carousel-status"
    );

    // Toggle pause -> stops autoplay and updates ARIA state
    fx.pauseBtn.dispatch("click");
    eq(fx.pauseBtn.getAttribute("aria-pressed"), "true", "clicking pause sets aria-pressed='true'");
    eq(
      fx.pauseBtn.getAttribute("aria-label"),
      "Resume slide rotation",
      "clicking pause updates aria-label to Resume slide rotation"
    );
    eq(activeIntervals, 0, "clicking pause stops the autoplay interval");

    // Manual navigation while userPaused keeps autoplay stopped, syncs inert + aria-current, and announces
    fx.nextBtn.dispatch("click");
    eq(activeIntervals, 0, "clicking next while userPaused does not restart autoplay");
    eq(fx.cards[0].hasAttribute("inert"), true, "slide 0 becomes inert after advancing to slide 1");
    eq(
      fx.cards[0].getAttribute("aria-hidden"),
      "true",
      "slide 0 gets aria-hidden='true' after advancing"
    );
    eq(fx.cards[1].hasAttribute("inert"), false, "slide 1 is no longer inert when active");
    eq(fx.cards[1].getAttribute("aria-hidden"), null, "slide 1 has no aria-hidden when active");
    eq(fx.dots[0].getAttribute("aria-current"), null, "dot 0 loses aria-current when inactive");
    eq(
      fx.dots[1].getAttribute("aria-current"),
      "true",
      "dot 1 gains aria-current='true' when active"
    );
    eq(
      fx.statusEl.textContent,
      "Slide 2 of 3: Merry Little Market",
      "manual next click announces active slide in .carousel-status"
    );

    // Dot click while userPaused also keeps autoplay stopped and announces
    fx.dots[2].dispatch("click");
    eq(activeIntervals, 0, "clicking a dot while userPaused does not restart autoplay");
    eq(fx.cards[2].hasAttribute("inert"), false, "slide 2 is active after clicking dot 2");
    eq(fx.dots[2].getAttribute("aria-current"), "true", "dot 2 has aria-current='true'");
    eq(
      fx.statusEl.textContent,
      "Slide 3 of 3: Yuletide Gathering",
      "manual dot click announces active slide in .carousel-status"
    );

    // Leaving mobile mode strips carousel/slide ARIA attributes, inert, aria-hidden, and live status
    mobileMatches = false;
    mqlListeners.forEach((fn) => fn());
    eq(
      fx.container.getAttribute("aria-roledescription"),
      null,
      "exiting mobile mode removes aria-roledescription from #pastEvents"
    );
    eq(fx.statusEl.textContent, "", "exiting mobile mode clears .carousel-status");
    assert(
      fx.cards.every(
        (c) =>
          !c.hasAttribute("inert") &&
          c.getAttribute("aria-hidden") === null &&
          c.getAttribute("role") === null &&
          c.getAttribute("aria-roledescription") === null &&
          c.getAttribute("aria-label") === null
      ),
      "exiting mobile mode strips inert, aria-hidden, and slide ARIA attributes from all event cards"
    );

    // Case B: prefers-reduced-motion: reduce starts paused
    main._resetState();
    mobileMatches = true;
    reducedMotionMatches = true;
    const fxReduced = buildCarouselFixture();
    main.setupPastEventsRotation(fxReduced.container);
    eq(
      fxReduced.pauseBtn.getAttribute("aria-pressed"),
      "true",
      "prefers-reduced-motion starts pause button with aria-pressed='true'"
    );
    eq(
      fxReduced.pauseBtn.getAttribute("aria-label"),
      "Resume slide rotation",
      "prefers-reduced-motion sets aria-label to Resume slide rotation"
    );
    eq(activeIntervals, 0, "prefers-reduced-motion does not start autoplay");
    eq(
      fxReduced.cards[1].hasAttribute("inert"),
      true,
      "prefers-reduced-motion still marks off-screen slides inert in mobile mode"
    );

    // Case C: #toggleAllPastEvents focus retention across both toggle directions
    main._resetState();
    mobileMatches = true;
    reducedMotionMatches = false;
    activeIntervals = 0;

    const origCreateElement = mockDocument.createElement;
    const toggleButtons = [];
    let currentPastEl = null;

    function makePastElHarness() {
      const el = createInteractiveMockEl("div");
      const cards = [0, 1, 2].map(() => createInteractiveMockEl("article"));
      const inner = createInteractiveMockEl("div");
      const statusEl = createInteractiveMockEl("div");
      el._toggleBtn = null;
      el._gridEl = null;
      el.appendChild = (child) => {
        if (child._toggleBtn) el._toggleBtn = child._toggleBtn;
        return child;
      };
      el.querySelector = (sel) => {
        if (sel === "#toggleAllPastEvents") {
          if (el.innerHTML.indexOf("Show Carousel") !== -1) {
            const btn = createInteractiveMockEl("button");
            btn._label = "Show Carousel";
            el._toggleBtn = btn;
            toggleButtons.push(btn);
            return btn;
          }
          return el._toggleBtn;
        }
        if (sel === ".grid.grid-3") {
          if (el.innerHTML.indexOf('class="grid grid-3"') !== -1) {
            const grid = createInteractiveMockEl("div");
            el._gridEl = grid;
            return grid;
          }
          return null;
        }
        if (sel === ".events-carousel-inner") {
          return el.innerHTML.indexOf("events-carousel-inner") !== -1 ? inner : null;
        }
        if (sel === ".carousel-status") return statusEl;
        return null;
      };
      el.querySelectorAll = (sel) => {
        if (sel === ".event-card") return cards;
        return [];
      };
      return el;
    }

    mockDocument.createElement = (tag) => {
      const node = createInteractiveMockEl(tag);
      node.querySelector = (sel) => {
        if (sel === "#toggleAllPastEvents") {
          const btn = createInteractiveMockEl("button");
          btn._label = "See All Past Pop-ups";
          node._toggleBtn = btn;
          if (currentPastEl) currentPastEl._toggleBtn = btn;
          toggleButtons.push(btn);
          return btn;
        }
        return null;
      };
      return node;
    };

    try {
      const samplePast = [1, 2, 3, 4].map((n) => ({
        id: "past-" + n,
        date: "2026-0" + n + "-01",
        dateLabel: "Date " + n,
        name: "Past Event " + n,
        type: "Pop-Up Market",
        location: "Greenville, SC"
      }));

      // Initial render: must NOT steal focus on page load
      currentPastEl = makePastElHarness();
      main.renderPastEventsCarousel(currentPastEl, samplePast);
      const initialToggleBtn = toggleButtons[toggleButtons.length - 1];
      eq(
        currentPastEl.classList.contains("events-carousel"),
        true,
        "initial renderPastEventsCarousel ensures events-carousel class is present"
      );
      eq(
        initialToggleBtn.focusCalls,
        0,
        "initial renderPastEventsCarousel does not call focus() on #toggleAllPastEvents"
      );
      eq(
        currentPastEl.getAttribute("aria-roledescription"),
        "carousel",
        "initial mobile render sets aria-roledescription='carousel'"
      );
      eq(activeIntervals, 1, "initial mobile render starts autoplay");

      // Toggle to full grid: stops autoplay, removes events-carousel & aria-roledescription, focuses grid with preventScroll
      initialToggleBtn.dispatch("click");
      eq(activeIntervals, 0, "toggling to full grid stops active autoplay");
      eq(
        currentPastEl.classList.contains("events-carousel"),
        false,
        "toggling to full grid removes events-carousel class from #pastEvents"
      );
      eq(
        currentPastEl.getAttribute("aria-roledescription"),
        null,
        "toggling to full grid removes aria-roledescription from #pastEvents"
      );
      assert(
        currentPastEl.innerHTML.indexOf('<div class="grid grid-3" tabindex="-1">') !== -1,
        "toggling to full grid renders .grid.grid-3 container with tabindex='-1'"
      );
      assert(
        currentPastEl.innerHTML.indexOf('class="card event-card reveal"') === -1,
        "toggling to full grid renders expanded cards with noReveal: true"
      );
      const showCarouselBtn = toggleButtons[toggleButtons.length - 1];
      eq(
        showCarouselBtn._label,
        "Show Carousel",
        "toggling to full grid creates replacement Show Carousel button"
      );
      eq(
        showCarouselBtn.focusCalls,
        0,
        "toggling to full grid does not call focus() on Show Carousel button"
      );
      assert(
        Boolean(currentPastEl._gridEl),
        "toggling to full grid queries .grid.grid-3 container"
      );
      eq(
        currentPastEl._gridEl.focusCalls,
        1,
        "toggling to full grid calls focus() on the expanded .grid.grid-3 container"
      );
      eq(
        Boolean(
          currentPastEl._gridEl.focusArgs[0] &&
          currentPastEl._gridEl.focusArgs[0].preventScroll === true
        ),
        true,
        "toggling to full grid passes { preventScroll: true } when focusing .grid.grid-3"
      );

      // Toggle back to carousel: restores events-carousel and focuses replacement See All Past Pop-ups button
      showCarouselBtn.dispatch("click");
      eq(
        currentPastEl.classList.contains("events-carousel"),
        true,
        "toggling back to carousel restores events-carousel class on #pastEvents"
      );
      const restoredToggleBtn = toggleButtons[toggleButtons.length - 1];
      eq(
        restoredToggleBtn._label,
        "See All Past Pop-ups",
        "toggling back to carousel creates replacement See All Past Pop-ups button"
      );
      eq(
        restoredToggleBtn.focusCalls,
        1,
        "toggling back to carousel calls focus() on the replacement #toggleAllPastEvents button"
      );

      // Edge case: <= 3 past events emits no toggle button and performs no focus restoration
      const countBeforeShort = toggleButtons.length;
      currentPastEl = makePastElHarness();
      main.renderPastEventsCarousel(currentPastEl, samplePast.slice(0, 3), { restoreFocus: true });
      eq(
        toggleButtons.length,
        countBeforeShort,
        "sortedPast.length <= 3 renders no #toggleAllPastEvents button and does not restore focus"
      );
    } finally {
      mockDocument.createElement = origCreateElement;
    }

    main._resetState();
  } finally {
    mockWindow.matchMedia = origMatchMedia;
    global.setInterval = origSetInterval;
    global.clearInterval = origClearInterval;
  }
}

console.log("\nSold-out workshop waitlist CTA & events.html modal:");
{
  const soldOutStatic = main.eventCardHTML({
    id: "salve-workshop-2099-05-10",
    kind: "workshop",
    name: "Herbal Salve Night",
    date: "2099-05-10",
    dateLabel: "May 10, 2099",
    location: "Landrum, SC",
    price: 45,
    spots: 0,
    ticketId: "ticket-salve-workshop-2099-05-10"
  });
  assert(
    soldOutStatic.includes("yl-notify-toggle") && soldOutStatic.includes("Join Waitlist"),
    "sold-out workshop card (spots: 0) renders .yl-notify-toggle Join Waitlist button"
  );
  assert(
    soldOutStatic.includes('data-notify-for="ticket-salve-workshop-2099-05-10"'),
    "sold-out workshop waitlist button carries data-notify-for with ticketId"
  );
  assert(
    soldOutStatic.includes('data-notify-name="Herbal Salve Night"'),
    "sold-out workshop waitlist button carries data-notify-name"
  );
  assert(
    soldOutStatic.includes('data-notify-image="assets/img/logo.png"'),
    "sold-out workshop waitlist button falls back to TICKET_IMAGE when ev.image is absent"
  );
  assert(
    !soldOutStatic.includes("disabled>Sold Out"),
    "sold-out workshop card no longer renders a disabled Sold Out button"
  );

  const soldOutLive = main.eventCardHTML({
    id: "potion-night-2099-06-12",
    kind: "workshop",
    name: "Potion Night",
    date: "2099-06-12",
    dateLabel: "June 12, 2099",
    location: "Greenville, SC",
    price: 55,
    spots: 12,
    liveSpots: 0,
    image: "assets/img/workshop-potion.jpg",
    ticketId: "ticket-potion-night-2099-06-12"
  });
  assert(
    soldOutLive.includes("yl-notify-toggle") &&
      soldOutLive.includes('data-notify-image="assets/img/workshop-potion.jpg"'),
    "sold-out workshop card (liveSpots: 0) uses ev.image on data-notify-image"
  );

  const eventsHtml = fs.readFileSync(path.join(__dirname, "..", "events.html"), "utf8");
  assert(
    eventsHtml.includes('id="restock-alert-modal"'),
    "events.html contains #restock-alert-modal dialog"
  );
  assert(
    eventsHtml.includes('id="restockAlertForm"'),
    "events.html contains #restockAlertForm inside the modal"
  );
}

/* -------------------------------------------------------------------------- */
/* Market alert form runtime behavior (initMarketAlertForm)                   */
/* -------------------------------------------------------------------------- */
async function runMarketAlertFormTests() {
  console.log("\nMarket alert form runtime tests (initMarketAlertForm):");
  const makeEventsEngine = require("../assets/js/events-engine.js");

  function flushMicrotasks(ticks = 6) {
    let p = Promise.resolve();
    for (let i = 0; i < ticks; i++) {
      p = p.then(() => {});
    }
    return p;
  }

  function createDeferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function buildMarketAlertHarness(opts = {}) {
    const emailInput = createMockElement("input");
    emailInput.name = "email";
    emailInput.value = opts.initialEmail !== undefined ? opts.initialEmail : "";

    const honeypot = createMockElement("input");
    honeypot.name = "website_hp";
    honeypot.value = opts.honeypotValue || "";

    const submitBtn = createMockElement("button");
    submitBtn.type = "submit";
    submitBtn.disabled = false;
    submitBtn.textContent = opts.submitLabel || "Email Me the Next Market Date";

    const status = createMockElement("p");
    status.id = "eventsMarketAlertStatus";
    status.hidden = true;
    status.setAttribute("role", "status");

    const form = createMockElement("form");
    form.id = "eventsMarketAlertForm";
    form.action = opts.action || "/api/market-alerts";
    form.querySelector = (sel) => {
      if (sel === 'input[name="email"]') return emailInput;
      if (sel === 'input[name="website_hp"]') return honeypot;
      if (sel === 'button[type="submit"]') return submitBtn;
      return null;
    };

    const scope = {
      querySelector: (sel) => {
        if (sel === "#eventsMarketAlertForm") return opts.omitForm ? null : form;
        if (sel === "#eventsMarketAlertStatus") return opts.omitStatus ? null : status;
        return null;
      }
    };

    const calls = {
      turnstileWait: 0,
      turnstileReset: [],
      fetch: [],
      plausible: []
    };

    const origSearch = mockWindow.location.search;
    const origPlausible = mockWindow.plausible;
    mockWindow.location.search = opts.search || "";
    mockWindow.plausible = (eventName) => calls.plausible.push(eventName);

    const engine = makeEventsEngine({
      tr: (_key, fallback) => fallback,
      waitForFormTurnstile: (f) => {
        calls.turnstileWait++;
        if (typeof opts.waitForFormTurnstile === "function") {
          return opts.waitForFormTurnstile(f);
        }
        return Promise.resolve(opts.turnstileToken !== undefined ? opts.turnstileToken : "");
      },
      resetFormTurnstile: (f) => {
        calls.turnstileReset.push(f);
      },
      callFetchWithTimeoutJson: (url, fetchOpts) => {
        calls.fetch.push({ url, options: fetchOpts });
        if (typeof opts.callFetchWithTimeoutJson === "function") {
          return opts.callFetchWithTimeoutJson(url, fetchOpts);
        }
        return Promise.resolve({ ok: true, status: 200, isJson: true, data: { ok: true } });
      }
    });

    engine.initMarketAlertForm(scope);

    function submit() {
      let prevented = false;
      form.dispatchEvent({
        type: "submit",
        preventDefault() {
          prevented = true;
        }
      });
      return { prevented };
    }

    function cleanup() {
      mockWindow.location.search = origSearch;
      if (origPlausible === undefined) delete mockWindow.plausible;
      else mockWindow.plausible = origPlausible;
    }

    return { form, status, emailInput, honeypot, submitBtn, calls, submit, cleanup };
  }

  // 1. Missing #eventsMarketAlertStatus returns early safely
  {
    const h = buildMarketAlertHarness({ omitStatus: true });
    try {
      const { prevented } = h.submit();
      eq(
        prevented,
        false,
        "initMarketAlertForm exits early when #eventsMarketAlertStatus is absent"
      );
    } finally {
      h.cleanup();
    }
  }

  // 2. ?market-alerts=saved query banner
  {
    const h = buildMarketAlertHarness({ search: "?market-alerts=saved" });
    try {
      eq(h.status.hidden, false, "?market-alerts=saved unhides #eventsMarketAlertStatus");
      eq(h.status.getAttribute("role"), "status", "?market-alerts=saved sets role=status");
      eq(
        h.status.getAttribute("data-i18n"),
        "market.saved",
        "?market-alerts=saved sets data-i18n=market.saved"
      );
      assert(
        h.status.textContent.includes("You're on the list"),
        "?market-alerts=saved renders confirmation banner copy"
      );
    } finally {
      h.cleanup();
    }
  }

  // 3. ?market-alerts=error query banner
  {
    const h = buildMarketAlertHarness({ search: "?market-alerts=error" });
    try {
      eq(h.status.hidden, false, "?market-alerts=error unhides #eventsMarketAlertStatus");
      eq(h.status.getAttribute("role"), "alert", "?market-alerts=error sets role=alert");
      eq(
        h.status.getAttribute("data-i18n"),
        "market.check",
        "?market-alerts=error sets data-i18n=market.check"
      );
      assert(
        h.status.textContent.includes("Check the email address"),
        "?market-alerts=error renders error guidance copy"
      );
    } finally {
      h.cleanup();
    }
  }

  // 4. Silent honeypot drop
  {
    const h = buildMarketAlertHarness({
      initialEmail: "bot@example.com",
      honeypotValue: "https://spam.example"
    });
    try {
      const { prevented } = h.submit();
      await flushMicrotasks();
      eq(prevented, true, "honeypot submit prevents default navigation");
      eq(h.status.hidden, true, "honeypot drop keeps status hidden silently");
      eq(h.calls.turnstileWait, 0, "honeypot drop does not invoke Turnstile");
      eq(h.calls.fetch.length, 0, "honeypot drop does not issue fetch");
      eq(h.calls.plausible.length, 0, "honeypot drop never fires Market Alert Signup analytics");
    } finally {
      h.cleanup();
    }
  }

  // 5. Empty / whitespace email validation
  {
    const h = buildMarketAlertHarness({ initialEmail: "   " });
    try {
      const { prevented } = h.submit();
      await flushMicrotasks();
      eq(prevented, true, "empty email submit prevents default");
      eq(h.status.hidden, false, "empty email unhides status");
      eq(h.status.getAttribute("role"), "alert", "empty email announces with role=alert");
      eq(
        h.status.getAttribute("data-i18n"),
        "market.need",
        "empty email sets data-i18n=market.need"
      );
      assert(
        h.status.textContent.includes("We need an email address"),
        "empty email displays validation message"
      );
      eq(h.calls.turnstileWait, 0, "empty email skips Turnstile");
      eq(h.calls.fetch.length, 0, "empty email skips fetch");
    } finally {
      h.cleanup();
    }
  }

  // 6. Turnstile token attachment, in-flight button state, confirmed save, input clear, and analytics
  {
    const deferred = createDeferred();
    const h = buildMarketAlertHarness({
      initialEmail: "  shopper@example.com  ",
      turnstileToken: "ts-market-token-123",
      callFetchWithTimeoutJson: () => deferred.promise
    });
    try {
      h.submit();
      eq(h.submitBtn.disabled, true, "submit disables market alert button while in flight");
      eq(h.submitBtn.textContent, "Saving...", "submit updates button label to Saving...");

      await flushMicrotasks();
      eq(h.calls.turnstileWait, 1, "submit waits for Turnstile token");
      eq(h.calls.fetch.length, 1, "submit calls fetch once");
      eq(h.calls.fetch[0].url, "/api/market-alerts", "submit posts to form.action");
      eq(h.calls.fetch[0].options.method, "POST", "submit uses POST method");
      const sentPayload = JSON.parse(h.calls.fetch[0].options.body);
      eq(
        sentPayload,
        { email: "shopper@example.com", "cf-turnstile-response": "ts-market-token-123" },
        "submit sends trimmed email and attaches cf-turnstile-response token"
      );

      deferred.resolve({ ok: true, status: 200, isJson: true, data: { ok: true } });
      await flushMicrotasks();

      eq(h.calls.turnstileReset.length, 1, "confirmed save resets Turnstile");
      eq(h.submitBtn.disabled, false, "confirmed save re-enables button");
      eq(
        h.submitBtn.textContent,
        "Email Me the Next Market Date",
        "confirmed save restores original button label"
      );
      eq(h.emailInput.value, "", "confirmed save clears email input");
      eq(h.status.hidden, false, "confirmed save shows status banner");
      eq(h.status.getAttribute("role"), "status", "confirmed save sets role=status");
      eq(
        h.status.getAttribute("data-i18n"),
        "market.saved",
        "confirmed save without server message sets data-i18n=market.saved"
      );
      eq(
        h.calls.plausible,
        ["Market Alert Signup"],
        "confirmed save fires window.plausible('Market Alert Signup')"
      );
    } finally {
      h.cleanup();
    }
  }

  // 7. Confirmed save with custom server message clears data-i18n and omits empty Turnstile token
  {
    const h = buildMarketAlertHarness({
      initialEmail: "friend@example.com",
      turnstileToken: "",
      callFetchWithTimeoutJson: () =>
        Promise.resolve({
          ok: true,
          status: 200,
          isJson: true,
          data: { ok: true, message: "Already saved — see you at the next pop-up!" }
        })
    });
    try {
      h.submit();
      await flushMicrotasks();

      const sentPayload = JSON.parse(h.calls.fetch[0].options.body);
      eq(
        sentPayload,
        { email: "friend@example.com" },
        "empty Turnstile token is omitted from JSON payload"
      );
      eq(
        h.status.textContent,
        "Already saved — see you at the next pop-up!",
        "confirmed save prefers server body.message when provided"
      );
      eq(
        h.status.getAttribute("data-i18n"),
        null,
        "custom server body.message clears data-i18n attribute"
      );
      eq(h.calls.plausible, ["Market Alert Signup"], "custom message save still fires analytics");
    } finally {
      h.cleanup();
    }
  }

  // 8. Server refusal (custom error and generic fallback) does not clear input or fire analytics
  {
    const responses = [
      {
        ok: false,
        status: 400,
        isJson: true,
        data: { ok: false, error: "Please enter a valid email address." }
      },
      { ok: true, status: 200, isJson: true, data: { ok: false } }
    ];
    let idx = 0;
    const h = buildMarketAlertHarness({
      initialEmail: "typo@invalid",
      callFetchWithTimeoutJson: () => Promise.resolve(responses[idx++])
    });
    try {
      h.submit();
      await flushMicrotasks();

      eq(h.calls.turnstileReset.length, 1, "server refusal resets Turnstile");
      eq(h.submitBtn.disabled, false, "server refusal re-enables button");
      eq(
        h.submitBtn.textContent,
        "Email Me the Next Market Date",
        "server refusal restores button label"
      );
      eq(h.emailInput.value, "typo@invalid", "server refusal preserves typed email");
      eq(h.status.getAttribute("role"), "alert", "server refusal sets role=alert");
      eq(
        h.status.textContent,
        "Please enter a valid email address.",
        "server refusal renders server body.error"
      );
      eq(h.status.getAttribute("data-i18n"), null, "server body.error clears data-i18n");
      eq(h.calls.plausible.length, 0, "server refusal never fires analytics");

      h.submit();
      await flushMicrotasks();
      assert(
        h.status.textContent.includes("Please try again in a moment"),
        "refusal without body.error falls back to market.error copy"
      );
      eq(
        h.status.getAttribute("data-i18n"),
        "market.error",
        "generic refusal sets data-i18n=market.error"
      );
      eq(h.calls.plausible.length, 0, "generic refusal never fires analytics");
    } finally {
      h.cleanup();
    }
  }

  // 9. Offline / network .catch() recovery and subsequent retry
  {
    let attempt = 0;
    const h = buildMarketAlertHarness({
      initialEmail: "retry@example.com",
      callFetchWithTimeoutJson: () => {
        attempt++;
        if (attempt === 1) return Promise.reject(new Error("network-down"));
        return Promise.resolve({ ok: true, status: 200, isJson: true, data: { ok: true } });
      }
    });
    try {
      h.submit();
      await flushMicrotasks();

      eq(h.calls.turnstileReset.length, 1, "offline error resets Turnstile");
      eq(h.submitBtn.disabled, false, "offline error re-enables button");
      eq(
        h.submitBtn.textContent,
        "Email Me the Next Market Date",
        "offline error restores original button label"
      );
      eq(h.emailInput.value, "retry@example.com", "offline error preserves typed email");
      eq(h.status.getAttribute("role"), "alert", "offline error sets role=alert");
      eq(
        h.status.getAttribute("data-i18n"),
        "market.conn",
        "offline error sets data-i18n=market.conn"
      );
      assert(
        h.status.textContent.includes("check your connection"),
        "offline error shows connection guidance"
      );
      eq(h.calls.plausible.length, 0, "offline error never fires analytics");

      // Retry once back online
      h.submit();
      await flushMicrotasks();
      eq(h.emailInput.value, "", "retry after offline error clears email input on confirmed save");
      eq(h.status.getAttribute("role"), "status", "retry confirmation restores role=status");
      eq(h.calls.plausible, ["Market Alert Signup"], "retry confirmation fires analytics once");
    } finally {
      h.cleanup();
    }
  }
}

function runCountdownRolloverTests() {
  console.log("\n11. Countdown ticker eventEndMs rollover & fallback lifecycle:");

  const makeCountdownTicker = require("../assets/js/countdown-ticker.js");

  function buildCountdownHarness({ upcoming, initialNowMs, todayFn }) {
    let fakeNow = initialNowMs;
    const origDateNow = Date.now;
    const origSetInterval = global.setInterval;
    const origClearInterval = global.clearInterval;
    const origEvents = mockWindow.YL_EVENTS;

    let intervalFn = null;
    let intervalMs = null;
    let nextTimerId = 100;
    const clearedIds = [];

    Date.now = () => fakeNow;
    global.setInterval = (fn, ms) => {
      intervalFn = fn;
      intervalMs = ms;
      return ++nextTimerId;
    };
    global.clearInterval = (id) => {
      clearedIds.push(id);
    };

    const tickerContainer = createMockElement("div", { treeSelectors: true });
    tickerContainer.id = "yl-countdown-ticker";
    const badgeEl = createMockElement("span", { treeSelectors: true });
    badgeEl.className = "ticker-badge";
    badgeEl.innerHTML = '<span data-i18n="home.nextPopUp">NEXT POP-UP:</span>';
    const timerEl = createMockElement("span", { treeSelectors: true });
    timerEl.id = "heroCountdownTimer";
    const annSegment = createMockElement("span", { treeSelectors: true });
    annSegment.className = "announcement-segment";
    tickerContainer.appendChild(badgeEl);
    tickerContainer.appendChild(timerEl);
    tickerContainer.appendChild(annSegment);

    const bannerContainer = createMockElement("div", { treeSelectors: true });
    bannerContainer.id = "eventsCountdownBanner";

    const byIdMap = {
      "yl-countdown-ticker": tickerContainer,
      heroCountdownTimer: timerEl,
      eventsCountdownBanner: bannerContainer
    };

    mockWindow.YL_EVENTS = { upcoming };

    const parseIcsUtcMs = (stamp) =>
      Date.UTC(
        Number(stamp.slice(0, 4)),
        Number(stamp.slice(4, 6)) - 1,
        Number(stamp.slice(6, 8)),
        Number(stamp.slice(9, 11)),
        Number(stamp.slice(11, 13)),
        Number(stamp.slice(13, 15))
      );

    let crowdingCalls = 0;
    const ticker = makeCountdownTicker({
      _S: { a: "", bolt: "", pin: "" },
      attrEsc: (s) =>
        String(s == null ? "" : s)
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;"),
      byId: (id) => byIdMap[id] || null,
      eventEndMs: main.eventEndMs,
      eventStartMs: (evt) => {
        const times = main.getCalendarTimes(evt);
        return times ? parseIcsUtcMs(times.start) : Date.parse(evt.date + "T14:00:00Z");
      },
      rootAbsLink: (p) => "/" + p,
      todayInEastern: () => todayFn(fakeNow),
      updateAnnouncementCrowding: () => {
        crowdingCalls++;
      }
    });

    ticker.initCountdownTicker();

    return {
      tickerContainer,
      badgeEl,
      timerEl,
      bannerContainer,
      getIntervalMs: () => intervalMs,
      getTimerId: () => nextTimerId,
      getClearedIds: () => clearedIds,
      getCrowdingCalls: () => crowdingCalls,
      advanceAndTick: (newNowMs) => {
        fakeNow = newNowMs;
        if (intervalFn) intervalFn();
      },
      cleanup: () => {
        Date.now = origDateNow;
        global.setInterval = origSetInterval;
        global.clearInterval = origClearInterval;
        mockWindow.YL_EVENTS = origEvents;
      }
    };
  }

  // 1. Live event rolls over past eventEndMs to the next upcoming event
  {
    const event1 = {
      id: "live-market-aug15",
      date: "2099-08-15",
      endDate: "2099-08-15",
      dateLabel: "August 15, 2099 · Saturday, 10am–4pm",
      name: "Summerville Market",
      venue: "Town Square",
      location: "Summerville, SC"
    };
    const event2 = {
      id: "next-workshop-aug21",
      date: "2099-08-21",
      endDate: "2099-08-21",
      dateLabel: "August 21, 2099 · Friday, 6pm–9pm",
      name: "Charlotte Night Workshop",
      kind: "workshop",
      venue: "Arts Hall",
      location: "Charlotte, NC"
    };
    // 2099-08-15 12:00 EDT (UTC-4) -> during event1
    const duringEvent1 = Date.parse("2099-08-15T12:00:00-04:00");
    // 2099-08-15 18:00 EDT (UTC-4) -> 2 hours past event1's 4pm end
    const afterEvent1 = Date.parse("2099-08-15T18:00:00-04:00");

    const h = buildCountdownHarness({
      upcoming: [event1, event2],
      initialNowMs: duringEvent1,
      todayFn: () => "2099-08-15"
    });
    try {
      eq(h.getIntervalMs(), 30000, "countdown schedules a 30s tick interval");
      assert(
        h.badgeEl.innerHTML.includes("HAPPENING NOW:"),
        "active event initially shows HAPPENING NOW: badge"
      );
      assert(
        h.timerEl.innerHTML.includes("Summerville Market"),
        "active event initially shows current event name in hero ticker"
      );
      assert(
        h.bannerContainer.innerHTML.includes("Happening Now") &&
          h.bannerContainer.innerHTML.includes("Summerville Market"),
        "active event initially shows Happening Now in events banner"
      );

      h.advanceAndTick(afterEvent1);

      assert(
        !h.badgeEl.innerHTML.includes("HAPPENING NOW:") &&
          h.badgeEl.innerHTML.includes("NEXT WORKSHOP:"),
        "rolling past eventEndMs replaces HAPPENING NOW: with NEXT WORKSHOP:"
      );
      assert(
        h.timerEl.innerHTML.includes("Charlotte Night Workshop"),
        "hero ticker advances to the next scheduled event without reload"
      );
      assert(
        h.bannerContainer.hidden === false &&
          h.bannerContainer.innerHTML.includes("Next Live Appearance") &&
          h.bannerContainer.innerHTML.includes("Charlotte Night Workshop"),
        "events banner advances to the next scheduled event without reload"
      );
      eq(
        h.getClearedIds().length,
        0,
        "interval stays active while a subsequent event is scheduled"
      );
    } finally {
      h.cleanup();
    }
  }

  // 2. Last scheduled event rolls over past eventEndMs into fallback and stops interval
  {
    const lastEvent = {
      id: "final-market-aug15",
      date: "2099-08-15",
      endDate: "2099-08-15",
      dateLabel: "August 15, 2099 · Saturday, 10am–4pm",
      name: "Final Summer Market",
      venue: "Town Square",
      location: "Landrum, SC"
    };
    const duringLast = Date.parse("2099-08-15T12:00:00-04:00");
    const afterLast = Date.parse("2099-08-15T18:00:00-04:00");

    const h = buildCountdownHarness({
      upcoming: [lastEvent],
      initialNowMs: duringLast,
      todayFn: () => "2099-08-15"
    });
    try {
      assert(
        h.badgeEl.innerHTML.includes("HAPPENING NOW:"),
        "last event initially shows HAPPENING NOW: badge"
      );

      h.advanceAndTick(afterLast);

      assert(
        !h.badgeEl.innerHTML.includes("HAPPENING NOW:"),
        "fallback clears HAPPENING NOW: from ticker badge"
      );
      eq(
        h.timerEl.textContent,
        "Stay tuned for new confirmed market dates! | Handcrafted in Landrum, SC",
        "fallback renders no-event message in hero ticker"
      );
      assert(
        h.tickerContainer.classList.contains("is-fallback-countdown"),
        "fallback adds is-fallback-countdown class to ticker container"
      );
      eq(h.bannerContainer.hidden, true, "fallback hides eventsCountdownBanner");
      eq(h.bannerContainer.innerHTML, "", "fallback clears eventsCountdownBanner HTML");
      eq(
        h.getClearedIds(),
        [h.getTimerId()],
        "fallback stops the 30s countdown interval when no future events remain"
      );
    } finally {
      h.cleanup();
    }
  }
}

function runEventsFilterAndAlertTests() {
  console.log("\n=== Events state/type filters & always-visible market alert panel ===");
  eq(main.extractEventState({ location: "Rock Hill, SC" }), "SC", "extracts SC from City, ST");
  eq(main.extractEventState({ location: "Asheville, nc" }), "NC", "uppercases lowercase state");
  eq(main.extractEventState({ location: "Landrum" }), "Landrum", "falls back to trimmed location");
  eq(main.extractEventState({}), "", "empty location returns empty string");

  const makeEl = (tag) => {
    const listeners = {};
    const classes = new Set();
    const attrs = {};
    const node = {
      tagName: tag,
      hidden: false,
      innerHTML: "",
      textContent: "",
      dataset: {},
      classList: {
        add: (c) => classes.add(c),
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c)
      },
      setAttribute: (k, v) => {
        attrs[k] = String(v);
      },
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      addEventListener: (ev, fn) => {
        listeners[ev] = listeners[ev] || [];
        listeners[ev].push(fn);
      },
      trigger: (ev, e) => (listeners[ev] || []).forEach((fn) => fn(e)),
      querySelector: () => null,
      querySelectorAll: () => []
    };
    return node;
  };

  // Single-value filter groups hide filter bar completely
  const singleBar = makeEl("div");
  const singleUpcoming = makeEl("div");
  main.renderEventsFilterBar(singleBar, singleUpcoming, [
    { id: "e1", name: "One", location: "Greer, SC", type: "Market", date: "2028-01-01" }
  ]);
  eq(singleBar.hidden, true, "single-event calendar hides filter bar");

  // Multi-state & multi-type filter bar renders groups, filters, and resets
  let statusNode = makeEl("p");
  let resetNode = makeEl("button");
  const barButtons = [];
  const filterBar = makeEl("div");
  filterBar.querySelector = (s) => (s === ".events-filter-status" ? statusNode : null);
  filterBar.querySelectorAll = (s) => (s === "[data-event-filter]" ? barButtons : []);
  const upcoming = makeEl("div");
  upcoming.querySelector = (s) => (s === ".events-filter-reset" ? resetNode : null);
  const sampleMarkets = [
    {
      id: "m1",
      name: "Rock Hill Oddities",
      location: "Rock Hill, SC",
      type: "Oddities",
      date: "2028-02-01"
    },
    {
      id: "m2",
      name: "Charlotte Pride",
      location: "Charlotte, NC",
      type: "Pride",
      date: "2028-03-01"
    }
  ];
  main.renderEventsFilterBar(filterBar, upcoming, sampleMarkets);
  eq(filterBar.hidden, false, "multi-state/type filter bar is visible");
  assert(filterBar.innerHTML.includes("All states"), "filter bar renders All states pill");
  assert(filterBar.innerHTML.includes("All types"), "filter bar renders All types pill");
  eq(statusNode.textContent, "Showing 2 of 2 upcoming markets", "initial live count text");

  // Simulate selecting NC + Oddities -> zero matches + Reset restores both
  const fakeBtn = (grp, val) => ({
    getAttribute: (k) => (k === "data-event-filter" ? grp : k === "data-value" ? val : null),
    closest: () => fakeBtn(grp, val)
  });
  filterBar.trigger("click", { target: fakeBtn("state", "NC") });
  eq(statusNode.textContent, "Showing 1 of 2 upcoming markets", "state filter updates count");
  assert(
    upcoming.innerHTML.includes("Charlotte Pride") &&
      !upcoming.innerHTML.includes("Rock Hill Oddities"),
    "state filter renders only matching card"
  );

  resetNode = makeEl("button");
  filterBar.trigger("click", { target: fakeBtn("type", "Oddities") });
  eq(
    statusNode.textContent,
    "Showing 0 of 2 upcoming markets",
    "combined zero-match updates count"
  );
  assert(
    upcoming.innerHTML.includes("events-filter-reset"),
    "zero-match state renders Reset filters button"
  );
  resetNode.trigger("click", {});
  eq(
    statusNode.textContent,
    "Showing 2 of 2 upcoming markets",
    "Reset filters restores all markets"
  );

  // Pickup cutoff notice & booth CTA hiding after cutoff
  const openCardHtml = main.eventCardHTML(
    {
      id: "future-pickup-market",
      name: "Future Pickup Market",
      date: "2099-09-12",
      dateLabel: "September 12, 2099 · Saturday, 11am–4pm",
      type: "Alt Market",
      location: "Landrum, SC",
      zip: "29356"
    },
    { isPast: false, noReveal: true }
  );
  assert(
    openCardHtml.includes("event-pickup-cutoff") &&
      openCardHtml.includes("Pre-order pickup closes"),
    "open upcoming event card displays pickup cutoff deadline"
  );
  assert(
    openCardHtml.includes("Reserve / Pick Up at This Booth"),
    "open upcoming event card displays booth pickup CTA"
  );

  const closedCardHtml = main.eventCardHTML(
    {
      id: "closed-pickup-market",
      name: "Closed Pickup Market",
      date: "2020-09-12",
      dateLabel: "September 12, 2020 · Saturday, 11am–4pm",
      type: "Alt Market",
      location: "Landrum, SC",
      zip: "29356"
    },
    { isPast: false, noReveal: true }
  );
  assert(
    closedCardHtml.includes("event-pickup-closed") &&
      closedCardHtml.includes("Pre-order pickup closed"),
    "cutoff-passed upcoming event card displays pickup closed notice"
  );
  assert(
    !closedCardHtml.includes("Reserve / Pick Up at This Booth"),
    "cutoff-passed upcoming event card hides booth pickup CTA"
  );
}

runCountdownRolloverTests();
runEventsFilterAndAlertTests();

runMarketAlertFormTests()
  .then(() => {
    console.log(`\nevents-engine.test.js: ${passed} passed, ${failed} failed.`);
    process.exit(failed ? 1 : 0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
