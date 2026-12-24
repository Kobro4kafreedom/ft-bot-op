#!/bin/sh
set -eu

export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-$(mktemp -d)}"
chmod 700 "$XDG_RUNTIME_DIR"

rustdesk_config="$XDG_CONFIG_HOME/rustdesk/RustDesk2.toml"
mkdir -p "$(dirname "$rustdesk_config")"
if [ ! -f "$rustdesk_config" ]; then
  cp /usr/local/share/ft-bot/rustdesk-network.toml "$rustdesk_config"
fi

# The graphical client, OCR and the bot all share one isolated X server.
exec dbus-run-session -- xvfb-run -a -s '-screen 0 1920x1080x24 -nolisten tcp' \
  sh -c 'openbox >/tmp/ft-bot-openbox.log 2>&1 & exec "$@"' sh "$@"
