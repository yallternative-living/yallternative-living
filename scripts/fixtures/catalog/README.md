# A catalogue that does not move

Static fixture copies of `assets/data/products.json`, `assets/data/catalog-config.json`,
`assets/data/content.json`, `assets/data/events.json`, `assets/data/quiz.json`,
`assets/data/site-reviews.json`, `assets/data/social-feed.json`, `assets/data/wholesale.json`,
representative entries in `assets/data/products/`, and the posts in `assets/data/journal/`,
together with all 10 compiled storefront JS data bundles:

- `products-data.js` (`window.YL_PRODUCTS` + `window.YL_INGREDIENT_GLOSSARY`)
- `products-details-data.js` (`window.YL_PRODUCT_DETAILS`)
- `events-data.js` (`window.YL_EVENTS` — upcoming events and past workshops)
- `events-past-data.js` (`window.YL_EVENTS_PAST` — archived non-workshop markets merge IIFE)
- `site-reviews-data.js` (`window.YL_SITE_REVIEWS`)
- `content-data.js` (`window.YL_CONTENT` allowlisted runtime projection)
- `quiz-data.js` (`window.YL_CONTENT.quiz`)
- `journal-data.js` (`window.YL_JOURNAL`)
- `social-feed-data.js` (`window.YL_SOCIAL_FEED`)
- `search-data.js` (`window.YL_SEARCH_INDEX` runtime hydration IIFE)

`assets/js/locales-data.js` is intentionally excluded from catalog fixture overlays because
it carries localization glossaries rather than catalog data.

These fixtures power suites that test CODE against a realistic catalogue: cart pricing,
checkout, CMS previews, gift wrap, free gifts, workshops, event deep-links, merchant feeds,
search ranking, and the four-question allergen quiz.

Browser suites can serve these fixtures without copying the site tree by using
`startFixtureStaticServer()` from `scripts/lib/fixture-static-server.js`, which
wraps `scripts/serve.js`, overlays `/assets/data/*.json` and all 10
`/assets/js/*-data.js` bundles from this directory (with optional per-test overrides),
and exports deterministic catalog selectors and price/route resolvers.

`products.json` and `quiz.json` carry the current `allergens`, `shop.freeGift`,
`shop.giftWrap`, and Step 4 allergen-exclusion schemas.

`events.json` keeps fixed future `upcoming` entries alongside `workshops` and
`past` so calendar, deep-link, and workshop tests stay deterministic even when
the live schedule has no upcoming dates booked.

`search-data.js` uses the Batch 25 runtime hydration IIFE emitted by
`scripts/build-site-data.js`, reading `window.YL_PRODUCTS` and
`window.YL_EVENTS` at load time to hydrate `products` (including bundles) and
`events` with `productOverlays` and `bundleOverlays`. Any suite that loads
`scripts/fixtures/catalog/search-data.js` MUST seed `window.YL_PRODUCTS` from
`scripts/fixtures/catalog/products.json` and `window.YL_EVENTS` from
`scripts/fixtures/catalog/events.json` first; when those globals are unset,
`window.YL_SEARCH_INDEX.products` and `window.YL_SEARCH_INDEX.events` evaluate
to `[]`.

Those suites used to read the live files, with today's prices, toggles, counts,
and stock written into their assertions. `npm test` is also what
`.github/workflows/cms-publish.yml` runs before it publishes a save from `/admin`,
so adding a product, turning off gift wrap or rewards, or clearing workshops
failed the run and never reached the shop.

- Tests code? Load it from here.
- Checks what the shop says right now (claims, JSON-LD, links, images, totals)?
  Read the live file, and never name a product, a price, an active toggle, or a
  count in it (`scripts/live-data-test-policy.test.js` enforces this rule).

## Regenerating fixture JS bundles

Never hand-edit `scripts/fixtures/catalog/*-data.js`. When a fixture JSON file or a
projection rule in `scripts/build-site-data.js` changes, update the fixture JSON
(when the catalogue's SHAPE changes, not when live contents change) and run:

```bash
npm run build:fixtures
```

`scripts/build-fixture-catalog.js` compiles all 10 `*-data.js` bundles deterministically
using the shared `emit*DataBundle` helpers exported by `scripts/build-site-data.js`, and
`scripts/live-data-test-policy.test.js` derives the expected CMS JSON singleton and folder
collection manifest from `admin/config.yml` to verify policy coverage, overlay completeness
(including `/assets/data/wholesale.json`), bundle contract parity, deep schema key parity
across top-level singletons and folder-collection key unions (`products/*.json` and
`journal/*.json`), and exact JSON-to-JS sync.
