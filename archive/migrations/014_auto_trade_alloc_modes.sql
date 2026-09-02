-- v14: Auto-trade allocation modes.
-- Extends symbols_config with allocation_mode ∈ {FIXED, PERCENT, MAX} and
-- allocated_percent (0..100 for PERCENT mode). Also revises the seeded
-- defaults per user spec: NIFTY 20K, BANKNIFTY 15K, SENSEX 10K.
--
-- FIXED   — allocated_capital (₹) is the hard cap
-- PERCENT — allocated_percent × Angel-available-cash at order time
-- MAX     — no pre-reserved cap; uses whatever cash is free when the order fires
--
-- Multiple MAX symbols are ALLOWED (per user spec) but they race for cash
-- first-order-wins; the config UI warns about this. Validation only sums the
-- FIXED + PERCENT-equivalents against Angel available cash.
--
-- Also adds a realized-only daily loss cap (user's choice — realized-only,
-- not unrealized panic-exit): existing daily_loss_limit_rupees stays as-is
-- and Phase 2's execution engine will apply it against booked P&L only.

-- CRITICAL: this UPDATE must only run on the FIRST application of v14.
-- Without the schema_version guard, every server restart that re-runs
-- migrations would wipe the user's saved symbols_config back to defaults —
-- a real data-loss bug discovered 2026-08-12 (user's NIFTY=enabled state
-- vanished after a server restart re-invoked this migration).
UPDATE auto_trade_config
   SET symbols_config = '{
     "NIFTY":     { "enabled": false, "lots": 2, "allocation_mode": "FIXED",   "allocated_capital": 20000, "allocated_percent": 45 },
     "BANKNIFTY": { "enabled": false, "lots": 1, "allocation_mode": "FIXED",   "allocated_capital": 15000, "allocated_percent": 33 },
     "SENSEX":    { "enabled": false, "lots": 1, "allocation_mode": "FIXED",   "allocated_capital": 10000, "allocated_percent": 22 }
   }'::jsonb
 WHERE id = 1
   AND NOT EXISTS (SELECT 1 FROM schema_version WHERE version = 14);

INSERT INTO schema_version (version, note)
VALUES (14, 'Auto-trade: allocation modes (FIXED/PERCENT/MAX) + revised default allocations 20K/15K/10K')
ON CONFLICT (version) DO NOTHING;
