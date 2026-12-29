import { describe, expect, it } from 'vitest';
import { compute, lotsForRiskBudget } from './calc';
import type { RrCalculationInput } from '$lib/api/rr';

// Hand-worked base case: buy 2 lots x 50 = 100 contracts at ₹100,
// stop ₹80 (₹20 risk per contract => ₹2,000), one target at ₹150.
function input(over: Partial<RrCalculationInput> = {}): RrCalculationInput {
  return {
    name: null, symbol: 'NIFTY', trade_type: 'CE_buy',
    lot_size: 50, lots: 2, entry_price: 100, stop_price: 80,
    targets: [{ price: 150, allocation_pct: 100, label: 'T1' }],
    account_size: 100_000, brokerage_per_lot: 20, include_costs: false,
    notes: null, ...over,
  };
}

describe('compute', () => {
  it('one target, long CE, no costs', () => {
    const r = compute(input());
    expect(r.qty).toBe(100);
    expect(r.invested).toBe(10_000);
    expect(r.is_buy_side).toBe(true);
    expect(r.sl_change).toBe(-20);
    expect(r.sl_change_pct).toBe(-20);
    expect(r.gross_loss_at_sl).toBe(-2_000);
    expect(r.net_loss_at_sl).toBe(-2_000);
    expect(r.cost_estimate).toBe(0);
    expect(r.break_even_price).toBe(100);
    expect(r.targets).toHaveLength(1);
    expect(r.targets[0]).toMatchObject({
      allocation_pct: 100, premium_change: 50, premium_change_pct: 50,
      gross_profit: 5_000, net_profit: 5_000, rr: 2.5, portfolio_after_win: 105_000,
    });
    expect(r.blended_rr).toBe(2.5);
    expect(r.blended_expected_profit).toBe(5_000);
    expect(r.max_profit).toBe(5_000);
    expect(r.max_loss).toBe(-2_000);
    expect(r.account_risk_pct).toBe(2);
    expect(r.portfolio_after_sl).toBe(98_000);
  });

  it('several targets with 50/50 exits blend the profit', () => {
    // T1 ₹120 => +₹2,000, T2 ₹160 => +₹6,000; half at each => ₹4,000.
    const r = compute(input({ targets: [
      { price: 120, allocation_pct: 50, label: 'T1' },
      { price: 160, allocation_pct: 50, label: 'T2' },
    ] }));
    expect(r.targets.map(t => t.net_profit)).toEqual([2_000, 6_000]);
    expect(r.targets.map(t => t.rr)).toEqual([1, 3]);
    expect(r.blended_expected_profit).toBe(4_000);
    expect(r.blended_rr).toBe(2);
    expect(r.max_profit).toBe(6_000);
  });

  it('splits evenly when no target carries an allocation', () => {
    const r = compute(input({ targets: [
      { price: 120, allocation_pct: null, label: null },
      { price: 160, allocation_pct: null, label: null },
    ] }));
    expect(r.targets.map(t => t.allocation_pct)).toEqual([50, 50]);
  });

  it('long PE profits from a premium rise, same as long CE', () => {
    const r = compute(input({ trade_type: 'PE_buy' }));
    expect(r.is_buy_side).toBe(true);
    expect(r.targets[0].net_profit).toBe(5_000);
    expect(r.net_loss_at_sl).toBe(-2_000);
  });

  it('short CE profits when the premium falls toward the target', () => {
    // Sell at ₹100, stop ₹120 (₹2,000 risk), target ₹60 (+₹40 x 100).
    const r = compute(input({ trade_type: 'CE_sell', stop_price: 120,
      targets: [{ price: 60, allocation_pct: 100, label: 'T1' }] }));
    expect(r.is_buy_side).toBe(false);
    expect(r.sl_change).toBe(-20);
    expect(r.net_loss_at_sl).toBe(-2_000);
    expect(r.targets[0].premium_change).toBe(40);
    expect(r.targets[0].net_profit).toBe(4_000);
    expect(r.blended_rr).toBe(2);
    expect(r.break_even_price).toBe(100);
  });

  it('with costs, net figures and break-even include the tax stack', () => {
    const r = compute(input({ include_costs: true }));
    // SL leg (buy ₹10,000 / sell ₹8,000, brokerage ₹80 round-trip):
    // 80 + STT 4 + txn 6.30 + SEBI 0.018 + stamp 0.30 + GST 15.53724.
    expect(r.cost_estimate).toBeCloseTo(106.15524, 5);
    expect(r.net_loss_at_sl).toBeCloseTo(-2_106.15524, 5);
    // Target leg (sell ₹15,000): 80 + 7.50 + 8.75 + 0.025 + 0.30 + 15.9795.
    expect(r.targets[0].net_profit).toBeCloseTo(5_000 - 112.5545, 5);
    // Break-even uses round-trip cost at entry (₹107.9836 over 100 contracts).
    expect(r.break_even_price).toBeCloseTo(101.079836, 6);
    expect(r.account_risk_pct).toBeCloseTo(2.10615524, 5);
  });

  it('rejects a stop on the profit side of entry', () => {
    expect(() => compute(input({ stop_price: 120 }))).toThrow(/stop/i);
    expect(() => compute(input({ trade_type: 'PE_sell', stop_price: 80 }))).toThrow(/stop/i);
  });

  it('no account size means no risk percentage', () => {
    const r = compute(input({ account_size: null }));
    expect(r.account_risk_pct).toBeNull();
    expect(r.portfolio_after_sl).toBeNull();
  });
});

describe('lotsForRiskBudget', () => {
  it('snaps down to whole lots inside the budget', () => {
    // ₹20 risk x 50 lot size = ₹1,000 per lot; ₹5,500 budget => 5 lots.
    expect(lotsForRiskBudget(100, 80, 50, 5_500, 'CE_buy')).toBe(5);
    expect(lotsForRiskBudget(100, 120, 50, 5_500, 'CE_sell')).toBe(5);
    expect(lotsForRiskBudget(100, 100, 50, 5_500, 'CE_buy')).toBe(0);
  });
});
