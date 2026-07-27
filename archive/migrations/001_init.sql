-- trading-flow archive schema v1
-- Mirrors ui/src/db.js ideas table; adds JSONB for nested fields + followed_at.

CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  note TEXT
);

CREATE TABLE IF NOT EXISTS ideas (
  id INTEGER PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL,
  ist_time TEXT NOT NULL,
  symbol TEXT NOT NULL,
  trade_type TEXT NOT NULL,
  direction TEXT,
  spot NUMERIC(12,2),
  confidence TEXT,
  stop NUMERIC(12,2),
  target_1 NUMERIC(12,2),
  target_2 NUMERIC(12,2),
  risk_points NUMERIC(12,2),
  strike INTEGER,
  leg_symbol TEXT,
  premium_at_emit NUMERIC(10,2),
  delta NUMERIC(6,4),
  theta NUMERIC(10,4),
  iv NUMERIC(6,2),
  oi BIGINT,
  iv_regime TEXT,
  atm_iv NUMERIC(6,2),
  max_pain INTEGER,
  max_pain_bias TEXT,
  pcr NUMERIC(6,2),
  reasoning JSONB,
  enrichment JSONB,
  warnings JSONB,
  invalidation TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  followed_at TIMESTAMPTZ,
  hit_t1_at TIMESTAMPTZ,
  hit_t2_at TIMESTAMPTZ,
  hit_stop_at TIMESTAMPTZ,
  dismissed_at TIMESTAMPTZ,
  notes TEXT,
  archived_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ideas_created   ON ideas (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ideas_status    ON ideas (status);
CREATE INDEX IF NOT EXISTS idx_ideas_symbol    ON ideas (symbol);
CREATE INDEX IF NOT EXISTS idx_ideas_t1_date   ON ideas (hit_t1_at);
CREATE INDEX IF NOT EXISTS idx_ideas_t2_date   ON ideas (hit_t2_at);
CREATE INDEX IF NOT EXISTS idx_ideas_stop_date ON ideas (hit_stop_at);
CREATE INDEX IF NOT EXISTS idx_ideas_followed  ON ideas (followed_at);

CREATE TABLE IF NOT EXISTS sync_log (
  id BIGSERIAL PRIMARY KEY,
  run_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  trigger TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  ideas_inserted INTEGER NOT NULL DEFAULT 0,
  ideas_updated INTEGER NOT NULL DEFAULT 0,
  ideas_unchanged INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_log_run_at ON sync_log (run_at DESC);

INSERT INTO schema_version (version, note)
VALUES (1, 'initial schema: ideas + sync_log')
ON CONFLICT (version) DO NOTHING;
