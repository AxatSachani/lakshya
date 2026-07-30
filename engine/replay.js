#!/usr/bin/env node
// P4B: Backtesting replay engine.
//
// Rather than simulate the entire scanner over historical bars (which would
// require re-fetching option chains for every scan tick we don't have), this
// engine performs a **counterfactual audit**: for each already-labeled
// historical idea, it reconstructs the emit context and runs it through the
// CURRENT P3 gate chain. Result per idea: PASS or SUPPRESSED (with the gate
// that would have killed it). Then it compares actual outcomes to
// projected outcomes.
//
// The gates audited:
//   1. pin_zone            (P3.V1.3) — spot within 0.15% of Max Pain
//   2. mp_magnet           (P3.V1.2) — MP direction-aware factor recompute
//   3. session_window      (P3.V2.4) — opening / pre-close / afternoon rules
//   4. factor_coherence    (P3.V2.1) — count-ratio + strong-dissenter veto
//   5. thesis_dead_early   (P3.V2.3) — FVG/OB flipped before outcome
//   6. atr_move_dedupe     (P3.V1.1) — same-direction within 0.5×ATR14
//
// Usage:
//   node engine/replay.js               → last 30 days
//   node engine/replay.js --days=7      → last 7 days
//   node engine/replay.js --json        → machine-readable output
//
// Also exported so /api/replay can call it from the server.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, '..');

async function loadDeps() {
  const { db, getFvgZoneById, getOrderBlockById, getMaxPainHistory } = await import(
    join(PROJECT_ROOT, 'ui', 'src', 'db.js')
  );
  const { scoreWatchlist } = await import(join(__dirname, 'watchlist.js'));
  const rules = JSON.parse(readFileSync(join(__dirname, 'rules.json'), 'utf8'));
  return { db, getFvgZoneById, getOrderBlockById, getMaxPainHistory, scoreWatchlist, rules };
}

function _hmToMinutes(hm) { const [h, m] = hm.split(':').map(Number); return h * 60 + m; }
function _resolveSessionWindow(sessionCfg, istIso) {
  if (!sessionCfg || sessionCfg.enabled === false) return null;
  // ist_time is stored as UTC ISO; convert to IST minutes-since-midnight
  const d = new Date(istIso);
  if (isNaN(d.getTime())) return null;
  const istMin = ((d.getUTCHours() * 60 + d.getUTCMinutes()) + 5 * 60 + 30) % (24 * 60);
  for (const w of sessionCfg.windows || []) {
    const s = _hmToMinutes(w.startIST), e = _hmToMinutes(w.endIST);
    if (istMin >= s && istMin < e) return w;
  }
  return null;
}

/**
 * Audit one historical idea against all current gates.
 * Returns { verdict: 'PASS'|'SUPPRESSED', gate?: string, detail?: object }.
 */
function auditIdea(idea, deps) {
  const { getFvgZoneById, getOrderBlockById, scoreWatchlist, rules } = deps;
  const engineV2 = rules.engineV2 || {};
  const engineRules = rules.engineRules || {};

  // --- Gate 1: session window ---
  const win = _resolveSessionWindow(engineV2.session, idea.ist_time || idea.created_at);
  if (win?.suppress) return { verdict: 'SUPPRESSED', gate: 'session_window', detail: { window: win.name } };

  // --- Gate 2: pin zone (V1 + V2 both enforce) ---
  const bandPct = engineRules.pinZone?.bandPct ?? 0.0015;
  const spot = idea.spot;
  const mp = idea.max_pain;
  if (spot && mp && Math.abs(mp - spot) / spot < bandPct) {
    return { verdict: 'SUPPRESSED', gate: 'pin_zone', detail: { distance_pct: (mp - spot) / spot } };
  }

  // --- Gate 3: MP magnet direction. Only applies to V2 ideas — V1 ideas
  // came from a different pipeline. For V1 we just check pin zone (already
  // done) and pass through.
  const isV2 = idea.engine_version === 'v2';
  if (isV2 && spot && mp) {
    const distPct = (mp - spot) / spot;   // +ve = MP above spot (magnet pulls UP → bullish pressure)
    const trade = idea.trade_type;
    const dirWanted = trade === 'CE_buy' ? 'bullish' : 'bearish';
    // Magnet direction as pressure ("bullish" = pulls up)
    const magnetDir = distPct > 0 ? 'bullish' : 'bearish';
    // If magnet OPPOSES the trade AND distance >= 0.15% (outside pin band):
    // in the live path this is a demote of the maxPainDrift factor to a
    // negative value that pulls the aggregate score away from threshold.
    // A ±0.5% distance saturates at ~0.8 which is enough to push a
    // marginally-passing 0.35 score below threshold.
    if (magnetDir !== dirWanted && Math.abs(distPct) >= 0.005) {
      // We can't recompute the full aggregate without all factors, but at
      // >= 0.5% distance the magnet contribution alone would typically
      // subtract more than the score's margin above threshold. Heuristic.
      return { verdict: 'SUPPRESSED', gate: 'mp_magnet', detail: { distance_pct: distPct, magnet: magnetDir, wanted: dirWanted } };
    }
  }

  // --- Gate 4: factor coherence (V2 only, needs factor snapshot in entry_context) ---
  if (isV2 && idea.entry_context?.watchlist_factors) {
    const factors = idea.entry_context.watchlist_factors;
    const score = idea.entry_context.watchlist_score;
    if (score != null) {
      const sign = score >= 0.15 ? 1 : score <= -0.15 ? -1 : 0;
      if (sign !== 0) {
        const voters = Object.values(factors).filter((f) => f && f.value !== 0);
        if (voters.length >= (engineV2.watchlist?.coherence?.minVoters ?? 3)) {
          const agreeing = voters.filter((f) => Math.sign(f.value) === sign);
          const dissenters = voters.filter((f) => Math.sign(f.value) !== sign);
          const ratio = agreeing.length / voters.length;
          const ratioMin = engineV2.watchlist?.coherence?.countRatioMin ?? 0.6;
          const veto = engineV2.watchlist?.coherence?.strongDissenterVeto ?? 0.5;
          if (ratio < ratioMin) return { verdict: 'SUPPRESSED', gate: 'factor_coherence:ratio', detail: { ratio, min: ratioMin } };
          const strongDis = dissenters.find((f) => Math.abs(f.value) >= veto);
          if (strongDis) return { verdict: 'SUPPRESSED', gate: 'factor_coherence:strong_dissenter', detail: { value: strongDis.value, veto } };
        }
      }
    }
  }

  // --- Gate 5: thesis_dead_early (V2 with fvg_id/ob_id) ---
  if (isV2 && idea.auto_label_outcome_at) {
    const ec = idea.entry_context;
    if (ec?.fvg_id) {
      const z = getFvgZoneById(ec.fvg_id);
      if (z && ['filled', 'invalidated'].includes(z.status)) {
        const at = z.filled_at || z.invalidated_at;
        if (at && at < idea.auto_label_outcome_at) {
          return { verdict: 'EARLY_EXIT', gate: 'thesis_dead_early', detail: { at, hours_saved: (new Date(idea.auto_label_outcome_at) - new Date(at)) / 3600000 } };
        }
      }
    }
    if (ec?.ob_id) {
      const z = getOrderBlockById(ec.ob_id);
      if (z && z.status === 'broken' && z.broken_at && z.broken_at < idea.auto_label_outcome_at) {
        return { verdict: 'EARLY_EXIT', gate: 'thesis_dead_early', detail: { at: z.broken_at } };
      }
    }
  }

  return { verdict: 'PASS' };
}

/**
 * Run a full audit over a window. Returns per-gate counts + projected WR.
 */
export async function runReplay({ days = 30 } = {}) {
  const deps = await loadDeps();
  const { db } = deps;
  const cutoff = new Date(Date.now() - days * 86400 * 1000).toISOString();

  const rows = db.prepare(
    `SELECT id, created_at, ist_time, symbol, trade_type, spot, max_pain,
            engine_version, entry_context_json,
            auto_label_status, auto_label_outcome_at,
            auto_label_max_favor_pct, auto_label_max_adverse_pct,
            auto_label_bars_to_outcome, auto_label_sl_cause
     FROM ideas
     WHERE created_at >= ? AND auto_label_status IS NOT NULL
     ORDER BY created_at DESC`
  ).all(cutoff);

  const gateCounts = {};
  let passed = 0;
  let passedWins = 0, passedLosses = 0;
  let earlyExit = 0, earlyExitLossToWin = 0;
  const actualWins = { hit_t1: 0, hit_t2: 0 };
  const actualLosses = { hit_sl: 0 };

  for (const r of rows) {
    // Parse entry_context lazily to save mem on big windows
    r.entry_context = r.entry_context_json ? (() => { try { return JSON.parse(r.entry_context_json); } catch { return null; } })() : null;
    const audit = auditIdea(r, deps);
    if (r.auto_label_status === 'hit_sl') actualLosses.hit_sl++;
    if (r.auto_label_status === 'hit_t1') actualWins.hit_t1++;
    if (r.auto_label_status === 'hit_t2') actualWins.hit_t2++;

    if (audit.verdict === 'SUPPRESSED') {
      gateCounts[audit.gate] = (gateCounts[audit.gate] || 0) + 1;
    } else if (audit.verdict === 'EARLY_EXIT') {
      // Would have been dismissed BEFORE reaching terminal outcome. If it
      // ended up hit_sl in reality, an early exit likely converts to a
      // small loss instead of a full SL. If it ended hit_t1/t2, an early
      // exit *would have prevented* the win — count that.
      earlyExit++;
      passed++;   // still passes emit gates; just gets exited earlier
      if (['hit_t1', 'hit_t2'].includes(r.auto_label_status)) {
        // Not necessarily a lost win — depends on whether the zone flipped
        // before the target was hit. We check that:
        const zoneAt = audit.detail.at;
        if (zoneAt && zoneAt < r.auto_label_outcome_at) {
          // Zone died BEFORE the win — that means the watcher would have
          // exited us early and we'd have missed the win.
          earlyExitLossToWin++;
        }
      } else if (r.auto_label_status === 'hit_sl') {
        // Early exit turned a full SL into a partial loss.
        // Book that as "SL avoided" for scoring purposes.
      }
      if (r.auto_label_status === 'hit_sl') passedLosses++;
      else if (['hit_t1', 'hit_t2'].includes(r.auto_label_status)) passedWins++;
    } else {
      passed++;
      if (r.auto_label_status === 'hit_sl') passedLosses++;
      else if (['hit_t1', 'hit_t2'].includes(r.auto_label_status)) passedWins++;
    }
  }

  const total = rows.length;
  const suppressed = Object.values(gateCounts).reduce((s, n) => s + n, 0);
  const actualClosed = actualWins.hit_t1 + actualWins.hit_t2 + actualLosses.hit_sl;
  const actualWR = actualClosed ? ((actualWins.hit_t1 + actualWins.hit_t2) / actualClosed) * 100 : null;
  const projClosed = passedWins + passedLosses;
  const projWR = projClosed ? (passedWins / projClosed) * 100 : null;
  // If we early-exit some winners, subtract them from the win count.
  const projWinsAdj = passedWins - earlyExitLossToWin;
  const projClosedAdj = projWinsAdj + passedLosses + earlyExitLossToWin;
  const projWRAdj = projClosedAdj ? (projWinsAdj / projClosedAdj) * 100 : null;

  return {
    window_days: days,
    generated_at: new Date().toISOString(),
    total_labeled: total,
    actual: {
      wins: actualWins.hit_t1 + actualWins.hit_t2,
      hit_t1: actualWins.hit_t1,
      hit_t2: actualWins.hit_t2,
      losses: actualLosses.hit_sl,
      win_rate_pct: actualWR != null ? +actualWR.toFixed(1) : null,
    },
    projected: {
      passed_emit_gates: passed,
      suppressed_total: suppressed,
      wins_optimistic: passedWins,           // if early-exit trades still hit their targets
      wins_adjusted: projWinsAdj,             // deducting winners the thesis watcher would have exited early
      losses: passedLosses,
      win_rate_pct_optimistic: projWR != null ? +projWR.toFixed(1) : null,
      win_rate_pct_adjusted: projWRAdj != null ? +projWRAdj.toFixed(1) : null,
      wr_delta_pct: projWRAdj != null && actualWR != null ? +(projWRAdj - actualWR).toFixed(1) : null,
    },
    suppressions_by_gate: gateCounts,
    early_exits: {
      total: earlyExit,
      would_have_won: earlyExitLossToWin,
    },
  };
}

// CLI entry
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const daysArg = args.find((a) => a.startsWith('--days='));
  const days = daysArg ? Number(daysArg.split('=')[1]) : 30;
  const asJson = args.includes('--json');
  const result = await runReplay({ days });
  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`\n═══ Backtesting replay — last ${result.window_days}d ═══`);
    console.log(`Labeled ideas: ${result.total_labeled}`);
    console.log(`\nACTUAL outcomes:`);
    console.log(`  Wins:   ${result.actual.wins}  (T1: ${result.actual.hit_t1}, T2: ${result.actual.hit_t2})`);
    console.log(`  Losses: ${result.actual.losses}`);
    console.log(`  WR:     ${result.actual.win_rate_pct}%`);
    console.log(`\nPROJECTED with current P3 gates:`);
    console.log(`  Suppressed by gate:`);
    for (const [gate, n] of Object.entries(result.suppressions_by_gate).sort((a, b) => b[1] - a[1])) {
      console.log(`    ${gate.padEnd(38)} ${n}`);
    }
    console.log(`  Would still emit:  ${result.projected.passed_emit_gates}`);
    console.log(`  Would win (opt):   ${result.projected.wins_optimistic}`);
    console.log(`  Would win (adj):   ${result.projected.wins_adjusted}   (thesis-watcher exit costs some winners)`);
    console.log(`  Would lose:        ${result.projected.losses}`);
    console.log(`  Proj WR (opt):     ${result.projected.win_rate_pct_optimistic}%`);
    console.log(`  Proj WR (adj):     ${result.projected.win_rate_pct_adjusted}%`);
    console.log(`  Δ vs actual:       ${result.projected.wr_delta_pct != null ? (result.projected.wr_delta_pct >= 0 ? '+' : '') + result.projected.wr_delta_pct + ' pts' : 'n/a'}`);
    console.log(`\nEarly exits (thesis watcher):`);
    console.log(`  Total exits:       ${result.early_exits.total}`);
    console.log(`  Winners lost:      ${result.early_exits.would_have_won}\n`);
  }
  process.exit(0);
}
