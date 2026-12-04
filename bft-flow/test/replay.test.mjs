// Повтор записанных историй новым кодом цикла: детерминизм (ADR-0022, патчи handoff-waits-deep, publish-to-estimate).
// Сервер Temporal не нужен: история из фикстуры, workflow — из lib/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Worker } from '@temporalio/worker'

const workflowsPath = new URL('../lib/workflows.js', import.meta.url).pathname
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))

test('история, где `published` принял код до правила, повторяется без расхождений (стадия не сдвигается)', { timeout: 120_000 }, async () => {
  const history = fixture('history-published-before-patch.json')
  // Код до правила: событие только в хронику, переносов и атрибутов поиска сверх записанного нет.
  await assert.doesNotReject(Worker.runReplayHistory({ workflowsPath }, history, 'bft-21'))
})
