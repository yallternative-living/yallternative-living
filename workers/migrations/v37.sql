-- Upgrade migration: v36 -> v37
-- Widen order_claims.resolution CHECK to allow store_credit and record credit_cents and credit_issued_at.
CREATE TABLE IF NOT EXISTS order_claims_v37 (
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
INSERT OR IGNORE INTO order_claims_v37 (id, session_id, email_hash, claim_type, resolution, items_json, notes, photo_count, status, resolution_note, is_gift_recipient, credit_cents, credit_issued_at, created_at, updated_at)
  SELECT id, session_id, email_hash, claim_type, resolution, items_json, notes, photo_count, status, resolution_note, is_gift_recipient, NULL, NULL, created_at, updated_at FROM order_claims;
DROP TABLE order_claims;
ALTER TABLE order_claims_v37 RENAME TO order_claims;
CREATE INDEX IF NOT EXISTS order_claims_session ON order_claims (session_id, created_at);
CREATE INDEX IF NOT EXISTS order_claims_email_hash ON order_claims (email_hash, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS order_claims_active_unique ON order_claims (session_id, claim_type) WHERE status NOT IN ('resolved', 'closed', 'rejected');
