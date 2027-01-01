-- Upgrade migration: v31 -> v32
-- Additive occasion theme column on gift_card_deliveries matching workers/schema.sql.
ALTER TABLE gift_card_deliveries ADD COLUMN theme TEXT NOT NULL DEFAULT 'classic';
