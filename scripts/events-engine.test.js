/**
 * @fileoverview Unit tests for Milestone 2: Events & Pop-up Market Calendar Experience.
 * Tests RFC 5545 .ics generation, Google Calendar URL encoding, Apple/Google Maps directions,
 * pickup booth deep-linking parameter resolution, and event card HTML rendering.
 *
 * Run: node scripts/events-engine.test.js
 */

const fs = require("fs");
const path = require("path");

// Mock browser environment for Node.js test execution
const storage = new Map();
const mockLocalStorage = {
  getItem: (key) => storage.get(key) || null,
  setItem: (key, val) => storage.set(key, String(val)),
  removeItem: (key) => storage.delete(key),
  clear: () => storage.clear()
};

function createMockElement(tagName = "div") {
  const attrs = new Map();
  const children = [];
  const el = {
    tagName: tagName.toUpperCase(),
    attributes: attrs,
    setAttribute: (name, val) => attrs.set(name, String(val)),
    getAttribute: (name) => attrs.get(name) || null,
    removeAttribute: (name) => attrs.delete(name),
    hasAttribute: (name) => attrs.has(name),
    style: {},
    classList: {
      _list: new Set(),
      add: function (...names) {
        names.forEach((n) => this._list.add(n));
      },
      remove: function (...names) {
        names.forEach((n) => this._list.delete(n));
      },
      contains: function (name) {
        return this._list.has(name);
      },
      toggle: function (name) {
        if (this._list.has(name)) this._list.delete(name);
        else this._list.add(name);
      }
    },
    innerHTML: "",
    textContent: "",
    addEventListener: () => {},
    removeEventListener: () => {},
    appendChild: (child) => {
      children.push(child);
      return child;
    },
    querySelector: () => createMockElement("div"),
    querySelectorAll: () => []
  };
  return el;
}

const mockDocument = {
  documentElement: createMockElement("html"),
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: (tag) => createMockElement(tag),
  body: createMockElement("body"),
  addEventListener: () => {}
};

const mockWindow = {
  document: mockDocument,
  localStorage: mockLocalStorage,
  matchMedia: () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {}
  }),
  location: {
    href: "https://yallternativeliving.com/events.html",
    hash: "",
    search: "",
    pathname: "/events.html",
    hostname: "yallternativeliving.com",
    origin: "https://yallternativeliving.com"
  },
  addEventListener: () => {}
};

global.window = mockWindow;
global.document = mockDocument;
global.localStorage = mockLocalStorage;
global.navigator = { userAgent: "node" };

const main = require("../assets/js/main.js");
const mainSource = fs.readFileSync(path.join(__dirname, "..", "assets/js/main.js"), "utf8");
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

function createInteractiveMockEl(tagName) {
  const el = createMockElement(tagName);
  const listeners = new Map();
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
  const cards = [0, 1, 2].map(() => createInteractiveMockEl("article"));
  const dots = [0, 1, 2].map((i) => {
    const dot = createInteractiveMockEl("button");
    dot.setAttribute("data-index", String(i));
    if (i === 0) dot.setAttribute("aria-current", "true");
    return dot;
  });
  const prevBtn = createInteractiveMockEl("button");
  const nextBtn = createInteractiveMockEl("button");
  const pauseBtn = createInteractiveMockEl("button");
  pauseBtn.setAttribute("aria-pressed", "false");
  pauseBtn.setAttribute("aria-label", "Pause slide rotation");

  container.querySelector = (sel) => {
    if (sel === ".events-carousel-inner") return inner;
    if (sel === ".carousel-prev") return prevBtn;
    if (sel === ".carousel-next") return nextBtn;
    if (sel === ".carousel-pause") return pauseBtn;
    return null;
  };
  container.querySelectorAll = (sel) => {
    if (sel === ".event-card") return cards;
    if (sel === ".carousel-dot") return dots;
    return [];
  };
  return { container, inner, cards, dots, prevBtn, nextBtn, pauseBtn };
}

{
  const origMatchMedia = mockWindow.matchMedia;
  const origSetInterval = global.setInterval;
  const origClearInterval = global.clearInterval;
  let activeIntervals = 0;
  let nextTimerId = 1;
  global.setInterval = () => {
    activeIntervals++;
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

    // Toggle pause -> stops autoplay and updates ARIA state
    fx.pauseBtn.dispatch("click");
    eq(fx.pauseBtn.getAttribute("aria-pressed"), "true", "clicking pause sets aria-pressed='true'");
    eq(
      fx.pauseBtn.getAttribute("aria-label"),
      "Resume slide rotation",
      "clicking pause updates aria-label to Resume slide rotation"
    );
    eq(activeIntervals, 0, "clicking pause stops the autoplay interval");

    // Manual navigation while userPaused keeps autoplay stopped and syncs inert + aria-current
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

    // Dot click while userPaused also keeps autoplay stopped
    fx.dots[2].dispatch("click");
    eq(activeIntervals, 0, "clicking a dot while userPaused does not restart autoplay");
    eq(fx.cards[2].hasAttribute("inert"), false, "slide 2 is active after clicking dot 2");
    eq(fx.dots[2].getAttribute("aria-current"), "true", "dot 2 has aria-current='true'");

    // Leaving mobile mode strips inert and aria-hidden from all cards
    mobileMatches = false;
    mqlListeners.forEach((fn) => fn());
    assert(
      fx.cards.every((c) => !c.hasAttribute("inert") && c.getAttribute("aria-hidden") === null),
      "exiting mobile mode strips inert and aria-hidden from all event cards"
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
    main._resetState();
  } finally {
    mockWindow.matchMedia = origMatchMedia;
    global.setInterval = origSetInterval;
    global.clearInterval = origClearInterval;
  }
}

console.log(`\nevents-engine.test.js: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
