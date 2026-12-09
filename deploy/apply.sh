#!/usr/bin/env bash
# Шаг автодеплоя (poh-autodeploy, server-infra ADR 0010): после слияния в main клон ~/Projects/poh-bft-writer
# уже обновлён — этот шаг выкладывает портал заказчика (docker-образ, customer-web, bft-flow) из него же.
# Идемпотентный, без sudo, под владельцем портала. Включается явно (ADR 0014, ревизия 2026-12-09):
#   harness/deploy/server.env в этом клоне с DEPLOY_HOST=local; нет файла или DEPLOY_HOST другой — шаг молча
#   пропускается (код 0), чтобы автодеплой не откатывал клон. Остальные значения — как в server.env.example.
# Выкладывается, только если с прошлой выкладки (harness/.deployed-rev) менялось то, что попадает в образ
# (plugin, customer-form, bft-manager, data-sources, speech-ru, skills, bft-flow, harness, кроме harness/docs);
# правки документации и README портал не пересобирают.
# Вся работа — harness/deploy-server.sh (замок, «только поверх выложенного», сборка, проверка 200, .deployed-rev).
# Упал шаг — автодеплой откатит клон, пришлёт алерт и повторит не раньше чем через час или на новом коммите.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
ENVF="$ROOT/harness/deploy/server.env"
if [ ! -f "$ENVF" ]; then
  echo "▸ портал: автодеплой не включён — нет harness/deploy/server.env (DEPLOY_HOST=local), пропуск"
  exit 0
fi
set -a
# shellcheck source=/dev/null
. "$ENVF"
set +a
if [ "${DEPLOY_HOST:-}" != local ]; then
  echo "▸ портал: в server.env DEPLOY_HOST=${DEPLOY_HOST:-} (не local) — автодеплой выключен, пропуск"
  exit 0
fi
: "${DEPLOY_DIR:?в server.env не задан DEPLOY_DIR}"

DEPLOYED=$(tr -d '[:space:]' < "$HOME/$DEPLOY_DIR/harness/.deployed-rev" 2>/dev/null || true)
if [ -n "$DEPLOYED" ] && git -C "$ROOT" cat-file -e "$DEPLOYED^{commit}" 2>/dev/null; then
  CHANGED=$(git -C "$ROOT" diff --name-only "$DEPLOYED" HEAD -- \
    plugin customer-form bft-manager data-sources speech-ru skills bft-flow harness \
    ':(exclude)harness/docs' ':(exclude)harness/README.md')
  if [ -z "$CHANGED" ]; then
    echo "▸ портал: с выложенной ${DEPLOYED:0:7} в образ ничего не менялось — выкладка не нужна"
    exit 0
  fi
  echo "▸ портал: изменилось с ${DEPLOYED:0:7}: $(printf '%s\n' "$CHANGED" | wc -l) файл(ов)"
fi
exec bash "$ROOT/harness/deploy-server.sh"
