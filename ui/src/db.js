// SQLite persistence for ideas + ticks + sessions.
// Uses Node's built-in node:sqlite (stable in Node 24+).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = join(__dirname, '..', '..', 'data', 'trading-flow.db');
mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
// Enable WAL + a busy timeout so the scanner and UI can hold the DB open
// without seeing "database is locked" during concurrent writes.
try {
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;`);
} catch { /* older sqlite may not support these — non-fatal */ }
db.exec(`
  CREATE TABLE IF NOT EXISTS ideas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    ist_time TEXT NOT NULL,
    symbol TEXT NOT NULL,
    trade_type TEXT NOT NULL,
    direction TEXT,
    spot REAL,
    confidence TEXT,
    stop REAL,
    target_1 REAL,
    target_2 REAL,
    risk_points REAL,
    strike INTEGER,
    leg_symbol TEXT,
    premium_at_emit REAL,
    delta REAL,
    theta REAL,
    iv REAL,
    oi INTEGER,
    iv_regime TEXT,
    atm_iv REAL,
    max_pain INTEGER,
    max_pain_bias TEXT,
    pcr REAL,
    reasoning_json TEXT,
    enrichment_json TEXT,
    warnings_json TEXT,
    invalidation TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    hit_t1_at TEXT,
    hit_t2_at TEXT,
    hit_stop_at TEXT,
    dismissed_at TEXT,
    notes TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_ideas_created  ON ideas(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_ideas_status   ON ideas(status);
  CREATE INDEX IF NOT EXISTS idx_ideas_symbol   ON ideas(symbol);

  CREATE TABLE IF NOT EXISTS scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    idea_count INTEGER DEFAULT 0,
    error_count INTEGER DEFAULT 0,
    session_path TEXT
  );

  CREATE TABLE IF NOT EXISTS tick_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts TEXT NOT NULL,
    symbol TEXT NOT NULL,
    ltp REAL,
    oi INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_tick_log_ts ON tick_log(ts DESC);

  -- Server-side settings key/value store. Editable at runtime via /api/settings.
  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Idempotent column additions for evolving schema (run on every boot).
const _cols = new Set(db.prepare("PRAGMA table_info(ideas)").all().map((r) => r.name));
function _ensureCol(name, type) {
  if (!_cols.has(name)) {
    db.exec(`ALTER TABLE ideas ADD COLUMN ${name} ${type}`);
    _cols.add(name);
  }
}
_ensureCol('followed_at', 'TEXT');
_ensureCol('telegram_sent_at', 'TEXT');
_ensureCol('telegram_message_id', 'INTEGER');
_ensureCol('telegram_send_count', 'INTEGER NOT NULL DEFAULT 0');
// v4: preserve the FIRST successful send's message_id + chat_id so all
// subsequent update alerts (trail break / time stop / partial book / final
// outcome) can reply-to that same message and thread in Telegram.
_ensureCol('telegram_first_message_id', 'INTEGER');
_ensureCol('telegram_first_chat_id', 'TEXT');
// v5 (positions): how many lots the user actually took. Multiplies with the
// leg's lot_size to compute invested / mark-to-market P&L. Default 1 so
// existing followed ideas immediately become 1-lot notional positions.
_ensureCol('qty_lots', 'INTEGER NOT NULL DEFAULT 1');
db.exec(`CREATE INDEX IF NOT EXISTS idx_ideas_tg_sent ON ideas(telegram_sent_at)`);

// V2: auto-outcome labeler — separate from user-marked status. Reconstructs
// counterfactual outcome from option-leg 1m bars after idea.created_at.
_ensureCol('auto_label_status',      'TEXT');     // hit_t1 | hit_t2 | hit_sl | expired | never_triggered
_ensureCol('auto_label_entered_at',  'TEXT');
_ensureCol('auto_label_outcome_at',  'TEXT');
_ensureCol('auto_label_run_at',      'TEXT');     // when the user clicked the button
_ensureCol('auto_label_entry_price', 'REAL');     // premium at simulated entry bar
_ensureCol('auto_label_exit_price',  'REAL');     // premium at terminal bar
_ensureCol('auto_label_error',       'TEXT');     // reason if labeler failed (no data, etc.)

// V2: notification de-duplication for time-stop and trailing-stop watchers.
_ensureCol('timestop_notified_at', 'TEXT');
_ensureCol('trail_notified_at',    'TEXT');
// V3: partial-book at +20% MFE notification (post-calibration learnings).
_ensureCol('partial_book_notified_at', 'TEXT');
// V3: exit reason tag (set when user closes via inline toast button).
// Tracked alongside status so we can distinguish "trail-break exit" vs "SL hit"
// vs "manual close" for future ML feature engineering.
_ensureCol('exit_reason', 'TEXT');

// V2 auto-label rich detail — MFE/MAE/near-miss/trace.
// Flat columns enable cheap filtering + ML feature extraction; trace_json is
// the rich story (timeline + summary) for the UI.
_ensureCol('auto_label_mfe_price',       'REAL');
_ensureCol('auto_label_mfe_at',          'TEXT');
_ensureCol('auto_label_mae_price',       'REAL');
_ensureCol('auto_label_mae_at',          'TEXT');
_ensureCol('auto_label_max_favor_pct',   'REAL');
_ensureCol('auto_label_max_adverse_pct', 'REAL');
_ensureCol('auto_label_bars_to_outcome', 'INTEGER');
_ensureCol('auto_label_bars_to_mfe',     'INTEGER');
_ensureCol('auto_label_bars_to_mae',     'INTEGER');
_ensureCol('auto_label_near_miss',       'INTEGER'); // 0/1 boolean
_ensureCol('auto_label_trace_json',      'TEXT');
// Trail-stop simulation (parallel to actual outcome).
_ensureCol('auto_label_trail_status',  'TEXT');     // hit_trail | hit_sl | hit_t1 | hit_t2 | expired
_ensureCol('auto_label_trail_at',      'TEXT');
_ensureCol('auto_label_trail_price',   'REAL');

// ── V4: Anticipation-engine schema ──────────────────────────────────
// New leading-signal surfaces (OI flow, tape, basis, breadth), structural
// context (levels, FVG, OBs), and a two-stage watchlist → trigger table.
// Every table is intraday-scoped; retention job below prunes older than 30d.
_ensureCol('engine_version',        'TEXT');   // 'v1' | 'v2' — which engine emitted the idea
_ensureCol('watchlist_signal_id',   'INTEGER');// FK to watchlist_signals.id when V2 promoted a pending signal
_ensureCol('entry_context_json',    'TEXT');   // { level|fvg|ob that triggered entry, factor snapshot at emit }
// P3.V2.3: thesis-invalidation watcher stamp. Populated when the underlying
// structural zone (FVG, OB) or reclaim level dies while the idea is still open.
// Server auto-dismisses on this stamp so a fired-once check doesn't re-fire.
_ensureCol('thesis_invalidated_at', 'TEXT');
_ensureCol('thesis_invalidated_reason', 'TEXT');
// P4A: OI-flip exit watcher stamp — once-only fire per idea, mirrors the
// pattern used by timestop / trail_break / partial_book / thesis_invalidated.
_ensureCol('oi_flip_notified_at', 'TEXT');
// P3.Future.2: SL cause-of-death category. Populated by the auto-labeler
// only when auto_label_status = 'hit_sl'. Values:
//   noise_stop                — SL too tight (MFE<3%, MAE hit within 5 bars)
//   thesis_invalidated_pre_sl — entry FVG/OB flipped to dead before terminal SL
//   session_edge              — emit was in opening 30m or pre-close window
//   mp_snap                   — MP was headwind at emit; magnet pulled to SL
//   follow_through_failed     — direction right, momentum died (default)
_ensureCol('auto_label_sl_cause', 'TEXT');

db.exec(`
  -- D1: prior-day + volume-profile levels, computed nightly per index
  CREATE TABLE IF NOT EXISTS daily_levels (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol         TEXT NOT NULL,
    trade_date     TEXT NOT NULL,                -- IST date the levels are FOR (today's session)
    prev_close     REAL,
    pdh            REAL,
    pdl            REAL,
    poc            REAL,
    vah            REAL,
    val            REAL,
    naked_poc_json TEXT,                          -- prior-day POCs still untested (magnet list)
    computed_at    TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(symbol, trade_date)
  );
  CREATE INDEX IF NOT EXISTS idx_daily_levels_symbol_date ON daily_levels(symbol, trade_date DESC);

  -- D2: Fair Value Gaps detected across timeframes
  CREATE TABLE IF NOT EXISTS fvg_zones (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol         TEXT NOT NULL,
    timeframe      TEXT NOT NULL,                -- '5m' | '15m' | '1H'
    direction      TEXT NOT NULL,                -- 'bullish' | 'bearish'
    top            REAL NOT NULL,
    bottom         REAL NOT NULL,
    formed_at      TEXT NOT NULL,                -- IST ISO
    formed_bar_ts  INTEGER NOT NULL,             -- unix seconds of the confirming bar
    status         TEXT NOT NULL DEFAULT 'formed', -- formed | partial | filled | invalidated
    partial_at     TEXT,
    filled_at      TEXT,
    invalidated_at TEXT,
    last_price     REAL,                          -- price at last status update
    UNIQUE(symbol, timeframe, direction, formed_bar_ts)
  );
  CREATE INDEX IF NOT EXISTS idx_fvg_symbol_tf_status ON fvg_zones(symbol, timeframe, status);
  CREATE INDEX IF NOT EXISTS idx_fvg_formed ON fvg_zones(formed_at DESC);

  -- D3: Order Blocks (last opposite candle before a displacement leg)
  CREATE TABLE IF NOT EXISTS order_blocks (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol         TEXT NOT NULL,
    timeframe      TEXT NOT NULL,
    direction      TEXT NOT NULL,                -- 'bullish' | 'bearish'
    top            REAL NOT NULL,
    bottom         REAL NOT NULL,
    formed_at      TEXT NOT NULL,
    formed_bar_ts  INTEGER NOT NULL,
    displacement_atr REAL,                        -- how strong was the displacement (× ATR14)
    status         TEXT NOT NULL DEFAULT 'active',-- active | mitigated | broken
    mitigated_at   TEXT,
    broken_at      TEXT,
    UNIQUE(symbol, timeframe, direction, formed_bar_ts)
  );
  CREATE INDEX IF NOT EXISTS idx_ob_symbol_tf_status ON order_blocks(symbol, timeframe, status);

  -- D4: two-stage watchlist — leading-pressure signals awaiting structural trigger
  CREATE TABLE IF NOT EXISTS watchlist_signals (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol          TEXT NOT NULL,
    direction       TEXT NOT NULL,               -- 'bullish' | 'bearish'
    score           REAL NOT NULL,
    factors_json    TEXT NOT NULL,               -- per-factor breakdown (oi, tape, basis, breadth, vix)
    spot_at_emit    REAL,
    created_at      TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at      TEXT NOT NULL,               -- 30 min default TTL
    consumed_by_idea_id INTEGER,                  -- populated when a trigger converts this to an idea
    expired_reason  TEXT                          -- 'ttl' | 'reversed' | 'consumed'
  );
  CREATE INDEX IF NOT EXISTS idx_wl_symbol_expires ON watchlist_signals(symbol, expires_at DESC);
  CREATE INDEX IF NOT EXISTS idx_wl_active ON watchlist_signals(symbol, expired_reason) WHERE expired_reason IS NULL;

  -- D5: Max Pain drift per scan
  CREATE TABLE IF NOT EXISTS max_pain_history (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol         TEXT NOT NULL,
    ts             TEXT NOT NULL,                -- IST ISO
    max_pain       INTEGER NOT NULL,
    spot           REAL,
    delta_from_open INTEGER                      -- signed pts vs first MP of session
  );
  CREATE INDEX IF NOT EXISTS idx_mp_symbol_ts ON max_pain_history(symbol, ts DESC);

  -- D6: Market breadth snapshots (advance/decline + %-above-VWAP)
  CREATE TABLE IF NOT EXISTS breadth_history (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol            TEXT NOT NULL,             -- 'NSE:NIFTY' | 'NSE:BANKNIFTY' | 'BSE:SENSEX'
    ts                TEXT NOT NULL,
    advance           INTEGER,
    decline           INTEGER,
    unchanged         INTEGER,
    pct_above_vwap    REAL,
    heavyweight_score REAL                       -- weighted direction of top-5 constituents
  );
  CREATE INDEX IF NOT EXISTS idx_breadth_symbol_ts ON breadth_history(symbol, ts DESC);

  -- P3.V1.1: per-(symbol, trade_type) emit-state ledger for event-based dedupe.
  -- last_emit_spot + atr14_at_emit lets us gate re-emit on price-move (>= 0.5 ATR)
  -- rather than clock. Also records the watchlist_signal_id that produced the last
  -- emit so a signal cannot spawn two ideas even under race conditions.
  CREATE TABLE IF NOT EXISTS idea_emit_state (
    symbol             TEXT NOT NULL,
    trade_type         TEXT NOT NULL,
    last_emit_at       TEXT NOT NULL,
    last_emit_spot     REAL NOT NULL,
    last_emit_atr14    REAL,
    last_watchlist_id  INTEGER,
    last_idea_id       INTEGER,
    PRIMARY KEY (symbol, trade_type)
  );

  -- P3.V1.1: audit trail — every skip decision, so we can prove suppression rate
  -- and never wonder later "was that idea skipped or did the scanner die?"
  CREATE TABLE IF NOT EXISTS emit_suppressions (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    symbol        TEXT NOT NULL,
    trade_type    TEXT,
    engine        TEXT NOT NULL,      -- 'v1' | 'v2'
    reason        TEXT NOT NULL,      -- 'pin_zone' | 'atr_move_insufficient' | 'signal_consumed' | 'factor_incoherence' | ...
    spot          REAL,
    max_pain      INTEGER,
    detail_json   TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_supp_created ON emit_suppressions(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_supp_sym_reason ON emit_suppressions(symbol, reason);

  -- P4A: OI flow snapshot history. One row per scan × symbol. Watcher reads
  -- the last 2-3 rows to detect a directional flip that would exit an open
  -- trade. Kept ~30d rolling by pruneAnticipationHistory (small: 3 symbols ×
  -- 78 scans/day = 234 rows/day).
  CREATE TABLE IF NOT EXISTS oi_flow_history (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol     TEXT NOT NULL,
    ts         TEXT NOT NULL,
    score      REAL,
    direction  TEXT,          -- 'bullish' | 'bearish' | 'neutral'
    atm        INTEGER,
    spot       REAL,
    considered_strikes INTEGER,
    reasons_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_oif_symbol_ts ON oi_flow_history(symbol, ts DESC);

  -- 2026-07-30: Angel's getQuote FULL doesn't return netChangeOpnInterest,
  -- so we snapshot per-strike opening OI here at the first chain build of
  -- each trading day. oiChange for the day = currentOI - opening_oi.
  -- Powers: Top CE/PE Change columns, OI-flow score, OI-flip watcher.
  CREATE TABLE IF NOT EXISTS oi_snapshot (
    underlying     TEXT NOT NULL,      -- 'NIFTY' | 'BANKNIFTY' | 'SENSEX'
    trade_date     TEXT NOT NULL,      -- IST YYYY-MM-DD
    expiry         TEXT NOT NULL,      -- e.g. '31JUL2026'
    strike         INTEGER NOT NULL,
    option_type    TEXT NOT NULL,      -- 'CE' | 'PE'
    opening_oi     INTEGER NOT NULL,
    captured_at    TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (underlying, trade_date, expiry, strike, option_type)
  );
  CREATE INDEX IF NOT EXISTS idx_oi_snap_lookup
    ON oi_snapshot(underlying, trade_date, expiry);
`);

// ── D8: retention (idempotent — call on scanner boot or from cron) ──
// Anticipation-engine tables are all intraday-scoped; prune older than 30d
// so the DB stays small. Kept public so a nightly agent can invoke it.
export function pruneAnticipationHistory(days = 30) {
  const cutoff = new Date(Date.now() - days * 86400 * 1000).toISOString();
  const tables = ['max_pain_history', 'breadth_history', 'watchlist_signals', 'oi_flow_history'];
  for (const t of tables) {
    try { db.prepare(`DELETE FROM ${t} WHERE created_at < ? OR ts < ?`).run(cutoff, cutoff); }
    catch { /* one of the two cols will always miss — SQLite raises; ignore */ }
  }
  // FVG/OB: prune only invalidated/filled/broken rows past cutoff (keep active ones indefinitely)
  db.prepare(`DELETE FROM fvg_zones WHERE status IN ('filled','invalidated') AND formed_at < ?`).run(cutoff);
  db.prepare(`DELETE FROM order_blocks WHERE status IN ('broken') AND formed_at < ?`).run(cutoff);
  // daily_levels: keep 90d rolling
  const cutoff90 = new Date(Date.now() - 90 * 86400 * 1000).toISOString().slice(0, 10);
  db.prepare(`DELETE FROM daily_levels WHERE trade_date < ?`).run(cutoff90);
}

// ── helpers per new table ──────────────────────────────────────────
const _upsertDailyLevels = db.prepare(`
  INSERT INTO daily_levels (symbol, trade_date, prev_close, pdh, pdl, poc, vah, val, naked_poc_json)
  VALUES (@symbol, @trade_date, @prev_close, @pdh, @pdl, @poc, @vah, @val, @naked_poc_json)
  ON CONFLICT(symbol, trade_date) DO UPDATE SET
    prev_close = excluded.prev_close,
    pdh = excluded.pdh, pdl = excluded.pdl,
    poc = excluded.poc, vah = excluded.vah, val = excluded.val,
    naked_poc_json = excluded.naked_poc_json,
    computed_at = datetime('now')
`);
export function saveDailyLevels(row) {
  _upsertDailyLevels.run({
    symbol: row.symbol,
    trade_date: row.trade_date,
    prev_close: row.prev_close ?? null,
    pdh: row.pdh ?? null,
    pdl: row.pdl ?? null,
    poc: row.poc ?? null,
    vah: row.vah ?? null,
    val: row.val ?? null,
    naked_poc_json: row.naked_poc ? JSON.stringify(row.naked_poc) : null,
  });
}
export function getDailyLevels(symbol, trade_date) {
  const r = db.prepare(`SELECT * FROM daily_levels WHERE symbol = ? AND trade_date = ?`).get(symbol, trade_date);
  if (!r) return null;
  return { ...r, naked_poc: r.naked_poc_json ? JSON.parse(r.naked_poc_json) : [] };
}

const _insertFvg = db.prepare(`
  INSERT OR IGNORE INTO fvg_zones (symbol, timeframe, direction, top, bottom, formed_at, formed_bar_ts, last_price)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
export function saveFvgZone(row) {
  const r = _insertFvg.run(row.symbol, row.timeframe, row.direction, row.top, row.bottom, row.formed_at, row.formed_bar_ts, row.last_price ?? null);
  return r.lastInsertRowid || null;
}
export function updateFvgStatus(id, status, last_price = null) {
  const col = { partial: 'partial_at', filled: 'filled_at', invalidated: 'invalidated_at' }[status];
  if (!col) return;
  db.prepare(`UPDATE fvg_zones SET status = ?, ${col} = datetime('now'), last_price = ? WHERE id = ?`).run(status, last_price, id);
}
// Perf fix 2 (2026-07-30): nearSpot filters by (spot ± spot*nearPct), limit
// caps the returned rows, and preferTimeframes gets priority-sort so higher
// TFs land first when the caller only wants top N. Chart consumers now
// receive a 15-row payload instead of 75 → ~30 chart lines instead of ~230.
export function listFvgZones(symbol, {
  timeframe = null, status = null,
  spot = null, nearPct = null,
  limit = 200, preferTimeframes = null,
} = {}) {
  let q = `SELECT * FROM fvg_zones WHERE symbol = ?`;
  const args = [symbol];
  if (timeframe) { q += ` AND timeframe = ?`; args.push(timeframe); }
  if (status) {
    if (Array.isArray(status)) { q += ` AND status IN (${status.map(() => '?').join(',')})`; args.push(...status); }
    else { q += ` AND status = ?`; args.push(status); }
  }
  // Distance filter runs in SQL to avoid pulling all rows.
  if (spot != null && nearPct != null && isFinite(spot) && spot > 0) {
    const lo = spot * (1 - nearPct);
    const hi = spot * (1 + nearPct);
    // A zone is "near" if either edge is inside [lo, hi] OR the zone
    // brackets the spot entirely.
    q += ` AND ((bottom <= ? AND top >= ?) OR (bottom BETWEEN ? AND ?) OR (top BETWEEN ? AND ?))`;
    args.push(hi, lo, lo, hi, lo, hi);
  }
  q += ` ORDER BY formed_at DESC LIMIT ?`;
  args.push(Math.max(1, Math.min(2000, limit * 3))); // fetch buffer for tf-priority re-sort
  const rows = db.prepare(q).all(...args);
  if (preferTimeframes?.length) {
    const rank = new Map(preferTimeframes.map((tf, i) => [tf, i]));
    rows.sort((a, b) => {
      const ra = rank.has(a.timeframe) ? rank.get(a.timeframe) : 999;
      const rb = rank.has(b.timeframe) ? rank.get(b.timeframe) : 999;
      if (ra !== rb) return ra - rb;
      return a.formed_at < b.formed_at ? 1 : -1;
    });
  }
  return rows.slice(0, limit);
}

const _insertOb = db.prepare(`
  INSERT OR IGNORE INTO order_blocks (symbol, timeframe, direction, top, bottom, formed_at, formed_bar_ts, displacement_atr)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
export function saveOrderBlock(row) {
  const r = _insertOb.run(row.symbol, row.timeframe, row.direction, row.top, row.bottom, row.formed_at, row.formed_bar_ts, row.displacement_atr ?? null);
  return r.lastInsertRowid || null;
}
export function updateOrderBlockStatus(id, status) {
  const col = { mitigated: 'mitigated_at', broken: 'broken_at' }[status];
  if (!col) return;
  db.prepare(`UPDATE order_blocks SET status = ?, ${col} = datetime('now') WHERE id = ?`).run(status, id);
}
// Perf fix 2: same near-spot + limit + tf-priority as listFvgZones.
export function listOrderBlocks(symbol, {
  timeframe = null, status = null,
  spot = null, nearPct = null,
  limit = 200, preferTimeframes = null,
} = {}) {
  let q = `SELECT * FROM order_blocks WHERE symbol = ?`;
  const args = [symbol];
  if (timeframe) { q += ` AND timeframe = ?`; args.push(timeframe); }
  if (status) {
    if (Array.isArray(status)) { q += ` AND status IN (${status.map(() => '?').join(',')})`; args.push(...status); }
    else { q += ` AND status = ?`; args.push(status); }
  }
  if (spot != null && nearPct != null && isFinite(spot) && spot > 0) {
    const lo = spot * (1 - nearPct);
    const hi = spot * (1 + nearPct);
    q += ` AND ((bottom <= ? AND top >= ?) OR (bottom BETWEEN ? AND ?) OR (top BETWEEN ? AND ?))`;
    args.push(hi, lo, lo, hi, lo, hi);
  }
  q += ` ORDER BY formed_at DESC LIMIT ?`;
  args.push(Math.max(1, Math.min(2000, limit * 3)));
  const rows = db.prepare(q).all(...args);
  if (preferTimeframes?.length) {
    const rank = new Map(preferTimeframes.map((tf, i) => [tf, i]));
    rows.sort((a, b) => {
      const ra = rank.has(a.timeframe) ? rank.get(a.timeframe) : 999;
      const rb = rank.has(b.timeframe) ? rank.get(b.timeframe) : 999;
      if (ra !== rb) return ra - rb;
      return a.formed_at < b.formed_at ? 1 : -1;
    });
  }
  return rows.slice(0, limit);
}

const _insertWl = db.prepare(`
  INSERT INTO watchlist_signals (symbol, direction, score, factors_json, spot_at_emit, expires_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);
export function saveWatchlistSignal(row) {
  const ttlMin = row.ttl_min ?? 30;
  const expires = new Date(Date.now() + ttlMin * 60 * 1000).toISOString();
  const r = _insertWl.run(row.symbol, row.direction, row.score, JSON.stringify(row.factors || {}), row.spot_at_emit ?? null, expires);
  return r.lastInsertRowid;
}
export function markWatchlistConsumed(id, ideaId) {
  db.prepare(`UPDATE watchlist_signals SET consumed_by_idea_id = ?, expired_reason = 'consumed' WHERE id = ?`).run(ideaId, id);
}
export function expireStaleWatchlist(reason = 'ttl') {
  db.prepare(`UPDATE watchlist_signals SET expired_reason = ? WHERE expired_reason IS NULL AND expires_at < datetime('now')`).run(reason);
}
export function listActiveWatchlist(symbol = null) {
  const q = symbol
    ? `SELECT * FROM watchlist_signals WHERE symbol = ? AND expired_reason IS NULL ORDER BY score DESC`
    : `SELECT * FROM watchlist_signals WHERE expired_reason IS NULL ORDER BY score DESC`;
  const args = symbol ? [symbol] : [];
  return db.prepare(q).all(...args).map((r) => ({ ...r, factors: r.factors_json ? JSON.parse(r.factors_json) : {} }));
}

const _insertMp = db.prepare(`INSERT INTO max_pain_history (symbol, ts, max_pain, spot, delta_from_open) VALUES (?, ?, ?, ?, ?)`);
export function saveMaxPainSnap(row) {
  _insertMp.run(row.symbol, row.ts, row.max_pain, row.spot ?? null, row.delta_from_open ?? null);
}
export function getMaxPainHistory(symbol, { sinceHours = 8 } = {}) {
  const cutoff = new Date(Date.now() - sinceHours * 3600 * 1000).toISOString();
  return db.prepare(`SELECT * FROM max_pain_history WHERE symbol = ? AND ts >= ? ORDER BY ts`).all(symbol, cutoff);
}

const _insertBr = db.prepare(`INSERT INTO breadth_history (symbol, ts, advance, decline, unchanged, pct_above_vwap, heavyweight_score) VALUES (?, ?, ?, ?, ?, ?, ?)`);
export function saveBreadthSnap(row) {
  _insertBr.run(row.symbol, row.ts, row.advance ?? null, row.decline ?? null, row.unchanged ?? null, row.pct_above_vwap ?? null, row.heavyweight_score ?? null);
}
export function getBreadthHistory(symbol, { sinceHours = 8 } = {}) {
  const cutoff = new Date(Date.now() - sinceHours * 3600 * 1000).toISOString();
  return db.prepare(`SELECT * FROM breadth_history WHERE symbol = ? AND ts >= ? ORDER BY ts`).all(symbol, cutoff);
}

// P4A: OI flow history + flip-watcher helpers.
const _insertOif = db.prepare(`
  INSERT INTO oi_flow_history (symbol, ts, score, direction, atm, spot, considered_strikes, reasons_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);
export function saveOiFlowSnap(row) {
  _insertOif.run(
    row.symbol,
    row.ts,
    row.score ?? null,
    row.direction ?? null,
    row.atm ?? null,
    row.spot ?? null,
    row.considered_strikes ?? row.factors?.considered_strikes ?? null,
    row.reasons ? JSON.stringify(row.reasons.slice(0, 8)) : null
  );
}
// Watcher-facing accessor: the last N snapshots ordered newest-first.
export function recentOiFlow(symbol, limit = 3) {
  return db.prepare(
    `SELECT * FROM oi_flow_history WHERE symbol = ? ORDER BY ts DESC LIMIT ?`
  ).all(symbol, limit).map((r) => ({ ...r, reasons: r.reasons_json ? safeJSON(r.reasons_json) : [] }));
}
export function markOiFlipNotified(id) {
  db.prepare(`UPDATE ideas SET oi_flip_notified_at = ? WHERE id = ?`).run(new Date().toISOString(), id);
}

// 2026-07-30: OI-snapshot helpers.
// Semantics:
//   getOpeningOiMap → returns Map(`${strike}-${optionType}` → opening_oi)
//                     for one (underlying, trade_date, expiry) so buildChain
//                     can compute oiChange per leg without N round-trips.
//   saveOpeningOiIfAbsent → INSERT OR IGNORE per leg; primary key skips
//                           existing rows so the FIRST chain build of the
//                           day captures the opening OI and subsequent
//                           builds only compute deltas.
const _selOpeningOi = db.prepare(
  `SELECT strike, option_type, opening_oi FROM oi_snapshot
    WHERE underlying = ? AND trade_date = ? AND expiry = ?`
);
const _insOpeningOi = db.prepare(
  `INSERT OR IGNORE INTO oi_snapshot (underlying, trade_date, expiry, strike, option_type, opening_oi)
   VALUES (?, ?, ?, ?, ?, ?)`
);
export function getOpeningOiMap(underlying, trade_date, expiry) {
  const rows = _selOpeningOi.all(underlying, trade_date, expiry);
  const m = new Map();
  for (const r of rows) m.set(`${r.strike}-${r.option_type}`, r.opening_oi);
  return m;
}
export function saveOpeningOiIfAbsent(underlying, trade_date, expiry, legs) {
  // legs: [{ strike, optionType, oi }]. node:sqlite doesn't expose the
  // better-sqlite3 `db.transaction()` helper, so we just loop the prepared
  // statement. INSERT OR IGNORE keeps it idempotent.
  for (const r of legs) {
    if (r.oi == null || !Number.isFinite(r.oi)) continue;
    _insOpeningOi.run(underlying, trade_date, expiry, r.strike, r.optionType, Math.round(r.oi));
  }
}
// Prune: keep last 7 trading days of snapshots.
export function pruneOiSnapshots(daysToKeep = 7) {
  const cutoff = new Date(Date.now() - daysToKeep * 86400 * 1000).toISOString().slice(0, 10);
  db.prepare(`DELETE FROM oi_snapshot WHERE trade_date < ?`).run(cutoff);
}

// ── P3.V1.1: emit-state + suppression audit ────────────────────────────────
const _getEmitState = db.prepare(
  `SELECT * FROM idea_emit_state WHERE symbol = ? AND trade_type = ?`
);
const _upsertEmitState = db.prepare(`
  INSERT INTO idea_emit_state (symbol, trade_type, last_emit_at, last_emit_spot, last_emit_atr14, last_watchlist_id, last_idea_id)
  VALUES (@symbol, @trade_type, @last_emit_at, @last_emit_spot, @last_emit_atr14, @last_watchlist_id, @last_idea_id)
  ON CONFLICT(symbol, trade_type) DO UPDATE SET
    last_emit_at      = excluded.last_emit_at,
    last_emit_spot    = excluded.last_emit_spot,
    last_emit_atr14   = excluded.last_emit_atr14,
    last_watchlist_id = excluded.last_watchlist_id,
    last_idea_id      = excluded.last_idea_id
`);
export function getEmitState(symbol, trade_type) {
  return _getEmitState.get(symbol, trade_type) || null;
}
export function recordEmitState({ symbol, trade_type, spot, atr14, watchlist_id = null, idea_id = null }) {
  _upsertEmitState.run({
    symbol, trade_type,
    last_emit_at: new Date().toISOString(),
    last_emit_spot: spot,
    last_emit_atr14: atr14 ?? null,
    last_watchlist_id: watchlist_id,
    last_idea_id: idea_id,
  });
}

const _insertSupp = db.prepare(`
  INSERT INTO emit_suppressions (symbol, trade_type, engine, reason, spot, max_pain, detail_json)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`);
export function recordSuppression({ symbol, trade_type = null, engine, reason, spot = null, max_pain = null, detail = null }) {
  _insertSupp.run(symbol, trade_type, engine, reason, spot, max_pain, detail ? JSON.stringify(detail) : null);
}
export function listSuppressions({ hours = 24, limit = 500 } = {}) {
  const cutoff = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  return db.prepare(
    `SELECT * FROM emit_suppressions WHERE created_at >= ? ORDER BY id DESC LIMIT ?`
  ).all(cutoff, limit).map((r) => ({ ...r, detail: r.detail_json ? safeJSON(r.detail_json) : null }));
}

const insertIdea = db.prepare(`
  INSERT INTO ideas (
    created_at, ist_time, symbol, trade_type, direction, spot, confidence,
    stop, target_1, target_2, risk_points,
    strike, leg_symbol, premium_at_emit, delta, theta, iv, oi,
    iv_regime, atm_iv, max_pain, max_pain_bias, pcr,
    reasoning_json, enrichment_json, warnings_json, invalidation
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

const insertScan = db.prepare(`INSERT INTO scans (started_at, finished_at, idea_count, error_count, session_path) VALUES (?, ?, ?, ?, ?)`);

export function saveIdea(idea, istTime) {
  const e = idea.enrichment || {};
  const leg = e.leg || {};
  const info = insertIdea.run(
    new Date().toISOString(),
    istTime || new Date().toISOString(),
    idea.symbol,
    idea.trade_type,
    idea.direction || null,
    idea.spot ?? null,
    idea.confidence ?? null,
    idea.stop ?? null,
    idea.target_1 ?? null,
    idea.target_2 ?? null,
    idea.risk_points ?? null,
    e.pickedStrike ?? null,
    leg.symbol ?? null,
    leg.ltp ?? null,
    leg.delta ?? null,
    leg.theta ?? null,
    leg.iv ?? null,
    leg.oi ?? null,
    e.ivRegime?.label ?? null,
    e.ivRegime?.atmIV ?? null,
    e.maxPain?.strike ?? null,
    e.maxPain?.bias ?? null,
    e.pcr?.value ?? null,
    JSON.stringify(idea.reasoning || []),
    JSON.stringify(e || {}),
    JSON.stringify(idea.warnings || []),
    idea.invalidation ?? null
  );
  // V4: patch in V2 anticipation-engine metadata as a separate UPDATE so we
  // don't churn the wide insertIdea prepared statement's positional list.
  const id = Number(info.lastInsertRowid);
  if (id && (idea.engine_version || idea.entry_context || idea.watchlist_signal_id != null)) {
    db.prepare(
      `UPDATE ideas SET engine_version = ?, watchlist_signal_id = ?, entry_context_json = ? WHERE id = ?`
    ).run(
      idea.engine_version || 'v1',
      idea.watchlist_signal_id ?? idea.entry_context?.watchlist_signal_id ?? null,
      idea.entry_context ? JSON.stringify(idea.entry_context) : null,
      id
    );
  }
  return id;
}

export function saveScan({ startedAt, finishedAt, ideaCount, errorCount, sessionPath }) {
  insertScan.run(startedAt, finishedAt || null, ideaCount || 0, errorCount || 0, sessionPath || null);
}

export function listIdeas({ status, limit = 50, sinceHours = 24 } = {}) {
  const since = new Date(Date.now() - sinceHours * 3600 * 1000).toISOString();
  let q = `SELECT * FROM ideas WHERE created_at >= ?`;
  const params = [since];
  if (status) {
    // Accept a single value or an array — an array becomes IN (?, ?, ?).
    const arr = Array.isArray(status)
      ? status
      : String(status).split(',').map((s) => s.trim()).filter(Boolean);
    if (arr.length === 1) {
      q += ` AND status = ?`;
      params.push(arr[0]);
    } else if (arr.length > 1) {
      q += ` AND status IN (${arr.map(() => '?').join(',')})`;
      params.push(...arr);
    }
  }
  q += ` ORDER BY id DESC LIMIT ?`;
  params.push(limit);
  const rows = db.prepare(q).all(...params);
  return rows.map(decode);
}
export function getIdea(id) {
  const r = db.prepare(`SELECT * FROM ideas WHERE id = ?`).get(id);
  return r ? decode(r) : null;
}

// Most-recent idea (any status) for a (symbol, trade_type) pair — used for
// cooldown checks in the scanner.
export function lastIdeaFor(symbol, trade_type) {
  const r = db.prepare(
    `SELECT id, created_at, status FROM ideas
     WHERE symbol = ? AND trade_type = ?
     ORDER BY id DESC LIMIT 1`
  ).get(symbol, trade_type);
  return r || null;
}

// Quick existence check: is there an *open* idea for this pair? Used by the
// scanner to suppress duplicate emits while the user hasn't acted on the prior.
// Intraday ideas are single-session by design — ignore anything older than
// `maxAgeHours` so a forgotten `open` row can't block the scanner forever.
export function openIdeaExists(symbol, trade_type, { maxAgeHours = 24 } = {}) {
  const cutoff = new Date(Date.now() - maxAgeHours * 3600 * 1000).toISOString();
  const r = db.prepare(
    `SELECT 1 FROM ideas
     WHERE symbol = ? AND trade_type = ? AND status = 'open' AND created_at >= ?
     LIMIT 1`
  ).get(symbol, trade_type, cutoff);
  return !!r;
}

// Open ideas that the V2 watchers need to inspect every 30s. Returns minimal
// fields (no JSON decode) so the poll stays cheap.
export function listOpenIdeasForWatcher() {
  return db.prepare(
    `SELECT id, created_at, symbol, trade_type, spot, stop, target_1, target_2,
            risk_points, leg_symbol, premium_at_emit,
            timestop_notified_at, trail_notified_at, oi_flip_notified_at,
            engine_version, entry_context_json, thesis_invalidated_at
     FROM ideas WHERE status = 'open' ORDER BY id`
  ).all();
}

// P3.V2.3: single-row lookups by id for the thesis-invalidation watcher.
// Kept tight — only the columns the watcher needs to decide status.
export function getFvgZoneById(id) {
  return db.prepare(`SELECT id, symbol, timeframe, direction, top, bottom, status, formed_at, filled_at, invalidated_at, last_price FROM fvg_zones WHERE id = ?`).get(id) || null;
}
export function getOrderBlockById(id) {
  return db.prepare(`SELECT id, symbol, timeframe, direction, top, bottom, displacement_atr, status, formed_at, mitigated_at, broken_at FROM order_blocks WHERE id = ?`).get(id) || null;
}
export function markThesisInvalidated(id, reason) {
  db.prepare(
    `UPDATE ideas SET thesis_invalidated_at = ?, thesis_invalidated_reason = ? WHERE id = ?`
  ).run(new Date().toISOString(), reason, id);
}

// Write the auto-outcome labeler result. Idempotent — re-running overwrites.
// Accepts the rich payload returned by runAutoLabel (V2: includes MFE/MAE,
// near_miss flag, trace JSON, and trail-stop simulation).
export function setAutoLabel(id, payload) {
  const {
    status = null, entered_at = null, outcome_at = null,
    entry_price = null, exit_price = null, error = null,
    mfe_price = null, mfe_at = null, max_favor_pct = null, bars_to_mfe = null,
    mae_price = null, mae_at = null, max_adverse_pct = null, bars_to_mae = null,
    bars_to_outcome = null,
    near_miss = null,
    trace = null,
    trail = null,
    sl_cause = null,           // P3.Future.2: classified only when status='hit_sl'
  } = payload || {};
  db.prepare(`
    UPDATE ideas SET
      auto_label_status         = ?,
      auto_label_entered_at     = ?,
      auto_label_outcome_at     = ?,
      auto_label_run_at         = ?,
      auto_label_entry_price    = ?,
      auto_label_exit_price     = ?,
      auto_label_error          = ?,
      auto_label_mfe_price      = ?,
      auto_label_mfe_at         = ?,
      auto_label_mae_price      = ?,
      auto_label_mae_at         = ?,
      auto_label_max_favor_pct  = ?,
      auto_label_max_adverse_pct= ?,
      auto_label_bars_to_outcome= ?,
      auto_label_bars_to_mfe    = ?,
      auto_label_bars_to_mae    = ?,
      auto_label_near_miss      = ?,
      auto_label_trace_json     = ?,
      auto_label_trail_status   = ?,
      auto_label_trail_at       = ?,
      auto_label_trail_price    = ?,
      auto_label_sl_cause       = ?
    WHERE id = ?
  `).run(
    status, entered_at, outcome_at, new Date().toISOString(), entry_price, exit_price, error,
    mfe_price, mfe_at, mae_price, mae_at, max_favor_pct, max_adverse_pct,
    bars_to_outcome, bars_to_mfe, bars_to_mae,
    near_miss ? 1 : (near_miss === false ? 0 : null),
    trace ? JSON.stringify(trace) : null,
    trail?.status ?? null, trail?.at ?? null, trail?.price ?? null,
    sl_cause,
    id
  );
  return getIdea(id);
}

// P3.Future.2: aggregate SL causes over a window for the dashboard tile.
// Returns rows ordered by count desc; excludes NULL causes (open ideas
// and non-SL outcomes).
export function slCauseSummary({ hours = 168, limit = 10 } = {}) {
  const cutoff = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  return db.prepare(
    `SELECT auto_label_sl_cause AS cause, COUNT(*) AS n,
            ROUND(AVG(auto_label_max_favor_pct), 1) AS avg_mfe,
            ROUND(AVG(auto_label_max_adverse_pct), 1) AS avg_mae,
            ROUND(AVG(auto_label_bars_to_outcome), 1) AS avg_bars
     FROM ideas
     WHERE auto_label_status = 'hit_sl'
       AND auto_label_sl_cause IS NOT NULL
       AND created_at >= ?
     GROUP BY cause
     ORDER BY n DESC
     LIMIT ?`
  ).all(cutoff, limit);
}

export function markTimestopNotified(id) {
  db.prepare(`UPDATE ideas SET timestop_notified_at = ? WHERE id = ?`).run(new Date().toISOString(), id);
}
export function markTrailNotified(id) {
  db.prepare(`UPDATE ideas SET trail_notified_at = ? WHERE id = ?`).run(new Date().toISOString(), id);
}
export function markPartialBookNotified(id) {
  db.prepare(`UPDATE ideas SET partial_book_notified_at = ? WHERE id = ?`).run(new Date().toISOString(), id);
}
// Close an idea with a reason tag (called from inline toast buttons).
// status = 'followed' | 'hit_t1' | 'hit_t2' | 'hit_stop' | 'dismissed'
// reason = 'trail_break' | 'time_stop' | 'partial_book' | 'manual'
export function closeIdeaWithReason(id, status, reason) {
  const allowed = ['followed', 'dismissed', 'hit_t1', 'hit_t2', 'hit_stop'];
  if (!allowed.includes(status)) throw new Error('bad status');
  const ts = new Date().toISOString();
  const sets = [`status = ?`, `exit_reason = ?`];
  const params = [status, reason];
  if (status === 'followed')   { sets.push(`followed_at = ?`); params.push(ts); }
  if (status === 'hit_t1')     { sets.push(`hit_t1_at = ?`); params.push(ts); }
  if (status === 'hit_t2')     { sets.push(`hit_t2_at = ?`); params.push(ts); }
  if (status === 'hit_stop')   { sets.push(`hit_stop_at = ?`); params.push(ts); }
  if (status === 'dismissed')  { sets.push(`dismissed_at = ?`); params.push(ts); }
  params.push(id);
  db.prepare(`UPDATE ideas SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return getIdea(id);
}
export function updateIdeaStatus(id, status, extra = {}) {
  const allowed = ['open', 'followed', 'dismissed', 'hit_t1', 'hit_t2', 'hit_stop', 'expired'];
  if (!allowed.includes(status)) throw new Error('bad status');
  const ts = new Date().toISOString();
  const sets = [`status = ?`];
  const params = [status];
  if (status === 'followed')  { sets.push(`followed_at = ?`);  params.push(ts); }
  if (status === 'hit_t1')    { sets.push(`hit_t1_at = ?`);    params.push(ts); }
  if (status === 'hit_t2')    { sets.push(`hit_t2_at = ?`);    params.push(ts); }
  if (status === 'hit_stop')  { sets.push(`hit_stop_at = ?`);  params.push(ts); }
  if (status === 'dismissed') { sets.push(`dismissed_at = ?`); params.push(ts); }
  if (extra.notes != null) { sets.push(`notes = ?`); params.push(extra.notes); }
  params.push(id);
  db.prepare(`UPDATE ideas SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  return getIdea(id);
}
// Telegram send bookkeeping for SQLite ideas.
// Returns { sentAt, count, messageId } from current row, or null if idea not found.
export function getTelegramSendInfo(id) {
  const r = db.prepare(`
    SELECT telegram_sent_at, telegram_send_count, telegram_message_id,
           telegram_first_message_id, telegram_first_chat_id
      FROM ideas WHERE id = ?
  `).get(id);
  if (!r) return null;
  return {
    sentAt: r.telegram_sent_at,
    count: r.telegram_send_count || 0,
    messageId: r.telegram_message_id,
    firstMessageId: r.telegram_first_message_id,
    firstChatId: r.telegram_first_chat_id,
  };
}
export function recordTelegramSend(id, messageId, ts, chatId) {
  // First successful send: capture message_id + chat_id (never overwritten).
  // Subsequent sends just update the "latest" columns + increment the counter.
  const stmt = db.prepare(`
    UPDATE ideas SET
      telegram_sent_at = ?,
      telegram_message_id = ?,
      telegram_send_count = COALESCE(telegram_send_count, 0) + 1,
      telegram_first_message_id = COALESCE(telegram_first_message_id, ?),
      telegram_first_chat_id    = COALESCE(telegram_first_chat_id, ?)
    WHERE id = ?
  `);
  return stmt.run(
    ts || new Date().toISOString(),
    messageId ?? null,
    messageId ?? null,
    chatId ?? null,
    id
  );
}

export function setIdeaQty(id, qtyLots) {
  const q = Math.max(0, Math.floor(Number(qtyLots) || 1));
  db.prepare('UPDATE ideas SET qty_lots = ? WHERE id = ?').run(q, id);
  return getIdea(id);
}

export function todayCounts() {
  const today = new Date().toISOString().slice(0, 10);
  const c = db.prepare(`SELECT
    COUNT(*) AS ideas,
    SUM(CASE WHEN status = 'hit_t1' OR status = 'hit_t2' THEN 1 ELSE 0 END) AS wins,
    SUM(CASE WHEN status = 'hit_stop' THEN 1 ELSE 0 END) AS losses
    FROM ideas WHERE created_at LIKE ?`).get(today + '%');
  const s = db.prepare(`SELECT COUNT(*) AS scans, SUM(error_count) AS errors FROM scans WHERE started_at LIKE ?`).get(today + '%');
  return { ideas: c.ideas || 0, wins: c.wins || 0, losses: c.losses || 0, scans: s.scans || 0, errors: s.errors || 0 };
}

function decode(r) {
  return {
    ...r,
    reasoning: safeJSON(r.reasoning_json) || [],
    warnings: safeJSON(r.warnings_json) || [],
    enrichment: safeJSON(r.enrichment_json) || {},
    auto_label_trace: safeJSON(r.auto_label_trace_json),
    entry_context: safeJSON(r.entry_context_json),
  };
}
function safeJSON(s) { try { return JSON.parse(s); } catch { return null; } }

// ─────────────────────────────────────────────────────────────────────
// Server-side settings store (app_settings key/value table).
// Values are JSON-serialised so bools / numbers / objects all round-trip.
// ─────────────────────────────────────────────────────────────────────
export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return row.value; }
}
export function setSetting(key, value) {
  const v = JSON.stringify(value);
  db.prepare(`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, v);
  return value;
}
export function getAllSettings() {
  const rows = db.prepare('SELECT key, value, updated_at FROM app_settings').all();
  const out = {};
  for (const r of rows) {
    try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = r.value; }
  }
  return out;
}
