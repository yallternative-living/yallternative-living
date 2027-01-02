#!/usr/bin/env node
/**
 * @fileoverview Unit tests for assets/js/event-time-utils.js -- the shared UMD
 * event clock, Eastern DST offset, closing-cutoff, and start-time formatting
 * module used by storefront pages, Sveltia CMS previews, and static builds.
 *
 * Run: node scripts/event-time-utils.test.js
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const ROOT = path.resolve(__dirname, "..");
const EVENT_TIME_UTILS_PATH = path.join(ROOT, "assets/js/event-time-utils.js");
const eventTimeUtils = require(EVENT_TIME_UTILS_PATH);

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    console.error("FAIL:", name);
    console.error("  ", err && err.message ? err.message : err);
  }
}

console.log("Running event-time-utils.js unit tests...\n");

/* 1. UMD browser loading with zero DOM side effects */
test("UMD loads cleanly in browser VM with zero DOM side effects and exports full API", () => {
  const src = fs.readFileSync(EVENT_TIME_UTILS_PATH, "utf8");
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: "event-time-utils.js" });

  assert.ok(sandbox.YL_EVENT_TIME_UTILS, "publishes window.YL_EVENT_TIME_UTILS");
  const expectedKeys = [
    "labelClockMinutes",
    "labelStartClock",
    "labelEndClock",
    "getEasternOffsetForDate",
    "extractEventIsoDay",
    "eventStartMs",
    "eventEndMs",
    "eventIsOver",
    "eventStartTimeLabel",
    "eventDateLabelWithTime",
    "pickupCutoffMs",
    "isPickupCutoffPassed",
    "formatPickupCutoff",
    "isStillOnCalendar"
  ];
  for (const key of expectedKeys) {
    assert.strictEqual(
      typeof sandbox.YL_EVENT_TIME_UTILS[key],
      "function",
      `browser global exports ${key}`
    );
    assert.strictEqual(typeof eventTimeUtils[key], "function", `Node module exports ${key}`);
  }
});

/* 2. Clock parsing: labelClockMinutes, labelStartClock, labelEndClock */
test("labelClockMinutes / labelStartClock / labelEndClock parse ranges, borrowing, noon/midnight, and 24h", () => {
  assert.deepStrictEqual(eventTimeUtils.labelClockMinutes("10am–4pm"), [600, 960]);
  assert.deepStrictEqual(eventTimeUtils.labelClockMinutes("10–12pm"), [600, 720]);
  assert.deepStrictEqual(eventTimeUtils.labelClockMinutes("8–noon"), [480, 720]);
  assert.deepStrictEqual(eventTimeUtils.labelClockMinutes("9–midnight"), [1260, 0]);
  assert.deepStrictEqual(
    eventTimeUtils.labelClockMinutes("Doors 5:30, class 6-9pm"),
    [1050, 1080, 1260]
  );
  assert.deepStrictEqual(eventTimeUtils.labelClockMinutes("10:00–16:00"), [600, 960]);
  assert.deepStrictEqual(eventTimeUtils.labelClockMinutes("Oct 17, Table 4"), []);

  assert.deepStrictEqual(eventTimeUtils.labelStartClock("10am–4pm"), { hour: 10, minute: 0 });
  assert.deepStrictEqual(eventTimeUtils.labelEndClock("10am–4pm"), { hour: 16, minute: 0 });
  assert.strictEqual(eventTimeUtils.labelEndClock("Friday, 6:30pm"), null);
  assert.strictEqual(eventTimeUtils.labelStartClock("TBA"), null);
});

/* 3. Eastern DST offsets */
test("getEasternOffsetForDate resolves EDT (-04:00) and EST (-05:00) across DST boundaries", () => {
  assert.strictEqual(
    eventTimeUtils.getEasternOffsetForDate(new Date(Date.UTC(2026, 6, 15, 12))),
    "-04:00",
    "July is EDT (-04:00)"
  );
  assert.strictEqual(
    eventTimeUtils.getEasternOffsetForDate(new Date(Date.UTC(2026, 0, 15, 12))),
    "-05:00",
    "January is EST (-05:00)"
  );
  assert.strictEqual(
    eventTimeUtils.getEasternOffsetForDate(new Date(Date.UTC(2026, 2, 7, 12))),
    "-05:00",
    "day before March 2026 DST spring-forward is EST"
  );
  assert.strictEqual(
    eventTimeUtils.getEasternOffsetForDate(new Date(Date.UTC(2026, 2, 9, 12))),
    "-04:00",
    "day after March 2026 DST spring-forward is EDT"
  );
  assert.strictEqual(
    eventTimeUtils.getEasternOffsetForDate(new Date(Date.UTC(2026, 9, 31, 12))),
    "-04:00",
    "day before November 2026 DST fall-back is EDT"
  );
  assert.strictEqual(
    eventTimeUtils.getEasternOffsetForDate(new Date(Date.UTC(2026, 10, 2, 12))),
    "-05:00",
    "day after November 2026 DST fall-back is EST"
  );
});

/* 4. extractEventIsoDay validation */
test("extractEventIsoDay accepts date-only and ISO datetime strings and rejects invalid calendar dates", () => {
  assert.strictEqual(eventTimeUtils.extractEventIsoDay("2026-10-24"), "2026-10-24");
  assert.strictEqual(eventTimeUtils.extractEventIsoDay("2026-10-24T10:00:00-04:00"), "2026-10-24");
  assert.strictEqual(
    eventTimeUtils.extractEventIsoDay("  2024-02-29T09:00:00-05:00 "),
    "2024-02-29"
  );
  assert.strictEqual(eventTimeUtils.extractEventIsoDay("2026-02-29"), "");
  assert.strictEqual(eventTimeUtils.extractEventIsoDay("2026-02-30"), "");
  assert.strictEqual(eventTimeUtils.extractEventIsoDay("2026-13-01"), "");
  assert.strictEqual(eventTimeUtils.extractEventIsoDay("not-a-date"), "");
  assert.strictEqual(eventTimeUtils.extractEventIsoDay(null), "");
});

/* 5. eventEndMs & eventStartMs parity on date-only and ISO datetime strings */
test("eventEndMs returns identical timestamps for date-only and ISO datetime strings", () => {
  const isoEvt = { date: "2026-10-24T10:00:00-04:00", dateLabel: "10am-4pm" };
  const dateOnlyEvt = { date: "2026-10-24", dateLabel: "10am-4pm" };

  assert.strictEqual(eventTimeUtils.eventEndMs(isoEvt), 1792872000000);
  assert.strictEqual(eventTimeUtils.eventEndMs(dateOnlyEvt), 1792872000000);

  // Multi-day event uses endDate (whether date-only or ISO datetime)
  const multiDay = {
    date: "2026-08-20T10:00:00-04:00",
    endDate: "2026-08-21T16:00:00-04:00",
    dateLabel: "August 20–21, 2026 · Sat & Sun, 10am–4pm"
  };
  assert.strictEqual(eventTimeUtils.eventEndMs(multiDay), Date.parse("2026-08-21T20:00:00Z"));

  // Missing closing time returns null
  assert.strictEqual(
    eventTimeUtils.eventEndMs({ date: "2026-10-24T10:00:00-04:00", dateLabel: "October 24, 2026" }),
    null
  );
  // Invalid calendar date returns null
  assert.strictEqual(
    eventTimeUtils.eventEndMs({ date: "2026-02-30", dateLabel: "10am-4pm" }),
    null
  );
});

/* 6. eventIsOver(evt, nowMs) */
test("eventIsOver supports explicit nowMs and defaults to Date.now()", () => {
  const evt = { date: "2026-10-24T10:00:00-04:00", dateLabel: "10am-4pm" };
  const closingMs = 1792872000000; // 2026-10-24T16:00:00-04:00

  assert.strictEqual(eventTimeUtils.eventIsOver(evt, closingMs - 1), false);
  assert.strictEqual(eventTimeUtils.eventIsOver(evt, closingMs), false);
  assert.strictEqual(eventTimeUtils.eventIsOver(evt, closingMs + 1), true);

  // No closing time -> never marked over by clock alone
  assert.strictEqual(
    eventTimeUtils.eventIsOver({ date: "2020-01-01", dateLabel: "January 1, 2020" }, Date.now()),
    false
  );

  // Default Date.now() works without second arg
  assert.strictEqual(
    eventTimeUtils.eventIsOver({ date: "2020-01-01", dateLabel: "10am-4pm" }),
    true
  );
  assert.strictEqual(
    eventTimeUtils.eventIsOver({ date: "2099-01-01", dateLabel: "10am-4pm" }),
    false
  );
});

/* 7. eventStartTimeLabel & eventDateLabelWithTime */
test("eventStartTimeLabel and eventDateLabelWithTime format ISO start times without duplicating existing hours", () => {
  assert.strictEqual(eventTimeUtils.eventStartTimeLabel("2026-10-24T10:00:00-04:00"), "10am");
  assert.strictEqual(eventTimeUtils.eventStartTimeLabel("2026-10-24T18:30:00-04:00"), "6:30pm");
  assert.strictEqual(eventTimeUtils.eventStartTimeLabel("2026-10-24T00:00:00-04:00"), "12am");
  assert.strictEqual(eventTimeUtils.eventStartTimeLabel("2026-10-24T12:15:00-04:00"), "12:15pm");
  assert.strictEqual(eventTimeUtils.eventStartTimeLabel("2026-10-24"), "");

  assert.strictEqual(
    eventTimeUtils.eventDateLabelWithTime({
      date: "2026-10-24T10:00:00-04:00",
      dateLabel: "October 24, 2026"
    }),
    "October 24, 2026 \u00b7 from 10am"
  );
  assert.strictEqual(
    eventTimeUtils.eventDateLabelWithTime({
      date: "2026-10-24T10:00:00-04:00",
      dateLabel: "October 24, 2026 · 10am–4pm"
    }),
    "October 24, 2026 · 10am–4pm"
  );
  assert.strictEqual(
    eventTimeUtils.eventDateLabelWithTime({
      date: "2026-10-24",
      dateLabel: "October 24, 2026"
    }),
    "October 24, 2026"
  );
  assert.strictEqual(
    eventTimeUtils.eventDateLabelWithTime({ date: "2026-10-24T10:00:00-04:00" }),
    ""
  );
});

/* 8. Anti-duplication and load-order guards */
test("no duplicate event time helpers remain in main.js, events-engine.js, preview-templates.js, or build-site-data.js", () => {
  const forbidden = [
    [
      "assets/js/main.js",
      /function\s+(labelClockMinutes|labelStartClock|labelEndClock|getEasternOffsetForDate|eventStartMs|eventEndMs|eventIsOver)\s*\(/
    ],
    ["assets/js/events-engine.js", /function\s+(eventStartTimeLabel|eventDateLabelWithTime)\s*\(/],
    [
      "admin/preview-templates.js",
      /function\s+(formatPreviewEventStartTime|extractPreviewEventIsoDay|previewLabelClockMinutes|previewLabelStartClock|previewLabelEndClock|getPreviewEasternOffsetForDate|previewEventStartMs|previewEventEndMs|previewEventIsOver)\s*\(/
    ],
    ["scripts/build-site-data.js", /function\s+getEasternOffsetForDate\s*\(/]
  ];
  for (const [rel, re] of forbidden) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.strictEqual(re.test(src), false, `${rel} must not define duplicate event time helpers`);
  }
});

test("event-bearing storefront HTML pages, admin/index.html, and sw.js include event-time-utils.js in required defer order; non-event pages omit it", () => {
  const swSrc = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.ok(
    swSrc.includes("'/assets/js/event-time-utils.js'"),
    "sw.js ASSETS_TO_CACHE must include /assets/js/event-time-utils.js"
  );

  const adminHtml = fs.readFileSync(path.join(ROOT, "admin/index.html"), "utf8");
  const adminUtilMatch =
    /<script\s+src="\/assets\/js\/event-time-utils\.js"\s+defer><\/script>/.exec(adminHtml);
  const adminPreviewMatch = /<script\s+src="preview-templates\.js"\s+defer><\/script>/.exec(
    adminHtml
  );
  assert.ok(adminUtilMatch, "admin/index.html must load /assets/js/event-time-utils.js with defer");
  assert.ok(
    adminPreviewMatch && adminUtilMatch.index < adminPreviewMatch.index,
    "admin/index.html must load event-time-utils.js before preview-templates.js"
  );

  const EVENT_PAGES = new Set([
    "events.html",
    "index.html",
    "orders.html",
    "shop.html",
    "thank-you.html"
  ]);

  const journalDir = path.join(ROOT, "journal");
  const htmlFiles = [
    ...fs.readdirSync(ROOT).filter((f) => f.endsWith(".html")),
    ...fs
      .readdirSync(path.join(ROOT, "products"))
      .filter((f) => f.endsWith(".html"))
      .map((f) => "products/" + f),
    ...(fs.existsSync(journalDir)
      ? fs
          .readdirSync(journalDir)
          .filter((f) => f.endsWith(".html"))
          .map((f) => "journal/" + f)
      : [])
  ];

  let checked = 0;
  let eventChecked = 0;
  let nonEventChecked = 0;
  for (const rel of htmlFiles) {
    const html = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const mainMatch = /<script\b[^>]*src="[^"]*assets\/js\/main\.js/.exec(html);
    if (!mainMatch) continue;
    checked++;
    const utilMatch = /<script\b[^>]*src="[^"]*assets\/js\/event-time-utils\.js[^"]*"\s+defer/.exec(
      html
    );
    if (EVENT_PAGES.has(rel)) {
      eventChecked++;
      assert.ok(utilMatch, `${rel} must load event-time-utils.js with defer`);
      assert.ok(
        utilMatch.index < mainMatch.index,
        `${rel} must load event-time-utils.js before main.js`
      );
    } else {
      nonEventChecked++;
      assert.strictEqual(
        /<script\b[^>]*src="[^"]*assets\/js\/event-time-utils\.js/.test(html),
        false,
        `${rel} must not eagerly load event-time-utils.js`
      );
    }
  }
  assert.strictEqual(eventChecked, EVENT_PAGES.size, "all 5 event-bearing pages must be checked");
  assert.ok(
    nonEventChecked >= 33,
    `expected >= 33 non-event pages checked, got ${nonEventChecked}`
  );
  assert.ok(checked >= 38, `expected >= 38 storefront HTML pages checked, got ${checked}`);
});

test("cart.js + cart-pickup.js lazy-load event-time-utils.js via ensureEventsLoaded and use YL_EVENT_TIME_UTILS.eventIsOver", () => {
  const cartSrc = fs.readFileSync(path.join(ROOT, "assets/js/cart.js"), "utf8");
  const pickupSrc = fs.readFileSync(path.join(ROOT, "assets/js/cart-pickup.js"), "utf8");
  assert.ok(
    /ensureEventsLoaded\s*=\s*\([^)]*\)\s*=>[\s\S]*?loadModule\(\s*"event-time-utils"\s*,\s*"YL_EVENT_TIME_UTILS"/.test(
      pickupSrc
    ),
    "ensureEventsLoaded() must lazy-load event-time-utils into YL_EVENT_TIME_UTILS"
  );
  assert.ok(
    /root\.YL_EVENT_OVER\s*\|\|\s*root\.YL_EVENT_TIME_UTILS\?\.eventIsOver/.test(pickupSrc),
    "cart-pickup.js must resolve eventIsOver from root.YL_EVENT_OVER || root.YL_EVENT_TIME_UTILS?.eventIsOver"
  );
  assert.ok(
    /events-data\|event-time-utils/.test(cartSrc),
    "cart.js loadModule must skip ensureCartCss() for event-time-utils"
  );
  assert.ok(
    /isStillOnCalendar/.test(pickupSrc),
    "cart-pickup.js must reuse YL_EVENT_TIME_UTILS.isStillOnCalendar"
  );
});

/* 9. isStillOnCalendar(evt, todayStr) */
test("isStillOnCalendar mirrors Worker calendar eligibility for single-day, multi-day, ISO datetime, and dateless markets", () => {
  const today = "2026-08-21";

  assert.strictEqual(eventTimeUtils.isStillOnCalendar(null, today), false);
  assert.strictEqual(eventTimeUtils.isStillOnCalendar(undefined, today), false);

  // Dateless standing markets stay on the calendar
  assert.strictEqual(
    eventTimeUtils.isStillOnCalendar(
      { name: "Standing Market", dateLabel: "Saturdays 9am–12pm" },
      today
    ),
    true
  );

  // Single-day market: past, same-day, future
  assert.strictEqual(eventTimeUtils.isStillOnCalendar({ date: "2026-08-20" }, today), false);
  assert.strictEqual(eventTimeUtils.isStillOnCalendar({ date: "2026-08-21" }, today), true);
  assert.strictEqual(eventTimeUtils.isStillOnCalendar({ date: "2026-08-22" }, today), true);

  // ISO datetime strings compare by calendar day
  assert.strictEqual(
    eventTimeUtils.isStillOnCalendar({ date: "2026-08-21T10:00:00-04:00" }, today),
    true
  );
  assert.strictEqual(
    eventTimeUtils.isStillOnCalendar({ date: "2026-08-20T23:59:59-04:00" }, today),
    false
  );

  // Multi-day market uses endDate when present
  assert.strictEqual(
    eventTimeUtils.isStillOnCalendar({ date: "2026-08-20", endDate: "2026-08-22" }, today),
    true
  );
  assert.strictEqual(
    eventTimeUtils.isStillOnCalendar({ date: "2026-08-20", endDate: "2026-08-21" }, today),
    true
  );
  assert.strictEqual(
    eventTimeUtils.isStillOnCalendar({ date: "2026-08-18", endDate: "2026-08-20" }, today),
    false
  );
  assert.strictEqual(
    eventTimeUtils.isStillOnCalendar(
      { date: "2026-08-20T10:00:00-04:00", endDate: "2026-08-22T16:00:00-04:00" },
      today
    ),
    true
  );

  // Blank endDate falls back to date
  assert.strictEqual(
    eventTimeUtils.isStillOnCalendar({ date: "2026-08-20", endDate: "   " }, today),
    false
  );
});

console.log(`\nevent-time-utils.test.js: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
