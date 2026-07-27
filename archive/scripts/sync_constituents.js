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

const result = { trigger, startedAt: new Date().toISOString(), perIndex: {}, status: 'ok', error: null };

try {
  for (const u of UNDERLYINGS) {
    const built = await buildConstituents(u);
    const symbols = built.constituents.map((c) => c.symbol);
    const asOf = built.asOf; // ISO date string from seed
    let inserted = 0;
    for (const c of built.constituents) {
      await pool.query(UPSERT_SQL, [
        u, c.symbol, c.company_name, c.industry, c.sector, c.isin,
        c.angel_token, c.angel_exch, c.weight_pct, c.weight_rank, asOf,
      ]);
      // Snapshot for history.
      await pool.query(
        `INSERT INTO constituent_weights_history (underlying, symbol, weight_pct, weight_rank) VALUES ($1,$2,$3,$4)`,
        [u, c.symbol, c.weight_pct, c.weight_rank],
      );
      inserted++;
    }
    // Mark any rows not in the fresh list as inactive (likely removed at rebalance).
    const r = await pool.query(
      `UPDATE index_constituents SET active = FALSE, updated_at = now()
        WHERE underlying = $1 AND symbol <> ALL($2::text[]) AND active = TRUE`,
      [u, symbols],
    );
    const noToken = built.constituents.filter((c) => !c.angel_token).length;
    result.perIndex[u] = { count: built.constituents.length, deactivated: r.rowCount, missingAngelToken: noToken };
    console.log(`[constituents] ${u}: ${inserted} upserted, ${r.rowCount} deactivated, ${noToken} without Angel token`);
  }
} catch (e) {
  result.status = 'error';
  result.error = e.message;
  console.error('[constituents] sync failed:', e.message);
} finally {
  result.finishedAt = new Date().toISOString();
  console.log(JSON.stringify(result, null, 2));
  await close();
}

process.exit(result.status === 'ok' ? 0 : 1);
