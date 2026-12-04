// Детальная страница доски и вкладка «Информация» чата говорят одними словами:
// docStates и bftDocLabel обеих сторон дают одно и то же на одних данных.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bftDocLabel, docStates, requestDocsOf } from '../lib/model.js'
import { readFileSync } from 'node:fs'
// Клиентский модуль customer-form — чистый TypeScript без зависимостей: Node читает его сам.
import * as info from '../../customer-form/src/client/statuses.ts'

const when = (iso) => `[${iso}]`
const cases = [
  {},
  { demo: null, bftFast: null, bftDeep: null, confluence: null, form: null },
  { demo: { title: 'Сценарий', approved: true }, bftFast: { approvedAt: '2026-12-01T10:00:00Z', building: false }, bftDeep: { stage: 'ready', finishedAt: '2026-12-02T10:00:00Z' }, confluence: { title: 'Страница', publishedAt: '2026-12-03T10:00:00Z' }, form: { state: 'sent', link: 'https://portal.example/f' } },
  { demo: { title: '', approved: false }, bftFast: { approvedAt: null, building: true }, bftDeep: { stage: 'building', finishedAt: null }, confluence: { title: null, publishedAt: null }, form: { state: 'draft', link: null } },
  { bftFast: { approvedAt: null, building: false }, bftDeep: { stage: 'failed', finishedAt: null }, form: { state: 'revoked', link: null } },
  { form: { state: 'none', link: null } },
]

test('статусы документов совпадают с «Информацией» чата', () => {
  for (const c of cases) assert.deepEqual(docStates(c, when), info.docStates(c, when), JSON.stringify(c))
})

const contract = JSON.parse(readFileSync(new URL('./fixtures/request-docs-published.json', import.meta.url), 'utf8'))

test('со связанными документами заявки — те же статусы на обеих сторонах', () => {
  const rebuilding = { ...contract, deep: { ...contract.deep, tone: 'progress', label: 'Готов · пересобирается', stage: 'rebuilding' } }
  for (const docs of [contract, rebuilding]) {
    for (const extra of [{}, { form: { state: 'draft', link: null } }]) {
      const c = { docs: requestDocsOf(docs), ...extra }
      assert.deepEqual(docStates(c, when), info.docStates(c, when))
    }
  }
})

test('«Статус БФТ» без задачи на доске — один текст на обе стороны', () => {
  for (const docs of [undefined, contract, { bft: { label: 'Документа БФТ ещё нет', hasDocument: false } }]) assert.equal(bftDocLabel(docs), info.bftDocLabel(docs))
})
