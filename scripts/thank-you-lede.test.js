/**
 * @fileoverview Pins every nextStepsLede() fallback in assets/js/thank-you.js
 * to the English dictionary and the runtime manifest.
 *
 * utils.tr() returns the en.json value whenever the key exists, so a fallback
 * that drifts from en.json is dead code in English: the shopper keeps reading
 * the old sentence and nothing fails. The dictionary coverage gate cannot see
 * that drift, because it only checks that each manifest `verify` fragment still
 * appears somewhere in the script. That is exactly how
 * thankYou.ledeWorkshopCovered went stale on 2026-12-27 while every gate stayed
 * green.
 *
 * This walks every branch of nextStepsLede() (pickup / workshop / digital /
 * ship, paid or gift-card-covered, with or without the detail cards) and
 * asserts, per key:
 *   - the JS fallback equals the en.json value,
 *   - the runtime manifest `text` equals the en.json value,
 *   - every manifest `verify` fragment is literally present in thank-you.js,
 *   - es.json carries a non-empty value that differs from the English.
 *
 * Node-only and offline: the function is lifted out of thank-you.js and run
 * in a vm context with a stub tr() that hands back the key and the fallback.
 *
 * Run: node scripts/thank-you-lede.test.js
 */

"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");

let passed = 0;
let failed = 0;
function assert(condition, label, detail) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error("  ✗ " + label + (detail ? "\n      " + detail : ""));
  }
}

function finish() {
  console.log("\nthank-you-lede.test.js: " + passed + " passed, " + failed + " failed");
  process.exit(failed ? 1 : 0);
}

console.log("Running thank-you nextStepsLede() dictionary pins...\n");

const src = fs.readFileSync(path.join(ROOT, "assets/js/thank-you.js"), "utf8");
const start = src.indexOf("function nextStepsLede(");
const end = src.indexOf("function showTimelineFor(", start);
assert(
  start !== -1 && end > start,
  "thank-you.js defines nextStepsLede() followed by showTimelineFor()"
);
if (start === -1 || end <= start) finish();

const en = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/en.json"), "utf8")
).phrases;
const es = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/es.json"), "utf8")
).phrases;
const manifest = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/i18n-runtime-strings.json"), "utf8")
);
const entries = manifest.strings || [];
assert(entries.length > 0, "the runtime manifest declares strings");

const sandbox = {
  tr: function (key, vars, fallback) {
    return { key: key, fallback: fallback };
  }
};
const nextStepsLede = vm.runInNewContext(src.slice(start, end) + "\nnextStepsLede;", sandbox, {
  filename: "thank-you.js#nextStepsLede"
});
assert(typeof nextStepsLede === "function", "nextStepsLede() can be lifted out of thank-you.js");
if (typeof nextStepsLede !== "function") finish();

const results = [];
["pickup", "workshop", "digital", "ship"].forEach(function (kind) {
  [false, true].forEach(function (covered) {
    const detailOptions = kind === "pickup" || kind === "workshop" ? [false, true] : [false];
    detailOptions.forEach(function (details) {
      results.push(
        nextStepsLede(kind, covered, kind === "pickup" && details, kind === "workshop" && details)
      );
    });
  });
});

/* Assert the subject before asserting over it: 4 kinds x paid/covered, with the
   detail-card variants for pickup and workshop, is 12 distinct keys. */
const keys = results.map(function (r) {
  return r.key;
});
assert(results.length === 12, "nextStepsLede() has 12 branch combinations", results.length);
assert(
  new Set(keys).size === 12,
  "every branch combination resolves to its own dictionary key",
  keys.join(", ")
);

results.forEach(function (r) {
  const key = r.key;
  const english = en[key];
  assert(typeof english === "string" && english.length > 0, key + " exists in en.json");
  assert(
    r.fallback === english,
    key + ": thank-you.js fallback equals en.json",
    "JS: " + JSON.stringify(r.fallback) + "\n      EN: " + JSON.stringify(english)
  );

  const entry = entries.find(function (e) {
    return e.key === key;
  });
  assert(Boolean(entry), key + " is declared in i18n-runtime-strings.json");
  if (entry) {
    assert(
      entry.text === english,
      key + ": manifest text equals en.json",
      "MANIFEST: " + JSON.stringify(entry.text)
    );
    const fragments = entry.verify || [];
    assert(fragments.length > 0, key + ": manifest declares verify fragments");
    fragments.forEach(function (fragment) {
      assert(
        src.indexOf(fragment) !== -1,
        key + ": verify fragment is present in thank-you.js",
        JSON.stringify(fragment)
      );
    });
  }

  const spanish = es[key];
  assert(
    typeof spanish === "string" && spanish.trim().length > 0 && spanish !== english,
    key + ": es.json has a translated value"
  );
});

finish();
