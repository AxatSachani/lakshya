#!/usr/bin/env bash
# trading-flow restart script
# ---------------------------
# Convenience wrapper around stop.sh + start.sh. Default is a "full" restart:
# everything goes down, then comes back up.
#
# Usage:
#   ./scripts/restart.sh                 — full stop + start
#   ./scripts/restart.sh --rebuild       — same, but force a fresh v2 build
#   ./scripts/restart.sh --ui-only       — only restart the UI agent
#                                          (scanner + cron stay running)
#   ./scripts/restart.sh --no-open       — don't auto-open the browser
#   ./scripts/restart.sh --rebuild --no-open
#
# Flags are passed through transparently to start.sh after the stop phase.

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT_DIR="$PROJECT_ROOT/scripts"

# Parse our own flags + collect anything else for start.sh.
UI_ONLY=false
START_ARGS=()
STOP_ARGS=()
for arg in "$@"; do
  case "$arg" in
    --ui-only)
      UI_ONLY=true
      STOP_ARGS+=("--keep-scanner")
      ;;
    --rebuild|--no-open)
      START_ARGS+=("$arg")
      ;;
    -h|--help)
      sed -n '2,18p' "$0"
      exit 0
      ;;
    *) echo "unknown flag: $arg" >&2; exit 1 ;;
  esac
done

# ── pretty printing ───────────────────────────────────────────────
green() { printf "\033[32m%s\033[0m\n" "$*"; }
step()  { printf "\033[1m▸ %s\033[0m\n\n" "$*"; }

step "STOP phase"
"$SCRIPT_DIR/stop.sh" "${STOP_ARGS[@]}"

echo
step "START phase"
"$SCRIPT_DIR/start.sh" "${START_ARGS[@]}"

echo
green "▸ restart complete"
