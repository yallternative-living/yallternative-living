/**
 * @fileoverview Idempotent D1 schema application at first request.
 *
 * A Worker has no filesystem, so workers/schema.sql cannot be read at runtime.
 * The statements below are that file, transcribed. They are the same statements
 * in the same order, and scripts/worker-state.test.js compares the two so the
 * copy cannot silently drift from the documented schema.
 *
 * GUARD, IN TWO LAYERS
 * 1. `schema_version` -- a one-row table (CHECK (id = 1)) holding the applied
 *    version. When it already reads >= SCHEMA_VERSION, nothing runs.
 * 2. The isolate-level memo in `ensureSchema` -- after the first request on a
 *    Worker isolate, later requests do not query at all. A failed attempt clears
 *    the memo so the next request retries rather than serving a broken database
 *    forever.
 *
 * Every statement is CREATE ... IF NOT EXISTS, so even if both guards were
 * bypassed (two isolates racing on a cold deploy) the result is identical.
 *
 * BUDGET
 * Cold start costs 1 read + up to (SCHEMA_STATEMENTS.length + SCHEMA_ALTERS.length + 1)
 * writes (currently 41 on a fresh schema), once per deploy per isolate,
 * against a free-plan allowance of 100k row writes a day. The steady state is
 * zero queries.
 */

/**
 * Bump when SCHEMA_STATEMENTS changes; the new statements must stay additive.
 * v2 (2026-09-02) added the retention tables -- order_signals, email_queue,
 * email_suppression, email_contacts, birthday_club, welcome_codes.
 * v3 (2026-09-02) added adverse_events -- the MoCRA reaction reports behind
 * /safety. Nothing sweeps that table: its rows are kept for at least three
 * years (MoCRA's small-business retention period).
 * v4 (2026-09-02) added the automation tables -- restock_signups,
 * market_alert_subscribers and job_state (the once-per-day marker the cron's
 * daily and monthly jobs check before running).
 * v5 (2026-09-02) added analytics_sends -- the once-per-order claim that stops
 * a redelivered Stripe event booking the same revenue in Umami twice.
 * v6 (2026-09-04) added order_emails -- the record of transactional order mail
 * already delivered, so the ship notice goes out once per parcel however many
 * times the shop edits the fulfilment metadata behind it.
 * v7 (2026-09-09) added inventory and inventory_holds -- the live count that
 * decrements as orders are paid (workers/state/inventory.js), seeded from the
 * `stock` the owner sets in the CMS.
 * v8 (2026-09-09) added seed_at / synced_at to inventory (SCHEMA_ALTERS below)
 * so a stale catalog cannot reseed a row backwards and an un-tracked product
 * is marked instead of frozen.
 * v9 (2026-09-09) added orders -- the customer's own order history behind
 * /orders.html (workers/state/orders.js), written from
 * checkout.session.completed and keyed by a SHA-256 of the address, never
 * the address itself. v8 and v9 landed on parallel branches, each bumping
 * from v7; a database that reached "8" through either one is brought to 9
 * here, which is safe because every statement is idempotent (CREATE IF NOT
 * EXISTS, and the ALTERs swallow "duplicate column").
 * v10 (2026-09-10) added square_sales and square_catalog -- the register
 * (workers/state/square-sync.js): one row per Square order already counted
 * off the shelf, so a second payment on the same order or a redelivered
 * webhook moves nothing, and the SKU -> product map the register's items
 * resolve through.
 * v11 (2026-12-24) added `variant` to restock_signups with
 * UNIQUE (product_id, variant, email) and index (product_id, variant, notified_at),
 * rebuilding any pre-v11 restock_signups table in place so existing rows are
 * preserved with variant = '' while dropping the legacy UNIQUE (product_id, email).
 * v12 (2026-12-24) added order_claims -- self-serve exchange and damage-claim
 * records behind /orders.html (workers/state/claims.js, workers/routes/claims.js).
 * v13 (2026-12-24) added promo_redemptions -- D1 redemption tracking for promo
 * codes folded into combined ephemeral Stripe coupons alongside gift cards.
 * v14 (2026-12-25) added order_change_requests -- non-PII pre-fulfillment
 * cancel and shipping-address edit requests behind /orders.html
 * (workers/state/change-requests.js, workers/routes/change-requests.js).
 * v15 (2026-12-25) added `shipped_at` and `delivery` (`ship`, `pickup`, or
 * `digital`) to `orders` via additive SCHEMA_ALTERS so /orders.html renders
 * the same mode-aware fulfillment stepper and shipped date across both lookup
 * views without losing existing v14 rows.
 * v16 (2026-12-25) added `email_topic_preferences` -- per-topic opt-in /
 * opt-out state (`lifecycle`, `restock`, `market`, `birthday`) behind the
 * preference center while preserving `email_suppression` for hard bounces and
 * global opt-outs.
 * v17 (2026-12-25) added `gift_card_deliveries` -- scheduled digital gift card
 * delivery queue and self-serve resend tracking (never stores plaintext codes).
 * v18 (2026-12-26) added `'cancelled'` to `gift_card_deliveries.status` CHECK
 * constraint so refunded/disputed orders cancel scheduled deliveries.
 * v19 (2026-12-26) added `referral_codes` and `referral_attributions` for the
 * Give-$5/Get-$5 referral program (workers/state/referrals.js).
 * v20 (2026-12-26) added `loyalty_rewards` -- self-serve Alt-Points reward
 * vault storing minted Stripe promotion codes and statuses (`active`,
 * `redeemed`, `revoked`).
 * v21 (2026-12-26) added `reward_expires_at`, `'redeemed'` status, and
 * `referral_attributions_reward_promo` index to `referral_attributions` so
 * active and spent referral rewards remain distinguishable on-site.
 * v22 (2026-12-26) added `'transfer_seat'` to `order_change_requests.request_type`
 * CHECK constraint so workshop buyers can submit self-serve seat transfer requests.
 * v23 (2026-12-26) added `is_gift_order` and `hide_prices` (INTEGER NOT NULL
 * DEFAULT 0) to `orders` via additive SCHEMA_ALTERS so /orders.html and
 * /api/order-status can identify gift orders and render price-free gift
 * receipt controls without backfilling existing v22 rows.
 * v24 (2026-12-26) added `order_auth_codes` -- hashed 10-minute 6-digit codes
 * with a 5-attempt cap for inline cart-drawer sign-in.
 * v25 (2026-12-27) added `sending_at` (atomic send lease) and `edit_version`
 * (monotonic edit counter for Resend idempotency keys) to `gift_card_deliveries`.
 */
export const SCHEMA_VERSION = 25;

/** Verbatim from workers/schema.sql. Keep the two in sync -- worker-state.test.js compares every statement. */
export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS schema_version (
     id         INTEGER PRIMARY KEY CHECK (id = 1),
     version    INTEGER NOT NULL,
     applied_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS webhook_events (
     event_id     TEXT PRIMARY KEY,
     type         TEXT,
     status       TEXT NOT NULL,
     claimed_at   INTEGER NOT NULL,
     completed_at INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS webhook_events_claimed_at ON webhook_events (claimed_at)`,
  `CREATE TABLE IF NOT EXISTS loyalty_ledger (
     id         INTEGER PRIMARY KEY AUTOINCREMENT,
     email      TEXT    NOT NULL,
     points     INTEGER NOT NULL,
     order_id   TEXT UNIQUE,
     reason     TEXT,
     ref_id     TEXT,
     created_at INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS loyalty_ledger_email ON loyalty_ledger (email, id)`,
  `CREATE INDEX IF NOT EXISTS loyalty_ledger_ref ON loyalty_ledger (ref_id)`,
  `CREATE TABLE IF NOT EXISTS burned_tokens (
     token_id   TEXT PRIMARY KEY,
     expires_at INTEGER NOT NULL,
     burned_at  INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS burned_tokens_expires_at ON burned_tokens (expires_at)`,
  // --- schema version 2: the retention layer --------------------------------
  `CREATE TABLE IF NOT EXISTS order_signals (
     order_id    TEXT PRIMARY KEY,
     email       TEXT NOT NULL,
     email_hash  TEXT NOT NULL,
     product_ids TEXT,
     categories  TEXT,
     placed_at   INTEGER NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS order_signals_email ON order_signals (email, placed_at)`,
  `CREATE TABLE IF NOT EXISTS email_queue (
     id         TEXT PRIMARY KEY,
     kind       TEXT NOT NULL,
     email      TEXT NOT NULL,
     payload    TEXT,
     send_after INTEGER NOT NULL,
     status     TEXT NOT NULL,
     attempts   INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     sent_at    INTEGER
   )`,
  `CREATE INDEX IF NOT EXISTS email_queue_due ON email_queue (status, send_after)`,
  `CREATE TABLE IF NOT EXISTS email_suppression (
     email      TEXT PRIMARY KEY,
     reason     TEXT,
     created_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS email_contacts (
     unsub_id   TEXT PRIMARY KEY,
     email      TEXT NOT NULL UNIQUE,
     created_at INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS birthday_club (
     email      TEXT PRIMARY KEY,
     month_day  TEXT NOT NULL CHECK (length(month_day) = 5),
     consent_at INTEGER NOT NULL,
     source     TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS birthday_club_month_day ON birthday_club (month_day)`,
  `CREATE TABLE IF NOT EXISTS welcome_codes (
     email      TEXT PRIMARY KEY,
     code       TEXT NOT NULL,
     promo_id   TEXT,
     expires_at INTEGER NOT NULL,
     created_at INTEGER NOT NULL
   )`,
  // --- schema version 3: MoCRA adverse-event reports -------------------------
  // Written by workers/routes/safety-report.js, the endpoint behind the /safety
  // URL printed on the packaging. `serious` is computed server-side from
  // `outcomes`; `ip_hash` is a salted digest, never an address. KEPT FOR AT
  // LEAST THREE YEARS (MoCRA's small-business period; six if this shop's
  // three-year average sales ever cross $1M) -- no sweeper touches this table,
  // and none may be added.
  `CREATE TABLE IF NOT EXISTS adverse_events (
     id              TEXT PRIMARY KEY,
     created_at      INTEGER NOT NULL,
     product_id      TEXT,
     lot             TEXT,
     channel         TEXT,
     first_use_date  TEXT,
     reaction_date   TEXT,
     body_area       TEXT,
     description     TEXT NOT NULL,
     outcomes        TEXT NOT NULL,
     stopped_use     TEXT,
     reporter_name   TEXT,
     reporter_email  TEXT NOT NULL,
     reporter_phone  TEXT,
     age_range       TEXT,
     sex             TEXT,
     contact_consent INTEGER NOT NULL DEFAULT 0,
     serious         INTEGER NOT NULL DEFAULT 0,
     status          TEXT NOT NULL,
     ip_hash         TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS adverse_events_triage ON adverse_events (serious, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS adverse_events_created_at ON adverse_events (created_at)`,
  // v4 / v11: automation tables (see workers/schema.sql for the rationale)
  `CREATE TABLE IF NOT EXISTS restock_signups (
  id           TEXT PRIMARY KEY,
  product_id   TEXT NOT NULL,
  variant      TEXT NOT NULL DEFAULT '',
  email        TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  notified_at  INTEGER,
  UNIQUE (product_id, variant, email)
)`,
  `CREATE INDEX IF NOT EXISTS restock_signups_pending ON restock_signups (product_id, variant, notified_at)`,
  `CREATE TABLE IF NOT EXISTS market_alert_subscribers (
  email          TEXT PRIMARY KEY,
  created_at     INTEGER NOT NULL,
  consent_text   TEXT NOT NULL,
  last_event_id  TEXT,
  last_sent_at   INTEGER
)`,
  `CREATE TABLE IF NOT EXISTS job_state (
  job         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
)`,
  // v5: the analytics send claim (see workers/schema.sql for the rationale)
  `CREATE TABLE IF NOT EXISTS analytics_sends (
  send_key    TEXT PRIMARY KEY,
  created_at  INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS analytics_sends_created_at ON analytics_sends (created_at)`,
  // v6: the transactional order-email record (see workers/schema.sql for the
  // rationale -- in particular why it is not analytics_sends)
  `CREATE TABLE IF NOT EXISTS order_emails (
  send_key    TEXT PRIMARY KEY,
  created_at  INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS order_emails_created_at ON order_emails (created_at)`,
  // v7: the inventory ledger (see workers/schema.sql and workers/state/inventory.js
  // for the state machine and the seed / owner-correction rule)
  `CREATE TABLE IF NOT EXISTS inventory (
  product_id  TEXT PRIMARY KEY,
  on_hand     INTEGER NOT NULL CHECK (on_hand >= 0),
  reserved    INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0 AND reserved <= on_hand),
  seed_stock  INTEGER NOT NULL,
  seed_at     INTEGER NOT NULL DEFAULT 0,
  synced_at   INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS inventory_holds (
  session_id  TEXT NOT NULL,
  product_id  TEXT NOT NULL,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  state       TEXT NOT NULL CHECK (state IN ('active','committed','released','restocked')),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (session_id, product_id)
)`,
  `CREATE INDEX IF NOT EXISTS inventory_holds_state ON inventory_holds (state, created_at)`,
  // v9: the order history (see workers/schema.sql and workers/state/orders.js
  // for why the address is stored only as a hash, and why nothing sweeps it)
  `CREATE TABLE IF NOT EXISTS orders (
  session_id      TEXT PRIMARY KEY,
  email_hash      TEXT NOT NULL,
  payment_intent  TEXT,
  created         INTEGER NOT NULL,
  amount_total    INTEGER NOT NULL,
  currency        TEXT NOT NULL,
  status          TEXT NOT NULL,
  line_items_json TEXT NOT NULL,
  tracking_url    TEXT,
  shipped_at      TEXT,
  delivery        TEXT,
  is_gift_order   INTEGER NOT NULL DEFAULT 0,
  hide_prices     INTEGER NOT NULL DEFAULT 0,
  updated_at      INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS orders_email_hash ON orders (email_hash, created)`,
  `CREATE INDEX IF NOT EXISTS orders_payment_intent ON orders (payment_intent)`,
  // v10: the register (see workers/schema.sql and workers/state/square-sync.js
  // for why a sale is keyed on the Square ORDER, not the payment or the event)
  `CREATE TABLE IF NOT EXISTS square_sales (
  order_id     TEXT PRIMARY KEY,
  state        TEXT NOT NULL CHECK (state IN ('pending','applied','restocked')),
  lines_json   TEXT NOT NULL,
  location_id  TEXT,
  sold_at      INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS square_sales_sold_at ON square_sales (sold_at)`,
  `CREATE TABLE IF NOT EXISTS square_catalog (
  variation_id       TEXT PRIMARY KEY,
  sku                TEXT,
  item_name          TEXT,
  variation_name     TEXT,
  product_id         TEXT,
  resolved_at        INTEGER NOT NULL,
  last_pushed_count  INTEGER,
  last_pushed_at     INTEGER
)`,
  `CREATE INDEX IF NOT EXISTS square_catalog_product ON square_catalog (product_id)`,
  // v12: self-serve order claims (see workers/schema.sql and workers/state/claims.js)
  `CREATE TABLE IF NOT EXISTS order_claims (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  email_hash  TEXT NOT NULL,
  claim_type  TEXT NOT NULL CHECK (claim_type IN ('damaged','wrong_item','exchange')),
  resolution  TEXT NOT NULL CHECK (resolution IN ('replacement','refund','exchange')),
  items_json  TEXT NOT NULL,
  notes       TEXT NOT NULL DEFAULT '',
  photo_count INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'submitted',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS order_claims_session ON order_claims (session_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS order_claims_email_hash ON order_claims (email_hash, created_at)`,
  // v13: D1 redemption tracking for promo codes folded into combined ephemeral
  // Stripe coupons alongside gift cards (see workers/schema.sql).
  `CREATE TABLE IF NOT EXISTS promo_redemptions (
  session_id  TEXT PRIMARY KEY,
  promo_id    TEXT NOT NULL,
  coupon_id   TEXT,
  code        TEXT NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('active','committed','released')),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS promo_redemptions_promo ON promo_redemptions (promo_id, state)`,
  `CREATE INDEX IF NOT EXISTS promo_redemptions_coupon ON promo_redemptions (coupon_id, state)`,
  // v14 / v21: pre-fulfillment cancel, address edit & seat transfer requests (see workers/schema.sql)
  `CREATE TABLE IF NOT EXISTS order_change_requests (
  id           TEXT PRIMARY KEY,
  session_id   TEXT NOT NULL,
  email_hash   TEXT NOT NULL,
  request_type TEXT NOT NULL CHECK (request_type IN ('cancel_order','edit_address','transfer_seat')),
  status       TEXT NOT NULL DEFAULT 'pending',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS order_change_requests_session ON order_change_requests (session_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS order_change_requests_email_hash ON order_change_requests (email_hash, created_at)`,
  `CREATE INDEX IF NOT EXISTS order_change_requests_status ON order_change_requests (status, created_at)`,
  // v16: per-topic email preferences (see workers/schema.sql and workers/state/retention.js)
  `CREATE TABLE IF NOT EXISTS email_topic_preferences (
  email      TEXT NOT NULL,
  topic      TEXT NOT NULL CHECK (topic IN ('lifecycle','restock','market','birthday')),
  subscribed INTEGER NOT NULL CHECK (subscribed IN (0, 1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (email, topic)
)`,
  // v17: scheduled gift card delivery queue & self-serve resend tracking (see workers/schema.sql)
  `CREATE TABLE IF NOT EXISTS gift_card_deliveries (
  session_id       TEXT NOT NULL,
  unit_key         TEXT NOT NULL,
  buyer_email_hash TEXT NOT NULL,
  amount_cents     INTEGER NOT NULL CHECK (amount_cents > 0),
  recipient_email  TEXT NOT NULL,
  sender_name      TEXT NOT NULL DEFAULT '',
  personal_message TEXT NOT NULL DEFAULT '',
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
)`,
  `CREATE INDEX IF NOT EXISTS gift_card_deliveries_due ON gift_card_deliveries (status, deliver_at)`,
  `CREATE INDEX IF NOT EXISTS gift_card_deliveries_buyer ON gift_card_deliveries (buyer_email_hash, session_id)`,
  // v19: Give-$5/Get-$5 referral program (see workers/schema.sql and workers/state/referrals.js)
  `CREATE TABLE IF NOT EXISTS referral_codes (
  canonical_email TEXT PRIMARY KEY,
  email           TEXT NOT NULL,
  email_hash      TEXT NOT NULL,
  code            TEXT NOT NULL UNIQUE,
  promo_id        TEXT NOT NULL UNIQUE,
  created_at      INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS referral_codes_email_hash ON referral_codes (email_hash)`,
  `CREATE TABLE IF NOT EXISTS referral_attributions (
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
)`,
  `CREATE INDEX IF NOT EXISTS referral_attributions_referrer ON referral_attributions (referrer_canonical, status)`,
  `CREATE INDEX IF NOT EXISTS referral_attributions_referrer_hash ON referral_attributions (referrer_email_hash, status)`,
  `CREATE INDEX IF NOT EXISTS referral_attributions_referred_hash ON referral_attributions (referred_canonical_hash, status)`,
  `CREATE INDEX IF NOT EXISTS referral_attributions_reward_promo ON referral_attributions (reward_promo_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS referral_attributions_one_buyer ON referral_attributions (referred_canonical_hash) WHERE status != 'revoked'`,
  // v20: self-serve Alt-Points reward vault (see workers/schema.sql and workers/state/loyalty.js)
  `CREATE TABLE IF NOT EXISTS loyalty_rewards (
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
)`,
  `CREATE INDEX IF NOT EXISTS loyalty_rewards_email ON loyalty_rewards (email, status, expires_at)`,
  `CREATE INDEX IF NOT EXISTS loyalty_rewards_promo ON loyalty_rewards (promo_id)`,
  // v24: short-lived 6-digit inline sign-in codes (workers/routes/orders.js)
  `CREATE TABLE IF NOT EXISTS order_auth_codes (
  email_hash TEXT PRIMARY KEY,
  code_hash  TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS order_auth_codes_expires_at ON order_auth_codes (expires_at)`
];

/**
 * v8 (2026-09-09): columns added to a table that already exists on the live
 * database. CREATE TABLE IF NOT EXISTS cannot add them, so these run after
 * the CREATEs; SQLite has no ADD COLUMN IF NOT EXISTS, so a "duplicate
 * column" refusal (a fresh database, whose CREATE already carried them) is
 * the expected no-op and is swallowed. Anything else is a real failure.
 *   seed_at   -- when (catalog fetch time) the row was last seeded, so an
 *                isolate holding an OLDER catalog than the last owner
 *                correction cannot reseed the row backwards.
 *   synced_at -- last sync that saw the product as tracked, so a product
 *                the owner un-tracks is marked and re-tracking seeds fresh.
 */
export const SCHEMA_ALTERS = [
  `ALTER TABLE inventory ADD COLUMN seed_at INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE inventory ADD COLUMN synced_at INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN shipped_at TEXT`,
  `ALTER TABLE orders ADD COLUMN delivery TEXT`,
  `ALTER TABLE orders ADD COLUMN is_gift_order INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN hide_prices INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE gift_card_deliveries ADD COLUMN sending_at INTEGER`,
  `ALTER TABLE gift_card_deliveries ADD COLUMN edit_version INTEGER NOT NULL DEFAULT 0`
];

function isDuplicateColumn(err) {
  return /duplicate column/i.test(String((err && err.message) || err));
}

export function isNoSuchTable(err) {
  return /no such table/i.test(String((err && err.message) || err));
}

/** Per-isolate memo of the in-flight or completed migration. */
let pending = null;

/**
 * Applies the schema if this database has not reached SCHEMA_VERSION yet.
 * Always safe to call; runs every statement at most once per version.
 *
 * Reads `schema_version` FIRST so steady-state cold starts execute a single
 * read-only query (auto-retried by D1) instead of running DDL on every cold
 * isolate. Only creates `schema_version` when the table does not exist yet or
 * needs an upgrade.
 *
 * @param {object} db D1 binding
 * @returns {Promise<{applied: boolean, version: number}>}
 */
export async function applyMigrations(db, now = Date.now()) {
  try {
    const row = await db.prepare("SELECT version FROM schema_version WHERE id = 1").first();
    if (row && Number(row.version) >= SCHEMA_VERSION) {
      return { applied: false, version: Number(row.version) };
    }
  } catch (err) {
    if (!isNoSuchTable(err)) throw err;
  }

  // Fresh database or older schema version: ensure the version table exists.
  await db.prepare(SCHEMA_STATEMENTS[0]).run();
  const row = await db.prepare("SELECT version FROM schema_version WHERE id = 1").first();
  if (row && Number(row.version) >= SCHEMA_VERSION) {
    return { applied: false, version: Number(row.version) };
  }

  // v11 upgrade: SQLite cannot drop UNIQUE(product_id, email) with ALTER TABLE,
  // so rebuild any pre-v11 restock_signups table before SCHEMA_STATEMENTS runs.
  const restockCols = await db.prepare("PRAGMA table_info(restock_signups)").all();
  const colList = (restockCols && restockCols.results) || [];
  if (colList.length > 0 && !colList.some((c) => c && c.name === "variant")) {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS restock_signups_v11 (
  id           TEXT PRIMARY KEY,
  product_id   TEXT NOT NULL,
  variant      TEXT NOT NULL DEFAULT '',
  email        TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  notified_at  INTEGER,
  UNIQUE (product_id, variant, email)
)`
      )
      .run();
    await db
      .prepare(
        `INSERT OR IGNORE INTO restock_signups_v11 (id, product_id, variant, email, created_at, notified_at)
         SELECT id, product_id, '', email, created_at, notified_at FROM restock_signups`
      )
      .run();
    await db.prepare("DROP TABLE restock_signups").run();
    await db.prepare("ALTER TABLE restock_signups_v11 RENAME TO restock_signups").run();
  }

  // v18 upgrade: SQLite cannot alter a CHECK constraint in place, so rebuild
  // any pre-v18 gift_card_deliveries table lacking the 'cancelled' status.
  const gcTableRow = await db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'gift_card_deliveries'")
    .first();
  if (gcTableRow && typeof gcTableRow.sql === "string" && !gcTableRow.sql.includes("'cancelled'")) {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS gift_card_deliveries_v18 (
  session_id       TEXT NOT NULL,
  unit_key         TEXT NOT NULL,
  buyer_email_hash TEXT NOT NULL,
  amount_cents     INTEGER NOT NULL CHECK (amount_cents > 0),
  recipient_email  TEXT NOT NULL,
  sender_name      TEXT NOT NULL DEFAULT '',
  personal_message TEXT NOT NULL DEFAULT '',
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
)`
      )
      .run();
    await db
      .prepare(
        `INSERT OR IGNORE INTO gift_card_deliveries_v18
           (session_id, unit_key, buyer_email_hash, amount_cents, recipient_email,
            sender_name, personal_message, deliver_on, deliver_at, status,
            attempts, sent_at, resend_count, last_resent_at, created_at, updated_at)
         SELECT session_id, unit_key, buyer_email_hash, amount_cents, recipient_email,
                sender_name, personal_message, deliver_on, deliver_at, status,
                attempts, sent_at, resend_count, last_resent_at, created_at, updated_at
           FROM gift_card_deliveries`
      )
      .run();
    await db.prepare("DROP TABLE gift_card_deliveries").run();
    await db.prepare("ALTER TABLE gift_card_deliveries_v18 RENAME TO gift_card_deliveries").run();
  }

  // v21 upgrade: SQLite cannot alter a CHECK constraint in place, so rebuild
  // any pre-v21 referral_attributions table lacking 'redeemed' or reward_expires_at.
  const refTableRow = await db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'referral_attributions'"
    )
    .first();
  if (
    refTableRow &&
    typeof refTableRow.sql === "string" &&
    (!refTableRow.sql.includes("'redeemed'") || !refTableRow.sql.includes("reward_expires_at"))
  ) {
    const refCols = await db.prepare("PRAGMA table_info(referral_attributions)").all();
    const hasExpiresCol = ((refCols && refCols.results) || []).some(
      (c) => c && c.name === "reward_expires_at"
    );
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS referral_attributions_v21 (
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
)`
      )
      .run();
    await db
      .prepare(
        `INSERT OR IGNORE INTO referral_attributions_v21
           (referred_session_id, referrer_canonical, referrer_email_hash,
            referred_canonical_hash, friend_code, friend_promo_id,
            reward_promo_id, reward_code, reward_email_id, reward_expires_at,
            status, created_at, updated_at)
         SELECT referred_session_id, referrer_canonical, referrer_email_hash,
                referred_canonical_hash, friend_code, friend_promo_id,
                reward_promo_id, reward_code, reward_email_id, ${hasExpiresCol ? "reward_expires_at" : "NULL"},
                status, created_at, updated_at
           FROM referral_attributions`
      )
      .run();
    await db.prepare("DROP TABLE referral_attributions").run();
    await db.prepare("ALTER TABLE referral_attributions_v21 RENAME TO referral_attributions").run();
  }

  // v22 upgrade: SQLite cannot alter a CHECK constraint in place, so rebuild
  // any pre-v22 order_change_requests table lacking the 'transfer_seat' type.
  const crTableRow = await db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'order_change_requests'"
    )
    .first();
  if (
    crTableRow &&
    typeof crTableRow.sql === "string" &&
    !crTableRow.sql.includes("'transfer_seat'")
  ) {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS order_change_requests_v22 (
  id           TEXT PRIMARY KEY,
  session_id   TEXT NOT NULL,
  email_hash   TEXT NOT NULL,
  request_type TEXT NOT NULL CHECK (request_type IN ('cancel_order','edit_address','transfer_seat')),
  status       TEXT NOT NULL DEFAULT 'pending',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
)`
      )
      .run();
    await db
      .prepare(
        `INSERT OR IGNORE INTO order_change_requests_v22
           (id, session_id, email_hash, request_type, status, created_at, updated_at)
         SELECT id, session_id, email_hash, request_type, status, created_at, updated_at
           FROM order_change_requests`
      )
      .run();
    await db.prepare("DROP TABLE order_change_requests").run();
    await db.prepare("ALTER TABLE order_change_requests_v22 RENAME TO order_change_requests").run();
  }

  for (const statement of SCHEMA_STATEMENTS.slice(1)) {
    await db.prepare(statement).run();
  }
  for (const statement of SCHEMA_ALTERS) {
    try {
      await db.prepare(statement).run();
    } catch (err) {
      if (!isDuplicateColumn(err)) throw err;
    }
  }
  await db
    .prepare(
      `INSERT INTO schema_version (id, version, applied_at) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET version = excluded.version, applied_at = excluded.applied_at`
    )
    .bind(SCHEMA_VERSION, now)
    .run();
  return { applied: true, version: SCHEMA_VERSION };
}

/**
 * The call sites' entry point: cheap after the first request on an isolate.
 * Put it at the top of any handler that touches D1.
 *
 * @param {object} db D1 binding
 * @returns {Promise<{applied: boolean, version: number}>}
 */
export function ensureSchema(db) {
  if (!pending) {
    pending = applyMigrations(db).catch((err) => {
      pending = null; // let the next request try again
      throw err;
    });
  }
  return pending;
}

/** Test seam: forgets the isolate memo. */
export function resetSchemaMemo() {
  pending = null;
}
