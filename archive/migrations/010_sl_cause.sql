-- v10: P3.Future.2 — SL cause-of-death category on ideas.
-- Set by the auto-labeler whenever the terminal outcome is hit_sl. Values:
--   noise_stop                — SL too tight (MFE<3%, MAE hit within 5 bars)
--   thesis_invalidated_pre_sl — entry FVG/OB flipped to dead before terminal SL
--   session_edge              — emit was in opening 30m or pre-close 45m
--   mp_snap                   — MP was headwind at emit; magnet pulled to SL
--   follow_through_failed     — direction right, momentum died (default)

ALTER TABLE ideas ADD COLUMN IF NOT EXISTS auto_label_sl_cause TEXT;

-- Partial index — only 'hit_sl' rows have non-null values so this stays small.
CREATE INDEX IF NOT EXISTS idx_ideas_sl_cause
  ON ideas (auto_label_sl_cause)
  WHERE auto_label_sl_cause IS NOT NULL;

INSERT INTO schema_version (version, note)
VALUES (10, 'P3.Future.2 — SL cause-of-death category (auto_label_sl_cause)')
ON CONFLICT (version) DO NOTHING;
