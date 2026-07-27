// Daily Postgres backup: pg_dump → gzipped SQL under data/backups/.
// Retains last 30 days; older files are deleted.
// Reads DATABASE_URL from archive/.env.

import dotenv from 'dotenv';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, '..', '.env') });

const PROJECT_ROOT = join(__dirname, '..', '..');
const BACKUP_DIR = join(PROJECT_ROOT, 'data', 'backups');
const RETENTION_DAYS = 30;

if (!process.env.DATABASE_URL) {
  process.stderr.write('DATABASE_URL missing — check archive/.env\n');
  process.exit(1);
}

mkdirSync(BACKUP_DIR, { recursive: true });

const stamp = new Date().toISOString().slice(0, 10);
const outPath = join(BACKUP_DIR, `trading_flow_${stamp}.sql.gz`);

// pg_dump pipes to gzip via shell
const cmd = `pg_dump "${process.env.DATABASE_URL}" | gzip -9 > "${outPath}"`;
const r = spawnSync('bash', ['-c', cmd], { stdio: 'inherit' });

if (r.status !== 0) {
  process.stderr.write(`pg_dump failed (exit ${r.status})\n`);
  process.exit(r.status || 1);
}

const sz = statSync(outPath).size;
console.log(`✓ backup ${outPath} (${(sz / 1024).toFixed(1)} KB)`);

// Retention: delete files older than RETENTION_DAYS
const cutoff = Date.now() - RETENTION_DAYS * 86400 * 1000;
let removed = 0;
for (const f of readdirSync(BACKUP_DIR)) {
  if (!f.startsWith('trading_flow_') || !f.endsWith('.sql.gz')) continue;
  const full = join(BACKUP_DIR, f);
  if (statSync(full).mtimeMs < cutoff) {
    unlinkSync(full);
    removed++;
  }
}
if (removed) console.log(`✓ pruned ${removed} old backup(s)`);
