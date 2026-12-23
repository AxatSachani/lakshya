#!/usr/bin/env node
// Intraday CE/PE scanner for Indian index options.
// READS DIRECTLY FROM ANGEL ONE — no TradingView dependency.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, unlinkSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
// PROJECT_ROOT is the repository root; rules.json sits alongside this script.
const PROJECT_ROOT = join(__dirname, '..');
const rules = JSON.parse(readFileSync(join(__dirname, 'rules.json'), 'utf8'));

// Load Angel One env + modules
let aoClient, aoInstruments, enrichIdea, saveIdea, saveScan;
try {
  // Node's own .env loader (doesn't override variables already set), so the engine doesn't
  // depend on the file layout of another package's node_modules.
  const envFile = join(PROJECT_ROOT, 'angel-one', '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  aoClient = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'client.js'));
  aoInstruments = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'instruments.js'));
  ({ enrichIdea } = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'enrich.js')));
} catch (e) {
  process.stderr.write(`[fatal] angel-one modules missing: ${e.message}\n`);
  process.exit(1);
}
let lastIdeaFor, openIdeaExists;
let getEmitState, recordEmitState, recordSuppression, recentOiFlow;
try {
  ({
    saveIdea, saveScan, lastIdeaFor, openIdeaExists,
    getEmitState, recordEmitState, recordSuppression, recentOiFlow,
  } = await import(join(PROJECT_ROOT, 'ui', 'src', 'db.js')));
} catch (e) {
  process.stderr.write(`[db] persistence disabled (${e.message.split('\n')[0]})\n`);
}

// ── V2 anticipation-engine modules ──
// Phase 1 observers (populate tables): oiFlow / maxPainDrift / tape / basis /
// FVG / OB. Phase 2 adds: breadth, watchlist scorer, trigger engine, and
// the buildIdeaV2 pullback-entry builder.
let scoreOiFlow, recordMpDrift, recentMpVelocity, scoreTape, scoreBasis, scanFvg, scanOrderBlocks,
    computeBreadth, scoreWatchlist, evaluateTriggers, buildIdeaV2,
    saveWatchlistSignal, markWatchlistConsumed, expireStaleWatchlist,
    saveBreadthSnap, saveOiFlowSnap, buildChain;
try {
  ({ scoreOiFlow } = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'oiFlow.js')));
  ({ buildChain } = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'optionChain.js')));
  ({ recordAndClassify: recordMpDrift, recentMpVelocity } = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'maxPainDrift.js')));
  ({ scoreTape } = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'tape.js')));
  ({ scoreBasis } = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'basis.js')));
  ({ scanFvg } = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'fvg.js')));
  ({ scanOrderBlocks } = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'orderBlocks.js')));
  ({ computeBreadth } = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'breadth.js')));
  ({ scoreWatchlist } = await import(join(__dirname, 'watchlist.js')));
  ({ evaluateTriggers } = await import(join(__dirname, 'triggers.js')));
  ({ buildIdeaV2 } = await import(join(__dirname, 'buildIdeaV2.js')));
  ({ saveWatchlistSignal, markWatchlistConsumed, expireStaleWatchlist, saveBreadthSnap, saveOiFlowSnap }
    = await import(join(PROJECT_ROOT, 'ui', 'src', 'db.js')));
} catch (e) {
  process.stderr.write(`[v2] modules failed to load (${e.message.split('\n')[0]}) — anticipation-engine data will not populate\n`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => process.stderr.write(a.join(' ') + '\n');

// ---------- market hours ----------
function nowIST() { return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' })); }
function inMarketHours() {
  if (!rules.intraday_scan?.marketHoursOnly) return true;
  const d = nowIST(); const day = d.getDay();
  if (!rules.marketHours.days.includes(day)) return false;
  const hm = d.getHours() * 60 + d.getMinutes();
  const [oh, om] = rules.marketHours.open.split(':').map(Number);
  const [ch, cm] = rules.marketHours.close.split(':').map(Number);
  return hm >= oh * 60 + om && hm <= ch * 60 + cm;
}
// P3.V2.4: SESSION-WINDOW PALETTE.
// Resolves the CURRENT IST time to a session window and returns the
// palette overrides that apply. The FIRST matching window wins; unlisted
// times fall through to defaults (no overrides).
// Returns null when session config is disabled or no window matches — the
// caller then uses the base config.
function _istHM(d) { return d.getHours() * 60 + d.getMinutes(); }
function _hmToMinutes(hm) {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
}
function currentSessionWindow(sessionCfg, istDate = nowIST()) {
  if (!sessionCfg || sessionCfg.enabled === false) return null;
  const windows = sessionCfg.windows || [];
  const nowMin = _istHM(istDate);
  for (const w of windows) {
    const start = _hmToMinutes(w.startIST);
    const end   = _hmToMinutes(w.endIST);
    if (nowMin >= start && nowMin < end) return w;
  }
  return null;
}

// ---------- indicators ----------
function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}
function rsi(closes, period = 14) {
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
function rsiPrev(closes, period = 14, lookback = 3) {
  if (closes.length < period + 1 + lookback) return null;
  return rsi(closes.slice(0, closes.length - lookback), period);
}
function emaSeries(values, period) {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  const out = new Array(period - 1).fill(null);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out.push(e);
  for (let i = period; i < values.length; i++) { e = values[i] * k + e * (1 - k); out.push(e); }
  return out;
}
function macd(closes) {
  if (closes.length < 35) return null;
  const e12 = emaSeries(closes, 12);
  const e26 = emaSeries(closes, 26);
  const macdLine = e12.map((v, i) => (v != null && e26[i] != null ? v - e26[i] : null)).filter((v) => v != null);
  if (macdLine.length < 9) return null;
  const sig = emaSeries(macdLine, 9);
  const histNow = macdLine.at(-1) - sig.at(-1);
  const histPrev = macdLine.at(-2) - sig.at(-2);
  return { hist: histNow, histPrev, line: macdLine.at(-1), signal: sig.at(-1) };
}
function vwapOrTpma(bars) {
  // True VWAP if any volume exists; else typical-price moving average (TPMA) — for indices.
  const today = nowIST().toISOString().slice(0, 10);
  const session = bars.filter((b) => new Date(b.time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) === today);
  if (!session.length) return null;
  const totalVol = session.reduce((s, b) => s + (b.volume || 0), 0);
  if (totalVol > 0) {
    let pv = 0, vol = 0;
    for (const b of session) { const tp = (b.high + b.low + b.close) / 3; pv += tp * (b.volume || 0); vol += b.volume || 0; }
    return { value: pv / vol, kind: 'VWAP' };
  }
  // fallback
  const tps = session.map((b) => (b.high + b.low + b.close) / 3);
  return { value: tps.reduce((a, b) => a + b, 0) / tps.length, kind: 'TPMA' };
}
function swing(bars, dir, lookback = 10) {
  const slice = bars.slice(-lookback);
  return dir === 'low' ? Math.min(...slice.map((b) => b.low)) : Math.max(...slice.map((b) => b.high));
}

// Average Directional Index (Wilder, period 14). Returns latest value or null.
// Used as a chop filter — readings < 20 typically indicate range-bound conditions.
function adx(bars, period = 14) {
  if (bars.length < period * 2 + 1) return null;
  const tr = [], plusDM = [], minusDM = [];
  for (let i = 1; i < bars.length; i++) {
    const cur = bars[i], prev = bars[i - 1];
    const high = cur.high, low = cur.low, pHigh = prev.high, pLow = prev.low;
    tr.push(Math.max(high - low, Math.abs(high - prev.close), Math.abs(low - prev.close)));
    const upMove = high - pHigh;
    const downMove = pLow - low;
    plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
  }
  // Wilder smoothing (sum first period, then EMA-like)
  const wilder = (arr) => {
    let s = arr.slice(0, period).reduce((a, b) => a + b, 0);
    const out = [s];
    for (let i = period; i < arr.length; i++) {
      s = s - s / period + arr[i];
      out.push(s);
    }
    return out;
  };
  const trS = wilder(tr), plusS = wilder(plusDM), minusS = wilder(minusDM);
  const dx = [];
  for (let i = 0; i < trS.length; i++) {
    if (trS[i] === 0) { dx.push(0); continue; }
    const plusDI = 100 * (plusS[i] / trS[i]);
    const minusDI = 100 * (minusS[i] / trS[i]);
    const sum = plusDI + minusDI;
    dx.push(sum === 0 ? 0 : (100 * Math.abs(plusDI - minusDI)) / sum);
  }
  if (dx.length < period) return null;
  // ADX = Wilder-smoothed DX
  let adxV = dx.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dx.length; i++) adxV = (adxV * (period - 1) + dx[i]) / period;
  return adxV;
}

// Wilder ATR-14 — used by the V2 emit gate to size the "price moved enough
// to justify a new idea" threshold. Bars-agnostic (5m by default at call site).
function atr14(bars) {
  const N = 14;
  if (!bars || bars.length < N + 1) return null;
  const tr = [];
  for (let i = 1; i < bars.length; i++) {
    const c = bars[i], p = bars[i - 1];
    tr.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
  }
  let a = tr.slice(0, N).reduce((s, v) => s + v, 0) / N;
  for (let i = N; i < tr.length; i++) a = (a * (N - 1) + tr[i]) / N;
  return a;
}

// Opening range = high/low of 5m bars within first N minutes after 09:15 IST.
// V2 additions: track break + retest lifecycle. Retest breakouts (price
// breaks OR, pulls back to it, then re-extends) have ~2× the follow-through
// of first-touch breakouts, so the trigger engine grades them accordingly.
//
// Returns:
//   {
//     high, low, formed,
//     state: 'building' | 'formed' | 'broken_up' | 'broken_down' |
//            'retested_up' | 'retested_down',
//     brokenAt, retestedAt,
//   }
function openingRange(bars5m, windowMinutes = 30) {
  if (!bars5m?.length) return null;
  const istToday = nowIST().toISOString().slice(0, 10);
  const sessionOpenIST = new Date(`${istToday}T09:15:00+05:30`);
  const sessionOpenSec = Math.floor(sessionOpenIST.getTime() / 1000);
  const windowEndSec = sessionOpenSec + windowMinutes * 60;
  const inWindow = bars5m.filter((b) => {
    const istDate = new Date(b.time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    return istDate === istToday && b.time >= sessionOpenSec && b.time < windowEndSec;
  });
  if (!inWindow.length) return null;
  const formed = nowIST().getTime() / 1000 >= windowEndSec;
  const high = Math.max(...inWindow.map((b) => b.high));
  const low = Math.min(...inWindow.map((b) => b.low));

  // Only classify state once the range is formed
  let state = formed ? 'formed' : 'building';
  let brokenAt = null, retestedAt = null;
  if (formed) {
    // Walk bars AFTER the OR window in chronological order
    const postWindow = bars5m.filter((b) => {
      const istDate = new Date(b.time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      return istDate === istToday && b.time >= windowEndSec;
    });
    let breakDir = null;
    for (const b of postWindow) {
      if (!breakDir) {
        if (b.close > high) { breakDir = 'up'; brokenAt = b.time; state = 'broken_up'; }
        else if (b.close < low) { breakDir = 'down'; brokenAt = b.time; state = 'broken_down'; }
        continue;
      }
      // After the break, watch for a retest (touch back into the range)
      // followed by re-extension in the break direction.
      if (breakDir === 'up' && b.low <= high) {
        // Retest tag; wait for confirmation next bar
        if (!retestedAt && b.close > low && b.high >= high) {
          retestedAt = b.time; state = 'retested_up';
        }
      }
      if (breakDir === 'down' && b.high >= low) {
        if (!retestedAt && b.close < high && b.low <= low) {
          retestedAt = b.time; state = 'retested_down';
        }
      }
    }
  }

  return {
    high, low, formed,
    state,
    brokenAt, retestedAt,
    barCount: inWindow.length,
  };
}

// Pull INDIA VIX last close via Angel candles (re-uses fetchBars).
// Returns { last, deltaPct5m, deltaPct30m, deltaPct1h, regime } or null.
// V2 additions: 5m + 30m deltas and a regime flag consumed by the watchlist
// scorer. A sudden VIX spike is a leader for spot direction (fear pulse).
async function vixSnapshot() {
  try {
    const bars = await fetchBars('INDIAVIX', '5m');
    if (!bars.length) return null;
    const last = bars.at(-1).close;
    const at = (barsBack) => (bars.length > barsBack ? bars[bars.length - 1 - barsBack].close : null);
    const px5m = at(1);       // 1 × 5m bar ago
    const px30m = at(6);      // 6 × 5m bars ago
    const px1h = at(12);      // 12 × 5m bars ago
    const pct = (from) => (from != null && from > 0 ? +(((last - from) / from) * 100).toFixed(2) : null);
    const deltaPct5m = pct(px5m);
    const deltaPct30m = pct(px30m);
    const deltaPct1h = pct(px1h);

    // Regime classification (drives factor score in watchlist)
    //   spiking  — sharp rise in last 5m OR 30m
    //   rising   — sustained rise over the hour (fear building)
    //   falling  — sustained decline (fear draining)
    //   calm     — flat / low VIX absolute
    const V2 = rules.engineV2?.vixMicro || {};
    const spike5 = V2.spikePct5m ?? 3.0;
    const spike30 = V2.spikePct30m ?? 5.0;
    let regime = 'calm';
    if ((deltaPct5m != null && deltaPct5m >= spike5) || (deltaPct30m != null && deltaPct30m >= spike30)) regime = 'spiking';
    else if (deltaPct1h != null && deltaPct1h >= 1.0) regime = 'rising';
    else if (deltaPct1h != null && deltaPct1h <= -1.0) regime = 'falling';

    return {
      last: +last.toFixed(2),
      deltaPct5m,
      deltaPct30m,
      deltaPct1h,
      regime,
      // Legacy alias so existing filter code (vixFilter) keeps working
      prev1h: px1h,
    };
  } catch (e) {
    log(`[vix] fetch failed: ${e.message}`);
    return null;
  }
}

// Volume confirmation on the picked option leg's 5m bars.
// Returns { ratio, lastVol, avgVol } or null.
async function volumeConfirmation(leg, underlying, lookbackBars = 20) {
  if (!leg?.symbol) return null;
  try {
    const exchSeg = underlying === 'SENSEX' ? 'BFO' : 'NFO';
    let token = leg.token;
    if (!token) {
      const opts = await aoInstruments.findOptionsFor(underlying, null);
      const inst = opts.find((o) => o.symbol === leg.symbol);
      token = inst?.token;
    }
    if (!token) return null;
    const todate = new Date();
    const fromdate = new Date(todate.getTime() - 2 * 86400 * 1000);
    const rows = await aoClient.getCandles({
      exchange: exchSeg,
      symboltoken: String(token),
      interval: 'FIVE_MINUTE',
      fromdate: fmtDate(fromdate),
      todate: fmtDate(todate),
    });
    if (!rows?.length) return null;
    const vols = rows.map((r) => +r[5] || 0);
    if (vols.length < 2) return null;
    const lastVol = vols.at(-1);
    const prev = vols.slice(-Math.min(lookbackBars + 1, vols.length), -1);
    if (!prev.length) return null;
    const avg = prev.reduce((a, b) => a + b, 0) / prev.length;
    if (avg === 0) return { ratio: null, lastVol, avgVol: 0 };
    return { ratio: +(lastVol / avg).toFixed(2), lastVol, avgVol: +avg.toFixed(0) };
  } catch (e) {
    log(`[volconf] ${leg.symbol} failed: ${e.message}`);
    return null;
  }
}

// 1H % change of NIFTY and BANKNIFTY — if both same sign + magnitude reasonable,
// the move is broad-based. Divergence = single-index breakout = weaker.
async function relativeStrength() {
  try {
    const [n, bn] = await Promise.all([fetchBars('NIFTY', '1H'), fetchBars('BANKNIFTY', '1H')]);
    if (!n.length || !bn.length) return null;
    const nLast = n.at(-1).close, nPrev = n.length >= 2 ? n.at(-2).close : null;
    const bLast = bn.at(-1).close, bPrev = bn.length >= 2 ? bn.at(-2).close : null;
    if (!nPrev || !bPrev) return null;
    const nPct = ((nLast - nPrev) / nPrev) * 100;
    const bPct = ((bLast - bPrev) / bPrev) * 100;
    const aligned = Math.sign(nPct) === Math.sign(bPct) && Math.abs(nPct) > 0.05 && Math.abs(bPct) > 0.05;
    return {
      nifty: +nPct.toFixed(2),
      banknifty: +bPct.toFixed(2),
      aligned,
      leader: Math.abs(nPct) >= Math.abs(bPct) ? 'NIFTY' : 'BANKNIFTY',
    };
  } catch (e) {
    log(`[rs] fetch failed: ${e.message}`);
    return null;
  }
}

// ---------- bias ----------
function biasFor(snap) {
  const { close, ema20, ema50, rsiVal, macdData, vwapVal } = snap;
  if (close == null || ema20 == null || ema50 == null) return { bias: 'Insufficient', signals: [] };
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

// ---------- Angel One candle fetch ----------
const TF_TO_AO = { '5m': 'FIVE_MINUTE', '15m': 'FIFTEEN_MINUTE', '1H': 'ONE_HOUR', '1D': 'ONE_DAY' };
function pad(n) { return String(n).padStart(2, '0'); }
function fmtDate(d) { return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }

const DAYS_FOR_TF = { '5m': 5, '15m': 10, '1H': 60, '1D': 365 };

async function fetchBars(underlying, tf, retries = 2) {
  const interval = TF_TO_AO[tf];
  if (!interval) throw new Error('unsupported tf: ' + tf);
  const inst = await aoInstruments.findIndex(underlying);
  if (!inst) throw new Error('instrument not found: ' + underlying);
  const days = DAYS_FOR_TF[tf] || 5;
  const todate = new Date();
  const fromdate = new Date(todate.getTime() - days * 86400 * 1000);
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const rows = await aoClient.getCandles({
        exchange: inst.exch_seg,
        symboltoken: String(inst.token),
        interval,
        fromdate: fmtDate(fromdate),
        todate: fmtDate(todate),
      });
      return (rows || []).map((r) => ({
        time: Math.floor(new Date(r[0]).getTime() / 1000),
        open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5],
      }));
    } catch (e) {
      if (attempt === retries) throw e;
      if (/403|429|rate/i.test(e.message)) await sleep(1500 + attempt * 1500);
      else throw e;
    }
  }
}

// ---------- per-(symbol, tf) snapshot ----------
function snapFromBars(symbol, tf, bars) {
  if (!bars?.length) throw new Error('no bars');
  const closes = bars.map((b) => b.close);
  const last = bars.at(-1);
  const snap = {
    symbol, timeframe: tf, source: 'angel-one',
    close: last.close, time: last.time,
    high: last.high, low: last.low, volume: last.volume,
    ema20: ema(closes, 20), ema50: ema(closes, 50),
    rsiVal: rsi(closes), rsiPrev: rsiPrev(closes),
    macdData: macd(closes),
    vwapVal: ['5m', '15m', '1H'].includes(tf) ? vwapOrTpma(bars) : null,
    swingLow5: tf === '5m' ? swing(bars, 'low', 10) : null,
    swingHigh5: tf === '5m' ? swing(bars, 'high', 10) : null,
  };
  snap.biasResult = biasFor(snap);
  return snap;
}
async function snapshotOne(symbol, tf) {
  const underlying = symbol.replace(/^(NSE|BSE):/, '');
  const bars = await fetchBars(underlying, tf);
  return { snap: snapFromBars(symbol, tf, bars), bars };
}

// Pure gap calculation from cached daily bars. Returns same shape as gapInfo() but
// without making a fetch — used in main() to avoid double-fetching dailies.
function gapFromBars(dailyBars, flatThresholdPct = 0.15) {
  if (!dailyBars || dailyBars.length < 2) return null;
  const istToday = nowIST().toISOString().slice(0, 10);
  let todayIdx = -1;
  for (let i = dailyBars.length - 1; i >= 0; i--) {
    const istDate = new Date(dailyBars[i].time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    if (istDate === istToday) { todayIdx = i; break; }
  }
  if (todayIdx < 1) return null;
  const today = dailyBars[todayIdx];
  const prev = dailyBars[todayIdx - 1];
  if (!prev?.close) return null;
  const pct = ((today.open - prev.close) / prev.close) * 100;
  let kind = 'flat';
  if (pct > flatThresholdPct) kind = 'gap_up';
  else if (pct < -flatThresholdPct) kind = 'gap_down';
  return { kind, pct: +pct.toFixed(2), prevClose: prev.close, todayOpen: today.open };
}

// ---------- trade idea engine ----------
function buildIdea(symbol, tfs) {
  const oneH = tfs['1H'], fifteen = tfs['15m'], five = tfs['5m'];
  if (!oneH || !fifteen || !five) return null;
  if (oneH.error || fifteen.error || five.error) return null;
  if (!oneH.biasResult || !fifteen.biasResult || !five.biasResult) return null;

  const trendBull = oneH.biasResult.bias === 'Bullish' && fifteen.biasResult.bias === 'Bullish';
  const trendBear = oneH.biasResult.bias === 'Bearish' && fifteen.biasResult.bias === 'Bearish';
  if (!trendBull && !trendBear) return null;

  const r = five.rsiVal, rp = five.rsiPrev;
  const m = five.macdData;
  const vw = five.vwapVal?.value;
  const px = five.close;

  if (trendBull) {
    const rsiOK = r != null && r > 50 && (rp == null || r > rp);
    const macdOK = m && m.hist > 0 && m.hist >= m.histPrev;
    const vwapOK = vw == null || px > vw;
    if (!(rsiOK && macdOK && vwapOK)) return null;
    const stop = Math.min(five.swingLow5 || px * 0.997, five.ema20 || px * 0.997);
    const risk = px - stop;
    if (risk <= 0) return null;
    return {
      symbol, trade_type: 'CE_buy', direction: 'BULLISH',
      spot: px, time: new Date(five.time * 1000).toISOString(),
      confidence: oneH.biasResult.bullScore + fifteen.biasResult.bullScore >= 7 ? 'High' : 'Medium',
      strike_hint: 'ATM',
      entry_zone: [+(px - risk * 0.3).toFixed(2), +(px + risk * 0.2).toFixed(2)],
      stop: +stop.toFixed(2),
      target_1: +(px + risk * 1).toFixed(2),
      target_2: +(px + risk * 2).toFixed(2),
      risk_points: +risk.toFixed(2),
      invalidation: `5m close below ${stop.toFixed(2)}`,
      reasoning: [
        `1H bias Bullish: ${oneH.biasResult.signals.join(', ')}`,
        `15m bias Bullish: ${fifteen.biasResult.signals.join(', ')}`,
        `5m trigger: RSI ${r?.toFixed(1)}, MACD hist ${m?.hist?.toFixed(2)}, ${vw ? `above ${five.vwapVal.kind}` : 'no vwap'}`,
      ],
      warnings: warningsFor(symbol),
    };
  }
  if (trendBear) {
    const rsiOK = r != null && r < 50 && (rp == null || r < rp);
    const macdOK = m && m.hist < 0 && m.hist <= m.histPrev;
    const vwapOK = vw == null || px < vw;
    if (!(rsiOK && macdOK && vwapOK)) return null;
    const stop = Math.max(five.swingHigh5 || px * 1.003, five.ema20 || px * 1.003);
    const risk = stop - px;
    if (risk <= 0) return null;
    return {
      symbol, trade_type: 'PE_buy', direction: 'BEARISH',
      spot: px, time: new Date(five.time * 1000).toISOString(),
      confidence: oneH.biasResult.bearScore + fifteen.biasResult.bearScore >= 7 ? 'High' : 'Medium',
      strike_hint: 'ATM',
      entry_zone: [+(px - risk * 0.2).toFixed(2), +(px + risk * 0.3).toFixed(2)],
      stop: +stop.toFixed(2),
      target_1: +(px - risk * 1).toFixed(2),
      target_2: +(px - risk * 2).toFixed(2),
      risk_points: +risk.toFixed(2),
      invalidation: `5m close above ${stop.toFixed(2)}`,
      reasoning: [
        `1H bias Bearish: ${oneH.biasResult.signals.join(', ')}`,
        `15m bias Bearish: ${fifteen.biasResult.signals.join(', ')}`,
        `5m trigger: RSI ${r?.toFixed(1)}, MACD hist ${m?.hist?.toFixed(2)}, ${vw ? `below ${five.vwapVal.kind}` : 'no vwap'}`,
      ],
      warnings: warningsFor(symbol),
    };
  }
  return null;
}
// Watchlist symbols whose options expire today (IST), read from Angel's instrument master
// at the start of each scan. Exchanges move expiry weekdays (NIFTY moved to Tuesday and
// BANKNIFTY lost its weeklies in 2025), so the contracts themselves are the source of truth.
let expiringToday = new Set();
async function loadExpiringToday() {
  const d = nowIST();
  const month = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][d.getMonth()];
  const today = `${String(d.getDate()).padStart(2, '0')}${month}${d.getFullYear()}`;
  const out = new Set();
  for (const symbol of rules.watchlist || []) {
    try {
      const options = await aoInstruments.findOptionsFor(symbol.split(':')[1], today);
      if (options.length) out.add(symbol);
    } catch { /* instrument master unavailable: no expiry warning this scan */ }
  }
  expiringToday = out;
}

function warningsFor(symbol) {
  const w = [];
  const d = nowIST();
  if (expiringToday.has(symbol)) {
    const hm = d.getHours() * 60 + d.getMinutes();
    if (hm > 14 * 60 + 30) w.push('EXPIRY DAY AFTER 14:30 — theta cliff, avoid fresh CE/PE buys');
    else w.push('Expiry day — premium decay accelerates after 14:00');
  }
  return w;
}

// ---------- quality-layer filters (V1: demote-only) ----------
// Each filter returns { shift, reason }. Reasons are sign-prefixed and pushed
// into idea.enrichment.confidenceAdjustments[]. Net shift accumulates into
// idea.enrichment.qualityScore and is resolved into the final confidence tier
// via the same upgrade/downgrade ladder used by enrich.js.
function vixFilter(vix, rules) {
  if (!vix || vix.last == null) return { shift: 0, reason: null };
  const { normalMax = 15, elevatedMax = 18 } = rules.engineRules?.vix || {};
  let shift = 0, label = 'normal';
  if (vix.last > elevatedMax) { shift = -1; label = 'high'; }
  else if (vix.last > normalMax) { shift = -0.5; label = 'elevated'; }
  if (shift === 0) return { shift: 0, reason: null };
  const spike = vix.deltaPct1h != null && vix.deltaPct1h > 5;
  const spikeNote = spike ? `, +${vix.deltaPct1h}% in last 1H` : '';
  return { shift, reason: `${shift > 0 ? '+' : ''}${shift} VIX ${vix.last} ${label}${spikeNote} → IV crush risk for buyers` };
}
function volumeFilter(vol, rules) {
  if (!vol || vol.ratio == null) return { shift: 0, reason: null };
  const { minLegRatio = 1.2 } = rules.engineRules?.volume || {};
  const ratio = vol.ratio;
  if (ratio >= minLegRatio) return { shift: 0, reason: null };
  if (ratio < 0.7) return { shift: -1, reason: `−1 leg volume ${ratio}× vs 20-bar avg → no participation` };
  return { shift: -0.5, reason: `−0.5 leg volume ${ratio}× < ${minLegRatio}× threshold → weak confirmation` };
}
function chopFilter(adxVal, rules) {
  if (adxVal == null) return { shift: 0, reason: null };
  const { minAdx15m = 20, hardFloorAdx = 15 } = rules.engineRules?.chop || {};
  if (adxVal < hardFloorAdx) return { shift: -1, reason: `−1 ADX(15m) ${adxVal.toFixed(1)} < ${hardFloorAdx} → strongly range-bound` };
  if (adxVal < minAdx15m) return { shift: -0.5, reason: `−0.5 ADX(15m) ${adxVal.toFixed(1)} < ${minAdx15m} → choppy` };
  return { shift: 0, reason: null };
}
function dailyBiasFilter(dailySnap, idea, rules) {
  const mode = rules.engineRules?.dailyBias?.mode || 'noConflict';
  if (mode === 'off' || !dailySnap?.biasResult) return { shift: 0, reason: null };
  const dBias = dailySnap.biasResult.bias;
  const isCE = idea.trade_type === 'CE_buy';
  const conflict = (isCE && dBias === 'Bearish') || (!isCE && dBias === 'Bullish');
  const aligned = (isCE && dBias === 'Bullish') || (!isCE && dBias === 'Bearish');
  if (conflict) return { shift: -1, reason: `−1 1D bias ${dBias} conflicts with ${idea.trade_type} → counter-trend` };
  if (aligned) return { shift: +0.5, reason: `+0.5 1D bias ${dBias} aligns → higher-timeframe tailwind` };
  return { shift: 0, reason: null };
}
function openingRangeFilter(or, idea) {
  if (!or || !or.formed) return { shift: 0, reason: null };
  const spot = idea.spot;
  if (spot == null) return { shift: 0, reason: null };
  const isCE = idea.trade_type === 'CE_buy';
  if (isCE) {
    if (spot > or.high) return { shift: +0.5, reason: `+0.5 spot ${spot} > OR-high ${or.high.toFixed(0)} → momentum breakout` };
    if (spot < or.low) return { shift: -0.5, reason: `−0.5 CE_buy below OR-low ${or.low.toFixed(0)} → counter to range break` };
    return { shift: -0.5, reason: `−0.5 spot inside opening range [${or.low.toFixed(0)}, ${or.high.toFixed(0)}] → no commitment` };
  }
  // PE_buy mirror
  if (spot < or.low) return { shift: +0.5, reason: `+0.5 spot ${spot} < OR-low ${or.low.toFixed(0)} → momentum breakdown` };
  if (spot > or.high) return { shift: -0.5, reason: `−0.5 PE_buy above OR-high ${or.high.toFixed(0)} → counter to range break` };
  return { shift: -0.5, reason: `−0.5 spot inside opening range [${or.low.toFixed(0)}, ${or.high.toFixed(0)}] → no commitment` };
}
function gapFilter(gap, idea) {
  if (!gap) return { shift: 0, reason: null };
  const isCE = idea.trade_type === 'CE_buy';
  if (gap.kind === 'gap_up' && isCE) return { shift: +0.5, reason: `+0.5 gap-up ${gap.pct}% aligned with CE_buy` };
  if (gap.kind === 'gap_down' && !isCE) return { shift: +0.5, reason: `+0.5 gap-down ${gap.pct}% aligned with PE_buy` };
  if (gap.kind === 'gap_up' && !isCE) return { shift: -0.5, reason: `−0.5 PE_buy against gap-up ${gap.pct}% → fade trade` };
  if (gap.kind === 'gap_down' && isCE) return { shift: -0.5, reason: `−0.5 CE_buy against gap-down ${gap.pct}% → fade trade` };
  return { shift: 0, reason: null };
}
function relativeStrengthFilter(rs, idea) {
  if (!rs) return { shift: 0, reason: null };
  const isCE = idea.trade_type === 'CE_buy';
  if (rs.aligned) {
    const bothUp = isCE && rs.nifty > 0 && rs.banknifty > 0;
    const bothDown = !isCE && rs.nifty < 0 && rs.banknifty < 0;
    if (bothUp || bothDown) return { shift: +0.5, reason: `+0.5 NIFTY ${rs.nifty}% & BANKNIFTY ${rs.banknifty}% aligned (1H) → broad participation` };
  }
  if (Math.sign(rs.nifty) !== Math.sign(rs.banknifty)) {
    return { shift: -0.5, reason: `−0.5 NIFTY ${rs.nifty}% vs BANKNIFTY ${rs.banknifty}% divergent (1H) → narrow move` };
  }
  return { shift: 0, reason: null };
}
function upgradeConf(c) { return c === 'Medium' ? 'High' : (c === 'Low' ? 'Medium' : c); }
function downgradeConf(c) { return c === 'High' ? 'Medium' : (c === 'Medium' ? 'Low' : c); }

// Run all scanner-side quality filters + resolve final confidence.
// Appends sign-tagged reasons into idea.enrichment.confidenceAdjustments[].
// Sets idea.enrichment.qualityScore (net shift) and idea.confidence (tier).
function applyQualityFilters(idea, ctx, rules) {
  if (!idea) return idea;
  idea.enrichment = idea.enrichment || {};
  const adjustments = idea.enrichment.confidenceAdjustments || [];
  let netShift = 0;
  const run = (f) => {
    const r = f();
    if (r?.reason) adjustments.push(r.reason);
    if (r?.shift) netShift += r.shift;
  };
  run(() => vixFilter(ctx.vix, rules));
  run(() => chopFilter(ctx.adx15m, rules));
  run(() => dailyBiasFilter(ctx.dailySnap, idea, rules));
  run(() => openingRangeFilter(ctx.openingRange, idea));
  run(() => gapFilter(ctx.gap, idea));
  run(() => relativeStrengthFilter(ctx.rs, idea));
  run(() => volumeFilter(ctx.legVol, rules));

  idea.enrichment.confidenceAdjustments = adjustments;
  idea.enrichment.qualityScore = +netShift.toFixed(1);
  idea.enrichment.qualityContext = {
    vix: ctx.vix || null,
    adx15m: ctx.adx15m != null ? +ctx.adx15m.toFixed(1) : null,
    dailyBias: ctx.dailySnap?.biasResult?.bias || null,
    openingRange: ctx.openingRange || null,
    gap: ctx.gap || null,
    rs: ctx.rs || null,
    legVol: ctx.legVol || null,
  };

  // Resolve final confidence — only when not in demoteOnly mode do shifts skip emit.
  // In demoteOnly the confidence is still adjusted; the V1 distinction is that
  // we never set status='blocked'. Dedupe is the only hard skip.
  let conf = idea.confidence;
  if (netShift >= 1.5) conf = upgradeConf(conf);
  else if (netShift <= -1.5) conf = downgradeConf(conf);
  // double-step for extreme shifts
  if (netShift >= 3) conf = upgradeConf(conf);
  if (netShift <= -3) conf = downgradeConf(conf);
  idea.confidence = conf;
  return idea;
}

// Cooldown / open-idea dedupe. Returns { skip: boolean, reason: string|null }.
// P3.V1.3: Pin-zone structural gate for V1 emit path.
// If spot sits within ±0.15% of Max Pain, long options are structurally
// disadvantaged (no directional magnet edge, theta cliff). Skip emit
// regardless of trigger quality. Threshold pulled from rules.engineRules.pinZone
// so it's tunable per-instrument as we learn.
function pinZoneCheck(idea, rules) {
  const cfg = rules.engineRules?.pinZone || {};
  const bandPct = cfg.bandPct ?? 0.0015; // ±0.15% default
  if (cfg.enabled === false) return { skip: false, reason: null };
  const spot = idea.spot;
  const mp = idea.enrichment?.maxPain?.strike;
  if (!spot || !mp || !isFinite(spot) || !isFinite(mp)) return { skip: false, reason: null };
  const distPct = Math.abs(mp - spot) / spot;
  if (distPct < bandPct) {
    return {
      skip: true,
      reason: `pin zone (spot ${spot.toFixed(2)} vs MP ${mp}, dist ${(distPct * 100).toFixed(3)}% < ${(bandPct * 100).toFixed(2)}%)`,
      distance_pct: distPct,
    };
  }
  return { skip: false, reason: null };
}

// BUILDUP gate: cross-check candidate emit against the latest oi_flow_history
// snapshot for the underlying. Interpretation matrix:
//   CE_buy + bullish OI  → LONG BUILDUP     ✓ allow
//   CE_buy + neutral OI  → UNKNOWN          ✓ allow (OI lags, don't over-punish)
//   CE_buy + bearish OI  → SHORT COVER      ✗ suppress (fragile squeeze, not real bull)
//   PE_buy + bearish OI  → SHORT BUILDUP    ✓ allow
//   PE_buy + neutral OI  → UNKNOWN          ✓ allow
//   PE_buy + bullish OI  → LONG UNWIND      ✗ suppress (fragile puke, likely bounce)
// Returns { skip: bool, interpretation: string, direction: string, source: 'oi_flow_history' }.
// If no snapshot exists or it's stale beyond maxAgeMinutes, returns { skip: false,
// interpretation: 'unknown' } — the gate is deliberately lenient when data
// is missing so a fresh scan on a fresh day isn't blocked.
function buildupCheck(idea, rules, deps) {
  const cfg = rules.engineRules?.buildupGate || {};
  if (cfg.enabled === false) return { skip: false, interpretation: 'disabled' };
  const isV2 = idea.engine_version === 'v2';
  const gateOn = isV2 ? cfg.requireConfirmationForV2 !== false : cfg.requireConfirmationForV1 !== false;
  if (!gateOn) return { skip: false, interpretation: 'gate_off' };
  const maxAgeMin = cfg.maxAgeMinutes ?? 15;
  const recent = deps.recentOiFlow?.(idea.symbol, 1) || [];
  const latest = recent[0];
  if (!latest || !latest.ts) return { skip: false, interpretation: 'no_data' };
  const ageMin = (Date.now() - new Date(latest.ts).getTime()) / 60000;
  if (ageMin > maxAgeMin) return { skip: false, interpretation: 'stale', ageMin: +ageMin.toFixed(1) };
  const dir = latest.direction; // 'bullish' | 'bearish' | 'neutral'
  const wantDir = idea.trade_type === 'CE_buy' ? 'bullish' : 'bearish';
  const oppDir  = idea.trade_type === 'CE_buy' ? 'bearish' : 'bullish';
  let interpretation;
  let skip = false;
  if (dir === wantDir) interpretation = idea.trade_type === 'CE_buy' ? 'LONG_BUILDUP' : 'SHORT_BUILDUP';
  else if (dir === oppDir) {
    interpretation = idea.trade_type === 'CE_buy' ? 'SHORT_COVER' : 'LONG_UNWIND';
    skip = true;
  } else interpretation = 'neutral';
  return { skip, interpretation, direction: dir, oi_score: latest.score, ts: latest.ts, ageMin: +ageMin.toFixed(1) };
}

function dedupeCheck(idea, rules) {
  if (!lastIdeaFor || !openIdeaExists) return { skip: false, reason: null };
  const { cooldownMinutes = 15, blockIfOpenSameSymbol = true } = rules.engineRules?.dedupe || {};
  if (blockIfOpenSameSymbol && openIdeaExists(idea.symbol, idea.trade_type)) {
    return { skip: true, reason: `open ${idea.trade_type} for ${idea.symbol} already exists` };
  }
  const last = lastIdeaFor(idea.symbol, idea.trade_type);
  if (last?.created_at) {
    const ageMin = (Date.now() - new Date(last.created_at).getTime()) / 60000;
    if (ageMin < cooldownMinutes) {
      return { skip: true, reason: `cooldown: last ${idea.trade_type} for ${idea.symbol} was ${ageMin.toFixed(1)} min ago (< ${cooldownMinutes} min)` };
    }
  }
  return { skip: false, reason: null };
}

// rules.json paths: `~/...` is the home folder, a relative path is inside the project.
function expandHome(p) {
  if (p?.startsWith('~')) return join(homedir(), p.slice(1));
  return p && !isAbsolute(p) ? join(PROJECT_ROOT, p) : p;
}
function cleanup(dir, keepDays) {
  if (!existsSync(dir)) return;
  const cutoff = Date.now() - keepDays * 86400 * 1000;
  for (const f of readdirSync(dir)) {
    const fp = join(dir, f);
    try { if (statSync(fp).mtimeMs < cutoff) unlinkSync(fp); } catch {}
  }
}

async function main() {
  if (!inMarketHours()) {
    log(`[scan] outside market hours (IST ${nowIST().toISOString()}) — skipping`);
    process.exit(0);
  }
  const stamp = nowIST().toISOString().replace('T', '_').replace(/:/g, '-').slice(0, 16);
  const sessionsDir = expandHome(rules.intraday_scan.saveSessionsTo);
  const ideasDir = expandHome(rules.intraday_scan.emitIdeasTo);
  mkdirSync(sessionsDir, { recursive: true });
  mkdirSync(ideasDir, { recursive: true });

  const session = {
    startedAt: new Date().toISOString(),
    istTime: nowIST().toISOString(),
    source: 'angel-one',
    engineMode: rules.engineRules?.mode || 'demoteOnly',
    results: {},
    ideas: [],
    suppressedIdeas: [],
    errors: [],
  };

  // Shared quality-context fetched once per scan
  await loadExpiringToday();
  if (expiringToday.size) log(`[ctx] expiry today: ${[...expiringToday].join(', ')}`);
  const vix = await vixSnapshot();
  if (vix) log(`[ctx] VIX last=${vix.last} Δ1h=${vix.deltaPct1h ?? 'n/a'}%`);
  const rs = await relativeStrength();
  if (rs) log(`[ctx] RS NIFTY ${rs.nifty}% / BANKNIFTY ${rs.banknifty}% aligned=${rs.aligned}`);

  // bars cache: `${symbol}:${tf}` → bars[]
  const barsCache = new Map();

  // P3.V2.4: resolve session window ONCE per scan tick. Both V1 and V2 emit
  // paths consult it. Windows are static within a 5-min tick so re-resolving
  // per-symbol would just add clock skew risk.
  const _engineV2Early = rules.engineV2 || {};
  const sessionWindow = currentSessionWindow(_engineV2Early.session);
  const sessionSuppress = sessionWindow?.suppress === true;
  const sessionDisabledTriggers = new Set(sessionWindow?.disabledTriggers || []);
  if (sessionWindow) {
    log(`[session] window='${sessionWindow.name}' suppress=${sessionSuppress} threshold_override=${sessionWindow.scoreThresholdOverride ?? 'none'} disabled=[${[...sessionDisabledTriggers].join(',') || 'none'}]`);
  }

  for (const symbol of rules.watchlist) {
    session.results[symbol] = {};
    for (const tf of rules.timeframes) {
      try {
        log(`[scan] ${symbol} ${tf}`);
        const { snap, bars } = await snapshotOne(symbol, tf);
        session.results[symbol][tf] = snap;
        barsCache.set(`${symbol}:${tf}`, bars);
      } catch (e) {
        log(`[scan] ${symbol} ${tf} ERROR ${e.message}`);
        session.errors.push({ symbol, tf, error: e.message });
        session.results[symbol][tf] = { error: e.message };
      }
      await sleep(350); // Angel One historical API rate limit ≈ 3 req/sec
    }
    let idea = buildIdea(symbol, session.results[symbol]);
    if (!idea) continue;

    // Enrichment (options chain / Greeks / OI buildup / IV regime / Max Pain / PCR)
    if (enrichIdea) {
      try { log(`[enrich] ${symbol} ${idea.trade_type}`); idea = await enrichIdea(idea); }
      catch (e) { log(`[enrich] failed for ${symbol}: ${e.message}`); idea.enrichment = { ...(idea.enrichment || {}), error: e.message }; }
    }

    // Per-symbol context: daily bars (for gap + 1D bias) and 15m ADX + 5m OR
    const underlying = symbol.replace(/^(NSE|BSE):/, '');
    let dailySnap = null, gap = null;
    try {
      const dailyBars = await fetchBars(underlying, '1D');
      barsCache.set(`${symbol}:1D`, dailyBars);
      dailySnap = snapFromBars(symbol, '1D', dailyBars);
      gap = gapFromBars(dailyBars, rules.engineRules?.gap?.flatThresholdPct ?? 0.15);
      session.results[symbol]['1D'] = dailySnap;
    } catch (e) {
      log(`[ctx] ${symbol} 1D fetch failed: ${e.message}`);
    }
    await sleep(350);

    const bars15 = barsCache.get(`${symbol}:15m`);
    const bars5 = barsCache.get(`${symbol}:5m`);
    const adx15m = bars15 ? adx(bars15) : null;
    const or = bars5 ? openingRange(bars5, rules.engineRules?.openingRange?.windowMinutes ?? 30) : null;

    // Per-leg volume confirmation (5m option-leg volume vs 20-bar avg)
    let legVol = null;
    if (idea.enrichment?.leg?.symbol) {
      legVol = await volumeConfirmation(idea.enrichment.leg, underlying, rules.engineRules?.volume?.lookbackBars ?? 20);
      await sleep(350);
    }

    // Run all quality filters (demote-only annotations + qualityScore)
    idea = applyQualityFilters(idea, { vix, rs, dailySnap, gap, adx15m, openingRange: or, legVol }, rules);

    // P3.V2.4: Session-window suppression on V1 emit path. Opening auction
    // (13.6% WR) and pre-close gamma cliff (0% WR) are structural no-trade
    // windows — regardless of trigger quality.
    if (sessionSuppress) {
      const reason = sessionWindow.reason || `session:${sessionWindow.name}`;
      log(`[scan] suppressed (${reason}): ${symbol} ${idea.trade_type}`);
      session.suppressedIdeas.push({
        symbol: idea.symbol, trade_type: idea.trade_type,
        confidence: idea.confidence,
        qualityScore: idea.enrichment?.qualityScore ?? null,
        reason,
      });
      if (recordSuppression) {
        try {
          recordSuppression({
            symbol: idea.symbol, trade_type: idea.trade_type, engine: 'v1',
            reason, spot: idea.spot,
            max_pain: idea.enrichment?.maxPain?.strike ?? null,
            detail: { window: sessionWindow.name, confidence: idea.confidence },
          });
        } catch {}
      }
      continue;
    }

    // P3.V1.3: Pin-zone structural gate — hard skip if spot ≈ Max Pain.
    // Enforced BEFORE dedupe/quality filters because it's an instrument-vs-state
    // incompatibility, not a quality judgment.
    const pinZ = pinZoneCheck(idea, rules);
    if (pinZ.skip) {
      log(`[scan] suppressed (pin zone): ${symbol} ${idea.trade_type} → ${pinZ.reason}`);
      session.suppressedIdeas.push({
        symbol: idea.symbol,
        trade_type: idea.trade_type,
        confidence: idea.confidence,
        qualityScore: idea.enrichment?.qualityScore ?? null,
        reason: `pin_zone: ${pinZ.reason}`,
      });
      if (recordSuppression) {
        try {
          recordSuppression({
            symbol: idea.symbol, trade_type: idea.trade_type, engine: 'v1',
            reason: 'pin_zone', spot: idea.spot,
            max_pain: idea.enrichment?.maxPain?.strike ?? null,
            detail: { distance_pct: pinZ.distance_pct, confidence: idea.confidence },
          });
        } catch {}
      }
      continue;
    }

    // Dedupe (the one hard skip even in demote-only mode)
    const dedupe = dedupeCheck(idea, rules);
    if (dedupe.skip) {
      log(`[scan] suppressed (dedupe): ${symbol} ${idea.trade_type} → ${dedupe.reason}`);
      session.suppressedIdeas.push({
        symbol: idea.symbol,
        trade_type: idea.trade_type,
        confidence: idea.confidence,
        qualityScore: idea.enrichment?.qualityScore ?? null,
        reason: dedupe.reason,
      });
      if (recordSuppression) {
        try {
          recordSuppression({
            symbol: idea.symbol, trade_type: idea.trade_type, engine: 'v1',
            reason: 'dedupe', spot: idea.spot,
            max_pain: idea.enrichment?.maxPain?.strike ?? null,
            detail: { reason: dedupe.reason },
          });
        } catch {}
      }
      continue;
    }

    // BUILDUP GATE — cross-check emit against latest F&O OI flow direction.
    // Fragile-move interpretations (SHORT COVER / LONG UNWIND) hard-skip;
    // strong-confirmation (LONG BUILDUP / SHORT BUILDUP) and neutral pass.
    const buildup = buildupCheck(idea, rules, { recentOiFlow });
    if (buildup.skip) {
      log(`[scan] suppressed (buildup): ${symbol} ${idea.trade_type} → ${buildup.interpretation} (OI ${buildup.direction})`);
      session.suppressedIdeas.push({
        symbol: idea.symbol, trade_type: idea.trade_type,
        confidence: idea.confidence,
        qualityScore: idea.enrichment?.qualityScore ?? null,
        reason: `buildup:${buildup.interpretation}`,
      });
      if (recordSuppression) {
        try {
          recordSuppression({
            symbol: idea.symbol, trade_type: idea.trade_type, engine: 'v1',
            reason: `buildup:${buildup.interpretation}`, spot: idea.spot,
            max_pain: idea.enrichment?.maxPain?.strike ?? null,
            detail: buildup,
          });
        } catch {}
      }
      continue;
    }
    // Stamp interpretation on enrichment so the UI can show the tag.
    idea.enrichment = { ...(idea.enrichment || {}), buildup };

    session.ideas.push(idea);
    if (saveIdea) {
      try { saveIdea(idea, session.istTime); log(`[db] saved idea ${symbol} ${idea.trade_type} qs=${idea.enrichment?.qualityScore ?? '?'} buildup=${buildup.interpretation}`); }
      catch (e) { log(`[db] save failed: ${e.message}`); }
    }

    // ── V2 Phase 1 observers (chain-dependent) ──
    // OI-flow was scored inside enrichIdea (cheap since chain was built there).
    // Just read the summary off the enrichment blob.
    if (idea.enrichment?.oiFlow) {
      session.v2 = session.v2 || {};
      session.v2[symbol] = { ...(session.v2[symbol] || {}), oiFlow: idea.enrichment.oiFlow };
      log(`[v2] ${symbol} oiFlow=${idea.enrichment.oiFlow.direction} score=${idea.enrichment.oiFlow.score}`);
      // P4A: persist per-scan oiFlow snapshot so the OI-flip watcher can
      // detect a direction reversal on open trades without re-building the
      // chain (which is expensive) each 30s watcher tick.
      if (saveOiFlowSnap) {
        try {
          saveOiFlowSnap({
            symbol,
            ts: session.istTime,
            score: idea.enrichment.oiFlow.score,
            direction: idea.enrichment.oiFlow.direction,
            atm: idea.enrichment.oiFlow.atm,
            spot: idea.enrichment.oiFlow.spot,
            considered_strikes: idea.enrichment.oiFlow.factors?.considered_strikes,
            reasons: idea.enrichment.oiFlow.reasons,
          });
        } catch (e) { log(`[v2] oiFlow persist ${symbol} failed: ${e.message}`); }
      }
    }
    if (recordMpDrift && idea.enrichment?.maxPain?.strike && idea.spot) {
      try {
        const mp = recordMpDrift(symbol, idea.enrichment.maxPain.strike, idea.spot, session.istTime);
        // P3.V1.2: attach short-term MP drift velocity so the magnet scorer can
        // reinforce or dampen the raw magnet pull with recent OI-migration.
        if (recentMpVelocity) {
          try {
            const vel = recentMpVelocity(symbol, 30);
            mp.velocity_pts_per_min = vel.velocity_pts_per_min;
            mp.velocity_direction = vel.direction;
            mp.velocity_samples = vel.samples;
          } catch { /* first scan of session — no history */ }
        }
        session.v2 = session.v2 || {};
        session.v2[symbol] = { ...(session.v2[symbol] || {}), maxPainDrift: mp };
        log(`[v2] ${symbol} MP=${mp.max_pain} spot=${mp.spot?.toFixed?.(2)} vel=${mp.velocity_pts_per_min ?? 'n/a'}pts/min`);
      } catch (e) { log(`[v2] mpDrift ${symbol} failed: ${e.message}`); }
    }
  }

  // ── V2 Phase 2: chain-independent observers + watchlist/trigger engine ──
  // Runs per symbol: tape/basis/breadth (leading signals) → FVG/OB detection
  // → watchlist scorer → structural trigger → V2 idea emit (if aligned).
  // V1 emit above still runs; both engines' ideas are tagged with
  // engine_version so downstream can compare.
  const engineV2 = rules.engineV2 || {};
  const wlThresholdBase = engineV2.watchlist?.scoreThreshold ?? 0.35;
  const wlTtl = engineV2.watchlist?.ttlMinutes ?? 30;
  const wlWeights = engineV2.watchlist?.factorWeights || null;
  const trigTypes = engineV2.trigger?.types || {};
  const riskCfg = engineV2.entry?.risk || {};

  // P3.V2.4: overrides come from the sessionWindow resolved earlier at the
  // top of main() so V1 and V2 see the same window this tick.
  const wlThreshold = sessionWindow?.scoreThresholdOverride ?? wlThresholdBase;

  // Expire any stale watchlist signals up front
  if (expireStaleWatchlist) try { expireStaleWatchlist('ttl'); } catch {}

  // Perf fix 3 (2026-07-30): parallelize the chain-observer step across all
  // three symbols. Previously each symbol serialized through the V2 loop,
  // adding ~2s × 3 = 6s to the tick and blocking the UI's shared Angel
  // rate limit for the whole window. Now all three chains build
  // concurrently (Angel's per-path gate still throttles internally) → ~2s
  // total instead of ~6s. Scanner tick drops from ~17s to ~11-12s.
  const chainsBySymbol = new Map();
  if (buildChain) {
    const t0 = Date.now();
    await Promise.all(rules.watchlist.map(async (symbol) => {
      const underlying = symbol.replace(/^(NSE|BSE):/, '');
      try {
        const chain = await buildChain({ underlying, strikeWindow: 12 });
        if (chain) chainsBySymbol.set(symbol, chain);
      } catch (e) { log(`[v2] chain-observer ${symbol} failed: ${e.message}`); }
    }));
    log(`[v2] chain-observer built ${chainsBySymbol.size}/${rules.watchlist.length} in ${Date.now() - t0}ms (parallel)`);
  }

  for (const symbol of rules.watchlist) {
    const underlying = symbol.replace(/^(NSE|BSE):/, '');
    session.v2 = session.v2 || {};
    session.v2[symbol] = session.v2[symbol] || {};

    // Consume the pre-built chain (perf fix 3). oiFlow scoring + MP capture
    // are cheap (pure JS + one DB write); done in the sync per-symbol phase
    // so ordering with the other observers is unchanged.
    const chain = chainsBySymbol.get(symbol);
    if (chain && scoreOiFlow) {
      const oi = scoreOiFlow(chain);
      if (oi) {
        session.v2[symbol].oiFlow = oi;
        if (saveOiFlowSnap) {
          try {
            saveOiFlowSnap({
              symbol, ts: session.istTime,
              score: oi.score, direction: oi.direction,
              atm: oi.atm, spot: oi.spot,
              considered_strikes: oi.factors?.considered_strikes,
              reasons: oi.reasons,
            });
          } catch (e) { log(`[v2] oiFlow persist ${symbol} failed: ${e.message}`); }
        }
        log(`[v2] ${symbol} oiFlow=${oi.direction} score=${oi.score}`);
      }
      if (recordMpDrift && chain.analytics?.maxPain?.strike && chain.spot) {
        try {
          const mp = recordMpDrift(symbol, chain.analytics.maxPain.strike, chain.spot, session.istTime);
          if (recentMpVelocity) {
            try {
              const vel = recentMpVelocity(symbol, 30);
              mp.velocity_pts_per_min = vel.velocity_pts_per_min;
              mp.velocity_direction = vel.direction;
              mp.velocity_samples = vel.samples;
            } catch { /* first sample of session */ }
          }
          session.v2[symbol].maxPainDrift = mp;
          log(`[v2] ${symbol} MP=${mp.max_pain} spot=${mp.spot?.toFixed?.(2)} vel=${mp.velocity_pts_per_min ?? 'n/a'}pts/min`);
        } catch (e) { log(`[v2] mpDrift ${symbol} failed: ${e.message}`); }
      }
    }

    // Leading signals
    if (scoreTape) {
      try {
        const t = await scoreTape(underlying);
        if (t) { session.v2[symbol].tape = t; log(`[v2] ${symbol} tape ratio=${t.ratio} ${t.direction}`); }
      } catch (e) { log(`[v2] tape ${symbol} failed: ${e.message}`); }
    }
    if (scoreBasis) {
      try {
        const b = await scoreBasis(underlying);
        if (b) { session.v2[symbol].basis = b; log(`[v2] ${symbol} basis=${b.basis_pts} state=${b.state}`); }
      } catch (e) { log(`[v2] basis ${symbol} failed: ${e.message}`); }
    }
    if (computeBreadth) {
      try {
        const br = await computeBreadth(underlying);
        if (br) {
          session.v2[symbol].breadth = br;
          log(`[v2] ${symbol} breadth A/D=${br.advance}/${br.decline} hw=${br.heavyweight_score}/${br.heavyweight_max}`);
          if (saveBreadthSnap) saveBreadthSnap({ symbol, ts: session.istTime, ...br });
        }
      } catch (e) { log(`[v2] breadth ${symbol} failed: ${e.message}`); }
    }

    // Structural detectors (populate FVG/OB tables)
    if (scanFvg || scanOrderBlocks) {
      const fvgSummary = {}, obSummary = {};
      for (const tf of ['5m', '15m', '1H']) {
        const bars = barsCache.get(`${symbol}:${tf}`);
        if (!bars?.length) continue;
        try {
          if (scanFvg) {
            const { created, lifecycle } = scanFvg(symbol, tf, bars);
            fvgSummary[tf] = { created: created.length, ...lifecycle };
          }
          if (scanOrderBlocks) {
            const { created, lifecycle } = scanOrderBlocks(symbol, tf, bars);
            obSummary[tf] = { created: created.length, ...lifecycle };
          }
        } catch (e) { log(`[v2] fvg/ob ${symbol} ${tf} failed: ${e.message}`); }
      }
      session.v2[symbol].fvg = fvgSummary;
      session.v2[symbol].orderBlocks = obSummary;
      const fvgTotal = Object.values(fvgSummary).reduce((s, v) => s + (v?.created || 0), 0);
      const obTotal = Object.values(obSummary).reduce((s, v) => s + (v?.created || 0), 0);
      if (fvgTotal || obTotal) log(`[v2] ${symbol} FVG new=${fvgTotal} OB new=${obTotal}`);
    }

    // ── Watchlist scorer (stage 1) ──
    if (scoreWatchlist && engineV2.mode !== 'off') {
      const ctx = {
        ...(session.v2[symbol]),
        vix,
      };
      let wl = null;
      try { wl = scoreWatchlist(ctx, wlWeights); }
      catch (e) { log(`[v2] watchlist ${symbol} scoring failed: ${e.message}`); }
      if (wl) {
        session.v2[symbol].watchlist = wl;
        const abs = Math.abs(wl.score);
        log(`[v2] ${symbol} watchlist ${wl.direction} score=${wl.score} (thr ${wlThreshold})`);

        // P3.V1.3: PIN-ZONE STRUCTURAL GATE.
        // If spot is within ±0.15% of Max Pain, long options are structurally
        // disadvantaged regardless of directional pressure — theta cliff + no
        // magnet edge. Skip the entire pipeline (no watchlist signal saved, no
        // trigger eval, no enrichment). This is a *hard incompatibility*, not
        // a demote — options-buying and pin-zone don't mix.
        // P3.V2.1: FACTOR COHERENCE QUORUM.
        // Applied only when the score already crossed the threshold — otherwise
        // there was no emit to gate anyway. Rules:
        //   - countRatioMin: below this fraction of factors agreeing, suppress
        //   - strongDissenterVeto: any single dissenter with |value| >= this,
        //     suppress regardless of ratio (one strong opposing voice = red flag)
        //   - minVoters: below this many nonzero factors, coherence is too noisy
        //     to gate on and we defer to the score threshold
        const cohCfg = engineV2.watchlist?.coherence || {};
        const cohEnabled = cohCfg.enabled !== false;
        const ratioMin = cohCfg.countRatioMin ?? 0.6;
        const dissenterVeto = cohCfg.strongDissenterVeto ?? 0.5;
        const minVoters = cohCfg.minVoters ?? 3;
        let incoherence = null;
        if (cohEnabled && abs >= wlThreshold && wl.coherence?.applicable
            && wl.coherence.voters_total >= minVoters) {
          if (wl.coherence.count_ratio < ratioMin) {
            incoherence = {
              reason: 'factor_incoherence:ratio',
              detail: {
                count_ratio: wl.coherence.count_ratio,
                min: ratioMin,
                agreeing: wl.coherence.agreeing,
                dissenters: wl.coherence.dissenters,
                score: wl.score,
                direction: wl.direction,
              },
            };
          } else if (wl.coherence.strongest_dissenter
                     && Math.abs(wl.coherence.strongest_dissenter.value) >= dissenterVeto) {
            incoherence = {
              reason: 'factor_incoherence:strong_dissenter',
              detail: {
                dissenter: wl.coherence.strongest_dissenter,
                veto: dissenterVeto,
                count_ratio: wl.coherence.count_ratio,
                score: wl.score,
                direction: wl.direction,
              },
            };
          }
        }

        // P3.V2.4: session-suppress branch. Outermost gate because it
        // represents a structural "no-trade window" — nothing about the
        // pressure/trigger picture matters when the microstructure regime
        // itself is hostile (opening auction chaos, gamma pin cliff).
        if (sessionSuppress) {
          if (recordSuppression && abs >= wlThreshold) {
            try {
              recordSuppression({
                symbol, engine: 'v2', reason: sessionWindow.reason || `session:${sessionWindow.name}`,
                spot: ctx.maxPainDrift?.spot ?? null,
                max_pain: ctx.maxPainDrift?.max_pain ?? null,
                detail: { window: sessionWindow.name, score: wl.score, direction: wl.direction, threshold: wlThreshold },
              });
            } catch {}
          }
          if (abs >= wlThreshold) {
            log(`[v2] ${symbol} EMIT SUPPRESSED: ${sessionWindow.reason || sessionWindow.name} (score=${wl.score})`);
          }
        } else if (wl.pin_zone) {
          if (recordSuppression) {
            try {
              recordSuppression({
                symbol, engine: 'v2', reason: 'pin_zone',
                spot: ctx.maxPainDrift?.spot ?? null,
                max_pain: ctx.maxPainDrift?.max_pain ?? null,
                detail: { distance_pct: wl.mp_distance_pct, score: wl.score, direction: wl.direction },
              });
            } catch {}
          }
          log(`[v2] ${symbol} EMIT SUPPRESSED: pin_zone dist=${(wl.mp_distance_pct * 100).toFixed(3)}%`);
        } else if (incoherence) {
          if (recordSuppression) {
            try {
              recordSuppression({
                symbol, engine: 'v2', reason: incoherence.reason,
                spot: ctx.maxPainDrift?.spot ?? null,
                max_pain: ctx.maxPainDrift?.max_pain ?? null,
                detail: incoherence.detail,
              });
            } catch {}
          }
          const d = incoherence.detail;
          const line = incoherence.reason === 'factor_incoherence:strong_dissenter'
            ? `strong_dissenter ${d.dissenter.key}=${d.dissenter.value} (veto ${dissenterVeto})`
            : `ratio=${d.count_ratio} (< ${d.min}) dissenters=${d.dissenters.map(x=>x.key).join(',')}`;
          log(`[v2] ${symbol} EMIT SUPPRESSED: ${incoherence.reason} ${line}`);
        } else if (abs >= wlThreshold && saveWatchlistSignal) {
          try {
            const bars5 = barsCache.get(`${symbol}:5m`);
            const spot = bars5?.at(-1)?.close ?? null;
            const atrPts = atr14(bars5);
            const sigId = saveWatchlistSignal({
              symbol, direction: wl.direction, score: wl.score,
              factors: wl.factors, spot_at_emit: spot, ttl_min: wlTtl,
            });
            session.v2[symbol].watchlist.signal_id = sigId;
            log(`[v2] ${symbol} watchlist SAVED id=${sigId}`);

            // ── Structural trigger (stage 2) ──
            if (evaluateTriggers && buildIdeaV2 && bars5) {
              // P3.V2.4: session window may disable specific triggers this
              // period (e.g. reclaims off during afternoon pin drift). Merge
              // the base enabled map with the session's denylist.
              const enabledMap = Object.fromEntries(
                Object.entries(trigTypes).map(([k, v]) => [
                  k,
                  v.enabled !== false && !sessionDisabledTriggers.has(k),
                ])
              );
              const trig = evaluateTriggers({
                symbol, direction: wl.direction, bars5m: bars5, spot,
                enabled: enabledMap,
              });
              if (trig) {
                log(`[v2] ${symbol} trigger MATCH ${trig.type} @ ${trig.anchor_price}`);

                // P3.V1.1: PRICE-MOVE DEDUPE GATE.
                // The trade_type this signal will produce is derivable from the
                // direction (bullish → CE_buy, bearish → PE_buy). Look up the last
                // emit for (symbol, trade_type); if spot has not moved at least
                // 0.5×ATR14 from that emit's spot, re-emit is noise, not a fresh
                // setup. This replaces clock-based cooldown with a state-transition
                // model that a real trader uses ("I've already got this level; I
                // don't re-enter until price migrates to a NEW level or the level
                // itself invalidates").
                const candidateTradeType = wl.direction === 'bullish' ? 'CE_buy' : 'PE_buy';
                let dedupeSkip = null;
                if (getEmitState) {
                  const st = getEmitState(symbol, candidateTradeType);
                  if (st && st.last_emit_spot != null && spot != null) {
                    // Threshold: 0.5 × ATR of prior emit (fallback: 0.3% of spot
                    // if ATR unknown — protects against zero-ATR degeneracy).
                    const priorAtr = st.last_emit_atr14;
                    const gate = priorAtr != null && priorAtr > 0
                      ? 0.5 * priorAtr
                      : 0.003 * spot;
                    const moved = Math.abs(spot - st.last_emit_spot);
                    if (moved < gate) {
                      dedupeSkip = {
                        reason: 'atr_move_insufficient',
                        detail: {
                          last_emit_spot: st.last_emit_spot,
                          current_spot: spot,
                          moved_pts: +moved.toFixed(2),
                          gate_pts: +gate.toFixed(2),
                          prior_atr14: priorAtr,
                          prior_idea_id: st.last_idea_id,
                          last_emit_at: st.last_emit_at,
                        },
                      };
                    }
                  }
                }

                if (dedupeSkip) {
                  if (recordSuppression) {
                    try {
                      recordSuppression({
                        symbol, trade_type: candidateTradeType, engine: 'v2',
                        reason: dedupeSkip.reason, spot,
                        max_pain: ctx.maxPainDrift?.max_pain ?? null,
                        detail: dedupeSkip.detail,
                      });
                    } catch {}
                  }
                  log(`[v2] ${symbol} ${candidateTradeType} EMIT SUPPRESSED: ${dedupeSkip.reason} moved=${dedupeSkip.detail.moved_pts} gate=${dedupeSkip.detail.gate_pts}`);
                } else {
                  let v2Idea = buildIdeaV2({
                    symbol, direction: wl.direction, spot,
                    watchlistSignal: { id: sigId, ...wl },
                    trigger: trig, bars5m: bars5, riskCfg,
                    atr14: atrPts,
                  });
                  if (v2Idea && enrichIdea) {
                    try {
                      const enriched = await enrichIdea(v2Idea);
                      // Preserve V2 metadata that enrichIdea's spread might not carry
                      enriched.engine_version = 'v2';
                      enriched.entry_context = v2Idea.entry_context;
                      enriched.watchlist_signal_id = sigId;
                      // BUILDUP GATE for V2 emits — same interpretation matrix
                      // as V1 (SHORT_COVER / LONG_UNWIND = skip; BUILDUP or
                      // neutral = pass). Fired here so the emit_state stamp
                      // below doesn't also happen for suppressed emits.
                      const buildup = buildupCheck(enriched, rules, { recentOiFlow });
                      if (buildup.skip) {
                        if (recordSuppression) {
                          try {
                            recordSuppression({
                              symbol, trade_type: enriched.trade_type, engine: 'v2',
                              reason: `buildup:${buildup.interpretation}`, spot,
                              max_pain: enriched.enrichment?.maxPain?.strike ?? null,
                              detail: buildup,
                            });
                          } catch {}
                        }
                        log(`[v2] ${symbol} ${enriched.trade_type} EMIT SUPPRESSED: buildup ${buildup.interpretation} (OI ${buildup.direction})`);
                        continue;
                      }
                      enriched.entry_context = { ...(enriched.entry_context || {}), buildup };
                      if (saveIdea) {
                        try {
                          const ideaId = saveIdea(enriched, session.istTime);
                          if (markWatchlistConsumed) markWatchlistConsumed(sigId, ideaId);
                          // P3.V1.1: stamp the emit-state ledger AFTER a successful
                          // save so the next scan's dedupe gate has a reference.
                          if (recordEmitState) {
                            try {
                              recordEmitState({
                                symbol, trade_type: enriched.trade_type,
                                spot, atr14: atrPts,
                                watchlist_id: sigId, idea_id: ideaId,
                              });
                            } catch (e) { log(`[v2] emit-state stamp failed: ${e.message}`); }
                          }
                          session.v2Ideas = session.v2Ideas || [];
                          session.v2Ideas.push(enriched);
                          log(`[v2] EMITTED ${symbol} ${enriched.trade_type} via ${trig.type} (idea=${ideaId})`);
                        } catch (e) { log(`[v2] save failed: ${e.message}`); }
                      }
                    } catch (e) { log(`[v2] enrich failed: ${e.message}`); }
                  }
                }
              }
            }
          } catch (e) { log(`[v2] watchlist persist ${symbol} failed: ${e.message}`); }
        }
      }
    }

    await sleep(200); // gentle pacing between symbols
  }

  session.finishedAt = new Date().toISOString();
  const sessionPath = join(sessionsDir, `${stamp}.json`);
  writeFileSync(sessionPath, JSON.stringify(session, null, 2));
  log(`[scan] session → ${sessionPath}`);

  if (session.ideas.length) {
    const ideasPath = join(ideasDir, `${stamp}.json`);
    writeFileSync(ideasPath, JSON.stringify({ time: session.finishedAt, ideas: session.ideas }, null, 2));
    log(`[scan] ideas (${session.ideas.length}) → ${ideasPath}`);
  } else {
    log('[scan] no trade ideas this cycle');
  }
  if (session.suppressedIdeas.length) {
    log(`[scan] suppressed ${session.suppressedIdeas.length} (dedupe)`);
  }
  cleanup(sessionsDir, rules.intraday_scan.keepLastDays || 3);
  cleanup(ideasDir, rules.intraday_scan.keepLastDays || 3);
  if (saveScan) { try { saveScan({ startedAt: session.startedAt, finishedAt: session.finishedAt, ideaCount: session.ideas.length, errorCount: session.errors.length, sessionPath }); } catch (e) { log(`[db] saveScan failed: ${e.message}`); } }

  console.log(JSON.stringify({ session: sessionPath, ideas: session.ideas.length, suppressed: session.suppressedIdeas.length, errors: session.errors.length }));
}

main().then(() => process.exit(0)).catch((e) => { log(`[scan] FATAL: ${e?.stack || e}`); process.exit(1); });
