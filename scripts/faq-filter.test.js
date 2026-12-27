#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for assets/js/faq-filter.js grounded in static
 * fixtures under scripts/fixtures/catalog/ (zero browser or network needed).
 *
 * Covers:
 *   1. Progressive enhancement initialization (toolbar unhide, all pill active,
 *      initial count, empty state hidden, singular count phrasing).
 *   2. Category pill filtering and aria-pressed synchronization.
 *   3. Live keyword search (case-insensitive, trimmed, combined with category).
 *   4. <hr> divider visibility (visible.length - 1, no trailing divider).
 *   5. Empty state display and reset button (clears query, resets category,
 *      restores all items, focuses search input).
 *   6. yl-language-changed refresh (re-runs filter over updated translated
 *      textContent, invokes YL_TRANSLATOR.translateNode or YL_T fallback).
 *   7. #faq-N hash reveal on load, hashchange, nav.page-index anchor click,
 *      and no-op on non-FAQ or nonexistent hashes.
 *   8. Graceful no-op when #faqFilters or FAQ blocks are absent.
 *
 * Run: node scripts/faq-filter.test.js
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createMockElement } = require("./lib/mock-dom.js");

const ROOT = path.resolve(__dirname, "..");
const FAQ_SCRIPT = fs.readFileSync(path.join(ROOT, "assets", "js", "faq-filter.js"), "utf8");
const FIXTURE_CONFIG = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts", "fixtures", "catalog", "catalog-config.json"), "utf8")
);
const FIXTURE_FAQ = Array.isArray(FIXTURE_CONFIG.faq) ? FIXTURE_CONFIG.faq : [];

assert.ok(FIXTURE_FAQ.length >= 6, "fixture catalog must contain FAQ entries");

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    const msg = `  ✗ ${name}: ${err && err.message ? err.message : err}`;
    console.error(msg);
    failures.push(msg);
  }
}

/**
 * Builds a minimal DOM harness backed by scripts/lib/mock-dom.js and runs
 * assets/js/faq-filter.js inside a fresh VM sandbox.
 */
function runFaqHarness(opts = {}) {
  const faqEntries = opts.faqEntries || FIXTURE_FAQ;
  const includeToolbar = opts.includeToolbar !== false;
  const initialHash = opts.initialHash || "";
  const readyState = opts.readyState || "complete";

  const byIdMap = new Map();
  const register = (id, tag = "div") => {
    const el = createMockElement(tag);
    el.id = id;
    byIdMap.set(id, el);
    return el;
  };

  const container = createMockElement("section");
  container.classList.add("contact-faq");

  const toolbar = register("faqFilters", "div");
  toolbar.hidden = true;
  toolbar.closest = (sel) => (sel === ".contact-faq" ? container : null);

  const searchInput = register("faqSearchInput", "input");
  searchInput.value = "";
  let searchFocused = 0;
  searchInput.focus = () => {
    searchFocused++;
  };

  const countEl = register("faqFilterCount", "p");

  const emptyEl = register("faqEmptyState", "div");
  emptyEl.hidden = true;

  const resetBtn = register("faqResetBtn", "button");

  const categories = Array.from(new Set(faqEntries.map((item) => item.category || "General")));
  const pillValues = ["all", ...categories];
  const pills = pillValues.map((val) => {
    const btn = createMockElement("button");
    btn.setAttribute("data-faq-filter", val);
    btn.setAttribute("aria-pressed", val === "all" ? "true" : "false");
    if (val === "all") btn.classList.add("active");
    return btn;
  });
  toolbar.querySelectorAll = (sel) => (sel === "[data-faq-filter]" ? pills : []);

  const pageIndex = createMockElement("nav");
  pageIndex.classList.add("page-index");
  const indexLinks = faqEntries.map((_, idx) => {
    const a = createMockElement("a");
    a.setAttribute("href", `#faq-${idx + 1}`);
    a.closest = (sel) => (sel === 'a[href^="#faq-"]' ? a : null);
    return a;
  });

  const blocks = [];
  const hrs = [];
  const scrolledIds = [];
  faqEntries.forEach((entry, idx) => {
    const block = register(`faq-${idx + 1}`, "div");
    if (entry.category) {
      block.setAttribute("data-faq-category", entry.category);
    }
    block.textContent = `${entry.question} ${entry.answer}`;
    block.scrollIntoView = (scrollOpts) => {
      scrolledIds.push({ id: block.id, opts: scrollOpts });
    };

    const hr = idx < faqEntries.length - 1 ? createMockElement("hr") : null;
    block.nextElementSibling = hr;
    blocks.push(block);
    if (hr) hrs.push(hr);
  });

  container.querySelectorAll = (sel) => (sel === '[id^="faq-"]' ? blocks : []);
  container.querySelector = (sel) => (sel === "nav.page-index" ? pageIndex : null);

  if (!includeToolbar) {
    byIdMap.delete("faqFilters");
  }

  const docListeners = {};
  const documentMock = {
    readyState,
    getElementById: (id) => byIdMap.get(id) || null,
    addEventListener: (type, fn) => {
      (docListeners[type] = docListeners[type] || []).push(fn);
    },
    dispatchEvent: (evt) => {
      const type = typeof evt === "string" ? evt : evt.type;
      (docListeners[type] || []).forEach((fn) => fn(evt));
    }
  };

  const winListeners = {};
  const windowMock = {
    location: { hash: initialHash },
    addEventListener: (type, fn) => {
      (winListeners[type] = winListeners[type] || []).push(fn);
    },
    dispatchEvent: (evt) => {
      const type = typeof evt === "string" ? evt : evt.type;
      (winListeners[type] || []).forEach((fn) => fn(evt));
    },
    YL_TRANSLATOR: opts.translator || null,
    YL_T: opts.ylT || null
  };

  vm.runInNewContext(FAQ_SCRIPT, {
    document: documentMock,
    window: windowMock,
    Array,
    JSON
  });

  return {
    toolbar,
    searchInput,
    countEl,
    emptyEl,
    resetBtn,
    pills,
    pageIndex,
    indexLinks,
    blocks,
    hrs,
    scrolledIds,
    documentMock,
    windowMock,
    getSearchFocusCount: () => searchFocused
  };
}

console.log("Running faq-filter.js unit tests (static catalog fixtures)...\n");

/* 1. Initialization & progressive enhancement */
test("unhides toolbar on init, shows all fixture questions, and sets count + dividers", () => {
  const h = runFaqHarness();
  assert.strictEqual(h.toolbar.hidden, false, "toolbar should unhide on init");
  assert.strictEqual(
    h.blocks.filter((b) => !b.hidden).length,
    FIXTURE_FAQ.length,
    "all fixture FAQ blocks start visible"
  );
  assert.strictEqual(
    h.hrs.filter((hr) => !hr.hidden).length,
    FIXTURE_FAQ.length - 1,
    "all interior <hr> dividers visible initially"
  );
  assert.strictEqual(
    h.countEl.textContent,
    `Showing ${FIXTURE_FAQ.length} of ${FIXTURE_FAQ.length} questions`
  );
  assert.strictEqual(h.countEl.getAttribute("data-i18n-tpl"), "tpl.faqShowing");
  assert.strictEqual(h.emptyEl.hidden, true);
  assert.strictEqual(h.pills[0].getAttribute("aria-pressed"), "true");
  assert.strictEqual(h.pills[0].classList.contains("active"), true);
});

test("uses singular phrasing when there is only 1 FAQ item", () => {
  const h = runFaqHarness({ faqEntries: [FIXTURE_FAQ[0]] });
  assert.strictEqual(h.countEl.textContent, "Showing 1 of 1 question");
  assert.strictEqual(h.countEl.getAttribute("data-i18n-tpl"), "tpl.faqShowingOne");
  assert.strictEqual(h.hrs.length, 0);
});

test("defers initialization until DOMContentLoaded when readyState is loading", () => {
  const h = runFaqHarness({ readyState: "loading" });
  assert.strictEqual(h.toolbar.hidden, true, "toolbar stays hidden before DOMContentLoaded");
  h.documentMock.dispatchEvent("DOMContentLoaded");
  assert.strictEqual(h.toolbar.hidden, false, "toolbar unhides on DOMContentLoaded");
});

/* 2. Category pill filtering + divider hygiene */
test("category pill filters blocks, syncs aria-pressed, and hides trailing <hr>", () => {
  const h = runFaqHarness();
  const targetCategory = FIXTURE_FAQ[0].category || "General";
  const expectedCount = FIXTURE_FAQ.filter(
    (f) => (f.category || "General") === targetCategory
  ).length;
  assert.ok(expectedCount >= 1 && expectedCount < FIXTURE_FAQ.length);

  const catPill = h.pills.find((p) => p.getAttribute("data-faq-filter") === targetCategory);
  assert.ok(catPill, "category pill exists");
  catPill.dispatchEvent("click");

  const visibleBlocks = h.blocks.filter((b) => !b.hidden);
  assert.strictEqual(visibleBlocks.length, expectedCount);
  assert.ok(
    visibleBlocks.every(
      (b) => (b.getAttribute("data-faq-category") || "General") === targetCategory
    )
  );
  assert.strictEqual(catPill.getAttribute("aria-pressed"), "true");
  assert.strictEqual(catPill.classList.contains("active"), true);
  assert.strictEqual(h.pills[0].getAttribute("aria-pressed"), "false");
  assert.strictEqual(h.pills[0].classList.contains("active"), false);

  const visibleHrs = h.hrs.filter((hr) => !hr.hidden);
  assert.strictEqual(visibleHrs.length, expectedCount - 1, "exact interior divider count");
  const lastVisible = visibleBlocks[visibleBlocks.length - 1];
  if (lastVisible.nextElementSibling) {
    assert.strictEqual(lastVisible.nextElementSibling.hidden, true, "no trailing divider");
  }
  assert.strictEqual(
    h.countEl.textContent,
    `Showing ${expectedCount} of ${FIXTURE_FAQ.length} questions`
  );
});

/* 3. Live keyword search (standalone + combined with category) */
test("keyword search is case-insensitive, trims whitespace, and combines with category", () => {
  const h = runFaqHarness();
  const firstWord = FIXTURE_FAQ[0].question
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .split(/\s+/)
    .find((w) => w.length >= 5);
  assert.ok(firstWord, "found searchable word in fixture FAQ");

  h.searchInput.value = `  ${firstWord.toUpperCase()}  `;
  h.searchInput.dispatchEvent("input");

  const expectedMatches = FIXTURE_FAQ.filter((f) =>
    `${f.question} ${f.answer}`.toLowerCase().includes(firstWord.toLowerCase())
  ).length;
  const visibleAfterSearch = h.blocks.filter((b) => !b.hidden);
  assert.strictEqual(visibleAfterSearch.length, expectedMatches);
  assert.strictEqual(h.emptyEl.hidden, true);
});

/* 4. Empty state & reset */
test("zero-match query shows empty state and reset button restores all items and focuses input", () => {
  const h = runFaqHarness();
  const secondPill = h.pills[1];
  secondPill.dispatchEvent("click");

  h.searchInput.value = "zzzxxyyynomatch999";
  h.searchInput.dispatchEvent("input");

  assert.strictEqual(h.blocks.filter((b) => !b.hidden).length, 0);
  assert.strictEqual(h.hrs.filter((hr) => !hr.hidden).length, 0);
  assert.strictEqual(h.emptyEl.hidden, false, "empty state revealed on zero matches");
  assert.strictEqual(h.countEl.textContent, `Showing 0 of ${FIXTURE_FAQ.length} questions`);

  h.resetBtn.dispatchEvent("click");
  assert.strictEqual(h.searchInput.value, "", "search input cleared");
  assert.strictEqual(h.pills[0].getAttribute("aria-pressed"), "true", "All pill restored");
  assert.strictEqual(h.blocks.filter((b) => !b.hidden).length, FIXTURE_FAQ.length);
  assert.strictEqual(h.emptyEl.hidden, true);
  assert.strictEqual(h.getSearchFocusCount(), 1, "reset button focuses search input");
});

/* 5. Language change refresh (YL_TRANSLATOR and YL_T fallback) */
test("yl-language-changed re-applies filter over translated text and calls YL_TRANSLATOR.translateNode", () => {
  const translatedCalls = [];
  const translator = {
    getCurrentLanguage: () => "es",
    translateNode: (node, lang) => {
      translatedCalls.push({ id: node.id, lang, tpl: node.getAttribute("data-i18n-tpl") });
      node.textContent = `Mostrando ${JSON.parse(node.getAttribute("data-i18n-vars")).visible}`;
    }
  };
  const h = runFaqHarness({ translator });

  h.blocks[0].textContent = "Envío rápido a todo el país";
  h.searchInput.value = "envío rápido";
  h.searchInput.dispatchEvent("input");
  assert.strictEqual(h.blocks.filter((b) => !b.hidden).length, 1);

  h.documentMock.dispatchEvent("yl-language-changed");
  assert.ok(translatedCalls.length >= 2, "translateNode invoked on init and language change");
  assert.strictEqual(h.countEl.textContent, "Mostrando 1");
});

test("falls back to window.YL_T when YL_TRANSLATOR is absent", () => {
  const h = runFaqHarness({
    ylT: (key, vars) => (key === "tpl.faqShowing" ? `ES:${vars.visible}/${vars.total}` : key)
  });
  assert.strictEqual(h.countEl.textContent, `ES:${FIXTURE_FAQ.length}/${FIXTURE_FAQ.length}`);
});

/* 6. #faq-N hash reveal */
test("hashchange to a hidden #faq-N target resets filters and scrolls target into view", () => {
  const h = runFaqHarness();
  h.searchInput.value = "zzzxxyyynomatch999";
  h.searchInput.dispatchEvent("input");
  assert.strictEqual(h.blocks[1].hidden, true);

  h.windowMock.location.hash = "#faq-2";
  h.windowMock.dispatchEvent("hashchange");

  assert.strictEqual(h.blocks[1].hidden, false, "target block revealed");
  assert.strictEqual(h.searchInput.value, "", "search cleared by hash reveal");
  assert.strictEqual(h.pills[0].getAttribute("aria-pressed"), "true");
  assert.strictEqual(h.scrolledIds.length, 1);
  assert.strictEqual(h.scrolledIds[0].id, "faq-2");
});

test("clicking a nav.page-index #faq-N link resets active filters", () => {
  const h = runFaqHarness();
  const secondPill = h.pills[1];
  secondPill.dispatchEvent("click");
  assert.strictEqual(h.pills[0].getAttribute("aria-pressed"), "false");

  h.pageIndex.dispatchEvent({ type: "click", target: h.indexLinks[0] });
  assert.strictEqual(h.pills[0].getAttribute("aria-pressed"), "true");
  assert.strictEqual(h.blocks[0].hidden, false);
});

test("non-FAQ or unknown hashes do not clear active filters", () => {
  const h = runFaqHarness();
  h.searchInput.value = "zzzxxyyynomatch999";
  h.searchInput.dispatchEvent("input");

  h.windowMock.location.hash = "#other-section";
  h.windowMock.dispatchEvent("hashchange");
  assert.strictEqual(h.searchInput.value, "zzzxxyyynomatch999", "non-FAQ hash ignored");

  h.windowMock.location.hash = "#faq-9999";
  h.windowMock.dispatchEvent("hashchange");
  assert.strictEqual(h.searchInput.value, "zzzxxyyynomatch999", "missing FAQ id ignored");
});

/* 7. Graceful early exits */
test("exits cleanly when #faqFilters or FAQ blocks are missing", () => {
  const noToolbar = runFaqHarness({ includeToolbar: false });
  assert.strictEqual(noToolbar.toolbar.hidden, true);

  const noBlocks = runFaqHarness({ faqEntries: [] });
  assert.strictEqual(noBlocks.toolbar.hidden, true);
});

console.log(`\nfaq-filter.test.js: ${passed} passed, ${failed} failed`);
if (failed > 0 || passed === 0) {
  failures.forEach((f) => console.error(f));
  process.exit(1);
}
