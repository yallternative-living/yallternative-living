/**
 * @fileoverview Unit tests for Milestone 4: Apothecary Journal & Content Hub.
 * Tests reading time calculation, topical tag rendering, featured mini-product card resolution
 * and 1-click cart markup, RSS 2.0 XML feed generation, and head alternate link integrity.
 *
 * Run: node scripts/journal-engine.test.js
 */

const fs = require("fs");
const path = require("path");

// Mock browser environment for Node.js test execution
const storage = new Map();
const mockLocalStorage = {
  getItem: (key) => storage.get(key) || null,
  setItem: (key, val) => storage.set(key, String(val)),
  removeItem: (key) => storage.delete(key),
  clear: () => storage.clear()
};

function createMockElement(tagName = "div") {
  const attrs = new Map();
  const children = [];
  const el = {
    tagName: tagName.toUpperCase(),
    attributes: attrs,
    setAttribute: (name, val) => attrs.set(name, String(val)),
    getAttribute: (name) => attrs.get(name) || null,
    removeAttribute: (name) => attrs.delete(name),
    hasAttribute: (name) => attrs.has(name),
    style: {},
    classList: {
      _list: new Set(),
      add: function (...names) {
        names.forEach((n) => this._list.add(n));
      },
      remove: function (...names) {
        names.forEach((n) => this._list.delete(n));
      },
      contains: function (name) {
        return this._list.has(name);
      },
      toggle: function (name) {
        if (this._list.has(name)) this._list.delete(name);
        else this._list.add(name);
      }
    },
    innerHTML: "",
    textContent: "",
    addEventListener: () => {},
    removeEventListener: () => {},
    appendChild: (child) => {
      children.push(child);
      return child;
    },
    insertBefore: (newNode) => {
      children.unshift(newNode);
      return newNode;
    },
    firstChild: null,
    querySelector: () => createMockElement("div"),
    querySelectorAll: () => []
  };
  return el;
}

const mockDocument = {
  documentElement: createMockElement("html"),
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: (tag) => createMockElement(tag),
  body: createMockElement("body"),
  addEventListener: () => {}
};

const mockWindow = {
  document: mockDocument,
  localStorage: mockLocalStorage,
  matchMedia: () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {}
  }),
  location: {
    href: "https://yallternativeliving.com/journal.html",
    hash: "",
    search: "",
    pathname: "/journal.html",
    hostname: "yallternativeliving.com",
    origin: "https://yallternativeliving.com"
  },
  addEventListener: () => {}
};

global.window = mockWindow;
global.document = mockDocument;
global.localStorage = mockLocalStorage;
global.navigator = { userAgent: "node" };

const productsData = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures/catalog/products.json"), "utf8")
);
/* Fixed posts for the rendering checks; section 7 ends on the live page. */
const liveJournal = require("./build-site-data.js").loadJournal(
  JSON.parse(fs.readFileSync(path.join(__dirname, "../assets/data/content.json"), "utf8"))
);
const POSTS_DIR = path.join(__dirname, "fixtures/catalog/journal");
const journalData = Object.assign({}, liveJournal, {
  posts: fs
    .readdirSync(POSTS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) =>
      Object.assign(JSON.parse(fs.readFileSync(path.join(POSTS_DIR, f), "utf8")), {
        id: path.basename(f, ".json")
      })
    )
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
});
const configYml = fs.readFileSync(path.join(__dirname, "../admin/config.yml"), "utf8");

global.window.YL_PRODUCTS = productsData;
global.window.YL_JOURNAL = journalData;

const main = require("../assets/js/main.js");
const buildSiteDataModule = require("./build-site-data.js");

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}`);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${label}\n      expected ${e}\n      got      ${a}`);
  }
}

console.log("Starting Milestone 4 Apothecary Journal Engine Tests...\n");

// ============================================================================
// 1. Reading Time Calculation Tests
// ============================================================================
console.log("--- 1. Reading Time Calculation ---");

const postWithExplicitReadingTime = {
  id: "test-post-1",
  title: "Test Post",
  readingTime: "4 min read",
  content: "Short content"
};
eq(
  main.getReadingTime(postWithExplicitReadingTime),
  "4 min read",
  "Returns explicit readingTime when provided in post object"
);

const words200 = new Array(200).fill("word").join(" ");
const postCalculated200 = {
  id: "test-post-2",
  title: "Calculated Post",
  content: words200
};
eq(main.getReadingTime(postCalculated200), "1 min read", "Calculates 1 min read for 200 words");

const words500 = new Array(500).fill("botanical").join(" ");
const postCalculated500 = {
  id: "test-post-3",
  title: "Calculated Post 500",
  content: words500
};
eq(
  main.getReadingTime(postCalculated500),
  "3 min read",
  "Calculates 3 min read for 500 words (ceil(500/200) = 3)"
);

const emptyPost = {
  id: "test-post-4",
  title: "Empty Post",
  content: ""
};
eq(main.getReadingTime(emptyPost), "1 min read", "Returns minimum 1 min read for empty content");

eq(main.getReadingTime(null), "1 min read", "Returns safe fallback for null post");

// ============================================================================
// 2. Topical Tags Rendering Tests
// ============================================================================
console.log("\n--- 2. Topical Tags Rendering ---");

const tagsSample = ["Apothecary", "Botanical Care", "Self-Care"];
const tagsHtml = main.renderJournalTagsHtml(tagsSample);

assert(
  tagsHtml.includes('class="journal-tags"'),
  "Renders container element with journal-tags class"
);
assert(
  tagsHtml.includes('class="journal-tag journal-tag-pill"'),
  "Renders interactive buttons with journal-tag and journal-tag-pill classes"
);
assert(tagsHtml.includes('data-tag="Apothecary"'), "Sets data-tag attribute for Apothecary");
assert(
  tagsHtml.includes('data-tag="Botanical Care"'),
  "Sets data-tag attribute for Botanical Care"
);
assert(tagsHtml.includes('data-tag="Self-Care"'), "Sets data-tag attribute for Self-Care");

const xssTags = ['<script>alert("xss")</script>', "Quotes \" & ' < >"];
const xssTagsHtml = main.renderJournalTagsHtml(xssTags);
assert(!xssTagsHtml.includes("<script>"), "Escapes script tags inside tag names");
assert(xssTagsHtml.includes("&lt;script&gt;"), "Properly HTML-escapes tag text");

eq(main.renderJournalTagsHtml([]), "", "Returns empty string for empty tags array");
eq(main.renderJournalTagsHtml(null), "", "Returns empty string for null tags");

// ============================================================================
// 3. Featured Product Resolution Tests
// ============================================================================
console.log("\n--- 3. Featured Product Resolution ---");

const directProduct = main.findFeaturedProduct("sleep-salve");
assert(
  directProduct !== null && directProduct.id === "sleep-salve",
  "Resolves direct product ID: sleep-salve"
);

const aliasMagnesium = main.findFeaturedProduct("magnesium-body-butter");
assert(
  aliasMagnesium !== null && aliasMagnesium.id === "sleep-salve",
  "Resolves alias 'magnesium-body-butter' to sleep-salve"
);

const aliasPineTar = main.findFeaturedProduct("pine-tar-salve");
assert(
  aliasPineTar !== null && aliasPineTar.id === "frankincense-salve",
  "Resolves alias 'pine-tar-salve' to frankincense-salve"
);

const directShea = main.findFeaturedProduct("shea-butter");
assert(
  directShea !== null && directShea.id === "shea-butter",
  "Resolves direct product ID: shea-butter"
);

const nonExistent = main.findFeaturedProduct("non-existent-product-id-9999");
assert(nonExistent === null, "Returns null for completely unknown product ID");

assert(main.findFeaturedProduct(null) === null, "Returns null for null product ID");

// ============================================================================
// 4. "Featured in this Article" Mini-Product Card Markup Tests
// ============================================================================
console.log("\n--- 4. Featured Mini-Product Card Markup ---");

const featuredCardSleep = main.renderFeaturedProductCardHtml("sleep-salve");

assert(
  featuredCardSleep.includes('class="journal-featured-card reveal"'),
  "Renders container with .journal-featured-card class"
);
assert(
  featuredCardSleep.includes('class="journal-featured-inner"'),
  "Renders inner wrapper with .journal-featured-inner class"
);
assert(
  featuredCardSleep.includes('class="journal-featured-thumb"'),
  "Renders thumbnail with .journal-featured-thumb class"
);
assert(
  featuredCardSleep.includes("Featured in this Article"),
  "Displays 'Featured in this Article' pill badge"
);
assert(
  featuredCardSleep.includes("Hush Y&#39;all Magnesium Arnica Sleep Salve") ||
    featuredCardSleep.includes("Hush Y'all Magnesium Arnica Sleep Salve"),
  "Renders product name"
);
assert(
  featuredCardSleep.includes('href="/products/sleep-salve.html"'),
  "Renders root-absolute link to /products/sleep-salve.html"
);
assert(
  featuredCardSleep.includes("$20</span>"),
  "Renders product price formatted with dollar sign"
);
assert(featuredCardSleep.includes("Lavender"), "Renders product scent badge");
assert(
  featuredCardSleep.includes("btn btn-sm btn-primary yl-add-item"),
  "Renders 1-click add-to-cart button with .yl-add-item class"
);
assert(
  featuredCardSleep.includes('data-item-id="sleep-salve"'),
  "Button contains data-item-id attribute"
);
assert(
  featuredCardSleep.includes('data-item-price="20.00"'),
  "Button contains data-item-price attribute"
);
assert(
  featuredCardSleep.includes('data-item-categories="salves"'),
  "Button contains data-item-categories attribute"
);
assert(featuredCardSleep.includes("+ Add to Cart"), "Button displays '+ Add to Cart' label");

const featuredCardMagnesium = main.renderFeaturedProductCardHtml("magnesium-body-butter");
assert(
  featuredCardMagnesium.includes('data-item-id="sleep-salve"'),
  "Featured card for alias 'magnesium-body-butter' renders valid 1-click cart button for sleep-salve"
);

eq(
  main.renderFeaturedProductCardHtml("invalid-id-xyz"),
  "",
  "Returns empty string for invalid product ID"
);

// ============================================================================
// 5. RSS 2.0 XML Feed Generation Tests
// ============================================================================
console.log("\n--- 5. RSS 2.0 XML Feed Generation ---");

const rssFeed = buildSiteDataModule.generateRssFeed(journalData, "https://yallternativeliving.com");

assert(
  rssFeed.startsWith('<?xml version="1.0" encoding="UTF-8"?>'),
  "RSS feed starts with valid XML declaration"
);
assert(
  rssFeed.includes('<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">'),
  "RSS feed contains valid RSS 2.0 root element with atom namespace"
);
assert(rssFeed.includes("<channel>"), "RSS feed contains <channel> element");
assert(
  buildSiteDataModule
    .generateRssFeed(
      Object.assign({}, journalData, { title: "Root & Ritual" }),
      "https://yallternativeliving.com"
    )
    .includes("<title>Root &amp; Ritual | Y'allternative Living</title>"),
  "RSS feed contains valid channel title"
);
assert(
  rssFeed.includes("<link>https://yallternativeliving.com/journal.html</link>"),
  "RSS feed contains channel link to /journal.html"
);
assert(rssFeed.includes("<language>en-us</language>"), "RSS feed contains language tag");
assert(rssFeed.includes("<lastBuildDate>"), "RSS feed contains <lastBuildDate> timestamp");
assert(
  rssFeed.includes(
    '<atom:link href="https://yallternativeliving.com/feed.xml" rel="self" type="application/rss+xml"/>'
  ) ||
    rssFeed.includes(
      '<atom:link href="https://yallternativeliving.com/feed.xml" rel="self" type="application/rss+xml" />'
    ),
  "RSS feed contains atom:link rel='self'"
);

// Check journal items
journalData.posts.forEach((post) => {
  const postSlug = post.id || post.slug;
  const postUrl = `https://yallternativeliving.com/journal/${postSlug}.html`;

  assert(
    rssFeed.includes(`<link>${postUrl}</link>`),
    `RSS feed contains <link> for post: ${postSlug}`
  );
  assert(
    rssFeed.includes(`<guid isPermaLink="true">${postUrl}</guid>`),
    `RSS feed contains permalink <guid> for post: ${postSlug}`
  );

  if (Array.isArray(post.tags)) {
    post.tags.forEach((tag) => {
      assert(
        rssFeed.includes(`<category>${tag}</category>`),
        `RSS feed contains <category>${tag}</category> for post: ${postSlug}`
      );
    });
  }

  const postDate = new Date(post.date);
  assert(!isNaN(postDate.getTime()), `Post date for ${postSlug} parses to valid Date`);
});

// ============================================================================
// 6. Config YML and HTML Head Alternate Link Integrity
// ============================================================================
console.log("\n--- 6. Config YML and Head Alternate Link Integrity ---");

assert(
  configYml.includes("name: readingTime"),
  "admin/config.yml defines readingTime under journal collection"
);
assert(configYml.includes("name: tags"), "admin/config.yml defines tags under journal collection");
assert(
  configYml.includes("name: featuredProductId"),
  "admin/config.yml defines featuredProductId relation under journal collection"
);
assert(
  configYml.includes("Apothecary") &&
    configYml.includes("Botanical Care") &&
    configYml.includes("Self-Care") &&
    configYml.includes("Small Batch") &&
    configYml.includes("Behind the Scenes"),
  "admin/config.yml defines topic view_filters covering all published topics under journal collection"
);
assert(
  /name:\s*journal\b[\s\S]*?search_fields:\s*\[[\s\S]*?title[\s\S]*?excerpt[\s\S]*?tags[\s\S]*?\]/.test(
    configYml
  ),
  "admin/config.yml defines search_fields under journal collection"
);

const journalHtml = fs.readFileSync(path.join(__dirname, "../journal.html"), "utf8");
assert(
  journalHtml.includes('rel="alternate"') &&
    journalHtml.includes('type="application/rss+xml"') &&
    journalHtml.includes('href="https://yallternativeliving.com/feed.xml"'),
  "journal.html contains RSS alternate link in <head>"
);

// ============================================================================
// 7. journal.html card grid: one template, two runtimes
// ============================================================================
// The build writes the card grid into journal.html (so the page is not an
// empty shell without JavaScript) and main.js carries the same template for
// the topic filter. If the two ever disagree the list changes shape the
// moment the filter re-renders it, so they are compared byte for byte here.
console.log("\n--- 7. journal.html card grid parity (build vs main.js) ---");
{
  const manifest = buildSiteDataModule.readImageManifest();
  assert(Object.keys(manifest).length > 0, "image manifest parses to a non-empty object");
  const withCardImage = function (p) {
    const copy = Object.assign({}, p);
    const cardImage = buildSiteDataModule.journalCardImage(copy, manifest);
    if (cardImage) copy.cardImage = cardImage;
    return copy;
  };
  const posts = journalData.posts.map(withCardImage);
  assert(posts.length > 0, "there is at least one journal post to compare");
  posts.forEach(function (post, i) {
    eq(
      main.renderJournalCardHtml(post, i),
      buildSiteDataModule.renderJournalCardHtml(post, i),
      "card for '" + post.id + "' is identical from main.js and the build"
    );
  });
  /* Hostile text and a post with no image, no tags and no reading time go
     through both escapers and both fallbacks. */
  const odd = {
    id: "odd-post",
    title: 'A "quoted" <b>title</b> & it\'s `odd`',
    date: "2026-02-03",
    excerpt: 'Less < more & "so on"',
    content: "word ".repeat(450)
  };
  eq(
    main.renderJournalCardHtml(odd, 3),
    buildSiteDataModule.renderJournalCardHtml(odd, 3),
    "a post with hostile text and no image renders identically on both sides"
  );
  const full = buildSiteDataModule.renderJournalListHtml(posts, true);
  eq(main.renderJournalListHtml(posts, true), full, "the whole list is identical");
  eq(
    main.renderJournalListHtml(posts, false),
    buildSiteDataModule.renderJournalListHtml(posts, false),
    "the 'coming soon' notice is identical"
  );
  assert(
    buildSiteDataModule.renderJournalListHtml(posts, false).includes("Journal Coming Soon"),
    "a switched-off Journal renders the notice, not the posts"
  );

  const first = buildSiteDataModule.renderJournalCardHtml(posts[0], 0);
  const second = buildSiteDataModule.renderJournalCardHtml(posts[0], 1);
  const third = buildSiteDataModule.renderJournalCardHtml(posts[0], 2);
  const fourth = buildSiteDataModule.renderJournalCardHtml(posts[0], 3);
  assert(posts[0].cardImage && posts[0].cardImage.avif, "the first post's image has AVIF variants");
  assert(
    /<source type="image\/avif" srcset="[^"]*-480\.avif 480w/.test(first),
    "a card offers the 480px AVIF, not only the original JPEG"
  );
  assert(
    first.includes('fetchpriority="high"') && !first.includes('loading="lazy"'),
    "the first card's image is eager with fetchpriority=high"
  );
  assert(
    !second.includes('loading="lazy"') && !second.includes('fetchpriority="high"'),
    "the second card's image is eager without fetchpriority=high"
  );
  assert(
    !third.includes('loading="lazy"') && !third.includes('fetchpriority="high"'),
    "the third card's image is eager without fetchpriority=high"
  );
  assert(fourth.includes('loading="lazy"'), "cards at index >= 3 are lazy");
  assert(
    (first.match(/<a /g) || []).length === 2 &&
      first.includes('<h3><a class="journal-card-link" href="/journal/' + posts[0].id + '.html">'),
    "the headline is the card's stretched link"
  );

  /* The page itself: the static grid is what the build wrote, and it is the
     list of exactly the published posts. */
  const between = /<!--YL:journal\.list-->([\s\S]*?)<!--\/YL:journal\.list-->/.exec(journalHtml);
  assert(!!between, "journal.html carries the YL:journal.list markers");
  const contentJson = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/content.json"), "utf8")
  );
  const published = !!(contentJson.site && contentJson.site.enableJournal);
  eq(
    between ? between[1] : null,
    buildSiteDataModule.renderJournalListHtml(liveJournal.posts.map(withCardImage), published),
    "journal.html's static list is the build's list for the current posts (run npm run build-data)"
  );
  if (published && liveJournal.posts.length && liveJournal.posts[0].image) {
    const firstCardImg = withCardImage(liveJournal.posts[0]).cardImage;
    const preloadBlock =
      /<!-- JOURNAL_LCP_PRELOAD:START -->([\s\S]*?)<!-- JOURNAL_LCP_PRELOAD:END -->/.exec(
        journalHtml
      );
    assert(!!preloadBlock, "journal.html carries the JOURNAL_LCP_PRELOAD markers");
    const preloadHtml = preloadBlock ? preloadBlock[1] : "";
    assert(
      preloadHtml.includes('rel="preload"') &&
        preloadHtml.includes('as="image"') &&
        preloadHtml.includes('type="image/avif"') &&
        preloadHtml.includes('fetchpriority="high"') &&
        (!firstCardImg || !firstCardImg.avif || preloadHtml.includes(firstCardImg.avif)),
      "journal.html preloads the first journal card AVIF image with fetchpriority=high"
    );
  }
}

// ============================================================================
// 8. Hash Sync, Accessibility, Localization, and BreadcrumbList JSON-LD
// ============================================================================
console.log("\n--- 8. Hash Sync, A11y, i18n & BreadcrumbList ---");
{
  const makeJournalEngine = require("../assets/js/journal-engine.js");
  const listeners = { window: {}, document: {} };
  let activeLang = "en";
  let translateTreeCalls = 0;
  let focusedEl;

  function makeInteractiveContainer() {
    const container = {
      _html: "",
      _tags: [],
      _clearBtn: null,
      _backBtn: null,
      _firstCardLink: null,
      get innerHTML() {
        return this._html;
      },
      set innerHTML(val) {
        this._html = String(val);
        this._tags = [];
        const tagRe = /<button[^>]*class="[^"]*journal-tag[^"]*"[^>]*data-tag="([^"]+)"[^>]*>/g;
        let m;
        while ((m = tagRe.exec(this._html)) !== null) {
          const tagVal = m[1];
          const attrs = new Map([["data-tag", tagVal]]);
          const clickHandlers = [];
          this._tags.push({
            getAttribute: (k) => attrs.get(k) || null,
            setAttribute: (k, v) => attrs.set(k, String(v)),
            addEventListener: (ev, fn) => {
              if (ev === "click") clickHandlers.push(fn);
            },
            click: () =>
              clickHandlers.forEach((fn) => fn({ preventDefault() {}, stopPropagation() {} })),
            focus: () => {
              focusedEl = { type: "tag", tag: tagVal };
            }
          });
        }
        this._clearBtn = this._html.includes('id="journalClearFilter"')
          ? (() => {
              const handlers = [];
              return {
                addEventListener: (ev, fn) => {
                  if (ev === "click") handlers.push(fn);
                },
                click: () => handlers.forEach((fn) => fn({ preventDefault() {} }))
              };
            })()
          : null;
        this._backBtn = this._html.includes('id="journalBackBtn"')
          ? (() => {
              const handlers = [];
              return {
                addEventListener: (ev, fn) => {
                  if (ev === "click") handlers.push(fn);
                },
                click: () => handlers.forEach((fn) => fn({ preventDefault() {} }))
              };
            })()
          : null;
        this._firstCardLink = this._html.includes('class="journal-card-link"')
          ? {
              focus: () => {
                focusedEl = { type: "card-link" };
              }
            }
          : null;
      },
      querySelectorAll: function (sel) {
        if (sel === ".journal-tag") return this._tags;
        return [];
      },
      querySelector: function (sel) {
        if (sel === ".journal-card-link, .journal-tag") {
          return this._firstCardLink || this._tags[0] || null;
        }
        const m = /^\.journal-tag\[data-tag="(.+)"\]$/.exec(sel || "");
        if (m) {
          return this._tags.find((t) => t.getAttribute("data-tag") === m[1]) || null;
        }
        return null;
      }
    };
    return container;
  }

  const app = makeInteractiveContainer();
  const prevWin = global.window;
  const prevDoc = global.document;

  const testLocation = {
    pathname: "/journal.html",
    search: "",
    hash: "",
    replace: () => {}
  };
  const pushStateCalls = [];
  global.window = {
    location: testLocation,
    history: {
      pushState: (_s, _t, url) => {
        pushStateCalls.push(url);
        const hashIdx = String(url).indexOf("#");
        testLocation.hash = hashIdx === -1 ? "" : String(url).slice(hashIdx);
      }
    },
    YL_JOURNAL: journalData,
    YL_PRODUCTS: productsData,
    YL_TRANSLATOR: {
      getCurrentLanguage: () => activeLang,
      translateTree: () => {
        translateTreeCalls++;
      }
    },
    addEventListener: (ev, fn) => {
      listeners.window[ev] = listeners.window[ev] || [];
      listeners.window[ev].push(fn);
    }
  };
  global.document = {
    addEventListener: (ev, fn) => {
      listeners.document[ev] = listeners.document[ev] || [];
      listeners.document[ev].push(fn);
    }
  };

  const engine = makeJournalEngine({
    byId: (id) => {
      if (id === "journalApp") return app;
      if (id === "journalClearFilter") return app._clearBtn;
      if (id === "journalBackBtn") return app._backBtn;
      return null;
    },
    attrEsc: (s) =>
      String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;"),
    rootAbsImage: (s) => (s && s.startsWith("/") ? s : "/" + s),
    formatMoney: (n) => "$" + Number(n || 0),
    renderMarkdown: (md) => "<p>" + md + "</p>",
    wireReveal: () => {},
    enableJournal: true
  });

  // Locale-aware formatPostDate
  eq(engine.formatPostDate("2026-07-15", "en"), "July 15, 2026", "formatPostDate formats en-US");
  assert(
    /15 de julio de 2026/i.test(engine.formatPostDate("2026-07-15", "es")),
    "formatPostDate formats Spanish locale dates"
  );

  // Init & tag click writes #tag= and sets aria-pressed="true"
  engine.initJournalEngine();
  assert(app._tags.length > 0, "initial journal list renders clickable tags");
  const firstTagBtn = app._tags.find((t) => t.getAttribute("data-tag") === "Botanical Care");
  assert(!!firstTagBtn, "found Botanical Care tag button");
  firstTagBtn.click();
  eq(testLocation.hash, "#tag=Botanical%20Care", "clicking tag writes encoded #tag= hash");
  assert(
    app.innerHTML.includes('data-i18n-tpl="tpl.journalTaggedWith"'),
    "active filter banner carries data-i18n-tpl=tpl.journalTaggedWith"
  );
  assert(
    app._tags
      .filter((t) => t.getAttribute("data-tag") === "Botanical Care")
      .every((t) => t.getAttribute("aria-pressed") === "true"),
    "active tag buttons carry aria-pressed=true"
  );
  assert(
    app._tags
      .filter((t) => t.getAttribute("data-tag") !== "Botanical Care")
      .every((t) => t.getAttribute("aria-pressed") === "false"),
    "inactive tag buttons carry aria-pressed=false"
  );

  // Clear filter clears hash and restores focus safely
  focusedEl = null;
  app._clearBtn.click();
  eq(testLocation.hash, "", "clicking #journalClearFilter clears URL hash");
  assert(focusedEl !== null, "clearing filter restores focus safely");
  assert(!app.innerHTML.includes("journalClearFilter"), "clear filter removes banner");

  // Browser back / hashchange without #tag= resets filter
  testLocation.hash = "#tag=Apothecary";
  (listeners.window.hashchange || []).forEach((fn) => fn());
  assert(app.innerHTML.includes("Apothecary"), "hashchange to #tag=Apothecary filters list");
  testLocation.hash = "";
  (listeners.window.hashchange || []).forEach((fn) => fn());
  assert(!app.innerHTML.includes("journalClearFilter"), "hashchange to empty hash resets filter");

  // Switching language re-renders dates in Spanish and triggers translateTree
  activeLang = "es";
  translateTreeCalls = 0;
  (listeners.document["yl-language-changed"] || []).forEach((fn) => fn());
  assert(
    /15 de julio de 2026/i.test(app.innerHTML),
    "yl-language-changed re-renders localized Spanish dates"
  );
  assert(translateTreeCalls > 0, "yl-language-changed translates re-rendered journalApp");

  // Fallback detail view renders semantic <button type="button" id="journalBackBtn">
  // and detail tag clicks write #tag=<encoded-tag>
  const fallbackEngine = makeJournalEngine({
    byId: (id) => {
      if (id === "journalApp") return app;
      if (id === "journalClearFilter") return app._clearBtn;
      if (id === "journalBackBtn") return app._backBtn;
      return null;
    },
    attrEsc: (s) =>
      String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;"),
    rootAbsImage: (s) => (s && s.startsWith("/") ? s : "/" + s),
    formatMoney: (n) => "$" + Number(n || 0),
    renderMarkdown: (md) => "<p>" + md + "</p>",
    wireReveal: () => {},
    enableJournal: false
  });
  activeLang = "en";
  testLocation.hash = "#post-" + journalData.posts[0].id;
  fallbackEngine.initJournalEngine();
  assert(
    app.innerHTML.includes('<button type="button" class="back-link reveal" id="journalBackBtn">'),
    "fallback detail view renders #journalBackBtn as a semantic <button type=button>"
  );
  const detailTag = app._tags[0];
  const expectedTagHash = "#tag=" + encodeURIComponent(detailTag.getAttribute("data-tag"));
  detailTag.click();
  eq(testLocation.hash, expectedTagHash, "detail tag click writes #tag=<encoded-tag>");

  // BreadcrumbList JSON-LD on journal.html
  const ldBlocks = (
    journalHtml.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g) || []
  ).map((b) =>
    JSON.parse(
      b
        .replace(/^<script[^>]*>/, "")
        .replace(/<\/script>$/, "")
        .trim()
    )
  );
  assert(
    ldBlocks.some((b) => b["@type"] === "Blog"),
    "journal.html includes Blog JSON-LD"
  );
  const crumbBlock = ldBlocks.find((b) => b["@type"] === "BreadcrumbList");
  assert(
    !!crumbBlock &&
      Array.isArray(crumbBlock.itemListElement) &&
      crumbBlock.itemListElement.length === 2 &&
      crumbBlock.itemListElement[0].name === "Home" &&
      crumbBlock.itemListElement[1].item === "https://yallternativeliving.com/journal.html",
    "journal.html includes valid BreadcrumbList JSON-LD (Home to Root & Ritual)"
  );

  global.window = prevWin;
  global.document = prevDoc;
}

console.log("\n==================================================");
if (failed > 0) {
  console.error(`Journal Engine Tests: ${passed} passed, ${failed} failed.`);
  process.exit(1);
} else {
  console.log(`Journal Engine Tests: ${passed} passed, 0 failed.`);
  console.log("All Milestone 4 journal engine tests passed!\n");
}
