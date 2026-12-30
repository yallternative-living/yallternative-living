#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Adversarial unit tests for assets/js/dispatch.js calendar
 * boundaries, federal postal holidays (including year-boundary observed New
 * Year's Day), custom/invalid dispatchCutoff values, cutoff transitions, and
 * weekend/multi-day holiday rollovers.
 *
 * Loads static fixture data from scripts/fixtures/catalog/content.json so
 * tests remain compliant with scripts/live-data-test-policy.test.js.
 *
 * Run: node scripts/dispatch-calendar.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const fixtureContent = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/content.json"), "utf8")
);
const dispatch = require(path.join(ROOT, "assets/js/dispatch.js"));

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err && err.message ? err.message : err}`);
  }
}

function withContent(contentOverride, fn) {
  const prev = globalThis.YL_CONTENT;
  globalThis.YL_CONTENT = contentOverride;
  try {
    return fn();
  } finally {
    if (prev === undefined) {
      delete globalThis.YL_CONTENT;
    } else {
      globalThis.YL_CONTENT = prev;
    }
  }
}

console.log("=== dispatch.js calendar & cutoff adversarial tests ===");

test("year-boundary observed New Year's Day (Fri Dec 31, 2027) is treated as a postal holiday", () => {
  // Jan 1, 2028 is a Saturday, so USPS observes New Year's Day on Friday Dec 31, 2027.
  const holidays2027 = dispatch.getPostalHolidays(2027);
  const holidays2028 = dispatch.getPostalHolidays(2028);
  assert.strictEqual(holidays2027["2027-12-31"], true, "2027 holidays include 2027-12-31");
  assert.strictEqual(
    holidays2028["2027-12-31"],
    undefined,
    "2028 holidays do not leak 2027-12-31 into the following year"
  );
  assert.strictEqual(
    dispatch.isBusinessDay(2027, 12, 31, 5),
    false,
    "Fri Dec 31, 2027 must not be a dispatch business day"
  );

  // 10:00 AM ET (15:00 UTC in EST) on Fri Dec 31, 2027 must not promise same-day shipping
  withContent(fixtureContent, () => {
    const status = dispatch.status(new Date("2027-12-31T15:00:00Z"));
    assert.strictEqual(status.shipsToday, false);
    assert.strictEqual(status.nextDispatchDayLabel, "Monday");
    assert.ok(
      status.message.includes("Ships Monday"),
      `Expected Monday dispatch message, got: ${status.message}`
    );
  });
});

test("non-holiday Dec 31 (Thu Dec 31, 2026) remains a normal dispatch business day", () => {
  // Jan 1, 2027 is a Friday, so Dec 31, 2026 is NOT an observed holiday.
  assert.strictEqual(dispatch.isBusinessDay(2026, 12, 31, 4), true);

  // 10:00 AM ET (15:00 UTC in EST) on Thu Dec 31, 2026 ships today
  withContent(fixtureContent, () => {
    const status = dispatch.status(new Date("2026-12-31T15:00:00Z"));
    assert.strictEqual(status.shipsToday, true);
    assert.strictEqual(status.nextDispatchDayLabel, "Today");
    assert.strictEqual(status.hoursRemaining, 3);
    assert.strictEqual(status.minutesRemaining, 59);
  });
});

test("Sunday New Year's Day observed on Monday Jan 2 rolls Friday post-cutoff to Tuesday", () => {
  // Jan 1, 2023 was a Sunday, observed on Monday Jan 2, 2023.
  assert.strictEqual(dispatch.getPostalHolidays(2023)["2023-01-02"], true);
  assert.strictEqual(dispatch.isBusinessDay(2023, 1, 2, 1), false);
  assert.strictEqual(dispatch.isBusinessDay(2023, 1, 3, 2), true);

  // Friday Dec 30, 2022 at 3:00 PM ET (20:00 UTC) -> skips Sat Dec 31, Sun Jan 1, Mon Jan 2 -> Tuesday
  withContent(fixtureContent, () => {
    const status = dispatch.status(new Date("2022-12-30T20:00:00Z"));
    assert.strictEqual(status.shipsToday, false);
    assert.strictEqual(status.nextDispatchDayLabel, "Tuesday");
  });
});

test("standard federal holidays (fixed-date observed and nth-weekday) are recognized in 2026", () => {
  const h2026 = dispatch.getPostalHolidays(2026);
  const expected2026 = [
    ["2026-01-01", 2026, 1, 1, 4], // New Year's Day (Thu)
    ["2026-01-19", 2026, 1, 19, 1], // MLK Day (3rd Mon Jan)
    ["2026-02-16", 2026, 2, 16, 1], // Presidents' Day (3rd Mon Feb)
    ["2026-05-25", 2026, 5, 25, 1], // Memorial Day (last Mon May)
    ["2026-06-19", 2026, 6, 19, 5], // Juneteenth (Fri)
    ["2026-07-03", 2026, 7, 3, 5], // Independence Day observed (Sat Jul 4 -> Fri Jul 3)
    ["2026-09-07", 2026, 9, 7, 1], // Labor Day (1st Mon Sep)
    ["2026-10-12", 2026, 10, 12, 1], // Columbus / Indigenous Peoples' Day (2nd Mon Oct)
    ["2026-11-11", 2026, 11, 11, 3], // Veterans Day (Wed)
    ["2026-11-26", 2026, 11, 26, 4], // Thanksgiving (4th Thu Nov)
    ["2026-12-25", 2026, 12, 25, 5] // Christmas (Fri)
  ];

  assert.strictEqual(Object.keys(h2026).length, 11, "11 USPS federal holidays in 2026");
  for (const [isoKey, y, m, d, wd] of expected2026) {
    assert.strictEqual(h2026[isoKey], true, `Expected ${isoKey} in 2026 holidays`);
    assert.strictEqual(
      dispatch.isBusinessDay(y, m, d, wd),
      false,
      `${isoKey} must not be a business day`
    );
  }

  // Ordinary weekdays around holidays remain business days
  assert.strictEqual(dispatch.isBusinessDay(2026, 7, 2, 4), true, "Thu Jul 2, 2026 is open");
  assert.strictEqual(
    dispatch.isBusinessDay(2026, 11, 27, 5),
    true,
    "Fri after Thanksgiving is open"
  );
  // Weekends are never business days
  assert.strictEqual(dispatch.isBusinessDay(2026, 7, 4, 6), false, "Saturday is closed");
  assert.strictEqual(dispatch.isBusinessDay(2026, 7, 5, 0), false, "Sunday is closed");
});

test("dispatchCutoff reads fixture content.json and handles custom valid inputs", () => {
  withContent(fixtureContent, () => {
    const fromFixture = dispatch.cutoff();
    assert.strictEqual(fromFixture.hour, fixtureContent.site.dispatch.cutoffHour);
    assert.strictEqual(fromFixture.minute, fixtureContent.site.dispatch.cutoffMinute);
    assert.strictEqual(fromFixture.label, "2 PM ET");
  });

  assert.deepStrictEqual(dispatch.cutoff({ cutoffHour: 9, cutoffMinute: 30 }), {
    hour: 9,
    minute: 30,
    label: "9:30 AM ET"
  });
  assert.deepStrictEqual(dispatch.cutoff({ cutoffHour: 0, cutoffMinute: 0 }), {
    hour: 0,
    minute: 0,
    label: "12 AM ET"
  });
  assert.deepStrictEqual(dispatch.cutoff({ cutoffHour: 12, cutoffMinute: 5 }), {
    hour: 12,
    minute: 5,
    label: "12:05 PM ET"
  });
  assert.deepStrictEqual(dispatch.cutoff({ cutoffHour: 23, cutoffMinute: 59 }), {
    hour: 23,
    minute: 59,
    label: "11:59 PM ET"
  });
  // Numeric strings and fractional values are floored
  assert.deepStrictEqual(dispatch.cutoff({ cutoffHour: "15.9", cutoffMinute: "45.7" }), {
    hour: 15,
    minute: 45,
    label: "3:45 PM ET"
  });
});

test("dispatchCutoff falls back to 2 PM ET on invalid, out-of-range, or boolean inputs", () => {
  const invalidCases = [
    { cutoffHour: "", cutoffMinute: "" },
    { cutoffHour: null, cutoffMinute: null },
    { cutoffHour: undefined, cutoffMinute: undefined },
    { cutoffHour: true, cutoffMinute: false },
    { cutoffHour: -1, cutoffMinute: -5 },
    { cutoffHour: 24, cutoffMinute: 60 },
    { cutoffHour: NaN, cutoffMinute: Infinity },
    { cutoffHour: "noon", cutoffMinute: "thirty" }
  ];

  for (const cfg of invalidCases) {
    const res = dispatch.cutoff(cfg);
    assert.strictEqual(res.hour, 14, `hour fallback for ${JSON.stringify(cfg)}`);
    assert.strictEqual(res.minute, 0, `minute fallback for ${JSON.stringify(cfg)}`);
    assert.strictEqual(res.label, "2 PM ET", `label fallback for ${JSON.stringify(cfg)}`);
  }

  // Invalid global content also falls back safely
  withContent({ site: { dispatch: { cutoffHour: 99, cutoffMinute: -1 } } }, () => {
    const res = dispatch.cutoff();
    assert.strictEqual(res.hour, 14);
    assert.strictEqual(res.minute, 0);
  });
});

test("calculateDispatchStatus handles exact before/at/after cutoff transitions across EST and EDT", () => {
  // Wed Feb 11, 2026 (EST = UTC-5) with default 2:00 PM ET cutoff (19:00 UTC)
  withContent(fixtureContent, () => {
    // 1:59:30 PM ET -> 0h 0m 29s remaining, ships today
    const justBefore = dispatch.status(new Date("2026-02-11T18:59:30Z"));
    assert.strictEqual(justBefore.shipsToday, true);
    assert.strictEqual(justBefore.hoursRemaining, 0);
    assert.strictEqual(justBefore.minutesRemaining, 0);
    assert.strictEqual(justBefore.secondsRemaining, 29);
    assert.strictEqual(justBefore.nextDispatchDayLabel, "Today");

    // 2:00:00 PM ET -> cutoff reached, ships Tomorrow (Thu Feb 12)
    const atCutoff = dispatch.status(new Date("2026-02-11T19:00:00Z"));
    assert.strictEqual(atCutoff.shipsToday, false);
    assert.strictEqual(atCutoff.nextDispatchDayLabel, "Tomorrow");
    assert.strictEqual(atCutoff.cutoffLabel, "2 PM ET");
  });

  // Wed Jul 8, 2026 (EDT = UTC-4) with custom 11:30 AM ET cutoff (15:30 UTC)
  const customContent = { site: { dispatch: { cutoffHour: 11, cutoffMinute: 30 } } };
  withContent(customContent, () => {
    // 10:15:10 AM EDT (14:15:10 UTC) -> 1h 14m 49s remaining
    const beforeEdt = dispatch.status(new Date("2026-07-08T14:15:10Z"));
    assert.strictEqual(beforeEdt.shipsToday, true);
    assert.strictEqual(beforeEdt.hoursRemaining, 1);
    assert.strictEqual(beforeEdt.minutesRemaining, 14);
    assert.strictEqual(beforeEdt.secondsRemaining, 49);

    // 11:30:00 AM EDT (15:30:00 UTC) -> ships Tomorrow
    const afterEdt = dispatch.status(new Date("2026-07-08T15:30:00Z"));
    assert.strictEqual(afterEdt.shipsToday, false);
    assert.strictEqual(afterEdt.nextDispatchDayLabel, "Tomorrow");
    assert.strictEqual(afterEdt.cutoffLabel, "11:30 AM ET");
  });
});

test("calculateDispatchStatus handles weekend and multi-day holiday rollovers", () => {
  withContent(fixtureContent, () => {
    // Friday Feb 13, 2026 at 3:00 PM ET (before Presidents' Day Mon Feb 16) -> rolls to Tuesday
    const friBeforeMonHoliday = dispatch.status(new Date("2026-02-13T20:00:00Z"));
    assert.strictEqual(friBeforeMonHoliday.shipsToday, false);
    assert.strictEqual(friBeforeMonHoliday.nextDispatchDayLabel, "Tuesday");

    // Saturday Feb 14, 2026 at 10:00 AM ET (before Presidents' Day Mon Feb 16) -> rolls to Tuesday
    const satBeforeMonHoliday = dispatch.status(new Date("2026-02-14T15:00:00Z"));
    assert.strictEqual(satBeforeMonHoliday.shipsToday, false);
    assert.strictEqual(satBeforeMonHoliday.nextDispatchDayLabel, "Tuesday");

    // Thursday Dec 30, 2027 at 3:00 PM ET (before observed NYD Fri Dec 31 + weekend) -> rolls to Monday
    const thuBeforeObservedNyd = dispatch.status(new Date("2027-12-30T20:00:00Z"));
    assert.strictEqual(thuBeforeObservedNyd.shipsToday, false);
    assert.strictEqual(thuBeforeObservedNyd.nextDispatchDayLabel, "Monday");

    // Normal Friday Feb 6, 2026 at 3:00 PM ET -> rolls to Monday
    const normalFridayAfter = dispatch.status(new Date("2026-02-06T20:00:00Z"));
    assert.strictEqual(normalFridayAfter.shipsToday, false);
    assert.strictEqual(normalFridayAfter.nextDispatchDayLabel, "Monday");

    // Thanksgiving Thu Nov 26, 2026 at 10:00 AM ET -> ships Tomorrow (Fri Nov 27 is open)
    const thanksgiving = dispatch.status(new Date("2026-11-26T15:00:00Z"));
    assert.strictEqual(thanksgiving.shipsToday, false);
    assert.strictEqual(thanksgiving.nextDispatchDayLabel, "Tomorrow");
  });
});

console.log(`\ndispatch-calendar.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
