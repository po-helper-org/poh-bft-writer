// Сам workflow на локальном сервере Temporal (dev server CLI скачивается при первом запуске).
// Только с BFT_FLOW_E2E=1: в сборке образа сети и лишних минут нет.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TestWorkflowEnvironment } from '@temporalio/testing'
import { Worker } from '@temporalio/worker'
import { ApplicationFailure } from '@temporalio/common'
import { ensureSearchAttributes } from '../lib/setup.js'

test('BftLifecycle: события → стадия, хроника, атрибуты поиска, повтор', { skip: process.env.BFT_FLOW_E2E !== '1', timeout: 180_000 }, async () => {
  const env = await TestWorkflowEnvironment.createLocal()
  try {
    await ensureSearchAttributes(env.connection, 'default', () => {})
    const worker = await Worker.create({ connection: env.nativeConnection, taskQueue: 'bft-flow', workflowsPath: new URL('../lib/workflows.js', import.meta.url).pathname })
    await worker.runUntil(async () => {
      const client = env.client
      const input = { taskId: 7, slug: 'zayavka-7', sessionId: 's-7', title: 'Поток заказов', createdAt: '2026-11-19T10:00:00Z' }
      const event = (id, kind) => ({ eventId: id, at: `2026-11-19T10:0${id}:00Z`, actor: { kind: 'system' }, kind })
      const handle = await client.workflow.signalWithStart('BftLifecycle', {
        workflowId: 'bft-7', taskQueue: 'bft-flow', args: [input], signal: 'event', signalArgs: [event('1', 'registered')],
      })
      for (const [id, kind] of [['2', 'scenarioApproved'], ['3', 'briefBuilt'], ['3', 'briefBuilt'], ['4', 'briefApproved'], ['5', 'deepReady']]) {
        await client.workflow.signalWithStart('BftLifecycle', { workflowId: 'bft-7', taskQueue: 'bft-flow', args: [input], signal: 'event', signalArgs: [event(id, kind)] })
      }
      let status
      for (let i = 0; i < 50; i++) {
        status = await handle.query('status')
        if (status.events === 5) break
        await new Promise((r) => setTimeout(r, 200))
      }
      assert.equal(status.stage, 'agreement')
      assert.equal(status.round, 1)
      assert.equal(status.events, 5, 'повтор briefBuilt не применился')
      const timeline = await handle.query('timeline')
      assert.equal(timeline.length, 5)
      const desc = await handle.describe()
      assert.deepEqual(desc.searchAttributes.BftStage, ['agreement'])
      await handle.signal('event', event('6', 'cancelled'))
      const result = await handle.result()
      assert.equal(result.stage, 'cancelled')
    })
  } finally {
    await env.teardown()
  }
})

test('шаг 2–3: пауза после ответов — таймер цикла, затем DeepBuild с временем последнего ответа', { skip: process.env.BFT_FLOW_E2E !== '1', timeout: 180_000 }, async () => {
  const env = await TestWorkflowEnvironment.createLocal()
  try {
    await ensureSearchAttributes(env.connection, 'default', () => {})
    const calls = []
    const portal = await Worker.create({
      connection: env.nativeConnection, taskQueue: 'bft-portal',
      activities: {
        async rebuildFromAnswers() { throw new Error('новый цикл так не пересобирает') },
        async buildDeep(req) { calls.push(req); return { stage: 'skipped', startedAt: req.startedAt, reason: 'ответы уже учтены сборкой' } },
      },
    })
    const flow = await Worker.create({ connection: env.nativeConnection, taskQueue: 'bft-flow', workflowsPath: new URL('../lib/workflows.js', import.meta.url).pathname })
    await portal.runUntil(flow.runUntil(async () => {
      const client = env.client
      const input = { taskId: 8, slug: 'zayavka-8', sessionId: 's-8', title: 'Отчёты', createdAt: '2026-11-19T10:00:00Z' }
      const now = new Date().toISOString()
      const send = (event) => client.workflow.signalWithStart('BftLifecycle', { workflowId: 'bft-8', taskQueue: 'bft-flow', args: [input], signal: 'event', signalArgs: [event] })
      const handle = await send({ eventId: 'ready', at: '2026-11-19T10:05:00Z', actor: { kind: 'system' }, kind: 'deepReady' })
      await send({ eventId: 'ans', at: now, actor: { kind: 'customer' }, kind: 'formAnswered', data: { rebuildAfterMs: 1500, questions: { total: 3, answered: 1 }, submission: { formId: 'f8', author: 'Мария Тестова', addressees: ['заказчика'], saved: 1, unknown: 0 } } })
      let status
      for (let i = 0; i < 50 && !(status = await handle.query('status')).rebuild; i++) await new Promise((r) => setTimeout(r, 100))
      assert.ok(status.rebuild, 'пересборка ждёт паузу')
      assert.equal(calls.length, 0)
      for (let i = 0; i < 100 && (calls.length === 0 || (status = await handle.query('status')).build); i++) await new Promise((r) => setTimeout(r, 100))
      assert.equal(calls.length, 1)
      assert.equal(calls[0].reason, 'answers')
      assert.equal(calls[0].lastSubmitAt, now)
      status = await handle.query('status')
      assert.equal(status.rebuild, undefined)
      assert.equal(status.build, undefined)
      const timeline = await handle.query('timeline')
      assert.match(timeline.at(-1).summary, /не собирали: ответы уже учтены/)
      assert.equal(status.stage, 'agreement', 'портал не собирал — стадия прежняя, не «пересборка»')
      // Входящее событие (ADR-0027): отправка с подписью и итогом пересборки по ней.
      const inbox = await handle.query('inbox')
      assert.equal(inbox.length, 1)
      assert.equal(inbox[0].author, 'Мария Тестова')
      assert.equal(inbox[0].rebuild.state, 'skipped')
      assert.match(inbox[0].rebuild.reason, /ответы уже учтены/)
      await handle.signal('event', { eventId: 'c', at: '2026-11-25T10:00:00Z', actor: { kind: 'po' }, kind: 'cancelled' })
      await handle.result()
    }))
  } finally {
    await env.teardown()
  }
})

test('шаг 3: сборку ведёт цикл — DeepBuild, ответы во время сборки → ещё одна после неё', { skip: process.env.BFT_FLOW_E2E !== '1', timeout: 180_000 }, async () => {
  const env = await TestWorkflowEnvironment.createLocal()
  try {
    await ensureSearchAttributes(env.connection, 'default', () => {})
    const calls = []
    const portal = await Worker.create({
      connection: env.nativeConnection, taskQueue: 'bft-portal',
      activities: {
        async rebuildFromAnswers() { throw new Error('шаг 3 так не пересобирает') },
        async buildDeep(req) {
          calls.push(req)
          await new Promise((r) => setTimeout(r, 3000))
          return { stage: 'ready', startedAt: req.startedAt, finishedAt: new Date().toISOString() }
        },
      },
    })
    const flow = await Worker.create({ connection: env.nativeConnection, taskQueue: 'bft-flow', workflowsPath: new URL('../lib/workflows.js', import.meta.url).pathname })
    await portal.runUntil(flow.runUntil(async () => {
      const client = env.client
      const input = { taskId: 9, slug: 'zayavka-9', sessionId: 's-9', title: 'Склад', createdAt: '2026-11-19T10:00:00Z' }
      const send = (event) => client.workflow.signalWithStart('BftLifecycle', { workflowId: 'bft-9', taskQueue: 'bft-flow', args: [input], signal: 'event', signalArgs: [event] })
      const t0 = new Date().toISOString()
      const handle = await send({ eventId: 'approved', at: t0, actor: { kind: 'customer' }, kind: 'briefApproved' })
      await send({ eventId: `deep:requested:${t0}`, at: t0, actor: { kind: 'customer' }, kind: 'deepRequested', data: { reason: 'approved', startedAt: t0 } })
      // Повтор просьбы во время сборки — вторую не ставит.
      await send({ eventId: 'deep:requested:again', at: t0, actor: { kind: 'po' }, kind: 'deepRequested', data: { reason: 'retry' } })
      await new Promise((r) => setTimeout(r, 1000))
      await send({ eventId: 'ans', at: new Date().toISOString(), actor: { kind: 'customer' }, kind: 'formAnswered', data: { rebuildAfterMs: 300 } })
      let status
      for (let i = 0; i < 200; i++) {
        status = await handle.query('status')
        if (calls.length === 2 && !status.build) break
        await new Promise((r) => setTimeout(r, 100))
      }
      assert.deepEqual(calls.map((c) => c.reason), ['approved', 'answers'])
      assert.equal(calls[0].startedAt, t0, 'время начала — из просьбы портала')
      assert.ok(calls[1].lastSubmitAt)
      assert.equal(status.build, undefined)
      assert.equal(status.rebuild, undefined)
      assert.equal(status.stage, 'agreement')
      assert.equal(status.round, 2)
      const timeline = await handle.query('timeline')
      assert.ok(timeline.some((t) => /после текущей сборки/.test(t.summary)))
      const children = []
      for await (const w of client.workflow.list({ query: 'WorkflowType = "DeepBuild"' })) children.push(w.workflowId)
      assert.deepEqual(children.sort(), ['bft-9-deep-1', 'bft-9-deep-2'])
      await handle.signal('event', { eventId: 'c', at: '2026-11-30T10:00:00Z', actor: { kind: 'po' }, kind: 'cancelled' })
      await handle.result()
    }))
  } finally {
    await env.teardown()
  }
})

test('шаг 4: трекер — проекция: цикл переносит между авто-колонками, решения PO не трогает', { skip: process.env.BFT_FLOW_E2E !== '1', timeout: 180_000 }, async () => {
  const env = await TestWorkflowEnvironment.createLocal()
  try {
    await ensureSearchAttributes(env.connection, 'default', () => {})
    const moves = []
    const portal = await Worker.create({
      connection: env.nativeConnection, taskQueue: 'bft-portal',
      activities: {
        async rebuildFromAnswers() { throw new Error('не нужно') },
        async buildDeep(req) { return { stage: 'skipped', startedAt: req.startedAt, reason: 'тест' } },
        async moveTicket(req) { moves.push(req); return { moved: true, column: req.to } },
      },
    })
    const flow = await Worker.create({ connection: env.nativeConnection, taskQueue: 'bft-flow', workflowsPath: new URL('../lib/workflows.js', import.meta.url).pathname })
    await portal.runUntil(flow.runUntil(async () => {
      const client = env.client
      const input = { taskId: 10, slug: 'zayavka-10', sessionId: 's-10', title: 'Касса', createdAt: '2026-11-19T10:00:00Z' }
      const send = (event) => client.workflow.signalWithStart('BftLifecycle', { workflowId: 'bft-10', taskQueue: 'bft-flow', args: [input], signal: 'event', signalArgs: [event] })
      const now = () => new Date().toISOString()
      const until = async (check) => { for (let i = 0; i < 100; i++) { const s = await handle.query('status'); if (check(s)) return s; await new Promise((r) => setTimeout(r, 100)) } return handle.query('status') }
      // Колонка ещё неизвестна — цикл не трогает трекер (так ведут себя все истории до шага 4).
      const handle = await send({ eventId: 'ready', at: '2026-11-19T10:05:00Z', actor: { kind: 'system' }, kind: 'deepReady' })
      await new Promise((r) => setTimeout(r, 500))
      assert.equal(moves.length, 0)
      await send({ eventId: 'seen-1', at: now(), actor: { kind: 'po' }, kind: 'trackerObserved', data: { to: 'Создан' } })
      let status = await until((s) => s.column === 'Проработка БФТ')
      assert.equal(status.column, 'Проработка БФТ')
      assert.deepEqual(moves.map((m) => [m.from, m.to]), [['Создан', 'Проработка БФТ']])
      // PO поставил «Ожидает PO» — его решение: цикл ждёт PO и карточку не уводит.
      await send({ eventId: 'seen-2', at: now(), actor: { kind: 'po' }, kind: 'trackerObserved', data: { to: 'Ожидает PO' } })
      status = await until((s) => s.column === 'Ожидает PO')
      await new Promise((r) => setTimeout(r, 500))
      assert.deepEqual(status.waitingFor, ['po'])
      assert.equal(moves.length, 1)
      // «Отменено» на доске — цикл закрывается.
      await send({ eventId: 'seen-3', at: now(), actor: { kind: 'po' }, kind: 'trackerObserved', data: { to: 'Отменено' } })
      const result = await handle.result()
      assert.equal(result.stage, 'cancelled')
    }))
  } finally {
    await env.teardown()
  }
})

test('публикация → «Оценка»: из «Проработки БФТ» цикл переносит карточку, из «В работу» — нет; история повторяется', { skip: process.env.BFT_FLOW_E2E !== '1', timeout: 180_000 }, async () => {
  const env = await TestWorkflowEnvironment.createLocal()
  try {
    await ensureSearchAttributes(env.connection, 'default', () => {})
    const moves = []
    const portal = await Worker.create({
      connection: env.nativeConnection, taskQueue: 'bft-portal',
      activities: {
        async rebuildFromAnswers() { throw new Error('не нужно') },
        async buildDeep(req) { return { stage: 'skipped', startedAt: req.startedAt, reason: 'тест' } },
        async moveTicket(req) {
          moves.push(req)
          // Заявка 32: первый перенос не удаётся (трекер недоступен) — повторит автопроверка.
          if (req.taskId === 32 && moves.filter((m) => m.taskId === 32).length === 1) throw ApplicationFailure.nonRetryable('трекер недоступен')
          return (req.allowedFrom ?? []).includes(req.from) ? { moved: true, column: req.to } : { moved: false, column: req.from }
        },
      },
    })
    const workflowsPath = new URL('../lib/workflows.js', import.meta.url).pathname
    const flow = await Worker.create({ connection: env.nativeConnection, taskQueue: 'bft-flow', workflowsPath })
    await portal.runUntil(flow.runUntil(async () => {
      const client = env.client
      const now = () => new Date().toISOString()
      const cycle = (taskId) => {
        const input = { taskId, slug: `zayavka-${taskId}`, sessionId: `s-${taskId}`, title: 'Публикация', createdAt: '2026-11-19T10:00:00Z' }
        const send = (event) => client.workflow.signalWithStart('BftLifecycle', { workflowId: `bft-${taskId}`, taskQueue: 'bft-flow', args: [input], signal: 'event', signalArgs: [event] })
        return send
      }
      const until = async (handle, check) => { for (let i = 0; i < 100; i++) { const s = await handle.query('status'); if (check(s)) return s; await new Promise((r) => setTimeout(r, 100)) } return handle.query('status') }
      const published = (target) => ({ eventId: `published:${target}:1`, at: now(), actor: { kind: 'system' }, kind: 'published', summary: target === 'jira' ? 'Отгружено в JIRA' : 'Опубликовано в Confluence', data: { target, url: 'https://wiki.example/page', run: 1 } })

      // «Проработка БФТ» → публикация в Confluence → «Оценка».
      const send = cycle(30)
      const handle = await send({ eventId: 'ready', at: '2026-11-19T10:05:00Z', actor: { kind: 'system' }, kind: 'deepReady' })
      await send({ eventId: 'seen-1', at: now(), actor: { kind: 'po' }, kind: 'trackerObserved', data: { to: 'Проработка БФТ' } })
      await until(handle, (s) => s.column === 'Проработка БФТ')
      await send(published('confluence'))
      const status = await until(handle, (s) => s.column === 'Оценка')
      assert.equal(status.stage, 'validated')
      assert.equal(status.estimate, undefined)
      const move = moves.find((m) => m.taskId === 30)
      assert.deepEqual([move.from, move.to], ['Проработка БФТ', 'Оценка'])
      assert.deepEqual(move.allowedFrom, ['Создан', 'Ожидает PO', 'Проработка БФТ'])
      const timeline = await handle.query('timeline')
      assert.ok(timeline.some((t) => t.summary === 'Опубликовано в Confluence → статус «Оценка»'))

      // «В работу» до готового БФТ (цикл открыт) → отгрузка в JIRA карточку не трогает.
      const sendWork = cycle(31)
      const work = await sendWork({ eventId: 'started', at: '2026-11-19T10:05:00Z', actor: { kind: 'system' }, kind: 'deepStarted' })
      await sendWork({ eventId: 'seen-1', at: now(), actor: { kind: 'po' }, kind: 'trackerObserved', data: { to: 'В работу: влёт этого квартала' } })
      await until(work, (s) => s.column?.startsWith('В работу'))
      await sendWork(published('jira'))
      await new Promise((r) => setTimeout(r, 500))
      const workStatus = await work.query('status')
      assert.equal(workStatus.column, 'В работу: влёт этого квартала')
      assert.equal(moves.filter((m) => m.taskId === 31).length, 0)

      // Автопроверка: перенос не удался — карточку снова видят до «Оценки» → цикл переносит ещё раз;
      // перенесена и сверена — PO вернул в «Проработку» — цикл не спорит.
      const sendRetry = cycle(32)
      const retry = await sendRetry({ eventId: 'ready', at: '2026-11-19T10:05:00Z', actor: { kind: 'system' }, kind: 'deepReady' })
      await sendRetry({ eventId: 'seen-1', at: now(), actor: { kind: 'po' }, kind: 'trackerObserved', data: { to: 'Проработка БФТ' } })
      await until(retry, (s) => s.column === 'Проработка БФТ')
      await sendRetry(published('confluence'))
      const failed = await until(retry, (s) => !s.estimate && moves.some((m) => m.taskId === 32))
      assert.equal(failed.column, 'Проработка БФТ')
      assert.equal(failed.published.settled, undefined, 'не сверено')
      await sendRetry({ eventId: 'seen-2', at: now(), actor: { kind: 'po' }, kind: 'trackerObserved', data: { to: 'Ожидает PO' } })
      const fixed = await until(retry, (s) => s.column === 'Оценка')
      assert.equal(fixed.published.settled, true)
      assert.deepEqual(moves.filter((m) => m.taskId === 32).map((m) => m.from), ['Проработка БФТ', 'Ожидает PO'])
      await sendRetry({ eventId: 'seen-3', at: now(), actor: { kind: 'po' }, kind: 'trackerObserved', data: { to: 'Проработка БФТ' } })
      await until(retry, (s) => s.column === 'Проработка БФТ')
      await new Promise((r) => setTimeout(r, 500))
      assert.equal(moves.filter((m) => m.taskId === 32).length, 2, 'возврат PO после сверки — его решение')
      await sendRetry({ eventId: 'cancel', at: now(), actor: { kind: 'po' }, kind: 'cancelled' })
      await retry.result()
      await Worker.runReplayHistory({ workflowsPath }, await retry.fetchHistory(), 'bft-32')

      // История с патчем повторяется новым кодом.
      await send({ eventId: 'cancel', at: now(), actor: { kind: 'po' }, kind: 'cancelled' })
      await handle.result()
      await Worker.runReplayHistory({ workflowsPath }, await handle.fetchHistory(), 'bft-30')
    }))
  } finally {
    await env.teardown()
  }
})
