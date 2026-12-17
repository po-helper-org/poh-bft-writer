// «Информация»: ссылка на Confluence, «Ссылка на JIRA», «Заявка #N» → доска «Управление БФТ».
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { jiraBase, parseJiraLink, readConfluenceLink, readJiraLink, requestBoardHash, writeJiraLink } from '../lib-test/request-links.js'
import { withConfluence } from '../lib-test/confluence-publish-page.js'

const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
const client = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
const panels = readFileSync(new URL('../src/client/panels.tsx', import.meta.url), 'utf8')
const boardModel = readFileSync(new URL('../../bft-manager/src/model.ts', import.meta.url), 'utf8')

const BASE = 'https://jira.example.org'

test('Confluence: запись отправки — адрес, название, когда', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'info-cf-'))
  assert.equal(await readConfluenceLink(dir), null, 'не публиковали')
  await writeFile(join(dir, 'confluence-publish.json'), JSON.stringify({ runs: 1, workflowId: 'bft-12-confluence-1' }))
  assert.equal(await readConfluenceLink(dir), null, 'отправка начата, страницы ещё нет')
  await writeFile(join(dir, 'confluence-publish.json'), JSON.stringify({ runs: 1, url: 'https://wiki.example.org/pages/viewpage.action?pageId=42', title: '[БФТ] Пример', publishedAt: '2026-12-01T13:43:00.000Z' }))
  assert.deepEqual(await readConfluenceLink(dir), { url: 'https://wiki.example.org/pages/viewpage.action?pageId=42', title: '[БФТ] Пример', publishedAt: '2026-12-01T13:43:00.000Z' })
})

test('Confluence: запись агента (MCP) — название, если записали (прикрепление страницы)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'info-cf-'))
  await writeFile(join(dir, 'confluence.json'), JSON.stringify({ url: 'https://wiki.example.org/x', at: '2026-12-02T10:00:00.000Z', by: 'agent' }))
  assert.deepEqual(await readConfluenceLink(dir), { url: 'https://wiki.example.org/x', title: null, publishedAt: '2026-12-02T10:00:00.000Z' })
  await writeFile(join(dir, 'confluence.json'), JSON.stringify({ url: 'https://wiki.example.org/y', at: '2026-12-03T10:00:00.000Z', by: 'портал', pageId: '7', title: '[БФТ] Прикреплённая' }))
  assert.deepEqual(await readConfluenceLink(dir), { url: 'https://wiki.example.org/y', title: '[БФТ] Прикреплённая', publishedAt: '2026-12-03T10:00:00.000Z' })
  await writeFile(join(dir, 'confluence.json'), JSON.stringify({ url: 'javascript:alert(1)' }))
  assert.equal(await readConfluenceLink(dir), null, 'не http(s) — не ссылка')
})

test('Jira: базовый адрес — переменная jiraBrowse настроек JIRA, не окружение', () => {
  assert.equal(jiraBase(undefined), undefined)
  assert.equal(jiraBase({}), undefined)
  assert.equal(jiraBase({ jiraBrowse: '' }), undefined)
  assert.equal(jiraBase({ jiraBrowse: 'https://jira.example.org/' }), BASE)
  assert.equal(jiraBase({ jiraBrowse: '  https://jira.example.org//  ' }), BASE)
  assert.equal(jiraBase({ jiraBrowse: 'jira.example.org' }), undefined)
  assert.equal(jiraBase({ JIRA_BASE_URL: BASE }), undefined, 'старая переменная окружения больше не читается')
})

test('Jira: ссылки строятся из jiraBrowse — ключ, эпик «Отгрузить в прод», проверка «своей» Jira', async () => {
  const { JiraSettingsStore, defaultSettings, DEFAULT_VARS } = await import('../lib-test/jira-ship.js')
  const { infoJiraLink, epicLink } = await import('../lib-test/info-publish.js')
  const store = new JiraSettingsStore(await mkdtemp(join(tmpdir(), 'info-jira-')))
  assert.equal(jiraBase(store.read().vars), undefined, 'настроек нет — адреса нет')
  store.write({ ...defaultSettings(), vars: { ...DEFAULT_VARS, jiraBrowse: `${BASE}/` } })
  const base = jiraBase(store.read().vars)
  assert.equal(base, BASE)
  assert.deepEqual(parseJiraLink('abc-5', base), { url: `${BASE}/browse/ABC-5`, key: 'ABC-5' })
  assert.match(parseJiraLink('https://other.example.org/browse/ABC-1', base).error, /не в Jira портала/)
  assert.equal(epicLink('DEMO-7', [], base, '2026-12-01T00:00:00.000Z').url, `${BASE}/browse/DEMO-7`)
  const dir = await mkdtemp(join(tmpdir(), 'info-jira-ship-'))
  await writeFile(join(dir, 'jira-ship.json'), JSON.stringify({ shippedAt: '2026-12-01T00:00:00.000Z', epicKey: 'DEMO-8', links: [] }))
  assert.equal((await infoJiraLink(dir, base))?.url, `${BASE}/browse/DEMO-8`)
})

test('JIRA_BASE_URL удалён: ни в коде, ни в ключах, ни в окружении сервера', () => {
  const root = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
  for (const p of ['customer-form/src/index.ts', 'customer-form/src/keys.ts', 'customer-form/src/request-links.ts', 'customer-form/src/info-publish.ts', 'customer-form/src/jira-ship-routes.ts', 'harness/docker-compose.yml', 'harness/deploy-server.sh', 'harness/deploy/server.env.example', 'harness/deploy/corp-dns-watch.sh']) {
    assert.doesNotMatch(root(p), /JIRA_BASE_URL/, p)
  }
  assert.match(index, /const portalJiraBase = \(\) => jiraBase\(jiraStore\.read\(\)\.vars\)/)
})

test('Jira: ссылка …/browse/KEY-123 и ключ', () => {
  assert.deepEqual(parseJiraLink(`${BASE}/browse/ABC-123`, BASE), { url: `${BASE}/browse/ABC-123`, key: 'ABC-123' })
  assert.deepEqual(parseJiraLink(`  ${BASE}/browse/abc-7?focusedId=1#c  `, BASE), { url: `${BASE}/browse/ABC-7`, key: 'ABC-7' })
  assert.deepEqual(parseJiraLink('abc-42', BASE), { url: `${BASE}/browse/ABC-42`, key: 'ABC-42' })
  assert.deepEqual(parseJiraLink(`${BASE}/jira/browse/X1-5`), { url: `${BASE}/jira/browse/X1-5`, key: 'X1-5' }, 'без базового адреса — любая Jira')
  assert.deepEqual(parseJiraLink('https://jira.example.org/jira/browse/X1-5', 'https://jira.example.org/jira'), { url: 'https://jira.example.org/jira/browse/X1-5', key: 'X1-5' })
})

test('Jira: не адрес Jira — ошибка текстом', () => {
  for (const [input, base] of [
    ['', BASE],
    ['ABC-1', undefined],
    ['просто текст', BASE],
    ['https://wiki.example.org/pages/viewpage.action?pageId=1', BASE],
    ['https://other.example.org/browse/ABC-1', BASE],
    ['ftp://jira.example.org/browse/ABC-1', undefined],
    ['https://u:p@jira.example.org/browse/ABC-1', undefined],
    [`${BASE}/browse/ABC`, BASE],
  ]) {
    const got = parseJiraLink(input, base)
    assert.ok('error' in got, `${input} → ошибка`)
  }
})

test('Jira: хранится в папке заявки, «убрать» — пусто', async () => {
  const dir = join(await mkdtemp(join(tmpdir(), 'info-jira-')), 'bft-12')
  assert.equal(await readJiraLink(dir), null)
  await writeJiraLink(dir, { url: `${BASE}/browse/ABC-1`, key: 'ABC-1', setAt: '2026-12-03T09:00:00.000Z', by: 'po' })
  assert.deepEqual(await readJiraLink(dir), { url: `${BASE}/browse/ABC-1`, key: 'ABC-1', setAt: '2026-12-03T09:00:00.000Z', by: 'po' })
  assert.ok(JSON.parse(await readFile(join(dir, 'jira-link.json'), 'utf8')).key)
  await writeJiraLink(dir, null)
  assert.equal(await readJiraLink(dir), null)
})

test('доска: адрес карточки заявки разбирает parseRoute bft-manager', () => {
  assert.equal(requestBoardHash(12), '#bft/requests/12')
  const re = /export function parseRoute[\s\S]*?const m = (\/.+\/)\.exec\(hash\)/.exec(boardModel)
  assert.ok(re, 'parseRoute в bft-manager/src/model.ts')
  const parse = new Function(`return ${re[1]}`)()
  const m = parse.exec(requestBoardHash(12))
  assert.ok(m)
  assert.equal(m[1], 'requests')
  assert.equal(m[2], '12')
})

test('sessionInfo: Confluence, Jira, доска — доска и правка только PO', () => {
  const route = index.slice(index.indexOf("path: '/api/customer-form.sessionInfo'"), index.indexOf("'customer-form: /api/customer-form.sessionInfo'"))
  assert.match(route, /const manage = isAdmin\(request\)/)
  assert.match(route, /confluence: dir \? await linkedConfluence\(dir\)/)
  assert.match(route, /jira: dir \? await infoJiraLink\(dir, portalJiraBase\(\)\)/)
  assert.match(route, /board: ticket && manage \? \{ hash: requestBoardHash\(ticket\.taskId\) \}/)
  const save = index.slice(index.indexOf("path: '/api/customer-form.jiraLink'"), index.indexOf("'customer-form: /api/customer-form.jiraLink'"))
  assert.match(save, /if \(!isAdmin\(request\)\) return fail/, 'ставит только PO/администратор')
  assert.match(save, /parseJiraLink\(input, portalJiraBase\(\)\)/)
})

test('InfoView: «Заявка #N» ведёт на доску в том же окне, заказчику — номер', () => {
  assert.match(panels, /info\.board\s*\? <a href=\{location\.pathname \+ location\.search \+ info\.board\.hash\} data-board-link onClick=\{\(e\) => \{ e\.preventDefault\(\); openBoard\(info\.board!\.hash\) \}\}/)
  assert.match(panels, /export function openBoard\(hash: string\): void \{\s*if \(location\.hash !== hash\) location\.hash = hash/)
  assert.doesNotMatch(panels, /data-board-link[^>]*target=/, 'не новое окно')
})

test('InfoView: Confluence — ссылка или «Не опубликован» с окном отправки', () => {
  assert.match(panels, /data-confluence-link>Открыть ↗</)
  // «Не опубликован» — общий текст статусов документов (statuses.ts, docStates; проверка — info-status.test.mjs).
  assert.match(panels, /note=\{doc\.confluence\.note\}/)
  // «Опубликовать в Confluence» — client/info-publish.tsx (кнопка зовёт openConfluence).
  assert.match(panels, /<ConfluencePublish sessionId=\{sessionId\} info=\{info\} openConfluence=\{openConfluence\} \/>/)
  assert.match(client, /bumpBft\(sessionId, 'confluence'\)/)
  assert.match(client, /bftWatch\.openConfluence = openConfluence/)
  assert.match(client, /bftWatch\.saveJira = saveJira/)
  assert.match(panels, /bftConfluence\.get\(sessionId\) === version \? '#confluence' : ''/)
  // Страница полного БФТ с #confluence сама открывает окно.
  const page = withConfluence('<html><body><h1>БФТ</h1></body></html>', 's1')
  assert.match(page, /var want=location\.hash==="#confluence"/)
  assert.match(page, /if\(want\)\{ open\(\); show\("cf"\); \}/, "«#confluence» — окно сразу в разделе Confluence")
})

test('InfoTab по-прежнему передаёт новые действия', () => {
  assert.match(panels, /const \{ loadInfo, openAcceptance, openBft, openConfluence, saveJira[^}]*\} = bftWatch/)
  assert.match(client, /inject: \(sessionId: string\) => \(\{ sessionId, loadInfo, openAcceptance, openBft, openConfluence, saveJira[^}]*\}\)/)
})
