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
  insertIdea.run(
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
            timestop_notified_at, trail_notified_at
     FROM ideas WHERE status = 'open' ORDER BY id`
  ).all();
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
      auto_label_trail_price    = ?
    WHERE id = ?
  `).run(
    status, entered_at, outcome_at, new Date().toISOString(), entry_price, exit_price, error,
    mfe_price, mfe_at, mae_price, mae_at, max_favor_pct, max_adverse_pct,
    bars_to_outcome, bars_to_mfe, bars_to_mae,
    near_miss ? 1 : (near_miss === false ? 0 : null),
    trace ? JSON.stringify(trace) : null,
    trail?.status ?? null, trail?.at ?? null, trail?.price ?? null,
    id
  );
  return getIdea(id);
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
