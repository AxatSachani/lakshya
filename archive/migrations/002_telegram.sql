-- v2: telegram send tracking on ideas

ALTER TABLE ideas ADD COLUMN IF NOT EXISTS telegram_sent_at    TIMESTAMPTZ;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS telegram_message_id BIGINT;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS telegram_send_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_ideas_tg_sent ON ideas (telegram_sent_at);

INSERT INTO schema_version (version, note)
VALUES (2, 'telegram send tracking on ideas')
ON CONFLICT (version) DO NOTHING;
