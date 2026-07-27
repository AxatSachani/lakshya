// Technical indicators. Pure functions over arrays of bars/closes.
// Mirrors the scanner's math (so dashboard and scanner agree) plus a few
// extras used by the L1 deep-bias endpoint: ADX, swing structure, divergences,
// support/resistance clustering.

export function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

export function emaSeries(values, period) {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  const out = new Array(period - 1).fill(null);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out.push(e);
  for (let i = period; i < values.length; i++) {
    e = values[i] * k + e * (1 - k);
    out.push(e);
  }
  return out;
}

export function rsi(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gains += d; else losses -= d;
  }
  let avgG = gains / period, avgL = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgG = (avgG * (period - 1) + Math.max(d, 0)) / period;
    avgL = (avgL * (period - 1) + Math.max(-d, 0)) / period;
  }
  if (avgL === 0) return 100;
  return 100 - 100 / (1 + avgG / avgL);
}

// RSI series — returns array same length as closes with leading nulls.
export function rsiSeries(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length < period + 1) return out;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gains += d; else losses -= d;
  }
  let avgG = gains / period, avgL = losses / period;
  out[period] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgG = (avgG * (period - 1) + Math.max(d, 0)) / period;
    avgL = (avgL * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
  }
  return out;
}

export function macd(closes) {
  if (closes.length < 35) return null;
  const e12 = emaSeries(closes, 12);
  const e26 = emaSeries(closes, 26);
  const macdLine = e12.map((v, i) => (v != null && e26[i] != null ? v - e26[i] : null)).filter((v) => v != null);
  if (macdLine.length < 9) return null;
  const sig = emaSeries(macdLine, 9);
  const macdNow = macdLine.at(-1);
  const sigNow = sig.at(-1);
  if (sigNow == null) return null;
  const hist = macdNow - sigNow;
  // Previous hist (one bar back)
  const macdPrev = macdLine.at(-2);
  const sigPrev = sig.at(-2);
  const histPrev = macdPrev != null && sigPrev != null ? macdPrev - sigPrev : 0;
  return { line: macdNow, signal: sigNow, hist, histPrev };
}

// VWAP cumulative over the bars provided. For intraday: pass session bars.
// For higher TFs: fall back to a TPMA (typical price moving avg) approximation
// since we don't have per-second volume.
export function vwapOrTpma(bars) {
  if (!bars.length) return null;
  // If any bar has zero volume (typical for index cash candles), use TPMA.
  const hasVolume = bars.some((b) => b.volume > 0);
  if (!hasVolume) {
    const tps = bars.map((b) => (b.high + b.low + b.close) / 3);
    const n = Math.min(20, tps.length);
    const slice = tps.slice(-n);
    const v = slice.reduce((a, b) => a + b, 0) / n;
    return { value: v, kind: 'TPMA' };
  }
  let pv = 0, vol = 0;
  for (const b of bars) {
    const tp = (b.high + b.low + b.close) / 3;
    pv += tp * b.volume;
    vol += b.volume;
  }
  return { value: vol ? pv / vol : null, kind: 'VWAP' };
}

// ADX — trend strength (0–100). Common thresholds:
//   <20 = weak / range, 25–40 = trending, >40 = strong trend.
export function adx(bars, period = 14) {
  if (bars.length < period * 2 + 1) return null;
  const tr = [], plusDM = [], minusDM = [];
  for (let i = 1; i < bars.length; i++) {
    const cur = bars[i], prev = bars[i - 1];
    const high = cur.high, low = cur.low, prevClose = prev.close;
    tr.push(Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)));
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
  }
  // Smoothed via Wilder's average (≈EMA with alpha 1/period)
  const wilder = (arr) => {
    let s = arr.slice(0, period).reduce((a, b) => a + b, 0);
    const out = [s];
    for (let i = period; i < arr.length; i++) {
      s = s - s / period + arr[i];
      out.push(s);
    }
    return out;
  };
  const trS = wilder(tr);
  const plusDMS = wilder(plusDM);
  const minusDMS = wilder(minusDM);
  const dx = [];
  for (let i = 0; i < trS.length; i++) {
    const plusDI = 100 * (plusDMS[i] / trS[i]);
    const minusDI = 100 * (minusDMS[i] / trS[i]);
    const sum = plusDI + minusDI;
    dx.push(sum ? (100 * Math.abs(plusDI - minusDI)) / sum : 0);
  }
  if (dx.length < period) return null;
  // ADX = Wilder-smoothed DX
  let adxV = dx.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dx.length; i++) adxV = (adxV * (period - 1) + dx[i]) / period;
  const plusDIfinal = 100 * (plusDMS.at(-1) / trS.at(-1));
  const minusDIfinal = 100 * (minusDMS.at(-1) / trS.at(-1));
  return { adx: adxV, plusDI: plusDIfinal, minusDI: minusDIfinal };
}

// Detect swing highs/lows. A swing high at index i requires bars[i].high to be
// the highest in [i-width, i+width]; symmetric for swing low.
// Returns { highs: [{idx, price, time}], lows: [{idx, price, time}] }
export function findSwings(bars, width = 3) {
  const highs = [], lows = [];
  for (let i = width; i < bars.length - width; i++) {
    let isHigh = true, isLow = true;
    for (let j = i - width; j <= i + width; j++) {
      if (j === i) continue;
      if (bars[j].high >= bars[i].high) isHigh = false;
      if (bars[j].low <= bars[i].low) isLow = false;
    }
    if (isHigh) highs.push({ idx: i, price: bars[i].high, time: bars[i].time });
    if (isLow) lows.push({ idx: i, price: bars[i].low, time: bars[i].time });
  }
  return { highs, lows };
}

// Classify market structure from the most recent N swings.
// "HH+HL" = clean uptrend, "LH+LL" = clean downtrend, anything else = transition/range.
export function classifyStructure(swings) {
  const recentHighs = swings.highs.slice(-3);
  const recentLows = swings.lows.slice(-3);
  if (recentHighs.length < 2 || recentLows.length < 2) return { label: 'undefined', detail: 'not enough swings' };
  const hh = recentHighs.at(-1).price > recentHighs.at(-2).price;
  const lh = recentHighs.at(-1).price < recentHighs.at(-2).price;
  const hl = recentLows.at(-1).price > recentLows.at(-2).price;
  const ll = recentLows.at(-1).price < recentLows.at(-2).price;
  if (hh && hl) return { label: 'HH+HL (uptrend)', detail: 'higher highs + higher lows' };
  if (lh && ll) return { label: 'LH+LL (downtrend)', detail: 'lower highs + lower lows' };
  if (hh && ll) return { label: 'expansion', detail: 'broadening — volatility expanding' };
  if (lh && hl) return { label: 'contraction', detail: 'narrowing — tightening range' };
  return { label: 'transition', detail: 'mixed swing pattern' };
}

// Pick nearest support / resistance from swing levels, relative to current price.
// Returns the strongest cluster (within tolerance) above and below.
export function nearestSR(swings, currentPrice, tolerancePct = 0.5) {
  const tol = currentPrice * (tolerancePct / 100);
  const cluster = (levels) => {
    if (!levels.length) return [];
    const sorted = [...levels].sort((a, b) => a.price - b.price);
    const clusters = [];
    for (const lv of sorted) {
      const last = clusters.at(-1);
      if (last && Math.abs(last.price - lv.price) < tol) {
        last.count++;
        last.price = (last.price * (last.count - 1) + lv.price) / last.count; // weighted average
      } else {
        clusters.push({ price: lv.price, count: 1 });
      }
    }
    return clusters;
  };
  const aboveClusters = cluster(swings.highs.filter((s) => s.price > currentPrice));
  const belowClusters = cluster(swings.lows.filter((s) => s.price < currentPrice));
  // Sort by proximity to current price.
  aboveClusters.sort((a, b) => a.price - b.price);
  belowClusters.sort((a, b) => b.price - a.price);
  return {
    resistance: aboveClusters.slice(0, 3),
    support: belowClusters.slice(0, 3),
  };
}

// RSI/price divergence (bullish or bearish, regular only).
// Looks at the last two pivot lows / highs and compares with corresponding RSI values.
export function detectDivergence(bars, swings, rsiArr) {
  const out = { bullish: false, bearish: false, detail: null };
  const lows = swings.lows.slice(-2);
  const highs = swings.highs.slice(-2);
  if (lows.length === 2 && rsiArr[lows[0].idx] != null && rsiArr[lows[1].idx] != null) {
    const priceLower = lows[1].price < lows[0].price;
    const rsiHigher = rsiArr[lows[1].idx] > rsiArr[lows[0].idx];
    if (priceLower && rsiHigher) {
      out.bullish = true;
      out.detail = `price LL ${lows[1].price.toFixed(2)} vs RSI HL ${rsiArr[lows[1].idx].toFixed(1)}`;
    }
  }
  if (highs.length === 2 && rsiArr[highs[0].idx] != null && rsiArr[highs[1].idx] != null) {
    const priceHigher = highs[1].price > highs[0].price;
    const rsiLower = rsiArr[highs[1].idx] < rsiArr[highs[0].idx];
    if (priceHigher && rsiLower) {
      out.bearish = true;
      out.detail = (out.detail ? out.detail + ' · ' : '') + `price HH ${highs[1].price.toFixed(2)} vs RSI LH ${rsiArr[highs[1].idx].toFixed(1)}`;
    }
  }
  return out;
}

// Per-TF bias same scoring rules as scanner (so labels stay consistent).
export function biasFromIndicators({ close, ema20, ema50, rsiVal, macdData, vwapVal }) {
  if (close == null || ema20 == null || ema50 == null) return { bias: 'Insufficient', signals: [], bullScore: 0, bearScore: 0 };
  const signals = [];
  let bull = 0, bear = 0;
  if (close > ema20 && ema20 > ema50) { bull++; signals.push('price>EMA20>EMA50'); }
  if (close < ema20 && ema20 < ema50) { bear++; signals.push('price<EMA20<EMA50'); }
  if (rsiVal != null) {
    if (rsiVal > 55) { bull++; signals.push(`RSI ${rsiVal.toFixed(1)} > 55`); }
    else if (rsiVal < 45) { bear++; signals.push(`RSI ${rsiVal.toFixed(1)} < 45`); }
  }
  if (macdData) {
    if (macdData.hist > 0 && macdData.hist > macdData.histPrev) { bull++; signals.push(`MACD hist rising ${macdData.hist.toFixed(2)}`); }
    else if (macdData.hist < 0 && macdData.hist < macdData.histPrev) { bear++; signals.push(`MACD hist falling ${macdData.hist.toFixed(2)}`); }
  }
  if (vwapVal != null) {
    if (close > vwapVal.value) { bull++; signals.push(`above ${vwapVal.kind} ${vwapVal.value.toFixed(2)}`); }
    else if (close < vwapVal.value) { bear++; signals.push(`below ${vwapVal.kind} ${vwapVal.value.toFixed(2)}`); }
  }
  let bias = 'Neutral';
  if (bull >= 3 && bear === 0) bias = 'Bullish';
  else if (bear >= 3 && bull === 0) bias = 'Bearish';
  else if (bull > bear + 1) bias = 'Bullish';
  else if (bear > bull + 1) bias = 'Bearish';
  return { bias, signals, bullScore: bull, bearScore: bear };
}

// One-stop snapshot: bars → all indicators + bias label.
export function snapshotIndicators(bars, tf) {
  if (!bars.length) return { error: 'no bars' };
  const closes = bars.map((b) => b.close);
  const last = bars.at(-1);
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const r = rsi(closes);
  const m = macd(closes);
  const v = ['5m', '15m', '1H'].includes(tf) ? vwapOrTpma(bars) : null;
  const ax = adx(bars);
  const result = {
    tf,
    close: last.close,
    high: last.high,
    low: last.low,
    time: last.time,
    ema20: e20,
    ema50: e50,
    rsi: r,
    macd: m,
    vwap: v,
    adx: ax,
  };
  result.bias = biasFromIndicators({ close: last.close, ema20: e20, ema50: e50, rsiVal: r, macdData: m, vwapVal: v });
  return result;
}

// Composite score across multiple TFs. Weighted: 1H matters most, 5m least.
// Returns { score: -10..10, label, breakdown }.
export function compositeBiasScore(perTF) {
  const weights = { '5m': 1, '15m': 2, '1H': 3, '1D': 1 };
  let score = 0, weightedTotal = 0;
  const breakdown = [];
  for (const [tf, snap] of Object.entries(perTF)) {
    if (!snap?.bias || snap.bias.bias === 'Insufficient') continue;
    const w = weights[tf] || 1;
    const delta = (snap.bias.bullScore - snap.bias.bearScore) * w;
    score += delta;
    weightedTotal += w * 4; // 4 = max signals per TF in current rules
    breakdown.push({ tf, weight: w, bias: snap.bias.bias, bull: snap.bias.bullScore, bear: snap.bias.bearScore, contribution: delta });
  }
  const normalized = weightedTotal ? +(score / weightedTotal * 10).toFixed(2) : 0;
  let label = 'Neutral';
  if (normalized >= 5) label = 'Strong Bullish';
  else if (normalized >= 2) label = 'Bullish';
  else if (normalized <= -5) label = 'Strong Bearish';
  else if (normalized <= -2) label = 'Bearish';
  return { score: normalized, label, breakdown };
}
