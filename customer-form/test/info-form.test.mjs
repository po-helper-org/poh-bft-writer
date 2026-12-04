// «Информация» → «Форма запросов»: поле `form` в sessionInfo и отрисовка карточки.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { submitAnswers } from '../lib-test/forms.js'
import { formInfo } from '../lib-test/info-form.js'

const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8')
const panels = readFileSync(new URL('../src/client/panels.tsx', import.meta.url), 'utf8')
const formPage = readFileSync(new URL('../src/form-page.ts', import.meta.url), 'utf8')

const Q = (qid, text, addressee, side = 'team', priority = 'main') => ({ qid, text, addressee, side, priority, refs: [] })
const questions = [
  Q('a', 'Какой лимит промокодов?', 'заказчика', 'customer'),
  Q('b', 'Есть ли событие покупки?', 'команды Платежи'),
  Q('c', 'Нужен ли отчёт?', 'команды Платежи', 'team', 'more'),
]
const form = (extra = {}) => ({
  id: '11111111-2222-4333-8444-555555555555', slug: 'zayavka-7', sessionId: 's7', title: 'Промокоды', createdAt: '2026-11-20T09:00:00Z',
  versions: [{ v: 1, at: '2026-11-20T09:00:00Z', deepAt: 'd1', editsRev: 0, questions }], answers: {}, history: [], edits: { rev: 0, added: [], removed: [], edited: {} },
  ...extra,
})
const LINK = 'https://portal.example.org/form?id=11111111-2222-4333-8444-555555555555'
const T1 = new Date('2026-11-20T10:00:00Z')

// ---- данные ----

test('form: формы нет и БФТ не готов — none, выдать нельзя', () => {
  const info = formInfo({ stored: false, deepReady: false })
  assert.equal(info.state, 'none')
  assert.equal(info.canCreate, false)
  assert.equal(info.link, null)
  assert.equal(info.total, 0)
  assert.deepEqual(info.inbox, { cycle: false, items: [] })
})

test('form: вопросы из готового БФТ, ссылку не выдали — draft и «Сформировать»', () => {
  const info = formInfo({ form: form(), stored: false, deepReady: true, link: LINK })
  assert.equal(info.state, 'draft')
  assert.equal(info.canCreate, true)
  assert.equal(info.link, null, 'ссылка — только у выданной формы')
  assert.deepEqual(info.to, ['заказчик', 'команды Платежи'])
  assert.equal(info.total, 3)
  assert.equal(info.answered, 0)
  assert.deepEqual(info.requiredOpen.map((q) => q.qid), ['a', 'b'], 'обязательные — главные вопросы')
  // Опубликованная, но не сохранённая (сборка на лету) форма ссылкой не считается.
  assert.equal(formInfo({ form: form({ publishedAt: '2026-11-20T09:05:00Z' }), stored: false, deepReady: true, link: LINK }).state, 'draft')
})

test('form: отправлена, отвечено частично — прогресс, обязательные без ответа, входящие со статусом', () => {
  const f = form({ publishedAt: '2026-11-20T09:05:00Z' })
  submitAnswers(f, [{ qid: 'a', text: '3 в месяц' }, { qid: 'c', status: 'unknown' }], 'Мария Тестова', T1)
  const cycle = [{ id: `form:answers:${f.id}:${T1.toISOString()}`, kind: 'formSubmitted', at: T1.toISOString(), formId: f.id, author: 'Мария Тестова', addressees: ['заказчика'], saved: 2, unknown: 1,
    rebuild: { state: 'waiting', dueAt: '2026-11-20T10:02:00.000Z' } }]
  const info = formInfo({ form: f, stored: true, deepReady: true, link: LINK, cycle })
  assert.equal(info.state, 'sent')
  assert.equal(info.link, LINK)
  assert.equal(info.publishedAt, '2026-11-20T09:05:00Z')
  assert.equal(info.canCreate, false)
  assert.equal(info.answered, 2, 'как «Вопросы (N/M)»: «не знают» — тоже ответ')
  assert.equal(info.unknown, 1)
  assert.deepEqual(info.requiredOpen.map((q) => q.qid), ['b'])
  assert.equal(info.inbox.cycle, true)
  assert.equal(info.inbox.items.length, 1)
  assert.equal(info.inbox.items[0].author, 'Мария Тестова')
  assert.equal(info.inbox.items[0].rebuild.state, 'waiting')
  assert.equal(info.inbox.items[0].items.length, 2, 'тексты ответов — для «Открыть ответы»')
})

test('form: заполнена целиком; процесс недоступен — статус честно неизвестен', () => {
  const f = form({ publishedAt: '2026-11-20T09:05:00Z' })
  submitAnswers(f, [{ qid: 'a', text: '3' }, { qid: 'b', text: 'Да' }, { qid: 'c', text: 'Нет' }], '', T1)
  const info = formInfo({ form: f, stored: true, deepReady: true, link: LINK })
  assert.equal(info.answered, 3)
  assert.deepEqual(info.requiredOpen, [])
  assert.equal(info.inbox.cycle, false)
  assert.equal(info.inbox.items[0].rebuild.state, 'unknown')
  assert.match(info.inbox.items[0].rebuild.label, /процесс заявки недоступен/)
})

test('form: отозвана без новой — revoked, ссылки нет, выдать можно', () => {
  const info = formInfo({ form: form({ publishedAt: '2026-11-20T09:05:00Z', revokedAt: '2026-11-21T09:00:00Z' }), stored: true, deepReady: true, link: LINK })
  assert.equal(info.state, 'revoked')
  assert.equal(info.link, null)
  assert.equal(info.canCreate, true)
})

test('sessionInfo отдаёт form из той же формы и входящих, что панель «Вопросы»', () => {
  const route = index.slice(index.indexOf("path: '/api/customer-form.sessionInfo'"), index.indexOf("'customer-form: /api/customer-form.sessionInfo'"))
  assert.match(route, /form: ticket \? await formInfoOf\(ticket\.taskId, sessionId\)\.catch/)
  const helper = index.slice(index.indexOf('const formInfoOf'), index.indexOf('const rebuildFromAnswers'))
  assert.match(helper, /formFor\(slug, sessionId, doc\)/)
  assert.match(helper, /lifecycle\.inbox\(taskId\)/)
  assert.doesNotMatch(helper, /saveForm|storeForm/, 'сводка не пишет форму')
})

test('panels: только вызов карточки; «К вопросам» открывает панель через тот же ключ страницы', () => {
  assert.match(panels, /<FormCard sessionId=\{sessionId\} form=\{info\?\.form\} loaded=\{!!info\} openBft=\{openBft\} \/>/)
  assert.match(formPage, /KEY="bft-sidebar"/)
  assert.match(formPage, /else if\(saved==='1'\) saved='csSidebar'/)
})

// ---- отрисовка ----

/** info-form.tsx без бандлера: TypeScript → ESM рядом с lib-test, React — только createElement. */
async function loadCard() {
  const out = new URL('../lib-test/client/', import.meta.url)
  await mkdir(out, { recursive: true })
  for (const [src, dst] of [['info-form.tsx', 'info-form.js'], ['info-ui.tsx', 'info-ui.js'], ['url.ts', 'url.js'], ['statuses.ts', 'statuses.js']]) {
    const code = await readFile(new URL(`../src/client/${src}`, import.meta.url), 'utf8')
    const js = ts.transpileModule(code, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    await writeFile(new URL(dst, out), js)
  }
  return import(new URL('info-form.js', out).href)
}

/** Мини-рендер: функции-компоненты без хуков раскрываем, собираем текст и элементы. */
function render(node, acc = { text: [], els: [] }) {
  if (node == null || node === false || node === true) return acc
  if (Array.isArray(node)) { for (const n of node) render(n, acc); return acc }
  if (typeof node !== 'object') { acc.text.push(String(node)); return acc }
  if (typeof node.type === 'function') return render(node.type(node.props), acc)
  if (typeof node.type === 'symbol') return render(node.props?.children, acc) // Fragment
  acc.els.push(node)
  return render(node.props?.children, acc)
}
const view = (Card, props) => {
  const calls = []
  const act = { toggle: (id) => calls.push(['toggle', id]), copy: (u) => calls.push(['copy', u]), create: () => calls.push(['create']), toQuestions: () => calls.push(['questions']) }
  const ui = { open: {}, copied: false, busy: false, error: '', created: null, ...props.ui }
  const acc = render(Card({ form: props.form, loaded: props.loaded ?? true, ui, act }))
  const text = acc.text.join('').replace(/\s+/g, ' ')
  const el = (attr) => acc.els.find((e) => attr in e.props)
  return { text, el, calls, els: acc.els }
}

test('отрисовка: формы нет — «Форма ещё не отправлена»', async () => {
  const { FormCardView } = await loadCard()
  const v = view(FormCardView, { form: null })
  assert.match(v.text, /Форма запросов/)
  assert.match(v.text, /Форма ещё не отправлена/)
  assert.equal(v.el('data-form-card').props['data-form-card'], 'none')
  assert.match(view(FormCardView, { form: undefined, loaded: false }).text, /Загружаю…/)
  const none = view(FormCardView, { form: formInfo({ stored: false, deepReady: false }) })
  assert.match(none.text, /Форма ещё не отправлена/)
  assert.equal(none.el('data-form-create'), undefined, 'без готового БФТ выдать нечего')
})

test('отрисовка: черновик — «Сформировать форму», прогресс и обязательные', async () => {
  const { FormCardView } = await loadCard()
  const v = view(FormCardView, { form: formInfo({ form: form(), stored: false, deepReady: true, link: LINK }) })
  assert.match(v.text, /Форма вопросов/)
  assert.match(v.text, /Не отправлена/)
  assert.match(v.text, /Кому: заказчик, команды Платежи/)
  assert.match(v.text, /Сформировать форму/)
  assert.match(v.text, /отвечено 0 из 3/)
  assert.match(v.text, /Ответы0 из 3/)
  assert.match(v.text, /Обязательные без ответа · 2/)
  assert.match(v.text, /Входящие0/)
  assert.match(v.text, /Ответы придут сюда после отправки формы/)
  v.el('data-form-create').props.onClick()
  v.el('data-form-questions').props.onClick()
  assert.deepEqual(v.calls, [['create'], ['questions']])
  assert.match(view(FormCardView, { form: formInfo({ form: form(), stored: false, deepReady: true }), ui: { busy: true } }).text, /Формирую…/)
})

test('отрисовка: отправлена, частично — ссылка, копирование, входящие и ответы на месте', async () => {
  const { FormCardView } = await loadCard()
  const f = form({ publishedAt: '2026-11-20T09:05:00Z' })
  submitAnswers(f, [{ qid: 'a', text: '3 в месяц' }, { qid: 'c', status: 'unknown' }], 'Мария Тестова', T1)
  const cycle = [{ id: 'e1', kind: 'formSubmitted', at: T1.toISOString(), formId: f.id, author: 'Мария Тестова', addressees: ['заказчика'], saved: 2, unknown: 1, rebuild: { state: 'building' } }]
  const info = formInfo({ form: f, stored: true, deepReady: true, link: LINK, cycle })
  const closed = view(FormCardView, { form: info })
  assert.equal(closed.el('data-form-card').props['data-form-card'], 'sent')
  assert.match(closed.text, /Ссылка на формуОтправлена/)
  assert.match(closed.text, /ссылка выдана/)
  assert.equal(closed.el('data-form-open').props.href, LINK)
  assert.equal(closed.el('data-form-url').props.title, LINK)
  assert.equal(closed.el('data-form-create'), undefined)
  assert.match(closed.text, /Ответы2 из 3 · не знают 1/)
  assert.match(closed.text, /Обязательные без ответа · 1/)
  assert.match(closed.text, /Входящие1/)
  assert.match(closed.text, /Форма заполнена/)
  assert.match(closed.text, /Мария Тестова/)
  assert.match(closed.text, /для: заказчика/)
  assert.match(closed.text, /Форма заполнена · 2 ответа, не знают 1/)
  assert.equal(closed.el('data-rebuild').props['data-rebuild'], 'building')
  assert.match(closed.text, /Собирается по этим ответам/)
  assert.match(closed.text, /Открыть ответы/)
  assert.doesNotMatch(closed.text, /3 в месяц/, 'ответы свёрнуты')
  closed.el('data-form-copy').props.onClick()
  closed.el('data-inbox-answers').props.onClick()
  assert.deepEqual(closed.calls, [['copy', LINK], ['toggle', 'e1']])
  const open = view(FormCardView, { form: info, ui: { open: { e1: true }, copied: true } })
  assert.match(open.text, /Скрыть ответы/)
  assert.match(open.text, /Какой лимит промокодов\? · для: заказчика3 в месяц/)
  assert.match(open.text, /не знаю \/ не ко мне/)
  assert.match(open.text, /Скопировано/)
})

test('отрисовка: заполнена целиком — все обязательные с ответом; только что выданная ссылка видна сразу', async () => {
  const { FormCardView } = await loadCard()
  const f = form({ publishedAt: '2026-11-20T09:05:00Z' })
  submitAnswers(f, [{ qid: 'a', text: '3' }, { qid: 'b', text: 'Да' }, { qid: 'c', text: 'Нет' }], '', T1)
  const full = view(FormCardView, { form: formInfo({ form: f, stored: true, deepReady: true, link: LINK }) })
  assert.match(full.text, /Ответы3 из 3/)
  assert.match(full.text, /Обязательные — все с ответом/)
  assert.match(full.text, /Без подписи/)
  assert.match(full.text, /Статус неизвестен/)
  const fresh = view(FormCardView, { form: formInfo({ form: form(), stored: false, deepReady: true }), ui: { created: LINK } })
  assert.equal(fresh.el('data-form-card').props['data-form-card'], 'sent')
  assert.equal(fresh.el('data-form-open').props.href, LINK)
})

test('вкладка «Информация» прокручивается сама: тело вкладки dsh высоту задаёт, но не прокручивает', () => {
  const ui = readFileSync(new URL('../src/client/info-ui.tsx', import.meta.url), 'utf8')
  assert.match(panels, /<Scroll data-customer-info=\{sessionId\}>/)
  assert.match(panels, /<Scroll data-customer-info="">/, 'и заглушка без чата')
  assert.match(ui, /export function Scroll[\s\S]*?height: '100%', maxHeight: '100%', overflowY: 'auto'/)
})
