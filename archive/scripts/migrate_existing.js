// One-time backfill: copy ALL SQLite ideas to Postgres (regardless of date).
// Safe to re-run — idempotent UPSERT.

import { runSync } from '../src/sync.js';
import { pool, close } from '../src/pool.js';

const result = await runSync({ trigger: 'migrate-existing', scope: 'all' });
console.log('migrate result:', result);

const r = await pool.query(`SELECT COUNT(*)::int AS n FROM ideas`);
console.log(`postgres ideas count: ${r.rows[0].n}`);
const last = await pool.query(`SELECT id, symbol, status, created_at FROM ideas ORDER BY id`);
console.table(last.rows);

await close();
