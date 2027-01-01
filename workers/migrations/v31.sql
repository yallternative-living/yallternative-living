-- Upgrade migration: v30 -> v31
-- Additive columns on order_claims for staff resolution notes and gift-recipient email suppression.
ALTER TABLE order_claims ADD COLUMN resolution_note TEXT NOT NULL DEFAULT '';
ALTER TABLE order_claims ADD COLUMN is_gift_claim INTEGER NOT NULL DEFAULT 0;
