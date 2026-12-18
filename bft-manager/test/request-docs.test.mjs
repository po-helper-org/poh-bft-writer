// Связанные документы заявки: та же модель, что во «Информации» чата (контракт — фикстура портала).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { attachmentsOf, bftChipOf, boardRefreshMs, cardView, linkedBftNote, portalItemsOf, portalPath, REQUEST_REFRESH_MS, requestDocsOf } from '../lib/model.js'

/** Ответ портала requestDocs() — тот же файл сверяет с функцией портала customer-form/test/request-docs.test.mjs. */
const contract = JSON.parse(readFileSync(new URL('./fixtures/request-docs-published.json', import.meta.url), 'utf8'))
const detail = readFileSync(new URL('../src/client/Detail.tsx', import.meta.url), 'utf8')
const page = readFileSync(new URL('../src/client/BftPage.tsx', import.meta.url), 'utf8')

test('ответ портала читается без потерь — доска видит те же документы, что «Информация»', () => {
  assert.deepEqual(requestDocsOf(contract), contract)
  assert.equal(requestDocsOf({ taskId: 1 }), undefined, 'старый портал — нет docs')
  assert.equal(portalPath(contract.deep.downloads[0].url), 'api/customer-form.bftDownload?session=s%209&doc=deep&format=docx')
})

test('карточка: «без БФТ» не пишем, если полный БФТ есть (опубликован, отгружен в JIRA)', () => {
  assert.deepEqual(bftChipOf(undefined, contract), { kind: 'doc', text: 'БФТ · опубликован', title: 'Полный БФТ готов · опубликован в Confluence. Задачи проработки на доске БФТ нет.' })
  const shipped = { bft: { state: 'shipped', tone: 'ok', label: 'Полный БФТ готов · отгружен в JIRA PROJ-1', hasDocument: true } }
  assert.equal(bftChipOf(undefined, shipped).text, 'БФТ · в JIRA')
  assert.equal(bftChipOf(undefined, { bft: { state: 'none', tone: 'idle', label: 'Документа БФТ ещё нет', hasDocument: false } }).text, 'без БФТ')
  assert.equal(bftChipOf(undefined, undefined).text, 'без БФТ')
  // Задача проработки на доске БФТ есть — её статус, как раньше.
  assert.deepEqual(bftChipOf({ id: 40, title: 'Проработка БФТ: X', status: 'Первичный БФТ' }, contract).text, 'БФТ · Первичный БФТ')
  // Карточка доски (cardView) без задачи, но с документом — чип документа, даже в «Оценке».
  const card = { id: 9, title: 'X', status: 'Оценка', bucketId: 0, since: new Date().toISOString(), sinceExact: true, created: '', assignee: null, roles: { po: null, techlead: null }, roleLog: [], attachments: [], links: [], hasHtml: false, url: '' }
  assert.deepEqual(cardView('requests', card, { stageLabel: '', docs: contract }).link, { kind: 'doc', text: 'БФТ · опубликован', title: 'Полный БФТ готов · опубликован в Confluence. Задачи проработки на доске БФТ нет.' })
  assert.deepEqual(cardView('requests', card, { stageLabel: '' }).link, { kind: 'missing', text: 'без БФТ' })
})

test('«Связанный БФТ» без задачи: фактическое состояние документа, а не «появится в «Ожидает PO»»', () => {
  assert.equal(linkedBftNote(contract, true), 'Полный БФТ готов · опубликован в Confluence. Задачи проработки на доске БФТ нет — её заводит перенос в «Ожидает PO».')
  assert.doesNotMatch(detail, /БФТ появится, когда запрос перейдёт/)
  assert.match(detail, /linkedBftNote\(docs, hasChat\)/)
})

test('список доски несёт docs заявки; вложения Confluence/JIRA — из них', () => {
  const items = portalItemsOf({ items: [{ taskId: 9, sessionId: 's 9', stageLabel: 'Проработка завершена — оценка', artifacts: [], docs: contract }] })
  assert.deepEqual(items.get(9).docs, contract)
  const rows = attachmentsOf({ id: 9, attachments: [] }, undefined, { files: [], confluence: null, jira: null }, undefined, contract)
  assert.deepEqual(rows.map((r) => [r.source, r.href]), [['confluence', 'https://wiki.example/pages/1']])
})

test('свежесть: детальная страница опрашивает портал, доска с открытой карточкой — чаще', () => {
  assert.equal(REQUEST_REFRESH_MS, 5_000)
  assert.equal(boardRefreshMs(true), 15_000)
  assert.equal(boardRefreshMs(false), 60_000)
  assert.match(detail, /setInterval\(load, REQUEST_REFRESH_MS\)/)
  assert.match(detail, /loadRequestDocs\(sessionId\)/, 'связанные документы — client/portalApi.ts (REQUEST_DOCS_PATH)')
  assert.match(page, /boardRefreshMs\(detailOpen\)/)
})

test('во вкладке БФТ доступна редакция до согласования первичных требований', () => {
  const revision = 'target-' + 'a'.repeat(32)
  const target = { revision, url: '/api/customer-form.targetBft?task=29&revision=' + revision, at: '2026-12-15T08:00:00Z' }
  const docs = requestDocsOf({ ...contract, taskId: 29, bft: { state: 'target', label: 'Целевой БФТ · черновик', tone: 'wait', hasDocument: true }, deep: { tone: 'idle', label: 'Не собран', stage: 'none', downloads: [] }, target })
  assert.deepEqual(docs.target, target)
  assert.equal(bftChipOf(undefined, docs).text, 'БФТ · черновик')
  assert.equal(new URL(portalPath(docs.target.url), 'https://portal.example/bft/#bft/requests/29/bft').href, 'https://portal.example/bft' + target.url)
  // Полной БФТ нет — вкладка ведёт в диалог DeepSeek, а черновик открывается с той же плашки на месте.
  assert.match(detail, /src=\{portalPath\(docs\.target\.url\)\}/)
  assert.match(detail, /onPreview\('target'\)[^\n]*Целевой БФТ · черновик/)
})
