// Pure compute helpers shared by Overview / Internals / Levels tabs.
// Inputs are arrays of Candle (time-asc); outputs are plain objects.

import type { Candle } from './api/types';

export interface FloorPivots {
  pp: number; r1: number; r2: number; r3: number; s1: number; s2: number; s3: number;
  basis: { high: number; low: number; close: number; date: string };
}

// Classic floor pivots — derived from the prior session's H/L/C.
// Bars must include at least one bar from the previous IST trading day.
export function floorPivots(dailyBars: Candle[]): FloorPivots | null {
  if (!dailyBars || dailyBars.length < 2) return null;
  const prev = dailyBars[dailyBars.length - 2];
  const { high, low, close, time } = prev;
  const pp = (high + low + close) / 3;
  const r1 = 2 * pp - low;
  const s1 = 2 * pp - high;
  const r2 = pp + (high - low);
  const s2 = pp - (high - low);
  const r3 = high + 2 * (pp - low);
  const s3 = low - 2 * (high - pp);
  return {
    pp, r1, r2, r3, s1, s2, s3,
    basis: { high, low, close, date: new Date(time * 1000).toISOString().slice(0, 10) }
  };
}

// True-range ATR with Wilder smoothing.
export function atr(bars: Candle[], period = 14): number | null {
  if (bars.length < period + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i].high, l = bars[i].low, pc = bars[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  let a = trs.slice(0, period).reduce((s, x) => s + x, 0) / period;
  for (let i = period; i < trs.length; i++) a = (a * (period - 1) + trs[i]) / period;
  return a;
}

// IST date string YYYY-MM-DD for a unix-seconds time.
function istDate(timeSec: number): string {
  const d = new Date(timeSec * 1000 + 5.5 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

// IST minute-of-day for unix-seconds (0..1439).
function istMin(timeSec: number): number {
  const d = new Date(timeSec * 1000 + 5.5 * 3600 * 1000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

// Opening Range — 09:15..09:45 IST by default.
export function openingRange(
  intradayBars: Candle[],
  windowMinutes = 30
): { high: number; low: number; bars: number } | null {
  if (!intradayBars.length) return null;
  const todayIst = istDate(intradayBars[intradayBars.length - 1].time);
  const startMin = 9 * 60 + 15;
  const endMin = startMin + windowMinutes;
  let hi = -Infinity, lo = Infinity, n = 0;
  for (const b of intradayBars) {
    if (istDate(b.time) !== todayIst) continue;
    const m = istMin(b.time);
    if (m < startMin || m >= endMin) continue;
    if (b.high > hi) hi = b.high;
    if (b.low < lo) lo = b.low;
    n++;
  }
  if (!n) return null;
  return { high: hi, low: lo, bars: n };
}

// Anchored VWAP from the start of the current IST trading day.
export function anchoredVwap(intradayBars: Candle[]): number | null {
  if (!intradayBars.length) return null;
  const todayIst = istDate(intradayBars[intradayBars.length - 1].time);
  let pv = 0, vol = 0;
  let tpFallback = 0, nFallback = 0;
  for (const b of intradayBars) {
    if (istDate(b.time) !== todayIst) continue;
    const tp = (b.high + b.low + b.close) / 3;
    if (b.volume > 0) { pv += tp * b.volume; vol += b.volume; }
    tpFallback += tp; nFallback++;
  }
  if (vol > 0) return pv / vol;
  if (nFallback > 0) return tpFallback / nFallback;
  return null;
}

// Day range — today's high/low/open from intraday bars.
export interface DayRange { open: number; high: number; low: number; ltp: number; bars: number }
export function dayRange(intradayBars: Candle[]): DayRange | null {
  if (!intradayBars.length) return null;
  const todayIst = istDate(intradayBars[intradayBars.length - 1].time);
  let open = NaN, hi = -Infinity, lo = Infinity, last = NaN, n = 0;
  for (const b of intradayBars) {
    if (istDate(b.time) !== todayIst) continue;
    if (!n) open = b.open;
    if (b.high > hi) hi = b.high;
    if (b.low < lo) lo = b.low;
    last = b.close;
    n++;
  }
  if (!n) return null;
  return { open, high: hi, low: lo, ltp: last, bars: n };
}

// Percentile of value within a sorted ascending array.
export function percentileOf(sortedAsc: number[], v: number): number | null {
  if (!sortedAsc.length) return null;
  let lo = 0, hi = sortedAsc.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (sortedAsc[m] < v) lo = m + 1; else hi = m;
  }
  return (lo / sortedAsc.length) * 100;
}

// Camarilla pivots — derived from the prior session's H/L/C.
// H3/L3 are the classic "reversal" levels; H4/L4 are "breakout" triggers.
export interface CamarillaPivots {
  h4: number; h3: number; h2: number; h1: number;
  l1: number; l2: number; l3: number; l4: number;
  basis: { high: number; low: number; close: number; date: string };
}
export function camarillaPivots(dailyBars: Candle[]): CamarillaPivots | null {
  if (!dailyBars || dailyBars.length < 2) return null;
  const prev = dailyBars[dailyBars.length - 2];
  const { high, low, close, time } = prev;
  const range = high - low;
  return {
    h4: close + range * 1.1 / 2,
    h3: close + range * 1.1 / 4,
    h2: close + range * 1.1 / 6,
    h1: close + range * 1.1 / 12,
    l1: close - range * 1.1 / 12,
    l2: close - range * 1.1 / 6,
    l3: close - range * 1.1 / 4,
    l4: close - range * 1.1 / 2,
    basis: { high, low, close, date: new Date(time * 1000).toISOString().slice(0, 10) }
  };
}

// Aggregate an array of daily bars into ONE synthetic bar with H/L/C.
function aggregateBar(bars: Candle[]): Candle | null {
  if (!bars.length) return null;
  const h = Math.max(...bars.map((b) => b.high));
  const l = Math.min(...bars.map((b) => b.low));
  return {
    time: bars[0].time,
    open: bars[0].open,
    high: h,
    low: l,
    close: bars[bars.length - 1].close,
    volume: bars.reduce((s, b) => s + (b.volume || 0), 0),
  };
}

// Approximate weekly pivots by aggregating the previous ~5 trading days.
// dailyBars must be ordered oldest → newest. Uses IST calendar weeks
// (Mon-Fri). Returns pivots computed from the last COMPLETED week.
export function weeklyPivots(dailyBars: Candle[]): FloorPivots | null {
  if (!dailyBars || dailyBars.length < 6) return null;
  // Group by ISO week
  function isoWeek(t: number): string {
    const d = new Date((t + 5.5 * 3600) * 1000); // IST
    const day = d.getUTCDay() || 7;              // Mon=1..Sun=7
    d.setUTCDate(d.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
    return `${d.getUTCFullYear()}-W${week}`;
  }
  const groups = new Map<string, Candle[]>();
  for (const b of dailyBars) {
    const k = isoWeek(b.time);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(b);
  }
  const weeks = Array.from(groups.values());
  if (weeks.length < 2) return null;
  const prevWeek = weeks[weeks.length - 2];
  const agg = aggregateBar(prevWeek);
  if (!agg) return null;
  // Reuse floorPivots by feeding it 2 fake bars where the 2nd-to-last is the aggregate.
  return floorPivots([agg, { ...agg, time: agg.time + 86400 }]);
}

// Approximate monthly pivots — same trick using calendar months.
export function monthlyPivots(dailyBars: Candle[]): FloorPivots | null {
  if (!dailyBars || dailyBars.length < 10) return null;
  function ymKey(t: number): string {
    const d = new Date((t + 5.5 * 3600) * 1000);
    return `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
  }
  const groups = new Map<string, Candle[]>();
  for (const b of dailyBars) {
    const k = ymKey(b.time);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(b);
  }
  const months = Array.from(groups.values());
  if (months.length < 2) return null;
  const prevMonth = months[months.length - 2];
  const agg = aggregateBar(prevMonth);
  if (!agg) return null;
  return floorPivots([agg, { ...agg, time: agg.time + 86400 }]);
}

// VWAP with ±1σ / ±2σ standard-deviation bands, anchored to session start.
// Computes volume-weighted mean and volume-weighted std of typical prices.
export interface VwapBands {
  vwap: number;
  sigma: number;
  upper1: number; upper2: number;
  lower1: number; lower2: number;
  usedVolume: boolean; // false if we had to fall back to unweighted (no volume)
}
export function vwapBands(intradayBars: Candle[]): VwapBands | null {
  if (!intradayBars.length) return null;
  function istDate(t: number): string {
    const d = new Date(t * 1000 + 5.5 * 3600 * 1000);
    return d.toISOString().slice(0, 10);
  }
  const todayIst = istDate(intradayBars[intradayBars.length - 1].time);
  const today = intradayBars.filter((b) => istDate(b.time) === todayIst);
  if (!today.length) return null;

  const hasVol = today.some((b) => (b.volume || 0) > 0);
  let vwap: number;
  let sigma: number;

  if (hasVol) {
    let pv = 0, vol = 0;
    for (const b of today) {
      const tp = (b.high + b.low + b.close) / 3;
      pv += tp * b.volume; vol += b.volume;
    }
    vwap = vol > 0 ? pv / vol : today[0].close;
    let vSq = 0;
    for (const b of today) {
      const tp = (b.high + b.low + b.close) / 3;
      vSq += (tp - vwap) * (tp - vwap) * b.volume;
    }
    sigma = vol > 0 ? Math.sqrt(vSq / vol) : 0;
  } else {
    const tps = today.map((b) => (b.high + b.low + b.close) / 3);
    vwap = tps.reduce((s, x) => s + x, 0) / tps.length;
    const varr = tps.reduce((s, x) => s + (x - vwap) * (x - vwap), 0) / tps.length;
    sigma = Math.sqrt(varr);
  }

  return {
    vwap, sigma,
    upper1: vwap + sigma,       upper2: vwap + 2 * sigma,
    lower1: vwap - sigma,       lower2: vwap - 2 * sigma,
    usedVolume: hasVol,
  };
}
