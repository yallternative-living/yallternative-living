# Snipcart -> Stripe migration record

> **Status: Complete (live in production).** Snipcart has been fully removed
> from this codebase and replaced with the first-party cart
> (`assets/js/cart.js` + `assets/css/cart.css`) backed by the live Cloudflare
> Worker (`workers/checkout.js`, D1 `STATE_DB`, and Durable Objects
> `GIFT_CARD_LEDGER` and `RATE_LIMIT_COUNTER`).
>
> **Single source of truth for live operations:** Use
> [`workers/README.md`](../workers/README.md) for current Worker deployment,
> environment variables, secrets, cron jobs, owner alerts, and the required
> Stripe webhook event subscriptions (Step 4). This file is kept as a concise
> historical record of the Snipcart -> Stripe transition.

## What changed in the migration

1. **Checkout Worker (`workers/checkout.js`):** Replaced Snipcart with
   server-authoritative Stripe Checkout Sessions (and later Express Checkout)
   that validate catalog prices and gift-card amounts server-side against
   `assets/data/products.json`.
2. **On-site cart (`assets/js/cart.js` + `assets/css/cart.css`):** Replaced
   Snipcart's hosted script and `.snipcart-*` classes with a first-party
   accessible popover cart drawer (`.yl-add-item`, `.cart-toggle`,
   `.cart-count`), unit-tested in `scripts/cart-engine.test.js` and
   `scripts/cart.test.js`.
3. **Gift cards (`GiftCardLedger` Durable Object):** Custom gift-card amounts
   ($10-$500) are clamped server-side, stored-value balances live in the
   `GiftCardLedger` Durable Object (`GIFT_CARD_LEDGER` — not D1 and not Stripe
   Promotion Codes), and codes are emailed via Resend.
4. **Analytics (`thank-you.html` + server-side webhook):** Browser `Purchase`
   events on `thank-you.html` are best-effort funnel pings without revenue;
   authoritative `Order Paid` revenue is booked server-side by
   `workers/routes/stripe-webhook.js` (see `docs/ANALYTICS.md`).
5. **Security headers, build, QA, and service worker:** Removed all
   `cdn.snipcart.com` / `*.snipcart.com` references from
   `scripts/build-security-headers.js`, deleted `assets/data/snipcart-products.json`,
   updated `scripts/build-site-data.js` and `scripts/qa-check.js` (including a
   CSP regression guard against Snipcart leftovers), and configured `sw.js` to
   precache `/assets/js/cart.js` while excluding `/assets/css/cart.css`
   (lazy-loaded on demand via `ensureCartCss()` in `assets/js/cart.js`) and
   `thank-you.js` from `ASSETS_TO_CACHE` and bypassing `/thank-you.html` and
   `/thank-you` (`Cache-Control: no-store`).

### 6. Fulfillment = Stripe webhook, NOT the redirect

- **Never treat the `thank-you.html` success redirect as proof of payment:** a
  dropped connection loses it, and browser redirects cannot be trusted.
  `thank-you.html`'s analytics ping is explicitly best-effort for this reason.
- Authoritative fulfillment runs in `workers/routes/stripe-webhook.js`
  (`POST /api/stripe-webhook`, attached directly via the Cloudflare Worker
  Route `yallternativeliving.com/api/*` and moved out of the retired
  `netlify/functions/` directory). On `paid` and `no_payment_required` (100%
  gift-card) orders it
  settles or mints gift-card balances in the `GiftCardLedger` Durable Object,
  commits inventory and records the order row in D1 `STATE_DB`, schedules
  post-order retention emails, sends owner/buyer notifications, and credits
  loyalty points; server-side `Order Paid` revenue in Umami is booked only for
  `paid` orders (never `no_payment_required`, to avoid double-counting gift
  cards).
- **Required Stripe webhook events, secrets, & deploy steps:** See
  [`workers/README.md` Step 4 ("Register the Stripe webhook")](../workers/README.md#4-register-the-stripe-webhook)
  for the complete, authoritative list of required Stripe events and endpoint
  setup, and [`workers/README.md` Step 3 ("Set the secrets")](../workers/README.md#3-set-the-secrets)
  alongside `[vars]` in [`workers/wrangler.toml`](../workers/wrangler.toml) for
  the environment variable reference.

## Cost after migration

| | Snipcart (before) | Stripe (now) |
| --- | --- | --- |
| Monthly minimum (under $1k/mo sales) | **$20/mo** | **$0** |
| Per transaction | 2% + gateway fee | 2.9% + 30¢, no platform fee |
| On-site cart | Snipcart-hosted | First-party `cart.js` (owned, no vendor) |
| PCI scope | SAQ A | SAQ A (Stripe hosts card form) |

At low volume, removing the $20/month floor is the primary savings.
