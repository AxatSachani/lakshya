// One-shot migration: apply 017_auto_trade_drop_idea_fk.sql.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/pool.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sqlPath = join(__dirname, '..', 'migrations', '017_auto_trade_drop_idea_fk.sql');
const sql = readFileSync(sqlPath, 'utf8');

try {
  await pool.query(sql);
  console.log('✓ migration 017 applied');
} catch (e) {
  console.error('✗ migration failed:', e.message);
  process.exit(1);
} finally {
  await pool.end();
}
