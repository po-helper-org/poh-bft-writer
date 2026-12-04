// Источники инициатив и воронка (ADR-0033): таблица → инициативы → классификация → очередь БФТ.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  autoQueues, classifyPrompt, enqueueText, fetchSheetCsv, FunnelStore, InitiativeFunnel, mergeInitiatives, parseClassification,
  parseCsv, parseSheetUrl, parseSourcesBody, registerInitiatives, rowsToInitiatives, sessionOfInitiative, SourcesStore,
} from '../lib-test/initiatives.js'

const SHEET = 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUv/edit?gid=0#gid=0'
const CSV = [
  'Инициатива,Статус,Комментарии,Детали,Team,БТ,Влёт',
  '"INI-019 · Отправка приглашений от лица организатора",В продукте,,"Проблема: приглашения уходят от платформы",Команда А,https://wiki.example/pages/1,FALSE',
  '"INI-011 · Интеграция с рассылкой\nвторая строка",Новый,"Комментарий: ""оборот мал""",Проблема: свой сервис рассылок,Команда А,,TRUE',
  ',,,,,,',
  'Без номера инициатива,Новый,,,Команда Б,,FALSE',
].join('\r\n')
const NOW = '2026-12-04T10:00:00.000Z'

test('ссылка Google Таблицы → id и лист; чужие ссылки — нет', () => {
  assert.deepEqual(parseSheetUrl(SHEET), { id: '1AbCdEfGhIjKlMnOpQrStUv', gid: '0' })
  assert.deepEqual(parseSheetUrl('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUv/edit#gid=42'), { id: '1AbCdEfGhIjKlMnOpQrStUv', gid: '42' })
  assert.equal(parseSheetUrl('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUv/edit'), undefined)
})

test('CSV: кавычки, "" и перевод строки внутри ячейки', () => {
  const rows = parseCsv(CSV)
  assert.equal(rows.length, 5)
  assert.equal(rows[2][0], 'INI-011 · Интеграция с рассылкой\nвторая строка')
  assert.equal(rows[2][2], 'Комментарий: "оборот мал"')
})

test('строки → инициативы: номер, название, текст для модели, ссылка, поля карточки', () => {
  const items = rowsToInitiatives(parseCsv(CSV), 's1', NOW)
  assert.equal(items.length, 3, 'пустая строка пропущена')
  const [a, b, c] = items
  assert.equal(a.key, 's1:INI-019')
  assert.equal(a.ref, 'INI-019')
  assert.equal(a.title, 'Отправка приглашений от лица организатора')
  assert.equal(a.link, 'https://wiki.example/pages/1')
  assert.deepEqual(a.fields, { Статус: 'В продукте', Team: 'Команда А' })
  assert.match(a.text, /Детали: Проблема: приглашения уходят от платформы/)
  assert.ok(!/Влёт: FALSE/.test(a.text), 'FALSE не шумит')
  assert.match(b.text, /Влёт: TRUE/)
  assert.equal(b.title, 'Интеграция с рассылкой')
  assert.equal(c.ref, undefined)
  assert.match(c.key, /^s1:[0-9a-f]{12}$/)
  assert.equal(a.row, 2)
})

test('слияние: новые, изменённые, пропавшие; решения PO и очередь сохраняются', () => {
  const first = rowsToInitiatives(parseCsv(CSV), 's1', NOW)
  const classified = first.map((i) => ({ ...i, status: 'classified', classification: { verdict: 'mine', confidence: 0.9, reason: '', signals: [], model: 'm', at: NOW } }))
  classified[1] = { ...classified[1], status: 'queued', queued: { taskId: 7, url: '', at: NOW, auto: true } }
  const edited = parseCsv(CSV.replace('приглашения уходят от платформы', 'приглашения уходят не от того'))
  const fresh = rowsToInitiatives(edited.filter((r) => !r[0].startsWith('Без номера')), 's1', NOW)
  const other = { ...first[0], key: 's2:INI-1', sourceId: 's2' }
  const { items, added, changed } = mergeInitiatives([...classified, other], fresh, 's1', NOW)
  assert.equal(added, 0)
  assert.equal(changed, 1)
  const by = Object.fromEntries(items.map((i) => [i.key, i]))
  assert.equal(by['s1:INI-019'].status, 'new', 'изменилась — классифицировать заново')
  assert.equal(by['s1:INI-011'].status, 'queued', 'очередь не трогаем')
  assert.equal(items.find((i) => i.title === 'Без номера инициатива').gone, true)
  assert.ok(by['s2:INI-1'], 'чужой источник не трогаем')
})

test('ответ модели → классификация; мусор — ошибка', () => {
  const c = parseClassification('Вот ответ: {"verdict":"mine","confidence":85,"reason":"про рассылки организаторов","signals":["рассылки"]}', 'zai · glm-5', NOW)
  assert.equal(c.verdict, 'mine')
  assert.equal(c.confidence, 0.85)
  assert.deepEqual(c.signals, ['рассылки'])
  assert.throws(() => parseClassification('не знаю', 'm', NOW), /не JSON/)
  assert.throws(() => parseClassification('{"verdict":"maybe"}', 'm', NOW), /вердикт/)
})

test('промт: зона, правила источника и сама инициатива; без зоны — подсказка unsure', () => {
  const p = classifyPrompt('Продукт для организаторов мероприятий', 'Первая колонка — номер', { ref: 'INI-1', title: 'T', text: 'Детали: x' })
  assert.match(p.system, /"verdict":"mine\|not_mine\|unsure"/)
  assert.match(p.user, /Продукт для организаторов/)
  assert.match(p.user, /Первая колонка — номер/)
  assert.match(p.user, /## Инициатива INI-1: T/)
  assert.match(classifyPrompt('', '', { title: 'T', text: '' }).user, /отвечай unsure/)
})

test('авто-очередь: только «моя» от порога, без решения PO', () => {
  const base = { status: 'classified', classification: { verdict: 'mine', confidence: 0.7 } }
  const cfg = { autoQueue: true, threshold: 0.6 }
  assert.equal(autoQueues(cfg, base), true)
  assert.equal(autoQueues({ ...cfg, autoQueue: false }, base), false)
  assert.equal(autoQueues(cfg, { ...base, classification: { verdict: 'mine', confidence: 0.5 } }), false)
  assert.equal(autoQueues(cfg, { ...base, classification: { verdict: 'unsure', confidence: 0.9 } }), false)
  assert.equal(autoQueues(cfg, { ...base, decided: { action: 'reject' } }), false)
  assert.equal(autoQueues(cfg, { ...base, gone: true }), false)
})

test('настройки: только Google Таблицы, id источника переживает правку', () => {
  const before = { sources: [{ id: 'sKEEP', kind: 'google-sheet', url: SHEET, prompt: '', enabled: true }], zone: '', autoQueue: true, threshold: 0.6 }
  const ok = parseSourcesBody({ sources: [{ id: 'sKEEP', url: SHEET, title: 'Реестр', prompt: 'p' }, { url: '' }], zone: ' зона ', autoQueue: false, threshold: 0.8 }, before)
  assert.deepEqual(ok.errors, [])
  assert.equal(ok.value.sources.length, 1)
  assert.equal(ok.value.sources[0].id, 'sKEEP')
  assert.equal(ok.value.zone, 'зона')
  assert.equal(ok.value.autoQueue, false)
  assert.equal(ok.value.threshold, 0.8)
  assert.match(parseSourcesBody({ sources: [{ url: 'https://example.org/x' }] }, before).errors[0], /не ссылка на Google Таблицу/)
})

test('загрузка CSV: редиректы только на Google, закрытая таблица — понятная ошибка', async () => {
  const hops = []
  const fetchOk = async (url) => {
    hops.push(new URL(url).hostname)
    if (url.includes('docs.google.com')) return new Response(null, { status: 307, headers: { location: 'https://doc-0.sheets.googleusercontent.com/export/x' } })
    return new Response(CSV, { status: 200 })
  }
  assert.equal(await fetchSheetCsv(SHEET, fetchOk), CSV)
  assert.deepEqual(hops, ['docs.google.com', 'doc-0.sheets.googleusercontent.com'])
  const closed = async () => new Response(null, { status: 302, headers: { location: 'https://accounts.google.com/ServiceLogin' } })
  await assert.rejects(fetchSheetCsv(SHEET, closed), /таблица закрыта/)
  const evil = async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } })
  await assert.rejects(fetchSheetCsv(SHEET, evil), /чужой адрес/)
})

function funnelWith({ replies, autoQueue = true, zone = 'Организаторы мероприятий' }) {
  const dir = mkdtempSync(join(tmpdir(), 'initiatives-'))
  const sources = new SourcesStore(join(dir, 'sources.json'))
  sources.write({ sources: [{ id: 's1', kind: 'google-sheet', url: SHEET, title: 'Реестр', prompt: '', enabled: true }], zone, autoQueue, threshold: 0.6 })
  const tickets = []
  let n = 0
  const model = { label: 'fake · m', complete: async (prompt) => { const r = replies(prompt.user, n++); if (r instanceof Error) throw r; return r } }
  const funnel = new InitiativeFunnel({
    sources, funnel: new FunnelStore(join(dir, 'funnel.json')),
    fetch: async (url) => (url.includes('docs.google.com') ? new Response(null, { status: 307, headers: { location: 'https://doc-0.sheets.googleusercontent.com/e' } }) : new Response(CSV, { status: 200 })),
    model: () => ({ main: model }),
    enqueue: async (sessionId, text) => { tickets.push({ sessionId, text }); return { taskId: 100 + tickets.length, url: '' } },
    now: () => NOW,
  })
  return { funnel, tickets }
}

test('прогон: таблица → классификация → «моя» от порога сама встаёт в очередь, остальное ждёт PO', async () => {
  const { funnel, tickets } = funnelWith({
    replies: (user) => user.includes('INI-019') ? '{"verdict":"mine","confidence":0.9,"reason":"приглашения организаторов"}'
      : user.includes('INI-011') ? '{"verdict":"unsure","confidence":0.5,"reason":"мало данных"}'
        : '{"verdict":"not_mine","confidence":0.8,"reason":"другая команда"}',
  })
  const report = await funnel.run('PO')
  assert.deepEqual([report.fetched, report.added, report.classified, report.queued, report.errors.length], [3, 3, 3, 1, 0])
  const items = funnel.deps.funnel.read().items
  const by = Object.fromEntries(items.map((i) => [i.ref ?? 'none', i]))
  assert.equal(by['INI-019'].status, 'queued')
  assert.equal(by['INI-019'].queued.auto, true)
  assert.equal(by['INI-011'].status, 'classified')
  assert.equal(tickets.length, 1)
  assert.equal(tickets[0].sessionId, sessionOfInitiative('s1:INI-019'))
  assert.match(tickets[0].text, /^INI-019 · Отправка приглашений/)
  assert.match(tickets[0].text, /Классификация: моя зона \(90%\)/)

  // Повторный прогон: ничего нового — модель не зовём, дублей в очереди нет.
  const again = await funnel.run()
  assert.deepEqual([again.added, again.classified, again.queued], [0, 0, 0])

  // PO: «не уверен» — в очередь руками, «не моя» — отклонить.
  await funnel.queue(by['INI-011'].key, 'PO')
  const none = items.find((i) => !i.ref)
  funnel.reject(none.key, 'PO')
  const after = Object.fromEntries(funnel.deps.funnel.read().items.map((i) => [i.ref ?? 'none', i]))
  assert.equal(after['INI-011'].status, 'queued')
  assert.equal(after['INI-011'].decided.by, 'PO')
  assert.equal(after.none.status, 'rejected')
  assert.throws(() => funnel.reject(by['INI-019'].key), /уже в очереди/)
  assert.equal(tickets.length, 2)
})

test('модель упала — ошибка у инициативы, повтор на следующем прогоне', async () => {
  const { funnel } = funnelWith({ replies: (_, n) => (n === 0 ? new Error('402 баланс') : '{"verdict":"not_mine","confidence":0.9,"reason":"нет"}') })
  const first = await funnel.run()
  assert.equal(first.classified, 2)
  assert.equal(first.errors.length, 1)
  assert.equal(funnel.deps.funnel.read().items.filter((i) => i.status === 'failed').length, 1)
  const second = await funnel.run()
  assert.equal(second.classified, 1)
})

test('маршруты — только администратору; разбор стартует без ожидания', async () => {
  const { funnel } = funnelWith({ replies: () => '{"verdict":"not_mine","confidence":0.9,"reason":"нет"}' })
  const routes = new Map()
  registerInitiatives((r) => { routes.set(r.path, r); return () => {} }, { funnel, isAdmin: (req) => req.headers.get('x-admin') === '1', now: () => NOW })
  const call = (path, init = {}, admin = true) => routes.get(path).fetch(new Request(`http://x${path}`, { ...init, headers: { ...(admin ? { 'x-admin': '1' } : {}), 'content-type': 'application/json' } }))
  assert.equal((await call('/api/customer-form.initiatives', {}, false)).status, 403)
  const saved = await call('/api/customer-form.initiativeSources', { method: 'POST', body: JSON.stringify({ sources: [{ url: SHEET, title: 'Реестр' }], zone: 'зона' }) })
  assert.equal(saved.status, 200)
  const sync = await call('/api/customer-form.initiativesSync', { method: 'POST' })
  assert.equal(sync.status, 202)
  while (funnel.running) await new Promise((r) => setTimeout(r, 5))
  const view = await (await call('/api/customer-form.initiatives')).json()
  assert.equal(view.items.length, 3)
  assert.equal(view.configured, true)
  const bad = await call('/api/customer-form.initiativeDecide', { method: 'POST', body: JSON.stringify({ key: 'нет', action: 'queue' }) })
  assert.equal(bad.status, 400)
})

test('текст заявки: название первой строкой, источник и строка', () => {
  const [item] = rowsToInitiatives(parseCsv(CSV), 's1', NOW)
  const text = enqueueText(item, { id: 's1', kind: 'google-sheet', url: SHEET, title: 'Реестр', prompt: '', enabled: true })
  assert.match(text.split('\n')[0], /^INI-019 · /)
  assert.match(text, /Источник: Реестр, строка 2/)
})
