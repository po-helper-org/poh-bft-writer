// JiraShip (ADR-0031): шаги шаблона по порядку, переменные шагов переходят дальше,
// ход в query, отказ JIRA — без повтора. Чистые функции — всегда; Temporal — с BFT_FLOW_E2E=1.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fillTitle, isCreateStep, linksOf } from '../lib/jira.js'

test('подпись шага и ссылки на созданные задачи', () => {
  assert.equal(fillTitle('История «{{storyTitle}}» в {{epicKey}}', { storyTitle: 'Проработка БФТ-требований' }), 'История «Проработка БФТ-требований» в {{epicKey}}')
  assert.deepEqual(linksOf({ jiraBrowse: 'https://jira.example.test/', epicKey: 'DEMO-7', storyKey: 'DEMO-8', doneId: '31' }), [
    { key: 'DEMO-7', url: 'https://jira.example.test/browse/DEMO-7', label: 'Эпик' },
    { key: 'DEMO-8', url: 'https://jira.example.test/browse/DEMO-8', label: 'История' },
  ])
  assert.deepEqual(linksOf({ epicKey: 'не ключ' }), [])
})

const steps = [
  { id: 'epic', title: 'Эпик в {{project}}', tool: 'jira_create_issue', args: {}, save: { epicKey: 'issue.key' } },
  { id: 'story', title: 'История в {{epicKey}}', tool: 'jira_create_issue', args: {}, save: { storyKey: 'issue.key' } },
  { id: 'close', title: 'Закрыть {{storyKey}}', tool: 'jira_transition_issue', args: {} },
]
const req = (run) => ({ taskId: 7, slug: 'zayavka-7', sessionId: 's-7', run, project: { key: 'DEMO' }, steps, vars: { project: 'DEMO', jiraBrowse: 'https://jira.example.test' } })

test('JiraShip: шаги по порядку, переменные дальше, отказ — без повтора', { skip: process.env.BFT_FLOW_E2E !== '1', timeout: 180_000 }, async () => {
  const { TestWorkflowEnvironment } = await import('@temporalio/testing')
  const { Worker } = await import('@temporalio/worker')
  const { ApplicationFailure } = await import('@temporalio/common')
  const { ensureSearchAttributes } = await import('../lib/setup.js')
  const env = await TestWorkflowEnvironment.createLocal()
  try {
    await ensureSearchAttributes(env.connection, 'default', () => {})
    const calls = []
    const announced = []
    let n = 10
    const portal = await Worker.create({ connection: env.nativeConnection, taskQueue: 'bft-portal', activities: { async jiraAnnounce(r, result) { announced.push([r.run, result.links.map((l) => l.key)]) } } })
    const publisher = await Worker.create({
      connection: env.nativeConnection, taskQueue: 'bft-confluence',
      activities: {
        async jiraStep(r, step, vars) {
          calls.push([r.run, step.id, { ...vars }])
          if (r.run === 2 && step.id === 'story') throw ApplicationFailure.nonRetryable('Тип задачи «Story» в проекте не найден', 'JiraRejected')
          if (step.id === 'close') return { vars: {}, detail: 'закрыта' }
          const key = `DEMO-${n++}`
          return { vars: step.id === 'epic' ? { epicKey: key } : { storyKey: key }, detail: `${key} создана` }
        },
      },
    })
    const flow = await Worker.create({ connection: env.nativeConnection, taskQueue: 'bft-flow', workflowsPath: new URL('../lib/workflows.js', import.meta.url).pathname })
    await portal.runUntil(publisher.runUntil(flow.runUntil(async () => {
      const ok = await env.client.workflow.start('JiraShip', { workflowId: 'bft-7-jira-1', taskQueue: 'bft-flow', args: [req(1)] })
      const result = await ok.result()
      assert.equal(result.status, 'done')
      assert.deepEqual(result.steps.map((s) => s.status), ['done', 'done', 'done'])
      assert.equal(result.steps[2].label, 'Закрыть DEMO-11', 'подпись — с ключом истории')
      assert.equal(calls[1][2].epicKey, 'DEMO-10', 'ключ эпика доходит до шага истории')
      assert.deepEqual(result.links.map((l) => l.url), ['https://jira.example.test/browse/DEMO-10', 'https://jira.example.test/browse/DEMO-11'])

      const bad = await env.client.workflow.start('JiraShip', { workflowId: 'bft-7-jira-2', taskQueue: 'bft-flow', args: [req(2)] })
      await assert.rejects(bad.result())
      assert.equal(calls.filter((c) => c[0] === 2 && c[1] === 'story').length, 1, 'отказ не повторяется')
      const failed = await bad.query('progress')
      assert.deepEqual(failed.steps.map((s) => s.status), ['done', 'failed', 'pending'])
      assert.match(failed.error, /Story/)
      assert.deepEqual(announced, [[1, ['DEMO-10', 'DEMO-11']]], 'итог — только у удачного')

      // «Повторить»: эпик уже есть — продолжить с истории, эпик второй раз не заводится.
      const again = await env.client.workflow.start('JiraShip', { workflowId: 'bft-7-jira-3', taskQueue: 'bft-flow', args: [{ ...req(3), resume: { done: ['epic'], vars: { epicKey: failed.vars.epicKey } } }] })
      const resumed = await again.result()
      assert.equal(resumed.status, 'done')
      assert.deepEqual(calls.filter((c) => c[0] === 3).map((c) => c[1]), ['story', 'close'], 'сделанный шаг не повторяется')
      assert.equal(calls.find((c) => c[0] === 3 && c[1] === 'story')[2].epicKey, failed.vars.epicKey)
      assert.equal(resumed.steps[0].detail, 'сделано раньше')
      assert.deepEqual(resumed.links.map((l) => l.key)[0], failed.vars.epicKey)
    })))
  } finally {
    await env.teardown()
  }
})

test('шаги создания (эпик, история, ссылка) — одна попытка; переходы — с повтором', () => {
  assert.equal(isCreateStep({ tool: 'jira_create_issue' }), true)
  assert.equal(isCreateStep({ tool: 'jira_create_remote_issue_link' }), true)
  assert.equal(isCreateStep({ tool: 'jira_batch_create_issues' }), true)
  assert.equal(isCreateStep({ tool: 'jira_add_comment' }), true)
  assert.equal(isCreateStep({ tool: 'jira_transition_issue', walk: { issue: 'x', prefer: '', avoid: '', until: 'Закрыт' } }), false)
  assert.equal(isCreateStep({ tool: 'jira_get_transitions' }), false)
  assert.equal(isCreateStep({ tool: 'jira_update_issue' }), false)
})

test('JiraShip: создание после сбоя не повторяется (дубль), переход — повторяется; отмена — не JiraRejected', { skip: process.env.BFT_FLOW_E2E !== '1', timeout: 180_000 }, async () => {
  const { TestWorkflowEnvironment } = await import('@temporalio/testing')
  const { Worker } = await import('@temporalio/worker')
  const { CancelledFailure, ApplicationFailure } = await import('@temporalio/common')
  const { WorkflowFailedError } = await import('@temporalio/client')
  const { ensureSearchAttributes } = await import('../lib/setup.js')
  const env = await TestWorkflowEnvironment.createLocal()
  try {
    await ensureSearchAttributes(env.connection, 'default', () => {})
    const calls = []
    let release
    const portal = await Worker.create({ connection: env.nativeConnection, taskQueue: 'bft-portal', activities: { async jiraAnnounce() {} } })
    const publisher = await Worker.create({
      connection: env.nativeConnection, taskQueue: 'bft-confluence',
      activities: {
        async jiraStep(r, step) {
          calls.push([r.run, step.id])
          const n = calls.filter((c) => c[0] === r.run && c[1] === step.id).length
          // Прогон 1: эпик «упал по таймауту» (а в JIRA, может, уже создан) — без повтора.
          if (r.run === 1 && step.id === 'epic') throw new Error('timeout')
          // Прогон 2: переход сорвался один раз — повтор безопасен.
          if (r.run === 2 && step.id === 'close' && n === 1) throw new Error('ECONNRESET')
          // Прогон 3: эпик висит, workflow отменяют.
          if (r.run === 3 && step.id === 'epic') await new Promise((res) => { release = res })
          if (step.id === 'close') return { vars: {} }
          return { vars: step.id === 'epic' ? { epicKey: 'DEMO-1' } : { storyKey: 'DEMO-2' } }
        },
      },
    })
    const flow = await Worker.create({ connection: env.nativeConnection, taskQueue: 'bft-flow', workflowsPath: new URL('../lib/workflows.js', import.meta.url).pathname })
    await portal.runUntil(publisher.runUntil(flow.runUntil(async () => {
      const one = await env.client.workflow.start('JiraShip', { workflowId: 'bft-7-jira-1', taskQueue: 'bft-flow', args: [req(1)] })
      await assert.rejects(one.result())
      assert.equal(calls.filter((c) => c[0] === 1 && c[1] === 'epic').length, 1, 'создание эпика — одна попытка')

      const two = await env.client.workflow.start('JiraShip', { workflowId: 'bft-7-jira-2', taskQueue: 'bft-flow', args: [req(2)] })
      assert.equal((await two.result()).status, 'done')
      assert.equal(calls.filter((c) => c[0] === 2 && c[1] === 'close').length, 2, 'переход повторён после сбоя')

      const three = await env.client.workflow.start('JiraShip', { workflowId: 'bft-7-jira-3', taskQueue: 'bft-flow', args: [req(3)] })
      while (!calls.some((c) => c[0] === 3)) await new Promise((r) => setTimeout(r, 100))
      await three.cancel()
      const err = await three.result().then(() => assert.fail('ожидалась отмена'), (e) => e)
      assert.ok(err instanceof WorkflowFailedError)
      assert.ok(err.cause instanceof CancelledFailure, `причина — отмена, а не ${err.cause?.constructor?.name}`)
      assert.ok(!(err.cause instanceof ApplicationFailure && err.cause.type === 'JiraRejected'))
      release?.()
    })))
  } finally {
    await env.teardown()
  }
})
