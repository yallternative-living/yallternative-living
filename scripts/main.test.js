/**
 * @fileoverview Unit tests for shared site behavior in assets/js/main.js
 * Run: node scripts/main.test.js
 */
/* global window */

const { createMockElement, createMockStorage } = require("./lib/mock-dom.js");

// Mock DOM environment for pure Node execution
const mockLocalStorage = createMockStorage();

const MAIN_MOCK_OPTS = {
  styleCustomProperties: true,
  computedInnerHTML: true,
  overrides: {
    closest: function (sel) {
      if (
        sel === "#quiz-submit-btn" &&
        (this.id === "quiz-submit-btn" ||
          (this.attributes && this.attributes.get("id") === "quiz-submit-btn"))
      )
        return this;
      if (sel === ".quiz-next-step" && this.classList.contains("quiz-next-step")) return this;
      if (sel === ".quiz-prev-step" && this.classList.contains("quiz-prev-step")) return this;
      return null;
    }
  }
};
const createEl = (tagName = "div") => createMockElement(tagName, MAIN_MOCK_OPTS);

const mockDocumentElement = createEl("html");
const themeToggleEl = createEl("button");
const wishBodyEl = createEl("div");
const wishFootEl = createEl("div");
const recentlyViewedSectionEl = createEl("section");
const recentlyViewedTrackEl = createEl("div");
const pdpRecentlyViewedSectionEl = createEl("section");
const pdpRecentlyViewedTrackEl = createEl("div");

recentlyViewedSectionEl.querySelector = (sel) => {
  if (
    sel === ".recently-viewed-track" ||
    sel === "#recentlyViewedTrack" ||
    sel === "#pdpRecentlyViewedTrack"
  ) {
    return recentlyViewedTrackEl;
  }
  return null;
};
pdpRecentlyViewedSectionEl.querySelector = (sel) => {
  if (
    sel === ".recently-viewed-track" ||
    sel === "#recentlyViewedTrack" ||
    sel === "#pdpRecentlyViewedTrack"
  ) {
    return pdpRecentlyViewedTrackEl;
  }
  return null;
};

const elementsById = new Map();
const mockDocument = {
  documentElement: mockDocumentElement,
  getElementById: (id) => {
    if (elementsById.has(id)) return elementsById.get(id);
    if (id === "themeToggle") return themeToggleEl;
    if (id === "wishBody") return wishBodyEl;
    if (id === "recently-viewed-section") {
      return mockDocument.body.classList.contains("pdp-page") ? null : recentlyViewedSectionEl;
    }
    if (id === "recentlyViewedTrack") return recentlyViewedTrackEl;
    if (id === "pdpRecentlyViewedSection") {
      return mockDocument.body.classList.contains("pdp-page") ? pdpRecentlyViewedSectionEl : null;
    }
    if (id === "pdpRecentlyViewedTrack") return pdpRecentlyViewedTrackEl;
    return null;
  },
  querySelector: (sel) => {
    if (sel === "#themeToggle" || sel === ".theme-toggle") return themeToggleEl;
    if (sel === "#wishBody" || sel === ".wish-body") return wishBodyEl;
    if (sel === ".wish-drawer-foot") return wishFootEl;
    if (sel === "#recently-viewed-section" || sel === ".recently-viewed-section") {
      return mockDocument.body.classList.contains("pdp-page") ? null : recentlyViewedSectionEl;
    }
    if (sel === "#pdpRecentlyViewedSection" || sel === ".pdp-recently-viewed-section") {
      return mockDocument.body.classList.contains("pdp-page") ? pdpRecentlyViewedSectionEl : null;
    }
    return null;
  },
  querySelectorAll: (sel) => {
    if (sel === ".wish-count") return [createEl("span")];
    return [];
  },
  createElement: (tag) => createEl(tag),
  body: createEl("body"),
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
    href: "https://yallternativeliving.com",
    hash: "",
    search: "",
    pathname: "/",
    hostname: "yallternativeliving.com",
    origin: "https://yallternativeliving.com"
  },
  addEventListener: () => {}
};

global.window = mockWindow;
global.document = mockDocument;
global.localStorage = mockLocalStorage;
global.navigator = { userAgent: "node" };

const main = require("../assets/js/main.js");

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

console.log("Running main.js unit tests...\n");

/* 1. attrEsc */
eq(
  main.attrEsc("<script>alert('xss & \"foo\"')</script>"),
  "&lt;script&gt;alert(&#39;xss &amp; &quot;foo&quot;&#39;)&lt;/script&gt;",
  "attrEsc escapes special HTML characters"
);
eq(main.attrEsc(null), "", "attrEsc handles null input");
eq(main.attrEsc(undefined), "", "attrEsc handles undefined input");
eq(main.attrEsc(123), "123", "attrEsc handles numeric input");
eq(main.attrEsc(0), "0", "attrEsc handles zero (falsy number)");
eq(main.attrEsc(true), "true", "attrEsc handles boolean input");
eq(main.attrEsc(false), "false", "attrEsc handles false (falsy boolean)");
eq(
  main.attrEsc({ toString: () => '<b>"x"</b>' }),
  "&lt;b&gt;&quot;x&quot;&lt;/b&gt;",
  "attrEsc coerces and escapes non-string objects"
);
eq(main.attrEsc(["<a>", "<b>"]), "&lt;a&gt;,&lt;b&gt;", "attrEsc coerces and escapes arrays");
eq(main.attrEsc("Clean String"), "Clean String", "attrEsc leaves clean string unchanged");

/* 1b. safeUrl */
eq(
  main.safeUrl("https://example.com/rsvp"),
  "https://example.com/rsvp",
  "safeUrl allows https URLs"
);
eq(main.safeUrl("http://example.com"), "http://example.com", "safeUrl allows http URLs");
eq(main.safeUrl("/local/path"), "/local/path", "safeUrl allows root-relative paths");
eq(main.safeUrl("javascript:alert(1)"), "", "safeUrl rejects javascript: URLs");
eq(main.safeUrl("data:text/html,evil"), "", "safeUrl rejects data: URLs");
eq(main.safeUrl(""), "", "safeUrl handles empty string");
eq(main.safeUrl(null), "", "safeUrl handles null input");

/* 1c. safeLinkUrl -- the scheme gate for links typed into a journal post.
   Wider than safeUrl (mailto: and plain relative paths are legitimate in a
   blog post) but it still has to refuse anything that can execute. */
eq(
  main.safeLinkUrl("https://example.com/a?b=1&c=2"),
  "https://example.com/a?b=1&c=2",
  "safeLinkUrl allows https URLs"
);
eq(main.safeLinkUrl("http://example.com"), "http://example.com", "safeLinkUrl allows http URLs");
eq(
  main.safeLinkUrl("mailto:hello@example.com"),
  "mailto:hello@example.com",
  "safeLinkUrl allows mailto links"
);
eq(
  main.safeLinkUrl("shop.html#gift-cards"),
  "shop.html#gift-cards",
  "safeLinkUrl allows a plain relative page link"
);
eq(main.safeLinkUrl("/journal.html"), "/journal.html", "safeLinkUrl allows root-relative paths");
eq(main.safeLinkUrl("#ingredients"), "#ingredients", "safeLinkUrl allows same-page anchors");
eq(main.safeLinkUrl("javascript:alert(1)"), "", "safeLinkUrl rejects javascript: URLs");
eq(
  main.safeLinkUrl("JaVaScRiPt:alert(1)"),
  "",
  "safeLinkUrl rejects javascript: regardless of case"
);
eq(
  main.safeLinkUrl("   javascript:alert(1)"),
  "",
  "safeLinkUrl rejects javascript: hidden behind leading whitespace"
);
eq(
  main.safeLinkUrl("java\tscript:alert(1)"),
  "",
  "safeLinkUrl rejects javascript: split by a tab (browsers strip it before parsing)"
);
eq(main.safeLinkUrl("data:text/html,<h1>x</h1>"), "", "safeLinkUrl rejects data: URLs");
eq(main.safeLinkUrl("vbscript:msgbox(1)"), "", "safeLinkUrl rejects vbscript: URLs");
eq(main.safeLinkUrl(""), "", "safeLinkUrl handles empty string");
eq(main.safeLinkUrl(null), "", "safeLinkUrl handles null input");

/* 1d. renderMarkdown -- the journal post body renderer.
   It writes straight into innerHTML, so the security cases below matter more
   than the breadth of Markdown supported. */

// --- backward compatibility: content containing no Markdown at all must
// produce byte-for-byte the same HTML the pre-Markdown renderer did, so a
// post written as plain paragraphs never changes appearance.
//
// Deliberately checked against FIXTURES rather than the live
// assets/data/journal/*.json: the real posts are editable content and may
// legitimately start using headings/bold/lists (they now do), which would
// make a live-data assertion fail for a non-bug. The property worth locking
// down is about plain text, not about whatever happens to be published.
const legacyRender = (content) =>
  content
    .split("\n\n")
    .map((p) => "<p>" + main.attrEsc(p) + "</p>")
    .join("");
const plainTextPosts = [
  "A single paragraph with no formatting at all.",
  "First paragraph.\n\nSecond paragraph.\n\nThird one.",
  // Trailing spaces before the break: exactly how the pre-Markdown posts in
  // journal/*.json were written, and a case a naive trim() would break.
  "Ends with a space before the break. \n\nAnd continues here.",
  // Apostrophes/ampersands must still be escaped the same way.
  "We've all been there & it's fine.",
  // A line starting with a digit that is NOT a numbered list ("2012," has a
  // comma, not the "1. " marker) must stay an ordinary paragraph.
  "2012, was a year.\n\nSo was 2013."
];
plainTextPosts.forEach((content, i) => {
  eq(
    main.renderMarkdown(content),
    legacyRender(content),
    "renderMarkdown renders plain-text post #" + (i + 1) + " exactly as the old code did"
  );
});

// --- XSS: HTML in a post can never become live markup.
eq(
  main.renderMarkdown("<script>alert(1)</script>"),
  "<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>",
  "renderMarkdown escapes a <script> tag in post content"
);
assert(
  main.renderMarkdown('<img src=x onerror="alert(1)">').indexOf("<img") === -1,
  "renderMarkdown never emits an <img> tag from post content"
);
assert(
  main.renderMarkdown("## <iframe src=evil>").indexOf("<iframe") === -1,
  "renderMarkdown escapes HTML inside a heading"
);
assert(
  main.renderMarkdown("- <svg onload=alert(1)>").indexOf("<svg") === -1,
  "renderMarkdown escapes HTML inside a list item"
);
assert(
  main.renderMarkdown("**<b>bold</b>**") === "<p><strong>&lt;b&gt;bold&lt;/b&gt;</strong></p>",
  "renderMarkdown formats around escaped HTML instead of un-escaping it"
);
eq(
  main.renderMarkdown("[x](javascript:alert(1))"),
  "<p>x</p>",
  "renderMarkdown drops a javascript: link and keeps only its words"
);
assert(
  main.renderMarkdown("[x](javascript:alert(1))").indexOf("javascript") === -1,
  "renderMarkdown never puts javascript: in the output at all"
);
assert(
  main.renderMarkdown("[x](data:text/html,<script>alert(1)</script>)").indexOf("<a ") === -1,
  "renderMarkdown emits no anchor for a data: URL"
);
assert(
  main.renderMarkdown('[x](https://ok.test/" onmouseover="alert(1))').indexOf('"alert(1)"') === -1,
  "renderMarkdown can't be broken out of an href attribute"
);

// --- ONE implementation: main.renderMarkdown delegates to assets/js/markdown.js,
// the file the build renders the static journal pages through. Every post on
// disk must come out byte-identical from both entry points.
(function markdownParity() {
  const mdModule = require("../assets/js/markdown.js");
  const fsParity = require("fs");
  const pathParity = require("path");
  const postsDir = pathParity.join(__dirname, "fixtures/catalog/journal");
  const posts = fsParity
    .readdirSync(postsDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(fsParity.readFileSync(pathParity.join(postsDir, f), "utf8")));
  assert(posts.length > 0, "markdown parity check has posts to compare");
  posts.forEach((post) => {
    eq(
      main.renderMarkdown(post.content),
      mdModule.renderMarkdown(post.content),
      'main.js renders "' + post.title + '" exactly as assets/js/markdown.js does'
    );
  });
  const build = require("./build-site-data.js");
  assert(
    build.renderMarkdown === mdModule.renderMarkdown,
    "the build renders posts through the same module function"
  );
})();

// --- formatting a shop owner actually uses.
eq(
  main.renderMarkdown("First para.\n\nSecond para."),
  "<p>First para.</p><p>Second para.</p>",
  "renderMarkdown keeps blank-line-separated paragraphs"
);
eq(
  main.renderMarkdown("## Section\n\n### Sub-section"),
  "<h3>Section</h3><h4>Sub-section</h4>",
  "renderMarkdown starts post headings at h3 so the page outline never skips a level"
);
eq(
  main.renderMarkdown("**bold** and _italic_ and *italic* and __bold__"),
  "<p><strong>bold</strong> and <em>italic</em> and <em>italic</em> and <strong>bold</strong></p>",
  "renderMarkdown handles both bold and italic spellings"
);
eq(
  main.renderMarkdown("soap_batch_2 is a name"),
  "<p>soap_batch_2 is a name</p>",
  "renderMarkdown leaves underscores inside a word alone"
);
eq(
  main.renderMarkdown("- one\n- two"),
  "<ul><li>one</li><li>two</li></ul>",
  "renderMarkdown builds a bullet list"
);
eq(
  main.renderMarkdown("1. one\n2. two"),
  "<ol><li>one</li><li>two</li></ol>",
  "renderMarkdown builds a numbered list"
);
eq(
  main.renderMarkdown("Intro:\n- one\n\nAfter."),
  "<p>Intro:</p><ul><li>one</li></ul><p>After.</p>",
  "renderMarkdown closes a list before the next paragraph"
);
eq(
  main.renderMarkdown("[our shop](shop.html) and [email](mailto:hi@example.com)"),
  '<p><a href="shop.html">our shop</a> and <a href="mailto:hi@example.com">email</a></p>',
  "renderMarkdown links to a page and an email address"
);
eq(
  main.renderMarkdown("[Arnica](https://en.wikipedia.org/wiki/Arnica_(plant))"),
  '<p><a href="https://en.wikipedia.org/wiki/Arnica_(plant)">Arnica</a></p>',
  "renderMarkdown handles a URL containing parentheses"
);
eq(
  main.renderMarkdown("Tea & honey"),
  "<p>Tea &amp; honey</p>",
  "renderMarkdown escapes ampersands in ordinary text"
);
eq(main.renderMarkdown(""), "", "renderMarkdown handles empty content");
eq(main.renderMarkdown(null), "", "renderMarkdown handles missing content");

/* 2. pickFeatured */
const sampleProducts = [
  { id: "salve-1", featured: true },
  { id: "salve-2", featured: false },
  { id: "soak-1", featured: true }
];
eq(main.pickFeatured(sampleProducts).length, 2, "pickFeatured filters featured items");
eq(main.pickFeatured([{ id: "a", featured: false }]), [], "pickFeatured handles no featured items");
eq(main.pickFeatured([]), [], "pickFeatured handles empty array");

/* 3. addToCartHTML */
const giftCard = { id: "yallternative-gift-card" };
/* The mock document has no #giftCardModal, i.e. this is any page but
   shop.html: the link must carry the shopper TO the shop, where the dialog
   opens on that hash. A bare "#gift-cards" here was a dead link on the
   home page. */
assert(
  main.addToCartHTML(giftCard).includes('href="shop.html#gift-cards"'),
  "addToCartHTML special-cases gift cards (off-shop: links to the shop's configurator)"
);

const soldOut = { id: "salve-1", name: "Salve", price: 15, stock: 0 };
assert(main.addToCartHTML(soldOut).includes("Sold Out"), "addToCartHTML handles sold out items");
assert(main.addToCartHTML(soldOut).includes("disabled"), "addToCartHTML disables sold out button");
assert(
  main.addToCartHTML(soldOut).includes("yl-notify-toggle"),
  "addToCartHTML includes notify button for sold out items"
);
assert(
  main.addToCartHTML(soldOut).includes("Notify Me When in Stock"),
  "addToCartHTML includes notify button label for sold out items"
);

const comingSoon = { id: "salve-1", name: "Salve", price: 15, comingSoon: true };
assert(
  main.addToCartHTML(comingSoon).includes("Coming Soon"),
  "addToCartHTML handles coming soon items"
);
assert(
  main.addToCartHTML(comingSoon).includes("yl-notify-toggle"),
  "addToCartHTML includes notify button for coming soon items"
);
assert(
  main.addToCartHTML(comingSoon).includes("Notify Me When in Stock"),
  "addToCartHTML includes notify button label for coming soon items"
);

// Gated with enableRestockAlerts === false
window.YL_CONTENT = { site: { enableRestockAlerts: false } };
assert(
  !main.addToCartHTML(soldOut).includes("yl-notify-toggle"),
  "addToCartHTML hides notify button when enableRestockAlerts is false (sold out)"
);
assert(
  !main.addToCartHTML(comingSoon).includes("yl-notify-toggle"),
  "addToCartHTML hides notify button when enableRestockAlerts is false (coming soon)"
);
window.YL_CONTENT = { site: { enableRestockAlerts: true } };

/* Per-variant sold-out (soldOut: true on a variants option) */
const partialSoldOut = {
  id: "tank",
  name: "Tank",
  price: 30,
  blurb: "b",
  image: "i.jpg",
  category: "apparel",
  variants: {
    name: "Size",
    options: [
      { label: "S", priceDelta: 0, soldOut: true },
      { label: "M", priceDelta: 0 },
      { label: "L", priceDelta: 2 }
    ]
  }
};
const partialBtn = main.addToCartHTML(partialSoldOut);
assert(
  !partialBtn.includes("S[") && partialBtn.includes("M[+0.00]|L[+2.00]"),
  "addToCartHTML excludes sold-out options from data-item-custom1-options"
);
assert(
  partialBtn.includes('data-item-custom1-value="M"'),
  "addToCartHTML defaults custom1-value to the first available (non-sold-out) option"
);
assert(partialBtn.includes("Add to Cart"), "addToCartHTML stays buyable with sizes remaining");

const partialSelect = main.variantSelectHTML(partialSoldOut);
assert(
  /<input type="radio"[^>]*value="S"[^>]*disabled/.test(partialSelect),
  "variantSelectHTML disables a sold-out option"
);
assert(
  partialSelect.includes("S <small>sold out</small>"),
  "variantSelectHTML labels a sold-out option as sold out"
);
assert(
  /<input type="radio"[^>]*value="M"[^>]*checked/.test(partialSelect),
  "variantSelectHTML pre-selects the first available option"
);
assert(
  !/<input type="radio"[^>]*value="L"[^>]*(disabled|checked)/.test(partialSelect),
  "variantSelectHTML leaves later available options plain"
);

const allSoldOut = {
  id: "tank",
  name: "Tank",
  price: 30,
  blurb: "b",
  image: "i.jpg",
  category: "apparel",
  variants: {
    name: "Size",
    options: [
      { label: "S", priceDelta: 0, soldOut: true },
      { label: "M", priceDelta: 0, soldOut: true }
    ]
  }
};
const allSoldOutBtn = main.addToCartHTML(allSoldOut);
assert(
  allSoldOutBtn.includes("Sold Out") && allSoldOutBtn.includes("disabled"),
  "addToCartHTML treats every-variant-sold-out as a sold-out product"
);
assert(
  allSoldOutBtn.includes("yl-notify-toggle"),
  "addToCartHTML keeps the restock-alert signup when every variant is sold out"
);

/* Sale badge + strikethrough price (sale/originalPrice baked by build-site-data.js) */
const onSale = {
  id: "salve-2",
  name: "Salve",
  price: 19,
  originalPrice: 20,
  sale: { label: "Healing Sale" },
  blurb: "b",
  image: "i.jpg",
  category: "salves"
};
/* A card wears ONE badge on its photo (cardFlagHTML), by priority: coming
   soon, sold out, sale, bestseller. The stock line by the price
   (stockBadgeHTML) is the only other place availability is said, and it
   never repeats what the flag says. They used to be up to three stacked
   bars out of one function (2026-12 shop audit). */
eq(
  main.cardFlagHTML(onSale),
  '<span class="card-flag card-flag-sale">Healing Sale</span>',
  "cardFlagHTML renders the sale label as the card's flag"
);
eq(main.stockBadgeHTML(onSale), "", "stockBadgeHTML no longer repeats the sale label");
eq(
  main.stockBadgeHTML({ id: "x", price: 20 }),
  "",
  "stockBadgeHTML renders nothing without tracked stock"
);
eq(
  main.cardFlagHTML({ id: "x", price: 20 }),
  "",
  "cardFlagHTML renders nothing for a plain product"
);
eq(
  main.cardFlagHTML({ ...onSale, comingSoon: true, tags: ["bestseller"] }),
  '<span class="card-flag card-flag-soon">Coming Soon</span>',
  "cardFlagHTML: coming soon outranks a sale and a bestseller tag"
);
eq(
  main.cardFlagHTML({ ...onSale, stock: 0, tags: ["bestseller"] }),
  '<span class="card-flag card-flag-sold-out">Sold out</span>',
  "cardFlagHTML: sold out outranks a sale and a bestseller tag"
);
eq(
  main.cardFlagHTML({ ...onSale, tags: ["bestseller"] }),
  '<span class="card-flag card-flag-sale">Healing Sale</span>',
  "cardFlagHTML: a sale outranks the bestseller tag"
);
eq(
  main.cardFlagHTML({ id: "x", price: 20, bestseller: true }),
  '<span class="card-flag card-flag-bestseller">Bestseller</span>',
  "cardFlagHTML renders the boolean bestseller toggle as the flag"
);
eq(
  main.cardFlagHTML({ id: "x", price: 20, bestseller: false }),
  "",
  "cardFlagHTML renders nothing when bestseller is false"
);
eq(
  main.cardFlagHTML({ ...onSale, comingSoon: true, bestseller: true }),
  '<span class="card-flag card-flag-soon">Coming Soon</span>',
  "cardFlagHTML: coming soon outranks a sale and boolean bestseller"
);
eq(
  main.cardFlagHTML({ ...onSale, stock: 0, bestseller: true }),
  '<span class="card-flag card-flag-sold-out">Sold out</span>',
  "cardFlagHTML: sold out outranks a sale and boolean bestseller"
);
eq(
  main.cardFlagHTML({ ...onSale, bestseller: true }),
  '<span class="card-flag card-flag-sale">Healing Sale</span>',
  "cardFlagHTML: a sale outranks boolean bestseller"
);
eq(
  main.cardFlagHTML({ id: "x", price: 20, tags: ["vegan", "bestseller"] }),
  '<span class="card-flag card-flag-bestseller">Bestseller</span>',
  "cardFlagHTML renders the legacy bestseller tag as the flag"
);
eq(
  main.cardFlagHTML({ ...onSale, sale: { label: '<img src=x onerror="1">' } }),
  '<span class="card-flag card-flag-sale">&lt;img src=x onerror=&quot;1&quot;&gt;</span>',
  "cardFlagHTML escapes a CMS-authored sale label"
);
eq(
  main.stockBadgeHTML({ ...onSale, stock: 3 }),
  '<span class="stock-badge low-stock" data-i18n-tpl="tpl.onlyLeft" data-i18n-vars="{&quot;count&quot;:3}">Only 3 left</span>',
  "stockBadgeHTML is the low-stock line alone on a product that is on sale"
);
eq(
  main.cardFlagHTML({ ...onSale, stock: 3 }),
  '<span class="card-flag card-flag-sale">Healing Sale</span>',
  "...while the flag keeps the sale label: low stock never takes the photo"
);
{
  /* Exactly one flag element per card, whatever is true of the product. */
  const everything = { ...onSale, comingSoon: true, stock: 0, tags: ["bestseller"] };
  eq(
    (main.cardFlagHTML(everything).match(/class="card-flag /g) || []).length,
    1,
    "cardFlagHTML never returns more than one flag"
  );
}

/* Live stock (GET /api/inventory): the Worker's live count replaces the
   static `stock` of tracked products only, in place, and never invents a
   count for a product the CMS does not track. */
{
  const liveProducts = [
    { id: "tee", stock: 10 },
    { id: "balm", stock: 3 },
    { id: "soak", stock: null },
    { id: "made-to-order" },
    { id: "same", stock: 4 }
  ];
  const changed = main.applyLiveInventory(
    {
      products: {
        tee: { available: 7, tracked: true },
        balm: { available: 0, tracked: true },
        soak: { available: 5, tracked: true },
        "made-to-order": { available: 2, tracked: true },
        same: { available: 4, tracked: true },
        unknown: { available: 1, tracked: true }
      }
    },
    liveProducts
  );
  eq(changed, ["tee", "balm"], "applyLiveInventory returns only the ids whose count moved");
  eq(liveProducts[0].stock, 7, "a live count replaces the static one in place");
  eq(liveProducts[1].stock, 0, "...down to zero, which the card's flag renders as Sold out");
  eq(
    main.cardFlagHTML(liveProducts[1]),
    '<span class="card-flag card-flag-sold-out">Sold out</span>',
    "a live count of zero puts Sold out on the card's photo"
  );
  eq(
    main.stockBadgeHTML(liveProducts[1]),
    "",
    "...and the stock line by the price does not say it a second time"
  );
  eq(
    main.stockBadgeHTML(liveProducts[0]),
    "",
    "a live count above the low-stock threshold prints no stock line"
  );
  eq(liveProducts[2].stock, null, "an untracked product (stock null) is never given a count");
  assert(!("stock" in liveProducts[3]), "...nor one with no stock field at all");
  eq(
    main.applyLiveInventory({ products: { tee: { available: -2, tracked: true } } }, liveProducts),
    [],
    "a negative or non-numeric answer is ignored"
  );
  eq(
    main.applyLiveInventory({ products: { tee: { available: 1, tracked: false } } }, liveProducts),
    [],
    "...and so is a row the Worker does not mark tracked"
  );
  eq(main.applyLiveInventory(null, liveProducts), [], "no payload, no change");
  eq(main.applyLiveInventory({ products: [] }, undefined), [], "no products, no change");
  eq(main.LIVE_INVENTORY_URL, "/api/inventory", "the shop reads the Worker's /api/inventory");
  eq(
    main.lowStockBadgeHTML(2),
    '<span class="stock-badge low-stock" data-i18n-tpl="tpl.onlyLeft" data-i18n-vars="{&quot;count&quot;:2}">Only 2 left</span>',
    "one badge string for cards and the PDP"
  );
}
/* Sizes counted separately: the live answer carries each size's own count,
   and a size that reaches 0 is switched off the way the build switches off
   one the CMS says is at 0 -- but a size the owner switched off by hand is
   never switched back on by a count. */
{
  const sized = [
    {
      id: "sized-tee",
      stock: 6,
      stockByOption: true,
      variants: {
        options: [
          { label: "S", stock: 1 },
          { label: "L", stock: 3 },
          { label: "XL", stock: 2, soldOut: true },
          { label: "2X", stock: 0, soldOut: true, countSoldOut: true }
        ]
      }
    },
    { id: "shared", stock: 4, variants: { options: [{ label: "A" }, { label: "B" }] } }
  ];
  const moved = main.applyLiveInventory(
    {
      products: {
        "sized-tee": { available: 5, tracked: true, options: { S: 0, L: 3, XL: 2, "2X": 2 } },
        shared: { available: 4, tracked: true, options: { A: 1 } }
      }
    },
    sized
  );
  eq(moved, ["sized-tee"], "a product whose sizes moved is reported changed");
  const [s, l, xl, xxl] = sized[0].variants.options;
  eq(
    [s.stock, s.soldOut, s.countSoldOut],
    [0, true, true],
    "a size the ledger has none of is switched off"
  );
  eq([l.stock, Boolean(l.soldOut)], [3, false], "a size whose count did not move stays on sale");
  eq(
    [xl.stock, xl.soldOut, xl.countSoldOut],
    [2, true, undefined],
    "a size switched off by hand stays off whatever its count"
  );
  eq(
    [xxl.stock, xxl.soldOut, xxl.countSoldOut],
    [2, false, false],
    "a size the count had switched off comes back when its count does"
  );
  eq(sized[0].stock, 5, "the product's own number is what is left across its sizes");
  eq(
    sized[1].variants.options.map((o) => o.stock),
    [undefined, undefined],
    "a product counted as a whole is never given per-size counts"
  );
  eq(
    main.applyLiveInventory(
      {
        products: {
          "sized-tee": { available: 5, tracked: true, options: { S: 0, L: 3, XL: 2, "2X": 2 } }
        }
      },
      sized
    ),
    [],
    "the same answer twice moves nothing"
  );
  eq(
    main.applyLiveInventory(
      {
        products: {
          "sized-tee": { available: 5, tracked: true, options: { S: null, L: "9", XL: -1 } }
        }
      },
      sized
    ),
    [],
    "a size's count that is not a number is ignored, never read as 0"
  );
}
eq(
  main.priceHTML(onSale),
  '<span class="price">$19 <s class="original-price">$20</s></span>',
  "priceHTML strikes through the pre-sale price during a sale"
);
eq(
  main.priceHTML({ id: "x", price: 8 }),
  '<span class="price">$8</span>',
  "priceHTML renders a plain price when no sale is active"
);
eq(
  main.priceHTML({ id: "x", price: 8, originalPrice: 10 }),
  '<span class="price">$8</span>',
  "priceHTML ignores originalPrice without an active sale"
);
/* A card must never advertise the CEILING. frankincense-salve's base is
   $19.99 with a 1oz option at -$6.00, so its own AggregateOffer floors at
   $13.99 and Google could surface "from $13.99" against a card that says
   $19.99 (audit C, finding L8). Every other variant product has
   priceDelta >= 0 from a base that already is the lowest, and those must
   keep rendering a plain price. */
eq(
  main.priceHTML({
    id: "frankincense-salve",
    price: 19.99,
    variants: { name: "Size", options: [{ label: "2oz" }, { label: "1oz", priceDelta: -6 }] }
  }),
  '<span class="price"><span data-i18n-tpl="tpl.priceFrom" data-i18n-vars="{&quot;price&quot;:&quot;$13.99&quot;}">From $13.99</span></span>',
  "priceHTML says From <floor> when a variant is cheaper than the base price, as a template the translator can render in Spanish"
);
eq(
  main.priceHTML({
    id: "y",
    price: 10,
    variants: { name: "Size", options: [{ label: "2 oz" }, { label: "4 oz", priceDelta: 4 }] }
  }),
  '<span class="price">$10</span>',
  "priceHTML leaves a base-is-cheapest product alone"
);
eq(
  main.priceHTML({
    id: "z",
    price: 19.99,
    variants: {
      name: "Size",
      options: [{ label: "2oz" }, { label: "1oz", priceDelta: -6, soldOut: true }]
    }
  }),
  '<span class="price">$19.99</span>',
  "priceHTML ignores a sold-out cheaper variant -- it is not buyable"
);

/* 1b-ii. The shop CARD's price (2026-12 shop audit). A card with a picker
   shows the price of the option the picker opens on, the same number its
   Add to Cart button charges: frankincense-salve's card said "From $14"
   over a picker preselected on the $20 size. "From" is only for a card with
   no picker to say which option the number belongs to. */
{
  const frank = {
    id: "frankincense-salve",
    name: "Frankincense Salve",
    price: 20,
    blurb: "b",
    image: "assets/img/frankincense-salve.jpg",
    images: ["assets/img/frankincense-salve-2.jpg"],
    category: "salves",
    tags: ["bestseller"],
    variants: {
      name: "Size",
      options: [
        { label: "2 oz", priceDelta: 0 },
        { label: "1 oz", priceDelta: -6 }
      ]
    },
    volumePricing: { minQty: 2, price: 15, label: "2+ for $15 each" }
  };
  eq(main.cardDisplayPrice(frank), 20, "cardDisplayPrice is the preselected option's price");
  eq(
    main.cardPriceHTML(frank),
    '<span class="price">$20</span>',
    "cardPriceHTML prints the preselected option's price, with no From"
  );
  eq(
    main.priceHTML(frank).includes("From $14"),
    true,
    "(priceHTML, which the picker-less surfaces use, still says From <floor>)"
  );
  const firstGone = {
    ...frank,
    variants: {
      name: "Size",
      options: [
        { label: "2 oz", priceDelta: 0, soldOut: true },
        { label: "1 oz", priceDelta: -6 }
      ]
    }
  };
  eq(
    main.cardPriceHTML(firstGone),
    '<span class="price">$14</span>',
    "cardPriceHTML follows the picker to the first option that is not sold out"
  );
  eq(main.cardDisplayPrice(firstGone), 14, "...and cardDisplayPrice with it");
  const soon = { ...frank, comingSoon: true };
  eq(
    main.cardPriceHTML(soon),
    main.priceHTML(soon),
    "a coming-soon card has no picker, so its price is priceHTML's From <floor>"
  );
  eq(main.cardDisplayPrice(soon), 14, "...and it sorts on that floor");
  eq(
    main.cardPriceHTML({ id: "plain", price: 8 }),
    '<span class="price">$8</span>',
    "cardPriceHTML renders a plain price for a product with no options"
  );
  eq(
    main.cardPriceHTML({
      ...onSale,
      variants: { name: "Size", options: [{ label: "2 oz" }, { label: "4 oz", priceDelta: 4 }] }
    }),
    '<span class="price">$19 <s class="original-price">$20</s></span>',
    "cardPriceHTML keeps the struck-through pre-sale price on the base option"
  );

  /* Option labels carry each option's own price, never the delta. */
  const frankSelect = main.variantSelectHTML(frank);
  assert(
    frankSelect.includes('2 oz <small class="pdp-variant-price">&middot; $20</small>') &&
      frankSelect.includes('1 oz <small class="pdp-variant-price">&middot; $14</small>'),
    "variantSelectHTML prints each option's own price where the options differ in price"
  );
  assert(
    /<input type="radio"[^>]*value="2 oz" data-delta="0" checked>/.test(frankSelect) &&
      /<input type="radio"[^>]*value="1 oz" data-delta="-6">/.test(frankSelect),
    "...and leaves value and data-delta as the cart contract has them"
  );
  assert(
    main
      .variantSelectHTML(partialSoldOut)
      .includes(
        'value="S" data-delta="0" disabled aria-disabled="true" data-sold-out="true"><span>S <small>sold out</small></span>'
      ),
    "a sold-out option keeps its sold-out label and takes no price"
  );
  assert(
    main
      .variantSelectHTML(partialSoldOut)
      .includes('M <small class="pdp-variant-price">&middot; $30</small>') &&
      main
        .variantSelectHTML(partialSoldOut)
        .includes('L <small class="pdp-variant-price">&middot; $32</small>'),
    "...while the options still on sale each say what they cost"
  );
  const samePrice = main.variantSelectHTML({
    id: "tee",
    name: "Tee",
    price: 31,
    variants: { name: "Size", options: [{ label: "S" }, { label: "M" }] }
  });
  assert(
    samePrice.includes("<span>S</span>") && samePrice.includes("<span>M</span>"),
    "options that all cost the same are not given a price each"
  );
  assert(
    !samePrice.includes("variant-selected-full"),
    "short option labels get no spelled-out copy under the picker"
  );
  const longLabel = "Black Lava & Pink Himalayan Salt (Protection + Self Love)";
  const longSelect = main.variantSelectHTML({
    id: "keychain",
    name: "Keychain",
    price: 8,
    variants: { name: "Blend", options: [{ label: longLabel }, { label: "Short" }] }
  });
  assert(
    longSelect.includes(
      "<span>Black Lava &amp; Pink Himalayan Salt (Protection + Self Love)</span>"
    ) && !longSelect.includes("variant-selected-full"),
    "long option labels render directly inside wrapping pills with no mirror span"
  );

  /* The card itself. */
  const card = main.cardHTML(frank);
  eq(
    (card.match(/class="card-flag /g) || []).length,
    1,
    "cardHTML puts exactly one flag on the photo"
  );
  assert(
    card.includes('<span class="card-flag card-flag-bestseller">Bestseller</span>'),
    "...and for a bestseller with nothing else to say it is Bestseller"
  );
  assert(
    !/tag-pill[^>]*>[^<]*bestseller/i.test(card),
    "the raw lower-case bestseller tag is no longer printed as a pill as well"
  );
  eq(
    (card.match(/2\+ for/g) || []).length,
    1,
    "cardHTML states the multi-buy deal once (it was a badge AND a note)"
  );
  assert(
    card.includes('class="volume-pricing-note"') && !card.includes("volume-badge"),
    "...as the note, with no volume badge"
  );
  assert(!card.includes("From $"), "cardHTML prints no From on a card that has a picker");
  assert(
    card.includes('<span class="price">$20</span>'),
    "cardHTML shows the preselected option's price"
  );
  const mediaLinks = card.match(/<a class="card-media-link"[^>]*>/g) || [];
  eq(mediaLinks.length, 1, "cardHTML wraps the photo in one link");
  eq(
    mediaLinks[0],
    '<a class="card-media-link" href="/products/frankincense-salve.html" tabindex="-1" aria-hidden="true">',
    "the photo link goes to the product page and stays out of the tab order: the title is the announced link"
  );
  assert(
    card.includes('<a class="card-title-link" href="/products/frankincense-salve.html">'),
    "the title links to the same page"
  );
  assert(
    !card.includes('role="button"') && !card.includes("tpl.enlargePhoto"),
    "no slide is a lightbox button any more"
  );
  const dotTabs = (card.match(/class="card-gallery-dot[^>]*tabindex="(-?\d)"/g) || []).map(
    function (m) {
      return m.slice(m.lastIndexOf('tabindex="') + 10, -1);
    }
  );
  eq(dotTabs, ["0", "-1"], "the photo dots are one tab stop: a roving tabindex");
  assert(
    card.indexOf('class="card-compare-btn"') > card.indexOf('class="card-topline"') &&
      card.indexOf('class="card-compare-btn"') < card.indexOf("<h3"),
    "Compare has a slot of its own on the card's first line, not on the photo"
  );
  assert(
    card.indexOf('class="wish-btn') > card.indexOf('class="card-media"') &&
      card.indexOf('class="wish-btn') < card.indexOf('class="card-body"'),
    "the heart is a child of the photo box"
  );

  /* A card that cannot be bought: flag, price, the one action. */
  const soonCard = main.cardHTML(soon);
  assert(
    soonCard.includes("card-unavailable") &&
      soonCard.includes('<span class="card-flag card-flag-soon">Coming Soon</span>'),
    "a coming-soon card is marked and flagged"
  );
  assert(
    !soonCard.includes("variant-select") && !soonCard.includes("yl-add-item"),
    "a coming-soon card carries no picker and no Add to Cart"
  );
  assert(!/<button[^>]*disabled/.test(soonCard), "...and no inert button repeating the flag");
}

/* 1b-iii. Buyable first, under every sort (2026-12 shop audit: "Price: Low
   to High" put two Coming Soon placeholders at positions 3 and 4). */
{
  const list = [
    { id: "soon-cheap", name: "Aa Soon", price: 5, comingSoon: true },
    { id: "mid", name: "Mm Mid", price: 12 },
    { id: "soon-dear", name: "Zz Soon", price: 40, comingSoon: true },
    { id: "cheap", name: "Zz Cheap", price: 8 },
    { id: "dear", name: "Bb Dear", price: 30 }
  ];
  const ids = function (mode) {
    return main.sortProducts(list, mode).map(function (p) {
      return p.id;
    });
  };
  eq(
    ids("featured"),
    ["mid", "cheap", "dear", "soon-cheap", "soon-dear"],
    "sortProducts(featured) keeps catalogue order within buyable-first"
  );
  eq(
    ids("price-asc"),
    ["cheap", "mid", "dear", "soon-cheap", "soon-dear"],
    "sortProducts(price-asc) sorts each half and keeps coming-soon last"
  );
  eq(
    ids("price-desc"),
    ["dear", "mid", "cheap", "soon-dear", "soon-cheap"],
    "sortProducts(price-desc) sorts each half and keeps coming-soon last"
  );
  eq(
    ids("name-asc"),
    ["dear", "mid", "cheap", "soon-cheap", "soon-dear"],
    "sortProducts(name-asc) sorts each half and keeps coming-soon last"
  );
  eq(list[0].id, "soon-cheap", "sortProducts does not reorder the list it was given");

  const ratedList = [
    { id: "unrated", name: "Unrated", price: 10 },
    {
      id: "soon-top",
      name: "Soon Top",
      price: 10,
      comingSoon: true,
      rating: { value: 5, count: 9 }
    },
    { id: "four-five", name: "Four Five", price: 10, rating: { value: 4.5, count: 10 } },
    { id: "five-two", name: "Five Two", price: 10, rating: { value: 5, count: 2 } },
    { id: "five-six", name: "Five Six", price: 10, rating: { value: 5, count: 6 } }
  ];
  eq(
    main.sortProducts(ratedList, "rating-desc").map(function (p) {
      return p.id;
    }),
    ["five-six", "five-two", "four-five", "unrated", "soon-top"],
    "sortProducts(rating-desc) orders rated ahead of unrated by value then count, keeping coming-soon last"
  );
}

/* 1c. ratingHTML -- shows from 1 real review now, not 3+ (docs/archive/
   2026-09-01/research/research-K-reviews-ugc.md §3/§5). */
assert(
  main.ratingHTML({ id: "x", rating: { value: 5, count: 3 } }) !== "",
  "ratingHTML renders at 3 reviews (the old threshold still works)"
);
const oneReviewHtml = main.ratingHTML({ id: "x", rating: { value: 5, count: 1 } });
assert(oneReviewHtml !== "", "ratingHTML renders from a single real review");
assert(
  oneReviewHtml.includes('<div class="card-rating">'),
  "ratingHTML wraps a single-review card in .card-rating"
);
assert(
  oneReviewHtml.includes('class="card-rating-count"') &&
    oneReviewHtml.includes("5.0 &middot; 1 review"),
  "ratingHTML shows a visible '5.0 · 1 review' count, singular, next to the stars"
);
assert(
  oneReviewHtml.includes("Rated 5.0 out of 5 stars, 1 review</span>"),
  "ratingHTML keeps the sr-only text accurate for a single review (singular 'review')"
);
const twoReviewHtml = main.ratingHTML({ id: "x", rating: { value: 4.5, count: 2 } });
assert(
  twoReviewHtml.includes("4.5 &middot; 2 reviews"),
  "ratingHTML pluralizes 'reviews' and formats a non-integer average to one decimal"
);
assert(
  main.ratingHTML({ id: "x", rating: { value: 5, count: 0 } }) === "",
  "ratingHTML renders nothing at 0 reviews"
);
assert(
  main.ratingHTML({ id: "x" }) === "",
  "ratingHTML renders nothing with no rating object at all"
);

const cappedStock = { id: "salve-1", name: "Salve", price: 15.5, stock: 4 };
assert(
  main.addToCartHTML(cappedStock).includes('data-item-max-quantity="4"'),
  "addToCartHTML attaches stock limit"
);

const withVariants = {
  id: "tshirt",
  name: "T-Shirt",
  price: 25.0,
  variants: {
    name: "Size",
    options: [
      { label: "S", priceDelta: 0 },
      { label: "M", priceDelta: 2.5 }
    ]
  }
};
const variantHTML = main.addToCartHTML(withVariants);
assert(
  variantHTML.includes('data-item-custom1-name="Size"'),
  "addToCartHTML includes variant name"
);
assert(variantHTML.includes("S[+0.00]|M[+2.50]"), "addToCartHTML formats variant options");

/* 4. applyTheme & currentTheme */
main.applyTheme("dark");
eq(main.currentTheme(), "dark", "applyTheme sets dark theme");
eq(mockDocumentElement.getAttribute("data-theme"), "dark", "applyTheme sets document data-theme");

main.applyTheme("light");
eq(main.currentTheme(), "light", "applyTheme sets light theme");
eq(mockDocumentElement.getAttribute("data-theme"), "light", "applyTheme sets document data-theme");

/* 5. getWishlist, saveWishlist, toggleWish & legacy migration */
mockLocalStorage.clear();
main._resetState();
eq(main.getWishlist(), [], "getWishlist returns empty array initially");

main.saveWishlist(["item-1", "item-2"]);
eq(
  main.getWishlist(),
  [
    { id: "item-1", variantLabel: "" },
    { id: "item-2", variantLabel: "" }
  ],
  "saveWishlist normalizes string IDs into { id, variantLabel } entries"
);

main.toggleWish("item-3");
eq(
  main.getWishlist(),
  [
    { id: "item-1", variantLabel: "" },
    { id: "item-2", variantLabel: "" },
    { id: "item-3", variantLabel: "" }
  ],
  "toggleWish adds item when absent"
);

main.toggleWish("item-1");
eq(
  main.getWishlist(),
  [
    { id: "item-2", variantLabel: "" },
    { id: "item-3", variantLabel: "" }
  ],
  "toggleWish removes item when present"
);

main.saveWishlist("invalid-input");
eq(main.getWishlist(), [], "saveWishlist normalizes non-array input");

mockLocalStorage.setItem("yl-wishlist", "invalid-json{");
main._resetState();
eq(main.getWishlist(), [], "getWishlist handles invalid JSON gracefully");

// Legacy bare string IDs migrate seamlessly on read without losing items.
mockLocalStorage.clear();
mockLocalStorage.setItem(
  "yl-wishlist",
  JSON.stringify(["legacy-salve", "legacy-salve", "legacy-tee"])
);
main._resetState();
eq(
  main.getWishlist(),
  [
    { id: "legacy-salve", variantLabel: "" },
    { id: "legacy-tee", variantLabel: "" }
  ],
  "getWishlist migrates and deduplicates legacy bare string IDs"
);
eq(
  JSON.parse(mockLocalStorage.getItem("yl-wishlist")),
  [
    { id: "legacy-salve", variantLabel: "" },
    { id: "legacy-tee", variantLabel: "" }
  ],
  "getWishlist persists migrated { id, variantLabel } format to localStorage"
);

/* 5b. isWished & variant-keyed toggleWish */
mockLocalStorage.clear();
main._resetState();
main.saveWishlist(["salve-1", "soak-2"]);
assert(main.isWished("salve-1"), "isWished returns true for a saved item");
assert(main.isWished("soak-2"), "isWished returns true for another saved item");
assert(!main.isWished("not-saved"), "isWished returns false for an unsaved item");
main.toggleWish("salve-1");
assert(!main.isWished("salve-1"), "isWished reflects removal after toggleWish");
main.toggleWish("brand-new");
assert(main.isWished("brand-new"), "isWished reflects addition after toggleWish");

// Saving specific variants keys on both id and variantLabel without losing legacy entries.
mockLocalStorage.clear();
main._resetState();
main.saveWishlist(["tshirt"]);
main.toggleWish("tshirt", "XL");
main.toggleWish("tshirt", "S");
assert(main.isWished("tshirt"), "legacy bare entry remains wished");
assert(main.isWished("tshirt", "XL"), "isWished returns true for saved variant XL");
assert(main.isWished("tshirt", "S"), "isWished returns true for saved variant S");
assert(!main.isWished("tshirt", "M"), "isWished returns false for unsaved variant M");
main.toggleWish("tshirt", "XL");
assert(!main.isWished("tshirt", "XL"), "toggleWish removes only targeted variant XL");
assert(main.isWished("tshirt", "S"), "other saved variant S stays wished");
assert(main.isWished("tshirt"), "legacy bare entry stays wished when variant removed");

/* 5c. Variant-preserving addToCartHTML & cardPriceHTML */
{
  const multiVariantProduct = {
    id: "salve-var",
    name: "Frankincense Salve",
    price: 20,
    stockByOption: true,
    variants: {
      name: "Size",
      options: [
        { label: "2 oz", priceDelta: 0, stock: 5 },
        { label: "1 oz", priceDelta: -6, stock: 2 },
        { label: "4 oz", priceDelta: 12, soldOut: true, stock: 0 }
      ]
    }
  };
  const oneOzBtn = main.addToCartHTML(multiVariantProduct, "", { variantLabel: "1 oz" });
  assert(
    oneOzBtn.includes('data-item-custom1-value="1 oz"'),
    "addToCartHTML preserves requested in-stock variantLabel"
  );
  assert(
    oneOzBtn.includes('data-item-max-quantity="2"'),
    "addToCartHTML computes sizeStockLeft for the requested variantLabel"
  );
  assert(
    main.cardPriceHTML(multiVariantProduct, "1 oz").includes("$14"),
    "cardPriceHTML renders adjusted price for saved variant"
  );
  assert(
    main.cardPriceHTML(multiVariantProduct).includes("$20"),
    "cardPriceHTML without variantLabel preserves default option price"
  );

  const soldOutVarBtn = main.addToCartHTML(multiVariantProduct, "", { variantLabel: "4 oz" });
  assert(
    soldOutVarBtn.includes("Sold Out") && soldOutVarBtn.includes("disabled"),
    "addToCartHTML renders disabled Sold Out button when saved variant is soldOut"
  );
  assert(
    !soldOutVarBtn.includes('data-item-custom1-value="2 oz"'),
    "addToCartHTML does not silently fall back to a different variant when saved variant is soldOut"
  );
  assert(
    soldOutVarBtn.includes('data-notify-variant="4 oz"'),
    "addToCartHTML attaches data-notify-variant to restock alert toggle for sold-out saved variant"
  );
}

/* 5d. Stateless ?wishlist= sharing & parsing */
{
  const prevLocation = mockWindow.location;
  mockWindow.location = { origin: "https://yallternativeliving.com", pathname: "/shop.html" };
  const shareUrl = main.generateShareWishlistUrl([
    { id: "unisex-tshirt", variantLabel: "XL" },
    { id: "frankincense-salve", variantLabel: "1 oz" },
    { id: "plain-item", variantLabel: "" }
  ]);
  eq(
    shareUrl,
    "https://yallternativeliving.com/shop.html?wishlist=" +
      encodeURIComponent("unisex-tshirt:XL,frankincense-salve:1 oz,plain-item"),
    "generateShareWishlistUrl encodes IDs and variantLabels into /shop.html?wishlist="
  );
  eq(
    main.generateShareWishlistUrl([]),
    "",
    "generateShareWishlistUrl returns empty string for empty list"
  );

  const testCatalog = {
    products: [
      {
        id: "unisex-tshirt",
        name: "Unisex T-Shirt",
        price: 31,
        variants: { name: "Size", options: [{ label: "S" }, { label: "XL" }] }
      },
      {
        id: "frankincense-salve",
        name: "Frankincense Salve",
        price: 20,
        variants: { name: "Size", options: [{ label: "2 oz" }, { label: "1 oz", priceDelta: -6 }] }
      },
      { id: "plain-item", name: "Plain Item", price: 12 }
    ]
  };
  const paramVal = new URLSearchParams(shareUrl.split("?")[1]).get("wishlist");
  eq(
    main.parseSharedWishlistParam(paramVal, testCatalog),
    [
      { id: "unisex-tshirt", variantLabel: "XL" },
      { id: "frankincense-salve", variantLabel: "1 oz" },
      { id: "plain-item", variantLabel: "" }
    ],
    "parseSharedWishlistParam round-trips encoded wishlist items and variants"
  );

  // Rejects unknown IDs, prototype keys, and drops invalid variant labels while keeping valid items.
  const malformed =
    "__proto__:XL,constructor:S,prototype:M,unknown-id:XL,unisex-tshirt:INVALID_SIZE,frankincense-salve:1 oz,frankincense-salve:1 oz";
  eq(
    main.parseSharedWishlistParam(malformed, testCatalog),
    [
      { id: "unisex-tshirt", variantLabel: "" },
      { id: "frankincense-salve", variantLabel: "1 oz" }
    ],
    "parseSharedWishlistParam rejects prototype keys/unknown IDs, drops invalid variant labels, and deduplicates"
  );

  // Caps token count to 50.
  const hugeCatalog = {
    products: Array.from({ length: 60 }, (_, idx) => ({
      id: "p-" + idx,
      name: "P " + idx,
      price: 10
    }))
  };
  const hugeParam = hugeCatalog.products.map((p) => p.id).join(",");
  eq(
    main.parseSharedWishlistParam(hugeParam, hugeCatalog).length,
    50,
    "parseSharedWishlistParam caps parsed tokens at 50"
  );

  // Metadata counts for unavailable products and defaulted variants (non-enumerable on returned array).
  const malformedMeta = main.parseSharedWishlistParam(malformed, testCatalog);
  eq(
    malformedMeta.unavailableCount,
    4,
    "parseSharedWishlistParam tracks unavailableCount for prototype keys and unknown IDs"
  );
  eq(
    malformedMeta.defaultedVariantCount,
    1,
    "parseSharedWishlistParam tracks defaultedVariantCount for unrecognized variant labels"
  );
  const allInvalid = main.parseSharedWishlistParam("not-a-real-item,also-fake:XL", testCatalog);
  eq(allInvalid.length, 0, "all-invalid shared wishlist link returns empty array");
  eq(allInvalid.unavailableCount, 2, "all-invalid shared wishlist link reports unavailableCount=2");
  eq(
    allInvalid.defaultedVariantCount,
    0,
    "all-invalid shared wishlist link reports defaultedVariantCount=0"
  );

  mockWindow.location = prevLocation;
}

/* 5e. Non-destructive shared wishlist preview, notices, save/undo, and dismiss */
{
  const prevProducts = mockWindow.YL_PRODUCTS;
  const prevLocation = mockWindow.location;
  const prevHistory = mockWindow.history;
  const prevWishDrawer = elementsById.get("wishDrawer");
  const prevWishCount = elementsById.get("wishCount");

  mockWindow.YL_PRODUCTS = {
    products: [
      {
        id: "frankincense-salve",
        name: "Miracle Frankincense Salve",
        price: 20,
        img: "assets/img/salve.jpg",
        category: "salves",
        variants: {
          name: "Size",
          options: [
            { label: "2 oz", priceDelta: 0 },
            { label: "1 oz", priceDelta: -6 }
          ]
        }
      },
      {
        id: "unisex-tshirt",
        name: "Unisex T-Shirt",
        price: 31,
        img: "assets/img/shirt.jpg",
        category: "apparel",
        variants: { name: "Size", options: [{ label: "S" }, { label: "XL" }] }
      },
      {
        id: "miracle-balm",
        name: "Y'allternative Miracle Balm",
        price: 8,
        img: "assets/img/balm.jpg",
        category: "salves"
      }
    ]
  };
  const mockDrawerEl = createEl("div");
  const mockCountEl = createEl("span");
  elementsById.set("wishDrawer", mockDrawerEl);
  elementsById.set("wishCount", mockCountEl);

  let replacedUrl = null;
  mockWindow.history = {
    replaceState: (_s, _t, url) => {
      replacedUrl = url;
    }
  };

  // Start with 1 personal saved item in localStorage.
  mockLocalStorage.clear();
  main._resetState();
  main.toggleWish("miracle-balm", "");
  const beforeStorage = mockLocalStorage.getItem("yl-wishlist");
  eq(mockCountEl.textContent, "1", "initial personal wishlist count is 1");

  // Open a shared link with 1 valid item, 1 defaulted variant, and 1 unavailable ID.
  mockWindow.location = {
    origin: "https://yallternativeliving.com",
    pathname: "/shop.html",
    search:
      "?wishlist=" + encodeURIComponent("frankincense-salve:1 oz,unisex-tshirt:NOPE,bogus-id"),
    hash: ""
  };
  const hydrated = main.hydrateSharedWishlist();
  eq(hydrated, true, "hydrateSharedWishlist returns true for mixed shared link");
  eq(replacedUrl, "/shop.html", "hydrateSharedWishlist strips ?wishlist= via replaceState");
  eq(
    mockLocalStorage.getItem("yl-wishlist"),
    beforeStorage,
    "hydrateSharedWishlist leaves localStorage unchanged until shopper clicks a save action"
  );
  eq(mockCountEl.textContent, "1", "header wishlist count stays unchanged on preview");
  assert(mockDrawerEl.classList.contains("open"), "hydrateSharedWishlist opens #wishDrawer");
  assert(
    wishBodyEl.innerHTML.includes("Shared With You (2 items)") &&
      wishBodyEl.innerHTML.includes("Save All to My List") &&
      wishBodyEl.innerHTML.includes("Dismiss") &&
      wishBodyEl.innerHTML.includes("Your Saved Items (1)"),
    "drawer renders Shared With You preview card above Your Saved Items"
  );
  assert(
    wishBodyEl.innerHTML.includes('role="status"') &&
      wishBodyEl.innerHTML.includes('aria-live="polite"') &&
      wishBodyEl.innerHTML.includes("1 item in this link is no longer available.") &&
      wishBodyEl.innerHTML.includes("defaulted to the standard option"),
    "drawer renders status notice for unavailable item and defaulted variant"
  );

  // Clicking Save All merges into localStorage, updates #wishCount, and displays Undo.
  main.saveAllSharedWishlist();
  eq(main.getWishlist().length, 3, "saveAllSharedWishlist merges shared items into wishlist");
  eq(mockCountEl.textContent, "3", "saveAllSharedWishlist updates #wishCount");
  assert(
    wishBodyEl.innerHTML.includes("wish-undo") && wishBodyEl.innerHTML.includes("Undo"),
    "saveAllSharedWishlist shows inline Undo control"
  );

  // Clicking Undo reverts localStorage to prior saved list and restores shared preview.
  main.undoSaveAllSharedWishlist();
  eq(
    mockLocalStorage.getItem("yl-wishlist"),
    beforeStorage,
    "undoSaveAllSharedWishlist restores prior localStorage list"
  );
  eq(mockCountEl.textContent, "1", "undoSaveAllSharedWishlist restores #wishCount");
  assert(
    wishBodyEl.innerHTML.includes("Shared With You (2 items)"),
    "undoSaveAllSharedWishlist restores Shared With You preview"
  );

  // Saving one shared item adds only that item and removes it from Shared With You.
  main.saveOneSharedWishlistItem("frankincense-salve", "1 oz");
  eq(main.getWishlist().length, 2, "saveOneSharedWishlistItem adds single item to personal list");
  assert(
    wishBodyEl.innerHTML.includes("Shared With You (1 item)") &&
      wishBodyEl.innerHTML.includes("Your Saved Items (2)"),
    "saveOneSharedWishlistItem moves item from Shared With You to Your Saved Items"
  );

  // Dismiss clears Shared With You without removing personal saved items.
  main.dismissSharedWishlist();
  assert(
    !wishBodyEl.innerHTML.includes("Shared With You"),
    "dismissSharedWishlist removes Shared With You section"
  );
  eq(main.getWishlist().length, 2, "dismissSharedWishlist preserves personal saved items");

  // Fully invalid link still strips ?wishlist=, opens drawer, and shows unavailable notice.
  replacedUrl = null;
  mockDrawerEl.classList.remove("open");
  mockWindow.location = {
    origin: "https://yallternativeliving.com",
    pathname: "/shop.html",
    search: "?wishlist=not-a-real-item,also-fake:XL",
    hash: ""
  };
  const hydratedInvalid = main.hydrateSharedWishlist();
  eq(hydratedInvalid, true, "hydrateSharedWishlist handles fully invalid link");
  eq(replacedUrl, "/shop.html", "fully invalid link still strips ?wishlist=");
  assert(mockDrawerEl.classList.contains("open"), "fully invalid link opens #wishDrawer");
  assert(
    wishBodyEl.innerHTML.includes('role="status"') &&
      wishBodyEl.innerHTML.includes('aria-live="polite"') &&
      wishBodyEl.innerHTML.includes("All 2 items in this link are no longer available."),
    "fully invalid link displays inline status notice"
  );

  // Restore mocks.
  if (prevWishDrawer === undefined) elementsById.delete("wishDrawer");
  else elementsById.set("wishDrawer", prevWishDrawer);
  if (prevWishCount === undefined) elementsById.delete("wishCount");
  else elementsById.set("wishCount", prevWishCount);
  mockWindow.YL_PRODUCTS = prevProducts;
  mockWindow.location = prevLocation;
  mockWindow.history = prevHistory;
  mockLocalStorage.clear();
  main._resetState();
}

/* 5f. Default catalog fallback & product-only bundle rejection */
{
  const fsWish = require("fs");
  const pathWish = require("path");
  const storefrontUtils = require("../assets/js/storefront-utils.js");
  const prevProducts = mockWindow.YL_PRODUCTS;
  const prevLocation = mockWindow.location;
  const prevHistory = mockWindow.history;
  const prevWishDrawer = elementsById.get("wishDrawer");
  const prevWishCount = elementsById.get("wishCount");

  const liveCatalog = JSON.parse(
    fsWish.readFileSync(pathWish.join(__dirname, "..", "assets", "data", "products.json"), "utf8")
  );
  const mockDrawerEl = createEl("div");
  const mockCountEl = createEl("span");
  elementsById.set("wishDrawer", mockDrawerEl);
  elementsById.set("wishCount", mockCountEl);
  mockWindow.history = { replaceState: () => {} };

  try {
    mockWindow.YL_PRODUCTS = liveCatalog;
    storefrontUtils.resetProductMapCache();
    mockLocalStorage.clear();
    main._resetState();

    // Acceptance criterion: raw + prefixed bundle IDs rejected on default catalog fallback.
    const dualBundleParsed = main.parseSharedWishlistParam(
      "starter-self-care-set,bundle-starter-self-care-set"
    );
    eq(
      dualBundleParsed,
      [],
      "parseSharedWishlistParam without explicit catalog rejects raw and prefixed bundle IDs"
    );
    eq(
      dualBundleParsed.unavailableCount,
      2,
      "parseSharedWishlistParam counts both raw and prefixed bundle tokens in unavailableCount"
    );

    // Mixed valid live product + live bundle raw/prefixed IDs -> only valid product returned once.
    const sampleProduct = (liveCatalog.products || []).find(
      (p) =>
        p &&
        p.id &&
        p.id !== "yallternative-gift-card" &&
        !p.comingSoon &&
        p.inStock !== false &&
        p.stock !== 0 &&
        typeof p.price === "number"
    );
    const sampleBundle = (liveCatalog.bundles || [])[0];
    if (sampleProduct && sampleBundle) {
      const mixedParam = `${sampleProduct.id},${sampleBundle.id},bundle-${sampleBundle.id},${sampleProduct.id}`;
      const mixedParsed = main.parseSharedWishlistParam(mixedParam);
      eq(
        mixedParsed,
        [{ id: sampleProduct.id, variantLabel: "" }],
        "parseSharedWishlistParam keeps valid live product once and rejects bundle keys"
      );
      eq(
        mixedParsed.unavailableCount,
        2,
        "parseSharedWishlistParam increments unavailableCount for each rejected live bundle token"
      );
    }

    // Percentage-only bundle (no numeric price) must never throw during hydrateSharedWishlist().
    const pctBundle = {
      id: "pct-only-test-bundle",
      name: "Percentage-Only Test Bundle",
      productIds: sampleProduct ? [sampleProduct.id] : ["frankincense-salve"],
      discountPercent: 15
    };
    mockWindow.YL_PRODUCTS = {
      products: liveCatalog.products || [],
      bundles: (liveCatalog.bundles || []).concat([pctBundle])
    };
    storefrontUtils.resetProductMapCache();
    mockDrawerEl.classList.remove("open");
    mockWindow.location = {
      origin: "https://yallternativeliving.com",
      pathname: "/shop.html",
      search: "?wishlist=" + encodeURIComponent(pctBundle.id),
      hash: ""
    };
    let threw = false;
    try {
      const hydratedPct = main.hydrateSharedWishlist();
      eq(hydratedPct, true, "hydrateSharedWishlist handles percentage-only bundle ID cleanly");
    } catch {
      threw = true;
    }
    eq(threw, false, "hydrateSharedWishlist with percentage-only bundle ID does not throw");
    assert(
      mockDrawerEl.classList.contains("open"),
      "hydrateSharedWishlist still opens #wishDrawer for percentage-only bundle link"
    );
    assert(
      wishBodyEl.innerHTML.includes("1 item in this link is no longer available."),
      "hydrateSharedWishlist shows unavailable-items notice for percentage-only bundle ID"
    );

    // Guard buildWishlistCartLines against bundles and records lacking finite numeric price.
    const guarded = main.buildWishlistCartLines([
      { product: pctBundle, variantLabel: "" },
      { product: { id: "no-price-item", name: "Broken Item" }, variantLabel: "" },
      ...(sampleBundle ? [{ product: sampleBundle, variantLabel: "" }] : []),
      ...(sampleProduct ? [{ product: sampleProduct, variantLabel: "" }] : [])
    ]);
    eq(
      guarded.items.length,
      sampleProduct ? 1 : 0,
      "buildWishlistCartLines never emits cart lines for bundles or records without numeric price"
    );
    eq(
      guarded.skippedCount,
      sampleBundle ? 3 : 2,
      "buildWishlistCartLines increments skippedCount for each rejected bundle or non-priced record"
    );
    assert(
      guarded.items.every((line) => typeof line.price === "number" && isFinite(line.price)),
      "every emitted wishlist cart line has a finite numeric price"
    );
  } finally {
    if (prevWishDrawer === undefined) elementsById.delete("wishDrawer");
    else elementsById.set("wishDrawer", prevWishDrawer);
    if (prevWishCount === undefined) elementsById.delete("wishCount");
    else elementsById.set("wishCount", prevWishCount);
    mockWindow.YL_PRODUCTS = prevProducts;
    storefrontUtils.resetProductMapCache();
    mockWindow.location = prevLocation;
    mockWindow.history = prevHistory;
    mockLocalStorage.clear();
    main._resetState();
  }
}

/* 6. renderWishDrawer */
mockLocalStorage.clear();
main._resetState();
{
  const prevLocation = mockWindow.location;
  mockWindow.location = { pathname: "/index.html" };
  main.renderWishDrawer();
  assert(
    wishBodyEl.innerHTML.includes("wish-empty") || wishBodyEl.innerHTML.includes("empty"),
    "renderWishDrawer handles empty wishlist state"
  );
  eq(wishFootEl.hidden, true, "empty wish drawer hides .wish-drawer-foot");
  assert(
    wishBodyEl.innerHTML.includes('href="/shop.html"') &&
      wishBodyEl.innerHTML.includes("Browse shop"),
    "empty wish drawer shows Browse shop link off shop.html"
  );

  mockWindow.location = { pathname: "/shop.html" };
  main.renderWishDrawer();
  eq(wishFootEl.hidden, true, "empty wish drawer on shop.html also hides .wish-drawer-foot");
  assert(
    !wishBodyEl.innerHTML.includes("Browse shop"),
    "empty wish drawer omits Browse shop link on shop.html"
  );

  // Saving an item restores .wish-drawer-foot and renders variant label, price, and data-variant.
  const prevProducts = mockWindow.YL_PRODUCTS;
  mockWindow.location = { pathname: "/index.html" };
  mockWindow.YL_PRODUCTS = {
    products: [
      {
        id: "wish-test-salve",
        name: "Wish Test Salve",
        price: 20,
        img: "assets/img/salve.jpg",
        category: "salves",
        variants: {
          name: "Size",
          options: [
            { label: "2 oz", priceDelta: 0 },
            { label: "1 oz", priceDelta: -6 }
          ]
        }
      }
    ]
  };
  main._resetState();
  main.toggleWish("wish-test-salve", "1 oz");
  main.renderWishDrawer();
  eq(wishFootEl.hidden, false, "populated wish drawer shows .wish-drawer-foot");
  assert(
    wishBodyEl.innerHTML.includes("wish-item") && wishBodyEl.innerHTML.includes("Wish Test Salve"),
    "populated wish drawer renders saved item row"
  );
  assert(
    wishBodyEl.innerHTML.includes("wish-variant-select") &&
      wishBodyEl.innerHTML.includes('<option value="1 oz" selected>') &&
      wishBodyEl.innerHTML.includes("$14") &&
      wishBodyEl.innerHTML.includes('data-item-custom1-value="1 oz"') &&
      wishBodyEl.innerHTML.includes('data-variant="1 oz"'),
    "populated wish drawer renders inline variant selector, adjusted price, variant Add to Cart, and data-variant on Remove"
  );

  // Removing the last saved item hides .wish-drawer-foot again.
  main.toggleWish("wish-test-salve", "1 oz");
  main.renderWishDrawer();
  eq(wishFootEl.hidden, true, "clearing the last saved item hides .wish-drawer-foot again");

  // Bulk Add All to Cart: personal & shared filtering, button hiding, and closeWishDrawer ordering.
  const prevWishDrawer = elementsById.get("wishDrawer");
  const prevWishAddAllBtn = elementsById.get("wishAddAllBtn");
  const prevYLCart = mockWindow.YLCart;
  const prevHistory = mockWindow.history;
  const mockWishDrawer = createMockElement("div");
  const mockWishAddAllBtn = createMockElement("button");
  mockWishDrawer.querySelector = (sel) => {
    if (sel === ".wish-drawer-foot") return wishFootEl;
    if (sel === "#wishAddAllBtn") return mockWishAddAllBtn;
    return null;
  };
  elementsById.set("wishDrawer", mockWishDrawer);
  elementsById.set("wishAddAllBtn", mockWishAddAllBtn);
  mockWindow.history = { replaceState: () => {} };

  mockWindow.YL_PRODUCTS = {
    products: [
      {
        id: "wish-salve-ok",
        name: "Wish Salve OK",
        price: 20,
        image: "assets/img/salve.jpg",
        category: "salves",
        stockByOption: true,
        variants: {
          name: "Size",
          options: [
            { label: "2 oz", priceDelta: 0, stock: 5 },
            { label: "1 oz", priceDelta: -6, stock: 3 },
            { label: "4 oz", priceDelta: 12, soldOut: true, stock: 0 }
          ]
        }
      },
      {
        id: "wish-balm-ok",
        name: "Wish Balm OK",
        price: 15,
        image: "assets/img/balm.jpg",
        category: "balms",
        stock: 4
      },
      {
        id: "yallternative-gift-card",
        name: "Gift Card",
        price: 25,
        image: "assets/img/gc.jpg",
        category: "gifts"
      },
      {
        id: "wish-coming-soon",
        name: "Coming Soon Soap",
        price: 12,
        comingSoon: true,
        category: "soaps"
      },
      {
        id: "wish-sold-out",
        name: "Sold Out Soak",
        price: 18,
        stock: 0,
        category: "soaks"
      },
      {
        id: "wish-out-of-stock-flag",
        name: "Out Of Stock Oil",
        price: 22,
        inStock: false,
        category: "oils"
      },
      {
        id: "wish-all-variants-out",
        name: "All Sizes Gone Tee",
        price: 28,
        category: "apparel",
        variants: {
          name: "Size",
          options: [
            { label: "S", priceDelta: 0, soldOut: true },
            { label: "M", priceDelta: 0, soldOut: true }
          ]
        }
      }
    ]
  };
  main._resetState();

  // Only ineligible personal items -> footer shown, #wishAddAllBtn hidden.
  main.toggleWish("yallternative-gift-card", "");
  main.toggleWish("wish-sold-out", "");
  main.toggleWish("wish-coming-soon", "");
  main.toggleWish("wish-out-of-stock-flag", "");
  main.toggleWish("wish-all-variants-out", "S");
  main.toggleWish("wish-salve-ok", "4 oz");
  main.renderWishDrawer();
  eq(wishFootEl.hidden, false, "ineligible-only personal wishlist still shows .wish-drawer-foot");
  eq(
    mockWishAddAllBtn.hidden,
    true,
    "#wishAddAllBtn is hidden when personal wishlist has zero eligible items"
  );

  let addedBatches = [];
  let drawerWasClosedBeforeAdd = null;
  mockWindow.YLCart = {
    addItems: (items) => {
      drawerWasClosedBeforeAdd =
        !mockWishDrawer.classList.contains("open") && mockWishDrawer.hasAttribute("inert");
      addedBatches.push(items);
    }
  };
  mockWishDrawer.classList.add("open");
  mockWishDrawer.removeAttribute("inert");
  eq(
    main.addAllWishlistToCart("personal"),
    false,
    "addAllWishlistToCart returns false when no personal items qualify"
  );
  eq(addedBatches.length, 0, "YLCart.addItems is not called when no personal items qualify");

  // Mix eligible items with ineligible items -> #wishAddAllBtn shown, only eligible items added.
  main.toggleWish("wish-salve-ok", "1 oz");
  main.toggleWish("wish-balm-ok", "");
  main.renderWishDrawer();
  eq(
    mockWishAddAllBtn.hidden,
    false,
    "#wishAddAllBtn is visible when personal wishlist has eligible items"
  );
  eq(
    main.addAllWishlistToCart("personal"),
    true,
    "addAllWishlistToCart returns true for mixed personal wishlist"
  );
  eq(
    drawerWasClosedBeforeAdd,
    true,
    "closeWishDrawer releases #wishDrawer before YLCart.addItems opens cart"
  );
  eq(addedBatches.length, 1, "personal bulk add dispatches a single YLCart.addItems call");
  eq(
    addedBatches[0].length,
    2,
    "personal bulk add filters out gift card, coming soon, and sold-out items"
  );
  eq(addedBatches[0][0].id, "wish-salve-ok", "first eligible line is wish-salve-ok");
  eq(
    addedBatches[0][0].price,
    20,
    "bulk cart line keeps base product.price separate from variantDelta"
  );
  eq(addedBatches[0][0].variantName, "Size", "bulk cart line resolves variantName");
  eq(addedBatches[0][0].variantLabel, "1 oz", "bulk cart line resolves saved variantLabel");
  eq(addedBatches[0][0].variantDelta, -6, "bulk cart line resolves variantDelta");
  eq(addedBatches[0][0].maxQty, 3, "bulk cart line resolves sizeStockLeft maxQty");
  eq(addedBatches[0][1].id, "wish-balm-ok", "second eligible line is wish-balm-ok");
  eq(addedBatches[0][1].maxQty, 4, "bulk cart line resolves product stock maxQty");

  // Shared-only wishlist (0 personal items): footer stays hidden while .wish-shared-add-all renders and works.
  mockLocalStorage.clear();
  main._resetState();
  addedBatches = [];
  drawerWasClosedBeforeAdd = null;
  mockWindow.location = {
    origin: "https://yallternativeliving.com",
    pathname: "/shop.html",
    search:
      "?wishlist=" + encodeURIComponent("wish-salve-ok:1 oz,yallternative-gift-card,wish-sold-out"),
    hash: ""
  };
  main.hydrateSharedWishlist();
  eq(
    wishFootEl.hidden,
    true,
    "shared-only wishlist keeps .wish-drawer-foot hidden when personal list is empty"
  );
  assert(
    wishBodyEl.innerHTML.includes("wish-shared-add-all") &&
      wishBodyEl.innerHTML.includes("Add All to Cart"),
    "shared banner renders .wish-shared-add-all when shared list has eligible items"
  );
  mockWishDrawer.classList.add("open");
  mockWishDrawer.removeAttribute("inert");
  eq(
    main.addAllWishlistToCart("shared"),
    true,
    "addAllWishlistToCart('shared') adds eligible shared items"
  );
  eq(
    drawerWasClosedBeforeAdd,
    true,
    "shared bulk add closes #wishDrawer before calling YLCart.addItems"
  );
  eq(addedBatches.length, 1, "shared bulk add dispatches a single YLCart.addItems call");
  eq(addedBatches[0].length, 1, "shared bulk add skips gift card and sold-out items");
  eq(addedBatches[0][0].id, "wish-salve-ok", "shared bulk add includes eligible shared product");
  eq(addedBatches[0][0].variantLabel, "1 oz", "shared bulk add preserves shared variant");

  // Shared wishlist with zero eligible items omits .wish-shared-add-all.
  main._resetState();
  addedBatches = [];
  mockWindow.location = {
    origin: "https://yallternativeliving.com",
    pathname: "/shop.html",
    search: "?wishlist=" + encodeURIComponent("yallternative-gift-card,wish-sold-out"),
    hash: ""
  };
  main.hydrateSharedWishlist();
  assert(
    !wishBodyEl.innerHTML.includes("wish-shared-add-all"),
    "shared banner omits .wish-shared-add-all when zero shared items qualify"
  );
  eq(
    main.addAllWishlistToCart("shared"),
    false,
    "addAllWishlistToCart('shared') returns false when zero shared items qualify"
  );
  eq(addedBatches.length, 0, "YLCart.addItems is not called when zero shared items qualify");

  if (prevWishDrawer === undefined) elementsById.delete("wishDrawer");
  else elementsById.set("wishDrawer", prevWishDrawer);
  if (prevWishAddAllBtn === undefined) elementsById.delete("wishAddAllBtn");
  else elementsById.set("wishAddAllBtn", prevWishAddAllBtn);
  mockWindow.YLCart = prevYLCart;
  mockWindow.history = prevHistory;

  mockWindow.YL_PRODUCTS = prevProducts;
  mockWindow.location = prevLocation;
  mockLocalStorage.clear();
  main._resetState();
}

/* 6b. Countdown wording -- countdownParts / countdownHeroHtml /
   countdownBannerTime, shared by the hero ticker and the events banner.
   They used to format separately: the hero never took the singular ("1 Days,
   01 Hours", "01 Mins") and under a minute both read "00 Mins" / "0 Mins".
   Pure functions of the remaining milliseconds, so no clock is involved. */
{
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;
  const details = "Fixture Market (Landrum, SC)";
  const heroText = (html) =>
    html
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const cases = [
    ["3 days, 3 hours", 3 * DAY + 3 * HOUR + 59 * MIN, "3 Days, 03 Hours", ["days", "hours"]],
    ["1 day, 1 hour", DAY + HOUR, "1 Day, 01 Hour", ["days", "hours"]],
    ["1 day, 0 hours", DAY + 30 * MIN, "1 Day, 00 Hours", ["days", "hours"]],
    ["2 days, 1 hour", 2 * DAY + HOUR, "2 Days, 01 Hour", ["days", "hours"]],
    ["21 hours, 30 mins", 21 * HOUR + 30 * MIN, "21 Hours, 30 Mins", ["hours", "minutes"]],
    ["1 hour, 1 min", HOUR + MIN + 30 * 1000, "1 Hour, 01 Min", ["hours", "minutes"]],
    ["5 hours, 0 mins", 5 * HOUR, "5 Hours, 00 Mins", ["hours", "minutes"]],
    ["25 mins", 25 * MIN, "25 Mins", ["minutes"]],
    ["1 min", MIN + 59 * 1000, "1 Min", ["minutes"]],
    ["59 seconds", 59 * 1000, "Less than a minute", []],
    ["1 ms", 1, "Less than a minute", []]
  ];
  for (const [label, rem, time, units] of cases) {
    const parts = main.countdownParts(rem);
    eq(
      parts.map((p) => p.unit),
      units,
      `countdownParts(${label}) uses ${units.join("+") || "no units"}`
    );
    eq(main.countdownBannerTime(parts), time, `banner reads "${time}" at ${label}`);
    const html = main.countdownHeroHtml(parts, details);
    eq(heroText(html), `${time} until ${details}`, `hero reads "${time} until ..." at ${label}`);
    for (const unit of ["days", "hours", "minutes"]) {
      eq(
        html.includes(`id="yl-countdown-${unit}"`),
        units.includes(unit),
        `hero ${units.includes(unit) ? "has" : "omits"} #yl-countdown-${unit} at ${label}`
      );
    }
  }
  assert(
    !main.countdownHeroHtml(main.countdownParts(25 * MIN), "<b>x</b>").includes("<b>"),
    "countdownHeroHtml escapes the event details"
  );

  /* Every word the hero puts in a text node must be an en.json phrase, or
     translator.js leaves it in English on a translated page. Collect the
     text nodes from every shape above and look each one up. */
  const enPhrases = new Set(
    Object.values(
      JSON.parse(
        require("fs").readFileSync(
          require("path").join(__dirname, "..", "assets/data/locales/en.json"),
          "utf8"
        )
      ).phrases
    )
  );
  const heroWords = new Set();
  for (const [, rem] of cases) {
    main
      .countdownHeroHtml(main.countdownParts(rem), details)
      .replace(/<span[^>]*>[^<]*<\/span>/g, "\u0000")
      .split("\u0000")
      .map((t) => t.trim())
      .filter(Boolean)
      .forEach((t) => heroWords.add(t));
  }
  assert(heroWords.size >= 9, `hero text nodes collected (${heroWords.size})`);
  for (const word of heroWords) {
    assert(enPhrases.has(word), `hero text "${word}" is an en.json phrase, so it is translated`);
  }
}

/* 7. pickNextEvent -- the countdown ticker's event selection.
   events.json is hand-ordered through the CMS, so none of this can lean on
   the array already being in date order. */
const TODAY = "2026-08-21";

eq(main.pickNextEvent([], TODAY), null, "pickNextEvent returns null with no events");
eq(main.pickNextEvent(null, TODAY), null, "pickNextEvent tolerates a missing list");

const outOfOrder = [
  { date: "2026-10-17T09:00:00-04:00", name: "Autumn Apothecary Faire" },
  { date: "2026-08-29", endDate: "2026-08-30", name: "Spartanburg Punk Flea Market" },
  { date: "2026-09-12", name: "Greenville Night Market" }
];
eq(
  main.pickNextEvent(outOfOrder, TODAY).event.name,
  "Spartanburg Punk Flea Market",
  "pickNextEvent picks the soonest event, not the first one listed"
);

eq(
  main.pickNextEvent(
    [
      { date: "2026-08-15", endDate: "2026-08-16", name: "Finished Market" },
      { date: "2026-08-29", name: "Spartanburg Punk Flea Market" }
    ],
    TODAY
  ).event.name,
  "Spartanburg Punk Flea Market",
  "pickNextEvent skips an event whose final day has passed"
);

// Closing time counts on the last day: a 10am-4pm market is not "happening
// now" at 7pm (2026-12 audit). 7pm Eastern on 21 Aug 2026 = 23:00 UTC.
const closesAtFour = [
  {
    date: "2026-08-20",
    endDate: "2026-08-21",
    dateLabel: "August 20–21, 2026 · Sat & Sun, 10am–4pm",
    name: "Closed For The Day Market"
  },
  { date: "2026-08-29", name: "Spartanburg Punk Flea Market" }
];
eq(
  main.pickNextEvent(closesAtFour, TODAY, Date.parse("2026-08-21T23:00:00Z")).event.name,
  "Spartanburg Punk Flea Market",
  "pickNextEvent moves on once the last day's closing time has passed"
);
eq(
  main.pickNextEvent(closesAtFour, TODAY, Date.parse("2026-08-21T18:00:00Z")).event.name,
  "Closed For The Day Market",
  "...and keeps it while the market is still open (2pm Eastern)"
);
eq(
  main.eventEndMs(closesAtFour[0]),
  Date.parse("2026-08-21T20:00:00Z"),
  "eventEndMs is 4pm Eastern on the last day"
);

const inProgress = main.pickNextEvent(
  [
    { date: "2026-08-20", endDate: "2026-08-21", name: "Two-Day Market" },
    { date: "2026-08-29", name: "Spartanburg Punk Flea Market" }
  ],
  TODAY
);
eq(
  inProgress.event.name,
  "Two-Day Market",
  "pickNextEvent keeps a multi-day market through its final day"
);
assert(
  inProgress.startTime < new Date(2026, 7, 21).getTime() + 24 * 3600 * 1000,
  "pickNextEvent reports the in-progress market's start time, so the ticker reads 'in progress'"
);

eq(
  main.pickNextEvent([{ date: "2026-08-21", name: "Starts Today" }], TODAY).event.name,
  "Starts Today",
  "pickNextEvent keeps an event that starts today"
);

eq(
  main.pickNextEvent([{ name: "No Date" }, null, { date: "not-a-date", name: "Bad Date" }], TODAY),
  null,
  "pickNextEvent ignores entries with a missing or unparseable date"
);

/* The countdown counts to the event's own start time. The CMS stores the day
   only, so a date-only event takes its start from the first clock time in
   dateLabel, read as Eastern time whatever zone the visitor is in (absolute
   instants below, so the assertions hold in any TZ the suite runs under). */
function startOf(evt) {
  // Pinned to TODAY's morning: these read opening times, and the real clock
  // would put every 2026 fixture past its closing time.
  const picked = main.pickNextEvent([evt], TODAY, Date.parse(TODAY + "T08:00:00-04:00"));
  return picked ? picked.startTime : null;
}
eq(
  startOf({ date: "2026-11-06", dateLabel: "November 6, 2026 · Friday, 6:30pm", name: "Evening" }),
  Date.parse("2026-11-06T18:30:00-05:00"),
  "countdown targets a date-only event's 6:30pm label time, in Eastern standard time"
);
eq(
  startOf({
    date: "2026-09-19",
    dateLabel: "September 19, 2026 · Saturday, 4pm–9pm",
    name: "Range"
  }),
  Date.parse("2026-09-19T16:00:00-04:00"),
  "countdown takes the opening time of an hours range, in Eastern daylight time"
);
eq(
  startOf({
    date: "2026-08-29",
    endDate: "2026-08-30",
    dateLabel: "August 29–30, 2026 · Sat & Sun, 11:30am–7pm",
    name: "Two Day"
  }),
  Date.parse("2026-08-29T11:30:00-04:00"),
  "countdown skips the day numbers in a multi-day label and reads 11:30am"
);
eq(
  startOf({ date: "2026-10-03", dateLabel: "October 3, 2026 · Saturday, 12pm–4pm", name: "Noon" }),
  Date.parse("2026-10-03T12:00:00-04:00"),
  "countdown reads 12pm as noon"
);
/* Red team, 2026-10-08: a range sharing ONE am/pm, a spelled-out meridiem,
   noon and 24-hour times. The old pattern took the first time with its own
   am/pm, so "6:30–9pm" counted down to 9pm while the workshop ran. */
[
  [
    "Friday, 6:30–9pm",
    "2026-11-06T18:30:00-05:00",
    "a range sharing the closing pm opens at 6:30pm"
  ],
  ["Friday, 6–9pm", "2026-11-06T18:00:00-05:00", "a bare-hour range sharing pm opens at 6pm"],
  [
    "Friday, 11–2pm",
    "2026-11-06T11:00:00-05:00",
    "a start later on the clock than the end is the morning"
  ],
  ["Friday, noon–4pm", "2026-11-06T12:00:00-05:00", "noon opens at 12pm"],
  ["Friday, 6:30 p.m.", "2026-11-06T18:30:00-05:00", "a spelled-out p.m. is read"],
  ["Friday, 18:30", "2026-11-06T18:30:00-05:00", "a 24-hour time is read"],
  [
    "Friday, 6:30 - 9:00 pm",
    "2026-11-06T18:30:00-05:00",
    "a spaced range with minutes opens at 6:30pm"
  ],
  ["Sat 10 AM - 2 PM", "2026-11-06T10:00:00-05:00", "upper-case AM/PM with spaces"]
].forEach(function (c) {
  eq(
    startOf({ date: "2026-11-06", dateLabel: "November 6, 2026 · " + c[0], name: "Workshop" }),
    Date.parse(c[1]),
    "countdown: " + c[2]
  );
});
/* labelStartClock, table-driven (red team, 2026-10-09). The first block were
   all wrong: 12pm treated as the LATEST pm hour ("10-12pm" -> 22:00), a bare
   H:MM read as 24-hour morning while a later am/pm said otherwise, ranges
   joined only by -/–/—/to and closed only by an am/pm (so "til", "/" and
   "noon" never closed one), and no short "6p"/"9a". The second block are the
   forms that already worked; they must keep working. */
assert(typeof main.labelStartClock === "function", "labelStartClock is exported for testing");
function clockOf(label) {
  const c = main.labelStartClock(label);
  return c ? String(c.hour).padStart(2, "0") + ":" + String(c.minute).padStart(2, "0") : null;
}
const CLOCK_FIXED = [
  ["10-12pm", "10:00"],
  ["10–12pm", "10:00"],
  ["11–12pm", "11:00"],
  ["9-12pm", "09:00"],
  ["6:30 til 9pm", "18:30"],
  ["6:30 till 9pm", "18:30"],
  ["6:30 'til 9pm", "18:30"],
  ["6:30 until 9pm", "18:30"],
  ["6:30 thru 9pm", "18:30"],
  ["6:30 through 9pm", "18:30"],
  ["6:30/9pm", "18:30"],
  ["Doors 5:30, class 6-9pm", "17:30"],
  ["8–noon", "08:00"],
  ["1st Sat · 8–noon", "08:00"],
  ["9–midnight", "21:00"],
  ["6p-9p", "18:00"],
  ["tues 6p", "18:00"],
  ["9a", "09:00"],
  ["midnight", "00:00"]
];
const CLOCK_KEPT = [
  ["6:30-9pm", "18:30"],
  ["6-9pm", "18:00"],
  ["6–9pm", "18:00"],
  ["6—9pm", "18:00"],
  ["6 to 9pm", "18:00"],
  ["11-2pm", "11:00"],
  ["11:30-1pm", "11:30"],
  ["8–11am", "08:00"],
  ["12-4pm", "12:00"],
  ["noon-4pm", "12:00"],
  ["12 noon–4pm", "12:00"],
  ["Noon to 4", "12:00"],
  ["6:30 p.m.", "18:30"],
  ["18:30", "18:30"],
  ["00:30", "00:30"],
  ["12pm", "12:00"],
  ["12am", "00:00"],
  ["9 AM", "09:00"],
  ["9:00a.m.", "09:00"],
  ["10am-2pm", "10:00"],
  ["6:30pm CT", "18:30"],
  ["Sat & Sun, 11am–7pm", "11:00"],
  ["Doors 6pm, class 6:30-9pm", "18:00"],
  ["10:00–16:00", "10:00"],
  ["6:00-21:00", "06:00"],
  ["Oct 17 – 18 · 10am–4pm", "10:00"],
  ["Oct 2–4, 10am–5pm", "10:00"],
  ["10/17 10-4pm", "10:00"],
  ["Table 4-6, 11am", "11:00"],
  ["Booth #12 9am-2pm", "09:00"],
  ["Every 2nd Saturday, 9-1pm", "09:00"],
  ["Afternoon tea, 2pm", "14:00"],
  ["November 6, 2026 · Friday, 6:30pm", "18:30"],
  ["August 29–30, 2026 · Sat & Sun, 11:30am–7pm", "11:30"],
  ["All day", null],
  ["TBA", null],
  ["", null],
  ["Saturday 10–4", null],
  ["October 17, 2026", null],
  ["24:00", null]
];
CLOCK_FIXED.concat(CLOCK_KEPT).forEach(function (c) {
  eq(clockOf(c[0]), c[1], "labelStartClock(" + JSON.stringify(c[0]) + ")");
});
eq(
  startOf({ date: "2026-11-06", dateLabel: "November 6, 2026 · Friday, 10–12pm", name: "Brunch" }),
  Date.parse("2026-11-06T10:00:00-05:00"),
  "countdown: a 10–12pm event opens at 10am, not 10pm"
);
eq(
  startOf({ date: "2026-11-06", dateLabel: "", name: "No Label" }),
  Date.parse("2026-11-06T09:00:00-05:00"),
  "countdown: an empty label keeps the 9am default"
);

/* Workshop Event JSON-LD: the ticket Offer says whether tickets are left
   (red team, 2026-10-09 -- a sold-out workshop still advertised an open
   Offer). 0 is sold out, a positive count is in stock, a blank count makes
   no claim; a live count wins over the CMS's starting count, as on the card. */
{
  const ws = (extra) =>
    Object.assign(
      {
        id: "potions-night-2099-11-06",
        kind: "workshop",
        ticketId: "ticket-potions-night-2099-11-06",
        name: "Potions Night",
        date: "2099-11-06",
        location: "Landrum, SC",
        price: 60
      },
      extra
    );
  const offerOf = (ev) => {
    const ld = main.buildEventJsonLd(ev);
    return ld && ld.offers ? ld.offers : null;
  };
  [
    [{ spots: 0 }, "https://schema.org/SoldOut", "a sold-out workshop (0 spots)"],
    [{ spots: "0" }, "https://schema.org/SoldOut", "a CMS count of '0'"],
    [{ spots: 12 }, "https://schema.org/InStock", "a workshop with 12 spots"],
    [{ spots: 12, liveSpots: 0 }, "https://schema.org/SoldOut", "a live count of 0 over 12"],
    [{ spots: 0, liveSpots: 3 }, "https://schema.org/InStock", "a live count of 3"],
    [
      { ticketId: undefined, ticketUrl: "https://square.link/u/x", spots: 0 },
      "https://schema.org/SoldOut",
      "an outside-link workshop marked 0 spots"
    ]
  ].forEach(function (c) {
    const offer = offerOf(ws(c[0]));
    assert(offer !== null, "workshop Offer exists for " + c[2]);
    eq(offer && offer.availability, c[1], "workshop Offer availability: " + c[2]);
  });
  [
    [{ spots: "" }, "a blank count"],
    [{ spots: undefined }, "no count at all"],
    [{ spots: null }, "a null count"],
    [{ spots: -2 }, "a negative count"],
    [{ ticketId: undefined, ticketUrl: "https://square.link/u/x" }, "an outside link, no count"]
  ].forEach(function (c) {
    const offer = offerOf(ws(c[0]));
    assert(offer !== null, "workshop Offer exists for " + c[1]);
    assert(
      offer && !("availability" in offer),
      "workshop Offer makes no availability claim for " + c[1]
    );
  });
  assert(
    !("validFrom" in (offerOf(ws({ spots: 5 })) || { validFrom: "missing offer" })),
    "workshop Offer carries no validFrom -- the CMS has no on-sale date to give it"
  );
  /* The static block on events.html comes from the build's twin; the two
     must agree on every CMS value (no live count exists at build time). */
  const buildData = require("./build-site-data.js");
  assert(
    typeof buildData.workshopOfferAvailability === "function",
    "build-site-data.js exports workshopOfferAvailability"
  );
  [0, "0", 1, 12, "12", "", "  ", undefined, null, -1, 2.5, "abc"].forEach(function (spots) {
    eq(
      buildData.workshopOfferAvailability({ spots: spots }),
      main.workshopOfferAvailability({ spots: spots }),
      "build and client agree on availability for spots=" + JSON.stringify(spots)
    );
  });
}
eq(
  startOf({ date: "2026-10-17", dateLabel: "October 17, 2026", name: "No Hours" }),
  Date.parse("2026-10-17T09:00:00-04:00"),
  "countdown falls back to 9am Eastern when the label carries no time"
);
eq(
  startOf({
    date: "2026-10-17T13:15:00-04:00",
    dateLabel: "October 17, 2026 · 6pm",
    name: "Stamped"
  }),
  Date.parse("2026-10-17T13:15:00-04:00"),
  "countdown uses a full ISO date as written, ahead of the label"
);

/* 8. Milestone 2: Calendar, Maps & Pickup deep-linking exports */
const testEv = {
  id: "punk-flea",
  name: "Summerville Punk Flea Market",
  date: "2026-08-15",
  endDate: "2026-08-16",
  dateLabel: "August 15–16, 2026 · Sat & Sun, 11am–7pm",
  location: "Ladson, SC",
  zip: "29456",
  note: "9850 Highway 78, Ladson, SC 29456. Two-day punk flea market."
};

const gCal = main.generateGoogleCalendarUrl(testEv);
assert(gCal.includes("action=TEMPLATE"), "generateGoogleCalendarUrl sets action=TEMPLATE");
assert(
  gCal.includes("dates=20260815%2F20260817"),
  "generateGoogleCalendarUrl percent-encodes the exclusive multi-day date range"
);

const icsUri = main.generateIcsDataUri(testEv);
assert(
  icsUri.startsWith("data:text/calendar;charset=utf-8,"),
  "generateIcsDataUri produces calendar data URI"
);

const icsText = main.generateIcsContent(testEv);
assert(icsText.includes("BEGIN:VCALENDAR"), "generateIcsContent starts VCALENDAR");
assert(
  icsText.includes("UID:yl-event-punk-flea-20260815@yallternativeliving.com"),
  "generateIcsContent sets UID"
);
assert(icsText.includes("DTSTART;VALUE=DATE:20260815"), "generateIcsContent sets DTSTART");
assert(icsText.includes("DTEND;VALUE=DATE:20260817"), "generateIcsContent sets DTEND");
assert(icsText.includes("END:VCALENDAR"), "generateIcsContent ends VCALENDAR");

const gMap = main.generateGoogleMapsDirUrl(testEv);
assert(
  gMap.includes("https://www.google.com/maps/dir/?api=1&destination="),
  "generateGoogleMapsDirUrl formats direction URL"
);

const appleMap = main.generateAppleMapsDirUrl(testEv);
assert(
  appleMap.includes("https://maps.apple.com/?daddr="),
  "generateAppleMapsDirUrl formats Apple directions URL"
);

const pickup = main.parsePickupMarketParam("punk-flea", { upcoming: [testEv] });
eq(
  pickup.marketName,
  "Summerville Punk Flea Market",
  "parsePickupMarketParam resolves event by id"
);

const cardMarkup = main.eventCardHTML(testEv, {
  nowMs: Date.parse("2026-08-01T12:00:00-04:00")
});
assert(
  cardMarkup.includes("Reserve / Pick Up at This Booth"),
  "eventCardHTML includes Reserve / Pick Up button"
);
assert(
  cardMarkup.includes("Add to Google Calendar"),
  "eventCardHTML includes Add to Google Calendar button"
);
assert(cardMarkup.includes("iCal / Apple Calendar (.ics)"), "eventCardHTML includes iCal button");
assert(cardMarkup.includes("Google Maps"), "eventCardHTML includes Google Maps link");
assert(cardMarkup.includes("Apple Maps"), "eventCardHTML includes Apple Maps link");

/* Workshop cards (events.json "workshops", folded in by the build with
   kind "workshop"): the three ticket states, plus the CMS's "What's
   included" list and "Good to know" line, escaped like every CMS string. */
const workshopBase = {
  id: "potions-night",
  kind: "workshop",
  date: "2099-11-06",
  dateLabel: "November 6, 2099 · Friday, 6:30pm",
  name: "Potions Night",
  location: "Landrum, SC",
  price: 60
};
const onSite = main.eventCardHTML(
  Object.assign({}, workshopBase, {
    spots: 12,
    ticketId: "ticket-potions-night",
    includes: ["A 2 oz body oil", "  ", "<b>Snacks</b>"],
    goodToKnow: "No experience needed & all welcome"
  })
);
assert(
  onSite.includes('data-item-id="ticket-potions-night"') && onSite.includes("Buy Tickets — $60"),
  "workshop selling on the site: a Buy Tickets cart button for its ticket id"
);
assert(onSite.includes(">Workshop<"), "workshop card is labelled Workshop");
assert(
  onSite.includes("<li>A 2 oz body oil</li>") &&
    onSite.includes("<li>&lt;b&gt;Snacks&lt;/b&gt;</li>") &&
    (onSite.match(/<li>/g) || []).length === 2,
  "What's included renders one escaped item per non-blank line"
);
assert(
  onSite.includes('class="event-goodtoknow">No experience needed &amp; all welcome<'),
  "Good to know renders, escaped"
);
assert(
  onSite.includes('class="event-share-btn" data-share-event="potions-night"'),
  "a workshop card carries a Share button for its own id"
);
assert(
  cardMarkup.includes('class="event-share-btn" data-share-event="punk-flea"'),
  "a market card carries a Share button too"
);
assert(
  !main.eventCardHTML(testEv, { past: true }).includes("event-share-btn"),
  "a past card has no Share button"
);

/* Share: a share sheet that never opens (NotAllowedError in an in-app
   browser or iframe) falls back to copying the link; a dismissal does not
   (red team, 2026-10-08). */
const pendingAsync = [];
async function shareOutcome(errName) {
  const copiedUrls = [];
  const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const label = { textContent: "Share" };
  const btn = {
    classList: { add() {}, remove() {} },
    querySelector: () => label
  };
  // defineProperty, not assignment: Node's own global `navigator` is an
  // accessor, and a plain assignment to it is silently ignored.
  const mockNavigator = {
    userAgent: "node",
    share: () => {
      const err = new Error(errName);
      err.name = errName;
      return Promise.reject(err);
    },
    clipboard: {
      writeText: (u) => {
        copiedUrls.push(u);
        return Promise.resolve();
      }
    }
  };
  Object.defineProperty(globalThis, "navigator", {
    value: mockNavigator,
    configurable: true,
    writable: true
  });
  try {
    main.shareEvent({ id: "potions-night", name: "Potions Night" }, btn);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  } finally {
    if (savedNavigator) Object.defineProperty(globalThis, "navigator", savedNavigator);
  }
  return { copiedUrls, label: label.textContent };
}
pendingAsync.push(
  (async () => {
    const blocked = await shareOutcome("NotAllowedError");
    assert(
      blocked.copiedUrls.length === 1 &&
        /events\.html#potions-night$/.test(blocked.copiedUrls[0]) &&
        blocked.label === "Link copied",
      "share: a share sheet that cannot open copies the link instead"
    );
    const dismissed = await shareOutcome("AbortError");
    assert(dismissed.copiedUrls.length === 0, "share: a dismissed share sheet copies nothing");
  })()
);
const outside = main.eventCardHTML(
  Object.assign({}, workshopBase, { ticketUrl: "https://square.link/u/x" })
);
assert(
  outside.includes('href="https://square.link/u/x"') &&
    outside.includes("Get Tickets — $60") &&
    !outside.includes("yl-add-item event-ticket-btn"),
  "workshop sold elsewhere: links out, no cart button"
);
const notYet = main.eventCardHTML(Object.assign({}, workshopBase, { price: undefined }));
assert(
  notYet.includes("Tickets coming soon") && !notYet.includes("Buy Tickets"),
  "workshop without a price yet: 'Tickets coming soon'"
);
const workshopSoldOut = main.eventCardHTML(
  Object.assign({}, workshopBase, { spots: 12, ticketId: "ticket-potions-night", liveSpots: 0 })
);
assert(
  workshopSoldOut.includes("Sold out") &&
    workshopSoldOut.includes("Join Waitlist") &&
    workshopSoldOut.includes("yl-notify-toggle") &&
    !workshopSoldOut.includes("yl-add-item event-ticket-btn"),
  "a live count of 0 sells the workshop out"
);
assert(
  !main
    .eventCardHTML(Object.assign({}, workshopBase, { includes: ["x"] }), { past: true })
    .includes("event-includes"),
  "a past workshop card carries no ticket details"
);

/* A comma-split piece of ev.location used to be compiled straight into a
   RegExp inside resolveEventDetails(); "[" or "(" in a CMS location threw a
   SyntaxError from eventCardHTML() and aborted the whole events list. */
let bracketCardMarkup = "";
let bracketCardThrew = false;
try {
  bracketCardMarkup = main.eventCardHTML({
    id: "bracket-town",
    name: "Bracket Town Market",
    date: "2026-10-10",
    dateLabel: "October 10, 2026",
    location: "Mills River (Hendo) [NC",
    zip: "28759",
    venue: "Mills River Brewing Co",
    address: "336 Banner Farm Rd, Mills River (Hendo) [NC"
  });
} catch {
  bracketCardThrew = true;
}
assert(!bracketCardThrew, "eventCardHTML does not throw on a location containing [ and (");
assert(
  bracketCardMarkup.includes('<span class="event-street">336 Banner Farm Rd</span>'),
  "eventCardHTML strips a bracketed location literally from the street line"
);
/* The escaping must not change what an ordinary "City, ST" location resolves
   to: the note-derived venue/street/note split from the shipped data shape. */
const plainLocationMarkup = main.eventCardHTML({
  id: "plain-town",
  name: "Plain Town Market",
  date: "2026-10-11",
  dateLabel: "October 11, 2026",
  location: "Mills River, NC",
  zip: "28759",
  note: "Mills River Brewing Co, 336 Banner Farm Rd, Mills River, NC 28759. Free family fun."
});
assert(
  plainLocationMarkup.includes('<span class="event-place">Mills River Brewing Co</span>') &&
    plainLocationMarkup.includes('<span class="event-street">336 Banner Farm Rd</span>'),
  "eventCardHTML still resolves a plain 'City, ST' location to the same venue and street"
);
assert(
  plainLocationMarkup.includes("Free family fun.") && !plainLocationMarkup.includes("28759. Free"),
  "eventCardHTML keeps only the note remainder after the address split"
);
/* A location piece that ENDS in punctuation: `\b` after ")" needed a word
   character next, so at the end of the street it never matched and the city
   was printed twice. */
const parenLocationMarkup = main.eventCardHTML({
  id: "paren-town",
  name: "Paren Town Market",
  date: "2026-10-12",
  dateLabel: "October 12, 2026",
  location: "Asheville (NC)",
  venue: "The Hall",
  address: "12 Main St, Asheville (NC)"
});
assert(
  parenLocationMarkup.includes('<span class="event-street">12 Main St</span>'),
  "eventCardHTML strips a location ending in ')' from the street line"
);

/* cssAttrEsc: a value for a DOUBLE-QUOTED CSS attribute selector. The quote
   and backslash take a backslash; a raw newline, CR or form feed would end
   the string as a bad-string token (querySelector throws), so they become hex
   escapes, as does NUL. Everything else stays literal. */
eq(main.cssAttrEsc('a"b'), 'a\\"b', "cssAttrEsc escapes a double quote");
eq(main.cssAttrEsc("a\\b"), "a\\\\b", "cssAttrEsc escapes a backslash");
eq(main.cssAttrEsc("a\nb"), "a\\a b", "cssAttrEsc writes a newline as \\a");
eq(main.cssAttrEsc("a\rb"), "a\\d b", "cssAttrEsc writes a CR as \\d");
eq(main.cssAttrEsc("a\fb"), "a\\c b", "cssAttrEsc writes a form feed as \\c");
eq(main.cssAttrEsc("a\r\nb"), "a\\d \\a b", "cssAttrEsc writes CRLF as two escapes");
eq(main.cssAttrEsc("a\u0000b"), "a\\fffd b", "cssAttrEsc writes NUL as \\fffd");
eq(main.cssAttrEsc("\nf"), "\\a f", "cssAttrEsc ends a hex escape before a hex-digit letter");
eq(
  main.cssAttrEsc("1 oz 'x' ]"),
  "1 oz 'x' ]",
  "cssAttrEsc leaves digits, spaces, ' and ] literal"
);
eq(main.cssAttrEsc(null), "", "cssAttrEsc maps null to an empty string");
{
  const escapedAll = main.cssAttrEsc("x\ny\rz\fw\u0000v");
  assert(
    !/[\n\r\f]/.test(escapedAll) && escapedAll.indexOf("\u0000") === -1,
    "cssAttrEsc output never carries a raw line break or NUL"
  );
}

/* syncVariantSelection: the card's variant <select> drives its Add button.
   A disabled (sold-out) option chosen by script must not reach the button,
   and the select must be put back on what the button will actually add --
   it used to stay showing the sold-out size while the button added another. */
{
  const makeOption = (value, disabled) => ({
    value,
    disabled: !!disabled,
    getAttribute: (n) =>
      n === "aria-disabled" ? (disabled ? "true" : null) : n === "data-delta" ? "0" : null
  });
  const addAttrs = new Map([["data-item-custom1-value", "M"]]);
  const addBtn = {
    getAttribute: (n) => (addAttrs.has(n) ? addAttrs.get(n) : null),
    setAttribute: (n, v) => addAttrs.set(n, String(v))
  };
  const priceEl = { textContent: "$20" };
  const card = {
    getAttribute: () => null,
    querySelector: (sel) =>
      sel === ".yl-add-item" ? addBtn : sel === ".card-foot .price" ? priceEl : null
  };
  const select = {
    options: [makeOption("S", true), makeOption("M"), makeOption("L")],
    selectedIndex: 1,
    getAttribute: (n) => (n === "data-base-price" ? "20" : null),
    closest: (sel) => (sel === ".card" ? card : null)
  };

  select.selectedIndex = 2;
  main.syncVariantSelection(select);
  eq(addAttrs.get("data-item-custom1-value"), "L", "an available option reaches the Add button");

  select.selectedIndex = 0; // script picks the sold-out "S"
  main.syncVariantSelection(select);
  eq(
    addAttrs.get("data-item-custom1-value"),
    "L",
    "a sold-out option never reaches the Add button"
  );
  eq(
    select.options[select.selectedIndex].value,
    "L",
    "the select is put back on the option the Add button carries"
  );

  addAttrs.delete("data-item-custom1-value");
  select.selectedIndex = 0;
  main.syncVariantSelection(select);
  eq(
    select.options[select.selectedIndex].value,
    "M",
    "with no variant on the button, the select falls back to the first available option"
  );
}

/* quizVibeShopConcern: `?vibe=<first-question answer key>` opens the shelf
   that answer names; nothing else is remapped. */
{
  const vibeQuiz = {
    questions: [
      {
        name: "quiz-vibe",
        options: [
          { value: "gothic-calm", shopConcern: "sleep-relaxation" },
          { value: "no-shelf", shopConcern: "" },
          { value: "unset" }
        ]
      },
      { name: "quiz-need", options: [{ value: "hydration", shopConcern: "dry-skin" }] }
    ]
  };
  eq(
    main.quizVibeShopConcern("gothic-calm", vibeQuiz),
    "sleep-relaxation",
    "a first-question answer key maps to its shelf"
  );
  eq(
    main.quizVibeShopConcern("hydration", vibeQuiz),
    "",
    "a later question's answer key is never remapped"
  );
  eq(main.quizVibeShopConcern("no-shelf", vibeQuiz), "", "a blank shelf maps to nothing");
  eq(main.quizVibeShopConcern("unset", vibeQuiz), "", "a missing shelf maps to nothing");
  eq(main.quizVibeShopConcern("dry-skin", vibeQuiz), "", "a shelf id passes through unmapped");
  eq(main.quizVibeShopConcern("gothic-calm", null), "", "no quiz data maps to nothing");
  eq(main.quizVibeShopConcern("", vibeQuiz), "", "an empty vibe maps to nothing");
  const shippedQuiz = JSON.parse(
    require("fs").readFileSync(
      require("path").join(__dirname, "fixtures/catalog/quiz.json"),
      "utf8"
    )
  );
  eq(
    main.quizVibeShopConcern("gothic-calm", shippedQuiz),
    "sleep-relaxation",
    "the shipped quiz opens Southern Gothic Calm on the sleep shelf"
  );
}

/* 9. Milestone 3: Recently Viewed Products (R4) */
mockLocalStorage.clear();
main._resetState();

eq(main.getRecentlyViewed(), [], "getRecentlyViewed returns empty array initially");

// Corrupted JSON handling
mockLocalStorage.setItem("yl-recently-viewed", "{broken-json");
main._resetState();
eq(main.getRecentlyViewed(), [], "getRecentlyViewed handles corrupted JSON gracefully");

// Null / invalid inputs
mockLocalStorage.clear();
main._resetState();
eq(main.recordRecentlyViewed(null), [], "recordRecentlyViewed handles null safely");
eq(main.recordRecentlyViewed(undefined), [], "recordRecentlyViewed handles undefined safely");
eq(main.recordRecentlyViewed({}), [], "recordRecentlyViewed handles empty object safely");

// Recording products
const prodA = {
  id: "frankincense-salve",
  name: "Y'all Heal Now Miracle Frankincense Salve",
  price: 19.99,
  image: "assets/img/frankincense-salve.jpg",
  category: "salves"
};
const prodB = {
  id: "backroad-soak",
  name: "Backroad Recovery Epsom Salt Soak",
  price: 10.0,
  image: "assets/img/backroad-soak.jpg",
  category: "soaks"
};
const prodC = {
  id: "tank-top",
  name: "Y'allternative Living Tank Top",
  price: 30.0,
  image: "assets/img/tank-top.jpg",
  category: "apparel"
};

const recorded1 = main.recordRecentlyViewed(prodA);
eq(recorded1.length, 1, "recordRecentlyViewed adds first product");
eq(recorded1[0].id, "frankincense-salve", "recordRecentlyViewed saves product id");
eq(
  recorded1[0].name,
  "Y'all Heal Now Miracle Frankincense Salve",
  "recordRecentlyViewed saves product name"
);
eq(recorded1[0].price, 19.99, "recordRecentlyViewed saves product price");
eq(
  recorded1[0].image,
  "assets/img/frankincense-salve.jpg",
  "recordRecentlyViewed saves product image"
);
eq(recorded1[0].category, "salves", "recordRecentlyViewed saves product category");
assert(
  typeof recorded1[0].timestamp === "number",
  "recordRecentlyViewed attaches numeric timestamp"
);

// Unshift order (most recent first)
const recorded2 = main.recordRecentlyViewed(prodB);
eq(recorded2.length, 2, "recordRecentlyViewed adds second product");
eq(recorded2[0].id, "backroad-soak", "recordRecentlyViewed unshifts second product to index 0");
eq(recorded2[1].id, "frankincense-salve", "first product moved to index 1");

// Deduplication
const recorded3 = main.recordRecentlyViewed(prodA);
eq(recorded3.length, 2, "recordRecentlyViewed deduplicates by id");
eq(recorded3[0].id, "frankincense-salve", "re-viewed product moves to index 0");
eq(recorded3[1].id, "backroad-soak", "other product remains in list");

// Capping at 8 items
mockLocalStorage.clear();
main._resetState();
for (let i = 1; i <= 10; i++) {
  main.recordRecentlyViewed({
    id: `item-${i}`,
    name: `Item ${i}`,
    price: i * 5,
    image: `assets/img/item-${i}.jpg`,
    category: "salves"
  });
}
const cappedList = main.getRecentlyViewed();
eq(cappedList.length, 8, "recordRecentlyViewed caps list at exactly 8 items");
eq(cappedList[0].id, "item-10", "most recent item is at index 0");
eq(cappedList[7].id, "item-3", "oldest retained item is at index 7");
assert(
  !cappedList.some((item) => item.id === "item-1" || item.id === "item-2"),
  "items beyond 8 are pruned"
);

// Safe error handling on localStorage failure (e.g. private browsing / quota)
const origSetItem = mockLocalStorage.setItem;
mockLocalStorage.setItem = () => {
  throw new Error("QuotaExceededError");
};
const errorHandled = main.recordRecentlyViewed({
  id: "quota-test",
  name: "Quota Test Item",
  price: 15.0
});
assert(
  Array.isArray(errorHandled),
  "recordRecentlyViewed returns array despite localStorage failure"
);
eq(
  errorHandled[0].id,
  "quota-test",
  "recordRecentlyViewed still updates in-memory cache on storage error"
);
mockLocalStorage.setItem = origSetItem;

// Carousel rendering tests
mockLocalStorage.clear();
main._resetState();
recentlyViewedSectionEl.hidden = false;
recentlyViewedSectionEl.removeAttribute("hidden");
recentlyViewedTrackEl.innerHTML = "initial";

// With 0 items
main.renderRecentlyViewedCarousel();
assert(
  recentlyViewedSectionEl.hidden === true,
  "renderRecentlyViewedCarousel hides section with 0 items"
);

// With 1 item
main.recordRecentlyViewed(prodA);
main.renderRecentlyViewedCarousel();
assert(
  recentlyViewedSectionEl.hidden === true,
  "renderRecentlyViewedCarousel hides section with 1 item"
);

// With 2 items
main.recordRecentlyViewed(prodB);
main.renderRecentlyViewedCarousel();
assert(
  recentlyViewedSectionEl.hidden === false,
  "renderRecentlyViewedCarousel unhides section with >= 2 items"
);
assert(
  recentlyViewedTrackEl.innerHTML.includes("Backroad Recovery Epsom Salt Soak"),
  "carousel track contains product B"
);
assert(
  recentlyViewedTrackEl.innerHTML.includes("Y&#39;all Heal Now Miracle Frankincense Salve") ||
    recentlyViewedTrackEl.innerHTML.includes("Frankincense Salve"),
  "carousel track contains product A"
);
assert(
  recentlyViewedTrackEl.innerHTML.includes("recently-viewed-card"),
  "carousel track renders card elements"
);
assert(
  !recentlyViewedTrackEl.innerHTML.includes("reveal"),
  "carousel track does NOT apply .reveal class to dynamic cards"
);

// On PDP page: filters out the current PDP product
mockDocument.body.classList.add("pdp-page");
mockWindow.location.pathname = "/products/backroad-soak.html";
pdpRecentlyViewedSectionEl.hidden = false;
pdpRecentlyViewedSectionEl.removeAttribute("hidden");
pdpRecentlyViewedTrackEl.innerHTML = "initial";

main.renderRecentlyViewedCarousel();
// Out of prodA and prodB, prodB is filtered out -> 1 item remaining (< 2) -> section hidden
assert(
  pdpRecentlyViewedSectionEl.hidden === true,
  "PDP carousel hides section if remaining items < 2"
);

main.recordRecentlyViewed(prodC);
main.renderRecentlyViewedCarousel();
// prodA, prodB, prodC -> prodB filtered out -> prodA and prodC remain (2 items) -> unhidden
assert(
  pdpRecentlyViewedSectionEl.hidden === false,
  "PDP carousel unhides when >= 2 non-current items exist"
);
assert(
  !pdpRecentlyViewedTrackEl.innerHTML.includes("Backroad Recovery Epsom Salt Soak"),
  "PDP carousel excludes current PDP product"
);
assert(
  pdpRecentlyViewedTrackEl.innerHTML.includes("Y&#39;allternative Living Tank Top") ||
    pdpRecentlyViewedTrackEl.innerHTML.includes("Tank Top"),
  "PDP carousel includes other viewed products"
);

mockDocument.body.classList.remove("pdp-page");
mockWindow.location.pathname = "/";

// Live catalog hydration, stock flags/badges, scoped variant radios, quick-add/notify-me,
// tellStockChanged refresh, and missing-catalog fallback
{
  const prevProducts = mockWindow.YL_PRODUCTS;
  const liveSalve = {
    id: "rv-live-salve",
    name: "Live Hydrated Salve",
    price: 22.0,
    stock: 3,
    bestseller: true,
    image: "assets/img/frankincense-salve.jpg",
    category: "salves",
    blurb: "Small-batch salve",
    variants: {
      name: "Size",
      options: [
        { label: "1oz", priceDelta: 0 },
        { label: "2oz", priceDelta: 8 }
      ]
    }
  };
  const liveSoldOut = {
    id: "rv-sold-out",
    name: "Sold Out Soak",
    price: 16.0,
    stock: 0,
    image: "assets/img/backroad-soak.jpg",
    category: "soaks",
    blurb: "Out of stock soak"
  };
  const liveGiftCard = {
    id: "yallternative-gift-card",
    name: "Digital Gift Card",
    price: 25.0,
    image: "assets/img/logo.png",
    category: "gift-cards",
    blurb: "Gift card"
  };
  mockWindow.YL_PRODUCTS = { products: [liveSalve, liveSoldOut, liveGiftCard] };
  mockLocalStorage.clear();
  main._resetState();

  // variantSelectHTML optional namePrefix
  assert(
    main.variantSelectHTML(liveSalve).includes('name="variant-rv-live-salve"'),
    "variantSelectHTML defaults to variant- radio name prefix"
  );
  assert(
    main.variantSelectHTML(liveSalve, "rv-variant-").includes('name="rv-variant-rv-live-salve"'),
    "variantSelectHTML supports custom namePrefix for Recently Viewed cards"
  );

  // Seed localStorage with stale cached prices + a missing-catalog entry
  main.recordRecentlyViewed({
    id: "rv-missing-item",
    name: "Retired Balm",
    price: 12.5,
    image: "assets/img/retired.jpg",
    category: "salves"
  });
  main.recordRecentlyViewed({
    id: "yallternative-gift-card",
    name: "Digital Gift Card",
    price: 10.0,
    image: "assets/img/logo.png",
    category: "gift-cards"
  });
  main.recordRecentlyViewed({
    id: "rv-sold-out",
    name: "Sold Out Soak",
    price: 99.0,
    image: "assets/img/backroad-soak.jpg",
    category: "soaks"
  });
  main.recordRecentlyViewed({
    id: "rv-live-salve",
    name: "Live Hydrated Salve",
    price: 9.99,
    image: "assets/img/frankincense-salve.jpg",
    category: "salves"
  });

  main.renderRecentlyViewedCarousel();
  const rvHtml = recentlyViewedTrackEl.innerHTML;

  assert(
    rvHtml.includes('<span class="price">$22</span>') && !rvHtml.includes("$9.99"),
    "Recently Viewed hydrates live catalog price instead of stale localStorage price"
  );
  assert(
    rvHtml.includes("card-foot recently-viewed-foot"),
    "Recently Viewed footer includes .card-foot for syncVariantSelection compatibility"
  );
  assert(
    rvHtml.includes("Only 3 left"),
    "Recently Viewed renders live low-stock badge from catalog stock"
  );
  assert(rvHtml.includes("card-flag"), "Recently Viewed renders cardFlagHTML on card media");
  assert(
    rvHtml.includes('name="rv-variant-rv-live-salve"') &&
      !rvHtml.includes('name="variant-rv-live-salve"'),
    "Recently Viewed scopes variant picker radio names with rv-variant- prefix"
  );
  assert(
    rvHtml.includes("yl-add-item recently-viewed-btn") && rvHtml.includes("Add to Cart"),
    "Recently Viewed renders inline Add to Cart button for in-stock catalog items"
  );
  assert(
    rvHtml.includes("card-unavailable") && rvHtml.includes("yl-notify-toggle"),
    "Recently Viewed marks sold-out cards .card-unavailable and renders Notify Me button"
  );
  assert(
    rvHtml.includes("Configure Card"),
    "Recently Viewed renders Configure Card link for gift cards"
  );
  assert(
    rvHtml.includes("$12.50") && rvHtml.includes(">View</a>"),
    "Recently Viewed falls back to cached localStorage price and View link when missing from catalog"
  );

  // tellStockChanged ignores unrelated product IDs
  recentlyViewedTrackEl.innerHTML = "sentinel-unchanged";
  main.tellStockChanged(["some-other-product"]);
  eq(
    recentlyViewedTrackEl.innerHTML,
    "sentinel-unchanged",
    "tellStockChanged does not re-render Recently Viewed for unrelated product IDs"
  );

  // tellStockChanged re-renders when a displayed card's stock changes
  liveSalve.stock = 0;
  main.tellStockChanged(["rv-live-salve"]);
  assert(
    recentlyViewedTrackEl.innerHTML !== "sentinel-unchanged" &&
      !recentlyViewedTrackEl.innerHTML.includes("Only 3 left") &&
      recentlyViewedTrackEl.innerHTML.includes('data-notify-for="rv-live-salve"'),
    "tellStockChanged re-renders Recently Viewed when a displayed product sells out"
  );

  mockWindow.YL_PRODUCTS = prevProducts;
  mockLocalStorage.clear();
  main._resetState();
}

// Lazy-loaded /assets/css/recently-viewed.css injection, load gating, reuse, and error fallback
{
  const prevHead = mockDocument.head;
  const createMockHead = () => {
    const head = createEl("head");
    head.querySelector = (sel) => {
      const m = sel.match(/link\[rel="stylesheet"\]\[href="([^"]+)"\]/);
      if (!m) return null;
      return (
        head.children.find(
          (c) =>
            c.tagName === "LINK" &&
            (c.rel === "stylesheet" || c.getAttribute("rel") === "stylesheet") &&
            (c.getAttribute("href") === m[1] || c.href === m[1])
        ) || null
      );
    };
    return head;
  };

  // 1. No stylesheet injected when < 2 items
  let mockHead = createMockHead();
  mockDocument.head = mockHead;
  mockLocalStorage.clear();
  main._resetState();
  recentlyViewedSectionEl.hidden = true;
  main.recordRecentlyViewed(prodA);
  main.renderRecentlyViewedCarousel();
  eq(
    mockHead.children.length,
    0,
    "renderRecentlyViewedCarousel does not inject recently-viewed.css with < 2 items"
  );

  // 2. Injects single <link> when >= 2 items, stays hidden until load fires
  main.recordRecentlyViewed(prodB);
  main.renderRecentlyViewedCarousel();
  eq(
    mockHead.children.length,
    1,
    "renderRecentlyViewedCarousel injects one stylesheet <link> when >= 2 items"
  );
  const injectedLink = mockHead.children[0];
  eq(injectedLink.tagName, "LINK", "injected element is a <link>");
  eq(injectedLink.getAttribute("rel"), "stylesheet", "injected <link> has rel='stylesheet'");
  eq(
    injectedLink.getAttribute("href"),
    "/assets/css/recently-viewed.css",
    "injected <link> uses same-origin /assets/css/recently-viewed.css path"
  );
  assert(
    recentlyViewedSectionEl.hidden === true,
    "recently-viewed section stays hidden until injected stylesheet finishes loading"
  );

  // Repeated call while loading must not append duplicate <link>
  main.renderRecentlyViewedCarousel();
  eq(
    mockHead.children.length,
    1,
    "repeated renderRecentlyViewedCarousel while loading does not append duplicate <link>"
  );
  assert(
    recentlyViewedSectionEl.hidden === true,
    "recently-viewed section remains hidden while stylesheet is still loading"
  );

  // Firing load reveals the section
  injectedLink.dispatchEvent({ type: "load" });
  assert(
    recentlyViewedSectionEl.hidden === false && !recentlyViewedSectionEl.hasAttribute("hidden"),
    "recently-viewed section unhides once injected stylesheet fires load"
  );

  // Subsequent render reuses existing <link> and keeps section visible immediately
  main.renderRecentlyViewedCarousel();
  eq(
    mockHead.children.length,
    1,
    "subsequent renderRecentlyViewedCarousel reuses existing <link> without duplicates"
  );
  assert(
    recentlyViewedSectionEl.hidden === false,
    "subsequent renderRecentlyViewedCarousel keeps section visible once stylesheet is loaded"
  );

  // 3. Error fallback: firing error still unhides section so offline users are never stuck
  mockHead = createMockHead();
  mockDocument.head = mockHead;
  mockLocalStorage.clear();
  main._resetState();
  recentlyViewedSectionEl.hidden = true;
  main.recordRecentlyViewed(prodA);
  main.recordRecentlyViewed(prodB);
  main.renderRecentlyViewedCarousel();
  eq(mockHead.children.length, 1, "error-fallback test injects one <link>");
  assert(
    recentlyViewedSectionEl.hidden === true,
    "section stays hidden before stylesheet error event fires"
  );
  mockHead.children[0].dispatchEvent({ type: "error" });
  assert(
    recentlyViewedSectionEl.hidden === false && !recentlyViewedSectionEl.hasAttribute("hidden"),
    "recently-viewed section unhides via error fallback if stylesheet fails to load"
  );

  // 4. Race guard: if list drops below 2 before load fires, load must not unhide empty section
  mockHead = createMockHead();
  mockDocument.head = mockHead;
  mockLocalStorage.clear();
  main._resetState();
  recentlyViewedSectionEl.hidden = true;
  main.recordRecentlyViewed(prodA);
  main.recordRecentlyViewed(prodB);
  main.renderRecentlyViewedCarousel();
  mockLocalStorage.clear();
  main._resetState();
  main.renderRecentlyViewedCarousel();
  mockHead.children[0].dispatchEvent({ type: "load" });
  assert(
    recentlyViewedSectionEl.hidden === true,
    "late stylesheet load does not unhide section after displayList dropped below 2"
  );

  mockDocument.head = prevHead;
  mockLocalStorage.clear();
  main._resetState();
}

// ============================================================================
// R1: Mobile Sticky Add-to-Cart Bottom Bar on PDPs
// ============================================================================
console.log("\n--- Testing initPdpStickyBar (R1) ---");

assert(typeof main.initPdpStickyBar === "function", "main.initPdpStickyBar is a function");

// Mock elements for PDP Sticky Bar testing
const testStickyBarEl = createEl("div");
testStickyBarEl.setAttribute("id", "pdpStickyBar");
testStickyBarEl.setAttribute("aria-hidden", "true");
testStickyBarEl.offsetHeight = 61;

const testActionsRowEl = createEl("div");
testActionsRowEl.classList.add("pdp-actions");
/* The page's own buy button. The bar watches THIS, not the row around it. */
const testPrimaryCtaEl = createEl("button");
testPrimaryCtaEl.classList.add("pdp-cta-btn", "yl-add-item");
testPrimaryCtaEl.isConnected = true;
const testSiteHeaderEl = createEl("header");
testSiteHeaderEl.getBoundingClientRect = () => ({ top: 38, bottom: 103, height: 65 });

const testStickyPriceEl = createEl("p");
testStickyPriceEl.classList.add("pdp-sticky-price");
testStickyPriceEl.textContent = "$13.99";

const testStickyVariantSelect = createEl("select");
testStickyVariantSelect.classList.add("pdp-sticky-variant-select", "variant-select");
testStickyVariantSelect.setAttribute("data-base-price", "13.99");
testStickyVariantSelect._listeners = {};
testStickyVariantSelect.addEventListener = (evt, fn) => {
  if (!testStickyVariantSelect._listeners[evt]) testStickyVariantSelect._listeners[evt] = [];
  testStickyVariantSelect._listeners[evt].push(fn);
};

const opt1 = createEl("option");
opt1.value = "2oz";
opt1.setAttribute("data-delta", "0");
const opt2 = createEl("option");
opt2.value = "4oz";
opt2.setAttribute("data-delta", "6.00");
testStickyVariantSelect.options = [opt1, opt2];
testStickyVariantSelect.selectedIndex = 0;
testStickyVariantSelect.value = "2oz";

const testStickyAddBtn = createEl("button");
testStickyAddBtn.classList.add("pdp-sticky-add-btn", "yl-add-item");
testStickyAddBtn.setAttribute("data-item-id", "frankincense-salve");
testStickyAddBtn.setAttribute("data-item-custom1-value", "2oz");
testStickyAddBtn.setAttribute("data-item-price", "13.99");

const testMainDetailsEl = createEl("div");
testMainDetailsEl.classList.add("pdp-details");

const testMainSelect = createEl("select");
testMainSelect.classList.add("variant-select");
testMainSelect.setAttribute("data-base-price", "13.99");
testMainSelect._listeners = {};
testMainSelect.addEventListener = (evt, fn) => {
  if (!testMainSelect._listeners[evt]) testMainSelect._listeners[evt] = [];
  testMainSelect._listeners[evt].push(fn);
};
const mOpt1 = createEl("option");
mOpt1.value = "2oz";
mOpt1.setAttribute("data-delta", "0");
const mOpt2 = createEl("option");
mOpt2.value = "4oz";
mOpt2.setAttribute("data-delta", "6.00");
testMainSelect.options = [mOpt1, mOpt2];
testMainSelect.selectedIndex = 0;
testMainSelect.value = "2oz";

const testMainPriceEl = createEl("span");
testMainPriceEl.classList.add("pdp-price");
testMainPriceEl.textContent = "$13.99";
testMainPriceEl.querySelector = () => null;

const testMainAddBtn = createEl("button");
testMainAddBtn.classList.add("yl-add-item");
testMainAddBtn.setAttribute("data-item-id", "frankincense-salve");
testMainAddBtn.setAttribute("data-item-custom1-value", "2oz");
testMainAddBtn.setAttribute("data-item-price", "13.99");

testStickyBarEl.querySelector = (sel) => {
  if (sel === ".pdp-sticky-variant-select") return testStickyVariantSelect;
  if (sel === ".pdp-sticky-price") return testStickyPriceEl;
  if (sel === ".pdp-sticky-add-btn") return testStickyAddBtn;
  return null;
};

// Wire up mock document queries for PDP
const originalGetElementById = mockDocument.getElementById;
const originalQuerySelector = mockDocument.querySelector;

mockDocument.getElementById = (id) => {
  if (id === "pdpStickyBar") return testStickyBarEl;
  return originalGetElementById(id);
};

let currentPrimaryCtaEl = testPrimaryCtaEl;
mockDocument.querySelector = (sel) => {
  if (sel === ".pdp-actions .pdp-cta-btn") return currentPrimaryCtaEl;
  if (sel === ".pdp-actions") return testActionsRowEl;
  if (sel === ".site-header") return testSiteHeaderEl;
  if (sel === ".pdp-details .variant-select") return testMainSelect;
  if (sel === ".pdp-details .pdp-price" || sel === ".pdp-price-row .price") return testMainPriceEl;
  if (sel === ".pdp-details .yl-add-item" || sel === ".pdp-actions .yl-add-item")
    return testMainAddBtn;
  return originalQuerySelector(sel);
};

// Mock IntersectionObserver
let observerCb = null;
let observedEl = null;
let observerOptions = null;
let observerDisconnects = 0;
global.IntersectionObserver = class {
  constructor(cb, options) {
    observerCb = cb;
    observerOptions = options;
  }
  observe(el) {
    observedEl = el;
  }
  unobserve() {}
  disconnect() {
    observerDisconnects++;
  }
};

// Initialize PDP Sticky Bar
main.initPdpStickyBar();

assert(
  observedEl === testPrimaryCtaEl,
  "initPdpStickyBar observes the page's own buy button, not the row around it"
);
assert(
  observerOptions &&
    Array.isArray(observerOptions.threshold) &&
    observerOptions.threshold.indexOf(0.6) !== -1,
  "sticky bar observer reports the 60% line a button has to cross to count as on screen"
);
eq(
  observerOptions && observerOptions.rootMargin,
  "-103px 0px 0px 0px",
  "sticky bar observer discounts the sticky header: a button behind it is not on screen"
);

/* Sticky bar stays hidden on initial load while the buy button is below the
   fold (boundingClientRect.top >= headerBottom), avoiding first-paint clipping
   of above-the-fold variant pills. It appears only after scrolling past the
   buy button above the sticky header with < 60% visibility. */
mockWindow.innerWidth = 375;
observerCb([
  {
    target: testPrimaryCtaEl,
    isIntersecting: false,
    intersectionRatio: 0,
    boundingClientRect: { top: 895 }
  }
]);
assert(
  !testStickyBarEl.classList.contains("is-visible"),
  "sticky bar stays hidden on a phone while the buy button is still BELOW the fold"
);
assert(
  testStickyBarEl.getAttribute("aria-hidden") === "true",
  "sticky bar keeps aria-hidden='true' while hidden below the fold"
);
eq(
  mockDocument.documentElement.style.getPropertyValue("--pdp-sticky-h") || "",
  "",
  "sticky bar does not publish --pdp-sticky-h while hidden"
);

// A sliver of the button peeking in from below the fold keeps the bar hidden.
observerCb([
  {
    target: testPrimaryCtaEl,
    isIntersecting: true,
    intersectionRatio: 0.3,
    boundingClientRect: { top: 829 }
  }
]);
assert(
  !testStickyBarEl.classList.contains("is-visible"),
  "sticky bar stays hidden while the buy button enters from below the fold"
);

// The real button is on screen: one Add control, not two.
observerCb([
  {
    target: testPrimaryCtaEl,
    isIntersecting: true,
    intersectionRatio: 1,
    boundingClientRect: { top: 400 }
  }
]);
assert(
  !testStickyBarEl.classList.contains("is-visible"),
  "sticky bar stays hidden when the buy button is on screen (never two Add controls)"
);
assert(
  testStickyBarEl.getAttribute("aria-hidden") === "true",
  "sticky bar sets aria-hidden='true' when hidden"
);

// Button scrolled above sticky header (headerBottom=103) with < 60% visible: bar appears.
observerCb([
  {
    target: testPrimaryCtaEl,
    isIntersecting: true,
    intersectionRatio: 0.3,
    boundingClientRect: { top: 80 }
  }
]);
assert(
  testStickyBarEl.classList.contains("is-visible"),
  "sticky bar appears when the buy button scrolls above the sticky header with < 60% visible"
);
assert(
  testStickyBarEl.getAttribute("aria-hidden") === "false",
  "sticky bar sets aria-hidden='false' when visible"
);
eq(
  mockDocument.documentElement.style.getPropertyValue("--pdp-sticky-h"),
  "61px",
  "the bar publishes its measured height for whatever else is pinned to the bottom edge"
);
eq(
  mockDocument.documentElement.style.scrollPaddingBottom || "",
  "",
  "syncStickyReserve leaves scroll-padding-bottom to CSS tokens rather than writing inline styles"
);

// Scrolled completely past the buy box: the bar stays visible.
observerCb([
  {
    target: testPrimaryCtaEl,
    isIntersecting: false,
    intersectionRatio: 0,
    boundingClientRect: { top: -120 }
  }
]);
assert(
  testStickyBarEl.classList.contains("is-visible"),
  "sticky bar stays .is-visible when the buy button scrolls past the top on mobile"
);

// Scrolling back so the button is on screen hides the bar and clears reserve.
observerCb([
  {
    target: testPrimaryCtaEl,
    isIntersecting: true,
    intersectionRatio: 0.7,
    boundingClientRect: { top: 120 }
  }
]);
assert(
  !testStickyBarEl.classList.contains("is-visible") &&
    testStickyBarEl.getAttribute("aria-hidden") === "true",
  "sticky bar hides when scrolling back to the buy button"
);
eq(
  mockDocument.documentElement.style.getPropertyValue("--pdp-sticky-h") || "",
  "",
  "syncStickyReserve clears --pdp-sticky-h when the sticky bar hides"
);

// Desktop: hidden wherever the button is.
mockWindow.innerWidth = 1024;
observerCb([
  {
    target: testPrimaryCtaEl,
    isIntersecting: false,
    intersectionRatio: 0,
    boundingClientRect: { top: -120 }
  }
]);
assert(
  !testStickyBarEl.classList.contains("is-visible"),
  "sticky bar does not gain .is-visible on desktop (width >= 768)"
);

/* applyLiveStockToPdp replaces a sold-out page's button with an inert one.
   The observer is told the old button left the document; it has to pick up
   the replacement, or it would report "off screen" for ever and pin the bar
   over a button that is plainly visible. */
mockWindow.innerWidth = 375;
const replacementCtaEl = createEl("button");
replacementCtaEl.classList.add("pdp-cta-btn");
replacementCtaEl.isConnected = true;
testPrimaryCtaEl.isConnected = false;
currentPrimaryCtaEl = replacementCtaEl;
const disconnectsBefore = observerDisconnects;
observerCb([
  {
    target: testPrimaryCtaEl,
    isIntersecting: false,
    intersectionRatio: 0,
    boundingClientRect: { top: 0 }
  }
]);
assert(
  observedEl === replacementCtaEl && observerDisconnects === disconnectsBefore + 1,
  "sticky bar re-observes the button that replaced a detached one"
);
observerCb([
  {
    target: replacementCtaEl,
    isIntersecting: true,
    intersectionRatio: 1,
    boundingClientRect: { top: 400 }
  }
]);
assert(
  !testStickyBarEl.classList.contains("is-visible"),
  "sticky bar hides for the replacement button once it is on screen"
);

// Test Two-way Variant Synchronization: sticky select changes to 4oz (+$6.00)
testStickyVariantSelect.selectedIndex = 1;
testStickyVariantSelect.value = "4oz";
if (testStickyVariantSelect._listeners["change"]) {
  testStickyVariantSelect._listeners["change"].forEach((fn) => fn());
}

assert(
  testStickyPriceEl.textContent === "$19.99",
  "sticky price updates to $19.99 on 4oz selection"
);
assert(
  testStickyAddBtn.getAttribute("data-item-custom1-value") === "4oz",
  "sticky add button custom1 value updates to 4oz"
);
/* The buttons keep the BASE price; cart.js adds the label's delta from
   data-item-custom1-options. Writing base+delta here used to double it. */
assert(
  testStickyAddBtn.getAttribute("data-item-price") === "13.99",
  "sticky add button keeps the base price (cart.js adds the variant delta)"
);
assert(testMainSelect.value === "4oz", "main variant selector synchronizes to 4oz");
assert(testMainPriceEl.textContent === "$19.99", "main PDP price updates to $19.99");
assert(
  testMainAddBtn.getAttribute("data-item-custom1-value") === "4oz",
  "main add button custom1 value updates to 4oz"
);
assert(
  testMainAddBtn.getAttribute("data-item-price") === "13.99",
  "main add button keeps the base price (cart.js adds the variant delta)"
);

// Test Two-way Variant Synchronization: main select changes back to 2oz ($13.99)
testMainSelect.selectedIndex = 0;
testMainSelect.value = "2oz";
if (testMainSelect._listeners["change"]) {
  testMainSelect._listeners["change"].forEach((fn) => fn());
}

assert(testStickyVariantSelect.value === "2oz", "sticky variant selector synchronizes to 2oz");
assert(testStickyPriceEl.textContent === "$13.99", "sticky price updates back to $13.99");
assert(
  testStickyAddBtn.getAttribute("data-item-custom1-value") === "2oz",
  "sticky add button custom1 value updates back to 2oz"
);
assert(
  testStickyAddBtn.getAttribute("data-item-price") === "13.99",
  "sticky add button still carries the base price after switching back"
);

// PDP Alt-Points badge updates on variant and #pdpQty changes
(function testPdpPointsBadgeUpdates() {
  const prevGetById = mockDocument.getElementById;
  const prevQs = mockDocument.querySelector;
  const prevQsa = mockDocument.querySelectorAll;
  const prevContent = mockWindow.YL_CONTENT;
  try {
    const pdpLayoutEl = createEl("article");
    const pdpBadgeEl = createEl("span");
    pdpBadgeEl.textContent = "★ Earn 13 Alt-Points";
    const pdpQtyEl = createEl("input");
    pdpQtyEl.id = "pdpQty";
    pdpQtyEl.value = "1";
    pdpQtyEl.setAttribute("max", "10");

    mockWindow.YL_CONTENT = { site: { enableLoyaltyPoints: true, loyaltyPointsPerDollar: 1 } };
    mockDocument.getElementById = (id) => {
      if (id === "pdpQty") return pdpQtyEl;
      if (id === "pdpAddToCart") return testMainAddBtn;
      return prevGetById(id);
    };
    mockDocument.querySelector = (sel) => {
      if (sel === ".pdp-price-row .alt-points-badge") return pdpBadgeEl;
      if (sel === ".pdp-layout") return pdpLayoutEl;
      return prevQs(sel);
    };
    mockDocument.querySelectorAll = (sel) => {
      if (sel === ".pdp-qty-btn[data-qty-step]") return [];
      return prevQsa(sel);
    };

    // Variant change to 4oz ($19.99) updates badge to 19 via setTpl
    testStickyVariantSelect.selectedIndex = 1;
    testStickyVariantSelect.value = "4oz";
    if (testStickyVariantSelect._listeners["change"]) {
      testStickyVariantSelect._listeners["change"].forEach((fn) => fn());
    }
    eq(
      pdpBadgeEl.getAttribute("data-i18n-tpl"),
      "tpl.earnPoints",
      "PDP variant change sets data-i18n-tpl=tpl.earnPoints on badge"
    );
    eq(
      JSON.parse(pdpBadgeEl.getAttribute("data-i18n-vars")).points,
      "19",
      "PDP variant change to $19.99 updates data-i18n-vars.points to 19"
    );
    eq(
      pdpBadgeEl.textContent,
      "★ Earn 19 Alt-Points",
      "PDP variant change to $19.99 updates badge textContent"
    );

    // Wire #pdpQty via initPdpEnhancements and change qty to 3 -> Math.floor(19.99 * 3) = 59
    if (typeof main.initPdpEnhancements === "function") {
      main.initPdpEnhancements();
      pdpQtyEl.value = "3";
      if (pdpQtyEl._listeners["change"]) {
        pdpQtyEl._listeners["change"].forEach((fn) => fn());
      }
      eq(
        JSON.parse(pdpBadgeEl.getAttribute("data-i18n-vars")).points,
        "59",
        "PDP #pdpQty change to 3 at $19.99 updates points to 59"
      );

      // Custom rate 2 -> Math.floor(Math.floor(19.99 * 3) * 2) = 118
      mockWindow.YL_CONTENT = { site: { enableLoyaltyPoints: true, loyaltyPointsPerDollar: 2 } };
      if (pdpQtyEl._listeners["change"]) {
        pdpQtyEl._listeners["change"].forEach((fn) => fn());
      }
      eq(
        JSON.parse(pdpBadgeEl.getAttribute("data-i18n-vars")).points,
        "118",
        "PDP #pdpQty change multiplies floored total by custom loyalty rate"
      );

      // Disabled loyalty hides the PDP badge
      mockWindow.YL_CONTENT = { site: { enableLoyaltyPoints: false } };
      if (pdpQtyEl._listeners["change"]) {
        pdpQtyEl._listeners["change"].forEach((fn) => fn());
      }
      assert(pdpBadgeEl.hidden === true, "PDP .alt-points-badge hides when loyalty is disabled");
    }
  } finally {
    mockDocument.getElementById = prevGetById;
    mockDocument.querySelector = prevQs;
    mockDocument.querySelectorAll = prevQsa;
    mockWindow.YL_CONTENT = prevContent;
  }
})();

// Gift card PDP: sticky bar links to #giftCardConfigurator and observes it with threshold: 0
const gcStickyBarEl = createEl("div");
gcStickyBarEl.id = "pdpStickyBar";
gcStickyBarEl.offsetHeight = 61;
const gcStickyAnchorEl = createEl("a");
gcStickyAnchorEl.setAttribute("href", "#giftCardConfigurator");
gcStickyBarEl.querySelector = (sel) => {
  if (sel === ".pdp-sticky-add-btn") return gcStickyAnchorEl;
  return null;
};
const gcConfiguratorEl = createEl("div");
gcConfiguratorEl.id = "giftCardConfigurator";
gcConfiguratorEl.isConnected = true;
const gcFallbackCtaEl = createEl("button");
gcFallbackCtaEl.id = "addGiftCardBtn";
gcFallbackCtaEl.isConnected = true;

mockDocument.getElementById = (id) => {
  if (id === "pdpStickyBar") return gcStickyBarEl;
  if (id === "giftCardConfigurator") return gcConfiguratorEl;
  return originalGetElementById(id);
};
mockDocument.querySelector = (sel) => {
  if (sel === ".pdp-actions .pdp-cta-btn:not([hidden])" || sel === ".pdp-actions .pdp-cta-btn") {
    return gcFallbackCtaEl;
  }
  if (sel === ".site-header") return testSiteHeaderEl;
  return originalQuerySelector(sel);
};

observedEl = null;
observerOptions = null;
main.initPdpStickyBar();

assert(
  observedEl === gcConfiguratorEl,
  "initPdpStickyBar observes #giftCardConfigurator when sticky anchor targets it"
);
eq(
  observerOptions && observerOptions.threshold,
  0,
  "gift card sticky bar observer uses threshold 0 so partial above-the-fold visibility hides the bar"
);

mockWindow.innerWidth = 390;
observerCb([
  {
    target: gcConfiguratorEl,
    isIntersecting: true,
    intersectionRatio: 0.25,
    boundingClientRect: { top: 631 }
  }
]);
assert(
  !gcStickyBarEl.classList.contains("is-visible") &&
    gcStickyBarEl.getAttribute("aria-hidden") === "true",
  "gift card sticky bar stays hidden on mobile when #giftCardConfigurator intersects at scrollY=0"
);

observerCb([
  {
    target: gcConfiguratorEl,
    isIntersecting: false,
    intersectionRatio: 0,
    boundingClientRect: { top: 900 }
  }
]);
assert(
  !gcStickyBarEl.classList.contains("is-visible") &&
    gcStickyBarEl.getAttribute("aria-hidden") === "true",
  "gift card sticky bar stays hidden on mobile when #giftCardConfigurator starts below the fold"
);

observerCb([
  {
    target: gcConfiguratorEl,
    isIntersecting: false,
    intersectionRatio: 0,
    boundingClientRect: { top: -400 }
  }
]);
assert(
  gcStickyBarEl.classList.contains("is-visible") &&
    gcStickyBarEl.getAttribute("aria-hidden") === "false",
  "gift card sticky bar becomes visible on mobile once #giftCardConfigurator leaves view"
);

mockWindow.innerWidth = 1024;
observerCb([
  {
    target: gcConfiguratorEl,
    isIntersecting: false,
    intersectionRatio: 0,
    boundingClientRect: { top: -400 }
  }
]);
assert(
  !gcStickyBarEl.classList.contains("is-visible"),
  "gift card sticky bar stays hidden on desktop even when #giftCardConfigurator is off screen"
);

// Restore mockDocument
mockDocument.getElementById = originalGetElementById;
mockDocument.querySelector = originalQuerySelector;

/* ---------- C-5: 404.html must work at any depth, and the translator load ----------
   Netlify serves 404.html at the requested URL, so a document-relative asset
   path on /products/anything resolves to /products/assets/... and the page
   renders unstyled with every escape route broken. Assert every same-origin
   reference in the file is root-absolute (or a fragment/mailto), and that
   main.js loads the translator from an absolute path for the same reason. */
const fs404 = require("fs");
const path404 = require("path");
const repoRoot = path404.resolve(__dirname, "..");
const notFoundSrc = fs404.readFileSync(path404.join(repoRoot, "404.html"), "utf8");
const relativeRefs = [];
notFoundSrc.replace(/\s(?:href|src)="([^"]*)"/g, function (_m, url) {
  if (!url) return _m;
  var target = url.replace(/<!--[\s\S]*?-->/g, "");
  if (/^(https?:)?\/\//i.test(target)) return _m;
  if (target.charAt(0) === "/" || target.charAt(0) === "#") return _m;
  if (/^(mailto|tel):/i.test(target)) return _m;
  relativeRefs.push(url);
  return _m;
});
eq(relativeRefs, [], "404.html has no document-relative href/src (C-5)");
assert(
  notFoundSrc.indexOf('<link rel="manifest" href="/site.webmanifest">') !== -1,
  "404.html links the manifest root-absolutely"
);
assert(
  notFoundSrc.indexOf('src="/assets/js/main.js?v=2.0"') !== -1,
  "404.html loads main.js root-absolutely"
);
/* The marker PAIR has to survive, not its emptiness. This used to assert the
   analytics marker was empty -- which was true only while the Umami website id
   was still the placeholder, so the day a real id was configured (commit
   8ccc9f0) the build correctly filled the marker in and this assertion started
   failing for doing its job backwards. An assertion about a feature being off
   is not an assertion that the markers are intact. */
assert(
  notFoundSrc.indexOf("<!--YL:site.umamiWebsiteId-->") !== -1 &&
    notFoundSrc.indexOf("<!--/YL:site.umamiWebsiteId-->") !== -1 &&
    notFoundSrc.indexOf("<!--YL:nav.journal-->") !== -1 &&
    notFoundSrc.indexOf("<!--/YL:nav.journal-->") !== -1,
  "404.html keeps its build markers intact"
);
/* Same lesson as above, caught the same way: this used to assert the journal
   marker was EMPTY, which held only while the Journal was switched off. When
   it is on, the injected link must be root-absolute like every other link on
   this page (the relativeRefs assertion above catches a relative one). */
assert(
  !/<!--YL:nav\.journal-->\s*<li><a[^>]*href="journal\.html"/.test(notFoundSrc),
  "404.html's Journal nav link, when present, is root-absolute"
);
assert(
  notFoundSrc.indexOf('data-action="open-global-search"') !== -1 &&
    notFoundSrc.indexOf('id="notFoundPopularGrid"') !== -1 &&
    notFoundSrc.indexOf('<h2 class="sr-only">Site Navigation</h2>') === -1,
  "404.html exposes inline search trigger, Popular Picks grid, and drops redundant sr-only heading"
);
[
  "/shop.html#salves",
  "/shop.html#soaks",
  "/shop.html#body",
  "/shop.html#apparel",
  "/orders.html",
  "/faq.html",
  "/contact.html"
].forEach(function (href) {
  assert(
    notFoundSrc.indexOf('href="' + href + '"') !== -1,
    "404.html includes root-absolute recovery link " + href
  );
});

{
  const sampleCatalog = [
    {
      id: "sold-out-best",
      name: "Sold Out Best",
      category: "salves",
      price: 18,
      bestseller: true,
      inStock: false,
      stock: 0,
      image: "assets/img/frankincense-salve.jpg",
      blurb: "Sold out."
    },
    {
      id: "soon-feat",
      name: "Coming Soon Feat",
      category: "soaks",
      price: 12,
      featured: true,
      comingSoon: true,
      image: "assets/img/backroad-soak.jpg",
      blurb: "Coming soon."
    },
    {
      id: "feat-one",
      name: "Featured One",
      category: "soaks",
      price: 10,
      featured: true,
      inStock: true,
      stock: 10,
      image: "assets/img/backroad-soak.jpg",
      blurb: "Featured soak."
    },
    {
      id: "best-one",
      name: "Best One",
      category: "salves",
      price: 20,
      bestseller: true,
      featured: true,
      inStock: true,
      stock: 5,
      image: "assets/img/frankincense-salve.jpg",
      blurb: "Top salve."
    },
    {
      id: "best-two",
      name: "Best Two",
      category: "salves",
      price: 8,
      bestseller: true,
      inStock: true,
      stock: 9,
      image: "assets/img/miracle-balm.jpg",
      blurb: "Second best."
    },
    {
      id: "feat-two",
      name: "Featured Two",
      category: "body",
      price: 16,
      featured: true,
      inStock: true,
      stock: 4,
      image: "assets/img/beard-salve.jpg",
      blurb: "Second featured."
    }
  ];
  const picked = main.pickNotFoundPopular(sampleCatalog, 3);
  eq(
    picked.map(function (p) {
      return p.id;
    }),
    ["best-one", "best-two", "feat-one"],
    "pickNotFoundPopular orders in-stock bestsellers first, then featured, capped at 3"
  );

  const popularGridEl = { innerHTML: "", querySelector: () => null, querySelectorAll: () => [] };
  const popularSectionEl = { hidden: false };
  const renderedCount = main.renderNotFoundPopular(popularGridEl, popularSectionEl, {
    products: sampleCatalog
  });
  eq(renderedCount, 3, "renderNotFoundPopular renders 3 popular cards");
  eq(popularSectionEl.hidden, false, "renderNotFoundPopular keeps Popular Picks visible");
  assert(
    popularGridEl.innerHTML.indexOf('href="/products/best-one.html"') !== -1 &&
      popularGridEl.innerHTML.indexOf('href="products/') === -1,
    "renderNotFoundPopular emits root-absolute /products/<id>.html links"
  );

  eq(
    main.renderNotFoundPopular(popularGridEl, popularSectionEl, null),
    0,
    "renderNotFoundPopular returns 0 when catalog data is missing"
  );
  eq(popularSectionEl.hidden, true, "renderNotFoundPopular hides section when catalog is missing");
  eq(popularGridEl.innerHTML, "", "renderNotFoundPopular clears grid when catalog is missing");

  popularSectionEl.hidden = false;
  eq(
    main.renderNotFoundPopular(popularGridEl, popularSectionEl, {
      products: [sampleCatalog[0], sampleCatalog[1]]
    }),
    0,
    "renderNotFoundPopular returns 0 when no products are in stock"
  );
  eq(popularSectionEl.hidden, true, "renderNotFoundPopular hides section when nothing is in stock");
}

const mainSrc = fs404.readFileSync(path404.join(repoRoot, "assets/js/main.js"), "utf8");
assert(
  mainSrc.indexOf('s.src = "/assets/js/translator.js?v=2.0";') !== -1,
  "main.js loads translator.js from a root-absolute path (C-5)"
);
assert(
  mainSrc.indexOf('sEn.src = "/assets/js/locales/en.js?v=2.0";') !== -1,
  "main.js loads locales/en.js from a root-absolute path"
);
assert(
  mainSrc.indexOf('"/assets/js/locales-data.js?v=2.0"') === -1,
  "main.js does not eagerly inject locales-data.js (deferred to translator.js)"
);

/* ---------- site.webmanifest identity ---------- */
const manifest = JSON.parse(fs404.readFileSync(path404.join(repoRoot, "site.webmanifest"), "utf8"));
eq(manifest.start_url, "/", "site.webmanifest start_url is root-absolute");
eq(manifest.scope, "/", "site.webmanifest declares a scope");
assert(
  typeof manifest.id === "string" && manifest.id.length > 0,
  "site.webmanifest declares a stable id"
);

/* ---------- Escaping, CSP and analytics hardening ---------- */

/* safeImageSrc: the src= counterpart of safeUrl. Catalogue and UGC images are
   written document-relative in the CMS JSON, so that shape is allowed; a
   scheme of any kind is not. */
eq(
  main.safeImageSrc("assets/img/shea-butter.jpg"),
  "assets/img/shea-butter.jpg",
  "safeImageSrc allows a document-relative asset path"
);
eq(
  main.safeImageSrc("/assets/img/x.png"),
  "/assets/img/x.png",
  "safeImageSrc allows a root-relative path"
);
eq(
  main.safeImageSrc("https://cdn.example.com/x.png"),
  "https://cdn.example.com/x.png",
  "safeImageSrc allows an absolute https image"
);
eq(main.safeImageSrc("javascript:alert(1)"), "", "safeImageSrc rejects javascript:");
eq(main.safeImageSrc("data:text/html,<script>"), "", "safeImageSrc rejects data:");
eq(main.safeImageSrc('x" onerror="alert(1)'), "", "safeImageSrc rejects an attribute breakout");
eq(main.safeImageSrc(null), "", "safeImageSrc handles null");

/* Regression guards on the sinks themselves. Each of these is a one-line
   omission that reads as harmless in review, so assert the call is present at
   the sink rather than only testing the helper in isolation. */
const mainJsSource = fs404.readFileSync(path404.join(repoRoot, "assets/js/main.js"), "utf8");
const orderStatusJsSource = fs404.readFileSync(
  path404.join(repoRoot, "assets/js/order-status.js"),
  "utf8"
);

const productCardGridJsSource = fs404.readFileSync(
  path404.join(repoRoot, "assets/js/product-card-grid.js"),
  "utf8"
);
assert(
  productCardGridJsSource.indexOf("(TAG_LABELS[t] || attrEsc(t))") !== -1,
  "an unknown product tag is escaped before it reaches the card (product-card-grid.js tagPillsHTML)"
);
const ugcFeedJsSource = fs404.readFileSync(path404.join(repoRoot, "assets/js/ugc-feed.js"), "utf8");
const productCardHelpersJsSource = fs404.readFileSync(
  path404.join(repoRoot, "assets/js/product-card-helpers.js"),
  "utf8"
);
assert(
  ugcFeedJsSource.indexOf("safeImageSrc(post.image)") !== -1 &&
    productCardHelpersJsSource.indexOf("attrEsc(rootAbsImage(imagePath))") !== -1,
  "the UGC feed image src goes through safeImageSrc and pictureHTML escapes it"
);
/* rootAbsLink() sanitises through safeLinkUrl() and then makes the path
   root-absolute, because the modal also renders on /products/<id>.html where
   "products/x.html" would otherwise resolve to /products/products/x.html. */
assert(
  /function rootAbsLink\(url\) \{\s*var s = safeLinkUrl\(url\);/.test(mainJsSource),
  "rootAbsLink sanitises through safeLinkUrl before making the path root-absolute"
);
const globalSearchSource = require("fs").readFileSync(
  require("path").join(__dirname, "..", "assets", "js", "global-search.js"),
  "utf8"
);
["prod", "art", "ev", "f"].forEach((v) => {
  assert(
    globalSearchSource.indexOf("attrEsc(rootAbsLink(" + v + ".url))") !== -1,
    `search result URLs for ${v} go through rootAbsLink (and so safeLinkUrl)`
  );
  assert(
    globalSearchSource.indexOf("attrEsc(" + v + ".url)") === -1,
    `no unchecked ${v}.url is left in a search result href`
  );
});
assert(
  globalSearchSource.indexOf("window.location.href = activeItemMeta.url") === -1 &&
    globalSearchSource.indexOf(
      "var target = activeItemMeta ? safeLinkUrl(rootAbsLink(activeItemMeta.url))"
    ) !== -1,
  "the search modal's navigation sink runs the URL through safeLinkUrl"
);

/* CSP: the service-worker update toast's buttons were inline onclick handlers,
   which the site's CSP blocks -- so neither button did anything. */
assert(
  mainJsSource.indexOf("onclick=") === -1,
  "main.js emits no inline onclick handler anywhere (the CSP blocks them)"
);
assert(
  mainJsSource.indexOf('updateBtn.addEventListener("click"') !== -1 &&
    mainJsSource.indexOf('dismissBtn.addEventListener("click"') !== -1,
  "the service-worker update toast wires its buttons with addEventListener"
);

/* Analytics must never carry the raw search string. */
const shopFiltersJsSource = fs404.readFileSync(
  path404.join(repoRoot, "assets/js/shop-filters.js"),
  "utf8"
);
assert(
  mainJsSource.indexOf("props: { query: value.trim() }") === -1 &&
    shopFiltersJsSource.indexOf("props: { query: value.trim() }") === -1,
  "the Site Search event no longer sends the raw query"
);
assert(
  /window\.plausible\("Site Search", \{\s*props: \{\s*length: value\.trim\(\)\.length,\s*hasResults:/.test(
    shopFiltersJsSource
  ),
  "the Site Search event sends only {length, hasResults}"
);

/* Recently viewed: every id becomes a products/<id>.html href, and the list
   comes out of localStorage. */
mockLocalStorage.clear();
main._resetState();
mockLocalStorage.setItem(
  "yl-recently-viewed",
  JSON.stringify([
    { id: "frankincense-salve", name: "Frankincense Salve", price: 19.99, image: "a.jpg" },
    {
      id: '../evil.html?x="><img src=x onerror=alert(1)>',
      name: "Injected",
      price: 1,
      image: "b.jpg"
    },
    { id: "backroad-soak", name: "Backroad Soak", price: 18, image: "c.jpg" },
    { id: "Frank_Salve", name: "Wrong Case", price: 5, image: "d.jpg" }
  ])
);
recentlyViewedTrackEl.innerHTML = "";
main.renderRecentlyViewedCarousel();
assert(
  recentlyViewedTrackEl.innerHTML.indexOf("evil.html") === -1,
  "a recently-viewed id that is not a plain slug never reaches an href"
);
assert(
  recentlyViewedTrackEl.innerHTML.indexOf("Frank_Salve") === -1,
  "a recently-viewed id outside /^[a-z0-9-]+$/ is dropped"
);
assert(
  recentlyViewedTrackEl.innerHTML.indexOf('href="products/frankincense-salve.html"') !== -1,
  "well-formed recently-viewed ids still render their links"
);
mockLocalStorage.clear();
main._resetState();

/* ---------- Volume-tier badge parity with cart.js / workers/checkout.js ----------
   The badge decides on its own whether "2+ for $14.99 ea" appears on a card,
   and it used to decide with looser rules than the cart and the Worker (which
   agree byte for byte). This block runs the same product through both
   implementations and asserts they never disagree. */
const cartEngine = require("../assets/js/cart.js");
const volumeRule = {
  id: "salves-2oz",
  name: "2oz Salve Multi-Buy",
  category: "salves",
  qualifyingVariant: "2oz",
  minQuantity: 2,
  unitPrice: 14.99,
  label: "2+ for $14.99 each",
  enabled: true
};

const savedProducts = mockWindow.YL_PRODUCTS;

function withCatalog(products, fn) {
  mockWindow.YL_PRODUCTS = { products: products, volumePricing: [volumeRule] };
  main._resetState();
  try {
    return fn();
  } finally {
    mockWindow.YL_PRODUCTS = savedProducts;
    main._resetState();
  }
}

const frankincense = {
  id: "frankincense-salve",
  name: "Y'all Heal Now Miracle Frankincense Salve",
  category: "salves",
  price: 19.99,
  blurb: "Small-batch frankincense salve.",
  variants: { options: [{ label: "2oz" }, { label: "1oz", priceDelta: -6 }] }
};
const sleepSalve = {
  id: "sleep-salve",
  name: "Hush Y'all Magnesium Arnica Sleep Salve",
  category: "salves",
  price: 19.99,
  blurb: "Magnesium and arnica for bedtime."
};
const miracleBalm = {
  id: "miracle-balm",
  name: "Y'allternative Miracle Balm",
  category: "salves",
  price: 8.0,
  blurb: "All-purpose balm."
};
// A hypothetical future variantless salve whose copy names the size, and one
// priced at or under the tier. Both are the cases the badge got wrong.
const textMatchSalve = {
  id: "cedar-salve",
  name: "Cedar Woods Salve 2oz",
  category: "salves",
  price: 19.99,
  blurb: "Poured into a 2oz tin."
};
const cheapSalve = {
  id: "budget-salve",
  name: "Budget Salve 2oz",
  category: "salves",
  price: 13.99,
  blurb: "Poured into a 2oz tin."
};
const bodyProduct = {
  id: "shea-butter",
  name: "Lavender Shea Body Butter",
  category: "body",
  price: 16.0,
  blurb: "Whipped shea."
};

withCatalog(
  [frankincense, sleepSalve, miracleBalm, textMatchSalve, cheapSalve, bodyProduct],
  () => {
    assert(
      typeof main.getMatchingVolumeRule === "function",
      "getMatchingVolumeRule is exported for the parity check"
    );
    assert(
      typeof cartEngine.itemMatchesRule === "function",
      "cart.js exports itemMatchesRule to compare against"
    );

    /* Product-level: does any variant of this product qualify? */
    assert(
      !!main.getMatchingVolumeRule(frankincense),
      "frankincense-salve is badged (a 2oz option exists and $14.99 < $19.99)"
    );
    assert(
      !!main.getMatchingVolumeRule(sleepSalve),
      "sleep-salve is badged (cart.js includes it explicitly)"
    );
    assert(
      main.getMatchingVolumeRule(miracleBalm) === null,
      "miracle-balm is never badged (cart.js excludes it explicitly)"
    );
    assert(
      !!main.getMatchingVolumeRule(textMatchSalve),
      "a variantless salve whose copy names the size is badged, matching cart.js's text match"
    );
    assert(
      main.getMatchingVolumeRule(cheapSalve) === null,
      "a salve priced at or under the tier is not badged -- the tier is not a discount"
    );
    assert(
      main.getMatchingVolumeRule(bodyProduct) === null,
      "a product outside the rule's category is never badged"
    );

    /* Selected-variant level: the cart counts an item by its own variantLabel,
       so the badge must disappear when the shopper picks a non-qualifying one. */
    assert(
      !!main.getMatchingVolumeRule(frankincense, "2oz"),
      "the badge stays on the 2oz selection"
    );
    assert(
      main.getMatchingVolumeRule(frankincense, "1oz") === null,
      "the badge is hidden on the 1oz selection"
    );
    assert(
      !!main.getMatchingVolumeRule(frankincense, " 2 OZ "),
      "variant matching normalises whitespace and case, as cart.js does"
    );

    /* Parity: the two implementations must agree on every case above. */
    [
      [frankincense, "2oz"],
      [frankincense, "1oz"],
      [sleepSalve, null],
      [miracleBalm, null],
      [miracleBalm, "2oz"],
      [textMatchSalve, null],
      [cheapSalve, null],
      [bodyProduct, null]
    ].forEach(([product, label]) => {
      const badged = !!main.getMatchingVolumeRule(product, label === null ? undefined : label);
      const cartItem = { id: product.id, category: product.category, qty: 1 };
      if (label) cartItem.variantLabel = label;
      let cartQualifies = cartEngine.itemMatchesRule(cartItem, volumeRule);
      // The cart has no notion of "this tier is not cheaper than the item";
      // the Worker applies min(base, unitPrice) instead. The badge must not
      // advertise a tier in that case, so treat it as a non-match here too.
      if (product.price <= volumeRule.unitPrice) cartQualifies = false;
      eq(
        badged,
        cartQualifies,
        `badge and cart agree on ${product.id}${label ? " @" + label : ""}`
      );
    });
  }
);

/* ---------- CMS feature switches are honoured ---------- */
const savedContent = mockWindow.YL_CONTENT;
mockWindow.YL_CONTENT = undefined;
["enableOrderStatusLookup", "enableCountdownTicker", "enableApothecaryQuiz"].forEach((flag) => {
  eq(main.siteFlagEnabled(flag), true, `${flag} defaults to on when content.json is absent`);
});
mockWindow.YL_CONTENT = {
  site: {
    enableOrderStatusLookup: false,
    enableCountdownTicker: false,
    enableApothecaryQuiz: false
  }
};
["enableOrderStatusLookup", "enableCountdownTicker", "enableApothecaryQuiz"].forEach((flag) => {
  eq(main.siteFlagEnabled(flag), false, `${flag} is read from window.YL_CONTENT.site`);
});
mockWindow.YL_CONTENT = savedContent;
const shopQuizBootstrapJsSource = fs404.readFileSync(
  path404.join(repoRoot, "assets/js/shop-quiz-bootstrap.js"),
  "utf8"
);
["enableOrderStatusLookup", "enableCountdownTicker", "enableApothecaryQuiz"].forEach((flag) => {
  assert(
    (mainJsSource + "\n" + orderStatusJsSource + "\n" + shopQuizBootstrapJsSource).indexOf(
      'siteFlagEnabled("' + flag + '")'
    ) !== -1,
    `main.js / order-status.js / shop-quiz-bootstrap.js actually reads ${flag}`
  );
});
const contentJson = JSON.parse(
  fs404.readFileSync(path404.join(repoRoot, "assets/data/content.json"), "utf8")
);
["enableOrderStatusLookup", "enableCountdownTicker", "enableApothecaryQuiz"].forEach((flag) => {
  assert(
    Object.hasOwn(contentJson.site, flag),
    `content.json still declares ${flag}, so main.js has something to read`
  );
});

/* ---------- H-14: the privacy policy has to describe the site that exists ----------
   It claimed no form but the newsletter collected contact information (five
   others do), and stated as fact that Umami analytics runs (the website id is
   still a placeholder). It named none of the processors actually handling
   customer data. These assertions are derived from the code and config, not
   from a copy of the prose, so a new form or a new third party breaks them. */
const privacySrc = fs404.readFileSync(path404.join(repoRoot, "privacy.html"), "utf8");

/* Every processor the site actually talks to has to be named on the page. */
["Stripe", "Cloudflare", "Kit", "Resend", "Tawk.to", "Umami", "Etsy"].forEach((processor) => {
  assert(
    privacySrc.indexOf(processor) !== -1,
    `privacy.html names ${processor}, which handles data for this site`
  );
});
assert(
  privacySrc.indexOf("Formspree") === -1 && privacySrc.indexOf("formspree.io") === -1,
  "privacy.html no longer claims Formspree handles contact or review forms"
);

/* Fonts are self-hosted since the 2026-09-02 performance pass, so the page
   must not tell shoppers that Google Fonts sees their requests. */
assert(
  privacySrc.indexOf("Google Fonts") === -1 && privacySrc.indexOf("fonts.googleapis") === -1,
  "privacy.html no longer claims fonts are loaded from Google"
);
assert(
  /served from our own domain/.test(privacySrc),
  "privacy.html says the typefaces are served from the site's own domain"
);

/* Translations are self-hosted and cookieless, so the page must not claim
   Google Translate processes visitor data or sets cookies. */
assert(
  privacySrc.indexOf("Google Translate") === -1 && privacySrc.indexOf("translate.google") === -1,
  "privacy.html no longer names Google Translate as a third-party processor"
);
assert(
  /Translations are self-hosted and run locally in your browser with zero cookies/.test(privacySrc),
  "privacy.html explains that translations are self-hosted and cookieless"
);
assert(
  /localStorage\['yl-lang'\]/.test(privacySrc),
  "privacy.html mentions localStorage['yl-lang'] for saving language preferences"
);

/* Every form that collects something has to be described. */
[
  ["Contact form", /Contact form/],
  ["review", /Review form/],
  ["restock alert", /Restock &amp; launch alerts/],
  ["order lookup", /Order lookup/],
  ["gift card balance", /Gift card balance check/],
  ["gift card recipient", /Gift card recipient details/],
  ["newsletter", /Newsletter signup/],
  ["live chat", /Live chat/]
].forEach(([label, pattern]) => {
  assert(pattern.test(privacySrc), `privacy.html describes the ${label} form`);
});

/* The false claim that nothing else collects contact information is gone. */
assert(
  privacySrc.indexOf("There's no other form on this site that collects contact info") === -1,
  "privacy.html no longer claims the newsletter is the only form that collects contact info"
);

/* Analytics is conditional, so the page must not state it as running. The
   website id is still a placeholder, so nothing loads today. */
const contentSrc = JSON.parse(
  fs404.readFileSync(path404.join(repoRoot, "assets/data/content.json"), "utf8")
);
const umamiConfigured =
  !!contentSrc.site.umamiWebsiteId && contentSrc.site.umamiWebsiteId.indexOf("YOUR_") !== 0;
if (!umamiConfigured) {
  assert(
    privacySrc.indexOf('We run <a href="https://umami.is/"') === -1,
    "privacy.html does not assert that Umami is running while its id is a placeholder"
  );
  assert(
    /analytics may be enabled/i.test(privacySrc),
    "privacy.html says analytics may be enabled rather than that it is"
  );
}
assert(
  /cookieless/i.test(privacySrc),
  "privacy.html describes Umami as cookieless if it is enabled"
);

/* Tawk.to is live on this page and sets its own cookies -- that has to be said. */
assert(
  privacySrc.indexOf("tawk.to") !== -1 && /Tawk\.to[\s\S]{0,400}cookies/i.test(privacySrc),
  "privacy.html says the live chat sets its own cookies"
);

/* Browser storage: the cart, wishlist, recently viewed and applied gift card. */
[/wishlist/i, /Your cart/i, /Recently viewed/i, /gift card code you've applied/i].forEach(
  (pattern) => {
    assert(pattern.test(privacySrc), `privacy.html lists ${pattern} among what is stored locally`);
  }
);
assert(
  privacySrc.indexOf("localStorage") !== -1,
  "privacy.html still names localStorage as where that lives"
);

/* Build markers must survive the rewrite, in both comment syntaxes. */
eq(
  (privacySrc.match(/<!--YL:/g) || []).length,
  (privacySrc.match(/<!--\/YL:/g) || []).length,
  "privacy.html HTML build markers stay paired"
);
eq(
  (privacySrc.match(/\/\*YL:/g) || []).length,
  (privacySrc.match(/\/\*\/YL:/g) || []).length,
  "privacy.html script build markers stay paired"
);

/* ---------- Scroll reveal: the paint guard must not be a coin flip ----------
   main.js is the eighth deferred script on these pages, so it starts within a
   few milliseconds either side of the first paint. The old guard asked only
   "has anything painted at all", so which side of that line it landed on
   decided whether the entrance animation played -- and scripts/reveal-check.js
   failed on index.html with "paint entries = 2" and "first .reveal was not
   armed" whenever the coin came up the wrong way. */
assert(typeof main.paintIsStale === "function", "paintIsStale is exported for testing");
eq(main.PAINT_PROTECTION_MS, 200, "the paint-protection budget is 200ms");

eq(
  main.paintIsStale(300, 304),
  false,
  "a paint four milliseconds old is not stale -- nobody has read anything yet"
);
eq(
  main.paintIsStale(300, 300 + main.PAINT_PROTECTION_MS),
  false,
  "a paint exactly at the budget is still inside it"
);
eq(
  main.paintIsStale(300, 300 + main.PAINT_PROTECTION_MS + 1),
  true,
  "a paint past the budget is stale, and what it put on screen is left alone"
);
eq(
  main.paintIsStale(200, 1800),
  true,
  "the slow load -- a script arriving 1.6s after the paint -- still protects"
);

/* The paint buffer is filled asynchronously, so an empty one is not proof of a
   blank page. It is only trusted while the page is young. */
eq(main.paintIsStale(null, 120), false, "no paint reported early on means nothing has painted");
eq(
  main.paintIsStale(null, main.ASSUME_PAINTED_AFTER_MS + 1),
  true,
  "an empty paint buffer a second into the page is not believed"
);
eq(main.paintIsStale(undefined, 50), false, "an absent timestamp early on is not stale");

/* Unusable inputs must fail safe -- toward leaving visible content alone. */
eq(main.paintIsStale(NaN, 500), true, "an unusable paint timestamp is treated as stale");
eq(main.paintIsStale(Infinity, 500), true, "an infinite paint timestamp is treated as stale");
eq(main.paintIsStale(100, NaN), true, "an unusable clock is treated as stale");

assert(
  mainJsSource.indexOf('return performance.getEntriesByType("paint").length > 0;') === -1,
  "hasPainted is no longer a bare 'did anything paint' check"
);
assert(
  mainJsSource.indexOf("return paintIsStale(firstPaintTime, performance.now());") !== -1,
  "hasPainted decides on how old the paint is"
);

/* ---------- H-6: the order status page reports, it does not invent ----------
   The page used to answer any plausible-looking string with "Order Confirmed",
   a four-step timeline, a hardcoded two-item order, a printable packing slip
   and a Reorder button that pushed those invented items into the real cart --
   with no request made anywhere. It now asks a real endpoint and reports what
   comes back; when it cannot, it hands over to a person. These assertions hold
   both halves of that: the fabrication stays gone, and the lookup stays real.

   The branch-by-branch behaviour lives in scripts/order-status-engine.test.js;
   what is asserted here is the shape of the module itself. */
assert(
  orderStatusJsSource.indexOf('var ORDER_STATUS_ENDPOINT = "/api/order-status"') !== -1,
  "order-status.js posts the lookup to the Worker route, same-origin via the /api/* proxy"
);
["sampleOrderItems", "slipItemsTableBody", "slipGiftMessageText", "reorderPastOrderBtn"].forEach(
  (needle) => {
    assert(
      mainJsSource.indexOf(needle) === -1,
      `main.js no longer references the fabricated ${needle}`
    );
  }
);

/* Every string in the Worker's answer -- Stripe line item names, a
   merchant-typed tracking URL -- reaches the page as text, never as markup. */
assert(
  typeof main.renderOrderStatusResult === "function",
  "renderOrderStatusResult is exported so its source can be gated"
);
assert(
  /innerHTML|insertAdjacentHTML|outerHTML|document\.write/.test(
    main.renderOrderStatusResult.toString()
  ) === false,
  "renderOrderStatusResult writes no server string through a markup sink"
);

/* Both fields are required before a request is spent, and the reference is
   Stripe's own shape rather than anything that merely looks like an id. */
eq(
  main.validateOrderLookup("cs_live_abc123", "").ok,
  false,
  "a reference without an email is refused (the email is the other half of the credential)"
);
eq(
  main.validateOrderLookup("", "savanna@example.com").ok,
  false,
  "an email without a reference is refused"
);
eq(
  main.validateOrderLookup("YL-2026-0842", "savanna@example.com").ok,
  false,
  "the invented YL-#### reference format is no longer accepted"
);
eq(
  main.validateOrderLookup("cs_live_abc123", "savanna@example.com").ok,
  true,
  "a Stripe session id plus an email is accepted"
);

/* The one place the site is still allowed to speak without a 200 behind it. */
const handoffHtml = main.orderStatusFallbackHTML("cs_live_abc123");
assert(
  handoffHtml.indexOf("order-lookup-unavailable") !== -1,
  "the hand-off is still the answer when the lookup cannot speak"
);
assert(
  handoffHtml.indexOf("mailto:orders@yallternativeliving.com") !== -1,
  "the hand-off offers a real person to write to"
);
["Order Confirmed", "In the Workshop", "Quality Sealed", "timeline-step", "Reorder"].forEach(
  (needle) => {
    assert(
      handoffHtml.indexOf(needle) === -1,
      `the hand-off asserts nothing about an order it never fetched: ${needle}`
    );
  }
);

/* ---------- Milestone 2: Dynamic Merchandising & Scoring Engine ---------- */

/* 1. Announcement Bar */
console.log("\n--- Milestone 2: Announcement Bar Tests ---");
assert(typeof main.announcementBar === "function", "main.js exports announcementBar function");

// Test custom message and accent classes
const origContent = mockWindow.YL_CONTENT;
const origProducts = mockWindow.YL_PRODUCTS;

mockWindow.YL_CONTENT = {
  site: {
    announcement: {
      enabled: true,
      text: "Special Spring Drop ✦ Limited Quantities",
      link: "shop.html",
      accent: "moss"
    }
  }
};
mockDocument.body.children.length = 0;
main.announcementBar();
let renderedBar = mockDocument.body.children[0];
assert(renderedBar != null, "announcementBar renders bar into document body");
assert(
  renderedBar && renderedBar.classList.contains("announcement-accent-moss"),
  "announcementBar applies accent-moss class"
);
assert(
  renderedBar && renderedBar.innerHTML.includes("Special Spring Drop ✦ Limited Quantities"),
  "announcementBar renders custom text"
);
assert(
  renderedBar && renderedBar.innerHTML.includes('href="/shop.html"'),
  "announcementBar wraps link when provided"
);

// Test disabled announcement
mockWindow.YL_CONTENT = {
  site: {
    announcement: {
      enabled: false,
      text: "Hidden Banner"
    }
  }
};
mockDocument.body.children.length = 0;
main.announcementBar();
eq(mockDocument.body.children.length, 0, "announcementBar renders nothing when enabled is false");

// Test free shipping threshold fallback
mockWindow.YL_CONTENT = { site: { announcement: { enabled: true, text: "" } } };
mockWindow.YL_PRODUCTS = { shop: { freeShippingThreshold: 40 } };
mockDocument.body.children.length = 0;
main.announcementBar();
renderedBar = mockDocument.body.children[0];
assert(renderedBar != null, "announcementBar renders fallback free shipping message");
assert(
  renderedBar && renderedBar.textContent.includes("$40"),
  "announcementBar fallback includes threshold amount"
);

// Test seasonalNotice showInHeader support
mockWindow.YL_CONTENT = {
  site: {
    announcement: { enabled: false },
    seasonalNotice: {
      enabled: true,
      showInHeader: true,
      text: "🌿 Autumn Foraging Hiatus",
      link: "events.html"
    }
  }
};
mockDocument.body.children.length = 0;
main.announcementBar();
renderedBar = mockDocument.body.children[0];
assert(renderedBar != null, "announcementBar renders when seasonalNotice.showInHeader is enabled");
assert(
  renderedBar &&
    (renderedBar.textContent.includes("Autumn Foraging Hiatus") ||
      renderedBar.innerHTML.includes("Autumn Foraging Hiatus")),
  "announcementBar contains seasonalNotice text"
);
assert(
  renderedBar && renderedBar.classList.contains("announcement-seasonal"),
  "announcementBar carries announcement-seasonal class"
);

// Test seasonalNotice showInHeader disabled
mockWindow.YL_CONTENT = {
  site: {
    announcement: { enabled: false },
    seasonalNotice: {
      enabled: true,
      showInHeader: false,
      text: "🌿 Autumn Foraging Hiatus"
    }
  }
};
mockDocument.body.children.length = 0;
main.announcementBar();
eq(
  mockDocument.body.children.length,
  0,
  "announcementBar renders nothing when showInHeader is false"
);

// Fold-into-#yl-countdown-ticker branch: the CMS links must pass the same
// scheme filter as the create-a-bar branch. A javascript: link renders its
// segment as plain text; an ordinary path still gets an anchor.
const tickerEl = createEl("div");
tickerEl.id = "yl-countdown-ticker";
elementsById.set("yl-countdown-ticker", tickerEl);
mockWindow.YL_CONTENT = {
  site: {
    announcement: {
      enabled: true,
      text: "Folded Announcement",
      link: "javascript:alert(1)"
    },
    seasonalNotice: {
      enabled: true,
      showInHeader: true,
      text: "Folded Seasonal Notice",
      link: "javascript:alert(1)"
    }
  }
};
mockDocument.body.children.length = 0;
main.announcementBar();
eq(
  mockDocument.body.children.length,
  0,
  "announcementBar folds into the existing ticker instead of creating a second bar"
);
assert(
  tickerEl.innerHTML.includes("Folded Announcement") &&
    tickerEl.innerHTML.includes("Folded Seasonal Notice"),
  "announcementBar (folded) still renders both segment texts"
);
assert(
  !tickerEl.innerHTML.includes("javascript:") && !tickerEl.innerHTML.includes("<a "),
  "announcementBar (folded) renders a javascript: announcement/seasonal link as plain text"
);
assert(
  tickerEl.children.every((seg) => seg.children.every((c) => c.tagName !== "A")),
  "announcementBar (folded) appends no <a> for an unsafe link"
);

const tickerEl2 = createEl("div");
tickerEl2.id = "yl-countdown-ticker";
elementsById.set("yl-countdown-ticker", tickerEl2);
mockWindow.YL_CONTENT = {
  site: {
    announcement: { enabled: true, text: "Folded Announcement", link: "/shop.html" },
    seasonalNotice: {
      enabled: true,
      showInHeader: true,
      text: "Folded Seasonal Notice",
      link: "/events.html"
    }
  }
};
mockDocument.body.children.length = 0;
main.announcementBar();
assert(
  tickerEl2.innerHTML.includes('<a href="/shop.html">Folded Announcement</a>'),
  "announcementBar (folded) still wraps a safe announcement link in an anchor"
);
assert(
  tickerEl2.innerHTML.includes('<a href="/events.html">Folded Seasonal Notice</a>'),
  "announcementBar (folded) still wraps a safe seasonal link in an anchor"
);
elementsById.delete("yl-countdown-ticker");

// The create-a-bar branch refuses the same links (it used to fall back to the
// raw value when the filter returned "").
mockWindow.YL_CONTENT = {
  site: {
    announcement: { enabled: true, text: "Unsafe Banner", link: "javascript:alert(1)" }
  }
};
mockDocument.body.children.length = 0;
main.announcementBar();
renderedBar = mockDocument.body.children[0];
assert(
  renderedBar &&
    renderedBar.textContent === "Unsafe Banner" &&
    !renderedBar.innerHTML.includes("javascript:"),
  "announcementBar (new bar) renders a javascript: link as plain text"
);

// Test welcomeOffer CTA in standalone announcement bar and folded into #yl-countdown-ticker
mockWindow.YL_CONTENT = {
  site: {
    announcement: {
      enabled: true,
      text: "Free shipping on orders of $40 or more",
      link: "shop.html"
    },
    welcomeOffer: { enabled: true, pillLabel: "Get 10% Off", announcementLabel: "Get 10% Off" }
  }
};
mockDocument.body.children.length = 0;
main.announcementBar();
renderedBar = mockDocument.body.children[0];
const welcomeWrap =
  renderedBar && renderedBar.children.find((c) => c.className === "announcement-welcome-wrap");
const welcomeBtn = welcomeWrap && welcomeWrap.children[0];
assert(
  welcomeBtn &&
    welcomeBtn.tagName === "BUTTON" &&
    welcomeBtn.getAttribute("data-welcome-trigger") === "announcement" &&
    welcomeBtn.textContent === "Get 10% Off",
  "announcementBar appends Get 10% Off button when welcomeOffer is enabled"
);

// Blank announcementLabel suppresses banner button even when welcomeOffer.enabled is true
mockWindow.YL_CONTENT = {
  site: {
    announcement: { enabled: true, text: "Free shipping on orders of $40 or more" },
    welcomeOffer: { enabled: true, pillLabel: "Get 10% Off", announcementLabel: "" }
  }
};
mockDocument.body.children.length = 0;
main.announcementBar();
renderedBar = mockDocument.body.children[0];
assert(
  renderedBar && !renderedBar.children.some((c) => c.className === "announcement-welcome-wrap"),
  "announcementBar omits welcome button when announcementLabel is blank"
);

// Folded into #yl-countdown-ticker includes .announcement-segment-welcome
const tickerEl3 = createEl("div");
tickerEl3.id = "yl-countdown-ticker";
elementsById.set("yl-countdown-ticker", tickerEl3);
mockWindow.YL_CONTENT = {
  site: {
    announcement: {
      enabled: true,
      text: "Free shipping on orders of $40 or more",
      link: "/shop.html"
    },
    welcomeOffer: { enabled: true, pillLabel: "Get 10% Off", announcementLabel: "Get 10% Off" }
  }
};
mockDocument.body.children.length = 0;
main.announcementBar();
const foldedWelcomeSeg = tickerEl3.children.find(
  (c) => typeof c.className === "string" && c.className.includes("announcement-segment-welcome")
);
const foldedWelcomeBtn =
  foldedWelcomeSeg && foldedWelcomeSeg.children.find((c) => c.tagName === "BUTTON");
assert(
  foldedWelcomeSeg &&
    foldedWelcomeBtn &&
    foldedWelcomeBtn.getAttribute("data-welcome-trigger") === "announcement" &&
    foldedWelcomeBtn.textContent === "Get 10% Off",
  "announcementBar (folded) appends welcome button segment inside #yl-countdown-ticker"
);
elementsById.delete("yl-countdown-ticker");

// Welcome pill path suppression, 30-day dismissal, and subscribed state
assert(
  main.isWelcomePillSuppressedPath("/welcome.html") &&
    main.isWelcomePillSuppressedPath("/thank-you.html") &&
    main.isWelcomePillSuppressedPath("/orders.html") &&
    main.isWelcomePillSuppressedPath("/admin/") &&
    !main.isWelcomePillSuppressedPath("/index.html") &&
    !main.isWelcomePillSuppressedPath("/shop.html") &&
    !main.isWelcomePillSuppressedPath("/products/sleep-salve.html"),
  "isWelcomePillSuppressedPath suppresses welcome, thank-you, orders, and admin paths only"
);
mockWindow.localStorage.removeItem("yl_welcome_pill_dismissed_at");
mockWindow.localStorage.removeItem("yl_newsletter_subscribed");
mockWindow.YL_CONTENT = {
  site: {
    welcomeOffer: { enabled: true, pillLabel: "Get 10% Off", announcementLabel: "Get 10% Off" }
  }
};
mockDocument.body.children.length = 0;
const renderedPill = main.initWelcomeOfferPill();
const pillTrigger = renderedPill && renderedPill.children[0];
const pillDismiss = renderedPill && renderedPill.children[1];
assert(
  renderedPill &&
    renderedPill.id === "yl-welcome-pill" &&
    pillTrigger &&
    pillTrigger.getAttribute("data-welcome-trigger") === "pill" &&
    pillTrigger.textContent === "Get 10% Off" &&
    pillDismiss &&
    pillDismiss.getAttribute("aria-label") === "Dismiss 10% off teaser",
  "initWelcomeOfferPill renders bottom-left teaser pill with trigger and dismiss button"
);
const welcomePillFactory = require("../assets/js/welcome-pill.js");
let welcomePillCssArg = null;
const welcomePillResilient = welcomePillFactory({
  byId: () => null,
  dismissWelcomePill: () => {},
  isNewsletterSubscribed: () => false,
  isWelcomePillDismissed: () => false,
  isWelcomePillSuppressedPath: () => false,
  lazyLoadFail: () => {},
  loadLazyModule: () => Promise.resolve(),
  loadLazyStylesheet: (name) => {
    welcomePillCssArg = name;
    return Promise.reject(new Error("simulated offline css failure"));
  },
  submitNewsletterForm: () => {},
  trapDialogTabFocus: () => {}
});
const resilientPill = welcomePillResilient.initWelcomeOfferPill();
assert(
  welcomePillCssArg === "welcome-pill" && resilientPill && resilientPill.id === "yl-welcome-pill",
  "initWelcomeOfferPill calls loadLazyStylesheet('welcome-pill') and tolerates CSS fetch rejection"
);
const mainSourceText = require("fs").readFileSync(
  require("path").join(__dirname, "..", "assets", "js", "main.js"),
  "utf8"
);
assert(
  mainSourceText.includes('loadLazyStylesheet("sw-toast")') &&
    mainSourceText.includes('loadLazyStylesheet("welcome-pill")'),
  "main.js lazy-loads sw-toast and welcome-pill stylesheets before revealing widgets"
);
main.dismissWelcomePill();
assert(
  main.isWelcomePillDismissed() === true,
  "dismissWelcomePill persists dismissal within 30-day window"
);
assert(
  main.isWelcomePillDismissed(Date.now() + 31 * 24 * 60 * 60 * 1000) === false,
  "isWelcomePillDismissed expires after 30 days"
);
assert(
  main.initWelcomeOfferPill() === null,
  "initWelcomeOfferPill suppresses pill while dismissed"
);
mockWindow.localStorage.removeItem("yl_welcome_pill_dismissed_at");
main.markNewsletterSubscribed();
assert(
  main.isNewsletterSubscribed() === true && main.initWelcomeOfferPill() === null,
  "markNewsletterSubscribed persists subscribed flag and suppresses pill"
);
mockWindow.localStorage.removeItem("yl_newsletter_subscribed");

/* 2. Stock Badge Batch Date */
console.log("\n--- Milestone 2: Stock Badge Batch Date Tests ---");
const comingSoonWithBatch = {
  id: "test-preorder",
  name: "Pre-order Salve",
  comingSoon: true,
  estimatedBatchDate: "October 15, 2026"
};
const badgeWithBatchHtml = main.stockBadgeHTML(comingSoonWithBatch);
eq(
  main.cardFlagHTML(comingSoonWithBatch),
  '<span class="card-flag card-flag-soon">Coming Soon</span>',
  "cardFlagHTML renders Coming Soon as the photo flag"
);
eq(
  badgeWithBatchHtml,
  '<span class="stock-badge badge-batch-date">Batch: October 15, 2026</span>',
  "stockBadgeHTML renders badge-batch-date with estimatedBatchDate, and only that"
);

const comingSoonWithoutBatch = {
  id: "test-coming-soon",
  name: "Coming Soon Salve",
  comingSoon: true
};
const badgeWithoutBatchHtml = main.stockBadgeHTML(comingSoonWithoutBatch);
eq(
  main.cardFlagHTML(comingSoonWithoutBatch),
  '<span class="card-flag card-flag-soon">Coming Soon</span>',
  "cardFlagHTML renders Coming Soon when estimatedBatchDate is absent"
);
eq(
  badgeWithoutBatchHtml,
  "",
  "stockBadgeHTML renders nothing for a coming-soon product with no batch date"
);

/* 3. Modal Ritual Retired (photo lightbox stays focused on photos; on-page #pdpRitualSection owns bundles) */
console.log("\n--- Milestone 2: Retired Modal Ritual Checks ---");
assert(
  main.renderModalRitualHtml === undefined,
  "renderModalRitualHtml is retired from main.js exports"
);
assert(
  typeof main.initPdpRitualSection === "function",
  "initPdpRitualSection remains exported for on-page PDP ritual bundles"
);

// Restore original globals
mockWindow.YL_CONTENT = origContent;
mockWindow.YL_PRODUCTS = origProducts;

/* 4. Dynamic Apothecary Quiz Scoring */
console.log("\n--- Milestone 2: Apothecary Quiz Scoring Tests ---");
assert(
  typeof main.initApothecaryQuiz === "function",
  "main.js exports initApothecaryQuiz function"
);

// Setup mock DOM for apothecary quiz
const quizSection = createEl("section");
quizSection.id = "apothecary-quiz-section";
elementsById.set("apothecary-quiz-section", quizSection);

const quizModal = createEl("dialog");
quizModal.id = "apothecary-quiz-modal";
elementsById.set("apothecary-quiz-modal", quizModal);

const openBtn = createEl("button");
openBtn.id = "open-apothecary-quiz-btn";
elementsById.set("open-apothecary-quiz-btn", openBtn);

const closeBtn = createEl("button");
closeBtn.id = "close-apothecary-quiz-modal";
elementsById.set("close-apothecary-quiz-modal", closeBtn);

const resetBtn = createEl("button");
resetBtn.id = "start-apothecary-quiz-btn";
elementsById.set("start-apothecary-quiz-btn", resetBtn);

const resultsContainer = createEl("div");
resultsContainer.id = "quiz-results-container";
elementsById.set("quiz-results-container", resultsContainer);

const step1El = createEl("div");
step1El.id = "quiz-step-1";
step1El.classList.add("quiz-step");
elementsById.set("quiz-step-1", step1El);

const step2El = createEl("div");
step2El.id = "quiz-step-2";
step2El.classList.add("quiz-step");
elementsById.set("quiz-step-2", step2El);

const submitBtn = createEl("button");
submitBtn.id = "quiz-submit-btn";
elementsById.set("quiz-submit-btn", submitBtn);

// Mock quiz config in window.YL_CONTENT
mockWindow.YL_CONTENT = {
  site: {
    enableLoyaltyPoints: true,
    loyaltyBadgeEmoji: "✨",
    loyaltyPointsPerDollar: 1,
    loyaltyPointsName: "Alt-Points"
  },
  quiz: {
    questions: [
      {
        id: "mood",
        name: "quiz-mood",
        options: [
          {
            value: "calm",
            label: "Calm",
            scoreWeight: 10,
            recommendedProductIds: ["sleep-salve"]
          }
        ]
      }
    ]
  }
};

mockWindow.YL_PRODUCTS = {
  products: [
    {
      id: "sleep-salve",
      name: "Sweet Dreams Sleep Salve",
      price: 14,
      category: "salves",
      stock: 10,
      blurb: "Herbal sleep salve with lavender and cedar."
    },
    {
      id: "bath-tea",
      name: "Botanical Bath Tea",
      price: 12,
      category: "soaks",
      stock: 5,
      blurb: "Herbal bath tea soak."
    }
  ],
  bundles: []
};

// Mock radio selection in quizSection
const mockRadioInput = createEl("input");
mockRadioInput.checked = true;
mockRadioInput.value = "calm";
quizSection.querySelector = (sel) => {
  if (sel.includes('input[name="quiz-mood"]:checked')) return mockRadioInput;
  if (sel.includes('input[name="quiz-vibe"]:checked')) return { value: "gothic-calm" };
  if (sel.includes('input[name="quiz-need"]:checked')) return { value: "hydration" };
  if (sel.includes('input[name="quiz-intent"]:checked')) return { value: "treat-myself" };
  return null;
};
quizSection.querySelectorAll = (sel) => {
  if (sel === ".quiz-step") return [step1El, step2El];
  return [];
};

// Initialize quiz
main.initApothecaryQuiz();

// Simulate clicking the submit button
quizSection.dispatchEvent({
  type: "click",
  target: submitBtn
});

assert(resultsContainer.style.display === "block", "Submitting quiz displays results container");
assert(
  resultsContainer.innerHTML.includes("Sweet Dreams Sleep Salve"),
  "Quiz dynamically recommends highest scored product based on questions config"
);
assert(
  resultsContainer.innerHTML.includes("quiz-recommended-card"),
  "Quiz renders .quiz-recommended-card prescription card"
);
/* The result is a small product card, not a sentence with a price in it:
   name, price, photo, Add to Cart, a link to the full page. The button used
   to read "Add Recommendation to Cart ($14)" and the price appeared nowhere
   else (rendered audit 2026-12-11). */
{
  const html = resultsContainer.innerHTML;
  assert(
    /<p class="quiz-rec-price">\$14<\/p>/.test(html),
    "Quiz result shows the price on its own line"
  );
  assert(
    /<div class="quiz-rec-media"><img src="\/assets\/img\/logo\.png" alt=""/.test(html),
    "Quiz result shows a photo (decorative: the name is right beside it)"
  );
  const addBtn = (html.match(/<button[^>]*class="[^"]*quiz-rec-add[^"]*"[^>]*>[^<]*<\/button>/) || [
    ""
  ])[0];
  assert(addBtn !== "", "Quiz result has an Add to Cart button (absent = failure)");
  assert(
    /class="[^"]*\byl-add-item\b/.test(addBtn) &&
      addBtn.includes('data-item-id="sleep-salve"') &&
      addBtn.includes('data-item-price="14.00"') &&
      addBtn.includes('data-item-max-quantity="10"') &&
      />Add to Cart<\/button>$/.test(addBtn),
    "a one-option match adds straight to the cart through cart.js's .yl-add-item path",
    addBtn
  );
  assert(
    !addBtn.includes("data-item-custom1") && !html.includes("quiz-rec-variants"),
    "a product with no options gets no option picker and no variant on the button"
  );
  assert(
    /<a class="quiz-rec-details" href="\/products\/sleep-salve\.html"(?: data-i18n="quiz\.seeFullDetails")?>See full details<\/a>/.test(
      html
    ),
    "Quiz result links to the product's full page"
  );
  assert(
    !html.includes("quiz-runners"),
    "no runner-ups are offered when nothing else fits the answers (bath-tea scored 0)"
  );
  assert(!/style="/.test(html), "the result card carries no inline styles");
}
assert(
  resultsContainer.innerHTML.includes('Earn <span class="pts-val">14</span> Alt-Points'),
  "Quiz renders loyalty points badge"
);
eq(resetBtn.hidden, true, "on the result, Reset steps aside for Take Quiz Again");

/* Runner-ups: the next two down the same ranking, only if an answer pointed
   at them and they can be bought today. */
{
  mockWindow.YL_CONTENT.quiz.questions[0].options[0].recommendedProductIds = [
    "sleep-salve",
    "bath-tea",
    "moon-mist",
    "night-oil",
    "day-oil"
  ];
  const before = mockWindow.YL_PRODUCTS;
  mockWindow.YL_PRODUCTS = {
    products: before.products.concat([
      { id: "moon-mist", name: "Moon Mist", price: 9, category: "ritual", comingSoon: true },
      { id: "night-oil", name: "Night Oil", price: 11, category: "body", stock: 0 },
      { id: "day-oil", name: "Day Oil", price: 13, category: "body", stock: 3 }
    ]),
    bundles: []
  };
  resultsContainer.innerHTML = "";
  resultsContainer.style.display = "";
  quizSection.dispatchEvent({ type: "click", target: submitBtn });
  const html = resultsContainer.innerHTML;
  const runners = html.match(/<a class="quiz-runner" href="[^"]*"/g) || [];
  eq(
    runners.join(" "),
    '<a class="quiz-runner" href="/products/bath-tea.html" <a class="quiz-runner" href="/products/day-oil.html"',
    "runner-ups are the next two that fit, in ranking order"
  );
  assert(html.includes("Also a good fit"), "the runner-ups sit under their own heading");

  /* With only one other thing on the shelf, the list is one long. The
     ranking alone would hand over the Coming Soon mist and the sold-out oil
     next (they fit the answer just as well); the result must not. */
  mockWindow.YL_PRODUCTS = {
    products: mockWindow.YL_PRODUCTS.products.filter((p) => p.id !== "day-oil"),
    bundles: []
  };
  resultsContainer.innerHTML = "";
  resultsContainer.style.display = "";
  quizSection.dispatchEvent({ type: "click", target: submitBtn });
  const sparse = resultsContainer.innerHTML;
  eq(
    (sparse.match(/<a class="quiz-runner" href="[^"]*"/g) || []).join(" "),
    '<a class="quiz-runner" href="/products/bath-tea.html"',
    "a Coming Soon or sold-out product is never offered as a runner-up, even to fill the list"
  );
  assert(
    sparse.includes("Sweet Dreams Sleep Salve") &&
      !sparse.includes("Moon Mist") &&
      !sparse.includes("Night Oil"),
    "neither unavailable product is named anywhere on the result"
  );
  mockWindow.YL_PRODUCTS = before;
  mockWindow.YL_CONTENT.quiz.questions[0].options[0].recommendedProductIds = ["sleep-salve"];
}

/* A match with a size to choose: the pills are on the result, nothing is
   pre-picked, and the button is NOT an add button until one is. The quiz
   used to send these to the product page; before that it added the first
   size in the list without asking. */
{
  const before = mockWindow.YL_PRODUCTS;
  mockWindow.YL_PRODUCTS = {
    products: [
      {
        id: "sleep-salve",
        name: "Sweet Dreams Sleep Salve",
        price: 20,
        category: "salves",
        stock: 10,
        blurb: "Herbal sleep salve.",
        variants: {
          name: "Size",
          options: [
            { label: "4 oz", priceDelta: 6, soldOut: true },
            { label: "2 oz", priceDelta: 0 },
            { label: "1 oz", priceDelta: -6 }
          ]
        }
      }
    ],
    bundles: []
  };
  resultsContainer.innerHTML = "";
  resultsContainer.style.display = "";
  quizSection.dispatchEvent({ type: "click", target: submitBtn });
  const html = resultsContainer.innerHTML;
  const pills = html.match(/<input type="radio" name="quizRecVariant"[^>]*>/g) || [];
  eq(pills.length, 3, "a match with options renders one radio pill per option");
  assert(
    pills.length === 3 &&
      /value="4 oz" data-delta="6" disabled>$/.test(pills[0]) &&
      /value="2 oz" data-delta="0">$/.test(pills[1]) &&
      /value="1 oz" data-delta="-6">$/.test(pills[2]),
    "the sold-out option is disabled and no option is pre-checked",
    pills.join(" ")
  );
  assert(
    html.includes('<fieldset class="pdp-variant-group quiz-rec-variants"><legend>Size</legend>') &&
      html.includes("4 oz <small>sold out</small>") &&
      html.includes('1 oz <small class="pdp-variant-price">&middot; $14</small>'),
    "the picker is the product page's pill group: named, priced per option, sold out said in words"
  );
  const addBtn = (html.match(/<button[^>]*class="[^"]*quiz-rec-add[^"]*"[^>]*>/) || [""])[0];
  assert(addBtn !== "", "the variant result still has its Add to Cart button (absent = failure)");
  assert(
    !/\byl-add-item\b/.test(addBtn) && !addBtn.includes("data-item-custom1-value"),
    "until an option is picked the button is not an add button and names no option",
    addBtn
  );
  assert(
    addBtn.includes('data-item-price="20.00"') &&
      addBtn.includes('data-item-custom1-name="Size"') &&
      addBtn.includes('data-item-custom1-options="2 oz[+0.00]|1 oz[-6.00]"') &&
      addBtn.includes('aria-describedby="quizRecHint"'),
    "it carries the BASE price and the open options only: cart.js adds the chosen option's difference",
    addBtn
  );
  assert(
    html.includes('<p class="quiz-rec-hint" id="quizRecHint" role="status"></p>'),
    "an empty status line waits under the button for the pick-one-first message"
  );
  assert(
    /<p class="quiz-rec-price"><span data-i18n-tpl="tpl\.priceFrom"[^>]*>From \$14<\/span><\/p>/.test(
      html
    ),
    'the price reads "From $14" until a size is picked (the cheapest size still on sale)'
  );
  mockWindow.YL_PRODUCTS = before;
}

/* No answer, no match. Nothing ships pre-checked any more, so a scripted
   click on the (hidden) Find My Match button with a question unanswered goes
   back to that question instead of scoring its first option. */
{
  const realQuerySelector = quizSection.querySelector;
  quizSection.querySelector = (sel) =>
    sel.includes(":checked") ? null : realQuerySelector.call(quizSection, sel);
  resultsContainer.innerHTML = "";
  resultsContainer.style.display = "";
  step1El.style.display = "none";
  quizSection.dispatchEvent({ type: "click", target: submitBtn });
  assert(
    resultsContainer.style.display !== "block" && resultsContainer.innerHTML === "",
    "Find My Match renders nothing while a question is unanswered"
  );
  eq(step1El.style.display, "block", "and shows the first unanswered question instead");
  quizSection.querySelector = realQuerySelector;
}

/* Tap an answer to move on; choosing with the keyboard does not. A real tap
   or mouse click carries detail >= 1. The click an arrow key or Space fires
   on a radio, and the one a <label> forwards to its input, carry 0. */
{
  const step = (el) => ({ closest: (sel) => (sel === ".quiz-step" ? el : null) });
  const cardIn = (el) => ({ closest: (sel) => (sel === ".quiz-option-card" ? step(el) : null) });
  const realSetTimeout = global.setTimeout;
  const scheduled = [];
  global.setTimeout = (fn, ms) => {
    scheduled.push({ fn, ms });
    return scheduled.length;
  };
  /* The clock is the test's: a quiz screen ignores taps for a moment after
     it appears, and the block above has only just shown one. */
  const realNow = Date.now;
  let clock = realNow() + 60000;
  Date.now = () => clock;
  try {
    step1El.style.display = "block";
    step2El.style.display = "none";
    quizSection.dispatchEvent({ type: "click", detail: 0, target: cardIn(step1El) });
    eq(scheduled.length, 0, "a keyboard-chosen answer (click with detail 0) schedules no advance");

    quizSection.dispatchEvent({ type: "click", detail: 1, target: cardIn(step1El) });
    eq(scheduled.length, 1, "a tapped answer schedules the move to the next question");
    assert(
      scheduled.length === 1 && scheduled[0].ms > 0 && scheduled[0].ms <= 400,
      "after a pause short enough to feel immediate and long enough to show the choice"
    );
    eq(step2El.style.display, "none", "nothing moves before that pause is up");
    if (scheduled.length) scheduled[0].fn();
    eq(step2El.style.display, "block", "then question 2 is shown");
    eq(step1El.style.display, "none", "and question 1 is hidden");

    /* The double tap: the second tap lands on question 2 a moment after it
       appeared, under the same finger. It answered a question the shopper
       had never read. */
    clock += 80;
    quizSection.dispatchEvent({ type: "click", detail: 1, target: cardIn(step2El) });
    eq(scheduled.length, 1, "a tap 80ms after a question appears is not an answer to it");
    clock += 400;
    quizSection.dispatchEvent({ type: "click", detail: 1, target: cardIn(step2El) });
    eq(scheduled.length, 2, "a tap once the question has been on screen is");
  } finally {
    global.setTimeout = realSetTimeout;
    Date.now = realNow;
  }
  // Leave the fixture the way the suites below expect it.
  step1El.style.display = "";
  step2El.style.display = "";
}

// A question name from content.json is interpolated into a CSS attribute
// selector. A `"` in it used to throw a SyntaxError out of querySelector()
// on submit and silently disable the quiz. main.js escapes it with its own
// cssAttrEsc() -- never CSS.escape() -- so this mock and the browser run the
// very same escaping.
const quotedQuizSection = createEl("section");
quotedQuizSection.id = "apothecary-quiz-section";
elementsById.set("apothecary-quiz-section", quotedQuizSection);
const quotedSelectors = [];
quotedQuizSection.querySelector = (sel) => {
  quotedSelectors.push(sel);
  // Mirror the platform: an unescaped quote inside the quoted value is a
  // malformed selector and querySelector() throws.
  if (/name="[^"\\]*"[^\]]/.test(sel)) throw new SyntaxError("malformed selector: " + sel);
  if (sel.includes('input[name="quiz\\"mood"]:checked')) return mockRadioInput;
  return null;
};
quotedQuizSection.querySelectorAll = (sel) => (sel === ".quiz-step" ? [step1El, step2El] : []);
mockWindow.YL_CONTENT = {
  site: {},
  quiz: {
    questions: [
      {
        id: "mood",
        name: 'quiz"mood',
        options: [
          { value: "calm", label: "Calm", scoreWeight: 10, recommendedProductIds: ["sleep-salve"] }
        ]
      }
    ]
  }
};
resultsContainer.innerHTML = "";
resultsContainer.style.display = "";
main.initApothecaryQuiz();
let quotedQuizThrew = false;
try {
  quotedQuizSection.dispatchEvent({ type: "click", target: submitBtn });
} catch {
  quotedQuizThrew = true;
}
assert(!quotedQuizThrew, "Quiz submit does not throw when a question name contains a double quote");
assert(
  quotedSelectors.some((sel) => sel.includes('input[name="quiz\\"mood"]:checked')),
  "Quiz escapes the question name before building the :checked selector"
);
assert(
  resultsContainer.innerHTML.includes("Sweet Dreams Sleep Salve"),
  "Quiz still scores the checked answer through the escaped selector"
);

/* The escaper is for a QUOTED value, so it leaves literal every character
   that is harmless inside a CSS string -- a space, a leading digit -- where
   an IDENTIFIER escaper (CSS.escape) would write "\\31  oz\\ mood". That
   form would still match in a browser (escapes are decoded inside strings
   too), but this mock DOM compares selectors literally, so pinning the
   literal form keeps the test and the browser agreeing on the same text. */
const plainNameSection = createEl("section");
plainNameSection.id = "apothecary-quiz-section";
elementsById.set("apothecary-quiz-section", plainNameSection);
const plainNameSelectors = [];
plainNameSection.querySelector = (sel) => {
  plainNameSelectors.push(sel);
  if (sel.includes('input[name="1 oz mood"]:checked')) return mockRadioInput;
  return null;
};
plainNameSection.querySelectorAll = (sel) => (sel === ".quiz-step" ? [step1El, step2El] : []);
mockWindow.YL_CONTENT = {
  site: {},
  quiz: {
    questions: [
      {
        id: "mood",
        name: "1 oz mood",
        options: [
          { value: "calm", label: "Calm", scoreWeight: 10, recommendedProductIds: ["sleep-salve"] }
        ]
      }
    ]
  }
};
resultsContainer.innerHTML = "";
resultsContainer.style.display = "";
main.initApothecaryQuiz();
plainNameSection.dispatchEvent({ type: "click", target: submitBtn });
assert(
  plainNameSelectors.some((sel) => sel.includes('input[name="1 oz mood"]:checked')),
  "Quiz leaves a leading digit and spaces literal in the selector (not CSS.escape'd)"
);
assert(
  !plainNameSelectors.some((sel) => /\\3[0-9] /.test(sel)),
  "Quiz selector carries no identifier-style numeric escape"
);
assert(
  resultsContainer.innerHTML.includes("Sweet Dreams Sleep Salve"),
  "Quiz still scores a question whose name has a space and a leading digit"
);

/* A raw newline, CR or form feed also ends a CSS string (as a bad-string
   token), so querySelector() throws on it exactly as on a bare quote. The
   quote-and-backslash-only escaper let those through. */
const lineBreakSection = createEl("section");
lineBreakSection.id = "apothecary-quiz-section";
elementsById.set("apothecary-quiz-section", lineBreakSection);
const lineBreakSelectors = [];
lineBreakSection.querySelector = (sel) => {
  lineBreakSelectors.push(sel);
  // Mirror the platform: a raw line break inside a quoted value throws.
  if (/[\n\r\f]/.test(sel)) throw new SyntaxError("malformed selector: " + JSON.stringify(sel));
  if (sel.includes('input[name="quiz\\a mood"]:checked')) return mockRadioInput;
  return null;
};
lineBreakSection.querySelectorAll = (sel) => (sel === ".quiz-step" ? [step1El, step2El] : []);
mockWindow.YL_CONTENT = {
  site: {},
  quiz: {
    questions: [
      {
        id: "mood",
        name: "quiz\nmood",
        options: [
          { value: "calm", label: "Calm", scoreWeight: 10, recommendedProductIds: ["sleep-salve"] }
        ]
      }
    ]
  }
};
resultsContainer.innerHTML = "";
resultsContainer.style.display = "";
main.initApothecaryQuiz();
let lineBreakQuizThrew = false;
try {
  lineBreakSection.dispatchEvent({ type: "click", target: submitBtn });
} catch {
  lineBreakQuizThrew = true;
}
assert(!lineBreakQuizThrew, "Quiz submit does not throw when a question name contains a newline");
assert(
  lineBreakSelectors.some((sel) => sel.includes('input[name="quiz\\a mood"]:checked')),
  "Quiz writes a newline in the question name as the CSS hex escape \\a"
);
assert(
  resultsContainer.innerHTML.includes("Sweet Dreams Sleep Salve"),
  "Quiz still scores the checked answer when the name held a newline"
);

/* A question added in /admin has neither `name` nor `id`. The build names
   its radios quiz-step<N> (quizParamName in build-site-data.js); the scorer
   used to look for quiz-undefined, find nothing, and score the FIRST answer
   whatever was picked. Here the shopper picks the second answer of such a
   question, which is weighted to win. */
const cmsQuestionSection = createEl("section");
cmsQuestionSection.id = "apothecary-quiz-section";
elementsById.set("apothecary-quiz-section", cmsQuestionSection);
const cmsQuestionSelectors = [];
cmsQuestionSection.querySelector = (sel) => {
  cmsQuestionSelectors.push(sel);
  if (sel === 'input[name="quiz-mood"]:checked') return mockRadioInput;
  if (sel === 'input[name="quiz-step2"]:checked') return { value: "soak" };
  return null;
};
cmsQuestionSection.querySelectorAll = (sel) => (sel === ".quiz-step" ? [step1El, step2El] : []);
mockWindow.YL_CONTENT = {
  site: {},
  quiz: {
    questions: [
      {
        id: "mood",
        name: "quiz-mood",
        options: [
          { value: "calm", label: "Calm", scoreWeight: 1, recommendedProductIds: ["sleep-salve"] }
        ]
      },
      {
        title: "Added in the CMS",
        options: [
          {
            value: "salve",
            label: "Salve",
            scoreWeight: 1,
            recommendedProductIds: ["sleep-salve"]
          },
          { value: "soak", label: "Soak", scoreWeight: 50, recommendedProductIds: ["bath-tea"] }
        ]
      }
    ]
  }
};
resultsContainer.innerHTML = "";
resultsContainer.style.display = "";
main.initApothecaryQuiz();
cmsQuestionSection.dispatchEvent({ type: "click", target: submitBtn });
assert(
  cmsQuestionSelectors.includes('input[name="quiz-step2"]:checked'),
  "Quiz reads a CMS-added question (no name, no id) from the quiz-step<N> group the build writes"
);
assert(
  resultsContainer.innerHTML.includes("Botanical Bath Tea"),
  "Quiz scores the answer the shopper picked on a CMS-added question, not its first answer"
);
elementsById.set("apothecary-quiz-section", quizSection);

/* quizParamName: one rule, shared with the build. The shipped quiz keeps
   exactly the names its inputs already carry. */
eq(
  JSON.parse(
    fs404.readFileSync(path404.join(repoRoot, "scripts/fixtures/catalog/quiz.json"), "utf8")
  )
    .questions.map((q, i) => main.quizParamName(q, i))
    .join(","),
  "quiz-vibe,quiz-need,quiz-intent,quiz-allergens",
  "quizParamName keeps the shipped quiz's input names"
);
eq(main.quizParamName({ id: "mood" }, 0), "quiz-mood", "quizParamName falls back to quiz-<id>");
eq(main.quizParamName({}, 3), "quiz-step4", "quizParamName falls back to quiz-step<N>");
{
  const buildForQuiz = require("./build-site-data.js");
  const shapes = [{ name: "quiz-x" }, { id: "y" }, {}, { name: "", id: "" }, null];
  assert(
    shapes.every((q, i) => main.quizParamName(q, i) === buildForQuiz.quizParamName(q, i)),
    "quizParamName agrees with build-site-data.js for every question shape"
  );
}

/* ---------- Event JSON-LD: the static copy must equal the runtime one ----------
   scripts/build-site-data.js writes an Event block into events.html at build
   time so a crawler that does not run JavaScript sees it (live audit
   2026-09-02, M-4), and main.js rewrites that same tag from live data at
   runtime. Two implementations of the same markup is exactly the shape that
   drifts, so pin them together against the real assets/data/events.json.
   Asserts the tag EXISTS first: an empty match would otherwise make this
   check pass by comparing nothing.

   Both sides run on ONE pinned day. This used to compare the COMMITTED
   events.html -- built on whatever day it was last built -- against main.js
   filtered on the real clock, so it went red the first morning after any
   market without either implementation changing (2026-10-23: events.html
   built 17 Oct still listed that day's Rejects Market, correctly, and the
   test dropped it). Now the real build runs on a scratch copy with the clock
   frozen (scripts/lib/freeze-clock.js), and the runtime side filters on the
   same day. The day comes from the data, not the calendar: the day the
   SECOND event ends. The earliest event is then past for both copies, and
   the second ends "today" and must still be listed, so both sides of the
   archive cutoff are exercised, the boundary included. */
/* Workshops (events.json `workshops`) are folded into the upcoming calendar
   by the build, and so into its Event JSON-LD: run the same fold here. */
const eventsJsonSrc = require("./build-site-data.js").mergeWorkshopsIntoUpcoming(
  JSON.parse(fs404.readFileSync(path404.join(repoRoot, "assets/data/events.json"), "utf8"))
);
const contentJsonSrc = JSON.parse(
  fs404.readFileSync(path404.join(repoRoot, "assets/data/content.json"), "utf8")
);
const ldCutoffs = Array.from(
  new Set((eventsJsonSrc.upcoming || []).map((ev) => ev.endDate || ev.date).filter((d) => !!d))
).sort();
const buildTodayForLd = ldCutoffs[1] || ldCutoffs[0] || "2026-01-01";
const eventsHtmlSrc = (function buildEventsHtmlOnPinnedDay() {
  const os = require("os");
  const { spawnSync } = require("child_process");
  const scratch = fs404.mkdtempSync(path404.join(os.tmpdir(), "yl-event-ld-"));
  try {
    fs404.cpSync(repoRoot, scratch, {
      recursive: true,
      filter: (src) => !/[\\/](node_modules|\.git)$/.test(src)
    });
    const run = spawnSync(
      process.execPath,
      [
        "-r",
        path404.join(repoRoot, "scripts/lib/freeze-clock.js"),
        path404.join(scratch, "scripts/build-site-data.js")
      ],
      {
        cwd: scratch,
        encoding: "utf8",
        // Noon UTC-4/-5 is safely inside the same Eastern calendar day.
        env: { ...process.env, YL_FREEZE_NOW: `${buildTodayForLd}T16:00:00Z` }
      }
    );
    assert(
      run.status === 0,
      `build-site-data.js runs on the pinned day ${buildTodayForLd}` +
        (run.status === 0 ? "" : `: ${(run.stderr || "").slice(-400)}`)
    );
    return fs404.readFileSync(path404.join(scratch, "events.html"), "utf8");
  } finally {
    fs404.rmSync(scratch, { recursive: true, force: true });
  }
})();
const staticEventLdMatch = eventsHtmlSrc.match(
  /<script type="application\/ld\+json" id="yl-event-jsonld">\s*([\s\S]*?)\s*<\/script>/
);
const upcomingForLd = (eventsJsonSrc.upcoming || [])
  .filter((ev) => {
    const cutoff = ev.endDate || ev.date;
    return !(cutoff && cutoff < buildTodayForLd);
  })
  .map((ev) => ({ ev, t: new Date(ev.date).getTime() }))
  .sort((a, b) => a.t - b.t)
  .map((x) => x.ev);
const runtimeEventLd = main.buildEventsJsonLd(upcomingForLd);
const eventLdEnabled = (contentJsonSrc.site || {}).enableEventJsonLd !== false;
if (ldCutoffs.length >= 2) {
  assert(
    upcomingForLd.length > 0 && upcomingForLd.length < (eventsJsonSrc.upcoming || []).length,
    `on the pinned day ${buildTodayForLd} the earliest event is past and the rest are not`
  );
  assert(
    upcomingForLd.some((ev) => (ev.endDate || ev.date) === buildTodayForLd),
    `an event ending on the pinned day ${buildTodayForLd} is still upcoming (cutoff is inclusive)`
  );
}

if (eventLdEnabled && runtimeEventLd.length) {
  assert(
    !!staticEventLdMatch,
    "events.html carries a static #yl-event-jsonld block for the upcoming markets"
  );
  if (staticEventLdMatch) {
    let staticParsed;
    try {
      staticParsed = JSON.parse(staticEventLdMatch[1].split("<\\/").join("</"));
    } catch (e) {
      staticParsed = null;
    }
    assert(!!staticParsed, "events.html Event JSON-LD parses");
    assert(
      JSON.stringify(staticParsed) ===
        JSON.stringify(runtimeEventLd.length === 1 ? runtimeEventLd[0] : runtimeEventLd),
      "build-time Event JSON-LD matches what main.js injects at runtime"
    );
  }
  assert(
    (eventsHtmlSrc.match(/id="yl-event-jsonld"/g) || []).length === 1,
    "events.html has exactly one #yl-event-jsonld block (main.js updates it, never duplicates it)"
  );
} else {
  assert(
    !staticEventLdMatch,
    "no static Event JSON-LD while the flag is off or nothing is upcoming"
  );
}

/* ---- Bundle pricing agrees with the cart, the Worker and the build ----
   bundlePriceFor() here draws the shop card, bundleLinePrice() in cart.js
   the drawer, resolveBundlePriceDollars() in workers/checkout.js the actual
   charge, and bundlePricing() in the build the static card. All four run the
   same rule; if they drift, the card advertises a price nobody is billed.
   (This drift is exactly what shipped once: the card kept quoting the old
   percentage price after the sets moved to hand-set prices.) */
const bundleWithPrice = {
  id: "night",
  productIds: ["salve-1", "shea-1"],
  discountPercent: 10,
  price: 34
};
const bundleWithoutPrice = {
  id: "night-pct",
  productIds: ["salve-1", "shea-1"],
  discountPercent: 10
};
eq(main.bundlePriceFor(bundleWithPrice, 38, 0), 34, "bundlePriceFor uses the set's own price");
eq(
  main.bundlePriceFor(bundleWithPrice, 38, 5),
  39,
  "bundlePriceFor adds an upgrade to the set price at face value"
);
eq(
  main.bundlePriceFor(bundleWithoutPrice, 38, 0),
  34.2,
  "bundlePriceFor falls back to the percentage when the set has no price"
);
eq(
  main.bundlePriceFor(bundleWithoutPrice, 38, 5),
  38.7,
  "bundlePriceFor still discounts an upgrade on the percentage path"
);
eq(
  main.bundlePriceFor(bundleWithPrice, 38, 0),
  require("../workers/checkout-internals.js").resolveBundlePriceDollars(
    {
      products: [
        { id: "salve-1", price: 20 },
        { id: "shea-1", price: 18 }
      ],
      bundles: [bundleWithPrice]
    },
    bundleWithPrice
  ),
  "shop card and the Worker that charges agree on the set price"
);

/* A gift set whose member is sold out, out of tracked stock or not yet
   released is filtered out of the shop's set listings before bundlesHTML()
   draws anything -- the Worker refuses such a set, so the auto-fix in the
   cart drawer is the backstop, not the normal path. */
{
  const members = new Map([
    ["salve-1", { id: "salve-1", price: 20 }],
    ["shea-1", { id: "shea-1", price: 18 }]
  ]);
  eq(
    main.bundleMembersAvailable(bundleWithPrice, members),
    true,
    "bundleMembersAvailable: a set whose members are all on sale is offered"
  );
  for (const [label, patch] of [
    ["stock: 0", { stock: 0 }],
    ["inStock: false", { inStock: false }],
    ["comingSoon: true", { comingSoon: true }]
  ]) {
    const hidden = new Map(members);
    hidden.set("shea-1", Object.assign({ id: "shea-1", price: 18 }, patch));
    eq(
      main.bundleMembersAvailable(bundleWithPrice, hidden),
      false,
      `bundleMembersAvailable: a member with ${label} hides the set`
    );
  }
  eq(
    main.bundleMembersAvailable(bundleWithPrice, new Map([["salve-1", { id: "salve-1" }]])),
    true,
    "bundleMembersAvailable: a member missing from the map is left to bundlesHTML's own skip"
  );
  eq(
    main.bundleMembersAvailable({ id: "no-members" }, members),
    true,
    "bundleMembersAvailable: a set with no productIds is not hidden by this rule"
  );
}

/* ---------- renderUgcFeed & Behold.so Integration ---------- */
(async function testUgcFeed() {
  const grid = createEl("div");
  const section = createEl("section");
  section.style = { display: "none" };

  // 1. With enableSocialFeed = false, nothing is rendered
  window.YL_CONTENT = { site: { enableSocialFeed: false } };
  main.renderUgcFeed(grid, section);
  eq(section.style.display, "none", "renderUgcFeed: remains hidden when enableSocialFeed is false");
  eq(grid.innerHTML, "", "renderUgcFeed: grid empty when enableSocialFeed is false");

  // 2. Fallback to static posts when enableSocialFeed = true and no instagramFeedId
  window.YL_CONTENT = { site: { enableSocialFeed: true, instagramFeedId: "" } };
  window.YL_SOCIAL_FEED = {
    posts: [
      {
        id: "post-1",
        image: "assets/img/shea-butter.jpg",
        caption: "Test shea butter",
        author: "Savanna",
        handle: "@yallternativeliving",
        url: "https://www.instagram.com/p/test1"
      }
    ]
  };
  main.renderUgcFeed(grid, section);
  eq(
    section.style.display,
    "block",
    "renderUgcFeed: displays section when enabled with static posts"
  );
  eq(
    grid.innerHTML.includes("Test shea butter"),
    true,
    "renderUgcFeed: renders static post caption"
  );
  eq(
    grid.innerHTML.includes("assets/img/shea-butter.jpg"),
    true,
    "renderUgcFeed: renders static post image"
  );
  eq(
    grid.innerHTML.includes('rel="noopener noreferrer"'),
    true,
    "renderUgcFeed: includes secure rel attribute"
  );

  // 3. Behold.so live feed fetching with normalized card rendering
  const beholdGrid = createEl("div");
  const beholdSection = createEl("section");
  beholdSection.style = { display: "none" };
  window.YL_CONTENT = {
    site: { enableSocialFeed: true, instagramFeedId: "test-behold-id" }
  };
  const origFetch = global.fetch;
  let fetchCalledUrl = "";
  global.fetch = function (url) {
    fetchCalledUrl = url;
    return Promise.resolve({
      ok: true,
      json: function () {
        return Promise.resolve({
          username: "yallternativeliving",
          posts: [
            {
              id: "behold-1",
              permalink: "https://www.instagram.com/p/DF12345",
              sizes: {
                medium: {
                  mediaUrl: "https://behold.pictures/test.webp",
                  width: 400,
                  height: 400
                }
              },
              caption: "Handmade botanical soaps fresh from the workshop",
              altText: "Handmade botanical soaps on curing rack"
            },
            {
              id: "behold-reel",
              permalink: "https://www.instagram.com/reel/DF99999",
              mediaType: "VIDEO",
              isReel: true,
              thumbnailUrl: "https://behold.pictures/reel-thumb.webp",
              caption: "Watch us whip pure unrefined shea butter",
              altText: "Whipped shea butter video"
            },
            {
              id: "behold-empty",
              mediaType: "VIDEO",
              mediaUrl: "https://example.com/video.mp4"
              // No sizes, no thumbnailUrl, VIDEO -> should be filtered out
            }
          ]
        });
      }
    });
  };

  main.renderUgcFeed(beholdGrid, beholdSection);
  await new Promise((r) => setTimeout(r, 20));

  eq(
    fetchCalledUrl,
    "https://feeds.behold.so/test-behold-id",
    "renderUgcFeed: fetches from Behold.so endpoint"
  );
  eq(beholdSection.style.display, "block", "renderUgcFeed: Behold displays section");
  eq(
    beholdGrid.innerHTML.includes("https://behold.pictures/test.webp"),
    true,
    "renderUgcFeed: Behold renders medium CDN image"
  );
  eq(
    beholdGrid.innerHTML.includes("Handmade botanical soaps"),
    true,
    "renderUgcFeed: Behold renders caption"
  );
  eq(
    beholdGrid.innerHTML.includes("https://www.instagram.com/p/DF12345"),
    true,
    "renderUgcFeed: Behold renders instagram link"
  );
  eq(
    beholdGrid.innerHTML.includes("<span>Instagram</span>"),
    true,
    "renderUgcFeed: standard image post displays 'Instagram' badge"
  );
  eq(
    beholdGrid.innerHTML.includes("<span>Reel</span>"),
    true,
    "renderUgcFeed: video/reel post displays 'Reel' badge"
  );
  eq(
    beholdGrid.innerHTML.includes("https://behold.pictures/reel-thumb.webp"),
    true,
    "renderUgcFeed: video post resolves thumbnailUrl correctly"
  );
  eq(
    beholdGrid.innerHTML.includes("https://example.com/video.mp4"),
    false,
    "renderUgcFeed: raw mp4 video with no thumbnail is safely excluded"
  );

  // 4. Behold fetch failure falls back to static posts
  const failGrid = createEl("div");
  const failSection = createEl("section");
  failSection.style = { display: "none" };
  global.fetch = function () {
    return Promise.reject(new Error("Network error"));
  };
  main.renderUgcFeed(failGrid, failSection);
  await new Promise((r) => setTimeout(r, 20));

  eq(
    failSection.style.display,
    "block",
    "renderUgcFeed: falls back to static posts on Behold network error"
  );
  eq(
    failGrid.innerHTML.includes("Test shea butter"),
    true,
    "renderUgcFeed: renders fallback post caption on error"
  );

  // 5. A Behold permalink is a third-party value: only an https instagram.com
  //    URL earns a "View Post" link. Protocol-relative and foreign hosts get
  //    the card with no anchor at all.
  const hostGrid = createEl("div");
  const hostSection = createEl("section");
  hostSection.style = { display: "none" };
  global.fetch = function () {
    return Promise.resolve({
      ok: true,
      json: function () {
        return Promise.resolve({
          username: "yallternativeliving",
          posts: [
            {
              id: "host-proto",
              permalink: "//evil.example/x",
              sizes: { medium: { mediaUrl: "https://behold.pictures/proto.webp" } },
              caption: "Protocol-relative permalink"
            },
            {
              id: "host-foreign",
              permalink: "https://evil.example/x",
              sizes: { medium: { mediaUrl: "https://behold.pictures/foreign.webp" } },
              caption: "Foreign host permalink"
            },
            {
              id: "host-ok",
              permalink: "https://www.instagram.com/p/abc/",
              sizes: { medium: { mediaUrl: "https://behold.pictures/ok.webp" } },
              caption: "Instagram permalink"
            }
          ]
        });
      }
    });
  };
  main.renderUgcFeed(hostGrid, hostSection);
  await new Promise((r) => setTimeout(r, 20));

  const hostCards = hostGrid.innerHTML.split('<div class="ugc-card reveal"').length - 1;
  eq(hostCards, 3, "renderUgcFeed: every Behold post still renders a card");
  eq(
    hostGrid.innerHTML.includes("evil.example"),
    false,
    "renderUgcFeed: a protocol-relative or foreign-host permalink is dropped"
  );
  eq(
    hostGrid.innerHTML.split('class="ugc-post-link"').length - 1,
    1,
    "renderUgcFeed: only the instagram.com post gets a View Post link"
  );
  eq(
    hostGrid.innerHTML.includes('href="https://www.instagram.com/p/abc/"'),
    true,
    "renderUgcFeed: an https instagram.com permalink keeps its View Post link"
  );
  eq(
    hostGrid.innerHTML.includes('class="ugc-post-link" aria-label='),
    false,
    "renderUgcFeed: .ugc-post-link omits hardcoded aria-label so accessible name comes from DOM text"
  );
  eq(
    hostGrid.innerHTML.includes(
      'class="ugc-post-link">View Post <span aria-hidden="true">&#8599;</span>'
    ),
    true,
    "renderUgcFeed: .ugc-post-link puts visible label first and hides decorative arrow from AT"
  );
  eq(
    hostGrid.innerHTML.includes(
      '<span class="sr-only" data-i18n-tpl="tpl.ugcPostContext" data-i18n-vars="{&quot;handle&quot;:&quot;@yallternativeliving&quot;}"> by @yallternativeliving (opens in new tab)</span></a>'
    ),
    true,
    "renderUgcFeed: .ugc-post-link includes translated sr-only context with handle and new-tab notice"
  );

  // 5b. Permalink gating: only individual /p/, /reel/, and /tv/ Instagram
  //     permalinks earn a View Post link and Instagram/Reel badge. Profile-root
  //     URLs and empty URLs omit both and render a Shop <product> footer link
  //     when product metadata is present (or no footer link when absent).
  eq(
    main.instagramPermalink("https://www.instagram.com/yallternativeliving"),
    "",
    "instagramPermalink: rejects Instagram profile root URL"
  );
  eq(
    main.instagramPermalink("https://instagram.com/yallternativeliving/"),
    "",
    "instagramPermalink: rejects trailing-slash profile root URL"
  );
  eq(
    main.instagramPermalink("https://www.instagram.com/p/"),
    "",
    "instagramPermalink: rejects /p/ without a shortcode"
  );
  eq(
    main.instagramPermalink("http://www.instagram.com/p/abc123"),
    "",
    "instagramPermalink: rejects non-https Instagram post URL"
  );
  eq(
    main.instagramPermalink("https://www.instagram.com/p/DF12345/"),
    "https://www.instagram.com/p/DF12345/",
    "instagramPermalink: accepts https /p/ post permalink"
  );
  eq(
    main.instagramPermalink("https://instagram.com/reel/DF99999?igsh=abc"),
    "https://instagram.com/reel/DF99999?igsh=abc",
    "instagramPermalink: accepts https /reel/ post permalink with query"
  );
  eq(
    main.instagramPermalink("https://www.instagram.com/tv/XYZ_12-3/"),
    "https://www.instagram.com/tv/XYZ_12-3/",
    "instagramPermalink: accepts https /tv/ post permalink"
  );

  const prevContent = window.YL_CONTENT;
  const prevSocialFeed = window.YL_SOCIAL_FEED;
  const gateGrid = createEl("div");
  const gateSection = createEl("section");
  gateSection.style = { display: "none" };
  window.YL_CONTENT = { site: { enableSocialFeed: true, instagramFeedId: "" } };
  window.YL_SOCIAL_FEED = {
    posts: [
      {
        id: "profile-root-with-product",
        image: "assets/img/shea-butter.jpg",
        caption: "Spotlight with profile root URL",
        handle: "@yallternativeliving",
        productId: "shea-butter",
        productName: "Lavender Shea Body Butter",
        url: "https://www.instagram.com/yallternativeliving"
      },
      {
        id: "empty-url-no-product",
        image: "assets/img/backroad-soak.jpg",
        caption: "Plain spotlight without product metadata",
        handle: "@yallternativeliving",
        url: ""
      },
      {
        id: "real-post-permalink",
        image: "assets/img/sleep-salve.jpg",
        caption: "Real Instagram post",
        handle: "@yallternativeliving",
        url: "https://www.instagram.com/p/RealPost123/"
      },
      {
        id: "real-reel-permalink",
        image: "assets/img/sleep-salve.jpg",
        caption: "Real Instagram reel",
        handle: "@yallternativeliving",
        isReel: true,
        url: "https://instagram.com/reel/RealReel456/"
      }
    ]
  };
  main.renderUgcFeed(gateGrid, gateSection);
  window.YL_CONTENT = prevContent;
  window.YL_SOCIAL_FEED = prevSocialFeed;

  eq(
    gateGrid.innerHTML.split('class="ugc-post-link"').length - 1,
    2,
    "renderUgcFeed: only real /p/ and /reel/ permalinks render .ugc-post-link"
  );
  eq(
    gateGrid.innerHTML.split('class="ugc-media-badge"').length - 1,
    2,
    "renderUgcFeed: only real /p/ and /reel/ permalinks render .ugc-media-badge"
  );
  eq(
    gateGrid.innerHTML.includes("https://www.instagram.com/yallternativeliving"),
    false,
    "renderUgcFeed: profile-root URL is never emitted as a card link"
  );
  eq(
    gateGrid.innerHTML.split('class="ugc-product-link"').length - 1,
    1,
    "renderUgcFeed: static card with product metadata renders one .ugc-product-link"
  );
  eq(
    gateGrid.innerHTML.includes(
      '<a href="shop.html#shea-butter" class="ugc-product-link">Shop Lavender Shea Body Butter <span aria-hidden="true">&#8594;</span></a>'
    ),
    true,
    "renderUgcFeed: static spotlight footer link points to shop.html#<productId>"
  );
  eq(
    gateGrid.innerHTML.includes("Plain spotlight without product metadata</p>  </div>"),
    true,
    "renderUgcFeed: static card without URL or product metadata renders cleanly with no empty footer link"
  );

  // 5b. Storefront-to-CMS preview parity: catalog productName fallback, /reel/ URL detection, and trimmed blank handle fallback
  const prevProductsForUgc = window.YL_PRODUCTS;
  const parityGrid = createEl("div");
  const paritySection = createEl("section");
  paritySection.style = { display: "none" };
  window.YL_CONTENT = { site: { enableSocialFeed: true, instagramFeedId: "" } };
  window.YL_PRODUCTS = {
    products: [
      { id: "catalog-salve", name: "Midnight Cedar Salve" },
      { id: "override-butter", name: "Catalog Butter Name" }
    ]
  };
  window.YL_SOCIAL_FEED = {
    posts: [
      {
        id: "catalog-fallback-post",
        image: "assets/img/sleep-salve.jpg",
        caption: "Catalog lookup when productName is blank",
        handle: "   ",
        author: "@legacyauthor",
        productId: "catalog-salve",
        productName: "",
        url: ""
      },
      {
        id: "explicit-override-post",
        image: "assets/img/shea-butter.jpg",
        caption: "Explicit productName keeps priority",
        handle: "  @trimmedhandle  ",
        productId: "override-butter",
        productName: "Custom Override Butter",
        url: ""
      },
      {
        id: "unknown-product-post",
        image: "assets/img/backroad-soak.jpg",
        caption: "Unknown productId omits tag and Shop link",
        handle: "",
        author: "@ignoredauthor",
        productId: "removed-product-id",
        url: ""
      },
      {
        id: "reel-url-only-post",
        image: "assets/img/sleep-salve.jpg",
        caption: "Reel detected from URL without isReel or mediaType",
        handle: "   ",
        author: "@reelauthor",
        url: "https://www.instagram.com/reel/ParityReel789/"
      }
    ]
  };
  main.renderUgcFeed(parityGrid, paritySection);
  window.YL_CONTENT = prevContent;
  window.YL_SOCIAL_FEED = prevSocialFeed;
  window.YL_PRODUCTS = prevProductsForUgc;

  const parityCards = parityGrid.innerHTML.split('<div class="ugc-card reveal"').slice(1);
  eq(parityCards.length, 4, "renderUgcFeed parity: renders all 4 parity test cards");

  // Card 0: blank productName resolves from window.YL_PRODUCTS.products for both tag and Shop link; whitespace handle ignores author
  eq(
    parityCards[0].includes('href="shop.html#catalog-salve" class="ugc-product-tag"') &&
      parityCards[0].includes('aria-label="View Midnight Cedar Salve in shop"') &&
      parityCards[0].includes("Midnight Cedar Salve</a>"),
    true,
    "renderUgcFeed parity: resolves blank productName from catalog for .ugc-product-tag"
  );
  eq(
    parityCards[0].includes(
      '<a href="shop.html#catalog-salve" class="ugc-product-link">Shop Midnight Cedar Salve <span aria-hidden="true">&#8594;</span></a>'
    ),
    true,
    "renderUgcFeed parity: resolves blank productName from catalog for .ugc-product-link"
  );
  eq(
    parityCards[0].includes('<span class="ugc-author-handle">@yallternativeliving</span>') &&
      !parityCards[0].includes("@legacyauthor"),
    true,
    "renderUgcFeed parity: whitespace-only handle defaults to @yallternativeliving without reading author"
  );

  // Card 1: explicit productName keeps priority over catalog name; padded handle is trimmed
  eq(
    parityCards[1].includes("Custom Override Butter</a>") &&
      parityCards[1].includes("Shop Custom Override Butter") &&
      !parityCards[1].includes("Catalog Butter Name"),
    true,
    "renderUgcFeed parity: explicit post.productName takes priority over catalog name"
  );
  eq(
    parityCards[1].includes('<span class="ugc-author-handle">@trimmedhandle</span>'),
    true,
    "renderUgcFeed parity: trims whitespace around non-empty post.handle"
  );

  // Card 2: unknown/removed productId omits both .ugc-product-tag and .ugc-product-link
  eq(
    !parityCards[2].includes("ugc-product-tag") && !parityCards[2].includes("ugc-product-link"),
    true,
    "renderUgcFeed parity: unknown productId with blank productName omits tag and Shop link"
  );
  eq(
    parityCards[2].includes('<span class="ugc-author-handle">@yallternativeliving</span>') &&
      !parityCards[2].includes("@ignoredauthor"),
    true,
    "renderUgcFeed parity: empty handle defaults to @yallternativeliving without reading author"
  );

  // Card 3: /reel/ URL renders Reel badge + play icon even when isReel and mediaType are absent; sr-only uses trimmed default handle
  eq(
    parityCards[3].includes("<span>Reel</span>") &&
      parityCards[3].includes('<polygon points="6 3 20 12 6 21 6 3"/>'),
    true,
    "renderUgcFeed parity: /reel/ URL renders Reel badge and play icon without isReel or mediaType"
  );
  eq(
    parityCards[3].includes(
      'data-i18n-vars="{&quot;handle&quot;:&quot;@yallternativeliving&quot;}"> by @yallternativeliving (opens in new tab)</span>'
    ) && parityCards[3].includes('<span class="ugc-author-handle">@yallternativeliving</span>'),
    true,
    "renderUgcFeed parity: /reel/ post with whitespace handle uses @yallternativeliving in both sr-only and handle row"
  );

  // 6. Behold fetch guard: skip live requests on non-production hosts and
  //    under automated browsers (webdriver) so local previews, CI, and audits
  //    render the static fallback without consuming Behold monthly view quota.
  const origHostname = window.location.hostname;
  const origWindowNav = window.navigator;
  const origGlobalNav = global.navigator;
  let guardFetchCalls = 0;
  global.fetch = function () {
    guardFetchCalls++;
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ posts: [] }) });
  };
  try {
    window.location.hostname = "yallternativeliving.com";
    delete window.navigator;
    global.navigator = { userAgent: "node" };
    eq(
      main.shouldFetchLiveSocialFeed(),
      true,
      "shouldFetchLiveSocialFeed: allows apex production host"
    );

    window.location.hostname = "www.yallternativeliving.com";
    eq(
      main.shouldFetchLiveSocialFeed(),
      true,
      "shouldFetchLiveSocialFeed: allows www production host"
    );

    for (const nonProdHost of [
      "localhost",
      "127.0.0.1",
      "deploy-preview-42--yallternative-living.netlify.app",
      ""
    ]) {
      window.location.hostname = nonProdHost;
      eq(
        main.shouldFetchLiveSocialFeed(),
        false,
        `shouldFetchLiveSocialFeed: blocks non-production host "${nonProdHost}"`
      );
      const localGrid = createEl("div");
      const localSection = createEl("section");
      localSection.style = { display: "none" };
      main.renderUgcFeed(localGrid, localSection);
      eq(
        localSection.style.display,
        "block",
        `renderUgcFeed: renders static fallback on "${nonProdHost}"`
      );
      eq(
        localGrid.innerHTML.includes("Test shea butter"),
        true,
        `renderUgcFeed: displays fallback caption on "${nonProdHost}"`
      );
    }

    window.location.hostname = "yallternativeliving.com";
    window.navigator = { userAgent: "HeadlessChrome", webdriver: true };
    eq(
      main.shouldFetchLiveSocialFeed(),
      false,
      "shouldFetchLiveSocialFeed: blocks webdriver even on production host"
    );
    const wdGrid = createEl("div");
    const wdSection = createEl("section");
    wdSection.style = { display: "none" };
    main.renderUgcFeed(wdGrid, wdSection);
    eq(
      wdGrid.innerHTML.includes("Test shea butter"),
      true,
      "renderUgcFeed: falls back to static feed under webdriver"
    );

    eq(
      guardFetchCalls,
      0,
      "renderUgcFeed: never calls Behold fetch on non-production hosts or webdriver"
    );
  } finally {
    window.location.hostname = origHostname;
    if (origWindowNav === undefined) delete window.navigator;
    else window.navigator = origWindowNav;
    global.navigator = origGlobalNav;
  }

  global.fetch = origFetch;

  // Reset mock state
  window.YL_CONTENT = { site: { enableSocialFeed: false } };

  /* Customer-Facing Enhancements: R1, R2, R3, R4 Verification */
  const fsTest = require("fs");
  const pathTest = require("path");
  const projectRoot = pathTest.resolve(__dirname, "..");

  // A fixed copy: see scripts/fixtures/catalog/README.md.
  const productsData = require("./fixtures/catalog/products.json");
  const autumnBundle = (productsData.bundles || []).find((b) => b.id === "frost-flannel-reset");
  assert(!!autumnBundle, "Frost & Flannel Reset bundle exists in the catalogue");
  eq(autumnBundle.name, "Frost & Flannel Reset", "Bundle name is Frost & Flannel Reset");
  eq(autumnBundle.price, 43, "Autumn bundle price is $43 (exceeding $40 free shipping)");
  eq(autumnBundle.discountPercent, 10, "Autumn bundle discountPercent is 10");
  assert(
    Array.isArray(autumnBundle.productIds) && autumnBundle.productIds.length === 3,
    "Autumn bundle combines 3 items"
  );
  assert(autumnBundle.blurb && autumnBundle.blurb.length > 50, "Autumn bundle has authentic copy");
  assert(
    Array.isArray(autumnBundle.concerns) && autumnBundle.concerns.length >= 3,
    "Autumn bundle has valid concerns"
  );

  // Footer signup confirmation & coupon security (protects single-use welcome code from scrapers)
  const indexHtml = fsTest.readFileSync(pathTest.join(projectRoot, "index.html"), "utf8");
  assert(
    indexHtml.includes('class="footer-signup-confirm"'),
    "index.html footer contains .footer-signup-confirm"
  );
  assert(
    !indexHtml.includes('id="footerCouponCode"'),
    "index.html footer does not expose #footerCouponCode statically"
  );
  assert(
    !indexHtml.includes('id="footerCouponCopyBtn"'),
    "index.html footer does not expose #footerCouponCopyBtn"
  );

  // R4: Welcome page copy button
  const welcomeHtml = fsTest.readFileSync(pathTest.join(projectRoot, "welcome.html"), "utf8");
  assert(
    welcomeHtml.includes('id="welcomeCodeCopyBtn"'),
    "welcome.html contains #welcomeCodeCopyBtn"
  );
  assert(
    welcomeHtml.includes('id="welcomeCodeCopyStatus"'),
    "welcome.html contains #welcomeCodeCopyStatus"
  );

  // R3: Botanical coming soon image presence
  const svgComingSoon = fsTest.readFileSync(
    pathTest.join(projectRoot, "assets/img/placeholder-coming-soon.svg"),
    "utf8"
  );
  assert(
    !svgComingSoon.includes('<circle cx="34" cy="-30"'),
    "placeholder-coming-soon.svg no longer contains wireframe camera icon"
  );
  assert(
    svgComingSoon.includes("botanical-bouquet") || svgComingSoon.includes("Lavender"),
    "placeholder-coming-soon.svg contains botanical artwork"
  );

  // Contact form autofill & honeypot guard: prevents browser/password-manager autofill
  // from populating _gotcha (which makes Formspree return 200 OK while silently dropping
  // the message with no email notification).
  const contactHtml = fsTest.readFileSync(pathTest.join(projectRoot, "contact.html"), "utf8");
  const stylesCss = fsTest.readFileSync(
    pathTest.join(projectRoot, "assets/css/styles.css"),
    "utf8"
  );
  const contactFormMatch = contactHtml.match(
    /<form[^>]*class="contact-form"[^>]*>[\s\S]*?<\/form>/
  );
  assert(Boolean(contactFormMatch), "contact.html contains .contact-form");
  if (contactFormMatch) {
    const contactFormHtml = contactFormMatch[0];
    assert(
      /<input[^>]*id="name"[^>]*autocomplete="name"/.test(contactFormHtml),
      'contact.html #name has explicit autocomplete="name"'
    );
    assert(
      /<input[^>]*id="email"[^>]*autocomplete="email"/.test(contactFormHtml),
      'contact.html #email has explicit autocomplete="email"'
    );
    assert(
      contactFormHtml.indexOf('id="contact_hp"') > contactFormHtml.indexOf('id="message"'),
      "contact.html honeypot #contact_hp sits after the real message field"
    );
    assert(
      /<div[^>]*class="form-hp"[^>]*\binert\b/.test(contactFormHtml),
      "contact.html honeypot wrapper carries the native inert attribute"
    );
    assert(
      /<input[^>]*id="contact_hp"[^>]*autocomplete="section-hp off"[^>]*data-1p-ignore="true"/.test(
        contactFormHtml
      ),
      "contact.html honeypot #contact_hp suppresses browser and password-manager autofill"
    );
  }
  const formHpRule = stylesCss.match(/\.form-hp\s*\{[^}]*\}/);
  assert(
    Boolean(formHpRule && /visibility:\s*hidden/.test(formHpRule[0])),
    ".form-hp hides honeypot inputs with visibility: hidden so autofill skips them"
  );

  /* Journal list dates read like the static post pages, not raw ISO. */
  eq(
    main.formatPostDate("2026-07-01"),
    "July 1, 2026",
    "formatPostDate prints a journal date in words"
  );
  eq(
    main.formatPostDate("2026-12-31"),
    "December 31, 2026",
    "formatPostDate does not slip to the day before in US time zones"
  );
  eq(
    main.formatPostDate("soon"),
    "soon",
    "formatPostDate passes an unparseable date through untouched"
  );

  // Shared dialog Tab focus-trap helper (trapDialogTabFocus)
  (function testTrapDialogTabFocus() {
    function makeFocusControl(name, opts = {}) {
      const ctrl = createEl(opts.tag || "button");
      ctrl.id = name;
      if (opts.disabled) {
        ctrl.disabled = true;
        ctrl.setAttribute("disabled", "");
      }
      if (opts.hidden) ctrl.hidden = true;
      if (opts.ariaHidden) ctrl.setAttribute("aria-hidden", "true");
      if (opts.tabindexAttr !== undefined) ctrl.setAttribute("tabindex", String(opts.tabindexAttr));
      if (opts.tabIndex !== undefined) ctrl.tabIndex = opts.tabIndex;
      if (opts.type) {
        ctrl.type = opts.type;
        ctrl.setAttribute("type", opts.type);
      }
      if (opts.hiddenAncestor) {
        ctrl.closest = (sel) => (sel.includes(opts.hiddenAncestor) ? {} : null);
      } else if (opts.omitClosest) {
        delete ctrl.closest;
      }
      ctrl.focusedCount = 0;
      ctrl.focus = () => {
        ctrl.focusedCount++;
        mockDocument.activeElement = ctrl;
      };
      return ctrl;
    }

    function makeTabEvent(shiftKey = false, key = "Tab") {
      return {
        key,
        shiftKey,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        }
      };
    }

    let seenSelector = "";
    function makeContainer(elements) {
      return {
        querySelectorAll(sel) {
          seenSelector = sel;
          return elements;
        }
      };
    }

    const prevActive = mockDocument.activeElement;
    try {
      // 1. Forward Tab wrap & middle passthrough
      const first = makeFocusControl("first");
      const middle = makeFocusControl("middle", { tag: "input" });
      const last = makeFocusControl("last", { tag: "a" });
      const container = makeContainer([first, middle, last]);

      mockDocument.activeElement = last;
      const fwdWrap = makeTabEvent(false);
      main.trapDialogTabFocus(fwdWrap, container);
      assert(fwdWrap.defaultPrevented, "trapDialogTabFocus: forward Tab on last prevents default");
      eq(
        mockDocument.activeElement,
        first,
        "trapDialogTabFocus: forward Tab on last wraps to first"
      );
      assert(
        seenSelector.includes("button:not(:disabled)") &&
          seenSelector.includes("a[href]") &&
          seenSelector.includes('input:not([type="hidden"]):not(:disabled)') &&
          seenSelector.includes("select:not(:disabled)") &&
          seenSelector.includes("textarea:not(:disabled)") &&
          seenSelector.includes("[tabindex]:not(:disabled)"),
        "trapDialogTabFocus: queries all dialog control types while excluding :disabled"
      );

      mockDocument.activeElement = middle;
      const fwdMiddle = makeTabEvent(false);
      main.trapDialogTabFocus(fwdMiddle, container);
      assert(
        !fwdMiddle.defaultPrevented,
        "trapDialogTabFocus: forward Tab on middle element allows native tab order"
      );
      eq(
        mockDocument.activeElement,
        middle,
        "trapDialogTabFocus: forward Tab on middle element does not hijack focus"
      );

      // 2. Shift+Tab wrap & middle passthrough
      mockDocument.activeElement = first;
      const revWrap = makeTabEvent(true);
      main.trapDialogTabFocus(revWrap, container);
      assert(revWrap.defaultPrevented, "trapDialogTabFocus: Shift+Tab on first prevents default");
      eq(mockDocument.activeElement, last, "trapDialogTabFocus: Shift+Tab on first wraps to last");

      mockDocument.activeElement = middle;
      const revMiddle = makeTabEvent(true);
      main.trapDialogTabFocus(revMiddle, container);
      assert(
        !revMiddle.defaultPrevented,
        "trapDialogTabFocus: Shift+Tab on middle element allows native tab order"
      );

      // 3. Hidden, disabled, negative tabindex, hidden input, and hidden-ancestor exclusion
      const hiddenAttrEl = makeFocusControl("hiddenAttr", { hidden: true });
      const ariaHiddenEl = makeFocusControl("ariaHidden", { ariaHidden: true });
      const disabledEl = makeFocusControl("disabledBtn", { disabled: true });
      const hiddenInputEl = makeFocusControl("hiddenInput", { tag: "input", type: "hidden" });
      const negTabIndexEl = makeFocusControl("negTabIndex", { tabIndex: -1 });
      const negTabAttrEl = makeFocusControl("negTabAttr", { tabindexAttr: -1 });
      const hiddenAncEl = makeFocusControl("hiddenAnc", { hiddenAncestor: "[hidden]" });
      const displayNoneAncEl = makeFocusControl("displayNoneAnc", {
        hiddenAncestor: "[style*='display: none']"
      });
      const isHiddenAncEl = makeFocusControl("isHiddenAnc", { hiddenAncestor: ".is-hidden" });
      const visibleA = makeFocusControl("visibleA", { omitClosest: true });
      const visibleB = makeFocusControl("visibleB");

      const mixedContainer = makeContainer([
        hiddenAttrEl,
        ariaHiddenEl,
        disabledEl,
        hiddenInputEl,
        visibleA,
        negTabIndexEl,
        negTabAttrEl,
        hiddenAncEl,
        displayNoneAncEl,
        isHiddenAncEl,
        visibleB
      ]);

      mockDocument.activeElement = visibleB;
      const mixedFwd = makeTabEvent(false);
      main.trapDialogTabFocus(mixedFwd, mixedContainer);
      assert(
        mixedFwd.defaultPrevented,
        "trapDialogTabFocus: skips hidden/disabled controls on forward wrap"
      );
      eq(
        mockDocument.activeElement,
        visibleA,
        "trapDialogTabFocus: wraps to first visible enabled control (even without closest())"
      );

      mockDocument.activeElement = visibleA;
      const mixedRev = makeTabEvent(true);
      main.trapDialogTabFocus(mixedRev, mixedContainer);
      assert(
        mixedRev.defaultPrevented,
        "trapDialogTabFocus: skips hidden/disabled controls on Shift+Tab wrap"
      );
      eq(
        mockDocument.activeElement,
        visibleB,
        "trapDialogTabFocus: Shift+Tab wraps to last visible enabled control"
      );

      // 4. Single-element focus retention
      const solo = makeFocusControl("solo");
      const soloContainer = makeContainer([disabledEl, solo, hiddenAttrEl]);
      mockDocument.activeElement = solo;
      const soloTab = makeTabEvent(false);
      main.trapDialogTabFocus(soloTab, soloContainer);
      assert(
        soloTab.defaultPrevented,
        "trapDialogTabFocus: single control prevents default on Tab"
      );
      eq(solo.focusedCount, 1, "trapDialogTabFocus: single control retains focus on Tab");

      const soloShiftTab = makeTabEvent(true);
      main.trapDialogTabFocus(soloShiftTab, soloContainer);
      assert(
        soloShiftTab.defaultPrevented,
        "trapDialogTabFocus: single control prevents default on Shift+Tab"
      );
      eq(solo.focusedCount, 2, "trapDialogTabFocus: single control retains focus on Shift+Tab");

      // 5. Empty-container prevention (both truly empty and all-excluded)
      const emptyEvt = makeTabEvent(false);
      main.trapDialogTabFocus(emptyEvt, makeContainer([]));
      assert(
        emptyEvt.defaultPrevented,
        "trapDialogTabFocus: empty container calls preventDefault so focus cannot leak"
      );

      const allExcludedEvt = makeTabEvent(true);
      main.trapDialogTabFocus(allExcludedEvt, makeContainer([hiddenAttrEl, disabledEl]));
      assert(
        allExcludedEvt.defaultPrevented,
        "trapDialogTabFocus: container with only hidden/disabled controls calls preventDefault"
      );

      // 6. Outside-focus recovery
      const outsideEl = makeFocusControl("outside");
      mockDocument.activeElement = outsideEl;
      const outsideFwd = makeTabEvent(false);
      main.trapDialogTabFocus(outsideFwd, container);
      assert(
        outsideFwd.defaultPrevented,
        "trapDialogTabFocus: Tab from outside container prevents default"
      );
      eq(
        mockDocument.activeElement,
        first,
        "trapDialogTabFocus: Tab from outside container recovers focus to first element"
      );

      mockDocument.activeElement = outsideEl;
      const outsideRev = makeTabEvent(true);
      main.trapDialogTabFocus(outsideRev, container);
      assert(
        outsideRev.defaultPrevented,
        "trapDialogTabFocus: Shift+Tab from outside container prevents default"
      );
      eq(
        mockDocument.activeElement,
        last,
        "trapDialogTabFocus: Shift+Tab from outside container recovers focus to last element"
      );

      // 7. Non-Tab key ignored
      const enterEvt = makeTabEvent(false, "Enter");
      mockDocument.activeElement = last;
      main.trapDialogTabFocus(enterEvt, container);
      assert(!enterEvt.defaultPrevented, "trapDialogTabFocus: ignores non-Tab keys");
      eq(mockDocument.activeElement, last, "trapDialogTabFocus: leaves focus unchanged on non-Tab");
    } finally {
      mockDocument.activeElement = prevActive;
    }
  })();

  // Backward-compatible products.images rendering (legacy string + { photo, alt })
  (function () {
    const html = main.cardGalleryHTML({
      id: "salve-test",
      name: "Test Salve",
      image: "assets/img/sleep-salve.jpg",
      images: [
        "assets/img/sleep-salve-alt1.jpg",
        { photo: "assets/img/beard-salve.jpg", alt: "Close-up of whipped salve texture" }
      ]
    });
    assert(
      html.includes('data-image="assets/img/sleep-salve-alt1.jpg"') &&
        html.includes('data-image="assets/img/beard-salve.jpg"') &&
        html.includes('data-alt="Close-up of whipped salve texture"'),
      "cardGalleryHTML supports both legacy string entries and paired { photo, alt } objects in products.images"
    );
  })();

  // Wholesale & custom bulk topic-routed contact intake
  (function testWholesaleContactIntake() {
    eq(main.normalizeContactTopic("wholesale"), "wholesale", "normalizes wholesale topic");
    eq(main.normalizeContactTopic("WHOLESALE"), "wholesale", "normalizes uppercase wholesale");
    eq(main.normalizeContactTopic("custom"), "custom", "normalizes custom topic");
    eq(main.normalizeContactTopic("bulk"), "custom", "maps bulk alias to custom topic");
    eq(main.normalizeContactTopic("general"), "general", "normalizes general topic");
    eq(
      main.normalizeContactTopic("<script>alert(1)</script>"),
      "general",
      "falls back to general for unknown/hostile topic"
    );

    const topicSel = createEl("select");
    topicSel.value = "general";
    const orgInput = createEl("input");
    const qtyInput = createEl("input");
    const bulkWrap = createEl("fieldset");
    bulkWrap.hidden = true;
    bulkWrap.querySelectorAll = () => [orgInput, qtyInput];
    const form = createEl("form");
    form.querySelector = (sel) => {
      if (sel.includes("topic")) return topicSel;
      if (sel.includes("contactBulkFields")) return bulkWrap;
      return null;
    };

    eq(
      main.syncContactTopic(form, "?topic=wholesale"),
      "wholesale",
      "syncContactTopic selects wholesale from ?topic=wholesale"
    );
    eq(topicSel.value, "wholesale", "syncContactTopic updates topic select value");
    eq(bulkWrap.hidden, false, "syncContactTopic expands bulk fields for wholesale");
    eq(orgInput.disabled, false, "syncContactTopic enables bulk inputs when visible");
    eq(
      main.getContactFallbackEmail(form),
      "wholesale@yallternativeliving.com",
      "getContactFallbackEmail returns wholesale@ when wholesale topic is active"
    );

    eq(
      main.syncContactTopic(form, "?topic=custom"),
      "custom",
      "syncContactTopic selects custom from ?topic=custom"
    );
    eq(bulkWrap.hidden, false, "syncContactTopic keeps bulk fields visible for custom");
    eq(
      main.getContactFallbackEmail(form),
      "wholesale@yallternativeliving.com",
      "getContactFallbackEmail returns wholesale@ when custom topic is active"
    );

    topicSel.value = "general";
    eq(main.syncContactTopic(form), "general", "syncContactTopic returns general when switched");
    eq(bulkWrap.hidden, true, "syncContactTopic hides bulk fields for general");
    eq(orgInput.disabled, true, "syncContactTopic disables bulk inputs when hidden");
    eq(
      main.getContactFallbackEmail(form),
      "hello@yallternativeliving.com",
      "getContactFallbackEmail returns hello@ when general topic is active"
    );

    // Custom form validation unit tests (assets/js/contact-form.js: validateContactForm)
    const makeContactForm = require("../assets/js/contact-form.js");
    const contactFormApi = makeContactForm({});
    const { validateContactForm } = contactFormApi;

    eq(
      validateContactForm(null),
      { valid: true, firstInvalid: null },
      "validateContactForm returns valid for null form"
    );

    function makeValidatedField({
      tag = "input",
      id,
      name,
      type = "text",
      value = "",
      disabled = false,
      describedBy = ""
    }) {
      const wrap = createEl("div");
      wrap.classList.add("field");
      wrap.ownerDocument = {
        createElement: (t) => {
          const node = createEl(t);
          return node;
        }
      };
      wrap.querySelector = (sel) => {
        if (sel && sel.startsWith("#")) {
          const targetId = sel.slice(1);
          return wrap.children.find((c) => c.id === targetId) || null;
        }
        return null;
      };
      wrap.removeChild = (child) => {
        const idx = wrap.children.indexOf(child);
        if (idx >= 0) wrap.children.splice(idx, 1);
        if (child) child.parentNode = null;
        return child;
      };

      const el = createEl(tag);
      el.id = id;
      el.name = name || id;
      el.type = type;
      el.value = value;
      el.disabled = disabled;
      if (describedBy) el.setAttribute("aria-describedby", describedBy);
      el.closest = (sel) => (sel === ".field" ? wrap : null);
      wrap.appendChild(el);
      return { wrap, el };
    }

    const nameField = makeValidatedField({
      id: "wholesaleName",
      name: "name",
      describedBy: "name-hint"
    });
    const emailField = makeValidatedField({
      id: "wholesaleEmail",
      name: "email",
      type: "email",
      value: "not-an-email",
      describedBy: "email-hint"
    });
    const channelField = makeValidatedField({
      tag: "select",
      id: "wholesaleRetailChannel",
      name: "retail_channel",
      value: ""
    });
    const orgField = makeValidatedField({
      id: "wholesaleOrganization",
      name: "organization",
      value: "   "
    });
    const msgField = makeValidatedField({
      tag: "textarea",
      id: "wholesaleMessage",
      name: "message",
      value: ""
    });
    const disabledField = makeValidatedField({
      id: "hiddenBulkField",
      name: "organization",
      value: "",
      disabled: true
    });

    const validationForm = createEl("form");
    const requiredControls = [
      disabledField.el,
      nameField.el,
      emailField.el,
      channelField.el,
      orgField.el,
      msgField.el
    ];
    validationForm.querySelectorAll = (sel) => (sel === "[required]" ? requiredControls : []);

    const firstPass = validateContactForm(validationForm);
    eq(
      firstPass.valid,
      false,
      "validateContactForm returns valid: false when required fields fail"
    );
    eq(
      firstPass.firstInvalid && firstPass.firstInvalid.id,
      "wholesaleName",
      "validateContactForm skips disabled required fields and picks first enabled invalid control"
    );
    eq(
      disabledField.el.getAttribute("aria-invalid"),
      null,
      "validateContactForm leaves disabled required field without aria-invalid"
    );
    eq(
      disabledField.wrap.querySelector("#hiddenBulkField-error"),
      null,
      "validateContactForm does not create error alert for disabled field"
    );

    eq(nameField.el.getAttribute("aria-invalid"), "true", "empty name sets aria-invalid=true");
    const nameErr = nameField.wrap.querySelector("#wholesaleName-error");
    assert(nameErr !== null, "empty name creates #wholesaleName-error element");
    eq(nameErr.getAttribute("role"), "alert", "name error element has role=alert");
    eq(nameErr.className, "field-error", "name error element has class field-error");
    eq(nameErr.textContent, "Please enter your name.", "empty name shows name error message");
    eq(
      nameField.el.getAttribute("aria-describedby"),
      "name-hint wholesaleName-error",
      "setFieldError preserves existing aria-describedby tokens"
    );

    eq(
      emailField.el.getAttribute("aria-invalid"),
      "true",
      "malformed email sets aria-invalid=true"
    );
    const emailErr = emailField.wrap.querySelector("#wholesaleEmail-error");
    assert(emailErr !== null, "malformed email creates #wholesaleEmail-error element");
    eq(
      emailErr.textContent,
      "Please enter a valid email address.",
      "malformed email shows email validation message"
    );
    eq(
      emailField.el.getAttribute("aria-describedby"),
      "email-hint wholesaleEmail-error",
      "malformed email preserves existing aria-describedby token"
    );

    eq(
      channelField.el.getAttribute("aria-invalid"),
      "true",
      "empty SELECT control sets aria-invalid=true"
    );
    const channelErr = channelField.wrap.querySelector("#wholesaleRetailChannel-error");
    assert(channelErr !== null, "empty SELECT creates #wholesaleRetailChannel-error element");
    eq(
      channelErr.textContent,
      "Please select an option.",
      "empty SELECT shows select-specific error message"
    );
    eq(
      channelField.el.getAttribute("aria-describedby"),
      "wholesaleRetailChannel-error",
      "SELECT without prior aria-describedby gets error id"
    );

    eq(
      orgField.wrap.querySelector("#wholesaleOrganization-error").textContent,
      "Please fill out this field.",
      "whitespace-only generic text input shows generic required message"
    );
    eq(
      msgField.wrap.querySelector("#wholesaleMessage-error").textContent,
      "Please enter a message.",
      "empty message textarea shows message-specific required message"
    );

    // Re-running validation on still-invalid fields must not duplicate tokens or alert nodes
    validateContactForm(validationForm);
    eq(
      nameField.el.getAttribute("aria-describedby"),
      "name-hint wholesaleName-error",
      "re-validating invalid field does not duplicate aria-describedby error token"
    );
    eq(
      nameField.wrap.children.filter((c) => c.id === "wholesaleName-error").length,
      1,
      "re-validating invalid field reuses existing error element"
    );

    // Fixing all fields clears aria-invalid, removes alert nodes, and restores aria-describedby
    nameField.el.value = "Clara Vance";
    emailField.el.value = "buyer@yourshop.com";
    channelField.el.value = "Online Store";
    orgField.el.value = "Blue Ridge Mercantile";
    msgField.el.value = "Interested in carrying salves.";

    const secondPass = validateContactForm(validationForm);
    eq(secondPass.valid, true, "validateContactForm returns valid: true once all fields are valid");
    eq(secondPass.firstInvalid, null, "validateContactForm returns firstInvalid: null when valid");
    eq(nameField.el.getAttribute("aria-invalid"), null, "valid name clears aria-invalid");
    eq(
      nameField.wrap.querySelector("#wholesaleName-error"),
      null,
      "valid name removes #wholesaleName-error node"
    );
    eq(
      nameField.el.getAttribute("aria-describedby"),
      "name-hint",
      "clearing error preserves pre-existing aria-describedby token"
    );
    eq(
      emailField.el.getAttribute("aria-describedby"),
      "email-hint",
      "clearing email error preserves pre-existing aria-describedby token"
    );
    eq(channelField.el.getAttribute("aria-invalid"), null, "valid SELECT clears aria-invalid");
    eq(
      channelField.wrap.querySelector("#wholesaleRetailChannel-error"),
      null,
      "valid SELECT removes error alert node"
    );
    eq(
      channelField.el.getAttribute("aria-describedby"),
      null,
      "clearing error removes aria-describedby when no other tokens remain"
    );

    const shopHtml = fsTest.readFileSync(pathTest.join(projectRoot, "shop.html"), "utf8");
    const faqHtml = fsTest.readFileSync(pathTest.join(projectRoot, "faq.html"), "utf8");
    assert(
      shopHtml.includes('href="wholesale.html"') &&
        shopHtml.includes("mailto:wholesale@yallternativeliving.com?subject="),
      "shop.html CTA links primary button to wholesale.html and secondary link to mailto:wholesale@ with subject"
    );
    assert(
      contactHtml.includes('id="topic"') &&
        contactHtml.includes('id="contactBulkFields"') &&
        contactHtml.includes('name="organization"') &&
        contactHtml.includes('name="quantity"') &&
        contactHtml.includes('name="target_date"') &&
        contactHtml.includes('name="product_interest"') &&
        contactHtml.includes("mailto:hello@yallternativeliving.com") &&
        contactHtml.includes("mailto:wholesale@yallternativeliving.com?subject="),
      "contact.html includes topic selector, optional bulk fields, and both hello@ and wholesale@ links"
    );
    assert(
      faqHtml.includes('href="wholesale.html"') &&
        faqHtml.includes("wholesale@yallternativeliving.com") &&
        !faqHtml.includes("Instagram DMs"),
      "faq.html routes custom/bulk buyers to wholesale.html and wholesale@ without Instagram DMs"
    );
  })();

  /* ---------- Lazy stylesheet loader (global-search.css / wishlist-drawer.css) ---------- */
  pendingAsync.push(
    (async function () {
      main._resetState();
      const origHead = global.document.head;
      const origQuerySelector = global.document.querySelector;
      const appended = [];
      const mockHead = {
        appendChild(node) {
          node.parentNode = mockHead;
          appended.push(node);
          return node;
        },
        removeChild(node) {
          const idx = appended.indexOf(node);
          if (idx !== -1) appended.splice(idx, 1);
          node.parentNode = null;
          return node;
        }
      };
      global.document.head = mockHead;
      global.document.querySelector = (sel) => {
        for (const node of appended) {
          if (sel.includes(node.href)) return node;
        }
        return null;
      };
      try {
        // 1. First load injects a single <link> with ?v=2.0 and deduplicates concurrent/repeat calls
        const p1 = main.loadLazyStylesheet("global-search");
        const p2 = main.loadLazyStylesheet("global-search");
        eq(p1, p2, "loadLazyStylesheet deduplicates concurrent requests");
        eq(appended.length, 1, "loadLazyStylesheet appends a single <link> element");
        eq(appended[0].rel, "stylesheet", "loadLazyStylesheet sets rel=stylesheet");
        eq(
          appended[0].href,
          "/assets/css/global-search.css?v=2.0",
          "loadLazyStylesheet sets versioned /assets/css/<name>.css?v=2.0 href"
        );
        appended[0].onload();
        await p1;
        const p3 = main.loadLazyStylesheet("global-search");
        eq(p1, p3, "loadLazyStylesheet reuses resolved promise on subsequent opens");
        eq(appended.length, 1, "loadLazyStylesheet does not inject duplicate <link> on reopen");

        // 2. Error resets cached promise, removes failed <link>, and allows retry
        const failPromise = main.loadLazyStylesheet("wishlist-drawer");
        eq(appended.length, 2, "loadLazyStylesheet appends <link> for wishlist-drawer");
        const failedLink = appended[1];
        failedLink.onerror(new Error("offline"));
        let didReject = false;
        try {
          await failPromise;
        } catch {
          didReject = true;
        }
        assert(didReject, "loadLazyStylesheet rejects when stylesheet fails to load");
        eq(appended.length, 1, "loadLazyStylesheet removes failed <link> from DOM on error");

        const retryPromise = main.loadLazyStylesheet("wishlist-drawer");
        assert(
          retryPromise !== failPromise,
          "loadLazyStylesheet creates a fresh promise on retry after error"
        );
        eq(appended.length, 2, "loadLazyStylesheet re-injects <link> on retry");
        appended[1].onload();
        await retryPromise;

        // 3. Absolute href (/assets/css/gift-card.css) inside openGiftModal:
        //    loads stylesheet before showModal(), deduplicates repeat opens, and focuses preset
        const origUtils = global.window.YL_UTILS;
        const origInitGiftCard = global.window.YL_INIT_GIFT_CARD;
        let hydrateCalls = 0;
        let initGiftCardCalls = 0;
        let presetFocusCalls = 0;
        let showModalCalls = 0;
        const mockPreset = {
          focus() {
            presetFocusCalls++;
          }
        };
        const mockModal = {
          open: false,
          scrollTop: 42,
          showModal() {
            showModalCalls++;
            this.open = true;
          },
          querySelector(sel) {
            if (sel === "[data-amount]") return mockPreset;
            return null;
          }
        };
        global.window.YL_UTILS = {
          hydrateDialog() {
            hydrateCalls++;
          }
        };
        global.window.YL_INIT_GIFT_CARD = () => {
          initGiftCardCalls++;
        };
        try {
          const opener = { id: "giftCardCta" };
          const openPromise = main.openGiftModal(opener, mockModal);
          eq(appended.length, 3, "openGiftModal injects /assets/css/gift-card.css <link>");
          eq(
            appended[2].href,
            "/assets/css/gift-card.css",
            "openGiftModal requests absolute /assets/css/gift-card.css href"
          );
          eq(showModalCalls, 0, "openGiftModal waits for gift-card.css before calling showModal()");
          appended[2].onload();
          await openPromise;
          eq(showModalCalls, 1, "openGiftModal calls showModal() after gift-card.css loads");
          eq(hydrateCalls, 1, "openGiftModal hydrates the dialog template");
          eq(initGiftCardCalls, 1, "openGiftModal initializes the gift card widget");
          eq(mockModal._ylOpener, opener, "openGiftModal records opener for focus restore");
          eq(mockModal._ylCartHandoff, false, "openGiftModal resets _ylCartHandoff flag");
          await new Promise((r) => setTimeout(r, 70));
          eq(
            presetFocusCalls,
            1,
            "openGiftModal focuses the first [data-amount] preset after opening"
          );
          eq(mockModal.scrollTop, 0, "openGiftModal resets modal scrollTop to 0 after opening");

          // Reopen reuses the existing /assets/css/gift-card.css <link> without duplicating it
          mockModal.open = false;
          await main.openGiftModal(null, mockModal);
          eq(
            appended.length,
            3,
            "openGiftModal does not inject duplicate gift-card.css <link> on reopen"
          );
          eq(showModalCalls, 2, "openGiftModal opens cleanly on subsequent calls");

          // 4. Transient CSS fetch failure still opens the functional dialog gracefully
          main._resetState();
          appended.length = 0;
          mockModal.open = false;
          const failOpenPromise = main.openGiftModal(opener, mockModal);
          eq(appended.length, 1, "openGiftModal injects gift-card.css <link> on fresh state");
          appended[0].onerror(new Error("network down"));
          await failOpenPromise;
          eq(
            showModalCalls,
            3,
            "openGiftModal still calls showModal() when gift-card.css fails to load"
          );
          eq(
            appended.length,
            0,
            "failed gift-card.css <link> is removed so future opens can retry"
          );
        } finally {
          global.window.YL_UTILS = origUtils;
          global.window.YL_INIT_GIFT_CARD = origInitGiftCard;
        }

        // 5. HTML contract: shop.html omits eager gift-card.css link while keeping CMS preview rule;
        //    products/yallternative-gift-card.html keeps its eager link.
        const shopHtml = fsTest.readFileSync(pathTest.join(projectRoot, "shop.html"), "utf8");
        const giftPdpHtml = fsTest.readFileSync(
          pathTest.join(projectRoot, "products/yallternative-gift-card.html"),
          "utf8"
        );
        assert(
          !/<link[^>]+gift-card\.css/i.test(shopHtml),
          "shop.html does not eagerly link gift-card.css in document head"
        );
        assert(
          shopHtml.includes("/*YL:shop.giftCardImage*/") && shopHtml.includes(".gift-card-preview"),
          "shop.html preserves inline .gift-card-preview CMS background rule"
        );
        assert(
          giftPdpHtml.includes('<link rel="stylesheet" href="/assets/css/gift-card.css">'),
          "products/yallternative-gift-card.html keeps eager /assets/css/gift-card.css link"
        );
      } finally {
        global.document.head = origHead;
        global.document.querySelector = origQuerySelector;
        main._resetState();
      }
    })()
  );

  /* Shop-card .card-ingredients toggle: allergen badges & glossary disclosures. */
  await (async () => {
    const origProducts = global.window.YL_PRODUCTS;
    const origGlossary = global.window.YL_INGREDIENT_GLOSSARY;
    const origDocListeners = {};
    try {
      const sampleTopical = {
        id: "test-salve-gloss",
        name: "Test Salve",
        category: "salves",
        ingredients: ["Sweet Almond Oil", "Beeswax (Cera alba)", "Mystery Herb"]
      };
      const sampleMaterial = {
        id: "test-potion-gloss",
        name: "Test Spell Bottle",
        category: "potions",
        ingredients: ["Beeswax (Cera alba)", "Glass"]
      };
      global.window.YL_PRODUCTS = { products: [sampleTopical, sampleMaterial] };
      global.window.YL_INGREDIENT_GLOSSARY = {
        allergens: { "tree-nuts": "Tree Nut", beeswax: "Beeswax" },
        items: {
          "sweet almond oil": { a: ["tree-nuts"], n: "Nut-derived carrier oil." },
          "beeswax (cera alba)": { a: ["beeswax"], n: "Natural honeycomb wax." },
          glass: { n: "Clear vessel material." }
        }
      };
      const makeDetails = (pid) => {
        let html = "";
        return {
          open: true,
          classList: { contains: (c) => c === "card-ingredients" },
          querySelector: (s) => (s === "ul" && html.includes("<ul") ? {} : null),
          getAttribute: (k) => (k === "data-ingredients-for" ? pid : null),
          closest: () => null,
          insertAdjacentHTML: (_pos, markup) => {
            html += markup;
          },
          getHtml: () => html
        };
      };
      // Trigger the registered capture-phase toggle listener via document.dispatchEvent if wired,
      // or re-require main.js's listener capture safely.
      let toggleHandler = null;
      const origAdd = global.document.addEventListener;
      global.document.addEventListener = function (type, fn, opts) {
        if (type === "toggle") toggleHandler = fn;
        return origAdd.call(this, type, fn, opts);
      };
      const mainPath = require.resolve("../assets/js/main.js");
      delete require.cache[mainPath];
      require(mainPath);
      global.document.addEventListener = origAdd;
      assert(
        typeof toggleHandler === "function",
        "main.js registers .card-ingredients toggle handler"
      );

      const topicalEl = makeDetails(sampleTopical.id);
      toggleHandler({ target: topicalEl });
      const topicalHtml = topicalEl.getHtml();
      assert(
        topicalHtml.includes('data-allergen="tree-nuts"') && topicalHtml.includes(">Tree Nut<"),
        "topical card-ingredients renders Tree Nut allergen badge"
      );
      assert(
        topicalHtml.includes("Beeswax (Cera alba)") && topicalHtml.includes("ing-glossary"),
        "topical card-ingredients preserves INCI verbatim and renders glossary disclosure"
      );
      assert(
        topicalHtml.includes("<li>Mystery Herb</li>"),
        "unmatched ingredient falls back to plain <li>"
      );

      const matEl = makeDetails(sampleMaterial.id);
      toggleHandler({ target: matEl });
      const matHtml = matEl.getHtml();
      assert(
        !matHtml.includes("ing-badge--allergen"),
        "potions/Materials card-ingredients emits zero allergen badges"
      );

      delete global.window.YL_INGREDIENT_GLOSSARY;
      const fallbackEl = makeDetails(sampleTopical.id);
      toggleHandler({ target: fallbackEl });
      const fallbackHtml = fallbackEl.getHtml();
      assert(
        fallbackHtml.includes("<li>Sweet Almond Oil</li>") && !fallbackHtml.includes("ing-badge"),
        "missing ingredientGlossary falls back cleanly to plain <li> list"
      );
    } finally {
      void origDocListeners;
      global.window.YL_PRODUCTS = origProducts;
      if (origGlossary === undefined) delete global.window.YL_INGREDIENT_GLOSSARY;
      else global.window.YL_INGREDIENT_GLOSSARY = origGlossary;
    }
  })();

  // --- Direct Node VM runtime unit tests: assets/js/mobile-nav.js & assets/js/newsletter-signup.js ---
  pendingAsync.push(
    (async () => {
      const vm = require("vm");
      const mobileNavSrc = fsTest.readFileSync(
        pathTest.join(projectRoot, "assets/js/mobile-nav.js"),
        "utf8"
      );
      const newsletterSrc = fsTest.readFileSync(
        pathTest.join(projectRoot, "assets/js/newsletter-signup.js"),
        "utf8"
      );

      const flush = () =>
        new Promise((resolve) => setImmediate(() => Promise.resolve().then(resolve)));

      function makeVmDom() {
        const docListeners = Object.create(null);
        const winListeners = Object.create(null);
        const vvListeners = Object.create(null);
        const storage = new Map();

        function makeEl(tagName) {
          const tag = String(tagName || "div").toUpperCase();
          const attrs = Object.create(null);
          const classes = new Set();
          const listeners = Object.create(null);
          const styleProps = Object.create(null);
          const el = {
            tagName: tag,
            nodeName: tag,
            nodeType: 1,
            parentNode: null,
            children: [],
            childNodes: [],
            _textContent: "",
            get textContent() {
              return this._textContent;
            },
            set textContent(v) {
              this._textContent = String(v == null ? "" : v);
              this.children.length = 0;
              this.childNodes.length = 0;
            },
            innerHTML: "",
            value: "",
            href: "",
            id: "",
            name: "",
            type: "",
            selected: false,
            disabled: false,
            removed: false,
            focused: 0,
            focusArgs: [],
            style: {
              minHeight: "",
              maxHeight: "",
              setProperty(k, v) {
                styleProps[k] = String(v);
              },
              getPropertyValue(k) {
                return styleProps[k] || "";
              }
            },
            get nextSibling() {
              if (!this.parentNode) return null;
              const idx = this.parentNode.children.indexOf(this);
              return idx >= 0 ? this.parentNode.children[idx + 1] || null : null;
            },
            get className() {
              return [...classes].join(" ");
            },
            set className(v) {
              classes.clear();
              String(v || "")
                .split(/\s+/)
                .filter(Boolean)
                .forEach((c) => classes.add(c));
            },
            classList: {
              add: (...cs) => cs.forEach((c) => classes.add(c)),
              remove: (...cs) => cs.forEach((c) => classes.delete(c)),
              contains: (c) => classes.has(c),
              toggle: (c, force) => {
                const on = force !== undefined ? !!force : !classes.has(c);
                if (on) classes.add(c);
                else classes.delete(c);
                return on;
              }
            },
            setAttribute(k, v) {
              const key = String(k);
              const val = String(v);
              attrs[key] = val;
              if (key === "id") this.id = val;
              if (key === "class") this.className = val;
              if (key === "href") this.href = val;
              if (key === "name") this.name = val;
              if (key === "type") this.type = val;
            },
            getAttribute(k) {
              if (k === "href" && this.href) return this.href;
              if (k === "id" && this.id) return this.id;
              if (k === "name" && this.name) return this.name;
              if (k === "type" && this.type) return this.type;
              return Object.hasOwn(attrs, k) ? attrs[k] : null;
            },
            hasAttribute(k) {
              return Object.hasOwn(attrs, k);
            },
            removeAttribute(k) {
              delete attrs[k];
            },
            appendChild(child) {
              if (child && child.parentNode && child.parentNode !== this) {
                child.parentNode.removeChild(child);
              }
              if (child) child.parentNode = this;
              this.children.push(child);
              this.childNodes.push(child);
              return child;
            },
            insertBefore(child, ref) {
              if (child && child.parentNode && child.parentNode !== this) {
                child.parentNode.removeChild(child);
              }
              if (child) child.parentNode = this;
              const idx = ref ? this.children.indexOf(ref) : -1;
              if (idx === -1) {
                this.children.push(child);
                this.childNodes.push(child);
              } else {
                this.children.splice(idx, 0, child);
                this.childNodes.splice(idx, 0, child);
              }
              return child;
            },
            removeChild(child) {
              const idx = this.children.indexOf(child);
              if (idx !== -1) this.children.splice(idx, 1);
              const cidx = this.childNodes.indexOf(child);
              if (cidx !== -1) this.childNodes.splice(cidx, 1);
              if (child) child.parentNode = null;
              return child;
            },
            remove() {
              this.removed = true;
              if (this.parentNode) this.parentNode.removeChild(this);
            },
            addEventListener(type, fn) {
              (listeners[type] = listeners[type] || []).push(fn);
            },
            dispatchEvent(ev) {
              const event = typeof ev === "string" ? { type: ev } : ev || {};
              event.target = event.target || this;
              for (const fn of (listeners[event.type] || []).slice()) {
                fn.call(this, event);
              }
              return true;
            },
            contains(other) {
              let cur = other;
              while (cur) {
                if (cur === this) return true;
                cur = cur.parentNode;
              }
              return false;
            },
            matches(sel) {
              return matchesSel(this, sel);
            },
            closest(sel) {
              let cur = this;
              while (cur) {
                if (matchesSel(cur, sel)) return cur;
                cur = cur.parentNode;
              }
              return null;
            },
            querySelector(sel) {
              return queryAll(this, sel)[0] || null;
            },
            querySelectorAll(sel) {
              return queryAll(this, sel);
            },
            focus(arg) {
              this.focused++;
              this.focusArgs.push(arg);
            },
            getBoundingClientRect() {
              return { top: 0, left: 0, right: 390, bottom: 64, width: 390, height: 64.4 };
            }
          };
          return el;
        }

        function matchesPart(el, part) {
          if (!el || el.nodeType !== 1) return false;
          const s = part.trim();
          if (!s) return false;
          if (s.startsWith("#")) return el.id === s.slice(1);
          if (s.startsWith(".")) return el.classList.contains(s.slice(1));
          const attrEnds = /^([a-z]+)?\[([a-z_-]+)\$=["']([^"']+)["']\]$/i.exec(s);
          if (attrEnds) {
            const [, tag, attr, suffix] = attrEnds;
            if (tag && el.tagName !== tag.toUpperCase()) return false;
            return String(el.getAttribute(attr) || "").endsWith(suffix);
          }
          const attrEq = /^([a-z]+)?\[([a-z_-]+)=["']([^"']+)["']\]$/i.exec(s);
          if (attrEq) {
            const [, tag, attr, expected] = attrEq;
            if (tag && el.tagName !== tag.toUpperCase()) return false;
            return String(el.getAttribute(attr) || "") === expected;
          }
          return el.tagName === s.toUpperCase();
        }

        function matchesSel(el, sel) {
          return String(sel || "")
            .split(",")
            .some((part) => matchesPart(el, part));
        }

        function walk(rootNode, fn) {
          for (const child of rootNode.children || []) {
            if (child && child.nodeType === 1) {
              fn(child);
              walk(child, fn);
            }
          }
        }

        function queryAll(rootNode, sel) {
          const out = [];
          walk(rootNode, (el) => {
            if (matchesSel(el, sel)) out.push(el);
          });
          return out;
        }

        const documentElement = makeEl("html");
        documentElement.clientHeight = 700;
        const body = makeEl("body");
        documentElement.appendChild(body);

        const doc = {
          documentElement,
          body,
          createElement: (tag) => makeEl(tag),
          createTextNode: (text) => ({ nodeType: 3, textContent: String(text || "") }),
          addEventListener(type, fn) {
            (docListeners[type] = docListeners[type] || []).push(fn);
          },
          dispatchEvent(ev) {
            const event = typeof ev === "string" ? { type: ev } : ev || {};
            for (const fn of (docListeners[event.type] || []).slice()) {
              fn.call(doc, event);
            }
            return true;
          },
          querySelector: (sel) => queryAll(documentElement, sel)[0] || null,
          querySelectorAll: (sel) => queryAll(documentElement, sel)
        };

        const visualViewport = {
          height: 800,
          addEventListener(type, fn) {
            (vvListeners[type] = vvListeners[type] || []).push(fn);
          },
          dispatchEvent(type) {
            for (const fn of (vvListeners[type] || []).slice()) fn();
          }
        };

        const localStorageMock = {
          getItem: (k) => (storage.has(k) ? storage.get(k) : null),
          setItem: (k, v) => storage.set(k, String(v)),
          removeItem: (k) => storage.delete(k)
        };

        const win = {
          document: doc,
          innerHeight: 760,
          visualViewport,
          localStorage: localStorageMock,
          getComputedStyle: () => ({ borderBottomWidth: "1px" }),
          addEventListener(type, fn) {
            (winListeners[type] = winListeners[type] || []).push(fn);
          },
          dispatchEvent(type) {
            for (const fn of (winListeners[type] || []).slice()) fn();
          }
        };
        win.window = win;
        win.globalThis = win;

        const ctx = vm.createContext({
          window: win,
          document: doc,
          localStorage: localStorageMock,
          globalThis: win,
          Promise
        });

        return { ctx, win, doc, storage, visualViewport, makeEl };
      }

      // === 1. assets/js/mobile-nav.js runtime unit tests ===
      {
        const env = makeVmDom();
        vm.runInContext(mobileNavSrc, env.ctx, { filename: "mobile-nav.js" });
        assert(
          typeof env.win.YL_MOBILE_NAV === "function",
          "mobile-nav.js attaches YL_MOBILE_NAV factory to window"
        );

        const header = env.makeEl("header");
        let headerRect = { height: 64.4, bottom: 64 };
        header.getBoundingClientRect = () => headerRect;
        const navToggle = env.makeEl("button");
        navToggle.className = "nav-toggle";
        const navLinks = env.makeEl("ul");
        navLinks.className = "nav-links";
        const shopLi = env.makeEl("li");
        const shopA = env.makeEl("a");
        shopA.href = "/shop.html";
        shopA.textContent = "Shop";
        shopLi.appendChild(shopA);
        navLinks.appendChild(shopLi);
        header.appendChild(navToggle);
        header.appendChild(navLinks);
        env.doc.body.appendChild(header);

        const mqListeners = [];
        const navMQ = {
          matches: true,
          addEventListener(type, fn) {
            if (type === "change") mqListeners.push(fn);
          },
          triggerChange() {
            mqListeners.slice().forEach((fn) => fn());
          }
        };

        let activeTheme = "dark";
        const appliedThemes = [];
        const siblingInertCalls = [];
        const focusQuietlyCalls = [];
        const restoreOpenerCalls = [];
        const trapTabCalls = [];
        const translateTreeCalls = [];
        let activeTranslatorLang = "es";
        let langResolvers = [];

        env.win.YL_TRANSLATOR = {
          LANGUAGES: [
            { code: "en", name: "English" },
            { code: "es", name: "Español" }
          ],
          getCurrentLanguage: () => activeTranslatorLang,
          setLanguage: (code) =>
            new Promise((resolve, reject) => {
              langResolvers.push({ code, resolve, reject });
            }),
          translateTree: (el, lang) => translateTreeCalls.push({ el, lang })
        };

        let currentLabel = "Navegación principal";
        const ctrl = env.win.YL_MOBILE_NAV({
          navToggle,
          navLinks,
          navMQ,
          a11y: {
            setSiblingsInert: (...args) => siblingInertCalls.push(args),
            focusQuietly: (el) => focusQuietlyCalls.push(el),
            restoreOpener: (el) => restoreOpenerCalls.push(el)
          },
          tr: (_k, _v, fb) => currentLabel || fb,
          svgAttrs: 'viewBox="0 0 24 24"',
          currentTheme: () => activeTheme,
          applyTheme: (next) => {
            activeTheme = next;
            appliedThemes.push(next);
          },
          rootAbsLink: (p) => "/" + p,
          trapDialogTabFocus: (...args) => trapTabCalls.push(args)
        });

        // Secondary links, shop category chips, preferences controls, and initial non-en translateTree
        const shopCats = navLinks.querySelector(".nav-shop-cats");
        assert(!!shopCats, "mobile-nav inserts .nav-shop-cats chips after Shop link");
        eq(shopCats.querySelectorAll("a").length, 5, "mobile-nav creates 5 category chips");
        eq(
          shopCats.querySelector("a").href,
          "/shop.html#salves",
          "mobile-nav resolves chip hrefs via rootAbsLink"
        );
        eq(
          translateTreeCalls.length,
          1,
          "mobile-nav translates injected secondary links when activeLang !== 'en'"
        );
        eq(translateTreeCalls[0].lang, "es", "mobile-nav passes activeLang to translateTree");

        // syncNavInert when closed on mobile
        ctrl.syncNavInert();
        assert(navLinks.hasAttribute("inert"), "syncNavInert sets inert when closed on mobile");
        eq(navLinks.getAttribute("aria-label"), null, "syncNavInert clears aria-label when closed");
        eq(
          env.doc.documentElement.classList.contains("nav-open"),
          false,
          "syncNavSheet clears nav-open class when closed"
        );
        eq(navLinks.style.minHeight, "", "syncNavSheet clears minHeight when closed");

        // toggle() opens drawer, syncs inert + viewport sizing, focuses first link
        ctrl.toggle();
        assert(navLinks.classList.contains("open"), "toggle() adds .open class");
        eq(navToggle.getAttribute("aria-expanded"), "true", "toggle() sets aria-expanded=true");
        eq(navToggle.getAttribute("aria-label"), "Close menu", "toggle() sets Close menu label");
        assert(
          navToggle.innerHTML.includes('x1="18"'),
          "toggle() renders close SVG icon when open"
        );
        assert(!navLinks.hasAttribute("inert"), "toggle() removes inert when open");
        eq(
          navLinks.getAttribute("data-i18n-aria-label"),
          "nav.mainNavigation",
          "syncNavInert sets data-i18n-aria-label when modal open"
        );
        eq(
          navLinks.getAttribute("aria-label"),
          "Navegación principal",
          "syncNavInert sets translated aria-label when modal open"
        );
        eq(
          navLinks.__ylOriginalAriaLabel,
          "Main Navigation",
          "syncNavInert records original label"
        );
        assert(
          env.doc.documentElement.classList.contains("nav-open"),
          "syncNavSheet adds nav-open class when open"
        );
        eq(
          env.doc.documentElement.style.getPropertyValue("--header-h"),
          "64px",
          "syncNavSheet sets rounded --header-h CSS variable"
        );
        eq(
          navLinks.style.minHeight,
          "737px",
          "syncNavSheet computes minHeight from visualViewport - headerRect.bottom + border"
        );
        eq(navLinks.style.maxHeight, "737px", "syncNavSheet computes matching maxHeight");
        eq(focusQuietlyCalls.length, 1, "toggle() focuses first link via a11y.focusQuietly");
        assert(focusQuietlyCalls[0] === shopA, "toggle() focuses the first <a> in navLinks");
        assert(
          siblingInertCalls[siblingInertCalls.length - 1][0] === true,
          "syncNavInert marks siblings inert when modal open"
        );

        // visualViewport resize & syncOpenNavSheet update room; room <= 120 leaves sizing intact
        env.visualViewport.height = 600;
        env.visualViewport.dispatchEvent("resize");
        eq(navLinks.style.minHeight, "537px", "visualViewport resize recalculates sheet height");

        env.visualViewport.height = 500;
        ctrl.syncOpenNavSheet();
        eq(navLinks.style.minHeight, "437px", "syncOpenNavSheet updates height while open");

        env.visualViewport.height = 150;
        env.win.dispatchEvent("resize");
        eq(
          navLinks.style.minHeight,
          "437px",
          "syncNavSheet does not shrink minHeight when room <= 120"
        );
        env.visualViewport.height = 800;

        // Tab trapping while open on mobile
        const tabEv = { type: "keydown", key: "Tab" };
        env.doc.dispatchEvent(tabEv);
        eq(trapTabCalls.length, 1, "Tab keydown invokes trapDialogTabFocus while open on mobile");
        assert(trapTabCalls[0][1] === navLinks, "trapDialogTabFocus receives navLinks");
        assert(
          trapTabCalls[0][2].extraStops[0] === navToggle,
          "trapDialogTabFocus includes navToggle in extraStops"
        );

        // Theme preference toggle
        const mobileThemeBtn = navLinks.querySelector("#mobileThemeToggle");
        assert(!!mobileThemeBtn, "mobile-nav creates #mobileThemeToggle");
        mobileThemeBtn.dispatchEvent({ type: "click" });
        eq(activeTheme, "light", "mobileThemeToggle switches theme from dark to light");
        eq(env.storage.get("yl-theme"), "light", "mobileThemeToggle persists yl-theme");
        eq(appliedThemes[0], "light", "mobileThemeToggle calls applyTheme");

        // Language select with async YL_TRANSLATOR (stale request guard + rejection revert)
        const langSelect = navLinks.querySelector("#mobileLangSelect");
        assert(!!langSelect, "mobile-nav creates #mobileLangSelect");
        langSelect.value = "en";
        langSelect.dispatchEvent({ type: "change" });
        langSelect.value = "es";
        langSelect.dispatchEvent({ type: "change" });
        eq(langResolvers.length, 2, "langSelect change invokes YL_TRANSLATOR.setLanguage");
        // Resolve stale first request after second started -> must be ignored
        langResolvers[0].resolve("en");
        await flush();
        eq(langSelect.value, "es", "stale setLanguage resolution does not clobber newer choice");
        // Reject second request -> reverts to getCurrentLanguage()
        activeTranslatorLang = "en";
        langResolvers[1].reject(new Error("locale load failed"));
        await flush();
        eq(
          langSelect.value,
          "en",
          "rejected setLanguage reverts select.value to getCurrentLanguage()"
        );

        // yl-language-changed event updates select and refreshes modal aria-label
        currentLabel = "Main Navigation EN";
        env.doc.dispatchEvent({ type: "yl-language-changed", detail: { lang: "es" } });
        eq(langSelect.value, "es", "yl-language-changed updates mobileLangSelect value");
        eq(
          navLinks.getAttribute("aria-label"),
          "Main Navigation EN",
          "yl-language-changed refreshes aria-label while mobile nav is open"
        );

        // Escape closes with focus restore
        env.doc.dispatchEvent({ type: "keydown", key: "Escape" });
        assert(!navLinks.classList.contains("open"), "Escape closes mobile nav");
        eq(navToggle.getAttribute("aria-expanded"), "false", "closeNav sets aria-expanded=false");
        eq(navToggle.getAttribute("aria-label"), "Open menu", "closeNav resets aria-label");
        eq(restoreOpenerCalls.length, 1, "Escape calls closeNav(true) and restores focus");

        // Re-open, outside click closes without focus restore
        ctrl.toggle();
        const outsideEl = env.makeEl("div");
        env.doc.body.appendChild(outsideEl);
        env.doc.dispatchEvent({ type: "click", target: outsideEl });
        assert(!navLinks.classList.contains("open"), "outside click closes mobile nav");
        eq(restoreOpenerCalls.length, 1, "outside click closes without restoring opener focus");

        // Re-open, clicking nav link closes without focus restore
        ctrl.toggle();
        shopA.dispatchEvent({ type: "click" });
        assert(!navLinks.classList.contains("open"), "clicking nav link closes mobile nav");
        eq(restoreOpenerCalls.length, 1, "nav link click closes without restoring opener focus");

        // Re-open, switching navMQ to desktop auto-closes without focus restore
        ctrl.toggle();
        navMQ.matches = false;
        navMQ.triggerChange();
        assert(!navLinks.classList.contains("open"), "switching to desktop closes open mobile nav");
        assert(!navLinks.hasAttribute("inert"), "desktop viewport clears inert on navLinks");
        eq(restoreOpenerCalls.length, 1, "desktop breakpoint transition does not restore focus");

        // Fallback focus paths when a11y helpers are absent + localStorage lang fallback
        const env2 = makeVmDom();
        vm.runInContext(mobileNavSrc, env2.ctx, { filename: "mobile-nav.js" });
        const t2 = env2.makeEl("button");
        const l2 = env2.makeEl("ul");
        const li2 = env2.makeEl("li");
        const a2 = env2.makeEl("a");
        a2.href = "/about.html";
        let throwOnce = true;
        a2.focus = function (opt) {
          if (throwOnce && opt && opt.preventScroll) {
            throwOnce = false;
            throw new Error("options unsupported");
          }
          this.focused++;
        };
        li2.appendChild(a2);
        l2.appendChild(li2);
        env2.doc.body.appendChild(t2);
        env2.doc.body.appendChild(l2);
        const ctrl2 = env2.win.YL_MOBILE_NAV({
          navToggle: t2,
          navLinks: l2,
          navMQ: { matches: true, addEventListener: () => {} },
          a11y: null,
          tr: (_k, _v, fb) => fb,
          svgAttrs: "",
          currentTheme: () => "light",
          applyTheme: () => {},
          rootAbsLink: (p) => "/" + p,
          trapDialogTabFocus: () => {}
        });
        ctrl2.toggle();
        eq(a2.focused, 1, "toggle() falls back to plain firstLink.focus() if preventScroll throws");
        ctrl2.toggle();
        eq(t2.focused, 1, "closeNav(true) falls back to navToggle.focus() when a11y is absent");
        const langSelect2 = l2.querySelector("#mobileLangSelect");
        langSelect2.value = "es";
        langSelect2.dispatchEvent({ type: "change" });
        eq(
          env2.storage.get("yl-lang"),
          "es",
          "mobileLangSelect falls back to localStorage when YL_TRANSLATOR is absent"
        );
      }

      // === 2. assets/js/newsletter-signup.js runtime unit tests ===
      {
        const env = makeVmDom();
        vm.runInContext(newsletterSrc, env.ctx, { filename: "newsletter-signup.js" });
        assert(
          typeof env.win.YL_NEWSLETTER_SIGNUP === "function",
          "newsletter-signup.js attaches YL_NEWSLETTER_SIGNUP factory to window"
        );

        let nextFetchImpl = () =>
          Promise.resolve({ ok: true, status: 200, isJson: true, data: {} });
        const fetchCalls = [];
        const fallbackCalls = [];
        const focusConfirmCalls = [];

        const signup = env.win.YL_NEWSLETTER_SIGNUP({
          tr: (key, _vars, fb) => `[${key}] ${fb}`,
          callFetchWithTimeoutJson: (url, opts) => {
            fetchCalls.push({ url, opts });
            return nextFetchImpl(url, opts);
          },
          showFormFallback: (form, msg, mail) => fallbackCalls.push({ form, msg, mail }),
          focusConfirmation: (el) => focusConfirmCalls.push(el)
        });

        function buildNewsletterForm(action = "/api/newsletter-signup", withGlyph = true) {
          const box = env.makeEl("div");
          box.className = "footer-signup";
          const form = env.makeEl("form");
          form.action = action;
          form.setAttribute("action", action);
          const email = env.makeEl("input");
          email.setAttribute("name", "email_address");
          email.setAttribute("type", "email");
          email.value = "  reader@example.com  ";
          const hp = env.makeEl("input");
          hp.setAttribute("name", "footer_website");
          hp.value = "";
          const btn = env.makeEl("button");
          btn.setAttribute("type", "submit");
          btn.textContent = "Join the List";
          const oldNote = env.makeEl("p");
          oldNote.className = "form-fallback-note";
          form.appendChild(email);
          form.appendChild(hp);
          form.appendChild(btn);
          form.appendChild(oldNote);

          const confirmEl = env.makeEl("p");
          confirmEl.className = "footer-signup-confirm";
          if (withGlyph) {
            const glyph = env.makeEl("span");
            glyph.className = "glyph";
            glyph.textContent = "✦";
            confirmEl.appendChild(glyph);
          }
          box.appendChild(form);
          box.appendChild(confirmEl);
          env.doc.body.appendChild(box);
          return { box, form, hp, btn, oldNote, confirmEl };
        }

        // 1. Placeholder action fallback (zero fetch calls)
        {
          const { form, hp } = buildNewsletterForm("https://app.kit.com/YOUR_KIT_FORM_ACTION_URL");
          signup.handleSubmit(form, hp);
          eq(fetchCalls.length, 0, "placeholder Kit action does not call fetch");
          eq(fallbackCalls.length, 1, "placeholder Kit action shows fallback note");
          assert(
            /isn't connected yet/i.test(fallbackCalls[0].msg),
            "placeholder fallback explains newsletter is not connected"
          );
          eq(
            fallbackCalls[0].mail,
            "hello@yallternativeliving.com",
            "placeholder fallback includes hello@ mailto"
          );
        }

        // 2. invalid_email error restores button and shows invalid_email copy without mailto
        {
          fallbackCalls.length = 0;
          const { form, hp, btn } = buildNewsletterForm();
          nextFetchImpl = () =>
            Promise.resolve({
              ok: false,
              status: 400,
              isJson: true,
              data: { code: "invalid_email", error: "Please enter a real email." }
            });
          signup.handleSubmit(form, hp);
          await flush();
          eq(btn.disabled, false, "invalid_email restores submit button enabled state");
          eq(btn.textContent, "Join the List", "invalid_email restores submit button label");
          eq(fallbackCalls.length, 1);
          assert(
            fallbackCalls[0].msg.includes("[footer.signupInvalidEmail]"),
            "invalid_email uses footer.signupInvalidEmail copy"
          );
          eq(fallbackCalls[0].mail, undefined, "invalid_email does not attach mailto fallback");
        }

        // 3. 429 rate limiting restores button and shows rate-limit copy without mailto
        {
          fallbackCalls.length = 0;
          const { form, hp, btn } = buildNewsletterForm();
          nextFetchImpl = () =>
            Promise.resolve({
              ok: false,
              status: 429,
              isJson: true,
              data: { code: "rate_limited" }
            });
          signup.handleSubmit(form, hp);
          await flush();
          eq(btn.disabled, false, "429 restores submit button");
          eq(btn.textContent, "Join the List", "429 restores button label");
          assert(
            fallbackCalls[0].msg.includes("[footer.signupRateLimited]"),
            "429 uses footer.signupRateLimited copy"
          );
          eq(fallbackCalls[0].mail, undefined, "429 does not attach mailto fallback");
        }

        // 4. Generic 4xx (non-service_unavailable) vs 5xx mailto fallback
        {
          fallbackCalls.length = 0;
          const f4xx = buildNewsletterForm();
          nextFetchImpl = () =>
            Promise.resolve({
              ok: false,
              status: 422,
              isJson: true,
              data: { code: "bad_request", error: "Email domain rejected." }
            });
          signup.handleSubmit(f4xx.form, f4xx.hp);
          await flush();
          eq(f4xx.btn.disabled, false, "4xx restores button");
          eq(fallbackCalls[0].msg, "Email domain rejected.", "4xx surfaces serverError copy");
          eq(fallbackCalls[0].mail, undefined, "4xx omits mailto fallback");

          fallbackCalls.length = 0;
          const f5xx = buildNewsletterForm();
          nextFetchImpl = () =>
            Promise.resolve({
              ok: false,
              status: 503,
              isJson: true,
              data: { code: "service_unavailable", error: "Upstream down" }
            });
          signup.handleSubmit(f5xx.form, f5xx.hp);
          await flush();
          eq(f5xx.btn.disabled, false, "5xx restores button");
          assert(
            fallbackCalls[0].msg.includes("[footer.signupUnavailable]"),
            "5xx uses footer.signupUnavailable copy"
          );
          eq(
            fallbackCalls[0].mail,
            "hello@yallternativeliving.com",
            "5xx includes mailto fallback"
          );
        }

        // 5. welcomeDelivery === "queued" confirmation DOM updates (with and without .glyph)
        {
          focusConfirmCalls.length = 0;
          const withGlyph = buildNewsletterForm("/api/newsletter-signup", true);
          nextFetchImpl = () =>
            Promise.resolve({
              ok: true,
              status: 200,
              isJson: true,
              data: { ok: true, welcomeDelivery: "queued" }
            });
          signup.handleSubmit(withGlyph.form, withGlyph.hp);
          await flush();
          eq(
            withGlyph.oldNote.removed,
            true,
            "successful signup removes prior .form-fallback-note"
          );
          assert(
            withGlyph.box.classList.contains("is-subscribed"),
            "successful signup adds is-subscribed class"
          );
          eq(
            withGlyph.confirmEl.childNodes.length,
            2,
            "queued confirmation preserves .glyph and appends text node"
          );
          assert(
            withGlyph.confirmEl.childNodes[0].classList.contains("glyph"),
            "first child in queued confirmation remains .glyph"
          );
          assert(
            withGlyph.confirmEl.childNodes[1].textContent.includes("[footer.signupQueued]"),
            "second child in queued confirmation has queued copy"
          );
          assert(
            focusConfirmCalls[0] === withGlyph.confirmEl,
            "focusConfirmation receives confirmEl"
          );

          const noGlyph = buildNewsletterForm("/api/newsletter-signup", false);
          signup.handleSubmit(noGlyph.form, noGlyph.hp);
          await flush();
          assert(
            noGlyph.confirmEl.textContent.includes("[footer.signupQueued]"),
            "queued confirmation without .glyph sets confirmEl.textContent directly"
          );
        }

        // 6. Network error restores disabled button and shows network fallback with mailto
        {
          fallbackCalls.length = 0;
          const { form, hp, btn } = buildNewsletterForm();
          let rejectFetch;
          nextFetchImpl = () =>
            new Promise((_res, rej) => {
              rejectFetch = rej;
            });
          signup.handleSubmit(form, hp);
          eq(btn.disabled, true, "in-flight newsletter submit disables submit button");
          eq(btn.textContent, "Joining...", "in-flight newsletter submit updates button label");
          rejectFetch(new Error("offline"));
          await flush();
          eq(btn.disabled, false, "network error restores submit button enabled state");
          eq(btn.textContent, "Join the List", "network error restores original button label");
          eq(fallbackCalls.length, 1);
          assert(
            fallbackCalls[0].msg.includes("[footer.signupNetworkError]"),
            "network error uses footer.signupNetworkError copy"
          );
          eq(
            fallbackCalls[0].mail,
            "hello@yallternativeliving.com",
            "network error includes mailto fallback"
          );
        }
      }
    })()
  );

  await Promise.all(pendingAsync);
  console.log(`\nmain.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
