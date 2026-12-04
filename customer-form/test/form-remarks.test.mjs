// Ответы формы → точечные правки ИИ-агента (ADR-0027, дополнение): без полной пересборки,
// в той же очереди «одно замечание — одна правка», после правок — точка полного ревью.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { submitAnswers } from '../lib-test/forms.js'
import { agentLabel, agentSummary, formRevisions, markerFor, pendingAnswers } from '../lib-test/form-remarks.js'
import { planQueue, reviewAfterForm, reviewDue } from '../lib-test/bft-revise.js'
import { inboxView } from '../lib-test/form-inbox.js'
import { historyEvents } from '../lib-test/lifecycle-history.js'

const Q = (qid, text, addressee, refs) => ({ qid, text, addressee, side: 'customer', priority: 'main', refs })
const questions = [
  Q('a', 'Какой лимит промокодов в месяц?', 'заказчика', [{ section: 'Функциональные требования', id: 'ФТ-3' }]),
  Q('b', 'Есть ли событие покупки?', 'Ивана Примерова', [{ section: 'Зависимости', id: 'Зависимости' }]),
  Q('c', 'Нужен ли отчёт?', 'Ивана Примерова', []),
]
const form = () => ({
  id: '11111111-2222-4333-8444-555555555555', slug: 'zayavka-7', sessionId: 's7', title: 'Промокоды', createdAt: '2026-12-04T09:00:00Z',
  versions: [{ v: 1, at: '2026-12-04T09:00:00Z', deepAt: 'd1', editsRev: 0, questions }], answers: {}, history: [], edits: { rev: 0, added: [], removed: [], edited: {} },
})
const DOC = [
  '# Промокоды', '', '## Функциональные требования', '',
  '| ID | Требование |', '|---|---|',
  '| ФТ-3 | Лимит выдачи промокодов `[УТОЧНИТЬ у заказчика: Какой лимит промокодов в месяц?]` |', '',
  '## Зависимости', '', '- Событие покупки [УТОЧНИТЬ у Ивана Примерова: Есть ли событие покупки?]', '',
].join('\n')
const SUBMIT = new Date('2026-12-04T15:00:23.960Z')
const ready = { stage: 'ready', startedAt: '2026-12-04T10:00:00.000Z', md: DOC }

const submitted = () => {
  const f = form()
  submitAnswers(f, [{ qid: 'a', text: '3 в месяц на клиента' }, { qid: 'b', text: 'Да, order_paid' }, { qid: 'c', status: 'unknown' }], 'Мария Тестова', SUBMIT)
  return f
}

test('форма → N замечаний в очередь агента: по одному на ответ, «не знаю» не ставится', () => {
  const f = submitted()
  const pending = pendingAnswers(f, ready, [])
  assert.deepEqual(pending.map((a) => a.qid), ['a', 'b'])
  const tasks = formRevisions(f, pending, DOC)
  assert.equal(tasks.length, 2)
  assert.ok(tasks.every((t) => t.kind === 'revise' && t.stage === 'queued' && t.remarks.length === 1), 'одно замечание — одна правка')
  const [a, b] = tasks
  assert.equal(a.author, 'Форма · Мария Тестова')
  assert.equal(a.remarks[0].section, 'Функциональные требования · ФТ-3')
  assert.equal(a.remarks[0].quote, '[УТОЧНИТЬ у заказчика: Какой лимит промокодов в месяц?]', 'цитата — сама пометка в документе')
  assert.match(a.remarks[0].text, /Какой лимит промокодов в месяц\?/)
  assert.match(a.remarks[0].text, /3 в месяц на клиента/)
  assert.deepEqual(a.origin, { kind: 'form', formId: f.id, qid: 'a', at: SUBMIT.toISOString(), question: 'Какой лимит промокодов в месяц?', addressee: 'заказчика', author: 'Мария Тестова' })
  assert.equal(b.remarks[0].section, 'Зависимости')
  // Очередь принимает их как обычные замечания.
  const plan = planQueue([], tasks)
  assert.equal(plan.add.length, 2)
})

test('поставленный ответ второй раз не ставится (и неудачный — тоже: повтор вручную)', () => {
  const f = submitted()
  const tasks = formRevisions(f, pendingAnswers(f, ready, []), DOC)
  assert.equal(pendingAnswers(f, ready, tasks).length, 0)
  const failed = tasks.map((t) => ({ ...t, stage: 'failed', error: 'нет' }))
  assert.equal(pendingAnswers(f, ready, failed).length, 0)
  // Новый ответ на тот же вопрос — новая отправка — новое замечание.
  submitAnswers(f, [{ qid: 'a', text: '5 в месяц' }], 'Мария Тестова', new Date('2026-12-04T16:00:00Z'))
  assert.deepEqual(pendingAnswers(f, ready, failed).map((a) => a.text), ['5 в месяц'])
})

test('документ собирается или упал — ждём; готовая сборка, начатая после ответов, их уже учла', () => {
  const f = submitted()
  assert.equal(pendingAnswers(f, { ...ready, stage: 'building' }, []).length, 0)
  assert.equal(pendingAnswers(f, { ...ready, stage: 'failed' }, []).length, 0)
  assert.equal(pendingAnswers(f, { ...ready, startedAt: '2026-12-04T15:02:24.055Z' }, []).length, 0)
})

test('ответы до перехода на агента не ставятся задним числом', () => {
  const f = form()
  submitAnswers(f, [{ qid: 'a', text: 'старый ответ' }], 'А', new Date('2026-11-24T17:33:10Z'))
  assert.equal(pendingAnswers(f, { ...ready, startedAt: '2026-11-01T00:00:00Z' }, []).length, 0)
})

test('пометка документа для вопроса: тот же адресат и близкий текст', () => {
  assert.equal(markerFor(DOC, questions[1]), '[УТОЧНИТЬ у Ивана Примерова: Есть ли событие покупки?]')
  assert.equal(markerFor(DOC, questions[2]), undefined)
})

test('после внесённых ответов — точка полного ревью с подсказкой про форму; ревью сбрасывает', () => {
  const f = submitted()
  const tasks = formRevisions(f, pendingAnswers(f, ready, []), DOC)
  const done = tasks.map((t) => ({ ...t, stage: 'ready', edits: 1, finishedAt: '2026-12-04T15:05:00Z', results: [{ n: 1, status: 'applied', note: 'ок' }] }))
  assert.equal(reviewDue(tasks), false, 'пока не внесено — точки нет')
  assert.equal(reviewDue(done), true)
  assert.equal(reviewAfterForm(done), true)
  const reviewed = [...done, { id: 'r', kind: 'review', at: '2026-12-04T15:10:00Z', remarks: [], stage: 'ready', edits: 0 }]
  assert.equal(reviewDue(reviewed), false, 'ревью не запускается само, но после него точка гаснет')
  assert.equal(reviewAfterForm(reviewed), false)
})

test('«Входящие»: итог агента по отправке — внесено, открытый вопрос, не вышло; ничего не теряется', () => {
  const f = submitted()
  const at = SUBMIT.toISOString()
  const [a, b] = formRevisions(f, pendingAnswers(f, ready, []), DOC)
  const list = [
    { ...a, stage: 'ready', edits: 1, results: [{ n: 1, status: 'applied', note: 'внесено в ФТ-3' }] },
    { ...b, stage: 'ready', edits: 0, results: [{ n: 1, status: 'question', note: 'ответ не закрывает вопрос' }] },
  ]
  assert.deepEqual(agentSummary(list, f.id, at), { queued: 0, applied: 1, open: 1, failed: 0 })
  assert.equal(agentLabel(agentSummary(list, f.id, at)), 'ИИ-агент правит точечно: внесено 1, открытых вопросов 1')
  const cycle = [{ id: `form:answers:${f.id}:${at}`, kind: 'formSubmitted', at, formId: f.id, addressees: ['заказчика'], saved: 3, unknown: 1,
    rebuild: { state: 'skipped', at, reason: 'ответы вносит ИИ-агент точечными правками' } }]
  const view = inboxView(f, cycle, list)
  assert.equal(view.items[0].agent.label, 'ИИ-агент правит точечно: внесено 1, открытых вопросов 1')
  assert.equal(view.items[0].rebuild.label, 'Без пересборки — ответы вносит ИИ-агент точечными правками')
  assert.equal(view.items[0].items.length, 3, 'тексты всех ответов, включая «не знаю», — во «Входящих»')
})

test('событие формы в хронике: applyBy=agent вместо паузы пересборки', () => {
  const at = '2026-12-04T15:00:23.960Z'
  const base = { taskId: 7, title: 'Промокоды', created: '2026-11-19T09:00:00Z', now: '2026-12-04T15:01:00Z',
    form: { id: 'f1', createdAt: '2026-12-04T09:00:00Z', publishedAt: '2026-12-04T09:05:00Z', total: 3,
      answers: [{ at, status: 'answer', author: 'Мария Тестова', addressee: 'заказчика' }] } }
  const agent = historyEvents({ ...base, formApplyBy: 'agent' }).find((x) => x.kind === 'formAnswered')
  assert.equal(agent.data.applyBy, 'agent')
  assert.equal(agent.data.rebuildAfterMs, undefined, 'пересборка не просится')
  assert.equal(agent.eventId, `form:answers:f1:${at}`, 'eventId прежний — повтор сверки не задваивает')
  const old = historyEvents({ ...base, rebuildAfterMs: 120_000 }).find((x) => x.kind === 'formAnswered')
  assert.equal(old.data.rebuildAfterMs, 120_000, 'FORM_ANSWERS=rebuild — прежний путь')
  assert.equal(old.data.applyBy, undefined)
})
