// Auto-trade orders API (Phase 2A — click-to-place foundation).
// Mounted under /api/archive/auto-trade by ui/src/server.js (same router file
// extended). Phase 2A is paper-mode only: an order row is written to the DB
// at status='filled' immediately on click, no broker call. Phase 2B swaps
// paper for live by adding Angel placeOrder + status polling.
//
// Endpoints:
//   POST  /orders                 → place a trade for a given idea_id
//   GET   /orders?status=open     → list orders (open by default)
//   POST  /orders/:id/close       → manually close an open order at LTP
//   GET   /orders/gate/:idea_id   → dry-run the gate check (button state)

import express from 'express';
import { pool } from '../../archive/src/pool.js';
import { getIdea as sqliteGetIdea } from './db.js';
import { getRms, getLtp, placeOrder as brokerPlaceOrder, getOrderBook } from '../../angel-one/src/client.js';
import { loadInstruments } from '../../angel-one/src/instruments.js';
import { evaluateGate } from './auto_trade_gate.js';
import { forceTick as monitorForceTick } from './auto_trade_monitor.js';
import { notifyAutoTrade } from './auto_trade_notifications.js';


// Phase 2D — circuit breakers. Both are checked BEFORE evaluateGate so a
// tripped breaker rejects with the exact reason (rather than being masked
// by an alloc/config error). Returns { allowed, reason, computed } shaped
// like the gate result so the UI can render one uniform disable-reason.
async function _instrumentLotSize(symbol) {
  try {
    const list = await loadInstruments();
    const found = list.find((r) => (r.symbol || '').toUpperCase() === String(symbol).toUpperCase());
    return Number(found?.lotsize) > 0 ? Number(found.lotsize) : null;
  } catch {
    return null;
  }
}

async function _checkCircuitBreakers(cfg) {
  const fc = cfg?.filters_config || {};
  const computed = {};

  // 1. Daily realized-loss cap (per user's choice — realized-only, existing
  //    trades keep running to their SL/T1/T2, only NEW entries are blocked).
  const dailyCap = Number(fc.daily_loss_limit_rupees) || 0;
  if (dailyCap > 0) {
    const r = await pool.query(`
      SELECT COALESCE(SUM(realized_pnl), 0)::numeric AS pnl
        FROM auto_trade_orders
       WHERE closed_at IS NOT NULL
         AND closed_at >= (NOW() AT TIME ZONE 'Asia/Kolkata')::date AT TIME ZONE 'Asia/Kolkata'
         AND realized_pnl < 0
    `);
    const bookedLoss = Math.abs(Math.min(0, Number(r.rows[0]?.pnl) || 0));
    computed.today_realized_loss = bookedLoss;
    computed.daily_loss_cap = dailyCap;
    if (bookedLoss >= dailyCap) {
      return {
        allowed: false,
        reason: `Daily loss cap tripped: today's booked losses ₹${Math.round(bookedLoss).toLocaleString('en-IN')} ≥ ₹${dailyCap.toLocaleString('en-IN')}. New trades blocked until tomorrow.`,
        computed,
      };
    }
  }

  // 2. Max concurrent positions.
  const maxOpen = Number(fc.max_concurrent_positions) || 0;
  if (maxOpen > 0) {
    const r = await pool.query(`
      SELECT COUNT(*)::int AS n
        FROM auto_trade_orders
       WHERE status IN ('pending', 'placed', 'filled', 'partial')
    `);
    const openCount = Number(r.rows[0]?.n) || 0;
    computed.open_positions = openCount;
    computed.max_positions = maxOpen;
    if (openCount >= maxOpen) {
      return {
        allowed: false,
        reason: `Max concurrent positions cap reached: ${openCount} / ${maxOpen} open. Close one before placing new.`,
        computed,
      };
    }
  }

  return { allowed: true, reason: null, computed };
}

async function _loadConfig() {
  const r = await pool.query('SELECT * FROM auto_trade_config WHERE id=1');
  return r.rows[0] || null;
}
// Ideas live in SQLite (live source) — the Postgres archive is a delayed
// copy with its own auto-increment IDs, so the dashboard's live idea IDs
// (e.g. 422) won't exist in Postgres yet. Always look up ideas in SQLite.
// The `auto_trade_orders` FK to `ideas(id)` in Postgres is loose for MVP —
// we store the SQLite id in `idea_id` and treat it as a client-provided key.
async function _loadIdea(id) {
  return sqliteGetIdea(id);
}

// Best-effort Angel cash fetch — used by the gate. Failures return null so
// PERCENT/MAX modes gracefully fall back to a can't-verify state.
let _balCache = { at: 0, val: null };
async function _availableCash() {
  const now = Date.now();
  if (now - _balCache.at < 15_000 && _balCache.val != null) return _balCache.val;
  try {
    const rms = await getRms();
    const val = Number(rms?.availablecash);
    if (Number.isFinite(val)) { _balCache = { at: now, val }; return val; }
    return null;
  } catch { return null; }
}

export function buildAutoTradeOrdersRouter() {
  const router = express.Router();

  // GET /orders/gate/:idea_id — returns the gate result without placing.
  // Client can call this to keep the button state fresh, or compute the
  // same result locally with the config it already has.
  router.get('/gate/:idea_id', async (req, res) => {
    try {
      const idea = await _loadIdea(req.params.idea_id);
      if (!idea) return res.status(404).json({ error: 'idea not found' });
      const cfg  = await _loadConfig();
      const cash = await _availableCash();
      // Circuit breakers run first so a tripped breaker isn't masked by
      // an alloc/config gate reason.
      const cb = await _checkCircuitBreakers(cfg);
      if (!cb.allowed) {
        return res.json({ can_place: false, reason: cb.reason, computed: { breaker: cb.computed }, available_cash: cash, paper_mode: cfg?.paper_mode });
      }
      const gate = evaluateGate(idea, cfg, cash);
      res.json({ ...gate, available_cash: cash, paper_mode: cfg?.paper_mode });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // GET /orders?status=open|closed|all&limit=N
  router.get('/', async (req, res) => {
    try {
      const status = String(req.query.status || 'open');
      const limit = Math.min(500, Number(req.query.limit) || 100);
      const openStatuses = ['pending', 'placed', 'filled'];
      let where = '', params = [];
      if (status === 'open')       { where = 'WHERE status = ANY($1)'; params = [openStatuses]; }
      else if (status === 'closed'){ where = 'WHERE status <> ALL($1)'; params = [openStatuses]; }
      params.push(limit);
      const q = `SELECT * FROM auto_trade_orders ${where} ORDER BY created_at DESC LIMIT $${params.length}`;
      const r = await pool.query(q, params);
      res.json({ rows: r.rows });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /orders — place a trade. Body: { idea_id }
  router.post('/', async (req, res) => {
    const ideaId = Number(req.body?.idea_id);
    if (!Number.isInteger(ideaId) || ideaId <= 0)
      return res.status(400).json({ error: 'idea_id required' });
    try {
      const idea = await _loadIdea(ideaId);
      if (!idea) return res.status(404).json({ error: `idea ${ideaId} not found` });

      const cfg = await _loadConfig();
      const cash = await _availableCash();

      // Circuit breakers first — hard stop.
      const cb = await _checkCircuitBreakers(cfg);
      if (!cb.allowed) {
        // Fire TG alert on first breaker trip per IST-day per type (deduped
        // inside notifyAutoTrade). Fire-and-forget.
        const type = cb.reason?.includes('Daily loss') ? 'daily_loss' : 'max_positions';
        notifyAutoTrade('breaker', { type, reason: cb.reason }).catch(() => {});
        return res.status(409).json({ error: 'circuit breaker', reason: cb.reason, breaker: cb.computed });
      }

      const gate = evaluateGate(idea, cfg, cash);
      if (!gate.can_place) return res.status(409).json({ error: 'gate rejected', reason: gate.reason, gate });

      // Refuse duplicate: already have an OPEN order for this idea.
      const dup = await pool.query(
        `SELECT id, status FROM auto_trade_orders
          WHERE idea_id = $1 AND status IN ('pending','placed','filled')
          LIMIT 1`, [ideaId]);
      if (dup.rows[0])
        return res.status(409).json({ error: 'duplicate', reason: `Order #${dup.rows[0].id} already open for this idea (status: ${dup.rows[0].status})` });

      const underlying = gate.computed.underlying;
      const legSymbol  = idea.enrichment?.leg?.symbol || null;
      const token      = idea.enrichment?.leg?.token || null;
      const exchange   = idea.symbol === 'BSE:SENSEX' ? 'BFO' : 'NFO';

      // ── LIVE-mode broker call ──────────────────────────────────
      // Fire the entry order at Angel BEFORE we insert the DB row so a
      // broker failure doesn't leave orphaned rows. On success, capture
      // broker_order_id + raw response for audit / status polling.
      let brokerOrderId = null;
      let brokerResp = null;
      let initialStatus;
      let noteText;

      if (cfg.paper_mode) {
        initialStatus = 'filled';
        noteText = 'PAPER: simulated fill at emit premium';
      } else {
        // Live mode. Require leg_symbol + token — without them we can't route
        // the order to Angel. Fail fast rather than send a broken order.
        if (!legSymbol || !token) {
          return res.status(422).json({ error: 'live mode: idea missing leg_symbol/token — cannot route to broker' });
        }
        // The quantity comes from the configured lot size; the exchange revises lot sizes, so
        // check it against Angel's instrument master before sending a real order.
        const brokerLot = await _instrumentLotSize(legSymbol);
        if (brokerLot && brokerLot !== gate.computed.lot_size) {
          return res.status(409).json({
            error: 'lot size mismatch',
            reason: `${legSymbol} trades in lots of ${brokerLot}, but ${gate.computed.lot_size} is configured. Update lot_sizes.js before placing live orders.`,
          });
        }
        const ec = cfg.execution_config || {};
        const entry = gate.computed.entry_price;
        const orderType = ec.entry_order_type === 'MARKET' ? 'MARKET' : 'LIMIT';
        // Long premium (both CE_buy and PE_buy are BUY on the option leg).
        // LIMIT price = max we'll pay = entry × (1 + slippage%).
        const slip = Number(ec.entry_limit_slippage_pct) || 0;
        const limitPrice = orderType === 'LIMIT'
          ? +(entry * (1 + slip / 100)).toFixed(2)
          : null;
        try {
          brokerResp = await brokerPlaceOrder({
            variety: 'NORMAL',
            tradingsymbol: legSymbol,
            symboltoken: String(token),
            transactiontype: 'BUY',        // always long premium in our engine
            exchange,                       // NFO / BFO
            ordertype: orderType,
            producttype: 'INTRADAY',        // MIS — squared off by EOD (safer default)
            duration: 'DAY',
            price: limitPrice,
            quantity: gate.computed.qty,
          });
          brokerOrderId = brokerResp?.orderid || brokerResp?.uniqueorderid || null;
          if (!brokerOrderId) throw new Error('Angel returned no orderid');
          initialStatus = 'pending';
          noteText = `LIVE: ${orderType} @ ₹${limitPrice ?? 'mkt'} · broker_order_id=${brokerOrderId}`;
        } catch (e) {
          return res.status(502).json({
            error: 'broker rejected order',
            reason: e.message,
            broker: brokerResp || null,
          });
        }
      }

      const q = `
        INSERT INTO auto_trade_orders (
          idea_id, symbol, underlying, trade_type, leg_symbol, token, exchange,
          paper_mode, lots, lot_size, qty,
          entry_price, stop_price, target_1, target_2,
          allocation_mode, capital_used, allocated_cap_snapshot,
          status, broker_order_id, broker_response, notes
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7, $8,$9,$10,$11,
          $12,$13,$14,$15, $16,$17,$18,
          $19,$20,$21::jsonb,$22
        )
        RETURNING *
      `;
      const params = [
        ideaId, idea.symbol, underlying, idea.trade_type, legSymbol, token, exchange,
        cfg.paper_mode, gate.computed.lots, gate.computed.lot_size, gate.computed.qty,
        gate.computed.entry_price, gate.computed.stop_price, gate.computed.target_1, gate.computed.target_2,
        gate.computed.allocation_mode, gate.computed.capital_needed, gate.computed.allocated_cap,
        initialStatus, brokerOrderId, brokerResp ? JSON.stringify(brokerResp) : null, noteText,
      ];
      const r = await pool.query(q, params);
      // TG alert on entry — fire-and-forget so Telegram outages don't stall the response.
      notifyAutoTrade('entry', { order: r.rows[0] }).catch(() => {});
      res.json(r.rows[0]);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /orders/:id/refresh-status — pull Angel order book and update our
  // row's status. Called on-demand from the UI (or by the store's 30s tick
  // for any pending order). Paper orders no-op.
  router.post('/:id/refresh-status', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad id' });
    try {
      const cur = await pool.query('SELECT * FROM auto_trade_orders WHERE id=$1', [id]);
      const row = cur.rows[0];
      if (!row) return res.status(404).json({ error: 'not found' });
      if (row.paper_mode) return res.json(row);   // no broker to poll
      if (!row.broker_order_id) return res.status(422).json({ error: 'no broker_order_id on record' });
      if (!['pending', 'placed'].includes(row.status)) return res.json(row);  // already terminal

      const book = await getOrderBook();
      const b = book.find(o => String(o.orderid) === String(row.broker_order_id));
      if (!b) return res.status(404).json({ error: `orderid ${row.broker_order_id} not in Angel order book` });

      // Map Angel status → our status.
      // Angel statuses seen: open / open pending / trigger pending / complete /
      // rejected / cancelled / after market order req received.
      const bs = String(b.status || '').toLowerCase();
      let mappedStatus = row.status;
      if (bs === 'complete') mappedStatus = 'filled';
      else if (bs === 'rejected') mappedStatus = 'rejected';
      else if (bs === 'cancelled') mappedStatus = 'cancelled';
      else if (bs === 'open' || bs.includes('pending')) mappedStatus = 'placed';

      const fillPrice = Number(b.averageprice) || null;
      const closedAt = ['filled', 'rejected', 'cancelled'].includes(mappedStatus) ? new Date() : null;
      const upd = await pool.query(`
        UPDATE auto_trade_orders
           SET status = $1,
               broker_response = $2::jsonb,
               entry_price = COALESCE(NULLIF($3, 0), entry_price),
               notes = $4,
               updated_at = NOW(),
               closed_at = COALESCE(closed_at, $5)
         WHERE id = $6
         RETURNING *
      `, [
        mappedStatus,
        JSON.stringify({ ...row.broker_response, latest: b }),
        // Only overwrite entry_price on filled orders when broker reports an average fill price.
        mappedStatus === 'filled' && fillPrice ? fillPrice : 0,
        `LIVE: broker=${bs} · fill=${fillPrice ?? 'n/a'} · reason=${b.rejectionreason || 'n/a'}`,
        closedAt,
        id,
      ]);
      res.json(upd.rows[0]);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /orders/:id/close — manual close at LTP.
  router.post('/:id/close', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad id' });
    try {
      const cur = await pool.query('SELECT * FROM auto_trade_orders WHERE id=$1', [id]);
      const row = cur.rows[0];
      if (!row) return res.status(404).json({ error: 'order not found' });
      if (!['pending','placed','filled'].includes(row.status))
        return res.status(409).json({ error: `order already ${row.status}` });

      // Resolve exit price. Prefer LTP; fall back to req.body.exit_price for
      // paper mode when broker is unreachable.
      let exitPrice = Number(req.body?.exit_price);
      if (!Number.isFinite(exitPrice) || exitPrice <= 0) {
        try {
          if (row.token && row.leg_symbol) {
            const ltp = await getLtp({ exchange: row.exchange, tradingsymbol: row.leg_symbol, symboltoken: String(row.token) });
            exitPrice = Number(ltp?.ltp);
          }
        } catch { /* fall through */ }
      }
      if (!Number.isFinite(exitPrice) || exitPrice <= 0)
        return res.status(400).json({ error: 'exit_price required (LTP unavailable, supply body.exit_price)' });

      const pnl = (exitPrice - Number(row.entry_price)) * Number(row.qty)
                * (row.trade_type === 'PE_buy' ? 1 : 1);   // both CE_buy and PE_buy — long premium; sign already captured by exit-vs-entry

      const upd = await pool.query(`
        UPDATE auto_trade_orders
           SET status='closed_manual', exit_price=$1, realized_pnl=$2,
               exit_reason='manual', closed_at=NOW(), updated_at=NOW()
         WHERE id=$3
         RETURNING *
      `, [exitPrice, pnl, id]);
      notifyAutoTrade('exit', { order: upd.rows[0], reason: 'manual' }).catch(() => {});
      res.json(upd.rows[0]);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /orders/monitor/tick — force one exit-monitor tick regardless of
  // market hours. Useful for testing paper positions after entry.
  router.post('/monitor/tick', async (_req, res) => {
    try {
      await monitorForceTick();
      res.json({ ok: true, at: new Date().toISOString() });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /orders/kill-switch — emergency all-close.
  // Two hard actions in sequence:
  //   1. Set auto_trade_config.enabled = false (disarm — no new entries)
  //   2. For every open + partial order: fetch LTP, close it at market
  //      (paper: simulate; live: SELL MARKET). Failures per order are
  //      captured but don't stop the rest of the sweep.
  // Returns { disarmed, closed:[…], failed:[…] } so the UI can show what
  // actually happened.
  router.post('/kill-switch', async (_req, res) => {
    const result = { disarmed: false, closed: [], failed: [] };
    try {
      await pool.query('UPDATE auto_trade_config SET enabled = FALSE, updated_at = NOW() WHERE id = 1');
      result.disarmed = true;
    } catch (e) {
      result.failed.push({ step: 'disarm', reason: e.message });
    }

    let openOrders = [];
    try {
      const r = await pool.query(`
        SELECT * FROM auto_trade_orders
         WHERE status IN ('pending','placed','filled','partial')
         ORDER BY id ASC
      `);
      openOrders = r.rows;
    } catch (e) {
      result.failed.push({ step: 'load-open', reason: e.message });
      return res.status(500).json(result);
    }

    for (const o of openOrders) {
      try {
        const remaining = Number(o.qty) - Number(o.t1_exit_qty || 0);
        // Best-effort LTP; fall back to peak_ltp then entry_price if broker unreachable.
        let ltp = null;
        try {
          if (o.token && o.leg_symbol) {
            const q = await getLtp({ exchange: o.exchange, tradingsymbol: o.leg_symbol, symboltoken: String(o.token) });
            ltp = Number(q?.ltp);
          }
        } catch { /* fall through */ }
        if (!Number.isFinite(ltp) || ltp <= 0) ltp = Number(o.peak_ltp) || Number(o.entry_price);

        // In live mode we send a MARKET SELL for immediate exit. Paper just
        // updates the DB. Broker rejections are captured in `failed` but
        // we still mark the row closed at the LTP snapshot (with a note)
        // so it doesn't linger in the open list — user can reconcile
        // manually via the Angel dashboard.
        let brokerErr = null;
        if (!o.paper_mode && o.leg_symbol && o.token) {
          try {
            await brokerPlaceOrder({
              variety: 'NORMAL',
              tradingsymbol: o.leg_symbol, symboltoken: String(o.token),
              transactiontype: 'SELL', exchange: o.exchange,
              ordertype: 'MARKET', producttype: 'INTRADAY', duration: 'DAY',
              quantity: remaining,
            });
          } catch (e) { brokerErr = e.message; }
        }

        const legPnl = (ltp - Number(o.entry_price)) * remaining;
        const total = legPnl + Number(o.t1_realized_pnl || 0);
        await pool.query(`
          UPDATE auto_trade_orders
             SET status = 'closed_manual',
                 exit_price = $1, realized_pnl = $2,
                 exit_reason = 'kill_switch',
                 notes = CONCAT(COALESCE(notes,''), ' | KILL: ', $3::text),
                 closed_at = NOW(), updated_at = NOW()
           WHERE id = $4
        `, [ltp, total, brokerErr ? `broker-fail=${brokerErr}` : 'ok', o.id]);
        result.closed.push({ id: o.id, exit_price: ltp, realized_pnl: total, broker_error: brokerErr });
      } catch (e) {
        result.failed.push({ order_id: o.id, reason: e.message });
      }
    }

    // One TG alert summarising the kill (not per-position — that'd spam).
    notifyAutoTrade('kill', {
      disarmed: result.disarmed,
      closedCount: result.closed.length,
      failedCount: result.failed.length,
    }).catch(() => {});
    res.json(result);
  });

  return router;
}
