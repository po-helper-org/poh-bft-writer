#!/usr/bin/env bash
# Ставит сторожа DNS корпоративной сети (corp-dns-watch.sh) таймером systemd --user:
# раз в минуту. Идемпотентно; deploy-server.sh вызывает его каждой выкладкой.
# Запускать НА сервере под пользователем сервера (не root):
#   bash ~/<DEPLOY_DIR>/harness/deploy/install-corp-dns-watch.sh
#   systemctl --user disable --now corp-dns-watch.timer     # отключить
set -euo pipefail
[ "$(id -u)" != 0 ] || { echo "Запускать под пользователем сервера, не под root" >&2; exit 1; }

HERE=$(cd "$(dirname "$0")" && pwd)
UNIT_DIR=$HOME/.config/systemd/user
mkdir -p "$UNIT_DIR"
cat > "$UNIT_DIR/corp-dns-watch.service" <<EOF
[Unit]
Description=Портал БФТ: DNS корпоративной сети в контейнерах как на сервере

[Service]
Type=oneshot
ExecStart=/usr/bin/env bash $HERE/corp-dns-watch.sh
EOF
cat > "$UNIT_DIR/corp-dns-watch.timer" <<EOF
[Unit]
Description=Портал БФТ: сторож DNS корпоративной сети, раз в минуту

[Timer]
OnBootSec=2min
OnUnitActiveSec=1min
AccuracySec=10s

[Install]
WantedBy=timers.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now corp-dns-watch.timer > /dev/null
echo "✓ сторож DNS корпоративной сети: таймер corp-dns-watch раз в минуту"
