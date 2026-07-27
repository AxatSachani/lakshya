// OI Flow Scorer — reads the option chain built by optionChain.js and
// converts strike-level oiChange into a directional pressure score.
//
// Classical Indian intraday read of price × OI at each strike:
//   CE OI ↑ = new CE writers = bearish (they expect spot to stay below)
//   CE OI ↓ = CE writers exiting (short-covering) = bullish
//   PE OI ↑ = new PE writers = bullish (they expect spot to stay above)
//   PE OI ↓ = PE writers exiting (long unwinding) = bearish
//
// We only look at ATM ± N strikes because far-OTM OI shifts don't move spot
// on the intraday horizon. Weight strikes closer to ATM more heavily.

const SIGNIFICANT_PCT = 0.15;   // >= 15% change of current OI = meaningful
const SIGNIFICANT_ABS = 100_000; // or >= 100K contracts absolute

// Weight by inverse distance from ATM: ATM=1.0, ±1=0.7, ±2=0.4
function distanceWeight(strikeIdx, atmIdx) {
  const d = Math.abs(strikeIdx - atmIdx);
  if (d === 0) return 1.0;
  if (d === 1) return 0.7;
  if (d === 2) return 0.4;
  return 0;
}

// Convert one leg's OI change into a bull/bear tick.
// Returns { bull, bear, tag } where bull/bear ∈ {0,1}.
function classifyLeg(leg, side) {
  if (!leg || leg.oi == null || leg.oiChange == null) return { bull: 0, bear: 0, tag: null };
  const oi = Number(leg.oi) || 0;
  const dOi = Number(leg.oiChange) || 0;
  if (oi === 0) return { bull: 0, bear: 0, tag: null };
  const pct = Math.abs(dOi) / oi;
  const significant = pct >= SIGNIFICANT_PCT || Math.abs(dOi) >= SIGNIFICANT_ABS;
  if (!significant) return { bull: 0, bear: 0, tag: null };

  // CE side
  if (side === 'CE') {
    if (dOi > 0) return { bull: 0, bear: 1, tag: 'CE writers adding (resistance building)' };
    return { bull: 1, bear: 0, tag: 'CE writers exiting (short-covering)' };
  }
  // PE side
  if (dOi > 0) return { bull: 1, bear: 0, tag: 'PE writers adding (support building)' };
  return { bull: 0, bear: 1, tag: 'PE writers exiting (long unwinding)' };
}

/**
 * Score OI flow around ATM.
 *
 * @param {object} chain — return value of buildChain() from optionChain.js
 * @param {object} [opts]
 * @param {number} [opts.window=2] — how many strikes each side of ATM
 * @returns {object} { score, direction, factors, reasons, atm, spot }
 *   score:     signed number, positive = bullish pressure
 *   direction: 'bullish' | 'bearish' | 'neutral'
 *   factors:   { bull, bear, net, considered_strikes }
 *   reasons:   [ "PE writers adding at 24500 (support building)", ... ]
 */
export function scoreOiFlow(chain, opts = {}) {
  const window = opts.window ?? 2;
  const rows = chain?.rows || [];
  const atmStrike = chain?.atm;
  const spot = chain?.spot;
  const atmIdx = rows.findIndex((r) => r.strike === atmStrike);
  if (atmIdx < 0) {
    return { score: 0, direction: 'neutral', factors: { bull: 0, bear: 0, net: 0, considered_strikes: 0 }, reasons: [], atm: atmStrike, spot };
  }

  let bullSum = 0, bearSum = 0;
  let considered = 0;
  const reasons = [];

  for (let i = Math.max(0, atmIdx - window); i <= Math.min(rows.length - 1, atmIdx + window); i++) {
    const row = rows[i];
    const w = distanceWeight(i, atmIdx);
    if (w === 0) continue;
    considered++;

    for (const side of ['CE', 'PE']) {
      const { bull, bear, tag } = classifyLeg(row[side], side);
      if (bull) { bullSum += w; if (tag) reasons.push(`${tag} @ ${row.strike}`); }
      if (bear) { bearSum += w; if (tag) reasons.push(`${tag} @ ${row.strike}`); }
    }
  }

  // Normalize to [-1, 1] against the theoretical max (sum of weights × 2 sides)
  const maxPossible = considered * 2; // per-strike max = 2 (both CE and PE flag same-side)
  const net = bullSum - bearSum;
  const score = maxPossible > 0 ? +(net / maxPossible).toFixed(3) : 0;

  let direction = 'neutral';
  if (score >= 0.25) direction = 'bullish';
  else if (score <= -0.25) direction = 'bearish';

  return {
    score,
    direction,
    factors: {
      bull: +bullSum.toFixed(2),
      bear: +bearSum.toFixed(2),
      net: +net.toFixed(2),
      considered_strikes: considered,
    },
    reasons: reasons.slice(0, 8), // top signals only, keep response small
    atm: atmStrike,
    spot,
  };
}
