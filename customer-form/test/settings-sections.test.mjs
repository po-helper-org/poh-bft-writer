// «Настройки» портала: четыре своих раздела — «Модели ИИ», «Интеграции», «Источники инициатив»,
// «Ключи». Только раскладка интерфейса: хранилища, ключи и маршруты прежние.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KEY_PLACES, SETTINGS_LINKS, SETTINGS_SECTIONS, sectionOfLink } from '../lib-test/settings-sections.js'
import { KEY_SPECS } from '../lib-test/keys.js'
import { afterLogin } from '../lib-test/admin.js'
import { JiraSettingsStore } from '../lib-test/jira-ship.js'
import { PinnedStore } from '../lib-test/confluence-pinned.js'

const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const client = src('src/client/index.ts')
const integrations = src('src/client/integrations.tsx')
const models = src('src/client/settings.tsx')
const jira = src('src/client/jira-settings.tsx')
const keys = src('src/client/keys.tsx')
const dataSourcesClient = src('../data-sources/src/client/index.tsx')

test('четыре раздела, порядок уникален и по возрастанию', () => {
  assert.deepEqual(SETTINGS_SECTIONS.map((s) => s.label), ['Модели ИИ', 'Интеграции', 'Источники инициатив', 'Ключи'])
  const orders = SETTINGS_SECTIONS.map((s) => s.order)
  assert.deepEqual([...orders].sort((a, b) => a - b), orders)
  assert.equal(new Set(orders).size, orders.length, 'одинаковый order — разделы прыгают')
  assert.equal(new Set(SETTINGS_SECTIONS.map((s) => s.slotId)).size, SETTINGS_SECTIONS.length)
  assert.equal(SETTINGS_SECTIONS.find((s) => s.id === 'initiatives').slotId, 'customer-form-initiatives', '«Источники инициатив» — прежний раздел')
})

test('клиент регистрирует ровно эти разделы; старых нет; data-sources свой раздел не регистрирует', () => {
  assert.match(client, /for \(const section of SETTINGS_SECTIONS\)/)
  assert.match(client, /id: section\.slotId, order: section\.order, label: \(\) => section\.label/)
  assert.equal((client.match(/sectionSlots\.inject\('settings\.section'/g) ?? []).length, 1, 'одна регистрация в цикле')
  for (const old of ["'Ключи и доступы'", "'Портал'", "'Confluence'", "'JIRA'", 'customer-form-confluence', 'customer-form-jira']) {
    assert.ok(!client.includes(old), `в client/index.ts осталось ${old}`)
  }
  assert.doesNotMatch(dataSourcesClient, /settings\.section/, '«Источники данных» — часть «Интеграций»')
  // Разделы — только администратору: регистрация внутри ветки status.admin.
  const admin = client.slice(client.indexOf('if (!status?.admin) return'), client.indexOf('openPortalSettingsFromLink()\n'))
  assert.match(admin, /for \(const section of SETTINGS_SECTIONS\)/)
})

test('ссылки ?settings= и вход администратора: старые значения ведут в новые разделы', () => {
  assert.equal(sectionOfLink('portal').label, 'Модели ИИ')
  assert.equal(sectionOfLink('models').label, 'Модели ИИ')
  for (const old of ['jira', 'confluence', 'data-sources', 'integrations']) assert.equal(sectionOfLink(old).label, 'Интеграции', old)
  assert.equal(sectionOfLink('keys').label, 'Ключи')
  assert.equal(sectionOfLink('evil'), undefined)
  assert.equal(sectionOfLink(null), undefined)
  for (const link of Object.keys(SETTINGS_LINKS)) {
    assert.equal(afterLogin(new Request(`http://p/bft/api/customer-form.admin?to=settings&section=${link}`)), `../?settings=${link}`)
  }
  assert.equal(afterLogin(new Request('http://p/bft/api/customer-form.admin?to=settings&section=evil')), '../?settings=portal')
  assert.match(src('src/index.ts'), /settingsUrl: `\$\{siblingHref\(ADMIN_PAGE\)\}\?to=settings&section=integrations`/)
})

test('ключи: каждый ключ реестра — ровно в одном месте; скрыты только нередактируемые', () => {
  const placed = Object.values(KEY_PLACES).flat()
  assert.equal(new Set(placed).size, placed.length, 'ключ в двух местах')
  assert.deepEqual([...placed].sort(), KEY_SPECS.map((k) => k.name).sort(), 'ключ реестра без места или место без ключа')
  for (const name of KEY_PLACES.hidden) assert.equal(KEY_SPECS.find((k) => k.name === name).editable, false, `${name} скрыт, но редактируется`)
  assert.deepEqual([...KEY_PLACES.keys], ['GOOGLE_DRIVE_API_KEY'], 'в «Ключах» — только Google Drive')
  assert.ok(KEY_SPECS.every((k) => k.name !== 'JIRA_BASE_URL'), 'JIRA_BASE_URL — дубль jiraBrowse, удалён')
  assert.deepEqual([...KEY_PLACES.read].sort(), KEY_SPECS.filter((k) => k.name.startsWith('DATA_SOURCES_')).map((k) => k.name).sort(), 'ключи шлюза источников — в «Интеграциях»')
  assert.match(keys, /names=\{KEY_PLACES\.keys\}/)
  assert.doesNotMatch(keys, /Задаётся не здесь/)
})

test('«Интеграции»: три части на прежних маршрутах; ключи Jira/Confluence здесь', () => {
  const parts = [...integrations.matchAll(/data-integration="(\w+)"/g)].map((m) => m[1])
  assert.deepEqual(parts, ['read', 'confluence', 'jira'])
  assert.match(integrations, /'\/api\/data-sources\.status'/)
  assert.match(integrations, /'\/api\/data-sources\.search'/)
  assert.match(integrations, /list\(KEY_PLACES\.read\)/)
  assert.match(integrations, /\{list\(KEY_PLACES\.confluence\)\}\s*<ConfluencePinnedSettings \/>/)
  assert.match(integrations, /<JiraSettingsView token=\{list\(KEY_PLACES\.jira\)\} advanced=\{list\(KEY_PLACES\.jiraAdvanced\)\} \/>/)
  assert.deepEqual([...KEY_PLACES.jiraAdvanced], ['JIRA_MCP_URL'], 'адрес MCP — под «Дополнительно»')
  assert.match(src('src/client/confluence-pinned.tsx'), /PINNED_ROUTE = '\/api\/customer-form\.confluencePinned'/)
  assert.match(jira, /SETTINGS_ROUTE = '\/api\/customer-form\.jiraSettings'/)
})

test('JIRA: шаблон шагов и адрес MCP — под «Дополнительно», проекты и переменные — на виду', () => {
  const details = jira.slice(jira.indexOf('<details data-jira-advanced>'), jira.indexOf('</details>'))
  assert.match(details, /\{props\.advanced\}/)
  assert.match(details, /data-jira-steps/)
  const before = jira.slice(0, jira.indexOf('<details data-jira-advanced>'))
  assert.match(before, /\{props\.token\}/)
  assert.match(before, /data-jira-project=/)
  assert.match(before, /data-jira-var=/)
})

test('«Модели ИИ»: чат и полный БФТ на виду, агент правок и шлюз агентов — под «Дополнительно»', () => {
  assert.match(models, /<h2 style=\{s\.title\}>Модели ИИ<\/h2>/)
  const open = models.indexOf('<details data-portal-advanced>')
  const close = models.indexOf('</details>')
  assert.ok(open > 0 && close > open)
  const before = models.slice(0, open)
  const details = models.slice(open, close)
  assert.match(before, /portal-chat-model/)
  assert.match(before, /portal-deep-model/)
  for (const id of ['portal-local-model', 'portal-review-model', 'data-portal-agent', 'portal-agent-url']) assert.match(details, new RegExp(id), id)
})

test('сохранённые на сервере значения читаются как раньше (JIRA: 3 проекта, 4 шага; Confluence: 1 страница)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'settings-kept-'))
  await mkdir(dir, { recursive: true })
  const steps = ['epic', 'link', 'story', 'close'].map((id) => ({ id, title: id, tool: 'jira_create_issue', args: {} }))
  await writeFile(join(dir, 'jira.json'), JSON.stringify({
    projects: [{ key: 'AAA', name: 'А' }, { key: 'BBB', name: 'Б' }, { key: 'BBB', name: 'Б-2', id: 'BBB-TWO' }],
    vars: { jiraBrowse: 'https://jira.example.test' }, steps, instruction: 'по шагам', changedAt: '2026-12-01T00:00:00.000Z',
  }))
  await writeFile(join(dir, 'confluence-pinned.json'), JSON.stringify({ pages: [{ id: '42', title: 'Требования', url: 'https://wiki.example.test/p/42' }] }))
  const j = new JiraSettingsStore(dir).read()
  assert.equal(j.projects.length, 3)
  assert.equal(j.steps.length, 4)
  assert.equal(j.vars.jiraBrowse, 'https://jira.example.test')
  assert.equal(j.vars.epicType, 'Epic', 'недостающие переменные — по умолчанию')
  assert.equal(new PinnedStore(dir).read().pages.length, 1)
})
