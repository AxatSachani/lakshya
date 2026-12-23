#!/usr/bin/env bash
# trading-flow stop script
# ------------------------
# Unloads every trading-flow LaunchAgent. Idempotent — running it twice is fine.
#   ./scripts/stop.sh
#
# Pass --keep-scanner to leave the intraday scanner running (useful when you
# only want to bounce the UI for a rebuild).
# Pass --keep-cron to leave the daily/post-close cron agents loaded (sync,
# backup, constituents) but stop the UI + scanner.

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT=3737

# Agents in stop order — UI first so any in-flight requests can drain quickly.
INTERACTIVE_AGENTS=(
  com.tradingflow.ui
  com.tradingflow.engine
)
CRON_AGENTS=(
  com.tradingflow.archive-sync
  com.tradingflow.archive-backup
  com.tradingflow.constituents
  com.tradingflow.levels
)

KEEP_SCANNER=false
KEEP_CRON=false
for arg in "$@"; do
  case "$arg" in
    --keep-scanner) KEEP_SCANNER=true ;;
    --keep-cron)    KEEP_CRON=true ;;
    -h|--help)
      sed -n '2,15p' "$0"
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

UID_NUM="$(id -u)"

# ── decide which agents to stop ───────────────────────────────────
AGENTS=("${INTERACTIVE_AGENTS[@]}")
if [ "$KEEP_SCANNER" = true ]; then
  AGENTS=(com.tradingflow.ui)
fi
if [ "$KEEP_CRON" = false ]; then
  AGENTS+=("${CRON_AGENTS[@]}")
fi

# ── boot each out ─────────────────────────────────────────────────
step "unloading LaunchAgents"
for agent in "${AGENTS[@]}"; do
  if launchctl list | awk '{print $3}' | grep -qx "$agent"; then
    if launchctl bootout "gui/$UID_NUM/$agent" 2>/dev/null; then
      green "  $agent — stopped"
    else
      yellow "  $agent — bootout returned non-zero (likely already gone)"
    fi
  else
    cyan "  $agent — not loaded"
  fi
done

# ── verify UI port is free (only when UI was supposed to stop) ────
if [[ " ${AGENTS[*]} " == *" com.tradingflow.ui "* ]]; then
  step "verifying UI is down"
  for i in $(seq 1 15); do
    # Probe connectivity only — non-zero curl exit ⇒ port closed/unreachable.
    if ! curl -s -o /dev/null --max-time 1 "http://localhost:$PORT/api/health" 2>/dev/null; then
      green "  :$PORT closed ✓"
      break
    fi
    if [ "$i" = 15 ]; then
      pid=$(lsof -nP -iTCP:$PORT -sTCP:LISTEN -Fp 2>/dev/null | head -1 | tr -d 'p' || true)
      red "  still listening on :$PORT after 15s (pid=$pid)"
      red "  inspect:  lsof -nP -iTCP:$PORT -sTCP:LISTEN"
      red "  force:    kill $pid"
      exit 1
    fi
    sleep 1
  done
fi

echo
if [ "$KEEP_CRON" = true ] && [ "$KEEP_SCANNER" = false ]; then
  green "▸ UI + scanner stopped (cron agents still loaded)"
elif [ "$KEEP_SCANNER" = true ]; then
  green "▸ UI stopped (scanner + cron agents still loaded)"
else
  green "▸ trading-flow is down"
fi
echo
echo "    Start again:  $PROJECT_ROOT/scripts/start.sh"
