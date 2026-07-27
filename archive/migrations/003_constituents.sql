-- trading-flow archive schema v3 — index constituents and weights history.

CREATE TABLE IF NOT EXISTS index_constituents (
  underlying   TEXT NOT NULL,                  -- NIFTY | BANKNIFTY | SENSEX
  symbol       TEXT NOT NULL,                  -- NSE/BSE trading symbol (e.g. RELIANCE)
  company_name TEXT,
  industry     TEXT,
  sector       TEXT,                           -- normalized sector key (e.g. BANK, IT, AUTO)
  isin         TEXT,
  angel_token  TEXT,                           -- Angel One symboltoken for live LTP
  angel_exch   TEXT,                           -- NSE | BSE
  weight_pct   DOUBLE PRECISION,               -- index weight % (from seed)
  weight_rank  INTEGER,                        -- 1 = highest
  weight_as_of DATE,                           -- last weight refresh date
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (underlying, symbol)
);

CREATE INDEX IF NOT EXISTS idx_constituents_underlying_active
  ON index_constituents (underlying, active);
CREATE INDEX IF NOT EXISTS idx_constituents_weight_rank
  ON index_constituents (underlying, weight_rank);

-- Append-only audit table: every sync writes a snapshot row per constituent.
CREATE TABLE IF NOT EXISTS constituent_weights_history (
  id           BIGSERIAL PRIMARY KEY,
  underlying   TEXT NOT NULL,
  symbol       TEXT NOT NULL,
  weight_pct   DOUBLE PRECISION,
  weight_rank  INTEGER,
  recorded_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_weights_history_underlying_sym
  ON constituent_weights_history (underlying, symbol, recorded_at DESC);

INSERT INTO schema_version (version, note)
VALUES (3, 'index constituents + weights history')
ON CONFLICT (version) DO NOTHING;
