#!/usr/bin/env node
import { startStream, EXCH } from '../src/ws.js';
import { findIndex } from '../src/instruments.js';

(async () => {
  const symbols = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'INDIAVIX'];
  const tokensByExch = new Map();
  const lookup = {};
  for (const s of symbols) {
    const r = await findIndex(s);
    if (!r) continue;
    const ec = r.exch_seg === 'BSE' ? EXCH.bse_cm : EXCH.nse_cm;
    if (!tokensByExch.has(ec)) tokensByExch.set(ec, []);
    tokensByExch.get(ec).push(String(r.token));
    lookup[String(r.token)] = s;
  }
  const tokenList = [...tokensByExch.entries()].map(([exchangeType, tokens]) => ({ exchangeType, tokens }));
  console.log('Subscribing:', JSON.stringify(tokenList));

  let count = 0;
  const client = await startStream({
    subscriptions: [{ mode: 1, tokenList }],
    onOpen: () => console.log('[ws] connected'),
    onError: (e) => console.error('[ws] error', e.message),
    onTick: (t) => {
      const name = lookup[t.token] || t.token;
      count++;
      console.log(`[tick #${count}] ${name.padEnd(10)} ltp=${t.ltp} seq=${t.seq} ts=${new Date(t.ts).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}`);
      if (count >= 20) { console.log('20 ticks received — stopping'); client.stop(); process.exit(0); }
    },
  });

  setTimeout(() => { console.log('timeout — stopping'); client.stop(); process.exit(0); }, 30000);
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
