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
// P3.V1.2: Max Pain acts as a *magnet*, not a directional drift signal. The
// value that matters for the watchlist is where MP is relative to spot right
// now — because that's the pull direction options writers will push toward
// into expiry. Signs:
//   MP > spot → magnet pulls spot UP → bullish pressure (+ve factor)
//   MP < spot → magnet pulls spot DOWN → bearish pressure (-ve factor)
// A drifting MP that reinforces the pull direction adds ~0.2; a drift toward
// spot signals compression/pin risk (not directional) → returned pin_zone flag.
function scoreMpMagnet(mp) {
  if (!mp || mp.max_pain == null || mp.spot == null || !isFinite(mp.spot) || mp.spot <= 0) {
    return { value: 0, note: null };
  }
  const spot = mp.spot;
  const M = mp.max_pain;
  const distPct = (M - spot) / spot;               // signed; +ve = MP above spot
  const absDistPct = Math.abs(distPct);

  // Pin zone: within ±0.15% of MP the magnet has no directional edge and
  // long-option positioning is structurally disadvantaged (theta cliff). We
  // return the pin_zone flag so the scanner can hard-gate the emit — no
  // amount of trigger quality overrides pin-zone incompatibility.
  if (absDistPct < 0.0015) {
    return {
      value: 0,
      note: `MP pin zone: spot ${spot.toFixed(2)} vs MP ${M} (dist ${(distPct * 100).toFixed(3)}%)`,
      pin_zone: true,
      distance_pct: distPct,
    };
  }

  // Magnet strength saturates at 0.5% distance → ±0.8. The extra headroom
  // (±0.2) is reserved for drift-velocity reinforcement.
  const magnitude = Math.min(1, absDistPct / 0.005) * 0.8;
  let v = Math.sign(distPct) * magnitude;

  // Drift reinforcement: if MP is drifting in the same direction as the pull
  // (i.e. MP > spot and drifting further up), the writer positioning is
  // strengthening the magnet → add 0.2 in the same sign.
  if (mp.velocity_pts_per_min != null && isFinite(mp.velocity_pts_per_min)) {
    const drift = mp.velocity_pts_per_min;
    const driftDir = drift > 0.5 ? 1 : drift < -0.5 ? -1 : 0;
    const pullDir = Math.sign(distPct);
    if (driftDir !== 0 && driftDir === pullDir) v += 0.2 * pullDir;
  }
  v = Math.max(-1, Math.min(1, v));

  const noteBits = [
    `MP=${M} spot=${spot.toFixed(2)} dist=${(distPct * 100).toFixed(2)}%`,
    mp.velocity_pts_per_min != null ? `drift=${mp.velocity_pts_per_min}pts/min` : null,
  ].filter(Boolean);
  return {
    value: +v.toFixed(3),
    note: noteBits.join(' '),
    pin_zone: false,
    distance_pct: distPct,
  };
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
    maxPainDrift: scoreMpMagnet(ctx.maxPainDrift),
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
  // P3.V1.3: surface pin-zone up so the scanner can hard-gate the emit before
  // it wastes a trigger evaluation or a chain build. Also carry mp distance
  // so the emit-suppression audit has the exact number that killed it.
  const pin_zone = factors.maxPainDrift?.pin_zone === true;
  const mp_distance_pct = factors.maxPainDrift?.distance_pct ?? null;

  // P3.V2.1: FACTOR COHERENCE QUORUM.
  // A weighted linear sum can produce a "moderate" net score by averaging
  // strongly-disagreeing factors (e.g. tape bearish -1 + breadth strongly
  // bullish +0.6 → net still bearish enough to cross threshold). In real
  // trading, when the underlying voices disagree, the trade is *lower*
  // probability, not moderate probability — because the market itself has no
  // consensus. Compute the share of nonzero factors whose sign matches the
  // aggregate direction. Below `coherence_quorum` = kill emit.
  //
  // Rules for coherence:
  //   - Only nonzero factors vote (a factor at 0 is "no opinion", not "against").
  //   - The pin-zone flag makes maxPainDrift value=0 but that's a *state* flag;
  //     it's excluded from the vote (already naturally zero, so no impact).
  //   - Direction 'flat' → coherence undefined (nothing to be coherent with).
  //   - < 3 nonzero factors → treat coherence as N/A; don't gate on it
  //     (not enough votes for the ratio to be meaningful).
  const sign = direction === 'bullish' ? 1 : direction === 'bearish' ? -1 : 0;
  const voters = [];              // all nonzero factors
  const dissenters = [];          // { key, value } — factors against direction
  const agreeing = [];            // matching factors (names only)
  let agree_weight = 0;
  let total_weight_abs = 0;
  let strongest_dissenter = null; // { key, value } — largest |v| opposing sign
  for (const [k, r] of Object.entries(factors)) {
    if (r.value === 0) continue;
    voters.push({ key: k, value: r.value });
    if (sign === 0) continue;
    const factorWeight = w[k] || 0;
    const absContribution = Math.abs(r.value) * factorWeight;
    total_weight_abs += absContribution;
    if (Math.sign(r.value) === sign) {
      agreeing.push(k);
      agree_weight += absContribution;
    } else {
      dissenters.push({ key: k, value: +r.value.toFixed(3) });
      if (!strongest_dissenter || Math.abs(r.value) > Math.abs(strongest_dissenter.value)) {
        strongest_dissenter = { key: k, value: +r.value.toFixed(3) };
      }
    }
  }
  const total_voters = voters.length;
  const agreement_count = agreeing.length;
  // Coherence gate applies only when we actually have a direction and at
  // least 3 votes — otherwise the ratio is too noisy to gate on.
  const coherence_applicable = sign !== 0 && total_voters >= 3;
  const count_ratio = coherence_applicable
    ? +(agreement_count / total_voters).toFixed(3)
    : null;
  const weight_ratio = coherence_applicable && total_weight_abs > 0
    ? +(agree_weight / total_weight_abs).toFixed(3)
    : null;

  return {
    score,
    direction,
    factors,
    notes,
    weightsUsed: w,
    weightTotal: +weightTotal.toFixed(2),
    pin_zone,
    mp_distance_pct,
    coherence: {
      applicable: coherence_applicable,
      count_ratio,               // simple share (2/3 agreeing → 0.667)
      weight_ratio,              // weight × magnitude share (informational)
      voters_total: total_voters,
      agreeing_count: agreement_count,
      agreeing,
      dissenters,
      strongest_dissenter,       // one strong opposing voice = red flag
    },
  };
}
