# `workers/state/` — server-side state for the shop

> **Ownership boundary:** This file is the single source of truth for the
> **`workers/state/` module inventory and per-module storage contracts**. For
> the HTTP route table, environment variables, secrets, and deployment checklist
> see [`workers/README.md`](../README.md); for system architecture, design
> trade-offs, and free-plan budgets see
> [`docs/STATE-LAYER.md`](../../docs/STATE-LAYER.md).

29 small ES modules that give the Worker the server-side state a static site
plus Stripe cannot provide on their own: strongly consistent gift-card balances,
exact rate limits, D1 schema migrations (`SCHEMA_VERSION = 36` across 34 tables
in `workers/schema.sql`), live inventory and workshop ticket ledgers, Square POS
sync, order history, claims and change requests, scheduled gift card deliveries,
retention/automation tables, and resilient cached reads of the storefront's own
JSON data.

All state modules are wired into `workers/checkout.js` (and `workers/routes/*`)
and active in production. Run the core state tests with
`node scripts/worker-state.test.js` (no network, no `wrangler`; D1 and Durable
Object SQLite are emulated on `node:sqlite`).

## Module inventory (29 modules)

| Module | Backing store | Responsibility |
| --- | --- | --- |
| `analytics-sends.js` | D1 (`analytics_sends`) | Per-session claim (90-day retention) preventing duplicate Umami revenue reporting |
| `change-requests.js` | D1 (`order_change_requests`) | Non-PII pre-fulfillment cancel, shipping-address edit, workshop seat transfer, and pickup reschedule/switch-to-shipping requests (`YL-CR-...`) |
| `claims.js` | D1 (`order_claims`) | Self-serve damaged, wrong-item, and exchange claims (`YL-RC-...`) |
| `crypto.js` | Stateless (WebCrypto) | Shared HMAC-SHA-256, constant-time comparison, and hex/base64url helpers |
| `gift-card-deliveries.js` | D1 (`gift_card_deliveries`) | Scheduled digital gift card delivery queue and self-serve resend tracking (never stores plaintext codes) |
| `gift-card-ledger.js` | Durable Object (`GiftCardLedger`) | Serialised per-code gift-card balance, 24h / 14d async holds, commits, releases, voids, and audit |
| `inventory.js` | D1 (`inventory`, `inventory_holds`) | Live product/option/ticket stock counts, 35m checkout holds, and 14d async holds |
| `job-state.js` | D1 (`job_state`) | Daily/monthly cron markers (`nyClock`) and transient D1 retry helpers |
| `loyalty.js` | D1 (`loyalty_ledger`, `loyalty_rewards`) | Append-only Alt-Points ledger with atomic balance-checked debits and self-serve reward vault |
| `magic-link.js` | Stateless + D1 (`burned_tokens`) | HMAC-signed single-use tokens and AES-GCM sealed subjects |
| `merchant-variants.js` | Stateless | Shared Google Merchant Center and Schema.org variant-attribute mapper and `<g:id>` formatter |
| `migrations.js` | D1 (`schema_version`) | Lightweight runtime schema version guard (`SCHEMA_VERSION = 36`, 34 tables; DDL applied at deploy time via `workers/schema.sql` / `workers/migrations-runner.js`) |
| `order-emails.js` | D1 (`order_emails`) | Once-per-order record of transactional emails already delivered (ship notices, pickup reminders, workshop reminders, subscription renewal/dunning notices) |
| `orders.js` | D1 (`orders`) | Passwordless customer order history keyed by email SHA-256 (no raw email) |
| `promo-redemptions.js` | D1 (`promo_redemptions`) | Tracks D1 promo-code holds/commits for capped promo codes, gift-card stacking, and Express Checkout `pi_*` PaymentIntents (35m / 14d async holds) |
| `rate-limit.js` | Rate Limiting binding / DO (`RateLimitCounter`) | Exact global DO fixed-window limiter with optional per-colo binding fast path |
| `referrals.js` | D1 (`referral_codes`, `referral_attributions`) | Give-$5/Get-$5 buyer referral codes, friend order attributions, reward tracking, and refund/dispute revocations |
| `restock-signups.js` | D1 (`restock_signups`) | Per-product/variant back-in-stock signups and batched notification tracking |
| `retention.js` | D1 (7 retention tables) | Order signals, delayed email queue, suppression list, per-topic preferences, contacts, birthday club, welcome codes |
| `site-data.js` | Cached HTTP (`site-fetch.js`) | Non-money-path cached reads of `products.json`, `content.json`, `events.json`, `site-reviews.json`, and `email-preference-copy.json` |
| `site-fetch.js` | Stateless (Fetch + CF cache) | 5-minute cached storefront JSON fetch with one 200ms retry on network/5xx blips |
| `square-sync.js` | D1 (`square_sales`, `square_catalog`) | SKU-to-product mapping, crash-safe Square order claims, and pushed-count tracking |
| `stock-units.js` | Stateless | Shared rule for product-wide vs per-option (`<id>::<option>`) stock unit IDs |
| `stripe-orders.js` | Stripe API + D1 (`orders` short-ref lookup) | Sanitised single-order lookup for `cs_...` sessions, Express Checkout `pi_...` PaymentIntents, and D1 short refs verified against order email |
| `tickets.js` | Stateless | Converts CMS workshops (`events.json`) into tracked `ticket-<id>` catalog entries |
| `webhook-events.js` | D1 (`webhook_events`) | Exactly-once claim/done/release lifecycle for Stripe and Square webhooks |
| `workshop-attendees.js` | D1 (`workshop_attendees`) | Per-seat workshop attendee roster and allergy notes (validated on checkout, committed on payment, purged 30 days post-workshop) |
| `product-questions.js` | D1 (`product_questions`) | Moderated product-page Q&A records (public reads omit `asker_email`, admin queue + publish/reject) |
| `subscriptions.js` | D1 (`subscriptions`) | Stripe Subscribe-and-Save recurring records keyed by `subscription_id` and indexed by `email_hash` / `customer_id` |

---

## Ground rules

- **Stripe stays the system of record** for orders, sessions, coupons and
  promotion codes. This layer owns only what Stripe will not hold for us:
  balances, event claims and points.
- **No Workers KV anywhere.** KV is eventually consistent and the free plan
  allows 1,000 writes a day — both disqualifying for money.
- **ES modules, zero dependencies, raw `fetch` to Stripe.** Everything takes its
  storage handle as an argument, so every function is unit-testable.
- **Every module is free-plan-shaped.** Reads are indexed, writes are counted,
  and nothing grows without a sweeper.

---

## `gift-card-ledger.js` — Durable Object, one per code

```js
import {
  GiftCardLedger,
  giftCardLedger,
  normalizeCode,
  LedgerError
} from "./state/gift-card-ledger.js";

const card = giftCardLedger(env, "YALL-GIFT50"); // handles idFromName for you

await card.issue({ code, initialCents, recipientEmail, source, stripePromoId });
await card.getBalance(); // { balanceCents, pendingCents, spentCents, ... }
await card.reserve({ sessionId, cents }); // { reservationId, reservedCents, remainingCents, expiresAt }
await card.extend({ sessionId, ttlMs }); // { extended, expiresAt?, cents?, reason? } (14d default for async payments)
await card.commit({ sessionId }); // { committed, alreadyCommitted, cents }
await card.release({ sessionId, reason }); // { released, reason?, remainingCents? }
await card.restore({ chargeId, cents }); // { restored, alreadyRestored, balanceCents }
await card.void({ reason, externalId }); // { voided, alreadyVoided, voidedCents, spentOrPendingCents, ... }
await card.updateRecipientEmail({ recipientEmail }); // sync recipient after scheduled-card edit
await card.activeHolds(); // [{ sessionId, cents }, ...] (oldest active holds first)
await card.history(); // { card, reservations, ledger[] }
await card.audit(); // { ok, derivedCents, storedCents }
```

- Address the object with `idFromName(normalizeCode(code))`. `giftCardLedger()`
  does this; if you call the namespace yourself, normalise first or `yall-x` and
  `YALL-X` become two different cards.
- `reserve` is the whole point: it deducts the hold immediately, so a second tab
  reserving the same card sees the reduced balance. It refuses a second
  reservation for the same session, and refuses when the balance is short.
- `commit`, `release`, `restore`, `extend`, and `void` are **idempotent** — safe
  under Stripe's at-least-once webhook delivery. `release` on a committed
  reservation is a no-op that reports `reason: "committed"`; it never un-charges
  an order. `void` zeroes remaining unspent balance on a refunded or disputed
  purchased card (idempotent per `externalId`). `activeHolds` lists open active
  reservations oldest-first so checkout can reclaim abandoned holds.
- Standard reservations expire after 24h (a Stripe session's maximum life) via
  `ctx.storage.setAlarm`; delayed-notification / async-payment sessions (e.g.,
  ACH/SEPA) call `extend()` to extend active holds to 14 days
  (`ASYNC_PAYMENT_HOLD_MS`, capped at 30 days) so the 24h alarm does not credit
  the card back while payment is still clearing. `reserve` also sweeps stale
  holds before judging the balance, so a missed alarm can only ever delay a
  release, never lose money.
- Errors are `LedgerError` with a stable `.code` (`insufficient_balance`,
  `reservation_exists`, `already_issued`, `not_issued`, …) and an HTTP `.status`.

**Transactions.** Mutations run inside `ctx.storage.transactionSync`. Isolation
is already guaranteed — a DO runs one turn at a time and none of the private
helpers `await` — so the transaction is there for _atomicity_: a mutation writes
`card`, `reservations` and `ledger` together or not at all, and a guard that
throws rolls the partial work back. `balance_cents` additionally carries
`CHECK (balance_cents >= 0)`, so a negative balance cannot be persisted even by
raw SQL. The `ledger` table is append-only; `audit()` re-derives the balance
from it and reports drift.

**Transport.** The class exposes `fetch()` and dispatches `POST /<method>` to
the method of that name (allowlisted). It is deliberately _not_ `extends
DurableObject`, because `cloudflare:workers` cannot be imported by the Node test
harness. If this layer ever switches to RPC, change the class declaration and
drop the `fetch` dispatcher — the method signatures are identical.

## `webhook-events.js` — D1, exactly-once

```js
if (!(await claimEvent(db, event.id, event.type))) return ok(); // already handled
try {
  await handle(event);
  await markEventDone(db, event.id);
} catch (err) {
  await releaseEvent(db, event.id); // MUST: otherwise the retry no-ops forever
  throw err;
}
await sweepOldEvents(db, 30); // from a cron trigger, not the hot path
```

`claimEvent` returns `true` only for the first delivery (`INSERT OR IGNORE` +
`meta.changes`). **A handler that fails must `releaseEvent`**, or Stripe's
retries will all be refused and the work is lost.

## `loyalty.js` — D1, append-only points

```js
await credit(db, { email, points, orderId }); // idempotent on orderId
await balance(db, email); // number
await debit(db, { email, points, reason, refId }); // { ok, reason?, balance }
await statement(db, email, 50); // { email, balance, entries }
```

Positive rows are credits, negative rows are debits, the balance is `SUM(points)`.
`debit` does its balance check _inside_ the INSERT (`INSERT … SELECT … WHERE
(SELECT SUM(points) …) >= ?`), so two simultaneous redemptions of the whole
balance produce exactly one success — a read-then-write pair would not. It also
refuses a repeated `refId`, reported as `reason: "duplicate"` rather than
`"insufficient"`.

Never credit or debit on the strength of a request body. Credits come from a
verified Stripe webhook; debits come either from a verified Stripe webhook's
automatic payout (`payOutLoyalty` in `workers/routes/retention-emails.js`) or
from a self-serve `orders-session` Bearer caller (`POST /api/loyalty/redeem`).

## `rate-limit.js` — two backends

```js
const { success, source } = await checkRateLimit(env, ip, { limit: 30, period: 60 });
```

- Uses `env.RATE_LIMITER` (Cloudflare's Rate Limiting binding) when present:
  free, storage-free, but enforced **per Cloudflare location** and documented as
  best-effort. Its `limit`/`period` come from `wrangler.toml`, so the ones passed
  here are ignored on that path.
- Falls back to the `RateLimitCounter` Durable Object: **exact and global**,
  because every request for a key lands on one object — at the cost of one DO
  request per check against the free plan's 100k/day.
- With neither configured it fails **open** (`source: "none"`) so a
  misconfiguration cannot take checkout offline. Pass `failOpen: false` where
  refusing is safer.

Use the binding for high-volume public reads, the DO for anything that spends
money. A limiter slows an enumeration oracle down; it does not make a guessable
code safe.

## `magic-link.js` — stateless tokens, single-use burn

```js
const { token, tokenId, expiresAt } = await signToken(env.MAGIC_LINK_SECRET, {
  email,
  purpose: "points",
  ttlSeconds: 900
});
const check = await verifyToken(env.MAGIC_LINK_SECRET, token, { purpose: "points" });
if (check.valid && (await burnToken(db, check.tokenId, check.expiresAt))) {
  /* act */
}
```

`v1.<base64url payload>.<base64url HMAC-SHA-256>`. Verification recomputes the
HMAC and compares in constant time — zero storage reads, so the hot path costs
no D1 queries. `purpose` binds a token to one endpoint. `burnToken` is the only
stateful step and returns `true` exactly once. `sweepBurnedTokens` is cron
housekeeping. The secret is a Worker Secret; rotating it invalidates every
outstanding link, which is the intended emergency behaviour.

A token may carry an opaque `subject` (a hex id) instead of `email` —
`signToken({ subject, purpose })` — and `verifyToken` hands back whichever
one it carried, never both. `sealSubject(secret, hexId)` / `openSubject`
encrypt such an id (AES-GCM, a key derived from the secret, a fresh IV per
call) so the order history's link carries the address hash without exposing
it: a bare SHA-256 is reversible for anyone with a list of likely addresses.

## `orders.js` — D1, the customer's order history

```js
await recordOrderRow(db, { sessionId, email, paymentIntent, created, amountTotal, currency, items });
await mergeShipment(db, { paymentIntent, status, trackingUrl });
const orders = await listOrders(db, await hashEmail(email)); // newest 25
```

One row per paid order — Checkout Sessions (`cs_`), Express Checkout
PaymentIntents (`pi_`), and Subscribe-and-Save renewal/immediate-shipment
Invoices (`in_`) — keyed by the SHA-256 of the address
(`retention.js` `hashEmail`) — the address itself is never written. Lines
are stored as JSON `{name, quantity, unitCents, productId, variant, kind}`
(plus optional `bundleVariants` and `boxProductIds` when present),
read off Stripe's line items with `price.product` expanded (the checkout
stamps `yl_product_id` / `yl_variant` / `yl_kind` / `yl_bundle_variants` /
`yl_box_product_ids` on every line).
`recordOrderRow` is `INSERT OR IGNORE`; `mergeShipment` is a conditional
`UPDATE` by PaymentIntent that costs a write only when the status or link
changed, because the hourly ship-notice sweep calls it for the same parcel
every pass. `emailForHash` reads the address back from `order_signals` (falling
back to `referral_codes` when no `order_signals` row exists) for callers that
need it (such as the points balance). **No sweeper**: this is
the customer's history, not operational state.

Short-lived 6-digit email sign-in challenges for the inline cart drawer flow
are stored in `order_auth_codes` (schema v24), keyed by `email_hash` with an
HMAC-SHA-256 `code_hash`, `attempts` counter (capped at 5), and 10-minute
`expires_at` timestamp; rows are deleted atomically upon verification,
expiry, or lockout, and swept daily by `sweepExpiredOrderAuthCodes`.

## `stripe-orders.js` — real, sanitised order lookup

```js
const order = await lookupOrder(env, { sessionId, email });
```

Resolves short order references via D1 (`findSessionIdByShortRef`, keyed by
`hashEmail(email)`), looks up Express Checkout `pi_...` PaymentIntents with
`expand[]=latest_charge` (requiring `metadata.yl_checkout_flow === "express"`),
and looks up Checkout Sessions (`cs_...`) with
`expand[]=line_items&expand[]=payment_intent.latest_charge`. Returns status,
payment status, total, line item names and quantities, shipping
**city/state/country only**, refund/dispute state, and the three fulfilment keys
(`fulfillment_status`, `tracking_url`, `shipped_at`) from the PaymentIntent
metadata. A `tracking_url` that is not http(s) is dropped.

Knowing a session or PaymentIntent id is not authorisation — the email must
match case-insensitively against `receipt_email` or
`latest_charge.billing_details.email` for Express Checkout `pi_...` lookups, or
against `customer_details.email` or `session.customer_email` for Checkout
Session `cs_...` lookups. A mismatch returns exactly the same
`{ found: false, error: "not_found" }` as a missing order, so the endpoint is
not an enumeration oracle. **Rate-limit it by IP in the caller.**

## `migrations.js` — runtime schema guard & deploy-time migrations

```js
await ensureSchema(env.STATE_DB); // top of any handler that touches D1
```

Verifies at isolate cold start that D1 has been migrated to `SCHEMA_VERSION = 36`
(34 tables in `workers/schema.sql`) using a single read-only
`SELECT version FROM schema_version WHERE id = 1` query, then memoizes the
result per isolate so subsequent requests execute zero queries. If the database
is uninitialized or behind `SCHEMA_VERSION`, `ensureSchema` clears the isolate
memo and throws an actionable error naming the deploy-time `wrangler d1 execute`
command.

Full DDL (`SCHEMA_STATEMENTS`, `SCHEMA_ALTERS`, and `applyMigrations`) lives
outside the production Worker bundle in `workers/migrations-runner.js` (used by
D1 unit tests and upgrade verification) and `workers/schema.sql` (applied at
deploy time by `scripts/deploy-site.js --deploy-worker`). This includes the three
route-owned D1 tables (`adverse_events` from `workers/routes/safety-report.js`,
`market_alert_subscribers` from `workers/routes/market-alerts.js`, and
`review_votes` from `workers/routes/review-helpfulness.js`) alongside
the state-module tables above. `scripts/worker-state.test.js` fails if
`schema.sql` and `SCHEMA_STATEMENTS` ever declare different tables or indexes,
if `workers/checkout.js` bundles D1 DDL, or if this README falls out of sync
with `SCHEMA_VERSION`, `workers/schema.sql`, or `workers/state/`.

---

## `inventory.js` — D1, live stock & checkout holds

Manages `inventory` and `inventory_holds` so online checkouts, webhooks, and
Square POS sales count down one authoritative shelf.

- **Key exports:** `syncInventory`, `syncFromCatalog`, `readAvailability`,
  `availableCounts`, `reserveInventory`, `commitInventory`, `releaseInventory`,
  `restockInventory`, `awaitDelayedPayment`, `sweepStaleHolds`, `deductOnHand`,
  `addOnHand`, `inventorySnapshot`, `InventoryError`.
- **Contract:** Seeds rows from `products.json` (`seed_stock`) and re-seeds when
  the CMS count changes (guarded by `catalogFetchedAt` so stale caches cannot
  roll back an owner edit). Standard checkout holds expire after 35 minutes
  (`HOLD_TTL_MS`); delayed-payment methods extend to 14 days
  (`ASYNC_PAYMENT_HOLD_MS`). `deductOnHand` never drops below `reserved` or 0.

## `stock-units.js` — stateless, product vs per-option stock units

Defines the single rule shared across the Worker, `scripts/build-site-data.js`,
and `assets/js/cart.js` (asserted together by `scripts/stock-units.test.js`).

- **Key exports:** `UNIT_SEPARATOR` (`"::"`), `optionKey`, `unitId`,
  `splitUnitId`, `isOptionCounted`, `unitFor`, `unitsOf`, `productStock`,
  `resolveUnit`.
- **Contract:** A product is option-counted only when every option carries a
  whole-number `stock`; each option then gets its own `<productId>::<optionKey>`
  row in `inventory` and `square_catalog`, while product-level `stock` is
  ignored.

## `merchant-variants.js` — stateless, Merchant Center & Schema.org variant mapping

Defines the single variant-attribute mapping registry shared by the live Worker
feed (`workers/routes/live-feeds.js`) and the static build
(`scripts/build-site-data.js`, asserted together by
`scripts/merchant-feed-parity.test.js`).

- **Key exports:** `VARIANT_ATTR_MAX_LEN`, `VARIANT_OVERRIDE_KEYS`,
  `VARIANT_DIMENSION_REGISTRY`, `truncateFeedAttr`, `resolveVariantDimension`,
  `resolveVariantOptionAttrs`, `variantFeedId`.
- **Contract:** Pure ESM with zero Node built-in imports. Maps `scent` to
  `pattern`, `blend` to `material`, emits `g:product_detail` where configured,
  and caps `<g:id>` values at 50 characters with trailing hyphens trimmed.

## `tickets.js` — stateless, workshop tickets as catalog entries

Turns CMS workshops in `assets/data/events.json` (with price, spots, and no
external ticket URL) into tracked `ticket-<workshopId>` entries so checkout,
`/api/inventory`, and Square sync share one view of workshop seats.

- **Key exports:** `TICKET_ID_PREFIX`, `workshopIdOf`, `easternToday`,
  `sellsTicketsOnSite`, `ticketEntriesOf`.
- **Contract:** Ticket rows are never marked untracked by `syncInventory`, so a
  stale calendar or postponed workshop never wipes its seat count.

## `square-sync.js` — D1, Square POS mapping & order claims

Maintains `square_sales` (90-day retention) and `square_catalog` so in-person
Square register sales and full refunds stay reconciled with the D1 inventory
ledger.

- **Key exports:** `resolveSku`, `expandLine`, `mergeLines`, `claimSquareSale`,
  `applySquareSale`, `restockSquareSale`, `sweepSquareSales`,
  `upsertCatalogRows`, `mappedRows`, `unmapStale`, `markPushed`.
- **Contract:** Claims per Square **order** ID (not payment ID) using a
  crash-safe `pending -> applied -> restocked` state machine so split-tender
  payments and redeliveries move stock once.

## `retention.js` — D1, retention & marketing state

Owns D1 access for `order_signals`, `email_queue`, `email_suppression`,
`email_contacts`, `birthday_club`, `welcome_codes`, and
`email_topic_preferences` (added in schema v16).

- **Key exports:** `EMAIL_KINDS`, `EMAIL_TOPICS`, `EMAIL_KIND_TOPICS`,
  `isValidEmailTopic`, `topicForEmailKind`, `hashEmail`, `unsubscribeId`,
  `unsubscribeToken`, `verifyUnsubscribeToken`, `recordOrder`, `enqueueEmail`,
  `rescheduleQueuedEmail`, `dueEmails`, `markEmailSent`, `markEmailSkipped`,
  `markEmailFailed`, `sweepEmailQueue`, `suppressEmail`, `suppressionReason`,
  `getEmailPreferences`, `setEmailPreferences`, `enableEmailTopic`,
  `isSuppressed`, `rememberContact`, `contactForUnsubId`, `saveBirthday`,
  `updateBirthday`, `birthdaysOn`, `saveWelcomeCode`, `getWelcomeCode`.
- **Contract:** Every write is idempotent by primary key, reads are indexed,
  `email_queue` rows are swept after 90 days, and unsubscribe tokens carry an
  HMAC-derived `unsub_id` with zero PII in URLs. `email_topic_preferences`
  tracks per-topic opt-in/opt-out state for the four automated marketing topics
  (`lifecycle`, `restock`, `market`, `birthday`), while hard bounces in
  `email_suppression` (`reason = 'bounce'`) always outrank topic preferences.

## `gift-card-deliveries.js` — D1, scheduled gift card deliveries & resends

Owns `gift_card_deliveries` (added in schema v17, primary key
`(session_id, unit_key)`) for scheduled digital gift card sends and buyer
self-serve resends from `/orders.html`.

- **Key exports:** `MAX_GIFT_CARD_RESENDS` (`5`),
  `GIFT_CARD_RESEND_COOLDOWN_MS` (5m), `GIFT_CARD_RESEND_COOLDOWN_SECONDS`
  (`300`), `GIFT_CARD_SEND_LEASE_MS` (5m), `MAX_DELIVERY_ATTEMPTS` (`5`),
  `evaluateGiftCardDeliveryEligibility`, `withGiftCardDeliveryEligibility`,
  `evaluateGiftCardEditEligibility`, `serializeGiftCardDelivery`,
  `recordGiftCardDelivery`, `listDueGiftCardDeliveries`,
  `claimGiftCardDeliveryForSend`, `releaseGiftCardDeliveryLease`,
  `markGiftCardDeliverySent`, `fulfillDigitalOrderIfAllGiftCardsSent`,
  `recordGiftCardDeliveryAttemptFailure`, `listGiftCardDeliveriesForOrders`,
  `findGiftCardDelivery`, `recordGiftCardResend`, `updateGiftCardDelivery`,
  `getSerializedGiftCardDelivery`, `cancelScheduledGiftCardDeliveries`,
  `hasReceivedGiftCards`, `listReceivedGiftCardsForEmail`,
  `hasPendingCancelRequest`.
- **Contract:** Plaintext gift card codes are **never** stored in D1 or returned
  by any function in this module — codes are re-derived on demand via
  `deriveGiftCardCode(sessionId, unitKey, env.STRIPE_WEBHOOK_SECRET)`. Kept
  separate from `email_queue` and `email_suppression` because paid gift cards
  are transactional and must never be blocked by marketing opt-outs.
  `recordGiftCardDelivery` is idempotent (`INSERT OR IGNORE`); cron failures
  increment `attempts` and flip to `failed` at `MAX_DELIVERY_ATTEMPTS`;
  self-serve resends enforce `MAX_GIFT_CARD_RESENDS`, the 5-minute cooldown,
  blocked order statuses (`refunded`, `disputed`, `disputed_lost`) and pending
  `cancel_order` holds (`409`), and require `confirm_early_send: true` for early
  "Send now" requests on scheduled cards (`400 confirm_early_send_required`).
  `cancelScheduledGiftCardDeliveries` cancels scheduled or failed deliveries on
  refunded or disputed orders.

## `restock-signups.js` — D1, back-in-stock notifications

Backs `restock_signups` (keyed by `UNIQUE (product_id, variant, email)` since
schema v11) for `POST /api/restock` and the hourly restock alert job.

- **Key exports:** `RESTOCK_BATCH_LIMIT` (`50`), `addRestockSignup`,
  `pendingRestockCounts`, `pendingRestockCountsFor`, `pendingRestockSignups`,
  `markRestockNotified`.
- **Contract:** `ON CONFLICT(product_id, variant, email) DO UPDATE` reactivates
  a previously notified signup (`WHERE restock_signups.notified_at IS NOT NULL`)
  while deduplicating already-pending rows; `notified_at` is
  set only after Resend accepts the email (or immediately for suppressed
  addresses) so failures retry cleanly on the next tick.

## `job-state.js` — D1, cron markers & transient D1 retries

Owns `job_state` (once-per-day/month markers and owner-alert dedupe windows) and
shared transient-D1 retry helpers.

- **Key exports:** `D1_RETRY_ATTEMPTS`, `d1ErrorMessage`, `isTransientD1Error`,
  `withD1Retry`, `getJobState`, `setJobState`, `nyClock`, `claimDaily`,
  `claimMonthly`.
- **Contract:** Retries only retryable D1 errors (timeouts, storage resets,
  7500), never SQL syntax or constraint errors. `nyClock` anchors daily/monthly
  jobs in `America/New_York`.

## `analytics-sends.js` — D1, once-per-order revenue claims

Owns `analytics_sends` (90-day retention) for server-side Umami `Order Paid`
reporting.

- **Key exports:** `ORDER_PAID`, `claimAnalyticsSend`, `releaseAnalyticsSend`,
  `getAnalyticsSend`, `sweepAnalyticsSends`.
- **Contract:** Claimed **before** the Umami POST and never released once
  attempted (only released when `outcome.reason === "no-fetch"`, i.e., when the
  request provably never left), preventing webhook retries from double-counting
  revenue.

## `order-emails.js` — D1, transactional order email dedupe

Owns `order_emails` (90-day retention) so the hourly ship-notice sweep tells
each customer once even as it re-scans the last 45 days of PaymentIntents.

- **Key exports:** `SHIP_NOTICE`, `DELIVERED_NOTICE`, `PICKUP_READY`,
  `WORKSHOP_REMINDER`, `SUB_RENEWAL_NOTICE`, `SUB_PAYMENT_FAILED`,
  `workshopReminderSendId`, `orderEmailSent`, `sentOrderEmailKeys`,
  `recordOrderEmail`, `sweepOrderEmails`.
- **Contract:** Written **after** Resend accepts the message (the opposite of
  `analytics-sends.js`), so a transient mail refusal retries on the next hour
  while Resend's `Idempotency-Key` closes the concurrent-tick window.

## `promo-redemptions.js` — D1, capped, stacked & Express promo-code redemption tracking

Owns `promo_redemptions` so all capped promo codes (including native Stripe
promo sessions without gift cards), promo codes folded into ephemeral combined
Stripe coupons alongside gift cards, and Express Checkout `pi_*` PaymentIntents
enforce `max_redemptions` limits atomically across concurrent checkouts.

- **Key exports:** `PROMO_HOLD_TTL_MS` (35m), `ASYNC_PROMO_HOLD_MS` (14d),
  `countPromoRedemptions`, `hasCommittedPromoRedemption`, `isPromoExhaustedInD1`,
  `hasPromoRedemptionCap`, `reservePromoRedemption`, `commitPromoRedemption`,
  `releasePromoRedemption`, `extendPromoRedemption`, `sweepStalePromoHolds`.
- **Contract:** Counts committed plus non-stale active holds in D1 alongside
  Stripe's own `times_redeemed`. Standard Checkout Session holds expire after
  35m (`PROMO_HOLD_TTL_MS`); unexpiring Express Checkout `pi_*` PaymentIntents
  and delayed async payments (extended via `extendPromoRedemption`) stay active
  up to 14 days (`ASYNC_PROMO_HOLD_MS`). `sweepStalePromoHolds` releases stale
  active holds (including untracked Express Checkout PaymentIntents).

## `claims.js` — D1, self-serve order claims

Owns `order_claims` for `POST /api/orders/claims` (`damaged`, `wrong_item`,
`missing_item`, `lost_in_transit`, `exchange`).

- **Key exports:** `CLAIM_TYPES`, `CLAIM_RESOLUTIONS`, `CLOSED_CLAIM_STATUSES`,
  `UPDATABLE_CLAIM_STATUSES`, `MAX_RESOLUTION_NOTE_LENGTH`, `findOrderForClaim`,
  `findActiveClaim`, `recordClaim`, `updateClaimStatus`, `listClaimsBySessions`,
  `listClaimsForOrders`, `listClaimsForSession`.
- **Contract:** Keyed by `YL-RC-XXXX-XXXX` and linked to `orders.session_id` +
  `orders.email_hash`; raw photo bytes and raw email addresses are never stored
  in D1.

## `change-requests.js` — D1, pre-fulfillment order change requests

Owns `order_change_requests` for `POST /api/orders/change-request`
(`cancel_order`, `edit_address`, `transfer_seat`, `reschedule_pickup`,
`convert_to_shipping`).

- **Key exports:** `CHANGE_REQUEST_TYPES`, `CLOSED_CHANGE_REQUEST_STATUSES`,
  `findOrderForChangeRequest`, `findActiveChangeRequest`, `recordChangeRequest`,
  `listChangeRequestsForOrders`, `listOpenChangeRequestsBySessions`.
- **Contract:** Stores only non-PII structured metadata keyed by
  `YL-CR-XXXX-XXXX`; replacement street addresses and raw emails are sent solely
  in the shop email and never persisted in D1.

## `crypto.js` — stateless, shared WebCrypto primitives

Provides one audited implementation of HMAC signing, constant-time comparisons,
and binary encoding shared across state and route modules.

- **Key exports:** `MIN_SECRET_LENGTH` (`16`), `isUsableSecret`, `hmacSha256`,
  `timingSafeEqualStrings`, `timingSafeEqualBytes`, `bytesToBase64Url`,
  `bytesToHex`, `hexToBytes`.

## `site-fetch.js` — stateless, resilient cached storefront fetches

Fetches static storefront JSON (`products.json`, `events.json`, `content.json`)
with Cloudflare 5-minute edge caching and one 200ms retry on network errors or
5xx responses.

- **Key exports:** `SITE_FETCH_RETRY_DELAY_MS` (`200`), `fetchSiteFile`,
  `fetchCachedSiteResponse`, `responseServedAt`.
- **Contract:** Never retries 4xx answers; exposes `responseServedAt` (from the
  `Date` header) so `inventory.js` can guard against stale-cache reseeds.

## `site-data.js` — cached HTTP, non-money-path catalog & settings

Wraps `site-fetch.js` for non-money-path callers (retention, alerts, Square
sync, `/api/inventory`, `/api/reviews/helpfulness`, `/api/unsubscribe`) to read
`products.json`, `content.json`, `events.json` (including workshop tickets via
`tickets.js`), `site-reviews.json`, and `email-preference-copy.json`.

- **Key exports:** `DEFAULT_POINTS_PER_DOLLAR` (`1`),
  `DEFAULT_LOYALTY_POINTS_NAME` (`"Alt-Points"`),
  `DEFAULT_LOYALTY_POINTS_SINGULAR` (`"Alt-Point"`),
  `DEFAULT_LOYALTY_BADGE_EMOJI` (`"★"`), `loadSiteJson`, `loadProductIndex`,
  `loadSiteSettings`, `normalizeLoyaltyConfig`, `loadLoyaltyConfig`,
  `loadPointsPerDollar`, `loadEvents`, `loadReviewIndex`, `loadPreferenceCopy`,
  `resetPreferenceCopyCache`.
- **Contract:** Degrades gracefully to empty indexes, `null` (for
  `loadReviewIndex` and `loadPreferenceCopy`), or documented defaults on
  fetch errors so a static-origin blip never blocks webhooks or cron jobs.

## `referrals.js` — D1, Give-$5/Get-$5 buyer referrals

Owns `referral_codes` (one stable friend Stripe Promotion Code per canonical
buyer email) and `referral_attributions` (one row per qualifying referred order,
keyed on `referred_session_id` for webhook idempotency).

- **Key exports:** `getReferralCodeByCanonical`, `getReferralCodeByPromoId`,
  `saveReferralCode`, `getReferralAttribution`, `hasReferredCanonical`,
  `saveReferralAttribution`, `hasPriorBuyerOrder`,
  `markReferralAttributionRevoked`, `getReferralStats`,
  `listActiveReferralRewards`, `markReferralRewardRedeemed`,
  `getReferralAttributionByRewardPromoId`.
- **Contract:** Enforces first-order eligibility via `hasPriorBuyerOrder` and
  `hasReferredCanonical`, links each referred order to the referrer's minted
  reward promotion code and queued email, and supports full-refund/dispute
  revocation via `markReferralAttributionRevoked`.

## `workshop-attendees.js` — D1, per-seat workshop attendee roster

Owns `workshop_attendees` keyed by `(session_id, workshop_id, seat_index)` so
multi-seat workshop bookings never overflow Stripe Checkout's 500-character
metadata limit.

- **Key exports:** `MAX_ATTENDEE_NAME_LEN` (`160`), `MAX_ATTENDEE_EMAIL_LEN`
  (`160`), `MAX_ATTENDEE_ALLERGY_LEN` (`300`), `MAX_WORKSHOP_SEATS_PER_ORDER`
  (`20`), `PENDING_ATTENDEE_TTL_MS` (35m), `ATTENDEE_PII_RETENTION_DAYS` (`30`),
  `validateWorkshopAttendees`, `savePendingAttendees`,
  `commitAttendeesForSession`, `extendPendingAttendees`,
  `releaseAttendeesForSession`, `cancelAttendeesForSession`,
  `getAttendeesForSession`, `getConfirmedAttendeesForWorkshop`,
  `sweepExpiredPendingAttendees`, `purgePastWorkshopAttendeePii`.
- **Contract:** Inserts `'pending'` rows at checkout creation, commits them to
  `'confirmed'` on `checkout.session.completed` (populating Seat 1 from buyer
  details when `use_buyer = 1`), releases `'pending'` rows on expiry or hourly
  sweep, scrubs PII on full refund (`'cancelled'`), and purges rows 30 days
  after `workshop_date` passes via `purgePastWorkshopAttendeePii`.

## `product-questions.js` — D1, moderated product-page Q&A

Owns `product_questions` keyed by `id` with indexes on
`(product_id, status, created_at DESC)` and `(status, created_at DESC)`.

- **Key exports:** `createProductQuestion`, `listPublishedQuestions`,
  `listAdminQuestions`, `getProductQuestionById`, `moderateProductQuestion`.
- **Contract:** Public reads filter `status = 'published'` and never select
  `asker_email`; admin reads expose `hasEmail` only without leaking raw email
  addresses.

## `subscriptions.js` — D1, Stripe Subscribe-and-Save records

Owns `subscriptions` keyed by `subscription_id` with indexes on
`(email_hash, updated_at DESC)` and `(customer_id)`.

- **Key exports:** `upsertSubscription`, `listSubscriptionsByEmailHash`,
  `findOwnedCustomerId`, `updateSubscriptionStatus`.
- **Contract:** Orders-portal reads omit raw `customer_id` and `email_hash`;
  Billing Portal lookups verify `email_hash` ownership via
  `findOwnedCustomerId`.
