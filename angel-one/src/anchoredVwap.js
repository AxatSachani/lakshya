// Anchored VWAP engine.
//
// Session VWAP is one anchor (already covered by vwapOrTpma in the scanner).
// This module computes VWAPs anchored to *events*:
//   - session open           (first bar of today)
//   - prior day's close      (spans overnight)
//   - last swing high        (resistance rejection point)
//   - last swing low         (support hold point)
//
// When price reclaims/loses an anchored VWAP with volume, that's a
// structural signal — stronger than any indicator cross.
//
// For indices (zero volume), we fall back to typical-price mean anchored
// from the same event bar. Same interpretation.

/**
 * Compute anchored VWAP series from a bar series and an anchor bar index.
 * Returns { series: number[] (same length as bars, null before anchor),
 *           last: number, above: boolean } given a spot price.
 */
function anchoredVwapSeries(bars, anchorIdx) {
  if (anchorIdx < 0 || anchorIdx >= bars.length) return null;
  const series = new Array(bars.length).fill(null);
  let cumPV = 0, cumV = 0;
  const hasVolume = bars.slice(anchorIdx).some((b) => (b.volume || 0) > 0);
  for (let i = anchorIdx; i < bars.length; i++) {
    const b = bars[i];
    const tp = (b.high + b.low + b.close) / 3;
    const w = hasVolume ? (b.volume || 0) : 1;
    cumPV += tp * w;
    cumV += w;
    series[i] = cumV > 0 ? cumPV / cumV : tp;
  }
  return { series, last: series.at(-1) };
}

/**
 * Detect swing high / low indices with a simple 3-bar fractal.
 * Returns the LATEST swing high and low bar indices (closest to end).
 */
function latestSwings(bars, lookback = 3) {
  let hiIdx = -1, loIdx = -1;
  for (let i = bars.length - 2; i >= lookback; i--) {
    const b = bars[i];
    let isHi = true, isLo = true;
    for (let k = 1; k <= lookback; k++) {
      if (bars[i - k].high >= b.high || bars[i + Math.min(k, bars.length - 1 - i)]?.high >= b.high) isHi = false;
      if (bars[i - k].low <= b.low || bars[i + Math.min(k, bars.length - 1 - i)]?.low <= b.low) isLo = false;
    }
    if (isHi && hiIdx === -1) hiIdx = i;
    if (isLo && loIdx === -1) loIdx = i;
    if (hiIdx !== -1 && loIdx !== -1) break;
  }
  return { hiIdx, loIdx };
}

/**
 * Find the first bar of today's IST session.
 */
function findSessionOpenIdx(bars, todayIST) {
  return bars.findIndex((b) => {
    const d = new Date(b.time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    return d === todayIST;
  });
}

/**
 * Find the last bar of the prior IST session (used as prior-close anchor).
 */
function findPriorCloseIdx(bars, todayIST) {
  let priorIdx = -1;
  for (let i = 0; i < bars.length; i++) {
    const d = new Date(bars[i].time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    if (d < todayIST) priorIdx = i;
    else break;
  }
  return priorIdx;
}

function todayIST() {
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  return `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
}

/**
 * Compute all anchored VWAPs for a bar series + current spot.
 * Returns:
 *   {
 *     session_open:  { vwap, above } | null,
 *     prior_close:   { vwap, above } | null,
 *     last_swing_hi: { vwap, above, bar_ts } | null,
 *     last_swing_lo: { vwap, above, bar_ts } | null,
 *   }
 */
export function computeAnchoredVwaps(bars, spot) {
  if (!bars?.length || spot == null) return null;
  const today = todayIST();
  const out = { session_open: null, prior_close: null, last_swing_hi: null, last_swing_lo: null };

  const sessIdx = findSessionOpenIdx(bars, today);
  if (sessIdx >= 0) {
    const s = anchoredVwapSeries(bars, sessIdx);
    if (s?.last != null) out.session_open = { vwap: +s.last.toFixed(2), above: spot > s.last, series: s.series, anchor_idx: sessIdx };
  }
  const priorIdx = findPriorCloseIdx(bars, today);
  if (priorIdx >= 0) {
    const s = anchoredVwapSeries(bars, priorIdx);
    if (s?.last != null) out.prior_close = { vwap: +s.last.toFixed(2), above: spot > s.last, series: s.series, anchor_idx: priorIdx };
  }
  const { hiIdx, loIdx } = latestSwings(bars, 3);
  if (hiIdx >= 0) {
    const s = anchoredVwapSeries(bars, hiIdx);
    if (s?.last != null) out.last_swing_hi = { vwap: +s.last.toFixed(2), above: spot > s.last, bar_ts: bars[hiIdx].time, series: s.series, anchor_idx: hiIdx };
  }
  if (loIdx >= 0) {
    const s = anchoredVwapSeries(bars, loIdx);
    if (s?.last != null) out.last_swing_lo = { vwap: +s.last.toFixed(2), above: spot > s.last, bar_ts: bars[loIdx].time, series: s.series, anchor_idx: loIdx };
  }
  return out;
}
