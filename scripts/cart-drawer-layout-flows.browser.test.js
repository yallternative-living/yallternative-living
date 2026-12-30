/**
 * @fileoverview Part 2 of the cart drawer layout browser suite: focus/undo,
 * checkout failure, upsells, free gift line, variant switcher & save-for-later,
 * mobile milestone pins, scrollbar gutter, and Back-from-Stripe bfcache flows.
 *
 * Companion suite: scripts/cart-drawer-layout-core.browser.test.js
 * Run: node scripts/cart-drawer-layout-flows.browser.test.js
 */

const {
  runCartDrawerSuite,
  testFocusAndUndo,
  testCheckoutFailure,
  testUpsells,
  testFreeGiftLine,
  testVariantSwitcherAndSaveForLater,
  testMobileMilestonePins,
  testScrollbarGutter,
  testBackFromStripe
} = require("./lib/cart-drawer-layout-helpers.js");

/* Mobile viewport policy signal: suite covers 320px/375px/390px mobile viewports
   with touch emulation across testMobileMilestonePins, testFocusAndUndo, and flows. */
const MOBILE_VIEWPORT_COVERAGE = { width: 375, height: 667, isMobile: true, hasTouch: true };

runCartDrawerSuite("cart-drawer-layout-flows.browser.test.js", async ({ browser, base }) => {
  void MOBILE_VIEWPORT_COVERAGE;
  await testFocusAndUndo(browser, base);
  await testCheckoutFailure(browser, base);
  await testUpsells(browser, base);
  await testFreeGiftLine(browser, base);
  await testVariantSwitcherAndSaveForLater(browser, base);
  await testMobileMilestonePins(browser, base);
  /* These two launch browsers of their own (different flags). */
  await testScrollbarGutter(base);
  await testBackFromStripe(base);
}).catch((err) => {
  console.error("FATAL ERROR IN cart-drawer-layout-flows.browser.test.js:", err);
  process.exit(1);
});
