# A catalogue that does not move

Copies of `assets/data/products.json`, `assets/js/search-data.js`,
`assets/data/quiz.json`, `assets/data/site-reviews.json` and the posts in
`assets/data/journal/`, taken 2026-12-11, for suites that test CODE against a
realistic catalogue: cart pricing, checkout, search ranking, the quiz.

Those suites used to read the live files, with today's prices and stock written
into their assertions. `npm test` is also what `.github/workflows/cms-publish.yml`
runs before it publishes a save from `/admin`, so raising a price or marking a
salve sold out failed the run and never reached the shop.

- Tests code? Load it from here.
- Checks what the shop says right now (claims, JSON-LD, links, images, totals)?
  Read the live file, and never name a product, a price or a count in it.

Refresh by copying the files over these when the catalogue's SHAPE changes,
not when its contents do.
