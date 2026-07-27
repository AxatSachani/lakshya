// Order Block (OB) detector.
//
// Definition used here (Wyckoff/SMT-derived):
//   Bullish OB: the last BEARISH candle before a strong bullish displacement
//     (≥3 consecutive bullish candles OR cumulative range ≥ 1.5 × ATR14).
//   Bearish OB: mirror.
//
// Zone = [OB candle low, OB candle high]. Traders re-enter on the pullback
// into the zone. Status:
//   active     — price hasn't returned to zone
//   mitigated  — price touched zone and reacted (bounce ≥ 0.3 × ATR)
//   broken     — full close through the zone (bull OB: close < bottom)

import { saveOrderBlock, updateOrderBlockStatus, listOrderBlocks } from '../../ui/src/db.js';

const DISPLACEMENT_BARS = 3;         // min consecutive candles same direction
const DISPLACEMENT_ATR_MULT = 1.5;   // OR cumulative range this many ATRs
const ATR_PERIOD = 14;

// Wilder ATR
function atr14(bars) {
  if (bars.length < ATR_PERIOD + 1) return null;
  const tr = [];
  for (let i = 1; i < bars.length; i++) {
    const c = bars[i], p = bars[i - 1];
    tr.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  // Wilder smoothing
  let a = tr.slice(0, ATR_PERIOD).reduce((s, v) => s + v, 0) / ATR_PERIOD;
  for (let i = ATR_PERIOD; i < tr.length; i++) a = (a * (ATR_PERIOD - 1) + tr[i]) / ATR_PERIOD;
  return a;
}

/**
 * Detect and persist OBs from a bar series. Called per scan cycle.
 * @returns {Array} newly persisted OB rows
 */
export function detectAndPersistObs(symbol, timeframe, bars) {
  if (!bars || bars.length < ATR_PERIOD + DISPLACEMENT_BARS + 2) return [];
  const atr = atr14(bars);
  if (!atr) return [];

  const created = [];
  // Walk from bar (ATR_PERIOD + 1) — earliest where we have a valid ATR context.
  for (let i = ATR_PERIOD; i < bars.length - DISPLACEMENT_BARS; i++) {
    const candidate = bars[i];
    const followUp = bars.slice(i + 1, i + 1 + DISPLACEMENT_BARS);
    if (followUp.length < DISPLACEMENT_BARS) continue;

    // Bullish OB: candidate is bearish (close < open), followed by ≥3 bullish candles
    // OR cumulative move ≥ 1.5×ATR up.
    const cand_bear = candidate.close < candidate.open;
    const cand_bull = candidate.close > candidate.open;
    const all_bull = followUp.every((b) => b.close > b.open);
    const all_bear = followUp.every((b) => b.close < b.open);
    const move_up = followUp.at(-1).close - candidate.high;
    const move_down = candidate.low - followUp.at(-1).close;

    // Bullish OB
    if (cand_bear && (all_bull || move_up >= DISPLACEMENT_ATR_MULT * atr)) {
      const disp = +(move_up / atr).toFixed(2);
      if (disp >= DISPLACEMENT_ATR_MULT || all_bull) {
        const row = {
          symbol, timeframe, direction: 'bullish',
          top: +candidate.high.toFixed(2), bottom: +candidate.low.toFixed(2),
          formed_at: new Date(candidate.time * 1000).toISOString(),
          formed_bar_ts: candidate.time,
          displacement_atr: disp,
        };
        const id = saveOrderBlock(row);
        if (id) created.push({ id, ...row });
      }
    }
    // Bearish OB
    if (cand_bull && (all_bear || move_down >= DISPLACEMENT_ATR_MULT * atr)) {
      const disp = +(move_down / atr).toFixed(2);
      if (disp >= DISPLACEMENT_ATR_MULT || all_bear) {
        const row = {
          symbol, timeframe, direction: 'bearish',
          top: +candidate.high.toFixed(2), bottom: +candidate.low.toFixed(2),
          formed_at: new Date(candidate.time * 1000).toISOString(),
          formed_bar_ts: candidate.time,
          displacement_atr: disp,
        };
        const id = saveOrderBlock(row);
        if (id) created.push({ id, ...row });
      }
    }
  }
  return created;
}

/**
 * Update OB lifecycle against the latest closed bar.
 * @returns {object} { mitigated: [ids], broken: [ids] }
 */
export function updateObLifecycle(symbol, timeframe, latestBar, atrValue) {
  const active = listOrderBlocks(symbol, { timeframe, status: 'active' });
  const changed = { mitigated: [], broken: [] };
  const bounceMin = atrValue ? 0.3 * atrValue : 0;

  for (const z of active) {
    const { high, low, close } = latestBar;
    if (z.direction === 'bullish') {
      // Broken: full close below zone bottom
      if (close < z.bottom) {
        updateOrderBlockStatus(z.id, 'broken');
        changed.broken.push(z.id);
      } else if (low <= z.top) {
        // Touched zone; check if reaction was strong enough
        const bounce = close - low;
        if (bounce >= bounceMin) {
          updateOrderBlockStatus(z.id, 'mitigated');
          changed.mitigated.push(z.id);
        }
      }
    } else {
      if (close > z.top) {
        updateOrderBlockStatus(z.id, 'broken');
        changed.broken.push(z.id);
      } else if (high >= z.bottom) {
        const bounce = high - close;
        if (bounce >= bounceMin) {
          updateOrderBlockStatus(z.id, 'mitigated');
          changed.mitigated.push(z.id);
        }
      }
    }
  }
  return changed;
}

/** Convenience — detect + lifecycle in one call. */
export function scanOrderBlocks(symbol, timeframe, bars) {
  const created = detectAndPersistObs(symbol, timeframe, bars);
  const atrValue = atr14(bars);
  const latest = bars.at(-1);
  const lifecycle = latest ? updateObLifecycle(symbol, timeframe, latest, atrValue) : { mitigated: [], broken: [] };
  return { created, lifecycle };
}
