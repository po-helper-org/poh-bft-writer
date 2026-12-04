#!/usr/bin/env bash
# Сторож DNS корпоративной сети: контейнеры портала видят те же адреса, что и сервер.
#
# Сервер ходит в корпоративные Confluence и JIRA через VPN: правильный (внутренний)
# адрес даёт DNS VPN. Переподключение VPN переписывает /etc/resolv.conf сервера, а
# контейнер держит копию DNS с момента своего старта. Если VPN переподключился, пока
# DNS VPN не было, контейнер уходит на публичный адрес того же имени — чужой узел,
# TLS «не тот сертификат», публикация «Confluence не ответил (fetch failed)».
#
# Раз в минуту (таймер systemd --user corp-dns-watch, ставит install-corp-dns-watch.sh):
# для каждого имени (хосты CONFLUENCE_PUBLISH_URL и JIRA_BASE_URL из harness/.env плюс
# CORP_DNS_PROBE_HOSTS через запятую) сравнивает адрес на сервере и в контейнере.
# Разошлись два раза подряд и сервер видит имя, — перезапуск этого контейнера (Docker
# при старте берёт актуальный DNS). Во время выкладки (идёт docker compose/build) молчит.
#
#   bash corp-dns-watch.sh          # одна проверка (для таймера)
#   bash corp-dns-watch.sh --dry    # только показать, ничего не перезапускать
set -uo pipefail

DRY=0
[ "${1:-}" = "--dry" ] && DRY=1
HARNESS=$(cd "$(dirname "$0")/.." && pwd)
PROJECT=${COMPOSE_PROJECT_NAME:-poh-bft-portal}
CONTAINERS=${CORP_DNS_CONTAINERS:-confluence-publisher customer-web bft-flow}
STATE=${XDG_STATE_HOME:-$HOME/.local/state}/corp-dns-watch
mkdir -p "$STATE"

env_value() { grep -E "^$1=" "$HARNESS/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '"'"'"; }
host_of() { printf '%s' "$1" | sed -E 's#^[a-zA-Z]+://##; s#[/:?].*$##'; }

hosts=""
for var in CONFLUENCE_PUBLISH_URL JIRA_BASE_URL; do
  h=$(host_of "$(env_value "$var")"); [ -n "$h" ] && hosts="$hosts $h"
done
for h in $(env_value CORP_DNS_PROBE_HOSTS | tr ',' ' '); do hosts="$hosts $h"; done
[ -n "${hosts// /}" ] || exit 0

# Выкладка пересоздаёт контейнеры сама — не мешать ей.
pgrep -f "docker(-compose| compose) (up|build)|docker build" > /dev/null && exit 0

# Без ассоциативных массивов (переносимо): к перезапуску — файлы в $STATE/restart.
rm -rf "$STATE/restart"; mkdir -p "$STATE/restart"
for name in $hosts; do
  want=$(getent hosts "$name" | awk '{print $1; exit}')
  [ -n "$want" ] || continue               # сервер сам не видит имя (VPN лежит) — перезапуск не поможет
  for svc in $CONTAINERS; do
    c="$PROJECT-$svc-1"
    docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null | grep -q true || continue
    got=$(docker exec "$c" node -e "require('dns').promises.lookup(process.argv[1]).then(a=>console.log(a.address)).catch(()=>console.log('-'))" "$name" 2>/dev/null)
    key="$STATE/seen-$svc-$name"
    if [ "$got" = "$want" ]; then rm -f "$key"; continue; fi
    # Два раза подряд: разовый сбой резолвера не повод перезапускать.
    if [ -f "$key" ]; then echo "$name: сервер $want, контейнер ${got:--}" > "$STATE/restart/$svc"; else touch "$key"; fi
  done
done

for f in "$STATE"/restart/*; do
  [ -f "$f" ] || continue
  svc=$(basename "$f")
  msg="DNS разошёлся ($(cat "$f")) — перезапуск $svc"
  if [ "$DRY" = 1 ]; then echo "[dry] $msg"; continue; fi
  logger -t corp-dns-watch "$msg" 2>/dev/null || true
  echo "$(date -Iseconds 2>/dev/null || date) $msg" >> "$STATE/restarts.log"
  docker restart "$PROJECT-$svc-1" > /dev/null && rm -f "$STATE/seen-$svc-"*
done
exit 0
