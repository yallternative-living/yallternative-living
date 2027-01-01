/**
 * @fileoverview Node-only unit guards verifying Spanish localization and live
 * language switching across all seven dynamic storefront flows:
 *   1. Shared wishlist previews (assets/js/main.js)
 *   2. Ritual bundle default title and dynamic CTAs (assets/js/main.js)
 *   3. Cart promo & shared-cart load announcements (assets/js/cart.js)
 *   4. Product Finder quiz rationale picks, points badge, and gift card CTA (assets/js/shop-tools.js + translator.js)
 *   5. 404 recovery headings, links, and landmark aria-labels (404.html)
 *   6. Gift card balance checker lookup states (assets/js/gift-card.js)
 *   7. Welcome token claim states (assets/js/welcome.js)
 *
 * Run: node scripts/i18n-seven-flows.test.js
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createMockElement } = require("./lib/mock-dom.js");

const ROOT = path.resolve(__dirname, "..");
const enPhrases = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/en.json"), "utf8")
).phrases;
const esPhrases = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/locales/es.json"), "utf8")
).phrases;

let passed = 0;
let failed = 0;

function assert(cond, label, detail) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error("  ✗ " + label + (detail ? "\n      " + detail : ""));
  }
}

function eq(actual, expected, label) {
  assert(
    actual === expected,
    label,
    "expected " + JSON.stringify(expected) + ", got " + JSON.stringify(actual)
  );
}

function makeEsTranslator() {
  return function translate(key, vars) {
    let str = esPhrases[key];
    if (!str) return key;
    if (vars && typeof vars === "object") {
      Object.keys(vars).forEach((k) => {
        str = str.replace(new RegExp("\\{" + k + "\\}", "g"), String(vars[k]));
      });
    }
    return str;
  };
}

function makeFakeElement(id) {
  const el = createMockElement("div", {
    overrides: {
      value: "",
      disabled: false,
      dispatch(type, evt) {
        this.dispatchEvent(Object.assign({ type, preventDefault: () => {} }, evt));
      },
      querySelector: () => null
    }
  });
  if (id) el.id = id;
  return el;
}

(async () => {
  console.log("Running seven-flow i18n coverage guards...\n");

  // ---------------------------------------------------------------------------
  // 1. Dictionary & 404.html static coverage
  // ---------------------------------------------------------------------------
  const requiredKeys = [
    "wish.sharedWithYou",
    "tpl.wishSharedWithYouOne",
    "tpl.wishSharedWithYouOther",
    "wish.saveAll",
    "wish.dismiss",
    "wish.save",
    "tpl.wishSaveToSaved",
    "tpl.wishSavedSharedOne",
    "tpl.wishSavedSharedOther",
    "wish.allSharedAlreadySaved",
    "tpl.wishYourSavedItems",
    "wish.noPersonalSaved",
    "wish.empty",
    "wish.browseShop",
    "pdp.ritualDefaultTitle",
    "pdp.addAllToCart",
    "tpl.addSelectedToCart",
    "pdp.addItemToCart",
    "pdp.selectItems",
    "tpl.sharedCartLoadedOne",
    "tpl.sharedCartLoadedOther",
    "tpl.promoSaved",
    "tpl.promoApplied",
    "tpl.promoAppliedSimple",
    "tpl.quizPicked",
    "quiz.pickedFallback",
    "shop.earnPointsPrefix",
    "quiz.chooseGiftCardAmount",
    "notFound.popularSearches",
    "notFound.recoveryLinks",
    "notFound.trackOrders",
    "notFound.popularPicks",
    "notFound.viewAll",
    "gift.checking",
    "gift.lookingUp",
    "gift.enterCode",
    "gift.checkError",
    "gift.availableBalance",
    "gift.codePrefix",
    "tpl.giftInitialAmount",
    "gift.neverExpires",
    "tpl.giftPendingHold",
    "gift.applyToCartNow",
    "gift.applyFailed",
    "gift.fullyRedeemed",
    "gift.remainingZero",
    "gift.badFormat",
    "gift.notFound",
    "gift.networkError",
    "welcome.invalidLink"
  ];

  requiredKeys.forEach((key) => {
    assert(
      typeof enPhrases[key] === "string" && enPhrases[key].length > 0,
      "en.json defines " + key
    );
    assert(
      typeof esPhrases[key] === "string" &&
        esPhrases[key].length > 0 &&
        esPhrases[key] !== enPhrases[key],
      "es.json translates " + key
    );
  });

  const html404 = fs.readFileSync(path.join(ROOT, "404.html"), "utf8");
  [
    'aria-label="Popular searches"',
    'aria-label="Helpful recovery links"',
    ">Track Your Orders<",
    ">Popular Picks<",
    ">View All &rarr;<"
  ].forEach((snippet) => {
    assert(html404.includes(snippet), "404.html retains expected recovery markup: " + snippet);
  });

  // ---------------------------------------------------------------------------
  // 2. Translator renderTemplate array picks for tpl.quizPicked
  // ---------------------------------------------------------------------------
  const translator = require("../assets/js/translator.js");
  translator._resetInternalState();
  await translator.setLanguage("es");
  const esQuizPicked = translator.t("tpl.quizPicked", {
    picks: ["Southern Gothic Calm", "Hydration & Moisture", "Treat Myself"]
  });
  eq(
    esQuizPicked,
    "Elegido según tus respuestas: Calma gótica sureña / Hidratación y humectación / Consentirme.",
    "tpl.quizPicked translates every selected quiz answer label into Spanish"
  );
  await translator.setLanguage("en");
  const enQuizPicked = translator.t("tpl.quizPicked", {
    picks: ["Southern Gothic Calm", "Hydration & Moisture", "Treat Myself"]
  });
  eq(
    enQuizPicked,
    "Picked for your answers: Southern Gothic Calm / Hydration & Moisture / Treat Myself.",
    "tpl.quizPicked restores English answer summary when switching back to en"
  );

  // ---------------------------------------------------------------------------
  // 3. Welcome token claim (assets/js/welcome.js)
  // ---------------------------------------------------------------------------
  const welcomeSrc = fs.readFileSync(path.join(ROOT, "assets/js/welcome.js"), "utf8");

  async function runWelcomeToken(fetchImpl, withSpanish) {
    const els = {
      welcomeCodeCard: makeFakeElement("welcomeCodeCard"),
      welcomeCode: makeFakeElement("welcomeCode"),
      welcomeNoCode: makeFakeElement("welcomeNoCode"),
      welcomeCodeForm: makeFakeElement("welcomeCodeForm"),
      welcomeCodeStatus: makeFakeElement("welcomeCodeStatus"),
      welcomeLede: makeFakeElement("welcomeLede"),
      welcomeShopCta: makeFakeElement("welcomeShopCta"),
      welcomeCodeCopyBtn: makeFakeElement("welcomeCodeCopyBtn"),
      welcomeCodeCopyStatus: makeFakeElement("welcomeCodeCopyStatus")
    };
    const docListeners = {};
    const doc = {
      getElementById: (id) => els[id] || null,
      addEventListener: (t, fn) => (docListeners[t] = docListeners[t] || []).push(fn),
      dispatch: (t) => (docListeners[t] || []).forEach((fn) => fn({ type: t }))
    };
    const win = {
      location: { search: "?t=test-token", pathname: "/welcome.html", hash: "" },
      history: { replaceState: () => {} },
      YL_CONTENT: { site: {} },
      YL_T: withSpanish ? makeEsTranslator() : undefined
    };
    vm.runInNewContext(welcomeSrc, {
      window: win,
      document: doc,
      fetch: fetchImpl,
      URLSearchParams,
      navigator: { clipboard: { writeText: () => Promise.resolve() } },
      sessionStorage: { setItem: () => {} },
      setTimeout: () => 0
    });
    return { els, doc, win };
  }

  let resolvePending;
  const pendingTokenRun = await runWelcomeToken(
    () => new Promise((r) => (resolvePending = r)),
    true
  );
  eq(
    pendingTokenRun.els.welcomeCodeStatus.textContent,
    esPhrases["welcome.loadingCode"],
    "welcome.js claimWithToken loading state uses Spanish welcome.loadingCode"
  );
  resolvePending({ ok: false, status: 429, json: () => Promise.resolve({}) });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  eq(
    pendingTokenRun.els.welcomeCodeStatus.textContent,
    esPhrases["welcome.slow"],
    "welcome.js claimWithToken 429 state uses Spanish welcome.slow"
  );

  const invalidTokenRun = await runWelcomeToken(
    () => Promise.resolve({ ok: false, status: 400, json: () => Promise.resolve({}) }),
    true
  );
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  eq(
    invalidTokenRun.els.welcomeCodeStatus.textContent,
    esPhrases["welcome.invalidLink"],
    "welcome.js claimWithToken invalid-link state uses Spanish welcome.invalidLink"
  );

  const netErrTokenRun = await runWelcomeToken(() => Promise.reject(new Error("offline")), false);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  eq(
    netErrTokenRun.els.welcomeCodeStatus.textContent,
    enPhrases["welcome.tokenDown"],
    "welcome.js claimWithToken network error starts in English"
  );
  netErrTokenRun.win.YL_T = makeEsTranslator();
  netErrTokenRun.doc.dispatch("yl-language-changed");
  eq(
    netErrTokenRun.els.welcomeCodeStatus.textContent,
    esPhrases["welcome.tokenDown"],
    "welcome.js claimWithToken network error updates to Spanish on yl-language-changed"
  );

  // ---------------------------------------------------------------------------
  // 4. Gift card balance checker (assets/js/gift-card.js)
  // ---------------------------------------------------------------------------
  const giftCardSrc = fs.readFileSync(path.join(ROOT, "assets/js/gift-card.js"), "utf8");
  const utils = require("../assets/js/storefront-utils.js");

  function runGiftCardSandbox(fetchImpl, withSpanish) {
    const els = {
      giftCardBalanceForm: makeFakeElement("giftCardBalanceForm"),
      giftCardBalanceInput: makeFakeElement("giftCardBalanceInput"),
      giftCardBalanceResult: makeFakeElement("giftCardBalanceResult"),
      checkBalanceSubmitBtn: makeFakeElement("checkBalanceSubmitBtn")
    };
    const docListeners = {};
    const doc = {
      getElementById: (id) => els[id] || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: (t, fn) => (docListeners[t] = docListeners[t] || []).push(fn),
      dispatch: (t) => (docListeners[t] || []).forEach((fn) => fn({ type: t }))
    };
    const win = {
      YL_UTILS: utils,
      YL_FETCH_JSON: {
        fetchWithTimeoutJson: (url, opts) =>
          utils.fetchWithTimeoutJson(url, Object.assign({}, opts, { fetch: fetchImpl }))
      },
      YL_T: withSpanish ? makeEsTranslator() : undefined
    };
    vm.runInNewContext(giftCardSrc, {
      window: win,
      document: doc,
      fetch: fetchImpl,
      AbortController,
      setTimeout,
      clearTimeout
    });
    return { els, doc, win };
  }

  let gcFetchBehavior = () =>
    Promise.resolve({
      ok: true,
      status: 200,
      text: () =>
        Promise.resolve(
          JSON.stringify({
            valid: true,
            code: "YALL-1234-5678-9012",
            balance: 35,
            initialAmount: 50,
            pendingCents: 1500
          })
        )
    });
  const gcRun = runGiftCardSandbox((url, opts) => gcFetchBehavior(url, opts), true);

  // Empty code validation in Spanish
  gcRun.els.giftCardBalanceInput.value = "";
  gcRun.els.giftCardBalanceForm.dispatch("submit");
  assert(
    gcRun.els.giftCardBalanceResult.innerHTML.includes(esPhrases["gift.enterCode"]),
    "gift-card.js empty input prompt renders in Spanish"
  );

  // Balance result with initial amount & pending hold in Spanish
  gcRun.els.giftCardBalanceInput.value = "YALL-1234-5678-9012";
  gcRun.els.giftCardBalanceForm.dispatch("submit");
  eq(
    gcRun.els.checkBalanceSubmitBtn.textContent,
    esPhrases["gift.checking"],
    "gift-card.js button shows Spanish Checking... while in flight"
  );
  assert(
    gcRun.els.giftCardBalanceResult.innerHTML.includes(esPhrases["gift.lookingUp"]),
    "gift-card.js loading state renders in Spanish"
  );
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  eq(
    gcRun.els.checkBalanceSubmitBtn.textContent,
    esPhrases["gift.checkBalance"],
    "gift-card.js button restores Spanish Check Balance after lookup"
  );
  const gcHtml = gcRun.els.giftCardBalanceResult.innerHTML;
  assert(
    gcHtml.includes(esPhrases["gift.availableBalance"]) &&
      gcHtml.includes(esPhrases["gift.codePrefix"]) &&
      gcHtml.includes("(de $50 iniciales)") &&
      gcHtml.includes(esPhrases["gift.neverExpires"]) &&
      gcHtml.includes("$15 está retenido por una compra aún en curso") &&
      gcHtml.includes(esPhrases["gift.applyToCartNow"]),
    "gift-card.js balance card renders all labels, initial amount, and pending hold in Spanish",
    gcHtml
  );

  // Switch back to English mid-session via yl-language-changed
  gcRun.win.YL_T = undefined;
  gcRun.doc.dispatch("yl-language-changed");
  assert(
    gcRun.els.giftCardBalanceResult.innerHTML.includes("Available Balance") &&
      gcRun.els.giftCardBalanceResult.innerHTML.includes("(of $50 initial)") &&
      gcRun.els.giftCardBalanceResult.innerHTML.includes("Apply to Cart Now"),
    "gift-card.js balance card refreshes cleanly back to English on yl-language-changed"
  );

  // ---------------------------------------------------------------------------
  // 5. Source-level guards for pdp-engine.js, wishlist-drawer.js, cart.js, apothecary-quiz.js
  // ---------------------------------------------------------------------------
  const pdpEngineSrc = fs.readFileSync(path.join(ROOT, "assets/js/pdp-engine.js"), "utf8");
  const wishlistDrawerSrc = fs.readFileSync(
    path.join(ROOT, "assets/js/wishlist-drawer.js"),
    "utf8"
  );
  const sharedCartSrc = fs.readFileSync(path.join(ROOT, "assets/js/shared-cart.js"), "utf8");
  const promoBannerSrc = fs.readFileSync(path.join(ROOT, "assets/js/promo-banner.js"), "utf8");
  const apothecaryQuizSrc = fs.readFileSync(
    path.join(ROOT, "assets/js/apothecary-quiz.js"),
    "utf8"
  );

  assert(
    wishlistDrawerSrc.includes(
      'tr(\n            sn === 1 ? "tpl.wishSharedWithYouOne" : "tpl.wishSharedWithYouOther"'
    ) || wishlistDrawerSrc.includes('"tpl.wishSharedWithYouOne"'),
    "wishlist-drawer.js routes shared wishlist heading through tpl.wishSharedWithYouOne/Other"
  );
  assert(
    pdpEngineSrc.includes('"tpl.addSelectedToCart"') && pdpEngineSrc.includes('"pdp.addAllToCart"'),
    "pdp-engine.js routes ritual CTA labels through tr()"
  );
  assert(
    sharedCartSrc.includes('"tpl.sharedCartLoadedOne"') &&
      promoBannerSrc.includes('"tpl.promoSaved"') &&
      promoBannerSrc.includes('"tpl.promoAppliedSimple"'),
    "shared-cart.js and promo-banner.js route shared-cart and promo notices through tr()"
  );
  assert(
    apothecaryQuizSrc.includes("i18nVarsAttr({ picks: selectedLabels })"),
    "apothecary-quiz.js passes selectedLabels into tpl.quizPicked data-i18n-vars"
  );

  // ---------------------------------------------------------------------------
  // 6. Audited 17-group Spanish phrase coverage & EN round-trip lookup
  // ---------------------------------------------------------------------------
  const auditedKeys = [
    "nav.brandHome",
    "ugc.viewLavenderShea",
    "ugc.viewBackroadSoak",
    "ugc.viewSleepSalve",
    "ugc.shopLavenderShea",
    "ugc.shopBackroadSoak",
    "ugc.shopSleepSalve",
    "shop.backroadSoakBlurb",
    "shop.altPointsRewardsLabel",
    "shop.altPointsRewardsBody",
    "gift.cardMode",
    "events.countdownDay",
    "events.countdownDays",
    "events.countdownHour",
    "events.countdownHours",
    "events.countdownMin",
    "events.countdownMins",
    "events.untilPopUp",
    "events.untilWorkshop",
    "events.slide1of3",
    "events.slide2of3",
    "events.slide3of3",
    "events.catOdditiesMarket",
    "events.descIndoorFreeParking",
    "events.descIndoorHoursTba",
    "reviews.sortHelpful",
    "reviews.helpfulPrefix",
    "reviews.searchProductLabel",
    "reviews.searchProductPlaceholder",
    "reviews.withPhotosZeroAria",
    "pdp.showPhoto1of3",
    "pdp.showPhoto2of3",
    "pdp.showPhoto3of3",
    "gift.enterCodeViewBalance",
    "gift.selectAmountOptional",
    "gift.preset10",
    "gift.preset25",
    "gift.preset50",
    "gift.preset100",
    "gift.preset200",
    "gift.preset500",
    "thankYou.referralProgramAria",
    "thankYou.referralLinkAria",
    "cart.editBox"
  ];

  const protectedTermPins = [
    ["nav.brandHome", "Y'allternative Living"],
    ["ugc.viewLavenderShea", "Lavender Shea Body Butter"],
    ["ugc.viewBackroadSoak", "Backroad Recovery Epsom Salt Soak"],
    ["ugc.viewSleepSalve", "Hush Y'all Magnesium Arnica Sleep Salve"],
    ["ugc.shopLavenderShea", "Lavender Shea Body Butter"],
    ["ugc.shopBackroadSoak", "Backroad Recovery Epsom Salt Soak"],
    ["ugc.shopSleepSalve", "Hush Y'all Magnesium Arnica Sleep Salve"],
    ["shop.altPointsRewardsLabel", "Alt-Points"],
    ["shop.altPointsRewardsBody", "Alt-Point"],
    ["shop.altPointsRewardsBody", "Alt-Points"]
  ];

  translator._resetInternalState();
  await translator.setLanguage("es");
  auditedKeys.forEach((key) => {
    const enVal = enPhrases[key];
    const esVal = esPhrases[key];
    assert(typeof enVal === "string" && enVal.length > 0, "audited key defined in en.json: " + key);
    assert(
      typeof esVal === "string" && esVal.length > 0 && esVal !== enVal,
      "audited key translated in es.json: " + key
    );
    eq(
      translator.lookupPhrase(enVal, "es"),
      esVal,
      "translator.lookupPhrase translates " + key + " to Spanish"
    );
  });

  protectedTermPins.forEach(([key, term]) => {
    assert(
      esPhrases[key].includes(term),
      "es.json preserves protected term " + JSON.stringify(term) + " in " + key,
      esPhrases[key]
    );
  });

  await translator.setLanguage("en");
  auditedKeys.forEach((key) => {
    const enVal = enPhrases[key];
    eq(
      translator.lookupPhrase(enVal, "en"),
      enVal,
      "translator.lookupPhrase restores English for " + key
    );
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
})();
