// «Классификация» (ADR-0033): адрес раздела и колонки воронки инициатив.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FUNNEL_LANES, funnelLane, funnelLanes, parseRoute, percent, portalRelative, routeHash, runProblem, SETTINGS_HREF } from '../lib/model.js'

const item = (key, status, verdict, confidence, extra = {}) => ({
  key, title: `Инициатива ${key}`, text: '', fields: {}, row: 2, sourceId: 's1', status,
  ...(verdict ? { classification: { verdict, confidence, reason: 'r', signals: [], model: 'm', at: '' } } : {}), ...extra,
})

test('#bft/classify — раздел «Классификация», туда и обратно', () => {
  assert.deepEqual(parseRoute('#bft/classify'), { tab: 'classify' })
  assert.equal(routeHash({ tab: 'classify' }), '#bft/classify')
  assert.deepEqual(parseRoute('#bft/requests/12'), { tab: 'requests', taskId: 12 }, 'старые адреса не сломаны')
  assert.equal(parseRoute('#bft/classify/3'), null)
})

test('колонки: «Inbox», «В мою команду», «Не моя зона» — решает PO, подсказка модели колонку не определяет', () => {
  assert.deepEqual(FUNNEL_LANES.map((l) => l.title), ['Inbox', 'В мою команду', 'Не моя зона'])
  assert.equal(funnelLane(item('a', 'new')), 'inbox')
  assert.equal(funnelLane(item('b', 'failed')), 'inbox')
  assert.equal(funnelLane(item('c', 'classified', 'mine', 0.99)), 'inbox', 'даже уверенная «моя» ждёт решения PO')
  assert.equal(funnelLane(item('d', 'classified', 'not_mine', 0.99)), 'inbox')
  assert.equal(funnelLane(item('e', 'queued', 'mine', 0.9)), 'team')
  assert.equal(funnelLane(item('f', 'rejected', 'mine', 0.9)), 'not_mine')
})

test('в «Inbox» «моя зона» выше, внутри — по уверенности, пропавшие из источника в конце; поиск по номеру и названию', () => {
  const lanes = funnelLanes([
    item('x', 'classified', 'mine', 0.5),
    item('y', 'classified', 'mine', 0.9, { gone: true }),
    item('z', 'classified', 'mine', 0.7, { ref: 'INI-7' }),
    item('n', 'classified', 'not_mine', 0.95),
    item('u', 'classified', 'unsure', 0.6),
    item('w', 'new'),
  ])
  assert.deepEqual(lanes.inbox.map((i) => i.key), ['z', 'x', 'u', 'n', 'w', 'y'])
  assert.deepEqual(funnelLanes([item('z', 'new', undefined, 0, { ref: 'INI-7' }), item('q', 'new')], 'ini-7').inbox.map((i) => i.key), ['z'])
  assert.equal(percent(0.666), '67%')
})

test('«Сбор идей» убран: #bft и #bft/requests ведут в «Классификацию», карточки запросов открываются как раньше', () => {
  assert.deepEqual(parseRoute('#bft'), { tab: 'classify' })
  assert.deepEqual(parseRoute('#bft/requests'), { tab: 'classify' })
  assert.equal(routeHash({ tab: 'requests' }), '#bft/classify')
  assert.equal(routeHash({ tab: 'requests', taskId: 12 }), '#bft/requests/12')
})

test('заявка из источника инициатив (src-…) открывается в трекере, а не пустым чатом', async () => {
  const { openTarget } = await import('../lib/model.js')
  assert.deepEqual(openTarget({ id: 5, url: 'https://tracker.example/tasks/5', links: [] }, new Map([[5, 'src-abc']])), { kind: 'tracker', url: 'https://tracker.example/tasks/5' })
  assert.equal(openTarget({ id: 6, url: '', links: [] }, new Map([[6, 'session-1']])).kind, 'chat')
})

const run = (extra = {}) => ({ at: '2026-12-09T07:00:00Z', fetched: 37, added: 37, changed: 0, classified: 0, errors: [], ...extra })

test('итог прогона без сводки: тихо, если всё в порядке; иначе — что делать', () => {
  assert.equal(runProblem({ configured: true, lastRun: run() }), '')
  assert.equal(runProblem({ configured: true, lastRun: null }), '')
  assert.match(runProblem({ configured: false, lastRun: run({ fetched: 0 }) }), /не настроен/)
  assert.match(runProblem({ configured: true, lastRun: run({ fetched: 0 }) }), /ничего не прочитано.*доступ/)
  assert.equal(runProblem({ configured: true, lastRun: run({ fetched: 0, errors: ['Реестр: таблица закрыта'] }) }), 'Реестр: таблица закрыта', 'ошибка источника важнее общего «ничего»')
  const many = runProblem({ configured: true, lastRun: run({ errors: ['a', 'b', 'c', 'd', 'e'] }) })
  assert.equal(many, 'a\nb\nc\nи ещё 2')
})

test('ссылки портала не уходят в корень домена: под префиксом /bft/ ведущий «/» срезается', () => {
  const base = 'https://host.example/bft/'
  const at = (path) => new URL(portalRelative(path), base).toString()
  assert.equal(at(SETTINGS_HREF), 'https://host.example/bft/?settings=initiatives', 'настройки — внутри портала, а не /hub/')
  assert.equal(at('/'), 'https://host.example/bft/', '«Новая заявка»')
  assert.equal(at('api/customer-form.mcpAccess'), 'https://host.example/bft/api/customer-form.mcpAccess')
  assert.equal(at('./?session=s1'), 'https://host.example/bft/?session=s1')
  assert.equal(new URL(SETTINGS_HREF, base).toString(), 'https://host.example/?settings=initiatives', 'так было: мимо портала')
})
