#!/usr/bin/env node
import { ensureInstruments, loadInstruments, findIndex, findOptionsFor, nearestExpiry } from '../src/instruments.js';

(async () => {
  const path = await ensureInstruments({ force: true });
  const list = await loadInstruments();
  console.log(`Total scrips: ${list.length}`);
  console.log(`Cache path : ${path}\n`);

  for (const idx of ['NIFTY', 'BANKNIFTY', 'SENSEX', 'INDIAVIX']) {
    const r = await findIndex(idx);
    if (r) console.log(`${idx.padEnd(10)}  ${r.exch_seg}  token=${r.token}  symbol=${r.symbol}`);
    else console.log(`${idx.padEnd(10)}  NOT FOUND`);
  }

  console.log('\nNearest expiries:');
  for (const u of ['NIFTY', 'BANKNIFTY', 'SENSEX']) {
    const exp = await nearestExpiry(u);
    const opts = exp ? await findOptionsFor(u, exp) : [];
    console.log(`  ${u.padEnd(10)} expiry=${exp}  options=${opts.length}`);
  }
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
