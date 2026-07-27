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
