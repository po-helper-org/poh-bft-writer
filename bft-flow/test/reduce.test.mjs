// Стадии цикла БФТ из событий (ADR-0022): чистая reduce без Temporal.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initialState, reduce, statusOf } from '../lib/reduce.js'

const input = { taskId: 7, slug: 'zayavka-7', sessionId: 's-7', title: 'Поток заказов', createdAt: '2026-11-19T10:00:00Z' }
let n = 0
const ev = (kind, extra = {}) => ({ eventId: `e${++n}`, at: `2026-11-19T10:${String(n).padStart(2, '0')}:00Z`, actor: { kind: 'system' }, kind, ...extra })
const run = (...events) => events.reduce(reduce, initialState(input))

test('сквозной путь: диалог → сценарий → бриф → полный БФТ → согласование', () => {
  const s = run(ev('registered'), ev('scenarioProposed'), ev('scenarioApproved'), ev('briefBuilt', { data: { artifact: { path: 'zayavka-7-fast.md' } } }),
    ev('briefApproved'), ev('deepStarted'), ev('deepReady', { data: { artifact: { path: 'zayavka-7.md', sha256: 'abc' } } }))
  assert.equal(s.stage, 'agreement')
  assert.deepEqual(s.waitingFor, ['po'])
  assert.equal(s.round, 1)
  assert.equal(s.artifacts.brief.path, 'zayavka-7-fast.md')
  assert.equal(s.artifacts.deep.sha256, 'abc')
  assert.deepEqual(s.timeline.map((t) => t.stage), ['intake', 'scenario', 'brief', 'brief_review', 'deep', 'deep', 'agreement'])
  assert.equal(s.timeline[2].summary, 'Заказчик согласовал сценарий приёмки')
})

test('раунд: форма → ответы → пересборка → раунд 2', () => {
  let s = run(ev('briefApproved'), ev('deepReady'))
  s = reduce(s, ev('formPublished', { data: { addressees: ['заказчика', 'команды Платёжки'] } }))
  assert.deepEqual(s.waitingFor, ['customer', 'team:команды Платёжки'])
  s = reduce(s, ev('formAnswered', { data: { questions: { total: 12, answered: 3 } } }))
  assert.deepEqual(s.questions, { total: 12, answered: 3 })
  s = reduce(s, ev('deepStarted'))
  assert.equal(s.stage, 'rebuilding')
  s = reduce(s, ev('deepReady'))
  assert.equal(s.round, 2)
})

test('повтор события и события после отмены — без изменений', () => {
  const e = ev('registered')
  const s = reduce(reduce(initialState(input), e), e)
  assert.equal(s.events, 1)
  const cancelled = reduce(s, ev('cancelled'))
  assert.equal(cancelled.stage, 'cancelled')
  assert.equal(reduce(cancelled, ev('deepReady')), cancelled)
})

test('сборка не удалась → ждём PO; хроника ограничена', () => {
  assert.equal(run(ev('briefApproved'), ev('deepFailed', { data: { error: 'модель недоступна' } })).stage, 'deep_failed')
  let s = initialState(input)
  for (let i = 0; i < 250; i++) s = reduce(s, ev('note'))
  assert.equal(s.timeline.length, 200)
  assert.equal(statusOf(s).events, 250)
})

test('форма опубликована до пересборки — после готовности ждём её адресатов; отзыв — снова PO', () => {
  let s = run(ev('briefApproved'), ev('deepStarted'), ev('formPublished', { data: { addressees: ['заказчика'] } }))
  assert.equal(s.stage, 'deep')
  s = reduce(s, ev('deepReady'))
  assert.deepEqual(s.waitingFor, ['customer'])
  s = reduce(s, ev('formRevoked'))
  assert.deepEqual(s.waitingFor, ['po'])
  assert.equal(s.formOpen, undefined)
})

test('шаг 2: ответ формы ставит пересборку через паузу, новый ответ сдвигает, сборка снимает', () => {
  const at = (m) => `2026-11-20T10:${String(m).padStart(2, '0')}:00.000Z`
  const e = (id, kind, m, data) => ({ eventId: id, at: at(m), actor: { kind: 'customer' }, kind, ...(data ? { data } : {}) })
  let s = run(ev('briefApproved'), ev('deepReady'))
  s = reduce(s, e('a1', 'formAnswered', 1, { rebuildAfterMs: 120_000 }))
  assert.deepEqual(s.rebuild, { lastSubmitAt: at(1), dueAt: at(3) })
  s = reduce(s, e('a2', 'formAnswered', 2, { rebuildAfterMs: 120_000 }))
  assert.deepEqual(s.rebuild, { lastSubmitAt: at(2), dueAt: at(4) })
  // Старый ответ (догрузка истории не по порядку) не откатывает ожидание.
  assert.deepEqual(reduce(s, e('a0', 'formAnswered', 0, { rebuildAfterMs: 120_000 })).rebuild, s.rebuild)
  // Ответы без паузы (старый портал) пересборку не ставят.
  assert.equal(reduce(run(ev('deepReady')), e('x', 'formAnswered', 5)).rebuild, undefined)
  // Сборка до последнего ответа не снимает, после — снимает.
  assert.ok(reduce(s, e('d1', 'deepStarted', 1)).rebuild)
  assert.equal(reduce(s, e('d2', 'deepStarted', 3)).rebuild, undefined)
  // Запрос пересборки по последнему ответу снимает; начал портал сборку — стадия «пересборка».
  const asked = reduce(s, e('r1', 'rebuildRequested', 5, { lastSubmitAt: at(2), started: true }))
  assert.equal(asked.rebuild, undefined)
  assert.equal(asked.stage, 'rebuilding')
  const skipped = reduce(s, e('r2', 'rebuildRequested', 5, { lastSubmitAt: at(2), started: false }))
  assert.equal(skipped.rebuild, undefined)
  assert.equal(skipped.stage, 'agreement')
  assert.equal(statusOf(s).rebuild.dueAt, at(4))
})

test('шаг 4: колонка трекера — в состоянии; решения PO меняют стадию; устаревший снимок отброшен', () => {
  const at = (m) => `2026-11-21T10:${String(m).padStart(2, '0')}:00.000Z`
  const seen = (id, to, m, actor = 'po') => ({ eventId: id, at: at(m), actor: { kind: actor }, kind: 'trackerObserved', data: { to } })
  let s = run(ev('briefApproved'), ev('deepReady'))
  assert.equal(s.column, undefined)
  s = reduce(s, seen('t1', 'Создан', 1))
  assert.equal(s.column, 'Создан')
  assert.equal(s.stage, 'agreement')
  s = reduce(s, seen('t2', 'Проработка БФТ', 3, 'system'))
  // Снимок портала, сделанный до переноса циклом, — не откатывает колонку.
  assert.equal(reduce(s, seen('t3', 'Создан', 2)).column, 'Проработка БФТ')
  const needsPo = reduce(s, seen('t4', 'Ожидает PO', 4))
  assert.equal(needsPo.stage, 'agreement')
  assert.deepEqual(needsPo.waitingFor, ['po'])
  assert.equal(reduce(s, seen('t5', 'Оценка', 4)).stage, 'validated')
  assert.equal(reduce(s, seen('t6', 'В работу: влёт этого квартала', 4)).stage, 'handed_off')
  assert.equal(reduce(s, seen('t7', 'Отменено', 4)).stage, 'cancelled')
  assert.equal(statusOf(s).column, 'Проработка БФТ')
})

// Входящие события: отправка формы → «Форма заполнена» со статусом пересборки (use case «Ответы формы → входящее событие»).
const answered = (at, submission, extra = {}) => ({ eventId: `form:answers:f1:${at}`, at, actor: { kind: 'customer' }, kind: 'formAnswered',
  data: { questions: { total: 10, answered: 2 }, rebuildAfterMs: 120_000, submission: { formId: 'f1', addressees: ['заказчика'], saved: 2, unknown: 0, ...submission } }, ...extra })
const at = (min) => `2026-11-20T10:${String(min).padStart(2, '0')}:00.000Z`
const agreed = () => run(ev('briefApproved'), ev('deepReady'))

test('отправка формы — входящее событие: кто, кому, сколько, ждёт паузу', () => {
  const s = reduce(agreed(), answered(at(1), { author: 'Мария Тестова', addressees: ['заказчика', 'Ивана Примерова'], saved: 3, unknown: 1 }))
  assert.equal(s.inbox.length, 1)
  const [e] = s.inbox
  assert.equal(e.kind, 'formSubmitted')
  assert.equal(e.author, 'Мария Тестова')
  assert.deepEqual(e.addressees, ['заказчика', 'Ивана Примерова'])
  assert.equal(e.saved, 3)
  assert.equal(e.unknown, 1)
  assert.deepEqual(e.rebuild, { state: 'waiting', dueAt: at(3) })
  assert.deepEqual(s.rebuild, { lastSubmitAt: at(1), dueAt: at(3) })
})

test('без подписи — author не выдумывается', () => {
  const s = reduce(agreed(), answered(at(1), {}))
  assert.equal(s.inbox[0].author, undefined)
})

test('вторая отправка сдвигает срок у обеих; пересборка → собирается → готово', () => {
  let s = reduce(agreed(), answered(at(1), { author: 'А' }))
  s = reduce(s, answered(at(2), { author: 'Б' }))
  assert.deepEqual(s.inbox.map((e) => e.rebuild), [{ state: 'waiting', dueAt: at(4) }, { state: 'waiting', dueAt: at(4) }])
  s = reduce(s, { eventId: 'rb', at: at(4), actor: { kind: 'system' }, kind: 'rebuildRequested', data: { lastSubmitAt: at(2), started: true } })
  assert.deepEqual(s.inbox.map((e) => e.rebuild.state), ['building', 'building'])
  s = reduce(s, { eventId: 'ds', at: at(5), actor: { kind: 'system' }, kind: 'deepStarted' })
  s = reduce(s, { eventId: 'dr', at: at(9), actor: { kind: 'system' }, kind: 'deepReady' })
  assert.deepEqual(s.inbox.map((e) => e.rebuild), [{ state: 'ready', at: at(9) }, { state: 'ready', at: at(9) }])
  assert.equal(s.round, 2)
})

test('портал не стал собирать — «не понадобилась» с причиной; ошибка — «ошибка»', () => {
  let s = reduce(agreed(), answered(at(1), {}))
  s = reduce(s, { eventId: 'rb', at: at(3), actor: { kind: 'system' }, kind: 'rebuildRequested', data: { lastSubmitAt: at(1), started: false, reason: 'ответы уже учтены сборкой' } })
  assert.deepEqual(s.inbox[0].rebuild, { state: 'skipped', at: at(3), reason: 'ответы уже учтены сборкой' })
  let f = reduce(agreed(), answered(at(1), {}))
  f = reduce(f, { eventId: 'rb', at: at(3), actor: { kind: 'system' }, kind: 'rebuildRequested', data: { lastSubmitAt: at(1), started: false, error: 'портал недоступен' } })
  assert.deepEqual(f.inbox[0].rebuild, { state: 'failed', at: at(3), reason: 'портал недоступен' })
})

test('ручная сборка после ответа тоже снимает ожидание; упавшая — ошибка', () => {
  let s = reduce(agreed(), answered(at(1), {}))
  s = reduce(s, { eventId: 'ds', at: at(2), actor: { kind: 'system' }, kind: 'deepStarted' })
  assert.equal(s.inbox[0].rebuild.state, 'building')
  s = reduce(s, { eventId: 'df', at: at(4), actor: { kind: 'system' }, kind: 'deepFailed', data: { error: 'модель не ответила' } })
  assert.deepEqual(s.inbox[0].rebuild, { state: 'failed', at: at(4), reason: 'модель не ответила' })
})

test('форма переиздана под новым ключом — та же отправка второй раз не заводится; старые события без submission — без входящих', () => {
  let s = reduce(agreed(), answered(at(1), {}))
  s = reduce(s, { ...answered(at(1), { formId: 'f2' }), eventId: `form:answers:f2:${at(1)}` })
  assert.equal(s.inbox.length, 1)
  const old = reduce(agreed(), { eventId: 'old', at: at(1), actor: { kind: 'customer' }, kind: 'formAnswered', data: { questions: { total: 3, answered: 1 } } })
  assert.equal(old.inbox, undefined)
})

test('ответы пришли во время сборки: её готовность отправку не закрывает — «собирается» до следующей', () => {
  let s = reduce(agreed(), answered(at(5), {}))
  s = reduce(s, { eventId: 'rb', at: at(7), actor: { kind: 'system' }, kind: 'rebuildRequested', data: { lastSubmitAt: at(5), started: true, queued: true } })
  assert.deepEqual(s.inbox[0].rebuild, { state: 'building', at: at(7), reason: 'после текущей сборки' })
  s = reduce(s, { eventId: 'ds1', at: at(1), actor: { kind: 'system' }, kind: 'deepStarted' })
  s = reduce(s, { eventId: 'dr1', at: at(8), actor: { kind: 'system' }, kind: 'deepReady', data: { artifact: { path: 'deep.md', rev: at(1) } } })
  assert.equal(s.inbox[0].rebuild.state, 'building')
  s = reduce(s, { eventId: 'ds2', at: at(8), actor: { kind: 'system' }, kind: 'deepStarted' })
  s = reduce(s, { eventId: 'df2', at: at(12), actor: { kind: 'system' }, kind: 'deepFailed', data: { startedAt: at(8), error: 'модель не ответила' } })
  assert.deepEqual(s.inbox[0].rebuild, { state: 'failed', at: at(12), reason: 'модель не ответила' })
})

test('DeepBuild не стал собирать — отправка «не понадобилась» с причиной', () => {
  let s = reduce(agreed(), answered(at(1), {}))
  s = reduce(s, { eventId: 'rb', at: at(3), actor: { kind: 'system' }, kind: 'rebuildRequested', data: { lastSubmitAt: at(1), started: true } })
  s = reduce(s, { eventId: 'sk', at: at(4), actor: { kind: 'system' }, kind: 'note', data: { skipped: true, startedAt: at(3), reason: 'ответы уже учтены сборкой' } })
  assert.deepEqual(s.inbox[0].rebuild, { state: 'skipped', at: at(4), reason: 'ответы уже учтены сборкой' })
})

test('отправка, уже учтённая готовой сборкой (дошла до цикла позже), — сразу «готово», без таймера', () => {
  const ev2 = { ...answered(at(1), { coveredBy: at(3) }) }
  delete ev2.data.rebuildAfterMs
  const s = reduce(agreed(), ev2)
  assert.deepEqual(s.inbox[0].rebuild, { state: 'ready', at: at(3), reason: 'учтено сборкой, начатой после ответов' })
  assert.equal(s.rebuild, undefined)
})

test('шаг 4 (исправление шага 3): просьба о пересборке не ставит стадию, отправки формы — «собирается»', () => {
  const at = (m) => `2026-11-22T10:${String(m).padStart(2, '0')}:00.000Z`
  let s = run(ev('briefApproved'), ev('deepReady'))
  s = reduce(s, { eventId: 'a', at: at(1), actor: { kind: 'customer' }, kind: 'formAnswered', data: { rebuildAfterMs: 60_000, submission: { formId: 'f', addressees: [], saved: 1, unknown: 0 } } })
  s = reduce(s, { eventId: 'rb', at: at(2), actor: { kind: 'system' }, kind: 'rebuildRequested', data: { lastSubmitAt: at(1), started: false, requested: true } })
  assert.equal(s.stage, 'agreement')
  assert.equal(s.rebuild, undefined)
  assert.equal(s.inbox[0].rebuild.state, 'building')
  s = reduce(s, { eventId: 'sk', at: at(3), actor: { kind: 'system' }, kind: 'note', data: { skipped: true, startedAt: at(2), reason: 'ответы уже учтены сборкой' } })
  assert.equal(s.inbox[0].rebuild.state, 'skipped')
  assert.equal(s.stage, 'agreement')
})

// «В работу» до готового полного БФТ: цикл не закрывается, пока БФТ не готов (заявка перенесена раньше, чем собран документ).
test('«В работу» до полного БФТ: цикл открыт, передача запомнена; готовый БФТ закрывает', () => {
  const at = (m) => `2026-11-22T10:${String(m).padStart(2, '0')}:00.000Z`
  const seen = (id, to, m) => ({ eventId: id, at: at(m), actor: { kind: 'po' }, kind: 'trackerObserved', data: { to } })
  let s = run(ev('briefBuilt'))
  s = reduce(s, seen('w1', 'В работу: влёт этого квартала', 1))
  assert.equal(s.stage, 'brief_review', 'стадия прежняя')
  assert.deepEqual(s.handoff, { at: at(1), column: 'В работу: влёт этого квартала' })
  assert.deepEqual(statusOf(s).handoff, s.handoff)
  s = reduce(s, ev('briefApproved'))
  assert.equal(s.stage, 'deep', 'после переноса цикл ведёт сборку')
  s = reduce(s, ev('deepStarted'))
  s = reduce(s, ev('deepReady', { data: { artifact: { path: 'zayavka-7.md' } } }))
  assert.equal(s.stage, 'handed_off')
  assert.deepEqual(s.waitingFor, [])
  assert.equal(s.handoff, undefined)
  assert.equal(s.artifacts.deep.path, 'zayavka-7.md')
  assert.equal(s.timeline.at(-1).stage, 'handed_off')
})

test('«В работу» во время пересборки — ждёт её; сбой сборки без готового БФТ цикл не закрывает', () => {
  let s = run(ev('briefApproved'), ev('deepReady'), ev('deepStarted'))
  assert.equal(s.stage, 'rebuilding')
  s = reduce(s, ev('handedOff'))
  assert.equal(s.stage, 'rebuilding')
  assert.ok(s.handoff)
  assert.equal(reduce(s, ev('deepReady')).stage, 'handed_off')
  assert.equal(reduce(s, ev('deepFailed')).stage, 'handed_off', 'версия БФТ уже есть — сбой пересборки не держит цикл')

  let first = run(ev('briefApproved'), ev('handedOff'))
  first = reduce(first, ev('deepFailed'))
  assert.equal(first.stage, 'deep_failed', 'полного БФТ нет — цикл ждёт «Собрать заново»')
  assert.ok(first.handoff)
  assert.equal(reduce(reduce(first, ev('deepStarted')), ev('deepReady')).stage, 'handed_off')
})

test('передачу отменяет возврат карточки; отмена заявки закрывает как обычно', () => {
  const at = (m) => `2026-11-23T10:${String(m).padStart(2, '0')}:00.000Z`
  const seen = (id, to, m) => ({ eventId: id, at: at(m), actor: { kind: 'po' }, kind: 'trackerObserved', data: { to } })
  let s = reduce(run(ev('briefApproved')), seen('x1', 'В работу: Q1', 1))
  assert.ok(s.handoff)
  const back = reduce(s, seen('x2', 'Проработка БФТ', 2))
  assert.equal(back.handoff, undefined)
  assert.equal(reduce(back, ev('deepReady')).stage, 'agreement')
  assert.equal(reduce(s, ev('cancelled')).stage, 'cancelled')
})

test('истории до правила «В работу ждёт БФТ» читаются по-старому (handoffWaitsDeep: false) — повтор не расходится', () => {
  const old = { handoffWaitsDeep: false }
  const s = reduce(run(ev('briefBuilt')), ev('handedOff'), old)
  assert.equal(s.stage, 'handed_off')
  assert.equal(s.handoff, undefined)
  const seen = { eventId: 'o1', at: '2026-11-24T10:00:00.000Z', actor: { kind: 'po' }, kind: 'trackerObserved', data: { to: 'В работу: Q1' } }
  assert.equal(reduce(run(ev('briefApproved')), seen, old).stage, 'handed_off')
  assert.equal(reduce(run(ev('briefApproved')), seen).stage, 'deep', 'без опций — новое правило')
})

// Публикация в Confluence / JIRA = проработка БФТ завершена → «Оценка» (правило владельца).
const seenCol = (to, at = '2026-11-20T09:00:00.000Z') => ({ eventId: `col:${to}:${at}`, at, actor: { kind: 'po' }, kind: 'trackerObserved', data: { to } })
const published = (target, at = '2026-12-01T12:00:00.000Z') => ({ eventId: `published:${target}:${at}`, at, actor: { kind: 'system' }, kind: 'published', data: { target, url: 'https://wiki.example/page' } })

test('публикация из «Проработки БФТ» → стадия «Оценка», ждём PO, отметка переноса; хроника — «→ статус «Оценка»»', () => {
  for (const target of ['confluence', 'jira']) {
    const s = reduce(reduce(run(ev('briefApproved'), ev('deepReady')), seenCol('Проработка БФТ')), published(target))
    assert.equal(s.stage, 'validated')
    assert.deepEqual(s.waitingFor, ['po'])
    assert.deepEqual(s.estimate, { at: '2026-12-01T12:00:00.000Z', target })
    assert.equal(s.timeline.at(-1).summary, `${target === 'jira' ? 'Отгружено в JIRA' : 'Опубликовано в Confluence'} → статус «Оценка»`)
    assert.equal(statusOf(s).estimate.target, target)
  }
})

test('публикация из «Создан» и «Ожидает PO» — тоже в «Оценку»; колонка неизвестна — по стадии', () => {
  for (const col of ['Создан', 'Ожидает PO']) assert.ok(reduce(reduce(run(ev('briefApproved'), ev('deepReady')), seenCol(col)), published('confluence')).estimate)
  const unknown = reduce(run(ev('briefApproved'), ev('deepReady')), published('confluence'))
  assert.equal(unknown.stage, 'validated')
  assert.ok(unknown.estimate)
})

test('публикация, когда заявка уже дальше: «Оценка» — без изменений; «В работу…» — цикл не трогает', () => {
  const estimate = reduce(reduce(run(ev('briefApproved'), ev('deepReady')), seenCol('Оценка')), published('confluence'))
  assert.equal(estimate.stage, 'validated')
  assert.equal(estimate.estimate, undefined)
  assert.equal(estimate.timeline.at(-1).summary, 'Опубликовано в Confluence')
  // «В работу» до готового БФТ: цикл открыт (ждёт сборку) — публикация стадию и колонку не меняет.
  const work = reduce(run(ev('briefApproved'), ev('deepStarted')), seenCol('В работу: влёт этого квартала'))
  assert.equal(work.stage, 'deep')
  const after = reduce(work, published('jira'))
  assert.equal(after.stage, 'deep')
  assert.equal(after.estimate, undefined)
  assert.ok(after.handoff, 'передача «В работу» по-прежнему ждёт сборку')
})

test('перенос сделан (колонка «Оценка» в трекере) — отметка снята; снимок старой колонки её не снимает', () => {
  let s = reduce(reduce(run(ev('briefApproved'), ev('deepReady')), seenCol('Проработка БФТ')), published('confluence'))
  s = reduce(s, seenCol('Проработка БФТ', '2026-12-01T12:00:01.000Z'))
  assert.ok(s.estimate, 'портал ещё видит старую колонку — перенос в пути')
  s = reduce(s, seenCol('Оценка', '2026-12-01T12:00:02.000Z'))
  assert.equal(s.estimate, undefined)
  assert.equal(s.stage, 'validated')
})

test('истории, где `published` применил воркер без правила (publishToEstimate: false), — только хроника', () => {
  const s = reduce(reduce(run(ev('briefApproved'), ev('deepReady')), seenCol('Проработка БФТ')), published('confluence'), { handoffWaitsDeep: true, publishToEstimate: false })
  assert.equal(s.stage, 'agreement')
  assert.equal(s.estimate, undefined)
  assert.equal(s.timeline.at(-1).summary, 'Опубликовано в Confluence')
})

test('старые записи о публикации (note confluence:published) стадию не меняют — старую публикацию цикл узнаёт событием published из файлов заявки', () => {
  const note = { eventId: 'confluence:published:1', at: '2026-12-01T12:00:00.000Z', actor: { kind: 'system' }, kind: 'note', summary: 'БФТ опубликован в Confluence: https://wiki.example/page', data: { url: 'https://wiki.example/page', run: 1 } }
  const s = reduce(reduce(run(ev('briefApproved'), ev('deepReady')), seenCol('Проработка БФТ')), note)
  assert.equal(s.stage, 'agreement')
  assert.equal(s.estimate, undefined)
})

test('ответы формы — ИИ-агенту (applyBy: agent): событие в хронике и во «Входящих», пересборки нет', () => {
  const event = answered(at(1), { author: 'Мария Тестова' })
  delete event.data.rebuildAfterMs
  event.data.applyBy = 'agent'
  const s = reduce(agreed(), event)
  assert.equal(s.rebuild, undefined, 'таймер пересборки не заводится')
  assert.equal(s.stage, 'agreement', 'стадия прежняя — документ не блокируется')
  assert.equal(s.inbox.length, 1)
  assert.equal(s.inbox[0].rebuild.state, 'skipped')
  assert.match(s.inbox[0].rebuild.reason, /ИИ-агент/)
  assert.equal(s.timeline.at(-1).kind, 'formAnswered')
})

test('старое событие без applyBy и без паузы — прежняя причина (повтор истории не меняется)', () => {
  const event = answered(at(1), {})
  delete event.data.rebuildAfterMs
  const s = reduce(agreed(), event)
  assert.equal(s.inbox[0].rebuild.reason, 'пересборку по ответам цикл не ведёт')
})

// Автопроверка: цикл помнит публикацию и сверяет её с колонкой, пока не увидит «Оценку» или дальше.
test('автопроверка: перенос не удался — карточку снова видно до «Оценки» → цикл переносит ещё раз', () => {
  let s = reduce(reduce(run(ev('briefApproved'), ev('deepReady')), seenCol('Проработка БФТ')), published('confluence'))
  assert.deepEqual(s.published, { target: 'confluence', at: '2026-12-01T12:00:00.000Z', url: 'https://wiki.example/page' })
  s = { ...s, estimate: undefined } // так цикл снимает отметку, когда перенос не удался
  s = reduce(s, seenCol('Ожидает PO', '2026-12-01T13:00:00.000Z'))
  assert.deepEqual(s.estimate, { at: '2026-12-01T13:00:00.000Z', target: 'confluence' })
  assert.equal(statusOf(s).published.settled, undefined)
})

test('автопроверка: публикация сверена («Оценка») — PO вернул в «Проработку» — цикл не спорит до новой публикации', () => {
  let s = reduce(reduce(run(ev('briefApproved'), ev('deepReady')), seenCol('Проработка БФТ')), published('confluence'))
  s = reduce(s, seenCol('Оценка', '2026-12-01T12:00:02.000Z'))
  assert.equal(s.published.settled, true)
  s = reduce(s, seenCol('Проработка БФТ', '2026-12-02T09:00:00.000Z'))
  assert.equal(s.estimate, undefined, 'возврат назад — решение PO')
  s = reduce(s, published('confluence', '2026-12-03T09:00:00.000Z'))
  assert.ok(s.estimate, 'новая публикация — снова в «Оценку»')
  assert.equal(s.published.settled, undefined)
})

test('автопроверка: публикация, когда заявка уже в «Оценке» или дальше, сразу сверена', () => {
  const s = reduce(reduce(reduce(run(ev('briefApproved'), ev('deepReady')), seenCol('Оценка')), published('jira')), seenCol('Проработка БФТ', '2026-12-02T09:00:00.000Z'))
  assert.equal(s.published.settled, true)
  assert.equal(s.estimate, undefined)
})

test('автопроверка: ранняя публикация, дошедшая позже, факт не перезаписывает; без правила факта нет', () => {
  let s = reduce(reduce(run(ev('briefApproved'), ev('deepReady')), seenCol('Оценка')), published('confluence', '2026-12-03T09:00:00.000Z'))
  s = reduce(s, published('jira', '2026-12-01T09:00:00.000Z'))
  assert.equal(s.published.target, 'confluence')
  const old = reduce(reduce(run(ev('briefApproved'), ev('deepReady')), seenCol('Проработка БФТ')), published('confluence'), { handoffWaitsDeep: true, publishToEstimate: false })
  assert.equal(old.published, undefined)
  assert.equal(reduce(old, seenCol('Создан', '2026-12-02T09:00:00.000Z')).estimate, undefined, 'старые истории автопроверка не трогает')
})
