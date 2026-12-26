/**
 * @fileoverview Shared query-side search policy for Y'allternative Living.
 *
 * Single source of truth for the restricted query-side search terms and
 * phrase-aware whole-word matching used by both:
 *   - Browser CMS pre-save validation (`admin/cms-validation-rules.js`, via
 *     `window.SearchQueryPolicy`), and
 *   - Node.js CI/build gates (`scripts/lib/search-enrichment-rules.js` and
 *     `scripts/build-site-data.js`, via `module.exports`).
 *
 * Zero runtime dependencies, zero build step, same-origin CSP (`script-src 'self'`).
 */
(function (root) {
  "use strict";

  /* ---------------------------------------------------------------------------
     THE ROUTER (surface 4). Named diseases, treatment / structure-function
     words, and pest / repellency words. Every one of these maps to NO PRODUCT:
     the storefront search recognises the word, strips it out of the matching
     query, and renders a fixed non-claim note. Neither CMS Extra search words
     nor bot-generated synonyms may wire any of these terms to a product.

     `why` is the reason the word is here; `brief` is the section of the
     2026-09-04 compliance research brief that put it there.
     --------------------------------------------------------------------------- */
  var MEDICAL_QUERY_TERMS = [
    {
      term: "eczema",
      why: "named disease; 21 CFR 347 reserves the indication to colloidal oatmeal",
      brief: "7(b), 7(g)"
    },
    {
      term: "psoriasis",
      why: "named disease; 21 CFR 358 subpart H reserves it to coal tar / salicylic acid",
      brief: "7(b), 7(g)"
    },
    { term: "dermatitis", why: "named disease; 21 CFR 358 subpart H", brief: "7(g)" },
    { term: "rosacea", why: "named disease, with no OTC monograph in existence", brief: "7(g)" },
    { term: "acne", why: "named disease; 21 CFR 333 subpart D", brief: "7(g)" },
    {
      term: "insomnia",
      why: "named disease; FDA's aromatherapy guidance reads sleep claims as drug claims",
      brief: "7(b), 7(g)"
    },
    {
      term: "anxiety",
      why: 'disease/structure-function; FDA quoted a product\'s "Tags: anxiety" as a claim',
      brief: "7(g)"
    },
    { term: "migraine", why: "named disease", brief: "7(g)" },
    {
      term: "arthritis",
      why: "named disease; FTC took a civil penalty on this exact word (Gravity Defyer)",
      brief: "7(g)"
    },
    {
      term: "wound",
      why: "21 USC 321(g)(1)(B); wound care is a 21 CFR 347 skin-protectant indication",
      brief: "7(b), 7(g)"
    },
    {
      term: "infection",
      why: "disease; antimicrobial territory, and on Amazon's disease list",
      brief: "7(b), 7(g)"
    },
    { term: "pain", why: "an external-analgesic drug indication", brief: "7(g)" },
    { term: "inflammation", why: "structure-function claim", brief: "7(g)" },
    { term: "anti-inflammatory", why: "a drug claim on its face", brief: "7(g)" },
    {
      term: "antibacterial",
      why: "drug or pesticide claim; on Amazon's disease list",
      brief: "7(g)"
    },
    { term: "antiseptic", why: "drug claim", brief: "7(g)" },
    { term: "antifungal", why: "drug claim; on Amazon's disease list", brief: "7(g)" },
    {
      term: "heal",
      why: "21 USC 321(g)(1)(B) concept, in the statute's own vocabulary",
      brief: "7(g)"
    },
    { term: "healing", why: "same as heal", brief: "7(g)" },
    { term: "cure", why: "statutory verb, 21 USC 321(g)(1)(B)", brief: "7(b), 7(g)" },
    { term: "cures", why: "statutory verb", brief: "7(b), 7(g)" },
    {
      term: "treat",
      why: 'statutory verb; "intended to treat" is the line itself',
      brief: "7(b), 7(g)"
    },
    { term: "treats", why: "statutory verb", brief: "7(b), 7(g)" },
    { term: "treatment", why: "statutory noun", brief: "7(b), 7(g)" },
    { term: "relief", why: "a 21 CFR 347 / 358 monograph verb", brief: "7(g)" },
    { term: "relieve", why: "monograph verb", brief: "7(g)" },
    { term: "relieves", why: "monograph verb", brief: "7(g)" },
    { term: "diagnose", why: "diagnosis is a drug/device intended use", brief: "7(b), 7(g)" },
    { term: "prescription", why: "asserts a regulated dispensing category", brief: "7(b), 7(g)" },
    { term: "medicine", why: "positions the product as a medicine", brief: "7(b), 7(g)" },
    { term: "medical", why: "asserts a medical category", brief: "7(b), 7(g)" },
    {
      term: "repel",
      why: "7 USC 136(u): a repellency claim makes the article a pesticide",
      brief: "7(g)"
    },
    {
      term: "repellent",
      why: '7 USC 136(u); 40 CFR 152.15 reaches claims made "by labeling or otherwise"',
      brief: "7(g)"
    },
    /* THE PESTS, added 2026-09-04 with repel/repellent's own rationale.
       Misspellings and plurals are listed individually because containsPhrase()
       matches whole words -- "mosquito" does not catch "mosquitoes". */
    {
      term: "mosquito",
      why: "7 USC 136(u): naming the pest is the repellency claim",
      brief: "7(g)"
    },
    { term: "mosquitos", why: "same, as commonly misspelled", brief: "7(g)" },
    { term: "mosquitoes", why: "same, plural", brief: "7(g)" },
    {
      term: "tick",
      why: "7 USC 136(u); 40 CFR 152.25(f)(3)(ii) also bans the Lyme-disease framing outright",
      brief: "7(g)"
    },
    { term: "ticks", why: "same, plural", brief: "7(g)" },
    {
      term: "bite",
      why: "7 USC 136(u): what a repellent is claimed to prevent",
      brief: "7(g)"
    },
    { term: "bites", why: "same, plural", brief: "7(g)" }
  ];

  /**
   * The router's words as a plain array of strings, in declaration order.
   *
   * @return {!Array<string>}
   */
  function medicalQueryTermList() {
    return MEDICAL_QUERY_TERMS.map(function (entry) {
      return entry.term;
    });
  }

  /* Substantiation claims. "Natural" beside a synthetic preservative is an FTC
     problem (2016 consent orders), "organic" needs USDA certification, and the
     rest are claims nobody here has tested. */
  var SUBSTANTIATION_WORDS = [
    "natural",
    "naturally",
    "all natural",
    "all-natural",
    "organic",
    "chemical free",
    "chemical-free",
    "non-toxic",
    "non toxic",
    "nontoxic",
    "preservative free",
    "preservative-free",
    "hypoallergenic",
    "dermatologist tested",
    "dermatologist recommended",
    "doctor recommended",
    "clinically proven",
    "clinically tested",
    "fda approved",
    "pharmaceutical",
    "pharmaceutical grade"
  ];

  /**
   * The substantiation words refused on the query side (a superset of
   * SUBSTANTIATION_WORDS adding "clean" and the "safe" family per brief 7(g)).
   */
  var QUERY_SIDE_SUBSTANTIATION_WORDS = SUBSTANTIATION_WORDS.concat([
    "clean",
    "safe",
    "baby safe",
    "baby-safe"
  ]);

  /** Lowercase, collapse whitespace, trim. The single normal form. */
  function normalizeTerm(value) {
    return String(value === undefined || value === null ? "" : value)
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  /** A term's words, punctuation stripped. "post-hike" -> ["post", "hike"]. */
  function wordsOf(term) {
    return normalizeTerm(term)
      .split(/[^a-z0-9']+/)
      .filter(Boolean);
  }

  /** True when `phrase` (one or more words) occurs as whole words inside `term`. */
  function containsPhrase(term, phrase) {
    var words = wordsOf(term);
    var needle = wordsOf(phrase);
    if (!needle.length || needle.length > words.length) return false;
    for (var i = 0; i + needle.length <= words.length; i++) {
      var hit = true;
      for (var j = 0; j < needle.length; j++) {
        if (words[i + j] !== needle[j]) {
          hit = false;
          break;
        }
      }
      if (hit) return true;
    }
    return false;
  }

  /** First entry of `list` that `term` contains, or null. Entries: string or {term, why}. */
  function firstHit(term, list) {
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      var word = typeof entry === "string" ? entry : entry.term;
      if (containsPhrase(term, word)) {
        return { term: word, why: typeof entry === "string" ? "" : entry.why || "" };
      }
    }
    return null;
  }

  /**
   * Most specific entry of `list` that `term` contains, or null.
   * Prefers exact normalized substring matches and longer multi-word phrases
   * (e.g. "baby safe" over "safe", "all-natural" over "natural") so editor-facing
   * messages name the full blocked phrase the editor actually wrote.
   */
  function bestHit(term, list) {
    var normalized = normalizeTerm(term);
    var best = null;
    var bestWordCount = 0;
    var bestExact = false;
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      var word = typeof entry === "string" ? entry : entry.term;
      if (!containsPhrase(term, word)) continue;
      var wordCount = wordsOf(word).length;
      var isExact = normalized.indexOf(normalizeTerm(word)) !== -1;
      if (
        !best ||
        wordCount > bestWordCount ||
        (wordCount === bestWordCount && isExact && !bestExact)
      ) {
        best = { term: word, why: typeof entry === "string" ? "" : entry.why || "" };
        bestWordCount = wordCount;
        bestExact = isExact;
      }
    }
    return best;
  }

  var api = {
    MEDICAL_QUERY_TERMS: MEDICAL_QUERY_TERMS,
    medicalQueryTermList: medicalQueryTermList,
    SUBSTANTIATION_WORDS: SUBSTANTIATION_WORDS,
    QUERY_SIDE_SUBSTANTIATION_WORDS: QUERY_SIDE_SUBSTANTIATION_WORDS,
    normalizeTerm: normalizeTerm,
    wordsOf: wordsOf,
    containsPhrase: containsPhrase,
    firstHit: firstHit,
    bestHit: bestHit
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.SearchQueryPolicy = api;
  }
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null);
