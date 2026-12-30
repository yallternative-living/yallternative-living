#!/usr/bin/env node
"use strict";

/**
 * @fileoverview What the shop quiz recommends, for every way of answering it.
 *
 * The quiz's weights live in assets/data/quiz.json and are edited in the CMS.
 * Nothing used to look at what they add up to, so for months:
 *   - "Gift for a Bestie" listed the gift card, which could not win any of
 *     the 48 answer combinations;
 *   - seven of the eight gift sets could not win either;
 *   - "Gift for a Bestie" handed an Everyday Softness shopper a lone salve;
 *   - "Ritual Bath & Unwind" recommended Shimmer Oil, a keychain or a salve
 *     in 9 of its 16 combinations (2026-12 audit).
 *
 * This suite walks every combination of the SHIPPED quiz and a fixed copy of
 * the catalogue (scripts/fixtures/catalog: launching a product or selling out
 * of one must not stop a publish) through the scorer the shop runs (rankQuizItems in main.js; no
 * copy of it lives here). A failure names the answers and the result, so a
 * weight changed in the CMS that brings one of these back says so.
 *
 * Run: node scripts/quiz-outcomes.test.js
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

// main.js touches the DOM as it loads; rankQuizItems itself never does.
function stubElement() {
  return {
    style: {},
    attributes: new Map(),
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {},
    getAttribute: () => null,
    removeAttribute() {},
    hasAttribute: () => false,
    addEventListener() {},
    removeEventListener() {},
    appendChild: (c) => c,
    insertBefore: (c) => c,
    querySelector: () => stubElement(),
    querySelectorAll: () => []
  };
}
const stubDocument = {
  documentElement: stubElement(),
  body: stubElement(),
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => stubElement(),
  addEventListener() {}
};
const stubStorage = { getItem: () => null, setItem() {}, removeItem() {}, clear() {} };
global.window = {
  document: stubDocument,
  localStorage: stubStorage,
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  location: {
    href: "https://yallternativeliving.com/shop.html",
    hash: "",
    search: "",
    pathname: "/shop.html",
    hostname: "yallternativeliving.com",
    origin: "https://yallternativeliving.com"
  },
  addEventListener() {}
};
global.document = stubDocument;
global.localStorage = stubStorage;
// Node defines `navigator` with a getter only; strict mode refuses a plain
// assignment to it.
Object.defineProperty(global, "navigator", {
  value: { userAgent: "node" },
  configurable: true,
  writable: true
});

const main = require("../assets/js/main.js");

let passed = 0;
let failed = 0;
function assert(condition, label, detail) {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${label}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${label}${detail ? "\n      " + detail : ""}`);
  }
}

/* In the shop's order: products first and then the sets. */
function loadCatalogue() {
  const data = require("./fixtures/catalog/products.json");
  const products = Array.isArray(data.products) ? data.products : [];
  const bundles = Array.isArray(data.bundles) ? data.bundles : [];
  return {
    products,
    bundles,
    items: products.concat(bundles.map((b) => Object.assign({}, b, { isBundle: true })))
  };
}

const isAvailable = (item) => !(item.comingSoon || item.stock === 0);
// Everything an answer names by id: its products and its gift sets.
const namedBy = (opt) => (opt.recommendedProductIds || []).concat(opt.recommendedBundleIds || []);

console.log("\n1. the subject");
const quiz = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/quiz.json"), "utf8")
);
const questions = Array.isArray(quiz.questions) ? quiz.questions : [];
const catalogue = loadCatalogue();
const singleChoiceQuestions = questions.filter((q) => q.type !== "multi");
const allergenQuestion = questions.find((q) => q.type === "multi");
assert(typeof main.rankQuizItems === "function", "main.js exports the scorer the shop runs");
assert(
  questions.length === 4 &&
    singleChoiceQuestions.length === 3 &&
    Boolean(allergenQuestion) &&
    questions.every((q) => Array.isArray(q.options) && q.options.length > 1),
  "the fixture quiz asks three single-choice questions plus Step 4 allergens with answers to choose from",
  JSON.stringify(questions.map((q) => (q.options || []).length))
);
assert(
  catalogue.products.length > 0 && catalogue.bundles.length > 0,
  "the catalogue has products and gift sets",
  `${catalogue.products.length} products, ${catalogue.bundles.length} sets`
);
if (failed || typeof main.rankQuizItems !== "function") {
  console.log(`\nquiz-outcomes.test.js: ${passed} passed, ${failed} failed`);
  process.exit(1);
}

const [vibeQ, needQ, purposeQ] = singleChoiceQuestions;
const byId = new Map(catalogue.items.map((i) => [i.id, i]));

/* Every way of answering, with what came first and whether anything shared
   first place (same score, same purpose fit, both buyable), which is the
   case catalogue order decides. */
const outcomes = [];
for (const vibe of vibeQ.options) {
  for (const need of needQ.options) {
    for (const purpose of purposeQ.options) {
      const ranked = main.rankQuizItems(
        singleChoiceQuestions,
        [vibe.value, need.value, purpose.value],
        catalogue.items
      );
      const top = ranked[0];
      const tiedWith = ranked
        .slice(1)
        .filter(
          (r) =>
            r.available === top.available &&
            r.score === top.score &&
            r.fitsPurpose === top.fitsPurpose
        )
        .map((r) => r.item.id);
      outcomes.push({
        answers: `${vibe.label} / ${need.label} / ${purpose.label}`,
        vibe: vibe.value,
        need: need.value,
        purpose: purpose.value,
        winner: top.item,
        tiedWith
      });
    }
  }
}
const show = (list) =>
  list.map((o) => `${o.answers} -> ${o.winner.name || o.winner.id}`).join("\n      ");
const forPurpose = (value) => outcomes.filter((o) => o.purpose === value);

console.log("\n2. every combination of the shipped quiz");
assert(
  outcomes.length === vibeQ.options.length * needQ.options.length * purposeQ.options.length &&
    outcomes.length >= 8,
  `every combination was scored (${outcomes.length})`
);
{
  const unbuyable = outcomes.filter((o) => !isAvailable(o.winner));
  assert(!unbuyable.length, "no result is sold out or coming soon", show(unbuyable));
}

console.log('\n3. "Gift for a Bestie" (answer key gift-bestie)');
{
  const gift = forPurpose("gift-bestie");
  assert(
    gift.length > 0,
    "the answer exists (renamed its key? update this suite with it)",
    purposeQ.options.map((o) => o.value).join(", ")
  );
  const notAGift = gift.filter((o) => !(o.winner.isBundle || o.winner.category === "gift-cards"));
  assert(
    gift.length > 0 && !notAGift.length,
    "always recommends a gift set or the gift card, never a lone product",
    show(notAGift)
  );
  const tied = gift.filter((o) => o.tiedWith.length);
  assert(
    gift.length > 0 && !tied.length,
    "no gift result is a tie that catalogue order decides",
    tied.map((o) => `${o.answers}: ${o.winner.id} = ${o.tiedWith.join(", ")}`).join("\n      ")
  );

  /* An item an answer names by id, and that can be bought, has to be able
     to win somewhere. Listing it otherwise is a promise the weights break. */
  const giftOption = purposeQ.options.find((o) => o.value === "gift-bestie") || {};
  const named = namedBy(giftOption).filter((id) => byId.has(id) && isAvailable(byId.get(id)));
  const winners = new Set(outcomes.map((o) => o.winner.id));
  const dead = named.filter((id) => !winners.has(id));
  assert(
    named.length > 0 && !dead.length,
    `everything the answer names can win (${named.join(", ")})`,
    dead.join(", ") + " can never be recommended"
  );
  const cardElsewhere = outcomes.filter(
    (o) => o.winner.category === "gift-cards" && o.purpose !== "gift-bestie"
  );
  assert(!cardElsewhere.length, "the gift card is only ever a gift answer", show(cardElsewhere));
}

console.log("\n4. gift sets an answer names");
{
  const winners = new Set(outcomes.map((o) => o.winner.id));
  const namedSets = new Set();
  for (const q of questions) {
    for (const opt of q.options) {
      for (const id of namedBy(opt)) {
        const item = byId.get(id);
        if (item && item.isBundle && isAvailable(item)) namedSets.add(id);
      }
    }
  }
  const dead = [...namedSets].filter((id) => !winners.has(id));
  assert(
    namedSets.size > 1 && !dead.length,
    `each of the ${namedSets.size} sets an answer names can win`,
    dead.join(", ") + " can never be recommended"
  );
}

console.log('\n5. "Ritual Bath & Unwind" (answer key ritual-bath)');
{
  const bath = forPurpose("ritual-bath");
  assert(
    bath.length > 0,
    "the answer exists (renamed its key? update this suite with it)",
    purposeQ.options.map((o) => o.value).join(", ")
  );
  const bathOption = purposeQ.options.find((o) => o.value === "ritual-bath") || {};
  const fitsBath = (item) =>
    (bathOption.categories || []).includes(item.category) || namedBy(bathOption).includes(item.id);
  assert(
    catalogue.items.some((i) => isAvailable(i) && fitsBath(i)),
    "something for the bath is in stock to recommend"
  );
  const notBath = bath.filter((o) => !fitsBath(o.winner));
  assert(
    bath.length > 0 && !notBath.length,
    "always recommends something for the bath",
    show(notBath)
  );
  const shimmer = bath.filter((o) => o.winner.id === "shimmer-oil");
  assert(!shimmer.length, "Hexing Energy + Ritual Bath is not Shimmer Oil", show(shimmer));
  const tied = bath.filter((o) => o.tiedWith.length);
  assert(
    bath.length > 0 && !tied.length,
    "no bath result is a tie that catalogue order decides",
    tied.map((o) => `${o.answers}: ${o.winner.id} = ${o.tiedWith.join(", ")}`).join("\n      ")
  );
}

console.log("\n6. the scorer's rules, on fixtures");
{
  const rank = (qs, answers, items) =>
    main.rankQuizItems(qs, answers, items).map((r) => `${r.item.id}:${r.score}`);
  const salve = { id: "salve", category: "salves" };
  const soak = { id: "soak", category: "soaks", featured: true };
  const card = { id: "card", category: "gift-cards", featured: true };
  const set = { id: "set", isBundle: true };

  const once = [
    {
      options: [
        {
          value: "a",
          recommendedProductIds: ["soak"],
          categories: ["soaks"],
          matchFeatured: true,
          scoreWeight: 4
        }
      ]
    }
  ];
  assert(
    rank(once, ["a"], [salve, soak])[0] === "soak:4",
    "an item three rules of one answer agree on scores that answer once",
    rank(once, ["a"], [salve, soak]).join(" ")
  );

  const featured = [{ options: [{ value: "a", matchFeatured: true, scoreWeight: 3 }] }];
  assert(
    rank(featured, ["a"], [card, soak]).join(" ") === "soak:3 card:0",
    '"also suggest featured products" never suggests a gift card',
    rank(featured, ["a"], [card, soak]).join(" ")
  );
  const namedSet = [{ options: [{ value: "a", recommendedBundleIds: ["set"], scoreWeight: 7 }] }];
  assert(
    rank(namedSet, ["a"], [salve, set])[0] === "set:7",
    "a gift set an answer names in its gift-set list counts",
    rank(namedSet, ["a"], [salve, set]).join(" ")
  );
  const listed = [{ options: [{ value: "a", recommendedProductIds: ["card"], scoreWeight: 3 }] }];
  assert(
    rank(listed, ["a"], [soak, card])[0] === "card:3",
    "...but an answer that names the gift card gets it"
  );

  const defaults = [
    { options: [{ value: "a", recommendedProductIds: ["salve"] }] },
    { options: [{ value: "b", matchBundles: true }] },
    { options: [{ value: "c", matchFeatured: true }] }
  ];
  assert(
    rank(defaults, ["a", "b", "c"], [salve, soak, set]).join(" ") === "set:6 salve:5 soak:3",
    "an answer with no weight counts 5 for its list, 6 for sets, 3 for featured",
    rank(defaults, ["a", "b", "c"], [salve, soak, set]).join(" ")
  );

  const twoAnswers = [
    {
      options: [
        { value: "first", recommendedProductIds: ["salve"], scoreWeight: 5 },
        { value: "second", recommendedProductIds: ["soak"], scoreWeight: 5 }
      ]
    }
  ];
  assert(
    rank(twoAnswers, [null], [soak, salve])[0] === "salve:5" &&
      rank(twoAnswers, ["second"], [soak, salve])[0] === "soak:5",
    "an unanswered question counts as its first answer"
  );

  /* The CMS sets the weights. A sold-out item used to lose a flat 20 points,
     so answers adding up to more than that recommended something nobody
     could buy. */
  const heavy = [
    { options: [{ value: "a", recommendedProductIds: ["gone", "soon"], scoreWeight: 50 }] },
    { options: [{ value: "b", categories: ["soaks"], scoreWeight: 2 }] }
  ];
  const gone = { id: "gone", category: "salves", stock: 0 };
  const soon = { id: "soon", category: "salves", comingSoon: true };
  const heavyRank = rank(heavy, ["a", "b"], [gone, soon, soak]);
  assert(
    heavyRank[0] === "soak:2",
    "what cannot be bought never outranks what can, whatever the weights",
    heavyRank.join(" ")
  );
  assert(
    rank(heavy, ["a", "b"], [gone, soon])[0] === "gone:50",
    "...and still ranks by fit when nothing can be bought"
  );

  const purposeTie = [
    { options: [{ value: "a", recommendedProductIds: ["salve"], scoreWeight: 4 }] },
    { options: [{ value: "b", matchBundles: true, scoreWeight: 4 }] }
  ];
  assert(
    rank(purposeTie, ["a", "b"], [salve, set])[0] === "set:4",
    "equal scores go to the item that fits the last question, the purpose",
    rank(purposeTie, ["a", "b"], [salve, set]).join(" ")
  );
}

console.log("\n7. allergen exclusions & URL state helpers");
{
  const fixtureQuiz = JSON.parse(
    fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/quiz.json"), "utf8")
  );
  const CANONICAL = ["tree-nuts", "beeswax", "baking-soda", "essential-oils", "lanolin", "sls"];
  const step4 = (fixtureQuiz.questions || []).find((q) => q.type === "multi");
  assert(
    !!step4 &&
      CANONICAL.every((k) => step4.options.some((o) => o.value === k)) &&
      step4.options.some((o) => o.exclusive),
    "fixture quiz.json has Step 4 with all 6 canonical allergens plus an exclusive No Sensitivities option"
  );

  // Ground all 48-triple allergen and URL-state checks in static fixtures under
  // scripts/fixtures/catalog/ so live catalog price/stock edits cannot break npm test.
  const FIXTURE_STEP4 = {
    id: "allergens",
    name: "quiz-allergens",
    step: 4,
    type: "multi",
    optional: true,
    title: "Step 4 of 4: Any Ingredients to Avoid? (Optional)",
    options: [
      { value: "none", label: "No Sensitivities", exclusive: true },
      { value: "tree-nuts", label: "Tree Nuts / Almond Oil" },
      { value: "beeswax", label: "Beeswax" },
      { value: "baking-soda", label: "Baking Soda" },
      { value: "essential-oils", label: "Essential Oils" },
      { value: "lanolin", label: "Lanolin" },
      { value: "sls", label: "SLS" }
    ]
  };
  const FIXTURE_ALLERGEN_MAP = {
    "frankincense-salve": ["tree-nuts", "beeswax", "essential-oils"],
    "backroad-soak": ["baking-soda", "essential-oils"],
    "miracle-balm": ["tree-nuts", "beeswax", "lanolin"],
    "sleep-salve": ["tree-nuts", "beeswax", "essential-oils"],
    "beard-salve": ["tree-nuts", "beeswax", "essential-oils"],
    "cream-deodorant": ["tree-nuts", "beeswax", "baking-soda", "essential-oils"],
    "shimmer-oil": ["tree-nuts", "essential-oils"],
    "shea-butter": ["tree-nuts", "beeswax", "essential-oils"],
    "hand-scrub": ["sls"],
    "lavender-soak": ["baking-soda", "essential-oils"],
    "bug-spray": ["essential-oils"],
    "sugar-scrub": ["tree-nuts"],
    "whipped-body-butter": ["tree-nuts"],
    "cleansing-spray": ["essential-oils"],
    "bath-tea": ["baking-soda"],
    "porch-sweep-spray": ["essential-oils"]
  };
  const fixtureFourStepQs = questions.concat([FIXTURE_STEP4]);
  const fixtureAllergenProducts = catalogue.products.map((p) =>
    Object.assign({}, p, { allergens: FIXTURE_ALLERGEN_MAP[p.id] || [] })
  );
  const fixtureAllergenBundles = catalogue.bundles.map((b) =>
    Object.assign({}, b, { isBundle: true })
  );
  const fixtureAllergenItems = fixtureAllergenProducts.concat(fixtureAllergenBundles);
  const fixtureProdById = new Map(fixtureAllergenProducts.map((p) => [p.id, p]));

  assert(
    CANONICAL.every((k) => fixtureAllergenProducts.some((p) => p.allergens.includes(k))) &&
      fixtureAllergenBundles.some((b) =>
        (b.productIds || []).some((id) => (fixtureProdById.get(id)?.allergens || []).length > 0)
      ),
    "static fixture catalog carries all 6 canonical allergens across products and bundles"
  );

  // Build all 48 answer triples from the static fixture quiz.
  const allTriples = [];
  for (const v of vibeQ.options) {
    for (const n of needQ.options) {
      for (const p of purposeQ.options) {
        allTriples.push([v.value, n.value, p.value]);
      }
    }
  }
  assert(
    allTriples.length === 48,
    `constructed all ${allTriples.length} answer triples from fixture`
  );

  // Leaving Step 4 unchecked produces the exact same top-match rankings as the 3-step quiz.
  let sameTopMatch = true;
  for (const triple of allTriples) {
    const r3 = main.rankQuizItems(questions, triple, fixtureAllergenItems);
    const r4Empty = main.rankQuizItems(
      fixtureFourStepQs,
      triple.concat([[]]),
      fixtureAllergenItems,
      []
    );
    const r4None = main.rankQuizItems(
      fixtureFourStepQs,
      triple.concat([["none"]]),
      fixtureAllergenItems,
      ["none"]
    );
    if (r3[0]?.item?.id !== r4Empty[0]?.item?.id || r3[0]?.item?.id !== r4None[0]?.item?.id) {
      sameTopMatch = false;
    }
  }
  assert(
    sameTopMatch,
    "leaving Step 4 unchecked or choosing No Sensitivities preserves identical 3-step top-match rankings"
  );

  // Every single non-empty subset of the 6 canonical allergens (2^6 - 1 = 63 combos)
  // across ALL 48 answer triples (3,024 checks) removes all conflicting products AND bundles.
  const exclCombos = [];
  for (let mask = 1; mask < 1 << CANONICAL.length; mask++) {
    const combo = [];
    for (let bit = 0; bit < CANONICAL.length; bit++) {
      if (mask & (1 << bit)) combo.push(CANONICAL[bit]);
    }
    exclCombos.push(combo);
  }

  let leakFound = null;
  let checkedRuns = 0;
  const filteredByAllergen = new Map(CANONICAL.map((k) => [k, 0]));
  for (const triple of allTriples) {
    for (const excl of exclCombos) {
      checkedRuns += 1;
      const ranked = main.rankQuizItems(
        fixtureFourStepQs,
        triple.concat([excl]),
        fixtureAllergenItems,
        excl
      );
      if (excl.length === 1 && ranked.length < fixtureAllergenItems.length) {
        filteredByAllergen.set(excl[0], filteredByAllergen.get(excl[0]) + 1);
      }
      for (const r of ranked) {
        const it = r.item;
        if (it.isBundle) {
          const members = (it.productIds || [])
            .map((id) => fixtureProdById.get(id))
            .filter(Boolean);
          if (members.some((m) => (m.allergens || []).some((a) => excl.includes(a)))) {
            leakFound = `bundle ${it.id} leaked for [${triple.join("/")}] under [${excl.join(",")}]`;
            break;
          }
        } else if ((it.allergens || []).some((a) => excl.includes(a))) {
          leakFound = `product ${it.id} leaked for [${triple.join("/")}] under [${excl.join(",")}]`;
          break;
        }
      }
      if (leakFound) break;
    }
    if (leakFound) break;
  }
  assert(
    !leakFound &&
      checkedRuns === allTriples.length * exclCombos.length &&
      CANONICAL.every((k) => filteredByAllergen.get(k) === allTriples.length),
    `zero product or bundle allergen leaks across all ${allTriples.length} triples x ${exclCombos.length} canonical allergen combinations (${checkedRuns} runs)`,
    leakFound || JSON.stringify(Object.fromEntries(filteredByAllergen))
  );

  // Fixture-level check for bundle allergen filtering & zero-match exclusion.
  const nutSalve = { id: "nut-salve", category: "salves", allergens: ["tree-nuts"] };
  const safeSoak = { id: "safe-soak", category: "soaks", allergens: [] };
  const nutBundle = { id: "nut-set", isBundle: true, productIds: ["nut-salve", "safe-soak"] };
  const safeBundle = { id: "safe-set", isBundle: true, productIds: ["safe-soak"] };
  const fQs = [
    { options: [{ value: "a", recommendedProductIds: ["nut-salve"], matchBundles: true }] }
  ];
  const filtered = main.rankQuizItems(
    fQs,
    ["a"],
    [nutSalve, safeSoak, nutBundle, safeBundle],
    ["tree-nuts"]
  );
  const filteredIds = filtered.map((r) => r.item.id);
  assert(
    !filteredIds.includes("nut-salve") &&
      !filteredIds.includes("nut-set") &&
      filteredIds.includes("safe-soak") &&
      filteredIds.includes("safe-set"),
    "bundle allergen exclusion filters bundles containing any excluded member allergen",
    filteredIds.join(", ")
  );

  // Fail-closed bundle allergen filtering: empty or unresolved member productIds are excluded.
  const emptyBundle = { id: "empty-set", isBundle: true, productIds: [] };
  const unknownMemberBundle = {
    id: "ghost-set",
    isBundle: true,
    productIds: ["safe-soak", "missing-product-id"]
  };
  const failClosedIds = main
    .rankQuizItems(fQs, ["a"], [safeSoak, emptyBundle, unknownMemberBundle], ["tree-nuts"])
    .map((r) => r.item.id);
  assert(
    !failClosedIds.includes("empty-set") &&
      !failClosedIds.includes("ghost-set") &&
      failClosedIds.includes("safe-soak"),
    "bundle allergen filter fails closed on empty or unresolved productIds",
    failClosedIds.join(", ")
  );

  // Availability rules: inStock:false and all-variants-sold-out are marked unavailable.
  const outByFlag = { id: "flag-out", category: "soaks", inStock: false };
  const outByVariants = {
    id: "var-out",
    category: "soaks",
    variants: {
      options: [
        { label: "Small", soldOut: true },
        { label: "Large", stock: 0 }
      ]
    }
  };
  const availRanked = main.rankQuizItems(fQs, ["a"], [outByFlag, outByVariants, safeSoak], []);
  assert(
    availRanked[0].item.id === "safe-soak" &&
      availRanked.find((r) => r.item.id === "flag-out").available === 0 &&
      availRanked.find((r) => r.item.id === "var-out").available === 0,
    "inStock:false and all-variants-sold-out items rank as unavailable",
    availRanked.map((r) => `${r.item.id}:${r.available}`).join(", ")
  );

  // URL state encode/parse helpers.
  const qh = require("../assets/js/quiz-helpers.js");
  const encoded = qh.encodeQuizState(
    ["gothic-calm", "muscle-soak", "ritual-bath"],
    ["beeswax", "tree-nuts"]
  );
  assert(
    encoded === "gothic-calm.muscle-soak.ritual-bath~beeswax,tree-nuts",
    "encodeQuizState builds compact sorted ?quiz= parameter",
    encoded
  );
  const parsed = qh.parseQuizState("?quiz=" + encoded, fixtureFourStepQs);
  assert(
    !!parsed &&
      parsed.singleVals.join(".") === "gothic-calm.muscle-soak.ritual-bath" &&
      parsed.allergenVals.join(",") === "beeswax,tree-nuts",
    "parseQuizState validates and restores answers and allergen exclusions"
  );
  assert(
    qh.parseQuizState("?quiz=bad.value.here", fixtureFourStepQs) === null &&
      qh.parseQuizState(
        "?quiz=gothic-calm.muscle-soak.ritual-bath~not-an-allergen",
        fixtureFourStepQs
      ) === null &&
      qh.parseQuizState("?quiz=gothic-calm.muscle-soak.ritual-bath~", fixtureFourStepQs) === null &&
      qh.parseQuizState(
        "?quiz=gothic-calm.muscle-soak.ritual-bath~beeswax,beeswax",
        fixtureFourStepQs
      ) === null,
    "parseQuizState rejects invalid, trailing-tilde, and duplicate allergen tokens"
  );
}

console.log("\n8. bundle stock preservation & live onLang re-translation");
{
  const apothecaryQuiz = require("../assets/js/apothecary-quiz.js");
  const attrEsc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  const cssAttrEsc = (s) => String(s ?? "").replace(/(["\\])/g, "\\$1");
  const i18nVarsAttr = (v) => attrEsc(JSON.stringify(v));
  const i18nTplAttr = (k, v) =>
    ' data-i18n-tpl="' + k + '"' + (v ? ' data-i18n-vars="' + i18nVarsAttr(v) + '"' : "");

  const runShowQuizResults = ({ products, bundles, translator }) => {
    const stepEl = {
      dataset: {},
      style: { display: "block" },
      querySelector: () => null,
      querySelectorAll: () => []
    };
    const resultsEl = {
      style: { display: "none" },
      innerHTML: "",
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => []
    };
    const listeners = {};
    const quizSection = {
      addEventListener(evt, fn) {
        listeners[evt] = listeners[evt] || [];
        listeners[evt].push(fn);
      },
      querySelector(sel) {
        if (sel.includes('input[name="quiz-vibe"]:checked')) return { value: "gift" };
        return null;
      },
      querySelectorAll(sel) {
        if (sel === ".quiz-step") return [stepEl];
        return [];
      }
    };
    const prevById = stubDocument.getElementById;
    const prevProducts = global.window.YL_PRODUCTS;
    const prevContent = global.window.YL_CONTENT;
    const prevTranslator = global.window.YL_TRANSLATOR;
    let langHandler = null;

    stubDocument.getElementById = (id) => {
      if (id === "apothecary-quiz-section") return quizSection;
      if (id === "quiz-results-container") return resultsEl;
      return null;
    };
    global.window.YL_PRODUCTS = { products, bundles };
    global.window.YL_CONTENT = {
      quiz: {
        questions: [
          {
            id: "vibe",
            name: "quiz-vibe",
            options: [
              {
                value: "gift",
                label: "Gift",
                recommendedBundleIds: bundles.map((b) => b.id),
                matchBundles: true,
                scoreWeight: 10
              }
            ]
          }
        ]
      }
    };
    global.window.YL_TRANSLATOR = translator || null;

    try {
      const pMap = new Map(products.map((p) => [p.id, p]));
      const quizMod = apothecaryQuiz({
        attrEsc,
        cssAttrEsc,
        i18nVarsAttr,
        i18nTplAttr,
        i18nTr: (_k, _v, fb) => fb,
        variantAttrs: () => "",
        onLang: (fn) => {
          langHandler = fn;
        },
        formatMoney: (n) => "$" + Number(n || 0).toFixed(2),
        pictureHTML: () => "<img/>",
        wireReveal: () => {},
        rootAbsLink: (p) => "/" + p,
        pricePrefixFrom: () => null,
        priceFromHTML: (n) => "$" + Number(n || 0).toFixed(2),
        getProductMap: () => pMap,
        bundlePriceFor: (_b, sum) => sum,
        getLoyaltyConfig: () => ({ enabled: false }),
        loyaltyPointsForPrice: () => 0,
        quizParamName: (q) => q.name
      });
      quizMod.initApothecaryQuiz();
      // Trigger #quiz-submit-btn click to invoke showQuizResults.
      const clickHandlers = listeners.click || [];
      clickHandlers.forEach((fn) =>
        fn({
          detail: 0,
          target: { closest: (sel) => (sel === "#quiz-submit-btn" ? {} : null) }
        })
      );
      return { resultsEl, langHandler };
    } finally {
      stubDocument.getElementById = prevById;
      global.window.YL_PRODUCTS = prevProducts;
      global.window.YL_CONTENT = prevContent;
      global.window.YL_TRANSLATOR = prevTranslator;
    }
  };

  // 8a. Bundle with stock:0 and in-stock member must NOT be recommended over an in-stock product.
  const memberInStock = {
    id: "in-stock-salve",
    name: "In-Stock Salve",
    category: "salves",
    price: 16,
    stock: 5
  };
  const soldOutBundle = {
    id: "sold-out-set",
    name: "Sold-Out Gift Set",
    bundlePrice: 30,
    stock: 0,
    productIds: ["in-stock-salve"]
  };
  const soldOutRun = runShowQuizResults({
    products: [memberInStock],
    bundles: [soldOutBundle]
  });
  assert(
    soldOutRun.resultsEl.innerHTML.includes("In-Stock Salve") &&
      !soldOutRun.resultsEl.innerHTML.includes("Sold-Out Gift Set"),
    "bundle with stock:0 and in-stock members maps as unavailable so in-stock product wins",
    soldOutRun.resultsEl.innerHTML
  );

  // Also verify rankQuizItems gives available:0 when stock:0 is preserved.
  const directRank = main.rankQuizItems(
    [{ options: [{ value: "a", recommendedBundleIds: ["sold-out-set"], scoreWeight: 20 }] }],
    ["a"],
    [memberInStock, Object.assign({}, soldOutBundle, { isBundle: true })]
  );
  assert(
    directRank[0].item.id === "in-stock-salve" &&
      directRank.find((r) => r.item.id === "sold-out-set").available === 0,
    "sold-out bundle with preserved stock:0 receives available:0 in rankQuizItems"
  );

  // 8b. Bundle with positive finite stock and in-stock member preserves stock for data-item-max-quantity.
  const finiteBundle = {
    id: "finite-set",
    name: "Finite Gift Set",
    bundlePrice: 28,
    stock: 4,
    productIds: ["in-stock-salve"]
  };
  const finiteRun = runShowQuizResults({
    products: [
      { id: "in-stock-salve", name: "In-Stock Salve", category: "salves", price: 16, stock: 5 }
    ],
    bundles: [finiteBundle]
  });
  assert(
    finiteRun.resultsEl.innerHTML.includes('data-item-id="bundle-finite-set"') &&
      finiteRun.resultsEl.innerHTML.includes('data-item-max-quantity="4"'),
    "in-stock bundle preserves positive finite stock for data-item-max-quantity",
    finiteRun.resultsEl.innerHTML
  );

  // 8c. Bundle with positive stock but an out-of-stock member still maps to stock:0 (unavailable).
  const outMember = {
    id: "out-member",
    name: "Out Member",
    category: "salves",
    price: 12,
    stock: 0
  };
  const shortMemberBundle = {
    id: "short-member-set",
    name: "Short Member Set",
    bundlePrice: 28,
    stock: 6,
    productIds: ["out-member"]
  };
  const shortRun = runShowQuizResults({
    products: [memberInStock, outMember],
    bundles: [shortMemberBundle]
  });
  assert(
    shortRun.resultsEl.innerHTML.includes("In-Stock Salve") &&
      !shortRun.resultsEl.innerHTML.includes("Short Member Set"),
    "bundle with in-stock bundle inventory but an out-of-stock member still ranks unavailable",
    shortRun.resultsEl.innerHTML
  );

  // 8d. Live language switch invokes YL_TRANSLATOR.translateTree on visible results container.
  const translateCalls = [];
  const translatorStub = {
    getCurrentLanguage: () => "es",
    translateTree(el, lang) {
      translateCalls.push({ el, lang });
    }
  };
  const langRun = runShowQuizResults({
    products: [memberInStock],
    bundles: [],
    translator: translatorStub
  });
  const prevT = global.window.YL_TRANSLATOR;
  global.window.YL_TRANSLATOR = translatorStub;
  try {
    langRun.langHandler({ detail: { lang: "es" } });
  } finally {
    global.window.YL_TRANSLATOR = prevT;
  }
  assert(
    translateCalls.some((c) => c.el === langRun.resultsEl && c.lang === "es"),
    "onLang invokes YL_TRANSLATOR.translateTree on visible quiz results container",
    JSON.stringify(translateCalls.map((c) => c.lang))
  );
}

if (process.env.QUIZ_TABLE) {
  console.log("\nEvery outcome:");
  for (const o of outcomes) {
    console.log(
      `  ${o.answers} -> ${o.winner.name || o.winner.id}` +
        (o.tiedWith.length ? `  (tied with ${o.tiedWith.join(", ")})` : "")
    );
  }
}

console.log(`\nquiz-outcomes.test.js: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
