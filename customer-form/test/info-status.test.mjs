// «Информация» → «Обращение»: статус запроса и его БФТ меняются прямо в карточке (только PO).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { bftDocLabel, docStates, statusesOf } from '../src/client/statuses.ts'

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

test('роли заявки: назначенные — по имени, остальные null', () => {
  const ov = structuredClone(overview)
  Object.assign(ov.requests.columns[1].cards[0], { assignee: { name: 'Аналитик А.' }, roles: { po: { name: 'PO Б.' }, techlead: null } })
  assert.deepEqual(statusesOf(ov, 12).roles, { po: 'PO Б.', techlead: null, analyst: 'Аналитик А.' })
  assert.deepEqual(statusesOf(overview, 15).roles, { po: null, techlead: null, analyst: null })
})

test('документы: статус словом, нет данных — «не собран / не составлен»', () => {
  const when = (iso) => `@${iso}`
  const empty = docStates({}, when)
  assert.deepEqual([empty.demo.label, empty.fast.label, empty.deep.label, empty.confluence.label, empty.form.label], ['Не составлен', 'Не собрана', 'Не собран', 'Не опубликован', 'Вопросов нет'])
  const full = docStates({
    demo: { title: 'Сценарий', approved: true }, bftFast: { approvedAt: 'A', building: false }, bftDeep: { stage: 'ready', finishedAt: 'B' },
    confluence: { title: 'Стр', publishedAt: 'C' }, form: { state: 'draft', link: null },
  }, when)
  assert.deepEqual(full.demo, { tone: 'ok', label: 'Согласован', note: '«Сценарий»' })
  assert.deepEqual(full.fast, { tone: 'ok', label: 'Согласован', note: '@A' })
  assert.deepEqual(full.deep, { tone: 'ok', label: 'Готов', note: 'собран @B' })
  assert.deepEqual(full.confluence, { tone: 'ok', label: 'Опубликован', note: '«Стр» · @C' })
  assert.deepEqual(full.form, { tone: 'wait', label: 'Не отправлена' })
  assert.equal(docStates({ bftDeep: { stage: 'failed', finishedAt: null } }).deep.label, 'Не собран')
  assert.equal(docStates({ bftFast: { approvedAt: null, building: true } }).fast.label, 'Собирается')
})

test('документы из связанных документов заявки: слово и тон — портала, пометки — со временем', () => {
  const when = (iso) => `@${iso}`
  const row = (tone, label, at) => ({ tone, label, ...(at ? { at } : {}) })
  const docs = {
    scenario: { ...row('ok', 'Согласован'), title: 'Сценарий' }, fast: row('ok', 'Согласован', 'A'),
    deep: { ...row('progress', 'Готов · пересобирается', 'B'), stage: 'rebuilding' }, confluence: null, form: { state: 'sent', url: 'https://portal.example/f' },
  }
  const st = docStates({ docs, bftDeep: { stage: 'ready', finishedAt: 'X' } }, when)
  assert.deepEqual(st.deep, { tone: 'progress', label: 'Готов · пересобирается', note: 'сборка с @B · скачать можно готовую версию' }, 'docs важнее старых полей')
  assert.deepEqual(st.fast, { tone: 'ok', label: 'Согласован', note: '@A' })
  assert.equal(st.form.label, 'Отправлена')
  assert.equal(docStates({ docs: { ...docs, deep: { ...row('idle', 'Не собран'), stage: 'none' } } }).deep.note, 'Соберётся после «Да, согласен» на первичных требованиях.')
  assert.equal(docStates({ docs, form: { state: 'draft', link: null } }).form.label, 'Не отправлена', 'сводка формы sessionInfo важнее')
})

test('статус БФТ без задачи на доске — по факту документа', () => {
  assert.equal(bftDocLabel(undefined), 'задачи проработки на доске БФТ нет')
  assert.equal(bftDocLabel({ bft: { label: 'Полный БФТ готов', hasDocument: true } }), 'Полный БФТ готов (задачи на доске БФТ нет)')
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
