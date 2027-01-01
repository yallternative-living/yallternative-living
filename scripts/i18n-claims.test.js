/**
 * @fileoverview Claims-drift pins for assets/data/locales/*.json.
 *
 * The 2026-09-01 audit found the translations drifting in one direction: every
 * error ADDED a claim the English does not make. A cosmetic that is presented
 * as a medicinal product is a regulatory problem under EU Reg. 1223/2009 Art.
 * 20, and 安心 ("safe / peace of mind") is a regulated assertion for cosmetics
 * in Japan. Fluency is a matter of taste; these are not. The specific findings,
 * each of which now has a pin below:
 *
 *   - quiz.subtitle (de) turned "herbal remedies" into "Kräuterheilmittel",
 *     a curative remedy
 *   - home.badge3Text (ja) added 安心 to a line about ingredients you can
 *     pronounce
 *   - home.featuredText (ja) promised a salve that "regulates your skin and
 *     sleep"; es/de replaced the joke with "calma tu piel" / "beruhigt eure
 *     Haut" and dropped the "(and your sleep)" aside altogether
 *   - home.badge3Text (all five) swapped the plain ingredient names for INCI
 *     binomials inside a sentence whose joke is that you can pronounce them
 *   - footer.newsletterSubtext (all five) invented the promo code YALL10
 *   - cart.emptySubtext (es, de, ja) inserted the brand name into copy that
 *     has none in English
 *   - home.heroText (ja) dropped the "told they're a little too much" premise,
 *     which is the brand
 *
 * The rules are asserted over the WHOLE dictionary, not just the keys that were
 * wrong, because the next drift will be in a different key. Where the English
 * itself contains one of these words -- the "not medicine" disclaimer says
 * "diagnose, treat, cure or prevent" precisely in order to deny it -- the key
 * is exempted by name with a reason, not by loosening the rule.
 *
 * Run: node scripts/i18n-claims.test.js
 */

const fs = require("fs");
const path = require("path");
const claimRules = require("./lib/i18n-claims-rules.js");

const ROOT = path.resolve(__dirname, "..");
// The shipped locales, from the build that compiles them -- never a second list.
const CODES = require("./build-site-data.js").SUPPORTED_LOCALES;

let passed = 0;
let failed = 0;
function ok(label) {
  passed++;
  void label;
}
function fail(label, detail) {
  failed++;
  console.error("  ✗ " + label + (detail ? "\n      " + detail : ""));
}
function assert(condition, label, detail) {
  if (condition) ok(label);
  else fail(label, detail);
}

const locales = {};
CODES.forEach((code) => {
  locales[code] = JSON.parse(
    fs.readFileSync(path.join(ROOT, "assets/data/locales", code + ".json"), "utf8")
  );
});
const glossary = JSON.parse(
  fs.readFileSync(path.join(ROOT, "assets/data/brand-glossary.json"), "utf8")
);

const enPhrases = locales.en.phrases;
const keys = Object.keys(enPhrases);

console.log("Running i18n claims-drift pins...\n");

/* Assert the subject exists before asserting anything about it: every loop
   below is vacuously true over an empty dictionary. */
assert(keys.length >= 300, "dictionary has at least 300 keys", "found " + keys.length);
CODES.slice(1).forEach((code) => {
  assert(
    Object.keys(locales[code].phrases || {}).length === keys.length,
    "locale " + code + " has the same number of keys as en",
    "en " + keys.length + " vs " + code + " " + Object.keys(locales[code].phrases || {}).length
  );
});

/* Look a key up by the English string it holds, so renaming a key cannot
   quietly retire a pin -- the assertion fails loudly instead. */
function keyFor(englishText) {
  const found = keys.filter((k) => enPhrases[k] === englishText);
  return found.length === 1 ? found[0] : null;
}

// ---------------------------------------------------------------------------
// 1. No claim vocabulary anywhere the English does not have it.
// ---------------------------------------------------------------------------
/* The table itself is scripts/lib/i18n-claims-rules.js. It moved out of this
   file when the retired scripts/i18n-translate.js (removed 2026-10-23) started
   needing it: the translator had to refuse a bad string BEFORE it was written,
   and generated the model's negative constraints from the same array, so a
   second copy here could have put the prompt, the pre-write check and this
   gate out of step with each other while all three reported green.
   That module also adds SOURCE PARITY -- a banned word is permitted when the
   key's own English contains one of its licensed triggers, e.g. "calms the
   itch" licenses apaise/beruhigt/舒缓 and "buzz off, naturally" licenses 天然.
   It is not a loosening: a claim the English does not make is still rejected
   in every locale, and 安心/効能/疗效/功效 are licensed by nothing at all.
   Protected brand terms are stripped from the English before the trigger
   search, so "Y'all Heal Now Miracle Frankincense Salve" cannot license
   "heilend". */
/* Covers every SHIPPED locale. The table may hold more: it keeps the claim
   words for the locales removed on 2026-10-23, so reviving one does not also
   mean rebuilding its compliance net from scratch. */
assert(
  CODES.slice(1).every(function (code) {
    return Array.isArray(claimRules.CLAIM_WORDS[code]);
  }),
  "the shared claims table covers every non-English locale"
);
const protectedTerms = glossary.protectedTerms || [];
CODES.slice(1).forEach((code) => {
  const offenders = [];
  keys.forEach((key) => {
    const raw = locales[code].phrases[key] || "";
    claimRules
      .claimOffenses({
        key: key,
        code: code,
        english: enPhrases[key],
        translated: raw,
        protectedTerms: protectedTerms
      })
      .forEach((offense) => {
        offenders.push(key + ": " + JSON.stringify(offense.word) + " in " + JSON.stringify(raw));
      });
  });
  assert(
    offenders.length === 0,
    "locale " + code + " adds no medicinal, soothing or safety claim the English does not make",
    offenders.join("\n      ")
  );
});

/* Source parity has to keep REJECTING as well as permitting, or moving the
   table here would have quietly disarmed rule 1. Both directions, pinned on
   the audit's own findings: the de "Kräuterheilmittel" that started this file
   is still an offence against English that says nothing of the kind, and the
   fr "apaise" that the live beard-salve blurb licenses is not. */
{
  const inventedClaim = claimRules.claimOffenses({
    key: "test.synthetic",
    code: "de",
    english: "Herbal goods for people who like plants.",
    translated: "Kräuterheilmittel für Menschen, die Pflanzen mögen.",
    protectedTerms: protectedTerms
  });
  assert(inventedClaim.length === 1, "a claim the English does not make is still an offence");

  const licensed = claimRules.claimOffenses({
    key: "test.synthetic",
    code: "fr",
    english: "A 2 oz tin that calms the itch underneath.",
    translated: "Une boîte de 2 oz qui apaise les démangeaisons.",
    protectedTerms: protectedTerms
  });
  assert(licensed.length === 0, "'calms' in the English licenses 'apaise' in the French");

  const brandNamed = claimRules.claimOffenses({
    key: "test.synthetic",
    code: "de",
    english: "Include the Y'all Heal Now Miracle Frankincense Salve.",
    translated: "Enthält die heilende Y'all Heal Now Miracle Frankincense Salve.",
    protectedTerms: protectedTerms
  });
  assert(
    brandNamed.length === 1,
    "a product name containing 'Heal' does not license 'heilend'",
    JSON.stringify(brandNamed)
  );

  const neverLicensed = claimRules.claimOffenses({
    key: "test.synthetic",
    code: "ja",
    english: "Safe, gentle, and made in small batches.",
    translated: "安心してお使いいただけます。",
    protectedTerms: protectedTerms
  });
  assert(
    neverLicensed.length === 1,
    "no English licenses 安心 -- a safety assurance is banned in JP"
  );
}

/* ---------------------------------------------------------------------------
   1b. The 2026-09-04 research brief's translation rules (§7(d)).

   Three of the four are word rules and are pinned here in both directions. The
   fourth -- never render a hedge as a promise -- is a prompt rule, because a
   dropped hedge leaves no string to search for; it is pinned at the bottom by
   asserting the model is actually told about it.
   --------------------------------------------------------------------------- */
{
  /* (1) A symptom must never come back as a condition. One pin per locale,
     using the brief's own example: "rough, dry patches" is not eczema. */
  const symptomEnglish = "A balm for rough, dry patches after a long week.";
  const inventedCondition = {
    es: "Un bálsamo para el eccema después de una semana larga.",
    de: "Ein Balsam gegen Ekzem nach einer langen Woche.",
    fr: "Un baume contre l'eczéma après une longue semaine.",
    ja: "長い一週間のあとの湿疹のためのバーム。",
    zh: "漫长一周后用于湿疹的膏。"
  };
  Object.keys(inventedCondition).forEach((code) => {
    const offenses = claimRules.claimOffenses({
      key: "test.synthetic",
      code: code,
      english: symptomEnglish,
      translated: inventedCondition[code],
      protectedTerms: protectedTerms
    });
    assert(
      offenses.length >= 1,
      "a condition name invented in " + code + " is an offence",
      JSON.stringify(inventedCondition[code])
    );
  });

  /* No English licenses a condition name -- not even English that names the
     condition, because the owner's own copy may not name one either. */
  assert(
    claimRules.claimOffenses({
      key: "test.synthetic",
      code: "de",
      english: "Clinically shown to help with eczema and psoriasis.",
      translated: "Hilft bei Ekzem und Psoriasis.",
      protectedTerms: protectedTerms
    }).length === 2,
    "condition names are licensed by nothing, including by English that says them"
  );

  /* The one exception, and its limit: the injury family is licensed by an
     English broken-skin caution and by nothing else. */
  assert(
    claimRules.claimOffenses({
      key: "test.synthetic",
      code: "fr",
      english: "For external use only. Keep away from eyes and broken skin.",
      translated: "Usage externe uniquement. Tenir à l'écart des yeux et des plaies.",
      protectedTerms: protectedTerms
    }).length === 0,
    "'broken skin' in an English caution licenses 'plaies' in the French caution"
  );
  assert(
    claimRules.claimOffenses({
      key: "test.synthetic",
      code: "fr",
      english: "A balm for hardworking hands.",
      translated: "Un baume pour les plaies des mains.",
      protectedTerms: protectedTerms
    }).length === 1,
    "and an invented wound is still an offence where the English warns of nothing"
  );

  /* (2) The regulated register: treatment verbs the brief names. */
  assert(
    claimRules.claimOffenses({
      key: "test.synthetic",
      code: "fr",
      english: "A balm for hardworking hands.",
      translated: "Un baume pour soigner les mains.",
      protectedTerms: protectedTerms
    }).length === 1,
    "fr 'soigner' is an offence against English that treats nothing"
  );
  assert(
    claimRules.claimOffenses({
      key: "test.synthetic",
      code: "ja",
      english: "A balm for hardworking hands.",
      translated: "手の乾燥に効く、治すバーム。",
      protectedTerms: protectedTerms
    }).length === 2,
    "ja 効く and 治す are both offences against English that promises neither"
  );
  /* The audit's two original findings must still fail, in both directions. */
  assert(
    claimRules.claimOffenses({
      key: "test.synthetic",
      code: "de",
      english: "Herbal goods for people who like plants.",
      translated: "Kräuterheilmittel für Pflanzenmenschen.",
      protectedTerms: protectedTerms
    }).length === 1,
    "Kräuterheilmittel is still banned after the table grew"
  );
  assert(
    claimRules.claimOffenses({
      key: "test.synthetic",
      code: "zh",
      english: "Made in small batches.",
      translated: "让您安心使用。",
      protectedTerms: protectedTerms
    }).length === 1,
    "安心 is still banned in zh after the table grew"
  );

  /* (3) EU/UK claims, licensed by nothing, in every locale. */
  const euClaim = {
    es: "Hipoalergénico y probado dermatológicamente, sin parabenos.",
    de: "Hypoallergen und dermatologisch getestet, ohne Parabene.",
    fr: "Hypoallergénique et testé dermatologiquement, sans parabènes.",
    ja: "低アレルギー、皮膚科テスト済み、パラベンフリー。",
    zh: "低敏，皮肤科测试，不含对羟基苯甲酸酯。"
  };
  Object.keys(euClaim).forEach((code) => {
    const offenses = claimRules.claimOffenses({
      key: "test.synthetic",
      code: code,
      english: "Hypoallergenic, dermatologically tested and free from parabens.",
      translated: euClaim[code],
      protectedTerms: protectedTerms
    });
    assert(
      offenses.length >= 3,
      "EU/UK claims are offences in " + code + " even when the English makes them",
      JSON.stringify(offenses)
    );
  });
  assert(
    claimRules.claimOffenses({
      key: "test.synthetic",
      code: "fr",
      english: "A clean formulation.",
      translated: "Une formulation clean.",
      protectedTerms: protectedTerms
    }).length === 1,
    "« formulation clean » is an offence -- DGCCRF lists it as an unlawful claim"
  );

  /* The container list: substring bans must not fire inside innocent words, or
     the gate becomes the thing somebody switches off. */
  const innocent = [
    ["de", "Ein wunderbarer, wundervoller Balsam.", "wunderbar does not contain a wound"],
    ["es", "Una vela oscura y una manicura.", "oscura/manicura do not contain a cure"],
    ["ja", "髪を傷めない処方です。", "傷める is damage, not a wound"],
    ["fr", "Un nettoyant doux -- a gentle cleanser.", "cleanser is not a 'clean' claim"]
  ];
  innocent.forEach((row) => {
    assert(
      claimRules.claimOffenses({
        key: "test.synthetic",
        code: row[0],
        english: "A wonderful balm, a dark candle, a manicure, a gentle cleanser.",
        translated: row[1],
        protectedTerms: protectedTerms
      }).length === 0,
      "no false positive [" + row[0] + "]: " + row[2],
      JSON.stringify(row[1])
    );
  });
  /* ...but the claim inside the innocent word still trips. */
  assert(
    claimRules.claimOffenses({
      key: "test.synthetic",
      code: "de",
      english: "A balm for hardworking hands.",
      translated: "Ein Wundermittel für die Hände.",
      protectedTerms: protectedTerms
    }).length === 1,
    "'Wundermittel' is a claim and is NOT excused by the wunder- container list"
  );
}

// ---------------------------------------------------------------------------
// 2. No INCI binomial anywhere in the UI dictionary.
// ---------------------------------------------------------------------------
const botanicals = (glossary.categories && glossary.categories.botanicals) || [];
assert(botanicals.length > 0, "the glossary lists INCI botanicals to check against");
{
  const offenders = [];
  CODES.forEach((code) => {
    keys.forEach((key) => {
      const value = locales[code].phrases[key] || "";
      const enValue = enPhrases[key] || "";
      botanicals.forEach((term) => {
        if (key.startsWith("pdp.glossary.") && enValue.indexOf(term) !== -1) return;
        if (value.indexOf(term) !== -1) {
          offenders.push(code + "." + key + " contains INCI " + JSON.stringify(term));
        }
      });
    });
  });
  assert(
    offenders.length === 0,
    "no locale substitutes an INCI binomial into UI copy",
    offenders.join("\n      ")
  );
}

// ---------------------------------------------------------------------------
// 3. No locale invents a brand or product name the English does not use.
// ---------------------------------------------------------------------------
{
  /* The rule itself lives in scripts/lib/i18n-claims-rules.js, and the
     per-key gate in the retired scripts/i18n-translate.js (removed 2026-10-23)
     called the same function before anything was written. That is the point of
     it being there rather than here: this pin used to be the only place the
     rule existed, so a key that broke it was promoted with the batch and only
     failed the post-write `npm test`, taking every good key in the run down
     with it. The per-key gate dropped bad keys before write, and this stays
     the backstop over the whole dictionary. */
  const brandish = claimRules.brandTerms(glossary);
  assert(brandish.length > 0, "the glossary lists brand terms to check against");
  const offenders = [];
  keys.forEach((key) => {
    const en = enPhrases[key];
    CODES.slice(1).forEach((code) => {
      const value = locales[code].phrases[key] || "";
      claimRules.insertedBrandTerms(key, en, value, glossary).forEach((term) => {
        offenders.push(code + "." + key + " inserts " + JSON.stringify(term));
      });
    });
  });
  assert(
    offenders.length === 0,
    "no locale inserts a brand or product name the English does not have",
    offenders.join("\n      ")
  );
}

// ---------------------------------------------------------------------------
// 4. No invented promo code, in any locale, including English.
// ---------------------------------------------------------------------------
{
  const offenders = [];
  CODES.forEach((code) => {
    keys.forEach((key) => {
      const value = locales[code].phrases[key] || "";
      if (/YALL\d+/.test(value)) offenders.push(code + "." + key + ": " + JSON.stringify(value));
    });
  });
  assert(
    offenders.length === 0,
    "no dictionary value carries a promo code",
    offenders.join("\n      ")
  );
}

// ---------------------------------------------------------------------------
// 5. The specific lines the audit called out still say what they should.
// ---------------------------------------------------------------------------
{
  const badgeKey = keyFor(
    "Calendula, arnica, magnesium, shea: stuff you can actually pronounce and trust."
  );
  assert(badgeKey !== null, "the 'stuff you can actually pronounce' badge is in the dictionary");
  if (badgeKey) {
    /* The joke is that the ingredients are pronounceable, so each locale has to
       name all four of them in plain words. Checked by counting separators
       rather than by matching a translation, so the assertion survives
       rewording. */
    CODES.slice(1).forEach((code) => {
      const value = locales[code].phrases[badgeKey];
      const parts = value.split(/[,、，]/).length;
      assert(
        parts >= 4,
        "badge3Text [" + code + "] still names the four ingredients in plain words",
        JSON.stringify(value)
      );
    });
  }

  const featuredKey = keyFor(
    "The stuff y'all keep coming back for, from the flagship tee to the salve that keeps " +
      "dry skin soft and evening wind-downs cozy."
  );
  assert(featuredKey !== null, "the updated home.featuredText line is in the dictionary");
  if (featuredKey) {
    /* Confirm every locale preserves the evening wind-down / cozy phrasing
       without dropping the second clause. */
    const windDownWord = {
      es: ["descanso", "nocturno"],
      de: ["Abend", "Schlaf"],
      fr: ["soir", "sommeil"],
      ja: ["夜", "睡眠", "眠り"],
      zh: ["晚", "睡眠"],
      vi: ["tối", "ngủ"],
      ko: ["저녁", "수면", "잠"],
      pt: ["noite", "sono"]
    };
    CODES.slice(1).forEach((code) => {
      const value = locales[code].phrases[featuredKey];
      const wanted = [].concat(windDownWord[code]);
      assert(
        wanted.some((w) => value.indexOf(w) !== -1),
        "featuredText [" + code + "] keeps the evening wind-down clause",
        JSON.stringify(value)
      );
    });
  }

  const heroKey = keyFor(
    "For anybody who's ever been told they're a little too much: taking up space and smelling " +
      "amazing was always the plan."
  );
  assert(heroKey !== null, "the hero premise is in the dictionary");
  if (heroKey) {
    /* The Japanese dropped the "told they're a little too much" premise
       entirely -- the inclusion message, which is the brand. A translation that
       keeps it cannot be much shorter than the others. */
    CODES.slice(1).forEach((code) => {
      const value = locales[code].phrases[heroKey];
      assert(
        value.length >= 30,
        "heroText [" + code + "] is not a truncated rewrite",
        JSON.stringify(value)
      );
    });
  }

  const quizKey = keyFor(
    "Answer 4 quick questions in our popup quiz to discover your personalized salve, soak, or " +
      "potion match."
  );
  assert(quizKey !== null, "the quiz subtitle is in the dictionary");
  if (quizKey) {
    /* The old subtitle called the products "herbal remedies", which de rendered
       as "Kräuterheilmittel". The English no longer says remedy at all; rule 1
       above keeps the translations from re-introducing one. This pins that the
       English itself stays out of the remedy register. */
    assert(
      !/\bremed(y|ies)\b/i.test(enPhrases[quizKey]),
      "the English quiz subtitle does not call the products remedies",
      JSON.stringify(enPhrases[quizKey])
    );
  }

  const esPhrases = locales.es.phrases;

  const giftSetsKey = keyFor(
    "Gift sets are fixed pairings I put together on purpose, priced a few dollars under what the " +
      "pieces cost on their own. If a set includes something that comes in more than one size or " +
      "scent, you pick those right on the set's card before it goes in the cart. Want to choose " +
      "your own mix? Scroll to Pick & Mix Your Box on the"
  );
  assert(giftSetsKey !== null, "the gift-sets FAQ answer is in the dictionary");
  if (giftSetsKey) {
    const value = esPhrases[giftSetsKey];
    assert(
      value.indexOf("Elige y combina tu caja") !== -1 &&
        value.indexOf("Pick & Mix Your Box") === -1,
      "giftSetsAreFixed [es] uses the Spanish label 'Elige y combina tu caja'",
      JSON.stringify(value)
    );
  }

  const softPlaceKey = keyFor(
    "A soft place to land: the unscented, essential-oil-free Miracle Balm for wherever skin " +
      "needs backup, paired with my raw-shea body butter for everywhere else. For new parents, " +
      "sensitive skin, and anybody having a rough go."
  );
  assert(softPlaceKey !== null, "the 'soft place to land' bundle description is in the dictionary");
  if (softPlaceKey) {
    const value = esPhrases[softPlaceKey];
    assert(
      value.indexOf("Miracle Balm") !== -1 &&
        !/Bálsamo Milagro/i.test(value) &&
        !/donde aterrizar/i.test(value),
      "softPlaceToLand [es] preserves 'Miracle Balm' and avoids the literal calque",
      JSON.stringify(value)
    );
  }

  const apparelFaqKey = keyFor(
    "The Unisex T-Shirt is soft ring-spun cotton with my rainbow stag screen-printed in " +
      "water-based ink, cut to fit everybody, in S through XL. The Tank Top is a soft triblend " +
      "racerback in S, M, L, and 1X. Live sizes appear on each product's picker (greyed out means " +
      "out of stock). Wash cold, inside-out, tumble dry low or hang dry, and don't iron over the " +
      "print. Unworn apparel can be exchanged within 14 days of delivery on"
  );
  assert(apparelFaqKey !== null, "the apparel FAQ answer is in the dictionary");
  if (apparelFaqKey) {
    const value = esPhrases[apparelFaqKey];
    assert(
      !/\b(ring-spun|triblend|racerback)\b/i.test(value),
      "theUnisexShirtIs [es] translates ring-spun, triblend, and racerback into Spanish",
      JSON.stringify(value)
    );
  }

  /* Spanish keys that previously used first-person plural (nosotros/nuestro)
     where the English uses Savanna's singular or neutral brand voice. */
  const esVoiceChecks = [
    {
      english: "Can't Wait To Hear From You",
      banned: /\bqueremos\b/i
    },
    {
      english: "Follow Along For The Live Schedule",
      banned: /\bsíguenos\b/i
    },
    {
      english: "for real-time updates on where the table lands next.",
      banned: /\bnuestra\b/i
    },
    {
      english: "Reach out",
      banned: /\bescríbenos\b/i
    },
    {
      english:
        "Based in Landrum, SC, in the foothills—popping up at local markets and events all season.",
      banned: /\bestamos\b/i
    },
    {
      english: "Follow Along",
      banned: /\bacompáñanos\b/i
    },
    {
      english: "Here's 10% off your first order, as promised.",
      banned: /\bprometimos\b/i
    },
    {
      english:
        "Got a custom salve blend in mind, need 50 favors for your gay wedding, or checking market stock before Saturday?",
      banned: /\bllevaremos\b/i
    },
    {
      english:
        "Thanks, y'all! Your message has been sent. I'll get back to you within two business days.",
      banned: /\bresponderemos\b/i
    },
    {
      english:
        "Grown at farmers markets and Pride tables across the Upstate, one conversation at a time.",
      banned: /\bnacimos\b/i
    },
    {
      english:
        "Couldn't send your review right now — please double-check all required fields and try again, or email",
      banned: /\b(pudimos|escríbenos)\b/i
    },
    {
      english:
        "Translations are self-hosted and run locally in your browser with zero cookies, zero third-party scripts, and zero network requests to Google or any external service. Your language preference is saved solely in your browser's local storage (",
      banned: /\bnuestro\b/i
    },
    {
      english: "Gift cards can't be checked right now. Your card is fine; try again in a moment.",
      banned: /\bpodemos\b/i
    },
    {
      english: "{product} ({variant}) is sold out, so the box can't be made up that way.",
      banned: /\bpodemos\b/i
    },
    {
      english: "{product} ({variant}) is sold out, so the {set} can't be made up that way.",
      banned: /\bpodemos\b/i
    },
    {
      english: "{product} is unavailable, so the {set} can't be made up right now.",
      banned: /\bpodemos\b/i
    },
    {
      english:
        "Share a few details about the shop below. Y'allternative Living replies with the current wholesale line sheet, case-pack pricing, and seasonal availability.",
      banned: /\b(nosotros|nuestr[oa]s?|respondemos|enviamos)\b/i
    },
    {
      english:
        "Thank you. Your stockist inquiry has been received—Y'allternative Living will send the current wholesale line sheet within two business days.",
      banned: /\b(nosotros|nuestr[oa]s?|recibimos|enviaremos)\b/i
    },
    {
      english:
        "Prefer to reach out directly? The Landrum studio handles all stockist accounts in-house.",
      banned: /\b(nosotros|nuestr[oa]s?|atendemos|manejamos)\b/i
    },
    {
      english: "Y'allternative Living replies to stockist inquiries within two business days.",
      banned: /\b(nosotros|nuestr[oa]s?|respondemos)\b/i
    },
    {
      english:
        "Orders ship from Landrum, SC via UPS Ground or USPS Priority. Flat-rate and calculated carrier rates are confirmed on the wholesale invoice.",
      banned: /\b(nosotros|nuestr[oa]s?|enviamos|confirmamos)\b/i
    }
  ];
  esVoiceChecks.forEach(({ english, banned }) => {
    const key = keyFor(english);
    assert(key !== null, "voice-audited key exists for " + JSON.stringify(english));
    if (!key) return;
    const value = esPhrases[key];
    assert(
      !banned.test(value),
      key + " [es] avoids first-person plural form " + banned,
      JSON.stringify(value)
    );
  });

  // Batch 66-68: auto.link.d05170 must be translated to Spanish ("Enlace"), not left as "Link".
  assert(
    esPhrases["auto.link.d05170"] === "Enlace",
    'auto.link.d05170 [es] is translated as "Enlace"',
    JSON.stringify(esPhrases["auto.link.d05170"])
  );
}

// ---------------------------------------------------------------------------
// 6. The three keys that used to be identical in all five locales.
// ---------------------------------------------------------------------------
{
  const wereIdentical = [
    "Complete the Ritual",
    "Pair this item with complementary botanicals crafted to work together.",
    "Find Your Custom Self-Care Match"
  ];
  wereIdentical.forEach((englishText) => {
    const key = keyFor(englishText);
    assert(key !== null, "dictionary holds " + JSON.stringify(englishText.slice(0, 40)));
    if (!key) return;
    const same = CODES.slice(1).filter((code) => locales[code].phrases[key] === englishText);
    assert(
      same.length === 0,
      "'" + key + "' is translated in all five non-English locales",
      "still English in: " + same.join(", ")
    );
  });
}

// ---------------------------------------------------------------------------
// 7. The governing-language line still says the English governs.
// ---------------------------------------------------------------------------
{
  const governsKey = keyFor(
    "Heads up: we keep this page in English on purpose. If your browser or our language " +
      "picker shows it another way, the English text is the one that counts."
  );
  assert(governsKey !== null, "the governing-language line is in the dictionary");
  if (governsKey) {
    const englishWord = {
      es: ["inglés"],
      de: ["Englisch", "englische"],
      fr: ["anglais"],
      ja: ["英語"],
      zh: ["英文", "英语"],
      vi: ["tiếng Anh", "Tiếng Anh"],
      ko: ["영어"],
      pt: ["inglês"]
    };
    CODES.slice(1).forEach((code) => {
      const value = locales[code].phrases[governsKey] || "";
      assert(
        englishWord[code].some((w) => value.indexOf(w) !== -1),
        "the governing-language line still names English in " + code,
        JSON.stringify(value)
      );
    });
  }
}

console.log("\ni18n-claims.test.js: " + passed + " passed, " + failed + " failed");
if (require.main === module) {
  process.exit(failed ? 1 : 0);
}
module.exports = { passed, failed };
