// Реестр «сессия → заявка» (tickets.json): запись атомарна — обрыв посреди save
// не опустошает файл (инцидент 17.12.2026: truncate-then-write оставил 0 байт,
// рестарт узла поднял портал с пустым реестром).
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Backlog, cfgFromEnv } from '../lib-test/host.js'

const makeBacklog = (ticketsFile, nextId) => new Backlog({ ...cfgFromEnv({}), ticketsFile }, async url => {
  const path = new URL(url).pathname
  if (path.endsWith('/login')) return Response.json({ token: 'test' })
  if (path.endsWith('/projects')) return Response.json([{ id: 8, title: 'БФТ' }])
  if (path.endsWith('/labels')) return Response.json([])
  assert.ok(path.endsWith('/projects/8/tasks'), path)
  return Response.json({ id: nextId() }, { status: 201 })
})

test('save пишет весь реестр целиком и не оставляет временный файл', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bft-tickets-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ticketsFile = join(dir, 'tickets.json')
  await writeFile(ticketsFile, JSON.stringify({ one: { taskId: 1, url: '' } }))
  const backlog = makeBacklog(ticketsFile, () => 2)
  await backlog.ensure('two', 'второе обращение')
  const saved = JSON.parse(await readFile(ticketsFile, 'utf8'))
  assert.deepEqual(Object.keys(saved).sort(), ['one', 'two'])
  assert.equal(saved.two.taskId, 2)
  assert.equal((await readdir(dir)).filter(f => f.endsWith('.tmp')).length, 0, 'tmp-файл убран rename')
})

test('сорванная запись оставляет прежний реестр нетронутым', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bft-tickets-ro-'))
  t.after(async () => { await chmod(dir, 0o755).catch(() => {}); await rm(dir, { recursive: true, force: true }) })
  const ticketsFile = join(dir, 'tickets.json')
  await writeFile(ticketsFile, JSON.stringify({ one: { taskId: 1, url: '' } }))
  const backlog = makeBacklog(ticketsFile, () => 3)
  // Каталог без права записи: временный файл не создаётся — save отклоняется,
  // но tickets.json не обнуляется (прежняя writeFile открывала его с truncate).
  await chmod(dir, 0o555)
  await assert.rejects(backlog.ensure('three', 'третье обращение'))
  await chmod(dir, 0o755)
  const saved = JSON.parse(await readFile(ticketsFile, 'utf8'))
  assert.deepEqual(Object.keys(saved), ['one'])
})
