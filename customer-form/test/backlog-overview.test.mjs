import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Backlog, cfgFromEnv } from '../lib-test/host.js'

test('опрос доски: готовая карточка из колонки, пропущенная страница, сбой и подтверждённое удаление', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bft-overview-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ticketsFile = join(dir, 'tickets.json')
  await writeFile(ticketsFile, JSON.stringify({ one: { taskId: 1 }, two: { taskId: 2 } }))
  let status = 200
  const lookups = []
  const backlog = new Backlog({ ...cfgFromEnv({}), ticketsFile }, async url => {
    const path = new URL(url).pathname
    if (path.endsWith('/login')) return Response.json({ token: 'test' })
    if (path.endsWith('/projects')) return Response.json([{ id: 8, title: 'БФТ' }])
    if (path.endsWith('/projects/8')) return Response.json({ views: [{ id: 9, title: 'Запросы' }] })
    if (path.endsWith('/views/9/tasks')) return Response.json([{ title: 'Создан', tasks: [{ id: 1, title: 'A', created: '2026-12-15' }] }])
    assert.ok(path.endsWith('/tasks/2'))
    lookups.push(path)
    if (!status) throw new TypeError('network error')
    return Response.json({ id: 2, title: 'B', created: '2026-12-14' }, { status })
  })
  const list = () => backlog.overview(['one', 'two'])
  assert.deepEqual((await list()).map(i => [i.taskId, i.title, i.status]), [[1, 'A', 'Создан'], [2, 'B', 'Создан']])
  assert.equal(lookups.length, 1)
  for (status of [500, 503, 429, 0]) await assert.rejects(list())
  status = 404
  assert.deepEqual((await list()).map(i => i.taskId), [1])
  status = 200
  assert.deepEqual((await list()).map(i => i.taskId), [1, 2])
})
