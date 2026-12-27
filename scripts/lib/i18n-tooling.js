/**
 * @fileoverview Shared DOM skip rules, template matchers, Puppeteer surface
 * openers, and Node helpers for the i18n scripts.
 *
 * Three scripts (`scripts/extract-i18n-strings.js`,
 * `scripts/i18n-coverage-report.js`, and `scripts/i18n-new-strings.js`) used
 * to carry independent copies of these rules and helpers. Keeping them in one
 * place ensures that storefront markup updates, selector changes, and
 * `tpl.*` specificity filtering stay aligned across extraction, coverage
 * reporting, and new-string discovery.
 *
 * This module does NOT import `puppeteer` at load time so it stays safe to
 * require in browserless Node environments (e.g. CI's `qa` job with
 * `PUPPETEER_SKIP_DOWNLOAD=true`). Surface openers receive a Puppeteer `page`
 * instance from their caller.
 */

/* global document */

const fs = require("fs");
const path = require("path");
const { createStaticServer: createSiteServer, listenLoopback } = require("../serve.js");

const ROOT = path.resolve(__dirname, "..", "..");

/**
 * Canonical DOM skip rules mirroring `shouldSkipElement` in
 * `assets/js/translator.js`. Plain JSON-serializable data so Puppeteer scripts
 * can pass it directly into `page.evaluate(...)`.
 */
const DOM_SKIP_RULES = {
  tags: ["SCRIPT", "STYLE", "NOSCRIPT", "CODE", "PRE", "TEMPLATE"],
  classes: [
    "notranslate",
    "skiptranslate",
    "brand",
    "brand-word",
    "lang-selector-wrap",
    "lang-dropdown",
    "lang-toggle"
  ],
  ids: ["langSelectorWrap", "tawk-chat-container"]
};

/**
 * Pure predicate mirroring `shouldSkipElement` in `assets/js/translator.js`.
 *
 * @param {?Object} el DOM element (or element-like object).
 * @param {{tags?: !Array<string>, classes?: !Array<string>, ids?: !Array<string>}=} rules
 * @return {boolean}
 */
function shouldSkipElement(el, rules) {
  if (!el || el.nodeType !== 1) return false;
  const r = rules || DOM_SKIP_RULES;
  const tag = el.tagName ? String(el.tagName).toUpperCase() : "";
  if (r.tags && r.tags.indexOf(tag) !== -1) return true;
  if (r.ids && el.id && r.ids.indexOf(el.id) !== -1) return true;
  if (typeof el.getAttribute === "function" && el.getAttribute("translate") === "no") {
    return true;
  }
  if (el.classList && r.classes) {
    for (let i = 0; i < r.classes.length; i++) {
      if (el.classList.contains(r.classes[i])) return true;
    }
  }
  return false;
}

/**
 * Injects `shouldSkipElement` (bound to `DOM_SKIP_RULES`) onto
 * `window.__ylShouldSkipElement` on a Puppeteer page so `page.evaluate`
 * callbacks can reuse the canonical predicate without local copies.
 *
 * Uses a string expression so Puppeteer evaluates it via CDP `Runtime.evaluate`
 * without requiring `'unsafe-eval'` in the page's Content Security Policy.
 *
 * @param {!Object} page Puppeteer Page instance.
 * @return {!Promise<void>}
 */
async function installDomSkipHelper(page) {
  await page.evaluate(
    "(() => { const DOM_SKIP_RULES = " +
      JSON.stringify(DOM_SKIP_RULES) +
      "; " +
      shouldSkipElement.toString() +
      "; window.__ylShouldSkipElement = shouldSkipElement; })()"
  );
}

/**
 * True when a `tpl.*` template has enough literal text of its own to be worth
 * matching against. See `buildTemplateMatchers` for why that matters.
 *
 * @param {string} template
 * @return {boolean}
 */
function templateIsSpecificEnough(template) {
  const literal = template.replace(/\{\w+\}/g, "");
  if (literal.replace(/\s+/g, " ").trim().length >= 8) return true;
  /* Anchored at both ends by literal text, so it cannot swallow a sentence
     that merely contains the connective. */
  return !/^\{\w+\}/.test(template) && !/\{\w+\}$/.test(template);
}

/**
 * Compiles specific `tpl.*` phrases from `en.json` into regex matchers.
 *
 * Escapes the literal parts and turns each `{placeholder}` into a non-greedy
 * capture group. Broad templates that are placeholders either side of a short
 * connective (such as `tpl.variantFor` = `"{variant} for {product}"` or
 * `tpl.bundleVariantLabel` = `"{product} — {variant}"`) are skipped via
 * `templateIsSpecificEnough` so they cannot swallow unrelated untranslated
 * prose.
 *
 * @param {?Object<string, string>} enPhrases
 * @return {!Array<{key: string, regex: !RegExp}>}
 */
function buildTemplateMatchers(enPhrases) {
  const matchers = [];
  Object.keys(enPhrases || {}).forEach(function (key) {
    if (key.indexOf("tpl.") !== 0) return;
    const template = enPhrases[key];
    if (typeof template !== "string" || template.indexOf("{") === -1) return;
    if (!templateIsSpecificEnough(template)) return;
    const escaped = template.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = escaped.replace(/\\\{(\w+)\\\}/g, "(.+?)");
    try {
      matchers.push({ key: key, regex: new RegExp("^" + pattern + "$", "u") });
    } catch {
      /* An unbuildable pattern just means this key cannot be recognised here.
         It still fails loud in validateDictionaryCoverage if it is truly dead. */
    }
  });
  return matchers;
}

/**
 * Returns the first `tpl.*` key whose matcher accepts `text`, or `null`.
 *
 * @param {!Array<{key: string, regex: !RegExp}>} matchers
 * @param {string} text
 * @return {?string}
 */
function matchingTemplateKey(matchers, text) {
  for (let i = 0; i < matchers.length; i++) {
    if (matchers[i].regex.test(text)) return matchers[i].key;
  }
  return null;
}

/**
 * Resolves after `ms` milliseconds.
 *
 * @param {number} ms
 * @return {!Promise<void>}
 */
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Starts a loopback static server backed by `scripts/serve.js`, falling back
 * to an ephemeral port if `port` is already bound.
 *
 * @param {number} port
 * @param {string=} root Optional document root (defaults to repository root).
 * @return {!Promise<!import("http").Server>}
 */
function createStaticServer(port, root) {
  // serve.js's server, not a copy of path.join(ROOT, req.url): the copy that
  // lived in the scripts served /../../etc/passwd, /.git and node_modules and
  // had no symlink or Host check (red team, 2026-10-09).
  return listenLoopback(createSiteServer(root || ROOT), port, { fallbackToEphemeral: true });
}

/**
 * Reads and parses a JSON file if it exists, returning `null` otherwise.
 * Relative paths are resolved against `root` (defaulting to repository root).
 *
 * @param {string} rel Relative or absolute file path.
 * @param {string=} root Optional base directory for relative paths.
 * @return {?Object}
 */
function readJsonIfPresent(rel, root) {
  const base = root || ROOT;
  const p = path.isAbsolute(rel) ? rel : path.join(base, rel);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

/**
 * Opens the global search modal on a Puppeteer page and optionally dispatches
 * a search query into its input.
 *
 * @param {!Object} page Puppeteer Page instance.
 * @param {string=} query Optional query to type; omit for the idle modal state.
 * @return {!Promise<void>}
 */
async function openSearchModal(page, query) {
  await page.evaluate(() => {
    const btn = document.getElementById("globalSearchTrigger");
    if (btn) btn.click();
  });
  if (query === undefined || query === null) {
    await pause(500);
    return;
  }
  await pause(400);
  await page.evaluate((q) => {
    const input = document.querySelector(
      "#global-search-modal input[type='search'], #globalSearchInput"
    );
    if (input) {
      input.value = q;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }, query);
  await pause(700);
}

/**
 * Opens the apothecary quiz modal on a Puppeteer page.
 *
 * @param {!Object} page Puppeteer Page instance.
 * @return {!Promise<void>}
 */
async function openQuizModal(page) {
  await page.evaluate(() => {
    const btn = document.getElementById("open-apothecary-quiz-btn");
    if (btn) btn.click();
  });
  await pause(600);
}

module.exports = {
  DOM_SKIP_RULES: DOM_SKIP_RULES,
  shouldSkipElement: shouldSkipElement,
  installDomSkipHelper: installDomSkipHelper,
  templateIsSpecificEnough: templateIsSpecificEnough,
  buildTemplateMatchers: buildTemplateMatchers,
  matchingTemplateKey: matchingTemplateKey,
  openSearchModal: openSearchModal,
  openQuizModal: openQuizModal,
  createStaticServer: createStaticServer,
  pause: pause,
  readJsonIfPresent: readJsonIfPresent
};
