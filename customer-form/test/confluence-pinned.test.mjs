// «Настройки → Интеграции → Confluence»: рекомендуемые страницы-родители — первыми в окне отправки БФТ.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parsePinnedLinks, PINNED_REASON, PinnedStore, registerConfluencePinned, withPinned } from '../lib-test/confluence-pinned.js'

const WIKI = 'https://wiki.example.test'
const top = [
  { id: '300', title: 'БФТ раздела', score: 5, reasons: ['здесь лежит похожий БФТ'] },
  { id: '100', title: 'Раздел требований', score: 3, reasons: ['найдено поиском'] },
  { id: '400', title: 'Ещё раздел', score: 1, reasons: [] },
]

test('рекомендуемые — первыми в порядке настроек, без повторов, ТОП ниже', () => {
  const list = withPinned([{ id: '100', title: 'Требования (из настроек)', url: `${WIKI}/p/100` }, { id: '200', title: 'Требования команды' }], top)
  assert.deepEqual(list.map((p) => p.id), ['100', '200', '300', '400'])
  assert.equal(list[0].pinned, true)
  assert.equal(list[0].title, 'Раздел требований', 'название — свежее из подсказок')
  assert.deepEqual(list[0].reasons, [PINNED_REASON, 'найдено поиском'])
  assert.equal(list[1].pinned, true)
  assert.equal(list[2].pinned, undefined)
  assert.deepEqual(withPinned([], top), top, 'без настроек — как раньше')
})

test('своя опубликованная страница не предлагается и из настроек', () => {
  assert.deepEqual(withPinned([{ id: '500', title: 'Сама страница БФТ' }], top, ['500']).map((p) => p.id), ['300', '100', '400'])
})

test('ссылки из настроек: id из адреса, номер; короткая ссылка и название — ошибкой', () => {
  const ok = parsePinnedLinks([`${WIKI}/pages/viewpage.action?pageId=2001`, ' 2002 ', '', `${WIKI}/pages/viewpage.action?pageId=2001`])
  assert.deepEqual(ok, { refs: [{ id: '2001', url: `${WIKI}/pages/viewpage.action?pageId=2001` }, { id: '2002' }], errors: [] })
  assert.match(parsePinnedLinks([`${WIKI}/x/AbCd`]).errors[0], /короткая ссылка/)
  assert.match(parsePinnedLinks(['Раздел требований']).errors[0], /не ссылка/)
})

async function setup({ admin = true, pages = { 2001: { title: 'Требования команды', space: 'TEAM' } }, up = true } = {}) {
  const handlers = {}
  const register = (route) => { handlers[route.path] = route.fetch; return () => {} }
  const store = new PinnedStore(join(await mkdtemp(join(tmpdir(), 'pinned-')), 'portal-settings'))
  const source = {
    available: async () => up,
    searchConfluence: async () => [],
    readConfluencePage: async (id) => {
      if (!up || !pages[id]) throw new Error('нет страницы')
      return { id, ...pages[id], url: `${WIKI}/pages/viewpage.action?pageId=${id}`, text: '' }
    },
  }
  registerConfluencePinned(register, { store, isAdmin: () => admin, who: () => 'po-admin', confluence: () => source, now: () => '2026-12-01T10:00:00.000Z' })
  const call = (body) => handlers['/api/customer-form.confluencePinned'](new Request('http://x/api/customer-form.confluencePinned', body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }))
  return { call, store }
}

test('маршрут: только администратору', async () => {
  const { call } = await setup({ admin: false })
  assert.equal((await call()).status, 403)
  assert.equal((await call({ links: ['2001'] })).status, 403)
})

test('маршрут: сохранить → название и пространство из Confluence, кто и когда', async () => {
  const { call, store } = await setup()
  const res = await call({ links: [`${WIKI}/pages/viewpage.action?pageId=2001`] })
  assert.equal(res.status, 200)
  const saved = await res.json()
  assert.deepEqual(saved.pages, [{ id: '2001', title: 'Требования команды', space: 'TEAM', url: `${WIKI}/pages/viewpage.action?pageId=2001` }])
  assert.deepEqual([saved.changedAt, saved.by], ['2026-12-01T10:00:00.000Z', 'po-admin'])
  assert.deepEqual(store.read().pages.map((p) => p.id), ['2001'])
  assert.deepEqual((await (await call()).json()).pages.map((p) => p.id), ['2001'])
  assert.deepEqual((await (await call({ links: [] })).json()).pages, [], 'убрать все')
})

test('маршрут: нет страницы — 400 и список не меняется; шлюз недоступен — сохраняется номером', async () => {
  const { call, store } = await setup()
  await call({ links: ['2001'] })
  const bad = await call({ links: ['2001', '9999'] })
  assert.equal(bad.status, 400)
  assert.match((await bad.json()).error, /не найдена.*9999/)
  assert.deepEqual(store.read().pages.map((p) => p.id), ['2001'])
  assert.equal((await call({ links: [`${WIKI}/x/AbCd`] })).status, 400)

  const down = await setup({ up: false })
  const res = await (await down.call({ links: ['2002'] })).json()
  assert.deepEqual(res.pages, [{ id: '2002', title: 'Страница 2002' }])
})
