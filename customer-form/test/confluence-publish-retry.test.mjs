// Окно «Отправить в Confluence»: ответ не-JSON (502 nginx во время выкладки, страница входа)
// не ломает окно сырым `Unexpected token '<'`, опрос хода переживает перезапуск портала,
// повтор отправки не публикует второй раз.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { READ_JSON_JS, withConfluence } from '../lib-test/confluence-publish-page.js'
import { PublishFlow, registerConfluencePublish } from '../lib-test/confluence-publish-routes.js'
import { readPublishState } from '../lib-test/confluence-publish.js'

const { cfReadJson, cfNetError } = new Function(`${READ_JSON_JS}; return { cfReadJson, cfNetError }`)()

const NGINX_502 = '<html>\r\n<head><title>502 Bad Gateway</title></head>\r\n<body>\r\n<center><h1>502 Bad Gateway</h1></center>\r\n</body>\r\n</html>\r\n'
const html = (status, body = NGINX_502, redirected = false) => {
  const r = new Response(body, { status, headers: { 'content-type': 'text/html' } })
  if (redirected) Object.defineProperty(r, 'redirected', { value: true })
  return r
}
const rejection = (p) => p.then(() => assert.fail('ожидалась ошибка'), (e) => e)

test('не-JSON ответ → понятная ошибка по-русски с кодом HTTP, а не Unexpected token', async () => {
  const e502 = await rejection(cfReadJson(html(502)))
  assert.equal(e502.status, 502)
  assert.equal(e502.transient, true)
  assert.match(e502.message, /перезапускается.*HTTP 502.*через минуту/)
  assert.doesNotMatch(e502.message, /Unexpected token|JSON/)

  for (const s of [503, 504]) assert.equal((await rejection(cfReadJson(html(s)))).transient, true)

  // Истёкшая сессия: fetch прошёл редирект на вход и получил HTML-страницу 200.
  const login = await rejection(cfReadJson(html(200, '<html><body>Вход</body></html>', true)))
  assert.equal(login.transient, false)
  assert.match(login.message, /Сессия истекла — обновите страницу/)
  assert.match((await rejection(cfReadJson(html(401, '<html></html>')))).message, /Сессия истекла/)

  const e404 = await rejection(cfReadJson(html(404, '<html>Not Found</html>')))
  assert.match(e404.message, /HTTP 404/)
  assert.equal(e404.transient, false)

  // Заголовок JSON, а тело — HTML (прокси подменил): тоже без сырого текста парсера.
  const lying = new Response(NGINX_502, { status: 502, headers: { 'content-type': 'application/json' } })
  assert.match((await rejection(cfReadJson(lying))).message, /перезапускается/)
})

test('JSON-ответы: данные как есть, ошибка портала — его текстом; обрыв сети — временный', async () => {
  assert.deepEqual(await cfReadJson(Response.json({ ok: 1 })), { ok: 1 })
  const own = await rejection(cfReadJson(Response.json({ error: 'Выберите родительскую страницу.' }, { status: 400 })))
  assert.equal(own.message, 'Выберите родительскую страницу.')
  assert.equal(own.status, 400)
  const net = cfNetError(new TypeError('Failed to fetch'))
  assert.equal(net.status, 0)
  assert.equal(net.transient, true)
  assert.match(net.message, /Нет связи с порталом/)
  assert.equal(cfNetError(own), own, 'уже разобранную ошибку не подменяет')
})

// ── Маршрут POST confluencePublish: повтор не публикует дважды ──────────────

async function setup({ start, admin = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'cf-retry-'))
  await writeFile(join(dir, 'bft.md'), '# БФТ', 'utf8')
  const routes = new Map()
  const starts = []
  const flow = {
    enabled: true,
    start: start ?? (async (req) => { starts.push(req); return `bft-${req.taskId}-confluence-${req.run}` }),
    progress: async () => ({ status: 'done' }),
  }
  registerConfluencePublish((route) => { routes.set(route.path, route); return () => {} }, {
    root: dir,
    request: async (s) => (s === 'sess' ? { taskId: 12, slug: 'x', dir, md: join(dir, 'bft.md'), ready: true, title: 'Т', systems: [] } : undefined),
    confluence: () => undefined,
    configured: () => true,
    flow,
    isAdmin: () => admin,
  })
  const publish = (body) => routes.get('/api/customer-form.confluencePublish').fetch(new Request('http://portal.test/bft/api/customer-form.confluencePublish', { method: 'POST', body: JSON.stringify(body) }))
  const get = (name, query) => routes.get(`/api/customer-form.${name}`).fetch(new Request(`http://portal.test/bft/api/customer-form.${name}?${query}`))
  return { dir, starts, publish, get }
}

test('заказчик (не PO и не администратор): поиск и отправка — 403, ход и ссылка — доступны', async () => {
  const { starts, publish, get } = await setup({ admin: false })
  const sent = await publish({ session: 'sess', parent: { id: '100', title: 'Родитель' } })
  assert.equal(sent.status, 403)
  assert.match((await sent.json()).error, /PO или администратор/)
  assert.equal(starts.length, 0)
  const search = await get('confluenceSearch', 'session=sess&q=БФТ')
  assert.equal(search.status, 403)
  assert.equal((await get('confluenceProgress', 'session=sess')).status, 200)
})

test('PO/администратор: поиск и отправка — 200', async () => {
  const { starts, publish, get } = await setup({ admin: true })
  const sent = await publish({ session: 'sess', parent: { id: '100', title: 'Родитель' } })
  assert.equal(sent.status, 200)
  assert.equal(starts.length, 1)
  const search = await get('confluenceSearch', 'session=sess&q=' + encodeURIComponent('https://wiki.example.test/pages/viewpage.action?pageId=5'))
  assert.equal(search.status, 200)
  assert.ok(Array.isArray((await search.json()).results))
})

test('повтор POST с тем же ключом попытки (ответ на первый потерялся) — тот же workflow, без второй публикации', async () => {
  const { dir, starts, publish } = await setup()
  const body = { session: 'sess', parent: { id: '100', title: 'Родитель' }, attempt: 'k1-abcdef' }
  const first = await (await publish(body)).json()
  assert.equal(first.workflowId, 'bft-12-confluence-1')
  const again = await (await publish(body)).json()
  assert.deepEqual(again, { workflowId: 'bft-12-confluence-1', already: true })
  assert.equal(starts.length, 1)
  assert.equal((await readPublishState(dir)).runs, 1)

  // Новое нажатие «Отправить» (новый ключ) — осознанный новый прогон.
  const next = await (await publish({ ...body, attempt: 'k2-abcdef' })).json()
  assert.equal(next.workflowId, 'bft-12-confluence-2')
  assert.equal(starts.length, 2)
})

test('workflow с этим номером уже запущен в Temporal — PublishFlow.start возвращает его id, а не ошибку', async () => {
  const { WorkflowExecutionAlreadyStartedError } = await import('@temporalio/client')
  const flow = new PublishFlow('127.0.0.1:1', 'bft')
  let calls = 0
  flow.connect = async () => ({ workflow: { start: async (_t, o) => { calls++; throw new WorkflowExecutionAlreadyStartedError('already', o.workflowId, 'ConfluencePublish') } } })
  assert.equal(await flow.start({ taskId: 12, slug: 'x', sessionId: 's', parent: { id: '1', title: 'p' }, run: 3 }), 'bft-12-confluence-3')
  assert.equal(calls, 1)
  flow.connect = async () => ({ workflow: { start: async () => { throw new Error('Temporal недоступен') } } })
  await assert.rejects(flow.start({ taskId: 12, slug: 'x', sessionId: 's', parent: { id: '1', title: 'p' }, run: 4 }), /недоступен/)
})

// ── Сквозной путь в браузере: опрос хода попадает на 502 во время выкладки ──

async function browser() {
  try {
    const { chromium } = await import('playwright')
    return await chromium.launch()
  } catch {
    return undefined
  }
}

const STEPS = (status) => ['convert', 'page', 'attachments', 'done'].map((key, i) => ({ key, label: key, status: i === 0 ? status : 'pending' }))
const progress = (status) => status === 'idle' ? { workflowId: null, published: null, parent: null, progress: null } : ({ workflowId: 'bft-12-confluence-1', published: null, parent: null, progress: { status: status === 'done' ? 'done' : 'running', steps: STEPS(status === 'done' ? 'done' : 'running'), parent: { id: '1', title: 'Родитель' }, warnings: [], ...(status === 'done' ? { url: 'https://wiki.example.test/pages/1' } : {}) } })

async function drive(t, answers) {
  const b = await browser()
  if (!b) { t.skip('нет Chromium для Playwright'); return undefined }
  const page = await b.newPage()
  const seen = { publish: 0, progress: 0 }
  const doc = withConfluence('<html><body><h1>БФТ</h1><nav class="cs-rail"></nav></body></html>', 'sess')
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/customer-form.confluencePublish')) { seen.publish++; return route.fulfill({ json: { workflowId: 'bft-12-confluence-1' } }) }
    if (url.pathname.endsWith('/customer-form.confluenceProgress')) {
      const a = answers(seen.progress++)
      return a === 502 ? route.fulfill({ status: 502, contentType: 'text/html', body: NGINX_502 })
        : a === 'login' ? route.fulfill({ status: 200, contentType: 'text/html', body: '<html> <head><title>Вход</title></head></html>' })
          : route.fulfill({ json: progress(a) })
    }
    if (url.pathname.endsWith('/customer-form.confluenceParents')) return route.fulfill({ json: { configured: true, searchable: true, title: 'Т', current: { id: '1', title: 'Родитель' }, published: null, suggestions: [{ id: '1', title: 'Родитель', reasons: [] }] } })
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: doc })
  })
  await page.goto('http://portal.test/bft/s/sess/bft')
  return { b, page, seen }
}

test('опрос хода переживает 502 во время выкладки и доходит до «Готово» без ошибки', async (t) => {
  // Как 2 декабря: POST 200, опрос — 200, затем 502 пока пересоздаётся портал, затем снова 200.
  const run = await drive(t, (n) => (n === 0 ? 'idle' : n < 2 ? 'running' : n < 5 ? 502 : 'done'))
  if (!run) return
  const { b, page, seen } = run
  try {
    await page.click('[data-cs-cf]')
    await page.click('#csCfSend')
    await page.waitForSelector('#csCfLost', { timeout: 10_000 })
    assert.match(await page.textContent('#csCfLost'), /перезапускается.*Продолжаю следить/)
    await page.waitForSelector('#csCfDone', { timeout: 15_000 })
    assert.equal(await page.$('#csCfErr'), null)
    assert.doesNotMatch(await page.textContent('#csCf'), /Unexpected token|not valid JSON/)
    assert.equal(seen.publish, 1)
  } finally { await b.close() }
})

test('сессия истекла посреди опроса — сообщение и «Повторить», повтор только следит, второй публикации нет', async (t) => {
  let expired = true
  const run = await drive(t, (n) => (n === 0 ? 'idle' : n === 1 ? 'running' : expired ? 'login' : 'done'))
  if (!run) return
  const { b, page, seen } = run
  try {
    await page.click('[data-cs-cf]')
    await page.click('#csCfSend')
    await page.waitForSelector('#csCfErr', { timeout: 10_000 })
    const err = await page.textContent('#csCfErr')
    assert.match(err, /Сессия истекла — обновите страницу/)
    assert.doesNotMatch(err, /Unexpected token/)
    assert.ok(await page.$('text=Обновить страницу'))
    expired = false
    await page.click('#csCfRetry')
    await page.waitForSelector('#csCfDone', { timeout: 10_000 })
    assert.equal(seen.publish, 1, 'повтор не отправляет POST публикации')
  } finally { await b.close() }
})
