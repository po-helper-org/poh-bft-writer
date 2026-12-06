// Перенос на общий Temporal с шифрованием (ADR-0034) на локальном сервере Temporal. Только с BFT_FLOW_E2E=1.
// Сценарий переноса: цикл заявки начат без шифрования (история открытым текстом), воркер и клиент
// перезапущены с ключом — цикл дочитывает старую историю, новые события ложатся шифртекстом.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TestWorkflowEnvironment } from '@temporalio/testing'
import { Worker } from '@temporalio/worker'
import { Client } from '@temporalio/client'
import { ensureSearchAttributes } from '../lib/setup.js'
import { dataConverterFromEnv } from '../lib/temporal-codec.js'

const KEY = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff'
const workflowsPath = new URL('../lib/workflows.js', import.meta.url).pathname
const input = { taskId: 9, slug: 'zayavka-9', sessionId: 's-9', title: 'Секретный поток', createdAt: '2026-11-19T10:00:00Z' }
const event = (id, kind) => ({ eventId: id, at: `2026-11-19T10:0${id}:00Z`, actor: { kind: 'system' }, kind })

test('открытая история → шифрование: цикл продолжается, новые события — шифртекст, чужой ключ не читает', { skip: process.env.BFT_FLOW_E2E !== '1', timeout: 180_000 }, async () => {
  const env = await TestWorkflowEnvironment.createLocal()
  try {
    await ensureSearchAttributes(env.connection, 'default', () => {})
    // 1. до переноса: без шифрования
    const plainWorker = await Worker.create({ connection: env.nativeConnection, taskQueue: 'bft-flow', workflowsPath })
    await plainWorker.runUntil(async () => {
      const h = await env.client.workflow.signalWithStart('BftLifecycle', { workflowId: 'bft-9', taskQueue: 'bft-flow', args: [input], signal: 'event', signalArgs: [event('1', 'registered')] })
      for (let i = 0; i < 50 && (await h.query('status')).events !== 1; i++) await new Promise((r) => setTimeout(r, 200))
    })
    // 2. после переноса: тот же workflow, воркер и клиент с ключом
    const dataConverter = dataConverterFromEnv('default', { POH_TEMPORAL_KEY: KEY })
    const client = new Client({ connection: env.connection, dataConverter })
    const worker = await Worker.create({ connection: env.nativeConnection, taskQueue: 'bft-flow', workflowsPath, dataConverter })
    await worker.runUntil(async () => {
      const h = await client.workflow.signalWithStart('BftLifecycle', { workflowId: 'bft-9', taskQueue: 'bft-flow', args: [input], signal: 'event', signalArgs: [event('2', 'scenarioApproved')] })
      let status
      for (let i = 0; i < 50; i++) { status = await h.query('status'); if (status.events === 2) break; await new Promise((r) => setTimeout(r, 200)) }
      assert.equal(status.events, 2, 'старая открытая история и новое событие — оба учтены')
      // 3. история в Temporal: первый сигнал — открытый, второй — шифртекст
      const { events } = await h.fetchHistory()
      const signals = events.filter((e) => e.workflowExecutionSignaledEventAttributes).map((e) => e.workflowExecutionSignaledEventAttributes.input.payloads[0])
      assert.equal(signals.length, 2)
      assert.equal(Buffer.from(signals[0].metadata.encoding).toString(), 'json/plain')
      assert.equal(Buffer.from(signals[1].metadata.encoding).toString(), 'binary/encrypted')
      assert.ok(!Buffer.from(signals[1].data).includes('scenarioApproved'))
      // 4. клиент с чужим ключом не читает ответ запроса
      const stranger = new Client({ connection: env.connection, dataConverter: dataConverterFromEnv('default', { POH_TEMPORAL_KEY: 'ff'.repeat(32) }) })
      await assert.rejects(stranger.workflow.getHandle('bft-9').query('status'))
    })
  } finally {
    await env.teardown()
  }
})
