// «Классификация» (ADR-0033): адрес раздела и колонки воронки инициатив.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { funnelLane, funnelLanes, parseRoute, percent, routeHash } from '../lib/model.js'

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

test('колонка по состоянию: очередь и отказ важнее вывода модели', () => {
  assert.equal(funnelLane(item('a', 'new')), 'pending')
  assert.equal(funnelLane(item('b', 'failed')), 'pending')
  assert.equal(funnelLane(item('c', 'classified', 'mine', 0.4)), 'mine')
  assert.equal(funnelLane(item('d', 'classified', 'unsure', 0.5)), 'unsure')
  assert.equal(funnelLane(item('e', 'queued', 'mine', 0.9)), 'queued')
  assert.equal(funnelLane(item('f', 'rejected', 'mine', 0.9)), 'rejected')
})

test('внутри колонки — по уверенности, пропавшие из источника в конце; поиск по номеру и названию', () => {
  const lanes = funnelLanes([
    item('x', 'classified', 'mine', 0.5),
    item('y', 'classified', 'mine', 0.9, { gone: true }),
    item('z', 'classified', 'mine', 0.7, { ref: 'INI-7' }),
  ])
  assert.deepEqual(lanes.mine.map((i) => i.key), ['z', 'x', 'y'])
  assert.deepEqual(funnelLanes([item('z', 'new', undefined, 0, { ref: 'INI-7' }), item('q', 'new')], 'ini-7').pending.map((i) => i.key), ['z'])
  assert.equal(percent(0.666), '67%')
})

test('заявка из источника инициатив (src-…) открывается в трекере, а не пустым чатом', async () => {
  const { openTarget } = await import('../lib/model.js')
  assert.deepEqual(openTarget({ id: 5, url: 'https://tracker.example/tasks/5', links: [] }, new Map([[5, 'src-abc']])), { kind: 'tracker', url: 'https://tracker.example/tasks/5' })
  assert.equal(openTarget({ id: 6, url: '', links: [] }, new Map([[6, 'session-1']])).kind, 'chat')
})
