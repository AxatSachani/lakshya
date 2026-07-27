// Max Pain drift tracker — a working intraday leader.
//
// Max Pain (the strike where option writers have the least cumulative
// liability) migrates during the day as OI shifts. When it drifts up, spot
// is being pulled up by writer positioning; when it drifts down, the opposite.
//
// This module wraps saveMaxPainSnap / getMaxPainHistory from db.js with a
// scanner-friendly helper that also returns the drift classification.

import { saveMaxPainSnap, getMaxPainHistory } from '../../ui/src/db.js';

const FLAT_THRESHOLD_PTS = 25;  // < ±25 pts drift = flat

/**
 * Record current MP snapshot and return drift classification vs session open.
 *
 * @param {string} symbol — 'NSE:NIFTY' / 'NSE:BANKNIFTY' / 'BSE:SENSEX'
 * @param {number} maxPain — current Max Pain strike
 * @param {number} spot — current spot LTP
 * @param {string} istIso — IST ISO timestamp of the snapshot
 * @returns {object} { ts, symbol, max_pain, spot, delta_from_open, direction, magnitude }
 */
export function recordAndClassify(symbol, maxPain, spot, istIso) {
  // Compute delta_from_open from today's first sample
  const today = istIso.slice(0, 10);
  const cutoff = `${today}T00:00:00`;
  const priorRows = getMaxPainHistory(symbol, { sinceHours: 24 })
    .filter((r) => r.ts >= cutoff);

  const openMp = priorRows.length ? priorRows[0].max_pain : maxPain;
  const delta_from_open = maxPain - openMp;

  saveMaxPainSnap({ symbol, ts: istIso, max_pain: maxPain, spot, delta_from_open });

  let direction = 'flat';
  if (delta_from_open > FLAT_THRESHOLD_PTS) direction = 'up';
  else if (delta_from_open < -FLAT_THRESHOLD_PTS) direction = 'down';

  return {
    ts: istIso,
    symbol,
    max_pain: maxPain,
    spot,
    open_max_pain: openMp,
    delta_from_open,
    direction,
    magnitude: Math.abs(delta_from_open),
  };
}

/**
 * Compute short-term MP velocity from the last N snapshots.
 *
 * Useful as a leading factor for the watchlist scorer — sudden MP acceleration
 * often precedes spot follow-through.
 *
 * @param {string} symbol
 * @param {number} [lookbackMin=30]
 * @returns {object} { velocity_pts_per_min, direction, samples }
 */
export function recentMpVelocity(symbol, lookbackMin = 30) {
  const rows = getMaxPainHistory(symbol, { sinceHours: 2 });
  if (rows.length < 2) return { velocity_pts_per_min: 0, direction: 'flat', samples: rows.length };

  const cutoff = new Date(Date.now() - lookbackMin * 60 * 1000).toISOString();
  const recent = rows.filter((r) => r.ts >= cutoff);
  if (recent.length < 2) return { velocity_pts_per_min: 0, direction: 'flat', samples: recent.length };

  const first = recent[0], last = recent.at(-1);
  const dt_min = (new Date(last.ts).getTime() - new Date(first.ts).getTime()) / 60000;
  if (dt_min <= 0) return { velocity_pts_per_min: 0, direction: 'flat', samples: recent.length };
  const velocity = (last.max_pain - first.max_pain) / dt_min;

  let direction = 'flat';
  if (velocity > 0.5) direction = 'up';
  else if (velocity < -0.5) direction = 'down';

  return {
    velocity_pts_per_min: +velocity.toFixed(2),
    direction,
    samples: recent.length,
    window_min: lookbackMin,
  };
}
