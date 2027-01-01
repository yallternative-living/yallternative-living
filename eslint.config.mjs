import js from "@eslint/js";
import globals from "globals";

const PUPPETEER_LAUNCH_RESTRICTED_SYNTAX = {
  selector:
    "CallExpression[callee.type='MemberExpression'][callee.object.name='puppeteer'][callee.property.name='launch']",
  message:
    "Use launchBrowser() from scripts/lib/puppeteer-launch.js instead of calling puppeteer.launch(...) directly."
};

const SHARED_RESTRICTED_SYNTAX = [
  {
    selector:
      "CallExpression[callee.property.name='apply'][callee.object.object.name='Math'][callee.object.property.name=/^(min|max)$/]",
    message:
      "Use spread syntax (Math.min(...arr) / Math.max(...arr)) instead of Math.min/max.apply(...)."
  },
  {
    selector:
      "CallExpression[callee.property.name='apply'][callee.object.object.name='String'][callee.object.property.name='fromCharCode']",
    message:
      "Use spread syntax (String.fromCharCode(...chunk)) instead of String.fromCharCode.apply(...)."
  },
  {
    selector:
      "CallExpression[callee.property.name='call'][callee.object.type='MemberExpression'][callee.object.object.type='MemberExpression'][callee.object.object.object.name='Array'][callee.object.object.property.name='prototype']",
    message: "Use Array.from(...) instead of Array.prototype.*.call(...) for array-like values."
  }
];

const SCRIPT_RESTRICTED_SYNTAX = [
  ...SHARED_RESTRICTED_SYNTAX,
  {
    selector:
      "CallExpression[callee.object.name='JSON'][callee.property.name='parse'][arguments.length=1][arguments.0.type='CallExpression'][arguments.0.callee.object.name='JSON'][arguments.0.callee.property.name='stringify'][arguments.0.arguments.length=1]",
    message:
      "Use structuredClone(value) instead of JSON.parse(JSON.stringify(value)) for deep cloning in Node 24 scripts."
  },
  PUPPETEER_LAUNCH_RESTRICTED_SYNTAX
];

export default [
  {
    ignores: [
      "node_modules/",
      "**/.wrangler/",
      "assets/js/products-data.js",
      "assets/js/products-details-data.js",
      "assets/js/events-data.js",
      "assets/js/events-past-data.js",
      "assets/js/site-reviews-data.js",
      "assets/js/content-data.js",
      "assets/js/quiz-data.js",
      "assets/js/journal-data.js",
      "assets/js/locales-data.js",
      "assets/js/locales/en.js",
      "assets/js/locales/en-index.js",
      "assets/js/locales/es.js",
      "assets/js/search-data.js",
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
      "no-unused-vars": ["error", { caughtErrors: "none" }],
      "no-inner-declarations": "off",
      "prefer-spread": "error",
      "no-restricted-syntax": ["error", ...SHARED_RESTRICTED_SYNTAX]
    }
  },
  {
    files: ["scripts/**/*.js"],
    languageOptions: {
      sourceType: "commonjs",
      globals: {
        ...globals.node,
        ...globals.es2022
      }
    },
    rules: {
      "prefer-object-has-own": "error",
      "no-restricted-syntax": ["error", ...SCRIPT_RESTRICTED_SYNTAX]
    }
  },
  {
    files: [
      "scripts/*.browser.test.js",
      "scripts/text-layout-check.js",
      "scripts/lib/cms-editor-mobile-usability-helpers.js",
      "scripts/lib/cart-drawer-layout-helpers.js",
      "scripts/lib/pdp-buy-box-helpers.js"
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
    files: ["workers/**/*.js", "cms-auth/**/*.js", "site-worker/**/*.js"],
    languageOptions: {
      sourceType: "module",
      globals: {
        ...globals.worker,
        ...globals.browser,
        ...globals.es2022
      }
    },
    rules: {
      "prefer-object-has-own": "error"
    }
  },
  {
    files: ["sw.js"],
    languageOptions: {
      sourceType: "script",
      globals: {
        ...globals.serviceworker,
        ...globals.es2022
      }
    }
  },
  {
    files: ["eslint.config.mjs"],
    languageOptions: {
      sourceType: "module",
      globals: {
        ...globals.node,
        ...globals.es2022
      }
    }
  },
  {
    files: ["scripts/build-site-data.js"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...SCRIPT_RESTRICTED_SYNTAX,
        {
          selector:
            "CallExpression[callee.property.name=/^replace(All)?$/][arguments.length>1] > .arguments:nth-child(2):not(Literal, FunctionExpression, ArrowFunctionExpression, TemplateLiteral[expressions.length=0])",
          message:
            "build-site-data.js writes CMS/JSON data into pages: pass .replace() a function (`function () { return x; }`), never a built-up string. A replacement STRING expands $&, $' and $` -- a social URL carrying one pasted half the page into its own JSON-LD block (red team, 2026-10-09)."
        }
      ]
    }
  },
  {
    files: ["scripts/lib/puppeteer-launch.js"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...SCRIPT_RESTRICTED_SYNTAX.filter((rule) => rule !== PUPPETEER_LAUNCH_RESTRICTED_SYNTAX)
      ]
    }
  }
];
