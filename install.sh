#!/usr/bin/env bash
# shen-bank install.sh — one-shot installer for the OpenCode key-bank.
# Safe to re-run. Usage:  bash install.sh [--yes] [--no-cron]
set -u
YES=0; NOCRON=0
for a in "$@"; do
  case "$a" in
    --yes|-y) YES=1 ;;
    --no-cron) NOCRON=1 ;;
    *) ;;
  esac
done
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KB_HOME="${KB_HOME:-$HOME/.config/keybank}"
say(){ printf '\033[36m[install]\033[0m %s\n' "$*"; }
err(){ printf '\033[31m[install]\033[0m %s\n' "$*" >&2; }

# 1. node
if ! command -v node >/dev/null 2>&1; then
  say "node not found — trying to install it"
  if command -v pkg >/dev/null 2>&1; then
    pkg install -y nodejs || err "run: pkg install nodejs"
  elif command -v apt-get >/dev/null 2>&1; then
    (apt-get update -y && apt-get install -y nodejs) || err "run: apt-get install nodejs"
  else
    err "install Node.js 18+ and re-run"
  fi
fi
command -v node >/dev/null 2>&1 || { err "node is required"; exit 1; }

# 2. curl
command -v curl >/dev/null 2>&1 || { say "curl missing"; command -v pkg >/dev/null 2>&1 && pkg install -y curl; }

# 3. install files
say "installing into $KB_HOME"
SHEN_NO_CRON="$NOCRON" KB_HOME="$KB_HOME" SHEN_BANK_SRC="$SRC" bash "$SRC/bin/shen-bank" setup || exit 1

# 4. optional cron
if [ "$NOCRON" = 0 ] && command -v crontab >/dev/null 2>&1; then
  LINE="*/5 * * * * $KB_HOME/bin/shen-bank watchdog >/dev/null 2>&1"
  ( crontab -l 2>/dev/null | grep -v 'shen-bank watchdog'; echo "$LINE" ) | crontab - 2>/dev/null \
    && say "watchdog cron installed (every 5 min)"
fi

command -v crond >/dev/null 2>&1 || { command -v cron >/dev/null 2>&1 || say "note: no cron daemon; watchdog runs on shell start"; }

say "done. verify with:  shen-bank doctor"
cat <<'EOF'

  Add a provider (any OpenAI-compatible API):
    shen-bank provider add nvidia --base https://integrate.api.nvidia.com/v1 --catalog nvidia
    shen-bank key add nvidia nvapi-XXXXXXXX

  Then restart OpenCode so the new models appear:
    opencode pair --remote      (if you use the Android client)
  or just reopen the TUI.
EOF
