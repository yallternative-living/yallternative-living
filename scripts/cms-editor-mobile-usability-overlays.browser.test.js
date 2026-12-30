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
  MOTO_G5_PORTRAIT,
  MOTO_G5_LANDSCAPE,
  buildPaginatedMockTree,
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
    try {
      await verifyCollectionListPublishDockClearance(browser, baseUrl, tree, {
        width: 375,
        height: 812
      });
      await verifyCollectionListPublishDockClearance(browser, baseUrl, tree, {
        width: 667,
        height: 375
      });
      await verifyCollectionListPublishDockClearance(browser, baseUrl, tree, MOTO_G5_PORTRAIT);
      await verifyCollectionListPublishDockClearance(browser, baseUrl, tree, MOTO_G5_LANDSCAPE);
      await verifyCoarseTabletOverlays(browser, baseUrl, tree, {
        width: 768,
        height: 1024,
        hasTouch: true,
        isMobile: true
      });
      await verifyCoarseTabletOverlays(browser, baseUrl, tree, {
        width: 820,
        height: 1180,
        hasTouch: true,
        isMobile: true
      });
      await verifyCoarseTabletOverlays(browser, baseUrl, tree, {
        width: 1024,
        height: 768,
        hasTouch: true,
        isMobile: true
      });
      // Hybrid tablets / touch laptops expose (pointer: fine) + (any-pointer: coarse) while
      // (pointer: coarse) is false. CDP touch emulation forces primaryPointerType to coarse in
      // headless Linux Chromium, so launch with Blink pointer flags (fine=4, coarse|fine=6)
      // without hasTouch:true to exercise the exact (any-pointer: coarse) media-query path.
      hybridBrowser = await launchBrowser({
        extraArgs: ["--blink-settings=primaryPointerType=4,availablePointerTypes=6"]
      });
      await verifyCoarseTabletOverlays(
        hybridBrowser,
        baseUrl,
        tree,
        { width: 820, height: 1180, hasTouch: false, isMobile: false },
        { hybridTouch: true }
      );
      await verifyCoarseTabletOverlays(
        hybridBrowser,
        baseUrl,
        tree,
        { width: 1024, height: 768, hasTouch: false, isMobile: false },
        { hybridTouch: true }
      );
      await hybridBrowser.close();
      hybridBrowser = null;

      await verifyLandscapePhoneDockAndDialog(browser, baseUrl, tree);
      await verifyLandscapePhoneDockAndDialog(browser, baseUrl, tree, MOTO_G5_LANDSCAPE);
      await verifyLandscapeTouchOverlays(browser, baseUrl, tree);

      const paginatedTree = buildPaginatedMockTree(tree, 28);
      await verifyPaginatedCollectionListOverlays(
        browser,
        baseUrl,
        paginatedTree,
        MOTO_G5_PORTRAIT,
        { expectTouchTargets: true }
      );
      await verifyPaginatedCollectionListOverlays(
        browser,
        baseUrl,
        paginatedTree,
        { width: 375, height: 812, isMobile: true, hasTouch: true },
        { expectTouchTargets: true }
      );
      await verifyPaginatedCollectionListOverlays(
        browser,
        baseUrl,
        paginatedTree,
        MOTO_G5_LANDSCAPE,
        { expectTouchTargets: true }
      );
      await verifyPaginatedCollectionListOverlays(
        browser,
        baseUrl,
        paginatedTree,
        { width: 768, height: 1024, hasTouch: true, isMobile: true },
        { expectTouchTargets: true }
      );
      await verifyPaginatedCollectionListOverlays(
        browser,
        baseUrl,
        paginatedTree,
        { width: 820, height: 1180, hasTouch: true, isMobile: true },
        { expectTouchTargets: true }
      );
      await verifyPaginatedCollectionListOverlays(
        browser,
        baseUrl,
        paginatedTree,
        { width: 1024, height: 768, hasTouch: true, isMobile: true },
        { expectTouchTargets: true }
      );
      await verifyPaginatedCollectionListOverlays(
        browser,
        baseUrl,
        paginatedTree,
        { width: 1280, height: 800 },
        { expectTouchTargets: false }
      );
    } finally {
      if (hybridBrowser) await hybridBrowser.close();
    }
  }
).catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
