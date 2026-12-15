import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { WithStartWorkflowOperation } from '@temporalio/client'
import { TestWorkflowEnvironment } from '@temporalio/testing'
import { Worker } from '@temporalio/worker'

test('MCP: приём без портала, перезапуск воркера, два плательщика и повтор сдачи', {
  skip: process.env.BFT_FLOW_E2E !== '1', timeout: 120_000,
}, async () => {
  const env = await TestWorkflowEnvironment.createLocal()
  try {
    const workflow = env.client.workflow
    const workflowId = 'bft-generation-29'
    const taskQueue = 'bft-flow'
    const handle = workflow.getHandle(workflowId)
    const begin = (mode, key) => workflow.executeUpdateWithStart('generate', {
      args: [{ taskId: 29, sessionId: 's29', slug: 'zayavka-29', revision: 'abc', key, mode, queries: [] }],
      startWorkflowOperation: new WithStartWorkflowOperation('McpBftGeneration', {
        workflowId, taskQueue, args: [29], workflowIdConflictPolicy: 'USE_EXISTING',
      }),
    })
    const waitFor = async (key, stage) => {
      for (let i = 0; i < 100; i++) {
        const status = await handle.query('generationStatus', key)
        if (status?.stage === stage) return status
        await delay(100)
      }
      assert.fail('Не дождались ' + stage)
    }
    const flow = () => Worker.create({ connection: env.nativeConnection, taskQueue, workflowsPath: new URL('../lib/workflows.js', import.meta.url).pathname })
    let builds = 0, drafts = 0
    await (await flow()).runUntil(async () => {
      const receipts = await Promise.all([begin('portal', 'p'), begin('portal', 'p')])
      assert.ok(receipts.every(r => r.key === 'p' && r.mode === 'portal'))
      await assert.rejects(begin('client', 'c'))
    })
    const portal = await Worker.create({ connection: env.nativeConnection, taskQueue: 'bft-portal', activities: {
      async buildDeep(req) { assert.equal(req.reason, 'mcp-portal'); assert.equal(req.revision, 'abc'); builds++; return { stage: 'ready' } },
      async prepareMcpClient() { return 'Задание DSH' },
      async validateMcpClient(job, canon) {
        assert.equal(job.mode, 'client')
        drafts++
        return canon === 'ok' ? { stage: 'ready', detail: 'Документ в DSH' } : { stage: 'awaiting_client', detail: 'Замечания' }
      },
    } })
    await portal.runUntil((await flow()).runUntil(async () => {
      await waitFor('p', 'ready')
      assert.equal((await begin('portal', 'p')).stage, 'ready')
      await begin('client', 'c')
      assert.match((await waitFor('c', 'awaiting_client')).detail, /Задание DSH/)
      const submit = canon => handle.executeUpdate('submitCanon', { args: [{ key: 'c', canon, digest: canon }] })
      await submit('bad')
      assert.match((await waitFor('c', 'awaiting_client')).detail, /Замечания/)
      await submit('bad')
      await submit('ok')
      await waitFor('c', 'ready')
      assert.equal((await submit('ok')).stage, 'ready')
      assert.equal(builds, 1)
      assert.equal(drafts, 2)
      await handle.terminate()
    }))
  } finally { await env.teardown() }
})
