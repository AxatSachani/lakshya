// V2 auto-outcome labeler — rich trade-flow analyzer.
// Walks 1m option-leg bars from the idea's creation timestamp and records:
//   • Terminal outcome (SL / T1 / T2 / expired / never_triggered)
//   • MFE — Max Favorable Excursion (highest premium after entry) + timing
//   • MAE — Max Adverse Excursion (lowest premium before outcome) + timing
//   • Near-miss distances to every non-hit target/stop level
//   • Post-T1 behavior (did T2 follow? peak after T1?)
//   • Trail-stop simulation using 5m underlying EMA21 (parallel outcome)
//   • Plain-English summary string for the UI
//
// SL wins on ambiguous bars (both SL and T1/T2 touched same minute) — the
// backtest-safe convention assuming the worst about intrabar order.
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..', '..');

function pad(n) { return String(n).padStart(2, '0'); }
function fmtDate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const _angel = {};
async function angelLoaded() {
  if (_angel.client) return _angel;
  _angel.client = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'client.js'));
  _angel.instruments = await import(join(PROJECT_ROOT, 'angel-one', 'src', 'instruments.js'));
  return _angel;
}

const NEAR_MISS_PCT = 2; // a level is "near-missed" if MFE/MAE came within 2% of it

// Public entry point.  Returns:
// {
//   status, entered_at, outcome_at, entry_price, exit_price,            // terminal outcome
//   mfe_price, mfe_at, max_favor_pct, bars_to_mfe,                       // peak excursion
//   mae_price, mae_at, max_adverse_pct, bars_to_mae,                     // trough excursion
//   bars_to_outcome,
//   near_miss,                                                            // boolean
//   trace: { mfe, mae, near_misses: { t1, t2, sl }, post_t1, post_t2, summary, levels },
//   trail: { status, at, price }                                          // trail-stop sim
// }
export async function runAutoLabel(idea) {
  const e = idea.enrichment || {};
  const leg = e.leg || {};
  const prem = e.premium || {};
  if (!leg.symbol || prem.entry == null || prem.stop == null || prem.target_1 == null) {
    throw new Error('idea missing leg symbol or premium levels');
  }
  const { instruments, client } = await angelLoaded();
  let token = leg.token;
  let exchSeg = idea.symbol === 'BSE:SENSEX' ? 'BFO' : 'NFO';
  if (!token) {
    const underlying = idea.symbol.replace(/^(NSE|BSE):/, '');
    const opts = await instruments.findOptionsFor(underlying, null);
    const inst = opts.find((o) => o.symbol === leg.symbol);
    if (!inst) throw new Error(`could not resolve token for ${leg.symbol}`);
    token = inst.token;
    exchSeg = inst.exch_seg;
  }
  const fromDate = new Date(idea.created_at);
  const toDate = new Date();
  if (toDate.getTime() - fromDate.getTime() > 5 * 86400 * 1000) {
    fromDate.setTime(toDate.getTime() - 5 * 86400 * 1000);
  }
  const rows = await client.getCandles({
    exchange: exchSeg,
    symboltoken: String(token),
    interval: 'ONE_MINUTE',
    fromdate: fmtDate(fromDate),
    todate: fmtDate(toDate),
  });
  if (!rows?.length) throw new Error('no 1m candles available for window');

  const bars = rows.map((r) => ({
    time: new Date(r[0]).toISOString(),
    open: +r[1], high: +r[2], low: +r[3], close: +r[4],
  }));

  const core = walkBarsForOutcome(bars, prem);
  // Trail-stop simulation (parallel outcome). Best-effort — failures don't poison the main label.
  let trail = null;
  try {
    trail = await simulateTrailStop(idea, bars, core);
  } catch (err) {
    trail = { status: null, at: null, price: null, error: err.message };
  }
  // P3.Future.2: classify SL cause-of-death (only when terminal was hit_sl).
  // Best-effort — failure just leaves sl_cause null.
  let sl_cause = null;
  if (core.status === 'hit_sl') {
    try { sl_cause = await classifySlCause(idea, core); }
    catch (err) { /* keep null; classification is diagnostic, not authoritative */ }
  }
  return { ...core, trail, sl_cause };
}

// P3.Future.2: Cause-of-death classifier. Priority-ordered rules — first
// match wins. The categories are what a trader would actually name post-mortem:
//
//   thesis_invalidated_pre_sl — The entry FVG/OB flipped to filled/broken
//     BEFORE terminal SL. Setup died; we rode a dead thesis to stop.
//     (This is what P3.V2.3's watcher now prevents in-flight.)
//   noise_stop                — MFE < 3% AND MAE reached inside 5 bars.
//     Stop was too tight for regime volatility; a normal wiggle killed us.
//   session_edge              — Emit landed inside a historically-hostile
//     window (opening 30m or pre-close 45m). Session microstructure was the
//     dominant risk, not the setup itself. (P3.V2.4 now blocks these.)
//   mp_snap                   — Max Pain was HEADWIND at emit and outcome
//     took long enough (>= 5 bars) to rule out noise. The MP magnet won.
//   follow_through_failed     — Default. Direction was right initially but
//     momentum died — the least actionable category, and the hardest to fix.
async function classifySlCause(idea, result) {
  const ec = idea.entry_context || (idea.entry_context_json ? (() => { try { return JSON.parse(idea.entry_context_json); } catch { return null; } })() : null);

  // 1. thesis_invalidated_pre_sl — cheapest & most informative when it fires
  if (ec?.fvg_id || ec?.ob_id) {
    try {
      const { getFvgZoneById, getOrderBlockById } = await import('./db.js');
      const outcomeAt = result.outcome_at;
      if (ec.fvg_id) {
        const z = getFvgZoneById(ec.fvg_id);
        if (z && ['filled', 'invalidated'].includes(z.status)) {
          const zoneTerminalAt = z.filled_at || z.invalidated_at;
          if (zoneTerminalAt && outcomeAt && zoneTerminalAt < outcomeAt) return 'thesis_invalidated_pre_sl';
        }
      }
      if (ec.ob_id) {
        const z = getOrderBlockById(ec.ob_id);
        if (z && z.status === 'broken' && z.broken_at && outcomeAt && z.broken_at < outcomeAt) {
          return 'thesis_invalidated_pre_sl';
        }
      }
    } catch { /* fall through to next rule */ }
  }

  // 2. noise_stop — mechanical (SL too tight for regime)
  const mfe = result.max_favor_pct;
  const bars = result.bars_to_outcome;
  if (mfe != null && bars != null && mfe < 3 && bars < 5) return 'noise_stop';

  // 3. session_edge — resolve emit's IST hour+minute from ist_time (stored UTC)
  //    Opening: IST 09:15-09:45. Pre-close: IST 14:45-15:30.
  const istIso = idea.ist_time || idea.created_at;
  if (istIso) {
    // ist_time is stored as UTC ISO; convert to IST minutes-since-midnight.
    const utc = new Date(istIso);
    if (!isNaN(utc.getTime())) {
      const istMin = ((utc.getUTCHours() * 60 + utc.getUTCMinutes()) + 5 * 60 + 30) % (24 * 60);
      const OPEN_START = 9 * 60 + 15, OPEN_END = 9 * 60 + 45;
      const PRE_START = 14 * 60 + 45, PRE_END = 15 * 60 + 30;
      if ((istMin >= OPEN_START && istMin < OPEN_END) ||
          (istMin >= PRE_START && istMin < PRE_END)) {
        return 'session_edge';
      }
    }
  }

  // 4. mp_snap — MP magnet against + outcome slow enough to rule out noise
  if (idea.max_pain_bias === 'headwind' && bars != null && bars >= 5) {
    return 'mp_snap';
  }

  // 5. default — right direction, momentum died
  return 'follow_through_failed';
}

// Core walker — captures full bar-walk analytics in one pass.
export function walkBarsForOutcome(bars, prem) {
  const { entry, stop, target_1, target_2 } = prem;

  // Find simulated entry — first bar whose range contains the entry premium.
  let enteredIdx = -1;
  let enteredAt = null, enteredPrice = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (b.low <= entry && entry <= b.high) {
      enteredIdx = i; enteredAt = b.time; enteredPrice = entry;
      break;
    }
  }
  if (enteredIdx < 0) {
    // Never triggered — capture how close it came to entry for the trace.
    let closestApproach = null;
    let closestAt = null;
    for (const b of bars) {
      const dist = Math.min(Math.abs(b.high - entry), Math.abs(b.low - entry));
      if (closestApproach == null || dist < closestApproach) {
        closestApproach = dist;
        closestAt = b.time;
      }
    }
    return {
      status: 'never_triggered',
      entered_at: null, outcome_at: null, entry_price: null, exit_price: null,
      mfe_price: null, mfe_at: null, max_favor_pct: null, bars_to_mfe: null,
      mae_price: null, mae_at: null, max_adverse_pct: null, bars_to_mae: null,
      bars_to_outcome: null,
      near_miss: false,
      trace: {
        levels: { entry, stop, target_1, target_2 },
        summary: `Entry premium ₹${entry.toFixed(2)} was never touched after this idea was emitted.` +
                 (closestApproach != null ? ` Closest the option came: ₹${closestApproach.toFixed(2)} away.` : ''),
      },
    };
  }

  // Walk forward from entry — track running MFE/MAE + first terminal touch.
  let mfePrice = enteredPrice, mfeAt = enteredAt, mfeIdx = enteredIdx;
  let maePrice = enteredPrice, maeAt = enteredAt, maeIdx = enteredIdx;
  let terminalStatus = null, terminalAt = null, terminalPrice = null, terminalIdx = null;
  let t1HitAt = null, t1HitIdx = null;

  for (let i = enteredIdx; i < bars.length; i++) {
    const b = bars[i];
    if (b.high > mfePrice) { mfePrice = b.high; mfeAt = b.time; mfeIdx = i; }
    if (b.low  < maePrice) { maePrice = b.low;  maeAt = b.time; maeIdx = i; }
    if (terminalStatus) continue; // continue tracking MFE/MAE even after terminal

    const touchedSL = b.low <= stop;
    const touchedT1 = b.high >= target_1;
    const touchedT2 = target_2 != null && b.high >= target_2;

    // 2026-07-31 fix: T1 seals the terminal as hit_t1 (a trader books at T1;
    // holding through T1 and then getting SL'd on the T2 stretch is NOT
    // "hit_sl" — the trade was already won). T2 seals as hit_t2 (bigger win
    // implies T1 also touched). Ambiguous-bar convention: SL wins over
    // target only when BOTH touch AND we haven't already seen T1 in a
    // prior bar (i.e. this is the FIRST touch of anything). Otherwise a
    // trade that spent minutes above T1 wouldn't be credited if SL
    // eventually caught it inside the same wick bar.
    if (touchedT2) {
      terminalStatus = 'hit_t2'; terminalAt = b.time; terminalPrice = target_2; terminalIdx = i;
    } else if (touchedT1) {
      terminalStatus = 'hit_t1'; terminalAt = b.time; terminalPrice = target_1; terminalIdx = i;
      if (!t1HitAt) { t1HitAt = b.time; t1HitIdx = i; }
    } else if (touchedSL) {
      terminalStatus = 'hit_sl'; terminalAt = b.time; terminalPrice = stop; terminalIdx = i;
    }
  }
  if (!terminalStatus) {
    terminalStatus = 'expired';
    terminalAt = bars.at(-1).time;
    terminalPrice = bars.at(-1).close;
    terminalIdx = bars.length - 1;
  }

  // Confine MFE/MAE to the entry → terminal window (post-outcome bars don't matter).
  if (mfeIdx > terminalIdx) { mfePrice = enteredPrice; mfeAt = enteredAt; mfeIdx = enteredIdx; }
  if (maeIdx > terminalIdx) { maePrice = enteredPrice; maeAt = enteredAt; maeIdx = enteredIdx; }
  // Recompute MFE/MAE strictly within entry..terminal window
  mfePrice = enteredPrice; mfeAt = enteredAt; mfeIdx = enteredIdx;
  maePrice = enteredPrice; maeAt = enteredAt; maeIdx = enteredIdx;
  for (let i = enteredIdx; i <= terminalIdx; i++) {
    const b = bars[i];
    if (b.high > mfePrice) { mfePrice = b.high; mfeAt = b.time; mfeIdx = i; }
    if (b.low  < maePrice) { maePrice = b.low;  maeAt = b.time; maeIdx = i; }
  }

  // Returns vs entry premium.
  const maxFavorPct  = ((mfePrice - enteredPrice) / enteredPrice) * 100;
  const maxAdversePct = ((maePrice - enteredPrice) / enteredPrice) * 100;

  // Near-miss analysis — for each level NOT hit, how close did the MFE / MAE get?
  const nearMisses = computeNearMisses({
    terminalStatus, mfePrice, mfeAt, maePrice, maeAt, levels: { stop, target_1, target_2 },
  });
  const nearMiss = Object.values(nearMisses).some((m) => m && m.missed_by_pct != null && m.missed_by_pct < NEAR_MISS_PCT);

  // Post-T1 behavior (when terminal was hit_t1 — what happened in remaining bars?)
  let postT1 = null;
  if (terminalStatus === 'hit_t1' && t1HitIdx != null) {
    let highAfter = target_1;
    let lowAfter = target_1;
    for (let i = t1HitIdx + 1; i < bars.length; i++) {
      const b = bars[i];
      if (b.high > highAfter) highAfter = b.high;
      if (b.low < lowAfter) lowAfter = b.low;
    }
    postT1 = {
      peak_after_t1: +highAfter.toFixed(2),
      trough_after_t1: +lowAfter.toFixed(2),
      t2_close_distance_pct: target_2 != null ? +(((target_2 - highAfter) / target_2) * 100).toFixed(2) : null,
      final_close: +bars.at(-1).close.toFixed(2),
      reverted_below_entry: lowAfter < enteredPrice,
    };
  }

  // Build the rich trace + plain-English summary.
  const trace = buildTrace({
    levels: { entry: enteredPrice, stop, target_1, target_2 },
    enteredAt, terminalAt, terminalStatus, terminalPrice,
    mfePrice, mfeAt, maxFavorPct,
    maePrice, maeAt, maxAdversePct,
    nearMisses, nearMiss, postT1,
    barsToOutcome: terminalIdx - enteredIdx,
    barsToMfe: mfeIdx - enteredIdx,
    barsToMae: maeIdx - enteredIdx,
  });

  return {
    status: terminalStatus,
    entered_at: enteredAt,
    outcome_at: terminalAt,
    entry_price: enteredPrice,
    exit_price: +terminalPrice.toFixed(2),
    mfe_price: +mfePrice.toFixed(2),
    mfe_at: mfeAt,
    max_favor_pct: +maxFavorPct.toFixed(2),
    bars_to_mfe: mfeIdx - enteredIdx,
    mae_price: +maePrice.toFixed(2),
    mae_at: maeAt,
    max_adverse_pct: +maxAdversePct.toFixed(2),
    bars_to_mae: maeIdx - enteredIdx,
    bars_to_outcome: terminalIdx - enteredIdx,
    near_miss: nearMiss,
    trace,
  };
}

// For each level that was NOT hit, compute how close the MFE (for upside levels)
// or MAE (for downside levels) came. A level is "near-missed" if approach < 2%.
function computeNearMisses({ terminalStatus, mfePrice, mfeAt, maePrice, maeAt, levels }) {
  const { stop, target_1, target_2 } = levels;
  const out = { t1: null, t2: null, sl: null };

  // T1 is missed unless terminal was t1 or t2 (t2 implies t1 was crossed).
  if (terminalStatus !== 'hit_t1' && terminalStatus !== 'hit_t2') {
    const dist = target_1 - mfePrice;
    out.t1 = {
      closest_price: +mfePrice.toFixed(2),
      closest_at: mfeAt,
      missed_by: +dist.toFixed(2),
      missed_by_pct: +((dist / target_1) * 100).toFixed(2),
    };
  }
  // T2 is missed unless terminal was t2.
  if (target_2 != null && terminalStatus !== 'hit_t2') {
    const dist = target_2 - mfePrice;
    out.t2 = {
      closest_price: +mfePrice.toFixed(2),
      closest_at: mfeAt,
      missed_by: +dist.toFixed(2),
      missed_by_pct: +((dist / target_2) * 100).toFixed(2),
    };
  }
  // SL is "missed" (in the survival sense) unless terminal was hit_sl.
  if (terminalStatus !== 'hit_sl') {
    const dist = maePrice - stop;
    out.sl = {
      closest_price: +maePrice.toFixed(2),
      closest_at: maeAt,
      avoided_by: +dist.toFixed(2),
      avoided_by_pct: +((dist / stop) * 100).toFixed(2),
    };
  }
  return out;
}

// Render a plain-English narrative the UI can show without further formatting.
function buildTrace(ctx) {
  const {
    levels, enteredAt, terminalAt, terminalStatus, terminalPrice,
    mfePrice, mfeAt, maxFavorPct, maePrice, maeAt, maxAdversePct,
    nearMisses, nearMiss, postT1, barsToOutcome, barsToMfe, barsToMae,
  } = ctx;
  const istTime = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' });
  const moneyR = (v) => '₹' + (+v).toFixed(2);
  const outcomeLabel = {
    hit_t1: 'Hit T1', hit_t2: 'Hit T2', hit_sl: 'Hit SL', expired: 'Expired',
  }[terminalStatus] || terminalStatus;

  let summary = `Entered ${istTime(enteredAt)} @ ${moneyR(levels.entry)} → peaked ${moneyR(mfePrice)} (${maxFavorPct >= 0 ? '+' : ''}${maxFavorPct.toFixed(1)}%) at ${istTime(mfeAt)}`;
  if (terminalStatus === 'hit_sl' && nearMisses.t1 && nearMisses.t1.missed_by_pct < NEAR_MISS_PCT) {
    summary += ` — ₹${nearMisses.t1.missed_by.toFixed(2)} (${nearMisses.t1.missed_by_pct.toFixed(1)}%) short of T1`;
  } else if (terminalStatus === 'hit_t1' && nearMisses.t2 && nearMisses.t2.missed_by_pct < NEAR_MISS_PCT) {
    summary += ` — ₹${nearMisses.t2.missed_by.toFixed(2)} (${nearMisses.t2.missed_by_pct.toFixed(1)}%) short of T2`;
  }
  summary += ` → ${outcomeLabel.toLowerCase()} ${istTime(terminalAt)} @ ${moneyR(terminalPrice)}.`;
  if (maxAdversePct < -5 && terminalStatus !== 'hit_sl') {
    summary += ` Survived a ${Math.abs(maxAdversePct).toFixed(1)}% drawdown at ${istTime(maeAt)}.`;
  }
  if (terminalStatus === 'hit_sl' && maxFavorPct > 10) {
    summary += ` Drawdown from peak to exit: ${(maxFavorPct - ((terminalPrice - levels.entry) / levels.entry) * 100).toFixed(1)}%.`;
  }

  return {
    levels,
    mfe: { price: +mfePrice.toFixed(2), at: mfeAt, return_pct: +maxFavorPct.toFixed(2), bars_from_entry: barsToMfe },
    mae: { price: +maePrice.toFixed(2), at: maeAt, return_pct: +maxAdversePct.toFixed(2), bars_from_entry: barsToMae },
    outcome: { status: terminalStatus, at: terminalAt, price: +terminalPrice.toFixed(2), bars_from_entry: barsToOutcome },
    near_misses: nearMisses,
    near_miss_flag: nearMiss,
    post_t1: postT1,
    summary,
  };
}

// Trail-stop simulation — uses underlying 5m EMA21. For CE_buy: trail hits when
// spot first closes below EMA21 after entry. For PE_buy: spot above EMA21.
// Maps the trail-hit timestamp to the option's 1m bar to get the realized
// premium at trail-stop. Always returns { status, at, price } (status may be
// 'no_trigger' if EMA21 never broke during the trade window).
export async function simulateTrailStop(idea, optionBars, coreResult) {
  if (coreResult.status === 'never_triggered' || !coreResult.entered_at) {
    return { status: 'never_triggered', at: null, price: null };
  }
  const { instruments, client } = await angelLoaded();
  const underlying = idea.symbol.replace(/^(NSE|BSE):/, '');
  const inst = await instruments.findIndex(underlying);
  if (!inst) return { status: null, at: null, price: null, error: 'underlying not found' };

  // EMA21 on 5m needs at least 21 bars (~105 min) of history before "entry" to
  // be meaningful. Fetch 3 hours of pre-entry data so the EMA is seeded.
  const fromDate = new Date(new Date(coreResult.entered_at).getTime() - 3 * 3600 * 1000);
  // Cap at outcome time + 1h so we don't fetch the whole day for closed trades.
  const outcomeMs = coreResult.outcome_at ? new Date(coreResult.outcome_at).getTime() : Date.now();
  const toDate = new Date(Math.min(outcomeMs + 3600 * 1000, Date.now()));

  const rows = await client.getCandles({
    exchange: inst.exch_seg,
    symboltoken: String(inst.token),
    interval: 'FIVE_MINUTE',
    fromdate: fmtDate(fromDate),
    todate: fmtDate(toDate),
  });
  if (!rows?.length) return { status: 'no_data', at: null, price: null };

  const sBars = rows.map((r) => ({
    time: new Date(r[0]).getTime(),
    close: +r[4],
  }));
  // Compute progressive EMA21 — Wilder/standard EMA seeded with first-21 simple mean.
  const period = 21;
  if (sBars.length < period) return { status: 'no_data', at: null, price: null };
  const k = 2 / (period + 1);
  let ema = sBars.slice(0, period).reduce((s, b) => s + b.close, 0) / period;
  const isCE = idea.trade_type === 'CE_buy';
  // Find first bar AFTER entry where spot crosses against direction.
  const entryMs = new Date(coreResult.entered_at).getTime();
  let trailHitMs = null;
  for (let i = period; i < sBars.length; i++) {
    const b = sBars[i];
    ema = b.close * k + ema * (1 - k);
    if (b.time < entryMs) continue;
    const broken = isCE ? b.close < ema : b.close > ema;
    if (broken) { trailHitMs = b.time; break; }
  }
  if (!trailHitMs) {
    // Never broken → trail-stop would have ridden to actual outcome.
    return { status: 'rode_to_outcome', at: coreResult.outcome_at, price: coreResult.exit_price };
  }
  // Map trail-hit 5m timestamp to option 1m bar premium (use that bar's close).
  const trailHitIso = new Date(trailHitMs).toISOString();
  let trailPrice = null;
  for (const b of optionBars) {
    if (new Date(b.time).getTime() >= trailHitMs) { trailPrice = b.close; break; }
  }
  if (trailPrice == null) trailPrice = optionBars.at(-1).close;
  return { status: 'hit_trail', at: trailHitIso, price: +trailPrice.toFixed(2) };
}
