#!/usr/bin/env bash
# trading-flow status script
# --------------------------
# At-a-glance health check: LaunchAgents, HTTP, scanner, archive, logs.
#   ./scripts/status.sh
#
# Flags:
#   --logs   tail recent stderr from each component at the end
#   --json   emit machine-readable JSON instead of the human view

set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT=3737
LOG_DIR="$PROJECT_ROOT/data/logs"
SESSIONS_DIR="$PROJECT_ROOT/data/sessions"

AGENTS=(
  com.tradingflow.ui
  com.tradingflow.engine
  com.tradingflow.archive-sync
  com.tradingflow.archive-backup
  com.tradingflow.constituents
  com.tradingflow.levels
)

SHOW_LOGS=false
JSON_OUT=false
for arg in "$@"; do
  case "$arg" in
    --logs) SHOW_LOGS=true ;;
    --json) JSON_OUT=true ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown flag: $arg" >&2; exit 1 ;;
  esac
done

# ── colors ────────────────────────────────────────────────────────
if [ "$JSON_OUT" = false ] && [ -t 1 ]; then
  C_RED=$'\033[31m'; C_GRN=$'\033[32m'; C_YEL=$'\033[33m'
  C_CYN=$'\033[36m'; C_DIM=$'\033[2m';  C_BLD=$'\033[1m'; C_OFF=$'\033[0m'
else
  C_RED=; C_GRN=; C_YEL=; C_CYN=; C_DIM=; C_BLD=; C_OFF=
fi

# ── helpers ───────────────────────────────────────────────────────
UID_NUM="$(id -u)"

ago() {
  # ago <unix-epoch-seconds> → "5m ago" / "2h 14m ago" / "-"
  local ts=$1
  [ -z "$ts" ] && { echo "—"; return; }
  local now diff
  now=$(date +%s)
  diff=$(( now - ts ))
  if   (( diff < 60 ));    then echo "${diff}s ago"
  elif (( diff < 3600 ));  then echo "$((diff/60))m ago"
  elif (( diff < 86400 )); then echo "$((diff/3600))h $((diff%3600/60))m ago"
  else                          echo "$((diff/86400))d ago"
  fi
}

# Return "loaded:PID" (when actually running) or "idle" (loaded, cron-fired,
# no process right now — launchctl prints "-" in the PID column) or "unloaded".
agent_state() {
  local agent=$1 line pid
  line=$(launchctl list 2>/dev/null | awk -v a="$agent" '$3==a {print; exit}') || true
  if [ -z "$line" ]; then echo "unloaded"; return; fi
  pid=$(awk '{print $1}' <<<"$line")
  if [ "$pid" = "-" ] || [ "$pid" = "0" ] || [ -z "$pid" ]; then
    echo "idle"
  else
    echo "loaded:$pid"
  fi
}

# ── collect facts ─────────────────────────────────────────────────
# HTTP health
HTTP_CODE=$(curl -s -o /tmp/_tf_health.$$ -w "%{http_code}" --max-time 2 "http://localhost:$PORT/api/health" 2>/dev/null || echo "000")
HEALTH_BODY=""
[ -s /tmp/_tf_health.$$ ] && HEALTH_BODY=$(cat /tmp/_tf_health.$$)
rm -f /tmp/_tf_health.$$

MARKET_OPEN=""
WS_READY=""
WS_TICK_AGE_MS=""
if [ "$HTTP_CODE" = "200" ] && [ -n "$HEALTH_BODY" ]; then
  MARKET_OPEN=$(printf '%s' "$HEALTH_BODY" | grep -oE '"marketOpen":[^,}]*' | cut -d: -f2 | tr -d ' ' || true)
  WS_READY=$(printf '%s' "$HEALTH_BODY" | grep -oE '"wsReady":[^,}]*' | cut -d: -f2 | tr -d ' ' || true)
  WS_TICK_AGE_MS=$(printf '%s' "$HEALTH_BODY" | grep -oE '"lastTickAgeMs":[^,}]*' | cut -d: -f2 | tr -d ' ' || true)
fi

# Recent tick within 60s means the feed is healthy even during a brief reconnect.
WS_TICK_FRESH="false"
if [ -n "$WS_TICK_AGE_MS" ] && [ "$WS_TICK_AGE_MS" != "null" ]; then
  if [ "$WS_TICK_AGE_MS" -lt 60000 ] 2>/dev/null; then WS_TICK_FRESH="true"; fi
fi

# Latest scanner session
LATEST_SESSION=""
LATEST_SESSION_TS=""
if [ -d "$SESSIONS_DIR" ]; then
  LATEST_SESSION=$(ls -t "$SESSIONS_DIR"/*.json 2>/dev/null | head -1 || true)
  if [ -n "$LATEST_SESSION" ]; then
    LATEST_SESSION_TS=$(stat -f %m "$LATEST_SESSION" 2>/dev/null || echo "")
  fi
fi

# Latest archive sync
ARCHIVE_LOG="$LOG_DIR/archive-sync.out.log"
LATEST_SYNC_TS=""
LATEST_SYNC_STATUS=""
if [ -f "$ARCHIVE_LOG" ]; then
  LATEST_SYNC_TS=$(stat -f %m "$ARCHIVE_LOG" 2>/dev/null || echo "")
  LATEST_SYNC_STATUS=$(tail -50 "$ARCHIVE_LOG" 2>/dev/null | grep -oE '"status":[[:space:]]*"[^"]+"' | tail -1 | sed -E 's/.*"([^"]+)"$/\1/' || true)
fi

# Disk usage of data/
DATA_USAGE=""
[ -d "$PROJECT_ROOT/data" ] && DATA_USAGE=$(du -sh "$PROJECT_ROOT/data" 2>/dev/null | awk '{print $1}')

# ── JSON output ───────────────────────────────────────────────────
if [ "$JSON_OUT" = true ]; then
  agents_json="["
  first=true
  for agent in "${AGENTS[@]}"; do
    state=$(agent_state "$agent")
    loaded=false; running=false; pid=0
    case "$state" in
      loaded:*) loaded=true; running=true; pid="${state#loaded:}" ;;
      idle)     loaded=true ;;
    esac
    [ "$first" = true ] || agents_json+=","
    agents_json+="{\"name\":\"$agent\",\"loaded\":$loaded,\"running\":$running,\"pid\":$pid}"
    first=false
  done
  agents_json+="]"
  cat <<EOF
{
  "ui_http_code": $HTTP_CODE,
  "market_open": ${MARKET_OPEN:-null},
  "ws_ready": ${WS_READY:-null},
  "ws_last_tick_age_ms": ${WS_TICK_AGE_MS:-null},
  "ws_tick_fresh": $WS_TICK_FRESH,
  "latest_session": "${LATEST_SESSION:-}",
  "latest_session_unix": ${LATEST_SESSION_TS:-0},
  "latest_sync_unix": ${LATEST_SYNC_TS:-0},
  "latest_sync_status": "${LATEST_SYNC_STATUS:-unknown}",
  "data_usage": "${DATA_USAGE:-?}",
  "agents": $agents_json
}
EOF
  exit 0
fi

# ── human output ──────────────────────────────────────────────────
printf "${C_BLD}trading-flow status${C_OFF}  ${C_DIM}$(date '+%Y-%m-%d %H:%M:%S %Z')${C_OFF}\n\n"

# Section: HTTP + market
printf "${C_BLD}▸ Service${C_OFF}\n"
if [ "$HTTP_CODE" = "200" ]; then
  printf "  ${C_GRN}● UI${C_OFF}             http://localhost:$PORT  ${C_DIM}(HTTP 200)${C_OFF}\n"
else
  printf "  ${C_RED}● UI${C_OFF}             unreachable  ${C_DIM}(HTTP $HTTP_CODE)${C_OFF}\n"
fi
if [ "$MARKET_OPEN" = "true" ];   then printf "  ${C_GRN}● Market${C_OFF}         OPEN\n"
elif [ "$MARKET_OPEN" = "false" ]; then printf "  ${C_DIM}○ Market${C_OFF}         closed\n"
else                                    printf "  ${C_YEL}? Market${C_OFF}         unknown\n"; fi
# WS status logic:
#   green   — socket connected right now
#   yellow  — socket disconnected, but a tick arrived < 60s ago (mid-reconnect)
#   red     — no tick for ≥ 60s and socket disconnected
#   dim     — market closed or state unknown
if [ -n "$WS_TICK_AGE_MS" ] && [ "$WS_TICK_AGE_MS" != "null" ]; then
  age_s=$((WS_TICK_AGE_MS / 1000))
  if   [ "$age_s" -lt 60 ]; then age_str="${age_s}s ago"
  elif [ "$age_s" -lt 3600 ]; then age_str="$((age_s/60))m ago"
  else                            age_str="$((age_s/3600))h ago"
  fi
else
  age_str="never"
fi
if [ "$WS_READY" = "true" ]; then
  printf "  ${C_GRN}● WS feed${C_OFF}        connected  ${C_DIM}(last tick $age_str)${C_OFF}\n"
elif [ "$WS_READY" = "false" ] && [ "$WS_TICK_FRESH" = "true" ]; then
  printf "  ${C_YEL}● WS feed${C_OFF}        reconnecting  ${C_DIM}(last tick $age_str)${C_OFF}\n"
elif [ "$WS_READY" = "false" ]; then
  printf "  ${C_RED}● WS feed${C_OFF}        disconnected  ${C_DIM}(last tick $age_str)${C_OFF}\n"
else
  printf "  ${C_DIM}○ WS feed${C_OFF}        unknown\n"
fi
echo

# Section: LaunchAgents
printf "${C_BLD}▸ LaunchAgents${C_OFF}\n"
for agent in "${AGENTS[@]}"; do
  state=$(agent_state "$agent")
  short="${agent#com.tradingflow.}"
  case "$state" in
    unloaded)
      printf "  ${C_RED}● %-18s${C_OFF} ${C_DIM}unloaded${C_OFF}\n" "$short"
      ;;
    idle)
      printf "  ${C_CYN}○ %-18s${C_OFF} ${C_DIM}loaded, cron-fired (idle)${C_OFF}\n" "$short"
      ;;
    loaded:*)
      pid="${state#loaded:}"
      printf "  ${C_GRN}● %-18s${C_OFF} ${C_DIM}running, pid=$pid${C_OFF}\n" "$short"
      ;;
  esac
done
echo

# Section: data freshness
printf "${C_BLD}▸ Data freshness${C_OFF}\n"
if [ -n "$LATEST_SESSION_TS" ]; then
  printf "  Last scanner fire   $(ago "$LATEST_SESSION_TS")  ${C_DIM}$(basename "$LATEST_SESSION")${C_OFF}\n"
else
  printf "  Last scanner fire   ${C_DIM}—${C_OFF}\n"
fi
if [ -n "$LATEST_SYNC_TS" ]; then
  case "$LATEST_SYNC_STATUS" in
    ok)    sync_tone=$C_GRN ;;
    error) sync_tone=$C_RED ;;
    *)     sync_tone=$C_DIM ;;
  esac
  printf "  Last archive sync   $(ago "$LATEST_SYNC_TS")  ${sync_tone}${LATEST_SYNC_STATUS:-?}${C_OFF}\n"
else
  printf "  Last archive sync   ${C_DIM}—${C_OFF}\n"
fi
if [ -n "$DATA_USAGE" ]; then
  printf "  data/ disk usage    $DATA_USAGE\n"
fi
echo

# Section: optional log tail
if [ "$SHOW_LOGS" = true ]; then
  printf "${C_BLD}▸ Recent errors${C_OFF}\n"
  for f in ui.err.log intraday.err.log archive-sync.err.log; do
    full="$LOG_DIR/$f"
    [ -f "$full" ] || continue
    printf "${C_DIM}  ── $f (last 5) ──${C_OFF}\n"
    tail -5 "$full" 2>/dev/null | sed "s/^/    /"
    echo
  done
fi

# ── exit code reflects overall health ─────────────────────────────
# Non-zero if UI is down or any required agent is unloaded (idle is OK for
# cron agents — they only run on their schedule).
if [ "$HTTP_CODE" != "200" ]; then exit 1; fi
for agent in "${AGENTS[@]}"; do
  [ "$(agent_state "$agent")" = "unloaded" ] && exit 1
done
exit 0
