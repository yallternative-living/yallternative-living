-- Upgrade migration: v32 -> v33
-- Additive resolution_note column on order_change_requests matching workers/schema.sql.
ALTER TABLE order_change_requests ADD COLUMN resolution_note TEXT NOT NULL DEFAULT '';
