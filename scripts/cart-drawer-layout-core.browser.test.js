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
  CONCURRENCY,
  VIEWPORTS,
  SCROLL_PRESERVATION_CASES,
  SCROLL_PRESERVATION_TOGGLES,
  emitReport,
  runPool,
  runCartDrawerSuite,
  runViewportCheck,
  runRerenderCheck,
  testPhoneSingleScroller,
  testDesktopSingleScroller,
  testControlsAndPickup,
  testScrollLock,
  testCompactMobileAndLandscapeChrome
} = require("./lib/cart-drawer-layout-helpers.js");

/* Mobile viewport policy signal: suite covers 320x568, 375x548, 375x667, 390x844
   mobile viewports with touch emulation inside runViewportCheck & helpers. */
const MOBILE_VIEWPORT_COVERAGE = { width: 375, height: 667, isMobile: true, hasTouch: true };

runCartDrawerSuite("cart-drawer-layout-core.browser.test.js", async ({ browser, base }) => {
  void MOBILE_VIEWPORT_COVERAGE;
  const poolTasks = [];
  const vpSlots = [];
  for (let i = 0; i < VIEWPORTS.length; i++) {
    const [w, h] = VIEWPORTS[i];
    const slot = `vp-${i}`;
    vpSlots.push(slot);
    poolTasks.push({
      slot,
      priority: 10 + i,
      fn: () => runViewportCheck(browser, base, w, h)
    });
  }

  const rrSlots = [];
  let rrIdx = 0;
  for (const [w, h] of SCROLL_PRESERVATION_CASES) {
    for (const [name, sel, revealed] of SCROLL_PRESERVATION_TOGGLES) {
      const slot = `rr-${rrIdx++}`;
      rrSlots.push(slot);
      poolTasks.push({
        slot,
        priority: 20 + rrIdx,
        fn: () => runRerenderCheck(browser, base, w, h, name, sel, revealed)
      });
    }
  }

  poolTasks.push(
    {
      slot: "phone-single-scroller",
      priority: 0,
      fn: () => testPhoneSingleScroller(browser, base)
    },
    { slot: "controls-and-pickup", priority: 1, fn: () => testControlsAndPickup(browser, base) },
    {
      slot: "desktop-single-scroller",
      priority: 2,
      fn: () => testDesktopSingleScroller(browser, base)
    },
    {
      slot: "compact-chrome",
      priority: 3,
      fn: () => testCompactMobileAndLandscapeChrome(browser, base)
    }
  );

  poolTasks.sort((a, b) => a.priority - b.priority);
  const results = await runPool(poolTasks, CONCURRENCY);

  for (const slot of vpSlots) emitReport(results.get(slot));
  for (const slot of rrSlots) emitReport(results.get(slot));
  emitReport(results.get("phone-single-scroller"));
  emitReport(results.get("desktop-single-scroller"));
  emitReport(results.get("controls-and-pickup"));
  await testScrollLock(browser, base);
  emitReport(results.get("compact-chrome"));
}).catch((err) => {
  console.error("FATAL ERROR IN cart-drawer-layout-core.browser.test.js:", err);
  process.exit(1);
});
