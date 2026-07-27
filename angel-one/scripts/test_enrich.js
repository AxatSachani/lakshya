#!/usr/bin/env node
// Synthetic test of the enrichment pipeline against current live market.
import 'dotenv/config';
import { enrichIdea } from '../src/enrich.js';

(async () => {
  const fakeIdea = {
    symbol: process.argv[2] || 'NSE:NIFTY',
    trade_type: process.argv[3] || 'CE_buy',
    direction: 'BULLISH',
    spot: 0, time: new Date().toISOString(),
    confidence: 'Medium',
    entry_zone: [0, 0], stop: 0, target_1: 0, target_2: 0, risk_points: 0,
    invalidation: 'synthetic',
    reasoning: ['(synthetic test)'],
    warnings: [],
  };

  console.log(`Enriching synthetic ${fakeIdea.trade_type} for ${fakeIdea.symbol}…\n`);
  const enriched = await enrichIdea(fakeIdea);
  const e = enriched.enrichment;
  if (e?.error) { console.log('ERROR:', e.error); process.exit(1); }
  console.log('Underlying    :', e.underlying);
  console.log('Expiry        :', e.expiry);
  console.log('Spot          :', e.spot);
  console.log('ATM           :', e.atm);
  console.log('Picked strike :', e.pickedStrike);
  console.log('Leg:');
  console.log('  Symbol      :', e.leg?.symbol);
  console.log('  LTP         :', e.leg?.ltp);
  console.log('  Delta       :', e.leg?.delta);
  console.log('  Theta       :', e.leg?.theta, `(~${e.thetaPctPerDay}%/day of premium)`);
  console.log('  IV          :', e.leg?.iv);
  console.log('  OI          :', e.leg?.oi?.toLocaleString());
  console.log('IV regime     :', e.ivRegime.label, `(ATM IV ${e.ivRegime.atmIV})`);
  console.log('Max Pain      :', e.maxPain.strike, `(${e.maxPain.bias})`);
  console.log('PCR           :', e.pcr.value, `(${e.pcr.bias})`);
  console.log('Confidence    :', enriched.confidence, '(was ' + fakeIdea.confidence + ')');
  console.log('\nAdjustments:');
  for (const a of e.confidenceAdjustments) console.log('  •', a);
})().catch((e) => { console.error('FAIL:', e.message); console.error(e.stack); process.exit(1); });
