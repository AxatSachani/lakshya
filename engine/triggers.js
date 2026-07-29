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

// P3.V2.2: DISPLACEMENT + RECLAIM + RETEST pattern detector.
//
// The Wyckoff / SMC "reclaim" is a three-phase move — not a single crossover.
// Firing on a single bar's close crossover (what the old code did) means the
// entry price equals the reference level equals the stop, so the trade dies
// in 1-2 bars of noise. The pattern this looks for:
//
//   Bullish reclaim of level L (support flipped after false break down):
//     1. DISPLACEMENT bar (index d): broke down through L
//        - bar.low <= L_at_bar_d * (1 - minBreakPct)
//        - bar.range >= minRangeExp * avg(range) of prior bars (someone paid)
//     2. RECLAIM CLOSE (index r > d): closed back above L
//        - bar.close >= L_at_bar_r * (1 + minReclaimMargin)
//        - meaning the break failed, buyers stepped in.
//     3. RETEST (last bar): dipped near L but held above displacement.low
//        - bar.low >= displacement.low
//        - bar.close > L_at_last_bar
//        - shape check: close >= open OR body >= 40% of range
//
// Bearish mirror. `level` may be a scalar (fixed L for OB/key-level) or a
// per-bar array (aVWAP series). Returns { displacement_idx, reclaim_idx,
// retest_bar, anchor_price } or null.
//
// The RETURNED anchor_price is the displacement bar's LOW (bull) or HIGH
// (bear), NOT the level itself — so buildIdeaV2's stop = anchor - 0.2×ATR
// sits below the structural break point, giving the trade real room.
function findDisplacementRetest(bars, level, direction, {
  lookback = 8,
  minBreakPct = 0.0005,      // >= 5 bps break to count as displacement
  minReclaimMargin = 0.0003, // >= 3 bps reclaim margin
  minRangeExp = 1.15,        // displacement bar range >= 1.15× avg
  minReclaimBars = 1,        // at least 1 bar between displacement and retest
  maxDisplacementAge = 8,    // displacement can't be older than N bars
} = {}) {
  if (!bars || bars.length < lookback + 3) return null;
  const bullish = direction === 'bullish';

  // Level accessor: scalar → same for all bars; array → indexed.
  const levelAt = (i) => Array.isArray(level) ? level[i] : level;
  const lastIdx = bars.length - 1;

  // Baseline range for expansion check — mean bar-range over the prior 10
  // bars before the search window.
  const rangeWindow = bars.slice(Math.max(0, lastIdx - lookback - 10), Math.max(0, lastIdx - lookback));
  const avgRange = rangeWindow.length
    ? rangeWindow.reduce((s, b) => s + (b.high - b.low), 0) / rangeWindow.length
    : null;

  // Scan the last `lookback` bars newest-first for a displacement bar.
  const searchStart = Math.max(0, lastIdx - lookback);
  let dispIdx = -1;
  for (let i = lastIdx - 1; i >= searchStart; i--) {  // exclude last bar (that's the retest)
    const b = bars[i];
    const L = levelAt(i);
    if (L == null) continue;
    const brokeThrough = bullish
      ? b.low <= L * (1 - minBreakPct)
      : b.high >= L * (1 + minBreakPct);
    if (!brokeThrough) continue;
    if (avgRange != null && avgRange > 0) {
      const rng = b.high - b.low;
      if (rng < minRangeExp * avgRange) continue;
    }
    dispIdx = i;
    break;  // most recent qualifying displacement wins
  }
  if (dispIdx < 0) return null;
  if (lastIdx - dispIdx > maxDisplacementAge) return null;

  // Between displacement and retest, find a bar that closed back on the
  // trade side (reclaim close).
  let reclaimIdx = -1;
  for (let i = dispIdx + 1; i <= lastIdx - minReclaimBars; i++) {
    const b = bars[i];
    const L = levelAt(i);
    if (L == null) continue;
    const closedBack = bullish
      ? b.close >= L * (1 + minReclaimMargin)
      : b.close <= L * (1 - minReclaimMargin);
    if (closedBack) { reclaimIdx = i; break; }
  }
  if (reclaimIdx < 0) return null;

  // Retest = last bar. Requirements:
  //   - held above displacement.low (bull) / below displacement.high (bear)
  //   - closed on trade side of level
  //   - shape: bullish body OR body-share >= 0.4 of range
  const disp = bars[dispIdx];
  const retest = bars[lastIdx];
  const L_now = levelAt(lastIdx);
  if (L_now == null) return null;
  const heldStructural = bullish
    ? retest.low >= disp.low
    : retest.high <= disp.high;
  if (!heldStructural) return null;
  const closedRight = bullish ? retest.close > L_now : retest.close < L_now;
  if (!closedRight) return null;
  const bodyOK = bullish ? retest.close >= retest.open : retest.close <= retest.open;
  const bodyShare = (retest.high - retest.low) > 0
    ? Math.abs(retest.close - retest.open) / (retest.high - retest.low)
    : 0;
  if (!bodyOK && bodyShare < 0.4) return null;

  return {
    displacement_idx: dispIdx,
    displacement_bar: disp,
    reclaim_idx: reclaimIdx,
    retest_bar: retest,
    anchor_price: bullish ? +disp.low.toFixed(2) : +disp.high.toFixed(2),
    level_now: +L_now.toFixed(2),
    bars_since_displacement: lastIdx - dispIdx,
    range_expansion: avgRange && avgRange > 0 ? +((disp.high - disp.low) / avgRange).toFixed(2) : null,
  };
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

// P3.V2.2: rebuild. Old code fired on a single-bar close crossover, which
// meant entry ≈ level ≈ stop → 1-2 bar deaths (avg 1.7 bars-to-outcome in
// prod). New code requires the full displacement→reclaim→retest sequence
// and anchors stop to the displacement bar's extreme, giving real room.
function checkAnchoredVwapReclaim(bars5m, direction, spot) {
  if (!bars5m?.length || spot == null) return null;
  const vwaps = computeAnchoredVwaps(bars5m, spot);
  if (!vwaps) return null;
  const anchors = [
    ['session_open', vwaps.session_open],
    ['prior_close', vwaps.prior_close],
    ['last_swing_lo', vwaps.last_swing_lo],
    ['last_swing_hi', vwaps.last_swing_hi],
  ];
  for (const [name, v] of anchors) {
    if (!v?.series) continue;
    const match = findDisplacementRetest(bars5m, v.series, direction);
    if (match) {
      const verb = direction === 'bullish' ? 'reclaimed' : 'lost';
      return {
        type: 'anchored_vwap_reclaim',
        anchor_price: match.anchor_price,
        detail: `${verb} ${name} aVWAP (${v.vwap}) — displacement bar ${match.bars_since_displacement} back, range×${match.range_expansion ?? 'n/a'}, retest held`,
      };
    }
  }
  return null;
}

// P3.V2.2: same rewrite pattern. Key levels (PDH/PDL/POC/VAH/VAL) are static
// per-day scalars so the level is passed as a number, not a series.
function checkKeyLevelReclaim(symbol, direction, bars5m, spot) {
  if (!bars5m?.length || spot == null) return null;
  const today = new Date().toISOString().slice(0, 10);
  const levels = getDailyLevels(symbol, today);
  const src = levels || db.prepare(`SELECT * FROM daily_levels WHERE symbol=? ORDER BY trade_date DESC LIMIT 1`).get(symbol);
  if (!src) return null;
  const candidates = ['pdh', 'pdl', 'poc', 'vah', 'val']
    .map((k) => ({ name: k.toUpperCase(), price: src[k] }))
    .filter((c) => c.price != null);
  for (const c of candidates) {
    const match = findDisplacementRetest(bars5m, c.price, direction);
    if (match) {
      const verb = direction === 'bullish' ? 'reclaimed' : 'lost';
      return {
        type: 'key_level_reclaim',
        anchor_price: match.anchor_price,
        detail: `${verb} ${c.name} (${c.price}) — displacement ${match.bars_since_displacement} back, range×${match.range_expansion ?? 'n/a'}, retest held`,
      };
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

// P3.V2.2: OB reclaim gets the same treatment. The "level" for a bullish OB
// is the OB's TOP (bulls' last stand — reclaiming the top means bulls stepped
// back in). For bearish OB the level is BOTTOM. Structural sanity gate: if
// spot is > 2% away from the level, this OB isn't in play — skip early.
function checkObReclaim(symbol, direction, bars5m, spot) {
  if (!bars5m?.length) return null;
  const obs = listOrderBlocks(symbol, { status: 'active' });
  const same = obs.filter((z) => z.direction === direction);
  for (const z of same) {
    const L = direction === 'bullish' ? z.top : z.bottom;
    if (L == null || spot == null) continue;
    if (Math.abs(spot - L) / L > 0.02) continue;
    const match = findDisplacementRetest(bars5m, L, direction);
    if (match) {
      const verb = direction === 'bullish' ? 'reclaimed' : 'rejected';
      return {
        type: 'ob_reclaim',
        anchor_price: match.anchor_price,
        detail: `${verb} ${direction} OB [${z.bottom}, ${z.top}] ${z.timeframe} (OB disp ${z.displacement_atr}×ATR, retest ${match.bars_since_displacement} bars back, range×${match.range_expansion ?? 'n/a'})`,
        ob_id: z.id,
      };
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
    isOn('ob_reclaim')              && (() => checkObReclaim(symbol, direction, bars5m, spot)),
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
