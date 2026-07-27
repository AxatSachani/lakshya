// CLI entry point for syncing today's ideas to Postgres.
// Usage:
//   node scripts/sync_now.js              → scope=today, trigger=manual
//   node scripts/sync_now.js --cron       → scope=today, trigger=cron
//   node scripts/sync_now.js --all        → scope=all,   trigger=manual (full re-sync)

import { runSync } from '../src/sync.js';
import { close } from '../src/pool.js';

const args = process.argv.slice(2);
const trigger = args.includes('--cron') ? 'cron' : 'manual';
const scope = args.includes('--all') ? 'all' : 'today';

const result = await runSync({ trigger, scope });
console.log(JSON.stringify(result, null, 2));

await close();
process.exit(result.status === 'ok' ? 0 : 1);
