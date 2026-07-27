// Local Black-Scholes greeks for when broker-supplied greeks are missing.
// Used for SENSEX (BSE) where Angel One's optionGreek endpoint returns nothing.
//
// Conventions match Angel One's optionGreek output:
//   - iv:    in percent (e.g. 13.5 means 13.5%)
//   - delta: signed (call ≥ 0, put ≤ 0)
//   - theta: per CALENDAR day, in rupees of premium
//   - vega:  per 1% IV change, in rupees
//   - gamma: per 1 point of spot

const RISK_FREE_RATE = 0.07; // India ~7% (RBI repo). Constant; sensitivity is low for intraday.

// --- Normal distribution helpers (Abramowitz-Stegun 7.1.26) ---
function erf(x) {
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741;
  const a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const t = 1 / (1 + p * x);
  const y = 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return sign * y;
}
function normCDF(x) { return 0.5 * (1 + erf(x / Math.SQRT2)); }
function normPDF(x) { return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI); }

// type: 'CE' or 'PE'. sigma is in decimal (e.g. 0.135 for 13.5%). T in years.
export function bsPrice(type, S, K, T, r, sigma) {
  if (T <= 0 || sigma <= 0) {
    return type === 'CE' ? Math.max(0, S - K) : Math.max(0, K - S);
  }
  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  if (type === 'CE') return S * normCDF(d1) - K * Math.exp(-r * T) * normCDF(d2);
  return K * Math.exp(-r * T) * normCDF(-d2) - S * normCDF(-d1);
}

// Bisection IV solve. Returns sigma in decimal, or null if not solvable.
export function impliedVol(type, marketPrice, S, K, T, r = RISK_FREE_RATE) {
  if (marketPrice == null || marketPrice <= 0 || T <= 0) return null;
  const intrinsic = type === 'CE' ? Math.max(0, S - K) : Math.max(0, K - S);
  if (marketPrice < intrinsic) return null; // arbitrage / stale quote
  let lo = 1e-4, hi = 5; // 0.01% – 500%
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (lo + hi);
    const p = bsPrice(type, S, K, T, r, mid);
    if (!Number.isFinite(p)) return null;
    if (Math.abs(p - marketPrice) < 1e-3) return mid;
    if (p < marketPrice) lo = mid; else hi = mid;
  }
  return 0.5 * (lo + hi);
}

// Full greeks pack. type: 'CE'|'PE'. Returns greeks in Angel-One format
// (iv in %, theta per CALENDAR day, vega per 1% IV move). Returns null on bad input.
export function bsGreeks({ type, S, K, T, sigma, r = RISK_FREE_RATE }) {
  if (T <= 0 || sigma <= 0 || S <= 0 || K <= 0) return null;
  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const Nd1 = normCDF(d1), Nd2 = normCDF(d2), nd1 = normPDF(d1);

  const delta = type === 'CE' ? Nd1 : Nd1 - 1;
  const gamma = nd1 / (S * sigma * sqrtT);
  const vegaPerVol = S * nd1 * sqrtT;          // dPrice/dSigma (sigma in decimal)
  const vega = vegaPerVol / 100;               // per 1% IV change
  // theta in rupees per year:
  const thetaCommon = -(S * nd1 * sigma) / (2 * sqrtT);
  const thetaYr = type === 'CE'
    ? thetaCommon - r * K * Math.exp(-r * T) * Nd2
    : thetaCommon + r * K * Math.exp(-r * T) * normCDF(-d2);
  const thetaPerDay = thetaYr / 365;

  return {
    delta: +delta.toFixed(4),
    theta: +thetaPerDay.toFixed(4),
    vega:  +vega.toFixed(4),
    gamma: +gamma.toFixed(6),
    iv:    +(sigma * 100).toFixed(2),
  };
}

// One-shot helper: take market quote and produce Angel-One-shaped greeks.
// Returns null if IV can't be solved.
export function greeksFromQuote({ type, ltp, spot, strike, ttmYears, r = RISK_FREE_RATE }) {
  if (ltp == null || ltp <= 0) return null;
  const sigma = impliedVol(type, ltp, spot, strike, ttmYears, r);
  if (sigma == null) return null;
  return bsGreeks({ type, S: spot, K: strike, T: ttmYears, sigma, r });
}

// Parse Angel-One-style expiry "27MAY2026" → Date at 15:30 IST.
export function parseExpiryToDate(s) {
  if (!s) return null;
  const m = String(s).match(/^(\d{1,2})([A-Z]{3})(\d{4})$/i);
  if (!m) return null;
  const day = +m[1], year = +m[3];
  const months = { JAN:0,FEB:1,MAR:2,APR:3,MAY:4,JUN:5,JUL:6,AUG:7,SEP:8,OCT:9,NOV:10,DEC:11 };
  const mo = months[m[2].toUpperCase()];
  if (mo == null) return null;
  // 15:30 IST = 10:00 UTC
  return new Date(Date.UTC(year, mo, day, 10, 0, 0));
}

// Years between now and expiry. Returns 0 if expired or unparseable.
export function ttmYears(expiryStr, nowMs = Date.now()) {
  const exp = parseExpiryToDate(expiryStr);
  if (!exp) return 0;
  const diffMs = exp.getTime() - nowMs;
  return diffMs > 0 ? diffMs / (365.25 * 24 * 3600 * 1000) : 0;
}
