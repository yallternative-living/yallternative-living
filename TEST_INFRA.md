# E2E Test Infra: Y'allternative Living E-Commerce Quick Wins Suite

## Test Philosophy

- Opaque-box, requirement-driven testing covering all 5 Quick Wins (R1-R5).
- Methodology: Category-Partition + Boundary Value Analysis + Pairwise Combinations + Real-World Workloads.
- No reliance on internal implementation details; assertions target user-visible DOM, events, JSON-LD schemas, and cart states.

## Feature Inventory

| #   | Feature                                 | Source (Requirement) | Tier 1 (Coverage) | Tier 2 (Boundary) | Tier 3 (Cross-Feature) | Tier 4 (Real-World) |
| --- | --------------------------------------- | -------------------- | :---------------: | :---------------: | :--------------------: | :-----------------: |
| 1   | R1: Mobile Sticky Add-to-Cart           | ORIGINAL_REQUEST §R1 |         5         |         5         |           ✓            |          ✓          |
| 2   | R2: Complete the Ritual Cross-Sells     | ORIGINAL_REQUEST §R2 |         5         |         5         |           ✓            |          ✓          |
| 3   | R3: Multi-Tier Shipping & Gift Progress | ORIGINAL_REQUEST §R3 |         5         |         5         |           ✓            |          ✓          |
| 4   | R4: Recently Viewed Products Carousel   | ORIGINAL_REQUEST §R4 |         5         |         5         |           ✓            |          ✓          |
| 5   | R5: Google Merchant Rich JSON-LD        | ORIGINAL_REQUEST §R5 |         5         |         5         |           ✓            |          ✓          |

R5 note: the 22 generated `products/*.html` pages are indexable, redirect-free
product detail pages with self-referential canonicals and their own `Product`
(or `ProductGroup` for multi-variant items) and `BreadcrumbList` JSON-LD,
enforced by `scripts/qa-check.js`.

## Test Architecture

Every suite is named for the pool it belongs to. `*.browser.test.js` drives a
real browser via Playwright or the legacy `puppeteer-core` harness (which shares
Playwright's cached Chromium binary through `scripts/lib/puppeteer-launch.js`);
everything else is Node-only. **New browser scripts and `*.browser.test.js`
suites must use Playwright** so the legacy Puppeteer footprint does not grow.
The naming is the contract the runners glob on, and it is why the CI `qa` job
runs without installing Playwright browsers and still passes.

- **Unit pool**, `npm test` -> `scripts/run-test.js`, which runs BOTH of:
  - `scripts/run-unit-tests.js`: every `scripts/*.test.js` that is not
    `*.browser.test.js` and not in `FIXED_GATES` (run `node scripts/run-unit-tests.js`
    for the live suite count), in a parallel worker pool, then four sequential
    `FIXED_GATES` that mutate or rebuild files in place and therefore must not
    race the parallel pool:
    1. `smoke-test.test.js` (spawns `scripts/smoke-test.js`, which runs the live site build),
    2. `m1-compilation-challenger.test.js` (calls `buildSiteData()` in-process),
    3. `verify-pdp-metadata.js` (PDP OpenGraph/microdata assertions; run `node scripts/verify-pdp-metadata.js` for the live count), and
    4. `verify-build-reproducibility.js` (rebuilds the site five times and diffs every generated file).
    (`build-site-data.test.js` and `express-checkout.test.js` run in the parallel
    `HEAVY_FIRST` worker pool per `scripts/run-unit-tests.js`.)
  - `scripts/qa-check.js`: static assertions (run `node scripts/qa-check.js`
    for the live assertion count) covering links, images, JSON-LD, pricing,
    Cloudflare `_headers` and `_redirects` rules, lockfile hygiene, and
    markup contracts.

  The two run independently and `npm test` exits non-zero if either fails. It
  used to be `unit && qa-check`, so one broken unit suite meant the static gate
  never ran at all.

- **Integration pool**, `npm run test:integration` ->
  `scripts/run-integration-tests.js`: a fixed list of browser gates plus every
  Chromium-only `scripts/*.browser.test.js` (multi-engine Firefox/WebKit suites
  auto-route to `npm run test:cross-browser` via `partitionBrowserSuites()` in
  `scripts/integration-shards.js`; run `npm run test:integration` for the live
  suite count), each on its own port or an ephemeral
  one, in a worker pool. A suite on the fixed list that has gone missing is a
  hard failure, not a silent skip. CI runs the pool as 8 shards
  (`--shard=N/8`, planned in `scripts/integration-shards.js`); a local run
  with no shard runs everything. Every discovered Chromium-only integration
  suite must have a positive entry in `SUITE_SECONDS` in
  `scripts/integration-shards.js` — `scripts/integration-shards.test.js` (part
  of `npm test`, or standalone via `node scripts/integration-shards.test.js`)
  fails on any missing or stale key. `planShards()` balances all Chromium-only
  integration suites evenly across every shard with zero shard 1 pinning and
  weights `SERIAL_SUITES` by `POOL_WORKERS` so shards paying post-pool serial
  execution time receive proportionally less parallel work. To refresh weights
  after major test changes, extract per-suite durations from CI `integration`
  logs (`--- <file> (<secs>s) ---`), update `SUITE_SECONDS`, and verify balance
  locally with `node scripts/integration-shards.test.js`.
  - `scripts/minified-build.browser.test.js` (ephemeral port): the only suite
    that runs the minified bytes served from `dist/`. During builds
    (`scripts/deploy-site.js`), `scripts/prepare-publish.js` copies allow-listed
    assets into `dist/` and `scripts/minify-assets.js --root dist` minifies the
    shipped JS/CSS inside `dist/` only (see [AGENTS.md](AGENTS.md#3-maintenance-scripts--verification-pipeline) for
    the canonical minifier scope), never mutating the repo root, so every
    other suite exercises the readable source.
    This one copies the tree to a scratch directory, runs the real minifier
    there (`--root`), pins its contract (every owned file smaller and carrying
    the marker, `sw.js` and all static and generated HTML pages byte-identical, a second run a
    no-op), then serves the copy and drives it: home loads with zero page
    errors and no failed asset request, with a positive control that throws
    a page error and asserts the listener saw it, the shop renders one card
    per product, Add to Cart opens the drawer, global search returns results,
    a PDP thumbnail switches the main photo, and the language picker switches
    the nav to Spanish through the minified dictionaries. It ends by hashing
    the repository's own assets and pages against the values it read at the
    start, so a minifier that ever wrote into the working tree fails here
    before `git status` shows it.
  - `scripts/puppeteer_tests.js` (8082): multi-viewport nav, link integrity,
    cart drawer, reviews filter, quiz, order status, global search.
  - `scripts/extended_qa_test.js` (8083): wishlist state, cart money math,
    site-wide link crawl, shipped bug-fix regressions.
  - `scripts/a11y-check.js` (8084): axe-core WCAG 2.2 AA on every page,
    0 violations allowed.
  - `scripts/test-m2-ugc-strip.js` (8085), `scripts/security_stress_test.js`
    (8086, XSS payloads under the real site CSP with a positive control that
    proves the policy is enforced), `scripts/reveal-check.js` (8087).
  - `scripts/text-layout-narrow.browser.test.js` (320/375/430px) and
    `scripts/text-layout-wide.browser.test.js` (768/1024/1440px), backed by the
    shared full-sweep CLI runner `scripts/text-layout-check.js` (ephemeral port;
    21 pages x 6 viewports across 320-1440px — 17 `TOP_PAGES` plus 4 `productPages()`, 126 renders — also invoked directly by
    `.github/workflows/cms-publish.yml`), measuring the line boxes of every
    heading, button label, form label and accordion summary. Two gates: no
    string may be clipped by its own box (a hard zero, `.btn` is `nowrap` +
    `overflow: hidden`, so an over-long label is cut at both ends rather than
    wrapped), and orphaned last lines are held to a measured budget so they
    cannot creep back after the `text-wrap: pretty` fixes.
  - `scripts/orders-page.browser.test.js` (ephemeral port): `orders.html`,
    the passwordless order history, with every `/api/orders*` call answered
    by Puppeteer request interception. The form (JavaScript enables the
    button, a bad address is refused before any request, a good one is
    POSTed as `{email}`), the neutral confirmation (the DOM after a known and
    an unknown address is byte-identical), the `?token=` flow (token scrubbed
    from the address bar, one GET, every field painted, no address anywhere
    on the page, a `javascript:` tracking link never rendered), Reorder into
    the REAL cart with quantity and option, and the CMS switch off. Its
    Worker half is `scripts/worker-orders.test.js` in the unit pool:
    neutrality, both rate limits, token mint/verify/burn, cross-address
    isolation, the list shape, the ship-notice tracking merge and the webhook
    write, all through the real Worker entrypoint on the D1 emulator.
  - The other `*.browser.test.js` suites: the challenger/adversarial harnesses
    for the PDP sticky bar, ritual cross-sells, search interaction, variant
    pickers, the journal, and the M1-M4 milestone stress runs.

- **Smoke gate**, `npm run test:smoke` -> `scripts/smoke-test.js`: four
  stages in under three seconds, run on every CI push.

- **Cross-browser gate**, `npm run test:cross-browser` ->
  `scripts/run-cross-browser-tests.js`: runs `scripts/cross-browser-check.js`
  (Playwright across Chromium, Firefox, WebKit, Mobile Safari and Mobile Chrome,
  isolated serially) followed by all multi-engine `*.browser.test.js` suites
  (`challenger-m2-verification.browser.test.js` and
  `m4-adversarial-challenger.browser.test.js`).

- **CI**, `.github/workflows/test.yml`: runs the zero-install `doc-hygiene`
  gate on every push and PR, plus the `qa` and conditional browser gates
  (`integration` across 8 shards, `cross-browser`, and the `browser` rollup).
  See [AGENTS.md](AGENTS.md#what-ci-runs) for the full six-job breakdown,
  path filters, and workflow index.

## Coverage Goals

- Tier 1: >= 5 test cases per feature (Total >= 25)
- Tier 2: >= 5 boundary/corner test cases per feature (Total >= 25)
- Tier 3: Pairwise feature combination tests (Total >= 5)
- Tier 4: Realistic end-to-end shopping workflows (Total >= 5)

## What a passing suite has to mean

A test that cannot fail is worse than no test: it argues against fixing the bug
it should have caught. Three rules, each written after a real instance in this
repository:

- **Assert a count before asserting over a collection.** `[].every(...)` is
  true and `[].forEach(...)` asserts nothing, so a page that rendered none of
  the thing under test used to pass.
- **Never make an absent subject a pass.** `if (el) { ...assert... }` with no
  `else` turns a deleted element into a green run. Every such block now names
  the missing selector and fails.
- **Test against the shipped code, not a copy of it.** A suite that
  re-implements the engine it is testing, or requires it in a try/catch and
  skips when it is missing, reports only on itself.

# Translation Architecture Migration, test coverage

Appended. The "What a passing suite has to mean" section above is not
optional context for this feature: an earlier draft of this file deleted those
three rules, and the same commit shipped a suite that violated all three
(`challenger1` Test 2.3 printed two green ticks over an empty string, from
selectors that do not exist in this repository). They are the rules this
section is held to.

## What is asserted, and where

- **`scripts/translator.test.js`** (unit pool; run `node scripts/translator.test.js`
  for live suite and assertion counts). Requires the real
  `assets/js/translator.js` (which synchronously loads `assets/js/translator-engine.js`
  under Node), `assets/js/locales-data.js` and every
  `assets/js/locales/<code>.js`, not a re-implementation, against a mock
  DOM. Covers selector injection and its ARIA contract, the full keyboard
  flow, dictionary structure across the active locales (`en` and `es`), in-place translation of text nodes / `data-i18n` / `placeholder` /
  `aria-label` / `title`, glossary protection, `MutationObserver` handling,
  event dispatch, persistence and `?lang=`, browser-language detection and its
  precedence (`?lang=` > stored choice > `navigator.languages` > English),
  fallback on an invalid code, and the zero-network / zero-cookie invariants.
  Its Spanish assertions read the shipped dictionary rather than hard-coding
  the copy: they exist to prove the ENGINE put the dictionary value in the
  right node, and a retranslation must not redden a DOM suite. Each lookup is
  guarded, the key must exist, non-empty, and differ from the English, so
  an absent subject still fails. It also pins the language marking:
  `html[lang]` and `data-yl-lang` synchronize to `"es"` when Spanish is active
  (WCAG SC 3.1.1 H57), translated elements inherit `lang="es"` from
  `documentElement`, untranslated English elements and attributes receive
  `lang="en"` (SC 3.1.2 H58), and every mark is removed with `html[lang]`
  restored to `"en"` on the way back.

- **`scripts/translator-script-order.browser.test.js`** (integration pool; run
  `node scripts/translator-script-order.browser.test.js` for the live assertion
  count). Loads `/?lang=es` with `locales-data.js` held back 1800ms by
  Puppeteer request interception and asserts the nav turns Spanish and
  `html[lang]` synchronizes to `"es"`. Its first
  four assertions are harness controls, the request was seen, the nav has
  links to assert over, the dictionaries are still in flight at the sample
  point, and the nav is still English at that point, because an interception
  that silently stopped matching would make every later assertion pass for the
  wrong reason. A second scenario drives the late-`YL_LOCALES` recovery path
  directly. Reverting both halves of the fix fails assertions across both
  scenarios.

- **`scripts/translator-lazy-locales.browser.test.js`** (integration pool).
  `locales/en.js` (eager English runtime keys) and `translator.js` (the
  English-first shim) load on every page because English pages render `tpl.*`
  templates, while `locales-data.js`, `translator-engine.js`,
  `locales/en-index.js` (static HTML reverse-lookup keys), and non-English
  dictionaries (`locales/es.js`, value-array-encoded) are fetched on demand.
  Scenario 1 asserts that an English visit requests `en` alone (zero requests
  for `locales-data.js`, `translator-engine.js`, `en-index.js`, or `es.js`) and
  keeps `en` alone in `window.YL_LOCALES` so `tpl.*` templates render English
  copy rather than raw keys; Scenario 2 asserts that switching to Spanish
  fetches `locales-data.js`, `translator-engine.js`, `en-index`, and `es` on
  demand without re-fetching `en` (three total locale dictionary requests across
  the visit: `en` on load, plus `en-index` and `es` on switch), and a second
  switch to the same language re-fetches nothing; and Scenario 3 asserts that a
  BLOCKED dictionary fetch leaves the page English, `setLanguage` returning
  `"en"`, the badge not claiming ES, and nothing written to storage. That last
  one is the point of the suite: on-demand loading puts a network request
  between "the shopper clicked Español" and "the shop can render Español", which
  is exactly where the 2026-09-02 audit's "English page announcing itself as
  Spanish" defect could come back.

- **`scripts/challenger1-translation-adversarial.browser.test.js`**
  (integration pool; run
  `node scripts/challenger1-translation-adversarial.browser.test.js` for the
  live assertion count). Node-level stress assertions plus a browser half: 18
  rapid switches per page
  across three pages with a byte-identical English restoration check; brand
  and INCI preservation on two PDPs, compared by exact occurrence count
  against an asserted English baseline; and the cart drawer built _after_ the
  switch to Spanish, so the `MutationObserver` is genuinely under test.

- **`scripts/translation-privacy-flow.browser.test.js`**. Zero requests to any
  Google Translate origin, zero `googtrans` cookies, cross-page persistence,
  `?lang=` initialisation, and a real offline switch through the service
  worker.

- **`scripts/puppeteer_tests.js`** section 10. Selector injection, the ARIA
  contract including `aria-controls` and the language-carrying accessible
  name, click-to-open, switch to Spanish, and clean restoration.

- **`scripts/qa-check.js`** (run `node scripts/qa-check.js` for the live
  assertion count). For this feature:
  Cloudflare `_headers` CSP rules with the Google Translate origins gone, zero
  legacy Google Translate CSS, valid active dictionaries (`en` and `es`) with
  matching key sets, brand glossary validation (`assets/data/brand-glossary.json`),
  one `assets/js/locales/<code>.js` per active locale, a size ceiling
  on the on-demand `locales-data.js` core, `locales/en.js` and `translator.js`
  precached in `sw.js` while `locales-data.js`, `translator-engine.js`,
  `locales/en-index.js`, and `locales/es.js` deliberately are not, and the inverse SEO assertions: no page carries an `hreflang`
  alternate, `sitemap.xml` has zero `<xhtml:link>` and zero `?lang=`, and
  `robots.txt` carries `Disallow: /*?lang=`.

- **`scripts/a11y-check.js`**. axe-core WCAG 2.2 AA over every page in both
  themes, 0 violations allowed.

- **`scripts/i18n-new-strings.test.js`** (unit pool; run
  `node scripts/i18n-new-strings.test.js` for live assertion counts). Pins the
  discovery half of the translation pipeline, see below.

## The translation pipeline, and where the gate is meant to be red

`scripts/i18n-new-strings.js` (`npm run i18n:new`) is step 2 of six. It assumes
the site is already built; it never builds it.

    1. node scripts/build-site-data.js       build the site
    2. npm run i18n:new -- --write           discover, key, record the basis
    3. translate step                        fills es (by hand)
    4. node scripts/i18n-claims.test.js      claims-drift pins
    5. node scripts/build-site-data.js       the four-rule gate goes green
    6. commit

It drives `scripts/extract-i18n-strings.js --json` in a child process to learn
what the translator can actually reach, the lookup in `translator.js` is
exact equality on a node's trimmed text, so only a real browser knows what that
text is, and reports three sets against `assets/data/locales/en.json`:

- **NEW** reachable, not an English value in the dictionary. Keyed
  `auto.<camelSlug>.<6 hex of the sha1 digest>`: content-derived, so the same
  string keys the same way on every run and on every machine. The extractor
  assigns no keys at all, so there was no scheme to inherit.
- **CHANGED** English that no longer matches the digest in
  `assets/data/i18n-translation-basis.json`, copy edited after it was
  translated, i.e. stale Spanish translations. Uses `build-site-data.js`'s own
  `digestEnglish`, imported rather than reimplemented, so this tool and
  `validateDictionaryCoverage` rule 4 can never disagree.
- **ORPHANED** dictionary keys reachable nowhere: in the render, in the runtime
  manifest, or verbatim in a built page. On `npm run i18n:new -- --write`,
  `prunableOrphans()` and `applyWrite()` prune CMS-owned orphaned keys
  (`auto.*` and manual keys sourced from CMS-editable files) from `en.json`,
  `i18n-translation-basis.json`, and `es.json`; code-owned orphans remain
  report-only so a human can decide whether the copy is returning.

Strings that are reachable but not for translating, product names, INCI
ingredients, verbatim Etsy review text, prices, filled `tpl.*` templates, are
reported under `skipped` with a reason derived from committed data
(`products.json`, `site-reviews.json`, `brand-glossary.json`), never from a
hand-kept ignore list. Two kinds of genuinely new string are reported but NOT
written: one that only JavaScript renders and that `i18n-runtime-strings.json`
does not declare (it would fail gate rule 1 forever), and one carrying a
data-derived number like "Showing 20 of 20 goods" (a dead key the day the
number moves). Both want a human, a manifest entry, or a `tpl.*` template.

**Between steps 2 and 3 `npm run build-data` fails, and that is correct.** The
Spanish locale is deliberately left untouched: this step knows what needs
translating, not what the translation is, and a placeholder would satisfy rule
2 while shipping English-shaped Spanish. Rule 2's message names the new keys
and now says where they came from.

Proof run recorded 2026-09-04 (a temporary product added to
`assets/data/products.json`, built, measured, then reverted): the report gained
exactly two writable entries, the product's blurb and its PDP description,
while its name, its ingredient list, its `Enlarge photo of ...` aria-labels,
its price and its size were all skipped with reasons, and "Showing 21 of 21
goods" was deferred as volatile. `--write` appended exactly those keys to the
end of `en.json` and their digests to the end of the basis, with all 515
existing keys, values, digests and their order untouched. Editing one word of
a product blurb in both `products.json` and `en.json` put that key in CHANGED
with its previous digest, and the build refused with rule 4 naming the same
key.

Two things an unattended run has to know: the PDP countdown renders "1 Day, 08
Hours, 28 Mins", so one string differs between any two runs (it is always
deferred as runtime-only, so it never reaches a file), and the extractor serves
the tree on port 8087, the same port `reveal-check.js` uses, falling back
to an ephemeral one if it is busy. `--base <url>` skips its server entirely and
renders a copy somebody else is already serving.

> **Note on Step 3 (retired i18n-bot):** Since 2026-10-23, the site ships
> English and hand-translated Spanish only; `scripts/i18n-translate.js`, its
> test, and `.github/workflows/i18n-bot.yml` were deleted, and `i18n:new
> --write` now also prunes orphaned `auto.*` keys. The full record of the
> retired i18n-bot workflow is preserved in the
> [Historical Appendix](#historical-appendix-retired-i18n-bot-workflow-retired-2026-10-23)
> at the bottom of this file.

## The search-enrichment bot, and the two surfaces it writes to

`scripts/search-enrich.js` writes the search vocabulary the owner would not
think to write down. Nobody types "Bug Off B\*tch Natural Bug Spray"; they type
"that bug stuff". Nobody types "Digital Gift Card" in December; they type
"stocking stuffer". A fair share of everyone types "lavendar".

It never touches the catalog source files (`assets/data/products/*.json`,
`assets/data/catalog-config.json`) or the compiled `assets/data/products.json`
artifact. Catalog copy is the owner's and the CMS's; a bot editing it would put
a machine's wording in the middle of her copy and re-open the compliance review
on every run. The words live in `assets/data/search-enrichment.json`, which is
bot-owned, and `scripts/build-site-data.js` merges them into the search index
and nowhere else.

### The two surfaces

This is the whole design, and it is deliberately asymmetric.

|                                                | `keywords` (product side)                                                                                   | `querySynonyms` (query side)                                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Where it ends up                               | published in `assets/js/search-data.js`, readable by anyone                                                 | merged into the synonym table that rewrites what the shopper TYPED                              |
| Rendered anywhere?                             | yes, it ships with the product                                                                              | never                                                                                           |
| Word policy                                    | the FULL list: treatment verbs, symptoms, conditions, pesticide claims, unsubstantiated "natural"/"organic" | a SHORT list: cure, treat, treatment, prescription, medicine, medical, diagnose, "FDA approved" |
| Symptom words (eczema, insomnia, sore muscles) | refused                                                                                                     | **allowed, and wanted**                                                                         |

The reasoning: FDA reads intended use off "the label, the website and
advertising", and has cited a product NAME as evidence in warning letters, so a
published keyword is no safer than a name. A query synonym is different in kind
,  it only routes a shopper who types "psoriasis" to the Dry, Rough Skin products
instead of an empty page, and that is not a claim that anything treats
psoriasis. The interim legal finding backing the split: FDA has said nothing
about search terms for cosmetics, and the nearest case law treats invisible
query-side input as inert and visible output as where liability lives.

The policy is **data**, in `scripts/lib/search-enrichment-rules.js`: arrays with
a one-line rationale each (`PRODUCT_SIDE_BANNED` grouped into treatment /
condition / pesticide / substantiation words, `QUERY_SIDE_BANNED`,
`QUERY_SIDE_ALLOWED`, `COMPETITOR_BRANDS`, `PREFERRED_VOCABULARY`, `LIMITS`).
A legal brief on this exact line is in progress; applying it should be an edit to
a literal, never a patch to a filter. The same arrays generate the prompt
(`promptFragment()`) and drive the filter, so the instruction the model gets and
the gate that judges its answer cannot drift, the same reasoning as
`scripts/lib/i18n-claims-rules.js`.

### Build and policy reconciliation (`QUERY_SIDE_BLOCKED_BY_BUILD_ONLY`)

`QUERY_SIDE_BLOCKED_BY_BUILD_ONLY` is **computed** from `SEARCH_SYNONYM_BANNED`
in `scripts/build-site-data.js` so any disagreement between the build gate and
the enrichment policy surfaces automatically. The 2026-09-04 brief moved
`wound`, `infection`, and `psoriasis` into `MEDICAL_QUERY_TERMS`, so the build
and policy no longer disagree and `scripts/search-enrich.test.js` pins
`QUERY_SIDE_BLOCKED_BY_BUILD_ONLY` to `[]`.

### Regeneration, and why two runs make no diff

Each entry records a digest of the copy it was generated from, name, blurb,
description, ingredients, category, concerns, plus the policy version. A
product is re-enriched when it is new, when that copy changes, or when the
policy version moves. A price edit, a stock change or a new photo costs nothing.
Everything else is carried through verbatim, ids are serialised in alphabetical
order with a fixed field order, and a product deleted from `products.json` drops
out on the next run.

### The deterministic filters

There is no second model reviewing the first. Every failure mode that matters
here is lexical and enumerable, so a filter that names the word it refused beats
a reviewer that is right 99% of the time. Per item, in order: lowercase and
trim; at most 40 characters; only characters a search word should have; the
surface's banned list; competitor brands; not a duplicate of an owner keyword
(case-insensitively) or of a single token of the product's own name; not a
duplicate inside the batch. Then caps: 12 keywords and 6 synonym entries per
product. Every drop is reported as `{id, item, reason}` and goes on one issue.

### The build has the last word

Three checks, not one. Each candidate synonym is first run through BOTH of the
build's synonym gates, one entry at a time, `buildSearchSynonyms()` and
`assertQuerySideClean()`, the second being the merged-table gate moved into the
rules module so the two cannot diverge, so a word the policy missed becomes a
logged drop rather than a red deploy an hour later. Then the written file faces
a full `node scripts/build-site-data.js`. If that still refuses the file, the
entries it is refusing are found by binary search over product ids and shipped
without their synonyms (`narrowToAcceptable`): one word costs one entry's
synonyms, never the batch, and the run says so loudly because a word the build
refuses should already have been a screen drop. Only when the offender cannot be
isolated, when the failure does not look like a veto of the file, when more than
half the file would go, or when the build budget (16) runs out are the previous
bytes restored, the build re-run so the generated files match what is on disk,
and the run exited 2 having changed nothing, with the entries it did isolate
named. That guard is meant to be able to veto the bot, so the bot is written to
lose the argument.

### The recorded proof run

`--provider mock`, no key, no network, against the real 20-product catalogue at
`08c131e`, in a clean worktree. The mock is deliberately dirty: it emits
`"eczema"` as a keyword, `"cures itch"` as a synonym term, a 68-character string
and a duplicate of an owner keyword, so the drop paths are exercised rather than
asserted.

```
summary: products=20 generated=20 unchanged=0 removed=[] dropped=107
         modelUsed=mock-deterministic calls=1 fallbackWarning=null

drops, by reason:
   21x  duplicates a keyword the owner already wrote
   20x  contains "eczema", which is a symptom or condition; it belongs on the query side only
   20x  contains "cures", which asserts a medical outcome
   20x  contains "psoriasis", which is refused by build-site-data.js SEARCH_SYNONYM_BANNED ...
   20x  is 68 characters, over the 40-char cap
    3x  contains characters a search word should not have
    3x  is already a word in the product's own name
```

- `assets/data/products.json` sha256 identical before and after; the run touched
  exactly `search-enrichment.json`, `search-data.js` and `sw.js`.
- Owner's keywords still lead every list: bug-spray kept its 12 words in order
  and gained 5; sleep-salve kept its 9 and gained 4.
- No condition or treatment word reached the published surface; `synonyms.dry_skin`
  still gained `eczema`. That asymmetry, end to end, is the point.
- A previously-empty query now hits: `"secret santa"` returned **NONE** before
  and six products after.
- Second run: 0 calls, 0 generated, byte-identical file.
- Veto path against the real build: a hand-poisoned entry
  (`{key:"skin", terms:["treats wounds"]}`) was refused, the file restored
  byte-for-byte, the generated files rebuilt, and the summary carried the
  build's own sentence rather than its stack trace.

### What is NOT covered here

- **No live-model run.** There is no API key on the development machine, so
  every run recorded above is `--provider mock`. What a real model actually
  proposes, and therefore the true drop rate, is unmeasured. The filters are
  proved; the model's taste is not.
- **Downstream deploy coordination.** `.github/workflows/search-enrich.yml`
  holds no Cloudflare secrets or Wrangler deploy step; after pushing a
  non-dry-run enrichment commit to `main`, its `dispatch-deploy` job dispatches
  `.github/workflows/deploy.yml` via `gh workflow run deploy.yml --ref main -f storefront_only=true -f allow_same_sha=false -f notify_indexnow=false -f target_sha="$PUBLISHED_HEAD"`
  so `deploy.yml` handles the `main-publish` Cloudflare build and deploy.
  Regular post-QA pushes to `main` are deployed by
  `.github/workflows/deploy.yml` (which skips bot pushes from
  `cms-publish.yml` and `search-enrich.yml` so they do not double-deploy), and
  `dry_run: true` remains available to inspect the workflow artifact without
  pushing or deploying.
- **Search quality is not gated.** Nothing fails if the bot writes twelve words
  nobody would ever type. The gate is that it writes nothing dangerous.

## What is NOT covered, and why that matters

Naming the gaps is part of the contract; a coverage table with a tick in every
cell is how the last one went wrong.

- **~~Dictionary coverage itself is not gated.~~** Fixed: that assertion is
  now rule 1 of `validateDictionaryCoverage`, and rules 2-4 came with it. What
  remains uncovered is the number the audit actually cared about, the SHARE
  of a rendered page that ends up translated. The gate proves every dictionary
  entry is reachable; nothing proves the reachable text is mostly in the
  dictionary. `scripts/i18n-new-strings.js` measures the gap (338 new strings
  against 515 entries on 2026-09-04) but no suite fails on it.
- **The language selector's contrast is outside the a11y gate.** Its
  `backdrop-filter` makes axe report 7 nodes as `incomplete` for
  `color-contrast`, and the gate fails only on `violations`.
- **RTL is unexercised.** No shipped locale declares `dir: "rtl"`.
- **No cross-browser coverage of translation.** Every translation suite drives
  Puppeteer, i.e. Chromium only; `cross-browser-check.js` does not exercise
  the selector.
- **Worker/checkout strings are not translated and not tested as such.**

# The copy claims reviewer

`scripts/claims-review.js` reads the wording the owner just changed in the CMS
and, if any of it reads as a regulated claim, leaves her a note. It is the
second unattended bot in this repo and the only one that writes nothing at all:
no commit, no file, no edit to her copy, and no ability to fail a deploy.

The reason it exists is narrow and worth stating. The 1-2 September 2026
compliance review found that the shop's real exposure is not the catalogue --
that was audited once and the decisions are with the owner, it is the next
sentence she writes alone at eleven at night. "Brings the itch right down" is a
drug claim under the FD&C Act and no regex will ever see it.

## What it reads, and what it deliberately does not

Only the strings that were **added or edited** between two git refs of the six
CMS-written data files plus the journal:

    assets/data/products.json    name, blurb, description, ingredients, scent,
                                 usage guide, tags, keywords, bundle and deal
                                 copy, FAQ answers, filter labels
    assets/data/content.json     page copy, the announcement, notices, the
                                 automated-email intros
    assets/data/events.json      event names, types and notes
    assets/data/quiz.json        every question and answer
    assets/data/site-reviews.json  review text (its own category, see below)
                                 and the owner's replies
    assets/data/wholesale.json   wholesale headings, intro, terms, margin tiers,
                                 featured product case packs, form and support copy
    assets/data/journal/*.json   title, excerpt, body, tags

An unchanged blurb is never reviewed, on any run, ever. A reviewer that
re-reports the whole catalogue on every price edit is a reviewer she stops
reading, and the report becomes wallpaper. Identity for the diff is the
object's `id`, not its array index, so reordering the catalogue is zero changed
strings rather than twenty.

Everything a pattern matches is filtered again by `looksLikeCopy()`, which
keeps image paths, URLs, analytics ids, config placeholders and ISO dates out
of a report about wording.

## Two passes, and why the second one cannot be the only one

1. **The rule table**, `scripts/lib/copy-claims-rules.js`, deterministic,
   offline, free. It owns every hard term the compliance review named across
   three categories (drug/treatment, pesticide/FIFRA, unsubstantiated
   marketing). A hit is a **definite** finding. It does not depend on a model
   being reachable or paid for.
2. **One batched model call** through the shared `scripts/lib/llm.js` --
   the shared LLM client originally built alongside the retired i18n bot, one
   `/chat/completions` with JSON-schema
   structured output, retries, the pinned-to-alias fallback and the per-run
   call cap. It is handed the rule table (so it does not re-report pass 1), the
   brand voice, and the standing instruction that puffery, "Miracle", "the
   one y'all keep re-ordering", is not a claim. Its findings are **likely**
   or **possible**, never definite.

If the second pass fails, is skipped, or has no key, the run still reports the
deterministic findings and says in the report that the second read-through did
not happen. That is the whole point of doing it in that order.

Findings are merged and deduplicated: a model finding is dropped when the rule
table already reported a term for the same string and category and that term
appears inside the model's quote. A model finding whose quote is not literally
present in the string, or whose id was never sent, is dropped, a
schema-conformant hallucination is the realistic failure mode, not a 500.

## The pending decisions, which are never findings

The wording the review already put in front of the owner, "Y'all Heal Now
Miracle Frankincense Salve", "Hush Y'all Magnesium Arnica Sleep Salve",
"Backroad Recovery Epsom Salt Soak", and the bug spray's name and blurb, is
masked out of the scan and listed separately as "already on your list". The
phrases are read from the live `assets/data/products.json` at run time, so the
day she renames a product the entry disappears without anybody editing code.
A claim in the sentence _around_ a pending name is still reported: a brand name
is a name, not a licence, which is the same rule
`scripts/lib/i18n-claims-rules.js` applies to protected terms.

A republished customer review that makes a claim is its own category
(compliance review section 4b): the wording is the customer's, but the claim is
the shop's, and the fix is different, leave it on Etsy, or move it off the
product page.

## The rule table's shape, and updating it from a research brief

`CLAIM_TABLE` is data, not code: a list of categories, each with an id, a
label, a citation tag matching the review's own section numbers (`S1`, `S3`,
`S4`, `S4B`), a default severity and a list of `{term, reason}` entries. A
later brief changes the word lists **without touching code** by supplying a
JSON overlay, named by `COPY_CLAIMS_TABLE` or passed to `loadTable()`:

    {
      "categories": {
        "drug":      { "add": [{ "term": "detox", "reason": "..." }],
                       "remove": ["pain"] },
        "marketing": { "add": ["clean"] }
      },
      "rewordings": [{ "when": ["detox"], "try": ["a long soak, nothing more"] }]
    }

`add` appends, `remove` filters, a bare string inherits the category's default
reason, and an unknown category id is an **error** rather than a silent no-op,
because a typo in a research brief must not quietly disable a rule. The suite
asserts that every term in the table, including one an overlay adds, has a
rewording to offer, so a finding is never a complaint without a suggestion.

## How the owner actually hears about it

She will not open a GitHub issue, so a run with findings emails her. The
provider is Resend, the one the site already uses in `workers/routes/contact.js`
(mounted at `/api/contact` and `/api/review` on `workers/checkout.js`):
one POST to `https://api.resend.com/emails` with the key in an `Authorization`
header, never a URL. The recipient is read from `content.json` `contact.email`
at run time, never hard-coded, so changing it in the CMS changes it here.

- One email per run, never per finding.
- **Findings only.** A run whose only output is the standing pending-decisions
  list emails nothing: "still those same four names" every time she edits a
  price is an email she filters.
- Rendering and the send/skip decision are unit-tested offline; the network
  call is a separate CLI mode (`--send-email`) so the workflow can hold
  `RESEND_API_KEY` on one step and nowhere else.
- A missing secret is a **visible skip**, written to the run summary, not a
  silent one; a Resend failure is logged and the run stays green. The issue
  carries the same text either way.

## Environment

| Name                 | Kind     | Default                                | What it does                                                                                                                                                       |
| -------------------- | -------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `LLM_PROVIDER`       | env      | `vertex` (in workflow)                 | Active second-pass provider in `.github/workflows/claims-review.yml` (`vertex` primary; set `gemini` to fall back to `GEMINI_API_KEY`).                            |
| `LLM_THINKING`       | env      | `medium` (in workflow)                 | Gemini 3.x thinking level in `.github/workflows/claims-review.yml` (`none \| minimal \| low \| medium \| high`).                                                   |
| `VERTEX_API_KEY`     | secret   | none                                   | Primary second-pass secret for `LLM_PROVIDER: vertex`. Absent (with no fallback), the run is deterministic-only and says so.                                       |
| `GEMINI_API_KEY`     | secret   | none                                   | Fallback second-pass secret when `LLM_PROVIDER=gemini`. Absent, the run is deterministic-only and says so.                                                         |
| `CLAIMS_MODELS`      | env/var  | `gemini-3.8-flash,gemini-flash-latest` | Pinned id first, rolling alias last. Re-pinning is this one line.                                                                                                  |
| `CLAIMS_MAX_CALLS`   | env      | `6`                                    | One call plus the shared client's retries.                                                                                                                         |
| `COPY_CLAIMS_TABLE`  | env      | none                                   | Path to a JSON overlay for the word lists.                                                                                                                         |
| `RESEND_API_KEY`     | secret   | none                                   | **New.** Sends the note. Absent, the email is skipped with a notice.                                                                                               |
| `FROM_EMAIL`         | variable | none                                   | **New.** A sender address VERIFIED in the Resend account. An unverified sender is rejected outright, which is why this is a repository variable and not a literal. |
| `OWNER_GITHUB_LOGIN` | variable | none                                   | **New, optional.** When set, the issue body @-mentions it so GitHub emails her too. When unset, no mention is rendered.                                            |

`RESEND_API_KEY` and `FROM_EMAIL` are the two settings a maintainer has to add
for the email half to work at all. Until they are added the workflow is fully
functional and simply says, in the run summary, that the note was not emailed.

## Running it locally

    # against the last commit, no key needed, deterministic pass only
    node scripts/claims-review.js --dry-run

    # the full two-pass run offline, with the mock provider
    node scripts/claims-review.js --provider mock

    # a specific range, JSON and Markdown to disk
    node scripts/claims-review.js --base <ref> --head <ref> \
      --json /tmp/review.json --markdown /tmp/review.md

    # a synthetic head from a directory (how the proof run works, it never
    # writes to the repo)
    node scripts/claims-review.js --provider mock --base-dir . --head-dir /tmp/head

    # render the email offline and inspect it; sends nothing
    node scripts/claims-review.js --provider mock --email-preview /tmp/mail.json

Exit code is 0 whether or not there are findings. Exit 2 is a real error only:
a bad flag, an unreadable ref, malformed JSON in a data file.

## The recorded proof run (2026-09-04, `--provider mock`, no key)

A synthetic head was built in a temp directory from the live catalogue: one
added product whose blurb reads "Brings the itch right down and keeps bites
away, all natural and safe for the whole family", and one existing blurb
(`hand-scrub`) edited harmlessly. Every other data file was copied byte for
byte. The repo was not modified.

- **6 changed strings in 1 file.** The other four data files and both journal
  entries were byte-identical and cost one read each and produced nothing. The
  beard salve's live "calms the itch underneath", the marginal case the
  review names, was not reviewed, because it did not change.
- **3 deterministic findings**, all definite: `all natural` (S3), `bites` (S4),
  `safe` (S3).
- **1 second-pass finding**, at `likely`: "brings the itch right down", the
  implied drug claim the word list cannot express. The mock's second finding
  ("keeps bites away") was **dropped by the merge** because the rule table had
  already reported `bites` on the same sentence and category.
- **5 known-pending entries**, resolved from the live catalogue, all with
  `touchedThisChange: false`, the three product names, the bug spray's name
  and its blurb appear under "already on your list" and **not** under findings.
- The email envelope rendered with `send: true`, subject "A note about your
  wording on Porch Night Salve", recipient `y.allternative.living@gmail.com`
  read from `content.json`. Nothing was sent: no key on the machine.
- `--dry-run` on the same head returned the 3 deterministic findings and 0
  model findings, with the report stating the second read-through did not run.

`npm test` (51 suites), `npm run lint` and `npm run format:check` were verified
green in a clean worktree at HEAD with these files added.

## What this one does NOT do

- **It never edits her copy, and it never blocks a deploy.** Deploys do not
  wait on this workflow and the workflow never pushes. In
  `.github/workflows/claims-review.yml`, exit codes `0` and `1` are normal
  review outcomes, while any other unexpected exit code or a missing
  `$SUMMARY_JSON` fails the step non-zero so real CLI or runtime errors surface
  instead of silently reporting zero findings.
- **It does not re-audit the catalogue.** Only what changed. The standing
  compliance review is a document, not a bot, and the pending decisions are
  hers.
- **It does not check Etsy.** The review's findings about the Etsy titles
  ("Muscle Relief", "muscle soak") are outside this repo entirely.
- **It does not read printed labels, the safety file or the reaction log.**
  Those are MoCRA duties on the owner, section 2 of the review.
- **The second pass is unverified against a real model.** Every model branch
  in the suite is driven through an injected client, and the proof run used the
  mock provider; nobody has yet watched `gemini-3.8-flash` answer this prompt
  with a real key. What IS proved is that the run survives whatever it says.

# The 2026-09-04 research brief, as rules

The brief ("Search, keywords and claims: where the line actually is") is a
document. This section is the part of it that became code, what it cost, and the
two places the implementation deliberately differs from the brief's own wording.

## Translation gate: claims rules (active `en`/`es`; historical 2026-09-04 five-locale record)

> **Active scope (since 2026-10-23):** Only two locales ship (`en` and `es`), so
> only the Spanish (`es`) rules below run against shipped dictionaries today.
> The `de`, `fr`, `ja`, and `zh` columns in the 2026-09-04 brief record below are
> historical context from before those four locales were removed.

`scripts/lib/i18n-claims-rules.js`, gated by `scripts/i18n-claims.test.js`
(run `node scripts/i18n-claims.test.js` to verify source-parity triggers,
`CLAIM_NOT_INSIDE` exclusions, prompt-fragment generation, and shipped-locale
claims gates). The source-parity design
is unchanged: a banned word is an offence unless the key's own English contains
one of its licensed triggers, protected brand terms are stripped from the English
first, and a term with no trigger list can never be licensed by anything.

| Group              | Added                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Licensed by                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Condition names    | es eccema, psoriasis, dermatitis, rosácea/rosacea, acné, insomnio, ansiedad, migraña, artritis, infección, inflamación, dolor · de Ekzem, Schuppenflechte, Psoriasis, Dermatitis, Rosazea/Rosacea, Akne, Schlaflosigkeit, Angst, Migräne, Arthritis, Infektion, Entzündung, Schmerz · fr eczéma, psoriasis, dermatite, rosacée, acné, insomnie, anxiété, migraine, arthrite, infection, inflammation, douleur · ja 湿疹, 乾癬, 皮膚炎, 酒さ, ニキビ, 不眠, 不安, 片頭痛, 関節炎, 感染, 炎症, 痛み · zh 湿疹, 银屑病, 牛皮癣, 皮炎, 玫瑰痤疮, 痤疮, 失眠, 焦虑, 偏头痛, 关节炎, 感染, 炎症, 疼痛 | **nothing**                                                         |
| Injury             | es herida · de Wunde · fr plaie · ja 傷 · zh 伤口                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `BROKEN_SKIN`, see below                                          |
| Regulated register | es cura, alivia · fr soigner · ja 効く, 治す (de heilend/lindert/Heilmittel and zh 治疗/疗效 were already there)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | an English treatment verb, which the copy table bans in English too |
| EU/UK              | es hipoalergénic, dermatológicamente, paraben, alérgen, clean · de hypoallergen, dermatologisch, Paraben, Allergen, clean · fr hypoallergén, dermatologiquement, parabèn, paraben, allergèn, clean · ja 低アレルギー, ノンアレルギー, 皮膚科テスト, 皮膚科医テスト, パラベン, アレルゲン, クリーン, clean · zh 低敏, 皮肤科测试, 对羟基苯甲酸酯, 尼泊金, 过敏原, clean                                                                                                                                                                                                                          | **nothing**                                                         |

Kräuterheilmittel and 安心 are re-pinned in both directions, because a table
that grows is a table that can lose an old rule by accident.

### Two deviations from the brief, both deliberate

**1. The injury family is licensed by an English broken-skin caution.** The
brief says condition words are licensed by nothing. Three shipped strings say
otherwise: `pdp.externalUseOnly` reads "keep away from eyes and **broken skin**"
in English and is already rendered "à l'écart des yeux et **des plaies**" in
French and "目や**傷**のある部分を避け" in Japanese. A caution telling you NOT to
use the product somewhere is the opposite of an intended-use claim, so
herida/Wunde/plaie/傷/伤口 carry a `BROKEN_SKIN` trigger list rather than an
empty one. The word is still an offence in every string whose English warns
about nothing, and there is a pin for that. `cut` is deliberately absent from
the trigger list: "cut with shea butter" must not license a wound word.

**2. es `cura` is licensed by an English treatment verb, not by nothing.**
`footer.disclaimer` says "diagnose, treat, **cure**, or prevent" in English and
"diagnosticar, tratar, **curar**" in Spanish, the disclaimer denies the claims
it names, which is the whole point of it. Source parity handles it: the Spanish
is licensed because the English says "cure". No dictionary was edited.

### Shipped translations that a new rule touches

Three, all reported rather than silently accommodated, and none edited:

| Key                   | Locale | String                                        | What was done                                      |
| --------------------- | ------ | --------------------------------------------- | -------------------------------------------------- |
| `pdp.externalUseOnly` | fr     | "Tenir à l'écart des yeux et des **plaies**"  | `BROKEN_SKIN` trigger (English says "broken skin") |
| `pdp.externalUseOnly` | ja     | "目や**傷**のある部分を避け"                  | same                                               |
| `footer.disclaimer`   | es     | "diagnosticar, tratar, **curar** ni prevenir" | `TREATS` trigger (English says "cure")             |

`pdp.notMedicine` (es curar, ja 治療/治癒, zh 治疗/治愈) was already exempt by key
and is untouched.

### CLAIM_NOT_INSIDE, and why substring matching needed it

Substrings are what let "Heilmittel" catch "Kräuterheilmittel". They are also
what makes German "wunderbar" contain _Wunde_, Spanish "manicura" contain
_cura_, Japanese "傷めない" contain _傷_, and English "cleanser" contain _clean_.
A gate that fails on "wunderbar" is a gate somebody switches off, so each banned
term may name the innocent longer words it hides inside, and those are stripped
before that one term is looked for, the same move `stripProtectedTerms()`
already makes on the English. The list is short and provably innocent:
**"Wundermittel" is not on it**, and a pin asserts it still trips.

### The hedge rule is a prompt rule, and says so

"Never render a hedge as a promise" cannot be gated. There is no string to
search for when "helps your skin feel softer" comes back as "makes your skin
softer", the failure is a word that is _missing_. It is appended to the prompt
fragment the rules module already generates from the same arrays the gate reads,
it tells the model to leave a sentence weaker rather than stronger where the
language has no natural hedge, and it prints `NOT MACHINE-CHECKED` in the prompt
itself so nobody downstream mistakes it for a gate. A pin asserts every locale's
prompt carries it.

## Claims reviewer: four new categories

`scripts/lib/copy-claims-rules.js`, pinned by `scripts/claims-review.test.js`
(run `node scripts/claims-review.test.js` to verify category patterns,
collocation positives/negatives, JSON overlay validation, republished-review
scanning, and the 0-hit live-catalogue canary). A term may now carry a `pattern`, a regular
expression, with `term` kept as the label a finding quotes, because three of
these rules are about a shape rather than a word. Patterns run before plain
terms so the better-explained finding wins the span; an unparseable pattern
throws, for the same reason an unknown category id already does. The JSON
overlay can add patterns, so the next brief needs no code.

| Category               | Flags                                                                          | Does NOT flag                                                       |
| ---------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `monograph` [R7]       | "Temporarily protects minor cuts, scrapes and burns."                          | "Protects your hands from a long day in the garden."                |
| `ingredient` [R7]      | "Contains calendula, known for soothing irritated skin."                       | "Made with lavender, because we like how it smells."                |
| `collocation` [R7]     | "Soothes inflamed, irritated and itching skin." / "Calms the itch underneath." | "A soothing scent." / "A soothing soak, a calm evening."            |
| `agency` [R3]          | "MoCRA-compliant." / "FDA-registered."                                         |, (no safe rewording exists; the sentence goes)                    |
| `marketing`, new terms | "Clean beauty, clean ingredients."                                             | "Apply with clean, dry fingers." / "gets your hands actually clean" |
| `drug`, new terms      | "Anti-microbial and anti-bacterial."                                           |, |

The `collocation` negatives are the load-bearing pins. "Soothing" is on every
indie safe-word list, Lush's copy is built out of it, and the shop's own
approved rewrites use it; a reviewer that flags "soothing scent" is a reviewer
she stops reading. It fires only when the word is pointed at a symptom or an
inflamed body part, which is precisely what FDA quoted at Om Botanical.

**The live-catalogue canary.** `scripts/claims-review.test.js` asserts `0` live
hits across `assets/data/products.json` after the beard salve anti-itch claim
was remediated. If that count moves above `0`, either the catalogue introduced a
new claim or a pattern got greedy.

**Republished reviews go through the same table**, as they already did --
§ 255.2(a) converts a review into the shop's own claim, and now reach the new
categories, with the rule that actually fired kept alongside the S4B testimonial
label. Two live reviews would report if they were edited: "No bites!!"
(`bites`, pesticide) and "This is all natural" (`all natural`, marketing).

**The second pass's category enum is generated from the table.** It used to be
hard-coded, so a category a brief added could be flagged deterministically and
then rejected by the schema on the model pass, half-wired in a way nobody
would notice until a report was quietly missing something.

## llms.txt: the puffery argument, narrowed

The AI-guidance note vouched for "miracle" **and** "heal" as brand voice.
655/2013 Annex criterion 3(5) and US puffery doctrine both hold for "Miracle" --
nothing about it is falsifiable. Neither holds for "Heal", which is a literal
assertion naming a § 321(g)(1)(B) concept, in a name that travels without its
context through the page title, the URL and every listing. The note now covers
"miracle" only and asserts nothing about "heal" in either direction; the rename
is the owner's pending decision and no product name or line of her copy was
touched. `llms-full.txt` gained "or any other listing name" so nothing else
inherits the defence.

## What this round does NOT do

- **No dictionary, product name, blurb or review was edited.** Three shipped
  translations trip a new rule and all three are reported above, not fixed.
- **Nothing pins the llms.txt sentence.** `grep playful` found only the two
  build strings and the two generated files. Adding a pin would mean editing
  `scripts/build-site-data.test.js` or `qa-check.js` while another agent is
  working in that file; the gap is named here instead. A future pin belongs in
  `build-site-data.test.js` and should assert "miracle" is present and "heal" is
  absent from the guidance paragraph.
- **The condition lists are the brief's, not an exhaustive medical vocabulary.**
  es "antiinflamatorio", fr "anti-inflammatoire" and zh 抗炎 are not in the
  translation table; the English side of that family is, in the copy table.
- **Nothing here touches surfaces 3 and 4.** `querySynonyms`,
  `SEARCH_SYNONYM_BANNED` and the `medicalQueryTerms` router the brief proposes
  are the search bot's half of the work and are not in these files.
- **Still no API key on this machine.** Every prompt change above is unmeasured
  against a real model; what is proved is that the gate is green on the shipped
  data and that the prompt is generated from the same arrays the gate reads.

## The medical-query router (surface 4)

A shopper types "psoriasis" into a shop that sells body butter. Until 2026-09-04
she got nothing back, and "wound salve" got the salves on the incidental fact
that "salve" is a word in their names. The legal brief of that date, section
7(c), picks a third behaviour over both: **recognise the word, match on nothing,
and answer inline with a fixed note.**

**The four surfaces, after the brief.** The two the enrichment bot writes are
unchanged in shape; the third is new and belongs to nobody's model.

| Surface                | What it is                                                  | Rule                                                                                                                                                                              |
| ---------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Prose               | names, blurbs, filter and category labels, URLs, alt text   | cosmetic vocabulary only                                                                                                                                                          |
| 2. `keywords`          | published with the product in `assets/js/search-data.js`    | identical to prose, no softening, FDA has quoted a `Tags:` list as a claim, and C-657/11 holds invisibility "irrelevant"                                                         |
| 3. `querySynonyms`     | rewrites what the shopper typed; rendered nowhere           | **lay** symptom and sensory words allowed ("itchy skin", "dry patches", "sore feet", "can't sleep"), but no named disease, no treatment verb and, since 2026-09-04, no pest word |
| 4. `medicalQueryTerms` | 40 named diseases, treatment verbs and pest/pesticide words | maps to **no product**; drives the note; never rendered as a list                                                                                                                 |

**The two lists may not overlap, and three things enforce it.**
`scripts/build-site-data.js` refuses to emit a synonym table whose key or term
contains a `medicalQueryTerms` word, on the _merged_ table, so it covers
`content.json`'s `extraSynonyms` and the enrichment bot as well as the defaults,
matching by whole word through the rules module's own `containsPhrase()` so
"joint pain" is caught by "pain" and "manicure" is not caught by "cure".
`scripts/qa-check.js` makes the same assertion against the
`assets/js/search-data.js` **on disk**, because a build guard proves nothing
about a file that was hand-edited or restored from a branch, and also pins that
the shipped router list is the full 40. `scripts/global-search.test.js` pins
`assets/js/shop-search-engine.js`'s own `SYNONYM_GROUPS`/`CATEGORY_TERMS` against the same list, parsed
rather than grepped, that table's `CATEGORY_TERMS` half maps a typed phrase
straight onto product ids, so `eczema: ["shea-butter", ...]` was the sharper
half of the problem and is gone.

**The TODO closed the other way.** `search-enrichment-rules.js` used to carry a
`TODO(legal-brief)` proposing that "wound", "infection" and "psoriasis" be
released onto the query side so the policy would match `SEARCH_SYNONYM_BANNED`.
Section 7(b) says the opposite: the eleven-word ban list stays **exactly** as it
is, and those three move to surface 4 instead, with "eczema" and "insomnia",
which the old policy allowed on the query side while the build refused
"psoriasis", an asymmetry with no principle behind it.
`QUERY_SIDE_BLOCKED_BY_BUILD_ONLY` is still computed rather than typed and is
now empty; the test asserts emptiness, so a word added to the build's list and
to no list in the rules module still surfaces as a red test rather than as a bot
refusing something it cannot explain.

**Why surface 4 is exempt from the ban list.** The gate exists to stop a word
being wired to a product. Nothing on this list is wired to a product: its output
is a note that denies intended use, which is evidence _for_ the seller under 21
CFR 201.128, not against.

**The constraint that makes it lawful, and where it is enforced.** Section
7(c)(5) is the strongest sentence in the brief: the list must never be rendered
as a browsable list, a chip row, a "popular searches" module, a suggestion
dropdown, a sitemap entry or a static page. Presenting conditions is MHRA
Appendix 9's _"lists of adverse medical conditions which take a consumer to a
page displaying a product"_; recognising them is not. Four things enforce it:

- the list is emitted from `scripts/lib/search-enrichment-rules.js`, never from
  `content.json`, so the CMS cannot grow it;
- it ships as a flat array of strings with no product ids, concern ids or URLs
  attached, so it cannot become a disease-to-product mapping in a shipped file;
- `scripts/search-enrich.test.js` asserts no word in it appears in the popular
  chips or anywhere in `sitemap.xml`;
- `scripts/medical-query-router.browser.test.js` asserts no word in it appears
  in the rendered page text, in a chip, or in the modal's suggestion UI , 
  against a documented allowlist of the words the shop's own copy already says
  ("heal" from the `Y'all Heal Now` product name; diagnose/treat/cure/medicine
  from the footer disclaimer and the note itself).

**What the client does.** Lazy-loaded `assets/js/medical-query-router.js` (loaded
on demand via the `MEDICAL-QUERY ROUTER` loader stub in `assets/js/main.js`).
`medicalQueryRoute()` tokenises the query the way both engines do (lower case,
non-alphanumerics become gaps, so "anti-inflammatory" and "anti inflammatory"
are the same two tokens), matches whole words and phrases, and returns the terms
found, the query with **only those tokens removed**, and the shelf to link to.

**It is called by the ENGINES, not by the two UI call sites.** It ran in
`render()` and in the modal's `triggerSearch()` until 2026-09-05, which left
`searchGlobal()` and `matchesQuery()` matching a disease word for anyone who
called them directly. Nothing a shopper could reach did that, but "nothing
reaches it" is a claim about today's call sites, and surface 4's promise is that
a `medicalQueryTerms` word maps to no product, which is a property of the engine
or it is not a property at all. Now:

- `expandQuery()` (shop grid) routes first and returns `medical` and
  `medicalOnly` on the query context; `matchesQuery()` refuses every product
  when `medicalOnly` is set, which is where the "an empty query means match
  everything" guard now lives.
- `searchGlobal()` (modal, and every direct caller) strips before it touches the
  index and reports what it stripped on the result envelope as `medical`. An
  empty `query` with a non-null `medical` is the she-typed-only-medical-words
  case.
- Both UI call sites **read** that result rather than deriving it a second time
  from the same list.
- The engine-level pins are `scripts/semantic-search.test.js` §8b, five checks
  across both engines, and both sliced-engine harnesses inject
  `mainJs.medicalQueryRoute` so they exercise the shipped router rather than a
  copy of it.

- The note is created in JS and inserted before the results container, so it is
  in normal flow above the results at full width. FTC's HPCG calls hyperlinked
  disclosures avoidable and 16 CFR 465.1(c)(4) says a disclosure the reader must
  click or hover to see is not clear and conspicuous, so the browser suite walks
  every ancestor of the note asserting none of them is hidden, aria-hidden,
  `display:none`, `visibility:hidden`, `opacity:0`, a closed `<details>` or a
  closed `<dialog>`, and that it has real height above the grid.
- **The `medicalOnly` guard is load-bearing.** An empty query means "match
  everything" to both engines, so without it a shopper who typed one disease
  word would have been shown the entire catalogue. With it she is shown none of
  it, and not the "No Apothecary Items Found" panel either, that panel answers
  a search that failed, and this search was answered.
- **Nothing echoes the query.** The count line stops quoting the shopper's words
  back the moment a medical word is recognised, and both zero-result panels
  (which name the query in a heading) are replaced by the note. A rendered
  label is exactly what FDA and the CJEU cite.
- The shelf link uses the shop's own concern ids, `?concern=dry-skin`,
  `sleep-relaxation`, `sore-muscles`, `outdoor-defense`, so neither the link
  text ("start here", always) nor the URL can carry a condition name. A word on
  the list that matches no shelf still gets the note and lands on the shop's
  concern row, so an addition to the list can never silently lose its note.
- A runtime `<meta name="robots" content="noindex">` goes in while a medical
  query is on screen and comes out when it is not. Two callers can ask for it
  independently, so it leaves only when neither wants it.
- `.yl-grid-answered` turns off the `:empty` loading skeleton for the one case
  where an empty grid is the answer rather than a promise.

**Measured, on the shipped build (2026-09-04):**

| Query                 | Note                       | Products                      | Same as                        |
| --------------------- | -------------------------- | ----------------------------- | ------------------------------ |
| `psoriasis`           | yes, dry-skin shelf        | 0 tiles, no empty-state panel |, |
| `wound salve`         | yes                        | 4                             | identical list to `salve`      |
| `cure for itchy skin` | yes                        | 11                            | identical list to `itchy skin` |
| `itchy skin`          | **no**                     | 11                            |, |
| `salve`               | **no**                     | 4                             |, |
| `mosquito bites`      | yes, outdoor-defense shelf | 0 tiles, no empty-state panel |, |
| `mosquito`            | yes, outdoor-defense shelf | 0 tiles                       |, |
| `tick`                | yes, outdoor-defense shelf | 0 tiles                       |, |
| `bug spray`           | **no**                     | 4                             |, |

Every row above was re-measured after the router moved into the engines on
2026-09-05 and is identical before and after, which is the whole acceptance
criterion for that change.

`scripts/medical-query-router.browser.test.js` (run
`node scripts/medical-query-router.browser.test.js`) pins the live routing
matrix, shelf invitations, and rendered-word allowlist, while
`scripts/search-enrich.test.js` (run `node scripts/search-enrich.test.js`) pins
the enrichment filters, build-gate parity, and empty
`QUERY_SIDE_BLOCKED_BY_BUILD_ONLY`. `scripts/text-layout-check.js`
(`scripts/text-layout-narrow.browser.test.js` and
`scripts/text-layout-wide.browser.test.js`) is green with the note rendering,
and the note was measured at 320/375/768px: no horizontal overflow, no clipping.

### What this does NOT do

- **The note is localized under `es` (previously English-only).** The lede is
  keyed as `search.medicalNoteLede` via `data-i18n="search.medicalNoteLede"` in
  lazy-loaded `assets/js/medical-query-router.js`, declared in
  `assets/data/i18n-runtime-strings.json` (with every routed variant in
  `verify`), and translated in `assets/data/locales/en.json` and
  `assets/data/locales/es.json` (compiled to `assets/js/locales/es.js`)
  alongside the shelf invitation keys and `search.medicalStartHere`, so the full
  note renders in Spanish under `es`.
- **Nothing gates the note's WORDING against the brief.** The runtime manifest
  proves the string still exists in `assets/js/medical-query-router.js`; no test
  proves it still says what a lawyer approved.
- **Two inflections are deliberately NOT routed: "insomniac" and "anxious".**
  Both still sit in the shop grid's `SYNONYM_GROUPS` and still find the sleep
  goods. The 7(g) matrix routes "insomnia" and "anxiety", not their inflected
  forms, and widening surface 4 past the words a brief actually names is a
  decision for a brief rather than for a cleanup commit. It is a one-line change
  to `MEDICAL_QUERY_TERMS` if somebody decides otherwise.
- **The bug spray's own copy still names the pest.** "Tell the mosquitoes to
  buzz off, naturally" is the blurb; `mosquito repellent`, `ticks` and `bites`
  are in its `keywords`, and a republished Etsy review says "No bites!!". Those
  are surfaces 1 and 2, the owner's file, which `search-enrichment-rules.js`
  says in its header it never filters, and brief 7(e) already has the reviews
  as an open decision for her. The browser suite's rendered-word allowlist names
  each with that reason rather than going red on her listing. The router stops
  the _site_ wiring the word to a jar; it cannot edit her listing, and it should
  not pretend to.
- **"treat yourself" no longer finds the gift cards.** It was a term in the
  `gift_cards` synonym group and left with the other statutory verbs on
  2026-09-04. It had already stopped working when the router shipped, "treat"
  is stripped and "yourself" finds nothing, so this removed a mapping nothing
  could reach rather than a working query, but a shopper who types it gets a
  medical note and no products, which is a bad answer to a gift question. The
  fix is lay gift vocabulary in that group, not a re-exemption for the verb.
- **The `cure for itchy skin` invariant is pinned on the grid, not the modal.**
  The router removes only the medical tokens, so the query reaches the index as
  "for itchy skin". The shop grid has "for" in its `STOPWORDS` and returns a
  byte-identical list; `searchGlobal()` keeps it, and the leftover connective
  moves two mid-list products past each other. Same set, different order. This
  predates the router move, the modal passed exactly this string in before , 
  and the engine pin asserts the set while the browser suite asserts the list.

---

# Historical Appendix: Retired i18n-bot Workflow (Retired 2026-10-23)

> **Historical record only — not active pipeline behavior.** On 2026-10-23,
> the site moved to English and hand-translated Spanish only.
> `scripts/i18n-translate.js`, its test, and `.github/workflows/i18n-bot.yml`
> were deleted, and `i18n:new --write` now also prunes orphaned `auto.*` keys
> (the one job of the bot's that a hand workflow still needs). Everything in
> this appendix documents the retired bot and is kept as a historical record of
> how it worked; it is in git history.

## Step 3 (retired): the translation step, and the bot that ran the whole thing

`scripts/i18n-translate.js` (`npm run i18n:translate`) filled es/de/fr/ja/zh and
wrote all seven files, `en.json`, the five locales and
`i18n-translation-basis.json`. Note where the English write happened: HERE, not
in step 2. `i18n:new --write` still exists and still works, but it appends
English keys the other locales cannot satisfy yet, which is why the build is red
between the two steps. Letting the translator write `en.json` meant a key
reached the dictionary only when its translations were in hand.

    node scripts/build-site-data.js                     build the site
    npm run i18n:new, --json /tmp/report.json         discover + key, writes nothing
    npm run i18n:translate, --report /tmp/report.json fill five locales, write seven files
    node scripts/build-site-data.js                     the gate goes green
    npm test
    commit

**Atomicity was the rule everything else served.** A key was written to all seven
files or to none of them, never "English plus the four locales that worked".
A string whose German failed was not translated into four languages; it was not
translated, and the site kept showing the English, because the runtime
translator falls back on any text it cannot match. Failed strings were listed in
the JSON summary with the locale and the rule that fired.

**The work set** was the union of three things: NEW (a writable entry in the
report), MISSING (a key in `en.json` whose value in some locale was absent, and
only the missing locales were asked for, so a hand-tuned translation was never
overwritten), and CHANGED (a key whose English drifted from its basis digest; all
five were re-translated, which discarded hand-tuning of the superseded
English, and the commit message said so). ORPHANED `auto.*` keys were removed
from all nine locales and the basis; a hand-authored orphan was reported and never
deleted.

**Every string was checked before it was written**, deterministically, in
milliseconds, with no second model reviewing the first: placeholders preserved,
protected glossary terms verbatim, non-empty, not an English passthrough, length
ratio inside 0.3x-3.5x, no Traditional character in the Simplified `zh` locale,
and no claim vocabulary the English does not license. The failure modes that
matter here are lexical and enumerable, and a grep that fails loudly beats a
reviewer that passes 99% of the time and teaches the maintainer to trust it.

### Source parity, and why the claims table moved

`scripts/lib/i18n-claims-rules.js` holds the claims vocabulary that used to
live inside `scripts/i18n-claims.test.js`. Three things read it in the bot
pipeline: the test, the pre-write check, and the model's own negative
constraints, which were GENERATED from the same array rather than retyped, so
the prompt, the gate and the refusal could not drift apart while all three
reported green.

It also added **source parity**: a banned word is permitted when the key's own
English contains one of its licensed triggers. The live catalogue says "calms
the itch underneath" and "buzz off, naturally", so a faithful fr/de/zh rendering
IS apaise/beruhigt/舒缓 and a faithful ja/zh rendering IS 天然; under the old
rule the honest translation was the one that failed. It is not a loosening: a
claim the English does not make is still refused in every locale, `安心` and
`効能`/`疗效`/`功效` are licensed by nothing at all, and protected brand terms
are stripped from the English before the trigger search, so the product named
"Y'all Heal Now Miracle Frankincense Salve" cannot license "heilend".

Separately, and independently of the bot: two live blurbs sit on the regulatory
line. "Calms the itch" and "naturally" are choices about the ENGLISH, and the
EU/JP/CN rules apply to the English storefront too.

### Where the build gate warns instead of failing

Rules 1 (reachability) and 4 (basis digest) in `validateDictionaryCoverage` are
WARNINGS for `auto.*` keys and hard failures for every other key. Rules 2 and 3
stay hard for all keys.

The case is real and happens on every product edit: the owner saves a blurb in
the CMS, that commit lands on main, and the site builds it BEFORE the new
translation lands. For that one deploy the old English is reachable nowhere and its
digest is stale, both on the same key, and neither is anybody's mistake. Under
the old gate that is a failed deploy and a failed-deploy email the owner cannot
tell apart from a real break. The cost of warning is one deploy cycle showing a
stale or English string; nothing renders wrong, it renders untranslated. Both
branches are pinned in `scripts/build-site-data.test.js`.

### The engine, and the environment variables

`scripts/lib/llm.js` is the repo's shared LLM client, not this bot's private
one, because more bots use it. One `fetch` at an OpenAI-shaped
`/chat/completions` with JSON-schema structured output, so Gemini and Groq
differ by a base URL and a model id:

    const client = llm.createClient({ provider, models, apiKey, baseUrl, maxCalls });
    const obj = await client.completeJSON({ system, user, schema, schemaName });
    client.callsRemaining();   // 0 means the per-run budget is spent
    client.fallbackWarning();  // null, or the sentence a maintainer must read

| Variable                                                                           | Default                                                    | What it is                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GEMINI_API_KEY`                                                                   |, | The AI Studio key. Free tier, no billing account. Required unless `--provider mock`.                                                                                                                                                                                      |
| `GROQ_API_KEY`                                                                     |, | Optional second vendor (`--provider groq`).                                                                                                                                                                                                                               |
| `I18N_MODELS`                                                                      | `gemini-3.8-flash,gemini-flash-latest`                     | Comma-separated, first is the one we mean.                                                                                                                                                                                                                                |
| `I18N_MAX_CALLS`                                                                   | none                                                       | Optional per-run provider-call cap (owner removed the default 2026-09-04). A retry storm is bounded by the circuit breaker instead: three transient batch failures in a row pause the run for a minute, a fourth stops it and leaves the rest for the next scheduled run. |
| `I18N_BATCH_SIZE`                                                                  | `20`                                                       | Strings per locale per call.                                                                                                                                                                                                                                              |
| `LLM_PROVIDER`                                                                     | `vertex` in the workflows (`gemini` is the client default) | `vertex` = a paid Google Cloud API key on Vertex AI express mode (usage on the Cloud bill, where Google Cloud credits apply); `gemini` = an AI Studio key, billed separately and outside those credits; `groq`; `mock`.                                                   |
| `LLM_THINKING`                                                                     | `high`                                                     | Gemini 3.x thinking level: `minimal`, `low`, `medium`, `high`, or `none` to send no thinking field (the model default is `medium`). Vertex: `generationConfig.thinkingConfig.thinkingLevel`; OpenAI-style transports: `reasoning_effort`.                                 |
| `VERTEX_API_KEY`                                                                   | repo secret                                                | The Google Cloud API key for `vertex`, restricted to the Vertex AI API.                                                                                                                                                                                                   |
| `LLM_MODELS`, `LLM_MAX_CALLS`, `LLM_BASE_URL`, `LLM_TIMEOUT_MS`, `LLM_MAX_RETRIES` | see `scripts/lib/llm.js`                                   | The shared client's own names; the `I18N_*` ones win for this bot.                                                                                                                                                                                                        |
| `LLM_MOCK_CORRUPT`                                                                 |, | Test hook. With `--provider mock`, makes the mock drop protected terms from any string containing this substring, which is how the reject-and-drop path is proved offline.                                                                                                |

**The model list was a list on purpose.** `gemini-3.8-flash` was pinned first,
because a pinned id is the only way to know what produced a given commit.
`gemini-flash-latest` was last: Google documents it as hot-swapped with every new
release, so the day the pinned id was retired the bot kept working instead of
dying on a 404. It was a survival path, not an upgrade, the alias could point at
a preview model whose register differed, so a run that used it said so in the
summary, in the step summary, in the commit message and on the tracking issue,
in the imperative: **re-pin**. Re-pinning was one line of
`.github/workflows/i18n-bot.yml`.

### Running it locally (retired)

    export GEMINI_API_KEY=...            # only for a real run
    node scripts/build-site-data.js
    npm run i18n:new, --json /tmp/report.json > /dev/null
    npm run i18n:translate, --report /tmp/report.json
    node scripts/build-site-data.js && npm test

`--dry-run` did everything except write. `--provider mock` needed no key at all
and wrote obviously-fake `"[de] ..."` values; it was how the pipeline was proved
end to end offline and what the CI dry run used. Never commit mock output.

**Nine-locale expansion, 2026-09-04.** `vi`, `ko` and `pt` were added and the
dictionary went from 515 keys x 6 locales to 703 x 9. Three things about that
run are worth keeping, because each of them was a defect the run exposed rather
than a step it performed:

- **The gate was wrong about CJK.** A 0.3x length floor written for alphabetic
  targets called 20 Korean strings truncated for being Korean, `Home` is 홈,
  `Terms of Service` is 이용약관. The floor became 0.1 for ja/zh/ko, and a
  source under 12 characters was measured by an absolute allowance instead of a
  ratio, because `FAQ` -> `Preguntas frecuentes` is 6.67x and correct.
- **The translate gate and the build gate disagreed.** `IDENTICAL_BY_DESIGN`
  told the build that `FAQ`, `ESC` and `{product} — {variant}` are honestly
  identical; the translate gate did not read that table and dropped them as
  passthroughs. It was updated to read the same table: one list, two gates.
- **Proper nouns are not copy.** 100 dropped keys on one run were event names
  and towns from `events.json` and social links that are a platform's name and
  an arrow. Discovery skips those as `event-atom` and `platform-label`, so they
  are never proposed again; and a string that is nothing but protected terms
  is allowed to come back identical, because it has no other honest
  translation.

Four apparel keys were refused on every run as a Japanese "clean" claim. The
model was not writing one: クリーン is a substring of スクリーン, and the
strings describe a screen print. Named as an innocent container in
`CLAIM_NOT_INSIDE`; all four landed on the next run.

**Recorded proof run, 2026-09-04**, against the real backlog on a clean tree:
the report's 198 writable NEW entries went through the mock in 50 calls, the
dictionary went from 515 to 713 keys x 6 locales (a mock run, reverted; the real expansion above landed at 703 x 9), `node
scripts/build-site-data.js` reported the gate GREEN, and `npm test` passed. The
diff was an append at the end of each of the seven files with all 515 existing
keys, values, digests and their order untouched, and all nine locale files
sharing one key order. Then, with `LLM_MOCK_CORRUPT` set to a fragment of the
About-page paragraph so the mock would drop `Y'allternative Living` and
`Landrum, SC` from it, the same run wrote 197 keys and listed 5 failures (one
key x five locales, reason "protected term(s) not preserved verbatim"); that key
was absent from all nine locales AND from the basis, 712 keys, not 713, and
the gate was still green. Both trees were reverted afterwards.

That run also found a real defect and it is worth recording why: the fixture in
`scripts/i18n-new-strings.test.js` asserted over two REAL page strings as
translation candidates, and the moment the translator wrote them into `en.json`
they classified as `in-dictionary` and the suite went red. The bot ran `npm
test` before it committed, so that would have wedged the pipeline permanently on
its first successful run. A fixture that has to be a non-candidate cannot be
made of copy the bot is about to absorb.

### The bot (retired)

`.github/workflows/i18n-bot.yml` ran the pipeline on any push to `main` that
touches a file the CMS writes, plus `workflow_dispatch` with a `dry_run` input
that defaulted to true. The commit step was LAST, so a failing build, gate or test
run after the translation step had written files aborted the job and the tree
went away with the runner, there was no cleanup path to get wrong. No `[skip
ci]` (and historically no `[skip netlify]`, now obsolete since Netlify is retired):
the push had to run CI and deploy.

Strings the checks refused were filed on ONE tracking issue, found by exact title
and updated rather than duplicated: key, locale, the rule that fired, the
English.

### First-run checklist (retired, developer, once)

1. Confirm the repository secret `GEMINI_API_KEY` exists (Settings → Secrets and
   variables → Actions).
2. Actions → **i18n bot** → Run workflow, `dry_run` **true**. It translates the
   ~198-key backlog and commits nothing.
3. Download the `i18n-dry-run` artifact and read `would-be.diff`,
   `translate-summary.json` and `would-be.stat`. Check: the diff is an append at
   the end of each file; nothing in `failed` looks like a rule that is simply
   wrong; `modelWarning` is null (if it is not, the pinned model is gone --
   re-pin `I18N_MODELS` before going further); `deferredToNextRun` is 0, or plan
   for a second run.
4. Spot-check the Japanese and Chinese by eye. Machine translation quality
   numbers are all measured on longer, richer text than button labels, treat
   them as optimistic upper bounds and budget a human read of ja.
5. Run it again with `dry_run` **false**. It commits and pushes as
   `github-actions[bot]`.
6. **Verify the deploy actually served that commit** (historically this was a
   Netlify webhook check; on Cloudflare Workers with Static Assets, deploys are
   run by `.github/workflows/deploy.yml` after `QA checks` passes on `main`,
   `.github/workflows/cms-publish.yml`, `.github/workflows/search-enrich.yml`,
   or locally via `scripts/deploy-site.js`, and verified against
   `https://yallternativeliving.com/_version.txt`).
7. Only after step 6 should anyone treat the pipeline as unattended.
