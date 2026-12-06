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
# для каждого имени сравнивает адрес на сервере и в контейнере. Имена:
#   - CORP_DNS_PROBE_HOSTS из harness/.env (через запятую; задаётся в server.env);
#   - хост CONFLUENCE_PUBLISH_URL из harness/.env;
#   - хост jiraBrowse из настроек портала («Интеграции → JIRA», portal-settings/jira.json
#     в контейнере customer-web) — адрес JIRA в окружении больше не хранится.
# Разошлись два раза подряд и сервер видит имя, — перезапуск этого контейнера (Docker
# при старте берёт актуальный DNS). Во время выкладки молчит: выкладка держит замок
# ~/<каталог портала>/.deploy.lock (deploy-server.sh), сторож берёт его же без ожидания.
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

# Выкладка пересоздаёт контейнеры сама — не мешать ей: замок занят — выходим молча.
# fd 9 держится до конца проверки, чтобы выкладка не началась посреди перезапуска.
LOCK=${CORP_DNS_LOCK:-$(dirname "$HARNESS")/.deploy.lock}
if command -v flock > /dev/null; then
  exec 9>> "$LOCK" || exit 0
  flock -n 9 || exit 0
else
  # Нет flock (не Linux) — по-старому: идёт сборка или подъём контейнеров — молчим.
  pgrep -f "docker(-compose| compose) (up|build)|docker build" > /dev/null && exit 0
fi

# Адрес JIRA — переменная jiraBrowse настроек портала (её читает customer-web).
jira_browse() {
  docker exec "$PROJECT-customer-web-1" node -e "try{const p=require('path').join(process.env.DSH_HOME||'/data','portal-settings','jira.json');console.log((JSON.parse(require('fs').readFileSync(p,'utf8')).vars||{}).jiraBrowse||'')}catch{}" 2>/dev/null
}

hosts=""
for h in $(env_value CORP_DNS_PROBE_HOSTS | tr ',' ' '); do hosts="$hosts $h"; done
for url in "$(env_value CONFLUENCE_PUBLISH_URL)" "$(jira_browse)"; do
  h=$(host_of "$url"); [ -n "$h" ] && case " $hosts " in *" $h "*) ;; *) hosts="$hosts $h" ;; esac
done
[ -n "${hosts// /}" ] || exit 0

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
