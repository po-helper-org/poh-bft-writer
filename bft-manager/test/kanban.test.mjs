// Канбан «Управления БФТ»: колонки, свёрнутость, сводка, адреса детальной страницы.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boardStats, findCard, laneCollapsed, lanesOf, parseRoute, plainText, portalItemOf, portalItemsOf, routeHash } from '../lib/model.js'

const NOW = Date.parse('2026-10-26T12:00:00+03:00')
const ago = (days) => new Date(NOW - days * 86400_000).toISOString()
const card = (id, status, days, extra = {}) => ({ id, title: `Задача ${id}`, status, bucketId: 0, since: ago(days), sinceExact: true, created: ago(days), assignee: null, links: [], hasHtml: false, url: '', ...extra })
const column = (bucketId, title, cards) => ({ bucketId, title, count: cards.length, cards })

const requests = {
  kind: 'requests', viewId: 1, viewUrl: '',
  columns: [
    column(1, 'Создан', [card(3, 'Создан', 1), card(1, 'Создан', 12)]),
    column(2, 'Ожидает PO', []),
    column(3, 'Отменено', [card(7, 'Отменено', 40)]),
    column(4, 'Проработка БФТ', [card(5, 'Проработка БФТ', 4, { assignee: { id: 9, username: 'po', name: 'PO Один' }, links: [{ id: 40, title: 'Проработка БФТ: x' }] })]),
  ],
}
const bft = { kind: 'bft', viewId: 2, viewUrl: '', columns: [column(10, 'Backlog', [card(40, 'Backlog', 2, { links: [{ id: 5, title: 'Задача 5' }] })])] }

test('колонки: рабочие статусы по воронке, финальные в конце; карточки — дольше висящие сверху', () => {
  const lanes = lanesOf(requests)
  assert.deepEqual(lanes.map((l) => l.title), ['Создан', 'Ожидает PO', 'Проработка БФТ', 'Отменено'])
  assert.deepEqual(lanes[0].cards.map((c) => c.id), [1, 3])
  assert.equal(lanes.at(-1).final, true)
})

test('поиск сужает карточки, но счётчик колонки — полный', () => {
  const lane = lanesOf(requests, (c) => c.id === 3)[0]
  assert.deepEqual(lane.cards.map((c) => c.id), [3])
  assert.equal(lane.total, 2)
})

test('пустая колонка — всегда узкая полоса; финальные свёрнуты, выбор PO важнее', () => {
  const [created, waiting, , cancelled] = lanesOf(requests)
  assert.equal(laneCollapsed(created), false)
  assert.equal(laneCollapsed(waiting), true)
  assert.equal(laneCollapsed(waiting, { 'Ожидает PO': false }), true, 'пустую не развернуть: место — карточкам')
  assert.equal(laneCollapsed(cancelled), true)
  assert.equal(laneCollapsed(cancelled, { 'Отменено': false }), false)
  assert.equal(laneCollapsed(created, { 'Создан': true }), true)
})

test('сводка: в работе, просрочено, внимание, никто не назначен — без финальных', () => {
  // #1 «Создан» 12 дн — просрочка (норма 5), #3 — 1 день, #5 «Проработка БФТ» 4 дн — норма (внимание с 7).
  assert.deepEqual(boardStats(requests, NOW), { active: 3, overdue: 1, warning: 0, unassigned: 2 })
})

test('адреса: раздел и детальная страница, «Назад» восстанавливает', () => {
  // «Сбор идей» убран: корень раздела и старый #bft/requests ведут в «Классификацию».
  assert.deepEqual(parseRoute('#bft'), { tab: 'classify' })
  assert.deepEqual(parseRoute('#bft/requests'), { tab: 'classify' })
  assert.deepEqual(parseRoute('#bft/board'), { tab: 'board' })
  assert.deepEqual(parseRoute('#bft/requests/12'), { tab: 'requests', taskId: 12 })
  assert.deepEqual(parseRoute('#bft/board/40'), { tab: 'board', taskId: 40 })
  assert.equal(parseRoute(''), null)
  assert.equal(parseRoute('#bftx'), null)
  assert.equal(parseRoute('#bft/requests/abc'), null)
  for (const hash of ['#bft/classify', '#bft/board', '#bft/requests/12', '#bft/board/40']) assert.equal(routeHash(parseRoute(hash)), hash)
  assert.equal(routeHash(null), '')
})

test('задача по номеру: сначала доска раздела, затем соседняя', () => {
  assert.equal(findCard({ requests, bft }, 'requests', 5)?.kind, 'requests')
  assert.equal(findCard({ requests, bft }, 'requests', 40)?.kind, 'bft')
  assert.equal(findCard({ requests, bft }, 'board', 40)?.card.id, 40)
  assert.equal(findCard({ requests, bft }, 'board', 999), undefined)
})

test('описание Vikunja: HTML → текст с абзацами', () => {
  assert.equal(plainText('<p>Первый &amp; абзац</p><p>Второй<br>строка</p><ul><li>пункт</li></ul>'), 'Первый & абзац\nВторой\nстрока\n• пункт')
  assert.equal(plainText(undefined), '')
})

test('заявки портала: разбор ответа bftList, БФТ находит заявку через запрос', () => {
  const items = portalItemsOf({ ok: true, items: [
    { taskId: 5, sessionId: 's-5', stageLabel: 'Первичные требования на проверке', questions: { total: 4, answered: 1 }, artifacts: [{ kind: 'fast', label: 'Первичные', url: '/x', note: 'на проверке' }, { label: 'без url' }] },
    { taskId: 'x', sessionId: 'bad' },
  ] })
  assert.deepEqual([...items.keys()], [5])
  assert.equal(items.get(5).artifacts.length, 1)
  assert.deepEqual(items.get(5).questions, { total: 4, answered: 1 })
  assert.equal(portalItemOf(bft.columns[0].cards[0], items)?.sessionId, 's-5')
  assert.equal(portalItemOf(card(99, 'Создан', 0), items), undefined)
  assert.equal(portalItemsOf(null).size, 0)
})

test('«Заявка #N» во вкладке «Информация» (customer-form) открывает детальную страницу заявки', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../../customer-form/src/request-links.ts', import.meta.url), 'utf8')
  const m = /export const requestBoardHash = \(taskId: number\): string => `([^`]+)`/.exec(src)
  assert.ok(m, 'requestBoardHash в customer-form/src/request-links.ts')
  const hash = m[1].replace('${taskId}', '12')
  assert.deepEqual(parseRoute(hash), { tab: 'requests', taskId: 12 })
  assert.equal(routeHash(parseRoute(hash)), hash)
})
