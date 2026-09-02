// Auto-trade exit-management monitor (Phase 2C).
//
// In-process loop that polls LTP for every open position every N seconds
// during market hours and triggers exits when SL / T1 / T2 conditions hit.
// Paper mode simulates fills; live mode routes SELL orders to Angel.
//
// Exit rules (config.execution_config.exit_style):
//   HALF_T1_HALF_TRAIL_T2 → sell half at T1, hold half with trailing SL to T2
//                            (falls back to FULL_AT_T1 when lots=1)
//   FULL_AT_T1            → close 100% at T1
//   FULL_TRAIL            → no fixed T1; ride trailing SL from entry
//
// Trailing SL: EMA(period) on (timeframe) spot bars — matches config
// (default EMA21 on 5m). For CE_buy, trail hits when spot closes < EMA;
// for PE_buy, spot closes > EMA. Trail activates only after T1 for the
// scale-out style, or from entry for FULL_TRAIL.
//
// Ordering priority on the same tick: SL beats T1 beats T2 (conservative —
// if a bar wick hit both SL and T1 in the same window, SL wins).
//
// The loop is best-effort: any per-order failure is caught and logged;
// other positions continue. If Angel is down the loop just waits for the
// next tick. If the whole process dies, exits stop — Phase 2D adds broker-
// side SL-Limit as a safety net for that scenario.

import { pool } from '../../archive/src/pool.js';
import {
  getLtp, getCandles, placeOrder as brokerPlaceOrder,
} from '../../angel-one/src/client.js';
import { notifyAutoTrade } from './auto_trade_notifications.js';

const MONITOR_INTERVAL_MS = 15_000;      // 15s polling cadence
const IST_OFFSET_MIN = 5 * 60 + 30;
const MARKET_OPEN_IST_MIN  =  9 * 60 + 15;
const MARKET_CLOSE_IST_MIN = 15 * 60 + 30;

let _running = false;
let _tickInFlight = false;
let _emaCache = new Map();    // key: `${underlying}:${tf}:${period}` → { at, value, tokenAndExch }

function _pad(n) { return String(n).padStart(2, '0'); }
function _fmtDate(d) {
  return `${d.getFullYear()}-${_pad(d.getMonth() + 1)}-${_pad(d.getDate())} ${_pad(d.getHours())}:${_pad(d.getMinutes())}`;
}
function _nowIstMinutes() {
  const utc = Date.now();
  const istMin = new Date(utc).getUTCHours() * 60 + new Date(utc).getUTCMinutes() + IST_OFFSET_MIN;
  return istMin % (24 * 60);
}
function _isMarketHours() {
  const m = _nowIstMinutes();
  return m >= MARKET_OPEN_IST_MIN && m < MARKET_CLOSE_IST_MIN;
}
function _log(...args) {
  const t = new Date().toISOString();
  process.stdout.write(`[auto-trade-monitor ${t}] ${args.join(' ')}\n`);
}

// Best-effort spot instrument lookup — reused across ticks so we don't hit
// instrument search every 15s. Lazy — populated on first monitor tick.
const _spotInst = new Map();  // underlying → { token, exch_seg }
async function _resolveSpot(underlying) {
  if (_spotInst.has(underlying)) return _spotInst.get(underlying);
  try {
    const mod = await import('../../angel-one/src/instruments.js');
    const inst = await mod.findIndex(underlying);
    if (inst) {
      const rec = { token: String(inst.token), exch_seg: inst.exch_seg };
      _spotInst.set(underlying, rec);
      return rec;
    }
  } catch (e) {
    _log(`_resolveSpot(${underlying}) failed:`, e.message);
  }
  return null;
}

// Fetch current EMA(period) on `tf` for underlying. Caches for 60s so we
// don't hammer historical-candles endpoint (which is rate-limited).
async function _getSpotEma(underlying, period, tf) {
  const key = `${underlying}:${tf}:${period}`;
  const cached = _emaCache.get(key);
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  const inst = await _resolveSpot(underlying);
  if (!inst) return null;
  const tfInterval = { '1m': 'ONE_MINUTE', '3m': 'THREE_MINUTE', '5m': 'FIVE_MINUTE', '15m': 'FIFTEEN_MINUTE' }[tf] || 'FIVE_MINUTE';
  const to   = new Date();
  const from = new Date(to.getTime() - (period + 30) * (tf === '1m' ? 60_000 : tf === '3m' ? 180_000 : tf === '5m' ? 300_000 : 900_000));
  try {
    const rows = await getCandles({
      exchange: inst.exch_seg, symboltoken: inst.token,
      interval: tfInterval, fromdate: _fmtDate(from), todate: _fmtDate(to),
    });
    if (!rows?.length || rows.length < period) return null;
    // Standard EMA seeded with SMA of first `period` closes.
    const closes = rows.map(r => +r[4]);
    let ema = closes.slice(0, period).reduce((a, b) => a + b, 0) / period;
    const k = 2 / (period + 1);
    for (let i = period; i < closes.length; i++) ema = closes[i] * k + ema * (1 - k);
    const lastClose = closes[closes.length - 1];
    _emaCache.set(key, { at: Date.now(), value: { ema, lastClose } });
    return { ema, lastClose };
  } catch (e) {
    _log(`_getSpotEma(${underlying}) failed:`, e.message);
    return null;
  }
}

// Compute realized P&L for a partial or full exit of a long-premium option.
// Both CE_buy and PE_buy are BUY on the option leg → profit when exit > entry.
function _computePnl(entry, exit, qty) {
  return (exit - entry) * qty;
}

// Place a SELL exit order for `qty` contracts. Paper mode returns a fake fill
// at the LTP passed in; live mode routes MARKET SELL to Angel (fastest exit).
async function _placeExit(order, qty, ltp, reason, paperMode) {
  if (paperMode) {
    return { fillPrice: ltp, broker: null };
  }
  if (!order.leg_symbol || !order.token || !order.exchange)
    throw new Error(`order ${order.id} missing leg_symbol/token/exchange for live exit`);
  const resp = await brokerPlaceOrder({
    variety: 'NORMAL',
    tradingsymbol: order.leg_symbol,
    symboltoken: String(order.token),
    transactiontype: 'SELL',
    exchange: order.exchange,
    ordertype: 'MARKET',        // Exit fast — SL and target exits need immediate fill.
    producttype: 'INTRADAY',
    duration: 'DAY',
    quantity: qty,
  });
  // We don't wait for confirmation here; the entry's status-refresh path
  // handles that. For MVP we assume the exit filled at LTP (which the next
  // order-book poll will correct if it fills differently).
  return { fillPrice: ltp, broker: resp };
}

// Update a row to a terminal state.
async function _closeOrder(order, exitPrice, exitReason, extraPnl = 0) {
  const remainingQty = order.status === 'partial'
    ? (order.qty - (order.t1_exit_qty || 0))
    : order.qty;
  const legPnl = _computePnl(Number(order.entry_price), exitPrice, remainingQty);
  const totalPnl = legPnl + Number(order.t1_realized_pnl || 0) + extraPnl;
  const statusMap = {
    t1: 'hit_t1', t2: 'hit_t2', sl: 'hit_sl', trail: 'hit_sl', eod: 'eod_square_off',
  };
  const status = statusMap[exitReason] || 'closed_manual';
  await pool.query(`
    UPDATE auto_trade_orders
       SET status = $1, exit_price = $2, realized_pnl = $3,
           exit_reason = $4, closed_at = NOW(), updated_at = NOW()
     WHERE id = $5
  `, [status, exitPrice, totalPnl, exitReason, order.id]);
  _log(`order#${order.id} ${order.underlying} → ${status} @ ₹${exitPrice.toFixed(2)} · P&L ₹${totalPnl.toFixed(0)} (${exitReason})`);
  // Refresh the row so the alert carries the just-written exit_price / realized_pnl.
  try {
    const r = await pool.query('SELECT * FROM auto_trade_orders WHERE id=$1', [order.id]);
    if (r.rows[0]) notifyAutoTrade('exit', { order: r.rows[0], reason: exitReason }).catch(() => {});
  } catch { /* alerts are best-effort */ }
}

// Handle a T1 hit under the scale-out style. Books half, updates status to
// 'partial', arms the trailing SL for the remaining half.
async function _bookHalfAtT1(order, t1Fill) {
  const halfQty = Math.floor(order.qty / 2);
  const t1Pnl = _computePnl(Number(order.entry_price), t1Fill, halfQty);
  await pool.query(`
    UPDATE auto_trade_orders
       SET status = 'partial',
           t1_exit_at = NOW(), t1_exit_price = $1, t1_exit_qty = $2,
           t1_realized_pnl = $3,
           trailed_stop_price = $4,
           peak_ltp = GREATEST(COALESCE(peak_ltp, 0), $5),
           updated_at = NOW()
     WHERE id = $6
  `, [t1Fill, halfQty, t1Pnl, order.stop_price, t1Fill, order.id]);
  _log(`order#${order.id} ${order.underlying} → PARTIAL (half exited at T1 ₹${t1Fill.toFixed(2)}, P&L ₹${t1Pnl.toFixed(0)}) — trailing remaining ${order.qty - halfQty}`);
  try {
    const r = await pool.query('SELECT * FROM auto_trade_orders WHERE id=$1', [order.id]);
    if (r.rows[0]) notifyAutoTrade('partial', { order: r.rows[0], halfQty, t1Fill, t1Pnl }).catch(() => {});
  } catch { /* alerts are best-effort */ }
}

// Process one order for one tick.
async function _tickOrder(order, cfg) {
  if (!order.token || !order.leg_symbol) {
    _log(`skip order#${order.id} — missing token/leg_symbol`);
    return;
  }
  // LTP fetch
  let ltp;
  try {
    const r = await getLtp({ exchange: order.exchange, tradingsymbol: order.leg_symbol, symboltoken: String(order.token) });
    ltp = Number(r?.ltp);
  } catch (e) {
    _log(`ltp fetch failed for order#${order.id}:`, e.message);
    return;
  }
  if (!Number.isFinite(ltp) || ltp <= 0) return;

  // Update peak_ltp (for trailing) and last_monitor_at every tick.
  await pool.query(`
    UPDATE auto_trade_orders
       SET peak_ltp = GREATEST(COALESCE(peak_ltp, 0), $1),
           last_monitor_at = NOW()
     WHERE id = $2
  `, [ltp, order.id]);

  const exitStyle = cfg.execution_config?.exit_style || 'HALF_T1_HALF_TRAIL_T2';
  const paperMode = order.paper_mode;
  const entry = Number(order.entry_price);
  const stop  = Number(order.trailed_stop_price ?? order.stop_price);
  const t1    = Number(order.target_1);
  const t2    = Number(order.target_2);

  // ── SL check (highest priority) ──────────────────────────────────
  if (Number.isFinite(stop) && stop > 0 && ltp <= stop) {
    const { fillPrice } = await _placeExit(order, order.qty - (order.t1_exit_qty || 0), ltp, 'sl', paperMode);
    await _closeOrder(order, fillPrice, 'sl');
    return;
  }

  // ── Trailing SL (only after T1 for HALF style; from entry for FULL_TRAIL) ──
  if (order.status === 'partial' || exitStyle === 'FULL_TRAIL') {
    const trailPeriod = cfg.execution_config?.trail_ema_period ?? 21;
    const trailTf     = cfg.execution_config?.trail_ema_timeframe || '5m';
    const emaData = await _getSpotEma(order.underlying, trailPeriod, trailTf);
    if (emaData) {
      const isCE = order.trade_type === 'CE_buy';
      const trailHit = isCE ? emaData.lastClose < emaData.ema : emaData.lastClose > emaData.ema;
      if (trailHit) {
        const remaining = order.qty - (order.t1_exit_qty || 0);
        const { fillPrice } = await _placeExit(order, remaining, ltp, 'trail', paperMode);
        await _closeOrder(order, fillPrice, 'trail');
        return;
      }
    }
  }

  // ── T2 (if we're already partial and this is the remaining half) ─
  if (order.status === 'partial' && Number.isFinite(t2) && t2 > 0 && ltp >= t2) {
    const remaining = order.qty - (order.t1_exit_qty || 0);
    const { fillPrice } = await _placeExit(order, remaining, ltp, 't2', paperMode);
    await _closeOrder(order, fillPrice, 't2');
    return;
  }

  // ── T1 (only for filled, not-yet-partial orders) ─────────────────
  if (order.status === 'filled' && Number.isFinite(t1) && t1 > 0 && ltp >= t1) {
    // Style resolution — 1-lot trades fall back to FULL_AT_T1 (can't split).
    const effectiveStyle = order.qty < order.lot_size * 2 || exitStyle === 'FULL_AT_T1'
      ? 'FULL_AT_T1' : exitStyle;
    if (effectiveStyle === 'FULL_AT_T1') {
      const { fillPrice } = await _placeExit(order, order.qty, ltp, 't1', paperMode);
      await _closeOrder(order, fillPrice, 't1');
    } else {
      // HALF_T1_HALF_TRAIL_T2 — book half, arm trailing SL for the other half.
      const halfQty = Math.floor(order.qty / 2);
      const { fillPrice } = await _placeExit(order, halfQty, ltp, 't1', paperMode);
      await _bookHalfAtT1({ ...order, entry_price: entry }, fillPrice);
    }
  }
}

// One monitor tick — fetch all open positions, process each.
async function _tick() {
  if (_tickInFlight) return;
  _tickInFlight = true;
  try {
    const cfgQ = await pool.query('SELECT * FROM auto_trade_config WHERE id=1');
    const cfg = cfgQ.rows[0];
    if (!cfg || !cfg.enabled) return;

    // EOD square-off
    const eod = String(cfg.execution_config?.eod_square_off_ist || '15:15');
    const [eh, em] = eod.split(':').map(Number);
    const eodMin = eh * 60 + em;
    const nowMin = _nowIstMinutes();
    const isEod = nowMin >= eodMin && nowMin < MARKET_CLOSE_IST_MIN + 30;

    const ordersQ = await pool.query(`
      SELECT * FROM auto_trade_orders
       WHERE status IN ('filled', 'partial')
       ORDER BY id ASC
    `);
    if (!ordersQ.rows.length) return;

    for (const order of ordersQ.rows) {
      try {
        if (isEod) {
          // Force close at LTP — same code path as SL but reason='eod'.
          let ltp;
          try {
            const r = await getLtp({ exchange: order.exchange, tradingsymbol: order.leg_symbol, symboltoken: String(order.token) });
            ltp = Number(r?.ltp);
          } catch { ltp = Number(order.peak_ltp) || Number(order.entry_price); }
          const remaining = order.qty - (order.t1_exit_qty || 0);
          const { fillPrice } = await _placeExit(order, remaining, ltp, 'eod', order.paper_mode);
          await _closeOrder(order, fillPrice, 'eod');
          continue;
        }
        await _tickOrder(order, cfg);
      } catch (e) {
        _log(`tick failed for order#${order.id}:`, e.message);
      }
    }
  } catch (e) {
    _log('tick error:', e.message);
  } finally {
    _tickInFlight = false;
  }
}

// Start the monitor. Idempotent — second call is a no-op.
export function startAutoTradeMonitor() {
  if (_running) return;
  _running = true;
  _log(`monitor started · ${MONITOR_INTERVAL_MS / 1000}s cadence · market-hours only (09:15-15:30 IST)`);
  // Kick immediately (helpful for tests) then interval.
  const gate = async () => {
    if (!_isMarketHours()) return;
    await _tick();
  };
  gate();
  setInterval(gate, MONITOR_INTERVAL_MS);
}

// Force one tick regardless of market hours — used by tests + the "manual
// refresh" endpoint the UI can call.
export async function forceTick() {
  await _tick();
}
