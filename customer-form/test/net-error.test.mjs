// Сетевые ошибки fetch → понятный текст; сторож DNS корпоративной сети (harness/deploy).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync, chmodSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { explainNetError } from '../lib-test/net-error.js'

const fetchFailed = (code) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code }) })

test('чужой сертификат по имени — устаревший DNS корпоративной сети', () => {
  const text = explainNetError(fetchFailed('ERR_TLS_CERT_ALTNAME_INVALID'), 'Confluence')
  assert.match(text, /Confluence недоступен из сети портала: по имени отвечает не тот узел/)
  assert.match(text, /DNS корпоративной сети \(VPN\)/)
  assert.ok(!text.includes('fetch failed'))
})

test('имя не находится, соединение отклонено, таймаут, прочее', () => {
  assert.match(explainNetError(fetchFailed('ENOTFOUND'), 'JIRA'), /JIRA недоступен.*ENOTFOUND.*VPN/)
  assert.match(explainNetError(fetchFailed('ECONNREFUSED'), 'Confluence'), /соединение отклонено/)
  assert.match(explainNetError(Object.assign(new Error('t'), { name: 'TimeoutError' }), 'Confluence'), /не ответил вовремя/)
  assert.equal(explainNetError(new Error('boom'), 'Confluence'), 'Confluence не ответил (boom)')
})

const SCRIPTS = new URL('../../harness/deploy/', import.meta.url).pathname

test('скрипты сторожа синтаксически целы и подключены к выкладке', () => {
  for (const f of ['corp-dns-watch.sh', 'install-corp-dns-watch.sh']) execFileSync('bash', ['-n', join(SCRIPTS, f)])
  const deploy = readFileSync(new URL('../../harness/deploy-server.sh', import.meta.url), 'utf8')
  assert.match(deploy, /bash deploy\/install-corp-dns-watch\.sh/)
})

// Сторож на подставных docker/getent: сервер видит внутренний адрес, контейнер — публичный.
function runWatch(containerIp, rounds, { lock = 'free' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dnswatch-'))
  const harness = join(root, 'harness'), bin = join(root, 'bin'), state = join(root, 'state')
  mkdirSync(join(harness, 'deploy'), { recursive: true }); mkdirSync(bin)
  writeFileSync(join(harness, 'deploy', 'corp-dns-watch.sh'), readFileSync(join(SCRIPTS, 'corp-dns-watch.sh')))
  writeFileSync(join(harness, '.env'), 'CONFLUENCE_PUBLISH_URL=https://wiki.corp.example/\n')
  const log = join(root, 'docker.log')
  const sh = (name, body) => { writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`); chmodSync(join(bin, name), 0o755) }
  sh('getent', 'echo "10.1.2.3 $2"')
  sh('pgrep', 'exit 1')
  sh('logger', 'exit 0')
  // Замок выкладки: свободен — flock берёт его, занят — отказ.
  sh('flock', lock === 'busy' ? 'exit 1' : 'exit 0')
  // Адрес JIRA — из настроек портала (jiraBrowse в portal-settings/jira.json контейнера customer-web).
  sh('docker', `echo "$*" >> ${log}
case "$1" in inspect) echo true ;; exec) case "$*" in *portal-settings*) echo https://jira.corp.example/ ;; *) echo ${containerIp} ;; esac ;; esac`)
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: state, CORP_DNS_CONTAINERS: 'confluence-publisher' }
  for (let i = 0; i < rounds; i++) spawnSync('bash', [join(harness, 'deploy', 'corp-dns-watch.sh')], { env })
  return existsSync(log) ? readFileSync(log, 'utf8') : ''
}

test('сторож: разошёлся DNS два раза подряд — перезапуск контейнера', () => {
  assert.ok(!/restart/.test(runWatch('203.0.113.7', 1)), 'первый раз — только отметка')
  assert.match(runWatch('203.0.113.7', 2), /restart poh-bft-portal-confluence-publisher-1/)
})

test('сторож: адреса совпадают — не трогает', () => {
  assert.ok(!/restart/.test(runWatch('10.1.2.3', 3)))
})

test('сторож: хосты — Confluence из .env и jiraBrowse из настроек портала (JIRA_BASE_URL больше нет)', () => {
  const log = runWatch('10.1.2.3', 1)
  assert.match(log, /exec poh-bft-portal-customer-web-1 node -e .*portal-settings/)
  assert.match(log, /exec poh-bft-portal-confluence-publisher-1 node -e .* wiki\.corp\.example/)
  assert.match(log, /exec poh-bft-portal-confluence-publisher-1 node -e .* jira\.corp\.example/)
  assert.doesNotMatch(readFileSync(join(SCRIPTS, 'corp-dns-watch.sh'), 'utf8'), /JIRA_BASE_URL/)
})

test('сторож: замок выкладки занят — молчит и Docker не трогает', () => {
  assert.equal(runWatch('203.0.113.7', 3, { lock: 'busy' }), '')
})
