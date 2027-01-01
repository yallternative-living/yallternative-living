# A catalogue that does not move

Copies of `assets/data/products.json`, `assets/data/catalog-config.json`,
`assets/data/content.json`, `assets/data/events.json`,
`assets/js/products-data.js`, `assets/js/content-data.js`,
`assets/js/events-data.js`, `assets/js/search-data.js`,
`assets/data/quiz.json`, `assets/data/site-reviews.json`,
`assets/data/social-feed.json`, sample entries in `assets/data/products/`, and
the posts in `assets/data/journal/`, for suites that test CODE against a realistic catalogue:
cart pricing, checkout, CMS previews, gift wrap, free gifts, workshops, event
deep-links, merchant feeds, search ranking, and the four-question allergen quiz.

Browser suites can serve these fixtures without copying the site tree by using
`startFixtureStaticServer()` from `scripts/lib/fixture-static-server.js`, which
wraps `scripts/serve.js`, overlays `/assets/data/*.json` and
`/assets/js/*-data.js` from this directory (with optional per-test overrides),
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

Refresh by copying the files over these when the catalogue's SHAPE changes,
not when its contents do.
