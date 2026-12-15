// «Информация» → «Опубликовать в Confluence» и «Опубликовать в JIRA»: состояние кнопок,
// однократность эпика (тот же маршрут JiraShip, `once`), окно Confluence — тот же код страницы БФТ.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publishButtons, jiraStage, jiraSettingsHref, jiraPublishBody, CONFLUENCE_HINT, JIRA_HINT } from '../lib-test/info-actions.js'
import { epicKeyOf, infoJiraLink, linkShippedEpic } from '../lib-test/info-publish.js'
import { registerJiraShip } from '../lib-test/jira-ship-routes.js'
import { JiraSettingsStore, defaultSettings, DEFAULT_VARS, updateShipState } from '../lib-test/jira-ship.js'
import { readJiraLink, writeJiraLink } from '../lib-test/request-links.js'
import { withConfluence } from '../lib-test/confluence-publish-page.js'

const panels = readFileSync(new URL('../src/client/panels.tsx', import.meta.url), 'utf8')
const ui = readFileSync(new URL('../src/client/info-publish.tsx', import.meta.url), 'utf8')
const client = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')

// ── кнопки ──────────────────────────────────────────────────────────────

test('кнопки: заказчик — только ссылки, кнопок нет', () => {
  assert.deepEqual(publishButtons({ manage: false, bftDeep: { stage: 'ready' } }), { confluence: { show: false }, jira: { show: false } })
  assert.deepEqual(publishButtons(undefined), { confluence: { show: false }, jira: { show: false } })
})

test('кнопки: нет полного БФТ — обе неактивны с подсказкой', () => {
  const b = publishButtons({ manage: true, bftDeep: { stage: 'building' } })
  assert.deepEqual(b.confluence, { show: true, enabled: false, hint: CONFLUENCE_HINT })
  assert.equal(CONFLUENCE_HINT, 'Отправить можно, когда соберётся полный БФТ.')
  assert.deepEqual(b.jira, { show: true, enabled: false, hint: JIRA_HINT })
  assert.equal(publishButtons({ manage: true, bftDeep: null }).confluence.enabled, false)
})

test('кнопки: есть БФТ — Confluence активна, JIRA ждёт страницу', () => {
  const b = publishButtons({ manage: true, bftDeep: { stage: 'ready' } })
  assert.deepEqual(b.confluence, { show: true, enabled: true })
  assert.equal(b.jira.enabled, false)
})

test('кнопки: уже опубликовано — вместо кнопок ссылки', () => {
  let b = publishButtons({ manage: true, bftDeep: { stage: 'ready' }, confluence: { url: 'https://wiki.example.test/p/1' } })
  assert.deepEqual(b.confluence, { show: false })
  assert.deepEqual(b.jira, { show: true, enabled: true })
  b = publishButtons({ manage: true, bftDeep: { stage: 'ready' }, confluence: { url: 'https://wiki.example.test/p/1' }, jira: { key: 'DEMO-1' } })
  assert.deepEqual(b, { confluence: { show: false }, jira: { show: false } })
})

test('JIRA после нажатия: не настроено — в «Настройки → Интеграции» (и токен, и проекты); проект; ход', () => {
  const settingsUrl = 'customer-form.admin?to=settings&section=integrations'
  let s = jiraStage({ admin: true, settingsUrl, connected: false, missing: ['подключение к JIRA MCP'], projects: [] })
  assert.equal(s.kind, 'setup')
  assert.equal(s.href, settingsUrl)
  s = jiraStage({ admin: true, settingsUrl, connected: true, missing: ['проекты команды'], projects: [] })
  assert.equal(s.href, settingsUrl)
  assert.equal(jiraStage({ admin: true, settingsUrl: 'customer-form.admin?to=settings&section=jira', missing: ['x'] }).href, settingsUrl, 'старая ссылка — тоже в «Интеграции»')
  assert.equal(jiraStage({ admin: false, settingsUrl, missing: ['x'] }).href, undefined, 'не администратору — без ссылки')
  assert.deepEqual(jiraStage({ missing: [], projects: [{ key: 'DEMO', name: 'Демо' }] }), { kind: 'ready', project: 'DEMO' })
  assert.equal(jiraStage({ missing: [], projects: [{ key: 'A', name: '' }, { key: 'B', name: '' }] }).kind, 'pick')
  assert.deepEqual(jiraStage({ missing: [], projects: [{ key: 'A', name: '' }, { key: 'B', name: '' }], project: { key: 'B' } }), { kind: 'ready', project: 'B' })
  // Две команды в одном проекте JIRA: различаем по id, его же шлём на сервер.
  const teams = [{ id: 'DEMO-A', key: 'DEMO', name: 'Команда A' }, { id: 'DEMO-B', key: 'DEMO', name: 'Команда B' }]
  assert.deepEqual(jiraStage({ missing: [], projects: teams, project: { key: 'DEMO', id: 'DEMO-B' } }), { kind: 'ready', project: 'DEMO-B' })
  assert.deepEqual(jiraStage({ missing: [], projects: [teams[0]] }), { kind: 'ready', project: 'DEMO-A' })
  assert.equal(jiraStage({ missing: [], projects: teams }).kind, 'pick')
  assert.equal(jiraStage({ progress: { status: 'running' } }).kind, 'running')
  assert.equal(jiraSettingsHref({ settingsUrl, connected: true }), settingsUrl)
  assert.deepEqual(jiraPublishBody('s1'), { session: 's1', once: true })
})

test('панель: кнопки в карточках «Обращение» и «Confluence», заказчику — «не указана»', () => {
  assert.match(panels, /canEdit \? <>\{form\}<JiraPublish sessionId=\{sessionId\} info=\{info\} onLinked=\{reload\} \/><\/> : <div style=\{\{ marginTop: 2 \}\}>не указана<\/div>/)
  assert.match(panels, /<ConfluencePublish sessionId=\{sessionId\} info=\{info\} openConfluence=\{openConfluence\} \/>/)
  assert.match(ui, />Опубликовать в Confluence</)
  assert.match(ui, /'Опубликовать в JIRA'/)
})

// ── Confluence: то же окно ──────────────────────────────────────────────

test('Confluence: кнопка зовёт openConfluence — тот же документ с окном «Отгрузить в прод»', () => {
  assert.match(ui, /onClick=\{\(\) => openConfluence\(sessionId\)\}/)
  assert.doesNotMatch(ui, /confluencePublish|confluencePages/, 'своего окна и своей отправки нет')
  assert.match(client, /const openConfluence = \(sessionId: string\) => \{[\s\S]*?bumpBft\(sessionId, 'confluence'\)[\s\S]*?openResource\(`\$\{BFT_PREFIX\}/)
  const page = withConfluence('<html><body><h1>БФТ</h1></body></html>', 's1')
  // #confluence открывает то же окно тем же show("cf"), что кнопка «Отгрузить в прод» на странице.
  assert.match(page, /var want=location\.hash==="#confluence"/)
  assert.match(page, /if\(want\)\{ open\(\); show\("cf"\); \}/)
  assert.match(page, /\[data-cs-cf\]"\)\.forEach\(function\(b\)\{ b\.addEventListener\("click", function\(\)\{ open\(\); show\(mode\); \}\); \}\)/)
  assert.equal((page.match(/id="cs-cf-script"/g) ?? []).length, 1, 'одно окно на странице')
})

// ── JIRA: однократность ────────────────────────────────────────────────

const setup = async ({ admin = true, progress = { status: 'running' } } = {}) => {
  const dir = await mkdtemp(join(tmpdir(), 'info-pub-'))
  const store = new JiraSettingsStore(await mkdtemp(join(tmpdir(), 'info-pub-st-')))
  store.write({ ...defaultSettings(), projects: [{ key: 'DEMO', name: 'Демо' }], vars: { ...DEFAULT_VARS } })
  await writeFile(join(dir, 'confluence-publish.json'), JSON.stringify({ runs: 1, url: 'https://wiki.example.test/p/1', title: '[БФТ] Поток', publishedAt: '2026-12-01T10:00:00Z' }))
  const map = new Map()
  const started = []
  const flow = { enabled: true, progress: async () => flow.now, now: progress,
    startJira: async (req) => { started.push(req); return `bft-${req.taskId}-jira-${req.run}` }, jiraProjects: async () => [] }
  registerJiraShip((r) => { map.set(r.path, r); return () => {} }, {
    store, flow, connected: () => true, isAdmin: () => admin, settingsUrl: 'customer-form.admin?to=settings&section=jira',
    jiraBase: () => 'https://jira.example.test', who: () => 'po',
    request: async (sid) => (sid === 's1' ? { taskId: 7, slug: 'zayavka-7', dir, ready: true, title: 'Поток заказов' } : undefined),
  })
  const ship = map.get('/api/customer-form.jiraShip')
  const post = (body) => ship.fetch(new Request('http://p/api/customer-form.jiraShip', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })).then(async (r) => ({ status: r.status, body: await r.json() }))
  return { dir, started, flow, post }
}

test('JIRA: публикует только PO/администратор', async () => {
  const t = await setup({ admin: false })
  const got = await t.post({ session: 's1', once: true })
  assert.equal(got.status, 403)
  assert.match(got.body.error, /PO или администратор/)
  assert.equal(t.started.length, 0)
})

test('JIRA: первое нажатие — один workflow; повтор, пока идёт, — тот же', async () => {
  const t = await setup()
  let got = await t.post({ session: 's1', once: true })
  assert.equal(got.status, 200)
  assert.equal(got.body.workflowId, 'bft-7-jira-1')
  assert.equal(t.started[0].project.key, 'DEMO', 'единственный проект — без выбора')
  got = await t.post({ session: 's1', once: true })
  assert.equal(got.body.already, true)
  assert.equal(t.started.length, 1)
})

test('JIRA: эпик заведён — ссылка в «Ссылку на JIRA», повтор второго не заводит', async () => {
  const t = await setup()
  await t.post({ session: 's1', once: true })
  t.flow.now = { status: 'done', links: [{ key: 'DEMO-5', url: 'https://jira.example.test/browse/DEMO-5', label: 'Эпик' }] }
  // итог workflow (jiraAnnounce): состояние заявки + ссылка
  await updateShipState(t.dir, { shippedAt: '2026-12-03T10:00:00Z', epicKey: 'DEMO-5', links: t.flow.now.links })
  await linkShippedEpic(t.dir, 'DEMO-5', t.flow.now.links, 'https://jira.example.test', 'po')
  assert.equal((await readJiraLink(t.dir)).key, 'DEMO-5')
  const got = await t.post({ session: 's1', once: true })
  assert.equal(got.body.already, true)
  assert.equal(got.body.jira.key, 'DEMO-5')
  assert.equal(t.started.length, 1, 'второго эпика нет')
})

test('JIRA: попытка упала после эпика — повтор ставит ссылку на него, нового не заводит', async () => {
  const t = await setup()
  await t.post({ session: 's1', once: true })
  t.flow.now = { status: 'failed', error: 'История: нет прав', vars: { epicKey: 'DEMO-9' }, links: [{ key: 'DEMO-9', url: '', label: 'Эпик' }] }
  const got = await t.post({ session: 's1', once: true })
  assert.equal(got.body.already, true)
  assert.deepEqual({ key: got.body.jira.key, url: got.body.jira.url }, { key: 'DEMO-9', url: 'https://jira.example.test/browse/DEMO-9' })
  assert.equal((await readJiraLink(t.dir)).key, 'DEMO-9')
  assert.equal(t.started.length, 1)
})

test('JIRA: попытка упала до эпика — повтор заводит заново', async () => {
  const t = await setup()
  await t.post({ session: 's1', once: true })
  t.flow.now = { status: 'failed', error: 'Эпик: нет прав', vars: {} }
  const got = await t.post({ session: 's1', once: true })
  assert.equal(got.body.workflowId, 'bft-7-jira-2')
  assert.equal(t.started.length, 2)
})

test('JIRA: привязка предотвращает повторное создание, подтверждённая публикация синхронизирует ключ', async () => {
  const t = await setup()
  await writeJiraLink(t.dir, { url: 'https://jira.example.test/browse/OWN-1', key: 'OWN-1', setAt: '2026-12-01T00:00:00Z' })
  const got = await t.post({ session: 's1', once: true })
  assert.equal(got.body.jira.key, 'OWN-1')
  assert.equal(t.started.length, 0)
  assert.equal((await linkShippedEpic(t.dir, 'DEMO-5', [], 'https://jira.example.test')).key, 'DEMO-5')
})

test('«Информация» видит эпик и без jira-link.json; ключ эпика — из состояния или хода', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'info-pub-'))
  assert.equal(await infoJiraLink(dir, undefined), null)
  await updateShipState(dir, { shippedAt: '2026-12-03T10:00:00Z', epicKey: 'DEMO-5', links: [] })
  assert.deepEqual(await infoJiraLink(dir, undefined), { url: '', key: 'DEMO-5', setAt: '2026-12-03T10:00:00Z' })
  assert.equal((await infoJiraLink(dir, 'https://jira.example.test')).url, 'https://jira.example.test/browse/DEMO-5')
  assert.equal(epicKeyOf({}, { vars: { epicKey: 'X-1' } }), 'X-1')
  assert.equal(epicKeyOf({ links: [{ key: 'Y-2', url: '', label: 'Эпик' }] }), 'Y-2')
  assert.equal(epicKeyOf({}, { vars: { epicKey: 'мусор' } }), undefined)
  assert.equal(await readFile(join(dir, 'jira-link.json'), 'utf8').catch(() => null), null, 'только чтение')
})

test('отгрузка использует текущую страницу и существующий эпик', async () => {
  const { dir, post, started } = await setup()
  const url = 'https://wiki.example.test/pages/viewpage.action?pageId=123'
  await writeFile(join(dir, 'reference-confluence.txt'), url)
  await writeJiraLink(dir, { key: 'DEMO-42', url: 'https://jira.example.test/browse/DEMO-42', setAt: '' })
  assert.equal((await post({ session: 's1', project: 'DEMO' })).status, 200)
  assert.equal(started[0].vars.confluenceUrl, url)
  assert.deepEqual(started[0].resume, { done: ['epic'], vars: { epicKey: 'DEMO-42' } })
})
