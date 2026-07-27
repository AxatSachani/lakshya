-- v8: capture the FIRST successful Telegram send's message_id + chat_id per
-- idea so subsequent update alerts (trail_break / time_stop / partial_book /
-- manual outcome) can reply-to that message and thread on Telegram.
--
-- The existing telegram_message_id column stores the LATEST send. The new
-- columns are set once, on the first successful send, and never overwritten.

ALTER TABLE ideas ADD COLUMN IF NOT EXISTS telegram_first_message_id BIGINT;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS telegram_first_chat_id TEXT;

-- Backfill: if any existing idea has a telegram_message_id but no first_*,
-- copy the value into the first_message_id column (chat_id is unknown but
-- Telegram's allow_sending_without_reply handles missing chat_id fine).
UPDATE ideas
   SET telegram_first_message_id = telegram_message_id
 WHERE telegram_first_message_id IS NULL
   AND telegram_message_id IS NOT NULL;

INSERT INTO schema_version (version, note)
VALUES (8, 'v8: first-TG-send tracking so update alerts thread as replies')
ON CONFLICT (version) DO NOTHING;
