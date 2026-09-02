// Auto-trade config API — Phase 1 (storage only, no order-placement).
// Mounted under /api/archive/auto-trade by ui/src/server.js.
//
// Two endpoints:
//   GET  /config          → whole config blob (singleton row)
//   PUT  /config          → replace whole config (validated + normalized)
//
// Validation is strict on structure but forgiving on missing sub-keys — we
// merge into the existing row so partial saves are safe. SL order type is
// LOCKED to SL_LIMIT per user rule (SL-Market gets hunted on illiquid
// strikes then reverses) — any attempt to set SL_MARKET is coerced back.

import express from 'express';
import { pool } from '../../archive/src/pool.js';
import { getRms } from '../../angel-one/src/client.js';

const KNOWN_SYMBOLS      = ['NIFTY', 'BANKNIFTY', 'SENSEX'];
const KNOWN_CONFIDENCES  = ['High', 'Medium', 'Low'];
const KNOWN_EXIT_STYLES  = ['HALF_T1_HALF_TRAIL_T2', 'FULL_AT_T1', 'FULL_TRAIL'];
const KNOWN_ENTRY_TYPES  = ['LIMIT', 'MARKET'];
const KNOWN_ALLOC_MODES  = ['FIXED', 'PERCENT', 'MAX'];

function _numOrNull(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  if (min != null && n < min) return null;
  if (max != null && n > max) return null;
  return n;
}
function _hhmm(s) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || '')) ? s : null;
}

function _validate(body, existing) {
  const errors = [];
  const out = { ...existing };

  if (typeof body.enabled === 'boolean')     out.enabled = body.enabled;
  if (typeof body.paper_mode === 'boolean')  out.paper_mode = body.paper_mode;

  // ── symbols_config ─────────────────────────────────────────────
  if (body.symbols_config && typeof body.symbols_config === 'object') {
    const sc = { ...(existing.symbols_config || {}) };
    for (const sym of KNOWN_SYMBOLS) {
      const src = body.symbols_config[sym];
      if (!src) continue;
      const prev = sc[sym] || {};
      const lots = _numOrNull(src.lots, 1, 200);
      const alloc = _numOrNull(src.allocated_capital, 0, 100_000_000);
      const pct   = _numOrNull(src.allocated_percent, 0, 100);
      const mode  = KNOWN_ALLOC_MODES.includes(src.allocation_mode) ? src.allocation_mode : prev.allocation_mode || 'FIXED';
      if (src.lots != null && lots == null)
        errors.push(`${sym}.lots must be an integer 1..200`);
      if (src.allocated_capital != null && alloc == null)
        errors.push(`${sym}.allocated_capital must be a non-negative number`);
      if (src.allocated_percent != null && pct == null)
        errors.push(`${sym}.allocated_percent must be 0..100`);
      sc[sym] = {
        enabled: typeof src.enabled === 'boolean' ? src.enabled : (prev.enabled ?? false),
        lots: lots != null ? Math.floor(lots) : (prev.lots ?? 1),
        allocation_mode: mode,
        allocated_capital: alloc != null ? alloc : (prev.allocated_capital ?? 0),
        allocated_percent: pct != null ? pct : (prev.allocated_percent ?? 0),
      };
    }
    out.symbols_config = sc;
  }

  // ── filters_config ─────────────────────────────────────────────
  if (body.filters_config && typeof body.filters_config === 'object') {
    const fc = { ...(existing.filters_config || {}) };
    if (Array.isArray(body.filters_config.allow_confidences)) {
      const cleaned = body.filters_config.allow_confidences
        .filter(c => KNOWN_CONFIDENCES.includes(c));
      fc.allow_confidences = cleaned.length ? cleaned : ['High'];  // never allow empty
    }
    const mcp = _numOrNull(body.filters_config.max_concurrent_positions, 1, 20);
    if (mcp != null) fc.max_concurrent_positions = Math.floor(mcp);
    const dll = _numOrNull(body.filters_config.daily_loss_limit_rupees, 0, 10_000_000);
    if (dll != null) fc.daily_loss_limit_rupees = dll;
    out.filters_config = fc;
  }

  // ── execution_config ───────────────────────────────────────────
  if (body.execution_config && typeof body.execution_config === 'object') {
    const ec = { ...(existing.execution_config || {}) };
    const src = body.execution_config;

    if (KNOWN_ENTRY_TYPES.includes(src.entry_order_type)) ec.entry_order_type = src.entry_order_type;
    const els = _numOrNull(src.entry_limit_slippage_pct, 0, 25);
    if (els != null) ec.entry_limit_slippage_pct = els;

    // SL type is LOCKED to SL_LIMIT — any attempt to change it is silently coerced.
    ec.sl_order_type = 'SL_LIMIT';
    const sls = _numOrNull(src.sl_limit_slippage_pct, 0, 25);
    if (sls != null) ec.sl_limit_slippage_pct = sls;

    if (KNOWN_EXIT_STYLES.includes(src.exit_style)) ec.exit_style = src.exit_style;
    const tep = _numOrNull(src.trail_ema_period, 2, 200);
    if (tep != null) ec.trail_ema_period = Math.floor(tep);
    if (['1m','3m','5m','15m'].includes(src.trail_ema_timeframe))
      ec.trail_ema_timeframe = src.trail_ema_timeframe;

    if (_hhmm(src.eod_square_off_ist)) ec.eod_square_off_ist = src.eod_square_off_ist;
    const phr = _numOrNull(src.premium_headroom_pct, 0, 50);
    if (phr != null) ec.premium_headroom_pct = phr;

    out.execution_config = ec;
  }

  // Cross-validation: sum of FIXED-only ≤ sanity cap. Percentage/max
  // participation is evaluated at order time against live Angel cash, so we
  // can't enforce it here — the UI does the against-Angel check.
  const fixedTotal = Object.values(out.symbols_config || {})
    .filter(c => c.allocation_mode === 'FIXED' && c.enabled)
    .reduce((s, c) => s + (Number(c.allocated_capital) || 0), 0);
  if (fixedTotal > 10_000_000)
    errors.push(`Total FIXED allocation ₹${fixedTotal.toLocaleString('en-IN')} exceeds sanity cap of ₹1 crore`);

  return { errors, row: errors.length ? null : out };
}

async function _loadOrInit() {
  const r = await pool.query('SELECT * FROM auto_trade_config WHERE id=1');
  if (r.rows[0]) return r.rows[0];
  // Table's INSERT..ON CONFLICT DO NOTHING should have seeded this. If it's
  // somehow missing, fail loudly rather than silently constructing an empty
  // config that could confuse Phase 2's execution engine.
  throw new Error('auto_trade_config row missing — migration 013 not applied?');
}

export function buildAutoTradeRouter() {
  const router = express.Router();

  router.get('/config', async (_req, res) => {
    try {
      const row = await _loadOrInit();
      res.json(row);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Angel account balance — RMS snapshot. Used by the config UI to show
  // real available cash and validate allocations. Angel might rate-limit or
  // fail; response is best-effort. Cache in-process for 15s so a chatty
  // config UI doesn't hammer the endpoint.
  let _balanceCache = { at: 0, data: null, error: null };
  router.get('/balance', async (_req, res) => {
    const now = Date.now();
    if (now - _balanceCache.at < 15_000 && _balanceCache.data) {
      return res.json({ ..._balanceCache.data, cached: true });
    }
    try {
      const rms = await getRms();
      if (!rms) {
        _balanceCache = { at: now, data: null, error: 'RMS empty' };
        return res.status(503).json({ error: 'Angel RMS returned no data' });
      }
      const data = {
        available_cash:   Number(rms.availablecash) || 0,
        net:              Number(rms.net) || 0,
        m2m_realized:     Number(rms.m2mrealized) || 0,
        m2m_unrealized:   Number(rms.m2munrealized) || 0,
        available_margin: Number(rms.availablelimitmargin) || 0,
        utilised:         Number(rms.utiliseddebits) || 0,
        raw: rms,
        fetched_at: new Date(now).toISOString(),
      };
      _balanceCache = { at: now, data, error: null };
      res.json({ ...data, cached: false });
    } catch (e) {
      _balanceCache = { at: now, data: null, error: e.message };
      res.status(502).json({ error: `Angel getRMS failed: ${e.message}` });
    }
  });

  router.put('/config', async (req, res) => {
    try {
      const existing = await _loadOrInit();
      const { errors, row } = _validate(req.body || {}, existing);
      if (errors.length) return res.status(400).json({ error: 'validation failed', details: errors });
      const q = `
        UPDATE auto_trade_config
           SET enabled=$1, paper_mode=$2,
               symbols_config=$3::jsonb,
               filters_config=$4::jsonb,
               execution_config=$5::jsonb,
               updated_at=NOW()
         WHERE id=1
         RETURNING *
      `;
      const r = await pool.query(q, [
        row.enabled, row.paper_mode,
        JSON.stringify(row.symbols_config),
        JSON.stringify(row.filters_config),
        JSON.stringify(row.execution_config),
      ]);
      res.json(r.rows[0]);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return router;
}
