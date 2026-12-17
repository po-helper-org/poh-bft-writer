// «Отгрузить в прод → JIRA» (ADR-0031): шаблон шагов, подстановки, разбор ответов JIRA MCP,
// проверка настроек, активности исполнителя и маршруты портала. Без сети и без Temporal.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_STEPS, DEFAULT_VARS, JIRA_TOOLS, checkAllItems, JiraSettingsStore, JiraTemplateError, at, defaultSettings, extract, fill, jiraActivities, chooseTransition, projectId, readShipState, resolveVars, retryable, toolArgs, validateSettings,
} from '../lib-test/jira-ship.js'
import { registerJiraShip, resumeOf, shipVars } from '../lib-test/jira-ship-routes.js'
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
  // pick — для своих шаблонов (переход по имени); в шаблоне по умолчанию закрытие — проходом по цепочке
  const pick = { id: 'transitions', title: 't', tool: 'jira_get_transitions', args: {}, pick: { where: { name: '{{doneTransition}}' }, save: { doneId: 'id' } } }
  assert.deepEqual(extract(pick, transitions, { doneTransition: 'done' }), { doneId: '31' })
  assert.deepEqual(extract(pick, { transitions }, { doneTransition: 'Done' }), { doneId: '31' }, 'список внутри объекта')
  assert.throws(() => extract(pick, transitions, { doneTransition: 'Закрыть' }), /не найдено: name = «Закрыть»; есть: В работу, Done/)
  assert.equal(at({ a: [{ b: 'c' }] }, 'a.0.b'), 'c')
})

test('шаблон по умолчанию: эпик → ссылка Confluence → история сразу в эпике → переход → закрыть; только разрешённые инструменты', () => {
  assert.deepEqual(DEFAULT_STEPS.map((s) => s.tool), ['jira_create_issue', 'jira_create_remote_issue_link', 'jira_create_issue', 'jira_transition_issue'])
  assert.ok(DEFAULT_STEPS.at(-1).walk, 'история закрывается проходом по цепочке переходов')
  assert.equal(DEFAULT_VARS.epicLinkField, 'epicKey', 'поле ссылки на эпик — из настроек; по умолчанию MCP находит его сам')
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
  assert.match((await acts.jiraWhoAmI()).text, /проектов видно — 1/)
})

test('отказ экрана создания: проверить видимость проекта, не повторять создание эпика', async () => {
  const screenError = "Error calling tool 'create_issue': Field 'summary' cannot be set. It is not on the appropriate screen, or unknown. Field 'description' cannot be set. It is not on the appropriate screen, or unknown."
  const calls = []
  let projects = []
  const acts = jiraActivities({
    call: () => async (tool) => {
      calls.push(tool)
      if (tool === 'jira_create_issue') throw new Error(screenError)
      if (tool === 'jira_get_all_projects') {
        if (projects instanceof Error) throw projects
        return JSON.stringify(projects)
      }
      assert.fail(tool)
    },
    reject: (m) => Object.assign(new Error(m), { nonRetryable: true }),
  })
  const vars = shipVars(DEFAULT_VARS, { taskId: 7, title: 'Поток', project: { key: 'TLND', name: 'Live' }, confluenceUrl: 'https://wiki.example.test/p/1', confluenceTitle: 'БФТ' })
  const step = () => acts.jiraStep({}, DEFAULT_STEPS[0], vars)
  await assert.rejects(step, (e) => e.nonRetryable && /TLND/.test(e.message) && /токен/i.test(e.message))
  assert.deepEqual(calls, ['jira_create_issue', 'jira_get_all_projects'])
  for (const reply of [[{ key: 'TLND', name: 'Live' }], new Error('HTTP 502'), { success: false, error: 'Access denied' }]) {
    projects = reply
    await assert.rejects(step, (e) => e.nonRetryable && e.message === screenError)
  }
})

test('проверка подключения JIRA сообщает об отсутствии проектов и об ошибке внутри ответа MCP', async () => {
  let projects = []
  const acts = jiraActivities({ call: () => async () => JSON.stringify(projects), reject: (m) => new Error(m) })
  assert.equal((await acts.jiraWhoAmI()).ok, false)
  projects = { success: false, error: 'Authentication/Permission Error' }
  assert.match((await acts.jiraWhoAmI()).text, /Authentication\/Permission Error/)
  await assert.rejects(acts.jiraProjects(), /Authentication\/Permission Error/)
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

test('маршрут attach: эпик, созданный до сбоя прогона, — отгрузка без нового заведения; ссылка выравнивается на фактический эпик', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'jira-att-'))
  const store = new JiraSettingsStore(await mkdtemp(join(tmpdir(), 'jira-st-')))
  store.write({ ...defaultSettings(), projects: [{ key: 'DEMO', name: 'Демо' }], vars: { ...DEFAULT_VARS, jiraBrowse: 'https://jira.example.test' } })
  const t = routes({ dir, store, admin: true })
  const attached = []
  t.deps.attached = async (req, ship) => { attached.push({ req, ship }) }
  t.deps.jiraBase = () => 'https://jira.example.test'
  t.deps.who = () => 'po@example.test'
  registerJiraShip(t.register, t.deps)
  const att = t.map.get('/api/customer-form.jiraShipAttach')
  // Прогон был: номер и workflowId записаны при старте (POST jiraShip).
  await writeFile(join(dir, 'jira-ship.json'), JSON.stringify({ runs: 1, workflowId: 'bft-7-jira-1', project: { key: 'DEMO', name: 'Демо' } }), 'utf8')

  // Прогон упал до создания эпика — прикреплять нечего.
  t.deps.flow.progress = async () => ({ status: 'failed', error: 'нет прав на проект' })
  let got = await call(att, 'POST', '', { session: 's1' })
  assert.equal(got.status, 409)
  assert.match(got.body.error, /эпик ещё не создан/)

  // Упало после эпика: в ходе — ключ и ссылки созданного.
  t.deps.flow.progress = async () => ({ status: 'failed', vars: { epicKey: 'DEMO-42' }, links: [{ key: 'DEMO-42', url: 'https://jira.example.test/browse/DEMO-42', label: 'Эпик' }], project: { key: 'DEMO', name: 'Демо' } })
  got = await call(att, 'POST', '', { session: 's1' })
  assert.equal(got.status, 200)
  assert.equal(got.body.jira.key, 'DEMO-42')
  assert.equal(got.body.jira.url, 'https://jira.example.test/browse/DEMO-42')
  const st = await readShipState(dir)
  assert.equal(st.epicKey, 'DEMO-42')
  assert.equal(st.project.key, 'DEMO')
  assert.ok(st.shippedAt)
  assert.deepEqual(st.links.map((l) => l.key), ['DEMO-42'])
  assert.equal(JSON.parse(await readFile(join(dir, 'jira-link.json'), 'utf8')).key, 'DEMO-42', 'эпик — в «Ссылке на JIRA»')
  assert.equal(attached.length, 1)
  assert.equal(attached[0].req.taskId, 7)
  assert.equal(attached[0].ship.project, 'DEMO')
  assert.equal(attached[0].ship.links[0].key, 'DEMO-42')

  // Ссылка PO расходится с фактически созданным эпиком — linkShippedEpic выравнивает на отгруженный.
  await writeFile(join(dir, 'jira-link.json'), JSON.stringify({ url: 'https://jira.example.test/browse/DEMO-9', key: 'DEMO-9', setAt: '2026-12-01T00:00:00Z', by: 'PO' }), 'utf8')
  got = await call(att, 'POST', '', { session: 's1' })
  assert.equal(got.status, 200)
  assert.equal(got.body.jira.key, 'DEMO-42')
  assert.equal(JSON.parse(await readFile(join(dir, 'jira-link.json'), 'utf8')).key, 'DEMO-42')

  // Не администратору — отказ; новой заявки — 404.
  const no = routes({ dir, store, admin: false })
  registerJiraShip(no.register, no.deps)
  assert.equal((await call(no.map.get('/api/customer-form.jiraShipAttach'), 'POST', '', { session: 's1' })).status, 403)
  assert.equal((await call(att, 'POST', '', { session: 'nope' })).status, 404)
})

test('поля команды: {{@имя}} вливает объект, имена полей с подстановкой; объекты — строкой JSON, пустые — не передаются', () => {
  const vars = { epicKey: 'DEMO-5', epicLinkField: 'customfield_10101', storyFields: JSON.stringify({ customfield_200: { value: 'Alpha' }, labels: ['{{tag}}'] }), tag: 'bft', epicFields: '' }
  const args = fill({ a: 1, additional_fields: { '{{epicLinkField}}': '{{epicKey}}', '...': '{{@storyFields}}' }, e: { '...': '{{@epicFields}}' } }, vars)
  assert.deepEqual(args, { a: 1, additional_fields: { customfield_10101: 'DEMO-5', customfield_200: { value: 'Alpha' }, labels: ['bft'] }, e: {} })
  assert.deepEqual(toolArgs(args), { a: 1, additional_fields: JSON.stringify(args.additional_fields) })
  assert.throws(() => fill({ '...': '{{@x}}' }, { x: '[1]' }), /не объект JSON/)
  assert.throws(() => fill({ '...': 'просто текст' }, {}), /только \{\{@имя\}\}/)
})

test('команды в одном проекте: свой id, свои переменные и поля; эпик и история получают поля команды', async () => {
  const { settings, errors } = validateSettings({ ...defaultSettings(), projects: [
    { key: 'ACME', name: 'Acme' },
    { key: 'DEMO', name: 'Альфа', id: 'demo-live', vars: { storyType: 'История' }, epicFields: { customfield_1: { value: 'Alpha' } }, storyFields: { customfield_1: { value: 'Alpha' } } },
    { key: 'DEMO', name: 'Бета', id: 'DEMO-FIN' },
  ] })
  assert.deepEqual(errors, [])
  assert.deepEqual(settings.projects.map(projectId), ['ACME', 'DEMO-LIVE', 'DEMO-FIN'])
  assert.match(validateSettings({ ...defaultSettings(), projects: [{ key: 'DEMO' }, { key: 'DEMO' }] }).errors.join(), /повторяется/)
  assert.match(validateSettings({ ...defaultSettings(), projects: [{ key: 'DEMO', epicFields: [1] }] }).errors.join(), /epicFields/)

  const live = settings.projects[1]
  const calls = []
  const acts = jiraActivities({ call: () => async (tool, args) => { calls.push(args); return JSON.stringify({ issue: { key: 'DEMO-9' } }) }, reject: (m) => new Error(m) })
  const vars = { ...shipVars({ ...DEFAULT_VARS, epicLinkField: 'customfield_10101' }, { taskId: 12, title: 'Демо-заявка', project: live, confluenceUrl: 'https://wiki.example.test/p/2', confluenceTitle: 'БФТ' }), epicKey: 'DEMO-8' }
  await acts.jiraStep({}, DEFAULT_STEPS[0], vars)
  await acts.jiraStep({}, DEFAULT_STEPS[2], vars)
  assert.deepEqual(JSON.parse(calls[0].additional_fields), { customfield_1: { value: 'Alpha' } })
  assert.equal(calls[1].issue_type, 'История', 'тип истории — свой у команды')
  assert.deepEqual(JSON.parse(calls[1].additional_fields), { customfield_10101: 'DEMO-8', customfield_1: { value: 'Alpha' } })
})

test('«Повторить» после сбоя в тот же проект — продолжить с запомненного; другой проект или успех — заново', () => {
  const failed = { status: 'failed', project: { key: 'ACME' }, steps: [{ key: 'epic', status: 'done' }, { key: 'link', status: 'done' }, { key: 'story', status: 'failed' }], vars: { epicKey: 'ACME-2445', project: 'ACME', confluenceUrl: 'u' } }
  assert.deepEqual(resumeOf(failed, 'ACME'), { done: ['epic', 'link'], vars: { epicKey: 'ACME-2445' } })
  assert.equal(resumeOf(failed, 'DEMO-LIVE'), undefined)
  assert.equal(resumeOf({ ...failed, status: 'done' }, 'ACME'), undefined)
  assert.equal(resumeOf({ ...failed, steps: [{ key: 'epic', status: 'failed' }] }, 'ACME'), undefined)
})

/** Workflow истории как в проекте команды: статус → доступные переходы (имя → куда). */
function fakeJira(flow, start) {
  let status = start
  const done = []
  const call = async (tool, args) => {
    if (tool === 'jira_get_issue') return JSON.stringify({ key: args.issue_key, status: { name: status } })
    if (tool === 'jira_get_transitions') return JSON.stringify(Object.keys(flow[status] ?? {}).map((name, i) => ({ id: i + 1, name })))
    if (tool === 'jira_transition_issue') {
      const name = Object.keys(flow[status])[Number(args.transition_id) - 1]
      done.push(name); status = flow[status][name]; return JSON.stringify({ success: true })
    }
    throw new Error(tool)
  }
  return { call, done, status: () => status }
}

test('закрытие истории: проход по цепочке до «Закрыт» — короткие переходы, без отмены и «назад»; круг и тупик — понятная ошибка', async () => {
  const flow = {
    'Бэклог': { 'Ready to analysis': 'Ready for Analysis', 'Start PBR (skip Analysis)': 'PBR', Cancel: 'Закрыт' },
    PBR: { 'Back to Backlog': 'Бэклог', 'Ready to Work': 'Открыто' },
    'Открыто': { 'Start Work': 'В работе', Hold: 'Hold' },
    'В работе': { 'Ready for review': 'Ready for review', 'Ready for Test (skip Review)': 'Готово к тестированию', 'Back to Backlog': 'Бэклог', Cancel: 'Закрыт' },
    'Готово к тестированию': { 'Start testing': 'Тестирование', 'On Hold': 'Hold' },
    'Тестирование': { 'Testing passed': 'Готово к проверке', 'Back to Work': 'В работе' },
    'Готово к проверке': { Done: 'Готово к установке', 'Back to Work': 'В работе' },
    'Готово к установке': { 'Back to Ready to Check': 'Готово к проверке', Done: 'Закрыт' },
  }
  const j = fakeJira(flow, 'Бэклог')
  const acts = jiraActivities({ call: () => j.call, reject: (m) => Object.assign(new Error(m), { nonRetryable: true }) })
  const step = DEFAULT_STEPS.at(-1)
  const r = await acts.jiraStep({}, step, { ...DEFAULT_VARS, storyKey: 'ACME-9' })
  assert.equal(j.status(), 'Закрыт')
  assert.deepEqual(j.done, ['Start PBR (skip Analysis)', 'Ready to Work', 'Start Work', 'Ready for Test (skip Review)', 'Start testing', 'Testing passed', 'Done', 'Done'])
  assert.ok(!j.done.includes('Cancel'), 'не отменой')
  assert.match(r.detail, /^Бэклог → PBR → .* → Закрыт$/)

  const stuck = fakeJira({ 'Бэклог': { Cancel: 'Закрыт', 'On Hold': 'Hold' } }, 'Бэклог')
  await assert.rejects(jiraActivities({ call: () => stuck.call, reject: (m) => Object.assign(new Error(m), { nonRetryable: true }) }).jiraStep({}, step, { ...DEFAULT_VARS, storyKey: 'X-1' }),
    (e) => e.nonRetryable && /нет подходящего перехода.*Cancel, On Hold.*closePrefer/.test(e.message))
  const loop = fakeJira({ A: { Next: 'B' }, B: { Next: 'A' } }, 'A')
  await assert.rejects(jiraActivities({ call: () => loop.call, reject: (m) => new Error(m) }).jiraStep({}, step, { ...DEFAULT_VARS, storyKey: 'X-1' }), /по кругу/)
  assert.equal(chooseTransition([{ id: '1', name: 'Back to Work' }, { id: '2', name: 'Go' }], [], ['Back']).name, 'Go')
})

test('чек-лист: все пункты — выполненными, заголовки и пояснения не трогаются', () => {
  const src = '# DOD\n- Пройдено код ревью\n~ План выкатки\n+ Уже сделано\nx Отменённое\n> пояснение - не пункт\n- Ещё пункт* \n'
  const { text, checked } = checkAllItems(src)
  assert.equal(checked, 4)
  assert.equal(text, '# DOD\n+ Пройдено код ревью\n+ План выкатки\n+ Уже сделано\n+ Отменённое\n> пояснение - не пункт\n+ Ещё пункт* \n')
  assert.equal(checkAllItems('# Только заголовок\n').checked, 0)
})

test('закрытие истории с валидатором чек-листа: с checklistField — пункты отмечаются до переходов; без — понятная ошибка', async () => {
  const FIELD = 'customfield_1'
  const make = () => {
    let status = 'Готово к установке', list = '# DOD\n- Код ревью\n- План выкатки\n'
    const calls = []
    const call = async (tool, args) => {
      calls.push(tool)
      if (tool === 'jira_get_issue') return JSON.stringify(args.fields === FIELD ? { key: args.issue_key, [FIELD]: { value: list } } : { key: args.issue_key, status: { name: status } })
      if (tool === 'jira_get_transitions') return JSON.stringify([{ id: 1, name: 'Done' }, { id: 2, name: 'On Hold' }])
      if (tool === 'jira_update_issue') { list = JSON.parse(args.fields)[FIELD]; return JSON.stringify({ success: true }) }
      if (tool === 'jira_transition_issue') {
        if (/^- /m.test(list)) throw new Error("Error calling tool 'transition_issue': All checklist items must be checked.")
        status = 'Закрыт'; return JSON.stringify({ success: true })
      }
      throw new Error(tool)
    }
    return { call, calls, list: () => list, status: () => status }
  }
  const reject = (m) => Object.assign(new Error(m), { nonRetryable: true })
  const step = DEFAULT_STEPS.at(-1)

  const ok = make()
  const r = await jiraActivities({ call: () => ok.call, reject }).jiraStep({}, step, { ...DEFAULT_VARS, storyKey: 'X-2', checklistField: FIELD })
  assert.equal(ok.status(), 'Закрыт')
  assert.equal(ok.list(), '# DOD\n+ Код ревью\n+ План выкатки\n')
  assert.ok(ok.calls.indexOf('jira_update_issue') < ok.calls.indexOf('jira_transition_issue'), 'чек-лист — до перехода')
  assert.match(r.detail, /Готово к установке → Закрыт · чек-лист: отмечено 2/)

  const no = make()
  await assert.rejects(jiraActivities({ call: () => no.call, reject }).jiraStep({}, step, { ...DEFAULT_VARS, storyKey: 'X-3' }),
    (e) => e.nonRetryable && /checklist.*checklistField.*Публикация в JIRA/s.test(e.message))
  assert.ok(!no.calls.includes('jira_update_issue'), 'без настройки чек-лист не трогается')
  assert.ok(JIRA_TOOLS.includes('jira_update_issue'))
})

test('Smart Checklist через API отмечает поздно появившиеся пункты и повторяет переход один раз', async () => {
  let checked = 0, transitions = 0, status = 'Готово к установке'
  const call = async (tool, args) => {
    if (tool === 'jira_get_issue') return JSON.stringify({ status: { name: status } })
    if (tool === 'jira_get_transitions') return JSON.stringify([{ id: 1, name: 'Done' }])
    if (tool === 'jira_complete_smart_checklist') {
      assert.deepEqual(args, { issue_key: 'TLND-1', done_id: 4 })
      return JSON.stringify({ checked: checked++ === 0 ? 0 : 2 })
    }
    assert.equal(tool, 'jira_transition_issue')
    if (!transitions++) throw new Error('All checklist items must be checked')
    status = 'Закрыт'
    return '{}'
  }
  const result = await jiraActivities({ call: () => call, reject: m => new Error(m) }).jiraStep({}, DEFAULT_STEPS.at(-1), {
    ...DEFAULT_VARS, storyKey: 'TLND-1', smartChecklistDoneId: '4',
  })
  assert.equal(transitions, 2)
  assert.match(result.detail, /Закрыт · чек-лист: отмечено 2/)
})
