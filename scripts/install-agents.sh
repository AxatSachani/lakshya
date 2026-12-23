#!/usr/bin/env bash
# Writes the macOS LaunchAgents that run lakshya in the background:
#   ui              dashboard + API server (always on, http://localhost:3737)
#   engine          intraday scan, every 5 minutes (skips itself outside market hours)
#   archive-sync    copies the day's ideas to Postgres, weekdays 15:45
#   archive-backup  pg_dump of the archive, daily 23:00
#   constituents    index constituents and weights, daily 06:00
#   levels          next-day levels, daily 16:00
#
# Existing files in ~/Library/LaunchAgents are never overwritten. Then run ./scripts/start.sh.
# Times are your Mac's local time; set them for IST market hours if you're elsewhere.
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LAUNCHD_DIR="$HOME/Library/LaunchAgents"
NODE_BIN="$(command -v node || true)"
LOG_DIR="$PROJECT_ROOT/data/logs"
PORT="${PORT:-3737}"

[ -n "$NODE_BIN" ] || { echo "node not found on PATH" >&2; exit 1; }
mkdir -p "$LAUNCHD_DIR" "$LOG_DIR"

# write_agent <name> <log-name> <workdir> <script> <schedule-xml> [extra args...]
write_agent() {
  local name="$1" log="$2" workdir="$3" script="$4" schedule="$5"; shift 5
  local label="com.tradingflow.$name" plist="$LAUNCHD_DIR/com.tradingflow.$name.plist"
  if [ -f "$plist" ]; then
    echo "  $label: already exists, left as is"
    return
  fi
  local args="    <string>$NODE_BIN</string>
    <string>$PROJECT_ROOT/$script</string>"
  for a in "$@"; do args="$args
    <string>$a</string>"; done
  cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
$args
  </array>
  <key>WorkingDirectory</key><string>$PROJECT_ROOT/$workdir</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(dirname "$NODE_BIN"):/usr/local/bin:/usr/bin:/bin</string>
    <key>PORT</key><string>$PORT</string>
  </dict>
  <key>StandardOutPath</key><string>$LOG_DIR/$log.out.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/$log.err.log</string>
$schedule
</dict>
</plist>
PLIST
  plutil -lint -s "$plist" && echo "  $label: written"
}

daily() { echo "  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>$1</integer><key>Minute</key><integer>$2</integer></dict>"; }
weekdays() {
  local out="  <key>StartCalendarInterval</key>
  <array>"
  for d in 1 2 3 4 5; do out="$out
    <dict><key>Weekday</key><integer>$d</integer><key>Hour</key><integer>$1</integer><key>Minute</key><integer>$2</integer></dict>"; done
  echo "$out
  </array>"
}

echo "Writing LaunchAgents for $PROJECT_ROOT"
write_agent ui ui ui ui/src/server.js "  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>"
write_agent engine intraday engine engine/intraday_scan.js "  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>300</integer>"
write_agent archive-sync archive-sync archive archive/scripts/sync_now.js "$(weekdays 15 45)" --cron
write_agent archive-backup archive-backup archive archive/scripts/backup.js "$(daily 23 0)"
write_agent constituents constituents archive archive/scripts/sync_constituents.js "$(daily 6 0)" --cron
write_agent levels levels angel-one angel-one/scripts/compute_levels.js "$(daily 16 0)"
echo "Done. Start everything with ./scripts/start.sh"
