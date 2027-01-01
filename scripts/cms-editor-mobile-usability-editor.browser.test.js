/**
 * @fileoverview Part 1 of the Sveltia CMS mobile typography & 44px touch-target
 * browser regression suite: mobile editor viewports, fulfillment mobile
 * ergonomics, desktop baseline, and journal switch parity.
 *
 * Companion suite: scripts/cms-editor-mobile-usability-overlays.browser.test.js
 * Run: node scripts/cms-editor-mobile-usability-editor.browser.test.js
 */

const {
  CONCURRENCY,
  IPHONE_SE_PORTRAIT,
  MOTO_G5_PORTRAIT,
  MOTO_G5_LANDSCAPE,
  withContexts,
  runPoolWithContexts,
  flushBufferedResults,
  runCmsUsabilitySuite,
  verifyMobileViewport,
  verifyFulfillmentMobileErgonomics,
  verifyDesktopBaseline,
  verifyJournalSwitchSidebarAndPreview
} = require("./lib/cms-editor-mobile-usability-helpers.js");

runCmsUsabilitySuite(
  "Sveltia CMS Mobile Typography & Editor Ergonomics Browser Test",
  async ({ browser, baseUrl, tree }) => {
    const allResults = [];

    // Group A (deadbeef1234): 8 tasks across CONCURRENCY (<= 2) isolated BrowserContexts.
    const groupATasks = [
      {
        order: 0,
        fn: (ctx, log) => verifyMobileViewport(ctx, baseUrl, tree, { width: 375, height: 812 }, log)
      },
      {
        order: 1,
        fn: (ctx, log) => verifyMobileViewport(ctx, baseUrl, tree, { width: 390, height: 844 }, log)
      },
      {
        order: 2,
        fn: (ctx, log) => verifyMobileViewport(ctx, baseUrl, tree, MOTO_G5_PORTRAIT, log)
      },
      {
        order: 3,
        fn: (ctx, log) => verifyMobileViewport(ctx, baseUrl, tree, MOTO_G5_LANDSCAPE, log)
      },
      {
        order: 4,
        fn: (ctx, log) =>
          verifyFulfillmentMobileErgonomics(ctx, baseUrl, tree, IPHONE_SE_PORTRAIT, log)
      },
      {
        order: 5,
        fn: (ctx, log) =>
          verifyFulfillmentMobileErgonomics(ctx, baseUrl, tree, MOTO_G5_PORTRAIT, log)
      },
      {
        order: 6,
        fn: (ctx, log) =>
          verifyFulfillmentMobileErgonomics(ctx, baseUrl, tree, MOTO_G5_LANDSCAPE, log)
      },
      {
        order: 7,
        fn: (ctx, log) => verifyDesktopBaseline(ctx, baseUrl, tree, log)
      }
    ];
    allResults.push(
      ...(await withContexts(browser, CONCURRENCY, (contexts) =>
        runPoolWithContexts(groupATasks, contexts)
      ))
    );

    if (allResults.some((r) => r.failed)) {
      const firstError = flushBufferedResults(allResults);
      throw firstError;
    }

    // Group C (journaloff1234 + journalon1234): isolated contexts, capped at CONCURRENCY (<= 2).
    {
      const logs = [];
      const log = (...args) => logs.push(args.join(" "));
      try {
        await verifyJournalSwitchSidebarAndPreview(browser, baseUrl, tree, log);
        allResults.push({ order: 8, logs, passed: true, failed: false, error: null });
      } catch (err) {
        allResults.push({ order: 8, logs, passed: false, failed: true, error: err });
      }
    }

    const firstError = flushBufferedResults(allResults);
    if (firstError) throw firstError;
  }
).catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
