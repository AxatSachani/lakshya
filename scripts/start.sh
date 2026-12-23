#!/usr/bin/env bash
# trading-flow start script
# ------------------------
# Idempotent one-shot bootstrapper. Run any time you want the dashboard up:
#   ./scripts/start.sh
#
# What it does (in order):
#   1. Sanity-check that this is the right repo + that node is on PATH.
#   2. npm install in any package whose node_modules is missing.
#   3. Build ui/v2/ if the static build dir doesn't exist.
#   4. Apply any pending Postgres migrations (idempotent; safe to re-run).
#   5. Bootstrap every LaunchAgent (no-ops if already loaded).
#   6. Kick the UI agent so it starts immediately.
#   7. Verify HTTP 200 on the dashboard.
#
# Pass --rebuild to force a fresh ui/v2 build even when build/ exists.
# Pass --no-open to skip auto-opening the browser.

set -euo pipefail

# ── env cleanup ───────────────────────────────────────────────────
# npm 10+ dropped the `python` config key (used by legacy node-gyp).
# If the user's shell exports npm_config_python (common on macOS dev boxes
# with a Python-pinned node-gyp), every npm invocation prints a deprecation
# warning that clutters our build output. We don't build native modules in
# this project, so unset it locally for this script run only. If node-gyp
# work IS needed for a specific package, the modern replacement is the
# NODE_GYP_FORCE_PYTHON env var.
unset npm_config_python NPM_CONFIG_PYTHON 2>/dev/null || true

# ── paths & config ────────────────────────────────────────────────
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LAUNCHD_DIR="$HOME/Library/LaunchAgents"
AGENTS=(
  com.tradingflow.ui
  com.tradingflow.engine
  com.tradingflow.archive-sync
  com.tradingflow.archive-backup
  com.tradingflow.constituents
  com.tradingflow.levels
)
PORT=3737

REBUILD_V2=false
OPEN_BROWSER=true
for arg in "$@"; do
  case "$arg" in
    --rebuild)  REBUILD_V2=true ;;
    --no-open)  OPEN_BROWSER=false ;;
    -h|--help)
      sed -n '2,20p' "$0"
      exit 0
      ;;
    *) echo "unknown flag: $arg" >&2; exit 1 ;;
  esac
done

# ── pretty printing ───────────────────────────────────────────────
cyan()   { printf "\033[36m%s\033[0m\n" "$*"; }
green()  { printf "\033[32m%s\033[0m\n" "$*"; }
yellow() { printf "\033[33m%s\033[0m\n" "$*"; }
red()    { printf "\033[31m%s\033[0m\n" "$*" >&2; }
step()   { printf "\033[1m▸ %s\033[0m\n" "$*"; }

# ── preflight ─────────────────────────────────────────────────────
[ -d "$PROJECT_ROOT" ] || { red "PROJECT_ROOT missing: $PROJECT_ROOT"; exit 1; }
cd "$PROJECT_ROOT"

command -v node >/dev/null || { red "node not on PATH — install Node 22+ first"; exit 1; }
NODE_VER="$(node -v)"
cyan "node $NODE_VER"

UID_NUM="$(id -u)"

# ── npm install where needed ──────────────────────────────────────
maybe_install() {
  local dir="$1"
  if [ -f "$dir/package.json" ] && [ ! -d "$dir/node_modules" ]; then
    step "npm install in $(basename "$dir")"
    (cd "$dir" && npm install --silent)
  fi
}
maybe_install "$PROJECT_ROOT/angel-one"
maybe_install "$PROJECT_ROOT/ui"
maybe_install "$PROJECT_ROOT/archive"
maybe_install "$PROJECT_ROOT/ui/v2"

# ── build v2 SPA if missing or --rebuild ──────────────────────────
V2_BUILD="$PROJECT_ROOT/ui/v2/build"
if [ "$REBUILD_V2" = true ] || [ ! -d "$V2_BUILD" ] || [ ! -f "$V2_BUILD/index.html" ]; then
  step "building ui/v2"
  (cd "$PROJECT_ROOT/ui/v2" && npm run build >/dev/null)
  green "v2 built → $V2_BUILD"
else
  cyan "ui/v2/build/ already present (pass --rebuild to force)"
fi

# ── Postgres migrations (no-op when already applied) ──────────────
if [ -f "$PROJECT_ROOT/archive/.env" ]; then
  step "applying Postgres migrations"
  cd "$PROJECT_ROOT/archive"
  for mig in scripts/migrate_existing.js scripts/migrate_telegram.js scripts/migrate_constituents.js scripts/migrate_rr.js scripts/migrate_auto_trade.js scripts/migrate_auto_trade_alloc.js scripts/migrate_auto_trade_orders.js scripts/migrate_auto_trade_partial.js scripts/migrate_auto_trade_drop_fk.js; do
    if [ -f "$mig" ]; then
      node "$mig" >/dev/null 2>&1 || yellow "  (skipped: $mig — see archive/.env or DB connectivity)"
    fi
  done
  cd "$PROJECT_ROOT"
else
  yellow "archive/.env not found — skipping Postgres migrations (sync agents won't have a DB)"
fi

# ── load every LaunchAgent ────────────────────────────────────────
step "loading LaunchAgents"
for agent in "${AGENTS[@]}"; do
  plist="$LAUNCHD_DIR/$agent.plist"
  if [ ! -f "$plist" ]; then
    yellow "  $agent — plist missing at $plist (run ./scripts/install-agents.sh)"
    continue
  fi
  # bootstrap is idempotent in spirit but errors if already loaded; tolerate that.
  if launchctl list | awk '{print $3}' | grep -qx "$agent"; then
    cyan "  $agent — already loaded"
  else
    launchctl bootstrap "gui/$UID_NUM" "$plist" 2>/dev/null && green "  $agent — loaded" \
      || yellow "  $agent — bootstrap failed (may already be loaded)"
  fi
done

# ── kick the UI so it's running right now ─────────────────────────
step "starting UI server"
launchctl kickstart "gui/$UID_NUM/com.tradingflow.ui" 2>/dev/null || true

# ── verify ────────────────────────────────────────────────────────
step "verifying HTTP 200 on :$PORT"
for i in 1 2 3 4 5; do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 2 "http://localhost:$PORT/" || echo "000")
  if [ "$code" = "200" ]; then
    green "  / → HTTP 200 ✓"
    break
  fi
  if [ "$i" = 5 ]; then
    red "  UI never came up — tail logs:"
    red "    tail -30 $PROJECT_ROOT/data/logs/ui.err.log"
    exit 1
  fi
  sleep 1
done

echo
green "▸ trading-flow is up"
echo "    Dashboard  http://localhost:$PORT/"
echo "    Legacy     http://localhost:$PORT/"
echo "    History    http://localhost:$PORT/history.html"
echo
echo "    Logs       tail -f $PROJECT_ROOT/data/logs/ui.out.log"
echo "    Stop UI    launchctl bootout gui/$UID_NUM/com.tradingflow.ui"

if [ "$OPEN_BROWSER" = true ]; then
  command -v open >/dev/null && open "http://localhost:$PORT/"
fi
