/* global window */
/**
 * @fileoverview Auto-generated Apothecary Quiz runtime data (shop-only).
 * Allowlisted runtime projection of assets/data/quiz.json attached to
 * window.YL_CONTENT.quiz.
 * Do not hand-edit this file -- edit assets/data/quiz.json (or use
 * the CMS at /admin) and re-run scripts/build-site-data.js.
 */
(window.YL_CONTENT = window.YL_CONTENT || {}).quiz = {
  "eyebrow": "Apothecary Matchmaker",
  "title": "Find Your Custom Self-Care Match",
  "subtitle": "Answer 4 quick questions in our popup quiz to discover your personalized, allergen-safe salve, soak, or potion match.",
  "questions": [
    {
      "id": "vibe",
      "name": "quiz-vibe",
      "step": 1,
      "title": "Step 1 of 4: Choose Your Current Vibe / Mood",
      "options": [
        {
          "value": "gothic-calm",
          "shopConcern": "sleep-relaxation",
          "label": "Southern Gothic Calm",
          "description": "Quiet dusk, lavender, sleep & dark cedar",
          "recommendedProductIds": [
            "sleep-salve",
            "lavender-soak",
            "bath-tea"
          ],
          "recommendedBundleIds": [
            "night-ritual-set"
          ],
          "categories": [],
          "matchBundles": false,
          "matchFeatured": false,
          "scoreWeight": 5
        },
        {
          "value": "ritual-rest",
          "shopConcern": "sleep-relaxation",
          "label": "Ritual Rest",
          "description": "Heavy shea moisture, bath tea & deep unwind",
          "recommendedProductIds": [
            "shea-butter",
            "backroad-soak",
            "bath-tea",
            "cleansing-spray"
          ],
          "recommendedBundleIds": [
            "night-ritual-set",
            "gentle-landing-set",
            "frost-flannel-reset"
          ],
          "categories": [],
          "matchBundles": false,
          "matchFeatured": false,
          "scoreWeight": 5
        },
        {
          "value": "hexing-energy",
          "shopConcern": "daily-glow",
          "label": "Hexing Energy",
          "description": "Spellwork accessories, shimmer oil & bold vibes",
          "recommendedProductIds": [
            "protection-keychain",
            "shimmer-oil",
            "lavender-soak",
            "porch-sweep-spray"
          ],
          "recommendedBundleIds": [
            "pride-set",
            "everyday-armor-kit"
          ],
          "categories": [],
          "matchBundles": false,
          "matchFeatured": false,
          "scoreWeight": 5
        },
        {
          "value": "daily-soothe",
          "shopConcern": "dry-skin",
          "label": "Everyday Softness",
          "description": "Everyday miracle balms, scrubs & skin armor",
          "recommendedProductIds": [
            "frankincense-salve",
            "miracle-balm",
            "hand-scrub",
            "bug-spray",
            "backroad-soak"
          ],
          "recommendedBundleIds": [
            "starter-self-care-set",
            "discovery-flight",
            "gentle-landing-set"
          ],
          "categories": [],
          "matchBundles": false,
          "matchFeatured": false,
          "scoreWeight": 5
        }
      ]
    },
    {
      "id": "need",
      "name": "quiz-need",
      "step": 2,
      "title": "Step 2 of 4: Primary Skin or Self-Care Need",
      "options": [
        {
          "value": "hydration",
          "label": "Hydration & Moisture",
          "description": "Shea butter, body butter & balms",
          "recommendedProductIds": [],
          "recommendedBundleIds": [
            "gentle-landing-set",
            "pride-set"
          ],
          "categories": [
            "salves",
            "body"
          ],
          "matchBundles": false,
          "matchFeatured": false,
          "scoreWeight": 4
        },
        {
          "value": "muscle-soak",
          "label": "Long-Day Soaks",
          "description": "Epsom salts, sleep salve & tub unwinding",
          "recommendedProductIds": [
            "sleep-salve"
          ],
          "recommendedBundleIds": [
            "frost-flannel-reset",
            "everyday-armor-kit",
            "discovery-flight"
          ],
          "categories": [
            "soaks"
          ],
          "matchBundles": false,
          "matchFeatured": false,
          "scoreWeight": 4
        },
        {
          "value": "herbal-salve",
          "label": "Herbal Salve & Armor",
          "description": "Frankincense, beard salve & outdoor protection",
          "recommendedProductIds": [
            "bug-spray"
          ],
          "recommendedBundleIds": [
            "starter-self-care-set",
            "everyday-armor-kit",
            "frost-flannel-reset"
          ],
          "categories": [
            "salves"
          ],
          "matchBundles": false,
          "matchFeatured": false,
          "scoreWeight": 4
        },
        {
          "value": "apparel-lifestyle",
          "label": "Apparel & Accessories",
          "description": "Soft t-shirts, keychains & witchy sprays",
          "recommendedProductIds": [
            "yallternative-gift-card"
          ],
          "recommendedBundleIds": [],
          "categories": [
            "apparel",
            "potions",
            "ritual"
          ],
          "matchBundles": false,
          "matchFeatured": false,
          "scoreWeight": 6
        }
      ]
    },
    {
      "id": "intent",
      "name": "quiz-intent",
      "step": 3,
      "title": "Step 3 of 4: What is Your Purpose Today?",
      "options": [
        {
          "value": "treat-myself",
          "label": "Treat Myself",
          "description": "Indulgent personal self-care ritual",
          "recommendedProductIds": [
            "shimmer-oil"
          ],
          "recommendedBundleIds": [],
          "categories": [],
          "matchBundles": false,
          "matchFeatured": true,
          "scoreWeight": 3
        },
        {
          "value": "gift-bestie",
          "label": "Gift for a Bestie",
          "description": "Thoughtful small-batch gift set or bundle",
          "recommendedProductIds": [
            "yallternative-gift-card"
          ],
          "recommendedBundleIds": [],
          "categories": [],
          "matchBundles": true,
          "matchFeatured": false,
          "scoreWeight": 12
        },
        {
          "value": "ritual-bath",
          "label": "Ritual Bath & Unwind",
          "description": "Clearing mists, bath salts & soaks",
          "recommendedProductIds": [
            "bath-tea",
            "cleansing-spray"
          ],
          "recommendedBundleIds": [],
          "categories": [
            "soaks"
          ],
          "matchBundles": false,
          "matchFeatured": false,
          "scoreWeight": 12
        }
      ]
    },
    {
      "id": "allergens",
      "name": "quiz-allergens",
      "step": 4,
      "type": "multi",
      "optional": true,
      "title": "Step 4 of 4: Any Ingredients to Avoid? (Optional)",
      "subtitle": "Check any sensitivities to filter them out, or choose No Sensitivities.",
      "options": [
        {
          "value": "none",
          "label": "No Sensitivities",
          "description": "Show all matching apothecary picks",
          "exclusive": true
        },
        {
          "value": "tree-nuts",
          "label": "Tree Nuts / Almond Oil",
          "description": "Sweet almond & nut oils"
        },
        {
          "value": "beeswax",
          "label": "Beeswax",
          "description": "Beeswax salves & balms"
        },
        {
          "value": "baking-soda",
          "label": "Baking Soda",
          "description": "Sodium bicarbonate"
        },
        {
          "value": "essential-oils",
          "label": "Essential Oils",
          "description": "Botanical oil blends"
        },
        {
          "value": "lanolin",
          "label": "Lanolin",
          "description": "Wool-derived balm base"
        },
        {
          "value": "sls",
          "label": "SLS",
          "description": "Sodium lauryl sulfate"
        }
      ]
    }
  ]
};
