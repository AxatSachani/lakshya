-- v7: notifications table
--
-- Server-side notification history. Every alert the app fires (new idea,
-- trail break, time stop, partial book, system message) is persisted here
-- for cross-device sync and long-term analytics.
--
-- Design choices:
--   - Never DELETE on user "dismiss" — soft-mark via dismissed_at. Keeps a
--     permanent record for tracking (e.g. "how many trail-break alerts did
--     I ignore and lose money on?").
--   - Rich linking: idea_id + symbol + strike + trade_type + leg_symbol so
--     we can join back to ideas and options data.
--   - context_json holds a snapshot of pricing/greeks/spot at alert time so
--     the historical record stays meaningful even after the underlying moves.
--   - actions_json is the toast-action buttons carried across so the
--     notification center on a fresh device shows the same quick actions.
--   - Dedup natural key = (idea_id, kind) via a partial unique index so
--     multiple tabs firing the same SSE event don't create duplicates.

CREATE TABLE IF NOT EXISTS notifications (
  id            BIGSERIAL PRIMARY KEY,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Classification
  kind          TEXT NOT NULL,             -- idea | idea_timestop | idea_trail_break | idea_partial_book | system
  priority      TEXT NOT NULL,             -- critical | high | medium | low | info

  -- Presentation
  title         TEXT NOT NULL,
  body          TEXT,
  href          TEXT,                      -- deep-link (e.g. /v2/strike/…)

  -- Linking / dedup
  idea_id       INTEGER,                   -- FK-ish to ideas.id
  symbol        TEXT,                      -- NIFTY | BANKNIFTY | SENSEX
  strike        INTEGER,
  trade_type    TEXT,                      -- CE_buy | PE_buy
  leg_symbol    TEXT,

  -- Rich data (JSONB so we can query into it if needed)
  actions_json  JSONB,                     -- [{ label, status, reason }]
  context_json  JSONB,                     -- pricing snapshot, greeks, etc.

  -- Delivery flags (best-effort — set by the client that displayed it)
  toast_shown   BOOLEAN NOT NULL DEFAULT false,
  sound_played  BOOLEAN NOT NULL DEFAULT false,
  desktop_shown BOOLEAN NOT NULL DEFAULT false,

  -- Interaction state
  read          BOOLEAN NOT NULL DEFAULT false,
  read_at       TIMESTAMPTZ,
  clicked_at    TIMESTAMPTZ,
  action_taken  TEXT,                      -- which action button was pressed
  action_reason TEXT,                      -- passthrough of action.reason
  action_at     TIMESTAMPTZ,

  -- Soft-dismiss (NEVER delete)
  dismissed     BOOLEAN NOT NULL DEFAULT false,
  dismissed_at  TIMESTAMPTZ
);

-- Common access patterns
CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON notifications (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_kind ON notifications (kind);
CREATE INDEX IF NOT EXISTS idx_notifications_idea ON notifications (idea_id) WHERE idea_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_symbol ON notifications (symbol) WHERE symbol IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications (created_at DESC) WHERE NOT read AND NOT dismissed;
CREATE INDEX IF NOT EXISTS idx_notifications_active ON notifications (created_at DESC) WHERE NOT dismissed;

-- Dedup: multiple tabs on multiple devices might all receive the same SSE
-- event and race to POST. Enforce uniqueness on (idea_id, kind) for idea-
-- linked notifications so we get at most one record per event.
CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_idea_kind
  ON notifications (idea_id, kind)
  WHERE idea_id IS NOT NULL;

INSERT INTO schema_version (version, note)
VALUES (7, 'v7: persistent notifications table with rich linking + soft-dismiss')
ON CONFLICT (version) DO NOTHING;
