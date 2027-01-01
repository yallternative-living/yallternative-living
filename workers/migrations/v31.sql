-- Upgrade migration: v30 -> v31
-- Additive columns on order_claims for staff resolution notes and gift-recipient claim suppression matching workers/schema.sql.
ALTER TABLE order_claims ADD COLUMN resolution_note TEXT NOT NULL DEFAULT '';
ALTER TABLE order_claims ADD COLUMN is_gift_recipient INTEGER NOT NULL DEFAULT 0;
