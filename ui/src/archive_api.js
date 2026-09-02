// Express router that mounts the 5 archive endpoints under /api/archive.
// Imported by ui/src/server.js and mounted via app.use().

import express from 'express';
import { pool, ping } from '../../archive/src/pool.js';
import { runSync, getLastSync } from '../../archive/src/sync.js';
import { updateIdeaStatus as sqliteUpdateStatus, getIdea as sqliteGetIdea, db as sqliteDB, recordTelegramSend as sqliteRecordTelegramSend, setAutoLabel as sqliteSetAutoLabel, getTelegramSendInfo as sqliteGetTelegramSendInfo } from './db.js';
import { sendIdeaNotification, sendIdeaAlert, isConfigured as isTelegramConfigured } from './telegram.js';
import { runAutoLabel } from './auto_label.js';

// Send a threaded "outcome" reply to the original Telegram idea message when
// a status transition happens through the archive endpoints. Silent no-op if
// the idea was never sent to Telegram (nothing to reply to).
function _outcomeKindForStatus(status) {
  switch (status) {
    case 'hit_t1':    return 'outcome_t1';
    case 'hit_t2':    return 'outcome_t2';
    case 'hit_stop':  return 'outcome_sl';
    case 'followed':  return 'outcome_followed';
    case 'dismissed': return 'outcome_dismissed';
    default: return null;
  }
}
async function _maybeSendTgOutcome(idea, status) {
  if (!idea || !status) return;
  if (!isTelegramConfigured()) return;
  const send = sqliteGetTelegramSendInfo(idea.id);
  if (!send || !send.firstMessageId) return;
  const kind = _outcomeKindForStatus(status);
  if (!kind) return;
  try {
    await sendIdeaAlert({
      idea, kind, data: { manual_status: status },
      replyTo: send.firstMessageId,
      chatId: send.firstChatId,
    });
  } catch (e) {
    process.stderr.write(`[archive-tg-outcome] ${idea.id} ${status}: ${e.message}\n`);
  }
}

export function buildArchiveRouter() {
  const router = express.Router();

  // ---- POST /api/archive/sync — manual button + cron call here ----
  // Simple rate limit: max 1 invocation per 10s
  let lastSyncStart = 0;
  router.post('/sync', async (req, res) => {
    const now = Date.now();
    if (now - lastSyncStart < 10000) {
      return res.status(429).json({ error: 'sync started recently, try again in a few seconds' });
    }
    lastSyncStart = now;
    const trigger = req.body?.trigger || 'manual';
    const scope = req.body?.scope || 'today';
    try {
      const result = await runSync({ trigger, scope });
      res.json(result);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ---- GET /api/archive/health — used by dashboard down-banner ----
  router.get('/health', async (_req, res) => {
    try {
      const r = await ping();
      const last = await getLastSync();
      res.json({ ok: r.ok, latencyMs: r.latencyMs, lastSync: last });
    } catch (e) {
      res.status(503).json({ ok: false, error: e.message });
    }
  });

  // ---- GET /api/archive/ideas — history tab list ----
  // Query params:
  //   from=YYYY-MM-DD (created_at >= from)
  //   to=YYYY-MM-DD   (created_at <= to+1d)
  //   status=open,followed,...  (comma-separated; default: all)
  //   symbol=NIFTY|BANKNIFTY|SENSEX (optional)
  //   trade=CE_buy|PE_buy   (optional)
  //   excludeToday=1 (default: 1 — exclude today's calendar IST)
  router.get('/ideas', async (req, res) => {
    try {
      const conds = [];
      const params = [];
      let p = 1;
      if (req.query.from) { conds.push(`created_at >= $${p++}::date`); params.push(req.query.from); }
      if (req.query.to)   { conds.push(`created_at <  ($${p++}::date + interval '1 day')`); params.push(req.query.to); }
      if (req.query.status) {
        const statuses = String(req.query.status).split(',').map((s) => s.trim()).filter(Boolean);
        if (statuses.length) {
          conds.push(`status = ANY($${p++}::text[])`);
          params.push(statuses);
        }
      }
      if (req.query.symbol) {
        conds.push(`symbol ILIKE '%' || $${p++} || '%'`);
        params.push(req.query.symbol);
      }
      if (req.query.trade) {
        conds.push(`trade_type = $${p++}`);
        params.push(req.query.trade);
      }
      if (req.query.confidence) {
        // Comma-separated multi-select; usually 1-3 of: High, Medium, Low
        const levels = String(req.query.confidence).split(',').map((s) => s.trim()).filter(Boolean);
        if (levels.length) {
          conds.push(`confidence = ANY($${p++}::text[])`);
          params.push(levels);
        }
      }
      if (req.query.excludeToday === '1') {
        // Opt-in: hide today's IST calendar date
        const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
        const istDate = istNow.toISOString().slice(0, 10);
        conds.push(`(created_at AT TIME ZONE 'Asia/Kolkata')::date < $${p++}::date`);
        params.push(istDate);
      }
      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const limit = Math.min(Number(req.query.limit || 500), 2000);
      const sql = `SELECT * FROM ideas ${where} ORDER BY created_at DESC LIMIT ${limit}`;
      const r = await pool.query(sql, params);
      res.json({ ideas: r.rows, count: r.rows.length });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ---- PATCH /api/archive/ideas/:id — update status / notes ----
  // Dual-write: Postgres first, then SQLite mirror.
  router.patch('/ideas/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'bad id' });
    const allowed = ['open', 'followed', 'dismissed', 'hit_t1', 'hit_t2', 'hit_stop', 'expired'];
    const { status, notes } = req.body || {};
    if (status != null && !allowed.includes(status)) {
      return res.status(400).json({ error: 'bad status' });
    }
    try {
      const sets = [];
      const params = [];
      let p = 1;
      const now = new Date().toISOString();
      if (status != null) {
        sets.push(`status = $${p++}`); params.push(status);
        if (status === 'followed')   { sets.push(`followed_at = $${p++}`);   params.push(now); }
        if (status === 'hit_t1')     { sets.push(`hit_t1_at = $${p++}`);     params.push(now); }
        if (status === 'hit_t2')     { sets.push(`hit_t2_at = $${p++}`);     params.push(now); }
        if (status === 'hit_stop')   { sets.push(`hit_stop_at = $${p++}`);   params.push(now); }
        if (status === 'dismissed')  { sets.push(`dismissed_at = $${p++}`);  params.push(now); }
      }
      if (notes != null) { sets.push(`notes = $${p++}`); params.push(notes); }
      if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
      sets.push(`updated_at = now()`);
      params.push(id);
      const sql = `UPDATE ideas SET ${sets.join(', ')} WHERE id = $${p} RETURNING *`;
      const pg = await pool.query(sql, params);
      if (!pg.rowCount) return res.status(404).json({ error: 'idea not found in archive' });

      // Mirror to SQLite (best-effort; row may not exist if archived-only)
      try {
        if (sqliteGetIdea(id)) {
          if (status != null) {
            sqliteUpdateStatus(id, status, notes != null ? { notes } : {});
          } else if (notes != null) {
            sqliteDB.prepare('UPDATE ideas SET notes = ? WHERE id = ?').run(notes, id);
          }
        }
      } catch (e) {
        process.stderr.write(`[archive] sqlite mirror failed (non-fatal): ${e.message}\n`);
      }

      // Thread outcome to the original Telegram idea message (fire-and-forget)
      if (status != null) {
        _maybeSendTgOutcome(pg.rows[0], status).catch(() => { /* non-fatal */ });
      }

      res.json({ idea: pg.rows[0] });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ---- POST /api/archive/ideas/:id/send-telegram ----
  // Sends the archived idea to Telegram. Authoritative DB is Postgres here;
  // SQLite is mirrored best-effort. Confirmation flow mirrors the dashboard endpoint.
  router.post('/ideas/:id/send-telegram', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'bad id' });
    if (!isTelegramConfigured()) return res.status(503).json({ error: 'telegram not configured' });

    try {
      const r0 = await pool.query(
        `SELECT * FROM ideas WHERE id = $1`, [id]
      );
      if (!r0.rowCount) return res.status(404).json({ error: 'idea not found in archive' });
      const row = r0.rows[0];

      if ((row.telegram_send_count || 0) > 0 && !req.body?.confirm) {
        return res.status(409).json({
          alreadySent: true,
          sentAt: row.telegram_sent_at,
          count: row.telegram_send_count,
          messageId: row.telegram_message_id,
        });
      }

      // pg returns JSONB as parsed objects → safe to hand directly to formatter.
      const idea = {
        ...row,
        reasoning: row.reasoning || [],
        warnings: row.warnings || [],
        enrichment: row.enrichment || {},
      };

      const tg = await sendIdeaNotification(idea);
      if (!tg.ok) return res.status(502).json({ error: `telegram: ${tg.reason}` });

      const ts = new Date().toISOString();
      const upd = await pool.query(`
        UPDATE ideas SET
          telegram_sent_at = $1,
          telegram_message_id = $2,
          telegram_send_count = COALESCE(telegram_send_count, 0) + 1,
          telegram_first_message_id = COALESCE(telegram_first_message_id, $2),
          telegram_first_chat_id    = COALESCE(telegram_first_chat_id,    $4),
          updated_at = now()
        WHERE id = $3
        RETURNING telegram_send_count
      `, [ts, tg.message_id ?? null, id, tg.chat_id ?? null]);

      // Mirror to SQLite if the row exists there.
      try {
        if (sqliteGetIdea(id)) sqliteRecordTelegramSend(id, tg.message_id, ts, tg.chat_id);
      } catch (e) {
        process.stderr.write(`[archive] sqlite tg-mirror failed (non-fatal): ${e.message}\n`);
      }

      res.json({
        sent: true,
        message_id: tg.message_id,
        sent_at: ts,
        count: upd.rows[0]?.telegram_send_count || 1,
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ---- POST /api/archive/ideas/:id/auto-label — V2 counterfactual labeler ----
  // Loads the idea from Postgres archive (which has the enrichment JSONB),
  // runs the option-leg 1m candle walker, persists the result to both
  // Postgres AND SQLite (best-effort) so the next sync stays consistent.
  router.post('/ideas/:id/auto-label', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'bad id' });
    try {
      const r = await pool.query(`SELECT * FROM ideas WHERE id = $1`, [id]);
      if (!r.rowCount) return res.status(404).json({ error: 'idea not found in archive' });
      const idea = r.rows[0];
      // pg JSONB columns are already parsed for us
      const result = await runAutoLabel(idea);
      const runAt = new Date().toISOString();
      const upd = await pool.query(`
        UPDATE ideas SET
          auto_label_status         = $1,
          auto_label_entered_at     = $2,
          auto_label_outcome_at     = $3,
          auto_label_run_at         = $4,
          auto_label_entry_price    = $5,
          auto_label_exit_price     = $6,
          auto_label_error          = NULL,
          auto_label_mfe_price      = $7,
          auto_label_mfe_at         = $8,
          auto_label_mae_price      = $9,
          auto_label_mae_at         = $10,
          auto_label_max_favor_pct  = $11,
          auto_label_max_adverse_pct= $12,
          auto_label_bars_to_outcome= $13,
          auto_label_bars_to_mfe    = $14,
          auto_label_bars_to_mae    = $15,
          auto_label_near_miss      = $16,
          auto_label_trace          = $17,
          auto_label_trail_status   = $18,
          auto_label_trail_at       = $19,
          auto_label_trail_price    = $20,
          updated_at = now()
        WHERE id = $21
        RETURNING *
      `, [
        result.status, result.entered_at, result.outcome_at, runAt, result.entry_price, result.exit_price,
        result.mfe_price, result.mfe_at, result.mae_price, result.mae_at,
        result.max_favor_pct, result.max_adverse_pct,
        result.bars_to_outcome, result.bars_to_mfe, result.bars_to_mae,
        result.near_miss,
        result.trace ? JSON.stringify(result.trace) : null,
        result.trail?.status || null, result.trail?.at || null, result.trail?.price || null,
        id,
      ]);
      // Mirror to SQLite if the row exists there
      try {
        if (sqliteGetIdea(id)) sqliteSetAutoLabel(id, result);
      } catch (e) {
        process.stderr.write(`[archive] sqlite mirror (auto-label) failed (non-fatal): ${e.message}\n`);
      }
      res.json({ ok: true, idea: upd.rows[0], result });
    } catch (e) {
      // Record the error in Postgres so the UI can surface it
      try {
        await pool.query(`UPDATE ideas SET auto_label_error = $1, auto_label_run_at = now(), updated_at = now() WHERE id = $2`, [e.message, id]);
      } catch { /* swallow */ }
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  // ---- GET /api/archive/summary — stats for history-tab header ----
  // Accepts the SAME filter params as /ideas so the insight boxes always track
  // the visible table: from, to, status, symbol, trade, confidence, excludeToday.
  router.get('/summary', async (req, res) => {
    try {
      const from = req.query.from || null;
      const to = req.query.to || null;
      const conds = [];
      const params = [];
      let p = 1;
      if (from) { conds.push(`created_at >= $${p++}::date`); params.push(from); }
      if (to)   { conds.push(`created_at < ($${p++}::date + interval '1 day')`); params.push(to); }
      if (req.query.status) {
        const statuses = String(req.query.status).split(',').map((s) => s.trim()).filter(Boolean);
        if (statuses.length) { conds.push(`status = ANY($${p++}::text[])`); params.push(statuses); }
      }
      if (req.query.symbol) {
        conds.push(`symbol ILIKE '%' || $${p++} || '%'`);
        params.push(req.query.symbol);
      }
      if (req.query.trade) {
        conds.push(`trade_type = $${p++}`);
        params.push(req.query.trade);
      }
      if (req.query.confidence) {
        const levels = String(req.query.confidence).split(',').map((s) => s.trim()).filter(Boolean);
        if (levels.length) { conds.push(`confidence = ANY($${p++}::text[])`); params.push(levels); }
      }
      // opt-in: exclude today
      if (req.query.excludeToday === '1') {
        const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
        const istDate = istNow.toISOString().slice(0, 10);
        conds.push(`(created_at AT TIME ZONE 'Asia/Kolkata')::date < $${p++}::date`);
        params.push(istDate);
      }
      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const sql = `
        SELECT
          COUNT(*)::int                                            AS total,
          COUNT(*) FILTER (WHERE status='followed')::int           AS followed,
          COUNT(*) FILTER (WHERE status='dismissed')::int          AS dismissed,
          COUNT(*) FILTER (WHERE status='open')::int               AS open,
          COUNT(*) FILTER (WHERE status='hit_t1')::int             AS hit_t1,
          COUNT(*) FILTER (WHERE status='hit_t2')::int             AS hit_t2,
          COUNT(*) FILTER (WHERE status='hit_stop')::int           AS hit_stop,
          COUNT(*) FILTER (WHERE status IN ('hit_t1','hit_t2'))::int AS wins,
          COUNT(*) FILTER (WHERE status='hit_stop')::int            AS losses,
          -- V2 auto-label counts (independent of user-marked status)
          COUNT(*) FILTER (WHERE auto_label_run_at IS NOT NULL)::int                  AS auto_labelled,
          COUNT(*) FILTER (WHERE auto_label_status='hit_t1')::int                     AS auto_hit_t1,
          COUNT(*) FILTER (WHERE auto_label_status='hit_t2')::int                     AS auto_hit_t2,
          COUNT(*) FILTER (WHERE auto_label_status='hit_sl')::int                     AS auto_hit_sl,
          COUNT(*) FILTER (WHERE auto_label_status='expired')::int                    AS auto_expired,
          COUNT(*) FILTER (WHERE auto_label_status='never_triggered')::int            AS auto_never_triggered,
          COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2'))::int       AS auto_wins,
          COUNT(*) FILTER (WHERE auto_label_status='hit_sl')::int                     AS auto_losses,
          -- V2 trade-flow insights (MFE / MAE / near-miss / timing)
          AVG(auto_label_max_favor_pct)   FILTER (WHERE auto_label_max_favor_pct IS NOT NULL)   AS avg_mfe_pct,
          AVG(auto_label_max_adverse_pct) FILTER (WHERE auto_label_max_adverse_pct IS NOT NULL) AS avg_mae_pct,
          COUNT(*) FILTER (WHERE auto_label_near_miss = TRUE)::int                              AS near_misses,
          AVG(auto_label_bars_to_outcome) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2')) AS avg_win_minutes,
          AVG(auto_label_bars_to_outcome) FILTER (WHERE auto_label_status = 'hit_sl')             AS avg_loss_minutes,
          -- T2 capture rate: of trades that reached T1, how many continued to T2?
          (CASE WHEN COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2')) > 0
                THEN ROUND(100.0 * COUNT(*) FILTER (WHERE auto_label_status = 'hit_t2')
                           / COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2')), 1)
                ELSE NULL END)::numeric AS t2_capture_pct,
          -- Trail-stop simulation comparison
          COUNT(*) FILTER (WHERE auto_label_trail_status IN ('hit_t1','hit_t2','rode_to_outcome') AND auto_label_status = 'hit_sl')::int AS trail_would_have_won,
          COUNT(*) FILTER (WHERE auto_label_trail_status = 'hit_trail' AND auto_label_status IN ('hit_t1','hit_t2'))::int                AS trail_would_have_lost
        FROM ideas ${where}
      `;
      const r = await pool.query(sql, params);
      const s = r.rows[0];
      const closed = s.wins + s.losses;
      s.win_rate_pct = closed ? +((s.wins / closed) * 100).toFixed(1) : null;
      // Auto-label win rate excludes never_triggered + expired (they're not closed positions)
      const autoClosed = s.auto_wins + s.auto_losses;
      s.auto_win_rate_pct = autoClosed ? +((s.auto_wins / autoClosed) * 100).toFixed(1) : null;
      // Round the AVG numerics for cleaner JSON
      s.avg_mfe_pct       = s.avg_mfe_pct       != null ? +(+s.avg_mfe_pct).toFixed(1)       : null;
      s.avg_mae_pct       = s.avg_mae_pct       != null ? +(+s.avg_mae_pct).toFixed(1)       : null;
      s.avg_win_minutes   = s.avg_win_minutes   != null ? Math.round(+s.avg_win_minutes)   : null;
      s.avg_loss_minutes  = s.avg_loss_minutes  != null ? Math.round(+s.avg_loss_minutes)  : null;
      s.t2_capture_pct    = s.t2_capture_pct    != null ? +(+s.t2_capture_pct).toFixed(1)    : null;

      // Two extra breakdowns the UI panels need: by symbol, by confidence.
      const symBreakdown = await pool.query(`
        SELECT
          regexp_replace(symbol, '^(NSE|BSE):', '')                AS symbol,
          COUNT(*) FILTER (WHERE auto_label_run_at IS NOT NULL)::int AS labelled,
          COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2'))::int AS wins,
          COUNT(*) FILTER (WHERE auto_label_status = 'hit_sl')::int           AS losses,
          AVG(auto_label_max_favor_pct)   FILTER (WHERE auto_label_max_favor_pct IS NOT NULL)   AS avg_mfe,
          AVG(auto_label_max_adverse_pct) FILTER (WHERE auto_label_max_adverse_pct IS NOT NULL) AS avg_mae
        FROM ideas ${where}
        GROUP BY 1
        ORDER BY 1
      `, params);
      s.by_symbol = symBreakdown.rows.map((row) => {
        const closed = row.wins + row.losses;
        return {
          symbol: row.symbol,
          labelled: row.labelled,
          wins: row.wins,
          losses: row.losses,
          win_rate_pct: closed ? +((row.wins / closed) * 100).toFixed(1) : null,
          avg_mfe: row.avg_mfe != null ? +(+row.avg_mfe).toFixed(1) : null,
          avg_mae: row.avg_mae != null ? +(+row.avg_mae).toFixed(1) : null,
        };
      });

      const confBreakdown = await pool.query(`
        SELECT confidence, total, labelled, wins, losses, avg_mfe FROM (
          SELECT
            COALESCE(confidence, 'Unknown')                                              AS confidence,
            COUNT(*)::int                                                                AS total,
            COUNT(*) FILTER (WHERE auto_label_run_at IS NOT NULL)::int                   AS labelled,
            COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2'))::int        AS wins,
            COUNT(*) FILTER (WHERE auto_label_status = 'hit_sl')::int                    AS losses,
            AVG(auto_label_max_favor_pct) FILTER (WHERE auto_label_max_favor_pct IS NOT NULL) AS avg_mfe
          FROM ideas ${where}
          GROUP BY 1
        ) g
        ORDER BY CASE confidence WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 WHEN 'Low' THEN 3 ELSE 4 END
      `, params);
      s.by_confidence = confBreakdown.rows.map((row) => {
        const closed = row.wins + row.losses;
        return {
          confidence: row.confidence,
          total: row.total,
          labelled: row.labelled,
          wins: row.wins,
          losses: row.losses,
          win_rate_pct: closed ? +((row.wins / closed) * 100).toFixed(1) : null,
          avg_mfe: row.avg_mfe != null ? +(+row.avg_mfe).toFixed(1) : null,
        };
      });

      // ---- V3 deep insights ----

      // Direction × Confidence matrix — the smoking gun cross-tab
      const dirConfQ = await pool.query(`
        SELECT trade_type, confidence, labelled, wins, losses, avg_mfe FROM (
          SELECT
            trade_type,
            COALESCE(confidence, 'Unknown') AS confidence,
            COUNT(*) FILTER (WHERE auto_label_run_at IS NOT NULL)::int AS labelled,
            COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2'))::int AS wins,
            COUNT(*) FILTER (WHERE auto_label_status = 'hit_sl')::int           AS losses,
            AVG(auto_label_max_favor_pct) FILTER (WHERE auto_label_max_favor_pct IS NOT NULL) AS avg_mfe
          FROM ideas ${where}
          GROUP BY 1, 2
        ) g
        ORDER BY trade_type, CASE confidence WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 WHEN 'Low' THEN 3 ELSE 4 END
      `, params);
      s.by_direction_confidence = dirConfQ.rows.map((row) => {
        const closed = row.wins + row.losses;
        return {
          trade_type: row.trade_type,
          confidence: row.confidence,
          labelled: row.labelled,
          wins: row.wins, losses: row.losses,
          win_rate_pct: closed ? +((row.wins / closed) * 100).toFixed(1) : null,
          avg_mfe: row.avg_mfe != null ? +(+row.avg_mfe).toFixed(1) : null,
        };
      });

      // Hour-of-day buckets (IST). Group by IST hour, only entered trades.
      const hourQ = await pool.query(`
        SELECT
          EXTRACT(HOUR FROM (created_at AT TIME ZONE 'Asia/Kolkata'))::int AS hour,
          COUNT(*) FILTER (WHERE auto_label_run_at IS NOT NULL)::int AS labelled,
          COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2'))::int AS wins,
          COUNT(*) FILTER (WHERE auto_label_status = 'hit_sl')::int AS losses,
          AVG(auto_label_max_favor_pct) FILTER (WHERE auto_label_status IS NOT NULL) AS avg_mfe
        FROM ideas ${where}
        GROUP BY 1
        ORDER BY 1
      `, params);
      s.by_hour = hourQ.rows.map((row) => {
        const closed = row.wins + row.losses;
        return {
          hour: row.hour,
          labelled: row.labelled,
          wins: row.wins, losses: row.losses,
          win_rate_pct: closed ? +((row.wins / closed) * 100).toFixed(1) : null,
          avg_mfe: row.avg_mfe != null ? +(+row.avg_mfe).toFixed(1) : null,
        };
      });

      // MFE / MAE distribution buckets — histogram of peak returns and drawdowns
      const mfeBucketsQ = await pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE auto_label_max_favor_pct < 5)::int                                                 AS b1,
          COUNT(*) FILTER (WHERE auto_label_max_favor_pct >= 5  AND auto_label_max_favor_pct < 15)::int             AS b2,
          COUNT(*) FILTER (WHERE auto_label_max_favor_pct >= 15 AND auto_label_max_favor_pct < 30)::int             AS b3,
          COUNT(*) FILTER (WHERE auto_label_max_favor_pct >= 30 AND auto_label_max_favor_pct < 60)::int             AS b4,
          COUNT(*) FILTER (WHERE auto_label_max_favor_pct >= 60)::int                                               AS b5
        FROM ideas ${where} ${where ? 'AND' : 'WHERE'} auto_label_max_favor_pct IS NOT NULL
      `, params);
      const mfeRow = mfeBucketsQ.rows[0];
      const mfeTotal = mfeRow.b1 + mfeRow.b2 + mfeRow.b3 + mfeRow.b4 + mfeRow.b5;
      s.mfe_distribution = [
        { range: '<5%',     label: 'Dud',         count: mfeRow.b1, pct: mfeTotal ? +(mfeRow.b1/mfeTotal*100).toFixed(1) : 0 },
        { range: '5–15%',   label: 'Soft peak',   count: mfeRow.b2, pct: mfeTotal ? +(mfeRow.b2/mfeTotal*100).toFixed(1) : 0 },
        { range: '15–30%',  label: 'Solid',       count: mfeRow.b3, pct: mfeTotal ? +(mfeRow.b3/mfeTotal*100).toFixed(1) : 0 },
        { range: '30–60%',  label: 'Strong',      count: mfeRow.b4, pct: mfeTotal ? +(mfeRow.b4/mfeTotal*100).toFixed(1) : 0 },
        { range: '60%+',    label: 'Explosive',   count: mfeRow.b5, pct: mfeTotal ? +(mfeRow.b5/mfeTotal*100).toFixed(1) : 0 },
      ];

      const maeBucketsQ = await pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE auto_label_max_adverse_pct > -5)::int                                                AS b1,
          COUNT(*) FILTER (WHERE auto_label_max_adverse_pct <= -5  AND auto_label_max_adverse_pct > -15)::int         AS b2,
          COUNT(*) FILTER (WHERE auto_label_max_adverse_pct <= -15 AND auto_label_max_adverse_pct > -30)::int         AS b3,
          COUNT(*) FILTER (WHERE auto_label_max_adverse_pct <= -30 AND auto_label_max_adverse_pct > -50)::int         AS b4,
          COUNT(*) FILTER (WHERE auto_label_max_adverse_pct <= -50)::int                                              AS b5
        FROM ideas ${where} ${where ? 'AND' : 'WHERE'} auto_label_max_adverse_pct IS NOT NULL
      `, params);
      const maeRow = maeBucketsQ.rows[0];
      const maeTotal = maeRow.b1 + maeRow.b2 + maeRow.b3 + maeRow.b4 + maeRow.b5;
      s.mae_distribution = [
        { range: '>-5%',    label: 'Clean',     count: maeRow.b1, pct: maeTotal ? +(maeRow.b1/maeTotal*100).toFixed(1) : 0 },
        { range: '-5 to -15%',  label: 'Mild',      count: maeRow.b2, pct: maeTotal ? +(maeRow.b2/maeTotal*100).toFixed(1) : 0 },
        { range: '-15 to -30%', label: 'Bumpy',     count: maeRow.b3, pct: maeTotal ? +(maeRow.b3/maeTotal*100).toFixed(1) : 0 },
        { range: '-30 to -50%', label: 'Painful',   count: maeRow.b4, pct: maeTotal ? +(maeRow.b4/maeTotal*100).toFixed(1) : 0 },
        { range: '<-50%',   label: 'Brutal',    count: maeRow.b5, pct: maeTotal ? +(maeRow.b5/maeTotal*100).toFixed(1) : 0 },
      ];

      // Trail-stop impact — by-trade comparison vs actual outcome
      const trailQ = await pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE auto_label_status = 'hit_sl' AND auto_label_trail_status = 'hit_trail'
                          AND auto_label_trail_price IS NOT NULL AND auto_label_entry_price IS NOT NULL
                          AND ((auto_label_trail_price - auto_label_entry_price) / auto_label_entry_price * 100)
                              > auto_label_max_adverse_pct + 5)::int AS sl_saved_count,
          AVG(((auto_label_trail_price - auto_label_entry_price) / auto_label_entry_price * 100)
              - ((auto_label_exit_price - auto_label_entry_price) / auto_label_entry_price * 100))
            FILTER (WHERE auto_label_status = 'hit_sl' AND auto_label_trail_status = 'hit_trail'
                    AND auto_label_trail_price IS NOT NULL AND auto_label_entry_price IS NOT NULL) AS sl_avg_recovery_pct,
          COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2') AND auto_label_trail_status = 'hit_trail')::int AS win_cut_short_count,
          COUNT(*) FILTER (WHERE auto_label_trail_status = 'rode_to_outcome')::int AS trail_rode_count,
          COUNT(*) FILTER (WHERE auto_label_trail_status = 'hit_trail')::int AS trail_hit_count
        FROM ideas ${where}
      `, params);
      const trailRow = trailQ.rows[0];
      s.trail_impact = {
        sl_saved_count:      trailRow.sl_saved_count || 0,
        sl_avg_recovery_pct: trailRow.sl_avg_recovery_pct != null ? +(+trailRow.sl_avg_recovery_pct).toFixed(1) : null,
        win_cut_short_count: trailRow.win_cut_short_count || 0,
        trail_rode_count:    trailRow.trail_rode_count || 0,
        trail_hit_count:     trailRow.trail_hit_count || 0,
      };

      // Near-miss spotlight — list top 6 SL trades with high MFE (almost-won cohort)
      const nearQ = await pool.query(`
        SELECT id, regexp_replace(symbol, '^(NSE|BSE):', '') AS symbol, trade_type, confidence,
               auto_label_status AS status,
               auto_label_entry_price AS entry_price,
               auto_label_mfe_price   AS mfe_price,
               auto_label_max_favor_pct AS mfe_pct,
               auto_label_exit_price  AS exit_price,
               auto_label_max_adverse_pct AS mae_pct,
               auto_label_bars_to_mfe AS bars_to_mfe,
               auto_label_bars_to_outcome AS bars_to_outcome,
               auto_label_trail_status AS trail_status,
               auto_label_trail_price AS trail_price
        FROM ideas ${where} ${where ? 'AND' : 'WHERE'} auto_label_status = 'hit_sl' AND auto_label_max_favor_pct >= 30
        ORDER BY auto_label_max_favor_pct DESC
        LIMIT 6
      `, params);
      s.near_miss_spotlight = nearQ.rows.map((row) => ({
        id: row.id, symbol: row.symbol, trade_type: row.trade_type, confidence: row.confidence,
        entry_price: row.entry_price != null ? +(+row.entry_price).toFixed(2) : null,
        mfe_price:   row.mfe_price   != null ? +(+row.mfe_price).toFixed(2)   : null,
        mfe_pct:     row.mfe_pct     != null ? +(+row.mfe_pct).toFixed(1)     : null,
        exit_price:  row.exit_price  != null ? +(+row.exit_price).toFixed(2)  : null,
        mae_pct:     row.mae_pct     != null ? +(+row.mae_pct).toFixed(1)     : null,
        bars_to_mfe: row.bars_to_mfe,
        bars_to_outcome: row.bars_to_outcome,
        trail_status: row.trail_status,
        trail_price: row.trail_price != null ? +(+row.trail_price).toFixed(2) : null,
      }));

      // SL cause distribution — WHY did stopped-out trades stop out?
      // Buckets from auto_label_sl_cause: noise_stop, thesis_invalidated_pre_sl,
      // session_edge, mp_snap, follow_through_failed, unknown.
      const slCauseQ = await pool.query(`
        SELECT
          COALESCE(auto_label_sl_cause, 'unknown') AS cause,
          COUNT(*)::int                                                   AS n,
          AVG(auto_label_max_favor_pct)  FILTER (WHERE auto_label_max_favor_pct  IS NOT NULL) AS avg_mfe,
          AVG(auto_label_max_adverse_pct) FILTER (WHERE auto_label_max_adverse_pct IS NOT NULL) AS avg_mae,
          AVG(auto_label_bars_to_outcome) FILTER (WHERE auto_label_bars_to_outcome IS NOT NULL) AS avg_bars
        FROM ideas ${where} ${where ? 'AND' : 'WHERE'} auto_label_status = 'hit_sl'
        GROUP BY 1
        ORDER BY n DESC
      `, params);
      s.sl_cause_distribution = slCauseQ.rows.map((r) => ({
        cause: r.cause,
        n: r.n,
        avg_mfe:  r.avg_mfe  != null ? +(+r.avg_mfe).toFixed(1)  : null,
        avg_mae:  r.avg_mae  != null ? +(+r.avg_mae).toFixed(1)  : null,
        avg_bars: r.avg_bars != null ? Math.round(+r.avg_bars)   : null,
      }));

      // Engine version comparison — V1 momentum vs V2 anticipation
      const engineQ = await pool.query(`
        SELECT
          COALESCE(engine_version, 'v1')::text                                                        AS engine_version,
          COUNT(*)::int                                                                               AS total,
          COUNT(*) FILTER (WHERE auto_label_run_at IS NOT NULL)::int                                  AS labelled,
          COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2'))::int                       AS wins,
          COUNT(*) FILTER (WHERE auto_label_status = 'hit_sl')::int                                   AS losses,
          AVG(auto_label_max_favor_pct) FILTER (WHERE auto_label_max_favor_pct IS NOT NULL)           AS avg_mfe,
          AVG(auto_label_max_adverse_pct) FILTER (WHERE auto_label_max_adverse_pct IS NOT NULL)       AS avg_mae
        FROM ideas ${where}
        GROUP BY 1
        ORDER BY 1
      `, params);
      s.by_engine = engineQ.rows.map((row) => {
        const closed = row.wins + row.losses;
        return {
          engine_version: row.engine_version,
          total: row.total, labelled: row.labelled,
          wins: row.wins, losses: row.losses,
          win_rate_pct: closed ? +((row.wins / closed) * 100).toFixed(1) : null,
          avg_mfe: row.avg_mfe != null ? +(+row.avg_mfe).toFixed(1) : null,
          avg_mae: row.avg_mae != null ? +(+row.avg_mae).toFixed(1) : null,
        };
      });

      // Weekday performance — Mon..Fri (expiry day effects matter for options)
      const weekdayQ = await pool.query(`
        SELECT
          EXTRACT(ISODOW FROM (created_at AT TIME ZONE 'Asia/Kolkata'))::int      AS iso_dow,
          COUNT(*) FILTER (WHERE auto_label_run_at IS NOT NULL)::int              AS labelled,
          COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2'))::int   AS wins,
          COUNT(*) FILTER (WHERE auto_label_status = 'hit_sl')::int               AS losses,
          AVG(auto_label_max_favor_pct) FILTER (WHERE auto_label_max_favor_pct IS NOT NULL) AS avg_mfe
        FROM ideas ${where}
        GROUP BY 1
        ORDER BY 1
      `, params);
      const DOW_LABEL = { 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat', 7: 'Sun' };
      s.by_weekday = weekdayQ.rows
        .filter((r) => r.iso_dow >= 1 && r.iso_dow <= 5)
        .map((row) => {
          const closed = row.wins + row.losses;
          return {
            iso_dow: row.iso_dow,
            weekday: DOW_LABEL[row.iso_dow],
            labelled: row.labelled, wins: row.wins, losses: row.losses,
            win_rate_pct: closed ? +((row.wins / closed) * 100).toFixed(1) : null,
            avg_mfe: row.avg_mfe != null ? +(+row.avg_mfe).toFixed(1) : null,
          };
        });

      // IV regime performance — high vs normal vs low IV at entry
      const ivQ = await pool.query(`
        SELECT
          COALESCE(iv_regime, 'unknown')                                          AS iv_regime,
          COUNT(*) FILTER (WHERE auto_label_run_at IS NOT NULL)::int              AS labelled,
          COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2'))::int   AS wins,
          COUNT(*) FILTER (WHERE auto_label_status = 'hit_sl')::int               AS losses,
          AVG(auto_label_max_favor_pct) FILTER (WHERE auto_label_max_favor_pct IS NOT NULL) AS avg_mfe
        FROM ideas ${where}
        GROUP BY 1
      `, params);
      const IV_ORDER = { high: 1, normal: 2, low: 3, unknown: 4 };
      s.by_iv_regime = ivQ.rows
        .map((row) => {
          const closed = row.wins + row.losses;
          return {
            iv_regime: row.iv_regime,
            labelled: row.labelled, wins: row.wins, losses: row.losses,
            win_rate_pct: closed ? +((row.wins / closed) * 100).toFixed(1) : null,
            avg_mfe: row.avg_mfe != null ? +(+row.avg_mfe).toFixed(1) : null,
          };
        })
        .sort((a, b) => (IV_ORDER[a.iv_regime] || 99) - (IV_ORDER[b.iv_regime] || 99));

      // Max Pain bias performance — tailwind/headwind/neutral at emit
      const mpQ = await pool.query(`
        SELECT
          COALESCE(max_pain_bias, 'unknown')                                      AS max_pain_bias,
          COUNT(*) FILTER (WHERE auto_label_run_at IS NOT NULL)::int              AS labelled,
          COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2'))::int   AS wins,
          COUNT(*) FILTER (WHERE auto_label_status = 'hit_sl')::int               AS losses,
          AVG(auto_label_max_favor_pct) FILTER (WHERE auto_label_max_favor_pct IS NOT NULL) AS avg_mfe
        FROM ideas ${where}
        GROUP BY 1
      `, params);
      const MP_ORDER = { tailwind: 1, neutral: 2, headwind: 3, unknown: 4 };
      s.by_max_pain_bias = mpQ.rows
        .map((row) => {
          const closed = row.wins + row.losses;
          return {
            max_pain_bias: row.max_pain_bias,
            labelled: row.labelled, wins: row.wins, losses: row.losses,
            win_rate_pct: closed ? +((row.wins / closed) * 100).toFixed(1) : null,
            avg_mfe: row.avg_mfe != null ? +(+row.avg_mfe).toFixed(1) : null,
          };
        })
        .sort((a, b) => (MP_ORDER[a.max_pain_bias] || 99) - (MP_ORDER[b.max_pain_bias] || 99));

      // Best / Worst trades — top-3 MFE (best) and worst-3 MAE (biggest drawdown loss).
      // Selects the premium block from enrichment so the UI can show target
      // levels (T1/T2) that were hit / missed, plus the drawdown the winner
      // survived and the peak the loser reached before reversing.
      const _shapeTrade = (r) => {
        const prem = r.premium || {};
        const num = (v, d = 2) => (v == null ? null : +(+v).toFixed(d));
        // T2-reached flag for hit_t1 outcomes — the auto-labeler seals at
        // first terminal touch so the status stays 'hit_t1', but if the
        // trade later stretches past T2 we surface that as a UI badge so a
        // scale-out plan's second leg is visible.
        const postT1 = r.post_t1 || null;
        const t2_close_distance_pct = postT1 && postT1.t2_close_distance_pct != null
          ? +postT1.t2_close_distance_pct : null;
        const t2_reached = r.auto_label_status === 'hit_t1'
          && t2_close_distance_pct != null && t2_close_distance_pct <= 0;
        return {
          id: r.id, symbol: r.symbol, trade_type: r.trade_type, confidence: r.confidence,
          status: r.auto_label_status,
          created_at: r.created_at,
          bars: r.bars,
          bars_to_mfe: r.bars_to_mfe,
          bars_to_mae: r.bars_to_mae,
          entry_price: num(r.entry_price),
          exit_price:  num(r.exit_price),
          mfe: num(r.mfe, 1),
          mae: num(r.mae, 1),
          mfe_price: num(r.mfe_price),
          mae_price: num(r.mae_price),
          sl_cause:  r.sl_cause,
          // T2-reached-after-T1 flag (only meaningful when status === 'hit_t1').
          t2_reached,
          t2_overshoot_pct: t2_reached ? +(-t2_close_distance_pct).toFixed(1) : null,
          peak_after_t1: postT1 && postT1.peak_after_t1 != null ? +postT1.peak_after_t1 : null,
          // Premium plan at emit — the levels the trader would have used
          premium: {
            entry:    num(prem.entry),
            stop:     num(prem.stop),
            target_1: num(prem.target_1),
            target_2: num(prem.target_2),
            pct_t1:   prem.pct_t1 != null ? +(+prem.pct_t1).toFixed(1) : null,
            pct_t2:   prem.pct_t2 != null ? +(+prem.pct_t2).toFixed(1) : null,
          },
        };
      };

      const bestQ = await pool.query(`
        SELECT id, regexp_replace(symbol, '^(NSE|BSE):', '') AS symbol, trade_type, confidence,
               auto_label_status,
               auto_label_max_favor_pct   AS mfe,
               auto_label_max_adverse_pct AS mae,
               auto_label_mfe_price       AS mfe_price,
               auto_label_mae_price       AS mae_price,
               auto_label_entry_price     AS entry_price,
               auto_label_exit_price      AS exit_price,
               auto_label_bars_to_outcome AS bars,
               auto_label_bars_to_mfe     AS bars_to_mfe,
               auto_label_bars_to_mae     AS bars_to_mae,
               enrichment->'premium'      AS premium,
               auto_label_trace->'post_t1' AS post_t1,
               created_at
        FROM ideas ${where} ${where ? 'AND' : 'WHERE'} auto_label_status IN ('hit_t1','hit_t2')
          AND auto_label_max_favor_pct IS NOT NULL
        ORDER BY auto_label_max_favor_pct DESC
        LIMIT 3
      `, params);
      s.best_trades = bestQ.rows.map(_shapeTrade);

      const worstQ = await pool.query(`
        SELECT id, regexp_replace(symbol, '^(NSE|BSE):', '') AS symbol, trade_type, confidence,
               auto_label_status,
               auto_label_max_adverse_pct AS mae,
               auto_label_max_favor_pct   AS mfe,
               auto_label_sl_cause        AS sl_cause,
               auto_label_mfe_price       AS mfe_price,
               auto_label_mae_price       AS mae_price,
               auto_label_entry_price     AS entry_price,
               auto_label_exit_price      AS exit_price,
               auto_label_bars_to_outcome AS bars,
               auto_label_bars_to_mfe     AS bars_to_mfe,
               auto_label_bars_to_mae     AS bars_to_mae,
               enrichment->'premium'      AS premium,
               created_at
        FROM ideas ${where} ${where ? 'AND' : 'WHERE'} auto_label_status = 'hit_sl'
          AND auto_label_max_adverse_pct IS NOT NULL
        ORDER BY auto_label_max_adverse_pct ASC
        LIMIT 3
      `, params);
      s.worst_trades = worstQ.rows.map(_shapeTrade);

      // Daily equity curve — cumulative auto-label wins vs losses count per IST day.
      // (Not P&L in rupees — we don't track sizing; this is trade-count momentum.)
      const eqQ = await pool.query(`
        SELECT
          (created_at AT TIME ZONE 'Asia/Kolkata')::date::text                     AS day,
          COUNT(*) FILTER (WHERE auto_label_status IN ('hit_t1','hit_t2'))::int    AS wins,
          COUNT(*) FILTER (WHERE auto_label_status = 'hit_sl')::int                AS losses,
          COUNT(*) FILTER (WHERE auto_label_run_at IS NOT NULL)::int               AS labelled
        FROM ideas ${where}
        GROUP BY 1
        ORDER BY 1
      `, params);
      let cum = 0;
      s.equity_curve = eqQ.rows.map((r) => {
        cum += (r.wins - r.losses);
        return {
          day: r.day, wins: r.wins, losses: r.losses, labelled: r.labelled,
          net: r.wins - r.losses,
          cumulative_net: cum,
        };
      });

      // Calibration health — is the confidence tier ordering monotonic?
      const wrByTier = {};
      for (const c of s.by_confidence) wrByTier[c.confidence] = c.win_rate_pct;
      let health = 'unknown';
      let health_msg = null;
      if (wrByTier['High'] != null && wrByTier['Medium'] != null) {
        if (wrByTier['High'] < wrByTier['Medium'] - 10) {
          health = 'inverted';
          health_msg = `High tier WR (${wrByTier['High']}%) is below Medium (${wrByTier['Medium']}%) — confidence tiers are upside-down. See docs/calibration_2026-06-26.md for root-cause.`;
        } else if (Math.abs(wrByTier['High'] - wrByTier['Medium']) < 5) {
          health = 'flat';
          health_msg = `High and Medium tiers have similar WR — confidence isn't differentiating.`;
        } else {
          health = 'monotonic';
          health_msg = `High > Medium win rate — confidence tiers are sorting correctly.`;
        }
      }
      s.calibration_health = { state: health, message: health_msg };

      res.json(s);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // ═══════════════════════════════════════════════════════════════════
  // NOTIFICATIONS — persistent notification history in Postgres.
  //
  // Design:
  //   • Every alert the app fires (new idea, trail break, time stop,
  //     partial book, system msg) is POST-ed here with full linking metadata.
  //   • Dedup: unique index on (idea_id, kind) — multiple tabs racing to
  //     POST the same SSE event collapse into ONE row.
  //   • Dismiss is SOFT (dismissed_at set). Nothing ever gets DELETE-d.
  //   • Read/click/action state tracked separately so we can compute
  //     response-time analytics later.
  // ═══════════════════════════════════════════════════════════════════

  const NOTIF_KINDS = new Set(['idea', 'idea_timestop', 'idea_trail_break', 'idea_partial_book', 'system']);
  const NOTIF_PRIOS = new Set(['critical', 'high', 'medium', 'low', 'info']);
  const NOTIF_LIST_MAX = 500;

  // GET /api/archive/notifications — list with filters
  //
  // Query params:
  //   limit          (default 100, max 500)
  //   sinceId        (id > sinceId — for incremental polling)
  //   sinceDays      (default 30 — only notifications created in the last N days)
  //   kind           filter by kind
  //   priority       filter by priority
  //   symbol         filter by symbol
  //   unread         '1' → only unread
  //   showDismissed  '1' → include soft-dismissed (default: exclude)
  //   search         substring on title || body
  router.get('/notifications', async (req, res) => {
    try {
      const limit = Math.min(NOTIF_LIST_MAX, Math.max(1, Number(req.query.limit || 100)));
      const sinceId = req.query.sinceId != null ? Number(req.query.sinceId) : null;
      const sinceDays = Math.max(1, Number(req.query.sinceDays || 30));
      const where = ['created_at > now() - ($1 || \' days\')::interval'];
      const params = [String(sinceDays)];

      if (sinceId != null && Number.isFinite(sinceId)) {
        params.push(sinceId);
        where.push(`id > $${params.length}`);
      }
      if (req.query.kind && NOTIF_KINDS.has(String(req.query.kind))) {
        params.push(req.query.kind);
        where.push(`kind = $${params.length}`);
      }
      if (req.query.priority && NOTIF_PRIOS.has(String(req.query.priority))) {
        params.push(req.query.priority);
        where.push(`priority = $${params.length}`);
      }
      if (req.query.symbol) {
        params.push(req.query.symbol);
        where.push(`symbol = $${params.length}`);
      }
      if (req.query.unread === '1') {
        where.push('NOT read');
      }
      if (req.query.showDismissed !== '1') {
        where.push('NOT dismissed');
      }
      if (req.query.search) {
        params.push(`%${String(req.query.search).toLowerCase()}%`);
        where.push(`(lower(title) LIKE $${params.length} OR lower(body) LIKE $${params.length})`);
      }
      params.push(limit);
      const sql = `
        SELECT * FROM notifications
        WHERE ${where.join(' AND ')}
        ORDER BY created_at DESC
        LIMIT $${params.length}
      `;
      const r = await pool.query(sql, params);
      res.json({ notifications: r.rows });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/archive/notifications — create (dedup by idea_id+kind)
  router.post('/notifications', async (req, res) => {
    try {
      const b = req.body || {};
      if (!b.kind || !NOTIF_KINDS.has(b.kind)) {
        return res.status(400).json({ error: 'invalid kind' });
      }
      if (!b.priority || !NOTIF_PRIOS.has(b.priority)) {
        return res.status(400).json({ error: 'invalid priority' });
      }
      if (!b.title || typeof b.title !== 'string') {
        return res.status(400).json({ error: 'title required' });
      }
      const actions = b.actions ? JSON.stringify(b.actions) : null;
      const context = b.context ? JSON.stringify(b.context) : null;

      const sql = `
        INSERT INTO notifications (
          kind, priority, title, body, href,
          idea_id, symbol, strike, trade_type, leg_symbol,
          actions_json, context_json,
          toast_shown, sound_played, desktop_shown
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, $9, $10,
          $11, $12,
          $13, $14, $15
        )
        ON CONFLICT (idea_id, kind) WHERE idea_id IS NOT NULL
          DO UPDATE SET
            -- Preserve original body but update delivery flags on re-post
            toast_shown   = notifications.toast_shown OR EXCLUDED.toast_shown,
            sound_played  = notifications.sound_played OR EXCLUDED.sound_played,
            desktop_shown = notifications.desktop_shown OR EXCLUDED.desktop_shown
        RETURNING *
      `;
      const r = await pool.query(sql, [
        b.kind, b.priority, b.title, b.body || null, b.href || null,
        b.idea_id ?? null, b.symbol || null, b.strike ?? null,
        b.trade_type || null, b.leg_symbol || null,
        actions, context,
        !!b.toast_shown, !!b.sound_played, !!b.desktop_shown,
      ]);
      res.json({ notification: r.rows[0] });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/archive/notifications/:id/read
  router.post('/notifications/:id/read', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const r = await pool.query(
        `UPDATE notifications SET read = true, read_at = COALESCE(read_at, now())
         WHERE id = $1 RETURNING *`, [id]
      );
      if (!r.rows[0]) return res.status(404).json({ error: 'not found' });
      res.json({ notification: r.rows[0] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /api/archive/notifications/:id/click
  router.post('/notifications/:id/click', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const r = await pool.query(
        `UPDATE notifications SET
           clicked_at = COALESCE(clicked_at, now()),
           read = true,
           read_at = COALESCE(read_at, now())
         WHERE id = $1 RETURNING *`, [id]
      );
      if (!r.rows[0]) return res.status(404).json({ error: 'not found' });
      res.json({ notification: r.rows[0] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /api/archive/notifications/:id/action
  router.post('/notifications/:id/action', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const { status, reason } = req.body || {};
      const r = await pool.query(
        `UPDATE notifications SET
           action_taken = $2,
           action_reason = $3,
           action_at = COALESCE(action_at, now()),
           read = true,
           read_at = COALESCE(read_at, now())
         WHERE id = $1 RETURNING *`,
        [id, status || null, reason || null]
      );
      if (!r.rows[0]) return res.status(404).json({ error: 'not found' });
      res.json({ notification: r.rows[0] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /api/archive/notifications/:id/dismiss — SOFT (never delete)
  router.post('/notifications/:id/dismiss', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const r = await pool.query(
        `UPDATE notifications SET
           dismissed = true,
           dismissed_at = COALESCE(dismissed_at, now())
         WHERE id = $1 RETURNING *`, [id]
      );
      if (!r.rows[0]) return res.status(404).json({ error: 'not found' });
      res.json({ notification: r.rows[0] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /api/archive/notifications/:id/undismiss — restore a dismissed notification
  router.post('/notifications/:id/undismiss', async (req, res) => {
    try {
      const id = Number(req.params.id);
      const r = await pool.query(
        `UPDATE notifications SET dismissed = false, dismissed_at = NULL
         WHERE id = $1 RETURNING *`, [id]
      );
      if (!r.rows[0]) return res.status(404).json({ error: 'not found' });
      res.json({ notification: r.rows[0] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /api/archive/notifications/mark-all-read
  router.post('/notifications/mark-all-read', async (req, res) => {
    try {
      const r = await pool.query(
        `UPDATE notifications SET read = true, read_at = COALESCE(read_at, now())
         WHERE NOT read AND NOT dismissed RETURNING id`
      );
      res.json({ updated: r.rowCount });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // GET /api/archive/notifications/stats — counts + per-kind breakdown
  router.get('/notifications/stats', async (req, res) => {
    try {
      const sinceDays = Math.max(1, Number(req.query.sinceDays || 30));
      const q = `
        WITH base AS (
          SELECT * FROM notifications
          WHERE created_at > now() - ($1 || ' days')::interval
        )
        SELECT
          (SELECT COUNT(*) FROM base)                            AS total,
          (SELECT COUNT(*) FROM base WHERE NOT read AND NOT dismissed) AS unread,
          (SELECT COUNT(*) FROM base WHERE dismissed)            AS dismissed,
          (SELECT COUNT(*) FROM base WHERE clicked_at IS NOT NULL) AS clicked,
          (SELECT COUNT(*) FROM base WHERE action_taken IS NOT NULL) AS acted,
          (SELECT json_agg(row_to_json(k)) FROM (
             SELECT kind, COUNT(*) AS c FROM base GROUP BY kind ORDER BY c DESC
           ) k) AS by_kind,
          (SELECT json_agg(row_to_json(p)) FROM (
             SELECT priority, COUNT(*) AS c FROM base GROUP BY priority ORDER BY c DESC
           ) p) AS by_priority
      `;
      const r = await pool.query(q, [String(sinceDays)]);
      res.json(r.rows[0] || {});
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return router;
}
