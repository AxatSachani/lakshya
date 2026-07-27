-- v6: V3 enhancements
--   - partial_book_notified_at: idempotent flag for the +20% MFE notification
--   - exit_reason: tag attached when user closes via inline toast button
--     ('trail_break', 'time_stop', 'partial_book', 'manual')

ALTER TABLE ideas ADD COLUMN IF NOT EXISTS partial_book_notified_at TIMESTAMPTZ;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS exit_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_ideas_exit_reason ON ideas (exit_reason) WHERE exit_reason IS NOT NULL;

INSERT INTO schema_version (version, note)
VALUES (6, 'V3: partial-book notification flag + exit_reason tag')
ON CONFLICT (version) DO NOTHING;
