// Client mirror of ui/src/auto_trade_gate.js — same rules, computed locally
// so the "Place trade" button state is instant. Backend re-validates on
// POST so a stale client can't slip a bad order past.

import type { AutoTradeConfig, AngelBalance } from './autoTrade';
import type { Idea } from './types';

const LOT_SIZES: Record<string, number> = { NIFTY: 65, BANKNIFTY: 30, SENSEX: 20 };

export interface GateComputed {
  underlying: string;
  qty?: number;
  lots?: number;
  lot_size?: number;
  entry_price?: number;
  stop_price?: number | null;
  target_1?: number | null;
  target_2?: number | null;
  capital_needed?: number;
  allocated_cap?: number | null;
  allocation_mode?: string;
}
export interface GateResult {
  can_place: boolean;
  reason: string | null;
  computed: GateComputed;
}

function _effectiveAlloc(
  symCfg: AutoTradeConfig['symbols_config'][keyof AutoTradeConfig['symbols_config']] | undefined,
  availableCash: number | null,
): number {
  if (!symCfg?.enabled) return 0;
  if (symCfg.allocation_mode === 'FIXED')   return Number(symCfg.allocated_capital) || 0;
  if (symCfg.allocation_mode === 'PERCENT') return ((Number(symCfg.allocated_percent) || 0) / 100) * (availableCash || 0);
  return Number.POSITIVE_INFINITY;
}

export function evaluateGate(idea: Idea, cfg: AutoTradeConfig | null, balance: AngelBalance | null): GateResult {
  const availableCash = balance?.available_cash ?? null;
  const computed: GateComputed = { underlying: '' };
  if (!cfg) return { can_place: false, reason: 'Auto-trade config not loaded', computed };
  if (!cfg.enabled) return { can_place: false, reason: 'Master auto-trade is OFF', computed };

  const underlying = String(idea.symbol || '').replace(/^(NSE|BSE):/, '');
  computed.underlying = underlying;
  const symCfg = cfg.symbols_config[underlying as 'NIFTY' | 'BANKNIFTY' | 'SENSEX'];
  if (!symCfg) return { can_place: false, reason: `Unknown symbol ${underlying}`, computed };
  if (!symCfg.enabled) return { can_place: false, reason: `${underlying} is disabled in config`, computed };

  const conf = idea.confidence as string | undefined;
  const allow = cfg.filters_config.allow_confidences;
  if (conf && !allow.includes(conf as 'High' | 'Medium' | 'Low'))
    return { can_place: false, reason: `${conf}-confidence trades are excluded`, computed };

  const lots = Number(symCfg.lots) || 0;
  const lotSize = LOT_SIZES[underlying];
  if (!lots || !lotSize) return { can_place: false, reason: 'invalid lots/lot_size', computed };
  const qty = lots * lotSize;
  computed.qty = qty;
  computed.lots = lots;
  computed.lot_size = lotSize;

  const entry = Number(idea.enrichment?.premium?.entry ?? idea.premium_at_emit);
  if (!Number.isFinite(entry) || entry <= 0)
    return { can_place: false, reason: 'Idea missing entry premium', computed };
  computed.entry_price = entry;
  computed.stop_price = Number(idea.enrichment?.premium?.stop) || null;
  computed.target_1   = Number(idea.enrichment?.premium?.target_1) || null;
  computed.target_2   = Number(idea.enrichment?.premium?.target_2) || null;

  const capitalNeeded = entry * qty;
  computed.capital_needed = capitalNeeded;

  const alloc = _effectiveAlloc(symCfg, availableCash);
  computed.allocated_cap = Number.isFinite(alloc) ? alloc : null;
  computed.allocation_mode = symCfg.allocation_mode;

  const headroomPct = Number(cfg.execution_config.premium_headroom_pct) || 0;
  const effectiveCap = Number.isFinite(alloc) ? alloc * (1 - headroomPct / 100) : Number.POSITIVE_INFINITY;

  const fmt = (n: number) => Math.round(n).toLocaleString('en-IN');
  if (capitalNeeded > effectiveCap) {
    const modeLabel = symCfg.allocation_mode === 'PERCENT'
      ? `${symCfg.allocated_percent}% × ₹${fmt(availableCash || 0)} = ₹${fmt(alloc)}`
      : `₹${fmt(alloc)}`;
    return {
      can_place: false,
      reason: `Needs ₹${fmt(capitalNeeded)} (${qty} × ₹${entry.toFixed(2)}) but ${underlying} alloc = ${modeLabel}${headroomPct ? ` (${headroomPct}% headroom)` : ''}`,
      computed,
    };
  }
  if (symCfg.allocation_mode === 'MAX' && availableCash != null && capitalNeeded > availableCash) {
    return {
      can_place: false,
      reason: `MAX mode: needs ₹${fmt(capitalNeeded)} but Angel available = ₹${fmt(availableCash)}`,
      computed,
    };
  }
  return { can_place: true, reason: null, computed };
}
