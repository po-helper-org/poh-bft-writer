// Проверка дубля при приёме (ADR-0035): схожесть, топ-5, отмена дубля.
// Запуск: npm test (tsc в lib-test, затем node --test).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CANCELLABLE_FROM, COLUMN_CANCELLED, MIN_SCORE, STRONG_SCORE, TOP_LIMIT, mergeIntoExisting, rankSimilar, similarText, similarity } from '../lib-test/duplicates.js'

const cand = (taskId, title, text, extra = {}) => ({ sessionId: `s${taskId}`, taskId, title, text, status: 'Создан', ...extra })
const REPAIR = cand(1, 'Заявка на ремонт с планшета', 'Мастер оформляет заявку на ремонт оборудования с планшета, диспетчер видит заявку сразу. Сейчас ремонт ждут по два дня, заявки теряются в журнале.')
const PAYROLL = cand(2, 'Расчёт премий', 'Автоматический расчёт квартальных премий сотрудников по результатам оценки руководителя.')
const query = { title: 'Ремонт оборудования с планшета', summary: 'Мастера цеха должны оформлять заявки на ремонт оборудования с планшета', gap: 'Диспетчер видит заявку с задержкой, она теряется в журнале', tobe: 'Диспетчер видит заявку на ремонт сразу' }

test('схожесть: тот же предмет — высокая, другой — нулевая', () => {
  const same = similarity([query.title, query.summary], [REPAIR.title, REPAIR.text])
  assert.ok(same.score >= STRONG_SCORE, `score ${same.score}`)
  assert.ok(same.shared.length >= 3)
  assert.ok(similarity([query.title, query.summary], [PAYROLL.title, PAYROLL.text]).score < MIN_SCORE)
  assert.equal(similarity([], ['текст']).score, 0)
})

test('rankSimilar: похожий — наверху с подсветкой, посторонний — нет, свой и отменённый — пропускаются', () => {
  const found = rankSimilar(query, [
    PAYROLL, REPAIR,
    cand(3, 'Заявка на ремонт с планшета', REPAIR.text, { same: true }),
    cand(4, 'Ремонт оборудования с планшета', REPAIR.text, { status: 'Отменено' }),
  ])
  assert.deepEqual(found.map((f) => f.taskId), [1])
  assert.equal(found[0].solves, true)
  assert.ok(found[0].score <= 1)
})

test('rankSimilar: не больше пяти, по убыванию схожести', () => {
  const many = Array.from({ length: 8 }, (_, i) => cand(10 + i, `Ремонт оборудования с планшета ${i}`, i % 2 ? REPAIR.text : 'Ремонт оборудования цеха, заявка мастера'))
  const found = rankSimilar(query, many)
  assert.equal(found.length, TOP_LIMIT)
  for (let i = 1; i < found.length; i++) assert.ok(found[i - 1].score >= found[i].score)
})

test('rankSimilar: один общий термин — не дубль', () => {
  assert.deepEqual(rankSimilar({ title: 'Отчёт по премиям', summary: 'Отчёт' }, [cand(5, 'Отчёт по отпускам', 'Отчёт')]), [])
})

test('similarText: список со ссылкой Preview и подсветкой; пусто — продолжаем', () => {
  const found = rankSimilar(query, [REPAIR])
  const text = similarText(found, { preview: (s) => `https://portal/p?session=${s}` })
  assert.match(text, /⭐ #1 «Заявка на ремонт с планшета» \(Создан\) — схожесть \d+%/)
  assert.match(text, /https:\/\/portal\/p\?session=s1/)
  assert.match(text, /merge_into_existing/)
  assert.match(similarText([], { preview: () => '' }), /Похожих запросов на портале нет/)
})

function deps(over = {}) {
  const log = { moves: [], comments: [], marks: [] }
  return {
    log,
    deps: {
      move: async (taskId, to, from) => { log.moves.push([taskId, to, from]); return { moved: true, column: to } },
      comment: async (taskId, html) => { log.comments.push([taskId, html]) },
      mark: async (taskId, mark) => { log.marks.push([taskId, mark]) },
      ...over,
    },
  }
}
const original = { taskId: 1, sessionId: 's1', title: 'Заявка <на> ремонт' }

test('mergeIntoExisting: дубль отменён, ссылка на оригинал, пожелания — в оригинал', async () => {
  const { deps: d, log } = deps()
  const res = await mergeIntoExisting(d, { dup: { taskId: 9, sessionId: 's9' }, original, originalUrl: 'https://portal/p?session=s1', wishes: 'Нужен ещё Android', who: 'Иванов' })
  assert.equal(res.cancelled, true)
  assert.deepEqual(log.moves, [[9, COLUMN_CANCELLED, CANCELLABLE_FROM]])
  assert.equal(log.marks[0][0], 9)
  assert.equal(log.marks[0][1].of, 1)
  assert.equal(log.marks[0][1].wishes, 'Нужен ещё Android')
  const toOriginal = log.comments.find(([id]) => id === 1)[1]
  assert.match(toOriginal, /Пожелания к БФТ из дубля #9/)
  assert.match(toOriginal, /Нужен ещё Android/)
  const toDup = log.comments.find(([id]) => id === 9)[1]
  assert.match(toDup, /Дубль запроса #1/)
  assert.match(toDup, /https:\/\/portal\/p\?session=s1/)
  assert.doesNotMatch(toDup, /<на>/, 'название экранируется')
})

test('mergeIntoExisting: заявки ещё нет — отменять нечего, пожелания доходят', async () => {
  const { deps: d, log } = deps()
  const res = await mergeIntoExisting(d, { dup: null, original, originalUrl: '', wishes: 'Ещё Android', who: '' })
  assert.equal(res.cancelled, false)
  assert.deepEqual(log.moves, [])
  assert.equal(log.comments.length, 1)
})

test('mergeIntoExisting: PO уже перенёс карточку — не трогаем; сбой трекера не роняет остальное', async () => {
  const po = deps({ move: async () => ({ moved: false, column: 'Оценка' }) })
  const res = await mergeIntoExisting(po.deps, { dup: { taskId: 9, sessionId: 's9' }, original, originalUrl: '', wishes: '', who: '' })
  assert.equal(res.cancelled, false)
  assert.match(res.note, /Оценка/)
  const broken = deps({ move: async () => { throw new Error('трекер 500') } })
  const res2 = await mergeIntoExisting(broken.deps, { dup: { taskId: 9, sessionId: 's9' }, original, originalUrl: '', wishes: 'x', who: '' })
  assert.equal(res2.cancelled, false)
  assert.match(res2.note, /трекер 500/)
  assert.equal(broken.log.marks.length, 1, 'маркер записан до переноса')
})
