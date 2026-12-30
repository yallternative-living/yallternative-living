/**
 * @fileoverview Part 2 of the Sveltia CMS mobile typography & 44px touch-target
 * browser regression suite: collection list publish dock clearance, landscape
 * phone dock/dialogs, coarse tablet overlays, hybrid touch laptop overlays,
 * landscape touch overlays, and paginated collection list overlays.
 *
 * Companion suite: scripts/cms-editor-mobile-usability-editor.browser.test.js
 * Run: node scripts/cms-editor-mobile-usability-overlays.browser.test.js
 */

const {
  CONCURRENCY,
  MOTO_G5_PORTRAIT,
  MOTO_G5_LANDSCAPE,
  buildPaginatedMockTree,
  withContexts,
  runPoolWithContexts,
  flushBufferedResults,
  runCmsUsabilitySuite,
  verifyCollectionListPublishDockClearance,
  verifyCoarseTabletOverlays,
  verifyLandscapePhoneDockAndDialog,
  verifyLandscapeTouchOverlays,
  verifyPaginatedCollectionListOverlays
} = require("./lib/cms-editor-mobile-usability-helpers.js");

runCmsUsabilitySuite(
  "Sveltia CMS Dock, Tablet & Paginated Overlay Browser Test",
  async ({ browser, baseUrl, tree, launchBrowser }) => {
    let hybridBrowser;
    const allResults = [];
    try {
      // Group A (deadbeef1234): 10 tasks across CONCURRENCY (<= 2) isolated BrowserContexts.
      const groupATasks = [
        {
          order: 0,
          fn: (ctx, log) =>
            verifyCollectionListPublishDockClearance(
              ctx,
              baseUrl,
              tree,
              { width: 375, height: 812 },
              log
            )
        },
        {
          order: 1,
          fn: (ctx, log) =>
            verifyCollectionListPublishDockClearance(
              ctx,
              baseUrl,
              tree,
              { width: 667, height: 375 },
              log
            )
        },
        {
          order: 2,
          fn: (ctx, log) =>
            verifyCollectionListPublishDockClearance(ctx, baseUrl, tree, MOTO_G5_PORTRAIT, log)
        },
        {
          order: 3,
          fn: (ctx, log) =>
            verifyCollectionListPublishDockClearance(ctx, baseUrl, tree, MOTO_G5_LANDSCAPE, log)
        },
        {
          order: 4,
          fn: (ctx, log) =>
            verifyCoarseTabletOverlays(
              ctx,
              baseUrl,
              tree,
              { width: 768, height: 1024, hasTouch: true, isMobile: true },
              { log }
            )
        },
        {
          order: 5,
          fn: (ctx, log) =>
            verifyCoarseTabletOverlays(
              ctx,
              baseUrl,
              tree,
              { width: 820, height: 1180, hasTouch: true, isMobile: true },
              { log }
            )
        },
        {
          order: 6,
          fn: (ctx, log) =>
            verifyCoarseTabletOverlays(
              ctx,
              baseUrl,
              tree,
              { width: 1024, height: 768, hasTouch: true, isMobile: true },
              { log }
            )
        },
        {
          order: 9,
          fn: (ctx, log) => verifyLandscapePhoneDockAndDialog(ctx, baseUrl, tree, undefined, log)
        },
        {
          order: 10,
          fn: (ctx, log) =>
            verifyLandscapePhoneDockAndDialog(ctx, baseUrl, tree, MOTO_G5_LANDSCAPE, log)
        },
        {
          order: 11,
          fn: (ctx, log) => verifyLandscapeTouchOverlays(ctx, baseUrl, tree, log)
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

      // Group B (paginatedbeef5678): 7 tasks across CONCURRENCY (<= 2) isolated BrowserContexts.
      const paginatedTree = buildPaginatedMockTree(tree, 28);
      const groupBTasks = [
        {
          order: 12,
          fn: (ctx, log) =>
            verifyPaginatedCollectionListOverlays(ctx, baseUrl, paginatedTree, MOTO_G5_PORTRAIT, {
              expectTouchTargets: true,
              log
            })
        },
        {
          order: 13,
          fn: (ctx, log) =>
            verifyPaginatedCollectionListOverlays(
              ctx,
              baseUrl,
              paginatedTree,
              { width: 375, height: 812, isMobile: true, hasTouch: true },
              { expectTouchTargets: true, log }
            )
        },
        {
          order: 14,
          fn: (ctx, log) =>
            verifyPaginatedCollectionListOverlays(ctx, baseUrl, paginatedTree, MOTO_G5_LANDSCAPE, {
              expectTouchTargets: true,
              log
            })
        },
        {
          order: 15,
          fn: (ctx, log) =>
            verifyPaginatedCollectionListOverlays(
              ctx,
              baseUrl,
              paginatedTree,
              { width: 768, height: 1024, hasTouch: true, isMobile: true },
              { expectTouchTargets: true, log }
            )
        },
        {
          order: 16,
          fn: (ctx, log) =>
            verifyPaginatedCollectionListOverlays(
              ctx,
              baseUrl,
              paginatedTree,
              { width: 820, height: 1180, hasTouch: true, isMobile: true },
              { expectTouchTargets: true, log }
            )
        },
        {
          order: 17,
          fn: (ctx, log) =>
            verifyPaginatedCollectionListOverlays(
              ctx,
              baseUrl,
              paginatedTree,
              { width: 1024, height: 768, hasTouch: true, isMobile: true },
              { expectTouchTargets: true, log }
            )
        },
        {
          order: 18,
          fn: (ctx, log) =>
            verifyPaginatedCollectionListOverlays(
              ctx,
              baseUrl,
              paginatedTree,
              { width: 1280, height: 800 },
              { expectTouchTargets: false, log }
            )
        }
      ];
      allResults.push(
        ...(await withContexts(browser, CONCURRENCY, (contexts) =>
          runPoolWithContexts(groupBTasks, contexts)
        ))
      );

      if (allResults.some((r) => r.failed)) {
        const firstError = flushBufferedResults(allResults);
        throw firstError;
      }

      // Hybrid tablets / touch laptops expose (pointer: fine) + (any-pointer: coarse) while
      // (pointer: coarse) is false. CDP touch emulation forces primaryPointerType to coarse in
      // headless Linux Chromium, so launch with Blink pointer flags (fine=4, coarse|fine=6)
      // without hasTouch:true to exercise the exact (any-pointer: coarse) media-query path.
      hybridBrowser = await launchBrowser({
        extraArgs: ["--blink-settings=primaryPointerType=4,availablePointerTypes=6"]
      });
      try {
        const hybridTasks = [
          {
            order: 7,
            fn: (ctx, log) =>
              verifyCoarseTabletOverlays(
                ctx,
                baseUrl,
                tree,
                { width: 820, height: 1180, hasTouch: false, isMobile: false },
                { hybridTouch: true, log }
              )
          },
          {
            order: 8,
            fn: (ctx, log) =>
              verifyCoarseTabletOverlays(
                ctx,
                baseUrl,
                tree,
                { width: 1024, height: 768, hasTouch: false, isMobile: false },
                { hybridTouch: true, log }
              )
          }
        ];
        allResults.push(
          ...(await withContexts(hybridBrowser, CONCURRENCY, (contexts) =>
            runPoolWithContexts(hybridTasks, contexts)
          ))
        );
      } finally {
        await hybridBrowser.close();
        hybridBrowser = null;
      }

      const firstError = flushBufferedResults(allResults);
      if (firstError) throw firstError;
    } finally {
      if (hybridBrowser) await hybridBrowser.close();
    }
  }
).catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
