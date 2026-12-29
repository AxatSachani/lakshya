// Pure R:R math — no DOM, no I/O. Everything the UI shows is derived from
// these functions, so behaviour is easy to reason about and unit-test.

import type { RrCalculationInput, RrTarget, TradeType } from '$lib/api/rr';

export interface TargetResult {
  price: number;
  label: string | null;
  allocation_pct: number;         // normalized to what actually gets used
  premium_change: number;         // per-unit ₹ move from entry (signed by direction)
  premium_change_pct: number;     // %
  gross_profit: number;           // ₹ over the whole position (before costs)
  net_profit: number;             // ₹ after estimated costs
  rr: number;                     // risk : reward ratio vs SL, e.g. 2.5 => 1:2.5
  portfolio_after_win: number;    // account_size + net_profit (if account_size given)
}

export interface RrResult {
  qty: number;                    // lots × lot_size (contracts)
  invested: number;               // entry_price × qty (buy side); premium collected for sell
  is_buy_side: boolean;
  sl_change: number;              // per-unit ₹ move to SL (signed by direction)
  sl_change_pct: number;
  gross_loss_at_sl: number;       // negative number
  net_loss_at_sl: number;
  break_even_price: number;       // where net P&L crosses zero (with costs on)
  cost_estimate: number;          // total round-trip costs on the position
  targets: TargetResult[];
  blended_rr: number | null;      // Σ(alloc_i * profit_i) / |loss_at_sl| — respects splits
  blended_expected_profit: number;// Σ(alloc_i * net_profit_i)
  account_risk_pct: number | null;// |net_loss| / account_size × 100
  portfolio_after_sl: number | null;
  max_profit: number;             // best net target
  max_loss: number;               // net loss at SL (negative)
}

// India equity-options tax stack (approximation; broker fees editable).
// STT is charged only on the SELL leg of options at 0.05% of premium (sell value).
// Exchange txn charge (NSE/BSE) ~0.03500%, SEBI ~₹10/crore, stamp ~0.003% on buy,
// GST 18% on (brokerage + txn + SEBI). Numbers are ballpark for retail zero-brokerage
// discount brokers; sufficient for an R:R sanity check, not a tax receipt.
function _estimateCosts(
  isBuySide: boolean,
  entry: number,
  exit: number,
  qty: number,
  brokeragePerLot: number,
  lots: number,
): number {
  const buyValue  = (isBuySide ? entry : exit) * qty;
  const sellValue = (isBuySide ? exit  : entry) * qty;
  const brokerage = brokeragePerLot * lots * 2;              // round-trip
  const stt       = sellValue * 0.0005;                       // 0.05% on options sell
  const txn       = (buyValue + sellValue) * 0.00035;         // exchange
  const sebi      = (buyValue + sellValue) * 0.000001;        // ~₹10/crore
  const stamp     = buyValue * 0.00003;                       // buy leg only
  const gst       = (brokerage + txn + sebi) * 0.18;
  return brokerage + stt + txn + sebi + stamp + gst;
}

function _isBuySide(t: TradeType): boolean {
  return t === 'CE_buy' || t === 'PE_buy';
}

// Normalize target allocations. If NONE of the targets carry a percentage,
// split evenly. If SOME do and SOME don't, distribute the remainder over the
// unfilled ones. Clamp so total never exceeds 100.
function _normalizeAllocations(targets: RrTarget[]): number[] {
  const n = targets.length;
  if (n === 0) return [];
  const raw = targets.map(t => (t.allocation_pct != null ? t.allocation_pct : NaN));
  const filledSum = raw.reduce((s, v) => s + (Number.isNaN(v) ? 0 : v), 0);
  const unfilled = raw.filter(v => Number.isNaN(v)).length;

  if (unfilled === n) {
    // No user allocations — split evenly.
    return Array(n).fill(100 / n);
  }
  if (unfilled === 0) {
    // All filled — trust the user but clamp total to 100 (pro-rata scale).
    const scale = filledSum > 0 ? Math.min(1, 100 / filledSum) : 0;
    return raw.map(v => v * scale);
  }
  // Mixed — split the leftover evenly across unfilled targets.
  const remainder = Math.max(0, 100 - filledSum);
  const each = remainder / unfilled;
  return raw.map(v => Number.isNaN(v) ? each : v);
}

export function compute(input: RrCalculationInput): RrResult {
  const isBuy = _isBuySide(input.trade_type);
  const qty = Math.max(0, input.lots * input.lot_size);
  const brokerage = input.brokerage_per_lot ?? 20;

  // Sign convention: for a buy, profit direction = +Δpremium; for a sell, inverse.
  const dirSign = isBuy ? 1 : -1;

  const invested = input.entry_price * qty;

  const slChange = (input.stop_price - input.entry_price) * dirSign;   // negative if SL is bad
  if (slChange > 0) {
    throw new RangeError(isBuy
      ? 'Stop price must not be above the entry price for a buy'
      : 'Stop price must not be below the entry price for a sell');
  }
  const slChangePct = input.entry_price > 0 ? (slChange / input.entry_price) * 100 : 0;

  const slCosts = input.include_costs
    ? _estimateCosts(isBuy, input.entry_price, input.stop_price, qty, brokerage, input.lots)
    : 0;
  const grossLossAtSl = slChange * qty;                                 // negative
  const netLossAtSl   = grossLossAtSl - slCosts;                        // more negative

  const allocations = _normalizeAllocations(input.targets);

  const targetResults: TargetResult[] = input.targets.map((t, i) => {
    const alloc = allocations[i] ?? 0;
    const premChange = (t.price - input.entry_price) * dirSign;
    const premChangePct = input.entry_price > 0 ? (premChange / input.entry_price) * 100 : 0;
    const grossProfit = premChange * qty;
    const costs = input.include_costs
      ? _estimateCosts(isBuy, input.entry_price, t.price, qty, brokerage, input.lots)
      : 0;
    const netProfit = grossProfit - costs;
    const rr = Math.abs(netLossAtSl) > 0 ? netProfit / Math.abs(netLossAtSl) : 0;
    return {
      price: t.price,
      label: t.label,
      allocation_pct: alloc,
      premium_change: premChange,
      premium_change_pct: premChangePct,
      gross_profit: grossProfit,
      net_profit: netProfit,
      rr,
      portfolio_after_win: (input.account_size ?? 0) + netProfit,
    };
  });

  // Blended R:R = weighted expected profit / |loss at SL|.
  // This assumes all targets get hit in sequence for their allocation share —
  // an upper-bound "if the plan works perfectly" number.
  const blendedProfit = targetResults.reduce(
    (s, tr) => s + (tr.allocation_pct / 100) * tr.net_profit, 0);
  const blendedRr = Math.abs(netLossAtSl) > 0 ? blendedProfit / Math.abs(netLossAtSl) : null;

  // Break-even: entry adjusted by per-unit round-trip cost.
  const perUnitCost = input.include_costs && qty > 0
    ? _estimateCosts(isBuy, input.entry_price, input.entry_price, qty, brokerage, input.lots) / qty
    : 0;
  const breakEven = isBuy ? input.entry_price + perUnitCost : input.entry_price - perUnitCost;

  const accountRiskPct = input.account_size && input.account_size > 0
    ? (Math.abs(netLossAtSl) / input.account_size) * 100
    : null;

  const maxProfit = targetResults.length
    ? Math.max(...targetResults.map(tr => tr.net_profit)) : 0;

  return {
    qty,
    invested,
    is_buy_side: isBuy,
    sl_change: slChange,
    sl_change_pct: slChangePct,
    gross_loss_at_sl: grossLossAtSl,
    net_loss_at_sl: netLossAtSl,
    break_even_price: breakEven,
    cost_estimate: slCosts,
    targets: targetResults,
    blended_rr: blendedRr,
    blended_expected_profit: blendedProfit,
    account_risk_pct: accountRiskPct,
    portfolio_after_sl: input.account_size != null ? input.account_size + netLossAtSl : null,
    max_profit: maxProfit,
    max_loss: netLossAtSl,
  };
}

// Reverse mode: given a target ₹ loss on SL, snap to whole lots that hit
// (or stay just below) that risk. Returns the number of lots.
export function lotsForRiskBudget(
  entry: number, stop: number, lotSize: number, riskBudget: number, tradeType: TradeType,
): number {
  const isBuy = _isBuySide(tradeType);
  const dirSign = isBuy ? 1 : -1;
  const perContractLoss = Math.abs((stop - entry) * dirSign);
  if (perContractLoss <= 0 || lotSize <= 0) return 0;
  const perLotLoss = perContractLoss * lotSize;
  return Math.max(0, Math.floor(riskBudget / perLotLoss));
}
