-- v13: Auto-trade configuration (Phase 1 — storage only).
-- Singleton row (id=1) holds every user-facing knob for the auto-trading
-- engine. Phase 2 wires the actual order-placement + exit-management loops
-- against this config; Phase 1 is the config UI + storage only.
--
-- Design choices baked into defaults (validated in 2026-08 backtests):
--   · paper_mode=true by default — no accidental live orders on first save
--   · master enabled=false — nothing runs until user explicitly opts in
--   · allow_confidences=['High','Low'] — Medium was the losing cohort in
--     two independent 5/15-day backtests, so skip it by default
--   · sl_order_type='SL_LIMIT' — locked by user rule; SL-Market gets hunted
--     on illiquid strikes then reverses. SL-Limit + slippage band avoids it.
--   · exit_style='HALF_T1_HALF_TRAIL_T2' — matches the scale-out plan that
--     added +11-31% to the same 5-day backtest window
--   · trail_ema on 5m EMA21 — same params the auto-labeler's simulateTrailStop
--     uses and has been proving out in the trail_status labels

CREATE TABLE IF NOT EXISTS auto_trade_config (
  id                INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled           BOOLEAN NOT NULL DEFAULT FALSE,
  paper_mode        BOOLEAN NOT NULL DEFAULT TRUE,
  symbols_config    JSONB   NOT NULL,
  filters_config    JSONB   NOT NULL,
  execution_config  JSONB   NOT NULL,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO auto_trade_config (id, enabled, paper_mode, symbols_config, filters_config, execution_config)
VALUES (
  1,
  FALSE,
  TRUE,
  '{
    "NIFTY":     { "enabled": false, "lots": 1, "allocated_capital": 15000 },
    "BANKNIFTY": { "enabled": false, "lots": 1, "allocated_capital": 15000 },
    "SENSEX":    { "enabled": false, "lots": 1, "allocated_capital": 14000 }
  }'::jsonb,
  '{
    "allow_confidences": ["High", "Low"],
    "max_concurrent_positions": 2,
    "daily_loss_limit_rupees": 5000
  }'::jsonb,
  '{
    "entry_order_type": "LIMIT",
    "entry_limit_slippage_pct": 2,
    "sl_order_type": "SL_LIMIT",
    "sl_limit_slippage_pct": 5,
    "exit_style": "HALF_T1_HALF_TRAIL_T2",
    "trail_ema_period": 21,
    "trail_ema_timeframe": "5m",
    "eod_square_off_ist": "15:15",
    "premium_headroom_pct": 10
  }'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO schema_version (version, note)
VALUES (13, 'Auto-trade config Phase 1 — storage for enable/paper/symbols/filters/execution')
ON CONFLICT (version) DO NOTHING;
