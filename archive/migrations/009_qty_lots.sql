-- v9: qty_lots — how many lots the user actually took for each idea.
-- Multiplies with the leg's lot_size (from Angel instruments) to compute
-- invested + mark-to-market P&L for the Positions view.
--
-- Default 1 so every existing "followed" idea instantly becomes a 1-lot
-- notional position. The user can bump it to their actual size from the
-- Positions UI.

ALTER TABLE ideas ADD COLUMN IF NOT EXISTS qty_lots INTEGER NOT NULL DEFAULT 1;

INSERT INTO schema_version (version, note)
VALUES (9, 'v9: qty_lots per idea for notional Positions view')
ON CONFLICT (version) DO NOTHING;
