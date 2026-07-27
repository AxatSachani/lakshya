#!/usr/bin/env node
import { buildChain } from '../src/optionChain.js';

(async () => {
  const args = process.argv.slice(2);
  const underlying = args[0] || 'NIFTY';
  console.log(`Building chain for ${underlying} (nearest expiry, ±20 strikes)…\n`);
  const chain = await buildChain({ underlying, strikeWindow: 12 });

  console.log(`Underlying : ${chain.underlying}`);
  console.log(`Expiry     : ${chain.expiry}`);
  console.log(`Spot       : ${chain.spot}`);
  console.log(`ATM strike : ${chain.atm}`);
  console.log(`Max Pain   : ${chain.analytics.maxPain.strike}  (${chain.spot < chain.analytics.maxPain.strike ? 'above spot → CE tailwind' : 'below spot → PE tailwind'})`);
  console.log(`PCR        : ${chain.analytics.pcr.pcr}  (CE OI ${chain.analytics.pcr.ceOI.toLocaleString()}  PE OI ${chain.analytics.pcr.peOI.toLocaleString()})`);
  console.log(`ATM IV     : ${chain.analytics.ivRegime.atmIV}  → ${chain.analytics.ivRegime.label}`);
  console.log();
  console.log(' Strike  |   CE LTP  CE OI(L) CE Δ  CE IV |   PE LTP  PE OI(L) PE Δ  PE IV');
  console.log('---------|-----------------------------------|------------------------------');
  for (const r of chain.rows) {
    const ce = r.CE || {}, pe = r.PE || {};
    const mark = r.strike === chain.atm ? '★' : ' ';
    console.log(
      `${mark}${String(r.strike).padStart(7)} |` +
      ` ${String(ce.ltp ?? '-').padStart(8)} ${String(((ce.oi || 0) / 100000).toFixed(1)).padStart(7)} ${String(ce.delta?.toFixed(2) ?? '-').padStart(5)} ${String(ce.iv?.toFixed(1) ?? '-').padStart(5)} |` +
      ` ${String(pe.ltp ?? '-').padStart(8)} ${String(((pe.oi || 0) / 100000).toFixed(1)).padStart(7)} ${String(pe.delta?.toFixed(2) ?? '-').padStart(5)} ${String(pe.iv?.toFixed(1) ?? '-').padStart(5)}`
    );
  }
})().catch((e) => { console.error('FAIL:', e.message); console.error(e.stack); process.exit(1); });
