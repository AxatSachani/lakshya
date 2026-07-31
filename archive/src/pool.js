// Shared pg connection pool for archive code paths.
// Reads DATABASE_URL from archive/.env (loaded once at import).

import pg from 'pg';
import dotenv from 'dotenv';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, '..', '.env') });

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL missing — check archive/.env');
}

// Deserialize numeric/bigint OIDs as native JS numbers rather than strings.
// Without this, the history UI's IdeaTile crashes on .toFixed() because pg's
// default is to return NUMERIC (1700) and INT8 (20) as strings to preserve
// precision. Our idea prices/greeks/percentages fit in a Number safely
// (max ~1e5 with 2-4 decimals). If we ever store financial precision above
// 2^53, revisit — but for options premia and Greeks we are nowhere close.
pg.types.setTypeParser(1700, (v) => (v == null ? null : parseFloat(v))); // NUMERIC/DECIMAL
pg.types.setTypeParser(20,   (v) => (v == null ? null : parseInt(v, 10))); // INT8/BIGINT

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  process.stderr.write(`[archive-pool] idle client error: ${err.message}\n`);
});

export async function ping() {
  const t0 = Date.now();
  const r = await pool.query('SELECT 1 AS ok');
  return { ok: r.rows[0].ok === 1, latencyMs: Date.now() - t0 };
}

export async function close() {
  await pool.end();
}
