-- v12: Standalone Risk/Reward calculator storage.
-- Independent of the ideas engine — this table just persists user-entered
-- R:R plans so they're available across devices.

CREATE TABLE IF NOT EXISTS rr_calculations (
  id             SERIAL PRIMARY KEY,
  name           TEXT,
  symbol         TEXT NOT NULL,
  trade_type     TEXT NOT NULL DEFAULT 'CE_buy',
  lot_size       INTEGER NOT NULL,
  lots           INTEGER NOT NULL CHECK (lots > 0),
  entry_price    NUMERIC(12, 2) NOT NULL,
  stop_price     NUMERIC(12, 2) NOT NULL,
  targets        JSONB NOT NULL,
  account_size   NUMERIC(14, 2),
  brokerage_per_lot NUMERIC(8, 2),
  include_costs  BOOLEAN NOT NULL DEFAULT FALSE,
  notes          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rr_calc_updated
  ON rr_calculations (updated_at DESC);

INSERT INTO schema_version (version, note)
VALUES (12, 'Standalone Risk/Reward calculator table (rr_calculations)')
ON CONFLICT (version) DO NOTHING;
