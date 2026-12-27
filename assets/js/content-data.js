/**
 * @fileoverview Auto-generated runtime site content/config.
 * Allowlisted runtime projection of assets/data/content.json (and quiz.json)
 * into a global variable YL_CONTENT.
 * Do not hand-edit this file -- edit assets/data/content.json (or use
 * the CMS at /admin) and re-run scripts/build-site-data.js.
 * @const {!Object}
 */
window.YL_CONTENT = {
  "site": {
    "announcement": {
      "enabled": true,
      "text": "Free shipping on orders of $40 or more",
      "link": "shop.html",
      "accent": "default"
    },
    "seasonalNotice": {
      "enabled": false,
      "text": "🌿 Autumn Foraging Hiatus: Orders placed after Oct 15 will ship Nov 1.",
      "link": "events.html",
      "showInCart": true,
      "showInHeader": false
    },
    "social": {
      "instagram": "https://www.instagram.com/yallternativeliving",
      "tiktok": "https://www.tiktok.com/@yallternativeliving",
      "facebook": "https://www.facebook.com/p/Yallternative-Living-61577943406316/",
      "etsy": "https://www.etsy.com/shop/YallternativeLivinCO",
      "pinterest": "",
      "youtube": ""
    },
    "welcomeCode": "YALL10",
    "enablePromoCodes": true,
    "promoCodePrompt": "Add promo code",
    "stripePublishableKey": "",
    "turnstileSiteKey": "0x4AAAAAAGXyowaK4IwhuFdn",
    "enableJournal": true,
    "enableSocialFeed": true,
    "instagramFeedId": "wLcvOTDHfwF50KITgjht",
    "enableRestockAlerts": true,
    "showLiveStock": true,
    "enableCustomBoxBuilder": true,
    "enableScentFilter": true,
    "enableAllergenFilters": true,
    "enableIngredientsModal": true,
    "enableLocalPickup": true,
    "enableCountdownTicker": true,
    "enableOrderStatusLookup": true,
    "enableOrderHistory": true,
    "enableLoyaltyPoints": true,
    "enableEventJsonLd": true,
    "loyaltyPointsName": "Alt-Points",
    "loyaltyPointsSingular": "Alt-Point",
    "loyaltyPointsPerDollar": 1,
    "loyaltyBadgeEmoji": "★",
    "enableApothecaryQuiz": true,
    "enableDispatchCountdown": false,
    "dispatch": {
      "cutoffHour": 14,
      "cutoffMinute": 0
    }
  },
  "shop": {
    "safetyNotes": {
      "externalUse": "For external use only. Keep away from eyes and broken skin, and keep out of reach of children.",
      "patchTest": "New to it? Dab a little on your inner forearm and wait 24 hours before using it properly.",
      "essentialOils": "Contains essential oils. If you are pregnant, nursing, or using it on a child, check with your doctor first.",
      "nutAllergy": "Made with plant butters and oils that can include tree-nut-derived ingredients (see the full ingredient list above). Skip it if you have a nut allergy.",
      "stopUse": "Stop using it if irritation or a rash develops.",
      "reactionPrompt": "Had a reaction? Tell us and we will log it and make it right."
    }
  },
  "contact": {
    "email": "hello@yallternativeliving.com"
  },
  "journal": {
    "title": "Root & Ritual"
  },
  "search": {
    "popularChips": [
      {
        "label": "Bedtime & Wind-Down",
        "query": "sleep",
        "icon": "moon"
      },
      {
        "label": "Bath Soaks",
        "query": "soak",
        "icon": "waves"
      },
      {
        "label": "Dry, Rough Skin",
        "query": "dry skin",
        "icon": "droplet"
      },
      {
        "label": "Bug Defense",
        "query": "bug spray",
        "icon": "shield"
      },
      {
        "label": "Pop-Up Markets",
        "query": "events",
        "icon": "calendar"
      },
      {
        "label": "Gift Cards",
        "query": "gift card",
        "icon": "gift"
      }
    ]
  },
  "quiz": {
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
  }
};
