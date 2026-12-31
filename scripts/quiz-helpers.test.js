#!/usr/bin/env node
"use strict";

/**
 * @fileoverview Unit tests for all 16 exports of assets/js/quiz-helpers.js.
 *
 * Uses static fixtures from scripts/fixtures/catalog/ and deterministic stubs
 * (zero browser launches, zero reads of live assets/data/) so it runs safely
 * inside scripts/run-unit-tests.js's parallel Node pool.
 *
 * Run: node scripts/quiz-helpers.test.js
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

// Capture a controllable window stub BEFORE requiring quiz-helpers.js so `root`
// binds to global.window for syncQuizUrl, wireResultActions, and copyShareLink.
const mockWindow = {
  location: { href: "https://yallternativeliving.com/shop.html" },
  history: { replaceState() {} },
  navigator: {},
  YLCart: null
};
global.window = mockWindow;

const qh = require("../assets/js/quiz-helpers.js");

const fixtureQuiz = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/quiz.json"), "utf8")
);
const fixtureCatalog = JSON.parse(
  fs.readFileSync(path.join(ROOT, "scripts/fixtures/catalog/products.json"), "utf8")
);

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

const quizQuestions3 = fixtureQuiz.questions.filter((q) => q && q.type !== "multi");
const quizQuestions4 = quizQuestions3.concat([FIXTURE_STEP4]);

let passed = 0;
let failed = 0;

function assert(condition, label, detail) {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${label}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${label}${detail ? "\n      " + detail : ""}`);
  }
}

const attrEsc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

const cssAttrEsc = (s) => String(s ?? "").replace(/(["\\])/g, "\\$1");
const formatMoney = (n) =>
  "$" +
  Number(n || 0)
    .toFixed(2)
    .replace(/\.00$/, "");

function makeButtonStub(id) {
  const listeners = {};
  return {
    id,
    hidden: true,
    textContent: "",
    addEventListener(evt, fn) {
      listeners[evt] = listeners[evt] || [];
      listeners[evt].push(fn);
    },
    click() {
      (listeners.click || []).forEach((fn) => fn());
    }
  };
}

async function run() {
  console.log("\n0. export surface");
  const expectedExports = [
    "encodeQuizState",
    "parseQuizState",
    "syncQuizUrl",
    "buildSafetyBarHtml",
    "buildEmptyStateHtml",
    "getRecPrice",
    "itemAddAttrs",
    "buildRunnersHtml",
    "buildResultFooterHtml",
    "wireResultActions",
    "restoreQuizInputs",
    "buildCartLine",
    "getReadyRoutine",
    "copyShareLink",
    "quizVariantPickerHTML",
    "legacyScoreQuizItems"
  ];
  assert(
    expectedExports.every((k) => typeof qh[k] === "function") &&
      Object.keys(qh).length === expectedExports.length,
    `exports all ${expectedExports.length} quiz helper functions`,
    Object.keys(qh).join(", ")
  );

  console.log("\n1. encodeQuizState");
  {
    assert(
      qh.encodeQuizState(null, []) === null &&
        qh.encodeQuizState([], ["beeswax"]) === null &&
        qh.encodeQuizState("gothic-calm", []) === null,
      "returns null for non-array or empty singleVals"
    );
    assert(
      qh.encodeQuizState(["gothic-calm", "muscle-soak", "ritual-bath"]) ===
        "gothic-calm.muscle-soak.ritual-bath",
      "encodes single answers without tilde when exclusions are omitted"
    );
    assert(
      qh.encodeQuizState(["gothic-calm", "muscle-soak", "ritual-bath"], ["none", "", null]) ===
        "gothic-calm.muscle-soak.ritual-bath",
      "omits 'none' and falsy entries from exclusions"
    );
    const unsorted = ["tree-nuts", "beeswax", "none", "baking-soda"];
    const snapshot = unsorted.slice();
    const encoded = qh.encodeQuizState(["gothic-calm", "muscle-soak", "ritual-bath"], unsorted);
    assert(
      encoded === "gothic-calm.muscle-soak.ritual-bath~baking-soda,beeswax,tree-nuts",
      "sorts allergen exclusions alphabetically and separates with tilde",
      encoded
    );
    assert(
      JSON.stringify(unsorted) === JSON.stringify(snapshot),
      "does not mutate caller's exclusion array"
    );
  }

  console.log("\n2. parseQuizState");
  {
    assert(
      qh.parseQuizState("", quizQuestions4) === null &&
        qh.parseQuizState("?other=1", quizQuestions4) === null &&
        qh.parseQuizState("?quiz=gothic-calm.muscle-soak.ritual-bath", []) === null &&
        qh.parseQuizState("?quiz=gothic-calm.muscle-soak.ritual-bath", null) === null,
      "returns null for empty search, missing quiz param, or empty questions"
    );
    const validNoExcl = qh.parseQuizState(
      "?quiz=gothic-calm.muscle-soak.ritual-bath",
      quizQuestions4
    );
    assert(
      !!validNoExcl &&
        validNoExcl.singleVals.join(".") === "gothic-calm.muscle-soak.ritual-bath" &&
        validNoExcl.singleQs.length === 3 &&
        validNoExcl.multiQ &&
        validNoExcl.multiQ.idx === 3 &&
        validNoExcl.allergenVals.length === 0,
      "parses valid 3-answer state with no allergens"
    );
    const validWithExcl = qh.parseQuizState(
      "?quiz=gothic-calm.muscle-soak.ritual-bath~beeswax,tree-nuts",
      quizQuestions4
    );
    assert(
      !!validWithExcl &&
        validWithExcl.singleVals.join(".") === "gothic-calm.muscle-soak.ritual-bath" &&
        validWithExcl.allergenVals.join(",") === "beeswax,tree-nuts",
      "parses valid 3-answer state with canonical allergens"
    );
    assert(
      qh.parseQuizState("?quiz=gothic-calm.muscle-soak", quizQuestions4) === null &&
        qh.parseQuizState("?quiz=gothic-calm.muscle-soak.ritual-bath.extra", quizQuestions4) ===
          null &&
        qh.parseQuizState("?quiz=gothic-calm.unknown.ritual-bath", quizQuestions4) === null &&
        qh.parseQuizState("?quiz=gothic-calm.muscle-soak.ritual-bath~a~b", quizQuestions4) ===
          null &&
        qh.parseQuizState("?quiz=gothic-calm.muscle-soak.ritual-bath~none", quizQuestions4) ===
          null &&
        qh.parseQuizState("?quiz=gothic-calm.muscle-soak.ritual-bath~bogus", quizQuestions4) ===
          null &&
        qh.parseQuizState("?quiz=gothic-calm.muscle-soak.ritual-bath~beeswax", quizQuestions3) ===
          null,
      "rejects wrong answer counts, unknown tokens, multiple tildes, 'none', and allergens without multiQ"
    );
    // Adversarial defect tests
    assert(
      qh.parseQuizState("?quiz=gothic-calm.muscle-soak.ritual-bath~", quizQuestions4) === null,
      "rejects empty trailing tilde (?quiz=...~)"
    );
    assert(
      qh.parseQuizState(
        "?quiz=gothic-calm.muscle-soak.ritual-bath~beeswax,,tree-nuts",
        quizQuestions4
      ) === null &&
        qh.parseQuizState("?quiz=gothic-calm.muscle-soak.ritual-bath~beeswax,", quizQuestions4) ===
          null &&
        qh.parseQuizState("?quiz=gothic-calm.muscle-soak.ritual-bath~,beeswax", quizQuestions4) ===
          null &&
        qh.parseQuizState("?quiz=gothic-calm.muscle-soak.ritual-bath~,", quizQuestions4) === null,
      "rejects empty comma segments in allergen list"
    );
    const dupRes = qh.parseQuizState(
      "?quiz=gothic-calm.muscle-soak.ritual-bath~beeswax,beeswax",
      quizQuestions4
    );
    assert(
      dupRes === null,
      "rejects duplicate allergen tokens (~beeswax,beeswax)",
      JSON.stringify(dupRes)
    );
  }

  console.log("\n3. syncQuizUrl");
  {
    const calls = [];
    mockWindow.location = { href: "https://yallternativeliving.com/shop.html?cat=soaks#top" };
    mockWindow.history = {
      replaceState(state, title, url) {
        calls.push({ state, title, url });
      }
    };
    qh.syncQuizUrl("gothic-calm.muscle-soak.ritual-bath~beeswax");
    assert(
      calls.length === 1 &&
        calls[0].url ===
          "/shop.html?cat=soaks&quiz=gothic-calm.muscle-soak.ritual-bath%7Ebeeswax#top",
      "sets ?quiz= while preserving existing query params and hash",
      JSON.stringify(calls[0])
    );

    mockWindow.location = {
      href: "https://yallternativeliving.com/shop.html?cat=soaks&quiz=abc#top"
    };
    qh.syncQuizUrl(null);
    assert(
      calls.length === 2 && calls[1].url === "/shop.html?cat=soaks#top",
      "deletes ?quiz= when val is falsy",
      JSON.stringify(calls[1])
    );

    // Invalid URL is ignored safely
    mockWindow.location = { href: "://not-a-valid-url" };
    let threw = false;
    try {
      qh.syncQuizUrl("abc");
    } catch {
      threw = true;
    }
    assert(!threw && calls.length === 2, "ignores invalid location.href without throwing");

    // Missing history.replaceState is a safe no-op
    mockWindow.history = null;
    mockWindow.location = { href: "https://yallternativeliving.com/shop.html" };
    qh.syncQuizUrl("abc");
    assert(calls.length === 2, "no-ops cleanly when history.replaceState is unavailable");
  }

  console.log("\n4. buildSafetyBarHtml");
  {
    assert(
      qh.buildSafetyBarHtml([], "<svg/>", attrEsc) === "",
      "returns empty string when exclLabels is empty"
    );
    const bar = qh.buildSafetyBarHtml(['Tree Nuts & "Almonds"', "Beeswax"], "<svg/>", attrEsc);
    assert(
      bar.includes('class="quiz-safety-bar" role="status"') &&
        bar.includes("<svg/>") &&
        bar.includes("Tree Nuts &amp; &quot;Almonds&quot;, Beeswax") &&
        bar.includes('id="quizEditAllergensBtn"'),
      "renders status bar with escaped labels, icon, and Edit sensitivities button",
      bar
    );
    assert(
      bar.includes('data-i18n-tpl="tpl.quizSafe"') &&
        bar.includes("data-i18n-vars=") &&
        bar.includes('data-i18n="quiz.editAllergens"') &&
        bar.includes("<svg/><span "),
      "attaches data-i18n-tpl, data-i18n-vars, and data-i18n while keeping SVG icon outside translated span",
      bar
    );
    const customBar = qh.buildSafetyBarHtml(["<img src=x>", "Beeswax"], "<svg/>", attrEsc, {
      i18nTr: (k, _v, fb) => (k === "quiz.editAllergens" ? "Editar sensibilidades" : fb),
      i18nVarsAttr: (v) => attrEsc(JSON.stringify(v)),
      i18nTplAttr: (k, v) =>
        ' data-i18n-tpl="' + k + '" data-i18n-vars="' + attrEsc(JSON.stringify(v)) + '"'
    });
    assert(
      customBar.includes(">Editar sensibilidades</button>") &&
        customBar.includes("&lt;img src=x&gt;, Beeswax") &&
        !customBar.includes("<img src=x>"),
      "uses passed i18n helpers and escapes unsafe allergen label markup",
      customBar
    );
  }

  console.log("\n5. buildEmptyStateHtml");
  {
    const nonEmpty = qh.buildEmptyStateHtml(
      '<div class="quiz-safety-bar"></div>',
      ["Tree Nuts", "Beeswax"],
      attrEsc
    );
    assert(
      nonEmpty.includes('<div class="quiz-safety-bar"></div>') &&
        nonEmpty.includes(
          "Excluding Tree Nuts, Beeswax filtered out all matching in-stock items for your answers."
        ) &&
        nonEmpty.includes('id="quizEditAllergensCta"') &&
        nonEmpty.includes('id="quizClearAllergensBtn"') &&
        nonEmpty.includes('id="quizRetakeBtn"'),
      "renders exclusion copy, safety bar, and action buttons for non-empty exclLabels",
      nonEmpty
    );
    // Adversarial defect test: empty exclLabels must not render "Excluding  filtered out..."
    const emptyHtml = qh.buildEmptyStateHtml("", [], attrEsc);
    const copyMatch = /<p class="quiz-empty-copy">([\s\S]*?)<\/p>/.exec(emptyHtml);
    const copyText = copyMatch ? copyMatch[1] : "";
    assert(
      copyText.length > 0 && !/\s{2,}/.test(copyText) && !/^Excluding\s+filtered/.test(copyText),
      "renders grammatical fallback copy with no double spaces when exclLabels is empty",
      copyText
    );
    assert(
      nonEmpty.includes('data-i18n="quiz.resultsTitle"') &&
        nonEmpty.includes('data-i18n="quiz.emptyTitle"') &&
        nonEmpty.includes('data-i18n-tpl="tpl.quizEmpty"') &&
        nonEmpty.includes("data-i18n-vars=") &&
        nonEmpty.includes('data-i18n="quiz.editAllergensCta"') &&
        nonEmpty.includes('data-i18n="quiz.clearAllergens"') &&
        nonEmpty.includes('data-i18n="quiz.retake"'),
      "attaches data-i18n and data-i18n-tpl attributes to every user-visible string in non-empty empty state",
      nonEmpty
    );
    assert(
      emptyHtml.includes('data-i18n="quiz.emptyCopy"') &&
        !emptyHtml.includes('data-i18n-tpl="tpl.quizEmpty"'),
      "uses static data-i18n key quiz.emptyCopy when exclLabels is empty",
      emptyHtml
    );

    const esDict = {
      "quiz.resultsTitle": "Tu combinación ideal de la botica",
      "quiz.emptyTitle": "No hay coincidencias con esas exclusiones",
      "quiz.emptyCopy":
        "No se encontraron artículos en existencia que coincidan con tus respuestas.",
      "quiz.editAllergensCta": "Editar sensibilidades",
      "quiz.clearAllergens": "Quitar filtros y ver opciones seguras",
      "quiz.retake": "Volver a hacer el cuestionario"
    };
    const localizedEmpty = qh.buildEmptyStateHtml("", [], attrEsc, {
      i18nTr: (k, _v, fb) => esDict[k] || fb
    });
    assert(
      Object.values(esDict).every((val) => localizedEmpty.includes(val)),
      "applies optional i18nTr helper to all static empty-state labels",
      localizedEmpty
    );

    // Locale parity across source JSON and compiled JS bundles for all allergen UI keys.
    const enJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/locales/en.json"), "utf8")
    ).phrases;
    const esJson = JSON.parse(
      fs.readFileSync(path.join(ROOT, "assets/data/locales/es.json"), "utf8")
    ).phrases;
    const enJs = require("../assets/js/locales/en.js").phrases;
    const esJs = require("../assets/js/locales/es.js").phrases;
    const requiredKeys = [
      "quiz.resultsTitle",
      "quiz.retake",
      "quiz.editAllergens",
      "quiz.editAllergensCta",
      "quiz.emptyTitle",
      "quiz.emptyCopy",
      "quiz.clearAllergens",
      "tpl.quizSafe",
      "tpl.quizEmpty"
    ];
    const parityOk = requiredKeys.every(
      (k) =>
        typeof enJson[k] === "string" &&
        enJson[k].length > 0 &&
        typeof esJson[k] === "string" &&
        esJson[k].length > 0 &&
        esJson[k] !== enJson[k] &&
        enJs[k] === enJson[k] &&
        esJs[k] === esJson[k]
    );
    assert(
      parityOk,
      "all allergen safety bar and empty-state keys exist in EN/ES JSON and compiled JS bundles",
      requiredKeys.map((k) => `${k}: en=${!!enJson[k]} es=${!!esJson[k]}`).join(", ")
    );
  }

  console.log("\n6. getRecPrice");
  {
    const pMap = new Map(fixtureCatalog.products.map((p) => [p.id, p]));
    const firstProd = fixtureCatalog.products[0];
    const firstBundle = fixtureCatalog.bundles[0];
    assert(
      qh.getRecPrice({ price: 0 }, pMap, () => 99) === 0 &&
        qh.getRecPrice(firstProd, pMap, () => 99) === firstProd.price,
      "prefers numeric price (including 0)"
    );
    assert(
      qh.getRecPrice({ bundlePrice: 32, regularPrice: 40 }, pMap, () => 99) === 32 &&
        qh.getRecPrice({ regularPrice: 40 }, pMap, () => 99) === 40,
      "falls back to bundlePrice then regularPrice"
    );
    let receivedSum = null;
    const computedBundle = { id: firstBundle.id, productIds: firstBundle.productIds };
    const expectedSum = firstBundle.productIds.reduce((s, id) => {
      const p = pMap.get(id);
      return s + (p ? p.originalPrice || p.price || 0 : 0);
    }, 0);
    const bPrice = qh.getRecPrice(computedBundle, pMap, (it, sum, floor) => {
      receivedSum = sum;
      return Math.max(floor, sum - 5);
    });
    assert(
      receivedSum === expectedSum && bPrice === expectedSum - 5,
      "computes bundle price from member products via bundlePriceFor when explicit price is absent",
      `sum=${receivedSum} expected=${expectedSum} price=${bPrice}`
    );
    assert(
      qh.getRecPrice({ id: "mystery" }, pMap, () => 99) === 0,
      "returns 0 when no price fields or productIds exist"
    );
  }

  console.log("\n7. itemAddAttrs");
  {
    const ctx = { attrEsc, quizItemImage: (it) => it.image || "assets/img/logo.png" };
    const prodAttrs = qh.itemAddAttrs(
      {
        id: "sleep-salve",
        name: 'Sleep "Deep" Salve',
        image: "assets/img/sleep.jpg",
        blurb: "Calm <nights>",
        stock: 7
      },
      18.5,
      ctx
    );
    assert(
      prodAttrs.includes('data-item-id="sleep-salve"') &&
        prodAttrs.includes('data-item-name="Sleep &quot;Deep&quot; Salve"') &&
        prodAttrs.includes('data-item-price="18.50"') &&
        prodAttrs.includes('data-item-image="assets/img/sleep.jpg"') &&
        prodAttrs.includes('data-item-description="Calm &lt;nights&gt;"') &&
        prodAttrs.includes('data-item-max-quantity="7"'),
      "formats escaped product data attributes with stock max-quantity",
      prodAttrs
    );
    const bundleAttrs = qh.itemAddAttrs(
      { id: "night-ritual-set", name: "Night Ritual Set", isBundle: true, stock: 0 },
      NaN,
      ctx
    );
    assert(
      bundleAttrs.includes('data-item-id="bundle-night-ritual-set"') &&
        bundleAttrs.includes('data-item-price="0.00"') &&
        bundleAttrs.includes('data-item-description=""') &&
        !bundleAttrs.includes("data-item-max-quantity"),
      "prefixes bundle IDs, defaults invalid price to 0.00, and omits max-quantity when stock <= 0",
      bundleAttrs
    );
  }

  console.log("\n8. buildRunnersHtml");
  {
    const runnerCtx = {
      attrEsc,
      getRecPrice: (it) => it.price || 0,
      isDirectAddReady: (it) => !!it._ready,
      quizVariantAttrs: (it) => (it._vAttr ? " " + it._vAttr : ""),
      isCardItem: (it) => it.id === "yallternative-gift-card",
      rootAbsLink: (p) => "/" + p,
      quizItemHref: (it) =>
        it.isBundle ? "/shop.html#set-" + it.id : "/products/" + it.id + ".html",
      pictureHTML: (item) => `<img alt="" src="${item.image}">`,
      quizItemImage: (it) => it.image || "assets/img/logo.png",
      itemPriceHtml: (_it, pVal) => formatMoney(pVal)
    };
    assert(qh.buildRunnersHtml([], runnerCtx) === "", "returns empty string for empty runner list");
    const html = qh.buildRunnersHtml(
      [
        {
          id: "bug-spray",
          name: "Bug Spray",
          price: 14,
          image: "assets/img/bug.jpg",
          _ready: true,
          _vAttr: 'data-item-custom1-name="Size"'
        },
        { id: "lavender-soak", name: "Lavender Soak", price: 10, _ready: false },
        { id: "yallternative-gift-card", name: "Gift Card", price: 25, _ready: false }
      ],
      runnerCtx
    );
    assert(
      html.includes('class="quiz-runner-add yl-add-item"') &&
        html.includes('data-item-id="bug-spray"') &&
        html.includes('data-item-custom1-name="Size"') &&
        html.includes(">Add to Cart</button>"),
      "renders direct-add button for ready runner-up items",
      html
    );
    assert(
      html.includes(
        'class="quiz-runner-choose" href="/products/lavender-soak.html">Choose Options</a>'
      ) &&
        html.includes('class="quiz-runner-choose" href="/shop.html#gift-cards">Choose Options</a>'),
      "renders Choose Options links with gift-card override for non-direct-add items",
      html
    );
  }

  console.log("\n9. buildResultFooterHtml");
  {
    const footer = qh.buildResultFooterHtml("Take <Quiz> Again", attrEsc);
    assert(
      footer.includes('id="quizAddRoutineBtn" hidden') &&
        footer.includes('id="quizShareBtn"') &&
        footer.includes(
          'id="quizRetakeBtn" data-i18n="quiz.retake">Take &lt;Quiz&gt; Again</button>'
        ) &&
        footer.includes('id="quizShareStatus" role="status" aria-live="polite"'),
      "renders routine button, share button, escaped retake label, and live share status",
      footer
    );
  }

  console.log("\n10. wireResultActions");
  {
    const routineBtn = makeButtonStub("quizAddRoutineBtn");
    const editBtn = makeButtonStub("quizEditAllergensBtn");
    const shareBtn = makeButtonStub("quizShareBtn");
    const shareStatus = makeButtonStub("quizShareStatus");
    const els = {
      quizAddRoutineBtn: routineBtn,
      quizEditAllergensBtn: editBtn,
      quizShareBtn: shareBtn,
      quizShareStatus: shareStatus
    };

    let readyItems = [{ id: "a", price: 12, variantDelta: 0 }];
    let closedCount = 0;
    let editCount = 0;
    const addedBatches = [];
    const modal = {};

    mockWindow.location = { href: "https://yallternativeliving.com/shop.html?quiz=test" };
    mockWindow.navigator = {};
    mockWindow.YLCart = {
      addItems(items) {
        addedBatches.push(items);
      }
    };

    const updateRoutineBtn = qh.wireResultActions({
      byId: (id) => els[id] || null,
      getReadyRoutine: () => readyItems,
      formatMoney,
      modal,
      closeQuizModal: () => {
        closedCount += 1;
      },
      goToAllergenStep: () => {
        editCount += 1;
      }
    });

    assert(
      routineBtn.hidden === true,
      "hides #quizAddRoutineBtn when fewer than 2 items are ready"
    );
    routineBtn.click();
    assert(
      closedCount === 0 && addedBatches.length === 0,
      "clicking hidden/under-threshold routine button is a no-op"
    );

    readyItems = [
      { id: "a", price: 12, variantDelta: 3 },
      { id: "b", price: 15, variantDelta: 0 }
    ];
    updateRoutineBtn();
    assert(
      routineBtn.hidden === false &&
        routineBtn.textContent === "Add Full Routine (2 items \u00b7 $30)",
      "shows #quizAddRoutineBtn with item count and total including variantDelta",
      routineBtn.textContent
    );

    routineBtn.click();
    assert(
      modal._ylCartHandoff === true &&
        closedCount === 1 &&
        addedBatches.length === 1 &&
        addedBatches[0].length === 2,
      "clicking #quizAddRoutineBtn sets cart handoff, closes modal, and batches YLCart.addItems"
    );

    editBtn.click();
    assert(editCount === 1, "clicking #quizEditAllergensBtn calls goToAllergenStep");

    shareBtn.click();
    assert(
      shareStatus.textContent === "https://yallternativeliving.com/shop.html?quiz=test",
      "clicking #quizShareBtn triggers copyShareLink into #quizShareStatus",
      shareStatus.textContent
    );
  }

  console.log("\n11. restoreQuizInputs");
  {
    const radios = {
      'input[name="quiz-vibe"][value="gothic-calm"]': { checked: false },
      'input[name="quiz-need"][value="muscle-soak"]': { checked: false },
      'input[name="quiz-intent"][value="ritual-bath"]': { checked: false }
    };
    const checkboxes = [
      { value: "none", dataset: { exclusive: "true" }, checked: false },
      { value: "tree-nuts", dataset: {}, checked: false },
      { value: "beeswax", dataset: {}, checked: false },
      { value: "sls", dataset: {}, checked: true }
    ];
    const quizSection = {
      querySelector: (sel) => radios[sel] || null,
      querySelectorAll: (sel) => (sel === 'input[name="quiz-allergens"]' ? checkboxes : [])
    };
    const groupNames = ["quiz-vibe", "quiz-need", "quiz-intent", "quiz-allergens"];

    const parsedWithExcl = qh.parseQuizState(
      "?quiz=gothic-calm.muscle-soak.ritual-bath~beeswax,tree-nuts",
      quizQuestions4
    );
    qh.restoreQuizInputs(quizSection, groupNames, parsedWithExcl, cssAttrEsc);
    assert(
      Object.values(radios).every((r) => r.checked) &&
        !checkboxes[0].checked &&
        checkboxes[1].checked &&
        checkboxes[2].checked &&
        !checkboxes[3].checked,
      "restores checked radios and exact allergen checkboxes when allergens are present"
    );

    const parsedNoExcl = qh.parseQuizState(
      "?quiz=gothic-calm.muscle-soak.ritual-bath",
      quizQuestions4
    );
    qh.restoreQuizInputs(quizSection, groupNames, parsedNoExcl, cssAttrEsc);
    assert(
      checkboxes[0].checked &&
        !checkboxes[1].checked &&
        !checkboxes[2].checked &&
        !checkboxes[3].checked,
      "checks exclusive 'none' checkbox and clears allergen boxes when allergenVals is empty"
    );
  }

  console.log("\n12. buildCartLine");
  {
    const ctx = {
      getRecPrice: (it) => it.price || it.bundlePrice || 0,
      quizItemImage: (it) => it.image || "assets/img/logo.png",
      optionDelta: (it, label) => {
        const opt = (it.variants?.options || []).find((o) => o.label === label);
        return opt?.priceDelta || 0;
      }
    };
    const plain = qh.buildCartLine(
      { id: "bug-spray", name: "Bug Spray", price: 14, category: "salves", stock: 5 },
      "",
      ctx
    );
    assert(
      plain.id === "bug-spray" &&
        plain.price === 14 &&
        plain.category === "salves" &&
        plain.variantName === "" &&
        plain.variantLabel === "" &&
        plain.variantDelta === 0 &&
        plain.maxQty === 5 &&
        plain.qty === 1,
      "builds cart line for simple product without variants",
      JSON.stringify(plain)
    );

    const singleOpen = qh.buildCartLine(
      {
        id: "lavender-soak",
        name: "Lavender Soak",
        price: 10,
        category: "soaks",
        stock: 0,
        variants: {
          name: "Size",
          options: [
            { label: "8 oz", soldOut: true, priceDelta: 0 },
            { label: "24 oz", priceDelta: 8 }
          ]
        }
      },
      "",
      ctx
    );
    assert(
      singleOpen.variantName === "Size" &&
        singleOpen.variantLabel === "24 oz" &&
        singleOpen.variantDelta === 8 &&
        singleOpen.maxQty === null,
      "auto-selects sole open variant, applies optionDelta, and nulls non-positive maxQty",
      JSON.stringify(singleOpen)
    );

    const bundleLine = qh.buildCartLine(
      { id: "night-ritual-set", name: "Night Ritual Set", bundlePrice: 36, isBundle: true },
      "",
      ctx
    );
    assert(
      bundleLine.id === "bundle-night-ritual-set" &&
        bundleLine.category === "bundles" &&
        bundleLine.price === 36,
      "builds bundle cart line with bundle- prefix and bundles category",
      JSON.stringify(bundleLine)
    );
  }

  console.log("\n13. getReadyRoutine");
  {
    const match = {
      id: "lavender-soak",
      name: "Lavender Soak",
      price: 10,
      variants: {
        name: "Size",
        options: [
          { label: "8 oz", priceDelta: 0 },
          { label: "24 oz", priceDelta: 8 }
        ]
      }
    };
    const r1 = { id: "bug-spray", name: "Bug Spray", price: 14, _ready: true };
    const r2 = { id: "hand-scrub", name: "Hand Scrub", price: 12, _ready: true };
    const r3 = { id: "shimmer-oil", name: "Shimmer Oil", price: 18, _ready: false };

    const baseCtx = {
      getRecPrice: (it) => it.price || 0,
      quizItemImage: () => "assets/img/logo.png",
      optionDelta: (it, label) =>
        (it.variants?.options || []).find((o) => o.label === label)?.priceDelta || 0,
      isOff: (it) => !!it._off,
      isDirectAddReady: (it) => !!it._ready,
      isGiftCardMatch: false,
      matchBundleVariants: false,
      needsChoice: true,
      results: { querySelector: () => null }
    };

    const withoutPick = qh.getReadyRoutine(match, [r1, r1, r2, r3], baseCtx);
    assert(
      withoutPick.map((x) => x.id).join(",") === "bug-spray,hand-scrub",
      "omits unpicked variant match, skips unready runners, and deduplicates by id",
      withoutPick.map((x) => x.id).join(",")
    );

    const withPick = qh.getReadyRoutine(match, [r1, r2], {
      ...baseCtx,
      results: { querySelector: () => ({ value: "24 oz" }) }
    });
    assert(
      withPick.length === 3 &&
        withPick[0].id === "lavender-soak" &&
        withPick[0].variantLabel === "24 oz" &&
        withPick[0].variantDelta === 8,
      "includes match with picked variant when radio is checked",
      JSON.stringify(withPick[0])
    );

    const giftCardExcluded = qh.getReadyRoutine(match, [r1], {
      ...baseCtx,
      needsChoice: false,
      isGiftCardMatch: true
    });
    const offExcluded = qh.getReadyRoutine({ ...match, _off: true }, [r1], {
      ...baseCtx,
      needsChoice: false
    });
    const bundleVarExcluded = qh.getReadyRoutine(match, [r1], {
      ...baseCtx,
      needsChoice: false,
      matchBundleVariants: true
    });
    assert(
      giftCardExcluded.length === 1 && offExcluded.length === 1 && bundleVarExcluded.length === 1,
      "excludes match when isOff, isGiftCardMatch, or matchBundleVariants is true"
    );
  }

  console.log("\n14. copyShareLink");
  {
    mockWindow.location = { href: "https://yallternativeliving.com/shop.html?quiz=ok" };

    // Clipboard resolves
    const statusOk = { textContent: "" };
    let written = null;
    mockWindow.navigator = {
      clipboard: {
        writeText(text) {
          written = text;
          return Promise.resolve();
        }
      }
    };
    qh.copyShareLink(statusOk);
    await new Promise((r) => setImmediate(r));
    assert(
      written === "https://yallternativeliving.com/shop.html?quiz=ok" &&
        statusOk.textContent === "Result link copied!",
      "sets 'Result link copied!' when clipboard.writeText resolves",
      statusOk.textContent
    );

    // Clipboard rejects -> URL fallback
    const statusRej = { textContent: "" };
    mockWindow.navigator = {
      clipboard: {
        writeText() {
          return Promise.reject(new Error("denied"));
        }
      }
    };
    qh.copyShareLink(statusRej);
    await new Promise((r) => setImmediate(r));
    assert(
      statusRej.textContent === "https://yallternativeliving.com/shop.html?quiz=ok",
      "falls back to showing URL when clipboard.writeText rejects",
      statusRej.textContent
    );

    // No clipboard API -> URL fallback
    const statusNoApi = { textContent: "" };
    mockWindow.navigator = {};
    qh.copyShareLink(statusNoApi);
    assert(
      statusNoApi.textContent === "https://yallternativeliving.com/shop.html?quiz=ok",
      "falls back to showing URL when navigator.clipboard is absent",
      statusNoApi.textContent
    );

    // Null statusEl does not throw
    let threw = false;
    try {
      qh.copyShareLink(null);
    } catch {
      threw = true;
    }
    assert(!threw, "handles null statusEl without throwing");
  }

  console.log("\n15. quizVariantPickerHTML");
  {
    const withSpread = qh.quizVariantPickerHTML(
      {
        price: 10,
        variants: {
          name: 'Jar "Size"',
          options: [
            { label: "8 oz", priceDelta: 0 },
            { label: "16 oz", priceDelta: 6, soldOut: true },
            { label: "24 oz", priceDelta: 8, stock: 5 }
          ]
        }
      },
      attrEsc,
      formatMoney
    );
    assert(
      withSpread.includes("<legend>Jar &quot;Size&quot;</legend>") &&
        withSpread.includes('class="pdp-variant-option is-sold-out"') &&
        withSpread.includes("disabled") &&
        withSpread.includes("<small>sold out</small>") &&
        withSpread.includes("&middot; $10") &&
        withSpread.includes("&middot; $18"),
      "renders fieldset, escaped legend, sold-out disabled state, and price spread",
      withSpread
    );

    const flatPrice = qh.quizVariantPickerHTML(
      {
        price: 12,
        variants: {
          options: [
            { label: "Lavender", priceDelta: 0 },
            { label: "Cedar", priceDelta: 0 }
          ]
        }
      },
      attrEsc,
      formatMoney
    );
    assert(
      flatPrice.includes("<legend>Option</legend>") && !flatPrice.includes("pdp-variant-price"),
      "defaults legend to 'Option' and omits price suffix when all deltas are 0",
      flatPrice
    );
  }

  console.log("\n16. legacyScoreQuizItems");
  {
    const items = [
      { id: "sleep-salve", category: "salves", featured: true },
      { id: "shimmer-oil", category: "body", featured: false },
      { id: "protection-keychain", category: "ritual", featured: false },
      { id: "bath-tea", category: "soaks", featured: false },
      { id: "night-ritual-set", category: "bundles", isBundle: true },
      { id: "frankincense-salve", category: "salves", _off: true }
    ];
    const makeSection = (answers) => ({
      querySelector(sel) {
        const m = /input\[name="quiz-([^"]+)"\]:checked/.exec(sel);
        return m && answers[m[1]] ? { value: answers[m[1]] } : null;
      }
    });

    // Defaults (gothic-calm / hydration / treat-myself): sleep-salve = 5 + 4 + 3 = 12
    const defaultRanked = qh.legacyScoreQuizItems(items, makeSection({}), (it) => !!it._off);
    assert(
      defaultRanked[0].item.id === "sleep-salve" &&
        defaultRanked[0].score === 12 &&
        defaultRanked[0].available === 1 &&
        defaultRanked[defaultRanked.length - 1].item.id === "frankincense-salve" &&
        defaultRanked[defaultRanked.length - 1].available === 0 &&
        defaultRanked[defaultRanked.length - 1].score < 0,
      "uses defaults when unchecked, ranks highest first, and penalizes unavailable items by -20",
      defaultRanked.map((r) => `${r.item.id}:${r.score}:${r.available}`).join(", ")
    );

    // hexing-energy / apparel-lifestyle / gift-bestie: protection-keychain = 5 + 4 + 6 = 15
    const hexRanked = qh.legacyScoreQuizItems(
      items,
      makeSection({ vibe: "hexing-energy", need: "apparel-lifestyle", intent: "gift-bestie" }),
      (it) => !!it._off
    );
    assert(
      hexRanked[0].item.id === "protection-keychain" && hexRanked[0].score === 15,
      "scores hexing-energy + apparel-lifestyle + gift-bestie accurately",
      hexRanked.map((r) => `${r.item.id}:${r.score}`).join(", ")
    );

    // ritual-rest / muscle-soak / ritual-bath: bath-tea = 5 + 4 + 5 = 14
    const bathRanked = qh.legacyScoreQuizItems(
      items,
      makeSection({ vibe: "ritual-rest", need: "muscle-soak", intent: "ritual-bath" }),
      (it) => !!it._off
    );
    assert(
      bathRanked[0].item.id === "bath-tea" && bathRanked[0].score === 14,
      "scores ritual-rest + muscle-soak + ritual-bath accurately",
      bathRanked.map((r) => `${r.item.id}:${r.score}`).join(", ")
    );

    // daily-soothe / herbal-salve / treat-myself
    const sootheRanked = qh.legacyScoreQuizItems(
      items,
      makeSection({ vibe: "daily-soothe", need: "herbal-salve", intent: "treat-myself" }),
      () => false
    );
    assert(
      sootheRanked[0].item.id === "frankincense-salve" && sootheRanked[0].score === 9,
      "scores daily-soothe + herbal-salve accurately when available",
      sootheRanked.map((r) => `${r.item.id}:${r.score}`).join(", ")
    );
  }

  console.log(`\nquiz-helpers.test.js: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

run().catch((err) => {
  console.error("FATAL ERROR IN quiz-helpers.test.js:", err);
  process.exit(1);
});
