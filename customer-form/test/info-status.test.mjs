// «Информация» → «Обращение»: статус запроса и его БФТ меняются прямо в карточке (только PO).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { statusesOf } from '../src/client/statuses.ts'

const overview = {
  requests: { columns: [
    { title: 'Создан', cards: [] },
    { title: 'Проработка БФТ', cards: [{ id: 12, status: 'Проработка БФТ', links: [{ id: 40, title: 'БФТ: рассылки', status: 'Первичный БФТ' }] }] },
    { title: 'Оценка', cards: [{ id: 15, status: 'Оценка', links: [] }] },
  ] },
  bft: { columns: [
    { title: 'Первичный БФТ', cards: [{ id: 40, title: 'БФТ: рассылки', status: 'Первичный БФТ' }] },
    { title: 'Ожидает согласования', cards: [] },
    { title: 'Утвержден заказчиком', cards: [] },
  ] },
}

test('статус запроса, связанный БФТ и варианты — колонки досок', () => {
  const st = statusesOf(overview, 12)
  assert.deepEqual(st.request, { id: 12, status: 'Проработка БФТ', options: ['Создан', 'Проработка БФТ', 'Оценка'] })
  assert.deepEqual(st.bft, { id: 40, title: 'БФТ: рассылки', status: 'Первичный БФТ', options: ['Первичный БФТ', 'Ожидает согласования', 'Утвержден заказчиком'] })
})

test('запрос без БФТ и запрос не на доске', () => {
  assert.equal(statusesOf(overview, 15).bft, null)
  assert.equal(statusesOf(overview, 99), undefined)
})

test('карточка показывает выбор статуса только PO и меняет его через bft-manager.move', () => {
  const panels = readFileSync(new URL('../src/client/panels.tsx', import.meta.url), 'utf8')
  const index = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  assert.match(panels, /info\.manage && loadStatuses && moveStatus\s*\? <StatusField/)
  assert.match(index, /host\.rpc\.call\('\/api', 'bft-manager\.move', \{ kind, taskId, status \}\)/)
  assert.match(panels, /moveStatus=\{moveStatus\}/, 'вкладка панели (InfoTab) тоже получает смену статуса')
})
