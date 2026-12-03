// Детальная страница: какой документ БФТ показать слева и какие вложения перечислить.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attachmentPath, attachmentsOf, documentOf, sessionInfoOf } from '../lib/model.js'

const P = 'https://portal.example/api/customer-form.bftFast?session=s1'
const dl = (doc) => ['docx', 'pdf', 'md'].map((format) => ({ format, url: `https://portal.example/api/customer-form.bftDownload?session=s1&doc=${doc}&format=${format}` }))

test('полный БФТ собран — показываем его с выгрузкой .docx/.pdf/.md', () => {
  const doc = documentOf({ artifacts: [
    { kind: 'deep', label: 'Полный БФТ', url: P, note: 'готов', downloads: dl('deep') },
    { kind: 'fast', label: 'Первичные требования', url: `${P}&view=fast`, note: 'согласованы', downloads: dl('fast') },
  ] })
  assert.equal(doc.kind, 'deep')
  assert.equal(doc.url, P)
  assert.deepEqual(doc.downloads.map((d) => d.format), ['docx', 'pdf', 'md'])
  assert.equal(doc.pendingDeep, undefined)
})

test('полный собирается — быстрая версия и пометка', () => {
  const doc = documentOf({ artifacts: [
    { kind: 'deep', label: 'Полный БФТ', url: P, note: 'собирается' },
    { kind: 'fast', label: 'Первичные требования', url: `${P}&view=fast`, downloads: dl('fast') },
  ] })
  assert.equal(doc.kind, 'fast')
  assert.equal(doc.url, `${P}&view=fast`)
  assert.equal(doc.pendingDeep, 'Полный БФТ собирается')
})

test('только быстрая версия; документа нет — undefined', () => {
  assert.equal(documentOf({ artifacts: [{ kind: 'fast', label: 'Первичные требования', url: P }] }).kind, 'fast')
  assert.equal(documentOf({ artifacts: [{ kind: 'demo', label: 'Сценарий', url: 'x' }] }), undefined)
  assert.equal(documentOf(undefined), undefined)
})

test('sessionInfo: без полей Confluence/JIRA (старый портал) и с мусором — не падает', () => {
  assert.deepEqual(sessionInfoOf({ files: [{ id: 'M1', name: 'a.pdf', status: 'ready', label: 'PDF' }] }), { files: [{ id: 'M1', name: 'a.pdf', status: 'ready', label: 'PDF' }], confluence: null, jira: null })
  assert.deepEqual(sessionInfoOf(null), { files: [], confluence: null, jira: null })
  assert.equal(sessionInfoOf({ jira: { url: 'javascript:alert(1)', key: 'A-1' } }).jira, null)
})

test('вложения: Confluence, JIRA, прочие артефакты портала, файлы задачи, материалы диалога', () => {
  const card = { id: 15, attachments: [{ id: 7, name: 'context-15.md', size: 2048 }, { id: 8, name: 'M1-zapis.md' }] }
  const portal = { artifacts: [
    { kind: 'deep', label: 'Полный БФТ', url: P, downloads: dl('deep') },
    { kind: 'demo', label: 'Сценарий приёмки (HowToDemo)', url: 'https://portal.example/demo', note: 'согласован' },
    { kind: 'ticket', label: 'Заявка #15 в трекере', url: 'https://tracker.example/tasks/15' },
    { kind: 'form', label: 'Форма', url: 'https://portal.example/form' },
  ] }
  const info = sessionInfoOf({
    files: [{ id: 'M1', name: 'zapis.m4a', status: 'ready', label: 'расшифровка' }, { id: 'M2', name: 'plan.xlsx', status: 'pending', label: '' }],
    confluence: { url: 'https://wiki.example/pages/1', title: '[БФТ] 15', publishedAt: '2026-12-01T10:00:00Z' },
    jira: { url: 'https://jira.example/browse/EP-1', key: 'EP-1' },
  })
  const rows = attachmentsOf(card, portal, info, 'https://portal.example/?session=s1')
  assert.deepEqual(rows.map((r) => r.key), ['confluence', 'jira', 'portal:demo', 'tracker:7', 'tracker:8', 'material:M1', 'material:M2'])
  assert.equal(rows.find((r) => r.key === 'tracker:7').href, attachmentPath(15, 7))
  assert.equal(rows.find((r) => r.key === 'tracker:7').download, true)
  // Разобранный материал лежит в задаче файлом «M1-…» — скачивается; нет файла — ссылка в чат.
  assert.equal(rows.find((r) => r.key === 'material:M1').href, attachmentPath(15, 8))
  assert.equal(rows.find((r) => r.key === 'material:M2').href, 'https://portal.example/?session=s1')
  assert.ok(rows.every((r) => r.href), 'у каждого вложения есть ссылка или скачивание')
})
