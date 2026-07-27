// Enrich a CE_buy / PE_buy idea with options context: strike pick, IV regime, OI/Max Pain bias, theta cost estimate.
import { buildChain, pickStrikeForCE, pickStrikeForPE, findATM } from './optionChain.js';
import { scoreOiFlow } from './oiFlow.js';

const NORMALIZE = {
  'NSE:NIFTY': 'NIFTY',
  'NSE:BANKNIFTY': 'BANKNIFTY',
  'BSE:SENSEX': 'SENSEX',
  NIFTY: 'NIFTY',
  BANKNIFTY: 'BANKNIFTY',
  SENSEX: 'SENSEX',
};

export async function enrichIdea(idea) {
  const underlying = NORMALIZE[idea.symbol];
  if (!underlying) return { ...idea, enrichment: { error: `unsupported symbol ${idea.symbol}` } };

  let chain;
  try {
    chain = await buildChain({ underlying, strikeWindow: 12 });
  } catch (e) {
    return { ...idea, enrichment: { error: `chain build failed: ${e.message}` } };
  }

  const spot = chain.spot;
  const maxPain = chain.analytics.maxPain.strike;
  const ivLabel = chain.analytics.ivRegime.label;
  const atmIV = chain.analytics.ivRegime.atmIV;
  const pcr = chain.analytics.pcr.pcr;

  // Pick strike via delta
  let strike, leg;
  if (idea.trade_type === 'CE_buy') {
    strike = pickStrikeForCE(chain);
    leg = chain.rows.find((r) => r.strike === strike)?.CE;
  } else if (idea.trade_type === 'PE_buy') {
    strike = pickStrikeForPE(chain);
    leg = chain.rows.find((r) => r.strike === strike)?.PE;
  }

  // OI flow context — Max Pain bias
  let maxPainBias = 'neutral';
  if (idea.trade_type === 'CE_buy') {
    // Max Pain above spot = market wants to drift UP → CE tailwind
    if (maxPain > spot * 1.002) maxPainBias = 'tailwind';
    else if (maxPain < spot * 0.998) maxPainBias = 'headwind';
  } else {
    // PE_buy: Max Pain below spot = market wants to drift DOWN → PE tailwind
    if (maxPain < spot * 0.998) maxPainBias = 'tailwind';
    else if (maxPain > spot * 1.002) maxPainBias = 'headwind';
  }

  // PCR bias
  let pcrBias = 'neutral';
  if (pcr != null) {
    if (idea.trade_type === 'CE_buy') {
      if (pcr > 1.2) pcrBias = 'supportive (PE writers bullish)';
      else if (pcr < 0.8) pcrBias = 'cautious (CE writers heavy)';
    } else {
      if (pcr < 0.8) pcrBias = 'supportive (CE writers bearish)';
      else if (pcr > 1.2) pcrBias = 'cautious (PE writers heavy)';
    }
  }

  // Confidence adjustment
  const adjustments = [];
  let confidenceShift = 0;
  if (ivLabel === 'low') { confidenceShift += 1; adjustments.push('+1 IV low → favorable for option BUYERS'); }
  if (ivLabel === 'elevated') { confidenceShift -= 0; adjustments.push('±0 IV elevated → premium pricey, tight stops'); }
  if (ivLabel === 'high') { confidenceShift -= 1; adjustments.push('−1 IV high → vega risk, consider spreads instead'); }
  if (maxPainBias === 'tailwind') { confidenceShift += 1; adjustments.push(`+1 Max Pain ${maxPain} ${idea.trade_type === 'CE_buy' ? 'above' : 'below'} spot → directional tailwind`); }
  // 2026-06-26 RECALIBRATION: Auto-label batch of 55 entered trades revealed
  // 46 had MaxPain headwind (27% WR) vs 9 neutral (67% WR). Headwind is a much
  // stronger negative predictor than the previous -1 captured. Bumped to -2 so
  // a single headwind is enough to force High → Medium downgrade (need <= -1.5).
  // Neutral (silent before) now rewarded with +1.5 — strongest single signal.
  if (maxPainBias === 'headwind') { confidenceShift -= 2; adjustments.push(`−2 Max Pain ${maxPain} fights this trade direction → headwind (historical 27% WR)`); }
  if (maxPainBias === 'neutral')  { confidenceShift += 1.5; adjustments.push(`+1.5 Max Pain ${maxPain} near spot → balanced (historical 67% WR)`); }
  if (pcrBias.startsWith('supportive')) { confidenceShift += 0.5; adjustments.push(`+0.5 PCR ${pcr} ${pcrBias}`); }
  if (pcrBias.startsWith('cautious')) { confidenceShift -= 0.5; adjustments.push(`−0.5 PCR ${pcr} ${pcrBias}`); }

  // OI buildup confirmation at ATM±1 strikes.
  // CE_buy thesis: fresh CE longs + PE short-covering near ATM = real flow up.
  // PE_buy thesis: fresh PE longs + CE short-covering near ATM = real flow down.
  const oi = oiBuildupSignal(chain, strike, idea.trade_type);
  if (oi.signal === 'confirm') { confidenceShift += 0.5; adjustments.push(`+0.5 OI buildup confirms (${oi.detail})`); }
  else if (oi.signal === 'contradict') { confidenceShift -= 0.5; adjustments.push(`−0.5 OI buildup contradicts (${oi.detail})`); }

  let finalConfidence = idea.confidence;
  if (confidenceShift >= 1.5) finalConfidence = upgrade(finalConfidence);
  if (confidenceShift <= -1.5) finalConfidence = downgrade(finalConfidence);
  // 2026-06-26 STRUCTURAL FIX: investigation revealed that technical-High
  // bias deterministically coincides with Max Pain headwind (20/20 cases).
  // The bullScore≥7 rule fires at peak technical momentum which IS the same
  // moment when spot has run away from Max Pain. High confidence then becomes
  // a contrarian indicator. Cap final confidence at Medium when MaxPain
  // headwind is detected — no upward override possible from technical bias.
  // Empirical justification: High + headwind = 0/20 (0% WR) vs Medium + headwind = 7/15 (47% WR).
  if (maxPainBias === 'headwind' && finalConfidence === 'High') {
    finalConfidence = 'Medium';
    adjustments.push('cap: MaxPain headwind forces max confidence = Medium (structural rule)');
  }

  // Theta cost estimate (per day) in points & % of premium
  const thetaPerDay = leg?.theta || null; // already per day in Angel API
  const thetaPctPerDay = thetaPerDay != null && leg?.ltp ? +((Math.abs(thetaPerDay) / leg.ltp) * 100).toFixed(1) : null;

  // Convert index-point targets into option premium targets via Δ × spot move.
  // For CE: premium_target ≈ entry_premium + Δ × (spot_target - spot_now)
  // For PE: premium_target ≈ entry_premium + |Δ| × (spot_now - spot_target)
  // (linear approximation — ignores gamma + theta but adequate for intraday)
  const entryPrem = leg?.ltp;
  const d = leg?.delta != null ? Math.abs(leg.delta) : null;
  let premium = null;
  if (entryPrem != null && d != null) {
    const isCE = idea.trade_type === 'CE_buy';
    const move1 = isCE ? (idea.target_1 - spot) : (spot - idea.target_1);
    const move2 = isCE ? (idea.target_2 - spot) : (spot - idea.target_2);
    const stopMove = isCE ? (spot - idea.stop) : (idea.stop - spot);
    premium = {
      entry: +entryPrem.toFixed(2),
      target_1: +(entryPrem + d * move1).toFixed(2),
      target_2: +(entryPrem + d * move2).toFixed(2),
      stop: +Math.max(0, entryPrem - d * stopMove).toFixed(2),
      risk_per_lot: +(Math.max(0, entryPrem - Math.max(0, entryPrem - d * stopMove))).toFixed(2),
      // % return at targets (vs entry premium)
      pct_t1: +(((d * move1) / entryPrem) * 100).toFixed(1),
      pct_t2: +(((d * move2) / entryPrem) * 100).toFixed(1),
    };
  }

  return {
    ...idea,
    confidence: finalConfidence,
    enrichment: {
      underlying,
      expiry: chain.expiry,
      spot,
      atm: chain.atm,
      pickedStrike: strike,
      leg: leg ? {
        symbol: leg.symbol,
        token: leg.token,
        ltp: leg.ltp,
        delta: leg.delta,
        theta: leg.theta,
        vega: leg.vega,
        iv: leg.iv,
        oi: leg.oi,
        oiChange: leg.oiChange,
      } : null,
      premium,
      thetaPctPerDay,
      ivRegime: { atmIV, label: ivLabel },
      maxPain: { strike: maxPain, bias: maxPainBias },
      pcr: { value: pcr, bias: pcrBias },
      confidenceAdjustments: adjustments,
      // V2 anticipation-engine: OI flow score at emit time. Cheap side-effect
      // of already having the chain built — cache it so the scanner observer
      // doesn't need to redo the work.
      oiFlow: scoreOiFlow(chain),
      // V2: IV micro — ATM PE vs CE IV skew + total ATM straddle premium as
      // % of spot. Bearish skew (PE richer than CE) precedes downside; a
      // straddle premium > 0.7% of spot marks the market pricing a big move.
      ivMicro: computeIvMicro(chain),
    },
  };
}

// ── V2 IV skew / straddle premium ─────────────────────────────────
// Skew = (ATM_PE_IV − ATM_CE_IV). Positive = downside fear building.
// Straddle premium as % of spot = crude expected-move gauge for the day.
function computeIvMicro(chain) {
  if (!chain?.rows?.length || !chain.atm || !chain.spot) return null;
  const atmRow = chain.rows.find((r) => r.strike === chain.atm);
  if (!atmRow) return null;
  const ceIv = atmRow.CE?.iv ?? null;
  const peIv = atmRow.PE?.iv ?? null;
  const cePrem = atmRow.CE?.ltp ?? null;
  const pePrem = atmRow.PE?.ltp ?? null;
  const skew = ceIv != null && peIv != null ? +(peIv - ceIv).toFixed(2) : null;
  const straddlePrem = cePrem != null && pePrem != null ? +(cePrem + pePrem).toFixed(2) : null;
  const straddlePctSpot = straddlePrem != null ? +((straddlePrem / chain.spot) * 100).toFixed(2) : null;
  let direction = 'flat';
  if (skew != null) {
    if (skew >= 1.5) direction = 'bearish';        // PE richer → downside fear
    else if (skew <= -1.5) direction = 'bullish';  // CE richer → upside chase
  }
  return {
    ce_iv: ceIv,
    pe_iv: peIv,
    skew,
    ce_premium: cePrem,
    pe_premium: pePrem,
    straddle_premium: straddlePrem,
    straddle_pct_spot: straddlePctSpot,
    direction,
  };
}

function upgrade(c) { return c === 'Medium' ? 'High' : (c === 'Low' ? 'Medium' : c); }
function downgrade(c) { return c === 'High' ? 'Medium' : (c === 'Medium' ? 'Low' : c); }

// Inspect OI change at the picked strike + 1 neighbor on each side.
// CE_buy wants: CE OI rising near ATM (fresh longs) AND PE OI falling (PE writers covering).
// PE_buy wants: PE OI rising near ATM AND CE OI falling.
// Returns { signal: 'confirm' | 'contradict' | 'neutral', detail: string }.
function oiBuildupSignal(chain, pickedStrike, tradeType) {
  if (!chain?.rows?.length || pickedStrike == null) {
    return { signal: 'neutral', detail: 'no chain data' };
  }
  const idx = chain.rows.findIndex((r) => r.strike === pickedStrike);
  if (idx < 0) return { signal: 'neutral', detail: 'picked strike not in window' };
  const window = chain.rows.slice(Math.max(0, idx - 1), Math.min(chain.rows.length, idx + 2));
  let ceDelta = 0, peDelta = 0;
  for (const r of window) {
    if (Number.isFinite(r.CE?.oiChange)) ceDelta += r.CE.oiChange;
    if (Number.isFinite(r.PE?.oiChange)) peDelta += r.PE.oiChange;
  }
  if (ceDelta === 0 && peDelta === 0) return { signal: 'neutral', detail: 'no OI change reported' };

  const ceUp = ceDelta > 0;
  const peUp = peDelta > 0;
  const detail = `ΔCE=${ceDelta.toLocaleString('en-IN')}, ΔPE=${peDelta.toLocaleString('en-IN')} @ ${pickedStrike}±1`;

  if (tradeType === 'CE_buy') {
    if (ceUp && !peUp) return { signal: 'confirm', detail: `${detail} → CE longs + PE covering` };
    if (!ceUp && peUp) return { signal: 'contradict', detail: `${detail} → CE writers + PE longs` };
    return { signal: 'neutral', detail };
  }
  if (tradeType === 'PE_buy') {
    if (peUp && !ceUp) return { signal: 'confirm', detail: `${detail} → PE longs + CE covering` };
    if (!peUp && ceUp) return { signal: 'contradict', detail: `${detail} → PE writers + CE longs` };
    return { signal: 'neutral', detail };
  }
  return { signal: 'neutral', detail };
}
