#!/usr/bin/env bash
# Installs the AI Apply Claude bridge as a systemd *user* service so it starts automatically at login.
# Usage: bash bridge/install-linux.sh        (uninstall: bash bridge/install-linux.sh --uninstall)
set -euo pipefail

SERVICE=aiapply-bridge
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT="$UNIT_DIR/$SERVICE.service"

if [[ "${1:-}" == "--uninstall" ]]; then
  systemctl --user disable --now "$SERVICE" 2>/dev/null || true
  rm -f "$UNIT"
  systemctl --user daemon-reload
  echo "Removed $SERVICE."
  exit 0
fi

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/claude-bridge.mjs"
NODE="$(command -v node || true)"
CLAUDE="$(command -v claude || true)"

[[ -n "$NODE" ]] || { echo "Node.js 18+ is required (https://nodejs.org)"; exit 1; }
[[ -n "$CLAUDE" ]] || { echo "Claude Code not found. Install it: npm install -g @anthropic-ai/claude-code   then run: claude   (and log in)"; exit 1; }

mkdir -p "$UNIT_DIR"
cat > "$UNIT" <<EOF
[Unit]
Description=AI Apply Claude Code bridge
After=network.target

[Service]
ExecStart=$NODE $SCRIPT
Environment=PATH=$(dirname "$CLAUDE"):$(dirname "$NODE"):/usr/local/bin:/usr/bin:/bin
Environment=CLAUDE_BIN=$CLAUDE
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now "$SERVICE"
sleep 1
echo
echo "✓ $SERVICE is running on http://127.0.0.1:8787/v1"
echo "  Logs:   journalctl --user -u $SERVICE -f"
echo "  Token:  $("$NODE" "$SCRIPT" --token)"
echo
echo "In AI Apply settings → AI provider, choose 'Claude Code (your Claude subscription)' and paste the token."
