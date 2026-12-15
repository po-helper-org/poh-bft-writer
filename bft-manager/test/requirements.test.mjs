import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filterRequirementGroups, requirementGroups } from '../lib/requirements.js'

test('одна строка на заявку, скрытые исключены, стадии основаны на артефактах', () => {
  const make = (taskId, status) => ({ key: String(taskId), title: 'Заявка ' + taskId, manual: { taskId }, status })
  const funnel = { items: ['new','queued','queued','queued','queued','queued','queued','rejected'].map((s,i) => make(i+1,s)) }
  const cards = funnel.items.map(i => ({ id: i.manual.taskId, title: i.title, links: [] }))
  const boards = { requests: cards, bft: [{id:20, links:[cards[4]]}] }
  const items = new Map([[3,'REQUEST_DONE'],[4,'FAST_DONE'],[5,'DEEP_DONE'],[6,'REVIEW_DONE'],[7,'PUBLISHED'],[8,'FAST_DONE']])
  assert.deepEqual([...requirementGroups(funnel,boards,items)].map(([s,rows]) => [s,rows.map(r=>r.taskId)]),
    [['NEW',[1]],['TO_WORK',[2]],['REQUEST_DONE',[3]],['FAST_DONE',[4]],['DEEP_DONE',[5]],['REVIEW_DONE',[6]],['PUBLISHED',[7]]])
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
