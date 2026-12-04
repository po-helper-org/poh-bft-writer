// Детальная страница доски и вкладка «Информация» чата говорят одними словами:
// docStates и NO_BFT_NOTE обеих сторон дают одно и то же на одних данных.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { docStates, NO_BFT_NOTE } from '../lib/model.js'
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

test('фраза «проработки БФТ ещё нет» одна на обе стороны', () => {
  assert.equal(NO_BFT_NOTE, info.NO_BFT_NOTE)
})
