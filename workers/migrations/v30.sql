-- Upgrade migration: v29 -> v30
-- Additive tables and indexes for product_questions and subscriptions matching workers/schema.sql.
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
