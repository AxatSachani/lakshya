#!/usr/bin/env node
import { findIndex } from '../src/instruments.js';
import { getLtp, getQuote } from '../src/client.js';

(async () => {
  for (const sym of ['NIFTY', 'BANKNIFTY', 'SENSEX']) {
    const r = await findIndex(sym);
    if (!r) { console.log(sym, 'NOT FOUND'); continue; }
    const ltp = await getLtp({ exchange: r.exch_seg, tradingsymbol: r.symbol, symboltoken: r.token });
    console.log(`${sym.padEnd(10)}  ltp=${ltp?.ltp}  open=${ltp?.open}  high=${ltp?.high}  low=${ltp?.low}  close=${ltp?.close}`);
  }

  console.log('\n--- Batch quote (FULL mode) ---');
  const tokensByExch = {
    NSE: ['26000', '26009'], // NIFTY, BANKNIFTY
    BSE: ['99919000'],       // SENSEX
  };
  const batch = await getQuote({ mode: 'FULL', exchangeTokens: tokensByExch });
  for (const item of batch?.fetched || []) {
    console.log(`  ${item.tradingSymbol.padEnd(12)} ${item.exchange}  ltp=${item.ltp}  oi=${item.opnInterest ?? '-'}  vol=${item.tradeVolume ?? '-'}`);
  }
  for (const item of batch?.unfetched || []) {
    console.log(`  UNFETCHED ${item.symbolToken} ${item.exchange}: ${item.message}`);
  }
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
