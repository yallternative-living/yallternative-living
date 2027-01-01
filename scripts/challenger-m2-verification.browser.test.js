/**
 * @fileoverview Empirical Adversarial Challenger Test Suite for Milestone 2.
 *
 * Executes full browser automation (Puppeteer & Playwright) and unit engine verification:
 * 1. DOM interactions on events.html & shop.html across Desktop, Tablet, and Mobile viewports.
 * 2. Calendar download triggers (.ics RFC 5545, MIME, filename, Google Calendar URLs, date math).
 * 3. Pickup selection synchronization between main.js and cart.js across page navigations.
 */

const fs = require("fs");
const path = require("path");
const { launchBrowser } = require("./lib/puppeteer-launch.js");
const { startStaticServer } = require("./serve.js");
const { chromium, firefox, webkit } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
// Ephemeral port: this suite now runs inside run-integration-tests.js's worker
// pool alongside test-m2-ugc-strip.js, which owns the fixed port 8085.
const PORT = 0;

/* ---- Fixture calendar ----
   assets/data/events.json is live business data, edited in the CMS, and the
   build and main.js both move a market to the past list the day after it
   ends -- so what is "upcoming" there depends on the day this suite runs.
   The suite used to take its markets from that file: an empty calendar
   failed it, and a placeholder event that was never real sat on the live
   site (homepage countdown, Event JSON-LD, checkout pickup) keeping it
   green. The local server below answers assets/js/events-data.js with this
   fixture instead, dated relative to today in America/New_York so its
   upcoming markets are always upcoming, and every page under test -- in
   Puppeteer and in each Playwright engine -- renders it. The real
   events.json is still checked as data in category 2. */
function easternToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function shiftDays(ymd, days) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function longDate(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric"
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

function buildFixtureEvents(today) {
  const soon = shiftDays(today, 14);
  const later = shiftDays(today, 30);
  const laterEnd = shiftDays(today, 31);
  const recent = shiftDays(today, -20);
  const older = shiftDays(today, -45);
  return {
    // Listed out of date order on purpose: events.html sorts them.
    upcoming: [
      {
        id: "fixture-two-day-fair",
        date: later,
        endDate: laterEnd,
        dateLabel: `${longDate(later)} – ${longDate(laterEnd)} · 11am–7pm`,
        name: "Fixture Two-Day Fair",
        type: "Fair",
        location: "Spartanburg, SC",
        zip: "29303",
        venue: "Fixture Fairgrounds",
        address: "575 Fairgrounds Rd",
        url: "https://example.com/fixture-two-day-fair",
        note: "Two-day fixture market for the browser suite."
      },
      {
        id: "fixture-night-market",
        date: soon,
        dateLabel: `${longDate(soon)} · 6:30pm`,
        name: "Fixture Night Market",
        type: "Night Market",
        location: "Landrum, SC",
        zip: "29356",
        venue: "Fixture Depot",
        address: "211 N Trade Ave",
        url: "https://example.com/fixture-night-market",
        note: "Single-day fixture market for the browser suite."
      }
    ],
    past: [
      {
        id: "fixture-recent-market",
        date: recent,
        dateLabel: `${longDate(recent)} · 9am–1pm`,
        name: "Fixture Recent Market",
        type: "Farmers Market",
        location: "Landrum, SC",
        zip: "29356",
        note: "Past fixture market."
      },
      {
        id: "fixture-older-market",
        date: older,
        dateLabel: `${longDate(older)} · 10am–4pm`,
        name: "Fixture Older Market",
        type: "Craft Show",
        location: "Flat Rock, NC",
        zip: "28731",
        note: "Older past fixture market."
      }
    ]
  };
}

const FIXTURE_EVENTS = buildFixtureEvents(easternToday());
// What the page should show, soonest first -- also the market every deep
// link below targets.
const FIXTURE_UPCOMING_IN_ORDER = FIXTURE_EVENTS.upcoming
  .slice()
  .sort((a, b) => a.date.localeCompare(b.date));
const EVENTS_DATA_PATH = "/assets/js/events-data.js";

let passed = 0;
let failed = 0;
const errors = [];

function check(desc, ok, extra = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ PASS: ${desc}`);
  } else {
    failed++;
    const msg = `  ✗ FAIL: ${desc} ${extra ? "— " + extra : ""}`;
    console.error(msg);
    errors.push(msg);
  }
}

/* ---- Hermetic pages ----
   events.html and shop.html carry the Tawk.to chat loader, armed on the first
   pointerdown, keydown, scroll or touchstart. This suite fires it on every
   page: the menu, calendar and cart clicks in categories 1-3, and -- with no
   interaction at all -- main.js's own landing scroll on a ?pickup_market=
   deep link, which is a `scroll` event. The loader then inserts
   `<script async src="https://embed.tawk.to/...">`. An async script holds the
   window's `load` event, and Chromium reports networkIdle (`networkidle0`)
   only once nothing has been in flight for 500ms, so every navigation in
   categories 1-3 was timed by tawk.to rather than by the page under test. In
   a sandbox without egress each one waited ~12.5s for net::ERR_CONNECTION_RESET
   (measured: 12-14s per shop.html?pickup_market= navigation, 118s for the
   suite; 1.1-1.4s and 8s with the host blocked). On a CI runner with egress
   the SDK loads and its widget's follow-up traffic decides when idle fires
   instead. Nothing in this file asserts on chat or analytics, so every page
   aborts whatever is not the suite's own server: the loader fails
   synchronously and idle depends on the local server alone. */
async function hermeticPage(owner, baseUrl) {
  const page = await owner.newPage();
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    const local = url.startsWith(baseUrl) || url.startsWith("data:");
    (local ? req.continue() : req.abort("blockedbyclient")).catch(() => {});
  });
  return page;
}

/* ---- The drawer's slide-in ----
   `:popover-open` matches the instant showPopover() runs, but the drawer
   enters with a 320ms `translate` transition from fully off the right edge
   (cart.css @starting-style). Puppeteer's click() takes the target's client
   rects, clips them to the viewport, and throws "Node is either not clickable
   or not an Element" when nothing is left -- which is the state of every
   control inside the drawer until the first composited frames have carried it
   on screen (#yl-cart-pickup-checkbox measured at x=1238-1254 in a 1200px
   viewport the moment the selector matched). On an idle machine that window
   is a frame or two and the click's own round trips outlast it; under the
   4-worker pool it does not (CI, the click on the pickup checkbox). With the
   transition slowed 5x the click fails every time. So wait for the drawer to
   be where it will stay -- the selector assertion is unchanged, the wait only
   adds the settled position on top of it -- before clicking anything inside. */
async function waitForDrawerOpen(page) {
  await page.waitForSelector(".yl-cart-drawer:popover-open, .yl-cart-drawer[data-open='true']", {
    timeout: 3000
  });
  await page.waitForFunction(
    () => {
      const d = document.getElementById("yl-cart-drawer");
      if (!d) return false;
      const r = d.getBoundingClientRect();
      return r.width > 0 && r.left >= -0.5 && r.right <= document.documentElement.clientWidth + 0.5;
    },
    { timeout: 3000, polling: "raf" }
  );
}

const { installMockDomGlobals } = require("./lib/mock-dom.js");

// Setup Node mock environment before requiring main.js
installMockDomGlobals({ pathname: "/events.html" });

const mainJs = require(path.join(ROOT, "assets/js/main.js"));

async function runAdversarialSuite() {
  console.log("================================================================================");
  console.log("STARTING EMPIRICAL ADVERSARIAL CHALLENGER SUITE: MILESTONE 2");
  console.log("================================================================================\n");

  const server = await startStaticServer({
    root: ROOT,
    port: PORT,
    onRequest(req, res, ctx) {
      if (ctx.pathname !== EVENTS_DATA_PATH) return false;
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      res.end("window.YL_EVENTS = " + JSON.stringify(FIXTURE_EVENTS) + ";\n");
      return true;
    }
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  let browser;
  try {
    browser = await launchBrowser();

    const viewports = [
      { name: "Desktop", width: 1200, height: 800 },
      { name: "Tablet", width: 768, height: 1024 },
      { name: "Mobile", width: 375, height: 667 }
    ];

    // =========================================================================
    // CATEGORY 1: DOM INTERACTIONS ON events.html & shop.html ACROSS VIEWPORTS
    // =========================================================================
    console.log("--- CATEGORY 1: DOM INTERACTIONS ACROSS VIEWPORTS ---");

    for (const vp of viewports) {
      console.log(`\n  [Viewport: ${vp.name} (${vp.width}x${vp.height})]`);
      const page = await hermeticPage(browser, baseUrl);
      await page.setViewport(vp);

      // 1.1 events.html
      await page.goto(`${baseUrl}/events.html`, { waitUntil: "networkidle0" });

      // Check event cards
      const eventCardsCount = await page.$$eval(".event-card", (cards) => cards.length);
      check(
        `[${vp.name}] events.html renders event cards`,
        eventCardsCount >= 1,
        `found ${eventCardsCount}`
      );

      // Check countdown banner
      const countdownExists = await page.$eval("#eventsCountdownBanner", (el) => !!el);
      check(
        `[${vp.name}] events.html displays countdown banner #eventsCountdownBanner`,
        countdownExists
      );

      // Check action buttons in each card
      const cardButtons = await page.$$eval(".event-card", (cards) => {
        return cards.map((card) => {
          const pickupBtn = card.querySelector('a[href*="pickup_market="]');
          const gcalBtn = card.querySelector('a[href*="calendar.google.com"]');
          const icsBtn = card.querySelector('a[download$=".ics"]');
          const gmapsLink = card.querySelector('a.event-map-link[href*="google.com/maps"]');
          const appleMapsLink = card.querySelector('a.event-map-link[href*="maps.apple.com"]');
          return {
            // Past markets are a record, not a call to action: no pickup,
            // calendar, RSVP or directions on those cards.
            isPast: !!card.closest("#pastEvents"),
            name: card.querySelector("h3") ? card.querySelector("h3").textContent.trim() : "",
            hasPickupBtn: !!pickupBtn,
            pickupHref: pickupBtn ? pickupBtn.getAttribute("href") : null,
            hasGcalBtn: !!gcalBtn,
            gcalHref: gcalBtn ? gcalBtn.getAttribute("href") : null,
            hasIcsBtn: !!icsBtn,
            icsHref: icsBtn ? icsBtn.getAttribute("href") : null,
            icsDownload: icsBtn ? icsBtn.getAttribute("download") : null,
            hasGmapsLink: !!gmapsLink,
            gmapsHref: gmapsLink ? gmapsLink.getAttribute("href") : null,
            hasAppleMapsLink: !!appleMapsLink,
            appleMapsHref: appleMapsLink ? appleMapsLink.getAttribute("href") : null
          };
        });
      });

      // Every `.every()` below is guarded by a count assertion: on an empty
      // array `.every()` returns true, so a page that renders no event cards
      // at all used to pass all four of these checks (audit "vacuous passes").
      const upcomingCards = cardButtons.filter((c) => !c.isPast);
      const pastCards = cardButtons.filter((c) => c.isPast);
      /* The fixture calendar reached the page, soonest first. If the
         events-data.js override ever stops applying, the page would quietly
         render the real calendar instead -- this is where that shows. */
      const expectedUpcoming = FIXTURE_UPCOMING_IN_ORDER.map((e) => e.name);
      check(
        `[${vp.name}] events.html renders the fixture's upcoming markets, soonest first`,
        JSON.stringify(upcomingCards.map((c) => c.name)) === JSON.stringify(expectedUpcoming),
        `expected ${JSON.stringify(expectedUpcoming)}, got ${JSON.stringify(upcomingCards.map((c) => c.name))}`
      );
      check(
        `[${vp.name}] Past event cards carry no pickup, calendar or directions actions`,
        pastCards.length >= 1 &&
          pastCards.every(
            (c) =>
              !c.hasPickupBtn &&
              !c.hasGcalBtn &&
              !c.hasIcsBtn &&
              !c.hasGmapsLink &&
              !c.hasAppleMapsLink
          ),
        `${pastCards.length} past cards`
      );
      check(
        `[${vp.name}] All upcoming event cards have Reserve/Pickup deep-link buttons with #shop-catalog anchor`,
        upcomingCards.length >= 1 &&
          upcomingCards.every(
            (c) =>
              c.hasPickupBtn &&
              c.pickupHref.includes("shop.html?pickup_market=") &&
              c.pickupHref.endsWith("#shop-catalog")
          )
      );

      check(
        `[${vp.name}] All upcoming event cards have Add to Google Calendar buttons with TEMPLATE action`,
        upcomingCards.length >= 1 &&
          upcomingCards.every(
            (c) =>
              c.hasGcalBtn &&
              c.gcalHref.includes("calendar.google.com") &&
              c.gcalHref.includes("action=TEMPLATE")
          )
      );

      check(
        `[${vp.name}] All upcoming event cards have iCal / Apple Calendar (.ics) data URI links with download attributes`,
        upcomingCards.length >= 1 &&
          upcomingCards.every(
            (c) =>
              c.hasIcsBtn &&
              c.icsHref.startsWith("data:text/calendar;charset=utf-8,") &&
              c.icsDownload.endsWith(".ics")
          )
      );

      check(
        `[${vp.name}] All upcoming event cards render Google Maps and Apple Maps direction links`,
        upcomingCards.length >= 1 &&
          upcomingCards.every(
            (c) =>
              c.hasGmapsLink &&
              c.hasAppleMapsLink &&
              c.gmapsHref.includes("destination=") &&
              c.appleMapsHref.includes("daddr=")
          )
      );

      // Check no horizontal scroll overflow
      const hasHorizontalOverflow = await page.evaluate(() => {
        return document.documentElement.scrollWidth > window.innerWidth;
      });
      check(`[${vp.name}] events.html has no horizontal layout overflow`, !hasHorizontalOverflow);

      // 1.2 shop.html
      await page.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle0" });

      const catalogSectionExists = await page.$eval("#shop-catalog", (el) => !!el);
      check(`[${vp.name}] shop.html has targetable #shop-catalog section`, catalogSectionExists);

      const categoryPillsCount = await page.$$eval(".filter-pill", (pills) => pills.length);
      check(
        `[${vp.name}] shop.html renders category filter pills`,
        categoryPillsCount >= 4,
        `found ${categoryPillsCount}`
      );

      const concernPillsCount = await page.$$eval(".concern-pill", (pills) => pills.length);
      check(
        `[${vp.name}] shop.html renders skin concern filter pills`,
        concernPillsCount >= 5,
        `found ${concernPillsCount}`
      );

      await page.close();
    }

    // =========================================================================
    // CATEGORY 2: CALENDAR DOWNLOAD TRIGGERS & RFC 5545 / URL FORMATTING
    // =========================================================================
    console.log("\n--- CATEGORY 2: CALENDAR DOWNLOAD TRIGGERS & FORMATTING ---");

    /* The real events.json is checked as data here -- every market the CMS
       holds must produce a valid calendar file -- alongside the fixture, so
       the loop always has a subject even on a day the real calendar is
       empty. */
    const eventsData = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/events.json"), "utf8")
    );
    check(
      "assets/data/events.json has upcoming and past arrays",
      Array.isArray(eventsData.upcoming) && Array.isArray(eventsData.past)
    );
    const allEvents = FIXTURE_EVENTS.upcoming.concat(
      FIXTURE_EVENTS.past,
      eventsData.upcoming || [],
      eventsData.past || []
    );

    // Test each event's RFC 5545 ICS payload
    for (const ev of allEvents) {
      const ics = mainJs.generateIcsContent(ev);
      const uri = mainJs.generateIcsDataUri(ev);
      const filename = mainJs.getEventIcsFilename(ev);
      const gcalUrl = mainJs.generateGoogleCalendarUrl(ev);

      // 2.1 RFC 5545 structural validation
      check(
        `ICS for "${ev.name}" starts with BEGIN:VCALENDAR`,
        ics.startsWith("BEGIN:VCALENDAR\r\n")
      );
      check(`ICS for "${ev.name}" ends with END:VCALENDAR`, ics.endsWith("END:VCALENDAR"));
      check(
        `ICS for "${ev.name}" uses CRLF line endings`,
        ics.includes("\r\n") && !ics.replace(/\r\n/g, "").includes("\n")
      );
      check(`ICS for "${ev.name}" contains VERSION:2.0`, ics.includes("VERSION:2.0"));
      check(
        `ICS for "${ev.name}" contains PRODID`,
        ics.includes("PRODID:-//Y'allternative Living//Pop-Up Calendar//EN")
      );
      check(`ICS for "${ev.name}" contains CALSCALE:GREGORIAN`, ics.includes("CALSCALE:GREGORIAN"));
      check(`ICS for "${ev.name}" contains METHOD:PUBLISH`, ics.includes("METHOD:PUBLISH"));
      check(`ICS for "${ev.name}" contains STATUS:CONFIRMED`, ics.includes("STATUS:CONFIRMED"));
      // RFC 5545 folds lines longer than 75 octets (CRLF + space), and a long
      // event name folds the UID line, so unfold before matching.
      const unfoldedIcs = ics.replace(/\r?\n[ \t]/g, "");
      check(
        `ICS for "${ev.name}" contains UID with domain`,
        /UID:yl-event-.*@yallternativeliving\.com/.test(unfoldedIcs)
      );

      // 2.2 Date values & RFC 5545 exclusive end date
      const dates = mainJs.getCalendarDates(ev);
      /* A one-day event with both hours in its label is a timed entry (UTC
         stamps); anything else is all-day. Which one this event must be is
         decided by getCalendarTimes, and both shapes are checked strictly. */
      const times = mainJs.getCalendarTimes(ev);
      if (times) {
        check(
          `ICS for "${ev.name}" has a timed UTC DTSTART`,
          ics.includes(`DTSTART:${times.start}`) && /^\d{8}T\d{6}Z$/.test(times.start)
        );
        check(
          `ICS for "${ev.name}" has a timed UTC DTEND after its start`,
          ics.includes(`DTEND:${times.end}`) && times.end > times.start
        );
      } else {
        check(
          `ICS for "${ev.name}" has valid 8-digit DTSTART`,
          /DTSTART;VALUE=DATE:\d{8}/.test(ics)
        );
        check(`ICS for "${ev.name}" has valid 8-digit DTEND`, /DTEND;VALUE=DATE:\d{8}/.test(ics));
      }
      check(
        `ICS for "${ev.name}" DTEND is strictly greater than DTSTART (exclusive end date)`,
        parseInt(dates.end, 10) > parseInt(dates.start, 10)
      );

      // 2.3 Data URI format
      check(
        `ICS Data URI for "${ev.name}" has valid MIME type`,
        uri.startsWith("data:text/calendar;charset=utf-8,")
      );
      check(
        `ICS Filename for "${ev.name}" ends in .ics without illegal characters`,
        /^[a-z0-9-]+\.ics$/.test(filename)
      );

      // 2.4 Google Calendar URL format
      check(
        `Google Calendar URL for "${ev.name}" targets calendar.google.com`,
        gcalUrl.startsWith("https://calendar.google.com/calendar/render?action=TEMPLATE")
      );
      // The dates value is URL-encoded like every other query value, so the
      // separator arrives as %2F; Google accepts either form.
      const wantDates = times ? [times.start, times.end] : [dates.start, dates.end];
      check(
        `Google Calendar URL for "${ev.name}" contains valid dates param`,
        gcalUrl.includes(`dates=${wantDates[0]}/${wantDates[1]}`) ||
          gcalUrl.includes(`dates=${wantDates[0]}%2F${wantDates[1]}`)
      );
      check(
        `Google Calendar URL for "${ev.name}" encodes title and location`,
        gcalUrl.includes("text=") && gcalUrl.includes("location=")
      );
    }

    // 2.5 Multi-day and rollover edge cases
    console.log("\n  [Adversarial Date Math Stress Testing]");
    const edgeCases = [
      {
        name: "Single Day Standard",
        date: "2026-08-21",
        expectedStart: "20260821",
        expectedEnd: "20260822"
      },
      {
        name: "Multi-Day Same Month",
        date: "2026-08-15",
        endDate: "2026-08-16",
        expectedStart: "20260815",
        expectedEnd: "20260817"
      },
      {
        name: "Month End Rollover (31-day month)",
        date: "2026-08-31",
        expectedStart: "20260831",
        expectedEnd: "20260901"
      },
      {
        name: "Month End Rollover (30-day month)",
        date: "2026-09-30",
        expectedStart: "20260930",
        expectedEnd: "20261001"
      },
      {
        name: "Year End Rollover",
        date: "2026-12-31",
        expectedStart: "20261231",
        expectedEnd: "20270101"
      },
      {
        name: "Leap Year Feb 28 Rollover (2024)",
        date: "2024-02-28",
        expectedStart: "20240228",
        expectedEnd: "20240229"
      },
      {
        name: "Non-Leap Year Feb 28 Rollover (2026)",
        date: "2026-02-28",
        expectedStart: "20260228",
        expectedEnd: "20260301"
      },
      {
        name: "Multi-Day Cross-Month Span",
        date: "2026-08-30",
        endDate: "2026-09-02",
        expectedStart: "20260830",
        expectedEnd: "20260903"
      }
    ];

    for (const ec of edgeCases) {
      const res = mainJs.getCalendarDates({ date: ec.date, endDate: ec.endDate });
      check(
        `Date Math: ${ec.name} (${ec.date}${ec.endDate ? " to " + ec.endDate : ""}) -> ${res.start}/${res.end}`,
        res.start === ec.expectedStart && res.end === ec.expectedEnd,
        `expected ${ec.expectedStart}/${ec.expectedEnd}, got ${res.start}/${res.end}`
      );
    }

    // 2.6 ICS Text Escaping Fuzzing
    console.log("\n  [ICS Text Escaping Fuzzing]");
    check(
      "escapeIcsText escapes semicolons",
      mainJs.escapeIcsText("Part 1; Part 2") === "Part 1\\; Part 2"
    );
    check("escapeIcsText escapes commas", mainJs.escapeIcsText("Landrum, SC") === "Landrum\\, SC");
    check(
      "escapeIcsText escapes backslashes",
      mainJs.escapeIcsText("Back\\slash") === "Back\\\\slash"
    );
    check(
      "escapeIcsText escapes newlines",
      mainJs.escapeIcsText("Line 1\nLine 2\r\nLine 3") === "Line 1\\nLine 2\\nLine 3"
    );
    check(
      "escapeIcsText handles null/undefined safely",
      mainJs.escapeIcsText(null) === "" && mainJs.escapeIcsText(undefined) === ""
    );

    // =========================================================================
    // CATEGORY 3: PICKUP SELECTION SYNCHRONIZATION ACROSS PAGES & CART
    // =========================================================================
    console.log("\n--- CATEGORY 3: PICKUP SELECTION SYNCHRONIZATION ACROSS PAGES ---");

    // Fetch available upcoming events directly from the page
    const probePage = await hermeticPage(browser, baseUrl);
    await probePage.goto(`${baseUrl}/shop.html`, { waitUntil: "networkidle0" });
    const availableUpcomingEvents = await probePage.evaluate(() => {
      return (window.YL_EVENTS && window.YL_EVENTS.upcoming) || [];
    });
    await probePage.close();

    console.log(
      `  Found ${availableUpcomingEvents.length} active upcoming event(s) in window.YL_EVENTS.upcoming`
    );

    /* main.js and cart.js only honour a pickup deep link for a market that
       is on the calendar, so every deep link below targets the fixture's
       soonest market. Confirm the page is running on the fixture first:
       otherwise the loop below would test whatever the real calendar holds
       today, or nothing at all. */
    const fixtureIds = FIXTURE_EVENTS.upcoming.map((e) => e.id).sort();
    const pageIds = availableUpcomingEvents.map((e) => e.id).sort();
    check(
      "shop.html's window.YL_EVENTS.upcoming is the fixture calendar",
      JSON.stringify(pageIds) === JSON.stringify(fixtureIds),
      `expected ${JSON.stringify(fixtureIds)}, got ${JSON.stringify(pageIds)}`
    );
    const deepLinkEvent = FIXTURE_UPCOMING_IN_ORDER[0];
    const deepLinkParam = encodeURIComponent(deepLinkEvent.id);

    for (const targetEvent of availableUpcomingEvents) {
      const testPage = await hermeticPage(browser, baseUrl);
      await testPage.setViewport({ width: 1200, height: 800 });

      // Navigate with pickup_market query param
      const targetParam = targetEvent.id || targetEvent.name;
      const url = `${baseUrl}/shop.html?pickup_market=${encodeURIComponent(targetParam)}#shop-catalog`;
      await testPage.goto(url, { waitUntil: "networkidle0" });

      // 3.1 Banner Verification
      const banner = await testPage.$("#pickupMarketBanner");
      check(`Deep link to ${targetEvent.name}: renders #pickupMarketBanner`, !!banner);

      if (banner) {
        const bannerText = await testPage.$eval("#pickupMarketBanner", (el) => el.textContent);
        check(
          `Deep link to ${targetEvent.name}: banner contains market name`,
          bannerText.includes(targetEvent.name),
          `got "${bannerText}"`
        );
        const bannerRole = await testPage.$eval("#pickupMarketBanner", (el) =>
          el.getAttribute("role")
        );
        check(
          `Deep link to ${targetEvent.name}: banner has role="status"`,
          bannerRole === "status"
        );
        const bannerLive = await testPage.$eval("#pickupMarketBanner", (el) =>
          el.getAttribute("aria-live")
        );
        check(
          `Deep link to ${targetEvent.name}: banner has aria-live="polite"`,
          bannerLive === "polite"
        );

        /* Dismiss the banner. The click is only meaningful if the button is
           actually the thing at its own centre: the site header is sticky, so
           a notice that has drifted up under it takes the click on the header
           instead and the banner stays put -- reported as "dismiss button
           removes banner" failing, which says nothing about why. Check the hit
           test first and report the geometry when it fails, then wait for the
           node to go rather than reading the DOM one round trip after the
           click and calling a slow answer a wrong one. */
        const dismissHit = await testPage.evaluate(() => {
          const btn = document.getElementById("dismissPickupNotice");
          if (!btn) return { ok: false, why: "dismiss button missing from DOM" };
          const r = btn.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const at = document.elementFromPoint(cx, cy);
          const ok = !!at && (at === btn || btn.contains(at));
          /* Everything the next reader needs to tell apart the ways this can
             go wrong, because CI run 33933162715 gave only the button's rect
             and "belongs to div" and that left two questions open: was the
             notice inside #shop-catalog or its sibling, and had the page been
             scrolled past the landing position or landed short of it. */
          const section = document.getElementById("shop-catalog");
          const notice = document.getElementById("pickupMarketBanner");
          const rectOf = (el) => {
            if (!el) return "none";
            const b = el.getBoundingClientRect();
            return `[top ${Math.round(b.top)}, bottom ${Math.round(b.bottom)}]`;
          };
          const placement = !notice
            ? "no notice"
            : section && section.contains(notice)
              ? "inside #shop-catalog"
              : notice.nextElementSibling === section
                ? "SIBLING ABOVE #shop-catalog"
                : "elsewhere";
          const chrome = `bar ${rectOf(document.querySelector(".announcement-bar"))} header ${rectOf(document.querySelector(".site-header"))}`;
          const rootStyle = getComputedStyle(document.documentElement);
          return {
            ok,
            why: ok
              ? ""
              : `point (${Math.round(cx)},${Math.round(cy)}) belongs to ` +
                `${at ? at.tagName.toLowerCase() + (at.id ? "#" + at.id : at.className ? "." + String(at.className).split(" ")[0] : "") : "nothing"}; ` +
                `button rect=[${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}x${Math.round(r.height)}] ` +
                `scrollY=${Math.round(window.scrollY)}; notice ${placement} ${rectOf(notice)}; ` +
                `#shop-catalog ${rectOf(section)}; ${chrome}; ` +
                `scroll-padding-top=${rootStyle.scrollPaddingTop} --announcement-h=${rootStyle.getPropertyValue("--announcement-h").trim() || "unset"}; ` +
                /* The two live suspects for a page scrolled past its landing: a
                   focus() that pulled the search field to the top, or the cart
                   drawer opening at load. Both leave a trace here. */
                `activeElement=${document.activeElement ? document.activeElement.tagName.toLowerCase() + (document.activeElement.id ? "#" + document.activeElement.id : "") : "none"} ` +
                `cartDrawerOpen=${(() => {
                  const d = document.getElementById("yl-cart-drawer");
                  return (
                    !!d &&
                    ((typeof d.matches === "function" && d.matches(":popover-open")) ||
                      d.getAttribute("data-open") === "true")
                  );
                })()}`
          };
        });
        if (!dismissHit.ok) {
          check(
            `Deep link to ${targetEvent.name}: dismiss button removes banner`,
            false,
            `the dismiss button is not clickable: ${dismissHit.why}`
          );
        } else {
          await testPage.click("#dismissPickupNotice");
          let bannerGone = true;
          try {
            await testPage.waitForFunction(
              () => document.getElementById("pickupMarketBanner") === null,
              { timeout: 3000 }
            );
          } catch {
            bannerGone = false;
          }
          check(`Deep link to ${targetEvent.name}: dismiss button removes banner`, bannerGone);
        }
      }

      // 3.2 Add product to cart to populate cart drawer footer and verify state
      await testPage.click(".yl-add-item");
      await waitForDrawerOpen(testPage);

      const isCheckboxChecked = await testPage.$eval(
        "#yl-cart-pickup-checkbox",
        (el) => el.checked
      );
      check(
        `Deep link to ${targetEvent.name}: pickup checkbox is checked`,
        isCheckboxChecked === true
      );

      const isContainerVisible = await testPage.$eval("#yl-cart-pickup-select-container", (el) => {
        return window.getComputedStyle(el).display !== "none";
      });
      check(
        `Deep link to ${targetEvent.name}: pickup select container is visible`,
        isContainerVisible === true
      );

      const selectedOptionText = await testPage.$eval("#yl-cart-pickup-select", (el) => {
        return el.options[el.selectedIndex] ? el.options[el.selectedIndex].text : "";
      });
      check(
        `Deep link to ${targetEvent.name}: cart select has matching option selected`,
        selectedOptionText.includes(targetEvent.name),
        `got "${selectedOptionText}"`
      );

      // Verify cart state object via window.YLCart
      const cartState = await testPage.evaluate(() => {
        if (!window.YLCart || !window.YLCart.getState) return null;
        return window.YLCart.getState();
      });

      if (cartState) {
        check(
          `Deep link to ${targetEvent.name}: window.YLCart state.isPickup is true`,
          cartState.isPickup === true
        );
        check(
          `Deep link to ${targetEvent.name}: window.YLCart state.pickupMarket matches`,
          cartState.pickupMarket &&
            (cartState.pickupMarket.includes(targetEvent.name) ||
              cartState.pickupMarket === targetParam),
          `state.pickupMarket = "${cartState.pickupMarket}"`
        );
      }

      // 3.3 Multi-page navigation persistence check
      // Navigate to about.html and check if cart retains items
      await testPage.goto(`${baseUrl}/about.html`, { waitUntil: "networkidle0" });
      await testPage.evaluate(() => {
        if (window.YLCart && window.YLCart.open) window.YLCart.open();
        else document.querySelector(".cart-toggle").click();
      });
      await waitForDrawerOpen(testPage);

      const aboutItemCount = await testPage.$$eval(".yl-cart-item", (items) => items.length);
      check(`Navigating to about.html retains cart items`, aboutItemCount >= 1);

      await testPage.close();
    }

    // 3.4 Fallback / Unknown parameter deep link test
    console.log("\n  [Fallback / Unknown Market Deep Link Test]");
    // A fresh context: the cart persists in localStorage, and the valid
    // deep-link test above legitimately left pickup switched on.
    const fallbackContext = await browser.createBrowserContext();
    const fallbackPage = await hermeticPage(fallbackContext, baseUrl);
    await fallbackPage.goto(
      `${baseUrl}/shop.html?pickup_market=custom-pop-up-market#shop-catalog`,
      { waitUntil: "networkidle0" }
    );
    // An unlisted market must be ignored outright. The banner used to render
    // for ANY slug ("Pre-order booth pickup activated: custom-pop-up-market")
    // and tick the pickup box, promising free pickup at a booth the Worker
    // would never honour (findPickupEvent only matches upcoming markets).
    const fallbackBanner = await fallbackPage.$("#pickupMarketBanner");
    check("Deep link with an unlisted market renders no pickup banner", fallbackBanner === null);
    const fallbackPickup = await fallbackPage.evaluate(() => {
      const cb = document.getElementById("yl-cart-pickup-checkbox");
      const state = window.YLCart && window.YLCart.getState ? window.YLCart.getState() : null;
      return {
        checked: cb ? cb.checked === true : false,
        isPickup: state ? state.isPickup === true : false
      };
    });
    check(
      "Deep link with an unlisted market does not pre-select pickup",
      !fallbackPickup.checked && !fallbackPickup.isPickup
    );
    await fallbackPage.close();
    await fallbackContext.close();

    // 3.5 Uncheck Pickup & Re-Navigation Flow
    console.log("\n  [Adversarial Pickup Toggle & Navigation Flow]");
    const navPage = await hermeticPage(browser, baseUrl);
    await navPage.goto(`${baseUrl}/shop.html?pickup_market=${deepLinkParam}`, {
      waitUntil: "networkidle0"
    });

    // Add item so footer exists
    await navPage.click(".yl-add-item");
    await waitForDrawerOpen(navPage);

    // Uncheck pickup checkbox (scroll clear of the sticky dock on 800x600)
    await navPage.evaluate(() => {
      const drawer = document.getElementById("yl-cart-drawer");
      const cb = document.getElementById("yl-cart-pickup-checkbox");
      const head = drawer && drawer.querySelector(".yl-cart-head");
      if (drawer && cb) {
        const cbRect = cb.getBoundingClientRect();
        const headBottom = head ? head.getBoundingClientRect().bottom : 0;
        drawer.scrollTop += cbRect.top - headBottom - 24;
      }
    });
    await navPage.click("#yl-cart-pickup-checkbox");
    const isNowUnchecked = await navPage.$eval("#yl-cart-pickup-checkbox", (el) => el.checked);
    check(
      "Unchecking pickup checkbox updates DOM checked state to false",
      isNowUnchecked === false
    );

    const isContainerHidden = await navPage.$eval("#yl-cart-pickup-select-container", (el) => {
      return window.getComputedStyle(el).display === "none";
    });
    check("Unchecking pickup checkbox hides select container", isContainerHidden === true);

    // Navigate to events.html and click the pickup button on the upcoming event card
    await navPage.goto(`${baseUrl}/events.html`, { waitUntil: "networkidle0" });
    const pickupLinks = await navPage.$$eval('.event-card a[href*="pickup_market="]', (links) => {
      return links.map((l) => l.getAttribute("href"));
    });
    check("events.html contains clickable pickup links", pickupLinks.length >= 1);

    const cutoffNotices = await navPage.$$eval(".event-card .event-pickup-cutoff", (els) =>
      els.map((el) => el.textContent.trim())
    );
    check(
      "events.html displays pre-order pickup cutoff deadlines on open upcoming event cards",
      cutoffNotices.length >= 1 && cutoffNotices.every((t) => t.includes("Pre-order pickup closes"))
    );

    // Click the upcoming event pickup link
    await Promise.all([
      navPage.waitForNavigation({ waitUntil: "networkidle0" }),
      navPage.evaluate(() => {
        const link = document.querySelector('.event-card a[href*="pickup_market="]');
        link.click();
      })
    ]);

    check(
      "Clicking pickup link on events.html navigates to shop.html",
      navPage.url().includes("shop.html?pickup_market=")
    );
    const navBanner = await navPage.$("#pickupMarketBanner");
    check("Navigated shop page displays banner for selected event", !!navBanner);

    // Open cart drawer and verify #yl-cart-pickup-detail displays the cutoff deadline
    await navPage.evaluate(() => {
      if (window.YLCart && window.YLCart.open) window.YLCart.open();
    });
    await waitForDrawerOpen(navPage);
    const drawerCutoffText = await navPage.$eval(
      "#yl-cart-pickup-detail .yl-cart-pickup-cutoff",
      (el) => el.textContent.trim()
    );
    check(
      "Cart drawer #yl-cart-pickup-detail displays pickup cutoff deadline",
      drawerCutoffText.startsWith("Order by ")
    );

    await navPage.close();

    // 3.6 Same-day cutoff-passed market hides booth pickup CTA via mocked events-data.js
    const cutoffPage = await browser.newPage();
    const todayIso = easternToday();
    const sameDayEvents = {
      upcoming: [
        {
          id: "fixture-same-day-market",
          date: todayIso,
          dateLabel: `${longDate(todayIso)} · 11am–6pm`,
          name: "Fixture Same-Day Market",
          type: "Alt Market",
          location: "Landrum, SC",
          zip: "29356",
          note: "Same-day fixture market past evening-before pickup cutoff."
        }
      ],
      past: []
    };
    await cutoffPage.setRequestInterception(true);
    cutoffPage.on("request", (req) => {
      if (req.url().includes("/assets/js/events-data.js")) {
        return req.respond({
          status: 200,
          contentType: "application/javascript; charset=utf-8",
          body: `window.YL_EVENTS = ${JSON.stringify(sameDayEvents)};`
        });
      }
      return req.continue();
    });
    await cutoffPage.goto(`${baseUrl}/events.html`, { waitUntil: "networkidle0" });
    const closedCardState = await cutoffPage.evaluate(() => {
      const card = document.querySelector("#fixture-same-day-market");
      return {
        exists: Boolean(card),
        hasPickupLink: Boolean(card && card.querySelector('a[href*="pickup_market="]')),
        closedText: card?.querySelector(".event-pickup-closed")?.textContent?.trim() || ""
      };
    });
    check(
      "Same-day event past pickup cutoff hides booth pickup CTA and shows closed notice",
      closedCardState.exists &&
        !closedCardState.hasPickupLink &&
        closedCardState.closedText.includes("Pre-order pickup closed")
    );
    await cutoffPage.close();

    // =========================================================================
    // CATEGORY 4: PLAYWRIGHT MULTI-ENGINE VERIFICATION (Chromium, Firefox, WebKit)
    // =========================================================================
    console.log("\n--- CATEGORY 4: CROSS-BROWSER PLAYWRIGHT VERIFICATION ---");

    const engines = [
      { name: "Chromium", type: chromium },
      { name: "Firefox", type: firefox },
      { name: "WebKit (Safari)", type: webkit }
    ];

    for (const eng of engines) {
      console.log(`\n  [Engine: ${eng.name}]`);
      const pwBrowser = await eng.type.launch();
      const pwContext = await pwBrowser.newContext();
      const pwPage = await pwContext.newPage();

      // Load events.html
      await pwPage.goto(`${baseUrl}/events.html`);
      const pwEventCards = await pwPage.locator(".event-card").count();
      check(`[${eng.name}] events.html renders event cards`, pwEventCards >= 1);

      // Verify Google Calendar link
      const pwGcalHref = await pwPage
        .locator('.event-card a[href*="calendar.google.com"]')
        .first()
        .getAttribute("href");
      check(
        `[${eng.name}] Google Calendar link is well-formed`,
        pwGcalHref.startsWith("https://calendar.google.com/calendar/render?action=TEMPLATE")
      );

      // Verify .ics download link
      const pwIcsHref = await pwPage
        .locator('.event-card a[download$=".ics"]')
        .first()
        .getAttribute("href");
      check(
        `[${eng.name}] .ics data URI is well-formed`,
        pwIcsHref.startsWith("data:text/calendar;charset=utf-8,")
      );

      // Navigate to shop.html with deep link
      await pwPage.goto(`${baseUrl}/shop.html?pickup_market=${deepLinkParam}#shop-catalog`);
      const pwBanner = pwPage.locator("#pickupMarketBanner");
      await pwBanner.waitFor({ state: "visible", timeout: 4000 });
      const pwBannerText = await pwBanner.textContent();
      check(
        `[${eng.name}] Deep-link banner displays correctly`,
        pwBannerText.includes(deepLinkEvent.name)
      );

      // Dismiss banner
      await pwPage.locator("#dismissPickupNotice").click();
      await pwBanner.waitFor({ state: "detached", timeout: 4000 });
      check(`[${eng.name}] Banner dismiss works cleanly`, true);

      await pwBrowser.close();
    }
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  console.log("\n================================================================================");
  console.log(`VERIFICATION COMPLETE: ${passed} passed, ${failed} failed.`);
  console.log("================================================================================");

  if (failed > 0) {
    console.error("\nFAILURES ENCOUNTERED:");
    errors.forEach((e) => console.error(e));
    process.exit(1);
  }
}

runAdversarialSuite().catch((err) => {
  console.error("FATAL ERROR IN TEST SUITE:", err);
  process.exit(1);
});
