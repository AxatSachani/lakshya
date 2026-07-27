// Fair Value Gap (FVG) detector — the 3-candle imbalance pattern.
//
// Bullish FVG: candle[i-2].high < candle[i].low
//   Zone = [candle[i-2].high, candle[i].low]  (a gap the market skipped up over)
//
// Bearish FVG: candle[i-2].low > candle[i].high
//   Zone = [candle[i].high, candle[i-2].low]
//
// State machine:
//   formed       — 3-bar pattern just confirmed
//   partial      — price re-entered the zone but didn't cross fully
//   filled       — price crossed fully through the zone
//   invalidated  — a close beyond the zone in the *opposite* direction voids it
//
// Persistence: fvg_zones table. Idempotent — same (symbol, tf, direction,
// formed_bar_ts) is UNIQUE, so re-running detection over overlapping bar
// windows won't duplicate.

import { saveFvgZone, updateFvgStatus, listFvgZones } from '../../ui/src/db.js';

/**
 * Scan a bar series for new FVGs and persist any not seen before.
 *
 * @param {string} symbol       — 'NSE:NIFTY' etc.
 * @param {string} timeframe    — '5m' | '15m' | '1H'
 * @param {Array<{time,open,high,low,close}>} bars — chronological, oldest→newest
 * @returns {Array<object>} newly persisted FVG rows
 */
export function detectAndPersistFvg(symbol, timeframe, bars) {
  if (!bars || bars.length < 3) return [];
  const newRows = [];
  // Walk over all confirmed 3-candle windows (leave the very last unconfirmed bar alone
  // if you want; here we treat all bars as closed because the scanner only sees
  // closed candles).
  for (let i = 2; i < bars.length; i++) {
    const a = bars[i - 2], c = bars[i]; // b is the middle, doesn't matter here
    // Bullish
    if (a.high < c.low) {
      const row = {
        symbol,
        timeframe,
        direction: 'bullish',
        top: +c.low.toFixed(2),
        bottom: +a.high.toFixed(2),
        formed_at: new Date(c.time * 1000).toISOString(),
        formed_bar_ts: c.time,
        last_price: c.close,
      };
      const id = saveFvgZone(row);
      if (id) newRows.push({ id, ...row });
    }
    // Bearish
    if (a.low > c.high) {
      const row = {
        symbol,
        timeframe,
        direction: 'bearish',
        top: +a.low.toFixed(2),
        bottom: +c.high.toFixed(2),
        formed_at: new Date(c.time * 1000).toISOString(),
        formed_bar_ts: c.time,
        last_price: c.close,
      };
      const id = saveFvgZone(row);
      if (id) newRows.push({ id, ...row });
    }
  }
  return newRows;
}

/**
 * Update the status of currently-active FVGs against the latest bar.
 *
 * Called per scan-cycle: pass the latest closed bar and this walks every
 * 'formed'/'partial' zone for the symbol+timeframe, deciding whether it's
 * been tested, filled, or invalidated.
 *
 * @param {string} symbol
 * @param {string} timeframe
 * @param {{high, low, close}} latestBar
 * @returns {object} { partial: [ids], filled: [ids], invalidated: [ids] }
 */
export function updateFvgLifecycle(symbol, timeframe, latestBar) {
  const active = listFvgZones(symbol, { timeframe, status: ['formed', 'partial'] });
  const changed = { partial: [], filled: [], invalidated: [] };

  for (const z of active) {
    const { high, low, close } = latestBar;
    if (z.direction === 'bullish') {
      // Bullish FVG: bottom < top ; healthy while price stays above top.
      // Filled when a bar's low pierces bottom.
      if (low <= z.bottom) {
        updateFvgStatus(z.id, 'filled', close);
        changed.filled.push(z.id);
      } else if (low <= z.top && z.status === 'formed') {
        updateFvgStatus(z.id, 'partial', close);
        changed.partial.push(z.id);
      } else if (close < z.bottom) {
        updateFvgStatus(z.id, 'invalidated', close);
        changed.invalidated.push(z.id);
      }
    } else {
      // Bearish FVG: bottom < top ; healthy while price stays below bottom.
      // Filled when a bar's high pierces top.
      if (high >= z.top) {
        updateFvgStatus(z.id, 'filled', close);
        changed.filled.push(z.id);
      } else if (high >= z.bottom && z.status === 'formed') {
        updateFvgStatus(z.id, 'partial', close);
        changed.partial.push(z.id);
      } else if (close > z.top) {
        updateFvgStatus(z.id, 'invalidated', close);
        changed.invalidated.push(z.id);
      }
    }
  }
  return changed;
}

/**
 * Convenience: run detection then lifecycle update in one call.
 */
export function scanFvg(symbol, timeframe, bars) {
  const created = detectAndPersistFvg(symbol, timeframe, bars);
  const latest = bars.at(-1);
  const lifecycle = latest ? updateFvgLifecycle(symbol, timeframe, latest) : { partial: [], filled: [], invalidated: [] };
  return { created, lifecycle };
}
