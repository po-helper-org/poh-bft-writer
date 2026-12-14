// Полный БФТ не висит «собирается» вечно (deep-watch.ts, lifecycle.ts):
// закрытый цикл заявки → сборка в портале; зависшая сборка → «сбой». Запуск: npm test.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { requestDeep, failStaleDeep, isStaleDeep, DEEP_STALE_MS, needsPickup, settleSkippedDeep } = await import('../lib-test/deep-watch.js')
const { Lifecycle } = await import('../lib-test/lifecycle.js')
const { waitingPage } = await import('../lib-test/fast-page.js')

const request = { taskId: 7, slug: 'zayavka-7', sessionId: 's', createdAt: '2026-01-01T00:00:00.000Z' }
const event = { eventId: 'deep:requested:x', at: '2026-01-01T00:00:00.000Z', actor: { kind: 'customer' }, kind: 'deepRequested' }

/** Lifecycle с подменённым клиентом Temporal: signalWithStart ведёт себя как задано. */
function lifecycleWith(signalWithStart) {
  const logs = []
  const lc = new Lifecycle('temporal:7233', 'bft', (m) => logs.push(m))
  lc.connect = async () => ({ workflow: { signalWithStart } })
  return { lc, logs }
}

test('deliver: цикл принял — delivered; закрыт — closed; Temporal упал — failed', async () => {
  assert.equal(await lifecycleWith(async () => ({})).lc.deliver(request, event), 'delivered')
  const closed = Object.assign(new Error('already started'), { name: 'WorkflowExecutionAlreadyStartedError' })
  const { lc, logs } = lifecycleWith(async () => { throw closed })
  assert.equal(await lc.deliver(request, event), 'closed')
  assert.match(logs[0], /цикл закрыт/)
  assert.equal(await lifecycleWith(async () => { throw new Error('unavailable') }).lc.deliver(request, event), 'failed')
})

test('record: закрытый цикл — «не повторять» (true), недоступный — повторить (false)', async () => {
  const closed = Object.assign(new Error('x'), { name: 'WorkflowExecutionAlreadyStartedError' })
  assert.equal(await lifecycleWith(async () => { throw closed }).lc.record(request, event), true)
  assert.equal(await lifecycleWith(async () => { throw new Error('x') }).lc.record(request, event), false)
})

for (const [delivery, enabled, expected] of [['delivered', true, 'lifecycle'], ['closed', true, 'portal'], ['failed', true, 'portal'], ['delivered', false, 'portal']]) {
  test(`requestDeep: цикл ${enabled ? delivery : 'выключен'} → собирает ${expected}`, async () => {
    let built = 0
    const logs = []
    const where = await requestDeep('zayavka-7', {
      lifecycleEnabled: enabled, deliver: async () => delivery, buildHere: async () => { built++ }, log: (m) => logs.push(m),
    })
    assert.equal(where, expected)
    assert.equal(built, expected === 'portal' ? 1 : 0)
    if (delivery === 'closed') assert.match(logs[0], /цикл заявки закрыт — собираю в портале/)
  })
}

test('isStaleDeep: только «building» дольше порога и без идущей сборки', () => {
  const now = Date.parse('2026-01-01T01:00:00.000Z')
  const old = { stage: 'building', startedAt: new Date(now - DEEP_STALE_MS - 1000).toISOString() }
  assert.equal(isStaleDeep(old, now, false), true)
  assert.equal(isStaleDeep(old, now, true), false, 'идёт сборка — не трогаем')
  assert.equal(isStaleDeep({ ...old, startedAt: new Date(now - 60_000).toISOString() }, now, false), false)
  assert.equal(isStaleDeep({ ...old, stage: 'ready' }, now, false), false)
  assert.equal(isStaleDeep({ ...old, startedAt: '' }, now, false), false, 'время начала непонятно — не трогаем')
  assert.equal(isStaleDeep(undefined, now, false), false)
})

test('failStaleDeep: зависшая сборка → failed с причиной; свежая — как была', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'deep-watch-'))
  try {
    const files = { state: join(dir, 'deep.json') }
    const startedAt = '2026-01-01T00:00:00.000Z'
    writeFileSync(files.state, JSON.stringify({ stage: 'building', startedAt }))
    const fresh = await failStaleDeep(files, false, Date.parse(startedAt) + 60_000)
    assert.equal(fresh.stage, 'building')
    const failed = await failStaleDeep(files, false, Date.parse(startedAt) + DEEP_STALE_MS + 1)
    assert.equal(failed.stage, 'failed')
    assert.match(failed.error, /зависла.*Собрать заново/)
    const disk = JSON.parse(readFileSync(files.state, 'utf8'))
    assert.equal(disk.stage, 'failed')
    assert.equal(disk.startedAt, startedAt)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('экран ожидания полного БФТ: «дольше обычного» говорит про сбой и «Собрать заново», а не про чат', () => {
  const deep = waitingPage('s', { stage: 'building', startedAt: '2026-01-01T00:00:00.000Z' }, '/status', 'deep')
  assert.match(deep, /Собрать заново/)
  assert.doesNotMatch(deep, /ассистент задал вопрос/)
  const fast = waitingPage('s', { stage: 'building', startedAt: '2026-01-01T00:00:00.000Z' }, '/status', 'fast')
  assert.match(fast, /ассистент задал вопрос/)
})

test('needsPickup: цикл не взял просьбу — «building» с тем же стартом и сборка не началась', () => {
  const st = { stage: 'building', startedAt: 'A' }
  assert.equal(needsPickup(st, 'A', false), true)
  assert.equal(needsPickup(st, 'A', true), false, 'сборка уже идёт')
  assert.equal(needsPickup(st, 'B', false), false, 'это уже другая просьба')
  assert.equal(needsPickup({ stage: 'ready', startedAt: 'A' }, 'A', false), false)
  assert.equal(needsPickup(undefined, 'A', false), false)
})

test('settleSkippedDeep: отказ цикла собирать → failed с причиной, а не вечное «building»', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'deep-skip-'))
  try {
    const files = { state: join(dir, 'deep.json') }
    writeFileSync(files.state, JSON.stringify({ stage: 'building', startedAt: 'A' }))
    const newer = await settleSkippedDeep(files, 'B', 'причина')
    assert.equal(newer.stage, 'building', 'чужую (другой старт) сборку не трогаем')
    const failed = await settleSkippedDeep(files, 'A', 'заявка не найдена в трекере')
    assert.equal(failed.stage, 'failed')
    assert.match(failed.error, /заявка не найдена в трекере/)
    assert.equal(JSON.parse(readFileSync(files.state, 'utf8')).stage, 'failed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('поток генерации: в панели появляется текст модели до конца вызова', async () => {
  const { generate } = await import('../lib-test/bft-deep.js')
  const progress = { steps: [], output: 'прошлая попытка', model: '' }
  const llm = {
    prepareCall: async () => ({
      config: {},
      async *stream() {
        yield { type: 'reasoning-delta', text: 'внутреннее событие' }
        yield { type: 'text-delta', text: 'Начало БФТ' }
        assert.equal(progress.model, 'writer')
        assert.equal(progress.output, 'Начало БФТ')
        yield { type: 'text-delta', text: '.'.repeat(6100) }
      },
    }),
  }
  const result = await generate(llm, { provider: 'test', model: 'writer' }, { system: '', user: '' }, new AbortController().signal, 32000, progress)
  assert.equal(result, 'Начало БФТ' + '.'.repeat(6100))
  assert.equal(progress.output, '.'.repeat(6000))
})
