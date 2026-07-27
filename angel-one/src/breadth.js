// Market breadth aggregator.
//
// Advance / decline of index constituents leads the index tape by 5–15 min.
// A / D ratio + % above VWAP + heavyweight direction are three cheap
// derivatives that feed the V2 watchlist scorer.
//
// Constituent lists come from constituents.buildConstituents (which merges
// NSE archive CSV with bundled weights seed + Angel token resolution).
// Cached in-memory for 1 hour since constituents don't change intraday.

import { getQuote } from './client.js';
import { buildConstituents } from './constituents.js';

// Cache: underlying → { at, list }
const _constituentsCache = new Map();
const CACHE_TTL_MS = 60 * 60 * 1000; // 1h

// How many top-weighted constituents count as "heavyweights" (drives their
// weighted contribution to the score).
const HEAVYWEIGHT_TOP_N = 5;

function chunk(arr, size) { const out = []; for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size)); return out; }

async function getConstituents(underlying) {
  const cached = _constituentsCache.get(underlying);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.list;
  const res = await buildConstituents(underlying);
  const list = (res?.constituents || []).filter((c) => c.angel_token);
  _constituentsCache.set(underlying, { at: Date.now(), list });
  return list;
}

/**
 * Compute breadth snapshot for one index.
 * Returns {
 *   underlying, advance, decline, unchanged, pct_above_vwap,
 *   heavyweight_score, heavyweight_max, sampled
 * } or null on data unavailable.
 */
export async function computeBreadth(underlying) {
  const constituents = await getConstituents(underlying);
  if (!constituents.length) return null;

  const bySeg = new Map();
  for (const c of constituents) {
    const seg = c.angel_exch || 'NSE';
    const list = bySeg.get(seg) || [];
    list.push(c);
    bySeg.set(seg, list);
  }

  const quoteBySym = {};
  for (const [seg, list] of bySeg) {
    const tokens = list.map((x) => String(x.angel_token));
    for (const batch of chunk(tokens, 50)) {
      try {
        const q = await getQuote({ mode: 'FULL', exchangeTokens: { [seg]: batch } });
        for (const item of q?.fetched || []) {
          const c = list.find((x) => String(x.angel_token) === String(item.symbolToken));
          if (c) quoteBySym[c.symbol] = item;
        }
      } catch (e) {
        process.stderr.write(`[breadth] ${underlying} batch fetch failed: ${e.message}\n`);
      }
    }
  }

  const heavyweights = constituents.slice(0, HEAVYWEIGHT_TOP_N).map((c) => c.symbol);
  let advance = 0, decline = 0, unchanged = 0, aboveVwap = 0, sampled = 0;
  let hwScore = 0;
  for (const c of constituents) {
    const q = quoteBySym[c.symbol];
    if (!q || q.ltp == null || q.close == null) continue;
    sampled++;
    const chgPct = q.close > 0 ? ((q.ltp - q.close) / q.close) * 100 : 0;
    if (chgPct > 0.05) advance++;
    else if (chgPct < -0.05) decline++;
    else unchanged++;
    if (q.avgPrice > 0 && q.ltp > q.avgPrice) aboveVwap++;
    if (heavyweights.includes(c.symbol)) {
      if (chgPct > 0.05) hwScore += 1;
      else if (chgPct < -0.05) hwScore -= 1;
    }
  }

  if (!sampled) return null;
  return {
    underlying,
    advance,
    decline,
    unchanged,
    pct_above_vwap: +((aboveVwap / sampled) * 100).toFixed(1),
    heavyweight_score: hwScore,
    heavyweight_max: heavyweights.length,
    sampled,
    total: constituents.length,
  };
}
