/**
 * @fileoverview Part 1 of the Sveltia CMS mobile typography & 44px touch-target
 * browser regression suite: mobile editor viewports, fulfillment mobile
 * ergonomics, desktop baseline, and journal switch parity.
 *
 * Companion suite: scripts/cms-editor-mobile-usability-overlays.browser.test.js
 * Run: node scripts/cms-editor-mobile-usability-editor.browser.test.js
 */

const {
  MOTO_G5_PORTRAIT,
  MOTO_G5_LANDSCAPE,
  runCmsUsabilitySuite,
  verifyMobileViewport,
  verifyFulfillmentMobileErgonomics,
  verifyDesktopBaseline,
  verifyJournalSwitchSidebarAndPreview
} = require("./lib/cms-editor-mobile-usability-helpers.js");

runCmsUsabilitySuite(
  "Sveltia CMS Mobile Typography & Editor Ergonomics Browser Test",
  async ({ browser, baseUrl, tree }) => {
    await verifyMobileViewport(browser, baseUrl, tree, { width: 375, height: 812 });
    await verifyMobileViewport(browser, baseUrl, tree, { width: 390, height: 844 });
    await verifyMobileViewport(browser, baseUrl, tree, MOTO_G5_PORTRAIT);
    await verifyMobileViewport(browser, baseUrl, tree, MOTO_G5_LANDSCAPE);
    await verifyFulfillmentMobileErgonomics(browser, baseUrl, tree, MOTO_G5_PORTRAIT);
    await verifyFulfillmentMobileErgonomics(browser, baseUrl, tree, MOTO_G5_LANDSCAPE);
    await verifyDesktopBaseline(browser, baseUrl, tree);
    await verifyJournalSwitchSidebarAndPreview(browser, baseUrl, tree);
  }
).catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
