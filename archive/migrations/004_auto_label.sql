-- v4: V2 auto-outcome labeler + watcher notification stamps.
-- Mirrors the SQLite ideas columns added in ui/src/db.js for V2 features.

ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_status      TEXT;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_entered_at  TIMESTAMPTZ;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_outcome_at  TIMESTAMPTZ;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_run_at      TIMESTAMPTZ;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_entry_price NUMERIC(10,2);
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_exit_price  NUMERIC(10,2);
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_error       TEXT;

ALTER TABLE ideas ADD COLUMN IF NOT EXISTS timestop_notified_at TIMESTAMPTZ;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS trail_notified_at    TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_ideas_auto_label_status ON ideas (auto_label_status);
CREATE INDEX IF NOT EXISTS idx_ideas_auto_label_run_at ON ideas (auto_label_run_at);

INSERT INTO schema_version (version, note)
VALUES (4, 'V2 auto-outcome labeler + watcher notification stamps')
ON CONFLICT (version) DO NOTHING;
