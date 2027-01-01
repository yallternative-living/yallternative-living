-- Upgrade migration: v28 -> v29
-- Additive composite indexes matching workers/schema.sql (safe and idempotent).
CREATE INDEX IF NOT EXISTS order_signals_email_hash_placed ON order_signals (email_hash, placed_at DESC);
CREATE INDEX IF NOT EXISTS email_queue_kind_email_created ON email_queue (kind, email, created_at);
