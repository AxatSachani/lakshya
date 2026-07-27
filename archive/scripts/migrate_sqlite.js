// One-time SQLite migration: add followed_at column to ideas table.
// Idempotent — checks if column already exists.

import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SQLITE_PATH = join(__dirname, '..', '..', 'data', 'trading-flow.db');

const db = new DatabaseSync(SQLITE_PATH);

const cols = db.prepare(`PRAGMA table_info(ideas)`).all();
const hasFollowedAt = cols.some((c) => c.name === 'followed_at');

if (hasFollowedAt) {
  console.log('✓ followed_at column already exists, skipping');
} else {
  db.exec(`ALTER TABLE ideas ADD COLUMN followed_at TEXT`);
  console.log('✓ added followed_at column to SQLite ideas table');
}

// Backfill: for existing rows where status='followed' but followed_at is NULL,
// use created_at as a reasonable proxy (we have no other signal).
const r = db.prepare(`
  UPDATE ideas SET followed_at = created_at
  WHERE status = 'followed' AND followed_at IS NULL
`).run();
if (r.changes > 0) {
  console.log(`✓ backfilled followed_at on ${r.changes} historical 'followed' rows`);
}

db.close();
