---
title: После переподключения VPN контейнеры портала уходили на публичный адрес Confluence — «fetch failed»
date: 2026-12-04
kind: bug
area: deploy
prs: [99]
adr: [0014, 0028]
tags: [выкладка, dns, vpn, confluence, jira, сторож]
source: pr
---

# После переподключения VPN контейнеры портала уходили на публичный адрес Confluence — «fetch failed»

## Ситуация

Отгрузка БФТ в Confluence упала с «Confluence не ответил (fetch failed)». С сервера Confluence
открывался, повторная отправка снова падала.

## Причина

Сервер ходит в корпоративные Confluence и JIRA через VPN: внутренний адрес имени даёт DNS VPN.
VPN переподключился и переписал `/etc/resolv.conf` сервера, а контейнер `confluence-publisher`
держал копию DNS со своего старта, без серверов VPN. Имя Confluence резолвилось в публичный
адрес — чужой узел, TLS `ERR_TLS_CERT_ALTNAME_INVALID`. В тексте ошибки этого не было видно.

## Решение

- `harness/deploy/corp-dns-watch.sh`: раз в минуту сравнивает адрес имён Confluence/JIRA (из
  `harness/.env`) и `CORP_DNS_PROBE_HOSTS` на сервере и в контейнерах `confluence-publisher`,
  `customer-web`, `bft-flow`. Разошлись два раза подряд — перезапуск контейнера (Docker при старте
  берёт актуальный DNS). Во время выкладки молчит.
- `install-corp-dns-watch.sh` — таймер `systemd --user`; `deploy-server.sh` ставит его каждой выкладкой.
- `customer-form/src/net-error.ts`: «fetch failed» → понятный текст (не тот узел — DNS VPN устарел;
  имя не находится; соединение отклонено; таймаут).

## Как проверить

```bash
cd customer-form && npm test                       # test/net-error.test.mjs
bash ~/<DEPLOY_DIR>/harness/deploy/corp-dns-watch.sh --dry   # на сервере: что бы перезапустил
```
