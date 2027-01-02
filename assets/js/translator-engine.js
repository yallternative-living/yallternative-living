/**
 * @fileoverview Lazy-loaded non-English localization engine for Y'allternative Living.
 *
 * Loaded on demand by assets/js/translator.js only when a non-English locale is
 * requested (or synchronously under Node.js for unit tests). Owns locale dictionary
 * fetching/hydration, inverted English phrase lookup, brand glossary protection,
 * WCAG SC 3.1.2 lang marking, DOM TreeWalker translation, and MutationObserver.
 */
/* global module, global, require */
(function () {
  "use strict";

  var LOCALE_FETCH_TIMEOUT_MS = 10000;
  var MAX_LOCALIZED_OUTPUTS = 500;

  /**
   * Normalizes whitespace sequences in a string for resilient dictionary matching.
   *
   * @param {?string} str The input text to normalize.
   * @return {string} Normalized string with collapsed whitespace and trimmed edges.
   */
  function normalizeText(str) {
    if (!str || typeof str !== "string") return "";
    return str.replace(/\s+/g, " ").trim();
  }

  /**
   * Parses the JSON variable map from an element's data-i18n-vars attribute.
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
   * Creates a stateful translation engine bound to the eager translator shim.
   *
   * @param {!Object} bridge Shim callbacks and shared references.
   * @return {!Object} Engine methods invoked by assets/js/translator.js.
   */
  function createTranslatorEngine(bridge) {
    var LANGUAGES = bridge.LANGUAGES;
    var getLocales = bridge.getLocales;
    var nodeRegistry = bridge.nodeRegistry;
    var lookupByKey = bridge.lookupByKey;
    var t = bridge.t;
    var getCurrentLang = bridge.getCurrentLang;
    var getEnsureLocaleOverride = bridge.getEnsureLocaleOverride;

    var observer = null;
    var isTranslating = false;
    var langHits = null;
    var langMisses = null;
    var langMarkedElements = [];
    var englishPhraseToKey = null;
    var normalizedPhraseToKey = null;
    var glossaryTermsSet = null;
    var localizedOutputsByLang = new Map();
    var activeLocalePhrasesLang = null;
    var activeLocalePhrases = null;
    var localeLoads = {};

    function hasEnglishIndex() {
      var locales = getLocales();
      if (!locales || !locales.en || !locales.en.phrases) return false;
      if (locales.en._hasFullIndex) return true;
      return !locales.en._isPartialEager;
    }

    function isLocaleRegistered(code) {
      if (code === "en-index") return hasEnglishIndex();
      var locales = getLocales();
      if (!locales || !locales[code]) return false;
      return !!(locales[code].phrases || Array.isArray(locales[code].values));
    }

    function hydrateLocale(code) {
      var locales = getLocales();
      var entry = locales && locales[code];
      if (!entry) return false;
      if (entry.phrases) return true;
      if (!Array.isArray(entry.values) || !hasEnglishIndex()) return false;
      var en = locales.en;
      var keys = Object.keys(en.phrases);
      if (keys.length !== entry.values.length) return false;
      if (entry._keyHash && en._keyHash && en._keyHash !== entry._keyHash) return false;
      var out;
      if (typeof entry._hydrate === "function") {
        out = entry._hydrate(keys, en._keyHash);
      } else {
        var phrases = {};
        for (var i = 0; i < keys.length; i++) phrases[keys[i]] = entry.values[i];
        out = { meta: entry.meta, phrases: phrases };
      }
      if (!out || !out.phrases) return false;
      locales[code] = out;
      return true;
    }

    function reloadScript(src) {
      if (typeof document === "undefined" || !document.createElement) return Promise.resolve(false);
      return new Promise(function (resolve) {
        var done = false;
        var s = document.createElement("script");
        var tmr =
          typeof setTimeout === "function"
            ? setTimeout(function () {
                if (!done) ((done = true), s.remove?.(), resolve(false));
              }, LOCALE_FETCH_TIMEOUT_MS)
            : null;
        var fin = function (ok) {
          if (done) return;
          done = true;
          if (tmr !== null) clearTimeout(tmr);
          if (!ok) s.remove?.();
          resolve(ok);
        };
        s.src = src;
        s.async = false;
        s.onload = function () {
          fin(true);
        };
        s.onerror = function () {
          fin(false);
        };
        (document.head || document.body || document.documentElement).appendChild(s);
      });
    }

    /**
     * Ensures a language's dictionary script (or "en-index") is loaded and registered.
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
        var script = document.createElement("script");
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
          var registered = isLocaleRegistered(code);
          if (!registered) {
            delete localeLoads[code];
            script.parentNode?.removeChild?.(script);
          }
          resolve(registered);
        }
        script.src = "/assets/js/locales/" + code + ".js?v=2.0";
        script.async = false;
        script.onload = finish;
        script.onerror = finish;
        if (typeof setTimeout === "function") {
          timer = setTimeout(function () {
            finish();
          }, LOCALE_FETCH_TIMEOUT_MS);
        }
        (document.head || document.body || document.documentElement).appendChild(script);
      });
      return localeLoads[code];
    }

    /**
     * Loads the full English reverse-lookup index (en.js + en-index.js) and the
     * target language dictionary, then hydrates value-array locales and rebuilds
     * the lookup indices before translation begins.
     *
     * @param {string} code The target ISO language code.
     * @return {!Promise<boolean>} Promise resolving to true if all required dictionaries loaded.
     */
    function ensureLocalesFor(code) {
      if (code === "en") return Promise.resolve(true);
      var load = getEnsureLocaleOverride() || ensureLocale;
      var tasks = [load("en")];
      if (!hasEnglishIndex()) {
        tasks.push(load("en-index"));
      }
      tasks.push(load(code));
      return Promise.all(tasks).then(function (results) {
        for (var i = 0; i < results.length; i++) {
          if (!results[i]) return false;
        }
        if (hydrateLocale(code)) {
          buildLookupIndices();
          return true;
        }
        var locales = getLocales();
        var entry = locales && locales[code];
        var hash = entry && entry._keyHash;
        if (!hash || getEnsureLocaleOverride()) return false;
        var q = "?v=" + encodeURIComponent(hash);
        return reloadScript("/assets/js/locales/en.js" + q).then(function (ok) {
          if (!ok) return false;
          var next = locales && locales.en;
          var needIdx = !next || (next._indexKeyHash && next._indexKeyHash !== hash);
          return (
            needIdx ? reloadScript("/assets/js/locales/en-index.js" + q) : Promise.resolve(true)
          ).then(function () {
            if (!hydrateLocale(code)) return false;
            buildLookupIndices();
            return true;
          });
        });
      });
    }

    function getGlossary() {
      if (typeof window !== "undefined" && window.YL_BRAND_GLOSSARY) {
        return window.YL_BRAND_GLOSSARY;
      }
      if (typeof global !== "undefined" && global.YL_BRAND_GLOSSARY) {
        return global.YL_BRAND_GLOSSARY;
      }
      try {
        var data = require("./locales-data.js");
        return data.BRAND_GLOSSARY || data.YL_BRAND_GLOSSARY || {};
      } catch {
        return {};
      }
    }

    function buildLookupIndices() {
      englishPhraseToKey = {};
      normalizedPhraseToKey = {};
      glossaryTermsSet = new Set();

      var glossary = getGlossary();
      if (glossary) {
        if (Array.isArray(glossary.protectedTerms)) {
          glossary.protectedTerms.forEach(function (term) {
            glossaryTermsSet.add(term);
          });
        }
        if (glossary.categories) {
          for (var cat in glossary.categories) {
            if (Array.isArray(glossary.categories[cat])) {
              glossary.categories[cat].forEach(function (term) {
                glossaryTermsSet.add(term);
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

    function isProtectedTerm(term) {
      if (!term || typeof term !== "string") return false;
      var trimmed = term.trim();
      if (!trimmed) return false;
      if (!glossaryTermsSet) {
        buildLookupIndices();
      }
      return glossaryTermsSet.has(trimmed);
    }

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

      if (
        locales[targetLang] &&
        locales[targetLang].phrases &&
        locales[targetLang].phrases[trimmed]
      ) {
        return locales[targetLang].phrases[trimmed];
      }

      var key = englishPhraseToKey[trimmed] || normalizedPhraseToKey[normalizeText(trimmed)];
      if (key) {
        var translated = lookupByKey(key, targetLang);
        if (translated) return translated;
      }

      if (
        locales[targetLang] &&
        locales[targetLang].phrases &&
        locales[targetLang].phrases[phrase]
      ) {
        return locales[targetLang].phrases[phrase];
      }

      return phrase;
    }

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

    function noteLang(el, wasTranslated) {
      if (!el || el.nodeType !== 1 || !langHits || !langMisses) return;
      var bucket = wasTranslated ? langHits : langMisses;
      bucket.set(el, (bucket.get(el) || 0) + 1);
    }

    function markLang(el, langCode) {
      if (!el || typeof el.setAttribute !== "function") return;
      if (el.__ylOriginalLang === undefined) {
        el.__ylOriginalLang =
          typeof el.getAttribute === "function" ? el.getAttribute("lang") : null;
      }
      if (!el.__ylLangMarked) {
        el.__ylLangMarked = true;
        langMarkedElements.push(el);
      }
      el.setAttribute("lang", langCode);
    }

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

    function translateNode(node, targetLang) {
      if (!node) return;

      if (
        node.nodeType === 3 ||
        node.nodeType === (typeof Node !== "undefined" ? Node.TEXT_NODE : 3)
      ) {
        if (isInsideSkippedElement(node)) return;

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

      if (
        node.nodeType === 1 ||
        node.nodeType === (typeof Node !== "undefined" ? Node.ELEMENT_NODE : 1)
      ) {
        if (shouldSkipElement(node)) return;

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
              var seeded = node.childNodes && node.childNodes[0];
              if (seeded && seeded.nodeType === 3) {
                seeded.__ylOriginalText = lookupByKey(key, "en") || node.__ylOriginalText || "";
              }
            }
          }
        }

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
              var seededTpl = node.childNodes && node.childNodes[0];
              if (seededTpl && seededTpl.nodeType === 3) {
                seededTpl.__ylOriginalText = node.__ylOriginalText;
              }
            }
          }
        }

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

        var imgTag = node.tagName ? node.tagName.toUpperCase() : "";
        if (
          imgTag === "IMG" &&
          typeof node.hasAttribute === "function" &&
          node.hasAttribute("alt")
        ) {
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

    function translateTree(rootEl, targetLang) {
      if (!rootEl) return;

      langHits = new Map();
      langMisses = new Map();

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
        var activeLang = getCurrentLang();
        if (isTranslating || activeLang === "en") return;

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
              translateTree(addedNodesList[k], activeLang);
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

    function applyLanguage(target) {
      isTranslating = true;
      try {
        clearLangMarks();
        buildActiveLocalePhrases(target);
        if (typeof document !== "undefined" && document.body) {
          translateTree(document.body, target);
        }
      } finally {
        isTranslating = false;
      }
    }

    function reset() {
      isTranslating = false;
      clearLangMarks();
      activeLocalePhrasesLang = null;
      activeLocalePhrases = null;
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

    return {
      hasEnglishIndex: hasEnglishIndex,
      isLocaleRegistered: isLocaleRegistered,
      hydrateLocale: hydrateLocale,
      ensureLocale: ensureLocale,
      ensureLocalesFor: ensureLocalesFor,
      buildLookupIndices: buildLookupIndices,
      isProtectedTerm: isProtectedTerm,
      lookupPhrase: lookupPhrase,
      recordLocalizedOutput: recordLocalizedOutput,
      buildActiveLocalePhrases: buildActiveLocalePhrases,
      clearLangMarks: clearLangMarks,
      translateNode: translateNode,
      translateTree: translateTree,
      initMutationObserver: initMutationObserver,
      applyLanguage: applyLanguage,
      getObserver: function () {
        return observer;
      },
      isTranslating: function () {
        return isTranslating;
      },
      reset: reset
    };
  }

  if (typeof window !== "undefined") {
    window.__YL_TE = createTranslatorEngine;
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = createTranslatorEngine;
  }
})();
