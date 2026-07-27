// Futures basis tracker — futures LTP vs spot LTP.
//
// Basis (fut − spot) leads spot on trending days:
//   basis widening (fut premium expanding)  → institutional accumulation
//   basis compressing                       → distribution or roll pressure
//   basis inverted (fut < spot)             → short-term bearish pressure
//   flat                                    → no directional information
//
// Positive basis for equity index futures is normal (cost of carry). What
// matters is the *change* in basis and the sign of that change.

import { getLtp } from './client.js';
import { findIndex, findNearestFuture } from './instruments.js';

const _basisHistory = new Map();  // underlying → [{ ts, basis, spot, fut }]
const HISTORY_LIMIT = 30;

const FLAT_BAND_BPS = 5;   // ±5 bps (basis / spot) counts as flat 5-min movement

/**
 * Compute basis snapshot + short-term slope.
 * Returns null when either quote fails.
 *
 * @param {string} underlying — 'NIFTY' | 'BANKNIFTY' | 'SENSEX'
 * @returns {Promise<object|null>}
 */
export async function scoreBasis(underlying) {
  const idx = await findIndex(underlying);
  const fut = await findNearestFuture(underlying);
  if (!idx || !fut) return null;

  let spot, futLtp;
  try {
    const [s, f] = await Promise.all([
      getLtp({ exchange: idx.exch_seg, tradingsymbol: idx.symbol, symboltoken: idx.token }),
      getLtp({ exchange: fut.exch_seg, tradingsymbol: fut.symbol, symboltoken: fut.token }),
    ]);
    spot = Number(s?.ltp) || null;
    futLtp = Number(f?.ltp) || null;
  } catch (e) {
    process.stderr.write(`[basis] ${underlying} quote fetch failed: ${e.message}\n`);
    return null;
  }
  if (!spot || !futLtp) return null;

  const basis_pts = +(futLtp - spot).toFixed(2);
  const basis_bps = +((basis_pts / spot) * 10000).toFixed(1);

  const hist = _basisHistory.get(underlying) || [];
  hist.push({ ts: Date.now(), spot, fut: futLtp, basis: basis_pts, basis_bps });
  while (hist.length > HISTORY_LIMIT) hist.shift();
  _basisHistory.set(underlying, hist);

  // 5-minute slope of basis (bps change vs sample ≥ 5 min old)
  const cutoffMs = Date.now() - 5 * 60 * 1000;
  const past = hist.find((h) => h.ts <= cutoffMs);
  const delta_bps_5m = past ? +(basis_bps - past.basis_bps).toFixed(1) : null;

  // State classification
  let state = 'flat';
  if (basis_pts < 0) {
    state = 'inverted';
  } else if (delta_bps_5m != null) {
    if (delta_bps_5m > FLAT_BAND_BPS) state = 'widening';
    else if (delta_bps_5m < -FLAT_BAND_BPS) state = 'compressing';
  }

  // Direction from state (widening + positive = bullish, compressing = bearish, inverted = bearish)
  let direction = 'flat';
  if (state === 'widening') direction = 'bullish';
  else if (state === 'compressing' || state === 'inverted') direction = 'bearish';

  return {
    underlying,
    spot,
    fut: futLtp,
    fut_symbol: fut.symbol,
    basis_pts,
    basis_bps,
    delta_bps_5m,
    state,
    direction,
    samples: hist.length,
  };
}

export function getBasisHistory(underlying) {
  return _basisHistory.get(underlying) || [];
}
