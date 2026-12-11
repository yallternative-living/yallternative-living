import js from "@eslint/js";
import globals from "globals";

export default [
  {
    ignores: [
      "node_modules/",
      "assets/js/products-data.js",
      "assets/js/events-data.js",
      "assets/js/site-reviews-data.js",
      "assets/js/content-data.js",
      "assets/js/journal-data.js",
      "assets/js/social-feed-data.js",
      "assets/js/image-manifest.js"
    ]
  },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script"
    },
    rules: {
      "no-unused-vars": ["warn", { caughtErrors: "none" }],
      "no-inner-declarations": "off",
      // New in ESLint 10 recommended; kept off to preserve the repo's
      // established lint baseline without rewriting unrelated files.
      "no-useless-assignment": "off",
      "preserve-caught-error": "off"
    }
  },
  {
    files: ["scripts/**/*.js", "netlify/functions/**/*.js"],
    languageOptions: {
      sourceType: "commonjs",
      globals: {
        ...globals.node,
        ...globals.es2022
      }
    }
  },
  {
    files: [
      "scripts/announcement-bar-crowding.browser.test.js",
      "scripts/cart-drawer-layout.browser.test.js",
      "scripts/cart-entry-points.browser.test.js",
      "scripts/challenger-m2-verification.browser.test.js",
      "scripts/challenger-search-interaction.browser.test.js",
      "scripts/challenger1-translation-adversarial.browser.test.js",
      "scripts/gift-card-layout.browser.test.js",
      "scripts/gift-set-variants.browser.test.js",
      "scripts/m2-search-variant-adversarial.browser.test.js",
      "scripts/medical-query-router.browser.test.js",
      "scripts/minified-build.browser.test.js",
      "scripts/per-size-stock.browser.test.js",
      "scripts/pdp-buy-box.browser.test.js",
      "scripts/quiz-flow.browser.test.js",
      "scripts/orders-page.browser.test.js",
      "scripts/promo-code-drawer.browser.test.js",
      "scripts/test-challenger-final-r3.browser.test.js",
      "scripts/test-challenger2-adversarial.browser.test.js",
      "scripts/text-layout.browser.test.js",
      "scripts/thank-you-page.browser.test.js",
      "scripts/translation-privacy-flow.browser.test.js",
      "scripts/translator-lazy-locales.browser.test.js",
      "scripts/translator-script-order.browser.test.js"
    ],
    languageOptions: {
      sourceType: "commonjs",
      globals: {
        ...globals.node,
        ...globals.browser,
        ...globals.es2022
      }
    }
  },
  {
    files: ["assets/js/**/*.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.es2022
      }
    }
  },
  {
    files: ["admin/**/*.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.es2022
      }
    }
  },
  {
    files: ["workers/**/*.js", "cms-auth/**/*.js"],
    languageOptions: {
      sourceType: "module",
      globals: {
        ...globals.worker,
        ...globals.browser,
        ...globals.es2022
      }
    }
  },
  {
    files: ["scripts/build-site-data.js"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.property.name=/^replace(All)?$/][arguments.length>1] > .arguments:nth-child(2):not(Literal, FunctionExpression, ArrowFunctionExpression, TemplateLiteral[expressions.length=0])",
          message:
            "build-site-data.js writes CMS/JSON data into pages: pass .replace() a function (`function () { return x; }`), never a built-up string. A replacement STRING expands $&, $' and $` -- a social URL carrying one pasted half the page into its own JSON-LD block (red team, 2026-10-09)."
        }
      ]
    }
  }
];
