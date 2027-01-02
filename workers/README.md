# Cloudflare Workers (checkout + CMS login + forms)

> **Ownership boundary:** This file is the single source of truth for the
> Worker's **HTTP route table, environment variables, secrets, and deployment
> checklist**. For the `workers/state/` module inventory, current schema
> version, D1 table count, and per-module storage contracts see
> [`workers/state/README.md`](./state/README.md); for system architecture,
> design trade-offs, and free-plan budgets see
> [`docs/STATE-LAYER.md`](../docs/STATE-LAYER.md).

`checkout.js` is the live backend for **the entire money path**. The on-site
cart (`assets/js/cart.js`) POSTs to it and gets back a Stripe Checkout URL, and
all **64 active backend endpoints** (`/checkout`, the 53 entries in `ROUTES`,
and the 10 parameterized `/api/orders/subscriptions/:id/{skip,cadence,pause,resume,quantity,order-now,swap,add-addon,remove-addon,apply-reward}`
routes in `workers/checkout.js`, including the handlers migrated from Netlify Functions)
live behind the same router:

| Route                                 | What it does                                                                        |
| ------------------------------------- | ----------------------------------------------------------------------------------- |
| `POST /api/checkout`                  | creates a Stripe Checkout Session; validates prices server-side, reserves stock, and applies gift cards / promo codes |
| `POST /api/express-checkout`          | server-authoritative backend for Stripe Express Checkout Element (`action: "quote"` or `"create"` PaymentIntent with stock/gift-card holds) |
| `POST /api/gift-card-balance`         | `{code}` -> the balance on the ledger, rate-limited 10/min per IP                   |
| `POST /api/promo-preview`             | `{code, items}` -> does this Stripe promotion code work, and for how much (5/min; supports stacking with gift cards) |
| `POST /api/stripe-webhook`            | Stripe events: issues cards, commits/releases holds, restores refunds, credits points, books Umami revenue |
| `POST /api/square-webhook`            | Square POS events (`payment.updated`, `order.updated`, `refund.updated`): syncs market sales and full refunds with the D1 inventory ledger |
| `POST /api/order-status`              | `{sessionId, email}` -> a real order, rate-limited 5/min per IP                     |
| `POST /api/order-summary`             | `{sessionId}` -> the settled totals for the thank-you page                          |
| `POST /api/referral`                  | `{sessionId}` -> creates/returns the buyer's stable Give-$5/Get-$5 referral link and friend Stripe Promotion Code (rate-limited; never exposes buyer email) |
| `POST /api/restock`                   | `{email, product, variant?}` -> stores a restock signup in D1 and emails the shop   |
| `POST /api/contact`                   | first-party contact form (`contact.html`) -> emails the shop via Resend + sender confirmation (rate-limited, optional Turnstile) |
| `POST /api/review`                    | first-party product review form -> emails the shop via Resend + sender confirmation; accepts optional `variant` and multipart photo uploads up to 3 photos (`MAX_REVIEW_PHOTOS = 3`, JPEG/PNG/WebP, 4 MiB each / 10 MiB total) (rate-limited, optional Turnstile) |
| `GET/POST /api/reviews/helpfulness`   | D1-backed review helpfulness voting (`review_votes`): `GET ?productId=` returns per-review counts and caller voted IDs; `POST {reviewId}` validates against `site-reviews.json`, derives `product_id` server-side, and toggles one domain-separated anonymized vote per IP hash (requires `REVIEW_VOTE_SALT` or `MAGIC_LINK_SECRET`, rate-limited via `RATE_LIMIT_COUNTER`) |
| `POST /api/safety-report`             | a reaction report (MoCRA) -> a three-year D1 row (`adverse_events`) + two emails    |
| `GET /api/gift-note`                  | the owner's printable 4x6 gift note for an order (signed link from the order email; prints short order ref + signed gift-receipt URL when `hide_prices` is active) |
| `GET /api/gift-receipt`               | `?token=<gift_receipt>` (or Bearer) -> price-free, PII-free gift receipt payload (order number, date, fulfillment status, tracking link, items, active claims) for gift recipients; rate-limited per IP and per order |
| `GET/POST /api/inventory`             | live stock counts for tracked products (and per-option counts); falls back to static catalog if D1 is unavailable |
| `POST /api/market-alerts`             | `{email}` (JSON or form post) -> stores a market-date reminder subscriber with consent text in D1 |
| `GET/POST /api/unsubscribe`           | `?t=<token>` -> 4-topic email preference center (`lifecycle`, `restock`, `market`, `birthday`, backed by `email_topic_preferences`) plus global unsubscribe (`email_suppression`); GET renders the JS-free preference form without mutating D1, POST saves topic choices or opts out globally (RFC 8058 one-click) |
| `POST /api/newsletter-signup`         | `{email_address}` (JSON or plain HTML form) -> subscribes in Kit v4 (or public form fallback without `KIT_API_KEY`) and emails a single-use welcome code + signed `welcome.html?t=...` link |
| `POST /api/kit-webhook`               | authenticated Kit `subscriber.subscriber_activate` webhook for double opt-in (404 without `KIT_WEBHOOK_SECRET`) |
| `POST /api/welcome-code`              | `{email}` -> EMAILS a single-use Stripe Promotion Code (never in response); `{token}` -> verifies signed inbox claim token and returns `{code}` for `welcome.html` |
| `POST /api/birthday-club`             | `{email, birthday}` (MM/DD, never a year) -> stored with consent time               |
| `GET/POST /api/birthday-club/confirm` | `?t=<token>` from the emailed link -> applies a member's birthday change (GET renders a button, POST applies) |
| `POST /api/loyalty-balance`           | `Authorization: Bearer <orders-session>` or `{email, token}` -> Alt-Points balance, ledger statement (`entries`), and active reward codes (`rewards`); signed auth is REQUIRED |
| `POST /api/loyalty/redeem`            | `Authorization: Bearer <orders-session>` (+ optional `idempotencyKey`; rejects `points` tokens and raw email with `403`) -> atomically debits 100 Alt-Points, mints a single-use expiring $5 Stripe Promotion Code, persists it to `loyalty_rewards`, and returns `{ok, reward, promo, loyalty}` |
| `POST /api/orders/request-link`       | `{email}` -> emails a one-time order-history link; the SAME 200 for every address   |
| `POST /api/orders/request-code`       | `{email}` -> emails a 10-minute 6-digit sign-in code for `orders.html` and inline cart drawer auth; the SAME neutral 200 for every address |
| `POST /api/orders/verify-code`        | `{email, code}` -> verifies the 6-digit code for `orders.html` and inline cart drawer auth (5-attempt cap, burned atomically) and returns a 30-minute signed `orders-session` Bearer token |
| `GET /api/orders?token=`              | the orders behind that link (newest 25) + points balance + email preferences + short-lived claim token; burns the link token |
| `POST /api/orders/email-preferences`  | `Authorization: Bearer <orders-session>` + `{topics}` or `{unsubscribeAll: true}` -> updates all four automated email topic preferences (`lifecycle`, `restock`, `market`, `birthday`), clears non-bounce/non-manual suppression on re-opt-in, and preserves hard-bounce and manual suppression records (`Cache-Control: no-store`) |
| `POST /api/orders/receipt-totals`     | `Authorization: Bearer <orders-session>` + `{sessionId}` -> returns stored itemized receipt totals for that order, or fetches from Stripe once and caches them on legacy NULL rows (`Cache-Control: no-store`) |
| `POST /api/orders/restock-cancel`     | `Authorization: Bearer <orders-session>` + `{id}` -> deletes one pending `restock_signups` row scoped to the authenticated buyer email and returns the updated enriched `restockSignups` list (`Cache-Control: no-store`) |
| `POST /api/orders/claims`             | authenticated self-serve exchange / damage / wrong-item claim (`YL-RC-...` row in D1 + Resend attachments) |
| `POST /api/orders/change-request`     | authenticated pre-fulfillment change request (`cancel_order`, `edit_address`, `transfer_seat`, `reschedule_pickup`, `convert_to_shipping` -> `YL-CR-...` non-PII row in D1 + urgent email to shop) |
| `POST /api/orders/gift-card-resend`   | authenticated buyer self-serve gift card resend (sent/failed cards, up to 5 resends with 5-min cooldown) or early "Send now" (scheduled cards, requiring `confirm_early_send: true` or returning `400 confirm_early_send_required`); refuses orders with blocked statuses (`refunded`, `disputed`, `disputed_lost`) or pending cancel requests (`409`) via Resend (`workers/routes/gift-card-deliveries.js`) |
| `POST /api/orders/gift-card-update`   | authenticated buyer self-serve update of recipient email, scheduled delivery date (`deliver_on` / `deliver_at`), and personal message on `scheduled` or `failed` gift card deliveries (resets `failed` rows back to `scheduled` with `attempts = 0` and versioned Resend idempotency key); refuses `sent`/`cancelled` cards and orders with blocked statuses or pending cancel requests (`409`) (`workers/routes/gift-card-deliveries.js`) |
| `GET /api/unfulfilled-orders`         | the owner's dashboard: lists `processing`, `paid`, and `ready_for_pickup` orders (including paid orders restored after won disputes); `Authorization: Bearer <GitHub OAuth token>`, verified with GitHub for repo write + push access (30 checks/min shared, fails open) |
| `GET /api/fulfillment/orders`         | admin fulfillment order list supporting `?scope=...` (same GitHub token check + limiter as `/api/unfulfilled-orders`) |
| `GET/POST /api/fulfillment/inventory` | admin live inventory listing (GET) and on-hand stock adjustment (POST) (same GitHub token check + limiter) |
| `POST /api/fulfillment/change-request` | `{id, status, session_id?}` -> marks an open pre-fulfillment hold `resolved` or `rejected` in `order_change_requests` (same GitHub token check + limiter) |
| `POST /api/fulfillment/claim`          | `{id, status, resolution_note?, session_id?}` -> transitions an open order claim (`under_review`, `approved`, `resolved`, `closed`, or `rejected`) in `order_claims` and emails the buyer via Resend (suppressing hard-bounced addresses and gift-recipient claims; same GitHub token check + limiter) |
| `POST /api/fulfill-order`             | `{payment_intent | session_id, tracking_url?, status}` (`shipped`, `delivered`, `fulfilled`, `ready_for_pickup`) -> updates Stripe PaymentIntent metadata (when paid), writes D1 immediately (`mergeShipment` / `mergeShipmentBySession`), and sends milestone email immediately on save (same GitHub token check + limiter; returns `409` if an open hold exists) |
| `GET/HEAD /api/health`                | lightweight readiness probe (`SELECT version FROM schema_version WHERE id = 1` on `STATE_DB`, returning `d1: "schema_behind"` with `d1Version` and `requiredVersion` and HTTP `503` when behind `SCHEMA_VERSION`; DO binding check, Turnstile flag; `no-store`) |
| `POST /api/quiz-routine-email`        | emails a shopper's allergen-safe Apothecary Quiz routine using server-authoritative catalog items, Turnstile, honest honeypot, dual rate limits, and D1 suppression (`workers/routes/quiz-routine.js`) |
| `GET /api/product-questions`          | public listing of published product-page Q&A items for `?product=<id>` (omits `asker_email`, `max-age=60`) (`workers/routes/product-questions.js`) |
| `POST /api/product-questions`         | submits a pending product-page question with catalog check, Turnstile, honest honeypot, IP rate limit, and owner alert (`workers/routes/product-questions.js`) |
| `GET /api/fulfillment/questions`      | admin Q&A moderation queue (`Authorization: Bearer <GitHub OAuth token>`, optional `?status=...`) (`workers/routes/product-questions.js`) |
| `POST /api/fulfillment/questions/moderate` | admin publish/reject product question with optional answer; emails non-suppressed `asker_email` on publish (`workers/routes/product-questions.js`) |
| `POST /api/subscribe-checkout`        | starts a Stripe Checkout Session (`mode=subscription`) for eligible consumables (`salves`, `soaks`, `body`, `ritual`) at 10% off with live stock check (`workers/routes/subscriptions.js`) |
| `GET /api/orders/subscriptions`       | authenticated orders-session listing of the buyer's Subscribe-and-Save records (omits raw `customer_id`/`email_hash`) (`workers/routes/subscriptions.js`) |
| `POST /api/orders/subscriptions/:id/skip` | authenticated orders-session Subscribe-and-Save skip-next-renewal action (`workers/routes/subscriptions.js`) |
| `POST /api/orders/subscriptions/:id/cadence` | authenticated orders-session Subscribe-and-Save delivery interval change (`workers/routes/subscriptions.js`) |
| `POST /api/orders/subscriptions/:id/pause` | authenticated orders-session Subscribe-and-Save pause action (`workers/routes/subscriptions.js`) |
| `POST /api/orders/subscriptions/:id/resume` | authenticated orders-session Subscribe-and-Save resume action (`workers/routes/subscriptions.js`) |
| `POST /api/orders/subscriptions/:id/quantity` | authenticated orders-session Subscribe-and-Save quantity update (`workers/routes/subscriptions.js`) |
| `POST /api/orders/subscriptions/:id/order-now` | authenticated orders-session Subscribe-and-Save immediate-shipment invoice trigger (`workers/routes/subscriptions.js`) |
| `POST /api/orders/subscriptions/:id/swap` | authenticated orders-session Subscribe-and-Save scent or size variant swap (`workers/routes/subscriptions.js`) |
| `POST /api/orders/subscriptions/:id/add-addon` | authenticated orders-session Subscribe-and-Save one-time physical add-on attached as a pending Stripe `invoiceitem` (`workers/routes/subscriptions.js`) |
| `POST /api/orders/subscriptions/:id/remove-addon` | authenticated orders-session removal of a pending Subscribe-and-Save one-time add-on `invoiceitem` (`workers/routes/subscriptions.js`) |
| `POST /api/orders/subscriptions/:id/apply-reward` | authenticated orders-session single-use Alt-Points or referral `$5` Stripe promotion code attachment to an active Subscribe-and-Save renewal (`workers/routes/subscriptions.js`) |
| `POST /api/orders/billing-portal`     | authenticated orders-session Stripe Customer Portal launcher verifying `email_hash` customer ownership (`workers/routes/subscriptions.js`) |
| `POST /api/client-report`             | browser observability intake (W3C Reporting API v1 CSP/deprecation reports + storefront JS error / Core Web Vitals telemetry; 8 KiB cap, 30/min per IP) |
| `GET /api/catalog.json`               | machine-readable live JSON catalog overlaid with real-time D1 inventory counts      |
| `GET /api/merchant-feed.xml`          | Google Merchant Center RSS 2.0 product feed with per-variant items and live D1 availability |

Everything else 404s as JSON. JSON API responses are `Cache-Control: no-store`
(public feeds `/api/catalog.json` and `/api/merchant-feed.xml` send public cache
headers, and `/api/gift-note`, `GET/POST /api/unsubscribe` (for HTML
preference-center form submissions), and `GET /api/birthday-club/confirm` render
HTML), and CORS is the apex + www
allowlist with `Vary: Origin`. Snipcart is fully removed (see
`docs/STRIPE-MIGRATION.md`), and this Worker is what replaced it.

The handlers live in `workers/routes/`; the state modules they sit on live in
`workers/state/`, `workers/schema.sql` is applied at deploy time
(`npm run deploy:worker`), and `workers/state/migrations.js` verifies
`schema_version` at isolate cold start (see
[`workers/state/README.md`](./state/README.md) for the authoritative module
inventory and per-module storage contracts).
[`docs/STATE-LAYER.md`](../docs/STATE-LAYER.md) explains why that layer looks
the way it does and what it costs on the free plan.

**`netlify/functions/` no longer exists.** Its handlers moved here, because
the state above lives in Cloudflare Durable Objects and D1 which a Netlify
Function cannot reach, and because audit H-23 found the Netlify free plan pauses
_every_ project at its monthly credit cap, the Stripe webhook included. Netlify
reserves the `/.netlify/functions/` path prefix and rejects redirect rules on
it, so `scripts/build-security-headers.js` emits no redirect rules for the old
URLs and the deleted functions answer `404` on their own. The legacy
`redeem-points` function was deleted rather than ported (audit C-1 found it
minted real, cash-like store credit from client-side `localStorage`); loyalty
points are now tracked in the live append-only D1 `loyalty_ledger` table via
`workers/state/loyalty.js` (earning on verified Stripe webhooks and spending
atomically via `debit()`).

`cms-auth/sveltia-auth.js` is the **CMS sign-in service**, the permanent "Sign in
with GitHub" button for the Sveltia CMS product editor at `/admin`. It replaces
Netlify's deprecated "Git Gateway / OAuth" login, so `/admin` depends on nothing
from Netlify. It's its own separate Worker in the top-level `cms-auth/` folder
(see the section below). Optional to deploy: Savanna can also log in immediately
with a token ("Sign In Using Access Token") and set this up later.

`checkout.js` enforces strict origin allowlists, HTML escaping, quantity caps,
and server-side price validation (see its header comment).

**One Stripe API version, one file.** It used to be one value copied into four
files that read and wrote the same Stripe objects, so bumping it in one and not
the others meant one side sent a shape the other could not parse. It is pinned
once now, in `workers/routes/stripe.js`, and every caller imports it.

## Why bother, the money argument

**Snipcart** charges **2% per transaction _or_ a $20/month minimum**, whichever
is higher, for shops doing under $1,000/month in sales. For a small-batch shop,
that's effectively **$240/year of fixed overhead** on top of the payment
gateway's own fees.

**Stripe** has **no monthly fee**, just the standard per-transaction cost
(2.9% + 30¢). So at low volume, moving checkout to Stripe removes the $20/month
floor entirely and you only pay when you actually sell something. That's the
"same sales, less money" win.

Two ways to do it:

| Option                            | Server needed?                                | Best for                                                                                                                              |
| --------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Stripe Payment Links**          | None (static URLs)                            | Simplest. One link per product/price, created in the Stripe dashboard. No cart, no Worker. Good if most orders are single items.      |
| **Stripe Checkout + this Worker** | 1 Cloudflare Worker (free tier: 100k req/day) | Keeps a real multi-item cart. `checkout.js` validates prices server-side against `products.json` and hands Stripe a Checkout Session. |

> Note: the SOTA report labeled its snippet "Payment Links" but the code was
> actually Checkout Sessions, two different Stripe products. `checkout.js` here
> is Checkout Sessions (the cart path). For true Payment Links you don't need a
> Worker at all.

## Deploying `checkout.js`

Savanna creates the Cloudflare account herself and invites Steven in
as a Member (see `docs/SETUP-GUIDE.md` Step 3B), account ownership
stays hers, but the actual deploy work below is still Steven's job,
done from inside her account. So the choice below is purely about
which method is best for _Steven doing it_, not about avoiding a
terminal for someone who was never going to run these commands
regardless.

**`.github/workflows/deploy.yml` (GitHub Actions + `cloudflare/wrangler-action`) is the active automated production deploy path for this repo.** After `QA checks` passes on `main`, it deploys `yallternative-checkout` (`workers/`, whenever `workers/` changed since live `_version.txt`, after running the D1 schema check), `yallternative-site` (root `wrangler.toml`), and `yallternative-cms-auth` (`cms-auth/`, whenever `cms-auth/` changed), then verifies live `_version.txt`, `sw.js`, minified CSS, and `/api/health`. Option B (Wrangler CLI / `npm run deploy:worker`) remains the manual/local fallback, and Option A (Cloudflare Workers Builds) is documented below only as an optional dashboard-only alternative — not the configured path.

### Option B, Wrangler CLI (fallback: well-tested, long track record)

> Use this if Workers Builds misbehaves, or for a one-off deploy without
> waiting on a push. It reads the same committed `wrangler.toml`, so the two
> paths cannot drift apart.

1. `npm i -g wrangler` and `wrangler login`.
2. Inspect the committed `workers/wrangler.toml` directly (the single Wrangler configuration reference, containing all production bindings such as D1 database IDs and Durable Objects), and confirm `SITE_ORIGIN`.
3. `wrangler secret put STRIPE_SECRET_KEY` (use a **restricted** key with
   Checkout Sessions + Coupons + Promotion Codes **write**, since
   `workers/routes/stripe-webhook.js` creates those, plus Customers write and Tax
   Settings **read**, the Worker pins pickup orders to a market address
   via a Customer, and reads Tax Settings to know when to start charging
   sales tax. Without Tax read it just never enables tax; nothing breaks
   loudly, so it's an easy one to miss).
4. `wrangler deploy`. Leave `STRIPE_TAX_ENABLED` unset, tax turns itself
   on once Stripe Tax is activated in the Dashboard. See DEVELOPMENT.md
   section 8.
5. Attach the direct zone route `yallternativeliving.com/api/*` (configured in
   `workers/wrangler.toml` with `compatibility_flags = ["global_fetch_strictly_public"]`
   so same-zone catalog fetches do not hit Error 1042, and `workers_dev = false`
   in production). Deploy from the repo root with `npm run deploy:worker` (or
   `npx wrangler deploy` inside `workers/`).
6. Any future change to `checkout.js` needs step 4 run again by hand --
   worth knowing going in, since that's the main thing Option A trades
   away the beta risk to avoid.

### Option A, Cloudflare Workers Builds (dashboard-only optional alternative)

> **Not the active deploy path.** Automated production deploys run through
> `.github/workflows/deploy.yml` via `cloudflare/wrangler-action` after
> `QA checks` passes on `main`. `workers/wrangler.toml` is committed, and
> `npx wrangler deploy --dry-run` builds it clean (`workers/checkout.js`
> entry plus `workers/checkout-internals.js` and modular route/state imports,
> `SITE_ORIGIN` and state bindings configured). Only use the dashboard steps
> below if you intentionally switch from GitHub Actions to Cloudflare Workers
> Builds; do not enable both without scoping watch paths to avoid duplicate
> auto-deploys.

Cloudflare's own git-integration feature (Workers Builds) can auto-deploy
on pushes to `main` from a subdirectory root (`workers/`). Two things worth
knowing: Cloudflare's docs historically labeled Workers Builds "open beta",
and dashboard watch paths must be scoped so unrelated storefront edits do not
trigger unnecessary Worker builds.

1. ~~Create and commit `workers/wrangler.toml`.~~ **Done** — inspect
   `workers/wrangler.toml` directly as the single Wrangler configuration
   reference; its header comment repeats the dashboard steps below so they're
   findable from the file itself.
2. Cloudflare dashboard -> **Workers & Pages -> Create -> Import a
   repository** (button wording may have shifted, look for anything
   offering to connect a GitHub repo) -> authorize GitHub -> select this
   repo -> set the project root to `workers`.
3. **Settings -> Variables and Secrets -> Add** -> `STRIPE_SECRET_KEY`,
   `STRIPE_WEBHOOK_SECRET` and `RESEND_API_KEY`, type **Secret** (same
   restricted-key guidance as Option B step 3; see "Turning the state layer on"
   below for what each one is for). The fulfilment dashboard at
   `/admin/fulfillment.html` needs no secret of its own: it sends the GitHub
   token from the CMS sign-in at `/admin/`, and the Worker checks that token
   with GitHub. Anyone who is a collaborator with push access on the shop repo
   can use it, with a token that can itself write the repo: the CMS's
   "Sign in with GitHub" token, a classic token scoped `public_repo` or
   `repo`, or a fine-grained token with Contents read and write (the CMS's
   token sign-in). Anyone else is refused. Optional: `GITHUB_CLIENT_ID` (a
   variable) and `GITHUB_CLIENT_SECRET` (a **Secret**), the same pair the
   `cms-auth` Worker holds, make the dashboard accept ONLY tokens the CMS's
   own OAuth app issued. Leave them unset while anyone signs in to the CMS
   with a pasted token: the pin refuses those. Set both or neither: the id
   alone refuses everyone.
4. **Settings -> Domains & Routes.** Configured in `workers/wrangler.toml` as
   `yallternativeliving.com/api/*` (covering all 64 `/api/*` paths listed above,
   taking precedence over the `yallternative-site` Custom Domain), with
   `compatibility_flags = ["global_fetch_strictly_public"]` (prevents Error
   1042 on same-zone catalog fetches) and `workers_dev = false` in production.
   Once `yallternativeliving.com` nameservers move to Cloudflare DNS (see
   `docs/SETUP-GUIDE.md` Step 2), `npm run deploy:worker` attaches this route
   directly with zero proxy hop.

5. Every future push to `checkout.js` redeploys automatically, no
   step 4 of Option B (`wrangler deploy`) ever needs to run by hand
   again.
6. **Settings -> Build.** Not required to make the Worker work, and worth
   doing anyway, because "every push" in step 5 means _every push to every
   branch_, not just `main`. Two settings:
   - **Branch control**, build the production branch only. A
     non-production branch build runs `wrangler versions upload`, and with
     `preview_urls = false` in `wrangler.toml` the version it uploads has no
     URL and cannot be opened, so those builds produce nothing. Merges to
     `main` still deploy exactly as they do now.
   - **Build watch paths**, limit to `workers/*`. This Worker is built out
     of that directory (the project root set in step 2), so a commit touching
     only the static site, `scripts/` or `sitemap.xml` currently rebuilds and
     redeploys it for no reason.

   Both are dashboard-side; there is no `wrangler.toml` key for either, which
   is why they are also written into that file's header comment.

> **Storefront and checkout now share Cloudflare Workers.** The static
> storefront (`yallternative-site` in root `wrangler.toml`) serves static
> assets for free and unlimited requests. Automated production deploys run
> through `.github/workflows/deploy.yml` via `cloudflare/wrangler-action` after
> `QA checks` passes on `main` (deploying `yallternative-checkout` before
> `yallternative-site` whenever `workers/` changed since live `_version.txt`,
> plus `yallternative-cms-auth` when `cms-auth/` changed), while
> `.github/workflows/cms-publish.yml` deploys `/admin` saves,
> `.github/workflows/search-enrich.yml` deploys search enrichment commits, and
> `npm run deploy` / `npm run deploy:worker` remain available for manual local
> deploys. Netlify is retired and `netlify.toml` has been deleted. If
> Cloudflare Workers Builds git integration remains enabled for `workers/`,
> keep step 6 above configured (production branch `main` only, watch path
> `workers/*`) or disable it so it does not duplicate `.github/workflows/deploy.yml`.

If anything in Cloudflare's dashboard doesn't match this (menu names
move around), fall back to Option B.

### A note on "best practice" here

Cloudflare's own best-practices docs are explicit that manual `wrangler
deploy` from someone's laptop shouldn't be the long-term answer, some
form of CI/CD should own it. **`.github/workflows/deploy.yml` now fills that
role** via GitHub Actions + `cloudflare/wrangler-action` (using
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the `main`-only
`main-publish` environment): after `QA checks` passes on `main`, it deploys
`yallternative-checkout` whenever `workers/` changed since live `_version.txt`
(before deploying `yallternative-site`), deploys `yallternative-cms-auth` when
`cms-auth/` changed, verifies live `_version.txt` / `sw.js` / minified CSS /
`/api/health`, and pings IndexNow — alongside `.github/workflows/cms-publish.yml`
and `.github/workflows/search-enrich.yml`. Keep Option A (Workers Builds)
scoped to `main` and `workers/*` if left enabled as a dashboard-only
alternative, or use Option B (`npm run deploy:worker`) for manual/emergency
deploys. For isolated test-mode validation, `workers/wrangler.toml` also
defines a configured `[env.staging]` environment
(`yallternative-checkout-staging`, deployed manually via
`npx wrangler deploy --env staging` with `crons = []` and separate Stripe
test-mode secrets; see section 7 below).

Either option: that's the whole client-side contract, `assets/js/cart.js`
already POSTs `{ items: [{ id, qty, variant }] }` here and redirects the
browser to whatever Checkout URL comes back, no further client changes
needed.

Security notes already handled in the code: CORS is locked to your origins,
prices are re-derived from `products.json` (client prices are ignored),
quantities are integer-clamped 1–99, and both `products` and `bundles` are
searched.

## Sign-in Worker (CMS login), `../cms-auth/sveltia-auth.js`

This is the **permanent "Sign in with GitHub" button** for the Sveltia CMS
product editor at `/admin` (DEVELOPMENT.md section 20, Option A). It's the
modern replacement for Netlify's deprecated "Git Gateway / OAuth" login , 
`/admin` no longer depends on Netlify for anything.

It's a **separate Worker** from checkout, in its own **top-level `cms-auth/`
folder** (not under `workers/`) with its own committed `wrangler.toml`, kept
apart on purpose: the checkout Worker holds the Stripe secret and handles real
payments, so the CMS login stays isolated from it. It also _has_ to live outside
`workers/`, that folder is the checkout Worker's Workers Builds root, and a
second `wrangler.toml` inside it breaks the checkout build. Nothing secret is
committed here either, the GitHub client secret only ever lives as a Cloudflare
Secret.

> **Alternative that needs none of this:** Savanna can log in _today_ with
> **"Sign In Using Access Token"** on the `/admin` screen (a GitHub fine-grained token,
> zero infrastructure, SETUP-GUIDE.md Step 9 / DEVELOPMENT.md section 20
> Option B). This Worker is the nicer, permanent login you graduate to.

**Setup (once):**

1. **GitHub OAuth App**, GitHub → **Settings → Developer settings → OAuth
   Apps → New OAuth App** (the short _OAuth App_ form, **not** "GitHub App").
   Homepage URL `https://yallternativeliving.com`. Copy the **Client ID**,
   generate + copy a **Client Secret**. Set the **Authorization callback URL**
   after step 2 to `<this-Worker-URL>/callback`.
2. **Deploy `cms-auth/`**, same paths as checkout above:
   - GitHub Actions (production path): `.github/workflows/deploy.yml`
     automatically deploys `cms-auth/` via `cloudflare/wrangler-action` after
     `QA checks` passes on `main` whenever `cms-auth/` changes.
   - Wrangler CLI (one-time initial deploy or manual): `cd cms-auth && wrangler deploy`.
   - Workers Builds (dashboard-only optional alternative): Workers & Pages →
     Create → Import a repository → this repo, project root **`cms-auth`**
     (keeping it outside `workers/` isolates its `wrangler.toml` from checkout).

   Either way, `wrangler deploy --dry-run` builds it clean first if you want to
   check. Cloudflare then shows the Worker URL, e.g.
   `https://yallternative-cms-auth.<subdomain>.workers.dev`.

3. **Secrets**, this Worker → **Settings → Variables and Secrets** → add
   `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` (type **Secret**) from step 1.
   `ALLOWED_DOMAINS` is already set as a plain var in `wrangler.toml` and locks
   token issuance to this site, no other site can point its CMS at this Worker
   and harvest tokens.
4. **Wire the URLs together**, `admin/config.yml` already commits the live
   production `backend.base_url`
   (`https://yallternative-cms-auth.y-allternative-living.workers.dev`). Only
   edit `backend.base_url` in `admin/config.yml` if you stand up a replacement
   or staging `cms-auth` Worker, and ensure the GitHub OAuth App's callback
   (step 1) is set to `<that-URL>/callback` so they match exactly. If you
   changed `admin/config.yml`, commit it; `/admin` then shows **Sign in with
   GitHub**.

Security notes already handled in the code: a random per-login CSRF token in an
HttpOnly cookie is checked on callback; the access token is only `postMessage`d
to a window whose origin matches `ALLOWED_DOMAINS`; the callback page is
`Cache-Control: no-store`; and the client secret is read only from a Cloudflare
Secret (never committed).

## State layer provisioning and configuration

The production state layer is **live** in `workers/wrangler.toml`:
`STATE_DB` is bound to `yallternative-state`
(`database_id = "7039063c-e2dd-41c3-bcb6-f17ac785e972"`, region `WNAM`),
Durable Objects `GIFT_CARD_LEDGER` and `RATE_LIMIT_COUNTER` are exported by
`workers/checkout.js` with `new_sqlite_classes`, `workers/schema.sql` is applied
at deploy time (`scripts/deploy-site.js --deploy-worker`), and
`workers/state/migrations.js` verifies `schema_version` at isolate cold start
(see [`workers/state/README.md`](./state/README.md) for the current schema
version and table inventory).

### 1. D1 database (`STATE_DB`)

Production already points at the live database above. If you ever recreate the
database or stand up a new environment, run:

```bash
npx wrangler d1 create yallternative-state
# -> prints database_id = "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
```

Update `database_id` under `[[d1_databases]]` in `workers/wrangler.toml` in the
same commit (`.github/workflows/deploy.yml` runs `cloudflare/wrangler-action`
when `workers/` changes on `main` after `QA checks`, and a non-existent
`database_id` fails deployment), then optionally pre-load the
schema:

```bash
npx wrangler d1 execute yallternative-state --remote --file=workers/schema.sql
```

(`scripts/deploy-site.js --deploy-worker` runs this and stamps `schema_version`
before `wrangler deploy`; `workers/state/migrations.js` verifies `schema_version`
at isolate cold start and fails closed if migrations have not been applied.)

Workshop tickets need this database. Products fall back to their static
Stock count when D1 is missing or failing; a workshop ticket does not, a
seat sold with no hold in the ledger is one nothing counts, so until
`STATE_DB` is bound and answering, a ticket at checkout is refused with a 503
("try again in a moment") and nothing is charged (`workers/routes/inventory.js`,
`uncountedTickets`).

The Durable Object bindings need no setup: `checkout.js` exports
`GiftCardLedger` and `RateLimitCounter`, and the `new_sqlite_classes` migration
in `wrangler.toml` creates them on first deploy. SQLite-backed Durable Objects
are the ones included on the free plan; `new_classes` (the older key-value
backend) is paid-only and cannot be changed after the fact.

### 2. Verify the domain in Resend

Resend.com -> Domains -> Add Domain -> enter `yallternativeliving.com` -> add the
DNS records it shows (a couple of TXT records, one MX) wherever this domain's DNS
is managed (Cloudflare DNS, since Step 2 of `docs/SETUP-GUIDE.md` pointed the
nameservers there) -> click Verify.

This is NOT optional. The Worker sends `from: gifts@yallternativeliving.com`, and
Resend silently rejects sends from an unverified domain: the buyer's purchase
completes, the recipient's gift card never arrives, and nothing surfaces that to
a human. Confirm it reads "Verified" before relying on this in production.

### 2b. The retention layer (post-purchase email, birthdays, loyalty)

Everything in this section is optional in the sense that checkout works without
it, and **defined** when it is unset: an unset coupon id means the route reports
`configured: false` and the job logs and does nothing, rather than minting codes
against something that is not there.

**Routes** (all in `workers/routes/retention.js`; all but `GET /api/unsubscribe`
and `GET /api/birthday-club/confirm` are `POST`, all rate-limited by IP or gated
by a signed token, all 503 without `STATE_DB`):

| Route                       | Body                | Notes                                                                                                          |
| --------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GET/POST /api/unsubscribe` | token in `?t=`      | 4-topic preference center (`lifecycle`, `restock`, `market`, `birthday`, backed by `email_topic_preferences`) plus global opt-out (`email_suppression`) and RFC 8058 one-click. The token is an HMAC of the address, **no PII in the URL**. POST also accepts `{token}` JSON. |
| `POST /api/newsletter-signup` | `{email_address}` (JSON or form) | Footer signup proxy. Rejects non-empty `footer_website` honeypot, enforces IP and per-address rate limits, subscribes in Kit v4 (`KIT_API_KEY` + `KIT_FORM_ID`, or falls back to Kit's public form endpoint `https://app.kit.com/forms/<KIT_FORM_ID>/subscriptions` when `KIT_API_KEY` is unset; fails closed with 503 if neither is configured), and (unless Kit double opt-in is enabled) mints one Promotion Code (`max_redemptions: 1`, 45-day expiry) and emails the code + signed `welcome.html?t=<token>` claim link. Same neutral 200 for new, existing, suppressed, and returning addresses. |
| `POST /api/kit-webhook`     | Kit webhook JSON    | Authenticated via `KIT_WEBHOOK_SECRET` (`X-Kit-Signature` HMAC-SHA256 or `X-Kit-Webhook-Secret`; 404 when unset). Mints and emails the welcome code on `subscriber.subscriber_activate` when Kit double opt-in is enabled. |
| `POST /api/welcome-code`    | `{email}` or `{token}` | Email-only `{email}` mints one Promotion Code per address (`max_redemptions: 1`, 45-day expiry) and **emails** it with a signed claim link; the response is always `{configured: true, emailed: true, message}` with no code. Signed `{token}` verifies the `welcome-claim` HMAC token against `welcome_codes` and returns `{configured: true, code, expiresAt}` for `welcome.html` auto-apply (403 with no code on any invalid/tampered token). |
| `POST /api/birthday-club`   | `{email, birthday}` | `MM/DD` only. A different date for an address already in the club is NOT written: the address is emailed a 24-hour single-use link that applies it. Accepts a plain form post too and answers it with a small HTML page of its own (no script). |
| `GET/POST /api/birthday-club/confirm` | `?t=<token>` | The link in that email. GET renders a "Yes, change it" button and changes nothing (mail scanners fetch links); the button's POST applies the date and burns the token. |
| `POST /api/loyalty-balance` | `Authorization: Bearer` or `{email, token}` | Signed `orders-session` Bearer token or `points` token from a post-purchase email. Returns balance, points history (`entries`), and active `loyalty_rewards` (`rewards`). Never readable by email alone. |
| `POST /api/loyalty/redeem`  | `Authorization: Bearer <orders-session>` | Requires a short-lived signed `orders-session` Bearer token; rejects `points` tokens and raw email with `403`. Atomically debits 100 Alt-Points, mints a single-use expiring $5 Stripe Promotion Code, persists to `loyalty_rewards`, and returns the minted code + updated statement. |

### 2b-ii. The order history (`/orders.html`)

**Nothing new to set up.** It runs on the bindings the retention layer already
needs: `MAGIC_LINK_SECRET` signs tokens and hashes codes, `STATE_DB` stores
order history and sign-in challenges, and `RESEND_API_KEY` delivers the emailed
links and 6-digit codes. All 7 routes answer `503` when `STATE_DB` or
`MAGIC_LINK_SECRET` is missing. Five routes (`request-link`, `GET /api/orders`,
`email-preferences`, `receipt-totals`, and `restock-cancel`) answer `404` when
`site.enableOrderHistory` is `false`, while the inline code routes
(`request-code` and `verify-code`) answer `404` only when both
`site.enableOrderHistory` and `site.enableLoyaltyPoints` are `false`.

| Route                           | Body / query | Notes                                                                                                                                                                                                                                                                                                              |
| ------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/orders/request-link` | `{email}`    | Rate-limited 3 per 10 minutes per client AND per address hash, plus 10 per day per address. Answers the same neutral `200` whether the address has orders, has none, bounced, or the send failed, the email goes out behind `waitUntil`, so even the timing matches. Transactional (no unsubscribe footer): an unsubscribed address still gets it; a bounced one (`email_suppression.reason = 'bounce'`, which nothing writes yet, there is no bounce webhook) would not. |
| `POST /api/orders/request-code` | `{email}`    | 6-digit OTP sign-in step 1 for `orders.html` and the inline cart drawer. Enforces Turnstile (`order_code`) and the same IP + per-address (10-min + shared 10/day `orders-auth:d:` cap) rate limits as `request-link`, stores an HMAC-hashed 10-minute 6-digit challenge in `order_auth_codes`, emails the code via Resend behind `waitUntil`, and returns the same neutral `200` for unknown or suppressed addresses. |
| `POST /api/orders/verify-code`  | `{email, code}` | 6-digit OTP sign-in step 2 for `orders.html` and the inline cart drawer. Enforces IP and fail-closed per-address rate limits, atomically claims an attempt slot (5-attempt cap, returning the same neutral `403` on mismatch, expiry, or lockout to prevent account enumeration), validates the 6-digit code in constant time, burns the challenge atomically on success, and mints a 30-minute signed `orders-session` Bearer token (`Cache-Control: no-store`). |
| `GET /api/orders?token=`        | `?token=`    | Verifies the `orders`-purpose token, opens its sealed subject (the address hash, AES-GCM under a key derived from `MAGIC_LINK_SECRET`, the URL never carries the bare hash), lists that hash's orders newest-first (25 at most), resolves `buyerEmail` to attach `emailPreferences` (`bounced`, `manualSuppressed`, `topics`) plus points balance when `enableLoyaltyPoints` is on, then burns the token (`burned_tokens`) last, so an error mid-read does not spend the link. Every refusal, expired, replayed, tampered, wrong purpose, is the same `403`. `Cache-Control: no-store`. |
| `POST /api/orders/email-preferences` | `Authorization: Bearer` + `{topics}` or `{unsubscribeAll: true}` | Authenticates the buyer via a signed `orders-session` Bearer token (403 on missing, expired, or wrong-purpose tokens), enforces per-IP and per-address rate limits (429), and persists all four topic states via `setEmailPreferences` (`Cache-Control: no-store`). Re-enabling at least one topic clears non-bounce, non-manual `email_suppression` rows; hard-bounced and manually suppressed addresses remain protected. |
| `POST /api/orders/receipt-totals` | `Authorization: Bearer` + `{sessionId}` | Authenticates the buyer via a signed `orders-session` Bearer token (403 on missing, expired, or wrong-purpose tokens), enforces per-IP and per-address rate limits (429), verifies order ownership in D1 (404 otherwise), and returns cached itemized totals or lazily backfills legacy NULL rows from Stripe once (`Cache-Control: no-store`). |
| `POST /api/orders/restock-cancel` | `Authorization: Bearer` + `{id}` | Authenticates the buyer via a signed `orders-session` Bearer token (403 on invalid token), enforces per-IP and per-address rate limits (429), deletes only the matching pending `restock_signups` row for the authenticated email (404 when absent or owned by another shopper), and returns `{ ok: true, restockSignups }` (`Cache-Control: no-store`). |

**The token carries a SEALED SHA-256 of the address, never the address**
(`workers/state/magic-link.js`: the `subject` claim is the hash encrypted
with AES-GCM under a key derived from `MAGIC_LINK_SECRET`, a fresh IV per
link), so the emailed URL, the browser history it lands in and any proxy log
hold nothing that names the customer, a bare hash would still be the
address to anyone with a list of likely addresses to hash. The page scrubs
it from the address bar on load (`assets/js/orders.js`). 24 hours, one use,
burned after the list is read so an error mid-request does not spend it.

**Storage** uses two tables in `workers/schema.sql` (`workers/state/orders.js`):
`orders` (schema v9, extended in v15 with `shipped_at` and `delivery`, in v23
with `is_gift_order` and `hide_prices`, in v28 with itemized receipt
columns `amount_subtotal`, `amount_discount`, `discount_code`,
`gift_card_applied`, `amount_shipping`, `amount_tax`, and `order_note`, and in
v34 with `pickup_market` — 22 columns total: `session_id`, `email_hash`,
`payment_intent`, `created`, `amount_total`, `amount_subtotal`,
`amount_discount`, `discount_code`, `gift_card_applied`, `amount_shipping`,
`amount_tax`, `currency`, `status`, `line_items_json`, `tracking_url`,
`shipped_at`, `delivery`, `pickup_market`, `is_gift_order`, `hide_prices`,
`order_note`, `updated_at`) and `order_auth_codes` (schema v24: `email_hash`,
`code_hash`, `attempts`, `expires_at`, `created_at`, swept daily by
`sweepExpiredOrderAuthCodes`). `orders` is written once per paid
session by the webhook's `persistOrder` step, `INSERT OR IGNORE`, so a
redelivery writes nothing, updated immediately on save by `POST /api/fulfill-order`
(`mergeShipment` / `mergeShipmentBySession`), and reconciled by the hourly
ship-notice sweep for manual Stripe Dashboard edits (a write only
when something changed). The lines come from Stripe's line-item list with
`price.product` expanded: `workers/checkout.js` stamps `yl_product_id`,
`yl_variant` and `yl_kind` on every line's `product_data.metadata`, which is
what lets the page's Reorder button put the right size back in the cart. No
sweeper: an order history that forgets is not one.

### 2c. The MoCRA adverse-event route

`POST /api/safety-report` backs `safety.html`, the page behind the
`https://yallternativeliving.com/safety` URL printed on the packaging. MoCRA
(21 U.S.C. 364a, FD&C Act section 609(a)) requires the label to carry a contact
through which a consumer can report an adverse event; this is it.

| Thing               | Where it goes                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| The report          | one row in the D1 table `adverse_events` (schema version 3), kept at least three years. **Needs `STATE_DB`; answers 503 without it.** |
| The owner's copy    | Resend, to `SAFETY_REPORT_EMAIL` -> `RESTOCK_NOTIFY_EMAIL` -> `safety@yallternativeliving.com`.                                      |
| The reporter's copy | Resend, an acknowledgement carrying the reference only.                                                                               |

- `serious` is computed on the server from the outcome checkboxes, never taken
  from the client. When it is set the owner's subject is prefixed `SERIOUS -- `
  and the first line of the mail names the **15-business-day** FDA clock and
  Form FDA 3500A (MedWatch).
- The reference is `YL-AE-XXXX-XXXX`, the same Crockford base32 alphabet the
  gift-card codes use.
- Accepts a JSON fetch or a plain form post (303 back to `safety.html` with the
  reference in the query), so the page works with JavaScript off.
- Every success answer carries `emailed: true|false` (and the 303 carries
  `&emailed=1|0`): whether the reporter's own acknowledgement was accepted by
  Resend. The page must only say "we've emailed it to you as well" when it is
  `true`.
- Rate-limited 5/min per IP; a filled `website_hp` honeypot gets the success
  shape and writes nothing.
- **The row is the record.** D1 is written first; if that fails the reporter is
  told the report did not go through. If Resend then refuses, the caller still
  gets `{ok: true}` and the reference, the regulatory record exists, and the
  refusal is logged with the reference and nothing else. The description, name,
  address and phone never reach a log line.
- **Rows are kept for at least three years and nothing sweeps them.** That is
  MoCRA's small-business retention period (section 612: under $1M average gross
  annual sales over the prior three years). **If that three-year average ever
  crosses $1M the period becomes six years**, change `RECORD_RETENTION_YEARS`
  in `routes/safety-report.js`, the note on the table in `schema.sql`, the copy
  on `safety.html` and the paragraph in `privacy.html` together. It is a floor,
  not a purge date: the cron in `checkout.js` deletes from `webhook_events`,
  `burned_tokens` and `email_queue`, and `adverse_events` must never be added to
  that list.

**Tables** (`workers/schema.sql`, applied at deploy time and verified at cold start by `workers/state/migrations.js`):
`order_signals`, `email_queue`, `email_suppression`, `email_contacts`,
`birthday_club`, `welcome_codes`, `email_topic_preferences`. See
`docs/STATE-LAYER.md` §4.6 and `workers/state/README.md`.

**Stripe coupons to create by hand** (Dashboard -> Products -> Coupons). These
are _coupons_, not codes: one coupon backs unlimited single-use Promotion Codes,
and the codes are what customers actually type.

| Coupon          | Set the id in               | Used by                                            |
| --------------- | --------------------------- | -------------------------------------------------- |
| 10% off         | `STRIPE_WELCOME_COUPON_ID`  | `POST /api/welcome-code`                           |
| $5.00 off (USD) | `STRIPE_BIRTHDAY_COUPON_ID` | the birthday cron                                  |
| $5.00 off (USD) | `STRIPE_LOYALTY_COUPON_ID`  | loyalty payouts; falls back to the birthday coupon |

**Vars** (`[vars]` in `workers/wrangler.toml`, none of them secret):

| Var                               | Default / Fallback                                                                                                          | What it does                                                                                                                                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SITE_ORIGIN`                     | `"https://yallternativeliving.com"` (set in `workers/wrangler.toml`; staging overrides to the preview URL)                  | Canonical storefront origin used for CORS, catalog fetches, email links, and default webhook/Turnstile URLs.                                                                                                    |
| `ORDER_NOTIFY_EMAIL`              | `"orders@yallternativeliving.com"` (set in `workers/wrangler.toml`); falls back to `RESTOCK_NOTIFY_EMAIL`, then route default | Shop mailbox receiving per-order fulfillment copies, printable gift-note links, self-service change requests, low-stock alerts, and the daily order digest.                                                     |
| `RESTOCK_NOTIFY_EMAIL`            | `"shop@yallternativeliving.com"` (set in `workers/wrangler.toml`)                                                           | Where `POST /api/restock` signup alerts go; also the secondary fallback for order, review, safety, and operational alert emails.                                                                                |
| `CONTACT_NOTIFY_EMAIL`            | `"hello@yallternativeliving.com"` (set in `workers/wrangler.toml`)                                                          | Where `POST /api/contact` inquiries are emailed (`workers/routes/contact.js`).                                                                                                                                  |
| `WHOLESALE_NOTIFY_EMAIL`          | _(optional; falls back to `CONTACT_NOTIFY_EMAIL`)_                                                                          | Where `POST /api/contact` wholesale and custom bulk order inquiries are routed (`workers/routes/contact.js`).                                                                                                    |
| `REVIEW_NOTIFY_EMAIL`             | `"shop@yallternativeliving.com"` (set in `workers/wrangler.toml`); falls back to `RESTOCK_NOTIFY_EMAIL`, then `shop@yallternativeliving.com` | Where `POST /api/review` submissions are emailed (`workers/routes/contact.js`).                                                                                                                                 |
| `SAFETY_REPORT_EMAIL`             | `"safety@yallternativeliving.com"` (set in `workers/wrangler.toml`); falls back to `RESTOCK_NOTIFY_EMAIL`, then `safety@yallternativeliving.com` | Where MoCRA adverse-event reports (`POST /api/safety-report`) and monthly reaction exports are emailed.                                                                                                         |
| `ALERT_NOTIFY_EMAIL`              | unset; CMS `site.alertEmail` takes priority first, then `ALERT_NOTIFY_EMAIL`, `ORDER_NOTIFY_EMAIL`, `RESTOCK_NOTIFY_EMAIL`, and `hello@yallternativeliving.com` | Optional dedicated recipient for operational/webhook alerts (`workers/routes/alerts.js`) when CMS `site.alertEmail` is unset or unreachable. |
| `CONTACT_FROM_EMAIL`              | unset; falls back to `RESEND_FROM_EMAIL`, then `FROM_EMAIL`, then `"Y'allternative Living <hello@yallternativeliving.com>"` | Optional verified Resend sender for `POST /api/contact` and `POST /api/review` notifications and confirmations (`workers/routes/contact.js`).                                                                   |
| `RESTOCK_FROM_EMAIL`              | unset; signup alerts fall back to `GIFT_CARD_FROM_EMAIL`, then `"Y'allternative Living <orders@yallternativeliving.com>"`; low-stock alerts fall back to `fromAddress(env)` | Optional verified Resend sender for restock signup notifications and low-stock alert emails (`workers/routes/restock.js`).                                                                                      |
| `GIFT_CARD_FROM_EMAIL`            | unset; falls back to `RESEND_FROM_EMAIL`, then `FROM_EMAIL`, then `"Y'allternative Living <gifts@yallternativeliving.com>"` | Optional verified Resend sender for gift-card emails and general transactional sends via `fromAddress(env)` (`workers/routes/gift-cards.js`).                                                                   |
| `RETENTION_FROM_EMAIL`            | unset; falls back to `fromAddress(env)` (`GIFT_CARD_FROM_EMAIL` -> `RESEND_FROM_EMAIL` -> `FROM_EMAIL` -> default)          | Optional verified Resend sender for retention/marketing sends (`workers/routes/retention-emails.js`).                                                                                                           |
| `RESEND_FROM_EMAIL`               | unset; falls back to `FROM_EMAIL`, then each route's default sender                                                         | Optional shared fallback verified Resend sender checked after route-specific `*_FROM_EMAIL` vars (`workers/routes/gift-cards.js`, `workers/routes/contact.js`).                                                 |
| `FROM_EMAIL`                      | unset; falls back to each route's hardcoded default sender                                                                  | Optional lowest-priority shared fallback Resend sender checked after `RESEND_FROM_EMAIL` (`workers/routes/gift-cards.js`, `workers/routes/contact.js`).                                                         |
| `SHOP_POSTAL_ADDRESS`             | unset; defaults to `"Y'allternative Living, Landrum, SC"`                                                                   | Physical postal address rendered in the CAN-SPAM footer of retention/marketing emails (`workers/routes/retention-emails.js`).                                                                                   |
| `TURNSTILE_HOSTNAMES`             | `"yallternativeliving.com,www.yallternativeliving.com"` (set in `workers/wrangler.toml`); if unset, derives apex + `www.` from `SITE_ORIGIN` (loopback hosts are refused unless explicitly listed) | Comma-separated allowlist of frontend hostnames accepted from Cloudflare Turnstile `siteverify` responses (`workers/routes/turnstile.js`).                                                                      |
| `GITHUB_REPO`                     | `"yallternative-living/yallternative-living"` (set in `workers/wrangler.toml`)                                              | Public `owner/repo` checked live against GitHub for `permissions.push` on fulfillment dashboard requests (`workers/routes/fulfillment.js`).                                                                     |
| `UMAMI_WEBSITE_ID`                | set in `workers/wrangler.toml` (same value as `assets/data/content.json` `site.umamiWebsiteId`)                             | The Umami website the webhook books each paid order's revenue against ("Order Paid", `routes/analytics.js`). Unset -> the webhook logs once and books nothing; the site's own page views are unaffected.        |
| `STRIPE_TAX_ENABLED`              | unset (auto-detected hourly from Stripe Tax Settings); staging sets `"false"`                                               | Optional override for Stripe automatic sales tax (`"true"` forces on without checking, `"false"` acts as a kill switch; `workers/checkout-internals.js`).                                                       |
| `STRIPE_WELCOME_COUPON_ID`        | `"bp6jmXLh"` (set in `workers/wrangler.toml`)                                                                               | If ever unset -> `/api/welcome-code` answers `configured: false` and `welcome.html` falls back to the CMS `site.welcomeCode`. That fallback is the ONLY remaining use of that field.                            |
| `STRIPE_WINBACK_COUPON_ID`        | unset; falls back to `STRIPE_WELCOME_COUPON_ID`                                                                             | Optional dedicated Stripe Coupon ID for 75-day lapsed-buyer single-use winback promotion codes (`workers/routes/winback.js`).                                                                                   |
| `STRIPE_BIRTHDAY_COUPON_ID`       | `"xOE7mT0X"` (set in `workers/wrangler.toml`)                                                                               | If ever unset -> the birthday cron logs and mints nothing.                                                                                                                                                      |
| `STRIPE_LOYALTY_COUPON_ID`        | unset; falls back to `STRIPE_BIRTHDAY_COUPON_ID`                                                                            | Unset with no birthday coupon -> points accrue but never pay out.                                                                                                                                               |
| `STRIPE_REFERRAL_COUPON_ID`       | unset; falls back to `STRIPE_LOYALTY_COUPON_ID` / `STRIPE_BIRTHDAY_COUPON_ID`                                               | Optional dedicated $5 Stripe Coupon ID for Give-$5/Get-$5 referral friend & referrer promotion codes (`workers/routes/referrals.js`).                                                                           |
| `LOYALTY_REDEEM_THRESHOLD`        | `"100"` (set in `workers/wrangler.toml`)                                                                                    | Points that trigger an automatic loyalty payout.                                                                                                                                                                |
| `LOYALTY_REWARD_CENTS`            | `"500"` (set in `workers/wrangler.toml`)                                                                                    | What a loyalty payout is worth in cents. Must match the coupon's own amount.                                                                                                                                    |
| `KIT_FORM_ID`                     | `"9867317"` (set in `workers/wrangler.toml`, matches `site.kitFormAction`)                                                  | Public Kit newsletter form ID. With `KIT_API_KEY`, attaches new subscribers to this form via Kit v4; without `KIT_API_KEY`, `/api/newsletter-signup` submits to Kit's public form endpoint (503 if neither set). |
| `KIT_DOUBLE_OPT_IN`               | unset (`"false"`)                                                                                                           | Optional `"true"` flag to defer welcome-code minting on `/api/newsletter-signup` until `/api/kit-webhook` receives `subscriber.subscriber_activate` (also deferred automatically if Kit reports `inactive`).    |
| `ORDER_DIGEST_WHEN_EMPTY`         | unset (`"false"`)                                                                                                           | Optional `"true"` flag to send the daily order digest email even when zero new orders arrived in the window (`workers/routes/order-digest.js`).                                                                 |
| `SQUARE_LOCATION_ID`              | unset (optional; comment in `workers/wrangler.toml`)                                                                        | Square POS location ID that live inventory counts are pushed to. Without it, register sales still decrement D1 stock, but counts are not pushed back to Square.                                                 |
| `SQUARE_ENVIRONMENT`              | unset (defaults to `"production"` -> `https://connect.squareup.com`)                                                        | Set to `"sandbox"` (e.g. on staging) to point Square API calls at `https://connect.squareupsandbox.com` (`workers/routes/square-webhook.js`).                                                                   |
| `SQUARE_WEBHOOK_NOTIFICATION_URL` | unset; defaults to `${SITE_ORIGIN}/api/square-webhook`                                                                      | Optional explicit notification URL registered in Square Developer Dashboard for webhook signature verification (`workers/routes/square-webhook.js`).                                                           |

`UMAMI_WEBSITE_ID` is the one var that is deliberately duplicated from the site
(`assets/data/content.json` → `site.umamiWebsiteId`). The Worker has no
filesystem and no access to the build, and revenue reporting that stopped
because a static build changed would be the worst kind of failure, so it is
pinned here and `scripts/worker-analytics.test.js` fails when the two disagree.
It is an id, not a secret: it is on every page of the site in the tracker tag.

Points **per dollar** is deliberately NOT a var: it comes from
`assets/data/content.json`'s `site.loyaltyPointsPerDollar`, the same CMS field
the product-card badge reads, so the badge and the credit cannot disagree.

**One extra secret: `MAGIC_LINK_SECRET`.** It signs the unsubscribe tokens and
the points-balance tokens. With it unset the Worker sends **no marketing email
at all**, that is intended, not a bug: an email whose unsubscribe link cannot
be signed is an email that must not go out.

```bash
npx wrangler secret put MAGIC_LINK_SECRET   # 32+ random characters
```

**Optional secret: `KIT_API_KEY`** (Kit -> Settings -> Developer -> API keys,
a v4 key). With it set, `/api/newsletter-signup` creates subscribers via Kit v4
(and attaches them to `KIT_FORM_ID`, configured in `workers/wrangler.toml`) and
`/api/welcome-code` asks Kit
(`GET https://api.kit.com/v4/subscribers?email_address=...`, `routes/kit.js`)
and only mints a code for an address Kit reports as an **active** subscriber.
Without `KIT_API_KEY`, `/api/newsletter-signup` automatically falls back to
submitting to Kit's public form endpoint
(`https://app.kit.com/forms/<KIT_FORM_ID>/subscriptions`) so signups are never
silently dropped (and fails closed with 503 if neither `KIT_API_KEY` nor
`KIT_FORM_ID` is set), while `/api/welcome-code` cannot check subscription
status (the code still goes only to the inbox it was minted for, never on
screen, and the Worker logs a warning on every request). A Kit outage answers
503 rather than "on its way". `KIT_API_KEY` can read and edit the whole list, so
it is a secret, never a var.

```bash
npx wrangler secret put KIT_API_KEY         # Kit v4 API key
```

**The welcome code is first-order only in the Worker, not just in Stripe.**
Stripe's `restrictions.first_time_transaction` never fires for this shop:
checkout never passes an existing Customer, and Stripe treats a session
without one as a first-time transaction every time. So `/api/welcome-code`
mints nothing for an address with an order on file, and
`/api/promo-preview` and `/api/checkout` refuse a welcome code
(`promo.reason: "rejected"`) whose owner has ordered since
(`routes/promo-preview.js` `welcomeCodeOwnerHasOrdered`).

Rotating it invalidates every outstanding unsubscribe and points link. The
suppression list itself is unaffected, it is keyed on the address, not the
token, but old links stop resolving, so rotate only when you mean to.

**The cron.** `workers/wrangler.toml` has `[triggers] crons = ["7 * * * *"]`.
One hourly tick runs, in order, the `steps` array in `workers/checkout.js` (23
steps: 9 daily-gated maintenance sweeps plus 14 hourly/cadence jobs):

- `webhook-events sweep` — daily-gated 30-day default sweep of `webhook_events`
- `burned-token sweep` — daily-gated sweep of expired `burned_tokens`
- `order-auth-codes sweep` — daily-gated sweep of expired `order_auth_codes`
- `analytics-send sweep` — daily-gated 90-day sweep of `analytics_sends`
- `known-token sweep` — daily-gated 90-day sweep of remembered admin GitHub tokens
- `order-email sweep` — daily-gated 90-day sweep of `order_emails`
- `email-queue sweep` — daily-gated 90-day sweep of `email_queue` (180-day retention for `winback` rows)
- `square-sales sweep` — daily-gated 90-day sweep of `square_sales`
- `workshop-attendees sweep` — daily-gated 30-day post-workshop PII purge of `workshop_attendees`
- `inventory hold sweep` — hourly release of stale `inventory_holds` (35m / 14d async; cancels stale unpaid `pi_*` intents and sweeps expired pending `workshop_attendees`)
- `square sync` — hourly Square POS catalogue and inventory reconciliation
- `ship-notice sweep` — hourly check for newly shipped PaymentIntents
- `birthday club` — daily (9am `America/New_York`) birthday code minting
- `winback` — daily (9am `America/New_York`) 75-day lapsed-buyer winback code minting (`workers/routes/winback.js`)
- `restock alerts` — hourly back-in-stock notifications for `restock_signups`
- `low-stock check` — daily (8am `America/New_York`) low-stock owner summary
- `order digest` — daily owner pick-list digest
- `market reminders` — daily day-before local market reminders
- `pickup reminders` — daily day-before transactional pre-pickup reminders (`runPickupReminders`)
- `workshop reminders` — daily day-before transactional pre-workshop reminders (`runWorkshopReminders`)
- `reaction export` — monthly (1st of month) MoCRA `adverse_events` CSV export
- `scheduled gift cards` — hourly transactional delivery of due `gift_card_deliveries` (`runScheduledGiftCardDeliveries`)
- `email queue drain` — hourly marketing email queue drain

Hourly rather than daily because the abandoned-checkout recovery mail, scheduled
gift card dispatches, and stale
inventory-hold releases want to run within the hour and because an hourly job
retries itself; the birthday job is gated to 9am America/New_York and is
idempotent per member per year, so 24 ticks a day still send exactly one
birthday code.

**Stripe webhook events.** The endpoint must be subscribed to
`checkout.session.expired` as well as `checkout.session.completed`, that is
the event carrying the recovery URL. See step 4.

### 2d. The order digest and the size/scent question

Three automations that hang off orders. None is on the money path: all are
best-effort, each is gated by a CMS switch, and none can stop a checkout.

**The daily order digest** (`workers/routes/order-digest.js`, run from the
hourly cron). One email a day with the pick list: per order, the session id, the
buyer's FIRST NAME and city/state, and every line, with bundles expanded into
the products inside them and a build-your-own box expanded from the
`custom_box_N` metadata `checkout.js` writes. A gift order carries the signed
`/api/gift-note` print link, a local pickup names the market, and anything that
comes in more than one size or scent with nothing chosen is flagged
`NEEDS SIZE/SCENT CONFIRMATION`.

- **Nothing else is in it.** No email addresses, no street addresses, no
  postcodes, no totals, no gift-card codes, no gift-note text. Stripe stays the
  system of record; the digest is a packing aid.
- **Once a day**, via `claimDaily` in `state/job-state.js` (job `order-digest`),
  at `site.automations.orderDigestHour` in `assets/data/content.json` (default
  7, America/New_York, editable in `/admin`). 24 ticks send one email.
- Never twice: the query window is 26 hours so a missed tick recovers, and
  the newest session id of each run is kept in `job_state` under
  `order-digest-last`, which is where the next run stops.
- **Off** when `site.enableOrderDigest` is `false`, then it does not even call
  Stripe, and does not burn the day's claim.
- **A quiet day sends nothing.** Set the var `ORDER_DIGEST_WHEN_EMPTY = "true"`
  if you would rather get a "No new orders" note than wonder whether it ran.

**The per-order copy** (`emailOwnerOrderNotice` in `routes/stripe-webhook.js`,
on `checkout.session.completed`). The moment a session is paid (or fully
covered by a gift card), the shop inbox gets one email with what the bench
needs: every line with its quantity, size or scent, unit price and line total;
box contents and gift-set choices from metadata; discount, gift card applied,
shipping and total; the buyer's name and email; the gift note itself (recipient,
sender and message, verbatim); the FULL shipping address, or
`Local pick-up at <market>`; the order date; and the payment's link in the
Stripe Dashboard. Subject: `New order $30 -- 1× <first line> +N more`.

- **Not on the money path.** Only the checks that need no network run before
  the webhook answers; the rest is handed to `ctx.waitUntil`, like the revenue
  report. The event carries no line items, so the step lists them from
  `/checkout/sessions/{id}/line_items` in pages of 100 under a 5-second
  deadline; if that read fails or times out the email still goes out and says
  the lines are missing, and a list with `has_more` says "+more" rather than
  a wrong count. A Resend refusal is logged and swallowed, it never makes
  Stripe replay the event. Keyed `owner-order-email-<session id>` at Resend,
  so a redelivery sends one copy.
- **What it prints where.** The address is the one Checkout collected for
  shipping and nothing else, an all-gift-card order has none and is marked
  `Digital delivery -- no shipping`, never the card's billing address. A
  legacy `pickup_market_rejected` flag from older `checkout.js` sessions is
  still called out (current `checkout.js` rejects closed or unknown pickup
  markets with HTTP 409 `pickup_market_unavailable` instead of silently
  switching to shipping). Every line
  of a gift message is quoted in the plain-text body, and a buyer name is kept
  to one line, so neither can pose as the real Ship-to block.
- **Off** when `site.enableOrderEmails` is `false` ("Email me each order as
  it's paid" in `/admin`); the other gate is the recipient
  (`ORDER_NOTIFY_EMAIL` -> `RESTOCK_NOTIFY_EMAIL` -> the contact address).

**The size/scent confirmation** (`emailSizeConfirmation` in
`routes/stripe-webhook.js`, on `checkout.session.completed`). `workers/checkout.js`
records shopper variant choices for bundles (`bundleVariants` via
`resolveBundleVariantChoices`) and build-your-own boxes (`custom_box_N_choices`
metadata), so most orders already carry every member's selection. When a paid
order still contains a bundle or custom box whose contents have unchosen
`variants`, the buyer gets one email opening with
`site.automations.sizeConfirmationIntro`, listing what needs choosing and its
options, with `reply_to` set to the shop address so an answer arrives as an
ordinary reply. It is transactional, **no unsubscribe link, no suppression
check**, and keyed `size-confirm-<session id>` at Resend, so a redelivered
webhook asks once. A plain order, a bundle/box whose choices were all recorded
at checkout, or a bundle whose contents have no variants gets nothing.

| Var                       | Default                                                                      | What it does                                                    |
| ------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `ORDER_NOTIFY_EMAIL`      | falls back to `RESTOCK_NOTIFY_EMAIL`, then `orders@yallternativeliving.com` | Where the per-order copy, the digest and the gift-note link go. |
| `ORDER_DIGEST_WHEN_EMPTY` | unset                                                                        | `"true"` sends the digest on days with no orders too.           |

Both read `assets/data/products.json` for names, a bundle's `productIds` and a
product's `variants`, the same file the shop pages render from, so the pick
list cannot drift from the label. If it is unreachable the digest still goes out
with the Stripe line names unexpanded, and the size question is simply not asked.

### 2e. Restock alerts, low-stock notes, market reminders, pickup reminders, workshop reminders and the monthly reaction export

Six more jobs the hourly cron runs (`scheduled` in `checkout.js`): `restock alerts`
and `low-stock check` run before `order digest`, while `market reminders`,
`pickup reminders`, `workshop reminders`, and `reaction export` run after it. Like the digest, none of them is on the money path: each is gated
by a switch in `assets/data/content.json` (`site.*`, editable under Site
settings in `/admin`), each degrades to one logged line when its secrets are
unset, and none can stop a checkout. The daily and monthly ones keep their "last
ran" marker in the `job_state` table (`state/job-state.js`), which is what
turns twenty-four hourly ticks into one run.

**Back-in-stock alerts** (`runRestockAlerts` in `routes/restock.js`, every
tick). `POST /api/restock`, the "Notify me when it's back" box, stores the
address in `restock_signups` as well as emailing the owner. Each tick, it loads
`products.json` plus workshops from `events.json` (`loadProductIndex`), overlays
live D1 `inventory` counts (`availableCounts`), and sends pending signups whose
product/variant (or workshop) is now buyable an email opening with
`site.automations.restockEmailIntro`, through `sendMarketingEmail` (suppression
list, `List-Unsubscribe`, the visible opt-out line), keyed
`restock-${product.id}${variantSlug}-${hash}` at Resend (appending
`-${optionKey(variant)}` when a variant is set). For counted items, notifications
go out in FIFO waves of up to `2x` current stock (`RESTOCK_WAVE_MULTIPLIER = 2`,
capped at 50 rows per tick) with a 4-hour cooldown (`RESTOCK_WAVE_COOLDOWN_MS`)
before the next wave is sent if units remain. `notified_at` is set
after a successful send, and for a suppressed address, so it is not
reconsidered every hour, while a Resend refusal leaves the row for the next
tick. At most 50 rows per tick. Off when `site.enableRestockAlerts` is `false`.

**Low-stock note** (`runLowStockCheck`, same file, once a day at 08:00
America/New_York, job `low-stock`). One email to the owner listing every
product whose `stock` is at or under `site.automations.lowStockThreshold`
(default 3), with how many shoppers are waiting on a restock alert for each.
Nothing low means no email. Goes to `ORDER_NOTIFY_EMAIL`, then
`RESTOCK_NOTIFY_EMAIL`, then `shop@yallternativeliving.com`. Off when
`site.enableLowStockAlerts` is `false`.

**Market reminders** (`routes/market-alerts.js`, once a day at
`site.automations.marketReminderHour`, default 9, America/New_York, job
`market-reminders`). The events page's "Email me the next market date" form
posts to `POST /api/market-alerts`: JSON from the fetch upgrade in
`assets/js/events-market-alerts.js`,
or a plain form post with JavaScript off, which is answered with a 303 back to
`events.html?market-alerts=saved` (or `=error`), never with the address in
the URL. The row in `market_alert_subscribers` holds the lower-cased address,
when it arrived, and `consent_text`: the exact sentence the form showed, so
every subscriber's record says what they were told (the route's `CONSENT_TEXT`
and `assets/js/events-market-alerts.js`'s `MARKET_ALERT_CONSENT`, re-exported on
`main.js`'s test hooks, are asserted equal by the test). The
job reads `assets/data/events.json`, the file the page renders from, and
for every market starting TOMORROW sends each subscriber one reminder opening
with `site.automations.marketReminderIntro`, keyed `market-<event id>-<hash>`.
It is a marketing send: same suppression list, same unsubscribe link, one
opt-out stops everything. `last_event_id` on the row is what keeps a resumed
run from repeating anyone; 50 sends per tick, and a run that hits the cap or
has a send refused rewrites the day marker to `<day>:partial` so the next
hourly tick picks up the rest. Needs `MAGIC_LINK_SECRET` and `RESEND_API_KEY`;
without them it logs one line and does not claim the day. Off when
`site.enableMarketReminders` is `false`.

**Monthly reaction export** (`routes/reaction-export.js`, once a month on the
1st, job `reaction-export`). One email to the owner with a CSV of every
`adverse_events` row filed in the previous New York calendar month: every
column, `outcomes` flattened to `a|b`, `created_at` as ISO plus the raw epoch
in a trailing `created_at_ms` column, UTF-8 with a BOM so Excel opens it
cleanly, and any cell starting with `=`, `+`, `-` or `@` prefixed with an
apostrophe so a reporter's description cannot run as a formula on the owner's
machine. The subject carries the row count and the serious count; the body says
what a serious one requires (Form FDA 3500A within 15 business days). **A month
with no reports still sends**, with a header-only file, an unbroken run of
monthly files is the evidence that the check happened. Not a marketing send: it
goes through `sendEmail` with no unsubscribe link and no suppression check,
keyed `reaction-export-<YYYY-MM>` at Resend. A refused send re-opens the month
so the next tick retries, and the key means the file is never delivered twice.
Nothing is deleted, exporting is not archiving. Goes to `SAFETY_REPORT_EMAIL`,
then `RESTOCK_NOTIFY_EMAIL`, then `safety@yallternativeliving.com`. Off when
`site.enableReactionExport` is `false`.

| Setting, var or table                                                                               | Read by                          | What it does                                                                          |
| --------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------- |
| `site.enableRestockAlerts`, `enableLowStockAlerts`, `enableMarketReminders`, `enablePickupReminders`, `enableWorkshopReminders`, `enableReactionExport` | each job | `false` switches that job off without claiming its day or month. |
| `site.automations.lowStockThreshold` (default 3)                                                    | low-stock note                   | "At or under this" is low.                                                            |
| `site.automations.restockEmailIntro`, `marketReminderIntro`                                         | restock alerts, market reminders | The opening line of the shopper-facing email.                                         |
| `site.automations.marketReminderHour` (default 9)                                                   | market reminders                 | The New York hour the daily pass runs at. The low-stock note is fixed at 08:00.       |
| `RESEND_API_KEY` (secret)                                                                           | all six                          | No key, no send: the job logs one line and skips without burning its marker.          |
| `MAGIC_LINK_SECRET` (secret)                                                                        | restock alerts, market reminders | Signs the unsubscribe link. Without it no marketing email is sent at all.             |
| `RESTOCK_NOTIFY_EMAIL`, `ORDER_NOTIFY_EMAIL`, `SAFETY_REPORT_EMAIL` (vars)                          | low-stock note, reaction export  | Owner-side recipients; the fallback order is in each paragraph above.                 |
| `restock_signups`, `market_alert_subscribers`, `job_state` (D1, schema v4); `adverse_events` (v3)   | the jobs                         | The tables. `adverse_events` is only ever read by the export and is swept by nothing. |

Tests: `scripts/worker-restock.test.js`, `scripts/worker-market-alerts.test.js`
and `scripts/worker-reaction-export.test.js`, Node only, D1 emulated on
`node:sqlite`, Resend and the site JSON stubbed.

### 2f. Owner alerts, when the Worker itself breaks

Every failure used to be a `console.error` into the Worker's tail log, which is
ephemeral and which nobody reads. `workers/routes/alerts.js` (`alertOwner`)
emails the shop instead, through the same Resend helper as everything else.
Nothing to set up beyond `RESEND_API_KEY`: with the key missing the alert is
logged only.

| Site                                 | Key                             | When                                                                                     |
| ------------------------------------ | ------------------------------- | ---------------------------------------------------------------------------------------- |
| `checkout-internals.js` `isTaxEnabled` | `tax-probe`                   | The Stripe Tax probe failed (non-2xx or network) and checkout is failing open to no tax. |
| `routes/checkout-discounts.js` gift-card unwind | `gift-card-unwind:<session id>` | A session could not be expired or its coupon deleted after a ledger race; needs a hand.  |
| `routes/stripe-webhook.js` top-level | `webhook:<event type>`          | A handler threw after the D1 claim; the claim was released and Stripe will retry.        |
| `checkout.js` `scheduled`            | `cron:ensure-schema`            | The hourly cron could not verify the D1 schema (`ensureSchema`); all hourly steps were skipped until the next tick. |
| `checkout.js` `scheduled`            | `cron:<step label>`             | One scheduled step threw; the rest still ran (daily/monthly jobs and the 9 daily maintenance sweeps gated by `retention-sweeps` hold a single transient D1 blip until two consecutive ticks fail and dedupe for 24 hours). |
| `checkout.js` `scheduled`            | `cron:d1-outage`                | Two or more scheduled steps hit transient D1 errors in the same tick; collapsed into one alert (debounced + 24h when only daily/maintenance jobs are affected, immediate + 6h otherwise). |
| `routes/gift-card-deliveries.js`     | `gift-card-delivery-failed:<session id>:<unit key>` | A scheduled digital gift card email failed after `MAX_DELIVERY_ATTEMPTS` Resend attempts and needs a manual resend. |
| `routes/stripe-webhook.js` gift cards | `gift-card-missing-recipient:<session id>:<unit key>` | A paid gift card lacked a recipient (and buyer) email or valid amount and could not be issued automatically. |
| `routes/stripe-webhook.js` gift cards | `gift-card-fallback-buyer:<session id>:<unit key>` | A paid gift card lacked a recipient email, so it was issued to the buyer's email instead. |
| `routes/stripe-webhook.js` gift cards | `gift-card-revoke-spent:<session id>:<unit key>` | A refunded or disputed gift card already had balance spent or held when voided; needs manual review. |
| `routes/stripe-webhook.js` fulfill   | `express-shipping-tampered:<session id>` | Express checkout shipping address fields diverged from session metadata during payment confirmation; fulfillment was halted for manual verification. |
| `routes/stripe-webhook.js` fulfill   | `gift-card-commit-conflict:<session id>` | A gift-card reservation was no longer active when payment cleared; fulfillment was halted for manual verification. |
| `routes/stripe-webhook.js` dispute   | `dispute:created:<dispute id>`  | A Stripe chargeback was opened (`charge.dispute.created`); the D1 order was marked `disputed` and pending retention emails were cancelled. |
| `routes/stripe-webhook.js` dispute   | `dispute:closed:<dispute id>`   | A Stripe chargeback closed (`charge.dispute.closed`); reports the final outcome (`won`/`lost`) and updated D1 order status. |
| `routes/stripe-webhook.js` payment   | `payment-failed:<failure tag>`  | A non-routine/systemic Stripe payment failure occurred (`payment_intent.payment_failed`; ordinary card declines do not alert). |
| `routes/product-questions.js` Q&A    | `product-question:new`          | A shopper submitted a new pending product-page question awaiting moderation. |
| `routes/stripe-webhook.js` subs      | `subscription:renewal:<invoice id>`        | A Stripe Subscribe-and-Save renewal or immediate-shipment invoice was paid (`invoice.paid`). |
| `routes/stripe-webhook.js` subs      | `subscription:low-stock:<invoice id>`      | Live D1 stock for a renewing subscription item is below the renewal quantity. |
| `routes/stripe-webhook.js` subs      | `subscription:payment-failed:<invoice id>` | A Stripe subscription renewal invoice payment failed (`invoice.payment_failed`). |
| `routes/inventory.js` sell-out       | `inventory-sold-out:<product id>` | The last available unit of a tracked product sold out on an online order. |
| `routes/inventory.js` commit         | `inventory-late-commit:<session id>` | A paid order's hold had expired and its units were sold to another order before payment confirmation arrived (potential oversell). |
| `routes/client-report.js` telemetry  | `client-error:checkout`         | A browser JS error matching `checkout` was reported to `POST /api/client-report` (coarse dedupe key). |
| `routes/client-report.js` telemetry  | `client-error:cart`             | A browser JS error matching `cart.js` was reported to `POST /api/client-report` (coarse dedupe key). |
| `routes/retention-emails.js` drain   | `retention:<kind>`              | A queued customer email hit `MAX_SEND_ATTEMPTS` and was given up on.                     |
| `routes/retention-emails.js` loyalty | `loyalty:negative-balance:<session id>` | A refunded or disputed order reversed Alt-Points whose minted reward code(s) had already been spent, leaving the customer ledger negative. |
| `routes/referrals.js` clawback       | `referral:redeemed-clawback:<session id>` | A refunded or disputed referred order's $5 referrer reward code was already redeemed; attribution was locked as `revoked_redeemed`. |
| `routes/square-webhook.js` top-level | `square-webhook:<event type>`   | A Square handler threw after the D1 claim; the claim was released and Square will retry. |
| `routes/square-webhook.js` sale      | `square-unmapped:<variation id>` | An item sold at the register has no SKU the site recognises; that line was not counted.  |
| `routes/square-webhook.js` sale      | `square-short:<product id>`     | The register sold more of a product than the site had; the count stopped at zero.        |
| `routes/square-webhook.js` push      | `square-push`                   | Writing live counts to Square failed; the site's count is right, the register's is stale. |

Design points, all enforced by `scripts/worker-alerts.test.js`:

- **Never throws, never blocks.** `alertOwner` returns a settled promise and
  hands the work to `ctx.waitUntil`; every await inside degrades to a
  `console.error` carrying the marker `owner-alert <key>`, which the email
  tells the reader to search the Cloudflare log for.
- **One email per key per six hours.** The claim is one atomic upsert on the
  existing `job_state` table (`job = "alert:<key>"`) whose `WHERE` only lets
  the row be taken when the previous send is older than the window, so two
  isolates racing on the same failure cannot both win; an in-memory memo in
  front of it stops the repeats within an isolate from touching D1 at all.
  With no D1 the memo is the only cap, per isolate; if D1 is bound but fails,
  the dedupe falls back to the global `RATE_LIMIT_COUNTER` Durable Object (then
  the colo Cache API, then the isolate memo). No schema change: `job_state`
  is v4.
- **Masked.** Any gift-card code in the subject or body is reduced to its last
  four characters.
- Recipient: `site.alertEmail` in content.json (the CMS field "Emails to
  me · Where shop alerts go"), falling back to `ALERT_NOTIFY_EMAIL` (optional
  private Worker secret) -> `ORDER_NOTIFY_EMAIL` -> `RESTOCK_NOTIFY_EMAIL` ->
  `hello@yallternativeliving.com`. The site read uses `state/site-data.js`, so
  an unreachable content.json falls back to the env ladder rather than dropping
  the alert.

Add a site: `alertOwner(env, ctx, { key, subject, details })` with a `key` that
names the PROBLEM, not the occurrence (that is the dedupe unit), and a flat
`details` object of ids. Do not await it on the money path.

### 2g. The market register (Square), one shelf, two tills

The shop sells at markets and pop-ups through a Square register as well as
online. Until this existed the inventory ledger (`workers/state/inventory.js`)
heard only about online orders, so a Saturday's sales at a table left the site
still offering stock that was gone until somebody recounted by hand.
`workers/routes/square-webhook.js` makes the register a second writer to the
same ledger, and makes the ledger the register's source of truth:

- **Register -> site.** Square posts `payment.updated` when a payment
  completes, cash, card and tap alike; `source_type` is never consulted --
  and `order.updated` when an order completes, which also catches a giveaway
  or a 100% comp, which has no payment at all. The Worker reads the order's
  line items, turns each Square item into a product through its **SKU**, and
  takes the units off the shelf (`deductOnHand`). One deduction per Square
  ORDER however many payments (a split tender) or redeliveries it produces:
  `webhook_events` claims the event id, `square_sales` claims the order id.
- **Refunds.** `refund.updated` (COMPLETED) puts back exactly the lines the
  sale took, once, when the ORDER has now been refunded for all it collected
, the order, not the payment. A split tender is two payments for one
  sale; refunding the card half in full is a partial refund of the sale and
  moves nothing (the first version judged this per payment and would have
  restocked the whole order, red team, 2026-09-10). A return the register
  rings up as its own order is followed to the sale it returns
  (`returns[].source_order_id`). A partial refund is about the money, not the
  goods, and moves nothing: the same reading the Stripe route gives
  `charge.refunded`.
- **Crash-safe.** The claim is a `pending` row; the deduction and the move to
  `applied` are one guarded batch, so an isolate that dies between the two
  leaves a `pending` row the next delivery resumes, and two deliveries racing
  on it move the shelf once. Restock is the same shape.
- **Site -> register.** After any move of the shelf, an online order paid,
  expired or refunded, a register sale applied, the hourly reconcile, the
  live `available` count of every mapped product is written to Square as a
  `PHYSICAL_COUNT` for each of its item variations (Inventory API
  `BatchChangeInventory`), so the register shows the same "3 left" the site
  does. Only counts that moved since the last push are written, except on
  the hourly tick, which also reads Square's own counts and rewrites any that
  drifted from the ledger, so a webhook that failed for a day or a number
  typed into the Square Dashboard heals within the hour. The same tick
  unmaps any variation Square no longer lists, so a deleted item cannot make
  Square refuse the next push batch.
- **The map is the SKU.** In the Square Dashboard, an item variation's SKU
  set to a product id (`lavender-soak`) maps it; `lavender-soak/24-oz` maps
  too. Where the product has one count for all its sizes, every size of an
  item shares it and is pushed the same number. Where its sizes are counted
  separately (see "Stock counted per size" below), a variation maps to ONE
  size: by the option's own **Square SKU** in the CMS, else by the SKU's
  tail (`tank-top/L`), else by the variation's name in Square (`L`); a
  variation of such a product that names no size is left unmapped and the
  owner is emailed, because taking it off the wrong size would be worse than
  not counting it. Any string listed
  under the product's **Square SKUs** field in the CMS maps as an alias; and
  a bundle id maps to the bundle and counts its members. The first time an
  item that does not map sells, the owner is emailed which one
  (`square-unmapped:<variation id>`) and that line is otherwise ignored. The
  map (`square_catalog`) is re-read from Square's catalogue every hour by the
  cron, so a SKU fixed in the Dashboard takes effect within the hour.
- **Stock counted per size.** A product whose options ALL carry their own
  `stock` in `products.json` is counted per option: each size is its own
  ledger row, id `<product id>::<option key>` (the label lower-cased, runs
  of anything but letters and digits turned into `-`, so `1X` is
  `tank-top::1x`). The product's own `stock` is then ignored and "what is
  left" is the sum of the sizes still on sale. A count on only some options
  is refused by `qa-check.js` and read the old product-wide way by the
  Worker. The rule is one file, `workers/state/stock-units.js`; the build
  (`normalizeOptionStock()` in `scripts/build-site-data.js`) and the drawer
  (`optionCounted()` in `assets/js/cart.js`) carry copies because they
  cannot import it, and `scripts/stock-units.test.js` drives all three with
  one catalogue. The unit id is used wherever a product id was (`inventory`,
  `inventory_holds`, `square_catalog`), so there is no D1 migration; rows
  are seeded the first time a count is published, like any other. `GET
  /api/inventory` still answers per product, adding `options: {<label>:
  count}` for these, and never exposes a unit id.
- **Shortfall.** A register sale of more than the site had (a miscount, or a
  wrongly mapped item) takes what there is, stops at zero, and never below
  the units an open online checkout is holding, which were promised first --
  and emails the owner the difference (`square-short:<product id>`).
- **What is deliberately NOT done.** Square's own `inventory.count.updated`
  is not subscribed to: two systems each correcting the other on every change
  is a loop. The site's ledger is authoritative and Square is written TO; a
  count edited in the Square Dashboard is overwritten within the hour.
  Correct a count in the CMS ("Stock count"), never in Square.
- Switch: `site.enableSquareSync` in content.json (Site settings -> Shop
  -> "Sync stock with Square"). Off, verified events are acknowledged and
  ignored and nothing is pushed. Fails open to on if content.json cannot be
  read, a site outage must not stop market sales from counting.

Setup, in the OWNER's Square account (like Cloudflare: she creates, you
configure):

1. **developer.squareup.com -> Applications -> +**, signed in with the Square
   account the register uses. Name it "Y'allternative site".
2. **Credentials -> Production -> Access token** -> `SQUARE_ACCESS_TOKEN`
   (step 3). The calls need `ORDERS_READ`, `PAYMENTS_READ`, `ITEMS_READ`,
   `INVENTORY_READ` and `INVENTORY_WRITE`; the application's own access token
   from that page carries them all.
3. **Webhooks -> Subscriptions -> Add**, step 4b below. Copy the
   subscription's **Signature key** -> `SQUARE_WEBHOOK_SIGNATURE_KEY`.
4. The register's **location id** (Square Dashboard -> Account & Settings ->
   Business information -> Locations, or `GET /v2/locations`) ->
   `SQUARE_LOCATION_ID`, a `[vars]` entry in wrangler.toml, an id, not a
   secret. Without it sales still count down; the register just is not told
   what is left.
5. **In the Square item library**, give each item variation a SKU per the
   rule above and turn **Track inventory** on for it, so the pushed counts
   have somewhere to land. The next hourly tick maps the catalogue.

Verify: ring up one item at the register (a $0 comp is fine), watch
`GET /api/inventory` drop by one within a few seconds, and see the count
appear on the item in the Square Dashboard.

Schema v10 adds `square_sales` and `square_catalog` (workers/schema.sql).
Tests: `scripts/worker-square.test.js`. No `Square-Version` header is sent,
on purpose: Square applies the application's default version from the
Developer Dashboard, and the fields read are the stable ones.

### 3. Set the secrets

In the Cloudflare dashboard (the Worker -> Settings -> Variables and Secrets), or
with the CLI. Never as `[vars]` (except `GITHUB_CLIENT_ID`, which is a public
OAuth client ID), and never store secret values in a committed file:

**Required secrets (core checkout, webhooks, email delivery, and signed links):**

```bash
npx wrangler secret put STRIPE_SECRET_KEY      # required -- Checkout Sessions, Coupons, Promotion Codes, Customers write; Tax Settings read
npx wrangler secret put STRIPE_WEBHOOK_SECRET  # required -- from step 4; also keys gift-card code derivation
npx wrangler secret put RESEND_API_KEY         # required -- from the verified Resend account
npx wrangler secret put MAGIC_LINK_SECRET      # required -- 32+ random chars; signs unsubscribe, points, order-history, and gift-note links
```

**Optional / feature-gated secrets (set only when enabling the feature):**

```bash
npx wrangler secret put SQUARE_WEBHOOK_SIGNATURE_KEY  # optional (2g) -- verifies Square's signature; without it /api/square-webhook answers 404
npx wrangler secret put SQUARE_ACCESS_TOKEN           # optional (2g) -- reads Square orders, payments, and catalogue; writes stock counts
npx wrangler secret put TURNSTILE_SECRET_KEY          # optional -- enables Cloudflare Turnstile verification on public forms (skipped when unset; TURNSTILE_SECRET is also accepted as a legacy fallback alias)
npx wrangler secret put KIT_API_KEY                   # optional -- Kit v4 API key for /api/newsletter-signup and active-subscriber check in /api/welcome-code (falls back to public form with KIT_FORM_ID when unset)
npx wrangler secret put KIT_WEBHOOK_SECRET            # optional -- authenticates POST /api/kit-webhook for double opt-in (route answers 404 when unset)
npx wrangler secret put GITHUB_CLIENT_SECRET          # optional -- pairs with GITHUB_CLIENT_ID (var or secret) to restrict fulfillment dashboard auth to CMS OAuth app tokens only (set both or neither; id alone fails closed with 503)
npx wrangler secret put REVIEW_VOTE_SALT              # optional -- salts anonymized voter hashes in /api/reviews/helpfulness (falls back to MAGIC_LINK_SECRET when unset)
```

> Note on Turnstile and GitHub OAuth app pinning: `TURNSTILE_SECRET` is a
> legacy fallback alias read by `workers/routes/turnstile.js` and
> `workers/routes/health.js` if `TURNSTILE_SECRET_KEY` is unset; prefer
> `TURNSTILE_SECRET_KEY` for new setups. `GITHUB_CLIENT_ID` is not secret and
> may be set as a plain dashboard variable alongside the secret
> `GITHUB_CLIENT_SECRET`; leave both unset while signing in to the CMS with a
> pasted fine-grained token.

Non-secret configuration (`SITE_ORIGIN`, notification recipients, verified
Resend sender overrides, `TURNSTILE_HOSTNAMES`, `SHOP_POSTAL_ADDRESS`,
`GITHUB_REPO`, `KIT_FORM_ID`, `KIT_DOUBLE_OPT_IN`, Square vars, and retention
coupons/thresholds) lives in `[vars]` in `workers/wrangler.toml` and is
documented in the **Vars** table in step 2c above.

`MAGIC_LINK_SECRET` is also the salt for the `ip_hash` column on
`adverse_events`. Rotating it means older and newer rows hash the same visitor
differently, harmless (that column only ever groups abuse), but worth knowing
before anyone reads it as an identifier.

`STRIPE_WEBHOOK_SECRET` is load-bearing twice over: it verifies Stripe's
signature AND it is the HMAC key the purchased gift-card codes are derived from.
Rotating it makes future codes derive differently, which is fine, because
already-issued codes live in the ledger and are never re-derived, but a
webhook redelivery that straddles the rotation would issue a second card for the
same purchase. Rotate when no delivery is in flight.

### 4. Register the Stripe webhook

Stripe Dashboard -> Developers -> Webhooks -> Add endpoint:

```
https://yallternativeliving.com/api/stripe-webhook
```

Subscribe to all **16 active events** handled by `processStripeEvent` in
`workers/routes/stripe-webhook.js`:

- `checkout.session.completed`, runs order fulfillment — issuing (or scheduling)
  the gift cards an order bought, settling the hold on any gift card an order
  spent, committing held inventory, recording the order row in D1, scheduling
  retention emails, sending owner/buyer notifications, and crediting loyalty
  points — when `payment_status` is `paid` or `no_payment_required` (100%
  gift-card orders). Umami `Order Paid` revenue is booked **only** when
  `payment_status` is `paid` (skipping `no_payment_required` so gift-card
  revenue is not double-counted). An unpaid completion (a delayed-notification
  method such as ACH) is recorded as deferred and nothing is minted or debited,
  while the stock, workshop spots, and gift-card holds stay reserved (up to 14
  days from checkout) until the payment clears or fails,
- `checkout.session.async_payment_succeeded`, the delayed payment cleared;
  runs the same fulfillment steps `checkout.session.completed` would have. Never
  fires while only card payment is enabled, and costs nothing to subscribe,
- `checkout.session.async_payment_failed`, the delayed payment did not clear;
  releases the gift-card hold, deletes the ephemeral coupon, and releases held
  inventory (handled like an expired session),
- `checkout.session.expired`, releases the gift-card hold, deletes the ephemeral
  coupon an abandoned checkout leaves behind, releases held inventory, and
  schedules the abandoned-checkout recovery email when applicable,
- `charge.refunded`, puts the gift-card share of an order refunded IN FULL back
  on the card, restocks inventory for a full refund, and marks the order
  refunded in D1. A partial refund moves nothing. Do NOT also select
  `refund.created`: it fires for the same money,
- `payment_intent.succeeded`, fulfills paid Express Checkout
  (`POST /api/express-checkout`, `metadata.yl_checkout_flow === "express"`)
  PaymentIntents through the same idempotent fulfillment pipeline and records
  Stripe Tax transactions when `yl_tax_calculation_id` is present; non-express
  PaymentIntents (already fulfilled via `checkout.session.completed`) are
  ignored,
- `payment_intent.canceled`, releases gift-card holds and held inventory when an
  Express Checkout PaymentIntent is canceled (non-express PaymentIntents are
  ignored),
- `payment_intent.payment_failed`, emits a PII-free structured failure log and
  sends an owner alert (`payment-failed:<failure tag>`) for non-routine/systemic
  Stripe errors (`invalid_request_error`, `api_error`, `api_connection_error`,
  `rate_limit_error`, `idempotency_error`, `processing_error`,
  `authentication_required`), while ignoring ordinary card declines to avoid
  alert fatigue,
- `charge.dispute.created`, marks the matching D1 order as `disputed`, cancels
  pending unsent retention emails for that session, and immediately alerts the
  owner (`dispute:created:<dispute id>`) with reason, amount, evidence deadline,
  and tracking URL,
- `charge.dispute.closed`, updates the D1 order status from the final dispute
  outcome (`disputed_lost` when lost, or restores `shipped`/`paid` when won) and
  alerts the owner (`dispute:closed:<dispute id>`),
- `customer.subscription.created`, syncs a new Stripe Subscribe-and-Save record
  into D1 `subscriptions`,
- `customer.subscription.updated`, updates subscription status, renewal date,
  and cancellation flag in D1 `subscriptions`,
- `customer.subscription.deleted`, marks the subscription `canceled` in D1,
- `invoice.paid`, handles both `subscription_cycle` renewals and
  `subscription_update` immediate shipments (`amount_paid > 0`): updates
  `current_period_end`, inserts a D1 `orders` row (`in_...` / `pi_...`), deducts
  D1 `inventory` and syncs updated counts to Square (`tellRegister`), and sends
  `subscription:renewal` (plus `subscription:low-stock` if live D1 stock is
  below quantity),
- `invoice.upcoming`, emails active Subscribe-and-Save subscribers an advance
  transactional renewal notice (product details, renewal date, estimated total,
  and a clean `/orders.html` link), skipping canceled, paused,
  `cancel_at_period_end`, and bounced/invalid addresses and deduping via
  `order_emails` (`sub-renewal-notice`). Configure how many days before billing
  Stripe fires `invoice.upcoming` in Stripe Dashboard -> **Settings -> Billing
  -> Subscriptions and emails** (upcoming renewal event lead time, e.g. 3–7 days
  before billing),
- `invoice.payment_failed`, marks the subscription `past_due`, sends owner alert
  `subscription:payment-failed`, and emails the subscriber a transactional
  payment recovery notice linking to `/orders.html` (deduped via `order_emails`
  as `sub-payment-failed`).

Note on `payment_intent.updated`: Stripe has no `payment_intent.updated` event
and fires nothing when PaymentIntent metadata is edited. Saving in
`/admin/fulfillment.html` (`POST /api/fulfill-order`) updates D1 and sends
milestone emails immediately on save, while manual Stripe Dashboard edits are
picked up by the Worker's hourly `runShipNoticeSweep` cron (see **Marking an
order shipped** below).
`routes/stripe-webhook.js` keeps a dormant branch for `payment_intent.updated`
in case Stripe ever adds it; there is nothing to select for it in the Dashboard.

### 4b. Register the Square webhook

Square Developer Dashboard -> your application -> Webhooks -> Subscriptions
-> Add subscription, with the SITE's URL (routed directly to
`yallternative-checkout` via `yallternativeliving.com/api/*`):

```
https://yallternativeliving.com/api/square-webhook
```

Subscribe to exactly these three:

- `payment.updated`, a payment at the register completed (cash, card and
  tap alike); the order's items come off the shelf,
- `order.updated`, an order completed; catches the sale with no payment at
  all (a giveaway or a 100% comp). A paid sale fires both, and the second is
  a no-op because the sale is claimed per order. Square documents this event
  as Beta and its payload is a summary (`order_updated.{order_id, state}`),
  which is why the Worker reads the order itself. If a $0 comp at the register
  does not turn out to fire it, adjust the Stock count by hand for comps --
  paid sales never depend on it,
- `refund.updated`, a refund completed; once the WHOLE order has been
  refunded (every tender of a split sale) its items go back, a partial refund
  moves nothing. A return rung up as its own order is followed to the sale.

Do NOT subscribe to `inventory.count.updated`: the Worker writes counts TO
Square, and reacting to its own writes would loop. `payment.created` and
`refund.created` are accepted if ticked, they carry the same objects and
hit the same per-order claim, but are not needed.

Copy the subscription's **Signature key** into `SQUARE_WEBHOOK_SIGNATURE_KEY`.
Square signs the exact notification URL above plus the raw body (HMAC-SHA256,
base64, in `x-square-hmacsha256-signature`), and the Worker verifies against
`SITE_ORIGIN` + `/api/square-webhook` rather than `request.url`, so staging
hosts or host/scheme differences never break signature verification. If the subscription was
registered under any other string, set `SQUARE_WEBHOOK_NOTIFICATION_URL` to
it. There is no timestamp check, on purpose: unlike Stripe, Square retries
with the ORIGINAL body and `created_at` (with exponential backoff, for up to
24 hours, carrying `square-retry-number` and `square-retry-reason` headers),
so a five-minute window would refuse every legitimate retry. Replay is
defeated by the event-id claim instead, a replayed event finds its id
already claimed and does nothing. The 24-hour horizon is also why a 5xx from
this route matters more than one from the Stripe route: a cause not fixed
within a day is a sale the shelf never hears about, and the owner alert says
which order.

### Marking an order shipped

The owner's dashboard at `/admin/fulfillment.html` does this for her (it signs
in with GitHub through the CMS, see the route table above). By hand, an order
is marked shipped by adding metadata to its **PaymentIntent** in Stripe
(Payments -> the payment -> Metadata -> "Edit metadata"). Three keys, all
optional except the first:

| Key                  | Value                                                        |
| -------------------- | ------------------------------------------------------------ |
| `fulfillment_status` | `shipped`, `delivered`, `fulfilled`, or `ready_for_pickup`   |
| `tracking_url`       | the carrier's tracking link, `https://…`                     |
| `shipped_at`         | free text, shown on the order-status page                    |

Saving in `/admin/fulfillment.html` (`POST /api/fulfill-order`, accepting
`payment_intent` for paid orders or `session_id` for `$0`/no-PaymentIntent
orders) writes D1 immediately (`mergeShipment` / `mergeShipmentBySession`) and
triggers milestone emails (`emailShipNotice` / `emailSessionFulfillmentNotice`)
immediately on save for `shipped`, `delivered`, `fulfilled`, and
`ready_for_pickup`. That does three things right away: `orders.html` (and
`/api/order-status`) reflects the updated status and Track button, the customer
gets the milestone notice (`routes/ship-notice.js`), and the post-purchase
sequence is re-anchored on the real dispatch date instead of the assumed one
(`routes/retention-emails.js`).

Set the status and the tracking link in the SAME save if you can. Each milestone
is deduped per order in `order_emails` (`ship_notice`, `delivered_notice`,
`pickup_ready`) so distinct milestones (such as `shipped` followed later by
`delivered`, or `ready_for_pickup`) each send immediately on save, while a
later correction to the same milestone's tracking URL updates the status page
without emailing the customer twice.

**Manual Stripe edits must be on the PaymentIntent, not the Checkout Session or
the Charge.** That is the object `state/stripe-orders.js` reads. Because Stripe
fires **no webhook event** for a metadata edit on a PaymentIntent (there is no
`payment_intent.updated`; checked against Stripe's event list 2026-09-04),
manual Stripe Dashboard edits (and any transient D1/email blips from a dashboard
save) are reconciled by the Worker's hourly cron: `runShipNoticeSweep` in
`routes/ship-notice.js` lists the last 45 days of PaymentIntents and emails any
order milestone not yet recorded in `order_emails`. Dashboard saves send
immediately on save; manual Stripe Dashboard metadata edits send within the hour.

Copy the signing secret (`whsec_…`) into `STRIPE_WEBHOOK_SECRET`.

That URL routes directly to `yallternative-checkout` via the Cloudflare Worker
Route `yallternativeliving.com/api/*` (declared in `workers/wrangler.toml`,
with `workers_dev = false` in production). Cloudflare passes the raw request
body through unchanged so Stripe's webhook signature verifies over the exact
bytes. (`routeOf()` in `workers/checkout-internals.js` still accepts unprefixed paths like
`/stripe-webhook` for backwards compatibility with older direct calls and unit
tests.)

Test mode first: run a real test-mode Checkout that buys a gift card, confirm the
recipient email arrives with a `YALL-XXXX-XXXX-XXXX` code, check that code on the
site's balance page, then spend it in a second test-mode Checkout and confirm the
balance goes down.

### 5. Retire the old Netlify site

Once DNS has cut over to Cloudflare and live verification passes, delete any
remaining environment variables (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`RESEND_API_KEY`, `RESTOCK_NOTIFY_EMAIL`, `RESTOCK_FROM_EMAIL`,
`GIFT_CARD_FROM_EMAIL`, `FROM_EMAIL`) and disable/delete the old Netlify site
so nothing stale or secret remains on a retired host.

Delete the old Stripe webhook endpoint (if any legacy endpoint remains; the
live webhook is `/api/stripe-webhook` in `workers/routes/stripe-webhook.js`)
**after** the Worker has processed real events, not before. Both can run at
once for observation only: `claimEvent` makes double processing impossible
_within_ one deployment, not across two.

### 6. Optional: the Rate Limiting binding

`workers/state/rate-limit.js` uses `env.RATE_LIMITER` when it exists and falls
back to an exact Durable Object counter when it does not, so the shipped
configuration (binding commented out in `wrangler.toml`) works as-is. Enabling
the binding trades exactness for cost: it is free and storage-free, but enforced
per Cloudflare location rather than globally. Check whether it is offered on this
account's free plan before relying on it, the instructions are in
`wrangler.toml` next to the commented block.

### 7. A staging copy of the Worker (Stripe test keys)

`wrangler.toml` carries an `[env.staging]` block that deploys the same code as
a second, separately named Worker, `yallternative-checkout-staging`, with its
own vars, bindings and secrets. Production is untouched: `wrangler deploy`
with no `--env` still deploys `yallternative-checkout` exactly as before, and
Workers Builds (Option A) only ever builds the top-level config.

What the block does and does not carry:

- **Vars** are not inherited between environments in wrangler, so the block
  repeats them, with `SITE_ORIGIN` left as a placeholder for the preview
  site's URL (see step 3 below).
- **Durable Objects** bind to the same two classes; each environment gets its
  own storage, so staging gift cards never touch live balances.
- **Cron** is switched off (`crons = []`): a staging Worker must not send
  birthday codes or digests against a shop's real mailbox every hour.
- **D1** is deliberately NOT bound until a staging database exists. A
  `[[d1_databases]]` block with a made-up id fails the deploy outright (see the
  header of `wrangler.toml`), and the Worker degrades cleanly without the
  binding. Create one, paste its id, uncomment the block.
- **Secrets are dashboard-only**, per environment: the staging Worker has its
  own `STRIPE_SECRET_KEY` etc., and they must be Stripe TEST-mode keys.

To stand it up (from `workers/`):

1. `npx wrangler deploy --env staging`, creates the Worker. Note the
   `*.workers.dev` URL it prints.
2. Secrets, in the Cloudflare dashboard: Workers & Pages ->
   `yallternative-checkout-staging` -> Settings -> Variables and Secrets ->
   add `STRIPE_SECRET_KEY` (a **test-mode** restricted key, `sk_test_…`, with
   the same permissions as production), `STRIPE_WEBHOOK_SECRET` (from a
   test-mode webhook endpoint pointed at
   `https://yallternative-checkout-staging.<account>.workers.dev/api/stripe-webhook`
, Stripe Dashboard, toggle **Test mode**, then Developers -> Webhooks ->
   Add endpoint, same events as step 4), `RESEND_API_KEY` (the same key is
   fine; alerts and order copies then go to the staging `ORDER_NOTIFY_EMAIL`)
   and `MAGIC_LINK_SECRET` (any 32+ random characters, different from
   production). Or `npx wrangler secret put NAME --env staging`.
3. Point a staging storefront preview at it. Update `SITE_ORIGIN` in the
   staging Worker vars to the staging `yallternative-site-staging` URL so the
   Worker's CORS check and catalogue reads agree, and never merge temporary
   staging origins to `main`.
4. Optional D1: `npx wrangler d1 create yallternative-state-staging`, paste the
   id into the commented `[[env.staging.d1_databases]]` block, then apply
   `workers/schema.sql` and stamp `schema_version` (or deploy with
   `npm run deploy -- --staging --deploy-worker`).

Tear it down with `npx wrangler delete --env staging` when the test is done;
an idle staging Worker with a test key costs nothing but is one more thing
with a public URL.

## What the gift-card ledger does and does not guarantee

Gift cards are **stored-value balances in a `GiftCardLedger` Durable Object**,
one object per code. Stripe holds no balance at all: a redemption mints a
single-use `amount_off` coupon for the amount the ledger agreed to hold, and
that coupon is the only thing Stripe ever sees.

This replaced a design where the card _was_ a Stripe Promotion Code. Two things
that used to be documented limits are now closed:

- **Double-spend (audit C-2) is closed.** Every request for a code lands on the
  same Durable Object, which processes one at a time, so `reserve` either takes
  the whole amount or refuses. Two tabs with the same $50 card and a $40 basket
  each: the first holds $40, the second is refused with a 409 ("That gift card
  balance changed; please re-apply it."), its coupon is deleted and its session
  is expired so it cannot be paid. A `CHECK (balance_cents >= 0)` constraint
  means even a logic bug cannot persist a negative balance.
- **The balance endpoint is throttled.** 10 lookups a minute per IP, plus the
  same generic 404 for "no such code", "spent" and "no balance", plus
  `no-store`, plus a code space of 32^12 (~1.15e18) instead of 36^8 with modulo
  bias.

What is still true and worth knowing:

- **Standard holds are released after 24 hours; async-payment holds extend to 14 days.** The Durable Object's alarm
  sweeps reservations older than a Stripe session's maximum life (24h), while
  delayed-notification payment methods (e.g., ACH/SEPA) call `extend()` to hold
  the balance for 14 days (`ASYNC_PAYMENT_HOLD_MS`) while payment clears. A shopper who
  abandons a checkout normally gets the money back immediately (Stripe sends
  `checkout.session.expired`); the alarm is the backstop for an event that never
  arrives.
- **Client IP rate-limit keying uses Cloudflare's edge header directly.**
  `clientIp()` (`workers/routes/http.js`) directly trusts `CF-Connecting-IP`
  (set by Cloudflare's edge, unforgeable with Netlify's proxy hop removed),
  falling back to the last valid `X-Forwarded-For` entry only when
  `CF-Connecting-IP` is absent (local unit tests / mocks), else `"unknown"`.
- **Tax treatment is unchanged.** A redemption still reaches Stripe as a
  discount, so Stripe rates the reduced amount, while tax law generally treats a
  gift card as a payment method. The balance is real now; the tax shape is not
  something this layer can fix.
- **Codes are immutable.** A card's Durable Object is addressed by its code, so
  reissuing a card under a new code does not carry its balance across.

## CSP reminder

If you deploy either Worker on your own domain path (e.g. `/api/*`), no CSP
change is needed (same origin). If you host Stripe Checkout redirects, Stripe
handles its own page. If you embed the Turnstile widget, set
`site.turnstileSiteKey` in `assets/data/content.json` and run
`npm run build-security-headers` — `scripts/build-security-headers.js`
automatically adds `https://challenges.cloudflare.com` to `script-src`,
`frame-src`, and `connect-src` without manual CSP edits.
