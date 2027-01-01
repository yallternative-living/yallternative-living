/**
 * @fileoverview Lightweight, zero-external-dependency, cookieless client-side localization engine.
 *
 * Translates text nodes, data-i18n elements, placeholders, and aria-labels in-place
 * using compiled locale dictionaries and brand glossary rules.
 *
 * TEMPLATES ("tpl.*" keys):
 * For strings JavaScript or the build composes with a variable in the middle
 * ("Add $25 Gift Card to Cart", "Write a review of Sleep Salve"). The whole-node matcher
 * only ever sees the finished string, and no single English phrase equals every amount's
 * or product's version of it, so those strings need two extra pieces instead of one
 * dictionary entry:
 *   - A "tpl.*" dictionary phrase with {name} placeholders, e.g.
 *     "tpl.addGiftCard": "Add {amount} Gift Card to Cart", translated per locale the
 *     same as any other phrase.
 *   - Two ways to apply it, picked per call site by whether the string can change again
 *     after it is first rendered:
 *       (a) COMPOSITION TIME -- call the exported t(key, vars) (also window.YL_T) instead
 *           of concatenating, wherever the string is built. Required for anything that
 *           can be re-rendered by an event handler while already on screen (the gift-card
 *           button's amount changes on every keystroke) -- those sites also need to
 *           re-run their own render function on the "yl-language-changed" event so a
 *           language switch updates already-visible text.
 *       (b) TRANSLATION TIME -- mark up the element with data-i18n-tpl="tpl.someKey"
 *           (textContent) or data-i18n-tpl-placeholder / -aria-label / -title (that
 *           attribute), plus data-i18n-vars='{"product":"...","n":2}' (a JSON object).
 *           translateNode() below fills it in with t() on every pass, so it "just works"
 *           for anything rendered once and left alone -- an aria-label built in a loop,
 *           a heading the build wrote into static HTML -- with no JS-side language
 *           awareness needed at all, including for elements the MutationObserver
 *           discovers after the fact.
 *
 * Either way the value substituted for each {name} is run back through the normal phrase
 * dictionary first (see renderTemplate()): a var that is ALSO a dictionary phrase (a
 * category name) comes back translated, one that isn't (a product name, protected by the
 * brand glossary; a dollar amount; a bare count) comes back verbatim. Restoring English
 * still restores the exact original text/attribute from the same __ylOriginal* cache every
 * other path here uses, so a template key can never leave a page unable to get back to its
 * authored copy.
 */
/* global module, global, require */
(function () {
  "use strict";

  var LANGUAGES = [
    { code: "en", name: "English" },
    { code: "es", name: "Español" }
  ];

  var globeSVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="icon-globe" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/>' +
    '<path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>' +
    "</svg>";

  var currentLang = "en";
  var observer = null;
  var isTranslating = false;

  /* Per-element bookkeeping for the lang marking pass -- see applyLangMarks().
     Reset at the top of every translateTree() call. */
  var langHits = null;
  var langMisses = null;
  /* Every element this engine has stamped a lang attribute onto, so the switch
     back to English can put each one back exactly as it was. */
  var langMarkedElements = [];

  /* Handle of the pending "have the dictionaries landed yet?" timer. Only ever
     non-null when init() ran before locales-data.js did AND a non-English
     language was requested -- see waitForLocales(). */
  var pendingLocalesWatch = null;

  // Cached inverted dictionaries for fast O(1) text-to-key lookup.
  var englishPhraseToKey = null;
  var normalizedPhraseToKey = null;
  var glossaryTermsSet = null;

  /* Bounded registry of non-English strings resolved by t() / window.YL_T,
     keyed by target language code, so dynamic UI pre-translated before DOM
     insertion is recognized as target-language copy rather than English. */
  var MAX_LOCALIZED_OUTPUTS = 500;
  var localizedOutputsByLang = new Map();

  /* Lookup set of active target-language dictionary phrase values, built when
     translating into a non-English language. */
  var activeLocalePhrasesLang = null;
  var activeLocalePhrases = null;

  // Built-in hardcoded fallback list of core protected terms in case glossary is not yet loaded.
  var FALLBACK_PROTECTED_TERMS = [
    "Y'allternative Living",
    "Y'allternative",
    "Landrum, SC",
    "Landrum",
    "Savanna",
    "Alt-Points",
    "Alt-Point",
    "YALL10",
    "Porch Sweep Clearing Mist",
    "Cathedral Dust",
    "Bless Your Heart",
    "Unbothered",
    "Hush Y'all Magnesium Arnica Sleep Salve",
    "Y'all Heal Now Miracle Frankincense Salve",
    "Y'allternative Miracle Balm",
    "Feral but FRESH Cream Deodorant",
    "Bug Off B*tch Natural Bug Spray",
    "Bourbon Beard Salve",
    "Bourbon Vanilla Hand Scrub",
    "Lavender Shea Body Butter",
    "Lavender Epsom Salt Soak",
    "Backroad Recovery Epsom Salt Soak",
    "Protection Potion Keychain",
    "Y'all Means All Sugar Scrub",
    "Y'all Means All Rainbow Whipped Body Butter",
    "Appalachian Rain Clearing Mist",
    "Moonlit Meadow Bath Tea",
    "Porch Sweep",
    "Grit & Grace Starter Set",
    "Bourbon & Grit Gift Set",
    "Backwoods Burnout Recovery Kit",
    "Y'all Means All Pride Set",
    "Everyday Armor Kit",
    "Gentle Landing Set",
    "Discovery Flight",
    "Y'all Means All",
    "Black Sheep & Bold Hearts",
    "Spotted In The Wild",
    "Pop Up In The Wild",
    "Calendula officinalis",
    "Arnica montana",
    "Boswellia carterii",
    "Butyrospermum parkii",
    "Cera alba",
    "Lavandula angustifolia",
    "Magnesium chloride",
    "Pogostemon cablin",
    "Citrus sinensis",
    "Simmondsia chinensis",
    "Cocos nucifera",
    "Melaleuca alternifolia",
    "Eucalyptus globulus",
    "Mentha piperita",
    "Pelargonium graveolens",
    "Cedrus atlantica",
    "Eugenia caryophyllus",
    "Cinnamomum zeylanicum",
    "Rosmarinus officinalis"
  ];

  /* Dictionaries are one file per language now (assets/js/locales/<code>.js),
     fetched the first time somebody reads the shop in that language, and they
     register themselves into this registry. locales-data.js creates it and
     carries only the glossary and the manifest.

     Under Node -- the unit suite, and anything else that requires this file
     directly -- there is no document to append a script to, so the loader
     falls back to require() into this object. */
  var nodeRegistry = {};
  /* Bumped by every setLanguage() call. A switch that finishes fetching after
     a LATER switch has already been asked for must not apply itself: clicking
     Español and then 한국어 while Spanish is still in flight used to end with
     the page in Spanish, the badge on ES, and "es" persisted -- whichever
     dictionary happened to arrive last won, rather than whichever the shopper
     asked for last. */
  var languageRequestSeq = 0;
  /* One promise per code while its file is in flight, so eight simultaneous
     asks make one request. A FAILED load is deleted rather than remembered:
     a dropped connection must not permanently poison a language. */
  var localeLoads = {};

  /**
   * Retrieves the dictionary registry from window, global, or Node fallback.
   *
   * @return {!Object} The locales registry containing loaded language dictionaries.
   */
  function getLocales() {
    if (typeof window !== "undefined" && window.YL_LOCALES) return window.YL_LOCALES;
    if (typeof global !== "undefined" && global.YL_LOCALES) return global.YL_LOCALES;
    return nodeRegistry;
  }

  /**
   * Checks whether the full English reverse-lookup index (eager + static HTML keys) is loaded.
   *
   * @return {boolean} True if the full English index is present; false otherwise.
   */
  function hasEnglishIndex() {
    var locales = getLocales();
    if (!locales || !locales.en || !locales.en.phrases) return false;
    if (locales.en._hasFullIndex) return true;
    /* Harnesses that inject full en.json directly into window/global.YL_LOCALES.en
       without setting _isPartialEager already carry the full index. */
    return !locales.en._isPartialEager;
  }

  /**
   * Checks whether a locale script has registered itself (either already hydrated
   * or holding an unhydrated value array awaiting en-index.js).
   *
   * @param {string} code The ISO language code or "en-index".
   * @return {boolean} True if registered; false otherwise.
   */
  function isLocaleRegistered(code) {
    if (code === "en-index") return hasEnglishIndex();
    var locales = getLocales();
    if (!locales || !locales[code]) return false;
    return !!(locales[code].phrases || Array.isArray(locales[code].values));
  }

  /**
   * Hydrates a value-array locale dictionary against the ordered English keys
   * (eager keys from en.js followed by static keys from en-index.js).
   *
   * @param {string} code The ISO language code to hydrate.
   * @return {boolean} True if the locale has a populated phrases map; false otherwise.
   */
  function hydrateLocale(code) {
    var locales = getLocales();
    if (!locales || !locales[code]) return false;
    if (locales[code].phrases) return true;
    if (!Array.isArray(locales[code].values) || !hasEnglishIndex()) return false;
    var keys = Object.keys(locales.en.phrases);
    if (typeof locales[code]._hydrate === "function") {
      locales[code] = locales[code]._hydrate(keys);
    } else {
      var phrases = {};
      var values = locales[code].values;
      for (var i = 0; i < keys.length && i < values.length; i++) {
        phrases[keys[i]] = values[i];
      }
      locales[code] = { meta: locales[code].meta, phrases: phrases };
    }
    return !!(locales[code] && locales[code].phrases);
  }

  /* How long to wait for one dictionary before giving up and staying English.
     Generous, because the alternative to waiting is a page that says ES and
     reads English -- the exact failure the 2026-09-02 audit found. */
  var LOCALE_FETCH_TIMEOUT_MS = 10000;

  /**
   * Ensures a language's dictionary script (or "en-index") is loaded and registered.
   *
   * Resolves true/false and never rejects, because callers fall back to English on failure.
   * Under Node.js, loads via require(); in browsers, appends a script tag.
   *
   * @param {string} code The ISO language code (or "en-index") to fetch.
   * @return {!Promise<boolean>} Promise resolving to true if loaded; false otherwise.
   */
  function ensureLocale(code) {
    if (!code || isLocaleRegistered(code)) return Promise.resolve(true);
    var known =
      code === "en-index" ||
      LANGUAGES.some(function (l) {
        return l.code === code;
      });
    if (!known) return Promise.resolve(false);

    if (typeof document === "undefined" || !document.createElement) {
      /* Node: require it straight in. */
      try {
        var doc = require("./locales/" + code + ".js");
        if (code === "en-index") {
          if (doc && doc.phrases) {
            var locales = getLocales();
            locales.en = locales.en || {
              meta: { code: "en", dir: "ltr", name: "English" },
              phrases: {}
            };
            Object.assign(locales.en.phrases, doc.phrases);
            locales.en._hasFullIndex = true;
            return Promise.resolve(true);
          }
          return Promise.resolve(false);
        }
        if (doc && doc.phrases) {
          nodeRegistry[code] = doc;
          return Promise.resolve(true);
        }
      } catch {
        // Fall through to false.
      }
      return Promise.resolve(false);
    }

    if (localeLoads[code]) return localeLoads[code];
    localeLoads[code] = new Promise(function (resolve) {
      var settled = false;
      var timer = null;
      function finish() {
        if (settled) return;
        settled = true;
        if (timer !== null) {
          try {
            clearTimeout(timer);
          } catch {
            // ignore
          }
        }
        /* The OUTCOME is whether the dictionary registered itself -- not
           whether the tag fired load. A script whose body throws a
           SyntaxError fires `load`, not `error`, and any 200 that is not
           valid JS gets here: a branded error shell, a truncated response out
           of the service-worker cache, a captive-portal interstitial. Keying
           the memo off `load` meant such a page kept a permanently-false
           promise for this locale and every later attempt returned it without
           retrying -- the shopper clicks Español, gets nothing, clicks again
           on a working connection, and still gets nothing. Only a real
           registration is remembered. */
        const registered = isLocaleRegistered(code);
        if (!registered) delete localeLoads[code];
        resolve(registered);
      }
      var script = document.createElement("script");
      script.src = "/assets/js/locales/" + code + ".js?v=2.0";
      /* Ordered execution, same reason main.js sets it: these are appended
         dynamically, which makes them force-async unless told otherwise. */
      script.async = false;
      script.onload = finish;
      script.onerror = finish;
      if (typeof setTimeout === "function") {
        timer = setTimeout(function () {
          /* Give up waiting, but leave the tag alone: it may still land, and
             removing it here would make a retry append a second request for
             the same URL. finish() re-reads the registry either way. */
          finish();
        }, LOCALE_FETCH_TIMEOUT_MS);
      }
      (document.head || document.body || document.documentElement).appendChild(script);
    });
    return localeLoads[code];
  }

  /* The unit suite substitutes a loader it can hold back, to prove the
     switch race below is handled. Null means "use the real one". */
  var ensureLocaleOverride = null;

  /**
   * Loads the full English reverse-lookup index (en.js + en-index.js) and the
   * target language dictionary, then hydrates value-array locales and rebuilds
   * the lookup indices before translation begins.
   *
   * Every translation pass starts by matching a node's text against English, so
   * en-index.js must be loaded before hydrating and translating into non-English
   * languages. Appending en-index.js before <code>.js with async=false fetches
   * them in parallel while guaranteeing execution order.
   *
   * @param {string} code The target ISO language code.
   * @return {!Promise<boolean>} Promise resolving to true if all required dictionaries loaded.
   */
  function ensureLocalesFor(code) {
    if (code === "en") return Promise.resolve(true);
    var load = ensureLocaleOverride || ensureLocale;
    var tasks = [load("en")];
    if (!hasEnglishIndex()) {
      tasks.push(load("en-index"));
    }
    tasks.push(load(code));
    return Promise.all(tasks).then(function (results) {
      for (var i = 0; i < results.length; i++) {
        if (!results[i]) return false;
      }
      if (!hydrateLocale(code)) return false;
      buildLookupIndices();
      return true;
    });
  }

  /**
   * Retrieves compiled brand glossary from window, global, or required module.
   *
   * @return {!Object} Brand glossary data containing protected terms and categories.
   */
  function getGlossary() {
    if (typeof window !== "undefined" && window.YL_BRAND_GLOSSARY) return window.YL_BRAND_GLOSSARY;
    if (typeof global !== "undefined" && global.YL_BRAND_GLOSSARY) return global.YL_BRAND_GLOSSARY;
    try {
      var data = require("./locales-data.js");
      return data.BRAND_GLOSSARY || data.YL_BRAND_GLOSSARY || {};
    } catch {
      return {};
    }
  }

  /**
   * Normalizes whitespace sequences in a string for resilient dictionary matching.
   *
   * Collapses multiple consecutive whitespace characters into a single space and trims edges.
   *
   * @param {?string} str The input text to normalize.
   * @return {string} Normalized string with collapsed whitespace and trimmed edges.
   */
  function normalizeText(str) {
    if (!str || typeof str !== "string") return "";
    return str.replace(/\s+/g, " ").trim();
  }

  /**
   * Builds lookup indices mapping English text and phrases to i18n keys.
   *
   * Populates englishPhraseToKey, normalizedPhraseToKey, and glossaryTermsSet
   * for fast O(1) text-to-key resolution during DOM traversal.
   */
  function buildLookupIndices() {
    englishPhraseToKey = {};
    normalizedPhraseToKey = {};
    glossaryTermsSet = new Set(FALLBACK_PROTECTED_TERMS);

    var glossary = getGlossary();
    if (glossary) {
      if (Array.isArray(glossary.protectedTerms)) {
        glossary.protectedTerms.forEach(function (t) {
          glossaryTermsSet.add(t);
        });
      }
      if (glossary.categories) {
        for (var cat in glossary.categories) {
          if (Array.isArray(glossary.categories[cat])) {
            glossary.categories[cat].forEach(function (t) {
              glossaryTermsSet.add(t);
            });
          }
        }
      }
    }

    var locales = getLocales();
    var en = locales && locales.en ? locales.en.phrases : null;
    if (en) {
      for (var key in en) {
        var val = en[key];
        if (typeof val === "string") {
          englishPhraseToKey[val] = key;
          englishPhraseToKey[val.trim()] = key;
          normalizedPhraseToKey[normalizeText(val)] = key;
        }
      }
    }
  }

  /**
   * Checks if a given string is a protected brand or botanical term.
   *
   * Builds lookup indices if not already initialized and checks against the glossary term set.
   *
   * @param {?string} term The candidate term to check.
   * @return {boolean} True if the term is protected; false otherwise.
   */
  function isProtectedTerm(term) {
    if (!term || typeof term !== "string") return false;
    var trimmed = term.trim();
    if (!trimmed) return false;

    if (!glossaryTermsSet) {
      buildLookupIndices();
    }
    return glossaryTermsSet.has(trimmed);
  }

  /**
   * Looks up the translated string for a specific i18n dictionary key.
   *
   * Checks the target language dictionary first, falling back to English if the
   * translation is missing or unpopulated.
   *
   * @param {string} key The translation dictionary key (e.g. "nav.shop").
   * @param {string} targetLang The target ISO language code (e.g. "es", "de").
   * @return {?string} The translated string, or null if the key is invalid or not found.
   */
  function lookupByKey(key, targetLang) {
    if (!key || typeof key !== "string") return null;
    var locales = getLocales();
    if (!locales) return null;

    if (locales[targetLang] && locales[targetLang].phrases && locales[targetLang].phrases[key]) {
      return locales[targetLang].phrases[key];
    }
    if (locales.en && locales.en.phrases && locales.en.phrases[key]) {
      return locales.en.phrases[key];
    }
    return null;
  }

  /**
   * Looks up the translated string for an authored English phrase.
   *
   * Verifies against protected brand and botanical glossary terms before resolving
   * via direct dictionary key matching, inverted English phrase mapping, or target
   * dictionary lookup.
   *
   * @param {string} phrase The authored English text or phrase to translate.
   * @param {string} targetLang The target ISO language code.
   * @return {string} The translated phrase, or the original phrase if untranslated.
   */
  function lookupPhrase(phrase, targetLang) {
    if (!phrase || typeof phrase !== "string") return phrase;
    var trimmed = phrase.trim();
    if (!trimmed || targetLang === "en") return phrase;

    if (isProtectedTerm(trimmed)) {
      return phrase;
    }

    if (!englishPhraseToKey || Object.keys(englishPhraseToKey).length === 0) {
      buildLookupIndices();
    }

    var locales = getLocales();
    if (!locales) return phrase;

    // 1. Direct dictionary key match.
    if (
      locales[targetLang] &&
      locales[targetLang].phrases &&
      locales[targetLang].phrases[trimmed]
    ) {
      return locales[targetLang].phrases[trimmed];
    }

    // 2. Inverted English phrase lookup.
    var key = englishPhraseToKey[trimmed] || normalizedPhraseToKey[normalizeText(trimmed)];
    if (key) {
      var translated = lookupByKey(key, targetLang);
      if (translated) return translated;
    }

    // 3. Fallback: check if target phrases has direct match for original phrase.
    if (locales[targetLang] && locales[targetLang].phrases && locales[targetLang].phrases[phrase]) {
      return locales[targetLang].phrases[phrase];
    }

    return phrase;
  }

  /**
   * Fills placeholder tokens in a template string with provided variable values.
   *
   * Replaces each `{name}` placeholder with the corresponding property from `vars`.
   * Substituted values are passed through lookupPhrase() at the same target language
   * before insertion. This allows values that are dictionary phrases (e.g. category
   * names) to be localized, while protected brand terms, numbers, and counts remain
   * verbatim. Unmatched tokens remain literal.
   *
   * @param {string} str Template string containing `{name}` placeholders.
   * @param {?Object<string, *>} vars Object mapping variable names to replacement values.
   * @param {?string=} targetLang Optional target language code for nested phrase translation.
   * @return {string} The interpolated and localized string.
   */
  function renderTemplate(str, vars, targetLang) {
    if (typeof str !== "string" || !str) return str;
    if (!vars || typeof vars !== "object") return str;
    return str.replace(/\{(\w+)\}/g, function (match, name) {
      if (!Object.prototype.hasOwnProperty.call(vars, name)) return match;
      var raw = vars[name];
      if (raw === null || raw === undefined) return match;
      if (Array.isArray(raw)) {
        return raw
          .map(function (item) {
            var v = String(item);
            return targetLang && targetLang !== "en" ? lookupPhrase(v, targetLang) : v;
          })
          .join(" / ");
      }
      var value = String(raw);
      return targetLang && targetLang !== "en" ? lookupPhrase(value, targetLang) : value;
    });
  }

  /**
   * Records a resolved non-English string (and its normalized form) in the
   * bounded per-language output registry.
   *
   * @param {string} lang The target ISO language code.
   * @param {string} str The resolved localized string.
   */
  function recordLocalizedOutput(lang, str) {
    if (!lang || lang === "en" || typeof str !== "string") return;
    var trimmed = str.trim();
    if (!trimmed) return;
    var set = localizedOutputsByLang.get(lang);
    if (!set) {
      set = new Set();
      localizedOutputsByLang.set(lang, set);
    }
    function addBounded(val) {
      if (!val || set.has(val)) return;
      if (set.size >= MAX_LOCALIZED_OUTPUTS) {
        var oldest = set.values().next().value;
        set.delete(oldest);
      }
      set.add(val);
    }
    addBounded(trimmed);
    var normalized = normalizeText(trimmed);
    if (normalized && normalized !== trimmed) {
      addBounded(normalized);
    }
  }

  /**
   * Builds the lookup set of active target-language phrase values from the
   * loaded locale dictionary, excluding values identical to English.
   *
   * @param {string} targetLang The target ISO language code.
   * @return {?Set<string>} The built phrase set, or null for English/unloaded.
   */
  function buildActiveLocalePhrases(targetLang) {
    if (!targetLang || targetLang === "en") {
      activeLocalePhrasesLang = null;
      activeLocalePhrases = null;
      return null;
    }
    var locales = getLocales();
    var targetPhrases = locales && locales[targetLang] ? locales[targetLang].phrases : null;
    if (!targetPhrases) {
      activeLocalePhrasesLang = null;
      activeLocalePhrases = null;
      return null;
    }
    var enPhrases = locales && locales.en ? locales.en.phrases : null;
    var set = new Set();
    for (var key in targetPhrases) {
      if (!Object.prototype.hasOwnProperty.call(targetPhrases, key)) continue;
      var val = targetPhrases[key];
      if (typeof val !== "string") continue;
      var trimmed = val.trim();
      if (!trimmed) continue;
      var enVal = enPhrases && typeof enPhrases[key] === "string" ? enPhrases[key].trim() : null;
      if (enVal && trimmed === enVal) continue;
      set.add(trimmed);
      var normalized = normalizeText(trimmed);
      if (normalized && normalized !== trimmed) {
        set.add(normalized);
      }
    }
    activeLocalePhrasesLang = targetLang;
    activeLocalePhrases = set;
    return set;
  }

  /**
   * Checks whether text matches a known target-language output from t() or an
   * active target-language dictionary phrase value.
   *
   * @param {?string} text Candidate string to check.
   * @param {string} targetLang The active target ISO language code.
   * @return {boolean} True if text is known to be in targetLang.
   */
  function isKnownTargetText(text, targetLang) {
    if (!text || typeof text !== "string" || !targetLang || targetLang === "en") return false;
    var trimmed = text.trim();
    if (!trimmed) return false;
    var normalized = normalizeText(trimmed);

    var outputs = localizedOutputsByLang.get(targetLang);
    if (outputs && (outputs.has(trimmed) || (normalized && outputs.has(normalized)))) {
      return true;
    }

    if (activeLocalePhrasesLang !== targetLang || !activeLocalePhrases) {
      buildActiveLocalePhrases(targetLang);
    }
    if (
      activeLocalePhrases &&
      (activeLocalePhrases.has(trimmed) || (normalized && activeLocalePhrases.has(normalized)))
    ) {
      return true;
    }

    return false;
  }

  /**
   * Checks whether a node (or an ancestor) carries data-yl-localized matching
   * the active target language for composite strings built from YL_T outputs.
   *
   * @param {?Node} node The DOM node or element to inspect.
   * @param {string} targetLang The active target ISO language code.
   * @return {boolean} True if explicitly marked localized for targetLang.
   */
  function isElementLocalizedFor(node, targetLang) {
    if (!node || !targetLang || targetLang === "en") return false;
    var curr = node.nodeType === 1 ? node : node.parentNode;
    var body = typeof document !== "undefined" ? document.body : null;
    var docEl = typeof document !== "undefined" ? document.documentElement : null;
    while (curr && curr !== body && curr !== docEl) {
      if (
        curr.nodeType === 1 &&
        typeof curr.getAttribute === "function" &&
        curr.getAttribute("data-yl-localized") === targetLang
      ) {
        return true;
      }
      curr = curr.parentNode;
    }
    return false;
  }

  /**
   * Translates a template dictionary key and interpolates variables at composition time.
   *
   * Resolves the template phrase for `targetLang` (falling back to English), and populates
   * `{name}` placeholders using `vars`. Falls back to the raw key if no matching template
   * is found in the target or English dictionaries.
   *
   * Exposed on window as YL_T so composition sites can call it directly instead of
   * concatenating a string that translation traversal cannot resolve.
   *
   * @param {string} key Template dictionary key starting with "tpl.".
   * @param {?Object<string, *>} vars Object mapping variable names to replacement values.
   * @param {?string=} targetLang Optional target language code (defaults to current language).
   * @return {string} The formatted and translated string, or the key on failure.
   */
  function t(key, vars, targetLang) {
    var lang = targetLang || currentLang;
    var template = lookupByKey(key, lang);
    if (!template) return key;
    var result = renderTemplate(template, vars, lang);
    if (lang && lang !== "en") {
      var locales = getLocales();
      if (locales && locales[lang] && locales[lang].phrases && locales[lang].phrases[key]) {
        recordLocalizedOutput(lang, result);
      }
    }
    return result;
  }

  /**
   * Parses the JSON variable map from an element's data-i18n-vars attribute.
   *
   * Handles JSON deserialization safely, returning null when the attribute is absent,
   * empty, or contains malformed JSON syntax.
   *
   * @param {?Node} node The DOM node to inspect for the data-i18n-vars attribute.
   * @return {?Object<string, *>} Parsed dictionary of variable substitutions, or null.
   */
  function parseI18nVars(node) {
    if (!node || typeof node.getAttribute !== "function") return null;
    var raw = node.getAttribute("data-i18n-vars");
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  /**
   * Determines whether an element and its subtree should be skipped during translation.
   *
   * Skips non-element nodes, script/style/code elements, language selectors, chat widgets,
   * elements with `translate="no"`, and elements carrying skip or brand CSS classes.
   *
   * @param {?Node} el The DOM node or element to inspect.
   * @return {boolean} True if the element should be skipped; false otherwise.
   */
  function shouldSkipElement(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName ? el.tagName.toUpperCase() : "";
    if (
      tag === "SCRIPT" ||
      tag === "STYLE" ||
      tag === "NOSCRIPT" ||
      tag === "CODE" ||
      tag === "PRE" ||
      tag === "TEMPLATE"
    ) {
      return true;
    }
    if (el.id === "langSelectorWrap" || el.id === "tawk-chat-container") {
      return true;
    }
    if (typeof el.getAttribute === "function" && el.getAttribute("translate") === "no") {
      return true;
    }
    if (el.classList) {
      if (
        el.classList.contains("notranslate") ||
        el.classList.contains("skiptranslate") ||
        el.classList.contains("brand") ||
        el.classList.contains("brand-word") ||
        el.classList.contains("lang-selector-wrap") ||
        el.classList.contains("lang-dropdown") ||
        el.classList.contains("lang-toggle")
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Checks whether a given node or any of its ancestors are marked to be skipped.
   *
   * Climbs the parent hierarchy up to document.body, returning true if any ancestor
   * satisfies `shouldSkipElement()`.
   *
   * @param {!Node} node The DOM node to inspect.
   * @return {boolean} True if the node or an ancestor is skipped; false otherwise.
   */
  function isInsideSkippedElement(node) {
    var curr = node.nodeType === 1 ? node : node.parentNode;
    while (curr && curr !== document.body && curr !== document.documentElement) {
      if (shouldSkipElement(curr)) return true;
      curr = curr.parentNode;
    }
    return false;
  }

  /**
   * Records whether a text node child of an element was translated or untranslated.
   *
   * Language marking is per-element because `lang` is an HTML attribute and text nodes
   * cannot carry one. Protected terms are ignored to prevent false misses on proper nouns.
   *
   * @param {?Node} el The parent DOM element.
   * @param {boolean} wasTranslated True if the child text node was translated.
   */
  function noteLang(el, wasTranslated) {
    if (!el || el.nodeType !== 1 || !langHits || !langMisses) return;
    var bucket = wasTranslated ? langHits : langMisses;
    bucket.set(el, (bucket.get(el) || 0) + 1);
  }

  /**
   * Stamps a lang attribute on an element, remembering previous state for restoration.
   *
   * @param {!Element} el The target DOM element.
   * @param {string} langCode The ISO language code to stamp.
   */
  function markLang(el, langCode) {
    if (!el || typeof el.setAttribute !== "function") return;
    if (el.__ylOriginalLang === undefined) {
      el.__ylOriginalLang = typeof el.getAttribute === "function" ? el.getAttribute("lang") : null;
    }
    if (!el.__ylLangMarked) {
      el.__ylLangMarked = true;
      langMarkedElements.push(el);
    }
    el.setAttribute("lang", langCode);
  }

  /**
   * Restores original lang attributes and clears engine stamps from all marked elements.
   */
  function clearLangMarks() {
    for (var i = 0; i < langMarkedElements.length; i++) {
      var el = langMarkedElements[i];
      if (!el || !el.__ylLangMarked || typeof el.setAttribute !== "function") continue;
      if (el.__ylOriginalLang === null || el.__ylOriginalLang === undefined) {
        if (typeof el.removeAttribute === "function") el.removeAttribute("lang");
      } else {
        el.setAttribute("lang", el.__ylOriginalLang);
      }
      el.__ylLangMarked = false;
      el.__ylOriginalLang = undefined;
    }
    langMarkedElements.length = 0;
    localizedOutputsByLang.clear();
  }

  /**
   * Returns true when a string contains at least one multi-letter Latin word
   * so pure numbers, prices, and punctuation are not falsely marked lang="en".
   *
   * @param {string} str The text to inspect.
   * @return {boolean} True if the string contains translatable words.
   */
  function hasTranslatableText(str) {
    return /[A-Za-z\u00C0-\u024F]{2,}/.test(String(str || ""));
  }

  /**
   * Stamps lang="en" on elements whose text or attributes remained in English
   * while the page's document language is a non-English locale (WCAG SC 3.1.2, H58),
   * and counter-marks translated descendants inside an English-marked ancestor.
   *
   * @param {string} targetLang The target ISO language code in effect.
   */
  function applyLangMarks(targetLang) {
    if (!langHits || !langMisses || targetLang === "en") return;

    langMisses.forEach(function (count, el) {
      if (!count) return;
      if (langHits.get(el)) return;
      markLang(el, "en");
    });

    langHits.forEach(function (count, el) {
      if (!count) return;
      if (langMisses.get(el)) return;
      if (
        el.__ylLangMarked &&
        typeof el.getAttribute === "function" &&
        el.getAttribute("lang") !== targetLang
      ) {
        if (el.__ylOriginalLang === null || el.__ylOriginalLang === undefined) {
          if (typeof el.removeAttribute === "function") el.removeAttribute("lang");
        } else if (typeof el.setAttribute === "function") {
          el.setAttribute("lang", el.__ylOriginalLang);
        }
        el.__ylLangMarked = false;
        el.__ylOriginalLang = undefined;
      }
      if (typeof el.closest !== "function") return;
      var nearest = el.closest("[lang]");
      if (nearest && nearest !== el && nearest.getAttribute("lang") !== targetLang) {
        markLang(el, targetLang);
      }
    });
  }

  /**
   * Translates a single DOM node (text node or element attributes/data-i18n) in-place.
   *
   * For text nodes, preserves leading/trailing whitespace, checks protected glossary
   * terms, restores English or applies translated phrase, and records hit/miss stats.
   * For element nodes, handles `data-i18n`, `data-i18n-tpl` templates, and translatable
   * attributes (`placeholder`, `aria-label`, `title`).
   *
   * @param {!Node} node The DOM text node or element node to translate.
   * @param {string} targetLang The target ISO language code (e.g. "en", "es").
   */
  function translateNode(node, targetLang) {
    if (!node) return;

    // Handle text nodes.
    if (
      node.nodeType === 3 ||
      node.nodeType === (typeof Node !== "undefined" ? Node.TEXT_NODE : 3)
    ) {
      if (isInsideSkippedElement(node)) return;

      /* The element above owns this text: a data-i18n / data-i18n-tpl parent
         has already written its translation into it. The tree walk reaches
         this child next, and the phrase path below "restored" it from the
         English it was seeded with, so every template on a card ("5.0 · 6
         reviews") came out English in the page-wide pass while a direct
         translateNode() on the span worked (2026-12 audit). */
      var owner = node.parentNode;
      if (
        owner &&
        owner.nodeType === 1 &&
        typeof owner.hasAttribute === "function" &&
        (owner.hasAttribute("data-i18n-tpl") || owner.hasAttribute("data-i18n"))
      ) {
        return;
      }

      if (targetLang === "en") {
        if (node.__ylOriginalText !== undefined) {
          node.nodeValue = node.__ylOriginalText;
        }
        return;
      }

      var textParent = node.parentNode && node.parentNode.nodeType === 1 ? node.parentNode : null;
      if (node.__ylOriginalText === undefined) {
        var currentText = node.nodeValue !== null ? node.nodeValue : "";
        var currentTrimmed = currentText.trim();
        if (!currentTrimmed) {
          return;
        }
        if (
          isElementLocalizedFor(textParent, targetLang) ||
          isKnownTargetText(currentTrimmed, targetLang)
        ) {
          noteLang(textParent, true);
          return;
        }
        node.__ylOriginalText = currentText;
      }

      var raw = node.__ylOriginalText;
      var trimmed = raw.trim();
      if (!trimmed) {
        return;
      }

      if (isProtectedTerm(trimmed)) {
        noteLang(textParent, false);
        return;
      }

      var translated = lookupPhrase(trimmed, targetLang);
      /* Compared against the node's CURRENT value, not against the cached
         English. Those are the same thing on a first switch and they are not
         the same thing on a second one: German's "Shop" IS "Shop", so
         `translated !== trimmed` was false and the node was left holding
         whatever the PREVIOUS language had written into it. Switching
         es -> de left "Tienda" and "Preguntas frecuentes" sitting in a German
         nav, unmarked, so a screen reader read them in an English voice
         (6 stale nodes on the homepage, 20 on shop.html; audit 2026-09-04).

         It became reachable in one click rather than two the day the initial
         language started being DETECTED: a shopper on a Spanish phone who
         opens the picker once is exactly the audience this engine is for. */
      if (translated) {
        var leadingMatch = raw.match(/^(\s*)/);
        var trailingMatch = raw.match(/(\s*)$/);
        var leading = leadingMatch ? leadingMatch[1] : "";
        var trailing = trailingMatch ? trailingMatch[1] : "";
        var next = leading + translated + trailing;
        if (node.nodeValue !== next) node.nodeValue = next;
        if (translated !== trimmed) {
          noteLang(textParent, true);
        } else if (hasTranslatableText(trimmed)) {
          noteLang(textParent, false);
        }
      } else if (hasTranslatableText(trimmed)) {
        noteLang(textParent, false);
      }
      return;
    }

    // Handle element nodes.
    if (
      node.nodeType === 1 ||
      node.nodeType === (typeof Node !== "undefined" ? Node.ELEMENT_NODE : 1)
    ) {
      if (shouldSkipElement(node)) return;

      // 1. Explicit data-i18n key translation.
      if (typeof node.hasAttribute === "function" && node.hasAttribute("data-i18n")) {
        var key = node.getAttribute("data-i18n");
        if (node.__ylOriginalText === undefined) {
          node.__ylOriginalText = node.textContent !== null ? node.textContent : "";
        }
        if (targetLang === "en") {
          var enText = lookupByKey(key, "en");
          node.textContent = enText || node.__ylOriginalText;
        } else {
          var transText = lookupByKey(key, targetLang);
          if (transText) {
            node.textContent = transText;
            noteLang(node, true);
            /* Assigning textContent DESTROYS the old text node and creates a
               new one -- a childList mutation. The MutationObserver receives
               that record a microtask later, by which time the isTranslating
               guard set in setLanguage() has already been cleared by its
               synchronous finally block, so the observer translates the new
               node and caches its TRANSLATED value as __ylOriginalText. The
               switch back to English then restores it to the translation and
               the string is stuck in the target language forever.

               Seed the cache with the real English original so the observer
               finds it already populated and leaves it alone. Currently
               unreachable -- nothing in the shipped markup carries data-i18n
               -- but adopting data-i18n is the obvious fix for the coverage
               gap, and this path is where it lands. */
            var seeded = node.childNodes && node.childNodes[0];
            if (seeded && seeded.nodeType === 3) {
              seeded.__ylOriginalText = lookupByKey(key, "en") || node.__ylOriginalText || "";
            }
          }
        }
      }

      /* 1b. data-i18n-tpl explicit TEMPLATE translation -- the runtime half
         of the mechanism described at the top of this file. Where data-i18n
         (above) points at a fixed dictionary phrase, data-i18n-tpl points at
         a "tpl.*" phrase containing {placeholders}, filled in from the
         sibling data-i18n-vars JSON attribute via t(). This is how a string
         JS or the build assembled with a variable in the middle -- "Write a
         review of Sleep Salve", "Step 2: Body & Skin" -- gets translated at
         all: the whole-node text matcher above can never match it, because
         no single English phrase equals every product's or category's
         version of it. */
      if (typeof node.hasAttribute === "function" && node.hasAttribute("data-i18n-tpl")) {
        var tplKey = node.getAttribute("data-i18n-tpl");
        if (node.__ylOriginalText === undefined) {
          node.__ylOriginalText = node.textContent !== null ? node.textContent : "";
        }
        if (targetLang === "en") {
          node.textContent = node.__ylOriginalText;
        } else {
          var tplText = t(tplKey, parseI18nVars(node), targetLang);
          if (tplText && tplText !== tplKey) {
            node.textContent = tplText;
            noteLang(node, true);
            // Same MutationObserver race as the data-i18n seed above.
            var seededTpl = node.childNodes && node.childNodes[0];
            if (seededTpl && seededTpl.nodeType === 3) {
              seededTpl.__ylOriginalText = node.__ylOriginalText;
            }
          }
        }
      }

      // 2. Placeholder attribute.
      var hasPlaceholder =
        typeof node.hasAttribute === "function"
          ? node.hasAttribute("placeholder")
          : node.placeholder !== undefined;
      if (hasPlaceholder) {
        if (targetLang === "en") {
          if (node.__ylOriginalPlaceholder !== undefined && node.__ylOriginalPlaceholder) {
            if (typeof node.setAttribute === "function") {
              node.setAttribute("placeholder", node.__ylOriginalPlaceholder);
            }
            node.placeholder = node.__ylOriginalPlaceholder;
          }
        } else {
          var pTplKey =
            typeof node.getAttribute === "function"
              ? node.getAttribute("data-i18n-tpl-placeholder")
              : null;
          var pKey =
            typeof node.getAttribute === "function"
              ? node.getAttribute("data-i18n-placeholder")
              : null;
          var pCurrent =
            (typeof node.getAttribute === "function" && node.getAttribute("placeholder")) ||
            node.placeholder ||
            "";
          if (
            node.__ylOriginalPlaceholder === undefined &&
            !pTplKey &&
            !pKey &&
            pCurrent.trim() &&
            (isElementLocalizedFor(node, targetLang) || isKnownTargetText(pCurrent, targetLang))
          ) {
            noteLang(node, true);
          } else {
            if (node.__ylOriginalPlaceholder === undefined) {
              node.__ylOriginalPlaceholder = pCurrent;
            }
            if (node.__ylOriginalPlaceholder) {
              var pOrig = node.__ylOriginalPlaceholder.trim();
              var pTrans = pTplKey
                ? t(pTplKey, parseI18nVars(node), targetLang)
                : pKey
                  ? lookupByKey(pKey, targetLang)
                  : lookupPhrase(pOrig, targetLang);
              /* t() answers with the KEY when nothing resolves. The text branch
                 above refuses that; these three wrote "tpl.whatever" straight
                 into the attribute -- heard only by a screen-reader user, which
                 is the worst place to be silently wrong (audit 2026-09-04). */
              if (pTrans && pTrans !== pTplKey) {
                if (typeof node.setAttribute === "function") {
                  node.setAttribute("placeholder", pTrans);
                }
                node.placeholder = pTrans;
                if (pTrans !== pOrig) {
                  noteLang(node, true);
                } else if (hasTranslatableText(pOrig)) {
                  noteLang(node, false);
                }
              } else if (hasTranslatableText(pOrig)) {
                noteLang(node, false);
              }
            }
          }
        }
      }

      // 3. Aria-label attribute.
      if (typeof node.hasAttribute === "function" && node.hasAttribute("aria-label")) {
        if (targetLang === "en") {
          var enATplKey = node.getAttribute("data-i18n-tpl-aria-label");
          var enARendered = enATplKey ? t(enATplKey, parseI18nVars(node), "en") : "";
          if (enARendered && enARendered !== enATplKey) {
            node.setAttribute("aria-label", enARendered);
          } else if (node.__ylOriginalAriaLabel !== undefined && node.__ylOriginalAriaLabel) {
            node.setAttribute("aria-label", node.__ylOriginalAriaLabel);
          }
        } else {
          var aTplKey = node.getAttribute("data-i18n-tpl-aria-label");
          var aKey = node.getAttribute("data-i18n-aria-label");
          var aCurrent = node.getAttribute("aria-label") || "";
          if (
            node.__ylOriginalAriaLabel === undefined &&
            !aTplKey &&
            !aKey &&
            aCurrent.trim() &&
            (isElementLocalizedFor(node, targetLang) || isKnownTargetText(aCurrent, targetLang))
          ) {
            noteLang(node, true);
          } else {
            if (node.__ylOriginalAriaLabel === undefined) {
              node.__ylOriginalAriaLabel = aCurrent;
            }
            if (node.__ylOriginalAriaLabel) {
              var aOrig = node.__ylOriginalAriaLabel.trim();
              var aTrans = aTplKey
                ? t(aTplKey, parseI18nVars(node), targetLang)
                : aKey
                  ? lookupByKey(aKey, targetLang)
                  : lookupPhrase(aOrig, targetLang);
              if (aTrans && aTrans !== aTplKey) {
                node.setAttribute("aria-label", aTrans);
                if (aTrans !== aOrig) {
                  noteLang(node, true);
                } else if (hasTranslatableText(aOrig)) {
                  noteLang(node, false);
                }
              } else if (hasTranslatableText(aOrig)) {
                noteLang(node, false);
              }
            }
          }
        }
      }

      // 4. Title attribute.
      if (typeof node.hasAttribute === "function" && node.hasAttribute("title")) {
        if (targetLang === "en") {
          if (node.__ylOriginalTitle !== undefined && node.__ylOriginalTitle) {
            node.setAttribute("title", node.__ylOriginalTitle);
          }
        } else {
          var tTplKey = node.getAttribute("data-i18n-tpl-title");
          var tKey = node.getAttribute("data-i18n-title");
          var tCurrent = node.getAttribute("title") || "";
          if (
            node.__ylOriginalTitle === undefined &&
            !tTplKey &&
            !tKey &&
            tCurrent.trim() &&
            (isElementLocalizedFor(node, targetLang) || isKnownTargetText(tCurrent, targetLang))
          ) {
            noteLang(node, true);
          } else {
            if (node.__ylOriginalTitle === undefined) {
              node.__ylOriginalTitle = tCurrent;
            }
            if (node.__ylOriginalTitle) {
              var tOrig = node.__ylOriginalTitle.trim();
              var tTrans = tTplKey
                ? t(tTplKey, parseI18nVars(node), targetLang)
                : tKey
                  ? lookupByKey(tKey, targetLang)
                  : lookupPhrase(tOrig, targetLang);
              if (tTrans && tTrans !== tTplKey) {
                node.setAttribute("title", tTrans);
                if (tTrans !== tOrig) {
                  noteLang(node, true);
                } else if (hasTranslatableText(tOrig)) {
                  noteLang(node, false);
                }
              } else if (hasTranslatableText(tOrig)) {
                noteLang(node, false);
              }
            }
          }
        }
      }

      // 5. Image alt attribute (decorative alt="" is intentionally skipped).
      var imgTag = node.tagName ? node.tagName.toUpperCase() : "";
      if (imgTag === "IMG" && typeof node.hasAttribute === "function" && node.hasAttribute("alt")) {
        if (targetLang === "en") {
          if (node.__ylOriginalAlt !== undefined && node.__ylOriginalAlt.trim()) {
            node.setAttribute("alt", node.__ylOriginalAlt);
          }
        } else {
          var altTplKey = node.getAttribute("data-i18n-tpl-alt");
          var altKey = node.getAttribute("data-i18n-alt");
          var altCurrent = node.getAttribute("alt") || "";
          if (
            node.__ylOriginalAlt === undefined &&
            !altTplKey &&
            !altKey &&
            altCurrent.trim() &&
            (isElementLocalizedFor(node, targetLang) || isKnownTargetText(altCurrent, targetLang))
          ) {
            noteLang(node, true);
          } else {
            if (node.__ylOriginalAlt === undefined) {
              node.__ylOriginalAlt = altCurrent;
            }
            var altOrig = node.__ylOriginalAlt.trim();
            if (altOrig) {
              var altTrans = altTplKey
                ? t(altTplKey, parseI18nVars(node), targetLang)
                : altKey
                  ? lookupByKey(altKey, targetLang)
                  : lookupPhrase(altOrig, targetLang);
              if (altTrans && altTrans !== altTplKey) {
                node.setAttribute("alt", altTrans);
                if (altTrans !== altOrig) {
                  noteLang(node, true);
                } else if (hasTranslatableText(altOrig)) {
                  noteLang(node, false);
                }
              } else if (hasTranslatableText(altOrig)) {
                noteLang(node, false);
              }
            }
          }
        }
      }
    }
  }

  /**
   * Recursively walks and translates all child nodes of a DOM element.
   *
   * Evaluates each node with `translateNode()` and recursively steps through child nodes,
   * bypassing subtrees marked to be skipped.
   *
   * @param {!Node} node The root DOM node whose children should be traversed.
   * @param {string} targetLang The target ISO language code.
   */
  function walkChildren(node, targetLang) {
    if (!node) return;
    if (node.nodeType === 1 && shouldSkipElement(node)) return;

    translateNode(node, targetLang);

    if (node.childNodes && node.childNodes.length > 0) {
      for (var i = 0; i < node.childNodes.length; i++) {
        walkChildren(node.childNodes[i], targetLang);
      }
    } else if (node._children && node._children.length > 0) {
      for (var j = 0; j < node._children.length; j++) {
        walkChildren(node._children[j], targetLang);
      }
    }
  }

  /**
   * Translates an entire DOM subtree rooted at the specified element.
   *
   * Resets language hit/miss bookkeeping maps, updates the document title when translating
   * the root document, traverses child nodes using `TreeWalker` where available (falling
   * back to `walkChildren()`), and applies localized language attributes via `applyLangMarks()`.
   *
   * @param {!Node} rootEl The root DOM element or document to translate.
   * @param {string} targetLang The target ISO language code.
   */
  function translateTree(rootEl, targetLang) {
    if (!rootEl) return;

    /* Per-call bookkeeping for applyLangMarks(). The MutationObserver calls
       this once per added subtree, so it has to be scoped to the call, not to
       the language switch. */
    langHits = new Map();
    langMisses = new Map();

    // Check if translating root document.
    if (
      typeof document !== "undefined" &&
      (rootEl === document || rootEl === document.body || rootEl === document.documentElement)
    ) {
      if (document.__ylOriginalTitle === undefined) {
        document.__ylOriginalTitle = document.title || "";
      }
      if (document.__ylOriginalTitle) {
        if (targetLang === "en") {
          document.title = document.__ylOriginalTitle;
        } else {
          var titleTrans = lookupPhrase(document.__ylOriginalTitle.trim(), targetLang);
          if (titleTrans) {
            document.title = titleTrans;
          }
        }
      }
    }

    // Fast TreeWalker traversal where available.
    if (
      typeof document !== "undefined" &&
      typeof document.createTreeWalker === "function" &&
      typeof NodeFilter !== "undefined" &&
      rootEl.nodeType === 1
    ) {
      translateNode(rootEl, targetLang);
      if (shouldSkipElement(rootEl)) return;

      var walker = document.createTreeWalker(
        rootEl,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        {
          acceptNode: function (n) {
            if (n.nodeType === 1 && shouldSkipElement(n)) {
              return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
          }
        }
      );

      var currNode;
      while ((currNode = walker.nextNode())) {
        translateNode(currNode, targetLang);
      }
    } else {
      walkChildren(rootEl, targetLang);
    }

    applyLangMarks(targetLang);
  }

  /**
   * Sets up a MutationObserver to automatically translate dynamically added elements.
   *
   * Observes childList and subtree mutations on document.body, translating newly added
   * elements whenever the active language is not English.
   */
  function initMutationObserver() {
    if (
      observer ||
      typeof MutationObserver === "undefined" ||
      typeof document === "undefined" ||
      !document.body
    ) {
      return;
    }

    observer = new MutationObserver(function (mutations) {
      if (isTranslating || currentLang === "en") return;

      var addedNodesList = [];
      for (var i = 0; i < mutations.length; i++) {
        var mut = mutations[i];
        if (mut.type === "childList" && mut.addedNodes) {
          for (var j = 0; j < mut.addedNodes.length; j++) {
            var added = mut.addedNodes[j];
            if (added.nodeType === 1 || added.nodeType === 3) {
              addedNodesList.push(added);
            }
          }
        }
      }

      if (addedNodesList.length > 0) {
        isTranslating = true;
        try {
          for (var k = 0; k < addedNodesList.length; k++) {
            translateTree(addedNodesList[k], currentLang);
          }
        } finally {
          isTranslating = false;
        }
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  /**
   * Returns the human-readable display name for an ISO language code.
   *
   * @param {string} code The ISO language code (e.g. "en", "es").
   * @return {string} Human-readable language name (e.g. "English", "Español").
   */
  function languageName(code) {
    for (var i = 0; i < LANGUAGES.length; i++) {
      if (LANGUAGES[i].code === code) return LANGUAGES[i].name;
    }
    return code;
  }

  /**
   * Generates the accessible ARIA label for the language toggle button.
   *
   * @param {string} code The active ISO language code.
   * @return {string} Accessible label describing the button and current language.
   */
  function toggleLabelFor(code) {
    var upper = String(code || "en").toUpperCase();
    var name = languageName(code);
    var localized = t("tpl.selectLanguageCurrent", { code: upper, name: name }, code);
    if (localized && localized !== "tpl.selectLanguageCurrent") {
      return localized;
    }
    return "Select language, current language " + upper + ", " + name;
  }

  /**
   * Updates active CSS class and ARIA states in the language dropdown selector.
   *
   * @param {string} langCode The active ISO language code.
   */
  function updateUIState(langCode) {
    if (typeof document === "undefined") return;

    var buttons = document.querySelectorAll(".lang-option");
    if (buttons && buttons.length) {
      buttons.forEach(function (btn) {
        var isSelected = btn.getAttribute("data-lang") === langCode;
        if (isSelected) {
          btn.classList.add("active");
          btn.setAttribute("aria-selected", "true");
        } else {
          btn.classList.remove("active");
          btn.setAttribute("aria-selected", "false");
        }
      });
    }

    var indicator = document.querySelector(".lang-current-code");
    if (indicator) {
      indicator.textContent = langCode.toUpperCase();
    }

    var toggle = document.querySelector(".lang-toggle");
    if (toggle && typeof toggle.setAttribute === "function") {
      toggle.setAttribute("aria-label", toggleLabelFor(langCode));
    }

    var dropdown =
      typeof document.getElementById === "function"
        ? document.getElementById("langDropdown")
        : document.querySelector("#langDropdown");
    if (dropdown && typeof dropdown.setAttribute === "function") {
      dropdown.setAttribute(
        "aria-label",
        lookupByKey("nav.selectLanguage", langCode) || "Select language"
      );
    }
  }

  /**
   * Switches the active language across the page and translates DOM content in-place.
   *
   * Validates the requested language, ensures dictionary scripts are loaded, guards
   * against concurrent switch races, updates navigation UI states, re-translates the
   * document tree, and dispatches the "yl-language-changed" custom event.
   *
   * @param {string} langCode The target ISO language code (e.g. "es", "de").
   * @param {?Object=} options Optional configuration options (e.g. `{persist: false}`).
   * @return {!Promise<string>} Promise resolving to the active language code in effect.
   */
  async function setLanguage(langCode, options) {
    var valid = LANGUAGES.some(function (l) {
      return l.code === langCode;
    });
    var target = valid ? langCode : "en";
    var prevLang = currentLang;
    var persist = !(options && options.persist === false);

    /* Fetch first, claim second. The dictionary for `target` is its own file
       now, so this is the point where a page can find out it cannot actually
       render the language it was asked for -- a dead connection, a 404 after
       a bad deploy, a shopper offline in a language they have never used.
       Every one of those has the same right answer: stay in English. Flipping
       the badge to ES over an English page is the failure this whole engine
       was rewritten to stop doing. */
    const requestId = ++languageRequestSeq;
    if (target !== "en" && !(await ensureLocalesFor(target))) {
      /* Nothing changes: the page keeps the language it is already rendered
         in. A shopper reading in Japanese who asks for Vietnamese offline
         keeps their Japanese page rather than being dropped back to English
         for a language they did not ask to leave.

         The RETURN VALUE is the language now in effect, not the one that was
         asked for, because every caller uses it to decide what to believe --
         init() compares it against what it requested, and the UI badge
         follows it. Returning "en" here would have been a second lie in the
         family this engine exists to avoid: it would have said English while
         the page was Japanese. */
      return currentLang;
    }

    /* Somebody asked for a different language while this one was fetching.
       Theirs is the answer the shopper is waiting for; drop this one rather
       than repainting the page out from under it. */
    if (requestId !== languageRequestSeq) return currentLang;

    currentLang = target;

    /* Synchronize html[lang], dir, and data-yl-lang with the active locale
       (WCAG SC 3.1.1, Technique H57). Untranslated English regions on non-English
       pages are marked lang="en" in applyLangMarks() (Technique H58). */
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.setAttribute("lang", target);
      document.documentElement.setAttribute("dir", "ltr");
      document.documentElement.setAttribute("data-yl-lang", target);
    }

    /* Update the stored preference -- unless this language was DETECTED
       rather than chosen (see getInitialLanguage). Writing a guess into
       storage would turn it into a decision: the shopper who later sets their
       phone to English would keep getting Spanish, from a key they never
       asked for and cannot see. */
    if (persist) {
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem("yl-lang", target);
        }
      } catch {
        // Ignore storage quota or security errors.
      }
    }

    // Update UI controls.
    updateUIState(target);

    // Perform DOM in-place translation.
    isTranslating = true;
    try {
      /* Marks from the previous language are meaningless under the new one:
         a string that had an es entry may have no ja entry. Drop them all and
         let this pass re-earn each one. */
      clearLangMarks();
      buildActiveLocalePhrases(target);
      if (typeof document !== "undefined" && document.body) {
        translateTree(document.body, target);
      }
    } finally {
      isTranslating = false;
    }

    // Dispatch custom event for external subscribers.
    if (
      typeof document !== "undefined" &&
      typeof document.dispatchEvent === "function" &&
      typeof CustomEvent === "function"
    ) {
      document.dispatchEvent(
        new CustomEvent("yl-language-changed", {
          detail: { lang: target, prevLang: prevLang }
        })
      );
    }

    // Analytics event.
    if (
      typeof window !== "undefined" &&
      typeof window.plausible === "function" &&
      prevLang !== target
    ) {
      window.plausible("Language Changed", { props: { language: target } });
    }

    return target;
  }

  /**
   * Injects the accessible language switcher into the header navigation.
   *
   * Constructs the toggle button, options dropdown listbox, and wires full keyboard
   * navigation (ArrowDown, ArrowUp, Home, End, Escape, Enter, Space).
   */
  function initUI() {
    if (typeof document === "undefined") return;
    var navCta = document.querySelector(".nav-cta");
    if (!navCta || document.getElementById("langSelectorWrap")) return;

    var wrap = document.createElement("div");
    wrap.className = "lang-selector-wrap notranslate";
    wrap.id = "langSelectorWrap";

    // Toggle button.
    var toggleBtn = document.createElement("button");
    toggleBtn.className = "lang-toggle";
    toggleBtn.type = "button";
    toggleBtn.setAttribute("aria-label", toggleLabelFor(currentLang));
    toggleBtn.setAttribute("aria-expanded", "false");
    toggleBtn.setAttribute("aria-haspopup", "listbox");
    /* Names the listbox this button expands, which aria-haspopup on its own
       does not. Must match dropdown.id below. */
    toggleBtn.setAttribute("aria-controls", "langDropdown");
    toggleBtn.innerHTML =
      globeSVG + '<span class="lang-current-code">' + currentLang.toUpperCase() + "</span>";

    // Dropdown list.
    var dropdown = document.createElement("div");
    dropdown.className = "lang-dropdown";
    dropdown.id = "langDropdown";
    dropdown.setAttribute("role", "listbox");
    dropdown.setAttribute(
      "aria-label",
      lookupByKey("nav.selectLanguage", currentLang) || "Select language"
    );

    var optionButtons = [];

    LANGUAGES.forEach(function (lang) {
      var btn = document.createElement("button");
      btn.className = "lang-option" + (lang.code === currentLang ? " active" : "");
      btn.type = "button";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", lang.code === currentLang ? "true" : "false");
      btn.setAttribute("data-lang", lang.code);
      // The endonym's own language, so "Deutsch" is read in German (SC 3.1.2).
      btn.setAttribute("lang", lang.code);
      btn.textContent = lang.name;

      btn.addEventListener("click", async function () {
        var code = btn.getAttribute("data-lang");
        dropdown.classList.remove("open");
        toggleBtn.setAttribute("aria-expanded", "false");
        await setLanguage(code);
        toggleBtn.focus();
      });

      dropdown.appendChild(btn);
      optionButtons.push(btn);
    });

    wrap.appendChild(toggleBtn);
    wrap.appendChild(dropdown);

    // Insert before theme toggle if present, otherwise append.
    var themeToggle = document.getElementById("themeToggle");
    if (themeToggle && themeToggle.parentNode === navCta) {
      navCta.insertBefore(wrap, themeToggle);
    } else {
      navCta.appendChild(wrap);
    }

    // Toggle dropdown open/close on click.
    toggleBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      var open = dropdown.classList.toggle("open");
      toggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
      if (open && optionButtons.length > 0) {
        var activeBtn = dropdown.querySelector(".lang-option.active") || optionButtons[0];
        if (activeBtn && typeof activeBtn.focus === "function") {
          activeBtn.focus();
        }
      }
    });

    // Toggle button keyboard navigation (Enter, Space, ArrowDown, ArrowUp).
    toggleBtn.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        dropdown.classList.add("open");
        toggleBtn.setAttribute("aria-expanded", "true");
        var activeBtn = dropdown.querySelector(".lang-option.active") || optionButtons[0];
        if (activeBtn && typeof activeBtn.focus === "function") {
          activeBtn.focus();
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        dropdown.classList.add("open");
        toggleBtn.setAttribute("aria-expanded", "true");
        var lastBtn = optionButtons[optionButtons.length - 1];
        if (lastBtn && typeof lastBtn.focus === "function") {
          lastBtn.focus();
        }
      }
    });

    // Dropdown list keyboard navigation.
    dropdown.addEventListener("keydown", function (e) {
      var currentFocus = document.activeElement;
      var currentIndex = optionButtons.indexOf(currentFocus);

      if (e.key === "ArrowDown") {
        e.preventDefault();
        var nextIndex = currentIndex < optionButtons.length - 1 ? currentIndex + 1 : 0;
        optionButtons[nextIndex].focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        var prevIndex = currentIndex > 0 ? currentIndex - 1 : optionButtons.length - 1;
        optionButtons[prevIndex].focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        if (optionButtons.length > 0) optionButtons[0].focus();
      } else if (e.key === "End") {
        e.preventDefault();
        if (optionButtons.length > 0) optionButtons[optionButtons.length - 1].focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        dropdown.classList.remove("open");
        toggleBtn.setAttribute("aria-expanded", "false");
        toggleBtn.focus();
      } else if (e.key === "Tab") {
        dropdown.classList.remove("open");
        toggleBtn.setAttribute("aria-expanded", "false");
      }
    });

    // Close dropdown on outside click.
    document.addEventListener("click", function (e) {
      if (!wrap.contains(e.target)) {
        dropdown.classList.remove("open");
        toggleBtn.setAttribute("aria-expanded", "false");
      }
    });
  }

  /**
   * Detects the best matching language dictionary from the browser's language preferences.
   *
   * `navigator.languages` is an ORDERED list -- ["es-MX", "en-US"] means this
   * reader prefers Spanish and will accept English -- so the first entry with
   * a dictionary wins, and a list that leads with any English tag resolves to
   * English exactly as it should.
   *
   * Region subtags are dropped, which is the right answer for every language
   * this shop ships: es.json IS Latin American Spanish and pt.json IS
   * Brazilian, so es-MX, es-419, pt-BR and pt-PT all land where they should.
   * The one imperfect case is zh-TW / zh-HK, whose readers get the Simplified
   * dictionary -- closer to their language than English is, and the shop has
   * no Traditional dictionary to offer them.
   *
   * @return {?string} The matched ISO language code, or null if none matched.
   */
  function detectBrowserLanguage() {
    var tags = [];
    try {
      if (typeof navigator !== "undefined" && navigator) {
        if (navigator.languages && navigator.languages.length) {
          tags = Array.from(navigator.languages);
        } else if (navigator.language) {
          tags = [navigator.language];
        }
      }
    } catch {
      return null;
    }
    for (var i = 0; i < tags.length; i++) {
      var base = String(tags[i] || "")
        .toLowerCase()
        .split("-")[0]
        .trim();
      if (!base) continue;
      var matched = LANGUAGES.some(function (l) {
        return l.code === base;
      });
      if (matched) return base;
    }
    return null;
  }

  /**
   * Determines the initial language code for the page session.
   *
   * Resolves language via `getInitialLanguageSource()`, returning the resolved code.
   *
   * @return {string} The resolved ISO language code.
   */
  function getInitialLanguage() {
    return getInitialLanguageSource().lang;
  }

  /**
   * Resolves the initial language code along with its origin source.
   *
   * Determines the language and whether it was specified via "url", "stored",
   * "browser", or "default". A detected language must not be written to storage
   * the way an explicitly chosen one is.
   *
   * @return {{lang: string, source: string}} Object containing resolved language and source.
   */
  function getInitialLanguageSource() {
    var langFromUrl = null;
    if (typeof window !== "undefined" && window.location && window.location.search) {
      try {
        var params = new URLSearchParams(window.location.search);
        langFromUrl = params.get("lang");
      } catch {
        // Ignore malformed query params.
      }
    }

    if (
      langFromUrl &&
      LANGUAGES.some(function (l) {
        return l.code === langFromUrl.toLowerCase();
      })
    ) {
      return { lang: langFromUrl.toLowerCase(), source: "url" };
    }

    var saved = null;
    try {
      if (typeof localStorage !== "undefined") {
        saved = localStorage.getItem("yl-lang");
      }
    } catch {
      // Ignore storage read errors.
    }

    if (
      saved &&
      LANGUAGES.some(function (l) {
        return l.code === saved.toLowerCase();
      })
    ) {
      return { lang: saved.toLowerCase(), source: "stored" };
    }

    /* Nothing chosen and nothing stored: read the shop in the language the
       device is already set to. A shopper whose phone is in Vietnamese should
       not have to find a globe icon to be spoken to in Vietnamese.

       Order matters and it is the order above: an explicit ?lang= wins over a
       stored choice, and a stored choice wins over the browser. Once yl-lang
       holds anything it is the shopper's own decision -- including a
       deliberate switch back to English on a Spanish-language phone, which is
       a real and common preference and must never be overridden by a detector.

       Nothing is written to storage here on purpose: an auto-detected
       language stays auto-detected, so a shopper who changes their device
       language later gets the shop in the new one rather than being pinned to
       a guess this page made once. */
    var detected = detectBrowserLanguage();
    if (detected) return { lang: detected, source: "browser" };

    return { lang: "en", source: "default" };
  }

  /**
   * Checks whether the compiled dictionaries are loaded and ready for translation.
   *
   * getLocales() answers {} rather than throwing when locales-data.js has not
   * executed yet, so "we have a locales object" is not the same question as
   * "we can translate anything". This asserts the subject exists: an English
   * index to look phrases up in, and at least one non-English locale to
   * translate them into. buildLookupIndices() over an empty object produces
   * empty indices and every lookup then silently returns its input.
   *
   * @return {boolean} True if dictionaries are loaded and ready; false otherwise.
   */
  function localesReady() {
    var locales = getLocales();
    if (!locales || !locales.en || !locales.en.phrases) return false;
    for (var code in locales) {
      if (code !== "en" && locales[code] && locales[code].phrases) return true;
    }
    return false;
  }

  /* How often, and for how long, to keep looking for late dictionaries. 50ms x
     100 = 5s, which covers a slow 3G fetch of locales-data.js with
     room to spare; after that we stop rather than spin forever. */
  var LOCALES_WATCH_INTERVAL_MS = 50;
  var LOCALES_WATCH_MAX_ATTEMPTS = 100;

  /**
   * Re-run init() once the dictionaries arrive.
   *
   * assets/js/main.js appends locales-data.js before translator.js with
   * .async = false, so in the shipped page this never fires. It exists because
   * "translator.js executed first and therefore this page is permanently
   * untranslated" was a silent, unrecoverable state (audit 2026-09-02 S4), and
   * a page that loads these two files some other way -- a test harness, a
   * future partial hydration, a stale service-worker entry -- must not be able
   * to re-enter it. init() is idempotent: initUI() returns early when
   * #langSelectorWrap exists, initMutationObserver() returns early when the
   * observer is live, and buildLookupIndices() simply rebuilds.
   *
   * Costs nothing in the normal case: only armed when a non-English language
   * was asked for AND the dictionaries were missing at init time.
   */
  function waitForLocales() {
    if (pendingLocalesWatch !== null || typeof setTimeout !== "function") return;
    var attempts = 0;
    function tick() {
      attempts++;
      if (localesReady()) {
        pendingLocalesWatch = null;
        init();
        return;
      }
      if (attempts >= LOCALES_WATCH_MAX_ATTEMPTS) {
        pendingLocalesWatch = null;
        return;
      }
      pendingLocalesWatch = setTimeout(tick, LOCALES_WATCH_INTERVAL_MS);
    }
    pendingLocalesWatch = setTimeout(tick, LOCALES_WATCH_INTERVAL_MS);
  }

  /**
   * Initializes the localization engine, UI selector, and DOM observers.
   *
   * Safe to call more than once -- see waitForLocales().
   *
   * @return {!Promise<void>} Promise resolving when initial translation pass completes.
   */
  async function init() {
    buildLookupIndices();
    var initial = getInitialLanguageSource();
    var lang = initial.lang;
    /* Start English and let setLanguage() promote the page once it has the
       dictionary in hand. Claiming the language up front would put the badge
       on ES for as long as the fetch takes, and permanently if it fails --
       the picker showing a language the page is not written in, which is the
       one thing this engine must never do. */
    currentLang = "en";

    initUI();
    initMutationObserver();
    updateUIState("en");

    if (lang !== "en") {
      /* setLanguage fetches the dictionary itself and returns "en" if it
         cannot get it, so the old "translate against nothing" hazard is gone
         from this path: there is no window in which the badge says ES and the
         dictionary is absent. What survives from that fix is the recovery
         watcher below, for a page that had its dictionaries taken away or
         supplied some other way. */
      /* Neither a DETECTED language nor a ?lang= link is a decision the
         shopper made about this browser, so neither is written to storage.

         Detection: writing a guess would turn it into a decision they never
         made and cannot see, and changing their phone's language would then
         stop changing the shop.

         ?lang=: PROJECT.md calls it "overridable per-visit" and cart.test.js
         says it changes the page "without rewriting storage" -- but the code
         persisted it, so a shared /?lang=de link permanently overwrote the
         recipient's OWN stored choice. Two statements of intent against one
         line of code; the line was wrong. A visitor who follows a link and
         then wants to keep that language has the picker, which does persist. */
      var applied = await setLanguage(lang, { persist: initial.source === "stored" });
      if (applied !== lang) {
        /* Could not fetch it. The page is honest -- English badge, English
           copy -- and the watcher below covers the case where the
           dictionaries turn up by some other route. */
        waitForLocales();
      }
    }
  }

  // Public Translation API.
  var YL_TRANSLATOR = {
    LANGUAGES: LANGUAGES,
    getCurrentLanguage: function () {
      return currentLang;
    },
    setLanguage: setLanguage,
    translateTree: translateTree,
    translateNode: translateNode,
    isProtectedTerm: isProtectedTerm,
    lookupPhrase: lookupPhrase,
    lookupByKey: lookupByKey,
    t: t,
    renderTemplate: renderTemplate,
    getInitialLanguage: getInitialLanguage,
    getInitialLanguageSource: getInitialLanguageSource,
    detectBrowserLanguage: detectBrowserLanguage,
    ensureLocale: ensureLocale,
    hasEnglishIndex: hasEnglishIndex,
    isLocaleRegistered: isLocaleRegistered,
    hydrateLocale: hydrateLocale,
    ensureLocalesFor: ensureLocalesFor,
    _setEnsureLocaleForTest: function (fn) {
      ensureLocaleOverride = typeof fn === "function" ? fn : null;
    },
    initUI: initUI,
    init: init,
    _getInternalState: function () {
      return {
        currentLang: currentLang,
        observer: observer,
        isTranslating: isTranslating
      };
    },
    _resetInternalState: function () {
      currentLang = "en";
      isTranslating = false;
      clearLangMarks();
      activeLocalePhrasesLang = null;
      activeLocalePhrases = null;
      if (pendingLocalesWatch !== null) {
        try {
          clearTimeout(pendingLocalesWatch);
        } catch {
          // Ignore timer clear errors.
        }
        pendingLocalesWatch = null;
      }
      englishPhraseToKey = null;
      normalizedPhraseToKey = null;
      glossaryTermsSet = null;
      if (observer) {
        try {
          observer.disconnect();
        } catch {
          // Ignore observer disconnect errors.
        }
        observer = null;
      }
    }
  };

  // Attach to window object.
  if (typeof window !== "undefined") {
    window.YL_TRANSLATOR = YL_TRANSLATOR;
    /* Composition-time half of the template mechanism (see file header):
       code that builds a string with a variable in the middle -- an amount,
       a count, a product name -- calls this instead of concatenating, so
       switching language re-renders it correctly instead of leaving it
       permanently in whatever language was active when it was first typed. */
    window.YL_T = t;
  }

  // Support CommonJS exports for unit testing.
  if (typeof module !== "undefined" && module.exports) {
    module.exports = YL_TRANSLATOR;
  }

  /* Auto-initialize on DOM ready -- deliberately the LAST thing this file
     does. translator.js is fetched asynchronously (see the file's opening
     comment on load order), so by the time it runs, document.readyState is
     almost always already past "loading" and init() fires right here -- ASYNC
     since the dictionaries went on demand (2026-09-04): for a non-English
     initial language the dispatchEvent inside setLanguage() lands one fetch
     later, not synchronously -- and what still has to hold is the ordering
     that follows,
     right here, including the dispatchEvent("yl-language-changed") inside
     setLanguage() for the page's initial language. A composition site
     (gift-card.js) that listens for that event to render its initial state
     needs window.YL_T to already exist at that moment -- this used to run
     BEFORE the "Attach to window object" block above, so the very first
     dispatch always fired with window.YL_T still undefined, and the page's
     first paint of the gift button stayed English until the shopper touched
     something (verified live: shop.html?lang=es). */
  if (typeof document !== "undefined") {
    if (document.readyState !== "loading") {
      init();
    } else {
      document.addEventListener("DOMContentLoaded", init);
    }
  }
})();
