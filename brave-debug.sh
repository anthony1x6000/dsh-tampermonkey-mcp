#!/usr/bin/env bash
set -euo pipefail

# Launch Flatpak Brave with the DevTools endpoint used by tampermonkey-mcp.
# Quit any running Brave instance first; a new command line cannot enable
# remote debugging on an already-running browser process.
PORT="${TAMPERMONKEY_MCP_CDP_PORT:-9222}"
exec flatpak run com.brave.Browser \
  --remote-debugging-port="$PORT" \
  --remote-allow-origins='*' \
  --restore-last-session \
  "$@"
