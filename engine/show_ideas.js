#!/usr/bin/env node
// Render the latest enriched ideas file as a human-readable report.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const IDEAS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'ideas');

function latest(dir) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  if (!files.length) return null;
  files.sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs);
  return join(dir, files[0]);
}

const path = latest(IDEAS_DIR);
if (!path) { console.log('No ideas file yet. Run intraday_scan.js first.'); process.exit(0); }

const { time, ideas } = JSON.parse(readFileSync(path, 'utf8'));
console.log(`Ideas snapshot: ${path}`);
console.log(`Generated at  : ${time}`);
console.log(`Count         : ${ideas.length}\n`);

for (const i of ideas) {
  const arrow = i.trade_type === 'CE_buy' ? '🟢' : '🔴';
  const e = i.enrichment || {};
  console.log(`${arrow} ${i.symbol} — ${i.trade_type}  [confidence: ${i.confidence}]`);
  console.log(`   Spot: ${i.spot}   Stop: ${i.stop}   T1: ${i.target_1}   T2: ${i.target_2}   Risk: ${i.risk_points} pts`);
  if (e.leg) {
    console.log(`   Strike  : ${e.leg.symbol}  @ ₹${e.leg.ltp}`);
    console.log(`   Greeks  : Δ${e.leg.delta?.toFixed(2)}  θ${e.leg.theta?.toFixed(1)} (~${e.thetaPctPerDay}%/day)  IV${e.leg.iv?.toFixed(1)}  OI${(e.leg.oi/100000).toFixed(1)}L`);
    console.log(`   Regime  : IV ${e.ivRegime.label} (${e.ivRegime.atmIV})  |  Max Pain ${e.maxPain.strike} (${e.maxPain.bias})  |  PCR ${e.pcr.value} (${e.pcr.bias})`);
  } else if (e.error) {
    console.log(`   ⚠️ Enrichment unavailable: ${e.error}`);
  }
  console.log(`   Why:`);
  for (const r of i.reasoning) console.log(`     • ${r}`);
  if (e.confidenceAdjustments?.length) {
    console.log(`   Options context:`);
    for (const a of e.confidenceAdjustments) console.log(`     • ${a}`);
  }
  if (i.warnings?.length) {
    console.log(`   ⚠️  Manual checks:`);
    for (const w of i.warnings) console.log(`     • ${w}`);
  }
  console.log(`   Invalidation: ${i.invalidation}\n`);
}
