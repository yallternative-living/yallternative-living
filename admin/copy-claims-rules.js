/**
 * @fileoverview Shared English copy-claims rule table and matcher for
 * Y'allternative Living.
 *
 * Single source of truth for the 70 deterministic FDA / FTC / EPA / MoCRA
 * copy-claims rules (including all 8 regex patterns and "bites") used by both:
 *   - Browser live CMS authoring warnings (`admin/cms-labels.js`, via
 *     `window.CopyClaimsRules`), and
 *   - Node.js post-publish review (`scripts/lib/copy-claims-rules.js` and
 *     `scripts/claims-review.js`, via `module.exports`).
 *
 * Zero runtime dependencies, zero build step, same-origin CSP (`script-src 'self'`).
 */
(function (root) {
  "use strict";

  /* Reasons that several terms share, written once so they cannot drift. */
  var R_CONDITION =
    "naming a condition the product acts on states an intended use, which is what makes a " +
    "cosmetic a drug";
  var R_SYMPTOM =
    "acting on a symptom is a drug claim -- FDA warning letters to small makers cite exactly " +
    "this wording";
  var R_ACTION =
    "an -inflammatory/-bacterial/-septic/-fungal action is a drug claim, whatever the ingredient";
  var R_REPELLENT =
    "promising to keep insects away makes the product a pesticide under FIFRA, and this formula " +
    "very likely fails the 25(b) minimum-risk exemption";
  var R_UNSUPPORTED =
    "an absolute product promise the formula cannot support -- the FTC treats these as express " +
    "efficacy claims";
  var R_MONOGRAPH =
    "this is wording an OTC drug monograph reserves to a listed active at a listed strength -- " +
    "borrowing the sentence without the active is what FDA charged Om Botanical and Little Moon " +
    "Essentials for, and copying it from a competitor's label is worse than not trying";
  var R_EXTRAPOLATION =
    "crediting the finished product with an ingredient's reputation is a claim about the product: " +
    "EU Reg. 655/2013 Annex criterion 3(6) wants the ingredient shown present at an effective " +
    "concentration, and FDA treats a well-known therapeutic ingredient as evidence of intended use";
  var R_COLLOCATION =
    "'soothing' on its own is sensory and fine -- pointed at a symptom or an inflamed body part it " +
    "becomes a claim about what the product does; FDA cited 'soothes inflamed, irritated and " +
    "itching skin' in the Om Botanical letter";
  var R_MOCRA =
    "MoCRA's safety-substantiation duty (21 U.S.C. § 364d) runs to records you keep, not to words " +
    "you may say; saying it out loud makes it a public representation testable under § 362(a) and " +
    "FTC § 5, with no MoCRA defence";

  /**
   * Hard terms by category (70 rules across 7 categories, including 8 regex
   * patterns and "bites"). Order matters only for readability; matching tries
   * patterns first and plain terms longest-first so "all natural" wins over
   * "natural" on the same span.
   */
  var CLAIM_TABLE = {
    categories: [
      {
        id: "drug",
        label: "Reads as a drug or treatment claim",
        citation: "S1",
        severity: "definite",
        defaultReason: R_CONDITION,
        terms: [
          {
            term: "heal",
            reason:
              "'heal' describes acting on the body, and the FDA reads product names as evidence of intended use"
          },
          {
            term: "heals",
            reason: "'heals' describes acting on the body, not on how skin looks or feels"
          },
          {
            term: "healing",
            reason: "'healing' describes acting on the body, not on how skin looks or feels"
          },
          {
            term: "cure",
            reason: "'cure' is the textbook drug claim; it is in the FDA's own disclaimer wording"
          },
          {
            term: "cures",
            reason: "'cures' is the textbook drug claim; it is in the FDA's own disclaimer wording"
          },
          { term: "treat", reason: "to treat a condition is the statutory definition of a drug" },
          { term: "treats", reason: "to treat a condition is the statutory definition of a drug" },
          {
            term: "treatment",
            reason: "'treatment' names a medical purpose rather than a cosmetic one"
          },
          { term: "relief", reason: R_SYMPTOM },
          { term: "relieve", reason: R_SYMPTOM },
          { term: "relieves", reason: R_SYMPTOM },
          { term: "anti-inflammatory", reason: R_ACTION },
          { term: "antibacterial", reason: R_ACTION },
          { term: "antiseptic", reason: R_ACTION },
          { term: "antifungal", reason: R_ACTION },
          /* The hyphenated spellings are the ones a handmade-salve brand reaches
             for, and all three sit on Amazon's own disease list. */
          { term: "anti-bacterial", reason: R_ACTION },
          { term: "anti-fungal", reason: R_ACTION },
          { term: "anti-microbial", reason: R_ACTION },
          { term: "antimicrobial", reason: R_ACTION },
          { term: "pain", reason: R_SYMPTOM },
          { term: "inflammation", reason: R_SYMPTOM },
          { term: "eczema", reason: R_CONDITION },
          { term: "psoriasis", reason: R_CONDITION },
          { term: "dermatitis", reason: R_CONDITION },
          { term: "rosacea", reason: R_CONDITION },
          { term: "acne", reason: R_CONDITION },
          { term: "wound", reason: "wound care is drug territory, not cosmetics" },
          { term: "infection", reason: "preventing or clearing an infection is a drug claim" },
          { term: "arthritis", reason: R_CONDITION },
          { term: "migraine", reason: R_CONDITION },
          { term: "insomnia", reason: R_CONDITION },
          { term: "anxiety", reason: R_CONDITION },
          {
            term: "helps you sleep",
            reason: "the FDA's aromatherapy guidance names this exact phrase as a drug claim"
          },
          {
            term: "prescription",
            reason:
              "'prescription' reads as drug vocabulary and blocks site publishing in QA checks"
          },
          {
            term: "prescriptions",
            reason:
              "'prescriptions' reads as drug vocabulary and blocks site publishing in QA checks"
          }
        ]
      },
      {
        id: "pesticide",
        label: "Reads as an insect-repellent (pesticide) claim",
        citation: "S4",
        severity: "definite",
        defaultReason: R_REPELLENT,
        terms: [
          { term: "repel", reason: R_REPELLENT },
          { term: "repels", reason: R_REPELLENT },
          { term: "repellent", reason: R_REPELLENT },
          { term: "mosquito", reason: R_REPELLENT },
          { term: "mosquitoes", reason: R_REPELLENT },
          { term: "tick", reason: R_REPELLENT },
          { term: "ticks", reason: R_REPELLENT },
          {
            term: "bites",
            reason: "promising fewer bites is a repellency claim even without the word 'repel'"
          },
          {
            term: "bug spray",
            reason: "'spray' for bugs names the product as a pesticide rather than a scented mist"
          },
          {
            term: "buzz off",
            reason:
              "the FTC reads 'buzz off' as an unsupported efficacy claim, and the EPA reads it as repellency"
          }
        ]
      },
      {
        id: "marketing",
        label: "Reads as an unsubstantiated marketing claim",
        citation: "S3",
        severity: "definite",
        defaultReason: R_UNSUPPORTED,
        terms: [
          {
            term: "natural",
            reason:
              "'natural' beside a synthetic preservative (Optiphen, Germall Plus) is the claim the FTC's 2016 consent orders were about"
          },
          {
            term: "all natural",
            reason: "'all natural' is untrue for any formula carrying a synthetic preservative"
          },
          {
            term: "chemical-free",
            reason: "nothing is chemical-free, and the FTC has said so"
          },
          { term: "non-toxic", reason: R_UNSUPPORTED },
          {
            term: "preservative-free",
            reason: "untrue for the formulas that carry Optiphen or Germall Plus"
          },
          {
            term: "hypoallergenic",
            reason: "the FDA has no standard for it, so it is an unsupportable promise"
          },
          {
            term: "dermatologist tested",
            reason: "only usable with a real test on file, and there is none"
          },
          {
            term: "dermatologist-tested",
            reason: "only usable with a real test on file, and there is none"
          },
          {
            term: "dermatologically tested",
            reason: "only usable with a real test on file, and there is none"
          },
          { term: "organic", reason: "'organic' on a cosmetic needs USDA certification" },
          {
            term: "safe",
            reason: "an unqualified safety promise is not supportable for any cosmetic"
          },
          {
            /* "clean" is only a claim when it describes the FORMULA. "Apply to
               clean, dry skin" and "gets your hands actually clean" are the
               literal sense and are in the live catalogue right now, so this one
               has to be a shape rather than a word. */
            term: "clean (as a formulation claim)",
            pattern:
              "\\bclean\\s+(?:beauty|formula|formulation|formulated|ingredients?|skin\\s?care|" +
              "label|girl\\s+beauty)\\b|\\b(?:formulation|formula)\\s+clean\\b",
            reason:
              "'clean' has no legal definition -- DGCCRF lists « formulation clean » among unlawful " +
              "claims, and an undefined purity promise is unsubstantiable by construction"
          }
        ]
      },
      {
        /* --- New 2026-09-04, research brief §3. ---------------------------
           Kept out of "marketing" because the fix is different: there is no
           rewording of "FDA-registered" that is safe, the sentence just goes. */
        id: "agency",
        label: "Puts a regulator's name behind the product",
        citation: "R3",
        severity: "definite",
        defaultReason: R_MOCRA,
        terms: [
          { term: "MoCRA-compliant", reason: R_MOCRA },
          { term: "MoCRA compliant", reason: R_MOCRA },
          { term: "FDA-registered", reason: R_MOCRA },
          { term: "FDA registered", reason: R_MOCRA },
          { term: "FDA safety-substantiated", reason: R_MOCRA },
          { term: "FDA safety substantiated", reason: R_MOCRA }
        ]
      },
      {
        /* --- New 2026-09-04, research brief §7(d)(3). --------------------- */
        id: "monograph",
        label: "Borrowed OTC drug-monograph wording",
        citation: "R7",
        severity: "definite",
        defaultReason: R_MONOGRAPH,
        terms: [
          {
            term: "temporarily protects minor cuts, scrapes, burns",
            pattern: "\\btemporarily\\s+(?:protects|relieves|prevents)\\b",
            reason:
              R_MONOGRAPH +
              " -- 21 CFR § 347.50(b) reserves this to a listed skin protectant active"
          },
          {
            term: "relieves minor skin irritation and itching due to",
            pattern: "\\b(?:relieves?|helps?\\s+relieve)\\s+minor\\s+skin\\s+irritation\\b",
            reason:
              R_MONOGRAPH +
              " -- 21 CFR § 347.50(b)(4) allows it only with colloidal oatmeal at the listed minimum"
          },
          {
            term: "for the treatment of acne",
            pattern: "\\bfor\\s+the\\s+treatment\\s+of\\b",
            reason:
              R_MONOGRAPH + " -- 21 CFR § 333.350(b)(1) is where this exact phrasing comes from"
          },
          {
            term: "controls the symptoms of",
            pattern: "\\b(?:controls?|for\\s+relief\\s+of)\\s+the\\s+symptoms\\s+of\\b",
            reason:
              R_MONOGRAPH +
              " -- 21 CFR § 358.750(b)(1) reserves it to coal tar or salicylic acid at strength"
          }
        ]
      },
      {
        id: "ingredient",
        label: "Credits the product with an ingredient's reputation",
        citation: "R7",
        severity: "definite",
        defaultReason: R_EXTRAPOLATION,
        terms: [
          {
            term: "contains X, known for soothing/healing/...",
            pattern:
              "\\b(?:contains?|containing|made\\s+with|infused\\s+with|formulated\\s+with|" +
              "packed\\s+with|rich\\s+in)\\b[^.!?;]{0,60}?\\b(?:known|prized|renowned|celebrated|" +
              "traditionally\\s+used|long\\s+used|used)\\s+(?:for|to)\\b[^.!?;]{0,60}?" +
              "(?:sooth|heal|calm|reliev|treat|repair|restor|anti-?inflammat|antibacterial|" +
              "antiseptic|antifungal|antimicrobial)",
            reason: R_EXTRAPOLATION
          },
          {
            term: "X is traditionally used to heal/soothe/...",
            pattern:
              "\\b(?:is|are|was|were|has|have|had)\\s+(?:\\w+\\s+){0,2}?" +
              "(?:used|known|prized|valued|revered)\\s+(?:in\\s+[\\w\\s]{0,20}?medicine\\s+)?" +
              "(?:for|to)\\b[^.!?;]{0,60}?" +
              "(?:sooth|heal|calm|reliev|treat|repair|restor|anti-?inflammat)",
            reason:
              R_EXTRAPOLATION +
              " -- FDA's Bodywell letter shows even 'traditionally used ... to aid in wound " +
              "healing' failing"
          }
        ]
      },
      {
        id: "collocation",
        label: "A sensory word pointed at a symptom",
        citation: "R7",
        severity: "definite",
        defaultReason: R_COLLOCATION,
        terms: [
          {
            /* The whole point is the collocation. "soothing scent", "a soothing
               soak", "calm evening", "calming lavender" must NOT fire; the pins
               for that are in scripts/claims-review.test.js. */
            term: "soothes/calms + a symptom or an inflamed body part",
            pattern:
              "\\b(?:sooth(?:e|es|ed|ing)|calm(?:s|ed|ing)?)\\s+" +
              "(?:the\\s+|your\\s+|their\\s+|his\\s+|her\\s+|my\\s+|any\\s+|away\\s+the\\s+|" +
              "down\\s+the\\s+)?" +
              "(?:inflamed|irritated|itchy|itching|angry|sore|aching|achy|painful|raw|burning|" +
              "cracked|chapped|red\\b|redness|itch|itches|pain|ache|aches|soreness|swelling|" +
              "inflammation|irritation|rash|rashes|flare|flare-ups?|eczema|psoriasis|dermatitis|" +
              "muscles?|joints?|nerves?)\\b",
            reason: R_COLLOCATION
          }
        ]
      }
    ]
  };

  /* Bare words intentionally excluded from live typing alerts so routine copy
     ("Safe to gift", "natural light", "organic cotton") doesn't cause alert
     fatigue while typing. Unambiguous phrases like "all natural" and all 8
     regex patterns remain active in live alerts, and post-publish review still
     audits all 70 rules. */
  var LIVE_EXCLUDED_TERMS = ["natural", "organic", "safe"];

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  /**
   * Flattens CLAIM_TABLE in scan order: patterns first (declaration order),
   * then plain terms longest-first so longer phrases beat shorter words on the
   * same span. Each entry carries its original declaration `order` index.
   */
  function flattenTerms(table) {
    var src = table || CLAIM_TABLE;
    var out = [];
    var order = 0;
    var categories = src.categories || [];
    for (var i = 0; i < categories.length; i++) {
      var category = categories[i];
      var terms = category.terms || [];
      for (var j = 0; j < terms.length; j++) {
        var t = terms[j];
        out.push({
          order: order++,
          term: t.term,
          lower: t.term.toLowerCase(),
          pattern: t.pattern || null,
          reason: t.reason || category.defaultReason,
          severity: t.severity || category.severity,
          category: category.id,
          categoryLabel: category.label,
          citation: category.citation
        });
      }
    }
    return out.sort(function (a, b) {
      if (!!a.pattern !== !!b.pattern) return a.pattern ? -1 : 1;
      if (a.pattern && b.pattern) return a.order - b.order;
      if (b.lower.length !== a.lower.length) return b.lower.length - a.lower.length;
      return a.order - b.order;
    });
  }

  /**
   * Compiles the live rule list from CLAIM_TABLE, skipping bare alert-fatigue
   * words in `excludeTerms` (defaults to LIVE_EXCLUDED_TERMS) unless
   * `includeExcluded: true` is passed.
   */
  function compileLiveRules(table, options) {
    var opts = options || {};
    var excluded = opts.includeExcluded
      ? []
      : (opts.excludeTerms || LIVE_EXCLUDED_TERMS).map(function (t) {
          return String(t).toLowerCase();
        });
    var flattened = flattenTerms(table || CLAIM_TABLE);
    var compiled = [];
    for (var i = 0; i < flattened.length; i++) {
      var rule = flattened[i];
      if (!rule.pattern && excluded.indexOf(rule.lower) !== -1) continue;
      compiled.push({
        order: rule.order,
        term: rule.term,
        lower: rule.lower,
        pattern: rule.pattern,
        category: rule.category,
        citation: rule.citation,
        re: rule.pattern
          ? new RegExp(rule.pattern, "gi")
          : new RegExp("\\b" + escapeRegExp(rule.lower) + "\\b", "gi")
      });
    }
    return compiled;
  }

  var DEFAULT_LIVE_RULES = compileLiveRules(CLAIM_TABLE);

  /**
   * Scans a single string with the live rule set, consuming matched spans so
   * patterns and longer phrases win over shorter words inside them, and returns
   * unique matched phrases in CLAIM_TABLE declaration order.
   */
  function findLiveClaimMatches(text, options) {
    if (!text || typeof text !== "string") return [];
    var rules =
      options && (options.table || options.includeExcluded || options.excludeTerms)
        ? compileLiveRules(options.table || CLAIM_TABLE, options)
        : DEFAULT_LIVE_RULES;
    var haystack = text;
    var matched = [];
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];
      var re = rule.re;
      re.lastIndex = 0;
      var m;
      var spans = [];
      var firstMatchText = "";
      while ((m = re.exec(haystack)) !== null) {
        if (!firstMatchText) firstMatchText = m[0];
        spans.push({ index: m.index, length: m[0].length });
        if (re.lastIndex === m.index) re.lastIndex++;
      }
      if (!spans.length) continue;
      for (var s = 0; s < spans.length; s++) {
        var span = spans[s];
        haystack =
          haystack.slice(0, span.index) +
          " ".repeat(span.length) +
          haystack.slice(span.index + span.length);
      }
      var display = rule.pattern ? firstMatchText.replace(/\s+/g, " ").trim() : rule.term;
      matched.push({
        order: rule.order,
        term: rule.term,
        display: display,
        pattern: !!rule.pattern,
        category: rule.category
      });
    }
    matched.sort(function (a, b) {
      return a.order - b.order;
    });
    var out = [];
    for (var k = 0; k < matched.length; k++) {
      var label = matched[k].display;
      if (out.indexOf(label) === -1) out.push(label);
    }
    return out;
  }

  /**
   * Mirrors `looksLikeCopy` in scripts/claims-review.js so URLs, file/image
   * paths, emails, hex strings, uppercase SKUs, ISO dates, and non-alphabetic
   * values never trigger false claims warnings.
   */
  function looksLikeCopy(value) {
    var v = String(value === undefined || value === null ? "" : value).trim();
    if (v.length < 2) return false;
    if (!/[A-Za-z]/.test(v)) return false;
    if (/^(https?:|mailto:|tel:|\/\/)/i.test(v)) return false;
    if (/^\/?[\w.-]+\/[\w./-]+$/.test(v)) return false;
    if (/^[\w-]+\.(html?|json|jpe?g|png|webp|avif|svg|css|js|xml|txt)$/i.test(v)) return false;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return false;
    if (/^[0-9a-f]{16,}$/i.test(v)) return false;
    if (/^[A-Z0-9_]{4,}$/.test(v)) return false;
    if (/^[A-Z0-9]+(?:[-_][A-Z0-9]+)+$/.test(v) && /\d/.test(v)) return false;
    if (
      /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(v)
    ) {
      return false;
    }
    return true;
  }

  var api = {
    CLAIM_TABLE: CLAIM_TABLE,
    LIVE_EXCLUDED_TERMS: LIVE_EXCLUDED_TERMS,
    escapeRegExp: escapeRegExp,
    flattenTerms: flattenTerms,
    compileLiveRules: compileLiveRules,
    findLiveClaimMatches: findLiveClaimMatches,
    looksLikeCopy: looksLikeCopy
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.CopyClaimsRules = api;
  }
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null);
