// «Отгрузить в прод → JIRA» (ADR-0031): шаблон шагов, подстановки, разбор ответов JIRA MCP,
// проверка настроек, активности исполнителя и маршруты портала. Без сети и без Temporal.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_STEPS, DEFAULT_VARS, JIRA_TOOLS, JiraSettingsStore, JiraTemplateError, at, defaultSettings, extract, fill, jiraActivities, readShipState, resolveVars, retryable, validateSettings,
} from '../lib-test/jira-ship.js'
import { registerJiraShip, shipVars } from '../lib-test/jira-ship-routes.js'
import { KEY_SPECS } from '../lib-test/keys.js'

test('подстановки: строки, вложенные объекты; нет значения — ошибка с именем', () => {
  assert.deepEqual(fill({ a: 'X-{{k}}', b: ['{{k}}'], c: 3 }, { k: 'DEMO' }), { a: 'X-DEMO', b: ['DEMO'], c: 3 })
  assert.throws(() => fill({ issue_key: '{{storyKey}}' }, {}), (e) => e instanceof JiraTemplateError && /\{\{storyKey\}\}/.test(e.message))
  assert.equal(resolveVars({ epicTitle: '[БФТ] {{requestTitle}}', requestTitle: 'Поток заказов' }).epicTitle, '[БФТ] Поток заказов')
})

test('ответ create_issue → ключ; переходы → id по имени без учёта регистра', () => {
  const created = { message: 'Issue created successfully', issue: { key: 'DEMO-12', summary: 'x' } }
  assert.deepEqual(extract(DEFAULT_STEPS[0], created, {}), { epicKey: 'DEMO-12' })
  assert.throws(() => extract(DEFAULT_STEPS[0], { ok: true }, {}), /нет поля «issue\.key»/)
  const transitions = [{ id: '11', name: 'В работу' }, { id: '31', name: 'Done', to_status: 'Готово' }]
  const pick = DEFAULT_STEPS.find((s) => s.id === 'transitions')
  assert.deepEqual(extract(pick, transitions, { doneTransition: 'done' }), { doneId: '31' })
  assert.deepEqual(extract(pick, { transitions }, { doneTransition: 'Done' }), { doneId: '31' }, 'список внутри объекта')
  assert.throws(() => extract(pick, transitions, { doneTransition: 'Закрыть' }), /не найдено: name = «Закрыть»; есть: В работу, Done/)
  assert.equal(at({ a: [{ b: 'c' }] }, 'a.0.b'), 'c')
})

test('шаблон по умолчанию: эпик → ссылка Confluence → история → в эпик → переход → закрыть; только разрешённые инструменты', () => {
  assert.deepEqual(DEFAULT_STEPS.map((s) => s.tool), ['jira_create_issue', 'jira_create_remote_issue_link', 'jira_create_issue', 'jira_link_to_epic', 'jira_get_transitions', 'jira_transition_issue'])
  assert.ok(DEFAULT_STEPS.every((s) => JIRA_TOOLS.includes(s.tool)))
  assert.equal(DEFAULT_VARS.storyTitle, 'Проработка БФТ-требований')
  assert.equal(DEFAULT_VARS.jiraBrowse, '', 'адрес JIRA — из настроек, не из кода')
  const { settings, errors } = validateSettings({ ...defaultSettings(), projects: [{ key: 'demo', name: 'Демо' }] })
  assert.deepEqual(errors, [])
  assert.deepEqual(settings.projects, [{ key: 'DEMO', name: 'Демо' }])
})

test('настройки: чужой инструмент, повтор id, пустой шаблон, плохой ключ проекта — по-русски', () => {
  const bad = validateSettings({ projects: [{ key: 'demo-1' }], vars: { jiraBrowse: 'jira' }, steps: [
    { id: 'a', title: 'x', tool: 'jira_delete_issue', args: {} },
    { id: 'a', title: 'y', tool: 'jira_get_issue', args: [] },
  ] })
  const text = bad.errors.join('\n')
  assert.match(text, /Проект «DEMO-1»/)
  assert.match(text, /jiraBrowse/)
  assert.match(text, /«jira_delete_issue» не из разрешённых/)
  assert.match(text, /id «a» повторяется/)
  assert.match(text, /args — объект/)
  assert.match(validateSettings({ steps: [] }).errors.join(), /Шаблон шагов пуст/)
})

test('хранилище настроек: нет файла — по умолчанию без проектов; сохранённое — поверх', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jira-set-'))
  const store = new JiraSettingsStore(dir)
  assert.equal(store.saved(), false)
  assert.deepEqual(store.read().projects, [])
  store.write({ ...defaultSettings(), projects: [{ key: 'DEMO', name: 'Демо' }], vars: { doneTransition: 'Закрыть' } })
  assert.equal(store.read().vars.doneTransition, 'Закрыть')
  assert.equal(store.read().vars.storyType, 'Story', 'недостающие переменные — по умолчанию')
})

test('активность шага: подстановка, вызов, переменные и подпись; отказ — без повтора, сеть — с повтором', async () => {
  const calls = []
  const reject = (m) => Object.assign(new Error(m), { nonRetryable: true })
  let answer = JSON.stringify({ issue: { key: 'DEMO-7' } })
  const acts = jiraActivities({ call: () => async (tool, args) => { calls.push([tool, args]); if (answer instanceof Error) throw answer; return answer }, reject })
  const vars = shipVars({ ...DEFAULT_VARS, epicTitle: '{{requestTitle}}' }, { taskId: 7, title: 'Поток заказов', project: { key: 'DEMO', name: 'Демо' }, confluenceUrl: 'https://wiki.example.test/p/1', confluenceTitle: '[БФТ] Поток' })
  const r = await acts.jiraStep({ taskId: 7, run: 1, project: { key: 'DEMO' } }, DEFAULT_STEPS[0], vars)
  assert.deepEqual(r, { vars: { epicKey: 'DEMO-7' }, detail: 'DEMO-7' })
  assert.deepEqual(calls[0], ['jira_create_issue', { project_key: 'DEMO', issue_type: 'Epic', summary: 'Поток заказов', description: 'Документ БФТ: https://wiki.example.test/p/1\n\nЗаявка #7 портала БФТ.' }])
  await assert.rejects(acts.jiraStep({}, DEFAULT_STEPS[1], vars), (e) => e.nonRetryable && /\{\{epicKey\}\}/.test(e.message), 'нет ключа эпика — без вызова')
  assert.equal(calls.length, 1)
  answer = new Error('инструмент вернул ошибку: Field "issuetype" is not valid')
  await assert.rejects(acts.jiraStep({}, DEFAULT_STEPS[0], vars), (e) => e.nonRetryable === true)
  answer = new Error('MCP HTTP 502: Bad Gateway')
  await assert.rejects(acts.jiraStep({}, DEFAULT_STEPS[0], vars), (e) => !e.nonRetryable && /502/.test(e.message))
  assert.ok(retryable('fetch failed') && !retryable('Нет прав на проект'))
  const none = jiraActivities({ call: () => undefined, reject })
  await assert.rejects(none.jiraStep({}, DEFAULT_STEPS[0], vars), (e) => e.nonRetryable && /JIRA_MCP_TOKEN/.test(e.message))
  assert.deepEqual(await none.jiraWhoAmI().then((x) => x.ok), false)
})

test('проекты для настроек: список ответа → ключ и название', async () => {
  const acts = jiraActivities({ call: () => async () => JSON.stringify([{ key: 'DEMO', name: 'Демо', id: '1' }, { key: 'bad key', name: 'x' }]), reject: (m) => new Error(m) })
  assert.deepEqual(await acts.jiraProjects(), [{ key: 'DEMO', name: 'Демо' }])
  assert.match((await acts.jiraWhoAmI()).text, /проектов видно — 2/)
})

test('ключи и доступы: подключение к JIRA MCP — адрес и токен в настройках, токен только у исполнителя', () => {
  const url = KEY_SPECS.find((k) => k.name === 'JIRA_MCP_URL')
  const token = KEY_SPECS.find((k) => k.name === 'JIRA_MCP_TOKEN')
  assert.ok(url && url.editable && !url.secret && url.group === 'jira')
  assert.ok(token && token.editable && token.secret && token.publisherOnly && token.check === 'jira-mcp')
})

// ── маршруты ────────────────────────────────────────────────────────────

const routes = (over = {}) => {
  const map = new Map()
  const register = (r) => { map.set(r.path, r); return () => {} }
  const started = []
  return { map, started, deps: {
    store: over.store, connected: () => over.connected ?? true, isAdmin: () => over.admin ?? false, settingsUrl: 'customer-form.admin?to=settings&section=jira',
    flow: { enabled: true, startJira: async (req) => { started.push(req); return `bft-${req.taskId}-jira-${req.run}` }, progress: async () => ({ status: 'running' }), jiraProjects: async () => [{ key: 'DEMO', name: 'Демо' }] },
    request: async (sid) => (sid === 's1' ? { taskId: 7, slug: 'zayavka-7', dir: over.dir, ready: true, title: 'Поток заказов' } : undefined),
  }, register }
}
const call = (r, method, path, body) => r.fetch(new Request(`http://p/api/x${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) })).then(async (res) => ({ status: res.status, body: await res.json() }))

test('маршрут: не настроено — что не хватает и без старта; всё есть — старт с проектом, документом и шагами', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jira-req-'))
  const store = new JiraSettingsStore(await mkdtemp(join(tmpdir(), 'jira-st-')))
  let t = routes({ dir, store, connected: false, admin: true })
  registerJiraShip(t.register, t.deps)
  let ship = t.map.get('/api/customer-form.jiraShip')
  let got = await call(ship, 'GET', '?session=s1')
  assert.equal(got.status, 200)
  assert.equal(got.body.connected, false)
  assert.equal(got.body.missing.length, 3, 'подключение, проекты, документ Confluence')
  assert.match(got.body.missing.join(), /JIRA MCP/)
  got = await call(ship, 'POST', '', { session: 's1', project: 'DEMO' })
  assert.equal(got.status, 409)
  assert.equal(t.started.length, 0)

  store.write({ ...defaultSettings(), projects: [{ key: 'DEMO', name: 'Демо' }], vars: { ...DEFAULT_VARS, jiraBrowse: 'https://jira.example.test' } })
  await writeFile(join(dir, 'confluence-publish.json'), JSON.stringify({ runs: 1, url: 'https://wiki.example.test/p/1', title: '[БФТ] Поток', publishedAt: '2026-12-01T10:00:00Z' }))
  t = routes({ dir, store, connected: true, admin: true })
  registerJiraShip(t.register, t.deps)
  ship = t.map.get('/api/customer-form.jiraShip')
  got = await call(ship, 'GET', '?session=s1')
  assert.deepEqual(got.body.missing, [])
  assert.equal(got.body.confluence.url, 'https://wiki.example.test/p/1')
  assert.equal((await call(ship, 'POST', '', { session: 's1', project: 'OTHER' })).status, 400, 'проект не из настроек')
  got = await call(ship, 'POST', '', { session: 's1', project: 'demo' })
  assert.equal(got.status, 200)
  assert.equal(got.body.workflowId, 'bft-7-jira-1')
  const req = t.started[0]
  assert.equal(req.project.key, 'DEMO')
  assert.equal(req.vars.confluenceUrl, 'https://wiki.example.test/p/1')
  assert.equal(req.vars.epicTitle, 'Поток заказов')
  assert.equal(req.steps.length, DEFAULT_STEPS.length)
  assert.equal((await readShipState(dir)).runs, 1)
  got = await call(ship, 'POST', '', { session: 's1', project: 'DEMO' })
  assert.equal(got.body.already, true, 'идёт — второй не запускается')
})

test('маршрут настроек и проектов — только администратору; сохранение проверяет шаблон', async () => {
  const store = new JiraSettingsStore(await mkdtemp(join(tmpdir(), 'jira-st-')))
  let t = routes({ store })
  registerJiraShip(t.register, t.deps)
  assert.equal((await call(t.map.get('/api/customer-form.jiraSettings'), 'GET', '')).status, 403)
  assert.equal((await call(t.map.get('/api/customer-form.jiraProjects'), 'POST', '')).status, 403)
  t = routes({ store, admin: true })
  registerJiraShip(t.register, t.deps)
  const set = t.map.get('/api/customer-form.jiraSettings')
  const got = await call(set, 'GET', '')
  assert.equal(got.body.saved, false)
  assert.equal(got.body.defaults.steps.length, DEFAULT_STEPS.length)
  const bad = await call(set, 'POST', '', { projects: [], steps: [{ id: 'x', title: 'x', tool: 'confluence_create_page', args: {} }] })
  assert.equal(bad.status, 400)
  const ok = await call(set, 'POST', '', { ...defaultSettings(), projects: [{ key: 'DEMO', name: '' }] })
  assert.equal(ok.status, 200)
  assert.deepEqual(store.read().projects, [{ key: 'DEMO', name: 'DEMO' }])
  assert.deepEqual((await call(t.map.get('/api/customer-form.jiraProjects'), 'POST', '')).body.projects, [{ key: 'DEMO', name: 'Демо' }])
})
