// Core sync: SQLite ideas → Postgres ideas.
// Idempotent UPSERT; safe to run multiple times.
// Used by both manual button and cron.

import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './pool.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SQLITE_PATH = join(__dirname, '..', '..', 'data', 'trading-flow.db');

// Validate JSON string and return it as-is (or null if invalid/empty).
// pg requires JSONB params to arrive as JSON-text strings, not JS objects.
function asJSONB(s) {
  if (s == null || s === '') return null;
  try { JSON.parse(s); return s; } catch { return null; }
}

const UPSERT_SQL = `
  INSERT INTO ideas (
    id, created_at, ist_time, symbol, trade_type, direction, spot, confidence,
    stop, target_1, target_2, risk_points, strike, leg_symbol, premium_at_emit,
    delta, theta, iv, oi, iv_regime, atm_iv, max_pain, max_pain_bias, pcr,
    reasoning, enrichment, warnings, invalidation, status,
    followed_at, hit_t1_at, hit_t2_at, hit_stop_at, dismissed_at, notes,
    telegram_sent_at, telegram_message_id, telegram_send_count,
    auto_label_status, auto_label_entered_at, auto_label_outcome_at,
    auto_label_run_at, auto_label_entry_price, auto_label_exit_price, auto_label_error,
    timestop_notified_at, trail_notified_at,
    -- V2 MFE/MAE/near-miss/trace + trail-stop sim
    auto_label_mfe_price, auto_label_mfe_at, auto_label_mae_price, auto_label_mae_at,
    auto_label_max_favor_pct, auto_label_max_adverse_pct,
    auto_label_bars_to_outcome, auto_label_bars_to_mfe, auto_label_bars_to_mae,
    auto_label_near_miss, auto_label_trace,
    auto_label_trail_status, auto_label_trail_at, auto_label_trail_price,
    partial_book_notified_at, exit_reason,
    telegram_first_message_id, telegram_first_chat_id,
    auto_label_sl_cause,
    -- v11: V2 anticipation-engine metadata + P4A watcher stamp
    engine_version, watchlist_signal_id, entry_context,
    thesis_invalidated_at, thesis_invalidated_reason,
    oi_flip_notified_at,
    updated_at
  ) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8,
    $9, $10, $11, $12, $13, $14, $15,
    $16, $17, $18, $19, $20, $21, $22, $23, $24,
    $25, $26, $27, $28, $29,
    $30, $31, $32, $33, $34, $35,
    $36, $37, $38,
    $39, $40, $41,
    $42, $43, $44, $45,
    $46, $47,
    $48, $49, $50, $51, $52, $53, $54, $55, $56, $57, $58, $59, $60, $61,
    $62, $63,
    $64, $65,
    $66,
    $67, $68, $69, $70, $71, $72,
    now()
  )
  ON CONFLICT (id) DO UPDATE SET
    status = EXCLUDED.status,
    followed_at = EXCLUDED.followed_at,
    hit_t1_at = EXCLUDED.hit_t1_at,
    hit_t2_at = EXCLUDED.hit_t2_at,
    hit_stop_at = EXCLUDED.hit_stop_at,
    dismissed_at = EXCLUDED.dismissed_at,
    notes = EXCLUDED.notes,
    telegram_sent_at = GREATEST(ideas.telegram_sent_at, EXCLUDED.telegram_sent_at),
    telegram_message_id = COALESCE(EXCLUDED.telegram_message_id, ideas.telegram_message_id),
    telegram_send_count = GREATEST(ideas.telegram_send_count, EXCLUDED.telegram_send_count),
    auto_label_status      = COALESCE(EXCLUDED.auto_label_status,      ideas.auto_label_status),
    auto_label_entered_at  = COALESCE(EXCLUDED.auto_label_entered_at,  ideas.auto_label_entered_at),
    auto_label_outcome_at  = COALESCE(EXCLUDED.auto_label_outcome_at,  ideas.auto_label_outcome_at),
    auto_label_run_at      = GREATEST(ideas.auto_label_run_at, EXCLUDED.auto_label_run_at),
    auto_label_entry_price = COALESCE(EXCLUDED.auto_label_entry_price, ideas.auto_label_entry_price),
    auto_label_exit_price  = COALESCE(EXCLUDED.auto_label_exit_price,  ideas.auto_label_exit_price),
    auto_label_error       = EXCLUDED.auto_label_error,
    timestop_notified_at   = GREATEST(ideas.timestop_notified_at, EXCLUDED.timestop_notified_at),
    trail_notified_at      = GREATEST(ideas.trail_notified_at,    EXCLUDED.trail_notified_at),
    auto_label_mfe_price       = COALESCE(EXCLUDED.auto_label_mfe_price, ideas.auto_label_mfe_price),
    auto_label_mfe_at          = COALESCE(EXCLUDED.auto_label_mfe_at, ideas.auto_label_mfe_at),
    auto_label_mae_price       = COALESCE(EXCLUDED.auto_label_mae_price, ideas.auto_label_mae_price),
    auto_label_mae_at          = COALESCE(EXCLUDED.auto_label_mae_at, ideas.auto_label_mae_at),
    auto_label_max_favor_pct   = COALESCE(EXCLUDED.auto_label_max_favor_pct, ideas.auto_label_max_favor_pct),
    auto_label_max_adverse_pct = COALESCE(EXCLUDED.auto_label_max_adverse_pct, ideas.auto_label_max_adverse_pct),
    auto_label_bars_to_outcome = COALESCE(EXCLUDED.auto_label_bars_to_outcome, ideas.auto_label_bars_to_outcome),
    auto_label_bars_to_mfe     = COALESCE(EXCLUDED.auto_label_bars_to_mfe, ideas.auto_label_bars_to_mfe),
    auto_label_bars_to_mae     = COALESCE(EXCLUDED.auto_label_bars_to_mae, ideas.auto_label_bars_to_mae),
    auto_label_near_miss       = COALESCE(EXCLUDED.auto_label_near_miss, ideas.auto_label_near_miss),
    auto_label_trace           = COALESCE(EXCLUDED.auto_label_trace, ideas.auto_label_trace),
    auto_label_trail_status    = COALESCE(EXCLUDED.auto_label_trail_status, ideas.auto_label_trail_status),
    auto_label_trail_at        = COALESCE(EXCLUDED.auto_label_trail_at, ideas.auto_label_trail_at),
    auto_label_trail_price     = COALESCE(EXCLUDED.auto_label_trail_price, ideas.auto_label_trail_price),
    partial_book_notified_at   = GREATEST(ideas.partial_book_notified_at, EXCLUDED.partial_book_notified_at),
    exit_reason                = COALESCE(EXCLUDED.exit_reason, ideas.exit_reason),
    telegram_first_message_id  = COALESCE(ideas.telegram_first_message_id, EXCLUDED.telegram_first_message_id),
    telegram_first_chat_id     = COALESCE(ideas.telegram_first_chat_id,    EXCLUDED.telegram_first_chat_id),
    auto_label_sl_cause        = COALESCE(EXCLUDED.auto_label_sl_cause,    ideas.auto_label_sl_cause),
    engine_version             = COALESCE(EXCLUDED.engine_version,         ideas.engine_version),
    watchlist_signal_id        = COALESCE(EXCLUDED.watchlist_signal_id,    ideas.watchlist_signal_id),
    entry_context              = COALESCE(EXCLUDED.entry_context,          ideas.entry_context),
    thesis_invalidated_at      = COALESCE(EXCLUDED.thesis_invalidated_at,  ideas.thesis_invalidated_at),
    thesis_invalidated_reason  = COALESCE(EXCLUDED.thesis_invalidated_reason, ideas.thesis_invalidated_reason),
    oi_flip_notified_at        = GREATEST(ideas.oi_flip_notified_at, EXCLUDED.oi_flip_notified_at),
    updated_at = now()
  RETURNING (xmax = 0) AS inserted
`;

function rowToParams(r) {
  return [
    r.id, r.created_at, r.ist_time, r.symbol, r.trade_type, r.direction, r.spot, r.confidence,
    r.stop, r.target_1, r.target_2, r.risk_points, r.strike, r.leg_symbol, r.premium_at_emit,
    r.delta, r.theta, r.iv, r.oi, r.iv_regime, r.atm_iv, r.max_pain, r.max_pain_bias, r.pcr,
    asJSONB(r.reasoning_json), asJSONB(r.enrichment_json), asJSONB(r.warnings_json),
    r.invalidation, r.status,
    r.followed_at, r.hit_t1_at, r.hit_t2_at, r.hit_stop_at, r.dismissed_at, r.notes,
    r.telegram_sent_at, r.telegram_message_id, r.telegram_send_count || 0,
    r.auto_label_status, r.auto_label_entered_at, r.auto_label_outcome_at,
    r.auto_label_run_at, r.auto_label_entry_price, r.auto_label_exit_price, r.auto_label_error,
    r.timestop_notified_at, r.trail_notified_at,
    r.auto_label_mfe_price, r.auto_label_mfe_at, r.auto_label_mae_price, r.auto_label_mae_at,
    r.auto_label_max_favor_pct, r.auto_label_max_adverse_pct,
    r.auto_label_bars_to_outcome, r.auto_label_bars_to_mfe, r.auto_label_bars_to_mae,
    // sqlite stores boolean as 0/1; coerce to actual boolean for pg or null
    r.auto_label_near_miss == null ? null : !!r.auto_label_near_miss,
    asJSONB(r.auto_label_trace_json),
    r.auto_label_trail_status, r.auto_label_trail_at, r.auto_label_trail_price,
    r.partial_book_notified_at, r.exit_reason,
    r.telegram_first_message_id, r.telegram_first_chat_id,
    r.auto_label_sl_cause,
    // v11: V2 anticipation-engine metadata
    r.engine_version,
    r.watchlist_signal_id,
    asJSONB(r.entry_context_json),   // SQLite name has _json suffix; Postgres column is 'entry_context'
    r.thesis_invalidated_at,
    r.thesis_invalidated_reason,
    r.oi_flip_notified_at,
  ];
}

// Pull all SQLite ideas matching the filter and upsert into Postgres.
// opts.scope:
//   'all'       — every row in SQLite (used by migrate-existing)
//   'today'     — created today IST (used by daily cron and manual button)
//   'updated'   — created today OR has any updated_at-equivalent timestamp >= since
export async function runSync({ trigger = 'manual', scope = 'today' } = {}) {
  const t0 = Date.now();
  const sqlite = new DatabaseSync(SQLITE_PATH);
  let inserted = 0;
  let updated = 0;
  let unchanged = 0;
  let status = 'ok';
  let error = null;

  try {
    let rows;
    if (scope === 'all') {
      rows = sqlite.prepare(`SELECT * FROM ideas ORDER BY id`).all();
    } else {
      // 'today' or 'updated': today IST or status-changed today
      // Convert to IST date: subtract 5.5h from now, take YYYY-MM-DD
      const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
      const istDate = istNow.toISOString().slice(0, 10);
      rows = sqlite.prepare(`
        SELECT * FROM ideas
        WHERE substr(created_at, 1, 10) = ?
           OR substr(followed_at, 1, 10) = ?
           OR substr(hit_t1_at, 1, 10) = ?
           OR substr(hit_t2_at, 1, 10) = ?
           OR substr(hit_stop_at, 1, 10) = ?
           OR substr(dismissed_at, 1, 10) = ?
           OR substr(auto_label_run_at, 1, 10) = ?
           OR substr(timestop_notified_at, 1, 10) = ?
           OR substr(trail_notified_at, 1, 10) = ?
        ORDER BY id
      `).all(istDate, istDate, istDate, istDate, istDate, istDate, istDate, istDate, istDate);
    }

    for (const r of rows) {
      const params = rowToParams(r);
      const res = await pool.query(UPSERT_SQL, params);
      if (res.rows[0].inserted) inserted++;
      else updated++;
    }
  } catch (e) {
    status = 'failed';
    error = e.message;
  } finally {
    sqlite.close();
  }

  const duration_ms = Date.now() - t0;

  try {
    await pool.query(
      `INSERT INTO sync_log (trigger, duration_ms, ideas_inserted, ideas_updated, ideas_unchanged, status, error)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [trigger, duration_ms, inserted, updated, unchanged, status, error]
    );
  } catch (e) {
    // best-effort log; don't fail the whole sync
    process.stderr.write(`[sync] failed to write sync_log: ${e.message}\n`);
  }

  // Field names match the sync_log table + /health endpoint so the frontend
  // can use the same shape regardless of which API it called.
  return {
    trigger,
    duration_ms,
    ideas_inserted: inserted,
    ideas_updated: updated,
    ideas_unchanged: unchanged,
    status,
    error,
  };
}

export async function getLastSync() {
  const r = await pool.query(`SELECT * FROM sync_log ORDER BY run_at DESC LIMIT 1`);
  return r.rows[0] || null;
}
