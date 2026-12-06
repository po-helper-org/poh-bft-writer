#!/usr/bin/env bash
# Перенос жизненного цикла БФТ на общий Temporal сервера (ADR-0034). На сервере, под владельцем, без sudo.
#   bash harness/deploy/migrate-shared-temporal.sh            # --check: только проверки, ничего не меняет
#   bash harness/deploy/migrate-shared-temporal.sh --apply    # перенос
#   bash harness/deploy/migrate-shared-temporal.sh --rollback # вернуть свой Temporal портала (после --apply)
# Долго (сборка образов): запускать в фоне, например
#   systemd-run --user --unit=bft-temporal-migrate --collect bash ~/Projects/poh-bft-writer/harness/deploy/migrate-shared-temporal.sh --apply
#   journalctl --user -u bft-temporal-migrate -f
#
# Что делает --apply:
#   1. ключ пространства bft (server-infra: ~/.config/poh-temporal/keys/bft.key) → POH_TEMPORAL_KEY_BFT в harness/.env
#      портала (600, значение не печатается);
#   2. останавливает клиентов и прежний Temporal портала (контейнеры остаются — для отката), снимает дампы баз
#      temporal и temporal_visibility (той же версии 1.27.2, 4 шарда) и восстанавливает их в общий кластер;
#   3. поднимает общий Temporal, доcоздаёт его пространства (server-infra deploy/temporal-up.sh), сверяет число циклов;
#   4. выкладывает портал из клона main (как deploy-server.sh: git archive → каталог портала, сборка, start.sh)
#      с оверлеем, где клиенты ходят в общий кластер и шифруют payload ключом bft.
# Откат: прежний код портала и образы сохранены (каталог backups/, теги :pre-shared-temporal), базы прежнего
# Temporal не тронуты. События, записанные в общий кластер после переноса, при откате не возвращаются.
set -euo pipefail
MODE=${1:---check}
SRC=${SRC_DIR:-$HOME/Projects/poh-bft-writer}
PORTAL=${PORTAL_DIR:-$HOME/Projects/poh-bft-portal}
INFRA=${INFRA_DIR:-$HOME/Projects/server-infra}
KEYFILE=${POH_TEMPORAL_KEYS:-$HOME/.config/poh-temporal/keys}/bft.key
OLD=poh-bft-portal-temporal-1; OLD_UI=poh-bft-portal-temporal-ui-1; OLD_PG=poh-bft-portal-postgres-1
NEW=poh-temporal-temporal-1; NEW_UI=poh-temporal-ui-1; NEW_PG=poh-temporal-postgres-1
NEW_ADDR=100.101.251.2:7233
STATE=$HOME/backups/bft-shared-temporal
MARK=$PORTAL/harness/.shared-temporal
export COMPOSE_FILE=docker-compose.yml:docker-compose.server.yml COMPOSE_PROJECT_NAME=poh-bft-portal COMPOSE_BAKE=false
export TRACKER_SEED_URL=http://127.0.0.1:3084/api/v1   # трекер на сервере — 3084 (как в deploy-server.sh)

say() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*"; }
die() { say "✗ $*"; exit 1; }
tctl_new() { docker exec "$NEW" temporal "$@" --address "$NEW_ADDR"; }
count() { docker exec "$1" temporal workflow count -n bft ${3:+-q "$3"} --address "$2" 2>/dev/null | awk '/Total/{print $2}'; }
psql_in() { docker exec -i "$1" psql -U "$2" -d "${3:-postgres}" -v ON_ERROR_STOP=1 -qAt; }

preflight() {
  say "== проверки"
  [ -f "$SRC/bft-flow/src/temporal-codec.ts" ] || die "в $SRC нет кодека — клон main не обновлён"
  [ -d "$PORTAL/harness" ] || die "нет каталога портала $PORTAL/harness"
  [ -s "$KEYFILE" ] || die "нет ключа пространства bft ($KEYFILE) — server-infra deploy/temporal-up.sh"
  docker exec "$NEW" tctl --address "$NEW_ADDR" cluster health 2>/dev/null | grep -q SERVING || die "общий Temporal не SERVING"
  OLD_USER=$(docker exec "$OLD_PG" printenv POSTGRES_USER)
  for db in temporal temporal_visibility; do
    o=$(echo "SELECT curr_version FROM schema_version" | psql_in "$OLD_PG" "$OLD_USER" "$db")
    n=$(echo "SELECT curr_version FROM schema_version" | psql_in "$NEW_PG" temporal "$db")
    [ "$o" = "$n" ] || die "схема $db различается: портал $o, общий $n"
    say "  схема $db: $o — совпадает"
  done
  o=$(echo "SELECT count(*) FROM shards" | psql_in "$OLD_PG" "$OLD_USER" temporal)
  n=$(echo "SELECT count(*) FROM shards" | psql_in "$NEW_PG" temporal temporal)
  [ "$o" = "$n" ] || die "число шардов истории различается: портал $o, общий $n"
  say "  шардов истории: $o — совпадает"
  avail=$(df -Pm "$HOME" | awk 'NR==2{print $4}')
  [ "${avail:-0}" -gt 2048 ] || die "мало места на диске: ${avail} МБ"
  say "  диск: ${avail} МБ свободно"
}

apply() {
  [ -e "$MARK" ] && die "перенос уже выполнен ($MARK)"
  preflight
  mkdir -p "$STATE"; chmod 700 "$STATE"
  if [ "$(docker inspect -f '{{.State.Running}}' "$OLD" 2>/dev/null)" = true ]; then
    OLD_TOTAL=$(count "$OLD" "$OLD:7233"); OLD_RUN=$(count "$OLD" "$OLD:7233" "ExecutionStatus='Running'")
    echo "$OLD_TOTAL $OLD_RUN" > "$STATE/counts"
  fi
  read -r OLD_TOTAL OLD_RUN < "$STATE/counts" || die "нет счётчиков прежнего кластера"
  say "  прежний кластер: циклов $OLD_TOTAL, живых $OLD_RUN"

  say "== ключ пространства bft → harness/.env портала"
  ( umask 077; cd "$PORTAL/harness"; touch .env; chmod 600 .env
    grep -v '^POH_TEMPORAL_KEY_BFT=' .env > .env.tmp || true
    printf 'POH_TEMPORAL_KEY_BFT=%s\n' "$(tr -d '[:space:]' < "$KEYFILE")" >> .env.tmp; mv .env.tmp .env; chmod 600 .env )
  say "  записан (значение не выводится)"

  say "== копия кода портала и образов для отката"
  rsync -a --delete --exclude '.cortex-vault/' --exclude '.e2e-live/' "$PORTAL/" "$STATE/portal/"
  for img in poh-harness-web poh-bft-flow; do docker tag "$img:local" "$img:pre-shared-temporal"; done

  say "== остановка клиентов и прежнего Temporal (контейнеры остаются)"
  docker stop poh-bft-portal-bft-flow-1 poh-bft-portal-confluence-publisher-1 "$OLD_UI" "$OLD" >/dev/null
  say "== дампы прежних баз"
  for db in temporal temporal_visibility; do
    docker exec "$OLD_PG" pg_dump -U "$OLD_USER" -Fc "$db" > "$STATE/old-$db.dump"
    [ -s "$STATE/new-$db.dump" ] || docker exec "$NEW_PG" pg_dump -U temporal -Fc "$db" > "$STATE/new-$db.dump"   # повтор не затирает исходный дамп
    say "  $db: $(du -h "$STATE/old-$db.dump" | cut -f1)"
  done

  say "== восстановление в общий кластер"
  docker stop "$NEW" "$NEW_UI" >/dev/null
  for db in temporal temporal_visibility; do
    printf 'DROP DATABASE IF EXISTS %s;\nCREATE DATABASE %s OWNER temporal;\n' "$db" "$db" | psql_in "$NEW_PG" temporal
    docker exec -i "$NEW_PG" pg_restore -U temporal -d "$db" --no-owner --role=temporal --exit-on-error < "$STATE/old-$db.dump"
  done
  docker start "$NEW" "$NEW_UI" >/dev/null
  for _ in $(seq 1 60); do docker exec "$NEW" tctl --address "$NEW_ADDR" cluster health 2>/dev/null | grep -q SERVING && break; sleep 3; done
  docker exec "$NEW" tctl --address "$NEW_ADDR" cluster health 2>/dev/null | grep -q SERVING || die "общий Temporal не поднялся — --rollback"
  # без COMPOSE_* портала: иначе компоуз общего кластера примет проект poh-bft-portal за свой
  env -u COMPOSE_FILE -u COMPOSE_PROJECT_NAME bash "$INFRA/deploy/temporal-up.sh" | tail -2
  NEW_TOTAL=$(count "$NEW" "$NEW_ADDR"); NEW_RUN=$(count "$NEW" "$NEW_ADDR" "ExecutionStatus='Running'")
  say "  общий кластер: циклов $NEW_TOTAL, живых $NEW_RUN"
  [ "$NEW_TOTAL" = "$OLD_TOTAL" ] && [ "$NEW_RUN" = "$OLD_RUN" ] || die "число циклов не сошлось — --rollback"

  say "== выкладка портала из клона main ($(git -C "$SRC" rev-parse --short HEAD))"
  TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
  git -C "$SRC" archive --format=tar HEAD | tar -x -C "$TMP"
  git -C "$SRC" rev-parse --short HEAD > "$TMP/harness/.deployed-rev"
  rsync -a --delete --exclude 'harness/.env' --exclude 'harness/.last-url' --exclude '.cortex-vault/' --exclude '.e2e-live/' "$TMP/" "$PORTAL/"
  cd "$PORTAL/harness"
  docker compose config -q || die "compose портала не собирается — --rollback"
  docker build --network host -q -f harness-web/Dockerfile -t poh-harness-web:local .. > /dev/null
  docker compose build -q bft-flow
  ./start.sh --no-open --no-build
  docker compose up -d --force-recreate customer-web bft-flow confluence-publisher temporal-ui > /dev/null
  verify
  date -Is > "$MARK"
  say "✓ перенесено. Прежний Temporal портала остановлен, его базы не тронуты; удалить — отдельным шагом после приёмки."
}

verify() {
  say "== проверка"
  cd "$PORTAL/harness"
  for _ in $(seq 1 60); do
    st=$(docker compose ps --format '{{.Service}} {{.Health}}' bft-flow confluence-publisher customer-web temporal-ui)
    echo "$st" | grep -qv ' healthy$' || break; sleep 5
  done
  echo "$st" | sed 's/^/  /'
  echo "$st" | grep -qv ' healthy$' && die "не все сервисы healthy"
  docker logs poh-bft-portal-bft-flow-1 2>&1 | grep -q 'шифрование вкл' || die "bft-flow без шифрования"
  code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3082/)
  [ "$code" = 200 ] || die "портал 127.0.0.1:3082 → $code"
  say "  портал 200, bft-flow: шифрование вкл"
  w=$(docker exec "$NEW" temporal workflow list -n bft -q "ExecutionStatus='Running'" --limit 1 --address "$NEW_ADDR" -o json 2>/dev/null \
      | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d[0]["execution"]["workflowId"] if d else "")')
  if [ -n "$w" ]; then
    docker exec "$NEW" temporal workflow query -n bft -w "$w" --type status --address "$NEW_ADDR" >/dev/null 2>&1 \
      && say "  цикл $w отвечает на запрос — воркер обрабатывает перенесённую историю" || die "цикл $w не отвечает на запрос"
  fi
}

rollback() {
  [ -d "$STATE/portal" ] || die "нет копии портала $STATE/portal"
  say "== откат: прежний код портала и образы, свой Temporal портала"
  rsync -a --delete --exclude 'harness/.env' --exclude '.cortex-vault/' --exclude '.e2e-live/' "$STATE/portal/" "$PORTAL/"
  for img in poh-harness-web poh-bft-flow; do docker tag "$img:pre-shared-temporal" "$img:local"; done
  cd "$PORTAL/harness"
  docker start "$OLD" "$OLD_UI" >/dev/null
  ./start.sh --no-open --no-build
  docker compose up -d --force-recreate customer-web bft-flow confluence-publisher temporal-ui > /dev/null
  rm -f "$MARK"
  say "✓ портал снова на своём Temporal. Общий кластер не тронут (там копия баз БФТ на момент переноса)."
}

case "$MODE" in
  --check) preflight; say "проверки пройдены; перенос — --apply" ;;
  --apply) apply ;;
  --verify) verify ;;
  --rollback) rollback ;;
  *) die "режим: --check | --apply | --verify | --rollback" ;;
esac
