-- v15: Auto-trade orders — click-to-place persistence.
-- Every button click writes a row here. Paper-mode orders sit at status=filled
-- immediately (simulated); Phase 2B live-mode will insert status=pending, then
-- an order-status poller updates to placed/filled/rejected as Angel confirms.
--
-- Terminal states: hit_t1 / hit_t2 / hit_sl / closed_manual / cancelled / rejected / eod_square_off.
-- Non-terminal: pending (broker ack awaited), placed (in book), filled (open position).

CREATE TABLE IF NOT EXISTS auto_trade_orders (
  id                  SERIAL PRIMARY KEY,
  idea_id             INTEGER NOT NULL REFERENCES ideas(id),
  symbol              TEXT NOT NULL,             -- e.g. NSE:NIFTY
  underlying          TEXT NOT NULL,             -- e.g. NIFTY (prefix-stripped)
  trade_type          TEXT NOT NULL,             -- CE_buy / PE_buy
  leg_symbol          TEXT,                      -- BANKNIFTY25AUG2657800PE
  token               TEXT,                      -- Angel instrument token
  exchange            TEXT,                      -- NFO / BFO

  paper_mode          BOOLEAN NOT NULL,          -- true = simulated, no broker call
  lots                INTEGER NOT NULL,
  lot_size            INTEGER NOT NULL,
  qty                 INTEGER NOT NULL,          -- lots × lot_size

  entry_price         NUMERIC(12, 2) NOT NULL,   -- premium at click time
  stop_price          NUMERIC(12, 2),
  target_1            NUMERIC(12, 2),
  target_2            NUMERIC(12, 2),
  allocation_mode     TEXT NOT NULL,             -- FIXED / PERCENT / MAX (mode used at click)
  capital_used        NUMERIC(14, 2) NOT NULL,   -- entry × qty
  allocated_cap_snapshot NUMERIC(14, 2),         -- the cap this order fit under

  status              TEXT NOT NULL DEFAULT 'filled',
                                                 -- pending/placed/filled/hit_t1/hit_t2/hit_sl/
                                                 -- closed_manual/cancelled/rejected/eod_square_off
  broker_order_id     TEXT,                      -- Phase 2B: Angel order id
  broker_response     JSONB,                     -- raw Angel ack for audit

  exit_price          NUMERIC(12, 2),
  realized_pnl        NUMERIC(14, 2),
  exit_reason         TEXT,                      -- t1_hit / t2_hit / sl_hit / manual / eod

  notes               TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ato_status_created ON auto_trade_orders (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ato_idea            ON auto_trade_orders (idea_id);
CREATE INDEX IF NOT EXISTS idx_ato_open
  ON auto_trade_orders (created_at DESC)
  WHERE status IN ('pending', 'placed', 'filled');

INSERT INTO schema_version (version, note)
VALUES (15, 'Auto-trade Phase 2A — auto_trade_orders persistence for click-to-place + exit tracking')
ON CONFLICT (version) DO NOTHING;
