# trading-flow ops scripts

Four idempotent shell scripts that wrap every operational task you need for the
trading-flow stack — bringing the dashboard up, taking it down, restarting
parts of it, and inspecting health. They are the only commands you should
need on a normal day.

```
scripts/
├── start.sh      bring everything up — install deps, build, load LaunchAgents
├── stop.sh       graceful shutdown with port-close verification
├── restart.sh    convenience wrapper around stop + start
├── status.sh     at-a-glance health (human view + JSON for monitoring)
└── README.md     ← you are here
```

All four scripts live in `/Users/akshatsachani/Projects/trading-flow/scripts/`
and are designed to be run from any directory.

---

## Table of contents

- [Quick start](#quick-start)
- [What&#39;s running under the hood](#whats-running-under-the-hood)
- [`start.sh`](#startsh)
- [`stop.sh`](#stopsh)
- [`restart.sh`](#restartsh)
- [`status.sh`](#statussh)
- [Common workflows](#common-workflows)
- [Logs reference](#logs-reference)
- [Troubleshooting](#troubleshooting)
- [Integrating with monitoring / CI](#integrating-with-monitoring--ci)

---

## Quick start

First time on this machine:

```bash
# 1. Boot everything (will npm-install and v2-build automatically if needed)
./scripts/start.sh

# 2. Verify
./scripts/status.sh

# 3. Open the dashboard
open http://localhost:3737/v2
```

Daily use after that:

```bash
./scripts/start.sh   # if the machine rebooted or you killed everything
./scripts/status.sh  # any time you want to check health
./scripts/stop.sh    # when you want it all off
```

That's it for the common path. The rest of this document covers the flags,
edge cases, and the failure-recovery commands.

---

## What's running under the hood

The scripts orchestrate **5 macOS LaunchAgents** plus the SvelteKit static
build. Knowing what each piece does helps when something is misbehaving:

| LaunchAgent                        | What it does                                                                  | Schedule                                |
| ---------------------------------- | ----------------------------------------------------------------------------- | --------------------------------------- |
| `com.tradingflow.ui`             | Express server on`:3737` — serves API, SSE feed, v2 SPA, classic dashboard | always on                               |
| `com.tradingflow.engine`         | Scans NIFTY/BANKNIFTY/SENSEX, generates trade ideas                           | every 5 min during market hours         |
| `com.tradingflow.archive-sync`   | SQLite → Postgres sync of today's ideas                                      | weekdays 15:45 IST (after market close) |
| `com.tradingflow.archive-backup` | Daily Postgres dump →`data/backups/`                                       | once daily                              |
| `com.tradingflow.constituents`   | Refresh NSE index constituent lists from public CSV                           | daily 06:00 IST                         |

Backed by:

- **SQLite** at `data/trading_flow.db` (live ideas, telegram tracking)
- **Postgres** via `archive/.env` `DATABASE_URL` (history, weights, sync log)
- **Angel One** REST + WebSocket for live quotes, chains, candles
- **SvelteKit static build** at `ui/v2/build/` (rebuilt on demand)

---

## `start.sh`

> Bring the entire stack up. Idempotent — running it twice is safe; running
> it when everything is already running is a no-op except for verifying HTTP.

### Synopsis

```
./scripts/start.sh [--rebuild] [--no-open]
```

### What it does (in order)

1. **Sanity check** — confirms the project root exists and `node` is on PATH.
2. **`npm install`** in any package whose `node_modules/` is missing
   (`angel-one`, `ui`, `archive`, `ui/v2`).
3. **Build `ui/v2/`** only if `ui/v2/build/index.html` is missing or `--rebuild`
   was passed. Build artifacts are picked up automatically by the running
   Express server — no restart needed.
4. **Apply Postgres migrations** (idempotent SQL). Silently skipped if
   `archive/.env` is absent — the dashboard still works without Postgres,
   only the History tab degrades.
5. **Bootstrap every LaunchAgent** that has a plist in `~/Library/LaunchAgents/`.
   Agents already loaded are left alone; missing plists print a yellow warning
   but don't abort.
6. **Kick the UI agent** with `launchctl kickstart` so it starts immediately
   instead of waiting for the next schedule fire. The other 4 agents are
   cron-driven and will fire on their normal cadence.
7. **Probe `/v2` for HTTP 200** with up to 5 retries (1 s apart).
8. **Open the dashboard** in your default browser unless `--no-open` is set.

### Flags

| Flag               | Effect                                                                               |
| ------------------ | ------------------------------------------------------------------------------------ |
| (none)             | Default behaviour — install/build only when missing                                 |
| `--rebuild`      | Force a fresh v2 build even if`build/` exists (use after editing v2 frontend code) |
| `--no-open`      | Skip the`open http://...` step (useful for SSH / scripts / CI)                     |
| `-h`, `--help` | Print usage header                                                                   |

### Examples

```bash
# Normal daily start
./scripts/start.sh

# After pulling new frontend code
./scripts/start.sh --rebuild

# In a headless context (CI, remote shell)
./scripts/start.sh --no-open

# Force-rebuild without opening
./scripts/start.sh --rebuild --no-open
```

### When to use

- After a machine reboot.
- After `stop.sh`.
- After pulling code that changed `ui/v2/src/`.
- Whenever `status.sh` shows the UI as unreachable.

### What it touches

- May write to `*/node_modules/` (npm install)
- May write to `ui/v2/build/` (Vite build)
- May write to Postgres schema_version table (migrations)
- Bootstraps LaunchAgent jobs under your user's launchd namespace

---

## `stop.sh`

> Graceful shutdown. Boots out the LaunchAgents in the right order and waits
> until the UI port is actually free before returning success.

### Synopsis

```
./scripts/stop.sh [--keep-cron] [--keep-scanner]
```

### What it does (in order)

1. **Decides which agents to stop** based on flags (see table below).
2. **Boots each agent out** with `launchctl bootout`. Agents not currently
   loaded are skipped silently.
3. **Polls `/api/health`** for up to **15 seconds** to confirm the port
   actually closes. `launchctl bootout` is not instant — the Node process
   takes a few seconds to drain in-flight requests and release the socket.
4. **On verify failure**, prints the listening PID and the `kill` command
   needed to force-stop it.

### Flags

| Flag               | Stops                                                            | Leaves running             |
| ------------------ | ---------------------------------------------------------------- | -------------------------- |
| (none)             | **All 5 agents** (UI, scanner, sync, backup, constituents) | nothing                    |
| `--keep-cron`    | UI + scanner                                                     | sync, backup, constituents |
| `--keep-scanner` | UI only                                                          | scanner + all cron agents  |
| `-h`, `--help` | Print usage header                                               | —                         |

### Examples

```bash
# Full shutdown — for the end of a coding day
./scripts/stop.sh

# Stop the UI + scanner but let post-close archive-sync still fire at 15:45
./scripts/stop.sh --keep-cron

# Bounce only the UI while the scanner keeps producing ideas
./scripts/stop.sh --keep-scanner
./scripts/start.sh                    # ← bring UI back up
```

### When to use

- End of day if you don't want background processes running overnight.
- Before pulling/reviewing large code changes.
- When something is wedged and you want a clean slate (followed by `start.sh`).
- Before unmounting the disk the project sits on.

### What it touches

- Sends `launchctl bootout` for each chosen agent.
- Reads `:3737` to verify shutdown.
- Does **not** delete data, logs, or session files.

### Exit codes

| Code  | Meaning                                                         |
| ----- | --------------------------------------------------------------- |
| `0` | All chosen agents are stopped and the UI port is closed         |
| `1` | After 15 s of waiting, something is still listening on`:3737` |

---

## `restart.sh`

> Convenience wrapper around `stop.sh` + `start.sh`. No new logic — every flag
> is forwarded to the appropriate phase.

### Synopsis

```
./scripts/restart.sh [--ui-only] [--rebuild] [--no-open]
```

### What it does

1. **STOP phase** — calls `stop.sh`. By default that's a full stop;
   `--ui-only` makes it `stop.sh --keep-scanner`.
2. **START phase** — calls `start.sh` with `--rebuild` / `--no-open` passed
   through as-is.

This means any change you make to `start.sh` or `stop.sh` automatically
applies to `restart.sh` — no duplication.

### Flags

| Flag               | Effect                                                             |
| ------------------ | ------------------------------------------------------------------ |
| (none)             | Full stop + full start                                             |
| `--ui-only`      | Only the UI agent restarts; scanner + cron agents are left running |
| `--rebuild`      | Force a fresh v2 build during the start phase                      |
| `--no-open`      | Skip the auto-browser-open during the start phase                  |
| `-h`, `--help` | Print usage header                                                 |

### Examples

```bash
# Full restart — everything comes down then up
./scripts/restart.sh

# Common dev flow: edited frontend code, want it live
./scripts/restart.sh --rebuild

# Restart just the UI (faster — keeps the scanner alive)
./scripts/restart.sh --ui-only

# After a backend code change you don't want the browser to pop
./scripts/restart.sh --no-open

# Maximum-effort restart: ui only, fresh build, no browser pop
./scripts/restart.sh --ui-only --rebuild --no-open
```

### When to use

- After editing **backend** code (`ui/src/`, `angel-one/src/`, etc.) →
  `./scripts/restart.sh --ui-only`.
- After editing **v2 frontend** code → `./scripts/restart.sh --rebuild`
  (or, faster, just `cd ui/v2 && npm run build` — Express picks up the new
  build without a server restart, but `--rebuild` here is the safe default).
- When something feels off and you want a clean cycle.

### What it touches

- Whatever `stop.sh` and `start.sh` touch.

---

## `status.sh`

> Read-only at-a-glance health check. Safe to run any time, including from
> cron / monitoring tools.

### Synopsis

```
./scripts/status.sh [--logs] [--json]
```

### What it does

Collects facts from several sources and displays them in three sections:

1. **Service** — HTTP probe of `/api/health` + parsed `marketOpen` and
   `wsReady` booleans.
2. **LaunchAgents** — `launchctl list` parse, showing whether each agent is
   loaded and whether it's currently running (long-running daemons) or
   sitting idle waiting for its next cron fire.
3. **Data freshness** — newest scanner session timestamp, newest archive
   sync log timestamp + status, total `data/` disk usage.

Optionally tails the recent stderr from key components (`--logs`) and can
emit a machine-readable JSON envelope for monitoring scripts (`--json`).

### Flags

| Flag               | Effect                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------- |
| (none)             | Coloured human-readable report                                                                                  |
| `--logs`         | Add a "Recent errors" section with`tail -5` of `ui.err.log`, `intraday.err.log`, `archive-sync.err.log` |
| `--json`         | Emit a single JSON object (no colours) — suitable for piping to`jq`, alerting, or `--json                    |
| `-h`, `--help` | Print usage header                                                                                              |

### Examples

```bash
# Default view
./scripts/status.sh

# Include recent error tails (useful after something has gone wrong)
./scripts/status.sh --logs

# Pipe to jq
./scripts/status.sh --json | jq '.market_open, .ws_ready, .latest_sync_status'

# Use exit code in a cron health check
./scripts/status.sh --json >/dev/null 2>&1 || \
  osascript -e 'display notification "trading-flow is down" with title "alert"'
```

### Human view — what every indicator means

```
▸ Service
  ● UI         http://localhost:3737   ← HTTP 200 from /api/health
  ● Market     OPEN                    ← inMarketHours() == true on server
  ● WS feed    connected               ← AngelWS reports wsReady = true

▸ LaunchAgents
  ● ui                running, pid=…   ← long-running process is up
  ● intraday          running, pid=…   ← scanner is mid-cycle right now
  ○ archive-sync      cron-fired (idle)   ← loaded, waiting for schedule
  ○ archive-backup    cron-fired (idle)   ←  "
  ○ constituents      cron-fired (idle)   ←  "

▸ Data freshness
  Last scanner fire   6m ago  2026-06-17_07-14.json   ← newest session file
  Last archive sync   21h 3m ago  ok                  ← from archive-sync log
  data/ disk usage    38M
```

Colour legend:

| Symbol         | Meaning                                  |
| -------------- | ---------------------------------------- |
| 🟢**●** | healthy / running                        |
| 🔵**○** | cron agent loaded, waiting for next fire |
| 🟡**?**  | probe failed or value unknown            |
| 🔴**●** | unhealthy / unloaded / unreachable       |

### Exit codes

| Code  | Meaning                                                          |
| ----- | ---------------------------------------------------------------- |
| `0` | UI returned HTTP 200**and** every required agent is loaded |
| `1` | UI is down**or** any agent is fully unloaded               |

`idle` cron agents (loaded but not currently executing) **do not** trigger a
non-zero exit — that's the normal state for archive-sync between fires.

### JSON shape (for `--json`)

```json
{
  "ui_http_code": 200,
  "market_open": true,
  "ws_ready": true,
  "latest_session": "/.../data/sessions/2026-06-17_07-14.json",
  "latest_session_unix": 1750145040,
  "latest_sync_unix": 1750068601,
  "latest_sync_status": "ok",
  "data_usage": "38M",
  "agents": [
    {"name":"com.tradingflow.ui","loaded":true,"running":true,"pid":32009},
    {"name":"com.tradingflow.engine","loaded":true,"running":false,"pid":0},
    ...
  ]
}
```

- `running:false, loaded:true` is the **normal idle state** for cron agents.
- `running:false, loaded:false` is **a problem** — the agent isn't in launchd.

---

## Common workflows

### Daily start

```bash
./scripts/start.sh
```

### End of day

```bash
./scripts/stop.sh
```

### After pulling backend code

```bash
./scripts/restart.sh --ui-only
```

### After editing v2 frontend code (no server restart needed)

```bash
cd ui/v2 && npm run build
# Express picks up the new build immediately — just hard-refresh the browser.
```

### After editing v2 frontend AND wanting a guaranteed-fresh cycle

```bash
./scripts/restart.sh --rebuild
```

### Iterating on v2 frontend with hot reload

```bash
# Leave the backend running, then in a second terminal:
cd ui/v2
npm run dev
# → http://localhost:5173/v2 with HMR; the /api/* proxy still hits :3737.
```

### Something feels off — clean cycle

```bash
./scripts/stop.sh
./scripts/status.sh   # confirm all agents are down + port is free
./scripts/start.sh
```

### Force-killing a wedged process

```bash
# If stop.sh reports the port is still listening after 15s:
lsof -nP -iTCP:3737 -sTCP:LISTEN
kill -TERM <pid>          # graceful first
kill -KILL <pid>          # if it still won't die
./scripts/start.sh
```

### Monitoring loop (cron / launchd / systemd)

```bash
# Add to crontab — alerts every 5 min if status fails
*/5 * * * * /path/to/trading-flow/scripts/status.sh --json >/dev/null 2>&1 || \
  /usr/bin/osascript -e 'display notification "trading-flow down" with title "alert"'
```

### Resetting the v2 build entirely

```bash
rm -rf /Users/akshatsachani/Projects/trading-flow/ui/v2/build
./scripts/start.sh   # will rebuild automatically because build/ is missing
```

---

## Logs reference

All logs live under `data/logs/` in the project root:

| File                       | Source              | What's in it                                                   |
| -------------------------- | ------------------- | -------------------------------------------------------------- |
| `ui.out.log`             | UI Express stdout   | Boot lines, route mounts, WS reconnect summaries               |
| `ui.err.log`             | UI Express stderr   | Errors, throttle warnings, BS-fallback logs, stale-feed events |
| `intraday.out.log`       | Scanner stdout      | Per-session JSON summary line per fire                         |
| `intraday.err.log`       | Scanner stderr      | Per-symbol scan progress + errors                              |
| `archive-sync.out.log`   | Sync stdout         | Per-run JSON: rows inserted/updated/unchanged + status         |
| `archive-sync.err.log`   | Sync stderr         | DB errors                                                      |
| `archive-backup.out.log` | Backup stdout       | Per-day`*.sql.gz` write confirmations                        |
| `constituents.out.log`   | Constituents stdout | Per-index upsert counts + missing-token warnings               |
| `constituents.err.log`   | Constituents stderr | NSE fetch errors                                               |

Quick tail:

```bash
tail -f data/logs/ui.out.log
tail -50 data/logs/intraday.err.log
./scripts/status.sh --logs            # one-shot tail of the three most critical
```

---

## Troubleshooting

### `start.sh` says "/v2 → HTTP 200 ✓" but the browser shows nothing

Hard-refresh: **Cmd+Shift+R**. The `index.html` shell is served `no-store`,
so this always loads the freshest build, but stale immutable assets in
memory cache can confuse Svelte's hydration after a `--rebuild`.

### `stop.sh` reports "still listening on :3737 after 15s"

The Node process didn't exit cleanly. Get the PID and kill it:

```bash
lsof -nP -iTCP:3737 -sTCP:LISTEN
kill <pid>
```

Then `./scripts/start.sh`.

### `status.sh` shows `Market: closed` during trading hours

The server's market-open check is based on its local clock + the rules in
`engine/rules.json`. Verify:

```bash
date '+%Y-%m-%d %H:%M %A %Z'
```

If the machine clock is wrong, fix that first.

### `status.sh` shows `WS feed: disconnected`

Either:

- Angel One's session was revoked (auth issue) — restart UI; it'll reconnect
  with a fresh login: `./scripts/restart.sh --ui-only`
- Network blip — the WS watchdog will reconnect on its own within ~75 s
  during market hours. Tail `data/logs/ui.err.log` for `[ws] stale` lines.

### Bias scan is stale (status shows "Last scanner fire 30m ago" during market)

The scanner LaunchAgent may have unloaded. Check:

```bash
./scripts/status.sh                   # is engine agent loaded?
launchctl kickstart gui/$(id -u)/com.tradingflow.engine   # force fire
```

### Postgres migrations failed silently

`start.sh` swallows migration errors so the dashboard still starts. Re-run
manually to see the error:

```bash
cd archive
node scripts/migrate_constituents.js
# (or whichever specific migration is missing)
```

### Need to grant Chrome AppleScript permissions for auto-reload

System Settings → Privacy & Security → **Automation** → expand your terminal
app (Terminal / iTerm / etc.) → enable the toggle for **Google Chrome**.

---

## Integrating with monitoring / CI

`status.sh --json` is the integration point. Examples:

### Datadog / Prometheus textfile collector

```bash
#!/usr/bin/env bash
# /etc/cron.d/trading-flow-metrics
out=$(/path/to/scripts/status.sh --json)
echo "trading_flow_ui_up $(echo "$out" | jq '.ui_http_code == 200 | if . then 1 else 0 end')" \
  > /var/lib/node_exporter/trading_flow.prom
echo "trading_flow_ws_ready $(echo "$out" | jq '.ws_ready | if . then 1 else 0 end')" \
  >> /var/lib/node_exporter/trading_flow.prom
```

### Healthcheck.io / Better Stack ping

```bash
# Every 5 minutes during market hours
*/5 9-15 * * 1-5 /path/to/scripts/status.sh && \
  curl -fsS -m 10 --retry 3 https://hc-ping.com/<uuid> > /dev/null
```

### Slack notification on outage

```bash
*/5 * * * * /path/to/scripts/status.sh > /dev/null 2>&1 || \
  curl -X POST -H 'Content-Type: application/json' \
    --data '{"text":"⚠️ trading-flow is down"}' \
    https://hooks.slack.com/services/XXX/YYY/ZZZ
```

---

## Design principles (why the scripts look the way they do)

- **Idempotent everywhere.** Running any script twice is safe and is the
  intended recovery action — there is no concept of "force" because the
  default behavior is already the right thing.
- **Side effects are bounded.** `stop.sh` never deletes data. `start.sh`
  never overwrites your `.env` files. The only writes are `node_modules/`,
  the v2 `build/` directory, and Postgres migrations (idempotent SQL).
- **Verification is built in.** `start.sh` doesn't return success until HTTP
  200 is observed; `stop.sh` doesn't return success until the port is free.
- **Exit codes mean something.** Non-zero is reserved for actual failures
  that need attention — temporary "next fire in 4 min" states are not
  failures.
- **No surprise restarts.** `--ui-only`, `--keep-scanner`, `--keep-cron`
  exist so you can touch the minimum surface area when bouncing parts of
  the system.
- **One source of truth.** `restart.sh` is implemented in terms of
  `stop.sh` + `start.sh`; changes propagate automatically.

If you ever need to bypass these scripts, the underlying primitives are
documented inline at the top of each `.sh` file.
