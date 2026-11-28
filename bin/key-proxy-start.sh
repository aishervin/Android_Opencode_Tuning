#!/usr/bin/env bash
# key-proxy-start.sh <name> <port> <base-url> <keys-env-file>
# Keeps bank-proxy.js alive with auto-respawn. Self-locating (no hardcoded paths).
set -u
NAME="${1:?name}"
PORT="${2:?port}"
BASE="${3:?base-url}"
KEYS_ENV="${4:?keys-file}"

BIN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROXY="${BANK_PROXY:-$BIN_DIR/bank-proxy.js}"
LOG_DIR="${BANK_LOG_DIR:-$HOME/.local/share/opencode/log}"
LOG="$LOG_DIR/$NAME-proxy.log"
PIDFILE="${TMPDIR:-/tmp}/$NAME-proxy-supervisor.pid"
PORT_PIDFILE="${TMPDIR:-/tmp}/proxy-$PORT.pid"

[ -f "$KEYS_ENV" ] || { echo "[$NAME] missing $KEYS_ENV"; exit 1; }
[ -f "$PROXY" ] || { echo "[$NAME] missing $PROXY"; exit 1; }
command -v node >/dev/null 2>&1 || { echo "[$NAME] node not found"; exit 1; }

set -a; . "$KEYS_ENV"; set +a
[ -n "${KEYS:-}" ] || { echo "[$NAME] no KEYS in $KEYS_ENV"; exit 1; }

# optional per-provider tuning: $BANK_TUNING or ~/.config/<name>-proxy.env
TUNING="${BANK_TUNING:-$HOME/.config/$NAME-proxy.env}"
if [ -f "$TUNING" ]; then set -a; . "$TUNING"; set +a; fi
export PROXY_NAME="$NAME"

port_up() { curl -s -m 1 -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; }

if [ "${FORCE:-0}" = "1" ]; then
  [ -f "$PIDFILE" ] && { kill "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null; rm -f "$PIDFILE"; }
  [ -f "$PORT_PIDFILE" ] && { kill "$(cat "$PORT_PIDFILE" 2>/dev/null)" 2>/dev/null; rm -f "$PORT_PIDFILE"; }
  sleep 1
fi

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null; then
  echo "[$NAME] supervisor already running (pid $(cat "$PIDFILE"))"; exit 0
fi
if port_up; then echo "[$NAME] something already listens on :$PORT"; exit 0; fi

mkdir -p "$LOG_DIR"
echo "[$NAME] starting on :$PORT -> $BASE $(date -u +%FT%TZ)" >> "$LOG"

(
  trap 'echo "[$NAME] supervisor stopping $(date -u +%FT%TZ)" >> "$LOG"; exit 0' TERM INT
  while :; do
    PROXY_KEYS="$KEYS" PROXY_BASE_URL="$BASE" PROXY_PORT="$PORT" node "$PROXY" >> "$LOG" 2>&1
    rc=$?
    if port_up; then
      echo "[$NAME] another instance owns :$PORT, standby $(date -u +%FT%TZ)" >> "$LOG"; sleep 10; continue
    fi
    echo "[$NAME] exited (rc=$rc), respawn in 3s $(date -u +%FT%TZ)" >> "$LOG"; sleep 3
  done
) >/dev/null 2>&1 &
echo $! > "$PIDFILE"
disown 2>/dev/null || true
for _ in $(seq 1 20); do port_up && break; sleep 0.25; done
if port_up; then echo "[$NAME] up on :$PORT (supervisor $(cat "$PIDFILE"))"; else echo "[$NAME] FAILED - check $LOG"; fi
