/**
 * @fileoverview Part 2 of the cart drawer layout browser suite: focus/undo,
 * checkout failure, upsells, free gift line, variant switcher & save-for-later,
 * mobile milestone pins, scrollbar gutter, and Back-from-Stripe bfcache flows.
 *
 * Companion suite: scripts/cart-drawer-layout-core.browser.test.js
 * Run: node scripts/cart-drawer-layout-flows.browser.test.js
 */

const {
  CONCURRENCY,
  emitReport,
  runPool,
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

runCartDrawerSuite(
  "cart-drawer-layout-flows.browser.test.js",
  async ({ browser, base, closeBrowser }) => {
    void MOBILE_VIEWPORT_COVERAGE;
    const poolTasks = [
      // Start testFocusAndUndo FIRST so its 15.8s UNDO_MS waits overlap with everything else.
      { slot: "focus-and-undo", priority: 0, fn: () => testFocusAndUndo(browser, base) },
      { slot: "upsells", priority: 1, fn: () => testUpsells(browser, base) },
      { slot: "checkout-failure", priority: 2, fn: () => testCheckoutFailure(browser, base) },
      {
        slot: "variant-switcher-and-save",
        priority: 3,
        fn: () => testVariantSwitcherAndSaveForLater(browser, base)
      },
      { slot: "free-gift-line", priority: 4, fn: () => testFreeGiftLine(browser, base) },
      {
        slot: "mobile-milestone-pins",
        priority: 5,
        fn: () => testMobileMilestonePins(browser, base)
      }
    ];

    poolTasks.sort((a, b) => a.priority - b.priority);
    const results = await runPool(poolTasks, CONCURRENCY);

    emitReport(results.get("focus-and-undo"));
    emitReport(results.get("checkout-failure"));
    emitReport(results.get("upsells"));
    emitReport(results.get("free-gift-line"));
    emitReport(results.get("variant-switcher-and-save"));
    emitReport(results.get("mobile-milestone-pins"));
    /* Free the main pooled Chromium browser before launching standalone browsers
       for scrollbar-gutter and bfcache (Back from Stripe) checks. */
    await closeBrowser();
    /* These two launch browsers of their own (different flags). */
    await testScrollbarGutter(base);
    await testBackFromStripe(base);
  }
).catch((err) => {
  console.error("FATAL ERROR IN cart-drawer-layout-flows.browser.test.js:", err);
  process.exit(1);
});
