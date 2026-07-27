// Tape scorer — reads Angel's FULL-mode quote on the underlying's futures
// contract and derives a directional score from buy/sell pending quantity.
//
// Indices themselves have no order book (totBuyQuan / totSellQuan = 0), so we
// score the near-month futures. Ratio + 5-min slope give a leading read.

import { getQuote } from './client.js';
import { findNearestFuture } from './instruments.js';

// In-memory rolling window per symbol → last N snapshots.
const _tapeHistory = new Map(); // symbol → [{ ts, buy, sell, ltp }]
const HISTORY_LIMIT = 30;        // ~2.5h at 5-min cadence

const NEUTRAL_BAND = 0.15;       // ratio within ±15% of 1.0 is flat

/**
 * Fetch current tape and score it. Returns null on data unavailable.
 * Angel's FULL quote fields used: totBuyQuan, totSellQuan, ltp.
 *
 * @param {string} underlying — 'NIFTY' | 'BANKNIFTY' | 'SENSEX'
 * @returns {Promise<object|null>} { ratio, direction, delta_5m, buy, sell, ltp }
 */
export async function scoreTape(underlying) {
  const fut = await findNearestFuture(underlying);
  if (!fut) return null;

  let q;
  try {
    q = await getQuote({ mode: 'FULL', exchangeTokens: { [fut.exch_seg]: [String(fut.token)] } });
  } catch (e) {
    process.stderr.write(`[tape] ${underlying} quote fetch failed: ${e.message}\n`);
    return null;
  }
  const row = q?.fetched?.[0];
  if (!row) return null;
  const buy = Number(row.totBuyQuan) || 0;
  const sell = Number(row.totSellQuan) || 0;
  const ltp = Number(row.ltp) || null;
  if (buy === 0 && sell === 0) return null; // no order-book data (index or off-hours)

  const denom = sell > 0 ? sell : 1;
  const ratio = +(buy / denom).toFixed(3);

  // Append to history
  const hist = _tapeHistory.get(underlying) || [];
  hist.push({ ts: Date.now(), buy, sell, ratio, ltp });
  while (hist.length > HISTORY_LIMIT) hist.shift();
  _tapeHistory.set(underlying, hist);

  // 5-minute slope of ratio (compare current to sample from ≥5 min ago)
  const cutoffMs = Date.now() - 5 * 60 * 1000;
  const past = hist.find((h) => h.ts <= cutoffMs);
  const delta_5m = past ? +(ratio - past.ratio).toFixed(3) : null;

  // Direction classification
  let direction = 'flat';
  if (ratio > 1 + NEUTRAL_BAND) direction = 'bullish';
  else if (ratio < 1 - NEUTRAL_BAND) direction = 'bearish';

  return {
    underlying,
    fut_symbol: fut.symbol,
    ratio,
    direction,
    delta_5m,
    buy,
    sell,
    ltp,
    samples: hist.length,
  };
}

// Helper for tests / API — return current cached tape history for a symbol.
export function getTapeHistory(underlying) {
  return _tapeHistory.get(underlying) || [];
}
