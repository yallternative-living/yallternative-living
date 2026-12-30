/**
 * @fileoverview Narrow-viewport partition (320/375/430px) of the text-layout
 * browser suite. Carries the sole orphan budget (ORPHAN_BUDGET = 1 for
 * /orders.html at 430px); the wide-viewport partition enforces ORPHAN_BUDGET = 0.
 *
 * Run: node scripts/text-layout-narrow.browser.test.js
 */

const { runTextLayout } = require("./text-layout-check.js");
const { emitWorkflowError } = require("./lib/gh-annotations.js");

const ORPHAN_BUDGET = 1;
const VIEWPORTS = [
  { width: 320, height: 900 },
  { width: 375, height: 900 },
  { width: 430, height: 900 }
];

runTextLayout({
  viewports: VIEWPORTS,
  orphanBudget: ORPHAN_BUDGET,
  suiteName: "text-layout-narrow.browser.test.js"
}).catch((err) => {
  console.error("FATAL ERROR IN text-layout-narrow.browser.test.js:", err);
  emitWorkflowError(
    "Text-layout gate failed",
    `Page: site-wide - Fatal error: ${err && err.message ? err.message : String(err)}`
  );
  process.exit(1);
});
