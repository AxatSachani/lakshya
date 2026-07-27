// Angel One instruments cache.
// The full scrip master is a daily JSON dump at:
//   https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json
// ~5MB, ~120k rows. Download once per trading day; index by (exchange, tradingsymbol).

import axios from 'axios';
import { readFileSync, writeFileSync, statSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = join(__dirname, '..', '..', 'data', 'angel-one-cache');
const CACHE_PATH = join(CACHE_DIR, 'instruments.json');
const URL = 'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';

function ageHours(p) {
  try { return (Date.now() - statSync(p).mtimeMs) / 3600000; } catch { return Infinity; }
}

export async function ensureInstruments({ force = false, maxAgeHours = 18 } = {}) {
  mkdirSync(CACHE_DIR, { recursive: true });
  if (!force && existsSync(CACHE_PATH) && ageHours(CACHE_PATH) < maxAgeHours) {
    return CACHE_PATH;
  }
  process.stderr.write('[instruments] downloading scrip master…\n');
  const resp = await axios.get(URL, { timeout: 60000, responseType: 'text' });
  const data = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data);
  writeFileSync(CACHE_PATH, data);
  const parsed = JSON.parse(data);
  process.stderr.write(`[instruments] saved ${parsed.length} rows → ${CACHE_PATH}\n`);
  return CACHE_PATH;
}

let _cache = null;
let _byKey = null;
let _byTokenExch = null;

export async function loadInstruments() {
  if (_cache) return _cache;
  const path = await ensureInstruments();
  _cache = JSON.parse(readFileSync(path, 'utf8'));
  return _cache;
}

export async function indexByKey() {
  if (_byKey) return _byKey;
  const list = await loadInstruments();
  _byKey = new Map();
  for (const r of list) {
    const k = `${r.exch_seg}:${r.symbol}`;
    _byKey.set(k, r);
  }
  return _byKey;
}

export async function indexByToken() {
  if (_byTokenExch) return _byTokenExch;
  const list = await loadInstruments();
  _byTokenExch = new Map();
  for (const r of list) _byTokenExch.set(`${r.exch_seg}:${r.token}`, r);
  return _byTokenExch;
}

// Lookup helpers
export async function findIndex(name) {
  // name: NIFTY, BANKNIFTY, SENSEX, INDIAVIX
  const list = await loadInstruments();
  const upper = name.toUpperCase();
  // Cash indices are in NSE/BSE with instrumenttype empty/AMXIDX or name matches symbol.
  // INDIAVIX is stored as symbol="India VIX" with name="INDIA VIX" — match either field.
  const normalize = (s) => (s || '').toUpperCase().replace(/\s+/g, '');
  const matches = list.filter((r) => {
    if (r.exch_seg !== 'NSE' && r.exch_seg !== 'BSE') return false;
    if (r.instrumenttype && r.instrumenttype !== 'AMXIDX') return false;
    return normalize(r.symbol) === upper || normalize(r.name) === upper;
  });
  return matches[0] || null;
}

// Get all option scrips for an underlying + expiry.
// underlying: 'NIFTY' | 'BANKNIFTY' | 'SENSEX'
// expiry: 'DDMMMYY' (e.g., '29MAY26') as it appears in symbol, OR Date — we'll normalize.
export async function findOptionsFor(underlying, expiryStr) {
  const list = await loadInstruments();
  const exchSeg = underlying === 'SENSEX' ? 'BFO' : 'NFO';
  const upper = underlying.toUpperCase();
  // Symbols look like NIFTY29MAY2624500CE / NIFTY29MAY2624500PE
  const out = list.filter((r) => {
    if (r.exch_seg !== exchSeg) return false;
    if (r.instrumenttype !== 'OPTIDX') return false;
    if (!r.symbol.startsWith(upper)) return false;
    if (expiryStr && !r.expiry?.toUpperCase().includes(expiryStr.toUpperCase())) return false;
    return true;
  });
  // Decorate with strike + type for convenience
  return out.map((r) => ({
    ...r,
    strikePrice: Number(r.strike) / 100, // angel stores ×100
    optionType: r.symbol.endsWith('CE') ? 'CE' : r.symbol.endsWith('PE') ? 'PE' : null,
  }));
}

// Get nearest weekly expiry for underlying.
// Returns the expiry date string in DDMMMYY format as Angel One uses in symbols.
export async function nearestExpiry(underlying) {
  const list = await findOptionsFor(underlying);
  if (!list.length) return null;
  const today = new Date();
  const expiries = new Set(list.map((r) => r.expiry).filter(Boolean));
  const future = [...expiries]
    .map((e) => ({ raw: e, d: parseExpiry(e) }))
    .filter((x) => x.d && x.d >= today)
    .sort((a, b) => a.d - b.d);
  return future[0]?.raw || null;
}

// Find nearest-expiry FUTIDX contract for an underlying — used so chart can show real volume
export async function findNearestFuture(underlying) {
  const list = await loadInstruments();
  const upper = underlying.toUpperCase();
  const today = new Date();
  const matches = list
    .filter((r) => r.instrumenttype === 'FUTIDX' && (r.name || '').toUpperCase() === upper)
    .map((r) => ({ row: r, exp: parseExpiry(r.expiry) }))
    .filter((x) => x.exp && x.exp >= new Date(today.getFullYear(), today.getMonth(), today.getDate()))
    .sort((a, b) => a.exp - b.exp);
  return matches[0]?.row || null;
}

function parseExpiry(s) {
  // Angel expiry is like "29MAY2026" or "29-MAY-2026"
  if (!s) return null;
  const cleaned = s.replace(/-/g, '');
  const m = cleaned.match(/^(\d{1,2})([A-Z]{3})(\d{4})$/i);
  if (!m) return null;
  const months = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
  const d = new Date(Number(m[3]), months[m[2].toUpperCase()], Number(m[1]));
  return isNaN(d.getTime()) ? null : d;
}
