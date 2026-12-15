// Роли заявки (ADR-0032): отметки-комментарии, разбор, назначение через узел.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BftBoards, BadRequest, ROLE_MARKS_TTL_MS } from '../lib/boards.js'
import { currentRoles, roleComment, roleMarkLabel, roleOfComment, rolesOfComments, ROLES } from '../lib/model.js'

const anna = { id: 2, username: 'anna', name: 'Анна Петрова' }
const ivan = { id: 3, username: 'ivan', name: 'Иван Сидоров' }

test('три роли: PO, техлид исполнения, аналитик БФТ', () => {
  assert.deepEqual(ROLES.map((r) => r.key), ['po', 'techlead', 'analyst'])
})

test('отметка роли читается обратно, в т.ч. снятие и HTML-экранирование', () => {
  assert.deepEqual(roleOfComment(roleComment('po', anna)), { role: 'po', person: { name: 'Анна Петрова', username: 'anna' } })
  assert.deepEqual(roleOfComment(roleComment('techlead', null)), { role: 'techlead', person: null })
  assert.deepEqual(roleOfComment(roleComment('analyst', { name: 'R&D <лид>', username: 'rd' })), { role: 'analyst', person: { name: 'R&D <лид>', username: 'rd' } })
  assert.equal(roleOfComment('<p>🔀 Статус: «Создан» → «Оценка»</p>'), undefined)
  assert.equal(roleOfComment('<p>обычный комментарий про PO</p>'), undefined)
})

test('текущая роль — последняя отметка по времени; человек — по логину из людей проекта', () => {
  const comments = [
    { comment: roleComment('po', ivan), created: '2026-12-02T10:00:00Z' },
    { comment: roleComment('techlead', anna), created: '2026-12-01T10:00:00Z' },
    { comment: roleComment('po', anna), created: '2026-12-03T10:00:00Z' },
    { comment: '<p>просто текст</p>', created: '2026-12-03T11:00:00Z' },
    { comment: roleComment('techlead', null), created: '2026-12-03T12:00:00Z' },
  ]
  const renamed = { ...anna, name: 'Анна Петрова-Смирнова' }
  const { roles, log } = rolesOfComments(comments, [renamed, ivan])
  assert.deepEqual(roles, { po: renamed, techlead: null })
  assert.deepEqual(log.map(roleMarkLabel), ['Техлид: Анна Петрова-Смирнова', 'PO: Иван Сидоров', 'PO: Анна Петрова-Смирнова', 'Техлид: снят'])
  // Ушёл из проекта — имя из отметки, id 0.
  assert.deepEqual(rolesOfComments([{ comment: roleComment('po', anna), created: '2026-12-01T00:00:00Z' }]).roles.po, { id: 0, username: 'anna', name: 'Анна Петрова' })
  assert.deepEqual(currentRoles([]), { po: null, techlead: null })
})

/** Поддельный трекер: проект «БФТ», два вида с колонками, задача #5 с лейблом «запрос». */
function fakeTracker() {
  const comments = { 5: [{ comment: roleComment('po', ivan), created: '2026-12-01T00:00:00Z' }] }
  const task = { id: 5, project_id: 1, title: 'Запрос', created: '2026-12-01T00:00:00Z', updated: '2026-12-01T00:00:00Z', done: false, assignees: [ivan], labels: [{ id: 101, title: 'запрос' }], attachments: [{ id: 9, file: { name: 'M1-zametki.md', size: 10 } }], related_tasks: {} }
  const calls = []
  const buckets = (statuses) => statuses.map((title, i) => ({ id: 1000 + i, title, position: i }))
  return {
    cfg: { url: 'http://tracker', publicUrl: '', user: 'u', password: '' },
    calls,
    task,
    comments,
    async get(path) {
      calls.push(['GET', path])
      if (path === '/projects') return [{ id: 1, title: 'БФТ 2026 Q4', owner: anna, views: [{ id: 10, title: 'Запросы', view_kind: 'kanban' }, { id: 11, title: 'БФТ-требования', view_kind: 'kanban' }] }]
      if (path.startsWith('/labels')) return [{ id: 101, title: 'запрос' }, { id: 102, title: 'бфт' }]
      if (path === '/projects/1/views/10/buckets') return buckets(['Создан', 'Ожидает PO', 'Проработка БФТ', 'Оценка', 'В работу: влёт этого квартала', 'В работу: в следующий квартал', 'Отменено'])
      if (path === '/projects/1/views/11/buckets') return buckets(['Backlog', 'Взято в аналитику', 'Первичный БФТ', 'Ожидает согласования', 'Утвержден заказчиком', 'Отменен'])
      if (path === '/projects/1/projectusers') return [ivan]
      if (path === '/tasks/5') return structuredClone(task)
      if (path.startsWith('/tasks/5/comments?')) {
        const page = Number(new URL(path, 'http://tracker').searchParams.get('page'))
        return structuredClone(comments[5].map((c, id) => ({ ...c, id })).slice(50 * (page - 1), 50 * page))
      }
      // Загрузка доски: вид отдаёт колонки с задачами; #5 — в «Создан» доски запросов.
      const view = /^\/projects\/1\/views\/(10|11)\/tasks\?/.exec(path)
      if (view) return view[1] === '10' ? buckets(['Создан']).map((b) => ({ ...b, tasks: [structuredClone(task)], count: 1 })) : buckets(['Backlog']).map((b) => ({ ...b, tasks: [], count: 0 }))
      throw new Error(`не ждали GET ${path}`)
    },
    async put(path, body) {
      calls.push(['PUT', path, body])
      if (path === '/tasks/5/comments') { comments[5].push({ comment: body.comment, created: new Date().toISOString() }); return {} }
      if (path === '/tasks/5/assignees') { task.assignees = [...task.assignees, [anna, ivan].find((p) => p.id === body.user_id)]; return {} }
      throw new Error(`не ждали PUT ${path}`)
    },
    async delete(path) {
      calls.push(['DELETE', path])
      const m = /^\/tasks\/5\/assignees\/(\d+)$/.exec(path)
      if (m) { task.assignees = task.assignees.filter((p) => p.id !== Number(m[1])); return {} }
      throw new Error(`не ждали DELETE ${path}`)
    },
    async post(path) { throw new Error(`не ждали POST ${path}`) },
    async download(path) { calls.push(['DOWNLOAD', path]); return new Response('файл', { headers: { 'content-type': 'text/markdown' } }) },
  }
}

const writes = (t) => t.calls.filter((c) => c[0] !== 'GET' && c[0] !== 'DOWNLOAD')

test('PO и техлид — только отметка в комментарии; повтор того же человека ничего не пишет', async () => {
  const t = fakeTracker()
  const boards = new BftBoards(t)
  const res = await boards.setRole({ kind: 'requests', taskId: 5, role: 'techlead', personId: 2 })
  assert.deepEqual(res, { role: 'techlead', person: anna })
  assert.deepEqual(writes(t), [['PUT', '/tasks/5/comments', { comment: roleComment('techlead', anna) }]])
  assert.deepEqual(t.task.assignees, [ivan]) // исполнитель задачи не тронут

  // PO уже Иван (из прежней отметки) — повтор без записи.
  await boards.setRole({ kind: 'requests', taskId: 5, role: 'po', personId: 3 })
  assert.equal(writes(t).length, 1)

  // Снять техлида — отметка «снят».
  await boards.setRole({ kind: 'requests', taskId: 5, role: 'techlead', personId: null })
  assert.equal(writes(t).at(-1)[2].comment, roleComment('techlead', null))
})

test('аналитик БФТ — исполнитель задачи в трекере плюс отметка; снять нельзя', async () => {
  const t = fakeTracker()
  const boards = new BftBoards(t)
  await boards.setRole({ kind: 'requests', taskId: 5, role: 'analyst', personId: 2 })
  assert.deepEqual(t.task.assignees, [anna])
  assert.deepEqual(writes(t).map((c) => `${c[0]} ${c[1]}`), ['PUT /tasks/5/assignees', 'DELETE /tasks/5/assignees/3', 'PUT /tasks/5/comments'])
  await assert.rejects(boards.setRole({ kind: 'requests', taskId: 5, role: 'analyst', personId: null }), BadRequest)
})

test('роль: чужая доска и незнакомый человек — отказ без записи', async () => {
  const t = fakeTracker()
  const boards = new BftBoards(t)
  await assert.rejects(boards.setRole({ kind: 'bft', taskId: 5, role: 'po', personId: 2 }), /не с доски/)
  await assert.rejects(boards.setRole({ kind: 'requests', taskId: 5, role: 'po', personId: 77 }), /нет среди участников/)
  assert.equal(writes(t).length, 0)
})

test('вложение задачи скачивается только с досок и только существующее', async () => {
  const t = fakeTracker()
  const boards = new BftBoards(t)
  const file = await boards.attachment(5, 9)
  assert.equal(file.name, 'M1-zametki.md')
  assert.equal(await file.body.text(), 'файл')
  await assert.rejects(boards.attachment(5, 10), BadRequest)
  t.task.labels = []
  await assert.rejects(boards.attachment(5, 9), /не с досок/)
})

const cardOf = async (boards) => (await boards.overview()).requests.columns.flatMap((c) => c.cards).find((c) => c.id === 5)

test('смена роли комментарием прямо в трекере видна на доске без рестарта: по task.updated и по TTL', async (t) => {
  const tr = fakeTracker()
  const boards = new BftBoards(tr)
  assert.deepEqual((await cardOf(boards)).roles.po, ivan)

  // Кто-то сменил PO комментарием в трекере, задача получила новый updated — видно сразу.
  tr.comments[5].push({ comment: roleComment('po', anna), created: '2026-12-02T00:00:00Z' })
  tr.task.updated = '2026-12-02T00:00:00Z'
  assert.deepEqual((await cardOf(boards)).roles.po, anna)

  // updated не изменился (Vikunja не трогает его на комментарий) — не позже TTL.
  tr.comments[5].push({ comment: roleComment('po', ivan), created: '2026-12-03T00:00:00Z' })
  assert.deepEqual((await cardOf(boards)).roles.po, anna, 'в пределах TTL — из кэша')
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + ROLE_MARKS_TTL_MS + 1 })
  assert.deepEqual((await cardOf(boards)).roles.po, ivan, 'после TTL — перечитано')
  t.mock.timers.reset()
})

test('назначение до первой загрузки доски: люди отметок — с настоящим id, не 0', async () => {
  const tr = fakeTracker()
  const boards = new BftBoards(tr)
  // Ни одного overview: раньше отметки сопоставлялись с пустым списком людей → id 0.
  await boards.setRole({ kind: 'requests', taskId: 5, role: 'techlead', personId: 2 })
  const card = await cardOf(boards)
  assert.deepEqual(card.roles, { po: ivan, techlead: anna })
  assert.ok(card.roleLog.every((m) => m.person === null || m.person.id > 0), JSON.stringify(card.roleLog))
})

test('ручной этап хранится в трекере, переживает перезапуск и не меняет колонку цикла заявки', async () => {
  const tracker = fakeTracker()
  const boards = new BftBoards(tracker)
  for (let i = 0; i < 50; i++) tracker.comments[5].push({ comment: 'Обсуждение заявки', created: '2026-12-01' })
  await boards.setFunnelStage(5, 'DEEP_DONE')
  const card = await cardOf(new BftBoards(tracker))
  assert.equal(card.funnelMark.stage, 'DEEP_DONE')
  assert.equal(card.status, 'Создан')
  await boards.setFunnelStage(5, 'PUBLISHED')
  assert.equal((await cardOf(new BftBoards(tracker))).funnelMark.stage, 'PUBLISHED')
  await assert.rejects(boards.setFunnelStage(5, 'UNKNOWN'), BadRequest)
  assert.equal(writes(tracker).length, 2)
})

test('отмена сохраняет причину одной отметкой, а пустой комментарий остаётся необязательным', async () => {
  const tracker = fakeTracker()
  const boards = new BftBoards(tracker)
  const reason = 'Дубль <заявки> & уточнение'
  for (const input of ['  ' + reason + '  ', '', undefined]) {
    await boards.setFunnelStage(5, 'CANCELED', input)
    const mark = (await cardOf(new BftBoards(tracker))).funnelMark
    assert.equal(mark.stage, 'CANCELED')
    assert.equal(mark.reason, input?.trim() || undefined)
    assert.equal((await new BftBoards(tracker).requirementCards()).requests[0].funnelMark.reason, mark.reason)
  }
  assert.ok(writes(tracker)[0][2].comment.includes('&lt;заявки&gt; &amp;'))
  await assert.rejects(boards.setFunnelStage(5, 'CANCELED', {}), BadRequest)
  assert.equal(writes(tracker).length, 3)
})

test('очередь использует вложенные комментарии и дочитывает неполную историю', async () => {
  const tracker = fakeTracker()
  const boards = new BftBoards(tracker)
  await boards.setFunnelStage(5, 'CANCELED', 'Неактуально')
  tracker.task.comment_count = tracker.comments[5].length
  tracker.task.comments = tracker.comments[5]
  const read = async () => (await boards.requirementCards()).requests[0].funnelMark
  assert.equal((await read()).reason, 'Неактуально')
  const commentReads = () => tracker.calls.filter(([method, path]) => method === 'GET' && path.startsWith('/tasks/5/comments'))
  assert.equal(commentReads().length, 0)
  tracker.task.comments = tracker.comments[5].slice(0, 1)
  assert.equal((await read()).stage, 'CANCELED')
  assert.equal(commentReads().length, 1)
})

test('удаление проверяет проект и тип карточки и затрагивает только выбранный номер', async () => {
  const tracker = fakeTracker()
  const boards = new BftBoards(tracker)
  tracker.delete = async path => { tracker.calls.push(['DELETE', path]); return {} }
  await assert.rejects(boards.deleteCard('bft', 5), BadRequest)
  tracker.task.project_id = 2
  await assert.rejects(boards.deleteCard('requests', 5), BadRequest)
  assert.equal(writes(tracker).length, 0)
  tracker.task.project_id = 1
  await boards.deleteCard('requests', 5)
  assert.deepEqual(writes(tracker), [['DELETE', '/tasks/5']])
})
