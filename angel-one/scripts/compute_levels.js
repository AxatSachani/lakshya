#!/usr/bin/env node
// Nightly job: compute prior-day levels (PDH/PDL/POC/VAH/VAL + naked_poc)
// for each configured underlying and persist to `daily_levels`.
//
// Runs post-close (16:00 IST) via LaunchAgent com.tradingflow.levels.

import { config as dotenv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv({ path: join(__dirname, '..', '.env') });

import { computeAndSavePriorDayLevels } from '../src/dailyLevels.js';

const UNDERLYINGS = ['NIFTY', 'BANKNIFTY', 'SENSEX'];

async function main() {
  console.log(`[levels] starting nightly compute for ${UNDERLYINGS.join(', ')}`);
  for (const u of UNDERLYINGS) {
    try {
      const res = await computeAndSavePriorDayLevels(u);
      if (res.skipped) {
        console.log(`[levels] ${u}: skipped (${res.reason})`);
      } else {
        const r = res.row;
        console.log(`[levels] ${u} → PDH ${r.pdh}  PDL ${r.pdl}  POC ${r.poc}  VAH ${r.vah}  VAL ${r.val}  (naked ${r.naked_poc?.length || 0})`);
      }
    } catch (e) {
      console.error(`[levels] ${u} FAILED: ${e.message}`);
    }
    // Angel candle rate limit — ~1.5 RPS
    await new Promise((r) => setTimeout(r, 800));
  }
  console.log('[levels] done');
}

main().catch((e) => { console.error('[levels] FATAL', e); process.exit(1); });
