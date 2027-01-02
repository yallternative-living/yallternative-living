"use strict";

var assert = require("assert");
var fs = require("fs");
var path = require("path");

var mockDom = require("./lib/mock-dom.js");
var createMockElement = mockDom.createMockElement;
var mockLocalStorage = mockDom.createMockStorage();

var mockDocument = {
  documentElement: createMockElement("html"),
  getElementById: function () {
    return null;
  },
  querySelector: function () {
    return null;
  },
  querySelectorAll: function () {
    return [];
  },
  createElement: function (tag) {
    return createMockElement(tag);
  },
  body: createMockElement("body"),
  addEventListener: function () {},
  removeEventListener: function () {}
};

var mockWindow = {
  document: mockDocument,
  localStorage: mockLocalStorage,
  matchMedia: function () {
    return {
      matches: false,
      addEventListener: function () {},
      removeEventListener: function () {}
    };
  },
  addEventListener: function () {},
  removeEventListener: function () {},
  location: { search: "", pathname: "/reviews.html" }
};

global.window = mockWindow;
global.document = mockDocument;
global.localStorage = mockLocalStorage;

var main = require("../assets/js/main.js");

console.log("Running Reviews Engine Unit Tests (Milestone 5: Reviews Search & Filter)...\n");

var liveReviews = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../assets/data/site-reviews.json"), "utf8")
).reviews;
// A fixed copy: see scripts/fixtures/catalog/README.md.
var reviews = require("./fixtures/catalog/site-reviews.json").reviews;

/* The copy holds only the reviews actually left on Etsy, so the
   filter behaviour is exercised on those plus a fixed set of synthetic
   reviews (every star value, a keyword, a product-name hit) that no data
   edit can remove. Schema assertions below still run on the live file. */
var FIXTURES = [
  {
    id: "fx-4",
    productId: "hand-scrub",
    name: "Fixture Four",
    rating: 4,
    text: "Got the grease off my knuckles.",
    date: "2026-08-01",
    verifiedBuyer: false
  },
  {
    id: "fx-3",
    productId: "bug-spray",
    name: "Fixture Three",
    rating: 3,
    text: "Fine for the porch.",
    date: "2026-08-02",
    verifiedBuyer: false
  },
  {
    id: "fx-5",
    productId: "sleep-salve",
    name: "Fixture Five",
    rating: 5,
    text: "Rubbed it on before bed.",
    date: "2026-08-03",
    verifiedBuyer: false
  },
  {
    id: "fx-6",
    productId: "sleep-salve",
    name: "Fixture Six",
    rating: 5,
    text: "A salve that earns its tin.",
    date: "2026-08-04",
    verifiedBuyer: false
  }
];
var filterSet = reviews.concat(FIXTURES);

var productsById = {
  "hand-scrub": { id: "hand-scrub", name: "Heavy Duty Hand Scrub", category: "body" },
  "bug-spray": { id: "bug-spray", name: "All-Natural Bug Spray", category: "potions" },
  "sleep-salve": {
    id: "sleep-salve",
    name: "Hush Y'all Magnesium Sleep Salve",
    category: "salves"
  },
  "beard-salve": { id: "beard-salve", name: "Cedar & Bourbon Beard Salve", category: "salves" },
  "miracle-balm": { id: "miracle-balm", name: "Y'allternative Miracle Balm", category: "salves" }
};

// 1. formatReviewDate (all 12 months + invalid inputs)
var expectedMonths = [
  ["2026-01-15", "Jan 2026"],
  ["2026-02-15", "Feb 2026"],
  ["2026-03-05", "Mar 2026"],
  ["2026-04-10", "Apr 2026"],
  ["2026-05-20", "May 2026"],
  ["2026-06-16", "Jun 2026"],
  ["2026-07-04", "Jul 2026"],
  ["2026-08-31", "Aug 2026"],
  ["2026-09-08", "Sep 2026"],
  ["2026-10-31", "Oct 2026"],
  ["2026-11-01", "Nov 2026"],
  ["2026-12-25", "Dec 2026"],
  ["2024-02-29", "Feb 2024"]
];
expectedMonths.forEach(function (pair) {
  assert.strictEqual(
    main.formatReviewDate(pair[0]),
    pair[1],
    "Formats " + pair[0] + " as " + pair[1]
  );
});
[
  "invalid-date",
  "",
  null,
  undefined,
  "2026-00-10",
  "2026-13-01",
  "2026-02-29",
  "2026-04-31"
].forEach(function (bad) {
  assert.strictEqual(
    main.formatReviewDate(bad),
    "",
    "Returns empty string for invalid input " + JSON.stringify(bad)
  );
});
console.log("  ✓ formatReviewDate parses all 12 months and rejects invalid inputs gracefully");

// 2. filterReviews - all ratings, empty query
var allRes = main.filterReviews(filterSet, "", "all", productsById);
assert.strictEqual(allRes.length, filterSet.length, "Returns all reviews when no filter applied");
console.log("  ✓ filterReviews returns all reviews when query is empty and rating is 'all'");

// 3. filterReviews - star rating filter
var fiveStar = main.filterReviews(filterSet, "", "5", productsById);
assert.ok(fiveStar.length > 0, "Finds 5 star reviews");
fiveStar.forEach(function (r) {
  assert.strictEqual(Math.round(r.rating), 5, "Review rating must be 5");
});

var fourStar = main.filterReviews(filterSet, "", "4", productsById);
assert.ok(fourStar.length > 0, "Finds 4 star reviews");
fourStar.forEach(function (r) {
  assert.strictEqual(Math.round(r.rating), 4, "Review rating must be 4");
});

var threeStar = main.filterReviews(filterSet, "", "3", productsById);
assert.ok(threeStar.length > 0, "Finds 3 star reviews");
threeStar.forEach(function (r) {
  assert.strictEqual(Math.round(r.rating), 3, "Review rating must be 3");
});
console.log("  ✓ filterReviews accurately filters by discrete star ratings (5★, 4★, 3★)");

// 4. filterReviews - keyword search on review body
var scrubRes = main.filterReviews(filterSet, "knuckles", "all", productsById);
assert.ok(scrubRes.length >= 1, "Matches text 'knuckles'");
assert.ok(
  scrubRes.some(function (r) {
    return r.id === "fx-4";
  })
);
console.log("  ✓ filterReviews matches keywords in review body text");

// 5. filterReviews - keyword search on author name
var nameRes = main.filterReviews(filterSet, "Leila", "all", productsById);
assert.strictEqual(nameRes.length, 1, "Matches reviewer name 'Leila'");
assert.strictEqual(nameRes[0].id, "etsy-2026-05-leila");
console.log("  ✓ filterReviews matches reviewer name");

// 6. filterReviews - keyword search on product name
var prodRes = main.filterReviews(filterSet, "Sleep Salve", "all", productsById);
assert.ok(prodRes.length >= 1, "Matches product name 'Sleep Salve'");
assert.ok(
  prodRes.some(function (r) {
    return r.productId === "sleep-salve";
  })
);
console.log("  ✓ filterReviews matches product name via productId resolution");

// 7. filterReviews - keyword search on product category
var catRes = main.filterReviews(filterSet, "salves", "all", productsById);
assert.ok(catRes.length >= 2, "Matches products in category 'salves'");
console.log("  ✓ filterReviews matches product category via productId resolution");

// 8. filterReviews - combining search query + rating filter
var comboRes = main.filterReviews(filterSet, "salve", "5", productsById);
assert.ok(comboRes.length >= 1, "Finds 5 star reviews matching 'salve'");
comboRes.forEach(function (r) {
  assert.strictEqual(Math.round(r.rating), 5);
});
console.log("  ✓ filterReviews combines rating and search queries seamlessly");

// 9. renderReviewCardHtml - Verified buyer badge
var verifiedReview = {
  id: "test-1",
  name: "Morgan & Casey",
  rating: 5,
  text: 'Loved this <product> & "special" balm!',
  date: "2026-07-10",
  verifiedBuyer: true
};
var verifiedHtml = main.renderReviewCardHtml(verifiedReview, { name: "Test Salve" });
assert.ok(verifiedHtml.indexOf('class="badge badge-verified"') !== -1, "Contains verified badge");
assert.ok(verifiedHtml.indexOf("Verified buyer") !== -1, "Contains Verified buyer text");
assert.ok(verifiedHtml.indexOf("★★★★★") !== -1, "Contains 5 stars");
assert.ok(verifiedHtml.indexOf("&amp;") !== -1, "Escapes ampersand");
assert.ok(verifiedHtml.indexOf("&lt;product&gt;") !== -1, "Escapes angle brackets");
assert.ok(verifiedHtml.indexOf("&quot;special&quot;") !== -1, "Escapes quotes");
console.log("  ✓ renderReviewCardHtml renders verified buyer badge and safely escapes HTML");

// 9b. The product a review names links to its page; an id that is not a
// plain slug is shown as text and never becomes an href.
var linkedHtml = main.renderReviewCardHtml(verifiedReview, {
  id: "miracle-balm",
  name: "Miracle Balm"
});
assert.ok(
  /<a class="review-product-link" href="[^"]*products\/miracle-balm\.html">Miracle Balm<\/a>/.test(
    linkedHtml
  ),
  "Byline links the product to its page: " + linkedHtml
);
assert.ok(
  verifiedHtml.indexOf("review-product-link") === -1 && verifiedHtml.indexOf("Test Salve") !== -1,
  "A product without an id is named but not linked"
);
var hostileHtml = main.renderReviewCardHtml(verifiedReview, {
  id: '"><script>x</script>',
  name: "Odd One"
});
assert.ok(
  hostileHtml.indexOf("review-product-link") === -1 && hostileHtml.indexOf("<script>") === -1,
  "An id that is not a slug never reaches an href"
);
console.log("  ✓ renderReviewCardHtml links the reviewed product, slugs only");

// 10. renderReviewCardHtml - Unverified review
var unverifiedReview = {
  id: "test-2",
  name: "Jordan P.",
  rating: 4,
  text: "Great balm.",
  date: "2026-08-05",
  verifiedBuyer: false
};
var unverifiedHtml = main.renderReviewCardHtml(unverifiedReview, null);
assert.strictEqual(unverifiedHtml.indexOf("badge-verified"), -1, "Omits verified badge when false");
assert.ok(unverifiedHtml.indexOf("★★★★☆") !== -1, "Contains 4 stars and 1 empty star");
console.log("  ✓ renderReviewCardHtml omits verified buyer badge when false");

// 10b. renderReviewCardHtml - orderRef alone earns the badge, a bare
// verifiedBuyer that isn't strictly `true` does not (e.g. a stray string or
// number in hand-edited JSON must not silently read as verified).
var orderRefReview = {
  id: "test-3",
  name: "Riley H.",
  rating: 5,
  text: "Matched to a real order.",
  date: "2026-08-18",
  orderRef: "cs_test_abc123"
};
var orderRefHtml = main.renderReviewCardHtml(orderRefReview, null);
assert.ok(
  orderRefHtml.indexOf("Verified buyer") !== -1,
  "orderRef alone renders the Verified buyer badge"
);

var truthyNotTrueReview = {
  id: "test-4",
  name: "Sam B.",
  rating: 5,
  text: "No real evidence behind this one.",
  date: "2026-08-22",
  verifiedBuyer: "yes"
};
var truthyNotTrueHtml = main.renderReviewCardHtml(truthyNotTrueReview, null);
assert.strictEqual(
  truthyNotTrueHtml.indexOf("badge-verified"),
  -1,
  "verifiedBuyer must be strictly true (or orderRef present) -- a truthy non-boolean earns no badge"
);
console.log(
  "  ✓ renderReviewCardHtml only shows Verified buyer with real evidence (orderRef or verifiedBuyer === true)"
);

// 10c. renderReviewCardHtml - optional ownerReply block
var repliedReview = {
  id: "test-5",
  name: "Avery G.",
  rating: 3,
  text: "Wish it lingered longer.",
  date: "2026-08-30",
  verifiedBuyer: false,
  ownerReply: "Thanks for the honest read! <script>alert(1)</script>"
};
var repliedHtml = main.renderReviewCardHtml(repliedReview, null);
assert.ok(
  repliedHtml.indexOf('class="review-owner-reply"') !== -1,
  "Renders the owner-reply block when ownerReply is set"
);
assert.ok(
  repliedHtml.indexOf("Reply from Savanna") !== -1,
  "Owner-reply block is clearly labelled"
);
assert.ok(
  repliedHtml.indexOf("Thanks for the honest read!") !== -1,
  "Owner-reply text is rendered"
);
assert.ok(
  repliedHtml.indexOf("<script>alert(1)</script>") === -1 &&
    repliedHtml.indexOf("&lt;script&gt;") !== -1,
  "Owner-reply text is HTML-escaped, not raw markup"
);

var noReplyHtml = main.renderReviewCardHtml(unverifiedReview, null);
assert.strictEqual(
  noReplyHtml.indexOf("review-owner-reply"),
  -1,
  "Omits the owner-reply block entirely when ownerReply is absent"
);
console.log(
  "  ✓ renderReviewCardHtml renders an optional, clearly-labelled, escaped ownerReply block"
);

// 10d. reviewDistributionHTML - star-count summary
var distReviews = [
  { rating: 5 },
  { rating: 5 },
  { rating: 5 },
  { rating: 4 },
  { rating: 3 },
  { rating: 5.4 }, // rounds to 5
  { rating: 0 }, // out of range, excluded
  null // guarded, excluded
];
var distHtml = main.reviewDistributionHTML(distReviews);
assert.ok(
  distHtml.indexOf('class="review-distribution"') !== -1,
  "Renders the distribution container"
);
assert.ok(distHtml.indexOf(">5★<") !== -1, "Distribution lists the 5-star row");
assert.ok(distHtml.indexOf(">1★<") !== -1, "Distribution lists the 1-star row down to 1");
// 4 real 5-star reviews (three literal 5s plus the 5.4 that rounds to 5) out
// of 6 valid reviews -- the fill width is that share of the total.
assert.ok(
  distHtml.indexOf('style="width:67%"') !== -1,
  "5-star bar width reflects its share of the total (4/6 = 67%)"
);
assert.strictEqual(main.reviewDistributionHTML([]), "", "Returns empty string for no reviews");
assert.strictEqual(
  main.reviewDistributionHTML([{ rating: 0 }, { rating: 9 }]),
  "",
  "Returns empty string when nothing in the pool has a valid 1-5 rating"
);
console.log("  ✓ reviewDistributionHTML computes a 5-to-1 star breakdown from the visible pool");

// 10e. validateReviewPhotos - client-side file validation
assert.strictEqual(main.validateReviewPhotos([]), "", "0 photos is valid");
assert.strictEqual(
  main.validateReviewPhotos([
    { type: "image/jpeg", size: 500000 },
    { type: "image/png", size: 500000 },
    { type: "image/webp", size: 500000 }
  ]),
  "",
  "Up to 3 valid JPEG/PNG/WebP photos within limits pass"
);
assert.ok(
  main
    .validateReviewPhotos([
      { type: "image/jpeg", size: 1000 },
      { type: "image/jpeg", size: 1000 },
      { type: "image/jpeg", size: 1000 },
      { type: "image/jpeg", size: 1000 }
    ])
    .indexOf("up to 3 photos") !== -1,
  "More than 3 photos returns max-count error"
);
assert.ok(
  main.validateReviewPhotos([{ type: "image/gif", size: 1000 }]).indexOf("JPEG, PNG, or WebP") !==
    -1,
  "Unsupported MIME type returns format error"
);
assert.ok(
  main.validateReviewPhotos([{ type: "image/jpeg", size: 0 }]).indexOf("empty") !== -1,
  "Empty file returns empty error"
);
assert.ok(
  main.validateReviewPhotos([{ type: "image/jpeg", size: 4 * 1024 * 1024 + 1 }]).indexOf("4 MB") !==
    -1,
  "Single file > 4 MB returns per-photo size error"
);
assert.ok(
  main
    .validateReviewPhotos([
      { type: "image/jpeg", size: 3.6 * 1024 * 1024 },
      { type: "image/jpeg", size: 3.6 * 1024 * 1024 },
      { type: "image/jpeg", size: 3.6 * 1024 * 1024 }
    ])
    .indexOf("10 MB") !== -1,
  "Total size > 10 MB returns total-size error"
);
console.log("  ✓ validateReviewPhotos enforces count, MIME, empty, 4 MB, and 10 MB rules");

// 10e-2. formatReviewPhotoSize, mergeReviewPhotos, and buildReviewFormData
assert.strictEqual(main.formatReviewPhotoSize(0), "0 MB", "0 bytes formats as 0 MB");
assert.strictEqual(main.formatReviewPhotoSize(500), "1 KB", "Small byte counts round up to 1 KB");
assert.strictEqual(
  main.formatReviewPhotoSize(512 * 1024),
  "512 KB",
  "Sub-megabyte files format in KB"
);
assert.strictEqual(
  main.formatReviewPhotoSize(1.8 * 1024 * 1024),
  "1.8 MB",
  "Megabyte files format to 1 decimal place"
);

var photoA = { name: "bath-soak-jar.jpg", type: "image/jpeg", size: 1.8 * 1024 * 1024 };
var photoB = { name: "backroad-label.png", type: "image/png", size: 1.3 * 1024 * 1024 };
var photoC = { name: "extra-jar.webp", type: "image/webp", size: 500 * 1024 };
var photoD = { name: "fourth.jpg", type: "image/jpeg", size: 500 * 1024 };
var badPdf = { name: "receipt.pdf", type: "application/pdf", size: 200 * 1024 };
var hugeImg = { name: "huge.jpg", type: "image/jpeg", size: 6 * 1024 * 1024 };
var emptyImg = { name: "empty.png", type: "image/png", size: 0 };

var m1 = main.mergeReviewPhotos([], [photoA]);
assert.strictEqual(m1.files.length, 1, "First pick adds 1 photo");
assert.strictEqual(m1.added.length, 1, "First pick reports 1 added");
assert.strictEqual(m1.error, "", "Valid first pick returns no error");

var m2 = main.mergeReviewPhotos(m1.files, [photoB]);
assert.strictEqual(m2.files.length, 2, "Second pick appends without overwriting first");
assert.strictEqual(m2.files[0], photoA, "First photo remains intact");
assert.strictEqual(m2.files[1], photoB, "Second photo is appended");
assert.strictEqual(m2.error, "", "Valid second pick returns no error");

var mBad = main.mergeReviewPhotos(m2.files, [badPdf]);
assert.strictEqual(mBad.files.length, 2, "Unsupported MIME rejected without clearing valid picks");
assert.strictEqual(mBad.added.length, 0, "Unsupported MIME adds nothing");
assert.ok(mBad.error.indexOf("JPEG, PNG, or WebP") !== -1, "Unsupported MIME returns format error");

var mHuge = main.mergeReviewPhotos(m2.files, [hugeImg, photoC]);
assert.strictEqual(mHuge.files.length, 3, "Valid photo in same batch is kept while >4MB rejected");
assert.strictEqual(mHuge.added.length, 1, "Only valid photo reported as added");
assert.ok(mHuge.error.indexOf("4 MB") !== -1, "Oversized photo returns 4 MB error");

var mEmpty = main.mergeReviewPhotos(m2.files, [emptyImg]);
assert.strictEqual(mEmpty.files.length, 2, "Empty file rejected without clearing valid picks");
assert.ok(mEmpty.error.indexOf("empty") !== -1, "Empty file returns empty error");

var mFourth = main.mergeReviewPhotos([photoA, photoB, photoC], [photoD]);
assert.strictEqual(mFourth.files.length, 3, "4th photo rejected while keeping 3 valid picks");
assert.ok(mFourth.error.indexOf("up to 3 photos") !== -1, "4th photo returns max-count error");

var mTotal = main.mergeReviewPhotos(
  [
    { name: "big1.jpg", type: "image/jpeg", size: 4 * 1024 * 1024 },
    { name: "big2.jpg", type: "image/jpeg", size: 4 * 1024 * 1024 }
  ],
  [{ name: "big3.jpg", type: "image/jpeg", size: 3 * 1024 * 1024 }]
);
assert.strictEqual(mTotal.files.length, 2, "Total >10 MB rejected while keeping existing picks");
assert.ok(mTotal.error.indexOf("10 MB") !== -1, "Total >10 MB returns total-size error");

var savedFormData = global.FormData;
var mockFdEntries = [];
global.FormData = function MockFormData() {
  this._entries = [["photos", "stale-raw-input"]];
  this.delete = function (key) {
    this._entries = this._entries.filter(function (pair) {
      return pair[0] !== key;
    });
  };
  this.append = function (key, val) {
    this._entries.push([key, val]);
  };
  mockFdEntries = this._entries;
};
var builtFd = main.buildReviewFormData({}, [photoA, photoB]);
global.FormData = savedFormData;
assert.strictEqual(builtFd._entries.length, 2, "buildReviewFormData replaces raw photos entry");
assert.strictEqual(builtFd._entries[0][0], "photos", "First managed entry uses key 'photos'");
assert.strictEqual(builtFd._entries[0][1], photoA, "First managed file is appended");
assert.strictEqual(builtFd._entries[1][1], photoB, "Second managed file is appended");
void mockFdEntries;
console.log(
  "  ✓ formatReviewPhotoSize, mergeReviewPhotos, and buildReviewFormData handle incremental selection and FormData"
);

// 10f. renderReviewCardHtml - optional customer photos & backward compatibility
var reviewNoPhotosHtml = main.renderReviewCardHtml(
  { name: "NoPic", rating: 5, text: "Great stuff" },
  { id: "sleep-salve", name: "Sleep Salve" }
);
assert.strictEqual(
  reviewNoPhotosHtml.indexOf("review-photos"),
  -1,
  "Reviews without photos render no empty .review-photos container"
);

var reviewWithPhotosHtml = main.renderReviewCardHtml(
  {
    name: "PhotoFan",
    rating: 5,
    text: "Look how rich this balm is!",
    photos: [
      { photo: "/assets/img/sleep-salve.jpg", alt: "Open jar on nightstand" },
      { photo: "assets/img/frankincense-salve.jpg" },
      { photo: "javascript:alert(1)", alt: "XSS attempt" }
    ]
  },
  { id: "sleep-salve", name: "Sleep Salve" }
);
assert.ok(
  reviewWithPhotosHtml.indexOf('class="review-photos"') !== -1,
  "Reviews with photos render .review-photos container"
);
assert.ok(
  reviewWithPhotosHtml.indexOf('data-photo-src="/assets/img/sleep-salve.jpg"') !== -1,
  "Root-relative photo path is preserved"
);
assert.ok(
  reviewWithPhotosHtml.indexOf('data-photo-src="/assets/img/frankincense-salve.jpg"') !== -1,
  "Relative assets/ photo path is normalized with leading slash"
);
assert.ok(
  reviewWithPhotosHtml.indexOf('alt="Open jar on nightstand"') !== -1,
  "Custom alt text is rendered on thumbnail image"
);
assert.ok(
  reviewWithPhotosHtml.indexOf('loading="lazy"') !== -1,
  "Review photo thumbnails are lazy-loaded"
);
assert.strictEqual(
  reviewWithPhotosHtml.indexOf("javascript:"),
  -1,
  "Unsafe javascript: photo URLs are stripped"
);
console.log(
  "  ✓ renderReviewCardHtml renders lazy-loaded, sanitized review photo thumbnails and omits empty containers"
);

// 11. Review schema, as the pages load it: the editor leaves a new review's id
// blank and the build fills it in.
const builtReviewsJs = fs
  .readFileSync(path.join(__dirname, "../assets/js/site-reviews-data.js"), "utf8")
  .split("window.YL_SITE_REVIEWS = ")[1]
  .trim()
  .replace(/;$/, "");
const builtReviews = [].concat(JSON.parse(builtReviewsJs).reviews || JSON.parse(builtReviewsJs));
assert.strictEqual(builtReviews.length, liveReviews.length, "every review reaches the pages");
builtReviews.forEach(function (r, idx) {
  assert.ok(r.id && typeof r.id === "string", "Review " + idx + " must have a string id");
  assert.ok(r.name && typeof r.name === "string", "Review " + idx + " must have a string name");
  assert.ok(
    typeof r.rating === "number" && r.rating >= 1 && r.rating <= 5,
    "Review " + idx + " rating must be 1-5"
  );
  assert.ok(r.text && typeof r.text === "string", "Review " + idx + " must have non-empty text");
  assert.ok(
    r.verifiedBuyer === undefined || typeof r.verifiedBuyer === "boolean",
    "Review " + idx + ": verifiedBuyer is a switch, or left alone (which means no badge)"
  );
});
console.log(
  "  ✓ site-reviews.json passes schema assertions (all " + liveReviews.length + " reviews)"
);

// 12. filterReviews - productId, photosOnly, and sortBy options
var sortFixtures = [
  {
    id: "s-1",
    productId: "sleep-salve",
    name: "Alpha",
    rating: 4,
    text: "Nice",
    date: "2026-09-01"
  },
  {
    id: "s-2",
    productId: "sleep-salve",
    name: "Beta",
    rating: 5,
    text: "Great",
    date: "2026-05-01",
    photos: ["/assets/img/sleep-salve.jpg"]
  },
  {
    id: "s-3",
    productId: "bug-spray",
    name: "Gamma",
    rating: 2,
    text: "Too strong",
    date: "2026-10-01"
  }
];

var byProd = main.filterReviews(sortFixtures, "", "all", productsById, {
  productId: "sleep-salve"
});
assert.strictEqual(byProd.length, 2, "productId filter scopes to sleep-salve");
assert.ok(
  byProd.every(function (r) {
    return r.productId === "sleep-salve";
  })
);

var withPhotosOnly = main.filterReviews(sortFixtures, "", "all", productsById, {
  photosOnly: true
});
assert.strictEqual(withPhotosOnly.length, 1, "photosOnly filter returns only reviews with photos");
assert.strictEqual(withPhotosOnly[0].id, "s-2");

var newestSorted = main.filterReviews(sortFixtures, "", "all", productsById, { sortBy: "newest" });
assert.deepStrictEqual(
  newestSorted.map(function (r) {
    return r.id;
  }),
  ["s-3", "s-1", "s-2"],
  "sortBy 'newest' orders by date descending"
);

var highestSorted = main.filterReviews(sortFixtures, "", "all", productsById, {
  sortBy: "highest"
});
assert.deepStrictEqual(
  highestSorted.map(function (r) {
    return r.id;
  }),
  ["s-2", "s-1", "s-3"],
  "sortBy 'highest' orders by rating descending"
);

var lowestSorted = main.filterReviews(sortFixtures, "", "all", productsById, { sortBy: "lowest" });
assert.deepStrictEqual(
  lowestSorted.map(function (r) {
    return r.id;
  }),
  ["s-3", "s-1", "s-2"],
  "sortBy 'lowest' orders by rating ascending"
);

var photosFirstSorted = main.filterReviews(sortFixtures, "", "all", productsById, {
  sortBy: "photos"
});
assert.strictEqual(
  photosFirstSorted[0].id,
  "s-2",
  "sortBy 'photos' places reviews with photos first"
);
console.log("  ✓ filterReviews supports productId, photosOnly, and all 4 sort orders");

// 13. renderReviewCardHtml PDP mode omits product link and appends 'posted on Etsy'
var pdpCardHtml = main.renderReviewCardHtml(
  {
    id: "pdp-1",
    name: "Cassie (Etsy)",
    rating: 5,
    text: "Helped my hands.",
    date: "2026-09-08",
    verifiedBuyer: true,
    ownerReply: "So happy to hear it!"
  },
  { id: "frankincense-salve", name: "Frankincense Salve" },
  { isPdp: true }
);
assert.strictEqual(
  pdpCardHtml.indexOf("review-product-link"),
  -1,
  "PDP review card omits redundant product link"
);
assert.ok(
  pdpCardHtml.indexOf("posted on Etsy") !== -1,
  "PDP review card appends 'posted on Etsy' for Etsy reviewers"
);
assert.ok(
  pdpCardHtml.indexOf("Reply from Savanna") !== -1 &&
    pdpCardHtml.indexOf("So happy to hear it!") !== -1,
  "PDP review card renders ownerReply block"
);
console.log("  ✓ renderReviewCardHtml PDP mode formats byline and ownerReply cleanly");

// 14. Generated product pages render all 4 owner replies, star distribution bars, controls, and pdp-reviews-bootstrap.js
var pdpReplyTargets = [
  { file: "products/frankincense-salve.html", expectedReplies: 2 },
  { file: "products/hand-scrub.html", expectedReplies: 1 },
  { file: "products/bug-spray.html", expectedReplies: 1 }
];
pdpReplyTargets.forEach(function (t) {
  var html = fs.readFileSync(path.join(__dirname, "..", t.file), "utf8");
  var replyMatches = html.match(/class="review-owner-reply"/g) || [];
  assert.strictEqual(
    replyMatches.length,
    t.expectedReplies,
    t.file + " renders " + t.expectedReplies + " ownerReply block(s)"
  );
  assert.ok(
    html.indexOf('id="pdpReviewsDistribution"') !== -1 &&
      html.indexOf('class="review-distribution"') !== -1,
    t.file + " pre-renders the 5-to-1 star distribution bar"
  );
  assert.ok(
    html.indexOf('id="pdpReviewSort"') !== -1 &&
      html.indexOf('data-photo-filter="true"') !== -1 &&
      html.indexOf('id="pdpReviewsCountBanner"') !== -1,
    t.file + " pre-renders PDP sort, photo filter, and count banner controls"
  );
  var bootstrapIdx = html.indexOf('/assets/js/pdp-reviews-bootstrap.js?v=2.0" defer>');
  var eagerEngineIdx = html.indexOf('/assets/js/reviews-engine.js?v=2.0" defer>');
  var mainIdx = html.indexOf('/assets/js/main.js?v=2.0" defer>');
  assert.ok(
    bootstrapIdx !== -1 && mainIdx !== -1 && bootstrapIdx < mainIdx,
    t.file + " loads pdp-reviews-bootstrap.js with defer before main.js"
  );
  assert.strictEqual(eagerEngineIdx, -1, t.file + " does not eagerly load reviews-engine.js");
});
(function verifyAllReviewedPdpsAndReviewsPage() {
  var productsDir = path.join(__dirname, "..", "products");
  var reviewedCount = 0;
  fs.readdirSync(productsDir)
    .filter(function (f) {
      return f.endsWith(".html");
    })
    .forEach(function (f) {
      var html = fs.readFileSync(path.join(productsDir, f), "utf8");
      var hasGrid = html.indexOf('id="pdpReviewsGrid"') !== -1;
      var hasBootstrap = html.indexOf('/assets/js/pdp-reviews-bootstrap.js?v=2.0" defer>') !== -1;
      var hasEagerEngine = html.indexOf('/assets/js/reviews-engine.js?v=2.0" defer>') !== -1;
      assert.strictEqual(
        hasBootstrap,
        hasGrid,
        "products/" + f + " loads pdp-reviews-bootstrap.js iff #pdpReviewsGrid is present"
      );
      assert.strictEqual(
        hasEagerEngine,
        false,
        "products/" + f + " never eagerly loads reviews-engine.js"
      );
      if (hasGrid) reviewedCount++;
    });
  assert.ok(reviewedCount > 0, "at least one reviewed PDP exists");

  var reviewsPageHtml = fs.readFileSync(path.join(__dirname, "..", "reviews.html"), "utf8");
  var revEngineIdx = reviewsPageHtml.indexOf('assets/js/reviews-engine.js?v=2.0" defer>');
  var revMainIdx = reviewsPageHtml.indexOf('assets/js/main.js?v=2.0" defer>');
  assert.ok(
    revEngineIdx !== -1 && revMainIdx !== -1 && revEngineIdx < revMainIdx,
    "reviews.html keeps eager reviews-engine.js with defer before main.js"
  );
})();
console.log(
  "  ✓ Generated PDPs render owner replies, star distribution bars, controls, and pdp-reviews-bootstrap.js (reviews.html stays eager)"
);

// 15. initReviewsEngine static hydration & fallback
(function testStaticHydration() {
  var makeEngine = require("../assets/js/reviews-engine.js");
  var sampleReviews = [
    { id: "r1", name: "Alex", rating: 5, text: "Great salve", date: "2026-06-01" },
    { id: "r2", name: "Sam", rating: 4, text: "Nice scent", date: "2026-05-01" }
  ];

  function buildHarness(staticCardCount, matchingDist) {
    var gridInnerWrites = 0;
    var distInnerWrites = 0;
    var revealCalls = 0;
    var bannerText = "";
    var listeners = {};

    var grid = createMockElement("div");
    var staticCards = [];
    for (var i = 0; i < staticCardCount; i++) {
      var c = createMockElement("div");
      c.parentNode = grid;
      staticCards.push(c);
    }
    grid.querySelectorAll = function (sel) {
      return sel === ".review-card" ? staticCards : [];
    };
    var gridHtml = "STATIC_MARKUP";
    Object.defineProperty(grid, "innerHTML", {
      get: function () {
        return gridHtml;
      },
      set: function (v) {
        gridInnerWrites++;
        gridHtml = v;
      }
    });

    var dist = createMockElement("div");
    var distInner = createMockElement("div");
    distInner.setAttribute(
      "aria-label",
      matchingDist
        ? "Rating breakdown out of 2 reviews: 1 5-star, 1 4-star, 0 3-star, 0 2-star, 0 1-star"
        : "Rating breakdown out of 1 review: 1 5-star, 0 4-star, 0 3-star, 0 2-star, 0 1-star"
    );
    dist.querySelector = function (sel) {
      return sel === ".review-distribution" ? distInner : null;
    };
    var distHtmlVal = "STATIC_DIST";
    Object.defineProperty(dist, "innerHTML", {
      get: function () {
        return distHtmlVal;
      },
      set: function (v) {
        distInnerWrites++;
        distHtmlVal = v;
      }
    });

    var searchInput = createMockElement("input");
    searchInput.value = "";
    searchInput.addEventListener = function (ev, fn) {
      listeners["search:" + ev] = fn;
    };
    var banner = createMockElement("div");
    var emptyState = createMockElement("div");
    var elements = {
      reviewsGrid: grid,
      reviewsDistribution: dist,
      reviewSearchInput: searchInput,
      reviewsCountBanner: banner,
      reviewsEmptyState: emptyState
    };

    var prevReviews = global.window.YL_SITE_REVIEWS;
    var prevProds = global.window.YL_PRODUCTS;
    global.window.YL_SITE_REVIEWS = sampleReviews;
    global.window.YL_PRODUCTS = { products: [] };
    try {
      var eng = makeEngine({
        byId: function (id) {
          return elements[id] || null;
        },
        qs: function () {
          return null;
        },
        attrEsc: function (s) {
          return String(s == null ? "" : s);
        },
        rootAbsLink: function (p) {
          return "/" + p;
        },
        i18nVarsAttr: function (v) {
          return JSON.stringify(v);
        },
        setTpl: function (el, text) {
          bannerText = text;
          el.textContent = text;
        },
        wireReveal: function () {
          revealCalls++;
        },
        focusElementFallback: function () {}
      });
      eng.initReviewsEngine();
    } finally {
      global.window.YL_SITE_REVIEWS = prevReviews;
      global.window.YL_PRODUCTS = prevProds;
    }
    return {
      getGridWrites: function () {
        return gridInnerWrites;
      },
      getDistWrites: function () {
        return distInnerWrites;
      },
      getRevealCalls: function () {
        return revealCalls;
      },
      getBannerText: function () {
        return bannerText;
      },
      triggerSearch: function (q) {
        searchInput.value = q;
        listeners["search:input"]();
      }
    };
  }

  // Hydrate when static count & distribution match
  var hydrated = buildHarness(2, true);
  assert.strictEqual(hydrated.getGridWrites(), 0, "Hydration preserves #reviewsGrid innerHTML");
  assert.strictEqual(
    hydrated.getDistWrites(),
    0,
    "Hydration preserves #reviewsDistribution innerHTML"
  );
  assert.strictEqual(hydrated.getRevealCalls(), 1, "Hydration still wires reveal");
  assert.strictEqual(
    hydrated.getBannerText(),
    "Showing 2 reviews",
    "Hydration updates #reviewsCountBanner"
  );
  hydrated.triggerSearch("salve");
  assert.strictEqual(hydrated.getGridWrites(), 1, "Search event triggers client render");
  assert.strictEqual(
    hydrated.getBannerText(),
    'Showing 1 review matching "salve"',
    "Search updates count banner accurately"
  );

  // Fallback when static card count or distribution is out of sync
  var fallback = buildHarness(1, false);
  assert.strictEqual(
    fallback.getGridWrites(),
    1,
    "Mismatched card count falls back to client render"
  );
  assert.strictEqual(
    fallback.getDistWrites(),
    1,
    "Out-of-sync distribution falls back to client render"
  );
  console.log(
    "  ✓ initReviewsEngine hydrates matching static markup and falls back when out of sync"
  );
})();

// 16. Spanish localization: Intl dates, fallback, card byline, distribution, composable banner, and mergeReviewPhotos
(function testSpanishReviewLocalization() {
  var esPhrases = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../assets/data/locales/es.json"), "utf8")
  ).phrases;

  function mockEsT(key, vars) {
    var tpl = esPhrases[key];
    if (!tpl) return key;
    return tpl.replace(/\{(\w+)\}/g, function (_, k) {
      return vars && vars[k] !== undefined ? String(vars[k]) : "{" + k + "}";
    });
  }

  var prevTx = global.window.YL_TRANSLATOR;
  var prevT = global.window.YL_T;
  global.window.YL_TRANSLATOR = {
    getCurrentLanguage: function () {
      return "es";
    }
  };
  global.window.YL_T = mockEsT;

  try {
    // 16a. Intl.DateTimeFormat in Spanish
    var esJan = main.formatReviewDate("2026-01-15");
    var esAug = main.formatReviewDate("2026-08-31");
    var esDec = main.formatReviewDate("2026-12-25");
    assert.ok(
      esJan.toLowerCase().includes("ene") && esJan.includes("2026"),
      "Spanish Jan: " + esJan
    );
    assert.ok(
      esAug.toLowerCase().includes("ago") && esAug.includes("2026"),
      "Spanish Aug: " + esAug
    );
    assert.ok(
      esDec.toLowerCase().includes("dic") && esDec.includes("2026"),
      "Spanish Dec: " + esDec
    );

    // 16b. Fallback to English month abbreviations when Intl throws
    var origDtf = Intl.DateTimeFormat;
    Intl.DateTimeFormat = function () {
      throw new Error("Intl unavailable");
    };
    try {
      assert.strictEqual(
        main.formatReviewDate("2026-08-31"),
        "Aug 2026",
        "Falls back to English month abbreviation when Intl.DateTimeFormat fails"
      );
    } finally {
      Intl.DateTimeFormat = origDtf;
    }

    // 16c. renderReviewCardHtml in Spanish: fallback author + Etsy suffix + Spanish date
    var esAnonCard = main.renderReviewCardHtml(
      { rating: 5, text: "Muy bueno", date: "2026-12-01" },
      null,
      { isPdp: true }
    );
    assert.ok(esAnonCard.includes("Un cliente"), "Spanish fallback author: " + esAnonCard);
    assert.ok(esAnonCard.toLowerCase().includes("dic"), "Spanish date on card: " + esAnonCard);

    var esEtsyCard = main.renderReviewCardHtml(
      { name: "Cassie (Etsy)", rating: 5, text: "Great", date: "2026-09-08" },
      null,
      { isPdp: true }
    );
    assert.ok(
      esEtsyCard.includes("publicada en Etsy") && !esEtsyCard.includes("posted on Etsy"),
      "Spanish Etsy attribution on PDP card: " + esEtsyCard
    );

    // 16d. reviewDistributionHTML in Spanish (spoken words, no raw ★ in aria-label)
    var esDist = main.reviewDistributionHTML([{ rating: 5 }, { rating: 4 }]);
    var esDistAriaMatch = esDist.match(/aria-label="([^"]+)"/);
    var esDistAria = esDistAriaMatch ? esDistAriaMatch[1] : "";
    assert.ok(
      esDistAria.includes("Desglose de calificaciones de 2 reseñas") &&
        esDistAria.includes("1 de 5 estrellas") &&
        esDistAria.includes("0 de 1 estrella") &&
        !esDistAria.includes("★"),
      "Spanish distribution aria-label: " + esDistAria
    );

    // 16e. mergeReviewPhotos returns all 5 Spanish validation messages
    var rType = main.mergeReviewPhotos([], [{ name: "a.gif", type: "image/gif", size: 100 }]);
    assert.strictEqual(rType.error, esPhrases["reviews.photoInvalidType"]);
    var rEmpty = main.mergeReviewPhotos([], [{ name: "a.jpg", type: "image/jpeg", size: 0 }]);
    assert.strictEqual(rEmpty.error, esPhrases["reviews.photoEmpty"]);
    var rSize = main.mergeReviewPhotos(
      [],
      [{ name: "a.jpg", type: "image/jpeg", size: 5 * 1024 * 1024 }]
    );
    assert.strictEqual(rSize.error, esPhrases["reviews.photoTooLarge"]);
    var rMax = main.mergeReviewPhotos(
      [
        { name: "1.jpg", type: "image/jpeg", size: 100 },
        { name: "2.jpg", type: "image/jpeg", size: 100 },
        { name: "3.jpg", type: "image/jpeg", size: 100 }
      ],
      [{ name: "4.jpg", type: "image/jpeg", size: 100 }]
    );
    assert.strictEqual(rMax.error, mockEsT("tpl.reviewPhotoMaxCount", { max: 3 }));
    var rTotal = main.mergeReviewPhotos(
      [
        { name: "1.jpg", type: "image/jpeg", size: 4 * 1024 * 1024 },
        { name: "2.jpg", type: "image/jpeg", size: 4 * 1024 * 1024 }
      ],
      [{ name: "3.jpg", type: "image/jpeg", size: 3 * 1024 * 1024 }]
    );
    assert.strictEqual(rTotal.error, esPhrases["reviews.photoTotalTooLarge"]);
  } finally {
    global.window.YL_TRANSLATOR = prevTx;
    global.window.YL_T = prevT;
  }
  console.log(
    "  ✓ Spanish localization formats Intl dates, falls back safely, localizes cards/distribution, and translates all 5 mergeReviewPhotos errors"
  );
})();

// 17. Photo filter pill count & disabled state + sort option disabling (hub & PDP, 0 vs >=1 photos)
(function testPhotoFilterAndSortState() {
  var makeEngine = require("../assets/js/reviews-engine.js");

  // 17a. Static reviews.html & generated PDPs emit disabled zero-count photo controls
  var hubHtml = fs.readFileSync(path.join(__dirname, "..", "reviews.html"), "utf8");
  assert.ok(
    hubHtml.indexOf('<option value="photos" disabled>Sort: With photos first</option>') !== -1,
    "reviews.html disables the photos sort option when 0 reviews have photos"
  );
  assert.ok(
    hubHtml.indexOf(
      'data-photo-filter="true" aria-pressed="false" disabled aria-disabled="true" aria-label="With photos, 0 reviews">With photos (0)</button>'
    ) !== -1,
    "reviews.html renders With photos (0) with disabled, aria-disabled='true', and aria-label"
  );

  var pdpHtml = fs.readFileSync(
    path.join(__dirname, "..", "products/frankincense-salve.html"),
    "utf8"
  );
  assert.ok(
    pdpHtml.indexOf('<option value="photos" disabled>Sort: With photos first</option>') !== -1,
    "Generated PDP disables the photos sort option when 0 reviews have photos"
  );
  assert.ok(
    pdpHtml.indexOf(
      'data-photo-filter="true" aria-pressed="false" disabled aria-disabled="true" aria-label="With photos, 0 reviews">With photos (0)</button>'
    ) !== -1,
    "Generated PDP renders With photos (0) with disabled, aria-disabled='true', and aria-label"
  );

  // 17b. Client bindReviewSurface disables controls at 0 photos and enables them at >=1 photos
  function runWithDataset(reviews, isPdp) {
    var grid = createMockElement("div");
    if (isPdp) grid.setAttribute("data-product-id", "frankincense-salve");
    var chipRow = createMockElement("div");
    var sortSelect = createMockElement("select");
    sortSelect.value = "photos";
    var photoOpt = createMockElement("option");
    photoOpt.value = "photos";
    photoOpt.disabled = !isPdp;
    sortSelect.querySelector = function (sel) {
      return sel === 'option[value="photos"]' ? photoOpt : null;
    };
    var pdpContainer = createMockElement("section");
    pdpContainer.querySelector = function (sel) {
      return sel === ".review-rating-chips" ? chipRow : null;
    };

    var elements = isPdp
      ? {
          pdpReviewsGrid: grid,
          pdpReviews: pdpContainer,
          pdpReviewSort: sortSelect,
          pdpReviewsCountBanner: createMockElement("div"),
          pdpReviewsEmptyState: createMockElement("div")
        }
      : {
          reviewsGrid: grid,
          reviewSortSelect: sortSelect,
          reviewsCountBanner: createMockElement("div"),
          reviewsEmptyState: createMockElement("div")
        };

    var prevReviews = global.window.YL_SITE_REVIEWS;
    var prevProds = global.window.YL_PRODUCTS;
    global.window.YL_SITE_REVIEWS = reviews;
    global.window.YL_PRODUCTS = {
      products: [{ id: "frankincense-salve", name: "Frankincense Salve" }]
    };
    try {
      var eng = makeEngine({
        byId: function (id) {
          return elements[id] || null;
        },
        qs: function (sel) {
          return !isPdp && sel === ".review-rating-chips" ? chipRow : null;
        },
        attrEsc: function (s) {
          return String(s == null ? "" : s);
        },
        rootAbsLink: function (p) {
          return "/" + p;
        },
        i18nVarsAttr: function (v) {
          return JSON.stringify(v);
        },
        setTpl: function (el, text) {
          el.textContent = text;
        },
        wireReveal: function () {},
        focusElementFallback: function () {}
      });
      eng.initReviewsEngine();
    } finally {
      global.window.YL_SITE_REVIEWS = prevReviews;
      global.window.YL_PRODUCTS = prevProds;
    }
    return { chipHtml: chipRow.innerHTML, photoOpt: photoOpt, sortSelect: sortSelect };
  }

  var noPhotoReviews = [
    {
      id: "np1",
      productId: "frankincense-salve",
      name: "Alex",
      rating: 5,
      text: "Great salve",
      date: "2026-06-01"
    }
  ];
  var zeroHub = runWithDataset(noPhotoReviews, false);
  assert.ok(
    zeroHub.chipHtml.indexOf(
      'data-photo-filter="true" aria-pressed="false" disabled aria-disabled="true" aria-label="With photos, 0 reviews">With photos (0)</button>'
    ) !== -1,
    "Hub bindReviewSurface disables With photos (0) with aria-disabled and aria-label"
  );
  assert.strictEqual(
    zeroHub.photoOpt.disabled,
    true,
    "Hub bindReviewSurface disables photos sort option when count is 0"
  );
  assert.strictEqual(
    zeroHub.sortSelect.value,
    "newest",
    "Hub bindReviewSurface resets sort value from disabled photos to newest"
  );

  var zeroPdp = runWithDataset(noPhotoReviews, true);
  assert.strictEqual(
    zeroPdp.photoOpt.disabled,
    true,
    "PDP bindReviewSurface disables photos sort option when count is 0"
  );

  var withPhotoReviews = [
    {
      id: "wp1",
      productId: "frankincense-salve",
      name: "Sam",
      rating: 5,
      text: "Lovely texture",
      date: "2026-07-01",
      photos: [{ src: "/assets/img/reviews/sample.jpg", alt: "Salve jar" }]
    },
    noPhotoReviews[0]
  ];
  var oneHub = runWithDataset(withPhotoReviews, false);
  assert.ok(
    oneHub.chipHtml.indexOf(
      'data-photo-filter="true" aria-pressed="false" aria-label="With photos, 1 review">With photos (1)</button>'
    ) !== -1,
    "Hub bindReviewSurface enables With photos (1) when a review includes valid photos"
  );
  assert.strictEqual(
    oneHub.photoOpt.disabled,
    false,
    "Hub bindReviewSurface enables photos sort option when count >= 1"
  );

  var onePdp = runWithDataset(withPhotoReviews, true);
  assert.strictEqual(
    onePdp.photoOpt.disabled,
    false,
    "PDP bindReviewSurface enables photos sort option when count >= 1"
  );

  console.log(
    "  ✓ Photo filter pill count/disabled state and photos sort option sync for 0 and >=1 photo reviews"
  );
})();

// 18. Helpfulness sort, variant filtering, variant tags, PDP search/variant/reset, and helpfulness voting
(async () => {
  var makeEngine = require("../assets/js/reviews-engine.js");
  var eng = makeEngine({
    byId: () => null,
    qs: () => null,
    attrEsc: (s) =>
      String(s == null ? "" : s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;"),
    rootAbsLink: (p) => "/" + String(p || "").replace(/^\/+/, ""),
    i18nVarsAttr: (o) => JSON.stringify(o || {}),
    setTpl: () => {},
    tr: (_k, _v, f) => f,
    wireReveal: () => {},
    focusElementFallback: () => {}
  });

  var prods = {
    "frankincense-salve": {
      id: "frankincense-salve",
      name: "Frankincense Salve",
      category: "Salves",
      variants: { name: "Size", options: [{ label: "1 oz" }, { label: "2 oz" }] }
    }
  };
  var sample = [
    {
      id: "rev-a",
      productId: "frankincense-salve",
      name: "Cassie",
      rating: 5,
      text: "Great for eczema",
      date: "2025-11-18",
      variant: "2 oz",
      helpfulCount: 2,
      verifiedBuyer: true
    },
    {
      id: "rev-b",
      productId: "frankincense-salve",
      name: "Doris",
      rating: 5,
      text: "Soothing balm",
      date: "2026-03-01",
      variant: "1 oz",
      helpfulCount: 5,
      verifiedBuyer: true
    },
    {
      id: "rev-c",
      productId: "frankincense-salve",
      name: "Leila",
      rating: 5,
      text: "Daily staple",
      date: "2026-02-01",
      variant: "2 oz",
      helpfulCount: 5,
      verifiedBuyer: true
    }
  ];

  // Sort by Most helpful breaks ties by newest date and adds live D1 counts
  var byHelpful = eng.filterReviews(sample, "", "all", prods, { sortBy: "helpful" });
  assert.deepStrictEqual(
    byHelpful.map((r) => r.id),
    ["rev-b", "rev-c", "rev-a"],
    "sortBy: helpful orders by highest helpfulCount with newest date tiebreaker"
  );

  var byLiveHelpful = eng.filterReviews(sample, "", "all", prods, {
    sortBy: "helpful",
    helpfulCounts: { "rev-a": 10 }
  });
  assert.deepStrictEqual(
    byLiveHelpful.map((r) => r.id),
    ["rev-a", "rev-b", "rev-c"],
    "sortBy: helpful combines static helpfulCount seed with live helpfulCounts"
  );

  // Variant filter + variant keyword search
  var onlyTwoOz = eng.filterReviews(sample, "", "all", prods, { variant: "2 oz" });
  assert.deepStrictEqual(
    onlyTwoOz.map((r) => r.id),
    ["rev-a", "rev-c"],
    "filterReviews filters by purchased variant"
  );
  var queryVariant = eng.filterReviews(sample, "1 oz", "all", prods, {});
  assert.deepStrictEqual(
    queryVariant.map((r) => r.id),
    ["rev-b"],
    "filterReviews keyword search matches variant text"
  );

  // Card rendering includes variant tag and Helpful (N) button
  var cardHtml = eng.renderReviewCardHtml(sample[0], prods["frankincense-salve"], {
    isPdp: true,
    helpfulCounts: { "rev-a": 3 },
    votedIds: new Set(["rev-a"])
  });
  assert.ok(
    cardHtml.includes('<span class="review-variant-tag">Size: 2 oz</span>'),
    "renderReviewCardHtml renders prefixed variant tag"
  );
  assert.ok(
    cardHtml.includes('class="review-helpful-btn is-voted"') &&
      cardHtml.includes('data-review-id="rev-a"') &&
      cardHtml.includes('aria-pressed="true"') &&
      cardHtml.includes('<span class="review-helpful-count">5</span>'),
    "renderReviewCardHtml renders Helpful (N) button with combined count and voted state"
  );

  // Generated frankincense-salve PDP contains search input, variant filter, Most helpful sort, and form variant selector
  var pdpHtml = fs.readFileSync(
    path.join(__dirname, "..", "products", "frankincense-salve.html"),
    "utf8"
  );
  assert.ok(
    pdpHtml.includes('id="pdpReviewSearchInput"') &&
      pdpHtml.includes('id="pdpReviewVariantFilter"') &&
      pdpHtml.includes('<option value="helpful">Sort: Most helpful</option>') &&
      pdpHtml.includes('id="review_variant"') &&
      pdpHtml.includes('class="review-variant-tag"') &&
      pdpHtml.includes('class="review-helpful-btn"'),
    "Generated frankincense-salve.html renders search, variant filter, Most helpful sort, review_variant, and Helpful buttons"
  );

  // reviews.html also includes Most helpful sort option, attribute filter chips, and visible orderRef/attribute form fields
  var hubHtml = fs.readFileSync(path.join(__dirname, "..", "reviews.html"), "utf8");
  assert.ok(
    hubHtml.includes('<option value="helpful">Sort: Most helpful</option>') &&
      hubHtml.includes('class="review-attr-filters"') &&
      hubHtml.includes('data-attr="skinType" data-val="Dry"') &&
      hubHtml.includes('data-attr="scentFeel" data-val="Balanced"') &&
      hubHtml.includes('id="review_order_ref"') &&
      hubHtml.includes('id="review_skin_type"') &&
      hubHtml.includes('id="review_scent_feel"'),
    "reviews.html includes Most helpful sort, attribute filter chips, visible orderRef, and cosmetic attribute selectors"
  );

  // 19. Cosmetic-safe shopper attributes (skinType & scentFeel) filtering and card badges
  var attrSample = [
    {
      id: "attr-1",
      productId: "frankincense-salve",
      name: "Riley",
      rating: 5,
      text: "Melts right in.",
      date: "2026-04-01",
      skinType: "Dry",
      scentFeel: "Subtle",
      verifiedBuyer: true
    },
    {
      id: "attr-2",
      productId: "frankincense-salve",
      name: "Sam",
      rating: 4,
      text: "Earthy finish.",
      date: "2026-04-02",
      skinType: "Sensitive",
      scentFeel: "Bold",
      verifiedBuyer: false
    },
    {
      id: "attr-3",
      productId: "frankincense-salve",
      name: "Pat",
      rating: 5,
      text: "No attributes set.",
      date: "2026-04-03",
      verifiedBuyer: false
    }
  ];
  assert.deepStrictEqual(
    eng.filterReviews(attrSample, "", "all", prods, { skinType: "Dry" }).map((r) => r.id),
    ["attr-1"],
    "filterReviews filters by skinType"
  );
  assert.deepStrictEqual(
    eng.filterReviews(attrSample, "", "all", prods, { scentFeel: "Bold" }).map((r) => r.id),
    ["attr-2"],
    "filterReviews filters by scentFeel"
  );
  assert.deepStrictEqual(
    eng.filterReviews(attrSample, "subtle", "all", prods, {}).map((r) => r.id),
    ["attr-1"],
    "filterReviews keyword search matches scentFeel/skinType"
  );
  var attrCard = eng.renderReviewCardHtml(attrSample[0], prods["frankincense-salve"], {});
  assert.ok(
    attrCard.includes('<div class="review-card-attrs">') &&
      attrCard.includes('<span class="review-attr-badge">Skin: Dry</span>') &&
      attrCard.includes('<span class="review-attr-badge">Scent: Subtle</span>'),
    "renderReviewCardHtml renders Skin and Scent attribute badges"
  );
  var plainCard = eng.renderReviewCardHtml(attrSample[2], prods["frankincense-salve"], {});
  assert.ok(
    !plainCard.includes("review-card-attrs"),
    "renderReviewCardHtml omits attribute badge row when neither skinType nor scentFeel is set"
  );

  console.log(
    "  ✓ Helpfulness sort, variant filtering, variant tags, Helpful button markup, shopper attribute badges/filters, and generated PDP controls"
  );
})();

// 18. PDP reviews lazy bootstrap triggers, deduplication, retry, and fallback
(async function testPdpReviewsBootstrap() {
  var makeBootstrap = require("../assets/js/pdp-reviews-bootstrap.js");

  function createBootstrapEnv(opts) {
    opts = opts || {};
    var secListeners = {};
    var docListeners = {};
    var winListeners = {};
    var observed = [];
    var disconnected = 0;
    var ioCallback = null;
    var ioOptions = null;
    var idleCallbacks = [];
    var loadCalls = [];
    var engineInitCalls = 0;
    var engineFactoryDeps = null;
    var pendingResolve = null;
    var pendingReject = null;

    var section = {
      addEventListener: function (ev, fn) {
        (secListeners[ev] = secListeners[ev] || []).push(fn);
      },
      removeEventListener: function (ev, fn) {
        secListeners[ev] = (secListeners[ev] || []).filter(function (f) {
          return f !== fn;
        });
      }
    };
    var grid = {
      parentNode: section,
      closest: function (sel) {
        return sel === "section" ? section : null;
      }
    };

    var prevWindow = global.window;
    var prevDocument = global.document;

    var mockWin = {
      location: { hash: opts.hash || "" },
      YL_TRANSLATOR: {
        getCurrentLanguage: function () {
          return opts.lang || "en";
        }
      },
      addEventListener: function (ev, fn) {
        (winListeners[ev] = winListeners[ev] || []).push(fn);
      },
      removeEventListener: function (ev, fn) {
        winListeners[ev] = (winListeners[ev] || []).filter(function (f) {
          return f !== fn;
        });
      }
    };

    if (opts.withIO !== false) {
      mockWin.IntersectionObserver = function (cb, ioOpts) {
        ioCallback = cb;
        ioOptions = ioOpts;
        this.observe = function (el) {
          observed.push(el);
        };
        this.disconnect = function () {
          disconnected++;
        };
      };
    }
    if (opts.withIdleCallback) {
      mockWin.requestIdleCallback = function (fn) {
        idleCallbacks.push(fn);
      };
    }

    var mockDoc = {
      addEventListener: function (ev, fn) {
        (docListeners[ev] = docListeners[ev] || []).push(fn);
      },
      removeEventListener: function (ev, fn) {
        docListeners[ev] = (docListeners[ev] || []).filter(function (f) {
          return f !== fn;
        });
      }
    };

    global.window = mockWin;
    global.document = mockDoc;

    var deps = {
      byId: function (id) {
        return opts.noGrid ? null : id === "pdpReviewsGrid" ? grid : null;
      },
      loadLazyModule: function (name, globalName) {
        loadCalls.push({ name: name, globalName: globalName });
        if (opts.deferLoad) {
          return new Promise(function (resolve, reject) {
            pendingResolve = resolve;
            pendingReject = reject;
          });
        }
        return Promise.resolve(function (passedDeps) {
          engineFactoryDeps = passedDeps;
          return {
            initReviewsEngine: function () {
              engineInitCalls++;
            }
          };
        });
      }
    };

    var boot = makeBootstrap(deps);

    return {
      boot: boot,
      deps: deps,
      section: section,
      mockWin: mockWin,
      loadCalls: loadCalls,
      observed: observed,
      idleCallbacks: idleCallbacks,
      getIoOptions: function () {
        return ioOptions;
      },
      getDisconnected: function () {
        return disconnected;
      },
      getEngineInitCalls: function () {
        return engineInitCalls;
      },
      getEngineFactoryDeps: function () {
        return engineFactoryDeps;
      },
      triggerIO: function (isIntersecting) {
        if (ioCallback) ioCallback([{ isIntersecting: isIntersecting }]);
      },
      fireSection: function (ev) {
        (secListeners[ev] || []).slice().forEach(function (fn) {
          fn();
        });
      },
      fireDoc: function (ev) {
        (docListeners[ev] || []).slice().forEach(function (fn) {
          fn();
        });
      },
      fireWin: function (ev) {
        (winListeners[ev] || []).slice().forEach(function (fn) {
          fn();
        });
      },
      resolveLoad: function () {
        if (pendingResolve) {
          var r = pendingResolve;
          pendingResolve = null;
          r(function (passedDeps) {
            engineFactoryDeps = passedDeps;
            return {
              initReviewsEngine: function () {
                engineInitCalls++;
              }
            };
          });
        }
      },
      rejectLoad: function () {
        if (pendingReject) {
          var r = pendingReject;
          pendingReject = null;
          r(new Error("network failed"));
        }
      },
      restore: function () {
        global.window = prevWindow;
        global.document = prevDocument;
      }
    };
  }

  // 18a. Missing #pdpReviewsGrid is a safe no-op
  var envNoGrid = createBootstrapEnv({ noGrid: true });
  try {
    envNoGrid.boot.initPdpReviewsLazy();
    assert.strictEqual(envNoGrid.loadCalls.length, 0, "no load when #pdpReviewsGrid is absent");
    assert.strictEqual(envNoGrid.observed.length, 0, "no observer when #pdpReviewsGrid is absent");
  } finally {
    envNoGrid.restore();
  }

  // 18b. IntersectionObserver (rootMargin: 300px) ignores non-intersecting and hydrates on intersect
  var envIO = createBootstrapEnv();
  try {
    envIO.boot.initPdpReviewsLazy();
    assert.strictEqual(envIO.observed.length, 1, "observes #pdpReviewsGrid parent section");
    assert.strictEqual(envIO.observed[0], envIO.section, "observer targets parent section");
    assert.deepStrictEqual(
      envIO.getIoOptions(),
      { rootMargin: "300px" },
      "IntersectionObserver uses rootMargin 300px"
    );
    envIO.triggerIO(false);
    assert.strictEqual(envIO.loadCalls.length, 0, "non-intersecting entry does not load engine");
    envIO.triggerIO(true);
    await Promise.resolve();
    await Promise.resolve();
    assert.strictEqual(envIO.loadCalls.length, 1, "intersecting entry loads reviews-engine once");
    assert.deepStrictEqual(envIO.loadCalls[0], {
      name: "reviews-engine",
      globalName: "YL_REVIEWS_ENGINE"
    });
    assert.strictEqual(envIO.getEngineFactoryDeps(), envIO.deps, "passes shared deps to engine");
    assert.strictEqual(envIO.getEngineInitCalls(), 1, "calls initReviewsEngine() once");
    assert.ok(envIO.getDisconnected() >= 1, "disconnects IntersectionObserver after trigger");
  } finally {
    envIO.restore();
  }

  // 18c. pointerdown and focusin inside section trigger hydration
  for (var evName of ["pointerdown", "focusin"]) {
    var envInteract = createBootstrapEnv();
    try {
      envInteract.boot.initPdpReviewsLazy();
      assert.strictEqual(envInteract.loadCalls.length, 0, "idle before " + evName);
      envInteract.fireSection(evName);
      await Promise.resolve();
      await Promise.resolve();
      assert.strictEqual(envInteract.loadCalls.length, 1, evName + " triggers reviews-engine load");
      assert.strictEqual(envInteract.getEngineInitCalls(), 1, evName + " initializes engine once");
    } finally {
      envInteract.restore();
    }
  }

  // 18d. #reviews and #pdpReviews initial hash + hashchange trigger hydration
  for (var hashVal of ["#reviews", "#pdpReviews"]) {
    var envHash = createBootstrapEnv({ hash: hashVal });
    try {
      envHash.boot.initPdpReviewsLazy();
      await Promise.resolve();
      await Promise.resolve();
      assert.strictEqual(
        envHash.loadCalls.length,
        1,
        "initial " + hashVal + " hash loads reviews-engine immediately"
      );
      assert.strictEqual(envHash.getEngineInitCalls(), 1, hashVal + " initializes engine once");
    } finally {
      envHash.restore();
    }
  }
  var envHashChange = createBootstrapEnv({ hash: "" });
  try {
    envHashChange.boot.initPdpReviewsLazy();
    envHashChange.mockWin.location.hash = "#reviews";
    envHashChange.fireWin("hashchange");
    await Promise.resolve();
    await Promise.resolve();
    assert.strictEqual(envHashChange.loadCalls.length, 1, "hashchange to #reviews loads engine");
  } finally {
    envHashChange.restore();
  }

  // 18e. Non-English initial language and yl-language-changed trigger hydration
  var envEs = createBootstrapEnv({ lang: "es" });
  try {
    envEs.boot.initPdpReviewsLazy();
    await Promise.resolve();
    await Promise.resolve();
    assert.strictEqual(envEs.loadCalls.length, 1, "non-English initial language loads engine");
    assert.strictEqual(envEs.getEngineInitCalls(), 1, "non-English initializes engine once");
  } finally {
    envEs.restore();
  }
  var envLangEvt = createBootstrapEnv({ lang: "en" });
  try {
    envLangEvt.boot.initPdpReviewsLazy();
    assert.strictEqual(envLangEvt.loadCalls.length, 0, "English initial load stays lazy");
    envLangEvt.fireDoc("yl-language-changed");
    await Promise.resolve();
    await Promise.resolve();
    assert.strictEqual(envLangEvt.loadCalls.length, 1, "yl-language-changed loads engine");
    assert.strictEqual(envLangEvt.getEngineInitCalls(), 1, "yl-language-changed initializes once");
  } finally {
    envLangEvt.restore();
  }

  // 18f. Concurrent triggers are deduplicated to one load and one initReviewsEngine()
  var envDedup = createBootstrapEnv({ deferLoad: true });
  try {
    envDedup.boot.initPdpReviewsLazy();
    envDedup.fireSection("pointerdown");
    envDedup.fireSection("focusin");
    envDedup.fireDoc("yl-language-changed");
    envDedup.triggerIO(true);
    assert.strictEqual(envDedup.loadCalls.length, 1, "concurrent triggers deduplicate module load");
    envDedup.resolveLoad();
    await Promise.resolve();
    await Promise.resolve();
    assert.strictEqual(envDedup.getEngineInitCalls(), 1, "concurrent triggers init engine once");
  } finally {
    envDedup.restore();
  }

  // 18g. Failed load swallows rejection cleanly and allows retry on subsequent interaction
  var envRetry = createBootstrapEnv({ deferLoad: true });
  try {
    envRetry.boot.initPdpReviewsLazy();
    envRetry.fireSection("pointerdown");
    assert.strictEqual(envRetry.loadCalls.length, 1, "first attempt starts load");
    envRetry.rejectLoad();
    await Promise.resolve();
    await Promise.resolve();
    assert.strictEqual(envRetry.getEngineInitCalls(), 0, "failed load does not init engine");
    envRetry.fireSection("focusin");
    assert.strictEqual(envRetry.loadCalls.length, 2, "subsequent interaction retries load");
    envRetry.resolveLoad();
    await Promise.resolve();
    await Promise.resolve();
    assert.strictEqual(envRetry.getEngineInitCalls(), 1, "retry initializes engine once");
  } finally {
    envRetry.restore();
  }

  // 18h. Fallback without IntersectionObserver uses requestIdleCallback (plus pointerdown/focusin)
  var envNoIO = createBootstrapEnv({ withIO: false, withIdleCallback: true });
  try {
    envNoIO.boot.initPdpReviewsLazy();
    assert.strictEqual(envNoIO.idleCallbacks.length, 1, "schedules requestIdleCallback without IO");
    envNoIO.idleCallbacks[0]();
    await Promise.resolve();
    await Promise.resolve();
    assert.strictEqual(envNoIO.loadCalls.length, 1, "idle callback fallback loads reviews-engine");
    assert.strictEqual(envNoIO.getEngineInitCalls(), 1, "idle callback initializes engine once");
  } finally {
    envNoIO.restore();
  }

  console.log(
    "  ✓ PDP reviews lazy bootstrap triggers (IO, pointerdown, focusin, #reviews/#pdpReviews, i18n), deduplication, retry, and fallback"
  );

  // 19. Interactive rating histogram bars, PDP attribute filters, and generated PDP markup
  (function testHistogramBarsAndPdpAttrFilters() {
    var makeEngine = require("../assets/js/reviews-engine.js");

    function makeInteractiveEl(tag) {
      var el = createMockElement(tag);
      el.disabled = false;
      el.classList = {
        _set: new Set(),
        add: function (c) {
          this._set.add(c);
        },
        remove: function (c) {
          this._set.delete(c);
        },
        toggle: function (c, force) {
          if (force === undefined) {
            if (this._set.has(c)) {
              this._set.delete(c);
              return false;
            }
            this._set.add(c);
            return true;
          }
          if (force) this._set.add(c);
          else this._set.delete(c);
          return !!force;
        },
        contains: function (c) {
          return this._set.has(c);
        }
      };
      el.closest = function (sel) {
        if (
          (sel === "button[data-rating]" || sel === ".review-dist-row") &&
          el.getAttribute("data-rating")
        )
          return el;
        if (sel === "button[data-attr]" && el.getAttribute("data-attr")) return el;
        return null;
      };
      el.hasAttribute = function (k) {
        return Object.hasOwn(el.attributes, k);
      };
      return el;
    }

    var sampleReviews = [
      {
        id: "h1",
        productId: "frankincense-salve",
        name: "Maya",
        rating: 5,
        text: "Rich balm for winter hands.",
        date: "2026-06-02",
        skinType: "Dry",
        scentFeel: "Balanced"
      },
      {
        id: "h2",
        productId: "frankincense-salve",
        name: "Tess",
        rating: 4,
        text: "Gentle and subtle.",
        date: "2026-06-01",
        skinType: "Sensitive",
        scentFeel: "Subtle"
      }
    ];

    // 19a. reviewDistributionHTML outputs role="group" with interactive buttons and disabled zero rows
    var engHtml = makeEngine({
      byId: function () {
        return null;
      },
      qs: function () {
        return null;
      },
      attrEsc: function (s) {
        return String(s == null ? "" : s).replace(/"/g, "&quot;");
      },
      rootAbsLink: function (p) {
        return "/" + p;
      },
      i18nVarsAttr: function (v) {
        return JSON.stringify(v);
      },
      setTpl: function () {},
      wireReveal: function () {},
      focusElementFallback: function () {}
    });
    var distHtml = engHtml.reviewDistributionHTML(sampleReviews);
    assert.ok(distHtml.includes('role="group"'), "distribution container uses role='group'");
    assert.ok(
      !distHtml.includes('<div aria-hidden="true">'),
      "distribution does not wrap interactive buttons in aria-hidden='true'"
    );
    assert.ok(
      distHtml.includes(
        '<button class="review-dist-row" type="button" data-rating="5" aria-pressed="false">'
      ) && distHtml.includes('<span class="sr-only"> 5 star, 1 review</span>'),
      "non-zero 5-star bar renders enabled interactive button"
    );
    assert.ok(
      distHtml.includes(
        '<button class="review-dist-row" type="button" data-rating="3" aria-pressed="false" disabled aria-disabled="true">'
      ) && distHtml.includes('<span class="sr-only"> 3 star, 0 reviews</span>'),
      "zero-count 3-star bar renders disabled button with aria-disabled='true'"
    );

    // 19b. Clicking histogram bars and PDP attribute chips synchronizes state & filters grid
    var grid = makeInteractiveEl("div");
    grid.setAttribute("data-product-id", "frankincense-salve");
    var banner = makeInteractiveEl("div");
    var empty = makeInteractiveEl("div");
    var resetBtn = makeInteractiveEl("button");
    var chipRow = makeInteractiveEl("div");
    var distEl = makeInteractiveEl("div");
    var attrRow = makeInteractiveEl("div");

    var chipAll = makeInteractiveEl("button");
    chipAll.setAttribute("data-rating", "all");
    chipAll.setAttribute("aria-pressed", "true");
    chipAll.classList.add("active");
    var chip5 = makeInteractiveEl("button");
    chip5.setAttribute("data-rating", "5");
    chip5.setAttribute("aria-pressed", "false");
    var chip4 = makeInteractiveEl("button");
    chip4.setAttribute("data-rating", "4");
    chip4.setAttribute("aria-pressed", "false");
    chipRow.querySelectorAll = function (sel) {
      if (sel === "button[data-rating]") return [chipAll, chip5, chip4];
      return [];
    };

    var bar5 = makeInteractiveEl("button");
    bar5.setAttribute("data-rating", "5");
    bar5.setAttribute("aria-pressed", "false");
    var bar3 = makeInteractiveEl("button");
    bar3.setAttribute("data-rating", "3");
    bar3.setAttribute("aria-pressed", "false");
    bar3.disabled = true;
    bar3.setAttribute("aria-disabled", "true");
    distEl.querySelectorAll = function (sel) {
      if (sel === "button[data-rating]" || sel === ".review-dist-row") return [bar5, bar3];
      return [];
    };

    var attrDry = makeInteractiveEl("button");
    attrDry.setAttribute("data-attr", "skinType");
    attrDry.setAttribute("data-val", "Dry");
    attrDry.setAttribute("aria-pressed", "false");
    var attrBold = makeInteractiveEl("button");
    attrBold.setAttribute("data-attr", "scentFeel");
    attrBold.setAttribute("data-val", "Bold");
    attrBold.setAttribute("aria-pressed", "false");
    attrBold.disabled = true;
    attrBold.setAttribute("aria-disabled", "true");
    attrRow.querySelectorAll = function (sel) {
      if (sel === "button" || sel === "button[data-attr]") return [attrDry, attrBold];
      if (sel === 'button[data-attr="skinType"]') return [attrDry];
      if (sel === 'button[data-attr="scentFeel"]') return [attrBold];
      return [];
    };

    var pdpSection = makeInteractiveEl("section");
    pdpSection.querySelector = function (sel) {
      if (sel === ".review-rating-chips") return chipRow;
      return null;
    };

    var elMap = {
      pdpReviewsGrid: grid,
      pdpReviews: pdpSection,
      pdpReviewsCountBanner: banner,
      pdpReviewsEmptyState: empty,
      pdpReviewsResetBtn: resetBtn,
      pdpReviewsDistribution: distEl
    };

    var prevReviews = global.window.YL_SITE_REVIEWS;
    var prevProds = global.window.YL_PRODUCTS;
    global.window.YL_SITE_REVIEWS = sampleReviews;
    global.window.YL_PRODUCTS = {
      products: [{ id: "frankincense-salve", name: "Frankincense Salve", category: "salves" }]
    };
    try {
      var eng = makeEngine({
        byId: function (id) {
          return elMap[id] || null;
        },
        qs: function (sel) {
          if (sel === "#pdpReviews .review-rating-chips") return chipRow;
          if (sel === "#pdpReviews .review-attr-filters") return attrRow;
          return null;
        },
        attrEsc: function (s) {
          return String(s == null ? "" : s).replace(/"/g, "&quot;");
        },
        rootAbsLink: function (p) {
          return "/" + p;
        },
        i18nVarsAttr: function (v) {
          return JSON.stringify(v);
        },
        setTpl: function (el, text) {
          el.textContent = text;
        },
        wireReveal: function () {},
        focusElementFallback: function () {}
      });
      eng.initReviewsEngine();

      // Click disabled 3-star bar -> ignored
      distEl.dispatchEvent({ type: "click", target: bar3 });
      assert.strictEqual(bar3.getAttribute("aria-pressed"), "false", "disabled bar ignores click");
      assert.strictEqual(chipAll.getAttribute("aria-pressed"), "true", "All chip remains active");

      // Click enabled 5-star bar -> filters to Maya & syncs chip5 + bar5
      distEl.dispatchEvent({ type: "click", target: bar5 });
      assert.strictEqual(
        bar5.getAttribute("aria-pressed"),
        "true",
        "clicked bar sets aria-pressed=true"
      );
      assert.strictEqual(
        chip5.getAttribute("aria-pressed"),
        "true",
        "matching star chip syncs aria-pressed=true"
      );
      assert.strictEqual(chipAll.getAttribute("aria-pressed"), "false", "All chip clears");
      assert.ok(
        grid.innerHTML.includes("Maya") && !grid.innerHTML.includes("Tess"),
        "grid filters to 5-star review"
      );

      // Clicking 5-star bar again toggles back to All
      distEl.dispatchEvent({ type: "click", target: bar5 });
      assert.strictEqual(
        bar5.getAttribute("aria-pressed"),
        "false",
        "second click toggles bar off"
      );
      assert.strictEqual(
        chipAll.getAttribute("aria-pressed"),
        "true",
        "second click restores All chip"
      );
      assert.ok(
        grid.innerHTML.includes("Maya") && grid.innerHTML.includes("Tess"),
        "grid restores all reviews"
      );

      // Click disabled attribute chip -> ignored
      attrBold.dispatchEvent({ type: "click", target: attrBold });
      assert.strictEqual(
        attrBold.getAttribute("aria-pressed"),
        "false",
        "disabled attr chip ignores click"
      );

      // Click enabled PDP skinType=Dry chip -> filters to Maya
      attrDry.dispatchEvent({ type: "click", target: attrDry });
      assert.strictEqual(attrDry.getAttribute("aria-pressed"), "true", "PDP attr chip activates");
      assert.ok(
        grid.innerHTML.includes("Maya") && !grid.innerHTML.includes("Tess"),
        "PDP attr chip filters grid"
      );

      // Reset clears both star and attr filters
      distEl.dispatchEvent({ type: "click", target: bar5 });
      resetBtn.dispatchEvent({ type: "click", target: resetBtn });
      assert.strictEqual(bar5.getAttribute("aria-pressed"), "false", "reset clears histogram bar");
      assert.strictEqual(chipAll.getAttribute("aria-pressed"), "true", "reset restores All chip");
      assert.strictEqual(
        attrDry.getAttribute("aria-pressed"),
        "false",
        "reset clears PDP attr chip"
      );
    } finally {
      global.window.YL_SITE_REVIEWS = prevReviews;
      global.window.YL_PRODUCTS = prevProds;
    }

    // 19c. Generated PDP HTML includes interactive bars & attrs on topical PDPs and omits attrs on non-topical PDPs
    var topicalHtml = fs.readFileSync(
      path.join(__dirname, "..", "products/frankincense-salve.html"),
      "utf8"
    );
    assert.ok(
      topicalHtml.includes(
        'id="pdpReviewsDistribution"><div class="review-distribution" role="group"'
      ) && topicalHtml.includes('<button type="button" class="review-dist-row" data-rating="5"'),
      "Topical PDP emits interactive histogram bar buttons"
    );
    assert.ok(
      topicalHtml.includes('class="review-attr-filters"') &&
        topicalHtml.includes('id="review_skin_type"') &&
        topicalHtml.includes('id="review_scent_feel"'),
      "Topical PDP emits attribute filter chips and skin/scent form pickers"
    );

    for (var nonTopicalSlug of [
      "yallternative-gift-card.html",
      "unisex-tshirt.html",
      "protection-keychain.html"
    ]) {
      var nonTopicalHtml = fs.readFileSync(
        path.join(__dirname, "..", "products", nonTopicalSlug),
        "utf8"
      );
      assert.ok(
        !nonTopicalHtml.includes('class="review-attr-filters"') &&
          !nonTopicalHtml.includes('id="review_skin_type"') &&
          !nonTopicalHtml.includes('id="review_scent_feel"'),
        nonTopicalSlug + " omits skin-type and scent-strength filters and form pickers"
      );
    }

    console.log(
      "  ✓ Interactive rating histogram bars, PDP attribute filters, and topical vs. non-topical PDP markup"
    );
  })();

  console.log("\nAll reviews-engine unit tests passed successfully!");
})().catch(function (err) {
  console.error(err);
  process.exit(1);
});
