/**
 * @fileoverview Shared search fixture catalog loader for Node search test suites.
 *
 * Loads fixed copies of `products.json`, `events.json`, `search-data.js`, and
 * `assets/js/main.js` so search unit/stress suites stay deterministic across
 * live CMS edits (see `scripts/fixtures/catalog/README.md`).
 */

"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const FIXTURES_DIR = path.join(ROOT, "scripts", "fixtures", "catalog");
const SEARCH_DATA_PATH = path.join(FIXTURES_DIR, "search-data.js");
const MAIN_JS_PATH = path.join(ROOT, "assets", "js", "main.js");

const rawFixtureProducts = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, "products.json"), "utf8")
);
const rawFixtureEvents = JSON.parse(
  fs.readFileSync(path.join(FIXTURES_DIR, "events.json"), "utf8")
);

/**
 * Seed isolated fixture catalog globals (`YL_PRODUCTS`, `YL_EVENTS`) onto the
 * target mock window via `structuredClone`, load `search-data.js`, and require
 * `assets/js/main.js`.
 *
 * @param {object} [targetWindow=global.window]
 * @returns {{ mainJs: object, products: object, events: object }}
 */
function loadSearchFixtures(targetWindow = global.window) {
  if (!targetWindow || typeof targetWindow !== "object") {
    throw new Error(
      "loadSearchFixtures requires a target mock window (call installMockDomGlobals first)."
    );
  }

  const products = structuredClone(rawFixtureProducts);
  const events = structuredClone(rawFixtureEvents);
  targetWindow.YL_PRODUCTS = products;
  targetWindow.YL_EVENTS = events;
  targetWindow.YL_EVENTS_PAST = Array.isArray(events.past) ? events.past.slice() : [];

  if (!targetWindow.YL_SEARCH_INDEX) {
    delete require.cache[require.resolve(SEARCH_DATA_PATH)];
  }
  require(SEARCH_DATA_PATH);
  const mainJs = require(MAIN_JS_PATH);

  return { mainJs, products, events };
}

module.exports = {
  loadSearchFixtures
};
