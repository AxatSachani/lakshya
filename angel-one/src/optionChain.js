// Combined option chain for an underlying:
//   instrument list + live quote (LTP/OI/Vol) + Greeks (Delta/Theta/Vega/Gamma/IV)
// + computed analytics: ATM, Max Pain, PCR, IV regime hint.

import { findOptionsFor, nearestExpiry, findIndex } from './instruments.js';
import { getQuote, getOptionGreeks, getLtp } from './client.js';
import { greeksFromQuote, ttmYears } from './blackScholes.js';
import { getOpeningOiMap, saveOpeningOiIfAbsent } from '../../ui/src/db.js';

// IST trade-date accessor — snapshots key on the *IST* date, not machine local.
function istTradeDate() {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function chunk(arr, size) { const out = []; for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size)); return out; }

// M4 (audit fix): per-process dedupe for the "greeks fetch failed" log line.
// SENSEX's optionGreek is NSE-only so it fails EVERY chain build with the
// same AB9019 message, drowning ui.err.log. We log the first occurrence per
// (underlying + error signature) and thereafter just increment a counter
// that's summarized periodically.
const _greeksErrCounts = new Map(); // key = `${underlying}:${errSig}`
const _greeksErrFirstLoggedAt = new Map();
const _GREEKS_ERR_SUMMARY_INTERVAL_MS = 15 * 60 * 1000; // 15 min
function logGreeksFailure(underlying, err) {
  const sig = (err.message || '').split('\n')[0].slice(0, 120);
  const key = `${underlying}:${sig}`;
  const n = (_greeksErrCounts.get(key) || 0) + 1;
  _greeksErrCounts.set(key, n);
  const lastAt = _greeksErrFirstLoggedAt.get(key);
  const now = Date.now();
  if (!lastAt) {
    process.stderr.write(`[chain] greeks fetch failed for ${underlying} (continuing without): ${sig}\n`);
    _greeksErrFirstLoggedAt.set(key, now);
  } else if (now - lastAt >= _GREEKS_ERR_SUMMARY_INTERVAL_MS) {
    process.stderr.write(`[chain] greeks fetch failed for ${underlying} — ${n} occurrences in last ${Math.round((now - lastAt) / 60000)}m: ${sig}\n`);
    _greeksErrFirstLoggedAt.set(key, now);
    _greeksErrCounts.set(key, 0);
  }
}

// Build full option chain for one underlying + expiry.
// Returns: { underlying, expiry, spot, atm, rows: [{strike, CE, PE}], analytics: {maxPain, pcr, ivRegime} }
export async function buildChain({ underlying, expiry, strikeWindow = 20 }) {
  const exp = expiry || (await nearestExpiry(underlying));
  if (!exp) throw new Error(`No expiry found for ${underlying}`);
  const exchSeg = underlying === 'SENSEX' ? 'BFO' : 'NFO';

  // 1) Get spot
  const idx = await findIndex(underlying);
  const ltpData = await getLtp({ exchange: idx.exch_seg, tradingsymbol: idx.symbol, symboltoken: idx.token });
  const spot = Number(ltpData?.ltp || 0);
  if (!spot || !Number.isFinite(spot) || spot <= 0) {
    // Without spot we cannot compute ATM, the strike window, or sensible greeks.
    // Surface a clean error instead of returning a 21000-bucket placeholder chain.
    throw new Error(`Spot LTP for ${underlying} is invalid (got ${JSON.stringify(ltpData)})`);
  }

  // 2) All option scrips for that expiry
  const allOptions = await findOptionsFor(underlying, exp);
  if (!allOptions.length) throw new Error(`No options found for ${underlying} ${exp}`);

  // 3) Limit to strikes within ±strikeWindow of spot (huge speedup)
  const strikes = [...new Set(allOptions.map((o) => o.strikePrice))].sort((a, b) => a - b);
  const atmIdx = strikes.findIndex((s) => s >= spot);
  const windowStart = Math.max(0, atmIdx - strikeWindow);
  const windowEnd = Math.min(strikes.length, atmIdx + strikeWindow + 1);
  const windowStrikes = new Set(strikes.slice(windowStart, windowEnd));
  const options = allOptions.filter((o) => windowStrikes.has(o.strikePrice));

  // 4) Batch quote (FULL mode) — get OI/LTP per token
  const quoteByToken = {};
  for (const batch of chunk(options.map((o) => String(o.token)), 50)) {
    const q = await getQuote({ mode: 'FULL', exchangeTokens: { [exchSeg]: batch } });
    for (const item of q?.fetched || []) quoteByToken[String(item.symbolToken)] = item;
    await sleep(200);
  }

  // 5) Greeks (one call returns ALL strikes for the expiry)
  let greeks = [];
  try {
    greeks = await getOptionGreeks({ name: underlying, expirydate: exp }) || [];
  } catch (e) {
    // optionGreek can fail off-market or on non-NSE (SENSEX); continue without.
    // M4 audit fix: dedupe log to prevent log-flood.
    logGreeksFailure(underlying, e);
  }
  const greeksByKey = {};
  for (const g of greeks) {
    const k = `${Number(g.strikePrice)}-${g.optionType}`;
    greeksByKey[k] = g;
  }

  // 6) Merge into strike-rows
  // For underlyings where the broker greeks endpoint doesn't return data
  // (notably SENSEX — Angel One's optionGreek is NSE-only), fall back to
  // locally-computed Black-Scholes greeks back-solved from LTP.
  const T = ttmYears(exp);
  let bsFallbackCount = 0;
  const byStrike = new Map();
  for (const opt of options) {
    if (!byStrike.has(opt.strikePrice)) byStrike.set(opt.strikePrice, { strike: opt.strikePrice, CE: null, PE: null });
    const q = quoteByToken[String(opt.token)] || {};
    const g = greeksByKey[`${opt.strikePrice}-${opt.optionType}`] || {};
    let delta = numOrNull(g.delta);
    let theta = numOrNull(g.theta);
    let vega = numOrNull(g.vega);
    let gamma = numOrNull(g.gamma);
    let iv = numOrNull(g.impliedVolatility);
    if (delta == null && q.ltp && spot && T > 0) {
      const bs = greeksFromQuote({
        type: opt.optionType, ltp: q.ltp, spot, strike: opt.strikePrice, ttmYears: T,
      });
      if (bs) {
        delta = bs.delta; theta = bs.theta; vega = bs.vega; gamma = bs.gamma; iv = bs.iv;
        bsFallbackCount++;
      }
    }
    byStrike.get(opt.strikePrice)[opt.optionType] = {
      symbol: opt.symbol,
      token: opt.token,
      ltp: q.ltp,
      open: q.open,
      high: q.high,
      low: q.low,
      close: q.close,
      oi: q.opnInterest,
      // oiChange is computed below from the opening-OI snapshot — Angel
      // doesn't include netChangeOpnInterest in getQuote FULL responses.
      oiChange: null,
      volume: q.tradeVolume,
      delta, theta, vega, gamma, iv,
    };
  }

  // 2026-07-30: Compute today's OI change from the opening-OI snapshot.
  // Missing-key rows are captured here (opening for the day) so tomorrow's
  // first build has a reference. Result: every leg has a real signed
  // integer oiChange = currentOI − openingOI.
  const tradeDate = istTradeDate();
  const openingMap = getOpeningOiMap(underlying, tradeDate, exp);
  const legsForSnapshot = [];
  for (const row of byStrike.values()) {
    for (const side of ['CE', 'PE']) {
      const leg = row[side];
      if (!leg || leg.oi == null) continue;
      const key = `${row.strike}-${side}`;
      const opening = openingMap.get(key);
      if (opening == null) {
        // First seen this day — record as opening.
        legsForSnapshot.push({ strike: row.strike, optionType: side, oi: leg.oi });
        leg.oiChange = 0;
      } else {
        leg.oiChange = leg.oi - opening;
      }
    }
  }
  if (legsForSnapshot.length) {
    try { saveOpeningOiIfAbsent(underlying, tradeDate, exp, legsForSnapshot); }
    catch (e) { process.stderr.write(`[chain] oi_snapshot save failed for ${underlying}: ${e.message}\n`); }
  }
  if (bsFallbackCount > 0) {
    // M4 audit fix: log only once per underlying per 15 min — SENSEX always
    // trips this and would otherwise print on every scan.
    const key = `bsFallback:${underlying}`;
    const lastAt = _greeksErrFirstLoggedAt.get(key);
    const now = Date.now();
    if (!lastAt || now - lastAt >= _GREEKS_ERR_SUMMARY_INTERVAL_MS) {
      process.stderr.write(`[chain] ${underlying}: filled ${bsFallbackCount} legs with local BS greeks (broker greeks missing)\n`);
      _greeksErrFirstLoggedAt.set(key, now);
    }
  }
  const rows = [...byStrike.values()].sort((a, b) => a.strike - b.strike);

  // 7) Compute ATM + analytics
  const atm = findATM(rows, spot);
  const maxPain = computeMaxPain(rows);
  const pcr = computePCR(rows);
  const ivRegime = computeIVRegime(rows, atm);

  return {
    underlying,
    expiry: exp,
    spot,
    atm: atm.strike,
    rows,
    analytics: { maxPain, pcr, ivRegime, fetchedAt: new Date().toISOString() },
  };
}

function numOrNull(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }

export function findATM(rows, spot) {
  let best = rows[0]; let bestDiff = Infinity;
  for (const r of rows) {
    const d = Math.abs(r.strike - spot);
    if (d < bestDiff) { bestDiff = d; best = r; }
  }
  return best;
}

export function computeMaxPain(rows) {
  let minLoss = Infinity; let mpStrike = null;
  for (const candidate of rows.map((r) => r.strike)) {
    let loss = 0;
    for (const r of rows) {
      const ceOI = r.CE?.oi || 0;
      const peOI = r.PE?.oi || 0;
      if (candidate > r.strike) loss += (candidate - r.strike) * ceOI;
      if (candidate < r.strike) loss += (r.strike - candidate) * peOI;
    }
    if (loss < minLoss) { minLoss = loss; mpStrike = candidate; }
  }
  return { strike: mpStrike, lossUnits: minLoss };
}

export function computePCR(rows) {
  let ceOI = 0, peOI = 0;
  for (const r of rows) { ceOI += r.CE?.oi || 0; peOI += r.PE?.oi || 0; }
  return { ceOI, peOI, pcr: ceOI ? +(peOI / ceOI).toFixed(2) : null };
}

// Crude IV regime — compare ATM IV to recent baseline.
// Without historical IV, we just bucket by absolute level. Tune over time.
export function computeIVRegime(rows, atm) {
  const ce = atm?.CE, pe = atm?.PE;
  const atmIV = avg(ce?.iv, pe?.iv);
  if (atmIV == null) return { atmIV: null, label: 'unknown' };
  let label = 'normal';
  if (atmIV < 11) label = 'low';
  else if (atmIV < 16) label = 'normal';
  else if (atmIV < 22) label = 'elevated';
  else label = 'high';
  return { atmIV: +atmIV.toFixed(2), label };
}

function avg(...vals) {
  const xs = vals.filter((v) => v != null && Number.isFinite(v));
  if (!xs.length) return null;
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

// Pick best strike for a directional buy. Targets a delta range (typical 0.45–0.55 for ATM scalps).
export function pickStrikeForCE(chain, { minDelta = 0.40, maxDelta = 0.60 } = {}) {
  const candidates = chain.rows.filter((r) => r.CE?.delta != null && r.CE.delta >= minDelta && r.CE.delta <= maxDelta && r.CE.ltp > 0);
  if (candidates.length === 0) return chain.atm;
  candidates.sort((a, b) => Math.abs(a.CE.delta - 0.5) - Math.abs(b.CE.delta - 0.5));
  return candidates[0].strike;
}
export function pickStrikeForPE(chain, { minDelta = -0.60, maxDelta = -0.40 } = {}) {
  const candidates = chain.rows.filter((r) => r.PE?.delta != null && r.PE.delta >= minDelta && r.PE.delta <= maxDelta && r.PE.ltp > 0);
  if (candidates.length === 0) return chain.atm;
  candidates.sort((a, b) => Math.abs(a.PE.delta + 0.5) - Math.abs(b.PE.delta + 0.5));
  return candidates[0].strike;
}
