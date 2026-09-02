-- v16: Auto-trade partial-exit tracking.
-- Phase 2C introduces exit_style = HALF_T1_HALF_TRAIL_T2 which needs to
-- record the T1-half exit separately from the T2-half exit. Rather than
-- splitting into two rows, we extend the existing row with T1-leg fields;
-- the final exit_price/realized_pnl on close reflects the T2 leg only, and
-- t1_realized_pnl holds the half-book.
--
-- New non-terminal status: 'partial' = T1 filled, remaining half riding
-- with a trailing SL. Terminal statuses unchanged (hit_t1/hit_t2/hit_sl/
-- closed_manual/cancelled/rejected/eod_square_off).

ALTER TABLE auto_trade_orders
  ADD COLUMN IF NOT EXISTS t1_exit_at        TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS t1_exit_price     NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS t1_exit_qty       INTEGER,
  ADD COLUMN IF NOT EXISTS t1_realized_pnl   NUMERIC(14, 2),
  ADD COLUMN IF NOT EXISTS trailed_stop_price NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS peak_ltp          NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS last_monitor_at   TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_ato_partial_open
  ON auto_trade_orders (status)
  WHERE status IN ('filled', 'partial');

INSERT INTO schema_version (version, note)
VALUES (16, 'Auto-trade Phase 2C — partial-exit tracking (t1_exit_*, trailed_stop_price, peak_ltp)')
ON CONFLICT (version) DO NOTHING;
