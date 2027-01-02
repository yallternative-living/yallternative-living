-- Upgrade migration: v35 -> v36
-- Index gift_card_deliveries by normalized recipient_email for recipient lookup in orders.html.
CREATE INDEX IF NOT EXISTS gift_card_deliveries_recipient ON gift_card_deliveries (LOWER(recipient_email), status, sent_at);
