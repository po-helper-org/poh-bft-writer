import test from 'node:test'
import assert from 'node:assert/strict'
import { isOpsAgent, opsWorkspacePath, opsRegistry, registryLookup } from '../lib-test/ops-workspace.js'

test('режим рабочего чата определяет сохранённый каталог сессии', () => {
  const at = cwd => ({ session: { header: { cwd } } })
  assert.equal(isOpsAgent(at(opsWorkspacePath())), true)
  assert.equal(isOpsAgent(at(opsWorkspacePath() + '-copy')), false)
  assert.equal(isOpsAgent(at('/data/Customer-requests')), false)
  assert.equal(isOpsAgent(), false)
})

test('запрос по номеру возвращает статус и документ из реестра', async t => {
  const artifacts = [{ kind: 'fast', url: 'https://portal.example/doc' }]
  opsRegistry.cards = async () => [12, 123].map(taskId => ({ taskId, title: 'Требование', status: 'Создан', artifacts }))
  t.after(() => { delete opsRegistry.cards })
  const { items, total } = JSON.parse(await registryLookup({ query: '#12' }))
  assert.equal(total, 1)
  assert.equal(items[0].id, 12)
  assert.equal(items[0].status, 'Создан')
  assert.deepEqual(items[0].artifacts, artifacts)
})
