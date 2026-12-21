# syntax=docker/dockerfile:1
# Харнесс-контейнер: dsh web + poh-bft-plugin + скиллы + провайдер z.ai.
# Контекст сборки — КОРЕНЬ репозитория (см. compose: context: ..).
#
#   docker build -f harness/harness-web/Dockerfile -t poh-harness-web:local .
#
# Стадии: npm 11 (общая база) → сборка плагинов → профиль (npm, пин версии dsh) → рантайм.
# Пакеты с lock-файлом в git ставятся `npm ci` (ровно зафиксированные версии); `npm install`
# — только там, где lock-файла нет: доска «Планирования», speech-ru и профиль из шаблона.

# node:24 — минимум ядра dsh 0.3 (engines: ^24.22.3 || >=26.13.1); на node:22 профиль
# 0.3 ставится только с предупреждением EBADENGINE. Тег двигается вперёд (24.x).
# npm 11 закреплён явно (тот же, что в lock-файлах customer-form/bft-manager/data-sources:
# npm ci сверяет lockfileVersion и peer-набор); без lock-файла npm 10 из старой базы
# падал на разборе peer-набора («edgesOut» в arborist).
FROM node:24-bookworm-slim AS npm11
# Мёртвые NS (10.96.60.x от прошлого VPN-туннеля) BuildKit ставит первыми в resolv.conf
# RUN-шагов; /etc/resolv.conf там read-only. Быстрые таймауты glibc (timeout:1 attempts:1)
# переводят резолв на живые корп-DNS 188.93.x за ~2 с вместо 10+ — pnpm/npm/apt переживают.
# Только сборочные стадии: в runtime-образ ENV не попадает.
ENV RES_OPTIONS="timeout:1 attempts:1"
RUN node -e "const [a,b,c]=process.versions.node.split('.').map(Number), v=a*1e6+b*1e3+c; const ok=(a===24&&v>=24022003)||(a===26&&v>=26013001)||a>26; if(!ok){ console.error('node '+process.versions.node+' не проходит engines @deepseek-ai/dsh 0.3 (^24.22.3 || >=26.13.1)'); process.exit(1) }" \
 && npm install -g npm@11.20.0 --no-audit --no-fund

FROM npm11 AS plugins
WORKDIR /src
RUN corepack enable && corepack prepare pnpm@11.7.0 --activate
COPY plugin/package.json plugin/pnpm-lock.yaml plugin/tsconfig*.json plugin/tsdown.config.ts ./plugin/
COPY plugin/src ./plugin/src
COPY plugin/cordis.patch.yml ./plugin/
RUN cd plugin && pnpm install --frozen-lockfile && pnpm build
# customer-form (ADR-0007): npm ci по lock-файлу
COPY customer-form/package.json customer-form/package-lock.json customer-form/tsconfig*.json customer-form/tsdown.config.ts ./customer-form/
COPY customer-form/src ./customer-form/src
COPY customer-form/scripts/export-document.mjs ./customer-form/scripts/
COPY customer-form/cordis.patch.yml ./customer-form/
RUN cd customer-form && npm ci --no-audit --no-fund && npm run build
# Доска «Планирования» (ADR-0025): Excalidraw одним бандлом board.js/board.css, без CDN; node_modules не берём дальше.
# Lock-файла нет — npm install.
COPY customer-form/board/package.json customer-form/board/build.mjs ./customer-form/board/
COPY customer-form/board/src ./customer-form/board/src
RUN cd customer-form/board && npm install --no-audit --no-fund && npm run build && rm -rf node_modules
# bft-manager (ADR-0009): «Управление БФТ» для PO поверх API Vikunja
COPY bft-manager/package.json bft-manager/package-lock.json bft-manager/tsconfig*.json bft-manager/tsdown.config.ts bft-manager/cordis.patch.yml ./bft-manager/
COPY bft-manager/src ./bft-manager/src
COPY bft-manager/test ./bft-manager/test
RUN cd bft-manager && npm ci --no-audit --no-fund && npm run build && npm test
# data-sources: Jira/Confluence через шлюз источников по токену (только чтение, ADR-0015)
COPY data-sources/package.json data-sources/package-lock.json data-sources/tsconfig*.json data-sources/tsdown.config.ts data-sources/cordis.patch.yml ./data-sources/
COPY data-sources/src ./data-sources/src
COPY data-sources/test ./data-sources/test
RUN cd data-sources && npm ci --no-audit --no-fund && npm run build && npm test
# speech-ru (ADR-0008): распознавание русской речи для голосового ввода; lock-файла нет — npm install
COPY speech-ru/package.json speech-ru/tsconfig.json speech-ru/cordis.patch.yml ./speech-ru/
COPY speech-ru/src ./speech-ru/src
COPY speech-ru/test ./speech-ru/test
RUN cd speech-ru && npm install --no-audit --no-fund && npm test

# Профиль собирается из шаблона package.json.in — lock-файла нет, npm 11 из базы.
FROM npm11 AS diagram-library
WORKDIR /mermaid
RUN npm pack mermaid@10.9.1 --silent && tar -xzf mermaid-10.9.1.tgz package/dist/mermaid.min.js

FROM npm11 AS profile
# 0.2.2-rc.1 → 0.3.0-rc.4 (21.12.2026): ядро 0.3 перевозит аутентификацию в
# dsh-host-authentication-token (патч ниже — на обработчике authorize службы connection),
# убирает пакет dsh-client-ui-settings-plugins, требует cordis ~4.2 и Node 24.22.3+.
ARG DSH_VERSION=0.3.0-rc.4
WORKDIR /seed
COPY harness/profile/package.json.in ./package.json.in
COPY --from=plugins /src/plugin ./plugin
COPY --from=plugins /src/customer-form ./customer-form
COPY --from=plugins /src/speech-ru ./speech-ru
COPY --from=plugins /src/bft-manager ./bft-manager
COPY --from=plugins /src/data-sources ./data-sources
# npm для file:-зависимостей ставит СИМЛИНК (node_modules/poh-bft-plugin -> ../plugin).
# Заменяем его на реальную копию и удаляем источник: бандл живёт в node_modules
# самодостаточно (files-пакета хватает: lib + cordis.patch.yml).
COPY harness/profile/customer.json.in ./customer.json.in
RUN sed "s/__DSH_VERSION__/${DSH_VERSION}/g" package.json.in > package.json \
 && sed "s/__DSH_VERSION__/${DSH_VERSION}/g" customer.json.in > customer.json \
 && npm install --omit=dev --no-audit --no-fund \
 && rm -rf node_modules/poh-bft-plugin node_modules/customer-form node_modules/speech-ru node_modules/bft-manager node_modules/data-sources \
 && cp -R plugin node_modules/poh-bft-plugin \
 && cp -R customer-form node_modules/customer-form \
 && cp -R speech-ru node_modules/speech-ru \
 && cp -R bft-manager node_modules/bft-manager \
 && cp -R data-sources node_modules/data-sources \
 && node -e "const p=require('./node_modules/poh-bft-plugin/package.json'); if(!p.exports || !p.exports['./client']) process.exit(1)" \
 && node -e "const c=require('./node_modules/customer-form/package.json'); if(!c.exports || !c.exports['./client']) process.exit(1)" \
 && node -e "const b=require('./node_modules/bft-manager/package.json'); if(!b.exports || !b.exports['./client']) process.exit(1)" \
 && node -e "const d=require('./node_modules/data-sources/package.json'); if(!d.exports || !d.exports['./client']) process.exit(1)" \
 && rm -rf plugin customer-form speech-ru bft-manager data-sources node_modules/poh-bft-plugin/node_modules node_modules/customer-form/node_modules node_modules/speech-ru/node_modules node_modules/bft-manager/node_modules node_modules/data-sources/node_modules \
 && npm cache clean --force

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production DSH_HOME=/data
# socat: dsh сознательно отказывается биндить 0.0.0.0 (RCE-безопасность CLI),
# поэтому он слушает loopback-КОНТЕЙНЕРА, а наружу (внутрь compose-сети)
# публикует socat. Публикация наружу хоста — по-прежнему HARNESS_BIND
# (127.0.0.1 по умолчанию): конверт безопасности тот же, что у нативного dsh.
# python3: линтер и страница ревью быстрой версии БФТ портала (bft-lint.py,
# bft-html-export.py — только стандартная библиотека).
# pandoc + weasyprint: выгрузка документа БФТ в .docx и .pdf (ADR-0012);
# fonts-dejavu — кириллица в PDF. plantuml (Debian, с JRE) — схема сценария приёмки
# картинкой в .pdf/.docx; рендер локальный, текст требований наружу не уходит.
RUN RES_OPTIONS="timeout:1 attempts:1" apt-get update && apt-get install -y --no-install-recommends socat python3 pandoc weasyprint chromium-headless-shell fonts-dejavu-core plantuml \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=plugins /src/customer-form/node_modules/playwright-core /opt/bft-render/node_modules/playwright-core
COPY --from=diagram-library /mermaid/package/dist/mermaid.min.js /opt/bft-render/mermaid.min.js
# dsh-CLI из профиля: один пин на весь набор @deepseek-ai/dsh-* (ADR-0002).
COPY --from=profile /seed/node_modules ./node_modules
# Открытый доступ (без кода/токена, rev5): любой сетевой запрос допускается как общий
# owner-Peer службы connection (browserPeer) — ровно то, что в ядре 0.2 давал
# isAuthenticated → true. Контур безопасности — публикация портов только на 127.0.0.1/LAN хоста.
# Ядро 0.3: решение принимает обработчик `webserver/authorize` службы connection через
# реестр провайдеров connection.authentication (по умолчанию — dsh-host-authentication-token;
# без решения авторизации маршрут отвечает 503). Точки входа две — authorize и admit();
# каждая обязана встретиться ровно один раз, иначе сборка падает (ядро снова переехало).
RUN grep -c 'this\.authentication\.authenticate(facts)' /app/node_modules/@deepseek-ai/dsh-client-connection/lib/index.js | grep -qx 1 \
 && grep -c 'this\.authentication\.authenticate(request)' /app/node_modules/@deepseek-ai/dsh-client-connection/lib/index.js | grep -qx 1 \
 && sed -i -E 's/this\.authentication\.authenticate\((facts|request)\)/({ peer: this.browserPeer })/g' /app/node_modules/@deepseek-ai/dsh-client-connection/lib/index.js \
 && grep -c '({ peer: this.browserPeer })' /app/node_modules/@deepseek-ai/dsh-client-connection/lib/index.js | grep -qx 2 \
 && echo "no-auth: patched"
COPY --from=profile /seed/package.json ./profile.json
COPY --from=profile /seed/customer.json ./customer-profile.json
COPY harness/profile/cordis.patch.yml ./cordis.patch.yml
COPY harness/profile/customer.patch.yml ./customer.patch.yml
COPY harness/harness-web/entrypoint.sh /entrypoint.sh
# Маркер сида: меняется на каждой сборке — entrypoint перезасеивает профиль
# в /data, иначе том со старым node_modules переживал бы обновления образа.
RUN echo "seed-$(date +%s)-$RANDOM" > /app/seed-marker
# Скиллы и команды — в образ (обновление = пересборка, как и профиль).
COPY skills /opt/bft-skills
RUN chmod +x /entrypoint.sh && useradd -m -u 10001 dsh \
 && mkdir -p /data /workspace && chown -R dsh:dsh /data /workspace
USER dsh
VOLUME ["/data", "/workspace"]
EXPOSE 3080
ENTRYPOINT ["/entrypoint.sh"]
