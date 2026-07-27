// One-shot migration: apply 005_auto_label_mfe.sql.
// Idempotent — safe to run multiple times.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/pool.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sqlPath = join(__dirname, '..', 'migrations', '005_auto_label_mfe.sql');
const sql = readFileSync(sqlPath, 'utf8');

try {
  await pool.query(sql);
  const v = await pool.query(`SELECT version, note, applied_at FROM schema_version ORDER BY version`);
  console.log('✓ migration 005 applied');
  console.log('schema_version:');
  for (const row of v.rows) console.log(`  v${row.version} — ${row.note}  (${row.applied_at.toISOString()})`);
} catch (e) {
  console.error('✗ migration failed:', e.message);
  process.exit(1);
} finally {
  await pool.end();
}
