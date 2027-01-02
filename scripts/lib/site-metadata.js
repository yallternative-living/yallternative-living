"use strict";

/**
 * @fileoverview Shared pure metadata helpers and canonical top-level HTML page
 * list for build, QA, OG card generation, and smoke-test scripts.
 *
 * Zero dependencies: several test harnesses copy the repository without
 * node_modules and run scripts/build-site-data.js directly.
 */

/**
 * Escapes the full set of HTML-significant characters (&, <, >, ", ', `).
 * Runs on data pulled from assets/data/*.json (editable via Sveltia CMS)
 * and lands in both text nodes and attribute values (meta content="...",
 * href="...", og:* tags), so quotes and backticks must be escaped too.
 *
 * @param {*} s Raw input value to escape.
 * @return {string} Escaped HTML string safe for text and attribute interpolation.
 */
function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/`/g, "&#96;");
}

/**
 * Extracts the image path from either a legacy string entry or a paired
 * `{ photo, alt }` gallery object in `product.images`.
 *
 * @param {string|!Object|null|undefined} item Gallery entry.
 * @return {string} Trimmed image path or empty string.
 */
function productImageSrc(item) {
  if (typeof item === "string") return item.trim();
  if (item && typeof item === "object" && typeof item.photo === "string") {
    return item.photo.trim();
  }
  return "";
}

/**
 * Truncates text at a word boundary to fit within search engine meta
 * description limits (<=155 characters by default).
 *
 * @param {?string} text Raw descriptive text to truncate.
 * @param {number=} maxLen Maximum allowable character length (defaults to 155).
 * @return {string} Cleanly truncated text ending with an ellipsis if shortened.
 */
function truncateForMeta(text, maxLen) {
  const limit = maxLen || 155;
  const clean = String(text == null ? "" : text)
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= limit) return clean;
  const slice = clean.slice(0, limit - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const base = lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
  return base.replace(/[\s,;:.!?-]+$/, "") + "\u2026";
}

/**
 * Canonical list of top-level HTML pages that share the standard site chrome
 * (header, footer, Tawk block, search modal, Umami marker).
 * Frozen so callers cannot mutate the shared list.
 */
const TOP_PAGES = Object.freeze([
  "index.html",
  "shop.html",
  "about.html",
  "contact.html",
  "events.html",
  "faq.html",
  "privacy.html",
  "terms.html",
  "policies.html",
  "404.html",
  "thank-you.html",
  "welcome.html",
  "journal.html",
  "reviews.html",
  "orders.html",
  "safety.html",
  "wholesale.html",
  "ingredients.html"
]);

module.exports = {
  escapeHtml,
  truncateForMeta,
  productImageSrc,
  TOP_PAGES
};
