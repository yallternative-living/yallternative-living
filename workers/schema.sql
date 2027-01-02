-- ---------------------------------------------------------------------------
-- workers/schema.sql -- D1 schema for the Y'allternative Living state layer.
--
-- This file is the human-readable source of truth, applied at deploy time via
-- `scripts/deploy-site.js --deploy-worker` (or `wrangler d1 execute`).
-- `workers/migrations-runner.js` mirrors the SAME statements for in-memory
-- SQLite test seeding and upgrade verification, and `scripts/worker-state.test.js`
-- fails the build if the two ever drift apart. `workers/state/migrations.js`
-- ships only a lightweight runtime `schema_version` guard in the Worker bundle.
--
-- Apply by hand to a fresh database with:
--   wrangler d1 execute yallternative-state --remote --file=workers/schema.sql
-- (and upsert `schema_version` to `SCHEMA_VERSION`, or use `npm run deploy:worker`).
--
-- Every statement is IF NOT EXISTS, so re-running it is free and harmless.
--
-- What is NOT here: gift-card balances (they live in the GiftCardLedger Durable
-- Object, one per code, because they need serialised read-modify-write) and
-- orders (Stripe is the system of record -- the retention layer below keeps one
-- lightweight signal row per order, not a copy of it). D1 holds only what is
-- naturally sharded by a random key and never contended.
-- ---------------------------------------------------------------------------

-- Applied-schema marker. `id` is pinned to 1 by a CHECK so the table can hold
-- at most one row and deploy-time / test migrations can upsert it without a race.
CREATE TABLE IF NOT EXISTS schema_version (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  version    INTEGER NOT NULL,
  applied_at INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- webhook_events -- exactly-once processing of Stripe webhooks.
--
-- Stripe delivers at least once and retries for about three days. The handler
-- claims the event id here BEFORE any side effect: the PRIMARY KEY plus
-- INSERT OR IGNORE means the first delivery gets meta.changes = 1 and every
-- redelivery gets 0. A handler that fails deletes its own claim (releaseEvent)
-- so the retry can pick the work up again.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS webhook_events (
  event_id     TEXT PRIMARY KEY,          -- Stripe evt_… id
  type         TEXT,                      -- e.g. checkout.session.completed
  status       TEXT NOT NULL,             -- 'processing' | 'done'
  claimed_at   INTEGER NOT NULL,          -- epoch ms
  completed_at INTEGER
);

-- Supports the cron sweep, which deletes by age.
CREATE INDEX IF NOT EXISTS webhook_events_claimed_at ON webhook_events (claimed_at);

-- ---------------------------------------------------------------------------
-- loyalty_ledger -- append-only Alt-Points ledger, keyed by normalised email.
--
-- Positive `points` is a credit, negative is a debit; the balance is SUM(points)
-- for the email. Rows are never updated or deleted.
--
-- `order_id` is UNIQUE so a redelivered order webhook cannot pay out twice.
-- SQLite treats NULLs as distinct in a UNIQUE index, so debit rows (which carry
-- NULL here and use `ref_id` instead) do not collide with each other.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS loyalty_ledger (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT    NOT NULL,            -- lowercased, trimmed
  points     INTEGER NOT NULL,            -- signed: + credit, - debit
  order_id   TEXT UNIQUE,                 -- credits only; the idempotency key
  reason     TEXT,                        -- 'order', 'birthday', 'redemption'…
  ref_id     TEXT,                        -- debits only: the voucher/redemption id
  created_at INTEGER NOT NULL
);

-- balance() and statement() both filter by email; without this every read is a
-- full scan, and rows read is the metered resource on the free plan.
CREATE INDEX IF NOT EXISTS loyalty_ledger_email ON loyalty_ledger (email, id);

-- debit() checks this to refuse a repeated redemption reference.
CREATE INDEX IF NOT EXISTS loyalty_ledger_ref ON loyalty_ledger (ref_id);

-- ---------------------------------------------------------------------------
-- burned_tokens -- single-use enforcement for magic-link tokens.
--
-- Verification itself is stateless (HMAC), so this table is touched once per
-- successful link click and nothing else. `expires_at` is epoch SECONDS, matching
-- the token's own `exp` claim: once that passes, the row can be swept because the
-- token would be rejected on expiry anyway.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS burned_tokens (
  token_id   TEXT PRIMARY KEY,            -- the token's jti claim
  expires_at INTEGER NOT NULL,            -- epoch SECONDS
  burned_at  INTEGER NOT NULL             -- epoch ms
);

CREATE INDEX IF NOT EXISTS burned_tokens_expires_at ON burned_tokens (expires_at);

-- ---------------------------------------------------------------------------
-- RETENTION LAYER (schema version 2)
--
-- Everything below backs the post-purchase sequence, the abandoned-checkout
-- recovery mail, the birthday club and the loyalty payouts. The same rules as
-- above apply: append-only or idempotent-by-primary-key, indexed reads, and a
-- sweeper for anything that grows.
--
-- WHY D1 AND A CRON, NOT ONE DURABLE OBJECT ALARM PER ORDER.
-- The sends are day-scale (day 2-3, day 7-14, a birthday once a year), so
-- minute precision buys nothing. A DO-per-order costs one object plus one
-- alarm per order, its state cannot be listed or audited, and a dropped alarm
-- is silent. One `email_queue` table drained by the `scheduled` handler in
-- workers/checkout.js is a single indexed query per tick, is inspectable with
-- `wrangler d1 execute`, retries on its own, and reuses the cron handler that
-- already exists for the webhook sweep.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- order_signals -- ONE LIGHTWEIGHT ROW PER ORDER. Not a copy of the order:
-- Stripe stays the system of record (see the header of this file). This holds
-- only what a delayed email needs to be written -- who to write to, what they
-- bought, and when -- so the day-2 and day-10 sends do not have to call Stripe
-- back days later for data that may have been redacted by then.
--
-- `email_hash` is SHA-256 of the normalised address. It is what logs, metrics
-- and idempotency keys use, so an operational trace never carries the address
-- itself. `email` is still stored because an email cannot be sent to a hash.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS order_signals (
  order_id    TEXT PRIMARY KEY,          -- Stripe Checkout Session id; the idempotency key
  email       TEXT NOT NULL,             -- lowercased, trimmed
  email_hash  TEXT NOT NULL,             -- sha256 hex of `email`
  product_ids TEXT,                      -- comma-joined product ids from the session
  categories  TEXT,                      -- comma-joined catalogue categories
  placed_at   INTEGER NOT NULL           -- epoch ms
);

CREATE INDEX IF NOT EXISTS order_signals_email ON order_signals (email, placed_at);
CREATE INDEX IF NOT EXISTS order_signals_email_hash_placed ON order_signals (email_hash, placed_at DESC);

-- ---------------------------------------------------------------------------
-- email_queue -- the send schedule. One row per (kind, subject) pair, with the
-- pair baked into `id` so INSERT OR IGNORE is the whole idempotency story: a
-- redelivered webhook re-enqueues nothing.
--
-- `payload` is JSON and holds only what the template renders (product ids, a
-- recovery URL, a promotion code). Never card data, never an address.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS email_queue (
  id         TEXT PRIMARY KEY,           -- e.g. "usage-guide:cs_test_123"
  kind       TEXT NOT NULL,              -- usage-guide | review-request | recovery | birthday | loyalty-reward
  email      TEXT NOT NULL,
  payload    TEXT,                       -- JSON
  send_after INTEGER NOT NULL,           -- epoch ms; the drain ignores anything later
  status     TEXT NOT NULL,              -- 'pending' | 'sent' | 'skipped' | 'failed'
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  sent_at    INTEGER
);

-- The drain's only query: pending rows whose time has come, oldest first.
CREATE INDEX IF NOT EXISTS email_queue_due ON email_queue (status, send_after);
CREATE INDEX IF NOT EXISTS email_queue_kind_email_created ON email_queue (kind, email, created_at);

-- ---------------------------------------------------------------------------
-- email_suppression -- the opt-out list, honoured by EVERY marketing send.
--
-- Checked in the drain, immediately before the Resend call, rather than at
-- enqueue time: someone who unsubscribes on day 3 must not receive the review
-- request that was queued for them on day 0.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS email_suppression (
  email      TEXT PRIMARY KEY,           -- lowercased, trimmed
  reason     TEXT,                       -- 'unsubscribe' | 'bounce' | 'manual'
  created_at INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- email_contacts -- the opaque id an unsubscribe link carries.
--
-- The link must not contain the address (an unsubscribe URL ends up in logs,
-- proxies and screenshots), so it carries `unsub_id`: HMAC-SHA-256 of the
-- address under MAGIC_LINK_SECRET, truncated. It is stable, unguessable and
-- one-way, and this table is what turns it back into an address.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS email_contacts (
  unsub_id   TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- birthday_club -- MM-DD ONLY. No year, ever.
--
-- A month and day cannot be turned into an age, cannot answer a bank's
-- security question, and is not a date of birth for any privacy regime that
-- treats one specially. The form enforces MM/DD and so does the route; the
-- column is CHECKed as well so a future caller cannot widen it by accident.
-- `consent_at` is the record of when the person asked to be in the club.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS birthday_club (
  email      TEXT PRIMARY KEY,           -- lowercased, trimmed
  month_day  TEXT NOT NULL CHECK (length(month_day) = 5),
  consent_at INTEGER NOT NULL,           -- epoch ms
  source     TEXT                        -- 'thank-you' | 'admin' | ...
);

-- The daily cron reads by month_day and nothing else.
CREATE INDEX IF NOT EXISTS birthday_club_month_day ON birthday_club (month_day);

-- ---------------------------------------------------------------------------
-- welcome_codes -- one minted Stripe Promotion Code per subscriber address.
--
-- The row is the rate limit AND the idempotency key: a second request for the
-- same address returns the code that was already minted rather than minting a
-- second one, so refreshing welcome.html cannot spray promotion codes into the
-- Stripe account.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS welcome_codes (
  email      TEXT PRIMARY KEY,
  code       TEXT NOT NULL,              -- the redeemable string Stripe generated
  promo_id   TEXT,                       -- promo_… id, for support lookups
  expires_at INTEGER NOT NULL,           -- epoch SECONDS, matching Stripe's expires_at
  created_at INTEGER NOT NULL            -- epoch ms
);

-- ---------------------------------------------------------------------------
-- ADVERSE EVENTS (schema version 3) -- the MoCRA reaction reports.
--
-- One row per submission of the form on /safety (workers/routes/safety-report.js).
-- MoCRA (21 U.S.C. 364a, FD&C Act section 609(a)) requires the label to carry a
-- contact through which a consumer can report an adverse event; this table is
-- what that contact writes to. The columns are the fields a MedWatch Form FDA
-- 3500A report needs, so a serious event can be forwarded to the FDA within 15
-- BUSINESS DAYS without going back to the reporter for anything.
--
-- RETENTION: THREE YEARS. MoCRA's retention rule is six years
-- (21 U.S.C. 364a(c)(2)), with three for small businesses under section 612 --
-- under $1M average gross annual sales over the prior three years. This shop is
-- under that threshold. IF THE THREE-YEAR AVERAGE EVER CROSSES $1M THE PERIOD
-- BECOMES SIX YEARS, here and in workers/routes/safety-report.js, safety.html
-- and privacy.html.
--
-- It is a MINIMUM, not a purge date, and NOTHING SWEEPS THIS TABLE. The cron in
-- workers/checkout.js deletes old rows from webhook_events, burned_tokens and
-- email_queue; do not add adverse_events to that list.
--
-- `serious` is computed server-side from `outcomes`, never taken from the
-- client. `ip_hash` is a salted SHA-256 prefix, so an abusive submitter can be
-- recognised without the address itself ever being stored.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS adverse_events (
  id              TEXT PRIMARY KEY,        -- the reference, YL-AE-XXXX-XXXX
  created_at      INTEGER NOT NULL,        -- epoch ms; the 15-business-day clock starts here
  product_id      TEXT,                    -- catalogue id, or "other" / empty
  lot             TEXT,                    -- lot or batch number off the label
  channel         TEXT,                    -- 'site' | 'etsy' | 'in-person'
  first_use_date  TEXT,                    -- YYYY-MM-DD
  reaction_date   TEXT,                    -- YYYY-MM-DD
  body_area       TEXT,
  description     TEXT NOT NULL,           -- the reporter's own words
  outcomes        TEXT NOT NULL,           -- JSON array of outcome ids
  stopped_use     TEXT,                    -- 'yes' | 'no' | ''
  reporter_name   TEXT,
  reporter_email  TEXT NOT NULL,
  reporter_phone  TEXT,
  age_range       TEXT,
  sex             TEXT,
  contact_consent INTEGER NOT NULL DEFAULT 0,
  serious         INTEGER NOT NULL DEFAULT 0,  -- computed from `outcomes`
  status          TEXT NOT NULL,           -- 'new' | 'reviewed' | 'reported-to-fda'
  ip_hash         TEXT                     -- salted sha256 prefix; never the IP
);

-- The two reads the shop actually makes: "what is new and serious" and
-- "everything since <date>" when a record request arrives.
CREATE INDEX IF NOT EXISTS adverse_events_triage ON adverse_events (serious, status, created_at);
CREATE INDEX IF NOT EXISTS adverse_events_created_at ON adverse_events (created_at);

-- ---------------------------------------------------------------------------
-- v4 (2026-09-02): automation tables.
--
-- restock_signups: "tell me when it's back" now stores the address so the
-- hourly cron can email the shopper itself once the product is in stock (it
-- used to only tell the owner someone asked). notified_at set = done.
--
-- market_alert_subscribers: the events page's "email me the next market date"
-- form posts here instead of Kit, so the cron can send a day-before reminder
-- for each upcoming market. Unsubscribes go through the same suppression list
-- as every other marketing email.
--
-- job_state: one row per scheduled job -- the "last ran on <day>" marker that
-- keeps a daily/monthly job from running twice inside the hourly cron.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS restock_signups (
  id           TEXT PRIMARY KEY,
  product_id   TEXT NOT NULL,
  variant      TEXT NOT NULL DEFAULT '',
  email        TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  notified_at  INTEGER,
  UNIQUE (product_id, variant, email)
);
CREATE INDEX IF NOT EXISTS restock_signups_pending ON restock_signups (product_id, variant, notified_at);
CREATE INDEX IF NOT EXISTS restock_signups_email ON restock_signups (email, notified_at);

CREATE TABLE IF NOT EXISTS market_alert_subscribers (
  email          TEXT PRIMARY KEY,
  created_at     INTEGER NOT NULL,
  consent_text   TEXT NOT NULL,
  last_event_id  TEXT,
  last_sent_at   INTEGER
);

CREATE TABLE IF NOT EXISTS job_state (
  job         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- v5 (2026-09-02): the analytics send claim.
--
-- One row per thing that has been reported to Umami from the server, keyed
-- "<kind>:<stripe id>" -- today only "order-paid:<checkout session id>", the
-- revenue event workers/routes/stripe-webhook.js sends so the Revenue report
-- counts orders whose shopper blocks the tracker or never returns to the
-- thank-you page.
--
-- Deliberately NOT the webhook_events claim. That one is released when a
-- handler fails so Stripe's retry can re-run every (idempotent) step; an
-- analytics send is not idempotent at the far end, so a redelivery would book
-- the same order's revenue twice. This claim is never released once the
-- request has been made.
--
-- Swept after 90 days by the hourly cron (workers/state/analytics-sends.js).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS analytics_sends (
  send_key    TEXT PRIMARY KEY,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS analytics_sends_created_at ON analytics_sends (created_at);

-- ---------------------------------------------------------------------------
-- v6 (2026-09-04): the transactional order-email record.
--
-- One row per order email that has actually been delivered, keyed
-- "<kind>:<stripe id>" -- today only "ship-notice:<payment intent id>", the
-- "your order is on its way" mail workers/routes/ship-notice.js sends when the
-- shop writes `fulfillment_status` onto the PaymentIntent.
--
-- Keyed on the ORDER, because the notice is not webhook-driven at all: Stripe
-- fires no event when PaymentIntent metadata is edited, so the hourly cron
-- sweep in routes/ship-notice.js re-reads every recent shipped order on every
-- pass for weeks, and every pass after the first must find this row and stop.
--
-- Deliberately NOT analytics_sends: that claim is taken BEFORE the side effect
-- and never released, because over-counting revenue is worse than missing it.
-- Here the row is written AFTER Resend accepts the message, so a refused send
-- leaves no row and the next hourly pass tries again -- a customer never told
-- their order shipped is worse than a rare duplicate.
--
-- Swept after 90 days by the hourly cron (workers/state/order-emails.js).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS order_emails (
  send_key    TEXT PRIMARY KEY,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS order_emails_created_at ON order_emails (created_at);

-- ---------------------------------------------------------------------------
-- v7 (2026-09-09): the inventory ledger -- the live count behind `stock`.
--
-- `stock` in assets/data/products.json is where the owner SETS a count (the
-- Sveltia CMS "Stock count" field). Until now it was also the only count:
-- checkout capped quantities against it but nothing wrote it back on a sale,
-- so a sell-out took effect only after a CMS save -> build -> CDN -> the
-- Worker's 300s catalog cache. These two tables are what counts DOWN.
--
-- inventory: one row per tracked product (a finite numeric `stock` in
-- products.json). Seeded lazily from the catalog the first time a tracked
-- product is seen: on_hand = stock, seed_stock = stock. `seed_stock` is the
-- catalog value the row was last seeded from; when products.json's stock
-- differs from it, the owner corrected the count and the row is re-seeded
-- (on_hand = new stock, seed_stock = new stock; active holds keep counting).
-- available = on_hand - reserved. CHECK (reserved <= on_hand) is the
-- oversell guard: a reserve that would exceed on-hand fails the statement,
-- and D1 rolls the whole batch back.
--
-- inventory_holds: one row per (session, product), the reserve -> commit ->
-- release state machine mirrored from the gift-card ledger.
--   active     reserved at checkout, waiting on the Stripe session
--   committed  checkout.session.completed (paid): on_hand -= qty, reserved -= qty
--   released   checkout.session.expired / async_payment_failed / a hold that
--              outlived its session (35 minutes after it was taken, or 14
--              days for a session that completed with a delayed payment
--              still clearing -- created_at is moved forward for that, see
--              workers/state/inventory.js awaitDelayedPayment): reserved -= qty
--   restocked  charge.refunded in full: on_hand += qty
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory (
  product_id  TEXT PRIMARY KEY,
  on_hand     INTEGER NOT NULL CHECK (on_hand >= 0),
  reserved    INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0 AND reserved <= on_hand),
  seed_stock  INTEGER NOT NULL,
  seed_at     INTEGER NOT NULL DEFAULT 0,
  synced_at   INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS inventory_holds (
  session_id  TEXT NOT NULL,
  product_id  TEXT NOT NULL,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  state       TEXT NOT NULL CHECK (state IN ('active','committed','released','restocked')),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, product_id)
);
CREATE INDEX IF NOT EXISTS inventory_holds_state ON inventory_holds (state, created_at);

-- ---------------------------------------------------------------------------
-- v9 (2026-09-09): orders -- the customer's own order history (v8 added
-- seed_at / synced_at to inventory; see workers/migrations-runner.js).
--
-- Stripe stays the system of record for an order; this is the customer-facing
-- COPY that /orders.html lists, written once per paid Checkout Session by the
-- webhook (workers/routes/stripe-webhook.js, persistOrder) so a repeat buyer
-- can see what they bought, reorder it, and follow a parcel without a
-- `cs_...` reference in hand. order_signals could not do this job: it holds
-- product ids and categories for the email sequence, not quantities, unit
-- prices, totals, status or tracking.
--
-- email_hash is SHA-256 of the normalised address (workers/state/retention.js
-- hashEmail, the same digest order_signals carries) -- the address itself is
-- never written here. The magic link a customer clicks carries that hash as
-- its subject, so neither the URL nor this table holds an email; the one
-- thing that needs the address (the points balance) reads it back from
-- order_signals, which already stores it for the email sequence.
--
-- payment_intent lets the hourly ship-notice sweep (routes/ship-notice.js)
-- merge fulfillment_status and tracking_url in by the id the owner's Stripe
-- edit is keyed on, without a session lookup.
--
-- Nothing sweeps this table, on purpose: an order history that forgets is
-- not one. Rows are small (a JSON list of name/qty/unit price per line).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS orders (
  session_id        TEXT PRIMARY KEY,
  email_hash        TEXT NOT NULL,
  payment_intent    TEXT,
  created           INTEGER NOT NULL,
  amount_total      INTEGER NOT NULL,
  amount_subtotal   INTEGER,
  amount_discount   INTEGER,
  discount_code     TEXT,
  gift_card_applied INTEGER,
  amount_shipping   INTEGER,
  amount_tax        INTEGER,
  currency          TEXT NOT NULL,
  status            TEXT NOT NULL,
  line_items_json   TEXT NOT NULL,
  tracking_url      TEXT,
  shipped_at        TEXT,
  delivery          TEXT,
  pickup_market     TEXT,
  is_gift_order     INTEGER NOT NULL DEFAULT 0,
  hide_prices       INTEGER NOT NULL DEFAULT 0,
  order_note        TEXT,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_email_hash ON orders (email_hash, created);
CREATE INDEX IF NOT EXISTS orders_payment_intent ON orders (payment_intent);

-- ---------------------------------------------------------------------------
-- v10 (2026-09-10): the register -- Square sales count down the same shelf
-- (workers/state/square-sync.js, workers/routes/square-webhook.js).
--
-- square_sales: one row per Square ORDER that has been counted off the
-- inventory ledger. Keyed on the order, not the payment or the webhook event,
-- because a split tender is two `payment.updated` events for one sale, and
-- Square redelivers an event until it gets a 2xx; the webhook_events claim
-- stops the redelivery and this row stops the second payment. lines_json is
-- the `[{productId, qty}]` to deduct, recorded at claim time so a retry that
-- resumes a crashed attempt deducts the same lines, and so a full refund can
-- put back exactly what was taken. state: pending (claimed) -> applied (the
-- shelf moved, in the same batch that flipped it) -> restocked (the whole
-- ORDER refunded), once each way; see workers/state/square-sync.js. Swept
-- after 90 days (a refund later than that is adjusted by hand).
--
-- square_catalog: the register's items, one row per Square ITEM_VARIATION,
-- with the product id its SKU resolved to (NULL when it did not -- the owner
-- is emailed the first time such an item sells). last_pushed_count is the
-- available count last written to Square for the variation, so the hourly
-- push only writes rows whose count moved.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS square_sales (
  order_id     TEXT PRIMARY KEY,
  state        TEXT NOT NULL CHECK (state IN ('pending','applied','restocked')),
  lines_json   TEXT NOT NULL,
  location_id  TEXT,
  sold_at      INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS square_sales_sold_at ON square_sales (sold_at);
CREATE TABLE IF NOT EXISTS square_catalog (
  variation_id       TEXT PRIMARY KEY,
  sku                TEXT,
  item_name          TEXT,
  variation_name     TEXT,
  product_id         TEXT,
  resolved_at        INTEGER NOT NULL,
  last_pushed_count  INTEGER,
  last_pushed_at     INTEGER
);
CREATE INDEX IF NOT EXISTS square_catalog_product ON square_catalog (product_id);

-- ---------------------------------------------------------------------------
-- v12 / v31 (2026-12-24, 2026-12-31): order_claims -- self-serve exchange &
-- damage claims from /orders.html (workers/state/claims.js,
-- workers/routes/claims.js, workers/routes/fulfillment.js).
--
-- Stores only structured claim metadata (reference, session_id, email_hash,
-- claim_type, resolution, selected items JSON, notes, photo_count, status,
-- resolution_note, is_gift_recipient).
-- Never stores raw photo binary data or raw email addresses: validated photos
-- are forwarded solely as Resend email attachments to ORDER_NOTIFY_EMAIL.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS order_claims (
  id                TEXT PRIMARY KEY,
  session_id        TEXT NOT NULL,
  email_hash        TEXT NOT NULL,
  claim_type        TEXT NOT NULL CHECK (claim_type IN ('damaged','wrong_item','missing_item','lost_in_transit','exchange')),
  resolution        TEXT NOT NULL CHECK (resolution IN ('replacement','refund','exchange','store_credit')),
  items_json        TEXT NOT NULL,
  notes             TEXT NOT NULL DEFAULT '',
  photo_count       INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'submitted',
  resolution_note   TEXT NOT NULL DEFAULT '',
  is_gift_recipient INTEGER NOT NULL DEFAULT 0,
  credit_cents      INTEGER,
  credit_issued_at  INTEGER,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS order_claims_session ON order_claims (session_id, created_at);
CREATE INDEX IF NOT EXISTS order_claims_email_hash ON order_claims (email_hash, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS order_claims_active_unique ON order_claims (session_id, claim_type) WHERE status NOT IN ('resolved', 'closed', 'rejected');

-- ---------------------------------------------------------------------------
-- v13 (2026-12-24): promo_redemptions -- D1 redemption tracking for promo
-- codes folded into combined ephemeral Stripe coupons alongside gift cards.
--
-- Stripe Checkout allows only one `discounts` entry. When a shopper stacks a
-- promo code with one or more gift cards, checkout mints a single-use
-- ephemeral `amount_off` coupon (`discounts[0][coupon]`) for the combined
-- goods discount. Stripe does not increment `promotion_code.times_redeemed`
-- on that path, so this table tracks active holds and committed redemptions
-- for capped / single-use codes (such as welcome codes) so they cannot be
-- reused on a second order.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS promo_redemptions (
  session_id  TEXT NOT NULL,
  promo_id    TEXT NOT NULL,
  coupon_id   TEXT,
  code        TEXT NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('active','committed','released')),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, promo_id)
);
CREATE INDEX IF NOT EXISTS promo_redemptions_promo ON promo_redemptions (promo_id, state);
CREATE INDEX IF NOT EXISTS promo_redemptions_coupon ON promo_redemptions (coupon_id, state);

-- ---------------------------------------------------------------------------
-- v14 (2026-12-25): order_change_requests -- authenticated pre-fulfillment
-- cancel, shipping-address edit, and workshop seat transfer requests from
-- /orders.html (workers/state/change-requests.js, workers/routes/change-requests.js).
-- (v22 2026-12-26 adds 'transfer_seat' for workshop orders; v33 adds
-- resolution_note for optional non-PII staff resolution notes; v34 adds
-- 'reschedule_pickup' and 'convert_to_shipping' for local pickup orders.)
--
-- Stores ONLY non-PII request metadata (reference id, session_id, email_hash,
-- request_type, status, resolution_note, timestamps). Raw customer names,
-- street addresses, transferee details, raw email addresses, and customer
-- free-text notes are NEVER written here: replacement shipping addresses,
-- requested pickup market moves, and seat transfer details are delivered solely
-- in the urgent Resend email to ORDER_NOTIFY_EMAIL.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS order_change_requests (
  id              TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL,
  email_hash      TEXT NOT NULL,
  request_type    TEXT NOT NULL CHECK (request_type IN ('cancel_order','edit_address','transfer_seat','reschedule_pickup','convert_to_shipping')),
  status          TEXT NOT NULL DEFAULT 'pending',
  resolution_note TEXT NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS order_change_requests_session ON order_change_requests (session_id, created_at);
CREATE INDEX IF NOT EXISTS order_change_requests_email_hash ON order_change_requests (email_hash, created_at);
CREATE INDEX IF NOT EXISTS order_change_requests_status ON order_change_requests (status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS order_change_requests_active_unique ON order_change_requests (session_id) WHERE status NOT IN ('resolved', 'closed', 'rejected', 'completed');

-- ---------------------------------------------------------------------------
-- v16 (2026-12-25): email_topic_preferences -- per-topic opt-in / opt-out
-- state behind the GET/POST /api/unsubscribe preference center
-- (workers/state/retention.js, workers/routes/retention.js).
--
-- Topics: 'lifecycle' (post-purchase, recovery, loyalty, welcome), 'restock'
-- (back-in-stock alerts), 'market' (local market reminders), and 'birthday'
-- (birthday club rewards). Hard bounces in `email_suppression` (reason =
-- 'bounce') always outrank rows here and cannot be re-enabled by topic toggles
-- or fresh signups.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS email_topic_preferences (
  email      TEXT NOT NULL,
  topic      TEXT NOT NULL CHECK (topic IN ('lifecycle','restock','market','birthday')),
  subscribed INTEGER NOT NULL CHECK (subscribed IN (0, 1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (email, topic)
);

-- ---------------------------------------------------------------------------
-- v17 (2026-12-25): gift_card_deliveries -- scheduled gift card delivery queue
-- (v18 2026-12-26 adds 'cancelled' status for refunded/disputed orders)
-- and self-serve resend state (workers/state/gift-card-deliveries.js,
-- workers/routes/gift-card-deliveries.js).
--
-- NEVER stores plaintext gift card codes. Every code is re-derived on demand
-- from (session_id, unit_key) via deriveGiftCardCode so D1 reads never expose
-- bearer balances. Kept separate from email_queue / email_suppression because
-- paid digital gift cards are transactional and must never be blocked by
-- marketing opt-outs.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS gift_card_deliveries (
  session_id       TEXT NOT NULL,
  unit_key         TEXT NOT NULL,
  buyer_email_hash TEXT NOT NULL,
  amount_cents     INTEGER NOT NULL CHECK (amount_cents > 0),
  recipient_email  TEXT NOT NULL,
  sender_name      TEXT NOT NULL DEFAULT '',
  personal_message TEXT NOT NULL DEFAULT '',
  theme            TEXT NOT NULL DEFAULT 'classic',
  deliver_on       TEXT,
  deliver_at       INTEGER NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('scheduled','sent','failed','cancelled')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  sent_at          INTEGER,
  sending_at       INTEGER,
  edit_version     INTEGER NOT NULL DEFAULT 0,
  resend_count     INTEGER NOT NULL DEFAULT 0,
  last_resent_at   INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  PRIMARY KEY (session_id, unit_key)
);
CREATE INDEX IF NOT EXISTS gift_card_deliveries_due ON gift_card_deliveries (status, deliver_at);
CREATE INDEX IF NOT EXISTS gift_card_deliveries_buyer ON gift_card_deliveries (buyer_email_hash, session_id);
CREATE INDEX IF NOT EXISTS gift_card_deliveries_recipient ON gift_card_deliveries (LOWER(recipient_email), status, sent_at);

-- ---------------------------------------------------------------------------
-- v19 (2026-12-26): referral_codes & referral_attributions -- first-party
-- Give-$5/Get-$5 referral program (workers/state/referrals.js,
-- workers/routes/referrals.js).
--
-- `referral_codes` holds one stable friend Stripe Promotion Code per canonical
-- buyer email. `referral_attributions` records each qualifying referred order
-- (keyed by referred_session_id for webhook idempotency) and tracks the
-- single-use referrer reward promotion code for refund/dispute clawback.
-- Status `'revoked_redeemed'` records a refunded/disputed order whose reward
-- was already spent so the same referred buyer cannot farm infinite rewards.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS referral_codes (
  canonical_email TEXT PRIMARY KEY,
  email           TEXT NOT NULL,
  email_hash      TEXT NOT NULL,
  code            TEXT NOT NULL UNIQUE,
  promo_id        TEXT NOT NULL UNIQUE,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS referral_codes_email_hash ON referral_codes (email_hash);

CREATE TABLE IF NOT EXISTS referral_attributions (
  referred_session_id     TEXT PRIMARY KEY,
  referrer_canonical      TEXT NOT NULL,
  referrer_email_hash     TEXT NOT NULL,
  referred_canonical_hash TEXT NOT NULL,
  friend_code             TEXT NOT NULL,
  friend_promo_id         TEXT NOT NULL,
  reward_promo_id         TEXT,
  reward_code             TEXT,
  reward_email_id         TEXT,
  reward_expires_at       INTEGER,
  status                  TEXT NOT NULL CHECK (status IN ('rewarded','redeemed','suppressed','revoked','revoked_redeemed')),
  created_at              INTEGER NOT NULL,
  updated_at              INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS referral_attributions_referrer ON referral_attributions (referrer_canonical, status);
CREATE INDEX IF NOT EXISTS referral_attributions_referrer_hash ON referral_attributions (referrer_email_hash, status);
CREATE INDEX IF NOT EXISTS referral_attributions_referred_hash ON referral_attributions (referred_canonical_hash, status);
CREATE INDEX IF NOT EXISTS referral_attributions_reward_promo ON referral_attributions (reward_promo_id);
CREATE UNIQUE INDEX IF NOT EXISTS referral_attributions_one_buyer ON referral_attributions (referred_canonical_hash) WHERE status != 'revoked';

-- ---------------------------------------------------------------------------
-- v20 (2026-12-26): loyalty_rewards -- self-serve Alt-Points reward vault.
--
-- Stores minted single-use expiring Stripe promotion codes issued either
-- automatically by payOutLoyalty (including for lifecycle-unsubscribed buyers
-- so earned points are never stranded) or manually via POST /api/loyalty/redeem.
-- `id` matches the corresponding debit `ref_id` in `loyalty_ledger` so retries
-- stay idempotent.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS loyalty_rewards (
  id           TEXT PRIMARY KEY,
  email        TEXT NOT NULL,
  code         TEXT NOT NULL,
  promo_id     TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  points_spent INTEGER NOT NULL CHECK (points_spent > 0),
  order_id     TEXT,
  status       TEXT NOT NULL CHECK (status IN ('active','redeemed','revoked')),
  expires_at   INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS loyalty_rewards_email ON loyalty_rewards (email, status, expires_at);
CREATE INDEX IF NOT EXISTS loyalty_rewards_promo ON loyalty_rewards (promo_id);

-- ---------------------------------------------------------------------------
-- v24 (2026-12-26): order_auth_codes -- short-lived 6-digit verification
-- codes for inline cart-drawer sign-in (POST /api/orders/request-code and
-- POST /api/orders/verify-code in workers/routes/orders.js).
--
-- Keyed by SHA-256 of the normalised address (no raw email). Stores only an
-- HMAC-SHA-256 digest of the 6-digit code (keyed with MAGIC_LINK_SECRET),
-- attempt count (5-attempt cap), and 10-minute expiry. Burned on success.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS order_auth_codes (
  email_hash TEXT PRIMARY KEY,
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS order_auth_codes_expires_at ON order_auth_codes (expires_at);

-- ---------------------------------------------------------------------------
-- v27 (2026-12-30): review_votes -- helpfulness voting on customer reviews
-- (GET/POST /api/reviews/helpfulness in workers/routes/review-helpfulness.js).
--
-- Keyed by (review_id, voter_hash) so each anonymized voter holds at most one
-- vote per review and can toggle it cleanly. `voter_hash` is a domain-separated
-- salted SHA-256 prefix of the client IP (never the raw IP). `product_id` is
-- indexed so PDP queries filter to one product without a full-table scan.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS review_votes (
  review_id  TEXT NOT NULL,
  product_id TEXT NOT NULL DEFAULT '',
  voter_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (review_id, voter_hash)
);
CREATE INDEX IF NOT EXISTS review_votes_product ON review_votes (product_id, review_id);

-- ---------------------------------------------------------------------------
-- v27 (2026-12-30): workshop_attendees -- per-seat workshop attendee roster
-- and botanical/food allergy notes captured in the cart drawer
-- (workers/state/workshop-attendees.js, workers/checkout.js,
-- workers/routes/stripe-webhook.js, workers/routes/workshop-reminders.js).
--
-- Stored in D1 keyed by (session_id, workshop_id, seat_index) rather than
-- Stripe Checkout metadata to avoid Stripe's 500-character value limit.
-- Unpaid 'pending' rows are deleted on session expiry and by the hourly hold
-- sweep; full refunds mark rows 'cancelled' and scrub PII; daily retention
-- purges guest PII and allergy notes 30 days after workshop_date passes.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS workshop_attendees (
  session_id     TEXT NOT NULL,
  workshop_id    TEXT NOT NULL,
  seat_index     INTEGER NOT NULL CHECK (seat_index >= 0),
  use_buyer      INTEGER NOT NULL DEFAULT 0 CHECK (use_buyer IN (0, 1)),
  attendee_name  TEXT NOT NULL DEFAULT '',
  attendee_email TEXT NOT NULL DEFAULT '',
  allergy_notes  TEXT NOT NULL DEFAULT '',
  workshop_date  TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL CHECK (status IN ('pending','confirmed','released','cancelled')),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (session_id, workshop_id, seat_index)
);
CREATE INDEX IF NOT EXISTS workshop_attendees_status ON workshop_attendees (status, updated_at);
CREATE INDEX IF NOT EXISTS workshop_attendees_purge ON workshop_attendees (workshop_date, status);

-- ---------------------------------------------------------------------------
-- v30 (2026-12-31): product_questions & subscriptions
--   - product_questions: moderated customer Q&A on product detail pages
--     (workers/state/product-questions.js, workers/routes/product-questions.js).
--   - subscriptions: Stripe Subscribe-and-Save recurring consumable records
--     linked by email_hash and customer_id (workers/state/subscriptions.js,
--     workers/routes/subscriptions.js, workers/routes/stripe-webhook.js).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS product_questions (
  id          TEXT PRIMARY KEY,
  product_id  TEXT NOT NULL,
  asker_name  TEXT NOT NULL,
  asker_email TEXT NOT NULL DEFAULT '',
  question    TEXT NOT NULL,
  answer      TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL CHECK (status IN ('pending','published','rejected')),
  answered_at INTEGER,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS product_questions_pub ON product_questions (product_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS product_questions_status ON product_questions (status, created_at DESC);

CREATE TABLE IF NOT EXISTS subscriptions (
  subscription_id      TEXT PRIMARY KEY,
  customer_id          TEXT NOT NULL,
  email_hash           TEXT NOT NULL,
  status               TEXT NOT NULL,
  product_id           TEXT NOT NULL DEFAULT '',
  product_name         TEXT NOT NULL DEFAULT '',
  variant_label        TEXT NOT NULL DEFAULT '',
  quantity             INTEGER NOT NULL DEFAULT 1,
  interval_key         TEXT NOT NULL DEFAULT 'every-30-days',
  unit_amount_cents    INTEGER NOT NULL DEFAULT 0,
  current_period_end   INTEGER,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS subscriptions_email ON subscriptions (email_hash, updated_at DESC);
CREATE INDEX IF NOT EXISTS subscriptions_customer ON subscriptions (customer_id);



