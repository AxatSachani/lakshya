// Sync NIFTY / BANKNIFTY / SENSEX constituent lists + weights into Postgres.
// Run nightly via LaunchAgent or on-demand.
//
// Flow:
//   1. Build merged list (live NSE CSV + seed weights + Angel tokens) per index.
//   2. Upsert into index_constituents.
//   3. Mark missing rows inactive (corporate actions, removals).
//   4. Snapshot weights into constituent_weights_history for audit.

import dotenv from 'dotenv';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, close } from '../src/pool.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Load angel-one/.env too — constituents.js needs it for instruments cache.
dotenv.config({ path: join(__dirname, '..', '..', 'angel-one', '.env') });
const { buildConstituents } = await import('../../angel-one/src/constituents.js');

const UNDERLYINGS = ['NIFTY', 'BANKNIFTY', 'SENSEX'];
const trigger = process.argv.includes('--cron') ? 'cron' : 'manual';

const UPSERT_SQL = `
INSERT INTO index_constituents (
  underlying, symbol, company_name, industry, sector, isin,
  angel_token, angel_exch, weight_pct, weight_rank, weight_as_of,
  active, updated_at
) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,TRUE, now())
ON CONFLICT (underlying, symbol) DO UPDATE SET
  company_name = COALESCE(EXCLUDED.company_name, index_constituents.company_name),
  industry     = COALESCE(EXCLUDED.industry,     index_constituents.industry),
  sector       = COALESCE(EXCLUDED.sector,       index_constituents.sector),
  isin         = COALESCE(EXCLUDED.isin,         index_constituents.isin),
  angel_token  = COALESCE(EXCLUDED.angel_token,  index_constituents.angel_token),
  angel_exch   = COALESCE(EXCLUDED.angel_exch,   index_constituents.angel_exch),
  weight_pct   = EXCLUDED.weight_pct,
  weight_rank  = EXCLUDED.weight_rank,
  weight_as_of = EXCLUDED.weight_as_of,
  active       = TRUE,
  updated_at   = now()
`;

const result = { trigger, startedAt: new Date().toISOString(), perIndex: {}, status: 'ok', error: null, attempts: 0 };

// M1 audit fix: exponential-backoff retry for network failures.
// Constituents agent runs after system wake / on cron; DNS or Angel API can
// still be unreachable for the first few minutes. Rather than exit(1)
// (LaunchAgent marks agent failed), retry inside the process. Only counts
// against the network-error category; a schema/permission error fails fast.
const BACKOFF_DELAYS_MS = [
  60 * 1000,        // 1 min
  5 * 60 * 1000,    // 5 min
  15 * 60 * 1000,   // 15 min
  60 * 60 * 1000,   // 60 min
];
const NETWORK_ERR_PATTERNS = [
  /ENOTFOUND/i, /ECONNRESET/i, /ETIMEDOUT/i, /EAI_AGAIN/i,
  /stream has been aborted/i, /fetch failed/i, /getaddrinfo/i,
  /socket hang up/i, /network is unreachable/i,
];
const isNetworkErr = (e) => NETWORK_ERR_PATTERNS.some((rx) => rx.test(e.message || ''));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function syncOnce() {
  for (const u of UNDERLYINGS) {
    const built = await buildConstituents(u);
    const symbols = built.constituents.map((c) => c.symbol);
    const asOf = built.asOf;
    let inserted = 0;
    for (const c of built.constituents) {
      await pool.query(UPSERT_SQL, [
        u, c.symbol, c.company_name, c.industry, c.sector, c.isin,
        c.angel_token, c.angel_exch, c.weight_pct, c.weight_rank, asOf,
      ]);
      await pool.query(
        `INSERT INTO constituent_weights_history (underlying, symbol, weight_pct, weight_rank) VALUES ($1,$2,$3,$4)`,
        [u, c.symbol, c.weight_pct, c.weight_rank],
      );
      inserted++;
    }
    const r = await pool.query(
      `UPDATE index_constituents SET active = FALSE, updated_at = now()
        WHERE underlying = $1 AND symbol <> ALL($2::text[]) AND active = TRUE`,
      [u, symbols],
    );
    const noToken = built.constituents.filter((c) => !c.angel_token).length;
    result.perIndex[u] = { count: built.constituents.length, deactivated: r.rowCount, missingAngelToken: noToken };
    console.log(`[constituents] ${u}: ${inserted} upserted, ${r.rowCount} deactivated, ${noToken} without Angel token`);
  }
}

try {
  const MAX_ATTEMPTS = BACKOFF_DELAYS_MS.length + 1;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    result.attempts = attempt;
    try {
      await syncOnce();
      break; // success
    } catch (e) {
      if (attempt >= MAX_ATTEMPTS || !isNetworkErr(e)) throw e;
      const nextDelay = BACKOFF_DELAYS_MS[attempt - 1];
      const mins = Math.round(nextDelay / 60000);
      console.warn(`[constituents] attempt ${attempt}/${MAX_ATTEMPTS} failed (${e.message}) — retrying in ${mins}m`);
      await sleep(nextDelay);
    }
  }
} catch (e) {
  result.status = 'error';
  result.error = e.message;
  console.error(`[constituents] sync FAILED after ${result.attempts} attempt(s):`, e.message);
  // Cached fallback: if a prior successful snapshot exists in Postgres,
  // downstream (breadth.js) will still read the last-known constituents.
  // We just log and exit non-zero so the LaunchAgent surfaces the failure.
} finally {
  result.finishedAt = new Date().toISOString();
  console.log(JSON.stringify(result, null, 2));
  await close();
}

process.exit(result.status === 'ok' ? 0 : 1);
