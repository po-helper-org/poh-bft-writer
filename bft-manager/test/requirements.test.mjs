import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filterRequirementGroups, requirementGroups } from '../lib/requirements.js'

test('одна строка на заявку, скрытые исключены, стадии основаны на артефактах', () => {
  const make = (taskId, status) => ({ key: String(taskId), title: 'Заявка ' + taskId, manual: { taskId }, status })
  const funnel = { items: ['new','queued','queued','queued','queued','queued','queued','rejected'].map((s,i) => make(i+1,s)) }
  const cards = funnel.items.map(i => ({ id: i.manual.taskId, title: i.title, links: [] }))
  const boards = { requests: cards, bft: [{id:20, links:[cards[4]]}] }
  const items = new Map([[3,'REQUEST_DONE'],[4,'FAST_DONE'],[5,'DEEP_DONE'],[6,'REVIEW_DONE'],[7,'PUBLISHED'],[8,'FAST_DONE']].map(([id, stage]) => [id, { stage }]))
  assert.deepEqual([...requirementGroups(funnel,boards,items)].map(([s,rows]) => [s,rows.map(r=>r.taskId)]),
    [['NEW',[1]],['TO_WORK',[2]],['REQUEST_DONE',[3]],['FAST_DONE',[4]],['DEEP_DONE',[5]],['REVIEW_DONE',[6]],['PUBLISHED',[7]],['CANCELED',[]]])
})

test('снимок списка один для параллельных открытий, сбрасывается по сроку, команде и при ошибке', async () => {
  const { requirementsCache } = await import('../lib/requirements-cache.js')
  let calls = 0, clock = 0, fail = false
  const cache = requirementsCache(async () => { calls++; if (fail) throw Error('tracker'); return calls }, () => clock)
  assert.deepEqual(await Promise.all([cache.read(), cache.read()]), [1,1])
  clock = 299999
  assert.equal(await cache.read(), 1)
  clock++
  assert.equal(await cache.read(), 2)
  cache.clear()
  fail = true
  await assert.rejects(cache.read(), /tracker/)
  fail = false
  assert.equal(await cache.read(), 4)
})

test('поиск по номеру оставляет точное совпадение и его статус', () => {
  const groups = new Map([
    ['NEW', [{ taskId: 49, title: 'Дубль' }, { taskId: 490, title: 'Похожий номер' }, { title: 'Заявка #49' }]],
    ['DEEP_DONE', [{ taskId: 29, title: 'Проверка статуса' }]],
  ])
  for (const query of ['49', '#49', ' № 49 ']) {
    assert.deepEqual(filterRequirementGroups(groups, query), [['NEW', [groups.get('NEW')[0]]]])
  }
  for (const query of ['#29', 'проверка', 'deep_done']) {
    assert.deepEqual(filterRequirementGroups(groups, query), [['DEEP_DONE', groups.get('DEEP_DONE')]])
  }
  assert.deepEqual(filterRequirementGroups(groups, '#4'), [])
  assert.deepEqual(filterRequirementGroups(groups, ''), [...groups])
})

test('инициативу можно найти по коду, заголовку, описанию, полям и всем фрагментам вместе', () => {
  const initiative = {
    key: 'sheet:INI-172', ref: 'INI-172', title: 'ЛК по Кино для ВТБ афиши',
    text: 'Описание: Создание ЛК для ВТБ', fields: { Канал: 'Мобильное приложение' },
    status: 'queued', queued: { taskId: 29 },
  }
  const cards = { requests: [{ id: 29, title: 'Карточка портала', description: 'Возврат билета', links: [] }], bft: [] }
  const groups = requirementGroups({ items: [initiative] }, cards, new Map())
  for (const query of ['ini-172', 'по Кино для ВТБ', 'Создание ЛК для ВТБ', 'мобильное прил', 'возврат билета',
    '**INI-172**\n**ЛК по Кино для ВТБ афиши**\nСоздание ЛК для ВТБ']) {
    const matches = filterRequirementGroups(groups, query)
    assert.deepEqual(matches.map(([stage, rows]) => [stage, rows.map(row => row.taskId)]), [['TO_WORK', [29]]])
  }
  assert.deepEqual(filterRequirementGroups(groups, 'INI-172 аэропорт'), [])
})

test('ссылки публикации следуют за заявкой, включая строку связанного БФТ', () => {
  const publication = { documentUrl: 'https://wiki.example/pages/12', epicUrl: 'https://jira.example/browse/PO-18' }
  const requests = [12, 18, 25].map(id => ({ id, title: 'Заявка ' + id, links: [] }))
  const bft = [{ id: 40, links: [requests[1]], title: 'БФТ' }]
  const funnel = { items: [{ key: '12', title: 'Заявка', manual: { taskId: 12 }, status: 'queued' }] }
  const stages = new Map(requests.map(r => [r.id, { stage: 'PUBLISHED', publication: { ...publication, documentUrl: publication.documentUrl + '/' + r.id } }]))
  const rows = requirementGroups(funnel, { requests, bft }, stages).get('PUBLISHED')
  assert.deepEqual(rows.map(r => [r.taskId, r.publication]), [[12, stages.get(12).publication], [40, stages.get(18).publication], [25, stages.get(25).publication]])
})

test('отмена в очереди видна для инициативы, заявки и самостоятельной проработки', () => {
  const canceled = { stage: 'CANCELED', at: '2026-12-15' }
  const make = id => ({ id, title: String(id), links: [], funnelMark: canceled })
  const requests = [1, 2, 3].map(make)
  const bft = [make(4), { ...make(5), funnelMark: undefined, links: [requests[2]] }]
  const initiative = { key: '1', title: 'Дубль', status: 'queued', manual: { taskId: 1 } }
  const groups = requirementGroups({ items: [initiative] }, { requests, bft }, new Map([[1, { stage: 'PUBLISHED' }]]))
  const rows = groups.get('CANCELED')
  assert.deepEqual(rows.map(r => r.taskId), [1, 4, 5, 2])
  assert.equal(rows[0].needsIntake, false)
})
