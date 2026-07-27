// Daily-levels computer: PDH / PDL / POC / VAH / VAL from 1m bars.
//
// POC (Point of Control): price level with the highest cumulative volume.
// For an index which itself has zero volume, we substitute *time spent* at
// each price bucket — TPO (Time Price Opportunity) — which is the classic
// market-profile approximation used when volume is unavailable.
//
// VAH/VAL: bounds of the "value area" — the contiguous price range around
// POC that captures ~70% of the day's activity.
//
// naked_poc: prior-day POCs that haven't been re-tested by subsequent
// sessions — those act as magnets ("naked" until touched).

import { getCandles } from './client.js';
import { findIndex } from './instruments.js';

const VALUE_AREA_PCT = 0.70;

/**
 * Compute levels for one symbol for one trade date.
 *
 * @param {string} underlying — 'NIFTY' | 'BANKNIFTY' | 'SENSEX'
 * @param {Date} sessionDate — a Date within the trading session to compute for
 * @returns {Promise<object|null>} { symbol, trade_date, prev_close, pdh, pdl, poc, vah, val, bar_count }
 */
export async function computeLevelsForDate(underlying, sessionDate) {
  const idx = await findIndex(underlying);
  if (!idx) return null;
  // Fetch full trading day of 1m bars
  const dstr = fmtDate(sessionDate);
  const start = new Date(sessionDate); start.setHours(9, 15, 0, 0);
  const end   = new Date(sessionDate); end.setHours(15, 30, 0, 0);

  let bars;
  try {
    const rows = await getCandles({
      exchange: idx.exch_seg,
      symboltoken: String(idx.token),
      interval: 'ONE_MINUTE',
      fromdate: fmtDateTime(start),
      todate:   fmtDateTime(end),
    });
    bars = (rows || []).map((r) => ({
      time: Math.floor(new Date(r[0]).getTime() / 1000),
      open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5],
    }));
  } catch (e) {
    process.stderr.write(`[levels] ${underlying} 1m fetch failed: ${e.message}\n`);
    return null;
  }
  if (!bars.length) return null;

  const pdh = Math.max(...bars.map((b) => b.high));
  const pdl = Math.min(...bars.map((b) => b.low));
  const prev_close = bars.at(-1).close;

  // ── Volume/Time profile ──
  // Bucket size = 0.1% of median price → ~24 pts for NIFTY, ~57 pts BANKNIFTY.
  // A wider bucket than natural tick is fine — the POC estimate is coarse
  // by design; ticks vary and we want a smooth histogram.
  const medianPx = bars[Math.floor(bars.length / 2)].close;
  const bucketPx = Math.max(1, +(medianPx * 0.001).toFixed(2));
  const bucketTicks = new Map(); // bucket (rounded down to bucketPx) → cumulative ticks

  for (const b of bars) {
    // Each 1m bar spans (low → high). Distribute one "tick" per bucket touched
    // (TPO approach). If volume > 0, weight by volume.
    const w = b.volume > 0 ? b.volume : 1;
    const from = Math.floor(b.low / bucketPx) * bucketPx;
    const to   = Math.floor(b.high / bucketPx) * bucketPx;
    for (let p = from; p <= to + 1e-9; p += bucketPx) {
      const key = +p.toFixed(2);
      bucketTicks.set(key, (bucketTicks.get(key) || 0) + w);
    }
  }

  // POC = bucket with max ticks
  let pocPrice = null, pocTicks = -1;
  for (const [px, t] of bucketTicks) {
    if (t > pocTicks) { pocTicks = t; pocPrice = px; }
  }
  if (pocPrice == null) return null;

  // Value area: expand from POC outward until covering VALUE_AREA_PCT of total ticks
  const totalTicks = [...bucketTicks.values()].reduce((s, v) => s + v, 0);
  const target = totalTicks * VALUE_AREA_PCT;
  const sortedBuckets = [...bucketTicks.entries()].sort((a, b) => a[0] - b[0]);
  const pocIdx = sortedBuckets.findIndex(([p]) => p === pocPrice);

  let lo = pocIdx, hi = pocIdx;
  let covered = sortedBuckets[pocIdx][1];
  while (covered < target && (lo > 0 || hi < sortedBuckets.length - 1)) {
    // Grow toward the neighbor with more ticks
    const leftTicks = lo > 0 ? sortedBuckets[lo - 1][1] : -1;
    const rightTicks = hi < sortedBuckets.length - 1 ? sortedBuckets[hi + 1][1] : -1;
    if (leftTicks >= rightTicks && lo > 0) { lo--; covered += sortedBuckets[lo][1]; }
    else if (hi < sortedBuckets.length - 1) { hi++; covered += sortedBuckets[hi][1]; }
    else break;
  }
  const val = sortedBuckets[lo][0];
  const vah = sortedBuckets[hi][0] + bucketPx;

  return {
    symbol: `${idx.exch_seg}:${underlying}`,
    trade_date: dstr,
    prev_close: +prev_close.toFixed(2),
    pdh: +pdh.toFixed(2),
    pdl: +pdl.toFixed(2),
    poc: +pocPrice.toFixed(2),
    vah: +vah.toFixed(2),
    val: +val.toFixed(2),
    bar_count: bars.length,
  };
}

/**
 * Compute levels for the previous trading day of an underlying and persist.
 * Called by the nightly LaunchAgent post-close.
 */
export async function computeAndSavePriorDayLevels(underlying) {
  const { saveDailyLevels, getDailyLevels } = await import('../../ui/src/db.js');
  // Prior trading day: yesterday. Skip weekends by walking back.
  const now = new Date();
  const prior = new Date(now); prior.setDate(now.getDate() - 1);
  while ([0, 6].includes(prior.getDay())) prior.setDate(prior.getDate() - 1);

  const priorDateStr = fmtDate(prior);
  const symbol = mapSymbol(underlying);

  // Idempotence: if a fresh row already exists (recomputed today), skip.
  const existing = getDailyLevels(symbol, priorDateStr);
  if (existing && existing.pdh != null && existing.poc != null) {
    return { skipped: true, reason: 'already computed', row: existing };
  }

  const row = await computeLevelsForDate(underlying, prior);
  if (!row) return { skipped: true, reason: 'no data' };

  // Detect naked POC: any POC from the last 10 trading days not yet re-tested
  // by today (or any subsequent day's high/low spanning it).
  const nakedPoc = await findNakedPocs(underlying, prior);
  row.naked_poc = nakedPoc;

  saveDailyLevels(row);
  return { skipped: false, row };
}

async function findNakedPocs(underlying, currentDate) {
  const { getDailyLevels, db } = await import('../../ui/src/db.js');
  const symbol = mapSymbol(underlying);
  const cutoff = new Date(currentDate); cutoff.setDate(cutoff.getDate() - 10);
  const rows = db.prepare(
    `SELECT trade_date, poc, pdh, pdl FROM daily_levels WHERE symbol = ? AND trade_date >= ? AND trade_date < ? ORDER BY trade_date`
  ).all(symbol, fmtDate(cutoff), fmtDate(currentDate));

  const naked = [];
  for (const past of rows) {
    if (past.poc == null) continue;
    // A POC is "naked" if no later day's [pdl..pdh] contains it
    const laterRows = rows.filter((r) => r.trade_date > past.trade_date);
    const tested = laterRows.some((later) => later.pdl != null && later.pdh != null && later.pdl <= past.poc && past.poc <= later.pdh);
    if (!tested) naked.push({ trade_date: past.trade_date, poc: past.poc });
  }
  return naked;
}

function mapSymbol(underlying) {
  if (underlying === 'SENSEX') return 'BSE:SENSEX';
  return `NSE:${underlying}`;
}

function pad(n) { return String(n).padStart(2, '0'); }
function fmtDate(d) { return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; }
function fmtDateTime(d) { return `${fmtDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
