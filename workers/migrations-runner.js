/**
 * @fileoverview Deploy-time and test-only D1 schema migration runner.
 *
 * Intentionally lives outside the `workers/checkout.js` runtime import graph so
 * the production Worker bundle ships only the lightweight `schema_version`
 * read-only guard in `workers/state/migrations.js` (no CREATE/ALTER DDL or
 * historical table rebuilds).
 *
 * Used by:
 *   - D1 unit test suites (`scripts/lib/worker-test-env.js`, `scripts/worker-*.test.js`)
 *     to seed fresh in-memory SQLite mocks and verify historical upgrade paths.
 *   - Parity gates (`scripts/worker-state.test.js`, `scripts/qa-check.js`,
 *     `scripts/lib/doc-parity.js`) to ensure `SCHEMA_STATEMENTS` stays
 *     byte-for-byte in sync with `workers/schema.sql`.
 */

import { SCHEMA_VERSION, isNoSuchTable, resetSchemaMemo } from "./state/migrations.js";

export { SCHEMA_VERSION, isNoSuchTable, resetSchemaMemo };

/** Verbatim from workers/schema.sql. Keep the two in sync -- worker-state.test.js compares every statement. */
export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL, applied_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS webhook_events (event_id TEXT PRIMARY KEY, type TEXT, status TEXT NOT NULL, claimed_at INTEGER NOT NULL, completed_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS webhook_events_claimed_at ON webhook_events (claimed_at)`,
  `CREATE TABLE IF NOT EXISTS loyalty_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, points INTEGER NOT NULL, order_id TEXT UNIQUE, reason TEXT, ref_id TEXT, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS loyalty_ledger_email ON loyalty_ledger (email, id)`,
  `CREATE INDEX IF NOT EXISTS loyalty_ledger_ref ON loyalty_ledger (ref_id)`,
  `CREATE TABLE IF NOT EXISTS burned_tokens (token_id TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, burned_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS burned_tokens_expires_at ON burned_tokens (expires_at)`,
  // --- schema version 2: the retention layer --------------------------------
  `CREATE TABLE IF NOT EXISTS order_signals (order_id TEXT PRIMARY KEY, email TEXT NOT NULL, email_hash TEXT NOT NULL, product_ids TEXT, categories TEXT, placed_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS order_signals_email ON order_signals (email, placed_at)`,
  `CREATE INDEX IF NOT EXISTS order_signals_email_hash_placed ON order_signals (email_hash, placed_at DESC)`,
  `CREATE TABLE IF NOT EXISTS email_queue (id TEXT PRIMARY KEY, kind TEXT NOT NULL, email TEXT NOT NULL, payload TEXT, send_after INTEGER NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, sent_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS email_queue_due ON email_queue (status, send_after)`,
  `CREATE INDEX IF NOT EXISTS email_queue_kind_email_created ON email_queue (kind, email, created_at)`,
  `CREATE TABLE IF NOT EXISTS email_suppression (email TEXT PRIMARY KEY, reason TEXT, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS email_contacts (unsub_id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS birthday_club (email TEXT PRIMARY KEY, month_day TEXT NOT NULL CHECK (length(month_day) = 5), consent_at INTEGER NOT NULL, source TEXT)`,
  `CREATE INDEX IF NOT EXISTS birthday_club_month_day ON birthday_club (month_day)`,
  `CREATE TABLE IF NOT EXISTS welcome_codes (email TEXT PRIMARY KEY, code TEXT NOT NULL, promo_id TEXT, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
  // --- schema version 3: MoCRA adverse-event reports -------------------------
  // Written by workers/routes/safety-report.js, the endpoint behind the /safety
  // URL printed on the packaging. `serious` is computed server-side from
  // `outcomes`; `ip_hash` is a salted digest, never an address. KEPT FOR AT
  // LEAST THREE YEARS (MoCRA's small-business period; six if this shop's
  // three-year average sales ever cross $1M) -- no sweeper touches this table,
  // and none may be added.
  `CREATE TABLE IF NOT EXISTS adverse_events (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, product_id TEXT, lot TEXT, channel TEXT, first_use_date TEXT, reaction_date TEXT, body_area TEXT, description TEXT NOT NULL, outcomes TEXT NOT NULL, stopped_use TEXT, reporter_name TEXT, reporter_email TEXT NOT NULL, reporter_phone TEXT, age_range TEXT, sex TEXT, contact_consent INTEGER NOT NULL DEFAULT 0, serious INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, ip_hash TEXT)`,
  `CREATE INDEX IF NOT EXISTS adverse_events_triage ON adverse_events (serious, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS adverse_events_created_at ON adverse_events (created_at)`,
  // v4 / v11: automation tables (see workers/schema.sql for the rationale)
  `CREATE TABLE IF NOT EXISTS restock_signups (id TEXT PRIMARY KEY, product_id TEXT NOT NULL, variant TEXT NOT NULL DEFAULT '', email TEXT NOT NULL, created_at INTEGER NOT NULL, notified_at INTEGER, UNIQUE (product_id, variant, email))`,
  `CREATE INDEX IF NOT EXISTS restock_signups_pending ON restock_signups (product_id, variant, notified_at)`,
  `CREATE INDEX IF NOT EXISTS restock_signups_email ON restock_signups (email, notified_at)`,
  `CREATE TABLE IF NOT EXISTS market_alert_subscribers (email TEXT PRIMARY KEY, created_at INTEGER NOT NULL, consent_text TEXT NOT NULL, last_event_id TEXT, last_sent_at INTEGER)`,
  `CREATE TABLE IF NOT EXISTS job_state (job TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
  // v5: the analytics send claim (see workers/schema.sql for the rationale)
  `CREATE TABLE IF NOT EXISTS analytics_sends (send_key TEXT PRIMARY KEY, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS analytics_sends_created_at ON analytics_sends (created_at)`,
  // v6: the transactional order-email record (see workers/schema.sql for the
  // rationale -- in particular why it is not analytics_sends)
  `CREATE TABLE IF NOT EXISTS order_emails (send_key TEXT PRIMARY KEY, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS order_emails_created_at ON order_emails (created_at)`,
  // v7: the inventory ledger (see workers/schema.sql and workers/state/inventory.js
  // for the state machine and the seed / owner-correction rule)
  `CREATE TABLE IF NOT EXISTS inventory (product_id TEXT PRIMARY KEY, on_hand INTEGER NOT NULL CHECK (on_hand >= 0), reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0 AND reserved <= on_hand), seed_stock INTEGER NOT NULL, seed_at INTEGER NOT NULL DEFAULT 0, synced_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS inventory_holds (session_id TEXT NOT NULL, product_id TEXT NOT NULL, qty INTEGER NOT NULL CHECK (qty > 0), state TEXT NOT NULL CHECK (state IN ('active','committed','released','restocked')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (session_id, product_id))`,
  `CREATE INDEX IF NOT EXISTS inventory_holds_state ON inventory_holds (state, created_at)`,
  // v9 / v28 / v34: the order history (see workers/schema.sql and workers/state/orders.js
  // for why the address is stored only as a hash, and why nothing sweeps it)
  `CREATE TABLE IF NOT EXISTS orders (session_id TEXT PRIMARY KEY, email_hash TEXT NOT NULL, payment_intent TEXT, created INTEGER NOT NULL, amount_total INTEGER NOT NULL, amount_subtotal INTEGER, amount_discount INTEGER, discount_code TEXT, gift_card_applied INTEGER, amount_shipping INTEGER, amount_tax INTEGER, currency TEXT NOT NULL, status TEXT NOT NULL, line_items_json TEXT NOT NULL, tracking_url TEXT, shipped_at TEXT, delivery TEXT, pickup_market TEXT, is_gift_order INTEGER NOT NULL DEFAULT 0, hide_prices INTEGER NOT NULL DEFAULT 0, order_note TEXT, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS orders_email_hash ON orders (email_hash, created)`,
  `CREATE INDEX IF NOT EXISTS orders_payment_intent ON orders (payment_intent)`,
  // v10: the register (see workers/schema.sql and workers/state/square-sync.js
  // for why a sale is keyed on the Square ORDER, not the payment or the event)
  `CREATE TABLE IF NOT EXISTS square_sales (order_id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('pending','applied','restocked')), lines_json TEXT NOT NULL, location_id TEXT, sold_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS square_sales_sold_at ON square_sales (sold_at)`,
  `CREATE TABLE IF NOT EXISTS square_catalog (variation_id TEXT PRIMARY KEY, sku TEXT, item_name TEXT, variation_name TEXT, product_id TEXT, resolved_at INTEGER NOT NULL, last_pushed_count INTEGER, last_pushed_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS square_catalog_product ON square_catalog (product_id)`,
  // v12 / v29 / v35 / v37: self-serve order claims (see workers/schema.sql and workers/state/claims.js)
  `CREATE TABLE IF NOT EXISTS order_claims (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, email_hash TEXT NOT NULL, claim_type TEXT NOT NULL CHECK (claim_type IN ('damaged','wrong_item','missing_item','lost_in_transit','exchange')), resolution TEXT NOT NULL CHECK (resolution IN ('replacement','refund','exchange','store_credit')), items_json TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', photo_count INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'submitted', resolution_note TEXT NOT NULL DEFAULT '', is_gift_recipient INTEGER NOT NULL DEFAULT 0, credit_cents INTEGER, credit_issued_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS order_claims_session ON order_claims (session_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS order_claims_email_hash ON order_claims (email_hash, created_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS order_claims_active_unique ON order_claims (session_id, claim_type) WHERE status NOT IN ('resolved', 'closed', 'rejected')`,
  // v13 / v28: D1 redemption tracking for promo codes folded into combined
  // ephemeral Stripe coupons alongside gift cards or stacked loyalty rewards.
  `CREATE TABLE IF NOT EXISTS promo_redemptions (session_id TEXT NOT NULL, promo_id TEXT NOT NULL, coupon_id TEXT, code TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('active','committed','released')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (session_id, promo_id))`,
  `CREATE INDEX IF NOT EXISTS promo_redemptions_promo ON promo_redemptions (promo_id, state)`,
  `CREATE INDEX IF NOT EXISTS promo_redemptions_coupon ON promo_redemptions (coupon_id, state)`,
  // v14 / v21 / v33 / v34: pre-fulfillment cancel, address edit, seat transfer & pickup change requests (see workers/schema.sql)
  `CREATE TABLE IF NOT EXISTS order_change_requests (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, email_hash TEXT NOT NULL, request_type TEXT NOT NULL CHECK (request_type IN ('cancel_order','edit_address','transfer_seat','reschedule_pickup','convert_to_shipping')), status TEXT NOT NULL DEFAULT 'pending', resolution_note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS order_change_requests_session ON order_change_requests (session_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS order_change_requests_email_hash ON order_change_requests (email_hash, created_at)`,
  `CREATE INDEX IF NOT EXISTS order_change_requests_status ON order_change_requests (status, created_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS order_change_requests_active_unique ON order_change_requests (session_id) WHERE status NOT IN ('resolved', 'closed', 'rejected', 'completed')`,
  // v16: per-topic email preferences (see workers/schema.sql and workers/state/retention.js)
  `CREATE TABLE IF NOT EXISTS email_topic_preferences (email TEXT NOT NULL, topic TEXT NOT NULL CHECK (topic IN ('lifecycle','restock','market','birthday')), subscribed INTEGER NOT NULL CHECK (subscribed IN (0, 1)), updated_at INTEGER NOT NULL, PRIMARY KEY (email, topic))`,
  // v17 / v32 / v36: scheduled gift card delivery queue & self-serve resend tracking (see workers/schema.sql)
  `CREATE TABLE IF NOT EXISTS gift_card_deliveries (session_id TEXT NOT NULL, unit_key TEXT NOT NULL, buyer_email_hash TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), recipient_email TEXT NOT NULL, sender_name TEXT NOT NULL DEFAULT '', personal_message TEXT NOT NULL DEFAULT '', theme TEXT NOT NULL DEFAULT 'classic', deliver_on TEXT, deliver_at INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('scheduled','sent','failed','cancelled')), attempts INTEGER NOT NULL DEFAULT 0, sent_at INTEGER, sending_at INTEGER, edit_version INTEGER NOT NULL DEFAULT 0, resend_count INTEGER NOT NULL DEFAULT 0, last_resent_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (session_id, unit_key))`,
  `CREATE INDEX IF NOT EXISTS gift_card_deliveries_due ON gift_card_deliveries (status, deliver_at)`,
  `CREATE INDEX IF NOT EXISTS gift_card_deliveries_buyer ON gift_card_deliveries (buyer_email_hash, session_id)`,
  `CREATE INDEX IF NOT EXISTS gift_card_deliveries_recipient ON gift_card_deliveries (LOWER(recipient_email), status, sent_at)`,
  // v19: Give-$5/Get-$5 referral program (see workers/schema.sql and workers/state/referrals.js)
  `CREATE TABLE IF NOT EXISTS referral_codes (canonical_email TEXT PRIMARY KEY, email TEXT NOT NULL, email_hash TEXT NOT NULL, code TEXT NOT NULL UNIQUE, promo_id TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS referral_codes_email_hash ON referral_codes (email_hash)`,
  `CREATE TABLE IF NOT EXISTS referral_attributions (referred_session_id TEXT PRIMARY KEY, referrer_canonical TEXT NOT NULL, referrer_email_hash TEXT NOT NULL, referred_canonical_hash TEXT NOT NULL, friend_code TEXT NOT NULL, friend_promo_id TEXT NOT NULL, reward_promo_id TEXT, reward_code TEXT, reward_email_id TEXT, reward_expires_at INTEGER, status TEXT NOT NULL CHECK (status IN ('rewarded','redeemed','suppressed','revoked','revoked_redeemed')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS referral_attributions_referrer ON referral_attributions (referrer_canonical, status)`,
  `CREATE INDEX IF NOT EXISTS referral_attributions_referrer_hash ON referral_attributions (referrer_email_hash, status)`,
  `CREATE INDEX IF NOT EXISTS referral_attributions_referred_hash ON referral_attributions (referred_canonical_hash, status)`,
  `CREATE INDEX IF NOT EXISTS referral_attributions_reward_promo ON referral_attributions (reward_promo_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS referral_attributions_one_buyer ON referral_attributions (referred_canonical_hash) WHERE status != 'revoked'`,
  // v20: self-serve Alt-Points reward vault (see workers/schema.sql and workers/state/loyalty.js)
  `CREATE TABLE IF NOT EXISTS loyalty_rewards (id TEXT PRIMARY KEY, email TEXT NOT NULL, code TEXT NOT NULL, promo_id TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), points_spent INTEGER NOT NULL CHECK (points_spent > 0), order_id TEXT, status TEXT NOT NULL CHECK (status IN ('active','redeemed','revoked')), expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS loyalty_rewards_email ON loyalty_rewards (email, status, expires_at)`,
  `CREATE INDEX IF NOT EXISTS loyalty_rewards_promo ON loyalty_rewards (promo_id)`,
  // v24: short-lived 6-digit inline sign-in codes (workers/routes/orders.js)
  `CREATE TABLE IF NOT EXISTS order_auth_codes (email_hash TEXT PRIMARY KEY, code_hash TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS order_auth_codes_expires_at ON order_auth_codes (expires_at)`,
  // v27: anonymized review helpfulness votes (workers/routes/review-helpfulness.js)
  `CREATE TABLE IF NOT EXISTS review_votes (review_id TEXT NOT NULL, product_id TEXT NOT NULL DEFAULT '', voter_hash TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (review_id, voter_hash))`,
  `CREATE INDEX IF NOT EXISTS review_votes_product ON review_votes (product_id, review_id)`,
  // v27: per-seat workshop attendee roster and allergy notes (workers/state/workshop-attendees.js)
  `CREATE TABLE IF NOT EXISTS workshop_attendees (session_id TEXT NOT NULL, workshop_id TEXT NOT NULL, seat_index INTEGER NOT NULL CHECK (seat_index >= 0), use_buyer INTEGER NOT NULL DEFAULT 0 CHECK (use_buyer IN (0, 1)), attendee_name TEXT NOT NULL DEFAULT '', attendee_email TEXT NOT NULL DEFAULT '', allergy_notes TEXT NOT NULL DEFAULT '', workshop_date TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK (status IN ('pending','confirmed','released','cancelled')), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (session_id, workshop_id, seat_index))`,
  `CREATE INDEX IF NOT EXISTS workshop_attendees_status ON workshop_attendees (status, updated_at)`,
  `CREATE INDEX IF NOT EXISTS workshop_attendees_purge ON workshop_attendees (workshop_date, status)`,
  // v30: moderated product Q&A and Stripe Subscribe-and-Save records
  `CREATE TABLE IF NOT EXISTS product_questions (id TEXT PRIMARY KEY, product_id TEXT NOT NULL, asker_name TEXT NOT NULL, asker_email TEXT NOT NULL DEFAULT '', question TEXT NOT NULL, answer TEXT NOT NULL DEFAULT '', status TEXT NOT NULL CHECK (status IN ('pending','published','rejected')), answered_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS product_questions_pub ON product_questions (product_id, status, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS product_questions_status ON product_questions (status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS subscriptions (subscription_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, email_hash TEXT NOT NULL, status TEXT NOT NULL, product_id TEXT NOT NULL DEFAULT '', product_name TEXT NOT NULL DEFAULT '', variant_label TEXT NOT NULL DEFAULT '', quantity INTEGER NOT NULL DEFAULT 1, interval_key TEXT NOT NULL DEFAULT 'every-30-days', unit_amount_cents INTEGER NOT NULL DEFAULT 0, current_period_end INTEGER, cancel_at_period_end INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS subscriptions_email ON subscriptions (email_hash, updated_at DESC)`,
  `CREATE INDEX IF NOT EXISTS subscriptions_customer ON subscriptions (customer_id)`
];

/**
 * Additive columns for existing databases where `CREATE TABLE IF NOT EXISTS`
 * cannot add new columns. SQLite has no `ADD COLUMN IF NOT EXISTS`, so a
 * "duplicate column" refusal on a fresh database is the expected no-op.
 */
export const SCHEMA_ALTERS = [
  `ALTER TABLE inventory ADD COLUMN seed_at INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE inventory ADD COLUMN synced_at INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN shipped_at TEXT`,
  `ALTER TABLE orders ADD COLUMN delivery TEXT`,
  `ALTER TABLE orders ADD COLUMN pickup_market TEXT`,
  `ALTER TABLE orders ADD COLUMN is_gift_order INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN hide_prices INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN amount_subtotal INTEGER`,
  `ALTER TABLE orders ADD COLUMN amount_discount INTEGER`,
  `ALTER TABLE orders ADD COLUMN discount_code TEXT`,
  `ALTER TABLE orders ADD COLUMN gift_card_applied INTEGER`,
  `ALTER TABLE orders ADD COLUMN amount_shipping INTEGER`,
  `ALTER TABLE orders ADD COLUMN amount_tax INTEGER`,
  `ALTER TABLE orders ADD COLUMN order_note TEXT`,
  `ALTER TABLE gift_card_deliveries ADD COLUMN sending_at INTEGER`,
  `ALTER TABLE gift_card_deliveries ADD COLUMN edit_version INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE order_claims ADD COLUMN resolution_note TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE order_claims ADD COLUMN is_gift_recipient INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE order_claims ADD COLUMN credit_cents INTEGER`,
  `ALTER TABLE order_claims ADD COLUMN credit_issued_at INTEGER`,
  `ALTER TABLE gift_card_deliveries ADD COLUMN theme TEXT NOT NULL DEFAULT 'classic'`,
  `ALTER TABLE order_change_requests ADD COLUMN resolution_note TEXT NOT NULL DEFAULT ''`
];

function isDuplicateColumn(err) {
  return /duplicate column/i.test(String((err && err.message) || err));
}

/**
 * Applies the schema if this database has not reached SCHEMA_VERSION yet.
 * Always safe to call; runs every statement at most once per version.
 *
 * @param {object} db D1 binding
 * @param {number} [now]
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

  const tableSql = async (name) => {
    const t = await db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
      .bind(name)
      .first();
    return t && typeof t.sql === "string" ? t.sql : "";
  };

  const rebuildTable = async (table, suffix, cols, selectCols = cols) => {
    const prefix = new RegExp(`^CREATE TABLE IF NOT EXISTS ${table}(?=[\\s(])`);
    const createSql = SCHEMA_STATEMENTS.find((s) => prefix.test(s));
    if (!createSql) {
      throw new Error(`Missing CREATE TABLE statement for ${table}`);
    }
    const tmp = `${table}_${suffix}`;
    await db.prepare(createSql.replace(prefix, `CREATE TABLE IF NOT EXISTS ${tmp}`)).run();
    await db
      .prepare(`INSERT OR IGNORE INTO ${tmp} (${cols}) SELECT ${selectCols} FROM ${table}`)
      .run();
    await db.prepare(`DROP TABLE ${table}`).run();
    await db.prepare(`ALTER TABLE ${tmp} RENAME TO ${table}`).run();
  };

  // v11 upgrade: SQLite cannot drop UNIQUE(product_id, email) with ALTER TABLE,
  // so rebuild any pre-v11 restock_signups table before SCHEMA_STATEMENTS runs.
  const restockCols = await db.prepare("PRAGMA table_info(restock_signups)").all();
  const colList = (restockCols && restockCols.results) || [];
  if (colList.length > 0 && !colList.some((c) => c && c.name === "variant")) {
    await rebuildTable(
      "restock_signups",
      "v11",
      "id, product_id, variant, email, created_at, notified_at",
      "id, product_id, '', email, created_at, notified_at"
    );
  }

  // v18 upgrade: SQLite cannot alter a CHECK constraint in place, so rebuild
  // any pre-v18 gift_card_deliveries table lacking the 'cancelled' status.
  const gcSql = await tableSql("gift_card_deliveries");
  if (gcSql && !gcSql.includes("'cancelled'")) {
    await rebuildTable(
      "gift_card_deliveries",
      "v18",
      "session_id, unit_key, buyer_email_hash, amount_cents, recipient_email, sender_name, personal_message, deliver_on, deliver_at, status, attempts, sent_at, resend_count, last_resent_at, created_at, updated_at"
    );
  }

  // v21 upgrade: SQLite cannot alter a CHECK constraint in place, so rebuild
  // any pre-v21 referral_attributions table lacking 'redeemed' or reward_expires_at.
  const refSql = await tableSql("referral_attributions");
  if (refSql && (!refSql.includes("'redeemed'") || !refSql.includes("reward_expires_at"))) {
    const refCols = await db.prepare("PRAGMA table_info(referral_attributions)").all();
    const hasExpiresCol = ((refCols && refCols.results) || []).some(
      (c) => c && c.name === "reward_expires_at"
    );
    const refColList =
      "referred_session_id, referrer_canonical, referrer_email_hash, referred_canonical_hash, friend_code, friend_promo_id, reward_promo_id, reward_code, reward_email_id, reward_expires_at, status, created_at, updated_at";
    const refSelectList = hasExpiresCol
      ? refColList
      : refColList.replace("reward_expires_at", "NULL");
    await rebuildTable("referral_attributions", "v21", refColList, refSelectList);
  }

  // v22 / v34 upgrade: SQLite cannot alter a CHECK constraint in place, so rebuild
  // any pre-v34 order_change_requests table lacking 'transfer_seat' or pickup types.
  const crSql = await tableSql("order_change_requests");
  if (
    crSql &&
    (!crSql.includes("'transfer_seat'") ||
      !crSql.includes("'reschedule_pickup'") ||
      !crSql.includes("'convert_to_shipping'"))
  ) {
    const crCols = await db.prepare("PRAGMA table_info(order_change_requests)").all();
    const hasResNote = ((crCols && crCols.results) || []).some(
      (c) => c && c.name === "resolution_note"
    );
    const crColList =
      "id, session_id, email_hash, request_type, status, resolution_note, created_at, updated_at";
    const crSelectList = hasResNote ? crColList : crColList.replace("resolution_note", "''");
    await rebuildTable("order_change_requests", "v34", crColList, crSelectList);
  }

  // v26 upgrade: close any pre-existing duplicate active rows (keeping the
  // newest row per active key) before creating the partial unique indexes so
  // historical race duplicates in production D1 cannot fail migration.
  const ocSql = await tableSql("order_claims");
  if (ocSql) {
    // v35 / v37 upgrade: SQLite cannot alter a CHECK constraint in place, so rebuild
    // any pre-v37 order_claims table lacking 'missing_item', 'lost_in_transit',
    // 'store_credit', credit_cents, or credit_issued_at.
    if (
      !ocSql.includes("'missing_item'") ||
      !ocSql.includes("'lost_in_transit'") ||
      !ocSql.includes("'store_credit'") ||
      !ocSql.includes("credit_cents") ||
      !ocSql.includes("credit_issued_at")
    ) {
      const ocCols = await db.prepare("PRAGMA table_info(order_claims)").all();
      const ocNames = new Set(((ocCols && ocCols.results) || []).map((c) => c && c.name));
      const ocColList =
        "id, session_id, email_hash, claim_type, resolution, items_json, notes, photo_count, status, resolution_note, is_gift_recipient, credit_cents, credit_issued_at, created_at, updated_at";
      const ocSelectList = [
        "id",
        "session_id",
        "email_hash",
        "claim_type",
        "resolution",
        "items_json",
        "notes",
        "photo_count",
        "status",
        ocNames.has("resolution_note") ? "resolution_note" : "''",
        ocNames.has("is_gift_recipient") ? "is_gift_recipient" : "0",
        ocNames.has("credit_cents") ? "credit_cents" : "NULL",
        ocNames.has("credit_issued_at") ? "credit_issued_at" : "NULL",
        "created_at",
        "updated_at"
      ].join(", ");
      await rebuildTable("order_claims", "v37", ocColList, ocSelectList);
    }
    await db
      .prepare(
        `UPDATE order_claims
            SET status = 'closed', updated_at = ?
          WHERE status NOT IN ('resolved', 'closed', 'rejected')
            AND EXISTS (
              SELECT 1 FROM order_claims newer
               WHERE newer.session_id = order_claims.session_id
                 AND newer.claim_type = order_claims.claim_type
                 AND newer.status NOT IN ('resolved', 'closed', 'rejected')
                 AND (newer.created_at > order_claims.created_at
                      OR (newer.created_at = order_claims.created_at AND newer.id > order_claims.id))
            )`
      )
      .bind(now)
      .run();
  }
  if (crSql) {
    await db
      .prepare(
        `UPDATE order_change_requests
            SET status = 'closed', updated_at = ?
          WHERE status NOT IN ('resolved', 'closed', 'rejected', 'completed')
            AND EXISTS (
              SELECT 1 FROM order_change_requests newer
               WHERE newer.session_id = order_change_requests.session_id
                 AND newer.status NOT IN ('resolved', 'closed', 'rejected', 'completed')
                 AND (newer.created_at > order_change_requests.created_at
                      OR (newer.created_at = order_change_requests.created_at AND newer.id > order_change_requests.id))
            )`
      )
      .bind(now)
      .run();
  }

  // v28 upgrade: widen promo_redemptions primary key to (session_id, promo_id)
  // so multiple stacked promo/loyalty reward codes can be held per checkout.
  const prSql = await tableSql("promo_redemptions");
  if (prSql && !prSql.includes("PRIMARY KEY (session_id, promo_id)")) {
    await rebuildTable(
      "promo_redemptions",
      "v28",
      "session_id, promo_id, coupon_id, code, state, created_at, updated_at"
    );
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
