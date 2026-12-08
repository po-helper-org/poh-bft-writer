// Архивный чат по ссылке ?session=: вместо чата — «Разархивировать» и своя правая панель.
// Ядро dsh архивные сессии не открывает (ui-workspace сбрасывает выбор), поэтому решение — до openSession.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ARCHIVED_TEXT, linkedSessionOf, planLinkedChat } from '../lib-test/archived.js'

const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const index = src('src/client/index.ts')
const screen = src('src/client/archived.tsx')

const ID = 'session-3877f9bc-bd63-46be-826e-45f000a6e2a4'

test('id сессии из ссылки: корректный берём, мусор и пустое — нет', () => {
  assert.equal(linkedSessionOf(`?session=${ID}`), ID)
  assert.equal(linkedSessionOf(`?x=1&session=${ID}`), ID)
  assert.equal(linkedSessionOf(''), undefined)
  assert.equal(linkedSessionOf('?session='), undefined)
  assert.equal(linkedSessionOf('?session=a'), undefined, 'слишком короткий')
  assert.equal(linkedSessionOf('?session=../../etc'), undefined)
  assert.equal(linkedSessionOf('?session=<script>'), undefined)
})

test('решение по ссылке: ждём список ядра, архив — экран, иначе чат', () => {
  assert.equal(planLinkedChat({ phase: 'pending', archivedSessionIds: [ID] }, ID), 'wait', 'пока список не пришёл, архивность неизвестна')
  assert.equal(planLinkedChat({ phase: 'ready', archivedSessionIds: [ID, 'session-other-1'] }, ID), 'archived')
  assert.equal(planLinkedChat({ phase: 'ready', archivedSessionIds: ['session-other-1'] }, ID), 'open')
  assert.equal(planLinkedChat({ phase: 'ready', archivedSessionIds: [] }, ID), 'open')
})

test('клиент: архивный чат не открывается через openSession, а показывает экран; возврат из архива открывает чат', () => {
  assert.match(index, /planLinkedChat\(workspaces\.list\.getSnapshot\(\), linked\)/)
  const archived = index.slice(index.indexOf("if (plan === 'archived')"), index.indexOf('await openLinked()\n        return'))
  assert.match(archived, /showArchivedChat\(/)
  assert.match(archived, /uiWorkspace\.unarchiveSession\(linked\)/)
  assert.match(archived, /await openLinked\(\)/, 'после возврата из архива чат открывается')
  assert.match(archived, /workspaces\.list\.subscribe/, 'возврат из архива в другой вкладке тоже открывает чат')
  assert.doesNotMatch(archived.slice(0, archived.indexOf('const finish')), /openSession/, 'архивную сессию до разархивации не открываем')
  assert.match(index, /slots\.register\(\{ name: 'shell\.overlay', id: 'customer-form-archived' \}, ArchivedChat/)
})

test('экран: кнопка «Разархивировать» и кнопка правой панели с «Информацией» заявки', () => {
  assert.equal(ARCHIVED_TEXT.restore, 'Разархивировать')
  assert.match(screen, /data-archived-restore/)
  assert.match(screen, /data-archived-sidebar-open/)
  assert.match(screen, /<InfoView\b/, 'те же документы БФТ, что во вкладке обычного чата')
  for (const page of ['customer-form.demo', 'customer-form.bftFast']) assert.ok(screen.includes(page), `документ ${page} открывается в панели`)
  assert.match(screen, /#confluence/)
  assert.match(screen, /role="alert"/, 'отказ разархивации виден')
})
