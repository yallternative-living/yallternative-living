/* global module */
/**
 * @fileoverview Lazy-loaded shop catalog semantic search ontology and matcher
 * for shop.html. Loaded on demand by warmShopSearch() on search focus, search
 * input, or ?q= deep links so normal catalog browsing skips downloading it.
 */
((root) => {
  "use strict";

  function makeShopSearchEngine(deps) {
    deps = deps || {};
    var SPANISH_SEARCH_ALIASES = deps.SPANISH_SEARCH_ALIASES || {};
    var medicalQueryRoute =
      typeof deps.medicalQueryRoute === "function" ? deps.medicalQueryRoute : () => null;
    var normalizeSearchDiacritics =
      typeof deps.normalizeSearchDiacritics === "function"
        ? deps.normalizeSearchDiacritics
        : (s) => String(s || "");
    var replaceSpanishSearchPhrases =
      typeof deps.replaceSpanishSearchPhrases === "function"
        ? deps.replaceSpanishSearchPhrases
        : (tokens) => ({ tokens: Array.isArray(tokens) ? tokens.slice() : [], changed: false });
    var damerauLevenshtein =
      typeof deps.damerauLevenshtein === "function"
        ? deps.damerauLevenshtein
        : (_a, _b, maxDist) => (maxDist || 0) + 1;
    var defaultCatLabel = deps.catLabel || {};
    var defaultConcernLabel = deps.concernLabel || {};

    // 2-Tier FLIR-Style Semantic & Intent Search Ontology
    var STOPWORDS = new Set([
      "a",
      "an",
      "and",
      "are",
      "as",
      "at",
      "be",
      "by",
      "for",
      "from",
      "has",
      "he",
      "in",
      "is",
      "it",
      "its",
      "of",
      "on",
      "that",
      "the",
      "to",
      "was",
      "were",
      "will",
      "with",
      "i",
      "me",
      "my",
      "we",
      "our",
      "you",
      "your",
      "them",
      "some",
      "any",
      "can",
      "do",
      "does",
      "give",
      "help",
      "need",
      "looking",
      "want",
      "find",
      "good",
      "best",
      "something"
    ]);

    /* SYNONYM_GROUPS holds single-word clusters only (botanical/INCI names,
     misspellings, plurals, one-word concern terms). expandQuery() below
     tokenizes the query on whitespace before ever consulting SYNONYM_MAP,
     so a multi-word member here (e.g. "facial hair") can only ever be
     *reached* as an expansion sibling of some other single-word member in
     its own group (typing "beard" pulls in "facial" and "hair" as bonus
     tokens) -- it can never itself be the trigger a shopper typed, because
     the tokenized query never contains a space. Phrase-level triggers
     ("sore muscles", "gift for him") belong in CATEGORY_TERMS instead,
     which matches against the raw, unsplit query string.
     Every group is query-side vocabulary only: it widens what a shopper's
     words match against, it never appears in product copy. A LAY symptom or
     sensory word may sit in a group so that a shopper's own wording finds a
     real cosmetic product -- "itchy", "cracked", "restless", "sore", "tired
     legs" -- and the product's own name/blurb/keywords still claim nothing.

     A NAMED DISEASE MAY NOT, and stopped on 2026-09-04. "insomnia",
     "anxiety", "arthritis", "pain" and "eczema" left these two tables that
     day, together with the CATEGORY_TERMS keys of the same names and
     "stress relief" (the "relief" in it is a 21 CFR 347/358 monograph verb).
     CATEGORY_TERMS is the sharper half of the problem: it maps a typed
     phrase straight onto PRODUCT IDS, so `eczema: ["shea-butter", ...]` was
     a literal disease-to-product mapping in a shipped file -- brief section
     7(b), and Case C-657/11 para 58, which holds that it is "irrelevant"
     that such a mapping is invisible to the user. Those words are surface 4
     now: the router above recognises them, strips them out of the query, and
     answers with the note. Recognising a condition is lawful; wiring it to a
     jar is the thing that is not.

     scripts/global-search.test.js pins both tables against
     MEDICAL_QUERY_TERMS, read from scripts/lib/search-enrichment-rules.js
     rather than re-typed, so the two lists cannot drift back together. */
    var SYNONYM_GROUPS = [
      // ---- Tier 1: botanicals, INCI names, misspellings & plurals ----
      ["lavender", "lavandula", "lavendula", "lavendar", "lavenders"],
      ["frankincense", "boswellia", "olibanum", "frankinsense", "frankencense"],
      ["arnica", "arnika"],
      ["calendula", "marigold", "calendual"],
      ["shea", "karite", "butyrospermum", "sheas"],
      ["cedarwood", "cedar"],
      ["eucalyptus", "eucalypt", "eucalyptis"],
      ["peppermint", "mentha", "mint", "pepermint", "peppermints"],
      ["chamomile", "camomile", "matricaria"],
      ["magnesium", "mag", "epsom", "magnesium sulfate"],
      ["beeswax", "cera", "wax"],
      ["witchhazel", "hamamelis"],
      ["patchouli", "patchouly"],
      ["palo", "santo"],
      // ---- Tier 2: sleep, calm & wind-down intent ----
      [
        "sleep",
        "insomniac",
        "bedtime",
        "nighttime",
        "slumber",
        "restless",
        "unwind",
        "relax",
        "relaxing",
        "relaxation",
        "calm",
        "calming",
        "wind-down",
        "anxious",
        "stressed",
        "stress",
        "sleepy",
        "drowsy"
      ],
      // ---- Tier 2: soreness, tension & recovery intent ----
      [
        "sore",
        "sores",
        "ache",
        "aches",
        "aching",
        "muscles",
        "muscle",
        "joint",
        "joints",
        "stiff",
        "stiffness",
        "sprain",
        "bruise",
        "bruises",
        "tension",
        "tight",
        "tightness",
        "cramp",
        "cramps",
        "knots",
        "workout",
        "recovery"
      ],
      // ---- Tier 2: dry / rough / irritated skin intent ----
      [
        "dry",
        "chapped",
        "cracked",
        "flaky",
        "flaking",
        "ashy",
        "rough",
        "hydration",
        "hydrating",
        "hydrate",
        "moisturizer",
        "moisturizing",
        "moisturize",
        "itchy",
        "itch",
        "windburn",
        "cuticles",
        "peeling",
        "dehydrated"
      ],
      /* ---- Tier 2: bug / outdoor-defense intent ----
       No pest and no bite. FIFRA is not the FD&C Act: 7 USC 136(u) makes an
       article a pesticide when it is intended for "repelling ... any pest",
       and 40 CFR 152.15 reaches the claim "(by labeling or otherwise)", so
       naming the pest IS the claim and there is no lay register that escapes
       it. "mosquito"/"mosquitoes"/"mosquitos"/"tick"/"ticks"/"bites"/"bite"
       went to the router on 2026-09-04, where "repellent" already was; brief
       7(g), the bug-spray paragraph. "bug" and "insect" stay: they name no
       pest and no effect, and "bug spray" is the shop's own product form. */
      [
        "bug",
        "bugs",
        "chiggers",
        "chigger",
        "gnat",
        "gnats",
        "insects",
        "insect",
        "camping",
        "hiking",
        "outdoors",
        "trail"
      ],
      // ---- Tier 2: witchy / cleansing / protection intent ----
      [
        "smudge",
        "cleansing",
        "cleanse",
        "energy",
        "smoke-free",
        "aura",
        "protection",
        "banishing",
        "banish",
        "witchy",
        "witch",
        "spell",
        "spells",
        "ritual",
        "amulet",
        "amulets",
        "talisman",
        "talismans",
        "warding"
      ],
      // ---- Tier 2: shimmer / glow intent ----
      [
        "shimmer",
        "glow",
        "glitter",
        "sparkle",
        "radiance",
        "highlight",
        "highlighter",
        "bronzer",
        "illuminator"
      ],
      // ---- Tier 2: beard / facial-hair grooming intent ----
      ["beard", "mustache", "stubble", "grooming", "beards"],
      // ---- Tier 2: bath / soak intent ----
      ["bath", "soak", "soaking", "tub", "epsom", "salts", "soaks"],
      // ---- Tier 2: exfoliation intent ----
      ["scrub", "scrubs", "exfoliant", "exfoliate", "exfoliating", "polish"],
      // ---- Tier 2: fragrance-free / sensitive-skin intent ----
      // No "hypoallergenic"/"baby-safe": substantiation claims (brief 7(g)),
      // refused in the build's table for the same reason.
      ["unscented", "fragrance-free", "sensitive", "gentle", "allergy"],
      // ---- Tier 2: gifting intent ----
      [
        "gift",
        "gifts",
        "voucher",
        "vouchers",
        "present",
        "presents",
        "certificate",
        "birthday",
        "gifting"
      ],
      // ---- Tier 2: pride / queer / Southern-goth brand vocabulary ----
      ["pride", "queer", "lgbtq", "rainbow", "stag"],
      // ---- Tier 2: scent-family vocabulary (matches the p.scent field) ----
      ["bourbon", "vanilla"],
      ["citrus", "bright", "citrusy"],
      ["woodsy", "herbal", "woods"],
      ["fresh", "crisp"]
    ];

    /* CATEGORY_TERMS maps a query phrase (checked against the *raw* query
     string, so multi-word phrases work here even though they can't as
     SYNONYM_GROUPS members) straight to product ids, adding a flat
     hypernym bonus in matchesQuery() regardless of what text happens to be
     in that product's blurb/keywords. Every id below is validated against
     assets/data/products.json by scripts/semantic-search.test.js -- a
     stale id here is a silent no-op in the browser (matchesQuery only
     ever bonuses ids present in the current product list), so the test
     exists to catch that before a shopper does. */
    var CATEGORY_TERMS = {
      // ---- deodorant ----
      deodorant: ["cream-deodorant"],
      "aluminum free": ["cream-deodorant"],
      underarm: ["cream-deodorant"],
      // ---- sleep / wind-down ----
      sleep: ["sleep-salve", "lavender-soak", "bath-tea"],
      bedtime: ["sleep-salve", "lavender-soak", "bath-tea"],
      relax: ["sleep-salve", "lavender-soak", "bath-tea"],
      relaxation: ["sleep-salve", "lavender-soak", "bath-tea"],
      calm: ["sleep-salve", "lavender-soak", "bath-tea"],
      // ---- sore muscles / joints / recovery ----
      "sore muscles": ["miracle-balm", "backroad-soak", "frankincense-salve"],
      muscle: ["miracle-balm", "backroad-soak", "frankincense-salve"],
      joint: ["miracle-balm", "backroad-soak", "frankincense-salve"],
      workout: ["backroad-soak", "miracle-balm", "frankincense-salve"],
      "post workout": ["backroad-soak", "miracle-balm", "frankincense-salve"],
      gym: ["backroad-soak", "miracle-balm", "frankincense-salve"],
      // ---- dry / rough / chapped skin ----
      "dry skin": [
        "shea-butter",
        "whipped-body-butter",
        "hand-scrub",
        "sugar-scrub",
        "frankincense-salve"
      ],
      chapped: [
        "shea-butter",
        "whipped-body-butter",
        "hand-scrub",
        "sugar-scrub",
        "frankincense-salve"
      ],
      moisturizer: [
        "shea-butter",
        "whipped-body-butter",
        "hand-scrub",
        "sugar-scrub",
        "frankincense-salve"
      ],
      hydration: [
        "shea-butter",
        "whipped-body-butter",
        "hand-scrub",
        "sugar-scrub",
        "frankincense-salve"
      ],
      "hand cream": ["hand-scrub", "miracle-balm", "shea-butter"],
      "hand lotion": ["miracle-balm", "shea-butter"],
      cuticles: ["frankincense-salve", "miracle-balm"],
      windburn: ["frankincense-salve"],
      // ---- exfoliation ----
      exfoliate: ["sugar-scrub", "hand-scrub"],
      exfoliant: ["sugar-scrub", "hand-scrub"],
      scrub: ["sugar-scrub", "hand-scrub"],
      // ---- bug / outdoor defense ----
      bug: ["bug-spray", "miracle-balm"],
      insect: ["bug-spray", "miracle-balm"],
      camping: ["bug-spray"],
      hiking: ["bug-spray"],
      outdoor: ["bug-spray"],
      // ---- witchy / cleansing / protection ----
      smudge: ["cleansing-spray", "porch-sweep-spray", "protection-keychain"],
      energy: ["cleansing-spray", "porch-sweep-spray", "protection-keychain"],
      clearing: ["cleansing-spray", "porch-sweep-spray", "protection-keychain"],
      witchy: ["protection-keychain", "cleansing-spray", "porch-sweep-spray"],
      ritual: ["protection-keychain", "cleansing-spray", "porch-sweep-spray"],
      spell: ["protection-keychain", "cleansing-spray", "porch-sweep-spray"],
      // ---- beard / grooming ----
      beard: ["beard-salve"],
      grooming: ["beard-salve"],
      mustache: ["beard-salve"],
      "beard oil": ["beard-salve"],
      "beard balm": ["beard-salve"],
      // ---- shimmer / glow (single-word "glow" stays shimmer-only on
      //      purpose -- "daily glow" below is the broader concern-based
      //      phrase so it doesn't dilute that directional precision) ----
      shimmer: ["shimmer-oil"],
      glow: ["shimmer-oil"],
      glitter: ["shimmer-oil"],
      highlighter: ["shimmer-oil"],
      "daily glow": [
        "miracle-balm",
        "beard-salve",
        "shimmer-oil",
        "sugar-scrub",
        "whipped-body-butter"
      ],
      // ---- fragrance-free / sensitive skin ----
      unscented: ["miracle-balm"],
      "fragrance free": ["miracle-balm"],
      "sensitive skin": ["miracle-balm"],
      hypoallergenic: ["miracle-balm"],
      // ---- vegan / plant-based (tag-based, not a haystack field, so this
      //      hypernym bonus is the only way these queries reach every
      //      vegan-tagged product) ----
      vegan: [
        "shimmer-oil",
        "hand-scrub",
        "lavender-soak",
        "backroad-soak",
        "bug-spray",
        "sugar-scrub",
        "whipped-body-butter",
        "cleansing-spray",
        "bath-tea",
        "porch-sweep-spray"
      ],
      woodsy: ["frankincense-salve", "beard-salve"],
      // ---- gifting ----
      gift: ["yallternative-gift-card"],
      voucher: ["yallternative-gift-card"],
      "gift for him": ["beard-salve", "hand-scrub", "yallternative-gift-card"],
      "gift for her": [
        "shea-butter",
        "shimmer-oil",
        "sugar-scrub",
        "whipped-body-butter",
        "yallternative-gift-card"
      ],
      "stocking stuffer": [
        "miracle-balm",
        "beard-salve",
        "protection-keychain",
        "yallternative-gift-card"
      ],
      "self care gift": ["sleep-salve", "lavender-soak", "shea-butter", "yallternative-gift-card"],
      "bridesmaid gift": ["shimmer-oil", "sugar-scrub", "shea-butter"],
      "hostess gift": ["cleansing-spray", "porch-sweep-spray", "bath-tea"],
      // ---- pride / queer apparel ----
      pride: ["tank-top", "unisex-tshirt", "sugar-scrub", "whipped-body-butter"],
      queer: ["tank-top", "unisex-tshirt", "sugar-scrub", "whipped-body-butter"],
      lgbtq: ["tank-top", "unisex-tshirt", "sugar-scrub", "whipped-body-butter"],
      // ---- apparel ----
      shirt: ["unisex-tshirt", "tank-top"],
      tshirt: ["unisex-tshirt", "tank-top"],
      tank: ["tank-top"]
    };

    var SYNONYM_MAP = new Map();
    SYNONYM_GROUPS.forEach(function (group) {
      group.forEach(function (term) {
        var termNorm = term.toLowerCase().trim();
        if (!SYNONYM_MAP.has(termNorm)) {
          SYNONYM_MAP.set(termNorm, new Set());
        }
        group.forEach((sibling) => {
          if (sibling !== term) {
            SYNONYM_MAP.get(termNorm).add(sibling.toLowerCase().trim());
          }
        });
      });
    });

    /* Bilingual Spanish -> English apothecary aliases (accent-stripped).
     Kept inside the STOPWORDS..matchesQuery slice so the standalone unit
     harness in scripts/challenger-search-scoring.test.js executes the exact
     same closure without extra globals. Runs strictly AFTER medicalQueryRoute. */
    /**
     * Tokenise and widen a query -- and route it first.
     *
     * THE ROUTER LIVES HERE NOW, not in render(). It ran in the UI layer until
     * 2026-09-05, which meant the shop grid and the modal each stripped the
     * medical tokens themselves before calling in, and a caller who used the
     * engine directly got a disease word matched against the catalogue. Nothing
     * a shopper could reach did that, but "nothing reaches it" is a claim about
     * today's call sites, and the whole point of surface 4 is that a disease
     * word maps to no product -- which is a property of the engine or it is not
     * a property at all.
     *
     * The detection result rides along on the context rather than being
     * re-derived: `medical` is what renderMedicalNote() needs, and
     * `medicalOnly` is the case where the shopper typed nothing BUT medical
     * words. That second flag is load-bearing -- an empty query means "match
     * everything" to matchesQuery(), so without it one disease word would show
     * the entire catalogue -- and it is enforced inside matchesQuery() for the
     * same reason the stripping moved here.
     *
     * @param {string} rawQuery what the shopper typed, untouched.
     * @return {{exact: string, tokens: !Array<string>, expandedTokens: !Set,
     *           hypernymTargets: !Set, medical: ?Object, medicalOnly: boolean}}
     */
    function expandQuery(rawQuery) {
      var medical = medicalQueryRoute(rawQuery);
      var routed = medical ? medical.strippedQuery : rawQuery;
      var q = normalizeSearchDiacritics(typeof routed === "string" ? routed : "")
        .toLowerCase()
        .trim();
      if (!q)
        return {
          exact: "",
          tokens: [],
          expandedTokens: new Set(),
          hypernymTargets: new Set(),
          medical: medical,
          medicalOnly: !!medical
        };

      var rawTokens = q
        .replace(/[^\w\s-]/g, " ")
        .split(/\s+/)
        .filter(Boolean);
      var phraseReplaced = replaceSpanishSearchPhrases(rawTokens);
      var effectiveQ = phraseReplaced.changed ? phraseReplaced.tokens.join(" ") : q;
      var tokens = phraseReplaced.tokens.filter((w) => {
        return w.length > 1 && !STOPWORDS.has(w);
      });
      var expandedTokens = new Set(tokens);
      var hypernymTargets = new Set();

      var directAndSpanishTokens = tokens.slice();
      var aliases = SPANISH_SEARCH_ALIASES || {};
      tokens.forEach(function (t) {
        if (Object.prototype.hasOwnProperty.call(aliases, t)) {
          aliases[t].split(" ").forEach((enTok) => {
            expandedTokens.add(enTok);
            if (!directAndSpanishTokens.includes(enTok)) directAndSpanishTokens.push(enTok);
          });
        }
      });

      directAndSpanishTokens.forEach(function (t) {
        if (SYNONYM_MAP.has(t)) {
          SYNONYM_MAP.get(t).forEach(function (syn) {
            syn.split(/\s+/).forEach((st) => {
              expandedTokens.add(st);
            });
          });
        }
      });

      Object.keys(CATEGORY_TERMS).forEach(function (cat) {
        if (effectiveQ.includes(cat) || directAndSpanishTokens.includes(cat)) {
          CATEGORY_TERMS[cat].forEach((targetId) => {
            hypernymTargets.add(targetId);
          });
        }
      });

      return {
        exact: effectiveQ,
        tokens: tokens,
        expandedTokens: expandedTokens,
        hypernymTargets: hypernymTargets,
        medical: medical,
        medicalOnly: false
      };
    }

    var searchIndexProdCache = null;
    var searchIndexProdMap = null;
    function getSearchIndexProduct(id) {
      var idx = typeof window !== "undefined" ? window.YL_SEARCH_INDEX : null;
      if (!idx || !id) return null;
      if (idx.productOverlays && Object.prototype.hasOwnProperty.call(idx.productOverlays, id)) {
        return idx.productOverlays[id];
      }
      if (Array.isArray(idx.products)) {
        if (searchIndexProdCache !== idx) {
          searchIndexProdCache = idx;
          searchIndexProdMap = new Map();
          idx.products.forEach((ip) => {
            if (ip && ip.id) searchIndexProdMap.set(ip.id, ip);
          });
        }
        return searchIndexProdMap.get(id) || null;
      }
      return null;
    }

    function matchesQuery(p, qContext, labels) {
      /* A query that was ONLY router words matches nothing -- not "everything",
       which is what an empty `exact` means one line below. The note above the
       grid is the answer; a product is not. */
      if (qContext && qContext.medicalOnly) return { matched: false, score: 0 };
      if (!qContext || !qContext.exact) return { matched: true, score: 1.0 };
      var catLabel = (labels && labels.catLabel) || defaultCatLabel;
      var concernLabel = (labels && labels.concernLabel) || defaultConcernLabel;
      var q = qContext.exact;
      var concernNames = Array.isArray(p.concerns)
        ? p.concerns
            .map((cid) => {
              return concernLabel[cid] || cid;
            })
            .join(" ")
        : "";
      /* Boolean substring filter, not a ranking, so the bot's keywords widen
       what the shop box finds without being able to reorder anything. */
      var overlay = getSearchIndexProduct(p.id);
      var ownerKeywords = Array.isArray(overlay?.keywords)
        ? overlay.keywords
        : Array.isArray(p.keywords)
          ? p.keywords
          : [];
      var keywordList = ownerKeywords
        .concat(Array.isArray(p.autoKeywords) ? p.autoKeywords : [])
        .join(" ");
      var ingredientList = Array.isArray(p.ingredients) ? p.ingredients.join(" ") : "";
      var haystack = (
        p.name +
        " " +
        p.blurb +
        " " +
        (catLabel[p.category] || p.category) +
        " " +
        (p.scent || "") +
        " " +
        concernNames +
        " " +
        keywordList +
        " " +
        ingredientList
      ).toLowerCase();

      var score = 0;
      var isExact = false;
      var onSale = !(p.comingSoon || p.stock === 0);

      // 1. Exact Substring Match Guarantee (Floored >= 2.0, Ranked Top)
      if (haystack.includes(q)) {
        isExact = true;
        score += 2.0;
        /* More than any pile of synonyms can add: typing a product's own
         name put another product first (live audit 2026-12-11). One word
         of it only does that for something on sale today, so "spell" still
         leads with the one that can be bought. */
        if (p.name && p.name.toLowerCase().includes(q)) {
          score += onSale || q.includes(" ") ? 20 : 3;
        }
      }

      // 2. Tier 2 Hypernym Target
      if (qContext.hypernymTargets.has(p.id)) {
        score += 1.8;
      }

      // 3. Token & Synonym Coverage
      var matchedTokens = 0;
      qContext.expandedTokens.forEach((tok) => {
        if (haystack.includes(tok)) {
          matchedTokens++;
          score += 0.5;
          if (p.name && p.name.toLowerCase().includes(tok)) score += 1.0;
          if (keywordList.includes(tok)) score += 0.8;
        }
      });

      /* A single expanded token found only in an ingredient list used to
       qualify a product ("eczema" returned the keychain and both room
       mists). A match now needs an exact hit, a hypernym target, or at
       least one token that landed in the name, the keywords, or two
       places -- i.e. a score of 1.0 or more. */
      var passed =
        isExact || qContext.hypernymTargets.has(p.id) || (matchedTokens > 0 && score >= 1.0);

      // 4. Bounded typo-tolerant fallback (strictly after exact/synonym + medical routing)
      if (!passed && Array.isArray(qContext.tokens) && qContext.tokens.length) {
        var ownerFields = (
          (p.name || "") +
          " " +
          (p.scent || "") +
          " " +
          (catLabel[p.category] || p.category || "") +
          " " +
          ownerKeywords.join(" ")
        )
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, " ")
          .split(/\s+/)
          .filter((w) => {
            return w.length >= 4 && w.length <= 24;
          });
        var fuzzyTokens = qContext.tokens.slice(0, 6);
        var bestFuzzy = 0;
        for (var fi = 0; fi < fuzzyTokens.length; fi++) {
          var qTok = fuzzyTokens[fi];
          if (qTok.length < 4 || qTok.length > 24) continue;
          var maxDist = qTok.length <= 6 ? 1 : 2;
          for (var ci = 0; ci < ownerFields.length; ci++) {
            var dist = damerauLevenshtein(qTok, ownerFields[ci], maxDist);
            if (dist <= maxDist) {
              bestFuzzy = Math.max(bestFuzzy, dist === 1 ? 0.45 : 0.25);
              break;
            }
          }
        }
        if (bestFuzzy > 0) {
          return { matched: true, score: bestFuzzy, isExact: false };
        }
      }

      return {
        matched: passed && score > 0,
        score: score,
        isExact: isExact
      };
    }

    return {
      STOPWORDS: STOPWORDS,
      SYNONYM_GROUPS: SYNONYM_GROUPS,
      SYNONYM_MAP: SYNONYM_MAP,
      CATEGORY_TERMS: CATEGORY_TERMS,
      expandQuery: expandQuery,
      getSearchIndexProduct: getSearchIndexProduct,
      matchesQuery: matchesQuery
    };
  }

  if (root) root.YL_SHOP_SEARCH_ENGINE = makeShopSearchEngine;
  if (typeof module !== "undefined" && module.exports) module.exports = makeShopSearchEngine;
})(typeof window !== "undefined" ? window : null);
