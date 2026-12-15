import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Lifecycle } from '../lib-test/lifecycle.js'

test('открытие доски читает последний статус фоновой сверки, даже пока следующий запрос Temporal завис', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 })
  const lifecycle = new Lifecycle('temporal')
  const status = { taskId: 7, stage: 'agreement', waitingFor: ['po'], round: 2, updatedAt: '2026-12-15T11:00:00Z' }
  let finish
  const queries = []
  lifecycle.connect = async () => ({ workflow: { getHandle: () => ({ query: name => {
    queries.push(name)
    return new Promise(resolve => { finish = resolve })
  } }) } })

  const read = lifecycle.currentStatus(7)
  await Promise.resolve()
  assert.equal(lifecycle.boardStatus(7), undefined)
  finish(status)
  assert.deepEqual(await read, status)
  const next = lifecycle.currentStatus(7)
  await Promise.resolve()
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(lifecycle.boardStatus(7), { stage: 'agreement', waitingFor: ['po'], round: 2 })
  }
  assert.equal(lifecycle.boardStatus(8), undefined)
  assert.deepEqual(queries, ['status', 'status'])
  finish({ ...status, stage: 'validated', waitingFor: [] })
  await next
  assert.equal(lifecycle.boardStatus(7).stage, 'validated')
  t.mock.timers.tick(5 * 60_000 + 1)
  assert.equal(lifecycle.boardStatus(7), undefined)
})
