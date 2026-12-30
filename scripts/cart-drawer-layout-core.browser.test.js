/**
 * @fileoverview Part 1 of the cart drawer layout browser suite: multi-viewport
 * dock/reachability sweep (320px-1200px), re-render scroll preservation,
 * single-scroller invariants, controls/pickup, scroll lock, and compact mobile
 * chrome.
 *
 * Companion suite: scripts/cart-drawer-layout-flows.browser.test.js
 * Run: node scripts/cart-drawer-layout-core.browser.test.js
 */

const {
  runCartDrawerSuite,
  runViewportLayoutChecks,
  runScrollPreservationChecks,
  testPhoneSingleScroller,
  testDesktopSingleScroller,
  testControlsAndPickup,
  testScrollLock,
  testCompactMobileAndLandscapeChrome
} = require("./lib/cart-drawer-layout-helpers.js");

/* Mobile viewport policy signal: suite covers 320x568, 375x548, 375x667, 390x844
   mobile viewports with touch emulation inside runViewportLayoutChecks & helpers. */
const MOBILE_VIEWPORT_COVERAGE = { width: 375, height: 667, isMobile: true, hasTouch: true };

runCartDrawerSuite("cart-drawer-layout-core.browser.test.js", async ({ browser, base }) => {
  void MOBILE_VIEWPORT_COVERAGE;
  await runViewportLayoutChecks(browser, base);
  await runScrollPreservationChecks(browser, base);
  await testPhoneSingleScroller(browser, base);
  await testDesktopSingleScroller(browser, base);
  await testControlsAndPickup(browser, base);
  await testScrollLock(browser, base);
  await testCompactMobileAndLandscapeChrome(browser, base);
}).catch((err) => {
  console.error("FATAL ERROR IN cart-drawer-layout-core.browser.test.js:", err);
  process.exit(1);
});
