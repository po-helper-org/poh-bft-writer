#!/usr/bin/env bash
# Живой E2E «Настройки → Интеграции → Confluence»: рекомендуемая страница — первой в окне отправки. На сервере:
#   bash ~/<DEPLOY_DIR>/harness/e2e-confluence-pinned.sh <ссылка на страницу> [<sessionId>]
# Входит администратором (кука из ADMIN_PASSWORD в harness/.env, не печатается), ничего не публикует.
set -euo pipefail
HARNESS=$(cd "$(dirname "$0")" && pwd)
PORTAL_DIR=$(cd "$HARNESS/.." && pwd)
export PATH="$HOME/.orbstack/bin:$PATH"
PORTAL_URL=${PORTAL_URL:-http://127.0.0.1:3082}
LINK=${1:?нужна ссылка на страницу Confluence}
SESSION=${2:-}
PW_VERSION=${PW_VERSION:-1.64.1}
IMAGE=mcr.microsoft.com/playwright:v$PW_VERSION-noble
OUT=$PORTAL_DIR/.e2e-live/confluence-pinned-$(date +%Y%m%d-%H%M%S)
mkdir -p "$OUT"
ADMIN_PASSWORD=$(grep -E '^ADMIN_PASSWORD=' "$HARNESS/.env" | tail -1 | cut -d= -f2-)
[ -n "$ADMIN_PASSWORD" ] || { echo "в harness/.env нет ADMIN_PASSWORD" >&2; exit 1; }
# Кука администратора — как после входа (admin.ts: HMAC пароля); ни пароль, ни кука не печатаются.
ADMIN_COOKIE=$(printf portal-admin-v1 | openssl dgst -sha256 -hmac "$ADMIN_PASSWORD" -r | cut -d' ' -f1)
unset ADMIN_PASSWORD
export ADMIN_COOKIE
docker image inspect "$IMAGE" > /dev/null 2>&1 || docker pull -q "$IMAGE" > /dev/null
echo "▸ рекомендуемые страницы Confluence: $PORTAL_URL → $OUT"
docker run --rm --network host --ipc host \
  -e PORTAL_URL="$PORTAL_URL" -e LIVE_SESSION="$SESSION" -e CF_PINNED="$LINK" -e ADMIN_COOKIE -e CI=1 \
  -v "$PORTAL_DIR/customer-form/e2e/live:/work/e2e/live:ro" -v "$OUT:/work/test-results" -w /work \
  "$IMAGE" bash -c "npm init -y > /dev/null && npm i -s --no-audit --no-fund @playwright/test@$PW_VERSION > /dev/null \
    && npx playwright test -c e2e/live/playwright.config.ts confluence-pinned; s=\$?; chown -R $(id -u):$(id -g) /work/test-results; exit \$s"
