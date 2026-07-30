-- v11: Sync V2 anticipation-engine metadata + P4A watcher stamp into Postgres.
-- These columns exist in SQLite (via _ensureCol) but weren't in the
-- archive schema, so the /history view (backed by Postgres) couldn't show
-- engine_version / entry_context / thesis-invalidation / oi-flip data.
-- Audit finding 2026-07-30.

ALTER TABLE ideas ADD COLUMN IF NOT EXISTS engine_version           TEXT;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS watchlist_signal_id      INTEGER;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS entry_context            JSONB;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS thesis_invalidated_at    TIMESTAMPTZ;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS thesis_invalidated_reason TEXT;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS oi_flip_notified_at      TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_ideas_engine_version
  ON ideas (engine_version)
  WHERE engine_version IS NOT NULL;

INSERT INTO schema_version (version, note)
VALUES (11, 'Audit 2026-07-30 — engine_version, entry_context, thesis-invalidation, oi-flip columns')
ON CONFLICT (version) DO NOTHING;
