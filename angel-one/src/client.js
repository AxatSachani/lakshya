// Angel One SmartAPI REST client (read-only methods).
import axios from 'axios';
import { login, refresh, authHeaders, clearSession } from './auth.js';

const BASE = 'https://apiconnect.angelone.in';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Angel One error codes that indicate the session needs to be re-established.
// AG8001 (Invalid Token) survives `refresh()` only sometimes — safest to nuke
// the cached session and force a fresh login.
const HARD_AUTH_CODES = new Set(['AG8001']);
// These can be cured by exchanging the refresh token for a new JWT.
const SOFT_AUTH_CODES = new Set(['AG8003', 'AB1010', 'AG8002']);
// M2 audit fix: Angel returns HTTP 200 with success=false + AB1021 when the
// per-endpoint rate limit is exceeded (typically getCandleData when the
// scanner + dashboard fire concurrently). Treat these as retryable with
// exponential backoff and adaptively tighten the per-path gate afterwards
// so the next scan is spaced out further.
const RATE_LIMIT_CODES = new Set(['AB1021']);
const _pathBackoffMult = new Map(); // path → multiplier applied on top of PATH_MIN_INTERVAL_MS
// Perf fix 1 (2026-07-30): tuned down from 5min/8×/2× → 3min/3×/1.3× because
// the previous multiplier was causing 5-16s candle stalls in the UI whenever
// Angel throttled once. This still absorbs bursts (three consecutive AB1021s
// → 2.2× gate) but recovers to normal within 6 quiet minutes.
const RATE_LIMIT_MULT_DECAY_MS = 3 * 60 * 1000;
const RATE_LIMIT_MULT_BUMP = 1.3;
const RATE_LIMIT_MULT_CAP = 3;
const _pathBackoffLastAt = new Map();

// Per-endpoint rate-limit gates. Angel One throttles aggressively per endpoint
// (notably optionGreek ≈ 1 RPS); concurrent calls and quick-fire bursts get 403.
// Each path gets its own queue + minimum spacing.
const _gates = new Map(); // path → { last: ms, pending: Promise }
const PATH_MIN_INTERVAL_MS = {
  '/rest/secure/angelbroking/marketData/v1/optionGreek': 1200,
  '/rest/secure/angelbroking/marketData/v1/gainersLosers': 1200,
  // Candle endpoint started 403-ing once the dashboard added inline
  // sparklines for 3 indices + 11 sectors + VIX. Throttle to ~1.5 RPS.
  '/rest/secure/angelbroking/historical/v1/getCandleData': 700,
};
async function _gate(path) {
  const baseMs = PATH_MIN_INTERVAL_MS[path];
  if (!baseMs) return;
  // Adaptive multiplier from AB1021 feedback: after a rate-limit event we
  // double the gap and decay back to 1× after RATE_LIMIT_MULT_DECAY_MS quiet.
  let mult = _pathBackoffMult.get(path) || 1;
  const lastMultAt = _pathBackoffLastAt.get(path) || 0;
  if (mult > 1 && Date.now() - lastMultAt > RATE_LIMIT_MULT_DECAY_MS) {
    mult = Math.max(1, mult / 2);
    _pathBackoffMult.set(path, mult);
    _pathBackoffLastAt.set(path, Date.now());
  }
  const minMs = Math.round(baseMs * mult);
  const g = _gates.get(path) || { last: 0, pending: Promise.resolve() };
  const next = g.pending.then(async () => {
    const wait = g.last + minMs - Date.now();
    if (wait > 0) await sleep(wait);
    g.last = Date.now();
  });
  g.pending = next.catch(() => {}); // never let a rejection break the chain
  _gates.set(path, g);
  return next;
}
function _bumpRateLimitBackoff(path) {
  const cur = _pathBackoffMult.get(path) || 1;
  const next = Math.min(cur * RATE_LIMIT_MULT_BUMP, RATE_LIMIT_MULT_CAP);
  _pathBackoffMult.set(path, next);
  _pathBackoffLastAt.set(path, Date.now());
}

// Angel returns HTTP 200 with `{success:false, errorCode:"AG8001"}` for invalid
// tokens — axios won't throw on that, so we have to recognize it manually.
function _angelErrorCode(data) {
  if (!data || typeof data !== 'object') return null;
  // SmartAPI is inconsistent: errorcode|errorCode, success boolean, status boolean.
  const code = data.errorcode ?? data.errorCode ?? null;
  const success = data.success ?? data.status;
  if (code) return String(code);
  if (success === false) return 'UNKNOWN_FAIL';
  return null;
}

async function _post(path, body, { retryHardAuth = true, retrySoftAuth = true, retries403 = 3, retriesNet = 2 } = {}) {
  const session = await login();
  const url = `${BASE}${path}`;
  await _gate(path);
  let resp;
  try {
    resp = await axios.post(url, body, { headers: authHeaders(session), timeout: 20000 });
  } catch (e) {
    const status = e.response?.status;
    const data = e.response?.data;
    const code = _angelErrorCode(data);
    // Soft auth: refresh JWT and retry once.
    if (retrySoftAuth && (status === 401 || SOFT_AUTH_CODES.has(code))) {
      try { await refresh(session); }
      catch { await login({ force: true }); }
      return _post(path, body, { retryHardAuth, retrySoftAuth: false, retries403, retriesNet });
    }
    // Hard auth: nuke session, fresh login, retry once.
    if (retryHardAuth && HARD_AUTH_CODES.has(code)) {
      clearSession();
      await login({ force: true });
      return _post(path, body, { retryHardAuth: false, retrySoftAuth, retries403, retriesNet });
    }
    // 403 on marketData endpoints = rate limit. Exponential backoff and retry.
    if (status === 403 && retries403 > 0) {
      const attempt = 4 - retries403;
      await sleep(800 * Math.pow(2, attempt - 1));
      return _post(path, body, { retryHardAuth, retrySoftAuth, retries403: retries403 - 1, retriesNet });
    }
    // Transient network errors (ECONNRESET, ETIMEDOUT, socket hang up, 5xx, no status).
    const transient = !status || status >= 500 || ['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EAI_AGAIN'].includes(e.code);
    if (transient && retriesNet > 0) {
      const attempt = 3 - retriesNet;
      await sleep(500 * Math.pow(2, attempt));
      return _post(path, body, { retryHardAuth, retrySoftAuth, retries403, retriesNet: retriesNet - 1 });
    }
    throw new Error(`POST ${path} HTTP ${status || 'n/a'}: ${data?.message || e.message} (errorcode=${code || 'n/a'})`);
  }

  // HTTP 200 with logical failure — Angel's signature failure mode.
  const code = _angelErrorCode(resp.data);
  if (code) {
    if (retryHardAuth && HARD_AUTH_CODES.has(code)) {
      clearSession();
      await login({ force: true });
      return _post(path, body, { retryHardAuth: false, retrySoftAuth, retries403, retriesNet });
    }
    if (retrySoftAuth && SOFT_AUTH_CODES.has(code)) {
      try { await refresh(session); }
      catch { await login({ force: true }); }
      return _post(path, body, { retryHardAuth, retrySoftAuth: false, retries403, retriesNet });
    }
    // M2: AB1021 rate limit — HTTP 200 with success=false. Bump the per-path
    // gate multiplier so upstream calls space out, then retry with backoff.
    // Perf fix 1 (2026-07-30): tightened retry backoff to 600 * 1.6^n ceilinged
    // at ~3s so a single AB1021 doesn't chain into a 15s wait.
    if (retries403 > 0 && RATE_LIMIT_CODES.has(code)) {
      _bumpRateLimitBackoff(path);
      const attempt = 4 - retries403;
      const delay = Math.min(3000, 600 * Math.pow(1.6, attempt - 1));
      await sleep(delay);
      return _post(path, body, { retryHardAuth, retrySoftAuth, retries403: retries403 - 1, retriesNet });
    }
    throw new Error(`POST ${path} returned success=false: ${resp.data?.message || 'unknown'} (errorcode=${code})`);
  }
  return resp.data;
}

// LTP single-quote lookup
export async function getLtp({ exchange, tradingsymbol, symboltoken }) {
  const r = await _post('/rest/secure/angelbroking/order/v1/getLtpData', { exchange, tradingsymbol, symboltoken });
  return r?.data;
}

// Batch market data quote — FULL gives LTP, OI, OHLC, depth, total buy/sell qty
// exchangeTokens: { "NSE": ["26000"], "NFO": ["12345", ...] }
export async function getQuote({ mode = 'FULL', exchangeTokens }) {
  const r = await _post('/rest/secure/angelbroking/market/v1/quote/', { mode, exchangeTokens });
  return r?.data;
}

// Historical candle data
// interval: ONE_MINUTE | FIVE_MINUTE | FIFTEEN_MINUTE | THIRTY_MINUTE | ONE_HOUR | ONE_DAY
// fromdate/todate: "YYYY-MM-DD HH:mm"
export async function getCandles({ exchange, symboltoken, interval, fromdate, todate }) {
  const r = await _post('/rest/secure/angelbroking/historical/v1/getCandleData', { exchange, symboltoken, interval, fromdate, todate });
  // returns array of [time, open, high, low, close, volume]
  return r?.data;
}

// Option Greeks per strike (Delta/Theta/Vega/Gamma/IV) for an expiry
// name: "NIFTY" | "BANKNIFTY" | "FINNIFTY" | etc.  expirydate: "29MAY2026" style
export async function getOptionGreeks({ name, expirydate }) {
  const r = await _post('/rest/secure/angelbroking/marketData/v1/optionGreek', { name, expirydate });
  return r?.data;
}

// Top gainers/losers/PCR by underlying
export async function getTopGainersLosers({ datatype = 'PercPriceGainers', expirytype = 'NEAR' }) {
  const r = await _post('/rest/secure/angelbroking/marketData/v1/gainersLosers', { datatype, expirytype });
  return r?.data;
}

// Current-day intraday positions (F&O, cash, commodities). Returns array of
// position rows with tradingsymbol, symboltoken, exchange, netqty, buy/sell
// avg prices, LTP, MTM, realised/unrealised P&L. Angel accepts POST with
// empty body for this endpoint.
export async function getPosition() {
  const r = await _post('/rest/secure/angelbroking/order/v1/getPosition', {});
  return r?.data ?? [];
}

// Today's trade book — every filled trade so far this session. Useful for
// per-order accuracy (avg price, fill time) but positions are usually the
// aggregate you want.
export async function getTradeBook() {
  const r = await _post('/rest/secure/angelbroking/order/v1/getTradeBook', {});
  return r?.data ?? [];
}

// Long-term holdings (equity DP). Separate from intraday positions.
export async function getHolding() {
  const r = await _post('/rest/secure/angelbroking/portfolio/v1/getHolding', {});
  return r?.data ?? [];
}

// Place a new order. Returns { script, orderid, uniqueorderid } on success;
// throws on Angel error. Caller is responsible for translating our internal
// side (CE_buy/PE_buy) to Angel's transactiontype (BUY/SELL) — we're always
// BUYing premium for long options, so both trade_types → BUY.
//
// For F&O intraday, producttype='INTRADAY' (MIS). Duration='DAY' means the
// order lives until end-of-session unless filled/cancelled.
//
// Order types Angel accepts: MARKET / LIMIT / STOPLOSS_LIMIT / STOPLOSS_MARKET
// For LIMIT, `price` is required (string). For SL variants, `triggerprice`
// is required plus (for STOPLOSS_LIMIT) a `price` for the limit leg.
export async function placeOrder(opts) {
  const {
    variety = 'NORMAL',
    tradingsymbol, symboltoken,
    transactiontype,               // BUY | SELL
    exchange,                       // NFO | BFO
    ordertype,                      // MARKET | LIMIT | STOPLOSS_LIMIT | STOPLOSS_MARKET
    producttype = 'INTRADAY',
    duration = 'DAY',
    price, triggerprice,
    squareoff = '0',
    stoploss = '0',
    quantity,
  } = opts;
  const body = {
    variety, tradingsymbol, symboltoken, transactiontype,
    exchange, ordertype, producttype, duration,
    price: price != null ? String(price) : '0',
    triggerprice: triggerprice != null ? String(triggerprice) : '0',
    squareoff: String(squareoff),
    stoploss: String(stoploss),
    quantity: String(quantity),
  };
  const r = await _post('/rest/secure/angelbroking/order/v1/placeOrder', body);
  return r?.data ?? null;
}

// Today's order book — every order regardless of status. Includes:
//   orderid, status (open|complete|rejected|cancelled|trigger pending|...),
//   filledshares, averageprice, unfilledshares, cancelsize, rejectionreason,
//   ordertype, producttype, symbol, transactiontype, exchange, ...
export async function getOrderBook() {
  const r = await _post('/rest/secure/angelbroking/order/v1/getOrderBook', {});
  return r?.data ?? [];
}

// Account RMS (Risk Management System) — cash, margin, M2M breakdown.
// This endpoint is GET (POST is rejected by Angel's WAF), so we bypass the
// _post helper and use axios directly with the same auth+retry semantics.
// SmartAPI returns everything as string; caller should Number() what it needs.
// Fields of interest: availablecash, net, m2mrealized, m2munrealized,
// availablelimitmargin, utiliseddebits.
export async function getRms() {
  const session = await login();
  const url = `${BASE}/rest/secure/angelbroking/user/v1/getRMS`;
  try {
    const r = await axios.get(url, { headers: authHeaders(session), timeout: 15000 });
    const code = _angelErrorCode(r.data);
    if (code && (SOFT_AUTH_CODES.has(code) || HARD_AUTH_CODES.has(code))) {
      // Re-auth once and retry.
      if (HARD_AUTH_CODES.has(code)) { clearSession(); await login({ force: true }); }
      else { try { await refresh(session); } catch { await login({ force: true }); } }
      const s2 = await login();
      const r2 = await axios.get(url, { headers: authHeaders(s2), timeout: 15000 });
      return r2.data?.data ?? null;
    }
    return r.data?.data ?? null;
  } catch (e) {
    throw new Error(`GET getRMS failed: ${e.response?.status || 'n/a'} ${e.message}`);
  }
}
