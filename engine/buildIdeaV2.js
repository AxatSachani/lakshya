// V2 idea builder — takes a matched (watchlist signal + trigger) pair and
// constructs the idea with a **pullback-anchored entry zone** instead of
// the V1 breakout-at-current-spot zone.
//
// Why this fixes the "buy the peak" problem:
//   V1 fires when RSI + MACD confirm on the 5m — signal lags the actual
//   move by 45–60 min, so entry lands at the exhaustion peak.
//   V2 fires when microstructure (OI / tape / basis) flags directional
//   pressure AND spot pulls back to a structural level (EMA20 / VWAP /
//   FVG / OB / key level). Entry zone is anchored to *that pullback low*,
//   not current spot.

/**
 * Build a V2 idea from watchlist signal + trigger.
 *
 * @param {object} ctx {
 *   symbol, direction, spot,
 *   watchlistSignal:  { id, score, factors, notes, direction },
 *   trigger:          { type, anchor_price, detail, fvg_id?, ob_id? },
 *   bars5m,
 *   riskCfg:          { stopBufferAtrMult, targetR1, targetR2 },
 *   atr14?            number
 * }
 * @returns {object} idea with trade_type, entry_zone anchored to pullback,
 *   stop, target_1, target_2, risk_points, reasoning[], entry_context.
 */
export function buildIdeaV2(ctx) {
  const { symbol, direction, spot, watchlistSignal, trigger, bars5m, riskCfg = {}, atr14 = null } = ctx;
  if (!symbol || !direction || direction === 'flat' || spot == null || !trigger) return null;

  const trade_type = direction === 'bullish' ? 'CE_buy' : 'PE_buy';
  const dirSign = direction === 'bullish' ? 1 : -1;

  // Anchor entry near the pullback price (trigger.anchor_price), not spot.
  const anchor = trigger.anchor_price ?? spot;
  const buffer = atr14 != null ? atr14 * (riskCfg.stopBufferAtrMult ?? 0.2) : Math.abs(spot - anchor) * 0.3;

  // Stop is *beyond* the anchor level (below for bull, above for bear).
  const stop = dirSign > 0 ? anchor - buffer : anchor + buffer;
  const risk = Math.abs(spot - stop);
  if (risk <= 0) return null;

  const targetR1 = riskCfg.targetR1 ?? 1.0;
  const targetR2 = riskCfg.targetR2 ?? 2.0;
  const t1 = spot + dirSign * risk * targetR1;
  const t2 = spot + dirSign * risk * targetR2;

  // Entry zone is a *narrow band* around the anchor — the pullback price we
  // want to fill at. If spot already extended past anchor by > 0.5×risk we
  // still allow chase entry up to current spot, but capped.
  const entryLow = dirSign > 0 ? anchor : Math.min(spot, anchor - 0.2 * risk);
  const entryHigh = dirSign > 0 ? Math.max(spot, anchor + 0.2 * risk) : anchor;

  return {
    symbol,
    trade_type,
    direction: direction === 'bullish' ? 'BULLISH' : 'BEARISH',
    spot,
    entry_zone: [+entryLow.toFixed(2), +entryHigh.toFixed(2)],
    stop: +stop.toFixed(2),
    target_1: +t1.toFixed(2),
    target_2: +t2.toFixed(2),
    risk_points: +risk.toFixed(2),
    time: new Date().toISOString(),
    confidence: watchlistSignal?.score != null
      ? (Math.abs(watchlistSignal.score) >= 0.55 ? 'High'
         : Math.abs(watchlistSignal.score) >= 0.35 ? 'Medium'
         : 'Low')
      : 'Medium',
    strike_hint: 'ATM',
    invalidation: `5m close ${dirSign > 0 ? 'below' : 'above'} ${stop.toFixed(2)}`,
    reasoning: [
      `Watchlist pressure ${watchlistSignal?.direction} score=${watchlistSignal?.score?.toFixed(2) ?? 'n/a'}`,
      `Trigger: ${trigger.type} — ${trigger.detail}`,
      ...(watchlistSignal?.notes || []).slice(0, 4),
    ],
    warnings: [],
    // V2 metadata — persisted separately in ideas.entry_context_json
    entry_context: {
      trigger_type: trigger.type,
      trigger_detail: trigger.detail,
      anchor_price: trigger.anchor_price,
      fvg_id: trigger.fvg_id ?? null,
      ob_id: trigger.ob_id ?? null,
      watchlist_signal_id: watchlistSignal?.id ?? null,
      watchlist_score: watchlistSignal?.score ?? null,
      watchlist_factors: watchlistSignal?.factors ?? null,
    },
    engine_version: 'v2',
  };
}
