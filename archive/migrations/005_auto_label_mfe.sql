-- v5: V2 auto-label rich detail — MFE/MAE/near-miss + trace JSONB + trail-stop sim.
-- Builds on v4 columns. All ADDs are IF NOT EXISTS for idempotency.

-- Excursion math (peak + trough during the trade)
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_mfe_price       NUMERIC(10,2);
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_mfe_at          TIMESTAMPTZ;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_mae_price       NUMERIC(10,2);
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_mae_at          TIMESTAMPTZ;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_max_favor_pct   NUMERIC(6,2);
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_max_adverse_pct NUMERIC(6,2);

-- Timing markers (in 1m bars from entry)
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_bars_to_outcome INTEGER;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_bars_to_mfe     INTEGER;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_bars_to_mae     INTEGER;

-- Near-miss flag (true if missed a target by < 2%)
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_near_miss BOOLEAN;

-- Rich detail blob: timeline, distances to non-hit levels, post-T1 behavior, summary
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_trace JSONB;

-- Trail-stop simulation (parallel to actual outcome)
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_trail_status TEXT;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_trail_at     TIMESTAMPTZ;
ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_trail_price  NUMERIC(10,2);

CREATE INDEX IF NOT EXISTS idx_ideas_near_miss     ON ideas (auto_label_near_miss) WHERE auto_label_near_miss = TRUE;
CREATE INDEX IF NOT EXISTS idx_ideas_max_favor_pct ON ideas (auto_label_max_favor_pct);

INSERT INTO schema_version (version, note)
VALUES (5, 'V2 auto-label rich detail — MFE/MAE/near-miss/trace + trail-stop sim')
ON CONFLICT (version) DO NOTHING;
