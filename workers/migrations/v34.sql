-- Upgrade migration: v33 -> v34
-- 1. Persist pickup_market on orders for D1-backed order history and 24h pickup reminders.
-- 2. Widen order_change_requests.request_type CHECK to allow reschedule_pickup and convert_to_shipping.
ALTER TABLE orders ADD COLUMN pickup_market TEXT;

CREATE TABLE IF NOT EXISTS order_change_requests_v34 (
  id              TEXT PRIMARY KEY,
  session_id      TEXT NOT NULL,
  email_hash      TEXT NOT NULL,
  request_type    TEXT NOT NULL CHECK (request_type IN ('cancel_order','edit_address','transfer_seat','reschedule_pickup','convert_to_shipping')),
  status          TEXT NOT NULL DEFAULT 'pending',
  resolution_note TEXT NOT NULL DEFAULT '',
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
INSERT OR IGNORE INTO order_change_requests_v34 (id, session_id, email_hash, request_type, status, resolution_note, created_at, updated_at)
  SELECT id, session_id, email_hash, request_type, status, resolution_note, created_at, updated_at FROM order_change_requests;
DROP TABLE order_change_requests;
ALTER TABLE order_change_requests_v34 RENAME TO order_change_requests;
CREATE INDEX IF NOT EXISTS order_change_requests_session ON order_change_requests (session_id, created_at);
CREATE INDEX IF NOT EXISTS order_change_requests_email_hash ON order_change_requests (email_hash, created_at);
CREATE INDEX IF NOT EXISTS order_change_requests_status ON order_change_requests (status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS order_change_requests_active_unique ON order_change_requests (session_id) WHERE status NOT IN ('resolved', 'closed', 'rejected', 'completed');
