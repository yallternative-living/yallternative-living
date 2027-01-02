# Project: Y'allternative Living CMS Merchandising & Compilation Expansion

## Architecture
- **Tech Stack**: 100% Static HTML/CSS/JS with zero runtime framework dependencies.
- **Data Pipeline**:
  - Single Source of Truth in `assets/data/`: `content.json`, `products/*.json` (one file per product), `catalog-config.json` (product order, volume pricing, sales, bundles, FAQ, concerns, categories, and shop settings), `events.json`, `site-reviews.json`, `journal/*.json` (one post per file), `quiz.json`, `social-feed.json`.
  - Sveltia CMS configuration in `admin/config.yml`.
  - Compiler `scripts/build-site-data.js` (`loadCatalog()`) compiles and overwrites `assets/data/products.json` (and `assets/data/product-draft-refs.json`) from `assets/data/products/*.json` and `assets/data/catalog-config.json`, transforms JSON files into derived JS data objects (`assets/js/*-data.js`), replaces HTML comment markers (`<!--YL:...-->`), compiles `assets/data/footer.html` into 18 built static HTML pages (`offline.html` omits a footer), compiles `products/*.html`, and updates SEO/discovery files (`sitemap.xml`, `llms.txt`).
  - Client-side runtime in `assets/js/main.js` and `assets/js/cart.js`.
  - For the canonical npm scripts, minifier scope, and CI workflow inventory, see [AGENTS.md](AGENTS.md#3-maintenance-scripts--verification-pipeline).

## Feature Inventory
| # | Feature | Description | Milestone | Source | Status |
|---|---------|-------------|-----------|--------|--------|
| 1 | Sitewide Announcement Banner CMS & Compilation | Configurable banner text, link URL, background accent theme in `content.json.site.announcement` and `admin/config.yml`, compiled into client data and rendered in header with WCAG 2.2 AA contrast. | M1, M2 | R1 | DONE |
| 2 | Seasonal Workshop / Shipping Notices | Owner-controlled notice message, link, and toggles in `content.json.site.seasonalNotice` and `admin/config.yml`, rendered in the lazy-loaded cart drawer (`assets/js/cart-drawer.js`) and header. | M1, M2 | R1 | DONE |
| 3 | Social Media Profile URLs in CMS & Footer | Owner-controlled profile URLs (Instagram, TikTok, Facebook, Etsy, Pinterest, YouTube) in `content.json.site.social` and `admin/config.yml`, dynamically compiled into `footer.html`, all static HTML pages, Schema.org `sameAs` JSON-LD, and `llms.txt`. | M1 | R2 | DONE |
| 4 | Global Ritual Defaults | Fallback title and subtitle in `content.json.site.ritualDefaults` and `admin/config.yml`, consumed by `scripts/build-site-data.js` at build time only when product `ritualTitle` is omitted (excluded from `RUNTIME_CONTENT_SITE_KEYS`). | M1, M2 | R3 | DONE |
| 5 | Pre-Order Batch Dates Merchandising | Optional `estimatedBatchDate` field in `products.json` and `admin/config.yml`, rendered on PDPs, catalog cards, and reflected in Schema.org `PreOrder` availability. | M1, M2 | R3 | DONE |
| 6 | Apothecary Product Quiz Schema & Dynamic Engine | Decouple questions, symptom options, recommendation maps, and scoring weights into `assets/data/quiz.json` (and `admin/config.yml`), projected by `scripts/build-site-data.js` via `RUNTIME_QUIZ_KEYS` (`eyebrow`, `title`, `subtitle`, `questions`) into shop-only `assets/js/quiz-data.js` (loaded by `shop.html` to attach `window.YL_CONTENT.quiz`), and dynamically rendered by the lazy-loaded `assets/js/apothecary-quiz.js` engine with full backward compatibility and 100% test contract preservation. | M1, M2 | R4 | DONE |
| 7 | Static QA Assertions & Unit Test Expansion | Expand `scripts/qa-check.js` with assertions for new CMS fields, regex guards, contrast tokens, social link sanitization, and referential integrity. Expand `scripts/build-site-data.test.js`, `scripts/main.test.js`, `scripts/cart.test.js`, `scripts/pdp-merchandising.test.js`. | M3 | QA Gates | DONE |
| 8 | E2E Integration, a11y & Adversarial Verification | Full Puppeteer integration verification, axe-core WCAG 2.2 AA scans across all pages in light/dark themes, lint, format check, and forensic audit. | M4 | QA Gates | DONE |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| M1 | CMS Schema, Canonical Data & Build Pipeline | `admin/config.yml`, `assets/data/content.json`, `assets/data/products.json`, `scripts/build-site-data.js`, `assets/data/footer.html` | none | DONE |
| M2 | Frontend Client Runtime & Merchandising Rendering | `assets/js/main.js`, `assets/js/cart.js`, `assets/css/styles.css`, `assets/css/cart.css`, `shop.html` | M1 | DONE |
| M3 | Static QA Assertions & Unit Test Expansion | `scripts/qa-check.js`, `scripts/*.test.js` | M1, M2 | DONE |
| M4 | E2E Integration, a11y & Adversarial Verification | `scripts/puppeteer_tests.js`, `scripts/extended_qa_test.js`, `scripts/a11y-check.js`, `scripts/run-test.js` | M1, M2, M3 | DONE |

## Interface Contracts

### `content.json` ↔ `admin/config.yml` ↔ `build-site-data.js` ↔ `main.js`/`cart.js`
1. **`site.announcement`**:
   - `enabled`: boolean
   - `text`: string
   - `link`: string (optional URL/path)
   - `accent`: enum ("default", "whiskey", "moss", "lavender", "rust")
2. **`site.seasonalNotice`**:
   - `enabled`: boolean
   - `text`: string
   - `link`: string (optional)
   - `showInCart`: boolean
   - `showInHeader`: boolean
3. **`site.social`**:
   - `instagram`: string (URL)
   - `tiktok`: string (URL)
   - `facebook`: string (URL)
   - `etsy`: string (URL)
   - `pinterest`: string (URL, optional)
   - `youtube`: string (URL, optional)
4. **`site.ritualDefaults`** (build-time only in `scripts/build-site-data.js`; excluded from `RUNTIME_CONTENT_SITE_KEYS`):
   - `title`: string ("Botanical Pairing")
   - `subtitle`: string ("Goods that pair well with this one.")
5. **`products[].estimatedBatchDate`**:
   - string (e.g. "Late October 2026", optional)
6. **`assets/data/quiz.json`** (seven CMS authoring fields; `scripts/build-site-data.js` projects four runtime keys via `RUNTIME_QUIZ_KEYS` into shop-only `assets/js/quiz-data.js`, loaded exclusively by `shop.html` to attach `window.YL_CONTENT.quiz`):
   - Runtime-projected keys (`RUNTIME_QUIZ_KEYS` -> `assets/js/quiz-data.js`):
     - `eyebrow`: string
     - `title`: string
     - `subtitle`: string
     - `questions`: array of question objects with `id` (string), `name` (string), `step` (int), `title` (string), and `options` (array of objects with `value`, `shopConcern`, `label`, `description`, `recommendedProductIds`, `recommendedBundleIds`, `categories`, `matchBundles`, `matchFeatured`, `scoreWeight`).
   - Build-time / CMS-only authoring fields (not emitted in `assets/js/quiz-data.js`):
     - `buttonText`: string
     - `modalTitle`: string
     - `modalSubtitle`: string

## Code Layout
- `admin/config.yml`: Sveltia CMS schema definitions and widgets.
- `assets/data/content.json`: Canonical content store.
- `assets/data/products/*.json`: Canonical per-product data files (one file per product).
- `assets/data/catalog-config.json`: Canonical catalog-level configuration (order, pricing, sales, bundles, FAQ, concerns, categories, shop settings).
- `assets/data/products.json`: Compiled product catalog artifact overwritten by `loadCatalog()` in `scripts/build-site-data.js` (generated — do not hand-edit).
- `assets/data/footer.html`: Canonical footer markup template.
- `scripts/build-site-data.js`: Compiler pipeline.
- `assets/js/main.js`: Core client controller.
- `assets/js/quiz-data.js`: Generated shop-only Apothecary Quiz runtime payload (`RUNTIME_QUIZ_KEYS` projection attached to `window.YL_CONTENT.quiz`, loaded exclusively by `shop.html` — do not hand-edit).
- `assets/js/shop-tools.js`: Shop-only custom box builder.
- `assets/js/apothecary-quiz.js`: Lazy-loaded Apothecary Quiz scorer and modal controller (loaded on demand by `shop.html`).
- `assets/js/shared-cart.js`: Shop-only shared cart URL parser (`?cart=`).
- `assets/js/cart.js`: Core cart state, pricing, and checkout controller (lazy-loads `assets/js/cart-drawer.js` and `assets/js/cart-checkout.js`).
- `assets/js/cart-drawer.js`: Lazy-loaded cart drawer DOM renderer and `seasonalNotice` rendering.
- `assets/js/cart-checkout.js`: Lazy-loaded checkout payload builder (`checkoutLocale()`, `toCheckoutPayload()`) and Stripe Checkout handoff.
- `assets/css/styles.css`: Sitewide styles and announcement accents.
- `assets/css/quiz.css`: Shop-only Apothecary Quiz modal styles (lazy-loaded on demand by `assets/js/shop-quiz-bootstrap.js` on `shop.html`).
- `assets/css/cart.css`: Cart drawer styles and seasonal notice styles.
- `scripts/qa-check.js`: Static assertion gate.
- `scripts/*.test.js`: Unit test suites.

---

# Project: Self-Hosted Translation Architecture Migration

Appended, not substituted. The CMS merchandising inventory and the
`content.json` ↔ `admin/config.yml` contracts above are the live description
of this codebase; an earlier draft of this section overwrote them, which is
how the announcement-banner, seasonal-notice, social-URL, ritual-default,
pre-order-batch and quiz contracts briefly stopped being written down
anywhere. Two documents, one file.

## Architecture

Google restricted the Translate widget to non-commercial use in 2019, so it
was never licensed for this shop. It is replaced by a self-hosted,
build-compiled dictionary engine.

1. **Build-time compilation (`scripts/build-site-data.js`)**
   - Canonical dictionaries `assets/data/locales/{en,es}.json` plus
     `assets/data/brand-glossary.json`.
   - **Two active locales (`en` and `es`), chosen for who can actually buy.**
     `workers/checkout.js` allows US shipping only and there is no `hreflang`
     layer. The site ships English and hand-translated Latin American Spanish
     (`es`) only (earlier machine-translated locales were removed on
     2026-10-23; see "Known limitations" below).
   - Compiled to a small on-demand core (`assets/js/locales-data.js`,
     carrying `window.YL_BRAND_GLOSSARY` and `window.YL_LOCALE_MANIFEST`) plus
     three locale artifacts under `assets/js/locales/`: an eager English runtime
     subset (`assets/js/locales/en.js`, carrying `tpl.*` templates and dynamic
     UI keys), an on-demand static HTML reverse-lookup index
     (`assets/js/locales/en-index.js`), and a value-array-encoded on-demand
     Spanish dictionary (`assets/js/locales/es.js`, hydrated against the
     combined key order of `en.js` + `en-index.js` into `window.YL_LOCALES`).
     Only `locales/en.js` and the lightweight `translator.js` shim load eagerly
     on every page because English pages render `tpl.*` templates from `en.js`
     (e.g., cart milestones); `locales-data.js`, `translator-engine.js`,
     `locales/en-index.js`, and non-English dictionaries (`locales/es.js`) load
     on demand only when switching away from English.
   - `validateLocalesAndGlossary()` fails the build when a translation drops a
     protected term the English string contains.
   - `locales/en.js` (the eager English runtime dictionary) and `translator.js`
     (the English-first shim) are in `sw.js` `ASSETS_TO_CACHE`. `locales-data.js`,
     `translator-engine.js`, `locales/en-index.js`, and `locales/es.js` are NOT
     precached: they are fetched when a shopper first reads the shop in Spanish
     and cached by the fetch handler, so switching back to it works offline.
     Switching offline to a language this browser has never displayed does not
     -- the engine fails closed to English rather than claiming it.
   - **No SEO layer.** There is deliberately no `hreflang` injection and no
     `<xhtml:link>` in `sitemap.xml`; `robots.txt` carries
     `Disallow: /*?lang=`. See "Why there is no hreflang" below.

2. **Client runtime (`assets/js/translator.js` shim + `assets/js/translator-engine.js` lazy engine)**
   - Zero external scripts, zero iframes, zero cookies, zero network requests.
     Verified empirically: repeated language switches on `shop.html` produced `[]`
     external requests and `[]` cookies.
   - In-place text-node replacement via a `TreeWalker` over
     `SHOW_ELEMENT | SHOW_TEXT` (in `assets/js/translator-engine.js`), with the
     original cached on `node.__ylOriginalText` so English restores
     byte-identically.
   - `MutationObserver` on `document.body` (`childList` + `subtree` only)
     translates dynamically injected DOM -- the cart drawer
     (`.yl-cart-drawer`), search results, quiz, reviews. Because the engine
     itself is not loaded on English visits, English visitors pay zero engine
     or observer cost.
   - Preference in `localStorage['yl-lang']`, overridable per-visit with
     `?lang=xx`. Both reads and both writes are in `try/catch`; translation
     still works with `localStorage` throwing.
   - **The initial language is detected, not defaulted.** Precedence is
     `?lang=` > stored choice > `navigator.languages` > English. Region
     subtags drop to the base language, so `es-MX` and `es-419` both land on
     Latin American Spanish (`es`). A DETECTED language
     is never written to storage -- writing a guess would turn it into a
     decision the shopper never made and could not see -- so changing the
     device language changes the shop. A stored `en` on a Spanish-language
     phone still wins: choosing English is a choice.
   - `assets/js/main.js` eagerly injects `locales/en.js` and `translator.js` in
     dependency order with **`.async = false`** so English pages can render
     `tpl.*` templates right away while `locales-data.js`,
     `translator-engine.js`, `locales/en-index.js`, and non-English dictionaries
     (`locales/es.js`) stay on demand.
     `defer` does nothing on a dynamically created script -- the spec sets
     force-async -- and without `.async = false` ordering, `translator.js` could
     beat its data scripts on cold loads. Keeping `.async = false` on eager
     `locales/en.js` + `translator.js` (and on lazy `locales-data.js` +
     `translator-engine.js`) guarantees `locales/en.js` populates `tpl.*`
     templates before the shim runs. `setLanguage()` fetches `locales-data.js`,
     `translator-engine.js`, `locales/en-index.js`, and any non-English
     dictionary it needs (`locales/es.js`) BEFORE claiming the language, and
     `translator.js` still re-runs `init()` if dictionaries arrive late.
   - Accessible language selector in `.nav-cta`: `aria-haspopup="listbox"`,
     `aria-controls="langDropdown"`, maintained `aria-expanded`,
     ArrowUp/Down/Home/End/Escape/Tab with correct focus return, 42-44px
     targets, and an accessible name that names the current language.

3. **Security and privacy**
   - `translate.google.com`, `translate.googleapis.com` and
     `translate-pa.googleapis.com` removed from `script-src`, `img-src`,
     `style-src` and `connect-src` in `_headers`
     via `scripts/build-security-headers.js`. No other token
     changed; no new inline-script hash.
   - No dictionary or glossary string ever reaches `innerHTML`. Text goes
     through `node.nodeValue` / `node.textContent`; attributes through
     `setAttribute`, and only `placeholder`, `aria-label` and `title` -- never
     `href`, `src`, `style` or `on*`. A poisoned locale can deface copy; it
     cannot execute script or create elements.
   - `?lang=` is validated against the shipped locale allow-list (`en`, `es`)
     and is never written anywhere.
   - Legacy Google Translate CSS hacks removed from `assets/css/styles.css`;
     `privacy.html` documents the cookieless model.

## Known limitations (measured, not estimated)

These are real and they are why this is a UI-chrome translator, not a
localised site. Re-measured 2026-10-23 with `node scripts/i18n-coverage-report.js
--lang <code>` (changed text nodes / non-empty text nodes; the language
selectors are excluded from both halves). Re-derive, never quote:

- **The site ships English and Spanish only** (since 2026-10-23; German,
  French, Japanese, Chinese, Vietnamese, Korean and Portuguese were removed
  and are in git history). Spanish is translated by hand.
- **Coverage is roughly 50-90% of text nodes, not 100%.** Under `es`: `/`
  156/274 (56.9%), `/shop.html` 507/1011 (50.1%), `/products/sleep-salve.html`
  147/224 (65.6%), `/faq.html` 138/156 (88.5%), cart drawer 52.8%, search
  modal 53.8%, quiz 97.4%. Most
  of what stays English stays English on purpose -- product and bundle names,
  prices and sizes, INCI and ingredient names, verbatim reviews, venue names,
  symbols -- and some is correct as-is ("Subtotal" in Spanish), so 100% is
  not the ceiling. The 2026-09-02 figure here was 10-21%.
- **The dictionary gate is enforced.** `validateDictionaryCoverage` in
  `scripts/build-site-data.js` fails the build (and so `npm test` and
  `npm run deploy`) when a hand-authored English value appears in no built page,
  no shipped script and no runtime-manifest entry. "Shipped script" was added
  2026-10-23: copy the scripts render from data (event cards, the cart
  drawer, bundle blurbs) is a literal in `assets/js/*.js`, and before that it
  could only be keyed through a hand-written manifest entry. The 58% dead-entry
  rate this section used to report is 0% today: `validateDictionaryCoverage`
  enforces 0 orphaned entries across `assets/data/locales/en.json` on every
  build.
- **What is still deferred, and why.** `npm run i18n:new` reports strings the
  site shows that the dictionary lacks. On 2026-10-23, 126 were deferred: 69
  assembled at runtime from a template plus data ("+ Add $14", "Get directions
  to Potions & Pour Decisions on Apple Maps") and 57 carrying a number the
  build derives ("Showing 20 of 20 goods", event dates). Both want `tpl.*`
  templates, not dictionary entries.
- **`data-i18n` is actively used in shipped markup alongside exact-text lookup
  and `data-i18n-tpl`.** `faq.html`, `reviews.html`, `thank-you.html`, and the
  shipped `products/*.html` pages carry active `data-i18n` attributes in the
  built site, while unkeyed copy falls back to exact-text lookup,
  build-injected copy uses `<!--YL:key-->` markers, and `data-i18n-tpl` carries
  templated strings.
- **`html[lang]` and `data-yl-lang` synchronize to the active locale (`es`).**
  `assets/js/translator.js` updates `document.documentElement`'s `lang`, `dir`,
  and `data-yl-lang` attributes to the active locale (`es` in Spanish mode) per
  WCAG 2.1 SC 3.1.1 (Technique H57), so translated elements inherit the active
  document language cleanly. Untranslated English regions on non-English pages
  are marked `lang="en"` by `applyLangMarks()` (SC 3.1.2, Technique H58), and
  every language-selector option carries its own `lang`.
- **Meta is never translated.** `translateTree` runs on `document.body`, so
  `<meta name="description">`, `og:title` and `og:description` stay English.
- **Search uses English catalog data with Spanish query alias expansion.**
  `SPANISH_SEARCH_ALIASES` in `assets/js/global-search.js` (and shared by
  `assets/js/shop-search-engine.js`) expands common Spanish queries such as `"dormir"`
  (`sleep`) and `"pomada"` (`salve balm`) to English search tokens so Spanish
  shoppers receive matching results, while unmapped Spanish terms fall back to
  the English index.
- **Checkout UI follows the shopper's locale; Worker strings stay English.**
  `assets/js/cart-checkout.js` (`checkoutLocale()` inside `toCheckoutPayload()`)
  sends `locale` in the checkout payload, and `workers/checkout.js` validates
  `body.locale` against `CHECKOUT_LOCALES`,
  maps `es` to `es-419` and `pt` to `pt-BR` via `STRIPE_LOCALES`, and appends
  `locale` to the Stripe Checkout parameters so Stripe renders its payment page
  in the shopper's language. Worker JSON error strings, `display_name`, and
  `terms_of_service_acceptance` text stay English.
- **CLS is not zero.** `/` measures 0.0036 and `/?lang=es` 0.0094 -- the
  injected selector adds ~0.006. Both are far below the 0.1 "good" threshold,
  but "0 CLS" was never true and is not claimed here.
- **The selector's contrast is outside the a11y gate.** Its
  `backdrop-filter: blur(16px)` over an `rgba()` background makes axe report
  7 nodes as `incomplete` for `color-contrast`, and `a11y-check.js` fails only
  on `violations`. Manually computed: ~6.9:1 light, ~9.8:1 dark.
- **No RTL locale ships.** Both shipped locales (`en` and `es`) declare
  `"dir": "ltr"`, so the RTL path is untested. `<html dir>` is still set
  document-level; an RTL locale would need the same per-element treatment
  `lang` has.

## Why there is no hreflang

The migration briefly shipped `x-default` + `en` + five `?lang=` alternates on
32 pages and 224 `<xhtml:link>` elements in `sitemap.xml` -- 165 new crawlable
URLs advertising five localised sites. Every claim was false: the alternates
serve the byte-identical English file with an English `<title>` and `<meta
description>`; each one canonicalises away from itself, which is precisely
what Google's rule forbids; the sitemap annotations were not reciprocal; and
the result was 165 duplicate URLs with nothing in `robots.txt` to stop the
crawl.

`?lang=` remains a shareable convenience. It is simply not advertised.
`npm run build-data` strips any `hreflang` tag it finds, and `qa-check.js`
asserts the absence on every page, in the sitemap, and the `Disallow` line in
`robots.txt`. Real multilingual SEO means real per-locale pages
(`/es/shop.html`) with translated titles, self-referential canonicals and
reciprocal sitemap entries -- a separate project that needs ~100% dictionary
coverage first.

## Interface Contracts (translation)

### `assets/js/locales-data.js`
```javascript
// Browser globals initialized by assets/js/locales-data.js:
// Eager English runtime keys live in assets/js/locales/en.js, static HTML
// reverse-lookup keys live in on-demand assets/js/locales/en-index.js, and
// value-array-encoded assets/js/locales/es.js hydrates against their combined
// key order into window.YL_LOCALES on demand.
window.YL_LOCALES = window.YL_LOCALES || {};

window.YL_LOCALE_MANIFEST = [
  { code: "en", name: "English", dir: "ltr", src: "/assets/js/locales/en.js" },
  { code: "es", name: "Español", dir: "ltr", src: "/assets/js/locales/es.js" }
];

// NOTE the real shape: protectedTerms + categories + rules.
// An earlier draft of this document documented `{ protectedTerms, terms }`,
// which does not exist.
window.YL_BRAND_GLOSSARY = {
  protectedTerms: [ "Y'allternative Living", "Porch Sweep", "Calendula officinalis", ... ],
  categories: { brand: [...], products: [...], bundles: [...], venues: [...], idioms: [...], botanicals: [...] },
  rules: {
    preserveProtectedTerms: true,
    neverTranslateBrandName: true,
    preserveINCI: true,
    preserveProprietaryScents: true,
    preserveFolkloreIdioms: true,
    preserveINCIScope: "ingredient-lists-only",
    notes: { preserveINCI: "...", neverTranslateBrandName: "..." }
  }
};

// CommonJS exports (for Node tests):
// module.exports = { LOCALE_MANIFEST, BRAND_GLOSSARY, YL_LOCALE_MANIFEST, YL_BRAND_GLOSSARY };
```

### `assets/js/translator.js` API
```javascript
window.YL_TRANSLATOR = {
  LANGUAGES: [ { code: "en", name: "English" }, { code: "es", name: "Español" } ], // 2
  getCurrentLanguage: function() -> string,
  setLanguage: function(langCode, opts) -> Promise<string>,     // invalid code -> "en"
  translateTree: function(rootEl, targetLang) -> void,
  translateNode: function(node, targetLang) -> void,
  isProtectedTerm: function(term) -> boolean,
  lookupPhrase: function(phrase, targetLang) -> string,         // miss returns input unchanged
  lookupByKey: function(key, targetLang) -> string|null,
  t: function(key, vars, targetLang) -> string,                 // template lookup + interpolation
  renderTemplate: function(str, vars, targetLang) -> string,    // {name} interpolation
  getInitialLanguage: function() -> string,                     // ?lang= > localStorage > navigator.languages > "en"
  getInitialLanguageSource: function() -> { lang, source },     // source: "url"|"stored"|"browser"|"default"
  detectBrowserLanguage: function() -> string|null,             // matches navigator.languages against LANGUAGES
  ensureLocale: function(code) -> Promise<boolean>,             // loads locale dictionary on demand
  initUI: function() -> void,
  init: function() -> Promise<void>                             // idempotent
};
// Dispatches on document: "yl-language-changed", detail { lang, prevLang }
```

## Code Layout (translation)
- `assets/data/locales/{en,es}.json`: canonical dictionaries.
- `assets/data/brand-glossary.json`: protected terms, categories, rules.
- `assets/js/locales-data.js`: compiled on-demand manifest and brand glossary (generated -- do not hand-edit).
- `assets/js/locales/en.js`: compiled eager English runtime dictionary (generated -- do not hand-edit).
- `assets/js/locales/en-index.js`: compiled on-demand static HTML reverse-lookup index (generated -- do not hand-edit).
- `assets/js/locales/es.js`: compiled on-demand value-array Spanish dictionary hydrated against `en.js` + `en-index.js` (generated -- do not hand-edit).
- `assets/js/translator.js`: eager English-first shim, template renderer, and selector UI.
- `assets/js/translator-engine.js`: lazy-loaded non-English translation engine, TreeWalker, glossary matcher, and MutationObserver.
- `scripts/translator.test.js`: unit gate against the shipped engine.
- `scripts/translator-script-order.browser.test.js`: script-order race regression.
- `scripts/challenger1-translation-adversarial.browser.test.js`: adversarial stress.
- `scripts/translation-privacy-flow.browser.test.js`: network/cookie/offline flow.
