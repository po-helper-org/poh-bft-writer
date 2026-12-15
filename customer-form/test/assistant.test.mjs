import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'bft-assistant-test-'))
process.env.DSH_HOME = root
process.env.ADMIN_PASSWORD = 'assistant-fixture'
const { assistantRoute } = await import('../lib-test/assistant.js')
const { mergePortalRequests } = await import('../lib-test/assistant-data.js')
const { fastSlug } = await import('../lib-test/bft-fast.js')
test.after(() => rm(root, { recursive: true, force: true }))
const auth = 'portal_admin=' + createHmac('sha256', process.env.ADMIN_PASSWORD).update('portal-admin-v1').digest('hex')
const url = 'https://portal.local/bft/api/customer-form.assistant'
function setup(commands = []) {
  const calls = [], prompts = [], cards = [{ taskId: 2, sessionId: 'abc', title: 'Выгрузка', status: 'Создан', chatUrl: 'https://portal.local/bft/?session=abc' }]
  const tracker = { id: 2, title: 'Выгрузка', stageTaskId: 2, kind: 'requests', stage: 'BACKLOG', status: 'Создан',
    choices: ['BACKLOG','REQUEST_DONE','CANCELED'], statuses: ['Создан','Оценка'], links: [] }
  const route = assistantRoute({
    portal: async () => cards, who: () => 'PO', model: () => ({ complete: async prompt => {
      prompts.push(JSON.parse(prompt.user)); return JSON.stringify(commands.shift())
    } }),
    board: () => ({ cards: async () => [tracker], setStage: async (...a) => calls.push(a), moveStatus: async (...a) => calls.push(a) }),
    funnel: { deps: { funnel: { read: () => ({ items: [] }) }, fetch: async () => new Response('id,title\n1,выгрузка') },
      status: () => ({ running: false }), run: async by => calls.push(['classify', by]) },
    merge: async (...a) => calls.push(a), external: async q => ({ title: q, url: 'https://jira.local/browse/TEST-1' }),
  })
  async function post(body, cookie = auth) {
    return route.fetch(new Request(url, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  }
  return { route, post, calls, prompts, tracker, cards }
}

test('доступ ко странице, данным и изменениям только после входа администратора', async () => {
  const { route, post, calls, prompts } = setup()
  const entry = await route.fetch(new Request(url))
  assert.equal(entry.status, 302)
  assert.equal(entry.headers.get('location'), '../?workspace=bft')
  assert.equal((await route.fetch(new Request(url + '?progress=1'))).status, 403)
  assert.equal((await post({ action: { tool: 'classify' } }, '')).status, 403)
  assert.deepEqual([calls, prompts], [[], []])
})

test('вопрос и продолжение диалога читают действующие данные без записи в приём заявок', async () => {
  const { post, calls, prompts } = setup([{ tool: 'search', query: '#2' }, { tool: 'card', id: 2 }, { tool: 'answer', text: 'Создан' }])
  const history = [{ role: 'user', text: 'Интересует заявка №2' }]
  assert.equal((await (await post({ history, message: 'Какой у неё статус?' })).json()).text, 'Создан')
  assert.deepEqual(prompts.at(-1).history, history)
  const card = JSON.parse(prompts.at(-1).results[1].data)
  assert.equal(card.tracker.stage, 'BACKLOG')
  assert.match(card.request.chatUrl, /session=abc/)
  assert.deepEqual(calls, [])
})

test('предложение и подтверждение статуса, устаревший переход отклоняется', async () => {
  const { post, tracker, calls } = setup([{ tool: 'set_stage', id: 2, stage: 'REQUEST_DONE' }, { tool: 'set_status', id: 2, status: 'Оценка' }])
  const { action } = await (await post({ message: 'Смени этап' })).json()
  assert.deepEqual(calls, [])
  assert.equal((await post({ action })).status, 200)
  assert.deepEqual(calls, [[2, 'REQUEST_DONE', undefined]])
  const next = await (await post({ message: 'Перенеси в оценку' })).json()
  tracker.status = 'Проработка БФТ'
  assert.equal((await post({ action: next.action })).status, 400)
  tracker.status = 'Создан'
  assert.equal((await post({ action: next.action })).status, 200)
  assert.deepEqual(calls[1], ['requests', 2, 'Оценка'])
})

test('классификация запускает штатный разбор, прогресс доступен отдельно', async () => {
  const { post, route, calls } = setup([{ tool: 'classify' }])
  const reply = await (await post({ message: 'Классифицируй входящие' })).json()
  assert.equal(reply.classification, true)
  assert.equal(reply.action, undefined)
  assert.deepEqual(calls, [['classify', 'PO']])
  assert.equal((await (await route.fetch(new Request(url+'?progress=1', { headers: { cookie: auth } }))).json()).running, false)
})

test('чтение корпоративных источников и листа Google по ссылке', async () => {
  const { post, prompts, calls } = setup([{ tool: 'external', query: 'выгрузка' }, { tool: 'sheet', url: 'https://docs.google.com/spreadsheets/d/abc123456789/edit#gid=18' }, { tool: 'answer', text: 'Нашёл' }])
  assert.equal((await post({ message: 'Сопоставь таблицу с Jira и Confluence' })).status, 200)
  assert.match(prompts[2].results[0].data, /TEST-1/)
  assert.match(prompts[2].results[1].data, /выгрузка/)
  assert.deepEqual(calls, [])
})

test('объединение сохраняет оригинал и завершает недостающие шаги при повторе', async () => {
  let fail = true
  const notes = new Set()
  const backlog = { moveRequest: async () => ({ column: 'Отменено' }), commentOnce: async (c, html) => {
    if (c.taskId === 7 && fail) { fail = false; throw Error('ошибка трекера') }
    notes.add(html)
  } }
  const dup = { sessionId: 'dup', taskId: 7, status: 'Создан' }, keep = { sessionId: 'keep', taskId: 2, status: 'Оценка' }
  await assert.rejects(mergePortalRequests(backlog, dup, dup))
  await assert.rejects(mergePortalRequests(backlog, dup, keep), /ошибка трекера/)
  dup.status = 'Отменено'
  await mergePortalRequests(backlog, dup, keep)
  assert.equal(notes.size, 2)
  assert.equal(JSON.parse(await readFile(join(root, 'bft-fast', fastSlug(7), 'duplicate-of.json'))).of, 2)
  await assert.rejects(mergePortalRequests(backlog, dup, { ...keep, taskId: 9 }), /другой оригинал/)
})

test('помощник показывает причину отмены перед подтверждением и сохраняет её', async () => {
  const { post, calls } = setup([{ tool: 'set_stage', id: 2, stage: 'CANCELED', reason: 'Дубль #1' }])
  const { text, action } = await (await post({ message: 'Отмени #2, дубль #1' })).json()
  assert.match(text, /Дубль #1/)
  assert.deepEqual(calls, [])
  assert.equal((await post({ action })).status, 200)
  assert.deepEqual(calls, [[2, 'CANCELED', 'Дубль #1']])
})
