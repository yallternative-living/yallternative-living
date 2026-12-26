import js from "@eslint/js";
import globals from "globals";

export default [
  {
    ignores: [
      "node_modules/",
      "**/.wrangler/",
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
      "no-inner-declarations": "off"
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
    }
  },
  {
    files: ["scripts/*.browser.test.js"],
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
