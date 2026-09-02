-- v17: Drop FK auto_trade_orders.idea_id → ideas(id).
-- The `ideas` row lives in SQLite (live source); the Postgres archive is a
-- delayed copy with its own auto-increment IDs. Auto-trade orders reference
-- the SQLite idea id, so the FK against Postgres ideas would reject every
-- insert for an idea whose sync hasn't run yet.
--
-- We keep idea_id as a plain INTEGER — treat it as a client-provided key.

ALTER TABLE auto_trade_orders
  DROP CONSTRAINT IF EXISTS auto_trade_orders_idea_id_fkey;

INSERT INTO schema_version (version, note)
VALUES (17, 'Auto-trade — drop idea_id FK (SQLite is source of truth for live ideas)')
ON CONFLICT (version) DO NOTHING;
