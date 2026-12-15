// Связанные документы заявки — один источник для «Информации» чата и доски «Управление БФТ».
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { requestDocs } from '../lib-test/request-docs.js'

const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
const panels = readFileSync(new URL('../src/client/panels.tsx', import.meta.url), 'utf8')
/** Контракт с bft-manager: файл лежит у доски (её тесты идут в сборке образа) и читается там же requestDocsOf. */
const contract = JSON.parse(readFileSync(new URL('../../bft-manager/test/fixtures/request-docs-published.json', import.meta.url), 'utf8'))

const base = {
  taskId: 9, sessionId: 's 9', deepFile: true,
  demo: { title: 'Блок ссылок', approved: true, approvedAt: '2026-11-19T11:52:00.000Z' },
  fast: { approvedAt: '2026-11-23T13:25:00.000Z', building: false },
  deep: { stage: 'ready', startedAt: '2026-11-23T13:33:00.000Z', finishedAt: '2026-11-23T13:35:00.000Z' },
  confluence: { url: 'https://wiki.example/pages/1', title: '[БФТ] zayavka-9', publishedAt: '2026-12-01T14:59:00.000Z' },
  jira: null, ship: null,
  form: { id: 'f1', publishedAt: '2026-11-24T10:00:00.000Z', revokedAt: null, total: 4, answered: 3 },
  formUrl: (id) => `https://portal.example/bft/form?id=${id}`,
}

test('готовый и опубликованный полный БФТ без задачи на доске БФТ — «опубликован», а не «появится при «Ожидает PO»» (контракт с доской)', () => {
  const docs = requestDocs(base)
  assert.deepEqual(JSON.parse(JSON.stringify(docs)), contract)
  assert.equal(docs.bft.state, 'published')
  assert.equal(docs.bft.hasDocument, true)
  assert.equal(docs.bft.label, 'Полный БФТ готов · опубликован в Confluence')
  assert.deepEqual(docs.deep.downloads.map((d) => d.format), ['docx', 'pdf', 'md'])
  assert.equal(docs.form.url, 'https://portal.example/bft/form?id=f1')
})

test('пересборка поверх готовой версии — «Готов · пересобирается», выгрузка прошлой версии доступна', () => {
  const docs = requestDocs({ ...base, deep: { stage: 'building', startedAt: '2026-12-04T18:00:00.000Z' } })
  assert.equal(docs.deep.stage, 'rebuilding')
  assert.equal(docs.deep.label, 'Готов · пересобирается')
  assert.equal(docs.deep.tone, 'progress')
  assert.equal(docs.deep.downloads.length, 3)
  assert.equal(docs.bft.state, 'published', 'публикация важнее пересборки')
  const unpublished = requestDocs({ ...base, confluence: null, deep: { stage: 'building', startedAt: 'x' } })
  assert.equal(unpublished.bft.label, 'Полный БФТ готов · пересобирается')
  const first = requestDocs({ ...base, confluence: null, deepFile: false, deep: { stage: 'building', startedAt: 'x' } })
  assert.equal(first.deep.stage, 'building')
  assert.deepEqual(first.deep.downloads, [])
  assert.equal(first.bft.state, 'building')
})

test('отгружено в JIRA — «отгружен в JIRA KEY», эпик и история со ссылками', () => {
  const ship = { shippedAt: '2026-12-02T10:00:00.000Z', epicKey: 'PROJ-1', storyKey: 'PROJ-2', links: [{ key: 'PROJ-1', url: 'https://jira.example/browse/PROJ-1', label: 'Эпик' }, { key: 'PROJ-2', url: 'https://jira.example/browse/PROJ-2', label: 'История' }] }
  const docs = requestDocs({ ...base, ship, jira: { key: 'PROJ-1', url: 'https://jira.example/browse/PROJ-1' } })
  assert.equal(docs.bft.state, 'shipped')
  assert.equal(docs.bft.label, 'Полный БФТ готов · отгружен в JIRA PROJ-1')
  assert.deepEqual(docs.jira, { key: 'PROJ-1', url: 'https://jira.example/browse/PROJ-1', epic: { key: 'PROJ-1', url: 'https://jira.example/browse/PROJ-1' }, story: { key: 'PROJ-2', url: 'https://jira.example/browse/PROJ-2' }, shippedAt: '2026-12-02T10:00:00.000Z' })
  // Ссылки PO нет — эпик отгрузки и есть «JIRA» заявки.
  assert.equal(requestDocs({ ...base, ship }).jira.key, 'PROJ-1')
})

test('ранние стадии: быстрая версия, ничего; сбой пересборки', () => {
  const fast = requestDocs({ ...base, deep: null, deepFile: false, confluence: null, fast: { approvedAt: null, building: false } })
  assert.equal(fast.bft.state, 'fast')
  assert.equal(fast.bft.label, 'Быстрая версия БФТ · на согласовании')
  assert.equal(fast.deep.stage, 'none')
  const none = requestDocs({ taskId: 1, sessionId: 's', deepFile: false })
  assert.deepEqual(none.bft, { state: 'none', tone: 'idle', label: 'Документа БФТ ещё нет', hasDocument: false })
  assert.equal(none.scenario.label, 'Не составлен')
  assert.equal(none.form, null)
  const failed = requestDocs({ ...base, confluence: null, deep: { stage: 'failed', startedAt: 'x' } })
  assert.equal(failed.deep.label, 'Готов · пересборка не удалась')
  assert.equal(failed.bft.state, 'ready')
})

test('одна функция — во всех местах: sessionInfo.docs, bftList[].docs и маршрут customer-form.requestDocs; без кэша', () => {
  assert.match(index, /docs: ticket \? await requestDocsFor\(ticket\.taskId, sessionId\)/, 'sessionInfo')
  assert.match(index, /const docs = await requestDocsFor\(item\.taskId, item\.sessionId\)/, 'bftList')
  assert.match(index, /path: REQUEST_DOCS_ROUTE[\s\S]{0,400}'cache-control': 'no-store'[\s\S]{0,400}requestDocsFor\(ticket\.taskId, sessionId\)/, 'маршрут доски')
})

test('«Информация»: противоречивого «появится при «Ожидает PO»» нет; статус БФТ и строки документов — из docs; статус опрашивается', () => {
  assert.doesNotMatch(panels, /появится при «Ожидает PO»/)
  assert.match(panels, /bftDocLabel\(docs\)/)
  assert.match(panels, /const doc = docStates\(info \?\? \{\}, when\)/, 'строки документов — docStates: при docs слово и тон из них (info-status.test.mjs)')
  assert.match(panels, /setInterval\(\(\) => \{ void reload\(\) \}, STATUS_POLL_MS\)/)
  assert.match(panels, /const timer = setInterval\(tick, 3000\)/, 'sessionInfo — как прежде, раз в 3 с')
})

test('публикация в Confluence и JIRA — событие `published` в цикл (перенос в «Оценку»), перенос — из колонок до «Оценки»', () => {
  // eventId — по времени из файла заявки: тот же шлёт сверка файлов (historyEvents), событие одно.
  assert.match(index, /eventId: publishedEventId\('confluence', at\)[^\n]*kind: 'published'[^\n]*target: 'confluence'/)
  assert.match(index, /eventId: publishedEventId\('jira', at\)[^\n]*kind: 'published'[^\n]*target: 'jira'/)
  assert.match(index, /confluence: \{ publishedAt: confluence\.publishedAt, url: confluence\.url \}/, 'снимок заявки несёт публикацию')
  assert.match(index, /backlog\.moveRequest\(req\.taskId, req\.to, req\.allowedFrom \?\? AUTO_COLUMNS\)/)
})

test('ревью относится к текущей версии документа, включая ревью без правок', async () => {
  const { reviewedAt } = await import('../lib-test/bft-revise.js')
  const review = { kind: 'review', stage: 'ready', edits: 0, finishedAt: '2026-12-10' }
  assert.equal(reviewedAt([review], '2026-12-09'), review.finishedAt)
  assert.equal(requestDocs({ ...base, reviewedAt: review.finishedAt }).reviewedAt, review.finishedAt)
  assert.equal(reviewedAt([review], '2026-12-11'), undefined)
  assert.equal(reviewedAt([review, { kind: 'revise', stage: 'ready', edits: 1 }]), undefined)
  assert.equal(reviewedAt([{ ...review, stage: 'failed' }]), undefined)
})

test('карточка читает последнюю готовую целевую редакцию и сохраняет состояние согласования', async t => {
  const { latestTarget } = await import('../lib-test/target-draft.js')
  const { mkdir, mkdtemp, writeFile, utimes, rm } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const root = await mkdtemp(join(tmpdir(), 'bft-board-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  assert.equal(await latestTarget(29, root), undefined)
  const revision = n => 'target-' + String(n).padStart(32, '0')
  for (const n of [1, 2, 3, 4]) {
    const dir = join(root, 'zayavka-29', 'target-drafts', revision(n))
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'input.json'), '{}')
    if (n !== 3) {
      const path = join(dir, 'document.md')
      await writeFile(path, n === 4 ? '' : '# БФТ')
      await utimes(path, n, n)
    }
  }
  const target = await latestTarget(29, root)
  assert.equal(target.revision, revision(2))
  assert.equal(target.url, '/api/customer-form.targetBft?task=29&revision=' + revision(2))
  assert.equal(await latestTarget(30, root), undefined)
  const docs = requestDocs({ taskId: 29, sessionId: 's29', deepFile: false, target })
  assert.equal(docs.bft.state, 'target')
  assert.deepEqual(docs.target, target)
  assert.equal(docs.deep.stage, 'none')
  assert.equal(docs.bft.hasDocument, true)
  assert.equal(requestDocs({ ...base, target }).bft.state, 'published')
})
