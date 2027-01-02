# The state layer, architecture, and design decisions

> **Ownership boundary:** This file is the single source of truth for **state
> layer architecture decisions, free-plan budgets, and design trade-offs**. For
> the complete HTTP route inventory, environment variables, secrets, and
> deployment checklist see [`workers/README.md`](../workers/README.md); for the
> `workers/state/` module inventory, current schema version, D1 table count, and
> per-module storage contracts see
> [`workers/state/README.md`](../workers/state/README.md).

**Status: live in production.** The bindings are live in `workers/wrangler.toml`
(D1 database `yallternative-state`, `database_id = "7039063c-e2dd-41c3-bcb6-f17ac785e972"`,
hourly cron `["7 * * * *"]`, and SQLite-backed Durable Objects `GiftCardLedger`
and `RateLimitCounter` exported by `workers/checkout.js`). The D1 schema in `workers/schema.sql` is applied at deploy time
(`scripts/deploy-site.js --deploy-worker`) and verified at isolate cold start
by `workers/state/migrations.js` (see [`workers/state/README.md`](../workers/state/README.md)
for the current schema version, table count, and module inventory). Gift cards, the Stripe and
Square webhooks, live inventory, order status/history, claims, change requests,
restock, retention, and loyalty points all run on this layer.

**Audience:** whoever changes this next. Read
[`workers/state/README.md`](../workers/state/README.md) for the module contracts
and [`workers/README.md`](../workers/README.md) for the route table and deploy
checklist; this document explains _why the layer looks like this_, what it
costs, and how the subsystems fit together.

## 1. The problem

Six audit findings share one root cause: **this shop has no server-side state.**

| Finding         | What it actually is                                                                                                                          |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| C-1             | Store credit minted from `localStorage["yl_loyalty_points"]`. No ledger exists, so a `POST {"points":500}` is a $25 unlimited-use coupon.    |
| C-2             | Gift cards applied in the cart drawer are never debited. Two tabs double-spend; the balance checker keeps reporting the full amount.         |
| H-5             | Refund balance restoration is dead code and would double-restore if wired: two event types, two different idempotency keys, neither durable. |
| H-6             | Order status fabricates a confirmed order for any input. There is nothing real to look it up against.                                        |
| H-9             | A sub-step failure 500s the whole webhook, so Stripe retries forever and re-runs the steps that already succeeded.                           |
| Medium/Payments | Balance lookup is an unthrottled validation oracle over a ~1e9 code space; `submit-restock` claims a rate limit it does not have.            |

Stripe is a fine system of record for _orders_. It is not a ledger: promotion
codes have no reserve-then-settle primitive, and a webhook handler with no
durable "have I seen this event" table cannot be idempotent. The missing piece is
a small amount of strongly consistent, server-owned state.

## 2. What was chosen, and what was rejected

### Chosen: SQLite Durable Objects + D1, both on the Workers Free plan

**Gift-card balances → a Durable Object per code.** Every request for
`YALL-GIFT50` is routed by `idFromName("YALL-GIFT50")` to the same object, in one
location, and processed one at a time. That serialisation, not any clever SQL , 
is what makes "check the balance, then take it" safe when two tabs check out at
once. The object's SQLite storage keeps the balance, the reservations and an
append-only ledger, updated together in one `transactionSync`.

**Webhook claims, points and burned tokens → D1.** These are keyed by
high-cardinality random ids (`evt_…`, an email, a `jti`) and are never contended:
two deliveries of one Stripe event arrive minutes apart, not microseconds. They
need one cheap conditional insert, not a serialisation domain. `INSERT OR IGNORE`
plus `meta.changes` is exactly that, at one query per webhook.

**Stripe stays the payment system of record; D1 holds an order-history
projection.** `stripe-orders.js` reads through to the Stripe API and sanitises
single-order `/api/order-status` lookups directly from Stripe. Because Stripe
has no cheap "every session for this address" query, D1 also stores an
email-hashed `orders` projection (`workers/schema.sql`) written once per paid
Checkout Session to power passwordless customer order history (§4.10).

### Rejected

| Option                                       | Why not                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Workers KV**                               | Eventually consistent, a balance read can return a stale value for up to a minute, which is a double-spend by design. The free plan also caps writes at **1,000/day**; one busy Saturday of reserve+commit traffic would exhaust it and fail silently. Disqualified twice over.                                                                   |
| **Netlify Blobs**                            | Keeps the money path on Netlify, where finding H-23 already bites: Netlify meters builds in credits and when the allowance is exhausted **every project pauses**, webhook function included (see `AGENTS.md`). A ledger that stops answering mid-month is worse than no ledger. |
| **Supabase / Neon / PlanetScale free tiers** | All pause or sleep an idle free project (a cold start in a webhook handler risks a Stripe timeout, and a paused database silently drops the money path), all add a network hop from the Worker, all need a connection strategy Workers do not natively have, and all put customer data in a fourth vendor the privacy policy does not name (H-14). |
| **Cloudflare Queues**                        | Not on the free plan.                                                                                                                                                                                                                                                                                                                              |
| **Stripe metadata as the ledger**            | This is what C-2 already tries. Metadata has no atomic read-modify-write, a 50-key cap per object (already the cause of H-8), and no way to hold a reservation.                                                                                                                                                                                    |
| **Doing nothing until there is a paid plan** | The findings are live on a production storefront.                                                                                                                                                                                                                                                                                                  |

## 3. Free-plan budget

Assumptions: **~1,000 orders/month (≈35/day)**, a 3× peak day, roughly 10 gift
cards sold a month, and 20× the order volume in public balance/status lookups.

| Resource            | Free limit                            | This shop, per day                                                          | Headroom   |
| ------------------- | ------------------------------------- | --------------------------------------------------------------------------- | ---------- |
| Worker requests     | 100,000/day                           | ~2,000 (all `/api/*` traffic)                                               | 50×        |
| **DO requests**     | 100,000/day                           | reserve + commit + release ≈ 3/order ≈ **105**, plus balance checks ≈ 700   | ~100×      |
| DO rows written     | 100,000/day                           | ~5 rows per gift-card mutation ≈ **500**                                    | 200×       |
| DO rows read        | 5,000,000/day                         | a card's ledger is tens of rows; ~10k                                       | 500×       |
| DO storage          | 5 GB                                  | a card is < 2 KB after a year of use; hundreds of cards ≈ 1 MB              | irrelevant |
| **D1 rows written** | 100,000/day (**hard-enforced daily**) | 1 claim + 1 done + 1 loyalty credit per order ≈ **105**, plus burned tokens | ~900×      |
| D1 rows read        | 5,000,000/day                         | indexed lookups by email/event id; ~5k                                      | 1000×      |
| D1 storage          | 500 MB per database, 5 GB total       | ~200 bytes/row; 1,000 orders/month ≈ 0.7 MB/year                            | decades    |
| Stripe API calls    | n/a                                   | 1 per order-status lookup, 1 per checkout                                   |, |

The margins are not close, which is the point: the design is chosen so that a
bad day cannot push the shop past a hard daily limit. Two things could:

1. **Enumeration of the gift-card balance endpoint.** Each lookup is one DO
   request; 100k guesses in a day would exhaust the daily DO allowance and take
   the balance checker offline for everyone. Three things stand in the way now:
   the route is rate-limited to 10/min per IP, the code space is 32^12 rather
   than the biased ~1e9 the Medium finding measured (§4.3), and enabling the
   **Rate Limiting binding** would move the counting off Durable Objects
   entirely (§6.1). As shipped, the DO counter is what runs, so a distributed
   attacker still spends the budget one request at a time, the binding is the
   answer if that ever happens.
2. **A webhook retry storm.** Bounded by `claimEvent`: a redelivery is one
   indexed read and no writes.

D1's free limits are enforced daily and **hard**, over the line, writes fail
rather than bill. Operational tables are bounded by daily-gated sweepers:
`sweepOldEvents` prunes `webhook_events` after its 30-day default
(`DEFAULT_SWEEP_DAYS = 30` in `workers/state/webhook-events.js`),
`sweepBurnedTokens` removes expired `burned_tokens`,
`sweepExpiredOrderAuthCodes` removes expired `order_auth_codes`, 90-day
retention sweeps bound `analytics_sends`, known admin tokens, `order_emails`,
`email_queue`, and `square_sales`, and the `workshop-attendees sweep`
(`purgePastWorkshopAttendeePii`) purges guest PII and allergy notes 30 days
after each workshop date passes. Customer and regulatory records (`orders`, `adverse_events`, and
`gift_card_deliveries`) are intentionally not swept.

## 4. What is wired to what

### 4.1 The bindings

`workers/checkout.js`, the Worker's `main`, re-exports the classes, which is
what makes a `class_name` in a binding legal:

```js
export { GiftCardLedger } from "./state/gift-card-ledger.js";
export { RateLimitCounter } from "./state/rate-limit.js";
```

`workers/wrangler.toml` declares `GIFT_CARD_LEDGER`, `RATE_LIMIT_COUNTER`, the
`new_sqlite_classes` migration and `STATE_DB`. The optional `RATE_LIMITER`
binding stays commented out: `checkRateLimit` uses it when present and falls back
to the exact Durable Object counter when it is not, so the shipped configuration
works either way (§6.1).

### 4.2 The route contract and envelope

For the complete 60-route inventory (methods, request shapes, and status codes),
see the route table in [`workers/README.md`](../workers/README.md). Every route
shares these architectural guarantees:

- **Envelope and CORS:** JSON API endpoints return `Cache-Control: no-store`
  (public feeds `/api/catalog.json` and `/api/merchant-feed.xml` send public
  cache headers, and `/api/gift-note`, `GET/POST /api/unsubscribe` (for HTML
  preference-center form submissions), and `GET /api/birthday-club/confirm`
  render HTML). CORS is restricted to the apex
  and `www` origins with `Vary: Origin`, `OPTIONS` answers 204 preflight, and
  unknown paths return a JSON 404.
- **Direct zone route:** `yallternative-checkout` (`workers/wrangler.toml`)
  is attached directly via the Cloudflare Worker Route
  `yallternativeliving.com/api/*` (with
  `compatibility_flags = ["global_fetch_strictly_public"]` so same-zone catalog
  fetches do not hit Error 1042, and `workers_dev = false` in production).
  `routeOf()` in `workers/checkout-internals.js` still accepts both `/api/<path>` and
  unprefixed `/<path>` spellings for backwards compatibility with older direct
  calls and local tests.

Key security and privacy invariants across the routes:

- **`amountTotal` is cents**, as Stripe reports it. `amountTotalCents` carries the
  same number so no caller has to guess at the unit.
- **`/api/order-status` never returns the street address, the phone number or the
  email.** A wrong email and a session that does not exist return a
  byte-identical `404`, so the endpoint cannot be used to test whether a `cs_…`
  is real.
- **A gift-card balance miss is one answer.** "No such code", "issued but spent"
  and "zero balance" all return the same 404 and the same sentence. A malformed
  code is the exception, that is a typo the shopper can fix, it costs no lookup,
  and it reveals nothing.
- **The restock honeypot returns the success shape**, sends nothing, and logs
  nothing. The birthday-club honeypot behaves identically.
- **`/api/loyalty-balance` never answers on an email alone.** Either a signed
  `orders-session` Bearer token or a signed `points` token from a post-purchase
  email (minted for the address in the request) is required. This is audit
  finding C-1 in read-only form: knowing somebody's address is not
  authorisation to see what they spent.
- **No unsubscribe URL contains an address.** The token is
  `<unsub_id>.<signature>` where `unsub_id` is an HMAC of the address under
  `MAGIC_LINK_SECRET`, truncated, one-way, unguessable, and resolved back to an
  address only by `email_contacts` inside the Worker. The signature is checked
  before any database read, so the endpoint is not an enumeration oracle.
- **The birthday club stores `MM-DD` and nothing else.** There is no year in the
  form, no column that could hold one, and the route refuses `1990-06-14`.

Rate limits, per IP, via `checkRateLimit`: 10/min on the balance route, 5/min on
order status and restock. `clientIp()` (`workers/routes/http.js`) directly
trusts `CF-Connecting-IP` (set by Cloudflare's edge and unforgeable now that
Netlify's proxy hop is removed), falling back to the last valid
`X-Forwarded-For` entry only when `CF-Connecting-IP` is absent (local unit
tests / mocks), else `"unknown"`.

### 4.3 Gift cards: what each event does

| Trigger                                          | What happens                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cart applies a gift card (`/api/checkout`)       | `getBalance()` → cap the discount at `balanceCents` → mint a single-use `duration:"once"` coupon → create the session → `reserve({sessionId, cents})`. Reserving LAST means a failed Stripe call leaves no hold. If `reserve` refuses, the coupon is deleted, the session is **expired** (so nobody can return to that tab and pay a discounted total), and the shopper gets a 409. |
| `checkout.session.completed`, order used a card  | `commit({sessionId})` from `session.metadata.gift_card_redeemed_code`, then a balance-update email. Idempotent.                                                                                                                                                                                                                                                                     |
| `checkout.session.completed`, order bought cards | for each `gift_card_N_*` group expanded by `_qty`: derive the code, `issue(...)`, email recipient and buyer.                                                                                                                                                                                                                                                                        |
| `checkout.session.expired`                       | `release({sessionId, reason:"session_expired"})` and delete the ephemeral coupon.                                                                                                                                                                                                                                                                                                   |
| `charge.refunded`                                | find the session (or Express PaymentIntent) by `payment_intent`. **Partial refunds restore `0` cents** (`restoredCents: 0`, no-op for gift cards). **Full refunds only** trigger `revokePurchasedGiftCards` (cancelling scheduled/failed deliveries and voiding remaining unspent balance on purchased cards) and restore applied redemptions (skipping `session.recovered_from` sessions, minus any amount already restored for that charge). |
| Every webhook, before anything else              | `claimEvent(db, event.id, event.type)` → work → `markEventDone`; `releaseEvent` in the catch. Each sub-step has its own try/catch, so one failure cannot block the others (H-9).                                                                                                                                                                                                    |
| Unpaid session / async-payment hold              | standard holds expire after 24h via the Durable Object's alarm; delayed-notification / async-payment sessions (e.g., ACH/SEPA) extend active holds to 14 days (`ASYNC_PAYMENT_HOLD_MS`) via `extend()` so the 24h alarm cannot release the balance while payment is still clearing. |

**Stripe promotion codes are out of the gift-card path entirely.** There is no
rollover, no per-card promotion code, and the webhook never inspects
`session.discounts`. `workers/checkout.js` never sends `allow_promotion_codes`
to Stripe; every promo or loyalty code is validated in `/api/checkout` against
D1 reservation, revocation, and first-order checks and applied server-side via
`discounts[0][promotion_code]` (or folded into the ephemeral gift-card coupon
via `discounts[0][coupon]`).

**Codes.** `YALL-XXXX-XXXX-XXXX`: 12 symbols over Crockford base32 (no I/L/O/U),
so 32^12 ≈ 1.15e18. 32 divides 256, so a byte maps to a symbol with no modulo
bias, the open question in the old §7 about the 8-character, 36-symbol,
biased derivation is closed. A purchased card's code is
`HMAC(STRIPE_WEBHOOK_SECRET, "gift-code-<session>-<line>-<unit>")`, so a
redelivered webhook re-derives the same string and `issue()` no-ops. Random codes
(`randomGiftCardCode`) use `crypto.getRandomValues` with rejection sampling.

There was **no migration**, because no gift-card code had ever been issued. The
ledger started empty and stays the only place a balance has ever lived.

### 4.4 The Netlify functions, retired

All four are deleted (`/.netlify/functions/gift-card-balance`, `/redeem-points`,
`/fulfill-gift-card`, and `/submit-restock`). Historical `/.netlify/functions/`
URLs answer **404** with no redirect rules emitted for them by
`scripts/build-security-headers.js`.

The legacy `redeem-points` function was deleted rather than ported (audit C-1:
it minted real, cash-like store credit from client-side `localStorage`). The
rebuilt server-side points ledger now lives in the append-only D1
`loyalty_ledger` table via `workers/state/loyalty.js` (see §4.5 and §4.7).

### 4.5 Previously unwired, now wired

Three things this document used to list as "deliberately unwired" are live:

- **`workers/state/loyalty.js`** now earns and pays out. The earning rate comes
  from `content.json`'s `site.loyaltyPointsPerDollar`, the same CMS field the
  product-card badge reads, so the badge and the credit cannot disagree, and
  the credit happens only from a verified `checkout.session.completed`, keyed on
  the order id. See §4.7.
- **`workers/state/magic-link.js`** signs the `points` tokens the
  `/api/loyalty-balance` route requires, and `signToken` gained an explicit
  `maxTtlSeconds` so a long-lived read-only link can be minted without raising
  the 24h ceiling that the order-status flow relies on.
- **The cron.** `wrangler.toml` now has `[triggers] crons = ["7 * * * *"]` and
  `scheduled()` in `workers/checkout.js` runs daily-gated maintenance sweeps,
  the hourly stale-hold sweep, and the scheduled domain jobs (§4.6, §5).

### 4.6 The retention layer

Seven additive tables (the original six from schema version 2 plus `email_topic_preferences` from schema version 16) and one hourly cron.

| Table                     | Holds                                                                 | Idempotency                        |
| ------------------------- | --------------------------------------------------------------------- | ---------------------------------- |
| `order_signals`           | one row per paid order: address, address hash, product ids, categories, timestamp | PK on the Stripe session id |
| `email_queue`             | scheduled sends: kind, address, JSON payload, `send_after`, status, attempts | PK is `<kind>:<subject>`      |
| `email_suppression`       | opted-out addresses, honoured by every marketing send                  | PK on the address                  |
| `email_contacts`          | `unsub_id` → address, so an unsubscribe URL can carry no PII           | PK on `unsub_id`                   |
| `email_topic_preferences` | per-topic (`lifecycle`, `restock`, `market`, `birthday`) opt-in/opt-out state behind `/api/unsubscribe` | PK on `(email, topic)`             |
| `birthday_club`           | address, `MM-DD`, consent timestamp, source                            | PK on the address                  |
| `welcome_codes`           | the one Promotion Code minted per subscriber                           | PK on the address                  |

`order_signals` is NOT a copy of the order. Stripe stays the system of record
(§2); this is metadata *about* an order, held so a day-12 email can be written
without calling Stripe back for data that may have been redacted by then.

**Why a D1 queue and not one Durable Object alarm per order.** Both work. The
sends are day-scale, so minute precision buys nothing; a DO-per-order costs one
object and one alarm per order whose state cannot be listed, audited or replayed
by hand; and a dropped alarm is silent, while an undrained row is visible to
`wrangler d1 execute "SELECT * FROM email_queue WHERE status = 'pending'"`. The
`scheduled()` handler already existed for the webhook sweep, so this is a query,
not a subsystem.

**The cron (`crons = ["7 * * * *"]`)** in `workers/checkout.js` runs, in order
(23 steps: 9 daily-gated maintenance sweeps plus 14 hourly/cadence jobs):
daily-gated maintenance sweeps (`sweepOldEvents` at 30 days,
`sweepBurnedTokens` for expired tokens, `sweepExpiredOrderAuthCodes` for
expired `order_auth_codes`, 90-day sweeps for `analytics_sends`,
known admin tokens, `order_emails`, `email_queue`, and `square_sales`, and the
`workshop-attendees sweep` via `purgePastWorkshopAttendeePii` 30 days after
past workshops), the
hourly `inventory_holds` sweep (`sweepStaleHolds`), and then the scheduled
domain jobs: Square POS reconciliation (`runSquareReconcile`), ship-notice sweep
(`runShipNoticeSweep`), birthday club (`runBirthdayClub`), winback (`runWinback`), restock alerts
(`runRestockAlerts`), low-stock check (`runLowStockCheck`), daily order digest
(`runOrderDigest`), market reminders (`runMarketReminders`), pickup reminders
(`runPickupReminders`), workshop reminders (`runWorkshopReminders`), monthly reaction export (`runReactionExport`),
scheduled gift card deliveries (`runScheduledGiftCardDeliveries`), and the
email-queue drain (`drainEmailQueue`). Every step is idempotent and independently try/caught, so a
failure in one job (such as minting a birthday code) never blocks later steps.
Hourly rather than daily because recovery mail, scheduled gift cards, and stale
inventory-hold releases want to run within the hour and an hourly job retries
itself.

**Every marketing send** goes through `sendMarketingEmail`, which refuses a
suppressed address (checked at SEND time, not enqueue time, so an unsubscribe on
day 3 stops a review request queued on day 0), adds `List-Unsubscribe` and
`List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058), and adds the
visible opt-out line. With no `MAGIC_LINK_SECRET` it sends **nothing**: an email
whose opt-out link cannot be signed must not go out.

**Review requests are never incentivised**, conditionally or otherwise. The FTC
rule (16 CFR 465, effective 2024-10-21) bans conditioning a reward on the review
being positive; offering nothing at all is the version that stays clean at this
volume, and the template says "good, bad, or 'it's fine, I guess'" on purpose.

### 4.7 The retention sequence, event by event

| Trigger                                                      | What happens                                                                                                                                                                          |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/checkout` creates a session                             | enables Stripe hosted recovery (`after_expiration[recovery][enabled]=true`; `workers/checkout.js` never sends `allow_promotion_codes`) **only** when all 9 `allowHostedRecovery` conditions hold: not embedded (`!isEmbedded`), no tracked inventory holds (`!checkoutHolds.length`), no workshop ticket line (`!cartHasTicketLine`), not local pickup (`!isPickup`), no purchased gift-card line (`!cartHasGiftCardLine`), no prechecked gift-card codes (`rawGiftCardListPrecheck.length === 0`), no promo/loyalty codes (`allPromoMetas.length === 0`), no applied gift-card coupon (`!appliedGiftCardCouponId`), and no active gift-card redemptions (`activeGiftCardRedemptions.length === 0`); writes compact `metadata.recovery_cart` on every recovery-eligible session (both hosted recovery and tracked-stock storefront recovery) when under 490 chars and metadata key headroom allows. Also sets `consent_collection[promotions]=auto`, `consent_collection[terms_of_service]=required` + linked terms text, and `retention_product_ids` / `retention_categories` in metadata |
| `checkout.session.completed`                                  | one `order_signals` row; queue "how to use your …" and a review request, both counted from DISPATCH, assumed 3 days out, then +4 days (CMS-adjustable) and +7 days (apparel, gift cards) or +12 days (everything else, mixed orders included). A gift-card-only order assumes no dispatch delay |
| cron, hourly (`runShipNoticeSweep`)                          | list the last 45 days of PaymentIntents; for each one whose `fulfillment_status` reads shipped and is not yet in `order_emails`, send the ship notice, then re-anchor both queued rows on the real dispatch moment. No Stripe event fires for a metadata edit |
| `checkout.session.completed`                                  | credit points on `amount_subtotal` (goods, not postage) at the CMS rate, keyed on the order id; if the balance reaches `LOYALTY_REDEEM_THRESHOLD`, debit it atomically, mint a single-use code and queue the email |
| `checkout.session.expired`                                    | queue two itemized recovery emails (`recovery:{session_id}` at +45 minutes and `recovery-followup:{session_id}` at +24 hours) using Stripe's hosted recovery URL when present, or falling back to `${SITE_ORIGIN}/shop.html?cart=<recovery_cart>&recovery=1` from `metadata.recovery_cart` — **only** with a valid HTTPS recovery URL, an address, AND `consent.promotions === "opt_in"`; both steps skip at send time if a completed order is recorded in `order_signals` after expiry or if `lifecycle` / global suppression applies |
| cron, 9am America/New_York                                    | mint and queue a single-use $5 code for every `birthday_club` member whose `MM-DD` is today, idempotent per member per year                                                            |
| `GET/POST /api/unsubscribe`                                   | `GET` renders a JS-free 4-topic preference center (`lifecycle`, `restock`, `market`, `birthday`, backed by `email_topic_preferences`) plus a global opt-out button without mutating D1; `POST` saves per-topic choices or records a global opt-out in `email_suppression` (also supporting RFC 8058 one-click); suppressed topics/addresses are skipped at send time, not retried |

**Loyalty payout order of operations.** The debit runs FIRST, because `debit()`
is the only atomic step, its balance check lives inside the INSERT, so two
concurrent webhooks cannot both pay out. Minting after it is safe to retry: a
repeated debit reports `duplicate` rather than spending again, and the Stripe
idempotency key returns the SAME promotion code, so a webhook that dies between
the debit and the email is fully recovered by Stripe's redelivery. A mint that
Stripe refuses **throws**, which is what puts the event back in the retry loop
rather than silently swallowing spent points.

### 4.8 Revenue reporting (schema version 5)

One additive table, `analytics_sends`, and one step in the Stripe webhook.

| Table             | Holds                                                   | Idempotency                |
| ----------------- | ------------------------------------------------------- | -------------------------- |
| `analytics_sends` | one row per thing reported to analytics from the server | PK on `<kind>:<stripe id>` |

On `checkout.session.completed` with `payment_status === "paid"`,
`workers/routes/stripe-webhook.js` books the order's revenue in Umami, an
`Order Paid` event carrying `{ revenue, currency }` and nothing else, built by
`workers/routes/analytics.js` from `amount_total` on the session Stripe itself
says was paid. The browser used to do this and still fires `Purchase` as the
funnel's last step, but with **no properties**: a client-side figure misses
every shopper who closes the tab on the Stripe redirect or blocks the tracker,
and keeping both would double-count everyone else.

**Why not the `webhook_events` claim.** That claim is _released_ when a handler
fails, so Stripe's retry can re-run every step, correct, because every step is
idempotent. An analytics send is not idempotent at the far end: Umami would book
the same money twice and the Revenue report would overstate the shop's takings
while looking perfectly plausible. So `analytics_sends` is keyed on the Checkout
Session id, is taken _before_ the request, and is never released once the request
has gone out. It is released in exactly one case: the request provably never
left (`outcome.reason === "no-fetch"` in `workers/routes/stripe-webhook.js`),
so a later replay can still book the order without risking a double count.

**What must never happen.** A failure here must not reach the webhook's response.
A non-2xx makes Stripe redeliver, which re-runs the money path, and no dashboard
number is worth that. The send is fire-and-forget behind `ctx.waitUntil` with a
3-second `AbortSignal.timeout(3000)` deadline, every failure is logged rather
than thrown, and the call site is deliberately outside the `failures` array the
other steps push to.

**No personal data leaves the Worker.** Not the buyer's address, not their name,
and not the Stripe session id, that id is the token `/api/order-summary` looks
an order up with, and it is used here only as the local claim key. The event's
`hostname` and `url` are constants (`yallternativeliving.com`,
`/thank-you.html`) so it lands on the same website row the browser's events do.

**A 100%-gift-card order is deliberately not booked.** Stripe reports it as
`payment_status: "no_payment_required"`; nothing was captured, and the card
itself was already counted as revenue when it was bought.

**Two operational gotchas, both of which fail silently.**

1. `UMAMI_WEBSITE_ID` is a `[vars]` entry in `workers/wrangler.toml`, duplicated
   from `assets/data/content.json` → `site.umamiWebsiteId` on purpose: the Worker
   has no filesystem and must not depend on the site build.
   `scripts/worker-analytics.test.js` fails when the two disagree.
2. Umami runs every collection request through the npm `isbot` package and
   answers `200 {"beep":"boop"}`, recording nothing, for a User-Agent it
   classifies as a bot. Umami's own documented example, `Mozilla/5.0 (Server)`,
   _is_ classified as a bot. The string in `analytics.js` was chosen by testing
   candidates against the real package, and the test suite re-checks it on every
   run so an `isbot` update cannot switch revenue reporting off quietly.
   `sendToUmami` also reads the response body and reports `bot-filtered` rather
   than calling a `beep:boop` a success.

Swept after 90 days by the hourly cron, so it is not the one table in the schema
that grows forever.

### 4.9 The ship notice (schema version 6)

One additive table, `order_emails`, and one more hourly cron job.

| Table          | Holds                                                        | Idempotency                |
| -------------- | ------------------------------------------------------------ | -------------------------- |
| `order_emails` | one row per transactional order email already delivered      | PK on `<kind>:<stripe id>` |

The shop marks an order shipped by writing `fulfillment_status` (and usually
`tracking_url`) onto the order's **PaymentIntent**, the same three keys
`/api/order-status` has always read back. That write fires **no Stripe event**
(there is no `payment_intent.updated`; the eight `payment_intent.*` events are
`created`, `succeeded`, `payment_failed`, `canceled`, `processing`,
`requires_action`, `amount_capturable_updated` and `partially_funded`), so
`runShipNoticeSweep` in `workers/routes/ship-notice.js` runs from the hourly
cron, lists the last 45 days of PaymentIntents, and turns every newly shipped
one into the "your order is on its way" email. Before it, the fulfilment metadata was
readable only by a customer who came back to check `/api/order-status` unprompted with
their `cs_…` reference in hand, while thank-you.html promised "we'll follow up
once it ships" and the returns policy told them to quote a tracking number
nothing had sent them.

**It is transactional, so it does not go through the queue.** Everything
`drainEmailQueue` touches is a marketing send by construction, suppression
check, `List-Unsubscribe`, visible opt-out line. A tracking number is owed to
someone who unsubscribed, so the notice goes out through `sendEmail` directly
rather than through the marketing drain and its footer.

**Why not the `webhook_events` claim.** That one is keyed on an _event_, and
there is no event here. The sweep sees the same shipped order on every hourly
pass for 45 days; `order_emails` is keyed on the PaymentIntent, so every pass
after the first does nothing, and costs one D1 read, not a Stripe call, because
the "already sent?" check runs before the session lookup.

**Why not `analytics_sends` either.** That claim is taken _before_ the side
effect and never released, because an overstated revenue figure is worse than a
missing one. Here the trade runs the other way: a customer who is never told
their parcel shipped is worse than a rare duplicate. So the row is written
_after_ Resend accepts the message, a refusal records nothing so the next hourly
pass simply tries again, and the Resend `Idempotency-Key` (`ship-notice-<pi id>`)
closes the only window that leaves, two passes in flight at once.

**It also fixes the post-purchase clock.** The how-to-use and review emails are
about a thing somebody is holding, but they were scheduled from `placed_at`:
"how to get the most out of your salve" landed 2.5 days after checkout while the
shipping policy still promised dispatch within 1–3 _business_ days, so a Friday
order was asked about a jar that had not been packed. They are now measured from
dispatch, assumed at 3 days (the top of that stated window) when the order is
queued, then corrected by `reanchorOrderSequence` the moment the ship notice
goes out. A gift-card-only order skips the assumption entirely: it was delivered
by the same webhook that recorded it.

### 4.10 The order history (schema version 9)

Two additive tables — `orders` (extended with `shipped_at` and `delivery` in
schema v15, `is_gift_order` and `hide_prices` gift columns in schema v23,
itemized financial breakdown columns `amount_subtotal`, `amount_discount`,
`discount_code`, `gift_card_applied`, `amount_shipping`, `amount_tax`, and
`order_note` in schema v28, and `pickup_market` in schema v34 — 22 columns total)
and `order_auth_codes` (schema v24, swept daily by `sweepExpiredOrderAuthCodes`)
— and seven routes (`POST /api/orders/request-link`,
`POST /api/orders/request-code`, `POST /api/orders/verify-code`,
`GET /api/orders`, `POST /api/orders/receipt-totals`,
`POST /api/orders/email-preferences`, and `POST /api/orders/restock-cancel` in
`workers/routes/orders.js`).

| Table    | Holds                                                                                                              | Idempotency                                   |
| -------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| `orders` | one row per paid order (`cs_` Checkout Session, `pi_` Express PaymentIntent, or `in_` subscription Invoice): address HASH, PaymentIntent, date, total, status, lines, tracking, `pickup_market` | PK on `session_id`; the sweep's UPDATE is conditional |

**Why a copy, when Stripe is the record.** `/api/order-status` is one order
at a time and needs the `cs_…` reference plus the address for every lookup , 
right for a single order, useless for "what have I bought here?". Stripe has
no cheap "every session for this address" query, and `order_signals` (§4.6)
holds product ids and categories for the email sequence, not quantities, unit
prices, a total, a status or a tracking link. So the webhook's `persistOrder`
step writes one row per paid session in the shape the page needs, and the page
reads only this. The lines come from the same line-item read the owner's copy
uses (memoised per session, with `price.product` expanded so the `yl_product_id`
/ `yl_variant` / `yl_kind` metadata `workers/checkout.js` stamps on each line
comes back). An unpaid completion writes nothing; a redelivery writes nothing.

**No address is stored.** `email_hash` is the same SHA-256 `order_signals`
carries. The one thing that needs the address, the points balance, whose
ledger is keyed by email, reads it back from `order_signals` by hash
(`emailForHash`). The magic link carries that hash as its `subject` claim
(`magic-link.js` grew a `subject` alternative to `email`; a token carrying both
is malformed even when signed), so the emailed URL holds no PII, and
`assets/js/orders.js` scrubs it from the address bar before the page settles.

**Neutrality.** `request-link` answers the same neutral `200 {ok, message}` for
a known address, an unknown one, a bounced/invalid address, a per-address rate
limit hit (3 per 10 minutes or 10 per day per address hash, returned as neutral
`200` without sending so an attacker flooding a victim's email cannot turn the
allowance into a visible lockout or existence oracle), and one whose email
Resend refused; the send runs behind `ctx.waitUntil`, so the response time is
the same too. The only non-200 answers are a malformed address (400), the
per-client IP rate limit (429, 3 per 10 minutes via `checkRateLimit`, fail-open
like every other public read), Turnstile failure (403/503), the CMS switch
(404), and a missing binding (503).

**The link.** `signToken({subject: sealedHash, purpose: "orders", ttlSeconds:
86400})` (where the address hash is AES-GCM sealed via `sealSubject`), sent
through `sendEmail` (transactional: no unsubscribe footer). `suppressionReason`
is checked first and skips sending **only** for `bounce` or `invalid`
suppressions — someone who opted out of marketing still receives a requested
order link. `GET /api/orders` verifies purpose and signature, opens the sealed
subject, **reads the order data (orders, claims, change requests, gift-card
deliveries, and loyalty balance) first**, and calls `burnToken` **last** (the
same `burned_tokens` row the points flow uses, swept by the cron once expired),
so a transient D1 read error does not spend the one-time link before the page
can render. A second click on a burned link is a `403` with the same message
every other refusal gets.

**Tracking.** `emailShipNotice` (§4.9) calls `mergeShipment` BEFORE its
already-sent check, keyed on the PaymentIntent the owner edited, so a tracking
link corrected the day after the notice went out still reaches the page. The
UPDATE's WHERE clause compares the values, so the sweep's hourly revisits cost
a read and no write.

**No sweeper**, deliberately: every other table here is operational state
and is swept; this one is the customer's history.

### 4.11 The register (schema version 10)

The shop's other till is a Square POS at markets. `POST /api/square-webhook`
(`workers/routes/square-webhook.js`) makes it a second writer to the inventory
ledger of §4.10's neighbour, `workers/state/inventory.js`, and makes that ledger
the register's source of truth, so both tills sell off one shelf:

- **Inbound.** `payment.updated` (COMPLETED) and `order.updated` (COMPLETED)
  -> `GET /v2/orders/{id}` -> line items -> each `catalog_object_id`'s SKU ->
  a product id (`workers/state/square-sync.js` `resolveSku`: the id, `id/size`,
  a `squareSkus` alias, or a bundle id) -> `deductOnHand`, straight off
  `on_hand` with no hold, never below `reserved` and never below zero, the
  shortfall reported. `refund.updated` (COMPLETED) -> the ORDER's refunds
  (plus those on a return order that names it via `returns[].source_order_id`)
  summed against its `total_money`; only when the whole order has been
  refunded -> `addOnHand` of exactly the recorded lines. Per-payment judgement
  would have restocked a whole split-tender sale when one tender came back
  (red team, 2026-09-10).
- **Exactly once, twice over, and crash-safe.** `webhook_events` claims the
  event id (with `sq_` and the UUID's hyphens stripped); `square_sales` claims
  the ORDER id, because a split tender is two payments for one sale and a paid
  sale fires both `payment.updated` and `order.updated`. The claim is a
  `pending` row; the deduction and the flip to `applied` are one batch, every
  inventory UPDATE guarded by `EXISTS (... state = 'pending')` and the flip
  last (inventory.js `deductOnHand`'s guard/trailing contract, the shape of
  `transitionHolds`), so a crash between claim and deduction leaves a
  `pending` row the next delivery resumes, and two racing deliveries both run
  the batch but only one finds the row `pending`. `applied -> restocked` is
  the same shape. `lines_json` on that row is what a refund restores. Rows are
  swept after 90 days.
- **Outbound.** `pushCountsForProducts` writes `available` as a `PHYSICAL_COUNT`
  per mapped variation to `POST /v2/inventory/changes/batch-create`, from the
  Stripe webhook's inventory hooks (`tellRegister` in `routes/inventory.js`),
  from a register sale, and from the hourly cron, which also re-reads the
  catalogue (`GET /v2/catalog/list?types=ITEM,ITEM_VARIATION`) into
  `square_catalog`, unmaps variations a complete listing no longer has, reads
  Square's own counts (`POST /v2/inventory/counts/batch-retrieve`) and
  rewrites any that disagree with the ledger. `last_pushed_count` on that row
  is why an unchanged hour with Square agreeing costs no write; the count
  read is why a day of failed webhooks or a number typed into the Square
  Dashboard heals within the hour. Square's `inventory.count.updated` is not
  subscribed to, the ledger is authoritative, Square is written to, a loop
  is not built.
- **Catalogue age.** `site-data.js`'s product index carries `fetchedAt` from
  the origin `Date` header, and every seeder of the ledger passes it to
  `syncInventory`, the Square route and `GET /api/inventory` alike, so an
  isolate holding a 300-second-old cached `products.json` cannot reseed a row
  back past an owner correction (the guard the 2026-09-09 red team added for
  checkout, extended to the other readers on 2026-09-10).
- **Signature.** HMAC-SHA256 over the registered notification URL + raw body,
  base64, verified against `SITE_ORIGIN` + `/api/square-webhook` (or
  `SQUARE_WEBHOOK_NOTIFICATION_URL` if set, rather than `request.url`). No
  timestamp tolerance, because Square's retries carry the original body;
  replay is defeated by the event-id claim.
- **Budget.** A register sale is one D1 read for the event claim, one for the
  order claim, one batch for the deduction, one read for the sold-out check,
  and a Square order read (plus one catalogue read the first time an item is
  seen). The hourly tick is one catalogue listing and one inventory write
  when something moved, nothing when not.

## 5. Operational configuration summary

[`workers/README.md`](../workers/README.md) owns the full numbered deploy
checklist, environment variables, and secret commands. Key live state for
architecture context:

- **D1 (`STATE_DB`).** Provisioned in `workers/wrangler.toml` as
  `yallternative-state` (`database_id = "7039063c-e2dd-41c3-bcb6-f17ac785e972"`,
  region `WNAM`), with `workers/schema.sql` applied at deploy time and verified
  at isolate cold start by `workers/state/migrations.js` (see
  [`workers/state/README.md`](../workers/state/README.md) for the authoritative
  schema version, table inventory, and per-module storage contracts).
- **Stripe → Developers → Webhooks.** Point the endpoint at
  `https://yallternativeliving.com/api/stripe-webhook` and subscribe to the
  active Stripe events listed in `workers/README.md` step 4
  (`checkout.session.*`, `charge.refunded`, `payment_intent.*`,
  `charge.dispute.*`, `customer.subscription.*`, and `invoice.*`).
- **Cloudflare → the Worker → Settings → Bindings.** Confirm `GIFT_CARD_LEDGER`,
  `RATE_LIMIT_COUNTER` and `STATE_DB` appear on the deployed Worker.
- **Cloudflare → Workers & Pages → the Worker → Settings → Domains & Routes.**
  `yallternative-checkout` attaches directly via the route
  `yallternativeliving.com/api/*` declared in `workers/wrangler.toml`
  (`compatibility_flags = ["global_fetch_strictly_public"]`, `workers_dev = false`),
  deployed via `npm run deploy:worker`.
- **Static assets (`yallternative-site`).** `_headers` and `_redirects` are
  generated from one source of truth by `scripts/build-security-headers.js`
  (never hand-edited) and deployed into `dist/` via `npm run deploy`
  (`scripts/deploy-site.js`). `netlify.toml` is retired and deleted.
- **Cron.** Active in `workers/wrangler.toml` as `[triggers] crons = ["7 * * * *"]`.
  The hourly `scheduled()` handler in `workers/checkout.js` runs 23 steps (9
  daily-gated maintenance sweeps plus 14 hourly/cadence jobs):
  daily-gated maintenance sweeps (30-day default `webhook_events` sweep via
  `sweepOldEvents`, expired `burned_tokens` sweep, expired `order_auth_codes`
  sweep via `sweepExpiredOrderAuthCodes`, 90-day retention sweeps for
  `analytics_sends`, known admin tokens, `order_emails`, `email_queue`, and
  `square_sales`, and the `workshop-attendees sweep` via
  `purgePastWorkshopAttendeePii`), hourly stale `inventory_holds` sweeps, Square POS
  reconciliation, the ship-notice sweep, birthday club, winback (`runWinback`),
  restock/low-stock checks, order digest, market reminders, workshop reminders
  (`runWorkshopReminders`), pickup reminders (`runPickupReminders`), monthly reaction export, scheduled gift card
  deliveries, and the email-queue drain.

## 6. Two things to verify in a dashboard before relying on them

Neither can be checked from the repository.

1. **Is the Rate Limiting binding available on this account's Free plan?**
   `workers/state/rate-limit.js` uses `env.RATE_LIMITER` when it exists and falls
   back to the exact Durable Object counter when it does not, so both cases work
   , but which one is running decides the DO request budget in §3. Check
   Cloudflare → the Worker → Settings → Bindings for a "Rate limiting" binding
   type. If it is not offered, either accept the DO cost on public endpoints or
   drop rate limiting on the balance route to a cheap in-isolate heuristic and
   rely on a longer gift-card code.
2. **Static host migration complete (historical finding H-23).** Netlify
   previously metered builds in credits and paused _every_ project when credits
   ran out. Both the `/api/*` backend (`yallternative-checkout`) and the static
   storefront (`yallternative-site`, where static asset requests are free and
   unlimited) now run on Cloudflare Workers, and `netlify.toml` is retired and
   deleted.

## 7. Questions that were open, and where they landed

- **Where do gift-card codes get _created_?** _Answered._ In
  `workers/routes/gift-cards.js`, at 12 symbols over a 32-symbol alphabet with no
  modulo bias, derived per (session, unit) under `STRIPE_WEBHOOK_SECRET` so a
  webhook redelivery re-derives the same string. See §4.3.
- **RPC or fetch?** _Still open, deliberately._ The Durable Objects are addressed
  over `fetch` because that is what lets `scripts/worker-state.test.js` drive
  real instances with plain `node`, `cloudflare:workers`' `DurableObject` base
  class cannot be imported outside the runtime. Switching to RPC is a small
  change and slightly cheaper per call; it would cost the ability to test the
  ledger without miniflare. Not worth it at this volume.
- **Points earning rate and expiry.** _Earning rate answered and wired; expiry
  still open._ `loyalty.js` is live: points are credited on
  `checkout.session.completed` at `content.json`'s `site.loyaltyPointsPerDollar`
  and paid out automatically at `LOYALTY_REDEEM_THRESHOLD` (`100` points =
  `LOYALTY_REWARD_CENTS` `500`; see §4.5 and §4.7). Points currently do not
  expire.
- **Do reservations need to survive a code change?** _Still open, still
  theoretical._ A card's Durable Object is addressed by its code, so reissuing a
  card under a new code does not carry its balance across. Codes are immutable
  today and nothing reissues them.
- **What happens to a hold nobody resolves?** _Answered._ Standard checkout
  holds expire after 24 hours (a Stripe session's maximum life) via the Durable
  Object's alarm; `checkout.session.expired` normally gets there first and the
  alarm is the backstop for an event that never arrives. For delayed-notification
  / async-payment methods (e.g., ACH or SEPA), `stripe-webhook.js` calls
  `extend()` to stretch the active hold to 14 days (`ASYNC_PAYMENT_HOLD_MS`) so
  the balance cannot be released and double-spent while payment is still
  clearing.
