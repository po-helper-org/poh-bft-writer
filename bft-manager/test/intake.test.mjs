// «Классификация → В мою команду»: заявка встаёт на старт воронки «Проработка БФТ» (колонка Backlog), заметка PO — в историю.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BftBoards, BadRequest } from '../lib/boards.js'
import { SETTINGS_HREF } from '../lib/model.js'

const ivan = { id: 3, username: 'ivan', name: 'Иван Сидоров' }
const REQUESTS = ['Создан', 'Ожидает PO', 'Проработка БФТ', 'Оценка', 'В работу: влёт этого квартала', 'В работу: в следующий квартал', 'Отменено']
const BFT = ['Backlog', 'Взято в аналитику', 'Первичный БФТ', 'Ожидает согласования', 'Утвержден заказчиком', 'Отменен']
const buckets = (statuses) => statuses.map((title, i) => ({ id: 1000 + i, title, position: i }))

function fakeTracker({ assignees = [ivan], related = {} } = {}) {
  const calls = []
  const request = { id: 5, title: 'Экспорт отчёта', created: '2026-12-01T00:00:00Z', updated: '2026-12-01T00:00:00Z', done: false, assignees, labels: [{ id: 101, title: 'запрос' }], attachments: [], related_tasks: related }
  return {
    calls,
    cfg: { url: 'http://tracker', publicUrl: 'https://tracker', user: 'u', password: '' },
    async get(path) {
      if (path === '/projects') return [{ id: 1, title: 'БФТ 2026 Q4', owner: ivan, views: [{ id: 10, title: 'Запросы', view_kind: 'kanban' }, { id: 11, title: 'БФТ-требования', view_kind: 'kanban' }] }]
      if (path.startsWith('/labels')) return [{ id: 101, title: 'запрос' }, { id: 102, title: 'бфт' }]
      if (path === '/projects/1/views/10/buckets') return buckets(REQUESTS)
      if (path === '/projects/1/views/11/buckets') return buckets(BFT)
      if (path === '/tasks/5') return structuredClone(request)
      if (path === '/tasks/6') return { id: 6, title: 'Проработка БФТ: Экспорт отчёта', labels: [{ id: 102, title: 'бфт' }] }
      throw new Error(`не ждали GET ${path}`)
    },
    async put(path, body) {
      calls.push(['PUT', path, body])
      if (path === '/projects/1/tasks') return { id: 6, title: body.title }
      return {}
    },
    async post(path, body) { calls.push(['POST', path, body]); return {} },
    async delete() { throw new Error('не ждали DELETE') },
    async download() { throw new Error('не ждали DOWNLOAD') },
  }
}

test('«В мою команду»: проработка БФТ в Backlog, запрос — в «Проработка БФТ», заметка — комментарием в обе задачи', async () => {
  const t = fakeTracker()
  const res = await new BftBoards(t).intake({ taskId: 5, note: 'берём в Q1 <команда А>' })
  assert.deepEqual(res, { bft: { id: 6, title: 'Проработка БФТ: Экспорт отчёта', created: true }, status: 'Проработка БФТ' })
  const [created] = t.calls.filter((c) => c[1] === '/projects/1/tasks')
  assert.equal(created[2].title, 'Проработка БФТ: Экспорт отчёта')
  assert.deepEqual(t.calls.find((c) => c[1] === '/tasks/6/labels')[2], { label_id: 102 })
  assert.deepEqual(t.calls.find((c) => c[1] === '/tasks/5/relations')[2], { other_task_id: 6, relation_kind: 'subtask' })
  // Запрос перенесён в колонку «Проработка БФТ» (id 1002) доски запросов, смена статуса записана комментарием.
  assert.deepEqual(t.calls.find((c) => c[0] === 'POST'), ['POST', '/projects/1/views/10/buckets/1002/tasks', { task_id: 5 }])
  const onRequest = t.calls.find((c) => c[1] === '/tasks/5/comments')[2].comment
  assert.match(onRequest, /«Создан» → «Проработка БФТ»/)
  assert.match(onRequest, /берём в Q1 &lt;команда А&gt;/, 'заметка экранирована')
  assert.match(t.calls.find((c) => c[1] === '/tasks/6/comments')[2].comment, /Классификации.*#5.*берём в Q1/s)
})

test('заявка без ответственного: проработка заводится без исполнителя — аналитика назначают на карточке', async () => {
  const t = fakeTracker({ assignees: null })
  await new BftBoards(t).intake({ taskId: 5 })
  assert.equal(t.calls.some((c) => c[1] === '/tasks/6/assignees'), false)
  assert.equal(t.calls.some((c) => c[1].endsWith('/comments') && c[1].startsWith('/tasks/6')), true, 'но связь с заявкой в проработке отмечена')
})

test('повтор: уже прикреплённая проработка не дублируется', async () => {
  const t = fakeTracker({ related: { subtask: [{ id: 6, title: 'Проработка БФТ: Экспорт отчёта', labels: [{ id: 102, title: 'бфт' }] }] } })
  const res = await new BftBoards(t).intake({ taskId: 5 })
  assert.equal(res.bft.created, false)
  assert.equal(t.calls.some((c) => c[1] === '/projects/1/tasks'), false)
})

test('не заявка с доски запросов — отказ без записи', async () => {
  const t = fakeTracker()
  const boards = new BftBoards({ ...t, get: async (p) => (p === '/tasks/5' ? { id: 5, title: 'x', labels: [] } : t.get(p)) })
  await assert.rejects(boards.intake({ taskId: 5 }), BadRequest)
  assert.equal(t.calls.length, 0)
})

test('«Настройки → Источники инициатив» — ссылка на раздел настроек портала', () => {
  assert.equal(SETTINGS_HREF, '/?settings=initiatives')
})
