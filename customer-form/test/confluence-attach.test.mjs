// «Прикрепить к заявке» (окно «Отгрузить в прод → Confluence»): отправка споткнулась о чужую
// страницу с тем же названием — её ссылка сохраняется в заявку (как bft_record_publication),
// ход и родители видят опубликованную ссылку, duplicate сбрасывается. Без сети и без Temporal.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerConfluencePublish } from '../lib-test/confluence-publish-routes.js'
import { readPublishState } from '../lib-test/confluence-publish.js'
import { readConfluenceLink } from '../lib-test/request-links.js'

const PAGE = { pageId: '555', url: 'https://wiki.example.test/pages/viewpage.action?pageId=555', title: '[БФТ] x: Поток заказов', space: 'MTSLIVE' }

async function setup({ admin = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'cf-attach-'))
  const routes = new Map()
  const attached = []
  const deps = {
    root: dir,
    request: async (s) => (s === 'sess' ? { taskId: 12, slug: 'x', dir, md: join(dir, 'bft.md'), ready: true, title: 'Поток заказов', systems: [] } : undefined),
    confluence: () => undefined,
    configured: () => true,
    flow: { enabled: true, start: async () => 'wf', progress: async () => ({ status: 'failed', error: 'столкнулись с чужой страницей' }) },
    isAdmin: () => admin,
    who: () => 'po@example.test',
    attached: async (req, page) => { attached.push({ req, page }) },
  }
  const register = (r) => { routes.set(r.path, r); return () => {} }
  return { dir, routes, attached, deps, register }
}

const post = (route, body) => route.fetch(new Request('http://p/bft/api/customer-form.confluenceAttach', { method: 'POST', body: JSON.stringify(body) }))
const get = (routes, name) => routes.get(`/api/customer-form.${name}`).fetch(new Request(`http://p/bft/api/customer-form.${name}?session=sess`))

test('confluenceAttach: чужая страница из неудачного хода — в confluence.json заявки; после — ссылка видна как опубликованная', async () => {
  const s = await setup()
  registerConfluencePublish(s.register, s.deps)
  const attach = s.routes.get('/api/customer-form.confluenceAttach')

  // Столкновения не было — прикреплять нечего.
  const none = await post(attach, { session: 'sess' })
  assert.equal(none.status, 409)
  assert.match((await none.json()).error, /Нет страницы/)

  // Отправка споткнулась: ход с ошибкой несёт кандидата на прикрепление.
  await writeFile(join(s.dir, 'confluence-publish.json'), JSON.stringify({ runs: 3, workflowId: 'wf', parent: { id: '100', title: 'Раздел' }, duplicate: PAGE }), 'utf8')
  const prog = await (await get(s.routes, 'confluenceProgress')).json()
  assert.equal(prog.progress.status, 'failed')
  assert.deepEqual(prog.duplicate, PAGE)
  assert.equal(prog.published, null)

  const res = await post(attach, { session: 'sess' })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { url: PAGE.url, title: PAGE.title })
  const record = JSON.parse(await readFile(join(s.dir, 'confluence.json'), 'utf8'))
  assert.deepEqual({ ...record, at: '…' }, { url: PAGE.url, at: '…', by: 'po@example.test', pageId: PAGE.pageId, title: PAGE.title })
  assert.equal((await readPublishState(s.dir)).duplicate, undefined, 'duplicate сброшен')
  assert.deepEqual(s.attached.map((a) => a.page.url), [PAGE.url])
  assert.equal(s.attached[0].req.taskId, 12)
  // Ссылка заявки — как у записи агента, но с названием страницы.
  assert.deepEqual(await readConfluenceLink(s.dir), { url: PAGE.url, title: PAGE.title, publishedAt: record.at })

  // Ход и родители больше не предлагают прикрепить, зато показывают опубликованную ссылку.
  const after = await (await get(s.routes, 'confluenceProgress')).json()
  assert.equal(after.duplicate, undefined)
  assert.deepEqual(after.published, { url: PAGE.url, at: record.at })
  const parents = await (await get(s.routes, 'confluenceParents')).json()
  assert.deepEqual(parents.published, { url: PAGE.url, at: record.at })
})

test('confluenceAttach: только PO/администратору; заявки нет — 404', async () => {
  const s = await setup({ admin: false })
  registerConfluencePublish(s.register, s.deps)
  await writeFile(join(s.dir, 'confluence-publish.json'), JSON.stringify({ runs: 1, duplicate: PAGE }), 'utf8')
  assert.equal((await post(s.routes.get('/api/customer-form.confluenceAttach'), { session: 'sess' })).status, 403)
  assert.deepEqual(s.attached, [])

  const own = await setup({ admin: true })
  registerConfluencePublish(own.register, own.deps)
  await writeFile(join(own.dir, 'confluence-publish.json'), JSON.stringify({ runs: 1, duplicate: PAGE }), 'utf8')
  assert.equal((await post(own.routes.get('/api/customer-form.confluenceAttach'), { session: 'nope' })).status, 404)
  assert.deepEqual(own.attached, [])
})
