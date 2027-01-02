#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Deterministic fixture bundle compiler for `scripts/fixtures/catalog/`.
 *
 * Compiles all 10 storefront `*-data.js` bundles from `scripts/fixtures/catalog/*.json`
 * (plus `scripts/fixtures/catalog/journal/*.json`, `assets/data/ingredient-glossary.json`,
 * `assets/data/search-enrichment.json`, and `assets/data/image-manifest.json`) using the
 * shared bundle-emitter helpers exported by `scripts/build-site-data.js`.
 *
 * Run:
 *   npm run build:fixtures
 *   node scripts/build-fixture-catalog.js
 */

const fs = require("fs");
const path = require("path");
const {
  normalizeOptionStock,
  freeShippingDollars,
  applyFreeShippingToAnnouncement,
  resolveShopFilterUi,
  assignQuizIds,
  assignSocialFeedIds,
  assignEventIds,
  mergeWorkshopsIntoUpcoming,
  loadIngredientGlossary,
  journalCardImage,
  readSearchEnrichment,
  emitProductsDataBundle,
  emitProductsDetailsDataBundle,
  emitEventsDataBundle,
  emitEventsPastDataBundle,
  emitSiteReviewsDataBundle,
  emitContentDataBundle,
  emitQuizDataBundle,
  emitJournalDataBundle,
  emitSocialFeedDataBundle,
  emitSearchDataBundle
} = require("./build-site-data.js");

const ROOT_DIR = path.resolve(__dirname, "..");
const FIXTURE_CATALOG_DIR = path.join(ROOT_DIR, "scripts", "fixtures", "catalog");

const FIXTURE_BUNDLE_FILES = Object.freeze([
  "products-data.js",
  "products-details-data.js",
  "events-data.js",
  "events-past-data.js",
  "site-reviews-data.js",
  "content-data.js",
  "quiz-data.js",
  "journal-data.js",
  "social-feed-data.js",
  "search-data.js"
]);

const FIXTURE_PREAMBLE = "/* global window */\n";

function readJsonFile(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

/**
 * Load fixture journal posts from `scripts/fixtures/catalog/journal/*.json`
 * mirroring `loadJournal()` in `scripts/build-site-data.js` without reading
 * live `assets/data/journal/`.
 * @param {!Object} content
 * @param {string} fixtureDir
 * @param {!Object} imageManifest
 * @return {!Object}
 */
function loadFixtureJournal(content, fixtureDir, imageManifest) {
  const journalDir = path.join(fixtureDir, "journal");
  const wording = (content && content.journal) || {};
  const files = fs.existsSync(journalDir)
    ? fs
        .readdirSync(journalDir)
        .filter((f) => f.endsWith(".json"))
        .sort()
    : [];
  const posts = files
    .map((file) => {
      const post = readJsonFile(path.join(journalDir, file));
      post.id = path.basename(file, ".json");
      return post;
    })
    .filter((post) => post.draft !== true);

  posts.sort((a, b) => {
    return (
      String(b.date || "").localeCompare(String(a.date || "")) ||
      String(a.title || "").localeCompare(String(b.title || ""))
    );
  });

  posts.forEach((post) => {
    if (post.content && !post.readTime) {
      const wordCount = post.content.trim().split(/\s+/).length;
      const mins = Math.max(1, Math.ceil(wordCount / 200));
      post.readTime = mins + " min read";
    }
    const cardImage = journalCardImage(post, imageManifest);
    if (cardImage) post.cardImage = cardImage;
  });

  return {
    title: wording.title || "Root & Ritual",
    lede: wording.lede || "Stories, science, and small-batch updates straight from the kitchen.",
    wording: {
      backLabel: wording.backLabel || "",
      newerLabel: wording.newerLabel || "",
      olderLabel: wording.olderLabel || ""
    },
    posts
  };
}

/**
 * Compile all 10 fixture `*-data.js` bundles in memory from fixture JSON files.
 * Deterministic across dates (does not auto-archive upcoming events against
 * `new Date()`).
 *
 * @param {{
 *   rootDir?: string,
 *   fixtureDir?: string
 * }=} options
 * @return {!Object<string, string>} Map of bundle filename -> compiled JS source
 */
function compileFixtureCatalogBundles(options = {}) {
  const rootDir = options.rootDir || ROOT_DIR;
  const fixtureDir = options.fixtureDir || FIXTURE_CATALOG_DIR;

  const catalog = readJsonFile(path.join(fixtureDir, "products.json"));
  normalizeOptionStock(catalog.products);

  const content = readJsonFile(path.join(fixtureDir, "content.json"));
  const quiz = readJsonFile(path.join(fixtureDir, "quiz.json"));
  content.quiz = quiz;
  content.shop = content.shop || {};
  content.shop.filterUi = resolveShopFilterUi(content.shop.filterUi);
  assignQuizIds(content.quiz);

  const freeShipping = freeShippingDollars(catalog.shop);
  applyFreeShippingToAnnouncement(content.site && content.site.announcement, freeShipping);

  const rawEvents = readJsonFile(path.join(fixtureDir, "events.json"));
  const events = mergeWorkshopsIntoUpcoming(rawEvents);
  assignEventIds(events);

  const siteReviewsDoc = readJsonFile(path.join(fixtureDir, "site-reviews.json"));
  const siteReviews = Array.isArray(siteReviewsDoc) ? siteReviewsDoc : siteReviewsDoc.reviews || [];

  const socialFeed = readJsonFile(path.join(fixtureDir, "social-feed.json"));
  assignSocialFeedIds(socialFeed);

  const ingredientGlossary = loadIngredientGlossary(rootDir);
  const fixtureImageManifestPath = path.join(fixtureDir, "image-manifest.json");
  const imageManifest = fs.existsSync(fixtureImageManifestPath)
    ? readJsonFile(fixtureImageManifestPath)
    : {};
  const journal = loadFixtureJournal(content, fixtureDir, imageManifest);
  const fixtureSearchEnrichmentPath = path.join(fixtureDir, "search-enrichment.json");
  const searchEnrichment = fs.existsSync(fixtureSearchEnrichmentPath)
    ? readSearchEnrichment(fixtureSearchEnrichmentPath)
    : {};

  const journalPublished = Boolean(content.site && content.site.enableJournal);
  const emitOpts = { preamble: FIXTURE_PREAMBLE };

  return {
    "products-data.js": emitProductsDataBundle(catalog, ingredientGlossary, emitOpts),
    "products-details-data.js": emitProductsDetailsDataBundle(catalog, emitOpts),
    "events-data.js": emitEventsDataBundle(events, emitOpts),
    "events-past-data.js": emitEventsPastDataBundle(events, emitOpts),
    "site-reviews-data.js": emitSiteReviewsDataBundle(siteReviews, emitOpts),
    "content-data.js": emitContentDataBundle(content, Object.assign({}, emitOpts, { catalog })),
    "quiz-data.js": emitQuizDataBundle(content.quiz, emitOpts),
    "journal-data.js": emitJournalDataBundle(journal, {
      preamble: FIXTURE_PREAMBLE,
      published: journalPublished
    }),
    "social-feed-data.js": emitSocialFeedDataBundle(socialFeed, emitOpts),
    "search-data.js": emitSearchDataBundle(
      {
        catalog,
        content,
        journal,
        // Always include fixture journal posts in the fixture search index so
        // search hydration tests stay deterministic even when enableJournal is false.
        journalPublished: true,
        searchEnrichment
      },
      emitOpts
    )
  };
}

/**
 * Compile and write all 10 fixture `*-data.js` bundles to disk.
 * @param {{
 *   rootDir?: string,
 *   fixtureDir?: string,
 *   silent?: boolean
 * }=} options
 * @return {!Object<string, string>}
 */
function buildFixtureCatalog(options = {}) {
  const fixtureDir = options.fixtureDir || FIXTURE_CATALOG_DIR;
  const bundles = compileFixtureCatalogBundles(options);
  for (const filename of FIXTURE_BUNDLE_FILES) {
    const outPath = path.join(fixtureDir, filename);
    fs.writeFileSync(outPath, bundles[filename], "utf8");
    if (!options.silent) {
      console.log(`wrote scripts/fixtures/catalog/${filename}`);
    }
  }
  return bundles;
}

if (require.main === module) {
  buildFixtureCatalog();
}

module.exports = {
  FIXTURE_CATALOG_DIR,
  FIXTURE_BUNDLE_FILES,
  FIXTURE_PREAMBLE,
  loadFixtureJournal,
  compileFixtureCatalogBundles,
  buildFixtureCatalog
};
