// Standalone Risk/Reward calculator API — CRUD on rr_calculations.
// Mounted under /api/archive/rr by ui/src/server.js. No dependency on the
// ideas engine, notifications, or telegram.

import express from 'express';
import { pool } from '../../archive/src/pool.js';
import { FALLBACK_LOT_SIZES } from './lot_sizes.js';

const SYMBOLS_WITH_PRESETS = new Set(['NIFTY', 'BANKNIFTY', 'SENSEX', 'FINNIFTY', 'MIDCPNIFTY']);
const TRADE_TYPES = new Set(['CE_buy', 'PE_buy', 'CE_sell', 'PE_sell']);

function _validate(body) {
  const errors = [];
  const symbol = String(body.symbol || '').toUpperCase().trim();
  if (!symbol) errors.push('symbol required');
  const trade_type = String(body.trade_type || 'CE_buy');
  if (!TRADE_TYPES.has(trade_type)) errors.push(`trade_type must be one of ${[...TRADE_TYPES].join(', ')}`);
  const lot_size = Number(body.lot_size);
  if (!Number.isFinite(lot_size) || lot_size <= 0) errors.push('lot_size must be positive');
  const lots = Number(body.lots);
  if (!Number.isInteger(lots) || lots <= 0) errors.push('lots must be positive integer');
  const entry_price = Number(body.entry_price);
  if (!Number.isFinite(entry_price) || entry_price <= 0) errors.push('entry_price must be positive');
  const stop_price = Number(body.stop_price);
  if (!Number.isFinite(stop_price) || stop_price < 0) errors.push('stop_price required');
  const targets = Array.isArray(body.targets) ? body.targets : [];
  if (targets.length === 0) errors.push('at least one target required');
  for (const [i, t] of targets.entries()) {
    if (!Number.isFinite(Number(t.price)) || Number(t.price) <= 0)
      errors.push(`targets[${i}].price must be positive`);
    if (t.allocation_pct != null) {
      const a = Number(t.allocation_pct);
      if (!Number.isFinite(a) || a < 0 || a > 100)
        errors.push(`targets[${i}].allocation_pct must be 0..100`);
    }
  }
  return {
    errors,
    row: errors.length ? null : {
      name: body.name ? String(body.name).slice(0, 120) : null,
      symbol,
      trade_type,
      lot_size,
      lots,
      entry_price,
      stop_price,
      targets: targets.map(t => ({
        price: Number(t.price),
        allocation_pct: t.allocation_pct != null ? Number(t.allocation_pct) : null,
        label: t.label ? String(t.label).slice(0, 40) : null,
      })),
      account_size: body.account_size != null ? Number(body.account_size) : null,
      brokerage_per_lot: body.brokerage_per_lot != null ? Number(body.brokerage_per_lot) : null,
      include_costs: Boolean(body.include_costs),
      notes: body.notes ? String(body.notes).slice(0, 2000) : null,
    },
  };
}

export function buildRrRouter() {
  const router = express.Router();

  // GET /api/archive/rr — list all, newest first
  router.get('/', async (_req, res) => {
    try {
      const q = `
        SELECT id, name, symbol, trade_type, lot_size, lots, entry_price, stop_price,
               targets, account_size, brokerage_per_lot, include_costs, notes,
               created_at, updated_at
          FROM rr_calculations
         ORDER BY updated_at DESC
         LIMIT 200
      `;
      const r = await pool.query(q);
      res.json({ rows: r.rows });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /api/archive/rr — create new
  router.post('/', async (req, res) => {
    const { errors, row } = _validate(req.body || {});
    if (errors.length) return res.status(400).json({ error: 'validation failed', details: errors });
    try {
      const q = `
        INSERT INTO rr_calculations
          (name, symbol, trade_type, lot_size, lots, entry_price, stop_price,
           targets, account_size, brokerage_per_lot, include_costs, notes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12)
        RETURNING *
      `;
      const r = await pool.query(q, [
        row.name, row.symbol, row.trade_type, row.lot_size, row.lots,
        row.entry_price, row.stop_price, JSON.stringify(row.targets),
        row.account_size, row.brokerage_per_lot, row.include_costs, row.notes,
      ]);
      res.json(r.rows[0]);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // PATCH /api/archive/rr/:id — update existing
  router.patch('/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad id' });
    const { errors, row } = _validate(req.body || {});
    if (errors.length) return res.status(400).json({ error: 'validation failed', details: errors });
    try {
      const q = `
        UPDATE rr_calculations
           SET name=$1, symbol=$2, trade_type=$3, lot_size=$4, lots=$5,
               entry_price=$6, stop_price=$7, targets=$8::jsonb,
               account_size=$9, brokerage_per_lot=$10, include_costs=$11,
               notes=$12, updated_at=NOW()
         WHERE id=$13
         RETURNING *
      `;
      const r = await pool.query(q, [
        row.name, row.symbol, row.trade_type, row.lot_size, row.lots,
        row.entry_price, row.stop_price, JSON.stringify(row.targets),
        row.account_size, row.brokerage_per_lot, row.include_costs, row.notes,
        id,
      ]);
      if (!r.rows[0]) return res.status(404).json({ error: 'not found' });
      res.json(r.rows[0]);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // DELETE /api/archive/rr/:id — hard delete (user "dismisses" a calc)
  router.delete('/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad id' });
    try {
      const r = await pool.query('DELETE FROM rr_calculations WHERE id=$1 RETURNING id', [id]);
      if (!r.rows[0]) return res.status(404).json({ error: 'not found' });
      res.json({ deleted: id });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // GET /api/archive/rr/presets — lot-size presets for the symbol dropdown
  router.get('/presets', (_req, res) => {
    res.json({
      lot_sizes: FALLBACK_LOT_SIZES,
      symbols_with_presets: [...SYMBOLS_WITH_PRESETS],
    });
  });

  return router;
}
