/**
 * @fileoverview Wide-viewport partition (768/1024/1440px) of the text-layout
 * browser suite. Enforces ORPHAN_BUDGET = 0 so combined orphan budget across
 * narrow (1) and wide (0) stays strictly 1.
 *
 * Run: node scripts/text-layout-wide.browser.test.js
 */

const { runTextLayout } = require("./text-layout-check.js");
const { emitWorkflowError } = require("./lib/gh-annotations.js");

const ORPHAN_BUDGET = 0;
const VIEWPORTS = [
  { width: 768, height: 900 },
  { width: 1024, height: 900 },
  { width: 1440, height: 900 }
];

runTextLayout({
  viewports: VIEWPORTS,
  orphanBudget: ORPHAN_BUDGET,
  suiteName: "text-layout-wide.browser.test.js"
}).catch((err) => {
  console.error("FATAL ERROR IN text-layout-wide.browser.test.js:", err);
  emitWorkflowError(
    "Text-layout gate failed",
    `Page: site-wide - Fatal error: ${err && err.message ? err.message : String(err)}`
  );
  process.exit(1);
});
