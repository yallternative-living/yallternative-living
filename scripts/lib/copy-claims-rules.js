/**
 * @fileoverview The English claims vocabulary for the owner's OWN copy, as data.
 *
 * scripts/lib/i18n-claims-rules.js is the sibling of this file and answers a
 * different question: "did the translation invent a claim the English does not
 * make?". This one answers "does the English make one?" -- which is the
 * question that matters, because the English is what the FDA, the FTC and the
 * EPA would read, and because a translation gate cannot catch a sentence the
 * owner wrote in English at 11pm.
 *
 * THE RULEBOOK. Every term, reason and citation tag below comes from the
 * compliance review delivered to the owner on 1-2 September 2026. The citation
 * tags are that document's own section numbers so a finding can be traced back
 * to the paragraph that justifies it rather than to somebody's opinion:
 *
 *   S1   Cosmetic or drug? -- intended use is read from the label, the site
 *        and the advertising, PRODUCT NAMES INCLUDED.
 *   S3   Labels -- "all natural" / "preservative-free" are untrue for formulas
 *        carrying Optiphen or Germall Plus; "organic" needs USDA; FTC's 2016
 *        consent orders are about exactly this.
 *   S4   Bug spray -- a repellent claim makes the product a pesticide under
 *        FIFRA, and the formula very likely fails the 25(b) exemption.
 *   S4B  Republished reviews -- a testimonial the shop republishes is treated
 *        as the shop's own claim.
 *
 * The 4 September 2026 research brief adds three categories and a handful of
 * terms, and its own section numbers are the new tags:
 *
 *   R3   MoCRA -- every operative verb in 21 U.S.C. § 364d runs to internal
 *        conduct. Saying "MoCRA-compliant" or "FDA-registered" out loud
 *        converts a recordkeeping duty into a public representation testable
 *        under § 362(a) and FTC § 5, with no MoCRA defence.
 *   R7   §7(d)(3), what a claims reviewer must flag: borrowed OTC-monograph
 *        wording, ingredient-to-product extrapolation, and "soothes"/"calms"
 *        in collocation with a body target -- but never standing alone.
 *
 * PATTERNS. Three of those rules are about a SHAPE, not a word: "contains X,
 * known for soothing" cannot be a term because X is any ingredient, and
 * "soothes inflamed" must fire while "soothing scent" must not. A term may
 * therefore carry a `pattern` -- a case-insensitive regular expression source
 * string -- with `term` kept as the human-readable label a finding quotes. A
 * pattern is tried before the plain terms, so the longer, better-explained
 * finding wins the span instead of a bare word inside it.
 *
 * THREE PARTS, and the reason they are separate:
 *
 *   (a) CLAIM_TABLE   hard terms. A hit is a DEFINITE finding: no judgement
 *                     was involved, so none is claimed.
 *   (b) PENDING_DECISIONS  the wording the owner already knows about and has
 *                     not decided on. These are reported as "known, pending
 *                     your decision" and NEVER as new findings, because a
 *                     reviewer that re-reports "Y'all Heal Now" on every
 *                     commit is a reviewer she stops reading. The phrases are
 *                     read from assets/data/products.json at run time, so the
 *                     day she renames a product the entry disappears on its
 *                     own instead of going stale.
 *   (c) REWORDINGS    the "try instead" patterns from the review, in her voice.
 *                     A finding without a rewording is a complaint.
 *
 * CHANGING THE WORD LISTS WITHOUT TOUCHING THIS FILE. A later research brief
 * will move terms in and out. `loadTable()` merges a JSON overlay -- passed as
 * an option, or named by the COPY_CLAIMS_TABLE environment variable -- over
 * CLAIM_TABLE:
 *
 *   {
 *     "categories": {
 *       "drug":      { "add": [{ "term": "detox", "reason": "..." }],
 *                      "remove": ["pain"] },
 *       "marketing": { "add": ["clean"] }
 *     },
 *     "rewordings": [{ "when": ["detox"], "try": ["a long soak, nothing more"] }]
 *   }
 *
 * An overlay entry may be a bare string (it inherits the category's default
 * reason) or an object, and an object may carry a `pattern` as well as a
 * `term`. Nothing in the merge is clever: add appends, remove filters, and an
 * unknown category id is an error rather than a silent no-op, because a typo in
 * a research brief must not quietly disable a rule. An unparseable pattern is
 * an error for the same reason.
 */

/* ---------------------------------------------------------------
   (a) The hard terms — imported from the shared browser/Node module
       admin/copy-claims-rules.js so the live CMS banner and the post-publish
       claims review enforce the exact same 68 rules with zero drift.
   --------------------------------------------------------------- */

const { CLAIM_TABLE } = require("../../admin/copy-claims-rules.js");

/**
 * The extra tag a finding carries when the sentence is a republished customer
 * review rather than the shop's own copy. Prior review S4b: a testimonial the
 * shop republishes is treated as the shop's own claim, so the same terms apply
 * -- but the fix is different (leave it on Etsy, or move it off the product
 * page), which is why it is reported as its own category.
 */
const TESTIMONIAL_CATEGORY = {
  id: "testimonial",
  label: "Republished review that makes a claim on the shop's behalf",
  citation: "S4B",
  severity: "definite",
  note:
    "A review you republish reads as your own claim. Options: leave it on Etsy only, move it " +
    "off the product page to the reviews page under the disclosure, or keep it and accept a " +
    "small risk."
};

/* ---------------------------------------------------------------
   (b) The owner's pending decisions.
   --------------------------------------------------------------- */

/**
 * Wording the review already put in front of the owner and that she has not
 * decided on. Keyed by product id and field so the live phrase is read from
 * assets/data/products.json rather than retyped here -- rename the product and
 * the entry vanishes by itself.
 */
const PENDING_DECISIONS = [
  {
    id: "frankincense-salve-name",
    productId: "frankincense-salve",
    field: "name",
    citation: "S1",
    why: "'Heal' in a product name is a treatment claim, and the FDA cites product names in warning letters.",
    suggested: ["Y'all Be Well Frankincense Salve", "Frankincense Comfort Salve"]
  },
  {
    id: "sleep-salve-name",
    productId: "sleep-salve",
    field: "name",
    citation: "S1",
    why: "The FDA's aromatherapy guidance names a sleep effect as a drug claim.",
    suggested: ["Hush Y'all Magnesium Arnica Night Salve", "Hush Y'all Bedtime Salve"]
  },
  {
    id: "backroad-soak-name",
    productId: "backroad-soak",
    field: "name",
    citation: "S1",
    why: "'Recovery' is a claim about what the soak does to the body, and the Etsy title adds 'muscle soak'.",
    suggested: ["Backroad Reset Epsom Salt Soak", "Backroad Wind-Down Soak"]
  },
  {
    id: "bug-spray-name",
    productId: "bug-spray",
    field: "name",
    citation: "S4",
    why: "Selling it as a bug spray is the repellent claim itself, which makes it a pesticide under FIFRA.",
    suggested: ["Bug Off B*tch Porch Mist", "Bug Off B*tch Outdoor Mist"]
  },
  {
    id: "bug-spray-blurb",
    productId: "bug-spray",
    field: "blurb",
    citation: "S4",
    why: "The blurb carries the repellent promise and the word 'natural' beside a synthetic preservative.",
    suggested: [
      "a porch mist for evenings outside -- citronella, lemongrass and peppermint, for the scent",
      "an outdoor mist you spray on before you sit down; no promises about what the bugs do"
    ]
  }
];

/* ---------------------------------------------------------------
   (c) The rewordings, straight out of the review.
   --------------------------------------------------------------- */

const REWORDINGS = [
  {
    when: ["pain", "inflammation", "arthritis", "relief", "relieve", "relieves", "treatment"],
    try: [
      "tired legs, hardworking hands, worked-hard joints",
      "the ache of a long day, without saying what it does about it"
    ]
  },
  {
    when: ["eczema", "psoriasis", "dermatitis", "rosacea", "acne", "wound", "infection"],
    try: ["rough, dry patches", "thirsty skin that has had a week of it"]
  },
  {
    when: ["insomnia", "anxiety", "helps you sleep"],
    try: ["your wind-down ritual", "built for night owls and overthinkers"]
  },
  {
    when: [
      "heal",
      "heals",
      "healing",
      "cure",
      "cures",
      "treat",
      "treats",
      "anti-inflammatory",
      "antibacterial",
      "antiseptic",
      "antifungal"
    ],
    try: [
      "softens, smooths, conditions",
      "pampers and comforts -- what it feels like, not what it fixes"
    ]
  },
  {
    when: [
      "repel",
      "repels",
      "repellent",
      "mosquito",
      "mosquitoes",
      "tick",
      "ticks",
      "bites",
      "bug spray",
      "buzz off"
    ],
    try: [
      "a porch mist for evenings outside",
      "an outdoor mist -- lean on the scent, promise nothing about the bugs"
    ]
  },
  {
    when: [
      "natural",
      "all natural",
      "chemical-free",
      "non-toxic",
      "preservative-free",
      "hypoallergenic",
      "dermatologist tested",
      "organic",
      "safe"
    ],
    try: [
      "simple ingredients you can pronounce",
      "plant oils and butters, mixed in small batches -- then list them"
    ]
  },
  {
    when: ["itch", "itchy", "calms", "soothe", "soothes"],
    try: ["tames the scratch", "conditions the skin underneath"]
  },
  {
    when: ["anti-bacterial", "anti-fungal", "anti-microbial", "antimicrobial"],
    try: [
      "name what is in it, not what it does to microbes",
      "softens, smooths, conditions -- and list the oils"
    ]
  },
  {
    when: [
      "MoCRA-compliant",
      "MoCRA compliant",
      "FDA-registered",
      "FDA registered",
      "FDA safety-substantiated",
      "FDA safety substantiated"
    ],
    try: [
      "made in small batches in Landrum, and leave the agencies out of it",
      "we keep our safety paperwork -- we just do not advertise it as a feature"
    ]
  },
  {
    when: ["clean (as a formulation claim)"],
    try: [
      "a short ingredient list, printed where you can read it",
      "name the ingredients instead of the promise"
    ]
  },
  {
    when: [
      "temporarily protects minor cuts, scrapes, burns",
      "relieves minor skin irritation and itching due to",
      "for the treatment of acne",
      "controls the symptoms of"
    ],
    try: [
      "for rough, dry patches after a long week -- how it feels, not what it treats",
      "drop the sentence: that wording belongs to a drug with an active in it"
    ]
  },
  {
    when: [
      "contains X, known for soothing/healing/...",
      "X is traditionally used to heal/soothe/..."
    ],
    try: [
      "name the ingredient and stop there -- 'calendula-infused, because we like it'",
      "say why you chose it, not what it is known to do"
    ]
  },
  {
    when: ["soothes/calms + a symptom or an inflamed body part"],
    try: [
      "keep the sensory word and drop the target: 'a soothing soak', 'soothing scent'",
      "tames the scratch; conditions the skin underneath"
    ]
  }
];

/** Ranked worst-first. Nothing outside this list is a valid severity. */
const SEVERITY_ORDER = ["definite", "likely", "possible"];

function severityRank(value) {
  const i = SEVERITY_ORDER.indexOf(String(value));
  return i === -1 ? SEVERITY_ORDER.length : i;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* ---------------------------------------------------------------
   The overlay merge.
   --------------------------------------------------------------- */

function normalizeTerm(entry, category) {
  if (typeof entry === "string") return { term: entry, reason: category.defaultReason };
  if (!entry || typeof entry.term !== "string" || !entry.term.trim()) {
    throw new Error("A claim term needs a non-empty `term` string");
  }
  const out = {
    term: entry.term,
    reason: entry.reason || category.defaultReason,
    severity: entry.severity || undefined
  };
  if (entry.pattern !== undefined && entry.pattern !== null) {
    if (typeof entry.pattern !== "string" || !entry.pattern.trim()) {
      throw new Error(
        "Claim term " + JSON.stringify(entry.term) + " has an empty `pattern` -- drop it or fix it"
      );
    }
    try {
      new RegExp(entry.pattern, "i");
    } catch (err) {
      /* Same reasoning as an unknown category id: a broken pattern in a
         research brief must fail loudly, not match nothing forever. */
      throw new Error(
        "Claim term " +
          JSON.stringify(entry.term) +
          " has an invalid `pattern`: " +
          (err && err.message ? err.message : String(err)),
        { cause: err }
      );
    }
    out.pattern = entry.pattern;
  }
  return out;
}

/**
 * CLAIM_TABLE with an optional JSON overlay applied.
 *
 * @param {{overlay: (Object|undefined), overlayPath: (string|undefined),
 *          env: (Object|undefined), readFile: (Function|undefined)}=} options
 * @return {!Object} a deep copy; the module constant is never mutated.
 */
function loadTable(options) {
  const opts = options || {};
  const env = opts.env || process.env;
  const base = {
    categories: CLAIM_TABLE.categories.map(function (c) {
      return {
        id: c.id,
        label: c.label,
        citation: c.citation,
        severity: c.severity,
        defaultReason: c.defaultReason,
        terms: c.terms.map(function (t) {
          return normalizeTerm(t, c);
        })
      };
    }),
    rewordings: REWORDINGS.map(function (r) {
      return { when: r.when.slice(), try: r.try.slice() };
    })
  };

  let overlay = opts.overlay || null;
  const overlayPath = opts.overlayPath || env.COPY_CLAIMS_TABLE || null;
  if (!overlay && overlayPath) {
    const read = opts.readFile || require("fs").readFileSync;
    overlay = JSON.parse(read(overlayPath, "utf8"));
  }
  if (!overlay) return base;

  Object.keys(overlay.categories || {}).forEach(function (id) {
    const target = base.categories.filter(function (c) {
      return c.id === id;
    })[0];
    if (!target) {
      /* A typo in a research brief must not silently disable a rule. */
      throw new Error(
        "Claims overlay names unknown category " +
          JSON.stringify(id) +
          " -- known ids are " +
          base.categories
            .map(function (c) {
              return c.id;
            })
            .join(", ")
      );
    }
    const patch = overlay.categories[id] || {};
    const removed = (patch.remove || []).map(function (t) {
      return String(t).toLowerCase();
    });
    target.terms = target.terms
      .filter(function (t) {
        return removed.indexOf(t.term.toLowerCase()) === -1;
      })
      .concat(
        (patch.add || []).map(function (t) {
          return normalizeTerm(t, target);
        })
      );
  });
  (overlay.rewordings || []).forEach(function (r) {
    base.rewordings.push({ when: (r.when || []).slice(), try: (r.try || []).slice() });
  });
  return base;
}

/**
 * Every term in the table, flattened, in the order scanText should try them:
 * patterns first, then plain terms longest first.
 *
 * Both halves of that order are about which finding wins a span. "all natural"
 * has to beat "natural" or the same words report twice; and a pattern has to
 * beat the words inside it, so "soothes the pain" is reported once, as a
 * collocation with the Om Botanical reasoning attached, rather than as a bare
 * "pain" hit that says nothing about why the sentence went wrong.
 */
function flattenTerms(table) {
  const out = [];
  (table.categories || []).forEach(function (category) {
    category.terms.forEach(function (t) {
      out.push({
        term: t.term,
        lower: t.term.toLowerCase(),
        pattern: t.pattern || null,
        reason: t.reason || category.defaultReason,
        severity: t.severity || category.severity,
        category: category.id,
        categoryLabel: category.label,
        citation: category.citation
      });
    });
  });
  return out.sort(function (a, b) {
    if (!!a.pattern !== !!b.pattern) return a.pattern ? -1 : 1;
    /* Patterns keep their declaration order (Array#sort is stable), because
       "contains calendula, known for soothing irritated skin" is both an
       extrapolation and a collocation and the extrapolation is the finding
       worth reading. Ordering by label length would have decided that by
       accident. */
    if (a.pattern && b.pattern) return 0;
    return b.lower.length - a.lower.length;
  });
}

/* ---------------------------------------------------------------
   The allowlist: phrases that are the owner's decision, not a finding.
   --------------------------------------------------------------- */

/**
 * The pending-decision phrases as they read in the live catalogue right now.
 *
 * @param {Object} productsDoc parsed assets/data/products.json.
 * @return {!Array<{id, productId, field, phrase, why, citation, suggested}>}
 */
function buildAllowlist(productsDoc) {
  const products = (productsDoc && productsDoc.products) || [];
  const byId = {};
  products.forEach(function (p) {
    if (p && p.id) byId[p.id] = p;
  });
  return PENDING_DECISIONS.map(function (entry) {
    const product = byId[entry.productId];
    const phrase = product && typeof product[entry.field] === "string" ? product[entry.field] : "";
    if (!phrase.trim()) return null;
    return {
      id: entry.id,
      productId: entry.productId,
      field: entry.field,
      phrase: phrase,
      why: entry.why,
      citation: entry.citation,
      suggested: entry.suggested.slice()
    };
  }).filter(Boolean);
}

/**
 * Blank out every allowlisted phrase in `text`, so a product NAME cannot
 * license a finding the way it cannot license a translation in
 * scripts/lib/i18n-claims-rules.js. Replacement is spaces, not removal, so
 * every surviving index still points at the original string.
 *
 * @return {{masked: string, hits: !Array<string>}} hits are allowlist ids.
 */
function maskAllowlisted(text, allowlist) {
  let masked = String(text);
  const hits = [];
  (allowlist || [])
    .slice()
    .sort(function (a, b) {
      return b.phrase.length - a.phrase.length;
    })
    .forEach(function (entry) {
      const needle = entry.phrase;
      if (!needle) return;
      let index = masked.toLowerCase().indexOf(needle.toLowerCase());
      let seen = false;
      while (index !== -1) {
        seen = true;
        masked =
          masked.slice(0, index) + " ".repeat(needle.length) + masked.slice(index + needle.length);
        index = masked.toLowerCase().indexOf(needle.toLowerCase());
      }
      if (seen) hits.push(entry.id);
    });
  return { masked: masked, hits: hits };
}

/* ---------------------------------------------------------------
   Matching.
   --------------------------------------------------------------- */

/**
 * The sentence around a match, so a finding quotes something a person can
 * recognise rather than a word. Short fields (a name, a tag) are quoted whole.
 */
function sentenceAround(text, index, length) {
  const value = String(text);
  if (value.length <= 140) return value.trim();
  let start = 0;
  let end = value.length;
  const before = value.slice(0, index);
  const boundary = before.search(/[.!?\n][^.!?\n]*$/);
  if (boundary !== -1) start = boundary + 1;
  const after = value.slice(index + length);
  const stop = after.search(/[.!?\n]/);
  if (stop !== -1) end = index + length + stop + 1;
  return value.slice(start, end).trim();
}

/**
 * Every hard term in one string that the allowlist does not cover.
 *
 * Overlapping matches collapse to the longest term: "all natural" reports
 * once, not twice, because the matched span is consumed.
 *
 * @param {string} text
 * @param {{terms: !Array, allowlist: (Array|undefined),
 *          isReview: (boolean|undefined)}} options
 * @return {{matches: !Array, pendingHits: !Array<string>}}
 */
function scanText(text, options) {
  const opts = options || {};
  const masked = maskAllowlisted(text, opts.allowlist);
  let haystack = masked.masked;
  const matches = [];
  (opts.terms || []).forEach(function (rule) {
    const re = rule.pattern
      ? new RegExp(rule.pattern, "gi")
      : new RegExp("\\b" + escapeRegExp(rule.lower) + "\\b", "gi");
    let m;
    const spans = [];
    while ((m = re.exec(haystack)) !== null) {
      spans.push({ index: m.index, length: m[0].length });
      if (re.lastIndex === m.index) re.lastIndex++;
    }
    if (!spans.length) return;
    /* Consume the span so a shorter term cannot report the same words. */
    spans.forEach(function (span) {
      haystack =
        haystack.slice(0, span.index) +
        " ".repeat(span.length) +
        haystack.slice(span.index + span.length);
    });
    const span = spans[0];
    matches.push({
      term: rule.term,
      category: opts.isReview ? TESTIMONIAL_CATEGORY.id : rule.category,
      categoryLabel: opts.isReview ? TESTIMONIAL_CATEGORY.label : rule.categoryLabel,
      citation: opts.isReview ? TESTIMONIAL_CATEGORY.citation : rule.citation,
      ruleCategory: rule.category,
      severity: rule.severity || "definite",
      reason: rule.reason,
      occurrences: spans.length,
      quote: sentenceAround(text, span.index, span.length)
    });
  });
  return { matches: matches, pendingHits: masked.hits };
}

/**
 * Up to two rewordings for a term. Falls back to the category's own pattern so
 * a term a research brief adds is never left without a suggestion.
 */
function suggestionsFor(term, categoryId, table) {
  const t = String(term || "").toLowerCase();
  const rewordings = (table && table.rewordings) || REWORDINGS;
  const direct = rewordings.filter(function (r) {
    return r.when.some(function (w) {
      return String(w).toLowerCase() === t;
    });
  })[0];
  if (direct) return direct.try.slice(0, 2);
  const fallback = {
    drug: ["softens, smooths, conditions", "say how it feels, not what it does to a condition"],
    pesticide: ["a porch mist for evenings outside", "lean on the scent, promise nothing"],
    marketing: [
      "simple ingredients you can pronounce",
      "name the ingredients instead of the promise"
    ],
    testimonial: [
      "leave this one on Etsy",
      "move it to the reviews page under the disclosure rather than onto the product"
    ],
    monograph: [
      "say how it feels, not what it treats",
      "drop the sentence -- that wording belongs to a drug with an active in it"
    ],
    ingredient: [
      "name the ingredient and stop there",
      "say why you chose it, not what it is known to do"
    ],
    collocation: [
      "keep the sensory word and drop the target: 'a soothing soak'",
      "tames the scratch"
    ],
    agency: [
      "made in small batches in Landrum -- leave the agencies out of it",
      "drop the sentence; there is no safe way to say this one"
    ]
  };
  return (fallback[categoryId] || []).slice(0, 2);
}

/**
 * The rule table rendered for a model prompt, generated rather than retyped so
 * the instruction the model gets and the table that judges it cannot drift.
 */
function promptRules(table) {
  return (table.categories || [])
    .map(function (c) {
      return (
        c.label +
        " [" +
        c.id +
        ", " +
        c.citation +
        "]:\n  " +
        c.terms
          .map(function (t) {
            return t.term;
          })
          .join(", ")
      );
    })
    .join("\n");
}

module.exports = {
  CLAIM_TABLE: CLAIM_TABLE,
  TESTIMONIAL_CATEGORY: TESTIMONIAL_CATEGORY,
  PENDING_DECISIONS: PENDING_DECISIONS,
  REWORDINGS: REWORDINGS,
  SEVERITY_ORDER: SEVERITY_ORDER,
  severityRank: severityRank,
  loadTable: loadTable,
  flattenTerms: flattenTerms,
  buildAllowlist: buildAllowlist,
  maskAllowlisted: maskAllowlisted,
  sentenceAround: sentenceAround,
  scanText: scanText,
  suggestionsFor: suggestionsFor,
  promptRules: promptRules
};
