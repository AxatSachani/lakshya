// Watchlist scorer — combines leading microstructure signals into a
// directional pressure score per index.
//
// Inputs are per-symbol context objects the scanner already gathered:
//   oiFlow      { score, direction }             from angel-one/src/oiFlow
//   tape        { ratio, direction, delta_5m }   from angel-one/src/tape
//   basis       { direction, state, delta_bps_5m } from angel-one/src/basis
//   breadth     { advance, decline, pct_above_vwap, heavyweight_score, heavyweight_max }
//   vix         { regime, deltaPct5m }           from scanner vixSnapshot
//   maxPainDrift{ direction, delta_from_open }   from angel-one/src/maxPainDrift
//   ivMicro     { direction, skew }              from enrich.js (nullable — only when idea)
//
// Each factor contributes a signed number in ~[-1, +1]. Weighted sum,
// normalized by total weight = final score in [-1, +1]. Positive score =
// bullish pressure.
//
// The watchlist scorer emits a "watchlist signal" when |score| exceeds
// engineV2.watchlist.scoreThreshold — that signal then awaits a
// structural trigger to convert into an idea.

const DEFAULT_WEIGHTS = {
  oiFlow: 1.0,
  tape: 1.0,
  basis: 0.7,
  breadth: 0.8,
  vix: 0.5,
  maxPainDrift: 0.7,
  ivSkew: 0.5,
};

function signOf(direction) {
  if (direction === 'bullish') return 1;
  if (direction === 'bearish') return -1;
  return 0;
}

// Individual factor scorers — each returns { value: -1..+1, note: string|null }
function scoreOi(oi) {
  if (!oi || oi.score == null) return { value: 0, note: null };
  // oi.score is already normalized [-1, +1]
  return { value: Math.max(-1, Math.min(1, oi.score)), note: `OI ${oi.direction} ${oi.score.toFixed(2)}` };
}
function scoreTapeFactor(tape) {
  if (!tape || tape.ratio == null) return { value: 0, note: null };
  // Map ratio → score. ratio 1.0 = neutral. > 1.5 = strong bull, < 0.67 = strong bear.
  let v = 0;
  if (tape.ratio >= 1.5) v = 1;
  else if (tape.ratio >= 1.2) v = 0.5;
  else if (tape.ratio <= 0.67) v = -1;
  else if (tape.ratio <= 0.83) v = -0.5;
  // Add 5m slope momentum
  if (tape.delta_5m != null) {
    if (tape.delta_5m > 0.1) v += 0.2;
    else if (tape.delta_5m < -0.1) v -= 0.2;
  }
  v = Math.max(-1, Math.min(1, v));
  return { value: v, note: `tape ${tape.direction} ratio=${tape.ratio}` };
}
function scoreBasisFactor(b) {
  if (!b || b.state == null) return { value: 0, note: null };
  const sign = signOf(b.direction);
  let v = 0;
  if (b.state === 'widening') v = 0.6;
  else if (b.state === 'compressing') v = -0.6;
  else if (b.state === 'inverted') v = -0.8;
  // If direction disagrees (unusual), respect the sign
  if (sign !== 0 && Math.sign(v) !== 0 && Math.sign(v) !== sign) v = sign * Math.abs(v);
  return { value: v, note: `basis ${b.state} (${b.direction})` };
}
function scoreBreadthFactor(br) {
  if (!br || br.sampled == null || br.sampled === 0) return { value: 0, note: null };
  // Ratio of advance vs decline, plus %-above-VWAP tilt, plus heavyweight direction.
  const adRatio = (br.advance - br.decline) / Math.max(1, br.advance + br.decline);
  const vwapTilt = br.pct_above_vwap != null ? (br.pct_above_vwap - 50) / 50 : 0; // -1..+1
  const hwScore = br.heavyweight_max ? br.heavyweight_score / br.heavyweight_max : 0;
  // Weighted average of the three sub-signals
  const v = 0.5 * adRatio + 0.2 * vwapTilt + 0.3 * hwScore;
  return { value: Math.max(-1, Math.min(1, v)), note: `A/D ${br.advance}/${br.decline}, hw=${br.heavyweight_score}/${br.heavyweight_max}, %aboveVWAP=${br.pct_above_vwap}` };
}
function scoreVixFactor(vix) {
  if (!vix) return { value: 0, note: null };
  // VIX spikes are bearish for spot (fear pulse). Falling VIX with prior calm
  // = risk-on. This is a *contra-indicator* — negative sign matters.
  if (vix.regime === 'spiking') return { value: -0.8, note: `VIX spiking Δ5m=${vix.deltaPct5m ?? 'n/a'}%` };
  if (vix.regime === 'rising') return { value: -0.4, note: `VIX rising Δ1h=${vix.deltaPct1h ?? 'n/a'}%` };
  if (vix.regime === 'falling') return { value: 0.3, note: `VIX falling — risk-on` };
  return { value: 0, note: null };
}
function scoreMpDrift(mp) {
  if (!mp || mp.direction == null || mp.magnitude == null) return { value: 0, note: null };
  if (mp.direction === 'flat') return { value: 0, note: null };
  // Magnitude → strength. 25 pts = 0.3, 100 pts = 0.8, 200 pts = 1.0
  const scaled = Math.min(1, mp.magnitude / 200);
  const v = mp.direction === 'up' ? scaled : -scaled;
  return { value: v, note: `MP drift ${mp.direction} ${mp.delta_from_open} pts` };
}
function scoreIvSkewFactor(iv) {
  if (!iv || iv.skew == null) return { value: 0, note: null };
  // Positive skew (PE IV > CE IV) = bearish; negative = bullish. Bound at ±2.
  const v = Math.max(-1, Math.min(1, -iv.skew / 2));
  if (Math.abs(v) < 0.1) return { value: 0, note: null };
  return { value: v, note: `IV skew ${iv.skew} (${iv.direction})` };
}

/**
 * Score all factors for a symbol.
 *
 * @param {object} ctx { oiFlow, tape, basis, breadth, vix, maxPainDrift, ivMicro }
 * @param {object} weights — override defaults per rules.engineV2.watchlist.factorWeights
 * @returns {object} { score, direction, factors, notes, weightsUsed }
 */
export function scoreWatchlist(ctx = {}, weights = null) {
  const w = { ...DEFAULT_WEIGHTS, ...(weights || {}) };

  const factors = {
    oiFlow:       scoreOi(ctx.oiFlow),
    tape:         scoreTapeFactor(ctx.tape),
    basis:        scoreBasisFactor(ctx.basis),
    breadth:      scoreBreadthFactor(ctx.breadth),
    vix:          scoreVixFactor(ctx.vix),
    maxPainDrift: scoreMpDrift(ctx.maxPainDrift),
    ivSkew:       scoreIvSkewFactor(ctx.ivMicro),
  };

  let weighted = 0, weightTotal = 0;
  const notes = [];
  for (const [k, r] of Object.entries(factors)) {
    if (r.value === 0 && r.note == null) continue; // factor unavailable this scan
    weighted += r.value * (w[k] || 0);
    weightTotal += w[k] || 0;
    if (r.note) notes.push(`${w[k] || 0}× ${r.note}`);
  }
  const score = weightTotal > 0 ? +(weighted / weightTotal).toFixed(3) : 0;
  const direction = score >= 0.15 ? 'bullish' : score <= -0.15 ? 'bearish' : 'flat';
  return {
    score,
    direction,
    factors,
    notes,
    weightsUsed: w,
    weightTotal: +weightTotal.toFixed(2),
  };
}
