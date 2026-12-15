// Источники инициатив и воронка (ADR-0033): таблица → инициативы → классификация → очередь БФТ.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  classifyPrompt, enqueueText, fetchSheetCsv, FunnelStore, InitiativeFunnel, mergeInitiatives, parseClassification,
  noteText, parseCsv, parseSheetUrl, parseSourcesBody, registerInitiatives, registerManual, rowsToInitiatives, sessionOfInitiative, SourcesStore,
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

test('настройки: только Google Таблицы, id источника переживает правку', () => {
  const before = { sources: [{ id: 'sKEEP', kind: 'google-sheet', url: SHEET, prompt: '', enabled: true }], zone: '' }
  const ok = parseSourcesBody({ sources: [{ id: 'sKEEP', url: SHEET, title: 'Реестр', prompt: 'p' }, { url: '' }], zone: ' зона ' }, before)
  assert.deepEqual(ok.errors, [])
  assert.equal(ok.value.sources.length, 1)
  assert.equal(ok.value.sources[0].id, 'sKEEP')
  assert.equal(ok.value.zone, 'зона')
  assert.ok(!('autoQueue' in ok.value), 'авто-очереди нет: решает PO в «Inbox»')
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

function funnelWith({ replies, zone = 'Организаторы мероприятий' }) {
  const dir = mkdtempSync(join(tmpdir(), 'initiatives-'))
  const sources = new SourcesStore(join(dir, 'sources.json'))
  sources.write({ sources: [{ id: 's1', kind: 'google-sheet', url: SHEET, title: 'Реестр', prompt: '', enabled: true }], zone })
  const tickets = []
  const notes = []
  let n = 0
  const model = { label: 'fake · m', complete: async (prompt) => { const r = replies(prompt.user, n++); if (r instanceof Error) throw r; return r } }
  const funnel = new InitiativeFunnel({
    sources, funnel: new FunnelStore(join(dir, 'funnel.json')),
    fetch: async (url) => (url.includes('docs.google.com') ? new Response(null, { status: 307, headers: { location: 'https://doc-0.sheets.googleusercontent.com/e' } }) : new Response(CSV, { status: 200 })),
    model: () => ({ main: model }),
    enqueue: async (sessionId, text) => { tickets.push({ sessionId, text }); return { taskId: 100 + tickets.length, url: '' } },
    history: async (sessionId, taskId, text, eventId) => { notes.push({ sessionId, taskId, text, eventId }) },
    now: () => NOW,
  })
  return { funnel, tickets, notes }
}

test('прогон: таблица → классификация; всё ждёт решения PO в «Inbox», само ничего не встаёт в команду', async () => {
  const { funnel, tickets, notes } = funnelWith({
    replies: (user) => user.includes('INI-019') ? '{"verdict":"mine","confidence":0.9,"reason":"приглашения организаторов"}'
      : user.includes('INI-011') ? '{"verdict":"unsure","confidence":0.5,"reason":"мало данных"}'
        : '{"verdict":"not_mine","confidence":0.8,"reason":"другая команда"}',
  })
  const report = await funnel.run('PO')
  assert.deepEqual([report.fetched, report.added, report.classified, report.errors.length], [3, 3, 3, 0])
  const items = funnel.deps.funnel.read().items
  const by = Object.fromEntries(items.map((i) => [i.ref ?? 'none', i]))
  assert.equal(by['INI-019'].status, 'classified', 'даже «моя» с 90% ждёт PO')
  assert.equal(tickets.length, 0, 'заявок в трекере нет, пока PO не перенёс в «В мою команду»')

  // Повторный прогон: ничего нового — модель не зовём.
  const again = await funnel.run()
  assert.deepEqual([again.added, again.classified], [0, 0])

  // «В мою команду» — заявка + заметка в историю; «Не моя зона» — отклонить.
  const queued = await funnel.queue(by['INI-019'].key, 'PO', 'берём в Q1')
  assert.equal(queued.status, 'queued')
  assert.equal(queued.queued.taskId, 101)
  assert.equal(queued.decided.note, 'берём в Q1')
  assert.equal(tickets[0].sessionId, sessionOfInitiative('s1:INI-019'))
  assert.match(tickets[0].text, /^INI-019 · Отправка приглашений/)
  assert.match(tickets[0].text, /Классификация: моя зона \(90%\)/)
  assert.deepEqual([notes.length, notes[0].taskId, notes[0].sessionId], [1, 101, sessionOfInitiative('s1:INI-019')])
  assert.equal(notes[0].text, 'Классификация: «В мою команду» (PO) — берём в Q1')
  await funnel.queue(by['INI-019'].key, 'PO')
  assert.equal(tickets.length, 1, 'повтор — та же заявка, без дубля и без второй заметки')
  assert.equal(notes.length, 1)

  const none = items.find((i) => !i.ref)
  await funnel.reject(none.key, 'PO', 'чужая команда')
  const after = Object.fromEntries(funnel.deps.funnel.read().items.map((i) => [i.ref ?? 'none', i]))
  assert.equal(after.none.status, 'rejected')
  assert.equal(after.none.decided.note, 'чужая команда')
  assert.equal(after['INI-011'].status, 'classified')
  await assert.rejects(funnel.reject(by['INI-019'].key), /уже в команде/)

  // Из «Не моя зона» — обратно в «Inbox» (классифицировать заново).
  funnel.reclassify(none.key)
  assert.equal(funnel.deps.funnel.read().items.find((i) => i.key === none.key).status, 'new')
})

test('заявка, заведённая вручную, встаёт в «Inbox»; «В мою команду» берёт её же задачу, без новой', async () => {
  const { funnel, tickets, notes } = funnelWith({ replies: () => '{"verdict":"mine","confidence":0.7,"reason":"наша"}' })
  const store = funnel.deps.funnel
  assert.equal(registerManual(store, { taskId: 77, url: 'https://t/tasks/77', sessionId: 'sess-1', text: 'Нужен экспорт отчёта\nПодробности…', at: NOW }), true)
  assert.equal(registerManual(store, { taskId: 77, url: '', sessionId: 'sess-1', text: 'x', at: NOW }), false, 'повтор — без дубля')
  assert.equal(registerManual(store, { taskId: 5, url: '', sessionId: sessionOfInitiative('s1:INI-019'), text: 'x', at: NOW }), false, 'заявки из источника в Inbox уже есть')
  const [manual] = store.read().items
  assert.deepEqual([manual.key, manual.title, manual.status, manual.sourceId], ['manual:77', 'Нужен экспорт отчёта', 'new', 'manual'])

  await funnel.run()
  assert.equal(store.read().items.find((i) => i.key === 'manual:77').status, 'classified', 'ручную заявку классифицирует та же модель')
  const queued = await funnel.queue('manual:77', 'PO', 'в мою команду')
  assert.equal(queued.queued.taskId, 77)
  assert.equal(tickets.filter((t) => t.sessionId === 'sess-1').length, 0, 'новая заявка в трекере не заводится')
  assert.deepEqual([notes.at(-1).taskId, notes.at(-1).sessionId], [77, 'sess-1'])
})

test('noteText: куда перенесли, кто и заметка', () => {
  assert.equal(noteText('Не моя зона', '  ', undefined), 'Классификация: «Не моя зона»')
  assert.equal(noteText('В мою команду', ' берём ', 'Анна'), 'Классификация: «В мою команду» (Анна) — берём')
})

test('«Загрузить»: все инициативы источника встают в «Inbox», модель не зовётся; повтор не плодит дубли и не трогает решения PO', async () => {
  let asked = 0
  const { funnel } = funnelWith({ replies: () => { asked++; return '{"verdict":"mine","confidence":0.9,"reason":"да"}' } })
  const first = await funnel.run('PO', 'load')
  assert.deepEqual([first.fetched, first.added, first.classified, first.errors.length], [3, 3, 0, 0])
  assert.equal(asked, 0, 'подсказки модели — отдельная кнопка')
  const items = funnel.deps.funnel.read().items
  assert.deepEqual(items.map((i) => i.status), ['new', 'new', 'new'], 'все ждут решения в «Inbox»')
  await funnel.reject(items[0].key, 'PO', 'не наша')
  const again = await funnel.run('PO', 'load')
  assert.deepEqual([again.fetched, again.added, again.changed], [3, 0, 0])
  const after = funnel.deps.funnel.read().items
  assert.equal(after.length, 3)
  assert.equal(after.find((i) => i.key === items[0].key).status, 'rejected', 'решение PO сохранилось')
  assert.equal(asked, 0)
  const full = await funnel.run('PO')
  assert.equal(full.classified, 2, 'без режима — как раньше: загрузка и подсказки для ждущих решения')
  assert.equal(asked, 2)
})

test('«Загрузить» вернул пропавшую из источника инициативу в «Inbox»', async () => {
  const { funnel } = funnelWith({ replies: () => '{"verdict":"mine","confidence":0.9,"reason":"да"}' })
  await funnel.run('PO', 'load')
  const data = funnel.deps.funnel.read()
  data.items[1] = { ...data.items[1], gone: true }
  funnel.deps.funnel.write(data)
  await funnel.run('PO', 'load')
  const back = funnel.deps.funnel.read().items[1]
  assert.equal(back.gone, undefined)
  assert.equal(back.status, 'new')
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
  assert.equal(view.lastRun.classified, 3, 'без тела — загрузка и подсказки')
  const load = await call('/api/customer-form.initiativesSync', { method: 'POST', body: JSON.stringify({ mode: 'load' }) })
  assert.equal(load.status, 202)
  while (funnel.running) await new Promise((r) => setTimeout(r, 5))
  const reloaded = await (await call('/api/customer-form.initiatives')).json()
  assert.equal(reloaded.lastRun.classified, 0, 'mode=load — модель не зовётся')
  assert.equal(reloaded.lastRun.fetched, 3)
  assert.equal(reloaded.items.length, 3)
  const bad = await call('/api/customer-form.initiativeDecide', { method: 'POST', body: JSON.stringify({ key: 'нет', action: 'queue' }) })
  assert.equal(bad.status, 400)
})

test('текст заявки: название первой строкой, источник и строка', () => {
  const [item] = rowsToInitiatives(parseCsv(CSV), 's1', NOW)
  const text = enqueueText(item, { id: 's1', kind: 'google-sheet', url: SHEET, title: 'Реестр', prompt: '', enabled: true })
  assert.match(text.split('\n')[0], /^INI-019 · /)
  assert.match(text, /Источник: Реестр, строка 2/)
})

test('точечная классификация из диалога обрабатывает только выбранную инициативу без загрузки или создания заявки', async () => {
  const { funnel, tickets } = funnelWith({ replies: () => JSON.stringify({ verdict: 'mine', reason: 'В зоне команды' }) })
  await funnel.run('PO', 'load')
  const [selected, other] = funnel.deps.funnel.read().items
  const report = await funnel.run('PO', { key: selected.key })
  assert.equal(report.classified, 1)
  assert.equal(report.fetched, 0)
  const items = funnel.deps.funnel.read().items
  assert.equal(items.find(i => i.key === selected.key).classification.verdict, 'mine')
  assert.equal(items.find(i => i.key === other.key).status, 'new')
  assert.deepEqual(tickets, [])
})

test('удаление инициативы переживает загрузку таблицы и повторную регистрацию ручной заявки', async () => {
  const { funnel } = funnelWith({})
  await funnel.run('PO', 'load')
  const store = funnel.deps.funnel
  const item = store.read().items[0]
  const manual = { taskId: 17, url: '', sessionId: 'test-17', text: 'Тестовая заявка', at: NOW }
  registerManual(store, manual)
  funnel.remove(item.key)
  funnel.remove(item.key)
  funnel.remove('manual:17')
  await funnel.run('PO', 'load')
  const reopened = new FunnelStore(store.file)
  assert.equal(registerManual(reopened, manual), false)
  assert.equal(reopened.read().items.length, 2)
  assert.ok(reopened.read().items.every(row => row.key !== item.key))
})

test('удаление карточки требует прав, заголовка портала и корректного номера', async () => {
  const { funnel } = funnelWith({})
  const routes = new Map()
  const deleted = []
  registerInitiatives(route => { routes.set(route.path, route); return () => {} }, {
    funnel, isAdmin: req => req.headers.has('x-test-admin'), deleteCard: async (kind, id) => { deleted.push([kind, id]) },
  })
  const remove = (headers, taskId = 17) => routes.get('/api/customer-form.deleteCard').fetch(new Request('http://portal/api/customer-form.deleteCard', {
    method: 'POST', headers, body: JSON.stringify({ kind: 'requests', taskId }),
  }))
  assert.equal((await remove({ 'x-bft-request': '1' })).status, 403)
  assert.equal((await remove({ 'x-test-admin': '1' })).status, 403)
  const headers = { 'x-test-admin': '1', 'x-bft-request': '1' }
  assert.equal((await remove(headers, -1)).status, 400)
  assert.equal((await remove(headers)).status, 200)
  assert.deepEqual(deleted, [['requests', 17]])
})
