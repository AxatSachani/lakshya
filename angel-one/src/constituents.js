// Index constituents: fetches the live symbol list from NSE archive CSVs,
// merges with the bundled weights seed, and resolves Angel One tokens.
//
// Why this shape:
//   - NSE archive CSVs (constituent SYMBOL list) are publicly fetchable, no auth needed.
//   - BSE has no equivalent open CSV — SENSEX list is bundled.
//   - Index WEIGHTS are not exposed by any reliable public API; we seed from
//     factsheets and refresh manually after rebalances (~quarterly).
//   - Angel One TOKENS for each stock are looked up against the locally-cached
//     scrip master (`instruments.js`).

import axios from 'axios';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadInstruments } from './instruments.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SEED_PATH = join(__dirname, '..', 'data', 'index_weights_seed.json');

const NSE_LIST_URLS = {
  NIFTY:     'https://nsearchives.nseindia.com/content/indices/ind_nifty50list.csv',
  BANKNIFTY: 'https://nsearchives.nseindia.com/content/indices/ind_niftybanklist.csv',
};

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
  'Accept': 'text/csv,*/*'
};

let _seedCache = null;
export function loadSeed() {
  if (_seedCache) return _seedCache;
  _seedCache = JSON.parse(readFileSync(SEED_PATH, 'utf8'));
  return _seedCache;
}

// Parse a CSV with a header row. Returns array of objects keyed by column name.
function parseCsv(text) {
  const rows = text.replace(/\r/g, '').split('\n').filter((l) => l.trim());
  if (!rows.length) return [];
  // Simple split — NSE CSVs don't quote commas inside fields for the columns we care about.
  // For safety against quoted commas, split with a small state machine.
  const split = (line) => {
    const out = []; let cur = ''; let inQ = false;
    for (const ch of line) {
      if (ch === '"') { inQ = !inQ; continue; }
      if (ch === ',' && !inQ) { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
    return out;
  };
  const header = split(rows[0]).map((h) => h.trim());
  return rows.slice(1).map((line) => {
    const cells = split(line);
    const obj = {};
    header.forEach((h, i) => { obj[h] = (cells[i] || '').trim(); });
    return obj;
  });
}

// Fetch current symbol list for an NSE index. Returns array of:
//   { symbol, company_name, industry, isin }
// Throws on network failure — caller handles fallback to bundled list.
export async function fetchNseList(underlying) {
  const url = NSE_LIST_URLS[underlying];
  if (!url) throw new Error(`no NSE list URL for ${underlying}`);
  const resp = await axios.get(url, { headers: HEADERS, timeout: 15000, responseType: 'text' });
  const rows = parseCsv(resp.data);
  return rows.map((r) => ({
    symbol: r['Symbol'],
    company_name: r['Company Name'],
    industry: r['Industry'],
    isin: r['ISIN Code'],
  })).filter((r) => r.symbol);
}

// Look up Angel One trading symbol token for a cash-equity stock.
// Angel scrip master stores equities with symbol like "RELIANCE-EQ" and exch_seg "NSE" / "BSE".
async function buildSymbolIndex() {
  const list = await loadInstruments();
  const idx = { NSE: new Map(), BSE: new Map() };
  for (const r of list) {
    if (r.instrumenttype && r.instrumenttype !== '' && r.instrumenttype !== 'AMXIDX') continue;
    if (r.exch_seg !== 'NSE' && r.exch_seg !== 'BSE') continue;
    // Angel symbols look like "RELIANCE-EQ", "INFY-EQ", "M&M-EQ".
    // Strip "-EQ" (or "-BE" for BE series stocks like Adani occasionally) for matching.
    const sym = String(r.symbol || '').toUpperCase().replace(/-(EQ|BE|BL|BZ)$/, '');
    if (!sym) continue;
    if (!idx[r.exch_seg].has(sym)) idx[r.exch_seg].set(sym, r);
  }
  return idx;
}

let _symIdxCache = null;
async function symIdx() {
  if (!_symIdxCache) _symIdxCache = await buildSymbolIndex();
  return _symIdxCache;
}

export async function resolveAngelToken(symbol, preferredExch = 'NSE') {
  const idx = await symIdx();
  const s = String(symbol).toUpperCase();
  const primary = idx[preferredExch]?.get(s);
  if (primary) return { token: String(primary.token), exch: preferredExch, symbol: primary.symbol };
  const fallback = preferredExch === 'NSE' ? idx.BSE?.get(s) : idx.NSE?.get(s);
  if (fallback) return { token: String(fallback.token), exch: preferredExch === 'NSE' ? 'BSE' : 'NSE', symbol: fallback.symbol };
  return null;
}

// Build the full merged constituent list for one underlying.
// Merges: live NSE CSV (if available) + bundled SENSEX list + bundled weights + Angel tokens.
// Returns array sorted by weight descending (nulls at end), with weight_rank.
export async function buildConstituents(underlying) {
  const seed = loadSeed();
  const seedFor = (seed.indices?.[underlying] || []);
  const seedBySym = new Map(seedFor.map((s) => [String(s.symbol).toUpperCase(), s]));

  let liveList = null;
  if (NSE_LIST_URLS[underlying]) {
    try {
      liveList = await fetchNseList(underlying);
    } catch (e) {
      process.stderr.write(`[constituents] NSE fetch failed for ${underlying}: ${e.message} — falling back to seed list\n`);
    }
  }

  // Decide canonical list of symbols:
  //   - NSE indices: prefer live NSE list, supplement metadata from seed if missing
  //   - SENSEX: seed list is authoritative
  const exch = underlying === 'SENSEX' ? 'BSE' : 'NSE';
  let bySym = new Map();
  if (liveList && liveList.length) {
    for (const r of liveList) {
      const key = String(r.symbol).toUpperCase();
      const s = seedBySym.get(key);
      bySym.set(key, {
        symbol: key,
        company_name: r.company_name || null,
        industry: r.industry || null,
        sector: s?.sector || null,
        isin: r.isin || null,
        weight_pct: s?.weight ?? null,
      });
    }
    // Carry over seed-only symbols (still listed in our seed but missing from live CSV)
    // only if they don't conflict — useful during a removal grace window.
    // We omit them by default since live NSE is authoritative.
  } else {
    // No live list — seed is authoritative for SENSEX or as fallback.
    for (const s of seedFor) {
      const key = String(s.symbol).toUpperCase();
      bySym.set(key, {
        symbol: key,
        company_name: null,
        industry: null,
        sector: s.sector || null,
        isin: null,
        weight_pct: s.weight ?? null,
      });
    }
  }

  // Resolve Angel tokens. Reset symbol index to pick up fresh scrip master rows.
  _symIdxCache = null;
  const out = [];
  for (const r of bySym.values()) {
    const tok = await resolveAngelToken(r.symbol, exch);
    out.push({
      ...r,
      angel_token: tok?.token || null,
      angel_exch: tok?.exch || null,
      angel_symbol: tok?.symbol || null,
    });
  }

  // Rank by weight descending; nulls at end.
  out.sort((a, b) => {
    if (a.weight_pct == null && b.weight_pct == null) return a.symbol.localeCompare(b.symbol);
    if (a.weight_pct == null) return 1;
    if (b.weight_pct == null) return -1;
    return b.weight_pct - a.weight_pct;
  });
  out.forEach((r, i) => { r.weight_rank = i + 1; });
  return { underlying, asOf: seed.as_of, fetchedAt: new Date().toISOString(), constituents: out };
}
