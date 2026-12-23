// Auto-trade gate — the pure rules that decide whether an idea is eligible
// for a place-trade click. Used by:
//   · backend POST /orders as the authoritative check
//   · backend GET  /orders/gate/:idea_id so the client can render disabled buttons
//   · client (mirrored in ui/v2/src/lib/api/autoTradeGate.ts) for instant UX
//
// Returns { can_place: boolean, reason: string|null, computed: {…} }. Never
// throws; validation errors go into `reason` for a UI-friendly message.

import { FALLBACK_LOT_SIZES as LOT_SIZES } from './lot_sizes.js';

// Effective ₹ allocated for the symbol given live Angel available cash.
// FIXED   → hard capital
// PERCENT → (percent/100) × available_cash
// MAX     → Infinity (unbounded)
function _effectiveAlloc(symCfg, availableCash) {
  if (!symCfg?.enabled) return 0;
  if (symCfg.allocation_mode === 'FIXED')   return Number(symCfg.allocated_capital) || 0;
  if (symCfg.allocation_mode === 'PERCENT') return ((Number(symCfg.allocated_percent) || 0) / 100) * (availableCash || 0);
  return Infinity;  // MAX
}

/**
 * Gate an idea against the config.
 * @param {object} idea    — DB row from `ideas`
 * @param {object} cfg     — auto_trade_config row
 * @param {number} availableCash — Angel available_cash (used for PERCENT mode)
 * @returns {object}
 */
export function evaluateGate(idea, cfg, availableCash) {
  const computed = {};
  if (!cfg) return { can_place: false, reason: 'auto-trade config not loaded', computed };
  if (!cfg.enabled) return { can_place: false, reason: 'Master auto-trade is OFF', computed };

  const underlying = String(idea?.symbol || '').replace(/^(NSE|BSE):/, '');
  computed.underlying = underlying;
  const symCfg = cfg.symbols_config?.[underlying];
  if (!symCfg) return { can_place: false, reason: `Unknown symbol ${underlying}`, computed };
  if (!symCfg.enabled) return { can_place: false, reason: `${underlying} is disabled in config`, computed };

  const conf = idea?.confidence;
  const allow = cfg.filters_config?.allow_confidences || [];
  if (conf && !allow.includes(conf))
    return { can_place: false, reason: `${conf}-confidence trades are excluded by filter`, computed };

  const lots = Number(symCfg.lots) || 0;
  const lotSize = LOT_SIZES[underlying];
  if (!lots || !lotSize) return { can_place: false, reason: 'invalid lots/lot_size', computed };
  const qty = lots * lotSize;
  computed.qty = qty;
  computed.lots = lots;
  computed.lot_size = lotSize;

  const entry = Number(idea?.enrichment?.premium?.entry ?? idea?.premium_at_emit);
  if (!Number.isFinite(entry) || entry <= 0)
    return { can_place: false, reason: 'idea missing entry premium', computed };
  computed.entry_price = entry;
  computed.stop_price = Number(idea?.enrichment?.premium?.stop) || null;
  computed.target_1   = Number(idea?.enrichment?.premium?.target_1) || null;
  computed.target_2   = Number(idea?.enrichment?.premium?.target_2) || null;

  const capitalNeeded = entry * qty;
  computed.capital_needed = capitalNeeded;

  const alloc = _effectiveAlloc(symCfg, availableCash);
  computed.allocated_cap = Number.isFinite(alloc) ? alloc : null;   // null for MAX
  computed.allocation_mode = symCfg.allocation_mode;

  // Premium headroom check — even in FIXED/PERCENT modes, require capital
  // needed ≤ alloc × (1 - headroom%). Prevents "just barely fits" trades that
  // then blow the budget on entry slippage.
  const headroomPct = Number(cfg.execution_config?.premium_headroom_pct) || 0;
  const effectiveCap = Number.isFinite(alloc) ? alloc * (1 - headroomPct / 100) : Infinity;

  if (capitalNeeded > effectiveCap) {
    const modeLabel = symCfg.allocation_mode === 'PERCENT'
      ? `${symCfg.allocated_percent}% × ₹${Math.round(availableCash || 0).toLocaleString('en-IN')} = ₹${Math.round(alloc).toLocaleString('en-IN')}`
      : `₹${Math.round(alloc).toLocaleString('en-IN')}`;
    return {
      can_place: false,
      reason: `Trade needs ₹${Math.round(capitalNeeded).toLocaleString('en-IN')} (${qty} × ₹${entry.toFixed(2)}) but ${underlying} allocation is ${modeLabel}${headroomPct ? ` (${headroomPct}% headroom applied)` : ''}`,
      computed,
    };
  }

  // MAX mode — also gate on actual live cash so we don't try to place an
  // order the broker will reject.
  if (symCfg.allocation_mode === 'MAX' && availableCash != null && capitalNeeded > availableCash) {
    return {
      can_place: false,
      reason: `MAX mode: trade needs ₹${Math.round(capitalNeeded).toLocaleString('en-IN')} but Angel available cash is ₹${Math.round(availableCash).toLocaleString('en-IN')}`,
      computed,
    };
  }

  return { can_place: true, reason: null, computed };
}
