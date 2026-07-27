// Structural trigger engine.
//
// After the watchlist scorer flags a symbol as under directional pressure,
// the trigger engine looks for a structural entry — a moment where the
// market reacted at a level, not just an indicator cross.
//
// Trigger types (evaluated in this priority order):
//   1. pullback_ema20       — price pulled back to 5m EMA20 & closed back in trend direction
//   2. anchored_vwap_reclaim— price crossed session-open / prior-close anchored VWAP
//   3. key_level_reclaim    — spot reclaimed / rejected PDH/PDL/POC/VAH/VAL
//   4. fvg_entry            — spot entered a same-direction active FVG (partial state)
//   5. ob_reclaim           — spot returned to an active same-direction OB zone
//   6. higher_low_with_volume — 5m higher-low structure with volume expansion
//
// Returns first-matched trigger (or null). Each match has an anchor_price
// used to build the pullback-entry zone in C4.

import { listFvgZones, listOrderBlocks, getDailyLevels, db } from '../ui/src/db.js';
import { computeAnchoredVwaps } from '../angel-one/src/anchoredVwap.js';

// ── indicator helpers (local, minimal) ────────────────────────────
function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

// ── individual trigger checks ─────────────────────────────────────

function checkPullbackEma20(bars5m, direction, spot) {
  if (!bars5m || bars5m.length < 22) return null;
  const closes = bars5m.map((b) => b.close);
  const ema20 = ema(closes, 20);
  if (ema20 == null) return null;
  const last = bars5m.at(-1);
  const prev = bars5m.at(-2);

  // Bullish pullback: recent low touched or dipped below EMA20, then reclaimed.
  if (direction === 'bullish') {
    const touchedDown = bars5m.slice(-5).some((b) => b.low <= ema20);
    const reclaimed = last.close > ema20 && prev.close <= ema20 || (last.close > ema20 && touchedDown && last.close > last.open);
    if (reclaimed) return { type: 'pullback_ema20', anchor_price: +ema20.toFixed(2), detail: `5m pulled back to EMA20 (${ema20.toFixed(2)}) and reclaimed` };
  }
  if (direction === 'bearish') {
    const touchedUp = bars5m.slice(-5).some((b) => b.high >= ema20);
    const rejected = last.close < ema20 && prev.close >= ema20 || (last.close < ema20 && touchedUp && last.close < last.open);
    if (rejected) return { type: 'pullback_ema20', anchor_price: +ema20.toFixed(2), detail: `5m pulled up to EMA20 (${ema20.toFixed(2)}) and rejected` };
  }
  return null;
}

function checkAnchoredVwapReclaim(bars5m, direction, spot) {
  if (!bars5m?.length || spot == null) return null;
  const vwaps = computeAnchoredVwaps(bars5m, spot);
  if (!vwaps) return null;
  const prev = bars5m.at(-2);
  const anchors = [
    ['session_open', vwaps.session_open],
    ['prior_close', vwaps.prior_close],
    ['last_swing_lo', vwaps.last_swing_lo],
    ['last_swing_hi', vwaps.last_swing_hi],
  ];
  for (const [name, v] of anchors) {
    if (!v) continue;
    if (direction === 'bullish' && v.above && prev.close <= v.vwap) {
      return { type: 'anchored_vwap_reclaim', anchor_price: v.vwap, detail: `Reclaimed ${name} VWAP at ${v.vwap}` };
    }
    if (direction === 'bearish' && !v.above && prev.close >= v.vwap) {
      return { type: 'anchored_vwap_reclaim', anchor_price: v.vwap, detail: `Lost ${name} VWAP at ${v.vwap}` };
    }
  }
  return null;
}

function checkKeyLevelReclaim(symbol, direction, bars5m, spot) {
  if (!bars5m?.length || spot == null) return null;
  const today = new Date().toISOString().slice(0, 10);
  const levels = getDailyLevels(symbol, today);
  // Fall back to most recent row for that symbol
  const src = levels || db.prepare(`SELECT * FROM daily_levels WHERE symbol=? ORDER BY trade_date DESC LIMIT 1`).get(symbol);
  if (!src) return null;
  const candidates = ['pdh', 'pdl', 'poc', 'vah', 'val']
    .map((k) => ({ name: k.toUpperCase(), price: src[k] }))
    .filter((c) => c.price != null);
  const prev = bars5m.at(-2);
  for (const c of candidates) {
    if (direction === 'bullish' && spot > c.price && prev.close <= c.price) {
      return { type: 'key_level_reclaim', anchor_price: c.price, detail: `Reclaimed ${c.name} ${c.price}` };
    }
    if (direction === 'bearish' && spot < c.price && prev.close >= c.price) {
      return { type: 'key_level_reclaim', anchor_price: c.price, detail: `Lost ${c.name} ${c.price}` };
    }
  }
  return null;
}

function checkFvgEntry(symbol, direction, spot) {
  const zones = listFvgZones(symbol, { status: ['formed', 'partial'] });
  const same = zones.filter((z) => z.direction === direction);
  for (const z of same) {
    // Bullish FVG: expect price to dip into zone [bottom, top] and hold above bottom.
    if (direction === 'bullish' && spot >= z.bottom && spot <= z.top * 1.002) {
      return { type: 'fvg_entry', anchor_price: z.bottom, detail: `Entered bullish FVG [${z.bottom}, ${z.top}] on ${z.timeframe}`, fvg_id: z.id };
    }
    if (direction === 'bearish' && spot <= z.top && spot >= z.bottom * 0.998) {
      return { type: 'fvg_entry', anchor_price: z.top, detail: `Entered bearish FVG [${z.bottom}, ${z.top}] on ${z.timeframe}`, fvg_id: z.id };
    }
  }
  return null;
}

function checkObReclaim(symbol, direction, spot) {
  const obs = listOrderBlocks(symbol, { status: 'active' });
  const same = obs.filter((z) => z.direction === direction);
  for (const z of same) {
    // Bullish OB: price returned into zone and closed back above bottom
    if (direction === 'bullish' && spot >= z.bottom && spot <= z.top * 1.001) {
      return { type: 'ob_reclaim', anchor_price: z.bottom, detail: `Reclaimed bullish OB [${z.bottom}, ${z.top}] on ${z.timeframe} (disp ${z.displacement_atr}×ATR)`, ob_id: z.id };
    }
    if (direction === 'bearish' && spot <= z.top && spot >= z.bottom * 0.999) {
      return { type: 'ob_reclaim', anchor_price: z.top, detail: `Rejected bearish OB [${z.bottom}, ${z.top}] on ${z.timeframe} (disp ${z.displacement_atr}×ATR)`, ob_id: z.id };
    }
  }
  return null;
}

function checkHigherLowWithVolume(bars5m, direction) {
  if (!bars5m || bars5m.length < 10) return null;
  const recent = bars5m.slice(-8);
  // Simple heuristic: latest 3 lows form a higher-low progression AND
  // last bar volume ≥ 1.2× recent avg (or, for indices without volume, latest bar
  // range is expanded — pseudo-volume via range).
  const lows = recent.map((b) => b.low);
  const highs = recent.map((b) => b.high);
  const last = recent.at(-1);
  const avgVol = recent.slice(0, -1).reduce((s, b) => s + (b.volume || 0), 0) / (recent.length - 1);
  const volOk = avgVol > 0 ? last.volume >= 1.2 * avgVol : (last.high - last.low) >= 1.2 * ((recent.slice(0, -1).reduce((s, b) => s + (b.high - b.low), 0)) / (recent.length - 1));

  if (direction === 'bullish') {
    const higherLow = lows.slice(-3).every((v, i, arr) => i === 0 || v > arr[i - 1] * 0.999);
    if (higherLow && volOk) {
      return { type: 'higher_low_with_volume', anchor_price: last.low, detail: `Higher-low structure + volume expansion` };
    }
  }
  if (direction === 'bearish') {
    const lowerHigh = highs.slice(-3).every((v, i, arr) => i === 0 || v < arr[i - 1] * 1.001);
    if (lowerHigh && volOk) {
      return { type: 'higher_low_with_volume', anchor_price: last.high, detail: `Lower-high structure + volume expansion` };
    }
  }
  return null;
}

// ── main entry point ─────────────────────────────────────────────
/**
 * Evaluate all triggers for a symbol in a given direction. Returns the
 * first-matched trigger in priority order, or null.
 *
 * @param {object} ctx {
 *   symbol, direction, bars5m, spot,
 *   enabled?: { pullback_ema20, anchored_vwap_reclaim, key_level_reclaim, fvg_entry, ob_reclaim, higher_low_with_volume }
 * }
 */
export function evaluateTriggers(ctx) {
  const { symbol, direction, bars5m, spot, enabled = {} } = ctx;
  if (!direction || direction === 'flat') return null;
  const isOn = (name) => enabled[name] !== false;

  const checks = [
    isOn('pullback_ema20')          && (() => checkPullbackEma20(bars5m, direction, spot)),
    isOn('anchored_vwap_reclaim')   && (() => checkAnchoredVwapReclaim(bars5m, direction, spot)),
    isOn('key_level_reclaim')       && (() => checkKeyLevelReclaim(symbol, direction, bars5m, spot)),
    isOn('fvg_entry')               && (() => checkFvgEntry(symbol, direction, spot)),
    isOn('ob_reclaim')              && (() => checkObReclaim(symbol, direction, spot)),
    isOn('higher_low_with_volume')  && (() => checkHigherLowWithVolume(bars5m, direction)),
  ].filter(Boolean);

  for (const check of checks) {
    try {
      const r = check();
      if (r) return { ...r, direction, spot, symbol };
    } catch (e) {
      // one bad check shouldn't kill the rest
      process.stderr.write(`[triggers] ${symbol} check failed: ${e.message}\n`);
    }
  }
  return null;
}
